# Security policy and trust boundaries

> This is a demo/state-machine library, not a production payment system.
> Every claim below is verifiable against the source in `src/`.

## Scope

`escrow-state-machine-ts` models the rules of an off-chain milestone escrow:
state transitions, fee math, settlement reporting, quorum counting, and
webhook signing. It holds no real money, runs no on-chain code, and its
cryptography is HMAC (webhook signatures, and the optional keyed audit
hash chain described below) plus Ed25519 for opt-in signed quorum
approvals (`approveSigned()`) and opt-in webhook signing/verification
(`buildSettlementWebhook` / `verifySettlementWebhook` with a
`signingKey` / `publicKey` or `keyResolver`, backlog #1567).

## Trust model

### Caller-trust decisions (NOT enforced by this library)

- **`quorum.approve()` records caller-trust approvals.** `src/quorum.ts`
  stores signer id strings; plain `approve()` performs no signature
  verification, no key management, and no DAO governance. Calling
  `approve("dao-3")` is only as trustworthy as the caller who says
  "dao-3 approved". The optional `maxApprovalAgeMs` expiry window only
  bounds how long a recorded approval *counts* (the audit log keeps
  expired entries); it does not authenticate the approval itself.
  A misspelled config key cannot silently disable that window or the
  threshold: `createQuorum` / `restoreQuorum` reject unknown
  `QuorumConfig` fields (`quorum: unknown option "<key>"`) before any
  field is read, so a typo'd `maxApprovalAge` cannot leave approvals
  permanently valid and a typo'd `threshhold` cannot leave the
  threshold at 1; `restoreSignedQuorumSnapshot` likewise rejects
  unknown restore options (only `now` is legal) instead of falling
  back to wall-clock.
  Opt-in verification exists: `approveSigned()` verifies an Ed25519
  signature over the canonical statement
  `escrow-quorum:approve:<signerId>` against a public key registered
  in `QuorumConfig.signerPublicKeys` (non-Ed25519/private keys are
  rejected at construction), marks the log entry `verified: true`,
  and throws without recording anything on failure. The statement
  binds the signer id only — not an escrow or outcome — so a signature
  is meaningful only inside the quorum it was collected for; use one
  quorum per arbitration. Without a `statementContext` (or a
  `statementScope`) the same signature verifies in every quorum that
  registers the same signer key, so one captured vote can count
  toward — and dispatch — two different escrows. Recommendation:
  configure a unique `statementContext` per escrow (the escrow id is
  the natural value) whenever the same signer keys vote in more than
  one arbitration. `test/quorumNoContextCrossEscrowReuse.test.ts`
  pins both sides: the reuse under the default configuration, and
  the binding once distinct contexts are set. An unsigned `restoreQuorum()` drops the
  recorded `verified` flags — the snapshot carries no signature to
  re-verify, so every restored approval is an unverified claim until
  a fresh `approveSigned()` re-earns the flag; only the HMAC-signed
  envelope restore keeps them, because its MAC authenticates the
  snapshot.
  When the snapshot crosses an untrusted boundary, wrap it in the
  HMAC-signed envelope (`exportSignedQuorumSnapshot` /
  `restoreSignedQuorumSnapshot`, same shape as the escrow envelope):
  the MAC covers the whole snapshot, so a forged `verified` flag or
  an invented approval fails closed at restore; the envelope may also
  carry an `expiresAt` covered by the MAC, and the secret is never
  written into the envelope — integrity protection only, not
  encryption.
  Quorum approval `evidence` is capped at 32,768 characters (the
  same `MAX_EVIDENCE_LENGTH` ceiling as escrow history evidence),
  enforced at `approve()`, `approveSigned()`, and snapshot restore,
  so an oversized reference can neither be recorded live nor smuggled
  in through a rehydrated snapshot; signer ids are capped at 256
  characters (`MAX_ACTOR_LENGTH`) because they are written verbatim
  into the approval log and snapshots. Both caps reject outright,
  never truncate.
  `src/arbitration.ts` wires the *count* to `dispatchArbitration` (it refuses
  to dispatch below threshold and records `quorum <approvals>/<threshold> [signer, …]`
  in the audit note — the counted signers, approval-time order, expired approvals
  excluded — but it does not make the approvals cryptographic —
  see the honesty note in its header comment. Opt in to a verified-only
  gate with `dispatchArbitration(..., { requireVerifiedApprovals: true })`:
  the threshold is re-counted from `verifiedApprovalCount()` /
  `verifiedApprovals()` (same expiry semantics as `hasQuorum()`), a short
  verified count throws
  `arbitration requires quorum: <verified>/<threshold> verified approvals`
  and leaves the escrow untouched, and the audit note records the verified
  count and verified signers only — a plain claim never appears in it.
  The gate proves the signers held their keys: signature authenticity,
  not arbitration fairness — a verified vote says nothing about whether
  the outcome is just, and a quorum restored from an unsigned snapshot
  reads 0 verified votes until its signers re-earn the flag with a fresh
  `approveSigned()`. A duck-typed quorum without the verified views fails
  closed under the option instead of being trusted on its plain count.
- **Split amounts are caller-asserted, not quorum-endorsed.**
  `QuorumStatementScope` binds only the escrow id and the outcome
  (`"split"`) — it has no amount field — so a quorum scoped to a split
  endorses the *outcome* "split" and never a particular division: the
  same 5/9 vote that dispatches a 70/30 split dispatches a 99/1 split.
  `dispatchArbitration(..., { split })` forwards `opts.split` verbatim
  to the dispatch (`src/arbitration.ts`); the dispatch only checks that
  the two shares sum exactly to the still-locked balance. A caller with
  dispatch rights can therefore take a quorum that voted "split" and
  settle 99/1 — the vote says the arbitrators chose a split, not that
  they chose *this* split. `buildSettlementReport` likewise trusts the
  `splitCents` recorded on the `ARBITRATE_SPLIT` entry: its sum check
  is an arithmetic guardrail (the legs must add up to the locked
  remainder), not an endorsement of the division. Obtain the division
  from the arbitration decision record out of band before dispatching,
  and never read a balanced report as approval of the split.
  `test/splitAmountsCallerAsserted.test.ts` pins both sides: a
  split-scoped quorum dispatches 99/1 and 1/99 alike, and the report
  accepts any legs that sum to the locked remainder.
- **`VERIFY_PASS` is a caller trust decision.** Dispatching it verifies no
  oracle signatures, zero-knowledge proofs, or TEE attestations
  (README FAQ: "Where is that here?" — it isn't, deliberately).
  The opt-in `requireVerifyEvidence` constructor flag only requires a
  non-empty `evidence` reference on the audit entry; the library records
  the caller's claim, it does not check it.
- **Webhook secret distribution is the caller's responsibility.**
  `src/webhooks.ts` documents this in its header comment and the README
  repeats it: whoever holds the secret can forge `sha256=<hex>` signatures.
  This library does not generate, store, or distribute secrets — store the
  secret like any other API credential. The same holds for the opt-in
  Ed25519 path (backlog #1567): the sender keeps the private key and
  publishes the public key (or its `keyId` → public-key mapping) out of
  band — a public key is not a secret, but a receiver that resolves keys
  from an untrusted directory can be pointed at an attacker's key, so the
  mapping itself must come from a source the receiver trusts. What the library *does* offer is
  rotation support on the verify side: `verifySettlementWebhook` accepts a
  `{ secrets: [...] }` candidate set, so during the caller's own rotation
  window signatures made with either the old or the new secret verify
  (any-match wins, all-mismatch fails closed). The rotation schedule itself
  stays entirely with the caller.
- **The RBAC actor is a caller assertion, NOT identity.**
  `EscrowOptions.rolePolicy` maps events to allowed actor names and
  `dispatch(..., { actor })` checks the supplied string against that
  allowlist — but the caller *asserts* the actor string and nothing
  verifies who the caller is. Anyone who can call `dispatch` can
  claim to be `"treasury"`. The policy guarantees only that
  dispatches violating the *declared* allowlist do not happen and
  that the audit trail records the actor string it was given (the
  actor is covered by the entry's hash chain). Real identity
  authentication — sessions, signatures, verified credentials —
  remains entirely the caller's responsibility.
- **Receiver-side trust.** `buildSettlementWebhook` derives every payload
  field from the audit-backed `SettlementReport` (nothing is invented),
  but the receiver must verify the signature over the raw body bytes;
  an unverified receiver is trusting the network, not the escrow.

### Enforced by the library (verifiable in `src/`)

- **Money boundary checks.** `assertNonNegativeMoney` (`src/stateMachine.ts`)
  rejects non-number, non-finite, and negative amounts with a descriptive
  error at the `dispatch("FUND", …)` boundary; `calculateDeposit` and
  `settleRelease` apply the same finite/non-negative checks to their inputs.
  Illegal money fails fast instead of silently poisoning downstream
  accounting.
- **Webhook verification is constant-time and fail-closed.**
  `verifySettlementWebhook` compares HMAC signatures with
  `timingSafeEqual`; malformed signatures (anything matching neither
  `sha256=<64 hex>` nor `ed25519=<base64>`, or an `ed25519=` value that
  does not decode to exactly 64 bytes) return `false` rather than
  throwing, so hostile input cannot turn verification into an
  unhandled exception. Verify over the raw body bytes — the object overload
  re-stringifies with a fixed key order for in-process convenience, but raw
  bytes are the transport-safe path (documented in `src/webhooks.ts`).
  Configuration errors still throw rather than silently passing: an empty
  `secrets` array (or an empty secret inside it) throws
  `cannot verify settlement webhook: …`, as does a caller-supplied
  `publicKey` that is not an Ed25519 public key. A bad `keyResolver`
  return, by contrast, fails closed as `false` — the resolver is
  untrusted input, not caller configuration. Opt-in key-id pinning
  (backlog #1619): pass `{ expectedKeyId }` to pin the one signing
  key the receiver accepts on the Ed25519 path — after the signature
  matches, a `keyId` that differs from the pin (or a missing one)
  returns `false`, so a sender holding two registered keys cannot
  have either one accepted; the pin compares the observed header
  value, not the key the resolver returned. The HMAC path has no
  key id to bind and is unaffected.
  **Signatures don't expire on their own:** without the opt-in
  `maxAgeMs`, a legitimately-signed payload from a year ago still verifies.
  Pass `VerifyWebhookOptions.maxAgeMs` to fail-closed reject payloads older
  than the window (signature is checked first; an unparseable `at` returns
  `false`). Future timestamps are not bounded by `maxAgeMs` alone — pass
  the companion opt-in `VerifyWebhookOptions.maxFutureSkewMs` to also
  fail-closed reject payloads whose `at` lies further in the future than
  the tolerated clock skew (same inclusive boundary, same
  signature-first order); together the two form a two-sided freshness
  window. With neither set, verification is signature-only.
- **Settlement never runs on uncorroborated amounts.**
  `depositAmountFromHistory` (`src/settlementReport.ts`) throws
  `settlement requires a FUND amount` when the audit history has no FUND
  event or any FUND lacks an `amount` — undefined/NaN never silently poisons
  the settlement math. `buildSettlementReport` additionally cross-checks the
  caller-supplied deposit against the audit-history total.
- **Event-level RBAC allowlist (when a policy is set).**
  `Escrow` constructed with `rolePolicy` rejects a dispatch of a
  listed event whose `actor` is missing or not in the allowlist with
  `actor not authorized for …`, before any transition — no history
  is appended and no idempotency key is consumed. Events the policy
  does not list are unrestricted, and an escrow with no policy skips
  the check entirely. Invalid policies throw at construction
  (`invalid option: rolePolicy …`). This enforces the *declared*
  allowlist only; it does not authenticate the actor (see the
  caller-trust section above).
- **Audit-attribution gate (when `requireActor: true`).**
  `Escrow` constructed with `requireActor` rejects any dispatch
  without an `actor` with `actor required: …`, after the
  transition/RBAC/amount-cap checks and before any append — no
  history is appended and no idempotency key is consumed. A listed
  event without an actor reports the RBAC error first (that check
  runs earlier), so this gate only speaks for events the policy
  does not list. The switch IS part of `toJSON()`/`fromJSON()`
  snapshots (`requireActor`, written only when true): a restored
  escrow keeps enforcing it unless
  `Escrow.fromJSON(snapshot, { requireActor: false })` explicitly
  overrides it, and a tampered gate in a stored snapshot is
  rejected. A bare history carries no gate, so `fromHistory` still
  needs the option re-supplied. Like the policy, it does not
  authenticate the actor — it only guarantees the audit trail names one.
- **Settlement-reference gate (when `requireSettlementRef: true`).**
  `Escrow` constructed with `requireSettlementRef` rejects a RELEASE
  without a `settlementRef` with `settlement reference required: …`,
  after the transition/RBAC/amount-cap checks (after the
  `requireActor` gate) and before any append — no history is
  appended and no idempotency key is consumed. Other events are
  unaffected, and the default (gate off) keeps a reference-free
  RELEASE legal. The switch IS part of `toJSON()`/`fromJSON()`
  snapshots (`requireSettlementRef`, written only when true): a
  restored escrow keeps enforcing it unless an explicit
  `Escrow.fromJSON(snapshot, { requireSettlementRef: false })`
  overrides it, and a tampered gate in a stored snapshot is
  rejected. A bare history carries no gate, so `fromHistory` still
  needs the option re-supplied. Like the evidence gate, it does not
  verify the external settlement — it only guarantees the audit trail
  names the transfer.
- **Refund-reference gate (when `requireRefundRef: true`).**
  `Escrow` constructed with `requireRefundRef` rejects an
  ARBITRATE_REFUND without a `refundRef` with
  `refund reference required: …`, after the transition/RBAC/amount-cap
  checks (after the `requireActor` and `requireSettlementRef` gates)
  and before any append — no history is appended and no idempotency
  key is consumed. Other events are unaffected, and the default (gate
  off) keeps a reference-free ARBITRATE_REFUND legal. The switch IS
  part of `toJSON()`/`fromJSON()` snapshots (`requireRefundRef`,
  written only when true): a restored escrow keeps enforcing it
  unless an explicit `Escrow.fromJSON(snapshot, { requireRefundRef: false })`
  overrides it, and a tampered gate in a stored snapshot is
  rejected. A bare history carries no gate, so `fromHistory` still
  needs the option re-supplied. Like the settlement gate, it does not
  verify the external refund — it only guarantees the audit trail
  names the transfer.
- **Per-state visit budget (when `maxVisitsByState` is set).**
  `Escrow` constructed with a per-state visit budget rejects a dispatch
  whose target state already used its budget with
  `state visit budget exhausted: …`, after the transition/RBAC/amount-cap
  checks and before any append — no history is appended and no
  idempotency key is consumed. The count is derived from the append-only
  history (1 for the initial state plus 1 per entry landing there), so a
  restored escrow resumes with the exact count the live escrow had, and
  the budget IS part of `toJSON()`/`fromJSON()` snapshots
  (`maxVisitsByState`, written only when non-empty; a tampered budget in
  a stored snapshot is rejected). A bare history carries no budget, so
  `fromHistory` still needs the option re-supplied. Honest limit: the
  budget caps re-entry into a state, not total history length — an
  escrow can still grow a long history by walking distinct states and
  events the budget does not list — and it is opt-in: without it the
  milestone loop (`FUNDED → SUBMIT_MILESTONE → MILESTONE_SUBMITTED →
  PARTIAL_RELEASE → FUNDED`) is unbounded by design.
- **Optimistic-concurrency guard (when `expectedSeq` is passed).**
  `dispatch` rejects a caller whose `expectedSeq` no longer equals the
  current history length with `dispatch conflict: …`, before any
  other check and with no side effects (no append, no idempotency
  key consumed, no listener notified) — two writers racing off the
  same snapshot cannot both advance the escrow in-process. It is
  not a distributed lock: separate processes hold separate histories
  and still need store-level compare-and-swap.
- **Strict snapshot validation.** `Escrow.fromJSON` runs
  `parseEscrowSnapshot` on untrusted input: non-empty id, seq from 1 with no
  gaps, continuous from/to chain starting at CREATED, canonical ISO-8601
  non-decreasing timestamps, `amount` only on FUND and PARTIAL_RELEASE
  entries (a `PARTIAL_RELEASE` amount must also be greater than zero and
  no larger than the still-locked balance), string-only
  notes, `actor` (when present) a non-empty string, `rolePolicy`
  (when present) a valid allowlist of known events, and
  `idempotencyKeys` (when present) an array of non-empty
  strings. Anything else throws `invalid snapshot: …`. The per-state
  visit budget (`maxVisitsByState`, when present) must map known states
  to positive integers, and is validated strictly but never consulted
  against the stored history — it governs future dispatches only.
- **Delivery fail-fast.** `deliverSettlementWebhook` rejects invalid URLs,
  non-http(s) protocols, and bad retry/timeout options before any request,
  and never retries 3xx/4xx other than 429 (the request itself is at fault);
  only 429/5xx/network errors get retries, with a 429 `Retry-After` hint
  honored over the exponential backoff — the hint is clamped to
  `maxRetryDelayMs` (default 60s), so a runaway value cannot park the
  delivery promise for longer than the cap. Option typos fail closed on
  the delivery side too: the single-delivery options and the fan-out
  call-level options are scanned against their known keys before any
  other validation or request, and an unknown key throws naming the
  key — a typo'd `timeouMs` or `maxEndpoint` is reported as itself
  instead of silently running with the default timeout or dropping
  the fan-out cap; a typo'd per-endpoint override fails only that
  endpoint (`{ ok: false, attempts: 0 }`, no request made). **Plaintext transport is
  refused by default:** an `http:` endpoint URL throws before any request
  unless the caller explicitly passes `allowInsecureHttp: true` — the
  signed payload plus the `X-Signature` header are replayable over the
  clear, so plaintext delivery is a real replay threat. Honest limit: the
  refusal only blocks plaintext; it does not validate certificates or
  pin TLS.

## Money precision (known limitation)

All amounts use cents rounding (`round2`: `Math.round(n * 100) / 100` in
`src/settlement.ts` and `src/feeCalculator.ts`). This is **not** big-decimal
arithmetic and has **not** been audited. Invariant tests assert fund
conservation within ±1 cent only (`test/invariants.test.ts`). Do not use
for precision-critical accounting.

## Audit-history integrity (in-process + persisted)

`Escrow.history` returns a detached, frozen snapshot on every call: the
array is `Object.freeze`d and each entry is a frozen copy
(`src/stateMachine.ts`). In-process callers cannot push, splice, or
rewrite entry fields to tamper with the audit log; `dispatch()` remains
the only way to append. (`toJSON()` returns a detached deep copy as
well, so snapshots exported for persistence are detached and safe.)

Persisted snapshots get a second layer: every entry is **hash-chained**
(`prevHash`/`hash`, SHA-256 over the canonical entry serialization, genesis
`prevHash` is `"GENESIS"`). `Escrow.fromJSON()` re-verifies the chain on
chained snapshots and rejects a broken one, so an entry rewritten on disk
(amount/note/evidence/actor changed, an entry deleted or reordered) is detected
on rehydration instead of silently accepted. `verifyHistoryChain()` is
exported for standalone checks (watchdogs, log-shipper validation).

Honest limits: the default chain is **unkeyed** — it is tamper *evidence*,
not a MAC. It catches edits by anyone who rewrites entries without
recomputing the chain (manual edits, log-shipper corruption, partial
restores). It does **not** stop an attacker who rewrites the whole JSON and
recomputes the hashes.

That gap has an opt-in fix: construct the escrow with an `auditKey`
(`new Escrow(id, { auditKey })`, a non-empty string or Buffer) and every
chain link becomes **HMAC-SHA256** over the same canonical input. Rewriting
the JSON then requires the key as well as the data. Verification is
fail-closed across modes: a keyed chain does not verify without the key or
with the wrong one (`verifyHistoryChain(history, key)`,
`Escrow.fromJSON(snapshot, { auditKey })`), and an unkeyed chain does not
verify when a key is supplied. In keyed mode the stored MAC is compared
in constant time (`timingSafeEqual` with a length guard), so an online
verifier leaks no per-byte timing signal; a forged digest of the wrong
shape fails verification instead of throwing. In keyed mode the residual risks move to
the key itself: anyone who obtains the key can rewrite the log and re-MAC
it, so key generation, storage, and distribution are the caller's
responsibility — the library never generates, stores, or transmits keys,
and the key is never written into snapshots (a restored escrow must be
handed the key again, and a legacy hashless snapshot restored with a key
is chained in keyed mode on rehydration). Legacy (hashless) snapshots are
still accepted and deterministically chained on rehydration; a snapshot
that mixes chained and hashless entries is rejected.

Dedupe snapshots get the same treatment as an opt-in layer:
`SettlementEventDedupe.exportSignedSnapshot(secret)` wraps the
unsigned `{ v: 1, entries }` snapshot in an HMAC-SHA256 envelope
`{ v: 1, snapshot, mac }` (same shape and canonical form as the
sibling rfc9421 `ReplayCache` signed snapshot), and
`restoreSignedSnapshot(envelope, secret)` verifies the MAC in
constant time before any snapshot parsing. A rewritten persisted
file — a deleted consumed `eventId`, an injected forged one, a
shifted `seenAtMs` — then fails closed at startup instead of
silently reopening the double-settlement window or discarding a
legitimate settlement as an apparent duplicate. The unsigned
snapshot stays accepted as trusted configuration, and the two
forms never accept each other, so a signed restore cannot
silently downgrade. The MAC is integrity protection only, not
encryption: the eventIds inside are wire-visible values, and the
secret is never written into the envelope — a restored dedupe
must be handed the secret again, like the audit key above, and
key storage and distribution remain the caller's responsibility.
Each envelope can also carry an optional expiry:
`exportSignedSnapshot(secret, { expiresAt })` or
`{ maxAgeMs, now? }` writes a canonical ISO-8601 UTC `expiresAt`
into the envelope, covered by the MAC, so a stolen envelope cannot
keep a dedupe alive past its expiry; restore rejects an expired
envelope (`now > expiresAt`) after the MAC check and before any
snapshot parsing. An envelope without `expiresAt` never expires.

Single-report JSON gets the same envelope as an opt-in layer:
`renderReportJson(report, { auditKey })` wraps the report in an
HMAC-SHA256 envelope `{ v: 1, report, mac }` (the MAC is over the
canonical JSON of the report, compared in constant time, and the
key is never written into the text), and
`parseSettlementReportJson(text, { auditKey })` verifies the MAC
before any report parsing — the same `{ v: 1, <payload>, mac }`
shape as the keyed summary JSON (`renderSettlementReportsSummaryJson`).
The two forms never accept each other, so a signed import cannot
silently downgrade to the unkeyed form, and a correctly-signed but
malformed report still reports a shape error. The MAC authenticates
the document only: it does not re-verify the audit history the
report claims to summarize, and it carries no expiry.

Single-report CSV gets the same treatment as a trailer line:
`renderReportCsv(report, { auditKey })` appends `#mac:v1:<hex>` after
the `TOTAL` row — an HMAC-SHA256 over the domain-separated input
`settlement-report-csv:v1\n` plus the plain CSV text, compared in
constant time, the key never written into the text — and
`parseSettlementReportCsv(text, { auditKey })` verifies the MAC
(after normalizing the BOM / CRLF / trailing-blank transport noise
the plain parser tolerates) before any CSV parsing, so a
correctly-signed but arithmetically wrong CSV still reports the
arithmetic error. This closes the gap the plain CSV leaves open: a
hand-edited bookkeeping file whose rows still add up passes the
structural import, so without the trailer a rewritten figure could
still import; with it, any such rewrite fails closed. The two forms
never accept each other, so a signed import cannot silently
downgrade to the unkeyed form. The MAC authenticates the CSV text
only: it does not re-verify the audit history the report claims to
summarize, and it carries no expiry.

The NDJSON batch transport gets the same treatment per line:
`settlementReportsToNdjson(results, { auditKey })` wraps each result
in an HMAC-SHA256 envelope `{ v: 1, escrowId, report|error, mac }`
(the MAC is over the canonical JSON of the line without `mac`, so
the version, the envelope `escrowId`, and the payload are all
covered, and the key is never written into the text), and
`settlementReportsFromNdjson(text, { auditKey })` verifies each
line's MAC in constant time before the envelope / shape /
ledger-arithmetic / duplicate / `escrowId` cross-checks run. This
closes the gap the plain batch file leaves open: a hand-built batch
whose ledgers happen to add up passes the structural import, so
without the envelope a rewritten day-end file could restate a
report's figures — or an error entry — and still import; with the
envelope, any such rewrite fails closed naming the line. The two
forms never accept each other, so a signed import cannot silently
downgrade to the unkeyed form, and a correctly-signed but malformed
line still reports the structural error. The MAC authenticates each
line only: it does not re-verify the audit histories the reports
claim to summarize, and it carries no expiry, so a stale but
correctly-signed batch still imports; freshness stays the caller's
job.

Escrow snapshots get the same treatment at the snapshot level:
`Escrow.exportSignedSnapshot(secret)` wraps the whole
`EscrowSnapshot` in an HMAC-SHA256 envelope `{ v: 1, snapshot, mac }`
(same shape and canonical form as the dedupe envelope), and
`Escrow.restoreSignedSnapshot(envelope, secret, opts?)` verifies
the MAC in constant time before any snapshot parsing. This closes
the gap the hash chain leaves open: the chain covers history
entries only, so without the envelope a rewritten persisted file
could push a deadline back, loosen a `rolePolicy`, clear consumed
idempotency keys, or lift a deposit cap without breaking any
history link — with the envelope, any such rewrite fails closed
at restore. The envelope secret need not equal the escrow's
`auditKey` (they protect different things and are managed
independently); `opts.auditKey` is still handed to `fromJSON` on
restore so a keyed chain re-verifies under its own key. The
unsigned `fromJSON()` path stays accepted as trusted
configuration, and the two forms never accept each other.
Each envelope can also carry an optional expiry:
`exportSignedSnapshot(secret, { expiresAt })` or
`{ maxAgeMs, now? }` writes a canonical ISO-8601 UTC `expiresAt`
into the envelope, covered by the MAC, so a stolen envelope cannot
resurrect the escrow's state — a revoked policy, cleared
idempotency keys, a pushed-back deadline — after its expiry;
restore rejects an expired envelope (`now > expiresAt`) after the
MAC check and before any snapshot parsing. An envelope without
`expiresAt` never expires.

Settlement-reports summaries get the same treatment at the document
level: `renderSettlementReportsSummaryJson(summary, { auditKey })`
wraps the summary in an HMAC-SHA256 envelope
`{ v: 1, summary, mac }` (same shape and canonical form as the
snapshot envelopes), and `parseSettlementReportsSummaryJson(text,
{ auditKey })` verifies the MAC in constant time before any summary
parsing. This closes the gap the plain summary JSON leaves open: a
hand-built document with internally consistent fields passes the
structural check, so without the envelope a rewritten summary file
could restate a batch's totals — or a single party's net — and still
import as a plausible-looking summary; with the envelope, any such
rewrite fails closed at import. The two forms never accept each
other, so a signed import cannot silently downgrade to the unkeyed
form, and the key is never written into the text. The MAC
authenticates the document only: it does not re-verify the audit
histories the summary claims to summarize, and — unlike the snapshot
envelopes — it carries no expiry, so a stale but correctly-signed
summary still imports; freshness stays the caller's job.

The summary CSV gets the same treatment as a trailer line:
`renderSettlementReportsSummaryCsv(summary, { auditKey })` appends
`#mac:v1:<hex>` after the last table row — an HMAC-SHA256 over the
domain-separated input `settlement-reports-summary-csv:v1\n` plus
the plain CSV text, compared in constant time, the key never
written into the text — and
`parseSettlementReportsSummaryCsv(text, { auditKey })` verifies the
MAC (after normalizing the BOM / CRLF / trailing-blank transport
noise the plain parser tolerates) before any CSV parsing, so a
correctly-signed but arithmetically wrong table still reports the
arithmetic error. The domain tag is distinct from the
single-report CSV tag (`settlement-report-csv:v1`), so a trailer
minted for one document kind never verifies as another. This
closes the gap the plain summary CSV leaves open: a hand-edited
reconciliation table whose rows still add up passes the structural
import, so without the trailer a rewritten batch total could still
import; with it, any such rewrite fails closed. The two forms
never accept each other, so a signed import cannot silently
downgrade to the unkeyed form. The MAC authenticates the CSV text
only: it does not re-verify the audit histories the summary claims
to summarize, and it carries no expiry.

Outbox snapshots get the same treatment:
`SettlementWebhookOutbox.exportSignedSnapshot(secret)` wraps the
unsigned `{ v: 1, entries }` snapshot in an HMAC-SHA256 envelope
`{ v: 1, snapshot, mac }` (same shape and canonical form as the
dedupe envelope), and `restoreSignedSnapshot(envelope, secret,
opts)` (alias `fromSignedSnapshot`) verifies the MAC in constant
time before any snapshot parsing. A rewritten persisted file — a
lowered `attempts` count that resurrects a dead letter, an inflated
one that pushes a still-retryable pair into the dead letter, a
forged `lastError`/`lastAt` or `(endpoint, eventId)` key — then
fails closed at startup instead of silently rewriting the failure
ledger. The unsigned snapshot stays accepted as trusted
configuration, and the two forms never accept each other, so a
signed restore cannot silently downgrade. The MAC is integrity
protection only, not encryption: the endpoints and eventIds inside
are wire-visible values, and the secret is never written into the
envelope — a restored outbox must be handed the secret again, like
the audit key above, and key storage and distribution remain the
caller's responsibility. Each envelope can also carry an optional
expiry: `exportSignedSnapshot(secret, { expiresAt })` or
`{ maxAgeMs, now? }` writes a canonical ISO-8601 UTC `expiresAt`
into the envelope, covered by the MAC, so a stolen envelope cannot
resurrect a cleared dead letter after its expiry; restore rejects
an expired envelope (`now > expiresAt`) after the MAC check and
before any snapshot parsing. An envelope without `expiresAt` never
expires.

## Deliberately NOT here (production would need it)

- Real oracle/Chainlink/zk-SNARK/TEE verification behind `VERIFY_PASS`
- Cryptographic multi-sig (a threshold signature scheme, or an on-chain
  multi-sig contract). What this repo *does* have is per-signer Ed25519
  approval verification: `approveSigned()` verifies each vote's signature
  over the canonical statement `escrow-quorum:approve:<signerId>` against
  a public key registered in `QuorumConfig.signerPublicKeys`, marks the
  entry `verified: true`, and `dispatchArbitration` can gate on verified
  votes only (`requireVerifiedApprovals: true`). That is still not
  multi-sig: votes are verified one signer at a time, there is no joint
  key or on-chain contract, and a plain `approve()` claim still counts
  unless the verified-only gate is opted into — see the Trust model
  section above for the exact semantics and the unsigned-snapshot caveat
- Secret management, storage, or distribution for webhook secrets
  (rotation-window *verification* accepts multiple candidate secrets, but
  the library never generates, stores, or schedules the rotation itself)
- A deadline scheduler (`EXPIRE` is dispatched by the caller)
- Identity authentication (this repo's `rolePolicy` is only a
  caller-supplied actor allowlist — see above), concurrency control
  beyond the single-process `expectedSeq` optimistic guard on
  `dispatch` (two processes restoring the same snapshot can still
  race; cross-process writers need store-level compare-and-swap),
  durable storage, a
  shared/distributed idempotency store (this repo's consumed keys
  persist only inside each escrow's own `toJSON()` snapshot)
- Audited money math

## Reporting a security issue

If you find a security problem in this demo, please open an issue on
this repository describing it. Do not include secrets, private keys, or
any credentials in the report.

Even though this is a demo / reproduction library, reports are still
welcome — especially for the areas this file makes security claims
about: webhook signature verification, the audit hash chain (keyed and
unkeyed), and money conservation in settlement and fee math. No
response-time commitment is made; reports are triaged as time permits.

Reference and demo use only.
