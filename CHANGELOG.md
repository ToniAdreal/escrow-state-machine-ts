# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the version below is the version declared in `package.json`. Every entry
summarizes one or more commits in this repository's `git log`, grouped by
capability; no entry describes a feature that is not in the history. Dates
and short commit hashes are the `git log` dates and hashes for the commits
each entry summarizes.

Maintenance convention: when a later change lands, add one line for it
under `## [Unreleased]` below (with its date and commit hash once pushed);
move those lines into a versioned section only when `package.json`'s
version changes.

## [Unreleased]

### Added

- Payout destination change cooldown (2026-12-24, backlog #1881): new `src/payoutDestination.ts` names the destination a release pays and freezes releases after it changes — `openPayoutDestinationGuard(escrow, config)` registers the destination (first registration exempt by default, `firstRegistrationExempt: false` cools even it down), a change to a different destination arms a `cooldownMs` window during which release-class dispatches through `guard.dispatch(...)` (`RELEASE`, `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`, `ARBITRATE_SPLIT`) are rejected by name with the remaining milliseconds, exact at the boundary (release at `changedAt + cooldownMs` allowed, 1ms earlier blocked), a change inside a cooldown re-arms from the newest change, unchanged re-registration neither starts nor extends a freeze, refunds are never blocked, and a release with no destination registered is blocked unless `requireDestination: false`. Every registration, change, and blocked attempt appends to the guard's own SHA-256 hash-chained audit log (`verifyPayoutDestinationAuditLog`); `status()` exposes the cooldown state and `settlementReport(deposit, opts)` attaches it to the standard settlement report as `payoutDestination`. README gains a "Payout destination cooldown" section with the config table and the change-and-withdraw worked example (72h freeze, audit kinds `registered -> changed -> release-blocked`) plus the single-process / route-through-the-guard / in-memory-state limits. Mutation verification (isolated scratch, deleted after): disabling the cooldown check turns 7 of the 15 new tests red. Test count 3752 → 3767.

- Dispute SLAs with automatic escalation (2026-12-21, backlog #1846): new `src/disputeSla.ts` puts a caller-advanced logical clock on a `DISPUTED` escrow — `openDisputeSla(escrow, config)` starts a per-party evidence window (a submission is timely only strictly before the evidence deadline, the inclusive `now >= deadline` boundary `isOverdue` uses), both parties submitting closes evidence early and starts the decision window at the second submission, and `tick(now)` reaching the evidence deadline records each non-submitting party `defaulted` and closes evidence at the deadline so a late tick cannot stretch the decision window. `decide(quorum, outcome)` delivers the ruling through the existing `dispatchArbitration` surface with the SLA basis (who submitted, who defaulted, which deadlines applied) in the escrow's audit note ahead of the quorum record, split rulings included. A decision-window timeout escalates by policy: `"manual-queue"` (default) records the escalation by name and leaves funds frozen in `DISPUTED` (nothing auto-releases; `decide()` still works as the human queue's ruling), while `"refund"` dispatches the default `ARBITRATE_REFUND` ruling through the escrow dispatch surface — a system default rule that does not wait for a quorum, stated rather than hidden. Every transition appends to the SLA's own append-only audit log (deadline, trigger time, basis); ticking is idempotent, the logical clock never moves backwards, config and evidence inputs fail closed, and an escrow that leaves `DISPUTED` outside the SLA is recorded as externally decided instead of escalated. README gains a "Dispute SLAs" section with the config table and the 48h/24h worked example (sponsor defaults, quorum 2/2 releases, audit kinds `opened -> evidence-submitted -> party-defaulted -> evidence-closed -> decided`) plus the logical-clock and in-memory-state limits. Mutation verification (isolated scratch, deleted after): flipping the deadline predicate `>=` to `>` turns 8 of the 15 new tests red, including the exactly-at-the-deadline trigger test. Test count 3737 → 3752.

- Dispute evidence bundles with an independent verifier CLI (2026-12-21, backlog #1838): new `src/disputeEvidence.ts` folds the three dispute evidence faces into one self-contained JSON package — `exportDisputeEvidence(escrow, options)` exports the hash-chained audit history, the settlement report rebuilt from that history (sealed in its keyed MAC envelope when an `auditKey` is given) together with the rebuild inputs, and the caller's webhook delivery receipts with the report's terminal anchor (`terminalSeq`/`terminalHash`) and derived `eventId` stamped on; four per-section digests (header/history/settlement/receipts) plus an overall digest bind the package (HMAC-SHA256 keyed, plain SHA-256 unkeyed). `verifyDisputeEvidence` returns an 11-check named verdict instead of throwing on tampered input: shape, header digest, per-entry chain recomputation naming the first broken entry, history digest, replay/tip agreement, report MAC (keyed and unkeyed forms never accept each other), settlement recomputation from the bundled history compared field by field (an arithmetic forgery with recomputed digests still fails, naming the differing field), settlement digest, receipt correspondence (anchor, outcome, status/HTTP agreement, duplicate pairs), receipts digest, and the overall digest. New `scripts/verify-evidence.mjs` runs the same verification standalone (`escrow-verify-evidence` bin; exit 0 PASS / 1 FAIL / 2 usage-IO; the audit key comes from `ESCROW_EVIDENCE_KEY` or `--key-env`, never argv). Exporter guards fail closed (empty or hashless history, unknown options, delivered-with-non-2xx receipts, duplicate delivery pairs). README gains a "Dispute evidence bundles" section with the check table and the fixed-timestamp worked example (overall digest `38c5a578…d6643bc`, tampered-note rejection naming `history[1]` seq 2) plus the integrity-not-off-chain-truth limits. Mutation verification (isolated scratch, deleted after): skipping the chain recomputation turns 3 of the 15 new tests red (history tamper, keyed/unkeyed split, CLI tamper). Test count 3722 → 3737.

- Tamper-evident settlement report summaries (2026-12-19, backlog #1818): new `test/keyedSettlementReportsSummary.test.ts` pins the keyed summary envelope (`KeyedSettlementReportsSummaryJson`) beyond the base round-trip suite — the MAC golden over the literal canonical bytes (keys sorted recursively through outcomes, party ledgers, and currency buckets, array order preserved), render byte-identity under key reversal at every nesting level, a tamper of every top-level field and of nested outcome/party/bucket figures (a party label included) each failing the MAC, an arithmetic-consistent forgery moving 100 from the platform fee to the creator with nets adjusted so every party sum still balances, a forgery re-MACed under a guessed key, a parties array-order swap (array order is MAC-covered, reported as a mismatch before the shape gate), pretty-printed and envelope-key-reordered documents still verifying, nested key reordering across a JSON round-trip still verifying, version `1e0` accepted and `0` rejected, the MAC format gate (overlong, truncated, uppercase, non-hex, empty, and non-string digests) ahead of the constant-time comparison, a truncated-then-padded digest failing as a mismatch and never a throw, a valid MAC over a `null` summary or a nested-object figure reporting a shape error (envelope, then MAC, then shape), a non-finite nested figure (`1e999`) failing closed as a mismatch instead of being MACed as `null`, keyed rendering refusing non-finite and `undefined` figures before any MAC, an empty `Buffer` key as a configuration error on both sides, an explicit `undefined` key reading as the plain form at runtime, the key and its hex/base64 encodings absent from the rendered text with the envelope writing exactly `v`/`summary`/`mac`, render snapshots and fresh parse copies, the all-zero summary round-tripping with its tamper still caught, and the layer split from the per-report MAC (a summary envelope refused by `parseSettlementReportJson` under the same key). The README settlement section gains a "Tamper-evident settlement report summaries" capability section: the integrity narrative, the three-field envelope table, the reading rules (direction-dependent check order, the length-guarded constant-time comparison behind the format gate, fail-closed canonicalization, string/`Buffer` key equivalence, the batch-chain layer split, and the MAC-is-not-a-signature limit), and the golden worked example (MAC `05194995…830` reproduced by the suite) with the party-to-party forgery. Mutation verification (isolated scratch, deleted after): dropping the key sort from canonicalization turns exactly 3 of the 22 new tests red (the MAC golden, the nested-reorder verification, and the nested-object shape error). Test count 3700 → 3722; no `src/` change.

- Settlement webhook retry engine guarantees (2026-12-19, backlog #1812): new `test/settlementWebhookOutboxRetryEngine.test.ts` pins the engine-level guarantees of `retrySettlementWebhookOutbox` that the base runner, dry-run, clock, and timer-ceiling suites do not reach — a mid-round abort finishing the round's snapshot with its in-flight acknowledgement kept and only the next round stopped, an acknowledged pair never revisited while a sibling keeps retrying, summary and per-pair outcomes invariant between serial and pooled (`maxConcurrency` 1 vs 3) runs, a pair recorded mid-run picked up by the next round's `pending()` re-read, `sleepImpl` receiving the runner's own signal object (or `undefined`), an injected sleep observing backoffs above the `2^31 - 1` ms timer ceiling verbatim while only the default sleep clamps the armed wait, the runner clock read exactly once per round with that reading stamping every attempt in it, the four-round backoff sequence `[500, 1000, 2000]` with no trailing sleep and the default single round never sleeping, the summary accounting identity with a pre-existing dead letter (`attempted` the exact call count, `deadLettered` the end-state population), and a synchronous `deliverOne` acknowledging and throwing like an async one. The README Webhooks section gains a "Reliable settlement webhook delivery" capability section: the six engine guarantees, the eight-field `SettlementWebhookOutboxRetryOptions` table checked against `src/webhooks.ts`, the summary accounting rules, and the 500 → 500 → 200 worked example (waits `[1000, 2000]`, summary 3/1/0/0) the new suite reproduces. Mutation verification (isolated scratch, deleted after): flattening the backoff exponent turns the sequence, worked-example, and uncapped-sleep tests red; skipping option validation on dry runs turns the dry-run validation test red. Test count 3689 → 3700; no `src/` change.

- Five-axis combined escrow querying capability (2026-12-18, backlog #1809): new `test/escrowsByFiltersCapability.test.ts` pins `escrowsByFilters` as one query surface over the five axes (state / actor / event / settlementRef / overdue) on a nine-escrow operations batch — all five axes together selecting exactly the escrows satisfying every condition (dropping one axis widens the slice predictably), `settlementRef` with `overdue: true` empty by construction (a ref needs a RELEASE, RELEASE is terminal, terminal escrows are never overdue), sequential narrowing through the single-axis selectors landing on the same set in either order, each axis agreeing with its single-axis selector (`overdue: false` pinned as the `isOverdue` complement), the settlementRef axis counting only a `RELEASE` entry (the same "wire-1" string on an `ARBITRATE_REFUND`'s `refundRef` and on an `ARBITRATE_SPLIT` entry both excluded, case-sensitive), the ops patrol query (one actor's overdue, still-unsettled escrows, acted on through the returned live objects), the inclusive overdue boundary (exactly at the deadline matches, 1ms before does not), empty-filter fresh-array copy semantics, and purity under a five-axis query. The README state-machine section gains a "Querying escrows by combined filters" capability section (five-axis table, reading rules, patrol and reconciliation worked examples). Mutation verification (isolated scratch, deleted after): `isOverdue` boundary `>=` → `>` turns exactly the boundary test red; dropping the RELEASE-only check from the settlementRef axis turns 4 of the 9 new tests red. Test count 3680 → 3689; no `src/` change.

- IsSettlementCompleteOptions shape pins (2026-12-18, backlog #1806): new `test/isSettlementCompleteOptions.test.ts` pins the single-field options contract of `isSettlementComplete` at shape level on top of the #1626/#1637 behaviour suites — the type-level shape (one optional `exact?: boolean`; a non-boolean `exact` and an unknown key are compile errors, enforced by `@ts-expect-error` pins the build itself verifies), the `undefined` fallbacks (omitted `opts`, explicit `undefined`, `{}`, `{ exact: undefined }` and `{ exact: false }` all reading as the default presence-only mode at runtime, discriminated on a sub-cent-FUND RELEASED escrow; the explicit-`undefined` form is itself a compile error under `exactOptionalPropertyTypes`, pinned with `@ts-expect-error`), cent-exact conservation (FUND 100.01 released, report totals 100.01/100.01), the one-cent boundary pair (a restored 10.004 refund tranche absorbed with totals 100.00/100.00 and exact passing, a 10.005 tranche making `totalInflow` exactly one cent over the 100.00 deposit at 100.01 while outflow still conserves, so `balanced` fails and exact returns `false` where the default returns `true`), the fixed validation order (escrow `instanceof` first — winning over every opts defect with the verbatim `got null`/`got string`/`got undefined` wording — then the opts-shape check (an array carrying an `exact` property still rejected as opts), then the `exact` boolean check, all before the state early-return (a bad `exact` throws on FUNDED, EXPIRED and never-funded CREATED escrows) and before the locked-balance read (winning over the `settlement requires a FUND amount` throw, which a valid `{ exact: true }` does not swallow), the verbatim `String()`-rendered rejection wording (`got yes`/`1`/`0`/`null`/`[object Object]`/empty for `[]`), unknown runtime keys ignored rather than rejected, any non-null non-array object without `exact` reading as defaults with prototype-inherited `exact` honoured, options read live per call and never mutated (frozen options accepted), a throwing `exact` getter propagating verbatim, and rejected options leaving the escrow untouched. The README settlement section gains the matching options reading rules. Mutation verification (built-predicate mutation, restored after): ignoring `exact`              turns 5 of the 15 new tests red.          Test count 3665 → 3680; no `src/` change.

- Settlement webhook outbox stats shape pins (2026-12-17, backlog #1803): `test/settlementWebhookOutboxStats.test.ts` now pins `SettlementWebhookOutboxStats` at shape level on top of the #1120 behaviour tests — the exact four-field set in declaration key order (`size`/`pending`/`deadLettered`/`totalAttempts`, all non-negative integers), the `size === pending + deadLettered` identity (with the `size` getter and both list lengths) at every step of a scripted record/redrive/acknowledge/clear history, the inclusive dead-letter boundary (exactly `maxAttempts` dead, one below pending, `maxAttempts: 1` dead on the first failure), capped failures refreshing `lastError`/`lastAt` without moving `totalAttempts`, the hand-computed `totalAttempts` sum with a redriven `attempts: 0` pair counting pending and contributing `0`, `stats()` reading no clock and returning a fresh object per call, rejected `recordAttempt()` calls and untracked successes moving no counter, `clear()` zeroing the shape, the counters staying out of snapshots (exactly `{ v, entries }`, smuggled counter fields rejected by name at both levels), restore re-deriving the boundary per restoring `maxAttempts` (a `0`-attempt pair pending even under `maxAttempts: 1`) while `totalAttempts` keeps recorded values verbatim (an entry above the restoring cap dead-lettered at its full recorded `attempts`), and dead-first capacity eviction reflected in the counts at once. The README outbox types section gains the matching reading rules and worked example. Mutation verification (isolated scratch copy, since deleted): changing the `stats()` boundary from `>=` to `>` turns 14 of the file's 25 tests red. Test count 3651 → 3665; no `src/` change.

- README DeliverWebhookOptions delivery option table (2026-12-17, backlog #1800): the Webhooks section now documents `DeliverWebhookOptions`, the optional third argument of `deliverSettlementWebhook(url, webhook, options)`, checked field by field against `src/webhooks.ts` — the nine-field table (`retries` default 3 counting retries after the initial attempt, non-negative-integer only; `backoffMs` default 1000, finite non-negative with fractional values verbatim, the default sleep arming waits clamped to the `2^31 - 1` ms ceiling while an injected `sleepImpl` observes the requested wait uncapped, `3e9` included; `timeoutMs` default 10000, finite positive, ceiling-clamped arming with the timeout text reporting the configured value fractionally verbatim, and the honest signal-riding limit that a signal-ignoring fetch resolving a late 2xx still succeeds; `maxRetryDelayMs` default 60000 capping only the 429 hint after its parse-time ceiling clamp, `0` retrying a hinted 429 immediately; `jitterMs` default 0 spreading backoff waits across `[backoff, backoff + jitterMs)` for de-synchronization only and never added to a hint; `signal` gated by `instanceof AbortSignal` with `null` rejected, pre-aborted throwing `webhook delivery aborted` at zero fetch calls; `allowInsecureHttp` defaulting to the plaintext refusal with the no-certificate-validation limit stated; `fetchImpl` receiving the normalized URL and the manual-redirect POST init with the signature/event/idempotency headers and `X-Key-Id` on the Ed25519 path only; `sleepImpl` taking `(ms, signal?)` uncapped as the caller's own timer, its rejection ending the delivery with that rejection, an injected sleep rejecting while aborted propagating its own error rather than the abort text) — and the reading rules: the fixed validation order (unknown-key scan, then `signal`/`allowInsecureHttp`/`fetchImpl`/`sleepImpl` type gates, then the pre-aborted throw, then the numeric fields in declaration order, then URL parse, protocol, and the `http:` gate) with its pinned consequences (a type error beats an abort, an abort beats bad numerics and a bad URL, numerics beat a bad URL), unknown keys failing closed even when `undefined`-valued while known-key `undefined` reads as omitted and a runtime numeric `null` silently defaults through `??` where a `null` typed field throws, the measured untyped shapes (a `null` options argument dying as a bare `TypeError`, a string or index-free array reading as all-defaults, an array index key reported as unknown option `"0"`), the fixed retry classification and outcome texts (success-only resolution, `failed with status <s> (not retried)`, `failed after <n> attempt(s): <last cause>` with non-`Error` fetch throws wrapped by `String()`), the 429-only hint discipline (fractional delay-seconds, past HTTP-dates at `0`, signed and unparsable hints falling back to backoff, a 503 hint ignored), and fan-out inheritance (the same scan, gates, and numeric rules validated once at call level, all nine fields overridable per endpoint, a typo'd per-endpoint override reported as that endpoint's zero-attempt failure) — closing with the `429 (Retry-After: 30) → 500 → 200` worked example recording waits `[5000, 2000]` under a 5-second cap and `[30000, 2000]` under the defaults. Documentation only; no `src/` change; test count unchanged (3651).

- README SettlementEventDedupeSnapshot type table (2026-12-17, backlog #1797): the settlement webhook dedupe section now documents `SettlementEventDedupeSnapshot`, the plain persisted form `exportSnapshot()` produces and `SettlementEventDedupe.restore()` consumes, checked field by field against `src/webhooks.ts` — the two-field table (`v` the literal `1` with any other or missing value rejected as an unsupported version; `entries` the `[eventId, seenAtMs]` pairs in LRU order, least recently seen first, live entries only) with the tuple positions spelled out (`eventId` verbatim, non-empty and capped at `MAX_EVENT_ID_LENGTH` 256 on restore; `seenAtMs` the original first-seen millisecond timestamp, finite and non-negative, never the export time) — and the reading rules: export keeps an entry only while `now - seenAtMs < ttlMs` as a detached copy with a non-finite clock throwing instead of exporting empty, pair order is recency order rather than timestamp order because a duplicate hit refreshes LRU position while keeping the first-seen stamp, restore validates shape strictly (non-object, unknown top-level field, wrong `v`, non-array `entries`, malformed pair) under the `SettlementEventDedupe: invalid snapshot:` prefix and then applies the restoring store's own `ttlMs`/`maxEntries`/`now` since the snapshot carries no configuration, TTLs keep counting from `seenAtMs` with exactly-one-TTL-old entries dropped at load, duplicate ids collapsing to their last occurrence, over-capacity survivors evicting oldest-by-`seenAtMs` first with snapshot-order tie-breaking, counters absent from the snapshot and load-time drops uncounted, the monotonic clock floor seeded from kept timestamps, and the trust split — the plain form is structural validation only (invented ids restore and block genuine deliveries, deleted ids reopen their window, and the snapshot has no `mac`/`expiresAt` field, both rejected as unknown) while the signed envelope wraps exactly this snapshot and verifies its MAC before parsing, the two forms rejecting each other — closing with a fixed-clock worked example (`ttlMs: 1000`, a hit reordering `A` behind `B` without moving its stamp, restore at exactly one TTL dropping `A` and keeping `B`) and the single-process boundary. Documentation only; no `src/` change; test count unchanged (3651).

- README QuorumSnapshot type table (2026-12-17, backlog #1794): the Arbitration types section now documents `QuorumSnapshot`, the plain persisted form `quorum.snapshot()` produces and `restoreQuorum(config, snapshot)` consumes, checked field by field against `src/quorum.ts` — the five-field table (`v` the literal `1` with missing and string spellings rejected by name; `threshold` an integer ≥ 1 no larger than the signer count and exactly matching the restoring config; `signers` exported in config order while the restore match compares sets, so a reordered list restores and re-exports in config order; `maxApprovalAgeMs` omitted entirely when unset with an explicit `undefined` reading as absent, positive-finite with fractional values accepted, and absent-vs-set mismatches throwing in both directions; `approvals` in record order with non-decreasing timestamps, exact-duplicate rejection even across differing evidence, latest-entry counting, and revoke removing all of a signer's entries with no tombstone in the snapshot) plus the `ApprovalLogEntry` table (`signerId` naming a signer from the snapshot's own list, canonical-ISO `at` carrying the original approval time, `evidence` verbatim and capped at 32,768 never truncated, `verified` present only as `true`) — and the reading rules: detached export and restore copies with input member order irrelevant and re-export normalizing entry key order, configuration never written into a snapshot (clock, public keys, statement context and scope all come from the restoring config) and instance-only replay state (revoked-signature tombstones, consumed nonces) forgotten on restore, the fixed restore validation order (config, then shape bar field by field, then threshold/signer-set/window match) with the honest seam that the 256-character signer cap reaches a restore through the config while the config-less diff shape bar accepts overlong ids structurally, inclusive expiry from the original timestamp with restore never refreshing an age, and the trust split — the plain form is structural validation only (invented approvals restore and count) but `verified` flags never survive it (dropped on unsigned restore, count unchanged, re-earnable by an in-place `approveSigned()` upgrade, visible in diffs as one modified entry per verified approval), while the signed envelope verifies its MAC before snapshot parsing (a tampered `expiresAt` fails as a MAC mismatch, expiry checked after the MAC) and keeps the flags, the two forms rejecting each other by name and `diffQuorumSnapshots` applying the shape bar minus the config match — closing with a 2-of-3 fixed-clock worked example. Documentation only; no `src/` change; test count unchanged (3651).

- README NextEscrowDeadline scheduler return-shape table (2026-12-17, backlog #1791): the watchdog section now documents `NextEscrowDeadline`, the return shape of `nextEscrowDeadline(escrows, now?)`, checked field by field against `src/stateMachine.ts` — the two-field table (`escrow` the live batch reference, never a copy; `deadline` the canonical ISO snapshot equal to `getDeadline()` at call time, with `setDeadline` normalization of `Date` and offset-string inputs), the strict qualification filter (non-terminal, deadline set, deadline strictly after `now`, with `CREATED` and `DISPUTED` qualifying on the same terms), the four exclusions (terminal, deadline-less, overdue, and exactly-at-`now` — the last included by `expiredEscrows` so the pair neither double-reports nor leaves a gap), input-order ties, and the reading rules: batch-then-clock-then-scan validation (named `invalid nextEscrowDeadline: …` batch errors beating a bad clock, `invalid now: expected a valid Date` even on an empty batch, and the honest note that the clock guard is a `getTime()` finiteness test so a non-`Date` clock surfaces as a bare `TypeError`), purity with a fresh result wrapper per call, and the two-step arm-then-re-screen usage via `expiredEscrows`/`expireOverdueEscrows`. The watchdog prose gains the matching cross-reference. Documentation only; no `src/` change; test count unchanged (3651).

- Settlement-event dedupe stats shape pins (2026-12-17, backlog #1788): `test/settlementEventDedupeStats.test.ts` now pins `SettlementEventDedupeStats` at shape level — the exact four-field set in key order (`size`/`hits`/`misses`/`evictions`, all integers, zero on a fresh store), the `hits + misses` accounting identity over successful `checkAndRecord` calls, the exactly-`ttlMs` boundary re-recording as a miss, an expired re-record at capacity counting as a miss and never an eviction, expired-entry reclamation counting as evictions but stopping once one slot is free (a second expired record then re-records on the miss path), LRU eviction counting one per dropped entry down to `maxEntries: 1`, idle expiry freezing the counters while `size` reports live entries only, `stats()`/`size`/`has()` purity with rejected calls moving no counter, the non-finite-clock throw with counters surviving a repaired clock, the detached-copy guarantee, `clear()` zeroing evictions included, and counters staying out of snapshots with both restore paths starting at zero and load-time drops never counted as evictions. The README dedupe prose gains the matching stats table and reading rules. Mutation verification (isolated scratch copy, since deleted): counting an expired re-record as an eviction turns the capacity and reclamation tests red. Test count 3636 → 3651; no `src/` change.

- Signed snapshot option shape pins (2026-12-17, backlog #1785): `test/escrowSignedSnapshotOptions.test.ts` now pins `EscrowExportSignedSnapshotOptions` and `EscrowRestoreSignedSnapshotOptions` at shape level, mirroring the dataquest twin (#1774) — the export side's closed three-key set with unknown keys failing closed by name (first unknown in key order, an `undefined`-valued unknown key still throwing), the fixed export validation order (secret, options-object shape, unknown-key scan, mutual exclusion, `now`-without-`maxAgeMs`, `now` finiteness, then the `expiresAt`/`maxAgeMs` value checks), canonical-`expiresAt` rejection with past expiries still exporting, positive-finite `maxAgeMs` with fractional values truncating through `Date` (a 0.5 ms budget lands exactly on `now`) and a 1e15 ms budget resolving to a restorable expanded-year timestamp, and the real-clock bracket when `now` is omitted; the restore side's inclusive expiry boundary (exactly `expiresAt` succeeds, any amount past throws, fractional readings compared as-is, both restore spellings), `null`/`undefined`/omitted clock fallback, the named non-finite-`now` error on expiring envelopes with the clock never read on non-expiring ones, and the fixed restore order (secret, envelope shape field by field, MAC, clock and expiry, snapshot structure, the `auditKey` assertion, then the constructor's unknown-key scan and field checks — so a structurally malformed snapshot beats a bad `auditKey` while a bad `auditKey` beats an unknown key); plus `auditKey` passthrough (keyed chains restoring only under their own key, string/`Buffer` equivalence with the `Buffer` copied at construction, re-attachment so the next dispatch extends the keyed chain, secret independence in both directions), the live `EscrowOptions` overrides (cap, visit budget, the four gates with each gate's own error wording, wholesale `rolePolicy` replacement and clearing, deadline replacement live for `isOverdue`, idempotency key/fingerprint union), the measured unknown-key asymmetry (an `undefined`-valued unknown restore key is filtered by `fromJSON`'s merge and restores silently, where the export scan throws), the rest-spread non-object options behavior stated as measured, and failed restores of every kind leaving the envelope, the source escrow, and the caller's options untouched so a corrected retry succeeds. The README signed-snapshot prose gains the matching export/restore option tables. Mutation verification (isolated scratch copy, since deleted): making the restore expiry boundary exclusive (`now >= expiresAt`) turns exactly the six boundary-dependent tests red. Test count 3605 → 3636; no `src/` change.

- README outbox delivery callback type table (2026-12-16, backlog #1782): the Outbox types section now documents `SettlementWebhookOutboxDeliverOne`, the re-delivery callback `retrySettlementWebhookOutbox(outbox, deliverOne, opts?)` drives, checked against `src/webhooks.ts` — exactly two arguments (the pair key verbatim from the round's `pending()` snapshot; no entry, attempt count, clock, signal, or payload, with rebuilding and signing the webhook the callback's job) and a `Promise<boolean>` verdict (the usual wrapper returns `true` after `deliverSettlementWebhook`, which resolves only on a 2xx and throws on failure, typically with `retries: 0` so the runner owns the retry policy; a synchronous boolean return works because the runner awaits either way) — plus the four-outcome reading table (`true` acknowledges and clears the pair; `false` records a failed attempt stamped with the round's single resolved clock and clears `lastError`; a throw or rejection records the same attempt with the thrown message — `Error` message or `String(err)` — truncated to `MAX_OUTBOX_ERROR_LENGTH` with a synchronous throw treated as a rejection; a non-boolean resolution records the named `deliverOne must resolve to a boolean, got <typeof>` error with truthiness never read as acceptance, `1` included) and the reading rules: every call counts in `attempted` while only `true` counts in `acknowledged`, one shared clock reading per round, the catch-versus-throw choice deciding whether the delivery message survives in `lastError`, the fixed validation order (outbox instance, then `deliverOne`, then `opts`) holding on dry runs too, a dry run never calling the callback, and `signal` stopping only at round boundaries with prompt cancellation requiring the wrapper to close over the same signal — closing with a rebuild-and-deliver worked example; the runner prose now cross-references the contract and the section intro counts six types. Documentation only; no `src/` change; test count unchanged (3605).

- Settlement-reports summary diff subtype shape pins (2026-12-16, backlog #1779): `test/settlementReportsSummaryDiff.test.ts` now pins the four exported diff subtypes of `diffSettlementReportsSummaries` at shape level — the parent diff's moved-fields-only presence in declaration order with every scalar entry exactly `{ from, to }` and the five-tier outcomes copy order; the party subtype's field set and key order (`role`/`from`/`to`, `PartyLedger` order inside) with a label-only rename counting as a move, `changed` following `a`'s party order under row reorder, a one-cent party move counting, and sub-cent party money rejected by the shape gate with the field named; the currency subtype's field set and key order with `added` in `b`'s key order, `removed`/`changed` in `a`'s, one-sided buckets reported whole and never in `changed`, reports-only and one-cent bucket moves counting, sub-cent bucket money rejected with the field named, and the cent-rounding rule pinned by the `0.28 → 0.29` move a truncating conversion would miss; plus the presence rule (`partiesChanged`/`byCurrencyChanged` only when their dimension moved, all three lists present once the entry is) and detached-copy isolation for the nested party/currency objects and lists. The README settlement section gains the matching subtype table (and its outcomes record is corrected from four-tier to five-tier). Mutation verification (isolated scratch copy, since deleted): truncating the cent conversion turns exactly the `0.28 → 0.29` test red, and dropping the label comparison from the party-ledger rule turns exactly the label-rename test red. Test count 3595 → 3605; no `src/` change.

- README batch webhook build types table (2026-12-16, backlog #1776): the Webhooks section now documents `BuildSettlementWebhooksOptions` and `BuildSettlementWebhooksResult`, the option and per-escrow result types of `buildSettlementWebhooks(results, options)`, checked field by field against `src/webhooks.ts` — the four options (the `secret`/`signingKey` exactly-one credential with the batch-plural type error versus the shared singular empty-secret wording, the Ed25519 key validated up front with the same `keyId` on every webhook, `now` shared verbatim when supplied but read per build when absent so `at` values can drift by a millisecond, and `eventIdFactory` called once per report-carrying entry with per-report validation, duplicate-of-issued interception before signing, throwing factories failing only their report, and the runtime `undefined`-return quirk stated plainly), the unknown-key allowlist scanned first (and the bare-`TypeError` runtime shape of a missing options object), the fixed call-level validation order ending in the string-ids-only duplicate-`escrowId` abort, the two result arms (`escrowId` copied from the entry with the `"unknown"` fallback, `webhook`/`error` keys absent on the opposite arm, forwarded upstream errors untouched, only successfully signed `eventId`s recorded as issued), and the rebuild semantics (fresh ids per rebuilt batch versus the single build's derived id), closing with a batch-build worked example; the batch prose now cross-references the table. Documentation only; no `src/` change; test count unchanged (3595).

- README settlement report CSV option types table (2026-12-16, backlog #1773): the settlement section now documents `SettlementReportCsvOptions`, the optional second argument of `renderReportCsv(report, opts)` and `parseSettlementReportCsv(text, opts)`, checked field by field against `src/settlementReport.ts` — the single `auditKey` field (`AuditKey`, `string | Buffer`, the same shape the keyed audit hash chain takes, absent selecting the plain form, a string and a same-bytes `Buffer` interchangeable on both sides, the key never written into the text, an empty or mistyped key throwing the named configuration error with the `got object` `null` wording stated plainly) — plus the fixed MAC construction (lowercase hex HMAC-SHA256 over `settlement-report-csv:v1\n` plus the plain CSV text exactly as rendered, the `#mac:v1:<hex>` trailer appended after the `TOTAL` row with the plain rows byte-identical and no trailing newline, the domain tag refusing both untagged MACs and summary-tag trailers, and no timestamp or expiry in the trailer) and the reading rules: omitted/`{}`/`{ auditKey: undefined }` (and a runtime `null` opts) all plain with unknown keys ignored and a misspelled `auditkey` silently selecting the plain form, key-first validation on both sides (before the render shape check and before the parse string check, the MAC compared before any CSV parsing so a correctly-signed arithmetic failure still fails arithmetic), BOM/CRLF-CR/trailing-blank normalization with everything above the final line MAC'd exactly (a blank line before the trailer reads as a mismatch), the three trailer error wordings split by shape (non-`1` versions including `v0`/`v01`/`v2` named, any other final line requiring the trailer, a well-formed digest mismatch compared in constant time), plain/keyed cross-refusal both ways (the trailer counting as the seventh plain record), and deterministic byte-identical re-rendering, closing with a render-then-import worked example; the settlement prose's keyed-CSV paragraph now cross-references the table. Documentation only; no `src/` change; test count unchanged (3595).

- README watchdog expiry types table (2026-12-16, backlog #1770): the State machine section now documents `ExpireOverdueEscrowsOptions`, the `expireOverdueEscrows(escrows, now, opts)` options type, checked field by field against `src/stateMachine.ts` — `dryRun` (defaulting to a live run, a dry run dispatching nothing and reporting `wouldExpire` with `expired` false and `entry` never present, a non-boolean throwing the named error with the `JSON.stringify` `BigInt`/circular `TypeError` wart stated plainly) and `at` (a `Date` normalized with `toISOString()` or a canonical ISO-8601 string under the `Date.parse`/`toISOString` round-trip, validated fail-fast before screening on dry runs too, omitted pinning the screening `now` so the wall clock never leaks in, never affecting selection, and inheriting dispatch's no-backward-clock rule as a per-escrow error with the batch continuing and an exactly-equal pin allowed) — plus the reading rules: unknown `opts` keys ignored with no unknown-key gate (a misspelled `dryrun` runs live, a misspelled pin stamps `now`), the fixed validation order (`opts` shape, screening clock, `at` pin, then the batch guard inside screening, any throw leaving every escrow untouched), the mode-disjoint result shapes, the dry run's clock-then-edge-then-RBAC prediction order with the backdated-pin-on-`DISPUTED` reporting divergence stated plainly (dry run reports the clock error, live run classifies `unexpirable`, both agree the escrow will not expire), and empty results for an empty or nothing-overdue batch — plus the structural contrast with dataquest's `expireOverdueTasks` (positional `at` third argument, `dryRun`-only options, pin resolved before screening; same pin semantics), closing with a rehearse-then-expire worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README settlement position types table (2026-12-16, backlog #1767): the State machine section now documents `SettlementPosition`, the `settlementPosition(escrow)` return type, checked field by field against `src/settlementReport.ts` — `funded` as the raw `depositAmountFromHistory` sum over every `FUND` entry (initial deposit plus top-ups) with the two corroboration throws (no `FUND` event, or a `FUND` recorded without an amount) instead of a guessed zero, `released` as the raw `releasedAmountFromHistory` tranche sum (`0` with no tranches, the amount-less-tranche throw reserved for hand-built or legacy histories, the terminal leg never counted), and `locked` as `lockedBalanceFromHistory`'s cent-rounded remainder dropping to `0` on any of the five terminal settlement events — plus the reading rules: pre-terminal conservation stated at cent precision rather than strict equality (`funded`/`released` are raw sums carrying float dust — `0.1` + `0.2` top-ups read `0.30000000000000004` against `locked: 0.3` — so compare in cents), the post-terminal break with the terminal leg visible only in the settlement report and the `totalReleased` per-escrow rule distinguished, the `instanceof Escrow` argument gate with the history-level readers kept for bare histories, and the fresh-object pure-read guarantee, closing with a funded/tranche/top-up worked example; the settlement prose's earlier strict-equality phrasing is corrected to the same cent-precision wording. Documentation only; no `src/` change; test count unchanged (3595).

- README subscription types table (2026-12-15, backlog #1764): the State machine section now documents the `subscribe()` notification surface checked field by field against `src/stateMachine.ts` — `EscrowEventListener` as the `(event, from, to, entry)` callback (the entry a frozen detached copy of the appended audit entry, hash chain included, one object shared by every listener in a round), `SubscribeOptions` as the single optional `onError` hook, and `ListenerErrorContext` as the fresh `{ event, from, to }` handed to that hook with no entry or escrow handle — plus the reading rules: notification after the append with failed dispatches and idempotent no-op retries silent and dispatching helpers (`dispatchArbitration`, `actOnStaleEscrows`) notifying through the same path, subscription order over a snapshot of the listener list so mid-round subscribe/unsubscribe takes effect next dispatch, throwing-listener isolation with the thrown value reaching `onError` verbatim (non-`Error` values included) and a throwing `onError` swallowed, the synchronous contract (an `async` listener is not awaited and its rejection surfaces as an unhandled rejection, never reaching `onError`), unsubscribe-by-identity (a twice-registered function called twice, each unsubscribe call removing one registration, `listenerCount` as the observability read), fail-fast subscribe validation with unknown `opts` keys ignored, subscriptions in-memory only (absent from snapshots, zero after restore), listener reentrancy with nested rounds completing before the outer round continues, and the shallow-freeze limit stated plainly (a listener mutating `entry.splitCents` rewrites the live history entry's split, detectable because `verifyHistoryChain` then returns `false`), closing with an audit-listener worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README idempotency fingerprint types table (2026-12-15, backlog #1761): the State machine section now documents `IdempotencyFingerprint` checked field by field against `src/stateMachine.ts` — the always-present `event` (unknown events rejected on seeding/restore rather than persisting as dead data) plus the six payload fields recorded only when the dispatch carried them (`actor` verbatim under the 256-char cap, `amount` as the cent-rounded recorded value so raw sub-cent inputs landing on the same cent are the same dispatch, `settlementRef`/`refundRef` verbatim under the shared 256-char settlement-ref cap, `splitCents` as exactly the two safe-integer cent fields with the shape-only fingerprint bar distinguished from the dispatch-time sum-to-locked-balance rule, and `evidence` verbatim under the 32,768-char cap) — plus the reading rules: same-dispatch means every recorded field matches with absent equal to absent, the conflict error naming only the two events (so a same-event payload mismatch reads `was already used for FUND, got FUND`), `at`/`expectedSeq`/`note` deliberately excluded, the conflict checked inside the dedupe before transition/RBAC/amount with a matching retry a pure no-op, legacy bare keys keeping the any-event no-op, and the one record shape across `EscrowSnapshot`/`EscrowOptions` (written only when non-empty, detached copies including nested `splitCents`, fail-closed validation requiring every record key to name a consumed key and rejecting unknown fingerprint fields, and the `fromJSON` union with the caller's entry winning), closing with a funding/retry/conflict worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README arbitration outcome and dispatch options types table (2026-12-15, backlog #1758): the State machine section now documents the two `dispatchArbitration` integration types checked field by field against `src/arbitration.ts` and `src/stateMachine.ts` — `ArbitrationOutcome` as the exhaustive `"release" | "refund" | "split"` discriminant (each value dispatching exactly one event into `RELEASED`/`REFUNDED`/`RELEASED`, a split landing in `RELEASED` with its `splitCents` keeping it distinguishable and reported as outcome `"split"`, an out-of-union runtime value throwing the named error ahead of the shape guard and gate, and the scope's `"arbitration"` direction-open value distinguished from a dispatchable outcome) and `ArbitrationDispatchOptions` as the seven-field `DispatchOptions` pick plus the gate-only `requireVerifiedApprovals` flag (`at` canonical-ISO pinning, `actor` capped and RBAC-checked, `idempotencyKey` consumed only on a successful dispatch with fingerprint conflicts named, `expectedSeq` checked before the dedupe, `split` required on `"split"` and summing exactly to the locked balance in `BigInt`, `settlementRef` accepted within arbitration only on `"split"` with the arbitrated-release rejection stated plainly, `refundRef` the refund-side mirror, and the verified-only gate re-counting without redefining the quorum's own reports) — plus the reading rules: the fixed check order (outcome, note, shape, scope, flag shape, gate, merged-note length, then the dispatch's own validation, so a below-quorum call reports the quorum error even with a malformed split), `evidence` deliberately absent from the pick with smuggled keys getting the dispatch's own verdicts, the counted-voter audit note with its merged-length failure naming the suffix, the gate re-running on retries so expired approvals fail a consumed-key retry at the gate, and a reached quorum never overriding the `DISPUTED`-only edges, closing with a 2-of-3 split worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README stale escrow action types table (2026-12-15, backlog #1755): the watchdog section now documents the two `actOnStaleEscrows` callback-contract types checked field by field against `src/stateMachine.ts` — `StaleEscrowActionContext` as exactly `{ at }` (canonical ISO-8601 under the `Date.parse`/`toISOString` round-trip, `opts.at` normalized or the screening `now` when unpinned, never the wall clock, one pin string for the whole run in a fresh context object per escrow, advisory rather than enforced since an action may dispatch with its own `at`) and `ActOnStaleEscrowsOptions` (`dryRun` defaulting to a live run, a dry run returning exactly `{ escrow, acted: false, wouldAct: true }` with `wouldAct` meaning "selected" and never "would succeed" — a stale `DISPUTED` escrow rehearses true for an `EXPIRE` action the live run then fails — and a non-boolean `dryRun` throwing the named error with the `JSON.stringify` `BigInt`/circular `TypeError` wart stated plainly; `at` as a `Date`-or-canonical-string pin validated before screening, validated on dry runs too, and never affecting selection, which `now` and the budgets decide alone) — plus the reading rules: the fixed validation order (`opts` shape, action function, `at` pin, then screening, with an invalid `now` named rather than a bare `RangeError`), unknown `opts` keys ignored with no unknown-key gate, the synchronous action contract (an `async` action is not awaited, its post-`await` dispatch uncaptured and its rejection uncaught), per-escrow failure isolation with dispatch-then-throw keeping its dispatch but no `entry`, and empty results for an empty or all-fresh batch, closing with a rehearse-then-act worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README cents fee types table (2026-12-14, backlog #1752): the money-math FAQ now documents the fee calculator's integer-cents input/result pair checked field by field against `src/feeCalculator.ts` — `FeeInputsCents` (the four whole-cent money fields plus the plain-ratio `complexityMultiplier`, all echoed out) and `FeeBreakdownCents` (`adjustedBaseFeeCents` as the single half-up rounding of `baseFeeCents × complexityMultiplier`, `depositCents` as pool + adjusted − loyalty + oracle) — plus the reading rules: shape-first input gates (non-object/array, unknown keys including the dollar field names, non-negative safe-integer cents, finite-positive multiplier), all five fields required with the missing-money-field `TypeError` wart stated plainly, the exact-`BigInt` rational rounding (100¢ × 1.005 → 101¢ where the float dollar twin gives 1.00, agreement to the cent on ordinary inputs), the negative-deposit and safe-ceiling overflow errors with the adjusted fee checked before the sum, and the fresh-result guarantee, closing with the golden worked example (1,063,000¢). Documentation only; no `src/` change; test count unchanged (3595).

- README settlement report diff types table (2026-12-14, backlog #1749): the settlement section now documents the three `diffSettlementReports` result types checked field by field against `src/settlementReport.ts` — `SettlementReportDiff` as nineteen all-optional `{ from, to }` change keys under the absent-means-unchanged rule (identical reports diff to `{}`; currency/settlement-ref/refund-ref/release-path moves counting absent-versus-present as a change, the deposit breakdown comparing money at integer-cent precision with the `complexityMultiplier` exact, the three settlement figures counting one-sided presence as a change, `balanced` flips as their own entry, and the audit window plus terminal seq/hash), `SettlementReportPartiesDiff` (all three lists always present once `partiesChanged` is, added in `b`'s party order, removed and changed in `a`'s, each role at most once), and `SettlementReportPartyDiff` (the role plus detached `PartyLedger` copies, a row counting as moved on a label rename or a cent-precision move in inflow/outflow/net) — plus the reading rules: parties align by role so row reorder is not a change and a duplicate role compares by its first row, money compares at integer-cent precision throughout, both inputs are shape-checked first while the diff stays a comparison rather than a validation, and the call is pure with detached copies, closing with a balanced-flip-and-party-move worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README snapshot diff types table (2026-12-14, backlog #1746): the State machine section now documents the two snapshot-diff result types checked field by field against `src/stateMachine.ts` and `src/quorum.ts` — `EscrowSnapshotDiff` as eleven all-optional change keys (identical snapshots diff to `{}`; `stateChanged`/`deadlineChanged`/`depositCapChanged` carrying `from`/`to` with `undefined` → value counting as a change for the deadline and the cap, `historyAppended` as the appended seq range with detached entry copies, the four gate flips reported as plain booleans with absent and `false` the same gate-off state, and `rolePolicyChanged`/`idempotencyKeysChanged`/`idempotencyKeyFingerprintsChanged` as `true`-only flags under set semantics — role reorder/dedup and key reorder are not changes, a missing key field compares as the empty set/record, and a dropped fingerprint binding is reported even when the key set is byte-identical) and `QuorumSnapshotDiff` (threshold/signer-set/expiry-window moves with signer reorder not a change, the three approval lists present only when non-empty and in snapshot order, `approvalsModified` carrying the `b` version for same-identity content moves such as the in-place `verified` upgrade, and `approvalsChanged` always present so identical quorum snapshots diff to `{ approvalsChanged: false }` — the one deliberate departure from the absent-means-unchanged rule) — plus the reading rules: `v` is never reported, escrow history must be an append-only extension or the diff throws diverged (cross-escrow diffs throw too), both diffs shape-check first and stay comparisons rather than validations, the quorum side enforces no append-only lineage since revokes legitimately shrink the log, and both calls are pure with detached copies, closing with a worked milestone-step and fresh-vote example. Documentation only; no `src/` change; test count unchanged (3595).

- README webhook outbox types table (2026-12-14, backlog #1743): the Webhooks section now documents the five exported outbox types checked field by field against `src/webhooks.ts` — `SettlementWebhookOutboxEntry` as the accumulated per-pair record (the `(endpoint, eventId)` key halves, `attempts` capped at `maxAttempts` with pending below the cap and dead-lettered at it and `0` only for a redriven pair, `lastError` present only when the most recent recorded failure supplied one — truncated to `MAX_OUTBOX_ERROR_LENGTH` (1024) with the `…[truncated]` marker, cleared rather than left stale by an error-less failure, and dropped on redrive — and `lastAt` carrying the redrive time for a redriven pair), `SettlementWebhookOutboxStats` (`size` as `pending + deadLettered` and the `size` getter, both counts matching the `pending()`/`deadLetter()` populations, `totalAttempts` summing the capped per-pair counts as a cumulative failure count that stops counting a pair once delivered), `SettlementWebhookOutboxSnapshot` (exactly `{ v: 1, entries }`, plain JSON, no stored configuration or derived counts — the pending/dead-lettered boundary is re-derived against the restoring outbox's `maxAttempts`), `SettlementWebhookOutboxRetrySummary` (`attempted` as the run's `deliverOne` call count including throws and non-boolean resolutions, `stillPending`/`deadLettered` read from the ledger when the run ended with pre-existing dead letters counted but never attempted, `aborted` only on a signal stop, and `wouldRetry` present on dry runs only with an aborted dry run reporting an empty list), and `SettlementWebhookOutboxRetryDryRunEntry` (the `wouldRetry: true` literal meaning "in the pending selection", never "would succeed") — plus the reading rules: fresh copies from both list readers, the `acknowledged + stillPending + deadLettered` closure over the pairs tracked at run start, and the `attempts` versus `attempted` and cross-type `deadLettered` distinctions, closing with a stats-and-dry-run worked example. Documentation only; no `src/` change; test count unchanged (3595).

- README reconcile result types table (2026-12-14, backlog #1740): the settlement section now documents the three `reconcileSettlements` result types checked field by field against `src/settlementReport.ts` — `ReconcileSettlementsResult` as a five-way partition (all five groups always present, input order within each, the caller's own report/ledger objects held by reference, the four report-group lengths summing to the report count), `SettlementAmountMismatch` (`report`/`ledger` references, `reportAmount` as `totalOutflow` or a partial report's `partialSettlement.released` slice, `ledgerAmount` never `undefined` since an amount-less ledger row is a reference-only match, and `reason` present only for the partial-release basis with its exact pinned text), and `SettlementCurrencyMismatch` (exactly four fields, both codes never `undefined`, deliberately no amount fields) — plus the reading rules: the currency verdict runs first and stands alone (a code disagreement lands in `currencyMismatch` only, even when amounts also disagree, because cross-currency figures are not comparable and one bad pairing must not be counted twice; no conversion is ever performed), the amount verdict is taken at cent precision (`round2` on both sides, one cent is a mismatch, float noise is not), a hand-built `partially-released` report without `partialSettlement` falls back to `totalOutflow` with no `reason`, validation throws before any pairing, and an empty batch against an empty ledger returns five empty groups, closing with a worked chase-list example. Documentation only; no `src/` change; test count unchanged (3595).

- README settlement aging types table (2026-12-14, backlog #1737): the Core types section now documents the three `settlementAging` result types checked field by field against `src/stateMachine.ts` — `SettlementAgingResult` as a partition of the batch's non-terminal escrows (all four buckets always present, input order within each, terminal escrows in none, the pinned whole-day boundaries `0 <= ageDays < 7` / `7 <= ageDays < 30` / `ageDays >= 30`), `SettlementAgingEntry` as exactly `{ id, ageDays }` with `ageDays` the floored day count from the most recent `FUND` entry clamped at 0 for a future funding timestamp, and `UnknownSettlementAgingEntry` as `{ id }` alone — no fabricated `ageDays`, the unparseable-timestamp route noted as defensive since library-produced histories carry canonical timestamps, and no reason field distinguishing never-funded from unparseable — plus the reading rules: only a `FUND` (top-up) re-ages an escrow (`PARTIAL_RELEASE`, milestone, and dispute entries do not), every live state ages, the batch guard runs before the `now` guard, an empty batch returns four empty buckets, and each call returns fresh arrays of fresh entries. Documentation only; no `src/` change; test count unchanged (3595).

- README transition table shape (2026-12-13, backlog #1734): the State machine section now documents the `TransitionEdge` / `transitionTable()` contract checked line by line against `src/stateMachine.ts` — the three always-present fields (`from: EscrowState`, `event: EscrowEvent`, `to: EscrowState`, with `transition(from, event) === to` and self-loops as ordinary `from === to` edges), the legal-pair versus dispatch-payload distinction (an edge means the state/event pair is legal; amount, evidence, budget, and role-policy rules can still reject a particular dispatch), declaration-order semantics (states in table order with the terminal states contributing no edges, events in declaration order within a state, `allowedEvents(state)` returning exactly that state's edge events in the same order), the fresh-array guarantee (the underlying table is module-private and unexported), the single-source guarantee across `transition()` / `allowedEvents()` / `transitionTable()` / `stateDiagram()` (one rendered line per edge, first declared state as start, `--> [*]` lines for states with no outgoing edges), and `transitionTableJson()` as the canonical-JSON form pinned by the committed `test/__snapshots__/transitionTable.snapshot.json` snapshot, closing with a worked `FUNDED` edge-filter example. Documentation only; no `src/` change; test count unchanged (3595).

- README cents settlement types table (2026-12-13, backlog #1731): the settlement section now documents the five integer-cents input/result type pairs checked field by field against `src/settlement.ts` — `SettlementInputsCents`/`SettlementCents`, `PartialSettlementInputsCents`/`PartialSettlementCents` (fee on the released amount only, `remainingCents` the still-locked balance), `PartialReleasesInputsCents`/`PartialReleasesCents` (in-order tranches against the still-locked balance, referral credits on the first tranche only and rejected with no releases, per-tranche ledger plus batch totals), `RefundSettlementInputsCents`/`RefundSettlementCents` (full deposit to the sponsor, creator/platform/referrer always 0, `balanced` always true), and `ArbitrationSplitSettlementInputsCents`/`ArbitrationSplitSettlementCents` (fee on the creator share only, sponsor share the no-fee remainder, shares summing to the gross by construction) — under the shared input rules: whole-cents safe-integer money fields, `proFeeBps` an integer in [0, 10000], unknown keys rejected, the fee rounded once half-up in `BigInt` arithmetic, and a negative net throwing `net payout would be negative`. Documentation only; no `src/` change; test count unchanged (3595).

- README webhook delivery result types table (2026-12-13, backlog #1728): the Webhooks section now documents the three exported delivery result types checked field by field against `src/webhooks.ts` — `WebhookDeliveryResult` as the success-only single-delivery return (2xx `status`, `attempts` counting the initial attempt, no `ok`/`error` fields because every failure throws), every `SettlementWebhookEndpointResult` field (`url` exactly as supplied with `""` for a malformed entry, `ok`, `attempts: 0` for pre-flight failures and for endpoints still queued when the deadline fires, `status` present only when a response was received, `error` present only on failure with the deadline-timeout text replacing the plain abort text for deadline-stopped endpoints), and every `DeliverSettlementWebhookToManyResult` field (input-order `results`, `delivered`/`failed`, and `deadlineExceeded` true only when an `overallDeadlineMs` timer fired before every endpoint settled), closing with the `delivered + failed === results.length` invariant and the call-level-throws versus per-endpoint-results distinction. Documentation only; no `src/` change; test count unchanged (3595).

- README core types table (2026-12-13, backlog #1725): the State machine section now documents the three exported core types checked line by line against `src/stateMachine.ts` — the `EscrowState` union (8 states, with `RELEASED` / `REFUNDED` / `EXPIRED` terminal), the `EscrowEvent` union (11 events, including the `FUND` and `PARTIAL_RELEASE` self-loops from `FUNDED`), and every `EscrowHistoryEntry` field in declaration order (`seq` 1-based with no gaps, the `from`/`to` chain continuous from `CREATED`, canonical non-decreasing `at` timestamps, and the event-scoped optional fields: `amount` on `FUND` / `PARTIAL_RELEASE`, `evidence` on `VERIFY_PASS`, `settlementRef` on `RELEASE` / `ARBITRATE_SPLIT`, `refundRef` on `ARBITRATE_REFUND`, `splitCents` required on `ARBITRATE_SPLIT`, plus the `prevHash` / `hash` chain fields with `GENESIS_PREV_HASH` (`"GENESIS"`) as the genesis link and the legacy hashless-snapshot rule). Documentation only; no `src/` change; test count unchanged (3595).

- Benchmark row for the unspecified-currency fallback in the batch summary (2026-12-13, backlog #1722): `summarizeSettlementReports` now has a throughput row on its per-currency fallback path — the plain batch-summary row summarizes 3 currency-less reports plus an error entry but never asserts the `byCurrency` breakdown, so the grouping of currency-less reports under `UNSPECIFIED_SETTLEMENT_CURRENCY` (`"UNSPECIFIED"`) was unmeasured. The timed row re-summarizes a fixed mixed batch of 4 pre-built reports (released and refunded reports built with no currency, a released USD report on the golden 10,630, and a released EUR report on a 5,000 single-FUND deposit) and pins on every iteration the fallback bucket (2 reports, 21,260 deposit/inflow/outflow, 0 remaining), the USD bucket (1 report, 10,630), the EUR bucket (1 report, 5,000), the exact bucket key set, the top-level totals (36,890), the party ledgers (sponsor net -26,260, creator 24,947, platform 1,313), and the three buckets summing back to the top-level totals. The exported fallback constant is pinned to the hand-written `"UNSPECIFIED"` literal outside the timed loop, as are the fixture reports' own currency fields (absent on the two fallback reports, `"USD"`/`"EUR"` on the others), an all-unspecified batch pinned to a single UNSPECIFIED bucket (2 reports, 21,260), and the plain batch's 3 reports + 1 error pinned to the same single bucket at 31,890 with the error in no bucket. Measured 19,210 ops/sec (52.06 µs/op) on the 2026-12-13 run (Node v24.22.1, AMD EPYC 9D25), next to 76,839 ops/sec for the plain batch-summary row on the same run (4 successful reports summarized instead of 3 reports + 1 error entry, plus the per-iteration bucket assertions). Mutation verification (isolated scratch copy, since deleted): breaking the pinned fallback-bucket report count makes the bench exit 1 at the fixture check before any timing. No `src/` change; test count unchanged (3595); README Benchmarks prose, table, and measurement-date footnote synced.

- README settlement webhook payload and options tables (2026-12-13, backlog #1719): the Webhooks section now documents the receiver-facing contract in three tables checked line by line against `src/webhooks.ts` — every `SettlementWebhookPayload` field (name, type, meaning, and signature coverage: the signature covers the whole canonical JSON body, so every field present is signed, with `releasePath` and `currency` omitted entirely rather than serialized as `undefined` when they do not apply), the `SettlementWebhook` envelope (`sha256=<hex>` / `ed25519=<base64>`, `keyId` on the Ed25519 path only), all four `BuildWebhookOptions` (including the exactly-one-of `secret`/`signingKey` rule and the 256-character `eventId` cap), and all nine `VerifyWebhookOptions` (rotation `secrets`, the inclusive two-sided freshness gates, `requireEventId`, `now`, and the Ed25519 `publicKey` / `keyResolver` / `keyId` / `expectedKeyId` shapes with their fail-closed and mutual-exclusion rules), closing with the `verifySettlementWebhookStrict` defaults (`STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS` 300,000 ms, `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` 60,000 ms, `requireEventId: true`) and its anti-downgrade guard. The section's inline payload shape now also lists `currency?`, matching the canonical key order. Documentation only; no `src/` change; test count unchanged (3595).

- Benchmark row for the settlement-ref length cap in history parsing (2026-12-12, backlog #1716): the shared 256-character `MAX_SETTLEMENT_REF_LENGTH` guard now has a throughput row on its history-parsing path — the one `MAX_*` cap the #1710 rows' closing claim missed, because the guard sits in the history parser (and the idempotency-fingerprint record) as well as in dispatch. The timed row parses a fixed 4-entry RELEASED history (FUND of the golden 10,630 at the fixed base instant, SUBMIT_MILESTONE at BASE + 1s, VERIFY_PASS at BASE + 2s, RELEASE at BASE + 3s) whose RELEASE entry carries a 256-character settlementRef, starting from the serialized JSON text on every iteration and pinning the parsed entries entry-for-entry (canonical NDJSON form identical, the at-cap ref verbatim, and the RELEASE entry hash — the ref is hashed into the audit chain, so the chain re-verification over it is inside the timed region). Boundary sizes are hand-pinned literals (256 accepted, 257 rejected) and the exported `MAX_SETTLEMENT_REF_LENGTH` constant is pinned to 256 outside the timed loop, so a drift in the cap fails the bench instead of silently moving the fixture; also outside the timed loop, a 257-character settlementRef is pinned to the exact `invalid snapshot: history[3]: settlementRef must be at most 256 characters, got 257` parse rejection (the length check runs in the structural parse, before chain re-verification, so the cap error surfaces rather than a hash-chain error), and a fixed 3-entry REFUNDED history carrying a 256-character refundRef is pinned to parse accepted while its 257-character twin is pinned to the exact `invalid snapshot: history[2]: refundRef must be at most 256 characters, got 257` rejection — the same shared cap on both external references. Measured 3,018 ops/sec (331.29 µs/op) on the 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25), next to 7,359 ops/sec for the plain `parseEscrowHistory (4 entries, JSON text)` row on the same run. Mutation verification (isolated scratch copy, since deleted): breaking the pinned over-cap settlementRef rejection message makes the bench exit 1 at the fixture check before any timing. No `src/` change; test count unchanged (3595); README Benchmarks prose, table, and measurement-date footnote synced.

- Demo strict settlement webhook future-skew boundary readings (2026-12-12, backlog #1713): the strict-webhook demo segment now also pins the strict default future-side edge exactly — the named constant `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` (60,000 ms) is imported into `src/demo.ts` (previously it had no demo appearance, while its bench row landed under backlog #1689 and the max-age twin under #1701) and the same fixed signed main webhook is verified under injected receiver clocks with its payload 30 seconds ahead (verifies), exactly at the future-skew boundary (verifies, inclusive), and 1 ms past it (fails closed, signature alone still verifies under the legacy verifier), alongside the existing fresh / max-age boundary / 10-minute-stale / keyless readings. The boundary instants derive from the library default constant (exported fixtures `DEMO_WEBHOOK_STRICT_WITHIN_FUTURE_SKEW_NOW_MS` / `DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS` / `DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS`) and the readings are exposed on `DemoResult` (`webhookStrictMaxFutureSkewMs` / `webhookStrictWithinFutureSkew` / `webhookStrictAtFutureSkewBoundary` / `webhookStrictPastFutureSkewBoundary` / `webhookStrictFutureSkewSignatureOnly`); the segment's hand-pinned fixture check pins the constant's value and all future-side verdicts, so a drifted default fails the demo itself. The existing strict demo tests pin the fixtures, independent re-drives at 30 seconds / exactly 60 seconds / 1 ms past / 61 seconds ahead, golden lines, and two-run determinism (segment grows from 7 to 11 lines). Test count unchanged (3595); README demo narrative synced; no library change.

- Benchmark rows for the evidence and actor length caps (2026-12-12, backlog #1710): the 32,768-character VERIFY_PASS evidence guard and the 256-character dispatch-actor guard now have throughput rows sitting exactly on the cap — a submitted escrow (FUND of the golden 10,630 at the fixed base instant, SUBMIT_MILESTONE at BASE + 1s) dispatched VERIFY_PASS at BASE + 2s with a 32,768-character evidence reference per iteration (VERIFIED, three history entries, evidence pinned verbatim on the VERIFY_PASS entry and entry hash pinned, the at-cap evidence hashed into the audit chain inside the timed region) and a FUND of the golden 10,630 at the fixed base instant dispatched with a 256-character `actor` on a fresh escrow per iteration (FUNDED, one history entry, actor pinned verbatim and entry hash pinned). Boundary sizes are hand-pinned literals (32,768 / 256 accepted, 32,769 / 257 rejected) and the exported `MAX_EVIDENCE_LENGTH` / `MAX_ACTOR_LENGTH` constants are pinned to 32,768 / 256 outside the timed loops, so a drift in either cap fails the bench instead of silently moving the fixture; also outside the timed loops, a 32,769-character evidence is pinned to the exact `invalid dispatch: evidence must be at most 32768 characters, got 32769` rejection leaving the submitted escrow's state and history byte-identical (the at-cap evidence then passes on the same escrow), and a 257-character actor is pinned to the exact `invalid dispatch options: actor must be at most 256 characters, got 257` rejection leaving the escrow untouched (the at-cap actor then succeeds on the same escrow). With these two rows every `MAX_*` input cap in the library has a throughput row. Measured 2,526 ops/sec (395.85 µs/op) for the evidence row and 30,293 ops/sec (33.01 µs/op) for the actor row on the 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25), next to 3,400 ops/sec for the 32,768-character note dispatch row, 32,283 ops/sec for the 256-character idempotencyKey dispatch row, and 24,589 ops/sec for the requireVerifyEvidence VERIFY_PASS row on the same run. Mutation verification (isolated scratch copy, since deleted): breaking the pinned over-cap evidence rejection message makes the bench exit 1 at the fixture check before any timing. No `src/` change; test count unchanged (3595); README Benchmarks prose, table, and measurement-date footnote synced.

- Benchmark rows for the note and eventId length caps (2026-12-12, backlog #1707): the 32,768-character dispatch-note guard and the 256-character webhook-eventId guard now have throughput rows sitting exactly on the cap — a FUND of the golden 10,630 at the fixed base instant dispatched with a 32,768-character note on a fresh escrow per iteration (FUNDED, one history entry, note pinned verbatim and entry hash pinned, the at-cap note hashed into the audit chain inside the timed region) and a settlement webhook built for the fixed report with a 256-character `eventId` per iteration (payload event/eventId/escrowId/outcome/deposit/timestamp and the deterministic HMAC signature pinned). Boundary sizes are hand-pinned literals (32,768 / 256 accepted, 32,769 / 257 rejected) and the exported `MAX_NOTE_LENGTH` / `MAX_EVENT_ID_LENGTH` constants are pinned to 32,768 / 256 outside the timed loops, so a drift in either cap fails the bench instead of silently moving the fixture; also outside the timed loops, the at-cap webhook signature is pinned to verify under the legacy verifier, a 32,769-character note is pinned to the exact `invalid dispatch: note must be at most 32768 characters, got 32769` rejection leaving the escrow untouched (the at-cap note then succeeds on the same escrow), and a 257-character eventId is pinned to the exact `cannot build settlement webhook: 'eventId' must be at most 256 characters, got 257 for BENCH-001` rejection. Measured 7,458 ops/sec (134.08 µs/op) for the note row and 47,475 ops/sec (21.06 µs/op) for the eventId row on the 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25), next to 39,704 ops/sec for the 256-character idempotencyKey dispatch row and 50,792 ops/sec for the plain `buildSettlementWebhook` row on the same run; a first run the same day read lower under shared-host contention (5,012 / 44,529 ops/sec) and was superseded by this run. Mutation verification (isolated scratch copy, since deleted): breaking either pinned over-cap rejection message makes the bench exit 1 at the fixture check before any timing. No `src/` change; test count unchanged (3595); README Benchmarks prose, table, and measurement-date footnote synced.

- Benchmark rows for the escrow-id and idempotency-key length caps (2026-12-12, backlog #1704): the two 256-character caller-identifier guards now have throughput rows sitting exactly on the cap — a fresh `Escrow` constructed with a 256-character id per iteration (id pinned verbatim, CREATED, empty history) and a FUND of the golden 10,630 at the fixed base instant dispatched with a 256-character `idempotencyKey` on a fresh escrow per iteration (FUNDED, one history entry, key pinned verbatim in the snapshot's `idempotencyKeys`). Boundary sizes are hand-pinned literals (256 accepted, 257 rejected) and the exported `MAX_ESCROW_ID_LENGTH` / `MAX_IDEMPOTENCY_KEY_LENGTH` constants are pinned to 256 outside the timed loops, so a drift in either cap fails the bench instead of silently moving the fixture; also outside the timed loops, a 257-character id is pinned to the exact `invalid escrow: id must be at most 256 characters, got 257` rejection and a 257-character key to the exact `invalid dispatch options: idempotencyKey must be at most 256 characters, got 257` rejection, with the rejected key leaving the escrow untouched and unconsumed (the at-cap key then succeeds on the same escrow). Measured 1,497,674 ops/sec (0.67 µs/op) for the constructor row and 108,414 ops/sec (9.22 µs/op) for the dispatch row on the 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25), next to 27,958 ops/sec for the three-dispatch idempotencyKey hit/miss row on the same run. Mutation verification (isolated scratch copy, since deleted): breaking the pinned over-cap id rejection message makes the bench exit 1 at the fixture check before any timing. No `src/` change; test count unchanged (3595); README Benchmarks prose, table, and measurement-date footnote synced.

- Demo strict settlement webhook max-age boundary readings (2026-12-12, backlog #1701): the strict-webhook demo segment now also pins the strict default window edge exactly — at `at + STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS` (300,000 ms) the main webhook still verifies under `verifySettlementWebhookStrict` (the age gate is inclusive), 1 ms past the boundary the identical signed body is refused, and the signature alone still verifies at that expired instant under the legacy verifier, so the refusal is the age gate, not the signature. The boundary instants derive from the library default constant (exported fixtures `DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS` / `DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS`) and the three verdicts are exposed on `DemoResult` (`webhookStrictMaxAgeBoundary` / `webhookStrictMaxAgeExpired` / `webhookStrictMaxAgeSignatureOnly`); the existing strict demo tests pin the fixtures, independent re-verification, golden lines, and two-run determinism. Test count unchanged (3595); README demo narrative synced.

- Demo unspecified-currency segment (2026-12-12, backlog #1695): the demo now closes by releasing two escrows on the golden deposit and summarizing their reports side by side — one built with no `currency` input (the report carries no `currency` key) landing in the `UNSPECIFIED_SETTLEMENT_CURRENCY` (`"UNSPECIFIED"`) `byCurrency` bucket, one built with explicit `"USD"` in its own bucket, one report and 10630 of deposit per bucket — so a missing currency label is visibly never folded into a real currency. Readings are exposed on `DemoResult` (`unspecifiedCurrency`, fixtures pinned as `DEMO_UNSPECIFIED_CURRENCY_INPUTS`); two new demo tests pin the constant, fixtures, bucket keys, golden lines, order, and two-run determinism, and the batch-totals tail assertions now end at the new segment. Test counts 3593 -> 3595; README settlement-summary prose, demo narrative, and test counts synced.

- Demo note / settlementRef length-limits rows (2026-12-12, backlog #1692): the caller-string-length-limits demo segment now covers seven caps instead of five — dispatch `note` (`MAX_NOTE_LENGTH`, 32,768) and dispatch `settlementRef` (`MAX_SETTLEMENT_REF_LENGTH`, 256) each refuse a one-over-the-cap value with the pinned dispatch error and zero residue, then accept the exact at-cap value (the at-cap note rides the segment escrow's FUND entry; a branch escrow driven to VERIFIED refuses the overlong-ref RELEASE, then releases under the at-cap ref recorded verbatim). Readings are exposed on `DemoResult` (`limitsNoteError`, `limitsRefEscrow`, `limitsSettlementRefError`); the existing limits demo tests pin the new fixtures, errors, branch state, golden lines, and two-run determinism. Test count unchanged (3593); README demo narrative synced.

- Benchmark row for the strict webhook future-skew guard (2026-12-11, backlog #1689): `verifySettlementWebhookStrict` now has a future-side throughput row beside the age-side strict row — the injected clock is pinned 30 seconds before the fixed payload's `at`, so the payload sits 30 seconds in the future, inside the strict default `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` (60 seconds) guard, with only `secrets` and `now` passed so all three strict defaults resolve on every call and the future-skew gate is the binding one. Outside the timed loop, a clock 1 ms before the 60-second boundary is pinned to `false` while the signature itself still verifies under the legacy verifier, and a clock exactly at the boundary still verifies (inclusive); the guard window is read off the library default constant. Measured 74,310 ops/sec (13.46 µs/op) on the 2026-12-11 run (Node v24.22.1, AMD EPYC 9D25), next to 76,402 ops/sec for the age-side strict row on the same run. Mutation verification: pushing the fixture clock 61 seconds before the payload makes the bench fixture check exit 1 before any timing; restored afterwards. No `src/` change; test count unchanged (3593); README Benchmarks prose, table, and measurement-date footnote synced.

- Demo batch-totals segment (2026-12-11, backlog #1686): the demo now closes by driving four escrows on a fixed clock (still FUNDED 1000, RELEASED 2500, REFUNDED after a 200 tranche on 700 via a 1-of-1 quorum, FUNDED after a 150 tranche on 400) and reading the mixed batch through `totalDeposited` / `totalLocked` / `totalReleased` — deposited 4600, locked 1250, released 2850, returned 500, conserving as 4600 = 1250 + 2850 + 500, with per-escrow rows pinned (terminal escrows hold 0 locked; the refunded escrow counts only its pre-refund tranche as released). Readings are exposed on `DemoResult` (`batchTotals`, fixtures pinned as `DEMO_BATCH_TOTALS_INPUTS`); two new demo tests pin the fixtures, per-escrow rows, totals, conservation, golden lines, order, and two-run determinism. Test counts 3591 -> 3593; README demo narrative and test counts synced.

- Demo arbitration-split + staged partial-releases segment (2026-12-11, backlog #1683): the demo now closes by dividing the golden 10,630 deposit 70/30 in float dollars through `settleArbitrationSplit` (creator 7441, sponsor 3189, fee 372.05 on the creator share only, creator net 7068.95, total outflow 10630 balanced — agreeing with the earlier cents split at exactly x100) and settling three staged tranches [425200, 318900, 318900] against 1063000 cents through `settlePartialReleasesCents`, printing cumulative released and remaining per tranche until the final tranche clears the locked balance (total fee 53150, total net 1009850, remaining 0). Two new demo tests pin the fixtures, party figures, per-tranche ledger, golden lines, order, and two-run determinism.

- Keyed settlement-reports summary CSV (2026-12-11, backlog #1680): `renderSettlementReportsSummaryCsv(summary, { auditKey })` appends a `#mac:v1:<hex>` trailer line after the last table row — an HMAC-SHA256 over the domain-separated input `settlement-reports-summary-csv:v1\n` plus the plain CSV text, the same `auditKey` shape the keyed audit hash chain takes and the same trailer shape as the keyed single-report CSV (#1677), with a distinct domain tag so a trailer minted for one document kind never verifies as another — and `parseSettlementReportsSummaryCsv(text, { auditKey })` normalizes the transport noise the plain parser tolerates (BOM, CRLF/CR endings, trailing blank lines), compares the MAC in constant time before any CSV parsing, and only then runs the structural and arithmetic checks, so a correctly-signed but arithmetically wrong table still fails arithmetic. The plain rows stay byte-identical; a wrong key, a tampered total or MAC, a missing trailer, or a non-`v1` trailer all fail closed, and the two forms never accept each other, so a signed reconciliation import cannot silently downgrade to the unkeyed form. New `SettlementReportsSummaryCsvOptions` type exported from the index; README and SECURITY.md synced. Twenty-three new tests (`test/settlementReportsSummaryCsvKeyed.test.ts`: round-trip over a multi-outcome/multi-currency/error batch, trailer shape, independent HMAC recomputation, single-report-tag cross-refusal, byte-identical re-render, determinism, string/Buffer key interchange, tampered total/MAC and wrong-key refusal, plain↔keyed cross-refusal both ways, correctly-signed arithmetic/structure failures, unsupported version, malformed trailer, empty/mistyped key configuration errors both directions, key never in text, transport-noise tolerance, empty-summary round-trip, unkeyed behavior unchanged, non-string input). Test counts 3566 -> 3589.

- Keyed single-report CSV (2026-12-11, backlog #1677): `renderReportCsv(report, { auditKey })` appends a `#mac:v1:<hex>` trailer line after the `TOTAL` row — an HMAC-SHA256 over the domain-separated input `settlement-report-csv:v1\n` plus the plain CSV text, the same `auditKey` shape the keyed audit hash chain takes — and `parseSettlementReportCsv(text, { auditKey })` normalizes the transport noise the plain parser tolerates (BOM, CRLF/CR endings, trailing blank lines), compares the MAC in constant time before any CSV parsing, and only then runs the structural and arithmetic checks, so a correctly-signed but arithmetically wrong CSV still fails arithmetic. The plain rows stay byte-identical; a wrong key, a tampered figure or MAC, a missing trailer, or a non-`v1` trailer all fail closed, and the two forms never accept each other, so a signed bookkeeping import cannot silently downgrade to the unkeyed form. New `SettlementReportCsvOptions` type exported from the index; README and SECURITY.md synced. Twenty-one new tests (`test/settlementReportCsvKeyed.test.ts`: round-trip, trailer shape, independent HMAC recomputation, byte-identical re-render, determinism, string/Buffer key interchange, tampered figure/MAC and wrong-key refusal, plain↔keyed cross-refusal both ways, correctly-signed arithmetic/structure failures, unsupported version, malformed trailer, empty/mistyped key configuration errors both directions, key never in text, transport-noise tolerance, unkeyed behavior unchanged, non-string input). Test counts 3545 -> 3566.

- Demo minor-unit conversion + settlement-completeness segment (2026-12-11, backlog #1674): the demo now closes by round-tripping fixed amount vectors through `toMinorUnits` / `fromMinorUnits` cent-exactly (whole 10630 -> 1063000 -> 10630, cents 19.99 -> 1999 -> 19.99, negative -19.99 -> -1999 -> -19.99 sign-symmetric, and the float sum 0.1 + 0.2 = 0.30000000000000004 -> 30 -> 0.3, binary-float dust never a 31st cent), then printing the `isSettlementComplete` truth table over escrows the demo already drove (RELEASED true, REFUNDED true, still-FUNDED false, `{ exact: true }` agreeing on all three). Readings are exposed on `DemoResult` (`minorUnitConversions`, `settlementCompleteReadings`, vectors pinned as `DEMO_MINOR_UNIT_CONVERSION_VECTORS`); two new demo tests pin the vectors, truth table, exact lines, order, and double-run determinism. Test counts 3543 -> 3545; README demo narrative and test counts synced.

- Demo settlement-reports NDJSON transport segment (2026-12-11, backlog #1671): the demo now closes by shipping a three-entry batch (released / partially-released on the 4,252 tranche, remaining 6378 / the still-FUNDED escrow's per-entry error) with `settlementReportsToNdjson` as 3 plain canonical lines and again keyed (per-line `{ v: 1, escrowId, report|error, mac }` HMAC-SHA256 envelopes under a fixed demo-only audit key, the key never in the text); both `settlementReportsFromNdjson` imports deep-equal the batch and re-export byte-identically, and one flipped MAC character on line 1 is refused with `invalid ndjson: line 1: mac mismatch`. Batch, both texts, both imports, and the tamper error are exposed on `DemoResult` (`reportsNdjson*`); two new demo tests pin the batch, line counts, MAC shape, exact lines, order, and double-run determinism. Test counts 3541 -> 3543; README demo narrative and test counts synced.

- Benchmark rows for the batch totals (2026-12-11, backlog #1668): `totalDeposited` and `totalLocked` now have throughput rows over one fixed mixed batch of five escrows (funded / partially-released after a 4,000 tranche / released / refunded on the golden 10,630, plus one never-funded escrow), each iteration pinning the hand-computed total (deposited 42,520 with terminal escrows included; locked 17,260 with terminal escrows at 0), with the empty batch and duplicate-id guard pinned outside the timed loops. Measured 88,244 and 131,411 ops/sec on the 2026-12-11 run (Node v24.22.1, AMD EPYC 9D25); README Benchmarks prose, table, and date footnote synced. No `src/` change; test count unchanged (3541).

- Demo settlement-position segment (2026-12-11, backlog #1665): the demo now closes by printing `settlementPosition` triples for three escrows on the golden 10,630 deposit — funded-only `{ funded: 10630, released: 0, locked: 10630 }`, after a 4,000 PARTIAL_RELEASE tranche `{ funded: 10630, released: 4000, locked: 6630 }`, and fully RELEASED `{ funded: 10630, released: 0, locked: 0 }`, pinning the terminal non-additivity (the terminal leg is not a tranche; read `locked`, not `funded - released`). Readings are exposed on `DemoResult` (`settlementPositionFunded` / `settlementPositionPartial` / `settlementPositionReleased` plus the three escrows); two new demo tests pin the triples, exact lines, order, and double-run determinism. Test counts 3539 -> 3541; README demo narrative and test counts synced.

### Documentation

- README snapshot-envelope section (2026-12-12, backlog #1698): the State machine section now documents the snapshot `v` field next to the hash-chain prose — `toJSON()` always writes `v: SNAPSHOT_VERSION` (currently `1`, exported from the package entry) as the first field; `Escrow.fromJSON()` accepts a missing `v` as a legacy pre-versioning snapshot and re-export upgrades it to `v: 1`; any present `v` that is not exactly the number `1` (`2`, `0`, `"1"`, `null`) is rejected with `invalid snapshot: unsupported snapshot version <value>`, and the version gate runs before the unknown-field, structural, and hash-chain checks so an unknown future format reports its version rather than corruption (`diffEscrowSnapshots` applies the same gate to both sides). Every claim was checked against `src/stateMachine.ts` and `test/snapshotVersion.test.ts`. No `src/` change; test count unchanged (3595).

- SECURITY.md now states that split amounts are caller-asserted, not quorum-endorsed (2026-12-03, backlog #1554): `QuorumStatementScope` binds only the escrow id and the outcome (`"split"`) — it has no amount field — so a quorum scoped to a split endorses the outcome "split" and never a particular division, and `dispatchArbitration(..., { split })` forwards `opts.split` verbatim, checking only that the two shares sum exactly to the still-locked balance; a caller with dispatch rights can therefore take a quorum that voted "split" and settle 99/1. `buildSettlementReport` likewise trusts the `splitCents` on the `ARBITRATE_SPLIT` entry — its sum check is an arithmetic guardrail, not an endorsement of the division — so the division must be obtained from the arbitration decision record out of band before dispatching, and a balanced report must never be read as approval of the split. Three new tests (`test/splitAmountsCallerAsserted.test.ts`: a split-scoped quorum dispatches 99/1, the same quorum shape dispatches 1/99 as readily, and the report accepts 50/50 legs summing to the locked remainder). No `src/` change: the tests pin by-design behavior. Test counts 3230 -> 3233; README arbitration section mirrors the note.

- SECURITY.md "Deliberately NOT here" multi-sig bullet corrected (2026-12-04, backlog #1569): it still claimed the repo only counts approvals and verifies no signatures, which has been false since `approveSigned()` landed (backlog #1389) — per-signer Ed25519 verification exists, entries are marked `verified: true`, the HMAC-signed snapshot envelope preserves the flags, and `dispatchArbitration` can gate on verified votes only (`requireVerifiedApprovals: true`). The bullet now draws the still-true line instead: no threshold signature scheme and no on-chain multi-sig contract, votes are verified one signer at a time, and a plain `approve()` claim still counts unless the verified-only gate is opted into. README quorum FAQ cross-checked to the same wording. No `src/` change; test count unchanged (3272).

- SECURITY.md Scope sentence corrected after Ed25519 webhook signing landed (2026-12-04, backlog #1580): it still limited Ed25519 to opt-in signed quorum approvals (`approveSigned()`), while backlog #1567 added opt-in Ed25519 webhook signing/verification (`buildSettlementWebhook` / `verifySettlementWebhook` with a `signingKey` / `publicKey` or `keyResolver`). The Scope sentence now names both Ed25519 uses, and the webhook-verification bullet now covers the malformed-`ed25519=` fail-closed shape (neither scheme prefix, or a value that does not decode to exactly 64 bytes) alongside the HMAC one, and the throwing cases now include a caller-supplied `publicKey` that is not an Ed25519 public key (a bad `keyResolver` return still fails closed as `false`). The rest of the file was grepped for HMAC-only leftovers; the remaining HMAC mentions are the HMAC-signed envelopes and the keyed audit hash chain, which really are HMAC. No `src/` change; test count unchanged (3305).

- README Benchmarks table refreshed from a full `npm run bench` re-run (2026-12-04, backlog #1581, Node v24.22.1 on AMD EPYC 9D25): the three rows #1449 left stale now read 18 edges / 25 lines with this run's real numbers (`transitionTableJson` 16,932 ops/sec, `transitionTable` 31,555 ops/sec, `stateDiagram` 17,110 ops/sec), all 144 rows refreshed from the same run, and two tail rows reordered to the bench's current print order. The Benchmarks prose was corrected in the same pass — 8 states × 11 events / 18 legal edges, last edge DISPUTED → RELEASED via ARBITRATE_SPLIT, 25 diagram lines — and the `requireVerifiedApprovals` paragraph's same-run figures updated to this run (plain arbitration 13,424 ops/sec, `approveSigned` 714.6 ops/sec). Numbers are machine-local measurements, not guarantees. No `src/` change; test count unchanged (3305).

### Fixed

- NDJSON import cross-checks the envelope `escrowId` against the report's own `escrowId` (2026-12-10, backlog #1652, the escrow-side mirror of dataquest's #1651): `settlementReportsFromNdjson` used to validate each side on its own, so a line whose envelope said ESC-A and whose report said ESC-B imported without complaint and a caller filing by the envelope `escrowId` would silently attribute ESC-B's figures to ESC-A. A success line now throws `invalid ndjson: line N: envelope escrowId "A" does not match report escrowId "B"` after the existing shape and ledger-arithmetic checks, so the check costs nothing on the export path and a failure entry (`{ escrowId, error }`, no report) is unaffected. The JSDoc honest-limit note is updated and the README NDJSON paragraph gains the rule. Ten new tests (`test/settlementReportsNdjsonEscrowIdCrossCheck.test.ts`) pin the rejection naming the physical line and both ids, the rejection even when the figures add up (balanced 10630 report), matching-pair import, failure-entry immunity, the library-built export round-trip, blank-line and CRLF line numbers, and the ordering (envelope check first, shape error before the cross-check). Mutation verification (isolated scratch copy, since deleted): removing the cross-check turns exactly 5 of the 10 new tests red (the five rejection cases). Test counts 3497 -> 3507; no bench change.

- Batch partial releases no longer mislabel an overflow (2026-12-04, backlog #1566): `settlePartialReleases` now fails with the canonical `settlement computation overflowed: inputs too large` in two places where the cent rounding itself overflows — the cumulative total (`round2(cumulative + released)` on a 1e308 tranche, previously reported as the misleading `cumulative released Infinity exceeds gross 1e+308 …`) and the per-tranche still-locked balance (`round2(gross - cumulative)` on a 1e308 gross, previously handed to the delegated helper as a non-finite gross, so it reported `gross must be a finite non-negative number` even though the caller's gross was finite). The single-release path already failed closed: `settlePartialRelease` delegates to `settleRelease` for the fee/net overflow and guards `remaining` itself, but no test proved any of it. Twelve new tests (`test/settlePartialReleaseOverflow.test.ts`: 1e308 full release at 0/500/10000 bps all throw the overflow error, a 1e306 release out of a 1e308 gross overflows only in `remaining`, both batch overflow shapes with no partial result, a finite over-pay still taking the cumulative route, a 1e308-scale cents split rejected at the safe-integer gate, a `MAX_SAFE_INTEGER` split settling exactly and balanced, the 10630/500bps golden vector unchanged, a 1e15 gross still settling, and a finite negative net still taking the negative route). Mutation verification (isolated scratch copies, since deleted): neutralizing the `remaining` finite check turns exactly the `remaining` test red (11/12 pass, re-verified by the main agent); neutralizing both new batch guards turns exactly the two batch tests red, each failing with the old misleading message. Test counts 3246 -> 3258; README overflow section mirrors the new guards.

- Minor-units text functions now fail loudly outside the safe range (2026-12-03, backlog #1564): `parseMinorUnits` rejects any input carrying more than 19 digits before any regex or `BigInt` work, with a short fixed message that never echoes the input — a 200,000-digit input used to pay for the whole `BigInt` conversion (191 ms, past the 50 ms parse budget) and come back with a ~200,000-character error message; rejection is now well under the budget — and the two remaining rejection paths quote at most the first 32 characters of the input, so an error message can never embed an unbounded caller-supplied string. `formatMinorUnits` throws `minor units must be a safe integer` on a non-safe integer instead of printing float dust (`1e23` used to render as `"999999999999999900000.92"`, a string `parseMinorUnits` then refused, so the round-trip only ever held inside the safe range). Eleven new tests (`test/minorUnitsBoundaries.test.ts`: 200,000-digit / with-fraction / letters-only / trailing-letter fast rejections with short fixed messages, the fixed cap message byte-identical across inputs, 17–19-digit inputs at the overflow gate, the 16-digit safe-range boundary still parsing exactly, `1e23` and one-past-`MAX_SAFE_INTEGER` throwing, fractional input keeping its old message, golden vectors unchanged including `MAX_SAFE_INTEGER` and `-0` → `0`); the existing `parseMinorUnits` safe-range test now expects the cap message for a 20-digit whole part. Mutation verification (isolated scratch copy, since deleted): removing the digit cap / the safe-integer guard turns the new tests red. Test counts 3233 -> 3244; README "How precise is the money math?" FAQ mirrors both guards.

### Added

- Benchmark rows for the settlement-report NDJSON transport (2026-12-10, backlog #1662): `settlementReportsToNdjson` and `settlementReportsFromNdjson` each get a bench row over a fixed 5-result mixed batch (released / refunded / partially-released with 9,630 remaining / expired on the golden 10,630 deposit, plus one per-entry error for a still-FUNDED escrow) — the escrow-side peers of the dataquest NDJSON rows. The export row pins the emitted text byte-identical to the module-load fixture on every iteration; the import row pins every result's id, outcome, deposit, balance flag, partial remainder, and error text against hand-written expectations; export -> import -> export is pinned byte-stable outside the timed loops. Measured on the 2026-12-10 run (Node v24.22.1, AMD EPYC 9D25): export 12,481 ops/sec (80.12 µs/op), import 27,886 ops/sec (35.86 µs/op). Mutation verification: corrupting the hand-pinned partial remainder (9,630 -> 9,631) makes the bench fixture check exit non-zero before any timing; restored afterwards. No `src/` change; test count unchanged (3539); README Benchmarks prose, table, and measurement-date footnote synced.

- Batch still-held reader `totalLocked(escrows)` (2026-12-10, backlog #1659): the third batch total beside `totalDeposited` / `totalReleased`, summing `lockedBalanceFromHistory` per escrow (the batch form of `settlementPosition(escrow).locked`) so a reconciliation screen no longer hand-rolls the guard loop for the still-held figure. An unfunded escrow contributes 0 while a FUND recorded without an amount throws the delegated reader's `settlement requires a FUND amount`; a terminal escrow (RELEASED, split, REFUNDED, EXPIRED) contributes 0 because the terminal leg moved the whole remainder out; a non-terminal escrow contributes deposit plus top-ups minus PARTIAL_RELEASE tranches. Same batch guards as its siblings (non-array / non-`Escrow` / duplicate id fail fast with named errors), cent-rounded accumulation, and a `total locked computation overflowed: inputs too large` fail-fast instead of `Infinity`; pure, exported from `src/index.ts`. Fourteen new tests (`test/batchTotals.test.ts`: empty and unfunded batches, mixed funded/partial/terminal hand-reconciliation, top-ups, disputed still holding, guard errors, amountless FUND, single and cumulative legacy-giant overflow, the `totalLocked === Σ settlementPosition(e).locked` identity, purity with the hash chain still verifying, cent-exact 0.1 + 0.2 accumulation). Test counts 3525 -> 3539; README batch-totals sentence now describes the trio.

- Settlement-report NDJSON batch transport now has a keyed (HMAC) form (2026-12-10, backlog #1656): `settlementReportsToNdjson(results, { auditKey })` / `settlementReportsFromNdjson(text, { auditKey })` wrap each line in an HMAC-SHA256 envelope `{ v: 1, escrowId, report|error, mac }` — the last report exit without a keyed form, after the single-report JSON (#1646) and the batch summary JSON. The MAC is over the canonical JSON of the line without `mac` (version, envelope `escrowId`, and payload all covered; keys sorted recursively, so export -> import -> export is byte-identical), compared in constant time, with the same `auditKey` shape the keyed audit hash chain takes (a non-empty string or Buffer, never written into the text; an empty or mistyped key is a configuration error on both sides). Import checks each line's envelope before any result parsing (only the envelope fields, `v` exactly `1`, `mac` a 64-character lowercase hex string), verifies the MAC, and only then runs the existing envelope / shape / ledger-arithmetic / duplicate / `escrowId` cross-checks, so a correctly-signed but malformed line still reports the structural error; a wrong key, a tampered amount, `error`, `escrowId`, version, or MAC, or any extra line field (including a smuggled key) all throw `invalid ndjson: line N: …`, a non-finite figure (`1e999`) reports as a MAC mismatch, and the two forms never accept each other, so a signed import cannot silently downgrade to the unkeyed form. An empty batch still exports to the empty string and an empty document still throws on import, keyed or not. `src/index.ts` exports the new `SettlementReportsNdjsonOptions` type. Eighteen new tests (`test/settlementReportsNdjsonKeyed.test.ts`: keyed round-trip with the error entry, byte stability, independent-HMAC verification over an independently reimplemented canonical JSON, wrong-key rejection, plain/keyed cross-rejection both ways, amount/error/escrowId tamper, version and MAC tamper shapes, smuggled-key field, key never in text, string/Buffer equivalence, empty batch/document pinning, empty/mistyped-key configuration errors, unkeyed regression, correctly-signed arithmetic-broken and escrowId-mismatched lines still rejecting, duplicate escrowId, `1e999` as MAC mismatch, independent copies). Test counts 3507 -> 3525; README NDJSON paragraph and SECURITY.md mirror the envelope and its honest limit (authenticates each line, does not re-verify the audit histories, carries no expiry).

- Single settlement report JSON now has a keyed (HMAC) form (2026-12-09, backlog #1646, the single-report mirror of the keyed summary JSON #1634): `renderReportJson(report, { auditKey })` / `parseSettlementReportJson(text, { auditKey })` wrap the report in an HMAC-SHA256 envelope `{ v: 1, report, mac }` — the same `{ v: 1, <payload>, mac }` shape as the signed-snapshot envelopes and the keyed summary JSON, the same `auditKey` shape the keyed audit hash chain takes (a non-empty string or Buffer, never written into the text), and the MAC is over the canonical JSON of the report (keys sorted recursively, so a reordered document still verifies) compared in constant time. The envelope payload is the canonical-order copy of the report, so rendering the same report twice is byte-identical regardless of the caller's key order, and an explicit-`undefined` optional field round-trips the way the plain renderer drops it. The envelope is checked before any report parsing (exactly the three fields, `v` exactly `1`, `mac` a 64-character lowercase hex string); a wrong key, a tampered report or MAC, a non-`1` version, or any extra envelope field (including a smuggled key) all throw with the parse prefix, and a correctly-signed but malformed report still reports a shape error rather than a silent accept; the two forms never accept each other, so a signed import cannot silently downgrade to the unkeyed form. A figure that cannot be canonicalized (a non-finite number, which `JSON.parse` reads from `1e999`) can never carry a valid MAC and reports as a MAC mismatch rather than leaking a canonicalization error. This is the report-document layer, distinct from the per-report batch audit chain (`settlementReportsBatchAuditKey`), which chains the individual reports, and from the keyed summary JSON (#1634), which MACs the summary document. Twenty-four new tests (`test/settlementReportJsonKeyed.test.ts`: keyed round-trip, byte-identical re-render, determinism, string/Buffer key equivalence, independent-HMAC verification over an independently reimplemented canonical JSON, key never in text, wrong-key / report-tamper / party-ledger-tamper / MAC-tamper rejections, keyed-without-key and plain-with-key rejections, version gate for `2` and `"1"`, smuggled-key rejection, missing-mac and wrong-shape-mac rejections, non-object envelope rejection, key-order-insensitive verification, empty/mistyped-key configuration errors on both sides, unkeyed golden-bytes regression, `1e999` as MAC mismatch, correctly-signed-but-malformed report reporting a shape error, independent second-parse copy, explicit-undefined optional field round-trip). Mutation verification (isolated scratch copy, since deleted): neutralizing the constant-time MAC comparison turns exactly the MAC-dependent tests red. Test counts 3473 -> 3497; README settlement section and SECURITY.md mirror the envelope and its honest limit (authenticates the document, does not re-verify the audit history, carries no expiry).

- Structured single-instance settlement position `settlementPosition(escrow)` now has a measured throughput baseline (2026-12-09, backlog #1644, the escrow-side peer of dataquest's `remainingOwed` row): `bench/bench.ts` gains a `settlementPosition (3 escrows: funded/partially-released/released)` row over three fixed live escrows — a FUNDED escrow (the golden 10,630 funded, never settled), a FUNDED escrow after one PARTIAL_RELEASE tranche of 4,000, and a RELEASED escrow (the golden 10,630 funded, milestone submitted, verified, released) — measured at ~57,433 ops/sec (17.41 µs/op), against 170,830 ops/sec on the same run for the `isSettlementComplete` row. Every timed iteration calls the reader once per escrow and pins all three numbers per escrow, both against the hand-pinned triple and against the three history-level helpers (`depositAmountFromHistory` / `releasedAmountFromHistory` / `lockedBalanceFromHistory`) item by item; the RELEASED triple pins the reader's honest limit — the terminal leg is not a tranche, so `locked` reads 0 while `released` stays 0 and the triple does not add up after settlement. The row runs ~3× slower than the predicate row because each call pays the history getter's defensive copy plus three full history scans, where the predicate pays one locked-balance scan per escrow. Mutation verification (changing the pinned partial-release `locked` expectation from 6630 to 6631 in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: settlementPosition fixture: settlementPosition triples differ from the hand-pinned expectations` — scratch deleted). Test count unchanged (3473); README Benchmarks gains the measured row; no `src/` change.

- Minor-unit conversions `toMinorUnits` / `fromMinorUnits` now have measured throughput baselines (2026-12-09, backlog #1642, the escrow-side peers of dataquest's `toMinorUnits` / `fromMinorUnits` row, split into one row per direction): `bench/bench.ts` gains a `toMinorUnits (12-vector corpus)` row and a `fromMinorUnits (12-vector corpus)` row over the same fixed 12-vector corpus the #1165 display/parse row formats, read in major units — zero, a single cent, the sub-yuan and one-yuan boundaries, the golden 10,630, their negatives, a large 12,345,678,901.23, and the safe-range boundary 90,071,992,547,409.91, whose literal collapses to the double 90,071,992,547,409.9 for a count of 9,007,199,254,740,990 — measured at ~1,192,210 ops/sec (0.84 µs/op) and ~7,093,792 ops/sec (0.14 µs/op). Every timed iteration converts one vector (rotating through the corpus) and pins the result against its hand-computed expectation; the to-direction runs ~6× slower than the from-direction because it pays the exact BigInt decimal path while the from-direction is a single division. Outside the timed loop, the 0.333 rounding probe (33, never truncate) and the 33 → 0.33 round-trip are pinned, a non-finite input and an amount past the safe-integer range are pinned to the exact overflow errors, and a fractional minor-unit input is pinned to the exact integer error. Mutation verification (changing the pinned 0.01 → 1 expectation to 2 in an isolated scratch copy: the bench exits 1 at the fixture build with `benchmark self-check failed (fixture build): toMinorUnits(0.01): expected 2, got 1` — scratch deleted). Test count unchanged (3473); README Benchmarks gains the two measured rows; no `src/` change.

- Settlement-complete predicate `isSettlementComplete(escrow)` now has a measured throughput baseline (2026-12-09, backlog #1640, the escrow-side peer of dataquest's `isSettlementComplete` row): `bench/bench.ts` gains an `isSettlementComplete (3 escrows: released/refunded/funded)` row over three fixed live escrows — a RELEASED escrow (the golden 10,630 funded, milestone submitted, verified, released), a REFUNDED escrow (the same funding, milestone submitted, verification failed, arbitrated refund), and a FUNDED escrow (the golden 10,630 funded, never settled) — measured at ~240,447 ops/sec (4.16 µs/op), against 710,151 ops/sec on the same run for the `lockedBalanceFromHistory` row. Every timed iteration calls the predicate once per escrow and pins all three verdicts (true, true, false); the row is slower than the locked-balance row because each iteration runs the predicate three times and each call pays the history getter's defensive copy plus the locked-balance scan. Outside the timed loop, a hand-restored RELEASED escrow whose FUND entry carries no amount is pinned to throw the named `settlement requires a FUND amount …` error, and a DISPUTED escrow (funded, then disputed — non-terminal) is pinned to read false. Mutation verification (changing the pinned FUNDED expectation from false to true in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: isSettlementComplete fixture` — scratch deleted). Test count unchanged (3473); README Benchmarks gains the measured row; no `src/` change.

- Settlement-complete predicate gains an exact mode (2026-12-09, backlog #1637, the escrow-side peer of dataquest's `isSettlementComplete(task, { exact })`): `isSettlementComplete(escrow, { exact: true })` additionally requires the settlement to conserve the deposit to the cent — it builds the settlement report for the escrow (`buildSettlementReport`, the same builder the report / CSV / webhook paths use) and requires its `balanced` flag (`totalInflow === deposit && totalOutflow === deposit`). The default predicate cannot see a shortfall — the locked balance is 0 for any terminal history — so a hand-restored terminal history whose released tranches sum to less than the deposit still read complete; in practice only a sub-cent amount in a legacy restored history can fail exact (dispatch rounds every amount to cents since backlog #542), e.g. a RELEASED escrow restored with a FUND of 100.005 reads complete by default but fails exact (party totals 100.01 against a deposit of 100.005). The report needs a fee rate the escrow never records, so the check uses the 5% golden rate; the verdict does not depend on it (the fee only moves money between the creator and platform rows, and cent-rounded party totals can never equal a sub-cent deposit at any rate), and the report's `deposit` breakdown is synthesized from the funded total because the history records only the total — only `balanced` is read back. When the report cannot be built from the history at all (broken hash chain, over-released tranches, split shares that do not sum to the locked remainder), exact fails closed to false instead of throwing; callers needing the reason build the report themselves. One honest asymmetry: a REFUNDED escrow restored with the same sub-cent FUND and no prior tranches still passes exact, because the refund branch returns the raw deposit verbatim — a full refund of the exact sub-cent amount really does conserve it. Twenty new tests (`test/isSettlementCompleteExact.test.ts`: plain RELEASE, ARBITRATE_RELEASE, ARBITRATE_SPLIT, ARBITRATE_REFUND, RELEASE after prior tranches, REFUNDED after a prior tranche, split after a prior tranche, top-up then RELEASE, FUNDED / DISPUTED / EXPIRED exact-false, default-behavior agreement across no-opts / `{ exact: false }` / `{}`, sub-cent FUND RELEASED default-true exact-false with the report totals pinned, sub-cent FUND REFUNDED exact-true, sub-cent FUND plus sub-cent tranche REFUNDED exact-false, over-released sub-cent tranche failing closed, non-boolean `exact` and non-object `opts` named errors, non-Escrow with opts, purity with the chain still verifying). Mutation verification (isolated scratch copies, since deleted): neutralizing the `balanced` read turns exactly the two tests asserting exact-false on a buildable-but-unbalanced report red (18/20 pass); making the unbuildable-report catch rethrow turns exactly the over-released-tranche test red (19/20 pass). Test counts 3453 -> 3473; README reconciliation section mirrors the option and its limits.

- Settlement-reports summary JSON now has a keyed (HMAC) form (2026-12-09, backlog #1634, the escrow-side mirror of dataquest's keyed task-settlements summary #1622): `renderSettlementReportsSummaryJson(summary, { auditKey })` / `parseSettlementReportsSummaryJson(text, { auditKey })` wrap the summary in an HMAC-SHA256 envelope `{ v: 1, summary, mac }` — the same `{ v: 1, <payload>, mac }` shape as the signed-snapshot envelopes, the same `auditKey` shape the keyed audit hash chain takes (a non-empty string or Buffer, never written into the text), and the MAC is over the canonical JSON of the summary (keys sorted recursively, so a reordered document still verifies) compared in constant time. The envelope is checked before any summary parsing (exactly the three fields, `v` exactly `1`, `mac` a 64-character lowercase hex string); a wrong key, a tampered summary or MAC, a non-`1` version, or any extra envelope field (including a smuggled key) all throw with the parse prefix, and a correctly-signed but malformed summary still reports a shape error rather than a silent accept; the two forms never accept each other, so a signed import cannot silently downgrade to the unkeyed form. A figure that cannot be canonicalized (a non-finite number, which `JSON.parse` reads from `1e999`) can never carry a valid MAC and reports as a MAC mismatch rather than leaking a canonicalization error. This is the summary-document layer, distinct from the per-report batch audit chain (`settlementReportsBatchAuditKey`), which chains the individual reports; the single-report keyed JSON (`renderReportJson`) stays out of scope. Eighteen new tests (`test/settlementReportsSummaryJsonKeyed.test.ts`: keyed round-trip, byte-identical re-render, envelope shape, determinism, string/Buffer key equivalence, key never in text, wrong-key / summary-tamper / MAC-tamper rejections, keyed-without-key and plain-with-key rejections, version gate for `2` and `"1"`, smuggled-key rejection, empty/mistyped-key configuration errors on both sides, unkeyed golden-bytes regression, `1e999` as MAC mismatch, correctly-signed-but-malformed summary reporting a shape error, key-order-insensitive verification). Mutation verification (isolated scratch copy, since deleted): neutralizing the constant-time MAC comparison turns exactly the three MAC-dependent tests red (15/18 pass). Test counts 3435 -> 3453; README settlement section and SECURITY.md mirror the envelope and its honest limit (authenticates the document, does not re-verify the audit histories, carries no expiry).

- Single-target settlement webhook delivery through the injected `fetchImpl` / `sleepImpl` options now has a measured throughput baseline (2026-12-09, backlog #1632, sequenced after #1625): `bench/bench.ts` gains a `deliverSettlementWebhook (injected sleep)` row over the same fixed settled report's signed webhook delivered alone to the same fixed endpoint as the plain single-target row, but through the injected options instead of the global `fetch` and the default `setTimeout` sleep — a fake `fetchImpl` answering 200 immediately and a no-op `sleepImpl` recording every wait — measured at ~38,956 ops/sec (25.67 µs/op), against 75,059 ops/sec on the same run for the plain single-target row. Every timed iteration pins the delivery result (`{ status: 200, attempts: 1 }`), exactly one captured call to the pinned URL, the captured body byte-identical to the signed body, the captured `X-Signature` equal to the `buildSettlementWebhook` product's signature and verifiable over the captured body under the bench secret, and the injected sleep never asked to wait; the row is slower than the plain row because the per-iteration check verifies the signature instead of only comparing it byte-for-byte — the same delivery-plus-verify shape the Ed25519 single-target row already measures. Outside the timed loop, a persistent-500 script (backoffMs 0, retries 2) is pinned to the exact exhaustion message after exactly 3 captured calls, with the injected sleep asked for exactly the two backoff waits (0 ms each), proving the retry path really went through the injected sleep. Mutation verification (changing the pinned expected status from 200 to 201 in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: deliverSettlementWebhook injected sleep` — scratch deleted). Test count unchanged (3435); README Benchmarks gains the measured row; no `src/` change.

- Standalone `replay()` event-sourced reader now has a measured throughput baseline (2026-12-09, backlog #1631, the escrow-side peer of dataquest's `replay` row): `bench/bench.ts` gains a `replay (8-entry history)` row over the fixed 8-entry staged-funding history the NDJSON rows use (5 FUND dispatches summing to the golden 10,630, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE) — measured at ~6,226 ops/sec (160.63 µs/op), against 3,855 ops/sec on the same run for the `Escrow.fromHistory` row. Every timed iteration pins the RELEASED final state; the empty log (CREATED), the 7-entry VERIFIED prefix, and a detached tampered copy (second FUND amount altered from 300 to 301) rejected with the hash-chain error are pinned once outside the timed loop. The row runs faster than the rebuild row because `replay` only returns the final state instead of rebuilding a live escrow — the same full validation and chain re-verification, minus the rebuild. Mutation verification (changing the pinned final-state expectation from RELEASED to REFUNDED in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: replay fixture` — scratch deleted). Test count unchanged (3435); README Benchmarks gains the measured row; no `src/` change.

- Structured single-instance settlement position `settlementPosition(escrow)` (2026-12-09, backlog #1630, the escrow-side peer of dataquest's `remainingOwed(task)`): a pure function in `src/settlementReport.ts`, exported from `src/index.ts` with its `SettlementPosition` type, returning `{ funded, released, locked }` for one escrow — the total funded (every FUND entry's amount, initial deposit plus top-ups), the total released in PARTIAL_RELEASE tranches, and the still-locked remainder — so a caller holding an instance no longer imports the three history-level readers and passes `escrow.history` to each by hand. Pure delegation, no new summation logic (`depositAmountFromHistory` / `releasedAmountFromHistory` / `lockedBalanceFromHistory`, each labelled with the escrow id), inheriting the terminal locked-is-0 model as-is. Two honest consequences documented in the JSDoc and the README reconciliation section: before any terminal event the triple adds up (`funded === released + locked`), but after one it does not — `locked` drops to 0 while `released` stays at the tranche total, because the terminal leg is not a tranche, so a RELEASED escrow with no prior tranches reports `{ funded: 10630, released: 0, locked: 0 }` and the amount that left on the terminal leg is visible only in the settlement report; and a never-funded escrow throws the readers' named `settlement requires a FUND amount … no FUND event in the audit history` instead of reporting a guessed zero position, while a non-`Escrow` argument throws `invalid settlementPosition: escrow must be an Escrow, got …` (the `instanceof Escrow` rule the batch selectors and `isSettlementComplete` use). Fourteen new tests (`test/settlementPosition.test.ts`: FUNDED matching the three helpers item by item, top-up summing, one and multiple tranches with the pre-terminal add-up pinned, RELEASED with and without prior tranches, ARBITRATE_REFUND, ARBITRATE_SPLIT after a tranche, EXPIRED funded and after a tranche, never-funded named error, non-Escrow named error including a plain object carrying a history, reads through DISPUTED/VERIFIED, purity and detachment with the hash chain still verifying). Test counts 3421 -> 3435; README reconciliation section mirrors the reader and its terminal-leg limit.

- Guarded major-unit ↔ minor-unit conversion pair `toMinorUnits(amount)` / `fromMinorUnits(minorUnits)` (2026-12-08, backlog #1628, the escrow-side peer of dataquest's `toMinorUnits` / `fromMinorUnits`): two pure functions in `src/feeCalculator.ts`, exported from `src/index.ts`, so a caller holding a float dollar amount no longer has to hand-write `Math.round(amount * 100)` before calling the `*Cents` family. The conversion reads the amount as the shortest decimal that round-trips to it (`String(amount)`) and converts in exact `BigInt` arithmetic, so `1.005` is exactly `101` cents and `37.785` exactly `3779` — the float multiply reads the binary double and loses a cent on both (`100` and `3778`). Rounding is to the nearest cent with ties half away from zero, sign-symmetric by construction (`toMinorUnits(-x) === -toMinorUnits(x)`), and a zero result is always `0`, never `-0`. Guards mirror the dataquest sibling item by item with the same messages: a non-finite input throws `minor units conversion overflowed: amount must be a finite number, got …`, a minor-unit count that overflows the double range (`1e308`) or passes `Number.MAX_SAFE_INTEGER` (`90071992547409.92` → `9007199254740992` cents) throws the same `minor units conversion overflowed: …` prefix, and `fromMinorUnits` throws `minor units must be an integer, got …` on a fractional input (the safe-integer gate lives on the `toMinorUnits` direction, where the count is computed, not on the `/100` division, which cannot overflow). Fifteen new tests (`test/toMinorUnits.test.ts`: exact conversions, nearest-cent rounding, the two float-dust cases with the `Math.round` counter-proof, tie rounding and sign symmetry, `-0` → `0`, the three non-finite rejections, both double-range overflows, the safe-integer boundary pair, `fromMinorUnits` conversions and fractional rejections, both-directions round-trip, agreement with `formatMinorUnits`, and two `settleReleaseCents(toMinorUnits(x))` end-to-end cases — the $10,630 golden deposit settling to pro fee 53,150¢ / net 1,009,850¢, matching the dollar path's $10098.50 to the cent). Test counts 3406 -> 3421; README reconciliation section mirrors the pair and its guards.

- Batch total readers `totalDeposited(escrows)` / `totalReleased(escrows)` (2026-12-08, backlog #1627, the escrow-side peer of dataquest's `totalPaidOut` / `totalQuoted`): two pure functions in `src/settlementReport.ts`, exported from `src/index.ts`, that sum the per-escrow history readers over a batch instead of making reconciliation callers hand-roll the loop and its guards. `totalDeposited` sums `depositAmountFromHistory` per escrow (initial FUND plus top-ups); an escrow with no FUND event contributes 0, while a FUND recorded without an amount throws the helper's `settlement requires a FUND amount` instead of silently treating the unknown slice as zero. `totalReleased` sums the per-escrow released total — PARTIAL_RELEASE tranches plus the terminal leg: a RELEASED escrow (plain or arbitrated) counts its full deposit, a split counts its tranches plus the creator's share, and a REFUNDED / EXPIRED escrow counts only the tranches already paid out before the remainder was returned to the sponsor. The split leg mirrors the report builder's fail-closed stance: a split entry without `splitCents`, shares that are not non-negative safe-integer cents, or shares that do not sum exactly to the still-locked balance (same BigInt sum check dispatch enforces) all throw instead of feeding a reconciliation total a wrong creator leg. Both functions share the batch-selector guard shape (non-array / non-`Escrow` entry throws a named error) plus a duplicate-id guard (a repeated escrow would double-count), and both accumulate cent-rounded with an overflow fail-fast (`total deposited/released computation overflowed: inputs too large`) instead of returning `Infinity`. Thirty new tests (`test/batchTotals.test.ts`: mixed and terminal batches, RELEASED counting its full deposit rather than tranches plus deposit, split with and without a prior tranche, REFUNDED / EXPIRED tranche-only rule, empty and unfunded batches, non-array / non-Escrow / duplicate guards, amountless FUND and tranche throws, split without `splitCents` and one-cent-short split sums, legacy 1e308 giants rehydrated via `fromHistory` overflowing on both paths plus the two-escrow 1e306 cumulative form, cross-checks against the per-escrow helpers, purity with the hash chain still verifying, cent-exact 0.1 + 0.2 accumulation). Test counts 3376 -> 3406; README reconciliation section mirrors the readers and their terminal-leg rule.

- Settlement-complete predicate `isSettlementComplete(escrow)` (2026-12-08, backlog #1626): a pure function in `src/stateMachine.ts`, exported from `src/index.ts` — true exactly for RELEASED or REFUNDED escrows whose audit history shows a locked balance of 0 (`lockedBalanceFromHistory` reused, not re-summed), so a plain release, an arbitrated release, a split (lands in RELEASED), and an arbitrated refund all count, while EXPIRED and every in-progress state do not (a partial release leaves funds locked). Two honest limits documented in the JSDoc and the README reconciliation section: the locked-balance conjunct is defensive, not discriminating — the locked balance is 0 for any history holding a terminal settlement event, EXPIRED included, so the state check is what decides — and no `settlementRef` is required, because an arbitrated release carries none by construction; missing release evidence stays a reconciliation question for `unreconciledSettlements`. The state check runs before the history read, so a never-funded CREATED escrow returns false instead of hitting the `settlement requires a FUND amount` throw; a non-`Escrow` argument throws `invalid isSettlementComplete: escrow must be an Escrow, got …` (the `instanceof Escrow` rule the batch selectors use). Sixteen new tests (`test/isSettlementComplete.test.ts`: plain RELEASE, RELEASE with ref, ARBITRATE_RELEASE without ref, ARBITRATE_SPLIT, ARBITRATE_REFUND, EXPIRED unfunded and funded, CREATED empty history, FUNDED, FUNDED after PARTIAL_RELEASE, DISPUTED, VERIFIED, the terminal locked-0 invariant pinned across RELEASED/REFUNDED/EXPIRED, non-Escrow named error, purity with chain still verifying, live-state read before/after release). Test counts 3360 -> 3376; README reconciliation section mirrors the predicate and its limits.

- Settlement webhook delivery now accepts an injected `sleepImpl` (2026-12-08, backlog #1625, the escrow-side peer of dataquest's `deliverPayoutWebhook` sleep injection): `DeliverWebhookOptions` gains an optional `sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>` — the same `(ms, signal?)` shape the outbox retry runner already uses (dataquest's takes `(ms)` only, with no signal, because its delivery reports outcomes instead of throwing on abort) — and the retry waits in `deliverSettlementWebhook` run through it, defaulting to the abortable `setTimeout` sleep when none is injected, so default behavior is unchanged. A recording sleep observes the exact delay schedule without really waiting (exponential backoff sequence, or a 429 `Retry-After` hint clamped by `maxRetryDelayMs`); it receives the delivery's `signal` and must honor it — a sleep that rejects while the signal is aborted ends the delivery with `webhook delivery aborted`, and one that rejects while the signal is not aborted is a bug in the sleep implementation and propagates. An injected sleep is the caller's own timer and is not capped by this module (the Node `setTimeout` ceiling applies only to the default sleep). A non-function `sleepImpl` is a configuration error thrown before any request (`cannot deliver settlement webhook: sleepImpl must be a function, got …`), and the option joins the unknown-key allowlists, so the scan now covers nine keys. Fan-out carries it through: `DeliverSettlementWebhookToManyOptions` inherits the call-level key, and `SettlementWebhookEndpoint` gains a per-endpoint override that affects only its own endpoint (a bad per-endpoint value fails only that endpoint, like the other overrides). The demo gains a recorded-sleep segment — a scripted 429 with `Retry-After: 30` whose recording sleep receives exactly `[5000]` (the parsed 30,000 ms hint clamped to `maxRetryDelayMs: 5000`, the `backoffMs: 100` backoff never running) before the retry succeeds — mirroring the dataquest demo segment. Fourteen new tests (`test/deliverSettlementWebhookSleepImpl.test.ts`: 12 — capped backoff sequence observed, no-op sleep with a 60s backoff returning immediately, illegal sleepImpl on both paths before any request, default behavior unchanged, pre-aborted signal with an injected sleep, signal passed to the injected sleep and its abort ending the delivery, Retry-After clamp observed, fan-out call-level flow-through, per-endpoint override isolation, per-endpoint bad value failing only its endpoint, unknown key still failing closed; `test/demo.test.ts`: 2 — segment structure with an independent library cross-check, and double-run byte-identical lines). Mutation verification (isolated scratch copies, since deleted): ignoring the injected sleep in the single delivery turns the recording-backoff test red (recorded `[]` vs `[100, 200]`); dropping the fan-out forwarding turns the fan-out test red (recorded `[]` vs `[100, 100]`). Test counts 3346 -> 3360; README webhook section mirrors the new option.

- Settlement reports now travel as NDJSON, one report per line (2026-12-08, backlog #1623): `src/settlementReport.ts` gains `settlementReportsToNdjson(results)` / `settlementReportsFromNdjson(text)` — the batch-audit counterpart to the history NDJSON (`historyToNdjson` / `historyFromNdjson`). Each line is one canonical JSON object (keys sorted recursively, so export → import → export is byte-identical), a success line `{ escrowId, report }` and a failure line `{ escrowId, error }` in exactly the `SettlementReportResult` shape `buildSettlementReports` returns; an empty batch exports to the empty string. Export validates every entry first (envelope plus the same `assertReportShape` the JSON renderer applies), so a malformed report throws `cannot render settlement reports as NDJSON: …` instead of producing a file the import would refuse. Import is strict the history-NDJSON way (empty input throws; a non-JSON line throws with its 1-based physical line number, blank lines skipped, CRLF accepted; a repeated `escrowId` throws, mirroring the batch builder's duplicate guard) and additionally recomputes the ledger arithmetic — every party `net` against its `inflow − outflow` and the totals against the party sums — so a tampered amount throws `invalid ndjson: line N: …` instead of flowing into a summary as plausible-looking totals; the honest limit is documented on both sides (still structural, not a re-verification of the audit chain). `src/index.ts` exports both functions; README settlement-report section mirrors the transport. Eighteen new tests (`test/settlementReportsNdjson.test.ts`: mixed five-outcome-plus-error round-trip, byte stability, canonical key order against caller insertion order, bad-JSON / bad-shape line numbers with blank lines counted, CRLF and blank lines, empty / whitespace / non-string input, tampered party inflow and net rejected by recomputation, retyped amount rejected as a shape error, export rejecting a shape-bad and a ledger-inconsistent report, malformed envelopes on both sides, empty batch, duplicate escrowId, independent parse copies, error message verbatim). Mutation verification (isolated scratch copy, since deleted): neutralizing the ledger-arithmetic recomputation turns exactly the three tests that depend on it red (15/18 pass). Test counts 3328 -> 3346.

- `verifySettlementWebhook` Ed25519 `expectedKeyId` binding (2026-12-08, backlog #1619, the escrow-side peer of dataquest #1618): `VerifyWebhookOptions` gains an optional `expectedKeyId?: string` — after the signature matches on the Ed25519 path, the webhook's `keyId` (the `X-Key-Id` header value, passed as `opts.keyId`) must equal it, or verification returns `false`, so a sender holding two registered keys cannot have either one accepted (key confusion: the resolver happily returns another registered key); a missing `keyId` with the option set fails closed the same way. With the `publicKey` single-key shape the caller passes the observed header value as `keyId` alongside the pin (previously a `keyId` without a resolver was always a configuration error); with `keyResolver` the id is already there. The HMAC path has no key id to bind and is unaffected, and `verifySettlementWebhookStrict` passes the pin through unchanged. An empty or non-string `expectedKeyId` throws `cannot verify settlement webhook: expectedKeyId must be a non-empty string`. Eight new tests (`test/verifySettlementWebhookExpectedKeyId.test.ts`: keyResolver match / wrong registered key rejected (and verifying without the pin, proving the rejection is the binding), publicKey match / mismatch / missing keyId fail-closed, HMAC path unaffected plus forged HMAC still rejected, Strict variant on both shapes, dual credentials with the Ed25519 leg bound and the HMAC leg unaffected, configuration errors). Mutation verification (isolated scratch copy, since deleted): changing the pinned expectation in the first test from `key-1` to `key-999` turns exactly that test red. Test counts 3320 -> 3328; README webhook section and SECURITY.md mirror the pin.

- Standalone `replay()` event-sourced reader (2026-12-08, backlog #1621, the escrow-side peer of dataquest's `replay`): `src/stateMachine.ts` gains `export function replay(history, opts?: { auditKey })` returning the final state of a bare audit log — the last entry's `to`, `"CREATED"` for an empty log — under the exact `parseEscrowHistory` checklist `Escrow.fromHistory` applies (seq from 1 with no gaps, from/to chain continuous, legal edges, canonical timestamps, hash chain re-verified, keyed chains needing the same `auditKey`), so a broken log throws `invalid snapshot: …` instead of returning a guessed state; `src/index.ts` exports it, and the README event-sourcing section documents the division of labour (`replay` for the final state only, `stateAtFromHistory` for time travel, `Escrow.fromHistory` for a live rebuild). Fifteen new tests (`test/replay.test.ts`: golden and terminal histories, single-entry and empty histories, agreement with `fromHistory` and with `stateAtFromHistory` at the last entry's timestamp, legacy hashless replay without inventing a chain, keyed chain with the same string/Buffer key, fail-closed without the key and with the wrong key, tampered entry / seq gap / from-to discontinuity throwing, non-array input, and purity including a frozen input). Test counts 3305 -> 3320; no bench change (the `replay()` bench row is backlog #1631, sequenced after this item).

- `dispatchArbitration` "split" outcome now has a measured throughput baseline (2026-12-05, backlog #1595, the escrow-side peer of dataquest #1582): `bench/bench.ts` gains a `dispatchArbitration` split row over the plain row's fixed DISPUTED escrow plus a threshold-reached 5/9 quorum — the #1449 golden 70/30 split (creator 744,100 cents, sponsor 318,900 cents of the locked 10,630) — measured at ~22,161 ops/sec (45.12 µs/op) for one dispatch per op. Every timed iteration pins the dispatch outcome (RELEASED, exactly one appended ARBITRATE_SPLIT entry carrying the golden `splitCents` verbatim and the quorum note, and an intact hash chain); the rebuild cost is inside the timed region, so the number is a conservative lower bound. Outside the timed loop, a split-less dispatch and a wrong-sum split (744,100 / 318,899 — one cent short of the locked 1,063,000) are pinned to their exact errors with the escrow untouched. The row runs at the same speed as the plain arbitration row (26,961 ops/sec on the same run) because the split validation is one BigInt sum comparison on top of the same rebuild. Mutation verification (changing the pinned note's last signer from dao-5 to dao-6 in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: dispatchArbitration split` — scratch deleted). Test count unchanged (3305); README Benchmarks gains the measured row; no `src/` change.

- Ed25519 settlement-webhook fan-out now has a measured throughput baseline (2026-12-08, backlog #1609): `bench/bench.ts` gains a `deliverSettlementWebhookToMany` Ed25519 fan-out row over the same fixed settled report — 3 endpoints through the same fake `fetch` (immediate 200, no network): two endpoints carry the pinned Ed25519 `signingKey` (keyId `bench-ed25519-key-001`, one gateway key fanning out to two receivers) and the third carries both a secret and a `signingKey`, the #1567 bad-credential shape — measured at ~1,946 ops/sec (513.81 µs/op), against 11,177 ops/sec on the same run for the HMAC 4-endpoint fan-out row and 5,894 ops/sec for the single-target Ed25519 row. Every timed iteration pins delivered 2 / failed 1 with results in endpoint order, the two good results at `{ ok: true, attempts: 1, status: 200 }`, the bad result at `{ ok: false, attempts: 0 }` with the pinned mutual-exclusion error (`endpoints[2] pass either 'secret' or 'signingKey', not both`), exactly two captured calls with byte-identical bodies, and each captured `ed25519=` signature verifying over its body under the pinned public key with the pinned `X-Key-Id` header; the per-iteration verification is inside the timed region, so the number is a fan-out-plus-verify cost, not a bare POST. The row gives the #1567 "bad credential fails only its own endpoint" semantic its first bench-level coverage. Mutation verification (corrupting the pinned bad-credential error expectation in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: deliverSettlementWebhookToMany Ed25519 fan-out` — scratch deleted). Test count unchanged (3305); README Benchmarks gains the measured row; no `src/` change.

- Single-target Ed25519 settlement webhook delivery now has a measured throughput baseline (2026-12-07, backlog #1603): `bench/bench.ts` gains a `deliverSettlementWebhook` Ed25519 row over the same fixed settled report's Ed25519-signed webhook (`signingKey`, keyId `bench-ed25519-key-001`) delivered alone to the same fixed endpoint as the HMAC single-target row through the same fake `fetch` (immediate 200, no network) — measured at ~6,383 ops/sec (156.66 µs/op), against 71,356 ops/sec on the same run for the HMAC single-target row. Every timed iteration pins the delivery result (`{ status: 200, attempts: 1 }`), exactly one captured call to the pinned URL, the captured body equal to the pinned Ed25519 webhook body, the captured `X-Signature` equal to the pinned `ed25519=<base64>` signature and verifiable over the captured body under the pinned public key, and the captured `X-Key-Id` header equal to the pinned keyId; the per-iteration verification is inside the timed region, so the number is a delivery-plus-verify cost, not a bare POST. The build and verify rows already measured the two halves of the #1567 `signingKey` / `X-Key-Id` forwarding; this row closes the pair by timing the signed POST itself. Mutation verification (changing the pinned keyId expectation in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: deliverSettlementWebhook Ed25519` — scratch deleted). Test count unchanged (3305); README Benchmarks gains the measured row; no `src/` change.

- Settlement webhook verification now accepts dual credentials for an HMAC → Ed25519 migration window (2026-12-04, backlog #1579, aligning with dataquest #1575): `verifySettlementWebhook` / `verifySettlementWebhookStrict` accept `{ secrets, publicKey }` or `{ secrets, keyResolver, keyId }` — the rotation list composed with one Ed25519 shape — so a receiver accepts either scheme in a single call while senders migrate. The signature's scheme prefix still selects the single path attempted (a `sha256=` signature is tried only against the HMAC candidates, an `ed25519=` signature only against the Ed25519 key), so the other credential can never rescue a wrong-scheme signature, and the freshness / `eventId` gates still run once, after whichever path matched. A dual call is two alternative credentials for one signature, not two signatures that must both pass, and never a double signature. The single-secret overload (a bare string/Buffer third argument) still cannot carry an Ed25519 shape, and every per-shape validation still throws inside a dual call (empty `secrets`, non-Ed25519 `publicKey`, non-function `keyResolver`, `keyId` without a resolver, `publicKey` + `keyResolver` together). Fourteen new tests (`test/verifySettlementWebhookDualCredential.test.ts`: both dual shapes × both schemes, prefix-selects-path cross-scheme rescue failures, unknown `keyId` inert on the HMAC path / fail-closed on the Ed25519 path, rotation composition, freshness and `eventId` gates once on both schemes, strict pass-through with all three gates, six illegal combinations still throwing, single-shape behavior unchanged, `keyId`-less resolver dual, tampered bodies failing on both schemes). Two old mutual-exclusion assertions updated to the new rule (`test/settlementWebhookEd25519.test.ts` credential-exclusivity test; `test/settlementWebhookVerifyEd25519Fuzz.test.ts` malformed-credential table and `malformedCred` pool — the pool shrinks from 22 to 21 shapes). Mutation verification (isolated scratch copy, since deleted): restoring the old blanket exclusivity throw turns 13 of the 14 new tests red (only the single-shape control stays green). Test counts 3291 -> 3305; README webhook section mirrors the new shape.

- Ed25519 settlement-webhook verification now has a hostile-input fuzz corpus (2026-12-04, backlog #1578, aligning with dataquest #1556): `test/settlementWebhookVerifyEd25519Fuzz.test.ts` subjects `verifySettlementWebhook` / `verifySettlementWebhookStrict` to 1600 deterministic seeded triples (fixed seed 20261204, mulberry32) — corpus A 1000 plain, corpus B 600 strict — body × signature × credential, checked against an independent node:crypto oracle (Ed25519 verify / HMAC recomputation plus the inclusive freshness / `eventId` gates). Measured: A 149 accepted / 795 rejected / 56 config errors / 21 gate refusals; B 34 / 482 / 84 / 67; medians 0.01ms against the 50ms budget (worst 1.2ms). Ten new tests (two corpus runs, hostile signatures, signed-`"null"` bodies in the gates, non-canonical base64 trailing bits, 22 malformed credential shapes incl. the strict downgrade guard, golden vectors incl. stale / future / keyless strict refusals, a key-order-reversed object body failing under the golden signature — `canonicalJson` is plain `JSON.stringify`, so reordered keys serialize to different bytes — corpus determinism, benign variants). No `src/` change: the fuzz found no new hole — the Ed25519 branch's fail-closed handling (non-string signature guard, 64-byte gate, try/catch key resolver) already holds on all 1600 cases. Mutation verification (isolated scratch copy, since deleted): removing the `resolveEd25519PublicKey` try/catch turns exactly the three corpus-dependent tests red (7/10 pass). Test counts 3281 -> 3291.

- Demo now signs the same settlement a second way, with Ed25519 (2026-12-04, backlog #1577, aligning with dataquest #1557): a new segment right after the HMAC settlement-webhook section builds the same released report's `escrow.settled` notification with `BuildWebhookOptions.signingKey` (`{ keyId: "demo-ed25519-key-001", privateKey }`, the key pair derived in-process from a pinned 32-byte seed, PKCS#8 DER, RFC 8410) at its own fixed `now`/`eventId` (five minutes after the HMAC webhook's), prints `ed25519=<base64>` (first 16 base64 characters, ellipsis-marked) plus the keyId as the `X-Key-Id` header, and verifies it two ways — a direct `publicKey` verification and a `keyResolver` lookup for the demo keyId — while a copy whose deposit moved by one unit (10630 -> 10631, exactly one byte of the canonical signed body) and a verification under an unknown keyId both fail closed. `DemoResult` gains the webhook plus the four verdicts, and fixture guards throw `demo fixture broken: …` if the keyId, signature shape, or any verdict drifts. Two new tests (`test/demo.test.ts`: structured field values with an independent key-pair re-derivation from the published seed and a hand-built twin carrying a byte-identical body and signature, verbatim print lines with segment order, and a double-run byte-identical segment). Mutation verification (isolated scratch copy, since deleted): reverting the segment's build to the HMAC secret makes both new tests fail on `demo fixture broken: Ed25519 webhook must carry the demo keyId`. Test counts 3279 -> 3281; README demo section mirrors the new segment.

- Settlement webhook build/verify now have Ed25519 throughput rows (2026-12-04, backlog #1576, aligning with dataquest #1572/#1584 pattern): `bench/bench.ts` gains `benchBuildSettlementWebhookEd25519` (one signing pass with a pinned `signingKey`, self-checked byte-for-byte against the fixed fixture signature plus keyId on every iteration) and `benchVerifySettlementWebhookEd25519` (one pass = two verifications over the same fixed Ed25519-signed webhook — a direct `publicKey` verification plus a `keyResolver` lookup for the same keyId). The key pair is derived once at module load from a pinned 32-byte seed (PKCS#8 DER, RFC 8410), the same released report is signed at the fixed `WEBHOOK_NOW` with the fixed `WEBHOOK_EVENT_ID` so the payload differs from the HMAC one only in the signature scheme, and an unknown keyId, a wrong public key, and a tampered body (deposit 10630 -> 10631) are pinned to `false` outside the timed loop. Measured at ~11,165 ops/sec (89.57 µs/op) for the build row and ~1,203 ops/sec (831.06 µs/op) for the verify pair on Node v24.22.1, linux/x64, AMD EPYC 9D25 (shared host — treat the table figures as orders of magnitude). Mutation verification (isolated scratch copy, since deleted): pointing the timed `keyResolver` call at the unknown keyId makes the bench exit 1 with `benchmark self-check failed: verifySettlementWebhook Ed25519`. Test count unchanged (3279); no `src/` change; README Benchmarks table + prose + measurement-date footnote mirror the two rows.

- Unsigned quorum snapshot restore now has a fuzz corpus (2026-12-04, backlog #1571, aligning with dataquest #1550 corpus D): `test/quorumRestoreFuzz.test.ts` subjects `restoreQuorum` to 800 deterministic seeded structural mutations (fixed seed 20261203, mulberry32) across two golden snapshots — 500 seeded 3-of-5, 300 empty-quorum — every case JSON round-tripped before restore, covering deleted/retyped fields, injected unknown fields, bad threshold/signerId/approval-entry shapes, truncated JSON, and non-object snapshots. Either/or contract: an accepted snapshot must be a sanitized fixed point (the restored approval log is item-for-item the fed snapshot's approvals with `verified` stripped — the unsigned restore drops every flag per backlog #1419, so no forged flag survives — verified counts are always zero, the restored snapshot equals the stripped fed snapshot up to the documented signer-order canonicalization to config order, counts agree, and re-restoring the restored snapshot is idempotent), and a rejected one must throw a plain `Error` starting with `invalid quorum snapshot:`; no TypeError / ReferenceError / SyntaxError / RangeError may escape. Measured accept/reject: 123/377, 110/190; medians 0.01–0.02ms against the 50ms budget (worst 2.5ms). Seven new tests (golden controls, corpus determinism, two corpus runs, non-object snapshots / truncated JSON / signed envelopes, verified-drop with re-earn in place, benign variants). Mutation verification (isolated scratch copy, since deleted): neutralizing the approval-entry unknown-field guard in `validateQuorumSnapshotShape` turns exactly the corpus A test red (6/7 pass). Test counts 3272 -> 3279; no `src/` change.

- Settlement webhooks can now be signed with Ed25519 public-key signatures instead of a shared HMAC secret (2026-12-04, backlog #1567, aligned with dataquest #1547): `BuildWebhookOptions.signingKey` (`{ keyId, privateKey: KeyObject }`) signs with `crypto.sign(null, body, privateKey)` and produces `ed25519=<base64>` (raw 64-byte signature) plus the key's `keyId` on the built webhook; `VerifyWebhookOptions.publicKey` (single key) or `keyResolver` (per-`keyId` lookup, `keyId` taken from the `X-Key-Id` header) verifies it, with an unknown `keyId` failing closed as `false`. The two signing paths are mutually exclusive on the build side (both or neither throws a configuration error) and on the verify side (a secret and a public key together throw; `publicKey` and `keyResolver` together throw; a `keyId` without a resolver throws). The signature covers exactly the same canonical body bytes as the HMAC path, so one payload verifies under either scheme. Delivery forwards the key id: `deliverSettlementWebhook` sends `X-Key-Id` on the Ed25519 path and omits it on the HMAC path; fan-out endpoints accept a per-endpoint `signingKey` as the alternative to `secret` (an endpoint with neither credential, or both, fails as its own per-endpoint result). `verifySettlementWebhookStrict` passes the Ed25519 credentials through unchanged. The batch build (`buildSettlementWebhooks`) accepts the same opt-in at call level. Fourteen new tests (`test/settlementWebhookEd25519.test.ts`: Ed25519 round-trip incl. object-body overload, build mutual exclusion and five signingKey shape guards, unknown option key, wrong key / tampered body and signature / malformed `ed25519=` fail-closed, both scheme/credential mismatches, keyResolver round-trip with unknown-id and wrong-key fail-closed, throwing and bad-key resolvers fail closed, credential exclusivity errors, freshness and strict gates on the Ed25519 path, batch signing, `X-Key-Id` forwarding on delivery vs omission on HMAC, mixed-scheme fan-out with byte-identical bodies, and per-endpoint credential failures). Mutation verification (isolated scratch copy, since deleted): removing the `X-Key-Id` header spread from `postOnce` turns exactly the two delivery tests red (12/14 pass). Test counts 3258 -> 3272; README webhook section and SECURITY.md key-distribution note mirror the new path. Note: making `SettlementWebhookEndpoint.secret` optional (an Ed25519-only endpoint has no secret) required non-null assertions at the bench/demo/test fixture sites that verify fan-out copies under their known HMAC secrets — fixtures only, no behavior change; `VerifyWebhookOptions.secrets` is now optional in the type for the same reason (the runtime still throws `secrets must be a non-empty array` when no credential of either kind is given).

- Demo now chains strict verification into the receiver dedupe as one booking decision (2026-12-04, backlog #1565): a new segment right after the receiver-dedupe segment reuses the same fixed main webhook, secret, and 1-hour TTL dedupe clock — delivery 1 is fresh (`verifySettlementWebhookStrict` true, `checkAndRecord` false, so the settlement is booked); delivery 2 is the same-instant replay (strict still true, since the signature is authentic and the 5-minute window has not closed, but `checkAndRecord` true, so the second booking is skipped); delivery 3 is a forged twin (same payload with only the `eventId` swapped, re-signed with an unrelated secret) that fails strict and never reaches the dedupe, proven by a later `has` on the forged id reading `false`. `DemoResult` gains the dedupe store plus the six verdicts, and a fixture guard throws `demo fixture broken: chained receiver decision does not match the pinned shape` if any pinned value drifts. Two new tests (`test/demo.test.ts`: field values with hand-pinned expectations, independent re-verification of all three deliveries straight against the library — including the honestly-signed forged body verifying, proving the refusal came from the signature alone — verbatim print lines with segment order, and a double-run byte-identical segment). Mutation verification (isolated scratch copy, since deleted): flipping the replay `checkAndRecord` expectation in the fixture guard makes both new tests fail on the guard error. Test counts 3244 -> 3246; README demo section mirrors the new segment.

- Webhook verification now has a hostile-input fuzz corpus (2026-12-03, backlog #1552): `test/webhookVerifyFuzz.test.ts` subjects `verifySettlementWebhook` and `verifySettlementWebhookStrict` to 1,800 deterministic seeded random triples (fixed seed 20261204, mulberry32) — body (golden payload object / golden JSON string / raw garbage string / non-string garbage incl. `undefined`, `Symbol`, function, BigInt, circular, throwing `toJSON`) × signature (genuine / re-signed / wrong-secret / random hex / malformed hex / non-string incl. throwing `toString`) × secret argument (single / Buffer / rotation / gated / malformed) — checked against an independent test-side oracle (HMAC recomputed from the body bytes, then the configured freshness / eventId gates with inclusive boundaries). Either/or contract: a triple is accepted exactly when the oracle says so, else `false`; a malformed secret argument throws a plain `Error` starting with `cannot verify settlement webhook`; no `TypeError` / `ReferenceError` / `SyntaxError` / `RangeError` may escape. Measured: corpus A 290 accepted / 853 rejected / 57 config errors (73 gate refusals), corpus B 54 / 438 / 108 (122 gate refusals); medians 0.01–0.02ms against the 50ms budget (worst 1.9ms). Seven new tests (golden controls, two corpus runs, strict gate isolation, malformed options, determinism, benign variants). The fuzz found three real holes in the documented "hostile input can never turn verification into an unhandled exception" promise, all fixed in `src/webhooks.ts` in the same round: (1) a body whose `JSON.stringify` yields `undefined` (`undefined` / `Symbol` / function / `toJSON` returning `undefined`) reached `createHmac().update(undefined)` and threw a bare `TypeError` — now fails closed as `false`; (2) a non-string signature was fed straight to `RegExp.exec`, so a hostile object with a throwing `toString` escaped — now fails closed as `false` without coercion; (3) a genuinely-signed `"null"` body reached `payloadHasEventId` / `payloadFreshEnough`, which dereferenced `null.eventId` / `null.at` and threw a bare `TypeError` — now read through `?.`. Mutation verification (isolated scratch copy, since deleted): negating the `timingSafeEqual` comparison turned 6 of 7 new tests red. Test counts 3223 -> 3230.

- Signed quorum snapshot envelope restore now has a fuzz corpus (2026-12-03, backlog #1549): `test/quorumSignedSnapshotFuzz.test.ts` subjects `restoreSignedQuorumSnapshot` to 1,600 deterministic seeded structural mutations (fixed seed 20261203, mulberry32) across three golden envelopes — 1,000 no-expiry, 400 expiring (`expiresAt` 2026-11-15, restored with `now` at T0), 200 empty-quorum — half re-signed with the real secret after mutation (via the same independent canonical-JSON re-implementation the hand-written test uses) so those cases reach the inner snapshot validation, half keeping the stale MAC so every tamper is caught by the MAC first. Either/or contract: an accepted envelope must be a sanitized fixed point (the restored approval log is item-for-item the fed snapshot's approvals — no forged `verified` flag and no invented approval survives — counts agree with the snapshot, the restored snapshot equals the fed snapshot up to the documented signer-order canonicalization to config order, and re-exporting the restored quorum re-restores to the same snapshot), and a rejected one must throw a plain `Error` with a documented prefix; no TypeError / ReferenceError / SyntaxError / RangeError may escape. Measured accept/reject: 214/786, 69/331, 44/156; medians 0.03–0.04ms against the 50ms budget (worst 3.3ms). Eight new tests (golden controls, corpus determinism, three corpus runs, non-object envelopes and hostile secrets, expiry and restore-options validation, benign variants). Mutation verification was not performed this round. Test counts 3215 -> 3223; no `src/` change.

- CLI demo shows the still-locked balance end to end (2026-12-03, backlog #1546): a new segment right after the deposit-provenance segment gives a fresh escrow (DEMO-ESC-047, the next free DEMO-ESC number) the same shape the `lockedBalanceFromHistory` bench corpus pins — FUND the golden 10,630, one PARTIAL_RELEASE tranche of 4,252, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE — and reads `lockedBalanceFromHistory` twice: 6,378 while FUNDED (the plain `deposit - released` figure, which agrees while the escrow is open) and 0 after the terminal RELEASE, printed next to the naive subtraction still reading 6,378 — the RELEASE entry carries no amount, so the plain subtraction overstates the balance after a terminal settlement, which is why the reader exists. `DemoResult` gains `lockedBalanceEscrow` / `lockedBalanceAfterPartialRelease` / `lockedBalanceAfterRelease` / `lockedBalanceNaiveAfterRelease`. Two new tests (`test/demo.test.ts`: locked balances + naive contrast + library-direct cross-check with printed lines verbatim and segment order, two-run byte-identical segment). Mutation verification (changing the pinned 6,378 expectation to 6,377 in an isolated scratch copy: the demo test turns red — scratch deleted). Test counts 3213 -> 3215; README demo walkthrough updated.

- `lockedBalanceFromHistory` now has a measured throughput baseline (2026-12-02, backlog #1543): `bench/bench.ts` gains a `lockedBalanceFromHistory` row over a fixed 2-shape corpus — a mid-settlement history (FUND of the golden 10,630, one PARTIAL_RELEASE tranche of 4,252 → locked 6,378) and the same history carried through SUBMIT_MILESTONE / VERIFY_PASS / RELEASE to the terminal state (→ locked 0) — measured at ~874,374 ops/sec (1.14 µs/op) for one checked pass per op. Every timed iteration re-checks each returned balance against its hand-written expectation and the mid-settlement remainder against the independent `settlePartialRelease` helper's `remaining` for the same tranche, and pins the terminal divergence: the reader reports 0 after release while the tranche helper still reports 6,378 remaining. The row is far faster than the sibling `releasedAmountFromHistory` row (4,145 ops/sec on the same run) because that corpus pays for four shapes including fail-closed error paths, while this one scans two pre-built histories with no error paths. Mutation verification (changing the pinned 6,378 expectation by one cent in an isolated scratch copy: the bench exits 1 at the pre-check with `benchmark self-check failed: lockedBalanceFromHistory total` — scratch deleted). Test counts unchanged (3213); README Benchmarks gains the measured row; no `src/` change.

- Verified-only arbitration dispatch now has a measured throughput baseline (2026-12-02, backlog #1540): `bench/bench.ts` gains a `dispatchArbitration` requireVerifiedApprovals row over the plain row's fixed DISPUTED escrow plus a mixed 5/9 quorum — dao-1..dao-5 voting with pre-signed Ed25519 votes, dao-6..dao-7 voting with plain `approve()` claims, so the plain count reads 7/5 while the verified count reads exactly 5/5 — measured at ~1,261 ops/sec (792.75 µs/op) for one dispatch per op. Every timed iteration pins the mixed shape before the gate (plain 7/5, verified 5/5, verified list in vote order) and the dispatch outcome (REFUNDED, exactly one appended ARBITRATE_REFUND entry, the audit note listing only the verified signers, `quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]`); the rebuild cost is inside the timed region, so the number is a conservative lower bound. Outside the timed loop, a verified-short twin (4 verified, plain still 6/5) is pinned to the exact `arbitration requires quorum: 4/5 verified approvals` error with the escrow untouched, and the same twin is pinned to pass the plain gate, proving the refusal came from the verified gate. The row is far slower than the plain arbitration row (27,734 ops/sec on the same run) because each iteration rebuilds the mixed quorum with five Ed25519 verifications — the `approveSigned` row measured 1,307 ops/sec on the same run, so the gate itself costs little beyond the signatures. Also fixed two bench fixtures the #1535 split outcome had silently broken: the batch-summary text and CSV renders now pin the `Split: 0` line (12-line CSV, was 11), so `npm run bench` loads again. Mutation verification (changing the pinned note's last signer from dao-5 to dao-6 in an isolated scratch copy: the bench exits 1 with `benchmark self-check failed: dispatchArbitration requireVerifiedApprovals` at the pre-check — scratch deleted). Test counts unchanged (3213); README Benchmarks gains the measured row; no `src/` change.

- CLI demo shows the verified-only arbitration gate end to end (2026-12-02, backlog #1538): a new segment right after the signed-approvals segment gives a fresh disputed escrow (DEMO-ESC-046, the next free DEMO-ESC number) a mixed 2-of-3 quorum — arb-1 votes with a valid Ed25519 signature, arb-2 votes with a plain `approve()` claim — so the plain count reaches threshold (2/2, `hasQuorum()` true) while the verified-only count reads 1/2, and `dispatchArbitration(..., { requireVerifiedApprovals: true })` refuses with the pinned `arbitration requires quorum: 1/2 verified approvals` error, leaving the escrow untouched (DISPUTED, 3-entry history, no key consumed); arb-2 then upgrades the same vote in place with `approveSigned()` — the log entry keeps the timestamp its plain claim stamped, only the `verified` flag flips — and the same call releases the escrow, the audit note recording only the verified signers (`Release the creator — verified votes only [quorum 2/2 [arb-1, arb-2]]`). `DemoResult` gains `verifiedArbitrationEscrow` / `verifiedArbitrationRejection` / `verifiedArbitrationVerifiedCountBefore` / `verifiedArbitrationVerifiedCountAfter` / `verifiedArbitrationPlainCount` / `verifiedArbitrationHistoryBeforeAttempt` / `verifiedArbitrationHistoryAfterAttempt` / `verifiedArbitrationLog` / `verifiedArbitrationReleaseNote`. Three new tests (`test/demo.test.ts`: mixed-quorum refusal + upgrade-then-release values with a library-direct cross-check, printed lines verbatim with segment order, two-run byte-identical segment). Mutation verification (changing the pinned rejection constant from `1/2` to `1/3` in an isolated scratch worktree: the demo fixture guard throws and all 3 new tests turn red — scratch deleted). Test counts 3210 -> 3213; README demo walkthrough updated.

- `buildSettlementReport` now reports arbitrated-split escrows (2026-12-02, backlog #1535): a `RELEASED` escrow whose terminal event is `ARBITRATE_SPLIT` yields outcome `"split"` instead of the previous fail-closed refusal — the still-locked remainder is divided per the terminal entry's `splitCents`, the settlement math reuses `settleArbitrationSplitCents` (fee on the creator leg only, sponsor leg refunded in full), and the report carries `splitSettlement`, the cents settlement's dollar twin (golden 70/30: gross 10,630, creator 7,441, sponsor 3,189, proFee 372.05, creator net 7,068.95, balanced), with four party rows that conserve the deposit exactly. The split amounts must sum exactly to the still-locked remainder (compared in `BigInt`, so an overflowing sum is a mismatch, not a rounding); a missing or mismatched `splitCents` still refuses fail-closed, prior partial releases are netted the same way the refunded/expired branch nets them, and the terminal entry's `settlementRef` is carried the same way a release carries one. `summarizeSettlementReports` / `reconcileSettlements` / `diffSettlementReports` accept split reports (the summary counts a `split` bucket, the diff reports `splitSettlementChanged`), the webhook shape check accepts the new outcome, and the demo's split segment now builds the report instead of showing the refusal. Sixteen new tests (`test/settlementReportSplit.test.ts`: golden 70/30 + cents ×100 agreement, 100/0 and 0/100 boundaries, prior-tranche netting with and without `priorTrancheSettlements`, missing/mismatched/malformed `splitCents` fail-closed, missing settlement parameters, `settlementRef` carriage, referral credits on the creator leg only, non-interchangeability with a full-release report, batch summary/reconciliation/webhook acceptance, CSV/JSON round-trip, diff); the old fail-closed test in `test/arbitrationSplit.test.ts` now asserts the split report instead. Mutation verification (swapping the creator/sponsor legs in the `settleArbitrationSplitCents` call in an isolated scratch copy: 8 of the 16 new split tests turn red plus the updated `arbitrationSplit` report test, the other 8 staying green exactly because they do not depend on leg values — scratch deleted). Test counts 3194 -> 3210; README settlement + demo sections updated.

- Settlement report CSV/JSON parsers now have deterministic fuzz coverage (2026-12-02, backlog #1528): new `test/settlementReportParserFuzz.test.ts` subjects all four parsers (`parseSettlementReportCsv`, `parseSettlementReportJson`, `parseSettlementReportsSummaryCsv`, `parseSettlementReportsSummaryJson`) to 1,600 seeded structural mutations (fixed seed 20261201, mulberry32 — the `historyParserFuzz` paradigm): 400 each over a released USD report with settlementRef, a refunded report with refundRef and no currency, and a batch summary (released USD + refunded EUR + partial USD + one error entry). The either/or contract is that an accepted input must be a sanitized fixed point (re-parse of the re-render is deep-equal, the re-render is idempotent, party nets equal inflow − outflow and totals equal the party sums, summary consistency identities hold) or be rejected with a plain `Error` under the parser's own `cannot parse …` prefix — no TypeError/ReferenceError/SyntaxError may escape and no broken book may be silently accepted. Measured accept/reject splits: report CSV 96/304, report JSON 119/281, summary CSV 47/353, summary JSON 12/388; median parse time 0.02–0.03ms against the 50ms budget (catastrophic bound 1000ms). Eight new tests, including golden controls, corpus determinism, non-container inputs, and benign variants (CRLF, trailing blanks, BOM, legacy 7-/8-column headers re-rendering current, party rows in any order, `balanced: false` over agreeing totals accepted while `balanced: true` over disagreeing totals is rejected). Three parser properties are pinned, not "fixed": the single-report JSON parser is structural only and accepts unknown top-level fields verbatim (the summary parsers fail closed on them); the summary CSV form does not carry party labels and writes party rows in canonical role order, so its round-trip normalizes labels and order. Mutation verification (neutralizing the party-net and TOTAL-net checks in `parseSettlementReportCsv` in an isolated scratch copy: exactly the CSV fuzz test turns red, the other 7 stay green — scratch deleted). Test counts 3186 -> 3194; no `src/` change: the tests revealed no gap.
- Arbitration can now gate on signature-verified votes only (2026-12-01, backlog #1525): `dispatchArbitration(escrow, quorum, outcome, note, { requireVerifiedApprovals: true })` re-counts the threshold from the quorum's new verified-only views `verifiedApprovalCount()` / `verifiedApprovals()` — the same counted set as `hasQuorum()` filtered to `verified: true`, with identical expiry semantics — instead of the plain count. A short verified count throws `arbitration requires quorum: <verified>/<threshold> verified approvals` and leaves the escrow untouched (the idempotency key is not consumed, so the caller can gather verified votes and retry with the same key); the audit note records the verified count and verified signers only, so a plain claim never appears in it. `hasQuorum()` / `approvalCount()` / `approvals()` keep reporting the full count — the option changes only what the gate requires. Non-boolean option values fail fast with `invalid dispatchArbitration: requireVerifiedApprovals must be a boolean, got …`, and a duck-typed quorum without the verified views fails closed instead of being trusted on its plain count. The flag is consumed by the gate and never forwarded to the dispatch (which rejects unknown option keys). Twelve new tests (`test/arbitrationRequireVerifiedApprovals.test.ts`: all-verified release, verified-short-but-plain-reached refusal, mixed votes at exactly the threshold, expired verified votes not counting with a fresh re-vote restoring the gate, in-place upgrade by `approveSigned()`, revoked verified vote not counting, unchanged default behavior, fail-fast on six non-boolean values, duck-typed quorum fail-closed plus plain-gate compatibility, key not consumed on a verified-gate rejection, remaining opts forwarded without the flag, unsigned restore reading 0 verified until re-verification). Mutation verification (reading the plain count in the verified gate in an isolated scratch copy: exactly the 4 gate-dependent tests turn red, the other 8 stay green — scratch deleted). Test counts 3174 -> 3186; README quorum FAQ + arbitration wiring section and SECURITY.md trust model updated, with the honest limitation that a `verified` flag is signature authenticity, not arbitration fairness.
- CLI demo shows the integer-cents settlement end to end (2026-12-01, backlog #1520): a new segment right after the dollar settlement-split segment settles the same golden deposit three ways in whole cents — `settleReleaseCents` yields proFeeCents 53,150 / netCents 1,009,850 (the dollar split ×100 exactly), `settleRefundCents` returns the full 1,063,000 cents to the sponsor with balanced true, and `settlePartialReleaseCents` splits it in two tranches (425,200 then 637,800) with fees 21,260 + 31,890 and nets 403,940 + 605,910 summing back to the single-release split — and pins the one-cent float-dust disagreement instead of hiding it: 115 cents at 5000 bps fees 58 cents exactly (half-up BigInt), while the dollar twin settles 1.15 at 5000 bps to a 0.57 fee (1.15 * 5000 / 10000 * 100 is 57.49999999999999, so Math.round takes 57). An over-release of 1,063,001 cents against the 1,063,000-cent gross is refused with the pinned `releasedCents must not exceed grossCents` error. `DemoResult` gains `releaseSettlementCents` / `dustReleaseCents` / `dustReleaseDollars` / `refundSettlementCents` / `partialReleaseCentsFirst` / `partialReleaseCentsSecond` / `centsOverReleaseError`. Three new tests (`test/demo.test.ts`: cents values + dollar ×100 agreement + dust-cent pin + tranche sums + printed lines verbatim with segment order, two-run byte-identical segment, compiled-script section). Mutation verification (changing the golden proFeeCents expectation by one cent in an isolated scratch copy: the demo fixture guard throws and all 3 new tests turn red — scratch deleted). Test counts 3171 -> 3174; README demo walkthrough updated.
- Omitted `at` in the stale-escrow executor is now pinned to the screening `now` by tests (2026-12-01, backlog #1517, the escrow twin of dataquest #1406): seven new tests (`test/actOnStaleAtDefaultsToNow.test.ts`) cover the `context.at` default — the action receives the screening `now` byte-identical and a dispatch-style action stamping `context.at` writes an EXPIRE entry at exactly that instant (not the wall clock, ~56 days later), an explicit string or Date pin still wins, every batch entry shares the same screening instant, a custom action dispatching with its own `at` is not steered by `context.at`, a past screening `now` stamps that past instant, and a dry-run rehearsal followed by the live run stamps the same instant (rehearsal == live). Mutation verification (replacing `atOpt ?? now.toISOString()` with the wall clock in an isolated scratch copy: 5 of 7 new tests turn red — exactly the default-dependent ones, the two explicit-pin tests stay green — while the 29 sibling stale/deadline executor tests stay green — scratch deleted). No `src/` change: the tests revealed no gap. Test counts 3164 -> 3171; README test counts updated.
- Release settlement netting in integer cents now has a measured throughput baseline (2026-12-01, backlog #1514): `bench/bench.ts` gains a `settleReleaseCents` row over 4 fixed inputs in whole cents — the golden 1,063,000, 100,000, a large 100,000,000, and a 1,000-at-125-bps half-cent edge (the dollar row's inputs at exactly ×100) — measured at ~191,206 ops/sec (5.23 µs/op) for one call per input per op. Every timed iteration checks each case against hand-computed proFeeCents / netCents expectations, re-checks net conservation (net + fee + credits = gross, so the still-locked remainder is exactly 0 on a full release) and the dollar `settleRelease` agreement at exactly ×100; the half-up boundary (115 cents at 5000 bps → fee 58, net 57) and the over-release refusal (credits past gross − fee → `net payout would be negative`) are pinned once, outside the timed loop. The row is slower than the dollar release row because each timed iteration also runs the dollar-twin cross-check; the same run measured the dollar row at ~311,445 ops/sec against its table value of ~1,109,399, so the absolute figures carry the usual shared-host variance. Mutation verification (changing the golden netCents expectation by one cent in an isolated scratch copy: the bench exits 1 with `benchmark self-check failed: settleReleaseCents` at the pre-check — scratch deleted). README Benchmarks gains the measured row; no `src/` change.
- Still-locked remainder is now readable straight from the audit history (2026-12-01, backlog #1511): new pure helper `lockedBalanceFromHistory(history, escrowId?)` (exported from the package entry) returns the FUND total minus every PARTIAL_RELEASE tranche while the escrow is open, and 0 once a terminal settlement event (RELEASE / ARBITRATE_RELEASE / ARBITRATE_REFUND / ARBITRATE_SPLIT / EXPIRE) has landed — the terminal leg moves the remainder out and the released reader never counts it, so a plain `deposit - released` overstates the locked balance after a full release. The FUND requirement is delegated to `depositAmountFromHistory` (same `settlement requires a FUND amount` error, including an amountless FUND), an amountless PARTIAL_RELEASE throws the released reader's wording, an explicit `escrowId` is validated with the `cannot read settlement amount` prefix, and a non-array history fails fast with `invalid lockedBalanceFromHistory: history must be an array` (backlog #1359). Eight new tests (`test/lockedBalanceFromHistory.test.ts`: mid-settlement remainder on the golden 10,630 − 4,252 = 6,378, fully-tranched to 0, terminal RELEASE with tranches outstanding → 0, ARBITRATE_SPLIT 70/30 → 0, EXPIRE → 0, no-FUND / amountless-FUND throw, invalid escrowId label, agreement with `settlePartialRelease`'s `remaining`). Mutation verification (removing the terminal-zeroing branch in an isolated scratch copy: exactly the 3 terminal tests turn red, the other 5 stay green — scratch deleted, checkout untouched). Test counts 3156 -> 3164; README settlement section updated to the new reader.
- Idempotency keys are now bound to the dispatch they first executed (2026-12-01, backlog #1508, the escrow mirror of dataquest #1424): `dispatch` used to treat a seen key as a bare no-op whatever the caller replayed under it, so a PARTIAL_RELEASE of $200 retried under a key first consumed by a $100 release returned "success" with no history residue and the caller believed the $200 had been released. Each consumed key now carries an `IdempotencyFingerprint` (`event` + `actor` + `amount` — rounded to cents the way `dispatch` records it — + `settlementRef` + `refundRef` + `splitCents` + `evidence`; `at`, `expectedSeq`, and `note` are deliberately excluded, so a legitimate retry may carry a fresh timestamp or annotation). Same key + same fingerprint is still a full no-op; same key + different fingerprint throws `dispatch conflict: idempotency key "<key>" was already used for <event>, got <event>` with no state, history, or key residue, checked after the `expectedSeq` guard and before transition and RBAC checks. The binding rides in snapshots as `idempotencyKeyFingerprints` next to `idempotencyKeys` (validated fail-closed on restore: unknown event, fingerprint for an unconsumed key, unknown field, or bad payload value are all rejected), survives `toJSON()`/`fromJSON()` and `fromHistory()` re-attachment, and `diffEscrowSnapshots` reports a binding change as `idempotencyKeyFingerprintsChanged` even when the key set is identical. A key with no fingerprint — seeded through the constructor or restored from a pre-fingerprint snapshot — keeps the old any-event no-op: the binding is recorded where the dispatch happened, never invented afterwards. `IdempotencyFingerprint` is exported from the package entry. Twenty new tests (`test/idempotencyFingerprint.test.ts`: same-payload no-op, per-field conflicts for event / amount / actor / settlementRef / refundRef / splitCents / evidence, note and `at` exclusion, recorded-cents comparison, conflict-before-transition/RBAC, failed dispatch consuming no key, snapshot round-trip + legacy restore, fail-closed snapshot validation, `fromHistory` re-attachment, constructor-seeded legacy keys, diff flag, `fromJSON` opts union, stale-`expectedSeq` precedence); eleven existing test files updated to the binding (the cross-event no-op test now expects the conflict, snapshot assertions carry the fingerprint record). Mutation verification (neutralizing `sameIdempotencyFingerprint` to always-true in an isolated scratch copy: 14 of 20 new tests turn red — every conflict-dependent one — while the 6 that stay green are exactly the ones that do not depend on the comparison: exact-replay no-op, note/`at` exclusion, fail-closed snapshot validation, stale-`expectedSeq` precedence, diff flag — scratch deleted, checkout untouched). Test counts 3136 -> 3156; README idempotency section rewritten to the binding and test counts updated.
- CLI demo shows the stuck-escrow screening end to end (2026-11-30, backlog #1500, the escrow mirror of dataquest #1483): after the deadline watchdog's dry run and live run, the demo screens the same batch once more with `stuckEscrows()` at the same fixed `now` — only the past-deadline `DISPUTED` escrow (DEMO-ESC-007) is stuck, the `FUNDED` one is now `EXPIRED` (terminal) and the stale-only one was never overdue — and prints the executor's own `unexpirable` list ([DEMO-ESC-007], the same set derived independently by the executor's classification), the stuck + expirable partition of the pre-execution overdue set, and the routing (stuck -> an arbitrator, not another expiry attempt). The stuck escrow kept its `DISPUTED` state and 2-entry history (FUND + DISPUTE) through both runs, pinned against a snapshot taken before the dry run, and any drift fails the demo outright (`demo fixture broken`). `DemoResult` gains `deadlineStuckSelected` / `deadlineStuckUnchanged`. Three new tests (`test/demo.test.ts`: selection + unexpirable-list agreement + partition + untouched history, printed lines verbatim with segment order, two-run byte-identical segment). Mutation verification (returning the pre-execution expired selection instead of screening in an isolated scratch copy: the fixture guard throws and all 3 new tests turn red — scratch deleted, checkout untouched). Test counts 3133 -> 3136; README demo walkthrough updated.
- Arbitrated-split settlement in float dollars now has a measured throughput baseline (2026-11-30, backlog #1497): `bench/bench.ts` gains a `settleArbitrationSplit` row over the golden 70/30 split (gross 10,630, creator 7,441 at 500 bps — proFee 372.05, creator net 7,068.95, sponsor 3,189, outflow 10,630, balanced), measured at ~1,630,641 ops/sec (0.61 µs/op) for one call per op on the second of two runs (the first run measured ~664,395 ops/sec under heavier shared-host load; the cents row on the same runs measured 61,351 ops/sec against its table value of ~180,241, so the absolute figures carry the usual shared-host variance). Every timed iteration checks the split against hand-computed expectations and the creator leg against the independent `settlePartialRelease` call; the 100-referral-credit variant (creator net 6,968.95, sponsor unchanged), the half-up 1.15-at-5000-bps edge (fee 0.57 here — float dust — versus 58 cents exactly in the cents twin), the golden split's agreement with the cents `settleArbitrationSplitCents` at exactly ×100, and the over-gross refusal are pinned once, outside the timed loop. Mutation verification (changing the golden creator-net expectation by one cent in an isolated scratch copy: the bench exits 1 with `benchmark self-check failed: settleArbitrationSplit` at the pre-check — scratch deleted). README Benchmarks gains the measured row; no `src/` change.
- NDJSON import of JSON scalar lines is now pinned by tests (2026-11-30, backlog #1495, the escrow twin of dataquest #1492): five new tests (`test/ndjson.test.ts`) cover `42`, `"x"`, `null`, and `[1,2]` each being rejected as `invalid ndjson: line 1: entry must be an object`, a scalar after a blank line reporting its physical line (line 2, not entry index 1), a scalar after a valid entry reporting that entry's physical line, a scalar error being reported before a later broken-chain entry, and a non-JSON line still winning over a later scalar line. Mutation verification (neutralizing `retagLine` to pass the parser error through unchanged, then restoring byte-identical, sha256-verified): 6 of 16 ndjson tests turn red — the 5 new ones plus the existing blank-line test — restored after. No `src/` change: the tests revealed no gap. Test counts 3128 -> 3133; README test counts updated.
- CLI demo shows the watchdog dry-run rehearsal end to end (2026-11-30, backlog #1494): before either watchdog executor runs, the demo rehearses both axes with `dryRun: true` over the SAME batches — the stale axis would act on the one stale escrow (DEMO-ESC-004), the deadline axis would expire the past-deadline FUNDED escrow (DEMO-ESC-008) and classifies the DISPUTED one (DEMO-ESC-007) unexpirable — and a closing rehearsal segment prints both verdicts, the zero-residue check (all 6 escrows keep state and history length through both dry runs), and the rehearsal==live match, the "rehearse first, then execute" shape a finance operator runs before any batch expiry. The rehearsal shares the live action function, and any drift fails the demo outright (`demo fixture broken`). `DemoResult` gains `staleActionDryRunResults` / `staleDryRunUnchanged` / `deadlineExpireDryRunResults` / `deadlineDryRunUnchanged` / `watchdogDryRunMatchesLive`. Three new tests (`test/demo.test.ts`: dry-run values + zero residue read off the escrows + rehearsal==live match, printed lines verbatim with segment order, two-run byte-identical segment). Mutation verification (dropping `dryRun: true` from the deadline rehearsal in an isolated scratch copy: the fixture guard throws and all 185 demo tests turn red — scratch deleted, checkout untouched). Test counts 3125 -> 3128; README demo walkthrough updated.
- FUNDED partial-release guards now have pinned tests (2026-11-30, backlog #1491): seven new tests (`test/partialReleaseReportFundedGuards.test.ts`) cover the two fail-closed guards in `buildSettlementReport`'s FUNDED branch — an empty audit history throws `funded escrow has an empty audit history`, and a history containing a RELEASE or ARBITRATE_RELEASE event throws `state is FUNDED but the audit history contains a release event` — plus the guard firing before money math (an over-large slice on a released history still reports the release-event error), both failing calls leaving the source escrows untouched with a legal report still buildable afterwards, and the batch wrapper forwarding the guard error per entry without blocking later entries. A legal FUNDED slice is pinned as the control. Mutation verification (removing both guards in place, then restoring byte-identical, sha256-verified): 6 of 7 new tests turn red, only the control stays green. No `src/` change: the tests revealed no gap. Test counts 3118 -> 3125.
- Integer-cents refund settlement now has a measured throughput baseline (2026-11-30, backlog #1488): `bench/bench.ts` gains a `settleRefundCents` row over 4 fixed inputs in whole cents — the golden 1,063,000, 100,000, a large 100,000,000, and a 1-cent edge (the dollar row's inputs at exactly ×100) — measured at ~386,186 ops/sec (2.59 µs/op) for one call per input per op. Every timed iteration checks the sponsor receives the full deposit, creator / platform / referrer are exactly 0, totalOutflowCents equals the deposit, and balanced is true, and re-checks the dollar `settleRefund` agreement at exactly ×100; a negative and a fractional depositCents are pinned once, outside the timed loop, to throw the exact `depositCents must be a finite non-negative integer number of cents` error. The row is slower than the dollar refund row (~1.2M ops/sec) because each timed iteration also runs the dollar-twin cross-check; the cents function itself is plain safe-integer passthrough. README Benchmarks gains the measured row; no `src/` change.
- CLI demo shows the `parseRetryAfter` Node timer-ceiling clamp end to end (2026-11-29, backlog #1485): the Retry-After parsing segment's fixed corpus grows 7 -> 9 with the two over-ceiling hints from backlog #1476 — `"999999999999999999999"` and a 30-day-out HTTP-date (`Sun, 05 Apr 2026 08:17:00 GMT`) — both printed as `2147483647` (2^31 - 1 ms), plus a second sender-rule line stating that a hint past the ceiling waits the ceiling instead of misfiring after ~1ms, so an over-large hint never becomes an immediate retry. `DemoResult.retryAfterParsed` keeps its shape (no new fields); two existing tests (`test/demo.test.ts`: hand-pinned expectations incl. both clamp values, printed lines verbatim, segment order, two-run byte-identical segment) updated. Test counts unchanged (3118); README demo walkthrough updated.
- Strict settlement webhook verification now has a measured throughput baseline (2026-11-29, backlog #1482): `bench/bench.ts` gains a `verifySettlementWebhookStrict` row over the fixed signed webhook under `{ secrets: [secret], now }` — only `secrets` and `now` are passed, so the three strict defaults (5-minute `maxAgeMs`, 60-second `maxFutureSkewMs`, `requireEventId: true`) resolve on every call — measured at ~66,064 ops/sec (15.14 µs/op) for one call per op, pinning `true` on every iteration. Outside the timed loop, the same signed body 1 ms past the 5-minute window is pinned to `false` while the signature itself still verifies under the legacy verifier (only the strict age gate rejects it), the exact 5-minute boundary still verifies (inclusive), and the keyless twin from the requireEventId fixture is pinned to `false` (fail-closed: a verified signature with no dedupe key is refused). README Benchmarks gains the measured row; no `src/` change.
- CLI demo shows the recommended strict receiver path end to end (2026-11-29, backlog #1479): a new segment runs the main settlement webhook through `verifySettlementWebhookStrict` on a fixed clock — fresh (now 1 minute after `at`, inside the 5-minute default `maxAgeMs`) it passes, the identical signed body 10 minutes after `at` is refused (the signature is still valid; the replay window has closed), and the keyless twin from the `requireEventId` segment is refused at the fresh instant (no dedupe key, fail-closed). `DemoResult` gains `webhookStrictFresh` / `webhookStrictStale` / `webhookStrictKeyless` with the two injected instants as exported `DEMO_WEBHOOK_STRICT_FRESH_NOW_MS` / `DEMO_WEBHOOK_STRICT_STALE_NOW_MS` fixtures. Two new tests (`test/demo.test.ts`: three verdicts + independent strict re-verification including the signature-only control at the stale instant, printed lines verbatim with segment order, two-run byte-identical segment). Test counts 3116 -> 3118; README demo walkthrough updated.
- CLI demo walks the third arbitration outcome end to end (2026-11-29, backlog #1470): a new DEMO-ESC-045 escrow is funded with the golden deposit, disputed, and split 70/30 by a 2-of-3 quorum — `dispatchArbitration(..., "split", { split: { creatorCents: 744100, sponsorCents: 318900 } })` — then settled in whole cents by `settleArbitrationSplitCents` (creator net 706,895, proFee 37,205, sponsor 318,900, outflow 1,063,000, balanced), with the split recorded on the ARBITRATE_SPLIT audit entry and the four party nets summing to zero. The segment also shows the honest boundary: `buildSettlementReport` has no split branch and refuses the split-terminal history fail-closed with the pinned error, so the split result — not a restated full release — is the settlement record. Three new tests (`test/demo.test.ts`: split values + conservation + entry shape + report refusal, two-run byte-identical segment, compiled-script section); mutation verification (the demo's own party-net guard caught the first draft's sponsor net: -gross is wrong when the sponsor is refunded its share, the correct net is the creator share out, -744100 — fixed before the suite ran). Test counts 3107 -> 3110; README demo walkthrough updated.
- Strict webhook verification now has end-to-end replay coverage (2026-11-29, backlog #1467): four new tests (`test/verifySettlementWebhookStrictReplay.test.ts`) replay one captured delivery instead of building a stale one — the same legitimately-signed bytes verify on first delivery (string and object bodies), are rejected 1ms past the 5-minute window while the signature itself still verifies under the legacy verifier (only the strict age gate rejects them), are still accepted exactly at the 5-minute boundary, and are rejected when the `eventId` is swapped (the signature no longer matches, and re-signing the tampered body restores a pass, so the rejection is the signature, not the eventId value). A replay inside the window still verifies under strict — bounding the window is strict's job, deduplication is `SettlementEventDedupe`'s — so the last test drives both layers on one clock: a replay 4 minutes after first delivery passes strict but is caught by the dedupe, and past the window strict rejects it on its own. No `src/` change: the tests revealed no gap. Mutation verification (widening `STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS` to one hour turns the replay test red — restored after). Test counts 3103 -> 3107; README strict section updated.
- Clock rewind can no longer shorten the settlement dedupe window (2026-11-29, backlog #1464): `SettlementEventDedupe` now records a first sighting at a monotonic floor — the latest time the store has observed from its injected clock — instead of the raw clock reading, so an `eventId` recorded while the clock is rewound (NTP correction, VM restore) keeps its nominal TTL instead of expiring early and letting a replay inside the TTL be re-admitted as a first sighting. The floor advances on every injected-clock read, is seeded from a restored snapshot's entries, and survives `clear()` (clearing forgets ids, not the clock's history); an explicit `now` passed to the read-only `has()` probe never moves it. The duplicate direction was already fail-closed and is unchanged. Seven new tests (`test/settlementEventDedupeClockRewind.test.ts`: nominal TTL kept across a 30-minute rewind, no retention past TTL + rewind, duplicate fail-closed while rewound, snapshot export carries the clamped timestamp, restore seeds the floor, clear keeps the floor, un-rewound records unchanged); mutation verification (dropping the clamp turns 4 of 7 new tests red; dropping the restore seeding turns the restore test red — both restored after). Test counts 3096 -> 3103; README dedupe section updated.
- Arbitrated-split settlement now has a measured throughput baseline (2026-11-29, backlog #1461): `bench/bench.ts` gains a `settleArbitrationSplitCents` row over the golden 70/30 split in whole cents (gross 1,063,000, creator 744,100 at 500 bps — proFee 37,205, creator net 706,895, sponsor 318,900, outflow 1,063,000, balanced), measured at ~180,241 ops/sec (5.55 µs/op) for one call per op. Every timed iteration checks the split against hand-computed expectations and the creator leg against the independent `settlePartialReleaseCents` call; the 10,000-referral-credit variant (creator net 696,895, sponsor unchanged), the half-up 115-at-5000-bps edge (fee 58, net 57), the golden split's agreement with the dollar `settleArbitrationSplit` at exactly ×100, and the over-gross refusal are pinned once, outside the timed loop. README Benchmarks gains the measured row; no `src/` change.
- Dollar twin of the arbitrated-split settlement (2026-11-28, backlog #1458): new pure helper `settleArbitrationSplit` (with `ArbitrationSplitSettlementInputs` / `ArbitrationSplitSettlement` types, exported from the package entry) mirrors `settleArbitrationSplitCents` for float-dollar callers — the creator leg delegates to `settlePartialRelease` (fee on the creator share only, same `round2` rounding and negative-net guard) and the sponsor leg is the release's `remaining` (full refund of the rest), so the two shares sum to the gross by construction; unknown fields fail closed and a creator share above the gross throws `creator must not exceed gross`. The float-dust caveat is documented, not hidden: gross 1.15 at 5000 bps fees 0.57 here versus 58 cents exactly in the cents version, and the golden 70/30 split agrees with the cents twin at exactly ×100. Seven new tests (`test/arbitrationSplit.test.ts`: golden split + cents agreement, creator-leg agreement with `settlePartialRelease`, the 1.15 dust case pinned against both twins, referral credits landing on the creator leg only, over-gross and invalid-input rejection, zero creator share); README arbitration section updated. Test counts 3089 -> 3096.
- Integer-cents batch settlement now has a measured throughput baseline (2026-11-28, backlog #1452): `bench/bench.ts` gains a `settlePartialReleasesCents` row over 4 fixed batches in whole cents — the golden 1,063,000 settled in one batch [425,200, 637,800] at 500 bps, a mid-size 200,000 batch with 2,500 referral credits, a large-gross 100,000,000 batch at 250 bps with 125,025 credits, and ten 1-cent tranches at 5,000 bps (the #1441 bound-attaining shape). Every timed iteration checks each batch against hand-computed per-tranche fee / net / remaining and batch totals, re-checks net conservation on every batch, and pins the ten-tranche batch's fee exactly 5 cents above the one-shot fee on the same 10 cents — the ⌊n/2⌋ divergence bound attained, not just respected; the golden batch's totals against the dollar `settlePartialReleases` on the same inputs at exactly ×100 (±0¢) and the [60,000, 60,000]-against-100,000 over-pay refusal are pinned once, outside the timed loop. README Benchmarks gains the measured row; no `src/` change.
- Arbitrated split outcome for disputed escrows (2026-11-28, backlog #1449): `DISPUTED` gains a third arbitration edge, `ARBITRATE_SPLIT` → `RELEASED`, so an arbitrator can divide the still-locked balance between creator and sponsor instead of only releasing or refunding it in full. `dispatchArbitration` accepts outcome `"split"` with `opts.split: { creatorCents, sponsorCents }` (whole cents, required on a split, rejected on the other outcomes); `dispatch("ARBITRATE_SPLIT", …, { split })` validates the shape (non-negative safe integers, no unknown fields, detached copy recorded) and requires the two shares to sum exactly to the locked balance — compared in `BigInt`, so an overflowing sum is rejected as a mismatch, not rounded — with no history residue and no idempotency key consumed on rejection. The split is recorded verbatim on the audit entry (`splitCents`, covered by the hash chain, round-tripped through snapshots and NDJSON, parser-rejected on any other event), `settlementRef` is now accepted on a split (naming the one batch carrying both legs) and the opt-in `requireSettlementRef` gate covers it, and the quorum `statementScope` outcome accepts `"split"` so a split-scoped quorum allows a split and refuses a release. New pure helper `settleArbitrationSplitCents` settles the creator leg exactly like a single partial release of the same amount (fee on the creator share only, same half-up `BigInt` rounding) and refunds the sponsor remainder in full, agreeing with `settlePartialReleasesCents` on the creator leg. `buildSettlementReport` has no split branch yet and refuses a split history fail-closed rather than restating it as a full release. Thirty-four new tests (`test/arbitrationSplit.test.ts`: quorum gating, sum/negative/fractional/overflow rejection, 70/30 and boundary splits, prior-partial-release netting, refs and gates, split- and arbitration-scoped quorums, idempotent retry, caller-mutation isolation, snapshot/NDJSON round-trips, parser rejection, report refusal, and the settlement helper's agreement with the partial-release math); the transition table grows 17 → 18 edges and the state diagram, demo pins, bench fixtures, and README arbitration section are updated to match. Test counts 3050 -> 3084.
- Partial-release fee divergence is now pinned, not just golden-cased (2026-11-28, backlog #1441): `settlePartialReleasesCents` rounds each tranche's fee half-up separately, so the batched total fee can differ from the one-shot fee on the same total released amount by up to ⌊n/2⌋ cents for n tranches — the backlog item's proposed ⌊n/2⌋+1 bound was re-verified with exact BigInt arithmetic and tightened by one cent (200,000 seeded splits, observed maximum exactly ⌊n/2⌋ for n = 2..8, never more). Nine new tests (`test/partialReleaseFeeDivergence.test.ts`: golden cents fixture exact, a real nonzero divergence of 1 cent on two 10-cent tranches at 250 bps, the tight bound attained exactly by ten 1-cent tranches at 5000 bps, a 120-case seeded sweep staying within ⌊n/2⌋ with per-tranche fee delegation pinned, n = 1 zero divergence, partial batches measured against the fee on the total released rather than the gross, net conservation with first-tranche-only credits across 40 seeded cases, 0/10000 bps extremes, and the half-up 0.5-cent discriminator); mutation verification (dropping the +5000n half-up term to floor rounding turns the new tests red — the half-up pin fails 0 vs 1 — restored after). No `src/` change. Test counts 3041 -> 3050; README settlement section gains the divergence bound.
- CLI demo shows the settlement webhook's deterministic `eventId` rebuild contract (2026-11-28, backlog #1438): the demo rebuilds the main settlement's webhook twice with a fixed `now` and no `eventId` option — both builds carry the same derived id (`settlement-DEMO-ESC-001-4-b63d4915502f`) and the same signature — while the dispute escrow's settlement derives a different id and an explicit `eventId` still overrides; a fresh receiver dedupe counts the first build new and the rebuild a duplicate, so the rebuild is dropped, not booked twice. One new test (`test/demo.test.ts`: derived ids pinned from the reports' own anchors, rebuild identity, explicit override, dedupe verdicts, independent re-verification, printed lines with position after the dispute refund report, and two-run byte-identical section); mutation verification (derivation back to `randomUUID()` turns the new test red — the two builds mint different ids and the dedupe counts both new — restored after). Test counts 3040 -> 3041; README demo walkthrough updated.
- Overdue-but-unexpirable escrows are now classified, not failed (2026-11-27, backlog #1434): `expireOverdueEscrows` used to report every overdue `DISPUTED` escrow as `{ expired: false, error: "invalid transition: EXPIRE from DISPUTED" }` on every watchdog run — the same transition error, forever, with no way to tell "already expired" from "overdue but can never expire". The executor now classifies those escrows as `{ expired: false, unexpirable: true }` (no error, no dispatch attempted, escrow untouched), and the dry-run predictor reports the same classification, so a rehearsal and the real run agree; a backdated `now` or a `rolePolicy` that does not admit `system` still reports its error, and the edge check runs after the clock check in both modes, so a backdated `at` still surfaces its own error first. New pure selector `stuckEscrows(escrows, now?)` lists exactly the unexpirable subset (overdue AND no `EXPIRE` edge, read off the transition table rather than hard-coded to `DISPUTED`), so `stuckEscrows` plus the expirable overdue set partitions `expiredEscrows` with no overlap and no gap. Seventeen new tests (`test/stuckEscrows.test.ts`, 12: stuck selection across DISPUTED/FUNDED/VERIFIED/CREATED/not-overdue/terminal/deadline-less, input order + purity, partition, live and dry-run executor agreement; `test/batchSelectorShape.test.ts`, 5: the new selector shares the batch-shape guard), mutation verification (dropping the edge check turns 5 of 12 new tests red; dropping the executor classification turns 9 executor tests red; dropping the predictor classification turns 4 dry-run tests red — all restored after); nine pre-existing tests that pinned the old transition-error contract were rewritten to the classification (executor, entry, rolePolicy, subscribe, dry-run, requireActor, verified-expire, and the demo's watchdog section + golden output), plus the bench failure-isolation fixture; the demo's `DemoResult` doc had called the DISPUTED escrow VERIFIED — fixed to DISPUTED while the contract was touched. No `EXPIRE` edge was added: `DISPUTED` deliberately keeps none (backlog #1422), only the reporting changed. Test counts 3023 -> 3040; README watchdog and dry-run sections updated. Note: `npm run bench` is broken at HEAD before this change (pre-existing, verified on a pristine copy): the hand-built empty-window report fixture carries `parties: []`, which the tightened `renderReport` validation now rejects — left untouched here, flagged for its own backlog item.
- Terminal settlement at per-tranche actual rates (2026-11-26, backlog
  #1421): `buildSettlementReport` accepts an optional
  `priorTrancheSettlements` array — each prior PARTIAL_RELEASE
  tranche's actual `{ released, proFeeBps, referralCredits? }`, in
  trail order — so a RELEASED report settles each prior tranche at the
  rate it was really reported at and only the still-locked remainder
  at the terminal rate, instead of restating every earlier slice at
  the terminal rate; a REFUNDED / EXPIRED report splits the released
  total into the tranches' net total (creator row) and pro-fee total
  (platform row) instead of folding the fee into the creator row.
  Without the splits both branches keep their previous behavior
  exactly (now documented as the folded fallback). A supplied split
  whose amount or count does not line up with the trail's tranches
  fails closed, as does supplying splits for a non-terminal escrow;
  each tranche settles through `settlePartialRelease`, so fee
  rounding and the negative-net guard match every other settlement
  path. Twelve new tests in
  `test/terminalSettlementTrancheRates.test.ts` (backlog probe:
  deposit 10000, tranche 5000 at 500bps, terminal at 1000bps —
  lifetime fee 750, not the restated 1000; same-rate byte-identity
  regression; per-tranche referral credits counted once; two-tranche
  accumulation; REFUNDED / EXPIRED row splits; amount and count
  mismatch fail-closed; bad shape and out-of-range rate fail closed;
  non-terminal use fails closed; summarize / reconcile unchanged;
  empty splits behave like omitting them), mutation verification
  (forcing prior tranches to 10000bps turns 7 of the 12 tests red,
  restored after); test counts 2974 -> 2986; README terminal-report
  paragraph updated.

- Integer-cents settlement helpers (2026-11-25, backlog #1401):
  `settleReleaseCents` / `settlePartialReleaseCents` /
  `settlePartialReleasesCents` / `settleRefundCents` in
  `src/settlement.ts` take and return whole cents and round the fee a
  single time, half-up, in exact integer arithmetic (`BigInt`), so the
  float dust in the dollar helpers cannot flip a half-cent — gross
  1.15 at 5000 bps fees 0.57 in `settleRelease` but 58 cents exactly
  here, and a `Number.MAX_SAFE_INTEGER` gross stays exact. The batch
  helper's cumulative guard compares against `grossCents - cumulative`
  instead of adding first. The dollar helpers stay unchanged for
  existing callers; the cents form is the recommended path for new
  callers. Fifteen new tests in `test/settleReleaseCents.test.ts`
  (19.99 golden, half-cent boundary, float-divergence pin, credits,
  negative net, invalid inputs, MAX_SAFE_INTEGER exactness,
  dollar/cents agreement table, partial + batch + refund), mutation
  verification (removing the half-up `+ 5000n` turns the 19.99 test
  red: fee 99 vs 100, restored after); test counts 2876 -> 2891;
  README "How precise is the money math?" section updated.

- CLI demo settlement/refund reference-gate segment (2026-11-21,
  backlog #1313): `src/demo.ts` shows `requireSettlementRef` /
  `requireRefundRef` on branch escrows — a reference-free RELEASE /
  ARBITRATE_REFUND is refused with the pinned error and zero history
  residue, a snapshot restore keeps the gate, the same dispatch with a
  reference passes and records it verbatim, and a default escrow (flag
  off) keeps the pre-gate behavior. New `DemoResult` fields
  (`settlementRefGate*` / `refundRefGate*`), two new demo tests (fields
  + printed lines + position + determinism, and a broken
  refusal-message expectation verified to fail the new test),
  test counts 2489 -> 2491; README demo section updated.

- CLI demo outbox error-truncation segment (2026-11-21,
  backlog #1307): `src/demo.ts` shows `truncateOutboxError` in
  the settlement-outbox segment — a fixed 1500-char failure is
  truncated to exactly `MAX_OUTBOX_ERROR_LENGTH` (1024) chars
  ending with the `…[truncated]` marker, a short error is kept
  verbatim, and the same long error recorded in a fresh outbox
  lands in the ledger already truncated (the cap is applied at
  record time). New `DemoResult` field (`outboxErrorTruncation`),
  one new demo test (fields + printed lines + position, and a
  broken truncated-length expectation verified to fail it),
  test counts 2488 -> 2489; README demo section updated.

- `releasedAmountFromHistory` benchmark row (2026-11-21,
  backlog #1305): `bench/bench.ts` gains a released-total row over
  a fixed 4-shape corpus — two PARTIAL_RELEASE tranches summing to
  the golden 10,630 (4,252 + 6,378), a single release of 5,000, a
  funded escrow with no release at all (0, not an error), and a
  PARTIAL_RELEASE recorded without an amount (exact fail-fast
  error) — measured ~3,628 ops/sec (275.64 µs/op) on this run
  (Node v24.22.1, AMD EPYC 9D25, machine-local, not a guarantee),
  with every total re-checked against hand-pinned expectations and
  the fail-fast shape against its exact error message on every
  iteration. README Benchmarks table + narrative updated; a broken
  total expectation was verified to fail the bench at the row's
  self-check (exit 1) before restoring. Also fixed in the same
  commit: the bench's pinned `parseEscrowHistory` tamper error
  still carried the pre-#1296 generic message, so `npm run bench`
  failed at module load on clean HEAD — updated to the #1296 form
  naming the first broken entry (`history[1]: … at entry seq 2`).

- CLI demo amount-strings segment (2026-11-21, backlog #1304):
  `src/demo.ts` shows `parseMinorUnits` in the fee section — the
  strict decimal-to-cents path for callers holding amounts as text:
  `"106.30"` -> 10630, `"0.05"` -> 5, `"106"` -> 10600, with the
  golden deposit parsed from `"10630.00"` landing on the same
  1,063,000¢ the integer-cents segment computed, and `"10.005"` /
  `"abc"` refused with the pinned strict-decimal error. New
  `DemoResult` fields (`parseMinorUnitsCases`,
  `parseMinorUnitsGoldenDeposit`, `parseMinorUnitsRejected`), one new
  demo test (printed lines + fields + position, and a broken pinned
  expectation verified to fail it), test counts 2487 -> 2488; README
  demo section updated.

- Snapshot persistence for the settlement/refund reference gates
  (2026-11-19, backlog #1256): `EscrowOptions.requireSettlementRef` /
  `requireRefundRef` are now part of `toJSON()`/`fromJSON()` snapshots
  (written only when true, following the `requireActor` precedent from
  #1078) — a restored escrow keeps enforcing both gates instead of
  silently dropping them, an explicit `fromJSON` opt overrides either
  gate in either direction, and a legacy snapshot without the fields
  restores with the gates off. The parser rejects non-boolean values
  (`invalid snapshot: … must be a boolean, …`), `diffEscrowSnapshots`
  reports `settlementRefGateChanged` / `refundRefGateChanged`, and the
  signed-snapshot envelope carries both gates (flipping one inside an
  envelope fails the MAC check). The two stale "never written into
  snapshots" statements in the gate tests, README, and SECURITY.md now
  describe the persisted behavior; the README Persistence entry-field
  list also gains the previously omitted `refundRef`. New
  `test/snapshotRequireRefs.test.ts` (14 cases), test counts
  2256 -> 2270.

- CLI demo event-level RBAC segment (2026-11-19,
  backlog #1247): `src/demo.ts` finally closes with a rolePolicy
  segment mirroring the dataquest demo's #476 — a dedicated escrow
  constructed with the pinned `DEMO_ROLE_POLICY` (FUND: [sponsor],
  DISPUTE: [moderator], ARBITRATE_RELEASE / ARBITRATE_REFUND:
  [arbiter]) refuses a covered event from a wrong actor or with no
  actor at all with the pinned `actor not authorized for …` error
  and zero state/history residue, while an allowlisted actor
  advances it and the uncovered SUBMIT_MILESTONE / VERIFY_PASS run
  actor-less; a second escrow built without a policy drives the
  same FUND -> SUBMIT_MILESTONE -> VERIFY_PASS -> DISPUTE ->
  ARBITRATE_RELEASE route with no actor at all, the pre-policy
  behavior unchanged. README demo section and RBAC bullet updated,
  test counts 2245 -> 2247; two new demo tests (in-process verdicts
  with an independent re-drive cross-check + printed lines +
  determinism), and a broken pinned state expectation was verified
  to fail the demo at the guard before restoring.

- CLI demo batch-summary export/import/diff segment (2026-11-18,
  backlog #1242): `src/demo.ts` renders the day-end batch summary
  three ways after the summary section — `renderSettlementReportsSummary`
  as plain text, `renderSettlementReportsSummaryCsv` and
  `renderSettlementReportsSummaryJson` as the interchange forms —
  reads the CSV and JSON back (each import deep-equals the summary
  and re-renders byte-identically), re-summarizes the batch with one
  more escrow settled (DEMO-ESC-040, released on the golden deposit
  at the standard 500 bps) and diffs the two summaries with
  `diffSettlementReportsSummaries` (total 3 -> 4, reports 2 -> 3,
  released 1 -> 2, totals 21,260 -> 31,890, creator net 10,098.50 ->
  20,197, platform net 531.50 -> 1,063, sponsor net -10,630 ->
  -21,260; errors, refunded, remaining, and balanced unchanged and
  absent from the diff), and refuses a CSV with a tampered header
  with the pinned error. README demo section and test counts
  2244 -> 2245; one new demo test (round-trips + diff + printed
  lines + determinism), and a broken diff-total expectation was
  verified to fail the new test at the demo guard before restoring.

- `history` getter defensive-copy benchmark row (2026-11-18,
  backlog #1238): `bench/bench.ts` gains a `get history()` row over
  the fixed 64-entry RELEASED escrow the `stateAt` row measures
  (BENCH-STATEAT-001, FUND of the golden 10,630 plus 60 top-ups of
  1, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE) — measured
  ~21,058 ops/sec (47.49 µs/op) on this run (Node v24.22.1, AMD
  EPYC 9D25, machine-local, not a guarantee), one timed pass per
  getter call with exactly 64 entries, seq 1..64, a frozen array of
  frozen entries, byte-identical content, and no shared entry
  references across consecutive calls checked on every iteration —
  plus outside-the-timed-loop probes pinning push / splice /
  entry-field-write rejection, a mutated detached copy leaving the
  internal history untouched, and `verifyHistoryChain` still true
  afterwards (the same assertions the historyFreeze unit tests
  pin). README Benchmarks table + narrative updated; a broken
  entry-count expectation was verified to fail the bench at the
  row's probe before restoring.

- CLI demo integer-cents fee segment (2026-11-18,
  backlog #1236): `src/demo.ts` gains a `calculateDepositCents`
  section inside the fee breakdown — the golden vector (1,063,000¢)
  and the fractional 1.25x vector (1,077,999¢) cross-checked against
  the dollar path ×100 to the cent, plus the cents-derived $10,630
  FUND refused by a fresh maxDeposit-10000 cap with the pinned error
  and zero history residue. README demo section and test counts
  2243 → 2244; one new demo test (section + determinism slice
  extended to 7 lines), and a broken cents-total expectation was
  verified to fail the new test at the demo guard before restoring.

- CLI demo settlement-reference-filter segment (2026-11-18,
  backlog #1233): `src/demo.ts` gains a
  `escrowsBySettlementRef` section over the seven-escrow
  day-end batch — DEMO-ESC-037 and DEMO-SETTLEMENT-REF-02
  share wire-2026-03-09-001 (one transfer settling two
  escrows), DEMO-SETTLEMENT-REF-03 alone carries
  wire-2026-03-10-002, an unknown ref reads [], and
  `escrowsByFilters` with the `settlementRef` axis agrees
  with the single-axis selector; the escrow released without
  a ref and the arbitration-released escrow match no ref, and
  all calls are pure. README demo section and test counts
  2241 → 2243; two new demo tests (section + determinism),
  and a broken shared-ref expectation was verified to fail
  the new test at the demo guard before restoring.

- `Escrow.fromJSON` policy snapshot round-trip benchmark row
  (2026-11-18, backlog #1231): `bench/bench.ts` gains a
  `toJSON()` + JSON text + `fromJSON()` row over a fixed
  policy-carrying escrow (BENCH-1231, rolePolicy
  { DISPUTE: ["moderator"] }, maxDeposit 12,000, driven FUND of
  the golden 10,630, SUBMIT_MILESTONE, PARTIAL_RELEASE of 1,000
  back to FUNDED, deadline 2026-01-31T00:00:00.000Z) — measured
  ~15,911 ops/sec (62.85 µs/op) on this run (Node v24.22.1, AMD
  EPYC 9D25, machine-local, not a guarantee), one timed pass
  re-exporting and restoring the 3-entry snapshot with the
  envelope's rolePolicy and maxDeposit checked byte-identical
  and the re-export checked identical to the source snapshot —
  plus outside-the-timed-loop probes pinning the post-restore
  enforcement: an unauthorized actor on DISPUTE refused with the
  pinned RBAC error and an over-cap FUND of 3,000 refused with
  the pinned deposit-cap error, both leaving state and history
  untouched. README Benchmarks table, prose, and run-date note
  refreshed with the real run; a broken RBAC expectation was
  verified to fail the bench at the probe before restoring.

### Changed

- `tsconfig.json` now enables `noUncheckedIndexedAccess` (2026-12-02, backlog #1532, the escrow twin of rfc9421 #1526): index-signature and array-index accesses are typed `T | undefined` throughout `src/`, `test/`, and `bench/`, so 2,211 previously silent unchecked reads now fail the compiler instead of the runtime. The fallout was fixed with non-null narrowing at the access the surrounding test or helper already guarantees present (`byParty.<role>!`, `summary.byCurrency.<CODE>!`, `urls[i]!`, `secrets[i]!` / `SECRETS[i]!`, `signatures[i]!` / `sigC!`, `dedupes[i]!`), plus one real syntax fix — the fuzz timing helper's `return { median!, worst! }` was invalid and is now `return { median: median!, worst: worst! }`. No `strict` or `exactOptionalPropertyTypes` setting was relaxed, and there is zero behavior change: no `src/` logic was touched, only type-level narrowing in tests, bench fixtures, and the tsconfig flag itself. Mutation verification (removing one `!` in `test/webhooks.test.ts` in place: `tsc --noEmit` goes red with TS18048 on both occurrences — restored after). Test counts unchanged (3194); `npx tsc --noEmit` clean and `npm test` 3194/3194 green.

### Fixed

- `parseRetryAfter` no longer returns an unbounded delay (2026-11-29, backlog #1476, mirroring dataquest #1471): a delay-seconds hint of `"999999999999999999999"` parsed to 1e21 ms, and a far-future HTTP-date to a comparably huge wait — both beyond the Node `setTimeout` ceiling (2^31 - 1 ms), where a timer warns and fires after ~1ms instead of the requested wait, so a direct caller arming `setTimeout` on the exported value would retry-storm instead of waiting. The internal delivery path was already safe (`retryDelayMs` clamps to `maxRetryDelayMs`, sleeps go through `clampTimerMs`), only the exported value was unbounded. Both branches now clamp to `MAX_NODE_TIMER_MS` via the same file's `clampTimerMs`, so the returned delay is always directly armable; values at or below the ceiling pass through unchanged. Four new tests in `test/parseRetryAfterClamp.test.ts` (huge delay-seconds clamps to 2^31 - 1, the 2147483.647 s / 2147483.648 s boundary passes through then clamps, a 30-day HTTP-date clamps, ordinary values unchanged); mutation verification (removing both clamp calls turns 3 of 4 new tests red — the ordinary-values control stays green — restored after, file byte-identical). The HTTP-date branch clamp is an extension beyond the item's letter, same hazard and same rationale as the dataquest #1471 mirror, which clamped both branches. Test counts 3112 -> 3116; README delivery section updated.

- The strict webhook downgrade guard now covers the future-skew leg too (2026-11-29, backlog #1473): `verifySettlementWebhookStrict` threw a configuration error for `{ maxAgeMs: undefined, requireEventId: false }` but silently accepted the mirror combination `{ maxFutureSkewMs: undefined, requireEventId: false }` — the `??` fallback restored the 60-second default so the gate still worked, but the intent/effect asymmetry meant the JSDoc's "except for one combination" promise was only half kept, mirroring the dataquest `#1468` gap. The guard now throws `cannot verify settlement webhook (strict): maxFutureSkewMs must not be explicitly disabled while requireEventId is false; …` for the mirror combination (age leg checked first, so disabling both windows still reports the age leg), and the JSDoc names both legs. Two new tests in `test/verifySettlementWebhookStrict.test.ts` (mirror combination throws the new message, both-windows-disabled still reports the age leg, explicit `maxFutureSkewMs: undefined` alone falls back to the 60-second default — fresh and exactly-60-seconds-future pass, 60,001ms fails); mutation verification (removing the new leg turns exactly the mirror-throw test red, 18 of 19 pass — restored after, file byte-identical). Test counts 3110 -> 3112; README strict section updated.

- `buildSettlementWebhook` no longer mints a second "different" payout when the same settlement is rebuilt (2026-11-27, backlog #1430): the default `eventId` was a fresh `crypto.randomUUID()` on every call, so two independent builds of the same settlement produced two legitimately signed webhooks with different `eventId`s and a receiver deduplicating on `eventId` (`SettlementEventDedupe`) saw both as first sightings and booked the settlement twice. `buildSettlementReport` now stamps the settlement-evidence anchor — the `terminalSeq` and hash-chain `terminalHash` of the last history entry (the terminal entry for terminal reports, the slice's PARTIAL_RELEASE entry for partially-released ones) — onto every report built from a hash-chained history (keyed HMAC or unkeyed plain-SHA-256; a legacy hashless history gets no anchor), and the default `eventId` is derived deterministically from it (`settlement-<escrowId>-<terminalSeq>-<first 12 hex of terminalHash>`), so rebuilding the same settlement re-issues the same `eventId` (and, at a fixed `now`, the same signature) while two different settlements still get different ids. A report without an anchor (hand-built, or built from a legacy hashless history) keeps the UUID fallback, an explicit `eventId` still overrides, and a half-anchor report fails closed before signing instead of silently falling back to a UUID. `diffSettlementReports` reports anchor moves (`terminalSeqChanged` / `terminalHashChanged`); the batch builder is unchanged — its factory still mints per-report ids, so a rebuilt batch re-issues fresh ids while a single rebuilt report re-issues its derived id. Twelve new tests in `test/settlementWebhookDeterministicEventId.test.ts` (same report twice shares id and signature, different `now` shares id only, different escrows differ, same escrowId with different terminal seq/hash differs, explicit override, dedupe drops the second build, batch still rejects a duplicate factory id, anchorless report keeps UUID fallback, half-anchor fails closed both ways, anchor stamped from the keyed chain tip and survives the JSON round-trip, unkeyed chain anchors the same way, diff reports anchor moves), mutation verification (hardcoding the seq segment to `0` turns the anchor-identity tests red — restored after); the pre-existing `eventId` and webhook tests that pinned the old fresh-UUID default were updated to the derived-id contract and the render-shape golden JSON now carries the anchor fields; test counts 2993 -> 3006; README `eventId` section updated.

- Overdue `VERIFIED` escrows can now expire instead of locking funds forever (2026-11-26, backlog #1422): `VERIFIED` had no `EXPIRE` edge, so `expireOverdueEscrows` reported `{ expired: false, error: "invalid transition: EXPIRE from VERIFIED" }` on every watchdog run and a verified-but-unreleased escrow never reached a terminal state — if nobody released it and no arbitrator was involved, the money stayed locked indefinitely. The transition table now carries `VERIFIED --EXPIRE--> EXPIRED`, and the existing EXPIRED settlement branch refunds only the still-locked balance, so an overdue verified escrow expires back to the sponsor (a partially released one refunds just the remainder). This is a product decision, recorded in the transition-table comment and the watchdog JSDoc: the milestone was verified but the campaign window closed, so expiry is a refund, not a release. `DISPUTED` deliberately keeps no edge — expiry must never let one party walk out of an open arbitration, so a disputed escrow still fails per-escrow and the batch continues past it. Eight new tests in `test/verifiedExpire.test.ts` (transition and `allowedEvents` shape, overdue expiry through the executor with a pinned audit entry, not-overdue untouched, disputed still fails with the batch continuing, EXPIRED report refunds the full locked balance, partial-release refunds only the remainder, transition-table/diagram edge count 16 -> 17, dry-run prediction changes nothing), mutation verification (removing the edge turns 6 of the 8 new tests red — the not-overdue and disputed controls still pass — restored after); eight pre-existing tests that pinned the old "VERIFIED cannot expire" contract were replaced: five rewritten to the DISPUTED counterpart, two rewritten as VERIFIED-now-expires tests, and one subscribe test removed outright (its DISPUTED twin already existed), so the failure-isolation coverage survives on DISPUTED; the demo's failure-isolated watchdog escrow is now DISPUTED instead of VERIFIED, and the README diagram, Deadlines section, and test counts are updated; test counts 2986 -> 2993.

- `retrySettlementWebhookOutbox` no longer dies on a non-boolean `deliverOne` return (2026-11-26, backlog #1420, mirroring dataquest #1407): the per-pair worker threw `deliverOne must resolve to a boolean, got …` out of the worker, which rejected the runner's `Promise.all` — the run died with no summary, the healthy pairs were never attempted, and the misshapen pair was never recorded, so it stayed pending forever and blew up the next run at the same spot. A non-boolean resolution is now recorded as one failed attempt for that pair only, with the named error as `lastError` (`attempted` still counts it, since the transport was called), and the run continues with the remaining pairs and returns a normal summary; the failure counts toward the dead letter like any other failure. Eight new tests in `test/settlementWebhookOutboxRetryNonBoolean.test.ts` (round continues and the other pair acknowledges, each of `undefined`/`null`/`0`/`{}` records its own `typeof`, dead-lettering after repeated failures, later-round success, concurrency pool not rejected, mixed non-boolean/throw/`false`/`true` round, boolean and throwing behaviour unchanged as controls), mutation verification (restoring the old throw turns 6 of 8 red — only the boolean-control and throw-control tests still pass — restored after, file byte-identical). The old throw-locking test in `test/settlementWebhookOutboxRetry.test.ts` was removed and its header rule rewritten; test counts 2967 -> 2974.

- `restoreQuorum` no longer trusts a hand-written `verified: true` in a snapshot (2026-11-26, backlog #1419): the snapshot stores no signature, yet `restoreQuorum` copied its `verified` flags verbatim into the log while its own JSDoc claimed the snapshot was "untrusted data, validated strictly" — a hand-written snapshot with `verified: true` and no signature at all restored to `hasQuorum: true` with a verified log entry, and `dispatchArbitration` accepted it. The unsigned restore now drops every `verified` flag: each restored approval enters as an unverified claim, exactly as if recorded by plain `approve()`; the count is unchanged (verified and unverified approvals count identically), only the flag is dropped, and a restored entry re-earns it through a fresh `approveSigned()`, which upgrades a still-counted entry in place at its original timestamp. The HMAC-signed envelope restore is the one exception — its MAC authenticates the snapshot, so the flags it carries survive (kept via an internal restore path; no public option to trust unverified snapshot data). `diffQuorumSnapshots` already reports a `verified` change as one modified entry, so a pre-restore snapshot diffed against a post-restore one now shows the downgrade visibly. Nine new tests in `test/restoreQuorumVerifiedTrust.test.ts` (hand-written `verified: true` restores as an unverified claim with the count unchanged, no-key restore, real snapshot round-trip drops the flag, `approveSigned` re-earns it in place, `verified: false` still rejected, unknown signer / threshold mismatch still rejected, mixed verified + plain entries, diff reports the downgrade as one modified entry, signed-envelope restore still preserves the flags), mutation verification (restoring the old trusting behavior turns the downgrade tests red, restored after). Three pre-existing tests pinned the old trusting behavior and were updated to the new contract (`quorumSignedApproval` round-trip now asserts the flag is dropped and re-earned, `quorumSignedSnapshot` unsigned-path test now asserts count/timestamps/evidence survive while the flag drops, `diffQuorumSnapshots` late-flag tail now asserts the restore downgrade is visible as one modified entry); test counts 2958 -> 2967; README quorum section and SECURITY.md updated.

- Quorum signed statements are bound to the escrow and arbitration outcome, and a revoked signature can no longer be replayed (2026-11-26, backlog #1418): `approvalStatement()` bound only the signer id (plus an optional free-text `statementContext`), and `dispatchArbitration()` never checked that the quorum belonged to the escrow it was asked to settle — one Ed25519 signature verified in two independent quorums (escrow A / release and escrow B / refund), and `revoke()` left nothing behind, so replaying the same signature after the revoke reached quorum again. `QuorumConfig.statementScope?: { escrowId, outcome?: "release" | "refund" | "arbitration" }` is now minted into every signed statement (`escrow-quorum:approve:<signerId>[:<context>]:scope:<escrowId>[:<outcome>]`); `approveSigned()` verifies against the configured scope only, and `dispatchArbitration()` refuses a quorum scoped to a different escrow or outcome (`arbitration quorum scope mismatch: …`) before the count gate, leaving the escrow untouched. Unscoped quorums keep the legacy signer-only bytes. `revoke()` tombstones the SHA-256 digest of every signature-verified entry it removes, and a later `approveSigned()` presenting that exact signature throws instead of recording — Ed25519 signatures are deterministic, so re-signing the same statement is byte-identical and is not a way back in; the documented way back is the new optional single-use `nonce` on `approveSigned()`, minted into the statement and consumed only when the signature verifies (a consumed nonce is refused even while the approval still counts). Tombstones and consumed nonces are instance state, never in the log or a snapshot. Seventeen new tests in `test/quorumStatementScope.test.ts` (scope bytes pinned, cross-escrow and cross-outcome rejection, unpinned-outcome and legacy compatibility, dispatch scope gates both directions, revoke replay rejected, fresh-nonce re-approval, nonce reuse rejected, invalid scope rejected at construction and at statement minting, restored quorum under the restoring config's scope), mutation verification (disabling the tombstone turns the two replay tests red; dropping the scope from the verified statement turns 8 of 17 red, both restored after), plus the pre-existing revoke/re-approve test updated to the fresh-nonce path; test counts 2941 -> 2958; README quorum section updated.

- `calculateDepositCents` is exact at the safe-integer ceiling instead of silently rounding (2026-11-26,
  backlog #1417): the product (`baseFeeCents × complexityMultiplier`)
  and the deposit sum ran in float with only a finiteness guard, so
  near `Number.MAX_SAFE_INTEGER` the results came back a cent short
  and non-safe with no complaint (probe: `MAX_SAFE_INTEGER × 1.5`
  returned 13,510,798,882,111,486 instead of the exact
  13,510,798,882,111,487; pool `MAX_SAFE_INTEGER` + oracle 2 returned
  9,007,199,254,740,992 instead of 9,007,199,254,740,993). The
  multiplier is now converted to the exact rational named by its
  shortest decimal string and the product and sum are computed in
  `BigInt` (mirroring `settlement.ts`'s `feeCents`), with a single
  half-up rounding — `100¢ × 1.005` is exactly 101¢, where the old
  float product rounded down to 100¢. Money inputs must now be safe
  integers at the input gate (same error message as before), and any
  exact result past the ceiling throws
  `deposit computation overflowed: inputs too large` instead of
  returning a rounded-off amount. The dollar `calculateDeposit` is
  unchanged (float is its existing contract); its JSDoc now points
  large-amount callers at the cents version. Ten new tests in
  `test/feeCalculatorCentsSafeInteger.test.ts` (ceiling product and sum
  overflow, ceiling itself passes, golden vector byte-identical, 1.005
  decimal boundary, scientific-notation multipliers, negative route,
  non-safe-integer input gate, Infinity multiplier guard), plus the
  three 1e308-scale overflow tests in
  `test/feeCalculatorCents.test.ts` rewritten at safe-integer scale
  (their inputs are now rejected at the gate); mutation verification
  (dropping the half-up term turns four rounding tests red; dropping
  the safe-integer gate turns the input-gate test red, both restored
  after); test counts 2931 -> 2941; README test counts and the money
  precision section updated.

- `partially-released` report counts prior tranches against the deposit (2026-11-26,
  backlog #1416): the FUNDED branch of `buildSettlementReport` used to
  settle the reported slice against the full deposit and ignore
  PARTIAL_RELEASE tranches already in the audit history, so a second
  slice could over-release the escrow and still be stamped
  `balanced: true` (probe: deposit 10630, prior tranche 6000, second
  slice 6000 → remaining 4630, balanced true, true balance −1370). The
  branch now reads the prior total via `releasedAmountFromHistory`
  first and fails closed with the terminal branches' wording
  (`partial releases total … but the deposit is …`) when prior tranches
  plus this slice exceed the deposit; `remaining` is the deposit minus
  every released tranche, carried identically on
  `partialSettlement.remaining`, the top-level `remaining`, and the
  sponsor's ledger inflow. With no prior tranche the figures are
  byte-identical to before. With a prior tranche the slice report's
  ledger covers only this slice plus the still-locked remainder, so
  `balanced` is honestly false — the prior tranches were already
  reported on their own reports. Nine new tests in
  `test/partialReleaseReportCumulative.test.ts` (byte-identical
  no-prior report, cumulative remaining, exact-balance slice, over by
  one cent, two prior tranches, research-round probe, per-slice
  referral credits, no report on over-release, amountless hand-built
  tranche), mutation verification (restoring the slice-only remainder
  turns the four cumulative tests red, restored after); test counts
  2922 -> 2931; README test counts updated.

- Fee and settlement inputs fail closed on unknown fields (2026-11-25,
  backlog #1403): `calculateDeposit` / `calculateDepositCents` and all
  eight settlement helpers (`settleRelease`, `settlePartialRelease`,
  `settlePartialReleases`, `settleRefund`, and the four `*Cents`
  variants) now throw `<fn>: unknown field "<name>"` before any value
  is consumed, so a typo'd key (`creatorPoll`, `proFeeBp`) can never be
  silently ignored — and `calculateDeposit` no longer leaks the typo'd
  key into its returned breakdown via the spread. `buildSettlementReport`
  rejects unknown keys at the top level, inside the `deposit` breakdown
  (carried verbatim onto the report, webhook payload, and CSV), and
  inside the nested `settlement` / `partialRelease` parameter objects,
  as `cannot build settlement report…: unknown field "<name>"`; the
  batch wrapper records a bad entry per escrow instead of aborting the
  batch. Legal inputs are byte-identical to before. Twenty new tests in
  `test/feeSettlementUnknownFields.test.ts` (typo and case-variant
  rejection, unknown-field-before-value-validation ordering, all eight
  settlement helpers plus both fee calculators, nested report fields,
  batch per-entry isolation), mutation verification (dropping the
  `settleRelease`, `calculateDeposit`, or nested-`settlement` gate turns
  the corresponding new tests red, restored after); test counts
  2902 -> 2922.

- Quorum signed statements bind `statementContext` (2026-11-25,
  backlog #1402): `QuorumConfig.statementContext` (optional,
  non-empty, at most 256 characters) is stamped into the canonical
  statement as `escrow-quorum:approve:<signerId>:<statementContext>`,
  and `approveSigned()` verifies against that context-bound
  statement only — a signature minted without a context, or under a
  different context, fails with `quorum signature verification
  failed for signer "<id>"` and records nothing, so a vote can no
  longer be replayed across arbitrations. The context comes from the
  quorum's configuration, never from a per-call argument, so no
  caller can talk a quorum into accepting another arbitration's vote;
  without a configured context the legacy signer-only statement is
  used unchanged. `approvalStatement(signerId, statementContext?)`
  mints both forms and rejects a bad context instead of minting it.
  Eleven new tests in `test/quorumStatementContext.test.ts`
  (byte pins, same-context acceptance, cross-arbitration replay
  blocked, missing-context fail-closed in both directions, config
  and helper validation, in-place verified upgrade, restore under
  the restoring config's context, no residue after rejection),
  mutation verification (verifying against the context-less
  statement turns 6 of 11 red, restored after); test counts
  2891 -> 2902; README quorum section updated.

- Terminal settlement reports account for recorded partial releases
  (2026-11-25, backlog #1400): a RELEASED report settles the whole
  escrow as one cumulative batch per `settlePartialReleases` — the
  recorded tranches plus the still-locked remainder as the final
  tranche — so the platform fee is never charged twice on a released
  slice (previously the terminal settlement charged the fee on the
  full deposit, including money already paid out); a REFUNDED /
  EXPIRED report refunds only the still-locked remainder, with the
  released total shown on the creator's row as money already paid out
  (previously it credited the sponsor with the full deposit, including
  money that had already left the escrow). The prior tranches' fee
  splits are re-derived at the terminal settlement's rate (the trail
  records only the released amounts, not the rate each slice was
  reported at); referral credits are counted exactly once, on the
  first tranche. An over-released trail fails closed in both branches.
  New `test/terminalSettlementWithPartialReleases.test.ts` (12 cases:
  two-tranche and golden-slice releases, credits-once, non-clean
  amounts pinning per-tranche cent rounding vs the single-shot fee,
  full-deposit tranches, arbitration release, both refund outcomes,
  no-tranche byte-identical regressions, over-release throws);
  test counts 2864 -> 2876; README settlement section updated.

- `exportSignedQuorumSnapshot` rejects a null/non-Quorum `quorum`
  with a named error (2026-11-25, backlog #1395): the signed-snapshot
  export called `quorum.snapshot()` with no check at all, so
  `exportSignedQuorumSnapshot(null, secret)` died as a bare
  `TypeError` (`Cannot read properties of null (reading 'snapshot')`)
  and `({})` as `quorum.snapshot is not a function`, carrying no
  function name — and the secret was checked first, so a null quorum
  with an empty secret was reported as a secret error, pointing the
  caller at the wrong argument. It now throws
  `Quorum: exportSignedQuorumSnapshot: quorum must be a Quorum, got
  <null|typeof>` before the secret is checked, while a duck-typed
  quorum that only supplies the `snapshot()` method this function
  actually calls still exports (the same duck-type trade-off as
  `dispatchArbitration`). Eight new tests in
  `test/exportSignedQuorumSnapshotShape.test.ts`, including the
  guard-before-secret ordering and a mutation check (disabling the
  guard turns five new tests red); test counts 2856 -> 2864.

- `SettlementWebhookOutbox.recordAttempt` rejects a null/non-object
  `attempt` with a named error (2026-11-25, backlog #1392): the method
  destructured its argument as its first statement, so
  `recordAttempt(null)` / `(undefined)` died as a bare `TypeError`
  (`Cannot destructure property 'endpoint' of 'attempt' as it is
  null`), carrying no class name — and a `null` slipping through the
  `retrySettlementWebhookOutbox` failure path would have crashed the
  runner instead of recording one more failed attempt. It now throws
  `SettlementWebhookOutbox: attempt must be an object, got
  <null|undefined|number|boolean|array>` before any field is read
  (arrays rejected outright, matching the `assertFeeInputs`
  "arrays are not objects" rule), while a string attempt keeps its
  pre-existing behaviour — it falls through to the field checks,
  which reject it as a non-empty `endpoint`. Ten new tests in
  `test/recordAttemptShape.test.ts`, including a mutation check
  (disabling the guard turns the new tests red); test counts
  2846 -> 2856.

- `approvalStatement` rejects a non-`signerId` input with a named error
  (2026-11-24, backlog #1389): the exported helper minted the canonical
  `escrow-quorum:approve:<signerId>` bytes with no check at all, so
  `approvalStatement(null)` silently produced
  `escrow-quorum:approve:null`, `("")` produced a statement for an
  empty signer, and `(123)` quietly stringified a number — a typo or
  a `null` slipping through at signing time only surfaced later as a
  vague `quorum signature verification failed`, and an `""`/`"null"`
  statement that got signed was indistinguishable from a real signer's
  in the audit trail. It now throws
  `invalid approval statement: signerId must be a non-empty string of
  at most 256 characters, got …` (the same 256 cap and `JSON.stringify`
  `got …` rendering `assertValidConfig` uses for signer ids), while
  legal statements — including ids with spaces or Unicode — are
  byte-identical and `approveSigned()` still verifies them end to end.
  Eight new tests in `test/approvalStatementShape.test.ts`, including
  the 256-character boundary and a mutation check (disabling the guard
  turns five new tests red); test counts 2838 -> 2846.

- `parseRetryAfter` rejects a non-string `value` with a named error
  (2026-11-24, backlog #1386): the function validated `nowMs` but called
  `value.trim()` with no type check, so `parseRetryAfter(120)` /
  `(true)` / `({})` died as a bare `TypeError`
  (`value.trim is not a function`), carrying no function name — and if a
  caller treated the throw as "no hint" it silently fell back to
  exponential backoff, masking a caller bug (a header value parsed into
  a number upstream) as a missing hint. It now throws
  `parseRetryAfter: value must be a string, got …` (the same `got …`
  rendering `truncateOutboxError` uses), checked after the
  `null`/`undefined` → `undefined` return, so the tolerated cases are
  unchanged: an absent value and a garbage *string* ("banana") still
  return `undefined`. Eight new tests in
  `test/parseRetryAfterShape.test.ts`, including the guard-order check
  (a bad clock still reports the clock first) and a mutation check
  (disabling the guard turns the new tests red); test counts
  2830 -> 2838; README webhook paragraph updated.

- `isOverdue` rejects a non-`Escrow` escrow and an invalid `now` with a
  named error (2026-11-24, backlog #1383): the single-escrow watchdog
  entry read `escrow.getDeadline()` and `now.getTime()` with no guard,
  so `isOverdue(null)` died as a bare `TypeError`
  (`Cannot read properties of null (reading 'getDeadline')`), a plain
  object with `getDeadline()` was silently treated as an escrow, and an
  invalid `now` silently returned false (`NaN >= deadline` is always
  false) — telling a watchdog an overdue escrow was not overdue. It now
  throws `invalid isOverdue: escrow must be an Escrow, got …` (an
  `instanceof Escrow` check, the same rule the batch selectors use,
  #1340, checked before the clock so a malformed escrow is never
  masked by a bad `now`) or `invalid now: expected a valid Date` (the
  same wording the other watchdog helpers use). Fifteen new tests in
  `test/isOverdueShape.test.ts`, including guard ordering, the plain
  stand-in rejection, the boundary (`now == deadline` counts as
  overdue), and a `fromJSON`-restored escrow still working; test
  counts 2815 -> 2830; README Deadlines paragraph updated.

- `dispatchArbitration` rejects null/foreign escrow and quorum with a named
  error (2026-11-24, backlog #1370): the arbitration entry read
  `quorum.hasQuorum()` and `escrow.dispatch(...)` with no shape check, so
  `dispatchArbitration(null, quorum, "release")` died as a bare `TypeError`
  (`Cannot read properties of null (reading 'dispatch')`) and a null quorum
  as (`reading 'hasQuorum'`). It now throws
  `invalid dispatchArbitration: escrow must be an Escrow, got …` (an
  `instanceof Escrow` check, the same rule the batch selectors use, #1340)
  or `invalid dispatchArbitration: quorum must be a Quorum, got …` (an
  object carrying the three `Quorum` methods this function itself calls —
  `hasQuorum()` / `approvalCount()` / `approvals()` — so a half-shaped
  quorum fails here instead of crashing inside the below-threshold error
  branch), after the outcome/note validation and before the quorum gate,
  leaving the escrow untouched. Twelve new tests in
  `test/dispatchArbitrationShape.test.ts`, including guard ordering (an
  invalid outcome still reports itself first; a null escrow beats a
  below-threshold quorum) and the legal release/refund path unchanged;
  test counts 2803 -> 2815; README arbitration paragraph updated.

- `summarizeSettlementReports` rejects null/non-object batch entries with a named error
  (2026-11-24, backlog #1369): the day-end summary read `result.report`
  with no entry check, so `[null]` died as a bare `TypeError`
  (`Cannot read properties of null (reading 'report')`) — and worse, a
  string/number/array entry (`"x"`, `42`, `[]`) was silently counted as
  a failed escrow, corrupting the summary's error count. It now throws
  `invalid summarizeSettlementReports: results[N] must be an object, got …`
  naming the first offending index (null / string / number / array /
  undefined spelled out), the same `isRecord` rule `verifyHistoryChain`
  uses for history entries (#1368), in the pre-pass so a malformed
  batch fails whole before any figure is summed. A plain-object entry
  without a `report` keeps the previous behavior (counted as an error,
  never summed). Ten new tests in
  `test/summarizeSettlementReportsShape.test.ts`; test counts 2793 ->
  2803.

- `verifyHistoryChain` rejects non-array histories and non-object entries with a named error
  (2026-11-24, backlog #1368): the audit-chain verifier read
  `history.length` / `history.map(...)` with no shape check, so `null`
  died as a bare `TypeError` (`Cannot read properties of null (reading
  'length')`) — and worse, a hashless non-object entry (`"x"`, `42`,
  `{}`) silently returned `true`, treated as a legacy hashless history.
  It now throws `invalid history: history must be an array` for a
  non-array history and `invalid history: entry[N]: entry must be an
  object` for a non-object entry (an array entry included), naming the
  first offending index — the same words `parseEscrowHistory` uses,
  mirroring the dataquest fix (#1339). A well-shaped history keeps its
  previous verdict: intact -> `true`, tampered/mixed -> `false`, fully
  hashless legacy and empty -> `true`; the keyed path is untouched.
  Eleven new tests in `test/verifyHistoryChainShape.test.ts`; test
  counts 2782 -> 2793.

- `allowedEvents` rejects null/unknown states with a named error
  (2026-11-24, backlog #1366): the UI-gating helper read
  `Object.keys(TRANSITIONS[state])` with no state guard, so `null`
  died as a bare `TypeError` (`Cannot convert undefined or null to
  object`) and a mistyped state (`"x"`, `42`, `"funded"`) the same.
  It now throws `invalid allowedEvents: unknown state …` before the
  lookup, with the offending value spelled out (strings quoted);
  the guard uses `Object.hasOwn`, so prototype-chain names
  (`"toString"`, `"constructor"`) are rejected as unknown states
  instead of being read off `Object.prototype`. All eight states
  keep their previous event lists (terminal states return `[]`).
  Nine new tests in `test/allowedEventsShape.test.ts`; the
  dataquest mirror is backlog #1367.

- `transition` rejects null/unknown states with a named error
  (2026-11-24, backlog #1365): the pure transition function read
  `TRANSITIONS[state][event]` with no state guard, so `null` died as
  a bare `TypeError` (`Cannot read properties of undefined (reading
  'FUND')`) and a mistyped state (`"x"`, `42`, `"funded"`) the same.
  It now throws `invalid transition: unknown state …` before the
  lookup, with the offending value spelled out (strings quoted);
  a valid state with an illegal event keeps the existing
  `invalid transition: <event> from <state>` error, including
  terminal states, which have no outgoing edges. The guard uses
  `Object.hasOwn`, so prototype-chain names (`"toString"`,
  `"constructor"`) are rejected as unknown states instead of being
  read off `Object.prototype`. Nine new tests in
  `test/transitionShape.test.ts`; the dataquest mirror lands in the
  same commit series (backlog #1365).

- `truncateOutboxError` rejects non-string input with a named error
  (2026-11-24, backlog #1364): the helper read `.length`/`.slice`
  with no type guard, so `null` died as a bare `TypeError`
  (`Cannot read properties of null (reading 'length')`) and a number
  or object as `error.slice is not a function`. It now throws
  `truncateOutboxError: error must be a string, got …` (null reported
  as `null`, other values by `typeof`) before any length check;
  truncation semantics (cap, marker, identity at or under the cap)
  are unchanged. Eight new tests in
  `test/truncateOutboxErrorShape.test.ts`; `recordAttempt()` already
  guarded `attempt.error` itself
  (`SettlementWebhookOutbox: error must be a string`), now pinned by
  a test that also asserts nothing is recorded.

- `SettlementEventDedupe` / `SettlementWebhookOutbox` constructors
  reject null/non-object opts (2026-11-23, backlog #1361): both
  constructors started with the unknown-option scan's
  `Object.keys(opts)` and no shape check, so a null options value
  surfaced a bare `TypeError` (`Cannot convert undefined or null to
  object`); the gap was wider than null — a string surfaced the
  misleading `unknown option "0"`, while a number or an array carried
  no option keys and silently constructed with every default in
  place. Both now share the `assertWebhookOptionsObject` guard at the
  top of each constructor (`<Class>: opts must be an object`, verbatim
  the dataquest `PayoutEventDedupe` / `PayoutWebhookOutbox` wording,
  #1330), running before the unknown-option scan and any field read;
  `restore()` / `restoreSignedSnapshot()` inherit it through the
  constructor. New `test/webhookInfraOptsShape.test.ts` (14 tests:
  null/string/number/array per constructor, guard-before-scan
  ordering, unknown keys still fail closed, legal default/custom/
  explicit-undefined construction unchanged, restore inherits the
  guard; mutation check with both guard calls removed fails 10 of
  14), test counts 2742 -> 2756.

- `nextEscrowDeadline` / `settlementAging` / `unreconciledSettlements`
  reject non-array batches (2026-11-23, backlog #1360): the three
  remaining batch entry points on the settlement/patrol read path
  iterated their batch with no array check, so a null batch surfaced
  a bare `TypeError` (`escrows is not iterable` / `reading
  'filter'`), a string batch surfaced `escrow.getDeadline is not a
  function` / `escrow.history is not iterable`, and `[null]`
  surfaced `reading 'isTerminal'` / `reading 'state'`. All three
  now share the #1340 `assertEscrowBatch` guard at the top of each
  function (`invalid <fn>: escrows must be an array, got ...` /
  `invalid <fn>: escrows[N] must be an Escrow, got ...`), running
  before the `now` check and any scan. Premise correction: the item
  described `unreconciledSettlements` as reading reports/ledger, but
  it reads escrow state and audit history — the reports/ledger guard
  belongs to `reconcileSettlements` (#1343) — so all three take the
  `instanceof Escrow` guard, and a plain-object stand-in is rejected
  on purpose. New `test/settlementBatchReadShape.test.ts` (20 tests:
  null/string/number/undefined batches per function, `[null]` and
  mixed-batch index naming, stand-in rejection, guard-before-`now`
  ordering, legal batches unchanged, mutation check with all three
  guards removed fails 14 of 20), test counts 2722 -> 2742.

- `depositAmountFromHistory` / `releasedAmountFromHistory` reject
  non-array histories (2026-11-23, backlog #1359): both settlement
  amount readers started by reading their `history` argument with no
  array check, so a null history surfaced a bare `TypeError`
  (`Cannot read properties of null (reading 'filter')` /
  `history is not iterable`), and a string history was worse for the
  release reader — iterating a string yields its characters, none of
  them a PARTIAL_RELEASE entry, so it silently returned 0 for a
  caller bug. Both now share the `assertBatchArray` guard at the top
  of each function (`invalid <fn>: history must be an array, got ...`,
  the same wording the batch entry points use, #1343/#1358),
  running before any label validation or scan. New
  `test/settlementAmountFromHistoryShape.test.ts` (13 tests:
  null/string/number/object histories per function, the string-history
  silent-zero trap, legal FUND/top-up/tranche reads unchanged, the
  no-FUND / no-amount named errors unchanged, guard-before-label
  ordering, mutation check with both guards removed fails 4 of 13),
  test counts 2709 -> 2722.

- `summarizeSettlementReports` / `buildSettlementReports` reject
  non-array batches (2026-11-23, backlog #1358): both batch entry
  points started by iterating their batch argument with no array
  check, so a null batch surfaced a bare `TypeError` (`results is
  not iterable` / `inputsList is not iterable`), and a string batch
  was worse — the summarizer silently returned an all-zero summary
  for it. Both now share a `assertBatchArray` guard at the top of
  each function (`invalid <fn>: <param> must be an array, got ...`,
  the same wording `reconcileSettlements` uses, #1343), running
  before any iteration, duplicate check, or per-entry validation;
  the guard lives in a helper rather than inline because an inline
  `Array.isArray` check narrows the caller's parameter to `any[]`,
  which breaks the typed `outcomes[report.outcome]` indexing below.
  New `test/settlementReportsBatchShape.test.ts` (12 tests:
  null/string/number/object batches per function, a legal
  three-report build + summarize unchanged, empty-batch behavior
  unchanged, duplicate-escrowId fail-closed and per-entry-error
  behavior unchanged, mutation check with both guards removed fails
  8 of 12), test counts 2697 -> 2709.

- `createQuorum` / `restoreQuorum` reject non-object configs
  (2026-11-23, backlog #1357): both entry points read `config` fields
  with no body guard, so a null config surfaced a bare `TypeError`
  from `Object.keys` inside `assertValidConfig`, and an array config
  died as the misleading field error `quorum signers must be a
  non-empty array` (an array has no `signers` field). Both now share
  a body guard at the top of `assertValidConfig` (`quorum: config
  must be an object, got ...`, `got` rendered via `JSON.stringify`
  like the fee calculators), running before the unknown-field scan,
  the #1336 clock check and every field validation; the
  signed-restore path inherits it via `restoreQuorum`. New
  `test/quorumConfigShape.test.ts` (13 tests: null/string/number/
  array configs per function, guard-before-snapshot ordering, legal
  create/restore round-trips unchanged, #1336 bad-clock error
  unchanged, mutation check with the guard removed fails 10 of 13),
  test counts 2684 -> 2697.

- `calculateDeposit` / `calculateDepositCents` reject non-object inputs
  (2026-11-23, backlog #1356): both fee calculators started with
  `Object.entries(inputs)` and no shape guard, so a null input surfaced
  a bare `TypeError` from the entries call, and a string input died as
  the misleading field error `0 must be a finite non-negative number`
  (`Object.entries("x")` yields `[["0", "x"]]`). Each function now
  applies a shared `assertFeeInputs` guard first (`<fn>: inputs must
  be an object, got ...`, `got` rendered via `JSON.stringify` like
  `buildSettlementReport`); field validation and fee math are
  unchanged. New `test/feeCalculatorShape.test.ts` (14 tests:
  null/string/number/array/undefined inputs per function with verbatim
  messages and plain-`Error`-not-`TypeError` checks, empty-object
  pre-existing errors unchanged, both golden vectors unchanged),
  test counts 2670 -> 2684.

- `settle*` settlement helpers reject non-object inputs (2026-11-23,
  backlog #1348): `settleRelease`, `settleRefund`, `settlePartialRelease`,
  and `settlePartialReleases` destructured `inputs` on their first line,
  so a null/non-object input surfaced a bare `TypeError` from the
  destructure while the field checks in the same file are all named
  errors. Each function now applies a shared `assertSettlementInputs`
  guard first (`<fn>: invalid settlement inputs: inputs must be an
  object`); field validation and settlement math are unchanged. New
  `test/settleInputsShape.test.ts` (26 tests: null/string/number/array/
  undefined inputs per function, golden vectors and multi-tranche
  totals unchanged, empty-object field errors still named), test counts
  2644 -> 2670.

- `buildSettlementReport` rejects non-object inputs and deposit (2026-11-23,
  backlog #1347): the builder destructured `inputs` with no shape guard,
  so `buildSettlementReport(null)` surfaced a bare `TypeError` from the
  destructure and a missing/non-object `deposit` surfaced `reading
  'deposit'` before any named check could run. It now rejects a
  non-object `inputs` (and a missing/non-object `deposit`) first with
  `cannot build settlement report: …`, reusing the file's `isRecord`
  guard; escrowId/currency/chain checks and money math are unchanged.
  New `test/buildSettlementReportShape.test.ts` (9 tests:
  null/string/number/array inputs and missing/null/string deposit named
  errors, released/refunded/expired reports byte-identical in figures),
  test counts 2635 -> 2644.

- `renderReport` rejects a non-object report (2026-11-23,
  backlog #1346): the text renderer read `report.deposit` with no
  shape guard, so `renderReport(null)` surfaced a bare `TypeError`
  while its CSV and JSON siblings already throw named errors. It now
  applies the same `assertReportShape` first, with prefix `cannot
  render settlement report: …`, so all three renderers reject a
  malformed report the same way; rendering logic and output bytes
  are unchanged. New `test/renderReportShape.test.ts` (9 tests:
  null/string/number/empty-object/non-finite-deposit named errors,
  byte-identical released/refunded/expired text, unchanged CSV/JSON
  outputs), test counts 2626 -> 2635.

- `reconcileSettlements` rejects a non-array batch (2026-11-23,
  backlog #1343): the function iterated `reports` and `ledger` with
  no array guard, so `reconcileSettlements(null, [])` and
  `reconcileSettlements([], null)` surfaced a bare `TypeError`
  (`reports/ledger is not iterable`) while every other shape failure
  at this entry throws a named error. Both arguments are now checked
  first, before any pairing: a non-array `reports`/`ledger` throws
  `invalid reconcileSettlements: reports/ledger must be an array,
  got …`; the per-row object checks, duplicate-id checks, and
  pairing/grouping logic are unchanged. New
  `test/reconcileSettlementsShape.test.ts` (7 tests), test counts
  2619 -> 2626.

- Batch selectors reject a malformed batch (2026-11-23,
  backlog #1340): the eight batch selectors (`expiredEscrows`,
  `escrowsByState`, `escrowsByActor`, `escrowsByEvent`,
  `escrowsBySettlementRef`, `escrowsByFilters`,
  `escrowsApproachingDeadline`, `staleEscrows`) only validated
  their filter parameters, never the batch itself, so a `null`
  batch surfaced as a bare `TypeError` (`reading 'filter'`) and
  `escrowsByFilters([null], {})` silently returned `[null]` when
  no filter axis was set. A shared `assertEscrowBatch` guard now
  runs first in every selector, before any filter-parameter
  validation: a non-array batch throws
  `invalid <fn>: escrows must be an array`, a non-`Escrow` entry
  throws `invalid <fn>: escrows[N] must be an Escrow` naming its
  index. Entries are checked with `instanceof Escrow`, not a
  shape scan: the selectors read `state`, `history`,
  `isTerminal`, and `getDeadline()`, which only a real `Escrow`
  guarantees, and no caller in this repo passes a plain-object
  stand-in to a selector, so a hand-built object with the right
  fields is rejected on purpose. The guard also covers the
  executors that screen through these selectors
  (`expireOverdueEscrows` via `expiredEscrows`,
  `actOnStaleEscrows` via `staleEscrows`). New
  `test/batchSelectorShape.test.ts` (45 tests, incl. a mutation
  check: with the guard removed, 36 of the 45 go red), test
  counts 2574 -> 2619.

- Quorum validates the injected clock's readings (2026-11-23,
  backlog #1336): `assertValidConfig` only checked `config.now`
  is a function and never inspected what it returned, so a `NaN`
  clock recorded approvals that could never count inside a
  `maxApprovalAgeMs` window (`now() - e.atMs <= maxAge` is false
  for every entry) — the quorum silently locked at zero votes
  forever — while `approvalLog()` / `snapshot()` threw a bare
  `RangeError: Invalid time value` on the poisoned timestamps.
  Every clock read inside `buildQuorum` now goes through a
  `resolveNow()` with the same contract as
  `SettlementEventDedupe.resolveNow` (#1289): a non-finite or
  non-number reading throws `quorum: now must return a finite
  number of milliseconds since the epoch, got …` as a
  configuration error — at `approve()` / `approveSigned()` before
  anything is recorded, and at the counting reads (`hasQuorum()` /
  `approvalCount()` / `approvals()` / `remainingApprovals()`)
  instead of silently reporting recorded approvals as expired.
  A clock that goes bad after valid approvals were recorded fails
  the reads while the audit trail stays readable. New
  `test/quorumClock.test.ts` (12 cases), test counts 2562 -> 2574;
  bypassing `resolveNow` in the counting path turns 2 of the new
  tests red (mutation-checked).

- `retrySettlementWebhookOutbox` fails closed on a non-finite
  runner clock (2026-11-22, backlog #1332): the runner used to
  check `opts.now` only as "is a function" and never inspect what
  it returned, so both failure paths called `clock()` inside
  `recordAttempt({ …, at: clock() })` and a `NaN`/`Infinity`
  clock threw "at must be a finite number" out of the per-pair
  worker, rejecting the runner's `Promise.all` and killing the
  whole multi-pair run with no summary while the pair stayed
  pending and unrecorded — exactly the deliveries that most need
  the ledger. The clock is now resolved once per round, before
  any pair in that round is delivered, mirroring
  `SettlementEventDedupe.resolveNow` (#1289): a non-finite
  reading throws `retrySettlementWebhookOutbox: now must return a
  finite number …` as a configuration error, and the resolved
  value stamps every attempt the round records. A clock that goes
  bad mid-run fails at the next round's boundary with earlier
  rounds' attempts kept; a dry run never reads the clock, and an
  empty pending list returns an empty summary without reading it.
  New `test/settlementWebhookOutboxRetryClock.test.ts` (10 cases),
  test counts 2552 -> 2562; removing the guard turns 6 of the new
  tests red (mutation-checked).

- `buildSettlementWebhook` validates the report shape before signing
  (2026-11-22, backlog #1329): a hand-built report used to crash the
  signer with a bare `TypeError` (`null`, `{}`, a non-array `parties`)
  or — worse — be signed anyway with a missing deposit, a `null`
  deposit, or a meaningless outcome, producing a webhook whose
  signature verifies but whose figures are nonsense. The shared payload
  builder now checks, before anything is signed, that the report is an
  object with a non-empty-string `escrowId`, an `outcome` in the
  `SettlementOutcome` union, an object `deposit` with a finite
  non-negative `deposit`, and a `parties` array of objects with finite
  `inflow`/`outflow`/`net`; every failure is a
  `cannot build settlement webhook: …` configuration error, and the
  batch path records it per entry without blocking later reports. The
  outcome set is the full union — a `partially-released` report is a
  real report the library can mint, so it is accepted (the item's
  three-value list omits it). New
  `test/buildWebhookReportShape.test.ts` (21 cases), test counts
  2531 -> 2552; weakening the deposit guard turns 3 of the new tests
  red (mutation-checked).

- Delivery timers obey the Node `setTimeout` ceiling (2026-11-22,
  backlog #1326): Node stores timer delays in a 32-bit signed
  integer, so a wait above 2^31 - 1 ms (~24.8 days) warns
  (`TimeoutOverflowWarning`) and fires after 1ms — an exponential
  backoff grown from ordinary options (`backoffMs: 60_000` with
  `retries: 17` reaches 3,932,160,000ms) would have become an
  immediate-retry storm, and an above-ceiling `timeoutMs` would have
  misreported a healthy request as timed out after 1ms. Every timer
  this module arms — backoff sleeps (via `sleepAbortable`, which the
  outbox runner's default sleep shares), the per-attempt timeout, and
  the fan-out overall deadline — is now clamped to 2^31 - 1 ms at the
  `setTimeout` call site; small waits keep their exact schedule and
  error messages keep reporting the configured value. New
  `test/webhookDeliveryTimerCeiling.test.ts` (9 cases), test counts
  2522 -> 2531; removing the clamp turns 7 of the 9 new tests red
  (mutation-checked).

- `parseRetryAfter` fails closed on a non-finite `nowMs` (2026-11-22,
  backlog #1319): an explicitly passed NaN/Infinity clock used to make
  the HTTP-date branch return NaN, which `retryDelayMs` passed through
  to `setTimeout(NaN)` — silently collapsing a server-prescribed 429
  backoff into an immediate retry. The function now throws a
  configuration `Error` naming `parseRetryAfter` and `nowMs` before any
  parsing, so the delay-seconds path and an absent value fail closed
  too; the default `Date.now()` clock and all finite clocks behave
  exactly as before. New `test/parseRetryAfterClock.test.ts`
  (8 cases), test counts 2502 -> 2510; removing the guard turns 6 of
  the 8 new tests red (mutation-checked).

- `verifySettlementWebhook` no longer throws on a non-serializable
  object body (2026-11-22, backlog #1317): an object body holding a
  `BigInt` value, a circular reference, or a throwing `toJSON` used to
  escape `canonicalJson` (bare `JSON.stringify`) as an unhandled
  `TypeError`, breaking the JSDoc promise that a hostile input can
  never turn verification into an unhandled exception. Serialization
  failure now fails closed as `false` — such a body could never have
  produced a matching signature — while string bodies, valid object
  bodies, and configuration errors (empty secrets) behave exactly as
  before. New `test/verifyWebhookNonSerializableBody.test.ts`
  (10 cases), test counts 2492 -> 2502; removing the guard turns 6 of
  the 10 new tests red (mutation-checked).

- `settlementReportDiffShape` wall-clock flake removed (2026-11-22,
  backlog #1316): the `releasedReport()` fixture dispatched on the live
  wall clock, so two calls straddling a millisecond boundary produced
  reports whose audit windows differed by 1ms and the
  self-inconsistent-reports diff test intermittently saw
  `firstEventAtChanged`/`lastEventAtChanged` (full suite 2487/2488
  once). The fixture now dispatches on pinned `DispatchOptions.at`
  timestamps (2026-03-01T09:00:00–03Z), so every call is byte-identical;
  a new determinism test pins that and proves a 1ms window shift is
  still reported. No `src/` change; test counts 2491 -> 2492.

- `parseEscrowHistory()` / `Escrow.fromJSON()` name the first entry
  where the hash chain breaks (2026-11-21, backlog #1296, the escrow
  mirror of dataquest #1285): a broken chain previously failed with
  one generic sentence that named no entry, so a 200-entry audit log
  gave the caller nowhere to look — and NDJSON import could not retag
  it with a line number. The parser now walks the chain once through
  the shared internal `findFirstChainBreak` (the same walk
  `verifyHistoryChain()` delegates to, so the boolean verdict and the
  located break can never disagree) and throws
  `invalid snapshot: history[N]: history hash chain is broken (…) at
  entry seq <n>`; a mixed chained/hashless log names its first
  off-pattern entry the same way. NDJSON import retags the located
  form to its physical line number with no NDJSON-side change, and
  the demo's pinned tamper error is now the located form. New
  `test/historyChainBrokenLocation.test.ts` (17 cases), test counts
  2470 -> 2487; reporting seq + 1 turns the new tests red
  (mutation-checked).

- `diffEscrowSnapshots()` shape-checks both inputs first
  (2026-11-21, backlog #1295, the escrow mirror of dataquest
  #1294): the diff previously only checked that each input was an
  object plus matching `id` and an array `history` and then read the
  fields straight off it, so `state: "BOGUS"` diffed as a phantom
  state move, a string `rolePolicy` was silently expanded into a
  character set by `rolePolicyKey` (`Object.keys("x")` is `["0"]`),
  a numeric `rolePolicy` slipped through the same key function, and
  a `null` policy threw a bare `TypeError` from `Object.keys(null)`.
  Both inputs now go through the shared
  `assertEscrowSnapshotShape` (the shape-only half of
  `parseEscrowSnapshot`: version gate, field whitelists, known
  state/event, canonical timestamps, per-entry field placement, and
  the config fields at the parser's bar), throwing
  `invalid snapshot diff: …` before any field compare. The
  comparison-not-validation contract is untouched: transition
  legality, seq continuity, and the hash chain are still not
  re-checked — a shape-valid but hash-broken pair still diffs. The
  README snapshot-diff paragraph now states the shape gate. New
  `test/escrowSnapshotDiffShape.test.ts` (13 cases), test counts
  2457 -> 2470; stripping the gate turns 10 of the 13 new tests red
  (mutation-checked).

- `diffSettlementReports()` shape-checks both inputs first
  (2026-11-20, backlog #1293, the single-report mirror of #1292):
  the diff previously only checked that each input was an object
  plus matching `escrowId` and then read the fields straight off
  it, so a report missing `deposit` threw a bare `TypeError` from
  `sameFeeBreakdown` (reading `undefined.creatorPool`), a report
  missing `parties` threw a bare `TypeError` from `indexParties`
  (`for...of` over `undefined`), a missing field diffed as no move
  (`undefined === undefined`), a wrong-type money figure silently
  produced a misleading difference, and an unknown `outcome` value
  silently diffed as a phantom move. Both inputs now go through the
  shared `assertReportShape` (all report fields present, money
  finite, outcome one of the four tiers, party ledgers well-formed),
  throwing `invalid settlement report diff: …` before any field
  compare. The comparison-not-validation contract is untouched:
  the totals and the `balanced` self-consistency are still not
  re-checked — a shape-valid but self-inconsistent report still
  diffs. The README single-report diff paragraph now states the
  shape gate. New `test/settlementReportDiffShape.test.ts`
  (10 cases), test counts 2447 -> 2457; stripping the gate turns
  7 of the 10 new tests red (mutation-checked).

- `diffSettlementReportsSummaries()` shape-checks both inputs first
  (2026-11-20, backlog #1292, the escrow-side mirror of dataquest
  #1276): the diff previously only checked that each input was an
  object and then read eleven fields straight off it, so a
  record-shaped but field-missing input (e.g. `{total: 1}`) threw a
  bare `TypeError` from `sameOutcomes` / `indexParties` /
  `Object.keys(b.byCurrency)`, a missing field diffed as no move
  (`undefined === undefined`), a wrong-type field silently produced
  a misleading difference, and an unknown outcome tier or party role
  silently diffed as a phantom move. Both inputs now go through the
  shared `assertSettlementReportsSummaryShape` (all eleven fields
  present, no unknown fields, counts non-negative safe integers,
  money finite and cent-exact, exactly the four party roles,
  currency buckets well-formed), throwing
  `invalid settlement reports summary diff: …` before any field
  compare. The comparison-not-validation contract is untouched:
  the total/outcomes sums and the `balanced` self-consistency are
  still not re-checked — a shape-valid but self-inconsistent summary
  still diffs. Two pre-existing diff tests fed inputs the gate now
  rejects (a sub-cent money figure, a three-party summary) and were
  rewritten to pin the shape error instead; the README batch-summary
  paragraph now says a missing party role throws rather than diffing
  as removed. New `test/settlementReportsSummaryDiffShape.test.ts`
  (15 cases), test counts 2432 -> 2447; stripping the gate turns
  all 15 new tests red (mutation-checked).

- `SettlementEventDedupe` clock readings are now fail-closed on
  non-finite values (2026-11-20, backlog #1289, same contract as
  the sibling rfc9421 `ReplayCache` #1288): a new private
  `resolveNow(now?)` resolves an explicit `now` (for `has`) or the
  injected clock and throws a configuration `Error` when either is
  not a finite number of milliseconds since the epoch — `NaN` used
  to make every `t - prev < ttlMs` comparison false, so a recorded
  `eventId` looked expired and a retried settlement webhook was
  re-admitted as a first sighting, silently switching replay
  protection off. `checkAndRecord`, `has`, `size`,
  `exportSnapshot`, and the `restore()` clock read all go through
  it (`prune` only ever receives an already-validated value, and
  the signed-snapshot restore's expiry check already validated its
  clock via `signedSnapshotRestoreNow`); a failed call leaves the
  store and the observability counters untouched. New
  `test/settlementEventDedupeClock.test.ts` (10 cases), test counts
  2422 -> 2432; stripping the guard turns 8 of the new tests red
  (mutation-checked).

- Signed snapshot export options now fail closed on unknown keys
  (2026-11-20, backlog #1284): the three expiry resolvers
  (`Escrow` / `SettlementEventDedupe` /
  `SettlementWebhookOutbox` in `resolveSignedSnapshotExpiresAt`,
  plus `resolveQuorumSignedSnapshotExpiresAt`) destructured only
  the keys they knew, so a typo'd `expiry: '2099-01-01T00:00:00.000Z'`
  was silently dropped and the caller believed the envelope expired
  in 2099 while it actually never expired — the expiry is the
  #1103 anti-resurrection time window, so a dropped key removed the
  protection entirely. Each resolver now scans its options against
  an allowlist (`expiresAt` / `maxAgeMs` / `now`) before any field
  is read, throwing `<Label>: exportSignedSnapshot: unknown option
  "<key>"` (quorum: `Quorum: exportSignedQuorumSnapshot: unknown
  option "<key>"`). Restore side, checked in the same round: the
  quorum restore was already fail-closed (#1281), and the dedupe
  and escrow restores already reject a typo'd clock through their
  constructors' unknown-option scans — but the outbox restore
  silently ignored one, because `SettlementWebhookOutbox`'s
  constructor never scanned its options; it now does
  (`maxAttempts` / `maxEntries` / `now`), closing the restore path
  and direct construction alike. README envelope sections and
  `SignedSnapshotExportOptions` /
  `EscrowExportSignedSnapshotOptions` /
  `QuorumExportSignedSnapshotOptions` docs record the rule. New
  `test/signedSnapshotExportUnknownOptions.test.ts` (42 cases),
  test counts 2380 -> 2422; reverting the scans turns the new tests
  red (mutation-checked).

- `QuorumConfig` unknown option keys now fail closed (2026-11-20,
  backlog #1281): `createQuorum` / `restoreQuorum` destructured only
  the keys they knew, so a typo'd `threshhold: 99` was silently
  dropped while the caller believed the threshold was 99 (a single
  vote reached quorum at the real threshold of 1), and a typo'd
  `maxApprovalAge: 1000` silently dropped the approval-expiry window
  so approvals never expired. Both entry points now scan the config
  against a `QUORUM_CONFIG_FIELDS` allowlist
  (`threshold` / `signers` / `now` / `maxApprovalAgeMs` /
  `signerPublicKeys`) before any field is consumed, throwing
  `quorum: unknown option "<key>"` — the scan runs before the other
  config checks, so a typo is reported as itself. `restoreQuorum`
  shares the check through `assertValidConfig`, closing the config
  side to match the snapshot side (`validateQuorumSnapshotShape`
  already rejected unknown fields). `restoreSignedQuorumSnapshot`'s
  own `opts` is tightened in the same round: only `now` is legal, and
  a typo'd clock used to fall back to `Date.now()` silently, so the
  envelope expiry check ran on wall-clock instead of the injected
  clock; unknown restore options now throw
  `Quorum: invalid signed snapshot envelope: unknown option "<key>"`
  and a non-object `opts` is rejected outright. README quorum FAQ and
  SECURITY.md record the fail-closed rule. New
  `test/quorumConfigUnknownFields.test.ts` (12 cases), test counts
  2368 -> 2380; bypassing either scan turns its tests red
  (mutation-checked).

- `summarizeSettlementReports` now shape-checks every report before
  summing (2026-11-20, backlog #1278): the summary was the only public
  consumer of reports that never validated their shape — it read
  `report.deposit.deposit` / `totalInflow` / `parties` directly, so a
  hand-built report with `outcome: "bogus-outcome"` and an
  `escrow-agent` party row produced an outcome count of `NaN`
  (serialized as `null`) while its `totalInflow` was still added and
  the party nets no longer summed to zero, and a string `parties`
  value was silently iterated character by character with zero
  errors. Each successful report is now checked with the same
  `assertReportShape` the JSON/CSV renderers apply (unknown outcome
  or party role, non-array `parties`, missing/non-finite `deposit` /
  totals / `remaining`, missing `balanced` / `eventCount`), throwing
  `invalid settlement reports summary: …` before any figure is summed
  — a malformed batch fails whole, never partially, mirroring the
  #1268 duplicate guard. Error entries carry no report and are never
  checked. The two #1098 overflow tests that fed `Infinity`/`NaN`
  single-report figures now expect the shape error instead of the
  overflow error — the call still fails closed, with the more precise
  message — and their header comment now describes the layered
  contract. New `test/settlementReportsSummaryShape.test.ts` (15
  cases), test counts 2353 -> 2368.

- `deliverSettlementWebhook` / `deliverSettlementWebhookToMany`
  unknown option keys now fail closed (2026-11-20, backlog #1275):
  the delivery side was the second gap in the fail-closed family —
  the build side scans its options (#1272) and the verify side scans
  `VerifyWebhookOptions` (#1262) — but the two delivery entry points
  only read the keys they knew. A typo'd `timeouMs` silently ran with
  the default 10s timeout and a typo'd `retry` silently ran with the
  default 3 retries, so a delivery the caller believed was "0 retries,
  5ms timeout" actually ran as 3 retries with a 10s timeout. The
  fan-out side was worse: a typo'd `maxEndpoint` silently dropped the
  endpoint-explosion cap and a typo'd `overallDeadline` silently
  dropped the wall-clock budget. Both entry points now scan their
  options against an allowlist before any other validation or request
  is made (single: the eight delivery keys; fan-out call level: those
  eight plus `now`, `eventId`, `maxEndpoints`, `maxConcurrency`,
  `overallDeadlineMs`), throwing `cannot deliver settlement webhook
  (to many endpoints): unknown option "<key>"`. A typo'd
  per-endpoint override is a per-endpoint configuration failure: it
  is reported as that endpoint's `{ ok: false, attempts: 0, error }`
  result, the endpoint makes no request, and the other endpoints
  still deliver. The shared `assertNoUnknownBuildOptions` helper is
  generalized to `assertNoUnknownOptions` for both families. New
  `test/deliverWebhookUnknownOptions.test.ts` (16 cases), test counts
  2337 -> 2353; bypassing any one of the three scans turns its
  tests red (mutation-checked).

- `buildSettlementWebhook` / `buildSettlementWebhooks` unknown option
  keys now fail closed (2026-11-20, backlog #1272): the sign side
  was the last gap in the fail-closed family — the verifier scans
  `VerifyWebhookOptions` (#1262), `SettlementEventDedupe` scans its
  constructor options (#1265), and the escrow constructor/dispatch
  scan theirs — but the two build entry points only read the keys
  they knew. A typo'd `secrett` fell through to `assertSecret`,
  which read `undefined.length` and threw a bare `TypeError`, and a
  typo'd `eventId` / `eventIdFactory` silently fell back to the
  default `randomUUID` factory, turning deterministic signatures
  random. Both entry points now scan their options against an
  allowlist (`secret`, `now`, `eventId` / `secret`, `now`,
  `eventIdFactory`) before any signing, throwing
  `cannot build settlement webhook(s): unknown option "<key>"` — the
  batch scan runs first among the call-level validations, so an
  unknown key also wins over a missing/invalid secret or `now` — and
  `assertSecret` now reports a missing or non-string/Buffer secret
  as `cannot build settlement webhook: signing secret must be a
  string or Buffer` instead of a bare `TypeError` (an empty secret
  still reports `must not be empty`). The internal batch loop and
  the fan-out delivery path pass only known keys and are unaffected.
  New `test/buildWebhookUnknownOptions.test.ts` (20 cases), test
  counts 2317 -> 2337.

- `summarizeSettlementReports` rejects a duplicated report escrowId
  (2026-11-19, backlog #1268): the summary loop summed every report it
  was handed with no seen set, so the same escrow's report twice in a
  batch — the same result object passed twice, or two builds of one
  escrow spliced into one batch — silently doubled deposit, inflow,
  outflow, and party figures in the day-end totals, even though the
  batch builder (#993) and `reconcileSettlements` already refuse the
  same mistake at their own entry points. A fail-fast pre-scan now
  throws
  `invalid summarizeSettlementReports: duplicate report escrowId: "<id>"`
  before any figure is summed (so the duplicate error also wins over
  the #1098 overflow guard); error entries carry no report and never
  trigger the check. New
  `test/summarizeSettlementReportsDuplicate.test.ts` (10 cases), test
  counts 2307 -> 2317.

- `SettlementEventDedupe` constructor options unknown fields now
  fail closed (2026-11-19, backlog #1265): the constructor validated
  each of its three known keys (`ttlMs`, `maxEntries`, `now`) but
  never scanned the keys, so a typo'd `ttl` was silently dropped and
  the store fell back to the 1-hour default — the caller believed a
  60-second deduplication window was on while the replay window
  stayed an hour wide, and a typo'd `maxEntry` likewise silently
  kept the 10_000-entry cap. An unknown key now throws
  `SettlementEventDedupe: unknown option "<key>"` before any field
  is read (an unknown key therefore also wins over an invalid known
  value), so no instance is ever produced from a misspelled
  configuration; `restore()` / `restoreSignedSnapshot()` route
  through the constructor and inherit the guard, while the snapshot
  path itself already rejected unknown fields. New
  `test/settlementEventDedupeUnknownOptions.test.ts` (13 cases),
  test counts 2294 -> 2307.

- `verifySettlementWebhook` `VerifyWebhookOptions` unknown fields now
  fail closed (2026-11-19, backlog #1262): the verifier validated
  each of its five known keys (`secrets`, `maxAgeMs`,
  `maxFutureSkewMs`, `requireEventId`, `now`) but never scanned the
  keys, so a typo'd `maxAge` was silently dropped — the caller
  believed a freshness window was on while verification ran
  signature-only, and a year-old legitimately-signed notification
  verified. An unknown key now throws
  `cannot verify settlement webhook: unknown option "<key>"` after
  the `secrets` non-empty check (an empty `secrets` error still wins)
  and before any other field is read or the signature is compared, so
  even a forged signature reports the typo instead of a quiet
  `false`. The string/Buffer single-secret overload has no keys to
  scan and is unaffected. New
  `test/verifySettlementWebhookUnknownOptions.test.ts` (15 cases),
  test counts 2279 -> 2294; a disabled guard was verified to turn
  the new tests red, then restored.

- `expireOverdueEscrows` now fails fast on an invalid `now`
  (2026-11-19, backlog #1259): an invalid `now` screened nothing
  (`NaN >= deadline` is false for every escrow) and the executor
  then threw a bare `RangeError: Invalid time value` from
  `now.toISOString()` when no explicit `opts.at` pin was given —
  a confusing error for a caller bug, surfacing only after
  screening. A non-Date `now`, `new Date(NaN)`, or
  `new Date("not-a-date")` now throws
  `invalid now: expected a valid Date` at entry, after the `opts`
  shape check and before `resolveWatchdogAt`, so it also wins over
  an explicit valid `at` pin; the stale comment claiming the old
  order could never throw the bare RangeError is corrected, and the
  executor's JSDoc records the fail-fast. The sibling helpers
  (`isOverdue` / `expiredEscrows`) are deliberately left
  unvalidated — they are pure filters, and the executor is the
  fail-fast boundary. New `test/expireOverdueInvalidNow.test.ts`
  (9 cases), test counts 2270 -> 2279; a disabled guard was verified
  to turn 7 of the 9 new tests red, then restored.

- `dispatch()` rejects unknown `DispatchOptions` keys
  (2026-11-19, backlog #1254): `dispatch()` previously read only
  the keys it knew and silently ignored the rest, so a typo'd
  `idempotencykey` dropped the idempotency dedupe and a typo'd
  `actorr` dropped the audit attribution without a word. Unknown
  opts keys now throw
  `invalid dispatch options: unknown option "<key>"` before any
  field is read — after the `expectedSeq` guard (which stays first
  of all) and the opts-must-be-object check, before actor shape
  validation and the dedupe. The JSDoc check-ordering note and the
  README dispatch section record the order. New
  `test/dispatchUnknownOptions.test.ts` (9 cases), test counts
  2247 -> 2256.

## [0.2.0] - 2026-11-18

### Added

- CLI demo `remainingVisits(state)` state-visit-budget remaining
  segment (2026-11-18, backlog #1229): a branch escrow with the
  same pinned budget as the visit-budget segment
  (`maxVisitsByState: { FUNDED: 2 }`) now reads
  `remainingVisits("FUNDED")` as 2 → 1 → 0 across the first FUND
  and the first milestone round, with used + remaining = budget
  cross-checked at each step (0+2, 1+1, 2+0) and hand-pinned in
  the demo with `demo fixture broken` guards; the unbudgeted
  states read Infinity, the second round's PARTIAL_RELEASE is
  refused at exactly 0 with the same pinned error and zero
  residue, and the control escrow still reads Infinity for FUNDED
  after 4 visits. `DemoResult` gains `remainingVisitsEscrow` /
  `remainingVisitsInitialFunded` / `remainingVisitsAfterFund` /
  `remainingVisitsAfterFirstRound` / `remainingVisitsAfterReject` /
  `remainingVisitsUnbudgetedCreated` /
  `remainingVisitsUnbudgetedMilestoneSubmitted` /
  `remainingVisitsDefaultFunded` / `remainingVisitsError` /
  `remainingVisitsStateAfterReject` /
  `remainingVisitsHistoryLengthAfterReject` /
  `remainingVisitsLockedAfterReject`, one new demo test pins the
  values, the printed lines, their positions, and two-run
  byte-identical output (a broken printed remaining was verified
  to fail the new test before restoring). README demo prose and
  test count refreshed (2240 → 2241).
- CLI demo `remainingApprovals()` quorum remaining-votes segment
  (2026-11-18, backlog #1228): the dispute branch's 2-of-3 quorum now
  reads `remainingApprovals()` before the first vote, after it, and at
  threshold — printed as 2 → 1 → 0 with collected + remaining =
  threshold cross-checked at each step (0+2, 1+1, 2+0) and hand-pinned
  in the demo with `demo fixture broken` guards; `DemoResult` gains
  `quorumRemainingBeforeFirstVote` / `quorumRemainingAfterFirstVote` /
  `quorumRemainingAtThreshold`, one new demo test pins the values, the
  printed lines, their positions, and two-run byte-identical output
  (a broken printed remaining was verified to fail the new test before
  restoring). README demo prose and test count refreshed (2239 → 2240).
- `remainingVisits(state)` state-visit-budget remaining benchmark row
  (2026-11-18, backlog #1227): `bench/bench.ts` gains a
  `remainingVisits()` row over the same fixed budgeted escrow the
  visit-budget row drives (`maxVisitsByState: { FUNDED: 2 }`, FUNDED
  visited 2 of 2) — measured ~135,374 ops/sec (7.39 µs/op) on this run
  (Node v24.22.1, AMD EPYC 9D25, machine-local, not a guarantee), one
  timed pass reading FUNDED (0) and the unbudgeted
  MILESTONE_SUBMITTED (Infinity) — plus outside-the-timed-loop probes
  pinning the 2 → 1 → 0 step-down with `visitCount` in lockstep, the
  at-0 re-entry refusal with the pinned budget error and the remaining
  staying 0, the unbudgeted Infinity read after three milestone rounds,
  the budget-of-1 on the already-passed CREATED state reading 0 at
  construction, and the snapshot round-trip keeping the budget and the
  used count. README Benchmarks table, prose, and run-date note
  refreshed with the real run; a broken remaining expectation was
  verified to fail the bench at the fixture probe (exit 1) before
  restoring.
- `remainingApprovals()` quorum remaining-votes benchmark row (2026-11-18,
  backlog #1226): `bench/bench.ts` gains a `remainingApprovals()` row over a
  fixed pinned 2-of-3 quorum with one vote in — measured ~369,061 ops/sec
  (2.71 µs/op) on this run (Node v24.22.1, AMD EPYC 9D25, machine-local,
  not a guarantee) — plus outside-the-timed-loop probes pinning the
  threshold-reached 0, the past-threshold still-0, the revoke-raises-it-again
  step, and the fresh-quorum full-threshold read. README Benchmarks table,
  prose, and run-date note refreshed with the real run; a broken remaining
  expectation was verified to fail the bench at the fixture probe (exit 1)
  before restoring.

- `SettlementWebhookOutbox.stats()` benchmark row (2026-11-18,
  backlog #1221): `bench/bench.ts` gains a `stats()` row over a fixed
  3-pair ledger (2 pending at 1 and 2 attempts, 1 dead-lettered at 3,
  one acknowledged pair cleared) with the snapshot pinned to
  `{ size: 3, pending: 2, deadLettered: 1, totalAttempts: 6 }` on every
  iteration — measured ~3,309,567 ops/sec (0.30 µs/op) on this run
  (Node v24.22.1, AMD EPYC 9D25, machine-local, not a guarantee) —
  plus outside-the-timed-loop probes pinning the pure-read shape
  (pending / dead-letter lists byte-identical before and after the
  call, a mutated detached snapshot leaving a re-read unchanged, an
  empty outbox reporting all-zero stats) and the redrive step to
  `{ size: 3, pending: 3, deadLettered: 0, totalAttempts: 3 }`. README
  Benchmarks table, prose, and run-date note refreshed with the real
  run; a broken count expectation was verified to fail the bench at
  the stats probe (exit 1) before restoring.

- `parseMinorUnits` / `formatMinorUnits` seeded property / fuzz tests
  (2026-11-17, backlog #1216): new `test/parseMinorUnitsFuzz.test.ts`
  mirrors the dataquest sibling (#1215) with the same seed 20261117
  (mulberry32) — 525 random safe integers round-trip
  (`parse(format(n)) === n`, never `-0`, formatted string checked
  against an independent BigInt oracle), 228 random strict decimal
  strings parsed to hand-computed minor units, 240 random bad strings
  (3 decimals, thousands separators, scientific notation, empty,
  non-numeric, over-safe-range integers) all rejected with a clear
  error, plus same-seed determinism. 4 new tests (2235 → 2239).

- `remainingApprovals()` quorum remaining-votes read-only API
  (2026-11-17, backlog #1213): `Math.max(0, threshold -
  approvalCount())` from the same counted set the other counting
  views read, so it starts at the threshold, steps down one per
  counted approval, reads 0 exactly when `hasQuorum()` is true and
  never goes negative past the threshold; expired approvals are
  excluded automatically while staying in `approvalLog()`, so a
  caller no longer has to subtract by hand and risk getting the
  expiry semantics wrong. Pure read, no new snapshot field, so
  `snapshot()` / `restoreQuorum()` preserve it automatically
  (restoring at a later clock ages approvals from their original
  timestamps). 14 new tests in `test/remainingApprovals.test.ts`
  (initial remaining, step-down to the `hasQuorum()` flip point,
  past-threshold 0, duplicate-approve no-op, revoke and re-approve,
  expiry rise with log intact, re-approve after expiry, inclusive
  expiry boundary, threshold 1, snapshot round-trip, restore at a
  later clock, read purity, `threshold - approvalCount()`
  agreement at every step, signature-verified vote counts).

- `remainingVisits(state)` budget-remaining read-only API (2026-11-17,
  backlog #1211): `Math.max(0, budget - visitCount(state))` from the
  same history-derived count the dispatch-time visit-budget check
  reads, `Infinity` for an unbudgeted state, 0 exactly when the next
  dispatch into that state would throw `state visit budget exhausted:
  …` with the same numbers, and `invalid remaining visits: unknown
  state …` on a misspelled state (same fail-fast bar as
  `visitCount`); pure read, no new snapshot field, so `toJSON()` /
  `fromJSON()` and `fromHistory()` preserve it automatically. One
  deliberate difference from the dataquest port: a 0 visit budget is
  rejected at construction (budgets must be positive integers), so 0
  remaining is only ever reached by spending. 12 new tests in
  `test/remainingVisits.test.ts` (initial remaining, step-down to
  exhaustion with matching error numbers, Infinity without a budget,
  budget 1 on an already-passed state, budget 1 on a never-visited
  state, 0-budget construction rejection, unknown-state throw,
  snapshot and fromHistory preservation, read purity,
  `max(0, budget - visitCount)` agreement, fromJSON budget override).

- `retrySettlementWebhookOutbox` benchmark row (2026-11-17, backlog
  #1206): one measured op runs the whole two-round retry loop over
  a fresh outbox with three pending pairs (one recorded 500 failure
  each) and a stub `deliverOne` that answers 500 on a pair's first
  re-delivery and 200 on its second (`maxRounds: 2, backoffMs: 0,
  jitterMs: 0`, fixed clock), pinning the summary (attempted 6,
  acknowledged 3, still pending 0, dead letter 0), the stub's six
  calls in order, and the empty ledger on every iteration; outside
  the timed loop, a `dryRun: true` rehearsal is pinned to leave the
  ledger untouched and a dead-lettered pair is pinned to never be
  re-delivered. Measured at ~876.2 ops/sec (1141.33 µs/op) on Node
  v24.22.1, linux/x64.

- CLI demo adds a webhook-outbox retry segment (2026-11-17, backlog
  #1205): on a fresh outbox with one pair pending at attempts 1,
  `retrySettlementWebhookOutbox` runs with a stub `deliverOne`
  that answers 500 on the first re-delivery and 200 on the second
  (`maxRounds: 2, backoffMs: 0, jitterMs: 0`, fixed clock), so the
  summary reports attempted 2, acknowledged 1, still pending 0,
  dead letter 0; a `dryRun: true` rehearsal over a second pending
  pair reports wouldRetry 1 with attempted 0 and acknowledged 0
  and leaves the ledger untouched (still pending at attempts 1).
  The demo test asserts both summaries, the stub's two calls in
  order, the empty ledger after the live run, the printed lines,
  and byte-identical output across two runs.

- `dispatch maxVisitsByState` benchmark row (2026-11-17, backlog
  #1204): one measured op drives a fresh budgeted escrow
  (`maxVisitsByState: { FUNDED: 2 }`, rebuilt on every iteration
  because dispatch mutates it) through one milestone round — FUND
  10,000 at BASE, SUBMIT_MILESTONE at BASE + 1s, PARTIAL_RELEASE
  of 100 at BASE + 2s back to FUNDED — and pins the FUNDED state,
  `visitCount("FUNDED")` stepping to 2, and the three pinned history
  entries on every iteration; outside the timed loop, a second
  round's PARTIAL_RELEASE is pinned to throw the exact `state visit
  budget exhausted: FUNDED already visited 2 of 2 times` error and
  leave state and history unchanged, an escrow without the budget
  runs three rounds unimpeded (FUNDED visited 4 times, history 7
  entries), and a `toJSON()`/`fromJSON()` round-trip keeps the
  budget and the used count so the restored escrow still refuses the
  third re-entry with the same error. Measured at ~39,700 ops/sec
  (25.19 µs/op) on Node v24.22.1, linux/x64.

- CLI demo adds a state visit budget segment (2026-11-17, backlog
  #1203): a branch escrow with `maxVisitsByState: { FUNDED: 2 }`
  spends one FUNDED visit on the first FUND and the second on the
  first milestone round's PARTIAL_RELEASE back to FUNDED, so the
  second round's PARTIAL_RELEASE is refused with the pinned
  `state visit budget exhausted: FUNDED already visited 2 of 2 times`
  error and leaves state, history, and the locked total (9900)
  untouched, while a control escrow with no budget runs the same
  three milestone rounds and every one passes (FUNDED visited 4
  times, history 7 entries, locked 9700). The segment prints the
  budget value and the `visitCount` read at each step, and the demo
  test asserts the structure, the printed lines, and byte-identical
  output across two runs.

- `approveSigned` benchmark row (2026-11-16, backlog
  #1200): one measured op collects all five pre-signed Ed25519 votes
  to the threshold on a fresh 5-of-5 quorum (dao-1..dao-5, key pairs
  generated once outside the timed loop, each signer's canonical
  statement pre-signed once) and pins the count of 5, the approvals
  in vote order, and every audit-log entry marked `verified: true`
  on every iteration; outside the timed loop, a signature made with
  the wrong signer's key is pinned to throw the exact verification
  error and record nothing. Measured at ~1,113 ops/sec (898.26 µs/op)
  on Node v24.22.1, linux/x64.

- `SettlementEventDedupe.has` benchmark row (2026-11-16, backlog
  #1196): one measured op probes exactly one of the three states in
  rotation — a live hit, an unseen id, and the first id read at
  exactly one TTL after its first sighting (expired, reached through
  the explicit-`now` argument, never by moving the store's clock) —
  over a fixed capacity-3 dedupe with 2 pre-recorded ids under a
  fixed injected clock (60-second TTL), and pins the verdict on every
  iteration; outside the timed loop, the three probe states are
  pinned once, the stats snapshot is pinned identical before and
  after probing, and a scratch dedupe pins that a probed unseen id
  still records as a first sighting and a probed seen id still
  reports a duplicate. Measured at ~6,353,926 ops/sec (0.16 µs/op)
  on Node v24.22.1, linux/x64.

- CLI demo adds a dedupe signed snapshot segment (2026-11-16, backlog
  #1198): a fresh `SettlementEventDedupe` on the same fixed clock and
  1-hour TTL as the read-only-probe segment records two fixed
  `eventId`s, seals them with `exportSignedSnapshot()` under a fixed
  demo-only secret, and the envelope is round-tripped through JSON —
  a detached copy with one byte changed in the first entry's
  `seenAtMs` is refused by `restoreSignedSnapshot()` with the pinned
  MAC-mismatch error, while the untampered envelope restores with the
  observability counters at zero, the `has` probe reading both ids as
  seen and an unseen id as new without recording anything, and a final
  `checkAndRecord` pass confirming both ids still read as duplicates
  and the unseen id as new. Only the envelope version, the first 16
  hex chars of the MAC, and the entry count are printed — never the
  secret, never the full MAC, never the full entries.

  (2026-11-16, backlog #1193): a fresh 2-of-3 quorum with Ed25519 public
  keys registered for arb-1 and arb-2 collects votes with
  `approveSigned()` — a valid signature counts and marks the log entry
  `verified: true`, a signature made with the wrong key is refused and
  records nothing, and arb-3, with no registered key, cannot use
  `approveSigned()` at all. The key pairs are generated fresh on every
  run and only the verdicts are printed, never a key or a signature.
  `DemoResult` exposes the count, the quorum flag, the verified log, and
  both pinned errors; three new demo tests pin the fixtures, the printed
  lines, the segment order, and two-run byte-identical output.

- CLI demo gains a `SettlementEventDedupe.has` read-only-probe segment
  (2026-11-16, backlog #1191): a fresh dedupe on the same fixed clock
  and 1-hour TTL as the receiver-dedupe segment probes one fixed id —
  unseen before any record (and the record after still counts as first
  sighting), seen on both probes after the record with `stats()` exactly
  `{size: 1, hits: 0, misses: 1, evictions: 0}`, and unseen again once
  the clock advances by exactly the TTL, the probes having renewed
  nothing and the expired probe having revived nothing (the re-record
  still counts as new). `DemoResult` exposes the probe verdicts and
  both stats snapshots; one new demo test pins the fixtures, the
  printed lines, and the segment order.

- CLI demo gains a `verifySettlementWebhook` requireEventId segment
  (2026-11-16, backlog #1189): the keyed main webhook verifies under
  `{ secrets: [secret], requireEventId: true }`, while a twin with
  `eventId` stripped and re-signed over the keyless bytes is refused
  under the gate and still verifies with the option off, pinning the
  legacy signature-only behavior. `DemoResult` exposes all three
  verdicts; one new demo test pins the fixtures, the printed lines,
  and the segment order.

- `diffQuorumSnapshots` benchmark row (2026-11-16, backlog #1186): one
  measured op diffs two snapshots of the fixed 9-signer / threshold-5
  quorum carrying 7 recorded approvals (dao-1..dao-7, one second apart
  on a stepped fixed clock) — the after snapshot moves the threshold
  to 6 and swaps dao-9 for dao-10 while the approvals sit at the same
  fixed timestamps in both — and pins exactly the two charter keys
  with `approvalsChanged: false` on every iteration; an identical pair
  reporting exactly `{ approvalsChanged: false }` is pinned once,
  outside the timed loop.

- CLI demo gains a `diffQuorumSnapshots` quorum-snapshot-comparison
  segment (2026-11-16, backlog #1185): two snapshots of the same
  committee under different charters — threshold 3-of-5 vs 4-of-6
  with arb-6 added and `maxApprovalAgeMs` doubled from 3600000 to
  7200000 — diff to exactly the three charter keys with
  `approvalsChanged: false`, since the same two approvals sit at the
  same fixed timestamps in both; an identical pair reports
  `{ approvalsChanged: false }`, the always-present master switch.
  `DemoResult` exposes both diffs; one new demo test pins the
  fixtures, the printed lines, and the segment order.

- `verifySettlementWebhook` requireEventId benchmark row (2026-11-16,
  backlog #1182): one measured op verifies the fixed signed webhook
  under `{ secrets: [secret], requireEventId: true }` and pins `true`
  on every iteration; outside the timed loop, a signed payload with
  `eventId` stripped before signing is pinned to `false` under the
  gate and to `true` without the option, pinning the legacy
  signature-only behavior unchanged.

- Read-only `SettlementEventDedupe.has(eventId, now?)` probe (2026-11-16,
  backlog #1176): returns `true` when the `eventId` was recorded within
  the TTL and `false` otherwise, without recording anything — a receiver
  can ask "have I seen this id?" before verifying the signature (for
  logging or metrics) without turning a forged delivery into a recorded
  id that makes the later genuine delivery look like a duplicate. It
  never refreshes LRU recency, never reclaims expired entries, and never
  moves the `hits`/`misses`/`evictions` counters; an expired id reads
  `false` at the same TTL boundary as `checkAndRecord`, and an empty,
  non-string, or overlong `eventId` throws the same fail-fast error. An
  explicit `now` (milliseconds since the epoch) overrides the injected
  clock for that one probe.

- `diffQuorumSnapshots` quorum snapshot comparison (2026-11-16,
  backlog #1175): a pure `diffQuorumSnapshots(a, b)` in the shape of
  `diffEscrowSnapshots` — `thresholdChanged` / `signersChanged`
  (compared as a set, so a pure reorder is not a change) /
  `maxApprovalAgeMsChanged`, each with `from` / `to`, plus the
  approval set as `approvalsAdded` / `approvalsRemoved` /
  `approvalsModified` and an always-present `approvalsChanged`
  master switch (identical snapshots diff to
  `{ approvalsChanged: false }`). An approval's identity is its
  signer id plus its timestamp, so an expired signer's re-approval
  is exactly one added entry (the old entry stays in the trail) and
  a late `verified` flag — `approveSigned()` upgrading a
  still-counted approval in place — is exactly one modified entry,
  never an add-plus-remove pair. Both inputs pass the same strict
  shape validation `restoreQuorum` applies (minus the config match,
  since the two snapshots may come from different configurations),
  so a malformed snapshot throws `invalid quorum snapshot: …`
  instead of being silently compared; the diff is pure and returns
  detached copies. The shape validation is now one shared helper
  used by both `restoreQuorum` and the diff, with `restoreQuorum`'s
  error wording unchanged.

- Opt-in `requireEventId` on `verifySettlementWebhook` (2026-11-16,
  backlog #1174): pass `{ secrets, requireEventId: true }` and a
  payload whose signature verifies but whose `eventId` is missing,
  not a string, or an empty string fails closed as `false` instead of
  verifying on its signature alone — a signed-but-keyless notification
  previously left a receiver deduplicating on `eventId` with no key,
  silently defeating replay detection. The gate runs only after the
  signature matches (a forged signature still fails on the signature
  comparison), an unparseable string body fails the same way and never
  throws, a non-boolean value throws a caller configuration error, and
  it composes with the `maxAgeMs` / `maxFutureSkewMs` freshness window
  (both gates must pass). Defaults to `false`, so the legacy behavior
  is unchanged unless the option is enabled. The sending side is
  unaffected: `buildSettlementWebhook` always issues an `eventId`.

- Benchmark row for `truncateOutboxError` (2026-11-15, backlog
  #1167): one measured op truncates a fixed 3-case corpus (a short
  error, one exactly at the 1,024-character cap, and a 10 KB error)
  and pins every result byte for byte — the short and at-cap errors
  pass through unchanged with no marker, and the 10 KB error
  truncates to exactly 1,024 characters, keeping its first 1,012
  characters and ending with the `…[truncated]` marker. Measured
  ~1,749,607 ops/sec (0.57 µs/op) on a 2026-11-15 run (Node
  v24.22.1, AMD EPYC 9D25).

- Benchmark row for `approvalStatement` (2026-11-15, backlog
  #1166): one measured op constructs the canonical approval
  statement bytes for each of the 5 approvers of the fixed 9-signer
  / threshold-5 quorum (dao-1..dao-5) and pins every statement byte
  for byte against its hand-written `escrow-quorum:approve:<signerId>`
  expectation, pinning on every iteration that the same signer
  constructed twice yields byte-identical output and that no two
  signers share a statement. Measured ~37,546 ops/sec (26.63 µs/op)
  on a 2026-11-15 run (Node v24.22.1, AMD EPYC 9D25).

- Benchmark row for `formatMinorUnits` x `parseMinorUnits` round-trip
  (2026-11-15, backlog #1165): one measured op formats a fixed
  12-vector corpus of integer cents (zero, a single cent, the
  sub-yuan and one-yuan boundaries, the golden 10,630 and 1,063,000,
  their negatives, a large 1,234,567,890,123, and
  Number.MAX_SAFE_INTEGER) to its hand-pinned two-decimal strings
  and parses each back, pinning the exact string and the exact
  round-trip integer on every iteration; the two directions share
  one row because the settlement path always pays both. A
  fractional format input, over-precision / separator /
  scientific-notation / empty parse inputs, and an amount past the
  safe-integer range are pinned once, outside the timed loop, to
  throw their exact errors. Measured ~167,931 ops/sec (5.95 µs/op)
  on a 2026-11-15 run (Node v24.22.1, AMD EPYC 9D25).

- Benchmark row for `stateAtFromHistory` (2026-11-15, backlog
  #1164): one measured op asks the same fixed 64-entry hash-chained
  history the `stateAt` row measures (the golden 10,630 funded once,
  then 60 top-ups of 1, then SUBMIT_MILESTONE / VERIFY_PASS /
  RELEASE, as detached plain copies) what state it was in at BASE +
  31.5s, pinning the hand-counted FUNDED answer on every iteration
  plus that the pure read leaves the log untouched; the
  before-first-entry (CREATED), after-last-entry (RELEASED), and both
  inclusive boundary answers are pinned once, outside the timed
  loop, as is a note-tampered copy throwing the hash-chain error
  while the intact log still answers. Measured ~1,651 ops/sec
  (605.80 µs/op) on a 2026-11-15 run (Node v24.22.1, AMD EPYC 9D25)
  — about 17x slower than the instance `stateAt` row in the same
  run, the cost of re-validating the whole log on every call.

- Benchmark rows for `renderSettlementReportsSummaryCsv` /
  `renderSettlementReportsSummaryJson` (2026-11-15, backlog #1163):
  one measured op each renders the fixed batch-4 summary (3 reports
  + 1 error: released 2, refunded 1, totals 31,890, single
  UNSPECIFIED bucket) to CSV / JSON, checking the rendered CSV
  byte-for-byte against the hand-pinned 11-line table and the
  rendered JSON by parsing it back field for field against the
  hand-pinned batch-4 figures and stringifying it to the export text
  itself on every iteration. Measured ~81,330 ops/sec (12.30 µs/op)
  for the CSV render and ~27,463 ops/sec (36.41 µs/op) for the JSON
  render on a 2026-11-15 run.

- Benchmark rows for `parseSettlementReportsSummaryCsv` /
  `parseSettlementReportsSummaryJson` (2026-11-15, backlog #1162):
  one measured op each renders the fixed batch-4 summary (3 reports
  + 1 error: released 2, refunded 1, totals 31,890, single
  UNSPECIFIED bucket) to CSV / JSON and parses it back, checking the
  round-tripped summary field for field against the hand-pinned
  batch-4 figures and re-rendering it byte-identically on every
  iteration (the JSON row additionally pins `JSON.stringify(parsed)`
  against the export text); a summary-row totalDeposit 1 higher than
  the currency buckets' sum and a JSON copy with `parties` removed
  are pinned once, outside the timed loop, to throw their exact
  import errors, and two parses of the same text are pinned to yield
  independent object graphs. Measured ~21,723 ops/sec (46.03
  µs/op) for the CSV round-trip and ~44,820 ops/sec (22.31 µs/op)
  for the JSON round-trip on a 2026-11-15 run.

- Benchmark row for `calculateDepositCents` (2026-11-15, backlog
  #1156): one measured op runs the fixed 3-shape corpus (the golden
  vector in cents, a complexity-1.5 case, and a large-pool case)
  through `calculateDepositCents` and checks each returned
  `adjustedBaseFeeCents` and `depositCents` against hand-computed
  expectations on every iteration; the ±0¢ agreement with
  `calculateDeposit` on the same inputs, the negative and
  fractional-cent rejections, the 1e308-scale overflow rejections,
  and the zero-fee boundary are pinned once, outside the timed
  loop. Measured ~240,571 ops/sec (4.16 µs/op) on a 2026-11-15 run.

- Benchmark row for `escrowsBySettlementRef` (2026-11-15, backlog
  #1159): one measured op screens the fixed mixed batch of 60
  escrows for the shared settlementRef and checks the hand-counted
  6-id hit list (all of the RELEASED group, in batch order) on
  every iteration; the batch's RELEASED escrows now carry the
  shared ref on their RELEASE entries, so the batch-filter fixture
  also exercises the "one payout batch settles several escrows"
  shape. A missing ref returning [], the case-sensitive miss, and
  the empty-ref fail-fast are pinned once, outside the timed loop.
  Measured ~26,058 ops/sec (38.38 µs/op) on a 2026-11-15 run.

- Benchmark row for the settlement webhook outbox `redrive` + redelivery
  (2026-11-15, backlog #1153): one measured op drives the settled
  report's own signed webhook event to the dead letter (3 failures at
  the fixed injected clock), redrives it back to pending at a fixed
  later clock (attempts reset to 0, `lastAt` stamped with the redrive
  time, no `lastError` carried over), re-delivers it through a fake
  fetch that answers 200 on the first attempt, and records the success
  so the ledger ends pending 0, dead letter 0, pinning the redriven
  shape and the delivered body and signature on every iteration; a
  pending-pair redrive and an untracked-pair redrive are pinned
  outside the timed loop to fail fast with their exact errors, and
  the redelivered signature is pinned to verify under the bench
  secret. Measured ~37,257 ops/sec (26.84 µs/op) on a 2026-11-15 run.

- Benchmark row for the quorum HMAC-signed snapshot round-trip
  (2026-11-15, backlog #1152): one measured op seals the fixed
  9-signer / threshold-5 quorum carrying 7 recorded approvals
  (dao-1..dao-7, one second apart on a stepped fixed clock) into its
  HMAC-signed envelope with `exportSignedQuorumSnapshot` and restores
  it from the JSON round-tripped persisted form with
  `restoreSignedQuorumSnapshot`, pinning the envelope shape (v 1,
  64-hex MAC, no expiry) and the restored approvals (7, dao-1..dao-7
  in record order, threshold reached, audit log of 7) on every
  iteration; a tampered envelope and a wrong secret are pinned
  outside the timed loop to throw the MAC-mismatch error. Measured
  ~4,377 ops/sec (228.48 µs/op) on a 2026-11-15 run.

- Benchmark row for `Escrow.stateAt(time)` (2026-11-15, backlog
  #1151): one measured op asks a fixed escrow carrying a 64-entry
  hash-chained history (the golden 10,630 funded once, then 60
  top-ups of 1, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE) what
  state it was in at BASE + 31.5s and pins the hand-counted FUNDED
  answer on every iteration, plus that the pure read leaves the
  escrow RELEASED with its 64 entries untouched; the before-first
  (CREATED) and after-last (RELEASED) answers and both inclusive
  boundaries are pinned outside the timed loop. Measured ~46,671
  ops/sec (21.43 µs/op) on a 2026-11-15 run.

- Demo segment for time travel with `Escrow.stateAt(time)`
  (2026-11-14, backlog #1148): right after the signed quorum snapshot
  segment, a fresh escrow (DEMO-ESC-039) walks FUND -> SUBMIT_MILESTONE
  -> PARTIAL_RELEASE on fixed timestamps and the demo asks `stateAt`
  what state it was in at five fixed moments — before the first entry
  (CREATED), exactly on the FUND entry (FUNDED: the boundary is
  inclusive), between SUBMIT_MILESTONE and PARTIAL_RELEASE
  (MILESTONE_SUBMITTED), exactly on the PARTIAL_RELEASE entry and after
  it (FUNDED both times) — with the module-level `stateAtFromHistory`
  agreeing on the raw log at the mid-milestone instant and an
  unparseable time refused with the pinned `invalid stateAt time: …`
  error. All sides are asserted outside the printing against
  hand-pinned expectations, and the segment runs on fixed fixtures with
  zero network, zero randomness, and no wall clock. 3 tests in
  `test/demo.test.ts`.

- Demo segment for HMAC-signed quorum snapshots (2026-11-14, backlog
  #1147): right after the dispute refund, a fresh 2-of-3 quorum at
  threshold is sealed with `exportSignedQuorumSnapshot` under a fixed
  demo secret, and the demo shows a detached copy with exactly one byte
  changed inside the snapshot (the final digit of the first approval's
  timestamp, `.000Z` -> `.001Z`) refused at restore with the pinned
  `Quorum: signed snapshot MAC mismatch: the snapshot was tampered with
  or the secret is wrong` error, the untampered envelope restoring
  through a JSON round-trip at the identical 2-of-2 count with
  identical approvals, an envelope sealed with a past `expiresAt`
  refused once the injected restore clock passes it, and a restore
  under the wrong secret failing exactly like tampering. Only the
  envelope's version and the first 16 hex chars of its MAC are printed
  — never the secret, never the full MAC — and the segment runs on
  fixed fixtures with zero network, zero randomness, and no wall clock.
  3 tests in `test/demo.test.ts`.

- Opt-in refund-reference gate `EscrowOptions.requireRefundRef`
  (2026-11-14, backlog #1142): `new Escrow(id, { requireRefundRef: true })`
  makes `dispatch("ARBITRATE_REFUND")` without a `refundRef` throw
  `refund reference required: ARBITRATE_REFUND must carry a non-empty refundRef when requireRefundRef is enabled`
  and append nothing. The gate runs after the transition-legality, RBAC, and
  deposit-cap checks (after the `requireActor` and `requireSettlementRef`
  gates) and before anything is appended, so a rejected ARBITRATE_REFUND
  leaves no history residue and consumes no idempotency key — a retry with
  a reference and the same key still executes. It only constrains
  ARBITRATE_REFUND; other events are unaffected, and the default (gate off)
  keeps a reference-free ARBITRATE_REFUND legal. Non-boolean values throw
  `invalid option: requireRefundRef …` at construction. Like
  `requireSettlementRef`, the switch is configuration, not audit data: it is
  never written into `toJSON()` snapshots, so a restored escrow re-enables
  it via `Escrow.fromJSON(snapshot, { requireRefundRef: true })` or
  `Escrow.fromHistory(id, history, { requireRefundRef: true })`. Requiring
  a reference cannot verify the external refund happened — it only
  guarantees the audit trail names the transfer. 14 tests in
  `test/requireRefundRef.test.ts`.

- Per-state visit budget `EscrowOptions.maxVisitsByState` (2026-11-14,
  backlog #1140): caps how many times the escrow may *enter* each listed
  state — the state-level answer to the milestone loop the transition
  table otherwise leaves unbounded (`FUNDED → SUBMIT_MILESTONE →
  MILESTONE_SUBMITTED → PARTIAL_RELEASE → FUNDED`). A visit counts as 1
  for the initial state plus 1 per history entry landing there, so the
  count is derived from the append-only history and survives
  `toJSON()`/`fromJSON()` round-trips without resetting (the used count
  is never stored separately). A dispatch whose target state already
  used its budget throws `state visit budget exhausted: …` after the
  transition/RBAC/amount-cap checks, appends nothing, and consumes no
  idempotency key. Each budget must be a positive integer (0 is a
  construction error); states absent from the map are unlimited, and
  omitting the map disables the check entirely. The budget IS part of
  snapshots (`maxVisitsByState`, written only when non-empty, strict
  validation on restore, explicit `fromJSON` opts override it
  entirely); a bare history carries no budget, so `fromHistory` takes
  it via opts. Read-only `Escrow.visitCount(state)` exposes the count
  (unknown states throw). Mirrors the dataquest lifecycle's
  `maxVisitsByState` (same counting, same check order, same error
  wording), including the pinned asymmetry: a budget of 1 on `CREATED`
  does not block the first `FUND` (no edge re-enters `CREATED`), while
  a budget of 1 on `FUNDED` is already spent by the first `FUND`.

- CLI demo webhook-outbox `redrive` segment (2026-11-14,
  backlog #1139): after the dead-letter run, the demo redrives the
  dead-lettered pair at a fixed later clock
  (2026-03-08T13:30:00.000Z) — back to `pending()` with `attempts`
  reset to 0 and `lastAt` stamped with the redrive time — shows a
  second redrive while pending being rejected with the pinned
  error, then delivers the same signed webhook once through a
  scripted 200 fetch; the success clears the pair and the ledger
  ends pending 0, dead letter 0. `DemoResult` gains the redrive
  ledger snapshots plus the pinned pending-redrive error, the
  redelivery result, and the fetch call count; the segment's
  expectations are enforced by a fail-fast check inside the demo.

- HMAC-signed snapshot envelope for quorums (2026-11-14,
  backlog #1137): `exportSignedQuorumSnapshot(quorum, secret, opts?)`
  / `restoreSignedQuorumSnapshot(config, envelope, secret, opts?)`
  (same envelope shape as the escrow signed snapshot — `{ v: 1,
  snapshot, mac }`, HMAC-SHA256 over the canonical JSON of the whole
  snapshot, constant-time MAC comparison). The plain quorum snapshot
  carries the full approval audit trail, including the `verified: true`
  flags recorded by `approveSigned()`, with nothing authenticated — a
  rewritten persisted snapshot could forge a verified approval,
  invent votes, or drop a revocation and `restoreQuorum` would accept
  it as long as the shape is valid; the envelope MAC closes that gap,
  so any rewrite fails closed at restore. Optional expiry
  (`{ expiresAt }` / `{ maxAgeMs, now? }`, covered by the MAC;
  restoring at exactly `expiresAt` still succeeds, a tampered
  `expiresAt` reports a MAC mismatch first), the secret is never
  written into the envelope, and the unsigned `snapshot()` /
  `restoreQuorum()` path is unchanged — the two forms never accept
  each other.

- Time-travel query `Escrow.stateAt(time)` plus module-level
  `stateAtFromHistory(history, time, auditKey?)` (2026-11-14,
  backlog #1134): the state the escrow was in at a moment, read from
  the append-only audit history without rebuilding the escrow — the
  `to` of the last entry at or before the query time (inclusive
  boundary, the same boundary `isOverdue` uses), a time before the
  first entry returns `CREATED`, an empty history is `CREATED` at any
  time. The query is a pure read (state/history untouched, dispatching
  afterwards continues at the next seq); a Date or an ISO-8601 string
  is accepted and anything else throws `invalid stateAt time: …`
  before any history is read. The pure form validates the log with
  the same `parseEscrowHistory` checklist `fromHistory` applies, so a
  broken chain throws instead of returning a guessed state, and a
  keyed chain needs its `auditKey`. Mirrors dataquest #1130.

- CLI demo `unreconciledSettlements` segment (2026-11-14,
  backlog #1132): right after the day-end batch summary, the demo
  screens the batch plus two new cases — a release carrying a
  `settlementRef` (`wire-2026-03-09-001`) and an arbitration release
  (2-of-3 quorum, `ARBITRATE_RELEASE`) — and prints the two releases
  still missing payment evidence: the main escrow (released, no ref)
  and the arbitration-released escrow (no `RELEASE` entry, so no ref
  is possible); the with-ref release, the still-`FUNDED` escrow, and
  the refunded escrow are excluded. `DemoResult` gains
  `unreconciledSettlementIds` plus the two new escrows; the segment's
  pinned id list is enforced by a fail-fast check inside the demo.

- Benchmark row for `unreconciledSettlements(escrows)` (2026-11-14,
  backlog #1129): one measured op screens a fixed mixed batch of 10
  escrows (2 RELEASED with a settlementRef, 2 RELEASED without one,
  1 arbitration-released, 1 arbitration-refunded, 1 EXPIRED, 3 in
  progress) and pins the hand-counted 3-id hit list in batch order on
  every iteration; the empty batch returning [] is pinned outside the
  timed loop. Measured ~161,003 ops/sec (6.21 µs/op) on a 2026-11-14
  run. The same commit repairs two bench self-checks that had gone
  stale against the library: the outbox malformed-snapshot case now
  pins `attempts: -1` (a negative count is still rejected;
  `attempts: 0` became legitimate when #1126's redrive made it a
  redriven pair's export), and the damaged-CSV gate's TOTAL-row
  literal gains the settlementRef/refundRef columns (#1113/#1123
  added them to the CSV layout).

- `SettlementWebhookOutbox.redrive()` dead-letter redrive
  (2026-11-14, backlog #1126): moves a dead-lettered
  `(endpoint, eventId)` pair back to `pending()` for a fresh
  delivery round — `attempts` reset to 0, `lastAt` stamped with the
  redrive time (`opts.now`, default the outbox clock), the old
  `lastError` dropped — so a later failure counts from 1 again and
  the pair re-enters the `retrySettlementWebhookOutbox` runner's
  next pass. Only a dead-lettered pair can be redriven (a pending
  or untracked pair throws); first-recorded order is kept.
  `restore()` now accepts `attempts: 0` (a redriven pair's export),
  still rejecting negative or non-integer counts, so a persisted
  ledger never loses a pair moved back to pending.

- `SettlementWebhookOutbox.stats()` observability snapshot
  (2026-11-13, backlog #1120): returns `{ size, pending,
  deadLettered, totalAttempts }` — the same counts as the `size`
  getter plus `pending()` / `deadLetter()` without materializing
  either list; `totalAttempts` sums `attempts` over every tracked
  pair (dead-lettered pairs included, at their capped value). Pure
  read, mirroring `SettlementEventDedupe.stats()`; the
  pending/dead-letter boundary is re-derived from the outbox's
  `maxAttempts`, so a restored snapshot counts the same pairs
  under a different cap.

- `unreconciledSettlements(escrows)` reconciliation screen
  (2026-11-13, backlog #1116): returns the RELEASED escrows whose
  RELEASE entry carries no `settlementRef` — releases with no pointer
  to the real-world payment — so finance ops can chase the missing
  evidence instead of hand-scanning histories. An
  arbitration-released escrow is unreconciled too (its
  `ARBITRATE_RELEASE` entry carries no ref by construction);
  REFUNDED, EXPIRED, and in-progress escrows never appear. Pure
  (reads the escrows, never mutates or dispatches), same objects in
  input order; mirrors the dataquest lifecycle's
  `unreconciledPayouts`. With the opt-in `requireSettlementRef` gate
  on, a ref-less RELEASE cannot happen at all, so the screen and the
  gate agree by construction.
- Settlement report carries the terminal RELEASE entry's `settlementRef`
  (2026-11-13, backlog #1113): a `released` report gains
  `SettlementReport.settlementRef` — the pointer to the real-world
  payment — only when the RELEASE entry carries one, so ref-less
  releases and every other outcome keep their previous shape exactly.
  The ref rides the CSV export (a `settlementRef` column on every row,
  empty when absent; files written before the column existed, with the
  7-column header, still parse with the ref simply absent), the JSON
  export, and the plain-text render (`Settlement ref:` line), and
  `diffSettlementReports` reports a moved ref as
  `settlementRefChanged`. An illegal ref on the terminal entry (empty,
  non-string, or over `MAX_SETTLEMENT_REF_LENGTH` characters — the
  history parser's rule) fails the build, as does a ref on an
  `ARBITRATE_RELEASE` entry; the batch summary is unaffected (it
  aggregates money, not pointers).
- Settlement report carries the terminal ARBITRATE_REFUND entry's `refundRef`
  (2026-11-14, backlog #1123): a `refunded` report gains
  `SettlementReport.refundRef` — the pointer to the real-world
  refund — only when the ARBITRATE_REFUND entry carries one, so ref-less
  refunds and every other outcome keep their previous shape exactly.
  The ref rides the CSV export (a `refundRef` column on every row,
  empty when absent; files written before the column existed, with the
  7- or 8-column header, still parse with the ref simply absent), the JSON
  export, and the plain-text render (`Refund ref:` line), and
  `diffSettlementReports` reports a moved ref as
  `refundRefChanged`. An illegal ref on the terminal entry (empty,
  non-string, or over `MAX_SETTLEMENT_REF_LENGTH` characters — the
  history parser's rule) fails the build, as does a ref on any other
  terminal entry; the batch summary is unaffected (it aggregates
  money, not pointers). The ref is also accepted at dispatch
  (`DispatchOptions.refundRef`, ARBITRATE_REFUND only), recorded
  verbatim on the audit entry, and covered by the hash chain, so a
  persisted entry whose ref is rewritten breaks `verifyHistoryChain`.
- `diffSettlementReports` benchmark row (2026-11-13, backlog #1110):
  one measured op diffs the fixed golden released report (500 bps)
  against the same escrow re-settled at 600 bps — the change-key set
  is exactly `settlementChanged` + `partiesChanged` (proFee 531.5 →
  637.8, net 10,098.5 → 9,992.2, gross 10,630 unchanged; creator and
  platform nets move, sponsor/referrer untouched) — checked on every
  iteration, with an identical pair reporting `{}` and a cross-escrow
  pair throwing the exact identity error pinned once outside the
  timed loop. Measured at ~91,197 ops/sec (10.97 µs/op) on this
  machine (Node v24.22.1, linux/x64, AMD EPYC 9D25); local numbers,
  not guarantees.
- `renderSettlementReportsSummary` + `diffSettlementReportsSummaries`
  benchmark rows (2026-11-13, backlog #1118): one measured op renders
  the fixed batch-4 summary (3 reports + 1 error, released 2,
  refunded 1, totals 31,890, UNSPECIFIED bucket) with the whole
  17-line text checked byte-for-byte in order on every iteration; a
  second op diffs that summary against the top-up batch-2 summary
  (total 4 → 2, reports 3 → 2, errors 1 → 0, refunded 1 → 0, totals
  31,890 → 15,630, sponsor/creator/platform ledgers move, referrer
  untouched, UNSPECIFIED bucket 3 → 2 reports, balanced stays true)
  with the change-key set, the moved figures, and the three moved
  party ledgers checked on every iteration, and an identical pair
  reporting `{}` pinned once outside the timed loop. Measured at
  ~108,925 ops/sec (9.18 µs/op) and ~208,967 ops/sec
  (4.79 µs/op) on this machine (Node v24.22.1, linux/x64, AMD EPYC 9D25);
  local numbers, not guarantees.
- CLI demo gains a single-report `diffSettlementReports` segment
  (2026-11-13, backlog #1109): the main escrow is re-settled at 600
  bps (up from 500) and diffed against its own 500 bps report — the
  diff carries exactly `settlementChanged` (proFee 531.5 → 637.8, net
  10,098.5 → 9,992.2, gross 10,630 unchanged) and `partiesChanged`
  (creator and platform nets move; sponsor/referrer untouched,
  nothing added or removed), while outcome, currency, totals,
  balanced flag and event count are unchanged and absent from the
  diff; identical reports diff to `{}`. `DemoResult` gains
  `reportAtHigherFee` and `reportDiff`; the demo fails fast if any
  pinned figure moves.
- Optional `expiresAt` expiry on the three signed snapshot envelopes
  (2026-11-13, backlog #1103): `Escrow`,
  `SettlementEventDedupe`, and `SettlementWebhookOutbox`
  `exportSignedSnapshot(secret, opts?)` accept `{ expiresAt }` (a
  canonical ISO-8601 UTC timestamp) or `{ maxAgeMs, now? }`; the
  timestamp is written into the envelope and covered by its MAC, so
  it cannot be extended without the secret.
  `restoreSignedSnapshot` rejects an expired envelope
  (`now > expiresAt` — restoring at exactly `expiresAt` still
  succeeds) after the MAC check and before any snapshot parsing,
  with `opts.now` injecting the clock (a millisecond timestamp for
  `Escrow`, the options' `now` clock function for the dedupe and the
  outbox). Envelopes without `expiresAt` never expire, exactly as
  before. Mirrors dataquest's `TaskLifecycle` / `PayoutEventDedupe` /
  `PayoutWebhookOutbox` envelopes (backlog #1076).
- `renderSettlementReportsSummary` plain-text batch-summary render
  (2026-11-13, backlog #1102): renders a `SettlementReportsSummary`
  as human-readable text for a log line or a terminal paste — title
  line, `Reports: N (errors: M)` counts line, four outcome rows in
  fixed order, four money lines, one row per party in canonical role
  order, one row per currency bucket in alphabetical order, a
  `balanced` line, and a units line, in that fixed order, mirroring
  dataquest's `renderTaskSettlements` (#1096) and the single-report
  `renderReport`. Money is spelled with exactly two decimals via
  `formatMinorUnits` (summary figures are cent-exact floats, converted
  to integer minor units, so the spelling matches the CSV exactly);
  a figure whose minor units leave the safe integer range throws
  fail-closed instead of printing a rounded-off amount. The units
  line states the honest limit in the output itself: top-level totals
  sum raw figures across currencies, so a mixed-currency batch must
  be read bucket by bucket. Display form only — no parser back; the
  CSV/JSON renderers stay the round-trippable text forms. The shared
  summary shape/consistency check runs first, so a malformed summary
  throws `cannot render settlement reports summary: …`. Pure, never
  mutates the summary. 15 tests in
  `test/settlementReportsSummaryText.test.ts`.

- `diffSettlementReportsSummaries` batch-summary diff (2026-11-13,
  backlog #1101): compares two `SettlementReportsSummary` values field
  by field and returns a `SettlementReportsSummaryDiff` carrying only
  the fields that moved (`{}` when identical), mirroring dataquest's
  `diffTaskSettlementsSummaries` (#1094) with the same `{ <field>Changed:
  { from, to } }` shape — counts exact, money at integer-cent
  precision, `outcomes` as one whole-record entry, parties aligned by
  role and currency buckets by code (a role or code on one side only is
  added/removed, never dropped). No identity guard: a summary carries
  no batch id, so diffing summaries of different batches is the
  caller's responsibility. Comparison, not validation — it never
  re-checks `totalRemaining`, bucket sums, or `balanced` against the
  totals. Pure, detached copies. 16 tests in
  `test/settlementReportsSummaryDiff.test.ts`.

- `summarizeSettlementReports` summary-overflow fail-fast (2026-11-13,
  backlog #1098): every money accumulation in the summary (top-level
  totals, per-currency buckets, per-party inflow/outflow) is checked
  after each addition, and every rounded figure is checked on its way
  out (including the party net, a subtraction that can overflow on
  opposite-signed extremes); any non-finite total throws
  `settlement reports summary computation overflowed: inputs too large`
  instead of silently returning `Infinity` totals. Single reports are
  never re-validated, only the sums are guarded, mirroring dataquest's
  `summarizeTaskSettlements` contract. 9 tests in
  `test/settlementReportsSummaryOverflow.test.ts`.

- Watchdog executors' optional `at` audit-timestamp pin (2026-11-13,
  backlog #1097): `ExpireOverdueEscrowsOptions` and
  `ActOnStaleEscrowsOptions` each gain `at?: Date | string`, validated
  with dataquest's `resolveWatchdogAt` bar (Date → `toISOString()`,
  string must be canonical ISO-8601, anything else throws
  `invalid at: …` fail-fast before any escrow is touched); omitted,
  the pin stays the screening `now` (the #552 semantic). The dry-run
  prediction checks the pin too, so a backdated `at` reports the same
  per-escrow error in both modes. `actOnStaleEscrows` hands the pin to
  the action as `context.at` (new exported `StaleEscrowActionContext`),
  so a dispatch-style action stamps its entries with the run's pinned
  instant instead of the wall clock. 12 tests in
  `test/watchdogAt.test.ts`.

- `formatMinorUnits` / `parseMinorUnits` exact amount-string helpers
  (2026-11-13, backlog #1095): `formatMinorUnits` renders integer
  cents as a bare two-decimal string (`1063000` → `"10630.00"`, no
  thousands separator, no currency symbol, `-0` formats as `"0.00"`);
  `parseMinorUnits` parses the strict grammar (optional minus, at
  most 2 decimal places, no separators or scientific notation) with
  `BigInt` arithmetic, so values past `Number.MAX_SAFE_INTEGER` throw
  instead of rounding, and the pair round-trips
  (`parseMinorUnits(formatMinorUnits(n)) === n`). Semantics mirror
  the dataquest sibling's helpers. 16 tests in
  `test/formatMinorUnits.test.ts` and `test/parseMinorUnits.test.ts`.

- `SettlementWebhookOutbox` capacity limit `maxEntries` (2026-11-12,
  backlog #1093): the failure ledger holds at most `maxEntries`
  pairs (default 10_000, mirroring `SettlementEventDedupe`);
  recording a failure for a new pair past the cap evicts
  dead-lettered pairs first (oldest `lastAt` first) and only then
  the oldest pending pair, while re-failing a tracked pair never
  evicts; `restore()` (and the signed restore through it) trims an
  over-capacity snapshot to the newest `maxEntries` pairs by
  `lastAt`. Non-positive-integer `maxEntries` is rejected in the
  constructor and at restore. 16 tests in
  `test/settlementWebhookOutboxMaxEntries.test.ts`.

- `diffSettlementReports` compares two settlement reports of the same
  escrow field by field (2026-11-12, backlog #1092): returns a
  `SettlementReportDiff` carrying only the moved fields (identical
  reports diff to `{}`); money compares at integer-cent precision,
  parties align by role with added/removed roles reported explicitly,
  and a `balanced` flip is its own entry; reports of different escrows
  throw, mirroring `diffEscrowSnapshots`. Exported from the package
  entry with `SettlementReportDiff`, `SettlementReportPartiesDiff`, and
  `SettlementReportPartyDiff`. 18 tests in
  `test/diffSettlementReports.test.ts`; mutation check (identity guard
  disabled in an isolated copy) turned the cross-escrow test red, then
  reverted.

- CSV/JSON wire forms for `SettlementReportsSummary` (2026-11-12,
  backlog #1085): `renderSettlementReportsSummaryCsv` /
  `parseSettlementReportsSummaryCsv` /
  `renderSettlementReportsSummaryJson` /
  `parseSettlementReportsSummaryJson` (all exported from the package
  entry). The CSV is a table with one `summary` row (batch totals),
  four `outcome` rows in fixed order, four `party` rows in canonical
  role order, and one `currency` row per `byCurrency` bucket in
  alphabetical order (the `UNSPECIFIED` bucket sorts as the literal
  string it is); money is the same cent value the JSON form carries
  as a number, spelled with exactly two decimals. The JSON writes the
  same eleven fields in canonical key order. Unlike the single-report
  CSV, which drops the deposit breakdown, the summary CSV carries the
  whole summary, so a parsed value is the full summary and re-renders
  byte-identically. Both parsers are strict and fail closed (exact
  header, canonical row order, canonical integers and two-decimal
  money, empty cells where a row owns nothing, and the full
  self-consistency identities: `total` is `reports + errors`,
  outcome counts sum to `reports`, party ledgers and currency
  buckets sum to the top-level totals including `totalRemaining`,
  and a `balanced: true` over disagreeing totals is rejected), and
  both renderers apply the same check before emitting text. BOM,
  CRLF, trailing blank lines, and RFC 4180 quoted fields parse as
  transport. Import is structural validation only, not a
  re-verification of the audit histories. 17 tests in
  `test/settlementReportsSummaryCsvJson.test.ts`.

- Dry-run rehearsal port for the settlement webhook outbox retry
  runner (2026-11-12, backlog #1088): `retrySettlementWebhookOutbox(
  outbox, deliverOne, { dryRun: true })` takes one pass over
  `outbox.pending()` and reports one `{ endpoint, eventId, wouldRetry:
  true }` entry per pending pair on the summary's new `wouldRetry`
  field, in `pending()` order — without calling `deliverOne`,
  recording anything, acknowledging anything, or sleeping. `wouldRetry`
  answers only "in the pending selection", never "would succeed". A
  pre-aborted signal reports `aborted: true` with an empty list, and
  invalid options (including a non-boolean `dryRun`) still fail fast
  before any delivery. Live summaries never carry `wouldRetry`. 11
  tests in `test/settlementWebhookOutboxRetryDryRun.test.ts`.

- Dry-run rehearsal port for `actOnStaleEscrows` (2026-11-12, backlog
  #1083): a trailing `ActOnStaleEscrowsOptions` (`{ dryRun?: boolean }`)
  lets an operator preview a stale-escrow sweep before running a real
  action over it. With `dryRun: true` the executor screens the same
  stale set, in the same order, but calls the action for none of them
  — no state change, no history append, no subscription notification —
  and returns one `{ escrow, acted: false, wouldAct: true }` result
  per selected escrow. `wouldAct` answers only "in the stale
  selection", never "would succeed": unlike `expireOverdueEscrows`,
  whose fixed EXPIRE action lets the dry run predict the outcome, the
  stale executor takes an arbitrary caller-supplied action, so an
  action that would throw (or dispatch an illegal edge) is simply
  never invoked and never reported as an error. The live run leaves
  `wouldAct` absent and keeps reporting via `acted`. Illegal `opts`
  (non-object, non-boolean `dryRun`) throw fail-fast before any
  screening or action, in the same wording as
  `expireOverdueEscrows`. 10 tests in
  `test/actOnStaleDryRun.test.ts`.

- `requireActor` gate now survives snapshots (2026-11-12, backlog
  #1078): `EscrowSnapshot` gains the optional `requireActor`
  field, written by `toJSON()` only when the gate is on, so a
  restored escrow keeps rejecting anonymous dispatches instead of
  silently losing the gate on restart. `fromJSON()` restores it
  unless an explicit `opts.requireActor` overrides it (either
  direction); a legacy snapshot without the field restores with
  the gate off, and a non-boolean field is rejected as
  `invalid snapshot: requireActor must be a boolean, …`.
  `diffEscrowSnapshots()` reports `actorGateChanged` on a true
  off->on or on->off flip (absent field and explicit `false` are
  the same gate-off state). Signed snapshots inherit the field
  automatically — flipping it inside an envelope fails the MAC
  check. A bare history still carries no gate, so `fromHistory`
  keeps the re-attach-via-options semantics. README, SECURITY.md,
  and the `EscrowOptions.requireActor` JSDoc now state the
  snapshot semantics instead of the old "never written" wording;
  the two `test/requireActor.test.ts` cases that pinned the old
  behavior now assert the new one. 12 tests in
  `test/requireActorSnapshot.test.ts`.

- Opt-in settlement-reference gate `EscrowOptions.requireSettlementRef`
  (2026-11-12, backlog #1075): `new Escrow(id, { requireSettlementRef: true })`
  makes `dispatch("RELEASE")` without a `settlementRef` throw
  `settlement reference required: RELEASE must carry a non-empty settlementRef when requireSettlementRef is enabled`
  and append nothing. The gate runs after the transition-legality, RBAC, and
  deposit-cap checks (after the `requireActor` gate) and before anything is
  appended, so a rejected RELEASE leaves no history residue and consumes no
  idempotency key — a retry with a reference and the same key still executes.
  It only constrains RELEASE; other events are unaffected, and the default
  (gate off) keeps a reference-free RELEASE legal. Non-boolean values throw
  `invalid option: requireSettlementRef …` at construction. Like `requireActor`,
  the switch is configuration, not audit data: it is never written into
  `toJSON()` snapshots, so a restored escrow re-enables it via
  `Escrow.fromJSON(snapshot, { requireSettlementRef: true })` or
  `Escrow.fromHistory(id, history, { requireSettlementRef: true })`. Requiring
  a reference cannot verify the external settlement happened — it only
  guarantees the audit trail names the transfer. 14 tests in
  `test/requireSettlementRef.test.ts`.

- RELEASE settlement references (2026-11-12, backlog #1072):
  `DispatchOptions.settlementRef` records a chain transaction hash,
  bank transfer reference, or payout batch id verbatim on the RELEASE
  audit entry, so finance ops can reconcile the release against the
  ledger without a second lookup. Accepted only on RELEASE (any other
  event throws before anything is appended and consumes no idempotency
  key); a ref must be a non-empty string no longer than
  `MAX_SETTLEMENT_REF_LENGTH` (256 characters, exported from the
  package entry) and is rejected outright when oversized, never
  truncated. A RELEASE without a ref stays legal, and no uniqueness is
  enforced — one ref may settle several escrows — mirroring the
  dataquest lifecycle's `payoutRef`. The ref is covered by the hash
  chain and survives `toJSON()`/`fromJSON()`, `fromHistory()`, and
  NDJSON round-trips; the snapshot/history parsers enforce the same
  bar. `escrowsBySettlementRef(escrows, ref)` lists every escrow
  whose RELEASE entry carries that exact ref (case-sensitive), and
  `escrowsByFilters()` gains the same `settlementRef` axis under its
  fail-closed key rule. 17 tests in `test/settlementRef.test.ts`.

- CLI demo caller-string-length-limits segment (2026-11-12, backlog
  #1069): `npm run demo` now closes with the five caller-supplied
  short-identifier caps the library enforces — dispatch `actor` (256),
  webhook `eventId` (256), escrow id (256), quorum approval `evidence`
  (32,768), dispatch `idempotencyKey` (256) — each shown refusing a
  one-over-the-cap value with its pinned error and zero residue, then
  accepting the exact at-cap value: the at-cap FUND (at-cap actor +
  at-cap key) lands and a replay with the same key is a no-op, the
  at-cap `eventId` builds a webhook over the main report that still
  verifies, and the at-cap evidence records exactly one approval. All
  five guards were already landed (#1056 actor, #1059 eventId, #1061
  escrow id, #1063 evidence, #1064 idempotencyKey); this item only
  makes them visible in the demo, with `DemoResult` fields and fixed
  fixtures (`DEMO_LIMITS_*`) so a guard wording drift fails the demo
  itself. 2 tests in `test/demo.test.ts`.

- `MAX_IDEMPOTENCY_KEY_LENGTH` cap on dispatch idempotency keys
  (2026-11-11, backlog #1064): `dispatch()`'s `opts.idempotencyKey`,
  constructor seeding (`idempotencyKeys`), and the snapshot parser
  reject a key longer than 256 characters (`invalid dispatch options:
  idempotencyKey must be at most 256 characters, got N` /
  `invalid option: idempotencyKeys entries must be at most 256
  characters, got N` / `invalid snapshot: idempotencyKeys entries
  must be at most 256 characters, got N`), so an oversized key can
  neither be consumed live nor smuggled in through a rehydrated
  snapshot; `Escrow.fromHistory` is covered through the constructor.
  The constant is exported from the package entry and shares its
  value with `MAX_ESCROW_ID_LENGTH` and the webhook
  `MAX_EVENT_ID_LENGTH`. Keys are rejected outright, never truncated
  (truncation would change which deliveries a key dedupes), and a
  rejected dispatch consumes no key. 10 tests in
  `test/idempotencyKeyLength.test.ts`.

- `MAX_EVIDENCE_LENGTH` cap on quorum approval `evidence`
  (2026-11-11, backlog #1063): `approve()`, `approveSigned()`, and
  the snapshot parser behind `restoreQuorum()` reject evidence
  longer than 32,768 characters (`quorum approval evidence must be
  at most 32768 characters, got N` / `invalid quorum snapshot:
  approvals[i]: evidence must be at most 32768 characters, got N`),
  reusing the same constant as the escrow history evidence cap, so
  an oversized reference can neither be recorded live nor smuggled
  in through a rehydrated snapshot. Signer ids are capped alongside
  at `MAX_ACTOR_LENGTH` (256) in `createQuorum`'s config validation
  (`quorum signer id must be at most 256 characters, got N`) —
  unlike `RolePolicy` names, which are uncapped configuration, a
  signer id is stamped verbatim onto every approval log entry and
  snapshot, so it is audit data. Both caps reject outright, never
  truncate. 11 tests in `test/maxQuorumEvidenceLength.test.ts`.

- `MAX_ESCROW_ID_LENGTH` cap on escrow ids (2026-11-11, backlog #1061):
  the constructor, the snapshot parser, and `Escrow.fromHistory`
  reject an id longer than 256 characters (`invalid escrow: id must
  be at most 256 characters, got N` / `invalid snapshot: id must be
  at most 256 characters, got N` / `invalid history: id must be at
  most 256 characters, got N`), so an oversized id can neither be
  created live nor smuggled in through a rehydrated snapshot or a
  bare history log. The default ids are short (`demo-cap`, 36-char
  UUIDs), so 256 leaves orders of magnitude of headroom; oversized
  ids are rejected, never truncated, because truncation would change
  which escrow a log belongs to. 10 tests in
  `test/maxEscrowIdLength.test.ts`.

- `MAX_EVENT_ID_LENGTH` cap on settlement webhook `eventId`s (2026-11-11, backlog #1059):
  `buildSettlementWebhook`, `SettlementEventDedupe.checkAndRecord`,
  and `SettlementWebhookOutbox.recordAttempt` reject an `eventId`
  longer than 256 characters (`cannot build settlement webhook:
  'eventId' must be at most 256 characters, got N` / `SettlementEventDedupe:
  eventId must be at most 256 characters, got N` /
  `SettlementWebhookOutbox: eventId must be at most 256 characters,
  got N`), and both snapshot restores reject an overlong entry the
  same way. The default `eventId` is a 36-character UUID, so 256
  leaves orders of magnitude of headroom; oversized ids are rejected,
  never truncated, because truncation would change the deduplication
  key. A batch `eventIdFactory` that returns an overlong id fails
  only that report (per-item isolation, later reports still build).
  12 tests in `test/maxEventIdLength.test.ts`.

- `MAX_ACTOR_LENGTH` cap on dispatch actor names (2026-11-11, backlog #1056):
  `dispatch()` and the snapshot/history parsers reject an `actor`
  longer than 256 characters (`invalid dispatch options: actor must
  be at most 256 characters, got N` / `invalid snapshot:
  history[i]: actor must be at most 256 characters, got N`), with
  no history residue and no idempotency-key consumption on a failed
  dispatch. An actor is a short person/service identifier, so 256
  leaves orders of magnitude of headroom; oversized actors are
  rejected, never truncated, and the length error is reported before
  the RBAC error on a gated escrow. `rolePolicy` names deliberately
  carry no cap (configuration, not audit data — a name longer than
  the cap can never match a legal dispatch anyway). 16 tests in
  `test/maxActorLength.test.ts` (mutation-checked: weakening the cap
  by one character fails 10 of them).

- `MAX_EVIDENCE_LENGTH` cap on VERIFY_PASS evidence (2026-11-11, backlog #1052):
  `dispatch("VERIFY_PASS")` and the snapshot/history parsers reject an
  `evidence` reference longer than 32,768 characters (`invalid dispatch:
  evidence must be at most 32768 characters, got N` / `invalid snapshot:
  history[i]: evidence must be at most 32768 characters, got N`), with
  no history residue and no idempotency-key consumption on a failed
  dispatch. The cap mirrors `MAX_NOTE_LENGTH` (same value, same two
  enforcement points); oversized references are rejected, never
  truncated, and a gated escrow reports the length error before the
  `requireVerifyEvidence` error. 15 tests in
  `test/maxEvidenceLength.test.ts` (mutation-checked: weakening both
  guards by one character fails 7 of them).

- `expireOverdueEscrows` opt-in `dryRun` (2026-11-11, backlog #1050):
  `expireOverdueEscrows(escrows, now, { dryRun: true })` screens the
  same overdue set in the same order but dispatches nothing — no state
  change, no history append, no subscription notification — and each
  result carries `wouldExpire` (true exactly when the live run would
  have expired that escrow) and, when false, the same-wording `error`
  the live run would have reported (no `EXPIRE` edge, backdated
  `now`, or a `rolePolicy` that does not admit `system`); `expired`
  is false throughout and `entry` is never present. The prediction
  replays dispatch's checks in dispatch's order (backward clock,
  transition-table edge legality, RBAC for the `system` actor) off the
  escrow's own history and snapshot policy. Illegal options throw
  fail-fast. 12 tests in `test/expireOverdueDryRun.test.ts`
  (mutation-checked: every failure mode is pinned against a twin
  escrow expired by the live run, byte-for-byte error wording).

- `escrowsByFilters` overdue axis (2026-11-11, backlog #1048):
  `EscrowsByFiltersOptions.overdue` (`true` keeps only past-deadline
  non-terminal escrows, `false` keeps the complement, omitted means no
  overdue filtering), reusing `isOverdue()`'s rule exactly (boundary
  `now >= deadline` inclusive, no-deadline and terminal escrows never
  overdue); the screening instant is the new optional third argument
  `now` (default: the real clock), validated fail-fast when the axis
  is present, and a non-boolean `overdue` value throws. 12 tests in
  `test/escrowsByFiltersOverdue.test.ts`.

- Outbox `lastError` length cap (2026-11-11, backlog #1043):
  `MAX_OUTBOX_ERROR_LENGTH` (1024 characters) and `truncateOutboxError`
  in `src/webhooks.ts`; `SettlementWebhookOutbox.recordAttempt()`
  truncates an oversized `error` at record time (prefix kept, ends
  with `…[truncated]`), so one oversized failure cannot bloat the
  ledger or the snapshot exported from it. Errors at or under the cap
  are stored verbatim; truncation touches neither the attempts count
  nor the dead-letter boundary. 8 tests in
  `test/outboxLastErrorCap.test.ts` (mutation-checked: removing the
  truncation fails 6 of them).

- Benchmark rows for the three signed-snapshot envelopes (2026-11-11,
  backlog #1040): `bench/bench.ts` measures `exportSignedSnapshot` /
  `restoreSignedSnapshot` on `SettlementEventDedupe`, `Escrow`, and
  `SettlementWebhookOutbox` over the fixtures the unsigned snapshot
  rows already pin — the dedupe's fixed 1,000-entry snapshot, the
  escrow's fixed BENCH-001 FUND -> RELEASED 4-entry chain, the
  outbox's fixed 1,000-pair ledger (700 pending, 300 dead-lettered)
  — with the restore rows running through the JSON round-tripped
  envelope on every iteration and per-iteration self-checks pinning
  the restored state exactly; each signed envelope's snapshot is
  pinned byte-identical to its unsigned snapshot, and a tampered
  envelope and a wrong secret are pinned to be rejected with the
  MAC-mismatch error outside the timed loop. Real run (2026-11-11,
  Node v24.22.1, AMD EPYC 9D25, second full run — the first full
  run the same day read dedupe export 1,896 / restore 828.5,
  escrow export 16,998 / restore 6,477, outbox export 368.3 /
  restore 231.3 under shared-host load; the table keeps the
  second run per the repo's two-run convention): dedupe export
  ~1,800 ops/sec, dedupe restore ~796, escrow export ~51,300,
  escrow restore ~8,900, outbox export ~313, outbox restore ~222. README
  Benchmarks table refreshed with these six rows only; the rest
  of the table keeps its earlier runs (see the table footnote).

- Benchmark rows for `SettlementWebhookOutbox` (2026-11-10,
  backlog #1038): `bench/bench.ts` measures the failure ledger's
  hot paths over a fixed outbox (`maxAttempts: 3`, injected fixed
  clock) — `recordAttempt` per fresh `(endpoint, eventId)` pair,
  the 3-failure dead-letter boundary, `pending()` / `deadLetter()`
  over a fixed 1,000-pair ledger (700 pending, 300 dead-lettered),
  `acknowledge` clearing a pending pair, `exportSnapshot`, and
  `restore` from the JSON round-tripped form — each with
  per-iteration self-checks pinning counts and dead-letter state
  exactly, and malformed snapshots pinned to be rejected by
  `restore` outside the timed loop. Real run (2026-11-10, Node
  v24.22.1, AMD EPYC 9D25): record ~1,350,808 ops/sec,
  dead-letter boundary ~480,216, lists ~16,411, acknowledge
  ~688,089, exportSnapshot ~12,582, restore ~2,859. README
  Benchmarks table refreshed with these six rows only; the rest
  of the table keeps its earlier runs (see the table footnote).

- Opt-in outbox retry runner `retrySettlementWebhookOutbox`
  (2026-11-10, backlog #1034): `retrySettlementWebhookOutbox(outbox,
  deliverOne, opts?)` re-delivers a `SettlementWebhookOutbox`'s
  pending pairs — a success acknowledges (clears) the pair, a
  failure records one more attempt toward the dead letter, and
  dead-lettered pairs are never re-delivered. `opts` carries
  `maxRounds` (default 1), `backoffMs` (default 1000, exponential
  between rounds, same schedule as the delivery backoff), opt-in
  `jitterMs`, `maxConcurrency` (default 1, serial; same bounded-pool
  semantics as the fan-out cap), `signal` (abort stops at round
  boundaries with earlier results kept), and injectable `sleepImpl` /
  `now` for deterministic tests. Returns `{ attempted,
  acknowledged, stillPending, deadLettered, aborted }`. A
  `deliverOne` that throws is recorded as a failed attempt; a
  non-boolean result is a caller bug and throws. The runner is
  in-process only and persists nothing — no durable queue (see
  README Limitations).

- Fan-out concurrency cap `maxConcurrency` for
  `deliverSettlementWebhookToMany` (2026-11-10, backlog #1032):
  `DeliverSettlementWebhookToManyOptions.maxConcurrency` is an
  opt-in positive integer bounding how many endpoint deliveries run
  at once — the fan-out becomes a bounded pool (a new endpoint
  starts only when one settles), so a 50-endpoint fan-out never
  opens 50 simultaneous connections. Unset, every endpoint starts
  at once, as before. Invalid values throw before any request, the
  same way as `maxEndpoints`; `overallDeadlineMs` keeps its
  meaning (the deadline still aborts every in-flight delivery, and
  an endpoint that has not started when the deadline fires is
  reported as a deadline failure with 0 attempts and no request
  made). Results stay in endpoint order, and `delivered`/`failed`
  count exactly what happened, either way.

### Changed

- `tsconfig.json` enables `exactOptionalPropertyTypes` (2026-11-10,
  backlog #1036; mirrors the rfc9421-signing-demo pilot, #1021):
  optional config properties (`EscrowOptions`, `DispatchOptions`,
  `EscrowsByFiltersOptions`, `BuildWebhookOptions`,
  `DeliverWebhookOptions`, `SettlementWebhookOutboxOptions`) no longer
  accept an explicit `undefined` assignment — omitting the field is
  the only way to take the default. Data shapes that genuinely carry
  `undefined` at runtime keep accepting it
  (`EscrowHistoryEntry.note`/`amount`, `EscrowSnapshot.deadline`,
  `SettlementInputs`/`PartialSettlementInputs`/`PartialReleasesInputs`
  `referralCredits`, `SettlementWebhookOutboxAttempt.at`,
  `SettlementReport.releasePath`). Internal forwarding omits unset
  values via conditional spread instead of passing `undefined`
  through. This is a small type-level breaking change: no runtime
  behavior changes. New `test/exactOptionalPropertyTypes.test.ts`
  pins both sides with `@ts-expect-error` cases plus one runtime case.

### Fixed

- `buildSettlementReport` now validates the report identity
  (2026-11-12, backlog #1091): the build path accepted any `escrowId`
  — empty or longer than the 256 characters the escrow constructor
  (#1061), the CSV/JSON parsers, and `reconcileSettlements` (#1067) all
  enforce — so the library could mint a report it could not itself
  parse or reconcile. An empty or overlong id now throws `cannot build
  settlement report: escrowId must be a non-empty string` /
  `… must be at most 256 characters, got N` before the currency check,
  the chain check, or any money math runs; the batch wrapper records
  that failure per escrow instead of aborting the batch. The history
  helpers `depositAmountFromHistory` / `releasedAmountFromHistory`
  validate an explicitly passed label the same way (`cannot read
  settlement amount: …`); the default `"escrow"` label is unchanged —
  it is only an error-message label, not a report identity. 11 tests in
  `test/settlementReportEscrowId.test.ts`; mutation check (cap +1000)
  turned the three rejection tests red, then reverted.

- `dispatchArbitration` now names the quorum suffix when the merged note
  overflows (2026-11-12, backlog #1081): the arbitration entry appends
  ` [quorum n/m [signers]]` to the caller's note before dispatching, so a
  note that fits `MAX_NOTE_LENGTH` (32,768) on its own could overflow
  once the library-appended suffix was added — and the dispatch's generic
  `invalid dispatch: note must be at most 32768 characters` error then
  blamed the caller's note for the library's own suffix. The merged
  length is now checked inside `dispatchArbitration` — after the quorum
  gate, before any dispatch — and an overflow throws
  `arbitration note too long: caller note N chars plus quorum suffix M
  chars exceeds MAX_NOTE_LENGTH 32768`, leaving the escrow untouched so
  the caller can shorten the note and retry. 8 tests in
  `test/arbitrationNoteLength.test.ts`; the `test/maxNoteLength.test.ts`
  arbitration case now asserts the new message.

- `reconcileSettlements` escrowId length aligned with `MAX_ESCROW_ID_LENGTH`
  (2026-11-12, backlog #1067): the reconcile entry rejected only empty or
  non-string ids, so an id longer than the 256 characters the library can
  ever mint (#1061 caps escrow ids at `MAX_ESCROW_ID_LENGTH`) sailed
  through pairing even though no `Escrow` can carry it. Report and ledger
  ids are now both refused at the same value (`invalid reconcileSettlements:
  report/ledger escrowId must be at most 256 characters, got N`), thrown
  before either lookup map is consulted, so no partial pairing survives.
  The same cap now applies to the report-shape faces that feed
  reconciliation — the CSV parser (`cannot parse settlement report CSV:
  escrowId must be at most 256 characters, got N`) and the shared shape
  check behind `renderReportJson` / `parseSettlementReportJson` — so a
  hand-built document carrying an overlong id is refused at import, not
  only at reconciliation. Deliberately unchanged: `depositAmountFromHistory`
  and `buildSettlementReport` take `escrowId` only as an error-message
  label / caller-supplied report identity and perform no identity
  validation at all (not even non-empty), so capping length there without
  the shape check would be an inconsistent half-measure; that belongs in
  its own item. 8 tests in `test/reconcileEscrowIdLength.test.ts`.

- Note-less dispatches broke signed-snapshot export (2026-11-11,
  found while benchmarking backlog #1040): `dispatch` wrote an
  explicit `note: undefined` key on every history entry without a
  note, and the signed-snapshot canonicalizer rightly refuses
  non-JSON values, so `exportSignedSnapshot` threw for any escrow
  with a note-less dispatch — the ordinary shape. `dispatch` now
  omits the `note` key entirely when absent; key presence is not
  part of the hash input (`canonicalHistoryEntry` only includes
  `note` when defined), so no hash changes. Covered by a regression
  test exporting and restoring a signed snapshot over a note-less
  FUND -> RELEASED chain, including dispatching after restore.

- Deadline test margin in `webhookFanoutLimits.test.ts` and the demo
  fan-out segment in `src/demo.ts` (2026-11-10, backlog #1032):
  both used a 100ms `overallDeadlineMs`, but a loopback fetch on a
  loaded machine routinely takes 100-300ms to start (measured
  2026-11-10: 212ms for a warmed fetch), so the fast endpoint was
  aborted by the deadline itself and the tests failed on unmodified
  HEAD (`webhookFanoutLimits` 7/8, demo 137/138 in isolation). The
  deadline is now 1000ms in both places; each still proves the same
  behaviour (hanging endpoint aborted by the deadline, completed
  results kept, `deadlineExceeded: true`). The sibling 100ms test
  (per-endpoint signal override, hanging endpoint only) needs no
  fast endpoint and is unchanged.

- HMAC-signed snapshot envelopes for `SettlementWebhookOutbox`
  (2026-11-10, backlog #1030): `exportSignedSnapshot(secret)` wraps
  the unsigned snapshot in `{ v: 1, snapshot, mac }` (HMAC-SHA256
  over the canonical JSON of the snapshot, same envelope shape and
  canonical form as the #1010 dedupe envelope), and
  `restoreSignedSnapshot(envelope, secret, opts)` (alias
  `fromSignedSnapshot`) verifies the MAC in constant time before
  any snapshot parsing — a rewritten persisted file (a lowered
  `attempts` count resurrecting a dead letter, an inflated one
  killing retries, a forged `lastError`/`lastAt` or
  `(endpoint, eventId)` key) now fails closed at restore instead of
  silently rewriting the failure ledger. The secret is never
  written into the envelope, the two snapshot forms never accept
  each other, and the unsigned path is unchanged.

- Integer-cents fee API `calculateDepositCents` (2026-11-10, backlog
  #1029): the same deposit formula as `calculateDeposit`, but every
  money field is a whole number of cents in and out
  (`creatorPoolCents` / `baseFeeCents` / `loyaltyDiscountCents` /
  `oracleFeeCents`, `complexityMultiplier` unchanged), so callers that
  already keep money as integer cents never round-trip through float
  dollars. The multiplier is applied once and rounded a single time,
  half-up, to the nearest cent, so the two APIs agree to the cent on
  the same inputs; the golden vector is 1,063,000 cents. Non-integer,
  negative, or non-finite cent inputs fail fast, as do a non-positive
  multiplier, a negative deposit, and an overflowing computation (same
  error messages as the dollar version). `calculateDeposit` is
  unchanged; the cents API is the recommended path for new callers.

- `PARTIAL_RELEASE` milestone partial-release event (2026-11-10, backlog
  #1028): `dispatch("PARTIAL_RELEASE", note, amount)` pays out one
  tranche while the escrow stays `FUNDED` — legal from `FUNDED`
  (self-loop) and from `MILESTONE_SUBMITTED` (back to `FUNDED`), so
  milestone-based staged payouts are auditable tranche by tranche
  instead of living only in the pure settlement helpers. The amount is
  mandatory, must be greater than zero and no larger than the
  still-locked balance (FUND total minus released total, cent-rounded),
  and is refused with no history residue otherwise; releasing exactly
  the remaining balance is legal and still records `PARTIAL_RELEASE`,
  never a silent full `RELEASE`. New `releasedAmountFromHistory`
  (exported from the package entry) sums the paid-out tranches (0 with
  no releases, throws on an amountless `PARTIAL_RELEASE` entry), and
  the `maxDeposit` cap is now judged on the net locked balance, so a
  release frees room for a later top-up. The transition table grows
  from 14 to 16 edges (snapshot, diagram, demo and bench fixtures
  updated); 16 new `test/partialRelease.test.ts` cases cover both legal
  states, cumulative releases, the exact-balance edge, all four illegal
  amounts, missing amount, illegal states, snapshot/fromHistory
  round-trips, idempotency, the net-locked cap, cent rounding, and the
  updated amount error message.
- CLI demo webhook-outbox closing segment (2026-11-10, backlog
  #1024): `src/demo.ts` now ends on a `SettlementWebhookOutbox`
  segment — the main escrow's signed webhook is delivered to the
  billing endpoint through a scripted `fetchImpl` answering 500
  three times (`retries: 0`, one recorded attempt each), so the
  pair reads pending at attempts 2 after two failures and
  dead-letters at the `maxAttempts: 3` cap after the third, and a
  second event fails once then delivers 200 so its success clears
  its own pair (ledger ends pending 0, dead letter 1). Two new
  `test/demo.test.ts` cases pin the ledger state at each stage and
  the printed lines byte-identically across two runs; the
  snapshot-comparison tests now bound their slice at the outbox
  header.
- Settlement webhook delivery-failure ledger `SettlementWebhookOutbox`
  (2026-11-10, backlog #1019): an in-memory outbox keyed by
  `(endpoint, eventId)` — `recordAttempt({ endpoint, eventId, ok,
  status?, error?, at? })` counts consecutive failures (default
  `maxAttempts: 3`, constructor-validated), `pending()` lists pairs
  still worth a retry, `deadLetter()` lists pairs that exhausted
  their retries, and a success (`ok: true`, or `acknowledge()`)
  clears the pair so a later failure counts from 1 again. Unsigned
  `exportSnapshot()` / `restore()` (alias `fromSnapshot`) carry the
  ledger across a restart of the same process, with the same strict
  validation and trusted-configuration posture as the dedupe's
  unsigned snapshot. The outbox records only — it never retries, and
  `deliverSettlementWebhook` / `deliverSettlementWebhookToMany` are
  unchanged.
- HMAC-signed snapshot envelopes for `SettlementEventDedupe`
  (2026-11-09, backlog #1010): `exportSignedSnapshot(secret)` wraps
  the unsigned snapshot in `{ v: 1, snapshot, mac }` (HMAC-SHA256
  over the canonical JSON of the snapshot, same envelope shape and
  canonical form as the sibling rfc9421 `ReplayCache` signed
  snapshot), and `restoreSignedSnapshot(envelope, secret, opts)`
  (alias `fromSignedSnapshot`) verifies the MAC in constant time
  before any snapshot parsing — a rewritten persisted file (a
  deleted consumed `eventId`, an injected forged one, a shifted
  `seenAtMs`) now fails closed at startup instead of silently
  reopening the double-settlement window or discarding a
  legitimate settlement. The secret is never written into the
  envelope, the two snapshot forms never accept each other, and
  the unsigned path is unchanged.
- HMAC-signed snapshot envelopes for `Escrow`
  (2026-11-10, backlog #1017): `exportSignedSnapshot(secret)` wraps
  the whole `EscrowSnapshot` in `{ v: 1, snapshot, mac }`
  (HMAC-SHA256 over the canonical JSON of the snapshot, same
  envelope shape and canonical form as the #1010 dedupe envelope),
  and `restoreSignedSnapshot(envelope, secret, opts)` (alias
  `fromSignedSnapshot`) verifies the MAC in constant time before
  any snapshot parsing — closing the gap the hash chain leaves
  open (it covers history entries only): a rewritten persisted
  file that pushes a deadline back, loosens a `rolePolicy`, clears
  consumed idempotency keys, or lifts a deposit cap now fails
  closed at restore instead of silently applying. `opts.auditKey`
  is handed through to `fromJSON`, so a keyed chain still needs
  its own key on restore; the envelope secret need not equal the
  audit key. The secret is never written into the envelope, the
  two snapshot forms never accept each other, and the unsigned
  path is unchanged.
- Benchmark rows for the combined filter and settlement aging
  (2026-11-09, backlog #1007): `npm run bench` now measures
  `escrowsByFilters` over the same fixed 60-escrow batch the
  single-axis rows screen ({ state: "DISPUTED", actor: "carol",
  event: "DISPUTE" } pins 6 ids on every iteration) and
  `settlementAging` over a fixed 10-escrow batch at the fixed
  2026-03-09T09:00:00.000Z now (3 under 7 days, 3 in 7–30 days,
  2 over 30 days, 2 never funded, bucket contents pinned on every
  iteration). The backlog's literal FUNDED + DISPUTE combo is
  pinned to [] outside the timed loop: a DISPUTE always moves an
  escrow out of FUNDED, so that slice is empty by construction.
- CLI demo shows the combined filter and settlement aging together
  (2026-11-09, backlog #1003): one new segment drives four fixed
  escrows through `escrowsByFilters` ({ state: "DISPUTED", actor:
  "sponsor", event: "DISPUTE" } selects DEMO-AGING-01 alone) and
  `settlementAging` at the fixed 2026-03-09T09:00:00.000Z now
  (DEMO-AGING-03 at 4 days under 7 days, DEMO-AGING-02 at 12 days
  in 7–30 days, DEMO-AGING-01 at 36 days over 30 days,
  DEMO-AGING-04 unknown as never funded), printing the oldest
  unsettled funds — DEMO-AGING-01 at 36 days — so finance ops
  chase the over-30-day bucket first. The segment notes that
  "FUNDED and ever disputed" is empty by construction, since
  DISPUTE moves an escrow out of FUNDED.
- Standalone `isTerminal(state)` pure function (2026-11-09, backlog
  #995): exported from the package entry, it answers whether an
  `EscrowState` is terminal (`RELEASED` / `REFUNDED` / `EXPIRED`)
  without instantiating an escrow — for batch screening and
  transition-table checks, mirroring the dataquest lifecycle's
  `isTerminal(state)`. Unknown states fail closed with
  `invalid isTerminal: unknown state "…"`. `Escrow.isTerminal` now
  delegates to it, so the getter and the function share one terminal
  set and can never drift apart.
- Arbitration audit note now names the counted approvers (2026-11-09, backlog
  #994): `dispatchArbitration` records `quorum <counted>/<threshold> [signer, …]`
  in the audit note, with the list taken from `quorum.approvals()` — counted
  approvals only, deduplicated, in approval-time order, expired approvals
  excluded — so the append-only history alone proves who approved, not just
  how many. The caller's own note is still kept in front. Existing pinned
  notes (tests, demo, bench self-checks) updated to the new shape.
- Settlement funding aging `settlementAging()` (2026-11-09, backlog
  #992): `settlementAging(escrows, now?)` buckets every funded,
  non-terminal escrow by whole days since its most recent `FUND`
  entry — `under7Days` / `days7To30` / `over30Days`, with exactly 7
  days in `days7To30` and exactly 30 in `over30Days` (a top-up
  re-ages the escrow); terminal escrows never appear, and a
  non-terminal escrow with no `FUND` entry lands in `unknown`
  instead of being silently dropped. Mirrors the dataquest
  lifecycle's `payoutAging`; pure, invalid `now` fails fast.
- Combined batch filter `escrowsByFilters()` (2026-11-08, backlog
  #991): `escrowsByFilters(escrows, { state?, actor?, event? })`
  returns the escrows matching every condition given, in input order,
  in a single pass — the patrol query "escrows alice touched that are
  currently DISPUTED after a dispute" without chaining the
  single-axis selectors and intersecting the results. Each condition
  uses its single-axis selector's validation and matching rule
  (unknown state/event and empty/non-string actor fail fast), an
  empty condition object returns every escrow, and the result holds
  the same escrow objects (pure, no mutation or dispatch). One
  honest limit is documented: a DISPUTE always moves an escrow out
  of FUNDED, so "FUNDED and ever disputed" is empty by construction.
- Quorum signature-verified approvals `approveSigned()` (2026-11-08,
  backlog #987): `QuorumConfig.signerPublicKeys` registers Ed25519
  public keys per signer (non-Ed25519/private keys, non-KeyObject
  values, and keys for unknown signers are rejected at construction);
  `approveSigned(signerId, signature)` verifies the signature over
  the canonical statement `escrow-quorum:approve:<signerId>` (see the
  exported `approvalStatement()` helper), marks the log entry
  `verified: true`, and throws without recording anything on failure.
  A valid signature upgrades a counted unverified approval in place
  (same timestamp and evidence); an expired one appends a fresh
  verified entry. Verified and unverified approvals count identically;
  snapshots carry the recorded flags (and never the keys), and
  restoring one does not re-verify signatures. Plain `approve()` is
  unchanged and still records unverified caller-trust claims.
- CSV export carries the settlement `currency` (2026-11-08,
  backlog #984): `renderReportCsv` gains a `currency` column on every
  row (header `escrowId,outcome,currency,role,inflow,outflow,net`),
  empty when the report was built without a currency so a
  currency-less export keeps the same 7-column shape; the paired
  `parseSettlementReportCsv` reads it back (same code on every row,
  non-empty codes shape-checked as ISO 4217, absent from the parsed
  value when the column is empty) and re-renders byte-identically.
  A bad currency is still rejected at report build time, and the
  renderer's shared shape check now rejects one on hand-built reports
  too. 10 new tests in `test/settlementReportCsvCurrency.test.ts`
  (USD/EUR columns, empty-column shape, both round-trips, lowercase
  and four-letter codes rejected, cross-row mismatch rejected,
  render-time and build-time rejection); test count 1440 → 1450.
- Benchmark adds a `settlePartialReleases` row (2026-11-08,
  backlog #981): the batch settler now has a measured baseline —
  4 fixed batches (the golden 10630 in one batch [4252, 6378] at
  500 bps, a mid-size 2000 batch with 25 referral credits, a large
  1000000 batch at 250 bps with 1250.25 credits, and a 10-at-125-bps
  rounding edge), ~453,228 ops/sec on the 2026-11-08 run, with
  per-tranche fee/net/remaining and batch totals checked against
  hand-computed expectations on every iteration, the golden batch's
  tranches re-checked against the single `settlePartialRelease`
  helper and its totals against the single-release split, and the
  [600, 600]-against-1000 over-pay pinned to the exact cumulative
  error. No new unit tests (bench-only change); test count unchanged
  at 1440.
- CLI demo shows the `settlePartialReleases` cumulative guard (2026-11-08,
  backlog #978): the same golden deposit settles in one batch [4252, 6378]
  with per-tranche fees 212.6 + 318.9 and nets 4039.4 + 6059.1 summing back
  to the single-release split, and the guard half refuses [600, 600]
  against a gross of 1000 as a whole with the cumulative figures in the
  error, leaving DEMO-ESC-036 FUNDED with only its FUND entry. 2 new tests
  in `test/demo.test.ts` (batch shape + guard, batch determinism); the
  partial-release determinism slice now ends at the batch header. Test
  count 1438 → 1440.
- `settlePartialReleases` cumulative partial-release guard (2026-11-08,
  backlog #972): settling a list of releases against one locked gross
  in a single call returns the per-tranche ledger plus totals, and the
  cumulative released amount is checked against the gross before each
  tranche settles — two individually-legal releases (600 then 600
  against a gross of 1000) can no longer over-pay in total. Each
  tranche still settles through `settlePartialRelease`, so fee and net
  semantics cannot drift; batch referral credits land on the first
  tranche only and credits with no releases throw instead of being
  silently dropped. 12 new tests; test count 1426 → 1438.
- CLI demo batch summary prints the still-locked remainder (2026-11-07,
  backlog #968): both `summary totals` lines (the day-end batch and the
  keyed-audit batch) now read `…, remaining <totalRemaining>` alongside
  deposit/inflow/outflow, so each batch shows how much money is still
  locked without a second call. Both demo batches read `remaining 0` —
  all of their successful reports are fully settled (full release +
  full refund in the first batch, two full releases in the keyed batch),
  and only a partially-released report carries a remainder (the demo's
  partial-release segment shows 6,378). The batch-summary tests pin
  `totalRemaining` 0 for both batches; README demo section updated,
  test count unchanged (assertions added to existing tests).
- `DeliverWebhookOptions.fetchImpl` injection (2026-11-07, backlog
  #962): delivery can run on an injected `(url: string, init) =>
  Promise<Response>` instead of the global `fetch` — a stub in
  tests (no network at all) or a custom transport (proxy, mTLS,
  record/replay) in production. The per-attempt timeout and external
  signal are still wired into `init.signal`, so the implementation
  must honor it like the global `fetch`. A non-function value is a
  configuration error thrown before any request. Fan-out shares the
  call-level `fetchImpl` and lets one endpoint override it with its
  own. 11 new tests in
  `test/deliverSettlementWebhookFetchImpl.test.ts`; README delivery
  section updated.
- `diffEscrowSnapshots` gains an `idempotencyKeysChanged` dimension
  (2026-11-07, backlog #959): the consumed-key set is now compared
  order-insensitively between two snapshots — a key consumed, or a
  key dropped on restore, shows up in the diff instead of silently
  vanishing. A snapshot without the field (legacy, or no key
  consumed yet) compares as the empty set, so "no field" and an
  empty array are the same state, and duplicate entries in a stored
  list do not count as a change. Only the schema version `v` stays
  unreported. 11 new tests in
  `test/diffEscrowSnapshotsIdempotencyKeys.test.ts`; README snapshot
  section and test count updated.
- `summarizeSettlementReports` gains `totalRemaining` (2026-11-07,
  backlog #953): the sum of each successful report's `remaining`
  (reports without one — a full release, refund, or expiry —
  contribute 0), at the top level and per currency bucket in
  `byCurrency`. A batch of partially-released escrows now shows how
  much money is still locked (golden slice: 10,630 deposit, 4,252
  released, `totalRemaining` 6,378) instead of forcing the caller to
  add remainders by hand. Read the still-locked remainder from
  `totalRemaining`, not from `totalDeposit - totalOutflow`: a partial
  report's ledger runs over the full deposit, so that difference is 0
  even while money is still locked. Error entries stay excluded, and
  an empty batch reads 0. 10 new tests in
  `test/settlementReportsSummaryRemaining.test.ts`; README
  reconciliation, currency, and partial-release sections and test
  count updated.
- CLI demo shows the partial-release settlement report (2026-11-07,
  backlog #945): after the two-tranche `settlePartialRelease`
  segment, a still-`FUNDED` escrow (DEMO-ESC-035) on the golden
  deposit is reported through `buildSettlementReport` with
  `partialRelease: { released: 4252, proFeeBps: 500 }` — outcome
  `"partially-released"`, `remaining` 6,378, the slice settled per
  `settlePartialRelease` (proFee 212.60, net 4,039.40), the ledger
  kept over the full deposit (sponsor inflow 6,378 / outflow
  10,630, creator inflow 4,039.40, platform inflow 212.60),
  totals 10,630 / 10,630, balanced. The demo pins every figure
  fail-fast (the report's slice must equal the pure function's
  first tranche exactly) and the escrow stays FUNDED. 2 new tests
  in `test/demo.test.ts`; README demo walkthrough and test count
  updated.
- Opt-in audit-attribution gate `EscrowOptions.requireActor` (2026-11-07,
  backlog #941): when `true`, every `dispatch()` without an `actor`
  throws `actor required: dispatch must carry a non-empty actor when
  requireActor is enabled` and appends nothing. The gate runs after the
  transition-legality, RBAC, and deposit-cap checks and before anything
  is appended or any idempotency key is consumed, so a rejected dispatch
  leaves no trace and a retry with an actor and the same key still
  executes; a listed event without an actor reports the RBAC error
  first. It complements `rolePolicy`, which only constrains the events
  it lists, while `requireActor` constrains all of them. Non-boolean
  values throw `invalid option: requireActor …` at construction. Like
  the audit key, the switch is configuration, not audit data: it is
  never written into `toJSON()` snapshots and must be re-enabled via
  `Escrow.fromJSON(snapshot, { requireActor: true })` or
  `Escrow.fromHistory(id, history, { requireActor: true })`. Requiring
  an actor cannot verify who the actor really is; it only guarantees
  the audit trail names one. 11 new tests in
  `test/requireActor.test.ts`; README and SECURITY.md document the
  gate and its check order.
- Settlement report supports partial releases (2026-11-06, backlog #934):
  `buildSettlementReport` accepts `partialRelease: { released, proFeeBps,
  referralCredits? }` for a still-`FUNDED` escrow and returns outcome
  `"partially-released"`, with the slice settled per `settlePartialRelease`
  (gross = the locked deposit, fee on the released amount only) and the
  remainder still locked: creator gets the slice net, platform the slice
  pro fee, referrer the credits, and the sponsor's row carries the
  `remaining` balance as still held, so the report still balances over
  the full deposit (also exposed as top-level `remaining` plus the full
  `partialSettlement`). With `released` equal to the deposit the ledger
  is identical to the full-release report's. `partialRelease` with a
  terminal state throws, a FUNDED escrow without it keeps the old
  "no settlement has happened yet" error, and a tampered history still
  reports the broken chain first. The batch wrapper inherits the
  outcome, `summarizeSettlementReports` counts it under
  `outcomes["partially-released"]`, the webhook payload carries the new
  outcome verbatim, and the JSON/CSV round-trips carry it. README
  gains a partial-release paragraph; 12 new tests in
  `test/partialReleaseReport.test.ts` (golden slice 4252/10630 at
  500 bps cross-checked against `settlePartialRelease`, full-release
  ledger equality at released = gross, over-deposit and terminal-state
  rejections, unchanged FUNDED error, tampered-history chain break,
  batch + summary counting, JSON/CSV round-trips, rendered text).
- `escrowsByEvent` benchmark row (2026-11-06, backlog #932):
  `bench/bench.ts` gains a `benchEscrowsByEvent` row over the same
  fixed mixed batch of 60 escrows as the state / actor rows (12
  FUNDED by alice with a bob top-up, 10 FUNDED by bob, 8
  MILESTONE_SUBMITTED, 8 VERIFIED, 6 RELEASED, 6 DISPUTED, 5
  CREATED with no history, 5 EXPIRED with an actor-less EXPIRE),
  each timed iteration screening for DISPUTE and pinning the
  hand-counted hit list of 6 ids; the FUND (55 ids, top-up group
  matching once) and EXPIRE (5 ids) slices and the unknown-event
  and state-name-as-event fail-fast shapes are pinned once outside
  the timed loop. Measured this run: `escrowsByEvent` ~7,971
  ops/sec (125.45 µs/op). README Benchmarks gains the row plus a
  prose paragraph; the rest of the table stays on the 2026-11-04 /
  2026-11-05 runs because this run's other rows came in mixed
  under shared-host load and a full refresh would misreport
  changes that are load noise, not code changes (same call as
  #902 / #930).
- Next-deadline benchmark row (2026-11-06, backlog #930):
  `bench/bench.ts` gains a `nextEscrowDeadline` row over a fixed mixed
  batch of 10 escrows (future deadlines, a tie for the earliest, an
  overdue deadline, one due exactly now, and an absent deadline;
  terminal RELEASED / EXPIRED escrows carrying earlier deadlines; a
  non-terminal DISPUTED member), each timed iteration pinned against
  the hand-counted winner (BENCH-NEXT-02 at
  2026-06-03T00:00:00.000Z), with the invalid-`now` fail-fast shape
  and the empty batch and an all-excluded batch returning undefined
  pinned once outside the timed loop. Measured this run:
  `nextEscrowDeadline` ~316,600 ops/sec (3.16 µs/op). README
  Benchmarks gains the row plus a prose paragraph; the rest of the
  table stays on the 2026-11-04 / 2026-11-05 runs because this run's
  other rows came in mixed under shared-host load and a full refresh
  would misreport changes that are load noise, not code changes
  (same call as #902).
- `Escrow.fromHistory` accepts `idempotencyKeys` for re-attachment (2026-11-06, backlog #924):
  `EscrowOptions` gains `idempotencyKeys?: string[]`, validated strictly
  at construction (`invalid option: idempotencyKeys …` on a non-array or
  non-empty-string entry, duplicates deduped) and seeded into the
  consumed-key set, so `Escrow.fromHistory(id, history, { idempotencyKeys })`
  rebuilds with the keys already consumed and a replayed dispatch stays a
  no-op — closing the asymmetry with the dataquest lifecycle, which already
  had the same option. A bare history still carries no keys, so omitting
  the option keeps the old empty-key-set behavior. `Escrow.fromJSON`
  unions an explicit `opts.idempotencyKeys` with the snapshot's keys
  instead of overriding them, so neither source can silently un-consume
  a key. `test/fromHistoryIdempotencyKeys.test.ts` gains 10 tests
  (re-attached replay no-op, fresh key executes, failed dispatch consumes
  no key, invalid shapes throw, dedupe, `toJSON()` round-trip, legacy
  no-key behavior, caller-array mutation isolation, `fromJSON` union,
  empty history plus seeded keys); README test counts 1320 -> 1330 in
  both places.
- Per-currency settlement summary breakdown (2026-11-06, backlog #921):
  `summarizeSettlementReports` now also returns `byCurrency`, a
  per-currency breakdown of the money figures keyed by each report's
  ISO 4217 code (reports built without a currency land in the
  `UNSPECIFIED` bucket, exported as `UNSPECIFIED_SETTLEMENT_CURRENCY`).
  Each bucket sums only its own currency's reports, so a mixed-currency
  batch can be read bucket by bucket as single-currency money; the
  top-level totals are kept unchanged for backward compatibility and
  still sum raw figures across currencies. `test/settlementReportsSummaryCurrency.test.ts`
  gains 10 tests (single-currency equality with the top-level totals,
  USD/EUR and three-currency splits, UNSPECIFIED bucket isolation,
  error-entry exclusion, empty and all-error batches, per-bucket
  reproduction of the underlying reports, per-bucket cent precision,
  input immutability); README test counts 1310 -> 1320 in both places.
- Snapshot persistence of `maxDeposit` / `requireVerifyEvidence` (2026-11-06, backlog #918):
  `toJSON()` writes `maxDeposit` when a cap is set and
  `requireVerifyEvidence: true` when the gate is on, so a restored
  escrow keeps enforcing both guardrails instead of silently losing
  them; a legacy snapshot without the fields restores uncapped with
  the gate off, and an explicit `fromJSON` opt overrides either
  value entirely (an explicit `undefined` counts as omitted, and
  invalid opts such as `null` still reach the constructor's own
  rejection instead of being masked by the merge). The parser
  strictly validates both fields (a tampered cap or gate is
  rejected, never silently dropped), `diffEscrowSnapshots` gains
  `depositCapChanged` / `evidenceGateChanged` dimensions, and the
  audit key stays the deliberate exception — never written into a
  snapshot. `test/snapshotDepositCap.test.ts` gains 14 tests
  (round-trips, legacy shape, tamper rejection, restored
  enforcement, opts override, diff dimensions, key exclusion);
  the three pre-existing tests that pinned the old lossy contract
  are updated to the new one. README test counts 1296 -> 1310 in
  both places.
- From-history settlement report consistency (2026-11-05, backlog #912):
  `test/fromHistorySettlementReport.test.ts` gains 9 tests closing the
  loop between event-sourcing replay (`Escrow.fromHistory`) and
  settlement reporting (`buildSettlementReport`): a replayed RELEASED
  report is field-for-field identical to the live one (golden deposit
  10,630, 5% pro fee, 531.50 / 10,098.50 split), as are the REFUNDED,
  top-up (two FUNDs, 10,000 + 630, deposit corroborated by
  `depositAmountFromHistory` on both histories), referral-credit
  (200 to the referrer, creator net 9,898.50), and arbitration-release
  paths; a VERIFIED history replayed and then RELEASEd on the replayed
  escrow reports exactly like the live escrow driven the whole way;
  a keyed history replays identically with the same audit key while
  a missing or wrong key fails closed before any report; a rewritten
  FUND amount, a deleted entry, and a reordered entry each fail at
  `fromHistory` itself, so no report can be produced from tampered
  evidence. README test counts 1280 -> 1289 in both places.
- Partial-release benchmark row (2026-11-05, backlog #908):
  `bench/bench.ts` gains a `settlePartialRelease` row over 4
  fixed inputs — the golden deposit 10,630 split in two
  tranches (4,252 of 10,630, then the remaining 6,378 in full,
  both at 500 bps), a mid-size 500-of-2,000 release with 25
  referral credits, and a 10-at-125-bps half-cent rounding edge —
  each checked against hand-computed proFee / net / remaining
  expectations on every iteration, with the two tranches' fees
  (212.60 + 318.90) summing to the single-release fee 531.50 and
  their nets (4,039.40 + 6,059.10) to 10,098.50 on every
  iteration, and released-over-gross plus negative inputs pinned
  once outside the timed loop to throw their exact errors. One
  real run on this host: ~1,303,036 ops/sec (0.77 µs/op). README
  Benchmarks prose and table gain the row with that run's
  numbers; the rest of the table is still the 2026-11-04 run
  (see the note under the table).
- Partial-release demo segment (2026-11-05, backlog #907):
  `src/demo.ts` gains a "Partial release" segment showing
  `settlePartialRelease` splitting the golden deposit 10,630 in
  two tranches — 4,252 (40%) then the remaining 6,378 — each
  tranche charged the 5% pro fee on its own released amount only
  (212.60 / 318.90), with the tranche nets 4,039.40 / 6,059.10
  summing back to the single-release split (531.50 / 10,098.50)
  cross-checked against `settleRelease` in the demo itself, so
  splitting a release never double-charges the fee.
  `DemoResult` gains `partialReleaseGross`,
  `partialReleaseFirst` and `partialReleaseSecond`;
  `test/demo.test.ts` gains 2 tests (segment content +
  cross-check against the library, and byte-identical
  determinism; the refund-settlement determinism slice now ends
  at the new segment's header). README demo section gains the
  segment's description; test counts 1278 -> 1280 in both places.
- Batch-filter demo segment (2026-11-05, backlog #903):
  `src/demo.ts` gains a "Batch filters" segment over a fixed
  four-escrow batch (DEMO-FILTER-01..04) showing `escrowsByState`
  and `escrowsByActor` slicing the same batch two ways — the
  FUNDED slice is DEMO-FILTER-01 and DEMO-FILTER-03, the
  sponsor-touched slice is DEMO-FILTER-01, DEMO-FILTER-02 and
  DEMO-FILTER-04 (matching once despite two sponsor entries),
  the creator-touched slice is DEMO-FILTER-02 alone, and the
  anonymous DEMO-FILTER-03 appears in no actor's slice — with
  the state/actor orthogonality and the filters' purity asserted
  in the demo itself. `DemoResult` gains `filterEscrows`,
  `filterSponsorSelectedIds`, `filterCreatorSelectedIds` and
  `filterFundedSelectedIds`; `test/demo.test.ts` gains 2 tests
  (segment content + byte-identical determinism, and the
  deadline-warning determinism slice now ends at the new
  segment's header). README demo section gains the segment's
  description; test counts 1276 -> 1278 in both places.
- Deadline-warning benchmark row (2026-11-05, backlog #902):
  `bench/bench.ts` gains an `escrowsApproachingDeadline` row over a
  fixed mixed batch of 14 escrows (deadlines in-window, exactly at the
  inclusive upper edge, 1 ms past it, beyond the window, overdue, due
  exactly now, and absent; terminal RELEASED / EXPIRED / REFUNDED
  escrows with in-window deadlines; non-terminal DISPUTED /
  MILESTONE_SUBMITTED / VERIFIED / CREATED members), each timed
  iteration pinned against the hand-counted 6-id hit list in batch
  order, with the invalid-window (negative, NaN, infinite,
  non-number) / invalid-`now` fail-fast shapes, the terminal-only
  batch returning [], and the zero window returning [] pinned once
  outside the timed loop. Measured this run:
  `escrowsApproachingDeadline` ~315,088 ops/sec (3.17 µs/op).
  README Benchmarks gains the row plus a prose paragraph; the rest of
  the table stays on the 2026-11-04 run because this run's other rows
  came in mixed (some higher, some lower) under shared-host load and
  a full refresh would misreport changes that are load noise, not
  code changes (same call as #892, in the other direction).
- Release-path settlement reconciliation tests (2026-11-05, backlog #901):
  `test/settleReleaseReconcile.test.ts` adds 9 tests closing the
  release-path gap the refund-path tests (#879) could not cover:
  `settleRelease` agrees with the RELEASED `buildSettlementReport`
  party by party (golden split pinned: 5% fee $531.50, creator net
  $10,098.50 on a $10,630 deposit, `totalOutflow` equal to the sum of
  the parties' outflows and to the deposit), the golden and small
  release reports reconcile to `matched` against equal ledger rows
  (singly and as a two-report batch in input order), a ledger one
  cent short or over lands in `amountMismatch`, a report with no
  ledger row lands in `reportOnly`, a USD/EUR pair lands in
  `currencyMismatch` alone even when the amounts also disagree
  (single verdict, #889), referral credits ($100) flow through the
  report split and reconcile matched, and a same-currency pair still
  matches. No source change: pure test coverage.
- Batch-filter benchmark rows (2026-11-05, backlog #892):
  `bench/bench.ts` gains `escrowsByState` and `escrowsByActor` rows
  over a fixed mixed batch of 60 escrows (22 FUNDED, 39 ever touched
  by alice, multi-entry histories, actor-less entries), each timed
  iteration pinned against the hand-counted hit lists in batch order,
  with the unknown-state / empty-actor / non-string-actor fail-fast
  shapes pinned once outside the timed loop. Measured this run:
  `escrowsByState` ~410,480 ops/sec (2.44 µs/op), `escrowsByActor`
  ~9,706 ops/sec (103.02 µs/op). README Benchmarks gains the two
  rows plus a prose paragraph; the rest of the table stays on the
  2026-11-04 run because this run's other rows came in lower under
  shared-host load and a full refresh would misreport regressions
  in untouched paths.
- Settlement reconciliation currency check (2026-11-05, backlog #889):
  `LedgerSettlement` gains an optional `currency` (ISO 4217 alpha-3
  shape, checked with the same `assertSettlementCurrency` the report
  builder uses, registry membership not verified, no conversion), and
  `reconcileSettlements` gains a fifth group, `currencyMismatch`
  (`SettlementCurrencyMismatch`, exported from the package entry):
  a report/ledger pair whose codes both exist and differ lands there
  and nowhere else, even when the amounts also disagree (single
  verdict per pairing), while a pair with either side codeless keeps
  the previous four-group behavior. An illegal currency on either
  side fails fast before any pairing. Eleven new tests in
  `test/reconcileSettlementsCurrency.test.ts` pin the group, the
  single-verdict priority, the codeless fallbacks, the fail-fast
  shapes, and input-order/purity; the empty-input test now expects
  five empty groups.
- Deadline-warning demo segment (2026-11-04, backlog #887):
  `src/demo.ts` adds a "Deadline warning" section over a mixed
  seven-escrow batch on the same fixed `now` as the scheduler
  section (2026-03-09T09:00): a 7-day window selects exactly
  DEMO-WARN-01 (2026-03-12T09:00) and DEMO-WARN-02 (the
  2026-03-16T09:00 inclusive window edge), while a beyond-window
  escrow, a terminal escrow with an in-window deadline, an
  overdue escrow, a deadline-less escrow, and a due-now escrow
  are each excluded with a printed reason; a zero-window
  control over the whole batch returns empty, and the call is
  asserted pure (no dispatch, no state or history change).
  `DemoResult` gains `warningEscrowIds`, `warningSelectedIds`,
  `warningWindowMs`, and `warningZeroWindowEmpty`; the
  scheduler determinism test now slices to the warning header,
  and two new demo tests pin the segment's lines and its
  byte-identical reruns. No source change to the helper
  itself: `escrowsApproachingDeadline` already held the
  (now, now + withinMs] semantics.
- Settlement webhook freshness x dedupe coverage (2026-11-04,
  backlog #884): `test/settlementWebhookFreshnessDedupe.test.ts`
  is the escrow-side counterpart of dataquest #819 — a stale
  payload and an over-future-window payload are each rejected and
  leave the `SettlementEventDedupe` empty, so the same eventId
  freshly re-signed is still a first sighting; an in-window
  payload records a first sighting and its re-delivery reports
  duplicate; freshness failures leave the dedupe counters
  untouched before and after a success; and both inclusive
  boundaries (exactly `maxAgeMs` old, exactly
  `maxFutureSkewMs` in the future) verify and record, while one
  millisecond past either bound rejects unrecorded. No source
  change: the verify-then-record receiver order already held.
- Benchmark snapshot-comparison row (2026-11-04, backlog
  #881): `bench/bench.ts` adds `benchDiffEscrowSnapshots` over a
  fixed pair of snapshots of one escrow with a long history (FUND
  10,630 plus 20 top-ups of 100, then one more top-up and a
  SUBMIT_MILESTONE step), checked on every iteration for the
  change-key set (exactly stateChanged + historyAppended), the
  FUNDED -> MILESTONE_SUBMITTED transition, and the appended seq
  range 22..23 with the top-up entry first, with an identical pair
  reporting {} and a rewritten history entry pinned once outside
  the timed loop to the exact divergence error and a mutated
  change-key expectation pinned to fail the bench self-check. The
  new row measures 2,734 ops/sec (365.73 µs/op) on this run's
  machine, and the README Benchmarks table is refreshed from this
  run.
- Demo snapshot-comparison segment (2026-11-04, backlog
  #876): `npm run demo` now closes with a `diffEscrowSnapshots`
  segment — one escrow (DEMO-ESC-033) funded, snapshotted,
  advanced one step to MILESTONE_SUBMITTED, and snapshotted
  again, printing exactly stateChanged FUNDED ->
  MILESTONE_SUBMITTED with history appended seq 2..2, plus an
  identical pair reporting {} and a cross-escrow diff (against
  DEMO-ESC-034) rejected with the pinned error, printed as a
  negative example rather than a demo failure. The demo's
  fail-fast check pins all three shapes, and `test/demo.test.ts`
  adds 2 cases and updates the closing-section assertions (the
  compiled-demo tail now ends on the cross-escrow rejection
  line).
- Benchmark settlement-reconciliation row (2026-11-04, backlog
  #874): `bench/bench.ts` adds `benchReconcileSettlements` over a
  fixed 3-report / 3-row fixture (one matched, one report-only,
  one amount mismatch, plus one ledger-only row), checked on every
  iteration for the four group counts (1 / 1 / 1 / 1), the group
  ids in input order, the mismatch's report / ledger amounts
  (10,630 / 10,000), and the matched outflow total (10,630),
  with a duplicated ledger id pinned once outside the timed loop
  to the exact duplicate-ledger error and a mutated matched
  total pinned to fail the bench self-check. The new row
  measures 62,175 ops/sec (16.08 µs/op) on this run's machine,
  and the README Benchmarks table is refreshed from this run.
- Demo settlement-reconciliation segment (2026-11-04, backlog
  #871): `npm run demo` now closes with a `reconcileSettlements`
  segment — three settled escrows (released on the golden deposit,
  expired on a small 1,100 deposit, released on the golden deposit)
  paired against a four-row external ledger, printing all four
  groups with their amounts: matched at 10,630, report-only at
  1,100, amount mismatch (report 10,630 vs ledger 10,000), and
  ledger-only at 500. A mismatch is printed as a finding, never a
  demo failure; the fail-fast check pins the grouping itself.
  `test/demo.test.ts` adds 2 cases and updates the closing-section
  assertions (the compiled-demo tail now ends on the
  reconciliation summary line).
- Benchmark refund-settlement row (2026-11-04, backlog
  #869): `bench/bench.ts` adds `benchSettleRefund` over 4 fixed
  representative inputs (the golden 10,630, 1,000, a large
  1,000,000, and a 0.01 cent edge), each checked on every
  iteration for the sponsor receiving the full deposit, creator /
  platform / referrer exactly 0, totalOutflow equal to the
  deposit, and balanced true, with a negative deposit pinned
  once outside the timed loop to the exact configuration error
  and a mutated expectation pinned to fail the bench self-check.
  The new row measures 774,926 ops/sec (1.29 µs/op) on this
  run's machine, next to the release row's 450,942 ops/sec, and
  the README Benchmarks table is refreshed from this run.
- Demo refund-settlement segment (2026-11-04, backlog
  #866): `npm run demo` closes with a further escrow walked to
  REFUNDED on its own (FUND, SUBMIT_MILESTONE, VERIFY_FAIL,
  quorum arbitration, ARBITRATE_REFUND) and settled with
  `settleRefund` on the golden deposit — sponsor 10,630,
  creator, platform, and referrer 0, balanced — the first demo
  segment to show the refund arithmetic itself rather than only
  the dispute branch's settlement report. `test/demo.test.ts`
  adds 2 cases and updates the closing-section assertions.
- External-ledger settlement reconciliation (2026-11-04, backlog
  #863): `reconcileSettlements(reports, ledger)` pairs settlement
  reports with external payment-ledger rows by `escrowId` and returns
  `{ matched, reportOnly, ledgerOnly, amountMismatch }` — the report
  amount is `totalOutflow`, compared at cent precision, a ledger row
  with no recorded amount matches on the reference alone, and a
  duplicated ledger id or malformed row fails fast. Pure, input order
  preserved, empty inputs return four empty groups.
  `test/reconcileSettlements.test.ts` adds 10 cases.
- Refund settlement helper (2026-11-04, backlog
  #862): `settleRefund({ deposit })` returns the full deposit to
  the sponsor with creator, platform, and referrer at 0, no fee
  charged, and a computed `balanced` flag — the pure-arithmetic
  counterpart of `buildSettlementReport`'s REFUNDED branch, which
  it agrees with party for party. Negative or non-finite deposits
  fail fast. `test/settleRefund.test.ts` adds 5 cases.
- Snapshot diff helper (2026-11-04, backlog
  #858): `diffEscrowSnapshots(before, after)` reports only what
  actually changed between two snapshots of the same escrow —
  `stateChanged`, `deadlineChanged`, `historyAppended` (seq range
  plus detached copies of the appended entries), and
  `rolePolicyChanged` (whitelist-set comparison, so role
  reordering is not a change) — and throws
  `snapshot diff failed: …` when the later history is not an
  append-only extension of the earlier one, or when the ids
  differ, instead of reporting tampering or a cross-escrow
  compare as progress. `test/diffEscrowSnapshots.test.ts`
  adds 12 cases.
- Settlement report currency (2026-11-03, backlog
  #855): `SettlementReportInputs.currency` accepts an optional ISO
  4217 alpha-3 code (exactly three uppercase letters, shape-checked
  only, no conversion); it rides the report, the settlement webhook
  payload (after `deposit`, signature-covered), and both batch
  wrappers verbatim, while an illegal value throws
  `invalid settlement currency: …` before any money math runs (per
  escrow in the batch wrapper). Omitting it keeps every legacy shape
  exactly. `test/settlementCurrency.test.ts` adds 10 cases.
- Partial-release settlement helper (2026-11-03, backlog
  #852): `settlePartialRelease({ gross, released, proFeeBps,
  referralCredits? })` charges the platform fee on the released
  amount only (via `settleRelease` with gross = released, so
  validation, cent rounding, overflow, and negative-net guards
  cannot drift between the two paths) and returns
  `{ released, proFee, referralCredits, net, remaining }`;
  released above gross, negative, or non-finite inputs fail
  fast, and the function is pure arithmetic — it does not
  change escrow state. `test/settlePartialRelease.test.ts`
  adds 12 cases.
- Quorum approval-evidence demo segment (2026-11-03, backlog
  #849): the CLI demo gains a section between the approval-log
  and single-target delivery sections, over a fresh 2-of-3 quorum
  on a fixed clock — arb-1 approves with an evidence reference
  (`gov-proposal-2026-031`) and arb-2 approves without one, the
  trail is printed with its evidence fields, a `snapshot()` ->
  JSON -> `restoreQuorum()` round-trip preserves the evidence
  with its original timestamp, and arb-1's `revoke()` on the
  restored quorum drops the count below threshold and leaves
  only arb-2's evidence-free entry in the trail. `DemoResult`
  gains the segment's quorum, logs, and counts, and
  `test/demo.test.ts` adds 2 cases (segment shape with an
  independent probe quorum, plus byte-identical determinism).
- Scheduler demo segment (2026-11-03, backlog #846): the CLI
  demo closes with a `nextEscrowDeadline` section over a mixed
  seven-escrow batch on the watchdog sections' fixed `now` —
  the earliest upcoming deadline wins, a tie keeps input order,
  and the terminal, overdue, deadline-less, and due-now members
  are each excluded for a distinct pinned reason — plus a
  no-candidate control batch returning undefined and a purity
  assertion (the call dispatches nothing). `test/demo.test.ts`
  adds 2 cases.
- Batch filter helpers (2026-11-03, backlog #843):
  `escrowsByState(escrows, state)` and `escrowsByActor(escrows, actor)`
  mirror the dataquest lifecycle's `tasksByState` / `tasksByActor`:
  the first returns every escrow currently in the given state
  (terminal states included), the second every escrow whose audit
  history carries at least one entry by that actor (note-only,
  actor-less entries never match, an escrow matches once no matter
  how many of its entries carry the actor). Both are pure (same
  objects, input order, no dispatch, no history change) and fail fast
  on an unknown state or an empty/non-string actor instead of
  silently returning an empty list. `test/escrowsByFilters.test.ts`
  adds 11 cases.
- Approaching-deadline screening helper (2026-11-03, backlog #840):
  `escrowsApproachingDeadline(escrows, withinMs, now?)` returns the
  non-terminal escrows whose deadline falls inside the half-open window
  `(now, now + withinMs]` — the warn-before-it-is-too-late counterpart
  to `expiredEscrows`, with no double-reporting (a deadline at or
  before `now` belongs to `expiredEscrows` only) and an inclusive upper
  bound; invalid `withinMs` or `now` throws fail-fast, and the helper
  is pure (no mutation, no dispatch). `test/escrowsApproachingDeadline.test.ts`
  adds 12 cases.
- Quorum approval evidence references (2026-11-02, backlog #831):
  `Quorum.approve(signerId, evidence?)` records an optional non-empty
  string reference (vote-record link, governance proposal id,
  attestation reference) on `ApprovalLogEntry.evidence`, carried by
  `approvalLog()` and `QuorumSnapshot.approvals` only when present, so
  evidence-free approvals keep the exact legacy shape; evidence is a
  caller assertion the quorum records verbatim and never verifies
  (the VERIFY_PASS scope), counting is unchanged, a counted
  re-approval stays a no-op and keeps the original evidence, an
  expired re-approval appends a fresh entry with the new evidence,
  revoke removes the signer's evidence with its entries, and
  `restoreQuorum` rejects evidence that is present but empty or
  non-string as `invalid quorum snapshot`. `test/quorumEvidence.test.ts`
  adds 12 cases.
- Constructor-time deadline (2026-11-02, backlog #828):
  `EscrowOptions` gains `deadline?: Date | string`, installed by the
  constructor through the exact `setDeadline` validation (canonical
  ISO storage, unparseable input throws before any instance exists),
  so `Escrow.fromHistory(id, history, { deadline })` can carry a
  deadline into a history-only rebuild; `toJSON()` shape is unchanged
  (it already carried `deadline`), and on `fromJSON` an explicit
  `opts.deadline` overrides the snapshot's deadline, mirroring the
  `rolePolicy` override rule. `test/constructorDeadline.test.ts`
  adds 12 cases (canonical/Date/non-canonical inputs, fail-fast with
  no instance, `isOverdue` agreement, `toJSON`/`fromJSON` round-trip
  and override, both `fromHistory` paths, and the five-field legal
  options set); the unknown-fields test's all-fields case now covers
  all five legal options.
- Test keyed batch settlement x webhook build x fan-out delivery chain
  (2026-11-02, backlog #825):
  `test/settlementBatchAuditKeyDelivery.test.ts` adds 3 cases — the
  wrong-key entry's error is forwarded verbatim into the webhook
  batch and consumes no `eventId` (the second good entry draws
  evt-key-2), the two good settlements fan out to 3 endpoints with
  per-endpoint verification and first-sighting dedupe, and
  re-delivery still succeeds while receivers flag duplicates; the
  wrong-key escrow is never fetched in either round and no dedupe
  ever records an event for it. No source change: the isolation
  already held end to end, this pins it.
- Demo batch settlement reports over keyed audit chains
  (2026-11-02, backlog #823):
  `src/demo.ts` adds a closing section that runs
  `buildSettlementReports` over three escrows differing only in
  key mode — DEMO-ESC-019 keyed under the correct key, DEMO-ESC-026
  unkeyed, DEMO-ESC-027 keyed but reported under the wrong key —
  and prints each report/error plus the summary (3 escrows,
  2 reports, 1 error; every money total 21260; balanced). The
  wrong-key entry is isolated per-item error text and contributes
  nothing to any total. `test/demo.test.ts` adds 2 cases (verbatim
  lines + ordering, byte-identical determinism slice) and re-points
  the auditKey determinism slice at the new section header.
- Test keyed audit chain x top-up settlement report combination
  (2026-11-02, backlog #821):
  `test/settlementReportTopupAuditKey.test.ts` adds 5 cases — a
  keyed escrow funded twice (10630 + 2000) reports under the correct
  key with deposit 12630 and the 5% split (creator 11998.50,
  platform 631.50), the same escrow with no key or with the wrong
  key is refused, tampering only the second FUND amount (2000 →
  2001) is refused under the correct key, and the unkeyed chain
  check on the keyed history returns false while the keyed check
  returns true (fail-closed对照). No source change: the report
  path already summed every FUND and delegated chain verification
  to `verifyHistoryChain`; the combination was previously
  untested, not unimplemented.

- Test batch settlement reports over mixed audit keys
  (2026-11-02, backlog #818):
  `test/settlementReportsBatchAuditKey.test.ts` adds 6 cases — a wrong
  key fails alone in the middle of a batch without blocking later
  items, a keyed escrow given no key fails alone, two escrows under
  two different keys succeed with no key leakage (swapped keys fail
  both ways), a Buffer-form per-item key matches a string-built
  chain, the summary counts and sums only successful reports, and
  batch results match the single-escrow builder entry for entry
  (including the exact error text). No source change: the batch
  wrapper already delegates per entry to `buildSettlementReport`.

- Benchmark day-end pipeline: `buildSettlementReports` x
  `buildSettlementWebhooks` x `deliverSettlementWebhookToMany` row
  (2026-11-02, backlog #812): `bench/bench.ts` adds
  `runBatchPipelineDelivery` + `benchBuildSettlementReportsWebhookFanout`
  (one measured op = building the fixed 4-input batch — released /
  refunded / released / per-item error — building its 3 signed
  webhooks with bench-batch-event-1..3 and the error forwarded, then
  fanning each successful report out to the 4 fixed endpoints — 3
  settlements x 4 endpoints = 12 first-attempt deliveries through a
  fake fetch answering 200 immediately — pinning each fan-out at
  delivered 4 / failed 0 with results in endpoint order (attempts 1,
  status 200), exactly 12 fetch calls, each endpoint's 3 bodies in
  batch order byte-identical to the built webhook payloads, and no
  call carrying the batch's error escrow, with every endpoint's copy
  pinned once outside the timed loop to verify under its own secret
  and no other's). The new row measures 2,389 ops/sec
  (418.55 µs/op) on this run; the README benchmark table is
  refreshed from the same run. No source change and no test-count
  change: the combination was previously unmeasured, not
  unimplemented.

- Test quorum approval expiry x settlement webhook combination
  (2026-11-02, backlog #810):
  `test/settlementWebhookQuorumExpiry.test.ts` pins the previously
  untested expired side of the arbitration-webhook combination: a 5/9
  quorum whose approvals age past `maxApprovalAgeMs` refuses
  arbitration with `arbitration requires quorum: 0/5 approvals`,
  leaving the escrow in DISPUTED with state and history untouched,
  and `buildSettlementReport` refuses the still-DISPUTED escrow
  (`no settlement has happened yet`), so no webhook can be built
  under the stale pre-expiry quorum; re-approving all five signers
  (fresh approvals inside the window) restores clean arbitration to
  RELEASED, a report with outcome `released` and path
  `DISPUTE → ARBITRATE_RELEASE` carrying the 5% pro-fee split of
  the 10630 deposit (creator 10098.50, platform 531.50), and a
  webhook whose signature verifies under the right secret only.
  No source change: expiry was already fail-closed, just untested
  at the webhook boundary.

- Test settlement reports batch x fan-out delivery combination
  (2026-11-02, backlog #809):
  `test/settlementReportsBatchDelivery.test.ts` pins the previously
  untested day-end pipeline from batch reports through fan-out
  delivery: a released / refunded / expired / non-terminal batch
  yields three built webhooks and one forwarded per-item error, the
  non-terminal entry consuming no eventId; fanning each successful
  report to 4 endpoints (stubbed global fetch, zero network)
  delivers all three settlements to every endpoint, each copy's
  body byte-identical to its built webhook payload, its signature
  verifying only under that endpoint's own secret, and its
  `X-Event-Id` / `Idempotency-Key` headers carrying the built
  eventId; one endpoint answering 500 on its first attempt retries
  to success with attempts 2 on that settlement only, leaving the
  other endpoints at attempts 1; re-delivering the same batch still
  reports delivery success while every endpoint's
  `SettlementEventDedupe` receiver flags the second round as
  duplicates. No source change: the pipeline was previously
  untested end to end, not unimplemented. Note:
  `deliverSettlementWebhookToMany` rebuilds the payload from the
  report, so the built webhook's eventId and `at` are passed back
  in as fan-out options to thread the same logical event through.

- Test top-up escrow x arbitration quorum combination (2026-11-01,
  backlog #800): `test/arbitrationTopup.test.ts` pins the previously
  untested path from a topped-up DISPUTED escrow through the quorum
  gate: FUND 10000 + top-up FUND 630 settles on the summed 10630
  (not the first FUND alone); a below-quorum (4/9) release or refund
  throws `arbitration requires quorum: 4/5 approvals`, leaves state
  and history untouched, and builds no settlement report, while
  gathering the 5th approval afterwards lets the same escrow
  arbitrate with no seq gap; a reached-quorum (5/9) release yields a
  `released` report with releasePath `DISPUTE → ARBITRATE_RELEASE`
  and the 5% pro-fee split over 10630 (creator 10098.50, platform
  531.50); a reached-quorum refund yields a `refunded` report with
  no `releasePath` key and the full 10630 back to the sponsor; and
  the gate is independent of the locked total — a 20000 escrow
  (10000 + 10000 top-up) still needs exactly 5 approvals. No source
  change: the combination was previously untested, not
  unimplemented.

- Test arbitration result x settlement webhook combination (2026-11-01,
  backlog #799): `test/settlementWebhookArbitration.test.ts` pins the
  previously untested path from the quorum gate through the webhook: a
  DISPUTED escrow released by a reached 5/9 quorum yields a report with
  outcome `released` and releasePath `DISPUTE → ARBITRATE_RELEASE` and a
  webhook with the same outcome and path, split 5% pro-fee over the
  10630 deposit (creator 10098.50, platform 531.50), verified under the
  correct secret and rejected under a stranger secret; a DISPUTED
  escrow refunded by a reached quorum yields a `refunded` webhook with
  no `releasePath` key and the full deposit refunded to the sponsor
  (sponsor inflow == outflow == deposit, all other parties zero); and
  a below-quorum (4/9) arbitration throws, leaves state and history
  untouched, and builds no settlement report, so no webhook can be
  made from it. No source change: the combination was previously
  untested, not unimplemented.

- Test expired escrow x settlement webhook combination (2026-11-01,
  backlog #798): `test/settlementWebhookExpired.test.ts` pins the
  previously untested path from the watchdog through the webhook: an
  overdue FUNDED escrow expired by `expireOverdueEscrows` yields a
  report with outcome `expired` and a webhook with the same outcome,
  the full deposit (10630) refunded to the sponsor (sponsor inflow ==
  outflow == deposit, all other parties zero) and no `releasePath` key;
  in one `buildSettlementWebhooks` batch the expired webhook sits next
  to a released control whose outcome and `releasePath` are untouched;
  a not-overdue FUNDED escrow in the same watchdog batch stays FUNDED
  with its history untouched and forwards as a per-item error with no
  webhook, consuming no `eventId`; and the expired event fanned out
  via `deliverSettlementWebhookToMany` to 4 loopback endpoints reaches
  every endpoint as the same eventId and verifies only under that
  endpoint's own secret. No source change: the combination was
  previously untested, not unimplemented.

- Test `settlementReportsBatch` x `buildSettlementWebhooks` end to end
  (2026-11-01, backlog #797): `test/settlementReportsBatchWebhooks.test.ts`
  pipes batch reports (released / refunded / expired / non-terminal)
  straight into `buildSettlementWebhooks` and pins that the three
  success items each yield exactly one webhook whose outcome and
  deposit match the report (including `expired`, which omits
  `releasePath`), the non-terminal item is a forwarded per-item error
  with no webhook and consumes no `eventId` (a counting factory issues
  evt-1..evt-3 in order), every batch webhook verifies under the batch
  secret and fails under a stranger secret, and per-item secrets
  cross-check: a webhook signed for one escrow fails under the other
  escrows' secrets. No source change: the combination was previously
  untested, not unimplemented.

- Bench `buildSettlementReports` batch x top-up row (2026-11-01,
  backlog #789): `bench/bench.ts` adds `runTopupReleasedLifecycle` /
  `runSingleFundReleasedLifecycle` + `checkTopupBatchResults` +
  `benchBuildSettlementReportsTopup` (one measured op = building a
  2-report batch — a topped-up released escrow (FUND 10000 + 630,
  5 entries) plus a single-FUND released control (FUND 5000,
  4 entries) — and summarizing the two results for the balanced
  check, pinning the top-up report's deposit at 10630 (the FUND
  sum, not the first FUND), outcome released, and balanced, the
  control report's deposit at 5000 and balanced, and the summary
  at totalDeposit / totalInflow / totalOutflow 15630 with
  balanced true). The new row measures 40,563 ops/sec
  (24.65 µs/op) on this run; the README benchmark table is
  refreshed from the same run. No source change and no test-count
  change: the combination was previously unmeasured, not
  unimplemented.

- Test webhook top-up event x ToMany fan-out combination (2026-11-01,
  backlog #788): `test/webhookTopupFanout.test.ts` pins the previously
  untested combination of a top-up settlement event (FUND 10000 + 630)
  fanned out via `deliverSettlementWebhookToMany` to 4 endpoints — every
  endpoint receives the same eventId carrying the summed deposit 10630
  and verifies only with its own secret, one endpoint 500s once then
  succeeds on retry (attempts 2, others 1), and re-delivery of the same
  eventId reports duplicate on all four per-endpoint receivers. No source
  change: the combination was previously untested, not unimplemented.
  README test counts 1070 to 1072.

- Test `buildSettlementReports` batch x hash chain combination (2026-11-01,
  backlog #787): `test/settlementReportsBatchHashChain.test.ts` pins the
  read-first finding that a `SettlementReport` carries no hash-chain
  field — the chain is the entry gate inside `buildSettlementReport`,
  so an intact chained batch matches the single-escrow reports entry
  for entry, a tampered FUND amount, a deleted middle entry, or a
  mixed chained/hashless history in one escrow yields a per-item
  `hash chain` error without blocking its companion, a fully hashless
  (legacy) batch passes through like the single reports, and a
  tampered entry contributes zero to `summarizeSettlementReports`
  totals (summary identical to the companion alone). No source change:
  the combination was previously untested, not unimplemented. README
  test counts 1063 to 1070.

- Test `buildSettlementReports` batch x quorum combination (2026-11-01,
  backlog #786): `test/settlementReportsBatchQuorum.test.ts` pins the
  read-first finding that a `SettlementReport` carries no quorum field —
  approval state shows as the reached escrow's outcome/releasePath
  (`DISPUTE → ARBITRATE_RELEASE`) plus the `quorum 5/5` audit note, while
  a below-threshold DISPUTED escrow yields a per-item error (no report)
  and contributes zero to `summarizeSettlementReports` totals; a
  reached release + reached refund pair matches the single-escrow
  reports entry for entry with summary totals recomputed party by
  party, and a revoked-below-threshold entry errors without blocking
  its companion. No source change: the combination was previously
  untested, not unimplemented. README test counts 1058 to 1063.

- Bench settlement webhook fan-out limits x `SettlementEventDedupe`
  receiver flow (2026-11-01, backlog #776):
  `bench/bench.ts` adds `runFanoutLimitsDedupe` +
  `benchDeliverSettlementWebhookToManyLimitsDedupe` (one measured
  op = a 4-endpoint batch under `maxEndpoints: 3` that throws the
  pinned cap error before any request with zero fetch calls and
  records nothing, plus two fan-outs of the same fresh eventId to
  the 4 fixed endpoints — the first fan-out delivers 4 / fails 0
  with every endpoint's copy verifying under its own secret and
  recording as a first sighting in that endpoint's own dedupe,
  which also proves the refused batch recorded nothing, and the
  redelivery delivers 4 / fails 0 again, verifies again, and
  reports duplicate on all four dedupes; 3,200 live entries per
  dedupe stay far under the 100,000 cap under a fixed injected
  clock). The new row measures 2,836 ops/sec (352.67 µs/op) on
  this run; the README benchmark table is refreshed from the same
  run. No source change and no test-count change: the combination
  was previously unmeasured, not unimplemented.

- Test `buildSettlementWebhooks` batch x secret rotation combination
  (2026-10-31, backlog #772):
  `test/settlementWebhooksBatchRotation.test.ts` pins the batch
  signed with the old key verifying under the receiver's [new, old]
  candidate list with all 3 eventIds as first sightings, a
  whole-batch re-delivery reporting duplicate for all 3 with the
  store unchanged, a re-sign of the same eventIds with the new key
  still verifying but correctly reporting duplicate (rotation does
  not reset dedupe), and a batch signed with a stranger key failing
  verification and recording nothing so the true batch under the
  same eventIds is still a first sighting. No source change: the
  combination was previously untested, not unimplemented. README
  test counts 1054 to 1058.

- Test settlement webhook `Idempotency-Key` x `SettlementEventDedupe`
  combination (2026-10-31, backlog #771):
  `test/settlementWebhookIdempotencyKeyDedupe.test.ts` is the escrow
  mirror of the dataquest lifecycle's #768 test — a webhook built
  twice with the same eventId carries a byte-identical
  `Idempotency-Key` header on both loopback deliveries and the
  receiver processes the first and reports the second as a
  duplicate, different eventIds carry different headers and are
  both first sightings, a tampered body fails verification and
  records nothing (the genuine delivery afterwards is still a
  first sighting), a spoofed presented header never drives the
  dedupe decision (the verified body eventId does), retry
  attempts share the header and count as redeliveries, and the
  same eventId reused across two escrows still dedupes the
  second delivery. No source change: the combination was
  previously untested, not unimplemented. README test counts
  1048 to 1054.

- Test NDJSON x snapshot RBAC recovery asymmetry (2026-10-31,
  backlog #770): `test/ndjsonRbacAsymmetry.test.ts` is the escrow
  mirror of the dataquest lifecycle's #764 test — a JSON snapshot
  round-trip preserves the arbitration rolePolicy (envelope carries
  it; a non-listed creator is still refused ARBITRATE_RELEASE and
  the listed dao-arbitrator still releases), NDJSON history alone
  restores state and history but NOT the policy (the log text
  contains neither `rolePolicy` nor the arbitrator name, and the
  fromHistory rebuild arbitrates with no actor at all, seq
  continuing), re-attaching the same policy via fromHistory opts
  gates again (creator refused ARBITRATE_REFUND, dao-arbitrator
  refunds), and the original escrow is still gated before any
  export. No source change: the combination was previously
  untested, not unimplemented. README test counts 1044 to 1048.

- Bench settlement webhook fan-out x secrets-rotation verify x
  `SettlementEventDedupe` receiver flow (2026-10-31, backlog #765):
  `bench/bench.ts` adds `runFanoutRotationDedupeFlow` +
  `benchDeliverSettlementWebhookToManyRotationDedupe` (one measured
  op = two fan-outs of the same fresh eventId to 4 rotation
  endpoints, each copy verifying under its own [new, old] candidate
  list — signed under the old secret, so one failed HMAC trial
  before the match — and recording as a first sighting in that
  endpoint's own dedupe, the redelivery verifying again and
  reporting duplicate on all four dedupes, plus one tampered-copy
  probe per endpoint that fails verification and records nothing,
  proven by each tampered id still recording as new afterwards;
  6,400 live entries per dedupe stay far under the 100,000 cap
  under a fixed injected clock). Bench-only, no source change:
  the combination was previously unmeasured, not unimplemented.
  README Benchmarks prose + full table refreshed from this run's
  real numbers (77 rows; new row 2,823 ops/sec, 354.17 µs/op,
  Node v24.22.1); test count unchanged at 1044.

- Test `buildSettlementWebhooks` batch x `SettlementEventDedupe`
  combination (2026-10-31, backlog #763):
  `test/settlementWebhooksBatchDedupe.test.ts` closes the gap between
  the batch file (distinct eventId per report, duplicate factory ids
  fail unsigned) and the dedupe file (no batch coverage) — a 3-report
  batch verifies and all 3 eventIds are first sightings, a whole-batch
  re-delivery reports duplicate for all 3 with the store unchanged, a
  duplicate factory id leaves the later report unsigned and adds no
  dedupe entry (the failed settlement still delivers under a fresh id,
  while a rebuild under the delivered twin's id is correctly a
  duplicate), and a failed build does not claim its factory id, so a
  later true report reusing that id is a first sighting. No source
  change: the combination was previously untested, not unimplemented.
  README test counts 1040 to 1044.

- Test top-up settlement webhook x `SettlementEventDedupe` combination
  (2026-10-31, backlog #760): `test/webhookTopupDedupe.test.ts`
  closes the gap between the #671 top-up webhook file (summed deposit,
  no dedupe) and the #741 fan-out dedupe file (no top-up settlement) —
  a top-up settlement webhook built with a fixed eventId is a first
  sighting on first delivery and a duplicate on re-delivery, a tampered
  delivery verifies false and records nothing so the true delivery is
  still first-seen, and a second top-up event with a different eventId
  is still a first sighting. No source change: the combination was
  previously untested, not unimplemented. README test counts 1036 to
  1040.

- Test `webhookFanoutLimits` x `SettlementEventDedupe` combination
  (2026-10-31, backlog #758): `test/webhookFanoutLimitsDedupe.test.ts`
  closes the gap between the #630 limits file (no dedupe) and the
  #741 fan-out dedupe file (no endpoint cap) — an over-`maxEndpoints`
  batch is refused before any request, so all four receivers' dedupes
  stay empty; in a 3-endpoint batch where one endpoint keeps returning
  500 until its retries are exhausted, the two healthy endpoints'
  first deliveries are first sightings (re-delivery a duplicate) while
  the failed endpoint's dedupe stays empty, and that endpoint's later
  true delivery of the same eventId is still a first sighting. No
  source change: the combination was previously untested, not
  unimplemented. README test counts 1034 to 1036.

- Test `webhookFanoutDedupe` x secret rotation combination
  (2026-10-31, backlog #755): `test/webhookFanoutDedupeRotation.test.ts`
  closes the gap between the #741 fan-out dedupe file (one secret per
  endpoint, no rotation list) and the #681 fan-out rotation file (a
  `[new, old]` candidate list, no dedupe) — one old-signed eventId
  fanned out to 4 loopback endpoints, each receiver verifying under
  `[new, old]` and recording a first sighting in its own
  `SettlementEventDedupe`; re-deliveries duplicate on all four;
  a tampered delivery records nothing and the true delivery is
  still first-seen; a post-rotation new-signed copy of the same
  eventId is still a duplicate (dedupe is keyed by eventId, not by
  signature version) while a new-signed fresh eventId is
  processed; an unrelated-secret copy is rejected with the dedupe
  untouched. No source change: the combination was previously
  untested, not unimplemented. README test counts 1029 to 1034.

- Benchmark `expireOverdueEscrows` x `subscribe` notification row
  (2026-10-31, backlog #750): `bench/bench.ts` measures the #739
  test row as a cost path — one measured op is one batch execution
  over fresh rebuilds of the same 100-escrow watchdog batch, with
  one collecting listener subscribed to every escrow: 40 overdue
  escrows EXPIRE and exactly 40 notifications arrive, each
  carrying the appended EXPIRE entry field for field against that
  escrow's history tail and the executor's report entry. Outside
  the timed loop, a failure-isolated VERIFIED overdue escrow is
  pinned to zero notifications with the batch still expiring the
  rest, and an unsubscribe-before-the-executor run is pinned to
  zero notifications with all 40 still expiring. README Benchmarks
  prose and the full 76-row table refreshed from this run (new
  row ~535.8 ops/sec, Node v24.22.1). No source change: the
  combination was previously unmeasured, not unimplemented.
  README test counts unchanged (1029).

- Benchmark `actOnStaleEscrows` x `subscribe` notification row
  (2026-10-31, backlog #749): `bench/bench.ts` measures the #735
  test row as a cost path — one measured op is one batch action
  over fresh rebuilds of the same 100-escrow watchdog batch, with
  one collecting listener subscribed to every escrow: 70 stale
  escrows EXPIRE and exactly 70 notifications arrive, each
  carrying the appended EXPIRE entry field for field against that
  escrow's history tail and the executor's report entry. Outside
  the timed loop, a notify-only action is pinned to zero
  notifications with all 70 stale escrows still acted, and an
  unsubscribe-before-the-executor run is pinned to zero
  notifications with all 70 still expiring. README Benchmarks
  prose and the full 75-row table refreshed from this run (new
  row ~365.7 ops/sec, Node v24.22.1). No source change: the
  combination was previously unmeasured, not unimplemented.
  README test counts unchanged (1029).

- Benchmark `deliverSettlementWebhookToMany` fan-out x
  `SettlementEventDedupe` receiver-flow row (2026-10-30, backlog
  #745): `bench/bench.ts` measures the #741 test row as a cost
  path and the escrow-side peer of dataquest #744 — one measured
  op is two fan-outs of the same fresh eventId to the 4 fixed
  endpoints through a fake global fetch (immediate 200, no
  network): the first fan-out delivers 4 / fails 0 with every
  endpoint's copy verifying under its own secret and recording as
  a first sighting in that endpoint's own dedupe, and the
  redelivery delivers 4 / fails 0 again, verifies again, and
  reports duplicate on all four dedupes. One measured op records
  exactly one id per dedupe under a fixed injected clock at
  capacity 100,000, so 3,200 warmup + timed ops stay far under
  the cap with nothing expiring or evicted in the timed loop.
  README Benchmarks prose and the full 74-row table refreshed
  from this run (new row ~2,238 ops/sec, Node v24.22.1). No
  source change: the combination was previously unmeasured, not
  unimplemented. README test counts unchanged (1029).

- `deliverSettlementWebhookToMany` x `SettlementEventDedupe`
  endpoint-isolation coverage (2026-10-30, backlog #741):
  `test/webhookFanoutDedupe.test.ts` pins the fan-out receiver
  semantics, mirroring dataquest #740: one fan-out to 4 loopback
  endpoints leaves every receiver accepting its own
  per-endpoint-signed copy as a first sighting with each dedupe at
  size 1 despite the shared eventId, re-delivery to the same
  endpoint reports duplicate on all four receivers with per-receiver
  stats hits 1 / misses 1, an eventId recorded at endpoint A alone
  does not make the same eventId a duplicate at endpoint B while
  untouched endpoints C and D stay at size 0, a tampered delivery
  verifies false and records nothing so the true delivery is still
  first-seen, and A's wire body presented to B's receiver is
  rejected and leaves B's dedupe untouched. No source change: the
  combination was previously untested, not unimplemented. README
  test counts realigned to the true suite total (1024 → 1029).

- `expireOverdueEscrows` x `subscribe` combination coverage
  (2026-10-30, backlog #739): `test/expireOverdueSubscribe.test.ts`
  pins the deadline-watchdog executor's notification behaviour,
  mirroring #735 on the deadline path (the executor dispatches
  `EXPIRE` itself, with no actor, rather than running a caller
  supplied action): a successful executor EXPIRE notifies exactly
  once with an entry equal to the history tail and the executor
  report entry, a batch notifies only its attempted escrows while
  not-overdue, deadline-free and terminal escrows stay silent, a
  VERIFIED or DISPUTED overdue escrow fails per-escrow with zero
  notifications and untouched state/history while the batch keeps
  going, a gated escrow reports the no-actor policy error with zero
  notifications, unsubscribing before the executor still expires
  silently, a throwing listener stays isolated with its peer still
  notified, an authorized manual dispatch after a refusal still
  notifies, and a notification entry is a frozen detached copy that
  cannot rewrite the audit history. No source change: the
  combination was previously untested, not unimplemented. README
  test counts realigned to the true suite total (1015 → 1024).

- `actOnStaleEscrows` x `subscribe` combination coverage
  (2026-10-30, backlog #735): `test/staleActionSubscribe.test.ts`
  pins the watchdog executor's notification behaviour, mirroring
  dataquest #732 with no default action (the action is caller
  supplied): an executor EXPIRE notifies exactly once with an entry
  equal to the history tail and the executor report entry, a batch
  notifies only its acted escrows while fresh and terminal escrows
  stay silent, a policy refusal and a failed VERIFIED transition
  report per-escrow errors with zero notifications and untouched
  state/history, a notify-only action acts with no entry and no
  notification, unsubscribing before the executor still expires
  silently, a throwing listener stays isolated with its peer still
  notified, and an authorized manual dispatch after a refusal still
  notifies. No source change: the combination was previously
  untested, not unimplemented. README test counts realigned to the
  true suite total (1004 was 3 behind after backlog #734).

- Benchmark `verifySettlementWebhook` x `SettlementEventDedupe`
  receiver-flow row (2026-10-30, backlog #731): `bench/bench.ts` now
  measures the #725 test row as a cost path — one measured op is
  three deliveries against a dedicated dedupe under a fixed injected
  clock at capacity 100,000: a first sighting that verifies and
  records as new, a redelivery that verifies again but reports
  duplicate, and a tampered body that fails verification and never
  reaches the dedupe step, proven by the tampered delivery's claimed
  id still recording as new afterwards. The verify step reuses the
  fixed signed webhook and its signature; the dedupe step uses
  per-iteration synthetic ids standing in for `payload.eventId`,
  because the fixed body's own id can only be first-seen once. New
  row measured at 33,139 ops/sec (30.18 µs/op) on Node v24.22.1;
  README Benchmarks prose and the full 73-row table refreshed from
  this run. Bench-only change: no source change.

- Benchmark `dispatchArbitration` x rolePolicy row (2026-10-30,
  backlog #728): `bench/bench.ts` now measures the #719 combination
  as a cost path — a DISPUTED escrow with `ARBITRATE_RELEASE`
  allowlisted to moderator, rebuilt via `Escrow.fromHistory` from
  its fixed 2-entry prefix with the policy installed through the
  `fromHistory` opts, plus a threshold-reached 5/9 quorum rebuilt
  on every iteration. Every timed iteration pins a contributor
  arbitration dispatch rejected with the exact
  actor-not-authorized error leaving state, history, and quorum
  count untouched, and a moderator arbitration dispatch advancing
  to RELEASED with one pinned entry and an intact hash chain;
  a below-threshold quorum is pinned once outside the timed loop
  to the quorum error, never the policy error. New row measured
  at 2,662 ops/sec (375.68 µs/op) on Node v24.22.1; README
  Benchmarks prose and the full 72-row table refreshed from this
  run. Bench-only change: no source change.

- Receiver-flow coverage for `verifySettlementWebhook` +
  `SettlementEventDedupe` (2026-10-30, backlog #725):
  `test/webhookVerifyDedupe.test.ts` pins the README receiver order —
  verify the raw body first, only then `checkAndRecord(eventId)`: a
  first delivery processes, a re-delivery verifies but is dropped as a
  duplicate, a tampered or wrong-secret delivery is rejected without
  touching the dedupe store (so the genuine delivery of that `eventId`
  afterwards is still a first sighting), and the same `eventId` counts
  as unseen again once its TTL expires. No source change: the
  combination was previously untested, not unimplemented.

- Benchmark `deliverSettlementWebhookToMany` fan-out maxRetryDelayMs row
  (2026-10-30, backlog #722): `bench/bench.ts` now measures the #716
  combination as a cost path — one fan-out to 4 endpoints under a
  call-level `maxRetryDelayMs` of 50, with one endpoint answering 429
  with a one-year `Retry-After: 31536000` hint on its first attempt and
  200 on the retry while the other three answer 200 immediately. Every
  timed iteration pins the aggregate (delivered 4 / failed 0),
  per-endpoint results in input order (hinted attempts 2 / status 200,
  healthy attempts 1 / status 200), per-endpoint fetch call counts
  (2 / 1 / 1 / 1), and exactly one recorded backoff wait equal to the
  50 ms cap, proving the call-level cap passes through the fan-out to
  the per-endpoint delivery. Bench-only change: no source change.
- `deliverSettlementWebhookToMany` x maxRetryDelayMs combination tests
  (2026-10-29, backlog #716):
  `test/webhookFanoutMaxRetryDelay.test.ts` pins the combination the
  fan-out and single-endpoint cap suites never tested together — a
  call-level cap clamps a runaway `Retry-After` hint on the one hinted
  endpoint while the other three answer 200 on their first attempt, a
  per-endpoint cap overrides the call-level cap for that endpoint only,
  two hinted endpoints clamp independently to their own caps with
  results in input order and per-endpoint attempt counts, and a
  hint-less 500 follows the exponential backoff schedule (100ms, then
  200ms) even with a 10ms cap, proving the cap clamps hints only.
  Pure test commit: no source change.
- `actOnStaleEscrows` x rolePolicy combination tests (2026-10-29,
  backlog #713): `test/actOnStaleRolePolicy.test.ts` pins the
  combination the batch-executor and RBAC suites never tested together
  — a stale batch where a no-policy escrow and a RELEASE-only-policy
  escrow expire normally while an EXPIRE-listed escrow fails per-item
  with the verbatim actor wording
  `actor not authorized for EXPIRE: "watchdog" is not in [ops-lead]`
  (the stale executor runs the caller's action verbatim, so the
  wording tracks the action's actor — unlike #706, where the executor
  itself dispatches with no actor and the failure is the missing-actor
  wording, and unlike dataquest's executor, which dispatches with a
  `system` actor); an allowlisted actor expires the gated escrow with
  its audit entry intact, a blocked run consumes no sequence number
  and leaves the policy in place, an action throw and a policy
  rejection carry distinguishable errors, and transition legality
  still runs before RBAC (a VERIFIED stale escrow fails with the
  transition error, not the authorization error). Pure test commit:
  no source change.
- Settlement report x CSV after a top-up (2026-10-29, backlog #708):
  `test/settlementReportTopup.test.ts` pins the combination the
  top-up and CSV suites never tested together — a released escrow
  funded 10000 + 630 renders a report and CSV on the FUND total
  10630 (creator 10098.50 / platform 531.50 at 5% pro fee), the CSV
  parses back to the same subset and re-renders byte-identically,
  a deposit disagreeing with the FUND total never reaches CSV
  rendering, and an amount-less FUND pins the honest split:
  `depositAmountFromHistory` refuses fail-fast while
  `buildSettlementReport` keeps its documented caller-responsible
  fallback, so such a CSV TOTAL is the caller's number, not an
  audit-proven sum. Pure test commit: no source change.
- `expireOverdueEscrows` x rolePolicy combination tests (2026-10-29,
  backlog #706): `test/expireOverdueRolePolicy.test.ts` pins the
  combination the batch-executor and RBAC suites never tested together
  — a mixed overdue batch where a no-policy escrow and a
  RELEASE-only-policy escrow expire normally while an EXPIRE-listed
  escrow fails per-item with the verbatim missing-actor error
  `actor not authorized for EXPIRE: policy requires an actor in
  [ops-lead]` (the escrow executor dispatches with `{ at: now }` and
  no actor, unlike dataquest's `system`-actor executor, so the
  wording is deliberately not dataquest's `"system" is not in [...]`);
  the blocked escrow leaves no history residue and does not block
  later escrows, can still be expired manually by an allowlisted
  actor with no sequence gap, a multi-role EXPIRE policy blocks the
  executor but admits either listed role manually, a policy-listed
  escrow that is not overdue is never attempted, and a VERIFIED
  overdue escrow with an EXPIRE policy still fails with the
  transition error because RBAC runs after transition legality.
  Pure test commit: no source change.
- Benchmark `deliverSettlementWebhookToMany` fan-out jitterMs row
  (2026-10-29, backlog #694): `bench/bench.ts` now measures the
  #665 `jitterMs` option crossed with fan-out as a cost path — every
  timed pass runs two fan-outs to 4 endpoints (one flaky endpoint on
  a 500, 500, 200 script plus three endpoints answering 200
  immediately; backoffMs 100, retries 2), the jittered fan-out with
  its two backoff waits inside [100, 1100] and [200, 1200] and the
  zero-jitter control with waits exactly [100, 200]. Every timed
  iteration also pins the aggregate (delivered 4 / failed 0),
  per-endpoint results in input order (flaky attempts 3 / status 200,
  healthy attempts 1 / status 200), per-endpoint fetch call counts
  (3 / 1 / 1 / 1), and per-endpoint signature verification under each
  endpoint's own secret. The waits are recorded with the same
  `setTimeout` wrapper as the #680 row (only timers created inside
  `sleepAbortable` count, shortened to 0 ms, wrapper restored after
  every fan-out). Outside the timed loop a stubbed `Math.random`
  sequence [0, 0.5] pins the jittered waits to exactly [100, 700] and
  the zero-jitter waits to exactly [100, 200], with the stub's restore
  asserted. This run: 118.3 ops/sec (8451.07 µs/op). The README
  Benchmarks table is refreshed from this run. Bench item only: no
  unit tests added, no source change.
- Top-up x maxDeposit combination tests (2026-10-28, backlog
  #682): `test/topupMaxDeposit.test.ts` pins the combination at a
  realistic scale — cap 10000, initial FUND 9000, an over-cap top-up
  of 2000 rejected with the verbatim `deposit cap exceeded` error and
  no locked/history residue, then an exact-cap top-up of 1000
  recovering cleanly (rejected attempts consume no sequence number);
  once at the cap any further positive top-up is rejected, and the
  cap is cumulative across several top-ups (5000 + 3000, then 3000
  rejected, then 2000 to the cap). Pure test commit: no source
  change. Honest correction to the backlog note: `maxDeposit.test.ts`
  already pinned an exact-cap top-up at 700 + 300, so the new
  coverage is the rejection-then-exact-cap-recovery order and the
  multi-top-up cumulative path, not the exact-cap top-up itself.
- Fan-out x secret rotation combination tests (2026-10-28, backlog
  #681): `test/webhookFanoutRotation.test.ts` pins the combination the
  fan-out and rotation suites never tested together — one settlement
  event fanned out via `deliverSettlementWebhookToMany` to a legacy
  endpoint (old secret) and a migrated endpoint (new secret) carries
  byte-identical bodies with per-endpoint signatures, and both copies
  verify under the receiver's `{ secrets: [new, old] }` candidate list
  in either order; a new-only list rejects the legacy copy while still
  accepting the migrated copy (no masking), all-wrong candidates and
  malformed signatures fail closed for both copies, tampered bodies
  fail on both the raw-wire and object paths, and a failing legacy
  endpoint (500, retried) neither blocks nor masks the migrated
  endpoint's verification. Pure test commit: no source change.
- Benchmark `deliverSettlementWebhook` jitterMs backoff row (2026-10-28,
  backlog #680): `bench/bench.ts` now measures the #665 `jitterMs` option
  as a cost path — every timed pass runs two deliveries over a fake fetch
  answering 500, 500, 200 (backoffMs 100, retries 2), the jittered delivery
  with its two backoff waits inside [100, 1100] and [200, 1200] and the
  zero-jitter control with waits exactly [100, 200]. The delivery layer
  exposes no sleep injection, so the waits are recorded by a `setTimeout`
  wrapper installed for each delivery only (the #679 demo technique): it
  keeps only timers created inside `sleepAbortable` and shortens those
  timers to 0 ms, so the row measures delivery logic, not a wall-clock
  backoff, and the wrapper is restored after every delivery. Outside the
  timed loop a stubbed `Math.random` sequence [0, 0.5] pins the jittered
  waits to exactly [100, 700] and the zero-jitter waits to exactly
  [100, 200], with the stub's restore asserted. The README Benchmarks
  table is refreshed from this run. Bench item only: no unit tests added,
  no source change.
- CLI demo `deliverSettlementWebhook` jitter backoff segment (2026-10-28, backlog
  #679): the demo now shows the #665 `jitterMs` option over a loopback
  server - the main webhook delivered on a 500/500/200 script under
  `backoffMs: 10, jitterMs: 50` succeeds in 3 attempts with the 2 backoff
  waits inside [10, 60] and [20, 70], and the same script under `jitterMs: 0`
  succeeds in 3 attempts with waits exactly [10, 20]; both paths capture 3
  byte-identical bodies whose signature verifies under the demo secret, so
  jitter is shown spreading waits only, never changing the signed payload
  or the eventId. The waits are recorded by a `setTimeout` wrapper that
  keeps only timers created inside `sleepAbortable` (per-attempt timeout
  timers and transport timers are filtered out by their creation stack),
  installed for the two deliveries only and restored afterwards, and the
  random draws are never printed - only their intervals - so the new
  closing section prints byte-identically across runs. `DemoResult` gains
  `jitterResult`, `jitterSleeps`, `jitterCalls`, `jitterBodyVerifies`,
  `jitterExactResult`, `jitterExactSleeps`, `jitterExactCalls`, and
  `jitterExactBodyVerifies`, guarded by a fail-fast demo self-check; the
  fan-out limit segment is no longer the demo's last section.
  `test/demo.test.ts` (2 cases).
- Settlement webhook payload × top-up coverage (2026-10-28, backlog
  #671): `test/webhookTopup.test.ts` (7 cases) pins the combination the
  `webhooks` and `settlementWebhooksBatch` suites never exercised — that
  after two FUNDs (10000 + 630 top-up) the webhook payload `deposit`
  equals the summed locked total (10630), matching the report and the
  ledger parties, that a caller deposit equal to the first FUND only or
  the last FUND only is rejected with the FUND-total mismatch error, that
  a single-FUND escrow is unchanged, that a FUND recorded without an
  amount keeps the report's caller-deposit behavior while
  `depositAmountFromHistory` still fails fast, and that tampering the
  summed deposit breaks signature verification. No source change: the
  sum semantics landed with #43.
- Arbitration dispatch × quorum approval expiry coverage (2026-10-28, backlog
  #668): `test/arbitrationQuorumExpiry.test.ts` (6 cases) pins the
  interaction the separate `quorumExpiry` and `arbitrationQuorum` suites
  left untested — that `dispatchArbitration` reads the quorum's live
  counting views, so approvals aging out of `maxApprovalAgeMs` refuse
  arbitration with `arbitration requires quorum: <counted>/<threshold>
  approvals` and leave state/history untouched (full expiry 0/5 and
  staggered expiry 4/5), that re-approval after expiry restores the
  dispatch, that the inclusive expiry boundary still allows it, that an
  expiry-gated rejection does not consume an `idempotencyKey`, and that
  a windowless quorum is unaffected by clock advances. No source change:
  the gate already delegated to `hasQuorum()` / `approvalCount()`.
- Settlement webhook delivery `jitterMs` retry jitter (2026-10-28, backlog
  #665): `DeliverWebhookOptions.jitterMs` (default 0, preserving the exact
  deterministic backoff schedule) adds a `Math.random() * jitterMs` spread
  on top of each exponential backoff wait, so endpoints that failed
  together do not retry in lockstep; a 429 `Retry-After` hint is still
  waited exactly with no jitter added. `deliverSettlementWebhookToMany`
  forwards the option call-level and per endpoint (a per-endpoint
  `jitterMs` overrides the call-level value, including 0 cancelling it),
  an invalid value throws the existing `cannot deliver settlement
  webhook: …` configuration error before any request (call-level) or
  fails only its own endpoint (per-endpoint), and the README delivery
  section documents the default-0, no-uniformity-guarantee, and
  no-cross-process-coordination limits. `test/webhookDeliveryJitter.test.ts`
  (10 cases: default-0 schedules on the 5xx and network-error paths,
  stubbed-`Math.random` spread, exact `Retry-After` hint, invalid values,
  and fan-out overrides).
- Benchmark `deliverSettlementWebhook` loopback header-check path (2026-10-27, backlog
  #651): the bench now times the #567/#576 delivery-header contract over a real
  loopback HTTP server instead of a fake fetch — every iteration delivers the fixed
  signed webhook with a 500-then-200 script (retries 1, backoffMs 0) and pins both
  attempts' `X-Event-Id` and `Idempotency-Key` equal to the body `eventId` and
  identical across the retry, with the signed body and `X-Signature` unchanged;
  outside the timed loop a forged header value is pinned not to break body
  verification (headers are transport hints, not signature-covered) and a body with
  a mutated `eventId` is pinned to fail verification. The README benchmark table is
  refreshed from this run with the new row added
  (281.5 ops/sec, 3552.63 µs/op).
- Benchmark `deliverSettlementWebhookToMany` fan-out limits path (2026-10-27, backlog
  #650): the bench now times the #630 `maxEndpoints` / `overallDeadlineMs`
  guards as a cost path — every iteration runs a 3-endpoint batch under
  `maxEndpoints: 2` (pinned cap error before any request, 0 fetch calls)
  and a fast + hanging pair under a bench-local `overallDeadlineMs: 50`
  with a 10,000 ms per-attempt timeout and retries 0 (fast result kept,
  hanging endpoint reports the pinned deadline error after exactly 1
  attempt, aggregate delivered 1 / failed 1 with `deadlineExceeded: true`),
  with an invalid `maxEndpoints: 0` and a cap-equal batch pinned once
  outside the timed loop. The README benchmark table is refreshed from
  this run with the new row added
  (18.7 ops/sec, 53523.05 µs/op).
- CLI demo `deliverSettlementWebhookToMany` fan-out limit segment (2026-10-27, backlog
  #649): the demo now shows the #630 guards over a loopback server - 3
  endpoints under `maxEndpoints: 2` throw the pinned cap error before any
  request (0 loopback requests), and under `overallDeadlineMs: 100` with a
  10,000 ms per-attempt timeout a fast endpoint keeps
  `{ok: true, attempts: 1, status: 200}` while a hanging endpoint reports
  the pinned deadline error after 1 attempt, aggregate delivered 1 /
  failed 1 with `deadlineExceeded: true`. `DemoResult` gains
  `fanoutLimitCapError`, `fanoutLimitDeadlineResult`, and
  `fanoutLimitCalls`, guarded by a fail-fast demo self-check; the new
  segment is the demo's last section and prints byte-identically across
  runs (ports are never printed). `test/demo.test.ts` (2 cases).
- Benchmark `dispatch rolePolicy` RBAC path (2026-10-27, backlog
  #632): the bench now times the gated-arbitration dispatch a
  webhook-driven dispatcher actually pays — a fresh DISPUTED
  escrow with `ARBITRATE_RELEASE` allowlisted to `moderator`,
  rebuilt on every iteration (dispatch mutates it), with a
  `contributor` dispatch rejected by the exact
  `actor not authorized for ARBITRATE_RELEASE` error leaving
  the history at 2 entries and a `moderator` dispatch then
  advancing to RELEASED with one entry pinned field for field
  (seq 3, DISPUTED -> RELEASED, actor `moderator`) and an
  intact hash chain, plus an actor-less rejection pinned once
  outside the timed loop. The README benchmark table is
  refreshed from this run with the new row added
  (4,346 ops/sec, 230.09 µs/op).
- Settlement webhook fan-out limits (2026-10-26, backlog #630):
  `DeliverSettlementWebhookToManyOptions` gains `maxEndpoints` (more
  endpoints than the cap throws before any request, zero fetch calls)
  and `overallDeadlineMs` (one wall-clock budget for the whole
  fan-out: the timer aborts every in-flight endpoint through a
  deadline signal composed with each endpoint's own signal, so a
  per-endpoint signal override cannot outrun the deadline; a
  deadline-stopped endpoint reports the deadline timeout error and
  the aggregate result gains `deadlineExceeded: true`, while
  already-completed endpoints keep their results). Invalid values
  fail fast as caller configuration errors. `test/webhookFanoutLimits.test.ts`
  (8 cases).
- Benchmark `expireOverdueEscrows` result-entry audit check (2026-10-26,
  backlog #625): `checkExpireOverdueResults` now also verifies each
  successful result's `entry` against that escrow's history last entry
  field for field (seq/event/from/to/at), so the cited audit record
  cannot drift from the history itself. The benchmark table is not
  refreshed for this change: the added assertion does not change the
  measured paths, only strengthens the per-iteration self-check.
- Benchmark `renderReportJson` rendering path (2026-10-26, backlog
  #619): the bench now times the API/storage export over the same
  golden released report the CSV row renders — the structural shape
  check plus `JSON.stringify`, with every iteration re-checking the
  parsed JSON against the golden report's amount fields and pinning
  amounts as numbers (creator inflow `10098.5`, not the CSV's
  two-decimal text), and a non-finite creator inflow pinned to the
  exact render error outside the timed loop. The README benchmark
  table is refreshed from this run with the new row added.
- CLI demo `expireOverdueEscrows` audit-entry segment (2026-10-26,
  backlog #615): the deadline watchdog section now prints each
  result's `entry` citation — the successful FUNDED expiry cites
  `entry seq 2 EXPIRE FUNDED -> EXPIRED at 2026-03-09T09:00:00.000Z`
  (identical to the escrow history's last entry), the failed VERIFIED
  attempt explicitly cites no entry — and `DemoResult` gains
  `deadlineExpireEntryRefs` carrying those citations, guarded by a
  fail-fast demo self-check that fails the demo if any entry drifts
  from the history's last entry. The previously printed outcome lines
  are unchanged.
- CLI demo settlement report CSV import segment (2026-10-26, backlog
  #609): the demo now shows `parseSettlementReportCsv` reading the
  just-exported report CSV back — the parsed CSV-carried subset
  matches the report's party ledgers field for field and re-renders
  byte-identically — and a damaged copy whose TOTAL inflow is 1
  higher than the party-row sum is rejected with the pinned
  `cannot parse settlement report CSV: TOTAL row inflow 10631 does
  not equal the sum over party rows 10630` message. The segment
  states the honest limit plainly: the CSV never carried the deposit
  breakdown, settlement parameters, `releasePath`, `eventCount`, or
  audit window, so the import does not reconstruct them, and the
  import is structural validation only, not a re-verification of the
  audit chain.
- Benchmark `parseSettlementReportCsv` round-trip import path
  (2026-10-26, backlog #610): the bench now times the receiving end
  of the spreadsheet hop over the same golden released report CSV
  the demo round-trips — RFC 4180 record parsing plus the structural
  and TOTAL-row self-consistency checks, with every iteration
  re-checking the parsed subset field for field against the golden
  report's CSV-carried fields and re-rendering byte-identically
  through `renderReportCsv`, a TOTAL-mismatched copy pinned to the
  exact import error and two parses pinned to independent object
  graphs outside the timed loop. The README benchmark table is
  refreshed from this run with the new row added.
- Benchmark `parseSettlementReportJson` round-trip import path
  (2026-10-26, backlog #606): the bench now times the receiving end
  of the API/storage hop over the same golden released report JSON
  the demo round-trips — JSON parsing plus the structural shape
  check, with every iteration re-checking the parsed report
  deep-equals the golden report and re-renders byte-identically
  through `renderReportJson`, a parties-less copy pinned to the
  exact import error and two parses pinned to independent object
  graphs outside the timed loop. The README benchmark table is
  refreshed from this run with the new row added.
- CLI demo `Idempotency-Key` header segment (2026-10-26, backlog
  #603): the demo now shows the standard payment-gateway header
  `deliverSettlementWebhook` carries, over a real loopback server
  instead of a scripted fake — the main webhook delivered to a
  500-then-200 endpoint succeeds after exactly one retry with
  `Idempotency-Key` identical to the body `eventId` on both attempts,
  and the same two requests carry `X-Event-Id` equal to that same
  body `eventId`, so the two headers coexist on one wire keyed to
  the one logical event. The loopback port is never printed, so
  demo output stays byte-identical across runs; the header's
  transport-hint-only status (not covered by the signature) is
  stated in the segment's note line.
- Settlement report CSV round-trip import `parseSettlementReportCsv`
  (2026-10-25, backlog #600): the inverse of `renderReportCsv`, with an
  RFC 4180 record parser and cross-checks (exact header, one row per
  party role, same `escrowId`/`outcome` on every row, finite two-decimal
  amounts, party `net` equal to `inflow − outflow`, `TOTAL` row equal to
  the party-row sums) — anything else throws
  `cannot parse settlement report CSV: …`. Deliberate, documented limit:
  the CSV carries no deposit breakdown, settlement parameters,
  `releasePath`, `eventCount`, or audit window, so the import returns
  the CSV-carried subset (`SettlementReportCsv`) and does not invent
  those fields; a parsed value re-renders byte-identically through
  `renderReportCsv`, whose parameter type now also accepts that subset.
  Import is structural validation only, not a re-verification of the
  audit chain.
- CLI demo settlement report JSON import segment (2026-10-25, backlog
  #597): the demo now shows `parseSettlementReportJson` reading the
  just-exported report JSON back — the parsed report deep-equals the
  original and re-renders byte-identically — and a damaged copy with
  the `parties` field removed rejected with `cannot parse settlement
  report JSON: parties must be a non-empty array`, so a party-less
  document never becomes a plausible-looking report. The import is
  structural validation only, not a re-verification of the audit chain.
- CLI demo `X-Event-Id` header segment (2026-10-25, backlog #594):
  the demo now shows the transport header `deliverSettlementWebhook`
  carries, over a real loopback server instead of a scripted fake —
  the main webhook delivered to a 500-then-200 endpoint succeeds
  after exactly one retry with `X-Event-Id` identical to the body
  `eventId` on both attempts, and a two-endpoint fan-out shows each
  endpoint's header equal to the one shared body `eventId` (one
  logical event, not one eventId per endpoint). The loopback port
  is never printed, so demo output stays byte-identical across
  runs; the header's transport-hint-only status (not covered by
  the signature) is stated in the segment's note line.
- Settlement report JSON round-trip import `parseSettlementReportJson`
  (2026-10-25, commit 734dcc4, backlog #591): the inverse of
  `renderReportJson`, applying the same structural shape check in the
  other direction — unparseable text, non-report JSON values, empty
  `escrowId`, illegal `outcome`, empty `parties`, unknown party roles,
  and non-finite money figures (including `null`, which is what
  non-finite figures become after a plain `JSON.stringify`) all throw
  `cannot parse settlement report JSON: …`; a parsed report re-renders
  byte-identically. Import is structural validation only, not a
  re-verification of the audit chain (chain verification still belongs
  to `verifyHistoryChain`). The shared shape check was hardened in the
  same change: a `null` settlement/deposit figure previously slipped
  through (only non-finite numbers were rejected); every money field
  must now be a finite number.

- New benchmark path `renderReportCsv (released report, 4 parties)`:
  the same fixed golden released report the `#582` demo section
  prints as CSV (deposit 10,630, released via VERIFY_PASS → RELEASE,
  4 party rows) rendered on every iteration and checked against the
  hand-written 6 lines — header
  `escrowId,outcome,role,inflow,outflow,net`, one row per party in
  report order, and the TOTAL row — with the TOTAL columns
  additionally re-derived from the party rows themselves on every
  iteration, so the check pins the CSV's self-consistency claim (the
  TOTAL row sums the rows above it) rather than only the pinned
  TOTAL line. A premise correction, pinned in the bench rather than
  assumed: `renderReportCsv` itself performs no shape validation
  (unlike `renderReportJson`'s `assertReportShape`) — a hand-built
  report with a non-finite party amount renders the literal string
  `Infinity`, it does not throw — so the illegal-report fail-fast
  probe pins the gate that actually guards the CSV path, at report
  construction: `buildSettlementReport` refuses a deposit that
  disagrees with the FUND total recorded in the audit history, with
  the exact message pinned
  (`cannot build settlement report for BENCH-001: deposit 10631 does
  not match the FUND total 10630 recorded in the audit history`).
  The renderer's missing shape check is a real gap, left for a
  follow-up item rather than papered over by this bench. A mutation
  probe (corrupting the hand-pinned TOTAL row expectation) fails the
  bench at fixture load with the exact self-check error, confirming
  the pin is live. The run measured ~120,096 ops/sec (~8.33 µs/op)
  for this row. The new row joins the README benchmark table, with
  the whole table refreshed from the same real run. No network, no
  randomness, no wall clock.

- The CLI demo now prints the main settlement report as JSON next to
  its CSV form: `renderReportJson(report)` on the same released
  report, with the demo asserting the parsed JSON matches the report
  field for field with amounts as JSON numbers (not CSV strings) and
  that a copy with a non-finite `totalInflow` is rejected with
  `cannot render settlement report as JSON: …` before printing — a
  mismatch fails the demo instead of printing an inconsistent export.
  `test/demo.test.ts` (2 cases).

- The CLI demo now prints the main settlement report as CSV next to
  its prose form: `renderReportCsv(report)` on the same released
  report, with the demo asserting the header
  `escrowId,outcome,role,inflow,outflow,net`, one row per party, and a
  `TOTAL` row summing the party rows to the report totals before
  printing — a mismatch fails the demo instead of printing an
  inconsistent export. `test/demo.test.ts` (2 cases).

- `renderReportJson(report)` renders a settlement report as JSON for
  programmatic consumers (bookkeeping APIs, databases): `JSON.stringify`
  of the report itself, carrying exactly the `SettlementReport` fields
  with amounts as JSON numbers, not two-decimal strings as in
  `renderReportCsv`; a non-report value or a non-finite money figure
  throws `cannot render settlement report as JSON: …` instead of
  serializing (`JSON.stringify` alone would silently turn
  `Infinity`/`NaN` into `null`). `test/settlementReportJson.test.ts`
  (10 cases).

- `deliverSettlementWebhook` now sends an `Idempotency-Key` header on
  every attempt, equal to the payload's `eventId` (identical across
  retries; fan-out endpoints share the same logical eventId, so they
  share the same header value). There is no opt-out. Like
  `X-Event-Id`, it is a transport-layer idempotency hint only — it is
  not covered by the signature, so receivers must verify the signature
  and then trust the body's `eventId`, never the header.
  `test/webhookIdempotencyKeyHeader.test.ts` (8 cases).

- `StaleEscrowActionResult` now carries the appended audit entry on
  success: `actOnStaleEscrows()` fills `entry` with a frozen,
  detached copy of the escrow's last history entry when the action
  appended to the history (history growth across the action is the
  test, mirroring dataquest's `StaleActionResult`); notify-only
  actions leave the field absent, and failed actions leave it absent
  even if the action dispatched before throwing, preserving the
  previous result shape. `test/staleEscrowActionEntry.test.ts`
  (10 cases).

- `deliverSettlementWebhook` now sends an `X-Event-Id` header on every
  attempt, equal to the payload's `eventId` (identical across retries;
  fan-out endpoints each carry the shared logical event's id). The
  header is a transport-layer deduplication hint only — it is not
  covered by the signature, so receivers must verify the signature and
  then trust the body's `eventId`, never the header.
  `test/webhookEventIdHeader.test.ts` (6 cases).

- `renderReportCsv(report)` renders a settlement report as CSV for
  bookkeeping/reconciliation imports: header
  `escrowId,outcome,role,inflow,outflow,net`, one row per party in fixed
  sponsor/creator/platform/referrer order (zero-amount parties included),
  amounts at exactly two decimals with no thousands separators, and a
  final `TOTAL` row summing the party rows; string fields use RFC 4180
  escaping. `test/settlementReportCsv.test.ts` (10 cases).

- `ExpireOverdueResult` now carries the appended EXPIRE audit entry on
  success: `expireOverdueEscrows()` fills `entry` with a frozen,
  detached copy of the escrow's last history entry (the history getter
  already returns frozen copies), so an expiry operations report can
  cite the entry without re-reading `escrow.history`; failed outcomes
  leave the field absent, preserving the previous result shape.
  `test/expireOverdueEntry.test.ts` (6 cases).

- `buildSettlementWebhooks` now detects a repeated `eventId` inside a
  batch: the batch records the `eventId`s it has successfully signed,
  and a later report whose factory returns an already-issued id fails
  as `{ escrowId, error }` with
  `duplicate eventId "<id>" in batch: eventIds must be unique within
  a batch` — it is never signed, and later reports are still
  attempted (per-item isolation). Only issued ids are recorded, so a
  report whose build fails (empty/non-string factory value,
  structurally broken report) never claims its id, and forwarded
  error entries from `buildSettlementReports` consume no id.
  Previously a factory bug (counter reset, fixed value) shipped two
  signed webhooks under one `eventId`, and the receiver's
  `SettlementEventDedupe` would drop the second settlement as an
  apparent duplicate while the sender believed it delivered.
  `test/settlementWebhooksBatch.test.ts` (8 cases).

### Fixed

- `buildSettlementWebhooks` now rejects a repeated `escrowId` in the
  batch (2026-11-09, backlog #999): the batch previously signed two
  webhooks with different `eventId`s for one settlement whenever the
  same report appeared twice in the results list, and a receiver
  deduplicating on `eventId` could not tell they were the same
  settlement — the same hole `buildSettlementReports` closed at
  backlog #993, which this batch entry bypasses when results are
  hand-assembled. A duplicate now fails the whole batch closed
  before anything is signed, throwing an error naming every distinct
  duplicate id; the single-report `buildSettlementWebhook` is
  unaffected. 10 new tests in
  `test/settlementWebhooksBatchDuplicateEscrowId.test.ts`.

- `expireOverdueEscrows` now attributes its EXPIRE dispatch to the
  `system` actor (2026-11-07, backlog #965): it previously dispatched
  with no actor at all, so a `requireActor: true` escrow landed
  `{ expired: false, error: "actor required: …" }` instead of
  expiring — the watchdog silently failed its whole purpose on gated
  escrows. The executor now passes the attribution gate, mirroring
  dataquest's `expireOverdueTasks`, and a `rolePolicy` that lists
  EXPIRE must include `system` for the watchdog to get through (a
  refusal now reports `"system" is not in [...]`, per escrow, batch
  continues; allowlisting `system` hands the watchdog the key).
  7 new tests in `test/watchdogRequireActor.test.ts` (including the
  `fromHistory` re-attachment and mixed-batch isolation legs), 1 new
  test in `test/expireOverdueRolePolicy.test.ts`, and the two
  combination tests that pinned the old actor-less wording updated to
  the named-actor wording; README watchdog section documents the
  attribution.

- Dispatch notes and snapshot/history notes are capped at `MAX_NOTE_LENGTH`
  (32,768 characters, 2026-11-06, backlog #937): `dispatch()` and the snapshot parser
  (`fromJSON`/`fromHistory`/`parseEscrowHistory`/`historyFromNdjson`, all
  through `parseEscrowSnapshot`) now reject a note longer than the cap
  with `note must be at most 32768 characters, got N` — the same value
  and wording the dataquest lifecycle already enforces. Before this,
  only the note's type was checked, so an unbounded note could be
  written into the append-only audit history and inflate every
  snapshot/NDJSON export that serializes it verbatim. A rejected
  dispatch appends nothing and does not consume its idempotency key;
  `dispatchArbitration` inherits the cap through `dispatch`, so a
  caller note that overflows once the ` [quorum n/m]` suffix is
  appended is rejected too. `MAX_NOTE_LENGTH` is exported from the
  package entry; README documents the cap and its test count moves
  1351 → 1363 (12 new tests in `test/maxNoteLength.test.ts`).

- `renderReportCsv` now shape-checks its input before rendering
  (2026-10-26, backlog #608): the CSV renderer reuses the shared
  carried-fields core of `assertReportShape` (new internal helper
  `assertReportCsvFields`) under the direction prefix
  `cannot render settlement report as CSV: …`, so a non-object report,
  an empty `escrowId`, an illegal `outcome`, an empty `parties` array,
  an unknown party role, or a non-finite party amount fails fast
  instead of emitting a literal `Infinity`/`NaN` row — the gap the JSON
  renderer (#579/#591) already closed. Only the CSV-carried fields are
  required, and totals/`balanced` are checked when present, so a parsed
  `SettlementReportCsv` still re-renders byte-identically and golden
  released/refunded/expired CSVs are unchanged.
  `test/renderReportCsvShape.test.ts` (13 cases).
- `verifyHistoryChain` now compares keyed (HMAC) audit-chain digests in
  constant time (`timingSafeEqual` with a length guard, via a new
  `constantTimeHexEqual` helper), matching the webhook signature
  verification in `src/webhooks.ts` and the dataquest-side fix (#541):
  an online verifier no longer leaks a per-byte timing signal, and a
  forged digest of the wrong shape (short, long, odd-length, empty, or
  non-hex) fails verification instead of throwing. Unkeyed chains keep
  plain `===` (tamper evidence, not a MAC). SECURITY.md keyed-chain
  section documents the constant-time comparison.
  `test/historyChainTimingSafe.test.ts` (9 cases).

- `expireOverdueEscrows` now pins the screening `now` as the `at` of
  every `EXPIRE` audit entry it dispatches
  (`dispatch("EXPIRE", undefined, undefined, { at: now })`): a fixed
  screening instant yields identical entries across the batch and across
  replays — the dispatch-time wall clock no longer leaks into the audit
  history, closing the honest caveat the demo documented in its source.
  Pinning inherits dispatch's no-backward-clock rule: a `now` earlier
  than an escrow's last history entry lands as per-escrow
  `{ expired: false, error }` and the batch continues (this is the
  documented behavior of the pinned `at`). JSDoc, README Deadlines
  section and demo walkthrough updated; the stale caveats in the demo
  source and tests were replaced with a pinned-`at` assertion
  (`expireEntry.at === DEMO_STALE_NOW`). `test/expireOverdueAt.test.ts`
  (10 cases).

### Added

- `deliverSettlementWebhook` refuses plaintext `http:` by default
  (`DeliverWebhookOptions.allowInsecureHttp`, opt-in): an `http:`
  endpoint URL throws `refusing to POST over plaintext http` before any
  request is made — the signed payload plus the `X-Signature` header are
  replayable over the clear, the remaining transport-layer gap after #84
  closed the 3xx redirect leak. Check order is URL parse -> protocol
  whitelist -> https gate; `https:` URLs are never gated; a non-boolean
  opt-in is a config error. `deliverSettlementWebhookToMany` supports the
  flag per endpoint (`SettlementWebhookEndpoint.allowInsecureHttp`
  overrides the call-level value). Honest limit: the refusal only blocks
  plaintext — no certificate validation, no TLS pinning (README Webhooks
  and SECURITY.md say so). All loopback-http delivery tests opt in
  explicitly; `test/webhookHttpsEnforcement.test.ts` (8 cases).

- Constructor `EscrowOptions` unknown-field fail-closed: `new Escrow(id,
  opts)` now rejects any option key outside
  `requireVerifyEvidence`/`maxDeposit`/`auditKey`/`rolePolicy` with
  `invalid escrow options: unknown option "<name>"`, checked before any
  field is consumed — a typo'd `maxDeposit` (e.g. `maxDepost`) can no
  longer silently disable the deposit-cap risk control. Mirrors the
  snapshot-side whitelist from #132 on the more dangerous side
  (constructor options are live risk controls). `Escrow.fromJSON`'s
  `opts` go through the same constructor, so the restore path is
  covered too. `test/escrowOptionsUnknownFields.test.ts` (10 cases).
  README test count updated to the true 739.

- New demo segment "Deposit cap (maxDeposit risk control)": a branch
  escrow (`demo-cap`, `maxDeposit: 10000`) accepts FUND 9000 (locked
  9000), rejects an over-cap FUND 2000 with the exact pinned error
  `deposit cap exceeded: locked 9000 + new funding 2000 would exceed
  maxDeposit 10000` and zero history residue (state and locked total
  unchanged), then accepts a boundary top-up of 1000 that lands
  exactly on the cap (cent-precision comparison). All three outcomes
  are asserted inside the demo against hand-pinned fixtures
  (`DEMO_DEPOSIT_CAP_*`), `DemoResult` gains `depositCapEscrow`,
  `depositCapLockedTotal`, and `depositCapOverfundError`, and two new
  demo tests pin the printed lines and two-run byte-identical output.
  README test count updated to the true 711.

- New benchmark path `renderReport (refunded + expired, 2 reports)`:
  two fixed non-released reports rendered on every iteration — a
  refunded report over a 4-entry
  FUND/SUBMIT_MILESTONE/DISPUTE/ARBITRATE_REFUND history (escrow
  BENCH-RENDER-REFUND) and an expired report over a 2-entry
  FUND/EXPIRE history (escrow BENCH-RENDER-EXPIRE). Each carries the
  full deposit refunded (sponsor inflow = outflow = 10,630, every party
  net 0, no `releasePath`, balanced, the `Audit:` window line verbatim)
  and both rendered texts are checked against hand-written expected
  lines — header / outcome, the deposit formula line, the sponsor and
  creator rows, the balanced totals line, the `Audit:` window line —
  with the released-only oracle-fee note line pinned absent, so a drift
  in the refunded/expired ledger shapes fails the bench instead of
  silently re-timing a changed output. A mutation probe (corrupting the
  hand-pinned creator net row expectation to a non-0 value) fails the
  bench at fixture load with the exact self-check error, confirming the
  pin is live. The run measured ~522.2 ops/sec (~1,914.88 µs/op) for
  this row. The new row joins the README benchmark table, with the
  whole table refreshed from the same real run. No network, no
  randomness, no wall clock.

- New benchmark path for `dispatch` with `idempotencyKey`: on a
  fresh escrow rebuilt every iteration, FUND of the golden 10630
  with a fresh key k1 at the base instant, the same FUND with k1
  again (the duplicate delivery — the same state returned, the
  history untouched at exactly 1 entry, no seq advance), then
  SUBMIT_MILESTONE with a fresh key k2 (the run measured
  ~17,068 ops/sec, ~58.59 µs/op for this row). Every iteration
  checks both k1 dispatches returning FUNDED, the pinned
  SUBMIT_MILESTONE entry field for field, a history of exactly 2
  entries, and an intact hash chain. Outside the timed loop, a
  cross-event key reuse (a SUBMIT_MILESTONE reusing the FUND key)
  is pinned to the same no-op, and a failed (negative-amount)
  dispatch is pinned to consume no key — the same key retries
  successfully after the input is fixed. A mutation probe
  (corrupting the pinned history-length expectation) fails the
  bench at fixture load, confirming the pin is live. No network,
  no randomness and no wall clock. The
  `dispatch idempotencyKey (key hit/miss)` row joins the README
  benchmark table, with the whole table refreshed from one real
  run.

- New demo segment for staged top-up funding: a separate escrow
  (DEMO-ESC-025) is funded in two instalments — the golden 10630
  first, then a 2000 top-up on the FUNDED self-loop — so
  `depositAmountFromHistory` traces 12630 from the two FUND audit
  entries alone, and the escrow then walks SUBMIT_MILESTONE ->
  VERIFY_PASS -> RELEASE and is settled at 500 bps with no
  referral credits, pinning pro fee 631.50 and net 11998.50 with
  conservation, plus the released report's four party nets
  (sponsor −12630 / creator +11998.50 / platform +631.50 /
  referrer 0, inflows 12630, outflows 12630, balanced). The
  single-FUND golden path never showed staged funding — the
  payment reality top-ups model — and the summation the audit
  trail corroborates is asserted by the demo itself (hand-pinned)
  before printing; the segment sits between the settlement-split
  and NDJSON round-trip segments, the main chain is untouched,
  and `DemoResult` gains `topupEscrow`, `topupTracedDeposit`,
  `topupSettlement` and `topupReport`. Zero network, zero
  randomness, fixed timestamps. README test count 703 → 705.

- New demo segment for the `calculateDeposit` fee-breakdown
  intermediate: the deposit preview line inlines
  `base × multiplier` as a bare product, so this segment shows
  the README formula field by field — the golden vector pins
  `adjustedBaseFee = round2(600 × 1) = 600` with deposit 10630
  as the exact sum of its components, and a second pinned
  fractional-multiplier vector (base 599.99 × 1.25, raw product
  749.9875) pins `adjustedBaseFee = 749.99` with deposit 10779.99
  as the exact components sum, exercising the `round2`
  rounding on the intermediate. The demo itself asserts every
  pinned field before printing (a changed formula or rounding
  regression fails the demo, not just a test), the segment sits
  between the deposit preview and the dispatch steps, and
  `DemoResult` gains `depositBreakdown`, `fractionalFeeInputs`
  and `fractionalDepositBreakdown`. Zero network, zero
  randomness, fixed inputs. README test count 701 → 703.

- New demo segment for the receiver-side dedupe capacity
  bound: a `SettlementEventDedupe` with `maxEntries: 3` on a
  fixed clock records four fixed eventIds — the fourth
  distinct id forces the LRU eviction of the oldest entry
  (counted in `stats().evictions`), and the evicted id
  counts as a new event when seen again, evicting the next
  oldest in turn — pinning verdict order
  `[false, true, false, false, false, false]` and stats
  `{size: 3, hits: 1, misses: 4, evictions: 1}` after the
  first eviction and `{size: 3, hits: 1, misses: 5,
  evictions: 2}` after the re-record; a
  `maxEntries: 0` construction is pinned to throw exactly
  `SettlementEventDedupe: maxEntries must be a positive
  integer`. The segment sits between the dedupe clear
  segment and the subscribe onError segment, every id stays
  inside its TTL (the evictions shown are capacity
  evictions only), and zero network, zero randomness and
  no wall clock enter it. README test count 699 → 701.

- New benchmark path for the settlement webhook fan-out
  per-endpoint `timeoutMs` override:
  `deliverSettlementWebhookToMany` to 3 fixed endpoints where
  one pins its own tiny `timeoutMs` (10 ms, retries 0) and hangs
  — the fake `fetch` installed on `globalThis` only rejects its
  request when the per-attempt timer aborts — while the other two
  answer 200 immediately under the call-level `timeoutMs: 5000`.
  Every iteration checks the results keep input order, the slow
  endpoint fails with the pinned timeout text (`webhook delivery
  to https://slow.example.com/hooks/settlement failed after 1
  attempt: webhook delivery timed out after 10ms`,
  `attempts: 1`), and the two fast endpoints keep the normal
  success shape (the run measured ~95.7 ops/sec,
  ~10452.04 µs/op for this row — the pinned 10 ms timeout wait
  itself is the object under test, so no elapsed-time assertion
  is made anywhere). Outside the timed loop, an illegal
  per-endpoint `timeoutMs` (0) is pinned to fail only its own
  endpoint with the exact configuration error and `attempts` 0
  (zero fetch calls), and the same three endpoints without
  overrides are pinned to keep the normal fan-out success shape
  (the override is opt-in, the pre-override behavior
  unchanged). No network, no randomness and no wall clock. The
  `deliverSettlementWebhookToMany (per-endpoint timeoutMs
  override)` row joins the README benchmark table, with the
  whole table refreshed from one real run.

- New benchmark path for the settlement report audit time
  window: `buildSettlementReport` over the fixed released
  history (built on fixed timestamps) is checked on every
  iteration for the three audit time-window fields verbatim —
  `eventCount` 4, `firstEventAt` `2026-01-01T00:00:00.000Z`,
  and `lastEventAt` `2026-01-01T00:00:03.000Z` (the run
  measured ~40,629 ops/sec, ~24.61 µs/op for this row). Outside the
  timed loop, the golden released report's rendered
  `Audit: 4 events, 2026-01-01T00:00:00.000Z → 2026-01-01T00:00:03.000Z`
  line is pinned word for word, and the degenerate empty-history
  shape (`eventCount` 0, no `firstEventAt` / `lastEventAt` at all —
  the public API fail-fasts on empty histories by design, so the
  shape is pinned via a hand-built report object) is pinned to
  render exactly `Audit: 0 events` with the arrow span omitted. A
  mutation probe (corrupting the pinned `firstEventAt` expectation)
  fails the bench at fixture load, confirming the pin is live. No
  network, no randomness and no wall clock. The
  `buildSettlementReport audit window
  (eventCount/firstEventAt/lastEventAt)` row joins the README
  benchmark table, with the whole table refreshed from one real
  run.

- New benchmark path for the settlement report
  `releasePath` settlement path: `buildSettlementReport`
  over the fixed released history (built on fixed
  timestamps) is checked on every iteration for outcome
  `released` and `releasePath` verbatim
  `VERIFY_PASS → RELEASE` (the run measured ~52,452
  ops/sec, ~19.06 µs/op for this row). Outside the timed
  loop, the rendered line
  `Outcome: released (via VERIFY_PASS → RELEASE)` is
  pinned, a refunded report is pinned to carry no
  `releasePath` field at all, its webhook serialization
  is pinned to contain no `releasePath` key, and the
  released webhook's key order is pinned to the
  canonical order with `releasePath` between `outcome`
  and `deposit`. No network, no randomness and no
  wall clock. The
  `buildSettlementReport releasePath (released report)`
  row joins the README benchmark table, with the whole
  table refreshed from one real run.

- The CLI demo now shows a dedicated stale patrol over five
  further escrows screened by `staleEscrows` alone on the
  demo's fixed `now` under a patrol `maxAgeByState` map
  (CREATED / FUNDED / RELEASED at 7 days each, VERIFIED
  deliberately unmapped): only the FUNDED escrow stuck for
  17 days is selected, while four escrows are each excluded
  for a different pinned reason — one exactly at its 7-day
  budget (staleness is strictly past the budget), one
  RELEASED terminal escrow whose last entry is 22 days old
  (terminal states are never stale, even with a budget in
  the map), one CREATED escrow with no history (no
  measurable dwell), and one VERIFIED escrow 22 days into
  its state with no budget in the map (no budget = no
  staleness). The selection is asserted outside the printing
  against the hand-pinned expectation, `actOnStaleEscrows`
  then runs a notify-only action over it (one attempted,
  acted true, the notified id recorded, nothing dispatched
  — every patrol escrow keeps its state and history), and
  an unknown state name in the map is shown failing fast
  with the exact error `invalid maxAgeByState: unknown
  state "BOGUS"` before any escrow is read. `DemoResult`
  gains the patrol batch, selection, action results,
  notified ids and config-error fields; the demo tests grow
  by two (699 total). Fixed timestamps throughout, zero
  network, zero randomness.

- New benchmark path for the settlement webhook
  `timeoutMs` per-attempt timeout: the fixed signed
  webhook is delivered with `timeoutMs: 10` and
  `retries: 0` through a hanging fake global `fetch`
  (the fake only ever rejects when its request signal
  aborts, so the pinned short timeout is the only thing
  that can end the attempt), checked on every iteration
  to reject with the exact error `webhook delivery to
  https://settlement.example.com/hooks/settlement failed
  after 1 attempt: webhook delivery timed out after
  10ms`, the annotated attempt count 1, and exactly one
  fetch call (the run measured ~96.3 ops/sec,
  ~10389.31 µs/op for this row — the pinned 10 ms wait
  dominates it by design). Outside the timed loop, an
  illegal `timeoutMs` of 0 is pinned to throw the exact
  configuration error `cannot deliver settlement
  webhook: timeoutMs must be a positive number, got 0`
  before any request at zero fetch calls, and a generous
  `timeoutMs` of 5000 over an immediate 200 is pinned
  to keep the normal `{ status: 200, attempts: 1 }`
  success shape after exactly one fetch. Honest limit:
  the timeout wait itself is the object under test and
  is the pinned short 10 ms — no elapsed-time
  (wall-clock) assertion is made anywhere. No network
  and no randomness. The
  `deliverSettlementWebhook (timeoutMs timeout)` row
  joins the README benchmark table, with the whole
  table refreshed from one real run.

- New benchmark path for the `dispatch` `expectedSeq`
  optimistic-concurrency guard: a fresh escrow is rebuilt
  on every iteration and driven on fixed timestamps —
  FUND of the golden 10,630 at the fixed base instant and
  SUBMIT_MILESTONE one second later, so the history holds
  exactly two entries — then `dispatch("VERIFY_PASS")`
  with `expectedSeq: 2` is checked for the VERIFIED
  state, a history grown by exactly one entry (2 -> 3),
  and the appended entry pinned field for field (the run
  measured ~39,197 ops/sec, ~25.51 µs/op for this row).
  Outside the timed loop, a stale `expectedSeq` is
  pinned to throw the exact error `dispatch conflict:
  expected seq 1 but escrow is at seq 2` and to leave
  state and history unchanged entry for entry, an
  empty-history escrow is pinned to advance with
  `expectedSeq: 0`, illegal values (-1 and 1.5) are
  pinned to their exact configuration errors, and a
  dispatch without `expectedSeq` is pinned to keep the
  pre-guard behavior. No network, no randomness and no
  wall clock. The
  `dispatch expectedSeq (optimistic concurrency)` row
  joins the README benchmark table, with the whole
  table refreshed from one real run.

- New benchmark path for the `maxDeposit` deposit cap:
  a fresh capped escrow (`maxDeposit: 10630`, the golden
  deposit as the cap) is rebuilt on every iteration and
  funded in two dispatches on fixed timestamps — an
  initial FUND of 7,000 at the fixed base instant and a
  3,630 top-up one second later — landing the locked
  total exactly on the cap, checked for the FUNDED
  state, a history of exactly two entries, and the two
  pinned amounts summing to the cap (the run measured
  ~73,202 ops/sec, ~13.66 µs/op for this row). Outside
  the timed loop, a FUND one cent over the cap is
  pinned to throw the exact error `deposit cap
  exceeded: locked 10630 + new funding 0.01 would
  exceed maxDeposit 10630` and to leave state and
  history unchanged entry for entry, a FUND without an
  amount is pinned to stay uncapped even at the cap
  (it carries no money and contributes nothing to the
  locked total, so a later one-cent FUND still reports
  the same locked total), and an escrow without the
  option is pinned to keep the pre-cap behavior. No
  network, no randomness and no wall clock. The
  `maxDeposit FUND (deposit cap, funds to cap)` row
  joins the README benchmark table, with the whole
  table refreshed from one real run.

- New benchmark path for the `requireVerifyEvidence`
  evidence gate: a fresh strict escrow is rebuilt on every
  iteration (FUND of the golden 10,630 at the fixed base
  instant, SUBMIT_MILESTONE one second later), then
  `dispatch("VERIFY_PASS")` with the pinned evidence
  reference is checked for the VERIFIED state, a history
  grown by exactly one entry (2 -> 3), and the evidence
  recorded verbatim on the appended entry (the run
  measured ~34,889 ops/sec, ~28.66 µs/op for this row).
  Outside the timed loop, an evidence-free VERIFY_PASS is
  pinned to throw the exact gate error and to leave state
  and history unchanged entry for entry before the same
  escrow passes with evidence, a default escrow is pinned
  to keep the pre-gate evidence-free behavior, and a
  non-boolean flag value is pinned to its exact
  constructor configuration error. The library records
  the caller's evidence reference; it does not verify
  the attestation behind it. No network, no randomness
  and no wall clock. The
  `requireVerifyEvidence VERIFY_PASS (evidence gate)` row
  joins the README benchmark table, with the whole table
  refreshed from one real run.

- New benchmark path for the `deliverSettlementWebhook`
  `maxRetryDelayMs` retry-delay clamp: a counting fake global
  `fetch` answers 429 with `Retry-After: 31536000` — a one-year
  hint a faulty or hostile server could send — first and 200
  second, and every iteration delivers with `maxRetryDelayMs: 0`
  and checks the result is exactly `{ status: 200, attempts: 2 }`
  after exactly two fetch calls, so the hint is parsed and then
  clamped to zero by `Math.min` and the retry is immediate (the
  run measured ~1321.86 µs/op, dominated by the zero-delay
  timer). An illegal `maxRetryDelayMs` of -1 is pinned once
  outside the timed loop to its exact configuration error before
  any request, and a hint-less 500-then-200 script pinned to the
  exponential-backoff fallback shape. No real network, no
  randomness, no real waiting and no wall clock. The
  `deliverSettlementWebhook (maxRetryDelayMs clamp, 429 hint)`
  row joins the README benchmark table, with the whole table
  refreshed from one real run.

- CLI demo coverage for the settlement-webhook
  per-attempt `timeoutMs` bound: the main escrow's
  signed webhook is delivered three more times against
  scripted fake global `fetch` seams — a hanging fake
  (it only ever rejects when its request signal aborts)
  with the pinned short `timeoutMs` of 50 ms and
  `retries: 0` fails the delivery after exactly 1
  attempt with the exact error `webhook delivery to
  https://hooks.example.com/settlement-timeout failed
  after 1 attempt: webhook delivery timed out after
  50ms` and exactly 1 fetch call; `timeoutMs: 0` throws
  the exact configuration error `cannot deliver
  settlement webhook: timeoutMs must be a positive
  number, got 0` before any request (0 fetch calls);
  and a generous 5000 ms timeout over an immediately
  200 fake resolves the unchanged success shape
  `{ status: 200, attempts: 1 }`. Honest limit: the
  timeout wait is the object under test itself and is
  the pinned short duration — no elapsed-time
  (wall-clock) assertion is made and no duration is
  printed, so the demo output stays byte-identical
  across runs. Zero real network, zero randomness.
- Benchmark coverage for the settlement-webhook
  pre-aborted `AbortSignal` delivery path:
  `deliverSettlementWebhook` with a pre-aborted
  `signal` over the fixed webhook fixture, through a
  counting fake global `fetch`, checked on every
  iteration to reject with the exact error
  `webhook delivery aborted` and to leave the fetch
  call count at exactly zero. This separates the
  deterministic cancel-before-dispatch guard (the
  aborted check runs before any request is made)
  from the single-target delivery row, which never
  sets a signal. Outside the timed loop, a
  non-`AbortSignal` `signal` value is pinned to
  throw its exact configuration error before any
  request, and a signal that never aborts is pinned
  to leave the normal delivery path untouched
  (`{ status: 200, attempts: 1 }` after exactly one
  fetch). The README Benchmarks table was refreshed
  from one real run and gained the
  `deliverSettlementWebhook (pre-aborted signal)`
  row.
- Benchmark coverage for the settlement-webhook
  `maxFutureSkewMs` future-skew verification path:
  `verifySettlementWebhook` with
  `{ secrets: [secret], maxFutureSkewMs: 300000, now }`
  over the fixed webhook fixture (signed at the fixed
  timestamp / `eventId`, so its payload `at` is
  pinned), with the injected `now` pinned at
  `at - 120s` so the payload sits 120 s in the future,
  inside the skew window — checked to return exactly
  `true` on every iteration. This separates the
  future side of the two-sided freshness window
  (signature check first, freshness gate only after a
  match) from the plain, secret-rotation, and
  `maxAgeMs` verify rows, none of which bounds a
  future timestamp. Outside the timed loop, an
  over-skew payload (`now` at
  `at - maxFutureSkewMs - 1`) is pinned to return
  `false`, a payload skewed exactly to the boundary
  is pinned to still verify (the boundary is
  inclusive), both bounds set together are pinned to
  reject on each side while a payload inside both
  windows still verifies, and an illegal
  `maxFutureSkewMs` of -1 is pinned to throw its
  exact configuration error. The README Benchmarks
  table was refreshed from one real run and gained
  the `verifySettlementWebhook (maxFutureSkewMs future-skew window)`
  row.
- Benchmark coverage for the settlement-webhook
  `maxAgeMs` freshness verification path:
  `verifySettlementWebhook` with
  `{ secrets: [secret], maxAgeMs: 300000, now }` over
  the fixed webhook fixture (signed at the fixed
  timestamp / `eventId`, so its payload `at` is
  pinned), with the injected `now` pinned at
  `at + 120s` inside the window — checked to return
  exactly `true` on every iteration. This separates
  the opt-in replay-bound receiver cost (signature
  check first, freshness gate only after a match)
  from the plain and secret-rotation verify rows,
  which never set a window. Outside the timed loop,
  an over-age payload (`now` at `at + maxAgeMs + 1`)
  is pinned to return `false`, a payload aged
  exactly to the boundary is pinned to still verify
  (the boundary is inclusive), and an illegal
  `maxAgeMs` of -1 is pinned to throw its exact
  configuration error. The README Benchmarks table
  was refreshed from one real run and gained the
  `verifySettlementWebhook (maxAgeMs freshness window)`
  row.
- CLI demo coverage for the keyed audit chain: a
  fresh branch escrow (DEMO-ESC-019, constructed with
  the pinned `auditKey`) is driven on fixed timestamps
  through the full lifecycle (FUND / SUBMIT_MILESTONE /
  VERIFY_PASS / RELEASE, 4 entries), and
  `verifyHistoryChain` is exercised in every shape —
  the correct key verifies the HMAC-SHA256-chained
  history; a wrong key returns `false`; no key returns
  `false` (the keyed and unkeyed modes fail closed
  against each other); and a detached copy whose
  middle (SUBMIT_MILESTONE) entry's note is rewritten
  returns `false` even under the correct key, with the
  escrow's own history still verifying afterwards.
  The entry is honest about the limit: both demo keys
  are printed placeholders, not real secrets, and key
  management stays the caller's problem — the key is
  per-instance configuration and is never written
  into snapshots. All shapes are asserted outside the
  printing against hand-pinned expectations, and an
  independent re-verification in the demo tests drives
  fresh keyed and unkeyed escrows through the same
  shapes and agrees. `DemoResult` exposes the branch
  escrow, the four verdicts, the tampered note, and
  the history length. Demo and tests only; no library
  behavior change.
- CLI demo coverage for the verify-evidence gate: two
  fresh branch escrows (DEMO-ESC-017 with
  `requireVerifyEvidence: true` and DEMO-ESC-018 with
  the flag off) are driven on fixed timestamps through
  `dispatch("VERIFY_PASS")` in every shape — the
  strict escrow's evidence-free VERIFY_PASS throws the
  pinned `verify evidence required: dispatch("VERIFY_PASS")
  requires a non-empty evidence reference when
  requireVerifyEvidence is enabled` error and leaves
  state and history untouched; the same dispatch
  carrying the pinned evidence reference succeeds and
  records the reference verbatim on the audit entry;
  and the default escrow's evidence-free VERIFY_PASS
  succeeds, preserving the pre-gate behavior. The
  entry is honest about the limit: the library records
  the caller's reference and does not verify the
  oracle signature, zk proof, or TEE attestation
  behind it. All shapes are asserted outside the
  printing against hand-pinned expectations, and an
  independent re-verification in the demo tests drives
  fresh escrows through the same shapes and agrees.
  `DemoResult` exposes both branch escrows, the thrown
  error message, the post-rejection state/history, the
  verified state, the recorded reference, and the
  default result. Demo and tests only; no library
  behavior change.
- CLI demo coverage for the dispatch optimistic-
  concurrency guard: a fresh branch escrow
  (DEMO-ESC-016) is driven on fixed timestamps through
  `dispatch(..., { expectedSeq })` in every shape —
  FUND with `expectedSeq: 0` and SUBMIT_MILESTONE with
  `expectedSeq: 1` succeed, each advancing the seq by
  exactly one entry; a VERIFY_PASS retried with the
  stale `expectedSeq: 1` pin throws the pinned
  `dispatch conflict: expected seq 1 but escrow is at seq 2`
  error and leaves state and history untouched; pins
  of `-1` and `1.5` throw the pinned
  non-negative-integer validation error; and a final
  VERIFY_PASS with no pin succeeds, preserving the
  pre-guard behavior. All shapes are asserted outside
  the printing against hand-pinned expectations, and
  an independent re-verification in the demo tests
  drives a fresh escrow through the same shapes and
  agrees. `DemoResult` exposes the branch escrow, both
  guarded states and seqs, the three thrown error
  messages, the post-conflict state/history, and the
  unguarded result. Demo and tests only; no library
  behavior change.
- Benchmark coverage for the keyed audit-chain
  verification path: `verifyHistoryChain` with the
  pinned `auditKey` over a fixed 4-entry history
  produced by an escrow constructed with that key
  (the same lifecycle, id, and fixed dispatch
  timestamps as the unkeyed bench fixture, so the two
  chains differ only in their hash function —
  HMAC-SHA256 instead of plain SHA-256), checked to
  return exactly `true` on every iteration with the
  genesis and successor links pinned on every
  iteration as well. Outside the timed loop, a wrong
  key is pinned to return `false`, verification with
  no key is pinned to return `false` (the keyed and
  unkeyed modes fail closed against each other), and
  a detached tampered copy (the middle entry gaining
  a note it never carried) is pinned to return
  `false` under the correct key. This separates the
  keyed (MAC) audit-chain cost from the unkeyed
  verify row, which never exercises the HMAC form.
  The README Benchmarks table was refreshed from one
  real run and gained the
  `verifyHistoryChain auditKey (4 entries, keyed)`
  row.
- Benchmark coverage for the settlement-webhook
  secret-rotation verification path:
  `verifySettlementWebhook` with the rotation candidate
  set `{ secrets: [new, old] }` over the fixed webhook
  fixture signed with the OLD secret (fixed timestamp /
  `eventId`), so the matching candidate is the second
  one tried and every iteration pays one failed HMAC
  trial before the match — checked to return exactly
  `true` on every iteration. Outside the timed loop, a
  candidate pair in which neither secret matches is
  pinned to return `false` (all-mismatch fails closed,
  no throw) and an empty `secrets` array is pinned to
  throw the exact `secrets must be a non-empty array`
  configuration error. This separates the rotation-window
  receiver cost from the single-secret verify row, which
  never exercises a candidate list. The README
  Benchmarks table was refreshed from one real run and
  gained the
  `verifySettlementWebhook (secrets rotation, 2 candidates)`
  row.
- Benchmark coverage for the quorum approval-expiry
  path: the counting views (`approvalCount()` /
  `hasQuorum()` / `approvals()`) of a fresh 5/9 quorum
  configured with `maxApprovalAgeMs` (60-second window)
  on an advancing injected clock, checked on every
  iteration against hand-pinned expectations (approvals
  staggered at BASE, BASE + 30s, and BASE + 60s — all
  five counted with dao-1 exactly at the inclusive
  boundary, then expiring one at a time as the clock
  crosses each window, dao-2 pinned at its own boundary
  on the way, `approvalLog()` held at its full 5 entries
  throughout, and the two expired signers re-approving
  to restore the quorum with the log grown to 7), with
  the fully-expired log retention and the re-approval's
  fresh timestamp pinned once outside the timed loop.
  This separates the approval-freshness cost from the
  approve / revoke / snapshot rows, which never set an
  expiry window. The README Benchmarks table was
  refreshed from one real run and gained the
  `quorum maxApprovalAgeMs expiry (5 of 9, 60s window)`
  row.
- CLI demo coverage for settlement-webhook secret
  rotation: the main escrow's signed webhook (signed with
  the demo secret, playing the old secret) is re-verified
  under the rotation candidate set
  `{ secrets: [new, old] }` — the old-signed body verifies,
  a twin signed with the rotated-in secret over the
  identical payload (same fixed `now` / `eventId`) verifies
  too, a twin signed with an unrelated secret is refused
  (`false`, no throw — all-mismatch fails closed), and an
  empty `secrets` array throws the pinned
  `secrets must be a non-empty array` configuration error.
  All four shapes are asserted outside the printing against
  hand-pinned expectations, and an independent
  re-verification in the demo tests rebuilds the twins by
  hand and agrees. `DemoResult` exposes all three verdicts
  and the thrown error message; the demo tests pin the
  segment's lines and its order between the freshness and
  dedupe sections. Demo and tests only; no library
  behavior change.
- CLI demo coverage for `deliverSettlementWebhook`
  caller cancellation: the main escrow's signed webhook is
  delivered with an `AbortSignal` in two shapes — a
  pre-aborted signal throws `webhook delivery aborted`
  with the counting fake fetch called zero times, and an
  abort landing during the pinned 60-second backoff sleep
  after a scripted 500 rejects with the same error after
  exactly one fetch and no retry. Both shapes are asserted
  outside the printing against hand-pinned expectations
  (fake fetch only, zero network, zero real waiting).
- CLI demo coverage for the settlement-webhook freshness
  window: the main escrow's signed webhook is re-verified
  under the opt-in `maxAgeMs` bound (1 hour) at three
  injected instants — inside the window and exactly at its
  inclusive boundary it verifies, past the window the
  still-valid signature is refused fail-closed — and under
  a 5-minute `maxFutureSkewMs` bound with the payload's
  `at` 10 minutes ahead of the injected `now`, which is
  refused as sender-clock skew beyond the bound. All four
  verdicts are asserted outside the printing against
  hand-pinned expectations, and an independent
  re-verification in the demo tests confirms the expired
  verdict comes from the window, not the signature (the
  same body verifies with no window configured).
  `DemoResult` exposes both bounds and all four verdicts;
  the demo tests pin the segment's lines, its order, and
  its fixture instants. Demo and tests only; no library
  behavior change.
- Benchmark coverage for the quorum snapshot export
  path: `snapshot()` on the fixed 9-signer / threshold-5
  quorum carrying 7 recorded approvals (dao-1..dao-7, one
  second apart on a stepped fixed clock — the same shape
  the snapshot-restore row persists) — the checkpoint
  export an arbitration service pays on every persist,
  previously visible only as the restore fixture's one
  construction call. Its per-iteration self-check pins
  the exported envelope against hand-written expectations
  (the `{ v: 1, ... }` envelope in its pinned key order,
  threshold 5, the 9 signers in config order, no
  `maxApprovalAgeMs` key, and the 7 approval entries in
  record order with their pinned canonical timestamps);
  outside the timed loop, a detached-copy mutation is
  pinned to leave a re-export unchanged and the
  JSON round-tripped export is pinned to restore via
  `restoreQuorum` into a quorum re-exporting the restore
  fixture's persisted snapshot byte-for-byte. The README
  Benchmarks table was refreshed from one real run and
  gained the `quorum snapshot export (7 approvals of 9)`
  row (51,679 ops/sec in that run). Benchmark only; no
  library behavior change.
- CLI demo coverage for the quorum `revoke()`
  vote-change path: a fresh 2-of-3 quorum on a fixed
  clock collects two approvals and reaches its
  threshold, one signer revokes (approvalCount drops
  to 1, `hasQuorum()` turns false, `approvals()` is
  exactly [arb-2] and the audit trail keeps only that
  signer's entry), and the same signer re-approves —
  the threshold is restored with the re-voter last in
  `approvals()` order. Revoking an unknown signer and
  revoking a signer that never approved are both
  rejected with their exact errors and leave the
  quorum untouched; all sides are asserted outside
  the printing against hand-pinned expectations.
  `DemoResult` exposes the quorum, the before / after
  counts and quorum verdicts, the approval orders,
  the final audit trail, and both error messages; the
  demo tests pin the segment's lines, its order, and
  its determinism. Demo and tests only; no library
  behavior change.
- CLI demo coverage for the 429 Retry-After delivery
  retry path: the main escrow's signed webhook is
  delivered with `deliverSettlementWebhook()` to a
  scripted fake endpoint that answers 429 with a pinned
  `Retry-After: 120` header first and 200 on the retry —
  the first demo delivery to run the rate-limit retry
  end to end (the parsing segment only ever parsed
  hints; no earlier delivery took the 429 path). The
  segment prints the parsed hint (120,000 ms) and the
  clamp: `maxRetryDelayMs: 0` clamps the parsed wait to
  zero, so the hint is parsed and applied with no real
  waiting. Outside the printing it asserts the result
  is exactly `{status: 200, attempts: 2}`, exactly two
  POSTs were captured with byte-identical signed
  bodies, and the re-delivered attempt's `X-Signature`
  verifies over the captured body under the demo
  secret. `DemoResult` exposes the delivery result, the
  parsed hint milliseconds, the captured calls, and the
  signature-verified verdict; the demo tests pin the
  segment's lines, its order, and its determinism.
  Demo and tests only; no library behavior change.
- Benchmark coverage for the settlement-event dedupe
  stats snapshot path: `SettlementEventDedupe.stats()` on a
  fixed dedupe (7 ids recorded under an injectable clock
  that advances only while the fixture is built, with a
  60-second TTL and a capacity of 6 — one id LRU-evicted
  during construction, one id expired at the stats instant
  but still sitting in the map, and 5 live ids) — the
  observability snapshot a receiver's monitoring polls on
  every tick, previously read only as an incidental fixture
  self-check inside the other dedupe paths. Its
  per-iteration self-check pins the snapshot to the
  hand-written expectation (`{ size: 5, hits: 1, misses: 7,
  evictions: 1 }` — size counts only the live ids, so the
  expired id still sitting in the map is excluded); outside
  the timed loop, a mutated detached snapshot is pinned to
  leave a re-read unchanged and an empty dedupe is pinned
  to report all-zero stats. The README Benchmarks table was
  refreshed from one real run and gained the
  `SettlementEventDedupe.stats (5 live entries, 1 expired)`
  row (4,077,272 ops/sec in that run). Benchmark only; no
  library behavior change.
- Benchmark coverage for the settlement-event dedupe
  clear reset path: `SettlementEventDedupe.clear()` on a
  fresh dedupe rebuilt on every iteration (1,000 fixed
  ids recorded under an injected fixed clock, plus one
  duplicate hit on the first id, so the counters about to
  be zeroed are non-trivial), checked on every iteration
  against hand-pinned expectations (the size and every
  observability counter at zero right after the clear,
  the first id recording as a new event again with the
  counters re-accumulating from zero), with clearing an
  empty dedupe pinned as a harmless no-op once outside
  the timed loop. This separates the reset cost from the
  checkAndRecord / restore / exportSnapshot rows, which
  never drop the recorded ids. The README Benchmarks
  table was refreshed from one real run and gained the
  `SettlementEventDedupe.clear (1,000 recorded ids, fresh fixture)`
  row (6,635 ops/sec in that run).
- CLI demo coverage for the README diagram sync check:
  `readmeDiagramInSync()` (imported directly from
  `src/diagram.ts`, as the benchmark does) reads this
  repo's README and the demo prints its verdict — `true`,
  the README embeds the exact `stateDiagram()` block
  generated in the preceding segment, with no diagram
  drift — alongside the checked file and the
  `node dist/src/diagram.js --check` CLI equivalent.
  The verdict is asserted outside the printing against
  the hand-pinned `true` expectation the diagram tests
  pin, and the failure message says how to repair drift
  (regenerate with `npm run diagram` and paste the
  generated block into README.md).
- CLI demo coverage for the settlement-event dedupe
  clear reset path: a fresh `SettlementEventDedupe` on a
  fixed clock records one fixed eventId (new on first
  sight, a duplicate on immediate redelivery, with stats
  pinned at `{size: 1, hits: 1, misses: 1, evictions: 0}`),
  is reset with `clear()` — the printed size and stats
  read all zero — and the same eventId then counts as
  new again and is re-recorded, its stats counting up
  from zero (`{size: 1, hits: 0, misses: 1, evictions: 0}`).
  The segment shows the explicit window reset a receiver
  uses at key rotation, in test isolation, or at a window
  reset, as the deliberate opposite of the snapshot
  segment, where the recorded ids survive a restart.
- Benchmark coverage for the settlement-event dedupe
  snapshot export path: `SettlementEventDedupe.exportSnapshot()`
  over a dedupe holding 1,001 recorded ids (1,000 live ids
  plus one entry aged exactly to its TTL boundary, so it is
  excluded) under a stepped fixed injected clock, checked on
  every iteration against hand-pinned expectations (the
  `{ v: 1, entries }` envelope, exactly the 1,000 live entries
  in record order with their pinned first-seen timestamps,
  the expired entry absent), with a detached-copy mutation
  pinned to leave a re-export unchanged and an empty dedupe
  pinned to export exactly `{ v: 1, entries: [] }` once
  outside the timed loop. This separates the export cost
  from the snapshot-restore row, which measures only the
  rebuild direction. The README Benchmarks table was
  refreshed from one real run and gained the
  `SettlementEventDedupe.exportSnapshot (1,000-entry snapshot)`
  row (18,885 ops/sec in that run).
- Benchmark coverage for the subscribe `onError` error
  routing path: `subscribe()` with one pinned throwing
  listener and a collecting `onError` on a fresh escrow,
  driven through a fixed short chain (FUND,
  SUBMIT_MILESTONE, VERIFY_PASS to VERIFIED), checked on
  every iteration against hand-pinned expectations
  (every dispatch succeeds, the history holds exactly 3
  entries, and `onError` receives exactly 3 reports —
  one per dispatch — each carrying the pinned listener
  error message with its dispatch context, the first
  report's context included), with an `onError` that
  itself throws pinned to being swallowed and a
  non-function `onError` pinned to its exact
  invalid-subscribe rejection message once outside the
  timed loop. This separates the error-routing cost from
  the collecting-listener subscribe row, which never
  throws. The README Benchmarks table was refreshed
  from one real run and gained the
  `subscribe onError (short chain, 1 throwing listener)`
  row (3,474 ops/sec in that run).
- CLI demo coverage for the subscribe `onError` error
  routing path: a branch escrow subscribes one pinned
  throwing listener with a collecting `onError` and runs
  a fixed-timestamp chain (FUND, SUBMIT_MILESTONE,
  VERIFY_PASS) to VERIFIED — every dispatch succeeds and
  the audit history stays complete while `onError`
  receives one report per dispatch, the caught error
  travelling with its dispatch context (event / from /
  to); a probe escrow whose `onError` itself throws
  still dispatches successfully, and a non-function
  `onError` is rejected at subscribe time with the exact
  invalid-subscribe error. Expectations are hand-pinned
  and asserted outside the printing, so a routing that
  dropped or mislabelled a report, or a throw that broke
  a dispatch, fails the demo itself.
- CLI demo coverage for the settlement-event dedupe
  snapshot persistence path: a fresh
  `SettlementEventDedupe` on a fixed clock records two
  fixed eventIds (each new on first sight, a duplicate
  on immediate redelivery), exports them with
  `exportSnapshot()` (only the snapshot version and
  entry count are printed, never the full entries), and
  restores them through a JSON text round-trip with
  `SettlementEventDedupe.restore()` — the restored
  store starts its observability counters at zero yet
  still reports both ids as duplicates, while a
  never-seen id counts as new; a detached copy of the
  snapshot with its version rewritten to 2 is rejected
  with the exact invalid-snapshot error. Expectations
  are hand-pinned and asserted outside the printing, so
  a snapshot that dropped or re-stamped an entry, or a
  restore that reopened the dedupe window, fails the
  demo itself.
- Benchmark coverage for the quorum revoke path:
  `revoke()` on a fresh 5/9 quorum (fixed injected clock),
  checked on every iteration against hand-pinned
  expectations (approve dao-1..dao-5 to the threshold,
  revoke dao-3 to drop to 4/5 below the threshold, then
  re-approve dao-3 to return to 5/5, with
  `approvalCount()` / `hasQuorum()` / `approvals()`
  checked at every stage and the re-approved signer
  returning last in `approvals()` order), with the
  unknown-signer and not-approved revoke rejections
  (`unknown quorum signer: "mallory"` and
  `cannot revoke: signer "dao-6" has not approved`)
  pinned once outside the timed loop to their exact
  messages and to leaving the quorum unchanged. This
  separates the change-of-vote cost from the
  approve-to-threshold and snapshot-restore rows, which
  never revoke. The README Benchmarks table was
  refreshed from one real run and gained the
  `quorum revoke cycle (5 of 9, revoke + re-approve)`
  row.
- Benchmark coverage for the deadline write-cycle path:
  `setDeadline` + `clearDeadline` on one shared FUNDED
  escrow, checked on every iteration against hand-pinned
  expectations (set via a `Date` to
  2026-01-31T00:00:00.000Z and read back pinned, overwritten
  via a string to 2026-05-01T00:00:00.000Z and read back
  pinned, then cleared to `undefined` so the escrow returns
  to its initial deadline-less state for the next iteration,
  with state and history unchanged — a deadline write is
  configuration, not a dispatch), with illegal-input
  rejection (`invalid deadline: not-a-date` and
  `invalid deadline: Invalid Date`, leaving any stored value
  untouched), non-canonical normalization, and terminal
  behaviour (a RELEASED probe stores a past deadline yet
  never judges overdue) pinned once outside the timed loop.
  This separates the deadline write cost from the
  `isOverdue` judgement row, whose escrows previously only
  ever had deadlines set once in fixture construction. The
  README Benchmarks table was refreshed from one real run
  and gained the
  `setDeadline + clearDeadline (FUNDED escrow write cycle)`
  row.
- Benchmark coverage for the single-target settlement
  webhook delivery path: `deliverSettlementWebhook()` to
  one fixed endpoint through a fake global `fetch`
  answering 200 immediately (zero network, `backoffMs` 0),
  checked on every iteration against hand-pinned
  expectations (result `{ status: 200, attempts: 1 }`,
  exactly one captured call to the pinned URL, and the
  captured `X-Signature` equal to the
  `buildSettlementWebhook` signature and verifiable over
  the captured body), with a persistent-500
  retry-exhaustion check outside the timed loop pinning
  the exact `failed after 3 attempts` error at retries 2.
  This separates the single-target delivery cost from
  the 4-endpoint fan-out row that previously subsumed it.
  The README Benchmarks table was refreshed from one
  real run and gained the
  `deliverSettlementWebhook (single endpoint, fake fetch)`
  row.
- A single-target delivery segment closing the CLI demo:
  the main escrow's signed settlement webhook is delivered
  alone with `deliverSettlementWebhook()` — the
  single-endpoint entry point the fan-out segment only
  ever runs wrapped — to one fixed endpoint through a
  scripted fake `fetch` (zero network) that answers 500
  on the first attempt and 200 on the second, so the
  delivery succeeds after exactly one retry with
  `backoffMs: 0` (no real waiting); every captured request
  is asserted, outside the printing, to be a POST to the
  pinned endpoint carrying the byte-identical signed body,
  and the captured `X-Signature` verifies over the wire
  body under the demo secret, all pinned against
  hand-written expectations cross-checked against the
  webhook-delivery tests. `DemoResult` exposes the
  delivery result, the captured calls, and the
  signature-verified verdict; the demo tests pin the
  segment, the printed lines, and its closing position.
  Demo and tests only; no library behavior change.
- Benchmark coverage for the transition-table pure object
  construction path: `transitionTable()` with no arguments,
  checked on every iteration against hand-pinned
  expectations (all 14 edges written out in full in
  declaration order; every edge's keys in from / event / to
  order; spot-checked against the `transitionTableJson`
  edge set through the shared pinned first / release
  (index 10) / last edges), with an exhaustive check
  outside the timed loop comparing the full edge set to
  the parsed JSON edge set edge for edge and confirming a
  hand-pinned non-existent edge (CREATED / RELEASE /
  RELEASED) is absent from both. This separates the pure
  construction cost from the JSON row's construction-plus-
  serialization cost. The README Benchmarks table was
  refreshed from one real run and gained the
  `transitionTable (14 edges)` row.
- A quorum approval-log segment closing the CLI demo:
  `approvalLog()` on the dispute quorum prints the full
  approval audit trail in record order (each arbitrator
  with the fixed timestamp of their vote — the
  pre-restart vote kept its original timestamp through
  the snapshot round-trip), and a separate quorum with
  a fixed `maxApprovalAgeMs` window shows the expiry
  contrast on a fixed clock: past the window the oldest
  vote stops counting (approvalCount 2 → 1, quorum lost)
  while `approvalLog()` still retains the expired entry,
  all asserted outside the printing against hand-pinned
  expectations cross-checked against the approval-log
  and quorum-expiry tests. `DemoResult` exposes the
  dispute trail, the expiring quorum, and its
  before/after counts, quorum verdicts, and retained
  trail; the demo tests pin the trail, the printed
  lines, and the segment's closing position. Demo and
  tests only; no library behavior change.
- A deadline-clearing segment in the CLI demo: a
  funded escrow (DEMO-ESC-012) carrying a fixed past
  deadline reads overdue at a fixed later instant, then
  `clearDeadline()` removes the deadline so
  `getDeadline()` reads back `undefined` and the overdue
  judgement at the same instant turns false, while a
  second funded escrow (DEMO-ESC-013) that never carried
  a deadline shows the same call as a harmless no-op,
  all asserted outside the printing against hand-pinned
  expectations cross-checked against the deadline tests.
  `DemoResult` exposes both escrows and the before/after
  deadline reads and overdue verdicts; the demo tests
  pin the clearing sequence, the printed lines, and the
  segment's position. Demo and tests only; no
  library behavior change.
- A subscription segment in the CLI demo: a branch
  escrow (DEMO-ESC-011) carries one fixed collecting
  listener subscribed via `Escrow.subscribe()`, which
  receives `(event, from, to, entry)` after two fixed
  dispatches (FUND seq 1, SUBMIT_MILESTONE seq 2), in
  order and matching the audit history entry for entry;
  the listener is then unsubscribed twice (idempotent)
  and a third fixed dispatch (VERIFY_PASS) moves the
  escrow to VERIFIED while producing zero new
  notifications, all asserted outside the printing
  against hand-pinned expectations cross-checked against
  the subscribe tests. `DemoResult` exposes the branch
  escrow, the notifications, the history-match verdict,
  and the post-unsubscribe count; the demo tests pin the
  notification sequence, the printed lines, and the
  segment's closing position. Demo and tests only; no
  library behavior change.
- A standalone history-parsing path in the benchmark:
  `parseEscrowHistory()` over the JSON-serialized text of
  the fixed 4-entry RELEASED history, parsed back from the
  text and validated standalone (no Escrow instance) on
  every timed iteration, with the parsed entries checked
  entry for entry against the original history (`hash` /
  `prevHash` chain included, field-wise and through the
  canonical NDJSON serializer) — and a detached tampered
  text (the middle `SUBMIT_MILESTONE` entry's note
  rewritten and re-serialized) rejected with the exact
  hash-chain error once, outside the timed loop, the
  original text still parsing afterwards. Bench only; no
  library behavior change. The README Benchmarks table is
  refreshed from one real run.
- A snapshot round-trip path in the benchmark:
  `Escrow.fromJSON()` restoring the fixed `toJSON()` snapshot
  of the full-lifecycle escrow carrying a fixed deadline
  (2026-01-31T00:00:00.000Z), checked on every timed
  iteration for the restored id, state, and deadline and
  the full history entry for entry (`hash` / `prevHash`
  chain included), and for a re-export identical to the
  source snapshot — with the serialized snapshot text
  additionally restored unchanged after a
  JSON.parse/stringify round-trip once, outside the timed
  loop. Bench only; no library behavior change. The README
  Benchmarks table is refreshed from one real run.
- A strengthened self-check for the benchmark's hash-chain
  verification path: `verifyHistoryChain` is now checked on
  every timed iteration for the linkage its verdict rests
  on — the first entry's `prevHash` is
  `GENESIS_PREV_HASH` and every later entry's `prevHash`
  equals its predecessor's `hash` — and a detached tampered
  copy (the middle `SUBMIT_MILESTONE` entry gaining a note
  it never carried) returns `false` once, outside the timed
  loop, with the intact fixture still verifying afterwards.
  Bench only; no library behavior change. The README
  Benchmarks table is refreshed from one real run.
- A strengthened self-check for the benchmark's
  event-sourced replay path: `Escrow.fromHistory` is now
  checked on every timed iteration for rebuild fidelity —
  the rebuilt escrow's id and state and every history
  entry field for field (`hash` / `prevHash` included),
  compared field-wise and through the canonical NDJSON
  serializer — and a detached tampered copy (the FUND
  entry's amount altered from 10630 to 10631) is rejected
  with the hash-chain error once, outside the timed loop,
  with the intact fixture still rebuilding afterwards.
  Bench only; no library behavior change. The README
  Benchmarks table is refreshed from one real run.
- A money-guard segment closing the CLI demo:
  `assertNonNegativeMoney()` — the boundary check every
  amount entry point shares — is run over a fixed legal
  corpus (0, 0.01, the golden deposit 10630,
  1000000.25), which passes without throwing, and over
  a fixed illegal pair (-1 and NaN), each rejected with
  the exact `amount must be a finite non-negative
  number` error, both sides asserted outside the
  printing against hand-pinned expectations
  cross-checked against the input-validation tests and
  the bench money-guard fixture. `DemoResult` exposes
  the legal corpus and the rejections; the demo tests
  pin the corpora, the exact error message, the printed
  lines, and the segment's closing position. Demo and
  tests only; no library behavior change.
- A machine-readable transition-table segment closing
  the CLI demo: `transitionTableJson()` serializes the
  transition table as canonical JSON — 1,160 bytes, 14
  edges, byte-identical to the committed transition-table
  snapshot — and the parsed-back edges are asserted
  outside the printing to match `transitionTable()` edge
  for edge (every `from` / `event` / `to` triple, pinned
  key order, first edge CREATED --FUND--> FUNDED, last
  edge DISPUTED --ARBITRATE_REFUND--> REFUNDED),
  cross-checked against the transition-snapshot and
  diagram tests. `DemoResult` exposes the JSON text, its
  byte count, and the parsed edges with their count; the
  demo tests pin the byte count, the edge set, the
  printed lines, and the segment's closing position.
  Demo and tests only; no library behavior change.
- A snapshot round-trip segment closing the CLI demo:
  the main escrow (still carrying the fixed advisory
  deadline from the rebuild segment) is exported with
  `toJSON()` — snapshot v 1, id + RELEASED state + the 4
  history entries + deadline, serialized to 1,344 bytes —
  and restored with `Escrow.fromJSON()` from the parsed
  serialization: the restored escrow lands in RELEASED
  with the same 4 history entries verbatim and its
  deadline IS restored, the envelope contrast with the
  bare-history rebuild, all asserted outside the printing
  against hand-pinned expectations cross-checked against
  the serialization and deadline round-trip tests.
  `DemoResult` exposes the snapshot, its serialized byte
  count, and the restored escrow with its deadline; the
  demo tests pin the snapshot shape, the exact byte count,
  the restored state/history/deadline, the printed lines,
  and the segment's closing position. Demo and tests
  only; no library behavior change.
- An event-sourced rebuild segment in the CLI demo:
  a fixed advisory deadline is attached to the main escrow
  and the escrow is then rebuilt from its history alone with
  `Escrow.fromHistory()` — the rebuilt escrow lands in
  RELEASED with the same 4 history entries verbatim, while
  its deadline is not restored (`undefined`), because a bare
  history carries no deadline (nor the consumed
  idempotency keys), all asserted outside the printing
  against hand-pinned expectations cross-checked against
  the `fromHistory` honest-limits tests. `DemoResult`
  exposes the rebuilt escrow and its (absent) deadline; the
  demo tests pin the rebuilt state and history, the exact
  deadline trade-off, the printed lines, and the segment's
  closing position. Demo and tests only; no library
  behavior change.
- A standalone history-parsing segment in the CLI demo:
  the main escrow's history is serialized to JSON and parsed
  back on its own with `parseEscrowHistory()` (no `Escrow`
  instance involved) — 4 entries identical to the original
  history verbatim, the final entry landing in RELEASED —
  and a detached copy whose middle entry (seq 2,
  SUBMIT_MILESTONE) carries a rewritten note is rejected with
  the exact hash-chain-broken error, while the escrow's own
  history stays untouched and still parses, all asserted
  outside the printing against hand-pinned expectations
  cross-checked against the history-parser fuzz tests.
  `DemoResult` exposes the parsed entries and the tamper
  error; the demo tests pin the entries, the exact error, the
  printed lines, and the segment's closing position. Demo and
  tests only; no library behavior change.
- Benchmark coverage for the dispatch subscription
  notification path: `subscribe()` with one fixed collecting
  listener on a fresh escrow driven through the full
  CREATED → RELEASED lifecycle (4 dispatches + 4 notifications
  per pass), checked on every iteration against hand-written
  (event, from, to) expectations and the escrow's own history,
  entry for entry; unsubscribe (idempotent — a further dispatch
  notifies nobody) and throwing-listener isolation (the dispatch
  still succeeds and its peer still runs) are pinned once,
  outside the timed loop. Bench only; no library behavior
  change.
- A settlement webhook fan-out delivery segment in the CLI
  demo (after the batch webhooks section):
  `deliverSettlementWebhookToMany` delivers the main escrow's
  settlement report as one logical event (shared fixed
  `eventId` / `at`) to three fixed endpoints through an
  injected deterministic fake `fetch` installed on
  `globalThis` for the segment only (zero network, the
  original restored afterwards), each endpoint with its own
  demo-only secret — 3 delivered / 0 failed, one attempt at
  status 200 per endpoint, byte-identical captured bodies,
  and each signature verifiable only under its own endpoint's
  secret, all asserted outside the printing against
  hand-pinned expectations cross-checked against the fan-out
  tests and the bench fixture. Because delivery is
  asynchronous, `runDemo` is now async (its tests await it).
  `DemoResult` exposes the aggregate result and the captured
  calls; the demo tests pin the aggregate, the shared body,
  the per-endpoint signatures, the exact printed lines, and
  the segment's position. Demo and tests only; no library
  behavior change.
- A state-diagram generation segment closing the CLI demo:
  `stateDiagram()` renders the transition table as the
  Mermaid stateDiagram-v2 block the README embeds verbatim
  (21 lines, 14 edge lines), printed as a summary — line
  total, edge count, and the first, second, initial,
  first-edge, last-edge, terminal, and last lines — and
  asserted outside the printing that the edge count equals
  `transitionTable()`'s edge count against hand-pinned
  expectations cross-checked against the diagram tests and
  the bench fixture. `DemoResult` exposes the full diagram
  text and its edge count; the demo tests pin the generated
  block line by line against a hand-written diagram, the
  exact printed lines, the segment's closing position, and
  its determinism across two runs. Demo and tests only; no
  library behavior change.
- Benchmark coverage for the README diagram sync check
  path: `readmeDiagramInSync()` with no arguments (imported
  directly from `src/diagram.ts`), checked on every iteration
  against the hand-pinned expectation `true` — the same
  expectation the diagram tests and the diagram CLI
  `--check` pin; file reading is limited to this repo's
  README. To make that import side-effect free, the diagram
  CLI entry now runs only when the file is executed directly
  (the same guard `src/demo.ts` uses); the CLI's print /
  `--check` / `--write` behavior is unchanged. The README
  Benchmarks table was refreshed from one real run and
  gained the `readmeDiagramInSync (README sync check)` row.
- An overdue-judgement segment closing the CLI demo: a funded
  escrow with a fixed deadline is judged by `isOverdue` at
  three fixed instants — before the deadline (false), exactly
  at the deadline (true: the `>=` boundary counts as overdue),
  and after it (true) — asserted outside the printing against
  hand-pinned expectations cross-checked against the deadline
  tests' boundary case, with the escrow shown unchanged
  (still FUNDED) because the judgement is advisory only.
  `DemoResult` exposes the escrow and the three verdicts; the
  demo tests pin them against hand-pinned expectations
  cross-checked by independent calls, the exact printed
  lines, and the segment's determinism across two runs. Demo
  and tests only; no library behavior change.
- An audit-history NDJSON round-trip segment closing the CLI
  demo: the main escrow's history is exported with
  `historyToNdjson` (4 lines, one JSON entry per line in seq
  order) and read back with `historyFromNdjson`, asserted
  outside the printing to match the original history verbatim
  (entry count, continuous seq chain, final entry landing in
  RELEASED, re-export byte-identical). `DemoResult` exposes
  the NDJSON text, its line count and first line, and the
  round-tripped entries; the demo tests pin them against
  hand-pinned expectations cross-checked by independent calls,
  the exact printed lines, and the segment's determinism
  across two runs. Demo and tests only; no library behavior
  change.
- A settlement-split segment closing the CLI demo:
  `settleRelease` splits the main escrow's golden deposit in
  isolation (gross 10630 at 500 bps → proFee 531.5,
  referralCredits 0, net 10098.5), prints a conservation line
  whose parts sum back to the gross exactly, and cross-checks
  the split against the settlement report's party nets.
  `DemoResult` exposes the split as `releaseSettlement`; the
  demo tests pin it against hand-pinned expectations
  cross-checked by independent calls, the exact printed lines,
  and the segment's determinism across two runs. Demo and tests
  only; no library behavior change.
- Benchmark coverage for the state-diagram generation
  path: `stateDiagram()` with no arguments, checked on every
  iteration against hand-pinned expectations (21 lines in
  total; all 14 edge lines written out in full in declaration
  order; the start line pinning CREATED; the 3 terminal lines
  RELEASED / REFUNDED / EXPIRED; all 8 declared states present
  as an edge source or target). The README Benchmarks table
  was refreshed from one real run and gained the
  `stateDiagram (14 edges, 21 lines)` row.
- A deposit-provenance segment closing the CLI demo:
  `depositAmountFromHistory` traces the locked deposit back out
  of the main escrow's audit history alone (10630, the sum of
  every FUND amount, matching the settlement report's deposit),
  and a fixed copy of that history with every FUND entry removed
  is shown failing with the explicit
  `settlement requires a FUND amount` error on one FAILED line.
  `DemoResult` exposes the traced amount and the captured error;
  the demo tests pin them against hand-pinned expectations
  cross-checked by independent calls, the exact printed lines,
  and the segment's determinism across two runs. Demo and tests
  only; no library behavior change.
- Benchmark coverage for the transition-table JSON export
  path: `transitionTableJson()` with no arguments, parsed back
  on every iteration and checked against hand-pinned
  expectations (14 edges; first edge CREATED / FUND / FUNDED;
  the release edge VERIFIED / RELEASE / RELEASED at index 10;
  last edge DISPUTED / ARBITRATE_REFUND / REFUNDED; every
  edge's keys in from / event / to order; a single trailing
  newline). The README Benchmarks table was refreshed from
  one real run and gained the `transitionTableJson (14 edges)`
  row.
- Benchmark coverage for the money-guard path:
  `assertNonNegativeMoney(name, value)` over a fixed legal
  corpus (0, 0.01, the golden 10,630, and 1,000,000.25), with
  the whole corpus checked to pass without throwing on every
  iteration. Only the legal branch is timed; the illegal branch
  (a negative, NaN, ±Infinity, a numeric string, undefined, and
  null — each throwing the exact `amount must be a finite
  non-negative number` message) is asserted once, outside the
  timed loop. The README Benchmarks table was refreshed from
  one real run and gained the `assertNonNegativeMoney (legal
  corpus)` row.
- A Retry-After parsing segment in the CLI demo, between the
  receiver-dedupe segment and the dispute branch: a fixed
  7-value corpus (`"2"`, `" 30 "`, a future HTTP-date, a past
  HTTP-date, `"-5"`, `"banana"`, and null) is parsed with
  `parseRetryAfter` against one injected fixed now (the
  webhook's `at`) and printed value by value — delay-seconds
  and HTTP-date hints normalize to milliseconds (2000 /
  30000 / 5000), a past date yields 0, and the signed, garbage,
  and absent values yield `undefined`. A closing line ties the
  parsed hint back to the delivery retry context: on a 429 the
  hint, clamped by `maxRetryDelayMs`, sets the wait before the
  next attempt, and `undefined` falls back to exponential
  backoff. `DemoResult` exposes the structured
  `retryAfterParsed` results; the demo tests pin them against
  hand-pinned expectations cross-checked by re-parsing, the
  exact printed lines, and the segment's determinism across
  two runs. Demo and tests only; no library behavior change.
- Benchmark coverage for the single-escrow deadline judgement
  path: `isOverdue(escrow, now)` over a fixed 4-case corpus
  (past-deadline FUNDED, future-deadline FUNDED, deadline-less
  FUNDED, and past-deadline terminal RELEASED escrows) against
  one injected fixed `now`, with every result checked against
  hand-pinned booleans (true / false / false / false) on every
  iteration. The README Benchmarks table was refreshed from
  one real run and gained the `isOverdue (4-case corpus)` row.
- An allowed-events listing segment closing the CLI demo:
  `allowedEvents(state)` is run over all 8 states in
  transition-table order and printed as one line per state — the
  query an escrow-list UI or a watchdog consults to decide what an
  escrow can do next. The three terminal states (RELEASED /
  REFUNDED / EXPIRED) return the empty list, and the main escrow's
  own RELEASED state is called out on its own line as that same
  empty set. The query is pure — no escrow instance, no dispatch,
  no mutation — so the segment adds no network, no randomness, and
  no wall clock. `DemoResult` exposes the per-state listing plus
  the main escrow's (empty) allowed set; the demo tests pin the
  structured results against hand-pinned expectations
  cross-checked against the transition table, the exact printed
  lines, and the segment's determinism across two runs. Demo and
  tests only; no library behavior change.
- Benchmark coverage for the arbitration dispatch path:
  `dispatchArbitration(escrow, quorum, "refund")` over a
  DISPUTED escrow rebuilt from its fixed 2-entry history prefix
  via `Escrow.fromHistory` and a threshold-reached 5/9 quorum
  rebuilt via `createQuorum` on every timed iteration (the
  dispatch mutates the escrow, so the rebuild cost is inside
  the timed region and the number is a conservative lower
  bound), pinned to a fixed audit timestamp, with the REFUNDED
  terminal state, exactly one appended `ARBITRATE_REFUND`
  entry, and its `quorum 5/5` note checked on every iteration.
  The README Benchmarks table was refreshed from one real run
  and gained the `dispatchArbitration (refund, rebuilt
  fixture)` row.
- CLI demo coverage for the deadline watchdog: after the
  stale-watchdog screening, the demo closes with three more
  escrows screened by `expiredEscrows` on the same fixed `now`
  and executed through `expireOverdueEscrows` — the past-deadline
  `VERIFIED` escrow (no `EXPIRE` edge) lands as a per-item error
  without blocking the past-deadline `FUNDED` escrow after it,
  which expires, and the stale-only escrow (deadline still ahead)
  is never attempted, so the deadline and stale axes pick
  disjoint subsets of this batch too. The demo documents one
  honest caveat in its source: the executor dispatches `EXPIRE`
  without a pinned `at`, so its audit entries carry the
  dispatch-time wall clock and the demo prints no timestamp for
  them. `DemoResult` exposes the deadline batch, both pre-action
  selections, and the per-escrow executor results; the demo tests
  pin the selections, the per-item outcomes, and the printed
  section.
- Benchmark coverage for the fee-calculation path:
  `calculateDeposit(inputs)` over a fixed 3-shape corpus (the
  golden vector, a complexity-1.5 case, and a large-pool case),
  with each returned `adjustedBaseFee` / `deposit` checked
  against hand-computed expectations on every timed iteration.
  The README Benchmarks table was refreshed from one real run
  and gained the `calculateDeposit (3-shape corpus)` row.
- CLI demo coverage for the stale-watchdog screening: the demo
  closes with three further escrows screened on one fixed `now`
  under both watchdog axes — `staleEscrows` (dwell in the current
  state against 7-day per-state budgets) selects the escrow funded
  17 days earlier whose deadline is still ahead, while
  `expiredEscrows` (absolute deadline) selects the escrow whose
  milestone was submitted 1 day earlier but whose deadline has
  passed, and a third fresh escrow is in neither subset — then
  `actOnStaleEscrows` expires the stale escrow with the EXPIRE
  dispatch pinned to the same fixed `now` (actor `watchdog`), so
  no wall clock enters the audit history. `DemoResult` exposes
  the watchdog batch, both pre-action selections, and the
  per-escrow action results; the demo tests pin the disjoint
  subsets, the hand-computed dwell days, the printed lines and
  their closing position, and the EXPIRE entry's fixed timestamp.
- Benchmark coverage for the allowed-events lookup path:
  `allowedEvents(state)` over all 8 states of the transition
  table (one pass queries every state once, in declaration
  order), with each result checked against its hand-pinned
  expected event list (declaration order within each row; the
  three terminal states — RELEASED, REFUNDED, EXPIRED — expect
  the empty list) on every timed iteration. The README
  Benchmarks table was refreshed from one real run and gained
  the `allowedEvents (all 8 states)` row.
- CLI demo coverage for the audit hash chain: after the main
  escrow's settlement report, the demo runs `verifyHistoryChain`
  on its history — the intact, genesis-linked chain passes
  (`true`) — then verifies a detached copy whose FUND entry's
  amount is altered by 1 (10,630 → 10,631), which fails (`false`:
  the stored hash no longer recomputes from the altered content),
  and re-verifies the escrow's own untouched history. `DemoResult`
  exposes the two verdicts and the tampered amount; the demo tests
  pin them with an independent hand-built tamper cross-check and
  the printed lines and their position.
- Benchmark coverage for the settlement report rendering path:
  `renderReport(report)` over the fixed golden released report
  (escrow BENCH-001, deposit 10,630, released via
  VERIFY_PASS → RELEASE, 4 party rows), built once outside the
  timed loop. Every timed iteration re-renders the report and
  re-checks the text against hand-written expected lines — the
  header / outcome line, the deposit formula line, and the
  creator net row (inflow $10,098.50, outflow $0.00, net
  $10,098.50 in the fixed-width ledger columns). The README
  Benchmarks table was refreshed from one real run and gained
  the `renderReport (released report, 4 parties)` row
  (commit 5d15360, 2026-10-15).
- Benchmark coverage for the funded-total summation path:
  `depositAmountFromHistory(history, escrowId)` over a fixed
  4-shape corpus (a single FUND of the golden 10,630, a two-FUND
  top-up sequence summing to 12,630, a FUND recorded without an
  amount, and an empty no-FUND history), built once outside the
  timed loop from real escrows on the fixed bench clock.
  Hand-pinned expectations: the two totals are the sums of every
  FUND entry's amount (top-ups included), and both fail-fast
  shapes throw their exact `settlement requires a FUND amount`
  messages. Every timed iteration re-checks each total and each
  error message against those expectations. The README Benchmarks
  table was refreshed from one real run and gained the
  `depositAmountFromHistory (4-shape corpus)` row.
- CLI demo coverage for quorum snapshot restore: in the dispute
  branch, after the first arbitrator approval the demo snapshots
  the 2-of-3 quorum, round-trips the snapshot through JSON, and
  restores it with `restoreQuorum` under the same config object
  (shared injected clock, so approval timestamps stay on the fixed
  sequence across the restore) — printing the restored approval
  count / `hasQuorum` matching the pre-snapshot state — then runs
  the below-threshold refusal, the second approval, and the refund
  arbitration on the restored quorum. `DemoResult` exposes the
  snapshot and the restored counting state; the demo tests pin the
  snapshot shape, an independent re-restore that continues to
  threshold, and the printed lines and their position.
- Benchmark coverage for the `Retry-After` parsing path:
  `parseRetryAfter(value, nowMs)` over a fixed 11-value corpus
  (delay-seconds, a fractional value, a whitespace-padded value,
  zero, a future HTTP-date, a past HTTP-date, signed numbers, a
  garbage string, and null / undefined) against one injected fixed
  instant, built once outside the timed loop. Hand-pinned
  expectations: delay-seconds parse to seconds × 1000, a past
  HTTP-date clamps to 0, and signed / garbage / absent values parse
  to `undefined` (the caller's exponential-backoff fallback). Every
  timed iteration re-checks each parsed result against those
  expectations. The README Benchmarks table was refreshed from one
  real run and gained the `parseRetryAfter (11-value corpus)` row.
- CLI demo coverage for receiver-side webhook deduplication: after
  the signed settlement webhook is built and verified, the demo runs
  its `eventId` through `SettlementEventDedupe` on a fixed clock
  (explicit 1-hour TTL, starting at the webhook's `at`) — the first
  delivery is new and booked, an immediate redelivery is a duplicate
  and skipped (no second booking), and after the clock advances by
  exactly the TTL the same id counts as new again, closing with the
  dedupe stats (size 1, hits 1, misses 2, evictions 0). `DemoResult`
  exposes the dedupe store; the demo tests pin the stats and the
  printed delivery lines and their position between the webhook and
  dispute sections.
- CLI demo coverage for the batch settlement webhook pipeline:
  the demo's closing batch section now feeds its
  `buildSettlementReports` results straight into
  `buildSettlementWebhooks` (shared demo secret, one shared fixed
  batch timestamp `2026-03-08T09:00:00.000Z`), printing one signed
  webhook per successful report — the released and refunded
  webhooks carry the deterministic factory `eventId`s
  `evt_demo_batch_001` / `evt_demo_batch_002` (one fresh id per
  report, never reused, so a receiver deduplicating on `eventId`
  keeps both) and a receiver-side `verifySettlementWebhook: ok`
  verdict per built webhook — while the still-`FUNDED` entry is
  forwarded as `{escrowId, error}` in the middle of the batch
  without blocking the refunded webhook after it (and consumes no
  factory id). `DemoResult` exposes the batch webhooks and the
  all-verified flag; the demo tests pin the per-item shapes, the
  forwarded error, the distinct ids, and the printed section.
- Benchmark coverage for the settlement event dedupe
  snapshot-restore path: `SettlementEventDedupe.restore`
  rebuilding a receiver-side dedupe from a persisted (JSON
  round-tripped) snapshot of 1,000 fixed ids
  (`bench-restore-0000`..`bench-restore-0999`, all first seen at
  the restore instant on a fixed clock), restored under the
  default TTL and capacity, built once outside the timed loop.
  Hand-written expectations: 1,000 live entries with the
  observability counters restarting at zero. The exhaustive
  check runs once outside the timed loop (all 1,000 ids judged
  duplicates, an unseen id keeping first-sighting semantics);
  every timed iteration re-checks the counters and spot-checks
  the first / middle / last ids. The README Benchmarks table
  was refreshed from one real run (taken under parallel
  shared-host load, as the README environment note records) and
  gained the row.
- CLI demo coverage for the batch settlement pipeline: the demo
  now closes by running `buildSettlementReports` over its three
  fixed escrows in released -> still-`FUNDED` -> refunded order,
  printing each per-item result (the `FUNDED` escrow lands as
  `{escrowId, error}` in the middle of the batch and does not
  block the refunded report after it), then
  `summarizeSettlementReports` prints the reconciliation summary
  (2 reports, 1 error; deposit / inflow / outflow totals of
  21,260 over the two golden 10,630 deposits; per-party nets
  sponsor -10,630, creator 10,098.50, platform 531.50, referrer
  0). `DemoResult` exposes the pending escrow, the batch
  results, and the summary; the demo tests pin the batch shapes,
  the exact error message, and the hand-computed summary totals.
- Benchmark coverage for the watchdog execution paths:
  `expireOverdueEscrows` and `actOnStaleEscrows` (with the
  production action `(e) => e.dispatch("EXPIRE")`) over the
  bench's fixed mixed batch of 100 escrows — the execution layer
  behind the existing screening rows, rebuilt fresh on every
  iteration because the executors mutate their inputs (the
  rebuild cost is inside the timed region). Every timed
  iteration self-checks result ids in batch order, success
  flags, post-states, and the appended EXPIRE audit entries
  against hand-counted expectations (40 of 40 expire attempts
  and 70 of 70 stale actions succeed — FUNDED and
  MILESTONE_SUBMITTED both carry an EXPIRE edge), never derived
  by calling the executors. The README Benchmarks table was
  refreshed from one real run (taken under heavy shared-host
  load, as the README environment note records) and gained
  the two rows.
- Benchmark coverage for the release settlement netting path:
  `settleRelease` over 4 fixed representative inputs (the golden
  10,630 at 500 bps, 1,000 at 500 bps with 100 referral credits, a
  large gross of 1,000,000 at 250 bps with 1,250.25 credits, and a
  10-at-125-bps half-cent rounding edge), built once outside the
  timed loop. Every timed iteration self-checks each result's
  proFee / net against hand-computed expectations (531.50 /
  10,098.50; 50 / 850; 25,000 / 973,749.75; 0.13 / 9.87), never
  re-derived through the implementation under test. The README
  Benchmarks table was refreshed from one real run (taken under
  parallel shared-host load, as the README environment note
  records) and gained the row.
- Benchmark coverage for the quorum snapshot-restore path:
  `restoreQuorum` rebuilding a live quorum from a persisted
  (JSON round-tripped) snapshot of the bench's fixed 9-signer /
  threshold-5 quorum carrying 7 recorded approvals (dao-1..dao-7,
  one second apart on a stepped fixed clock), built once outside
  the timed loop. Every timed iteration self-checks the restored
  quorum against hand-written expectations (quorum reached, 7
  counted approvals in record order, 7 audit-log entries), and a
  pre-check outside timing verifies that re-snapshotting the
  restored quorum reproduces the persisted snapshot byte-for-byte.
  The README Benchmarks table was refreshed from one real run
  (taken under heavy shared-host load, as the README environment
  note records) and gained the row.
- Benchmark coverage for the settlement batch webhook path:
  `buildSettlementWebhooks` over the bench's fixed batch of 4
  pre-built results (released / refunded / released reports plus one
  per-item error), timed after the batch reports are built outside
  the loop, with a shared fixed `now` and a deterministic counter
  `eventIdFactory`. Every timed iteration self-checks the result
  shape against hand-derived expectations (3 signed webhooks with
  distinct eventIds `bench-batch-event-1..3` in input order, each
  re-verified with `verifySettlementWebhook`; the error entry
  forwarded byte-identical with no webhook and no eventId consumed).
  The README Benchmarks table was refreshed from one real run and
  gained the row.
- Benchmark coverage for the settlement batch summary path:
  `summarizeSettlementReports` aggregating the bench's fixed batch
  of 4 pre-built results (released / refunded / released reports
  plus one per-item error) into outcome counts, deposit / inflow /
  outflow totals, and per-party nets, self-checked on every timed
  iteration against hand-derived expectations (3 reports + 1 error,
  total deposit 31,890, sponsor net −21,260, creator net 20,197,
  platform net 1,063). The README Benchmarks table was refreshed
  from one real run and gained the row.
- The CLI demo now walks a second escrow through the dispute branch:
  `VERIFY_FAIL` into `DISPUTED`, a 2-of-3 arbitrator quorum (demo scale
  of the FAQ's 5/9 DAO multi-sig, same M-of-N rule) collected vote by
  vote on a fixed injected clock — a below-threshold
  `dispatchArbitration` attempt is refused (`arbitration requires
  quorum: 1/2 approvals`) with the escrow's state and history
  untouched, then the reached quorum dispatches `ARBITRATE_REFUND` to
  `REFUNDED` and the branch closes with the refund settlement report
  (full deposit back to the sponsor, balanced). `runDemo()` returns
  the dispute escrow, its report, the quorum, and the refusal message;
  the demo tests pin the branch chain, quorum log, and refund figures.
  To keep that branch deterministic, `dispatchArbitration` gained an
  optional final `ArbitrationDispatchOptions` argument forwarding an
  injectable audit timestamp / actor to the arbitration entry.
- The CLI demo includes a settlement webhook step: after the
  settlement report it builds the signed `escrow.settled` webhook
  from the report via `buildSettlementWebhook` (fixed `eventId`/`at`
  and a demo-only secret printed in `src/demo.ts`, not a real
  credential), prints the payload fields and `sha256=` signature,
  and self-verifies with `verifySettlementWebhook` over the raw body
  bytes. `runDemo()` returns the webhook and its verification result;
  the demo tests pin the payload field set/values against the
  webhooks fixture shape and assert a tampered deposit fails
  verification.
- Benchmark coverage for the event-sourced replay path:
  `Escrow.fromHistory` rebuilding a live escrow from the bench's
  detached 4-entry chained history fixture (full validation and
  hash-chain re-verification per call), self-checked outside the
  timed loop — the rebuild reproduces the original escrow's state
  and history exactly, and a rebuild from the fixture's 3-entry
  VERIFIED prefix accepts the fixture's own RELEASE step with no
  seq gap, landing entry-for-entry identical to the full fixture.
  The README Benchmarks table was refreshed from one real run and
  gained the row.
- Benchmark coverage for two payments hot paths: settlement webhook
  fan-out delivery (`deliverSettlementWebhookToMany` to 4 endpoints
  through a fake global `fetch`, zero network, with per-endpoint
  signature verification as a self-check) and receiver-side event
  dedupe (`SettlementEventDedupe.checkAndRecord` duplicate hits over
  1,000 pre-recorded `eventId`s under a fixed injected clock, with
  stats counters cross-checked against the calls made). The README
  Benchmarks table was refreshed from one real run and gained both
  rows.
- Quorum snapshot export/restore: `quorum.snapshot()` exports the full
  approval audit trail plus the configuration it was collected under
  as plain JSON, and `restoreQuorum(config, snapshot)` rebuilds the
  quorum after a restart under strict validation (unknown signer,
  exact duplicate entry, bad timestamp, or any threshold/signer/expiry
  mismatch with the supplied config is rejected). Expiry keeps aging
  from the original timestamps — restoring never refreshes an approval.
- `buildSettlementReports(inputsList)` batch settlement reporting: the
  same per-escrow inputs as `buildSettlementReport`, returning one
  `{ escrowId, report }` or `{ escrowId, error }` result per input in
  input order, so one non-terminal or corrupted escrow never aborts the
  whole batch. Pure — no escrow state or history is mutated.
- `transitionTableJson()` exports the transition table as canonical JSON
  (declaration order, pinned `{ from, event, to }` key order), with the
  committed snapshot `test/__snapshots__/transitionTable.snapshot.json`
  cross-checked against `transition()` / `allowedEvents()`.
- `SECURITY.md` now has a "Reporting a security issue" section matching
  the other demo repositories: open an issue, never include secrets or
  credentials, with webhook-signing, audit-hash-chain, and
  money-conservation reports especially welcome.
- `dispatchArbitration` now forwards the full retry-safety surface:
  `ArbitrationDispatchOptions` widens from `Pick<DispatchOptions,
  "at" | "actor">` to include `idempotencyKey` and `expectedSeq`, both
  passed straight through to `Escrow.dispatch`. A timed-out caller can
  now retry the funds-terminal arbitration call with the same
  `idempotencyKey` and get a pure no-op instead of
  `invalid transition: ARBITRATE_RELEASE from RELEASED`. The key is
  consumed only by a *successful* dispatch — the quorum gate throws
  before the escrow is touched, so gathering the missing approvals and
  retrying with the same key works. `expectedSeq` is checked first
  inside dispatch (before the dedupe), so a stale seq is a loud
  `dispatch conflict`, never a silent no-op. README FAQ multi-sig
  options section and JSDoc updated with the guard ordering.
  `test/arbitrationDispatchOptions.test.ts` (12 cases). README test
  count updated to the true 769.

### Fixed

- `calculateDeposit` now rejects non-finite deposit computations (backlog
  #545): finite-but-huge inputs (e.g. `complexityMultiplier: 1e308`, which
  passes the per-field finiteness guard) could overflow the intermediate
  arithmetic to `Infinity`, and `round2(Infinity)` stays `Infinity` — the
  old code only checked `deposit < 0` and returned
  `{ deposit: Infinity }`, which would poison every downstream money sum
  (settlement ledgers, webhook payloads). The new `!Number.isFinite(deposit)`
  check fails fast with the explicit error
  `deposit computation overflowed: inputs too large` (pure function, no
  partial breakdown escapes). The negative-deposit guard keeps its own
  error, so the two failure modes stay distinct. README "How precise is
  the money math?" documents the rejection; eight new tests cover the
  overflow via multiplier/creatorPool/baseFee, the exact error message,
  large-but-finite deposits (1e15, 1e306) still accepted, and the golden
  10630 vector unchanged. README test count updated to the true 729.

- De-flaked the history parser fuzz timing guard: the per-call 50ms
  wall-clock assertion in `historyParserFuzz` shared the load-sensitive
  construction that failed for real in the sibling repos (a 101.6ms
  scheduler pause on sub-millisecond work in dataquest). The guard now
  asserts the corpus median against the same 50ms budget, plus a
  1000ms catastrophic worst-case bound, so a systematic per-call
  slowdown still fails while a single pause does not. Tests only; no
  behavior change.

- FUND amounts are normalized to cents at dispatch (backlog #542):
  `dispatch("FUND", …, amount)` now applies the library's `round2` after
  `assertNonNegativeMoney` and before the deposit-cap check, so the recorded
  audit entry, the cap comparison, and downstream settlement math all see
  the same cent value — the README "all amounts are rounded to cents" claim
  is now true at the dispatch boundary. Parsers (`fromJSON`/`fromHistory`/
  NDJSON) still accept legacy sub-cent snapshots without re-normalizing
  them.

### Fixed

- `reconcileSettlements` is partial-release aware (2026-11-07, backlog
  #950): a `partially-released` report is now compared against
  `partialSettlement.released` — the amount that actually left escrow —
  instead of `totalOutflow` (the full locked deposit). A ledger row
  carrying the honest released slice (4,252 of the golden 10,630
  deposit) matches; a mismatch reports `reportAmount` as the released
  slice with a `reason` naming the partial-release basis
  (`partial release: compared against partialSettlement.released, not
  totalOutflow`). Currency-first precedence, the no-amount
  reference-only match, cent-precision comparison, and terminal-outcome
  behavior are unchanged, and a hand-built `partially-released` report
  without `partialSettlement` still falls back to `totalOutflow`. 10
  new tests in `test/reconcileSettlementsPartialRelease.test.ts`;
  README reconciliation and partial-release sections and test counts
  updated (1376 -> 1386).

### Fixed

- `escrowsByFilters` now rejects unknown filter keys fail-closed
  (2026-11-09, backlog #1012): only `state`, `actor`, and `event`
  are accepted — a misspelled axis name such as `states` previously
  slipped past the per-value validation and returned the unfiltered
  batch, so a typo masqueraded as "no escrow matches" in reverse
  (everything matches). An unknown key now throws
  `invalid escrowsByFilters: unknown filter "<name>"`, checked at
  the entry before any value validation, and a non-object `filters`
  argument throws `invalid escrowsByFilters: filters must be an
  object, got …` instead of a `TypeError` from the first property
  read. The legal axes, the empty-object "select all" behavior, and
  the single-axis validation rules are unchanged. 4 new tests in
  `test/escrowsByFiltersCombined.test.ts`; README filter section and
  test counts updated (1553 -> 1557).

## [0.1.0]

The only version declared in `package.json`. Entries cover the commit
history from the initial commit (2026-10-02) through 2026-10-11.

### Added

- Deterministic escrow state machine and campaign fee calculator
  (ALLWEB3 reproduction): typed states, events, transition table, and
  the golden deposit vector (2026-10-02, `c0b89ab`).
- Settlement report built from the append-only audit history, with
  per-party inflow/outflow/net accounting and a conservation check
  (2026-10-03, `8e0b1dc`).
- Dispatch-boundary `FUND` amount validation (finite, non-negative),
  and escrow top-ups via the `FUND` self-loop from `FUNDED`
  (2026-10-05, `567f35d`; 2026-10-06, `528d85e`).
- JSON snapshot persistence (`toJSON` / `fromJSON`) with strict
  validation, a snapshot schema version (`v: 1`) with legacy
  pass-through, and `Escrow.fromJSON` accepting `EscrowOptions` so a
  restored escrow keeps its guardrails (2026-10-05, `5a8d51a`;
  2026-10-08, `6b4bd2f`; 2026-10-09, `58badf6`).
- M-of-N arbitration quorum: approval counting, approval revocation
  before the threshold is reached, `dispatchArbitration` wiring quorum
  to the arbitration dispatch, quorum approval audit timestamps
  (`approvalLog`), and an optional `maxApprovalAgeMs` expiry window
  for approvals (2026-10-05, `3b2409c`; 2026-10-06, `cf2011c`,
  `0209fdc`; 2026-10-07, `d1d84c4`; 2026-10-10, `79ba27d`).
- Settlement webhooks: signed settlement notification payload,
  delivery with retries and backoff, retry on HTTP 429 honoring
  `Retry-After`, multi-secret rotation on verification, a unique
  `eventId` delivery ID on the payload, an opt-in `maxAgeMs`
  freshness check and a `maxFutureSkewMs` future-timestamp bound on
  verification, a `releasePath` field on the payload, multi-endpoint
  fan-out delivery, external `AbortSignal` support, and the
  `SettlementEventDedupe` receiver-side `eventId` deduplication
  helper with snapshot export/restore (2026-10-06, `45d0649`,
  `784fe38`; 2026-10-07, `e982569`, `74d924c`; 2026-10-08, `058f396`,
  `d23330a`, `86badce`; 2026-10-09, `4599fdf`; 2026-10-10, `eacf048`,
  `46377ab`, `fa668ab`, `7158ae8`).
- Dispatch idempotency keys for retry safety, persisted in snapshots
  so a restored escrow still rejects an already-consumed key
  (2026-10-06, `d6a9bc3`; 2026-10-09, `ffe879f`).
- Deadlines and watchdogs: escrow deadlines with `expiredEscrows`
  screening, the `expireOverdueEscrows` batch executor, dwell-time
  `staleEscrows` screening, and the `actOnStaleEscrows` watchdog
  executor (2026-10-07, `62a2e6a`; 2026-10-08, `fd99218`;
  2026-10-09, `b79ba5f`; 2026-10-11, `b70b61e`).
- Audit-history SHA-256 hash chain for tamper evidence, with an
  optional keyed HMAC mode (2026-10-08, `29c9dee`;
  2026-10-09, `25c9bd4`).
- Deposit risk controls: `EscrowOptions.maxDeposit` deposit cap
  (2026-10-08, `7841bcd`), opt-in evidence reference on
  `VERIFY_PASS` (`requireVerifyEvidence`) (2026-10-07, `30d99a4`),
  and event-level RBAC with an actor allowlist (2026-10-09,
  `d0ccfd2`).
- Dispatch observability and concurrency: a `subscribe()` dispatch
  hook for in-process notification fan-out, an injectable audit
  timestamp via `DispatchOptions.at`, and an optimistic-concurrency
  guard via `DispatchOptions.expectedSeq` (2026-10-07, `8b13608`;
  2026-10-09, `d7383df`; 2026-10-10, `9a9da80`).
- NDJSON audit-log export/import (2026-10-09, `9dceccd`).
- Mermaid state diagram generated from the transition table
  (`npm run diagram`) (2026-10-10, `19a09bf`), a benchmark script
  (`npm run bench`) for the dispatch, chain, report, and webhook
  paths (2026-10-10, `f5d3ea8`), and a deterministic CLI demo
  (`npm run demo`) (2026-10-10, `95612b3`).

### Fixed

- Fail fast when the `FUND` amount is missing or mismatched on the
  settlement path, and validate the terminal event on the
  refunded/expired settlement paths (2026-10-05, `de0afcf`,
  `a592b2f`).
- Validate the `dispatch` note type and the constructor `id`, and
  return a frozen snapshot from the `history` getter so the audit
  log cannot be tampered with through it (2026-10-07, `9e0e673`,
  `6963335`).
- Compare `FUND` totals and the `maxDeposit` cap at cent precision
  (2026-10-07, `aa7d983`; 2026-10-08, `dc5fe45`).
- `buildSettlementReport` verifies the audit history hash chain
  before producing any accounting (2026-10-08, `ada0b9a`).
- Reject unknown fields in the escrow snapshot parser (fail-closed)
  (2026-10-09, `36786ac`).
- Webhook delivery never follows 3xx redirects, and the 429
  `Retry-After` wait is capped with `maxRetryDelayMs`
  (2026-10-07, `b344e38`; 2026-10-08, `881aa7d`).
- Keep the webhook backoff timer and the per-attempt timeout timer
  ref'd so an awaited delivery always settles (2026-10-10,
  `402e8b6`, `d17b5e4`).
- Point the package `main`/`types` entry points at the real
  `dist/src` entry, and add a `package.json` `exports` map for it
  (2026-10-11, `f5adfcc`, `fc92b9b`).

### Tests

- Accounting invariants: fees never negative, deposit equals the sum
  of its parts, payout never exceeds the deposit (2026-10-04,
  `77bb125`).
- Deterministic seeded random walks over legal events (seed
  20261005, 200 walks) asserting no deadlock, history integrity,
  payout at most the funded amount, and seed reproducibility
  (2026-10-04, `1ba2a40`).
- Seeded fuzz coverage for the NDJSON, history, and snapshot parsers
  (2026-10-11, `ac807f6`).
- Webhook abort tests triggered from server events instead of
  wall-clock timers, and a test that executes the README Quickstart
  code block against the built entry point (2026-10-11, `7dcca3f`,
  `0d7c9f6`).

### Documentation

- Mermaid state diagram synced with the code via `transitionTable()`
  (2026-10-03, `8ffe022`).
- An honest FAQ covering the off-chain scope, the fee formula source,
  and the gaps against a real on-chain stack (2026-10-05, `627e237`).
- `SECURITY.md` describing trust boundaries for quorum, money, and
  webhooks (2026-10-06, `0d19b31`).
- README test-count alignment with the actual `npm test` output, and
  `expiredEscrows` JSDoc pointing at the `expireOverdueEscrows`
  executor instead of a bare-loop pattern (2026-10-06, `adcf377`;
  2026-10-09, `1222d89`).

### CI and packaging

- An MIT `LICENSE` file (2026-10-10, `3264e00`).
- Publishing to GitHub Packages as the scoped
  `@toniadreal/escrow-state-machine-ts` package, with the publish
  workflow running on Node 22 (2026-10-10, `2735849`, `d1885a6`).
- A GitHub Actions workflow running the test suite on push and pull
  requests (Node 20/22) (2026-10-11, `f4d1c46`).
