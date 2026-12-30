/**
 * Human-readable settlement report from the escrow audit history.
 *
 * Pure functions: the audit history (append-only event trail) decides *which*
 * money movements happened; the fee calculator and settlement math decide
 * *how much*. Every figure in the report is derived from those two sources,
 * nothing is invented.
 *
 * Money model (documented so the accounting stays auditable):
 * - FUND locks money from the sponsor into escrow. The initial FUND comes
 *   from CREATED; further FUND dispatches are allowed while the escrow is
 *   FUNDED (top-ups). The locked total is always the SUM of every FUND
 *   entry's amount — see `depositAmountFromHistory`.
 * - On RELEASE / ARBITRATE_RELEASE the escrow pays out per `settleRelease`
 *   with gross = deposit: creator receives `net`, the platform takes the
 *   pro fee, and any referral credits go to the referrer. When the trail
 *   already holds PARTIAL_RELEASE entries, the terminal settlement is
 *   the whole escrow as one cumulative batch per `settlePartialReleases`
 *   — the recorded tranches plus the still-locked remainder as the final
 *   tranche — so the fee is never charged twice on a released slice and
 *   the lifetime totals are the batch totals. By default the prior
 *   tranches' splits are re-derived at the terminal settlement's rate:
 *   the trail records only the released amounts, not the rate each slice
 *   was reported at. When the caller supplies
 *   `priorTrancheSettlements`, each prior tranche is instead settled at
 *   the rate it was actually reported at and only the still-locked
 *   remainder is settled at the terminal rate, so a rate change between
 *   tranches no longer restates earlier slices (backlog #1421).
 * - On a partial release the escrow stays FUNDED and `buildSettlementReport`
 *   reports the released slice per `settlePartialRelease` (fee charged on
 *   the slice only): creator receives the slice `net`, the platform takes
 *   the slice pro fee, referral credits go to the referrer, and the sponsor
 *   keeps the `remaining` balance locked — the sponsor's ledger row shows
 *   that remaining amount as still held, so the report still balances over
 *   the full deposit. The reported slice is incremental: PARTIAL_RELEASE
 *   tranches already in the trail count against the deposit too, so
 *   `remaining` is the deposit minus every released tranche (prior ones
 *   plus this slice), and a slice that would push the cumulative total
 *   past the deposit fails closed instead of stamping an over-release as
 *   balanced (backlog #1416). With prior tranches the slice report's
 *   ledger covers only this slice plus the still-locked remainder, so
 *   `balanced` is true only when there is no prior tranche — the prior
 *   tranches were already reported on their own reports.
 * - On ARBITRATE_REFUND / EXPIRE the still-locked remainder returns to
 *   the sponsor; money already paid out in PARTIAL_RELEASE tranches
 *   stays paid out and is shown on the creator's row as the released
 *   total — the trail records only the released amounts, not the fee
 *   split of the prior tranches, so without `priorTrancheSettlements`
 *   the platform fee portion of those tranches is folded into that
 *   figure while the sponsor's own figures stay exact. With
 *   `priorTrancheSettlements` supplied, the creator row instead shows
 *   the tranches' net total and the platform row their pro-fee total
 *   (backlog #1421).
 * - On ARBITRATE_SPLIT the still-locked balance is divided between
 *   creator and sponsor per the `splitCents` recorded on the terminal
 *   entry (backlog #1535): the creator leg settles exactly like a
 *   single partial release of the creator share — fee on the creator
 *   share only, per `settleArbitrationSplitCents` — and the sponsor
 *   leg is refunded in full, so the report's `splitSettlement` is the
 *   dollar twin of that cents settlement and the four party rows
 *   conserve the deposit exactly (`balanced: true`). Prior
 *   PARTIAL_RELEASE tranches are netted the same way the REFUNDED /
 *   EXPIRED branch nets them: the split divides only the still-locked
 *   remainder, and the released total is shown on the creator's row
 *   (folded with its fee by default, or split into net + pro-fee +
 *   credits with `priorTrancheSettlements`). The split amounts must
 *   sum exactly to the still-locked remainder — a missing `splitCents`
 *   or a sum that does not match fails closed, the same sum guard
 *   `dispatch` enforces — so a split report can never restate a
 *   different division than the one the quorum recorded.
 * - The oracle fee bundled into the deposit is NOT attributed to a separate
 *   party: this is an off-chain reproduction, not the on-chain contract, and
 *   splitting it would double-count. See README "Limitations (honest)".
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  Escrow,
  MAX_ESCROW_ID_LENGTH,
  MAX_SETTLEMENT_REF_LENGTH,
  type AuditKey,
  type EscrowEvent,
  type EscrowHistoryEntry,
  type EscrowState,
  verifyHistoryChain,
} from "./stateMachine.js";
import { formatMinorUnits, type FeeBreakdown } from "./feeCalculator.js";
import {
  settleArbitrationSplitCents,
  settlePartialRelease,
  settlePartialReleases,
  settleRelease,
  type ArbitrationSplitSettlement,
  type PartialSettlement,
  type Settlement,
} from "./settlement.js";

export type SettlementOutcome =
  | "released"
  | "refunded"
  | "expired"
  | "split"
  | "partially-released";

export type PartyRole = "sponsor" | "creator" | "platform" | "referrer";

const PARTY_LABELS: Record<PartyRole, string> = {
  sponsor: "Sponsor (depositor)",
  creator: "Creator (payee)",
  platform: "Platform (pro fee)",
  referrer: "Referrer (referral credits)",
};

export interface PartyLedger {
  party: PartyRole;
  label: string;
  inflow: number;
  outflow: number;
  /** inflow − outflow */
  net: number;
}

/** ISO 4217 alpha-3 code shape: exactly three uppercase ASCII letters. */
const ISO_4217_ALPHA3 = /^[A-Z]{3}$/;

/**
 * Validate an optional settlement currency. This checks the code shape
 * only (three uppercase letters, e.g. "USD", "EUR"); it does not verify
 * membership in the published ISO 4217 registry, and it performs no
 * conversion — the code is a label on the figures, which stay in the
 * caller's units. An illegal value throws before any money math runs,
 * so a mistyped code can never ship inside a signed report or webhook.
 */
function assertSettlementCurrency(
  currency: unknown,
  escrowId: string,
): asserts currency is string | undefined {
  if (currency === undefined) return;
  if (typeof currency !== "string" || !ISO_4217_ALPHA3.test(currency)) {
    const shown =
      typeof currency === "string" ? JSON.stringify(currency) : String(currency);
    throw new Error(
      `invalid settlement currency for ${escrowId}: ${shown} must be a 3-letter uppercase ISO 4217 code (e.g. "USD")`,
    );
  }
}

/**
 * Validate a settlement-report escrow identity: a non-empty string of at
 * most {@link MAX_ESCROW_ID_LENGTH} characters — the same cap the escrow
 * constructor (#1061), the CSV/JSON parsers, and `reconcileSettlements`
 * (#1067) enforce. A report the library builds must always be parseable
 * and reconcilable by the library itself, so the build path checks the
 * identity before any money math runs, and the history-amount helpers
 * check an explicitly passed label the same way. `prefix` is the
 * caller's error family (`cannot build settlement report` for the build
 * path, `cannot read settlement amount` for the helpers).
 */
function assertSettlementEscrowId(
  escrowId: unknown,
  prefix: string,
): asserts escrowId is string {
  if (typeof escrowId !== "string" || escrowId.length === 0) {
    throw new Error(`${prefix}: escrowId must be a non-empty string`);
  }
  if (escrowId.length > MAX_ESCROW_ID_LENGTH) {
    throw new Error(
      `${prefix}: escrowId must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${escrowId.length}`,
    );
  }
}

/**
 * Settlement parameters of one PARTIAL_RELEASE tranche already recorded
 * in the audit history, as reported when that tranche settled (backlog
 * #1421). `released` is the tranche amount from the trail;
 * `proFeeBps` the platform fee rate that tranche was actually charged
 * at; `referralCredits` the credits that tranche actually paid, if any.
 * See {@link SettlementReportInputs.priorTrancheSettlements}.
 */
export interface PriorTrancheSettlement {
  released: number;
  proFeeBps: number;
  referralCredits?: number;
}

export interface SettlementReportInputs {
  /**
   * Identity of the escrow this report is about. Must be a non-empty
   * string of at most `MAX_ESCROW_ID_LENGTH` (256) characters — the
   * same cap the escrow constructor enforces, so a report built here
   * can always be parsed (`parseSettlementReportCsv` /
   * `parseSettlementReportJson`) and reconciled
   * (`reconcileSettlements`) by this library. An empty or overlong id
   * throws `cannot build settlement report: …` before any money math
   * runs, and the batch wrapper records that failure per escrow
   * instead of aborting the batch.
   */
  escrowId: string;
  /** Append-only audit history, in seq order. */
  history: readonly EscrowHistoryEntry[];
  finalState: EscrowState;
  deposit: FeeBreakdown;
  /**
   * Optional ISO 4217 alpha-3 currency code for the figures in this
   * report (e.g. "USD"). When given it is carried verbatim onto the
   * report, the settlement webhook payload, the CSV export, and the
   * batch paths, and is covered by the webhook signature like every
   * other payload field. Omit it and the report keeps its previous
   * shape exactly: no `currency` key is emitted, so existing
   * snapshots, JSON exports, and receivers see zero change — the CSV
   * export still gains a `currency` column, left empty, so a
   * currency-less report's CSV keeps the same column shape as a
   * currency-carrying one. An illegal value (lowercase, wrong
   * length, non-letters, non-string) throws `invalid settlement
   * currency: …` before any money math runs. The code is a label only:
   * amounts are never converted, and no exchange rate is applied.
   */
  currency?: string;
  /**
   * Settlement parameters; used only when the outcome is `released`
   * or `split`. `gross` is ignored and always taken from
   * `deposit.deposit`, so the report can never disagree with the
   * locked deposit. For a `split` report the fee rate is charged on
   * the creator leg only, per `settleArbitrationSplitCents` — the
   * sponsor leg is refunded in full.
   */
  settlement?: { proFeeBps: number; referralCredits?: number };
  /**
   * Partial-release parameters; used only when the escrow is still
   * `FUNDED` and the caller wants a report for one released slice of the
   * locked deposit. The arithmetic is delegated to
   * `settlePartialRelease` with gross = `deposit.deposit`, so the slice
   * figures can never drift from the pure function's own math: the fee
   * is charged on the released amount only, `released` must not exceed
   * the deposit, and a negative net or overflow fails fast there. The
   * slice is incremental: PARTIAL_RELEASE tranches already in the audit
   * history count against the deposit too (backlog #1416), so
   * `released` here is this slice only and the cumulative total of
   * prior tranches plus this slice must not exceed the deposit — a
   * slice that would over-release fails closed with
   * `cannot build settlement report for …: partial releases total …`.
   * The escrow itself stays FUNDED — a partial release does not advance
   * state, and the report is evidence of the slice, not a state change.
   * Supplying this with a terminal `finalState` (RELEASED / REFUNDED /
   * EXPIRED) throws: a settled escrow's money is already fully
   * accounted for by its terminal outcome. Omit it and a FUNDED escrow
   * keeps its previous behavior (no settlement has happened yet).
   */
  partialRelease?: { released: number; proFeeBps: number; referralCredits?: number };
  /**
   * Actual settlement parameters of the PARTIAL_RELEASE tranches already
   * recorded in the audit history, in trail order — the rate (and any
   * referral credits) each slice was really reported at (backlog #1421).
   * The trail records only the released amounts, so without this the
   * terminal branches must re-derive every prior tranche's fee split at
   * the terminal settlement's rate, restating a slice reported earlier
   * at a different rate; with it, each prior tranche is settled at its
   * own rate and only the still-locked remainder is settled at the
   * terminal rate (RELEASED), and a REFUNDED / EXPIRED report splits
   * the released total into the tranches' net total (creator row) and
   * pro-fee total (platform row) instead of folding the fee into the
   * creator row. Each entry's `released` must match the corresponding
   * PARTIAL_RELEASE amount in the trail at cent precision, and the
   * entry count must equal the tranche count — a mismatch fails closed
   * (`cannot build settlement report for …: priorTrancheSettlements…`)
   * instead of silently settling the wrong amounts. Referral credits
   * are per tranche here: the credits a tranche actually paid, counted
   * once on that tranche — unlike `settlePartialReleases`, which takes
   * one batch-level figure and lands it on the first tranche. The
   * terminal settlement's own `referralCredits` still land on the final
   * (remainder) tranche, so the lifetime credit total is the sum of the
   * per-tranche figures plus the terminal one, never double-counted.
   * Only valid for a terminal `finalState` (RELEASED / REFUNDED /
   * EXPIRED); supplying it for a FUNDED escrow throws. Omit it and
   * both terminal branches keep their previous behavior exactly.
   */
  priorTrancheSettlements?: PriorTrancheSettlement[];
  /**
   * Key for a keyed (HMAC) audit hash chain, as produced by an escrow
   * constructed with `EscrowOptions.auditKey`. A keyed history must be
   * reported with the same key, otherwise the chain check fails closed
   * and no report is produced. Omit for unkeyed chains (the previous
   * behavior is unchanged). An empty key, or a key that is neither a
   * string nor a Buffer, throws `invalid audit key: …` before any
   * money math runs — the same fail-fast wording `verifyHistoryChain`
   * uses, since the check is delegated to it.
   */
  auditKey?: AuditKey;
}

export interface SettlementReport {
  escrowId: string;
  /**
   * ISO 4217 alpha-3 currency code carried from
   * {@link SettlementReportInputs.currency}, when the caller supplied
   * one. Absent when the report was built without a currency — the key
   * is omitted entirely, never present-but-undefined on the wire.
   */
  currency?: string;
  /**
   * The external payment reference carried by the terminal RELEASE
   * entry's `settlementRef` (backlog #1072) — the one pointer from
   * this audit report to the real-world payment (bank wire, chain
   * transaction, payout id) that settled the escrow. Present only
   * for the `released` or `split` outcome, and only when that
   * terminal entry carries a ref: a release without one keeps the
   * previous shape exactly (no key emitted), and `refunded` /
   * `expired` / `partially-released` reports never carry it — an
   * ARBITRATE_RELEASE never has a `settlementRef` either (the
   * history parser only allows it on RELEASE and ARBITRATE_SPLIT
   * entries), so a released-via-arbitration report has no key here.
   * The value is copied verbatim from the history entry; its shape
   * (non-empty string, at most `MAX_SETTLEMENT_REF_LENGTH`
   * characters) is the same rule the history parser enforces,
   * checked by the build path before the report is minted.
   */
  settlementRef?: string;
  /**
   * The external refund reference carried by the terminal
   * ARBITRATE_REFUND entry's `refundRef` (backlog #1123) — the one
   * pointer from this audit report to the real-world refund (bank
   * refund reference, payment-gateway refund id, payout batch id)
   * that refunded the escrow. Present only for the `refunded`
   * outcome, and only when that ARBITRATE_REFUND entry carries a
   * ref: a refund without one keeps the previous shape exactly (no
   * key emitted), and `released` / `expired` /
   * `partially-released` reports never carry it — a RELEASE entry
   * never has a `refundRef` either (the history parser only allows
   * it on ARBITRATE_REFUND), so a released report has no key here.
   * The value is copied verbatim from the history entry; its shape
   * (non-empty string, at most `MAX_SETTLEMENT_REF_LENGTH`
   * characters — the same shared cap as `settlementRef`) is the same
   * rule the history parser enforces, checked by the build path
   * before the report is minted.
   */
  refundRef?: string;
  outcome: SettlementOutcome;
  /** e.g. "VERIFY_PASS → RELEASE" for released, undefined otherwise */
  releasePath?: string | undefined;
  deposit: FeeBreakdown;
  /** Present only for the `released` outcome. */
  settlement?: Settlement;
  /**
   * Present only for the `split` outcome: the
   * `settleArbitrationSplitCents` result for the terminal split,
   * converted to dollars (the report's units) — `gross` is the
   * still-locked remainder the split divided (the full deposit when
   * no tranche was released before it), `creator` / `sponsor` the
   * two legs, `proFee` the fee on the creator leg only,
   * `creatorNet` the creator's payout, `totalOutflow` the
   * conservation sum. Computed in integer cents and converted, so
   * the figures agree with `settleArbitrationSplitCents` at exactly
   * ×100 — the dollar twin `settleArbitrationSplit` is not used
   * here, because its float fee can flip a half-cent on cent-exact
   * inputs.
   */
  splitSettlement?: ArbitrationSplitSettlement;
  /**
   * Present only for the `partially-released` outcome: the
   * `settlePartialRelease` result for the reported slice (`released`,
   * `proFee`, `referralCredits`, `net`), except `remaining`, which is
   * the cumulative still-locked remainder — the deposit minus every
   * released tranche, prior ones plus this slice (backlog #1416) —
   * not the slice's own remainder, so it matches the report's
   * top-level `remaining` and the sponsor's ledger inflow exactly.
   */
  partialSettlement?: PartialSettlement;
  /**
   * Amount still locked in escrow after the reported partial release
   * (`deposit.deposit` minus every released tranche: the prior
   * PARTIAL_RELEASE entries in the audit history plus the reported
   * slice — backlog #1416). Present only for the
   * `partially-released` outcome; the sponsor's ledger row carries the
   * same figure as its inflow (money still held on the sponsor's
   * behalf), and the slice's `partialSettlement.remaining` carries it
   * too, so the three cannot drift apart. With no prior tranche this
   * is the slice's own remainder and the report balances over the full
   * deposit; with prior tranches the ledger covers only this slice
   * plus the still-locked remainder, so `balanced` is false and the
   * prior tranches' money is accounted for on their own reports.
   */
  remaining?: number;
  parties: PartyLedger[];
  totalInflow: number;
  totalOutflow: number;
  /**
   * Conservation check: every cent that flowed out flowed in somewhere.
   * Note the refunded / expired caveat: when prior PARTIAL_RELEASE
   * tranches exist and no `priorTrancheSettlements` were supplied, the
   * creator row carries the released total with the tranches' platform
   * fee folded into it (the trail records only the released amounts,
   * not the fee split) — that row is money already paid out, not the
   * creator's net. Supply `priorTrancheSettlements` to split it into
   * the tranches' net total (creator) and pro-fee total (platform).
   */
  balanced: boolean;
  eventCount: number;
  firstEventAt?: string;
  lastEventAt?: string;
  /**
   * Settlement-evidence anchor (backlog #1430): the audit-trail tip
   * this report summarizes — the `seq` and hash-chain `hash` of the
   * last history entry the report was built from. For a terminal
   * report that entry IS the terminal entry (RELEASE /
   * ARBITRATE_REFUND / EXPIRE — the branch checks in
   * `buildSettlementReport` enforce last-event-is-terminal); for a
   * partially-released report it is the reported slice's
   * PARTIAL_RELEASE entry. `buildSettlementWebhook` derives its
   * default `eventId` from this pair
   * (`settlement-<escrowId>-<terminalSeq>-<first 12 hex of terminalHash>`),
   * so rebuilding the same settlement re-issues the same `eventId`
   * and a receiver deduplicating on `eventId` correctly drops the
   * rebuild instead of booking the settlement twice.
   *
   * Present only when the history was hash-chained (keyed HMAC or
   * unkeyed plain-SHA-256 — chaining is the default for every escrow,
   * keyed or not): a legacy hashless history carries no `hash` to
   * anchor on, and a `seq`-only anchor would collide across two
   * different histories of the same escrow that happen to share a
   * length — so no anchor is stamped and the webhook falls back to a
   * random UUID, the previous behavior. The two fields are
   * all-or-nothing: a report carrying exactly one of them is malformed
   * (see `assertReportShape`).
   * Hand-built reports carry no anchor unless the caller copies one
   * in; the webhook then derives from it the same way.
   */
  terminalSeq?: number;
  terminalHash?: string;
}

/**
 * Total amount locked into escrow by the audit history: the sum of the
 * `amount` on every FUND entry (initial deposit plus any top-ups).
 *
 * Returns `undefined` when the total cannot be established: no FUND event at
 * all, or at least one FUND event recorded without an amount (FUND's amount
 * is optional, and an unknown slice of the total must never be silently
 * treated as zero). Callers that require a number should use
 * `depositAmountFromHistory`, which throws on these inputs.
 */
function totalFundedAmount(
  history: readonly EscrowHistoryEntry[],
): number | undefined {
  const funds = history.filter((entry) => entry.event === "FUND");
  if (funds.length === 0) return undefined;
  let total = 0;
  for (const fund of funds) {
    if (fund.amount === undefined) return undefined;
    total += fund.amount;
  }
  return total;
}

/**
 * Read the locked deposit amount from the audit history.
 *
 * Top-ups add to the locked total, so this returns the SUM of the `amount`
 * recorded on every FUND entry (the initial deposit plus any top-ups), not
 * just the first one. Settlement math must never run on an amount the trail
 * does not corroborate: when there is no FUND event, or any FUND event was
 * recorded without an amount (FUND accepts an optional amount), this throws
 * `settlement requires a FUND amount` instead of letting undefined/NaN
 * silently poison the accounting.
 *
 * `escrowId` is only the label on those error messages. Omit it and the
 * default label `"escrow"` is used — that is a label for a call with no
 * report identity, not a report identity, so it is never validated. Pass
 * one explicitly and it is validated like a report identity (non-empty,
 * at most `MAX_ESCROW_ID_LENGTH` characters); an invalid label throws
 * `cannot read settlement amount: …` before the history is read.
 *
 * Fail-fast: a history that is not an array throws
 * `invalid depositAmountFromHistory: history must be an array` before
 * any label validation or FUND scan (backlog #1359) — the same wording
 * the batch entry points use for their own batch inputs (#1343/#1358).
 */
export function depositAmountFromHistory(
  history: readonly EscrowHistoryEntry[],
  escrowId?: string,
): number {
  // Fail-fast (backlog #1359): a non-array history throws a named error
  // instead of surfacing a bare `TypeError` from `totalFundedAmount`'s
  // `.filter` below — and it runs before the label validation, so a
  // caller passing the wrong shape gets the shape error first.
  assertBatchArray("depositAmountFromHistory", "history", history);
  const label = escrowId ?? "escrow";
  if (escrowId !== undefined) {
    assertSettlementEscrowId(escrowId, "cannot read settlement amount");
  }
  const total = totalFundedAmount(history);
  if (total === undefined) {
    const hasFund = history.some((entry) => entry.event === "FUND");
    throw new Error(
      hasFund
        ? `settlement requires a FUND amount for ${label}: a FUND event was recorded without an amount`
        : `settlement requires a FUND amount for ${label}: no FUND event in the audit history`,
    );
  }
  return total;
}

/**
 * Sum of all PARTIAL_RELEASE amounts in the audit history — the total
 * paid out in tranches so far. Symmetric to
 * {@link depositAmountFromHistory} (same shape, same `escrowId` for
 * error messages), with one deliberate asymmetry: an escrow with no
 * PARTIAL_RELEASE event at all has released 0, not an error — a
 * fresh escrow's released total is 0 by definition, and callers
 * computing the still-locked balance (`deposit - released`) need
 * that zero, not a throw. The strict half is kept: a
 * PARTIAL_RELEASE entry recorded without an amount throws
 * `settlement requires a PARTIAL_RELEASE amount` instead of letting
 * an uncorroborated release silently understate the paid-out total.
 * Dispatch always records an amount on PARTIAL_RELEASE, so a live
 * escrow never hits that throw — it guards hand-built or legacy
 * histories. Use it wherever a report or webhook payload needs the
 * paid-out tranche total alongside the locked deposit.
 *
 * `escrowId` is only the label on those error messages. Omit it and the
 * default label `"escrow"` is used — that is a label for a call with no
 * report identity, not a report identity, so it is never validated. Pass
 * one explicitly and it is validated like a report identity (non-empty,
 * at most `MAX_ESCROW_ID_LENGTH` characters); an invalid label throws
 * `cannot read settlement amount: …` before the history is read.
 *
 * Fail-fast: a history that is not an array throws
 * `invalid releasedAmountFromHistory: history must be an array` before
 * any label validation or scan (backlog #1359) — the same wording the
 * batch entry points use for their own batch inputs (#1343/#1358).
 * Without it a string history was worse than a throw: iterating a
 * string yields its characters, none of them a PARTIAL_RELEASE entry,
 * so the function silently returned 0 for a caller bug.
 */
export function releasedAmountFromHistory(
  history: readonly EscrowHistoryEntry[],
  escrowId?: string,
): number {
  // Fail-fast (backlog #1359): a non-array history throws a named error
  // instead of surfacing a bare `TypeError` from the iteration below
  // (`history is not iterable`) — and it runs before the label
  // validation, so a caller passing the wrong shape gets the shape
  // error first.
  assertBatchArray("releasedAmountFromHistory", "history", history);
  const label = escrowId ?? "escrow";
  if (escrowId !== undefined) {
    assertSettlementEscrowId(escrowId, "cannot read settlement amount");
  }
  let total = 0;
  let hasRelease = false;
  for (const entry of history) {
    if (entry.event !== "PARTIAL_RELEASE") continue;
    hasRelease = true;
    if (entry.amount === undefined) {
      throw new Error(
        `settlement requires a PARTIAL_RELEASE amount for ${label}: a PARTIAL_RELEASE event was recorded without an amount`,
      );
    }
    total += entry.amount;
  }
  return hasRelease ? total : 0;
}

/**
 * Sum of all PARTIAL_REFUND amounts in the audit history — the total
 * returned to the sponsor in refund tranches so far (backlog #1944).
 * The refund-side mirror of {@link releasedAmountFromHistory}, same
 * shape and same strictness: no PARTIAL_REFUND event at all reads 0,
 * a PARTIAL_REFUND entry recorded without an amount throws
 * `settlement requires a PARTIAL_REFUND amount` instead of letting an
 * uncorroborated refund silently understate the returned total.
 * Dispatch always records an amount on PARTIAL_REFUND, so a live
 * escrow never hits that throw — it guards hand-built or legacy
 * histories. The still-locked balance is the deposit minus released
 * tranches minus refunded tranches (see
 * {@link lockedBalanceFromHistory}); terminal settlement branches net
 * this total the same way they net prior partial releases, so money
 * already returned in tranches is never refunded or released twice.
 *
 * `escrowId` label and fail-fast history check mirror
 * {@link releasedAmountFromHistory} exactly.
 */
export function refundedAmountFromHistory(
  history: readonly EscrowHistoryEntry[],
  escrowId?: string,
): number {
  assertBatchArray("refundedAmountFromHistory", "history", history);
  const label = escrowId ?? "escrow";
  if (escrowId !== undefined) {
    assertSettlementEscrowId(escrowId, "cannot read settlement amount");
  }
  let total = 0;
  let hasRefund = false;
  for (const entry of history) {
    if (entry.event !== "PARTIAL_REFUND") continue;
    hasRefund = true;
    if (entry.amount === undefined) {
      throw new Error(
        `settlement requires a PARTIAL_REFUND amount for ${label}: a PARTIAL_REFUND event was recorded without an amount`,
      );
    }
    total += entry.amount;
  }
  return hasRefund ? total : 0;
}

/**
 * Audit events after which no funds remain locked: a terminal
 * settlement (full release, arbitrated release / refund / split) or
 * an expiry moves every still-locked dollar out of the escrow, so a
 * history containing one of these has a locked balance of 0 however
 * much was released in tranches before it.
 */
const TERMINAL_SETTLEMENT_EVENTS: ReadonlySet<EscrowEvent> = new Set([
  "RELEASE",
  "ARBITRATE_RELEASE",
  "ARBITRATE_REFUND",
  "ARBITRATE_SPLIT",
  "EXPIRE",
]);

/**
 * Still-locked remainder of the deposit, read from the audit history:
 * the FUND total minus every PARTIAL_RELEASE tranche so far, or 0
 * once a terminal settlement event has landed. Symmetric to
 * {@link depositAmountFromHistory} and
 * {@link releasedAmountFromHistory} (same shape, same `escrowId` for
 * error messages, same fail-fast history check). The FUND
 * requirement is delegated, not re-implemented: no FUND event, or a
 * FUND recorded without an amount, throws the same
 * `settlement requires a FUND amount` error as
 * `depositAmountFromHistory`. A history containing a terminal
 * settlement event returns 0 — the terminal leg itself moves the
 * remainder out, and `releasedAmountFromHistory` never counts it, so
 * a plain `deposit - released` would overstate the locked balance
 * after a full RELEASE (or an arbitrated split / refund / expiry).
 * Otherwise this is exactly `deposit - released`, rounded to cents
 * the way the report builder rounds the same subtraction, and a
 * PARTIAL_RELEASE recorded without an amount throws the same
 * `settlement requires a PARTIAL_RELEASE amount` error as the
 * released reader. Use it wherever a caller needs the amount a
 * terminal settlement must still cover — the ARBITRATE_SPLIT
 * sum check, a webhook payload, or a settlement report — instead of
 * hand-subtracting the two sibling readers and getting the terminal
 * case wrong.
 *
 * `escrowId` is only the label on those error messages. Omit it and
 * the default label `"escrow"` is used — that is a label for a call
 * with no report identity, not a report identity, so it is never
 * validated. Pass one explicitly and it is validated like a report
 * identity (non-empty, at most `MAX_ESCROW_ID_LENGTH` characters);
 * an invalid label throws `cannot read settlement amount: …` before
 * the history is read.
 *
 * Fail-fast: a history that is not an array throws
 * `invalid lockedBalanceFromHistory: history must be an array` before
 * any label validation or scan (backlog #1359) — the same wording
 * the batch entry points use for their own batch inputs (#1343/#1358).
 */
export function lockedBalanceFromHistory(
  history: readonly EscrowHistoryEntry[],
  escrowId?: string,
): number {
  // Fail-fast (backlog #1359): a non-array history throws a named error
  // instead of surfacing a bare `TypeError` from the iteration below —
  // and it runs before the label validation, so a caller passing the
  // wrong shape gets the shape error first.
  assertBatchArray("lockedBalanceFromHistory", "history", history);
  if (escrowId !== undefined) {
    assertSettlementEscrowId(escrowId, "cannot read settlement amount");
  }
  // Delegated, not re-implemented: the FUND requirement (and its exact
  // error wording) is `depositAmountFromHistory`'s — a locked balance
  // without a corroborated deposit is not a number.
  const deposit = depositAmountFromHistory(history, escrowId);
  // A terminal settlement event settles the escrow: the terminal leg
  // moves the whole remainder out, so the locked balance is 0 even
  // when the tranches released so far sum to less than the deposit.
  if (
    history.some((entry) => TERMINAL_SETTLEMENT_EVENTS.has(entry.event))
  ) {
    return 0;
  }
  const released = releasedAmountFromHistory(history, escrowId);
  const refunded = refundedAmountFromHistory(history, escrowId);
  return round2(deposit - released - refunded);
}

/**
 * The three money figures for one escrow, read from its audit
 * history: how much was funded, how much was released in tranches,
 * and how much is still locked.
 */
export interface SettlementPosition {
  /** Total funded: the sum of every FUND entry's amount (initial deposit plus top-ups). */
  funded: number;
  /**
   * Total released in PARTIAL_RELEASE tranches so far. The terminal
   * leg is deliberately NOT counted here: a full RELEASE, an
   * arbitrated release / split / refund, or an expiry moves the
   * still-locked remainder out without recording a tranche, so a
   * RELEASED escrow with no prior tranches reports `released: 0`.
   * Callers that need the terminal leg included use
   * `totalReleased`'s per-escrow rule instead.
   */
  released: number;
  /**
   * Total returned to the sponsor in PARTIAL_REFUND tranches so far
   * (backlog #1944). Before any terminal event the identity is
   * funded = released + refunded + locked.
   */
  refunded: number;
  /**
   * Still-locked remainder: the deposit minus every released and
   * refunded tranche, or 0 once a terminal settlement event has
   * landed (see {@link lockedBalanceFromHistory}).
   */
  locked: number;
}

/**
 * Structured single-instance settlement position: the funded /
 * released / locked triple for one escrow, so a caller holding an
 * instance no longer has to import the three history-level readers
 * and pass `escrow.history` to each by hand — the dataquest
 * lifecycle's `remainingOwed(task)` is the same shape of read on
 * that side.
 *
 * Pure delegation, no new summation logic: `funded` is
 * {@link depositAmountFromHistory}, `released` is
 * {@link releasedAmountFromHistory}, `locked` is
 * {@link lockedBalanceFromHistory}, each over the escrow's own
 * history and labelled with its id. The terminal locked-is-0 model
 * is inherited as-is from `lockedBalanceFromHistory`.
 *
 * Two honest consequences of that delegation, pinned by the tests
 * rather than left implicit:
 *
 * - Before any terminal settlement event, the three figures add up:
 *   `funded === released + locked` (cent-rounded, the same
 *   `round2` the locked reader applies). After a terminal event
 *   they do not: `locked` drops to 0 while `released` stays at the
 *   tranche total, because the terminal leg is not a tranche — a
 *   RELEASED escrow with no prior tranches reports
 *   `{ funded: 10630, released: 0, locked: 0 }`, and the 10630 that
 *   left on the terminal leg is visible only in the settlement
 *   report, not in this triple. Do not read `funded - released` as
 *   "still locked" after settlement; read `locked`.
 * - An escrow that was never funded throws the same named error as
 *   `depositAmountFromHistory` (`settlement requires a FUND amount
 *   for <id>: no FUND event in the audit history`) instead of
 *   reporting a zero position — a zero funded figure would be a
 *   guess, not a reading. A non-`Escrow` argument throws
 *   `invalid settlementPosition: escrow must be an Escrow, got …`
 *   (the same `instanceof Escrow` rule the batch selectors and
 *   `isSettlementComplete` use).
 *
 * Pure: reads the escrow's history, never mutates or dispatches,
 * and returns a fresh object on every call — mutating the returned
 * triple cannot touch the escrow.
 */
export function settlementPosition(escrow: Escrow): SettlementPosition {
  if (!(escrow instanceof Escrow)) {
    throw new Error(
      `invalid settlementPosition: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`,
    );
  }
  const history = escrow.history;
  return {
    funded: depositAmountFromHistory(history, escrow.id),
    released: releasedAmountFromHistory(history, escrow.id),
    refunded: refundedAmountFromHistory(history, escrow.id),
    locked: lockedBalanceFromHistory(history, escrow.id),
  };
}

/**
 * Batch guard for the batch-total readers below: the same shape rule
 * the batch selectors use (`assertEscrowBatch` in
 * `src/stateMachine.ts`, which is private to that module, so this is
 * its local mirror, not a second rule) — a non-array batch, or an
 * entry that is not an `Escrow` instance, throws a named error
 * instead of surfacing a bare `TypeError` from the `.history` read
 * below. A plain object with the right fields is rejected
 * deliberately: it is not an escrow, and silently treating it as one
 * would let a hand-built object bypass the state machine's
 * invariants. The guard runs before the duplicate check, so a
 * malformed batch is never masked by a duplicate-id error.
 */
function assertEscrowBatchForTotals(
  fnName: string,
  escrows: readonly Escrow[],
): void {
  assertBatchArray(fnName, "escrows", escrows);
  for (let i = 0; i < escrows.length; i++) {
    if (!(escrows[i] instanceof Escrow)) {
      throw new Error(
        `invalid ${fnName}: escrows[${i}] must be an Escrow, got ${escrows[i] === null ? "null" : typeof escrows[i]}`,
      );
    }
  }
}

/**
 * Duplicate guard for the batch-total readers: two entries carrying
 * the same escrow id would double-count one escrow's money in the
 * total, so the batch fails closed before any figure is summed — the
 * same rule `buildSettlementReports` applies to report batches and
 * dataquest's `totalPaidOut` to payout batches. Two distinct
 * `Escrow` instances with the same id are duplicates too: the id is
 * the identity, not the object.
 */
function assertNoDuplicateEscrowIds(
  fnName: string,
  escrows: readonly Escrow[],
): void {
  const seen = new Set<string>();
  for (const escrow of escrows) {
    if (seen.has(escrow.id)) {
      throw new Error(
        `invalid ${fnName}: duplicate escrow ${JSON.stringify(escrow.id)} in batch: escrowIds must be unique within a batch (a repeated escrow would double-count in the totals)`,
      );
    }
    seen.add(escrow.id);
  }
}

/**
 * Released total for one escrow, including the terminal leg: the
 * tranches already paid out plus whatever the terminal event moved
 * out of escrow. The terminal leg is what
 * {@link releasedAmountFromHistory} deliberately does not count — it
 * reads PARTIAL_RELEASE entries only — so this is the reader to use
 * when the question is "how much money left this escrow", not "how
 * much went out in tranches":
 *
 * - RELEASE / ARBITRATE_RELEASE: the terminal leg moves the whole
 *   still-locked remainder to the creator, so the released total is
 *   the full deposit (tranches plus remainder).
 * - ARBITRATE_SPLIT: only the creator's share of the split was
 *   released; the sponsor's share was refunded. The shares must sum
 *   exactly to the still-locked balance — the same BigInt sum check
 *   dispatch enforces, mirrored here — so a hand-built history
 *   dividing a different total fails closed instead of feeding a
 *   reconciliation total a wrong creator leg; a split entry without
 *   `splitCents` fails closed the same way the report builder does.
 * - ARBITRATE_REFUND / EXPIRE: the remainder returns to the sponsor,
 *   so only the tranches already paid out count as released.
 * - Non-terminal: only the tranches count; money still locked has
 *   not been released.
 *
 * Fail-closed like its building blocks: a PARTIAL_RELEASE recorded
 * without an amount throws the helper's
 * `settlement requires a PARTIAL_RELEASE amount`; a terminal release
 * or split on a history with no FUND amount throws the helper's
 * `settlement requires a FUND amount`; tranches summing past the
 * deposit throw instead of reporting a negative remainder.
 */
function releasedForEscrow(escrow: Escrow): number {
  const history = escrow.history;
  const tranches = releasedAmountFromHistory(history, escrow.id);
  const last = history[history.length - 1];
  if (
    last?.event === "RELEASE" ||
    last?.event === "ARBITRATE_RELEASE" ||
    last?.event === "ARBITRATE_SPLIT"
  ) {
    const deposit = depositAmountFromHistory(history, escrow.id);
    const refunded = refundedAmountFromHistory(history, escrow.id);
    const remaining = round2(deposit - tranches - refunded);
    if (!Number.isFinite(remaining) || remaining < 0) {
      throw new Error(
        `cannot compute released total for ${escrow.id}: partial releases total ${tranches} but the deposit is ${deposit} (the released total must not exceed the deposit)`,
      );
    }
    if (last.event === "ARBITRATE_SPLIT") {
      const split = last.splitCents;
      if (split === undefined) {
        throw new Error(
          `cannot compute released total for ${escrow.id}: ARBITRATE_SPLIT entry has no splitCents (the split amounts are the event)`,
        );
      }
      for (const [key, value] of [
        ["creatorCents", split.creatorCents],
        ["sponsorCents", split.sponsorCents],
      ] as const) {
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0
        ) {
          throw new Error(
            `cannot compute released total for ${escrow.id}: split ${key} must be a non-negative safe integer number of cents, got ${JSON.stringify(value)}`,
          );
        }
      }
      // The split must divide the whole still-locked remainder — the
      // same sum guard `dispatch` enforces (in BigInt, so shares whose
      // sum overflows Number.MAX_SAFE_INTEGER are rejected as a
      // mismatch instead of silently rounding). The locked remainder
      // is cent-rounded dollars by the library's money model, so the
      // cents conversion is exact for every legal input.
      const lockedCents = Math.round(remaining * 100);
      const splitTotal =
        BigInt(split.creatorCents) + BigInt(split.sponsorCents);
      if (splitTotal !== BigInt(lockedCents)) {
        throw new Error(
          `cannot compute released total for ${escrow.id}: split amounts must equal the locked balance: creator ${split.creatorCents} + sponsor ${split.sponsorCents} = ${splitTotal} cents but ${lockedCents} cents are still locked`,
        );
      }
      return round2(tranches + split.creatorCents / 100);
    }
    // Terminal release moves the whole still-locked remainder out, so
    // the released total is the deposit net of any partial-refund
    // tranches already returned to the sponsor — tranches plus
    // remainder — not the tranches alone.
    return round2(deposit - refunded);
  }
  // ARBITRATE_REFUND / EXPIRE return the remainder to the sponsor, so
  // only the tranches already paid out count as released. A
  // non-terminal escrow likewise counts only its tranches.
  return tranches;
}

/**
 * Total deposited across a batch of escrows: the sum of
 * {@link depositAmountFromHistory} over each escrow's audit history
 * (initial FUND plus any top-ups). The batch counterpart to the
 * single-escrow reader — the escrow-side peer of dataquest's
 * `totalPaidOut` / `totalQuoted` batch readers — for a reconciliation
 * screen that needs "how much money is (or was) locked across these
 * escrows" without hand-rolling the loop and its guards.
 *
 * - An escrow with no FUND event contributes 0: it holds no money,
 *   and that is not an error. A FUND recorded without an amount is
 *   different — the total is unknowable, so the helper's
 *   `settlement requires a FUND amount` throws instead of silently
 *   treating the unknown slice as zero.
 * - Every escrow counts at its deposited total whatever its state:
 *   a RELEASED escrow's deposit was locked in before it was paid
 *   out, a REFUNDED / EXPIRED one's before it was returned — the
 *   deposited total is about money locked, not money still held
 *   (read `lockedBalanceFromHistory` per escrow for the still-held
 *   remainder).
 * - A repeated escrow id throws before any figure is summed: a
 *   duplicated entry would double-count one escrow's money.
 * - Pure: no escrow is read except through its public `history`
 *   getter, and nothing is dispatched or mutated.
 * - Overflow is fail-fast, not silent: each addition is
 *   cent-rounded the way the settlement math rounds, and a total
 *   that stops being finite throws
 *   `total deposited computation overflowed: inputs too large`
 *   instead of returning `Infinity` and poisoning a reconciliation
 *   total. A legacy giant rehydrated through `fromHistory` overflows
 *   the same way a cumulative batch does.
 * - Escrows carry no currency: a batch mixes currencies only if the
 *   caller mixes them, and the total is then a raw sum across
 *   currencies — keep the batch single-currency, the way
 *   `summarizeSettlementReports` keeps its per-currency buckets.
 *
 * An empty batch returns 0.
 */
export function totalDeposited(escrows: readonly Escrow[]): number {
  assertEscrowBatchForTotals("totalDeposited", escrows);
  assertNoDuplicateEscrowIds("totalDeposited", escrows);
  let total = 0;
  for (const escrow of escrows) {
    const history = escrow.history;
    if (!history.some((entry) => entry.event === "FUND")) continue;
    const deposited = depositAmountFromHistory(history, escrow.id);
    total = round2(total + deposited);
    if (!Number.isFinite(total)) {
      throw new Error(
        "total deposited computation overflowed: inputs too large",
      );
    }
  }
  return total;
}

/**
 * Total released across a batch of escrows: the sum of the
 * per-escrow released total — tranches plus the terminal leg, see
 * `releasedForEscrow` — over each escrow's audit history. The
 * released-side counterpart to {@link totalDeposited}: a RELEASED
 * escrow counts its full deposit as released, a split counts its
 * tranches plus the creator's share, and a REFUNDED / EXPIRED
 * escrow counts only the tranches already paid out before the
 * remainder was returned to the sponsor. The same batch guards as
 * `totalDeposited` apply (non-array / non-`Escrow` / duplicate id
 * fail fast), the same cent-rounded accumulation and
 * `total released computation overflowed: inputs too large`
 * fail-fast on overflow, and the same purity: nothing is dispatched
 * or mutated.
 *
 * An empty batch returns 0.
 */
export function totalReleased(escrows: readonly Escrow[]): number {
  assertEscrowBatchForTotals("totalReleased", escrows);
  assertNoDuplicateEscrowIds("totalReleased", escrows);
  let total = 0;
  for (const escrow of escrows) {
    total = round2(total + releasedForEscrow(escrow));
    if (!Number.isFinite(total)) {
      throw new Error(
        "total released computation overflowed: inputs too large",
      );
    }
  }
  return total;
}

/**
 * Total still locked across a batch of escrows: the sum of
 * {@link lockedBalanceFromHistory} over each escrow's audit history
 * — the still-held counterpart to {@link totalDeposited} (money
 * locked in, terminal included) and {@link totalReleased} (money
 * paid out, terminal leg included), for a reconciliation screen
 * that needs "how much is still held across these escrows" without
 * hand-rolling the loop and its guards. It is also the batch form
 * of `settlementPosition(escrow).locked`.
 *
 * - An escrow with no FUND event contributes 0: it holds no money,
 *   and that is not an error (the same rule `totalDeposited`
 *   applies). A FUND recorded without an amount is different — the
 *   still-held slice is unknowable, so the delegated reader's
 *   `settlement requires a FUND amount` throws instead of silently
 *   treating the unknown slice as zero.
 * - A terminal escrow contributes 0 whatever its outcome — RELEASED,
 *   split, REFUNDED, or EXPIRED: the terminal leg moved the whole
 *   remainder out, so nothing is still held even when the tranches
 *   released so far sum to less than the deposit. A non-terminal
 *   escrow contributes its deposit (initial FUND plus top-ups)
 *   minus the PARTIAL_RELEASE tranches paid out so far.
 * - A repeated escrow id throws before any figure is summed: a
 *   duplicated entry would double-count one escrow's money. The
 *   same batch guards as `totalDeposited` / `totalReleased` apply
 *   (non-array / non-`Escrow` entry fails fast with a named error).
 * - Pure: no escrow is read except through its public `history`
 *   getter, and nothing is dispatched or mutated.
 * - Overflow is fail-fast, not silent: each addition is
 *   cent-rounded the way the settlement math rounds, and a total
 *   that stops being finite throws
 *   `total locked computation overflowed: inputs too large`
 *   instead of returning `Infinity` and poisoning a reconciliation
 *   total.
 * - Escrows carry no currency: a batch mixes currencies only if the
 *   caller mixes them, and the total is then a raw sum across
 *   currencies — keep the batch single-currency.
 *
 * An empty batch returns 0.
 */
export function totalLocked(escrows: readonly Escrow[]): number {
  assertEscrowBatchForTotals("totalLocked", escrows);
  assertNoDuplicateEscrowIds("totalLocked", escrows);
  let total = 0;
  for (const escrow of escrows) {
    const history = escrow.history;
    if (!history.some((entry) => entry.event === "FUND")) continue;
    const locked = lockedBalanceFromHistory(history, escrow.id);
    total = round2(total + locked);
    if (!Number.isFinite(total)) {
      throw new Error(
        "total locked computation overflowed: inputs too large",
      );
    }
  }
  return total;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Validate the settlement reference a terminal history entry
 * carries, before it is copied onto a report. The rule is the same
 * one the history parser enforces (`src/stateMachine.ts`, the
 * `settlementRef` branch of the snapshot entry validator): a
 * non-empty string of at most `MAX_SETTLEMENT_REF_LENGTH`
 * characters — the parser also restricts the field to RELEASE
 * entries, and the build path enforces that half by only ever
 * reading the ref off the terminal entry (see the RELEASED branch
 * below). A live escrow can never produce an illegal ref (dispatch
 * and the parser both reject it), so this only fires for hand-built
 * histories passed straight to the builder — and there it must fail
 * closed, because an illegal ref minted onto a report would then
 * fail the library's own CSV/JSON shape checks downstream.
 */
function assertSettlementRef(
  ref: unknown,
  escrowId: string,
): asserts ref is string {
  if (typeof ref !== "string" || ref.length === 0) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: settlementRef must be a non-empty string, got ${JSON.stringify(ref)}`,
    );
  }
  if (ref.length > MAX_SETTLEMENT_REF_LENGTH) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${ref.length}`,
    );
  }
}

/**
 * Validate the refund reference a terminal history entry carries,
 * before it is copied onto a report. The mirror of
 * {@link assertSettlementRef} for the refund side: the same rule the
 * history parser enforces (`src/stateMachine.ts`, the `refundRef`
 * branch of the snapshot entry validator) — a non-empty string of at
 * most `MAX_SETTLEMENT_REF_LENGTH` characters, the shared cap — and
 * the build path enforces the entry restriction by only ever reading
 * the ref off the terminal entry (see the REFUNDED branch below). A
 * live escrow can never produce an illegal ref (dispatch and the
 * parser both reject it), so this only fires for hand-built histories
 * passed straight to the builder — and there it must fail closed,
 * because an illegal ref minted onto a report would then fail the
 * library's own CSV/JSON shape checks downstream.
 */
function assertRefundRef(
  ref: unknown,
  escrowId: string,
): asserts ref is string {
  if (typeof ref !== "string" || ref.length === 0) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: refundRef must be a non-empty string, got ${JSON.stringify(ref)}`,
    );
  }
  if (ref.length > MAX_SETTLEMENT_REF_LENGTH) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${ref.length}`,
    );
  }
}

function ledger(
  party: PartyRole,
  inflow: number,
  outflow: number,
): PartyLedger {
  inflow = round2(inflow);
  outflow = round2(outflow);
  return { party, label: PARTY_LABELS[party], inflow, outflow, net: round2(inflow - outflow) };
}

/**
 * Shape validation for `priorTrancheSettlements` (backlog #1421): an
 * array of records with only `released` / `proFeeBps` /
 * `referralCredits`, each amount a finite non-negative number. Runs
 * before any money math, so a typo'd key or a string amount fails as a
 * named configuration error. The value ranges (proFeeBps an integer in
 * [0, 10000], referralCredits non-negative, no negative net) are left
 * to `settlePartialRelease`, which re-validates them per tranche when
 * the splits are actually settled — the same split of duties as the
 * `settlement` / `partialRelease` parameter objects above.
 */
function assertPriorTrancheSettlementsShape(
  supplied: unknown,
  escrowId: string,
): asserts supplied is PriorTrancheSettlement[] {
  if (!Array.isArray(supplied)) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: priorTrancheSettlements must be an array of { released, proFeeBps, referralCredits? }, got ${JSON.stringify(supplied)}`,
    );
  }
  for (let i = 0; i < supplied.length; i++) {
    const entry: unknown = supplied[i];
    if (!isRecord(entry)) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}] must be an object { released, proFeeBps, referralCredits? }, got ${JSON.stringify(entry)}`,
      );
    }
    assertKnownReportFields(
      `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}]`,
      entry,
      PRIOR_TRANCHE_SETTLEMENT_FIELDS,
    );
    if (
      typeof entry.released !== "number" ||
      !Number.isFinite(entry.released) ||
      entry.released < 0
    ) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}].released must be a finite non-negative number, got ${JSON.stringify(entry.released)}`,
      );
    }
    if (
      typeof entry.proFeeBps !== "number" ||
      !Number.isFinite(entry.proFeeBps)
    ) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}].proFeeBps must be a finite number, got ${JSON.stringify(entry.proFeeBps)}`,
      );
    }
    if (
      entry.referralCredits !== undefined &&
      (typeof entry.referralCredits !== "number" ||
        !Number.isFinite(entry.referralCredits) ||
        entry.referralCredits < 0)
    ) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}].referralCredits must be a finite non-negative number, got ${JSON.stringify(entry.referralCredits)}`,
      );
    }
  }
}

/**
 * Settle the prior tranches at the rates they were actually reported at
 * (backlog #1421): each entry of `supplied` must line up with the
 * corresponding PARTIAL_RELEASE amount in the trail, in order and at
 * cent precision — the trail is the evidence for the amounts, the
 * caller only supplies the rates. A count or amount mismatch fails
 * closed instead of settling the wrong slices. Each tranche is settled
 * through `settlePartialRelease`, so fee rounding, the proFeeBps range,
 * and the negative-net guard are the same as every other settlement
 * path; the per-tranche `remaining` is not used (only proFee /
 * referralCredits / net feed the lifetime totals). Totals are rounded
 * to cents as they accumulate, so the sum of cent-rounded tranche
 * figures cannot drift by float dust.
 */
function sumPriorTrancheSettlements(
  priorAmounts: readonly number[],
  supplied: readonly PriorTrancheSettlement[],
  depositAmount: number,
  escrowId: string,
): { totalProFee: number; totalReferralCredits: number; totalNet: number } {
  if (supplied.length !== priorAmounts.length) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: priorTrancheSettlements has ${supplied.length} ${supplied.length === 1 ? "entry" : "entries"} but the audit history has ${priorAmounts.length} PARTIAL_RELEASE ${priorAmounts.length === 1 ? "tranche" : "tranches"} (one entry per tranche, in trail order)`,
    );
  }
  let totalProFee = 0;
  let totalReferralCredits = 0;
  let totalNet = 0;
  for (let i = 0; i < priorAmounts.length; i++) {
    const entry = supplied[i];
    const priorAmount = priorAmounts[i];
    if (entry === undefined || priorAmount === undefined) {
      // Unreachable: the length check above proves `supplied` and
      // `priorAmounts` line up one-to-one, and `i` stays in range —
      // kept so a missing tranche fails closed instead of reading
      // through `undefined`.
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}] has no matching audit history tranche`,
      );
    }
    if (round2(entry.released) !== round2(priorAmount)) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements[${i}].released ${entry.released} does not match the audit history PARTIAL_RELEASE amount ${priorAmount} (amounts must match at cent precision)`,
      );
    }
    const slice = settlePartialRelease({
      gross: depositAmount,
      released: priorAmount,
      proFeeBps: entry.proFeeBps,
      referralCredits: entry.referralCredits,
    });
    totalProFee = round2(totalProFee + slice.proFee);
    totalReferralCredits = round2(totalReferralCredits + slice.referralCredits);
    totalNet = round2(totalNet + slice.net);
  }
  return { totalProFee, totalReferralCredits, totalNet };
}

/**
 * Build the settlement report. Throws when the escrow has not reached a
 * terminal state, when the audit history's hash chain is broken or mixes
 * chained and hashless entries (tampered, deleted, or reordered entries —
 * the same standard the snapshot parser enforces), when a released/refunded
 * escrow has an empty history (the audit trail is the evidence; no trail,
 * no report), or when the caller-supplied deposit disagrees with the FUND
 * amount recorded in the audit history (fail fast instead of accounting for
 * money the trail never saw). A keyed history must be reported with the
 * same `auditKey` the escrow was built with: without it, or with the
 * wrong key, the chain check fails closed and no report is produced —
 * a keyed escrow previously could not be reported at all, because the
 * report path had no way to pass the key through.
 *
 * The report identity is checked first among the report's own fields:
 * an empty or overlong `escrowId` (over `MAX_ESCROW_ID_LENGTH`, 256)
 * throws `cannot build settlement report: …` before the currency check,
 * the chain check, or any money math runs — a report the library builds
 * must always pass the library's own parsers and `reconcileSettlements`,
 * so the build path enforces the same identity cap those paths enforce.
 * Before even that, the `inputs` object itself is shape-checked: a null,
 * string, number, or array `inputs` — or a missing or non-object
 * `deposit` — throws `cannot build settlement report: …` instead of a
 * bare `TypeError` from destructuring, so a caller bug surfaces as a
 * named configuration error. Unknown keys fail closed at the same point
 * (`cannot build settlement report: unknown field "…"`), at the top
 * level, inside the `deposit` breakdown, and inside the nested
 * `settlement` / `partialRelease` objects — a typo'd key is never
 * silently ignored.
 *
 * The one non-terminal report is the partial release: a FUNDED escrow
 * plus `partialRelease` inputs yields outcome `"partially-released"`,
 * with the released slice settled per `settlePartialRelease` and the
 * remainder still locked (see the `remaining` field). A FUNDED escrow
 * without `partialRelease` still throws as before, and `partialRelease`
 * with a terminal state throws — a settled escrow's money is already
 * fully accounted for. Recorded tranches are accounted for by the
 * terminal branches themselves: a RELEASED report settles the whole
 * escrow as one cumulative batch (recorded tranches plus the remainder,
 * per `settlePartialReleases`), and a REFUNDED / EXPIRED report refunds
 * only the still-locked remainder, with the released total shown on the
 * creator's row — see the module header for the exact money model and
 * the stated limitation (the trail records amounts only, not the prior
 * tranches' fee splits). A RELEASED escrow whose terminal event is
 * ARBITRATE_SPLIT is a fourth terminal shape, not a release: it yields
 * outcome `"split"` (backlog #1535), dividing only the still-locked
 * remainder per the terminal entry's `splitCents` — the split amounts
 * must sum exactly to that remainder, and a missing or mismatching
 * `splitCents` fails closed — with the fee charged on the creator leg
 * only, per `settleArbitrationSplitCents`. A split report is never a
 * released report: the outcomes differ, and neither branch accepts
 * the other's terminal event.
 *
 * A `released` report carries the terminal RELEASE entry's
 * `settlementRef` on `SettlementReport.settlementRef` when the entry
 * has one, so the report keeps its pointer to the real-world payment;
 * a release without a ref, and every other outcome, omit the key, so
 * those shapes are byte-identical to before. An illegal ref on the
 * terminal entry (empty, non-string, or over
 * `MAX_SETTLEMENT_REF_LENGTH` characters — the history parser's rule)
 * throws `cannot build settlement report: …` instead of minting a
 * report the library's own parsers would refuse. The mirror holds for
 * refunds: a `refunded` report carries the terminal ARBITRATE_REFUND
 * entry's `refundRef` on `SettlementReport.refundRef` when the entry
 * has one, and an illegal ref — or a ref on any other terminal entry
 * — fails the build the same way. A `split` report carries the
 * terminal ARBITRATE_SPLIT entry's `settlementRef` the same way a
 * released report carries a RELEASE entry's (the parser allows the ref
 * on both events); a `refundRef` on a split entry fails closed like
 * anywhere else.
 */
export function buildSettlementReport(
  inputs: SettlementReportInputs,
): SettlementReport {
  // Shape first, before destructuring: a non-object `inputs` is the
  // caller's bug and must fail as a named configuration error, not as a
  // bare TypeError from the destructure below.
  if (!isRecord(inputs)) {
    throw new Error(
      `cannot build settlement report: inputs must be an object, got ${JSON.stringify(inputs)}`,
    );
  }
  // Unknown top-level fields fail closed before anything is consumed:
  // a typo'd key used to be silently ignored here.
  assertKnownReportFields(
    "cannot build settlement report",
    inputs,
    SETTLEMENT_REPORT_FIELDS,
  );
  const { escrowId, history, finalState, deposit, auditKey, currency } = inputs;
  // Same for the deposit: `{}` or a missing/non-object `deposit` must
  // fail named here, not as `reading 'deposit'` on the next line.
  if (!isRecord(deposit)) {
    throw new Error(
      `cannot build settlement report: deposit must be an object, got ${JSON.stringify(deposit)}`,
    );
  }
  // The deposit is carried verbatim onto the report (and from there
  // onto the webhook payload and CSV export), so an unknown key in it
  // would propagate to receivers: fail closed on the breakdown shape.
  assertKnownReportFields(
    "cannot build settlement report: deposit",
    deposit,
    SETTLEMENT_REPORT_DEPOSIT_FIELDS,
  );
  // The nested settlement parameters get the same treatment: they are
  // only consumed on the RELEASED branch, but a typo'd key must fail
  // here, not silently fall through on a refunded escrow.
  if (inputs.settlement !== undefined) {
    if (!isRecord(inputs.settlement)) {
      throw new Error(
        `cannot build settlement report: settlement must be an object { proFeeBps, referralCredits? }, got ${JSON.stringify(inputs.settlement)}`,
      );
    }
    assertKnownReportFields(
      "cannot build settlement report: settlement",
      inputs.settlement,
      SETTLEMENT_PARAMS_FIELDS,
    );
  }
  const depositAmount = deposit.deposit;

  // Report identity first: an empty or overlong escrowId is the caller's
  // bug and must fail fast before the currency check, the chain check,
  // or any money math runs, so a report that could never be parsed or
  // reconciled by this library is never minted.
  assertSettlementEscrowId(escrowId, "cannot build settlement report");

  // Caller configuration first: an illegal currency is the caller's bug
  // and must fail fast even before the history chain is inspected, so
  // it can never be masked by (or mask) a chain failure.
  assertSettlementCurrency(currency, escrowId);

  // The audit history is the sole evidence for every figure below, so it
  // must be integrity-checked before any money math runs: an attacker who
  // rewrote an amount, edited a note, deleted an entry, or reordered the
  // trail could otherwise make a clean-looking report out of a tampered
  // history. A fully hashless history is legacy and passes through (nothing
  // to verify), while a mix of chained and hashless entries is rejected —
  // exactly the semantics of verifyHistoryChain, aligned with the snapshot
  // parser's rules.
  if (!verifyHistoryChain(history, auditKey)) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: audit history hash chain is broken or mixes chained and hashless entries (an entry was tampered with, deleted, or reordered)`,
    );
  }

  // Fail fast on an uncorroborated deposit: when the audit history records
  // FUND amounts, their total (initial deposit + any top-ups) must match the
  // caller-supplied deposit — otherwise the report would silently produce
  // garbage accounting from an amount the trail cannot confirm. A FUND event
  // recorded without an amount keeps the previous behavior (the deposit is
  // the caller's responsibility); use depositAmountFromHistory() to require it.
  //
  // The comparison is done at cent precision (round2 on both sides), not on
  // the raw floats: this library's money model is "all amounts are rounded
  // to cents", and raw float addition can be off by an ulp — e.g. 0.1 + 0.2
  // sums to 0.30000000000000004 while calculateDeposit() produces exactly
  // 0.3. An exact !== comparison would reject a legitimately funded escrow.
  const fundedTotal = totalFundedAmount(history);
  if (fundedTotal !== undefined && round2(fundedTotal) !== round2(depositAmount)) {
    throw new Error(
      `cannot build settlement report for ${escrowId}: deposit ${depositAmount} does not match the FUND total ${fundedTotal} recorded in the audit history`,
    );
  }

  // A partial release only makes sense for an escrow that is still
  // FUNDED: the money of a terminal escrow is already fully accounted
  // for by its terminal outcome, so a slice on top of it would double
  // count. Checked here — after the chain check, so a tampered history
  // still reports the broken chain first — and before any branch runs.
  // The slice numbers themselves are validated by settlePartialRelease
  // inside the FUNDED branch (released ≤ deposit, fee bounds, no
  // negative net, no overflow).
  if (inputs.partialRelease !== undefined) {
    if (
      typeof inputs.partialRelease !== "object" ||
      inputs.partialRelease === null ||
      Array.isArray(inputs.partialRelease)
    ) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: partialRelease must be an object { released, proFeeBps, referralCredits? }, got ${JSON.stringify(inputs.partialRelease)}`,
      );
    }
    // Unknown nested fields fail closed, like the top-level inputs:
    // a typo'd `release` or `proFeeBp` must not silently fall through
    // to the settlePartialRelease call below.
    assertKnownReportFields(
      `cannot build settlement report for ${escrowId}: partialRelease`,
      inputs.partialRelease,
      PARTIAL_RELEASE_PARAMS_FIELDS,
    );
    if (finalState !== "FUNDED") {
      throw new Error(
        `cannot build settlement report for ${escrowId}: partialRelease is only valid for a FUNDED escrow (state is ${finalState})`,
      );
    }
  }

  // Prior-tranche settlements only make sense for a terminal escrow:
  // they describe how money already paid out was split, and a FUNDED
  // escrow's slice report settles only its own slice (backlog #1421).
  // Shape-checked here, before any money math; the match against the
  // trail's tranche amounts is checked inside each terminal branch,
  // where the tranche list is read.
  if (inputs.priorTrancheSettlements !== undefined) {
    assertPriorTrancheSettlementsShape(inputs.priorTrancheSettlements, escrowId);
    if (
      finalState !== "RELEASED" &&
      finalState !== "REFUNDED" &&
      finalState !== "EXPIRED"
    ) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: priorTrancheSettlements is only valid for a terminal escrow (state is ${finalState})`,
      );
    }
  }

  // Settlement-evidence anchor (backlog #1430): the last history
  // entry's seq + hash-chain value, stamped onto every report the
  // builder mints (terminal reports: the terminal entry itself, since
  // the branch checks below enforce last-event-is-terminal;
  // partially-released reports: the reported slice's PARTIAL_RELEASE
  // entry). Only when the entry carries a hash — a legacy hashless
  // history gets no anchor (see the interface doc above).
  const lastHistoryEntry = history[history.length - 1];
  const anchor =
    lastHistoryEntry !== undefined && lastHistoryEntry.hash !== undefined
      ? {
          terminalSeq: lastHistoryEntry.seq,
          terminalHash: lastHistoryEntry.hash,
        }
      : undefined;

  // The audit window is omitted entirely when the history is empty,
  // so a report never carries an explicit `undefined` timestamp (the
  // branches below throw on an empty history before `base` is used,
  // but the object is built first).
  const firstEventAt = history[0]?.at;
  const lastEventAt = history[history.length - 1]?.at;
  const base = {
    escrowId,
    // Omitted entirely when no currency was supplied, so a
    // currency-less report serializes exactly as before.
    ...(currency !== undefined ? { currency } : {}),
    deposit,
    eventCount: history.length,
    ...(firstEventAt !== undefined ? { firstEventAt } : {}),
    ...(lastEventAt !== undefined ? { lastEventAt } : {}),
    // Omitted entirely when the history is hashless, so a legacy
    // report serializes exactly as before.
    ...(anchor !== undefined ? anchor : {}),
  };

  // A RELEASED escrow whose terminal event is ARBITRATE_SPLIT is a
  // split, not a release (backlog #1535): the still-locked remainder
  // is divided between creator and sponsor per the `splitCents`
  // recorded on the terminal entry, the fee charged on the creator
  // leg only. Checked before the RELEASED branch below, so a split
  // history never reaches the release path and is never restated as
  // a full release — the split amounts are the event, the same way
  // the amount is the event on PARTIAL_RELEASE.
  if (
    finalState === "RELEASED" &&
    history.length > 0 &&
    history[history.length - 1]?.event === "ARBITRATE_SPLIT"
  ) {
    const lastEntry = history[history.length - 1];
    if (lastEntry === undefined)
      throw new Error(
        `cannot build settlement report for ${escrowId}: split escrow has an empty audit history`,
      );
    if (!inputs.settlement)
      throw new Error(
        `cannot build settlement report for ${escrowId}: settlement parameters (proFeeBps) are required for a split escrow`,
      );
    // The split amounts are the event: a terminal entry without
    // them, or with malformed shares, is not a split that can be
    // reported — the history parser enforces the same shape on
    // restore, so a live escrow can never produce this, and a
    // hand-built history fails closed here instead of minting a
    // report from invented legs.
    const splitCents = lastEntry.splitCents;
    if (splitCents === undefined) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: ARBITRATE_SPLIT entry has no splitCents (the split amounts are the event)`,
      );
    }
    for (const [key, value] of [
      ["creatorCents", splitCents.creatorCents],
      ["sponsorCents", splitCents.sponsorCents],
    ] as const) {
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0
      ) {
        throw new Error(
          `cannot build settlement report for ${escrowId}: split ${key} must be a non-negative safe integer number of cents, got ${JSON.stringify(value)}`,
        );
      }
    }
    // Prior partial releases are part of this settlement, not on top
    // of it (backlog #1400, same as the release/refund branches):
    // the split divides only the still-locked remainder — money
    // already paid out in tranches stays paid out and is shown on
    // the creator's row. By default the released total is shown
    // folded with its fee (the trail records only the released
    // amounts, not the fee split); with `priorTrancheSettlements`
    // supplied it is split into the tranches' net + pro-fee +
    // credits (backlog #1421), exactly like the REFUNDED branch.
    const releasedTotal = releasedAmountFromHistory(history, escrowId);
    // Partial-refund tranches (backlog #1944) net the same way:
    // money already returned to the sponsor is not still locked,
    // so every remainder below subtracts it and the sponsor row
    // carries it as inflow already received.
    const refundedTotal = refundedAmountFromHistory(history, escrowId);
    const priorAmounts: number[] = [];
    for (const entry of history) {
      if (entry.event !== "PARTIAL_RELEASE") continue;
      if (entry.amount === undefined) {
        // Unreachable after `releasedAmountFromHistory` above, which
        // throws on exactly this shape — kept so the scan never
        // silently drops an amountless tranche.
        throw new Error(
          `settlement requires a PARTIAL_RELEASE amount for ${escrowId}: a PARTIAL_RELEASE event was recorded without an amount`,
        );
      }
      priorAmounts.push(entry.amount);
    }
    const prior =
      inputs.priorTrancheSettlements !== undefined
        ? sumPriorTrancheSettlements(
            priorAmounts,
            inputs.priorTrancheSettlements,
            depositAmount,
            escrowId,
          )
        : undefined;
    const remaining = round2(depositAmount - releasedTotal - refundedTotal);
    if (!Number.isFinite(remaining) || remaining < 0) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: partial releases total ${releasedTotal} but the deposit is ${depositAmount} (the released total must not exceed the deposit)`,
      );
    }
    // The split must divide the whole still-locked remainder — the
    // same sum guard `dispatch` enforces (in BigInt, so shares whose
    // sum overflows Number.MAX_SAFE_INTEGER are rejected as a
    // mismatch instead of silently rounding). The locked remainder
    // is cent-rounded dollars by the library's money model, so the
    // cents conversion is exact for every legal input.
    const lockedCents = Math.round(remaining * 100);
    const splitTotal =
      BigInt(splitCents.creatorCents) + BigInt(splitCents.sponsorCents);
    if (splitTotal !== BigInt(lockedCents)) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: split amounts must equal the locked balance: creator ${splitCents.creatorCents} + sponsor ${splitCents.sponsorCents} = ${splitTotal} cents but ${lockedCents} cents are still locked`,
      );
    }
    // The settlement math is the cents function, not the dollar
    // twin: its half-up BigInt fee rounding is exact on cent-exact
    // inputs, while the dollar twin can flip a half-cent on float
    // dust. Referral credits ride in dollars on `inputs.settlement`
    // like every other branch, so they are converted the same way
    // the remainder is — exact for cent-rounded credits.
    const referralCreditsCents = Math.round(
      (inputs.settlement.referralCredits ?? 0) * 100,
    );
    const split = settleArbitrationSplitCents({
      grossCents: lockedCents,
      creatorCents: splitCents.creatorCents,
      proFeeBps: inputs.settlement.proFeeBps,
      referralCreditsCents,
    });
    const splitSettlement: ArbitrationSplitSettlement = {
      gross: remaining,
      creator: split.creatorCents / 100,
      sponsor: split.sponsorCents / 100,
      proFee: split.proFeeCents / 100,
      referralCredits: split.referralCreditsCents / 100,
      creatorNet: split.creatorNetCents / 100,
      totalOutflow: split.totalOutflowCents / 100,
      balanced: split.balanced,
    };
    // The report keeps the pointer to the real-world split payment:
    // the terminal ARBITRATE_SPLIT entry's `settlementRef`, when it
    // carries one — the parser allows the ref on RELEASE and
    // ARBITRATE_SPLIT alike, so a split ref is as legitimate as a
    // release ref. A `refundRef` on the split entry is malformed
    // history (the parser only allows it on ARBITRATE_REFUND) and
    // fails closed instead of being silently dropped, the same rule
    // as the other terminal branches.
    if (lastEntry.settlementRef !== undefined) {
      assertSettlementRef(lastEntry.settlementRef, escrowId);
    }
    if (lastEntry.refundRef !== undefined) {
      assertRefundRef(lastEntry.refundRef, escrowId);
      throw new Error(
        `cannot build settlement report for ${escrowId}: refundRef is only allowed on ARBITRATE_REFUND entries, got it on ARBITRATE_SPLIT`,
      );
    }
    // Ledger over the full deposit, so the report balances: the
    // sponsor's outflow is the whole locked deposit, its inflow is
    // the sponsor leg back; the creator row carries the split's
    // creator net plus the prior tranches (folded, or split at their
    // recorded rates with `priorTrancheSettlements`); the platform
    // row the split fee plus the prior tranches' fees; the referrer
    // row the split credits plus the prior tranches' credits. The
    // four nets sum to zero by the split's own conservation plus the
    // prior tranches' conservation (net + fee + credits = released
    // per tranche).
    const parties = [
      ledger(
        "sponsor",
        round2(split.sponsorCents / 100 + refundedTotal),
        depositAmount,
      ),
      ledger(
        "creator",
        round2(
          (prior ? prior.totalNet : releasedTotal) +
            split.creatorNetCents / 100,
        ),
        0,
      ),
      ledger(
        "platform",
        round2(
          (prior ? prior.totalProFee : 0) + split.proFeeCents / 100,
        ),
        0,
      ),
      ledger(
        "referrer",
        round2(
          (prior ? prior.totalReferralCredits : 0) +
            split.referralCreditsCents / 100,
        ),
        0,
      ),
    ];
    const totalInflow = round2(parties.reduce((s, p) => s + p.inflow, 0));
    const totalOutflow = round2(parties.reduce((s, p) => s + p.outflow, 0));
    return {
      ...base,
      outcome: "split",
      ...(lastEntry.settlementRef !== undefined
        ? { settlementRef: lastEntry.settlementRef }
        : {}),
      splitSettlement,
      parties,
      totalInflow,
      totalOutflow,
      // sponsor leg + creator net + fee + credits + prior tranches
      // === deposit by the split's conservation (and the tranches'
      // own), so both totals equal the deposit.
      balanced: totalInflow === depositAmount && totalOutflow === depositAmount,
    };
  }

  if (finalState === "RELEASED") {
    if (history.length === 0)
      throw new Error(
        `cannot build settlement report for ${escrowId}: released escrow has an empty audit history`,
      );
    const lastEntry = history[history.length - 1];
    if (lastEntry === undefined)
      throw new Error(
        `cannot build settlement report for ${escrowId}: released escrow has an empty audit history`,
      );
    const lastEvent: EscrowEvent = lastEntry.event;
    if (lastEvent !== "RELEASE" && lastEvent !== "ARBITRATE_RELEASE")
      throw new Error(
        `cannot build settlement report for ${escrowId}: state is RELEASED but the last audit event is ${lastEvent}`,
      );
    if (!inputs.settlement)
      throw new Error(
        `cannot build settlement report for ${escrowId}: settlement parameters (proFeeBps) are required for a released escrow`,
      );
    // Prior partial releases are part of this settlement, not on top of
    // it (backlog #1400): the audit trail records one PARTIAL_RELEASE
    // entry per tranche already paid out, so settling the full deposit
    // again here would charge the platform fee a second time on the
    // released slice and credit the creator with money already paid.
    // The terminal settlement is therefore the whole escrow as one
    // cumulative batch — the recorded tranches plus the still-locked
    // remainder as the final tranche — per `settlePartialReleases`,
    // so the lifetime totals are the batch totals and referral credits
    // are counted exactly once, on the first tranche, by that
    // function's own convention. By default the fee split of the prior
    // tranches is re-derived at this settlement's proFeeBps: the trail
    // records only the released amounts, not the rate each slice was
    // reported at, so a slice reported earlier at a different rate is
    // restated at the terminal rate here. When the caller supplies
    // `priorTrancheSettlements` (backlog #1421), each prior tranche is
    // instead settled at the rate it was actually reported at and only
    // the remainder is settled at the terminal rate — the lifetime
    // totals are then the per-tranche actuals, and a rate change
    // between tranches no longer restates earlier slices. With no prior
    // tranche the batch is a single tranche and the figures are
    // byte-identical to the plain `settleRelease` below. An
    // over-released trail (hand-built history only — dispatch caps
    // every tranche at the locked balance) fails closed instead of
    // settling a negative remainder.
    const releasedTotal = releasedAmountFromHistory(history, escrowId);
    // Partial-refund tranches (backlog #1944) net the same way:
    // money already returned to the sponsor is not still locked,
    // so every remainder below subtracts it and the sponsor row
    // carries it as inflow already received.
    const refundedTotal = refundedAmountFromHistory(history, escrowId);
    const priorAmounts: number[] = [];
    for (const entry of history) {
      if (entry.event !== "PARTIAL_RELEASE") continue;
      if (entry.amount === undefined) {
        // Unreachable after `releasedAmountFromHistory` above, which
        // throws on exactly this shape — kept so the scan never
        // silently drops an amountless tranche.
        throw new Error(
          `settlement requires a PARTIAL_RELEASE amount for ${escrowId}: a PARTIAL_RELEASE event was recorded without an amount`,
        );
      }
      priorAmounts.push(entry.amount);
    }
    const remaining = round2(depositAmount - releasedTotal - refundedTotal);
    if (!Number.isFinite(remaining) || remaining < 0) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: partial releases total ${releasedTotal} but the deposit is ${depositAmount} (the released total must not exceed the deposit)`,
      );
    }
    // Per-tranche actuals (backlog #1421): settle the prior tranches
    // at their recorded rates — checked here, before the settlement
    // computation below, so a supplied split that does not line up
    // with the trail fails closed even when no tranche was ever
    // released (a non-empty split list for a tranche-less escrow is a
    // caller bug, not a no-op). With no splits supplied this is
    // undefined and the batch path below runs unchanged.
    const prior =
      inputs.priorTrancheSettlements !== undefined
        ? sumPriorTrancheSettlements(
            priorAmounts,
            inputs.priorTrancheSettlements,
            depositAmount,
            escrowId,
          )
        : undefined;
    const settlement =
      priorAmounts.length === 0
        ? settleRelease({
            gross: round2(depositAmount - refundedTotal),
            proFeeBps: inputs.settlement.proFeeBps,
            referralCredits: inputs.settlement.referralCredits,
          })
        : prior !== undefined
          ? (() => {
              // Per-tranche actuals: each prior tranche at its own
              // recorded rate, the remainder at the terminal rate. The
              // terminal settlement's referralCredits land on the
              // remainder tranche here (not the first, as the batch
              // below does) — the lifetime totals are the same either
              // way, since the report only carries totals.
              const remainderSlice = settlePartialRelease({
                gross: round2(depositAmount - refundedTotal),
                released: remaining,
                proFeeBps: inputs.settlement.proFeeBps,
                referralCredits: inputs.settlement.referralCredits,
              });
              return {
                gross: round2(depositAmount - refundedTotal),
                proFee: round2(prior.totalProFee + remainderSlice.proFee),
                referralCredits: round2(
                  prior.totalReferralCredits + remainderSlice.referralCredits,
                ),
                net: round2(prior.totalNet + remainderSlice.net),
              };
            })()
          : (() => {
              const batch = settlePartialReleases({
                gross: round2(depositAmount - refundedTotal),
                releases: [...priorAmounts, remaining],
                proFeeBps: inputs.settlement.proFeeBps,
                referralCredits: inputs.settlement.referralCredits,
              });
              return {
                gross: round2(depositAmount - refundedTotal),
                proFee: batch.totalProFee,
                referralCredits: batch.totalReferralCredits,
                net: batch.totalNet,
              };
            })();
    const prev =
      history.length >= 2 ? history[history.length - 2]?.event ?? null : null;
    // The report keeps the pointer to the real-world payment: the
    // terminal RELEASE entry's `settlementRef`, when it carries one.
    // A RELEASE entry is the only entry that may carry a ref (the
    // history parser enforces that), so a ref on the terminal entry
    // of an ARBITRATE_RELEASE is malformed history and fails closed
    // here instead of being silently dropped — a live escrow can
    // never produce that shape. No ref on the entry, no key on the
    // report: a ref-less release keeps the previous shape exactly.
    // (`lastEntry` is the guarded terminal entry from the top of this
    // branch — the history is non-empty here, so it is defined.)
    if (lastEntry.settlementRef !== undefined) {
      assertSettlementRef(lastEntry.settlementRef, escrowId);
      if (lastEvent !== "RELEASE") {
        throw new Error(
          `cannot build settlement report for ${escrowId}: settlementRef is only allowed on RELEASE entries, got it on ${lastEvent}`,
        );
      }
    }
    // The refund side's ref can never appear on a released report's
    // terminal entry either (the parser only allows it on
    // ARBITRATE_REFUND): fail closed instead of silently dropping it,
    // the same rule as the settlementRef check above.
    if (lastEntry.refundRef !== undefined) {
      assertRefundRef(lastEntry.refundRef, escrowId);
      throw new Error(
        `cannot build settlement report for ${escrowId}: refundRef is only allowed on ARBITRATE_REFUND entries, got it on ${lastEvent}`,
      );
    }
    const parties = [
      // Sponsor inflow is the partial-refund total already returned
      // (0 when no refund tranche exists, the previous figure).
      ledger("sponsor", refundedTotal, depositAmount),
      ledger("creator", settlement.net, 0),
      ledger("platform", settlement.proFee, 0),
      ledger("referrer", settlement.referralCredits, 0),
    ];
    const totalInflow = round2(parties.reduce((s, p) => s + p.inflow, 0));
    const totalOutflow = round2(parties.reduce((s, p) => s + p.outflow, 0));
    return {
      ...base,
      outcome: "released",
      releasePath: prev ? `${prev} → ${lastEvent}` : lastEvent,
      ...(lastEvent === "RELEASE" && lastEntry.settlementRef !== undefined
        ? { settlementRef: lastEntry.settlementRef }
        : {}),
      settlement,
      parties,
      totalInflow,
      totalOutflow,
      // By settleRelease's own arithmetic: net + proFee + referralCredits === gross.
      balanced: totalInflow === depositAmount && totalOutflow === depositAmount,
    };
  }

  if (finalState === "REFUNDED" || finalState === "EXPIRED") {
    if (history.length === 0)
      throw new Error(
        `cannot build settlement report for ${escrowId}: ${finalState === "REFUNDED" ? "refunded" : "expired"} escrow has an empty audit history`,
      );
    // Symmetric to the RELEASED branch: a terminal state's report must be
    // backed by a matching terminal event. Without this, a REFUNDED escrow
    // whose last audit entry is EXPIRE (corrupted history) would silently
    // produce a full-refund report with no visible evidence of the mismatch.
    const lastEntry = history[history.length - 1];
    if (lastEntry === undefined)
      throw new Error(
        `cannot build settlement report for ${escrowId}: ${finalState === "REFUNDED" ? "refunded" : "expired"} escrow has an empty audit history`,
      );
    const lastEvent: EscrowEvent = lastEntry.event;
    const expectedLastEvent: EscrowEvent =
      finalState === "REFUNDED" ? "ARBITRATE_REFUND" : "EXPIRE";
    if (lastEvent !== expectedLastEvent)
      throw new Error(
        `cannot build settlement report for ${escrowId}: state is ${finalState} but the last audit event is ${lastEvent}`,
      );
    // The mirror of the RELEASED branch's settlementRef handling: the
    // report keeps the pointer to the real-world refund — the terminal
    // ARBITRATE_REFUND entry's `refundRef`, when it carries one. An
    // ARBITRATE_REFUND entry is the only entry that may carry a ref
    // (the history parser enforces that), so a ref on the terminal
    // entry of an EXPIRED report is malformed history and fails
    // closed here instead of being silently dropped — a live escrow
    // can never produce that shape. No ref on the entry, no key on
    // the report: a ref-less refund keeps the previous shape exactly.
    // (`lastEntry` is the guarded terminal entry from the top of this
    // branch — the history is non-empty here, so it is defined.)
    if (lastEntry.refundRef !== undefined) {
      assertRefundRef(lastEntry.refundRef, escrowId);
      if (lastEvent !== "ARBITRATE_REFUND") {
        throw new Error(
          `cannot build settlement report for ${escrowId}: refundRef is only allowed on ARBITRATE_REFUND entries, got it on ${lastEvent}`,
        );
      }
    }
    // The settlement side's ref can never appear on a refunded or
    // expired report's terminal entry either (the parser only allows
    // it on RELEASE): fail closed instead of silently dropping it,
    // the same rule as the refundRef check above.
    if (lastEntry.settlementRef !== undefined) {
      assertSettlementRef(lastEntry.settlementRef, escrowId);
      throw new Error(
        `cannot build settlement report for ${escrowId}: settlementRef is only allowed on RELEASE entries, got it on ${lastEvent}`,
      );
    }
    // Prior partial releases are part of this refund, not on top of it
    // (backlog #1400): money already paid out in tranches cannot be
    // refunded again, so only the still-locked remainder returns to the
    // sponsor — crediting the full deposit would hand the sponsor money
    // that already left the escrow. By default the released total is
    // shown on the creator's row as money already paid out: the trail
    // records only the released amounts, not the fee split of the prior
    // tranches, so the platform fee portion of those tranches is folded
    // into that figure and the sponsor's own figures stay exact
    // (outflow the deposit, inflow the remainder) — the report's
    // `parties` documentation says so explicitly. When the caller
    // supplies `priorTrancheSettlements` (backlog #1421), the released
    // total is instead split into the tranches' net total (creator row)
    // and pro-fee total (platform row), with referral credits on the
    // referrer row, so the creator row is the actual net paid out. An
    // over-released trail (hand-built history only — dispatch caps
    // every tranche at the locked balance) fails closed instead of
    // refunding a negative remainder. With no prior tranche the figures
    // below are the previous ones exactly.
    const releasedTotal = releasedAmountFromHistory(history, escrowId);
    // Partial-refund tranches (backlog #1944) net the same way:
    // money already returned to the sponsor is not still locked,
    // so every remainder below subtracts it and the sponsor row
    // carries it as inflow already received.
    const refundedTotal = refundedAmountFromHistory(history, escrowId);
    // Per-tranche actuals (backlog #1421): read the tranche list and,
    // when the caller supplied the prior splits, settle them at their
    // recorded rates — checked here, before the no-tranche early return
    // below, so a supplied split that does not line up with the trail
    // fails closed even when no tranche was ever released. The helper
    // throws on a count or amount mismatch; with no tranches and no
    // splits supplied it returns zeros and the figures below are the
    // previous ones exactly.
    const priorAmounts: number[] = [];
    for (const entry of history) {
      if (entry.event !== "PARTIAL_RELEASE") continue;
      if (entry.amount === undefined) {
        // Unreachable after `releasedAmountFromHistory` above, which
        // throws on exactly this shape — kept so the scan never
        // silently drops an amountless tranche.
        throw new Error(
          `settlement requires a PARTIAL_RELEASE amount for ${escrowId}: a PARTIAL_RELEASE event was recorded without an amount`,
        );
      }
      priorAmounts.push(entry.amount);
    }
    const prior =
      inputs.priorTrancheSettlements !== undefined
        ? sumPriorTrancheSettlements(
            priorAmounts,
            inputs.priorTrancheSettlements,
            depositAmount,
            escrowId,
          )
        : undefined;
    if (round2(depositAmount - releasedTotal - refundedTotal) < 0) {
      throw new Error(
        refundedTotal === 0
          ? `cannot build settlement report for ${escrowId}: partial releases total ${releasedTotal} but the deposit is ${depositAmount} (the released total must not exceed the deposit)`
          : `cannot build settlement report for ${escrowId}: partial releases and refunds total ${round2(releasedTotal + refundedTotal)} but the deposit is ${depositAmount} (the released and refunded totals must not exceed the deposit)`,
      );
    }
    if (releasedTotal === 0) {
      const parties = [
        ledger("sponsor", depositAmount, depositAmount),
        ledger("creator", 0, 0),
        ledger("platform", 0, 0),
        ledger("referrer", 0, 0),
      ];
      return {
        ...base,
        outcome: finalState === "REFUNDED" ? "refunded" : "expired",
        ...(lastEvent === "ARBITRATE_REFUND" && lastEntry.refundRef !== undefined
          ? { refundRef: lastEntry.refundRef }
          : {}),
        parties,
        totalInflow: depositAmount,
        totalOutflow: depositAmount,
        balanced: true,
      };
    }
    const remaining = round2(depositAmount - releasedTotal - refundedTotal);
    if (!Number.isFinite(remaining) || remaining < 0) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: partial releases total ${releasedTotal} but the deposit is ${depositAmount} (the released total must not exceed the deposit)`,
      );
    }
    // Per-tranche actuals (backlog #1421): with the prior splits
    // supplied, the creator row is the tranches' net total and the
    // platform row their pro-fee total, instead of the released total
    // with the fee folded in. Without them the folded figures below
    // are the previous ones exactly (see the comment above).
    const parties = [
      // Sponsor inflow: terminal remainder plus partial-refund
      // tranches already returned.
      ledger("sponsor", round2(remaining + refundedTotal), depositAmount),
      ledger("creator", prior ? prior.totalNet : releasedTotal, 0),
      ledger("platform", prior ? prior.totalProFee : 0, 0),
      ledger("referrer", prior ? prior.totalReferralCredits : 0, 0),
    ];
    const totalInflow = round2(parties.reduce((s, p) => s + p.inflow, 0));
    const totalOutflow = round2(parties.reduce((s, p) => s + p.outflow, 0));
    return {
      ...base,
      outcome: finalState === "REFUNDED" ? "refunded" : "expired",
      ...(lastEvent === "ARBITRATE_REFUND" && lastEntry.refundRef !== undefined
        ? { refundRef: lastEntry.refundRef }
        : {}),
      parties,
      totalInflow,
      totalOutflow,
      // remaining + releasedTotal === depositAmount by the remainder's
      // own arithmetic, so both totals equal the deposit.
      balanced: totalInflow === depositAmount && totalOutflow === depositAmount,
    };
  }

  if (finalState === "FUNDED" && inputs.partialRelease !== undefined) {
    if (history.length === 0)
      throw new Error(
        `cannot build settlement report for ${escrowId}: funded escrow has an empty audit history`,
      );
    // A release event in the trail means the escrow already settled —
    // the caller-supplied finalState and the audit history disagree, and
    // a slice on top of a released escrow would double-count money.
    if (
      history.some(
        (entry) => entry.event === "RELEASE" || entry.event === "ARBITRATE_RELEASE",
      )
    )
      throw new Error(
        `cannot build settlement report for ${escrowId}: state is FUNDED but the audit history contains a release event`,
      );
    // The reported slice is incremental, not the whole release to date
    // (backlog #1416): the trail may already hold PARTIAL_RELEASE
    // tranches from earlier slices, and those count against the deposit
    // too. `settlePartialRelease` only guards one slice at a time
    // (released ≤ gross), so a second slice that on its own fits the
    // deposit could still push the cumulative total past it — and the
    // old code then reported the slice's own remainder as if the prior
    // tranches had never happened, stamping an over-release as
    // balanced. Read the prior total first (this also throws on an
    // amountless PARTIAL_RELEASE entry, the same fail-closed shape the
    // terminal branches rely on) and fail closed on a cumulative
    // over-release with the terminal branches' wording.
    const priorReleased = releasedAmountFromHistory(history, escrowId);
    const priorRefunded = refundedAmountFromHistory(history, escrowId);
    const cumulativeReleased = round2(
      priorReleased + priorRefunded + inputs.partialRelease.released,
    );
    if (
      !Number.isFinite(cumulativeReleased) ||
      cumulativeReleased > depositAmount
    ) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: partial releases total ${cumulativeReleased} but the deposit is ${depositAmount} (the released total must not exceed the deposit)`,
      );
    }
    // Gross is always the locked deposit, never the caller's word for
    // it; settlePartialRelease re-validates the slice (released ≤ gross,
    // fee bounds, no negative net, no overflow).
    const sliceSettlement = settlePartialRelease({
      gross: depositAmount,
      released: inputs.partialRelease.released,
      proFeeBps: inputs.partialRelease.proFeeBps,
      referralCredits: inputs.partialRelease.referralCredits,
    });
    // The still-locked remainder is the deposit minus every released
    // tranche — prior ones plus this slice — not the slice's own
    // remainder. A negative remainder is excluded by the cumulative
    // check above, so only a non-finite one can still fail here. All
    // three places that carry the remainder (the slice's `remaining`,
    // the report's top-level `remaining`, the sponsor's inflow) take
    // this one figure, so they cannot drift apart.
    const remaining = round2(
      depositAmount -
        priorReleased -
        priorRefunded -
        inputs.partialRelease.released,
    );
    if (!Number.isFinite(remaining)) {
      throw new Error(
        `cannot build settlement report for ${escrowId}: settlement computation overflowed: inputs too large`,
      );
    }
    const partialSettlement: PartialSettlement = {
      ...sliceSettlement,
      remaining,
    };
    // Ledger over the full deposit, so the report still balances when
    // there is no prior tranche: the sponsor's outflow is the whole
    // locked deposit (what left the sponsor), the sponsor's inflow is
    // the amount still held on their behalf, and the released slice
    // flows out to creator / platform / referrer exactly as a full
    // release would split it. With released === deposit the remaining
    // is 0 and this is byte-for-byte the released outcome's ledger
    // (minus releasePath/settlement). With a prior tranche the ledger
    // covers only this slice plus the still-locked remainder — the
    // prior tranches' money was already reported on their own reports
    // — so totalInflow is the deposit minus the prior total and
    // `balanced` is false, honestly: this slice report alone does not
    // reconcile the full deposit.
    const parties = [
      ledger("sponsor", remaining, depositAmount),
      ledger("creator", partialSettlement.net, 0),
      ledger("platform", partialSettlement.proFee, 0),
      ledger("referrer", partialSettlement.referralCredits, 0),
    ];
    const totalInflow = round2(parties.reduce((s, p) => s + p.inflow, 0));
    const totalOutflow = round2(parties.reduce((s, p) => s + p.outflow, 0));
    return {
      ...base,
      outcome: "partially-released",
      partialSettlement,
      remaining,
      parties,
      totalInflow,
      totalOutflow,
      // remaining + released === depositAmount only with no prior
      // tranche (by settlePartialRelease's own arithmetic); with prior
      // tranches totalInflow is the deposit minus that prior total.
      balanced: totalInflow === depositAmount && totalOutflow === depositAmount,
    };
  }

  throw new Error(
    `cannot build settlement report for ${escrowId}: escrow is in ${finalState}, no settlement has happened yet`,
  );
}

/**
 * Per-escrow outcome of {@link buildSettlementReports}: exactly one of
 * `report` / `error` is set.
 */
export type SettlementReportResult =
  | { escrowId: string; report: SettlementReport; error?: undefined }
  | { escrowId: string; report?: undefined; error: string };

/**
 * Shared batch-array guard (backlog #1358): the batch entry points in
 * this file throw a named error (`invalid <fn>: <param> must be an
 * array`) for a non-array batch instead of surfacing a bare `TypeError`
 * from the iteration — the same wording `reconcileSettlements` uses
 * for its own batch inputs (#1343). `depositAmountFromHistory` and
 * `releasedAmountFromHistory` share it for their `history` argument
 * (#1359). Kept as a helper (rather than an inline `Array.isArray`
 * check) because an inline check narrows the caller's parameter to
 * `any[]`, which then breaks the typed indexing below
 * (`outcomes[report.outcome]`); inside the helper the narrowing
 * stays local and the caller's type is untouched.
 */
function assertBatchArray(
  fnName: string,
  paramName: string,
  value: unknown,
): void {
  if (!Array.isArray(value)) {
    throw new Error(
      `invalid ${fnName}: ${paramName} must be an array, got ${value === null ? "null" : typeof value}`,
    );
  }
}

/**
 * Batch settlement reporting: build one report per escrow from a list of
 * {@link SettlementReportInputs} — the exact same input shape (and
 * semantics) as the single-escrow {@link buildSettlementReport}, one entry
 * per escrow, in batch order.
 *
 * This exists because a hand-written loop over `buildSettlementReport`
 * has the same trap `expireOverdueEscrows` fixed for the watchdog path:
 * the single-escrow function throws on the first non-terminal escrow or
 * corrupted history, aborting the whole batch and leaving the caller to
 * re-implement per-item isolation. Here each entry is attempted
 * independently: a failure is recorded as `{ escrowId, error }` (the
 * caught error's message) and never blocks later entries.
 *
 * Pure: building a report never mutates any escrow state or history, and
 * this batch wrapper adds no mutation of its own — the input list and its
 * entries are only read. The result has one entry per input, in input
 * order, each carrying the input's `escrowId`. Fail-fast: a batch that is
 * not an array throws `invalid buildSettlementReports: inputsList must
 * be an array` before any entry is attempted (backlog #1358). An empty or overlong
 * `escrowId` is a per-entry failure like any other (the single-escrow
 * builder throws it, the wrapper records it) — it never aborts the
 * batch; only a repeated `escrowId` does, per the exception below. A per-escrow `auditKey`
 * rides along in the same inputs shape (the wrapper delegates to
 * {@link buildSettlementReport} unchanged), so a batch mixing keyed and
 * unkeyed escrows reports each under its own key.
 *
 * One exception to per-item isolation: a repeated `escrowId` aborts the
 * whole batch. Two entries for the same escrow would produce two
 * identical reports and `summarizeSettlementReports` would double-count
 * the same settlement in the day-end totals, so the batch fails closed
 * before building anything — it throws an error naming the duplicate
 * id(s) and produces no reports at all. This is a caller bug (a mistyped
 * batch list), not a per-escrow failure, so it is a throw, not a
 * per-entry error. The single-escrow {@link buildSettlementReport} is
 * unaffected: calling it twice for the same escrow is legitimate.
 */
export function buildSettlementReports(
  inputsList: readonly SettlementReportInputs[],
): SettlementReportResult[] {
  // Fail-fast (backlog #1358): a non-array batch throws a named error
  // (`invalid buildSettlementReports: inputsList must be an array`)
  // instead of surfacing a bare `TypeError` from the iteration below
  // (`inputsList is not iterable` / `.map is not a function`) — the
  // same wording `reconcileSettlements` uses for its own batch inputs.
  assertBatchArray("buildSettlementReports", "inputsList", inputsList);
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const inputs of inputsList) {
    if (seen.has(inputs.escrowId)) {
      if (!duplicates.includes(inputs.escrowId)) {
        duplicates.push(inputs.escrowId);
      }
    } else {
      seen.add(inputs.escrowId);
    }
  }
  if (duplicates.length > 0) {
    const quoted = duplicates.map((id) => `"${id}"`).join(", ");
    throw new Error(
      `buildSettlementReports: duplicate escrowId ${quoted} in batch: escrowIds must be unique within a batch (a repeated escrow would produce two identical reports and double-count in summaries)`,
    );
  }
  return inputsList.map((inputs) => {
    try {
      return { escrowId: inputs.escrowId, report: buildSettlementReport(inputs) };
    } catch (err) {
      return {
        escrowId: inputs.escrowId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

/**
 * Per-currency slice of a {@link SettlementReportsSummary}: how many
 * reports carried this currency code, and the money figures summed over
 * just those reports (already cent-rounded inside each report, and
 * `round2`-rounded again at the aggregate, the same rule the top-level
 * totals use). A slice is single-currency money by construction, unlike
 * the top-level totals, which sum raw figures across currencies.
 */
export interface SettlementCurrencySummary {
  /** Reports in this currency bucket. */
  reports: number;
  /** Sum of `deposit.deposit` over this bucket's reports only. */
  totalDeposit: number;
  /** Sum of per-report totalInflow over this bucket's reports only. */
  totalInflow: number;
  /** Sum of per-report totalOutflow over this bucket's reports only. */
  totalOutflow: number;
  /**
   * Sum of per-report `remaining` over this bucket's reports only
   * (reports without a `remaining` field — a full release, refund, or
   * expiry — contribute 0). This is the money still locked in this
   * currency's partially-released escrows; read it, not
   * `totalDeposit - totalOutflow`, for the still-locked remainder.
   */
  totalRemaining: number;
}

/**
 * Bucket key for reports built without a currency code. The code is a
 * label only, and a missing label is not a currency: currency-less
 * reports are grouped under this key instead of being folded into any
 * real currency's bucket.
 */
export const UNSPECIFIED_SETTLEMENT_CURRENCY = "UNSPECIFIED";

export interface SettlementReportsSummary {
  /** Total batch entries inspected (reports + errors). */
  total: number;
  /** Entries that produced a report. */
  reports: number;
  /** Entries that failed with an error; counted, never summed. */
  errors: number;
  /** Successful reports per outcome. */
  outcomes: Record<SettlementOutcome, number>;
  /** Sum of `deposit.deposit` over successful reports only. */
  totalDeposit: number;
  /** Sum of per-report totalInflow over successful reports only. */
  totalInflow: number;
  /** Sum of per-report totalOutflow over successful reports only. */
  totalOutflow: number;
  /**
   * Sum of per-report `remaining` over successful reports only
   * (reports without a `remaining` field — a full release, refund, or
   * expiry — contribute 0). This is the money still locked in the
   * batch's partially-released escrows. Read this, not
   * `totalDeposit - totalOutflow`, for the still-locked remainder: a
   * partial report's ledger runs over the full deposit, so its
   * inflow and outflow both equal the deposit and the hand-computed
   * difference is 0 even while money is still locked.
   */
  totalRemaining: number;
  /** Per-party inflow/outflow/net summed over successful reports, in canonical role order. */
  parties: PartyLedger[];
  /**
   * Per-currency breakdown of the money figures, keyed by the report's
   * ISO 4217 code; reports built without a currency land in the
   * `UNSPECIFIED_SETTLEMENT_CURRENCY` bucket. Each bucket sums only
   * its own currency's reports, so a mixed-currency batch never leaks
   * one currency's figures into another's. The top-level totals above
   * are kept as-is for backward compatibility and still sum raw
   * figures across currencies — read `byCurrency`, not the top-level
   * totals, when the batch may mix currencies. An empty (or
   * all-error) batch yields an empty object.
   */
  byCurrency: Record<string, SettlementCurrencySummary>;
  /** True when every successful report is balanced (vacuously true for an empty/all-error batch). */
  balanced: boolean;
}

/**
 * Aggregate a batch of {@link SettlementReportResult} (the return value of
 * {@link buildSettlementReports}) into one reconciliation summary: outcome
 * counts, error count, total locked deposit, total inflow/outflow, the
 * still-locked remainder (`totalRemaining`, the sum of each successful
 * report's `remaining`), and per-party net totals.
 *
 * Error entries are counted in `errors` and contribute nothing to any
 * money figure — a failed escrow must never silently enter the totals as
 * zero-value business. Money is summed from the figures already rounded
 * to cents inside each report, and every aggregate is rounded with the
 * same `round2` rule, so the summary cannot drift from the reports it
 * summarizes by re-deriving amounts from raw inputs. An empty input
 * returns an all-zero summary (with `balanced: true`, vacuously).
 *
 * The money figures are also broken down per currency in
 * `byCurrency`, keyed by each report's ISO 4217 code (currency-less
 * reports under {@link UNSPECIFIED_SETTLEMENT_CURRENCY}). The
 * top-level totals are kept for backward compatibility and still sum
 * raw figures across currencies — they must not be read as
 * single-currency money when the batch mixes currencies; read the
 * per-currency bucket instead.
 *
 * Pure: the results array and the reports inside it are only read.
 *
 * Fail-fast: a batch that is not an array throws `invalid
 * summarizeSettlementReports: results must be an array` before any
 * figure is summed (backlog #1358) — a string batch previously
 * returned an all-zero summary instead of failing.
 *
 * A duplicated report is rejected before any figure is summed: if two
 * results carry reports for the same `escrowId`, the call throws
 * `invalid summarizeSettlementReports: duplicate report escrowId: "<id>"`
 * and returns no summary — the same settlement counted twice would
 * silently double the day-end totals, so the caller bug fails closed
 * the way {@link reconcileSettlements} and {@link buildSettlementReports}
 * already do. Error entries carry no report and never participate in
 * the duplicate check: two failures for the same escrow id are just
 * two counted errors.
 *
 * A null or non-object entry in the batch throws
 * `invalid summarizeSettlementReports: results[N] must be an object, got …`
 * naming the first offending index (backlog #1369) — the same `isRecord`
 * rule `verifyHistoryChain` applies to history entries (#1368). A null
 * entry previously surfaced a bare `TypeError` from the `.report` read,
 * while a string/number/array entry was silently counted as a failed
 * escrow, corrupting the summary's error count. A plain-object entry
 * without a `report` keeps the previous behavior: it is counted as an
 * error entry, never summed.
 *
 * If any running total would leave the finite range — a hand-built or
 * upstream report carrying astronomical figures, or a batch whose
 * figures sum past `Number.MAX_VALUE` — the function throws
 * `settlement reports summary computation overflowed: inputs too large`
 * instead of returning `Infinity` totals that would only surface as
 * render errors downstream. Every report in the batch is shape-checked
 * first (backlog #1278) with the same `assertReportShape` the JSON/CSV
 * renderers apply — an unknown `outcome`, an unknown party role, a
 * non-array `parties`, or a missing/non-finite `deposit` / total /
 * `remaining` throws `invalid settlement reports summary: …` and
 * returns no summary at all, before any figure is summed: without that
 * check an unknown outcome silently became a `NaN` outcome count
 * (serialized as `null`) while its `totalInflow` was still added, so
 * the party nets no longer summed to zero. Error entries carry no
 * report and are never shape-checked; only successful reports are
 * validated. A hand-built report should go through
 * `parseSettlementReportJson` or `buildSettlementReport` first — both
 * apply the same check — rather than being assembled by hand.
 */
export function summarizeSettlementReports(
  results: readonly SettlementReportResult[],
): SettlementReportsSummary {
  // Fail-fast (backlog #1358): a non-array batch throws a named error
  // (`invalid summarizeSettlementReports: results must be an array`)
  // instead of surfacing a bare `TypeError` from the iteration below —
  // and a string batch no longer silently returns an all-zero summary.
  assertBatchArray("summarizeSettlementReports", "results", results);
  // Fail-closed overflow guard (backlog #1098): every money
  // accumulation below goes through `addChecked`, and every rounded
  // figure on its way out goes through `roundChecked`, so no
  // `Infinity`/`NaN` can reach the returned summary.
  const overflow = (): Error =>
    new Error(
      "settlement reports summary computation overflowed: inputs too large",
    );
  const addChecked = (running: number, amount: number): number => {
    const next = running + amount;
    if (!Number.isFinite(next)) throw overflow();
    return next;
  };
  // `round2` multiplies by 100 before rounding, so a finite running
  // total above ~1.8e306 would still come back `Infinity` from the
  // rounding itself — the accumulation guard above cannot see that.
  const roundChecked = (n: number): number => {
    const rounded = round2(n);
    if (!Number.isFinite(rounded)) throw overflow();
    return rounded;
  };
  const outcomes: Record<SettlementOutcome, number> = {
    released: 0,
    refunded: 0,
    expired: 0,
    split: 0,
    "partially-released": 0,
  };
  const partySums = new Map<PartyRole, { inflow: number; outflow: number }>(
    (["sponsor", "creator", "platform", "referrer"] as PartyRole[]).map(
      (role) => [role, { inflow: 0, outflow: 0 }],
    ),
  );
  let reports = 0;
  let errors = 0;
  let totalDeposit = 0;
  let totalInflow = 0;
  let totalOutflow = 0;
  let totalRemaining = 0;
  let balanced = true;
  const currencySums = new Map<
    string,
    { reports: number; totalDeposit: number; totalInflow: number; totalOutflow: number; totalRemaining: number }
  >();

  // Fail-closed duplicate guard (backlog #1268): a repeated escrow in
  // the batch would double-count one settlement in the totals, so the
  // whole call throws before any figure is summed — mirroring the
  // `reconcileSettlements` duplicate check and the batch builder's own
  // rule. Error entries carry no report and never participate: two
  // failures for the same id are just two counted errors.
  const seenReportIds = new Set<string>();
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    // Fail-fast entry guard (backlog #1369): a null or non-object entry
    // throws a named error naming its index instead of surfacing a bare
    // `TypeError` from the `.report` read below (null) — or, worse,
    // being silently counted as an error entry (a string/number/array
    // entry has no `.report`, so it read as a failed escrow and
    // corrupted the summary's error count). An array entry is not an
    // object here, the same `isRecord` rule `verifyHistoryChain` uses
    // for history entries (#1368). The check runs in the pre-pass, so a
    // malformed batch fails whole before any figure is summed.
    if (!isRecord(result)) {
      const shown =
        result === null ? "null" : Array.isArray(result) ? "array" : typeof result;
      throw new Error(
        `invalid summarizeSettlementReports: results[${i}] must be an object, got ${shown}`,
      );
    }
    if (!result.report) continue;
    // Fail-closed shape guard (backlog #1278): the same check the
    // JSON/CSV renderers apply, run here before any figure is summed,
    // so a hand-built report with an unknown outcome, an unknown party
    // role, a non-array `parties`, or a missing/non-finite money field
    // throws `invalid settlement reports summary: …` and returns no
    // summary — instead of silently producing a summary whose outcome
    // count is `NaN` (serialized as `null`) while its inflow was still
    // added. The duplicate check below runs in the same pre-pass, so a
    // malformed batch fails whole, never partially.
    assertReportShape(result.report, "invalid settlement reports summary");
    const id = result.report.escrowId;
    if (seenReportIds.has(id)) {
      throw new Error(
        `invalid summarizeSettlementReports: duplicate report escrowId: ${JSON.stringify(id)}`,
      );
    }
    seenReportIds.add(id);
  }

  for (const result of results) {
    if (!result.report) {
      errors += 1;
      continue;
    }
    const report = result.report;
    reports += 1;
    outcomes[report.outcome] += 1;
    totalDeposit = addChecked(totalDeposit, report.deposit.deposit);
    totalInflow = addChecked(totalInflow, report.totalInflow);
    totalOutflow = addChecked(totalOutflow, report.totalOutflow);
    // Only partially-released reports carry `remaining`; every other
    // outcome contributes 0, so a fully settled batch reads 0 here.
    totalRemaining = addChecked(totalRemaining, report.remaining ?? 0);
    if (!report.balanced) balanced = false;
    const bucketKey = report.currency ?? UNSPECIFIED_SETTLEMENT_CURRENCY;
    let bucket = currencySums.get(bucketKey);
    if (!bucket) {
      bucket = { reports: 0, totalDeposit: 0, totalInflow: 0, totalOutflow: 0, totalRemaining: 0 };
      currencySums.set(bucketKey, bucket);
    }
    bucket.reports += 1;
    bucket.totalDeposit = addChecked(bucket.totalDeposit, report.deposit.deposit);
    bucket.totalInflow = addChecked(bucket.totalInflow, report.totalInflow);
    bucket.totalOutflow = addChecked(bucket.totalOutflow, report.totalOutflow);
    bucket.totalRemaining = addChecked(bucket.totalRemaining, report.remaining ?? 0);
    for (const party of report.parties) {
      const sum = partySums.get(party.party);
      if (sum) {
        sum.inflow = addChecked(sum.inflow, party.inflow);
        sum.outflow = addChecked(sum.outflow, party.outflow);
      }
    }
  }

  const byCurrency: Record<string, SettlementCurrencySummary> = {};
  for (const [currency, bucket] of currencySums) {
    byCurrency[currency] = {
      reports: bucket.reports,
      totalDeposit: roundChecked(bucket.totalDeposit),
      totalInflow: roundChecked(bucket.totalInflow),
      totalOutflow: roundChecked(bucket.totalOutflow),
      totalRemaining: roundChecked(bucket.totalRemaining),
    };
  }

  return {
    total: results.length,
    reports,
    errors,
    outcomes,
    totalDeposit: roundChecked(totalDeposit),
    totalInflow: roundChecked(totalInflow),
    totalOutflow: roundChecked(totalOutflow),
    totalRemaining: roundChecked(totalRemaining),
    parties: (["sponsor", "creator", "platform", "referrer"] as PartyRole[]).map(
      (role) => {
        const sum = partySums.get(role)!;
        // The net is a subtraction, not an accumulation: two finite
        // opposite-signed extremes can still overflow it, so it gets
        // its own check rather than relying on the inflow/outflow
        // guards above.
        if (!Number.isFinite(sum.inflow - sum.outflow)) throw overflow();
        const row = ledger(role, sum.inflow, sum.outflow);
        if (
          !Number.isFinite(row.inflow) ||
          !Number.isFinite(row.outflow) ||
          !Number.isFinite(row.net)
        ) {
          throw overflow();
        }
        return row;
      },
    ),
    byCurrency,
    balanced,
  };
}

/**
 * One row of an external payment ledger, paired against a settlement
 * report by `escrowId`. The shape is deliberately minimal: the id that
 * pairs the row with a report, and the amount the ledger says was paid
 * out, in the same units and cent-rounded convention as the report's
 * `totalOutflow`. Extra fields on a caller-supplied row are ignored,
 * never compared.
 */
export interface LedgerSettlement {
  /** Escrow id, pairing with a report's `escrowId`. */
  escrowId: string;
  /** Amount the ledger records for this escrow, if recorded. */
  amount?: number;
  /**
   * Optional ISO 4217 alpha-3 currency code for the ledger row's
   * figures (e.g. "USD"). Shape-checked like the report's currency
   * (three uppercase letters, registry membership not verified, no
   * conversion). Omit it and the row pairs under the previous rules:
   * currency is only compared when both sides carry a code.
   */
  currency?: string;
}

/**
 * One amount disagreement found by {@link reconcileSettlements}: the
 * report and the ledger row agree on the escrow id but not on the
 * amount. Either side's amount is never `undefined` here: a ledger row
 * with no recorded amount is a reference-only match, not a
 * disagreement (see {@link reconcileSettlements}).
 */
export interface SettlementAmountMismatch {
  /** The report whose settled amount disagrees with the ledger. */
  report: SettlementReport;
  /** The ledger row carrying the same escrow id. */
  ledger: LedgerSettlement;
  /**
   * Settled amount from the report: `totalOutflow` for the terminal
   * outcomes, `partialSettlement.released` for a `partially-released`
   * report — the amount that actually left escrow, which is what the
   * ledger records.
   */
  reportAmount: number;
  /** Amount recorded on the ledger row. */
  ledgerAmount: number;
  /**
   * Why the report side carries this figure, present only when it is
   * not the plain `totalOutflow`: for a `partially-released` report,
   * `"partial release: compared against partialSettlement.released,
   * not totalOutflow"`. Absent for terminal outcomes, where the figure
   * is `totalOutflow` and needs no explanation.
   */
  reason?: string;
}

/**
 * One currency disagreement found by {@link reconcileSettlements}: the
 * report and the ledger row agree on the escrow id but carry different
 * ISO 4217 codes. Either side's code is never `undefined` here: a pair
 * is only currency-compared when both sides carry a code (see
 * {@link reconcileSettlements}).
 */
export interface SettlementCurrencyMismatch {
  /** The report whose currency disagrees with the ledger row. */
  report: SettlementReport;
  /** The ledger row carrying the same escrow id. */
  ledger: LedgerSettlement;
  /** Currency code from the report. */
  reportCurrency: string;
  /** Currency code from the ledger row. */
  ledgerCurrency: string;
}

/**
 * The five-way result of {@link reconcileSettlements}. Every group
 * keeps input order; report groups hold the same report objects, and
 * `ledgerOnly` holds the same ledger objects, so callers can act on
 * them directly.
 */
export interface ReconcileSettlementsResult {
  /** Reports whose id and (where recorded) amount agree with a ledger row. */
  matched: SettlementReport[];
  /** Reports with an id no ledger row carries. */
  reportOnly: SettlementReport[];
  /** Ledger rows whose id no report carries. */
  ledgerOnly: LedgerSettlement[];
  /** Reports paired by id but disagreeing on amount. */
  amountMismatch: SettlementAmountMismatch[];
  /**
   * Reports paired by id but carrying a different currency code than
   * the ledger row. Single verdict: a pair in this group is in no
   * other group, even when its amounts also disagree — the currency
   * mismatch is the more fundamental break, and reporting both would
   * double-count one bad pairing.
   */
  currencyMismatch: SettlementCurrencyMismatch[];
}

/**
 * Reconciliation helper: pair a batch of settlement reports against an
 * external payment ledger, by `escrowId`.
 *
 * This is the half of reconciliation the report-side summaries cannot
 * do: {@link summarizeSettlementReports} aggregates what the reports
 * claim, but it cannot see whether the money actually left the
 * external account. Pairing against the ledger closes that gap in both
 * directions — a settlement the ledger never paid, and a ledger
 * payment no report accounts for:
 *
 *   const { matched, reportOnly, ledgerOnly, amountMismatch, currencyMismatch } =
 *     reconcileSettlements(reports, ledgerRows);
 *
 * Pairing rules:
 * - A report pairs with the ledger row carrying the same `escrowId`;
 *   the report's amount is its `totalOutflow`, the figure that left
 *   escrow on the terminal outcomes (released, refunded, expired, and
 *   split alike). For a `partially-released` report `totalOutflow` is the full
 *   locked deposit (the sponsor's outflow, with the still-locked remainder
 *   carried as the sponsor's inflow) — the amount that actually left
 *   escrow is `partialSettlement.released`, so a partial report is
 *   compared against the released slice, not the deposit: a ledger row
 *   carrying 4,252 for a 10,630-deposit partial release matches, and a
 *   mismatch reports `reportAmount` as the released slice with a
 *   `reason` naming the partial-release basis. A `partially-released`
 *   report built without `partialSettlement` (hand-built — never
 *   produced by `buildSettlementReport`) falls back to `totalOutflow`.
 * - Amounts are compared at cent precision (`round2` on both sides),
 *   the library's money model: a ledger figure that differs only by
 *   float noise is not a disagreement, a one-cent difference is.
 * - An amount disagreement is reported only when the ledger row
 *   recorded an amount. A row with no amount pairs on the reference
 *   alone and lands in `matched` — the missing amount is still
 *   visible to the caller, because `matched` holds the report itself,
 *   not a claim that amounts were verified.
 * - Currency is compared only when both sides carry a code: a report
 *   and a ledger row that both carry a currency, and disagree on it,
 *   land in `currencyMismatch` — and in no other group, even when
 *   their amounts also disagree (single verdict per pairing; a
 *   currency-mismatched pair must never be read as matched money).
 *   When either side omits the code, the previous four-group rules
 *   apply unchanged. No conversion is ever performed and no
 *   exchange rate is applied: a code is a label, and a label
 *   disagreement is itself the finding.
 * - A ledger row is `ledgerOnly` only when no report carries its id;
 *   pairing a row never consumes it for other reports.
 *
 * Fail-fast, before any pairing: a `reports` or `ledger` argument that
 * is not an array throws (`invalid reconcileSettlements: reports/ledger
 * must be an array`) instead of surfacing a bare `TypeError` from the
 * iteration; a report that is not an object, or carries an empty or
 * non-string `escrowId` or a non-finite `totalOutflow`, throws; a ledger
 * row that is not an object, carries an empty or non-string `escrowId`,
 * or carries a non-finite or negative `amount` throws; an `escrowId`
 * longer than {@link MAX_ESCROW_ID_LENGTH} characters on either side
 * throws — the library can never mint an escrow id that long (the
 * constructor caps it at 256), so an overlong id at the reconcile entry
 * is a malformed input, not a pairing to attempt, and the throw happens
 * before either lookup map is consulted, so no partial pairing survives
 * it; an illegal currency code on either side (anything but three
 * uppercase letters) throws `invalid settlement currency: …` via the
 * same shape check the report builder uses; an id appearing twice in the
 * reports throws `duplicate report escrowId` — a duplicated report would
 * otherwise be counted once per copy in `matched` (the same settlement
 * tallied twice); and an id appearing twice in the ledger throws
 * `duplicate ledger escrowId` — a duplicated ledger row would otherwise
 * make "matched" ambiguous (which row did the report pair with?).
 *
 * Pure: reads the reports and the ledger rows, never mutates or
 * dispatches anything. An empty report batch and an empty ledger
 * return five empty groups.
 */
export function reconcileSettlements(
  reports: readonly SettlementReport[],
  ledger: readonly LedgerSettlement[],
): ReconcileSettlementsResult {
  if (!Array.isArray(reports)) {
    throw new Error(
      `invalid reconcileSettlements: reports must be an array, got ${reports === null ? "null" : typeof reports}`,
    );
  }
  if (!Array.isArray(ledger)) {
    throw new Error(
      `invalid reconcileSettlements: ledger must be an array, got ${ledger === null ? "null" : typeof ledger}`,
    );
  }
  const reportById = new Map<string, SettlementReport>();
  for (const report of reports) {
    if (report === null || typeof report !== "object" || Array.isArray(report)) {
      throw new Error(
        `invalid reconcileSettlements: report must be an object, got ${JSON.stringify(report)}`,
      );
    }
    if (typeof report.escrowId !== "string" || report.escrowId.length === 0) {
      throw new Error(
        `invalid reconcileSettlements: report escrowId must be a non-empty string, got ${JSON.stringify(report.escrowId)}`,
      );
    }
    if (report.escrowId.length > MAX_ESCROW_ID_LENGTH) {
      throw new Error(
        `invalid reconcileSettlements: report escrowId must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${report.escrowId.length}`,
      );
    }
    if (typeof report.totalOutflow !== "number" || !Number.isFinite(report.totalOutflow)) {
      throw new Error(
        `invalid reconcileSettlements: report totalOutflow must be a finite number, got ${String(report.totalOutflow)}`,
      );
    }
    assertSettlementCurrency(report.currency, report.escrowId);
    if (reportById.has(report.escrowId)) {
      throw new Error(
        `invalid reconcileSettlements: duplicate report escrowId: ${JSON.stringify(report.escrowId)}`,
      );
    }
    reportById.set(report.escrowId, report);
  }
  const ledgerById = new Map<string, LedgerSettlement>();
  for (const row of ledger) {
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      throw new Error(
        `invalid reconcileSettlements: ledger entry must be an object, got ${JSON.stringify(row)}`,
      );
    }
    if (typeof row.escrowId !== "string" || row.escrowId.length === 0) {
      throw new Error(
        `invalid reconcileSettlements: ledger escrowId must be a non-empty string, got ${JSON.stringify(row.escrowId)}`,
      );
    }
    if (row.escrowId.length > MAX_ESCROW_ID_LENGTH) {
      throw new Error(
        `invalid reconcileSettlements: ledger escrowId must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${row.escrowId.length}`,
      );
    }
    if (
      row.amount !== undefined &&
      (typeof row.amount !== "number" || !Number.isFinite(row.amount) || row.amount < 0)
    ) {
      throw new Error(
        `invalid reconcileSettlements: ledger amount must be a non-negative finite number, got ${String(row.amount)}`,
      );
    }
    assertSettlementCurrency(row.currency, row.escrowId);
    if (ledgerById.has(row.escrowId)) {
      throw new Error(
        `invalid reconcileSettlements: duplicate ledger escrowId: ${JSON.stringify(row.escrowId)}`,
      );
    }
    ledgerById.set(row.escrowId, row);
  }

  const result: ReconcileSettlementsResult = {
    matched: [],
    reportOnly: [],
    ledgerOnly: [],
    amountMismatch: [],
    currencyMismatch: [],
  };
  const seenIds = new Set<string>();
  for (const report of reports) {
    seenIds.add(report.escrowId);
    const row = ledgerById.get(report.escrowId);
    if (row === undefined) {
      result.reportOnly.push(report);
      continue;
    }
    // Currency first, single verdict: a code disagreement is reported
    // here and nowhere else, even when the amounts also disagree.
    if (
      report.currency !== undefined &&
      row.currency !== undefined &&
      report.currency !== row.currency
    ) {
      result.currencyMismatch.push({
        report,
        ledger: row,
        reportCurrency: report.currency,
        ledgerCurrency: row.currency,
      });
      continue;
    }
    // The amount that left escrow: `totalOutflow` for the terminal
    // outcomes, the released slice for a partial report — a ledger that
    // records the slice actually paid must not be flagged for
    // disagreeing with the full locked deposit.
    const releasedSlice =
      report.outcome === "partially-released"
        ? report.partialSettlement?.released
        : undefined;
    const reportAmount = releasedSlice ?? report.totalOutflow;
    if (row.amount !== undefined && round2(row.amount) !== round2(reportAmount)) {
      result.amountMismatch.push({
        report,
        ledger: row,
        reportAmount,
        ledgerAmount: row.amount,
        ...(releasedSlice !== undefined
          ? {
              reason:
                "partial release: compared against partialSettlement.released, not totalOutflow",
            }
          : {}),
      });
      continue;
    }
    result.matched.push(report);
  }
  for (const row of ledger) {
    if (!seenIds.has(row.escrowId)) result.ledgerOnly.push(row);
  }
  return result;
}

/**
 * One party row whose ledger moved between two reports of the same escrow.
 * `from` / `to` are detached copies: mutating them never touches the
 * compared reports.
 */
export interface SettlementReportPartyDiff {
  role: PartyRole;
  from: PartyLedger;
  to: PartyLedger;
}

/**
 * How the party ledgers moved between two reports: roles that appear in
 * only one report (`added` / `removed`, in that report's party order),
 * and roles present in both whose inflow, outflow, net, or label moved
 * (`changed`, in `a`'s party order). Amounts compare at integer-cent
 * precision, like every other money comparison in this diff. A role
 * listed twice compares by its first row — the build path never emits a
 * duplicate role, and this is a comparison, not a validation (see
 * {@link diffSettlementReports}).
 */
export interface SettlementReportPartiesDiff {
  added: PartyRole[];
  removed: PartyRole[];
  changed: SettlementReportPartyDiff[];
}

/**
 * Field-level difference between two settlement reports of the same
 * escrow. Only fields that moved are present: two identical reports
 * diff to `{}`. Every money comparison is at integer-cent precision
 * precision (see `toCents`) — figures that differ only below a cent, the
 * raw-float noise the rest of the library already rounds away, are the
 * same amount. `balanced` flipping is its own entry, so a report that
 * stopped balancing is visible even when no single amount looks wrong.
 */
export interface SettlementReportDiff {
  currencyChanged?: { from: string | undefined; to: string | undefined };
  settlementRefChanged?: { from: string | undefined; to: string | undefined };
  refundRefChanged?: { from: string | undefined; to: string | undefined };
  outcomeChanged?: { from: SettlementOutcome; to: SettlementOutcome };
  releasePathChanged?: { from: string | undefined; to: string | undefined };
  depositChanged?: { from: FeeBreakdown; to: FeeBreakdown };
  settlementChanged?: {
    from: Settlement | undefined;
    to: Settlement | undefined;
  };
  splitSettlementChanged?: {
    from: ArbitrationSplitSettlement | undefined;
    to: ArbitrationSplitSettlement | undefined;
  };
  partialSettlementChanged?: {
    from: PartialSettlement | undefined;
    to: PartialSettlement | undefined;
  };
  remainingChanged?: { from: number | undefined; to: number | undefined };
  partiesChanged?: SettlementReportPartiesDiff;
  totalInflowChanged?: { from: number; to: number };
  totalOutflowChanged?: { from: number; to: number };
  balancedChanged?: { from: boolean; to: boolean };
  eventCountChanged?: { from: number; to: number };
  firstEventAtChanged?: { from: string | undefined; to: string | undefined };
  lastEventAtChanged?: { from: string | undefined; to: string | undefined };
  terminalSeqChanged?: { from: number | undefined; to: number | undefined };
  terminalHashChanged?: { from: string | undefined; to: string | undefined };
}

/**
 * Money as whole cents: the library's money model rounds every amount to
 * cents, so two figures that differ only below a cent (raw float
 * addition noise — 0.1 + 0.2 sums to 0.30000000000000004 while the
 * calculator produces exactly 0.3) are the same amount. This is the
 * same rule the build path uses when it checks the deposit against the
 * FUND total, and the same rule `reconcileSettlements` uses for
 * `totalOutflow`.
 */
function toCents(n: number): number {
  return Math.round(n * 100);
}

function sameMoney(a: number, b: number): boolean {
  return toCents(a) === toCents(b);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Unknown-field fail-closed for `buildSettlementReport` (backlog #1403):
 * the fee and settlement inputs it takes used to ignore keys they did
 * not know — a typo'd `settlemant` or `proFeeBp` vanished silently, and
 * the report carried on with the default or the missing field failing
 * later with a misleading error. The top-level inputs, the `deposit`
 * breakdown (carried verbatim onto the report, the webhook payload, and
 * the CSV export, so a smuggled key would propagate to receivers), and
 * the nested `settlement` / `partialRelease` parameter objects all fail
 * closed now: any key outside the allowlist throws
 * `cannot build settlement report…: unknown field "<name>"` before any
 * money math runs. The batch wrapper routes each entry through this
 * same function, so a bad entry fails per escrow instead of aborting
 * the batch.
 */
const SETTLEMENT_REPORT_FIELDS = new Set([
  "escrowId",
  "history",
  "finalState",
  "deposit",
  "currency",
  "settlement",
  "partialRelease",
  "priorTrancheSettlements",
  "auditKey",
]);

const SETTLEMENT_REPORT_DEPOSIT_FIELDS = new Set([
  "creatorPool",
  "baseFee",
  "complexityMultiplier",
  "loyaltyDiscount",
  "oracleFee",
  "adjustedBaseFee",
  "deposit",
]);

const SETTLEMENT_PARAMS_FIELDS = new Set(["proFeeBps", "referralCredits"]);

const PARTIAL_RELEASE_PARAMS_FIELDS = new Set([
  "released",
  "proFeeBps",
  "referralCredits",
]);

const PRIOR_TRANCHE_SETTLEMENT_FIELDS = new Set([
  "released",
  "proFeeBps",
  "referralCredits",
]);

function assertKnownReportFields(
  prefix: string,
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${prefix}: unknown field "${key}"`);
    }
  }
}

function sameFeeBreakdown(a: FeeBreakdown, b: FeeBreakdown): boolean {
  return (
    sameMoney(a.creatorPool, b.creatorPool) &&
    sameMoney(a.baseFee, b.baseFee) &&
    // The multiplier is a plain ratio, not money: exact compare.
    a.complexityMultiplier === b.complexityMultiplier &&
    sameMoney(a.loyaltyDiscount, b.loyaltyDiscount) &&
    sameMoney(a.oracleFee, b.oracleFee) &&
    sameMoney(a.adjustedBaseFee, b.adjustedBaseFee) &&
    sameMoney(a.deposit, b.deposit)
  );
}

function sameSettlement(a: Settlement, b: Settlement): boolean {
  return (
    sameMoney(a.gross, b.gross) &&
    sameMoney(a.proFee, b.proFee) &&
    sameMoney(a.referralCredits, b.referralCredits) &&
    sameMoney(a.net, b.net)
  );
}

function sameSplitSettlement(
  a: ArbitrationSplitSettlement,
  b: ArbitrationSplitSettlement,
): boolean {
  return (
    sameMoney(a.gross, b.gross) &&
    sameMoney(a.creator, b.creator) &&
    sameMoney(a.sponsor, b.sponsor) &&
    sameMoney(a.proFee, b.proFee) &&
    sameMoney(a.referralCredits, b.referralCredits) &&
    sameMoney(a.creatorNet, b.creatorNet) &&
    sameMoney(a.totalOutflow, b.totalOutflow) &&
    a.balanced === b.balanced
  );
}

function samePartialSettlement(
  a: PartialSettlement,
  b: PartialSettlement,
): boolean {
  return (
    sameMoney(a.released, b.released) &&
    sameMoney(a.proFee, b.proFee) &&
    sameMoney(a.referralCredits, b.referralCredits) &&
    sameMoney(a.net, b.net) &&
    sameMoney(a.remaining, b.remaining)
  );
}

function samePartyLedger(a: PartyLedger, b: PartyLedger): boolean {
  return (
    a.label === b.label &&
    sameMoney(a.inflow, b.inflow) &&
    sameMoney(a.outflow, b.outflow) &&
    sameMoney(a.net, b.net)
  );
}

/**
 * Party rows indexed by role, first row wins on a duplicate role (the
 * build path never emits one). The map is read-only for the diff; the
 * rows it holds are the reports' own rows, so callers that need a
 * detached copy must spread them (see `diffSettlementReports`).
 */
function indexParties(
  parties: readonly PartyLedger[],
): Map<PartyRole, PartyLedger> {
  const byRole = new Map<PartyRole, PartyLedger>();
  for (const row of parties) {
    if (!byRole.has(row.party)) byRole.set(row.party, row);
  }
  return byRole;
}

/**
 * Compare two settlement reports of the same escrow and report what
 * changed between them — the reconciliation question ("what moved since
 * the report I stored last night?") without hand-written field compares
 * that disagree about float tolerance or party alignment.
 *
 * Dimensions compared, and only these: `currency` (an absent code and a
 * present one are different states), `settlementRef` (an absent ref and
 * a present one are different states — a re-settlement against a new
 * real-world payment is a change even when every figure agrees),
 * `refundRef` (the same rule on the refund side — a re-refund against
 * a new real-world refund is a change even when every figure agrees),
 * `outcome`, `releasePath`, the
 * `deposit` breakdown (every money field at integer-cent precision, the
 * complexity multiplier exactly), the `settlement` / `splitSettlement` /
 * `partialSettlement`
 * figures (same cent rule; present on one side only is a change),
 * `remaining`, the party ledgers (aligned by role — a role present on
 * one side only is reported as added/removed, never silently dropped),
 * `totalInflow` / `totalOutflow` (cent rule), the `balanced` flag (a
 * flip is its own entry), `eventCount`, and the audit window
 * `firstEventAt` / `lastEventAt`. Only `escrowId` itself is not
 * reported: it is the identity the two reports must share, and reports
 * of different escrows throw
 * `settlement report diff failed: cannot diff reports of different escrows …`
 * — the same fail-fast identity rule `diffEscrowSnapshots` uses
 * for snapshots, so diffing across escrows can never report nonsense
 * as if it were one escrow's evolution.
 *
 * Pure: reads both reports, never mutates them, and every object the
 * diff carries is a detached copy. This is a comparison, not a
 * validation — it does not re-check that either report's figures are
 * internally consistent, that its history chain holds, or that its
 * totals sum; run a report through `buildSettlementReport` (or its
 * history through `verifyHistoryChain`) when the input itself is
 * untrusted. Both inputs are shape-checked first (backlog #1293,
 * the single-report mirror of #1292): a non-report must fail here
 * rather than diffing as "no change" (`undefined === undefined`)
 * or as a phantom move, and a record-shaped but field-missing input
 * must not reach the field compares as a bare TypeError. Consistency
 * is deliberately not checked — the totals and the `balanced`
 * self-consistency stay the builders'/parsers' job.
 *
 *   const before = buildSettlementReport({ ... });
 *   const after = buildSettlementReport({ ..., settlement: { proFeeBps: 600 } });
 *   diffSettlementReports(before, after);
 *   // { settlementChanged: { from: { gross: 10630, proFee: 531.5, … },
 *   //                        to: { gross: 10630, proFee: 637.8, … } },
 *   //   partiesChanged: { added: [], removed: [],
 *   //                     changed: [{ role: "creator", … }, { role: "platform", … }] } }
 *   // (The totals do not move here: the deposit is unchanged, so
 *   // `totalInflow` / `totalOutflow` stay 10630 and `balanced` stays true.)
 */
export function diffSettlementReports(
  a: SettlementReport,
  b: SettlementReport,
): SettlementReportDiff {
  if (!isRecord(a) || !isRecord(b)) {
    throw new Error(
      "invalid settlement report diff: both reports must be objects",
    );
  }
  // Shape first: a non-report must fail here rather than diffing
  // as "no change" (`undefined === undefined`) or as a phantom move,
  // and a record-shaped but field-missing input must not reach the
  // field compares as a bare TypeError from `sameFeeBreakdown` /
  // `indexParties`. Consistency is deliberately not checked — the
  // totals and the `balanced` self-consistency stay the builders'/
  // parsers' job (backlog #1292 mirror, #1293).
  assertReportShape(a, "invalid settlement report diff");
  assertReportShape(b, "invalid settlement report diff");
  if (a.escrowId !== b.escrowId) {
    throw new Error(
      `settlement report diff failed: cannot diff reports of different escrows (${JSON.stringify(a.escrowId)} vs ${JSON.stringify(b.escrowId)})`,
    );
  }
  const diff: SettlementReportDiff = {};
  if (a.currency !== b.currency) {
    diff.currencyChanged = { from: a.currency, to: b.currency };
  }
  if (a.settlementRef !== b.settlementRef) {
    diff.settlementRefChanged = { from: a.settlementRef, to: b.settlementRef };
  }
  if (a.refundRef !== b.refundRef) {
    diff.refundRefChanged = { from: a.refundRef, to: b.refundRef };
  }
  if (a.outcome !== b.outcome) {
    diff.outcomeChanged = { from: a.outcome, to: b.outcome };
  }
  if (a.releasePath !== b.releasePath) {
    diff.releasePathChanged = { from: a.releasePath, to: b.releasePath };
  }
  if (!sameFeeBreakdown(a.deposit, b.deposit)) {
    diff.depositChanged = { from: { ...a.deposit }, to: { ...b.deposit } };
  }
  if (
    (a.settlement === undefined) !== (b.settlement === undefined) ||
    (a.settlement !== undefined &&
      b.settlement !== undefined &&
      !sameSettlement(a.settlement, b.settlement))
  ) {
    diff.settlementChanged = {
      from: a.settlement === undefined ? undefined : { ...a.settlement },
      to: b.settlement === undefined ? undefined : { ...b.settlement },
    };
  }
  if (
    (a.splitSettlement === undefined) !==
      (b.splitSettlement === undefined) ||
    (a.splitSettlement !== undefined &&
      b.splitSettlement !== undefined &&
      !sameSplitSettlement(a.splitSettlement, b.splitSettlement))
  ) {
    diff.splitSettlementChanged = {
      from:
        a.splitSettlement === undefined
          ? undefined
          : { ...a.splitSettlement },
      to:
        b.splitSettlement === undefined
          ? undefined
          : { ...b.splitSettlement },
    };
  }
  if (
    (a.partialSettlement === undefined) !==
      (b.partialSettlement === undefined) ||
    (a.partialSettlement !== undefined &&
      b.partialSettlement !== undefined &&
      !samePartialSettlement(a.partialSettlement, b.partialSettlement))
  ) {
    diff.partialSettlementChanged = {
      from:
        a.partialSettlement === undefined
          ? undefined
          : { ...a.partialSettlement },
      to:
        b.partialSettlement === undefined
          ? undefined
          : { ...b.partialSettlement },
    };
  }
  if (
    (a.remaining === undefined) !== (b.remaining === undefined) ||
    (a.remaining !== undefined &&
      b.remaining !== undefined &&
      !sameMoney(a.remaining, b.remaining))
  ) {
    diff.remainingChanged = { from: a.remaining, to: b.remaining };
  }
  const aParties = indexParties(a.parties);
  const bParties = indexParties(b.parties);
  const added: PartyRole[] = [];
  const removed: PartyRole[] = [];
  const changed: SettlementReportPartyDiff[] = [];
  for (const row of b.parties) {
    if (!aParties.has(row.party) && !added.includes(row.party)) {
      added.push(row.party);
    }
  }
  for (const row of a.parties) {
    if (!bParties.has(row.party) && !removed.includes(row.party)) {
      removed.push(row.party);
    }
  }
  for (const row of a.parties) {
    const other = bParties.get(row.party);
    if (
      other !== undefined &&
      !samePartyLedger(row, other) &&
      !changed.some((entry) => entry.role === row.party)
    ) {
      changed.push({ role: row.party, from: { ...row }, to: { ...other } });
    }
  }
  if (added.length > 0 || removed.length > 0 || changed.length > 0) {
    diff.partiesChanged = { added, removed, changed };
  }
  if (!sameMoney(a.totalInflow, b.totalInflow)) {
    diff.totalInflowChanged = { from: a.totalInflow, to: b.totalInflow };
  }
  if (!sameMoney(a.totalOutflow, b.totalOutflow)) {
    diff.totalOutflowChanged = { from: a.totalOutflow, to: b.totalOutflow };
  }
  if (a.balanced !== b.balanced) {
    diff.balancedChanged = { from: a.balanced, to: b.balanced };
  }
  if (a.eventCount !== b.eventCount) {
    diff.eventCountChanged = { from: a.eventCount, to: b.eventCount };
  }
  if (a.firstEventAt !== b.firstEventAt) {
    diff.firstEventAtChanged = { from: a.firstEventAt, to: b.firstEventAt };
  }
  if (a.lastEventAt !== b.lastEventAt) {
    diff.lastEventAtChanged = { from: a.lastEventAt, to: b.lastEventAt };
  }
  if (a.terminalSeq !== b.terminalSeq) {
    diff.terminalSeqChanged = { from: a.terminalSeq, to: b.terminalSeq };
  }
  if (a.terminalHash !== b.terminalHash) {
    diff.terminalHashChanged = { from: a.terminalHash, to: b.terminalHash };
  }
  return diff;
}

/**
 * How one party's ledger moved between two summaries: the role, and
 * the ledger rows from each side (detached copies, so mutating the
 * diff never touches either summary). The move itself is decided by
 * `samePartyLedger` (inflow, outflow, net at cent precision, label
 * included) — the same rule `diffSettlementReports` uses for single
 * reports, so the two diffs never disagree about what a party move is.
 */
export interface SettlementReportsSummaryPartyDiff {
  role: PartyRole;
  from: PartyLedger;
  to: PartyLedger;
}

/**
 * How the party ledgers moved between two summaries: roles that appear
 * in only one summary (`added` / `removed`, in that summary's party
 * order), and roles present in both whose ledger moved (`changed`, in
 * `a`'s party order). A role listed twice compares by its first row —
 * the build path never emits a duplicate role, and this is a
 * comparison, not a validation (see {@link diffSettlementReports}).
 */
export interface SettlementReportsSummaryPartiesDiff {
  added: PartyRole[];
  removed: PartyRole[];
  changed: SettlementReportsSummaryPartyDiff[];
}

/**
 * How one currency bucket moved between two summaries: the code, and
 * the bucket figures from each side (detached copies). The move is
 * decided by the bucket's five figures — `reports` exactly, the four
 * money figures at integer-cent precision.
 */
export interface SettlementReportsSummaryCurrencyDiff {
  currency: string;
  from: SettlementCurrencySummary;
  to: SettlementCurrencySummary;
}

/**
 * How the per-currency buckets moved between two summaries: codes
 * that appear in only one summary (`added` / `removed`, in that
 * summary's key order — a bucket present on one side only is reported
 * whole, never field by field), and codes present in both whose
 * figures moved (`changed`, in `a`'s key order).
 */
export interface SettlementReportsSummaryCurrenciesDiff {
  added: string[];
  removed: string[];
  changed: SettlementReportsSummaryCurrencyDiff[];
}

/**
 * Field-level difference between two settlement-reports summaries.
 * Only fields that moved are present: two identical summaries diff
 * to `{}`. Counts compare exactly; every money comparison is at
 * integer-cent precision (see `toCents`) — figures that differ only
 * below a cent, the raw-float noise the rest of the library already
 * rounds away, are the same amount, and a one-cent difference is a
 * change. `outcomes` is one entry carrying the whole five-tier record
 * (detached copies), so a single tier moving is visible without
 * hand-written per-tier compares; `balanced` flipping is its own
 * entry, so a summary that stopped balancing is visible even when no
 * single amount looks wrong.
 */
export interface SettlementReportsSummaryDiff {
  totalChanged?: { from: number; to: number };
  reportsChanged?: { from: number; to: number };
  errorsChanged?: { from: number; to: number };
  outcomesChanged?: {
    from: Record<SettlementOutcome, number>;
    to: Record<SettlementOutcome, number>;
  };
  totalDepositChanged?: { from: number; to: number };
  totalInflowChanged?: { from: number; to: number };
  totalOutflowChanged?: { from: number; to: number };
  totalRemainingChanged?: { from: number; to: number };
  partiesChanged?: SettlementReportsSummaryPartiesDiff;
  byCurrencyChanged?: SettlementReportsSummaryCurrenciesDiff;
  balancedChanged?: { from: boolean; to: boolean };
}

/** The five outcome tiers, in the canonical order the summary uses. */
const SETTLEMENT_OUTCOME_TIERS: readonly SettlementOutcome[] = [
  "released",
  "refunded",
  "expired",
  "split",
  "partially-released",
];

function sameOutcomes(
  a: Record<SettlementOutcome, number>,
  b: Record<SettlementOutcome, number>,
): boolean {
  return SETTLEMENT_OUTCOME_TIERS.every((tier) => a[tier] === b[tier]);
}

function sameCurrencySummary(
  a: SettlementCurrencySummary,
  b: SettlementCurrencySummary,
): boolean {
  return (
    a.reports === b.reports &&
    sameMoney(a.totalDeposit, b.totalDeposit) &&
    sameMoney(a.totalInflow, b.totalInflow) &&
    sameMoney(a.totalOutflow, b.totalOutflow) &&
    sameMoney(a.totalRemaining, b.totalRemaining)
  );
}

/**
 * Compare two settlement-reports summaries and report what changed
 * between them — the reconciliation question ("what moved since the
 * summary I stored last night?") without hand-written field compares
 * that disagree about float tolerance, party alignment, or currency
 * buckets. This is the escrow-side mirror of dataquest's
 * `diffTaskSettlementsSummaries` (backlog #1094), with the same diff
 * shape — `{ <field>Changed: { from, to } }` per moved field, `{}` when
 * nothing moved — and the same contract: a comparison, not a
 * validation. The nested shapes follow this file's own
 * `diffSettlementReports` (backlog #1092): parties align by role and
 * currency buckets align by code, a role or code present on one side
 * only is reported as added or removed, never silently dropped.
 *
 * One deliberate difference from the dataquest mirror, forced by what
 * the summary carries: there is no identity guard. A
 * `SettlementReport` carries an `escrowId` the single-report diff
 * refuses to cross; a `SettlementReportsSummary` carries no batch id
 * at all, so there is nothing to compare identity on. Diffing
 * summaries of two different batches is the caller's responsibility —
 * the diff answers "what moved", never "are these the same batch".
 *
 * Pure: reads both summaries, never mutates them, and every object the
 * diff carries is a detached copy. This is a comparison, not a
 * validation — it does not re-check that either summary's
 * `totalRemaining` equals the sum of its reports' `remaining`, that its
 * currency buckets sum to the top-level totals, that `balanced` agrees
 * with its totals, or that its figures match any audit history; run an
 * untrusted input through the summary parsers when the input itself is
 * untrusted. The shape check still runs, though: both inputs must be
 * summaries at all first (all eleven fields present, no unknown
 * fields, counts non-negative safe integers, money finite and
 * cent-exact, exactly the four party roles, currency buckets
 * well-formed), via the shared `assertSettlementReportsSummaryShape`,
 * so a record-shaped but field-missing input no longer throws a bare
 * `TypeError` from the field compares or reports a phantom move — the
 * total/outcomes sums and the `balanced` self-consistency are the only
 * checks the diff leaves to the renderers/parsers (backlog #1292).
 *
 *   const before = summarizeSettlementReports(results);
 *   const after = summarizeSettlementReports(recomputed);
 *   diffSettlementReportsSummaries(before, after);
 *   // { totalChanged: { from: 1, to: 2 },
 *   //   reportsChanged: { from: 1, to: 2 },
 *   //   totalDepositChanged: { from: 10630, to: 21260 }, ... }
 *   // (A second escrow settling adds a report and doubles the locked
 *   // deposit; the per-currency bucket moves with it, while `balanced`
 *   // stays true and reports no entry.)
 */
export function diffSettlementReportsSummaries(
  a: SettlementReportsSummary,
  b: SettlementReportsSummary,
): SettlementReportsSummaryDiff {
  if (!isRecord(a) || !isRecord(b)) {
    throw new Error(
      "invalid settlement reports summary diff: both summaries must be objects",
    );
  }
  // Shape first: a non-summary must fail here rather than diffing
  // as "no change" (`{}` vs `{}`) or as a phantom move (`NaN`
  // never equals itself), and a record-shaped but field-missing
  // input must not reach the field compares as a bare TypeError.
  // Consistency is deliberately not checked — the total/outcomes
  // sums and the `balanced` self-consistency stay the renderers'/
  // parsers' job (backlog #1276 mirror, #1292).
  assertSettlementReportsSummaryShape(
    a,
    "invalid settlement reports summary diff",
  );
  assertSettlementReportsSummaryShape(
    b,
    "invalid settlement reports summary diff",
  );
  const diff: SettlementReportsSummaryDiff = {};
  if (a.total !== b.total) {
    diff.totalChanged = { from: a.total, to: b.total };
  }
  if (a.reports !== b.reports) {
    diff.reportsChanged = { from: a.reports, to: b.reports };
  }
  if (a.errors !== b.errors) {
    diff.errorsChanged = { from: a.errors, to: b.errors };
  }
  if (!sameOutcomes(a.outcomes, b.outcomes)) {
    diff.outcomesChanged = { from: { ...a.outcomes }, to: { ...b.outcomes } };
  }
  if (!sameMoney(a.totalDeposit, b.totalDeposit)) {
    diff.totalDepositChanged = { from: a.totalDeposit, to: b.totalDeposit };
  }
  if (!sameMoney(a.totalInflow, b.totalInflow)) {
    diff.totalInflowChanged = { from: a.totalInflow, to: b.totalInflow };
  }
  if (!sameMoney(a.totalOutflow, b.totalOutflow)) {
    diff.totalOutflowChanged = { from: a.totalOutflow, to: b.totalOutflow };
  }
  if (!sameMoney(a.totalRemaining, b.totalRemaining)) {
    diff.totalRemainingChanged = {
      from: a.totalRemaining,
      to: b.totalRemaining,
    };
  }
  const aParties = indexParties(a.parties);
  const bParties = indexParties(b.parties);
  const added: PartyRole[] = [];
  const removed: PartyRole[] = [];
  const changed: SettlementReportsSummaryPartyDiff[] = [];
  for (const row of b.parties) {
    if (!aParties.has(row.party) && !added.includes(row.party)) {
      added.push(row.party);
    }
  }
  for (const row of a.parties) {
    if (!bParties.has(row.party) && !removed.includes(row.party)) {
      removed.push(row.party);
    }
  }
  for (const row of a.parties) {
    const other = bParties.get(row.party);
    if (
      other !== undefined &&
      !samePartyLedger(row, other) &&
      !changed.some((entry) => entry.role === row.party)
    ) {
      changed.push({ role: row.party, from: { ...row }, to: { ...other } });
    }
  }
  if (added.length > 0 || removed.length > 0 || changed.length > 0) {
    diff.partiesChanged = { added, removed, changed };
  }
  const hasCurrency = (
    buckets: Record<string, SettlementCurrencySummary>,
    code: string,
  ): boolean => Object.prototype.hasOwnProperty.call(buckets, code);
  const addedCurrencies: string[] = [];
  const removedCurrencies: string[] = [];
  const changedCurrencies: SettlementReportsSummaryCurrencyDiff[] = [];
  for (const code of Object.keys(b.byCurrency)) {
    if (
      !hasCurrency(a.byCurrency, code) &&
      !addedCurrencies.includes(code)
    ) {
      addedCurrencies.push(code);
    }
  }
  for (const code of Object.keys(a.byCurrency)) {
    if (
      !hasCurrency(b.byCurrency, code) &&
      !removedCurrencies.includes(code)
    ) {
      removedCurrencies.push(code);
    }
  }
  for (const code of Object.keys(a.byCurrency)) {
    if (!hasCurrency(b.byCurrency, code)) continue;
    const mine = a.byCurrency[code];
    const other = b.byCurrency[code];
    if (
      mine !== undefined &&
      other !== undefined &&
      !sameCurrencySummary(mine, other) &&
      !changedCurrencies.some((entry) => entry.currency === code)
    ) {
      changedCurrencies.push({
        currency: code,
        from: { ...mine },
        to: { ...other },
      });
    }
  }
  if (
    addedCurrencies.length > 0 ||
    removedCurrencies.length > 0 ||
    changedCurrencies.length > 0
  ) {
    diff.byCurrencyChanged = {
      added: addedCurrencies,
      removed: removedCurrencies,
      changed: changedCurrencies,
    };
  }
  if (a.balanced !== b.balanced) {
    diff.balancedChanged = { from: a.balanced, to: b.balanced };
  }
  return diff;
}

function money(n: number): string {
  return (
    "$" +
    n.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

/**
 * Format a money figure for CSV output: cent-rounded, exactly two decimals,
 * and never thousands-separated (a `,` inside a number would be a column
 * separator). A negative zero rounds to plain `0.00`, never `-0.00`.
 */
function csvMoney(n: number): string {
  const v = round2(n);
  return (v === 0 ? 0 : v).toFixed(2);
}

/**
 * Escape one CSV field per RFC 4180: a field containing a comma, a double
 * quote, or a line break is wrapped in double quotes, and each double quote
 * inside it is doubled. Fields without those characters pass through bare.
 */
function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Render the report as CSV for bookkeeping/reconciliation imports — the
 * machine-readable counterpart to {@link renderReport}'s human-readable
 * text, so callers never have to parse prose lines whose format may change.
 *
 * Shape (lines joined by `\n`, no trailing newline):
 * - Header: `escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net`.
 * - One row per party in the report's party order (sponsor, creator,
 *   platform, referrer), including zero-amount parties, so a row is never
 *   silently absent from an import. Amounts are cent-rounded with exactly
 *   two decimals, matching `renderReport`'s cent precision.
 * - A final `TOTAL` row (`escrowId,outcome,currency,settlementRef,refundRef,TOTAL,...`) whose inflow/outflow/
 *   net columns are the sums over the party rows above it — computed from
 *   the rows themselves, not copied from the report's totals, so the CSV is
 *   self-consistent even if a hand-built report's totals disagree.
 *
 * The `currency` column carries the report's ISO 4217 code on every row
 * (including `TOTAL`), so a multi-currency bookkeeping import can tell
 * USD rows from EUR rows without re-querying the report. A report built
 * without a currency renders the column empty — the column is still
 * present, so a currency-less export keeps the same 9-column shape and
 * an importer never has to guess the column count from the header.
 *
 * The `settlementRef` column carries the report's external payment
 * reference on every row (including `TOTAL`), so a bookkeeping import
 * can pair the report with the real-world payment without re-querying
 * it. A report built without a ref renders the column empty — the
 * column is still present, so a ref-less export keeps the same
 * 9-column shape. The column was added in backlog #1113: exports
 * written before it carry the 7-column header
 * `escrowId,outcome,currency,role,inflow,outflow,net`, and
 * {@link parseSettlementReportCsv} still accepts those (the parsed
 * value simply omits `settlementRef`, and re-renders in the new
 * 9-column shape).
 *
 * The `refundRef` column carries the report's external refund
 * reference on every row (including `TOTAL`), the mirror of the
 * `settlementRef` column for the refund side, so a bookkeeping import
 * can pair a refunded report with the real-world refund without
 * re-querying it. A report built without a ref renders the column
 * empty — the column is still present, so a ref-less export keeps
 * the same 9-column shape. The column was added in backlog #1123:
 * exports written before it carry the 8-column header
 * `escrowId,outcome,currency,settlementRef,role,inflow,outflow,net`,
 * and {@link parseSettlementReportCsv} still accepts those (the
 * parsed value simply omits `refundRef`, and re-renders in the new
 * 9-column shape) — as it still accepts the 7-column header from
 * before #1113.
 *
 * String fields are RFC 4180-escaped (today's ids/roles/outcomes contain no
 * special characters; the escaping is pinned anyway so a future id carrying
 * a comma or quote cannot silently shift columns).
 *
 * The parameter is a full {@link SettlementReport} or the CSV-carried
 * subset returned by {@link parseSettlementReportCsv}: rendering reads
 * only `escrowId`, `outcome`, `currency`, `settlementRef`, `refundRef`, and `parties`, so a parsed value re-renders
 * byte-identically without rebuilding the fields the CSV never carried.
 *
 * Before rendering, the CSV-carried fields are shape-checked with the
 * shared core also used by {@link assertReportShape} (see below): a non-object
 * report, an empty `escrowId`, an illegal `outcome`, an illegal `currency`,
 * an illegal `settlementRef` (empty, or over `MAX_SETTLEMENT_REF_LENGTH`
 * characters), an illegal `refundRef` (empty, or over
 * `MAX_SETTLEMENT_REF_LENGTH` characters), an empty `parties` array, an unknown party role, or a non-finite party amount
 * throws `cannot render settlement report as CSV: …` instead of
 * emitting a row that reads `Infinity` or `NaN` — the literals
 * `csvMoney` used to produce for such figures. Only the carried fields
 * are required: the deposit breakdown, settlement parameters,
 * `releasePath`, `eventCount`, and audit window are not read by this
 * renderer and are not checked here, so a parsed
 * {@link SettlementReportCsv} still re-renders; a full report's carried
 * fields are checked the same way, and its `totalInflow`/
 * `totalOutflow`/`balanced`, when present, must be finite/boolean or
 * the render throws too.
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportCsvOptions}, the same `auditKey` shape the
 * keyed audit hash chain takes) and a MAC trailer line is appended
 * after the `TOTAL` row — `#mac:v1:<hex>`, where `<hex>` is the
 * HMAC-SHA256 digest over the domain-separated input
 * `settlement-report-csv:v1\n` followed by the plain CSV text exactly
 * as rendered above (no trailing newline). The plain rows stay
 * byte-identical, so a human or spreadsheet can still read the
 * figures; the trailer is what makes a silent edit to any figure
 * detectable at import. The key is a non-empty string or `Buffer`
 * and is never written into the text; an empty or mistyped key is a
 * configuration error, thrown before anything is rendered. Without
 * `auditKey` the plain form above is rendered, exactly as before.
 * This is the CSV mirror of the keyed single-report JSON
 * ({@link renderReportJson}): that one MACs the canonical JSON
 * document, this one MACs the CSV text itself, because the CSV's
 * bytes are already the deterministic rendering.
 */
export function renderReportCsv(
  report: SettlementReport | SettlementReportCsv,
  opts?: SettlementReportCsvOptions,
): string {
  const key = opts?.auditKey;
  if (key !== undefined) {
    assertReportMacKey(key, "cannot render settlement report as CSV");
  }
  assertReportCsvFields(report, "cannot render settlement report as CSV");
  const lines: string[] = ["escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net"];
  let totalInflow = 0;
  let totalOutflow = 0;
  let totalNet = 0;
  for (const p of report.parties) {
    lines.push(
      [
        csvField(report.escrowId),
        csvField(report.outcome),
        csvField(report.currency ?? ""),
        csvField(report.settlementRef ?? ""),
        csvField(report.refundRef ?? ""),
        csvField(p.party),
        csvMoney(p.inflow),
        csvMoney(p.outflow),
        csvMoney(p.net),
      ].join(","),
    );
    totalInflow = round2(totalInflow + p.inflow);
    totalOutflow = round2(totalOutflow + p.outflow);
    totalNet = round2(totalNet + p.net);
  }
  lines.push(
    [
      csvField(report.escrowId),
      csvField(report.outcome),
      csvField(report.currency ?? ""),
      csvField(report.settlementRef ?? ""),
      csvField(report.refundRef ?? ""),
      "TOTAL",
      csvMoney(totalInflow),
      csvMoney(totalOutflow),
      csvMoney(totalNet),
    ].join(","),
  );
  const plain = lines.join("\n");
  if (key === undefined) return plain;
  return `${plain}\n#mac:v1:${computeReportCsvMac(plain, key)}`;
}

/**
 * Options for the keyed form of {@link renderReportCsv} /
 * {@link parseSettlementReportCsv}: the same `auditKey` shape the
 * keyed audit hash chain takes (`EscrowOptions.auditKey`), so a
 * caller already holding the report's audit key reuses it here.
 * Omit the whole options object (or the key) for the plain form.
 */
export interface SettlementReportCsvOptions {
  /**
   * Key for the HMAC-SHA256 MAC trailer: a non-empty string or
   * Buffer. Never written into the rendered text.
   */
  auditKey?: AuditKey;
}

/** The keyed CSV MAC trailer line: `#mac:v1:` plus a hex digest. */
const REPORT_CSV_MAC_TRAILER = /^#mac:v1:([0-9a-f]{64})$/;

/** A MAC trailer of some other version, for the version error. */
const REPORT_CSV_MAC_TRAILER_VERSION = /^#mac:v([0-9]+):/;

/**
 * HMAC-SHA256 (hex) over the domain-separated keyed-CSV input: the
 * fixed tag `settlement-report-csv:v1`, a newline, then the plain
 * CSV text exactly as {@link renderReportCsv} renders it (lines
 * joined by `\n`, no trailing newline). The tag keeps this MAC
 * distinct from every other HMAC the same key might produce over
 * text that happens to start with the CSV header. A string key and
 * a `Buffer` holding the same bytes produce the same MAC.
 */
function computeReportCsvMac(plainCsv: string, key: AuditKey): string {
  return createHmac("sha256", key)
    .update(`settlement-report-csv:v1\n${plainCsv}`, "utf8")
    .digest("hex");
}

/**
 * The settlement report as carried by {@link renderReportCsv} — the
 * CSV-carried subset of a {@link SettlementReport}, nothing more.
 *
 * A CSV row carries `escrowId`, `outcome`, the `currency` code when
 * the report was built with one (the column is empty when it was not),
 * the `settlementRef` when the released report carries one (the column
 * is empty when it does not — and a CSV written before the column
 * existed, with the 7-column header, parses the same way, with the
 * ref simply absent), the `refundRef` when the refunded report
 * carries one (the column is empty when it does not — and a CSV
 * written before the column existed, with the 7- or 8-column header,
 * parses the same way, with the ref simply absent), and the per-party
 * `inflow`/`outflow`/`net` ledgers, plus the `TOTAL` row that sums them.
 * It does NOT carry the deposit breakdown (`creatorPool`, `baseFee`,
 * `complexityMultiplier`, `loyaltyDiscount`, `oracleFee`), the
 * `settlement` parameters, the `releasePath`, the `eventCount`, or the
 * audit window (`firstEventAt`/`lastEventAt`) — so a CSV import cannot
 * reconstruct a full `SettlementReport` without inventing those figures,
 * and this type does not pretend otherwise. `totalInflow`/`totalOutflow`
 * are the `TOTAL` row's figures (cross-checked against the party rows);
 * `balanced` is whether those two totals agree at cent precision.
 * For a report produced by `buildSettlementReport`, `totalOutflow` equals
 * `deposit.deposit` (the sponsor's outflow is the locked deposit in all
 * five outcomes — for `partially-released` the still-locked remainder is
 * the sponsor's inflow, so the totals still equal the deposit); for a
 * hand-built CSV it is simply the `TOTAL` outflow figure, not an
 * independently verified deposit.
 */
export interface SettlementReportCsv {
  escrowId: string;
  outcome: SettlementOutcome;
  /**
   * The report's ISO 4217 currency code, when the report was built
   * with one. Absent when the CSV's currency column was empty — the
   * column is still present in the file, so a currency-less report
   * re-renders byte-identically with the empty column.
   */
  currency?: string;
  /**
   * The external payment reference from the released report's
   * terminal RELEASE entry, when it carries one. Absent when the
   * CSV's settlementRef column was empty, or when the CSV was
   * written before the column existed (7-column header) — the
   * column is still present in a current export, so a ref-less
   * report re-renders byte-identically with the empty column. A
   * present ref is a non-empty string of at most
   * `MAX_SETTLEMENT_REF_LENGTH` characters, the same shape the
   * history parser enforces on the entry it came from.
   */
  settlementRef?: string;
  /**
   * The external refund reference from the refunded report's
   * terminal ARBITRATE_REFUND entry, when it carries one. Absent
   * when the CSV's refundRef column was empty, or when the CSV was
   * written before the column existed (7- or 8-column header) — the
   * column is still present in a current export, so a ref-less
   * report re-renders byte-identically with the empty column. A
   * present ref is a non-empty string of at most
   * `MAX_SETTLEMENT_REF_LENGTH` characters, the same shape the
   * history parser enforces on the entry it came from.
   */
  refundRef?: string;
  parties: PartyLedger[];
  totalInflow: number;
  totalOutflow: number;
  /** totalInflow === totalOutflow at cent precision. */
  balanced: boolean;
}

/**
 * Split CSV text into records, following RFC 4180: a field containing a
 * comma, a double quote, or a line break is wrapped in double quotes, and
 * each double quote inside it is doubled. A quote anywhere else — a bare
 * quote in the middle of an unquoted field, a character other than a
 * comma, a line break, or end-of-input after a closing quote, or an
 * unterminated quoted field — is malformed and throws, because silently
 * re-interpreting a shifted column would corrupt a money import.
 * CRLF and LF line breaks are both accepted; a quoted field may itself
 * contain a line break, so records are parsed from the whole text, not
 * by splitting on newlines first.
 */
function parseCsvRecords(
  text: string,
  prefix = "cannot parse settlement report CSV",
): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let afterClosingQuote = false;
  let i = 0;
  const pushField = () => {
    record.push(field);
    field = "";
  };
  const pushRecord = () => {
    pushField();
    records.push(record);
    record = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
          i += 1;
        }
      } else {
        field += c;
        i += 1;
      }
      continue;
    }
    if (afterClosingQuote) {
      if (c === ",") {
        pushField();
        afterClosingQuote = false;
        i += 1;
      } else if (c === "\r") {
        if (text[i + 1] === "\n") i += 1;
        pushRecord();
        afterClosingQuote = false;
        i += 1;
      } else if (c === "\n") {
        pushRecord();
        afterClosingQuote = false;
        i += 1;
      } else {
        throw new Error(
          `${prefix}: unexpected character after a closing quote: ${JSON.stringify(c)}`,
        );
      }
      continue;
    }
    if (c === '"' && field === "") {
      inQuotes = true;
      i += 1;
    } else if (c === ",") {
      pushField();
      i += 1;
    } else if (c === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRecord();
      i += 1;
    } else if (c === "\n") {
      pushRecord();
      i += 1;
    } else {
      field += c;
      i += 1;
    }
  }
  if (inQuotes) {
    throw new Error(`${prefix}: unterminated quoted field`);
  }
  // A trailing newline already closed the last record; only push a final
  // record when the text ends mid-field or mid-record.
  if (afterClosingQuote || field !== "" || record.length > 0) {
    pushRecord();
  }
  return records;
}

/** Two-decimal money figure, exactly as `renderReportCsv` emits it. */
const CSV_MONEY = /^-?\d+\.\d{2}$/;

function parseCsvMoney(
  // `string | undefined`: a missing cell (a short row) is rejected by
  // the money regex below exactly like any other malformed figure —
  // the parameter type only says so, the runtime check is unchanged.
  value: string | undefined,
  where: string,
  prefix = "cannot parse settlement report CSV",
): number {
  if (!CSV_MONEY.test(value ?? "")) {
    throw new Error(
      `${prefix}: ${where} must be a two-decimal money figure, got ${JSON.stringify(value)}`,
    );
  }
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(
      `${prefix}: ${where} must be a finite number, got ${JSON.stringify(value)}`,
    );
  }
  return n;
}

/**
 * Parse a settlement report back from CSV — the inverse of
 * {@link renderReportCsv}, for the receiving end of the bookkeeping hop:
 * a caller that exported a report with `renderReportCsv` gets the
 * report's ledgers back without hand-writing a CSV parser for each row.
 *
 * The check is structural plus self-consistency, in the other direction
 * from rendering: the header must be exactly
 * `escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net` — or
 * the 8-column `escrowId,outcome,currency,settlementRef,role,inflow,outflow,net` written
 * between backlog #1113 and #1123, or the legacy
 * `escrowId,outcome,currency,role,inflow,outflow,net` written before
 * the `settlementRef` column existed (backlog #1113) — which parse
 * the same way with the missing ref(s) simply absent; there must be exactly four
 * party rows (one per role, each once, in any order) plus a final `TOTAL`
 * row; every row must carry the same `escrowId` (non-empty and at most
 * {@link MAX_ESCROW_ID_LENGTH} characters, the same cap the escrow
 * constructor enforces — a longer id could never have been minted by
 * this library), `outcome`, `currency` (empty when the report was
 * built without one; a non-empty code must be a 3-letter uppercase ISO
 * 4217 code), `settlementRef` (empty when the report carries none;
 * a non-empty ref must be at most `MAX_SETTLEMENT_REF_LENGTH`
 * characters, the same cap the history parser enforces on the RELEASE
 * entry it came from), and `refundRef` (empty when the report carries
 * none; a non-empty ref must be at most `MAX_SETTLEMENT_REF_LENGTH`
 * characters, the same cap the history parser enforces on the
 * ARBITRATE_REFUND entry it came from); every amount must be a finite two-decimal figure; every
 * party's `net` must equal its `inflow − outflow` at cent precision; and
 * the `TOTAL` row must equal the sums over the party rows. Any violation
 * throws `cannot parse settlement report CSV: …` instead of returning a
 * plausible-looking half-report.
 *
 * Honest limit, stated plainly because it is the whole point of the
 * {@link SettlementReportCsv} type: this import recovers only what the
 * CSV carries. The deposit breakdown, settlement parameters,
 * `releasePath`, `eventCount`, and audit window are not in the file and
 * are not reconstructed — a parsed value re-renders byte-identically
 * through `renderReportCsv` when the file used the current 9-column
 * header (an older 8- or 7-column file parses to the same subset but
 * re-renders in the new 9-column shape), but it is not the original
 * `SettlementReport`, and no field in it should be read as the original
 * breakdown. Import is structural validation only, not a re-verification
 * of the audit chain: a hand-built CSV with internally consistent rows
 * parses, just as it would render, and chain verification still belongs
 * to `verifyHistoryChain` over the escrow's own history.
 *
 * Pure: the input string is only read, never mutated, and the returned
 * value is a fresh object graph (a second parse of the same text yields
 * an independent copy).
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportCsvOptions}, the same `auditKey` shape the
 * keyed audit hash chain takes) and the input must carry the MAC
 * trailer {@link renderReportCsv} writes with the same key — a final
 * `#mac:v1:<hex>` line. The trailer is checked before any CSV
 * parsing: transport noise the plain parser already tolerates (a
 * UTF-8 BOM, CRLF/CR line endings, trailing blank lines) is
 * normalized away first, then the MAC is compared in constant time
 * against the HMAC-SHA256 of the domain-separated plain text above
 * the trailer, and only then do the structural and arithmetic
 * checks above run — so a correctly-signed but arithmetically
 * wrong CSV still reports the arithmetic error, never a silent
 * accept. A wrong key, a tampered figure or MAC, a missing trailer,
 * or a non-`v1` trailer all throw
 * `cannot parse settlement report CSV: …`. The two forms never
 * accept each other: a keyed document parsed without a key fails
 * the record count (the trailer is a seventh record), and a plain
 * document parsed with a key fails the trailer check — a signed
 * import cannot silently downgrade to the unkeyed form. The MAC
 * authenticates the CSV text; it does not re-verify the audit
 * history the report claims to summarize.
 */
export function parseSettlementReportCsv(
  text: string,
  opts?: SettlementReportCsvOptions,
): SettlementReportCsv {
  const key = opts?.auditKey;
  if (key !== undefined) {
    assertReportMacKey(key, "cannot parse settlement report CSV");
    if (typeof text !== "string") {
      throw new Error("cannot parse settlement report CSV: input must be a CSV string");
    }
    // Normalize the transport noise the plain parser tolerates (BOM,
    // CRLF/CR endings, trailing blank lines) so the MAC input is the
    // plain text exactly as the renderer wrote it.
    const normalized = text
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\n+$/, "");
    const trailerStart = normalized.lastIndexOf("\n");
    const trailer =
      trailerStart === -1 ? normalized : normalized.slice(trailerStart + 1);
    const match = REPORT_CSV_MAC_TRAILER.exec(trailer);
    if (match === null) {
      const version = REPORT_CSV_MAC_TRAILER_VERSION.exec(trailer);
      if (version !== null && version[1] !== "1") {
        throw new Error(
          `cannot parse settlement report CSV: unsupported mac trailer version ${JSON.stringify(`v${version[1]}`)}`,
        );
      }
      throw new Error(
        "cannot parse settlement report CSV: keyed CSV must end with a #mac:v1:<hex> trailer line",
      );
    }
    const plain = normalized.slice(0, trailerStart);
    const mac = match[1];
    if (
      mac === undefined ||
      !constantTimeReportMacEqual(computeReportCsvMac(plain, key), mac)
    ) {
      throw new Error("cannot parse settlement report CSV: mac mismatch");
    }
    return parseSettlementReportCsv(plain);
  }
  if (typeof text !== "string") {
    throw new Error("cannot parse settlement report CSV: input must be a CSV string");
  }
  // A UTF-8 byte-order mark is a transport artifact, not a column.
  const records = parseCsvRecords(text.replace(/^\uFEFF/, ""));
  // Trailing blank lines are line-ending noise, not extra rows; a blank
  // record anywhere else changes the record count and fails below.
  while (records.length > 0) {
    const last = records[records.length - 1];
    if (last === undefined) break; // Unreachable: the loop condition proves a record exists.
    if (last.length === 1 && last[0] === "") records.pop();
    else break;
  }
  // Declared as a `function` (not a const arrow) so TypeScript's
  // control-flow analysis narrows after `fail(...)` calls: a call to
  // a never-returning function declaration ends the path, which a
  // const arrow does not in this compiler.
  function fail(reason: string): never {
    throw new Error(`cannot parse settlement report CSV: ${reason}`);
  }
  if (records.length !== 6) {
    fail(
      `expected 6 records (header + 4 party rows + TOTAL row), got ${records.length}`,
    );
  }
  const header = records[0];
  if (header === undefined) fail("missing header record"); // Unreachable: the record count was just checked to be 6.
  // Three headers are accepted: the current 9-column header (with the
  // `settlementRef` and `refundRef` columns, the latter added in backlog
  // #1123), the 8-column header written between #1113 and #1123 (with
  // `settlementRef` but no `refundRef`), and the legacy 7-column header
  // written before either existed. An older file parses to the same
  // subset with the missing ref(s) simply absent — and re-renders in
  // the new 9-column shape, so the re-render identity holds for
  // current exports, not for older ones. Anything else is not a header
  // this library ever wrote and fails closed.
  const isCurrentHeader =
    header.length === 9 &&
    header[0] === "escrowId" &&
    header[1] === "outcome" &&
    header[2] === "currency" &&
    header[3] === "settlementRef" &&
    header[4] === "refundRef" &&
    header[5] === "role" &&
    header[6] === "inflow" &&
    header[7] === "outflow" &&
    header[8] === "net";
  const isSettlementRefHeader =
    header.length === 8 &&
    header[0] === "escrowId" &&
    header[1] === "outcome" &&
    header[2] === "currency" &&
    header[3] === "settlementRef" &&
    header[4] === "role" &&
    header[5] === "inflow" &&
    header[6] === "outflow" &&
    header[7] === "net";
  const isLegacyHeader =
    header.length === 7 &&
    header[0] === "escrowId" &&
    header[1] === "outcome" &&
    header[2] === "currency" &&
    header[3] === "role" &&
    header[4] === "inflow" &&
    header[5] === "outflow" &&
    header[6] === "net";
  if (!isCurrentHeader && !isSettlementRefHeader && !isLegacyHeader) {
    fail(
      'header must be exactly "escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net" (or the 8-column "escrowId,outcome,currency,settlementRef,role,inflow,outflow,net", or the legacy "escrowId,outcome,currency,role,inflow,outflow,net")',
    );
  }
  const hasSettlementRefColumn = isCurrentHeader || isSettlementRefHeader;
  const hasRefundRefColumn = isCurrentHeader;
  // Column indices shift by one per ref column present.
  const roleIdx = hasRefundRefColumn ? 5 : hasSettlementRefColumn ? 4 : 3;
  const inflowIdx = roleIdx + 1;
  const outflowIdx = roleIdx + 2;
  const netIdx = roleIdx + 3;
  const columnCount = hasRefundRefColumn ? 9 : hasSettlementRefColumn ? 8 : 7;
  const firstRow = records[1];
  if (firstRow === undefined) fail("missing first party row"); // Unreachable: the record count was just checked to be 6.
  const escrowId = firstRow[0];
  const outcome = firstRow[1];
  const currency = firstRow[2];
  const settlementRef = hasSettlementRefColumn ? firstRow[3] : "";
  if (settlementRef === undefined) {
    fail("settlementRef must be present (empty when the report carries none)");
  }
  if (settlementRef.length > MAX_SETTLEMENT_REF_LENGTH) {
    fail(
      `settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${settlementRef.length}`,
    );
  }
  const refundRef = hasRefundRefColumn ? firstRow[4] : "";
  if (refundRef === undefined) {
    fail("refundRef must be present (empty when the report carries none)");
  }
  if (refundRef.length > MAX_SETTLEMENT_REF_LENGTH) {
    fail(
      `refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${refundRef.length}`,
    );
  }
  if (escrowId === undefined || escrowId === "") {
    fail("escrowId must be a non-empty string");
  }
  if (escrowId.length > MAX_ESCROW_ID_LENGTH) {
    fail(
      `escrowId must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${escrowId.length}`,
    );
  }
  if (outcome !== "released" && outcome !== "refunded" && outcome !== "expired" && outcome !== "split" && outcome !== "partially-released") {
    fail('outcome must be "released", "refunded", "expired", "split", or "partially-released"');
  }
  if (currency === undefined) {
    fail("currency must be present (empty when the report carries none)");
  }
  if (currency !== "" && !ISO_4217_ALPHA3.test(currency)) {
    fail(`currency must be a 3-letter uppercase ISO 4217 code, got ${JSON.stringify(currency)}`);
  }
  const parties: PartyLedger[] = [];
  const seen = new Set<string>();
  let sumInflow = 0;
  let sumOutflow = 0;
  let sumNet = 0;
  for (let r = 1; r <= 4; r += 1) {
    const row = records[r];
    if (row === undefined) fail(`missing party row ${r}`); // Unreachable: the record count was just checked to be 6.
    const where = `party row ${r}`;
    if (row.length !== columnCount) fail(`${where} must have ${columnCount} columns, got ${row.length}`);
    if (row[0] !== escrowId) fail(`${where} escrowId ${JSON.stringify(row[0])} does not match ${JSON.stringify(escrowId)}`);
    if (row[1] !== outcome) fail(`${where} outcome ${JSON.stringify(row[1])} does not match ${JSON.stringify(outcome)}`);
    if (row[2] !== currency) fail(`${where} currency ${JSON.stringify(row[2])} does not match ${JSON.stringify(currency)}`);
    if (hasSettlementRefColumn && row[3] !== settlementRef) fail(`${where} settlementRef ${JSON.stringify(row[3])} does not match ${JSON.stringify(settlementRef)}`);
    if (hasRefundRefColumn && row[4] !== refundRef) fail(`${where} refundRef ${JSON.stringify(row[4])} does not match ${JSON.stringify(refundRef)}`);
    const role = row[roleIdx];
    if (role !== "sponsor" && role !== "creator" && role !== "platform" && role !== "referrer") {
      fail(`${where} role must be a PartyRole, got ${JSON.stringify(role)}`);
    }
    if (seen.has(role)) fail(`${where} role ${JSON.stringify(role)} appears more than once`);
    seen.add(role);
    const inflow = parseCsvMoney(row[inflowIdx], `${where} inflow`);
    const outflow = parseCsvMoney(row[outflowIdx], `${where} outflow`);
    const net = parseCsvMoney(row[netIdx], `${where} net`);
    if (inflow < 0) fail(`${where} inflow must not be negative`);
    if (outflow < 0) fail(`${where} outflow must not be negative`);
    if (round2(inflow - outflow) !== net) {
      fail(`${where} net ${net} does not equal inflow ${inflow} minus outflow ${outflow}`);
    }
    // The role check above already rejected anything outside PartyRole;
    // the cast only tells TypeScript what the runtime check established
    // (a never-returning helper call does not narrow here).
    parties.push({ party: role as PartyRole, label: PARTY_LABELS[role as PartyRole], inflow, outflow, net });
    sumInflow = round2(sumInflow + inflow);
    sumOutflow = round2(sumOutflow + outflow);
    sumNet = round2(sumNet + net);
  }
  for (const role of ["sponsor", "creator", "platform", "referrer"] as const) {
    if (!seen.has(role)) fail(`missing party row for role ${JSON.stringify(role)}`);
  }
  const total = records[5];
  if (total === undefined) fail("missing TOTAL row"); // Unreachable: the record count was just checked to be 6.
  if (total.length !== columnCount) fail(`TOTAL row must have ${columnCount} columns, got ${total.length}`);
  if (total[0] !== escrowId) fail(`TOTAL row escrowId does not match ${JSON.stringify(escrowId)}`);
  if (total[1] !== outcome) fail(`TOTAL row outcome does not match ${JSON.stringify(outcome)}`);
  if (total[2] !== currency) fail(`TOTAL row currency does not match ${JSON.stringify(currency)}`);
  if (hasSettlementRefColumn && total[3] !== settlementRef) fail(`TOTAL row settlementRef does not match ${JSON.stringify(settlementRef)}`);
  if (hasRefundRefColumn && total[4] !== refundRef) fail(`TOTAL row refundRef does not match ${JSON.stringify(refundRef)}`);
  if (total[roleIdx] !== "TOTAL") fail(`last row role must be "TOTAL", got ${JSON.stringify(total[roleIdx])}`);
  const totalInflow = parseCsvMoney(total[inflowIdx], "TOTAL row inflow");
  const totalOutflow = parseCsvMoney(total[outflowIdx], "TOTAL row outflow");
  const totalNet = parseCsvMoney(total[netIdx], "TOTAL row net");
  if (totalInflow !== sumInflow) {
    fail(`TOTAL row inflow ${totalInflow} does not equal the sum over party rows ${sumInflow}`);
  }
  if (totalOutflow !== sumOutflow) {
    fail(`TOTAL row outflow ${totalOutflow} does not equal the sum over party rows ${sumOutflow}`);
  }
  if (totalNet !== sumNet) {
    fail(`TOTAL row net ${totalNet} does not equal the sum over party rows ${sumNet}`);
  }
  return {
    escrowId,
    // Same note as the role cast above: the outcome check already
    // rejected anything outside SettlementOutcome.
    outcome: outcome as SettlementOutcome,
    // Empty currency column means the report was built without one:
    // omit the key so the parsed value re-renders byte-identically
    // (the renderer writes an empty column for an absent currency).
    ...(currency !== "" ? { currency } : {}),
    // Same for the settlement ref: an empty column (or a legacy
    // file without the column at all) means no ref, and the key is
    // omitted so a current export re-renders byte-identically.
    ...(settlementRef !== "" ? { settlementRef } : {}),
    // Same for the refund ref: an empty column (or an older file
    // without the column at all) means no ref, and the key is
    // omitted so a current export re-renders byte-identically.
    ...(refundRef !== "" ? { refundRef } : {}),
    parties,
    totalInflow,
    totalOutflow,
    balanced: totalInflow === totalOutflow,
  };
}

/**
 * Validate the structural shape of a {@link SettlementReport} before it is
 * serialized (or after it is parsed back). This is a shape check, not a
 * re-derivation of the accounting: the figures are trusted as the caller's
 * (normally `buildSettlementReport`'s output), but a value that is not a
 * report at all — or a money figure that is not a finite number — must fail
 * loudly here rather than silently degrading in transit. `JSON.stringify`
 * turns `Infinity`/`NaN` into `null` without complaint, so a non-finite
 * amount would otherwise leave this function as a plausible-looking `null`
 * and corrupt a downstream import. Every failure throws
 * `<prefix>: …`, where the prefix names the direction (`cannot render
 * settlement report as JSON` when writing, `cannot parse settlement
 * report JSON` when reading) so a failure's origin is unambiguous.
 * The CSV-carried fields are checked first via
 * {@link assertReportCsvFields}, shared with {@link renderReportCsv},
 * so both renderers reject the same malformed ledgers, each under its
 * own direction prefix.
 */
/**
 * Validate the fields a CSV row actually carries: `escrowId`, `outcome`,
 * `currency`, and the per-party ledgers. This is the shared core of the
 * report shape checks: {@link renderReportCsv} applies exactly this (with a CSV
 * prefix) because rendering reads nothing else, and
 * {@link assertReportShape} applies it first and then adds the
 * full-report fields. `currency`, `settlementRef`, `refundRef`, totals, and `balanced` are carried by
 * both shapes, so when present they must be sane; a bare carried-fields
 * value without them still passes here, and the full-report check below
 * requires the totals and the balanced flag. The `escrowId` is capped at
 * {@link MAX_ESCROW_ID_LENGTH} characters, the same cap the escrow
 * constructor enforces: a report shape carrying a longer id could never
 * have been minted by this library, so it is malformed here, not only
 * at the reconcile entry.
 * Every failure throws `<prefix>: …`. No assertion signature: callers
 * keep their own (narrower) parameter types.
 */
function assertReportCsvFields(report: unknown, prefix: string): void {
  const fail = (reason: string): never => {
    throw new Error(`${prefix}: ${reason}`);
  };
  if (typeof report !== "object" || report === null || Array.isArray(report))
    fail("report must be a SettlementReport object");
  const r = report as Record<string, unknown>;
  if (typeof r.escrowId !== "string" || r.escrowId.length === 0)
    fail("escrowId must be a non-empty string");
  if (
    typeof r.escrowId === "string" &&
    r.escrowId.length > MAX_ESCROW_ID_LENGTH
  )
    fail(
      `escrowId must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${r.escrowId.length}`,
    );
  if (r.outcome !== "released" && r.outcome !== "refunded" && r.outcome !== "expired" && r.outcome !== "split" && r.outcome !== "partially-released")
    fail('outcome must be "released", "refunded", "expired", "split", or "partially-released"');
  if (
    r.currency !== undefined &&
    (typeof r.currency !== "string" || !ISO_4217_ALPHA3.test(r.currency))
  )
    fail("currency must be a 3-letter uppercase ISO 4217 code when present");
  const settlementRef = r.settlementRef;
  if (
    settlementRef !== undefined &&
    (typeof settlementRef !== "string" ||
      settlementRef.length === 0 ||
      settlementRef.length > MAX_SETTLEMENT_REF_LENGTH)
  )
    fail(
      typeof settlementRef === "string"
        ? `settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${settlementRef.length}`
        : "settlementRef must be a non-empty string when present",
    );
  const refundRef = r.refundRef;
  if (
    refundRef !== undefined &&
    (typeof refundRef !== "string" ||
      refundRef.length === 0 ||
      refundRef.length > MAX_SETTLEMENT_REF_LENGTH)
  )
    fail(
      typeof refundRef === "string"
        ? `refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${refundRef.length}`
        : "refundRef must be a non-empty string when present",
    );
  if (!Array.isArray(r.parties) || r.parties.length === 0)
    fail("parties must be a non-empty array");
  for (const party of r.parties as unknown[]) {
    if (typeof party !== "object" || party === null || Array.isArray(party))
      fail("each party must be a PartyLedger object");
    const p = party as Record<string, unknown>;
    if (
      p.party !== "sponsor" &&
      p.party !== "creator" &&
      p.party !== "platform" &&
      p.party !== "referrer"
    )
      fail("each party.party must be a PartyRole");
    if (typeof p.label !== "string") fail("each party.label must be a string");
    for (const key of ["inflow", "outflow", "net"] as const) {
      if (typeof p[key] !== "number" || !Number.isFinite(p[key]))
        fail(`each party.${key} must be a finite number`);
    }
  }
  for (const key of ["totalInflow", "totalOutflow"] as const) {
    if (
      r[key] !== undefined &&
      (typeof r[key] !== "number" || !Number.isFinite(r[key]))
    )
      fail(`${key} must be a finite number`);
  }
  if (r.balanced !== undefined && typeof r.balanced !== "boolean")
    fail("balanced must be a boolean");
}

function assertReportShape(
  report: unknown,
  prefix = "cannot render settlement report as JSON",
): asserts report is SettlementReport {
  assertReportCsvFields(report, prefix);
  const fail = (reason: string): never => {
    throw new Error(`${prefix}: ${reason}`);
  };
  const r = report as Record<string, unknown>;
  // Currency is validated by the shared CSV-fields core above, which
  // runs first with this same prefix — no second check here.
  if (typeof r.deposit !== "object" || r.deposit === null || Array.isArray(r.deposit))
    fail("deposit must be a FeeBreakdown object");
  const deposit = r.deposit as Record<string, unknown>;
  if (typeof deposit.deposit !== "number" || !Number.isFinite(deposit.deposit))
    fail("deposit.deposit must be a finite number");
  for (const [key, value] of Object.entries(deposit)) {
    // Every FeeBreakdown field is a money figure: a null here is what a
    // non-finite figure becomes after a plain JSON.stringify, so it must
    // fail like Infinity does, not slip through as "not a number".
    if (typeof value !== "number" || !Number.isFinite(value))
      fail(`deposit.${key} must be a finite number`);
  }
  // The carried-fields check above already validated escrowId, outcome,
  // and the party ledgers; the full-report check adds the requirement
  // that totals and the balanced flag are actually present (not merely
  // sane when present).
  for (const key of ["totalInflow", "totalOutflow"] as const) {
    if (typeof r[key] !== "number" || !Number.isFinite(r[key]))
      fail(`${key} must be a finite number`);
  }
  if (typeof r.balanced !== "boolean") fail("balanced must be a boolean");
  if (
    typeof r.eventCount !== "number" ||
    !Number.isInteger(r.eventCount) ||
    r.eventCount < 0
  )
    fail("eventCount must be a non-negative integer");
  if (r.releasePath !== undefined && typeof r.releasePath !== "string")
    fail("releasePath must be a string when present");
  if (r.settlement !== undefined) {
    if (typeof r.settlement !== "object" || r.settlement === null || Array.isArray(r.settlement))
      fail("settlement must be a Settlement object when present");
    for (const [key, value] of Object.entries(r.settlement as Record<string, unknown>)) {
      // Every Settlement field is a money figure: same null rule as deposit.
      if (typeof value !== "number" || !Number.isFinite(value))
        fail(`settlement.${key} must be a finite number`);
    }
  }
  if (r.splitSettlement !== undefined) {
    if (typeof r.splitSettlement !== "object" || r.splitSettlement === null || Array.isArray(r.splitSettlement))
      fail("splitSettlement must be an ArbitrationSplitSettlement object when present");
    for (const [key, value] of Object.entries(r.splitSettlement as Record<string, unknown>)) {
      // Every split figure is a money figure except `balanced`:
      // same null rule as deposit for the numbers, boolean for the flag.
      if (key === "balanced") {
        if (typeof value !== "boolean")
          fail("splitSettlement.balanced must be a boolean");
      } else if (typeof value !== "number" || !Number.isFinite(value)) {
        fail(`splitSettlement.${key} must be a finite number`);
      }
    }
  }
  if (r.partialSettlement !== undefined) {
    if (typeof r.partialSettlement !== "object" || r.partialSettlement === null || Array.isArray(r.partialSettlement))
      fail("partialSettlement must be a PartialSettlement object when present");
    for (const [key, value] of Object.entries(r.partialSettlement as Record<string, unknown>)) {
      // Every PartialSettlement field is a money figure: same null rule.
      if (typeof value !== "number" || !Number.isFinite(value))
        fail(`partialSettlement.${key} must be a finite number`);
    }
  }
  if (r.remaining !== undefined && (typeof r.remaining !== "number" || !Number.isFinite(r.remaining)))
    fail("remaining must be a finite number when present");
  for (const key of ["firstEventAt", "lastEventAt"] as const) {
    if (r[key] !== undefined && typeof r[key] !== "string")
      fail(`${key} must be a string when present`);
  }
  // Settlement-evidence anchor (backlog #1430): all-or-nothing — a
  // report carrying exactly one half of the pair names an audit tip
  // it cannot identify, so it is malformed, not a half-anchor.
  if (
    (r.terminalSeq === undefined) !== (r.terminalHash === undefined)
  )
    fail("terminalSeq and terminalHash must appear together when present");
  if (
    r.terminalSeq !== undefined &&
    (typeof r.terminalSeq !== "number" ||
      !Number.isSafeInteger(r.terminalSeq) ||
      r.terminalSeq < 0)
  )
    fail("terminalSeq must be a non-negative integer when present");
  if (
    r.terminalHash !== undefined &&
    (typeof r.terminalHash !== "string" || r.terminalHash.length === 0)
  )
    fail("terminalHash must be a non-empty string when present");
}

/**
 * Render the report as JSON for programmatic consumers — the
 * machine-readable counterpart to {@link renderReportCsv} for callers that
 * feed the report to a bookkeeping API or a database instead of a CSV
 * import. The output is `JSON.stringify` of the report itself, so it
 * carries exactly the {@link SettlementReport} fields (escrowId, outcome,
 * releasePath when present, `settlementRef` when present, `refundRef`
 * when present, deposit breakdown, settlement when present,
 * splitSettlement when present,
 * partialSettlement and remaining when present, the four party ledgers,
 * totals, balanced flag, and audit window) with no field added, renamed,
 * or dropped.
 *
 * The one deliberate difference from CSV: amounts stay JSON numbers, not
 * two-decimal strings. A consumer parsing this output gets `10098.5`, not
 * `"10098.50"` — re-stringifying a CSV row would lose that distinction
 * and break the moment a field is added. Optional fields that are
 * `undefined` are omitted by `JSON.stringify` itself, as usual; a report
 * that fails the shape check throws instead of serializing (see
 * `assertReportShape`), so a malformed object never becomes a
 * plausible-looking JSON document.
 *
 * Pure: the report is only read, never mutated.
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportJsonOptions}, the same `auditKey` shape the
 * keyed audit hash chain takes) and the report is wrapped in an
 * HMAC-SHA256 envelope instead — `{ v: 1, report, mac }`, where `mac`
 * is the hex digest over the canonical JSON of the report (keys sorted
 * recursively, so a reordered document still carries the same MAC, and
 * rendering the same report twice is byte-identical). The envelope's
 * `report` is the canonical-order copy of the report, so the keyed
 * text is deterministic regardless of the caller's key order. The key
 * is a non-empty string or `Buffer` and is never written into the
 * text; an empty or mistyped key is a configuration error, thrown
 * before anything is rendered. Without `auditKey` the plain form above
 * is rendered, exactly as before. This is the single-report mirror of
 * the keyed summary JSON (`renderSettlementReportsSummaryJson`,
 * backlog #1634), and the per-report batch audit chain
 * (`settlementReportsBatchAuditKey`) is a different layer: that one
 * chains the individual reports, this one MACs the report document
 * itself.
 */
export function renderReportJson(
  report: SettlementReport,
  opts?: SettlementReportJsonOptions,
): string {
  const key = opts?.auditKey;
  if (key === undefined) {
    assertReportShape(report);
    return JSON.stringify(report);
  }
  assertReportMacKey(key, "cannot render settlement report JSON");
  assertReportShape(report);
  // `JSON.parse(JSON.stringify(...))` drops explicit `undefined`
  // fields the way the plain renderer does, so a report the plain
  // form accepts never fails canonicalization here; the canonical
  // string is then the MAC input and the envelope payload is its
  // parsed form, so the keyed text is deterministic regardless of
  // the caller's key order.
  const canonical = canonicalJsonForSettlementReports(
    JSON.parse(JSON.stringify(report)) as unknown,
  );
  const keyed: KeyedSettlementReportJson = {
    v: 1,
    report: JSON.parse(canonical) as SettlementReport,
    mac: computeSettlementReportMac(JSON.parse(canonical) as unknown, key),
  };
  return JSON.stringify(keyed);
}

/**
 * Parse a {@link SettlementReport} back from JSON — the inverse of
 * {@link renderReportJson}, for the receiving end of the API/storage hop:
 * a caller that stored a report with `renderReportJson` gets a typed
 * report back without hand-writing a parser for each field.
 *
 * The check is exactly the shape check `renderReportJson` applies, in the
 * other direction: unparseable text, a JSON value that is not a report
 * object, an empty `escrowId`, an illegal `outcome`, an empty `parties`
 * array, an unknown party role, or a non-finite money figure (including
 * `null`, which is what a non-finite figure becomes after a plain
 * `JSON.stringify`, and `1e999`, which `JSON.parse` reads as `Infinity`)
 * all throw `cannot parse settlement report JSON: …` instead of returning
 * a plausible-looking half-report. A parsed report re-renders
 * byte-identically through `renderReportJson`.
 *
 * Honest limit, shared with `renderReportJson`: this is structural
 * validation only. Importing a report does not re-verify the audit chain
 * it claims to summarize — a hand-built document with internally
 * consistent fields passes, just as it would serialize. Chain
 * verification still belongs to `verifyHistoryChain` over the escrow's own
 * history, not to this import.
 *
 * Honest limit, shared with `renderReportJson`: this is structural
 * validation only. Importing a report does not re-verify the audit chain
 * it claims to summarize — a hand-built document with internally
 * consistent fields passes, just as it would serialize. Chain
 * verification still belongs to `verifyHistoryChain` over the escrow's own
 * history, not to this import.
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportJsonOptions}, the same `auditKey` shape the
 * keyed audit hash chain takes) and the input must be the keyed
 * envelope `renderReportJson` writes with the same key —
 * `{ v: 1, report, mac }`. The envelope is checked before any report
 * parsing (exactly the three fields, `v` exactly `1`, `mac` a
 * 64-character lowercase hex string), the MAC is compared in constant
 * time against the HMAC-SHA256 of the canonical JSON of the enclosed
 * report, and only then is the enclosed report run through the shape
 * check above — so a correctly-signed but malformed report still
 * reports a shape error, never a silent accept. A wrong key, a missing
 * key, a tampered report or MAC, a non-`1` version, or any extra
 * envelope field (including a smuggled key) all throw
 * `cannot parse settlement report JSON: …`. The two forms never accept
 * each other: a keyed document parsed without a key fails the shape
 * check on its envelope fields, and a plain document parsed with a key
 * fails the envelope check — a signed import cannot silently downgrade
 * to the unkeyed form. The MAC authenticates the document; it does not
 * re-verify the audit history the report claims to summarize. A report
 * figure that cannot be canonicalized (notably a non-finite number,
 * which `JSON.parse` reads from `1e999`) can never carry a valid MAC,
 * so it reports as a MAC mismatch rather than leaking a
 * canonicalization error.
 *
 * Pure: the input string is only read, never mutated, and the returned
 * report is a fresh object graph (a second parse of the same text yields
 * an independent copy).
 */
export function parseSettlementReportJson(
  text: string,
  opts?: SettlementReportJsonOptions,
): SettlementReport {
  const key = opts?.auditKey;
  if (key === undefined) {
    if (typeof text !== "string")
      throw new Error("cannot parse settlement report JSON: input must be a JSON string");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(
        `cannot parse settlement report JSON: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    assertReportShape(parsed, "cannot parse settlement report JSON");
    return parsed;
  }
  assertReportMacKey(key, "cannot parse settlement report JSON");
  if (typeof text !== "string")
    throw new Error("cannot parse settlement report JSON: input must be a JSON string");
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `cannot parse settlement report JSON: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const fail = (reason: string): never => {
    throw new Error(`cannot parse settlement report JSON: ${reason}`);
  };
  if (!isRecord(envelope)) {
    fail("keyed report envelope must be an object");
  }
  // TS does not narrow on the `never`-returning arrow `fail()` above
  // (same quirk `assertSettlementReportResultEnvelope` works around),
  // so the record is cast explicitly.
  const env = envelope as Record<string, unknown>;
  for (const field of KEYED_REPORT_ENVELOPE_FIELDS) {
    if (!(field in env)) {
      fail(`keyed report envelope is missing field ${JSON.stringify(field)}`);
    }
  }
  for (const field of Object.keys(env)) {
    if (!(KEYED_REPORT_ENVELOPE_FIELDS as readonly string[]).includes(field)) {
      fail(`keyed report envelope has unknown field ${JSON.stringify(field)}`);
    }
  }
  if (env.v !== 1) {
    fail(`unsupported keyed report version ${JSON.stringify(env.v)}`);
  }
  if (typeof env.mac !== "string" || !REPORT_MAC_HEX.test(env.mac)) {
    // Direct `throw` here, not the `fail()` arrow: TS does not narrow
    // `env.mac` to `string` across a `never`-returning arrow call, and
    // the constant-time comparison below needs a `string`.
    throw new Error(
      "cannot parse settlement report JSON: keyed report envelope mac must be a 64-character lowercase hex string",
    );
  }
  let expectedMac: string;
  try {
    expectedMac = computeSettlementReportMac(env.report, key);
  } catch {
    // A report that cannot be canonicalized (a non-finite figure)
    // can never carry a valid MAC. Direct `throw` here, not the
    // `fail()` arrow: TS does not narrow the definite assignment of
    // `expectedMac` across a `never`-returning arrow call.
    throw new Error("cannot parse settlement report JSON: mac mismatch");
  }
  if (!constantTimeReportMacEqual(expectedMac, env.mac)) {
    fail("mac mismatch");
  }
  assertReportShape(env.report, "cannot parse settlement report JSON");
  return env.report;
}

/**
 * The keyed (MAC-authenticated) form of a settlement report as
 * rendered by {@link renderReportJson} with an `auditKey`: the report
 * plus a version tag and an HMAC-SHA256 hex digest over the canonical
 * JSON of the report. The shape mirrors the sibling signed-snapshot
 * envelopes and the keyed summary JSON
 * (`KeyedSettlementReportsSummaryJson`): `{ v: 1, <payload>, mac }`,
 * with the version outside the MAC coverage and the key never in the
 * text.
 */
export interface KeyedSettlementReportJson {
  v: 1;
  report: SettlementReport;
  mac: string;
}

/**
 * Options for the keyed form of {@link renderReportJson} /
 * {@link parseSettlementReportJson}: the same `auditKey` shape the
 * keyed audit hash chain takes (`EscrowOptions.auditKey`), so a
 * caller already holding the report's audit key reuses it here.
 * Omit the whole options object (or the key) for the plain form.
 */
export interface SettlementReportJsonOptions {
  /**
   * Key for the HMAC-SHA256 envelope MAC: a non-empty string or
   * Buffer. Never written into the rendered text.
   */
  auditKey?: AuditKey;
}

/** The envelope fields, in the order they are written. */
const KEYED_REPORT_ENVELOPE_FIELDS = ["v", "report", "mac"] as const;

/** A hex HMAC-SHA256 digest: exactly 64 lowercase hex characters. */
const REPORT_MAC_HEX = /^[0-9a-f]{64}$/;

/**
 * Validate a report-MAC key: it must be a non-empty string or
 * Buffer (mirrors the hash-chain `assertAuditKey` fail-fast style in
 * `src/stateMachine.ts` — an empty key would silently provide no MAC
 * security at all, so it is a caller configuration error, never a
 * verification result).
 */
function assertReportMacKey(
  key: unknown,
  tag: string,
): asserts key is AuditKey {
  if (typeof key !== "string" && !Buffer.isBuffer(key)) {
    throw new Error(
      `${tag}: auditKey must be a non-empty string or Buffer, got ${typeof key}`,
    );
  }
  if (key.length === 0) {
    throw new Error(
      `${tag}: auditKey must not be empty (an empty key provides no MAC security)`,
    );
  }
}

/**
 * HMAC-SHA256 (hex) over the canonical JSON of a report, with the
 * key as raw bytes — a string key and a `Buffer` holding the same
 * bytes produce the same MAC, so the two key shapes are
 * interchangeable on both sides of the envelope. The canonical form
 * sorts object keys recursively (see
 * {@link canonicalJsonForSettlementReports}), so a JSON round-trip
 * that reorders keys still verifies against the same MAC.
 */
function computeSettlementReportMac(
  report: unknown,
  key: AuditKey,
): string {
  return createHmac("sha256", key)
    .update(canonicalJsonForSettlementReports(report), "utf8")
    .digest("hex");
}

/**
 * Compare a report MAC in constant time.
 *
 * `timingSafeEqual` throws on length mismatch, and the envelope
 * check only requires `mac` to be a 64-character lowercase hex
 * string — so guard the decoded length first: a forged or truncated
 * digest is a mismatch, never a throw. Mirrors the comparison
 * discipline in the keyed hash chain (`src/stateMachine.ts`) and
 * `verifySettlementWebhook` (`src/webhooks.ts`).
 */
function constantTimeReportMacEqual(
  expected: string,
  actual: string,
): boolean {
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(actual, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Canonical JSON for one NDJSON line: object keys sorted recursively,
 * array order preserved, primitives via `JSON.stringify`. A non-JSON
 * value (notably `undefined`, which `JSON.stringify` would silently
 * drop, and a non-finite number, which it would silently turn into
 * `null`) throws instead of being silently normalized — a line whose
 * bytes were silently altered would defeat the byte-stability the
 * NDJSON transport promises (export → import → export yields the
 * identical string). Same semantics as the quorum signed snapshot's
 * canonical form.
 */
function canonicalJsonForSettlementReports(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(
        "cannot render settlement reports as NDJSON: cannot canonicalize a non-finite number",
      );
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJsonForSettlementReports(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJsonForSettlementReports(record[key])}`,
      )
      .join(",")}}`;
  }
  throw new Error(
    `cannot render settlement reports as NDJSON: cannot canonicalize a non-JSON value of type ${typeof value}`,
  );
}

/**
 * Envelope fields of one {@link SettlementReportResult} line: exactly
 * `escrowId` plus exactly one of `report` / `error`. Anything else is
 * a caller bug or a tampered line, never a result this library minted.
 */
const SETTLEMENT_REPORT_RESULT_FIELDS: ReadonlySet<string> = new Set([
  "escrowId",
  "report",
  "error",
]);

/**
 * Validate one batch-result envelope: a record with only the
 * {@link SETTLEMENT_REPORT_RESULT_FIELDS} keys, a non-empty
 * `escrowId` under the same cap the report builder enforces, exactly
 * one of `report` / `error`, and — for a failure entry — a non-empty
 * string `error` (the caught error's message, as
 * {@link buildSettlementReports} records it). Every failure throws
 * `<prefix>: …`. No assertion signature: callers keep their own
 * (narrower) parameter types. The report payload itself is checked by
 * {@link assertReportShape} / {@link assertReportLedgerArithmetic},
 * not here.
 */
function assertSettlementReportResultEnvelope(
  result: unknown,
  prefix: string,
): asserts result is SettlementReportResult {
  const fail = (reason: string): never => {
    throw new Error(`${prefix}: ${reason}`);
  };
  if (!isRecord(result)) {
    fail(
      `result must be an object { escrowId, report } or { escrowId, error }, got ${result === null ? "null" : Array.isArray(result) ? "array" : typeof result}`,
    );
  }
  // TS 7.0.2 does not narrow on the `never`-returning arrow `fail()`
  // above (same quirk the keyed-summary work in dataquest hit), so
  // the record is cast explicitly, as `assertReportShape` does.
  const r = result as Record<string, unknown>;
  assertKnownReportFields(prefix, r, SETTLEMENT_REPORT_RESULT_FIELDS);
  // Direct `throw` here, not the `fail()` arrow: TS 7.0.2 does not
  // narrow `unknown` across a `never`-returning arrow call, so the
  // length check below would not see `escrowId` as a string.
  const escrowId: unknown = r.escrowId;
  if (typeof escrowId !== "string" || escrowId.length === 0) {
    throw new Error(`${prefix}: escrowId must be a non-empty string`);
  }
  if (escrowId.length > MAX_ESCROW_ID_LENGTH) {
    throw new Error(
      `${prefix}: escrowId must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${escrowId.length}`,
    );
  }
  const hasReport = r.report !== undefined;
  const hasError = r.error !== undefined;
  if (hasReport === hasError)
    fail("result must carry exactly one of report or error");
  const error: unknown = r.error;
  if (hasError && (typeof error !== "string" || error.length === 0)) {
    throw new Error(
      `${prefix}: error must be a non-empty string when present`,
    );
  }
}

/**
 * Recompute the ledger arithmetic a {@link SettlementReport} carries
 * and fail closed when the carried figures disagree with the
 * recomputation: every party `net` must equal its `inflow − outflow`
 * at cent precision, and `totalInflow` / `totalOutflow` must equal the
 * sums over the party ledgers at cent precision. Every figure the
 * builder mints satisfies this by construction — `ledger()` rounds
 * `net` from the rounded inflow/outflow, and every branch sets the
 * totals to `round2` of the party sums (the no-tranche refunded /
 * expired early return sets them to the deposit, which is exactly
 * what its four ledgers sum to) — so a report that fails here was
 * hand-built or tampered with, not built by this library.
 *
 * This is deliberately stricter than {@link assertReportShape} (and
 * than `parseSettlementReportJson`, which accepts any structurally
 * consistent report): the NDJSON transport is the batch-audit hop,
 * and a batch file whose ledgers do not add up must fail at the
 * boundary instead of flowing into `summarizeSettlementReports` as
 * plausible-looking totals. It is still structural, not a
 * re-verification of the audit chain — a hand-built report whose
 * ledgers happen to add up still imports, and chain verification
 * still belongs to `verifyHistoryChain` over the escrow's own
 * history. Runs after {@link assertReportShape}, so every field read
 * here is already known to be a finite number.
 *
 * Every failure throws `<prefix>: …`.
 */
function assertReportLedgerArithmetic(
  report: SettlementReport,
  prefix: string,
): void {
  const fail = (reason: string): never => {
    throw new Error(`${prefix}: ${reason}`);
  };
  let inflowSum = 0;
  let outflowSum = 0;
  for (const party of report.parties) {
    if (round2(party.inflow - party.outflow) !== party.net)
      fail(
        `party "${party.party}" net ${party.net} does not match inflow ${party.inflow} - outflow ${party.outflow} (recomputed ${round2(party.inflow - party.outflow)})`,
      );
    inflowSum = round2(inflowSum + party.inflow);
    outflowSum = round2(outflowSum + party.outflow);
  }
  if (inflowSum !== report.totalInflow)
    fail(
      `totalInflow ${report.totalInflow} does not match the sum of party inflows ${inflowSum}`,
    );
  if (outflowSum !== report.totalOutflow)
    fail(
      `totalOutflow ${report.totalOutflow} does not match the sum of party outflows ${outflowSum}`,
    );
}

/**
 * Export a batch of settlement-report results as NDJSON: one canonical
 * JSON object per line, line order = batch order — the "one report per
 * line" counterpart to the history NDJSON (`historyToNdjson` /
 * `historyFromNdjson`), for shipping a whole day-end batch to a log
 * pipeline or an auditor instead of one report at a time. A success
 * entry is `{ escrowId, report }`, a failure entry is
 * `{ escrowId, error }` — exactly the
 * {@link SettlementReportResult} shape {@link buildSettlementReports}
 * returns, so a batch built by the library exports without reshaping.
 *
 * Each line is canonical JSON (object keys sorted recursively), so the
 * export is byte-stable: export → import → export yields the identical
 * string, whatever key order the caller's objects happened to carry.
 * Every line ends with `\n`, including the last one. An empty batch
 * exports to the empty string, the same rule the history NDJSON uses
 * for an empty history.
 *
 * Before serializing, every entry is validated: the envelope by
 * {@link assertSettlementReportResultEnvelope} and a success entry's
 * report by {@link assertReportShape} plus the ledger-arithmetic
 * recomputation — a malformed or internally inconsistent report
 * throws `cannot render settlement reports as NDJSON: …` instead of
 * producing a file the import would refuse. The input batch is only
 * read, never mutated, and the caller keeps its own key order: the
 * canonical form is computed per line, not by reordering the input.
 *
 * Keyed mode: pass `{ auditKey }` ({@link SettlementReportsNdjsonOptions},
 * the same `auditKey` shape the keyed audit hash chain takes) and each
 * line is wrapped in an HMAC-SHA256 envelope instead —
 * `{ v: 1, escrowId, report, mac }` for a success entry,
 * `{ v: 1, escrowId, error, mac }` for a failure entry — where `mac`
 * is the hex digest over the canonical JSON of the line without the
 * `mac` field, so the version, the envelope `escrowId`, and the
 * payload are all MAC-covered and rendering the same batch twice is
 * byte-identical. The key is a non-empty string or `Buffer` and is
 * never written into the text; an empty or mistyped key is a
 * configuration error, thrown before anything is rendered. An empty
 * batch still exports to the empty string. Without `auditKey` the
 * plain form above is rendered, exactly as before. This closes the
 * last report exit without a keyed form: the single report
 * ({@link renderReportJson}) and the batch summary
 * (`renderSettlementReportsSummaryJson`) already MAC their documents,
 * and the per-report batch audit chain
 * (`settlementReportsBatchAuditKey`) is a different layer — that one
 * chains the individual reports, this one MACs each NDJSON line.
 */
export function settlementReportsToNdjson(
  results: readonly SettlementReportResult[],
  opts?: SettlementReportsNdjsonOptions,
): string {
  const key = opts?.auditKey;
  if (key !== undefined) {
    assertReportMacKey(key, "cannot render settlement reports as NDJSON");
  }
  assertBatchArray("settlementReportsToNdjson", "results", results);
  if (results.length === 0) return "";
  const lines: string[] = [];
  for (const result of results) {
    assertSettlementReportResultEnvelope(
      result,
      "cannot render settlement reports as NDJSON",
    );
    if (result.report !== undefined) {
      assertReportShape(
        result.report,
        "cannot render settlement reports as NDJSON",
      );
      assertReportLedgerArithmetic(
        result.report,
        "cannot render settlement reports as NDJSON",
      );
    }
    if (key === undefined) {
      lines.push(canonicalJsonForSettlementReports(result));
    } else {
      const unsigned =
        result.report !== undefined
          ? { v: 1, escrowId: result.escrowId, report: result.report }
          : { v: 1, escrowId: result.escrowId, error: result.error };
      lines.push(
        canonicalJsonForSettlementReports({
          ...unsigned,
          mac: computeSettlementReportMac(unsigned, key),
        }),
      );
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * Options for the keyed form of {@link settlementReportsToNdjson} /
 * {@link settlementReportsFromNdjson}: the same `auditKey` shape the
 * keyed audit hash chain takes (`EscrowOptions.auditKey`), so a
 * caller already holding the batch's audit key reuses it here.
 * Omit the whole options object (or the key) for the plain form.
 */
export interface SettlementReportsNdjsonOptions {
  /**
   * Key for the per-line HMAC-SHA256 envelope MAC: a non-empty
   * string or Buffer. Never written into the rendered text.
   */
  auditKey?: AuditKey;
}

/** The keyed NDJSON line fields: the plain result envelope plus `v` and `mac`. */
const KEYED_NDJSON_LINE_FIELDS: ReadonlySet<string> = new Set([
  "v",
  "escrowId",
  "report",
  "error",
  "mac",
]);

/**
 * Verify one keyed NDJSON line and return the plain
 * {@link SettlementReportResult} it carries: the envelope shape first
 * (only the {@link KEYED_NDJSON_LINE_FIELDS} keys, `v` exactly `1`,
 * `mac` a 64-character lowercase hex string), then the MAC in
 * constant time over the canonical JSON of the line without `mac`,
 * and only then is the stripped result handed to the caller's
 * envelope / shape / arithmetic checks — so a correctly-signed but
 * malformed line still reports those errors, never a silent accept.
 * A line that cannot be canonicalized (a non-finite figure, which
 * `JSON.parse` reads from `1e999`) can never carry a valid MAC, so
 * it reports as a MAC mismatch. Every failure throws `<prefix>: …`.
 */
function unwrapKeyedNdjsonLine(
  value: unknown,
  prefix: string,
  key: AuditKey,
): unknown {
  if (!isRecord(value)) {
    throw new Error(`${prefix}: keyed line must be an object`);
  }
  const line = value as Record<string, unknown>;
  assertKnownReportFields(prefix, line, KEYED_NDJSON_LINE_FIELDS);
  for (const field of ["v", "escrowId", "mac"]) {
    if (!(field in line)) {
      throw new Error(
        `${prefix}: keyed line is missing field ${JSON.stringify(field)}`,
      );
    }
  }
  if (line.v !== 1) {
    throw new Error(
      `${prefix}: unsupported keyed line version ${JSON.stringify(line.v)}`,
    );
  }
  if (typeof line.mac !== "string" || !REPORT_MAC_HEX.test(line.mac)) {
    throw new Error(
      `${prefix}: keyed line mac must be a 64-character lowercase hex string`,
    );
  }
  const unsigned: Record<string, unknown> = {
    v: line.v,
    escrowId: line.escrowId,
  };
  if (line.report !== undefined) unsigned.report = line.report;
  if (line.error !== undefined) unsigned.error = line.error;
  let expectedMac: string;
  try {
    expectedMac = computeSettlementReportMac(unsigned, key);
  } catch {
    throw new Error(`${prefix}: mac mismatch`);
  }
  if (!constantTimeReportMacEqual(expectedMac, line.mac)) {
    throw new Error(`${prefix}: mac mismatch`);
  }
  const result: Record<string, unknown> = { escrowId: line.escrowId };
  if (line.report !== undefined) result.report = line.report;
  if (line.error !== undefined) result.error = line.error;
  return result;
}

/**
 * Parse NDJSON text back into a batch of settlement-report results —
 * the inverse of {@link settlementReportsToNdjson}, for the receiving
 * end of the batch-audit hop: an auditor that received a day-end file
 * gets the typed results back without hand-writing a parser per line.
 *
 * Strict in the same way the history NDJSON import is:
 *  - empty or whitespace-only input throws — unlike an empty batch
 *    *value*, an empty NDJSON *document* is a truncated or missing
 *    file, not a file of zero reports (same choice as
 *    `historyFromNdjson`);
 *  - a line that is not valid JSON throws naming its 1-based physical
 *    line number (`invalid ndjson: line 7: not valid JSON`);
 *  - each parsed line is envelope-checked (unknown fields, a missing
 *    or overlong `escrowId`, both or neither of `report` / `error`,
 *    a non-string `error`) and a success line's report goes through
 *    the same {@link assertReportShape} the JSON renderer applies
 *    plus the ledger-arithmetic recomputation — a tampered amount
 *    (a party figure or a total that no longer adds up) throws
 *    `invalid ndjson: line N: …` instead of being repaired;
 *  - a repeated `escrowId` throws naming the line — a batch never
 *    contains two reports for one escrow (the batch builder and the
 *    summarizer both fail closed on duplicates), so a duplicated
 *    line would double-count in summaries;
 *  - a success line's envelope `escrowId` must match the report's
 *    own `escrowId` — a line whose envelope names one escrow and
 *    whose report names another throws
 *    `invalid ndjson: line N: envelope escrowId "A" does not match
 *    report escrowId "B"` instead of filing the figures under the
 *    wrong escrow; a failure entry carries no report, so it is
 *    unaffected;
 *  - CRLF input is accepted: a trailing `\r` is stripped from each
 *    line before parsing. Blank lines are skipped, and line numbers
 *    always count physical lines.
 *
 * Honest limit, shared with `parseSettlementReportJson`: this is
 * structural validation plus ledger-arithmetic recomputation only.
 * Importing a report does not re-verify the audit chain it claims to
 * summarize — a hand-built document whose ledgers happen to add up
 * still parses — and chain verification still belongs to
 * `verifyHistoryChain` over the escrow's own history, not to this
 * import. The import does additionally cross-check the envelope
 * `escrowId` against the report's own `escrowId` (in
 * `settlementReportsFromNdjson`, after the recomputation): a line
 * whose envelope names one escrow and whose report names another is
 * rejected at the boundary instead of being filed under the wrong
 * escrow (the dataquest side gained the same check in backlog
 * #1651).
 *
 * Keyed mode: pass `{ auditKey }` ({@link SettlementReportsNdjsonOptions},
 * the same `auditKey` shape the keyed audit hash chain takes) and
 * every line must be the keyed envelope
 * {@link settlementReportsToNdjson} writes with the same key —
 * `{ v: 1, escrowId, report|error, mac }`. Each line's envelope is
 * checked before any result parsing (only the envelope fields, `v`
 * exactly `1`, `mac` a 64-character lowercase hex string), the MAC
 * is compared in constant time against the HMAC-SHA256 of the
 * canonical JSON of the line without `mac`, and only then does the
 * stripped result go through the envelope / shape / arithmetic /
 * duplicate / `escrowId` cross-checks above — so a correctly-signed
 * but malformed line still reports those errors, never a silent
 * accept. A wrong key, a missing key, a tampered amount, `error`,
 * `escrowId`, version, or MAC, or any extra line field (including a
 * smuggled key) all throw `invalid ndjson: line N: …`. The two
 * forms never accept each other: a keyed line parsed without a key
 * fails the plain envelope check on its `v` / `mac` fields, and a
 * plain line parsed with a key fails the keyed envelope check — a
 * signed import cannot silently downgrade to the unkeyed form. An
 * empty document still throws, keyed or not: an empty batch exports
 * to the empty string, but an empty document on import is a
 * truncated or missing file, not a file of zero reports. The MAC
 * authenticates each line; it does not re-verify the audit
 * histories the reports claim to summarize, and it carries no
 * expiry.
 *
 * Pure: the input string is only read, never mutated, and the
 * returned results are fresh objects (a second parse of the same
 * text yields independent copies).
 */
export function settlementReportsFromNdjson(
  text: string,
  opts?: SettlementReportsNdjsonOptions,
): SettlementReportResult[] {
  const key = opts?.auditKey;
  if (key !== undefined) {
    assertReportMacKey(key, "invalid ndjson");
  }
  if (typeof text !== "string") {
    throw new Error("invalid ndjson: input must be a string");
  }
  const values: unknown[] = [];
  const lineOf: number[] = []; // lineOf[entryIndex] = 1-based line number
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine === undefined) continue;
    const line = rawLine.replace(/\r$/, "").trim();
    if (line === "") continue;
    try {
      values.push(JSON.parse(line));
    } catch {
      throw new Error(`invalid ndjson: line ${i + 1}: not valid JSON`);
    }
    lineOf.push(i + 1);
  }
  if (values.length === 0) {
    throw new Error(
      "invalid ndjson: input is empty (no settlement reports)",
    );
  }
  const seen = new Set<string>();
  const results: SettlementReportResult[] = [];
  for (let i = 0; i < values.length; i++) {
    const lineNo = lineOf[i] ?? i + 1;
    const prefix = `invalid ndjson: line ${lineNo}`;
    const value =
      key === undefined
        ? values[i]
        : unwrapKeyedNdjsonLine(values[i], prefix, key);
    assertSettlementReportResultEnvelope(value, prefix);
    const result = value as SettlementReportResult;
    if (seen.has(result.escrowId)) {
      throw new Error(
        `${prefix}: duplicate escrowId ${JSON.stringify(result.escrowId)} in batch: escrowIds must be unique within a batch (a repeated escrow would produce two identical reports and double-count in summaries)`,
      );
    }
    seen.add(result.escrowId);
    if (result.report !== undefined) {
      assertReportShape(result.report, prefix);
      assertReportLedgerArithmetic(result.report, prefix);
      if (result.report.escrowId !== result.escrowId) {
        throw new Error(
          `${prefix}: envelope escrowId ${JSON.stringify(result.escrowId)} does not match report escrowId ${JSON.stringify(result.report.escrowId)}`,
        );
      }
    }
    results.push(result);
  }
  return results;
}

/**
 * Render the report as plain human-readable text.
 *
 * Before rendering, the report is shape-checked with the same
 * {@link assertReportShape} the JSON renderer applies (see below):
 * a non-object report, an empty `escrowId`, an illegal `outcome`, an
 * empty `parties` array, an unknown party role, or a non-finite money
 * figure throws `cannot render settlement report: …` instead of
 * failing on the first field access with a bare `TypeError` — the
 * same named-error contract the CSV and JSON renderers already
 * keep, so all three exits reject a malformed report the same way.
 *
 * Pure: the report is only read, never mutated.
 */
export function renderReport(report: SettlementReport): string {
  assertReportShape(report, "cannot render settlement report");
  const d = report.deposit;
  const lines: string[] = [
    `Escrow settlement report — ${report.escrowId}`,
    `Outcome: ${report.outcome}${report.releasePath ? ` (via ${report.releasePath})` : ""}`,
    ...(report.currency !== undefined ? [`Currency: ${report.currency}`] : []),
    ...(report.settlementRef !== undefined
      ? [`Settlement ref: ${report.settlementRef}`]
      : []),
    ...(report.refundRef !== undefined
      ? [`Refund ref: ${report.refundRef}`]
      : []),
    `Deposit: ${money(d.deposit)} (pool ${money(d.creatorPool)} + base ${money(d.baseFee)}×${d.complexityMultiplier} − loyalty ${money(d.loyaltyDiscount)} + oracle ${money(d.oracleFee)})`,
    "",
    "Party".padEnd(30) + "Inflow".padStart(14) + "Outflow".padStart(14) + "Net".padStart(14),
    "-".repeat(72),
  ];
  for (const p of report.parties) {
    lines.push(
      p.label.padEnd(30) +
        money(p.inflow).padStart(14) +
        money(p.outflow).padStart(14) +
        money(p.net).padStart(14),
    );
  }
  lines.push(
    "",
    `Totals: inflow ${money(report.totalInflow)} = outflow ${money(report.totalOutflow)} — ${report.balanced ? "balanced ✓" : "UNBALANCED ✗"}`,
    `Audit: ${report.eventCount} events${report.firstEventAt ? `, ${report.firstEventAt} → ${report.lastEventAt}` : ""}`,
  );
  if (report.outcome === "released") {
    lines.push(
      "Note: oracle fee is bundled into the deposit (off-chain reproduction, no on-chain payout attributed).",
    );
  }
  if (report.outcome === "partially-released" && report.partialSettlement !== undefined) {
    const p = report.partialSettlement;
    lines.push(
      `Partial release: ${money(p.released)} of ${money(report.deposit.deposit)} released (fee ${money(p.proFee)}, net ${money(p.net)}), ${money(p.remaining)} remains locked.`,
    );
  }
  if (report.outcome === "split" && report.splitSettlement !== undefined) {
    const s = report.splitSettlement;
    lines.push(
      `Arbitrated split: ${money(s.gross)} divided ${money(s.creator)} to the creator / ${money(s.sponsor)} to the sponsor (fee ${money(s.proFee)} on the creator leg, net ${money(s.creatorNet)}), nothing remains locked.`,
    );
  }
  return lines.join("\n");
}

/**
 * The settlement-reports summary as carried by
 * {@link renderSettlementReportsSummaryCsv} — the whole
 * {@link SettlementReportsSummary}, nothing less. Unlike
 * {@link SettlementReportCsv}, which is a subset of its report (the CSV
 * drops the deposit breakdown, settlement parameters, and audit
 * window), the summary CSV carries every field, so a parsed value is
 * the full summary and re-renders byte-identically; no field is ever
 * invented on import.
 */
export type SettlementReportsSummaryCsv = SettlementReportsSummary;

/**
 * Canonical field order for the summary CSV: the header names every
 * column, and every row carries the columns its section owns, leaving
 * the rest empty — so a hand-built file cannot smuggle a value into a
 * column its row does not own. Column meanings are uniform across
 * rows: `count` is the row's own entry count (an outcome's report
 * count, a currency bucket's report count); `total` / `reports` /
 * `errors` are the batch totals and appear only on the `summary` row;
 * the four money columns are cent sums for the row's scope (the batch
 * on the `summary` row, one currency's reports on a `currency` row,
 * one party's summed ledger on a `party` row); `net` is
 * `inflow − outflow` on a `party` row; `balanced` is `true`/`false`
 * on the `summary` row only.
 */
const SUMMARY_CSV_HEADER =
  "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced";

/** Outcome counts appear in this fixed order in the summary CSV. */
const SUMMARY_OUTCOME_ORDER: SettlementOutcome[] = [
  "released",
  "refunded",
  "expired",
  "split",
  "partially-released",
];

/** Party rows appear in this canonical role order in the summary CSV. */
const SUMMARY_PARTY_ORDER: PartyRole[] = [
  "sponsor",
  "creator",
  "platform",
  "referrer",
];

/**
 * Canonical integer text for the summary CSV's counts: `0`, or a
 * positive integer with no leading zeros. Anything else — `5.0`,
 * `1e3`, `007`, `-0`, `+5`, ` 5`, a negative count — is rejected, so
 * a parsed summary re-renders byte-identically instead of silently
 * normalizing the spelling a caller wrote.
 */
const SUMMARY_CSV_INTEGER = /^(0|[1-9]\d*)$/;

function parseSummaryCsvInteger(
  // `string | undefined`: a missing cell (a short row) is rejected by
  // the integer regex below exactly like any other malformed count —
  // the parameter type only says so, the runtime check is unchanged.
  value: string | undefined,
  where: string,
): number {
  if (!SUMMARY_CSV_INTEGER.test(value ?? "")) {
    throw new Error(
      `cannot parse settlement reports summary CSV: ${where} must be a canonical non-negative integer, got ${JSON.stringify(value)}`,
    );
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(
      `cannot parse settlement reports summary CSV: ${where} must be a safe integer, got ${JSON.stringify(value)}`,
    );
  }
  return n;
}

/**
 * Validate the structural shape of a settlement-reports summary
 * before it is serialized (or after it is parsed back). This is a
 * shape check, not a re-derivation of the accounting: the figures are
 * trusted as the caller's (normally {@link summarizeSettlementReports}'s
 * output), but a value that is not a summary at all — or a money
 * figure that is not a finite cent-exact number — must fail loudly
 * here rather than silently degrading in transit. `JSON.stringify`
 * turns `Infinity`/`NaN` into `null` without complaint, so a
 * non-finite figure would otherwise leave this function as a
 * plausible-looking `null` and corrupt a downstream import. Counts
 * must be safe integers — `JSON.stringify` and `Number` both lose
 * precision past `Number.MAX_SAFE_INTEGER`, so an unsafe count would
 * round-trip to a different number and break the `parse(render(s)) ===
 * s` identity the renderers promise. Unknown or missing fields fail
 * closed: a summary with a field the renderers never write is not a
 * summary this library can carry, and a missing field would render as
 * an empty column. Every failure throws `<prefix>: …`, where the
 * prefix names the direction, so a failure's origin is unambiguous.
 */
function assertSettlementReportsSummaryShape(
  summary: unknown,
  prefix: string,
): asserts summary is SettlementReportsSummary {
  const fail = (reason: string): never => {
    throw new Error(`${prefix}: ${reason}`);
  };
  if (
    typeof summary !== "object" ||
    summary === null ||
    Array.isArray(summary)
  )
    fail("summary must be a SettlementReportsSummary object");
  const s = summary as Record<string, unknown>;
  const topLevelFields = [
    "total",
    "reports",
    "errors",
    "outcomes",
    "totalDeposit",
    "totalInflow",
    "totalOutflow",
    "totalRemaining",
    "parties",
    "byCurrency",
    "balanced",
  ] as const;
  for (const field of topLevelFields) {
    if (!(field in s)) fail(`missing field ${JSON.stringify(field)}`);
  }
  for (const key of Object.keys(s)) {
    if (!(topLevelFields as readonly string[]).includes(key))
      fail(`unknown field ${JSON.stringify(key)}`);
  }
  const show = (value: unknown): string =>
    typeof value === "number" ? String(value) : JSON.stringify(value);
  for (const field of ["total", "reports", "errors"] as const) {
    const value = s[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      fail(
        `${field} must be a non-negative safe integer, got ${show(value)}`,
      );
  }
  if (
    typeof s.outcomes !== "object" ||
    s.outcomes === null ||
    Array.isArray(s.outcomes)
  )
    fail("outcomes must be an object");
  const outcomes = s.outcomes as Record<string, unknown>;
  for (const outcome of SUMMARY_OUTCOME_ORDER) {
    if (!(outcome in outcomes))
      fail(`missing outcomes field ${JSON.stringify(outcome)}`);
  }
  for (const key of Object.keys(outcomes)) {
    if (!(SUMMARY_OUTCOME_ORDER as readonly string[]).includes(key))
      fail(`unknown outcomes field ${JSON.stringify(key)}`);
    const value = outcomes[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      fail(
        `outcomes.${key} must be a non-negative safe integer, got ${show(value)}`,
      );
  }
  const assertMoney = (
    value: unknown,
    where: string,
    allowNegative: boolean,
  ): void => {
    if (typeof value !== "number" || !Number.isFinite(value))
      fail(`${where} must be a finite number, got ${show(value)}`);
    // The check above established the type; the cast only tells
    // TypeScript what the runtime check established (a never-returning
    // helper call does not narrow here).
    const n = value as number;
    if (round2(n) !== n)
      fail(`${where} must be a cent-exact number, got ${show(n)}`);
    if (!allowNegative && n < 0)
      fail(`${where} must not be negative, got ${n}`);
  };
  for (const field of [
    "totalDeposit",
    "totalInflow",
    "totalOutflow",
    "totalRemaining",
  ] as const) {
    assertMoney(s[field], field, false);
  }
  if (!Array.isArray(s.parties) || s.parties.length !== 4)
    fail("parties must be an array of exactly 4 PartyLedger entries");
  const seenRoles = new Set<string>();
  for (const party of s.parties as unknown[]) {
    if (typeof party !== "object" || party === null || Array.isArray(party))
      fail("each party must be a PartyLedger object");
    const p = party as Record<string, unknown>;
    if (
      p.party !== "sponsor" &&
      p.party !== "creator" &&
      p.party !== "platform" &&
      p.party !== "referrer"
    )
      fail("each party.party must be a PartyRole");
    if (seenRoles.has(p.party as string))
      fail(`party role ${JSON.stringify(p.party)} appears more than once`);
    seenRoles.add(p.party as string);
    if (typeof p.label !== "string") fail("each party.label must be a string");
    assertMoney(p.inflow, `parties.${p.party as string}.inflow`, false);
    assertMoney(p.outflow, `parties.${p.party as string}.outflow`, false);
    assertMoney(p.net, `parties.${p.party as string}.net`, true);
  }
  for (const role of SUMMARY_PARTY_ORDER) {
    if (!seenRoles.has(role))
      fail(`missing party entry for role ${JSON.stringify(role)}`);
  }
  if (
    typeof s.byCurrency !== "object" ||
    s.byCurrency === null ||
    Array.isArray(s.byCurrency)
  )
    fail("byCurrency must be an object");
  for (const [code, bucket] of Object.entries(
    s.byCurrency as Record<string, unknown>,
  )) {
    if (
      code !== UNSPECIFIED_SETTLEMENT_CURRENCY &&
      !ISO_4217_ALPHA3.test(code)
    )
      fail(
        `byCurrency key ${JSON.stringify(code)} must be a 3-letter uppercase ISO 4217 code or ${JSON.stringify(UNSPECIFIED_SETTLEMENT_CURRENCY)}`,
      );
    if (typeof bucket !== "object" || bucket === null || Array.isArray(bucket))
      fail(`byCurrency.${code} must be a SettlementCurrencySummary object`);
    const b = bucket as Record<string, unknown>;
    const bucketFields = [
      "reports",
      "totalDeposit",
      "totalInflow",
      "totalOutflow",
      "totalRemaining",
    ] as const;
    for (const field of bucketFields) {
      if (!(field in b))
        fail(`missing field byCurrency.${code}.${field}`);
    }
    for (const key of Object.keys(b)) {
      if (!(bucketFields as readonly string[]).includes(key))
        fail(`unknown field byCurrency.${code}.${key}`);
    }
    if (
      typeof b.reports !== "number" ||
      !Number.isSafeInteger(b.reports) ||
      b.reports < 0
    )
      fail(
        `byCurrency.${code}.reports must be a non-negative safe integer, got ${show(b.reports)}`,
      );
    for (const field of [
      "totalDeposit",
      "totalInflow",
      "totalOutflow",
      "totalRemaining",
    ] as const) {
      assertMoney(b[field], `byCurrency.${code}.${field}`, false);
    }
  }
  if (typeof s.balanced !== "boolean") fail("balanced must be a boolean");
}

/**
 * Validate the self-consistency identities a settlement-reports
 * summary carries — the check that turns a structurally valid object
 * into one the renderers can stand behind. The identities are the
 * ones {@link summarizeSettlementReports} guarantees by construction:
 * `total` is `reports + errors`; the five outcome counts sum to
 * `reports`; the party ledgers sum to the top-level inflow/outflow
 * and each party's `net` is its `inflow − outflow` at cent precision;
 * the currency buckets sum to the top-level totals (report count and
 * all four money figures, `totalRemaining` included). `balanced` is
 * checked only in the direction the summary can prove: a summary
 * claiming `balanced: true` over disagreeing totals is impossible —
 * every successful report being balanced means each report's inflow
 * equals its outflow, so the batch totals must agree — and is
 * rejected; a `balanced: false` over agreeing totals is accepted,
 * because two unbalanced reports could cancel and the summary alone
 * cannot tell. Every failure throws `<prefix>: …`.
 */
function assertSettlementReportsSummaryConsistency(
  summary: SettlementReportsSummary,
  prefix: string,
): void {
  const fail = (reason: string): never => {
    throw new Error(`${prefix}: ${reason}`);
  };
  if (summary.total !== summary.reports + summary.errors) {
    fail(
      `total ${summary.total} does not equal reports ${summary.reports} plus errors ${summary.errors}`,
    );
  }
  const outcomeSum = SUMMARY_OUTCOME_ORDER.reduce(
    (sum, outcome) => sum + summary.outcomes[outcome],
    0,
  );
  if (outcomeSum !== summary.reports) {
    fail(
      `outcome counts sum to ${outcomeSum} but reports is ${summary.reports}`,
    );
  }
  let partyInflow = 0;
  let partyOutflow = 0;
  for (const party of summary.parties) {
    if (party.net !== round2(party.inflow - party.outflow)) {
      fail(
        `party ${party.party} net ${party.net} does not equal inflow ${party.inflow} minus outflow ${party.outflow}`,
      );
    }
    partyInflow = round2(partyInflow + party.inflow);
    partyOutflow = round2(partyOutflow + party.outflow);
  }
  if (partyInflow !== summary.totalInflow) {
    fail(
      `party inflows sum to ${partyInflow} but totalInflow is ${summary.totalInflow}`,
    );
  }
  if (partyOutflow !== summary.totalOutflow) {
    fail(
      `party outflows sum to ${partyOutflow} but totalOutflow is ${summary.totalOutflow}`,
    );
  }
  let bucketReports = 0;
  let bucketDeposit = 0;
  let bucketInflow = 0;
  let bucketOutflow = 0;
  let bucketRemaining = 0;
  for (const bucket of Object.values(summary.byCurrency)) {
    bucketReports += bucket.reports;
    bucketDeposit = round2(bucketDeposit + bucket.totalDeposit);
    bucketInflow = round2(bucketInflow + bucket.totalInflow);
    bucketOutflow = round2(bucketOutflow + bucket.totalOutflow);
    bucketRemaining = round2(bucketRemaining + bucket.totalRemaining);
  }
  if (bucketReports !== summary.reports) {
    fail(
      `currency buckets sum to ${bucketReports} reports but reports is ${summary.reports}`,
    );
  }
  if (bucketDeposit !== summary.totalDeposit) {
    fail(
      `currency buckets sum to totalDeposit ${bucketDeposit} but totalDeposit is ${summary.totalDeposit}`,
    );
  }
  if (bucketInflow !== summary.totalInflow) {
    fail(
      `currency buckets sum to totalInflow ${bucketInflow} but totalInflow is ${summary.totalInflow}`,
    );
  }
  if (bucketOutflow !== summary.totalOutflow) {
    fail(
      `currency buckets sum to totalOutflow ${bucketOutflow} but totalOutflow is ${summary.totalOutflow}`,
    );
  }
  if (bucketRemaining !== summary.totalRemaining) {
    fail(
      `currency buckets sum to totalRemaining ${bucketRemaining} but totalRemaining is ${summary.totalRemaining}`,
    );
  }
  if (summary.balanced && summary.totalInflow !== summary.totalOutflow) {
    fail(
      `balanced is true but totalInflow ${summary.totalInflow} does not equal totalOutflow ${summary.totalOutflow}: at least one successful report is unbalanced`,
    );
  }
}

/**
 * Shape plus self-consistency for a settlement-reports summary, in
 * either direction: the renderers apply it before emitting text, the
 * parsers apply it after reading text back, each under its own
 * direction prefix.
 */
function assertSettlementReportsSummary(
  summary: unknown,
  prefix: string,
): asserts summary is SettlementReportsSummary {
  assertSettlementReportsSummaryShape(summary, prefix);
  assertSettlementReportsSummaryConsistency(summary, prefix);
}

/**
 * Rebuild a summary in canonical key order: top-level fields in
 * declaration order, outcomes in fixed order, currency buckets
 * alphabetically by code. Party ledgers keep the caller's order (an
 * array's order is content, and the renderers never reorder it), and
 * every party is rebuilt as a fresh object so a rendered summary
 * never shares references with its input. A caller-built object may
 * list the keys in any order, but the rendered document is always the
 * same bytes for the same summary.
 */
function canonicalSettlementReportsSummary(
  summary: SettlementReportsSummary,
): SettlementReportsSummary {
  return {
    total: summary.total,
    reports: summary.reports,
    errors: summary.errors,
    outcomes: {
      released: summary.outcomes.released,
      refunded: summary.outcomes.refunded,
      expired: summary.outcomes.expired,
      split: summary.outcomes.split,
      "partially-released": summary.outcomes["partially-released"],
    },
    totalDeposit: summary.totalDeposit,
    totalInflow: summary.totalInflow,
    totalOutflow: summary.totalOutflow,
    totalRemaining: summary.totalRemaining,
    parties: summary.parties.map((party) => ({
      party: party.party,
      label: party.label,
      inflow: party.inflow,
      outflow: party.outflow,
      net: party.net,
    })),
    byCurrency: Object.fromEntries(
      Object.entries(summary.byCurrency)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([code, bucket]) => {
          return [
            code,
            {
              reports: bucket.reports,
              totalDeposit: bucket.totalDeposit,
              totalInflow: bucket.totalInflow,
              totalOutflow: bucket.totalOutflow,
              totalRemaining: bucket.totalRemaining,
            },
          ];
        }),
    ),
    balanced: summary.balanced,
  };
}

/**
 * Render a settlement-reports summary as CSV — the text form of the
 * batch position {@link summarizeSettlementReports} returns, for the
 * bookkeeping hop: a caller that exported a summary with this
 * function gets a table that pastes straight into a reconciliation
 * spreadsheet or a settlement statement, and that an auditor can file
 * next to the per-report CSVs without re-deriving a figure.
 *
 * Shape (lines joined by `\n`, no trailing newline):
 * - Header: `section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced`.
 * - One `summary` row carrying the batch totals (`total`, `reports`,
 *   `errors`, the four money totals, `balanced`).
 * - Five `outcome` rows, one per outcome in fixed order
 *   (`released`, `refunded`, `expired`, `split`, `partially-released`),
 *   each carrying that outcome's report count.
 * - Four `party` rows in canonical role order (`sponsor`, `creator`,
 *   `platform`, `referrer`), each carrying that party's summed
 *   inflow/outflow/net over the batch.
 * - One `currency` row per `byCurrency` bucket, keys in alphabetical
 *   order (the `UNSPECIFIED` bucket sorts as the literal string it
 *   is, among the real codes), each carrying the bucket's report
 *   count and four money totals. A batch with no currency buckets
 *   (empty, or all-error) has no `currency` rows.
 *
 * Money is the same cent value the JSON form carries as a number,
 * spelled with exactly two decimals (`csvMoney`, the same spelling
 * `renderReportCsv` uses); counts are canonical integers; `balanced`
 * is `true` or `false`. Cells a row does not own are empty, so a
 * `party` row never carries a `totalDeposit` and an `outcome` row
 * never carries money.
 *
 * Before rendering, the summary is shape-checked and
 * self-consistency-checked with the shared check (see
 * {@link assertSettlementReportsSummary}): a non-object summary, a
 * missing or unknown field, a non-integer or unsafe-integer count, a
 * non-cent-exact money figure, a `total` that does not equal
 * `reports + errors`, outcome counts that do not sum to `reports`,
 * party ledgers whose inflow/outflow do not sum to the totals, a
 * party `net` that does not equal `inflow − outflow`, currency
 * buckets whose sums do not equal the top-level totals, or a
 * `balanced: true` over disagreeing totals all throw
 * `cannot render settlement reports summary as CSV: …` instead of
 * emitting a table that reads consistent but is not.
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportsSummaryCsvOptions}, the same `auditKey`
 * shape the keyed audit hash chain takes) and a MAC trailer line is
 * appended after the last table row — `#mac:v1:<hex>`, where `<hex>`
 * is the HMAC-SHA256 digest over the domain-separated input
 * `settlement-reports-summary-csv:v1\n` followed by the plain CSV
 * text exactly as rendered above (no trailing newline). The plain
 * rows stay byte-identical, so a human or spreadsheet can still read
 * the totals; the trailer is what makes a silent edit to any total
 * detectable at import. The key is a non-empty string or `Buffer`
 * and is never written into the text; an empty or mistyped key is a
 * configuration error, thrown before anything is rendered. Without
 * `auditKey` the plain form above is rendered, exactly as before.
 * This is the summary-CSV mirror of the keyed single-report CSV
 * ({@link renderReportCsv}) and the keyed summary JSON
 * ({@link renderSettlementReportsSummaryJson}): the domain tag keeps
 * this MAC distinct from both, so a trailer minted for one document
 * kind never verifies as another.
 *
 * Pure: the summary is only read, never mutated.
 */
export function renderSettlementReportsSummaryCsv(
  summary: SettlementReportsSummary,
  opts?: SettlementReportsSummaryCsvOptions,
): string {
  const key = opts?.auditKey;
  if (key !== undefined) {
    assertReportMacKey(key, "cannot render settlement reports summary as CSV");
  }
  assertSettlementReportsSummary(
    summary,
    "cannot render settlement reports summary as CSV",
  );
  const lines: string[] = [SUMMARY_CSV_HEADER];
  lines.push(
    [
      csvField("summary"),
      csvField(""),
      "",
      String(summary.total),
      String(summary.reports),
      String(summary.errors),
      csvMoney(summary.totalDeposit),
      csvMoney(summary.totalInflow),
      csvMoney(summary.totalOutflow),
      csvMoney(summary.totalRemaining),
      "",
      summary.balanced ? "true" : "false",
    ].join(","),
  );
  for (const outcome of SUMMARY_OUTCOME_ORDER) {
    lines.push(
      [
        csvField("outcome"),
        csvField(outcome),
        String(summary.outcomes[outcome]),
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ].join(","),
    );
  }
  const partyByRole = new Map(summary.parties.map((p) => [p.party, p]));
  for (const role of SUMMARY_PARTY_ORDER) {
    const party = partyByRole.get(role)!;
    lines.push(
      [
        csvField("party"),
        csvField(role),
        "",
        "",
        "",
        "",
        "",
        csvMoney(party.inflow),
        csvMoney(party.outflow),
        "",
        csvMoney(party.net),
        "",
      ].join(","),
    );
  }
  for (const [code, bucket] of Object.entries(summary.byCurrency).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  )) {
    lines.push(
      [
        csvField("currency"),
        csvField(code),
        String(bucket.reports),
        "",
        "",
        "",
        csvMoney(bucket.totalDeposit),
        csvMoney(bucket.totalInflow),
        csvMoney(bucket.totalOutflow),
        csvMoney(bucket.totalRemaining),
        "",
        "",
      ].join(","),
    );
  }
  const plain = lines.join("\n");
  if (key === undefined) return plain;
  return `${plain}\n#mac:v1:${computeSettlementReportsSummaryCsvMac(plain, key)}`;
}

/**
 * Options for the keyed form of
 * {@link renderSettlementReportsSummaryCsv} /
 * {@link parseSettlementReportsSummaryCsv}: the same `auditKey`
 * shape the keyed audit hash chain takes (`EscrowOptions.auditKey`),
 * so a caller already holding the batch's audit key reuses it here.
 * Omit the whole options object (or the key) for the plain form.
 */
export interface SettlementReportsSummaryCsvOptions {
  /**
   * Key for the HMAC-SHA256 MAC trailer: a non-empty string or
   * Buffer. Never written into the rendered text.
   */
  auditKey?: AuditKey;
}

/**
 * HMAC-SHA256 (hex) over the domain-separated keyed summary-CSV
 * input: the fixed tag `settlement-reports-summary-csv:v1`, a
 * newline, then the plain CSV text exactly as
 * {@link renderSettlementReportsSummaryCsv} renders it (lines joined
 * by `\n`, no trailing newline). The tag keeps this MAC distinct
 * from the single-report CSV MAC (`settlement-report-csv:v1`) and
 * every other HMAC the same key might produce. A string key and a
 * `Buffer` holding the same bytes produce the same MAC.
 */
function computeSettlementReportsSummaryCsvMac(
  plainCsv: string,
  key: AuditKey,
): string {
  return createHmac("sha256", key)
    .update(`settlement-reports-summary-csv:v1\n${plainCsv}`, "utf8")
    .digest("hex");
}

/**
 * Parse a settlement-reports summary back from CSV — the inverse of
 * {@link renderSettlementReportsSummaryCsv}, for the receiving end of
 * the bookkeeping hop: a caller that exported a summary with
 * `renderSettlementReportsSummaryCsv` gets the summary back without
 * hand-writing a parser for each row.
 *
 * The check is strict: the header must match exactly; there must be
 * exactly one `summary` row, five `outcome` rows in fixed order, four
 * `party` rows in canonical role order, then zero or more `currency`
 * rows in strictly alphabetical key order; every row must have exactly
 * 12 columns; cells a row does not own must be empty; every count
 * must be a canonical non-negative integer and every money figure a
 * two-decimal figure; every party's `net` must equal its
 * `inflow − outflow` at cent precision; and the whole table must
 * satisfy the shared self-consistency identities — `total` is
 * `reports + errors`, outcome counts sum to `reports`, party ledgers
 * sum to the top-level totals, currency buckets sum to the top-level
 * totals (`totalRemaining` included), and a `balanced: true` over
 * disagreeing totals is rejected. Any violation throws
 * `cannot parse settlement reports summary CSV: …` instead of
 * returning a plausible-looking half-summary. A UTF-8 byte-order mark
 * is a transport artifact, not a column, and is stripped; trailing
 * blank lines are line-ending noise, not extra rows; CRLF endings and
 * RFC 4180 quoted fields parse.
 *
 * Honest limit, shared with `renderSettlementReportsSummaryCsv`:
 * this is structural validation only. Importing a summary does not
 * re-verify the audit histories it claims to summarize — a hand-built
 * table with internally consistent rows parses, just as it would
 * render, and chain verification still belongs to
 * `verifyHistoryChain` over the escrows' own histories. The
 * `balanced` check is one-directional for the same reason: the table
 * can prove a `balanced: true` claim false (disagreeing totals), but
 * it cannot prove a `balanced: false` claim wrong (two unbalanced
 * reports could cancel), so only the first direction is enforced.
 *
 * Pure: the input string is only read, never mutated, and the
 * returned value is a fresh object graph (a second parse of the same
 * text yields an independent copy).
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportsSummaryCsvOptions}, the same `auditKey`
 * shape the keyed audit hash chain takes) and the input must carry
 * the MAC trailer {@link renderSettlementReportsSummaryCsv} writes
 * with the same key — a final `#mac:v1:<hex>` line. The trailer is
 * checked before any CSV parsing: transport noise the plain parser
 * already tolerates (a UTF-8 BOM, CRLF/CR line endings, trailing
 * blank lines) is normalized away first, then the MAC is compared
 * in constant time against the HMAC-SHA256 of the domain-separated
 * plain text above the trailer, and only then do the structural and
 * arithmetic checks above run — so a correctly-signed but
 * arithmetically wrong table still reports the arithmetic error,
 * never a silent accept. A wrong key, a tampered total or MAC, a
 * missing trailer, or a non-`v1` trailer all throw
 * `cannot parse settlement reports summary CSV: …`. The two forms
 * never accept each other: a keyed document parsed without a key
 * fails the column count (the trailer is a one-column record), and
 * a plain document parsed with a key fails the trailer check — a
 * signed import cannot silently downgrade to the unkeyed form. The
 * MAC authenticates the CSV text; it does not re-verify the audit
 * histories the summary claims to summarize, and it carries no
 * expiry.
 */
export function parseSettlementReportsSummaryCsv(
  text: string,
  opts?: SettlementReportsSummaryCsvOptions,
): SettlementReportsSummary {
  const key = opts?.auditKey;
  if (key !== undefined) {
    assertReportMacKey(key, "cannot parse settlement reports summary CSV");
    if (typeof text !== "string") {
      throw new Error(
        "cannot parse settlement reports summary CSV: input must be a CSV string",
      );
    }
    // Normalize the transport noise the plain parser tolerates (BOM,
    // CRLF/CR endings, trailing blank lines) so the MAC input is the
    // plain text exactly as the renderer wrote it.
    const normalized = text
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\n+$/, "");
    const trailerStart = normalized.lastIndexOf("\n");
    const trailer =
      trailerStart === -1 ? normalized : normalized.slice(trailerStart + 1);
    const match = REPORT_CSV_MAC_TRAILER.exec(trailer);
    if (match === null) {
      const version = REPORT_CSV_MAC_TRAILER_VERSION.exec(trailer);
      if (version !== null && version[1] !== "1") {
        throw new Error(
          `cannot parse settlement reports summary CSV: unsupported mac trailer version ${JSON.stringify(`v${version[1]}`)}`,
        );
      }
      throw new Error(
        "cannot parse settlement reports summary CSV: keyed CSV must end with a #mac:v1:<hex> trailer line",
      );
    }
    const plain = normalized.slice(0, trailerStart);
    const mac = match[1];
    if (
      mac === undefined ||
      !constantTimeReportMacEqual(
        computeSettlementReportsSummaryCsvMac(plain, key),
        mac,
      )
    ) {
      throw new Error(
        "cannot parse settlement reports summary CSV: mac mismatch",
      );
    }
    return parseSettlementReportsSummaryCsv(plain);
  }
  if (typeof text !== "string") {
    throw new Error(
      "cannot parse settlement reports summary CSV: input must be a CSV string",
    );
  }
  const prefix = "cannot parse settlement reports summary CSV";
  // Column indices: 0 section, 1 key, 2 count, 3 total, 4 reports,
  // 5 errors, 6 totalDeposit, 7 totalInflow, 8 totalOutflow,
  // 9 totalRemaining, 10 net, 11 balanced.
  const records = parseCsvRecords(text.replace(/^\uFEFF/, ""), prefix);
  // Trailing blank lines are line-ending noise, not extra rows; a blank
  // record anywhere else changes the record count and fails below.
  while (records.length > 0) {
    const last = records[records.length - 1];
    if (last === undefined) break; // Unreachable: the loop condition proves a record exists.
    if (last.length === 1 && last[0] === "") records.pop();
    else break;
  }
  // Declared as a `function` (not a const arrow) so TypeScript's
  // control-flow analysis narrows after `fail(...)` calls: a call to
  // a never-returning function declaration ends the path, which a
  // const arrow does not in this compiler.
  function fail(reason: string): never {
    throw new Error(`${prefix}: ${reason}`);
  }
  const mustBeEmpty = (value: string | undefined, where: string): void => {
    if (value !== "")
      fail(`${where} must be empty, got ${JSON.stringify(value)}`);
  };
  if (records.length < 11) {
    fail(
      `expected at least 11 records (header + summary + 5 outcome rows + 4 party rows), got ${records.length}`,
    );
  }
  const header = records[0];
  if (header === undefined) fail("missing header record"); // Unreachable: the record count was just checked to be at least 10.
  if (header.join(",") !== SUMMARY_CSV_HEADER) {
    fail(`header must be exactly ${JSON.stringify(SUMMARY_CSV_HEADER)}`);
  }
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record === undefined) fail(`record ${i + 1} is missing`); // Unreachable: `i` stays in range.
    if (record.length !== 12)
      fail(`record ${i + 1} must have 12 columns, got ${record.length}`);
  }
  const summaryRow = records[1];
  if (summaryRow === undefined) fail("missing summary row"); // Unreachable: the record count was just checked to be at least 10.
  if (summaryRow[0] !== "summary")
    fail(`record 2 section must be "summary", got ${JSON.stringify(summaryRow[0])}`);
  if (summaryRow[1] !== "")
    fail(`summary row key must be empty, got ${JSON.stringify(summaryRow[1])}`);
  mustBeEmpty(summaryRow[2], "summary row count");
  const total = parseSummaryCsvInteger(summaryRow[3], "summary row total");
  const reports = parseSummaryCsvInteger(summaryRow[4], "summary row reports");
  const errors = parseSummaryCsvInteger(summaryRow[5], "summary row errors");
  const totalDeposit = parseCsvMoney(summaryRow[6], "summary row totalDeposit", prefix);
  const totalInflow = parseCsvMoney(summaryRow[7], "summary row totalInflow", prefix);
  const totalOutflow = parseCsvMoney(summaryRow[8], "summary row totalOutflow", prefix);
  const totalRemaining = parseCsvMoney(summaryRow[9], "summary row totalRemaining", prefix);
  mustBeEmpty(summaryRow[10], "summary row net");
  if (summaryRow[11] !== "true" && summaryRow[11] !== "false")
    fail(`summary row balanced must be "true" or "false", got ${JSON.stringify(summaryRow[11])}`);
  const balanced = summaryRow[11] === "true";
  for (const [value, where] of [
    [totalDeposit, "summary row totalDeposit"],
    [totalInflow, "summary row totalInflow"],
    [totalOutflow, "summary row totalOutflow"],
    [totalRemaining, "summary row totalRemaining"],
  ] as const) {
    if (value < 0) fail(`${where} must not be negative, got ${value}`);
  }
  const outcomes = {} as Record<SettlementOutcome, number>;
  for (let r = 0; r < SUMMARY_OUTCOME_ORDER.length; r += 1) {
    const row = records[2 + r];
    if (row === undefined) fail(`missing outcome row ${r + 1}`); // Unreachable: the record count was just checked to be at least 11.
    const where = `outcome row ${r + 1}`;
    if (row[0] !== "outcome")
      fail(`${where} section must be "outcome", got ${JSON.stringify(row[0])}`);
    const outcome = SUMMARY_OUTCOME_ORDER[r];
    if (outcome === undefined) fail(`${where} has no expected outcome`); // Unreachable: `r` stays in range of the 5-outcome order.
    if (row[1] !== outcome)
      fail(`${where} key must be ${JSON.stringify(outcome)}, got ${JSON.stringify(row[1])}`);
    outcomes[outcome] = parseSummaryCsvInteger(row[2], `${where} count`);
    for (let c = 3; c < 12; c += 1)
      mustBeEmpty(row[c], `${where} column ${c + 1}`);
  }
  const parties: PartyLedger[] = [];
  for (let r = 0; r < 4; r += 1) {
    const row = records[2 + SUMMARY_OUTCOME_ORDER.length + r];
    if (row === undefined) fail(`missing party row ${r + 1}`); // Unreachable: the record count was just checked to be at least 10.
    const where = `party row ${r + 1}`;
    if (row[0] !== "party")
      fail(`${where} section must be "party", got ${JSON.stringify(row[0])}`);
    const role = SUMMARY_PARTY_ORDER[r];
    if (role === undefined) fail(`${where} has no expected role`); // Unreachable: `r` stays in range of the 4-role order.
    if (row[1] !== role)
      fail(`${where} key must be ${JSON.stringify(role)}, got ${JSON.stringify(row[1])}`);
    for (const c of [2, 3, 4, 5, 6]) mustBeEmpty(row[c], `${where} column ${c + 1}`);
    const inflow = parseCsvMoney(row[7], `${where} totalInflow`, prefix);
    const outflow = parseCsvMoney(row[8], `${where} totalOutflow`, prefix);
    if (inflow < 0) fail(`${where} totalInflow must not be negative, got ${inflow}`);
    if (outflow < 0) fail(`${where} totalOutflow must not be negative, got ${outflow}`);
    mustBeEmpty(row[9], `${where} column 10`);
    const net = parseCsvMoney(row[10], `${where} net`, prefix);
    mustBeEmpty(row[11], `${where} column 12`);
    if (net !== round2(inflow - outflow)) {
      fail(
        `${where} net ${net} does not equal inflow ${inflow} minus outflow ${outflow}`,
      );
    }
    parties.push({ party: role, label: PARTY_LABELS[role], inflow, outflow, net });
  }
  const byCurrency: Record<string, SettlementCurrencySummary> = {};
  let prevCode: string | undefined;
  const currencyStart = 2 + SUMMARY_OUTCOME_ORDER.length + SUMMARY_PARTY_ORDER.length;
  for (let r = currencyStart; r < records.length; r += 1) {
    const row = records[r];
    if (row === undefined) fail(`missing currency row ${r - currencyStart + 1}`); // Unreachable: `r` stays in range.
    const where = `currency row ${r - currencyStart + 1}`;
    if (row[0] !== "currency")
      fail(`${where} section must be "currency", got ${JSON.stringify(row[0])}`);
    const code = row[1];
    if (code === undefined) fail(`${where} key must be present`); // Unreachable: every record was just checked to have 12 columns.
    if (
      code !== UNSPECIFIED_SETTLEMENT_CURRENCY &&
      !ISO_4217_ALPHA3.test(code)
    )
      fail(
        `${where} key must be a 3-letter uppercase ISO 4217 code or ${JSON.stringify(UNSPECIFIED_SETTLEMENT_CURRENCY)}, got ${JSON.stringify(code)}`,
      );
    if (prevCode !== undefined && !(prevCode < code))
      fail(
        `${where} currency ${JSON.stringify(code)} must come after ${JSON.stringify(prevCode)} in alphabetical order`,
      );
    prevCode = code;
    const bucketReports = parseSummaryCsvInteger(row[2], `${where} count`);
    for (const c of [3, 4, 5]) mustBeEmpty(row[c], `${where} column ${c + 1}`);
    const bucketDeposit = parseCsvMoney(row[6], `${where} totalDeposit`, prefix);
    const bucketInflow = parseCsvMoney(row[7], `${where} totalInflow`, prefix);
    const bucketOutflow = parseCsvMoney(row[8], `${where} totalOutflow`, prefix);
    const bucketRemaining = parseCsvMoney(row[9], `${where} totalRemaining`, prefix);
    for (const [value, field] of [
      [bucketDeposit, "totalDeposit"],
      [bucketInflow, "totalInflow"],
      [bucketOutflow, "totalOutflow"],
      [bucketRemaining, "totalRemaining"],
    ] as const) {
      if (value < 0)
        fail(`${where} ${field} must not be negative, got ${value}`);
    }
    for (const c of [10, 11]) mustBeEmpty(row[c], `${where} column ${c + 1}`);
    byCurrency[code] = {
      reports: bucketReports,
      totalDeposit: bucketDeposit,
      totalInflow: bucketInflow,
      totalOutflow: bucketOutflow,
      totalRemaining: bucketRemaining,
    };
  }
  const summary: SettlementReportsSummary = {
    total,
    reports,
    errors,
    outcomes: {
      released: outcomes.released,
      refunded: outcomes.refunded,
      expired: outcomes.expired,
      split: outcomes.split,
      "partially-released": outcomes["partially-released"],
    },
    totalDeposit,
    totalInflow,
    totalOutflow,
    totalRemaining,
    parties,
    byCurrency,
    balanced,
  };
  assertSettlementReportsSummary(summary, prefix);
  return summary;
}

/**
 * The keyed (MAC-authenticated) form of a settlement-reports summary
 * as rendered by {@link renderSettlementReportsSummaryJson} with an
 * `auditKey`: the summary plus a version tag and an HMAC-SHA256 hex
 * digest over the canonical JSON of the summary. The shape mirrors
 * the sibling signed-snapshot envelopes (`SettlementEventDedupe`,
 * `Escrow`, and dataquest's `KeyedTaskSettlementsSummaryJson`):
 * `{ v: 1, <payload>, mac }`, with the version outside the MAC
 * coverage and the key never in the text.
 */
export interface KeyedSettlementReportsSummaryJson {
  v: 1;
  summary: SettlementReportsSummary;
  mac: string;
}

/**
 * Options for the keyed form of
 * {@link renderSettlementReportsSummaryJson} /
 * {@link parseSettlementReportsSummaryJson}: the same `auditKey`
 * shape the keyed audit hash chain takes (`EscrowOptions.auditKey`),
 * so a caller already holding the batch's audit key reuses it here.
 * Omit the whole options object (or the key) for the plain form.
 */
export interface SettlementReportsSummaryJsonOptions {
  /**
   * Key for the HMAC-SHA256 envelope MAC: a non-empty string or
   * Buffer. Never written into the rendered text.
   */
  auditKey?: AuditKey;
}

/** The envelope fields, in the order they are written. */
const KEYED_SUMMARY_ENVELOPE_FIELDS = ["v", "summary", "mac"] as const;

/** A hex HMAC-SHA256 digest: exactly 64 lowercase hex characters. */
const SUMMARY_MAC_HEX = /^[0-9a-f]{64}$/;

/**
 * Validate a summary-MAC key: it must be a non-empty string or
 * Buffer (mirrors the hash-chain `assertAuditKey` fail-fast style in
 * `src/stateMachine.ts` — an empty key would silently provide no MAC
 * security at all, so it is a caller configuration error, never a
 * verification result).
 */
function assertSummaryMacKey(
  key: unknown,
  tag: string,
): asserts key is AuditKey {
  if (typeof key !== "string" && !Buffer.isBuffer(key)) {
    throw new Error(
      `${tag}: auditKey must be a non-empty string or Buffer, got ${typeof key}`,
    );
  }
  if (key.length === 0) {
    throw new Error(
      `${tag}: auditKey must not be empty (an empty key provides no MAC security)`,
    );
  }
}

/**
 * HMAC-SHA256 (hex) over the canonical JSON of a summary, with the
 * key as raw bytes — a string key and a `Buffer` holding the same
 * bytes produce the same MAC, so the two key shapes are
 * interchangeable on both sides of the envelope. The canonical form
 * sorts object keys recursively (see
 * {@link canonicalJsonForSettlementReports}), so a JSON round-trip
 * that reorders keys still verifies against the same MAC.
 */
function computeSettlementReportsSummaryMac(
  summary: unknown,
  key: AuditKey,
): string {
  return createHmac("sha256", key)
    .update(canonicalJsonForSettlementReports(summary), "utf8")
    .digest("hex");
}

/**
 * Compare a summary MAC in constant time.
 *
 * `timingSafeEqual` throws on length mismatch, and the envelope
 * check only requires `mac` to be a 64-character lowercase hex
 * string — so guard the decoded length first: a forged or truncated
 * digest is a mismatch, never a throw. Mirrors the comparison
 * discipline in the keyed hash chain (`src/stateMachine.ts`) and
 * `verifySettlementWebhook` (`src/webhooks.ts`).
 */
function constantTimeSummaryMacEqual(
  expected: string,
  actual: string,
): boolean {
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(actual, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Render a settlement-reports summary as JSON — the text form for the
 * API/storage hop: a caller that stored a summary with this function
 * gets a document whose fields are numbers, not strings, so a
 * consumer parsing it gets `31890`, not `"31890.00"` — the one
 * deliberate difference from CSV, where the same cent value is
 * spelled with exactly two decimals. The fields are written in
 * canonical key order (top-level fields in declaration order,
 * outcomes in fixed order, currency buckets alphabetically), so
 * rendering the same summary twice is byte-identical.
 *
 * Before rendering, the summary is shape-checked and
 * self-consistency-checked with the shared check (see
 * {@link assertSettlementReportsSummary}): a malformed object never
 * becomes a plausible-looking JSON document — `JSON.stringify` turns
 * `Infinity`/`NaN` into `null` without complaint, so a non-finite
 * figure would otherwise leave this function as a plausible-looking
 * `null` and corrupt a downstream import.
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportsSummaryJsonOptions}, the same `auditKey`
 * shape the hash-chain functions take) and the summary is wrapped
 * in an HMAC-SHA256 envelope instead — `{ v: 1, summary, mac }`,
 * where `mac` is the hex digest over the canonical JSON of the
 * summary (keys sorted, so a reordered document still carries the
 * same MAC). The key is a non-empty string or `Buffer` and is never
 * written into the text; an empty or mistyped key is a configuration
 * error, thrown before anything is rendered. Without `auditKey` the
 * plain form above is rendered, exactly as before. This is the
 * escrow-side mirror of dataquest's keyed task-settlements summary
 * (backlog #1622), and the per-report batch audit chain
 * (`settlementReportsBatchAuditKey`) is a different layer: that one
 * chains the individual reports, this one MACs the summary document
 * itself.
 *
 * Pure: the summary is only read, never mutated.
 */
export function renderSettlementReportsSummaryJson(
  summary: SettlementReportsSummary,
  opts?: SettlementReportsSummaryJsonOptions,
): string {
  const key = opts?.auditKey;
  if (key === undefined) {
    assertSettlementReportsSummary(
      summary,
      "cannot render settlement reports summary as JSON",
    );
    return JSON.stringify(canonicalSettlementReportsSummary(summary));
  }
  assertSummaryMacKey(
    key,
    "cannot render settlement reports summary as JSON",
  );
  assertSettlementReportsSummary(
    summary,
    "cannot render settlement reports summary as JSON",
  );
  const canonical = canonicalSettlementReportsSummary(summary);
  const keyed: KeyedSettlementReportsSummaryJson = {
    v: 1,
    summary: canonical,
    mac: computeSettlementReportsSummaryMac(canonical, key),
  };
  return JSON.stringify(keyed);
}

/**
 * Parse a settlement-reports summary back from JSON — the inverse of
 * {@link renderSettlementReportsSummaryJson}, for the receiving end of
 * the API/storage hop: a caller that stored a summary with
 * `renderSettlementReportsSummaryJson` gets a typed summary back
 * without hand-writing a parser for each field.
 *
 * The check is exactly the shape check
 * `renderSettlementReportsSummaryJson` applies, in the other
 * direction: unparseable text, a JSON value that is not a summary
 * object, a missing or unknown field, a non-integer or unsafe-integer
 * count (including `null`, which is what a non-finite figure becomes
 * after a plain `JSON.stringify`, and `1e999`, which `JSON.parse`
 * reads as `Infinity`), a non-cent-exact money figure, a `total`
 * that does not equal `reports + errors`, outcome counts that do not
 * sum to `reports`, party ledgers whose sums disagree with the
 * totals, currency buckets whose sums disagree with the top-level
 * totals, or a `balanced: true` over disagreeing totals all throw
 * `cannot parse settlement reports summary JSON: …` instead of
 * returning a plausible-looking half-summary. A parsed summary
 * re-renders byte-identically through
 * `renderSettlementReportsSummaryJson`.
 *
 * Honest limit, shared with `renderSettlementReportsSummaryJson`:
 * this is structural validation only. Importing a summary does not
 * re-verify the audit histories it claims to summarize — a hand-built
 * document with internally consistent fields passes, just as it would
 * serialize. Chain verification still belongs to `verifyHistoryChain`
 * over the escrows' own histories, not to this import.
 *
 * Keyed mode: pass `{ auditKey }` (`opts` is
 * {@link SettlementReportsSummaryJsonOptions}, the same `auditKey`
 * shape the hash-chain functions take) and the input must be the
 * keyed envelope `renderSettlementReportsSummaryJson` writes with
 * the same key — `{ v: 1, summary, mac }`. The envelope is checked
 * before any summary parsing (exactly the three fields, `v`
 * exactly `1`, `mac` a 64-character lowercase hex string), the MAC
 * is compared in constant time against the HMAC-SHA256 of the
 * canonical JSON of the enclosed summary, and only then is the
 * enclosed summary run through the shape check above — so a
 * correctly-signed but malformed summary still reports a shape
 * error, never a silent accept. A wrong key, a missing key, a
 * tampered summary or MAC, a non-`1` version, or any extra envelope
 * field (including a smuggled key) all throw
 * `cannot parse settlement reports summary JSON: …`. The two forms
 * never accept each other: a keyed document parsed without a key
 * fails the shape check on its envelope fields, and a plain
 * document parsed with a key fails the envelope check — a signed
 * import cannot silently downgrade to the unkeyed form. The MAC
 * authenticates the document; it does not re-verify the audit
 * histories the summary claims to summarize. A summary figure that
 * cannot be canonicalized (notably a non-finite number, which
 * `JSON.parse` reads from `1e999`) can never carry a valid MAC, so
 * it reports as a MAC mismatch rather than leaking a
 * canonicalization error.
 *
 * Pure: the input string is only read, never mutated, and the
 * returned summary is a fresh object graph (a second parse of the
 * same text yields an independent copy).
 */
export function parseSettlementReportsSummaryJson(
  text: string,
  opts?: SettlementReportsSummaryJsonOptions,
): SettlementReportsSummary {
  const key = opts?.auditKey;
  if (key === undefined) {
    if (typeof text !== "string")
      throw new Error(
        "cannot parse settlement reports summary JSON: input must be a JSON string",
      );
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(
        `cannot parse settlement reports summary JSON: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    assertSettlementReportsSummary(
      parsed,
      "cannot parse settlement reports summary JSON",
    );
    return canonicalSettlementReportsSummary(parsed);
  }
  assertSummaryMacKey(key, "cannot parse settlement reports summary JSON");
  if (typeof text !== "string")
    throw new Error(
      "cannot parse settlement reports summary JSON: input must be a JSON string",
    );
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `cannot parse settlement reports summary JSON: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const fail = (reason: string): never => {
    throw new Error(`cannot parse settlement reports summary JSON: ${reason}`);
  };
  if (!isRecord(envelope)) {
    fail("keyed summary envelope must be an object");
  }
  // TS does not narrow on the `never`-returning arrow `fail()` above
  // (same quirk `assertSettlementReportResultEnvelope` works around),
  // so the record is cast explicitly.
  const env = envelope as Record<string, unknown>;
  for (const field of KEYED_SUMMARY_ENVELOPE_FIELDS) {
    if (!(field in env)) {
      fail(
        `keyed summary envelope is missing field ${JSON.stringify(field)}`,
      );
    }
  }
  for (const field of Object.keys(env)) {
    if (
      !(KEYED_SUMMARY_ENVELOPE_FIELDS as readonly string[]).includes(field)
    ) {
      fail(
        `keyed summary envelope has unknown field ${JSON.stringify(field)}`,
      );
    }
  }
  if (env.v !== 1) {
    fail(`unsupported keyed summary version ${JSON.stringify(env.v)}`);
  }
  if (typeof env.mac !== "string" || !SUMMARY_MAC_HEX.test(env.mac)) {
    // Direct `throw` here, not the `fail()` arrow: TS does not narrow
    // `env.mac` to `string` across a `never`-returning arrow call, and
    // the constant-time comparison below needs a `string`.
    throw new Error(
      "cannot parse settlement reports summary JSON: keyed summary envelope mac must be a 64-character lowercase hex string",
    );
  }
  let expectedMac: string;
  try {
    expectedMac = computeSettlementReportsSummaryMac(env.summary, key);
  } catch {
    // A summary that cannot be canonicalized (a non-finite figure)
    // can never carry a valid MAC. Direct `throw` here, not the
    // `fail()` arrow: TS does not narrow the definite assignment of
    // `expectedMac` across a `never`-returning arrow call.
    throw new Error(
      "cannot parse settlement reports summary JSON: mac mismatch",
    );
  }
  if (!constantTimeSummaryMacEqual(expectedMac, env.mac)) {
    fail("mac mismatch");
  }
  assertSettlementReportsSummary(
    env.summary,
    "cannot parse settlement reports summary JSON",
  );
  return canonicalSettlementReportsSummary(env.summary);
}

/**
 * Spell one summary money figure with exactly two decimals, via
 * {@link formatMinorUnits}: summary figures are cent-exact floats in
 * the reports' currency units, so the ×100 step converts them to
 * integer minor units and `Math.round` absorbs the binary-float
 * residue of that step (`0.29 * 100` is `28.999…`, which rounds back
 * to `29`). The spelling therefore matches `csvMoney` exactly —
 * `1234.56` here is `1234.56` in the CSV — while staying free of
 * locale-dependent separators, so the same summary always renders
 * the same bytes.
 *
 * Fail-closed limit: a figure whose minor units leave the safe
 * integer range (roughly ±9e13 in currency units, where one cent is
 * smaller than a float step) cannot be spelled exactly, so it throws
 * with the render prefix instead of printing a rounded-off figure.
 * Realistic settlement batches are far below that bound; the CSV
 * renderer stays the escape hatch for astronomical hand-built
 * summaries.
 */
function summaryMoney(n: number): string {
  const minor = Math.round(n * 100);
  if (!Number.isSafeInteger(minor)) {
    throw new Error(
      `cannot render settlement reports summary: amount ${n} is outside the safely renderable range`,
    );
  }
  return formatMinorUnits(minor);
}

/**
 * Render a settlement-reports summary as plain human-readable text —
 * the form for a log line or a terminal paste during reconciliation:
 * a caller that wants to eyeball a batch's position no longer has to
 * hand-build the string or paste a JSON document into a chat.
 *
 * The layout follows the dataquest-side `renderTaskSettlements`
 * (backlog #1096) and this file's single-report {@link renderReport}:
 * a title line, a counts line, the five outcome rows in fixed order,
 * the four money lines, one row per party in canonical role order,
 * one row per currency bucket in alphabetical order, a `balanced`
 * line, and a units line, in that fixed order — so the same summary
 * always renders the same bytes, and a reader scanning two batches
 * can compare line by line:
 *
 * ```text
 * Settlement reports summary
 * Reports: 3 (errors: 1)
 * Released: 1
 * Refunded: 1
 * Expired: 0
 * Partially-released: 1
 * Total deposit: 31890.00
 * Total inflow: 31890.00
 * Total outflow: 31890.00
 * Total remaining: 6378.00
 * Sponsor (depositor): inflow 17008.00, outflow 31890.00, net -14882.00
 * Creator (payee): inflow 14137.90, outflow 0.00, net 14137.90
 * Platform (pro fee): inflow 744.10, outflow 0.00, net 744.10
 * Referrer (referral credits): inflow 0.00, outflow 0.00, net 0.00
 * EUR: 1 report, deposit 10630.00, inflow 10630.00, outflow 10630.00, remaining 0.00
 * USD: 2 reports, deposit 21260.00, inflow 21260.00, outflow 21260.00, remaining 6378.00
 * Balanced: true
 * Amounts are in the reports' currency units, shown with two decimals; top-level totals sum figures across currencies — read the per-currency rows for single-currency money.
 * ```
 *
 * The counts, outcome, money, party, and `balanced` rows are always
 * present, even when zero, so a zero batch reads as an explicit
 * all-zero position rather than a missing section. Currency rows
 * appear only for buckets the summary actually carries — an empty or
 * all-error batch has none, mirroring the CSV renderer.
 *
 * Before rendering, the summary is shape-checked and
 * self-consistency-checked with the shared check (see
 * {@link assertSettlementReportsSummary}): a non-object summary, a
 * missing or unknown field, a non-integer or unsafe-integer count, a
 * non-cent-exact money figure, a `total` that does not equal
 * `reports + errors`, outcome counts that do not sum to `reports`,
 * party ledgers whose inflow/outflow do not sum to the totals, a
 * party `net` that does not equal `inflow − outflow`, currency
 * buckets whose sums do not equal the top-level totals, or a
 * `balanced: true` over disagreeing totals all throw
 * `cannot render settlement reports summary: …` instead of emitting
 * a document that reads consistent but is not.
 *
 * Honest limit, shared with the CSV/JSON renderers but stronger
 * here: this is a display form, not an interchange form. There is no
 * parser back — the CSV and JSON renderers are the round-trippable
 * text forms — and reading figures off this text does not re-verify
 * the audit histories the summary claims to summarize. The units
 * line says so in the output itself: the top-level totals sum raw
 * figures across currencies, so a mixed-currency batch must be read
 * bucket by bucket.
 *
 * Pure: the summary is only read, never mutated.
 */
export function renderSettlementReportsSummary(
  summary: SettlementReportsSummary,
): string {
  assertSettlementReportsSummary(
    summary,
    "cannot render settlement reports summary",
  );
  const lines: string[] = [
    "Settlement reports summary",
    `Reports: ${summary.reports} (errors: ${summary.errors})`,
  ];
  for (const outcome of SUMMARY_OUTCOME_ORDER) {
    const label =
      outcome === "partially-released"
        ? "Partially-released"
        : outcome.charAt(0).toUpperCase() + outcome.slice(1);
    lines.push(`${label}: ${summary.outcomes[outcome]}`);
  }
  lines.push(
    `Total deposit: ${summaryMoney(summary.totalDeposit)}`,
    `Total inflow: ${summaryMoney(summary.totalInflow)}`,
    `Total outflow: ${summaryMoney(summary.totalOutflow)}`,
    `Total remaining: ${summaryMoney(summary.totalRemaining)}`,
  );
  const partyByRole = new Map(summary.parties.map((p) => [p.party, p]));
  for (const role of SUMMARY_PARTY_ORDER) {
    const party = partyByRole.get(role)!;
    lines.push(
      `${party.label}: inflow ${summaryMoney(party.inflow)}, outflow ${summaryMoney(party.outflow)}, net ${summaryMoney(party.net)}`,
    );
  }
  for (const [code, bucket] of Object.entries(summary.byCurrency).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  )) {
    lines.push(
      `${code}: ${bucket.reports} ${bucket.reports === 1 ? "report" : "reports"}, deposit ${summaryMoney(bucket.totalDeposit)}, inflow ${summaryMoney(bucket.totalInflow)}, outflow ${summaryMoney(bucket.totalOutflow)}, remaining ${summaryMoney(bucket.totalRemaining)}`,
    );
  }
  lines.push(
    `Balanced: ${summary.balanced ? "true" : "false"}`,
    "Amounts are in the reports' currency units, shown with two decimals; top-level totals sum figures across currencies — read the per-currency rows for single-currency money.",
  );
  return lines.join("\n");
}
