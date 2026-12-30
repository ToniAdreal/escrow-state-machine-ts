/**
 * Deterministic escrow fund-release state machine.
 *
 * Reproduces the milestone-escrow mechanics from the ALLWEB3 portfolio case
 * study: funds are locked on campaign creation, released when oracle/KPI
 * verification passes, and routed to DAO arbitration (5/9 multi-sig in the
 * case study) on dispute. Every transition is explicit; invalid transitions
 * throw. An append-only history gives the "immutable operational audit log".
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  buildSettlementReport,
  depositAmountFromHistory,
  lockedBalanceFromHistory,
} from "./settlementReport.js";

export type EscrowState =
  | "CREATED"
  | "FUNDED"
  | "MILESTONE_SUBMITTED"
  | "VERIFIED"
  | "DISPUTED"
  | "RELEASED"
  | "REFUNDED"
  | "EXPIRED";

export type EscrowEvent =
  | "FUND"
  | "SUBMIT_MILESTONE"
  | "VERIFY_PASS"
  | "VERIFY_FAIL"
  | "PARTIAL_RELEASE"
  | "PARTIAL_REFUND"
  | "RELEASE"
  | "DISPUTE"
  | "ARBITRATE_RELEASE"
  | "ARBITRATE_REFUND"
  | "ARBITRATE_SPLIT"
  | "EXPIRE";

const TRANSITIONS: Record<
  EscrowState,
  Partial<Record<EscrowEvent, EscrowState>>
> = {
  CREATED: { FUND: "FUNDED", EXPIRE: "EXPIRED" },
  FUNDED: {
    // Self-loop: top-ups are legal while the escrow is still FUNDED —
    // additional deposits add to the locked total (see
    // depositAmountFromHistory, which sums every FUND amount). A FUND
    // dispatched from any other state is still rejected.
    FUND: "FUNDED",
    // Self-loop: a partial release pays out one tranche while the
    // escrow stays FUNDED — milestone-based staged payouts (one
    // tranche per completed milestone) are the core escrow scenario
    // the settlement helpers (`settlePartialRelease` /
    // `settlePartialReleases`) already compute but no transition
    // could record. The released amount is tracked separately (see
    // releasedAmountFromHistory): the locked balance is FUND total
    // minus released total, and a release may never exceed it.
    PARTIAL_RELEASE: "FUNDED",
    // Self-loop (backlog #1944): a partial refund returns one tranche
    // to the sponsor while the escrow stays FUNDED — the refund-side
    // mirror of PARTIAL_RELEASE for partial delivery (part of the
    // scope is cancelled, the rest stays locked). The refunded amount
    // is tracked separately (see refundedAmountFromHistory): the
    // locked balance is FUND total minus released total minus
    // refunded total, and a refund may never exceed it. Refunding
    // exactly the remaining balance is legal and stays FUNDED, the
    // same convention as an exact partial release — it is not
    // silently rewritten as a terminal refund.
    PARTIAL_REFUND: "FUNDED",
    SUBMIT_MILESTONE: "MILESTONE_SUBMITTED",
    DISPUTE: "DISPUTED",
    EXPIRE: "EXPIRED",
  },
  MILESTONE_SUBMITTED: {
    VERIFY_PASS: "VERIFIED",
    VERIFY_FAIL: "DISPUTED",
    // A milestone under review can still pay out an earlier agreed
    // tranche: the release lands back in FUNDED (the milestone is
    // re-opened for the remaining tranches), it never settles the
    // escrow — a full release still requires VERIFY_PASS + RELEASE.
    PARTIAL_RELEASE: "FUNDED",
    DISPUTE: "DISPUTED",
    EXPIRE: "EXPIRED",
  },
  VERIFIED: {
    RELEASE: "RELEASED",
    DISPUTE: "DISPUTED",
    // Backlog #1422: a verified-but-unreleased escrow that passes its
    // deadline can EXPIRE back to the sponsor — the milestone was
    // verified, but nobody released it and the campaign window has
    // closed, so the still-locked balance is refunded (the EXPIRED
    // settlement branch already covers this: it refunds only the
    // balance still locked). DISPUTED deliberately keeps NO edge:
    // expiry must never let one side unilaterally walk out of an
    // open arbitration — a disputed escrow stays disputed until an
    // arbitrator rules.
    EXPIRE: "EXPIRED",
  },
  DISPUTED: {
    ARBITRATE_RELEASE: "RELEASED",
    ARBITRATE_REFUND: "REFUNDED",
    // Backlog #1449: a split arbitration divides the still-locked
    // balance between creator and sponsor (see `ArbitrationSplitCents`)
    // and settles the escrow — it lands in RELEASED, the terminal
    // state for "funds paid out", because the creator leg IS a release
    // and the sponsor leg is a refund of the remainder. The split
    // amounts live on the audit entry, so a RELEASED escrow whose
    // terminal event is ARBITRATE_SPLIT is distinguishable from a
    // full release; `buildSettlementReport` reports it with outcome
    // "split" (backlog #1535) instead of restating the split as a
    // full release.
    ARBITRATE_SPLIT: "RELEASED",
  },
  RELEASED: {},
  REFUNDED: {},
  EXPIRED: {},
};

/**
 * Pure transition function: current state + event -> next state.
 *
 * A state outside the state set fails fast with a named error
 * (`invalid transition: unknown state …`) instead of dying as a bare
 * `TypeError` on `TRANSITIONS[state][event]`; a valid state with an
 * illegal event keeps the existing `invalid transition: <event> from
 * <state>` error. The guard uses `Object.hasOwn` (not `in`) so
 * prototype-chain names such as "toString" are rejected as unknown
 * states rather than read off `Object.prototype`.
 */
export function transition(state: EscrowState, event: EscrowEvent): EscrowState {
  if (typeof state !== "string" || !Object.hasOwn(TRANSITIONS, state)) {
    const got =
      state === null
        ? "null"
        : typeof state === "string"
          ? `"${state}"`
          : String(state);
    throw new Error(`invalid transition: unknown state ${got}`);
  }
  const next = TRANSITIONS[state][event];
  if (!next) throw new Error(`invalid transition: ${event} from ${state}`);
  return next;
}

/**
 * Events allowed from a state (for UI gating). An unknown state (anything
 * outside the transition table) fails fast with a named error instead of
 * escaping as a bare `TypeError` from `Object.keys(TRANSITIONS[state])` —
 * same guard shape as {@link transition} (backlog #1365): `typeof state`
 * plus `Object.hasOwn`, so prototype-chain names such as "toString" are
 * rejected as unknown states rather than read off `Object.prototype`.
 */
export function allowedEvents(state: EscrowState): EscrowEvent[] {
  if (typeof state !== "string" || !Object.hasOwn(TRANSITIONS, state)) {
    const got =
      state === null
        ? "null"
        : typeof state === "string"
          ? `"${state}"`
          : String(state);
    throw new Error(`invalid allowedEvents: unknown state ${got}`);
  }
  return Object.keys(TRANSITIONS[state]) as EscrowEvent[];
}

/** States with no outgoing edges: the escrow is settled for good. */
const TERMINAL_STATES: ReadonlySet<EscrowState> = new Set([
  "RELEASED",
  "REFUNDED",
  "EXPIRED",
]);

/**
 * Is this state terminal? Standalone pure function for callers that need
 * the answer without instantiating an escrow (batch screening, transition
 * table checks) — mirrors the dataquest lifecycle's `isTerminal(state)`.
 * An unknown state (anything outside the EscrowState set) fails fast
 * instead of silently reading as "not terminal", so a typo ("funded",
 * "RELEASEDD") cannot masquerade as a live escrow.
 */
export function isTerminal(state: EscrowState): boolean {
  if (!ESCROW_STATES.has(state)) {
    throw new Error(`invalid isTerminal: unknown state "${String(state)}"`);
  }
  return TERMINAL_STATES.has(state);
}

export interface TransitionEdge {
  from: EscrowState;
  event: EscrowEvent;
  to: EscrowState;
}

/**
 * Every (from, event, to) edge of the transition table, in declaration order.
 * Single source of truth for docs/diagrams that must stay in sync with code
 * (see README's mermaid state diagram, rendered by {@link stateDiagram} and
 * verified by test/stateDiagram.test.ts / test/diagram.test.ts).
 */
export function transitionTable(): TransitionEdge[] {
  const edges: TransitionEdge[] = [];
  for (const from of Object.keys(TRANSITIONS) as EscrowState[]) {
    const row = TRANSITIONS[from];
    for (const event of Object.keys(row) as EscrowEvent[]) {
      edges.push({ from, event, to: row[event]! });
    }
  }
  return edges;
}

/**
 * Transition table as canonical JSON (declaration order, 2-space indent).
 * Committed snapshot: test/__snapshots__/transitionTable.snapshot.json.
 */
export function transitionTableJson(): string {
  return JSON.stringify(transitionTable(), null, 2) + "\n";
}

/**
 * Render the transition table as a Mermaid stateDiagram-v2 block.
 * The README embeds this output verbatim — regenerate it with
 * `npm run diagram` instead of editing the README copy by hand
 * (`node dist/src/diagram.js --check` fails on drift). The start state is
 * the first declared state and the terminal lines are the states with no
 * outgoing edges, both in declaration order, so the rendering is fully
 * determined by TRANSITIONS.
 */
export function stateDiagram(): string {
  const states = Object.keys(TRANSITIONS) as EscrowState[];
  const lines = ["```mermaid", "stateDiagram-v2", `    [*] --> ${states[0]}`];
  for (const { from, event, to } of transitionTable()) {
    lines.push(`    ${from} --> ${to} : ${event}`);
  }
  for (const state of states) {
    if (Object.keys(TRANSITIONS[state]).length === 0) {
      lines.push(`    ${state} --> [*]`);
    }
  }
  lines.push("```");
  return lines.join("\n");
}

/**
 * Arbitrated division of the still-locked balance (backlog #1449):
 * how an `ARBITRATE_SPLIT` dispatch divides the escrow between the
 * creator and the sponsor, in whole integer cents.
 *
 * - `creatorCents`: the creator's share, settled per
 *   `settlePartialReleaseCents` (platform fee charged on this leg
 *   only — see `settleArbitrationSplitCents`).
 * - `sponsorCents`: the sponsor's share, refunded in full (no fee).
 *
 * The two shares must sum exactly to the still-locked balance at
 * dispatch time (FUND total minus prior PARTIAL_RELEASE total, in
 * cents): a split divides the whole balance, so after a split
 * nothing stays locked and the escrow is terminal. Either share may
 * be zero (100/0 is a release, 0/100 a refund, both still recorded
 * as a split so the arbitration's intent stays in the audit trail),
 * but a negative or non-integer share is rejected, as is a sum that
 * does not match the locked balance — including overflow: the sum
 * is compared in `BigInt`, so two safe-integer shares whose sum
 * exceeds `Number.MAX_SAFE_INTEGER` are rejected as a mismatch
 * instead of silently rounding to a wrong total.
 */
export interface ArbitrationSplitCents {
  creatorCents: number;
  sponsorCents: number;
}

export interface EscrowHistoryEntry {
  seq: number;
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
  at: string; // ISO timestamp
  /**
   * Caller-supplied actor name for this dispatch (see
   * {@link DispatchOptions.actor}). Only present when the dispatch
   * carried an actor; `undefined` is the anonymous form. At most
   * {@link MAX_ACTOR_LENGTH} characters: `dispatch()` and the
   * snapshot/history parsers both reject longer actors, so an
   * oversized actor can never be written by the live path or smuggled
   * in through a rehydrated snapshot. Recorded
   * verbatim and covered by the hash chain, so a persisted entry whose
   * actor is rewritten breaks {@link verifyHistoryChain}. Legacy
   * (pre-RBAC) entries carry no actor and are still accepted — the
   * canonical hash serialization omits the field when absent, so
   * their hashes verify exactly as before.
   */
  actor?: string;
  /**
   * Caller-supplied human-readable note recorded on the audit entry.
   * At most {@link MAX_NOTE_LENGTH} characters: `dispatch()` and the
   * snapshot/history parsers both reject longer notes, so a note this
   * long can never be written by the live path or smuggled in through
   * a rehydrated snapshot.
   */
  note?: string | undefined;
  /**
   * Deposit amount in base currency units. Only present on FUND and
   * PARTIAL_RELEASE entries (dispatch validates it as a finite
   * non-negative number; PARTIAL_RELEASE additionally requires it to
   * be greater than zero and no larger than the still-locked balance).
   */
  amount?: number | undefined;
  /**
   * Reference to the oracle/attestation evidence behind a VERIFY_PASS —
   * e.g. a Chainlink request ID, zk proof commitment, or TEE attestation
   * quote hash. Only present on VERIFY_PASS entries (dispatch validates
   * it as a non-empty string no longer than
   * {@link MAX_EVIDENCE_LENGTH} characters, and rejects it on any other
   * event). The library cannot verify that the referenced evidence is
   * real — see {@link EscrowOptions.requireVerifyEvidence} and
   * SECURITY.md.
   */
  evidence?: string;
  /**
   * Reference to the external settlement behind a RELEASE or
   * ARBITRATE_SPLIT — e.g. a chain transaction hash, a bank transfer
   * reference, or a payout batch id. Only present on RELEASE and
   * ARBITRATE_SPLIT entries (dispatch validates it as a non-empty
   * string no longer than {@link MAX_SETTLEMENT_REF_LENGTH}
   * characters, and rejects it on any other event). On a split it
   * names the one batch carrying both legs. The library does NOT
   * verify that the referenced settlement is real — it records the
   * caller's claim so finance ops can reconcile the release against
   * the ledger, mirroring the dataquest lifecycle's `payoutRef` on
   * PAYOUT_COMPLETE entries.
   * No uniqueness is enforced: `id` is already the escrow's unique
   * key, so one ref may legitimately settle several escrows (one
   * payout batch, one bank transfer). Recorded verbatim and covered
   * by the hash chain, so a persisted entry whose ref is rewritten
   * breaks {@link verifyHistoryChain}.
   */
  settlementRef?: string;
  /**
   * Reference to the external refund behind an ARBITRATE_REFUND — e.g.
   * a bank refund reference, a payment-gateway refund id, or a payout
   * batch id. Only present on ARBITRATE_REFUND entries (dispatch
   * validates it as a non-empty string no longer than
   * {@link MAX_SETTLEMENT_REF_LENGTH} characters — the same rule as
   * `settlementRef`, one shared cap for both external references —
   * and rejects it on any other event). The mirror of
   * `settlementRef` for the refund side: the library does NOT verify
   * that the referenced refund is real — it records the caller's
   * claim so finance ops can reconcile the refund against the ledger,
   * and so a `refunded` settlement report keeps its pointer to the
   * real-world refund the way a `released` report keeps its pointer
   * to the real-world payment. No uniqueness is enforced: one ref may
   * legitimately refund several escrows (one refund batch, one bank
   * transfer). Recorded verbatim and covered by the hash chain, so a
   * persisted entry whose ref is rewritten breaks
   * {@link verifyHistoryChain}.
   */
  refundRef?: string;
  /**
   * Arbitrated split of the still-locked balance — see
   * {@link ArbitrationSplitCents}. Only present on ARBITRATE_SPLIT
   * entries (dispatch requires it there and rejects it on any other
   * event). Recorded verbatim and covered by the hash chain, so a
   * persisted entry whose split is rewritten breaks
   * {@link verifyHistoryChain}.
   */
  splitCents?: ArbitrationSplitCents;
  /**
   * Hash-chain fields (tamper evidence for persisted audit logs).
   *
   * `prevHash` links to the previous entry's `hash` (the genesis entry's
   * `prevHash` is the {@link GENESIS_PREV_HASH} constant); `hash` is the
   * SHA-256 of the canonical entry serialization concatenated with
   * `prevHash` — or, when the escrow was constructed with an
   * {@link EscrowOptions.auditKey}, the HMAC-SHA256 of the same input
   * under that key. Both are written by {@link Escrow.dispatch} and verified
   * by {@link verifyHistoryChain}. Snapshots produced before this feature
   * carry neither field and are still accepted as legacy (see
   * parseEscrowSnapshot); a snapshot that mixes chained and hashless
   * entries is rejected.
   */
  prevHash?: string;
  hash?: string;
}

/**
 * Serializable snapshot of an escrow: id + live state + append-only audit
 * history. Plain JSON (no class instances), safe to store in any document
 * store and feed back into Escrow.fromJSON().
 */
/**
 * Current snapshot schema version, written by `toJSON()` as the `v`
 * field. Snapshots produced before versioning existed carry no `v` and
 * are accepted as legacy; a snapshot carrying any other version is
 * rejected by the parser (see {@link EscrowSnapshot.v}).
 */
export const SNAPSHOT_VERSION = 1;

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of a
 * dispatch note. Notes are written verbatim into the append-only audit
 * history, and the history is serialized verbatim by `toJSON()` /
 * `historyToNdjson()` when snapshots and NDJSON logs are written to
 * disk. A multi-megabyte note would permanently inflate the persisted
 * log on every export (and its hash chain entry); a 32,768-character
 * ceiling keeps a single note well under ~128 KiB worst case while
 * remaining generous for any honest human annotation. Callers that
 * need larger payloads should store them out-of-band and reference
 * them with a payoutRef/note. Mirrors the dataquest lifecycle's
 * {@link MAX_NOTE_LENGTH} (same value, same enforcement points:
 * `dispatch()` and the snapshot/history parser).
 */
export const MAX_NOTE_LENGTH = 32_768;

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of a
 * VERIFY_PASS evidence reference. Evidence is a reference, not a
 * payload — a Chainlink request ID, a zk proof commitment, or a TEE
 * attestation quote hash is normally tens of characters — so the same
 * 32,768-character ceiling as {@link MAX_NOTE_LENGTH} is deliberately
 * generous: it keeps a single evidence reference well under ~128 KiB
 * worst case while leaving orders of magnitude of headroom over any
 * honest identifier. The cap is enforced at the same two points as
 * the note cap (`dispatch()` and the snapshot/history parser), so an
 * oversized reference can neither be written by the live path nor
 * smuggled in through a rehydrated snapshot, and it can never inflate
 * the append-only history or the signed snapshot envelope that
 * serializes it verbatim. Callers that need to point at a larger
 * artifact should store it out-of-band and reference it by ID.
 */
export const MAX_EVIDENCE_LENGTH = 32_768;

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of a
 * dispatch actor name. An actor is a short identifier — a person name
 * or service name, normally tens of characters — so 256 leaves orders
 * of magnitude of headroom over any honest value while bounding what
 * a caller can write verbatim into the append-only audit history (and
 * hence into every snapshot and NDJSON export that serializes it).
 * The cap is enforced at the same two points as the note/evidence
 * caps (`dispatch()` and the snapshot/history parser), so an oversized
 * actor can neither be written by the live path nor smuggled in
 * through a rehydrated snapshot, and it is rejected outright, never
 * silently truncated (truncation would change who the entry says
 * acted). `dispatch()` checks the length up front, before the
 * idempotency dedup and the RBAC check, so an oversized actor reports
 * the length error first and consumes no idempotency key.
 *
 * Deliberately NOT applied to {@link RolePolicy} names: a policy is
 * configuration, not audit data — it is never written into the
 * history, so a long name cannot inflate any persisted log. A role
 * name longer than this cap can simply never match a legal dispatch
 * (dispatch rejects oversized actors before the RBAC check), so it is
 * dead configuration rather than a hole, and capping the policy would
 * additionally break restore of snapshots written before this cap
 * existed that legitimately carry long role names. The asymmetry is
 * intentional and is pinned by `test/maxActorLength.test.ts`.
 */
export const MAX_ACTOR_LENGTH = 256;

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of an
 * escrow id. An id is a short identifier — the demo uses `demo-cap`,
 * a UUID is 36 characters — so 256 leaves orders of magnitude of
 * headroom over any honest value while bounding what a caller can
 * write verbatim into every history entry, snapshot, NDJSON export,
 * settlement report, and webhook payload that carries it (the id is
 * stamped on all of those). The cap is enforced at the same three
 * points an id can enter the system — the constructor, the
 * snapshot/history parser, and `Escrow.fromHistory` — so an oversized
 * id can neither be created live nor smuggled in through a rehydrated
 * snapshot or a bare history log, and it is rejected outright, never
 * silently truncated (truncation would change which escrow a log
 * belongs to). The constructor checks the length up front, next to
 * the existing non-empty check, so an oversized id reports the length
 * error before any option is consumed.
 */
export const MAX_ESCROW_ID_LENGTH = 256;

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of a
 * dispatch idempotency key. A key is a short identifier — a UUID is
 * 36 characters, the demo's keys are shorter still — so 256 leaves
 * orders of magnitude of headroom over any honest value while
 * bounding what a caller can write verbatim into the consumed-key
 * set and, through it, into every snapshot that persists that set
 * (see {@link EscrowSnapshot.idempotencyKeys}). The cap is enforced
 * at the same three points a key can enter the system — `dispatch()`,
 * constructor seeding (`EscrowOptions.idempotencyKeys`), and the
 * snapshot parser (which also covers `Escrow.fromHistory`, whose
 * keys arrive through the constructor) — so an oversized key can
 * neither be consumed live nor smuggled in through a rehydrated
 * snapshot, and it is rejected outright, never silently truncated
 * (truncation would change which deliveries the key dedupes).
 * The dispatch check runs up front, next to the existing non-empty
 * check and before the dedup lookup, so an oversized key reports
 * the length error first and consumes nothing. Same value as
 * {@link MAX_ESCROW_ID_LENGTH} and the webhook
 * `MAX_EVENT_ID_LENGTH`: all three guard short caller-supplied
 * identifiers that land in persisted artifacts.
 */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 256;

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of a
 * RELEASE settlement reference. A ref is a short identifier — a
 * chain transaction hash is 66 characters, a bank transfer reference
 * shorter still — so 256 leaves orders of magnitude of headroom over
 * any honest value while bounding what a caller can write verbatim
 * into the append-only audit history and, through it, into every
 * snapshot, NDJSON export, and settlement report that carries it.
 * The cap is enforced at the same two points as the note/evidence
 * caps (`dispatch()` and the snapshot/history parser), so an
 * oversized ref can neither be written by the live path nor smuggled
 * in through a rehydrated snapshot, and it is rejected outright,
 * never silently truncated (truncation would change which transfer
 * the reference names). Same value as the dataquest lifecycle's
 * `MAX_PAYOUT_REF_LENGTH` (256), which this mirrors; read-only
 * lookups (`escrowsBySettlementRef` / `escrowsByFilters`) deliberately
 * impose no cap — they only read a ref, never persist it.
 */
export const MAX_SETTLEMENT_REF_LENGTH = 256;

export interface EscrowSnapshot {
  /**
   * Snapshot schema version. `toJSON()` always writes the current
   * version ({@link SNAPSHOT_VERSION}). Optional in the type so legacy
   * (pre-versioning) snapshots stay representable: the parser accepts a
   * missing `v` as legacy, but a present `v` that is not exactly the
   * current version throws `unsupported snapshot version` — that is how
   * a future format evolution stays distinguishable from corruption.
   */
  v?: number;
  /**
   * Escrow identifier. At most {@link MAX_ESCROW_ID_LENGTH}
   * characters — the constructor, the snapshot parser, and
   * `Escrow.fromHistory` all reject longer ids outright, never
   * truncating them (truncation would change which escrow a log
   * belongs to).
   */
  id: string;
  state: EscrowState;
  history: EscrowHistoryEntry[];
  /**
   * Advisory deadline (canonical ISO-8601) carried over the wire only when
   * the escrow has one set — see Escrow.setDeadline. Absent means no
   * deadline, matching the live object's undefined.
   */
  deadline?: string | undefined;
  /**
   * Consumed dispatch idempotency keys (see
   * {@link DispatchOptions.idempotencyKey}), in first-consumption order.
   * `toJSON()` writes this field ONLY when at least one key has been
   * consumed, so a keyless escrow's snapshot keeps its exact legacy
   * shape. `fromJSON()` restores the set, so a dispatch replayed after
   * a restart with an already-consumed key stays a no-op — this is what
   * makes idempotency survive restarts. Duplicate entries are deduped
   * on parse (first occurrence wins); any non-array value or
   * non-string/empty entry — or an entry longer than
   * {@link MAX_IDEMPOTENCY_KEY_LENGTH} characters — throws
   * `invalid snapshot: …`.
   *
   * The schema version stays 1: the field is optional and additive, so
   * snapshots WITHOUT it (everything written before this field existed)
   * load exactly as before. The forward direction is NOT compatible by
   * construction: a snapshot carrying `idempotencyKeys` is rejected as
   * an unknown field by older parsers that predate it (see the
   * whitelist in {@link parseEscrowSnapshot}) — an old binary must not
   * silently drop the replay protection and re-execute a key.
   */
  idempotencyKeys?: string[];
  /**
   * Per-key dispatch fingerprint (see {@link IdempotencyFingerprint}),
   * present only when at least one consumed key carries one. A key
   * absent from this record is a legacy bare key: it dedupes any event
   * after restore, exactly as a seeded key does. `toJSON()` writes
   * this field ONLY when the record is non-empty, so an escrow whose
   * keys are all legacy keeps its exact legacy snapshot shape.
   * `fromJSON()` restores it (strict validation; every record key must
   * name a consumed key, every fingerprint's `event` must be known).
   * A legacy snapshot without the field restores all keys as bare.
   * The schema version stays 1: the field is an optional binding
   * record, not a format change.
   */
  idempotencyKeyFingerprints?: Record<string, IdempotencyFingerprint>;
  /**
   * Event-level RBAC policy (see {@link EscrowOptions.rolePolicy}),
   * present only when the escrow carries a non-empty policy.
   * `toJSON()` writes this field ONLY when the policy is non-empty,
   * so a policy-free escrow's snapshot keeps its exact legacy shape.
   * `fromJSON()` restores it through the same strict validation as
   * the constructor (tag `invalid snapshot`), so a tampered policy
   * in a stored snapshot is rejected, not silently applied; it is
   * validated as configuration for FUTURE dispatches and never
   * consulted against the stored history. An explicit
   * `opts.rolePolicy` passed to `fromJSON()` overrides the snapshot's
   * policy entirely (see {@link Escrow.fromJSON}).
   *
   * The schema version stays 1 for the same reason as
   * `idempotencyKeys`: the field is optional and additive, so
   * snapshots WITHOUT it load exactly as before, while a snapshot
   * carrying it is rejected as an unknown field by older parsers.
   */
  rolePolicy?: RolePolicy;
  /**
   * Deposit cap (see {@link EscrowOptions.maxDeposit}), present only
   * when the escrow carries one. `toJSON()` writes this field ONLY
   * when a cap is set, so a cap-free escrow's snapshot keeps its
   * exact legacy shape. `fromJSON()` restores it through the same
   * strict validation as the constructor (a tampered cap in a stored
   * snapshot is rejected, not silently applied); an explicit
   * `opts.maxDeposit` passed to `fromJSON()` overrides the snapshot's
   * cap entirely (see {@link Escrow.fromJSON}). `auditKey` is the
   * deliberate exception here: a secret key is NEVER written into a
   * snapshot — only the boolean flag and the numeric cap are.
   *
   * The schema version stays 1 for the same reason as
   * `idempotencyKeys`: the field is optional and additive, so
   * snapshots WITHOUT it load exactly as before, while a snapshot
   * carrying it is rejected as an unknown field by older parsers.
   */
  maxDeposit?: number;
  /**
   * Per-state visit budget (see {@link EscrowOptions.maxVisitsByState}),
   * present only when the escrow carries at least one budgeted state.
   * `toJSON()` writes this field ONLY when the map is non-empty, so a
   * budget-free escrow's snapshot keeps its exact legacy shape.
   * `fromJSON()` restores it through the same strict validation as
   * the constructor (tag `invalid snapshot`), so a tampered budget in
   * a stored snapshot is rejected, not silently applied; an explicit
   * `opts.maxVisitsByState` passed to `fromJSON()` overrides the
   * snapshot's budget entirely (see {@link Escrow.fromJSON}). The
   * used count is NOT stored: it is derived from the history (1 for
   * the initial state plus 1 per entry landing in the state), so a
   * restored escrow resumes with the exact count the live escrow had
   * — the budget can never drift from the audit log.
   *
   * The schema version stays 1 for the same reason as
   * `idempotencyKeys`: the field is optional and additive, so
   * snapshots WITHOUT it load exactly as before, while a snapshot
   * carrying it is rejected as an unknown field by older parsers.
   */
  maxVisitsByState?: Partial<Record<EscrowState, number>>;
  /**
   * Verify-evidence gate (see {@link EscrowOptions.requireVerifyEvidence}),
   * present only when the gate is enabled. `toJSON()` writes this
   * field ONLY when true, so a gate-off escrow's snapshot keeps its
   * exact legacy shape. `fromJSON()` restores it the same way as
   * `maxDeposit` (strict boolean validation; an explicit
   * `opts.requireVerifyEvidence` overrides the snapshot's value).
   * The schema version stays 1 for the same reason as `maxDeposit`.
   */
  requireVerifyEvidence?: boolean;
  /**
   * Audit-attribution gate (see {@link EscrowOptions.requireActor}),
   * present only when the gate is enabled. `toJSON()` writes this
   * field ONLY when true, so a gate-off escrow's snapshot keeps its
   * exact legacy shape. `fromJSON()` restores it the same way as
   * `requireVerifyEvidence` (strict boolean validation; an explicit
   * `opts.requireActor` overrides the snapshot's value). A legacy
   * snapshot without the field restores with the gate off — the
   * pre-#1078 shape, in which a restored escrow silently lost the
   * gate and accepted anonymous dispatches it would previously
   * have rejected. The schema version stays 1 for the same reason
   * as `requireVerifyEvidence`.
   */
  requireActor?: boolean;
  /**
   * Settlement-reference gate (see {@link EscrowOptions.requireSettlementRef}),
   * present only when the gate is enabled. `toJSON()` writes this
   * field ONLY when true, so a gate-off escrow's snapshot keeps its
   * exact legacy shape. `fromJSON()` restores it the same way as
   * `requireActor` (strict boolean validation; an explicit
   * `opts.requireSettlementRef` overrides the snapshot's value). A legacy
   * snapshot without the field restores with the gate off — the
   * pre-#1256 shape, in which a restored escrow silently lost the
   * gate and accepted a reference-free RELEASE it would previously
   * have rejected. The schema version stays 1 for the same reason
   * as `requireVerifyEvidence`.
   */
  requireSettlementRef?: boolean;
  /**
   * Refund-reference gate (see {@link EscrowOptions.requireRefundRef}),
   * present only when the gate is enabled. `toJSON()` writes this
   * field ONLY when true, so a gate-off escrow's snapshot keeps its
   * exact legacy shape. `fromJSON()` restores it the same way as
   * `requireSettlementRef` (strict boolean validation; an explicit
   * `opts.requireRefundRef` overrides the snapshot's value). A legacy
   * snapshot without the field restores with the gate off — the
   * pre-#1256 shape, in which a restored escrow silently lost the
   * gate and accepted a reference-free ARBITRATE_REFUND it would
   * previously have rejected. The schema version stays 1 for the
   * same reason as `requireVerifyEvidence`.
   */
  requireRefundRef?: boolean;
}

/**
 * Integrity-protected form of an {@link EscrowSnapshot}, produced by
 * `Escrow.exportSignedSnapshot(secret)` and consumed by
 * `Escrow.restoreSignedSnapshot(envelope, secret, opts?)` (see those
 * methods for the exact contract). Same envelope shape as the sibling
 * `SettlementEventDedupe` signed snapshot
 * (`SettlementEventDedupeSignedSnapshotEnvelope`, backlog #1010) and
 * the rfc9421 `ReplayCache` signed snapshot.
 *
 * - `v`: envelope format version. Only `1` exists; restore rejects
 *   any other value (including a missing `v`) instead of guessing.
 * - `snapshot`: the wrapped {@link EscrowSnapshot}, exactly as
 *   `toJSON()` produces it.
 * - `mac`: lowercase hex HMAC-SHA256 over the canonical JSON of
 *   `snapshot` (object keys sorted recursively, array order
 *   preserved) under the caller's secret — or, when `expiresAt`
 *   is present, over the canonical JSON of
 *   `{ expiresAt, snapshot }`, so the expiry timestamp is inside
 *   the MAC coverage and cannot be extended without the secret.
 * - `expiresAt`: optional canonical ISO-8601 UTC timestamp. When
 *   present the envelope restores only while `now <= expiresAt`
 *   (`now > expiresAt` is expired, checked after the MAC so a
 *   tampered `expiresAt` fails as a MAC mismatch first); absent
 *   means the envelope never expires, exactly as before this
 *   field existed — envelopes exported without it verify
 *   unchanged.
 *
 * Why this exists: the audit hash chain covers the history entries
 * only — the snapshot-level fields (`state`, `deadline`,
 * `rolePolicy`, `idempotencyKeys`, `maxDeposit`,
 * `requireVerifyEvidence`, `requireActor`, `requireSettlementRef`,
 * `requireRefundRef`) sit outside the chain, so a rewritten
 * persisted snapshot could push a deadline back, loosen a policy,
 * clear consumed idempotency keys, or lift a deposit cap without
 * breaking any history link. The envelope MAC covers the whole
 * snapshot, so any such rewrite fails closed at restore.
 *
 * The envelope carries no secret: the secret is caller configuration,
 * never persisted in the envelope, and the same secret must be
 * supplied at restore time. An envelope with any other field is
 * rejected, so a caller cannot smuggle extra data (including a
 * secret) past restore. The MAC is integrity protection only — it
 * proves the snapshot was not rewritten by anyone without the
 * secret — not confidentiality: the snapshot contents are plain
 * JSON, and the envelope itself is plain JSON. A caller that needs
 * the snapshot kept private must encrypt it separately; this
 * envelope does not. The envelope secret need not equal the
 * escrow's `auditKey` (they protect different things — the chain
 * and the snapshot envelope — and are managed independently);
 * `opts.auditKey` is still handed to `fromJSON` on restore so a
 * keyed history chain re-verifies.
 */
export interface EscrowSignedSnapshotEnvelope {
  v: 1;
  snapshot: EscrowSnapshot;
  expiresAt?: string;
  mac: string;
}

/**
 * Options for `Escrow.exportSignedSnapshot(secret, opts?)`
 * (backlog #1103): an optional expiry for the envelope. Exactly one
 * of `expiresAt` / `maxAgeMs` may be set; `now` is only used with
 * `maxAgeMs`. The resolved timestamp is written into the envelope
 * and covered by its MAC, so it cannot be extended without the
 * secret. An envelope exported with neither option never expires.
 * Unknown option keys fail closed (backlog #1284): a typo'd
 * `expiry` is reported as itself instead of silently producing a
 * never-expiring envelope.
 */
export interface EscrowExportSignedSnapshotOptions {
  /**
   * Absolute expiry for the envelope, a canonical ISO-8601 UTC
   * timestamp string (`new Date(ms).toISOString()` form — exactly
   * what `Date.parse` round-trips). Mutually exclusive with
   * `maxAgeMs`.
   */
  expiresAt?: string;
  /**
   * Relative expiry in milliseconds from `now` (below): the
   * envelope's `expiresAt` is set to
   * `new Date(now + maxAgeMs).toISOString()`. Mutually exclusive
   * with `expiresAt`. Must be a positive finite number.
   */
  maxAgeMs?: number;
  /**
   * Clock override (milliseconds since the epoch) used only with
   * `maxAgeMs` to compute `expiresAt`; defaults to `Date.now()`.
   * Inject a fixed time for deterministic tests. Supplying it
   * without `maxAgeMs` is a configuration error — there is nothing
   * for it to compute.
   */
  now?: number;
}

/**
 * Options for `Escrow.restoreSignedSnapshot(envelope, secret,
 * opts?)`: the {@link EscrowOptions} passed straight through
 * to `fromJSON` (including `opts.auditKey`), plus the clock used
 * for the envelope-expiry check.
 */
export interface EscrowRestoreSignedSnapshotOptions extends EscrowOptions {
  /**
   * Clock override (milliseconds since the epoch) for the
   * `expiresAt` check; defaults to `Date.now()`. An envelope is
   * expired only when `now > Date.parse(expiresAt)` — restoring at
   * exactly `expiresAt` still succeeds, the same inclusive
   * boundary the settlement webhook freshness window uses
   * (`now - at > maxAgeMs` fails).
   */
  now?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Snapshot field whitelists for {@link parseEscrowSnapshot} (fail-closed
 * strict parsing). A field outside these sets is rejected, never
 * silently dropped: a typo'd `deadline` (e.g. `deadlline`) would
 * otherwise parse as "no deadline" and the escrow would never look
 * overdue to a watchdog, and a typo'd entry `amount` (`amout`) would
 * parse as a FUND entry carrying no money. `toJSON()` only ever
 * produces fields inside these whitelists, so its output always passes.
 */
const SNAPSHOT_FIELDS = new Set([
  "v",
  "id",
  "state",
  "history",
  "deadline",
  "idempotencyKeys",
  "idempotencyKeyFingerprints",
  "rolePolicy",
  "maxDeposit",
  "maxVisitsByState",
  "requireVerifyEvidence",
  "requireActor",
  "requireSettlementRef",
  "requireRefundRef",
]);

/**
 * Constructor option whitelist for `new Escrow(id, opts)` (fail-closed
 * strict parsing). A field outside this set is rejected, never silently
 * dropped: a typo'd `maxDeposit` (e.g. `maxDepost`) would otherwise parse
 * as "no cap" and quietly disable the deposit-cap risk control. Mirrors
 * the snapshot-side unknown-field rule from #132 (`SNAPSHOT_FIELDS`),
 * but on the more dangerous side: constructor options are live risk
 * controls (deposit cap, verify-evidence gate, audit key, RBAC), so a
 * misspelled key is worse here than in a snapshot. `Escrow.fromJSON`
 * funnels its `opts` through the same constructor, so the restore path
 * gets the same protection.
 */
const ESCROW_OPTION_FIELDS = new Set([
  "requireVerifyEvidence",
  "maxDeposit",
  "maxVisitsByState",
  "auditKey",
  "rolePolicy",
  "requireActor",
  "requireSettlementRef",
  "requireRefundRef",
  "deadline",
  "idempotencyKeys",
  "idempotencyKeyFingerprints",
]);

/**
 * Allowlist of `EscrowExportSignedSnapshotOptions` keys (#1284).
 * The set must stay in lockstep with the interface; adding a field
 * there without adding it here makes the new option unusable.
 */
const ESCROW_SIGNED_SNAPSHOT_EXPORT_OPTION_FIELDS = new Set([
  "expiresAt",
  "maxAgeMs",
  "now",
]);

/**
 * Allowlist of `DispatchOptions` keys, enforced by {@link Escrow.dispatch}
 * (#1254). Unknown keys fail closed before any field is read: a typo'd
 * `idempotencykey` would otherwise silently drop the idempotency dedupe,
 * and a typo'd `actorr` would silently drop the audit attribution — the
 * same silent-config-loss class the constructor-side unknown-field rule
 * (#548, `ESCROW_OPTION_FIELDS`) already closes, moved from construction
 * time to every dispatch. The set must stay in lockstep with the
 * `DispatchOptions` interface; adding a field there without adding it
 * here makes the new option unusable.
 */
const DISPATCH_OPTION_FIELDS = new Set([
  "actor",
  "idempotencyKey",
  "evidence",
  "settlementRef",
  "refundRef",
  "split",
  "at",
  "expectedSeq",
]);

/**
 * Validate a list of idempotency keys into a deduped set.
 *
 * `undefined` means "no keys" (the default). Otherwise the value must be
 * an array of non-empty strings no longer than
 * {@link MAX_IDEMPOTENCY_KEY_LENGTH} characters — the same bar
 * dispatch() applies to a single key. Duplicates are deduped (first
 * occurrence wins, preserving insertion order for snapshot round-trips),
 * mirroring the dataquest lifecycle's `assertIdempotencyKeys`.
 * Anything else throws `<tag>: idempotencyKeys …`. An oversized key is
 * rejected outright, never truncated: truncation would change which
 * deliveries the key dedupes.
 */
function assertIdempotencyKeys(value: unknown, tag: string): Set<string> {
  const keys = new Set<string>();
  if (value === undefined) return keys;
  if (!Array.isArray(value)) {
    throw new Error(
      `${tag}: idempotencyKeys must be an array of non-empty strings, got ${typeof value}`
    );
  }
  for (const key of value) {
    if (typeof key !== "string" || key.length === 0) {
      throw new Error(
        `${tag}: idempotencyKeys entries must be non-empty strings, got ${JSON.stringify(key)}`
      );
    }
    if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new Error(
        `${tag}: idempotencyKeys entries must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters, got ${key.length}`
      );
    }
    keys.add(key);
  }
  return keys;
}

/**
 * Validate a snapshot's `idempotencyKeys` field into a deduped set.
 *
 * `undefined` means "no keys consumed" (the legacy shape). Otherwise the
 * value must be an array of non-empty strings no longer than
 * {@link MAX_IDEMPOTENCY_KEY_LENGTH} characters — the same bar
 * dispatch() applies to a single key. Duplicates are deduped (first
 * occurrence wins, preserving insertion order for snapshot round-trips),
 * mirroring the dataquest lifecycle's `assertIdempotencyKeys`. Anything
 * else throws `invalid snapshot: idempotencyKeys …`: a tampered key
 * list is rejected, never silently trusted or dropped.
 */
function parseSnapshotIdempotencyKeys(value: unknown): Set<string> {
  return assertIdempotencyKeys(value, "invalid snapshot");
}

/**
 * The dispatch a consumed idempotency key is bound to (backlog #1508,
 * the escrow mirror of dataquest #1424): the event it first executed,
 * plus the payload fields that identify that execution — `actor`,
 * `amount`, `settlementRef`, `refundRef`, `splitCents`, `evidence`,
 * each recorded only when the dispatch carried it. `amount` is the
 * positional dispatch amount (see {@link Escrow.dispatch}): it is
 * recorded after the cent rounding dispatch applies to FUND and
 * PARTIAL_RELEASE amounts, so two dispatches that record the same
 * cent value are the same dispatch even when the caller's raw
 * sub-cent inputs differed. `splitCents` belongs here for the same
 * reason `settlementRef` does: the split amounts ARE the
 * ARBITRATE_SPLIT event, so a retry dividing the balance differently
 * is a different arbitration, not a redelivery of the first ruling.
 * `evidence` belongs here for the same reason: the cited basis
 * identifies the VERIFY_PASS decision, so a retry citing different
 * evidence is a different dispatch.
 *
 * `at` and `expectedSeq` are deliberately NOT part of the fingerprint:
 * a legitimate retry may legitimately carry a fresh timestamp or a
 * fresh seq, and binding those would turn a retry into a conflict.
 * `note` is excluded for the same reason a fingerprint is about the
 * payment identity of the dispatch, not its annotation: two retries
 * of one release that differ only in their note are the same dispatch.
 *
 * A key with no fingerprint is a legacy key: it was seeded through
 * `EscrowOptions.idempotencyKeys` (or restored from a snapshot
 * written before fingerprints existed), and it keeps the pre-#1508
 * any-event no-op — the binding only exists where the fingerprint
 * was recorded, never invented after the fact.
 */
export interface IdempotencyFingerprint {
  event: EscrowEvent;
  actor?: string;
  amount?: number;
  settlementRef?: string;
  refundRef?: string;
  splitCents?: ArbitrationSplitCents;
  evidence?: string;
}

/** Whitelist of {@link IdempotencyFingerprint} field names. */
const IDEMPOTENCY_FINGERPRINT_FIELDS = new Set([
  "event",
  "actor",
  "amount",
  "settlementRef",
  "refundRef",
  "splitCents",
  "evidence",
]);

/**
 * Build the fingerprint a dispatch records when its idempotency key is
 * consumed: the event plus exactly the payload fields the dispatch
 * carried (see {@link IdempotencyFingerprint} for what is excluded and
 * why). `amount` is normalized with `round2` when it is a finite
 * number, so the fingerprint is the amount dispatch records, not the
 * caller's raw sub-cent input — the builder is called at the dedupe
 * check (where the amount is still raw) and again at the consume
 * point (where dispatch has already rounded it), and `round2` is
 * idempotent, so both calls agree. Called at both points so the
 * stored fingerprint is always the one the check compared against.
 */
function buildIdempotencyFingerprint(
  event: EscrowEvent,
  amount: number | undefined,
  opts?: DispatchOptions,
): IdempotencyFingerprint {
  const fingerprint: IdempotencyFingerprint = { event };
  if (opts?.actor !== undefined) fingerprint.actor = opts.actor;
  if (amount !== undefined) {
    fingerprint.amount =
      typeof amount === "number" && Number.isFinite(amount)
        ? round2(amount)
        : amount;
  }
  if (opts?.settlementRef !== undefined)
    fingerprint.settlementRef = opts.settlementRef;
  if (opts?.refundRef !== undefined) fingerprint.refundRef = opts.refundRef;
  if (opts?.split !== undefined) {
    const split = opts.split;
    if (
      typeof split === "object" &&
      split !== null &&
      !Array.isArray(split)
    ) {
      fingerprint.splitCents = {
        creatorCents: (split as ArbitrationSplitCents).creatorCents,
        sponsorCents: (split as ArbitrationSplitCents).sponsorCents,
      };
    }
  }
  if (opts?.evidence !== undefined) fingerprint.evidence = opts.evidence;
  return fingerprint;
}

/**
 * Two fingerprints are the same dispatch when every recorded field
 * matches: `undefined` (field absent) compares equal to `undefined`,
 * so a retry that omits a field the first call omitted still matches,
 * while a retry that adds or changes any recorded field does not.
 * Amounts compare by numeric value — `100` and `100.0` are the same
 * double, so they are the same fingerprint.
 */
function sameIdempotencyFingerprint(
  a: IdempotencyFingerprint,
  b: IdempotencyFingerprint,
): boolean {
  return (
    a.event === b.event &&
    a.actor === b.actor &&
    a.amount === b.amount &&
    a.settlementRef === b.settlementRef &&
    a.refundRef === b.refundRef &&
    sameSplitCents(a.splitCents, b.splitCents) &&
    a.evidence === b.evidence
  );
}

/** Split comparison for {@link sameIdempotencyFingerprint}. */
function sameSplitCents(
  a: ArbitrationSplitCents | undefined,
  b: ArbitrationSplitCents | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.creatorCents === b.creatorCents && a.sponsorCents === b.sponsorCents
  );
}

/**
 * Detached copy of a fingerprint (the nested `splitCents` is copied
 * too), so a caller that mutates a snapshot returned by `toJSON()`
 * cannot rewrite the binding the live escrow enforces.
 */
function detachIdempotencyFingerprint(
  fingerprint: IdempotencyFingerprint,
): IdempotencyFingerprint {
  return {
    ...fingerprint,
    ...(fingerprint.splitCents !== undefined
      ? { splitCents: { ...fingerprint.splitCents } }
      : {}),
  };
}

/**
 * Validate a per-key fingerprint record into a map.
 *
 * `undefined` means "no fingerprints" (the default — every key is a
 * legacy bare key). Otherwise the value must be a plain record mapping
 * consumed-key strings to {@link IdempotencyFingerprint} objects, and
 * every record key must already be present in `keys` (the consumed-key
 * list validated by {@link assertIdempotencyKeys}): a fingerprint for
 * a key the escrow never consumed is inconsistent data, rejected
 * fail-closed rather than silently stored. Each fingerprint's `event`
 * must be a known {@link EscrowEvent} — a fingerprint naming an event
 * the machine does not know can never match a real dispatch, so it is
 * rejected here instead of persisting as dead data. The payload fields
 * take the same bar the history-entry parser applies to the same
 * fields (non-empty strings within their length caps, finite
 * non-negative amounts, a well-shaped split); an unknown fingerprint
 * field is rejected, never silently dropped. Anything else throws
 * `<tag>: idempotencyKeyFingerprints …`. Mirrors the dataquest
 * lifecycle's `assertIdempotencyKeyFingerprints` (backlog #1424).
 */
function assertIdempotencyKeyFingerprints(
  value: unknown,
  tag: string,
  keys: Set<string>,
): Map<string, IdempotencyFingerprint> {
  const fingerprints = new Map<string, IdempotencyFingerprint>();
  if (value === undefined) return fingerprints;
  if (!isRecord(value)) {
    throw new Error(
      `${tag}: idempotencyKeyFingerprints must be an object mapping idempotency keys to fingerprints, got ${typeof value}`,
    );
  }
  for (const [key, raw] of Object.entries(value)) {
    if (typeof key !== "string" || key.length === 0) {
      throw new Error(
        `${tag}: idempotencyKeyFingerprints keys must be non-empty strings, got ${JSON.stringify(key)}`,
      );
    }
    if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new Error(
        `${tag}: idempotencyKeyFingerprints keys must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters, got ${key.length}`,
      );
    }
    if (!keys.has(key)) {
      throw new Error(
        `${tag}: idempotencyKeyFingerprints key ${JSON.stringify(key)} has no matching idempotencyKeys entry`,
      );
    }
    if (!isRecord(raw)) {
      throw new Error(
        `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] must be an object`,
      );
    }
    for (const field of Object.keys(raw)) {
      if (!IDEMPOTENCY_FINGERPRINT_FIELDS.has(field)) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] has unknown field "${field}"`,
        );
      }
    }
    if (!ESCROW_EVENTS.has(raw.event as EscrowEvent)) {
      throw new Error(
        `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] has unknown event ${String(raw.event)}`,
      );
    }
    const fingerprint: IdempotencyFingerprint = {
      event: raw.event as EscrowEvent,
    };
    if (raw.actor !== undefined) {
      if (typeof raw.actor !== "string" || raw.actor.length === 0) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] actor must be a non-empty string, got ${JSON.stringify(raw.actor)}`,
        );
      }
      if (raw.actor.length > MAX_ACTOR_LENGTH) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${raw.actor.length}`,
        );
      }
      fingerprint.actor = raw.actor;
    }
    if (raw.amount !== undefined) {
      if (
        typeof raw.amount !== "number" ||
        !Number.isFinite(raw.amount) ||
        raw.amount < 0
      ) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] amount must be a non-negative finite number, got ${String(raw.amount)}`,
        );
      }
      fingerprint.amount = raw.amount;
    }
    if (raw.settlementRef !== undefined) {
      if (
        typeof raw.settlementRef !== "string" ||
        raw.settlementRef.length === 0
      ) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] settlementRef must be a non-empty string, got ${JSON.stringify(raw.settlementRef)}`,
        );
      }
      if (raw.settlementRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${raw.settlementRef.length}`,
        );
      }
      fingerprint.settlementRef = raw.settlementRef;
    }
    if (raw.refundRef !== undefined) {
      if (typeof raw.refundRef !== "string" || raw.refundRef.length === 0) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] refundRef must be a non-empty string, got ${JSON.stringify(raw.refundRef)}`,
        );
      }
      if (raw.refundRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${raw.refundRef.length}`,
        );
      }
      fingerprint.refundRef = raw.refundRef;
    }
    if (raw.splitCents !== undefined) {
      const split = raw.splitCents;
      if (
        typeof split !== "object" ||
        split === null ||
        Array.isArray(split)
      ) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] splitCents must be an object { creatorCents, sponsorCents }, got ${Array.isArray(split) ? "array" : typeof split}`,
        );
      }
      for (const field of Object.keys(split)) {
        if (field !== "creatorCents" && field !== "sponsorCents") {
          throw new Error(
            `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] splitCents has unknown field "${field}"`,
          );
        }
      }
      const { creatorCents, sponsorCents } = split as {
        creatorCents?: unknown;
        sponsorCents?: unknown;
      };
      if (
        !Number.isSafeInteger(creatorCents) ||
        (creatorCents as number) < 0
      ) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] splitCents creatorCents must be a non-negative safe integer number of cents, got ${JSON.stringify(creatorCents)}`,
        );
      }
      if (
        !Number.isSafeInteger(sponsorCents) ||
        (sponsorCents as number) < 0
      ) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] splitCents sponsorCents must be a non-negative safe integer number of cents, got ${JSON.stringify(sponsorCents)}`,
        );
      }
      fingerprint.splitCents = {
        creatorCents: creatorCents as number,
        sponsorCents: sponsorCents as number,
      };
    }
    if (raw.evidence !== undefined) {
      if (typeof raw.evidence !== "string" || raw.evidence.length === 0) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] evidence must be a non-empty string, got ${JSON.stringify(raw.evidence)}`,
        );
      }
      if (raw.evidence.length > MAX_EVIDENCE_LENGTH) {
        throw new Error(
          `${tag}: idempotencyKeyFingerprints[${JSON.stringify(key)}] evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${raw.evidence.length}`,
        );
      }
      fingerprint.evidence = raw.evidence;
    }
    fingerprints.set(key, fingerprint);
  }
  return fingerprints;
}

/**
 * Validate an arbitrated split into a normalized `{ creatorCents,
 * sponsorCents }` pair (backlog #1449).
 *
 * The value must be a plain object with exactly those two fields,
 * each a non-negative safe integer number of cents — a negative,
 * fractional, or non-numeric share is a caller error, never a
 * rounding, and an unknown extra field fails closed (a typo'd
 * `creatorCent` must not silently become a zero share). The SUM
 * against the locked balance is NOT checked here: it needs the
 * live escrow's history, so `dispatch()` checks it at the
 * amount-check step while this shape bar runs at the option-shape
 * step (and the parsers run it at entry validation). Callers pass
 * the tag for their boundary (`invalid dispatch options` at
 * dispatch, `invalid history:` / `invalid snapshot:` on parse).
 * Returns a detached copy, so a caller that mutates its object
 * after dispatch cannot rewrite the recorded split.
 */
function assertSplitCents(
  value: unknown,
  tag: string
): ArbitrationSplitCents {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      `${tag}: split must be an object { creatorCents, sponsorCents }, got ${Array.isArray(value) ? "array" : typeof value}`
    );
  }
  for (const key of Object.keys(value)) {
    if (key !== "creatorCents" && key !== "sponsorCents") {
      throw new Error(`${tag}: split has unknown field "${key}"`);
    }
  }
  const { creatorCents, sponsorCents } = value as {
    creatorCents?: unknown;
    sponsorCents?: unknown;
  };
  if (!Number.isSafeInteger(creatorCents) || (creatorCents as number) < 0) {
    throw new Error(
      `${tag}: split creatorCents must be a non-negative safe integer number of cents, got ${JSON.stringify(creatorCents)}`
    );
  }
  if (!Number.isSafeInteger(sponsorCents) || (sponsorCents as number) < 0) {
    throw new Error(
      `${tag}: split sponsorCents must be a non-negative safe integer number of cents, got ${JSON.stringify(sponsorCents)}`
    );
  }
  return {
    creatorCents: creatorCents as number,
    sponsorCents: sponsorCents as number,
  };
}
const HISTORY_ENTRY_FIELDS = new Set([
  "seq",
  "event",
  "from",
  "to",
  "at",
  "actor",
  "note",
  "amount",
  "evidence",
  "settlementRef",
  "refundRef",
  "splitCents",
  "prevHash",
  "hash",
]);

/**
 * Event-level RBAC policy: which actor names may dispatch which events.
 *
 * The map is partial — an event absent from the policy is unrestricted
 * (any caller, with or without an actor). An event present in the policy
 * requires `dispatch` to carry an `actor` that exactly matches one of the
 * listed names (exact string equality, case-sensitive); anything else
 * throws `actor not authorized for …`.
 *
 * This is a caller-supplied allowlist, not identity authentication: the
 * library cannot verify who the caller really is — the caller asserts
 * the actor string and nothing checks it. It only guarantees the audit
 * trail records the actor string it was given, and that dispatches
 * violating the declared policy never happen. The policy is escrow
 * configuration that survives `toJSON()`/`fromJSON()` round-trips
 * (like `requireVerifyEvidence`/`maxDeposit`/`requireActor`, and unlike `auditKey`,
 * which is never stored — see {@link EscrowSnapshot.rolePolicy}).
 *
 * Policy names are NOT capped at {@link MAX_ACTOR_LENGTH}: the cap
 * guards the append-only history, and a policy name is never written
 * there — and a name longer than the cap can never match a legal
 * dispatch anyway (dispatch rejects oversized actors before the RBAC
 * check), so it is dead configuration, not a hole. See
 * {@link MAX_ACTOR_LENGTH} for the full reasoning.
 */
export type RolePolicy = Partial<Record<EscrowEvent, string[]>>;

/**
 * Validate a per-state visit budget into a normalized lookup map.
 *
 * `undefined` means "no budgets" (the default: every state unlimited).
 * Otherwise the value must be a plain record whose keys are known states
 * and whose values are positive integers — 0 is rejected, not just
 * non-integers: the escrow's initial state already counts as one visit,
 * so a 0 budget could never admit even the state the escrow starts in.
 * Anything else throws `<tag>: maxVisitsByState …`, fail-fast at
 * construction, so a bad map can never produce an escrow that looks
 * budgeted but is not. An empty map is legal and means "no budgets".
 * Mirrors the dataquest lifecycle's `assertMaxVisitsByState` wording;
 * callers pass the tag for their boundary (`invalid option` at
 * construction, `invalid snapshot` on restore).
 */
function assertMaxVisitsByState(
  value: unknown,
  tag: string
): Map<EscrowState, number> {
  const budgets = new Map<EscrowState, number>();
  if (value === undefined) return budgets;
  if (!isRecord(value)) {
    throw new Error(
      `${tag}: maxVisitsByState must be an object, got ${typeof value}`
    );
  }
  for (const [state, budget] of Object.entries(value)) {
    if (!ESCROW_STATES.has(state as EscrowState)) {
      throw new Error(
        `${tag}: maxVisitsByState has unknown state ${state}`
      );
    }
    if (
      typeof budget !== "number" ||
      !Number.isInteger(budget) ||
      budget < 1
    ) {
      throw new Error(
        `${tag}: maxVisitsByState[${state}] must be a positive integer, got ${String(budget)}`
      );
    }
    budgets.set(state as EscrowState, budget);
  }
  return budgets;
}

/**
 * Validate an event-level RBAC policy into a normalized lookup map.
 *
 * `undefined` means "no policy" (the default: every event unrestricted).
 * Otherwise the value must be a plain record whose keys are known events
 * and whose values are non-empty arrays of non-empty role/actor strings.
 * Anything else throws `<tag>: rolePolicy …`. Duplicate role names are
 * harmless (deduped). Mirrors the dataquest lifecycle's
 * `assertRolePolicy` wording; callers pass the tag for their boundary
 * (`invalid option` at construction, `invalid snapshot` on restore).
 */
function assertRolePolicy(
  value: unknown,
  tag: string
): Map<EscrowEvent, string[]> {
  const policy = new Map<EscrowEvent, string[]>();
  if (value === undefined) return policy;
  if (!isRecord(value)) {
    throw new Error(`${tag}: rolePolicy must be an object, got ${typeof value}`);
  }
  for (const [event, roles] of Object.entries(value)) {
    if (!ESCROW_EVENTS.has(event as EscrowEvent)) {
      throw new Error(`${tag}: rolePolicy has unknown event ${event}`);
    }
    if (!Array.isArray(roles) || roles.length === 0) {
      throw new Error(
        `${tag}: rolePolicy[${event}] must be a non-empty array of role names`
      );
    }
    const seen: string[] = [];
    for (const role of roles) {
      if (typeof role !== "string" || role.length === 0) {
        throw new Error(
          `${tag}: rolePolicy[${event}] roles must be non-empty strings, got ${JSON.stringify(role)}`
        );
      }
      if (!seen.includes(role)) seen.push(role);
    }
    policy.set(event as EscrowEvent, seen);
  }
  return policy;
}

/**
 * Validate the `requireActor` constructor option.
 *
 * `undefined` means "advisory" (the default: anonymous dispatches are
 * legal). Otherwise the value must be a boolean — anything else throws
 * `<tag>: requireActor must be a boolean, …`. Mirrors the dataquest
 * lifecycle's `assertRequireActor` wording; callers pass the tag for
 * their boundary (`invalid option` at construction).
 */
function assertRequireActor(value: unknown, tag: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(
      `${tag}: requireActor must be a boolean, got ${String(value)}`
    );
  }
  return value;
}

/**
 * Validate the `requireSettlementRef` constructor option.
 *
 * `undefined` means "advisory" (the default: a RELEASE without a
 * settlement reference is legal). Otherwise the value must be a
 * boolean — anything else throws
 * `<tag>: requireSettlementRef must be a boolean, …`. Mirrors the
 * dataquest lifecycle's `assertRequirePayoutRef` wording; callers
 * pass the tag for their boundary (`invalid option` at construction).
 */
function assertRequireSettlementRef(value: unknown, tag: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(
      `${tag}: requireSettlementRef must be a boolean, got ${String(value)}`
    );
  }
  return value;
}

/**
 * Validate the `requireRefundRef` constructor option.
 *
 * `undefined` means "advisory" (the default: an ARBITRATE_REFUND
 * without a refund reference is legal). Otherwise the value must be
 * a boolean — anything else throws
 * `<tag>: requireRefundRef must be a boolean, …`. The refund-side
 * mirror of {@link assertRequireSettlementRef}, built on the
 * `refundRef` field from #1123.
 */
function assertRequireRefundRef(value: unknown, tag: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new Error(
      `${tag}: requireRefundRef must be a boolean, got ${String(value)}`
    );
  }
  return value;
}

const ESCROW_STATES = new Set<EscrowState>(
  Object.keys(TRANSITIONS) as EscrowState[]
);
const ESCROW_EVENTS = new Set<EscrowEvent>(
  Object.values(TRANSITIONS).flatMap((row) => Object.keys(row)) as EscrowEvent[]
);

function isCanonicalIso(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const ms = Date.parse(s);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === s;
}

/**
 * Fail-fast validation + normalization for the watchdog executors'
 * optional `at` timestamp ({@link expireOverdueEscrows},
 * {@link actOnStaleEscrows}).
 *
 * A `Date` is normalized with `toISOString()` (already canonical
 * form); a string must already be canonical ISO-8601 — dispatch's
 * own `at` bar. Anything else — a non-string/non-Date value, an
 * invalid Date, a non-canonical string — throws `invalid at: …`
 * before any escrow is touched, so a bad pin can never half-stamp a
 * batch. `undefined` means "no pin": the caller falls back to the
 * screening `now` (the #552 semantic), never to the wall clock.
 * Mirrors dataquest's `resolveWatchdogAt` (same wording, same bar),
 * except the fallback: dataquest's executors stamp the wall clock
 * when unpinned, while this repo's executors pin the screening
 * `now` when unpinned.
 */
function resolveWatchdogAt(at: Date | string | undefined): string | undefined {
  if (at === undefined) return undefined;
  if (at instanceof Date) {
    if (!Number.isFinite(at.getTime())) {
      throw new Error("invalid at: expected a valid Date");
    }
    return at.toISOString();
  }
  if (typeof at === "string" && isCanonicalIso(at)) return at;
  throw new Error(
    `invalid at: expected a canonical ISO-8601 string or a valid Date, got ${
      typeof at === "string" ? JSON.stringify(at) : String(at)
    }`,
  );
}

/**
 * Parse and strictly validate an untrusted value into an EscrowSnapshot.
 *
 * Throws with a specific message on the first problem found:
 *  - not an object / missing or empty id / unknown state
 *  - history entry shape violations (seq, event, from, to, at)
 *  - seq must restart at 1 and increment by 1 with no gaps
 *  - the from/to chain must be continuous, start at CREATED, and land on
 *    the snapshot's state
 *  - every (from, event) -> to edge must be a legal transition edge
 *  - timestamps must be canonical ISO-8601 and non-decreasing
 *  - `amount`, when present, must be a finite non-negative number and may
 *    only appear on FUND and PARTIAL_RELEASE entries
 *  - `note`, when present, must be a string no longer than
 *    {@link MAX_NOTE_LENGTH} characters (oversized notes in an
 *    untrusted log are malformed — the same bar dispatch() applies)
 *  - `evidence`, when present, must be a non-empty string no longer
 *    than {@link MAX_EVIDENCE_LENGTH} characters and may only
 *    appear on VERIFY_PASS entries (oversized evidence in an
 *    untrusted log is malformed — the same bar dispatch() applies)
 *  - `settlementRef`, when present, must be a non-empty string no
 *    longer than {@link MAX_SETTLEMENT_REF_LENGTH} characters and
 *    may only appear on RELEASE and ARBITRATE_SPLIT entries
 *    (oversized refs in an untrusted log are malformed — the same
 *    bar dispatch() applies)
 *  - `refundRef`, when present, must be a non-empty string no
 *    longer than {@link MAX_SETTLEMENT_REF_LENGTH} characters and
 *    may only appear on ARBITRATE_REFUND entries (oversized refs in
 *    an untrusted log are malformed — the same bar dispatch()
 *    applies)
 *  - `splitCents`, when present, must be an object
 *    `{ creatorCents, sponsorCents }` of non-negative safe-integer
 *    cents and may only appear on ARBITRATE_SPLIT entries (the same
 *    bar dispatch() applies)
 *  - `prevHash`/`hash`, when present, must both be non-empty strings and
 *    appear on every entry (mixed chained/hashless histories are
 *    rejected); when every entry carries them, the hash chain is
 *    re-verified and a broken chain throws (legacy hashless histories
 *    pass through and are chained on rehydration). The re-verification
 *    uses `auditKey` when one is supplied (via {@link Escrow.fromJSON}'s
 *    options): a keyed chain checked without its key — or an unkeyed
 *    chain checked with one — fails as a broken chain, fail-closed
 *  - `deadline`, when present, must be canonical ISO-8601 (the advisory
 *    deadline; anything produced by toJSON() passes)
 *  - `v`, when present, must be exactly {@link SNAPSHOT_VERSION}; a
 *    missing `v` is a legacy (pre-versioning) snapshot and passes, but
 *    any other value throws `unsupported snapshot version`. The version
 *    check runs before the history/hash-chain checks, so a snapshot
 *    from an unknown future format reports its version problem rather
 *    than a misleading structural or chain error.
 *  - `idempotencyKeys`, when present, must be an array of non-empty
 *    strings (duplicates are deduped on rehydration); absent means no
 *    keys have been consumed (the legacy shape)
 *  - `idempotencyKeyFingerprints`, when present, must be a record from
 *    consumed keys to fingerprints (see {@link IdempotencyFingerprint}):
 *    every record key must name a key in `idempotencyKeys`, every
 *    fingerprint's `event` must be a known event, and unknown
 *    fingerprint fields are rejected. Keys without an entry restore
 *    as legacy bare keys.
 *  - `rolePolicy`, when present, must be a valid {@link RolePolicy}
 *    (known events, non-empty arrays of non-empty strings; duplicates
 *    are deduped on rehydration); absent means no policy (the legacy
 *    shape). It is validated strictly but never consulted against the
 *    stored history — it governs future dispatches only
 *  - `maxDeposit`, when present, must be a finite non-negative number
 *    (the same bar the constructor applies); absent means no cap (the
 *    legacy shape). It is validated strictly but never consulted
 *    against the stored history — it governs future dispatches only
 *  - `maxVisitsByState`, when present, must be an object mapping known
 *    states to positive integers (the same bar the constructor
 *    applies); absent means no budgets (the legacy shape). It is
 *    validated strictly but never consulted against the stored
 *    history — it governs future dispatches only, so a snapshot whose
 *    history already exceeds a state's budget still restores
 *  - `requireVerifyEvidence`, when present, must be a boolean; absent
 *    means the gate is off (the legacy shape). Same treatment as
 *    `maxDeposit`: validated strictly, governs future dispatches only
 *  - `requireActor`, when present, must be a boolean; absent means
 *    the gate is off (the legacy shape). Same treatment as
 *    `requireVerifyEvidence`: validated strictly, governs future
 *    dispatches only — a snapshot that omits the field (written
 *    before backlog #1078) restores gate-off, exactly like a
 *    default-constructed escrow, while a snapshot carrying
 *    `requireActor: true` restores gate-on
 *  - `requireSettlementRef`, when present, must be a boolean; absent
 *    means the gate is off (the legacy shape). Same treatment as
 *    `requireActor`: validated strictly, governs future dispatches
 *    only — a snapshot that omits the field (written before backlog
 *    #1256) restores gate-off, exactly like a default-constructed
 *    escrow, while a snapshot carrying `requireSettlementRef: true`
 *    restores gate-on
 *  - `requireRefundRef`, when present, must be a boolean; absent
 *    means the gate is off (the legacy shape). Same treatment as
 *    `requireSettlementRef`: validated strictly, governs future
 *    dispatches only — a snapshot that omits the field (written
 *    before backlog #1256) restores gate-off, exactly like a
 *    default-constructed escrow, while a snapshot carrying
 *    `requireRefundRef: true` restores gate-on
 *  - `actor`, when present on a history entry, must be a non-empty
 *    string no longer than {@link MAX_ACTOR_LENGTH} characters (the
 *    same bar dispatch() applies); absent is the
 *    anonymous / legacy form
 *  - unknown fields are rejected (fail-closed), never silently dropped:
 *    top level allows only
 *    `v`/`id`/`state`/`history`/`deadline`/`idempotencyKeys`/
 *    `idempotencyKeyFingerprints`/`rolePolicy`/
 *    `maxDeposit`/`maxVisitsByState`/`requireVerifyEvidence`/`requireActor`/
 *    `requireSettlementRef`/`requireRefundRef`
 *    (`unknown field "<name>"`), and a history entry allows only
 *    `seq`/`event`/`from`/`to`/`at`/`actor`/`note`/`amount`/`evidence`/
 *    `settlementRef`/`refundRef`/`splitCents`/`prevHash`/`hash` (`history[i]: unknown field "<name>"). A typo
 *    like `deadlline` or `amout` therefore fails loudly instead of
 *    quietly losing a deadline or a FUND amount.
 *
 * Anything produced by toJSON() passes; anything else must earn its way.
 */
/**
 * Shape-only half of {@link parseEscrowSnapshot}, shared with
 * {@link diffEscrowSnapshots} (backlog #1295, the escrow mirror of
 * dataquest #1294): everything a snapshot must BE to be comparable,
 * nothing about whether it is a consistent or untampered record.
 *
 * Checked here: the version gate, both field whitelists
 * (`SNAPSHOT_FIELDS` / `HISTORY_ENTRY_FIELDS`), a non-empty id within
 * {@link MAX_ESCROW_ID_LENGTH}, a known state, a history array whose
 * entries each carry a positive-integer seq, known event/from/to, a
 * canonical ISO-8601 `at`, and well-shaped optional fields
 * (`actor`/`note`/`amount`/`evidence`/`settlementRef`/`refundRef`
 * with their per-entry placement rules — amount only on FUND and
 * PARTIAL_RELEASE, evidence only on VERIFY_PASS, settlementRef only
 * on RELEASE, refundRef only on ARBITRATE_REFUND — and the
 * all-or-nothing `prevHash`/`hash` pair), plus the configuration
 * fields (`deadline`, `idempotencyKeys`,
 * `idempotencyKeyFingerprints`, `rolePolicy`, `maxDeposit`,
 * `maxVisitsByState`, the four require* gates) at the same bar the
 * parser applies. The config helpers are called with the caller's
 * tag, so a bad `rolePolicy` reports as a diff-shape error, never
 * as a bare `TypeError` from `rolePolicyKey` reading `policy[event]`
 * off a string or a number.
 *
 * Deliberately NOT checked here — the comparison-not-validation
 * boundary stays exactly where the diff's JSDoc draws it: from/to
 * chain continuity, chain-start-at-CREATED, non-decreasing
 * timestamps, transition legality, history-ends-at-state, and the
 * hash-chain content (including the mixed chained/hashless
 * rejection). A well-formed chained entry whose hash is wrong is
 * still a shape-valid entry, and the diff reports what changed
 * rather than crying tampering; run a snapshot through `fromJSON`
 * when the input itself is untrusted.
 */
function assertEscrowSnapshotShape(snapshot: unknown, tag: string): void {
  if (!isRecord(snapshot)) {
    throw new Error(`${tag}: expected a JSON object`);
  }
  if (snapshot.v !== undefined && snapshot.v !== SNAPSHOT_VERSION) {
    throw new Error(
      `${tag}: unsupported snapshot version ${String(snapshot.v)}`,
    );
  }
  for (const key of Object.keys(snapshot)) {
    if (!SNAPSHOT_FIELDS.has(key)) {
      throw new Error(`${tag}: unknown field "${key}"`);
    }
  }
  if (typeof snapshot.id !== "string" || snapshot.id.length === 0) {
    throw new Error(`${tag}: id must be a non-empty string`);
  }
  if (snapshot.id.length > MAX_ESCROW_ID_LENGTH) {
    throw new Error(
      `${tag}: id must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${snapshot.id.length}`,
    );
  }
  if (!ESCROW_STATES.has(snapshot.state as EscrowState)) {
    throw new Error(`${tag}: unknown state ${String(snapshot.state)}`);
  }
  if (!Array.isArray(snapshot.history)) {
    throw new Error(`${tag}: history must be an array`);
  }
  for (let i = 0; i < snapshot.history.length; i++) {
    const raw = snapshot.history[i];
    const entryTag = `${tag}: entry[${i}]`;
    if (!isRecord(raw)) {
      throw new Error(`${entryTag}: entry must be an object`);
    }
    for (const key of Object.keys(raw)) {
      if (!HISTORY_ENTRY_FIELDS.has(key)) {
        throw new Error(`${entryTag}: unknown field "${key}"`);
      }
    }
    if (
      typeof raw.seq !== "number" ||
      !Number.isInteger(raw.seq) ||
      raw.seq < 1
    ) {
      throw new Error(
        `${entryTag}: seq must be a positive integer, got ${String(raw.seq)}`,
      );
    }
    if (!ESCROW_EVENTS.has(raw.event as EscrowEvent)) {
      throw new Error(`${entryTag}: unknown event ${String(raw.event)}`);
    }
    if (!ESCROW_STATES.has(raw.from as EscrowState)) {
      throw new Error(`${entryTag}: unknown from-state ${String(raw.from)}`);
    }
    if (!ESCROW_STATES.has(raw.to as EscrowState)) {
      throw new Error(`${entryTag}: unknown to-state ${String(raw.to)}`);
    }
    if (!isCanonicalIso(raw.at)) {
      throw new Error(
        `${entryTag}: at must be canonical ISO-8601, got ${String(raw.at)}`,
      );
    }
    const event = raw.event as EscrowEvent;
    if (raw.actor !== undefined) {
      if (typeof raw.actor !== "string" || raw.actor.length === 0) {
        throw new Error(
          `${entryTag}: actor must be a non-empty string, got ${JSON.stringify(raw.actor)}`,
        );
      }
      if (raw.actor.length > MAX_ACTOR_LENGTH) {
        throw new Error(
          `${entryTag}: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${raw.actor.length}`,
        );
      }
    }
    if (raw.note !== undefined) {
      if (typeof raw.note !== "string") {
        throw new Error(`${entryTag}: note must be a string`);
      }
      if (raw.note.length > MAX_NOTE_LENGTH) {
        throw new Error(
          `${entryTag}: note must be at most ${MAX_NOTE_LENGTH} characters, got ${raw.note.length}`,
        );
      }
    }
    if (raw.amount !== undefined) {
      if (event !== "FUND" && event !== "PARTIAL_RELEASE" && event !== "PARTIAL_REFUND") {
        throw new Error(
          `${entryTag}: amount only allowed on FUND, PARTIAL_RELEASE and PARTIAL_REFUND entries`,
        );
      }
      if (
        typeof raw.amount !== "number" ||
        !Number.isFinite(raw.amount) ||
        raw.amount < 0
      ) {
        throw new Error(
          `${entryTag}: amount must be a finite non-negative number`,
        );
      }
    }
    if (raw.evidence !== undefined) {
      if (event !== "VERIFY_PASS") {
        throw new Error(
          `${entryTag}: evidence only allowed on VERIFY_PASS entries`,
        );
      }
      if (typeof raw.evidence !== "string" || raw.evidence.length === 0) {
        throw new Error(
          `${entryTag}: evidence must be a non-empty string`,
        );
      }
      if (raw.evidence.length > MAX_EVIDENCE_LENGTH) {
        throw new Error(
          `${entryTag}: evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${raw.evidence.length}`,
        );
      }
    }
    if (raw.settlementRef !== undefined) {
      if (event !== "RELEASE" && event !== "ARBITRATE_SPLIT") {
        throw new Error(
          `${entryTag}: settlementRef only allowed on RELEASE and ARBITRATE_SPLIT entries`,
        );
      }
      if (
        typeof raw.settlementRef !== "string" ||
        raw.settlementRef.length === 0
      ) {
        throw new Error(
          `${entryTag}: settlementRef must be a non-empty string, got ${JSON.stringify(raw.settlementRef)}`,
        );
      }
      if (raw.settlementRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `${entryTag}: settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${raw.settlementRef.length}`,
        );
      }
    }
    if (raw.refundRef !== undefined) {
      if (event !== "ARBITRATE_REFUND" && event !== "PARTIAL_REFUND") {
        throw new Error(
          `${entryTag}: refundRef only allowed on ARBITRATE_REFUND and PARTIAL_REFUND entries`,
        );
      }
      if (
        typeof raw.refundRef !== "string" ||
        raw.refundRef.length === 0
      ) {
        throw new Error(
          `${entryTag}: refundRef must be a non-empty string, got ${JSON.stringify(raw.refundRef)}`,
        );
      }
      if (raw.refundRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `${entryTag}: refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${raw.refundRef.length}`,
        );
      }
    }
    if (raw.splitCents !== undefined) {
      if (event !== "ARBITRATE_SPLIT") {
        throw new Error(
          `${entryTag}: splitCents only allowed on ARBITRATE_SPLIT entries`,
        );
      }
      assertSplitCents(raw.splitCents, entryTag);
    }
    // Hash-chain fields are all-or-nothing per entry, exactly as
    // parseEscrowSnapshot requires — but the chain CONTENT is not
    // re-verified here: a well-formed chained entry whose hash is
    // wrong is still a shape-valid entry, and the diff reports what
    // changed rather than crying tampering.
    if (raw.prevHash !== undefined || raw.hash !== undefined) {
      if (typeof raw.prevHash !== "string" || raw.prevHash.length === 0) {
        throw new Error(`${entryTag}: prevHash must be a non-empty string`);
      }
      if (typeof raw.hash !== "string" || raw.hash.length === 0) {
        throw new Error(`${entryTag}: hash must be a non-empty string`);
      }
    }
  }
  if (snapshot.deadline !== undefined) {
    if (!isCanonicalIso(snapshot.deadline)) {
      throw new Error(
        `${tag}: deadline must be canonical ISO-8601, got ${String(snapshot.deadline)}`,
      );
    }
  }
  const shapeIdempotencyKeys = assertIdempotencyKeys(
    snapshot.idempotencyKeys,
    tag
  );
  assertIdempotencyKeyFingerprints(
    snapshot.idempotencyKeyFingerprints,
    tag,
    shapeIdempotencyKeys
  );
  assertRolePolicy(snapshot.rolePolicy, tag);
  if (snapshot.maxDeposit !== undefined) {
    if (
      typeof snapshot.maxDeposit !== "number" ||
      !Number.isFinite(snapshot.maxDeposit) ||
      snapshot.maxDeposit < 0
    ) {
      throw new Error(
        `${tag}: maxDeposit must be a finite non-negative number, got ${JSON.stringify(snapshot.maxDeposit)}`,
      );
    }
  }
  assertMaxVisitsByState(snapshot.maxVisitsByState, tag);
  for (const gate of [
    "requireVerifyEvidence",
    "requireActor",
    "requireSettlementRef",
    "requireRefundRef",
  ] as const) {
    if (snapshot[gate] !== undefined && typeof snapshot[gate] !== "boolean") {
      throw new Error(
        `${tag}: ${gate} must be a boolean, got ${JSON.stringify(snapshot[gate])}`,
      );
    }
  }
}

function parseEscrowSnapshot(
  snapshot: unknown,
  auditKey?: AuditKey
): EscrowSnapshot {
  if (!isRecord(snapshot)) {
    throw new Error("invalid snapshot: expected a JSON object");
  }
  // Schema version gate, deliberately first (right after the shape
  // check): missing `v` = legacy snapshot, accepted for backward
  // compatibility (the same pass-through treatment as hashless chains);
  // present-but-not-current = a format this parser does not understand,
  // rejected before any structural or hash-chain check can misreport
  // it as corruption.
  if (snapshot.v !== undefined && snapshot.v !== SNAPSHOT_VERSION) {
    throw new Error(
      `invalid snapshot: unsupported snapshot version ${String(snapshot.v)}`
    );
  }
  // Unknown top-level fields fail closed (see SNAPSHOT_FIELDS): after
  // the version gate, so an unknown future format still reports its
  // version first, but before any field is consumed.
  for (const key of Object.keys(snapshot)) {
    if (!SNAPSHOT_FIELDS.has(key)) {
      throw new Error(`invalid snapshot: unknown field "${key}"`);
    }
  }
  if (typeof snapshot.id !== "string" || snapshot.id.length === 0) {
    throw new Error("invalid snapshot: id must be a non-empty string");
  }
  if (snapshot.id.length > MAX_ESCROW_ID_LENGTH) {
    throw new Error(
      `invalid snapshot: id must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${snapshot.id.length}`
    );
  }
  if (!ESCROW_STATES.has(snapshot.state as EscrowState)) {
    throw new Error(`invalid snapshot: unknown state ${String(snapshot.state)}`);
  }
  const state = snapshot.state as EscrowState;
  const id = snapshot.id;

  if (!Array.isArray(snapshot.history)) {
    throw new Error("invalid snapshot: history must be an array");
  }
  const history: EscrowHistoryEntry[] = [];
  for (let i = 0; i < snapshot.history.length; i++) {
    const raw = snapshot.history[i];
    const tag = `invalid snapshot: history[${i}]`;
    if (!isRecord(raw)) throw new Error(`${tag}: entry must be an object`);
    // Unknown entry fields fail closed the same way (see
    // HISTORY_ENTRY_FIELDS), checked before any field is consumed so a
    // typo is reported as itself, not as a missing-field error.
    for (const key of Object.keys(raw)) {
      if (!HISTORY_ENTRY_FIELDS.has(key)) {
        throw new Error(`${tag}: unknown field "${key}"`);
      }
    }
    if (raw.seq !== i + 1) {
      throw new Error(`${tag}: seq must be ${i + 1}, got ${String(raw.seq)}`);
    }
    if (!ESCROW_EVENTS.has(raw.event as EscrowEvent)) {
      throw new Error(`${tag}: unknown event ${String(raw.event)}`);
    }
    if (!ESCROW_STATES.has(raw.from as EscrowState)) {
      throw new Error(`${tag}: unknown from-state ${String(raw.from)}`);
    }
    if (!ESCROW_STATES.has(raw.to as EscrowState)) {
      throw new Error(`${tag}: unknown to-state ${String(raw.to)}`);
    }
    if (!isCanonicalIso(raw.at)) {
      throw new Error(
        `${tag}: at must be canonical ISO-8601, got ${String(raw.at)}`
      );
    }
    const event = raw.event as EscrowEvent;
    const from = raw.from as EscrowState;
    const to = raw.to as EscrowState;
    if (i === 0 && from !== "CREATED") {
      throw new Error(`${tag}: chain must start at CREATED, got ${from}`);
    }
    if (i > 0) {
      const prev = history[i - 1];
      if (prev === undefined) {
        throw new Error(`${tag}: history[${i - 1}] is missing`);
      }
      if (from !== prev.to) {
        throw new Error(
          `${tag}: from ${from} does not continue previous to ${prev.to}`
        );
      }
      if (Date.parse(raw.at) < Date.parse(prev.at)) {
        throw new Error(`${tag}: timestamps must be non-decreasing`);
      }
    }
    const legal = (TRANSITIONS[from] as Partial<Record<EscrowEvent, EscrowState>>)[
      event
    ];
    if (legal !== to) {
      throw new Error(`${tag}: ${event} from ${from} cannot lead to ${to}`);
    }
    const entry: EscrowHistoryEntry = {
      seq: i + 1,
      event,
      from,
      to,
      at: raw.at,
    };
    if (raw.actor !== undefined) {
      // Same bar as dispatch(): an empty actor in an untrusted log is
      // malformed — audit entries must say WHO or omit the field.
      if (typeof raw.actor !== "string" || raw.actor.length === 0) {
        throw new Error(
          `${tag}: actor must be a non-empty string, got ${JSON.stringify(raw.actor)}`
        );
      }
      // Same bar as dispatch(): an oversized actor in an untrusted log
      // is malformed, so a corrupted snapshot cannot blow up
      // rehydration with a multi-megabyte actor string.
      if (raw.actor.length > MAX_ACTOR_LENGTH) {
        throw new Error(
          `${tag}: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${raw.actor.length}`
        );
      }
      entry.actor = raw.actor;
    }
    if (raw.note !== undefined) {
      if (typeof raw.note !== "string") {
        throw new Error(`${tag}: note must be a string`);
      }
      // Same bar as dispatch(): oversized notes in an untrusted log are
      // malformed, so a corrupted snapshot cannot blow up rehydration.
      if (raw.note.length > MAX_NOTE_LENGTH) {
        throw new Error(
          `${tag}: note must be at most ${MAX_NOTE_LENGTH} characters, got ${raw.note.length}`
        );
      }
      entry.note = raw.note;
    }
    if (raw.amount !== undefined) {
      if (event !== "FUND" && event !== "PARTIAL_RELEASE" && event !== "PARTIAL_REFUND") {
        throw new Error(
          `${tag}: amount only allowed on FUND, PARTIAL_RELEASE and PARTIAL_REFUND entries`
        );
      }
      if (
        typeof raw.amount !== "number" ||
        !Number.isFinite(raw.amount) ||
        raw.amount < 0
      ) {
        throw new Error(
          `${tag}: amount must be a finite non-negative number`
        );
      }
      entry.amount = raw.amount;
    }
    if (raw.evidence !== undefined) {
      if (event !== "VERIFY_PASS") {
        throw new Error(`${tag}: evidence only allowed on VERIFY_PASS entries`);
      }
      if (typeof raw.evidence !== "string" || raw.evidence.length === 0) {
        throw new Error(`${tag}: evidence must be a non-empty string`);
      }
      // Same bar as dispatch(): oversized evidence in an untrusted log is
      // malformed, so a corrupted snapshot cannot blow up rehydration.
      if (raw.evidence.length > MAX_EVIDENCE_LENGTH) {
        throw new Error(
          `${tag}: evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${raw.evidence.length}`
        );
      }
      entry.evidence = raw.evidence;
    }
    if (raw.settlementRef !== undefined) {
      if (event !== "RELEASE" && event !== "ARBITRATE_SPLIT") {
        throw new Error(
          `${tag}: settlementRef only allowed on RELEASE and ARBITRATE_SPLIT entries`
        );
      }
      if (
        typeof raw.settlementRef !== "string" ||
        raw.settlementRef.length === 0
      ) {
        throw new Error(
          `${tag}: settlementRef must be a non-empty string, got ${JSON.stringify(raw.settlementRef)}`
        );
      }
      // Same bar as dispatch(): an oversized ref in an untrusted log
      // is malformed, so a corrupted snapshot cannot blow up
      // rehydration with a multi-megabyte ref string.
      if (raw.settlementRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `${tag}: settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${raw.settlementRef.length}`
        );
      }
      entry.settlementRef = raw.settlementRef;
    }
    if (raw.refundRef !== undefined) {
      if (event !== "ARBITRATE_REFUND" && event !== "PARTIAL_REFUND") {
        throw new Error(
          `${tag}: refundRef only allowed on ARBITRATE_REFUND and PARTIAL_REFUND entries`
        );
      }
      if (
        typeof raw.refundRef !== "string" ||
        raw.refundRef.length === 0
      ) {
        throw new Error(
          `${tag}: refundRef must be a non-empty string, got ${JSON.stringify(raw.refundRef)}`
        );
      }
      // Same bar as dispatch(): an oversized ref in an untrusted log
      // is malformed, so a corrupted snapshot cannot blow up
      // rehydration with a multi-megabyte ref string.
      if (raw.refundRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `${tag}: refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${raw.refundRef.length}`
        );
      }
      entry.refundRef = raw.refundRef;
    }
    if (raw.splitCents !== undefined) {
      if (event !== "ARBITRATE_SPLIT") {
        throw new Error(
          `${tag}: splitCents only allowed on ARBITRATE_SPLIT entries`
        );
      }
      // Detached copy, same as the shape bar in dispatch(): a caller
      // that mutates its object after restore cannot rewrite the
      // recorded split.
      entry.splitCents = assertSplitCents(raw.splitCents, tag);
    }
    // Hash-chain fields are all-or-nothing: one without the other, or a
    // history that mixes chained and hashless entries, is rejected here.
    // Chain CONTENT verification happens after the structural checks.
    if (raw.prevHash !== undefined || raw.hash !== undefined) {
      if (typeof raw.prevHash !== "string" || raw.prevHash.length === 0) {
        throw new Error(`${tag}: prevHash must be a non-empty string`);
      }
      if (typeof raw.hash !== "string" || raw.hash.length === 0) {
        throw new Error(`${tag}: hash must be a non-empty string`);
      }
      entry.prevHash = raw.prevHash;
      entry.hash = raw.hash;
    }
    history.push(entry);
  }

  if (history.length > 0) {
    // Length-checked above, so the last entry is present.
    const last = history[history.length - 1]!;
    if (last.to !== state) {
      throw new Error(
        `invalid snapshot: history ends at ${last.to} but state is ${state}`
      );
    }
  } else if (state !== "CREATED") {
    throw new Error(
      `invalid snapshot: empty history but state is ${state} (expected CREATED)`
    );
  }

  // Structural checks passed. Now the chain: mixed chained/hashless
  // histories are rejected, and a fully chained history must re-verify.
  // Fully hashless histories are legacy and pass through (fromJSON chains
  // them deterministically on rehydration).
  const chainedFlags = history.map((e) => e.hash !== undefined);
  if (chainedFlags.some(Boolean) && chainedFlags.some((c) => !c)) {
    // Name the first entry that breaks the first entry's pattern:
    // the first hashless entry in a chained log, or the first chained
    // entry in a hashless-first log. The `history[N]` form is what
    // lets historyFromNdjson retag this failure with its NDJSON line
    // number. The block only runs on a non-empty history (some() is
    // false on an empty array), so the first flag is present.
    const firstFlag = chainedFlags[0] ?? false;
    const firstOdd = chainedFlags.findIndex((c) => c !== firstFlag);
    throw new Error(
      `invalid snapshot: history[${firstOdd}]: hash-chain entries must not be mixed with hashless entries at entry seq ${firstOdd + 1}`
    );
  }
  if (chainedFlags.length > 0 && chainedFlags.every(Boolean)) {
    if (!verifyHistoryChain(history, auditKey)) {
      // Re-walk the chain to name the first entry whose link or hash
      // fails, so a 200-entry log points at the tampered entry instead
      // of only saying the chain is broken. The `history[N]` form is
      // what lets historyFromNdjson retag this failure with its NDJSON
      // line number; the null fallback keeps the old generic message
      // and is unreachable in practice (verifyHistoryChain just
      // failed, so the walk must find a break).
      const breakIndex = findFirstChainBreak(history, auditKey);
      if (breakIndex === null) {
        throw new Error(
          "invalid snapshot: history hash chain is broken (an entry was tampered with, deleted, or reordered)"
        );
      }
      const breakEntry = history[breakIndex];
      if (breakEntry === undefined) {
        throw new Error(
          `invalid snapshot: history[${breakIndex}] is missing`
        );
      }
      throw new Error(
        `invalid snapshot: history[${breakIndex}]: history hash chain is broken (an entry was tampered with, deleted, or reordered) at entry seq ${breakEntry.seq}`
      );
    }
  }

  let deadline: string | undefined;
  if (snapshot.deadline !== undefined) {
    if (!isCanonicalIso(snapshot.deadline)) {
      throw new Error(
        `invalid snapshot: deadline must be canonical ISO-8601, got ${String(
          snapshot.deadline
        )}`
      );
    }
    deadline = snapshot.deadline;
  }

  // Consumed idempotency keys: dispatch configuration for FUTURE
  // dispatches, validated strictly but never consulted against the
  // stored history (same treatment as the deadline above).
  const idempotencyKeys = parseSnapshotIdempotencyKeys(
    snapshot.idempotencyKeys
  );

  // Per-key dispatch fingerprints: the bindings for the keys above,
  // validated against that same key set — a fingerprint naming a key
  // the snapshot does not carry is inconsistent data, rejected
  // fail-closed. Keys without an entry restore as legacy bare keys.
  const idempotencyKeyFingerprints = assertIdempotencyKeyFingerprints(
    snapshot.idempotencyKeyFingerprints,
    "invalid snapshot",
    idempotencyKeys
  );

  // RBAC policy: configuration for FUTURE dispatches, validated
  // strictly but never consulted against the stored history (same
  // treatment as the idempotency keys above).
  const rolePolicy = assertRolePolicy(snapshot.rolePolicy, "invalid snapshot");

  // Deposit cap and verify-evidence gate: configuration for FUTURE
  // dispatches, same treatment as the policy above. A tampered cap or
  // gate in a stored snapshot is rejected, never silently applied —
  // a cap that parses as "no cap" would let a restored escrow accept
  // a top-up the live escrow would have refused, and a gate that
  // parses as "off" would let it accept an evidence-free VERIFY_PASS.
  let maxDeposit: number | undefined;
  if (snapshot.maxDeposit !== undefined) {
    if (
      typeof snapshot.maxDeposit !== "number" ||
      !Number.isFinite(snapshot.maxDeposit) ||
      snapshot.maxDeposit < 0
    ) {
      throw new Error(
        `invalid snapshot: maxDeposit must be a finite non-negative number, got ${JSON.stringify(snapshot.maxDeposit)}`
      );
    }
    maxDeposit = snapshot.maxDeposit;
  }
  // Per-state visit budget: configuration for FUTURE dispatches,
  // validated strictly but never consulted against the stored history
  // (same treatment as the cap above) — a snapshot whose history
  // already exceeds a state's budget is still a valid record; the
  // next dispatch into that state will throw.
  const maxVisitsByState = assertMaxVisitsByState(
    snapshot.maxVisitsByState,
    "invalid snapshot"
  );
  let requireVerifyEvidence: boolean | undefined;
  if (snapshot.requireVerifyEvidence !== undefined) {
    if (typeof snapshot.requireVerifyEvidence !== "boolean") {
      throw new Error(
        `invalid snapshot: requireVerifyEvidence must be a boolean, got ${JSON.stringify(snapshot.requireVerifyEvidence)}`
      );
    }
    requireVerifyEvidence = snapshot.requireVerifyEvidence;
  }
  let requireActor: boolean | undefined;
  if (snapshot.requireActor !== undefined) {
    if (typeof snapshot.requireActor !== "boolean") {
      throw new Error(
        `invalid snapshot: requireActor must be a boolean, got ${JSON.stringify(snapshot.requireActor)}`
      );
    }
    requireActor = snapshot.requireActor;
  }
  let requireSettlementRef: boolean | undefined;
  if (snapshot.requireSettlementRef !== undefined) {
    if (typeof snapshot.requireSettlementRef !== "boolean") {
      throw new Error(
        `invalid snapshot: requireSettlementRef must be a boolean, got ${JSON.stringify(snapshot.requireSettlementRef)}`
      );
    }
    requireSettlementRef = snapshot.requireSettlementRef;
  }
  let requireRefundRef: boolean | undefined;
  if (snapshot.requireRefundRef !== undefined) {
    if (typeof snapshot.requireRefundRef !== "boolean") {
      throw new Error(
        `invalid snapshot: requireRefundRef must be a boolean, got ${JSON.stringify(snapshot.requireRefundRef)}`
      );
    }
    requireRefundRef = snapshot.requireRefundRef;
  }

  return {
    v: SNAPSHOT_VERSION,
    id,
    state,
    history,
    deadline,
    ...(idempotencyKeys.size === 0
      ? {}
      : { idempotencyKeys: [...idempotencyKeys] }),
    ...(idempotencyKeyFingerprints.size === 0
      ? {}
      : {
          idempotencyKeyFingerprints: Object.fromEntries(
            idempotencyKeyFingerprints
          ),
        }),
    ...(rolePolicy.size === 0
      ? {}
      : {
          rolePolicy: Object.fromEntries(
            [...rolePolicy].map(([event, roles]) => [event, [...roles]])
          ) as RolePolicy,
        }),
    ...(maxDeposit === undefined ? {} : { maxDeposit }),
    ...(maxVisitsByState.size === 0
      ? {}
      : {
          maxVisitsByState: Object.fromEntries(
            maxVisitsByState
          ) as Partial<Record<EscrowState, number>>,
        }),
    ...(requireVerifyEvidence === undefined
      ? {}
      : { requireVerifyEvidence }),
    ...(requireActor === undefined ? {} : { requireActor }),
    ...(requireSettlementRef === undefined
      ? {}
      : { requireSettlementRef }),
    ...(requireRefundRef === undefined ? {} : { requireRefundRef }),
  };
}

/**
 * Validate an untrusted audit history on its own — the same strict
 * bar {@link parseEscrowSnapshot} applies inside a snapshot envelope
 * (seq from 1 with no gaps, from/to chain continuous from CREATED,
 * every edge legal, canonical non-decreasing timestamps, `amount`
 * only on FUND and PARTIAL_RELEASE, `evidence` only on VERIFY_PASS,
 * `settlementRef` only on RELEASE, `refundRef` only on
 * ARBITRATE_REFUND, unknown entry fields rejected, and a fully chained history's hash
 * chain re-verified —
 * with `auditKey` when the chain is keyed).
 *
 * This exists for history-only transports that carry no snapshot
 * envelope (see `src/ndjson.ts`): the history is wrapped in a
 * synthetic envelope whose state is derived from the last entry, so
 * every structural and chain rule above is enforced by the exact
 * same code path as `fromJSON`, not a copy of it. The returned
 * entries are sanitized, detached copies in canonical field order.
 * A fully hashless (legacy) history passes through hashless here —
 * unlike `fromJSON`, no chain is added: a transport must not invent
 * audit data its input did not carry.
 */
export function parseEscrowHistory(
  history: unknown,
  auditKey?: AuditKey
): EscrowHistoryEntry[] {
  if (!Array.isArray(history)) {
    throw new Error("invalid history: history must be an array");
  }
  let state: EscrowState = "CREATED";
  if (history.length > 0) {
    const last: unknown = history[history.length - 1];
    if (isRecord(last) && ESCROW_STATES.has(last.to as EscrowState)) {
      state = last.to as EscrowState;
    }
  }
  return parseEscrowSnapshot({ id: "history", state, history }, auditKey)
    .history;
}

/**
 * Structured difference between two snapshots of the same escrow.
 * Only keys that actually changed are present; two identical snapshots
 * diff to an empty object. `historyAppended` reports the seq range of
 * the appended entries (`fromSeq` is the first appended entry's seq,
 * `toSeq` the last) plus detached copies of those entries.
 */
export interface EscrowSnapshotDiff {
  stateChanged?: { from: EscrowState; to: EscrowState };
  deadlineChanged?: { from: string | undefined; to: string | undefined };
  historyAppended?: {
    fromSeq: number;
    toSeq: number;
    entries: EscrowHistoryEntry[];
  };
  rolePolicyChanged?: boolean;
  /**
   * Deposit cap moved (set, cleared, or changed value). Absent on
   * either side means "no cap", so `undefined` -> a number is a
   * change, not a no-op.
   */
  depositCapChanged?: { from: number | undefined; to: number | undefined };
  /**
   * Verify-evidence gate flipped. Reported as plain booleans: an
   * absent field and an explicit `false` are the same state (gate
   * off), so only a true off->on or on->off flip is a change.
   */
  evidenceGateChanged?: { from: boolean; to: boolean };
  /**
   * Audit-attribution gate flipped. Same reporting as
   * `evidenceGateChanged`: an absent field and an explicit `false`
   * are the same state (gate off), so only a true off->on or
   * on->off flip is a change.
   */
  actorGateChanged?: { from: boolean; to: boolean };
  /**
   * Settlement-reference gate flipped. Same reporting as
   * `evidenceGateChanged`: an absent field and an explicit `false`
   * are the same state (gate off), so only a true off->on or
   * on->off flip is a change.
   */
  settlementRefGateChanged?: { from: boolean; to: boolean };
  /**
   * Refund-reference gate flipped. Same reporting as
   * `evidenceGateChanged`: an absent field and an explicit `false`
   * are the same state (gate off), so only a true off->on or
   * on->off flip is a change.
   */
  refundRefGateChanged?: { from: boolean; to: boolean };
  /**
   * Consumed idempotency-key set moved (a key consumed, or a key
   * dropped on restore). Reported as a plain boolean: the set is
   * compared order-insensitively, and a snapshot without the field
   * (legacy, or no key consumed yet) compares as the empty set, so
   * "no field" and an empty array are the same state.
   */
  idempotencyKeysChanged?: boolean;
  /**
   * Per-key dispatch fingerprint record moved (a binding recorded,
   * changed, or dropped on restore) while the key set itself is
   * unchanged. Reported as a plain boolean: the record is compared
   * as a whole (key order is not a change), and a snapshot without
   * the field (legacy, or no key fingerprinted yet) compares as the
   * empty record, so "no field" and an empty record are the same
   * state. A binding dropped on restore is a real audit signal — a
   * mismatched replay that used to throw a conflict would silently
   * no-op instead — so it is reported even when the key set is
   * byte-identical.
   */
  idempotencyKeyFingerprintsChanged?: boolean;
}

/**
 * Canonical JSON for value comparison: object keys sorted recursively,
 * `undefined` fields dropped (the JSON semantics `toJSON()` already
 * produces), so two entries that differ only in key order compare
 * equal. Used only by {@link diffEscrowSnapshots}; it is not a
 * serializer — values that JSON cannot represent keep JSON's answer.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Role-policy comparison key: event names sorted, each event's roles
 * sorted and deduped. A policy is a whitelist set, not an ordered
 * list, so reordering roles (or listing a role twice) is not a change.
 * An absent policy and an empty policy compare equal — `toJSON()`
 * omits an empty policy, so the two spellings are the same state.
 */
function rolePolicyKey(policy: RolePolicy | undefined): string {
  if (policy === undefined) return "{}";
  const events = Object.keys(policy).sort();
  const parts = events.map((event) => {
    const roles = policy[event as EscrowEvent] ?? [];
    const unique = [...new Set(roles)].sort();
    return `${JSON.stringify(event)}:${JSON.stringify(unique)}`;
  });
  return `{${parts.join(",")}}`;
}

/**
 * Idempotency-key comparison key: the consumed keys as a sorted,
 * deduped set. A snapshot without the field (legacy, or no key
 * consumed yet) is the empty set, so "no field" and an empty array
 * are the same state. Order is first-consumption order in a
 * snapshot, not meaning, so reordering is not a change.
 */
function idempotencyKeysKey(keys: readonly string[] | undefined): string {
  if (keys === undefined) return "[]";
  return JSON.stringify([...new Set(keys)].sort());
}

/**
 * Compare two snapshots of the same escrow and report what changed
 * between them — the audit/change-review question ("what moved since
 * the last snapshot I stored?") without hand-written field compares
 * that disagree about what counts as a history change.
 *
 * Dimensions compared, and only these: live `state`, advisory
 * `deadline` (setting or clearing one is a change even though it
 * appends no history entry — `setDeadline`/`clearDeadline` touch no
 * audit log), `rolePolicy` (as a whitelist set; see
 * {@link EscrowSnapshot.rolePolicy}), the deposit cap
 * `maxDeposit` (setting, clearing, or changing it is a change), the
 * verify-evidence gate `requireVerifyEvidence` (only an off->on or
 * on->off flip counts — an absent field and an explicit `false` are
 * the same gate-off state), the audit-attribution gate
 * `requireActor` (same flip-only reporting as the evidence gate),
 * the consumed idempotency-key set (as a
 * set — order-insensitive, a missing field is the empty set), the
 * per-key dispatch fingerprint record (as a whole — a binding
 * recorded, changed, or dropped while the key set is unchanged is
 * still a change, since a dropped binding turns a loud conflict
 * into a silent no-op), and history appends. Only `v` is
 * deliberately not reported: the
 * version is schema metadata, not escrow state. The key set used to
 * be excluded the same way, but a key consumed (or dropped on
 * restore) between two stored snapshots is a real audit signal — a
 * dispatch replayed because its key vanished is exactly what the
 * set exists to prevent — so it is reported now.
 *
 * History is append-only, so `b`'s history must be an extension of
 * `a`'s: same entries in the same order, then zero or more new ones.
 * A shorter `b`, a rewritten entry, or any other divergence throws
 * `snapshot diff failed: history diverged …` instead of being
 * silently reported as an append — a rewritten audit entry is
 * tampering (or a restore from a different lineage), not progress.
 * Snapshots of different escrows throw the same way: diffing across
 * ids would report nonsense as if it were one escrow's evolution.
 *
 * Pure: reads both snapshots, never mutates them, and the returned
 * `historyAppended.entries` are detached copies. This is a
 * comparison, not a validation — it does not re-check transition
 * legality, seq continuity, or the hash chain; run a snapshot
 * through `fromJSON` (or its history through
 * {@link verifyHistoryChain}) when the input itself is untrusted.
 * Both inputs are shape-checked first (backlog #1295, the escrow
 * mirror of dataquest #1294): a non-snapshot must fail here rather
 * than diffing as "no change" (`undefined === undefined`) or as a
 * phantom move, and a record-shaped but field-missing input must
 * not reach the field compares as a bare `TypeError` from
 * `rolePolicyKey` / `idempotencyKeysKey`. Consistency is
 * deliberately not checked — transition legality, seq continuity,
 * and the hash chain stay the parser's job.
 *
 *   const before = escrow.toJSON();
 *   escrow.dispatch("SUBMIT_MILESTONE");
 *   diffEscrowSnapshots(before, escrow.toJSON());
 *   // { stateChanged: { from: "FUNDED", to: "MILESTONE_SUBMITTED" },
 *   //   historyAppended: { fromSeq: 2, toSeq: 2, entries: [...] } }
 */
export function diffEscrowSnapshots(
  a: EscrowSnapshot,
  b: EscrowSnapshot,
): EscrowSnapshotDiff {
  if (!isRecord(a) || !isRecord(b)) {
    throw new Error(
      "invalid snapshot diff: both snapshots must be objects",
    );
  }
  // Shape first: a non-snapshot must fail here rather than diffing
  // as "no change" (`undefined === undefined`) or as a phantom move,
  // and a record-shaped but field-missing input must not reach the
  // field compares as a bare TypeError from `rolePolicyKey` (reading
  // `policy[event]` off a string) or `idempotencyKeysKey`
  // (spreading a string into a character set). Consistency is
  // deliberately not checked — transition legality, seq continuity,
  // and the hash chain stay the parser's job (backlog #1295).
  assertEscrowSnapshotShape(a, "invalid snapshot diff");
  assertEscrowSnapshotShape(b, "invalid snapshot diff");
  if (a.id !== b.id) {
    throw new Error(
      `snapshot diff failed: cannot diff snapshots of different escrows (${JSON.stringify(a.id)} vs ${JSON.stringify(b.id)})`,
    );
  }
  for (let i = 0; i < a.history.length; i++) {
    if (
      i >= b.history.length ||
      canonicalJson(a.history[i]) !== canonicalJson(b.history[i])
    ) {
      throw new Error(
        `snapshot diff failed: history of escrow ${JSON.stringify(a.id)} diverged at entry ${i + 1} (b is not an append-only extension of a)`,
      );
    }
  }
  const diff: EscrowSnapshotDiff = {};
  if (a.state !== b.state) {
    diff.stateChanged = { from: a.state, to: b.state };
  }
  if (a.deadline !== b.deadline) {
    diff.deadlineChanged = { from: a.deadline, to: b.deadline };
  }
  if (rolePolicyKey(a.rolePolicy) !== rolePolicyKey(b.rolePolicy)) {
    diff.rolePolicyChanged = true;
  }
  if (a.maxDeposit !== b.maxDeposit) {
    diff.depositCapChanged = { from: a.maxDeposit, to: b.maxDeposit };
  }
  if ((a.requireVerifyEvidence === true) !== (b.requireVerifyEvidence === true)) {
    diff.evidenceGateChanged = {
      from: a.requireVerifyEvidence === true,
      to: b.requireVerifyEvidence === true,
    };
  }
  if ((a.requireActor === true) !== (b.requireActor === true)) {
    diff.actorGateChanged = {
      from: a.requireActor === true,
      to: b.requireActor === true,
    };
  }
  if ((a.requireSettlementRef === true) !== (b.requireSettlementRef === true)) {
    diff.settlementRefGateChanged = {
      from: a.requireSettlementRef === true,
      to: b.requireSettlementRef === true,
    };
  }
  if ((a.requireRefundRef === true) !== (b.requireRefundRef === true)) {
    diff.refundRefGateChanged = {
      from: a.requireRefundRef === true,
      to: b.requireRefundRef === true,
    };
  }
  if (idempotencyKeysKey(a.idempotencyKeys) !== idempotencyKeysKey(b.idempotencyKeys)) {
    diff.idempotencyKeysChanged = true;
  }
  if (
    canonicalJson(a.idempotencyKeyFingerprints ?? {}) !==
    canonicalJson(b.idempotencyKeyFingerprints ?? {})
  ) {
    diff.idempotencyKeyFingerprintsChanged = true;
  }
  if (b.history.length > a.history.length) {
    const appended = b.history
      .slice(a.history.length)
      .map((entry) => ({ ...entry }));
    diff.historyAppended = {
      // Non-empty by the length check above: b grew past a, so the
      // slice holds at least one entry.
      fromSeq: appended[0]!.seq,
      toSeq: appended[appended.length - 1]!.seq,
      entries: appended,
    };
  }
  return diff;
}

/**
 * Boundary check for monetary inputs: must be a finite, non-negative number.
 * Throws a descriptive Error on anything else (negative, NaN, ±Infinity,
 * non-number), so invalid caller input fails fast instead of silently
 * poisoning downstream accounting.
 */
export function assertNonNegativeMoney(name: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a finite non-negative number`);
  }
}

/**
 * Sum of all FUND amounts in the audit history. FUND entries without an
 * amount carry no money and are skipped. Mirrors the
 * `depositAmountFromHistory` summation semantics in settlementReport.ts
 * (kept local here to avoid a circular import between the two modules).
 */
function totalFundedAmount(history: readonly EscrowHistoryEntry[]): number {
  let total = 0;
  for (const entry of history) {
    if (entry.event === "FUND" && typeof entry.amount === "number") {
      total += entry.amount;
    }
  }
  return total;
}

/**
 * Sum of all PARTIAL_RELEASE amounts in the audit history. Mirrors
 * `totalFundedAmount` (and the exported
 * `releasedAmountFromHistory` in settlementReport.ts, which applies
 * the strict reading — a PARTIAL_RELEASE entry without an amount
 * throws there). Kept local here to avoid a circular import between
 * the two modules, same as `totalFundedAmount`. The dispatch path
 * always records an amount on PARTIAL_RELEASE, so this sum is exact
 * for live escrows; the locked balance is funded minus released.
 */
function totalReleasedAmount(
  history: readonly EscrowHistoryEntry[]
): number {
  let total = 0;
  for (const entry of history) {
    if (entry.event === "PARTIAL_RELEASE" && typeof entry.amount === "number") {
      total += entry.amount;
    }
  }
  return total;
}

/**
 * Sum of all PARTIAL_REFUND amounts in the audit history (backlog
 * #1944). Mirrors `totalReleasedAmount` (and the exported
 * `refundedAmountFromHistory` in settlementReport.ts, which applies
 * the strict reading — a PARTIAL_REFUND entry without an amount
 * throws there). Kept local here for the same circular-import reason
 * as `totalFundedAmount`. The dispatch path always records an amount
 * on PARTIAL_REFUND, so this sum is exact for live escrows; the
 * locked balance is funded minus released minus refunded.
 */
function totalRefundedAmount(
  history: readonly EscrowHistoryEntry[]
): number {
  let total = 0;
  for (const entry of history) {
    if (entry.event === "PARTIAL_REFUND" && typeof entry.amount === "number") {
      total += entry.amount;
    }
  }
  return total;
}

/**
 * Cent precision used by this library's money model ("all amounts are
 * rounded to cents" — see settlementReport.ts). Kept local here for the
 * same circular-import reason as `totalFundedAmount` above.
 */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ------------------------------------------------------------------
// Audit-history hash chain (tamper evidence for persisted logs).
//
// The runtime-frozen `history` getter stops in-process tampering, but a
// persisted JSON snapshot could be rewritten on disk and rehydrated
// without anyone noticing. Every chained entry commits to the full
// content of its predecessor: `hash = sha256(canonical(entry sans hash)
// + prevHash)`, with the genesis entry's `prevHash` set to
// GENESIS_PREV_HASH. Rewriting any field of any entry (or deleting /
// reordering entries) breaks the chain, and {@link verifyHistoryChain}
// reports it.
//
// Honest limits: by default this is an UNKEYED chain. It detects edits
// by anyone who rewrites entries without recomputing the chain (manual
// edits, log-shipper corruption, partial restores). It does NOT stop
// an attacker who rewrites the whole JSON and recomputes the hashes.
//
// Optional keyed mode: when the escrow is constructed with
// `EscrowOptions.auditKey`, each link is HMAC-SHA256 over the same
// canonical input instead of plain SHA-256. Rewriting the JSON then
// requires the key as well as the data, which turns the chain from
// tamper evidence into a MAC — at the price of key management, which
// stays the caller's problem: the key is per-instance configuration,
// is never written into snapshots, and must be re-supplied to
// `verifyHistoryChain` / `Escrow.fromJSON` to check a keyed chain.
// The two modes are fail-closed against each other: a keyed chain does
// not verify without (or with the wrong) key, and an unkeyed chain
// does not verify when a key is supplied.
// ------------------------------------------------------------------

/** `prevHash` of the first (genesis) audit entry. */
export const GENESIS_PREV_HASH = "GENESIS";

/** Secret key for the optional keyed (HMAC) audit hash chain. */
export type AuditKey = string | Buffer;

/**
 * Validate an audit key: it must be a non-empty string or Buffer
 * (mirrors the webhook `assertSecret` fail-fast style — an empty key
 * would silently provide no MAC security at all, so it is a caller
 * configuration error, never a verification result).
 */
function assertAuditKey(key: unknown): asserts key is AuditKey {
  if (typeof key !== "string" && !Buffer.isBuffer(key)) {
    throw new Error(
      `invalid audit key: auditKey must be a non-empty string or Buffer, got ${typeof key}`
    );
  }
  if (key.length === 0) {
    throw new Error(
      "invalid audit key: auditKey must not be empty (an empty key provides no MAC security)"
    );
  }
}

/**
 * Canonical serialization of a history entry for hashing: fixed key order
 * (seq, event, from, to, at, then the optional fields in declaration
 * order), `undefined` values omitted. `hash` itself is never part of the
 * hashed content (it is what we are computing). Deterministic: the same
 * entry always serializes to the same string.
 */
function canonicalHistoryEntry(
  entry: Omit<EscrowHistoryEntry, "hash">
): string {
  const obj: Record<string, unknown> = {
    seq: entry.seq,
    event: entry.event,
    from: entry.from,
    to: entry.to,
    at: entry.at,
  };
  if (entry.actor !== undefined) obj.actor = entry.actor;
  if (entry.note !== undefined) obj.note = entry.note;
  if (entry.amount !== undefined) obj.amount = entry.amount;
  if (entry.evidence !== undefined) obj.evidence = entry.evidence;
  if (entry.settlementRef !== undefined)
    obj.settlementRef = entry.settlementRef;
  if (entry.refundRef !== undefined) obj.refundRef = entry.refundRef;
  if (entry.splitCents !== undefined) obj.splitCents = entry.splitCents;
  if (entry.prevHash !== undefined) obj.prevHash = entry.prevHash;
  return JSON.stringify(obj);
}

function hashHistoryEntry(
  canonical: string,
  prevHash: string,
  key?: AuditKey
): string {
  const input = canonical + prevHash;
  return key === undefined
    ? createHash("sha256").update(input, "utf8").digest("hex")
    : createHmac("sha256", key).update(input, "utf8").digest("hex");
}

/**
 * Compare two hex digests in constant time. `timingSafeEqual` throws on
 * length mismatch, and `Buffer.from(x, "hex")` silently drops non-hex
 * characters, so both guards are applied explicitly: non-hex input, an
 * odd-length digest, or a length mismatch is simply `false`, never a
 * throw — a forged digest shape must fail verification, not crash the
 * caller. Unkeyed chains keep plain `===` (tamper evidence, not a MAC);
 * this helper exists for the keyed (HMAC) comparison only.
 */
function constantTimeHexEqual(
  expected: string,
  actual: string | undefined
): boolean {
  if (actual === undefined) return false;
  if (
    expected.length !== actual.length ||
    expected.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(expected) ||
    !/^[0-9a-fA-F]+$/.test(actual)
  ) {
    return false;
  }
  const expectedBytes = Buffer.from(expected, "hex");
  const actualBytes = Buffer.from(actual, "hex");
  return (
    expectedBytes.length === actualBytes.length &&
    timingSafeEqual(expectedBytes, actualBytes)
  );
}

/**
 * Locate the first entry where the hash chain breaks, so a caller can
 * name it instead of reporting only "the chain is broken". Returns the
 * 0-based index of the first entry whose `prevHash` does not link to
 * the previous entry's `hash` (genesis links to
 * {@link GENESIS_PREV_HASH}), whose stored `hash` does not recompute
 * from the entry content, or — in a mixed log — whose chained-ness
 * differs from the first entry's. Returns `null` when the chain is
 * intact, which includes an empty history and a fully hashless legacy
 * history (there is no chain to break there).
 *
 * This is the single walk {@link verifyHistoryChain} and
 * {@link parseEscrowHistory} share, so the boolean verdict and the
 * located break can never disagree about where the chain fails.
 */
function findFirstChainBreak(
  history: readonly EscrowHistoryEntry[],
  key?: AuditKey
): number | null {
  if (history.length === 0) return null;
  const carried = history.map(
    (e) => e.hash !== undefined || e.prevHash !== undefined
  );
  if (carried.every((c) => !c)) return null; // legacy: nothing to verify
  if (carried.some((c) => !c)) {
    // Mixed: the first entry that breaks the first entry's pattern.
    for (let i = 1; i < carried.length; i++) {
      if (carried[i] !== carried[0]) return i;
    }
    return null; // unreachable: some() above already found a differing entry
  }
  let expectedPrev = GENESIS_PREV_HASH;
  for (let i = 0; i < history.length; i++) {
    const entry = history[i];
    if (entry === undefined) {
      throw new Error(`history[${i}] is missing`);
    }
    if (entry.prevHash !== expectedPrev) return i;
    const canonical = canonicalHistoryEntry(entry);
    const recomputed = hashHistoryEntry(canonical, entry.prevHash!, key);
    if (typeof entry.hash !== "string") return i;
    // Keyed links are MACs: compare in constant time so an online
    // verifier gives no per-byte timing oracle. The unkeyed chain is
    // tamper-evidence only (its digests are not keyed secrets), so its
    // comparison stays a plain equality — semantics unchanged.
    const intact =
      key === undefined
        ? recomputed === entry.hash
        : constantTimeHexEqual(recomputed, entry.hash);
    if (!intact) {
      return i;
    }
    expectedPrev = entry.hash;
  }
  return null;
}

/**
 * Verify the hash chain of an audit history. Returns `true` when the
 * chain is intact: every entry's `prevHash` matches the previous entry's
 * `hash` (genesis links to {@link GENESIS_PREV_HASH}) and every `hash`
 * recomputes from the entry content.
 *
 * Semantics for histories without a chain:
 *  - empty history -> `true` (vacuous);
 *  - no entry carries hash fields (legacy snapshots) -> `true`: there is
 *    no chain to verify, mirroring the snapshot parser's legacy
 *    pass-through;
 *  - a mix of chained and hashless entries -> `false` (fail closed).
 *
 * Keyed chains: when the history was produced by an escrow constructed
 * with {@link EscrowOptions.auditKey}, pass the same key as the second
 * argument — the links are HMAC-SHA256, so verification without the key
 * (or with the wrong key) returns `false`, and conversely an unkeyed
 * chain returns `false` when a key is supplied (fail-closed both ways).
 * An invalid `key` value itself (empty, or not a string/Buffer) is a
 * caller configuration error and throws, mirroring the constructor.
 * In keyed mode the stored MAC is compared in constant time, so an
 * online verifier leaks no per-byte timing signal; unkeyed chains keep
 * plain `===` (tamper evidence, not a MAC).
 *
 * Note: beyond the array/object shape below, this checks integrity
 * only, not structure. A re-sequenced or structurally invalid history
 * still needs parseEscrowSnapshot (via {@link Escrow.fromJSON}) for the
 * seq/edge/timestamp rules. It answers only whether the chain holds;
 * when the answer is `false`, {@link parseEscrowHistory} names the
 * first entry where the chain breaks (`invalid snapshot: history[N]: …
 * at entry seq <n>`).
 *
 * Shape failures are caller bugs and throw, in the same words as
 * {@link parseEscrowHistory}: a non-array history throws
 * `invalid history: history must be an array`, and a non-object entry
 * throws `invalid history: entry[N]: entry must be an object` naming
 * the first offending index (an array entry is not an object here).
 * The checks run after the `key` configuration error, so a bad key is
 * the error the caller sees even when the history is also malformed.
 * A history that is well-shaped but whose chain is broken still
 * returns `false`, never throws: throwing is reserved for input the
 * function cannot even walk, not for a verdict.
 */
export function verifyHistoryChain(
  history: readonly EscrowHistoryEntry[],
  key?: AuditKey
): boolean {
  if (key !== undefined) assertAuditKey(key);
  if (!Array.isArray(history)) {
    throw new Error("invalid history: history must be an array");
  }
  for (let i = 0; i < history.length; i++) {
    if (!isRecord(history[i])) {
      throw new Error(`invalid history: entry[${i}]: entry must be an object`);
    }
  }
  return findFirstChainBreak(history, key) === null;
}

/**
 * Resolve a `stateAt` query time to epoch milliseconds. Accepts a Date
 * or an ISO-8601 string — any parseable form, not just canonical: the
 * query time is caller input, not audit data, so the canonical-ISO bar
 * that `parseEscrowHistory` applies to stored entries does not apply
 * here. Anything else, or an unparseable value, is a caller error,
 * thrown before any history is read (mirroring how `fromHistory`
 * validates its options before touching the log).
 */
function resolveStateAtTime(time: Date | string): number {
  if (time instanceof Date) {
    const ms = time.getTime();
    if (Number.isFinite(ms)) return ms;
  } else if (typeof time === "string") {
    const ms = Date.parse(time);
    if (Number.isFinite(ms)) return ms;
  }
  throw new Error(
    `invalid stateAt time: expected a valid Date or ISO-8601 string, got ${String(time)}`,
  );
}

/**
 * State at a moment, from already-validated entries: the `to` of the
 * last entry whose `at` is at or before the query time. The boundary is
 * inclusive — a query exactly on an entry's timestamp sees that entry's
 * effect, the same boundary `isOverdue` uses (`now >= deadline`). No
 * entry at or before the time means the escrow had not moved yet, so
 * the answer is the initial state, "CREATED". Entries are non-decreasing
 * in `at` (`parseEscrowHistory` enforces it; `dispatch` writes
 * canonical ISO), so the scan stops at the first entry past the query
 * time.
 */
function stateAtFromEntries(
  entries: readonly EscrowHistoryEntry[],
  timeMs: number,
): EscrowState {
  let state: EscrowState = "CREATED";
  for (const entry of entries) {
    if (Date.parse(entry.at) > timeMs) break;
    state = entry.to;
  }
  return state;
}

/**
 * Time travel over a raw audit log: the state the escrow was in at a
 * moment, without rebuilding the escrow. The log is validated with the
 * same `parseEscrowHistory` checklist `fromHistory` applies — a broken
 * chain throws `invalid snapshot: …` instead of returning a guessed
 * state — and a keyed chain needs the same `auditKey` a rehydration
 * would. Pure: reads the log, never mutates it.
 *
 *   stateAtFromHistory(log, "2026-03-01T11:30:00.000Z"); // => "MILESTONE_SUBMITTED"
 */
export function stateAtFromHistory(
  history: unknown,
  time: Date | string,
  auditKey?: AuditKey,
): EscrowState {
  const timeMs = resolveStateAtTime(time);
  const entries = parseEscrowHistory(history, auditKey);
  return stateAtFromEntries(entries, timeMs);
}

/**
 * Standalone event-sourced replay: the final state of a bare audit log,
 * without rebuilding the escrow. The log is validated with the same
 * `parseEscrowHistory` checklist `fromHistory` applies — seq from 1
 * with no gaps, from/to chain continuous, legal edges, canonical
 * timestamps, and a fully chained history's hash chain re-verified
 * (with `opts.auditKey` when the chain is keyed) — so a broken log
 * throws `invalid snapshot: …` instead of returning a guessed state.
 * An empty history replays to `"CREATED"` (the genesis state, the same
 * state an empty log rebuilds to via `Escrow.fromHistory`).
 *
 * Division of labour with the neighbouring readers: `replay` answers
 * only "where did this log end" (the last entry's `to`); use
 * `stateAtFromHistory` for time travel ("where was it at a moment")
 * and `Escrow.fromHistory` when a live, dispatchable escrow is what
 * the receiving end needs. Pure: reads the log, never mutates it, and
 * returns a bare state string — the caller keeps the (detached,
 * validated) entries only if it asks `parseEscrowHistory` for them.
 *
 *   replay(log); // => "VERIFIED" (last entry's `to`)
 *   replay([]); // => "CREATED"
 */
export function replay(
  history: unknown,
  opts?: { auditKey?: AuditKey },
): EscrowState {
  const entries = parseEscrowHistory(history, opts?.auditKey);
  return entries.length === 0
    ? "CREATED"
    : entries[entries.length - 1]!.to;
}

/**
 * Chain a parsed history: entries that already carry a chain pass
 * through untouched (the parser verified them); a fully hashless legacy
 * history gets its chain computed deterministically from the genesis
 * constant. Mixed input never reaches here — parseEscrowSnapshot rejects
 * it. The audit content is never altered: the hash is a pure function of
 * the entry fields.
 */
function chainHistoryEntries(
  history: EscrowHistoryEntry[],
  key?: AuditKey
): EscrowHistoryEntry[] {
  if (history.length === 0) return history;
  if (history[0]?.hash !== undefined) return history; // already chained
  let prevHash = GENESIS_PREV_HASH;
  return history.map((entry) => {
    const chained: EscrowHistoryEntry = { ...entry, prevHash };
    chained.hash = hashHistoryEntry(canonicalHistoryEntry(chained), prevHash, key);
    prevHash = chained.hash;
    return chained;
  });
}

/**
 * Options accepted by {@link Escrow.dispatch}. Unknown keys fail closed:
 * dispatch throws `invalid dispatch options: unknown option "<key>"`
 * before any field is read (see `DISPATCH_OPTION_FIELDS` in
 * `src/stateMachine.ts`), so a typo'd key can never silently drop a
 * guard it was meant to set.
 */
export interface DispatchOptions {
  /**
   * Caller-supplied actor name for this dispatch — who (by the caller's
   * assertion) is performing it, e.g. `"dao-arbitrator"`, `"oracle"`,
   * or `"system"`.
   *
   * When present it must be a non-empty string no longer than
   * {@link MAX_ACTOR_LENGTH} characters (256), otherwise dispatch
   * throws `invalid dispatch options: actor must be a non-empty
   * string, got …` (or `… actor must be at most 256 characters,
   * got …` for an oversized one) before anything is appended (an
   * empty actor has zero audit value — `undefined` is the anonymous
   * form; the length check runs before the idempotency dedup and the
   * RBAC check, so an oversized actor reports the length error
   * first). A valid
   * actor is recorded verbatim on the audit history entry
   * ({@link EscrowHistoryEntry.actor}) and covered by its hash chain.
   *
   * RBAC: when the escrow was constructed with a
   * {@link EscrowOptions.rolePolicy} that lists the dispatched event,
   * `actor` must be present and exactly match one of the allowlisted
   * names (case-sensitive), otherwise dispatch throws
   * `actor not authorized for …` — before any transition, with no
   * history append and no idempotency-key consumption (see
   * {@link Escrow.dispatch} for the full check ordering). Events not
   * listed in the policy are unrestricted, and with no policy at all
   * the actor is purely audit metadata.
   *
   * This is NOT identity authentication: the caller asserts the
   * string; nothing verifies who the caller is. See SECURITY.md.
   */
  actor?: string;
  /**
   * Optional idempotency key (payments-style retry safety).
   *
   * The key must be a non-empty string no longer than
   * {@link MAX_IDEMPOTENCY_KEY_LENGTH} characters (256). A longer key
   * is rejected outright, never truncated — truncation would change
   * which deliveries the key dedupes — and a rejected dispatch
   * consumes no key, so the caller can retry with a shorter one.
   * When a key has been seen before with the same dispatch — the same
   * event and the same payload (`actor`, `amount`, `settlementRef`,
   * `refundRef`, `splitCents`, `evidence`) — dispatch is a no-op: it
   * returns the *current* state and appends nothing to the audit
   * history, without validating the transition (a duplicate delivery
   * must not fail just because the escrow has since moved on). The key
   * is bound to the dispatch it first executed (see
   * {@link IdempotencyFingerprint}): reusing the same key for a
   * different event, a different actor, or a different amount or
   * reference throws
   * `dispatch conflict: idempotency key "<key>" was already used for
   * <event>, got <event>` instead of silently reporting success — a
   * redelivered PARTIAL_RELEASE webhook and a fresh release that
   * accidentally reused the key are different dispatches, and the
   * second one must fail loudly rather than vanish into a no-op. Only
   * `at` and `expectedSeq` are excluded from the binding (a legitimate
   * retry may carry a fresh timestamp or seq), as is `note` (an
   * annotation, not payment identity).
   *
   * Legacy keys — seeded through `EscrowOptions.idempotencyKeys` or
   * restored from a snapshot written before fingerprints existed —
   * carry no fingerprint and keep the pre-#1508 any-event no-op: a
   * seeded key dedupes whatever event it is replayed under. The binding
   * is recorded where the dispatch happened, never invented afterwards.
   *
   * Keys are recorded only after a dispatch succeeds — a failed dispatch
   * (invalid transition, invalid amount) does not consume the key, so the
   * caller can retry the same key with corrected input.
   *
   * The seen-key set IS part of `toJSON()`/`fromJSON()` snapshots (as
   * `idempotencyKeys`, written only when non-empty — see
   * {@link EscrowSnapshot.idempotencyKeys}): after a restart, a restored
   * escrow still treats an already-consumed key as a duplicate, so
   * cross-restart replays stay exactly-once as long as the caller
   * persists snapshots through `toJSON()`. This is still per-escrow,
   * single-process protection — not a distributed idempotency store:
   * two processes restoring the same snapshot independently can each
   * execute the same key once.
   */
  idempotencyKey?: string;
  /**
   * Evidence reference for a VERIFY_PASS dispatch — e.g. a Chainlink
   * request ID, a zk proof commitment, or a TEE attestation quote hash.
   *
   * Accepted ONLY on VERIFY_PASS (any other event throws). When present it
   * must be a non-empty string no longer than
   * {@link MAX_EVIDENCE_LENGTH} characters (longer references are
   * rejected, never truncated — truncation would change what the
   * reference points at) and is recorded verbatim on the audit
   * history entry. The library does NOT verify the evidence — it records
   * the caller's claim so downstream tooling can audit it. When the escrow
   * was constructed with `requireVerifyEvidence: true`, evidence is
   * mandatory for VERIFY_PASS and a dispatch without it throws; otherwise
   * it is purely advisory.
   */
  evidence?: string;
  /**
   * Settlement reference for a RELEASE or ARBITRATE_SPLIT dispatch —
   * e.g. a chain transaction hash, a bank transfer reference, or a
   * payout batch id — so finance ops can reconcile the settlement
   * against the ledger without a second lookup. On a split it names
   * the one settlement batch that carries both legs (the creator
   * payout and the sponsor refund travel together); the per-leg
   * amounts are on the entry's `splitCents`, not in the ref.
   *
   * Accepted ONLY on RELEASE and ARBITRATE_SPLIT (any other event
   * throws). When present it must be a non-empty string no longer
   * than {@link MAX_SETTLEMENT_REF_LENGTH} characters (longer
   * references are rejected, never truncated — truncation would
   * change which transfer the reference names) and is recorded
   * verbatim on the audit history entry. The library does NOT verify
   * the settlement — it records the caller's claim so downstream
   * tooling can audit it. No uniqueness is enforced: one ref may
   * settle several escrows (one payout batch, one bank transfer),
   * mirroring the dataquest lifecycle's `payoutRef` semantics. A
   * RELEASE without a ref stays legal by default — the ref is
   * advisory, not a gate, unless the escrow was constructed with
   * `requireSettlementRef: true` (see
   * {@link EscrowOptions.requireSettlementRef}); the same gate, when
   * enabled, also requires a ref on ARBITRATE_SPLIT.
   */
  settlementRef?: string;
  /**
   * Accepted ONLY on ARBITRATE_REFUND (any other event throws). When
   * present it must be a non-empty string no longer than
   * {@link MAX_SETTLEMENT_REF_LENGTH} characters (longer references
   * are rejected, never truncated — truncation would change which
   * refund the reference names) and is recorded verbatim on the
   * audit history entry. The mirror of `settlementRef` for the refund
   * side: the library does NOT verify the refund — it records the
   * caller's claim so downstream tooling can audit it. No uniqueness
   * is enforced: one ref may refund several escrows (one refund
   * batch, one bank transfer), mirroring the dataquest lifecycle's
   * `payoutRef` semantics. An ARBITRATE_REFUND without a ref stays
   * legal by default — the ref is advisory, not a gate,
   * unless the escrow was constructed with
   * `requireRefundRef: true` (see
   * {@link EscrowOptions.requireRefundRef}).
   */
  refundRef?: string;
  /**
   * Arbitrated split for an ARBITRATE_SPLIT dispatch — see
   * {@link ArbitrationSplitCents}: the creator's and sponsor's
   * shares of the still-locked balance, in whole integer cents.
   *
   * Accepted ONLY on ARBITRATE_SPLIT (any other event throws) and
   * REQUIRED there: the split amounts are the event, the same way
   * the amount is the event on PARTIAL_RELEASE. The two shares
   * must sum exactly to the still-locked balance (FUND total minus
   * prior PARTIAL_RELEASE total, in cents) — a split divides the
   * whole balance, so after a split nothing stays locked. The sum
   * is compared in `BigInt`, so shares whose sum overflows
   * `Number.MAX_SAFE_INTEGER` are rejected as a mismatch instead
   * of silently rounding. Recorded verbatim on the audit history
   * entry (`EscrowHistoryEntry.splitCents`) and covered by its hash
   * chain. A split's settlement reference travels separately, as
   * `settlementRef` (see above).
   */
  split?: ArbitrationSplitCents;
  /**
   * Audit timestamp for this dispatch — injectable so dispatch-level
   * tests and replay scenarios can pin the clock (quorum approvals have
   * `QuorumConfig.now` and webhook payloads have `BuildWebhookOptions.now`;
   * the audit entry's `at` was previously the one timestamp with no
   * injection point).
   *
   * When omitted, the wall clock is used (`new Date().toISOString()`),
   * exactly as before. When given:
   *  - a `Date` is normalized via `toISOString()` (an invalid Date —
   *    `getTime()` is NaN — throws);
   *  - a string must ALREADY be canonical ISO-8601 — exactly what
   *    `new Date(ms).toISOString()` produces, the same `isCanonicalIso`
   *    rule `parseEscrowSnapshot` enforces — so non-canonical
   *    strings like `"2026-03-01"` or `"2026-03-01T10:00:00Z"` (no
   *    fractional seconds) throw instead of being silently normalized;
   *  - any other type throws.
   *
   * The value must also not be earlier than the previous history
   * entry's `at` (non-decreasing — again the snapshot rule), so a
   * history built from injected timestamps always round-trips through
   * `toJSON()`/`fromJSON()`. All validation happens before anything is
   * appended: a rejected `at` leaves state and history untouched and
   * does not consume an idempotency key. A valid `at` is recorded
   * verbatim on the audit entry and is covered by the entry's hash
   * chain like every other field — tampering with a persisted `at`
   * breaks {@link verifyHistoryChain}.
   */
  at?: Date | string;
  /**
   * Optimistic-concurrency guard: the caller asserts the sequence
   * number it based its decision on — the current history length,
   * which is also the last entry's `seq` (`0` for an escrow with no
   * history yet). Two writers that both read the same snapshot and
   * then race to dispatch RELEASE / REFUND off it are exactly the
   * scenario this guards: the second writer's stale `expectedSeq`
   * fails loudly with `dispatch conflict: …` instead of silently
   * advancing a state it never saw.
   *
   * The guard is checked before every other dispatch validation and
   * before the idempotency dedupe (see {@link Escrow.dispatch} for the
   * full ordering), so a mismatch changes nothing: no state move, no
   * history entry, no idempotency key consumed, no listener notified —
   * re-reading the escrow and retrying with the fresh seq (and the
   * same idempotency key, if any) works. A non-integer or negative
   * value is a caller configuration error and throws
   * `invalid dispatch options: …`. Omitting `expectedSeq` preserves
   * the exact pre-guard behavior.
   *
   * Honest limit: this is a single-process optimistic lock — the
   * comparison is against the in-memory history. Two processes that
   * each restored the same snapshot can still race; cross-process
   * writers need compare-and-swap in the durable store itself (e.g.
   * a conditional update keyed on a version column). The sibling
   * dataquest-task-lifecycle repo carries the paired guard with
   * identical semantics.
   */
  expectedSeq?: number;
}

/**
 * Listener called after every successful {@link Escrow.dispatch}:
 * `(event, from, to, entry)`. The entry is a frozen, detached copy of
 * the audit entry — a listener cannot rewrite the audit trail.
 */
export type EscrowEventListener = (
  event: EscrowEvent,
  from: EscrowState,
  to: EscrowState,
  entry: EscrowHistoryEntry
) => void;

/**
 * Context handed to a `subscribe()` `onError` hook when a listener throws:
 * the dispatch that was being notified.
 */
export interface ListenerErrorContext {
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
}

/**
 * Options for `subscribe()`.
 */
export interface SubscribeOptions {
  /**
   * Called when the listener throws, with the caught error and the
   * dispatch context. Isolation semantics are unchanged: the error is
   * still swallowed after `onError` runs, and a throwing `onError`
   * itself is swallowed too — no error hook can ever break dispatch
   * or corrupt the audit trail.
   */
  onError?: (err: unknown, context: ListenerErrorContext) => void;
}

/**
 * Options accepted by the {@link Escrow} constructor.
 */
export interface EscrowOptions {
  /**
   * When true, `dispatch("VERIFY_PASS")` requires a non-empty `evidence`
   * reference (passed via {@link DispatchOptions.evidence}) and throws
   * otherwise, with no history residue. This is the controlled, auditable
   * version of the caller's trust decision: the library still cannot
   * verify that the referenced oracle attestation is real (it records the
   * claim, it does not check it), but an evidence-free VERIFY_PASS is no
   * longer possible.
   *
   * Default: false (unchanged legacy behavior). The flag IS part of
   * `toJSON()`/`fromJSON()` snapshots (as `requireVerifyEvidence`,
   * written only when true — see {@link EscrowSnapshot}): a restored
   * escrow keeps enforcing the gate unless
   * `Escrow.fromJSON(snapshot, { requireVerifyEvidence: false })`
   * explicitly overrides it. A legacy snapshot without the field
   * restores with the gate off.
   */
  requireVerifyEvidence?: boolean;

  /**
   * Optional cap on the total locked deposit (sum of all FUND amounts
   * minus all PARTIAL_RELEASE amounts — the net locked balance).
   * A `dispatch("FUND", note, amount)` that would push the locked total
   * above this cap throws a descriptive error and appends nothing — the
   * failed dispatch leaves no audit residue. A partial release frees
   * locked room again: after releasing, a top-up up to the freed amount
   * is legal, so the cap never contradicts a release-then-top-up
   * sequence. FUND dispatches without an amount are not counted toward
   * the cap (they carry no money).
   *
   * Must be a finite non-negative number when set (validated with
   * `assertNonNegativeMoney` in the constructor). Default: undefined
   * (no cap, unchanged legacy behavior). The cap IS part of
   * `toJSON()`/`fromJSON()` snapshots (as `maxDeposit`, written only
   * when set — see {@link EscrowSnapshot}): a restored escrow keeps
   * enforcing it unless `Escrow.fromJSON(snapshot, { maxDeposit })`
   * explicitly overrides it. A legacy snapshot without the field
   * restores uncapped. The audit key is the deliberate exception:
   * it is never written into a snapshot.
   */
  maxDeposit?: number;

  /**
   * Optional per-state visit budget: state → the maximum number of
   * times the escrow may ENTER that state. This is the state-level
   * answer to the milestone loop the transition table otherwise
   * leaves unbounded — `FUNDED → SUBMIT_MILESTONE →
   * MILESTONE_SUBMITTED → PARTIAL_RELEASE → FUNDED` re-opens the
   * milestone for the remaining tranches, so a caller (or a malicious
   * actor) can cycle it forever and grow the history without bound.
   * A visit is counted as 1 for the escrow's initial state (the first
   * history entry's `from`, or the current state when the history is
   * still empty) plus 1 per history entry whose `to` is that state —
   * so the count is derived from the append-only history, exactly
   * like the deposit cap's locked total, and survives `toJSON()` /
   * `fromJSON()` round-trips without resetting. States absent from
   * the map are unlimited, and omitting the map disables the check
   * entirely (the pre-budget behavior). Each budget must be a
   * positive integer — 0 would already be spent by the initial visit
   * itself, so it is a construction error, not a usable budget;
   * anything else throws `invalid option: …` at construction.
   * The check runs in `dispatch()` after the transition-legality,
   * RBAC, and amount / deposit-cap checks and before anything is
   * appended or any idempotency key is consumed, so a rejected
   * dispatch leaves no trace and a retry with the same key still
   * executes (for a different, legal event). The budget IS part of
   * `toJSON()`/`fromJSON()` snapshots (as `maxVisitsByState`,
   * written only when non-empty — see {@link EscrowSnapshot}): a
   * restored escrow keeps enforcing it unless
   * `Escrow.fromJSON(snapshot, { maxVisitsByState })` explicitly
   * overrides it. A legacy snapshot without the field restores
   * unbudgeted. A bare history carries no budget, so
   * `Escrow.fromHistory(id, history, { maxVisitsByState })` is the
   * way to re-attach it there. Read the count any time with
   * {@link Escrow.visitCount}.
   *
   * Honest limit: the budget caps re-entry into a state, not the
   * total history length — an escrow can still grow a long history
   * by walking distinct states and events the budget does not list.
   * And a budget of 1 on a state the escrow starts in does not block
   * leaving it (no edge re-enters CREATED): it only blocks the
   * re-entry that would exceed the budget. See SECURITY.md.
   */
  maxVisitsByState?: Partial<Record<EscrowState, number>>;

  /**
   * Optional secret key that upgrades the audit hash chain from plain
   * SHA-256 to HMAC-SHA256 (keyed mode). With a key set, every entry's
   * `hash` is `HMAC-SHA256(canonical(entry) + prevHash, auditKey)`:
   * rewriting a persisted snapshot then requires the key as well as the
   * data, so a full-log rewrite with recomputed hashes is detected
   * without the key. Verification is fail-closed across modes: a keyed
   * chain does not verify without the key or with the wrong key, and
   * an unkeyed chain does not verify when a key is supplied.
   *
   * Must be a non-empty string or Buffer when set (an empty key is a
   * constructor error — it would silently provide no MAC security).
   * Default: undefined (unkeyed chain, unchanged legacy behavior).
   *
   * Like the other options, the key is per-instance configuration and
   * is NEVER part of `toJSON()`/`fromJSON()` snapshots: a restored
   * escrow must be given the key again via {@link Escrow.fromJSON}'s
   * second parameter, and a keyed snapshot restored without it is
   * rejected as a broken hash chain. Key generation, storage, and
   * distribution are the caller's responsibility — see SECURITY.md.
   */
  auditKey?: AuditKey;

  /**
   * Optional event-level RBAC policy: event → allowed actor names
   * (see {@link RolePolicy} and {@link DispatchOptions.actor}).
   * Events not listed are unrestricted; omitting the policy disables
   * the check entirely (the pre-policy behavior).
   *
   * Validated strictly at construction via `assertRolePolicy` with
   * tag `invalid option`: event names must be legal
   * {@link EscrowEvent}s and values must be non-empty arrays of
   * non-empty strings (duplicates are deduped); anything else throws
   * `invalid option: rolePolicy …` before the escrow exists.
   *
   * Default: undefined (no policy, unchanged legacy behavior).
   * Unlike `requireVerifyEvidence`/`maxDeposit`/`auditKey`, the
   * policy IS part of `toJSON()`/`fromJSON()` snapshots (as
   * `rolePolicy`, written only when non-empty — see
   * {@link EscrowSnapshot.rolePolicy}): a restored escrow keeps
   * enforcing it unless `Escrow.fromJSON(snapshot, opts)` is given
   * an explicit `opts.rolePolicy`, which overrides the snapshot's
   * policy entirely.
   *
   * Honest limit: this is a caller-supplied allowlist, NOT identity
   * authentication — the caller asserts the actor string and nothing
   * verifies who the caller is. See SECURITY.md.
   */
  rolePolicy?: RolePolicy;

  /**
   * Optional up-front enforcement of audit attribution: when `true`,
   * every `dispatch()` without an `actor` throws
   * `actor required: …` and appends nothing. This is the opt-in
   * up-front counterpart to the advisory default, under which an
   * anonymous dispatch is legal and the entry simply omits the actor
   * — for audit regimes where every state change must be attributable
   * to a named actor. It complements, rather than replaces,
   * `rolePolicy`: a policy only constrains the events it lists, while
   * `requireActor` constrains all of them (a listed event still needs
   * a matching actor, not just any actor). The gate runs after the
   * transition-legality, RBAC, and deposit-cap checks and before
   * anything is appended or any idempotency key is consumed, so a
   * rejected dispatch leaves no trace and a retry with an actor and
   * the same key still executes. The flag IS part of
   * `toJSON()`/`fromJSON()` snapshots (as `requireActor`, written
   * only when true — see {@link EscrowSnapshot}): a restored escrow
   * keeps enforcing the gate unless
   * `Escrow.fromJSON(snapshot, { requireActor: false })` explicitly
   * overrides it. A legacy snapshot without the field restores with
   * the gate off. A bare history carries no gate, so
   * `Escrow.fromHistory(id, history, { requireActor: true })` is
   * still the way to re-attach it there.
   * Invalid values throw `invalid option: …` at construction.
   *
   * Default: false (unchanged legacy behavior).
   *
   * Honest limit: requiring an actor cannot verify who the actor
   * really is — it only guarantees the audit trail names one.
   * See SECURITY.md.
   */
  requireActor?: boolean;

  /**
   * Optional up-front enforcement of settlement-reference recording:
   * when `true`, `dispatch("RELEASE")` or
   * `dispatch("ARBITRATE_SPLIT")` without a `settlementRef`
   * throws `settlement reference required: …` and appends nothing.
   * This is the opt-in up-front counterpart to the advisory default,
   * under which a RELEASE or ARBITRATE_SPLIT without a reference is
   * legal and the entry simply omits it — for settlement flows where
   * an external transfer reference (chain tx hash, bank transfer
   * ref, payout batch id) always exists. The gate runs after the
   * transition-legality, RBAC, and deposit-cap checks (after the
   * `requireActor` gate) and before anything is appended or any
   * idempotency key is consumed, so a rejected dispatch leaves no
   * trace and a retry with a reference and the same key still
   * executes. Like `requireActor`, the switch is escrow
   * configuration, not audit data. The flag IS part of
   * `toJSON()`/`fromJSON()` snapshots (as `requireSettlementRef`,
   * written only when true — see {@link EscrowSnapshot}): a restored
   * escrow keeps enforcing the gate unless
   * `Escrow.fromJSON(snapshot, { requireSettlementRef: false })`
   * explicitly overrides it. A legacy snapshot without the field
   * restores with the gate off. A bare history carries no gate, so
   * `Escrow.fromHistory(id, history, { requireSettlementRef: true })`
   * is still the way to re-attach it there.
   * Invalid values throw `invalid option: …` at construction.
   *
   * Default: false (unchanged legacy behavior).
   *
   * Honest limit: requiring a reference cannot verify the external
   * settlement happened — it only guarantees the audit trail says
   * which transfer it was. See SECURITY.md.
   */
  requireSettlementRef?: boolean;

  /**
   * Optional up-front enforcement of refund-reference recording:
   * when `true`, `dispatch("ARBITRATE_REFUND")` without a
   * `refundRef` throws `refund reference required: …` and appends
   * nothing. This is the opt-in up-front counterpart to the advisory
   * default, under which an ARBITRATE_REFUND without a reference is
   * legal and the entry simply omits it — for refund flows where an
   * external refund reference (bank refund ref, gateway refund id,
   * refund batch id) always exists. The gate runs after the
   * transition-legality, RBAC, and deposit-cap checks (after the
   * `requireActor` and `requireSettlementRef` gates) and before
   * anything is appended or any idempotency key is consumed, so a
   * rejected dispatch leaves no trace and a retry with a reference
   * and the same key still executes. Like `requireActor` and
   * `requireSettlementRef`, the switch is escrow configuration, not
   * audit data. The flag IS part of `toJSON()`/`fromJSON()` snapshots
   * (as `requireRefundRef`, written only when true — see
   * {@link EscrowSnapshot}): a restored escrow keeps enforcing the
   * gate unless `Escrow.fromJSON(snapshot, { requireRefundRef: false })`
   * explicitly overrides it. A legacy snapshot without the field
   * restores with the gate off. A bare history carries no gate, so
   * `Escrow.fromHistory(id, history, { requireRefundRef: true })`
   * is still the way to re-attach it there.
   * Invalid values throw `invalid option: …` at construction.
   *
   * Default: false (unchanged legacy behavior).
   *
   * Honest limit: requiring a reference cannot verify the external
   * refund happened — it only guarantees the audit trail says
   * which transfer it was. See SECURITY.md.
   */
  requireRefundRef?: boolean;

  /**
   * Optional advisory deadline attached at construction — the
   * constructor-time equivalent of {@link Escrow.setDeadline}: a Date
   * or a parseable string, stored as canonical ISO-8601, with the
   * exact same fail-fast validation (an unparseable value throws
   * `invalid deadline: …` from the constructor, so no instance is
   * produced). The deadline is advisory only — it never moves the
   * escrow by itself; a watchdog reads `isOverdue()` and dispatches
   * `EXPIRE` explicitly.
   *
   * This closes the asymmetry with `setDeadline()` for the
   * history-only restore path: `Escrow.fromHistory(id, history,
   * { deadline })` installs the deadline through the constructor,
   * where a bare history alone carries none. Like `rolePolicy`
   * (and unlike `requireVerifyEvidence`/`maxDeposit`/`auditKey`),
   * the deadline IS snapshot state: `toJSON()` includes it when
   * set, and on `Escrow.fromJSON` an explicit `opts.deadline`
   * overrides the snapshot's deadline entirely, mirroring the
   * `rolePolicy` override semantics; when omitted, the snapshot's
   * deadline is restored as-is.
   */
  deadline?: Date | string;

  /**
   * Optional list of already-consumed dispatch idempotency keys to seed
   * the escrow with at construction — the caller-side half of the
   * restore story. A bare audit history carries no key set (see
   * {@link Escrow.fromHistory}), so a rebuild from a log alone would
   * re-execute a key consumed before the log was taken; passing the
   * keys here re-attaches them, and a replayed dispatch stays a no-op.
   * This closes the asymmetry with the dataquest lifecycle, whose
   * `fromHistory(id, history, { idempotencyKeys })` already accepts
   * the same option.
   *
   * Validated strictly at construction via `assertIdempotencyKeys`
   * with tag `invalid option`: the value must be an array of
   * non-empty strings, each no longer than
   * {@link MAX_IDEMPOTENCY_KEY_LENGTH} characters (duplicates are
   * deduped); anything else throws
   * `invalid option: idempotencyKeys …` before the escrow exists.
   * Default: undefined (empty key set, unchanged legacy behavior).
   *
   * Unlike `rolePolicy`/`deadline`, the keys are NOT snapshot state
   * as an option — but the seeded keys join the consumed set, which
   * `toJSON()` does write when non-empty (see {@link EscrowSnapshot}),
   * so a seeded escrow's snapshot carries them onward. On
   * `Escrow.fromJSON`, an explicit `opts.idempotencyKeys` is UNIONED
   * with the snapshot's keys, never an override: dropping snapshot
   * keys would let a consumed key re-execute, while the caller's
   * extra keys are additional consumed keys.
   */
  idempotencyKeys?: string[];

  /**
   * Optional record that re-attaches the fingerprint a seeded key was
   * consumed with (see {@link IdempotencyFingerprint} for the shape):
   * the counterpart to `idempotencyKeys` for `fromHistory()` restores
   * that need the binding preserved, not just the bare key. Every
   * record key must already be present in `idempotencyKeys` — a
   * fingerprint for a key the escrow never consumed is rejected at
   * construction, fail-closed. Keys left out of the record stay legacy
   * bare keys. Invalid values throw `invalid option: …` at
   * construction. On `Escrow.fromJSON`, an explicit
   * `opts.idempotencyKeyFingerprints` is UNIONED with the snapshot's
   * record, never an override (the caller's entry wins when both name
   * the same key), so a restored escrow keeps the binding a retry
   * relies on.
   */
  idempotencyKeyFingerprints?: Record<string, IdempotencyFingerprint>;
}

/**
 * Canonical JSON for signed-snapshot MACing: object keys sorted
 * recursively (so a JSON round-trip that reorders keys still
 * verifies), array order preserved (reordering history entries
 * would change the audit log, so it must change the MAC), and
 * primitives via `JSON.stringify`. A non-JSON value (notably
 * `undefined`, which `JSON.stringify` would silently drop) throws
 * instead of being silently normalized — a MAC computed over a
 * silently altered document would be worse than no MAC.
 * Same semantics as the sibling `SettlementEventDedupe` helper
 * (backlog #1010) and the rfc9421 `ReplayCache` signed snapshot's
 * canonical form. (Named distinctly from the entry-shaped
 * `canonicalHistoryEntry` above, which only handles one history
 * entry with a fixed key order.)
 */
function canonicalJsonForSignedSnapshot(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(
        "Escrow: cannot canonicalize a non-finite number for snapshot signing",
      );
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJsonForSignedSnapshot(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJsonForSignedSnapshot(record[key])}`,
      )
      .join(",")}}`;
  }
  throw new Error(
    `Escrow: cannot canonicalize a non-JSON value of type ${typeof value} for snapshot signing`,
  );
}

/**
 * Validate a signed-snapshot secret and return its bytes. A secret
 * is a non-empty string (UTF-8) or a non-empty `Buffer` — the same
 * input shapes as the sibling `SettlementEventDedupe` helper, and
 * deliberately without a length floor: this MAC is integrity
 * protection for a persisted snapshot, and the backlog contract
 * for this helper rejects only an empty secret, so a shorter caller
 * secret is the caller's risk to take (use a long random secret;
 * the envelope never records how long it was). An empty or
 * wrongly typed secret is a caller-configuration error, thrown
 * before any escrow state is touched.
 */
function signedSnapshotSecretBytes(secret: unknown): Buffer {
  if (typeof secret === "string") {
    if (secret.length === 0)
      throw new Error(
        "Escrow: signed snapshot secret must not be empty",
      );
    return Buffer.from(secret, "utf8");
  }
  if (Buffer.isBuffer(secret)) {
    if (secret.length === 0)
      throw new Error(
        "Escrow: signed snapshot secret must not be empty",
      );
    return secret;
  }
  throw new Error(
    `Escrow: signed snapshot secret must be a non-empty string or Buffer, got ${typeof secret}`,
  );
}

/**
 * Resolve the `expiresAt` for a signed snapshot export from
 * `EscrowExportSignedSnapshotOptions` (backlog #1103):
 * `expiresAt` must already be a canonical ISO-8601 UTC string,
 * `maxAgeMs` must be a positive finite number and is resolved
 * against `now` (default `Date.now()`), the two are mutually
 * exclusive, and `now` without `maxAgeMs` is a configuration error.
 * Returns `undefined` when the caller set neither (no expiry).
 * Mirrors the sibling dataquest `TaskLifecycle` resolver
 * (backlog #1076), same wording, same bar.
 *
 * Unknown option keys fail closed (backlog #1284): a typo'd
 * `expiry` used to be silently dropped, so the caller believed
 * the envelope expired in 2099 while it actually never expired.
 * The scan runs before any field is read, so a typo is reported
 * as itself.
 */
function resolveSignedSnapshotExpiresAt(
  opts: EscrowExportSignedSnapshotOptions | undefined,
): string | undefined {
  if (opts === undefined) return undefined;
  if (typeof opts !== "object" || opts === null || Array.isArray(opts))
    throw new Error(
      "Escrow: exportSignedSnapshot options must be an object",
    );
  for (const key of Object.keys(opts)) {
    if (!ESCROW_SIGNED_SNAPSHOT_EXPORT_OPTION_FIELDS.has(key)) {
      throw new Error(
        `Escrow: exportSignedSnapshot: unknown option "${key}"`,
      );
    }
  }
  const { expiresAt, maxAgeMs, now } = opts;
  if (expiresAt !== undefined && maxAgeMs !== undefined)
    throw new Error(
      "Escrow: exportSignedSnapshot options must not combine expiresAt and maxAgeMs",
    );
  if (now !== undefined && maxAgeMs === undefined)
    throw new Error(
      "Escrow: exportSignedSnapshot option now is only used with maxAgeMs",
    );
  if (
    now !== undefined &&
    (typeof now !== "number" || !Number.isFinite(now))
  )
    throw new Error(
      "Escrow: exportSignedSnapshot option now must be a finite number of milliseconds since the epoch",
    );
  if (expiresAt !== undefined) {
    if (!isCanonicalIso(expiresAt))
      throw new Error(
        "Escrow: exportSignedSnapshot option expiresAt must be a canonical ISO-8601 UTC timestamp string",
      );
    return expiresAt;
  }
  if (maxAgeMs !== undefined) {
    if (
      typeof maxAgeMs !== "number" ||
      !Number.isFinite(maxAgeMs) ||
      maxAgeMs <= 0
    )
      throw new Error(
        "Escrow: exportSignedSnapshot option maxAgeMs must be a positive finite number",
      );
    return new Date((now ?? Date.now()) + maxAgeMs).toISOString();
  }
  return undefined;
}

/**
 * HMAC-SHA256 (hex) over the canonical JSON of a snapshot — or,
 * when `expiresAt` is present, over the canonical JSON of
 * `{ expiresAt, snapshot }`, so the expiry timestamp is inside the
 * MAC coverage and cannot be extended without the secret. Envelopes
 * without `expiresAt` MAC exactly as before, so envelopes exported
 * before this field existed still verify.
 */
function computeSignedSnapshotMac(
  snapshot: EscrowSnapshot,
  secretBytes: Buffer,
  expiresAt?: string,
): string {
  const macInput =
    expiresAt === undefined ? snapshot : { expiresAt, snapshot };
  return createHmac("sha256", secretBytes)
    .update(canonicalJsonForSignedSnapshot(macInput), "utf8")
    .digest("hex");
}

/** Stateful escrow with an append-only audit history. */
export class Escrow {
  readonly id: string;
  private _state: EscrowState = "CREATED";
  private _history: EscrowHistoryEntry[] = [];
  private _seenIdempotencyKeys = new Set<string>();
  private _idempotencyKeyFingerprints = new Map<
    string,
    IdempotencyFingerprint
  >();
  private readonly _requireVerifyEvidence: boolean;
  private readonly _maxDeposit: number | undefined;
  private readonly _maxVisitsByState: Map<EscrowState, number>;
  private readonly _auditKey: AuditKey | undefined;
  private _rolePolicy: Map<EscrowEvent, string[]>;
  /**
   * Up-front enforcement for audit attribution. Escrow configuration:
   * never written into the JSON snapshot (see toJSON), so a restored
   * escrow re-enables it via fromJSON/fromHistory opts
   * ({ requireActor: true }).
   */
  private readonly _requireActor: boolean;
  /**
   * Up-front enforcement for settlement-reference recording.
   * Escrow configuration: never written into the JSON snapshot (see
   * toJSON), so a restored escrow re-enables it via
   * fromJSON/fromHistory opts ({ requireSettlementRef: true }).
   */
  private readonly _requireSettlementRef: boolean;
  /**
   * Up-front enforcement for refund-reference recording.
   * Escrow configuration: never written into the JSON snapshot (see
   * toJSON), so a restored escrow re-enables it via
   * fromJSON/fromHistory opts ({ requireRefundRef: true }).
   */
  private readonly _requireRefundRef: boolean;

  constructor(id: string, opts?: EscrowOptions) {
    // fromJSON validates the same rule; a live Escrow must never hold an id
    // its own snapshot validation would reject.
    if (typeof id !== "string" || id.length === 0) {
      throw new Error("invalid escrow: id must be a non-empty string");
    }
    if (id.length > MAX_ESCROW_ID_LENGTH) {
      throw new Error(
        `invalid escrow: id must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${id.length}`
      );
    }
    if (opts !== undefined) {
      if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
        throw new Error("invalid escrow options: opts must be an object");
      }
      // Unknown option fields fail closed (see ESCROW_OPTION_FIELDS),
      // checked before any field is consumed so a typo is reported as
      // itself, not as a missing-field default.
      for (const key of Object.keys(opts)) {
        if (!ESCROW_OPTION_FIELDS.has(key)) {
          throw new Error(`invalid escrow options: unknown option "${key}"`);
        }
      }
      if (
        opts.requireVerifyEvidence !== undefined &&
        typeof opts.requireVerifyEvidence !== "boolean"
      ) {
        throw new Error(
          `invalid escrow options: requireVerifyEvidence must be a boolean, got ${typeof opts.requireVerifyEvidence}`
        );
      }
      if (opts.maxDeposit !== undefined) {
        assertNonNegativeMoney("maxDeposit", opts.maxDeposit);
      }
      if (opts.auditKey !== undefined) {
        assertAuditKey(opts.auditKey);
      }
    }
    this.id = id;
    this._requireVerifyEvidence = opts?.requireVerifyEvidence === true;
    this._maxDeposit = opts?.maxDeposit;
    // assertMaxVisitsByState returns a fresh Map, so later caller
    // mutation of the options object cannot change the budgets this
    // escrow enforces. Mirrors the dataquest lifecycle's construction
    // of the same budget (tag `invalid option`).
    this._maxVisitsByState = assertMaxVisitsByState(
      opts?.maxVisitsByState,
      "invalid option"
    );
    // Defensive copy for Buffer keys: the caller must not be able to
    // mutate the key material after construction and silently change
    // what future dispatches sign with.
    this._auditKey =
      opts?.auditKey === undefined
        ? undefined
        : Buffer.isBuffer(opts.auditKey)
          ? Buffer.from(opts.auditKey)
          : opts.auditKey;
    // assertRolePolicy returns a fresh, deduped Map with fresh arrays,
    // so later caller mutation of the options object cannot change
    // the policy this escrow enforces. Tag mirrors dataquest.
    this._rolePolicy = assertRolePolicy(opts?.rolePolicy, "invalid option");
    // assertRequireActor mirrors dataquest's requireActor gate: the
    // switch is configuration, not audit data, so it is validated here
    // and never written into the snapshot (see toJSON).
    this._requireActor = assertRequireActor(opts?.requireActor, "invalid option");
    // assertRequireSettlementRef mirrors dataquest's requirePayoutRef
    // gate: the switch is configuration, not audit data, so it is
    // validated here and never written into the snapshot (see toJSON).
    this._requireSettlementRef = assertRequireSettlementRef(
      opts?.requireSettlementRef,
      "invalid option"
    );
    // assertRequireRefundRef mirrors assertRequireSettlementRef on
    // the refund side: the switch is configuration, not audit data,
    // so it is validated here and never written into the snapshot
    // (see toJSON).
    this._requireRefundRef = assertRequireRefundRef(
      opts?.requireRefundRef,
      "invalid option"
    );
    // assertIdempotencyKeys returns a fresh, deduped Set, so later
    // caller mutation of the options array cannot change the keys
    // this escrow treats as consumed. This is what lets fromHistory()
    // re-attach a consumed key set: the log itself holds none, the
    // option is the only source. Tag mirrors dataquest.
    this._seenIdempotencyKeys = assertIdempotencyKeys(
      opts?.idempotencyKeys,
      "invalid option"
    );
    // assertIdempotencyKeyFingerprints returns a fresh Map, so later
    // caller mutation of the options record cannot change the bindings
    // this escrow enforces. Validated against the seeded key set above:
    // a fingerprint for a key the escrow never consumed is rejected
    // fail-closed. This is what lets fromHistory() re-attach a binding,
    // not just a bare key. Tag mirrors dataquest.
    this._idempotencyKeyFingerprints = assertIdempotencyKeyFingerprints(
      opts?.idempotencyKeyFingerprints,
      "invalid option",
      this._seenIdempotencyKeys
    );
    // A construction-time deadline reuses setDeadline's validation
    // verbatim (canonical ISO storage, unparseable input throws), so
    // a bad deadline fails the constructor and produces no instance.
    // This is what lets fromHistory() carry a deadline: the log
    // itself holds none, the option is the only source.
    if (opts?.deadline !== undefined) {
      this.setDeadline(opts.deadline);
    }
  }

  get state(): EscrowState {
    return this._state;
  }

  /**
   * The append-only audit history. Each call returns a detached, frozen
   * snapshot: the array is `Object.freeze`d and each entry is a frozen
   * copy, so external callers can neither push/splice the array nor
   * rewrite entry fields — even by an accidental caller. dispatch()
   * remains the only way to append.
   */
  get history(): readonly EscrowHistoryEntry[] {
    return Object.freeze(this._history.map((e) => Object.freeze({ ...e })));
  }

  /**
   * The state this escrow was in at a moment — a read-only "time travel"
   * query over the append-only audit history, for audit and support
   * questions ("what state was this escrow in yesterday at 15:00?")
   * that do not need a full rebuild. Takes the `to` of the last entry
   * whose `at` is at or before `time` (inclusive: a query exactly on an
   * entry's timestamp sees that entry's effect); a time before the
   * first entry returns the initial state, "CREATED". Accepts a Date or
   * an ISO-8601 string; anything else, or an unparseable value, throws
   * `invalid stateAt time: …`. Pure read: the escrow's state and history
   * are untouched, and dispatching afterwards continues at the next
   * seq. The module-level {@link stateAtFromHistory} is the same query
   * over a raw log, with no instance at all.
   */
  stateAt(time: Date | string): EscrowState {
    return stateAtFromEntries(this._history, resolveStateAtTime(time));
  }

  get isTerminal(): boolean {
    return isTerminal(this._state);
  }

  /**
   * How many times the escrow has visited a state so far — read-only,
   * derived from the append-only history (the exact count the
   * `maxVisitsByState` budget check reads): 1 for the initial state
   * plus 1 per history entry landing in that state, exactly as
   * documented on the per-state visit budget. A state the escrow never
   * entered counts 0. Throws on an unknown state, with the same
   * `… unknown state …` bar `isTerminal(state)` applies — a misspelled
   * state is a caller bug, not a zero count. Mirrors the dataquest
   * lifecycle's `visitCount`.
   */
  visitCount(state: EscrowState): number {
    if (!ESCROW_STATES.has(state)) {
      throw new Error(`invalid visit count: unknown state ${String(state)}`);
    }
    return this._stateVisitCount(state);
  }

  /**
   * How many more times the escrow may enter a state before the
   * `maxVisitsByState` budget for it is spent — read-only, derived
   * from the same history-derived count the visit-budget check reads:
   * `Math.max(0, budget - _stateVisitCount(state))`, so it reaches 0
   * exactly when dispatch would throw
   * `state visit budget exhausted: …` naming the same numbers. A
   * state with no budget configured reads `Infinity` (unlimited is
   * not uncounted — {@link visitCount} still steps). Note the
   * initial visit already counts: a budget of 1 for a state the
   * escrow already passed through — including its starting state —
   * reads 0. Throws `invalid remaining visits: unknown state …` on
   * an unknown state, with the same fail-fast bar {@link visitCount}
   * applies — a misspelled state is a caller bug, not an infinite
   * budget. Pure read, and needs no new snapshot field: the budget
   * and the count both derive from the snapshot envelope and the
   * history, so `toJSON()` / `fromJSON()` and `fromHistory()`
   * preserve it automatically. Mirrors the dataquest lifecycle's
   * `remainingVisits`, with one deliberate difference: this escrow
   * rejects a 0 visit budget at construction (budgets must be
   * positive integers), so a 0 remaining can only be reached by
   * spending, never by configuring.
   */
  remainingVisits(state: EscrowState): number {
    if (!ESCROW_STATES.has(state)) {
      throw new Error(
        `invalid remaining visits: unknown state ${String(state)}`,
      );
    }
    const budget = this._maxVisitsByState.get(state);
    if (budget === undefined) return Infinity;
    return Math.max(0, budget - this._stateVisitCount(state));
  }

  /**
   * The history-derived visit count (see {@link visitCount}): 1 for
   * the initial state — the first history entry's `from`, or the
   * current state when the history is still empty — plus 1 per history
   * entry whose `to` is that state. Derived, never stored separately,
   * so it can never drift from the audit log: a snapshot round-trip or
   * a `fromHistory` rebuild resumes with the exact count the live
   * escrow had.
   */
  private _stateVisitCount(state: EscrowState): number {
    if (this._history.length === 0) {
      return this._state === state ? 1 : 0;
    }
    let n = this._history[0]?.from === state ? 1 : 0;
    for (const e of this._history) {
      if (e.to === state) n++;
    }
    return n;
  }

  // ------------------------------------------------------------------
  // Deadlines — advisory only.
  //
  // An escrow may carry an optional ISO-8601 deadline. The deadline is
  // informational: it NEVER moves the escrow by itself. There is no
  // timer, no auto-EXPIRE — a watchdog (or a human) reads isOverdue()
  // and dispatches EXPIRE explicitly, which keeps expiry auditable in
  // the append-only history. Mirrors the dataquest SLA-deadline pattern.
  // ------------------------------------------------------------------

  private _deadline: string | undefined;

  /**
   * Attach a deadline to the escrow. Overwrites any existing deadline.
   * Accepts a Date or a parseable string; the stored value is the
   * normalized canonical ISO-8601 string. Throws on unparseable input —
   * an escrow that fails the deadline validation of its own snapshots
   * would be dishonest to carry.
   */
  setDeadline(deadline: Date | string): void {
    const ms =
      deadline instanceof Date ? deadline.getTime() : Date.parse(deadline);
    if (Number.isNaN(ms)) {
      throw new Error(`invalid deadline: ${String(deadline)}`);
    }
    this._deadline = new Date(ms).toISOString();
  }

  /** The attached deadline as canonical ISO-8601, or undefined if none. */
  getDeadline(): string | undefined {
    return this._deadline;
  }

  /** Remove the attached deadline. No-op when none is set. */
  clearDeadline(): void {
    this._deadline = undefined;
  }

  /**
   * Move the escrow through a state transition.
   *
   * @param event  The event to dispatch. FUND from CREATED is the initial
   *               deposit; FUND from FUNDED is a top-up (self-loop) that adds
   *               to the locked total — see `depositAmountFromHistory`.
   *               PARTIAL_RELEASE from FUNDED or MILESTONE_SUBMITTED pays
   *               out one tranche and stays FUNDED (self-loop from FUNDED,
   *               back to FUNDED from MILESTONE_SUBMITTED): the amount is
   *               mandatory, must be greater than zero and no larger than
   *               the still-locked balance (FUND total minus released
   *               total, see `releasedAmountFromHistory`), and is rounded
   *               to cents like every other amount. Releasing exactly the
   *               remaining balance is legal and still records
   *               PARTIAL_RELEASE — it is not silently rewritten as a
   *               full RELEASE, which requires VERIFY_PASS first.
   * @param note   Optional human-readable note recorded in the audit history.
   *               A non-string note is rejected with a descriptive error
   *               before anything is appended (mirrors the fromJSON
   *               `note must be a string` rule), as is a note longer
   *               than {@link MAX_NOTE_LENGTH} characters (the history
   *               is append-only and serialized verbatim, so an
   *               unbounded note would permanently inflate every
   *               snapshot/export).
   * @param amount Optional deposit amount, accepted ONLY on FUND and
   *               PARTIAL_RELEASE (required on PARTIAL_RELEASE). Must be a
   *               finite non-negative number (NaN, ±Infinity, negatives, and
   *               non-numbers are rejected with a descriptive error); on
   *               PARTIAL_RELEASE it must additionally be greater than zero
   *               and no larger than the still-locked balance. The
   *               validated amount is rounded to cents (`round2`, the
   *               library's money model) and recorded on the FUND /
   *               PARTIAL_RELEASE history entry — new dispatches never
   *               produce sub-cent amounts. ARBITRATE_SPLIT takes no
   *               `amount`: its money travels in `opts.split` (see below).
   *               When the escrow was constructed with a `maxDeposit`, a FUND
   *               whose amount would push the locked total above the cap
   *               throws a `deposit cap exceeded` error and appends nothing;
   *               the locked total is net of partial releases, so a release
   *               frees room for a later top-up.
   * @param opts   Optional {@link DispatchOptions}. When `idempotencyKey`
   *               was seen before, dispatch is a no-op returning the current
   *               state; otherwise the key is recorded only after a
   *               successful dispatch. `opts.evidence` (VERIFY_PASS only)
   *               records an evidence reference on the audit entry; when the
   *               escrow was constructed with `requireVerifyEvidence: true`,
   *               VERIFY_PASS without evidence throws before any state
   *               change. `opts.settlementRef` (RELEASE and
   *               ARBITRATE_SPLIT only) records a settlement reference
   *               (chain tx hash, bank transfer ref) on the audit
   *               entry; a RELEASE without one stays legal unless the
   *               escrow was constructed with
   *               `requireSettlementRef: true` (see
   *               {@link EscrowOptions.requireSettlementRef}) — the
   *               same gate, when enabled, also requires a ref on
   *               ARBITRATE_SPLIT.
   *               `opts.refundRef` (ARBITRATE_REFUND only) records a
   *               refund reference (bank refund ref, gateway refund id)
   *               on the audit entry; an ARBITRATE_REFUND without one
   *               stays legal unless the escrow was constructed with
   *               `requireRefundRef: true` (see
   *               {@link EscrowOptions.requireRefundRef}).
   *               `opts.split` (ARBITRATE_SPLIT only, required there)
   *               carries the arbitrated division
   *               `{ creatorCents, sponsorCents }` in whole cents; the
   *               two shares must sum exactly to the still-locked
   *               balance (BigInt-compared, so an overflowing sum is
   *               rejected as a mismatch), and the split is recorded
   *               verbatim on the audit entry. It is validated for
   *               shape with the other reference-shape checks (after
   *               the idempotency dedup) and for its sum with the
   *               amount checks (after transition legality and RBAC).
   *               `opts.at` pins the audit entry's timestamp
   *               (Date or canonical ISO-8601 string; see
   *               {@link DispatchOptions.at}) — invalid or backwards
   *               values throw before any state change.
   *               `opts.actor` names the caller-asserted actor: when
   *               present it must be a non-empty string (else
   *               `invalid dispatch options: …`), is recorded on the
   *               audit entry, and is checked against the escrow's
   *               `rolePolicy` when that policy lists the event.
   *
   *               Optimistic concurrency: when `opts.expectedSeq` is
   *               set, it must equal the escrow's current history length
   *               (the last entry's `seq`; `0` for an empty history), or
   *               dispatch throws
   *               `dispatch conflict: expected seq <n> but escrow is at seq <m>`.
   *               The guard runs before every other check in this method
   *               — note/option validation, the idempotency dedupe,
   *               transition legality, RBAC, and the amount / deposit-cap
   *               checks — and a conflict changes nothing (no key
   *               consumed, no listener notified), so a caller that
   *               re-reads the escrow can retry with the fresh seq. A
   *               non-integer or negative `expectedSeq` throws
   *               `invalid dispatch options: …` instead. This is a
   *               single-process optimistic lock only — see
   *               {@link DispatchOptions.expectedSeq}.
   *
   *               RBAC / idempotency ordering (mirrors the dataquest
   *               lifecycle): (0) the `expectedSeq` guard above runs
   *               first of all; (1) the unknown-option scan runs next,
   *               inside the dispatch-option validation — right after
   *               the opts-must-be-object check and before any field
   *               is read — so a typo'd key is reported as itself
   *               (`invalid dispatch options: unknown option "<key>"`)
   *               instead of being silently dropped; the actor's own
   *               shape is validated up front with the other
   *               dispatch-option validation, before the idempotency
   *               dedup — a malformed actor is a caller bug and is
   *               reported even on a duplicate key;
   *               (2) the idempotency dedup runs next, so a duplicate
   *               delivery is a pure no-op that never reaches the RBAC
   *               check — unless the key carries a fingerprint (see
   *               {@link IdempotencyFingerprint}) and the retry's
   *               dispatch differs from the recorded one, in which
   *               case the dedup reports the conflict itself
   *               (`dispatch conflict: idempotency key "<key>" was
   *               already used for <event>, got <event>`), before
   *               the transition / RBAC / amount checks;
   *               (3) the RBAC check itself runs AFTER the
   *               transition-legality check and BEFORE the amount /
   *               deposit-cap checks and any append — a rejected
   *               dispatch changes no state, appends no history, and
   *               does NOT consume its idempotency key, so a retry
   *               with an authorized actor and the SAME key succeeds
   *               instead of being treated as a duplicate. The key is
   *               consumed only alongside a successful append;
   *               (4) the opt-in per-state visit-budget check runs
   *               after the transition, RBAC, and amount / deposit-cap
   *               checks — a dispatch whose TARGET state already used
   *               its `maxVisitsByState` budget throws
   *               `state visit budget exhausted: …`, leaves no trace,
   *               and consumes no key;
   *               (5) the opt-in `requireActor` gate runs after RBAC
   *               and the amount / deposit-cap checks, just before the
   *               append — a dispatch without an actor is rejected with
   *               `actor required: …`, leaves no trace, and consumes no
   *               key; a listed event without an actor never reaches it
   *               (RBAC reports first);
   *               (6) the opt-in `requireSettlementRef` gate runs after
   *               the requireActor gate, just before the append — a
   *               RELEASE or ARBITRATE_SPLIT without a settlementRef is
   *               rejected with `settlement reference required: …`,
   *               leaves no trace, and consumes no key; it only speaks
   *               for RELEASE and ARBITRATE_SPLIT.
   *               (7) the opt-in `requireRefundRef` gate runs after
   *               the requireSettlementRef gate, just before the
   *               append — an ARBITRATE_REFUND without a refundRef is
   *               rejected with `refund reference required: …`, leaves
   *               no trace, and consumes no key; it only speaks for
   *               ARBITRATE_REFUND.
   */
  dispatch(
    event: EscrowEvent,
    note?: string,
    amount?: number,
    opts?: DispatchOptions
  ): EscrowState {
    // Optimistic-concurrency guard — checked before EVERYTHING else in
    // dispatch (note/option validation, idempotency dedupe, transition,
    // RBAC, amount/cap): a caller that pinned the seq it read must learn
    // that the escrow moved on, loudly, instead of advancing a state it
    // never saw (or silently no-oping through the dedupe). A conflict
    // is a pure rejection: no mutation, no key consumed, no listener
    // notified. The seq of an escrow is its history length (entries
    // are numbered from 1, so the length IS the last entry's seq;
    // empty history = 0).
    if (opts?.expectedSeq !== undefined) {
      if (
        typeof opts.expectedSeq !== "number" ||
        !Number.isInteger(opts.expectedSeq) ||
        opts.expectedSeq < 0
      ) {
        throw new Error(
          `invalid dispatch options: expectedSeq must be a non-negative integer, got ${String(opts.expectedSeq)}`
        );
      }
      if (opts.expectedSeq !== this._history.length) {
        throw new Error(
          `dispatch conflict: expected seq ${opts.expectedSeq} but escrow is at seq ${this._history.length}`
        );
      }
    }
    // Input validation fails fast, before idempotency dedup or transition
    // checks: invalid caller input must never reach the audit history, and
    // a broken caller must hear about it even when the transition itself
    // would be illegal (fail-fast beats transition-first here).
    if (note !== undefined && typeof note !== "string") {
      throw new Error(
        `invalid dispatch: note must be a string, got ${typeof note}`
      );
    }
    if (note !== undefined && note.length > MAX_NOTE_LENGTH) {
      throw new Error(
        `invalid dispatch: note must be at most ${MAX_NOTE_LENGTH} characters, got ${note.length}`
      );
    }
    let idempotencyKey: string | undefined;
    let actor: string | undefined;
    if (opts !== undefined) {
      if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
        throw new Error("invalid dispatch options: opts must be an object");
      }
      // Unknown option keys fail closed (#1254, see
      // DISPATCH_OPTION_FIELDS), checked before any field is read so a
      // typo is reported as itself, not as a missing-field default: a
      // typo'd `idempotencykey` would otherwise silently drop the
      // idempotency dedupe, and a typo'd `actorr` would silently drop
      // the audit attribution. Runs after the `expectedSeq` guard
      // above (the guard stays first of all) and after the
      // must-be-object check, before the actor shape validation.
      for (const key of Object.keys(opts)) {
        if (!DISPATCH_OPTION_FIELDS.has(key)) {
          throw new Error(
            `invalid dispatch options: unknown option "${key}"`
          );
        }
      }
      // Actor shape validation up front, before the idempotency dedup
      // (mirrors dataquest): an empty actor has zero audit value — the
      // field exists to say WHO did the dispatch, and "" says nothing
      // (assertRolePolicy already rejects empty role names — the
      // producer side matches that bar). undefined stays anonymous.
      if (opts.actor !== undefined) {
        if (typeof opts.actor !== "string" || opts.actor.length === 0) {
          throw new Error(
            `invalid dispatch options: actor must be a non-empty string, got ${JSON.stringify(opts.actor)}`
          );
        }
        // Same bar as the note/evidence caps: an oversized actor is
        // rejected outright, never silently truncated (truncation
        // would change who the entry says acted). Checked here, up
        // front with the shape check — before the idempotency dedup
        // and the RBAC check — so an oversized actor reports the
        // length error first and consumes no idempotency key.
        if (opts.actor.length > MAX_ACTOR_LENGTH) {
          throw new Error(
            `invalid dispatch options: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${opts.actor.length}`
          );
        }
        actor = opts.actor;
      }
      idempotencyKey = opts.idempotencyKey;
      if (idempotencyKey !== undefined) {
        if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0) {
          throw new Error(
            `invalid dispatch options: idempotencyKey must be a non-empty string, got ${String(
              idempotencyKey
            )}`
          );
        }
        // Same bar as the actor/note/evidence caps: an oversized key is
        // rejected outright, never silently truncated (truncation would
        // change which deliveries the key dedupes). Checked here, up
        // front with the shape check — before the dedup lookup — so an
        // oversized key reports the length error first and consumes
        // nothing, and a rejected dispatch leaves the key reusable.
        if (idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
          throw new Error(
            `invalid dispatch options: idempotencyKey must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters, got ${idempotencyKey.length}`
          );
        }
        if (this._seenIdempotencyKeys.has(idempotencyKey)) {
          // Fingerprint binding (backlog #1508, the escrow mirror of
          // dataquest #1424): a consumed key is bound to the dispatch
          // it first executed. A retry replaying the same dispatch
          // still no-ops, but a retry reusing the key for a different
          // event or payload throws a `dispatch conflict` instead of
          // silently reporting success — a redelivered PARTIAL_RELEASE
          // webhook and a fresh release that accidentally reused the
          // key are different dispatches. A legacy bare key (seeded,
          // or restored without a fingerprint) keeps the old any-event
          // no-op: the binding is recorded where the dispatch happened,
          // never invented afterwards. The check runs here, before the
          // transition / RBAC / amount checks, so a conflict reports
          // itself, not them — and a failed dispatch consumes nothing,
          // so this point is only reached when the key was fully
          // consumed by an earlier successful dispatch.
          const stored =
            this._idempotencyKeyFingerprints.get(idempotencyKey);
          if (stored !== undefined) {
            const fingerprint = buildIdempotencyFingerprint(
              event,
              amount,
              opts,
            );
            if (!sameIdempotencyFingerprint(stored, fingerprint)) {
              throw new Error(
                `dispatch conflict: idempotency key ${JSON.stringify(idempotencyKey)} was already used for ${stored.event}, got ${event}`,
              );
            }
          }
          return this._state; // duplicate delivery: no-op, no history append
        }
      }
    }
    // Injectable audit timestamp (deterministic tests / replay): resolve
    // and validate it here — after the idempotency dedup above (a
    // duplicate delivery stays a pure no-op), before the transition
    // check — so a bad value fails fast with no history residue and no
    // idempotency-key consumption. The rules mirror parseEscrowSnapshot:
    // strings must already be canonical ISO-8601, and the value must not
    // move the audit clock backwards.
    let at: string | undefined;
    if (opts?.at !== undefined) {
      if (opts.at instanceof Date) {
        if (Number.isNaN(opts.at.getTime())) {
          throw new Error(
            `invalid dispatch options: at must be a canonical ISO-8601 timestamp, got ${String(opts.at)}`
          );
        }
        at = opts.at.toISOString();
      } else if (typeof opts.at === "string" && isCanonicalIso(opts.at)) {
        at = opts.at;
      } else {
        throw new Error(
          `invalid dispatch options: at must be a canonical ISO-8601 timestamp, got ${String(opts.at)}`
        );
      }
      const prevEntryForAt = this._history[this._history.length - 1];
      if (
        prevEntryForAt !== undefined &&
        Date.parse(at) < Date.parse(prevEntryForAt.at)
      ) {
        throw new Error(
          `invalid dispatch options: at ${at} is earlier than the previous entry's at ${prevEntryForAt.at}`
        );
      }
    }
    // Evidence references are only meaningful on VERIFY_PASS. A non-empty
    // string is recorded verbatim on the audit entry; the library does not
    // verify the referenced evidence (see EscrowOptions).
    const evidence = opts?.evidence;
    if (event !== "VERIFY_PASS" && evidence !== undefined) {
      throw new Error(
        `evidence is only accepted on VERIFY_PASS, not on ${event}`
      );
    }
    if (evidence !== undefined) {
      if (typeof evidence !== "string" || evidence.length === 0) {
        throw new Error(
          `invalid dispatch: evidence must be a non-empty string, got ${String(
            evidence
          )}`
        );
      }
      // Same bar as the note cap: an oversized reference is rejected
      // outright, never silently truncated (truncation would change
      // what the reference points at). Checked here, before the
      // requireVerifyEvidence gate below, so a gated escrow reports
      // the length error first — the caller supplied evidence, it
      // is just too long — instead of the misleading "evidence
      // required" error. Like the other evidence-shape checks this
      // runs after the idempotency dedup: a duplicate delivery stays
      // a pure no-op, and a failed dispatch consumes no key.
      if (evidence.length > MAX_EVIDENCE_LENGTH) {
        throw new Error(
          `invalid dispatch: evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${evidence.length}`
        );
      }
    }
    if (
      this._requireVerifyEvidence &&
      event === "VERIFY_PASS" &&
      (typeof evidence !== "string" || evidence.length === 0)
    ) {
      throw new Error(
        'verify evidence required: dispatch("VERIFY_PASS") requires a non-empty evidence reference when requireVerifyEvidence is enabled'
      );
    }
    // Settlement references are only meaningful on RELEASE and
    // ARBITRATE_SPLIT. A non-empty string is recorded verbatim on
    // the audit entry; the library does not verify the referenced
    // settlement (see DispatchOptions). On a split the ref names the
    // one batch carrying both legs.
    const settlementRef = opts?.settlementRef;
    if (
      event !== "RELEASE" &&
      event !== "ARBITRATE_SPLIT" &&
      settlementRef !== undefined
    ) {
      throw new Error(
        `settlementRef is only accepted on RELEASE and ARBITRATE_SPLIT, not on ${event}`
      );
    }
    if (settlementRef !== undefined) {
      if (typeof settlementRef !== "string" || settlementRef.length === 0) {
        throw new Error(
          `invalid dispatch: settlementRef must be a non-empty string, got ${String(
            settlementRef
          )}`
        );
      }
      // Same bar as the evidence cap: an oversized reference is
      // rejected outright, never silently truncated (truncation would
      // change which transfer the reference names). Like the other
      // reference-shape checks this runs after the idempotency dedup:
      // a duplicate delivery stays a pure no-op, and a failed dispatch
      // consumes no key.
      if (settlementRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `invalid dispatch: settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${settlementRef.length}`
        );
      }
    }
    // Refund references are only meaningful on ARBITRATE_REFUND — the
    // mirror of the settlementRef gate above. A non-empty string is
    // recorded verbatim on the audit entry; the library does not
    // verify the referenced refund (see DispatchOptions).
    const refundRef = opts?.refundRef;
    if (
      event !== "ARBITRATE_REFUND" &&
      event !== "PARTIAL_REFUND" &&
      refundRef !== undefined
    ) {
      throw new Error(
        `refundRef is only accepted on ARBITRATE_REFUND and PARTIAL_REFUND, not on ${event}`
      );
    }
    if (refundRef !== undefined) {
      if (typeof refundRef !== "string" || refundRef.length === 0) {
        throw new Error(
          `invalid dispatch: refundRef must be a non-empty string, got ${String(
            refundRef
          )}`
        );
      }
      // Same bar as the settlementRef cap: an oversized reference is
      // rejected outright, never silently truncated (truncation would
      // change which refund the reference names). Like the other
      // reference-shape checks this runs after the idempotency dedup:
      // a duplicate delivery stays a pure no-op, and a failed dispatch
      // consumes no key.
      if (refundRef.length > MAX_SETTLEMENT_REF_LENGTH) {
        throw new Error(
          `invalid dispatch: refundRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${refundRef.length}`
        );
      }
    }
    // Arbitrated split amounts are only meaningful on ARBITRATE_SPLIT
    // (backlog #1449): the creator/sponsor shares, in whole cents.
    // The shape bar runs here, with the other reference-shape checks
    // (after the idempotency dedup, so a duplicate delivery stays a
    // pure no-op); the sum-against-locked-balance check runs later,
    // with the amount checks, after the transition and RBAC checks.
    // A detached copy is recorded, so a caller that mutates its
    // object after dispatch cannot rewrite the recorded split.
    const split = opts?.split;
    if (event !== "ARBITRATE_SPLIT" && split !== undefined) {
      throw new Error(
        `split is only accepted on ARBITRATE_SPLIT, not on ${event}`
      );
    }
    let splitCents: ArbitrationSplitCents | undefined;
    if (split !== undefined) {
      splitCents = assertSplitCents(split, "invalid dispatch options");
    }
    if (
      amount !== undefined &&
      event !== "FUND" &&
      event !== "PARTIAL_RELEASE" &&
      event !== "PARTIAL_REFUND"
    ) {
      throw new Error(
        `amount is only accepted on FUND, PARTIAL_RELEASE and PARTIAL_REFUND, not on ${event}`
      );
    }
    const from = this._state;
    const to = transition(from, event); // throws on invalid transition
    // Event-level RBAC: when the policy lists this event, the actor
    // must be present and allowlisted. Checked after the transition
    // legality check (mirrors dataquest), before the amount / cap
    // checks and before anything is appended or any idempotency key
    // is consumed — a rejected dispatch leaves no trace, and a retry
    // with an authorized actor and the same key still executes.
    // Events the policy does not list are unrestricted, and an
    // escrow with no policy skips this entirely.
    const allowedRoles = this._rolePolicy.get(event);
    if (allowedRoles !== undefined) {
      const list = allowedRoles.join(", ");
      if (actor === undefined) {
        throw new Error(
          `actor not authorized for ${event}: policy requires an actor in [${list}]`
        );
      }
      if (!allowedRoles.includes(actor)) {
        throw new Error(
          `actor not authorized for ${event}: "${actor}" is not in [${list}]`
        );
      }
    }
    if (event === "FUND" && amount !== undefined) {
      assertNonNegativeMoney("amount", amount);
      // Cents normalization (backlog #542): the money model is "all
      // amounts are rounded to cents" (README FAQ / settlementReport),
      // but FUND used to record the raw caller value verbatim — a 10.005
      // FUND would land sub-cent in the audit trail and poison
      // totalFundedAmount's sum (and disagree with calculateDeposit /
      // settleRelease, which round their own outputs). Normalize here,
      // after the money validation and before the cap check, so the cap
      // comparison, the recorded entry, and the settlement math all see
      // the same cent value. Legacy snapshots with sub-cent amounts are
      // still accepted by the parsers (fromJSON/fromHistory/NDJSON);
      // only new dispatches stop producing them.
      amount = round2(amount);
    }
    // Partial release (backlog #1028): the amount is the event — a
    // release of nothing is accounting noise, so it is mandatory, not
    // optional like FUND's. It must be greater than zero (a sub-cent
    // amount rounds to 0.00 and is rejected on the same grounds) and
    // no larger than the still-locked balance (FUND total minus
    // released total, at cent precision). Checked after the transition
    // and RBAC checks like the FUND amount validation, before anything
    // is appended, so a rejected release leaves no history residue and
    // consumes no idempotency key. A release of exactly the remaining
    // balance is legal — it still records PARTIAL_RELEASE and stays
    // FUNDED; only VERIFY_PASS + RELEASE settles the escrow.
    if (event === "PARTIAL_RELEASE") {
      if (amount === undefined) {
        throw new Error(
          "amount is required on PARTIAL_RELEASE: the release amount is the event"
        );
      }
      assertNonNegativeMoney("amount", amount);
      amount = round2(amount);
      if (amount <= 0) {
        throw new Error(
          `invalid dispatch: PARTIAL_RELEASE amount must be greater than 0, got ${amount}`
        );
      }
      const locked = round2(
        totalFundedAmount(this._history) -
          totalReleasedAmount(this._history) -
          totalRefundedAmount(this._history)
      );
      if (amount > locked) {
        throw new Error(
          `partial release exceeds locked balance: release ${amount} exceeds locked ${locked}`
        );
      }
    }
    // Partial refund (backlog #1944): the refund-side mirror of the
    // partial release above — amount mandatory and greater than zero
    // (sub-cent rounds to 0.00 and is rejected), never larger than
    // the still-locked balance (FUND total minus released total minus
    // refunded total, at cent precision), checked after the transition
    // and RBAC checks and before anything is appended, so a rejected
    // refund leaves no history residue and consumes no idempotency
    // key. Refunding exactly the remaining balance is legal and stays
    // PARTIAL_REFUND in FUNDED; only arbitration / expiry settles the
    // escrow terminally.
    if (event === "PARTIAL_REFUND") {
      if (amount === undefined) {
        throw new Error(
          "amount is required on PARTIAL_REFUND: the refund amount is the event"
        );
      }
      assertNonNegativeMoney("amount", amount);
      amount = round2(amount);
      if (amount <= 0) {
        throw new Error(
          `invalid dispatch: PARTIAL_REFUND amount must be greater than 0, got ${amount}`
        );
      }
      const locked = round2(
        totalFundedAmount(this._history) -
          totalReleasedAmount(this._history) -
          totalRefundedAmount(this._history)
      );
      if (amount > locked) {
        throw new Error(
          `partial refund exceeds locked balance: refund ${amount} exceeds locked ${locked}`
        );
      }
    }
    // Arbitrated split (backlog #1449): the split amounts are the
    // event — a split without them is accounting noise, so they are
    // mandatory, not optional like FUND's amount. The two shares
    // must sum exactly to the still-locked balance (FUND total minus
    // released total, at cent precision): a split divides the whole
    // balance, so after a split nothing stays locked and the escrow
    // is terminal. The sum is compared in BigInt, so two
    // safe-integer shares whose sum overflows Number.MAX_SAFE_INTEGER
    // are rejected as a mismatch instead of silently rounding to a
    // wrong total. Checked after the transition and RBAC checks like
    // the PARTIAL_RELEASE amount validation, before anything is
    // appended, so a rejected split leaves no history residue and
    // consumes no idempotency key.
    if (event === "ARBITRATE_SPLIT") {
      if (splitCents === undefined) {
        throw new Error(
          "split is required on ARBITRATE_SPLIT: the split amounts are the event"
        );
      }
      const locked = round2(
        totalFundedAmount(this._history) -
          totalReleasedAmount(this._history) -
          totalRefundedAmount(this._history)
      );
      const lockedCents = Math.round(locked * 100);
      const splitTotal =
        BigInt(splitCents.creatorCents) + BigInt(splitCents.sponsorCents);
      if (splitTotal !== BigInt(lockedCents)) {
        throw new Error(
          `split amounts must equal the locked balance: creator ${splitCents.creatorCents} + sponsor ${splitCents.sponsorCents} = ${splitTotal} cents but ${lockedCents} cents are still locked`
        );
      }
    }
    // Deposit cap (payments risk control): the cap is checked after the
    // transition and amount validation, before anything is appended, so a
    // capped-out FUND leaves no history residue — mirroring the budget
    // exhaustion semantics of the dataquest lifecycle. FUND dispatches
    // without an amount carry no money and are never capped. The
    // comparison is against the NET locked total (funded minus released):
    // a partial release frees room again, so a top-up after a release
    // is judged on what is actually still locked, not on the gross
    // ever funded.
    if (
      this._maxDeposit !== undefined &&
      event === "FUND" &&
      amount !== undefined
    ) {
      const locked = round2(
        totalFundedAmount(this._history) -
          totalReleasedAmount(this._history) -
          totalRefundedAmount(this._history)
      );
      // Cent-precision comparison, not raw floats: this library's money
      // model is "all amounts are rounded to cents", and raw float addition
      // can be off by an ulp — e.g. locked 0.2 + new FUND 0.1 sums to
      // 0.30000000000000004 while the cap is exactly 0.3. Comparing raw
      // floats would reject a legitimate funding sitting exactly on the
      // cap. Matches the #69 settlement-report comparison semantics.
      if (round2(locked + amount) > round2(this._maxDeposit)) {
        throw new Error(
          `deposit cap exceeded: locked ${locked} + new funding ${amount} would exceed maxDeposit ${this._maxDeposit}`
        );
      }
    }
    // Per-state visit budget (opt-in, see EscrowOptions): when the
    // escrow carries a `maxVisitsByState` budget for the TARGET state
    // and the history already records that many visits to it (initial
    // visit plus one per entry landing there — see
    // `_stateVisitCount`), dispatch throws
    // `state visit budget exhausted: …`. Checked after the
    // transition-legality, RBAC, and amount / deposit-cap checks
    // (mirroring the dataquest lifecycle, where the visit check runs
    // after the transition, RBAC, and event-budget checks), and
    // before anything is appended or any idempotency key is consumed
    // — a rejected dispatch leaves no trace, and a retry with the
    // same key still executes (for a different, legal event). Unlike
    // the deposit cap, this one governs states, not events: it blocks
    // re-entry into a state the escrow has already visited too often,
    // whatever event would take it there — including the FUNDED
    // self-loops (a top-up and a partial release each count as a
    // fresh visit to FUNDED).
    const visitBudget = this._maxVisitsByState.get(to);
    if (visitBudget !== undefined) {
      const visits = this._stateVisitCount(to);
      if (visits >= visitBudget) {
        throw new Error(
          `state visit budget exhausted: ${to} already visited ${visits} of ${visitBudget} times`
        );
      }
    }
    // Up-front actor-required gate (opt-in, see EscrowOptions): when
    // requireActor is on, a dispatch without an actor is rejected.
    // Checked after the transition / RBAC / amount-cap checks and
    // before anything is appended or any idempotency key is consumed,
    // so a rejected dispatch leaves no trace and a retry with an
    // actor and the same key still executes. A listed event without
    // an actor never reaches this gate — the RBAC check above already
    // reported `actor not authorized` — so this gate only speaks for
    // events the policy does not list (and for escrows with no policy
    // at all). Requiring an actor cannot verify who the actor really
    // is; it only guarantees the audit trail names one.
    if (this._requireActor && actor === undefined) {
      throw new Error(
        "actor required: dispatch must carry a non-empty actor when requireActor is enabled"
      );
    }
    // Up-front settlement-reference gate (opt-in, see EscrowOptions):
    // when requireSettlementRef is on, a RELEASE or ARBITRATE_SPLIT
    // without a settlementRef is rejected. Checked after the
    // transition / RBAC / amount-cap checks and the requireActor
    // gate, just before the append — a rejected dispatch leaves no
    // trace and consumes no idempotency key, so a retry with a
    // reference and the same key still executes. Only presence is
    // checked here: a present reference already passed the dispatch
    // shape validation above (non-empty string, at most
    // MAX_SETTLEMENT_REF_LENGTH), so an empty or oversized reference
    // never reaches this gate. RELEASE and ARBITRATE_SPLIT are the
    // only events it constrains. Requiring a reference cannot verify
    // the external settlement happened; it only guarantees the audit
    // trail says which transfer it was.
    if (
      this._requireSettlementRef &&
      (event === "RELEASE" || event === "ARBITRATE_SPLIT") &&
      settlementRef === undefined
    ) {
      throw new Error(
        `settlement reference required: ${event} must carry a non-empty settlementRef when requireSettlementRef is enabled`
      );
    }
    // Up-front refund-reference gate (opt-in, see EscrowOptions):
    // when requireRefundRef is on, an ARBITRATE_REFUND without a
    // refundRef is rejected. Checked after the transition /
    // RBAC / amount-cap checks and the requireActor and
    // requireSettlementRef gates, just before the append — a
    // rejected dispatch leaves no trace and consumes no
    // idempotency key, so a retry with a reference and the same
    // key still executes. Only presence is checked here: a present
    // reference already passed the dispatch shape validation above
    // (non-empty string, at most MAX_SETTLEMENT_REF_LENGTH), so an
    // empty or oversized reference never reaches this gate.
    // ARBITRATE_REFUND is the only event it constrains. Requiring
    // a reference cannot verify the external refund happened; it
    // only guarantees the audit trail says which transfer it was.
    if (
      this._requireRefundRef &&
      (event === "ARBITRATE_REFUND" || event === "PARTIAL_REFUND") &&
      refundRef === undefined
    ) {
      throw new Error(
        `refund reference required: ${event} must carry a non-empty refundRef when requireRefundRef is enabled`
      );
    }
    this._state = to;
    // Hash-chain the audit trail: the new entry commits to the previous
    // entry's hash (genesis links to GENESIS_PREV_HASH), so any later
    // rewrite of a persisted entry is detectable via verifyHistoryChain.
    // The live history is always fully chained (fromJSON chains legacy
    // hashless histories on rehydration), so the previous hash is always
    // defined for a non-empty history; the fallback is defensive only.
    const prevEntry = this._history[this._history.length - 1];
    const prevHash = prevEntry?.hash ?? GENESIS_PREV_HASH;
    const chainedEntry: EscrowHistoryEntry = {
      seq: this._history.length + 1,
      event,
      from,
      to,
      at: at ?? new Date().toISOString(),
      ...(actor !== undefined ? { actor } : {}),
      // Omit `note` entirely when absent: an explicit `note: undefined`
      // key survives on the live entry (unlike the parser, which only
      // sets the field when present, and unlike the hash canonical form,
      // which omits it), and `exportSignedSnapshot`'s canonicalizer
      // rightly refuses non-JSON values — so a note-less dispatch used
      // to make every later signed-snapshot export throw. Key
      // presence is not part of the hash input (see
      // `canonicalHistoryEntry`), so omitting it changes no hash.
      ...(note !== undefined ? { note } : {}),
      ...((event === "FUND" ||
        event === "PARTIAL_RELEASE" ||
        event === "PARTIAL_REFUND") &&
      amount !== undefined
        ? { amount }
        : {}),
      ...(event === "VERIFY_PASS" && evidence !== undefined
        ? { evidence }
        : {}),
      ...(event === "RELEASE" && settlementRef !== undefined
        ? { settlementRef }
        : {}),
      ...(event === "ARBITRATE_SPLIT" && settlementRef !== undefined
        ? { settlementRef }
        : {}),
      ...((event === "ARBITRATE_REFUND" || event === "PARTIAL_REFUND") &&
      refundRef !== undefined
        ? { refundRef }
        : {}),
      ...(event === "ARBITRATE_SPLIT" && splitCents !== undefined
        ? { splitCents }
        : {}),
      prevHash,
    };
    chainedEntry.hash = hashHistoryEntry(
      canonicalHistoryEntry(chainedEntry),
      prevHash,
      this._auditKey
    );
    this._history.push(chainedEntry);
    if (idempotencyKey !== undefined) {
      this._seenIdempotencyKeys.add(idempotencyKey);
      // Bound to the dispatch that just executed (see the dedupe check
      // above): built here, after the amount / split normalization, so
      // the stored fingerprint is the one the check compared against.
      // A failed dispatch never reaches this point, so a failed call
      // consumes no key and records no binding.
      this._idempotencyKeyFingerprints.set(
        idempotencyKey,
        buildIdempotencyFingerprint(event, amount, opts),
      );
    }
    // `chainedEntry` is the entry just pushed above, so it is exactly
    // the history's last entry — pass it directly instead of re-reading
    // the array.
    this._notifyListeners(event, from, to, chainedEntry);
    return to;
  }

  // ------------------------------------------------------------------
  // Dispatch subscriptions — the notification fan-out seam.
  //
  // `dispatch` currently has no external notification point beyond the
  // audit history. subscribe() fills that seam with in-process hooks:
  // listeners run AFTER the audit entry is appended, in subscription
  // order, and can never roll it back.
  //
  // Error isolation is a deliberate, documented tradeoff: each listener's
  // throw is caught and swallowed so a bad fan-out consumer can never
  // break dispatch, corrupt the audit trail, or starve later listeners.
  // For failure visibility without wrapping every listener in try/catch,
  // subscribe(listener, { onError }) routes each caught error to onError
  // with the dispatch context; a throwing onError is swallowed as well.
  // The entry handed to listeners is a frozen, detached copy,
  // so a listener cannot rewrite the audit trail either.
  //
  // Honest limits: subscriptions are in-memory only. They are NOT part
  // of the JSON snapshot (toJSON()/fromJSON() rehydrate with zero
  // listeners), and there is no durable fan-out (queues, webhooks,
  // retries) — that stays the caller's infrastructure.
  // ------------------------------------------------------------------

  private _listeners: Array<{
    listener: EscrowEventListener;
    onError?: SubscribeOptions["onError"];
  }> = [];

  /**
   * Register a listener called with (event, from, to, entry) after every
   * successful dispatch. Returns an unsubscribe function (idempotent:
   * calling it twice is a no-op).
   *
   * Listeners are called in subscription order over a snapshot of the
   * listener list, so a listener that subscribes/unsubscribes during
   * notification affects only later dispatches. A listener that throws is
   * isolated: the error is swallowed, the remaining listeners still run,
   * and dispatch returns normally with the audit entry intact. Pass
   * `{ onError }` to observe those failures instead of losing them to
   * the documented silence.
   */
  subscribe(
    listener: EscrowEventListener,
    opts?: SubscribeOptions
  ): () => void {
    if (typeof listener !== "function") {
      throw new Error(
        `invalid subscribe: listener must be a function, got ${typeof listener}`
      );
    }
    if (
      opts !== undefined &&
      (typeof opts !== "object" || opts === null || Array.isArray(opts))
    ) {
      throw new Error(
        `invalid subscribe: options must be an object, got ${Array.isArray(opts) ? "array" : typeof opts}`
      );
    }
    const onError = opts?.onError;
    if (onError !== undefined && typeof onError !== "function") {
      throw new Error(
        `invalid subscribe: onError must be a function, got ${typeof onError}`
      );
    }
    this._listeners.push({ listener, onError });
    return () => {
      const i = this._listeners.findIndex((e) => e.listener === listener);
      if (i >= 0) this._listeners.splice(i, 1);
    };
  }

  /** How many listeners are currently subscribed (debug/observability aid). */
  get listenerCount(): number {
    return this._listeners.length;
  }

  private _notifyListeners(
    event: EscrowEvent,
    from: EscrowState,
    to: EscrowState,
    entry: EscrowHistoryEntry
  ): void {
    if (this._listeners.length === 0) return;
    const notification = Object.freeze({ ...entry });
    for (const { listener, onError } of [...this._listeners]) {
      try {
        listener(event, from, to, notification);
      } catch (err) {
        // Swallowed on purpose: isolation is the contract (see subscribe).
        if (onError !== undefined) {
          try {
            onError(err, { event, from, to });
          } catch {
            // A broken error hook is isolated the same way.
          }
        }
      }
    }
  }

  /**
   * Export a serializable snapshot (schema version + id + live state +
   * history) for persistence. The returned object is a deep copy:
   * mutating it does not affect the escrow, and JSON.stringify(escrow)
   * goes through this method.
   *
   * A deadline, when set, is exported as `deadline` (canonical ISO-8601);
   * absent when none is set.
   *
   * Consumed idempotency keys, when at least one has been consumed, are
   * exported as `idempotencyKeys` (a detached array copy in
   * first-consumption order); absent when the set is empty, so a keyless
   * escrow's snapshot keeps its exact legacy shape. The per-key
   * dispatch fingerprints, when at least one key carries one, are
   * exported as `idempotencyKeyFingerprints` (a detached record copy);
   * absent when no key carries a fingerprint, so an escrow whose keys
   * are all legacy keeps its exact legacy shape.
   *
   * The RBAC policy, when non-empty, is exported as `rolePolicy`
   * (a detached plain-record copy); absent when there is no policy,
   * so a policy-free escrow's snapshot keeps its exact legacy shape.
   *
   * The deposit cap, when set, is exported as `maxDeposit`; absent
   * when there is no cap. The verify-evidence gate, when enabled,
   * is exported as `requireVerifyEvidence: true`; absent when the
   * gate is off. The audit-attribution gate, when enabled, is
   * exported as `requireActor: true`; absent when the gate is off.
   * All three keep a guardrail-free escrow's snapshot in its exact
   * legacy shape, and all three are restored by
   * {@link Escrow.fromJSON} unless an explicit option overrides
   * them. The audit key is NEVER exported (see
   * {@link EscrowOptions.auditKey}).
   */
  toJSON(): EscrowSnapshot {
    return {
      v: SNAPSHOT_VERSION,
      id: this.id,
      state: this._state,
      history: this._history.map((e) => ({ ...e })),
      ...(this._deadline === undefined ? {} : { deadline: this._deadline }),
      ...(this._seenIdempotencyKeys.size === 0
        ? {}
        : { idempotencyKeys: [...this._seenIdempotencyKeys] }),
      ...(this._idempotencyKeyFingerprints.size === 0
        ? {}
        : {
            idempotencyKeyFingerprints: Object.fromEntries(
              [...this._idempotencyKeyFingerprints].map(([key, fp]) => [
                key,
                detachIdempotencyFingerprint(fp),
              ]),
            ),
          }),
      ...(this._rolePolicy.size === 0
        ? {}
        : {
            rolePolicy: Object.fromEntries(
              [...this._rolePolicy].map(([event, roles]) => [
                event,
                [...roles],
              ])
            ) as RolePolicy,
          }),
      ...(this._maxDeposit === undefined
        ? {}
        : { maxDeposit: this._maxDeposit }),
      ...(this._maxVisitsByState.size === 0
        ? {}
        : {
            maxVisitsByState: Object.fromEntries(
              this._maxVisitsByState
            ) as Partial<Record<EscrowState, number>>,
          }),
      ...(this._requireVerifyEvidence
        ? { requireVerifyEvidence: true }
        : {}),
      ...(this._requireActor ? { requireActor: true } : {}),
      ...(this._requireSettlementRef ? { requireSettlementRef: true } : {}),
      ...(this._requireRefundRef ? { requireRefundRef: true } : {}),
    };
  }

  /**
   * Export the current snapshot wrapped in an HMAC-signed envelope
   * (see {@link EscrowSignedSnapshotEnvelope}):
   * `{ v: 1, snapshot, mac }` where `mac` is HMAC-SHA256 over the
   * canonical JSON of the snapshot under `secret`. Persist the
   * envelope (plain JSON) before a restart and restore it with
   * {@link Escrow.restoreSignedSnapshot} — a process that restarts
   * keeps its deadline, policy, deposit cap, per-state visit budget,
   * verify-evidence gate, actor gate, settlement-reference gate,
   * refund-reference gate, and consumed idempotency keys,
   * and anyone who rewrites the persisted file
   * without the secret is caught at restore instead of silently
   * pushing a deadline back, loosening a policy, clearing consumed
   * keys, lifting a cap, or widening a visit budget.
   *
   * The secret is never written into the envelope, and the envelope
   * is integrity protection only, not encryption: the snapshot
   * contents are plain JSON, so the secret must be kept where the
   * snapshot writer keeps its other signing-side secrets. An empty
   * secret is a caller-configuration error. The unsigned `toJSON()`
   * path is unchanged: this envelope is opt-in, and a caller that
   * never signs keeps the old trusted-configuration semantics.
   * The envelope secret need not equal the escrow's `auditKey`;
   * on restore, `opts.auditKey` is still handed to `fromJSON` so a
   * keyed history chain re-verifies under its own key.
   *
   * `opts` optionally bounds the envelope's life
   * (see {@link EscrowExportSignedSnapshotOptions}): `expiresAt` (an
   * absolute canonical ISO-8601 UTC timestamp) or `maxAgeMs`
   * (relative to `opts.now`, default `Date.now()`). The timestamp
   * is written into the envelope and covered by the MAC, so it
   * cannot be extended without the secret; an envelope exported
   * with neither option never expires, exactly as before.
   */
  exportSignedSnapshot(
    secret: string | Buffer,
    opts?: EscrowExportSignedSnapshotOptions,
  ): EscrowSignedSnapshotEnvelope {
    const secretBytes = signedSnapshotSecretBytes(secret);
    const snapshot = this.toJSON();
    const expiresAt = resolveSignedSnapshotExpiresAt(opts);
    const mac = computeSignedSnapshotMac(snapshot, secretBytes, expiresAt);
    return expiresAt === undefined
      ? { v: 1, snapshot, mac }
      : { v: 1, snapshot, expiresAt, mac };
  }

  /**
   * Rebuild an Escrow from an untrusted snapshot. The input is strictly
   * validated (see parseEscrowSnapshot); malformed snapshots throw with a
   * descriptive `invalid snapshot: ...` error instead of producing a
   * corrupt escrow. A tampered or non-canonical `deadline` is rejected the
   * same way, as is a broken hash chain on a chained snapshot.
   *
   * Legacy (hashless) snapshots are still accepted; their histories are
   * deterministically chained on rehydration (the hash is a pure function
   * of the entry content, so no audit information changes) — the live
   * escrow's history is always fully chained from here on.
   *
   * The snapshot's consumed idempotency keys (`idempotencyKeys`, when
   * present) are restored onto the rebuilt escrow, so replaying an
   * already-consumed key after a restart stays a no-op; a legacy
   * snapshot without the field restores with an empty key set. An
   * explicit `opts.idempotencyKeys` is UNIONED with the snapshot's
   * keys, never an override (see {@link EscrowOptions.idempotencyKeys}):
   * dropping snapshot keys would let a consumed key re-execute. The
   * snapshot's per-key fingerprints (`idempotencyKeyFingerprints`,
   * when present) are restored the same way, so a mismatched replay
   * after a restart still throws the conflict instead of silently
   * no-op-ing; an explicit `opts.idempotencyKeyFingerprints` is
   * UNIONED with the snapshot's record (the caller's entry wins when
   * both name the same key), and a legacy snapshot without the field
   * restores all keys as bare.
   *
   * The snapshot's RBAC policy (`rolePolicy`, when present) is likewise
   * restored and keeps being enforced after a restart; a legacy
   * snapshot without the field restores unrestricted.
   *
   * The snapshot's deposit cap (`maxDeposit`, when present),
   * per-state visit budget (`maxVisitsByState`, when present),
   * verify-evidence gate (`requireVerifyEvidence`, when present),
   * audit-attribution gate (`requireActor`, when present),
   * settlement-reference gate (`requireSettlementRef`, when
   * present), and refund-reference gate (`requireRefundRef`, when
   * present) are likewise restored and keep being enforced after a
   * restart; a legacy snapshot without the fields restores uncapped, unbudgeted,
   * with the gates off. The used visit count is not stored — it is
   * derived from the restored history, so the budget resumes with the
   * exact count the live escrow had. The audit key is the exception:
   * it is never stored in a snapshot, so a keyed chain still needs
   * the key re-supplied here (see below).
   *
   * @param opts - Optional per-instance dispatch configuration, passed
   *   straight through to the constructor (same validation rules).
   *   `maxDeposit`, `maxVisitsByState`, `requireVerifyEvidence`, and
   *   `requireActor` ARE snapshot state now (see above), so they
   *   follow override semantics instead of re-enable semantics,
   *   mirroring `rolePolicy`/`deadline`: when `opts.maxDeposit` /
   *   `opts.maxVisitsByState` / `opts.requireVerifyEvidence` /
   *   `opts.requireActor` is provided
   *   it replaces the snapshot's value entirely — it is NOT merged
   *   with it. When omitted (`undefined`), the snapshot's value is
   *   restored as-is. A legacy snapshot carrying none of the fields
   *   restores uncapped, unbudgeted, with the gates off, exactly like a
   *   default-constructed escrow.
   *
   *   `opts.rolePolicy` is the exception to that pattern: the policy
   *   IS snapshot state (see above), so it follows override semantics
   *   instead of re-enable semantics. When `opts.rolePolicy` is
   *   provided (including as an empty object), it replaces the
   *   snapshot's policy entirely — it is NOT merged with it. When it
   *   is omitted (`undefined`), the snapshot's policy is restored
   *   as-is. This mirrors how a caller would deliberately tighten,
   *   loosen, or clear a policy on restore.
   *
   *   `opts.deadline` follows the same override semantics: the
   *   deadline IS snapshot state too, so an explicit
   *   `opts.deadline` replaces the snapshot's deadline entirely
   *   (the constructor installs it before the restore runs); when
   *   omitted, the snapshot's deadline is restored as-is.
   *
   *   `opts.auditKey` additionally feeds the snapshot's hash-chain
   *   re-verification: a snapshot chained in keyed mode (see
   *   {@link EscrowOptions.auditKey}) only restores when the same key
   *   is supplied here — without it, or with the wrong key, the chain
   *   check fails and the snapshot is rejected as broken (fail-closed;
   *   the same applies in reverse to an unkeyed snapshot restored with
   *   a key). A legacy hashless snapshot restored with a key is chained
   *   in keyed mode on rehydration, so its live history verifies with
   *   that key from then on.
   */
  static fromJSON(snapshot: unknown, opts?: EscrowOptions): Escrow {
    const parsed = parseEscrowSnapshot(snapshot, opts?.auditKey);
    // maxDeposit / requireVerifyEvidence / requireActor /
    // requireSettlementRef / requireRefundRef are snapshot
    // state with override semantics (see JSDoc): an explicit
    // (non-undefined) opt wins, otherwise the snapshot's value is
    // installed through the constructor — the fields are readonly,
    // so merging into the constructor opts is the only way to
    // restore them. An explicit `undefined` counts as omitted,
    // mirroring the deadline/rolePolicy handling below. Invalid opts
    // (null, an array, a non-object) pass through untouched so the
    // constructor rejects them with its own message instead of being
    // masked by the merge (`{...null}` would silently become `{}`).
    const snapshotGuardrails: EscrowOptions = {
      ...(parsed.maxDeposit !== undefined
        ? { maxDeposit: parsed.maxDeposit }
        : {}),
      ...(parsed.maxVisitsByState !== undefined
        ? { maxVisitsByState: parsed.maxVisitsByState }
        : {}),
      ...(parsed.requireVerifyEvidence !== undefined
        ? { requireVerifyEvidence: parsed.requireVerifyEvidence }
        : {}),
      ...(parsed.requireActor !== undefined
        ? { requireActor: parsed.requireActor }
        : {}),
      ...(parsed.requireSettlementRef !== undefined
        ? { requireSettlementRef: parsed.requireSettlementRef }
        : {}),
      ...(parsed.requireRefundRef !== undefined
        ? { requireRefundRef: parsed.requireRefundRef }
        : {}),
    };
    const effectiveOpts: EscrowOptions | undefined =
      opts === undefined
        ? Object.keys(snapshotGuardrails).length === 0
          ? undefined
          : snapshotGuardrails
        : typeof opts === "object" && opts !== null && !Array.isArray(opts)
          ? {
              ...snapshotGuardrails,
              ...Object.fromEntries(
                Object.entries(opts).filter(
                  ([, value]) => value !== undefined
                )
              ),
            }
          : opts;
    // When the caller re-binds fingerprints on restore, the constructor
    // validates them against the key set it is given — so hand it the
    // union of the snapshot's keys and the caller's keys (the same union
    // fromJSON installs below), not just the caller's: a fingerprint
    // naming a snapshot key the caller did not re-list is still backed
    // by a consumed key. Seeding the union is idempotent with the union
    // below, and the merged object is fresh (spread above), so the
    // caller's opts is never mutated.
    if (
      effectiveOpts !== undefined &&
      typeof effectiveOpts === "object" &&
      !Array.isArray(effectiveOpts) &&
      opts?.idempotencyKeyFingerprints !== undefined
    ) {
      effectiveOpts.idempotencyKeys = [
        ...(parsed.idempotencyKeys ?? []),
        ...(opts?.idempotencyKeys ?? []),
      ];
    }
    const escrow = new Escrow(parsed.id, effectiveOpts);
    escrow._state = parsed.state;
    escrow._history = chainHistoryEntries(parsed.history, opts?.auditKey);
    // The deadline is snapshot state like rolePolicy (see below), so
    // an explicit opts.deadline overrides the snapshot's deadline
    // entirely — the constructor already installed it, and blindly
    // overwriting it here would silently drop the caller's choice.
    // When omitted, the snapshot's deadline is restored as-is.
    if (opts?.deadline === undefined) {
      escrow._deadline = parsed.deadline;
    }
    // Unlike the constructor options above, the consumed idempotency-key
    // set IS snapshot state: restore it so a post-restart replay of an
    // already-consumed key stays a no-op (see EscrowSnapshot). An
    // explicit opts.idempotencyKeys is UNIONED with the snapshot's
    // keys, never an override: the constructor already seeded the
    // caller's keys (see above), and dropping the snapshot's keys
    // would let a consumed key re-execute.
    escrow._seenIdempotencyKeys = new Set([
      ...(parsed.idempotencyKeys ?? []),
      ...escrow._seenIdempotencyKeys,
    ]);
    // The fingerprint record is snapshot state like the key set:
    // restore it so a post-restart replay with a different payload
    // still reports the conflict instead of silently no-op-ing. An
    // explicit opts.idempotencyKeyFingerprints is UNIONED with the
    // snapshot's record, never an override: the constructor already
    // installed the caller's record (see above), and dropping the
    // snapshot's bindings would let a mismatched replay vanish into
    // a no-op. When both name the same key, the caller's entry wins —
    // the explicit restore-time choice overrides the stored binding.
    escrow._idempotencyKeyFingerprints = new Map([
      ...Object.entries(parsed.idempotencyKeyFingerprints ?? {}),
      ...escrow._idempotencyKeyFingerprints,
    ]);
    // The RBAC policy is snapshot state too (see EscrowSnapshot): when
    // the caller did not pass an explicit policy, restore the
    // snapshot's. When they did, the constructor already installed it
    // and it overrides the snapshot's policy entirely (no merging).
    if (opts?.rolePolicy === undefined) {
      escrow._rolePolicy = assertRolePolicy(
        parsed.rolePolicy,
        "invalid snapshot"
      );
    }
    return escrow;
  }

  /**
   * Rebuild an Escrow from a signed envelope produced by
   * {@link Escrow.exportSignedSnapshot} (typically after a
   * `JSON.parse` of the persisted form). `opts` is passed straight
   * through to {@link Escrow.fromJSON} — including `opts.auditKey`,
   * which feeds the snapshot's hash-chain re-verification, so a
   * keyed chain restores only under its own key (and a keyed chain
   * restored without the key, or with the wrong key, is rejected as
   * broken, exactly as on the unsigned path).
   *
   * Restore is fail-closed in the same order as the unsigned path,
   * with authenticity checked first: an envelope with an unknown
   * field (including a smuggled `secret`), a version other than
   * `1`, a malformed `mac`, or a MAC that does not match the
   * snapshot under `secret` throws a descriptive configuration
   * `Error` and no escrow is produced — a tampered `state`,
   * `deadline`, `rolePolicy`, `idempotencyKeys`,
   * `idempotencyKeyFingerprints`, `maxDeposit`,
   * `maxVisitsByState`, `requireVerifyEvidence`, `requireActor`,
   * `requireSettlementRef`, or `requireRefundRef`,
   * a tampered history entry, or a wrong
   * secret all fail here, before any snapshot parsing, so a
   * tampered envelope can never partially install. A MAC-valid
   * envelope whose snapshot is itself malformed then fails through
   * the same strict snapshot validation as {@link Escrow.fromJSON},
   * again with no escrow produced. The MAC comparison is
   * constant-time over equal-length hex digests; a wrong-length
   * `mac` is rejected as malformed before comparison.
   *
   * When the envelope carries `expiresAt`, restore additionally
   * checks it after the MAC — so a tampered timestamp fails as a
   * MAC mismatch first, never as an expiry — and before any
   * snapshot parsing: the envelope is expired only when
   * `now > Date.parse(expiresAt)`, so restoring at exactly
   * `expiresAt` still succeeds, and an expired envelope throws a
   * descriptive `Error` with no escrow produced. `opts.now`
   * (milliseconds since the epoch, default `Date.now()`) injects
   * the clock for deterministic tests. An envelope without
   * `expiresAt` never expires.
   *
   * The unsigned `fromJSON()` and this signed restore do not accept
   * each other's input: an unsigned snapshot has no `mac` (and
   * fields where the envelope expects `snapshot`), and a signed
   * envelope has fields the unsigned path rejects — so a caller
   * cannot silently downgrade a signed restore to the
   * trusted-configuration path.
   */
  static restoreSignedSnapshot(
    envelope: unknown,
    secret: string | Buffer,
    opts?: EscrowRestoreSignedSnapshotOptions,
  ): Escrow {
    const secretBytes = signedSnapshotSecretBytes(secret);
    const fail = (detail: string): never => {
      throw new Error(
        `Escrow: invalid signed snapshot envelope: ${detail}`,
      );
    };
    if (
      typeof envelope !== "object" ||
      envelope === null ||
      Array.isArray(envelope)
    )
      fail("expected an object of the form { v: 1, snapshot, mac }");
    const record = envelope as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (
        key !== "v" &&
        key !== "snapshot" &&
        key !== "mac" &&
        key !== "expiresAt"
      )
        fail(`unknown field "${key}"`);
    }
    if (record.v !== 1)
      fail(
        `unsupported envelope version ${JSON.stringify(record.v) ?? String(record.v)} (expected 1)`,
      );
    const expiresAtRaw = record.expiresAt;
    let expiresAt: string | undefined;
    if (expiresAtRaw !== undefined) {
      if (typeof expiresAtRaw === "string" && isCanonicalIso(expiresAtRaw)) {
        expiresAt = expiresAtRaw;
      } else {
        fail("expiresAt must be a canonical ISO-8601 UTC timestamp string");
      }
    }
    const mac = record.mac;
    if (typeof mac !== "string" || !/^[0-9a-f]{64}$/.test(mac))
      throw new Error(
        "Escrow: invalid signed snapshot envelope: mac must be a 64-character lowercase hex HMAC-SHA256 digest",
      );
    const snapshot = record.snapshot;
    if (
      typeof snapshot !== "object" ||
      snapshot === null ||
      Array.isArray(snapshot)
    )
      fail('"snapshot" must be an object');
    const expectedMac = computeSignedSnapshotMac(
      snapshot as EscrowSnapshot,
      secretBytes,
      expiresAt,
    );
    if (!constantTimeHexEqual(expectedMac, mac))
      throw new Error(
        "Escrow: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong",
      );
    // MAC verified — now the expiry check, then the same strict
    // structural validation as fromJSON().
    if (expiresAt !== undefined) {
      const now = opts?.now ?? Date.now();
      if (typeof now !== "number" || !Number.isFinite(now))
        throw new Error(
          "Escrow: invalid signed snapshot envelope: restore option now must be a finite number of milliseconds since the epoch",
        );
      if (now > Date.parse(expiresAt))
        throw new Error(
          `Escrow: signed snapshot envelope expired at ${expiresAt}`,
        );
    }
    // `now` is a restore-only clock and is not handed to fromJSON.
    const { now: _restoreNow, ...fromJsonOpts } = opts ?? {};
    return Escrow.fromJSON(snapshot, fromJsonOpts);
  }

  /** Alias of {@link Escrow.restoreSignedSnapshot} (snapshot naming). */
  static fromSignedSnapshot(
    envelope: unknown,
    secret: string | Buffer,
    opts?: EscrowRestoreSignedSnapshotOptions,
  ): Escrow {
    return Escrow.restoreSignedSnapshot(envelope, secret, opts);
  }

  /**
   * Rebuild an Escrow from a pure audit history log — event sourcing:
   * the history is the only source of truth and the live state is
   * derived from its last entry (an empty history rebuilds a fresh
   * `CREATED` escrow), never read from a state field the caller
   * supplies. This is the restore path for history-only transports
   * (see `src/ndjson.ts`): a holder of a bare NDJSON log can rebuild
   * a working, dispatchable escrow without wrapping the entries in
   * a snapshot envelope by hand.
   *
   * The escrow id is not recoverable from the log (history entries
   * carry no id), so it is passed explicitly rather than invented;
   * an empty or non-string id throws
   * `invalid history: id must be a non-empty string`, and an id
   * longer than {@link MAX_ESCROW_ID_LENGTH} characters throws
   * `invalid history: id must be at most 256 characters, got N` —
   * the same ceiling the constructor and the snapshot parser enforce,
   * so a bare log can never rebuild an escrow its own snapshot
   * validation would reject.
   *
   * Validation is exactly {@link parseEscrowHistory}'s — the same
   * code path `fromJSON` enforces inside its envelope: seq from 1
   * with no gaps, the from/to chain continuous from `CREATED`, every
   * edge a legal transition, canonical non-decreasing timestamps,
   * `amount` only on FUND and PARTIAL_RELEASE, `evidence` only on
   * VERIFY_PASS, `settlementRef` only on RELEASE, unknown
   * entry fields rejected, and a fully chained history's hash chain
   * re-verified. Malformed histories throw the parser's descriptive
   * error instead of yielding a corrupt escrow. A fully hashless
   * (legacy) history is chained deterministically on rehydration —
   * exactly as in `fromJSON` — so the live history is always fully
   * chained and a continued dispatch appends with no seq gap and a
   * correct `prevHash` link.
   *
   * @param opts - Optional per-instance dispatch configuration,
   *   passed straight through to the constructor, with the same
   *   re-attach semantics as {@link Escrow.fromJSON}'s options:
   *   `requireVerifyEvidence`/`maxDeposit`/`maxVisitsByState`/
   *   `requireActor` are never stored anywhere in the log (unlike a
   *   snapshot, which carries all four), so a rebuilt escrow silently
   *   loses those guardrails unless the caller re-enables them here —
   *   use `fromJSON` when they must survive a restart.
   *   `opts.idempotencyKeys` re-attaches the consumed dispatch
   *   idempotency keys the same way; omit it and the rebuilt escrow
   *   starts with an empty key set, so a retried key would
   *   re-execute (the keys are not part of the audit log, so they
   *   cannot be restored on their own).
   *   `opts.idempotencyKeyFingerprints` re-attaches the binding for
   *   a re-attached key the same way; omit it and the key restores as
   *   a legacy bare key (any-event no-op), even when the live escrow
   *   had recorded a fingerprint for it — the binding, like the key,
   *   is not part of the audit log.
   *   `opts.auditKey` additionally feeds the history's hash-chain
   *   re-verification: a log chained in keyed mode only rebuilds
   *   when the same key is supplied here — without it, or with the
   *   wrong key, the chain check fails and the history is rejected
   *   as broken (fail-closed; the same applies in reverse to an
   *   unkeyed log rebuilt with a key). A legacy hashless log rebuilt
   *   with a key is chained in keyed mode on rehydration.
   *
   *   `rolePolicy` differs from `fromJSON` in one honest respect:
   *   a snapshot CARRIES its policy, so there `opts.rolePolicy`
   *   overrides stored state; a bare history carries no policy at
   *   all, so here the option is the only source — when provided it
   *   is installed by the constructor, when omitted the rebuilt
   *   escrow is unrestricted. (`maxDeposit`, `maxVisitsByState`,
   *   `requireVerifyEvidence`, and `requireActor` differ the same
   *   way: a snapshot carries them, a bare history does not.)
   *
   *   What a bare history cannot restore by itself: the log carries
   *   no deadline, so a rebuild without `opts.deadline` starts with
   *   no deadline — pass `opts.deadline` to attach one at rebuild
   *   (installed by the constructor, with the same validation as
   *   `setDeadline`). The consumed idempotency-key set is the same
   *   shape with one fix: the log carries no keys, so a rebuild
   *   without `opts.idempotencyKeys` still starts with an EMPTY key
   *   set (a dispatch key consumed before the log was taken would
   *   re-execute) — pass the keys here to re-attach them (installed
   *   by the constructor, with the same validation as dispatch's
   *   single key). Subscriptions still start at zero and live only
   *   in memory — use `fromJSON` when those must survive a restart.
   */
  static fromHistory(
    id: string,
    history: unknown,
    opts?: EscrowOptions
  ): Escrow {
    if (typeof id !== "string" || id.length === 0) {
      throw new Error("invalid history: id must be a non-empty string");
    }
    if (id.length > MAX_ESCROW_ID_LENGTH) {
      throw new Error(
        `invalid history: id must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${id.length}`
      );
    }
    // Constructing first validates opts (auditKey/rolePolicy/maxDeposit)
    // before any history is consumed, mirroring dataquest's fromHistory.
    const escrow = new Escrow(id, opts);
    const entries = parseEscrowHistory(history, opts?.auditKey);
    const lastEntry = entries[entries.length - 1];
    escrow._state = lastEntry === undefined ? "CREATED" : lastEntry.to;
    // See fromJSON(): a legacy hashless log is chained deterministically
    // on rehydration, so the live history is always fully chained.
    escrow._history = chainHistoryEntries(entries, opts?.auditKey);
    return escrow;
  }
}

/**
 * Shared batch guard for the batch selectors (`expiredEscrows`,
 * `escrowsByState`, `escrowsByActor`, `escrowsByEvent`,
 * `escrowsBySettlementRef`, `escrowsByFilters`,
 * `escrowsApproachingDeadline`, `staleEscrows`).
 *
 * The selectors only ever validated their filter parameters, never the
 * batch itself, so a `null` batch surfaced as a bare `TypeError`
 * (`reading 'filter'`) and — worse — `escrowsByFilters([null], {})`
 * silently returned `[null]` when no filter axis was set, handing the
 * caller a `null` to use as an escrow. The guard runs first, before
 * any filter-parameter validation, so a malformed batch is never
 * masked by (or mistaken for) a bad filter value.
 *
 * Entries are checked with `instanceof Escrow`, not a shape scan:
 * the selectors read `state`, `history`, `isTerminal`, and
 * `getDeadline()`, which only a real `Escrow` guarantees, and no
 * caller in this repo (tests included) passes a plain-object
 * stand-in to a selector — unlike dataquest's `reconcilePayouts`
 * (#1337), where stand-ins forced a shape guard. A plain object
 * with the right fields is therefore rejected here, deliberately:
 * it is not an escrow, and silently treating it as one would let a
 * hand-built object bypass the state machine's invariants.
 */
function assertEscrowBatch(
  fnName: string,
  escrows: readonly Escrow[],
): void {
  if (!Array.isArray(escrows)) {
    throw new Error(
      `invalid ${fnName}: escrows must be an array, got ${escrows === null ? "null" : typeof escrows}`,
    );
  }
  for (let i = 0; i < escrows.length; i++) {
    if (!(escrows[i] instanceof Escrow)) {
      throw new Error(
        `invalid ${fnName}: escrows[${i}] must be an Escrow, got ${escrows[i] === null ? "null" : typeof escrows[i]}`,
      );
    }
  }
}

/**
 * Is the escrow currently past its deadline?
 *
 * Returns false when no deadline is set, and false for terminal states —
 * a RELEASED/REFUNDED/EXPIRED escrow is no longer "overdue" even if its
 * deadline passed. Advisory only: it never transitions the escrow; a
 * watchdog dispatches EXPIRE explicitly.
 *
 * Fail-fast shape guards, before anything is read: a non-`Escrow`
 * argument throws `invalid isOverdue: escrow must be an Escrow, got …`
 * (an `instanceof Escrow` check, the same rule the batch selectors use,
 * #1340 — a plain object with `getDeadline()` is not an escrow), and
 * an invalid `now` (not a `Date`, or an invalid `Date`) throws
 * `invalid now: expected a valid Date`, the same wording the other
 * watchdog helpers (`expireOverdueEscrows`, `nextEscrowDeadline`,
 * `staleEscrows`) use. The escrow guard runs first, so a malformed
 * escrow is never masked by a bad clock. Without the `now` guard an
 * invalid `now` silently returned false (`NaN >= deadline` is always
 * false), telling a watchdog an overdue escrow was not overdue.
 */
export function isOverdue(escrow: Escrow, now: Date = new Date()): boolean {
  if (!(escrow instanceof Escrow)) {
    throw new Error(
      `invalid isOverdue: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`
    );
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error("invalid now: expected a valid Date");
  }
  const deadline = escrow.getDeadline();
  if (deadline === undefined) return false;
  if (escrow.isTerminal) return false;
  return now.getTime() >= Date.parse(deadline);
}

/**
 * Watchdog helper: from a batch of escrows, return the ones a watchdog
 * should expire right now — non-terminal AND past their deadline.
 *
 * This is just `isOverdue()` over a list. To actually expire the batch,
 * prefer the executor, which dispatches `EXPIRE` per escrow and reports
 * per-escrow outcomes:
 *
 *   const results = expireOverdueEscrows(allEscrows);
 *
 * NOTE — do not hand-write a dispatch loop over this filter yourself:
 * it is a real trap. This filter only checks the deadline and the terminal
 * flag, but `EXPIRE` is not a legal event from every non-terminal state —
 * `DISPUTED` escrows have no `EXPIRE` edge (expiry must not let a party
 * walk out of arbitration unilaterally), so the loop throws
 * `invalid transition: EXPIRE from DISPUTED` on the first such
 * escrow and aborts the whole batch. {@link expireOverdueEscrows} classifies
 * those escrows as `unexpirable: true` instead of failing them, and keeps
 * going; the unexpirable subset on its own is listed by
 * {@link stuckEscrows}.
 *
 * Pure: reads the escrows, never mutates or dispatches. The `now` default
 * is the real clock, so unit tests pin it to a fixed date. The batch is
 * validated before anything is read: a non-array batch or a non-`Escrow`
 * entry throws a named `invalid expiredEscrows: ...` error instead of a
 * bare `TypeError`.
 */
export function expiredEscrows(
  escrows: readonly Escrow[],
  now: Date = new Date()
): Escrow[] {
  assertEscrowBatch("expiredEscrows", escrows);
  return escrows.filter((escrow) => isOverdue(escrow, now));
}

/**
 * Watchdog helper: from a batch of escrows, return the ones that are
 * overdue but can never expire — non-terminal AND past their deadline
 * AND with no `EXPIRE` edge from their current state.
 *
 * Today that is exactly the `DISPUTED` escrows: expiry must not let a
 * party walk out of an open arbitration unilaterally (backlog #1422),
 * so `DISPUTED` deliberately keeps no `EXPIRE` edge. The set is read
 * off the transition table (`allowedEvents`), not hard-coded to
 * `DISPUTED`, so it stays correct if the table ever gains or loses
 * an edge.
 *
 * This is the companion to {@link expiredEscrows}: the two selectors
 * partition the overdue batch — every overdue escrow is either in
 * `stuckEscrows` (unexpirable, needs an arbitrator) or expirable by
 * {@link expireOverdueEscrows}, never both, never neither. An
 * operator that only watches `expiredEscrows` re-reads the same
 * `DISPUTED` escrows every round; screening `stuckEscrows` tells
 * them which ones to route to arbitration instead of re-trying
 * expiry.
 *
 * Pure: reads the escrows, never mutates or dispatches, returns the
 * same escrow objects in input order. The `now` default is the real
 * clock, so unit tests pin it to a fixed date. The batch is
 * validated before anything is read: a non-array batch or a
 * non-`Escrow` entry throws a named `invalid stuckEscrows: ...`
 * error instead of a bare `TypeError`.
 */
export function stuckEscrows(
  escrows: readonly Escrow[],
  now: Date = new Date()
): Escrow[] {
  assertEscrowBatch("stuckEscrows", escrows);
  return escrows.filter(
    (escrow) =>
      isOverdue(escrow, now) && !allowedEvents(escrow.state).includes("EXPIRE")
  );
}

/**
 * Per-escrow outcome of {@link expireOverdueEscrows}.
 */
export interface ExpireOverdueResult {
  /** The escrow this outcome belongs to. */
  escrow: Escrow;
  /** True when the EXPIRE dispatch succeeded and the escrow is now EXPIRED. */
  expired: boolean;
  /**
   * Set when the EXPIRE dispatch threw; the message of the caught error.
   * Unexpirable escrows carry no error — their outcome is classified
   * via `unexpirable`, not failed.
   */
  error?: string;
  /**
   * True when the escrow is overdue but its current state has no
   * `EXPIRE` edge — today that means `DISPUTED` (arbitration must
   * not be walked out of unilaterally, backlog #1422) — so the
   * executor classified it instead of failing it: no dispatch was
   * attempted, no `error` is reported, and the escrow is untouched
   * (state and history unchanged, no notification). Present only
   * when true; a live run and a dry run report it the same way, so
   * a rehearsal and the real run agree about which escrows are
   * stuck. See {@link stuckEscrows} for the batch selector that
   * lists exactly these escrows.
   */
  unexpirable?: boolean;
  /**
   * The EXPIRE audit entry that the successful dispatch appended — a
   * frozen, detached copy of the escrow's last history entry (the
   * history getter returns frozen copies, so this is already the
   * immutable audit record), so an expiry operations report can cite
   * it (escrow id, from/to state, timestamp) without re-reading
   * `escrow.history`. Present only when `expired` is true; failed
   * dispatches leave this absent.
   */
  entry?: EscrowHistoryEntry;
  /**
   * Dry-run only (`expireOverdueEscrows(..., { dryRun: true })`):
   * whether the live run would expire this escrow — true exactly when
   * the escrow is in the screened set, an `EXPIRE` edge is legal from
   * its current state, the pinned `now` is not earlier than its last
   * history entry, and the `system` actor passes its `rolePolicy`
   * (when the policy lists `EXPIRE`). Present only on dry-run
   * results; the live run reports the actual outcome via `expired`
   * instead, and leaves this absent.
   */
  wouldExpire?: boolean;
}

/**
 * Options for {@link expireOverdueEscrows}.
 */
export interface ExpireOverdueEscrowsOptions {
  /**
   * Dry run: predict instead of expiring. When true, the executor
   * dispatches nothing — no state change, no history append, no
   * subscription notification — and returns the same per-escrow
   * results the live run would have attempted, each carrying
   * `wouldExpire` (and, when false, the same-wording `error` the
   * live run would have reported). `expired` is false throughout a
   * dry run and `entry` is never present. Illegal values fail fast
   * (`opts` must be an object, `dryRun` must be a boolean).
   */
  dryRun?: boolean;
  /**
   * Audit-timestamp pin: the `at` stamped on every `EXPIRE` entry
   * this run appends. A `Date` is normalized with `toISOString()`;
   * a string must already be canonical ISO-8601 — anything else
   * throws `invalid at: …` fail-fast, before any escrow is screened
   * or dispatched. Omitted, the pin stays the screening `now` (the
   * #552 semantic), so a fixed screening instant still yields
   * identical audit entries across the batch and across replays.
   * The pin inherits dispatch's no-backward-clock rule: an `at`
   * earlier than an escrow's last history entry lands as a
   * per-escrow error and the batch continues. A dry run only
   * validates the pin — it dispatches nothing.
   */
  at?: Date | string;
}

/**
 * Dry-run prediction for one screened escrow: replay, in the same
 * order, the checks the live `dispatch("EXPIRE", undefined, undefined,
 * { actor: "system", at: atIso })` would run — without dispatching
 * anything, so the escrow is untouched and no listener is notified:
 *
 * (1) the pinned `at` must not move the audit clock backwards (same
 * check dispatch runs first, same wording); (2) edge legality, read
 * off the transition table via `allowedEvents` — a state with no
 * `EXPIRE` edge is classified `unexpirable` (no error), the same
 * classification the live run reports; (3) RBAC, read off the
 * escrow's snapshot policy — the live run dispatches as the `system`
 * actor, so a policy that lists `EXPIRE` must include it. The
 * `requireActor` gate needs no prediction: the live run always passes
 * an actor (`system`), and `EXPIRE` carries no amount, so the
 * money/cap checks never apply to it. The per-state visit budget
 * needs none either: the live run dispatches into EXPIRED, and a
 * screened (non-terminal) escrow has never visited EXPIRED, so its
 * history-derived visit count there is 0 — below every positive
 * budget — and the live run can never fail on it.
 */
function predictExpireOverdueEscrow(
  escrow: Escrow,
  atIso: string
): ExpireOverdueResult {
  // (1) Backward clock: dispatch pins `atIso` as the EXPIRE entry's
  // `at` and rejects it when it predates the last history entry.
  const at = atIso;
  const history = escrow.history;
  const last = history[history.length - 1];
  if (last !== undefined && Date.parse(at) < Date.parse(last.at)) {
    return {
      escrow,
      expired: false,
      wouldExpire: false,
      error: `invalid dispatch options: at ${at} is earlier than the previous entry's at ${last.at}`,
    };
  }
  // (2) Edge legality from the transition table, no dispatch. A
  // state with no EXPIRE edge is classified `unexpirable`, not
  // failed — the live run reports the same classification (no error),
  // so a rehearsal and the real run agree about which escrows are
  // stuck. The check runs after the clock check above, so a backdated
  // `at` still surfaces its own error first, exactly as the live run
  // does (dispatch checks the clock before edge legality).
  if (!allowedEvents(escrow.state).includes("EXPIRE")) {
    return {
      escrow,
      expired: false,
      wouldExpire: false,
      unexpirable: true,
    };
  }
  // (3) RBAC: the live run dispatches as `system`; toJSON writes the
  // policy only when non-empty, so an absent policy means unrestricted.
  const allowedRoles = escrow.toJSON().rolePolicy?.["EXPIRE"];
  if (allowedRoles !== undefined && !allowedRoles.includes("system")) {
    return {
      escrow,
      expired: false,
      wouldExpire: false,
      error: `actor not authorized for EXPIRE: "system" is not in [${allowedRoles.join(", ")}]`,
    };
  }
  return { escrow, expired: false, wouldExpire: true };
}

/**
 * Watchdog executor: attempt an explicit `dispatch("EXPIRE")` for every
 * escrow that {@link isOverdue} reports as overdue, and report the
 * per-escrow outcome.
 *
 * This exists because a hand-written loop over `expiredEscrows()` has a
 * real trap: `expiredEscrows()` only checks the deadline and the terminal
 * flag, but `EXPIRE` is not a legal event from every non-terminal state.
 * `DISPUTED` escrows have no `EXPIRE` edge in the
 * transition table — expiry must not let a party walk out of an open
 * arbitration — so a naive loop dispatching `EXPIRE` aborts the whole
 * batch on the first such escrow. This executor instead classifies
 * them as `{ expired: false, unexpirable: true }` (no error, no
 * dispatch attempted, escrow untouched) and keeps going, so one
 * unexpirable escrow never blocks the rest of the batch. The two
 * outcomes are distinct on purpose: `error` means the expiry was
 * attempted and failed (a backdated `now`, or a `rolePolicy` that
 * does not admit `system`); `unexpirable` means the escrow can never
 * expire from its current state and belongs in arbitration, not in a
 * retry queue. The batch selector for exactly those escrows is
 * {@link stuckEscrows}.
 *
 * Successful outcomes also carry `entry` — a frozen, detached copy of
 * the EXPIRE audit entry just appended — so a caller can write an
 * expiry operations report (which escrow, from which state, when)
 * without re-reading the escrow's history; failures omit it.
 *
 * Same semantics as the manual pattern: nothing auto-migrates. Expiry
 * only happens through an explicit, auditable dispatch that lands in the
 * append-only history. Only overdue (non-terminal, past deadline) escrows
 * are attempted; the result has one entry per attempted escrow, in batch
 * order. The `now` default is the real clock, so unit tests pin it.
 *
 * The executor re-uses the SAME `now` as the audit timestamp of every
 * `EXPIRE` it dispatches (`dispatch("EXPIRE", undefined, undefined,
 * { actor: "system", at: now })`), so a fixed screening instant yields identical audit
 * entries across escrows and across replays — the wall clock never
 * leaks into the history. The dispatch is attributed to the `system`
 * actor, exactly like dataquest's `expireOverdueTasks`: the executor
 * acts on the escrow's behalf, so an escrow constructed with the
 * opt-in `requireActor` gate still expires instead of landing as
 * `{ expired: false, error: "actor required: …" }`. Pinning inherits dispatch's no-backward-clock
 * rule: `now` must not be earlier than an escrow's last history entry,
 * or that escrow lands as `{ expired: false, error: "invalid dispatch
 * options: at … is earlier than the previous entry's at …" }` and the
 * batch continues. This is deliberate: the pinned `now` is the
 * screening instant, and an audit entry can never be older than the
 * events it follows.
 *
 * `opts.at` pins a different audit timestamp instead — pass a `Date`
 * or a canonical ISO-8601 string to stamp the `EXPIRE` entries with
 * a known instant other than the screening `now` (deterministic
 * replay, backfilling history), validated fail-fast (`invalid at: …`)
 * before any escrow is touched; omitted, the pin stays `now`. The
 * same pin is what a dry run predicts against, so a backdated `at`
 * reports the same per-escrow error in both modes.
 *
 * Dry run (`opts.dryRun: true`): the safe rehearsal port for an
 * operator about to expire a batch — the executor screens the same
 * set, in the same order, but dispatches nothing: no state change, no
 * history append, no subscription notification. Each result carries
 * `wouldExpire` (true exactly when the live run would have expired
 * that escrow) and, when false, either the same-wording `error` the
 * live run would have reported (backdated `now`, or a `rolePolicy`
 * that does not admit `system`) or `unexpirable: true` when the
 * escrow's state has no `EXPIRE` edge — the live run classifies
 * those the same way, with no error; `expired` is false
 * throughout and `entry` is never present. The prediction reads edge
 * legality off the transition table and the clock/RBAC checks off the
 * escrow's own history and snapshot policy — it never dispatches, so
 * a dry run leaves no residue and the same batch can immediately be
 * expired for real. Illegal `opts` throw fail-fast, before any
 * screening; an invalid `now` (not a Date, or an invalid Date) throws
 * `invalid now: expected a valid Date` the same way, instead of
 * screening nothing and failing later on a bare RangeError.
 */
export function expireOverdueEscrows(
  escrows: readonly Escrow[],
  now: Date = new Date(),
  opts?: ExpireOverdueEscrowsOptions
): ExpireOverdueResult[] {
  if (opts !== undefined) {
    if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
      throw new Error(
        "invalid expireOverdueEscrows options: opts must be an object"
      );
    }
    if (opts.dryRun !== undefined && typeof opts.dryRun !== "boolean") {
      throw new Error(
        `invalid expireOverdueEscrows options: dryRun must be a boolean, got ${JSON.stringify(opts.dryRun)}`
      );
    }
  }
  // Fail fast on an invalid `now` before screening or dispatching
  // anything: without this, an invalid `now` screens nothing (NaN
  // compares false against every deadline) and `now.toISOString()`
  // below throws a bare RangeError. Same wording as the other
  // watchdog helpers (`nextEscrowDeadline`, `staleEscrows`).
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error("invalid now: expected a valid Date");
  }
  // Fail fast on a bad `at` before screening or dispatching anything:
  // a malformed pin must never half-stamp a batch.
  const atOpt = resolveWatchdogAt(opts?.at);
  const screened = expiredEscrows(escrows, now);
  // Omitted, the pin stays the screening `now` (the #552 semantic).
  // `now` was validated fail-fast at entry, so this toISOString()
  // cannot throw a bare RangeError for an invalid `now`.
  const atIso = atOpt ?? now.toISOString();
  if (opts?.dryRun === true) {
    return screened.map((escrow) => predictExpireOverdueEscrow(escrow, atIso));
  }
  return screened.map((escrow) => {
    try {
      // Pin the resolved `at` (the screening `now` when unpinned) as
      // the EXPIRE audit entry's `at`: every entry in the batch
      // carries the same timestamp as the screening decision, so
      // fixed-`now` tests and replays produce identical histories.
      // The dispatch is attributed to the `system` actor —
      // the executor acts on the escrow's behalf, so a `requireActor`
      // escrow still expires instead of failing the attribution gate.
      // dispatch's own no-backward-clock check still applies
      // (a backdated pin lands as a per-escrow error, batch continues).
      escrow.dispatch("EXPIRE", undefined, undefined, {
        actor: "system",
        at: atIso,
      });
      // The history getter returns frozen detached copies, so the last
      // entry is already the immutable audit record of this dispatch.
      // The dispatch just appended, so the history is non-empty; the
      // `entry` key is only present when that last entry is defined.
      const history = escrow.history;
      const lastEntry = history[history.length - 1];
      return {
        escrow,
        expired: true,
        ...(lastEntry !== undefined ? { entry: lastEntry } : {}),
      };
    } catch (err) {
      // A missing EXPIRE edge is a classification, not a failure:
      // the escrow is overdue but unexpirable (DISPUTED — arbitration
      // must not be walked out of unilaterally), so report
      // `unexpirable: true` with no error instead of re-reporting the
      // transition error every round. Any other dispatch failure
      // (backdated `at`, a rolePolicy that does not admit `system`)
      // still reports its error. The edge check runs here, after the
      // dispatch attempt, so a backdated `at` still surfaces its own
      // error first — exactly the order the dry-run predictor uses.
      if (!allowedEvents(escrow.state).includes("EXPIRE")) {
        return { escrow, expired: false, unexpirable: true };
      }
      return {
        escrow,
        expired: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

/**
 * The next deadline a scheduler should wake up for.
 */
export interface NextEscrowDeadline {
  /** The escrow carrying the earliest upcoming deadline. */
  escrow: Escrow;
  /** That escrow's deadline, as canonical ISO-8601 (as stored by the escrow). */
  deadline: string;
}

/**
 * Scheduler helper: from a batch of escrows, return the one whose
 * deadline comes first — and when — so a caller can arm a single timer
 * for it instead of polling the whole batch.
 *
 * Only non-terminal escrows with a deadline strictly in the future
 * qualify: terminal escrows are settled (their deadline no longer
 * schedules anything), overdue escrows belong to {@link expiredEscrows}
 * (they should already have been acted on, not scheduled), escrows
 * with no deadline have nothing to schedule, and an escrow whose
 * deadline is exactly `now` is due, not upcoming. Ties keep input
 * order — the first escrow carrying the earliest deadline wins — so
 * the result is deterministic for a fixed batch and `now`.
 *
 * Pure: reads the escrows, never mutates or dispatches, and never
 * transitions anything itself. Scheduling is the caller's job: when
 * the timer fires, re-screen with {@link expiredEscrows} and expire
 * via {@link expireOverdueEscrows}, so a deadline that moved (or an
 * escrow that settled) between arming and firing cannot expire
 * something that should no longer expire. An invalid `now` throws
 * fail-fast, matching `staleEscrows()`. Returns undefined when no
 * escrow qualifies. The `now` default is the real clock, so unit
 * tests pin it to a fixed date. The batch is validated before
 * anything is read — including before the `now` check: a non-array
 * batch or a non-`Escrow` entry throws a named
 * `invalid nextEscrowDeadline: ...` error instead of a bare
 * `TypeError`.
 */
export function nextEscrowDeadline(
  escrows: readonly Escrow[],
  now: Date = new Date()
): NextEscrowDeadline | undefined {
  assertEscrowBatch("nextEscrowDeadline", escrows);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("invalid now: expected a valid Date");
  }
  let best: NextEscrowDeadline | undefined;
  for (const escrow of escrows) {
    if (escrow.isTerminal) continue;
    const deadline = escrow.getDeadline();
    if (deadline === undefined) continue;
    // getDeadline() only ever returns canonical ISO (setDeadline
    // normalizes on the way in, snapshot parsing rejects the rest),
    // so this parse cannot fail on library-produced escrows; the
    // finiteness guard is belt-and-braces against a hand-built one.
    const deadlineMs = Date.parse(deadline);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) continue;
    if (best !== undefined && deadlineMs >= Date.parse(best.deadline)) {
      continue;
    }
    best = { escrow, deadline };
  }
  return best;
}

/**
 * Batch filter: from a batch of escrows, return the ones currently in
 * the given state, in input order.
 *
 * This is the generic counterpart to the watchdog screens:
 * `expiredEscrows()` answers "past an absolute deadline" and
 * `staleEscrows()` answers "stuck in this state too long", but a
 * caller that simply wants to list every FUNDED escrow had to
 * hand-write the same filter — and a hand-written filter has no
 * shared answer for an unknown state string, so a typo silently
 * returned an empty list. This helper gives that listing one shared,
 * pure entry point, mirroring the dataquest lifecycle's
 * `tasksByState`:
 *
 *   const funded = escrowsByState(allEscrows, "FUNDED");
 *
 * Pure: reads the escrows' current states, never mutates, dispatches,
 * or copies the escrows — the returned array holds the same escrow
 * objects, in input order, so callers can act on them directly. An
 * unknown state (anything outside the EscrowState set) fails fast
 * instead of silently returning an empty list, so a typo ("funded",
 * "FUNDEDD") cannot masquerade as "no escrows in this state".
 * Terminal states filter exactly like any other state — unlike the
 * watchdog screens, this helper has no terminal exclusion to apply.
 * The batch is validated before the state: a non-array batch or a
 * non-`Escrow` entry throws a named `invalid escrowsByState: ...`
 * error instead of a bare `TypeError`.
 */
export function escrowsByState(
  escrows: readonly Escrow[],
  state: EscrowState,
): Escrow[] {
  assertEscrowBatch("escrowsByState", escrows);
  if (!ESCROW_STATES.has(state)) {
    throw new Error(`invalid escrowsByState: unknown state "${String(state)}"`);
  }
  return escrows.filter((escrow) => escrow.state === state);
}

/**
 * Batch filter: from a batch of escrows, return the ones whose audit
 * history contains at least one entry signed by the given actor, in
 * input order.
 *
 * This is the actor counterpart to {@link escrowsByState}: a caller
 * that wants to list every escrow a given operator ever touched had
 * to hand-write the same history scan — and a hand-written scan has
 * no shared answer for an empty actor string (which dispatch itself
 * rejects: `undefined` is the anonymous form, an empty string is not
 * an actor at all). This helper gives that listing one shared, pure
 * entry point, mirroring the dataquest lifecycle's `tasksByActor`:
 *
 *   const touched = escrowsByActor(allEscrows, "operator");
 *
 * Pure: reads the escrows' histories, never mutates, dispatches, or
 * copies the escrows — the returned array holds the same escrow
 * objects, in input order, so callers can act on them directly. An
 * escrow matches as soon as any one history entry carries the actor,
 * and matches only once no matter how many of its entries do.
 * Entries without an actor never match, so anonymous work is never
 * attributed to anyone. An empty or non-string actor fails fast
 * instead of silently returning an empty list, so a typo or a
 * missing variable cannot masquerade as "this actor touched
 * nothing". The batch is validated before the actor: a non-array
 * batch or a non-`Escrow` entry throws a named
 * `invalid escrowsByActor: ...` error instead of a bare `TypeError`.
 */
export function escrowsByActor(
  escrows: readonly Escrow[],
  actor: string,
): Escrow[] {
  assertEscrowBatch("escrowsByActor", escrows);
  if (typeof actor !== "string" || actor.length === 0) {
    throw new Error(
      `invalid escrowsByActor: actor must be a non-empty string, got ${JSON.stringify(actor)}`,
    );
  }
  return escrows.filter((escrow) =>
    escrow.history.some((entry) => entry.actor === actor),
  );
}

/**
 * Batch filter: from a batch of escrows, return the ones whose audit
 * history contains at least one entry for the given event, in input
 * order.
 *
 * This is the event counterpart to {@link escrowsByState} and
 * {@link escrowsByActor}: a watchdog that wants to find every escrow
 * that was ever disputed — or ever failed verification — had to
 * hand-write the same history scan, and a hand-written scan has no
 * shared answer for an unknown event string, so a typo silently
 * returned an empty list. This helper gives that listing one shared,
 * pure entry point:
 *
 *   const disputed = escrowsByEvent(allEscrows, "DISPUTE");
 *
 * Pure: reads the escrows' histories, never mutates, dispatches, or
 * copies the escrows — the returned array holds the same escrow
 * objects, in input order, so callers can act on them directly. An
 * escrow matches as soon as any one history entry carries the event,
 * and matches only once no matter how many of its entries do, so a
 * top-up (a second FUND on one escrow) never double-counts it.
 * Terminal escrows match exactly like any other escrow — a RELEASED
 * escrow still answers \"was it ever disputed\", because the question
 * is about its history, not its current state. An unknown event
 * (anything outside the EscrowEvent set, including a state name
 * such as "DISPUTED") fails fast instead of silently returning an
 * empty list, so a typo ("DISPUT") cannot masquerade as \"no escrow
 * ever saw this event\". The batch is validated before the event: a
 * non-array batch or a non-`Escrow` entry throws a named
 * `invalid escrowsByEvent: ...` error instead of a bare `TypeError`.
 */
export function escrowsByEvent(
  escrows: readonly Escrow[],
  event: EscrowEvent,
): Escrow[] {
  assertEscrowBatch("escrowsByEvent", escrows);
  if (!ESCROW_EVENTS.has(event)) {
    throw new Error(
      `invalid escrowsByEvent: unknown event "${String(event)}"`,
    );
  }
  return escrows.filter((escrow) =>
    escrow.history.some((entry) => entry.event === event),
  );
}

/**
 * Batch filter: from a batch of escrows, return the ones whose
 * settlement names the given external settlement reference, in
 * input order.
 *
 * This is the settlement-reference counterpart to
 * {@link escrowsByActor}: a caller that wants to list every escrow
 * settled under one transfer id (one payout batch, one bank
 * transfer) had to hand-write the same history scan — and a
 * hand-written scan has no shared answer for an empty reference
 * string (which dispatch itself rejects: `undefined` is the
 * advisory form, an empty string is not a reference at all). This
 * helper gives that listing one shared, pure entry point, mirroring
 * the dataquest lifecycle's `tasksByPayoutRef`:
 *
 *   const settled = escrowsBySettlementRef(allEscrows, "0xabc123");
 *
 * Only a `RELEASE` entry counts. That is the same evidence rule
 * the settlement report uses: a reference can only ever be written
 * on a RELEASE (dispatch rejects it on any other event), so a
 * RELEASED escrow whose release entry carries the reference matches
 * exactly once, and an escrow released without a reference never
 * matches, no matter what its earlier entries say. One ref may
 * settle several escrows (one payout batch, one bank transfer), so
 * a shared ref matches every escrow that carries it.
 *
 * Pure: reads the escrows' histories, never mutates, dispatches, or
 * copies the escrows — the returned array holds the same escrow
 * objects, in input order, so callers can act on them directly.
 * Matching is exact and case-sensitive, like the stored reference
 * itself. An empty or non-string reference fails fast instead of
 * silently returning an empty list, so a typo or a missing variable
 * cannot masquerade as "no escrow settled under this transfer".
 * No length cap is imposed here: this only reads a ref, never
 * persists one (see {@link MAX_SETTLEMENT_REF_LENGTH}). The batch is
 * validated before the ref: a non-array batch or a non-`Escrow`
 * entry throws a named `invalid escrowsBySettlementRef: ...` error
 * instead of a bare `TypeError`.
 */
export function escrowsBySettlementRef(
  escrows: readonly Escrow[],
  settlementRef: string,
): Escrow[] {
  assertEscrowBatch("escrowsBySettlementRef", escrows);
  if (typeof settlementRef !== "string" || settlementRef.length === 0) {
    throw new Error(
      `invalid escrowsBySettlementRef: settlementRef must be a non-empty string, got ${JSON.stringify(settlementRef)}`,
    );
  }
  return escrows.filter((escrow) =>
    escrow.history.some(
      (entry) =>
        entry.event === "RELEASE" && entry.settlementRef === settlementRef,
    ),
  );
}

/**
 * Combined batch filter: from a batch of escrows, return the ones
 * matching every condition given, in input order.
 */
export interface EscrowsByFiltersOptions {
  /** Current state the escrow must be in (same rule as {@link escrowsByState}). */
  state?: EscrowState;
  /** Actor whose name must appear on at least one history entry (same rule as {@link escrowsByActor}). */
  actor?: string;
  /** Event that must appear at least once in the history (same rule as {@link escrowsByEvent}). */
  event?: EscrowEvent;
  /** Settlement reference the `RELEASE` entry must carry (same rule as {@link escrowsBySettlementRef}). */
  settlementRef?: string;
  /**
   * Overdue axis (same rule as {@link isOverdue}): `true` keeps only
   * escrows past their deadline, `false` keeps only escrows that are
   * not overdue (no deadline, terminal, or deadline still ahead).
   * Omitted means no overdue filtering. Judged against the `now`
   * argument of {@link escrowsByFilters}, boundary inclusive
   * (`now >= deadline` counts as overdue).
   */
  overdue?: boolean;
}

/**
 * Batch filter: from a batch of escrows, return the ones matching every
 * condition given, in input order.
 *
 * This is the combined counterpart to the single-axis selectors
 * {@link escrowsByState}, {@link escrowsByActor},
 * {@link escrowsByEvent}, and {@link escrowsBySettlementRef}: a patrol that wants "escrows alice touched
 * that are currently DISPUTED after a dispute" had to chain the
 * single-axis filters and intersect the results — and each chained
 * filter re-scanned every escrow's history. This helper does the same
 * intersection in one pass:
 *
 *   const disputedByAlice = escrowsByFilters(allEscrows, {
 *     state: "DISPUTED",
 *     actor: "alice",
 *     event: "DISPUTE",
 *   });
 *
 * (Note the state in that example is DISPUTED, not FUNDED: a DISPUTE
 * always moves an escrow out of FUNDED, so "FUNDED and ever disputed"
 * is empty by construction — the transition table has no edge back.)
 *
 * Pure: reads the escrows' current states and histories, never
 * mutates, dispatches, or copies the escrows — the returned array
 * holds the same escrow objects, in input order, so callers can act
 * on them directly. An empty condition object selects every escrow,
 * so the same call shape serves both "everything" and "exactly
 * this slice". Each condition uses its single-axis selector's
 * validation and matching rule, so `state` rejects unknown states,
 * `event` rejects unknown events, and an empty or non-string
 * `actor` fails fast instead of silently returning an empty list —
 * a typo in any axis cannot masquerade as "no escrow matches this
 * combination". The `settlementRef` axis matches only a `RELEASE`
 * entry carrying that exact ref (same rule as
 * {@link escrowsBySettlementRef}), so an escrow released without a
 * ref never matches it. The `overdue` axis uses {@link isOverdue}'s rule
 * (past deadline, non-terminal, boundary `now >= deadline`
 * inclusive); `false` selects the complement (no deadline,
 * terminal, or deadline still ahead). The `now` argument pins the
 * screening instant for that axis and defaults to the real clock,
 * so unit tests pin it to a fixed date; an invalid `now` throws
 * fail-fast when the `overdue` axis is present. The same fail-closed
 * rule covers the filter keys themselves: only `state`, `actor`,
 * `event`, `settlementRef`, and `overdue` are accepted, so a misspelled axis name
 * such as `states` throws
 * `invalid escrowsByFilters: unknown filter "states"` instead of
 * being silently ignored and returning the unfiltered batch — and a
 * non-object `filters` argument throws instead of surfacing a
 * `TypeError` from the first property read. Mirrors the dataquest
 * lifecycle's `tasksByFilters`, whose `payoutRef` axis is this
 * escrow's `settlementRef` counterpart. The batch is validated
 * before the filters: a non-array batch or a non-`Escrow` entry
 * throws a named `invalid escrowsByFilters: ...` error instead of a
 * bare `TypeError`, so a `null` entry can no longer slip through an
 * empty filter object and come back as if it were an escrow.
 */
export function escrowsByFilters(
  escrows: readonly Escrow[],
  filters: EscrowsByFiltersOptions,
  now: Date = new Date(),
): Escrow[] {
  assertEscrowBatch("escrowsByFilters", escrows);
  if (
    typeof filters !== "object" ||
    filters === null ||
    Array.isArray(filters)
  ) {
    throw new Error(
      `invalid escrowsByFilters: filters must be an object, got ${filters === null ? "null" : Array.isArray(filters) ? "array" : typeof filters}`,
    );
  }
  for (const key of Object.keys(filters)) {
    if (
      key !== "state" &&
      key !== "actor" &&
      key !== "event" &&
      key !== "settlementRef" &&
      key !== "overdue"
    ) {
      throw new Error(
        `invalid escrowsByFilters: unknown filter "${key}"`,
      );
    }
  }
  if (filters.state !== undefined && !ESCROW_STATES.has(filters.state)) {
    throw new Error(
      `invalid escrowsByFilters: unknown state "${String(filters.state)}"`,
    );
  }
  if (
    filters.actor !== undefined &&
    (typeof filters.actor !== "string" || filters.actor.length === 0)
  ) {
    throw new Error(
      `invalid escrowsByFilters: actor must be a non-empty string, got ${JSON.stringify(filters.actor)}`,
    );
  }
  if (filters.event !== undefined && !ESCROW_EVENTS.has(filters.event)) {
    throw new Error(
      `invalid escrowsByFilters: unknown event "${String(filters.event)}"`,
    );
  }
  if (
    filters.settlementRef !== undefined &&
    (typeof filters.settlementRef !== "string" ||
      filters.settlementRef.length === 0)
  ) {
    throw new Error(
      `invalid escrowsByFilters: settlementRef must be a non-empty string, got ${JSON.stringify(filters.settlementRef)}`,
    );
  }
  if (filters.overdue !== undefined && typeof filters.overdue !== "boolean") {
    throw new Error(
      `invalid escrowsByFilters: overdue must be a boolean, got ${JSON.stringify(filters.overdue)}`,
    );
  }
  if (filters.overdue !== undefined && !Number.isFinite(now.getTime())) {
    throw new Error("invalid now: expected a valid Date");
  }
  return escrows.filter((escrow) => {
    if (filters.state !== undefined && escrow.state !== filters.state) {
      return false;
    }
    if (
      filters.actor !== undefined &&
      !escrow.history.some((entry) => entry.actor === filters.actor)
    ) {
      return false;
    }
    if (
      filters.event !== undefined &&
      !escrow.history.some((entry) => entry.event === filters.event)
    ) {
      return false;
    }
    if (
      filters.settlementRef !== undefined &&
      !escrow.history.some(
        (entry) =>
          entry.event === "RELEASE" &&
          entry.settlementRef === filters.settlementRef,
      )
    ) {
      return false;
    }
    if (
      filters.overdue !== undefined &&
      isOverdue(escrow, now) !== filters.overdue
    ) {
      return false;
    }
    return true;
  });
}

/**
 * Watchdog helper: from a batch of escrows, return the ones whose
 * deadline is coming up — non-terminal AND with a deadline inside the
 * half-open window `(now, now + withinMs]`.
 *
 * This is the "warn before it is too late" counterpart to
 * {@link expiredEscrows}: an overdue escrow (deadline at or before
 * `now`) belongs to `expiredEscrows`, not here — the window's lower
 * bound is exclusive, so an escrow that just crossed its deadline is
 * never reported twice, once by each helper. An escrow whose deadline
 * lands exactly on `now + withinMs` is included (the upper bound is
 * inclusive: a deadline "within 24 hours" includes one exactly 24
 * hours out). Terminal escrows are never selected, even when their
 * deadline falls inside the window, and escrows with no deadline are
 * never selected.
 *
 * Pure: reads the escrows, never mutates or dispatches. Screening is
 * the caller's job after this: nudge the parties (or re-check the
 * deadline) for the returned escrows, and when a deadline actually
 * passes, re-screen with {@link expiredEscrows} and expire via
 * {@link expireOverdueEscrows} — this helper never transitions
 * anything itself. `withinMs` must be a non-negative finite number
 * of milliseconds; an invalid value (or an invalid `now`) fails fast
 * instead of silently returning an empty list. The `now` default is
 * the real clock, so unit tests pin it to a fixed date.
 *
 *   const atRisk = escrowsApproachingDeadline(allEscrows, 24 * 3600_000, now);
 *   // nudge the parties, before the deadline passes
 *
 * The batch is validated before `withinMs`: a non-array batch or a
 * non-`Escrow` entry throws a named
 * `invalid escrowsApproachingDeadline: ...` error instead of a bare
 * `TypeError`.
 */
export function escrowsApproachingDeadline(
  escrows: readonly Escrow[],
  withinMs: number,
  now: Date = new Date()
): Escrow[] {
  assertEscrowBatch("escrowsApproachingDeadline", escrows);
  if (
    typeof withinMs !== "number" ||
    !Number.isFinite(withinMs) ||
    withinMs < 0
  ) {
    throw new Error(
      "invalid escrowsApproachingDeadline: withinMs must be a non-negative finite number of milliseconds"
    );
  }
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("invalid now: expected a valid Date");
  }
  return escrows.filter((escrow) => {
    if (escrow.isTerminal) return false;
    const deadline = escrow.getDeadline();
    if (deadline === undefined) return false;
    // getDeadline() only ever returns canonical ISO (setDeadline
    // normalizes on the way in, snapshot parsing rejects the rest),
    // so this parse cannot fail on library-produced escrows; the
    // finiteness guard is belt-and-braces against a hand-built one.
    const deadlineMs = Date.parse(deadline);
    if (!Number.isFinite(deadlineMs)) return false;
    return deadlineMs > nowMs && deadlineMs <= nowMs + withinMs;
  });
}

/**
 * Fail-fast validation for `staleEscrows()` configuration.
 *
 * Every key must be a known `EscrowState`, every value a non-negative
 * finite number of milliseconds (0 is legal: "stale the instant it
 * entered"). Mirrors the dataquest lifecycle's `assertMaxAgeByState`.
 */
function assertMaxAgeByState(
  value: unknown
): asserts value is Partial<Record<EscrowState, number>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(
      "invalid maxAgeByState: expected an object mapping EscrowState to a non-negative millisecond budget"
    );
  }
  for (const [state, maxAge] of Object.entries(
    value as Record<string, unknown>
  )) {
    if (!ESCROW_STATES.has(state as EscrowState)) {
      throw new Error(`invalid maxAgeByState: unknown state "${state}"`);
    }
    if (typeof maxAge !== "number" || !Number.isFinite(maxAge) || maxAge < 0) {
      throw new Error(
        `invalid maxAgeByState: budget for "${state}" must be a non-negative finite number of milliseconds`
      );
    }
  }
}

/**
 * Watchdog helper: from a batch of escrows, return the ones that have
 * been sitting in their CURRENT non-terminal state longer than the
 * per-state budget — "stale" escrows a watchdog might want to nudge,
 * page, or route to arbitration.
 *
 * The dwell clock starts at the `at` timestamp of the escrow's most
 * recent history entry (the moment it entered its current state). An
 * escrow is stale when `now - enteredAt > maxAgeByState[state]`
 * (strictly past the budget; exactly at the budget is not stale).
 * Terminal states are never selected — a settled escrow cannot be
 * "stale"; states absent from the map are ignored (no budget = no
 * staleness). An escrow with no history yet has no measurable dwell
 * time and is never selected.
 *
 * This is the `expiredEscrows()` companion, with a different axis:
 * `expiredEscrows()` answers "past an absolute deadline" (the escrow's
 * `deadline`, whenever it entered its current state), while
 * `staleEscrows()` answers "stuck in this state too long" (e.g. a
 * FUNDED escrow whose milestone nobody has submitted for 30 days —
 * its deadline may be months away, so no deadline helper picks it up).
 *
 * Pure: reads the escrows, never mutates or dispatches. To actually
 * ACT on the selection, prefer {@link actOnStaleEscrows} over a
 * hand-written loop: a stale escrow has no single default disposition
 * — notify the parties, escalate to arbitration, or expire it are all
 * legitimate, state-dependent choices — so the executor takes the
 * action from the caller and isolates per-escrow failures:
 *
 *   actOnStaleEscrows(allEscrows, (e) => notifyParties(e.id), { FUNDED: 30 * DAY });
 *
 * The `now` default is the real clock, so unit tests pin it to a fixed
 * date. Configuration is validated fail-fast before any escrow is
 * read: an unknown state name or a negative/NaN budget throws. The
 * batch itself is validated before the configuration: a non-array
 * batch or a non-`Escrow` entry throws a named
 * `invalid staleEscrows: ...` error instead of a bare `TypeError`.
 */
export function staleEscrows(
  escrows: readonly Escrow[],
  maxAgeByState: Partial<Record<EscrowState, number>>,
  now: Date = new Date()
): Escrow[] {
  assertEscrowBatch("staleEscrows", escrows);
  assertMaxAgeByState(maxAgeByState);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("invalid now: expected a valid Date");
  }
  return escrows.filter((escrow) => {
    if (escrow.isTerminal) return false;
    const maxAgeMs = maxAgeByState[escrow.state];
    if (maxAgeMs === undefined) return false;
    const history = escrow.history;
    if (history.length === 0) return false;
    const lastEntry = history[history.length - 1];
    if (lastEntry === undefined) return false;
    // dispatch()/fromJSON() validate canonical ISO on every entry, so
    // this parse cannot fail on entries the library produced.
    const enteredAt = Date.parse(lastEntry.at);
    if (!Number.isFinite(enteredAt)) return false;
    return nowMs - enteredAt > maxAgeMs;
  });
}

/** One funded, non-terminal escrow together with its age, as returned by {@link settlementAging}. */
export interface SettlementAgingEntry {
  /** Escrow id of the funded escrow. */
  id: string;
  /**
   * Whole days from the most recent `FUND` entry to `now` (floor of the
   * exact age). A funding timestamp in the future — clock skew, not
   * a real age — counts as 0 days, never negative.
   */
  ageDays: number;
}

/** A non-terminal escrow with no usable funding timestamp, as returned by {@link settlementAging}. */
export interface UnknownSettlementAgingEntry {
  /** Escrow id of the unaged escrow. */
  id: string;
}

/** The four-way result of {@link settlementAging}, in input order within each bucket. */
export interface SettlementAgingResult {
  /** Age under 7 whole days (`ageDays < 7`). */
  under7Days: SettlementAgingEntry[];
  /** Age from 7 up to (not including) 30 whole days (`7 <= ageDays < 30`). */
  days7To30: SettlementAgingEntry[];
  /** Age of 30 whole days or more (`ageDays >= 30`). */
  over30Days: SettlementAgingEntry[];
  /** No `FUND` entry (or no parseable timestamp on it): aged by nothing, dropped by nothing. */
  unknown: UnknownSettlementAgingEntry[];
}

/**
 * Aging helper: from a batch of escrows, bucket the funded,
 * not-yet-settled population by how long its locked funds have sat
 * unreleased — the "how stale is the chase" answer the bare screen
 * does not give, so finance ops can triage by staleness instead of
 * hand-computing a time difference per escrow with an ad-hoc origin.
 *
 * The age origin is fixed, not caller-chosen: the most recent `FUND`
 * entry's `at` timestamp (a top-up re-ages the escrow — the locked
 * funds were refreshed then). Buckets are on whole days, with pinned
 * endpoints: exactly 7 days lands in `days7To30`, exactly 30 days
 * lands in `over30Days`. Terminal escrows (RELEASED / REFUNDED /
 * EXPIRED) never appear in any bucket: their funds are settled, so
 * there is nothing left to chase. A non-terminal escrow with no
 * `FUND` entry at all — a CREATED escrow that was never funded —
 * goes to `unknown` rather than being silently dropped, as does a
 * FUND entry whose timestamp does not parse, mirroring the
 * dataquest lifecycle's `payoutAging` defensive branch.
 *
 * Pure: reads the escrows, never mutates or dispatches. An invalid
 * `now` fails fast instead of returning an empty result. The `now`
 * default is the real clock, so unit tests pin it to a fixed date.
 * The batch is validated before anything is read — including before
 * the `now` check: a non-array batch or a non-`Escrow` entry throws
 * a named `invalid settlementAging: ...` error instead of a bare
 * `TypeError`.
 *
 *   const aging = settlementAging(allEscrows, now);
 *   // chase over30Days first, then days7To30, then under7Days
 */
export function settlementAging(
  escrows: readonly Escrow[],
  now: Date = new Date(),
): SettlementAgingResult {
  assertEscrowBatch("settlementAging", escrows);
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("invalid now: expected a valid Date");
  }
  const DAY_MS = 24 * 60 * 60 * 1000;
  const result: SettlementAgingResult = {
    under7Days: [],
    days7To30: [],
    over30Days: [],
    unknown: [],
  };
  for (const escrow of escrows) {
    if (escrow.isTerminal) continue;
    let funded: EscrowHistoryEntry | undefined;
    for (const entry of escrow.history) {
      if (entry.event === "FUND") funded = entry;
    }
    if (funded === undefined) {
      result.unknown.push({ id: escrow.id });
      continue;
    }
    const fundedMs = Date.parse(funded.at);
    if (!Number.isFinite(fundedMs)) {
      result.unknown.push({ id: escrow.id });
      continue;
    }
    const ageDays = Math.max(
      0,
      Math.floor((nowMs - fundedMs) / DAY_MS),
    );
    const entry: SettlementAgingEntry = { id: escrow.id, ageDays };
    if (ageDays < 7) result.under7Days.push(entry);
    else if (ageDays < 30) result.days7To30.push(entry);
    else result.over30Days.push(entry);
  }
  return result;
}

/**
 * Reconciliation helper: from a batch of escrows, return the ones whose
 * settlement lacks external payment evidence — currently RELEASED, but
 * the `RELEASE` audit entry carries no `settlementRef`.
 *
 * This is the reconciliation tooling the `dispatch()` docs point at: a
 * `RELEASE` without a `settlementRef` is legal (advisory only — the
 * library cannot verify whether an external payment really happened),
 * so finance ops need a one-liner to find the releases that still
 * need chasing:
 *
 *   for (const escrow of unreconciledSettlements(allEscrows)) {
 *     alertFinance(escrow.id, "released but settlement evidence missing");
 *   }
 *
 * The check looks at the last `RELEASE` entry (the one that moved the
 * escrow to RELEASED), not any earlier entry: a reference can only
 * ever be written on a RELEASE (dispatch rejects it on any other
 * event), so a ref anywhere else cannot evidence the settlement.
 * Defensive: a RELEASED escrow with no `RELEASE` entry at all is
 * also returned. The plain release path always writes one, but an
 * arbitration release (`ARBITRATE_RELEASE`) reaches RELEASED without
 * one — and that entry carries no `settlementRef` by construction,
 * since dispatch rejects a ref on any event but RELEASE — so an
 * arbitration-released escrow is unreconciled by the same rule, not
 * by accident: its settlement still moved money with no pointer to
 * the transfer. Either way, missing release evidence is exactly what
 * reconciliation should flag, not silently pass.
 *
 * Pure: reads the escrows, never mutates or dispatches. An empty
 * input returns an empty array. The returned array holds the same
 * escrow objects, in input order. Mirrors the dataquest lifecycle's
 * `unreconciledPayouts`, whose `PAYOUT_COMPLETE` entry is this
 * escrow's `RELEASE` counterpart. The batch is validated before
 * anything is read: a non-array batch or a non-`Escrow` entry throws
 * a named `invalid unreconciledSettlements: ...` error instead of a
 * bare `TypeError`. The guard is `assertEscrowBatch` (the #1340
 * `instanceof Escrow` guard), not the reports/ledger guard of
 * {@link reconcileSettlements} (#1343): this helper reads escrow
 * state and audit history, never settlement reports or a ledger.
 */
export function unreconciledSettlements(
  escrows: readonly Escrow[],
): Escrow[] {
  assertEscrowBatch("unreconciledSettlements", escrows);
  return escrows.filter((escrow) => {
    if (escrow.state !== "RELEASED") return false;
    let release: EscrowHistoryEntry | undefined;
    for (const entry of escrow.history) {
      if (entry.event === "RELEASE") release = entry;
    }
    // Defensive: a RELEASED escrow with no RELEASE entry — reachable
    // through arbitration (ARBITRATE_RELEASE carries no ref by
    // construction) — is reconciliation-worthy too.
    if (release === undefined) return true;
    return release.settlementRef === undefined;
  });
}

/**
 * Is the escrow's settlement finished — funds fully moved out, nothing
 * still locked?
 *
 * True exactly when the escrow is in RELEASED or REFUNDED *and* the
 * audit history shows a locked balance of 0
 * (`lockedBalanceFromHistory`, reused here, not re-summed). The two
 * terminal states are the settlement decisions: a plain or arbitrated
 * release (including `ARBITRATE_SPLIT`, which lands in RELEASED), or
 * an arbitrated refund. Everything else is false: EXPIRED and every
 * in-progress state, including a FUNDED escrow that already paid out
 * partial tranches — a partial release is not a settlement.
 *
 * Three honest limits, pinned by the tests rather than left implicit:
 *
 * - The locked-balance conjunct is defensive, not discriminating.
 *   `lockedBalanceFromHistory` returns 0 for *any* history holding a
 *   terminal settlement event — RELEASE, ARBITRATE_RELEASE,
 *   ARBITRATE_REFUND, ARBITRATE_SPLIT, or EXPIRE — so today every
 *   RELEASED/REFUNDED history already has a locked balance of 0 by
 *   construction, and the state check alone would give the same
 *   answer. The conjunct stays so that a future state/history
 *   disagreement (a state claiming settlement with funds still
 *   locked) fails closed instead of reporting "complete".
 * - No settlement reference is required. An arbitrated release
 *   (`ARBITRATE_RELEASE` / `ARBITRATE_SPLIT`) carries no
 *   `settlementRef` by construction — dispatch rejects a ref on any
 *   event but RELEASE — so demanding one would permanently exclude
 *   arbitration settlements from "complete". Missing release
 *   evidence is a reconciliation question, not a settlement one, and
 *   stays with {@link unreconciledSettlements}.
 * - EXPIRED is explicitly not complete: expiry refunds the
 *   still-locked balance because the window closed, it is not a
 *   settlement decision — the same stance as the dataquest
 *   lifecycle, where an EXPIRED task is never settlement-complete.
 *
 * With `{ exact: true }` (backlog #1637, the escrow-side peer of
 * the dataquest lifecycle's `isSettlementComplete(task, { exact })`)
 * the predicate additionally requires the settlement to conserve
 * the deposit to the cent: it builds the settlement report for the
 * escrow (`buildSettlementReport`, the same builder the report /
 * CSV / webhook paths use) and requires its `balanced` flag —
 * `totalInflow === deposit && totalOutflow === deposit`. The
 * default predicate cannot see a shortfall: the locked balance is 0
 * for any terminal history, so a hand-restored terminal history
 * whose released tranches sum to less than the deposit still reads
 * complete. In practice the only way a terminal history fails the
 * exact check is a sub-cent amount in the restored history —
 * dispatch rounds every amount to cents (backlog #542), so a live
 * escrow can never produce one, but the parsers still accept legacy
 * snapshots carrying them. A RELEASED escrow restored with a FUND
 * of 100.005 reads complete by default (terminal, locked 0) but
 * fails exact: the report's cent-rounded party totals sum to 100.01
 * (or 100.00) against a deposit of 100.005. One honest asymmetry,
 * pinned by the tests: a REFUNDED escrow restored with the same
 * sub-cent FUND and no prior tranches still passes exact, because
 * the refund branch returns the raw deposit verbatim — a full refund
 * of the exact sub-cent amount really does conserve it.
 *
 * Two mechanics of the exact check, both deliberately boring:
 *
 * - The report needs settlement parameters (`proFeeBps`) on the
 *   released / split path, and the escrow records no fee rate, so
 *   the check uses 500 bps — the 5% golden rate the demo uses
 *   (`DEMO_PRO_FEE_BPS`). The verdict does not depend on the choice:
 *   the fee only moves money between the creator and platform rows,
 *   and the report's party totals are cent-rounded while a sub-cent
 *   funded total is not, so no rate can make an unbalanced history
 *   balance (or a balanced one fail). The report's `deposit`
 *   breakdown is likewise synthesized from the funded total
 *   (`depositAmountFromHistory`) — the history records only the
 *   total, not the fee inputs it came from — with the whole total as
 *   the creator pool and neutral zeros elsewhere; that is inert,
 *   because the report only ever reads `deposit.deposit`, and only
 *   `balanced` is read back here, never the breakdown rows.
 * - When the report cannot be built from the history at all (broken
 *   hash chain, over-released tranches, split shares that do not sum
 *   to the still-locked remainder, …), exact returns false instead
 *   of throwing: conservation cannot be established, so the exact
 *   verdict fails closed. Callers that need the reason build the
 *   report themselves — `buildSettlementReport` names it. A history
 *   with no FUND amount never reaches the exact check: the
 *   locked-balance read above throws first, exactly as the default
 *   predicate does.
 *
 * Pure: reads the escrow's state and audit history, never mutates or
 * dispatches. The state check runs first, so a live escrow that
 * never funded (CREATED, empty history) returns false without ever
 * asking for a locked balance — `lockedBalanceFromHistory` would
 * throw `settlement requires a FUND amount` on such a history. A
 * non-`Escrow` argument throws a named
 * `invalid isSettlementComplete: escrow must be an Escrow, got …`
 * error (the same `instanceof Escrow` rule the batch selectors use).
 * An `opts` that is not an object throws
 * `invalid isSettlementComplete: opts must be an object`, and a
 * non-boolean `exact` throws
 * `invalid isSettlementComplete: exact must be a boolean, got …` —
 * both wordings mirror the dataquest lifecycle's
 * `isSettlementComplete(task, { exact })`, which this predicate's
 * exact mode peers with.
 */

/** Options for {@link isSettlementComplete}. */
export interface IsSettlementCompleteOptions {
  /**
   * When true, additionally require the settlement to conserve the
   * deposit to the cent (see {@link isSettlementComplete}).
   * Default `false`: the predicate only asks whether the escrow is
   * terminal with nothing still locked.
   */
  exact?: boolean;
}

export function isSettlementComplete(
  escrow: Escrow,
  opts?: IsSettlementCompleteOptions,
): boolean {
  if (!(escrow instanceof Escrow)) {
    throw new Error(
      `invalid isSettlementComplete: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`,
    );
  }
  if (opts !== undefined) {
    if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
      throw new Error("invalid isSettlementComplete: opts must be an object");
    }
    if (opts.exact !== undefined && typeof opts.exact !== "boolean") {
      throw new Error(
        `invalid isSettlementComplete: exact must be a boolean, got ${String(opts.exact)}`,
      );
    }
  }
  if (escrow.state !== "RELEASED" && escrow.state !== "REFUNDED") {
    return false;
  }
  if (lockedBalanceFromHistory(escrow.history, escrow.id) !== 0) {
    return false;
  }
  if (opts?.exact === true) {
    return isSettlementReportBalanced(escrow);
  }
  return true;
}

/**
 * Exact-conservation check behind `isSettlementComplete(escrow,
 * { exact: true })`: build the settlement report for the escrow and
 * read its `balanced` flag. The report's `deposit` breakdown is
 * synthesized from the funded total (see the `isSettlementComplete`
 * docs for why that is inert), and the released / split branches'
 * required fee rate is the 5% golden rate — the verdict does not
 * depend on either choice. A report that cannot be built from the
 * history returns false, not a throw: conservation cannot be
 * established, so the exact verdict fails closed (a history with no
 * FUND amount never reaches here — the locked-balance read in
 * `isSettlementComplete` throws first, exactly as the default
 * predicate does).
 */
function isSettlementReportBalanced(escrow: Escrow): boolean {
  const fundedTotal = depositAmountFromHistory(escrow.history, escrow.id);
  try {
    return (
      buildSettlementReport({
        escrowId: escrow.id,
        history: escrow.history,
        finalState: escrow.state,
        deposit: {
          creatorPool: fundedTotal,
          baseFee: 0,
          complexityMultiplier: 1,
          loyaltyDiscount: 0,
          oracleFee: 0,
          adjustedBaseFee: 0,
          deposit: fundedTotal,
        },
        settlement: { proFeeBps: 500 },
      }).balanced === true
    );
  } catch {
    return false;
  }
}

/**
 * Context handed to {@link actOnStaleEscrows}'s action alongside the
 * escrow: the audit timestamp the action should stamp on any
 * dispatch it performs.
 */
export interface StaleEscrowActionContext {
  /**
   * The pinned audit timestamp for this run — canonical ISO-8601.
   * The executor's `opts.at` when given, otherwise the screening
   * `now` (the #552 semantic, shared with
   * {@link expireOverdueEscrows}). A dispatch-style action should
   * pass it through (`dispatch(…, { at: context.at })`) so the
   * appended entry carries the run's pinned instant instead of the
   * wall clock; a notify-only action ignores it.
   */
  at: string;
}

/** Action {@link actOnStaleEscrows} runs for each stale escrow. */
export type StaleEscrowAction = (
  escrow: Escrow,
  context: StaleEscrowActionContext,
) => void;

/**
 * Per-escrow outcome of {@link actOnStaleEscrows}.
 */
export interface StaleEscrowActionResult {
  /** The escrow this outcome belongs to. */
  escrow: Escrow;
  /** True when the action ran for this escrow without throwing. */
  acted: boolean;
  /** Set when the action threw; the message of the caught error. */
  error?: string;
  /**
   * Dry-run only (`actOnStaleEscrows(..., { dryRun: true })`):
   * whether the live run would attempt this escrow — true exactly
   * when the escrow is in the `staleEscrows()` selection. The
   * executor cannot predict whether an arbitrary caller-supplied
   * action would succeed (it might dispatch an illegal edge or
   * throw for its own reasons), so `wouldAct` answers only
   * "selected", never "would succeed" — unlike
   * `expireOverdueEscrows`, whose fixed EXPIRE action lets the dry
   * run predict the outcome. Present only on dry-run results; the
   * live run reports the actual outcome via `acted` instead, and
   * leaves this absent.
   */
  wouldAct?: boolean;
  /**
   * The audit entry the successful action appended — a frozen,
   * detached copy of the escrow's last history entry, so a stale-patrol
   * report can cite it (escrow id, from/to state, timestamp) without
   * re-reading `escrow.history`. Present only when the action ran
   * successfully AND appended to the history (a dispatch-style action
   * does; a notify-only custom action does not). Failed actions leave
   * this absent, even if the action dispatched and then threw.
   */
  entry?: EscrowHistoryEntry;
}

/**
 * Watchdog executor: run a caller-supplied action for every escrow
 * {@link staleEscrows} selects, and report the per-escrow outcome.
 *
 * This exists because a hand-written loop over `staleEscrows()` has
 * the same trap {@link expireOverdueEscrows} fixed for
 * `expiredEscrows()`: the natural stale action for many states —
 * dispatching a transition such as `EXPIRE` — is not a legal event
 * from every non-terminal state (`VERIFIED` and `DISPUTED` escrows
 * have no `EXPIRE` edge), so a naive loop aborts the whole batch on
 * the first unactionable escrow. This executor catches the error per
 * escrow (`acted: false, error: <message>`) and keeps going, so one
 * failing escrow never blocks the rest of the batch.
 *
 * Unlike dataquest's `actOnStaleTasks`, there is deliberately NO
 * default action: expiry is the single obvious action for an overdue
 * escrow, but a stale escrow's right disposition — notify, escalate,
 * expire — is a state-dependent caller decision, so `action` is
 * required and must be a function.
 *
 * Only stale escrows are attempted; the result has one entry per
 * attempted escrow, in batch order, so
 * `results.filter(r => r.acted).length +
 *  results.filter(r => !r.acted).length === results.length` and the
 * attempted count equals the `staleEscrows()` selection size.
 * Non-stale and terminal escrows are untouched and produce no entry.
 *
 * Successful outcomes also carry `entry` when the action appended to
 * the history — a frozen, detached copy of the appended audit entry —
 * so a stale-patrol report can cite the action's own audit record
 * without re-reading `escrow.history`. Growth across the action is
 * the test (history is append-only): a notify-only action that
 * appended nothing leaves `entry` absent, and a failed action leaves
 * it absent even if it dispatched before throwing.
 *
 * Configuration is validated fail-fast before any action runs: a
 * non-function `action`, an invalid `maxAgeByState`, or an invalid
 * `now` (the latter two via `staleEscrows()`) throws and no escrow is
 * touched. The `now` default is the real clock, so unit tests pin it.
 * The action receives a second argument, `{ at }` — the pinned audit
 * timestamp for the run (`opts.at` when given, otherwise the screening
 * `now`); a dispatch-style action should pass it through so its
 * appended entry carries the run's pinned instant instead of the wall
 * clock.
 *
 * Dry run (`opts.dryRun: true`): the safe rehearsal port for an
 * operator about to run a stale-escrow sweep — the executor screens
 * the same set, in the same order, but calls nothing: no state
 * change, no history append, no subscription notification. Each
 * result carries `wouldAct: true` (the escrow is in the stale
 * selection) with `acted: false` and no `error`/`entry`; an action
 * that would have thrown is never invoked, so a dry run never
 * throws for an action's sake. The same batch can immediately be
 * acted on for real. Illegal `opts` throw fail-fast, before any
 * screening or action.
 */
export interface ActOnStaleEscrowsOptions {
  /**
   * Dry run: predict instead of acting. When true, the executor
   * selects the same stale escrows but calls the action for none
   * of them, and returns one `{ escrow, acted: false, wouldAct:
   * true }` result per selected escrow. `acted` is false
   * throughout a dry run and `error`/`entry` are never present.
   * Illegal values fail fast (`opts` must be an object, `dryRun`
   * must be a boolean).
   */
  dryRun?: boolean;
  /**
   * Audit-timestamp pin, handed to the action as `context.at` so a
   * dispatch-style action can stamp its entries with a known instant
   * instead of the wall clock (deterministic replay, backfilling
   * history). A `Date` is normalized with `toISOString()`; a string
   * must already be canonical ISO-8601 — anything else throws
   * `invalid at: …` fail-fast, before any escrow is screened or
   * acted on. Omitted, the pin stays the screening `now` (the #552
   * semantic). A dry run only validates the pin — it calls nothing.
   */
  at?: Date | string;
}

export function actOnStaleEscrows(
  escrows: readonly Escrow[],
  action: StaleEscrowAction,
  maxAgeByState: Partial<Record<EscrowState, number>>,
  now: Date = new Date(),
  opts?: ActOnStaleEscrowsOptions
): StaleEscrowActionResult[] {
  if (opts !== undefined) {
    if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
      throw new Error(
        "invalid actOnStaleEscrows options: opts must be an object"
      );
    }
    if (opts.dryRun !== undefined && typeof opts.dryRun !== "boolean") {
      throw new Error(
        `invalid actOnStaleEscrows options: dryRun must be a boolean, got ${JSON.stringify(opts.dryRun)}`
      );
    }
  }
  if (typeof action !== "function") {
    throw new Error("invalid action: expected a function (escrow) => void");
  }
  // Fail fast on a bad `at` before screening or acting on anything:
  // a malformed pin must never half-stamp a batch. A dry run only
  // validates the pin — it calls nothing.
  const atOpt = resolveWatchdogAt(opts?.at);
  // staleEscrows() validates maxAgeByState and now fail-fast, before
  // any action runs.
  const selected = staleEscrows(escrows, maxAgeByState, now);
  // Omitted, the pin stays the screening `now`; the action receives
  // it as `context.at` and stamps its own dispatches with it.
  // Resolved after screening so an invalid `now` still reports the
  // `invalid now: …` error above, never a bare RangeError here.
  const atIso = atOpt ?? now.toISOString();
  if (opts?.dryRun === true) {
    return selected.map((escrow) => ({ escrow, acted: false, wouldAct: true }));
  }
  return selected.map((escrow) => {
    // History is append-only, so growth across the action is exactly
    // "the action appended an audit entry". The history getter returns
    // frozen detached copies, so the last entry is already the
    // immutable audit record of the action — same pattern as
    // expireOverdueEscrows() and dataquest's actOnStaleTasks().
    const before = escrow.history.length;
    try {
      action(escrow, { at: atIso });
      const history = escrow.history;
      if (history.length > before) {
        // Growth means the action appended exactly one audit entry:
        // the last entry is that record. The `entry` key is only
        // present when it is defined.
        const lastEntry = history[history.length - 1];
        return {
          escrow,
          acted: true,
          ...(lastEntry !== undefined ? { entry: lastEntry } : {}),
        };
      }
      return { escrow, acted: true };
    } catch (err) {
      return {
        escrow,
        acted: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}
