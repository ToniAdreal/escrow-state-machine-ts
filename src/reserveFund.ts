/**
 * Reserve fund with shortfall coverage (backlog #1974).
 *
 * Chargeback/clawback reversal already exists in this library,
 * but it assumed the seller's balance could always cover the
 * reversal. When it cannot, somebody still owes the buyer: in
 * production that somebody is a governed reserve fund, fed by a
 * named share of every release and drawn down only for named
 * shortfalls. This module is that fund:
 *
 * - `accrueRelease(input)` withholds a policy share of each
 *   release (`accrualBps`, floored to whole minor units, clamped
 *   at an optional `reserveCapMinor`) and tracks cumulative
 *   released volume as the exposure the reserve ratio is
 *   measured against. Accruals land in `settlementReport()`
 *   totals, so the withholding is visible in settlement, not
 *   improvised at reversal time.
 * - `coverShortfall(input)` is the drawdown path: given a
 *   chargeback amount and what is actually recoverable from the
 *   seller, the reserve covers the difference. If the reserve
 *   cannot cover it all, the result is named `RESERVE_SHORTFALL`
 *   in its reasons with the exact uncovered amount recorded —
 *   the gap is reported, never silently absorbed. A reserve
 *   exactly equal to the shortfall covers it in full and ends
 *   at zero.
 * - Replenishment is a state machine, not a hope. While
 *   `balance / cumulativeReleased >= floorRatioBps` (exact
 *   equality is healthy) the fund is `healthy` and accrues at
 *   the base rate. Below the floor it is `replenishing` and new
 *   releases accrue at the higher `replenishmentAccrualBps`.
 *   Below `criticalRatioBps` it is `releases_paused`:
 *   `accrueRelease` fails closed with
 *   `ReserveReleasesPausedError` until a platform `topUp`
 *   (or a drawdown-free recovery) lifts the ratio back to at
 *   least the critical line. `releaseGate()` exposes the same
 *   decision without mutating anything.
 * - Every mutation is idempotent by `eventId` (identical replay
 *   returns the original entry flagged `duplicate`; reusing the
 *   id for a different operation throws
 *   `ReserveEventConflictError`) and appended to a SHA-256
 *   hash-chained audit log (`verifyReserveAuditLog`), and
 *   `buildReserveWebhookEvent(entry)` turns an entry into the
 *   webhook payload a risk dashboard would consume, reserve
 *   movement included.
 *
 * Honesty notes: the default rates (2% accrual, 5%
 * replenishment, 1% floor, 0.5% critical) are sample policy,
 * not any platform's real guarantee terms, and this module
 * moves no money — it decides and records amounts the caller
 * settles through its own accounts. The exposure denominator
 * is cumulative released volume, a deliberately simple proxy;
 * a production fund would also weight open dispute windows and
 * seller concentration. State is in-memory; persist the audit
 * entries across restarts or the idempotency guard and the
 * balance have nothing to rebuild from.
 */

import { createHash } from "node:crypto";

/** Longest accepted reserve event / escrow identifier. */
export const MAX_RESERVE_ID_LENGTH = 128;

/** Default share of each release withheld into the reserve. */
export const DEFAULT_RESERVE_ACCRUAL_BPS = 200;
/** Default accrual rate while the reserve is below its floor. */
export const DEFAULT_RESERVE_REPLENISHMENT_BPS = 500;
/** Default healthy floor: reserve / cumulative released. */
export const DEFAULT_RESERVE_FLOOR_RATIO_BPS = 100;
/** Default critical line: below it, new releases pause. */
export const DEFAULT_RESERVE_CRITICAL_RATIO_BPS = 50;

/** Reserve health state, derived from the reserve ratio. */
export type ReserveState = "healthy" | "replenishing" | "releases_paused";

/** Kind of audited reserve movement. */
export type ReserveEntryKind = "accrual" | "drawdown" | "top_up";

/** How a chargeback shortfall ended up covered. */
export type ReserveCoverage =
  | "no_shortfall"
  | "fully_covered"
  | "partially_covered"
  | "uncovered";

/** Governed reserve policy. All rates are basis points. */
export interface ReserveFundPolicy {
  /** Share of each release withheld. Default 200 (2%). */
  accrualBps?: number;
  /**
   * Accrual rate while below the floor. Default 500 (5%).
   * Must be at least `accrualBps`.
   */
  replenishmentAccrualBps?: number;
  /**
   * Healthy floor for balance / cumulativeReleased.
   * Default 100 (1%). Exact equality is healthy.
   */
  floorRatioBps?: number;
  /**
   * Below this ratio new releases pause. Default 50 (0.5%).
   * Must be below `floorRatioBps`.
   */
  criticalRatioBps?: number;
  /**
   * Optional ceiling on the reserve balance; accruals clamp
   * at the remaining headroom. Omit for uncapped.
   */
  reserveCapMinor?: number;
}

/** One release to accrue from. */
export interface ReserveAccrualInput {
  /** Idempotency key for this movement. */
  eventId: string;
  /** Escrow the release belongs to, for the audit trail. */
  escrowId?: string;
  /** Gross release amount in integer minor units. */
  releaseMinor: number;
  /** Caller-supplied time (ms since epoch). */
  atMs: number;
}

/** One chargeback shortfall to cover from the reserve. */
export interface ReserveShortfallInput {
  eventId: string;
  escrowId?: string;
  /** Total chargeback / clawback amount in minor units. */
  chargebackMinor: number;
  /** Amount actually recoverable from the seller. */
  sellerRecoverableMinor: number;
  atMs: number;
}

/** One platform contribution that replenishes the reserve. */
export interface ReserveTopUpInput {
  eventId: string;
  /** Contribution in integer minor units; must be positive. */
  amountMinor: number;
  /** Who contributed, recorded verbatim (e.g. "platform"). */
  source: string;
  atMs: number;
}

/** One hash-chained audit entry. */
export interface ReserveAuditEntry {
  seq: number;
  eventId: string;
  kind: ReserveEntryKind;
  escrowId: string | null;
  atMs: number;
  /** Signed balance movement in minor units. */
  deltaMinor: number;
  balanceAfterMinor: number;
  cumulativeReleasedAfterMinor: number;
  /** floor(balance * 10000 / cumulativeReleased), or null. */
  reserveRatioBpsAfter: number | null;
  stateAfter: ReserveState;
  /** Machine-readable reason codes naming the rules that fired. */
  reasons: readonly string[];
  /** SHA-256 of the previous entry; genesis is 64 zeros. */
  prevHash: string;
  /** SHA-256 over this entry's fields and `prevHash`. */
  hash: string;
}

/** Return of an accrual: what was withheld and what remains. */
export interface ReserveAccrualReceipt {
  entry: ReserveAuditEntry;
  duplicate: boolean;
  releaseMinor: number;
  /** Basis points actually applied (base or replenishment). */
  appliedBps: number;
  accruedMinor: number;
  /** Release amount left for the seller after withholding. */
  netReleaseMinor: number;
  stateAfter: ReserveState;
}

/** Return of a shortfall drawdown. */
export interface ReserveCoverageReceipt {
  entry: ReserveAuditEntry;
  duplicate: boolean;
  chargebackMinor: number;
  sellerRecoverableMinor: number;
  /** chargeback - recoverable, floored at zero. */
  shortfallMinor: number;
  /** Amount the reserve actually paid. */
  coveredMinor: number;
  /** Shortfall left uncovered; zero unless RESERVE_SHORTFALL. */
  uncoveredMinor: number;
  coverage: ReserveCoverage;
  stateAfter: ReserveState;
}

/** Return of a platform top-up. */
export interface ReserveTopUpReceipt {
  entry: ReserveAuditEntry;
  duplicate: boolean;
  amountMinor: number;
  stateAfter: ReserveState;
}

/** Non-mutating answer to "may a new release proceed?". */
export interface ReserveReleaseGate {
  allowed: boolean;
  state: ReserveState;
  reserveRatioBps: number | null;
  /** Rate the next release would accrue at. */
  effectiveAccrualBps: number;
  reasons: readonly string[];
}

/** Settlement-facing reserve totals. */
export interface ReserveSettlementReport {
  balanceMinor: number;
  cumulativeReleasedMinor: number;
  reserveRatioBps: number | null;
  state: ReserveState;
  effectiveAccrualBps: number;
  totalAccruedMinor: number;
  totalDrawnMinor: number;
  totalToppedUpMinor: number;
  /** Lifetime shortfall the reserve could not cover. */
  totalUncoveredShortfallMinor: number;
  entryCount: number;
}

/** Webhook payload describing one reserve movement. */
export interface ReserveWebhookEvent {
  /** Deterministic: derived from the audit entry hash. */
  id: string;
  type:
    | "escrow.reserve.accrued"
    | "escrow.reserve.drawn_down"
    | "escrow.reserve.topped_up";
  createdAtMs: number;
  data: {
    eventId: string;
    escrowId: string | null;
    deltaMinor: number;
    balanceAfterMinor: number;
    reserveRatioBpsAfter: number | null;
    stateAfter: ReserveState;
    reasons: readonly string[];
  };
}

/** Thrown when an `eventId` is reused for a different movement. */
export class ReserveEventConflictError extends Error {
  readonly code = "RESERVE_EVENT_CONFLICT";
  constructor(eventId: string) {
    super(
      `reserve event id "${eventId}" was already recorded for a different movement`
    );
    this.name = "ReserveEventConflictError";
  }
}

/** Thrown when a release is accrued while releases are paused. */
export class ReserveReleasesPausedError extends Error {
  readonly code = "RESERVE_RELEASES_PAUSED";
  constructor(reserveRatioBps: number | null, criticalRatioBps: number) {
    super(
      `reserve ratio ${reserveRatioBps ?? "n/a"} bps is below the critical ` +
        `${criticalRatioBps} bps line; new releases are paused until the ` +
        `reserve is topped up`
    );
    this.name = "ReserveReleasesPausedError";
  }
}

interface ResolvedPolicy {
  accrualBps: number;
  replenishmentAccrualBps: number;
  floorRatioBps: number;
  criticalRatioBps: number;
  reserveCapMinor: number | null;
}

function assertPlainObject(
  value: unknown,
  label: string
): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function rejectUnknownFields(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${label} has unknown field "${key}"`);
    }
  }
}

function assertMinorUnits(
  value: unknown,
  label: string,
  positive = false
): asserts value is number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (positive && value === 0)
  ) {
    throw new TypeError(
      `${label} must be a ${positive ? "positive" : "non-negative"} safe integer`
    );
  }
}

function assertBps(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 10_000
  ) {
    throw new TypeError(`${label} must be an integer in [0, 10000] bps`);
  }
  return value;
}

function assertId(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > MAX_RESERVE_ID_LENGTH
  ) {
    throw new TypeError(
      `${label} must be a non-empty string of at most ${MAX_RESERVE_ID_LENGTH} characters`
    );
  }
}

function assertAtMs(value: unknown): asserts value is number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new TypeError("atMs must be a non-negative safe integer (ms)");
  }
}

function resolvePolicy(policy: ReserveFundPolicy): ResolvedPolicy {
  assertPlainObject(policy, "policy");
  rejectUnknownFields(
    policy,
    [
      "accrualBps",
      "replenishmentAccrualBps",
      "floorRatioBps",
      "criticalRatioBps",
      "reserveCapMinor",
    ],
    "policy"
  );
  const accrualBps = assertBps(
    policy.accrualBps ?? DEFAULT_RESERVE_ACCRUAL_BPS,
    "accrualBps"
  );
  if (accrualBps === 0) {
    throw new RangeError("accrualBps must be positive");
  }
  const replenishmentAccrualBps = assertBps(
    policy.replenishmentAccrualBps ?? DEFAULT_RESERVE_REPLENISHMENT_BPS,
    "replenishmentAccrualBps"
  );
  if (replenishmentAccrualBps < accrualBps) {
    throw new RangeError(
      "replenishmentAccrualBps must be at least accrualBps"
    );
  }
  const floorRatioBps = assertBps(
    policy.floorRatioBps ?? DEFAULT_RESERVE_FLOOR_RATIO_BPS,
    "floorRatioBps"
  );
  const criticalRatioBps = assertBps(
    policy.criticalRatioBps ?? DEFAULT_RESERVE_CRITICAL_RATIO_BPS,
    "criticalRatioBps"
  );
  if (criticalRatioBps >= floorRatioBps) {
    throw new RangeError(
      "criticalRatioBps must be below floorRatioBps"
    );
  }
  let reserveCapMinor: number | null = null;
  if (policy.reserveCapMinor !== undefined) {
    assertMinorUnits(policy.reserveCapMinor, "reserveCapMinor", true);
    reserveCapMinor = policy.reserveCapMinor;
  }
  return {
    accrualBps,
    replenishmentAccrualBps,
    floorRatioBps,
    criticalRatioBps,
    reserveCapMinor,
  };
}

/**
 * Withholding for one release: `floor(releaseMinor * bps /
 * 10000)` in exact integer arithmetic, so a release too small
 * to withhold a whole minor unit accrues zero rather than
 * rounding up against the seller.
 */
export function computeReserveAccrual(
  releaseMinor: number,
  accrualBps: number
): number {
  assertMinorUnits(releaseMinor, "releaseMinor");
  assertBps(accrualBps, "accrualBps");
  return Number((BigInt(releaseMinor) * BigInt(accrualBps)) / 10_000n);
}

const GENESIS_HASH = "0".repeat(64);

function entryHash(entry: Omit<ReserveAuditEntry, "hash">): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        entry.seq,
        entry.eventId,
        entry.kind,
        entry.escrowId,
        entry.atMs,
        entry.deltaMinor,
        entry.balanceAfterMinor,
        entry.cumulativeReleasedAfterMinor,
        entry.reserveRatioBpsAfter,
        entry.stateAfter,
        entry.reasons,
        entry.prevHash,
      ])
    )
    .digest("hex");
}

/**
 * Verify a reserve audit log: sequence numbers contiguous from
 * 1, each `prevHash` links to the previous entry, every hash
 * recomputes, and the running balance never goes negative.
 */
export function verifyReserveAuditLog(
  entries: readonly ReserveAuditEntry[]
): boolean {
  let prevHash = GENESIS_HASH;
  let balance = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as ReserveAuditEntry;
    if (entry.seq !== i + 1 || entry.prevHash !== prevHash) return false;
    if (entryHash(entry) !== entry.hash) return false;
    balance += entry.deltaMinor;
    if (balance < 0 || balance !== entry.balanceAfterMinor) return false;
    prevHash = entry.hash;
  }
  return true;
}

/** Turn one audit entry into its webhook payload. */
export function buildReserveWebhookEvent(
  entry: ReserveAuditEntry
): ReserveWebhookEvent {
  const type =
    entry.kind === "accrual"
      ? "escrow.reserve.accrued"
      : entry.kind === "drawdown"
        ? "escrow.reserve.drawn_down"
        : "escrow.reserve.topped_up";
  return Object.freeze({
    id: `reserve_${entry.hash.slice(0, 32)}`,
    type,
    createdAtMs: entry.atMs,
    data: Object.freeze({
      eventId: entry.eventId,
      escrowId: entry.escrowId,
      deltaMinor: entry.deltaMinor,
      balanceAfterMinor: entry.balanceAfterMinor,
      reserveRatioBpsAfter: entry.reserveRatioBpsAfter,
      stateAfter: entry.stateAfter,
      reasons: entry.reasons,
    }),
  });
}

interface StoredReceipt {
  fingerprint: string;
  receipt:
    | ReserveAccrualReceipt
    | ReserveCoverageReceipt
    | ReserveTopUpReceipt;
}

/**
 * A governed reserve fund: accrues from releases, covers
 * chargeback shortfalls, and pauses releases when the ratio
 * falls through the critical line.
 */
export class ReserveFund {
  readonly #policy: ResolvedPolicy;
  readonly #entries: ReserveAuditEntry[] = [];
  readonly #byId = new Map<string, StoredReceipt>();
  #balanceMinor = 0;
  #cumulativeReleasedMinor = 0;
  #totalAccruedMinor = 0;
  #totalDrawnMinor = 0;
  #totalToppedUpMinor = 0;
  #totalUncoveredShortfallMinor = 0;

  constructor(policy: ReserveFundPolicy = {}) {
    this.#policy = resolvePolicy(policy);
  }

  /** Current reserve balance in minor units. */
  get balanceMinor(): number {
    return this.#balanceMinor;
  }

  /** Lifetime gross release volume the ratio is measured on. */
  get cumulativeReleasedMinor(): number {
    return this.#cumulativeReleasedMinor;
  }

  /**
   * floor(balance * 10000 / cumulativeReleased), or null before
   * any release has accrued (no exposure, no ratio).
   */
  reserveRatioBps(): number | null {
    if (this.#cumulativeReleasedMinor === 0) return null;
    return Number(
      (BigInt(this.#balanceMinor) * 10_000n) /
        BigInt(this.#cumulativeReleasedMinor)
    );
  }

  /**
   * Health state by exact integer comparison, so a ratio
   * exactly on the floor is healthy and exactly on the
   * critical line is replenishing, not paused.
   */
  state(): ReserveState {
    if (this.#cumulativeReleasedMinor === 0) return "healthy";
    const scaled = BigInt(this.#balanceMinor) * 10_000n;
    const exposure = BigInt(this.#cumulativeReleasedMinor);
    if (scaled >= BigInt(this.#policy.floorRatioBps) * exposure) {
      return "healthy";
    }
    if (scaled >= BigInt(this.#policy.criticalRatioBps) * exposure) {
      return "replenishing";
    }
    return "releases_paused";
  }

  /** Rate the next release would accrue at. */
  effectiveAccrualBps(): number {
    return this.state() === "healthy"
      ? this.#policy.accrualBps
      : this.#policy.replenishmentAccrualBps;
  }

  /** May a new release proceed, and at what accrual rate? */
  releaseGate(): ReserveReleaseGate {
    const state = this.state();
    const allowed = state !== "releases_paused";
    return Object.freeze({
      allowed,
      state,
      reserveRatioBps: this.reserveRatioBps(),
      effectiveAccrualBps: this.effectiveAccrualBps(),
      reasons: Object.freeze(
        allowed
          ? state === "healthy"
            ? ["reserve_healthy"]
            : ["reserve_replenishing", "elevated_accrual"]
          : ["RESERVE_RELEASES_PAUSED", "top_up_required"]
      ),
    });
  }

  #append(
    eventId: string,
    kind: ReserveEntryKind,
    escrowId: string | null,
    atMs: number,
    deltaMinor: number,
    reasons: string[]
  ): ReserveAuditEntry {
    const prevHash =
      this.#entries.length === 0
        ? GENESIS_HASH
        : (this.#entries[this.#entries.length - 1] as ReserveAuditEntry)
            .hash;
    const partial: Omit<ReserveAuditEntry, "hash"> = {
      seq: this.#entries.length + 1,
      eventId,
      kind,
      escrowId,
      atMs,
      deltaMinor,
      balanceAfterMinor: this.#balanceMinor,
      cumulativeReleasedAfterMinor: this.#cumulativeReleasedMinor,
      reserveRatioBpsAfter: this.reserveRatioBps(),
      stateAfter: this.state(),
      reasons: Object.freeze(reasons),
      prevHash,
    };
    const entry: ReserveAuditEntry = Object.freeze({
      ...partial,
      hash: entryHash(partial),
    });
    this.#entries.push(entry);
    return entry;
  }

  #replay<T extends StoredReceipt["receipt"]>(
    eventId: string,
    fingerprint: string
  ): T | null {
    const existing = this.#byId.get(eventId);
    if (existing === undefined) return null;
    if (existing.fingerprint !== fingerprint) {
      throw new ReserveEventConflictError(eventId);
    }
    return Object.freeze({ ...existing.receipt, duplicate: true }) as T;
  }

  /**
   * Withhold the policy share of one release into the reserve.
   * Fails closed while releases are paused; an idempotent
   * replay of an earlier accrual still returns its receipt.
   */
  accrueRelease(input: ReserveAccrualInput): ReserveAccrualReceipt {
    assertPlainObject(input, "input");
    rejectUnknownFields(
      input,
      ["eventId", "escrowId", "releaseMinor", "atMs"],
      "input"
    );
    assertId(input.eventId, "eventId");
    if (input.escrowId !== undefined) assertId(input.escrowId, "escrowId");
    assertMinorUnits(input.releaseMinor, "releaseMinor");
    assertAtMs(input.atMs);
    const fingerprint = JSON.stringify([
      "accrual",
      input.escrowId ?? null,
      input.releaseMinor,
      input.atMs,
    ]);
    const replay = this.#replay<ReserveAccrualReceipt>(
      input.eventId,
      fingerprint
    );
    if (replay !== null) return replay;
    if (this.state() === "releases_paused") {
      throw new ReserveReleasesPausedError(
        this.reserveRatioBps(),
        this.#policy.criticalRatioBps
      );
    }
    const appliedBps = this.effectiveAccrualBps();
    let accruedMinor = computeReserveAccrual(input.releaseMinor, appliedBps);
    const reasons = [
      appliedBps === this.#policy.accrualBps
        ? "base_accrual"
        : "replenishment_accrual",
    ];
    if (this.#policy.reserveCapMinor !== null) {
      const headroom = this.#policy.reserveCapMinor - this.#balanceMinor;
      if (accruedMinor > headroom) {
        accruedMinor = Math.max(0, headroom);
        reasons.push("reserve_cap_reached");
      }
    }
    this.#balanceMinor += accruedMinor;
    this.#cumulativeReleasedMinor += input.releaseMinor;
    this.#totalAccruedMinor += accruedMinor;
    const entry = this.#append(
      input.eventId,
      "accrual",
      input.escrowId ?? null,
      input.atMs,
      accruedMinor,
      reasons
    );
    const receipt: ReserveAccrualReceipt = Object.freeze({
      entry,
      duplicate: false,
      releaseMinor: input.releaseMinor,
      appliedBps,
      accruedMinor,
      netReleaseMinor: input.releaseMinor - accruedMinor,
      stateAfter: entry.stateAfter,
    });
    this.#byId.set(input.eventId, { fingerprint, receipt });
    return receipt;
  }

  /**
   * Cover a chargeback shortfall from the reserve. The reserve
   * pays `min(balance, shortfall)`; anything left is named
   * `RESERVE_SHORTFALL` with the uncovered amount on the
   * receipt and in the lifetime totals, never dropped.
   */
  coverShortfall(input: ReserveShortfallInput): ReserveCoverageReceipt {
    assertPlainObject(input, "input");
    rejectUnknownFields(
      input,
      [
        "eventId",
        "escrowId",
        "chargebackMinor",
        "sellerRecoverableMinor",
        "atMs",
      ],
      "input"
    );
    assertId(input.eventId, "eventId");
    if (input.escrowId !== undefined) assertId(input.escrowId, "escrowId");
    assertMinorUnits(input.chargebackMinor, "chargebackMinor");
    assertMinorUnits(input.sellerRecoverableMinor, "sellerRecoverableMinor");
    assertAtMs(input.atMs);
    const fingerprint = JSON.stringify([
      "drawdown",
      input.escrowId ?? null,
      input.chargebackMinor,
      input.sellerRecoverableMinor,
      input.atMs,
    ]);
    const replay = this.#replay<ReserveCoverageReceipt>(
      input.eventId,
      fingerprint
    );
    if (replay !== null) return replay;
    const shortfallMinor = Math.max(
      0,
      input.chargebackMinor - input.sellerRecoverableMinor
    );
    const coveredMinor = Math.min(this.#balanceMinor, shortfallMinor);
    const uncoveredMinor = shortfallMinor - coveredMinor;
    const coverage: ReserveCoverage =
      shortfallMinor === 0
        ? "no_shortfall"
        : uncoveredMinor === 0
          ? "fully_covered"
          : coveredMinor > 0
            ? "partially_covered"
            : "uncovered";
    const reasons =
      coverage === "no_shortfall"
        ? ["seller_fully_recoverable"]
        : uncoveredMinor === 0
          ? ["shortfall_covered"]
          : ["RESERVE_SHORTFALL", "uncovered_shortfall_recorded"];
    this.#balanceMinor -= coveredMinor;
    this.#totalDrawnMinor += coveredMinor;
    this.#totalUncoveredShortfallMinor += uncoveredMinor;
    const entry = this.#append(
      input.eventId,
      "drawdown",
      input.escrowId ?? null,
      input.atMs,
      // Avoid -0 in the audit trail when nothing was drawn.
      coveredMinor === 0 ? 0 : -coveredMinor,
      reasons
    );
    const receipt: ReserveCoverageReceipt = Object.freeze({
      entry,
      duplicate: false,
      chargebackMinor: input.chargebackMinor,
      sellerRecoverableMinor: input.sellerRecoverableMinor,
      shortfallMinor,
      coveredMinor,
      uncoveredMinor,
      coverage,
      stateAfter: entry.stateAfter,
    });
    this.#byId.set(input.eventId, { fingerprint, receipt });
    return receipt;
  }

  /** Platform contribution that replenishes the reserve. */
  topUp(input: ReserveTopUpInput): ReserveTopUpReceipt {
    assertPlainObject(input, "input");
    rejectUnknownFields(
      input,
      ["eventId", "amountMinor", "source", "atMs"],
      "input"
    );
    assertId(input.eventId, "eventId");
    assertMinorUnits(input.amountMinor, "amountMinor", true);
    if (typeof input.source !== "string" || input.source.trim().length === 0) {
      throw new TypeError("source must be a non-empty string");
    }
    assertAtMs(input.atMs);
    const fingerprint = JSON.stringify([
      "top_up",
      input.amountMinor,
      input.source,
      input.atMs,
    ]);
    const replay = this.#replay<ReserveTopUpReceipt>(
      input.eventId,
      fingerprint
    );
    if (replay !== null) return replay;
    const stateBefore = this.state();
    this.#balanceMinor += input.amountMinor;
    this.#totalToppedUpMinor += input.amountMinor;
    const reasons = [`top_up:${input.source}`];
    if (stateBefore === "releases_paused" && this.state() !== "releases_paused") {
      reasons.push("releases_resumed");
    }
    const entry = this.#append(
      input.eventId,
      "top_up",
      null,
      input.atMs,
      input.amountMinor,
      reasons
    );
    const receipt: ReserveTopUpReceipt = Object.freeze({
      entry,
      duplicate: false,
      amountMinor: input.amountMinor,
      stateAfter: entry.stateAfter,
    });
    this.#byId.set(input.eventId, { fingerprint, receipt });
    return receipt;
  }

  /** All audit entries in order, frozen. */
  history(): readonly ReserveAuditEntry[] {
    return Object.freeze([...this.#entries]);
  }

  /** Settlement-facing totals, including uncovered shortfall. */
  settlementReport(): ReserveSettlementReport {
    return Object.freeze({
      balanceMinor: this.#balanceMinor,
      cumulativeReleasedMinor: this.#cumulativeReleasedMinor,
      reserveRatioBps: this.reserveRatioBps(),
      state: this.state(),
      effectiveAccrualBps: this.effectiveAccrualBps(),
      totalAccruedMinor: this.#totalAccruedMinor,
      totalDrawnMinor: this.#totalDrawnMinor,
      totalToppedUpMinor: this.#totalToppedUpMinor,
      totalUncoveredShortfallMinor: this.#totalUncoveredShortfallMinor,
      entryCount: this.#entries.length,
    });
  }
}

/** Open a {@link ReserveFund} under one governed policy. */
export function openReserveFund(policy: ReserveFundPolicy = {}): ReserveFund {
  return new ReserveFund(policy);
}
