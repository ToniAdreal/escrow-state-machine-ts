/**
 * Multi-party split payout waterfall (backlog #1905).
 *
 * A release paid exactly one party: "the creator". Real marketplace
 * settlement is a waterfall — a platform fixed fee, the seller's
 * percentage share, an affiliate's cut — and every cent of the
 * released amount must land somewhere named, or reconciliation
 * breaks. This module is that allocation layer:
 *
 * - Rules are `fixed` (integer cents, paid first, in priority
 *   order) and `percent` (basis points of what remains after the
 *   fixed tier). Percent shares must sum to exactly 10000 bps —
 *   over- or under-subscribed rule sets are rejected fail-closed
 *   at configuration time, never silently normalised. A fixed-only
 *   rule set must sum to the release amount exactly, per release.
 * - Allocation is integer minor units end to end. Percent shares
 *   use the largest-remainder method: each share floors, then the
 *   leftover cents go one each to the largest fractional
 *   remainders, ties broken by priority then declaration order.
 *   The lines therefore always sum to exactly the release amount
 *   (`totalAllocatedCents === amountCents`), deterministically —
 *   the same amount and rules always produce the same lines.
 * - `openSplitPayout(escrow, config)` wraps an escrow: release-
 *   class dispatches routed through `dispatch(...)` (`RELEASE`,
 *   `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`, `ARBITRATE_SPLIT`)
 *   are allocated independently per release (each milestone
 *   tranche splits on its own), recorded, and accumulated into a
 *   cumulative per-beneficiary report. The allocation is computed
 *   and validated *before* the escrow dispatch, so a rule set
 *   that cannot allocate a release (fixed fees above the tranche)
 *   blocks the release by name and leaves the escrow untouched.
 *   An idempotent redelivery that appends no history records no
 *   second allocation. Refunds and expiry are never split and
 *   never blocked — refunded money returns to the sponsor whole.
 * - Payout-destination cooldown composes per beneficiary: with
 *   `cooldownMs` set, a beneficiary added by `replaceRules`, or
 *   an existing beneficiary whose destination changes (or is first
 *   set after opening), arms a cooldown during which release-
 *   class dispatches are rejected by name — a brand-new payout
 *   destination cannot receive split funds the moment it appears,
 *   the same account-takeover defence as the single-destination
 *   guard (#1881), applied to every split beneficiary.
 *   Destinations supplied at opening are setup and exempt; the
 *   boundary is exact (a release at `armedAt + cooldownMs` is
 *   allowed). Re-setting the same destination is a no-op.
 * - `settlementReport(deposit, opts)` attaches the cumulative
 *   split report (per-beneficiary settlement lines) to the
 *   standard settlement report, and `webhookPayload(...)` renders
 *   the latest (or a named) release allocation as a plain payload
 *   object with per-beneficiary lines for the caller's webhook
 *   transport. Every opening, rule replacement, destination
 *   change, allocation, and blocked release appends to a SHA-256
 *   hash-chained audit log (`auditLog()`, checked by
 *   `verifySplitPayoutAuditLog`).
 *
 * Honesty notes: this is a single-process allocation overlay, not
 * an on-chain split contract and not a payment processor — it
 * computes and records who each cent belongs to; moving the money
 * (and signing/delivering webhooks) is the caller's transport.
 * `webhookPayload` is an unsigned plain object, not the signed
 * `escrow.settled` payload. It only binds dispatches routed
 * through the waterfall: a caller holding the raw `Escrow` can
 * still release unsplit, so production use must route releases
 * through it. Beneficiary ids and destinations are caller-asserted
 * opaque strings, stored verbatim — pass identifiers, never
 * secrets. The waterfall is in-memory orchestration state, not
 * part of the escrow snapshot; a caller persisting escrows across
 * restarts must persist the audit log (or rebuild from it) itself,
 * or a restart silently drops cumulative split totals and any
 * active beneficiary cooldown.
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
import { MAX_PAYOUT_DESTINATION_LENGTH } from "./payoutDestination.js";

/** Longest accepted beneficiary id string. */
export const MAX_BENEFICIARY_ID_LENGTH = 128;

/** Most split rules accepted in one rule set. */
export const MAX_SPLIT_RULES = 100;

/**
 * Events that pay the creator leg and therefore split through the
 * waterfall. `ARBITRATE_SPLIT` splits its creator leg
 * (`opts.split.creatorCents`, required through the
 * waterfall); refunds and expiry return funds to the sponsor and
 * are never split.
 */
export const SPLIT_RELEASE_EVENTS: readonly EscrowEvent[] = Object.freeze([
  "RELEASE",
  "PARTIAL_RELEASE",
  "ARBITRATE_RELEASE",
  "ARBITRATE_SPLIT",
]);

const RELEASE_EVENT_SET: ReadonlySet<EscrowEvent> = new Set(
  SPLIT_RELEASE_EVENTS
);

/** One split rule: a fixed fee, or a percentage share in bps. */
export type SplitPayoutRule =
  | {
      beneficiaryId: string;
      kind: "fixed";
      /** Fixed amount in integer cents, paid before percent shares. */
      fixedCents: number;
      /** Lower pays first within the fixed tier. Default: declaration order. */
      priority?: number;
    }
  | {
      beneficiaryId: string;
      kind: "percent";
      /** Share of the post-fixed remainder, in basis points (10000 = 100%). */
      basisPoints: number;
      /** Lower wins largest-remainder ties. Default: declaration order. */
      priority?: number;
    };

/** A validated rule with its priority resolved. */
export type NormalizedSplitPayoutRule = SplitPayoutRule & { priority: number };

/** One beneficiary's line in a split allocation. */
export interface SplitPayoutLine {
  beneficiaryId: string;
  kind: "fixed" | "percent";
  priority: number;
  /** Rule echo: fixed cents for fixed lines. */
  fixedCents?: number;
  /** Rule echo: basis points for percent lines. */
  basisPoints?: number;
  /** Allocated integer cents. Lines sum to the release amount. */
  amountCents: number;
  /**
   * 1 when this percent line received a largest-remainder cent,
   * else 0. Always 0 on fixed lines.
   */
  roundingCents: number;
}

/** The allocation of one release amount across the rule set. */
export interface SplitPayoutAllocation {
  /** Release amount allocated, integer cents. */
  amountCents: number;
  /** Sum of the fixed tier, integer cents. */
  fixedTotalCents: number;
  /** Amount the percent shares divided (amount minus fixed tier). */
  percentBaseCents: number;
  /** Per-beneficiary lines, fixed tier first, each tier by priority. */
  lines: SplitPayoutLine[];
  /** Sum of the lines; always equals `amountCents`. */
  totalAllocatedCents: number;
}

/** Configuration for {@link openSplitPayout}. */
export interface SplitPayoutConfig {
  /** The split rules. Percent shares must sum to exactly 10000 bps. */
  rules: SplitPayoutRule[];
  /**
   * Cooldown in milliseconds armed when a beneficiary is added or
   * a destination changes / is first set after opening. Default 0
   * (disabled). Destinations supplied here at opening are exempt.
   */
  cooldownMs?: number;
  /** Initial payout destinations by beneficiary id (setup, exempt). */
  destinations?: Record<string, string>;
  /** Clock override (epoch ms); defaults to `Date.now()`. */
  now?: () => number;
}

/** Options for rule replacement / destination changes. */
export interface SplitPayoutChangeOptions {
  /** Caller-asserted actor recorded on the audit entry. */
  actor?: string;
  /** Logical timestamp (epoch ms); defaults to the waterfall clock. */
  atMs?: number;
  /** Destinations for (new) beneficiaries, on `replaceRules`. */
  destinations?: Record<string, string>;
}

/** One recorded release allocation. */
export interface SplitPayoutRelease {
  /** 1-based allocation sequence within this waterfall. */
  seq: number;
  /** Escrow history seq of the release dispatch. */
  historySeq: number;
  event: EscrowEvent;
  /** Canonical ISO logical time of the release. */
  at: string;
  amountCents: number;
  lines: SplitPayoutLine[];
  totalAllocatedCents: number;
}

/** Cumulative per-beneficiary settlement line. */
export interface SplitPayoutBeneficiaryTotal {
  beneficiaryId: string;
  /** Cumulative allocated cents across all recorded releases. */
  totalCents: number;
  /** Releases this beneficiary received a line in. */
  releaseCount: number;
  /** Whether the beneficiary is in the current rule set. */
  current: boolean;
  /** Registered payout destination, when set. */
  destination?: string;
  /** Cooldown end, present while a cooldown is armed. */
  cooldownUntil?: string;
  /** True while the cooldown is active at the report read time. */
  cooldownActive: boolean;
}

/** Cumulative split report across every recorded release. */
export interface SplitPayoutReport {
  releaseCount: number;
  /** Sum of release amounts allocated, integer cents. */
  totalReleasedCents: number;
  /** Sum of all lines; equals `totalReleasedCents` when reconciled. */
  totalAllocatedCents: number;
  /** True when allocated equals released to the cent. */
  reconciled: boolean;
  /** Per-beneficiary cumulative lines, current rules first by priority. */
  beneficiaries: SplitPayoutBeneficiaryTotal[];
  /** The current rule set, priorities resolved. */
  rules: NormalizedSplitPayoutRule[];
}

/** The kinds of split-payout audit entries. */
export type SplitPayoutAuditKind =
  | "opened"
  | "rules-replaced"
  | "destination-changed"
  | "release-allocated"
  | "release-blocked";

/** One append-only, hash-chained audit entry. */
export interface SplitPayoutAuditEntry {
  seq: number;
  kind: SplitPayoutAuditKind;
  at: string;
  actor?: string;
  event?: EscrowEvent;
  beneficiaryId?: string;
  amountCents?: number;
  totalAllocatedCents?: number;
  cooldownUntil?: string;
  basis: string;
  prevHash: string;
  hash: string;
}

/** A settlement report with the cumulative split report attached. */
export type SplitSettlementReport = SettlementReport & {
  splitPayouts: SplitPayoutReport;
};

/** Options for {@link SplitPayoutWaterfall.settlementReport}. */
export interface SplitSettlementReportOptions {
  currency?: string;
  settlement?: { proFeeBps: number; referralCredits?: number };
  partialRelease?: {
    released: number;
    proFeeBps: number;
    referralCredits?: number;
  };
  priorTrancheSettlements?: PriorTrancheSettlement[];
  auditKey?: AuditKey;
  atMs?: number;
}

/** Plain (unsigned) webhook payload for one split release. */
export interface SplitPayoutWebhookPayload {
  event: "escrow.split_payout";
  escrowId: string;
  /** Allocation sequence within the waterfall. */
  splitSeq: number;
  /** Escrow history seq of the release dispatch. */
  historySeq: number;
  releaseEvent: EscrowEvent;
  amountCents: number;
  totalAllocatedCents: number;
  lines: SplitPayoutLine[];
  at: string;
}

const CONFIG_FIELDS = new Set(["rules", "cooldownMs", "destinations", "now"]);
const CHANGE_FIELDS = new Set(["actor", "atMs", "destinations"]);
const FIXED_RULE_FIELDS = new Set([
  "beneficiaryId",
  "kind",
  "fixedCents",
  "priority",
]);
const PERCENT_RULE_FIELDS = new Set([
  "beneficiaryId",
  "kind",
  "basisPoints",
  "priority",
]);

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function assertBeneficiaryId(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `invalid split payout ${where}: beneficiaryId must be a non-empty string, got ${JSON.stringify(value)}`
    );
  }
  const id = value.trim();
  if (id.length > MAX_BENEFICIARY_ID_LENGTH) {
    throw new Error(
      `invalid split payout ${where}: beneficiaryId must be at most ${MAX_BENEFICIARY_ID_LENGTH} characters, got ${id.length}`
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(id)) {
    throw new Error(
      `invalid split payout ${where}: beneficiaryId must not contain control characters`
    );
  }
  return id;
}

function assertDestination(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(
      `invalid split payout ${where}: destination must be a non-empty string, got ${JSON.stringify(value)}`
    );
  }
  const destination = value.trim();
  if (destination.length > MAX_PAYOUT_DESTINATION_LENGTH) {
    throw new Error(
      `invalid split payout ${where}: destination must be at most ${MAX_PAYOUT_DESTINATION_LENGTH} characters, got ${destination.length}`
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(destination)) {
    throw new Error(
      `invalid split payout ${where}: destination must not contain control characters`
    );
  }
  return destination;
}

/**
 * Validate a split rule set fail-closed and return normalized
 * copies with priorities resolved (default: declaration order).
 * Percent shares, when present, must sum to exactly 10000 bps;
 * beneficiary ids must be unique; unknown fields are rejected.
 */
export function validateSplitPayoutRules(
  rules: SplitPayoutRule[]
): NormalizedSplitPayoutRule[] {
  if (!Array.isArray(rules) || rules.length === 0) {
    throw new Error(
      "invalid split payout rules: rules must be a non-empty array"
    );
  }
  if (rules.length > MAX_SPLIT_RULES) {
    throw new Error(
      `invalid split payout rules: at most ${MAX_SPLIT_RULES} rules, got ${rules.length}`
    );
  }
  const seen = new Set<string>();
  let percentTotal = 0;
  let percentCount = 0;
  const normalized = rules.map((rule, index) => {
    if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
      throw new Error(
        `invalid split payout rules: rule ${index} must be an object`
      );
    }
    const fields =
      rule.kind === "fixed"
        ? FIXED_RULE_FIELDS
        : rule.kind === "percent"
          ? PERCENT_RULE_FIELDS
          : undefined;
    if (fields === undefined) {
      throw new Error(
        `invalid split payout rules: rule ${index} kind must be "fixed" or "percent", got ${JSON.stringify(rule.kind)}`
      );
    }
    for (const key of Object.keys(rule)) {
      if (!fields.has(key)) {
        throw new Error(
          `invalid split payout rules: rule ${index} has unknown field "${key}"`
        );
      }
    }
    const beneficiaryId = assertBeneficiaryId(
      rule.beneficiaryId,
      `rules: rule ${index}`
    );
    if (seen.has(beneficiaryId)) {
      throw new Error(
        `invalid split payout rules: duplicate beneficiaryId "${beneficiaryId}" — one rule per beneficiary`
      );
    }
    seen.add(beneficiaryId);
    const priority = rule.priority ?? index;
    if (!Number.isSafeInteger(priority) || priority < 0) {
      throw new Error(
        `invalid split payout rules: rule ${index} priority must be a non-negative integer, got ${String(rule.priority)}`
      );
    }
    if (rule.kind === "fixed") {
      if (!Number.isSafeInteger(rule.fixedCents) || rule.fixedCents <= 0) {
        throw new Error(
          `invalid split payout rules: rule ${index} fixedCents must be a positive integer number of cents, got ${String(rule.fixedCents)}`
        );
      }
      return {
        beneficiaryId,
        kind: "fixed" as const,
        fixedCents: rule.fixedCents,
        priority,
      };
    }
    if (
      !Number.isSafeInteger(rule.basisPoints) ||
      rule.basisPoints <= 0 ||
      rule.basisPoints > 10_000
    ) {
      throw new Error(
        `invalid split payout rules: rule ${index} basisPoints must be an integer in 1..10000, got ${String(rule.basisPoints)}`
      );
    }
    percentTotal += rule.basisPoints;
    percentCount += 1;
    return {
      beneficiaryId,
      kind: "percent" as const,
      basisPoints: rule.basisPoints,
      priority,
    };
  });
  if (percentCount > 0 && percentTotal !== 10_000) {
    throw new Error(
      `invalid split payout rules: percent shares must sum to exactly 10000 basis points, got ${percentTotal} — refusing to normalise an ${percentTotal > 10_000 ? "over" : "under"}-subscribed waterfall`
    );
  }
  return normalized;
}

/**
 * Allocate one release amount across a rule set in integer cents.
 * Fixed rules are paid first (priority order); percent shares
 * divide the remainder by largest remainder, ties by priority
 * then declaration order. Lines always sum to `amountCents`
 * exactly. Throws by name when the fixed tier exceeds the amount,
 * or a fixed-only rule set does not sum to the amount.
 */
export function allocateSplitPayout(
  amountCents: number,
  rules: SplitPayoutRule[]
): SplitPayoutAllocation {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {
    throw new Error(
      `invalid split payout allocation: amountCents must be a non-negative safe integer, got ${String(amountCents)}`
    );
  }
  const normalized = validateSplitPayoutRules(rules);
  const declared = normalized.map((rule, index) => ({ rule, index }));
  const byPriority = (
    a: (typeof declared)[number],
    b: (typeof declared)[number]
  ) => a.rule.priority - b.rule.priority || a.index - b.index;
  const fixed = declared
    .filter((entry) => entry.rule.kind === "fixed")
    .sort(byPriority);
  const percent = declared
    .filter((entry) => entry.rule.kind === "percent")
    .sort(byPriority);

  let fixedTotal = 0n;
  for (const { rule } of fixed) {
    if (rule.kind === "fixed") fixedTotal += BigInt(rule.fixedCents);
  }
  if (fixedTotal > BigInt(amountCents)) {
    throw new Error(
      `split payout fixed fees exceed release: fixed tier totals ${fixedTotal} cents against a ${amountCents} cent release — refusing to allocate a waterfall that cannot pay its fixed fees`
    );
  }
  const fixedTotalCents = Number(fixedTotal);
  const percentBaseCents = amountCents - fixedTotalCents;
  if (percent.length === 0 && percentBaseCents !== 0) {
    throw new Error(
      `split payout fixed fees do not cover release: fixed-only rules total ${fixedTotalCents} cents against a ${amountCents} cent release, leaving ${percentBaseCents} cents unallocated — add a percent share or match the fixed total`
    );
  }

  const lines: SplitPayoutLine[] = fixed.map(({ rule }) => ({
    beneficiaryId: rule.beneficiaryId,
    kind: "fixed",
    priority: rule.priority,
    fixedCents: rule.kind === "fixed" ? rule.fixedCents : 0,
    amountCents: rule.kind === "fixed" ? rule.fixedCents : 0,
    roundingCents: 0,
  }));

  if (percent.length > 0) {
    const base = BigInt(percentBaseCents);
    const shares = percent.map((entry) => {
      const rule = entry.rule;
      const bps = rule.kind === "percent" ? rule.basisPoints : 0;
      const numerator = base * BigInt(bps);
      return {
        entry,
        bps,
        floor: numerator / 10_000n,
        remainder: numerator % 10_000n,
        roundingCents: 0,
      };
    });
    let floored = 0n;
    for (const share of shares) floored += share.floor;
    let leftover = base - floored;
    const ranked = [...shares].sort((a, b) =>
      a.remainder !== b.remainder
        ? a.remainder > b.remainder
          ? -1
          : 1
        : byPriority(a.entry, b.entry)
    );
    for (const share of ranked) {
      if (leftover <= 0n) break;
      share.roundingCents = 1;
      leftover -= 1n;
    }
    for (const share of shares) {
      lines.push({
        beneficiaryId: share.entry.rule.beneficiaryId,
        kind: "percent",
        priority: share.entry.rule.priority,
        basisPoints: share.bps,
        amountCents: Number(share.floor) + share.roundingCents,
        roundingCents: share.roundingCents,
      });
    }
  }

  const totalAllocatedCents = lines.reduce(
    (sum, line) => sum + line.amountCents,
    0
  );
  return {
    amountCents,
    fixedTotalCents,
    percentBaseCents,
    lines,
    totalAllocatedCents,
  };
}

function entryHash(
  entry: Omit<SplitPayoutAuditEntry, "hash">
): string {
  const canonical = JSON.stringify([
    entry.seq,
    entry.kind,
    entry.at,
    entry.actor ?? null,
    entry.event ?? null,
    entry.beneficiaryId ?? null,
    entry.amountCents ?? null,
    entry.totalAllocatedCents ?? null,
    entry.cooldownUntil ?? null,
    entry.basis,
    entry.prevHash,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Verify a split-payout audit log's hash chain. Returns `false`
 * on any break (including a malformed entry) rather than
 * throwing, mirroring `verifyHistoryChain`.
 */
export function verifySplitPayoutAuditLog(
  entries: readonly SplitPayoutAuditEntry[]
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

interface BeneficiaryState {
  destination?: string;
  cooldownUntilMs?: number;
}

/**
 * The split payout waterfall for one escrow. Build one with
 * {@link openSplitPayout}; route dispatches through `dispatch` so
 * every release allocates across the beneficiaries. All
 * timestamps are logical and never move backwards.
 */
export class SplitPayoutWaterfall {
  private readonly _escrow: Escrow;
  private readonly _cooldownMs: number;
  private readonly _clock: () => number;
  private _rules: NormalizedSplitPayoutRule[];
  private readonly _beneficiaries = new Map<string, BeneficiaryState>();
  private readonly _releases: SplitPayoutRelease[] = [];
  private readonly _audit: SplitPayoutAuditEntry[] = [];
  private _lastObservedMs: number | undefined;

  constructor(escrow: Escrow, config: SplitPayoutConfig) {
    if (!(escrow instanceof Escrow)) {
      throw new Error(
        `invalid split payout: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`
      );
    }
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("invalid split payout config: config must be an object");
    }
    for (const key of Object.keys(config)) {
      if (!CONFIG_FIELDS.has(key)) {
        throw new Error(`invalid split payout config: unknown option "${key}"`);
      }
    }
    const cooldownMs = config.cooldownMs ?? 0;
    if (
      typeof cooldownMs !== "number" ||
      !Number.isFinite(cooldownMs) ||
      cooldownMs < 0
    ) {
      throw new Error(
        `invalid split payout config: cooldownMs must be a non-negative finite number of milliseconds, got ${String(config.cooldownMs)}`
      );
    }
    if (config.now !== undefined && typeof config.now !== "function") {
      throw new Error(
        `invalid split payout config: now must be a function, got ${typeof config.now}`
      );
    }
    this._escrow = escrow;
    this._cooldownMs = cooldownMs;
    this._clock = config.now ?? (() => Date.now());
    this._rules = validateSplitPayoutRules(config.rules);
    const destinations = this._validateDestinations(
      config.destinations,
      "config"
    );
    for (const id of destinations.keys()) {
      if (!this._rules.some((rule) => rule.beneficiaryId === id)) {
        throw new Error(
          `invalid split payout config: destination for unknown beneficiary "${id}"`
        );
      }
    }
    for (const rule of this._rules) {
      const destination = destinations.get(rule.beneficiaryId);
      this._beneficiaries.set(rule.beneficiaryId, {
        ...(destination !== undefined ? { destination } : {}),
      });
    }
    const at = this._readClock(undefined, "open");
    this._observe(at);
    this._append("opened", at, {
      basis:
        `split payout waterfall opened for escrow ${escrow.id} with ` +
        `${this._rules.length} beneficiaries` +
        (cooldownMs > 0
          ? `; new-beneficiary / destination-change cooldown ${cooldownMs}ms`
          : "; beneficiary cooldown disabled"),
    });
  }

  /** The escrow this waterfall splits releases for. */
  get escrow(): Escrow {
    return this._escrow;
  }

  /** Current rule set, priorities resolved (detached copies). */
  rules(): NormalizedSplitPayoutRule[] {
    return this._rules.map((rule) => ({ ...rule }));
  }

  /** Preview the allocation of an amount under the current rules. */
  preview(amountCents: number): SplitPayoutAllocation {
    return allocateSplitPayout(amountCents, this._rules);
  }

  /**
   * Replace the rule set. Beneficiaries new to the set arm the
   * cooldown (when configured) from the change time, as does an
   * existing beneficiary whose destination changes; unchanged
   * beneficiaries keep their state. Removed beneficiaries keep
   * their cumulative totals in the report, marked not current.
   */
  replaceRules(
    rules: SplitPayoutRule[],
    opts?: SplitPayoutChangeOptions
  ): NormalizedSplitPayoutRule[] {
    const { actor, at, destinations } = this._changeContext(opts, "replaceRules");
    const next = validateSplitPayoutRules(rules);
    for (const id of destinations.keys()) {
      if (!next.some((rule) => rule.beneficiaryId === id)) {
        throw new Error(
          `invalid split payout replaceRules: destination for unknown beneficiary "${id}"`
        );
      }
    }
    const currentIds = new Set(this._rules.map((rule) => rule.beneficiaryId));
    const armed: string[] = [];
    for (const rule of next) {
      const existing = this._beneficiaries.get(rule.beneficiaryId);
      const destination = destinations.get(rule.beneficiaryId);
      if (!currentIds.has(rule.beneficiaryId)) {
        this._beneficiaries.set(rule.beneficiaryId, {
          ...(destination !== undefined ? { destination } : {}),
          ...(this._cooldownMs > 0
            ? { cooldownUntilMs: at + this._cooldownMs }
            : {}),
        });
        if (this._cooldownMs > 0) armed.push(rule.beneficiaryId);
      } else if (
        destination !== undefined &&
        destination !== existing?.destination
      ) {
        this._beneficiaries.set(rule.beneficiaryId, {
          destination,
          ...(this._cooldownMs > 0
            ? { cooldownUntilMs: at + this._cooldownMs }
            : {}),
        });
        if (this._cooldownMs > 0) armed.push(rule.beneficiaryId);
      } else if (existing === undefined) {
        this._beneficiaries.set(rule.beneficiaryId, {});
      }
    }
    this._rules = next;
    this._append("rules-replaced", at, {
      actor,
      ...(armed.length > 0
        ? { cooldownUntilMs: at + this._cooldownMs }
        : {}),
      basis:
        `split rules replaced for escrow ${this._escrow.id}: ` +
        `${next.length} beneficiaries` +
        (armed.length > 0
          ? `; cooldown armed until ${iso(at + this._cooldownMs)} for ${armed.join(", ")}`
          : ""),
    });
    return this.rules();
  }

  /**
   * Set (or change) a current beneficiary's payout destination.
   * A first set after opening, or a change to a different
   * destination, arms the cooldown; re-setting the same
   * destination is a recorded no-op that neither starts nor
   * extends it.
   */
  setDestination(
    beneficiaryId: string,
    destination: string,
    opts?: SplitPayoutChangeOptions
  ): SplitPayoutAuditEntry {
    const id = assertBeneficiaryId(beneficiaryId, "setDestination");
    const value = assertDestination(destination, "setDestination");
    if (!this._rules.some((rule) => rule.beneficiaryId === id)) {
      throw new Error(
        `unknown split beneficiary: "${id}" is not in the current rule set for escrow ${this._escrow.id} (setDestination)`
      );
    }
    const { actor, at } = this._changeContext(opts, "setDestination");
    const existing = this._beneficiaries.get(id) ?? {};
    if (existing.destination === value) {
      return this._append("destination-changed", at, {
        actor,
        beneficiaryId: id,
        basis:
          `payout destination for beneficiary ${id} re-registered unchanged; ` +
          "no cooldown started or extended",
      });
    }
    const cooldownUntilMs =
      this._cooldownMs > 0 ? at + this._cooldownMs : undefined;
    this._beneficiaries.set(id, {
      destination: value,
      ...(cooldownUntilMs !== undefined ? { cooldownUntilMs } : {}),
    });
    return this._append("destination-changed", at, {
      actor,
      beneficiaryId: id,
      ...(cooldownUntilMs !== undefined ? { cooldownUntilMs } : {}),
      basis:
        `payout destination ${existing.destination === undefined ? "set" : "changed"} ` +
        `for beneficiary ${id} on escrow ${this._escrow.id}` +
        (cooldownUntilMs !== undefined
          ? `; split releases frozen until ${iso(cooldownUntilMs)} (${this._cooldownMs}ms cooldown)`
          : ""),
    });
  }

  /**
   * Dispatch an escrow event through the waterfall. Mirrors
   * `Escrow.dispatch(event, note, amount, opts)`. Release-class
   * events are allocated before dispatch: an active beneficiary
   * cooldown or an unallocatable rule set throws a named
   * rejection, records a `release-blocked` audit entry, and
   * leaves the escrow untouched. A successful release records
   * its allocation; an idempotent redelivery (no history append)
   * records nothing twice. Non-release events pass through.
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
    const amountCents = this._releaseAmountCents(event, amount, opts);
    if (amountCents === undefined) {
      // Amount not derivable (e.g. PARTIAL_RELEASE without an
      // amount): let the escrow raise its own named error.
      return this._escrow.dispatch(event, note, amount, {
        ...opts,
        at: opts?.at ?? iso(at),
      });
    }
    for (const rule of this._rules) {
      const state = this._beneficiaries.get(rule.beneficiaryId);
      if (
        state?.cooldownUntilMs !== undefined &&
        at < state.cooldownUntilMs
      ) {
        const remainingMs = state.cooldownUntilMs - at;
        this._append("release-blocked", at, {
          actor: opts?.actor,
          event,
          beneficiaryId: rule.beneficiaryId,
          amountCents,
          cooldownUntilMs: state.cooldownUntilMs,
          basis:
            `${event} blocked by split beneficiary cooldown: beneficiary ` +
            `${rule.beneficiaryId} is cooling down until ${iso(state.cooldownUntilMs)} ` +
            `(${remainingMs}ms remaining)`,
        });
        throw new Error(
          `split payout beneficiary cooldown: ${event} blocked until ` +
            `${iso(state.cooldownUntilMs)} (${remainingMs}ms remaining) — ` +
            `beneficiary ${rule.beneficiaryId} was added or changed destination ` +
            `and split releases stay frozen for ${this._cooldownMs}ms`
        );
      }
    }
    let allocation: SplitPayoutAllocation;
    try {
      allocation = allocateSplitPayout(amountCents, this._rules);
    } catch (error) {
      this._append("release-blocked", at, {
        actor: opts?.actor,
        event,
        amountCents,
        basis: `${event} blocked: ${(error as Error).message}`,
      });
      throw error;
    }
    const historyBefore = this._escrow.history.length;
    const state = this._escrow.dispatch(event, note, amount, {
      ...opts,
      at: opts?.at ?? iso(at),
    });
    if (this._escrow.history.length === historyBefore) {
      // Idempotent redelivery: the escrow appended nothing, so
      // the allocation must not be recorded a second time.
      return state;
    }
    const release: SplitPayoutRelease = {
      seq: this._releases.length + 1,
      historySeq: this._escrow.history[this._escrow.history.length - 1]!.seq,
      event,
      at: iso(at),
      amountCents: allocation.amountCents,
      lines: allocation.lines.map((line) => ({ ...line })),
      totalAllocatedCents: allocation.totalAllocatedCents,
    };
    this._releases.push(release);
    this._append("release-allocated", at, {
      actor: opts?.actor,
      event,
      amountCents: allocation.amountCents,
      totalAllocatedCents: allocation.totalAllocatedCents,
      basis:
        `${event} split across ${allocation.lines.length} beneficiaries: ` +
        allocation.lines
          .map((line) => `${line.beneficiaryId}=${line.amountCents}`)
          .join(", ") +
        ` (total ${allocation.totalAllocatedCents} cents)`,
    });
    return state;
  }

  /** Every recorded release allocation, in order (detached). */
  releases(): SplitPayoutRelease[] {
    return this._releases.map((release) => ({
      ...release,
      lines: release.lines.map((line) => ({ ...line })),
    }));
  }

  /**
   * Cumulative split report at `atMs` (default: the waterfall
   * clock). Reading the report does not advance the logical
   * clock. Beneficiaries removed from the rule set keep their
   * historical totals, marked `current: false`.
   */
  report(atMs?: number): SplitPayoutReport {
    const at = this._readClock(atMs, "report");
    const totals = new Map<string, { totalCents: number; releaseCount: number }>();
    let totalReleasedCents = 0;
    let totalAllocatedCents = 0;
    for (const release of this._releases) {
      totalReleasedCents += release.amountCents;
      totalAllocatedCents += release.totalAllocatedCents;
      for (const line of release.lines) {
        const entry = totals.get(line.beneficiaryId) ?? {
          totalCents: 0,
          releaseCount: 0,
        };
        entry.totalCents += line.amountCents;
        entry.releaseCount += 1;
        totals.set(line.beneficiaryId, entry);
      }
    }
    const currentIds = new Set(this._rules.map((rule) => rule.beneficiaryId));
    const orderedIds = [
      ...this._rules.map((rule) => rule.beneficiaryId),
      ...[...totals.keys()].filter((id) => !currentIds.has(id)),
    ];
    const beneficiaries = orderedIds.map((beneficiaryId) => {
      const entry = totals.get(beneficiaryId) ?? {
        totalCents: 0,
        releaseCount: 0,
      };
      const state = this._beneficiaries.get(beneficiaryId);
      const cooldownActive =
        state?.cooldownUntilMs !== undefined && at < state.cooldownUntilMs;
      return {
        beneficiaryId,
        totalCents: entry.totalCents,
        releaseCount: entry.releaseCount,
        current: currentIds.has(beneficiaryId),
        ...(state?.destination !== undefined
          ? { destination: state.destination }
          : {}),
        ...(state?.cooldownUntilMs !== undefined
          ? { cooldownUntil: iso(state.cooldownUntilMs) }
          : {}),
        cooldownActive,
      };
    });
    return {
      releaseCount: this._releases.length,
      totalReleasedCents,
      totalAllocatedCents,
      reconciled: totalAllocatedCents === totalReleasedCents,
      beneficiaries,
      rules: this.rules(),
    };
  }

  /** Detached copies of the hash-chained audit log, in order. */
  auditLog(): SplitPayoutAuditEntry[] {
    return this._audit.map((entry) => Object.freeze({ ...entry }));
  }

  /**
   * The standard settlement report with the cumulative split
   * report attached as `splitPayouts`, so per-beneficiary
   * settlement lines travel with the settlement record.
   */
  settlementReport(
    deposit: FeeBreakdown,
    opts?: SplitSettlementReportOptions
  ): SplitSettlementReport {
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
    return { ...report, splitPayouts: this.report(opts?.atMs) };
  }

  /**
   * Plain webhook payload for one recorded release (default: the
   * latest), carrying the per-beneficiary lines. Unsigned — the
   * caller's transport signs and delivers it.
   */
  webhookPayload(splitSeq?: number): SplitPayoutWebhookPayload {
    const release =
      splitSeq === undefined
        ? this._releases[this._releases.length - 1]
        : this._releases.find((entry) => entry.seq === splitSeq);
    if (release === undefined) {
      throw new Error(
        splitSeq === undefined
          ? `no split payout release recorded for escrow ${this._escrow.id} yet (webhookPayload)`
          : `unknown split payout release: seq ${String(splitSeq)} is not recorded for escrow ${this._escrow.id} (webhookPayload)`
      );
    }
    return {
      event: "escrow.split_payout",
      escrowId: this._escrow.id,
      splitSeq: release.seq,
      historySeq: release.historySeq,
      releaseEvent: release.event,
      amountCents: release.amountCents,
      totalAllocatedCents: release.totalAllocatedCents,
      lines: release.lines.map((line) => ({ ...line })),
      at: release.at,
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
          `split payout: ARBITRATE_SPLIT through the waterfall requires opts.split.creatorCents so the creator leg can be split, escrow ${this._escrow.id}`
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

  private _validateDestinations(
    destinations: Record<string, string> | undefined,
    where: string
  ): Map<string, string> {
    const validated = new Map<string, string>();
    if (destinations === undefined) return validated;
    if (
      destinations === null ||
      typeof destinations !== "object" ||
      Array.isArray(destinations)
    ) {
      throw new Error(
        `invalid split payout ${where}: destinations must be an object keyed by beneficiaryId`
      );
    }
    for (const [id, destination] of Object.entries(destinations)) {
      validated.set(
        assertBeneficiaryId(id, where),
        assertDestination(destination, where)
      );
    }
    return validated;
  }

  private _changeContext(
    opts: SplitPayoutChangeOptions | undefined,
    where: string
  ): { actor?: string; at: number; destinations: Map<string, string> } {
    if (opts !== undefined) {
      if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
        throw new Error(
          `invalid split payout ${where} options: options must be an object`
        );
      }
      for (const key of Object.keys(opts)) {
        if (!CHANGE_FIELDS.has(key)) {
          throw new Error(
            `invalid split payout ${where} options: unknown option "${key}"`
          );
        }
      }
    }
    const actor = opts?.actor;
    if (actor !== undefined) {
      if (typeof actor !== "string" || actor.length === 0) {
        throw new Error(
          `invalid split payout ${where} options: actor must be a non-empty string, got ${JSON.stringify(actor)}`
        );
      }
      if (actor.length > MAX_ACTOR_LENGTH) {
        throw new Error(
          `invalid split payout ${where} options: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${actor.length}`
        );
      }
    }
    const destinations = this._validateDestinations(
      opts?.destinations,
      where
    );
    const at = this._readClock(opts?.atMs, where);
    this._observe(at);
    return { ...(actor !== undefined ? { actor } : {}), at, destinations };
  }

  private _dispatchTimeMs(opts?: DispatchOptions): number {
    if (opts?.at !== undefined) {
      const ms =
        opts.at instanceof Date ? opts.at.getTime() : Date.parse(opts.at);
      if (!Number.isFinite(ms)) {
        throw new Error(
          `invalid split payout dispatch: at must be a valid timestamp, got ${JSON.stringify(opts.at)}`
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
        `invalid split payout ${where}: timestamp must be a finite number of epoch milliseconds, got ${String(at)}`
      );
    }
    return at;
  }

  private _observe(at: number): void {
    if (this._lastObservedMs !== undefined && at < this._lastObservedMs) {
      throw new Error(
        `split payout clock moved backwards: ${iso(at)} is before the last observed ${iso(this._lastObservedMs)}`
      );
    }
    this._lastObservedMs = at;
  }

  private _append(
    kind: SplitPayoutAuditKind,
    atMs: number,
    fields: {
      actor?: string | undefined;
      event?: EscrowEvent | undefined;
      beneficiaryId?: string | undefined;
      amountCents?: number | undefined;
      totalAllocatedCents?: number | undefined;
      cooldownUntilMs?: number | undefined;
      basis: string;
    }
  ): SplitPayoutAuditEntry {
    const prevHash =
      this._audit.length === 0
        ? "genesis"
        : this._audit[this._audit.length - 1]!.hash;
    const rest: Omit<SplitPayoutAuditEntry, "hash"> = {
      seq: this._audit.length + 1,
      kind,
      at: iso(atMs),
      ...(fields.actor !== undefined ? { actor: fields.actor } : {}),
      ...(fields.event !== undefined ? { event: fields.event } : {}),
      ...(fields.beneficiaryId !== undefined
        ? { beneficiaryId: fields.beneficiaryId }
        : {}),
      ...(fields.amountCents !== undefined
        ? { amountCents: fields.amountCents }
        : {}),
      ...(fields.totalAllocatedCents !== undefined
        ? { totalAllocatedCents: fields.totalAllocatedCents }
        : {}),
      ...(fields.cooldownUntilMs !== undefined
        ? { cooldownUntil: iso(fields.cooldownUntilMs) }
        : {}),
      basis: fields.basis,
      prevHash,
    };
    const entry: SplitPayoutAuditEntry = {
      ...rest,
      hash: entryHash(rest),
    };
    this._audit.push(entry);
    return Object.freeze({ ...entry });
  }
}

/**
 * Open a split payout waterfall on an escrow; see
 * {@link SplitPayoutWaterfall} for the lifecycle and the honesty
 * boundaries (single-process allocation, caller-asserted
 * beneficiaries, in-memory state).
 */
export function openSplitPayout(
  escrow: Escrow,
  config: SplitPayoutConfig
): SplitPayoutWaterfall {
  return new SplitPayoutWaterfall(escrow, config);
}
