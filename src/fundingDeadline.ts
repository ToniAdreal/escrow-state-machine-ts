/**
 * Funding deadline with automatic refunds (backlog #1954).
 *
 * An escrow campaign that must reach a funding target by a
 * deadline is the all-or-nothing pattern behind crowdfunding
 * and milestone escrows: if the target is met the funds lock,
 * if it is missed every contributor gets their money back.
 * This module is that layer, in integer minor units:
 *
 * - `createFundingCampaign` opens a campaign with a target, a
 *   deadline, and an optional grace window. Contributions are
 *   accepted until `deadlineMs + graceMs`; the grace window is
 *   for late settlements already in flight, not an extension
 *   anyone can renegotiate after the fact.
 * - `recordContribution` is idempotent by `contributionId`:
 *   replaying the same contribution returns the original
 *   receipt flagged `duplicate`, and reusing the id with a
 *   different funder or amount fails closed with
 *   `FundingContributionConflictError`. A contribution that
 *   crosses the target funds the campaign and immediately
 *   yields an excess-refund instruction for the overshoot, so
 *   the locked total is exactly the target, never more.
 * - `evaluate(nowMs)` derives the status at a moment:
 *   `open`, `grace`, `funded`, `refund_due`, or `refunded`.
 *   Time is always caller-supplied; nothing here reads a
 *   clock, so a sweep is replayable and testable.
 * - `sweepAutoRefunds(nowMs)` is the auto-refund: once the
 *   deadline plus grace has passed under target (or the
 *   campaign was cancelled), it aggregates each funder's
 *   contributions into one refund instruction with a
 *   deterministic id. The sweep is idempotent — running it
 *   again returns the same instructions flagged
 *   `alreadyIssued` and never mints a second refund for the
 *   same money.
 * - `cancel` before funding makes refunds due immediately;
 *   cancelling a funded campaign is refused, because locked
 *   funds leave through release or dispute, not cancellation.
 *
 * Every state change appends to a frozen audit history.
 * Funder references are opaque short strings; account details
 * stay outside this engine, as with payout batches.
 *
 * Honesty notes: this module computes refund instructions, it
 * does not move money, hold payment credentials, or talk to a
 * payment provider; the caller executes the instructions and
 * owns confirming settlement. State is in-memory: persist the
 * campaign (config, contributions, issued refunds) across
 * restarts, or a restart forgets which refunds were issued
 * and the idempotency guard has nothing to check against.
 */

/** Longest accepted campaign / contribution identifier. */
export const MAX_FUNDING_ID_LENGTH = 128;
/** Longest accepted opaque funder reference. */
export const MAX_FUNDER_REF_LENGTH = 64;

export type FundingCampaignStatus =
  | "open"
  | "grace"
  | "funded"
  | "refund_due"
  | "refunded";

export type FundingRefundReason =
  | "deadline_missed"
  | "cancelled"
  | "excess_over_target";

export interface FundingCampaignConfig {
  campaignId: string;
  targetMinorUnits: number;
  currency: string;
  opensAtMs: number;
  deadlineMs: number;
  /** Late-settlement window after the deadline. Default 0. */
  graceMs?: number;
}

export interface FundingContributionInput {
  contributionId: string;
  funderRef: string;
  amountMinorUnits: number;
  atMs: number;
}

export interface FundingRefundInstruction {
  refundId: string;
  campaignId: string;
  funderRef: string;
  amountMinorUnits: number;
  currency: string;
  reason: FundingRefundReason;
  issuedAtMs: number;
}

export interface FundingContributionReceipt {
  contributionId: string;
  funderRef: string;
  amountMinorUnits: number;
  atMs: number;
  /** True when this call replayed an earlier contribution. */
  duplicate: boolean;
  statusAfter: FundingCampaignStatus;
  /** Set when this contribution crossed the target. */
  excessRefund?: FundingRefundInstruction;
}

export interface FundingSweepResult {
  status: FundingCampaignStatus;
  instructions: FundingRefundInstruction[];
  /** True when a previous sweep already issued these. */
  alreadyIssued: boolean;
  totalRefundMinorUnits: number;
}

export interface FundingCampaignSummary {
  campaignId: string;
  currency: string;
  status: FundingCampaignStatus;
  targetMinorUnits: number;
  contributedMinorUnits: number;
  lockedMinorUnits: number;
  refundedMinorUnits: number;
  remainingMinorUnits: number;
  /** Basis points of target contributed, capped at 10000. */
  fundedBps: number;
  funderCount: number;
  contributionCount: number;
  deadlineMs: number;
  graceEndsAtMs: number;
}

export interface FundingHistoryEntry {
  seq: number;
  kind:
    | "opened"
    | "contribution"
    | "funded"
    | "cancelled"
    | "refund_sweep";
  atMs: number;
  detail: string;
}

/** Reusing a contribution id with different facts. */
export class FundingContributionConflictError extends Error {
  readonly code = "FUNDING_CONTRIBUTION_CONFLICT" as const;
  readonly contributionId: string;
  constructor(contributionId: string) {
    super(
      `FUNDING_CONTRIBUTION_CONFLICT: contribution "${contributionId}" was already recorded with a different funder or amount`
    );
    this.name = "FundingContributionConflictError";
    this.contributionId = contributionId;
  }
}

const CONFIG_FIELDS = new Set([
  "campaignId",
  "targetMinorUnits",
  "currency",
  "opensAtMs",
  "deadlineMs",
  "graceMs",
]);
const CONTRIBUTION_FIELDS = new Set([
  "contributionId",
  "funderRef",
  "amountMinorUnits",
  "atMs",
]);

function assertPlainObject(
  value: unknown,
  label: string
): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function assertNoUnknownFields(
  value: Record<string, unknown>,
  allowed: Set<string>,
  label: string
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new TypeError(`${label} has unknown field "${key}"`);
    }
  }
}

function assertId(value: unknown, label: string, max: number): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value
  ) {
    throw new TypeError(
      `${label} must be a non-empty string of at most ${max} characters without surrounding whitespace`
    );
  }
  return value;
}

function assertPositiveMinorUnits(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    throw new TypeError(`${label} must be a positive safe integer`);
  }
  return value;
}

function assertTimestamp(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new TypeError(`${label} must be a non-negative safe integer (ms)`);
  }
  return value;
}

interface StoredContribution {
  contributionId: string;
  funderRef: string;
  amountMinorUnits: number;
  atMs: number;
  excessRefund?: FundingRefundInstruction;
}

export class FundingCampaign {
  readonly campaignId: string;
  readonly currency: string;
  readonly targetMinorUnits: number;
  readonly opensAtMs: number;
  readonly deadlineMs: number;
  readonly graceMs: number;

  private readonly contributions = new Map<string, StoredContribution>();
  private contributedMinorUnits = 0;
  private fundedAtMs: number | undefined;
  private cancelledAtMs: number | undefined;
  private issuedRefunds: FundingRefundInstruction[] | undefined;
  private readonly historyEntries: FundingHistoryEntry[] = [];

  constructor(config: FundingCampaignConfig) {
    assertPlainObject(config, "funding campaign config");
    assertNoUnknownFields(
      config as unknown as Record<string, unknown>,
      CONFIG_FIELDS,
      "funding campaign config"
    );
    this.campaignId = assertId(
      config.campaignId,
      "campaignId",
      MAX_FUNDING_ID_LENGTH
    );
    this.targetMinorUnits = assertPositiveMinorUnits(
      config.targetMinorUnits,
      "targetMinorUnits"
    );
    if (
      typeof config.currency !== "string" ||
      !/^[A-Z]{3}$/.test(config.currency)
    ) {
      throw new TypeError("currency must be a three-letter uppercase code");
    }
    this.currency = config.currency;
    this.opensAtMs = assertTimestamp(config.opensAtMs, "opensAtMs");
    this.deadlineMs = assertTimestamp(config.deadlineMs, "deadlineMs");
    if (this.deadlineMs <= this.opensAtMs) {
      throw new RangeError("deadlineMs must be after opensAtMs");
    }
    const graceMs = config.graceMs ?? 0;
    if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
      throw new TypeError("graceMs must be a non-negative safe integer");
    }
    this.graceMs = graceMs;
    this.appendHistory(
      "opened",
      this.opensAtMs,
      `target ${this.targetMinorUnits} ${this.currency} by ${this.deadlineMs} (+${this.graceMs}ms grace)`
    );
  }

  get graceEndsAtMs(): number {
    return this.deadlineMs + this.graceMs;
  }

  private appendHistory(
    kind: FundingHistoryEntry["kind"],
    atMs: number,
    detail: string
  ): void {
    this.historyEntries.push(
      Object.freeze({
        seq: this.historyEntries.length + 1,
        kind,
        atMs,
        detail,
      })
    );
  }

  /** Frozen audit history, oldest first. */
  history(): readonly FundingHistoryEntry[] {
    return Object.freeze([...this.historyEntries]);
  }

  /** Status derived at `nowMs`; never reads a clock itself. */
  evaluate(nowMs: number): FundingCampaignStatus {
    assertTimestamp(nowMs, "nowMs");
    if (this.issuedRefunds !== undefined) return "refunded";
    if (this.fundedAtMs !== undefined) return "funded";
    if (this.cancelledAtMs !== undefined) return "refund_due";
    if (nowMs > this.graceEndsAtMs) return "refund_due";
    if (nowMs > this.deadlineMs) return "grace";
    return "open";
  }

  recordContribution(
    input: FundingContributionInput
  ): FundingContributionReceipt {
    assertPlainObject(input, "funding contribution");
    assertNoUnknownFields(
      input as unknown as Record<string, unknown>,
      CONTRIBUTION_FIELDS,
      "funding contribution"
    );
    const contributionId = assertId(
      input.contributionId,
      "contributionId",
      MAX_FUNDING_ID_LENGTH
    );
    const funderRef = assertId(
      input.funderRef,
      "funderRef",
      MAX_FUNDER_REF_LENGTH
    );
    const amountMinorUnits = assertPositiveMinorUnits(
      input.amountMinorUnits,
      "amountMinorUnits"
    );
    const atMs = assertTimestamp(input.atMs, "atMs");

    const existing = this.contributions.get(contributionId);
    if (existing !== undefined) {
      if (
        existing.funderRef !== funderRef ||
        existing.amountMinorUnits !== amountMinorUnits
      ) {
        throw new FundingContributionConflictError(contributionId);
      }
      return this.receipt(existing, true);
    }

    if (this.fundedAtMs !== undefined) {
      throw new RangeError(
        `campaign "${this.campaignId}" is already funded; contributions are closed`
      );
    }
    if (this.cancelledAtMs !== undefined) {
      throw new RangeError(
        `campaign "${this.campaignId}" was cancelled; contributions are closed`
      );
    }
    if (atMs < this.opensAtMs) {
      throw new RangeError("contribution predates the campaign opening");
    }
    if (atMs > this.graceEndsAtMs) {
      throw new RangeError(
        `contribution at ${atMs} is past the funding deadline plus grace (${this.graceEndsAtMs})`
      );
    }
    if (
      this.contributedMinorUnits + amountMinorUnits >
      Number.MAX_SAFE_INTEGER
    ) {
      throw new RangeError("contributed total would overflow safe integers");
    }

    const stored: StoredContribution = {
      contributionId,
      funderRef,
      amountMinorUnits,
      atMs,
    };
    this.contributions.set(contributionId, stored);
    this.contributedMinorUnits += amountMinorUnits;
    this.appendHistory(
      "contribution",
      atMs,
      `${contributionId} from ${funderRef}: ${amountMinorUnits} ${this.currency}`
    );

    if (this.contributedMinorUnits >= this.targetMinorUnits) {
      this.fundedAtMs = atMs;
      const excess = this.contributedMinorUnits - this.targetMinorUnits;
      if (excess > 0) {
        // The pre-contribution total was below target, so the
        // overshoot is entirely part of this contribution and
        // refunds to this funder; locked funds equal target.
        stored.excessRefund = Object.freeze({
          refundId: `refund:${this.campaignId}:excess:${contributionId}`,
          campaignId: this.campaignId,
          funderRef,
          amountMinorUnits: excess,
          currency: this.currency,
          reason: "excess_over_target" as const,
          issuedAtMs: atMs,
        });
      }
      this.appendHistory(
        "funded",
        atMs,
        `target reached at ${this.contributedMinorUnits} ${this.currency}` +
          (excess > 0 ? `; excess ${excess} refunded to ${funderRef}` : "")
      );
    }
    return this.receipt(stored, false);
  }

  private receipt(
    stored: StoredContribution,
    duplicate: boolean
  ): FundingContributionReceipt {
    const base: FundingContributionReceipt = {
      contributionId: stored.contributionId,
      funderRef: stored.funderRef,
      amountMinorUnits: stored.amountMinorUnits,
      atMs: stored.atMs,
      duplicate,
      statusAfter: this.evaluate(stored.atMs),
    };
    if (stored.excessRefund !== undefined) {
      base.excessRefund = stored.excessRefund;
    }
    return Object.freeze(base);
  }

  /**
   * Cancel before funding; refunds become due immediately.
   * A funded campaign cannot be cancelled.
   */
  cancel(nowMs: number): FundingCampaignStatus {
    assertTimestamp(nowMs, "nowMs");
    if (this.fundedAtMs !== undefined) {
      throw new RangeError(
        `campaign "${this.campaignId}" is funded and cannot be cancelled`
      );
    }
    if (this.cancelledAtMs === undefined) {
      this.cancelledAtMs = nowMs;
      this.appendHistory("cancelled", nowMs, "cancelled before funding");
    }
    return this.evaluate(nowMs);
  }

  /**
   * Issue the auto-refunds when they are due. Aggregates per
   * funder, deterministic ids, idempotent across sweeps.
   * Before the deadline (and not cancelled) this is a no-op
   * reporting the current status with no instructions.
   */
  sweepAutoRefunds(nowMs: number): FundingSweepResult {
    assertTimestamp(nowMs, "nowMs");
    if (this.issuedRefunds !== undefined) {
      return Object.freeze({
        status: "refunded" as const,
        instructions: [...this.issuedRefunds],
        alreadyIssued: true,
        totalRefundMinorUnits: this.issuedRefunds.reduce(
          (sum, r) => sum + r.amountMinorUnits,
          0
        ),
      });
    }
    const status = this.evaluate(nowMs);
    if (status !== "refund_due") {
      return Object.freeze({
        status,
        instructions: [],
        alreadyIssued: false,
        totalRefundMinorUnits: 0,
      });
    }
    const reason: FundingRefundReason =
      this.cancelledAtMs !== undefined ? "cancelled" : "deadline_missed";
    const perFunder = new Map<string, number>();
    for (const c of this.contributions.values()) {
      perFunder.set(
        c.funderRef,
        (perFunder.get(c.funderRef) ?? 0) + c.amountMinorUnits
      );
    }
    const instructions = [...perFunder.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([funderRef, amountMinorUnits]) =>
        Object.freeze({
          refundId: `refund:${this.campaignId}:${funderRef}`,
          campaignId: this.campaignId,
          funderRef,
          amountMinorUnits,
          currency: this.currency,
          reason,
          issuedAtMs: nowMs,
        })
      );
    this.issuedRefunds = instructions;
    const total = instructions.reduce(
      (sum, r) => sum + r.amountMinorUnits,
      0
    );
    this.appendHistory(
      "refund_sweep",
      nowMs,
      `${reason}: ${instructions.length} refund(s) totalling ${total} ${this.currency}`
    );
    return Object.freeze({
      status: "refunded" as const,
      instructions: [...instructions],
      alreadyIssued: false,
      totalRefundMinorUnits: total,
    });
  }

  summary(nowMs: number): FundingCampaignSummary {
    const status = this.evaluate(nowMs);
    const excessRefunded = [...this.contributions.values()].reduce(
      (sum, c) => sum + (c.excessRefund?.amountMinorUnits ?? 0),
      0
    );
    const sweepRefunded =
      this.issuedRefunds?.reduce((sum, r) => sum + r.amountMinorUnits, 0) ??
      0;
    const refundedMinorUnits = excessRefunded + sweepRefunded;
    return Object.freeze({
      campaignId: this.campaignId,
      currency: this.currency,
      status,
      targetMinorUnits: this.targetMinorUnits,
      contributedMinorUnits: this.contributedMinorUnits,
      lockedMinorUnits:
        status === "funded"
          ? this.targetMinorUnits
          : status === "refunded"
            ? 0
            : this.contributedMinorUnits,
      refundedMinorUnits,
      remainingMinorUnits: Math.max(
        0,
        this.targetMinorUnits - this.contributedMinorUnits
      ),
      fundedBps:
        this.contributedMinorUnits >= this.targetMinorUnits
          ? 10_000
          : Number(
              (BigInt(this.contributedMinorUnits) * 10_000n) /
                BigInt(this.targetMinorUnits)
            ),
      funderCount: new Set(
        [...this.contributions.values()].map((c) => c.funderRef)
      ).size,
      contributionCount: this.contributions.size,
      deadlineMs: this.deadlineMs,
      graceEndsAtMs: this.graceEndsAtMs,
    });
  }
}

/** Open a funding campaign with a deadline and auto-refunds. */
export function createFundingCampaign(
  config: FundingCampaignConfig
): FundingCampaign {
  return new FundingCampaign(config);
}
