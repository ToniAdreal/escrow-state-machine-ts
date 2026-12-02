/**
 * M-of-N approval quorum — the counting rule behind multi-sig arbitration
 * (e.g. the ALLWEB3 case study's 5/9 DAO multi-sig).
 *
 * This is deliberately off-chain: it models *who has approved*, not
 * on-chain governance. By default an approval is a caller-trust claim:
 * `approve()` records that a signer id approved, with no cryptography
 * behind it. Opt in to signature verification by registering Ed25519
 * public keys in `QuorumConfig.signerPublicKeys` and collecting votes
 * with `approveSigned()`: each vote is verified against the canonical
 * approval statement `escrow-quorum:approve:<signerId>` and the log
 * entry is marked `verified: true`. When the quorum is configured
 * with `statementContext`, the statement is
 * `escrow-quorum:approve:<signerId>:<statementContext>` instead, so
 * a signature minted for one arbitration (escrow, outcome, round —
 * whatever the caller puts in the context) cannot be replayed into
 * another quorum that was configured with a different context, or
 * into one with no context at all: the signed bytes differ, so
 * verification fails closed. Plain `approve()` entries stay
 * unverified claims — the two kinds count identically toward the
 * threshold, and the log always shows which is which. Callers that
 * need only the verified subset — `dispatchArbitration` with its
 * `requireVerifiedApprovals` option — read
 * `verifiedApprovalCount()` / `verifiedApprovals()` instead: the
 * same counted set filtered to `verified: true`, with identical
 * expiry semantics. A `verified` flag is signature authenticity,
 * not arbitration fairness: it proves the signer held the key, not
 * that the outcome is just — and it does not survive an unsigned
 * `restoreQuorum()`: the snapshot
 * carries no signature to re-verify, so every restored approval is
 * an unverified claim until a fresh `approveSigned()` re-earns the
 * flag. The HMAC-signed envelope restore is the exception — its MAC
 * authenticates the snapshot, so the flags it carries survive. To act on the
 * count, gate the arbitration dispatch through `dispatchArbitration`
 * (src/arbitration.ts) — it refuses to dispatch until `hasQuorum()` is
 * true and leaves the escrow untouched otherwise, so a caller can never
 * skip the gate by forgetting the check:
 *
 * ```ts
 * import { createQuorum } from "./quorum.js";
 * import { dispatchArbitration } from "./arbitration.js";
 * import { Escrow } from "./index.js";
 *
 * const quorum = createQuorum({
 *   threshold: 5,
 *   signers: ["dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
 *             "dao-6", "dao-7", "dao-8", "dao-9"],
 * });
 * const escrow = new Escrow("esc-1");
 * escrow.dispatch("FUND", undefined, 10630);
 * escrow.dispatch("DISPUTE");
 *
 * // collect off-chain approvals …
 * quorum.approve("dao-3");
 *
 * // Below the threshold this throws
 * // `arbitration requires quorum: 1/5 approvals` and the escrow stays
 * // DISPUTED; once reached it dispatches ARBITRATE_RELEASE (or
 * // ARBITRATE_REFUND for outcome "refund") and returns the new state.
 * dispatchArbitration(escrow, quorum, "release");
 * ```
 *
 * `hasQuorum()` / `approvalCount()` / `remainingApprovals()` stay
 * available for read-only pre-checks (UI gating, logging) where no
 * dispatch is intended — but they are not a substitute for the gate
 * when dispatching.
 */

import { createHash, createHmac, KeyObject, timingSafeEqual, verify } from "node:crypto";
import { MAX_ACTOR_LENGTH, MAX_EVIDENCE_LENGTH } from "./stateMachine.js";

/**
 * Outcomes a statement scope can bind a quorum to (backlog #1418).
 * `"release"` / `"refund"` / `"split"` pin one arbitration
 * direction; `"arbitration"` binds the escrow but leaves the
 * direction open, so the same quorum can dispatch any outcome for
 * that escrow.
 */
export type QuorumStatementOutcome =
  | "release"
  | "refund"
  | "split"
  | "arbitration";

/**
 * Scope bound into every signed approval statement (backlog #1418):
 * the escrow the votes are for, and optionally the arbitration
 * outcome. A signature minted under one scope verifies only in a
 * quorum configured with the same scope — the same signer key voting
 * in two escrows (or for release in one and refund in the other)
 * mints different bytes, so a vote can no longer be replayed across
 * escrows or across directions. `escrowId` is required; `outcome`
 * is optional and, when omitted, the statement carries no outcome
 * segment at all (an escrow-only binding) — an explicit
 * `"arbitration"` mints the word instead. Both leave the direction
 * open at dispatch time, but the bytes differ, so a signature
 * minted under one does not verify under the other. Scope is
 * configuration, not snapshot data: snapshots do not carry it, so a
 * restored quorum verifies new signatures under the *restoring*
 * config's scope.
 */
export interface QuorumStatementScope {
  /** Escrow the votes are bound to (non-empty, at most 256 chars). */
  escrowId: string;
  /** Arbitration outcome the votes are bound to, when pinned. */
  outcome?: QuorumStatementOutcome;
}

export interface QuorumConfig {
  /** Approvals required, 1 ≤ threshold ≤ signers.length */
  threshold: number;
  /**
   * Unique signer identifiers; order is not significant. Each id is
   * capped at {@link MAX_ACTOR_LENGTH} characters (256): unlike a
   * `RolePolicy` name — configuration that is never written into any
   * history — a signer id is stamped verbatim onto every approval
   * log entry and snapshot that carries it, so it is audit data and
   * the actor-cap logic applies (see `MAX_ACTOR_LENGTH` in
   * `src/stateMachine.ts` for the full reasoning). The same cap is
   * enforced when a snapshot is restored, because a snapshot's
   * signers must match this configuration.
   */
  signers: readonly string[];
  /**
   * Clock for approval timestamps, in milliseconds since the Unix epoch.
   * Defaults to `Date.now`. Inject a fixed sequence in tests for
   * deterministic audit logs. Every reading must be a finite number:
   * a clock that returns `NaN`, `Infinity`, or a non-number fails
   * closed at the read (backlog #1336) — a non-finite reading would
   * otherwise make every approval look expired inside an expiry
   * window (silently locking the quorum) and would poison the audit
   * log with an unprintable timestamp.
   */
  now?: () => number;
  /**
   * Optional approval expiry window, in milliseconds. When set, the
   * counting views (`hasQuorum` / `approvalCount` / `approvals` /
   * `remainingApprovals`) only count an approval while its age —
   * measured on the `now` clock — is at most this window (the
   * boundary is inclusive, matching this repo's other freshness
   * windows: an approval exactly `maxApprovalAgeMs` old still
   * counts). Expiry never deletes anything: `approvalLog()` keeps
   * the full audit trail including expired entries. An expired signer
   * can `approve()` again, which records a fresh timestamp (appended to
   * the log) and restores their count. A clock reading earlier than an
   * approval's timestamp yields a negative age, which counts as fresh.
   * When unset, approvals never expire (the historical behavior).
   */
  maxApprovalAgeMs?: number;
  /**
   * Optional Ed25519 public keys for signature-verified approvals,
   * keyed by signer id. Only signers listed here can use
   * `approveSigned()`; a signer without a registered key can only
   * approve via the unverified `approve()` claim. Every value must be
   * a `KeyObject` holding an Ed25519 *public* key — anything else
   * (a private key, an RSA/EC key, a non-KeyObject value, or a key
   * for an unknown signer id) is rejected at construction time, so a
   * misconfigured quorum fails fast instead of failing open at vote
   * time. Public keys are configuration, not data: they are never
   * written into a snapshot — a snapshot carries only the `verified`
   * flags recorded on its entries, and an unsigned
   * {@link restoreQuorum} drops those flags (the snapshot carries no
   * signature to re-verify); the signed-envelope restore keeps them
   * because its MAC authenticates the snapshot.
   */
  signerPublicKeys?: Record<string, KeyObject>;
  /**
   * Optional context bound into every signed approval statement
   * (backlog #1402): a caller-chosen label for the arbitration this
   * quorum is collecting votes for — e.g. an escrow id, an outcome,
   * or a round, such as `"esc-1:release"`. When set, the canonical
   * statement becomes
   * `escrow-quorum:approve:<signerId>:<statementContext>` (see
   * {@link approvalStatement}), and `approveSigned()` verifies
   * against that context-bound statement only: a signature minted
   * without a context, or under a different context, fails
   * verification with
   * `quorum signature verification failed for signer "<id>"` and
   * records nothing — a vote can no longer be replayed across
   * arbitrations. When unset, the legacy signer-only statement
   * `escrow-quorum:approve:<signerId>` is used, unchanged.
   *
   * Must be a non-empty string of at most {@link MAX_ACTOR_LENGTH}
   * characters (256) when present — the same cap as signer ids,
   * because the context is stamped verbatim into signed bytes. The
   * context is configuration, not snapshot data: snapshots do not
   * carry it, so a restored quorum verifies new signatures under
   * the *restoring* config's context, while previously recorded
   * `verified` flags are dropped by an unsigned restore (see
   * {@link restoreQuorum}).
   */
  statementContext?: string;
  /**
   * Optional scope bound into every signed approval statement
   * (backlog #1418): the escrow id — and, when pinned, the
   * arbitration outcome — this quorum collects votes for. When set,
   * the canonical statement gains the scope segments (see
   * {@link approvalStatement}), and `approveSigned()` verifies
   * against the scoped statement only: a signature minted for a
   * different escrow, or for the other outcome, fails verification
   * with `quorum signature verification failed for signer "<id>"`
   * and records nothing — one signature can no longer be reused
   * across escrows or across release/refund. When unset, the
   * statement carries no scope and a scoped signature is rejected,
   * exactly as a context-bound signature is rejected by a
   * context-less quorum. `dispatchArbitration` (src/arbitration.ts)
   * additionally checks the scope against the escrow and outcome it
   * is asked to dispatch, so a quorum scoped to escrow A can never
   * release escrow B even if its count was reached. The scope is
   * configuration, not snapshot data (same rule as
   * `statementContext` above).
   */
  statementScope?: QuorumStatementScope;
}

/** One entry of a quorum's approval audit trail. */
export interface ApprovalLogEntry {
  /** Signer that approved. */
  readonly signerId: string;
  /** Canonical ISO-8601 timestamp of when the approval was recorded. */
  readonly at: string;
  /**
   * Optional caller-supplied reference to the off-chain evidence
   * behind this approval — e.g. a vote-record link, a governance
   * proposal id, or an attestation reference. Present only when
   * `approve()` was called with one. The quorum records the claim;
   * it does NOT verify that the referenced evidence is real and
   * performs no signature verification on it — the same honest scope
   * as the VERIFY_PASS evidence reference on escrow history entries.
   * Capped at {@link MAX_EVIDENCE_LENGTH} characters (32,768): the
   * same ceiling as the escrow history evidence, enforced at the
   * write points (`approve()` / `approveSigned()`) and at snapshot
   * restore, so an oversized reference can neither be recorded live
   * nor smuggled in through a rehydrated snapshot. Oversized
   * evidence is rejected outright, never truncated — truncation
   * would change what the audit trail says the evidence was.
   */
  readonly evidence?: string;
  /**
   * Present (and always `true`) only when this approval was recorded
   * via `approveSigned()` after its Ed25519 signature verified
   * against the canonical approval statement. Absent for plain
   * `approve()` claims, which carry no cryptographic backing — the
   * flag is the only thing distinguishing a verified vote from an
   * unverified claim in the log, the snapshot, and the counting
   * views (both kinds count identically toward the threshold).
   */
  readonly verified?: boolean;
}

/**
 * Serializable snapshot of a quorum, produced by {@link Quorum.snapshot}
 * and consumed by {@link restoreQuorum}. Plain JSON data: persist it
 * with `JSON.stringify` before a restart and `JSON.parse` it back at
 * startup so collected approvals survive the process.
 *
 * The snapshot carries the full approval audit trail (every log entry,
 * including expired and superseded ones — exactly what
 * `approvalLog()` returns), plus the configuration the entries were
 * collected under (`threshold`, `signers`, and `maxApprovalAgeMs` when
 * set), so a restore can refuse a snapshot that does not match the
 * configuration it is being restored into instead of silently changing
 * the counting rule mid-arbitration.
 *
 * Honest scope: a snapshot is an export format, not a built-in store,
 * and approvals in it are still caller-persisted data — an unsigned
 * {@link restoreQuorum} drops the recorded `verified` flags instead
 * of trusting them, because the snapshot carries no signature to
 * re-verify: every restored approval is an unverified claim until a
 * fresh `approveSigned()` re-earns the flag (backlog #1419). Only the
 * HMAC-signed envelope restore keeps the flags, because its MAC
 * authenticates the snapshot — see
 * {@link exportSignedQuorumSnapshot} /
 * {@link restoreSignedQuorumSnapshot}. A `verified: true` flag in a
 * restored snapshot is therefore only as trustworthy as the restore
 * path that carried it: untrusted on the plain path, authenticated
 * on the signed path. When the snapshot crosses an untrusted
 * boundary (a persisted file, a queue, another service), wrap it in
 * the HMAC-signed envelope instead, so a rewritten snapshot
 * (including a forged `verified: true` flag) fails closed at
 * restore. The counting rule is unaffected by the downgrade:
 * verified and unverified approvals count identically, so a
 * downgraded approval still counts toward the threshold — it is
 * the flag, not the vote, that is dropped.
 */
export interface QuorumSnapshot {
  /** Snapshot schema version; only `1` exists. */
  v: 1;
  /** Threshold the approvals were collected under. */
  threshold: number;
  /** Signer ids the approvals were collected under, in config order. */
  signers: string[];
  /**
   * Expiry window the approvals were collected under. Present only
   * when the source quorum was configured with `maxApprovalAgeMs`
   * (mirroring this repo's optional snapshot fields: a quorum without
   * a window keeps the exact legacy-free shape without the key).
   */
  maxApprovalAgeMs?: number;
  /** Full approval audit trail, in record order. */
  approvals: ApprovalLogEntry[];
}

export interface Quorum {
  readonly threshold: number;
  readonly signerCount: number;
  /**
   * Statement scope this quorum was configured with (backlog
   * #1418), or `undefined` when unscoped. Returns a defensive copy
   * — mutating it cannot re-scope the quorum. `dispatchArbitration`
   * reads this to refuse a quorum scoped to a different escrow or
   * outcome; a duck-typed quorum without this method is treated as
   * unscoped (the legacy behavior). Present on every quorum built
   * by `createQuorum` / `restoreQuorum`.
   */
  statementScope(): QuorumStatementScope | undefined;
  /**
   * Record an approval. Idempotent while the signer's current approval
   * still counts: re-approving is a no-op and does not replace the
   * evidence recorded on the original entry (revoke, then approve
   * again, to change it). If the signer's approval has expired (see
   * `maxApprovalAgeMs`), approving again appends a fresh log entry
   * with a new timestamp and the signer counts again, and the fresh
   * entry carries the new evidence (if any) — the counting views
   * always follow the signer's latest entry.
   *
   * The optional `evidence` is a caller-asserted reference to
   * off-chain evidence behind the vote (a vote-record link, a
   * governance proposal id, an attestation reference). It must be a
   * non-empty string when given, and at most
   * {@link MAX_EVIDENCE_LENGTH} characters (32,768) — longer
   * evidence is rejected outright, never truncated. The quorum
   * records it verbatim and never verifies it. Counting
   * (`hasQuorum` / `approvalCount` / `approvals`) is unaffected by
   * whether evidence is present.
   */
  approve(signerId: string, evidence?: string): void;
  /**
   * Record a signature-verified approval. Requires an Ed25519 public
   * key registered for the signer in `QuorumConfig.signerPublicKeys` —
   * calling it for a signer with no registered key throws, as does
   * calling it for an unknown signer.
   *
   * The signature must be an Ed25519 signature over the canonical
   * approval statement `escrow-quorum:approve:<signerId>` (exact
   * bytes, UTF-8, no trailing newline), verified with
   * `crypto.verify(null, statement, publicKey, signature)`. When the
   * quorum is configured with `statementContext`, the statement is
   * `escrow-quorum:approve:<signerId>:<statementContext>` instead,
   * and verification binds that context: a signature minted without
   * it, or under a different context, fails with the same
   * verification error and records nothing — the context is taken
   * from the quorum's configuration, never from a per-call argument,
   * so no caller can talk this quorum into accepting another
   * arbitration's vote. A failed verification throws
   * `quorum signature verification failed for signer "<id>"` and
   * records nothing — a bad signature never counts, never lands in
   * the log, and never consumes anything. A non-`Buffer` /
   * non-`Uint8Array` signature is a caller error and throws before
   * any verification is attempted.
   *
   * Without a configured `statementContext` the statement binds the
   * signer id only: it does not name an escrow or an outcome, so a
   * signature is meaningful only inside the quorum it was collected
   * for — use one quorum per arbitration (the `dispatchArbitration`
   * pattern) so a vote cannot be replayed across arbitrations.
   * Configure `statementContext` (e.g. `"esc-1:release"`) when the
   * same signer keys vote in more than one arbitration, and the
   * statement itself carries the binding. `evidence` is accepted with the same
   * caller-asserted meaning as on `approve()`.
   *
   * When the quorum is configured with `statementScope` (backlog
   * #1418), the statement additionally carries the scope segments
   * (see {@link approvalStatement}), so the signature is bound to
   * one escrow and, when pinned, one outcome — the same signer key
   * voting in two escrows mints different bytes and a vote cannot
   * be replayed across them. The scope is taken from the quorum's
   * configuration, never from a per-call argument.
   *
   * The optional `nonce` (backlog #1418) binds a caller-supplied
   * single-use token into the statement. A nonce is consumed when
   * its signature verifies: presenting the same nonce again throws
   * `quorum approveSigned: nonce … has already been used` and
   * records nothing — even while the signer's approval still
   * counts, so a captured (nonce, signature) pair cannot be
   * re-submitted. A nonce is also the way back in after a revoke:
   * Ed25519 signatures are deterministic, so re-signing the same
   * statement yields byte-identical bytes that the revoke
   * tombstone (see {@link Quorum.revoke}) must refuse — a fresh
   * nonce mints a fresh statement and a fresh signature instead.
   * Nonces are instance state, not snapshot data: a restored quorum
   * does not inherit consumed nonces, exactly as it does not
   * inherit revoked-signature tombstones.
   *
   * On success the entry is marked `verified: true` in the log (and
   * in snapshots). If the signer's current approval still counts, a
   * valid signature upgrades that entry in place — same timestamp,
   * same evidence, now verified — instead of appending a second
   * entry; the approval happened when it happened, the signature
   * only proves it later. If the previous approval has expired, a
   * fresh verified entry is appended, exactly like `approve()`.
   * Counting is identical for verified and unverified approvals.
   */
  approveSigned(
    signerId: string,
    signature: Buffer | Uint8Array,
    evidence?: string,
    nonce?: string
  ): void;
  /**
   * Withdraw a previously recorded approval (real multi-sigs let signers
   * change their vote before the threshold is reached). Throws for unknown
   * signers, and for signers that have not approved — revoking a vote that
   * was never cast is a caller error, not a no-op. Revoking an *expired*
   * approval is allowed and behaves the same: all of the signer's log
   * entries are removed, exactly as for a live approval.
   *
   * Replay resistance (backlog #1418): revoking a signature-verified
   * approval tombstones the SHA-256 digest of its signature, and a
   * later `approveSigned()` presenting that exact signature throws
   * `quorum approveSigned: signature for signer "…" was revoked and
   * cannot be replayed` and records nothing — a stale relayer cannot
   * resurrect a withdrawn vote. The signer can still vote again with
   * a fresh signature (a new nonce, see {@link Quorum.approveSigned}).
   * Plain `approve()` entries carry no signature, so there is nothing
   * to tombstone for them. Tombstones are instance state, not snapshot
   * data: a restored quorum never saw the revoked signatures, so it
   * cannot refuse their replay — restore into a fresh quorum only
   * from snapshots you trust, as the snapshot docs already state.
   */
  revoke(signerId: string): void;
  /**
   * True once threshold distinct *counted* approvals exist. With
   * `maxApprovalAgeMs` set, expired approvals do not count.
   */
  hasQuorum(): boolean;
  /** Number of distinct counted approvals (expired ones excluded). */
  approvalCount(): number;
  /**
   * How many more counted approvals are still needed to reach the
   * threshold — read-only, derived from the same counted set
   * {@link approvalCount} reads: `Math.max(0, threshold -
   * approvalCount())`, so it is 0 exactly when {@link hasQuorum} is
   * true, never negative (extra approvals past the threshold still
   * read 0), and expired approvals are excluded automatically. A
   * caller that shows "3 of 5 votes in, 2 to go" can read this
   * directly instead of subtracting — the subtraction is easy to get
   * wrong once expiry is in play, because expired approvals stay in
   * `approvalLog()` while no longer counting. Pure read: it needs no
   * new snapshot field, so `snapshot()` / {@link restoreQuorum}
   * preserve it automatically.
   */
  remainingApprovals(): number;
  /**
   * Signer ids whose approvals currently count, ordered by each signer's
   * latest approval. Expired approvals are excluded.
   */
  approvals(): readonly string[];
  /**
   * Number of distinct counted approvals whose latest entry is
   * signature-verified (`verified: true`) — the verified-only view of
   * {@link approvalCount}, with the same expiry semantics: an expired
   * verified approval stops counting exactly when it stops counting
   * for {@link approvalCount}. A plain `approve()` claim never counts
   * here; an in-place upgrade via `approveSigned()` (same signer,
   * still counting) moves the signer into this view without a fresh
   * timestamp. Pure read: no new snapshot field, so `snapshot()` /
   * {@link restoreQuorum} preserve it automatically — but an unsigned
   * restore drops the `verified` flags, so a restored quorum reads 0
   * here until its signers re-earn verification. Read by
   * `dispatchArbitration` when its `requireVerifiedApprovals` option
   * is on; `hasQuorum()` / {@link approvalCount} still report the
   * full count, verified and unverified alike.
   */
  verifiedApprovalCount(): number;
  /**
   * Signer ids whose approvals currently count *and* are
   * signature-verified, ordered by each signer's latest approval.
   * The verified-only view of {@link approvals} — same ordering,
   * same expiry exclusion, same restore caveat as
   * {@link verifiedApprovalCount}.
   */
  verifiedApprovals(): readonly string[];
  /**
   * Approval audit trail: who approved and when, in record order.
   * Returns a detached copy — mutating it cannot alter the quorum.
   * Unlike the counting views, the log never expires: expired approvals
   * stay in the trail. Revoking a signer removes all of its entries; a
   * later re-approval records a fresh timestamp.
   */
  approvalLog(): ReadonlyArray<ApprovalLogEntry>;
  /**
   * Export the quorum's full state as a detached, JSON-serializable
   * {@link QuorumSnapshot}: the configuration the approvals were
   * collected under plus the complete approval audit trail (expired
   * and superseded entries included, with their original timestamps —
   * exporting never refreshes an approval's age). Mutating the
   * returned object cannot alter the quorum. Restore it after a
   * restart with {@link restoreQuorum}. When the snapshot crosses
   * an untrusted boundary, wrap it with
   * {@link exportSignedQuorumSnapshot} instead — the plain form
   * carries no authentication, so a rewritten file restores
   * silently.
   */
  snapshot(): QuorumSnapshot;
}

/**
 * Allowlist of `QuorumConfig` keys, enforced by {@link assertValidConfig}
 * (#1281). Unknown keys fail closed before any field is read: a typo'd
 * `maxApprovalAge` (for `maxApprovalAgeMs`) or `threshhold` (for
 * `threshold`) used to be silently dropped — the first quietly disabling
 * the approval-expiry window so approvals never expired, the second
 * quietly leaving the threshold at 1 so a single vote reached quorum.
 * The snapshot side (`validateQuorumSnapshotShape`) already rejected
 * unknown fields; the config side now matches it. The body-shape guard
 * (#1357) runs before even this scan: a null/non-object/array config
 * is rejected as `quorum: config must be an object, got …`.
 */
const QUORUM_CONFIG_FIELDS = new Set([
  "threshold",
  "signers",
  "now",
  "maxApprovalAgeMs",
  "signerPublicKeys",
  "statementContext",
  "statementScope",
]);

/**
 * Allowlist of `QuorumExportSignedSnapshotOptions` keys (#1284).
 * The set must stay in lockstep with the interface; adding a field
 * there without adding it here makes the new option unusable.
 */
const QUORUM_SIGNED_SNAPSHOT_EXPORT_OPTION_FIELDS = new Set([
  "expiresAt",
  "maxAgeMs",
  "now",
]);

const QUORUM_STATEMENT_OUTCOMES: readonly QuorumStatementOutcome[] = [
  "release",
  "refund",
  "split",
  "arbitration",
];

/**
 * Shared shape bar for a statement scope (backlog #1418), used by
 * both `assertValidConfig` and {@link approvalStatement} so the two
 * entry points reject the same malformed scope with the same
 * wording, differing only in the label prefix. Unknown fields fail
 * closed — a typo'd `escrowID` is reported as itself, never
 * silently dropped — and `outcome`, when present, must be one of
 * the four known outcomes.
 */
function assertValidStatementScope(scope: unknown, label: string): void {
  if (typeof scope !== "object" || scope === null || Array.isArray(scope))
    throw new Error(
      `${label} must be an object with an escrowId, got ${JSON.stringify(scope)}`
    );
  for (const key of Object.keys(scope)) {
    if (key !== "escrowId" && key !== "outcome") {
      throw new Error(`${label} has unknown field "${key}"`);
    }
  }
  const { escrowId, outcome } = scope as {
    escrowId?: unknown;
    outcome?: unknown;
  };
  if (
    typeof escrowId !== "string" ||
    escrowId.length === 0 ||
    escrowId.length > MAX_ACTOR_LENGTH
  )
    throw new Error(
      `${label} escrowId must be a non-empty string of at most ${MAX_ACTOR_LENGTH} characters, got ${JSON.stringify(escrowId)}`
    );
  if (
    outcome !== undefined &&
    (typeof outcome !== "string" ||
      !(QUORUM_STATEMENT_OUTCOMES as readonly string[]).includes(outcome))
  )
    throw new Error(
      `${label} outcome must be "release", "refund", "split", or "arbitration", got ${JSON.stringify(outcome)}`
    );
}

function assertValidConfig(config: QuorumConfig): void {
  // Body shape first, before any field is read (backlog #1357): a
  // null/non-object config used to die as a bare TypeError from
  // Object.keys below, and an array died as the misleading field
  // error "quorum signers must be a non-empty array" — an array has
  // no `signers` field, so the report blamed a field the caller
  // never had. The quorum is the last gate before escrow funds
  // release, so the caller gets a named error naming the shape it
  // actually passed. `createQuorum` (via `buildQuorum`) and
  // `restoreQuorum` both enter here before the unknown-field scan,
  // the #1336 clock check and every field validation; the
  // signed-restore path inherits the guard via `restoreQuorum`.
  if (
    typeof config !== "object" ||
    config === null ||
    Array.isArray(config)
  ) {
    throw new Error(
      `quorum: config must be an object, got ${JSON.stringify(config)}`,
    );
  }
  // Unknown config fields fail closed (see QUORUM_CONFIG_FIELDS),
  // checked before any field is consumed so a typo is reported as
  // itself, not as a silently dropped risk control.
  for (const key of Object.keys(config)) {
    if (!QUORUM_CONFIG_FIELDS.has(key)) {
      throw new Error(`quorum: unknown option "${key}"`);
    }
  }
  const { threshold, signers, now, maxApprovalAgeMs, signerPublicKeys, statementContext, statementScope } =
    config;
  if (!Array.isArray(signers) || signers.length === 0)
    throw new Error("quorum signers must be a non-empty array");
  const seen = new Set<string>();
  for (const s of signers) {
    if (typeof s !== "string" || s.length === 0)
      throw new Error("quorum signer ids must be non-empty strings");
    if (s.length > MAX_ACTOR_LENGTH)
      throw new Error(
        `quorum signer id must be at most ${MAX_ACTOR_LENGTH} characters, got ${s.length}`
      );
    if (seen.has(s))
      throw new Error(`quorum signer id duplicated: ${JSON.stringify(s)}`);
    seen.add(s);
  }
  if (!Number.isInteger(threshold) || threshold < 1)
    throw new Error("quorum threshold must be an integer ≥ 1");
  if (threshold > signers.length)
    throw new Error(
      `quorum threshold ${threshold} exceeds signer count ${signers.length}`
    );
  if (now !== undefined && typeof now !== "function")
    throw new Error("quorum now must be a function returning milliseconds");
  if (
    maxApprovalAgeMs !== undefined &&
    (typeof maxApprovalAgeMs !== "number" ||
      !Number.isFinite(maxApprovalAgeMs) ||
      maxApprovalAgeMs <= 0)
  )
    throw new Error("quorum maxApprovalAgeMs must be a positive finite number");
  if (
    statementContext !== undefined &&
    (typeof statementContext !== "string" ||
      statementContext.length === 0 ||
      statementContext.length > MAX_ACTOR_LENGTH)
  )
    throw new Error(
      `quorum statementContext must be a non-empty string of at most ${MAX_ACTOR_LENGTH} characters, got ${JSON.stringify(statementContext)}`
    );
  if (statementScope !== undefined)
    assertValidStatementScope(statementScope, "quorum statementScope");
  if (signerPublicKeys !== undefined) {
    if (
      typeof signerPublicKeys !== "object" ||
      signerPublicKeys === null ||
      Array.isArray(signerPublicKeys)
    )
      throw new Error("quorum signerPublicKeys must be an object keyed by signer id");
    for (const [signerId, key] of Object.entries(signerPublicKeys)) {
      if (!seen.has(signerId))
        throw new Error(
          `quorum signerPublicKeys has a key for unknown signer: ${JSON.stringify(signerId)}`
        );
      if (!(key instanceof KeyObject))
        throw new Error(
          `quorum signerPublicKeys[${JSON.stringify(signerId)}] must be a KeyObject`
        );
      if (key.type !== "public" || key.asymmetricKeyType !== "ed25519")
        throw new Error(
          `quorum signerPublicKeys[${JSON.stringify(signerId)}] must be an Ed25519 public key`
        );
    }
  }
}

interface TimedApproval {
  readonly signerId: string;
  readonly atMs: number;
  readonly evidence?: string;
  /** True only for entries recorded via `approveSigned()`. */
  readonly verified?: boolean;
  /**
   * SHA-256 hex digest of the signature that recorded this entry
   * (backlog #1418). Internal only — never written into the log or
   * a snapshot — so `revoke()` can tombstone the exact signature
   * bytes it removes and `approveSigned()` can refuse their replay.
   */
  readonly signatureSha256?: string;
}

/**
 * Shared evidence guard for `approve()` and `approveSigned()`:
 * evidence must be a non-empty string and at most
 * {@link MAX_EVIDENCE_LENGTH} characters. Oversized evidence is
 * rejected outright, never truncated — truncation would change what
 * the audit trail says the evidence was — and the rejection happens
 * before anything is recorded, so a failed call leaves no residue
 * in the log.
 */
function assertValidEvidence(evidence: string | undefined): void {
  if (evidence === undefined) return;
  if (typeof evidence !== "string" || evidence.length === 0)
    throw new Error("quorum approval evidence must be a non-empty string");
  if (evidence.length > MAX_EVIDENCE_LENGTH)
    throw new Error(
      `quorum approval evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${evidence.length}`
    );
}

/**
 * Canonical approval statement a signer signs for `approveSigned()`:
 * the exact bytes `escrow-quorum:approve:<signerId>` (UTF-8, no
 * trailing newline) when no context is given, or
 * `escrow-quorum:approve:<signerId>:<statementContext>` when one is
 * (backlog #1402). The context segment binds the signature to one
 * arbitration: a signature minted for context A verifies only in a
 * quorum configured with context A — a context-less signature, or
 * one minted under a different context, has different bytes and
 * fails verification. Callers that configure a quorum with
 * `statementContext` must mint signatures with the same context
 * passed here; the quorum itself never accepts a per-call context
 * override, so a caller cannot talk a context-B quorum into
 * accepting a context-A signature by passing A at vote time.
 *
 * Shape guard (backlog #1389): `signerId` must be a non-empty string
 * of at most {@link MAX_ACTOR_LENGTH} characters (256) — the same
 * cap `assertValidConfig` applies to signer ids — so a `null` that
 * slipped through, an empty id, or a number can never be minted into
 * a statement. An empty id could never belong to a real signer, and
 * a minted `"null"`/`""` statement that later got signed would be
 * indistinguishable from a real signer's in the audit trail. The
 * same bar applies to `statementContext` when given: a non-string,
 * empty, or overlong context throws
 * `invalid approval statement: statementContext must be …` instead
 * of being minted into a statement that could never verify.
 *
 * Scope (backlog #1418): when `scope` is given, a literal `scope`
 * marker plus the escrow id are appended after the context slot —
 * `escrow-quorum:approve:<signerId>[:<statementContext>]:scope:<escrowId>[:<outcome>]`.
 * The marker keeps the scope segments unambiguous against a
 * free-text context, and the outcome is minted only when pinned:
 * an escrow-only scope mints different bytes from an
 * outcome-pinned one, so a release signature cannot verify in an
 * escrow-only quorum or vice versa. The scope is validated by the
 * same bar as the config side (`assertValidStatementScope`):
 * unknown fields fail closed and a bad `escrowId` / `outcome`
 * throws `invalid approval statement: statementScope …`.
 *
 * Nonce (backlog #1418): when `nonce` is given, a final
 * `nonce:<nonce>` segment is appended. A nonce must be a non-empty
 * string of at most {@link MAX_ACTOR_LENGTH} characters. The
 * statement is a canonical byte string verified by exact
 * recomputation — no parser reads the segments back — so distinct
 * inputs mint distinct bytes for every configuration a quorum can
 * actually be built with (context and scope are fixed per quorum,
 * the nonce is supplied per call).
 */
export function approvalStatement(
  signerId: string,
  statementContext?: string,
  scope?: QuorumStatementScope,
  nonce?: string,
): Buffer {
  if (
    typeof signerId !== "string" ||
    signerId.length === 0 ||
    signerId.length > MAX_ACTOR_LENGTH
  )
    throw new Error(
      `invalid approval statement: signerId must be a non-empty string of at most ${MAX_ACTOR_LENGTH} characters, got ${JSON.stringify(signerId)}`
    );
  if (
    statementContext !== undefined &&
    (typeof statementContext !== "string" ||
      statementContext.length === 0 ||
      statementContext.length > MAX_ACTOR_LENGTH)
  )
    throw new Error(
      `invalid approval statement: statementContext must be a non-empty string of at most ${MAX_ACTOR_LENGTH} characters, got ${JSON.stringify(statementContext)}`
    );
  if (scope !== undefined)
    assertValidStatementScope(scope, "invalid approval statement: statementScope");
  if (
    nonce !== undefined &&
    (typeof nonce !== "string" ||
      nonce.length === 0 ||
      nonce.length > MAX_ACTOR_LENGTH)
  )
    throw new Error(
      `invalid approval statement: nonce must be a non-empty string of at most ${MAX_ACTOR_LENGTH} characters, got ${JSON.stringify(nonce)}`
    );
  const parts = [`escrow-quorum:approve:${signerId}`];
  if (statementContext !== undefined) parts.push(statementContext);
  if (scope !== undefined) {
    // The literal "scope" marker keeps the escrow segment
    // unambiguous against a free-text context; the outcome is
    // minted only when pinned, so an escrow-only scope mints
    // different bytes from an outcome-pinned one.
    parts.push("scope", scope.escrowId);
    if (scope.outcome !== undefined) parts.push(scope.outcome);
  }
  if (nonce !== undefined) parts.push(`nonce:${nonce}`);
  return Buffer.from(parts.join(":"), "utf8");
}

function buildQuorum(
  config: QuorumConfig,
  initialLog: readonly TimedApproval[]
): Quorum {
  assertValidConfig(config);
  const { threshold } = config;
  const signerList = [...config.signers];
  const signers = new Set<string>(signerList);
  const now = config.now ?? Date.now;
  const maxAge = config.maxApprovalAgeMs;
  // Context bound into every signed statement this quorum verifies
  // (backlog #1402): read once from the validated config, never from
  // a per-call argument, so a caller cannot override the binding at
  // vote time. `undefined` keeps the legacy signer-only statement.
  const statementContext = config.statementContext;
  // Scope bound into every signed statement (backlog #1418): same
  // read-once rule as the context. `undefined` keeps the legacy
  // statement bytes.
  const statementScope = config.statementScope;
  // Revoked-signature tombstones (backlog #1418): SHA-256 hex digests
  // of signatures removed by `revoke()`. Presenting one again is
  // refused before any crypto runs. Instance state only — never
  // written into the log or a snapshot.
  const revokedSignatures = new Set<string>();
  // Consumed single-use nonces (backlog #1418): keys are
  // `JSON.stringify([signerId, nonce])`, so two signers may reuse
  // the same nonce string without colliding. Consumed only when the
  // signature verifies; a failed verification consumes nothing.
  // Instance state only, like the tombstones.
  const consumedNonces = new Set<string>();
  /**
   * Resolve one clock reading, fail-closed (backlog #1336, same
   * contract as `SettlementEventDedupe.resolveNow` in
   * `src/webhooks.ts`): the injected clock must return a finite
   * number of milliseconds since the epoch. A non-finite reading
   * throws a configuration `Error` before anything is recorded or
   * counted — `NaN` would make `now() - e.atMs <= maxAge` false
   * for every approval (silently locking the quorum at zero votes
   * forever) and would poison the audit log with an unprintable
   * timestamp (`new Date(NaN).toISOString()` throws a bare
   * `RangeError`). Every clock read in this closure goes through
   * `resolveNow`, so a clock that goes bad after valid approvals
   * were recorded fails the reads instead of silently reporting
   * the approvals as expired.
   */
  const resolveNow = (): number => {
    const t = now();
    if (typeof t !== "number" || !Number.isFinite(t)) {
      throw new Error(
        `quorum: now must return a finite number of milliseconds since the epoch, got ${String(t)}`,
      );
    }
    return t;
  };
  // Defensive copy: a caller mutating its record after construction
  // must not silently re-key the quorum.
  const publicKeys = new Map<string, KeyObject>(
    Object.entries(config.signerPublicKeys ?? {})
  );
  // Full audit trail, in record order. Entries are never removed by
  // expiry — only by revoke(). A signer can appear more than once when
  // it re-approves after its previous approval expired; counting always
  // uses the signer's *latest* entry.
  const log: TimedApproval[] = [...initialLog];

  const latestBySigner = (): Map<string, TimedApproval> => {
    const latest = new Map<string, TimedApproval>();
    for (const e of log) latest.set(e.signerId, e);
    return latest;
  };
  const isCounted = (e: TimedApproval): boolean =>
    maxAge === undefined || resolveNow() - e.atMs <= maxAge;
  const countedApprovals = (): TimedApproval[] => {
    const latest = latestBySigner();
    // Log order of each signer's latest entry (a re-approval after
    // expiry moves the signer to the position of its fresh entry).
    return log.filter((e) => latest.get(e.signerId) === e && isCounted(e));
  };

  return {
    threshold,
    signerCount: signers.size,
    statementScope(): QuorumStatementScope | undefined {
      // Defensive copy: the scope is two strings, so a shallow copy
      // fully detaches the caller's object from the quorum.
      return statementScope === undefined ? undefined : { ...statementScope };
    },
    approve(signerId: string, evidence?: string): void {
      if (!signers.has(signerId))
        throw new Error(`unknown quorum signer: ${JSON.stringify(signerId)}`);
      assertValidEvidence(evidence);
      const current = latestBySigner().get(signerId);
      if (current !== undefined && isCounted(current)) return; // still counts — no-op, evidence unchanged
      log.push({
        signerId,
        atMs: resolveNow(),
        ...(evidence !== undefined ? { evidence } : {}),
      });
    },
    approveSigned(
      signerId: string,
      signature: Buffer | Uint8Array,
      evidence?: string,
      nonce?: string
    ): void {
      if (!signers.has(signerId))
        throw new Error(`unknown quorum signer: ${JSON.stringify(signerId)}`);
      const publicKey = publicKeys.get(signerId);
      if (publicKey === undefined)
        throw new Error(
          `quorum approveSigned: no public key registered for signer ${JSON.stringify(signerId)}`
        );
      assertValidEvidence(evidence);
      // Buffer extends Uint8Array, so one check covers both shapes.
      if (!(signature instanceof Uint8Array))
        throw new Error(
          "quorum approveSigned: signature must be a Buffer or Uint8Array"
        );
      // The statement is built first so a malformed nonce or scope
      // fails closed here with approvalStatement's own wording,
      // before any crypto runs or any state is touched.
      const statement = approvalStatement(
        signerId,
        statementContext,
        statementScope,
        nonce
      );
      // Single-use nonce (backlog #1418): a consumed nonce is refused
      // before crypto — even while the signer's approval still counts
      // — so a captured (nonce, signature) pair cannot be
      // re-submitted. Checked before the tombstone below: a revoked
      // signature that also carries a spent nonce reports the nonce
      // first.
      const nonceKey =
        nonce === undefined ? undefined : JSON.stringify([signerId, nonce]);
      if (nonceKey !== undefined && consumedNonces.has(nonceKey))
        throw new Error(
          `quorum approveSigned: nonce ${JSON.stringify(nonce)} has already been used`
        );
      // Revoked-signature tombstone (backlog #1418): the digest of a
      // signature removed by revoke() is refused before any crypto
      // runs, so a stale relayer cannot resurrect a withdrawn vote.
      const signatureSha256 = createHash("sha256")
        .update(signature)
        .digest("hex");
      if (revokedSignatures.has(signatureSha256))
        throw new Error(
          `quorum approveSigned: signature for signer ${JSON.stringify(signerId)} was revoked and cannot be replayed`
        );
      let ok = false;
      try {
        ok = verify(null, statement, publicKey, signature);
      } catch {
        ok = false;
      }
      if (!ok)
        throw new Error(
          `quorum signature verification failed for signer ${JSON.stringify(signerId)}`
        );
      // The signature verified: only now is the nonce spent — a
      // failed verification consumes nothing.
      if (nonceKey !== undefined) consumedNonces.add(nonceKey);
      const current = latestBySigner().get(signerId);
      if (current !== undefined && isCounted(current)) {
        // Still counts: upgrade the entry in place — same timestamp,
        // same evidence, now verified. The approval happened when it
        // happened; the signature only proves it later. The digest
        // is recorded so revoke() can tombstone this signature too.
        const idx = log.lastIndexOf(current);
        log[idx] = { ...current, verified: true, signatureSha256 };
        return;
      }
      log.push({
        signerId,
        atMs: resolveNow(),
        ...(evidence !== undefined ? { evidence } : {}),
        verified: true,
        signatureSha256,
      });
    },
    revoke(signerId: string): void {
      if (!signers.has(signerId))
        throw new Error(`unknown quorum signer: ${JSON.stringify(signerId)}`);
      // Expired approvals can be revoked too: any recorded entry counts
      // as "has approved" here, even one that no longer counts toward
      // the threshold. Revoking removes all of the signer's entries.
      if (!log.some((e) => e.signerId === signerId))
        throw new Error(
          `cannot revoke: signer ${JSON.stringify(
            signerId
          )} has not approved`
        );
      // Replay resistance (backlog #1418): tombstone the digest of
      // every signature-verified entry removed, so the same signature
      // cannot be re-presented after the revoke. Plain approve()
      // entries carry no signature and tombstone nothing.
      for (const entry of log)
        if (
          entry.signerId === signerId &&
          entry.signatureSha256 !== undefined
        )
          revokedSignatures.add(entry.signatureSha256);
      for (let i = log.length - 1; i >= 0; i--) {
        const entry = log[i];
        if (entry !== undefined && entry.signerId === signerId)
          log.splice(i, 1);
      }
    },
    hasQuorum(): boolean {
      return countedApprovals().length >= threshold;
    },
    approvalCount(): number {
      return countedApprovals().length;
    },
    remainingApprovals(): number {
      return Math.max(0, threshold - countedApprovals().length);
    },
    approvals(): readonly string[] {
      return countedApprovals().map((e) => e.signerId);
    },
    verifiedApprovalCount(): number {
      return countedApprovals().filter((e) => e.verified === true).length;
    },
    verifiedApprovals(): readonly string[] {
      return countedApprovals()
        .filter((e) => e.verified === true)
        .map((e) => e.signerId);
    },
    approvalLog(): ReadonlyArray<ApprovalLogEntry> {
      return log.map((e) => ({
        signerId: e.signerId,
        at: new Date(e.atMs).toISOString(),
        ...(e.evidence !== undefined ? { evidence: e.evidence } : {}),
        ...(e.verified === true ? { verified: true as const } : {}),
      }));
    },
    snapshot(): QuorumSnapshot {
      return {
        v: 1,
        threshold,
        signers: [...signerList],
        ...(maxAge !== undefined ? { maxApprovalAgeMs: maxAge } : {}),
        approvals: log.map((e) => ({
          signerId: e.signerId,
          at: new Date(e.atMs).toISOString(),
          ...(e.evidence !== undefined ? { evidence: e.evidence } : {}),
          ...(e.verified === true ? { verified: true as const } : {}),
        })),
      };
    },
  };
}

export function createQuorum(config: QuorumConfig): Quorum {
  return buildQuorum(config, []);
}

function isCanonicalIso(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const ms = Date.parse(s);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === s;
}

const QUORUM_SNAPSHOT_FIELDS = new Set([
  "v",
  "threshold",
  "signers",
  "maxApprovalAgeMs",
  "approvals",
]);

/**
 * Structural validation shared by {@link restoreQuorum} and
 * {@link diffQuorumSnapshots} (backlog #1175): the shape bar a
 * {@link QuorumSnapshot} must clear before anything trusts it —
 * a plain object, no unknown top-level field, `v` exactly `1`, a
 * threshold that is an integer ≥ 1 and no larger than the signer
 * count, a non-empty signer list of unique non-empty ids, an
 * optional `maxApprovalAgeMs` that is a positive finite number when
 * present, and an approvals array whose entries are exactly
 * `{ signerId, at }` plus an optional `evidence` and an optional
 * `verified: true`, name a signer from the snapshot's own signer
 * list, carry a canonical-ISO timestamp, carry an `evidence` that
 * is present but not a non-empty string or is longer than
 * {@link MAX_EVIDENCE_LENGTH} characters, carry a `verified` that
 * is present but not `true`, are exact duplicates of an earlier
 * entry (same signer, same timestamp), or are out of record order
 * (timestamps must be non-decreasing). Every problem throws
 * `invalid quorum snapshot: …` with the same wording
 * `restoreQuorum` has always used, so a caller cannot tell the two
 * paths apart by their failures.
 *
 * What this deliberately does NOT check is the config match:
 * whether the threshold / signer set / expiry window equal a given
 * {@link QuorumConfig} — that is `restoreQuorum`'s job, after this
 * returns. A diff compares two snapshots that may have been taken
 * under different configurations (that is the point of diffing
 * them), so it must not demand they match any one config.
 *
 * Returns a detached, sanitized copy: the snapshot's own values in
 * canonical field order, safe to compare or to hand to
 * `buildQuorum` after the config checks.
 */
function validateQuorumSnapshotShape(snapshot: unknown): {
  threshold: number;
  signers: string[];
  maxApprovalAgeMs: number | undefined;
  approvals: ApprovalLogEntry[];
} {
  const fail = (detail: string): never => {
    throw new Error(`invalid quorum snapshot: ${detail}`);
  };
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    Array.isArray(snapshot)
  )
    fail("expected a JSON object");
  const record = snapshot as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!QUORUM_SNAPSHOT_FIELDS.has(key))
      fail(`unknown field ${JSON.stringify(key)}`);
  }
  if (record.v !== 1)
    fail(
      `unsupported snapshot version ${String(record.v)} (expected 1)`
    );
  if (
    typeof record.threshold !== "number" ||
    !Number.isInteger(record.threshold) ||
    record.threshold < 1
  )
    fail(
      `threshold must be an integer ≥ 1, got ${JSON.stringify(record.threshold)}`
    );
  const threshold = record.threshold as number;
  if (!Array.isArray(record.signers))
    fail("signers must be an array of signer ids");
  const snapshotSigners = record.signers as unknown[];
  const snapshotSignerSet = new Set<string>();
  for (const s of snapshotSigners) {
    if (typeof s !== "string" || s.length === 0)
      fail("signers entries must be non-empty strings");
    const signer = s as string;
    if (snapshotSignerSet.has(signer))
      fail(`signer id duplicated: ${JSON.stringify(signer)}`);
    snapshotSignerSet.add(signer);
  }
  if (snapshotSigners.length === 0)
    fail("signers must be a non-empty array of signer ids");
  if (threshold > snapshotSigners.length)
    fail(
      `threshold ${threshold} exceeds signer count ${snapshotSigners.length}`
    );
  let maxApprovalAgeMs: number | undefined;
  if (record.maxApprovalAgeMs !== undefined) {
    if (
      typeof record.maxApprovalAgeMs !== "number" ||
      !Number.isFinite(record.maxApprovalAgeMs) ||
      record.maxApprovalAgeMs <= 0
    )
      fail(
        `maxApprovalAgeMs must be a positive finite number, got ${JSON.stringify(record.maxApprovalAgeMs)}`
      );
    maxApprovalAgeMs = record.maxApprovalAgeMs as number;
  }
  if (!Array.isArray(record.approvals)) fail("approvals must be an array");
  const rawApprovals = record.approvals as unknown[];
  const approvals: ApprovalLogEntry[] = [];
  const seenPairs = new Set<string>();
  let prevMs = -Infinity;
  for (let i = 0; i < rawApprovals.length; i++) {
    const raw = rawApprovals[i];
    const tag = `approvals[${i}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      fail(`${tag} must be an object { signerId, at }`);
    const entry = raw as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (
        key !== "signerId" &&
        key !== "at" &&
        key !== "evidence" &&
        key !== "verified"
      )
        fail(`${tag}: unknown field ${JSON.stringify(key)}`);
    }
    if (typeof entry.signerId !== "string" || entry.signerId.length === 0)
      fail(`${tag}: signerId must be a non-empty string`);
    const signerId = entry.signerId as string;
    if (!snapshotSignerSet.has(signerId))
      fail(`${tag}: unknown signer ${JSON.stringify(signerId)}`);
    if (!isCanonicalIso(entry.at))
      fail(
        `${tag}: at must be canonical ISO-8601, got ${String(entry.at)}`
      );
    const at = entry.at as string;
    const atMs = Date.parse(at);
    let evidence: string | undefined;
    if (entry.evidence !== undefined) {
      if (typeof entry.evidence !== "string" || entry.evidence.length === 0)
        fail(`${tag}: evidence must be a non-empty string`);
      const evidenceString = entry.evidence as string;
      if (evidenceString.length > MAX_EVIDENCE_LENGTH)
        fail(
          `${tag}: evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${evidenceString.length}`
        );
      evidence = evidenceString;
    }
    let verified: boolean | undefined;
    if (entry.verified !== undefined) {
      if (entry.verified !== true)
        fail(`${tag}: verified must be true when present`);
      verified = true;
    }
    const pairKey = `${signerId}\u0000${at}`;
    if (seenPairs.has(pairKey))
      fail(`${tag}: duplicate approval entry for signer ${JSON.stringify(signerId)} at ${at}`);
    seenPairs.add(pairKey);
    if (atMs < prevMs)
      fail(`${tag}: approvals must be in non-decreasing timestamp order`);
    prevMs = atMs;
    approvals.push({
      signerId,
      at,
      ...(evidence !== undefined ? { evidence } : {}),
      ...(verified === true ? { verified: true as const } : {}),
    });
  }
  return {
    threshold,
    signers: [...(snapshotSigners as string[])],
    maxApprovalAgeMs,
    approvals,
  };
}

/**
 * Rebuild a quorum from a {@link QuorumSnapshot} produced by
 * `snapshot()` (typically after a `JSON.parse` of the persisted form),
 * restoring it under `config` — pass the same configuration the
 * snapshot was taken from; the restored quorum keeps counting on
 * `config.now` / `config.maxApprovalAgeMs`.
 *
 * The snapshot is untrusted data and is validated strictly; every
 * problem throws `invalid quorum snapshot: …`:
 *  - not a plain object, an unknown top-level field, or `v` other
 *    than `1`
 *  - `threshold`, the `signers` set, or `maxApprovalAgeMs` differing
 *    from `config` (restoring under a different counting rule would
 *    silently re-interpret approvals collected under another one)
 *  - an approval entry that is not exactly `{ signerId, at }` plus
 *    an optional `evidence` and an optional `verified: true`, names an
 *    unknown signer, carries a non-canonical-ISO timestamp, carries an
 *    `evidence` that is present but not a non-empty string or is
 *    longer than {@link MAX_EVIDENCE_LENGTH} characters, carries a
 *    `verified` that is present but not `true` (a snapshot never
 *    records `verified: false` — unverified entries omit the key),
 *    is an exact duplicate of an earlier entry (same signer, same
 *    timestamp), or is out of record order (timestamps must be
 *    non-decreasing, the same bar this repo's snapshot parsers set)
 *
 * A signer may legitimately appear several times with *different*
 * timestamps (re-approval after expiry appends a fresh entry), so
 * only exact duplicates are rejected. Expiry keeps counting from each
 * entry's original timestamp: restoring never refreshes an approval's
 * age, so an approval that had expired when the snapshot was taken is
 * still expired after the restore.
 *
 * `verified` does not survive this restore (backlog #1419): the
 * snapshot carries no signature, so a `verified: true` flag in it —
 * whether written by `snapshot()` or hand-written by anyone with a
 * text editor — is dropped and every restored approval enters as an
 * unverified claim, exactly as if it had been recorded by plain
 * `approve()`. The count is unchanged (verified and unverified
 * approvals count identically), only the flag is dropped, and a
 * restored entry can re-earn it: `approveSigned()` on a
 * still-counted signer upgrades the entry in place, keeping its
 * original timestamp. The HMAC-signed envelope restore
 * ({@link restoreSignedQuorumSnapshot}) is the one exception — its
 * MAC authenticates the snapshot, so the flags it carries survive.
 * A snapshot taken before this restore and one taken after it
 * therefore diff as one modified entry per verified approval in
 * {@link diffQuorumSnapshots} — the downgrade is visible, not
 * silent.
 *
 * The structural half of this validation lives in
 * {@link validateQuorumSnapshotShape} (shared with
 * {@link diffQuorumSnapshots}); this function adds only the
 * config-match checks on top of it.
 */
export function restoreQuorum(
  config: QuorumConfig,
  snapshot: unknown
): Quorum {
  return restoreQuorumInternal(config, snapshot, false);
}

/**
 * Shared restore body for {@link restoreQuorum} and
 * {@link restoreSignedQuorumSnapshot}. `keepVerified` is true only
 * on the signed path, after the envelope MAC has authenticated the
 * snapshot — the flags there were written by the quorum itself and
 * cannot have been rewritten without the secret. The unsigned path
 * always passes false: a hand-written `verified: true` must never
 * survive (backlog #1419). Not exported: no caller may opt into
 * trusting unverified snapshot data.
 */
function restoreQuorumInternal(
  config: QuorumConfig,
  snapshot: unknown,
  keepVerified: boolean
): Quorum {
  assertValidConfig(config);
  const validated = validateQuorumSnapshotShape(snapshot);
  const fail = (detail: string): never => {
    throw new Error(`invalid quorum snapshot: ${detail}`);
  };
  if (validated.threshold !== config.threshold)
    fail(
      `threshold ${validated.threshold} does not match config threshold ${config.threshold}`
    );
  const configSignerSet = new Set<string>(config.signers);
  const snapshotSignerSet = new Set<string>(validated.signers);
  if (
    snapshotSignerSet.size !== configSignerSet.size ||
    [...snapshotSignerSet].some((s) => !configSignerSet.has(s))
  )
    fail("signers do not match config signers");
  if (validated.maxApprovalAgeMs !== config.maxApprovalAgeMs)
    fail(
      `maxApprovalAgeMs ${String(validated.maxApprovalAgeMs)} does not match config maxApprovalAgeMs ${String(config.maxApprovalAgeMs)}`
    );
  const entries: TimedApproval[] = validated.approvals.map((e) => ({
    signerId: e.signerId,
    atMs: Date.parse(e.at),
    ...(e.evidence !== undefined ? { evidence: e.evidence } : {}),
    ...(keepVerified && e.verified === true
      ? { verified: true as const }
      : {}),
  }));
  return buildQuorum(config, entries);
}

/**
 * Structured difference between two quorum snapshots. Only keys
 * that actually changed are present, except `approvalsChanged`,
 * which is always present as the master switch — so two identical
 * snapshots diff to `{ approvalsChanged: false }`, not to `{}` (the
 * one deliberate departure from {@link EscrowSnapshotDiff}, whose
 * empty object is the identical case there).
 *
 * `approvalsAdded` / `approvalsRemoved` carry detached copies of
 * the entries that moved, in snapshot order; `approvalsModified`
 * carries the `b` version of an entry whose identity is unchanged
 * but whose content moved.
 */
export interface QuorumSnapshotDiff {
  /** Threshold moved (e.g. a 2-of-5 quorum re-chartered to 3-of-5). */
  thresholdChanged?: { from: number; to: number };
  /**
   * Signer set moved (a signer added or removed). Compared as a
   * set: `signers` is config order, not meaning, so a pure
   * reordering is not a change. `from` / `to` keep each snapshot's
   * own order.
   */
  signersChanged?: { from: string[]; to: string[] };
  /**
   * Expiry window moved (set, cleared, or changed value). Absent on
   * either side means "no window", so `undefined` -> a number is a
   * change, not a no-op.
   */
  maxApprovalAgeMsChanged?: {
    from: number | undefined;
    to: number | undefined;
  };
  /** Approval entries present in `b` but not in `a`. */
  approvalsAdded?: ApprovalLogEntry[];
  /** Approval entries present in `a` but not in `b`. */
  approvalsRemoved?: ApprovalLogEntry[];
  /**
   * Entries present in both snapshots under the same identity but
   * with different content. In practice this is the in-place
   * `verified` upgrade: `approveSigned()` on a still-counted
   * approval flips its flag without appending a new entry, so the
   * entry's identity (signer + timestamp) is unchanged while the
   * content moved — reporting it as an add plus a remove would
   * double-count one vote's proof arriving late. The same shape
   * reports the unsigned restore downgrade in the other direction
   * (backlog #1419): a snapshot taken before `restoreQuorum()` and
   * one taken after it differ by exactly one modified entry per
   * verified approval, because the restore drops the flags.
   * The `b` version is reported.
   */
  approvalsModified?: ApprovalLogEntry[];
  /**
   * Master switch: true when any approval moved — added, removed,
   * or modified. Always present, so a caller can branch on this
   * one field without probing the three lists.
   */
  approvalsChanged: boolean;
}

/**
 * Compare two snapshots of a quorum and report what changed
 * between them — the governance-audit question ("who voted since
 * the last snapshot I stored, did the threshold move, was anyone
 * revoked?") without hand-written field compares that disagree
 * about what counts as an approval change.
 *
 * Dimensions compared, and only these: `threshold`, the `signers`
 * set, `maxApprovalAgeMs`, and the approval set. Only `v` is
 * deliberately not reported: the version is schema metadata, not
 * quorum state.
 *
 * An approval's identity is its signer id plus its timestamp
 * (`signerId` + `at`): the audit trail is append-only except for
 * revokes, so identity is stable across snapshots. That makes the
 * three approval cases fall out exactly once each: a fresh approval
 * is one added entry; a revoke removes the signer's entries; an
 * expired signer's re-approval appends a fresh entry while the old
 * one stays in the trail, so it is one added entry, not an
 * add-plus-remove pair; and an in-place `verified` upgrade (same
 * identity, flag flipped) is one modified entry, never an
 * add-plus-remove pair.
 *
 * Both inputs are validated first through the same strict shape
 * bar {@link restoreQuorum} applies (minus the config match — the
 * two snapshots may have been taken under different
 * configurations, that is the point of diffing them): a bad
 * snapshot throws `invalid quorum snapshot: …` instead of being
 * silently compared, and a malformed entry on either side fails
 * the whole diff.
 *
 * Pure: reads both snapshots, never mutates them, and the
 * returned entries are detached copies. This is a comparison, not
 * a lineage check — it does not verify that `b`'s log could have
 * been produced from `a`'s by legal approve/revoke steps (a quorum
 * log legitimately shrinks on revoke, so there is no append-only
 * invariant to enforce the way
 * {@link diffEscrowSnapshots} enforces one for escrow history);
 * run a snapshot through `restoreQuorum` when the input itself is
 * untrusted.
 *
 *   const before = quorum.snapshot();
 *   quorum.approve("dao-3");
 *   diffQuorumSnapshots(before, quorum.snapshot());
 *   // { approvalsAdded: [{ signerId: "dao-3", at: "…" }],
 *   //   approvalsChanged: true }
 */
export function diffQuorumSnapshots(
  a: QuorumSnapshot,
  b: QuorumSnapshot,
): QuorumSnapshotDiff {
  const va = validateQuorumSnapshotShape(a);
  const vb = validateQuorumSnapshotShape(b);
  const diff: QuorumSnapshotDiff = { approvalsChanged: false };
  if (va.threshold !== vb.threshold) {
    diff.thresholdChanged = { from: va.threshold, to: vb.threshold };
  }
  const signerKey = (signers: readonly string[]): string =>
    JSON.stringify([...new Set(signers)].sort());
  if (signerKey(va.signers) !== signerKey(vb.signers)) {
    diff.signersChanged = { from: [...va.signers], to: [...vb.signers] };
  }
  if (va.maxApprovalAgeMs !== vb.maxApprovalAgeMs) {
    diff.maxApprovalAgeMsChanged = {
      from: va.maxApprovalAgeMs,
      to: vb.maxApprovalAgeMs,
    };
  }
  // Approval identity is signer + timestamp; content is the whole
  // entry (evidence / verified). Same identity with different
  // content is a modification, never an add-plus-remove pair.
  const approvalKey = (e: ApprovalLogEntry): string =>
    `${e.signerId}\u0000${e.at}`;
  const sameEntry = (x: ApprovalLogEntry, y: ApprovalLogEntry): boolean =>
    x.signerId === y.signerId &&
    x.at === y.at &&
    x.evidence === y.evidence &&
    x.verified === y.verified;
  const aByKey = new Map(va.approvals.map((e) => [approvalKey(e), e]));
  const bByKey = new Map(vb.approvals.map((e) => [approvalKey(e), e]));
  const added: ApprovalLogEntry[] = [];
  const removed: ApprovalLogEntry[] = [];
  const modified: ApprovalLogEntry[] = [];
  for (const [key, entry] of bByKey) {
    const before = aByKey.get(key);
    if (before === undefined) added.push({ ...entry });
    else if (!sameEntry(before, entry)) modified.push({ ...entry });
  }
  for (const [key, entry] of aByKey) {
    if (!bByKey.has(key)) removed.push({ ...entry });
  }
  if (added.length > 0) diff.approvalsAdded = added;
  if (removed.length > 0) diff.approvalsRemoved = removed;
  if (modified.length > 0) diff.approvalsModified = modified;
  diff.approvalsChanged =
    added.length > 0 || removed.length > 0 || modified.length > 0;
  return diff;
}

/**
 * Integrity-protected form of a {@link QuorumSnapshot}, produced by
 * {@link exportSignedQuorumSnapshot} and consumed by
 * {@link restoreSignedQuorumSnapshot} (see those functions for the
 * exact contract). Same envelope shape as the sibling
 * `EscrowSignedSnapshotEnvelope` (backlog #1017), the
 * `SettlementEventDedupe` / `SettlementWebhookOutbox` signed
 * snapshots, and the rfc9421 `ReplayCache` signed snapshot.
 *
 * - `v`: envelope format version. Only `1` exists; restore rejects
 *   any other value (including a missing `v`) instead of guessing.
 * - `snapshot`: the wrapped {@link QuorumSnapshot}, exactly as
 *   `Quorum.snapshot()` produces it.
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
 * Why this exists: the plain snapshot carries the full approval
 * audit trail, including the `verified: true` flags recorded by
 * `approveSigned()`, and nothing in it is authenticated — a
 * rewritten persisted snapshot could flip an unverified claim to
 * "verified", invent approvals, or drop a revocation, and the
 * unsigned {@link restoreQuorum} would still accept the invented
 * approval as an unverified claim as long as the shape is valid
 * (a flipped `verified` flag no longer survives an unsigned restore
 * — backlog #1419 — but the approval itself still counts).
 * The envelope MAC covers the whole snapshot, so any such rewrite
 * fails closed at restore.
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
 * envelope does not. The envelope secret need not equal any
 * `auditKey` or webhook secret (they protect different things and
 * are managed independently).
 */
export interface QuorumSignedSnapshotEnvelope {
  v: 1;
  snapshot: QuorumSnapshot;
  expiresAt?: string;
  mac: string;
}

/**
 * Options for {@link exportSignedQuorumSnapshot} (backlog #1137):
 * an optional expiry for the envelope. Exactly one of `expiresAt` /
 * `maxAgeMs` may be set; `now` is only used with `maxAgeMs`. The
 * resolved timestamp is written into the envelope and covered by
 * its MAC, so it cannot be extended without the secret. An envelope
 * exported with neither option never expires. Unknown option keys
 * fail closed (backlog #1284): a typo'd `expiry` is reported as
 * itself instead of silently producing a never-expiring envelope.
 */
export interface QuorumExportSignedSnapshotOptions {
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
 * Options for {@link restoreSignedQuorumSnapshot}: the clock used
 * for the envelope-expiry check. Unknown option keys fail closed
 * (backlog #1281): a typo'd clock used to fall back to `Date.now()`
 * silently, so the expiry check ran on wall-clock instead of the
 * injected clock.
 */
export interface QuorumRestoreSignedSnapshotOptions {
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

/**
 * Canonical JSON for snapshot signing (backlog #1137): object keys
 * sorted recursively, array order preserved, primitives via
 * `JSON.stringify`. A non-JSON value (notably `undefined`, which
 * `JSON.stringify` would silently drop) throws instead of being
 * silently normalized — a MAC computed over a silently altered
 * document would be worse than no MAC. Same semantics as the
 * sibling `Escrow` helper and the rfc9421 `ReplayCache` signed
 * snapshot's canonical form.
 */
function canonicalJsonForQuorumSignedSnapshot(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(
        "Quorum: cannot canonicalize a non-finite number for snapshot signing",
      );
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJsonForQuorumSignedSnapshot(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJsonForQuorumSignedSnapshot(record[key])}`,
      )
      .join(",")}}`;
  }
  throw new Error(
    `Quorum: cannot canonicalize a non-JSON value of type ${typeof value} for snapshot signing`,
  );
}

/**
 * Validate a signed-snapshot secret and return its bytes. A secret
 * is a non-empty string (UTF-8) or a non-empty `Buffer` — the same
 * input shapes as the sibling `Escrow` helper, and deliberately
 * without a length floor: this MAC is integrity protection for a
 * persisted snapshot, and the contract rejects only an empty secret,
 * so a shorter caller secret is the caller's risk to take (use a
 * long random secret; the envelope never records how long it was).
 * An empty or wrongly typed secret is a caller-configuration error,
 * thrown before any quorum state is touched.
 */
function quorumSignedSnapshotSecretBytes(secret: unknown): Buffer {
  if (typeof secret === "string") {
    if (secret.length === 0)
      throw new Error(
        "Quorum: signed snapshot secret must not be empty",
      );
    return Buffer.from(secret, "utf8");
  }
  if (Buffer.isBuffer(secret)) {
    if (secret.length === 0)
      throw new Error(
        "Quorum: signed snapshot secret must not be empty",
      );
    return secret;
  }
  throw new Error(
    `Quorum: signed snapshot secret must be a non-empty string or Buffer, got ${typeof secret}`,
  );
}

/**
 * Resolve the `expiresAt` for a signed quorum snapshot export from
 * `QuorumExportSignedSnapshotOptions` (backlog #1137):
 * `expiresAt` must already be a canonical ISO-8601 UTC string,
 * `maxAgeMs` must be a positive finite number and is resolved
 * against `now` (default `Date.now()`), the two are mutually
 * exclusive, and `now` without `maxAgeMs` is a configuration error.
 * Returns `undefined` when the caller set neither (no expiry).
 * Mirrors the sibling `Escrow` resolver, same wording, same bar.
 *
 * Unknown option keys fail closed (backlog #1284): a typo'd
 * `expiry` used to be silently dropped, so the caller believed
 * the envelope expired in 2099 while it actually never expired.
 * The scan runs before any field is read, so a typo is reported
 * as itself.
 */
function resolveQuorumSignedSnapshotExpiresAt(
  opts: QuorumExportSignedSnapshotOptions | undefined,
): string | undefined {
  if (opts === undefined) return undefined;
  if (typeof opts !== "object" || opts === null || Array.isArray(opts))
    throw new Error(
      "Quorum: exportSignedQuorumSnapshot options must be an object",
    );
  for (const key of Object.keys(opts)) {
    if (!QUORUM_SIGNED_SNAPSHOT_EXPORT_OPTION_FIELDS.has(key)) {
      throw new Error(
        `Quorum: exportSignedQuorumSnapshot: unknown option "${key}"`,
      );
    }
  }
  const { expiresAt, maxAgeMs, now } = opts;
  if (expiresAt !== undefined && maxAgeMs !== undefined)
    throw new Error(
      "Quorum: exportSignedQuorumSnapshot options must not combine expiresAt and maxAgeMs",
    );
  if (now !== undefined && maxAgeMs === undefined)
    throw new Error(
      "Quorum: exportSignedQuorumSnapshot option now is only used with maxAgeMs",
    );
  if (
    now !== undefined &&
    (typeof now !== "number" || !Number.isFinite(now))
  )
    throw new Error(
      "Quorum: exportSignedQuorumSnapshot option now must be a finite number of milliseconds since the epoch",
    );
  if (expiresAt !== undefined) {
    if (!isCanonicalIso(expiresAt))
      throw new Error(
        "Quorum: exportSignedQuorumSnapshot option expiresAt must be a canonical ISO-8601 UTC timestamp string",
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
        "Quorum: exportSignedQuorumSnapshot option maxAgeMs must be a positive finite number",
      );
    return new Date((now ?? Date.now()) + maxAgeMs).toISOString();
  }
  return undefined;
}

/**
 * HMAC-SHA256 (hex) over the canonical JSON of a quorum snapshot —
 * or, when `expiresAt` is present, over the canonical JSON of
 * `{ expiresAt, snapshot }`, so the expiry timestamp is inside the
 * MAC coverage and cannot be extended without the secret. Envelopes
 * without `expiresAt` MAC exactly as before, so envelopes exported
 * before this field existed still verify.
 */
function computeQuorumSignedSnapshotMac(
  snapshot: QuorumSnapshot,
  secretBytes: Buffer,
  expiresAt?: string,
): string {
  const macInput =
    expiresAt === undefined ? snapshot : { expiresAt, snapshot };
  return createHmac("sha256", secretBytes)
    .update(canonicalJsonForQuorumSignedSnapshot(macInput), "utf8")
    .digest("hex");
}

/**
 * Compare two hex digests in constant time. `timingSafeEqual` throws
 * on length mismatch, and `Buffer.from(x, "hex")` silently drops
 * non-hex characters, so both guards are applied explicitly: non-hex
 * input, an odd-length digest, or a length mismatch is simply
 * `false`, never a throw — a forged digest shape must fail
 * verification, not crash the caller. Same helper as the sibling
 * `Escrow` one, quorum-scoped.
 */
function constantTimeHexEqual(
  expected: string,
  actual: string | undefined,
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
 * Export a quorum's snapshot wrapped in an HMAC-signed envelope
 * (see {@link QuorumSignedSnapshotEnvelope}):
 * `{ v: 1, snapshot, mac }` where `mac` is HMAC-SHA256 over the
 * canonical JSON of the snapshot under `secret`. Persist the
 * envelope (plain JSON) before a restart and restore it with
 * {@link restoreSignedQuorumSnapshot} — a process that restarts
 * keeps its collected approvals, including which were
 * signature-verified, and anyone who rewrites the persisted file
 * without the secret is caught at restore instead of silently
 * forging a `verified: true` approval or inventing votes.
 *
 * The secret is never written into the envelope, and the envelope
 * is integrity protection only, not encryption: the snapshot
 * contents are plain JSON, so the secret must be kept where the
 * snapshot writer keeps its other signing-side secrets. An empty
 * secret is a caller-configuration error. The unsigned `snapshot()`
 * path is unchanged: this envelope is opt-in, and a caller that
 * never signs keeps the old trusted-configuration semantics.
 *
 * A `quorum` that is not a quorum-shaped object is rejected with a
 * named error before the secret is checked, so a mistyped argument
 * is reported as itself instead of dying as a bare `TypeError`
 * from the `snapshot()` call. Only the `snapshot()` method this
 * function actually calls is required, so a duck-typed quorum
 * still exports (backlog #1395, same duck-type trade-off as
 * `dispatchArbitration`).
 *
 * `opts` optionally bounds the envelope's life
 * (see {@link QuorumExportSignedSnapshotOptions}): `expiresAt` (an
 * absolute canonical ISO-8601 UTC timestamp) or `maxAgeMs`
 * (relative to `opts.now`, default `Date.now()`). The timestamp
 * is written into the envelope and covered by the MAC, so it
 * cannot be extended without the secret; an envelope exported
 * with neither option never expires, exactly as before.
 */
export function exportSignedQuorumSnapshot(
  quorum: Quorum,
  secret: string | Buffer,
  opts?: QuorumExportSignedSnapshotOptions,
): QuorumSignedSnapshotEnvelope {
  if (
    quorum === null ||
    typeof quorum !== "object" ||
    typeof quorum.snapshot !== "function"
  ) {
    throw new Error(
      `Quorum: exportSignedQuorumSnapshot: quorum must be a Quorum, got ${quorum === null ? "null" : typeof quorum}`,
    );
  }
  const secretBytes = quorumSignedSnapshotSecretBytes(secret);
  const snapshot = quorum.snapshot();
  const expiresAt = resolveQuorumSignedSnapshotExpiresAt(opts);
  const mac = computeQuorumSignedSnapshotMac(snapshot, secretBytes, expiresAt);
  return expiresAt === undefined
    ? { v: 1, snapshot, mac }
    : { v: 1, snapshot, expiresAt, mac };
}

/**
 * Rebuild a quorum from a signed envelope produced by
 * {@link exportSignedQuorumSnapshot} (typically after a
 * `JSON.parse` of the persisted form), under `config` — pass the
 * same configuration the snapshot was taken from; the strict
 * config-match validation of {@link restoreQuorum} still applies
 * after the MAC check.
 *
 * Restore is fail-closed, with authenticity checked first: an
 * envelope with an unknown field (including a smuggled `secret`),
 * a version other than `1`, a malformed `mac`, or a MAC that does
 * not match the snapshot under `secret` throws a descriptive
 * configuration `Error` and no quorum is produced — a tampered
 * approval entry (including a flipped `verified` flag), a tampered
 * threshold/signer list, or a wrong secret all fail here, before
 * any snapshot parsing, so a tampered envelope can never partially
 * install. A MAC-valid envelope whose snapshot is itself malformed
 * then fails through the same strict snapshot validation as
 * {@link restoreQuorum}, again with no quorum produced. The MAC
 * comparison is constant-time over equal-length hex digests; a
 * wrong-length `mac` is rejected as malformed before comparison.
 *
 * When the envelope carries `expiresAt`, restore additionally
 * checks it after the MAC — so a tampered timestamp fails as a
 * MAC mismatch first, never as an expiry — and before any
 * snapshot parsing: the envelope is expired only when
 * `now > Date.parse(expiresAt)`, so restoring at exactly
 * `expiresAt` still succeeds, and an expired envelope throws a
 * descriptive `Error` with no quorum produced. `opts.now`
 * (milliseconds since the epoch, default `Date.now()`) injects
 * the clock for deterministic tests. An envelope without
 * `expiresAt` never expires.
 *
 * The unsigned `restoreQuorum()` and this signed restore do not
 * accept each other's input: an unsigned snapshot has no `mac`
 * (and fields where the envelope expects `snapshot`), and a signed
 * envelope has fields the unsigned path rejects — so a caller
 * cannot silently downgrade a signed restore to the
 * trusted-configuration path.
 */
export function restoreSignedQuorumSnapshot(
  config: QuorumConfig,
  envelope: unknown,
  secret: string | Buffer,
  opts?: QuorumRestoreSignedSnapshotOptions,
): Quorum {
  // Unknown restore options fail closed (#1281): `now` is the only
  // legal key, and a typo'd clock used to fall back to `Date.now()`
  // silently — the expiry check then ran on wall-clock instead of the
  // injected clock. Checked before any field is consumed.
  if (opts !== undefined) {
    if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
      throw new Error(
        "Quorum: invalid signed snapshot envelope: restore options must be an object",
      );
    }
    for (const key of Object.keys(opts)) {
      if (key !== "now") {
        throw new Error(
          `Quorum: invalid signed snapshot envelope: unknown option "${key}"`,
        );
      }
    }
  }
  const secretBytes = quorumSignedSnapshotSecretBytes(secret);
  const fail = (detail: string): never => {
    throw new Error(
      `Quorum: invalid signed snapshot envelope: ${detail}`,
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
      "Quorum: invalid signed snapshot envelope: mac must be a 64-character lowercase hex HMAC-SHA256 digest",
    );
  const snapshot = record.snapshot;
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    Array.isArray(snapshot)
  )
    fail('"snapshot" must be an object');
  const expectedMac = computeQuorumSignedSnapshotMac(
    snapshot as QuorumSnapshot,
    secretBytes,
    expiresAt,
  );
  if (!constantTimeHexEqual(expectedMac, mac))
    throw new Error(
      "Quorum: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong",
    );
  // MAC verified — now the expiry check, then the same strict
  // structural validation as restoreQuorum(). The flags survive
  // here (and only here): the MAC proves this snapshot was written
  // by the quorum itself, so a `verified: true` in it was recorded
  // by a real approveSigned() — unlike the unsigned path, which
  // drops the flags because its input carries no such proof
  // (backlog #1419).
  if (expiresAt !== undefined) {
    const now = opts?.now ?? Date.now();
    if (typeof now !== "number" || !Number.isFinite(now))
      throw new Error(
        "Quorum: invalid signed snapshot envelope: restore option now must be a finite number of milliseconds since the epoch",
      );
    if (now > Date.parse(expiresAt))
      throw new Error(
        `Quorum: signed snapshot envelope expired at ${expiresAt}`,
      );
  }
  return restoreQuorumInternal(config, snapshot, true);
}
