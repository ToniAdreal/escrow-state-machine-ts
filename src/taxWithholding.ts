/**
 * Payout tax withholding with year-to-date totals (backlog #1914).
 *
 * A release amount is gross. Marketplaces and platforms that pay
 * creators/sellers often must withhold a percentage for tax
 * (backup withholding when taxpayer details are missing, treaty /
 * statutory rates, platform collection duties) and track the
 * payee's year-to-date gross and withheld totals for annual
 * reporting. This module is that layer:
 *
 * - Caller-configured `rateBps` (basis points, 0..10000) applied
 *   to the taxable portion of each release in integer cents,
 *   rounded half-up: `floor((taxable * rateBps + 5000) / 10000)`
 *   computed in BigInt so large amounts stay exact. Net is always
 *   `gross - withholding`; nothing is created or lost.
 * - `annualThresholdCents` is a per-tax-year exempt threshold:
 *   the first that many gross cents in a tax year are not taxed,
 *   and a release that crosses the threshold is taxed only on the
 *   portion above it (the boundary is exact — gross landing
 *   exactly on the threshold withholds nothing). Tax years are
 *   UTC calendar years of the release timestamp, and YTD totals
 *   reset per year while prior years stay in the report.
 * - `exempt` payees (valid taxpayer details / treaty exemption on
 *   file, as asserted by the caller) withhold nothing but still
 *   accumulate YTD gross, so the annual totals stay complete if
 *   exemption is later revoked. Every calculation names its
 *   reason: `withheld`, `below-threshold`, `exempt`, `zero-rate`,
 *   or `zero-gross`.
 * - `priorYtd` seeds one tax year's totals at opening (migration
 *   from another system, or payouts made before this ledger
 *   existed), so threshold and YTD reporting start from the real
 *   cumulative position instead of zero.
 * - `openTaxWithholding(escrow, config)` wraps an escrow:
 *   release-class dispatches routed through `dispatch(...)`
 *   (`RELEASE`, `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`,
 *   `ARBITRATE_SPLIT` on its creator leg) are calculated before
 *   dispatch and recorded only when the escrow actually appends
 *   history, so an idempotent redelivery never double-counts
 *   YTD. Refunds and expiry are never withheld and never reduce
 *   YTD (see honesty notes). Rate and exemption changes apply to
 *   subsequent releases only and are audit-logged; re-setting the
 *   current value is a no-op.
 * - `settlementReport(deposit, opts)` attaches the withholding
 *   report to the standard settlement report, and
 *   `webhookPayload(...)` renders one recorded release (gross /
 *   taxable / withheld / net / YTD after) as a plain payload
 *   object. Every opening, release, rate change, and exemption
 *   change appends to a SHA-256 hash-chained audit log
 *   (`auditLog()`, checked by `verifyTaxWithholdingAuditLog`).
 *
 * Honesty notes: this computes arithmetic on a caller-configured
 * rate and threshold — it is not tax advice, does not determine
 * which rate or threshold any jurisdiction requires, does not
 * validate taxpayer identity or exemption eligibility, and does
 * not remit withheld amounts or file reports; the caller owns
 * compliance, remittance, and annual forms. `exempt` and
 * `payeeId` are caller-asserted. Refunds/chargebacks after a
 * release do not retroactively reduce YTD here — a caller whose
 * rules net reversals must adjust outside this ledger. It only
 * binds dispatches routed through the ledger: a caller holding
 * the raw `Escrow` can still release gross. The ledger is
 * in-memory orchestration state, not part of the escrow
 * snapshot; persist the audit log (or the YTD totals) across
 * restarts, or a restart silently restarts YTD at zero and the
 * threshold would be granted twice.
 */

import { createHash } from "node:crypto";
import {
  Escrow,
  MAX_ACTOR_LENGTH,
  type AuditKey,
  type DispatchOptions,
  type EscrowEvent,
  type EscrowState,
} from "./stateMachine.js";
import {
  buildSettlementReport,
  lockedBalanceFromHistory,
  type PriorTrancheSettlement,
  type SettlementReport,
} from "./settlementReport.js";
import { toMinorUnits, type FeeBreakdown } from "./feeCalculator.js";

/** Longest accepted payee id string. */
export const MAX_PAYEE_ID_LENGTH = 128;

/**
 * Events that pay the creator leg and therefore withhold.
 * `ARBITRATE_SPLIT` withholds on its creator leg
 * (`opts.split.creatorCents`, required through the ledger);
 * refunds and expiry return funds to the sponsor and are never
 * withheld.
 */
export const TAX_WITHHOLDING_RELEASE_EVENTS: readonly EscrowEvent[] =
  Object.freeze([
    "RELEASE",
    "PARTIAL_RELEASE",
    "ARBITRATE_RELEASE",
    "ARBITRATE_SPLIT",
  ]);

const RELEASE_EVENT_SET: ReadonlySet<EscrowEvent> = new Set(
  TAX_WITHHOLDING_RELEASE_EVENTS
);

/** Why a calculation withheld what it withheld. */
export type WithholdingReason =
  | "withheld"
  | "below-threshold"
  | "exempt"
  | "zero-rate"
  | "zero-gross";

/** Seeded year-to-date totals for one tax year at opening. */
export interface PriorYtdTotals {
  /** UTC calendar tax year the totals belong to. */
  taxYear: number;
  /** Gross already paid that year, integer cents. */
  grossCents: number;
  /** Already withheld that year, integer cents (<= gross). */
  withholdingCents: number;
  /** Releases already paid that year. Default 0. */
  releaseCount?: number;
}

/** Configuration for {@link openTaxWithholding}. */
export interface TaxWithholdingConfig {
  /** Caller-asserted payee identifier (never a tax id / secret). */
  payeeId: string;
  /** Withholding rate in basis points, 0..10000 (2400 = 24%). */
  rateBps: number;
  /**
   * Per-tax-year exempt threshold in integer cents: gross up to
   * this amount each year is not taxed. Default 0 (tax from the
   * first cent).
   */
  annualThresholdCents?: number;
  /** Exempt payee: withhold nothing, still track YTD. Default false. */
  exempt?: boolean;
  /** Seed one tax year's YTD totals (migration / earlier payouts). */
  priorYtd?: PriorYtdTotals;
  /** Clock override (epoch ms); defaults to `Date.now()`. */
  now?: () => number;
}

/** Input for the pure {@link calculateTaxWithholding}. */
export interface WithholdingCalculationInput {
  /** Gross release amount, integer cents. */
  grossCents: number;
  /** Withholding rate in basis points, 0..10000. */
  rateBps: number;
  /** Per-year exempt threshold, integer cents. Default 0. */
  annualThresholdCents?: number;
  /** YTD gross before this release, integer cents. Default 0. */
  ytdGrossBeforeCents?: number;
  /** YTD withholding before this release, integer cents. Default 0. */
  ytdWithholdingBeforeCents?: number;
  /** Exempt payee. Default false. */
  exempt?: boolean;
}

/** One withholding calculation; net + withholding === gross. */
export interface WithholdingCalculation {
  grossCents: number;
  /** Portion of gross subject to withholding. */
  taxableCents: number;
  /** Portion of gross not taxed (threshold and/or exemption). */
  exemptPortionCents: number;
  withholdingCents: number;
  netCents: number;
  rateBps: number;
  reason: WithholdingReason;
  ytdGrossBeforeCents: number;
  ytdGrossAfterCents: number;
  ytdWithholdingAfterCents: number;
}

/** One recorded release withholding. */
export interface TaxWithholdingRecord {
  /** 1-based record sequence within this ledger. */
  seq: number;
  /** Escrow history seq of the release dispatch. */
  historySeq: number;
  event: EscrowEvent;
  /** Canonical ISO logical time of the release. */
  at: string;
  /** UTC tax year the release counts toward. */
  taxYear: number;
  grossCents: number;
  taxableCents: number;
  withholdingCents: number;
  netCents: number;
  rateBps: number;
  reason: WithholdingReason;
  /** YTD totals for `taxYear` after this release. */
  ytdGrossCents: number;
  ytdWithholdingCents: number;
  ytdNetCents: number;
}

/** Year-to-date totals for one tax year. */
export interface TaxYtdTotals {
  taxYear: number;
  grossCents: number;
  withholdingCents: number;
  netCents: number;
  releaseCount: number;
  /** Exempt threshold configured for the year, integer cents. */
  thresholdCents: number;
  /** Threshold still unused: max(0, threshold - gross). */
  thresholdRemainingCents: number;
  /** Withholding as bps of gross, half-up; 0 when gross is 0. */
  effectiveRateBps: number;
}

/** Cumulative withholding report across all tax years seen. */
export interface TaxWithholdingReport {
  payeeId: string;
  rateBps: number;
  exempt: boolean;
  annualThresholdCents: number;
  /** Releases recorded through this ledger (excludes priorYtd seed). */
  releaseCount: number;
  /** Totals across every tax year, including any priorYtd seed. */
  totalGrossCents: number;
  totalWithholdingCents: number;
  totalNetCents: number;
  /** True when totalNet + totalWithholding === totalGross. */
  reconciled: boolean;
  /** Per-year totals, ascending by tax year. */
  years: TaxYtdTotals[];
}

/** Options for rate / exemption changes. */
export interface TaxWithholdingChangeOptions {
  /** Caller-asserted actor recorded on the audit entry. */
  actor?: string;
  /** Logical timestamp (epoch ms); defaults to the ledger clock. */
  atMs?: number;
}

export type TaxWithholdingAuditKind =
  | "opened"
  | "release-withheld"
  | "rate-changed"
  | "exemption-changed";

/** One hash-chained audit entry. */
export interface TaxWithholdingAuditEntry {
  seq: number;
  kind: TaxWithholdingAuditKind;
  /** Canonical ISO logical time. */
  at: string;
  actor?: string;
  event?: EscrowEvent;
  taxYear?: number;
  grossCents?: number;
  withholdingCents?: number;
  netCents?: number;
  rateBps?: number;
  basis: string;
  prevHash: string;
  hash: string;
}

/** Plain webhook payload for one recorded release. Unsigned. */
export interface TaxWithholdingWebhookPayload {
  event: "escrow.tax_withholding";
  escrowId: string;
  payeeId: string;
  recordSeq: number;
  historySeq: number;
  releaseEvent: EscrowEvent;
  taxYear: number;
  grossCents: number;
  taxableCents: number;
  withholdingCents: number;
  netCents: number;
  rateBps: number;
  reason: WithholdingReason;
  ytdGrossCents: number;
  ytdWithholdingCents: number;
  ytdNetCents: number;
  at: string;
}

/** Options for {@link TaxWithholdingLedger.settlementReport}. */
export interface TaxSettlementReportOptions {
  currency?: string;
  settlement?: { proFeeBps: number; referralCredits?: number };
  partialRelease?: {
    released: number;
    proFeeBps: number;
    referralCredits?: number;
  };
  priorTrancheSettlements?: PriorTrancheSettlement[];
  auditKey?: AuditKey;
  /** Report clock (epoch ms); reading does not advance the ledger. */
  atMs?: number;
}

/** Settlement report with the withholding report attached. */
export type TaxSettlementReport = SettlementReport & {
  taxWithholding: TaxWithholdingReport;
};

const CONFIG_FIELDS = new Set([
  "payeeId",
  "rateBps",
  "annualThresholdCents",
  "exempt",
  "priorYtd",
  "now",
]);
const PRIOR_YTD_FIELDS = new Set([
  "taxYear",
  "grossCents",
  "withholdingCents",
  "releaseCount",
]);
const CALC_FIELDS = new Set([
  "grossCents",
  "rateBps",
  "annualThresholdCents",
  "ytdGrossBeforeCents",
  "ytdWithholdingBeforeCents",
  "exempt",
]);
const CHANGE_FIELDS = new Set(["actor", "atMs"]);

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function assertPayeeId(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(
      `invalid tax withholding ${where}: payeeId must be a non-empty string, got ${JSON.stringify(value)}`
    );
  }
  if (value.length > MAX_PAYEE_ID_LENGTH) {
    throw new Error(
      `invalid tax withholding ${where}: payeeId must be at most ${MAX_PAYEE_ID_LENGTH} characters, got ${value.length}`
    );
  }
  return value;
}

function assertRateBps(value: unknown, where: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 10_000
  ) {
    throw new Error(
      `invalid tax withholding ${where}: rateBps must be an integer between 0 and 10000, got ${String(value)}`
    );
  }
  return value;
}

function assertNonNegativeCents(
  value: unknown,
  field: string,
  where: string
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new Error(
      `invalid tax withholding ${where}: ${field} must be a non-negative safe integer (cents), got ${String(value)}`
    );
  }
  return value;
}

function assertTaxYear(value: unknown, where: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1970 ||
    value > 9999
  ) {
    throw new Error(
      `invalid tax withholding ${where}: taxYear must be an integer year between 1970 and 9999, got ${String(value)}`
    );
  }
  return value;
}

/**
 * Pure withholding calculation for one gross release given the
 * payee's YTD position. The threshold portion is exact: only
 * gross above `annualThresholdCents` for the year is taxable, so
 * a threshold-crossing release is taxed on the excess only.
 */
export function calculateTaxWithholding(
  input: WithholdingCalculationInput
): WithholdingCalculation {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(
      "invalid tax withholding calculation: input must be an object"
    );
  }
  for (const key of Object.keys(input)) {
    if (!CALC_FIELDS.has(key)) {
      throw new Error(
        `invalid tax withholding calculation: unknown option "${key}"`
      );
    }
  }
  const grossCents = assertNonNegativeCents(
    input.grossCents,
    "grossCents",
    "calculation"
  );
  const rateBps = assertRateBps(input.rateBps, "calculation");
  const thresholdCents = assertNonNegativeCents(
    input.annualThresholdCents ?? 0,
    "annualThresholdCents",
    "calculation"
  );
  const ytdGrossBeforeCents = assertNonNegativeCents(
    input.ytdGrossBeforeCents ?? 0,
    "ytdGrossBeforeCents",
    "calculation"
  );
  const ytdWithholdingBeforeCents = assertNonNegativeCents(
    input.ytdWithholdingBeforeCents ?? 0,
    "ytdWithholdingBeforeCents",
    "calculation"
  );
  if (ytdWithholdingBeforeCents > ytdGrossBeforeCents) {
    throw new Error(
      `invalid tax withholding calculation: ytdWithholdingBeforeCents ${ytdWithholdingBeforeCents} exceeds ytdGrossBeforeCents ${ytdGrossBeforeCents}`
    );
  }
  const exempt = input.exempt ?? false;
  if (typeof exempt !== "boolean") {
    throw new Error(
      `invalid tax withholding calculation: exempt must be a boolean, got ${typeof input.exempt}`
    );
  }

  // Portion of this release above the year's exempt threshold.
  // BigInt keeps the crossing arithmetic exact at safe-integer
  // scale; the result is bounded by grossCents.
  const aboveThreshold = BigInt(ytdGrossBeforeCents) + BigInt(grossCents) -
    BigInt(thresholdCents);
  const taxableCents = exempt
    ? 0
    : aboveThreshold <= 0n
      ? 0
      : aboveThreshold > BigInt(grossCents)
        ? grossCents
        : Number(aboveThreshold);
  const withholdingCents = Number(
    (BigInt(taxableCents) * BigInt(rateBps) + 5000n) / 10_000n
  );
  const reason: WithholdingReason =
    grossCents === 0
      ? "zero-gross"
      : exempt
        ? "exempt"
        : taxableCents === 0
          ? "below-threshold"
          : rateBps === 0
            ? "zero-rate"
            : "withheld";
  return {
    grossCents,
    taxableCents,
    exemptPortionCents: grossCents - taxableCents,
    withholdingCents,
    netCents: grossCents - withholdingCents,
    rateBps,
    reason,
    ytdGrossBeforeCents,
    ytdGrossAfterCents: ytdGrossBeforeCents + grossCents,
    ytdWithholdingAfterCents:
      ytdWithholdingBeforeCents + withholdingCents,
  };
}

function entryHash(
  entry: Omit<TaxWithholdingAuditEntry, "hash">
): string {
  const canonical = JSON.stringify([
    entry.seq,
    entry.kind,
    entry.at,
    entry.actor ?? null,
    entry.event ?? null,
    entry.taxYear ?? null,
    entry.grossCents ?? null,
    entry.withholdingCents ?? null,
    entry.netCents ?? null,
    entry.rateBps ?? null,
    entry.basis,
    entry.prevHash,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Verify a tax-withholding audit log's hash chain. Returns
 * `false` on any break (including a malformed entry) rather than
 * throwing, mirroring `verifyHistoryChain`.
 */
export function verifyTaxWithholdingAuditLog(
  entries: readonly TaxWithholdingAuditEntry[]
): boolean {
  if (!Array.isArray(entries)) return false;
  let prevHash = "genesis";
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry === null || typeof entry !== "object") return false;
    if (entry.seq !== i + 1) return false;
    if (entry.prevHash !== prevHash) return false;
    const { hash, ...rest } = entry;
    if (typeof hash !== "string" || entryHash(rest) !== hash) return false;
    prevHash = hash;
  }
  return true;
}

interface YearState {
  grossCents: number;
  withholdingCents: number;
  releaseCount: number;
}

/**
 * The tax-withholding ledger for one escrow / payee. Build one
 * with {@link openTaxWithholding}; route dispatches through
 * `dispatch` so every release withholds and accumulates YTD.
 * All timestamps are logical and never move backwards.
 */
export class TaxWithholdingLedger {
  private readonly _escrow: Escrow;
  private readonly _payeeId: string;
  private readonly _thresholdCents: number;
  private readonly _clock: () => number;
  private _rateBps: number;
  private _exempt: boolean;
  private readonly _years = new Map<number, YearState>();
  private readonly _records: TaxWithholdingRecord[] = [];
  private readonly _audit: TaxWithholdingAuditEntry[] = [];
  private _lastObservedMs: number | undefined;

  constructor(escrow: Escrow, config: TaxWithholdingConfig) {
    if (!(escrow instanceof Escrow)) {
      throw new Error(
        `invalid tax withholding: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`
      );
    }
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("invalid tax withholding config: config must be an object");
    }
    for (const key of Object.keys(config)) {
      if (!CONFIG_FIELDS.has(key)) {
        throw new Error(`invalid tax withholding config: unknown option "${key}"`);
      }
    }
    this._payeeId = assertPayeeId(config.payeeId, "config");
    this._rateBps = assertRateBps(config.rateBps, "config");
    this._thresholdCents = assertNonNegativeCents(
      config.annualThresholdCents ?? 0,
      "annualThresholdCents",
      "config"
    );
    const exempt = config.exempt ?? false;
    if (typeof exempt !== "boolean") {
      throw new Error(
        `invalid tax withholding config: exempt must be a boolean, got ${typeof config.exempt}`
      );
    }
    this._exempt = exempt;
    if (config.now !== undefined && typeof config.now !== "function") {
      throw new Error(
        `invalid tax withholding config: now must be a function, got ${typeof config.now}`
      );
    }
    this._escrow = escrow;
    this._clock = config.now ?? (() => Date.now());

    let seedBasis = "";
    if (config.priorYtd !== undefined) {
      const prior = config.priorYtd;
      if (prior === null || typeof prior !== "object" || Array.isArray(prior)) {
        throw new Error(
          "invalid tax withholding config: priorYtd must be an object"
        );
      }
      for (const key of Object.keys(prior)) {
        if (!PRIOR_YTD_FIELDS.has(key)) {
          throw new Error(
            `invalid tax withholding config: unknown priorYtd option "${key}"`
          );
        }
      }
      const taxYear = assertTaxYear(prior.taxYear, "config priorYtd");
      const grossCents = assertNonNegativeCents(
        prior.grossCents,
        "priorYtd.grossCents",
        "config"
      );
      const withholdingCents = assertNonNegativeCents(
        prior.withholdingCents,
        "priorYtd.withholdingCents",
        "config"
      );
      if (withholdingCents > grossCents) {
        throw new Error(
          `invalid tax withholding config: priorYtd.withholdingCents ${withholdingCents} exceeds priorYtd.grossCents ${grossCents}`
        );
      }
      const releaseCount = assertNonNegativeCents(
        prior.releaseCount ?? 0,
        "priorYtd.releaseCount",
        "config"
      );
      this._years.set(taxYear, { grossCents, withholdingCents, releaseCount });
      seedBasis =
        `; seeded ${taxYear} YTD gross ${grossCents} cents, ` +
        `withheld ${withholdingCents} cents over ${releaseCount} releases`;
    }

    const at = this._readClock(undefined, "open");
    this._observe(at);
    this._append("opened", at, {
      rateBps: this._rateBps,
      basis:
        `tax withholding opened for escrow ${escrow.id}, payee ` +
        `${this._payeeId}, rate ${this._rateBps} bps, annual threshold ` +
        `${this._thresholdCents} cents${exempt ? ", exempt" : ""}${seedBasis}`,
    });
  }

  /** The escrow this ledger withholds releases for. */
  get escrow(): Escrow {
    return this._escrow;
  }

  get payeeId(): string {
    return this._payeeId;
  }

  /** Current withholding rate in basis points. */
  get rateBps(): number {
    return this._rateBps;
  }

  get exempt(): boolean {
    return this._exempt;
  }

  /**
   * Preview the withholding on a gross amount under the current
   * rate/exemption and the YTD position of the tax year at
   * `atMs` (default: the ledger clock). Reading does not advance
   * the logical clock and records nothing.
   */
  preview(grossCents: number, atMs?: number): WithholdingCalculation {
    const at = this._readClock(atMs, "preview");
    const year = this._years.get(new Date(at).getUTCFullYear());
    return calculateTaxWithholding({
      grossCents,
      rateBps: this._rateBps,
      annualThresholdCents: this._thresholdCents,
      ytdGrossBeforeCents: year?.grossCents ?? 0,
      ytdWithholdingBeforeCents: year?.withholdingCents ?? 0,
      exempt: this._exempt,
    });
  }

  /**
   * Change the withholding rate for subsequent releases.
   * Re-setting the current rate is a no-op (no audit entry).
   */
  setRate(rateBps: number, opts?: TaxWithholdingChangeOptions): number {
    const { actor, at } = this._changeContext(opts, "setRate");
    const next = assertRateBps(rateBps, "setRate");
    if (next === this._rateBps) return this._rateBps;
    const previous = this._rateBps;
    this._rateBps = next;
    this._append("rate-changed", at, {
      actor,
      rateBps: next,
      basis: `withholding rate changed from ${previous} bps to ${next} bps for payee ${this._payeeId}`,
    });
    return this._rateBps;
  }

  /**
   * Change exemption for subsequent releases. YTD gross keeps
   * accumulating either way. Re-setting the current value is a
   * no-op (no audit entry).
   */
  setExempt(exempt: boolean, opts?: TaxWithholdingChangeOptions): boolean {
    const { actor, at } = this._changeContext(opts, "setExempt");
    if (typeof exempt !== "boolean") {
      throw new Error(
        `invalid tax withholding setExempt: exempt must be a boolean, got ${typeof exempt}`
      );
    }
    if (exempt === this._exempt) return this._exempt;
    this._exempt = exempt;
    this._append("exemption-changed", at, {
      actor,
      rateBps: this._rateBps,
      basis: exempt
        ? `payee ${this._payeeId} marked exempt; withholding suspended, YTD tracking continues`
        : `payee ${this._payeeId} exemption revoked; withholding resumes at ${this._rateBps} bps`,
    });
    return this._exempt;
  }

  /**
   * Dispatch an escrow event through the ledger. Mirrors
   * `Escrow.dispatch(event, note, amount, opts)`. Release-class
   * events are calculated before dispatch and recorded only when
   * the escrow appends history; an idempotent redelivery records
   * nothing twice. Non-release events pass through untouched.
   */
  dispatch(
    event: EscrowEvent,
    note?: string,
    amount?: number,
    opts?: DispatchOptions
  ): EscrowState {
    const at = this._dispatchTimeMs(opts);
    this._observe(at);
    if (!RELEASE_EVENT_SET.has(event)) {
      return this._escrow.dispatch(event, note, amount, {
        ...opts,
        at: opts?.at ?? iso(at),
      });
    }
    const grossCents = this._releaseAmountCents(event, amount, opts);
    if (grossCents === undefined) {
      // Amount not derivable (e.g. PARTIAL_RELEASE without an
      // amount): let the escrow raise its own named error.
      return this._escrow.dispatch(event, note, amount, {
        ...opts,
        at: opts?.at ?? iso(at),
      });
    }
    const taxYear = new Date(at).getUTCFullYear();
    const year = this._years.get(taxYear);
    const calculation = calculateTaxWithholding({
      grossCents,
      rateBps: this._rateBps,
      annualThresholdCents: this._thresholdCents,
      ytdGrossBeforeCents: year?.grossCents ?? 0,
      ytdWithholdingBeforeCents: year?.withholdingCents ?? 0,
      exempt: this._exempt,
    });
    const historyBefore = this._escrow.history.length;
    const state = this._escrow.dispatch(event, note, amount, {
      ...opts,
      at: opts?.at ?? iso(at),
    });
    if (this._escrow.history.length === historyBefore) {
      // Idempotent redelivery: no history appended, so YTD must
      // not be counted a second time.
      return state;
    }
    const nextYear: YearState = {
      grossCents: calculation.ytdGrossAfterCents,
      withholdingCents: calculation.ytdWithholdingAfterCents,
      releaseCount: (year?.releaseCount ?? 0) + 1,
    };
    this._years.set(taxYear, nextYear);
    const record: TaxWithholdingRecord = {
      seq: this._records.length + 1,
      historySeq: this._escrow.history[this._escrow.history.length - 1]!.seq,
      event,
      at: iso(at),
      taxYear,
      grossCents: calculation.grossCents,
      taxableCents: calculation.taxableCents,
      withholdingCents: calculation.withholdingCents,
      netCents: calculation.netCents,
      rateBps: calculation.rateBps,
      reason: calculation.reason,
      ytdGrossCents: nextYear.grossCents,
      ytdWithholdingCents: nextYear.withholdingCents,
      ytdNetCents: nextYear.grossCents - nextYear.withholdingCents,
    };
    this._records.push(record);
    this._append("release-withheld", at, {
      actor: opts?.actor,
      event,
      taxYear,
      grossCents: record.grossCents,
      withholdingCents: record.withholdingCents,
      netCents: record.netCents,
      rateBps: record.rateBps,
      basis:
        `${event} gross ${record.grossCents} cents, taxable ` +
        `${record.taxableCents}, withheld ${record.withholdingCents} ` +
        `(${record.reason}, ${record.rateBps} bps), net ${record.netCents}; ` +
        `${taxYear} YTD gross ${record.ytdGrossCents}, withheld ` +
        `${record.ytdWithholdingCents}`,
    });
    return state;
  }

  /** Every recorded release withholding, in order (detached). */
  records(): TaxWithholdingRecord[] {
    return this._records.map((record) => ({ ...record }));
  }

  /** YTD totals for one tax year (zeros when unseen). */
  ytd(taxYear: number): TaxYtdTotals {
    const year = assertTaxYear(taxYear, "ytd");
    return this._yearTotals(year, this._years.get(year));
  }

  /**
   * Cumulative report across all tax years. Reading does not
   * advance the logical clock; `atMs` is accepted for symmetry
   * with the other overlays and validated when supplied.
   */
  report(atMs?: number): TaxWithholdingReport {
    this._readClock(atMs, "report");
    const years = [...this._years.keys()]
      .sort((a, b) => a - b)
      .map((taxYear) => this._yearTotals(taxYear, this._years.get(taxYear)));
    const totalGrossCents = years.reduce((sum, y) => sum + y.grossCents, 0);
    const totalWithholdingCents = years.reduce(
      (sum, y) => sum + y.withholdingCents,
      0
    );
    const totalNetCents = years.reduce((sum, y) => sum + y.netCents, 0);
    return {
      payeeId: this._payeeId,
      rateBps: this._rateBps,
      exempt: this._exempt,
      annualThresholdCents: this._thresholdCents,
      releaseCount: this._records.length,
      totalGrossCents,
      totalWithholdingCents,
      totalNetCents,
      reconciled: totalNetCents + totalWithholdingCents === totalGrossCents,
      years,
    };
  }

  /** Detached copies of the hash-chained audit log, in order. */
  auditLog(): TaxWithholdingAuditEntry[] {
    return this._audit.map((entry) => Object.freeze({ ...entry }));
  }

  /**
   * The standard settlement report with the withholding report
   * attached as `taxWithholding`, so YTD totals travel with the
   * settlement record.
   */
  settlementReport(
    deposit: FeeBreakdown,
    opts?: TaxSettlementReportOptions
  ): TaxSettlementReport {
    const report = buildSettlementReport({
      escrowId: this._escrow.id,
      history: this._escrow.history,
      finalState: this._escrow.state,
      deposit,
      ...(opts?.currency !== undefined ? { currency: opts.currency } : {}),
      ...(opts?.settlement !== undefined
        ? { settlement: opts.settlement }
        : {}),
      ...(opts?.partialRelease !== undefined
        ? { partialRelease: opts.partialRelease }
        : {}),
      ...(opts?.priorTrancheSettlements !== undefined
        ? { priorTrancheSettlements: opts.priorTrancheSettlements }
        : {}),
      ...(opts?.auditKey !== undefined ? { auditKey: opts.auditKey } : {}),
    });
    return { ...report, taxWithholding: this.report(opts?.atMs) };
  }

  /**
   * Plain webhook payload for one recorded release (default: the
   * latest), carrying gross / withheld / net and YTD after.
   * Unsigned — the caller's transport signs and delivers it.
   */
  webhookPayload(recordSeq?: number): TaxWithholdingWebhookPayload {
    const record =
      recordSeq === undefined
        ? this._records[this._records.length - 1]
        : this._records.find((entry) => entry.seq === recordSeq);
    if (record === undefined) {
      throw new Error(
        recordSeq === undefined
          ? `no tax withholding release recorded for escrow ${this._escrow.id} yet (webhookPayload)`
          : `unknown tax withholding release: seq ${String(recordSeq)} is not recorded for escrow ${this._escrow.id} (webhookPayload)`
      );
    }
    return {
      event: "escrow.tax_withholding",
      escrowId: this._escrow.id,
      payeeId: this._payeeId,
      recordSeq: record.seq,
      historySeq: record.historySeq,
      releaseEvent: record.event,
      taxYear: record.taxYear,
      grossCents: record.grossCents,
      taxableCents: record.taxableCents,
      withholdingCents: record.withholdingCents,
      netCents: record.netCents,
      rateBps: record.rateBps,
      reason: record.reason,
      ytdGrossCents: record.ytdGrossCents,
      ytdWithholdingCents: record.ytdWithholdingCents,
      ytdNetCents: record.ytdNetCents,
      at: record.at,
    };
  }

  private _yearTotals(
    taxYear: number,
    year: YearState | undefined
  ): TaxYtdTotals {
    const grossCents = year?.grossCents ?? 0;
    const withholdingCents = year?.withholdingCents ?? 0;
    return {
      taxYear,
      grossCents,
      withholdingCents,
      netCents: grossCents - withholdingCents,
      releaseCount: year?.releaseCount ?? 0,
      thresholdCents: this._thresholdCents,
      thresholdRemainingCents: Math.max(
        0,
        this._thresholdCents - grossCents
      ),
      effectiveRateBps:
        grossCents === 0
          ? 0
          : Number(
              (BigInt(withholdingCents) * 10_000n +
                BigInt(grossCents) / 2n) /
                BigInt(grossCents)
            ),
    };
  }

  private _releaseAmountCents(
    event: EscrowEvent,
    amount: number | undefined,
    opts?: DispatchOptions
  ): number | undefined {
    if (event === "PARTIAL_RELEASE") {
      if (amount === undefined || !Number.isFinite(amount) || amount <= 0) {
        return undefined;
      }
      return toMinorUnits(amount);
    }
    if (event === "ARBITRATE_SPLIT") {
      const creatorCents = opts?.split?.creatorCents;
      if (creatorCents === undefined) {
        throw new Error(
          `tax withholding: ARBITRATE_SPLIT through the ledger requires opts.split.creatorCents so the creator leg can be withheld on, escrow ${this._escrow.id}`
        );
      }
      if (!Number.isSafeInteger(creatorCents) || creatorCents < 0) {
        return undefined;
      }
      return creatorCents;
    }
    // RELEASE / ARBITRATE_RELEASE pay the still-locked balance.
    try {
      return toMinorUnits(
        lockedBalanceFromHistory(this._escrow.history, this._escrow.id)
      );
    } catch {
      return undefined;
    }
  }

  private _changeContext(
    opts: TaxWithholdingChangeOptions | undefined,
    where: string
  ): { actor?: string; at: number } {
    if (opts !== undefined) {
      if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
        throw new Error(
          `invalid tax withholding ${where} options: options must be an object`
        );
      }
      for (const key of Object.keys(opts)) {
        if (!CHANGE_FIELDS.has(key)) {
          throw new Error(
            `invalid tax withholding ${where} options: unknown option "${key}"`
          );
        }
      }
    }
    const actor = opts?.actor;
    if (actor !== undefined) {
      if (typeof actor !== "string" || actor.length === 0) {
        throw new Error(
          `invalid tax withholding ${where} options: actor must be a non-empty string, got ${JSON.stringify(actor)}`
        );
      }
      if (actor.length > MAX_ACTOR_LENGTH) {
        throw new Error(
          `invalid tax withholding ${where} options: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${actor.length}`
        );
      }
    }
    const at = this._readClock(opts?.atMs, where);
    this._observe(at);
    return { ...(actor !== undefined ? { actor } : {}), at };
  }

  private _dispatchTimeMs(opts?: DispatchOptions): number {
    if (opts?.at !== undefined) {
      const ms =
        opts.at instanceof Date ? opts.at.getTime() : Date.parse(opts.at);
      if (!Number.isFinite(ms)) {
        throw new Error(
          `invalid tax withholding dispatch: at must be a valid timestamp, got ${JSON.stringify(opts.at)}`
        );
      }
      return ms;
    }
    return this._readClock(undefined, "dispatch");
  }

  private _readClock(atMs: number | undefined, where: string): number {
    const at = atMs ?? this._clock();
    if (typeof at !== "number" || !Number.isFinite(at)) {
      throw new Error(
        `invalid tax withholding ${where}: timestamp must be a finite number of epoch milliseconds, got ${String(at)}`
      );
    }
    return at;
  }

  private _observe(at: number): void {
    if (this._lastObservedMs !== undefined && at < this._lastObservedMs) {
      throw new Error(
        `tax withholding clock moved backwards: ${iso(at)} is before the last observed ${iso(this._lastObservedMs)}`
      );
    }
    this._lastObservedMs = at;
  }

  private _append(
    kind: TaxWithholdingAuditKind,
    atMs: number,
    fields: {
      actor?: string | undefined;
      event?: EscrowEvent | undefined;
      taxYear?: number | undefined;
      grossCents?: number | undefined;
      withholdingCents?: number | undefined;
      netCents?: number | undefined;
      rateBps?: number | undefined;
      basis: string;
    }
  ): TaxWithholdingAuditEntry {
    const prevHash =
      this._audit.length === 0
        ? "genesis"
        : this._audit[this._audit.length - 1]!.hash;
    const rest: Omit<TaxWithholdingAuditEntry, "hash"> = {
      seq: this._audit.length + 1,
      kind,
      at: iso(atMs),
      ...(fields.actor !== undefined ? { actor: fields.actor } : {}),
      ...(fields.event !== undefined ? { event: fields.event } : {}),
      ...(fields.taxYear !== undefined ? { taxYear: fields.taxYear } : {}),
      ...(fields.grossCents !== undefined
        ? { grossCents: fields.grossCents }
        : {}),
      ...(fields.withholdingCents !== undefined
        ? { withholdingCents: fields.withholdingCents }
        : {}),
      ...(fields.netCents !== undefined ? { netCents: fields.netCents } : {}),
      ...(fields.rateBps !== undefined ? { rateBps: fields.rateBps } : {}),
      basis: fields.basis,
      prevHash,
    };
    const entry: TaxWithholdingAuditEntry = {
      ...rest,
      hash: entryHash(rest),
    };
    this._audit.push(entry);
    return Object.freeze({ ...entry });
  }
}

/**
 * Open a tax-withholding ledger on an escrow; see
 * {@link TaxWithholdingLedger} for the lifecycle and the honesty
 * boundaries (caller-configured rate/threshold, not tax advice,
 * in-memory YTD state).
 */
export function openTaxWithholding(
  escrow: Escrow,
  config: TaxWithholdingConfig
): TaxWithholdingLedger {
  return new TaxWithholdingLedger(escrow, config);
}
