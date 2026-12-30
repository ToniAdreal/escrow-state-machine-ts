/**
 * Chargeback / clawback reversal ledger (backlog #1893).
 *
 * A RELEASE is terminal in the escrow state machine, but the
 * funding leg is not: a card chargeback, ACH return, or wire
 * recall can reverse the sponsor's funding weeks after the creator
 * was paid, and the platform is debited whether or not the escrow
 * still holds the money. Nothing in this library modelled that
 * reversal, so the exposure lived in a spreadsheet. This module is
 * the accounting overlay for it:
 *
 * - `recordChargeback({ chargebackId, amountCents, reasonCode })`
 *   files one reversal against the escrow's funding leg. Amounts
 *   are integer cents. Cumulative filed principal can never exceed
 *   the funded total read from the escrow history — an issuer
 *   cannot reverse more than was funded — and filing is idempotent
 *   by `chargebackId`, because processor webhooks redeliver: the
 *   same id with the same amount and reason returns the existing
 *   case (recorded as a duplicate), the same id with different
 *   facts is a named conflict.
 * - At filing, still-locked escrow funds cover the reversal first
 *   (`coveredByLockedCents`): money that never left the escrow is
 *   simply earmarked for the issuer. Only the already-released
 *   remainder, plus the per-chargeback processor fee, becomes
 *   clawback debt owed back to the platform
 *   (`clawbackDueCents`). While any unresolved case earmarks
 *   locked funds, release-class dispatches routed through the
 *   ledger (`RELEASE`, `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`,
 *   `ARBITRATE_SPLIT`) are rejected by name — releasing earmarked
 *   funds would pay the same money out twice. Refunds and expiry
 *   are never blocked.
 * - `recordClawback(id, { amountCents, source })` records partial
 *   recovery from the creator (balance debit, future-payout
 *   offset, manual repayment). Recoveries apply to principal debt
 *   first, then the fee, and can never exceed the outstanding
 *   balance — an over-clawback is rejected whole, never partially
 *   applied. `writeOff(id, { amountCents, actor, reason })` is the
 *   accounting exit for unrecoverable debt and requires a named
 *   actor and reason.
 * - `resolveRepresentment(id, { outcome })` records the issuer's
 *   decision on the evidence submission. A win credits back the
 *   remaining principal debt (`representmentCreditCents`), turns
 *   principal already clawed back into a reimbursement owed to
 *   the creator (`creatorReimbursementDueCents`), and turns the
 *   locked cover into a restoration obligation
 *   (`lockedRestorationDueCents`) — the platform was made whole by
 *   the issuer, so neither the creator nor the escrow may stay
 *   debited. The processor fee is not refunded on a win and stays
 *   outstanding until clawed back or written off. A loss leaves
 *   the debt standing for continued clawback. Resolving twice
 *   with the same outcome is an idempotent duplicate; the
 *   opposite outcome is a named conflict.
 * - Each case carries a representment response deadline
 *   (`responseDueAt`, filing time plus `representmentWindowMs`);
 *   `report(atMs)` totals exposure, recovery, write-offs, and
 *   overdue responses across cases, and `settlementReport`
 *   attaches that report to the standard settlement report.
 * - Every filing, duplicate, clawback, write-off, representment
 *   outcome, and blocked release appends to a SHA-256 hash-chained
 *   audit log (`auditLog()` / `verifyChargebackAuditLog`), the
 *   same tamper-evidence pattern as the escrow history.
 *
 * Honesty notes: this is a single-process accounting overlay, not
 * a payment processor integration — it does not debit anyone,
 * submit evidence, or move money; `recordClawback` records a
 * recovery the caller actually collected, and the recorded actor
 * is a caller assertion. It only binds dispatches routed through
 * the ledger: a caller holding the raw `Escrow` can still release
 * earmarked funds directly, so production use must route releases
 * through the ledger (or not hand out the raw escrow). Funded and
 * locked totals are derived from the escrow history at filing
 * time, so a FUND recorded without an amount cannot be charged
 * back against until the amount is on record. The ledger is
 * in-memory orchestration state, not part of the escrow snapshot;
 * a caller persisting escrows across restarts must persist the
 * audit log (or rebuild the ledger from it) itself, or a restart
 * silently drops open exposure. A lost (or never-answered)
 * representment leaves the locked earmark in place: the earmarked
 * funds belong to the issuer, and settling the remainder is an
 * arbitrated split or a manual settlement outside this ledger —
 * the gate stays conservative rather than guessing the split.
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
  depositAmountFromHistory,
  lockedBalanceFromHistory,
  refundedAmountFromHistory,
  type PriorTrancheSettlement,
  type SettlementReport,
} from "./settlementReport.js";
import type { FeeBreakdown } from "./feeCalculator.js";

/** Longest accepted chargeback id string. */
export const MAX_CHARGEBACK_ID_LENGTH = 128;

/** Default representment response window: 21 days. */
export const DEFAULT_REPRESENTMENT_WINDOW_MS = 21 * 24 * 3600_000;

/** Default per-chargeback processor fee: 1500 cents. */
export const DEFAULT_CHARGEBACK_FEE_CENTS = 1500;

/**
 * Events that pay the creator leg and therefore respect a locked
 * earmark. `ARBITRATE_REFUND` and `EXPIRE` return funds to the
 * sponsor and are never blocked by a chargeback earmark.
 */
export const CHARGEBACK_RELEASE_EVENTS: readonly EscrowEvent[] =
  Object.freeze([
    "RELEASE",
    "PARTIAL_RELEASE",
    "ARBITRATE_RELEASE",
    "ARBITRATE_SPLIT",
  ]);

const RELEASE_EVENT_SET: ReadonlySet<EscrowEvent> = new Set(
  CHARGEBACK_RELEASE_EVENTS
);

/** Why the issuer reversed the funding leg. */
export type ChargebackReasonCode =
  | "fraudulent"
  | "product-not-received"
  | "not-as-described"
  | "duplicate"
  | "cancelled-recurring"
  | "credit-not-processed"
  | "other";

const REASON_CODES: ReadonlySet<string> = new Set([
  "fraudulent",
  "product-not-received",
  "not-as-described",
  "duplicate",
  "cancelled-recurring",
  "credit-not-processed",
  "other",
]);

/** Where a clawback recovery was collected from. */
export type ClawbackSource =
  | "creator-balance"
  | "future-payout"
  | "manual-repayment"
  | "other";

const CLAWBACK_SOURCES: ReadonlySet<string> = new Set([
  "creator-balance",
  "future-payout",
  "manual-repayment",
  "other",
]);

/** Lifecycle status of one chargeback case. */
export type ChargebackStatus =
  | "open"
  | "partially-recovered"
  | "recovered"
  | "written-off"
  | "won"
  | "lost";

/** Configuration for {@link openChargebackLedger}. */
export interface ChargebackConfig {
  /**
   * Processor fee charged per filed chargeback, in integer cents,
   * added to the clawback debt. Default
   * {@link DEFAULT_CHARGEBACK_FEE_CENTS}. The fee is not refunded
   * when representment is won. Set 0 when the processor charges
   * none.
   */
  chargebackFeeCents?: number;
  /**
   * Representment response window in milliseconds from filing.
   * Must be positive and finite. Default
   * {@link DEFAULT_REPRESENTMENT_WINDOW_MS}; configure it to the
   * processor's actual deadline — this library does not know it.
   */
  representmentWindowMs?: number;
  /**
   * Clock override (milliseconds since the epoch) read when a call
   * omits its explicit timestamp; defaults to `Date.now()`. Inject
   * a fixed clock for deterministic tests and replays.
   */
  now?: () => number;
}

/** Input for {@link ChargebackLedger.recordChargeback}. */
export interface RecordChargebackInput {
  /** Processor-issued chargeback id; the idempotency key. */
  chargebackId: string;
  /** Reversed principal in integer cents; positive. */
  amountCents: number;
  /** Why the issuer reversed the funding leg. */
  reasonCode: ChargebackReasonCode;
  /** Caller-asserted actor recorded on the audit entry. */
  actor?: string;
  /** Logical timestamp (epoch ms); defaults to the ledger clock. */
  atMs?: number;
}

/** Input for {@link ChargebackLedger.recordClawback}. */
export interface RecordClawbackInput {
  /** Recovered amount in integer cents; positive, at most outstanding. */
  amountCents: number;
  /** Where the recovery was collected from. */
  source: ClawbackSource;
  /** Caller-asserted actor recorded on the audit entry. */
  actor?: string;
  /** Logical timestamp (epoch ms); defaults to the ledger clock. */
  atMs?: number;
}

/** Input for {@link ChargebackLedger.writeOff}. */
export interface WriteOffInput {
  /** Written-off amount in integer cents; positive, at most outstanding. */
  amountCents: number;
  /** Named actor authorising the write-off; required. */
  actor: string;
  /** Accounting reason for the write-off; required, recorded verbatim. */
  reason: string;
  /** Logical timestamp (epoch ms); defaults to the ledger clock. */
  atMs?: number;
}

/** Input for {@link ChargebackLedger.resolveRepresentment}. */
export interface ResolveRepresentmentInput {
  /** The issuer's decision on the evidence submission. */
  outcome: "won" | "lost";
  /** Caller-asserted actor recorded on the audit entry. */
  actor?: string;
  /** Logical timestamp (epoch ms); defaults to the ledger clock. */
  atMs?: number;
}

/** Detached snapshot of one chargeback case. */
export interface ChargebackCase {
  chargebackId: string;
  reasonCode: ChargebackReasonCode;
  status: ChargebackStatus;
  /** Canonical ISO filing time. */
  filedAt: string;
  /** Canonical ISO representment response deadline. */
  responseDueAt: string;
  /** Reversed principal in cents. */
  principalCents: number;
  /** Processor fee in cents. */
  feeCents: number;
  /** Principal covered by still-locked escrow funds at filing. */
  coveredByLockedCents: number;
  /** Debt initially owed back: released principal plus fee. */
  clawbackDueCents: number;
  /** Cumulative clawback collected, principal first then fee. */
  clawedBackCents: number;
  /** Cumulative amount written off. */
  writtenOffCents: number;
  /** Principal debt credited back by a representment win. */
  representmentCreditCents: number;
  /** Still owed to the platform right now. */
  outstandingCents: number;
  /** Clawed principal owed back to the creator after a win. */
  creatorReimbursementDueCents: number;
  /** Locked cover owed back to the escrow after a win. */
  lockedRestorationDueCents: number;
  /** Representment outcome, once resolved. */
  representmentOutcome?: "won" | "lost";
}

/** Totals across every case on the ledger. */
export interface ChargebackReport {
  caseCount: number;
  /** Cases by status; every status key is always present. */
  byStatus: Record<ChargebackStatus, number>;
  principalCents: number;
  feeCents: number;
  coveredByLockedCents: number;
  clawedBackCents: number;
  writtenOffCents: number;
  representmentCreditCents: number;
  outstandingCents: number;
  creatorReimbursementDueCents: number;
  lockedRestorationDueCents: number;
  /** Locked funds currently earmarked for unresolved cases. */
  earmarkedLockedCents: number;
  /** Unresolved cases past their response deadline at read time. */
  overdueResponseCount: number;
}

/** The kinds of chargeback audit entries. */
export type ChargebackAuditKind =
  | "filed"
  | "duplicate-ignored"
  | "clawback"
  | "write-off"
  | "representment-won"
  | "representment-lost"
  | "release-blocked";

/**
 * One append-only, hash-chained audit entry. `hash` is the SHA-256
 * of the canonical entry content chained over `prevHash`, so any
 * edit to a persisted log breaks {@link verifyChargebackAuditLog}
 * at the first tampered entry.
 */
export interface ChargebackAuditEntry {
  /** 1-based sequence number, strictly increasing. */
  seq: number;
  kind: ChargebackAuditKind;
  /** Canonical ISO logical time of the entry. */
  at: string;
  /** Case the entry belongs to (absent only on release-blocked). */
  chargebackId?: string;
  /** Amount the entry moved, in cents, when it moved money. */
  amountCents?: number;
  /** Outstanding balance of the case after this entry, in cents. */
  outstandingCents?: number;
  /** Caller-asserted actor, when supplied. */
  actor?: string;
  /** Blocked event, on `release-blocked` entries. */
  event?: EscrowEvent;
  /** Why the entry happened, in recorded words. */
  basis: string;
  /** Hash of the previous entry (`"genesis"` for the first). */
  prevHash: string;
  /** SHA-256 hash of this entry chained over `prevHash`. */
  hash: string;
}

/** A settlement report with the chargeback report attached. */
export type ChargebackSettlementReport = SettlementReport & {
  chargebacks: ChargebackReport;
};

/** Options for {@link ChargebackLedger.settlementReport}. */
export interface ChargebackSettlementReportOptions {
  /** ISO 4217 alpha-3 currency label, passed to the report builder. */
  currency?: string;
  /** Settlement parameters for a released escrow (report builder). */
  settlement?: { proFeeBps: number; referralCredits?: number };
  /** Partial-release parameters (report builder). */
  partialRelease?: {
    released: number;
    proFeeBps: number;
    referralCredits?: number;
  };
  /** Prior tranche settlements (report builder). */
  priorTrancheSettlements?: PriorTrancheSettlement[];
  /** Audit key for the report builder's keyed paths. */
  auditKey?: AuditKey;
  /** Logical read time for the attached report (epoch ms). */
  atMs?: number;
}

interface CaseState {
  chargebackId: string;
  reasonCode: ChargebackReasonCode;
  filedAtMs: number;
  responseDueAtMs: number;
  principalCents: number;
  feeCents: number;
  coveredByLockedCents: number;
  clawedPrincipalCents: number;
  clawedFeeCents: number;
  writtenOffPrincipalCents: number;
  writtenOffFeeCents: number;
  representmentCreditCents: number;
  creatorReimbursementDueCents: number;
  lockedRestorationDueCents: number;
  representmentOutcome: "won" | "lost" | undefined;
}

const CONFIG_FIELDS = new Set(["chargebackFeeCents", "representmentWindowMs", "now"]);
const RECORD_FIELDS = new Set(["chargebackId", "amountCents", "reasonCode", "actor", "atMs"]);
const CLAWBACK_FIELDS = new Set(["amountCents", "source", "actor", "atMs"]);
const WRITE_OFF_FIELDS = new Set(["amountCents", "actor", "reason", "atMs"]);
const RESOLVE_FIELDS = new Set(["outcome", "actor", "atMs"]);

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function entryHash(entry: Omit<ChargebackAuditEntry, "hash">): string {
  const canonical = JSON.stringify([
    entry.seq,
    entry.kind,
    entry.at,
    entry.chargebackId ?? null,
    entry.amountCents ?? null,
    entry.outstandingCents ?? null,
    entry.actor ?? null,
    entry.event ?? null,
    entry.basis,
    entry.prevHash,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Verify a chargeback audit log's hash chain: sequence numbers run
 * 1..n, each `prevHash` names the previous entry's `hash`, and
 * every `hash` recomputes from the entry content. Returns `false`
 * on any break (including a malformed entry) rather than throwing,
 * mirroring `verifyHistoryChain`.
 */
export function verifyChargebackAuditLog(
  entries: readonly ChargebackAuditEntry[]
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

function assertPlainObject(value: unknown, what: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`invalid chargeback ${what}: ${what} must be an object`);
  }
}

function assertKnownFields(
  value: object,
  fields: ReadonlySet<string>,
  what: string
): void {
  for (const key of Object.keys(value)) {
    if (!fields.has(key)) {
      throw new Error(`invalid chargeback ${what}: unknown option "${key}"`);
    }
  }
}

function assertActor(actor: string | undefined, what: string): void {
  if (actor === undefined) return;
  if (typeof actor !== "string" || actor.length === 0) {
    throw new Error(
      `invalid chargeback ${what}: actor must be a non-empty string, got ${JSON.stringify(actor)}`
    );
  }
  if (actor.length > MAX_ACTOR_LENGTH) {
    throw new Error(
      `invalid chargeback ${what}: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${actor.length}`
    );
  }
}

function assertPositiveCents(amountCents: number, what: string): void {
  if (
    typeof amountCents !== "number" ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0
  ) {
    throw new Error(
      `invalid chargeback ${what}: amountCents must be a positive integer number of cents, got ${String(amountCents)}`
    );
  }
}

function principalDebt(state: CaseState): number {
  return state.principalCents - state.coveredByLockedCents;
}

function outstanding(state: CaseState): number {
  const principal =
    principalDebt(state) -
    state.clawedPrincipalCents -
    state.writtenOffPrincipalCents -
    state.representmentCreditCents;
  const fee =
    state.feeCents - state.clawedFeeCents - state.writtenOffFeeCents;
  return principal + fee;
}

function statusOf(state: CaseState): ChargebackStatus {
  const due = outstanding(state);
  if (state.representmentOutcome === "won") return "won";
  if (due === 0) {
    return state.writtenOffPrincipalCents + state.writtenOffFeeCents > 0
      ? "written-off"
      : "recovered";
  }
  if (state.representmentOutcome === "lost") return "lost";
  return state.clawedPrincipalCents + state.clawedFeeCents > 0
    ? "partially-recovered"
    : "open";
}

function snapshot(state: CaseState): ChargebackCase {
  return Object.freeze({
    chargebackId: state.chargebackId,
    reasonCode: state.reasonCode,
    status: statusOf(state),
    filedAt: iso(state.filedAtMs),
    responseDueAt: iso(state.responseDueAtMs),
    principalCents: state.principalCents,
    feeCents: state.feeCents,
    coveredByLockedCents: state.coveredByLockedCents,
    clawbackDueCents: principalDebt(state) + state.feeCents,
    clawedBackCents: state.clawedPrincipalCents + state.clawedFeeCents,
    writtenOffCents:
      state.writtenOffPrincipalCents + state.writtenOffFeeCents,
    representmentCreditCents: state.representmentCreditCents,
    outstandingCents: outstanding(state),
    creatorReimbursementDueCents: state.creatorReimbursementDueCents,
    lockedRestorationDueCents: state.lockedRestorationDueCents,
    ...(state.representmentOutcome !== undefined
      ? { representmentOutcome: state.representmentOutcome }
      : {}),
  });
}

/**
 * The chargeback / clawback ledger for one escrow. Build one with
 * {@link openChargebackLedger}; file reversals with
 * `recordChargeback`, recover with `recordClawback`, and route
 * dispatches through `dispatch` so release-class events respect a
 * locked earmark. All timestamps are logical: each method takes an
 * explicit `atMs` (or the dispatch `at` option) or reads the
 * configured `now()` clock, and the logical clock never moves
 * backwards.
 */
export class ChargebackLedger {
  private readonly _escrow: Escrow;
  private readonly _feeCents: number;
  private readonly _windowMs: number;
  private readonly _clock: () => number;
  private readonly _cases = new Map<string, CaseState>();
  private readonly _audit: ChargebackAuditEntry[] = [];
  private _lastObservedMs: number | undefined;

  constructor(escrow: Escrow, config?: ChargebackConfig) {
    if (!(escrow instanceof Escrow)) {
      throw new Error(
        `invalid chargeback ledger: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`
      );
    }
    const cfg = config ?? {};
    assertPlainObject(cfg, "config");
    assertKnownFields(cfg, CONFIG_FIELDS, "config");
    if (
      cfg.chargebackFeeCents !== undefined &&
      (!Number.isSafeInteger(cfg.chargebackFeeCents) ||
        cfg.chargebackFeeCents < 0)
    ) {
      throw new Error(
        `invalid chargeback config: chargebackFeeCents must be a non-negative integer number of cents, got ${String(cfg.chargebackFeeCents)}`
      );
    }
    if (
      cfg.representmentWindowMs !== undefined &&
      (typeof cfg.representmentWindowMs !== "number" ||
        !Number.isFinite(cfg.representmentWindowMs) ||
        cfg.representmentWindowMs <= 0)
    ) {
      throw new Error(
        `invalid chargeback config: representmentWindowMs must be a positive finite number of milliseconds, got ${String(cfg.representmentWindowMs)}`
      );
    }
    if (cfg.now !== undefined && typeof cfg.now !== "function") {
      throw new Error(
        `invalid chargeback config: now must be a function, got ${typeof cfg.now}`
      );
    }
    this._escrow = escrow;
    this._feeCents = cfg.chargebackFeeCents ?? DEFAULT_CHARGEBACK_FEE_CENTS;
    this._windowMs = cfg.representmentWindowMs ?? DEFAULT_REPRESENTMENT_WINDOW_MS;
    this._clock = cfg.now ?? (() => Date.now());
  }

  /** The escrow this ledger covers. */
  get escrow(): Escrow {
    return this._escrow;
  }

  /**
   * File one funding-leg reversal. Still-locked funds cover the
   * principal first; the released remainder plus the processor
   * fee becomes clawback debt. Cumulative principal across cases
   * can never exceed the funded total from the escrow history.
   * Re-filing the same `chargebackId` with identical amount and
   * reason returns the existing case unchanged (webhook
   * redelivery); the same id with different facts throws.
   */
  recordChargeback(input: RecordChargebackInput): ChargebackCase {
    assertPlainObject(input, "recordChargeback input");
    assertKnownFields(input, RECORD_FIELDS, "recordChargeback input");
    const { chargebackId, amountCents, reasonCode, actor } = input;
    if (typeof chargebackId !== "string" || chargebackId.trim().length === 0) {
      throw new Error(
        `invalid chargeback recordChargeback input: chargebackId must be a non-empty string, got ${JSON.stringify(chargebackId)}`
      );
    }
    const id = chargebackId.trim();
    if (id.length > MAX_CHARGEBACK_ID_LENGTH) {
      throw new Error(
        `invalid chargeback recordChargeback input: chargebackId must be at most ${MAX_CHARGEBACK_ID_LENGTH} characters, got ${id.length}`
      );
    }
    if (/[\u0000-\u001f\u007f]/.test(id)) {
      throw new Error(
        "invalid chargeback recordChargeback input: chargebackId must not contain control characters"
      );
    }
    assertPositiveCents(amountCents, "recordChargeback input");
    if (typeof reasonCode !== "string" || !REASON_CODES.has(reasonCode)) {
      throw new Error(
        `invalid chargeback recordChargeback input: reasonCode must be one of ${[...REASON_CODES].join(", ")}, got ${JSON.stringify(reasonCode)}`
      );
    }
    assertActor(actor, "recordChargeback input");
    const at = this._readClock(input.atMs, "recordChargeback");
    this._observe(at);

    const existing = this._cases.get(id);
    if (existing !== undefined) {
      if (
        existing.principalCents !== amountCents ||
        existing.reasonCode !== reasonCode
      ) {
        throw new Error(
          `chargeback conflict: ${id} is already filed for escrow ${this._escrow.id} at ${existing.principalCents} cents (${existing.reasonCode}); refusing to re-file it at ${amountCents} cents (${reasonCode})`
        );
      }
      this._append("duplicate-ignored", at, {
        chargebackId: id,
        amountCents,
        outstandingCents: outstanding(existing),
        actor,
        basis: `duplicate chargeback ${id} ignored; the original filing stands`,
      });
      return snapshot(existing);
    }

    const history = this._escrow.history;
    let fundedCents: number;
    let lockedCents: number;
    try {
      // Net funded (backlog #1944): partial-refund tranches already
      // returned money to the sponsor, so the issuer cannot reverse
      // that slice again — cumulative chargeback principal is capped
      // at funded minus refunded, not the gross funded total.
      fundedCents = Math.round(
        (depositAmountFromHistory(history, this._escrow.id) -
          refundedAmountFromHistory(history, this._escrow.id)) *
          100
      );
      lockedCents = Math.round(
        lockedBalanceFromHistory(history, this._escrow.id) * 100
      );
    } catch (err) {
      throw new Error(
        `chargeback cannot be filed for escrow ${this._escrow.id}: ${(err as Error).message}`
      );
    }
    let filedPrincipal = 0;
    let earmarked = 0;
    for (const state of this._cases.values()) {
      filedPrincipal += state.principalCents;
      if (state.representmentOutcome !== "won") {
        earmarked += state.coveredByLockedCents;
      }
    }
    if (filedPrincipal + amountCents > fundedCents) {
      throw new Error(
        `chargeback exceeds funded total: filing ${amountCents} cents would take cumulative chargeback principal to ${filedPrincipal + amountCents} cents, above the ${fundedCents} cents funded for escrow ${this._escrow.id}`
      );
    }
    const availableLocked = Math.max(0, lockedCents - earmarked);
    const coveredByLockedCents = Math.min(amountCents, availableLocked);
    const state: CaseState = {
      chargebackId: id,
      reasonCode,
      filedAtMs: at,
      responseDueAtMs: at + this._windowMs,
      principalCents: amountCents,
      feeCents: this._feeCents,
      coveredByLockedCents,
      clawedPrincipalCents: 0,
      clawedFeeCents: 0,
      writtenOffPrincipalCents: 0,
      writtenOffFeeCents: 0,
      representmentCreditCents: 0,
      creatorReimbursementDueCents: 0,
      lockedRestorationDueCents: 0,
      representmentOutcome: undefined,
    };
    this._cases.set(id, state);
    this._append("filed", at, {
      chargebackId: id,
      amountCents,
      outstandingCents: outstanding(state),
      actor,
      basis:
        `chargeback ${id} filed against escrow ${this._escrow.id}: ` +
        `${amountCents} cents principal (${reasonCode}), ` +
        `${coveredByLockedCents} cents covered by locked funds, ` +
        `${outstanding(state)} cents clawback debt including the ${this._feeCents} cent processor fee; ` +
        `representment response due ${iso(state.responseDueAtMs)}`,
    });
    return snapshot(state);
  }

  /**
   * Record a clawback recovery collected from the creator. Applies
   * to principal debt first, then the fee. An amount above the
   * outstanding balance is rejected whole — over-collecting from
   * the creator is exactly the error this ledger exists to
   * prevent.
   */
  recordClawback(
    chargebackId: string,
    input: RecordClawbackInput
  ): ChargebackCase {
    assertPlainObject(input, "recordClawback input");
    assertKnownFields(input, CLAWBACK_FIELDS, "recordClawback input");
    assertPositiveCents(input.amountCents, "recordClawback input");
    if (typeof input.source !== "string" || !CLAWBACK_SOURCES.has(input.source)) {
      throw new Error(
        `invalid chargeback recordClawback input: source must be one of ${[...CLAWBACK_SOURCES].join(", ")}, got ${JSON.stringify(input.source)}`
      );
    }
    assertActor(input.actor, "recordClawback input");
    const state = this._caseOrThrow(chargebackId, "recordClawback");
    const at = this._readClock(input.atMs, "recordClawback");
    this._observe(at);
    this._applyRecovery(state, input.amountCents, "clawback");
    this._append("clawback", at, {
      chargebackId: state.chargebackId,
      amountCents: input.amountCents,
      outstandingCents: outstanding(state),
      actor: input.actor,
      basis:
        `clawback of ${input.amountCents} cents collected via ${input.source} ` +
        `for chargeback ${state.chargebackId}; ${outstanding(state)} cents outstanding`,
    });
    return snapshot(state);
  }

  /**
   * Write off unrecoverable debt. Requires a named actor and a
   * recorded reason — a write-off is an accounting decision, not a
   * silent balance adjustment. Applies to principal first, then
   * the fee, and can never exceed the outstanding balance.
   */
  writeOff(chargebackId: string, input: WriteOffInput): ChargebackCase {
    assertPlainObject(input, "writeOff input");
    assertKnownFields(input, WRITE_OFF_FIELDS, "writeOff input");
    assertPositiveCents(input.amountCents, "writeOff input");
    if (typeof input.actor !== "string" || input.actor.trim().length === 0) {
      throw new Error(
        "invalid chargeback writeOff input: actor is required and must be a non-empty string"
      );
    }
    assertActor(input.actor, "writeOff input");
    if (typeof input.reason !== "string" || input.reason.trim().length === 0) {
      throw new Error(
        "invalid chargeback writeOff input: reason is required and must be a non-empty string"
      );
    }
    const state = this._caseOrThrow(chargebackId, "writeOff");
    const at = this._readClock(input.atMs, "writeOff");
    this._observe(at);
    this._applyRecovery(state, input.amountCents, "write-off");
    this._append("write-off", at, {
      chargebackId: state.chargebackId,
      amountCents: input.amountCents,
      outstandingCents: outstanding(state),
      actor: input.actor,
      basis:
        `write-off of ${input.amountCents} cents for chargeback ${state.chargebackId} ` +
        `authorised by ${input.actor}: ${input.reason.trim()}; ` +
        `${outstanding(state)} cents outstanding`,
    });
    return snapshot(state);
  }

  /**
   * Record the issuer's representment decision. A win credits the
   * remaining principal debt, makes clawed principal reimbursable
   * to the creator, and makes the locked cover restorable to the
   * escrow; the processor fee stays outstanding. A loss leaves
   * the debt standing. Repeating the same outcome is an
   * idempotent duplicate; the opposite outcome throws.
   */
  resolveRepresentment(
    chargebackId: string,
    input: ResolveRepresentmentInput
  ): ChargebackCase {
    assertPlainObject(input, "resolveRepresentment input");
    assertKnownFields(input, RESOLVE_FIELDS, "resolveRepresentment input");
    if (input.outcome !== "won" && input.outcome !== "lost") {
      throw new Error(
        `invalid chargeback resolveRepresentment input: outcome must be "won" or "lost", got ${JSON.stringify(input.outcome)}`
      );
    }
    assertActor(input.actor, "resolveRepresentment input");
    const state = this._caseOrThrow(chargebackId, "resolveRepresentment");
    const at = this._readClock(input.atMs, "resolveRepresentment");
    this._observe(at);

    if (state.representmentOutcome !== undefined) {
      if (state.representmentOutcome !== input.outcome) {
        throw new Error(
          `chargeback conflict: representment for ${state.chargebackId} already resolved as ${state.representmentOutcome}; refusing to re-resolve it as ${input.outcome}`
        );
      }
      this._append("duplicate-ignored", at, {
        chargebackId: state.chargebackId,
        outstandingCents: outstanding(state),
        actor: input.actor,
        basis: `duplicate representment outcome (${input.outcome}) for chargeback ${state.chargebackId} ignored; the original resolution stands`,
      });
      return snapshot(state);
    }

    state.representmentOutcome = input.outcome;
    if (input.outcome === "won") {
      state.representmentCreditCents =
        principalDebt(state) -
        state.clawedPrincipalCents -
        state.writtenOffPrincipalCents;
      state.creatorReimbursementDueCents = state.clawedPrincipalCents;
      state.lockedRestorationDueCents = state.coveredByLockedCents;
      this._append("representment-won", at, {
        chargebackId: state.chargebackId,
        amountCents: state.representmentCreditCents,
        outstandingCents: outstanding(state),
        actor: input.actor,
        basis:
          `representment won for chargeback ${state.chargebackId}: issuer credited ` +
          `${state.representmentCreditCents} cents of principal debt, ` +
          `${state.creatorReimbursementDueCents} cents is reimbursable to the creator, ` +
          `${state.lockedRestorationDueCents} cents of locked cover is restorable to the escrow; ` +
          `the ${state.feeCents} cent processor fee is not refunded and ${outstanding(state)} cents remains outstanding`,
      });
    } else {
      this._append("representment-lost", at, {
        chargebackId: state.chargebackId,
        outstandingCents: outstanding(state),
        actor: input.actor,
        basis:
          `representment lost for chargeback ${state.chargebackId}: ` +
          `${outstanding(state)} cents remains outstanding for clawback or write-off`,
      });
    }
    return snapshot(state);
  }

  /**
   * Dispatch an escrow event through the earmark gate. Mirrors
   * `Escrow.dispatch(event, note, amount, opts)`. A release-class
   * event while unresolved cases earmark locked funds throws a
   * named rejection, records a `release-blocked` audit entry, and
   * leaves the escrow untouched. Non-release events pass straight
   * through.
   */
  dispatch(
    event: EscrowEvent,
    note?: string,
    amount?: number,
    opts?: DispatchOptions
  ): EscrowState {
    const at = this._dispatchTimeMs(opts);
    this._observe(at);
    if (RELEASE_EVENT_SET.has(event)) {
      const earmarked = this._earmarkedLockedCents();
      if (earmarked > 0) {
        this._append("release-blocked", at, {
          actor: opts?.actor,
          event,
          basis:
            `${event} blocked: ${earmarked} cents of locked funds for escrow ` +
            `${this._escrow.id} are earmarked for unresolved chargebacks`,
        });
        throw new Error(
          `chargeback earmark: ${event} blocked for escrow ${this._escrow.id} — ` +
            `${earmarked} cents of locked funds are earmarked for unresolved chargebacks ` +
            `and releasing them would pay the same money out twice`
        );
      }
    }
    return this._escrow.dispatch(event, note, amount, {
      ...opts,
      at: opts?.at ?? iso(at),
    });
  }

  /** One case by id, or `undefined` when no such case was filed. */
  case(chargebackId: string): ChargebackCase | undefined {
    const state =
      typeof chargebackId === "string"
        ? this._cases.get(chargebackId.trim())
        : undefined;
    return state === undefined ? undefined : snapshot(state);
  }

  /** Every filed case, in filing order. */
  cases(): ChargebackCase[] {
    return [...this._cases.values()].map(snapshot);
  }

  /**
   * Totals across cases at `atMs` (default: the ledger clock).
   * Reading the report does not advance the logical clock. A case
   * counts as overdue when it is unresolved and the read time is
   * strictly past its response deadline; reading exactly at the
   * deadline is not overdue.
   */
  report(atMs?: number): ChargebackReport {
    const at = this._readClock(atMs, "report");
    const byStatus: Record<ChargebackStatus, number> = {
      open: 0,
      "partially-recovered": 0,
      recovered: 0,
      "written-off": 0,
      won: 0,
      lost: 0,
    };
    const totals: ChargebackReport = {
      caseCount: this._cases.size,
      byStatus,
      principalCents: 0,
      feeCents: 0,
      coveredByLockedCents: 0,
      clawedBackCents: 0,
      writtenOffCents: 0,
      representmentCreditCents: 0,
      outstandingCents: 0,
      creatorReimbursementDueCents: 0,
      lockedRestorationDueCents: 0,
      earmarkedLockedCents: this._earmarkedLockedCents(),
      overdueResponseCount: 0,
    };
    for (const state of this._cases.values()) {
      byStatus[statusOf(state)] += 1;
      totals.principalCents += state.principalCents;
      totals.feeCents += state.feeCents;
      totals.coveredByLockedCents += state.coveredByLockedCents;
      totals.clawedBackCents +=
        state.clawedPrincipalCents + state.clawedFeeCents;
      totals.writtenOffCents +=
        state.writtenOffPrincipalCents + state.writtenOffFeeCents;
      totals.representmentCreditCents += state.representmentCreditCents;
      totals.outstandingCents += outstanding(state);
      totals.creatorReimbursementDueCents +=
        state.creatorReimbursementDueCents;
      totals.lockedRestorationDueCents += state.lockedRestorationDueCents;
      if (
        state.representmentOutcome === undefined &&
        at > state.responseDueAtMs
      ) {
        totals.overdueResponseCount += 1;
      }
    }
    return totals;
  }

  /** Detached copies of the hash-chained audit log, in order. */
  auditLog(): ChargebackAuditEntry[] {
    return this._audit.map((entry) => Object.freeze({ ...entry }));
  }

  /**
   * The standard settlement report for this escrow with the
   * chargeback totals attached as `chargebacks`, so reversal
   * exposure travels with the settlement record instead of living
   * in a side channel.
   */
  settlementReport(
    deposit: FeeBreakdown,
    opts?: ChargebackSettlementReportOptions
  ): ChargebackSettlementReport {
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
    return { ...report, chargebacks: this.report(opts?.atMs) };
  }

  private _earmarkedLockedCents(): number {
    let total = 0;
    for (const state of this._cases.values()) {
      if (state.representmentOutcome !== "won") {
        total += state.coveredByLockedCents;
      }
    }
    return total;
  }

  private _caseOrThrow(chargebackId: string, where: string): CaseState {
    const state =
      typeof chargebackId === "string"
        ? this._cases.get(chargebackId.trim())
        : undefined;
    if (state === undefined) {
      throw new Error(
        `unknown chargeback: no case ${JSON.stringify(chargebackId)} is filed for escrow ${this._escrow.id} (${where})`
      );
    }
    return state;
  }

  private _applyRecovery(
    state: CaseState,
    amountCents: number,
    kind: "clawback" | "write-off"
  ): void {
    const due = outstanding(state);
    if (amountCents > due) {
      throw new Error(
        `chargeback ${kind} exceeds outstanding: ${amountCents} cents against ${due} cents outstanding on chargeback ${state.chargebackId}; refusing to over-collect`
      );
    }
    const principalDue =
      principalDebt(state) -
      state.clawedPrincipalCents -
      state.writtenOffPrincipalCents -
      state.representmentCreditCents;
    const toPrincipal = Math.min(amountCents, principalDue);
    const toFee = amountCents - toPrincipal;
    if (kind === "clawback") {
      state.clawedPrincipalCents += toPrincipal;
      state.clawedFeeCents += toFee;
    } else {
      state.writtenOffPrincipalCents += toPrincipal;
      state.writtenOffFeeCents += toFee;
    }
  }

  private _dispatchTimeMs(opts?: DispatchOptions): number {
    if (opts?.at !== undefined) {
      const ms =
        opts.at instanceof Date ? opts.at.getTime() : Date.parse(opts.at);
      if (!Number.isFinite(ms)) {
        throw new Error(
          `invalid chargeback dispatch: at must be a valid timestamp, got ${JSON.stringify(opts.at)}`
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
        `invalid chargeback ${where}: timestamp must be a finite number of epoch milliseconds, got ${String(at)}`
      );
    }
    return at;
  }

  private _observe(at: number): void {
    if (this._lastObservedMs !== undefined && at < this._lastObservedMs) {
      throw new Error(
        `chargeback clock moved backwards: ${iso(at)} is before the last observed ${iso(this._lastObservedMs)}`
      );
    }
    this._lastObservedMs = at;
  }

  private _append(
    kind: ChargebackAuditKind,
    atMs: number,
    fields: {
      chargebackId?: string | undefined;
      amountCents?: number | undefined;
      outstandingCents?: number | undefined;
      actor?: string | undefined;
      event?: EscrowEvent | undefined;
      basis: string;
    }
  ): ChargebackAuditEntry {
    const prevHash =
      this._audit.length === 0
        ? "genesis"
        : this._audit[this._audit.length - 1]!.hash;
    const rest: Omit<ChargebackAuditEntry, "hash"> = {
      seq: this._audit.length + 1,
      kind,
      at: iso(atMs),
      ...(fields.chargebackId !== undefined
        ? { chargebackId: fields.chargebackId }
        : {}),
      ...(fields.amountCents !== undefined
        ? { amountCents: fields.amountCents }
        : {}),
      ...(fields.outstandingCents !== undefined
        ? { outstandingCents: fields.outstandingCents }
        : {}),
      ...(fields.actor !== undefined ? { actor: fields.actor } : {}),
      ...(fields.event !== undefined ? { event: fields.event } : {}),
      basis: fields.basis,
      prevHash,
    };
    const entry: ChargebackAuditEntry = { ...rest, hash: entryHash(rest) };
    this._audit.push(entry);
    return Object.freeze({ ...entry });
  }
}

/**
 * Open a chargeback / clawback ledger on an escrow; see
 * {@link ChargebackLedger} for the lifecycle and the honesty
 * boundaries (accounting overlay, caller-asserted actor,
 * in-memory state).
 */
export function openChargebackLedger(
  escrow: Escrow,
  config?: ChargebackConfig
): ChargebackLedger {
  return new ChargebackLedger(escrow, config);
}
