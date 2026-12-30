/**
 * Demo: drive one escrow through the full happy path
 * CREATED -> FUNDED -> MILESTONE_SUBMITTED -> VERIFIED -> RELEASED,
 * print the append-only audit history plus the final settlement report,
 * verify that history's hash chain with `verifyHistoryChain` — the
 * intact chain passes, and a detached copy whose FUND entry's amount
 * is altered fails, while the escrow's own history stays untouched —
 * then build the signed settlement webhook for the released escrow and
 * verify it the way a receiver would. The same settlement is then
 * signed a second way — with the opt-in Ed25519 private key (#1567):
 * the receiver verifies it against the published public key and
 * through a `keyId` → key resolver, while a copy whose deposit moved
 * by one unit and a verification under an unknown `keyId` both fail
 * closed. The HMAC webhook is then
 * re-verified under the opt-in freshness window (`maxAgeMs` /
 * `maxFutureSkewMs` on an injected `now`): inside the window and
 * exactly at its inclusive boundary it passes, past the window the
 * still-valid signature is refused fail-closed, and a payload whose
 * `at` runs ahead of the receiver's clock beyond the skew bound is
 * refused too. That same webhook is then re-verified under secret
 * rotation (`{ secrets: [newSecret, oldSecret] }`): the main
 * webhook — signed with the demo secret, which plays the old
 * secret — verifies, a twin signed with the rotated-in secret over
 * the identical payload (same fixed `now` / `eventId`) verifies
 * too, a twin signed with an unrelated secret is refused (`false`,
 * no throw — all-mismatch fails closed), and an empty `secrets`
 * array throws the pinned configuration error instead of silently
 * passing. That same webhook is then re-verified under the opt-in
 * `requireEventId` gate: the keyed payload passes, while a twin
 * with `eventId` stripped and re-signed over the keyless bytes is
 * refused even though its signature is valid — and still verifies
 * with the option off, pinning the legacy signature-only behavior.
 * That same webhook is then run through
 * `verifySettlementWebhookStrict()` — the recommended receiver path,
 * all three gates on by default (5-minute `maxAgeMs`, 60-second
 * `maxFutureSkewMs`, `requireEventId`): fresh (1 minute after `at`)
 * it passes, the identical signed body 10 minutes after `at` is
 * refused, and the keyless twin is refused at the fresh instant —
 * the three gates in one call.
 * The receiver side then runs
 * that webhook's `eventId` through `SettlementEventDedupe` on a fixed
 * clock: the first delivery is new (booked), an immediate redelivery
 * is a duplicate (skipped), and after the clock advances by exactly
 * the TTL the same id counts as new again. The receiver side then
 * probes that same story read-only: a fresh dedupe on the same fixed
 * clock answers `has` on one fixed id — unseen before any record
 * (and the record after still counts as first sighting), seen on
 * both probes after the record with the counters untouched, and
 * unseen again once the clock advances by exactly the TTL, the
 * probes having renewed nothing and the expired probe having
 * revived nothing — the check-before-verify probe a receiver runs
 * before spending a signature verification. The sender side then
 * parses `Retry-After` hints with `parseRetryAfter` on the same
 * fixed clock: a fixed corpus (delay-seconds, a whitespace-padded
 * value, future and past HTTP-dates, a signed value, a garbage
 * string, and null) is printed value by value — both hint forms
 * normalize to milliseconds, a past date yields 0, and unparsable
 * or absent values yield `undefined`, the caller's cue to fall
 * back to exponential backoff. A second escrow then walks the
 * dispute branch: VERIFY_FAIL lands it in DISPUTED, a 2-of-3 arbitrator
 * quorum is collected vote by vote — `remainingApprovals()` is read
 * before the first vote, after it, and at threshold (2 → 1 → 0,
 * collected + remaining = threshold at each step) — after the first
 * vote the quorum is snapshotted, round-tripped through JSON, and
 * restored with `restoreQuorum` at the identical count (the
 * arbitration-restart path), with one below-threshold arbitration
 * attempt refused without touching the escrow — and the reached
 * quorum refunds the sponsor in full (REFUNDED), closing with
 * that escrow's refund settlement report. Right after the refund,
 * the demo rebuilds the main settlement's webhook twice with no
 * `eventId` option: both builds carry the same deterministically
 * derived `eventId` and the same signature, the dispute escrow's
 * settlement derives a different id, an explicit `eventId` still
 * overrides, and a fresh receiver dedupe counts the first build new
 * and the rebuild a duplicate — the rebuild is dropped, not booked
 * twice. Right after that, a fresh 2-of-3 quorum at threshold is sealed into an HMAC-signed
 * snapshot envelope with `exportSignedQuorumSnapshot`: a detached
 * copy with exactly one byte changed inside the snapshot is refused
 * at restore with the pinned MAC-mismatch error, the untampered
 * envelope restores at the identical 2-of-2 count, and an envelope
 * sealed with a past `expiresAt` and a restore under the wrong
 * secret are each refused with their pinned errors — the
 * tamper-evident restart, all sides asserted outside the printing
 * against hand-pinned expectations. A signed-approvals segment then
 * shows the other half of quorum trust: a fresh 2-of-3 quorum with
 * Ed25519 public keys registered for two of the three arbitrators
 * collects votes with `approveSigned()` — a valid signature counts
 * and marks the log entry `verified: true`, a signature made with
 * the wrong key is refused and records nothing, and the signer with
 * no registered key cannot use `approveSigned()` at all — the key
 * pairs are generated fresh on every run and only the verdicts are
 * printed, never a key or a signature, so the output stays
 * byte-identical. A time-travel segment then
 * walks a fresh escrow through FUND -> SUBMIT_MILESTONE ->
 * PARTIAL_RELEASE on fixed timestamps and asks `stateAt` what
 * state it was in at five fixed moments — before the first entry
 * (CREATED), exactly on the FUND entry (FUNDED: the boundary is
 * inclusive), between SUBMIT_MILESTONE and PARTIAL_RELEASE
 * (MILESTONE_SUBMITTED), exactly on the PARTIAL_RELEASE entry
 * and after it (FUNDED both times) — with the module-level
 * `stateAtFromHistory` agreeing on the raw log and an
 * unparseable time refused with the pinned error, all sides
 * asserted outside the printing against hand-pinned expectations.
 * The demo closes with the
 * day-end batch pipeline over all three escrows: `buildSettlementReports`
 * builds one report per escrow with per-item error isolation (the
 * third escrow is still FUNDED, so it lands as `{escrowId, error}`
 * without blocking the batch), `summarizeSettlementReports`
 * aggregates the batch into one reconciliation summary, and
 * `buildSettlementWebhooks` then signs one webhook per successful
 * report from that same batch result — each with its own
 * factory-generated `eventId`, the failed entry forwarded as
 * `{escrowId, error}` — with a receiver-side re-verification of a
 * built webhook printed per successful item. Right after the
 * summary, an `unreconciledSettlements` screen over the same batch
 * — plus a release carrying a `settlementRef` and an arbitration
 * release — prints the two releases still missing payment evidence:
 * the main escrow, released with no ref, and the arbitration-released
 * escrow, which by construction can never carry one. The main report is
 * then delivered for real in a fan-out segment:
 * `deliverSettlementWebhookToMany` sends that one logical
 * settlement event to three fixed endpoints through an injected
 * deterministic fake `fetch` (zero network — the library's
 * delivery layer calls the global `fetch`, so the fake is
 * installed on `globalThis` for this segment only and the
 * original is restored afterwards): every endpoint answers 200
 * on the first attempt, so the aggregate reads 3 delivered /
 * 0 failed; the captured calls are asserted, outside the
 * printing, to carry byte-identical bodies (one shared
 * `eventId`, one shared `at`), each signed with its own
 * endpoint's secret and verifiable only under that secret.
 * Because delivery is asynchronous, `runDemo` is async.
 * The demo closes with a
 * watchdog screening over three further escrows on one fixed `now`:
 * `staleEscrows` selects by dwell in the current state (the last
 * history entry's `at` against a per-state budget, deadline ignored)
 * while `expiredEscrows` selects the same batch by absolute deadline
 * — the two axes pick different escrows — and `actOnStaleEscrows`
 * then expires the one stale escrow, its dispatch pinned to the same
 * fixed `now` so no wall clock enters the audit history. A final
 * deadline-watchdog section then screens three more escrows with
 * `expiredEscrows` on the same fixed `now` and runs that selection
 * through the `expireOverdueEscrows` executor: the DISPUTED escrow
 * past its deadline has no EXPIRE edge (backlog #1422: expiry must
 * not let a party walk out of arbitration), so it lands as a per-item
 * error without blocking the past-deadline FUNDED escrow after it,
 * which expires; the third escrow is stale-only (its deadline is
 * still ahead), so the deadline executor never attempts it — the
 * two watchdog axes pick disjoint subsets of this batch too. The
 * executor pins the fixed screening `now` as each EXPIRE entry's `at`
 * (no wall clock enters the audit history); the demo prints each
 * result's entry citation (seq/from/to/at, all pinned to the fixed
 * now), so its printed output stays byte-identical across runs.
 * Before either executor runs, the demo rehearses both axes with
 * `dryRun: true` over the SAME batches (backlog #1494) — the stale
 * axis would act on the one stale escrow, the deadline axis would
 * expire the FUNDED escrow and classifies the DISPUTED one
 * unexpirable — and a closing rehearsal segment prints both
 * verdicts, the zero-residue check (no state or history change
 * through either dry run), and the rehearsal==live match, so a
 * finance operator sees the "rehearse first, then execute" shape
 * before any batch expiry runs for real. A stale-patrol section
 * then screens five more escrows with `staleEscrows` alone under a
 * patrol budget map (CREATED / FUNDED / RELEASED at 7 days, VERIFIED
 * unmapped): only the long-stuck FUNDED escrow is selected — the
 * exactly-at-budget, terminal, no-history and unmapped-state escrows
 * are each excluded for a different pinned reason — and a
 * notify-only `actOnStaleEscrows` action records it without
 * dispatching anything; an unknown state name in the map is shown
 * failing fast with the exact `invalid maxAgeByState` error. The
 * demo then prints an
 * allowed-events listing: `allowedEvents(state)` is run
 * over all 8 states in transition-table order and printed as a
 * one-line-per-state overview — the query an escrow-list UI or a
 * watchdog consults to decide what an escrow can do next — with
 * the three terminal states (RELEASED / REFUNDED / EXPIRED)
 * returning the empty list, and the main escrow's own RELEASED
 * state called out on its own line as that same empty set. The demo
 * then prints a deposit-provenance segment:
 * `depositAmountFromHistory` traces the locked deposit back out of
 * the main escrow's audit history alone (the sum of every FUND
 * amount — the golden 10,630 the settlement report above was built
 * on), and a fixed copy of that history with every FUND entry
 * removed is shown failing with the explicit
 * `settlement requires a FUND amount` error — a history that cannot
 * corroborate a deposit settles nothing, rather than guessing.
 * The demo then shows a settlement-split segment:
 * `settleRelease` splits that same golden deposit in isolation —
 * gross 10,630 at the main escrow's 500 bps pro fee yields a
 * 531.50 platform fee and a 10,098.50 creator net with zero
 * referral credits, the three parts summing back to the deposit
 * exactly — the same split the settlement report above was built
 * on, shown as the pure function's own input and output.
 * The demo then shows a staged top-up segment: a separate escrow
 * (DEMO-ESC-025) is funded in two instalments — the golden 10,630
 * first, then a 2,000 top-up on the FUNDED self-loop the state
 * machine has carried since the top-up feature landed — so
 * `depositAmountFromHistory` traces 12,630 from the two FUND audit
 * entries alone, and the escrow then walks the same happy path to
 * RELEASED and is settled at 500 bps: pro fee 631.50, net
 * 11,998.50, and the released report's four party nets (sponsor
 * −12,630 / creator +11,998.50 / platform +631.50 / referrer 0)
 * conserving the deposit exactly. Staged funding is the payment
 * reality the single-FUND golden path never shows; the deposit
 * summation the audit trail corroborates is asserted outside the
 * printing, hand-pinned, and the main escrow's chain is untouched.
 * The demo then shows an audit-history NDJSON round-trip
 * segment: the main escrow's history is exported with
 * `historyToNdjson` (one JSON entry per line, seq order) and read
 * back with `historyFromNdjson` — the persistence channel an
 * escrow's fund-flow audit log uses to land on disk and feed
 * reconciliation — and the round-tripped entries are asserted,
 * outside the printing, to match the original history verbatim:
 * same entry count, continuous seq chain, and the final entry
 * landing in RELEASED. The demo then shows an overdue
 * judgement segment: a further funded escrow with a fixed
 * deadline is judged by `isOverdue` at three fixed instants —
 * before the deadline (false), exactly at the deadline (true:
 * the boundary counts as overdue), and after it (true) — the
 * advisory boolean a watchdog reads before it dispatches EXPIRE
 * explicitly; the judgement itself dispatches nothing and the
 * escrow stays FUNDED.
 * The demo then shows a state-diagram generation
 * segment: `stateDiagram()` renders the transition table as the
 * Mermaid stateDiagram-v2 block the README embeds verbatim —
 * 26 lines, 19 of them edge lines, one per transition-table
 * edge — and the segment asserts, outside the printing, that
 * the edge count equals `transitionTable()`'s edge count, so a
 * diagram whose shape broke would fail the demo itself.
 * The demo then shows a README diagram sync check
 * segment: `readmeDiagramInSync()` (imported directly
 * from `src/diagram.ts`, as the benchmark does — it is not
 * re-exported from the package entry) reads this repo's
 * README and reports whether it embeds the exact
 * generated block, and the demo prints that verdict
 * (hand-pinned to `true` and cross-checked against the
 * diagram tests) — the sync conclusion itself, shown
 * instead of only asserted by the test suite; on drift
 * the segment's failure message says how to repair it
 * (regenerate with `npm run diagram` and paste the
 * generated block into README.md).
 * The demo then shows a standalone history-parsing
 * segment: the main escrow's history is serialized to JSON and
 * parsed back on its own with `parseEscrowHistory()` — no
 * `Escrow` instance involved — the recovery / reconciliation
 * pre-flight that validates an untrusted audit history (entry
 * shapes, chain continuity, hash-chain re-verification) before
 * anything rebuilds from it; the parsed entries are asserted,
 * outside the printing, to match the original history verbatim,
 * and a detached copy whose middle entry's note is rewritten is
 * shown failing with the explicit hash-chain-broken error,
 * while the escrow's own history stays untouched.
 * The demo then shows an event-sourced rebuild
 * segment: a fixed advisory deadline is attached to the main
 * escrow (it lives only in the snapshot envelope, never in
 * the history), and the escrow is then rebuilt from its
 * history alone with `Escrow.fromHistory()` — the rebuilt
 * escrow lands in the same RELEASED state with a history
 * identical to the original verbatim, but its deadline is
 * undefined: what a bare history cannot restore (the
 * deadline, the consumed idempotency-key set, and
 * subscriptions) is exactly the rebuild trade-off the
 * `fromHistory` doc comment states, and it is asserted
 * outside the printing.
 * The demo then shows a snapshot round-trip
 * segment: the main escrow — still carrying that fixed
 * deadline — is exported with `toJSON()` (the serialized
 * snapshot printed with its byte count) and restored with
 * `Escrow.fromJSON()` from the parsed serialization: the
 * restored escrow lands in the same RELEASED state with a
 * history identical to the original verbatim, and its
 * deadline IS restored — the snapshot envelope (state +
 * history + deadline + the consumed idempotency-key set)
 * is the persistence channel that carries exactly what a
 * bare history cannot, the contrast the rebuild segment
 * above sets up; the fidelity is asserted outside the
 * printing.
 * The demo then shows a machine-readable
 * transition-table segment: `transitionTableJson()`
 * serializes the same transition table the state-diagram
 * segment renders for humans as canonical JSON — the form
 * a caller feeds to static validation or code generation —
 * printed with its serialized byte count and edge total,
 * and the segment asserts, outside the printing, that the
 * edges parsed back from the JSON match `transitionTable()`
 * edge for edge (every `from` / `event` / `to` triple), with
 * the edge total hand-pinned at the same 16 the committed
 * snapshot and the diagram tests pin.
 * The demo then shows a money-guard segment:
 * `assertNonNegativeMoney()` — the boundary check every
 * amount entry point shares — is run over a fixed legal
 * corpus (0, a cent, the golden deposit, a large amount
 * with cents), which passes without throwing, and over a
 * fixed illegal pair (a negative amount and NaN), each
 * rejected with the exact
 * `amount must be a finite non-negative number` error —
 * illegal money stopped at the boundary, before any
 * accounting sees it; both sides are asserted outside the
 * printing against hand-pinned expectations.
 * The demo then shows a deposit-cap segment: a separate
 * risk control (`EscrowOptions.maxDeposit`) — a branch
 * escrow capped at 10000 accepts FUND 9000, rejects an
 * over-cap FUND 2000 with the exact `deposit cap exceeded`
 * wording and zero history residue, then accepts a
 * boundary top-up of 1000 that lands exactly on the cap
 * (cent-precision comparison); all three outcomes are
 * asserted against hand-pinned fixtures.
 * The demo then shows a subscription segment:
 * a branch escrow carries one fixed collecting listener
 * subscribed via `Escrow.subscribe()` — the fan-out seam
 * a reconciliation / notification side wires into — which
 * receives `(event, from, to, entry)` after each of two
 * fixed dispatches, in order and matching that escrow's
 * audit history entry for entry; the listener is then
 * unsubscribed (twice — unsubscribe is idempotent) and a
 * third fixed dispatch moves the escrow while producing
 * zero new notifications; both sides are asserted outside
 * the printing against hand-pinned expectations.
 * The demo then shows a deadline-clearing
 * segment: a further funded escrow carries a fixed past
 * deadline and reads overdue at a fixed later instant,
 * then `clearDeadline()` — the entry point for a deadline
 * cancelled by an extension agreement — removes it, so
 * `getDeadline()` reads back `undefined` and the overdue
 * judgement at the same instant turns false; a second
 * funded escrow that never carried a deadline shows the
 * same call as a harmless no-op; both sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo then shows a quorum approval-log
 * segment: `approvalLog()` on the dispute quorum prints
 * the full approval audit trail — each arbitrator with
 * the fixed timestamp of their vote, including the vote
 * cast before the simulated restart, which kept its
 * original timestamp through the snapshot round-trip —
 * and a separate quorum carrying a fixed
 * `maxApprovalAgeMs` window shows the expiry contrast
 * on a fixed clock: once the clock advances past the
 * window for the oldest vote, that approval stops
 * counting (the count drops and quorum is lost) while
 * `approvalLog()` still retains the expired entry —
 * expiry never deletes the audit trail; only `revoke()`
 * removes a signer's entries. Both sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo then shows a quorum approval-evidence
 * segment: a fresh quorum on a fixed clock (2-of-3, same signer ids
 * as the dispute quorum) collects two votes on the same quorum —
 * arb-1 approves with an evidence reference (a governance proposal
 * id) and arb-2 approves without one — and `approvalLog()` prints
 * both entries with their evidence fields (present for arb-1, absent
 * for arb-2); the quorum is snapshotted, round-tripped through JSON
 * and restored with `restoreQuorum`, and the restored trail is
 * identical — the evidence survived the restart with its original
 * timestamp — and then arb-1 `revoke()`s on the restored quorum,
 * so the count drops below threshold and the trail keeps only
 * arb-2's entry: revoke removes the signer's entries together with
 * their evidence. Evidence is a caller-asserted reference the quorum
 * records verbatim and never verifies; all sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo then shows a single-target delivery
 * segment: the main escrow's signed settlement webhook
 * is delivered with `deliverSettlementWebhook()` alone —
 * the single-endpoint entry point most integrators start
 * from, which the fan-out segment above only ever runs
 * wrapped — to one fixed endpoint through a scripted fake
 * `fetch` (zero network) that answers 500 on the first
 * attempt and 200 on the second, so the delivery succeeds
 * after exactly one retry (a path no earlier demo delivery
 * took: the fan-out fake answers 200 immediately); every
 * captured request carries the same signed body bytes,
 * and the `X-Signature` header the endpoint received
 * verifies under the demo secret with
 * `verifySettlementWebhook()`; both sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo then shows a 429 Retry-After delivery
 * segment: the same signed webhook is delivered again
 * with `deliverSettlementWebhook()` alone, this time to
 * a fixed endpoint whose fake `fetch` answers 429 with
 * a pinned `Retry-After: 120` header on the first
 * attempt and 200 on the second — the first demo
 * delivery that actually runs the rate-limit retry
 * path the parsing segment above only ever described
 * (its text concedes the demo never runs a live
 * delivery, and no delivery segment calls `sleep` at
 * all). The hint is parsed by `retryDelayMs` to
 * 120,000 ms and clamped by `maxRetryDelayMs: 0` to a
 * zero wait, so the retry fires immediately with no
 * real waiting, and the delivery resolves
 * `{status: 200, attempts: 2}`; the re-delivered body
 * is byte-identical to the first attempt's and its
 * `X-Signature` verifies over that body under the demo
 * secret; all sides are asserted outside the printing
 * against hand-pinned expectations.
 * The demo then shows a recorded-sleep delivery
 * segment: the same signed webhook is delivered once
 * more with `deliverSettlementWebhook()` alone, this
 * time with a recording `sleepImpl` injected instead
 * of the default `setTimeout` sleep — the fake
 * `fetch` answers 429 with a pinned `Retry-After: 30`
 * header on the first attempt and 200 on the second,
 * and the recording sleep receives exactly the parsed
 * 30,000 ms hint clamped by `maxRetryDelayMs: 5000`
 * to 5,000 ms (the exponential backoff, here
 * `backoffMs: 100`, never runs), so the retry wait is
 * observed rather than waited and nothing really
 * waits; the delivery resolves `{status: 200,
 * attempts: 2}` and the re-delivered body is
 * byte-identical to the first attempt's with its
 * `X-Signature` verifying under the demo secret; all
 * sides are asserted outside the printing against
 * hand-pinned expectations.
 * The demo then shows a dedupe snapshot
 * persistence segment: a fresh `SettlementEventDedupe`
 * on a fixed clock records two fixed eventIds (each new
 * on first sight, a duplicate on immediate redelivery),
 * is exported with `exportSnapshot()` — only the
 * snapshot's version and entry count are printed, never
 * the full entries — and, after a JSON text round-trip,
 * is read back with `SettlementEventDedupe.restore()`:
 * the restored store starts its observability counters
 * at zero yet still reports both recorded ids as
 * duplicates (the restart did not reopen the dedupe
 * window) while a never-seen id counts as new; a
 * detached copy of the snapshot with its version
 * rewritten to 2 is rejected with the exact
 * invalid-snapshot error — a corrupt snapshot fails
 * loudly at startup instead of silently disabling
 * deduplication; all sides are asserted outside the
 * printing against hand-pinned expectations.
 * The demo then shows a dedupe clear segment: a fresh
 * `SettlementEventDedupe` on a fixed clock records one
 * fixed eventId (new on first sight, a duplicate on
 * immediate redelivery, its stats pinned), is reset with
 * `clear()` — the printed size and stats read all zero —
 * and the same eventId then counts as new again and is
 * re-recorded, its stats counting up from zero; the
 * explicit reset a receiver uses at key rotation, in
 * test isolation, or at a window reset, shown as the
 * deliberate opposite of the snapshot segment above
 * (there the recorded ids survive, here they are dropped
 * on purpose); all sides are asserted outside the
 * printing against hand-pinned expectations.
 * The demo then shows a dedupe capacity-eviction
 * segment: a `SettlementEventDedupe` with a tiny
 * `maxEntries: 3` on a fixed clock records four fixed
 * eventIds — the fourth distinct id forces the LRU
 * eviction of the oldest entry (counted in
 * `stats().evictions`), and the evicted id counts as a
 * new event when seen again, evicting the next oldest in
 * turn; `maxEntries: 0` is rejected at construction with
 * the exact configuration error; all sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo then shows a subscribe `onError`
 * error-routing segment: a branch escrow subscribes one
 * pinned throwing listener with a collecting `onError`,
 * and a short fixed-timestamp chain (FUND,
 * SUBMIT_MILESTONE, VERIFY_PASS) runs to VERIFIED — every
 * dispatch succeeds and the audit history stays complete
 * while `onError` receives one report per dispatch, the
 * caught error travelling with its `ListenerErrorContext`
 * (event / from / to); a probe escrow whose `onError`
 * itself throws still dispatches successfully (the broken
 * hook is swallowed too), and a non-function `onError` is
 * rejected at subscribe time with the exact
 * invalid-subscribe error; all sides are asserted outside
 * the printing against hand-pinned expectations.
 * The demo finally closes with a quorum revoke segment:
 * a fresh quorum on a fixed clock (2-of-3, same signer ids
 * as the dispute quorum) collects two approvals and
 * reaches its threshold, then one signer `revoke()`s —
 * the count drops below the threshold and `hasQuorum()`
 * turns false — and the same signer re-approves, so the
 * threshold is reached again with the re-voter last in
 * `approvals()` order (order follows each signer's latest
 * approval); revoking an unknown signer and revoking a
 * signer that never approved are both rejected with their
 * exact errors and leave the quorum untouched; all sides
 * are asserted outside the printing against hand-pinned
 * expectations.
 * The demo then shows a refund-settlement
 * segment: a further escrow walks the REFUNDED path on its
 * own (FUND -> SUBMIT_MILESTONE -> VERIFY_FAIL -> quorum
 * arbitration -> ARBITRATE_REFUND) and is settled with the
 * pure `settleRefund` helper on the golden deposit — the
 * sponsor is returned the full 10,630, every other party
 * reads 0, and the split balances exactly, because a refund
 * charges no fee (the 5% pro fee is a release-time charge);
 * the dispute branch above settles its refund only through
 * the report layer, so this is the first segment that shows
 * the refund arithmetic itself. All sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo then shows a webhook-outbox
 * segment: the main escrow's signed webhook is delivered to
 * the billing endpoint through a scripted fetch that answers
 * 500 three times — each failure recorded in a
 * `SettlementWebhookOutbox` on a fixed clock — so after two
 * failures the pair is still pending (attempts 2) and after
 * the third it dead-letters at the maxAttempts cap of 3, the
 * one that needs a human; a second event fails once and then
 * delivers 200, so its success clears its own pair and the
 * ledger ends pending 0, dead letter 1. The demo then shows
 * the outbox's error cap: a fixed 1500-char failure is
 * truncated to exactly 1024 chars ending with the
 * `…[truncated]` marker, a short error is kept verbatim, and
 * the same long error recorded in a fresh outbox lands in the
 * ledger already truncated. The demo then shows
 * the dead letter coming back: `redrive()` at a fixed later
 * clock moves the dead-lettered pair back to pending with
 * attempts reset to 0, a second redrive while pending is
 * rejected with the pinned error, and one scripted 200 after
 * the fix clears the pair, so the ledger ends pending 0, dead
 * letter 0. All sides are
 * asserted outside the printing against hand-pinned
 * expectations.
 * The demo then shows a caller-string-length-limits
 * segment: the seven caller-supplied string caps the
 * library enforces (dispatch `actor`, webhook `eventId`,
 * escrow id, quorum approval `evidence`, dispatch
 * `idempotencyKey`, dispatch `note`, dispatch
 * `settlementRef`) are each shown refusing a one-over-the-cap
 * value with its pinned error and zero residue, then accepting
 * the exact at-cap value — the at-cap FUND also proves an
 * idempotency replay is a no-op, and the at-cap eventId builds
 * a webhook that still verifies. All sides are asserted
 * outside the printing against hand-pinned expectations.
 * The demo finally closes with an event-level RBAC
 * segment: a dedicated escrow constructed with a pinned
 * `rolePolicy` (FUND only by sponsor, DISPUTE only by
 * moderator, arbitration only by arbiter) refuses a covered
 * event from a wrong actor — or with no actor at all — with
 * the pinned `actor not authorized for …` error and leaves
 * state and history untouched, while an allowlisted actor
 * advances it and events the policy does not cover run with
 * no actor at all; a second escrow built without a policy
 * drives the same route actor-less, the pre-policy behavior
 * unchanged. All sides are asserted outside the printing
 * against hand-pinned expectations.
 *
 * Usage: `npm run demo` (builds with tsc, then runs node on the compiled
 * output). Zero runtime dependencies: this file only imports the library
 * itself.
 *
 * Everything is deterministic: the escrow id, fee inputs, actors, notes,
 * evidence reference, and every dispatch timestamp are fixed constants
 * below — no wall clock, no randomness, no network. Two runs print
 * byte-identical output.
 */

import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { readmeDiagramInSync } from "./diagram.js";
import {
  Escrow,
  GENESIS_PREV_HASH,
  UNSPECIFIED_SETTLEMENT_CURRENCY,
  SettlementEventDedupe,
  SettlementWebhookOutbox,
  actOnStaleEscrows,
  assertNonNegativeMoney,
  allowedEvents,
  approvalStatement,
  buildSettlementReport,
  buildSettlementReports,
  buildSettlementWebhook,
  buildSettlementWebhooks,
  calculateDeposit,
  calculateDepositCents,
  createQuorum,
  deliverSettlementWebhook,
  deliverSettlementWebhookToMany,
  depositAmountFromHistory,
  diffEscrowSnapshots,
  diffQuorumSnapshots,
  diffSettlementReports,
  diffSettlementReportsSummaries,
  dispatchArbitration,
  expiredEscrows,
  expireOverdueEscrows,
  exportSignedQuorumSnapshot,
  formatMinorUnits,
  fromMinorUnits,
  escrowsApproachingDeadline,
  escrowsByActor,
  escrowsByEvent,
  escrowsByFilters,
  escrowsBySettlementRef,
  escrowsByState,
  historyFromNdjson,
  historyToNdjson,
  isOverdue,
  isSettlementComplete,
  lockedBalanceFromHistory,
  MAX_ACTOR_LENGTH,
  MAX_ESCROW_ID_LENGTH,
  MAX_EVENT_ID_LENGTH,
  MAX_EVIDENCE_LENGTH,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_OUTBOX_ERROR_LENGTH,
  MAX_SETTLEMENT_REF_LENGTH,
  STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
  nextEscrowDeadline,
  parseEscrowHistory,
  parseMinorUnits,
  parseRetryAfter,
  parseSettlementReportCsv,
  parseSettlementReportJson,
  parseSettlementReportsSummaryCsv,
  parseSettlementReportsSummaryJson,
  reconcileSettlements,
  releasedAmountFromHistory,
  renderReport,
  renderReportCsv,
  renderReportJson,
  renderSettlementReportsSummary,
  renderSettlementReportsSummaryCsv,
  renderSettlementReportsSummaryJson,
  restoreQuorum,
  restoreSignedQuorumSnapshot,
  retrySettlementWebhookOutbox,
  settleArbitrationSplit,
  settleArbitrationSplitCents,
  settlePartialRelease,
  settlePartialReleaseCents,
  settlePartialReleases,
  settlePartialReleasesCents,
  settleRefund,
  settleRefundCents,
  settleRelease,
  settleReleaseCents,
  settlementAging,
  settlementPosition,
  settlementReportsFromNdjson,
  settlementReportsToNdjson,
  staleEscrows,
  stateAtFromHistory,
  stateDiagram,
  stuckEscrows,
  summarizeSettlementReports,
  transitionTable,
  transitionTableJson,
  toMinorUnits,
  totalDeposited,
  totalLocked,
  totalReleased,
  truncateOutboxError,
  unreconciledSettlements,
  verifyHistoryChain,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
  type ApprovalLogEntry,
  type ArbitrationSplitSettlement,
  type ArbitrationSplitSettlementCents,
  type BuildSettlementWebhooksResult,
  type DeliverSettlementWebhookToManyResult,
  type EscrowEvent,
  type EscrowHistoryEntry,
  type EscrowSnapshot,
  type EscrowSnapshotDiff,
  type EscrowState,
  type ExpireOverdueResult,
  type FeeBreakdown,
  type FeeBreakdownCents,
  type FeeInputs,
  type FeeInputsCents,
  type LedgerSettlement,
  type PartialReleases,
  type PartialReleasesCents,
  type PartialSettlement,
  type PartialSettlementCents,
  type Quorum,
  type QuorumConfig,
  type QuorumSignedSnapshotEnvelope,
  type QuorumSnapshot,
  type QuorumSnapshotDiff,
  type ReconcileSettlementsResult,
  type RefundSettlement,
  type RefundSettlementCents,
  type RolePolicy,
  type Settlement,
  type SettlementCents,
  type SettlementAgingResult,
  type SettlementEventDedupeSignedSnapshotEnvelope,
  type SettlementEventDedupeSnapshot,
  type SettlementEventDedupeStats,
  type SettlementWebhookOutboxEntry,
  type SettlementWebhookOutboxRetrySummary,
  type SettlementPosition,
  type SettlementReport,
  type SettlementReportCsv,
  type SettlementReportDiff,
  type SettlementReportResult,
  type SettlementReportsSummary,
  type SettlementReportsSummaryDiff,
  type SettlementWebhook,
  type SettlementWebhookEndpoint,
  type StaleEscrowAction,
  type StaleEscrowActionResult,
  type TransitionEdge,
  type WebhookDeliveryResult,
} from "./index.js";

/** Fixed demo fixture: the portfolio golden fee vector (deposit 10,630). */
export const DEMO_ESCROW_ID = "DEMO-ESC-001";
export const DEMO_PRO_FEE_BPS = 500;
/** Re-settlement fee rate for the single-report diff segment (500 -> 600 bps). */
export const DEMO_REPORT_DIFF_PRO_FEE_BPS = 600;

/**
 * Signing secret for the demo webhook only — a placeholder printed in
 * the source, NOT a real credential. A real deployment loads its
 * secret from its own credential store and never commits it.
 */
export const DEMO_WEBHOOK_SECRET =
  "whsec_demo_settlement_notifications_not_a_real_secret";
/** Fixed webhook eventId / `at` so the demo signature is deterministic. */
export const DEMO_WEBHOOK_EVENT_ID = "evt_demo_settlement_001";
export const DEMO_WEBHOOK_AT = "2026-03-06T08:17:00.000Z";

/**
 * Ed25519 key for the demo's settlement-webhook public-key segment only
 * (backlog #1577) — a fixed demo-only key pair, derived in-process
 * from the pinned 32-byte seed below so the printed signature is
 * identical on every run (the demo's byte-identical-output rule).
 * Only the keyId is printed; no key material is ever printed or
 * persisted. This is a demo fixture, NOT a credential: the seed is
 * published in the source and the key signs nothing outside the
 * demo. A real deployment generates its own key pair and publishes
 * the public key (or its `keyId` → key mapping) to its receivers
 * out of band. The segment's signing instant sits five minutes
 * after the HMAC webhook's, under its own event id.
 */
export const DEMO_WEBHOOK_ED25519_KEY_ID = "demo-ed25519-key-001";
export const DEMO_WEBHOOK_ED25519_SEED = "demo-ed25519-settle-key-seed-001";
export const DEMO_WEBHOOK_ED25519_NOW = "2026-03-06T08:22:00.000Z";
export const DEMO_WEBHOOK_ED25519_EVENT_ID = "evt_demo_settlement_ed25519_001";
/** PKCS#8 DER prefix for a raw 32-byte Ed25519 seed (RFC 8410). */
const DEMO_ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/**
 * Receiver-dedupe fixtures: a 1-hour TTL (the `SettlementEventDedupe`
 * default, passed explicitly here) and a fixed clock that starts at
 * the webhook's own `at` instant. After the first two deliveries the
 * clock advances by exactly `DEMO_DEDUPE_TTL_MS`: an id is a
 * duplicate only while `now - firstSeenAt < ttlMs`, so at exactly
 * one TTL the record has expired and the id counts as new again.
 */
export const DEMO_DEDUPE_TTL_MS = 3_600_000;
export const DEMO_DEDUPE_START_MS = Date.parse(DEMO_WEBHOOK_AT);

/**
 * Dedupe read-only-probe fixtures for the segment right after the
 * receiver-dedupe segment: a fresh `SettlementEventDedupe` on the
 * same fixed clock (starting at {@link DEMO_DEDUPE_START_MS}, the
 * webhook's own `at`) and 1-hour TTL probes one fixed eventId.
 * Hand-pinned expectations — written from the documented `has()`
 * semantics in src/webhooks.ts (the probe never mutates: an unseen
 * id is not recorded, a seen id's LRU recency is not refreshed,
 * expired entries are treated as unseen without being reclaimed,
 * and the observability counters are untouched), never derived by
 * calling `has` itself, and cross-checked against
 * test/settlementEventDedupeHas.test.ts, which pins the same
 * shapes (unseen probe, seen probe, counters untouched, expiry at
 * exactly the TTL, no revival):
 * - `has` on the unseen id is `false`, and the following first
 *   `checkAndRecord` is still `false` (the probe recorded nothing)
 * - after the record, `stats()` reads exactly
 *   `{size: 1, hits: 0, misses: 1, evictions: 0}`
 * - two `has` probes then both read `true`, and `stats()` still
 *   reads exactly `{size: 1, hits: 0, misses: 1, evictions: 0}`
 *   (the probes moved nothing)
 * - after the clock advances by exactly the TTL, `has` reads
 *   `false` (the probes did not renew the record) and the
 *   following `checkAndRecord` is still `false` (the expired
 *   probe did not revive it), leaving `stats()` at exactly
 *   `{size: 1, hits: 0, misses: 2, evictions: 0}`
 * The clock advances only by exactly the TTL inside the segment,
 * so no wall clock, randomness, or network enters it.
 */
export const DEMO_DEDUPE_HAS_EVENT_ID = "evt_demo_dedupe_has_001";

/**
 * Chained receiver-decision fixtures for the segment right after
 * the receiver-dedupe segment: the forged twin's `eventId`. The
 * twin reuses the main webhook's payload (same `at`, same
 * settlement) with only this id swapped in, and is re-signed with
 * the unrelated secret ({@link DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET})
 * — the same demo-side signer the keyless twin uses — so strict
 * verification fails on the signature alone while the freshness
 * and eventId gates would pass. Hand-pinned expectations — written
 * from the documented `verifySettlementWebhookStrict` and
 * `SettlementEventDedupe` semantics in src/webhooks.ts, never
 * derived by calling them, and cross-checked against
 * test/webhookVerifyFuzz.test.ts and
 * test/settlementEventDedupe.test.ts, which pin the same shapes:
 * - delivery 1 (fresh instant): strict `true`, first
 *   `checkAndRecord` `false` (new event — book the settlement);
 * - delivery 2 (replay, same instant): strict still `true`
 *   (signature + 5-minute window still pass), second
 *   `checkAndRecord` `true` (duplicate — skip, no second
 *   booking);
 * - delivery 3 (forged twin): strict `false`, and the forged id
 *   is never offered to the dedupe, so a later `has` on it reads
 *   `false` — the forgery was never recorded;
 * - the chained store ends at exactly `{ size: 1, hits: 1,
 *   misses: 1, evictions: 0 }` (one miss for the booking, one hit
 *   for the replay; the `has` probe moves no counter).
 * The clock sits at the strict fresh instant
 * ({@link DEMO_WEBHOOK_STRICT_FRESH_NOW_MS}) and never advances,
 * so no wall clock, randomness, or network enters the segment.
 */
export const DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID =
  "evt_demo_settlement_forged_001";

/**
 * Dedupe signed-snapshot fixtures for the segment right after the
 * read-only-probe segment: a fresh `SettlementEventDedupe` on the
 * same fixed clock (starting at {@link DEMO_DEDUPE_START_MS}, the
 * webhook's own `at`) and 1-hour TTL records two fixed eventIds,
 * seals them with `exportSignedSnapshot()` under a fixed demo-only
 * secret, and the envelope is round-tripped through JSON text — the
 * persistence channel a real receiver writes before shutdown. A
 * detached copy with one byte changed in the first entry's
 * `seenAtMs` is refused by `restoreSignedSnapshot()` with the
 * pinned MAC-mismatch error, and the untampered envelope restores
 * with the counters at zero, the read-only `has` probe (#1176)
 * reading both ids as seen and an unseen id as new without
 * recording anything, and a final `checkAndRecord` pass confirming
 * the probes consumed nothing. Hand-pinned expectations — written
 * from the signed snapshot docs in src/webhooks.ts and the
 * settlementEventDedupeSignedSnapshot tests, never derived by
 * calling the signed snapshot pair itself:
 * - each fixed id's first `checkAndRecord` is `false` (new event)
 *   and its immediate second is `true` (duplicate);
 * - `exportSignedSnapshot()` is exactly `{ v: 1, snapshot: { v: 1,
 *   entries: [[id1, startMs], [id2, startMs]] }, mac }` with `mac`
 *   a 64-character lowercase hex HMAC-SHA256 digest;
 * - the one-byte-tampered copy throws exactly
 *   {@link DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR};
 * - the restored store's `stats()` read immediately after restore
 *   is exactly `{ size: 2, hits: 0, misses: 0, evictions: 0 }` —
 *   counters do not travel with the envelope;
 * - on the restored store `has` reads `[true, true]` for the
 *   recorded ids and `false` for the unseen id, and `stats()`
 *   after those probes is still `{ size: 2, hits: 0, misses: 0,
 *   evictions: 0 }`;
 * - a final `checkAndRecord` pass on the restored store reads
 *   `[true, true]` for the recorded ids and `false` for the
 *   unseen id, leaving its size at 3.
 * The clock never advances, so zero network, zero randomness, and
 * no wall clock enter the segment.
 */
export const DEMO_DEDUPE_SIGNED_SECRET = "demo-dedupe-signing-secret";
export const DEMO_DEDUPE_SIGNED_EVENT_IDS = [
  "evt_demo_dedupe_signed_001",
  "evt_demo_dedupe_signed_002",
] as const;
export const DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID =
  "evt_demo_dedupe_signed_003";
/**
 * Error message of restoring a detached copy of the segment's
 * signed dedupe envelope with exactly one byte changed in the
 * first entry's `seenAtMs` (`startMs` -> `startMs + 1`): the MAC
 * no longer matches, so the restore fails before any snapshot
 * parsing.
 */
export const DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR =
  "SettlementEventDedupe: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong";

/**
 * Fixed clock for the Retry-After parsing segment: the same instant
 * the dedupe clock starts at (the webhook's own `at`), second-aligned
 * so the HTTP-date corpus values — which carry one-second precision —
 * land exactly. Injected into every `parseRetryAfter` call, so no
 * wall clock enters the segment.
 */
export const DEMO_RETRY_AFTER_NOW_MS = DEMO_DEDUPE_START_MS;

/**
 * Webhook freshness-window fixtures: the opt-in replay bound on the
 * main webhook (whose `at` is {@link DEMO_WEBHOOK_AT}). A 1-hour
 * `maxAgeMs` window is evaluated at three injected instants — half
 * the window after `at` (inside), exactly the window after `at`
 * (the inclusive boundary: only `now - at > maxAgeMs` fails), and
 * twice the window after `at` (expired) — plus a 5-minute
 * `maxFutureSkewMs` bound evaluated with `now` 10 minutes before
 * `at`, so the sender's clock reads 10 minutes ahead and the skew
 * exceeds the bound. Every instant derives from the pinned `at`;
 * no wall clock enters the segment.
 */
export const DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS = 3_600_000;
export const DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS = 300_000;
export const DEMO_WEBHOOK_FRESHNESS_WITHIN_NOW_MS =
  DEMO_DEDUPE_START_MS + DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS / 2;
export const DEMO_WEBHOOK_FRESHNESS_BOUNDARY_NOW_MS =
  DEMO_DEDUPE_START_MS + DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS;
export const DEMO_WEBHOOK_FRESHNESS_EXPIRED_NOW_MS =
  DEMO_DEDUPE_START_MS + 2 * DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS;
export const DEMO_WEBHOOK_FRESHNESS_FUTURE_NOW_MS =
  DEMO_DEDUPE_START_MS - 2 * DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS;

/**
 * Strict-webhook fixtures: the two injected instants for the
 * `verifySettlementWebhookStrict` segment. The fresh instant sits
 * 1 minute after the main webhook's `at` — inside the strict
 * 5-minute default `maxAgeMs` — and the stale instant sits 10
 * minutes after `at` — past it. Both derive from the pinned `at`;
 * no wall clock enters the segment.
 */
export const DEMO_WEBHOOK_STRICT_FRESH_NOW_MS = DEMO_DEDUPE_START_MS + 60_000;
export const DEMO_WEBHOOK_STRICT_STALE_NOW_MS =
  DEMO_DEDUPE_START_MS + 600_000;

/**
 * Strict max-age boundary fixtures (backlog #1701): the two injected
 * instants that pin the strict default window edge exactly. The
 * boundary instant sits exactly
 * {@link STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS} after the main
 * webhook's `at` — the age gate is inclusive (`now - atMs > maxAgeMs`
 * refuses), so it still verifies — and the expired instant sits
 * 1 ms past it, where the same signed body is refused even though
 * its signature still verifies on its own. Both derive from the
 * library default constant, never a re-pinned literal.
 */
export const DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS =
  DEMO_DEDUPE_START_MS + STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS;
export const DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS =
  DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS + 1;

/**
 * Strict future-skew boundary fixtures (backlog #1713): the three
 * injected instants that pin the strict default future-side edge
 * exactly. The within instant sits 30 seconds before the main
 * webhook's `at` — the payload reads 30 seconds ahead of the
 * receiver, inside the strict 60-second default
 * `maxFutureSkewMs` — the boundary instant sits exactly
 * {@link STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS} before `at`
 * (the skew gate is inclusive, `at - now > maxFutureSkewMs`
 * refuses, so it still verifies), and the past-boundary instant
 * sits 1 ms earlier, where the same signed body is refused even
 * though its signature still verifies on its own. All three
 * derive from the pinned `at` and the library default constant,
 * never a re-pinned literal window.
 */
export const DEMO_WEBHOOK_STRICT_WITHIN_FUTURE_SKEW_NOW_MS =
  DEMO_DEDUPE_START_MS - 30_000;
export const DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS =
  DEMO_DEDUPE_START_MS - STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS;
export const DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS =
  DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS - 1;

/**
 * Webhook secret-rotation fixtures: the receiver-side rotation
 * window on the main webhook. {@link DEMO_WEBHOOK_SECRET} plays
 * the OLD secret — the main webhook above is signed with it — and
 * this constant is the NEW secret rotated in: a twin of the main
 * webhook is built over the identical payload (same fixed
 * `now` / `eventId`, so the body bytes are byte-identical and
 * only the signature differs) signed with the new secret. Both
 * signatures must verify under
 * `{ secrets: [newSecret, oldSecret] }` — the rotation form of
 * `verifySettlementWebhook()` (src/webhooks.ts) in which the
 * first matching candidate wins and all-mismatch fails closed.
 * A third twin signed with the unrelated secret below must NOT
 * verify under that candidate set (`false`, never a throw), and
 * an empty `secrets` array must throw exactly
 * {@link DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR} — a caller
 * configuration error, never a silent pass. All three secrets
 * carry the same placeholder status as
 * {@link DEMO_WEBHOOK_SECRET}: printed in the source, NOT real
 * credentials. Hand-pinned expectations, cross-checked against
 * test/webhookSecretRotation.test.ts, which pins the same four
 * shapes. Fixed secrets, fixed timestamps: no network, no
 * randomness, no wall clock.
 */
export const DEMO_WEBHOOK_ROTATION_NEW_SECRET =
  "whsec_demo_settlement_notifications_rotated_not_a_real_secret";
export const DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET =
  "whsec_demo_settlement_notifications_unrelated_not_a_real_secret";
export const DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR =
  "cannot verify settlement webhook: secrets must be a non-empty array";

/** Fixed fixture for the dispute branch: a second escrow, same deposit. */
export const DEMO_DISPUTE_ESCROW_ID = "DEMO-ESC-002";
/**
 * Demo-scale quorum: 2-of-3 arbitrators. This is the same M-of-N
 * counting rule the README FAQ describes for the case study's 5/9 DAO
 * multi-sig, at a size a demo printout can show vote by vote — a
 * scale difference, not a rule difference.
 */
export const DEMO_QUORUM_SIGNERS = ["arb-1", "arb-2", "arb-3"] as const;
export const DEMO_QUORUM_THRESHOLD = 2;
/** Fixed approval timestamps (the quorum clock is injected, see below). */
export const DEMO_QUORUM_APPROVAL_ATS = [
  "2026-03-07T12:00:00.000Z",
  "2026-03-07T13:00:00.000Z",
] as const;
/** Fixed `at` for the below-threshold attempt and the refund dispatch. */
export const DEMO_ARBITRATION_ATTEMPT_AT = "2026-03-07T12:30:00.000Z";
export const DEMO_ARBITRATION_AT = "2026-03-07T13:30:00.000Z";

/**
 * Fixed secret for the signed quorum snapshot segment (backlog #1147):
 * the HMAC key the demo's signed envelope is sealed under. A demo-only
 * secret printed in this file — not a real credential — and never
 * written into the envelope itself.
 */
export const DEMO_QUORUM_SIGNED_SECRET = "demo-quorum-signing-secret";
/** A different secret, used to show a wrong-key restore failing. */
export const DEMO_QUORUM_SIGNED_WRONG_SECRET =
  "demo-quorum-signing-secret-wrong";
/**
 * Fixed expiry for the segment's expired envelope: the envelope is
 * sealed with this `expiresAt` and restored at
 * {@link DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS}, one hour past it.
 */
export const DEMO_QUORUM_SIGNED_EXPIRES_AT = "2026-03-07T14:00:00.000Z";
export const DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS = Date.parse(
  "2026-03-07T15:00:00.000Z",
);
/**
 * Error message of restoring a signed quorum envelope whose snapshot
 * was rewritten or whose secret is wrong: the MAC no longer matches,
 * so the restore fails before any snapshot parsing.
 */
export const DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR =
  "Quorum: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong";
/** Error message of restoring the segment's expired envelope. */
export const DEMO_QUORUM_SIGNED_EXPIRED_ERROR =
  `Quorum: signed snapshot envelope expired at ${DEMO_QUORUM_SIGNED_EXPIRES_AT}`;
/**
 * Error message of a signed-approvals `approveSigned()` call whose
 * signature was made with a different key than the signer's
 * registered public key (backlog #1193): the verification fails and
 * nothing is recorded — the bad vote never counts, never lands in
 * the log, and never consumes anything.
 */
export const DEMO_QUORUM_SIGNED_WRONG_KEY_ERROR =
  `quorum signature verification failed for signer ${JSON.stringify(DEMO_QUORUM_SIGNERS[1])}`;
/**
 * Error message of a signed-approvals `approveSigned()` call by a
 * signer with no registered public key (backlog #1193): the call is
 * refused before any verification is attempted.
 */
export const DEMO_QUORUM_SIGNED_NO_KEY_ERROR =
  `quorum approveSigned: no public key registered for signer ${JSON.stringify(DEMO_QUORUM_SIGNERS[2])}`;

/**
 * Fixed fixtures for the verified-only arbitration segment (backlog
 * #1538): a fresh escrow (DEMO-ESC-046, the next free DEMO-ESC
 * number) walks FUND -> SUBMIT_MILESTONE -> VERIFY_FAIL on fixed
 * timestamps, so it sits DISPUTED with a 3-entry history when the
 * arbitration gate is exercised. Its quorum is a fresh 2-of-3 with
 * Ed25519 public keys registered for arb-1 and arb-2 (arb-3 has
 * none), on its own injected clock over the approval timestamps
 * below — one verified vote and one plain claim, then an in-place
 * upgrade of the plain claim.
 */
export const DEMO_VERIFIED_ARBITRATION_ESCROW_ID = "DEMO-ESC-046";
export const DEMO_VERIFIED_ARBITRATION_FUND_AT = "2026-03-12T09:00:00.000Z";
export const DEMO_VERIFIED_ARBITRATION_SUBMIT_AT =
  "2026-03-12T10:00:00.000Z";
export const DEMO_VERIFIED_ARBITRATION_VERIFY_FAIL_AT =
  "2026-03-12T11:00:00.000Z";
export const DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS = [
  "2026-03-12T12:00:00.000Z",
  "2026-03-12T13:00:00.000Z",
] as const;
/** Fixed `at` for the below-verified-threshold attempt and the release. */
export const DEMO_VERIFIED_ARBITRATION_ATTEMPT_AT =
  "2026-03-12T12:30:00.000Z";
export const DEMO_VERIFIED_ARBITRATION_RELEASE_AT =
  "2026-03-12T13:30:00.000Z";
/** The caller note for both arbitration attempts (the same call twice). */
export const DEMO_VERIFIED_ARBITRATION_NOTE =
  "Release the creator — verified votes only";
/**
 * Error message of the verified-only arbitration attempt while only
 * one of the two counted votes is signature-verified: the gate
 * re-counts on verified votes only, so the plain claim never counts
 * toward it — hand-pinned from the `arbitration requires quorum:
 * <verified>/<threshold> verified approvals` wording in
 * `src/arbitration.ts` and cross-checked against
 * `test/arbitrationRequireVerifiedApprovals.test.ts`.
 */
export const DEMO_VERIFIED_ARBITRATION_REJECTION =
  "arbitration requires quorum: 1/2 verified approvals";

/**
 * Fixed fixtures for the locked-balance segment (backlog #1546): a
 * fresh escrow (DEMO-ESC-047, the next free DEMO-ESC number) walks
 * FUND -> PARTIAL_RELEASE -> SUBMIT_MILESTONE -> VERIFY_PASS ->
 * RELEASE on fixed timestamps, so `lockedBalanceFromHistory` is
 * read twice on the same escrow: 6,378 while FUNDED (the golden
 * 10,630 minus the 4,252 tranche — the same pair the bench corpus
 * pins in #1543) and 0 once the terminal RELEASE has landed.
 */
export const DEMO_LOCKED_BALANCE_ESCROW_ID = "DEMO-ESC-047";
export const DEMO_LOCKED_BALANCE_FUND_AT = "2026-03-15T10:00:00.000Z";
export const DEMO_LOCKED_BALANCE_PARTIAL_RELEASE_AT =
  "2026-03-15T11:00:00.000Z";
export const DEMO_LOCKED_BALANCE_SUBMIT_AT = "2026-03-15T12:00:00.000Z";
export const DEMO_LOCKED_BALANCE_VERIFY_PASS_AT =
  "2026-03-15T13:00:00.000Z";
export const DEMO_LOCKED_BALANCE_RELEASE_AT = "2026-03-15T14:00:00.000Z";
/** The golden deposit and the single partial-release tranche. */
export const DEMO_LOCKED_BALANCE_DEPOSIT = 10630;
export const DEMO_LOCKED_BALANCE_TRANCHE = 4252;
/**
 * Hand-pinned locked balances: 10630 - 4252 mid-settlement, 0 after
 * the terminal release (the naive subtraction still reads 6378
 * there — see the segment).
 */
export const DEMO_LOCKED_BALANCE_AFTER_PARTIAL_RELEASE = 6378;
export const DEMO_LOCKED_BALANCE_AFTER_RELEASE = 0;

/**
 * Fixed fixtures for the time-travel segment (backlog #1148): a
 * fresh escrow (DEMO-ESC-039) walks FUND -> SUBMIT_MILESTONE ->
 * PARTIAL_RELEASE on three fixed timestamps, and `stateAt` is asked
 * at five fixed moments around them. The partial-release amount is a
 * 1000 tranche of the golden 10630 deposit.
 */
export const DEMO_STATE_AT_ESCROW_ID = "DEMO-ESC-039";
export const DEMO_STATE_AT_FUND_AT = "2026-03-10T09:00:00.000Z";
export const DEMO_STATE_AT_SUBMIT_AT = "2026-03-10T10:00:00.000Z";
export const DEMO_STATE_AT_PARTIAL_RELEASE_AT = "2026-03-10T11:00:00.000Z";
export const DEMO_STATE_AT_PARTIAL_RELEASE_AMOUNT = 1000;
/** One hour before the first entry: the escrow had not moved yet. */
export const DEMO_STATE_AT_BEFORE_FUND = "2026-03-10T08:00:00.000Z";
/** Halfway between SUBMIT_MILESTONE and PARTIAL_RELEASE. */
export const DEMO_STATE_AT_MID_MILESTONE = "2026-03-10T10:30:00.000Z";
/** One hour after the last entry: the current state. */
export const DEMO_STATE_AT_AFTER_RELEASE = "2026-03-10T12:00:00.000Z";
/** An unparseable query time, used to show `stateAt` failing fast. */
export const DEMO_STATE_AT_INVALID_TIME = "not-a-date";
/**
 * Error message of asking `stateAt` for the unparseable time above:
 * hand-pinned from the `invalid stateAt time: …` wording in
 * `src/stateMachine.ts` and cross-checked against
 * `test/stateAt.test.ts`.
 */
export const DEMO_STATE_AT_INVALID_TIME_ERROR =
  "invalid stateAt time: expected a valid Date or ISO-8601 string, got not-a-date";

/**
 * Third escrow for the closing batch section: funded with the same
 * golden deposit but never submitted, so it is still FUNDED (not
 * terminal, nothing to settle) when the batch runs — its batch entry
 * must land as `{escrowId, error}` without blocking the other two.
 */
export const DEMO_PENDING_ESCROW_ID = "DEMO-ESC-003";
export const DEMO_PENDING_FUND_AT = "2026-03-03T09:00:00.000Z";

/**
 * Batch-webhook fixtures for the closing section: one shared `at`
 * for the whole batch (the day-end snapshot point, after every demo
 * dispatch) and the deterministic `eventId` factory sequence. The
 * factory is called once per attempted report, in batch order, so
 * the released report takes the first id and the refunded report
 * the second; the forwarded error entry consumes no id. Ids are
 * never reused across reports — a receiver deduplicating on
 * `eventId` would otherwise drop all but the first settlement.
 */
export const DEMO_BATCH_WEBHOOK_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_BATCH_WEBHOOK_EVENT_IDS = [
  "evt_demo_batch_001",
  "evt_demo_batch_002",
] as const;

/**
 * Fan-out fixtures for the delivery segment after the batch
 * section: the main escrow's settlement report is delivered as
 * ONE logical event (one shared `eventId`, one shared `at` — an
 * hour after the batch webhook timestamp) to three fixed
 * endpoints, each with its OWN demo-only signing secret (the
 * same placeholder status as {@link DEMO_WEBHOOK_SECRET}: printed
 * in the source, NOT real credentials). Hand-pinned expectations
 * — written from src/webhooks.ts's documented fan-out semantics
 * and cross-checked against test/webhookFanout.test.ts (shared
 * body, per-endpoint signatures, input-order results) and the
 * bench fan-out fixture (4 endpoints, fake fetch, all 200):
 * - 3 endpoints, each answering 200 on the first attempt via the
 *   injected fake fetch -> delivered 3, failed 0, every result
 *   `{ok: true, attempts: 1, status: 200}` in endpoint order
 * - every captured call carries the SAME body bytes (the shared
 *   eventId / `at` below), signed independently per endpoint:
 *   each signature verifies under its own endpoint's secret and
 *   under no other endpoint's secret
 */
export const DEMO_FANOUT_AT = "2026-03-08T10:00:00.000Z";
export const DEMO_FANOUT_EVENT_ID = "evt_demo_fanout_001";
export const DEMO_FANOUT_ENDPOINTS: readonly SettlementWebhookEndpoint[] = [
  {
    url: "https://billing.example.com/hooks/settlement",
    secret: "whsec_demo_fanout_billing_not_a_real_secret",
  },
  {
    url: "https://notifications.example.com/hooks/settlement",
    secret: "whsec_demo_fanout_notifications_not_a_real_secret",
  },
  {
    url: "https://ledger.example.com/hooks/settlement",
    secret: "whsec_demo_fanout_ledger_not_a_real_secret",
  },
];

/**
 * Fan-out limit fixtures for the closing demo section: the
 * `maxEndpoints` / `overallDeadlineMs` options that backlog #630
 * landed on `deliverSettlementWebhookToMany` had no demo segment -
 * a caller reading the demo learned the fan-out shape but never
 * saw the two guards that keep one settlement event from turning
 * into an endpoint explosion or an unbounded wait. Hand-pinned
 * expectations - written from src/webhooks.ts's documented
 * fan-out-limit semantics and cross-checked against
 * test/webhookFanoutLimits.test.ts:
 * - 3 endpoints under `maxEndpoints: 2` throws
 *   `cannot deliver settlement webhook to many endpoints: 3
 *   endpoints exceed maxEndpoints 2` before any request, so the
 *   loopback server records 0 requests
 * - under `overallDeadlineMs: 1000` (per-attempt `timeoutMs`
 *   10,000, so the deadline - not the per-attempt timeout - is
 *   what can stop the call) a fast endpoint delivers
 *   `{ok: true, attempts: 1, status: 200}` and a hanging
 *   endpoint reports the pinned deadline error with
 *   `deadlineExceeded: true`, aggregate delivered 1 / failed 1
 * The loopback paths are fixed; the port is ephemeral and never
 * printed, so the output stays byte-identical across runs. The
 * 1000 ms deadline is the object under test itself - no elapsed
 * time is asserted or printed. (1000 ms, not 100 ms: a loopback
 * fetch on a loaded machine routinely takes 100-300 ms to start,
 * measured 2026-11-10, so a 100 ms deadline raced the transport
 * itself and failed the fast endpoint on unmodified HEAD.)
 */
export const DEMO_FANOUT_LIMIT_AT = "2026-03-08T12:00:00.000Z";
export const DEMO_FANOUT_LIMIT_EVENT_ID = "evt_demo_fanout_limit_001";
export const DEMO_FANOUT_LIMIT_FAST_A_PATH = "/fanout-limit-fast-a";
export const DEMO_FANOUT_LIMIT_FAST_B_PATH = "/fanout-limit-fast-b";
export const DEMO_FANOUT_LIMIT_HANG_PATH = "/fanout-limit-hang";
export const DEMO_FANOUT_LIMIT_SECRET_A =
  "demo-fanout-limit-secret-a-not-a-real-secret";
export const DEMO_FANOUT_LIMIT_SECRET_B =
  "demo-fanout-limit-secret-b-not-a-real-secret";
export const DEMO_FANOUT_LIMIT_SECRET_C =
  "demo-fanout-limit-secret-c-not-a-real-secret";
export const DEMO_FANOUT_LIMIT_CAP = 2;
export const DEMO_FANOUT_LIMIT_DEADLINE_MS = 1000;
export const DEMO_FANOUT_LIMIT_TIMEOUT_MS = 10_000;
export const DEMO_FANOUT_LIMIT_CAP_ERROR =
  "cannot deliver settlement webhook to many endpoints: 3 endpoints exceed maxEndpoints 2";
export const DEMO_FANOUT_LIMIT_DEADLINE_ERROR =
  "settlement webhook delivery timed out: overall deadline of 1000ms exceeded";

/**
 * Delivery-jitter fixtures for the closing segment: the
 * `jitterMs` retry jitter that backlog #665 landed on
 * `deliverSettlementWebhook` had no demo segment -
 * `src/demo.ts` mentioned jitter nowhere, so a caller
 * reading the demo learned the retry shape (500 then
 * 200) but never saw that an opt-in uniform spread is
 * added to each exponential backoff wait, nor that
 * `jitterMs: 0` keeps the exact deterministic schedule.
 * Hand-pinned expectations - written from the documented
 * `deliverSettlementWebhook()` semantics in
 * src/webhooks.ts (each backoff wait is
 * `backoffMs * 2^(n-1) + Math.random() * jitterMs`, so
 * with backoffMs 10 and jitterMs 50 the two waits of a
 * 500/500/200 delivery fall inside [10, 60] and
 * [20, 70]; with jitterMs 0 they are exactly [10, 20];
 * jitter changes only the wait, never the signed body
 * or the eventId), never derived by calling the delivery
 * itself, and cross-checked against
 * test/webhookDeliveryJitter.test.ts, which pins the same
 * windows on the 5xx path:
 * - the jittered path answers 500, 500, 200 -> the
 *   result is exactly `{status: 200, attempts: 3}`
 * - the exact path answers the same script under
 *   `jitterMs: 0` -> the same `{status: 200, attempts: 3}`
 * - both paths capture exactly 3 POSTs each, bodies
 *   byte-identical to each other and to the canonical
 *   body of the demo webhook, and the signature on the
 *   first captured body verifies under
 *   {@link DEMO_WEBHOOK_SECRET}
 * The waits are recorded, not elapsed-timed: the segment
 * wraps `globalThis.setTimeout` for the two deliveries
 * only (the original is restored afterwards) and keeps
 * only the timers created inside `sleepAbortable` - the
 * delivery's own backoff sleeps - identified by that
 * frame in the creation stack, so the per-attempt
 * timeout timers (created inside `postOnce`) and any
 * transport-internal timers never pollute the record.
 * The small backoff/jitter scale keeps the real waits
 * under 160 ms per demo run while preserving the
 * interval semantics exactly. The random draws themselves
 * are never printed - only the intervals they must fall
 * in - so the output stays byte-identical across runs.
 */
export const DEMO_JITTER_PATH = "/settlement-jitter";
export const DEMO_JITTER_EXACT_PATH = "/settlement-jitter-exact";
export const DEMO_JITTER_BACKOFF_MS = 10;
export const DEMO_JITTER_MS = 50;
export const DEMO_JITTER_RETRIES = 2;
export const DEMO_JITTER_TIMEOUT_MS = 10_000;
export const DEMO_JITTER_SCRIPTED_STATUSES: readonly number[] = [
  500, 500, 200,
];

/**
 * Watchdog fixtures for the closing section: three further escrows
 * screened on one fixed `now` (the morning after the batch webhook
 * timestamp) under two different axes. Hand-computed expectations —
 * dwell is `now` minus the last history entry's `at`, stale only when
 * strictly past the state's budget (7 days for both screened states):
 * - DEMO-ESC-004 (stale only): FUNDED at 2026-02-20T09:00 — dwell
 *   17 days > 7-day FUNDED budget, so stale; deadline 2026-04-01 is
 *   still ahead, so not expired.
 * - DEMO-ESC-005 (expired only): milestone submitted at
 *   2026-03-08T09:00 — dwell 1 day < 7-day MILESTONE_SUBMITTED
 *   budget, so not stale; deadline 2026-03-08T12:00 has passed, so
 *   expired.
 * - DEMO-ESC-006 (neither): FUNDED at 2026-03-08T09:00 — dwell
 *   1 day, deadline 2026-04-01 ahead, so neither stale nor expired.
 * The stale disposition is an EXPIRE dispatch pinned to the same
 * fixed `now` (actor `watchdog`): a dispatch without an explicit
 * `at` would stamp the wall clock and break determinism.
 */
export const DEMO_STALE_NOW = "2026-03-09T09:00:00.000Z";
export const DEMO_STALE_DAY_MS = 86_400_000;
export const DEMO_STALE_MAX_AGE_MS = 7 * DEMO_STALE_DAY_MS;
export const DEMO_STALE_ESCROW_ID = "DEMO-ESC-004";
export const DEMO_STALE_FUND_AT = "2026-02-20T09:00:00.000Z";
export const DEMO_STALE_DEADLINE = "2026-04-01T09:00:00.000Z";
export const DEMO_OVERDUE_ONLY_ESCROW_ID = "DEMO-ESC-005";
export const DEMO_OVERDUE_ONLY_FUND_AT = "2026-03-07T09:00:00.000Z";
export const DEMO_OVERDUE_ONLY_SUBMIT_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_OVERDUE_ONLY_DEADLINE = "2026-03-08T12:00:00.000Z";
export const DEMO_FRESH_ESCROW_ID = "DEMO-ESC-006";
export const DEMO_FRESH_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_FRESH_DEADLINE = "2026-04-01T09:00:00.000Z";

/**
 * Deadline-watchdog fixtures for the closing section: three more
 * escrows screened and executed on the SAME fixed `now`
 * (DEMO_STALE_NOW) and under the SAME 7-day stale budgets as the
 * screening section above, so the two sections compare like with
 * like. Hand-computed expectations — dwell is `now` minus the last
 * history entry's `at`:
 * - DEMO-ESC-007 (expired, unexpirable): DISPUTED at
 *   2026-03-07T09:00 — dwell 2 days, and DISPUTED carries no stale
 *   budget in the demo map anyway, so not stale; deadline
 *   2026-03-08T09:00 has passed, so expired. But DISPUTED has no
 *   EXPIRE edge — expiry must not let a party walk out of an open
 *   arbitration (backlog #1422; a VERIFIED escrow in the same spot
 *   WOULD expire) — so `expireOverdueEscrows` classifies it as
 *   `{expired: false, unexpirable: true}` — no error, no dispatch —
 *   and must not block the batch.
 * - DEMO-ESC-008 (expired, expirable): FUNDED at
 *   2026-03-08T09:00 — dwell 1 day, so not stale; deadline
 *   2026-03-08T12:00 has passed, so expired, and FUNDED does carry
 *   an EXPIRE edge: it ends EXPIRED.
 * - DEMO-ESC-009 (stale only): FUNDED at 2026-02-20T09:00 — dwell
 *   17 days > the 7-day FUNDED budget, so stale; deadline
 *   2026-04-01 is still ahead, so not expired and the deadline
 *   executor never attempts it.
 * Batch order is deliberate: the unexpirable escrow comes FIRST,
 * so its classification visibly does not block the batch.
 * The executor pins the fixed screening `now` (DEMO_STALE_NOW) as the
 * `at` of every EXPIRE audit entry it dispatches, so those entries are
 * deterministic too — the demo prints each result's entry citation
 * (seq/from/to/at, all pinned) and its printed output stays
 * byte-identical across runs.
 */
export const DEMO_UNEXPIRABLE_ESCROW_ID = "DEMO-ESC-007";
export const DEMO_UNEXPIRABLE_FUND_AT = "2026-03-02T09:00:00.000Z";
export const DEMO_UNEXPIRABLE_DISPUTE_AT = "2026-03-07T09:00:00.000Z";
export const DEMO_UNEXPIRABLE_DEADLINE = "2026-03-08T09:00:00.000Z";
export const DEMO_EXPIRABLE_ESCROW_ID = "DEMO-ESC-008";
export const DEMO_EXPIRABLE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_EXPIRABLE_DEADLINE = "2026-03-08T12:00:00.000Z";
export const DEMO_DEADLINE_STALE_ESCROW_ID = "DEMO-ESC-009";
export const DEMO_DEADLINE_STALE_FUND_AT = "2026-02-20T09:00:00.000Z";
export const DEMO_DEADLINE_STALE_DEADLINE = "2026-04-01T09:00:00.000Z";

/**
 * Scheduler fixtures (backlog #846): seven escrows screened by
 * `nextEscrowDeadline` on the SAME fixed `now` as the watchdog
 * sections (DEMO_STALE_NOW, 2026-03-09T09:00) — the scheduler
 * counterpart to the past-due screens: instead of "what is already
 * overdue", it answers "which escrow comes due next, and when",
 * so a caller can arm one timer instead of polling the whole
 * batch. Hand-computed expectations (only non-terminal escrows
 * with a deadline strictly in the future qualify; ties keep
 * input order):
 * - DEMO-SCHED-01 (winner): FUNDED, deadline 2026-03-12T09:00 —
 *   the earliest upcoming deadline in the batch.
 * - DEMO-SCHED-02 (tie): FUNDED, the same deadline
 *   2026-03-12T09:00 — loses to input order; the first carrier
 *   of the earliest deadline wins.
 * - DEMO-SCHED-03 (later): FUNDED, deadline 2026-04-01T09:00 —
 *   upcoming but not earliest.
 * - DEMO-SCHED-04 (overdue): FUNDED, deadline 2026-03-08T12:00 —
 *   already past at `now`; it belongs to `expiredEscrows`,
 *   not to the scheduler.
 * - DEMO-SCHED-05 (no deadline): FUNDED, no deadline —
 *   nothing to schedule.
 * - DEMO-SCHED-06 (terminal): RELEASED via the full chain,
 *   deadline 2026-03-10T09:00 — future AND earlier than the
 *   winner's, yet excluded: a settled escrow's deadline
 *   schedules nothing.
 * - DEMO-SCHED-07 (due now): FUNDED, deadline exactly `now` —
 *   due, not upcoming (the strictly-future rule).
 * The no-candidate control reuses the four excluded members
 * (06, 04, 05, 07): that batch must return undefined.
 */
export const DEMO_SCHED_EARLIEST_ID = "DEMO-SCHED-01";
export const DEMO_SCHED_EARLIEST_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_SCHED_EARLIEST_DEADLINE = "2026-03-12T09:00:00.000Z";
export const DEMO_SCHED_TIE_ID = "DEMO-SCHED-02";
export const DEMO_SCHED_TIE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_SCHED_TIE_DEADLINE = "2026-03-12T09:00:00.000Z";
export const DEMO_SCHED_LATER_ID = "DEMO-SCHED-03";
export const DEMO_SCHED_LATER_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_SCHED_LATER_DEADLINE = "2026-04-01T09:00:00.000Z";
export const DEMO_SCHED_OVERDUE_ID = "DEMO-SCHED-04";
export const DEMO_SCHED_OVERDUE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_SCHED_OVERDUE_DEADLINE = "2026-03-08T12:00:00.000Z";
export const DEMO_SCHED_NO_DEADLINE_ID = "DEMO-SCHED-05";
export const DEMO_SCHED_NO_DEADLINE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_SCHED_TERMINAL_ID = "DEMO-SCHED-06";
export const DEMO_SCHED_TERMINAL_FUND_AT = "2026-03-02T09:00:00.000Z";
export const DEMO_SCHED_TERMINAL_SUBMIT_AT = "2026-03-03T09:00:00.000Z";
export const DEMO_SCHED_TERMINAL_VERIFY_AT = "2026-03-04T09:00:00.000Z";
export const DEMO_SCHED_TERMINAL_RELEASE_AT = "2026-03-05T09:00:00.000Z";
export const DEMO_SCHED_TERMINAL_DEADLINE = "2026-03-10T09:00:00.000Z";
export const DEMO_SCHED_DUE_NOW_ID = "DEMO-SCHED-07";
export const DEMO_SCHED_DUE_NOW_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_SCHED_DUE_NOW_DEADLINE = DEMO_STALE_NOW;

/**
 * Deadline-warning fixtures (backlog #887): seven escrows screened
 * by `escrowsApproachingDeadline` on the SAME fixed `now` as the
 * watchdog and scheduler sections (DEMO_STALE_NOW, 2026-03-09T09:00)
 * under a 7-day window — the window's upper bound is
 * 2026-03-16T09:00, so the half-open window is
 * (2026-03-09T09:00, 2026-03-16T09:00]. Hand-computed
 * expectations (non-terminal, deadline strictly after `now` and
 * at or before `now + window`):
 * - DEMO-WARN-01 (in window): FUNDED, deadline 2026-03-12T09:00 —
 *   3 days out, selected.
 * - DEMO-WARN-02 (window edge): FUNDED, deadline exactly
 *   2026-03-16T09:00 — the inclusive upper bound, selected.
 * - DEMO-WARN-03 (beyond window): FUNDED, deadline
 *   2026-04-01T09:00 — upcoming but outside the window,
 *   excluded.
 * - DEMO-WARN-04 (terminal): RELEASED via the full chain,
 *   deadline 2026-03-10T09:00 — inside the window yet
 *   excluded: a settled escrow needs no warning.
 * - DEMO-WARN-05 (overdue): FUNDED, deadline 2026-03-08T12:00 —
 *   already past at `now`; it belongs to `expiredEscrows`,
 *   not to the warning list.
 * - DEMO-WARN-06 (no deadline): FUNDED, no deadline —
 *   nothing to warn about.
 * - DEMO-WARN-07 (due now): FUNDED, deadline exactly `now` —
 *   the exclusive lower bound, excluded.
 * The zero-window control reuses the whole batch: with
 * `withinMs` 0 no deadline can fall inside (now, now], so the
 * result must be empty even though two members are in-window
 * under the 7-day window.
 */
export const DEMO_WARN_WINDOW_MS = 7 * 24 * 3600_000;
export const DEMO_WARN_IN_WINDOW_ID = "DEMO-WARN-01";
export const DEMO_WARN_IN_WINDOW_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_WARN_IN_WINDOW_DEADLINE = "2026-03-12T09:00:00.000Z";
export const DEMO_WARN_EDGE_ID = "DEMO-WARN-02";
export const DEMO_WARN_EDGE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_WARN_EDGE_DEADLINE = "2026-03-16T09:00:00.000Z";
export const DEMO_WARN_BEYOND_ID = "DEMO-WARN-03";
export const DEMO_WARN_BEYOND_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_WARN_BEYOND_DEADLINE = "2026-04-01T09:00:00.000Z";
export const DEMO_WARN_TERMINAL_ID = "DEMO-WARN-04";
export const DEMO_WARN_TERMINAL_FUND_AT = "2026-03-02T09:00:00.000Z";
export const DEMO_WARN_TERMINAL_SUBMIT_AT = "2026-03-03T09:00:00.000Z";
export const DEMO_WARN_TERMINAL_VERIFY_AT = "2026-03-04T09:00:00.000Z";
export const DEMO_WARN_TERMINAL_RELEASE_AT = "2026-03-05T09:00:00.000Z";
export const DEMO_WARN_TERMINAL_DEADLINE = "2026-03-10T09:00:00.000Z";
export const DEMO_WARN_OVERDUE_ID = "DEMO-WARN-05";
export const DEMO_WARN_OVERDUE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_WARN_OVERDUE_DEADLINE = "2026-03-08T12:00:00.000Z";
export const DEMO_WARN_NO_DEADLINE_ID = "DEMO-WARN-06";
export const DEMO_WARN_NO_DEADLINE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_WARN_DUE_NOW_ID = "DEMO-WARN-07";
export const DEMO_WARN_DUE_NOW_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_WARN_DUE_NOW_DEADLINE = DEMO_STALE_NOW;

/**
 * Batch-filter fixtures (backlog #903, #927): four escrows screened by
 * `escrowsByState` / `escrowsByActor` / `escrowsByEvent` — the state
 * lens, the actor lens, and the event lens slice the same batch
 * differently, mirroring the dataquest lifecycle demo's actor-filter
 * branch (DEMO-050..053).
 * All dispatches use fixed-literal timestamps (no wall clock, no
 * network). Hand-computed expectations:
 * - DEMO-FILTER-01: FUND as "sponsor", stays FUNDED —
 *   sponsor-touched, and in the FUNDED slice.
 * - DEMO-FILTER-02: FUND as "creator", then SUBMIT_MILESTONE as
 *   "sponsor", landing in MILESTONE_SUBMITTED — touched by both
 *   actors, but in neither actor's slice twice, and outside the
 *   FUNDED slice.
 * - DEMO-FILTER-03: FUND with no actor (anonymous), stays FUNDED
 *   — in the FUNDED slice, but in no actor's slice: anonymous
 *   work is never attributed to anyone.
 * - DEMO-FILTER-04: FUND as "sponsor", then SUBMIT_MILESTONE as
 *   "sponsor", landing in MILESTONE_SUBMITTED — two sponsor
 *   entries, yet it matches the sponsor filter exactly once.
 * So `escrowsByActor(batch, "sponsor")` is DEMO-FILTER-01,
 * DEMO-FILTER-02, DEMO-FILTER-04; `escrowsByActor(batch,
 * "creator")` is DEMO-FILTER-02 alone; the contrast row
 * `escrowsByState(batch, "FUNDED")` is DEMO-FILTER-01,
 * DEMO-FILTER-03; and the event row
 * `escrowsByEvent(batch, "SUBMIT_MILESTONE")` is DEMO-FILTER-02,
 * DEMO-FILTER-04 — the three slices are orthogonal, and all three
 * filters are pure: none dispatches nor mutates.
 */
export const DEMO_FILTER_SPONSOR_ID = "DEMO-FILTER-01";
export const DEMO_FILTER_SPONSOR_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_FILTER_BOTH_ID = "DEMO-FILTER-02";
export const DEMO_FILTER_BOTH_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_FILTER_BOTH_SUBMIT_AT = "2026-03-08T10:00:00.000Z";
export const DEMO_FILTER_ANONYMOUS_ID = "DEMO-FILTER-03";
export const DEMO_FILTER_ANONYMOUS_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_FILTER_TWICE_ID = "DEMO-FILTER-04";
export const DEMO_FILTER_TWICE_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_FILTER_TWICE_SUBMIT_AT = "2026-03-08T10:00:00.000Z";

/**
 * Combined-filter + settlement-aging fixtures (backlog #1003): four
 * escrows screened by `escrowsByFilters` and bucketed by
 * `settlementAging` on the SAME fixed `now` (DEMO_STALE_NOW,
 * 2026-03-09T09:00:00.000Z) the watchdog sections already use.
 * Hand-computed expectations — ages are whole days from the most
 * recent FUND entry to that `now` (2026 is not a leap year, so
 * February has 28 days):
 * - DEMO-AGING-01: FUND as "sponsor" at 2026-02-01T09:00, then
 *   DISPUTE as "sponsor" at 2026-02-20T09:00, landing in DISPUTED
 *   — funded 36 days ago (28 days to 2026-03-01, plus 8), so it
 *   is the only member of the over-30-day bucket, and the only
 *   escrow matching { state: "DISPUTED", actor: "sponsor",
 *   event: "DISPUTE" }.
 * - DEMO-AGING-02: FUND as "sponsor" at 2026-02-25T09:00, stays
 *   FUNDED — funded 12 days ago (4 days to 2026-03-01, plus 8),
 *   so it is the only member of the 7–30-day bucket. It is
 *   sponsor-touched but never disputed, so the combined filter
 *   skips it on both the state and the event axis.
 * - DEMO-AGING-03: FUND as "creator" at 2026-03-05T09:00, stays
 *   FUNDED — funded 4 days ago, so it is the only member of the
 *   under-7-day bucket. It is creator-touched, so the combined
 *   filter skips it on the actor axis too.
 * - DEMO-AGING-04: never dispatched, stays CREATED with no
 *   history — it has no FUND entry, so aging reports it in the
 *   `unknown` bucket instead of silently dropping it, and the
 *   combined filter skips it on every axis.
 * Note the filter the backlog item first sketched — "FUNDED and
 * ever disputed" — is empty by construction: DISPUTE moves an
 * escrow out of FUNDED (see `escrowsByFilters`' own JSDoc), so
 * the segment filters on DISPUTED, the state a disputed escrow
 * actually sits in, and says so on its printed line.
 */
export const DEMO_AGING_DISPUTED_ID = "DEMO-AGING-01";
export const DEMO_AGING_DISPUTED_FUND_AT = "2026-02-01T09:00:00.000Z";
export const DEMO_AGING_DISPUTED_DISPUTE_AT = "2026-02-20T09:00:00.000Z";
export const DEMO_AGING_MID_ID = "DEMO-AGING-02";
export const DEMO_AGING_MID_FUND_AT = "2026-02-25T09:00:00.000Z";
export const DEMO_AGING_FRESH_ID = "DEMO-AGING-03";
export const DEMO_AGING_FRESH_FUND_AT = "2026-03-05T09:00:00.000Z";
export const DEMO_AGING_UNFUNDED_ID = "DEMO-AGING-04";

/**
 * Settlement-reference-filter fixtures (backlog #1233): two
 * further escrows released under settlement references, screened
 * together with the day-end batch the unreconciled segment
 * already built (`unreconciledBatch`: DEMO-ESC-001 released
 * without a ref, DEMO-ESC-003 still FUNDED, DEMO-ESC-002
 * REFUNDED, DEMO-ESC-037 released with ref
 * wire-2026-03-09-001, DEMO-ESC-038 released by arbitration).
 * Hand-computed expectations:
 * - DEMO-SETTLEMENT-REF-02: FUND as "sponsor", SUBMIT_MILESTONE
 *   as "creator", VERIFY_PASS as "oracle", RELEASE as "oracle"
 *   carrying the SAME ref as DEMO-ESC-037
 *   (wire-2026-03-09-001) — one payout batch, one bank transfer,
 *   settling two escrows, so the shared-ref slice is
 *   DEMO-ESC-037 and DEMO-SETTLEMENT-REF-02, in input order.
 * - DEMO-SETTLEMENT-REF-03: the same path, RELEASE carrying a
 *   DIFFERENT ref (wire-2026-03-10-002) — the only member of
 *   that slice.
 * - A ref that matches nothing (wire-2026-03-11-999) reads an
 *   empty array, not an error; `escrowsByFilters` with the
 *   `settlementRef` axis agrees with the single-axis selector
 *   on the shared ref; DEMO-ESC-001 (released without a ref)
 *   and DEMO-ESC-038 (ARBITRATE_RELEASE, no RELEASE entry at
 *   all) match no ref. All dispatches use fixed-literal
 *   timestamps (no wall clock, no network).
 */
export const DEMO_SETTLEMENT_REF_SHARED_ID = "DEMO-SETTLEMENT-REF-02";
export const DEMO_SETTLEMENT_REF_SHARED_FUND_AT =
  "2026-03-08T09:00:00.000Z";
export const DEMO_SETTLEMENT_REF_SHARED_SUBMIT_AT =
  "2026-03-08T10:00:00.000Z";
export const DEMO_SETTLEMENT_REF_SHARED_VERIFY_PASS_AT =
  "2026-03-08T11:00:00.000Z";
export const DEMO_SETTLEMENT_REF_SHARED_RELEASE_AT =
  "2026-03-08T12:00:00.000Z";
export const DEMO_SETTLEMENT_REF_OTHER_ID = "DEMO-SETTLEMENT-REF-03";
export const DEMO_SETTLEMENT_REF_OTHER = "wire-2026-03-10-002";
export const DEMO_SETTLEMENT_REF_OTHER_FUND_AT =
  "2026-03-08T09:00:00.000Z";
export const DEMO_SETTLEMENT_REF_OTHER_SUBMIT_AT =
  "2026-03-08T10:00:00.000Z";
export const DEMO_SETTLEMENT_REF_OTHER_VERIFY_PASS_AT =
  "2026-03-08T11:00:00.000Z";
export const DEMO_SETTLEMENT_REF_OTHER_RELEASE_AT =
  "2026-03-08T12:00:00.000Z";
export const DEMO_SETTLEMENT_REF_NO_MATCH = "wire-2026-03-11-999";

/**
 * Stale-patrol fixtures (backlog #506): five further escrows screened
 * by `staleEscrows` alone on the SAME fixed `now` (DEMO_STALE_NOW)
 * under a patrol budget map that deliberately covers three states —
 * CREATED, FUNDED and RELEASED, each 7 days — while VERIFIED carries
 * no budget at all. Hand-computed expectations (dwell is `now` minus
 * the last history entry's `at`; stale only when STRICTLY past the
 * budget):
 * - DEMO-ESC-020 (stale): FUNDED at 2026-02-20T09:00 — dwell 17 days
 *   > the 7-day FUNDED budget, so it is the ONLY selection.
 * - DEMO-ESC-021 (exactly at budget): FUNDED at 2026-03-02T09:00 —
 *   dwell exactly 7 days; exactly at the budget is NOT stale.
 * - DEMO-ESC-022 (terminal): RELEASED, last entry at
 *   2026-02-15T09:00 — dwell 22 days and RELEASED even carries a
 *   patrol budget, but terminal states are never stale.
 * - DEMO-ESC-023 (no history): a fresh CREATED escrow that was never
 *   dispatched — CREATED carries a patrol budget, but with no history
 *   there is no measurable dwell, so it is never stale.
 * - DEMO-ESC-024 (unmapped state): VERIFIED, last entry at
 *   2026-02-15T09:00 — dwell 22 days, but VERIFIED is absent from the
 *   patrol map (no budget = no staleness), so it is never stale.
 * The patrol disposition is a notify-only action through
 * `actOnStaleEscrows` (recording the notified ids, dispatching
 * nothing), so every patrol escrow keeps its state and history.
 * A separate fail-fast check calls `staleEscrows` with an unknown
 * state name in the map and pins the exact configuration error.
 */
export const DEMO_PATROL_STALE_ESCROW_ID = "DEMO-ESC-020";
export const DEMO_PATROL_STALE_FUND_AT = "2026-02-20T09:00:00.000Z";
export const DEMO_PATROL_EXACT_ESCROW_ID = "DEMO-ESC-021";
export const DEMO_PATROL_EXACT_FUND_AT = "2026-03-02T09:00:00.000Z";
export const DEMO_PATROL_TERMINAL_ESCROW_ID = "DEMO-ESC-022";
export const DEMO_PATROL_TERMINAL_FUND_AT = "2026-02-10T09:00:00.000Z";
export const DEMO_PATROL_TERMINAL_SUBMIT_AT = "2026-02-12T09:00:00.000Z";
export const DEMO_PATROL_TERMINAL_VERIFY_AT = "2026-02-14T09:00:00.000Z";
export const DEMO_PATROL_TERMINAL_RELEASE_AT = "2026-02-15T09:00:00.000Z";
export const DEMO_PATROL_NO_HISTORY_ESCROW_ID = "DEMO-ESC-023";
export const DEMO_PATROL_UNMAPPED_ESCROW_ID = "DEMO-ESC-024";
export const DEMO_PATROL_UNMAPPED_FUND_AT = "2026-02-10T09:00:00.000Z";
export const DEMO_PATROL_UNMAPPED_SUBMIT_AT = "2026-02-12T09:00:00.000Z";
export const DEMO_PATROL_UNMAPPED_VERIFY_AT = "2026-02-15T09:00:00.000Z";
export const DEMO_PATROL_STALE_CONFIG_ERROR =
  'invalid maxAgeByState: unknown state "BOGUS"';

/**
 * Overdue-judgement fixtures for the closing section: one further
 * escrow, funded with the same golden deposit and given a fixed
 * deadline, judged by `isOverdue` at three fixed instants.
 * Hand-computed expectations — written from src/stateMachine.ts
 * (`now.getTime() >= Date.parse(deadline)` for a non-terminal
 * escrow with a deadline; no deadline or a terminal state is
 * never overdue), never derived by calling `isOverdue` itself,
 * and cross-checked against test/deadline.test.ts, whose boundary
 * case pins the same rule (now exactly at the deadline is true):
 * - before the deadline (2026-03-09, one day ahead): false
 * - exactly at the deadline (2026-03-10): true — the boundary
 *   counts as overdue because the comparison is >=
 * - after the deadline (2026-03-11, one day past): true
 * The escrow stays FUNDED throughout: `isOverdue` is advisory
 * only and never dispatches, so all three judgements read the
 * same escrow in the same state.
 */
export const DEMO_OVERDUE_CHECK_ESCROW_ID = "DEMO-ESC-010";
export const DEMO_OVERDUE_CHECK_FUND_AT = "2026-03-08T09:00:00.000Z";
export const DEMO_OVERDUE_CHECK_DEADLINE = "2026-03-10T09:00:00.000Z";
export const DEMO_OVERDUE_CHECK_BEFORE_AT = "2026-03-09T09:00:00.000Z";
export const DEMO_OVERDUE_CHECK_AT_DEADLINE = "2026-03-10T09:00:00.000Z";
export const DEMO_OVERDUE_CHECK_AFTER_AT = "2026-03-11T09:00:00.000Z";

/**
 * Standalone history-parsing fixtures for the closing segment:
 * the main escrow's history is serialized to JSON and parsed
 * back with `parseEscrowHistory()` alone. Hand-pinned
 * expectations — written from src/stateMachine.ts's documented
 * `parseEscrowHistory` semantics (the exact `parseEscrowSnapshot`
 * code path: seq from 1 with no gaps, from/to chain continuous
 * from CREATED, every edge legal, canonical non-decreasing
 * timestamps, and a fully chained history's hash chain
 * re-verified), never derived by calling the parser itself, and
 * cross-checked against test/historyParserFuzz.test.ts:
 * - the intact serialized history parses to the same 4 entries
 *   verbatim, the final entry landing in RELEASED
 * - a detached copy whose middle entry (seq 2,
 *   SUBMIT_MILESTONE) carries {@link DEMO_PARSED_HISTORY_TAMPERED_NOTE}
 *   instead of its original note is structurally well-formed but
 *   no longer recomputes its stored hash, so the parse throws
 *   `invalid snapshot: history[1]: history hash chain is broken (an entry
 *   was tampered with, deleted, or reordered) at entry seq 2` — the
 *   `invalid snapshot:` tag is the parser's own, because
 *   `parseEscrowHistory` validates through the snapshot parser
 *   (see its doc comment in src/stateMachine.ts); the `history[1]`
 *   locator names the first entry whose link or hash fails, and the
 *   seq is the entry's own 1-based sequence number
 * The tamper touches only the detached copy: the escrow's own
 * history keeps its original note and still parses afterwards.
 */
export const DEMO_PARSED_HISTORY_TAMPERED_SEQ = 2;
export const DEMO_PARSED_HISTORY_TAMPERED_NOTE =
  "REWRITTEN after the fact — milestone note altered";
export const DEMO_PARSED_HISTORY_TAMPER_ERROR =
  "invalid snapshot: history[1]: history hash chain is broken (an entry was tampered with, deleted, or reordered) at entry seq 2";

/**
 * Event-sourced rebuild fixture for the closing segment: the
 * fixed advisory deadline attached to the main escrow just
 * before it is rebuilt from its history alone with
 * `Escrow.fromHistory()`. Hand-pinned expectations — written
 * from the `fromHistory` doc comment in src/stateMachine.ts
 * (a bare history cannot restore the advisory deadline, the
 * consumed idempotency-key set, or subscriptions: a rebuild
 * starts with no deadline, an empty key set, and zero
 * listeners), never derived by calling `fromHistory` itself,
 * and cross-checked against test/fromHistory.test.ts's
 * honest-limits case, where a live escrow carrying a
 * 2026-04-01 deadline keeps it through `fromJSON` but loses
 * it through `fromHistory`:
 * - the rebuilt escrow lands in RELEASED (the main escrow's
 *   own final state) with the same 4 history entries verbatim
 * - the rebuilt escrow's deadline is `undefined`, even though
 *   the main escrow carries {@link DEMO_REBUILT_DEADLINE} at
 *   rebuild time — the deadline was never in the history
 * The original escrow keeps its deadline and its state: the
 * rebuild only reads the history and dispatches nothing.
 */
export const DEMO_REBUILT_DEADLINE = "2026-04-01T09:00:00.000Z";

/**
 * Snapshot round-trip expectations for the closing segment:
 * the main escrow (RELEASED, 4 history entries, carrying
 * {@link DEMO_REBUILT_DEADLINE}) is exported with `toJSON()`
 * and restored with `Escrow.fromJSON()`. Hand-pinned
 * expectations — written from the `toJSON`/`fromJSON` doc
 * comments in src/stateMachine.ts (the snapshot envelope is
 * `v` + id + state + history, plus `deadline` when one is
 * set; the consumed idempotency keys and the RBAC policy are
 * written only when non-empty, and the main escrow has
 * neither, so neither field appears), never derived by
 * calling `toJSON` itself, and cross-checked against
 * test/serialization.test.ts and test/deadline.test.ts's
 * round-trip cases:
 * - the snapshot carries `v: 1` (the SNAPSHOT_VERSION the
 *   envelope is stamped with) and the fixed deadline
 * - the restored escrow lands in RELEASED with the same 4
 *   history entries verbatim and its deadline restored to
 *   {@link DEMO_REBUILT_DEADLINE} — the envelope carries
 *   what the bare history in the rebuild segment above
 *   cannot
 * - the serialized snapshot is exactly
 *   {@link DEMO_SNAPSHOT_SERIALIZED_BYTES} bytes as UTF-8
 *   (1,342 characters; the RELEASE entry's note carries an
 *   em dash, a 3-byte UTF-8 character, so bytes ≠ characters)
 * The original escrow keeps its state and deadline: the
 * round-trip only reads the escrow and dispatches nothing.
 */
export const DEMO_SNAPSHOT_SERIALIZED_BYTES = 1344;

/**
 * Machine-readable transition-table expectations for the
 * closing segment: `transitionTableJson()` serializes the
 * transition table as canonical JSON (declaration order,
 * 2-space indent, exactly one trailing newline). Hand-pinned
 * expectations — written from TRANSITIONS in
 * src/stateMachine.ts and the committed snapshot
 * test/__snapshots__/transitionTable.snapshot.json, never
 * derived by calling `transitionTableJson` itself, and
 * cross-checked against test/transitionSnapshot.test.ts and
 * the diagram tests, which pin the same table:
 * - exactly {@link DEMO_TRANSITION_TABLE_EDGE_COUNT} edges
 *   (16), the first CREATED --FUND--> FUNDED and the last
 *   DISPUTED --ARBITRATE_REFUND--> REFUNDED
 * - the serialized text is exactly
 *   {@link DEMO_TRANSITION_TABLE_JSON_BYTES} bytes as UTF-8
 *   (the table is pure ASCII, so bytes = characters)
 * - the edges parsed back from the JSON match
 *   `transitionTable()` edge for edge: every
 *   `from` / `event` / `to` triple, in the same order, with
 *   the pinned key order `from`, `event`, `to`
 * The segment is pure: no escrow instance, no dispatch, no
 * network, no randomness, no wall clock.
 */
export const DEMO_TRANSITION_TABLE_EDGE_COUNT = 19;
export const DEMO_TRANSITION_TABLE_JSON_BYTES = 1580;

/**
 * Money-guard expectations for the closing segment:
 * `assertNonNegativeMoney(name, value)` is the boundary
 * check every amount entry point shares — a monetary
 * input must be a finite, non-negative number, anything
 * else throws `${name} must be a finite non-negative
 * number`. Hand-pinned from the documented semantics in
 * src/stateMachine.ts, cross-checked against
 * test/inputValidation.test.ts and bench's
 * assertNonNegativeMoney fixture, never derived by
 * calling the guard itself:
 * - legal (must pass without throwing), under the name
 *   "amount": 0, 0.01 (a cent), 10630 (the golden
 *   deposit), 1000000.25 (a large amount with cents)
 * - illegal (must throw exactly
 *   {@link DEMO_MONEY_GUARD_ERROR}): -1 (a negative
 *   amount) and NaN
 * The segment is pure: no escrow instance, no dispatch,
 * no network, no randomness, no wall clock.
 */
export const DEMO_MONEY_GUARD_ERROR =
  "amount must be a finite non-negative number";
export const DEMO_MONEY_GUARD_LEGAL_AMOUNTS: readonly number[] = [
  0, 0.01, 10630, 1000000.25,
];
export const DEMO_MONEY_GUARD_ILLEGAL_AMOUNTS: readonly number[] = [-1, NaN];

/**
 * Deposit-cap fixtures for the closing segment: a separate risk
 * control from the money guard above. `EscrowOptions.maxDeposit`
 * caps the total locked deposit at cent precision — a FUND dispatch
 * that would push the running locked total (sum of all FUND amounts)
 * above the cap throws a `deposit cap exceeded` error and appends
 * nothing (zero history residue). Hand-pinned expectations — written
 * from the documented semantics in src/stateMachine.ts
 * (deposit-cap block: `round2(funded + amount) > round2(cap)`
 * throws) and cross-checked against test/maxDeposit.test.ts, never
 * derived by running the cap check itself:
 * - a branch escrow ("demo-cap") constructed with maxDeposit 10000
 * - FUND 9000 (initial instalment) is accepted: state FUNDED,
 *   history length 1, locked total 9000
 * - FUND 2000 (second instalment) is rejected with exactly
 *   {@link DEMO_DEPOSIT_CAP_OVERFUND_ERROR}: history stays at
 *   length 1 (no residue), locked total stays 9000
 * - FUND 1000 (boundary top-up) is accepted: locked total 10000,
 *   exactly on the cap passes (cent-precision comparison)
 * All dispatch timestamps are injected so the printed audit trail
 * stays byte-identical across runs. The segment is pure: no
 * network, no randomness, no wall clock.
 */
export const DEMO_DEPOSIT_CAP_ESCROW_ID = "demo-cap";
export const DEMO_DEPOSIT_CAP_MAX = 10000;
export const DEMO_DEPOSIT_CAP_FIRST_FUND_AT = "2026-03-10T09:00:00.000Z";
export const DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT = 9000;
export const DEMO_DEPOSIT_CAP_OVERFUND_AT = "2026-03-10T09:01:00.000Z";
export const DEMO_DEPOSIT_CAP_OVERFUND_AMOUNT = 2000;
export const DEMO_DEPOSIT_CAP_OVERFUND_ERROR =
  "deposit cap exceeded: locked 9000 + new funding 2000 would exceed maxDeposit 10000";
export const DEMO_DEPOSIT_CAP_TOPUP_AT = "2026-03-10T09:02:00.000Z";
export const DEMO_DEPOSIT_CAP_TOPUP_AMOUNT = 1000;
export const DEMO_DEPOSIT_CAP_LOCKED_TOTAL = 10000;

/**
 * State-visit-budget fixtures for the closing segment: the sister
 * control to the deposit cap above — a per-instance constructor
 * configuration, not a boundary shape check.
 * `EscrowOptions.maxVisitsByState` caps how many times the escrow
 * may ENTER each listed state — total visits, not re-entries on top
 * of the first visit. The count is derived from the append-only
 * history (the initial state's visit plus one per history entry
 * landing there), so a FUNDED budget of 2 is already half spent by
 * the first FUND, the first milestone round's PARTIAL_RELEASE back
 * to FUNDED spends the second, and the second round's
 * PARTIAL_RELEASE is refused with the pinned error and appends
 * nothing. Hand-pinned expectations — written from the documented
 * semantics in src/stateMachine.ts (visit-budget block) and
 * cross-checked against test/stateVisitBudget.test.ts, never
 * derived by running the budget check itself:
 * - a branch escrow ("demo-visit-budget") constructed with
 *   maxVisitsByState { FUNDED: 2 }
 * - FUND 10000 (initial funding) is accepted: state FUNDED,
 *   history length 1, FUNDED visited 1 of 2, locked 10000
 * - SUBMIT_MILESTONE + PARTIAL_RELEASE 100 (first milestone
 *   round) is accepted: state FUNDED, history length 3,
 *   FUNDED visited 2 of 2, locked 9900
 * - SUBMIT_MILESTONE (second milestone) is accepted: state
 *   MILESTONE_SUBMITTED, history length 4
 * - PARTIAL_RELEASE 100 (second round) is rejected with exactly
 *   {@link DEMO_VISIT_BUDGET_ERROR}: state stays
 *   MILESTONE_SUBMITTED, history stays at length 4, locked
 *   stays 9900
 * - a control escrow ("demo-visit-budget-default") with no budget
 *   runs the same three milestone rounds: all pass, state FUNDED,
 *   history length 7, FUNDED visited 4 times, locked 9700
 * All dispatch timestamps are injected so the printed audit trail
 * stays byte-identical across runs. The segment is pure: no
 * network, no randomness, no wall clock.
 */
export const DEMO_VISIT_BUDGET_ESCROW_ID = "demo-visit-budget";
export const DEMO_VISIT_BUDGET_CAP = 2;
export const DEMO_VISIT_BUDGET_FUND_AT = "2026-03-10T09:10:00.000Z";
export const DEMO_VISIT_BUDGET_FUND_AMOUNT = 10000;
export const DEMO_VISIT_BUDGET_TRANCHE = 100;
export const DEMO_VISIT_BUDGET_FIRST_SUBMIT_AT =
  "2026-03-10T09:11:00.000Z";
export const DEMO_VISIT_BUDGET_FIRST_RELEASE_AT =
  "2026-03-10T09:12:00.000Z";
export const DEMO_VISIT_BUDGET_SECOND_SUBMIT_AT =
  "2026-03-10T09:13:00.000Z";
export const DEMO_VISIT_BUDGET_SECOND_RELEASE_AT =
  "2026-03-10T09:14:00.000Z";
export const DEMO_VISIT_BUDGET_ERROR =
  "state visit budget exhausted: FUNDED already visited 2 of 2 times";
export const DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS = 9900;
export const DEMO_VISIT_BUDGET_DEFAULT_ESCROW_ID =
  "demo-visit-budget-default";
export const DEMO_VISIT_BUDGET_DEFAULT_FUND_AT =
  "2026-03-10T09:10:00.000Z";
export const DEMO_VISIT_BUDGET_DEFAULT_THIRD_SUBMIT_AT =
  "2026-03-10T09:15:00.000Z";
export const DEMO_VISIT_BUDGET_DEFAULT_THIRD_RELEASE_AT =
  "2026-03-10T09:16:00.000Z";
export const DEMO_VISIT_BUDGET_DEFAULT_VISITS = 4;
export const DEMO_VISIT_BUDGET_DEFAULT_LOCKED_TOTAL = 9700;
export const DEMO_VISIT_BUDGET_DEFAULT_HISTORY_LENGTH = 7;

/**
 * Remaining-visit-budget fixtures for the section after the
 * visit-budget segment: the read side of the same budget — one
 * fixed branch escrow ("demo-remaining-visits") constructed with
 * the same pinned budget, `maxVisitsByState: { FUNDED: 2 }`
 * (reusing {@link DEMO_VISIT_BUDGET_CAP} and the same funding /
 * tranche amounts, so the numbers match the segment above step
 * for step). Hand-pinned expectations — written from the
 * documented `remainingVisits(state)` semantics in
 * src/stateMachine.ts (remaining = budget - visits, floored at
 * 0; unbudgeted states read Infinity) and cross-checked against
 * test/remainingVisits.test.ts, never derived by calling
 * `remainingVisits` itself:
 * - at construction: FUNDED remaining 2 (0 used + 2 remaining =
 *   budget 2), CREATED and MILESTONE_SUBMITTED remaining
 *   Infinity (no budget configured — unlimited is not uncounted)
 * - FUND 10000 is accepted: state FUNDED, FUNDED remaining 1
 *   (1 used + 1 remaining = 2)
 * - SUBMIT_MILESTONE + PARTIAL_RELEASE 100 (first milestone
 *   round) is accepted: state FUNDED, FUNDED remaining 0
 *   (2 used + 0 remaining = 2)
 * - SUBMIT_MILESTONE (second milestone) is accepted: state
 *   MILESTONE_SUBMITTED
 * - PARTIAL_RELEASE 100 (second round) is rejected with exactly
 *   {@link DEMO_VISIT_BUDGET_ERROR}: remaining stays 0, state
 *   stays MILESTONE_SUBMITTED, history stays at length 4, locked
 *   stays 9900 — 0 remaining means the next entry is refused,
 *   and the error names the same used/budget numbers
 * - the visit-budget segment's control escrow
 *   ("demo-visit-budget-default", no budget) still reads
 *   Infinity for FUNDED after 4 visits
 * All dispatch timestamps are injected so the printed audit trail
 * stays byte-identical across runs. The section is pure: no
 * network, no randomness, no wall clock.
 */
export const DEMO_REMAINING_VISITS_ESCROW_ID = "demo-remaining-visits";
export const DEMO_REMAINING_VISITS_FUND_AT = "2026-03-10T09:20:00.000Z";
export const DEMO_REMAINING_VISITS_FIRST_SUBMIT_AT =
  "2026-03-10T09:21:00.000Z";
export const DEMO_REMAINING_VISITS_FIRST_RELEASE_AT =
  "2026-03-10T09:22:00.000Z";
export const DEMO_REMAINING_VISITS_SECOND_SUBMIT_AT =
  "2026-03-10T09:23:00.000Z";
export const DEMO_REMAINING_VISITS_SECOND_RELEASE_AT =
  "2026-03-10T09:24:00.000Z";

/**
 * Subscription fixtures for the closing segment: one further
 * branch escrow carrying a single collecting listener.
 * Hand-pinned expectations — written from the documented
 * `subscribe()` semantics in src/stateMachine.ts (listeners
 * run after the audit append, in subscription order, with
 * `(event, from, to, entry)`; unsubscribe is idempotent and
 * stops all further notifications), never derived by calling
 * `subscribe()` itself, and cross-checked against
 * test/subscribe.test.ts:
 * - FUND (CREATED -> FUNDED, seq 1) and SUBMIT_MILESTONE
 *   (FUNDED -> MILESTONE_SUBMITTED, seq 2) are notified, in
 *   order, each matching the audit entry with the same seq
 * - after unsubscribe (called twice), VERIFY_PASS still
 *   moves the escrow to VERIFIED (history 3 entries) but
 *   produces zero new notifications — the count stays 2
 *   and `listenerCount` reads 0
 * Every timestamp is a fixed literal: no network, no
 * randomness, no wall clock.
 */
export const DEMO_SUBSCRIBE_ESCROW_ID = "DEMO-ESC-011";
export const DEMO_SUBSCRIBE_FUND_AT = "2026-03-12T09:00:00.000Z";
export const DEMO_SUBSCRIBE_SUBMIT_AT = "2026-03-12T10:00:00.000Z";
export const DEMO_SUBSCRIBE_VERIFY_AT = "2026-03-12T11:00:00.000Z";
export const DEMO_SUBSCRIBE_VERIFY_EVIDENCE = "demo-oracle-attestation-011";

/**
 * Deadline-clearing fixtures for the closing segment: one
 * further funded escrow carrying a fixed deadline, plus a
 * second funded escrow that never carries one. Hand-pinned
 * expectations — written from the documented deadline
 * semantics in src/stateMachine.ts (`clearDeadline()`
 * removes the attached deadline and is a no-op when none
 * is set; `isOverdue()` is false when no deadline is set
 * and, for a non-terminal escrow, is `now >= deadline`
 * otherwise), never derived by calling `clearDeadline()`
 * itself, and cross-checked against test/deadline.test.ts:
 * - DEMO-ESC-012 is FUNDED with deadline
 *   {@link DEMO_CLEAR_DEADLINE_DEADLINE} (2026-03-14), so
 *   at {@link DEMO_CLEAR_DEADLINE_CHECK_AT} (2026-03-15)
 *   it reads overdue true; after `clearDeadline()` its
 *   `getDeadline()` is `undefined` and the same judgement
 *   reads false, while the escrow stays FUNDED with its
 *   single FUND history entry (clearing dispatches
 *   nothing)
 * - DEMO-ESC-013 is FUNDED with no deadline at all;
 *   `clearDeadline()` leaves it untouched: deadline still
 *   `undefined`, overdue still false, state still FUNDED
 * Every timestamp is a fixed literal: no network, no
 * randomness, no wall clock.
 */
export const DEMO_CLEAR_DEADLINE_ESCROW_ID = "DEMO-ESC-012";
export const DEMO_CLEAR_DEADLINE_FUND_AT = "2026-03-13T09:00:00.000Z";
export const DEMO_CLEAR_DEADLINE_DEADLINE = "2026-03-14T09:00:00.000Z";
export const DEMO_CLEAR_DEADLINE_CHECK_AT = "2026-03-15T09:00:00.000Z";
export const DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID = "DEMO-ESC-013";
export const DEMO_CLEAR_DEADLINE_NO_DEADLINE_FUND_AT =
  "2026-03-13T10:00:00.000Z";

/**
 * Approval-log fixtures for the final closing segment: the
 * dispute quorum's own trail, plus a separate expiring
 * quorum on a fixed clock. Hand-pinned expectations —
 * written from the documented `approvalLog()` semantics
 * in src/quorum.ts (the log is the full audit trail in
 * record order, each entry `{signerId, at}` with a
 * canonical ISO timestamp; the `maxApprovalAgeMs` expiry
 * window only affects the counting views — `approvalCount`
 * / `hasQuorum` / `approvals` — and never deletes log
 * entries; only `revoke()` removes a signer's entries),
 * never derived by calling `approvalLog()` itself, and
 * cross-checked against test/approvalLog.test.ts and
 * test/quorumExpiry.test.ts:
 * - the dispute quorum's trail is exactly two entries, in
 *   record order: arb-1 at {@link DEMO_QUORUM_APPROVAL_ATS}[0]
 *   (cast before the simulated restart) and arb-2 at
 *   {@link DEMO_QUORUM_APPROVAL_ATS}[1] (cast on the
 *   restored quorum) — the snapshot round-trip neither
 *   drops nor re-stamps a vote
 * - the expiring quorum (2-of-3, same signer ids, window
 *   {@link DEMO_APPROVAL_LOG_WINDOW_MS}) collects arb-1 at
 *   {@link DEMO_APPROVAL_LOG_FIRST_AT} and arb-2 30 s
 *   later: approvalCount 2, hasQuorum true; after the
 *   fixed clock advances to
 *   {@link DEMO_APPROVAL_LOG_CHECK_AT} (60,001 ms after
 *   the first vote — past the window — and 30,001 ms
 *   after the second), arb-1's vote no longer counts:
 *   approvalCount 1, hasQuorum false, `approvals()` is
 *   exactly [arb-2] — yet the trail still holds both
 *   entries with their original timestamps
 * Every timestamp is a fixed literal: no network, no
 * randomness, no wall clock (the expiring quorum's clock
 * is a variable the segment sets to fixed instants only).
 */
export const DEMO_DISPUTE_APPROVAL_LOG_ENTRIES: readonly ApprovalLogEntry[] = [
  { signerId: "arb-1", at: "2026-03-07T12:00:00.000Z" },
  { signerId: "arb-2", at: "2026-03-07T13:00:00.000Z" },
];
export const DEMO_APPROVAL_LOG_WINDOW_MS = 60_000;
export const DEMO_APPROVAL_LOG_FIRST_AT = "2026-03-16T09:00:00.000Z";
export const DEMO_APPROVAL_LOG_SECOND_AT = "2026-03-16T09:00:30.000Z";
export const DEMO_APPROVAL_LOG_CHECK_AT = "2026-03-16T09:01:00.001Z";
export const DEMO_APPROVAL_LOG_ENTRIES: readonly ApprovalLogEntry[] = [
  { signerId: "arb-1", at: "2026-03-16T09:00:00.000Z" },
  { signerId: "arb-2", at: "2026-03-16T09:00:30.000Z" },
];

/**
 * Quorum approval-evidence fixtures for the final closing
 * segment: a fresh quorum (2-of-3, same signer ids as the
 * dispute quorum) on a fixed clock. Hand-pinned expectations —
 * written from the documented `approve()` evidence semantics
 * in src/quorum.ts (an approval may carry an optional
 * non-empty string evidence reference, recorded verbatim on
 * the log entry and on the snapshot, never verified; an
 * approval without evidence keeps the exact legacy
 * `{signerId, at}` shape; `restoreQuorum` carries evidence
 * through a JSON round-trip unchanged; `revoke()` removes
 * all of the signer's log entries, evidence included),
 * never derived by calling `approve()` itself, and
 * cross-checked against test/quorumEvidence.test.ts:
 * - arb-1 approves at {@link DEMO_QUORUM_EVIDENCE_FIRST_AT}
 *   with evidence {@link DEMO_QUORUM_EVIDENCE_REF} and
 *   arb-2 approves at {@link DEMO_QUORUM_EVIDENCE_SECOND_AT}
 *   without evidence: approvalCount 2, hasQuorum true,
 *   approvals [arb-1, arb-2]
 * - after `snapshot()` -> JSON -> `restoreQuorum`, the
 *   trail is exactly {@link DEMO_QUORUM_EVIDENCE_LOG_BEFORE}
 *   again — evidence and timestamps unchanged
 * - arb-1 revokes on the restored quorum: approvalCount 1,
 *   hasQuorum false, approvals exactly [arb-2], and the
 *   trail keeps only arb-2's evidence-free entry
 * Every timestamp is a fixed literal: no network, no
 * randomness, no wall clock (the quorum's clock is a
 * variable the segment sets to fixed instants only).
 */
export const DEMO_QUORUM_EVIDENCE_FIRST_AT = "2026-03-16T10:00:00.000Z";
export const DEMO_QUORUM_EVIDENCE_SECOND_AT = "2026-03-16T10:01:00.000Z";
export const DEMO_QUORUM_EVIDENCE_REF = "gov-proposal-2026-031";
export const DEMO_QUORUM_EVIDENCE_LOG_BEFORE: readonly ApprovalLogEntry[] = [
  {
    signerId: "arb-1",
    at: "2026-03-16T10:00:00.000Z",
    evidence: "gov-proposal-2026-031",
  },
  { signerId: "arb-2", at: "2026-03-16T10:01:00.000Z" },
];
export const DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE: readonly ApprovalLogEntry[] =
  [{ signerId: "arb-2", at: "2026-03-16T10:01:00.000Z" }];

/**
 * Single-target delivery fixtures for the final closing
 * segment: the main escrow's already-built signed webhook
 * ({@link DEMO_WEBHOOK_EVENT_ID} / {@link DEMO_WEBHOOK_AT},
 * signed under {@link DEMO_WEBHOOK_SECRET} in the webhook
 * segment above) is delivered alone to ONE fixed endpoint.
 * Hand-pinned expectations — written from the documented
 * `deliverSettlementWebhook()` semantics in
 * src/webhooks.ts (2xx succeeds as `{status, attempts}`;
 * 5xx is retried with exponential backoff; the request
 * body is the canonical JSON of the signed payload,
 * byte-identical on every attempt, with the signature in
 * the `X-Signature` header), never derived by calling the
 * delivery itself, and cross-checked against
 * test/webhookDelivery.test.ts, whose scripted-server
 * cases pin the same retry shape (500s then a 200 succeed
 * on the next attempt, same signature and body on every
 * attempt):
 * - the scripted fake answers 500 on attempt 1 and 200
 *   on attempt 2 -> the result is exactly
 *   `{status: 200, attempts: 2}`
 * - exactly 2 requests are captured, both POSTs to
 *   {@link DEMO_SINGLE_DELIVERY_URL}, bodies byte-identical
 *   to each other and to the canonical body of the demo
 *   webhook, and the captured `X-Signature` equals the
 *   webhook's signature and verifies over the captured
 *   body under {@link DEMO_WEBHOOK_SECRET}
 * The endpoint is an example.com URL that is never really
 * fetched: the library's delivery layer calls the global
 * `fetch`, so a scripted fake is installed on `globalThis`
 * for this segment only and the original is restored
 * afterwards (the same seam the fan-out segment uses).
 * `backoffMs: 0` keeps the single retry wait at zero, so
 * no real waiting and no wall clock enter the segment.
 */
export const DEMO_SINGLE_DELIVERY_URL =
  "https://hooks.example.com/settlement-single";
export const DEMO_SINGLE_DELIVERY_SCRIPTED_STATUSES: readonly number[] = [
  500, 200,
];

/**
 * X-Event-Id header fixtures for the closing segment
 * after the single-target delivery: the transport header
 * `deliverSettlementWebhook()` carries on every attempt
 * (see src/webhooks.ts — the header value is exactly the
 * payload's `eventId`, identical on every retry, and it is
 * a transport hint only, NOT covered by the signature).
 * Hand-pinned expectations — written from those documented
 * semantics, never derived by calling the delivery itself,
 * and cross-checked against
 * test/webhookEventIdHeader.test.ts, whose loopback cases
 * pin the same shape (a 500-then-200 endpoint succeeds on
 * the retry with the same header on both attempts; a
 * fan-out carries one shared eventId, not one per
 * endpoint):
 * - the retry endpoint answers 500 on attempt 1 and 200
 *   on attempt 2 -> the result is exactly
 *   `{status: 200, attempts: 2}`, and both captured
 *   requests carry `X-Event-Id` equal to the main
 *   webhook's body eventId ({@link DEMO_WEBHOOK_EVENT_ID})
 * - the fan-out delivers the main report as ONE logical
 *   event ({@link DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID} /
 *   {@link DEMO_EVENT_ID_HEADER_FANOUT_AT}) to two
 *   loopback endpoints -> delivered 2 / failed 0, and
 *   each endpoint's captured `X-Event-Id` equals that
 *   shared body eventId (a fan-out that minted one
 *   eventId per endpoint would break receiver dedupe)
 * The endpoints are loopback paths, served by a real
 * local HTTP server on an ephemeral port: unlike the
 * scripted-fake delivery segments, this one proves the
 * header survives a genuine HTTP round-trip. The port
 * is never printed — only the paths — so the demo output
 * stays byte-identical across runs. `allowInsecureHttp`
 * is passed explicitly: loopback plaintext is a dev-only
 * opt-out, never the default.
 */
export const DEMO_EVENT_ID_HEADER_RETRY_PATH = "/settlement-event-id-retry";
export const DEMO_EVENT_ID_HEADER_RETRY_STATUSES: readonly number[] = [
  500, 200,
];
export const DEMO_EVENT_ID_HEADER_FANOUT_PATHS: readonly string[] = [
  "/settlement-event-id-a",
  "/settlement-event-id-b",
];
export const DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID =
  "evt_demo_event_id_fanout_001";
export const DEMO_EVENT_ID_HEADER_FANOUT_AT = "2026-03-08T11:00:00.000Z";
export const DEMO_EVENT_ID_HEADER_FANOUT_SECRET_A =
  "demo-event-id-fanout-secret-a";
export const DEMO_EVENT_ID_HEADER_FANOUT_SECRET_B =
  "demo-event-id-fanout-secret-b";

/**
 * Idempotency-Key header fixtures for the closing
 * segment after the timeout segment: the transport
 * header `deliverSettlementWebhook()` carries on every
 * attempt (see src/webhooks.ts — the header value is
 * exactly the payload's `eventId`, identical on every
 * retry, and it is a transport hint only, NOT covered
 * by the signature). Hand-pinned expectations —
 * written from those documented semantics, never
 * derived by calling the delivery itself, and
 * cross-checked against
 * test/webhookIdempotencyKeyHeader.test.ts, whose
 * loopback cases pin the same shape (a 500-then-200
 * endpoint succeeds on the retry with the same header
 * on both attempts; re-delivery of the same webhook
 * reuses the same key):
 * - the retry endpoint answers 500 on attempt 1 and
 *   200 on attempt 2 -> the result is exactly
 *   `{status: 200, attempts: 2}`, and both captured
 *   requests carry `Idempotency-Key` equal to the main
 *   webhook's body eventId ({@link DEMO_WEBHOOK_EVENT_ID})
 * - the same two requests also carry `X-Event-Id`
 *   equal to that same body eventId: the standard
 *   idempotency header coexists with the vendor
 *   header on one wire, both keyed to the one logical
 *   event, so a receiver deduplicating on either
 *   header sees the same key
 * The endpoint is a loopback path, served by a real
 * local HTTP server on an ephemeral port: unlike the
 * scripted-fake delivery segments, this one proves the
 * header survives a genuine HTTP round-trip. The port
 * is never printed — only the path — so the demo
 * output stays byte-identical across runs.
 * `allowInsecureHttp` is passed explicitly: loopback
 * plaintext is a dev-only opt-out, never the default.
 */
export const DEMO_IDEMPOTENCY_HEADER_RETRY_PATH =
  "/settlement-idempotency-retry";
export const DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES: readonly number[] = [
  500, 200,
];

/**
 * 429 Retry-After delivery fixtures for the closing
 * segment after the single-target delivery: the main
 * escrow's already-built signed webhook is delivered
 * alone once more, to ONE fixed endpoint whose scripted
 * fake answers 429 — carrying the pinned
 * {@link DEMO_RETRY_AFTER_DELIVERY_HINT} header — on
 * attempt 1 and 200 on attempt 2. Hand-pinned
 * expectations — written from the documented
 * `deliverSettlementWebhook()` semantics in
 * src/webhooks.ts (a 429 is retried; `retryDelayMs`
 * parses the `Retry-After` hint through
 * `parseRetryAfter` and clamps it with `Math.min` to
 * `maxRetryDelayMs` before `sleepAbortable` waits;
 * delay-seconds "120" parses to 120,000 ms), never
 * derived by calling the delivery itself, and
 * cross-checked against test/maxRetryDelay.test.ts and
 * test/webhookDelivery.test.ts, which pin the same
 * clamp and the same 429-then-200 retry shape:
 * - the result is exactly `{status: 200, attempts: 2}`
 * - `parseRetryAfter(DEMO_RETRY_AFTER_DELIVERY_HINT)`
 *   is exactly 120,000 — the hint is genuinely parsed
 *   before it is clamped
 * - exactly 2 requests are captured, both POSTs to
 *   {@link DEMO_RETRY_AFTER_DELIVERY_URL}, bodies
 *   byte-identical to each other and to the canonical
 *   body of the demo webhook, and the captured
 *   `X-Signature` equals the webhook's signature and
 *   verifies over the captured body under
 *   {@link DEMO_WEBHOOK_SECRET}
 * The endpoint is an example.com URL that is never
 * really fetched (scripted fake on `globalThis` for
 * this segment only, the original restored afterwards,
 * the same seam the single-target segment uses).
 * `maxRetryDelayMs: 0` clamps the parsed 120,000 ms
 * hint to a zero wait — the hint is still parsed and
 * applied, the retry just fires immediately — so no
 * real waiting and no wall clock enter the segment.
 */
export const DEMO_RETRY_AFTER_DELIVERY_URL =
  "https://hooks.example.com/settlement-retry-after";
export const DEMO_RETRY_AFTER_DELIVERY_HINT = "120";
export const DEMO_RETRY_AFTER_DELIVERY_HINT_MS = 120_000;
export const DEMO_RETRY_AFTER_DELIVERY_SCRIPTED_STATUSES: readonly number[] =
  [429, 200];

/**
 * Recorded-sleep delivery fixtures for the closing
 * segment after the 429 Retry-After delivery: the main
 * escrow's already-built signed webhook is delivered
 * alone once more, to ONE fixed endpoint whose scripted
 * fake answers 429 — carrying the pinned
 * {@link DEMO_RECORDED_SLEEP_RETRY_AFTER} header — on
 * attempt 1 and 200 on attempt 2, with a recording
 * `sleepImpl` injected so the retry wait is observed
 * rather than waited. Hand-pinned expectations —
 * written from the documented
 * `deliverSettlementWebhook()` semantics in
 * src/webhooks.ts (a 429 is retried; `retryDelayMs`
 * parses the `Retry-After` hint through
 * `parseRetryAfter` and clamps it with `Math.min` to
 * `maxRetryDelayMs` before the sleep — injected or
 * default — waits; delay-seconds "30" parses to
 * 30,000 ms), never derived by calling the delivery
 * itself, and cross-checked against
 * test/deliverSettlementWebhookSleepImpl.test.ts, which
 * pins the same clamp through a recording sleep:
 * - the result is exactly `{status: 200, attempts: 2}`
 * - the recording sleep receives exactly `[5000]` —
 *   the parsed 30,000 ms hint clamped to
 *   `maxRetryDelayMs: 5000`; the exponential backoff
 *   (`backoffMs: 100`) never runs
 * - exactly 2 requests are captured, both POSTs to
 *   {@link DEMO_RECORDED_SLEEP_DELIVERY_URL}, bodies
 *   byte-identical to each other and to the canonical
 *   body of the demo webhook, and the captured
 *   `X-Signature` equals the webhook's signature and
 *   verifies over the captured body under
 *   {@link DEMO_WEBHOOK_SECRET}
 * The endpoint is an example.com URL that is never
 * really fetched (scripted fake on `globalThis` for
 * this segment only, the original restored afterwards,
 * the same seam the 429 segment uses).
 */
export const DEMO_RECORDED_SLEEP_DELIVERY_URL =
  "https://hooks.example.com/settlement-recorded-sleep";
export const DEMO_RECORDED_SLEEP_RETRY_AFTER = "30";
export const DEMO_RECORDED_SLEEP_RETRY_AFTER_MS = 30_000;
export const DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS = 5_000;
export const DEMO_RECORDED_SLEEP_BACKOFF_MS = 100;
export const DEMO_RECORDED_SLEEP_SCRIPTED_STATUSES: readonly number[] = [
  429, 200,
];

/**
 * Dedupe snapshot-persistence fixtures for the final
 * closing segment: a fresh `SettlementEventDedupe` on a
 * fixed clock (starting at {@link DEMO_DEDUPE_START_MS},
 * the webhook's own `at`, under the same 1-hour TTL the
 * receiver-dedupe segment above uses) records two fixed
 * eventIds, is snapshotted, and is restored after a JSON
 * text round-trip — the receiver-restart path.
 * Hand-pinned expectations — written from the documented
 * `exportSnapshot()` / `restore()` semantics in
 * src/webhooks.ts (the snapshot is `{v: 1, entries}` with
 * only the entries still live at export time, in record
 * order, carrying their original first-seen timestamps;
 * a restored store starts its observability counters at
 * zero; an unsupported version is rejected instead of
 * guessed), never derived by calling the snapshot pair
 * itself, and cross-checked against
 * test/settlementEventDedupeSnapshot.test.ts, whose cases
 * pin the same shapes (exported entries verbatim, ids
 * still duplicate after restore, counters zeroed, the
 * `unsupported snapshot version 2` rejection):
 * - each fixed id's first `checkAndRecord` is `false`
 *   (new event) and its immediate second is `true`
 *   (duplicate)
 * - `exportSnapshot()` is exactly
 *   `{v: 1, entries: [[id1, START], [id2, START]]}`
 * - the restored store's `stats()` read immediately
 *   after restore is exactly
 *   `{size: 2, hits: 0, misses: 0, evictions: 0}`
 * - on the restored store both fixed ids read `true`
 *   (duplicate) and the unseen id reads `false` (new)
 * - a detached copy of the snapshot with `v` rewritten
 *   to 2 throws exactly
 *   {@link DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR}, and the
 *   original snapshot object still reads `v: 1`
 * The clock never advances inside the segment, so every
 * recorded id stays inside its TTL for the whole segment
 * and no wall clock, randomness, or network enters it.
 */
export const DEMO_DEDUPE_SNAPSHOT_EVENT_IDS = [
  "evt_demo_dedupe_001",
  "evt_demo_dedupe_002",
] as const;
export const DEMO_DEDUPE_SNAPSHOT_UNSEEN_EVENT_ID = "evt_demo_dedupe_003";
export const DEMO_DEDUPE_SNAPSHOT_START_MS = DEMO_DEDUPE_START_MS;
export const DEMO_DEDUPE_SNAPSHOT_ENTRIES: ReadonlyArray<
  readonly [string, number]
> = [
  [DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[0], DEMO_DEDUPE_SNAPSHOT_START_MS],
  [DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[1], DEMO_DEDUPE_SNAPSHOT_START_MS],
];
export const DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR =
  "SettlementEventDedupe: invalid snapshot: unsupported snapshot version 2 (expected 1)";

/**
 * Dedupe clear fixtures for the segment after the dedupe
 * snapshot segment: a fresh `SettlementEventDedupe` on a
 * fixed clock (starting at {@link DEMO_DEDUPE_START_MS},
 * the webhook's own `at`, under the same 1-hour TTL the
 * receiver-dedupe segment above uses) records one fixed
 * eventId twice, is reset with `clear()`, and records the
 * same id once more — the explicit window-reset path a
 * receiver uses at key rotation, in test isolation, or at
 * a window reset.
 * Hand-pinned expectations — written from the documented
 * `clear()` semantics in src/webhooks.ts (drop all tracked
 * ids and reset the observability counters to zero),
 * never derived by calling `clear()` itself, and
 * cross-checked against test/settlementEventDedupe.test.ts,
 * whose clear case pins the same shape (record, duplicate,
 * clear to size 0 with zeroed stats, the same id new again):
 * - the fixed id's first `checkAndRecord` is `false`
 *   (new event) and its immediate second is `true`
 *   (duplicate); stats before the clear are exactly
 *   `{size: 1, hits: 1, misses: 1, evictions: 0}`
 * - immediately after `clear()` the size is 0 and stats
 *   are exactly `{size: 0, hits: 0, misses: 0, evictions: 0}`
 * - the same id's `checkAndRecord` after the clear is
 *   `false` (new event again, re-recorded) and stats after
 *   it are exactly `{size: 1, hits: 0, misses: 1, evictions: 0}`
 * The clock never advances inside the segment, so the
 * recorded id stays inside its TTL for the whole segment
 * and no wall clock, randomness, or network enters it.
 */
export const DEMO_DEDUPE_CLEAR_EVENT_ID = "evt_demo_dedupe_clear_001";
export const DEMO_DEDUPE_CLEAR_START_MS = DEMO_DEDUPE_START_MS;

/**
 * Dedupe capacity-eviction fixtures for the segment after
 * the dedupe clear segment: a `SettlementEventDedupe` on a
 * fixed clock (starting at {@link DEMO_DEDUPE_START_MS},
 * the webhook's own `at`, under the same 1-hour TTL the
 * receiver-dedupe segments above use) is built with a tiny
 * `maxEntries: 3`, recording four fixed eventIds: the
 * fourth record forces the LRU eviction of the oldest
 * entry, and the evicted id then counts as a new event
 * when seen again. A `maxEntries: 0` construction is
 * rejected with the pinned configuration error.
 * Hand-pinned expectations — written from the documented
 * `checkAndRecord` / `prune` / constructor semantics in
 * src/webhooks.ts (LRU eviction of the least-recently-seen
 * id when the store is at capacity, evictions counted in
 * `stats().evictions`, non-positive maxEntries rejected at
 * construction), never derived by calling the dedupe
 * itself, and cross-checked against
 * test/settlementEventDedupe.test.ts, whose capacity case
 * pins the same shape (full store, oldest evicted, evicted
 * id new again, invalid maxEntries rejected):
 * - the four fixed ids' first `checkAndRecord` verdicts
 *   are all `false` (new events); an immediate re-record
 *   of the first id before the store fills is `true`
 *   (duplicate, and its LRU recency is refreshed)
 * - the full call order is
 *   `[false, true, false, false, false, false]` —
 *   the fifth call (fourth distinct id) evicts the
 *   oldest id, the sixth call re-records the evicted id
 *   and is a new event (`false`), evicting the next
 *   oldest
 * - `stats()` after the fifth call is exactly
 *   `{size: 3, hits: 1, misses: 4, evictions: 1}`;
 *   after the sixth call exactly
 *   `{size: 3, hits: 1, misses: 5, evictions: 2}`
 * - `new SettlementEventDedupe({ maxEntries: 0 })`
 *   throws exactly
 *   {@link DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR}
 * The clock never advances inside the segment, so every
 * id stays inside its TTL and the evictions shown are
 * capacity evictions only — no TTL expiry, no wall clock,
 * no randomness, no network.
 */
export const DEMO_DEDUPE_CAPACITY_MAX_ENTRIES = 3;
export const DEMO_DEDUPE_CAPACITY_EVENT_IDS = [
  "evt_demo_dedupe_cap_001",
  "evt_demo_dedupe_cap_002",
  "evt_demo_dedupe_cap_003",
  "evt_demo_dedupe_cap_004",
] as const;
export const DEMO_DEDUPE_CAPACITY_START_MS = DEMO_DEDUPE_START_MS;
export const DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR =
  "SettlementEventDedupe: maxEntries must be a positive integer";

/**
 * Fee-breakdown fixtures for the `adjustedBaseFee` demo segment: the
 * portfolio golden vector's pinned intermediate (`round2(600 × 1) =
 * 600`, deposit 10630) plus a fractional-multiplier vector whose raw
 * product 599.99 × 1.25 = 749.9875 exercises the `round2` rounding on
 * the intermediate. Hand-pinned expectations — written from the
 * documented formula in src/feeCalculator.ts:
 *   adjustedBaseFee = round2(baseFee × complexityMultiplier)
 *   deposit = round2(creatorPool + adjustedBaseFee − loyaltyDiscount + oracleFee)
 * The demo itself asserts every field below, outside the printing.
 */
export const DEMO_FEE_GOLDEN_ADJUSTED_BASE_FEE = 600;
export const DEMO_FEE_GOLDEN_DEPOSIT = 10630;
export const DEMO_FEE_FRACTIONAL_INPUTS: FeeInputs = {
  creatorPool: 10000,
  baseFee: 599.99,
  complexityMultiplier: 1.25,
  loyaltyDiscount: 30,
  oracleFee: 60,
};
export const DEMO_FEE_FRACTIONAL_ADJUSTED_BASE_FEE = 749.99;
export const DEMO_FEE_FRACTIONAL_DEPOSIT = 10779.99;

/**
 * Integer-cents fixtures for the same two fee vectors: the golden
 * vector restated in whole cents (pool 1,000,000¢, base 60,000¢,
 * loyalty 3,000¢, oracle 6,000¢ — the dollar vector ×100) and the
 * fractional vector restated the same way (base 59,999¢ = $599.99).
 * Hand-pinned expectations — written from the documented formula in
 * src/feeCalculator.ts:
 *   adjustedBaseFeeCents = round(baseFeeCents × complexityMultiplier)
 *   depositCents = creatorPoolCents + adjustedBaseFeeCents − loyaltyDiscountCents + oracleFeeCents
 * The cents path must agree with the dollar path to the cent on both
 * vectors (golden 1,063,000¢ = $10,630 × 100; fractional 1,077,999¢ =
 * $10,779.99 × 100), and the fractional vector exercises the single
 * rounding in cents too (59,999 × 1.25 = 74,998.75 → 74,999). The
 * demo itself asserts every field below, outside the printing.
 */
export const DEMO_FEE_CENTS_INPUTS: FeeInputsCents = {
  creatorPoolCents: 1000000,
  baseFeeCents: 60000,
  complexityMultiplier: 1.0,
  loyaltyDiscountCents: 3000,
  oracleFeeCents: 6000,
};
export const DEMO_FEE_CENTS_ADJUSTED_BASE_FEE = 60000;
export const DEMO_FEE_CENTS_DEPOSIT = 1063000;
export const DEMO_FEE_FRACTIONAL_CENTS_INPUTS: FeeInputsCents = {
  creatorPoolCents: 1000000,
  baseFeeCents: 59999,
  complexityMultiplier: 1.25,
  loyaltyDiscountCents: 3000,
  oracleFeeCents: 6000,
};
export const DEMO_FEE_FRACTIONAL_CENTS_ADJUSTED_BASE_FEE = 74999;
export const DEMO_FEE_FRACTIONAL_CENTS_DEPOSIT = 1077999;

/**
 * Cap fixtures for the integer-cents segment's closing check: the
 * cents deposit ($10,630) does not fit under a 10,000 cap, so a FUND
 * of the cents-derived dollars on a fresh maxDeposit-10000 escrow is
 * refused with the pinned error and leaves zero history residue.
 * Hand-pinned from the documented deposit-cap wording in
 * src/stateMachine.ts (locked 0 at the first FUND).
 */
export const DEMO_FEE_CENTS_CAP_ESCROW_ID = "demo-fee-cents-cap";
export const DEMO_FEE_CENTS_CAP_MAX = 10000;
export const DEMO_FEE_CENTS_CAP_FUND_AT = "2026-03-11T09:00:00.000Z";
export const DEMO_FEE_CENTS_CAP_OVERFUND_ERROR =
  "deposit cap exceeded: locked 0 + new funding 10630 would exceed maxDeposit 10000";

/**
 * Subscribe onError fixtures for the final closing segment:
 * one branch escrow carrying a single pinned throwing
 * listener with a collecting `onError`, plus a probe escrow
 * whose `onError` itself throws. Hand-pinned expectations —
 * written from the documented `subscribe()` semantics in
 * src/stateMachine.ts (a listener's throw is caught and
 * swallowed so dispatch and the audit trail are never
 * broken; `subscribe(listener, { onError })` routes each
 * caught error to `onError` with the dispatch context
 * `{event, from, to}`; a throwing `onError` is swallowed
 * as well; a non-function `onError` is rejected at
 * subscribe time), never derived by calling `subscribe()`
 * itself, and cross-checked against test/subscribe.test.ts,
 * whose onError case pins the same shapes (the caught error
 * object reaches `onError` with context
 * `{event: "FUND", from: "CREATED", to: "FUNDED"}`, a
 * throwing `onError` still lets dispatch complete, and
 * `onError: "x"` throws the invalid-subscribe error):
 * - the three fixed dispatches FUND (CREATED -> FUNDED),
 *   SUBMIT_MILESTONE (FUNDED -> MILESTONE_SUBMITTED) and
 *   VERIFY_PASS (MILESTONE_SUBMITTED -> VERIFIED) all
 *   succeed — the escrow ends VERIFIED with 3 history
 *   entries — and `onError` receives exactly 3 reports,
 *   each carrying the pinned listener error message and
 *   the context of its dispatch, in dispatch order
 * - the probe escrow's FUND dispatch still returns FUNDED
 *   (1 history entry) even though its `onError` throws
 * - subscribing with `onError: "x"` on the branch escrow
 *   throws exactly {@link DEMO_ONERROR_INVALID_ERROR} and
 *   registers nothing (`listenerCount` stays 1)
 * Every timestamp is a fixed literal: no network, no
 * randomness, no wall clock.
 */
export const DEMO_ONERROR_ESCROW_ID = "DEMO-ESC-014";
export const DEMO_ONERROR_PROBE_ESCROW_ID = "DEMO-ESC-015";
export const DEMO_ONERROR_FUND_AT = "2026-03-13T09:00:00.000Z";
export const DEMO_ONERROR_SUBMIT_AT = "2026-03-13T10:00:00.000Z";
export const DEMO_ONERROR_VERIFY_AT = "2026-03-13T11:00:00.000Z";
export const DEMO_ONERROR_VERIFY_EVIDENCE = "demo-oracle-attestation-014";
export const DEMO_ONERROR_LISTENER_ERROR = "demo fan-out consumer blew up";
export const DEMO_ONERROR_EXPECTED_REPORTS: ReadonlyArray<{
  message: string;
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
}> = [
  {
    message: DEMO_ONERROR_LISTENER_ERROR,
    event: "FUND",
    from: "CREATED",
    to: "FUNDED",
  },
  {
    message: DEMO_ONERROR_LISTENER_ERROR,
    event: "SUBMIT_MILESTONE",
    from: "FUNDED",
    to: "MILESTONE_SUBMITTED",
  },
  {
    message: DEMO_ONERROR_LISTENER_ERROR,
    event: "VERIFY_PASS",
    from: "MILESTONE_SUBMITTED",
    to: "VERIFIED",
  },
];
export const DEMO_ONERROR_INVALID_ERROR =
  "invalid subscribe: onError must be a function, got string";

/**
 * Quorum revoke fixtures for the final closing segment: a
 * fresh quorum (2-of-3, same signer ids as the dispute
 * quorum) on a fixed clock. Hand-pinned expectations —
 * written from the documented `revoke()` semantics in
 * src/quorum.ts (revoking removes all of the signer's log
 * entries; re-approving appends a fresh entry, so the
 * re-voter sorts last in `approvals()`; unknown signers
 * and signers that have not approved throw), never derived
 * by calling `revoke()` itself, and cross-checked against
 * test/revoke.test.ts:
 * - arb-1 approves at {@link DEMO_REVOKE_FIRST_AT} and
 *   arb-2 at {@link DEMO_REVOKE_SECOND_AT}: approvalCount
 *   2, hasQuorum true, approvals [arb-1, arb-2]
 * - arb-1 revokes: approvalCount 1, hasQuorum false,
 *   approvals exactly [arb-2], and the audit trail keeps
 *   only arb-2's entry
 * - arb-1 re-approves at {@link DEMO_REVOKE_REAPPROVE_AT}:
 *   approvalCount 2, hasQuorum true, approvals exactly
 *   [arb-2, arb-1] — the re-voter is last
 * - revoking {@link DEMO_REVOKE_UNKNOWN_SIGNER} throws
 *   exactly {@link DEMO_REVOKE_UNKNOWN_ERROR}, and
 *   revoking arb-3 (a signer that never approved) throws
 *   exactly {@link DEMO_REVOKE_NOT_APPROVED_ERROR}; both
 *   failed revokes leave the quorum untouched
 * Every timestamp is a fixed literal: no network, no
 * randomness, no wall clock (the quorum's clock is a
 * variable the segment sets to fixed instants only).
 */
export const DEMO_REVOKE_FIRST_AT = "2026-03-17T09:00:00.000Z";
export const DEMO_REVOKE_SECOND_AT = "2026-03-17T09:01:00.000Z";
export const DEMO_REVOKE_REAPPROVE_AT = "2026-03-17T09:02:00.000Z";
export const DEMO_REVOKE_UNKNOWN_SIGNER = "mallory";
export const DEMO_REVOKE_UNKNOWN_ERROR =
  'unknown quorum signer: "mallory"';
export const DEMO_REVOKE_NOT_APPROVED_ERROR =
  'cannot revoke: signer "arb-3" has not approved';
export const DEMO_REVOKE_LOG_AFTER_REVOKE: readonly ApprovalLogEntry[] = [
  { signerId: "arb-2", at: "2026-03-17T09:01:00.000Z" },
];
export const DEMO_REVOKE_LOG_FINAL: readonly ApprovalLogEntry[] = [
  { signerId: "arb-2", at: "2026-03-17T09:01:00.000Z" },
  { signerId: "arb-1", at: "2026-03-17T09:02:00.000Z" },
];

/**
 * Webhook AbortSignal fixtures for the final closing
 * segment: the main escrow's signed webhook is delivered
 * twice more against scripted fake `fetch` seams, each
 * time with a caller-owned `AbortSignal` (the
 * `DeliverWebhookOptions.signal` of feat #112). Hand-pinned
 * expectations — written from the documented
 * `deliverSettlementWebhook()` abort semantics in
 * src/webhooks.ts (a pre-aborted signal throws
 * `webhook delivery aborted` before any request; an abort
 * during the backoff sleep rejects the pending sleep with
 * the same error and no further attempt fires), never
 * derived by calling the delivery itself, and
 * cross-checked against test/webhookAbortSignal.test.ts,
 * which pins the same two shapes:
 * - pre-aborted: the delivery throws exactly
 *   {@link DEMO_ABORT_ERROR} and the counting fake fetch
 *   is called exactly 0 times (zero attempts)
 * - abort during backoff: the fake answers 500 on the
 *   first attempt and schedules the abort for the next
 *   macrotask; the delivery rejects with exactly
 *   {@link DEMO_ABORT_ERROR} and the fake fetch is called
 *   exactly 1 time — the pinned
 *   {@link DEMO_ABORT_BACKOFF_MS} wait never elapses and
 *   no second attempt fires
 * Both endpoints are example.com URLs that are never
 * really fetched (scripted fakes on `globalThis` for this
 * segment only, the original restored afterwards). The
 * abort in the second shape is scheduled with a zero-ms
 * timer from inside the fake fetch: the delivery registers
 * its abort listener on the backoff sleep synchronously
 * after the response settles (microtasks run before
 * timers), so the abort lands inside the pending sleep
 * deterministically — zero real waiting, zero network,
 * zero randomness, no wall clock.
 */
export const DEMO_ABORT_PRE_URL =
  "https://hooks.example.com/settlement-abort-pre";
export const DEMO_ABORT_BACKOFF_URL =
  "https://hooks.example.com/settlement-abort-backoff";
export const DEMO_ABORT_ERROR = "webhook delivery aborted";
export const DEMO_ABORT_BACKOFF_MS = 60_000;

/**
 * Optimistic-concurrency fixtures for the final closing
 * segment: a fresh branch escrow driven through three
 * fixed-timestamp dispatches while the `expectedSeq`
 * guard of `DispatchOptions` (src/stateMachine.ts) is
 * exercised in every shape. Hand-pinned expectations —
 * written from the documented guard semantics there
 * (`expectedSeq` asserts the current history length,
 * which is also the last entry's `seq`, `0` for an empty
 * history; the guard is checked before every other
 * dispatch validation, so a mismatch changes nothing —
 * no state move, no history entry), never derived by
 * calling the guarded dispatch itself, and
 * cross-checked against test/expectedSeq.test.ts, which
 * pins the same shapes:
 * - FUND with `expectedSeq: 0` on the empty history
 *   succeeds: state FUNDED, seq 0 -> 1 (exactly +1)
 * - SUBMIT_MILESTONE with `expectedSeq: 1` succeeds:
 *   state MILESTONE_SUBMITTED, seq 1 -> 2
 * - VERIFY_PASS retried with the now-stale
 *   `expectedSeq: 1` (a second writer still holding the
 *   seq-1 snapshot) throws exactly
 *   {@link DEMO_EXPECTED_SEQ_STALE_ERROR} and leaves
 *   state (MILESTONE_SUBMITTED) and history (2 entries)
 *   untouched
 * - VERIFY_PASS with `expectedSeq: -1` throws exactly
 *   {@link DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR}
 *   and with `expectedSeq: 1.5` exactly
 *   {@link DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR} —
 *   a non-negative-integer caller configuration error,
 *   checked before the transition itself
 * - VERIFY_PASS with NO `expectedSeq` then succeeds:
 *   state VERIFIED, seq 2 -> 3 — omitting the guard
 *   preserves the exact pre-guard behavior
 * Fixed escrow id, fixed amount (the golden deposit),
 * fixed timestamps: no network, no randomness, no
 * wall clock.
 */
export const DEMO_EXPECTED_SEQ_ESCROW_ID = "DEMO-ESC-016";
export const DEMO_EXPECTED_SEQ_FUND_AT = "2026-03-18T09:00:00.000Z";
export const DEMO_EXPECTED_SEQ_SUBMIT_AT = "2026-03-18T10:00:00.000Z";
export const DEMO_EXPECTED_SEQ_VERIFY_AT = "2026-03-18T11:00:00.000Z";
export const DEMO_EXPECTED_SEQ_VERIFY_EVIDENCE =
  "demo-oracle-attestation-016";
export const DEMO_EXPECTED_SEQ_STALE_ERROR =
  "dispatch conflict: expected seq 1 but escrow is at seq 2";
export const DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR =
  "invalid dispatch options: expectedSeq must be a non-negative integer, got -1";
export const DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR =
  "invalid dispatch options: expectedSeq must be a non-negative integer, got 1.5";

/**
 * Verify-evidence fixtures for the final closing segment:
 * two fresh branch escrows driven on fixed timestamps
 * while the `requireVerifyEvidence` gate of
 * `EscrowOptions` (src/stateMachine.ts) is exercised in
 * every shape. Hand-pinned expectations — written from
 * the documented gate semantics there (with the flag on,
 * a VERIFY_PASS dispatch without a non-empty `evidence`
 * reference throws the pinned error BEFORE anything is
 * appended; with evidence it proceeds and the reference
 * is recorded verbatim on the audit entry; the library
 * records the caller's claim and does NOT verify the
 * oracle signature, zk proof, or TEE attestation behind
 * it), never derived by calling the gated dispatch
 * itself, and cross-checked against
 * test/verifyEvidence.test.ts, which pins the same
 * shapes:
 * - DEMO-ESC-017 (flag on): FUND + SUBMIT_MILESTONE on
 *   fixed timestamps reach MILESTONE_SUBMITTED (2
 *   entries)
 * - VERIFY_PASS with NO evidence throws exactly
 *   {@link DEMO_VERIFY_EVIDENCE_ERROR} and leaves state
 *   (MILESTONE_SUBMITTED) and history (2 entries)
 *   untouched
 * - VERIFY_PASS with evidence
 *   {@link DEMO_VERIFY_EVIDENCE_REF} then succeeds:
 *   state VERIFIED, and the last audit entry carries
 *   the reference verbatim
 * - DEMO-ESC-018 (flag off, the default): the same
 *   chain with an evidence-free VERIFY_PASS succeeds —
 *   omitting the flag preserves the exact pre-gate
 *   behavior, and its VERIFY_PASS entry carries no
 *   evidence field
 * Fixed escrow ids, fixed amount (the golden deposit),
 * fixed timestamps: no network, no randomness, no
 * wall clock.
 */
export const DEMO_VERIFY_EVIDENCE_ESCROW_ID = "DEMO-ESC-017";
export const DEMO_VERIFY_EVIDENCE_DEFAULT_ESCROW_ID = "DEMO-ESC-018";
export const DEMO_VERIFY_EVIDENCE_FUND_AT = "2026-03-19T09:00:00.000Z";
export const DEMO_VERIFY_EVIDENCE_SUBMIT_AT = "2026-03-19T10:00:00.000Z";
export const DEMO_VERIFY_EVIDENCE_VERIFY_AT = "2026-03-19T11:00:00.000Z";
export const DEMO_VERIFY_EVIDENCE_REF = "demo-oracle-attestation-017";
export const DEMO_VERIFY_EVIDENCE_ERROR =
  'verify evidence required: dispatch("VERIFY_PASS") requires a non-empty evidence reference when requireVerifyEvidence is enabled';

/**
 * Settlement/refund-reference gate fixtures for the
 * final closing segment: four fresh branch escrows
 * driven on fixed timestamps while the
 * `requireSettlementRef` / `requireRefundRef` gates
 * of `EscrowOptions` (src/stateMachine.ts) are
 * exercised in every shape. Hand-pinned expectations
 * — written from the documented gate semantics there
 * (with the flag on, a RELEASE without a non-empty
 * `settlementRef` throws the pinned error BEFORE
 * anything is appended, and an ARBITRATE_REFUND
 * without a non-empty `refundRef` throws its pinned
 * error the same way; with the reference each
 * proceeds and the reference is recorded verbatim on
 * the audit entry; both flags ARE part of the
 * `toJSON()` snapshot, so a restored escrow keeps
 * enforcing its gate; the library records the
 * caller's reference and does NOT verify the external
 * transfer or refund behind it), never derived by
 * calling the gated dispatch itself, and
 * cross-checked against
 * test/requireSettlementRef.test.ts and
 * test/requireRefundRef.test.ts, which pin the same
 * shapes:
 * - DEMO-ESC-041 (settlement gate on): FUND +
 *   SUBMIT_MILESTONE + VERIFY_PASS on fixed
 *   timestamps reach VERIFIED (3 entries)
 * - RELEASE with NO settlementRef throws exactly
 *   {@link DEMO_SETTLEMENT_REF_GATE_ERROR} and leaves
 *   state (VERIFIED) and history (3 entries)
 *   untouched
 * - a `fromJSON(toJSON())` restore of that VERIFIED
 *   escrow throws the same error on a reference-free
 *   RELEASE, then releases with
 *   {@link DEMO_SETTLEMENT_REF_GATE_REF} to RELEASED
 *   with the reference recorded verbatim
 * - the original escrow then releases with the same
 *   reference to RELEASED, recorded verbatim
 * - DEMO-ESC-042 (flag off, the default): the same
 *   chain with a reference-free RELEASE succeeds —
 *   omitting the flag preserves the exact pre-gate
 *   behavior, and its RELEASE entry carries no
 *   settlementRef field
 * - DEMO-ESC-043 (refund gate on): FUND + DISPUTE on
 *   fixed timestamps reach DISPUTED (2 entries)
 * - ARBITRATE_REFUND with NO refundRef throws exactly
 *   {@link DEMO_REFUND_REF_GATE_ERROR} and leaves
 *   state (DISPUTED) and history (2 entries)
 *   untouched
 * - a `fromJSON(toJSON())` restore of that DISPUTED
 *   escrow throws the same error on a reference-free
 *   ARBITRATE_REFUND, then refunds with
 *   {@link DEMO_REFUND_REF_GATE_REF} to REFUNDED with
 *   the reference recorded verbatim
 * - the original escrow then refunds with the same
 *   reference to REFUNDED, recorded verbatim
 * - DEMO-ESC-044 (flag off, the default): the same
 *   dispute chain with a reference-free
 *   ARBITRATE_REFUND succeeds — omitting the flag
 *   preserves the exact pre-gate behavior, and its
 *   ARBITRATE_REFUND entry carries no refundRef field
 * Fixed escrow ids, fixed amount (the golden deposit),
 * fixed timestamps: no network, no randomness, no
 * wall clock.
 */
export const DEMO_SETTLEMENT_REF_GATE_ESCROW_ID = "DEMO-ESC-041";
export const DEMO_SETTLEMENT_REF_GATE_DEFAULT_ESCROW_ID = "DEMO-ESC-042";
export const DEMO_REFUND_REF_GATE_ESCROW_ID = "DEMO-ESC-043";
export const DEMO_REFUND_REF_GATE_DEFAULT_ESCROW_ID = "DEMO-ESC-044";
export const DEMO_SETTLEMENT_REF_GATE_FUND_AT = "2026-03-22T09:00:00.000Z";
export const DEMO_SETTLEMENT_REF_GATE_SUBMIT_AT = "2026-03-22T10:00:00.000Z";
export const DEMO_SETTLEMENT_REF_GATE_VERIFY_AT = "2026-03-22T11:00:00.000Z";
export const DEMO_SETTLEMENT_REF_GATE_RELEASE_AT = "2026-03-22T11:01:00.000Z";
export const DEMO_REFUND_REF_GATE_FUND_AT = "2026-03-22T09:00:00.000Z";
export const DEMO_REFUND_REF_GATE_DISPUTE_AT = "2026-03-22T10:00:00.000Z";
export const DEMO_REFUND_REF_GATE_REFUND_AT = "2026-03-22T11:00:00.000Z";
export const DEMO_SETTLEMENT_REF_GATE_REF = "wire-2026-03-22-041";
export const DEMO_REFUND_REF_GATE_REF = "rfnd-2026-03-22-043";
export const DEMO_SETTLEMENT_REF_GATE_VERIFY_EVIDENCE =
  "demo-oracle-attestation-041";
export const DEMO_SETTLEMENT_REF_GATE_ERROR =
  "settlement reference required: RELEASE must carry a non-empty settlementRef when requireSettlementRef is enabled";
export const DEMO_REFUND_REF_GATE_ERROR =
  "refund reference required: ARBITRATE_REFUND must carry a non-empty refundRef when requireRefundRef is enabled";

/**
 * Keyed audit-chain fixtures for the final closing segment:
 * one fresh branch escrow driven on fixed timestamps while
 * the keyed (HMAC) mode of the audit hash chain —
 * `EscrowOptions.auditKey` (src/stateMachine.ts) — is
 * exercised in every shape. Hand-pinned expectations —
 * written from the documented keyed-mode semantics there
 * (with a key set, every entry's `hash` is HMAC-SHA256
 * over the canonical entry plus its `prevHash`;
 * `verifyHistoryChain(history, key)` recomputes every
 * link under that key; the two modes are fail-closed
 * against each other — a keyed chain verifies neither
 * without its key nor under a wrong key, exactly as
 * test/keyedHashChain.test.ts pins), never derived by
 * calling the verifier itself:
 * - DEMO-ESC-019 (auditKey set): FUND +
 *   SUBMIT_MILESTONE + VERIFY_PASS + RELEASE on fixed
 *   timestamps reach RELEASED (4 entries, genesis-linked
 *   to GENESIS_PREV_HASH, every successor's `prevHash`
 *   equal to its predecessor's `hash`)
 * - `verifyHistoryChain(history, DEMO_AUDIT_KEY)` is
 *   `true` — the correct key recomputes every link
 * - `verifyHistoryChain(history, DEMO_AUDIT_WRONG_KEY)`
 *   is `false` — a wrong key recomputes nothing
 * - `verifyHistoryChain(history)` with NO key is
 *   `false` — a keyed chain never verifies keylessly
 * - a detached copy whose middle (SUBMIT_MILESTONE)
 *   entry's note is rewritten to
 *   {@link DEMO_AUDIT_KEY_TAMPERED_NOTE} verifies
 *   `false` even under the correct key, and the
 *   escrow's own history still verifies afterwards
 * Both keys carry the same placeholder status as
 * {@link DEMO_WEBHOOK_SECRET}: printed in the source,
 * NOT real credentials. Fixed escrow id, fixed amount
 * (the golden deposit), fixed timestamps: no network,
 * no randomness, no wall clock.
 */
export const DEMO_AUDIT_KEY_ESCROW_ID = "DEMO-ESC-019";
export const DEMO_AUDIT_KEY = "demo-audit-key-019-not-a-real-secret";
export const DEMO_AUDIT_WRONG_KEY = "demo-audit-key-wrong-not-a-real-secret";
export const DEMO_AUDIT_KEY_FUND_AT = "2026-03-20T09:00:00.000Z";
export const DEMO_AUDIT_KEY_SUBMIT_AT = "2026-03-20T10:00:00.000Z";
export const DEMO_AUDIT_KEY_VERIFY_AT = "2026-03-20T11:00:00.000Z";
export const DEMO_AUDIT_KEY_RELEASE_AT = "2026-03-20T11:01:00.000Z";
export const DEMO_AUDIT_KEY_VERIFY_EVIDENCE = "demo-oracle-attestation-019";
export const DEMO_AUDIT_KEY_SUBMIT_NOTE =
  "Deliverable URLs + IPFS metadata hash";
export const DEMO_AUDIT_KEY_TAMPERED_NOTE =
  "Deliverable URLs + IPFS metadata hash (rewritten)";

/**
 * Keyed-batch fixtures for the batch-over-keyed-chains
 * section that follows the keyed audit chain section:
 * two fresh branch escrows that walk the same
 * FUND -> SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE
 * lifecycle as DEMO-ESC-019 on fixed timestamps the
 * next day, so the three batch entries differ ONLY in
 * their key mode — the comparison the section exists
 * to show:
 * - DEMO-ESC-026 (unkeyed): no `auditKey` at all, so
 *   its plain SHA-256 chain reports with no key passed
 * - DEMO-ESC-027 (keyed, reported under the wrong
 *   key): constructed with {@link DEMO_AUDIT_KEY} like
 *   DEMO-ESC-019, but the batch input passes
 *   {@link DEMO_AUDIT_WRONG_KEY}, so its entry must
 *   fail closed as an isolated per-item error while
 *   the other two reports still build
 * Both carry the golden deposit (10630) and the same
 * 5% pro fee, so the summary money is hand-computable:
 * 2 reports x 10630 = 21260 in every total, and the
 * error entry contributes nothing.
 */
export const DEMO_KEYED_BATCH_UNKEYED_ESCROW_ID = "DEMO-ESC-026";
export const DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID = "DEMO-ESC-027";
export const DEMO_KEYED_BATCH_FUND_AT = "2026-03-21T09:00:00.000Z";
export const DEMO_KEYED_BATCH_SUBMIT_AT = "2026-03-21T10:00:00.000Z";
export const DEMO_KEYED_BATCH_VERIFY_AT = "2026-03-21T11:00:00.000Z";
export const DEMO_KEYED_BATCH_RELEASE_AT = "2026-03-21T11:01:00.000Z";

/**
 * Webhook timeout fixtures for the final closing segment:
 * the main escrow's signed webhook is delivered three
 * more times while the per-attempt `timeoutMs` bound of
 * `DeliverWebhookOptions` (src/webhooks.ts) is exercised
 * in every shape. Hand-pinned expectations — written from
 * the documented `deliverSettlementWebhook()` timeout
 * semantics there (each attempt is aborted after
 * `timeoutMs`; a timeout surfaces as
 * `webhook delivery timed out after <timeoutMs>ms` and is
 * then handled by the retry policy, so with `retries: 0`
 * the delivery fails after exactly 1 attempt with that
 * text as its last cause; an illegal `timeoutMs` throws
 * the pinned configuration error before any request is
 * made), never derived by calling the delivery itself,
 * and cross-checked against test/webhookDelivery.test.ts,
 * which pins the same timeout and configuration shapes:
 * - hanging fake with `timeoutMs`
 *   {@link DEMO_TIMEOUT_MS} and `retries: 0`: the delivery
 *   throws exactly {@link DEMO_TIMEOUT_DELIVERY_ERROR}
 *   and the hanging fake fetch is called exactly 1 time —
 *   it only ever rejects when its request signal aborts,
 *   so the pinned timeout is what ends the attempt
 * - `timeoutMs: 0`: the delivery throws exactly
 *   {@link DEMO_TIMEOUT_INVALID_ERROR} and the counting
 *   fake fetch is called exactly 0 times
 * - generous `timeoutMs`
 *   {@link DEMO_TIMEOUT_GENEROUS_MS} with an immediately
 *   200 fake fetch: the delivery resolves exactly
 *   `{status: 200, attempts: 1}` — the result shape is
 *   unchanged under a generous timeout
 * Both endpoints are example.com URLs that are never
 * really fetched (scripted fakes on `globalThis` for this
 * segment only, the original restored afterwards). The
 * timeout wait itself is the object under test and is the
 * pinned short {@link DEMO_TIMEOUT_MS}: no elapsed-time
 * (wall-clock) assertion is made anywhere in the segment,
 * and the printed lines carry no duration, so the output
 * stays byte-identical across runs. Zero real network,
 * zero randomness.
 */
export const DEMO_TIMEOUT_URL =
  "https://hooks.example.com/settlement-timeout";
export const DEMO_TIMEOUT_OK_URL =
  "https://hooks.example.com/settlement-timeout-ok";
export const DEMO_TIMEOUT_MS = 50;
export const DEMO_TIMEOUT_GENEROUS_MS = 5000;
export const DEMO_TIMEOUT_TIMED_OUT_ERROR =
  "webhook delivery timed out after 50ms";
export const DEMO_TIMEOUT_DELIVERY_ERROR =
  "webhook delivery to https://hooks.example.com/settlement-timeout failed after 1 attempt: webhook delivery timed out after 50ms";
export const DEMO_TIMEOUT_INVALID_ERROR =
  "cannot deliver settlement webhook: timeoutMs must be a positive number, got 0";

/**
 * Staged top-up fixtures for the demo's staged-funding segment: a
 * separate escrow (DEMO-ESC-025) funded in two instalments rather
 * than once. Hand-pinned expectations — written from
 * src/stateMachine.ts (FUND on FUNDED is the self-loop the top-up
 * feature added: from == to == FUNDED), from
 * src/settlementReport.ts's `depositAmountFromHistory` (the sum of
 * every FUND amount in the audit trail — here the two instalments,
 * 10630 + 2000), and from src/settlement.ts's documented
 * arithmetic (proFee = round2(gross * bps / 10000);
 * net = round2(gross - proFee - referralCredits)), never derived by
 * calling the functions themselves, and cross-checked against
 * test/topup.test.ts (the self-loop shape) and
 * test/fundTotalCentsComparison.test.ts (the FUND-total corroboration
 * the report build requires):
 * - 10630 + 2000 = 12630 — the deposit `depositAmountFromHistory`
 *   traces from the two FUND entries, and the fee inputs below are
 *   built so `calculateDeposit` yields exactly 12630 as well, so
 *   the report's FUND-total check corroborates
 * - gross 12630 at 500 bps -> proFee round2(12630 × 500 / 10000)
 *   = 631.50; referralCredits 0 -> net round2(12630 − 631.50)
 *   = 11998.50
 * - released-report party nets: sponsor −12630 / creator +11998.50 /
 *   platform +631.50 / referrer 0 — the four nets sum to zero and
 *   the inflows sum to the deposit (conservation)
 * Every timestamp is a fixed literal: no network, no randomness,
 * no wall clock.
 */
export const DEMO_TOPUP_ESCROW_ID = "DEMO-ESC-025";
export const DEMO_TOPUP_FEE_INPUTS: FeeInputs = {
  creatorPool: 12000,
  baseFee: 600,
  complexityMultiplier: 1.0,
  loyaltyDiscount: 30,
  oracleFee: 60,
};
export const DEMO_TOPUP_FIRST_FUND_AT = "2026-03-04T09:00:00.000Z";
export const DEMO_TOPUP_FIRST_FUND_AMOUNT = 10630;
export const DEMO_TOPUP_SECOND_FUND_AT = "2026-03-05T09:00:00.000Z";
export const DEMO_TOPUP_SECOND_FUND_AMOUNT = 2000;
export const DEMO_TOPUP_DEPOSIT = 12630;
export const DEMO_TOPUP_PRO_FEE = 631.5;
export const DEMO_TOPUP_NET = 11998.5;
export const DEMO_TOPUP_SUBMIT_AT = "2026-03-06T12:30:00.000Z";
export const DEMO_TOPUP_VERIFY_AT = "2026-03-07T08:15:00.000Z";
export const DEMO_TOPUP_VERIFY_EVIDENCE = "demo-oracle-attestation-topup";
export const DEMO_TOPUP_RELEASE_AT = "2026-03-07T08:16:00.000Z";

/**
 * Arbitrated-split fixtures (backlog #1470): the third arbitration
 * outcome gets a demo segment of its own — a disputed escrow split
 * 70/30 by a 2-of-3 quorum, so `settleArbitrationSplitCents` is
 * walked end to end instead of only appearing in tests and the
 * bench. Hand-pinned expectations — written out here from
 * `src/settlement.ts`'s documented arithmetic (the creator leg
 * settles exactly like a single partial release of the same
 * amount — fee on the creator share only, half-up BigInt rounding;
 * the sponsor leg is the release's `remaining`, a full refund of
 * the rest) and from `src/stateMachine.ts`'s split rule (the two
 * shares must sum exactly to the still-locked balance in cents),
 * never derived by calling the functions themselves, and
 * cross-checked against `test/arbitrationSplit.test.ts`'s golden
 * 70/30 vectors and the bench fixture, which pin the same split
 * independently:
 * - gross 1,063,000 cents ($10,630, the golden deposit) split
 *   70/30 -> creator 744,100 cents, sponsor 318,900 cents
 * - creator leg at 500 bps -> proFee round-half-up(744,100 x 500 /
 *   10,000) = 37,205 cents; creator net 744,100 - 37,205 = 706,895
 *   cents; referralCredits 0
 * - conservation: 706,895 + 37,205 + 0 + 318,900 = 1,063,000
 *   (every cent of the deposit is accounted for)
 * Every timestamp is a fixed literal: no network, no randomness,
 * no wall clock.
 */
export const DEMO_ARB_SPLIT_ESCROW_ID = "DEMO-ESC-045";
export const DEMO_ARB_SPLIT_FUND_AT = "2026-03-21T09:00:00.000Z";
export const DEMO_ARB_SPLIT_SUBMIT_AT = "2026-03-21T10:00:00.000Z";
export const DEMO_ARB_SPLIT_VERIFY_FAIL_AT = "2026-03-21T11:00:00.000Z";
export const DEMO_ARB_SPLIT_QUORUM_NOW_MS = Date.parse(
  "2026-03-21T12:00:00.000Z",
);
export const DEMO_ARB_SPLIT_AT = "2026-03-21T13:00:00.000Z";
export const DEMO_ARB_SPLIT_GROSS_CENTS = 1063000;
export const DEMO_ARB_SPLIT_CREATOR_CENTS = 744100;
export const DEMO_ARB_SPLIT_SPONSOR_CENTS = 318900;
export const DEMO_ARB_SPLIT_PRO_FEE_CENTS = 37205;
export const DEMO_ARB_SPLIT_CREATOR_NET_CENTS = 706895;

const steps: Array<{
  event: EscrowEvent;
  actor: string;
  note: string;
  at: string;
  amount?: number;
  evidence?: string;
}> = [
  {
    event: "FUND",
    actor: "sponsor",
    note: "Deposit locked (wire received)",
    at: "2026-03-01T09:00:00.000Z",
    amount: 10630,
  },
  {
    event: "SUBMIT_MILESTONE",
    actor: "creator",
    note: "Deliverable URLs + IPFS metadata hash",
    at: "2026-03-05T12:30:00.000Z",
  },
  {
    event: "VERIFY_PASS",
    actor: "oracle",
    note: "KPIs validated by oracle",
    at: "2026-03-06T08:15:00.000Z",
    evidence: "demo-oracle-attestation-001",
  },
  {
    event: "RELEASE",
    actor: "system",
    note: "Verification passed — release funds",
    at: "2026-03-06T08:16:00.000Z",
  },
];

/**
 * Dispute-branch steps for the second escrow: the same golden deposit,
 * then a milestone whose verification fails — VERIFY_FAIL is the legal
 * edge from MILESTONE_SUBMITTED into DISPUTED. The arbitration itself
 * is not a plain step: it is gated on the quorum (see runDemo).
 */
const disputeSteps: Array<{
  event: EscrowEvent;
  actor: string;
  note: string;
  at: string;
  amount?: number;
}> = [
  {
    event: "FUND",
    actor: "sponsor",
    note: "Deposit locked (wire received)",
    at: "2026-03-02T09:00:00.000Z",
    amount: 10630,
  },
  {
    event: "SUBMIT_MILESTONE",
    actor: "creator",
    note: "Deliverable URLs + IPFS metadata hash",
    at: "2026-03-06T10:00:00.000Z",
  },
  {
    event: "VERIFY_FAIL",
    actor: "oracle",
    note: "KPIs missed — verification failed, dispute opened",
    at: "2026-03-07T11:00:00.000Z",
  },
];

/**
 * Verified-only arbitration steps for DEMO-ESC-046 (backlog #1538):
 * the same golden deposit and the same failed-verification route into
 * DISPUTED as the dispute branch, on the segment's own fixed
 * timestamps — the arbitration itself is not a plain step, it is
 * gated on the verified-only quorum (see runDemo).
 */
const verifiedArbitrationSteps: Array<{
  event: EscrowEvent;
  actor: string;
  note: string;
  at: string;
  amount?: number;
}> = [
  {
    event: "FUND",
    actor: "sponsor",
    note: "Deposit locked (wire received)",
    at: DEMO_VERIFIED_ARBITRATION_FUND_AT,
    amount: 10630,
  },
  {
    event: "SUBMIT_MILESTONE",
    actor: "creator",
    note: "Deliverable URLs + IPFS metadata hash",
    at: DEMO_VERIFIED_ARBITRATION_SUBMIT_AT,
  },
  {
    event: "VERIFY_FAIL",
    actor: "oracle",
    note: "KPIs missed — verification failed, dispute opened",
    at: DEMO_VERIFIED_ARBITRATION_VERIFY_FAIL_AT,
  },
];

/**
 * Refund-settlement fixtures (backlog #866): a further escrow that
 * walks the REFUNDED path on its own — funded with the same golden
 * deposit, milestone submitted, verification failed, then refunded
 * by a fresh 2-of-3 quorum — so `settleRefund` gets a demo segment
 * of its own instead of only appearing inside the dispute branch's
 * settlement report. Hand-pinned expectations: the refund returns
 * the full 10,630 to the sponsor, every other party reads 0, and
 * the split balances exactly (no fee is charged on a refund — the
 * 5% pro fee is a release-time charge, see `settleRefund`'s doc
 * comment). All timestamps fixed; no wall clock enters the segment.
 */
export const DEMO_REFUND_ESCROW_ID = "DEMO-ESC-028";
export const DEMO_REFUND_FUND_AT = "2026-03-10T09:00:00.000Z";
export const DEMO_REFUND_SUBMIT_AT = "2026-03-10T10:00:00.000Z";
export const DEMO_REFUND_VERIFY_FAIL_AT = "2026-03-11T09:00:00.000Z";
export const DEMO_REFUND_ARBITRATION_AT = "2026-03-11T10:00:00.000Z";
export const DEMO_REFUND_QUORUM_NOW_MS = Date.parse(
  "2026-03-11T09:30:00.000Z",
);

/**
 * Settlement-reconciliation fixtures (backlog #871): the four-way
 * pairing `reconcileSettlements` returns, one example per group, so
 * the demo shows the report side against an external ledger side by
 * side — the shape a day-end reconciliation run actually produces.
 * Hand-pinned expectations: DEMO-ESC-029 is released on the golden
 * deposit and agrees with its ledger row at 10,630; DEMO-ESC-030
 * expires on a small 1,100 deposit and has no ledger row at all;
 * DEMO-ESC-031 is released on the golden deposit but its ledger row
 * records 10,000, a one-group amount disagreement; DEMO-ESC-032
 * exists only on the ledger (500 paid, no report). All timestamps
 * fixed; the printed lines carry ids and amounts only, so no wall
 * clock enters the output.
 */
export const DEMO_RECONCILE_MATCHED_ID = "DEMO-ESC-029";
export const DEMO_RECONCILE_REPORT_ONLY_ID = "DEMO-ESC-030";
export const DEMO_RECONCILE_MISMATCH_ID = "DEMO-ESC-031";
export const DEMO_RECONCILE_LEDGER_ONLY_ID = "DEMO-ESC-032";
export const DEMO_RECONCILE_FUND_AT = "2026-03-12T09:00:00.000Z";
export const DEMO_RECONCILE_SUBMIT_AT = "2026-03-12T10:00:00.000Z";
export const DEMO_RECONCILE_VERIFY_PASS_AT = "2026-03-13T09:00:00.000Z";
export const DEMO_RECONCILE_RELEASE_AT = "2026-03-13T10:00:00.000Z";
export const DEMO_RECONCILE_EXPIRE_AT = "2026-03-13T09:00:00.000Z";
export const DEMO_RECONCILE_LEDGER_MISMATCH_AMOUNT = 10000;
export const DEMO_RECONCILE_LEDGER_ONLY_AMOUNT = 500;

/**
 * Snapshot-comparison fixtures (backlog #876): one escrow whose
 * before/after snapshots differ by exactly one state advance, so
 * `diffEscrowSnapshots` has a real change to report — plus the two
 * negative controls the demo prints alongside it (an identical
 * snapshot pair, and a snapshot of a different escrow). All
 * timestamps fixed; the printed lines carry ids and state names
 * only, so no wall clock enters the output.
 */
export const DEMO_SNAPSHOT_DIFF_ID = "DEMO-ESC-033";
export const DEMO_SNAPSHOT_DIFF_OTHER_ID = "DEMO-ESC-034";
export const DEMO_SNAPSHOT_DIFF_FUND_AT = "2026-03-14T09:00:00.000Z";
export const DEMO_SNAPSHOT_DIFF_SUBMIT_AT = "2026-03-14T10:00:00.000Z";

/**
 * Quorum-snapshot-comparison fixtures (backlog #1185): two snapshots
 * of the same committee taken under different charters — threshold
 * 3-of-5 vs 4-of-5, one signer added (arb-6), and the approval
 * expiry window doubled — while the votes themselves are identical
 * (arb-1 and arb-2 at the same fixed timestamps in both), so the
 * diff reports exactly the three charter keys and
 * `approvalsChanged: false`. All timestamps fixed; the printed lines
 * carry thresholds, signer ids, and window milliseconds only, so no
 * wall clock enters the output.
 */
export const DEMO_QUORUM_DIFF_SIGNERS_BEFORE = [
  "arb-1",
  "arb-2",
  "arb-3",
  "arb-4",
  "arb-5",
];
export const DEMO_QUORUM_DIFF_SIGNERS_AFTER = [
  "arb-1",
  "arb-2",
  "arb-3",
  "arb-4",
  "arb-5",
  "arb-6",
];
export const DEMO_QUORUM_DIFF_THRESHOLD_BEFORE = 3;
export const DEMO_QUORUM_DIFF_THRESHOLD_AFTER = 4;
export const DEMO_QUORUM_DIFF_MAX_AGE_BEFORE_MS = 3_600_000;
export const DEMO_QUORUM_DIFF_MAX_AGE_AFTER_MS = 7_200_000;
export const DEMO_QUORUM_DIFF_APPROVAL_ATS = [
  "2026-03-14T09:00:00.000Z",
  "2026-03-14T09:05:00.000Z",
];

/**
 * Partial-release settlement-report fixtures (backlog #945): a
 * still-FUNDED escrow on the golden deposit, reported on the same
 * first 4,252 tranche the partial-release segment settles, so the
 * report's slice figures cross-check against it exactly. All
 * timestamps fixed; the printed lines carry ids, the outcome, and
 * amounts only, so no wall clock enters the output.
 */
export const DEMO_PARTIAL_RELEASE_REPORT_ID = "DEMO-ESC-035";
export const DEMO_PARTIAL_RELEASE_REPORT_FUND_AT = "2026-03-16T09:00:00.000Z";

/**
 * Cumulative partial-release guard fixtures (backlog #978): a
 * still-FUNDED escrow on a 1,000 gross, against which the demo
 * attempts two individually-legal 600 releases in one batch —
 * the batch must refuse as a whole with the cumulative figures
 * in the error, and the escrow stays untouched. All timestamps
 * fixed; the printed lines carry ids and amounts only, so no
 * wall clock enters the output.
 */
export const DEMO_PARTIAL_RELEASES_GUARD_ID = "DEMO-ESC-036";
export const DEMO_PARTIAL_RELEASES_GUARD_FUND_AT = "2026-03-17T09:00:00.000Z";

/**
 * Unreconciled-settlements fixtures (backlog #1132): the two cases
 * the day-end batch above lacks, so `unreconciledSettlements` has
 * one example per branch to show — a release that carries a
 * `settlementRef` (DEMO-ESC-037, released on the golden deposit with
 * the ref below, the reconciled control) and an arbitration release
 * (DEMO-ESC-038: funded, milestone submitted, verification failed,
 * disputed, then released by a 2-of-3 quorum — an `ARBITRATE_RELEASE`
 * entry carries no ref by construction, so it stays unreconciled
 * alongside the main escrow). All timestamps fixed; the printed
 * lines carry ids and the ref only, so no wall clock enters the
 * output.
 */
export const DEMO_UNRECONCILED_REF_ID = "DEMO-ESC-037";
export const DEMO_UNRECONCILED_REF_SETTLEMENT_REF = "wire-2026-03-09-001";
export const DEMO_UNRECONCILED_ARB_ID = "DEMO-ESC-038";
export const DEMO_UNRECONCILED_FUND_AT = "2026-03-09T09:00:00.000Z";
export const DEMO_UNRECONCILED_SUBMIT_AT = "2026-03-09T10:00:00.000Z";
export const DEMO_UNRECONCILED_VERIFY_PASS_AT = "2026-03-09T11:00:00.000Z";
export const DEMO_UNRECONCILED_VERIFY_FAIL_AT = "2026-03-09T11:00:00.000Z";
export const DEMO_UNRECONCILED_RELEASE_AT = "2026-03-09T12:00:00.000Z";
export const DEMO_UNRECONCILED_ARB_APPROVAL_ATS = [
  "2026-03-09T12:30:00.000Z",
  "2026-03-09T12:45:00.000Z",
] as const;
export const DEMO_UNRECONCILED_ARB_AT = "2026-03-09T13:00:00.000Z";

/**
 * Batch-summary export/import/diff fixtures (backlog #1242): the one
 * more escrow that settles after the day-end batch, so the summary
 * diff has something real to report — a fourth escrow, released on
 * the golden deposit at the standard 500 bps, in the same afternoon
 * as the unreconciled pair above. Re-summarizing the batch with it
 * moves both dimensions at once: the status dimension (total 3 -> 4,
 * reports 2 -> 3, released 1 -> 2) and the money dimension (totals
 * 21,260 -> 31,890, creator net 10,098.50 -> 20,197, platform net
 * 531.50 -> 1,063, sponsor net -10,630 -> -21,260), while errors (1),
 * refunded (1), remaining (0) and balanced (true) stay put.
 */
export const DEMO_SUMMARY_DIFF_ID = "DEMO-ESC-040";
export const DEMO_SUMMARY_DIFF_FUND_AT = "2026-03-09T14:00:00.000Z";
export const DEMO_SUMMARY_DIFF_SUBMIT_AT = "2026-03-09T15:00:00.000Z";
export const DEMO_SUMMARY_DIFF_VERIFY_PASS_AT = "2026-03-09T16:00:00.000Z";
export const DEMO_SUMMARY_DIFF_RELEASE_AT = "2026-03-09T17:00:00.000Z";

/**
 * Webhook-outbox fixtures (backlog #1024): the delivery-failure
 * ledger story the earlier delivery segments never show — a
 * receiver that answers 500 three times in a row, and a second
 * event that fails once and then recovers. The dead-letter pair
 * reuses the main escrow's signed webhook (its fixed eventId
 * {@link DEMO_WEBHOOK_EVENT_ID}) delivered to the fan-out billing
 * endpoint — the same receiver that answered 200 in the fan-out
 * segment, now down — with `retries: 0` so each scripted 500 is
 * exactly one recorded attempt; the outbox runs on a fixed clock
 * (its `lastAt` values are never printed, but no wall clock
 * enters the segment either way). Hand-pinned expectations —
 * written from `SettlementWebhookOutbox`'s documented counting
 * rules (default `maxAttempts: 3`, attempts capped at the cap,
 * a success clears the pair) and cross-checked against
 * test/settlementWebhookOutbox.test.ts:
 * - after 2 failures the pair is pending (attempts 2) and the
 *   dead letter is empty — still retryable;
 * - after the 3rd failure the pair leaves pending and lands in
 *   `deadLetter()` at attempts 3 (capped at maxAttempts 3),
 *   its `lastError` the exact delivery error below — the one
 *   that needs a human (fix the endpoint, re-issue the event);
 * - the recovered event (its own fixed eventId, built over the
 *   same report with the demo secret) fails once (pending,
 *   attempts 1) and then delivers 200, so the success record
 *   clears the pair — the ledger ends pending 0, dead letter 1.
 * - the dead-lettered pair is then redriven (backlog #1139): once
 *   the downstream is fixed, `redrive()` at a fixed later clock
 *   (13:30) moves it back to pending with attempts reset to 0 and
 *   `lastAt` stamped with the redrive time; redriving it again
 *   while pending throws the pinned error, and one scripted 200
 *   clears the pair — the ledger ends pending 0, dead letter 0.
 * - the retry runner is then shown on its own fresh ledger
 *   (backlog #1205): one pair fails once (pending, attempts 1),
 *   the stub `deliverOne` answers 500 on the first re-delivery
 *   and 200 on the second, so with `maxRounds: 2` the runner's
 *   summary reports attempted 2, acknowledged 1, still pending 0,
 *   dead letter 0; a `dryRun: true` rehearsal over a second
 *   pending pair reports wouldRetry 1 with attempted 0 and
 *   acknowledged 0 and leaves the ledger untouched.
 * - the outbox's error cap is then shown (backlog #1307): a fixed
 *   1500-char failure is truncated by `truncateOutboxError` to
 *   exactly `MAX_OUTBOX_ERROR_LENGTH` (1024) chars ending with the
 *   `…[truncated]` marker, a short error passes through verbatim,
 *   and the same long error recorded in a fresh outbox lands in
 *   the ledger already truncated — the cap is applied at record
 *   time, so snapshots carry the truncated form.
 * All timestamps fixed; the printed lines carry the endpoint,
 * eventIds, and counts only, so no wall clock enters the output.
 */
export const DEMO_OUTBOX_NOW = "2026-03-08T13:00:00.000Z";
export const DEMO_OUTBOX_ENDPOINT =
  "https://billing.example.com/hooks/settlement";
export const DEMO_OUTBOX_MAX_ATTEMPTS = 3;
export const DEMO_OUTBOX_DEAD_LAST_ERROR =
  "webhook delivery to https://billing.example.com/hooks/settlement failed after 1 attempt: server responded with status 500";
export const DEMO_OUTBOX_RECOVERED_EVENT_ID = "evt_demo_outbox_002";
export const DEMO_OUTBOX_RECOVERED_AT = "2026-03-08T13:00:00.000Z";
export const DEMO_OUTBOX_REDRIVE_NOW = "2026-03-08T13:30:00.000Z";
export const DEMO_OUTBOX_REDRIVE_PENDING_ERROR =
  "SettlementWebhookOutbox: cannot redrive a pending pair (only dead-lettered pairs can be redriven)";
export const DEMO_OUTBOX_RETRY_EVENT_ID = "evt_demo_outbox_003";
export const DEMO_OUTBOX_RETRY_NOW = "2026-03-08T14:00:00.000Z";
export const DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID = "evt_demo_outbox_004";
export const DEMO_OUTBOX_LONG_ERROR = "E".repeat(1500);
export const DEMO_OUTBOX_SHORT_ERROR = "server responded with status 500";
export const DEMO_OUTBOX_ERROR_MARKER = "…[truncated]";
export const DEMO_OUTBOX_TRUNCATION_EVENT_ID = "evt_demo_outbox_005";

/**
 * Caller-string-length-limits fixtures (backlog #1069, extended
 * #1692): the seven caller-supplied strings the library caps, each
 * shown once over the cap (rejected) and once exactly at the cap
 * (accepted verbatim). The overlong values are one character past
 * their cap — `actor` / escrow id / `eventId` / `idempotencyKey` /
 * `settlementRef` cap at 256, quorum `evidence` and dispatch
 * `note` at 32,768 — built by repeating one
 * character, so the strings are deterministic and the printed
 * output never carries them in full (only their lengths and the
 * pinned errors). The pinned errors are hand-written from the
 * guard wording in `src/stateMachine.ts`, `src/webhooks.ts`, and
 * `src/quorum.ts` and cross-checked against
 * `test/maxActorLength.test.ts`, `test/maxEscrowIdLength.test.ts`,
 * `test/maxEventIdLength.test.ts`,
 * `test/idempotencyKeyLength.test.ts`,
 * `test/maxQuorumEvidenceLength.test.ts`,
 * `test/maxNoteLength.test.ts`, and
 * `test/settlementRef.test.ts`; the segment asserts
 * each one verbatim, so a wording drift fails the demo itself.
 * The `eventId` error names the main report's escrow
 * ({@link DEMO_ESCROW_ID}), because the segment builds its
 * webhooks over that report.
 */
export const DEMO_LIMITS_ESCROW_ID = "demo-limits";
export const DEMO_LIMITS_REF_ESCROW_ID = "demo-limits-ref";
export const DEMO_LIMITS_FUND_AT = "2026-03-10T10:00:00.000Z";
export const DEMO_LIMITS_FUND_AMOUNT = 100;
export const DEMO_LIMITS_QUORUM_AT = "2026-03-10T10:00:00.000Z";
export const DEMO_LIMITS_OVERLONG_ACTOR = "a".repeat(MAX_ACTOR_LENGTH + 1);
export const DEMO_LIMITS_AT_LIMIT_ACTOR = "a".repeat(MAX_ACTOR_LENGTH);
export const DEMO_LIMITS_OVERLONG_EVENT_ID = "e".repeat(
  MAX_EVENT_ID_LENGTH + 1,
);
export const DEMO_LIMITS_AT_LIMIT_EVENT_ID = "e".repeat(MAX_EVENT_ID_LENGTH);
export const DEMO_LIMITS_OVERLONG_ESCROW_ID = "x".repeat(
  MAX_ESCROW_ID_LENGTH + 1,
);
export const DEMO_LIMITS_AT_LIMIT_ESCROW_ID = "x".repeat(
  MAX_ESCROW_ID_LENGTH,
);
export const DEMO_LIMITS_OVERLONG_EVIDENCE = "e".repeat(
  MAX_EVIDENCE_LENGTH + 1,
);
export const DEMO_LIMITS_AT_LIMIT_EVIDENCE = "e".repeat(MAX_EVIDENCE_LENGTH);
export const DEMO_LIMITS_OVERLONG_IDEMPOTENCY_KEY = "k".repeat(
  MAX_IDEMPOTENCY_KEY_LENGTH + 1,
);
export const DEMO_LIMITS_AT_LIMIT_IDEMPOTENCY_KEY = "k".repeat(
  MAX_IDEMPOTENCY_KEY_LENGTH,
);
export const DEMO_LIMITS_OVERLONG_NOTE = "n".repeat(MAX_NOTE_LENGTH + 1);
export const DEMO_LIMITS_AT_LIMIT_NOTE = "n".repeat(MAX_NOTE_LENGTH);
export const DEMO_LIMITS_OVERLONG_SETTLEMENT_REF = "r".repeat(
  MAX_SETTLEMENT_REF_LENGTH + 1,
);
export const DEMO_LIMITS_AT_LIMIT_SETTLEMENT_REF = "r".repeat(
  MAX_SETTLEMENT_REF_LENGTH,
);
export const DEMO_LIMITS_ACTOR_ERROR = `invalid dispatch options: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${MAX_ACTOR_LENGTH + 1}`;
export const DEMO_LIMITS_EVENT_ID_ERROR = `cannot build settlement webhook: 'eventId' must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${MAX_EVENT_ID_LENGTH + 1} for ${DEMO_ESCROW_ID}`;
export const DEMO_LIMITS_ESCROW_ID_ERROR = `invalid escrow: id must be at most ${MAX_ESCROW_ID_LENGTH} characters, got ${MAX_ESCROW_ID_LENGTH + 1}`;
export const DEMO_LIMITS_EVIDENCE_ERROR = `quorum approval evidence must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${MAX_EVIDENCE_LENGTH + 1}`;
export const DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR = `invalid dispatch options: idempotencyKey must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters, got ${MAX_IDEMPOTENCY_KEY_LENGTH + 1}`;
export const DEMO_LIMITS_NOTE_ERROR = `invalid dispatch: note must be at most ${MAX_NOTE_LENGTH} characters, got ${MAX_NOTE_LENGTH + 1}`;
export const DEMO_LIMITS_SETTLEMENT_REF_ERROR = `invalid dispatch: settlementRef must be at most ${MAX_SETTLEMENT_REF_LENGTH} characters, got ${MAX_SETTLEMENT_REF_LENGTH + 1}`;

/**
 * Event-level RBAC fixtures (backlog #1247): the pinned policy
 * for the demo's closing rolePolicy segment, mirroring the
 * dataquest demo's DEMO_ROLE_POLICY (#476) — FUND only by
 * sponsor, DISPUTE only by moderator, arbitration only by
 * arbiter. The two segment escrows are driven under fixed
 * literal timestamps on 2026-04-07 (no wall clock, no
 * randomness), so the whole segment prints byte-identically
 * on every run.
 */
export const DEMO_ROLE_POLICY: RolePolicy = {
  FUND: ["sponsor"],
  DISPUTE: ["moderator"],
  ARBITRATE_RELEASE: ["arbiter"],
  ARBITRATE_REFUND: ["arbiter"],
};
export const DEMO_ROLE_POLICY_ESCROW_ID = "DEMO-ESC-RBAC";
export const DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID = "DEMO-ESC-RBAC-DEFAULT";
export const DEMO_ROLE_POLICY_FUND_AMOUNT = 10000;
export const DEMO_ROLE_POLICY_FUND_AT = "2026-04-07T09:00:00.000Z";
export const DEMO_ROLE_POLICY_SUBMIT_AT = "2026-04-07T09:05:00.000Z";
export const DEMO_ROLE_POLICY_VERIFY_AT = "2026-04-07T09:10:00.000Z";
export const DEMO_ROLE_POLICY_DISPUTE_AT = "2026-04-07T09:15:00.000Z";
export const DEMO_ROLE_POLICY_ARBITRATE_AT = "2026-04-07T09:20:00.000Z";

/**
 * Settlement-position fixtures (backlog #1665): three escrows
 * mirroring the bench `settlementPosition` fixture (#1644) — a
 * funded-only escrow, one after a 4,000 PARTIAL_RELEASE tranche,
 * and a fully RELEASED one, all on the golden 10,630 deposit
 * under fixed literal timestamps on 2026-04-08, so the closing
 * segment prints byte-identically on every run.
 */
export const DEMO_SETTLEMENT_POSITION_FUNDED_ID = "DEMO-ESC-SP-FUNDED";
export const DEMO_SETTLEMENT_POSITION_PARTIAL_ID = "DEMO-ESC-SP-PARTIAL";
export const DEMO_SETTLEMENT_POSITION_RELEASED_ID = "DEMO-ESC-SP-RELEASED";
export const DEMO_SETTLEMENT_POSITION_FUND_AMOUNT = 10630;
export const DEMO_SETTLEMENT_POSITION_PARTIAL_AMOUNT = 4000;
export const DEMO_SETTLEMENT_POSITION_FUND_AT = "2026-04-08T09:00:00.000Z";
export const DEMO_SETTLEMENT_POSITION_PARTIAL_AT = "2026-04-08T09:05:00.000Z";
export const DEMO_SETTLEMENT_POSITION_SUBMIT_AT = "2026-04-08T09:10:00.000Z";
export const DEMO_SETTLEMENT_POSITION_VERIFY_AT = "2026-04-08T09:15:00.000Z";
export const DEMO_SETTLEMENT_POSITION_RELEASE_AT = "2026-04-08T09:20:00.000Z";

/**
 * Settlement-reports NDJSON transport fixtures (backlog #1671): the
 * closing segment ships a three-entry batch — the main released
 * escrow, the partial-release report escrow reported on its 4,252
 * tranche, and the still-FUNDED pending escrow as the per-entry
 * error — as plain NDJSON and again in the keyed (per-line HMAC)
 * form under this fixed demo-only audit key (printed in the
 * source, NOT a real credential), then flips one character of the
 * first keyed line's MAC and pins the rejection verbatim.
 */
export const DEMO_REPORTS_NDJSON_AUDIT_KEY =
  "demo-reports-ndjson-audit-key-001";
export const DEMO_REPORTS_NDJSON_PARTIAL_RELEASED = 4252;
export const DEMO_REPORTS_NDJSON_TAMPERED_ERROR =
  "invalid ndjson: line 1: mac mismatch";

/**
 * Minor-unit conversion vectors (backlog #1674): fixed amounts
 * round-tripped through `toMinorUnits` / `fromMinorUnits` in the
 * closing segment — a whole amount (the golden 10,630 deposit), a
 * cents amount, its negative mirror (the converter is
 * sign-symmetric), and the classic float sum `0.1 + 0.2`
 * (0.30000000000000004), whose binary-float dust must not become a
 * 31st cent. `minorUnits` and `roundTripped` are hand-pinned; the
 * segment throws if either direction drifts.
 */
export const DEMO_MINOR_UNIT_CONVERSION_VECTORS: ReadonlyArray<{
  label: string;
  amount: number;
  minorUnits: number;
  roundTripped: number;
}> = [
  {
    label: "whole amount (golden deposit)",
    amount: 10630,
    minorUnits: 1063000,
    roundTripped: 10630,
  },
  { label: "cents amount", amount: 19.99, minorUnits: 1999, roundTripped: 19.99 },
  {
    label: "negative amount",
    amount: -19.99,
    minorUnits: -1999,
    roundTripped: -19.99,
  },
  {
    label: "float sum 0.1 + 0.2",
    amount: 0.1 + 0.2,
    minorUnits: 30,
    roundTripped: 0.3,
  },
];

/**
 * Arbitration-split + staged partial-releases fixtures (backlog
 * #1683): the closing segment divides the golden 10,630 deposit
 * 70/30 in float dollars through `settleArbitrationSplit` (the
 * dollar twin of the cents split shown earlier — creator 7,441,
 * sponsor 3,189, fee on the creator share only) and settles three
 * staged tranches against the same deposit in integer cents
 * through `settlePartialReleasesCents`, the last tranche clearing
 * the locked balance exactly. Every printed figure is hand-pinned
 * in the segment; it throws if either path drifts.
 */
export const DEMO_ARBITRATION_SPLIT_INPUTS = {
  gross: 10630,
  creator: 7441,
  proFeeBps: DEMO_PRO_FEE_BPS,
};
export const DEMO_PARTIAL_RELEASES_CENTS_INPUTS = {
  grossCents: 1063000,
  releasesCents: [425200, 318900, 318900],
  proFeeBps: DEMO_PRO_FEE_BPS,
};

/**
 * Batch-totals fixtures (backlog #1686): the closing segment drives
 * four escrows on a fixed clock — still FUNDED (1000), RELEASED in
 * full (2500), REFUNDED after a 200 tranche (700 funded, 500
 * returned), and FUNDED after a 150 tranche (400 funded, 250 still
 * locked) — and reads the batch through `totalDeposited` /
 * `totalLocked` / `totalReleased`. Hand-pinned totals: deposited
 * 4600, locked 1250, released 2850, returned 500, conserving as
 * 4600 = 1250 + 2850 + 500. The returned slice has no batch reader
 * of its own; it is the refunded escrow's deposit minus its tranche,
 * cross-checked against the residual deposited - locked - released.
 */
export const DEMO_BATCH_TOTALS_INPUTS = [
  { id: "DEMO-BATCH-FUNDED", deposit: 1000, tranche: 0 },
  { id: "DEMO-BATCH-RELEASED", deposit: 2500, tranche: 0 },
  { id: "DEMO-BATCH-REFUNDED", deposit: 700, tranche: 200 },
  { id: "DEMO-BATCH-PARTIAL", deposit: 400, tranche: 150 },
] as const;

/**
 * Unspecified-currency fixtures (backlog #1695): the closing
 * segment releases two escrows on the golden deposit — one report
 * built with no `currency` input (the report carries no `currency`
 * key at all) and one built with the explicit code below — and
 * summarizes the pair, so the currency-less report is seen landing
 * in the `UNSPECIFIED_SETTLEMENT_CURRENCY` bucket ("UNSPECIFIED")
 * instead of being folded into the explicit currency's bucket.
 */
export const DEMO_UNSPECIFIED_CURRENCY_INPUTS = {
  unspecifiedId: "DEMO-CURRENCY-UNSPECIFIED",
  explicitId: "DEMO-CURRENCY-USD",
  explicitCurrency: "USD",
} as const;

export interface DemoResult {
  escrow: Escrow;
  report: SettlementReport;
  /**
   * `renderReportCsv(report)` on the main settlement report: the same
   * released report as CSV — header
   * `escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net`, one row per party in
   * fixed sponsor/creator/platform/referrer order, and a final `TOTAL`
   * row whose inflow/outflow/net columns sum the party rows. This
   * report was built without a currency and without a settlement
   * ref, so the `currency`, `settlementRef`, and `refundRef` columns
   * are empty on every row.
   */
  reportCsv: string;
  /**
   * `renderReportJson(report)` on the main settlement report: the same
   * released report as JSON — exactly the `SettlementReport` fields,
   * with amounts as JSON numbers (not the CSV's two-decimal strings).
   */
  reportJson: string;
  /**
   * `parseSettlementReportJson(reportJson)` on the main settlement
   * report: the same released report read back from its JSON form —
   * deep-equal to `report` and re-rendering byte-identically through
   * `renderReportJson`, as an independent object graph (mutating it
   * never touches `report`).
   */
  reportJsonImported: SettlementReport;
  /**
   * The pinned rejection for a damaged report JSON whose `parties`
   * field is missing: `cannot parse settlement report JSON: parties
   * must be a non-empty array` — the import fails fast instead of
   * returning a party-less report.
   */
  reportJsonDamagedError: string;
  /**
   * `parseSettlementReportCsv(reportCsv)` on the main settlement
   * report: the same released report read back from its CSV form —
   * the CSV-carried subset (`SettlementReportCsv`: escrowId,
   * outcome, the four party ledgers, the TOTAL row's totals, and
   * `balanced`), re-rendering byte-identically through
   * `renderReportCsv`, as an independent object graph (mutating it
   * never touches `report`). The subset also carries the
   * `settlementRef` when the report has one (empty here, because
   * this report's RELEASE entry carries none) and the `refundRef`
   * when the report has one (empty here too — a released report
   * never carries one) — and the `currency` when the report was
   * built with one (empty here too).
   */
  reportCsvImported: SettlementReportCsv;
  /**
   * The pinned rejection for a damaged report CSV whose TOTAL row
   * no longer sums the party rows: `cannot parse settlement report
   * CSV: TOTAL row inflow 10631 does not equal the sum over party
   * rows 10630` — the import fails fast instead of returning a
   * self-inconsistent report.
   */
  reportCsvDamagedError: string;
  /**
   * `verifyHistoryChain` verdict on the main escrow's intact audit
   * history: `true` — every link recomputes, genesis-linked.
   */
  historyChainVerified: boolean;
  /**
   * `verifyHistoryChain` verdict on a detached copy of that history
   * whose FUND entry's amount was altered by 1 (10630 -> 10631):
   * `false` — the stored hash no longer recomputes from the altered
   * content. The escrow's own history is untouched by the tamper.
   */
  tamperedChainVerified: boolean;
  /** The FUND amount on the tampered copy (original 10630). */
  tamperedFundAmount: number;
  webhook: SettlementWebhook;
  webhookVerified: boolean;
  /** Ed25519-signed settlement webhook built in the public-key segment (#1577). */
  ed25519Webhook: SettlementWebhook;
  /** `verifySettlementWebhook` verdict on it under the matching public key (true). */
  ed25519WebhookVerified: boolean;
  /** Verdict under a `keyResolver` asked for the demo keyId (true). */
  ed25519WebhookKeyResolverVerified: boolean;
  /** Verdict on the one-byte-tampered copy under the same public key (false). */
  ed25519WebhookTamperedVerified: boolean;
  /** Verdict under a `keyResolver` asked for an unknown keyId (false, fail-closed). */
  ed25519WebhookWrongKeyIdVerified: boolean;
  /** The `maxAgeMs` freshness window of the demo segment: 3,600,000. */
  webhookFreshnessMaxAgeMs: number;
  /**
   * Freshness verdict on the main webhook at the injected
   * within-window instant (at + half the window): `true`.
   */
  webhookFreshnessWithinWindow: boolean;
  /**
   * Freshness verdict at exactly `at + maxAgeMs`: `true` — the
   * boundary is inclusive (only `now - at > maxAgeMs` fails).
   */
  webhookFreshnessBoundary: boolean;
  /**
   * Freshness verdict at `at + 2 * maxAgeMs`: `false` — the
   * signature itself stays valid; the opt-in window is a replay
   * bound, not a signature check, and it refuses fail-closed.
   */
  webhookFreshnessExpired: boolean;
  /** The `maxFutureSkewMs` freshness bound of the demo segment: 300,000. */
  webhookFreshnessMaxFutureSkewMs: number;
  /**
   * Freshness verdict with the payload's `at` 10 minutes ahead of
   * the injected `now` under the 5-minute skew bound: `false`.
   */
  webhookFreshnessFutureSkewExceeded: boolean;
  /**
   * Rotation verdict on the main webhook (signed with
   * {@link DEMO_WEBHOOK_SECRET}, the old secret) under the
   * rotation candidate set
   * `{ secrets: [DEMO_WEBHOOK_ROTATION_NEW_SECRET, DEMO_WEBHOOK_SECRET] }`:
   * `true` — the old secret still verifies inside the window.
   */
  webhookRotationOldVerified: boolean;
  /**
   * Rotation verdict on a twin of the main webhook signed with
   * {@link DEMO_WEBHOOK_ROTATION_NEW_SECRET} over the identical
   * payload under the same candidate set: `true` — the new
   * secret verifies too.
   */
  webhookRotationNewVerified: boolean;
  /**
   * Rotation verdict on a twin signed with
   * {@link DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET} under the
   * same candidate set: `false` — all-mismatch fails closed,
   * without throwing.
   */
  webhookRotationUnrelatedVerified: boolean;
  /**
   * Error message of verifying the main webhook with an empty
   * `secrets` array: exactly
   * {@link DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR} — an empty
   * candidate set is a caller configuration error, never a
   * silent pass.
   */
  webhookRotationEmptySecretsError: string;
  /**
   * `requireEventId` verdict on the main webhook (which carries
   * {@link DEMO_WEBHOOK_EVENT_ID}) under
   * `{ secrets: [DEMO_WEBHOOK_SECRET], requireEventId: true }`:
   * `true` — the dedupe key is present, so the gate passes.
   */
  webhookKeyedRequireEventId: boolean;
  /**
   * `requireEventId` verdict on a twin of the main webhook with
   * `eventId` stripped and re-signed over the keyless bytes under
   * the same options: `false` — the signature is valid, but there
   * is no key to deduplicate on, so the gate refuses fail-closed.
   */
  webhookKeylessRequireEventId: boolean;
  /**
   * Legacy verdict on that same keyless twin with the option off
   * (plain secret): `true` — it verifies on its signature alone,
   * the old behavior the gate closes.
   */
  webhookKeylessLegacy: boolean;
  /**
   * Strict verdict on the main webhook at the fresh instant (now 1
   * minute after `at`) under the strict defaults (5-minute
   * `maxAgeMs`, 60-second `maxFutureSkewMs`, `requireEventId`):
   * `true` — signature valid, inside the window, eventId present.
   */
  webhookStrictFresh: boolean;
  /**
   * Strict verdict on the identical signed body at the stale
   * instant (now 10 minutes after `at`): `false` — the signature
   * is still valid, but the 5-minute replay window has closed.
   */
  webhookStrictStale: boolean;
  /**
   * Strict verdict on the keyless twin at the fresh instant:
   * `false` — the signature is valid, but there is no dedupe key,
   * so the eventId gate refuses fail-closed.
   */
  webhookStrictKeyless: boolean;
  /**
   * Strict verdict on the main webhook at exactly the strict
   * default max-age boundary (now = `at` +
   * `STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS`): `true` — the age gate
   * is inclusive, so a payload exactly 5 minutes old still passes.
   */
  webhookStrictMaxAgeBoundary: boolean;
  /**
   * Strict verdict on the identical signed body 1 ms past that
   * boundary: `false` — the replay window has closed.
   */
  webhookStrictMaxAgeExpired: boolean;
  /**
   * Signature-only verdict (`verifySettlementWebhook`, no freshness
   * gates) on the same body at the expired instant: `true` — the
   * refusal above is the strict age gate, not the signature.
   */
  webhookStrictMaxAgeSignatureOnly: boolean;
  /**
   * `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` as imported by
   * the demo: 60000 — the strict default future-side window the
   * three readings below are taken against.
   */
  webhookStrictMaxFutureSkewMs: number;
  /**
   * Strict verdict on the main webhook with the receiver clock 30
   * seconds before `at` (the payload 30 seconds ahead, inside the
   * strict 60-second future-skew window): `true`.
   */
  webhookStrictWithinFutureSkew: boolean;
  /**
   * Strict verdict at exactly the strict default future-skew
   * boundary (now = `at` -
   * `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS`): `true` — the
   * skew gate is inclusive, so a payload exactly 60 seconds ahead
   * still passes.
   */
  webhookStrictAtFutureSkewBoundary: boolean;
  /**
   * Strict verdict on the identical signed body 1 ms past that
   * boundary (payload 60001 ms ahead): `false` — the future-side
   * window has closed.
   */
  webhookStrictPastFutureSkewBoundary: boolean;
  /**
   * Signature-only verdict (`verifySettlementWebhook`, no freshness
   * gates) on the same body at the past-boundary instant: `true` —
   * the refusal above is the strict future-skew gate, not the
   * signature.
   */
  webhookStrictFutureSkewSignatureOnly: boolean;
  /**
   * Receiver-side dedupe store after the demo's three deliveries of
   * the main webhook's `eventId` (new, duplicate, new-after-TTL):
   * its stats read hits 1 / misses 2 / size 1.
   */
  webhookDedupe: SettlementEventDedupe;
  /**
   * Receiver-side dedupe store of the chained receiver-decision
   * segment, after the three deliveries of the main webhook's
   * `eventId` (book, replay-drop, forged-twin refusal): its stats
   * read hits 1 / misses 1 / size 1 — one miss for the booking,
   * one hit for the replay, and the forged twin never touched it.
   */
  chainedReceiverDedupe: SettlementEventDedupe;
  /**
   * Strict verdict on delivery 1 of the chained segment (the main
   * webhook at the fresh instant, 1 minute after `at`): `true` —
   * signature valid, inside the 5-minute window, eventId present
   * — so the delivery reaches the dedupe.
   */
  chainedReceiverStrictFresh: boolean;
  /**
   * First `checkAndRecord` of the chained segment (delivery 1):
   * `false` — new event, book the settlement.
   */
  chainedReceiverFirst: boolean;
  /**
   * Strict verdict on delivery 2 (the replay, same instant):
   * still `true` — the signature and the 5-minute window still
   * pass, which is exactly why the dedupe half of the decision
   * has to catch it.
   */
  chainedReceiverReplayStrict: boolean;
  /**
   * Second `checkAndRecord` of the chained segment (delivery 2):
   * `true` — duplicate, skip, no second booking.
   */
  chainedReceiverReplayDuplicate: boolean;
  /**
   * Strict verdict on delivery 3 (the forged twin, re-signed with
   * an unrelated secret): `false` — the signature fails, so the
   * delivery never reaches the dedupe.
   */
  chainedReceiverForgedStrict: boolean;
  /**
   * `has` on the forged twin's `eventId` after the strict refusal:
   * `false` — the forgery was never recorded, so a later genuine
   * delivery carrying that id would still count as new.
   */
  chainedReceiverForgedSeen: boolean;
  /**
   * Read-only `has` probe on the fixed id
   * {@link DEMO_DEDUPE_HAS_EVENT_ID}, probed on a fresh dedupe
   * before any record: `false` — the probe recorded nothing, so
   * the first `checkAndRecord` after it still counts as a first
   * sighting.
   */
  dedupeHasUnseen: boolean;
  /**
   * First `checkAndRecord` of the fixed id after the unseen probe:
   * `false` — the probe did not pre-record it.
   */
  dedupeHasFirstRecord: boolean;
  /**
   * `stats()` of the probe dedupe captured right after the record:
   * exactly `{size: 1, hits: 0, misses: 1, evictions: 0}` — the
   * baseline the probes below must not move.
   */
  dedupeHasStatsAfterRecord: SettlementEventDedupeStats;
  /**
   * `has` on the fixed id after the record: `true` — seen, and
   * the probe left the store untouched.
   */
  dedupeHasSeen: boolean;
  /**
   * A second `has` on the same id: still `true` — the probe does
   * not consume the record.
   */
  dedupeHasSeenAgain: boolean;
  /**
   * `stats()` of the probe dedupe captured after both probes:
   * still exactly `{size: 1, hits: 0, misses: 1, evictions: 0}` —
   * the probes moved no counter.
   */
  dedupeHasStatsAfterProbes: SettlementEventDedupeStats;
  /**
   * `has` on the fixed id after the clock advances by exactly the
   * TTL: `false` — the probes did not renew the record.
   */
  dedupeHasExpired: boolean;
  /**
   * `checkAndRecord` of the fixed id after the expired probe:
   * `false` — the expired probe did not revive the record; the
   * id counts as new again.
   */
  dedupeHasRerecord: boolean;
  /**
   * `stats()` of the probe dedupe captured after the re-record:
   * exactly `{size: 1, hits: 0, misses: 2, evictions: 0}`.
   */
  dedupeHasStatsFinal: SettlementEventDedupeStats;
  /**
   * Receiver-side dedupe store of the signed-snapshot segment
   * after its two fixed ids were recorded twice each (new, then
   * duplicate): the source the envelope below is exported from.
   */
  dedupeSignedSnapshotSource: SettlementEventDedupe;
  /**
   * First `checkAndRecord` of each fixed id on the source dedupe:
   * `[false, false]` — both new events.
   */
  dedupeSignedSnapshotFirst: boolean[];
  /**
   * Immediate second `checkAndRecord` of each fixed id:
   * `[true, true]` — both duplicates.
   */
  dedupeSignedSnapshotDuplicate: boolean[];
  /**
   * The HMAC-signed envelope of the source dedupe's snapshot
   * (2 entries at the fixed start instant): `{ v: 1, snapshot,
   * mac }` sealed with {@link DEMO_DEDUPE_SIGNED_SECRET} — the
   * envelope a restart restores from, instead of the unsigned
   * snapshot above.
   */
  dedupeSignedSnapshot: SettlementEventDedupeSignedSnapshotEnvelope;
  /**
   * Error message of restoring a detached copy of
   * {@link DemoResult.dedupeSignedSnapshot} with exactly one byte
   * changed inside the snapshot (the first entry's `seenAtMs`,
   * `startMs` -> `startMs + 1`): exactly
   * {@link DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR} — the rewritten
   * entry fails the MAC before any snapshot parsing.
   */
  dedupeSignedSnapshotTamperedError: string;
  /**
   * Dedupe restored from the untampered envelope via a JSON
   * round-trip + `restoreSignedSnapshot`: the same two ids, still
   * inside their TTL, on a fresh store whose counters start at
   * zero.
   */
  dedupeSignedSnapshotRestored: SettlementEventDedupe;
  /**
   * `stats()` of the restored dedupe captured immediately after
   * the restore: exactly `{size: 2, hits: 0, misses: 0,
   * evictions: 0}` — the recorded ids travelled with the
   * envelope, the counters did not.
   */
  dedupeSignedSnapshotStatsAfterRestore: SettlementEventDedupeStats;
  /**
   * `has` on the restored dedupe for the two recorded ids:
   * `[true, true]` — both seen, and the probes recorded nothing.
   */
  dedupeSignedSnapshotHasSeen: boolean[];
  /**
   * `has` on the restored dedupe for the unseen id: `false` — new,
   * and the probe recorded nothing.
   */
  dedupeSignedSnapshotHasUnseen: boolean;
  /**
   * `stats()` of the restored dedupe captured after the `has`
   * probes: still exactly `{size: 2, hits: 0, misses: 0,
   * evictions: 0}` — the probes moved no counter.
   */
  dedupeSignedSnapshotStatsAfterHas: SettlementEventDedupeStats;
  /**
   * Final `checkAndRecord` pass on the restored dedupe for the two
   * recorded ids: `[true, true]` — still duplicates, so the
   * signed restore did not reopen the dedupe window.
   */
  dedupeSignedSnapshotRestoredSeen: boolean[];
  /**
   * Final `checkAndRecord` on the restored dedupe for the unseen
   * id: `false` — new, recorded, leaving the restored size at 3.
   */
  dedupeSignedSnapshotRestoredUnseen: boolean;
  /**
   * Sender-side `parseRetryAfter` results over the fixed corpus, in
   * corpus order, parsed against {@link DEMO_RETRY_AFTER_NOW_MS}:
   * delay-seconds and HTTP-date hints normalized to milliseconds,
   * a past date at 0, and the signed / garbage / null values at
   * `undefined` (the fallback-to-backoff cue); the two over-ceiling
   * hints — a huge delay-seconds value and a 30-day-out HTTP-date —
   * both clamp to the Node timer ceiling, 2^31 - 1 ms (2147483647).
   */
  retryAfterParsed: Array<{
    value: string | null;
    parsed: number | undefined;
  }>;
  /** Second escrow, driven through the dispute branch to REFUNDED. */
  disputeEscrow: Escrow;
  /** Refund settlement report of the dispute escrow. */
  disputeReport: SettlementReport;
  /**
   * First build of the main settlement's webhook with no `eventId`
   * option (fixed `now`, demo secret): its `eventId` is the
   * deterministic default derived from the report's anchor —
   * `settlement-<escrowId>-<terminalSeq>-<first 12 hex of
   * terminalHash>` — so it equals
   * {@link DemoResult.webhookDeterministicSecond}'s id and signature.
   */
  webhookDeterministicFirst: SettlementWebhook;
  /**
   * Second build of the same settlement under the identical options:
   * same `eventId` and same signature as
   * {@link DemoResult.webhookDeterministicFirst} — a rebuild
   * re-issues the notification, it is not a new settlement.
   */
  webhookDeterministicSecond: SettlementWebhook;
  /**
   * Build of the dispute escrow's settlement under the same options:
   * a different `eventId` — the derivation covers the escrow id, so
   * a different settlement never collides with the main one.
   */
  webhookDeterministicOther: SettlementWebhook;
  /**
   * Build of the main settlement with an explicit `eventId`
   * ({@link DEMO_WEBHOOK_EVENT_ID}): the explicit id wins over the
   * derived default.
   */
  webhookDeterministicExplicit: SettlementWebhook;
  /**
   * `checkAndRecord` of the first build's derived `eventId` on a
   * fresh dedupe (fixed clock): `false` — new event, book it.
   */
  webhookDeterministicDedupeFirst: boolean;
  /**
   * `checkAndRecord` of the rebuild's identical `eventId` on the same
   * dedupe: `true` — duplicate, the rebuild is dropped, not booked
   * twice.
   */
  webhookDeterministicDedupeSecond: boolean;
  /**
   * The 2-of-3 arbitrator quorum, at threshold after two approvals.
   * This is the quorum restored from the mid-collection snapshot
   * (see {@link DemoResult.quorumSnapshot}): the below-threshold
   * attempt, the second approval, and the arbitration dispatch all
   * run on the restored instance.
   */
  disputeQuorum: Quorum;
  /**
   * `remainingApprovals()` of the dispute quorum before its first
   * vote: 2 — nothing collected yet, the whole threshold still
   * missing. Cross-checked in the demo as collected (0) +
   * remaining (2) = threshold (2).
   */
  quorumRemainingBeforeFirstVote: number;
  /**
   * `remainingApprovals()` of the dispute quorum after its first
   * vote: 1 — one of two collected, one still missing.
   */
  quorumRemainingAfterFirstVote: number;
  /**
   * `remainingApprovals()` of the dispute quorum once the second
   * vote reaches the threshold: 0 — the quorum is complete.
   */
  quorumRemainingAtThreshold: number;
  /**
   * Snapshot of the dispute quorum taken after its first approval
   * (1 of 2), before the simulated restart — plain JSON, `v: 1`,
   * carrying the one recorded approval at its fixed timestamp.
   */
  quorumSnapshot: QuorumSnapshot;
  /**
   * Counting state of the quorum restored from
   * {@link DemoResult.quorumSnapshot} via a JSON round-trip +
   * `restoreQuorum`, captured immediately after the restore:
   * 1 approval, below threshold — identical to the pre-snapshot
   * quorum, which is the point of the segment.
   */
  quorumRestoredApprovalCount: number;
  quorumRestoredHasQuorum: boolean;
  /**
   * Error message of the below-threshold `dispatchArbitration` attempt
   * (`arbitration requires quorum: 1/2 approvals`) — the attempt is
   * part of the demo, and its refusal left the escrow untouched.
   */
  arbitrationRejection: string;
  /**
   * The HMAC-signed envelope of the signed-quorum-snapshot segment's
   * quorum (2 approvals, at threshold): `{ v: 1, snapshot, mac }`
   * sealed with {@link DEMO_QUORUM_SIGNED_SECRET} — the envelope a
   * restart restores from, instead of the unsigned snapshot above.
   */
  quorumSignedEnvelope: QuorumSignedSnapshotEnvelope;
  /**
   * Error message of restoring a detached copy of
   * {@link DemoResult.quorumSignedEnvelope} with exactly one byte
   * changed inside the snapshot (the final digit of the first
   * approval's timestamp, `.000Z` -> `.001Z`): exactly
   * {@link DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR} — the rewritten
   * approval fails the MAC before any snapshot parsing.
   */
  quorumSignedTamperError: string;
  /**
   * Counting state of the quorum restored from the untampered
   * {@link DemoResult.quorumSignedEnvelope} via a JSON round-trip +
   * `restoreSignedQuorumSnapshot`: 2 approvals, at threshold —
   * identical to the quorum the envelope was sealed from.
   */
  quorumSignedRestoredApprovalCount: number;
  quorumSignedRestoredHasQuorum: boolean;
  /**
   * Signer ids of the quorum restored from the untampered envelope,
   * in record order: `[arb-1, arb-2]`, identical to the sealed
   * snapshot's approvals.
   */
  quorumSignedRestoredApprovals: string[];
  /**
   * Error message of restoring the segment's expired envelope (sealed
   * with `expiresAt` {@link DEMO_QUORUM_SIGNED_EXPIRES_AT}, restored
   * at {@link DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS}): exactly
   * {@link DEMO_QUORUM_SIGNED_EXPIRED_ERROR}.
   */
  quorumSignedExpiredError: string;
  /**
   * Error message of restoring the untampered envelope under
   * {@link DEMO_QUORUM_SIGNED_WRONG_SECRET}: exactly
   * {@link DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR} — a wrong key
   * reads exactly like tampering, and no quorum is produced.
   */
  quorumSignedWrongSecretError: string;
  /**
   * Counting state of the signed-approvals segment's quorum (a fresh
   * 2-of-3, Ed25519 public keys registered for arb-1 and arb-2):
   * both signature-verified votes counted, at threshold.
   */
  quorumSignedApprovalCount: number;
  quorumSignedApprovalHasQuorum: boolean;
  /**
   * That quorum's approval log, in record order: both entries carry
   * `verified: true` at the fixed approval timestamps — the only
   * thing distinguishing a verified vote from an unverified claim
   * in the log.
   */
  quorumSignedApprovalLog: ApprovalLogEntry[];
  /**
   * Error message of arb-2's `approveSigned()` with a signature made
   * by a different key: exactly
   * {@link DEMO_QUORUM_SIGNED_WRONG_KEY_ERROR} — the bad vote
   * records nothing, so the count and the log are unchanged.
   */
  quorumSignedApprovalWrongKeyError: string;
  /**
   * Error message of arb-3's `approveSigned()` with no registered
   * public key: exactly {@link DEMO_QUORUM_SIGNED_NO_KEY_ERROR} —
   * refused before any verification is attempted.
   */
  quorumSignedApprovalNoKeyError: string;
  /**
   * The verified-only arbitration segment's escrow
   * ({@link DEMO_VERIFIED_ARBITRATION_ESCROW_ID}): FUND ->
   * SUBMIT_MILESTONE -> VERIFY_FAIL, then ARBITRATE_RELEASE under
   * the verified-only gate — ending RELEASED with 4 history entries.
   */
  verifiedArbitrationEscrow: Escrow;
  /**
   * Error message of the first verified-only arbitration attempt:
   * exactly {@link DEMO_VERIFIED_ARBITRATION_REJECTION} — the
   * plain count had already reached threshold (2/2), but only one
   * of the two votes was signature-verified, so the verified-only
   * gate refused and the escrow was left untouched.
   */
  verifiedArbitrationRejection: string;
  /**
   * Verified-only count at the refused attempt (`1`) and after the
   * in-place upgrade (`2`): the upgrade moves the signer into the
   * verified view without a fresh timestamp or a second log entry.
   */
  verifiedArbitrationVerifiedCountBefore: number;
  verifiedArbitrationVerifiedCountAfter: number;
  /**
   * Plain count at the refused attempt (`2`): the gate counts
   * verified votes only, so a plain claim that reaches the plain
   * threshold still reads 2/2 here while the verified count reads
   * 1/2 — the visible split between the two views.
   */
  verifiedArbitrationPlainCount: number;
  /**
   * History length before and after the refused attempt (`3` both):
   * the rejection is a pure refusal — no entry appended, no state
   * change, no key consumed.
   */
  verifiedArbitrationHistoryBeforeAttempt: number;
  verifiedArbitrationHistoryAfterAttempt: number;
  /**
   * That quorum's approval log, in record order: both entries carry
   * `verified: true` at the fixed approval timestamps after the
   * upgrade — arb-2's entry keeps the timestamp its plain claim
   * stamped, only the flag flips.
   */
  verifiedArbitrationLog: ApprovalLogEntry[];
  /**
   * The audit note on the segment's ARBITRATE_RELEASE entry: the
   * caller note plus the library-appended verified quorum suffix —
   * `Release the creator — verified votes only [quorum 2/2 [arb-1,
   * arb-2]]` — so a plain claim never appears in the arbitration
   * note.
   */
  verifiedArbitrationReleaseNote: string;
  /**
   * The time-travel segment's escrow ({@link DEMO_STATE_AT_ESCROW_ID}):
   * FUND -> SUBMIT_MILESTONE -> PARTIAL_RELEASE at the fixed
   * timestamps, ending FUNDED with 3 history entries — the release
   * re-opens the escrow instead of settling it.
   */
  stateAtEscrow: Escrow;
  /**
   * `stateAt` answers on that escrow at the five fixed query
   * moments: before the first entry (CREATED), exactly on the FUND
   * entry (FUNDED — the boundary is inclusive), between
   * SUBMIT_MILESTONE and PARTIAL_RELEASE (MILESTONE_SUBMITTED),
   * exactly on the PARTIAL_RELEASE entry (FUNDED), and after the
   * last entry (FUNDED, the current state).
   */
  stateAtBeforeFund: EscrowState;
  stateAtAtFund: EscrowState;
  stateAtMidMilestone: EscrowState;
  stateAtAtPartialRelease: EscrowState;
  stateAtAfterRelease: EscrowState;
  /**
   * The module-level `stateAtFromHistory` answer on the same
   * escrow's raw history at {@link DEMO_STATE_AT_MID_MILESTONE}:
   * MILESTONE_SUBMITTED — the no-instance query agrees with the
   * instance query.
   */
  stateAtFromHistoryMidMilestone: EscrowState;
  /**
   * Error message of asking `stateAt` for
   * {@link DEMO_STATE_AT_INVALID_TIME}: exactly
   * {@link DEMO_STATE_AT_INVALID_TIME_ERROR} — an unparseable
   * time fails fast instead of guessing a state.
   */
  stateAtInvalidTimeError: string;
  /** Third escrow, left FUNDED so the batch section has a failing item. */
  pendingEscrow: Escrow;
  /** Per-item batch results, in batch order (released, error, refunded). */
  batchResults: SettlementReportResult[];
  /** Reconciliation summary over {@link DemoResult.batchResults}. */
  batchSummary: SettlementReportsSummary;
  /**
   * `renderSettlementReportsSummary(batchSummary)`: the same batch
   * summary as plain human-readable text — title, counts, the four
   * outcome rows, the four money lines, one row per party, one row
   * per currency bucket, a `balanced` line, and the units line — the
   * form for a log line or a terminal paste during reconciliation.
   */
  batchSummaryText: string;
  /**
   * `renderSettlementReportsSummaryCsv(batchSummary)`: the same batch
   * summary as CSV — header, one `summary` row, four `outcome` rows,
   * four `party` rows, and one `currency` row per bucket — the form
   * for bookkeeping imports.
   */
  batchSummaryCsv: string;
  /**
   * `parseSettlementReportsSummaryCsv(batchSummaryCsv)`: the same
   * batch summary read back from its CSV form — deep-equal to
   * {@link DemoResult.batchSummary} and re-rendering byte-identically
   * through `renderSettlementReportsSummaryCsv`, as an independent
   * object graph (mutating it never touches `batchSummary`).
   */
  batchSummaryCsvImported: SettlementReportsSummary;
  /**
   * `renderSettlementReportsSummaryJson(batchSummary)`: the same batch
   * summary as canonical JSON — exactly the summary's fields, with
   * amounts as JSON numbers — the form for APIs and storage.
   */
  batchSummaryJson: string;
  /**
   * `parseSettlementReportsSummaryJson(batchSummaryJson)`: the same
   * batch summary read back from its JSON form — deep-equal to
   * {@link DemoResult.batchSummary} and re-rendering byte-identically
   * through `renderSettlementReportsSummaryJson`, as an independent
   * object graph (mutating it never touches `batchSummary`).
   */
  batchSummaryJsonImported: SettlementReportsSummary;
  /**
   * The fourth escrow built for the summary-diff segment: RELEASED on
   * the golden deposit at the standard 500 bps (id
   * {@link DEMO_SUMMARY_DIFF_ID}) — the one more settlement that
   * moves the re-summarized batch in both the status and the money
   * dimension.
   */
  summaryDiffEscrow: Escrow;
  /**
   * The day-end batch re-summarized with {@link DemoResult.summaryDiffEscrow}
   * settled: total 4, reports 3, errors 1, released 2, refunded 1,
   * totals 31,890, remaining 0, balanced true — the "after" side of
   * {@link DemoResult.batchSummaryDiff}.
   */
  batchSummaryAfter: SettlementReportsSummary;
  /**
   * `diffSettlementReportsSummaries(batchSummary, batchSummaryAfter)`:
   * what moved when the fourth escrow settled — exactly
   * `totalChanged`, `reportsChanged`, `outcomesChanged`,
   * `totalDepositChanged`, `totalInflowChanged`,
   * `totalOutflowChanged`, `partiesChanged` (sponsor, creator,
   * platform), and `byCurrencyChanged` (UNSPECIFIED); `errorsChanged`,
   * `totalRemainingChanged`, and `balancedChanged` are absent because
   * errors (1), remaining (0), and balanced (true) never moved.
   */
  batchSummaryDiff: SettlementReportsSummaryDiff;
  /**
   * The pinned rejection for a damaged summary CSV whose header was
   * tampered with (`section` -> `sectio`): `cannot parse settlement
   * reports summary CSV: header must be exactly
   * "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced"`
   * — the import fails fast instead of returning a summary read off
   * the wrong columns.
   */
  batchSummaryCsvDamagedError: string;
  /**
   * The with-ref release built for the unreconciled-settlements
   * segment: RELEASED on the golden deposit, its RELEASE entry
   * carrying {@link DEMO_UNRECONCILED_REF_SETTLEMENT_REF} — the
   * reconciled control, excluded from the unreconciled list.
   */
  unreconciledRefEscrow: Escrow;
  /**
   * The arbitration release built for the unreconciled-settlements
   * segment: RELEASED via `ARBITRATE_RELEASE` after a 2-of-3 quorum
   * (no RELEASE entry, so no ref is possible) — unreconciled by the
   * same rule as the main escrow, not by accident.
   */
  unreconciledArbEscrow: Escrow;
  /**
   * Ids of the escrows `unreconciledSettlements` flags over the
   * day-end batch (main + pending + dispute + the two extra cases),
   * in batch order: {@link DEMO_ESCROW_ID} (RELEASED, RELEASE entry
   * without a ref) and {@link DEMO_UNRECONCILED_ARB_ID} (RELEASED
   * via `ARBITRATE_RELEASE`). The with-ref release, the still-FUNDED
   * escrow, and the refunded escrow are excluded.
   */
  unreconciledSettlementIds: string[];
  /**
   * Re-settlement of the main escrow at
   * {@link DEMO_REPORT_DIFF_PRO_FEE_BPS} bps — same escrow, history,
   * final state and deposit as {@link DemoResult.report}, only the
   * fee rate moved (500 -> 600 bps).
   */
  reportAtHigherFee: SettlementReport;
  /**
   * Field-by-field diff between {@link DemoResult.report} and
   * {@link DemoResult.reportAtHigherFee}: exactly
   * `settlementChanged` + `partiesChanged` — the fee moves from the
   * creator to the platform (proFee 531.5 -> 637.8); outcome,
   * currency, totals, balanced flag and event count are unchanged
   * and absent from the diff.
   */
  reportDiff: SettlementReportDiff;
  /** Per-item batch webhooks built from {@link DemoResult.batchResults}. */
  batchWebhooks: BuildSettlementWebhooksResult[];
  /**
   * True when every successfully built batch webhook re-verifies
   * under the demo secret over its raw body bytes (and at least one
   * webhook was built) — the receiver-side check the demo prints.
   */
  batchWebhooksVerified: boolean;
  /**
   * Aggregate fan-out outcome of delivering the main report via
   * `deliverSettlementWebhookToMany` to
   * {@link DEMO_FANOUT_ENDPOINTS}: 3 results in endpoint order,
   * delivered 3 / failed 0 — every endpoint answered 200 on its
   * first attempt through the injected fake fetch.
   */
  fanoutResult: DeliverSettlementWebhookToManyResult;
  /**
   * The requests the injected fake fetch captured during the
   * fan-out, in call order: every `body` byte-identical (the one
   * shared logical event), each `signature` made with that
   * endpoint's own secret.
   */
  fanoutCalls: Array<{ url: string; body: string; signature: string }>;
  /**
   * The three watchdog escrows, in screening order (stale-only,
   * expired-only, neither), AFTER the stale action ran: the stale
   * escrow is EXPIRED, the other two are untouched.
   */
  watchdogEscrows: Escrow[];
  /**
   * `staleEscrows` selection over {@link DemoResult.watchdogEscrows}
   * on the fixed demo `now`, captured before the action ran: just
   * the stale-only escrow (dwell axis).
   */
  staleSelected: Escrow[];
  /**
   * `expiredEscrows` selection over the same batch on the same fixed
   * `now`, also captured before the action ran: just the
   * expired-only escrow (deadline axis) — a different subset than
   * {@link DemoResult.staleSelected}, which is the point of the
   * closing section.
   */
  expiredSelected: Escrow[];
  /**
   * Per-escrow outcomes of `actOnStaleEscrows` expiring the stale
   * selection: one entry, acted, the escrow now EXPIRED.
   */
  staleActionResults: StaleEscrowActionResult[];
  /**
   * The three deadline-watchdog escrows, in batch order
   * (unexpirable, expirable, stale-only), AFTER the executor ran:
   * DISPUTED (unchanged by its failed attempt), EXPIRED, FUNDED
   * (never attempted).
   */
  deadlineEscrows: Escrow[];
  /**
   * `expiredEscrows` selection over {@link DemoResult.deadlineEscrows}
   * on the fixed demo `now`, captured before the executor ran: the
   * unexpirable and expirable escrows, in batch order.
   */
  deadlineExpiredSelected: Escrow[];
  /**
   * `staleEscrows` selection over the same deadline batch on the
   * same fixed `now` and budgets, also captured before the executor
   * ran: just the stale-only escrow — a disjoint subset from
   * {@link DemoResult.deadlineExpiredSelected}.
   */
  deadlineStaleSelected: Escrow[];
  /**
   * Per-escrow outcomes of `expireOverdueEscrows` over the deadline
   * batch, in batch order: the DISPUTED escrow first as
   * `{expired: false, unexpirable: true}`, then the FUNDED escrow expired —
   * the first entry's classification did not block the second.
   */
  deadlineExpireResults: ExpireOverdueResult[];
  /**
   * Audit-entry citations for the deadline watchdog execution
   * (backlog #615): one per attempted escrow, in batch order — the
   * successful FUNDED expiry cites its EXPIRE entry (seq/from/to/at,
   * identical to the escrow history's last entry); the unexpirable
   * DISPUTED attempt cites no entry, because nothing was dispatched
   * for it. A reader can cite the expiry from this field
   * alone, without re-reading `escrow.history`.
   */
  deadlineExpireEntryRefs: Array<{
    escrowId: string;
    entry: EscrowHistoryEntry | undefined;
  }>;
  /**
   * Per-escrow outcomes of the `actOnStaleEscrows` dry run (backlog
   * #1494) over {@link DemoResult.watchdogEscrows}, rehearsed BEFORE
   * the live action ran: one entry, wouldAct true, acted false, no
   * error, no entry — the rehearsal predicted exactly the live
   * attempted set.
   */
  staleActionDryRunResults: StaleEscrowActionResult[];
  /**
   * True when the stale-axis dry run left every watchdog escrow
   * untouched: same state and same history length before and after
   * the rehearsal.
   */
  staleDryRunUnchanged: boolean;
  /**
   * Per-escrow outcomes of the `expireOverdueEscrows` dry run
   * (backlog #1494) over {@link DemoResult.deadlineEscrows},
   * rehearsed BEFORE the live executor ran: the DISPUTED escrow as
   * `{wouldExpire: false, unexpirable: true}`, the FUNDED escrow as
   * `{wouldExpire: true}` — both with `expired: false` and no entry.
   */
  deadlineExpireDryRunResults: ExpireOverdueResult[];
  /**
   * True when the deadline-axis dry run left every deadline escrow
   * untouched: same state and same history length before and after
   * the rehearsal.
   */
  deadlineDryRunUnchanged: boolean;
  /**
   * True when the dry-run selections on both axes equal the live
   * attempted sets: the rehearsal predicted exactly what the live
   * runs attempted — the point of rehearsing before executing.
   */
  watchdogDryRunMatchesLive: boolean;
  /**
   * `stuckEscrows` selection over {@link DemoResult.deadlineEscrows}
   * on the fixed demo `now`, screened AFTER the executor ran: just
   * the DISPUTED escrow — the FUNDED one is now EXPIRED (terminal)
   * and the stale-only one was never overdue. It must equal the
   * executor's own `unexpirable` list in
   * {@link DemoResult.deadlineExpireResults}.
   */
  deadlineStuckSelected: Escrow[];
  /**
   * True when the stuck escrow kept its state (DISPUTED) and its
   * history length through the dry run and the live executor run:
   * the executor never dispatched for it, so nothing was appended.
   */
  deadlineStuckUnchanged: boolean;
  /**
   * The five stale-patrol escrows (backlog #506), in patrol order
   * (stale, exactly-at-budget, terminal, no-history, unmapped):
   * FUNDED, FUNDED, RELEASED, CREATED, VERIFIED — the notify-only
   * patrol action dispatched nothing, so states and histories are
   * exactly as constructed.
   */
  patrolEscrows: Escrow[];
  /**
   * `staleEscrows` selection over {@link DemoResult.patrolEscrows}
   * under the patrol budgets (CREATED / FUNDED / RELEASED, 7 days
   * each) on the fixed demo `now`: just the stale FUNDED escrow —
   * exactly-at-budget, terminal, no-history and unmapped-state
   * escrows are all excluded, each for a different pinned reason.
   */
  patrolStaleSelected: Escrow[];
  /**
   * Per-escrow outcomes of `actOnStaleEscrows` running the
   * notify-only patrol action over the patrol batch: one entry, for
   * the stale escrow, acted true.
   */
  patrolStaleActionResults: StaleEscrowActionResult[];
  /** Ids the notify-only patrol action recorded, in action order: just the stale escrow's id. */
  patrolStaleNotifiedIds: string[];
  /**
   * Exact error of `staleEscrows` called with an unknown state name
   * in the budget map (`invalid maxAgeByState: unknown state
   * "BOGUS"`) — configuration is validated fail-fast before any
   * escrow is read.
   */
  patrolStaleConfigError: string;
  /** `allowedEvents(state)` for every state, in transition-table order. */
  allowedEventsByState: Array<{ state: EscrowState; events: EscrowEvent[] }>;
  /** `allowedEvents` for the main escrow's RELEASED state — the empty list. */
  mainEscrowAllowedEvents: EscrowEvent[];
  /**
   * Deposit traced from the main escrow's audit history alone by
   * `depositAmountFromHistory`: the sum of every FUND amount —
   * the golden 10630, identical to the settlement report's deposit.
   */
  tracedDepositAmount: number;
  /**
   * Error message of `depositAmountFromHistory` on a fixed copy of
   * the main history with every FUND entry removed
   * (`settlement requires a FUND amount for DEMO-ESC-001: no FUND
   * event in the audit history`) — the failure is part of the demo,
   * and the escrow's own history is untouched by the copy.
   */
  noFundDepositError: string;
  /**
   * The fresh escrow of the locked-balance segment (DEMO-ESC-047):
   * funded with the golden 10,630, one PARTIAL_RELEASE tranche of
   * 4,252, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE to the
   * terminal state — the same shape the `lockedBalanceFromHistory`
   * bench corpus pins (backlog #1543).
   */
  lockedBalanceEscrow: Escrow;
  /**
   * `lockedBalanceFromHistory` on that escrow while it is still
   * FUNDED: 6,378 — the golden deposit 10,630 minus the 4,252
   * tranche, exactly the plain `deposit - released` figure while
   * the escrow is open.
   */
  lockedBalanceAfterPartialRelease: number;
  /**
   * `lockedBalanceFromHistory` on that escrow after the terminal
   * RELEASE: 0 — the terminal leg moves the whole remainder out,
   * so the reader reports nothing still locked.
   */
  lockedBalanceAfterRelease: number;
  /**
   * The plain `depositAmountFromHistory - releasedAmountFromHistory`
   * subtraction on the same released history: still 6,378 — the
   * RELEASE entry carries no amount, so the naive figure overstates
   * the balance after a terminal settlement, which is why the
   * reader exists.
   */
  lockedBalanceNaiveAfterRelease: number;
  /**
   * Pure settlement split of the main escrow's golden deposit by
   * `settleRelease` at {@link DEMO_PRO_FEE_BPS} with no referral
   * credits: gross 10630, proFee 531.5, referralCredits 0, net
   * 10098.5 — the parts sum back to the gross exactly, and the
   * split is identical to the settlement embedded in the main
   * report (the report derives its RELEASE payout from this same
   * function on this same deposit).
   */
  releaseSettlement: Settlement;
  /**
   * Pure settlement split of the main escrow's golden deposit by
   * `settleReleaseCents` at {@link DEMO_PRO_FEE_BPS} with no
   * referral credits: grossCents 1063000, proFeeCents 53150,
   * referralCreditsCents 0, netCents 1009850 — the dollar split
   * ×100 exactly, the recommended path for callers that already
   * hold cents.
   */
  releaseSettlementCents: SettlementCents;
  /**
   * The float-dust twin: 115 cents at 5000 bps fees 58 cents
   * half-up (BigInt), while the dollar twin settles 1.15 at 5000
   * bps to a 0.57 fee — the two paths disagree by a cent on this
   * input, pinned here rather than hidden.
   */
  dustReleaseCents: SettlementCents;
  /** Dollar twin of {@link DemoResult.dustReleaseCents}. */
  dustReleaseDollars: Settlement;
  /**
   * Pure refund of the golden deposit by `settleRefundCents`:
   * depositCents 1063000, sponsorCents 1063000, every other party
   * 0, totalOutflowCents 1063000, balanced true — a refund
   * charges no fee, the same as the dollar path.
   */
  refundSettlementCents: RefundSettlementCents;
  /**
   * Partial release of the golden deposit in whole cents, in two
   * tranches — 425200 then the remaining 637800 at
   * {@link DEMO_PRO_FEE_BPS}: fees 21260 + 31890 and nets 403940
   * + 605910, summing back to the single-release cents split.
   */
  partialReleaseCentsFirst: PartialSettlementCents;
  /** Second tranche of {@link DemoResult.partialReleaseCentsFirst}. */
  partialReleaseCentsSecond: PartialSettlementCents;
  /**
   * The exact fail-fast wording when a cents tranche releases
   * more than the locked gross: `releasedCents must not exceed
   * grossCents`.
   */
  centsOverReleaseError: string;
  /**
   * The staged top-up escrow (DEMO-ESC-025) after the segment's
   * chain ran: funded twice (the golden 10630, then the 2000
   * top-up on the FUNDED self-loop), then SUBMIT_MILESTONE ->
   * VERIFY_PASS -> RELEASE — RELEASED with 5 audit entries.
   */
  topupEscrow: Escrow;
  /**
   * Deposit traced from the top-up escrow's audit history alone by
   * `depositAmountFromHistory`: the sum of the two FUND amounts,
   * {@link DEMO_TOPUP_DEPOSIT} (12630) — the staged-funding
   * deposit the report build corroborates.
   */
  topupTracedDeposit: number;
  /**
   * Pure settlement split of the staged deposit by
   * `settleRelease` at {@link DEMO_PRO_FEE_BPS} with no referral
   * credits: gross 12630, proFee 631.5, referralCredits 0, net
   * 11998.5 — the same split the top-up settlement report below
   * was built on.
   */
  topupSettlement: Settlement;
  /**
   * Released settlement report of the staged top-up escrow: the
   * four party nets (sponsor −12630 / creator +11998.50 /
   * platform +631.50 / referrer 0) conserve the deposit exactly
   * — inflows sum to 12630 and every part of the deposit is
   * accounted for.
   */
  topupReport: SettlementReport;
  /**
   * The arbitrated-split escrow (DEMO-ESC-045) after the segment's
   * chain ran: funded with the golden deposit, milestone submitted,
   * verification failed (DISPUTED), then split 70/30 by a 2-of-3
   * quorum — RELEASED with 4 audit entries, the last an
   * ARBITRATE_SPLIT carrying the split on `splitCents`.
   */
  arbitrationSplitEscrow: Escrow;
  /**
   * Pure settlement of the arbitrated split by
   * `settleArbitrationSplitCents` at {@link DEMO_PRO_FEE_BPS} with
   * no referral credits: grossCents 1,063,000, creatorCents
   * 744,100, sponsorCents 318,900, proFeeCents 37,205,
   * referralCreditsCents 0, creatorNetCents 706,895,
   * totalOutflowCents 1,063,000, balanced true — the four party
   * amounts conserve the gross exactly.
   */
  arbitrationSplitSettlement: ArbitrationSplitSettlementCents;
  /**
   * The settlement report built over the split escrow (backlog
   * #1535): outcome `"split"`, `splitSettlement` the dollar twin of
   * the cents split above (gross 10,630, creator 7,441, sponsor
   * 3,189, proFee 372.05, referralCredits 0, creatorNet 7,068.95,
   * totalOutflow 10,630, balanced true), party rows sponsor
   * 3,189 in / 10,630 out, creator 7,068.95 in, platform 372.05 in,
   * referrer 0 — the report, not a restated full release, is the
   * settlement record.
   */
  arbitrationSplitReport: SettlementReport;
  /**
   * NDJSON export of the main escrow's audit history by
   * `historyToNdjson`: 4 lines, one JSON entry per line in seq
   * order, every line `\n`-terminated (including the last).
   */
  historyNdjson: string;
  /** Number of NDJSON lines in {@link DemoResult.historyNdjson}: 4. */
  historyNdjsonLineCount: number;
  /**
   * First NDJSON line of {@link DemoResult.historyNdjson}: the
   * canonical JSON of the FUND entry (seq 1, CREATED -> FUNDED).
   */
  historyNdjsonFirstLine: string;
  /**
   * Entries read back from {@link DemoResult.historyNdjson} by
   * `historyFromNdjson`: identical to the main escrow's history
   * verbatim — 4 entries, seq 1 -> 4 continuous, the final entry
   * landing in RELEASED.
   */
  historyNdjsonRoundTripped: EscrowHistoryEntry[];
  /**
   * The closing segment's funded escrow (DEMO-ESC-010), after the
   * three `isOverdue` judgements ran: still FUNDED with its fixed
   * deadline set — the judgement is advisory and dispatched
   * nothing, so its history still holds the single FUND entry.
   */
  overdueCheckEscrow: Escrow;
  /**
   * `isOverdue(overdueCheckEscrow, now)` at the three fixed
   * instants, in order: before the deadline (false), exactly at
   * the deadline (true — the >= boundary counts as overdue), and
   * after it (true). Hand-pinned in the fixture comment above and
   * cross-checked against test/deadline.test.ts's boundary case.
   */
  overdueChecks: Array<{ at: string; overdue: boolean }>;
  /**
   * Full `stateDiagram()` Mermaid block text (no trailing
   * newline): 26 lines — the fenced stateDiagram-v2 block the
   * README embeds verbatim, rendered from `transitionTable()`.
   */
  stateDiagramText: string;
  /**
   * Edge lines inside {@link DemoResult.stateDiagramText}: the
   * 19 transition edges, equal to `transitionTable().length`.
   */
  stateDiagramEdgeCount: number;
  /**
   * `readmeDiagramInSync()` verdict on this repo's README:
   * `true` — README.md embeds the exact `stateDiagram()`
   * block generated in the segment above (no diagram drift).
   * Hand-pinned in the segment comment and cross-checked
   * against test/diagram.test.ts.
   */
  readmeDiagramInSync: boolean;
  /**
   * Entries `parseEscrowHistory()` returns for the main escrow's
   * JSON-serialized history, parsed standalone (no `Escrow`
   * instance involved): identical to the main escrow's history
   * verbatim — 4 entries, seq 1 -> 4 continuous, the final entry
   * landing in RELEASED.
   */
  parsedHistoryEntries: EscrowHistoryEntry[];
  /**
   * Error message of `parseEscrowHistory()` on a detached copy
   * of that serialized history whose middle entry (seq
   * {@link DEMO_PARSED_HISTORY_TAMPERED_SEQ}) carries the
   * rewritten note {@link DEMO_PARSED_HISTORY_TAMPERED_NOTE}:
   * exactly {@link DEMO_PARSED_HISTORY_TAMPER_ERROR} — the
   * tampered entry's stored hash no longer recomputes. The
   * escrow's own history is untouched by the copy.
   */
  parsedHistoryTamperError: string;
  /**
   * The main escrow rebuilt from its history alone by
   * `Escrow.fromHistory(id, history)` in the closing segment:
   * same id, same RELEASED state, and a history identical to
   * the main escrow's verbatim — 4 entries, seq 1 -> 4
   * continuous, hash chain re-verified on rebuild.
   */
  historyRebuiltEscrow: Escrow;
  /**
   * Deadline of {@link DemoResult.historyRebuiltEscrow}:
   * `undefined` — NOT restored, even though the main escrow
   * carries {@link DEMO_REBUILT_DEADLINE} at rebuild time.
   * A bare history carries no deadline (it lives only in the
   * snapshot envelope), which is the honest `fromHistory`
   * trade-off the closing segment pins.
   */
  historyRebuiltDeadline: string | undefined;
  /**
   * Snapshot of the main escrow taken by `toJSON()` in the
   * closing segment: `v: 1`, id + RELEASED state + the 4
   * history entries + the fixed deadline — no
   * `idempotencyKeys` / `rolePolicy` fields, because the main
   * escrow consumed no keys and carries no policy, so both
   * keep their absent legacy shape.
   */
  escrowSnapshot: EscrowSnapshot;
  /**
   * UTF-8 byte count of the serialized
   * {@link DemoResult.escrowSnapshot}:
   * {@link DEMO_SNAPSHOT_SERIALIZED_BYTES} (1,344) — the size
   * of the persistence envelope a document store would keep.
   */
  snapshotJsonBytes: number;
  /**
   * The main escrow restored by `Escrow.fromJSON()` from the
   * parsed serialization of {@link DemoResult.escrowSnapshot}
   * in the closing segment: same id, same RELEASED state, and
   * a history identical to the main escrow's verbatim.
   */
  snapshotRestoredEscrow: Escrow;
  /**
   * Deadline of {@link DemoResult.snapshotRestoredEscrow}:
   * {@link DEMO_REBUILT_DEADLINE} — RESTORED, in contrast to
   * {@link DemoResult.historyRebuiltDeadline}: the snapshot
   * envelope carries the deadline (and the consumed
   * idempotency-key set) that a bare history cannot.
   */
  snapshotRestoredDeadline: string | undefined;
  /**
   * Full `transitionTableJson()` canonical JSON text: the
   * machine-readable form of the same transition table the
   * state-diagram segment renders for humans — 2-space
   * indent, exactly one trailing newline, byte-identical to
   * the committed snapshot
   * `test/__snapshots__/transitionTable.snapshot.json`.
   */
  transitionTableJsonText: string;
  /**
   * UTF-8 byte count of
   * {@link DemoResult.transitionTableJsonText}:
   * {@link DEMO_TRANSITION_TABLE_JSON_BYTES} (1,580).
   */
  transitionTableJsonBytes: number;
  /**
   * Edges parsed back from
   * {@link DemoResult.transitionTableJsonText} with
   * `JSON.parse`: identical to `transitionTable()` edge for
   * edge — every `from` / `event` / `to` triple in order.
   */
  transitionTableEdges: TransitionEdge[];
  /**
   * Number of edges in {@link DemoResult.transitionTableEdges}:
   * {@link DEMO_TRANSITION_TABLE_EDGE_COUNT} (19), equal to
   * `transitionTable().length`.
   */
  transitionTableEdgeCount: number;
  /**
   * Legal amounts the closing money-guard segment ran
   * through `assertNonNegativeMoney("amount", …)`:
   * {@link DEMO_MONEY_GUARD_LEGAL_AMOUNTS} — every one
   * passed without throwing.
   */
  moneyGuardLegalAmounts: readonly number[];
  /**
   * Rejections from the closing money-guard segment, in
   * corpus order: each illegal amount with the exact
   * error message the guard threw for it
   * ({@link DEMO_MONEY_GUARD_ERROR}).
   */
  moneyGuardRejections: Array<{ value: number; message: string }>;
  /**
   * The closing deposit-cap segment's branch escrow
   * ({@link DEMO_DEPOSIT_CAP_ESCROW_ID}, `maxDeposit` pinned at
   * {@link DEMO_DEPOSIT_CAP_MAX}), after all three fixed
   * dispatches ran: FUNDED with 2 history entries — the
   * over-cap attempt left no audit residue.
   */
  depositCapEscrow: Escrow;
  /**
   * Locked total on {@link DemoResult.depositCapEscrow} after the
   * segment: {@link DEMO_DEPOSIT_CAP_LOCKED_TOTAL} — the
   * boundary top-up landed exactly on the cap (cent-precision
   * comparison), and the rejected attempt contributed nothing.
   */
  depositCapLockedTotal: number;
  /**
   * The exact error message the rejected over-cap FUND dispatch
   * threw ({@link DEMO_DEPOSIT_CAP_OVERFUND_ERROR}), hand-pinned
   * from the documented deposit-cap wording in
   * src/stateMachine.ts and cross-checked against
   * test/maxDeposit.test.ts.
   */
  depositCapOverfundError: string;
  /**
   * The closing state-visit-budget segment's branch escrow
   * ({@link DEMO_VISIT_BUDGET_ESCROW_ID}, `maxVisitsByState`
   * pinned at `{ FUNDED: DEMO_VISIT_BUDGET_CAP }`), after the
   * fixed dispatches ran: MILESTONE_SUBMITTED with 4 history
   * entries — the second round's PARTIAL_RELEASE was refused
   * by the budget and left no audit residue.
   */
  visitBudgetEscrow: Escrow;
  /**
   * The FUNDED visit budget of the segment:
   * {@link DEMO_VISIT_BUDGET_CAP} — the first FUND spent one
   * visit, the first milestone round spent the second.
   */
  visitBudgetCap: number;
  /**
   * `visitCount("FUNDED")` on {@link DemoResult.visitBudgetEscrow}
   * after the segment: 2 of 2 — the budget is spent, which is why
   * the second round's PARTIAL_RELEASE was refused.
   */
  visitBudgetVisits: number;
  /**
   * Locked total on {@link DemoResult.visitBudgetEscrow} after the
   * segment: {@link DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS} — the
   * single accepted tranche (100) came off the 10000 funding, and
   * the rejected attempt contributed nothing.
   */
  visitBudgetLockedAfterReject: number;
  /**
   * The exact error message the rejected second-round
   * PARTIAL_RELEASE threw ({@link DEMO_VISIT_BUDGET_ERROR}),
   * hand-pinned from the documented visit-budget wording in
   * src/stateMachine.ts and cross-checked against
   * test/stateVisitBudget.test.ts.
   */
  visitBudgetError: string;
  /**
   * State of {@link DemoResult.visitBudgetEscrow} after the
   * rejected PARTIAL_RELEASE: MILESTONE_SUBMITTED — the second
   * round's SUBMIT_MILESTONE had already landed there, and the
   * refusal changed nothing.
   */
  visitBudgetStateAfterReject: EscrowState;
  /**
   * History length of {@link DemoResult.visitBudgetEscrow} after
   * the rejected PARTIAL_RELEASE: 4 — FUND, SUBMIT_MILESTONE,
   * PARTIAL_RELEASE, SUBMIT_MILESTONE; the refused dispatch
   * appended nothing.
   */
  visitBudgetHistoryLengthAfterReject: number;
  /**
   * The closing state-visit-budget segment's control escrow
   * ({@link DEMO_VISIT_BUDGET_DEFAULT_ESCROW_ID}, no budget),
   * after the same three milestone rounds ran: FUNDED with 7
   * history entries — the library default is unlimited.
   */
  visitBudgetDefaultEscrow: Escrow;
  /**
   * `visitCount("FUNDED")` on
   * {@link DemoResult.visitBudgetDefaultEscrow} after the segment:
   * {@link DEMO_VISIT_BUDGET_DEFAULT_VISITS} — the first FUND
   * plus one re-entry per milestone round, uncapped.
   */
  visitBudgetDefaultVisits: number;
  /**
   * Locked total on {@link DemoResult.visitBudgetDefaultEscrow}
   * after the segment:
   * {@link DEMO_VISIT_BUDGET_DEFAULT_LOCKED_TOTAL} — three
   * accepted tranches of 100 came off the 10000 funding.
   */
  visitBudgetDefaultLockedTotal: number;
  /**
   * History length of {@link DemoResult.visitBudgetDefaultEscrow}
   * after the segment:
   * {@link DEMO_VISIT_BUDGET_DEFAULT_HISTORY_LENGTH} — FUND plus
   * two entries per milestone round, three rounds.
   */
  visitBudgetDefaultHistoryLength: number;
  /**
   * The remaining-visit-budget section's branch escrow
   * ({@link DEMO_REMAINING_VISITS_ESCROW_ID}, `maxVisitsByState`
   * pinned at `{ FUNDED: DEMO_VISIT_BUDGET_CAP }`), after the
   * fixed dispatches ran: MILESTONE_SUBMITTED with 4 history
   * entries — the second round's PARTIAL_RELEASE was refused at
   * exactly 0 remaining and left no audit residue.
   */
  remainingVisitsEscrow: Escrow;
  /**
   * `remainingVisits("FUNDED")` on
   * {@link DemoResult.remainingVisitsEscrow} at construction:
   * {@link DEMO_VISIT_BUDGET_CAP} — 0 used + 2 remaining =
   * budget 2.
   */
  remainingVisitsInitialFunded: number;
  /**
   * `remainingVisits("FUNDED")` on
   * {@link DemoResult.remainingVisitsEscrow} after the FUND:
   * 1 — the first FUND spent one visit (1 used + 1 remaining
   * = 2).
   */
  remainingVisitsAfterFund: number;
  /**
   * `remainingVisits("FUNDED")` on
   * {@link DemoResult.remainingVisitsEscrow} after the first
   * milestone round: 0 — the PARTIAL_RELEASE back to FUNDED
   * spent the second visit (2 used + 0 remaining = 2).
   */
  remainingVisitsAfterFirstRound: number;
  /**
   * `remainingVisits("FUNDED")` on
   * {@link DemoResult.remainingVisitsEscrow} after the rejected
   * second-round PARTIAL_RELEASE: still 0 — the refusal appended
   * nothing, so the reading is unchanged.
   */
  remainingVisitsAfterReject: number;
  /**
   * `remainingVisits("CREATED")` on
   * {@link DemoResult.remainingVisitsEscrow} at construction:
   * Infinity — CREATED carries no budget, so it is unlimited
   * (unlimited is not uncounted: the initial visit still
   * counts).
   */
  remainingVisitsUnbudgetedCreated: number;
  /**
   * `remainingVisits("MILESTONE_SUBMITTED")` on
   * {@link DemoResult.remainingVisitsEscrow} at construction:
   * Infinity — MILESTONE_SUBMITTED carries no budget either.
   */
  remainingVisitsUnbudgetedMilestoneSubmitted: number;
  /**
   * `remainingVisits("FUNDED")` on
   * {@link DemoResult.visitBudgetDefaultEscrow} after the
   * segment: Infinity — the control escrow has no budget, so
   * FUNDED stays unlimited after 4 visits.
   */
  remainingVisitsDefaultFunded: number;
  /**
   * The exact error message the rejected second-round
   * PARTIAL_RELEASE threw ({@link DEMO_VISIT_BUDGET_ERROR}),
   * hand-pinned from the documented visit-budget wording in
   * src/stateMachine.ts and cross-checked against
   * test/stateVisitBudget.test.ts — the same error the
   * visit-budget segment above refused with, at the same 0.
   */
  remainingVisitsError: string;
  /**
   * State of {@link DemoResult.remainingVisitsEscrow} after the
   * rejected PARTIAL_RELEASE: MILESTONE_SUBMITTED — the second
   * round's SUBMIT_MILESTONE had already landed there, and the
   * refusal changed nothing.
   */
  remainingVisitsStateAfterReject: EscrowState;
  /**
   * History length of {@link DemoResult.remainingVisitsEscrow}
   * after the rejected PARTIAL_RELEASE: 4 — FUND,
   * SUBMIT_MILESTONE, PARTIAL_RELEASE, SUBMIT_MILESTONE; the
   * refused dispatch appended nothing.
   */
  remainingVisitsHistoryLengthAfterReject: number;
  /**
   * Locked total on {@link DemoResult.remainingVisitsEscrow}
   * after the segment:
   * {@link DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS} — the single
   * accepted tranche (100) came off the 10000 funding, and the
   * rejected attempt contributed nothing.
   */
  remainingVisitsLockedAfterReject: number;
  /**
   * The closing segment's branch escrow
   * ({@link DEMO_SUBSCRIBE_ESCROW_ID}), after all three fixed
   * dispatches ran: VERIFIED with 3 history entries — the
   * third dispatch landed after unsubscribe.
   */
  subscribeEscrow: Escrow;
  /**
   * Notifications the collecting listener received, in
   * dispatch order: exactly the first two dispatches
   * (FUND seq 1, SUBMIT_MILESTONE seq 2), each matching the
   * audit entry with the same seq.
   */
  subscribeNotifications: Array<{
    event: EscrowEvent;
    from: EscrowState;
    to: EscrowState;
    seq: number;
  }>;
  /**
   * True when every notification in
   * {@link DemoResult.subscribeNotifications} equals the
   * branch escrow's audit entry with the same seq
   * (event / from / to all equal).
   */
  subscribeMatchesHistory: boolean;
  /**
   * Notification count after unsubscribe + one further
   * dispatch: still 2 — the post-unsubscribe dispatch
   * produced zero new notifications.
   */
  subscribeCountAfterUnsubscribe: number;
  /**
   * The closing segment's funded escrow
   * ({@link DEMO_CLEAR_DEADLINE_ESCROW_ID}), after its
   * fixed deadline was cleared: still FUNDED with 1
   * history entry and no deadline — clearing dispatches
   * nothing.
   */
  deadlineClearEscrow: Escrow;
  /**
   * Deadline of {@link DemoResult.deadlineClearEscrow}
   * before `clearDeadline()` ran:
   * {@link DEMO_CLEAR_DEADLINE_DEADLINE}.
   */
  deadlineClearDeadlineBefore: string | undefined;
  /**
   * `isOverdue(deadlineClearEscrow, CHECK_AT)` before
   * clearing: `true` — the fixed check instant is past
   * the fixed deadline and the escrow is non-terminal.
   */
  deadlineClearOverdueBefore: boolean;
  /**
   * Deadline of {@link DemoResult.deadlineClearEscrow}
   * after `clearDeadline()` ran: `undefined`.
   */
  deadlineClearDeadlineAfter: string | undefined;
  /**
   * `isOverdue(deadlineClearEscrow, CHECK_AT)` after
   * clearing, at the same fixed instant: `false` — with
   * no deadline set an escrow is never overdue.
   */
  deadlineClearOverdueAfter: boolean;
  /**
   * The closing segment's second funded escrow
   * ({@link DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID}),
   * which never carried a deadline, after
   * `clearDeadline()` ran on it: still FUNDED with 1
   * history entry and no deadline — the call was a
   * harmless no-op.
   */
  deadlineClearNoDeadlineEscrow: Escrow;
  /**
   * `isOverdue(deadlineClearNoDeadlineEscrow, CHECK_AT)`:
   * `false`, unchanged by the no-op clear.
   */
  deadlineClearNoDeadlineOverdue: boolean;
  /**
   * Full approval audit trail of the dispute quorum
   * ({@link DemoResult.disputeQuorum}) as `approvalLog()`
   * returns it after the refund: exactly the two fixed
   * votes in record order
   * ({@link DEMO_DISPUTE_APPROVAL_LOG_ENTRIES}) — the
   * pre-restart vote kept its original timestamp through
   * the snapshot round-trip.
   */
  approvalLogEntries: ReadonlyArray<ApprovalLogEntry>;
  /**
   * The final closing segment's expiring quorum (2-of-3,
   * same signer ids, window
   * {@link DEMO_APPROVAL_LOG_WINDOW_MS}), after the fixed
   * clock advanced past the window for its first vote:
   * approvalCount 1, hasQuorum false, trail intact.
   */
  approvalLogExpiryQuorum: Quorum;
  /**
   * Counted approvals of the expiring quorum before the
   * fixed clock advance: 2 (both votes inside the window).
   */
  approvalLogExpiryCountBefore: number;
  /**
   * `hasQuorum()` of the expiring quorum before the
   * advance: `true` — threshold 2 reached.
   */
  approvalLogExpiryHasQuorumBefore: boolean;
  /**
   * Counted approvals of the expiring quorum after the
   * advance to {@link DEMO_APPROVAL_LOG_CHECK_AT}: 1 —
   * the first vote is past the window and no longer
   * counts; `approvals()` is exactly [arb-2].
   */
  approvalLogExpiryCountAfter: number;
  /**
   * `hasQuorum()` of the expiring quorum after the
   * advance: `false` — quorum lost to expiry alone.
   */
  approvalLogExpiryHasQuorumAfter: boolean;
  /**
   * `approvalLog()` of the expiring quorum after the
   * advance: both entries retained with their original
   * timestamps ({@link DEMO_APPROVAL_LOG_ENTRIES}) —
   * expiry never deletes the audit trail.
   */
  approvalLogExpiryLogAfter: ReadonlyArray<ApprovalLogEntry>;
  /**
   * The final closing segment's fresh quorum (2-of-3, same
   * signer ids as the dispute quorum) for approval evidence,
   * after the snapshot round-trip and arb-1's revoke:
   * approvalCount 1, hasQuorum false, approvals exactly
   * [arb-2] — the revoked vote's evidence left with it.
   */
  quorumEvidenceQuorum: Quorum;
  /**
   * `approvalLog()` of the evidence quorum before the
   * snapshot round-trip: exactly
   * {@link DEMO_QUORUM_EVIDENCE_LOG_BEFORE} — arb-1 with
   * evidence {@link DEMO_QUORUM_EVIDENCE_REF}, arb-2
   * without any evidence key.
   */
  quorumEvidenceLogBefore: ReadonlyArray<ApprovalLogEntry>;
  /** Counted approvals of the evidence quorum before the restore: 2. */
  quorumEvidenceCountBefore: number;
  /** `hasQuorum()` of the evidence quorum before the restore: `true`. */
  quorumEvidenceHasQuorumBefore: boolean;
  /**
   * `approvalLog()` of the quorum restored from the JSON
   * round-trip: identical to
   * {@link DEMO_QUORUM_EVIDENCE_LOG_BEFORE} — the evidence
   * survived the restart with its original timestamp.
   */
  quorumEvidenceLogAfterRestore: ReadonlyArray<ApprovalLogEntry>;
  /**
   * `approvalLog()` after arb-1 revokes on the restored
   * quorum: exactly
   * {@link DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE} — only
   * arb-2's evidence-free entry remains.
   */
  quorumEvidenceLogAfterRevoke: ReadonlyArray<ApprovalLogEntry>;
  /** Counted approvals after arb-1 revokes: 1 — below threshold. */
  quorumEvidenceCountAfterRevoke: number;
  /** `hasQuorum()` after the revoke: `false`. */
  quorumEvidenceHasQuorumAfterRevoke: boolean;
  /** `approvals()` after the revoke: exactly [arb-2]. */
  quorumEvidenceApprovalsAfterRevoke: readonly string[];
  /**
   * Result of delivering the main escrow's signed webhook
   * alone to {@link DEMO_SINGLE_DELIVERY_URL} with
   * `deliverSettlementWebhook()`: exactly
   * `{status: 200, attempts: 2}` — the scripted endpoint
   * answered 500 first, so the delivery succeeded only
   * after one retry.
   */
  singleDeliveryResult: WebhookDeliveryResult;
  /**
   * The requests the scripted fake fetch captured during
   * the single-target delivery, in call order: exactly 2,
   * both POSTs to {@link DEMO_SINGLE_DELIVERY_URL} with
   * byte-identical bodies (the canonical body of the demo
   * webhook) and the webhook's signature in `x-signature`.
   */
  singleDeliveryCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }>;
  /**
   * True when the `X-Signature` header captured on the
   * final (successful) attempt verifies over that
   * attempt's captured raw body under the demo secret —
   * the receiver-side check, run the transport-safe way
   * over the wire bytes.
   */
  singleDeliverySignatureVerified: boolean;
  /**
   * Result of delivering the main escrow's signed webhook
   * to the loopback retry endpoint with
   * `deliverSettlementWebhook()`: exactly
   * `{status: 200, attempts: 2}` — the loopback endpoint
   * answered 500 first, so the delivery succeeded only
   * after one genuine HTTP retry.
   */
  eventIdHeaderRetryResult: WebhookDeliveryResult;
  /**
   * The requests the loopback server captured during the
   * X-Event-Id retry delivery, in attempt order: exactly
   * 2, each carrying `X-Event-Id` equal to the main
   * webhook's body eventId, with the raw body and its
   * parsed eventId alongside for the header/body
   * comparison the segment prints.
   */
  eventIdHeaderRetryCalls: Array<{
    path: string;
    status: number;
    eventIdHeader: string;
    body: string;
    bodyEventId: string;
  }>;
  /**
   * Aggregate fan-out outcome of delivering the main
   * report via `deliverSettlementWebhookToMany` to the
   * two loopback endpoints as ONE logical event: 2
   * results in endpoint order, delivered 2 / failed 0 —
   * every endpoint answered 200 on its first attempt.
   */
  eventIdHeaderFanoutResult: DeliverSettlementWebhookToManyResult;
  /**
   * The requests the loopback server captured during the
   * X-Event-Id fan-out, in endpoint order: one per
   * endpoint, each carrying `X-Event-Id` equal to the
   * shared body eventId — the per-endpoint comparison
   * the segment prints.
   */
  eventIdHeaderFanoutCalls: Array<{
    path: string;
    eventIdHeader: string;
    body: string;
    bodyEventId: string;
  }>;
  /**
   * Result of delivering the main escrow's signed webhook
   * alone to {@link DEMO_RETRY_AFTER_DELIVERY_URL} with
   * `deliverSettlementWebhook()`: exactly
   * `{status: 200, attempts: 2}` — the scripted endpoint
   * answered 429 (with the pinned `Retry-After` hint)
   * first, so the delivery succeeded only after the
   * rate-limit retry.
   */
  retryAfterDeliveryResult: WebhookDeliveryResult;
  /**
   * `parseRetryAfter()` on the pinned hint the scripted
   * 429 carried ({@link DEMO_RETRY_AFTER_DELIVERY_HINT}):
   * exactly {@link DEMO_RETRY_AFTER_DELIVERY_HINT_MS} —
   * the hint is genuinely parsed before
   * `maxRetryDelayMs: 0` clamps the wait to zero.
   */
  retryAfterDeliveryHintMs: number | undefined;
  /**
   * The requests the scripted fake fetch captured during
   * the 429 Retry-After delivery, in call order: exactly
   * 2, both POSTs to {@link DEMO_RETRY_AFTER_DELIVERY_URL}
   * with byte-identical bodies (the canonical body of
   * the demo webhook) and the webhook's signature in
   * `x-signature`.
   */
  retryAfterDeliveryCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }>;
  /**
   * True when the `X-Signature` header captured on the
   * re-delivered (successful) attempt verifies over that
   * attempt's captured raw body under the demo secret.
   */
  retryAfterDeliverySignatureVerified: boolean;
  /**
   * Result of delivering the main escrow's signed webhook
   * alone to {@link DEMO_RECORDED_SLEEP_DELIVERY_URL} with
   * `deliverSettlementWebhook()` and a recording `sleepImpl`:
   * exactly `{status: 200, attempts: 2}` — the scripted endpoint
   * answered 429 (with the pinned `Retry-After` hint) first, so
   * the delivery succeeded only after the recorded wait.
   */
  recordedSleepDeliveryResult: WebhookDeliveryResult;
  /**
   * The waits the recording `sleepImpl` observed during the
   * recorded-sleep delivery, in call order: exactly
   * `[5000]` — the parsed 30,000 ms hint clamped by
   * `maxRetryDelayMs: 5000`; the exponential backoff
   * (`backoffMs: 100`) never ran.
   */
  recordedSleepDeliverySleeps: readonly number[];
  /**
   * The requests the scripted fake fetch captured during
   * the recorded-sleep delivery, in call order: exactly 2,
   * both POSTs to {@link DEMO_RECORDED_SLEEP_DELIVERY_URL}
   * with byte-identical bodies (the canonical body of the
   * demo webhook) and the webhook's signature in
   * `x-signature`.
   */
  recordedSleepDeliveryCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }>;
  /**
   * True when the `X-Signature` header captured on the
   * re-delivered (successful) attempt verifies over that
   * attempt's captured raw body under the demo secret.
   */
  recordedSleepDeliverySignatureVerified: boolean;
  /**
   * The final closing segment's source dedupe, after both
   * fixed ids were recorded twice (new, then duplicate):
   * 2 live entries on the fixed clock.
   */
  dedupeSnapshotSource: SettlementEventDedupe;
  /**
   * `checkAndRecord` verdicts of the source dedupe's
   * first sighting of each fixed id, in fixture order:
   * `[false, false]` — both new events.
   */
  dedupeSnapshotFirst: boolean[];
  /**
   * `checkAndRecord` verdicts of the source dedupe's
   * immediate redelivery of each fixed id, in fixture
   * order: `[true, true]` — both duplicates.
   */
  dedupeSnapshotDuplicate: boolean[];
  /**
   * Snapshot exported from the source dedupe by
   * `exportSnapshot()`: exactly `{v: 1, entries}` with
   * the two fixed ids at their original first-seen
   * timestamp ({@link DEMO_DEDUPE_SNAPSHOT_ENTRIES}).
   */
  dedupeSnapshot: SettlementEventDedupeSnapshot;
  /**
   * The dedupe rebuilt by `SettlementEventDedupe.restore()`
   * from the JSON round-trip of
   * {@link DemoResult.dedupeSnapshot}, after the segment's
   * three probe checks ran on it: both fixed ids read as
   * duplicates and the unseen id was recorded — 3 live
   * entries.
   */
  dedupeSnapshotRestored: SettlementEventDedupe;
  /**
   * `stats()` of the restored dedupe captured immediately
   * after the restore, before any probe check ran on it:
   * exactly `{size: 2, hits: 0, misses: 0, evictions: 0}`
   * — the counters restart at zero even though the
   * recorded ids survive.
   */
  dedupeSnapshotStatsAfterRestore: SettlementEventDedupeStats;
  /**
   * `checkAndRecord` verdicts of the restored dedupe for
   * each fixed id, in fixture order: `[true, true]` —
   * the restart did not reopen the dedupe window.
   */
  dedupeSnapshotRestoredSeen: boolean[];
  /**
   * `checkAndRecord` verdict of the restored dedupe for
   * the never-seen id: `false` — a genuinely new event,
   * recorded by the probe.
   */
  dedupeSnapshotRestoredUnseen: boolean;
  /**
   * Error message of `SettlementEventDedupe.restore()` on
   * a detached copy of the snapshot whose `v` was
   * rewritten to 2: exactly
   * {@link DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR}. The
   * exported snapshot object itself still reads `v: 1`.
   */
  dedupeSnapshotTamperedError: string;
  /**
   * The dedupe-clear segment's dedupe, after its final
   * probe ran: the fixed id was re-recorded after the
   * clear — 1 live entry on the fixed clock.
   */
  dedupeClearDedupe: SettlementEventDedupe;
  /**
   * `checkAndRecord` verdict of the clear segment's first
   * sighting of the fixed id: `false` — a new event.
   */
  dedupeClearFirst: boolean;
  /**
   * `checkAndRecord` verdict of the clear segment's
   * immediate redelivery of the fixed id: `true` — a
   * duplicate.
   */
  dedupeClearDuplicate: boolean;
  /**
   * `stats()` of the clear segment's dedupe captured
   * immediately before `clear()`: exactly
   * `{size: 1, hits: 1, misses: 1, evictions: 0}`.
   */
  dedupeClearStatsBefore: SettlementEventDedupeStats;
  /**
   * `stats()` of the clear segment's dedupe captured
   * immediately after `clear()`, before the re-record
   * probe ran: exactly
   * `{size: 0, hits: 0, misses: 0, evictions: 0}` — every
   * recorded id dropped, every counter reset to zero.
   */
  dedupeClearStatsAfterClear: SettlementEventDedupeStats;
  /**
   * `size` of the clear segment's dedupe captured
   * immediately after `clear()`: 0.
   */
  dedupeClearSizeAfterClear: number;
  /**
   * `checkAndRecord` verdict of the clear segment's dedupe
   * for the same fixed id after `clear()`: `false` — the
   * reset made it a new event again, and the probe
   * re-recorded it.
   */
  dedupeClearRerecord: boolean;
  /**
   * `stats()` of the clear segment's dedupe captured after
   * the re-record probe: exactly
   * `{size: 1, hits: 0, misses: 1, evictions: 0}` —
   * counting restarted from zero after the clear.
   */
  dedupeClearStatsAfterRerecord: SettlementEventDedupeStats;
  /**
   * The dedupe-capacity segment's dedupe (maxEntries 3 on
   * a fixed clock), after the segment's six
   * `checkAndRecord` calls: 3 live entries, with the two
   * oldest ids evicted during the segment.
   */
  dedupeCapacityDedupe: SettlementEventDedupe;
  /**
   * `checkAndRecord` verdicts of the capacity segment's
   * six calls, in call order: `[false, true, false,
   * false, false, false]` — the fourth distinct id
   * evicts the oldest, and the evicted id then counts as
   * a new event when seen again (evicting the next
   * oldest).
   */
  dedupeCapacityVerdicts: boolean[];
  /**
   * `stats()` of the capacity segment's dedupe captured
   * after the fifth call (the fourth distinct id,
   * triggering the first eviction): exactly
   * `{size: 3, hits: 1, misses: 4, evictions: 1}`.
   */
  dedupeCapacityStatsAfterEviction: SettlementEventDedupeStats;
  /**
   * `checkAndRecord` verdict of the capacity segment's
   * dedupe for the evicted id after its eviction: `false`
   * — the eviction reopened the window for that id, and
   * the call re-recorded it.
   */
  dedupeCapacityEvictedRerecord: boolean;
  /**
   * `stats()` of the capacity segment's dedupe captured
   * after the final call: exactly
   * `{size: 3, hits: 1, misses: 5, evictions: 2}` —
   * capacity stayed 3, the two oldest ids were evicted.
   */
  dedupeCapacityStatsFinal: SettlementEventDedupeStats;
  /**
   * Error message of constructing a
   * `SettlementEventDedupe` with `maxEntries: 0`:
   * exactly
   * {@link DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR}.
   */
  dedupeCapacityInvalidMaxEntriesError: string;
  /**
   * The final closing segment's branch escrow
   * ({@link DEMO_ONERROR_ESCROW_ID}), after its three
   * fixed dispatches ran under a throwing listener:
   * VERIFIED with 3 history entries — no dispatch failed.
   */
  onErrorEscrow: Escrow;
  /**
   * Reports the collecting `onError` received, in dispatch
   * order: exactly {@link DEMO_ONERROR_EXPECTED_REPORTS} —
   * one per dispatch, each carrying the pinned listener
   * error message and that dispatch's context.
   */
  onErrorReports: Array<{
    message: string;
    event: EscrowEvent;
    from: EscrowState;
    to: EscrowState;
  }>;
  /**
   * The final closing segment's probe escrow
   * ({@link DEMO_ONERROR_PROBE_ESCROW_ID}), whose
   * `onError` itself throws: still FUNDED with 1 history
   * entry after its single fixed dispatch.
   */
  onErrorProbeEscrow: Escrow;
  /**
   * State returned by the probe escrow's FUND dispatch:
   * `"FUNDED"` — a throwing `onError` is swallowed too.
   */
  onErrorProbeState: EscrowState;
  /**
   * Error message of subscribing with a non-function
   * `onError` on the branch escrow: exactly
   * {@link DEMO_ONERROR_INVALID_ERROR}. Nothing was
   * registered — the branch escrow's `listenerCount`
   * still reads 1.
   */
  onErrorInvalidError: string;
  /**
   * The final closing segment's fresh quorum (2-of-3, same
   * signer ids as the dispute quorum), after the revoke /
   * re-approve cycle and both failed revoke probes:
   * approvalCount 2, hasQuorum true, approvals exactly
   * [arb-2, arb-1].
   */
  quorumRevokeQuorum: Quorum;
  /** Counted approvals before the revoke: 2 — threshold reached. */
  quorumRevokeCountBefore: number;
  /** `hasQuorum()` before the revoke: `true`. */
  quorumRevokeHasQuorumBefore: boolean;
  /** Counted approvals after arb-1 revokes: 1 — below threshold. */
  quorumRevokeCountAfterRevoke: number;
  /** `hasQuorum()` after the revoke: `false`. */
  quorumRevokeHasQuorumAfterRevoke: boolean;
  /**
   * `approvals()` after the revoke: exactly [arb-2]; the
   * audit trail likewise keeps only arb-2's entry
   * ({@link DEMO_REVOKE_LOG_AFTER_REVOKE}).
   */
  quorumRevokeApprovalsAfterRevoke: readonly string[];
  /** Counted approvals after arb-1 re-approves: 2 — threshold restored. */
  quorumRevokeCountAfterReapprove: number;
  /** `hasQuorum()` after the re-approval: `true`. */
  quorumRevokeHasQuorumAfterReapprove: boolean;
  /**
   * `approvals()` after the re-approval: exactly
   * [arb-2, arb-1] — the re-voter sorts last, by latest
   * approval.
   */
  quorumRevokeApprovalsAfterReapprove: readonly string[];
  /**
   * `approvalLog()` after the re-approval: exactly
   * {@link DEMO_REVOKE_LOG_FINAL} — arb-2's original entry
   * plus arb-1's fresh re-approval entry.
   */
  quorumRevokeLogFinal: ReadonlyArray<ApprovalLogEntry>;
  /**
   * Error message of revoking the unknown signer
   * {@link DEMO_REVOKE_UNKNOWN_SIGNER}: exactly
   * {@link DEMO_REVOKE_UNKNOWN_ERROR}.
   */
  quorumRevokeUnknownError: string;
  /**
   * Error message of revoking arb-3, a signer that never
   * approved: exactly {@link DEMO_REVOKE_NOT_APPROVED_ERROR}.
   */
  quorumRevokeNotApprovedError: string;
  /**
   * Error message of delivering with an already-aborted
   * signal: exactly {@link DEMO_ABORT_ERROR}.
   */
  abortPreAbortedError: string;
  /**
   * Fake-fetch call count of the pre-aborted delivery:
   * exactly 0 — the abort lands before any attempt.
   */
  abortPreAbortedFetchCalls: number;
  /**
   * Error message of the delivery aborted during its
   * backoff sleep: exactly {@link DEMO_ABORT_ERROR}.
   */
  abortDuringBackoffError: string;
  /**
   * Fake-fetch call count of the backoff-aborted
   * delivery: exactly 1 — the first (500) attempt stands
   * and no retry fires after the abort.
   */
  abortDuringBackoffFetchCalls: number;
  /**
   * The final closing segment's branch escrow
   * (DEMO-ESC-016), after the guarded chain and the
   * unguarded VERIFY_PASS: VERIFIED with 3 history
   * entries.
   */
  expectedSeqEscrow: Escrow;
  /**
   * State returned by the guarded FUND dispatch
   * (`expectedSeq: 0` on the empty history): `"FUNDED"`.
   */
  expectedSeqFundState: EscrowState;
  /** History length after the guarded FUND: exactly 1 (seq 0 -> 1). */
  expectedSeqSeqAfterFund: number;
  /**
   * State returned by the guarded SUBMIT_MILESTONE
   * dispatch (`expectedSeq: 1`): `"MILESTONE_SUBMITTED"`.
   */
  expectedSeqSubmitState: EscrowState;
  /** History length after the guarded SUBMIT_MILESTONE: exactly 2. */
  expectedSeqSeqAfterSubmit: number;
  /**
   * Error message of the stale VERIFY_PASS retry
   * (`expectedSeq: 1` at seq 2): exactly
   * {@link DEMO_EXPECTED_SEQ_STALE_ERROR}.
   */
  expectedSeqStaleError: string;
  /**
   * The branch escrow's state after the stale retry:
   * `"MILESTONE_SUBMITTED"` — the conflict changed
   * nothing.
   */
  expectedSeqStateAfterStale: EscrowState;
  /**
   * The branch escrow's history length after the stale
   * retry: exactly 2 — nothing was appended.
   */
  expectedSeqHistoryLengthAfterStale: number;
  /**
   * Error message of the negative-guard probe
   * (`expectedSeq: -1`): exactly
   * {@link DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR}.
   */
  expectedSeqInvalidNegativeError: string;
  /**
   * Error message of the non-integer-guard probe
   * (`expectedSeq: 1.5`): exactly
   * {@link DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR}.
   */
  expectedSeqInvalidFractionError: string;
  /**
   * State returned by the final VERIFY_PASS dispatched
   * with NO `expectedSeq`: `"VERIFIED"` — omitting the
   * guard preserves the pre-guard behavior.
   */
  expectedSeqUnguardedState: EscrowState;
  /** Final history length of the branch escrow: exactly 3. */
  expectedSeqFinalHistoryLength: number;
  /**
   * The final closing segment's strict branch escrow
   * (DEMO-ESC-017, `requireVerifyEvidence: true`), after
   * the rejected evidence-free VERIFY_PASS and the
   * accepted evidence-carrying one: VERIFIED with 3
   * history entries, the last carrying the pinned
   * evidence reference verbatim.
   */
  verifyEvidenceEscrow: Escrow;
  /**
   * Error message of the evidence-free VERIFY_PASS on
   * the strict escrow: exactly
   * {@link DEMO_VERIFY_EVIDENCE_ERROR}.
   */
  verifyEvidenceError: string;
  /**
   * The strict escrow's state after the rejection:
   * `"MILESTONE_SUBMITTED"` — the gate changed nothing.
   */
  verifyEvidenceStateAfterReject: EscrowState;
  /**
   * The strict escrow's history length after the
   * rejection: exactly 2 — nothing was appended.
   */
  verifyEvidenceHistoryLengthAfterReject: number;
  /**
   * State returned by the VERIFY_PASS dispatched with
   * the pinned evidence reference: `"VERIFIED"`.
   */
  verifyEvidenceVerifiedState: EscrowState;
  /**
   * The evidence recorded verbatim on the strict
   * escrow's VERIFY_PASS audit entry: exactly
   * {@link DEMO_VERIFY_EVIDENCE_REF}.
   */
  verifyEvidenceRecordedEvidence: string;
  /**
   * The default branch escrow (DEMO-ESC-018, flag off),
   * after its evidence-free VERIFY_PASS: VERIFIED with
   * 3 history entries, the last carrying no evidence
   * field — the pre-gate behavior.
   */
  verifyEvidenceDefaultEscrow: Escrow;
  /**
   * State returned by the default escrow's
   * evidence-free VERIFY_PASS: `"VERIFIED"`.
   */
  verifyEvidenceDefaultState: EscrowState;
  /**
   * The final closing segment's strict settlement
   * branch escrow (DEMO-ESC-041,
   * `requireSettlementRef: true`), after the rejected
   * reference-free RELEASE and the accepted
   * reference-carrying one: RELEASED with 4 history
   * entries, the last carrying the pinned
   * settlement reference verbatim.
   */
  settlementRefGateEscrow: Escrow;
  /**
   * Error message of the reference-free RELEASE on
   * the strict settlement escrow: exactly
   * {@link DEMO_SETTLEMENT_REF_GATE_ERROR}.
   */
  settlementRefGateError: string;
  /**
   * The strict settlement escrow's state after the
   * rejection: `"VERIFIED"` — the gate changed
   * nothing.
   */
  settlementRefGateStateAfterReject: EscrowState;
  /**
   * The strict settlement escrow's history length
   * after the rejection: exactly 3 — nothing was
   * appended.
   */
  settlementRefGateHistoryLengthAfterReject: number;
  /**
   * State returned by the RELEASE dispatched with
   * the pinned settlement reference: `"RELEASED"`.
   */
  settlementRefGateReleasedState: EscrowState;
  /**
   * The settlement reference recorded verbatim on
   * the strict settlement escrow's RELEASE audit
   * entry: exactly
   * {@link DEMO_SETTLEMENT_REF_GATE_REF}.
   */
  settlementRefGateRecordedRef: string;
  /**
   * The `fromJSON(toJSON())` restore of the strict
   * settlement escrow, after its own rejected
   * reference-free RELEASE and accepted
   * reference-carrying one: RELEASED with 4 history
   * entries, the last carrying the pinned settlement
   * reference verbatim — the gate survives the
   * snapshot round-trip.
   */
  settlementRefGateRestoredEscrow: Escrow;
  /**
   * Error message of the reference-free RELEASE on
   * the restored settlement escrow: exactly
   * {@link DEMO_SETTLEMENT_REF_GATE_ERROR}.
   */
  settlementRefGateRestoredError: string;
  /**
   * State returned by the restored settlement
   * escrow's RELEASE dispatched with the pinned
   * settlement reference: `"RELEASED"`.
   */
  settlementRefGateRestoredReleasedState: EscrowState;
  /**
   * The settlement reference recorded verbatim on
   * the restored settlement escrow's RELEASE audit
   * entry: exactly
   * {@link DEMO_SETTLEMENT_REF_GATE_REF}.
   */
  settlementRefGateRestoredRecordedRef: string;
  /**
   * The default settlement branch escrow
   * (DEMO-ESC-042, flag off), after its
   * reference-free RELEASE: RELEASED with 4 history
   * entries, the last carrying no settlementRef
   * field — the pre-gate behavior.
   */
  settlementRefGateDefaultEscrow: Escrow;
  /**
   * State returned by the default settlement
   * escrow's reference-free RELEASE: `"RELEASED"`.
   */
  settlementRefGateDefaultState: EscrowState;
  /**
   * The final closing segment's strict refund branch
   * escrow (DEMO-ESC-043, `requireRefundRef: true`),
   * after the rejected reference-free
   * ARBITRATE_REFUND and the accepted
   * reference-carrying one: REFUNDED with 3 history
   * entries, the last carrying the pinned refund
   * reference verbatim.
   */
  refundRefGateEscrow: Escrow;
  /**
   * Error message of the reference-free
   * ARBITRATE_REFUND on the strict refund escrow:
   * exactly {@link DEMO_REFUND_REF_GATE_ERROR}.
   */
  refundRefGateError: string;
  /**
   * The strict refund escrow's state after the
   * rejection: `"DISPUTED"` — the gate changed
   * nothing.
   */
  refundRefGateStateAfterReject: EscrowState;
  /**
   * The strict refund escrow's history length after
   * the rejection: exactly 2 — nothing was appended.
   */
  refundRefGateHistoryLengthAfterReject: number;
  /**
   * State returned by the ARBITRATE_REFUND dispatched
   * with the pinned refund reference: `"REFUNDED"`.
   */
  refundRefGateRefundedState: EscrowState;
  /**
   * The refund reference recorded verbatim on the
   * strict refund escrow's ARBITRATE_REFUND audit
   * entry: exactly {@link DEMO_REFUND_REF_GATE_REF}.
   */
  refundRefGateRecordedRef: string;
  /**
   * The `fromJSON(toJSON())` restore of the strict
   * refund escrow, after its own rejected
   * reference-free ARBITRATE_REFUND and accepted
   * reference-carrying one: REFUNDED with 3 history
   * entries, the last carrying the pinned refund
   * reference verbatim — the gate survives the
   * snapshot round-trip.
   */
  refundRefGateRestoredEscrow: Escrow;
  /**
   * Error message of the reference-free
   * ARBITRATE_REFUND on the restored refund escrow:
   * exactly {@link DEMO_REFUND_REF_GATE_ERROR}.
   */
  refundRefGateRestoredError: string;
  /**
   * State returned by the restored refund escrow's
   * ARBITRATE_REFUND dispatched with the pinned
   * refund reference: `"REFUNDED"`.
   */
  refundRefGateRestoredRefundedState: EscrowState;
  /**
   * The refund reference recorded verbatim on the
   * restored refund escrow's ARBITRATE_REFUND audit
   * entry: exactly {@link DEMO_REFUND_REF_GATE_REF}.
   */
  refundRefGateRestoredRecordedRef: string;
  /**
   * The default refund branch escrow (DEMO-ESC-044,
   * flag off), after its reference-free
   * ARBITRATE_REFUND: REFUNDED with 3 history
   * entries, the last carrying no refundRef field —
   * the pre-gate behavior.
   */
  refundRefGateDefaultEscrow: Escrow;
  /**
   * State returned by the default refund escrow's
   * reference-free ARBITRATE_REFUND: `"REFUNDED"`.
   */
  refundRefGateDefaultState: EscrowState;
  /**
   * The final closing segment's keyed branch escrow
   * (DEMO-ESC-019, `auditKey` set), after the full
   * lifecycle: RELEASED with 4 history entries, every
   * hash an HMAC-SHA256 link under the pinned key.
   */
  auditKeyEscrow: Escrow;
  /**
   * `verifyHistoryChain` verdict on the keyed history
   * under the correct key ({@link DEMO_AUDIT_KEY}):
   * `true` — every HMAC link recomputes.
   */
  auditKeyChainVerified: boolean;
  /**
   * `verifyHistoryChain` verdict on the keyed history
   * under the wrong key ({@link DEMO_AUDIT_WRONG_KEY}):
   * `false` — fail-closed.
   */
  auditKeyWrongKeyVerified: boolean;
  /**
   * `verifyHistoryChain` verdict on the keyed history
   * with NO key: `false` — a keyed chain never
   * verifies keylessly; the two modes fail closed
   * against each other.
   */
  auditKeyNoKeyVerified: boolean;
  /**
   * `verifyHistoryChain` verdict, under the correct
   * key, on a detached copy whose middle
   * (SUBMIT_MILESTONE) entry's note was rewritten:
   * `false` — the stored HMAC no longer recomputes,
   * even for the key holder. The escrow's own history
   * is untouched by the tamper.
   */
  auditKeyTamperedVerified: boolean;
  /** The rewritten note on the tampered copy. */
  auditKeyTamperedNote: string;
  /** History length of the keyed escrow: exactly 4. */
  auditKeyHistoryLength: number;
  /**
   * Per-item results of the keyed-batch section, in
   * batch order: the correct-key keyed escrow and the
   * unkeyed escrow each produce a `released` report,
   * the wrong-key keyed escrow produces an isolated
   * `{escrowId, error}` entry.
   */
  keyedBatchResults: SettlementReportResult[];
  /**
   * Reconciliation summary over
   * {@link DemoResult.keyedBatchResults}: 3 escrows,
   * 2 reports, 1 error; the error entry contributes
   * nothing, so every money total is 21260 and the
   * batch is balanced.
   */
  keyedBatchSummary: SettlementReportsSummary;
  /**
   * Error message of delivering the main webhook to a
   * hanging endpoint with `timeoutMs`
   * {@link DEMO_TIMEOUT_MS} and `retries: 0`: exactly
   * {@link DEMO_TIMEOUT_DELIVERY_ERROR} — the pinned
   * per-attempt timeout text as the last cause after
   * exactly 1 attempt.
   */
  timeoutDeliveryError: string;
  /**
   * Hanging fake-fetch call count of the timed-out
   * delivery: exactly 1 — one attempt, no retries.
   */
  timeoutDeliveryFetchCalls: number;
  /**
   * Error message of delivering with `timeoutMs: 0`:
   * exactly {@link DEMO_TIMEOUT_INVALID_ERROR} — a caller
   * configuration error, thrown before any request.
   */
  timeoutInvalidError: string;
  /**
   * Fake-fetch call count of the illegal-timeout
   * delivery: exactly 0 — validation precedes fetching.
   */
  timeoutInvalidFetchCalls: number;
  /**
   * Result of delivering with the generous
   * {@link DEMO_TIMEOUT_GENEROUS_MS} timeout to an
   * immediately-200 fake: exactly
   * `{status: 200, attempts: 1}` — the unchanged success
   * shape.
   */
  timeoutOkResult: WebhookDeliveryResult;
  /**
   * Fake-fetch call count of the generous-timeout
   * delivery: exactly 1.
   */
  timeoutOkFetchCalls: number;
  /**
   * Result of delivering the main escrow's signed webhook
   * to the loopback retry endpoint with
   * `deliverSettlementWebhook()`: exactly
   * `{status: 200, attempts: 2}` — the loopback endpoint
   * answered 500 first, so the delivery succeeded only
   * after one genuine HTTP retry.
   */
  idempotencyHeaderRetryResult: WebhookDeliveryResult;
  /**
   * The requests the loopback server captured during the
   * Idempotency-Key retry delivery, in attempt order:
   * exactly 2, each carrying `Idempotency-Key` and
   * `X-Event-Id` both equal to the main webhook's body
   * eventId, with the raw body and its parsed eventId
   * alongside for the header/body comparison the
   * segment prints.
   */
  idempotencyHeaderRetryCalls: Array<{
    path: string;
    status: number;
    idempotencyKeyHeader: string;
    eventIdHeader: string;
    body: string;
    bodyEventId: string;
  }>;
  /**
   * The `FeeBreakdown` of the portfolio golden vector
   * (pool 10000, base 600, multiplier 1.0x, loyalty 30,
   * oracle 60): `adjustedBaseFee` 600, `deposit` 10630 —
   * the intermediate the deposit preview line inlines as
   * a bare product, shown here field by field.
   */
  depositBreakdown: FeeBreakdown;
  /**
   * The pinned `FeeInputs` of the fractional-multiplier
   * vector: base 599.99 × 1.25 — raw product 749.9875 —
   * exercising the `round2` rounding on the intermediate.
   */
  fractionalFeeInputs: FeeInputs;
  /**
   * The `FeeBreakdown` of the fractional vector:
   * `adjustedBaseFee` 749.99, `deposit` 10779.99.
   */
  fractionalDepositBreakdown: FeeBreakdown;
  /**
   * The `FeeBreakdownCents` of the portfolio golden vector in whole
   * cents (pool 1,000,000¢, base 60,000¢, multiplier 1.0x, loyalty
   * 3,000¢, oracle 6,000¢): `adjustedBaseFeeCents` 60,000,
   * `depositCents` 1,063,000 — the dollar golden vector ×100, exactly.
   */
  centsDepositBreakdown: FeeBreakdownCents;
  /**
   * The pinned `FeeInputsCents` of the fractional-multiplier vector
   * in whole cents: base 59,999¢ × 1.25 — raw product 74,998.75 —
   * exercising the single rounding in cents.
   */
  fractionalCentsFeeInputs: FeeInputsCents;
  /**
   * The `FeeBreakdownCents` of the fractional vector in whole cents:
   * `adjustedBaseFeeCents` 74,999, `depositCents` 1,077,999 — the
   * dollar fractional vector ×100, exactly.
   */
  fractionalCentsDepositBreakdown: FeeBreakdownCents;
  /**
   * The fee segment's branch escrow
   * ({@link DEMO_FEE_CENTS_CAP_ESCROW_ID}, `maxDeposit` pinned at
   * {@link DEMO_FEE_CENTS_CAP_MAX}), after the refused cents-derived
   * FUND: still CREATED with 0 history entries — the over-cap
   * attempt left no audit residue.
   */
  centsCapEscrow: Escrow;
  /**
   * The exact error message the refused cents-derived FUND threw
   * ({@link DEMO_FEE_CENTS_CAP_OVERFUND_ERROR}), hand-pinned from
   * the documented deposit-cap wording in src/stateMachine.ts.
   */
  centsCapOverfundError: string;
  /**
   * The strict-decimal parse vectors the amount-strings segment
   * prints, in printed order: `"106.30"` -> 10630, `"0.05"` -> 5,
   * `"106"` -> 10600.
   */
  parseMinorUnitsCases: Array<{ input: string; minor: number }>;
  /**
   * The golden deposit as a string: `parseMinorUnits("10630.00")`
   * is 1,063,000 — the same cents the integer-cents segment
   * computed, so the string and the cents paths agree.
   */
  parseMinorUnitsGoldenDeposit: number;
  /**
   * The two rejected amount strings, each pinned to its exact
   * fail-fast wording: `"10.005"` (more than 2 decimal places) and
   * `"abc"` (not a strict decimal amount at all).
   */
  parseMinorUnitsRejected: Array<{ input: string; error: string }>;
  /**
   * The pinned rejection when the fan-out limit demo calls
   * `deliverSettlementWebhookToMany` with 3 endpoints under
   * `maxEndpoints: 2`: exactly
   * {@link DEMO_FANOUT_LIMIT_CAP_ERROR} - the cap throws
   * before any request, so the loopback server records 0
   * requests.
   */
  fanoutLimitCapError: string;
  /**
   * Aggregate fan-out outcome of delivering the main report
   * via `deliverSettlementWebhookToMany` to a fast and a
   * hanging loopback endpoint under
   * `overallDeadlineMs: 1000`: 2 results in endpoint order,
   * delivered 1 / failed 1, `deadlineExceeded: true` - the
   * fast endpoint keeps `{ok: true, attempts: 1, status:
   * 200}` and the hanging endpoint reports the pinned
   * deadline error.
   */
  fanoutLimitDeadlineResult: DeliverSettlementWebhookToManyResult;
  /**
   * The requests the loopback server captured during the
   * fan-out limit segment, in arrival order: exactly 0 for
   * the over-cap call, then exactly 1 fast and 1 hanging
   * request for the deadline call.
   */
  fanoutLimitCalls: Array<{ path: string }>;
  /**
   * Result of delivering the main escrow's signed webhook
   * to {@link DEMO_JITTER_PATH} with
   * `deliverSettlementWebhook()` under
   * `backoffMs: 10, jitterMs: 50, retries: 2`: exactly
   * `{status: 200, attempts: 3}` - the loopback endpoint
   * answered 500 twice before the 200.
   */
  jitterResult: WebhookDeliveryResult;
  /**
   * The backoff waits the recording `setTimeout` wrapper
   * captured during the jittered delivery: exactly 2,
   * inside [10, 60] and [20, 70] respectively. The draws
   * themselves are random, so two runs need not agree on
   * them - only on the intervals.
   */
  jitterSleeps: number[];
  /**
   * Requests the loopback server captured during the
   * jittered delivery: exactly 3, all POSTs to
   * {@link DEMO_JITTER_PATH}.
   */
  jitterCalls: number;
  /**
   * True when the `X-Signature` on the first captured
   * jittered attempt verifies over that attempt's raw
   * body under the demo secret - jitter spreads the
   * waits but never changes the signed payload.
   */
  jitterBodyVerifies: boolean;
  /**
   * Result of delivering the same webhook to
   * {@link DEMO_JITTER_EXACT_PATH} under the same
   * backoff and retries with `jitterMs: 0`: exactly
   * `{status: 200, attempts: 3}` - the opt-in changes
   * nothing when it is off.
   */
  jitterExactResult: WebhookDeliveryResult;
  /**
   * The backoff waits captured during the exact
   * delivery: exactly [10, 20], the pure exponential
   * schedule with no spread.
   */
  jitterExactSleeps: number[];
  /**
   * Requests the loopback server captured during the
   * exact delivery: exactly 3, all POSTs to
   * {@link DEMO_JITTER_EXACT_PATH}.
   */
  jitterExactCalls: number;
  /**
   * True when the `X-Signature` on the first captured
   * exact attempt verifies over that attempt's raw body
   * under the demo secret.
   */
  jitterExactBodyVerifies: boolean;
  /**
   * The mixed scheduler batch, in screening order: the
   * winner, the tie, the later deadline, the overdue
   * escrow, the deadline-less escrow, the terminal escrow,
   * and the due-now escrow (see the scheduler fixture
   * comment above for the pinned verdict on each).
   */
  schedulerEscrowIds: string[];
  /**
   * The escrow `nextEscrowDeadline` picks from the
   * scheduler batch: DEMO-SCHED-01, the first carrier of
   * the earliest upcoming deadline.
   */
  schedulerWinnerId: string;
  /**
   * That escrow's deadline, canonical ISO-8601:
   * 2026-03-12T09:00:00.000Z.
   */
  schedulerWinnerDeadline: string;
  /**
   * True when the control batch of only the four excluded
   * scheduler escrows (terminal, overdue, deadline-less,
   * due-now) returns undefined — the scheduler arms
   * nothing when nothing qualifies.
   */
  schedulerNoCandidate: boolean;
  /**
   * The mixed deadline-warning batch, in screening order: the
   * in-window escrow, the window-edge escrow, the beyond-window
   * escrow, the terminal escrow, the overdue escrow, the
   * deadline-less escrow, and the due-now escrow (see the
   * warning fixture comment above for the pinned verdict on
   * each).
   */
  warningEscrowIds: string[];
  /**
   * The ids `escrowsApproachingDeadline` selects from the
   * warning batch under the 7-day window: DEMO-WARN-01 and
   * DEMO-WARN-02, in input order.
   */
  warningSelectedIds: string[];
  /**
   * The 7-day warning window in milliseconds
   * (DEMO_WARN_WINDOW_MS).
   */
  warningWindowMs: number;
  /**
   * True when the zero-window control over the whole warning
   * batch returns an empty list — with no window, even an
   * in-window deadline is not approaching.
   */
  warningZeroWindowEmpty: boolean;
  /**
   * The mixed batch-filter batch, in screening order: the
   * sponsor-only FUNDED escrow, the both-actors escrow, the
   * anonymous FUNDED escrow, and the twice-sponsor escrow (see
   * the filter fixture comment above for the pinned verdict on
   * each).
   */
  filterEscrows: Escrow[];
  /**
   * The ids `escrowsByActor` selects from the filter batch for
   * "sponsor": DEMO-FILTER-01, DEMO-FILTER-02, DEMO-FILTER-04,
   * in input order — DEMO-FILTER-04 matches exactly once
   * despite two sponsor entries.
   */
  filterSponsorSelectedIds: string[];
  /**
   * The ids `escrowsByActor` selects from the filter batch for
   * "creator": DEMO-FILTER-02 alone.
   */
  filterCreatorSelectedIds: string[];
  /**
   * The ids `escrowsByState` selects from the filter batch for
   * "FUNDED": DEMO-FILTER-01 and DEMO-FILTER-03, in input
   * order — the contrast slice to the actor selections.
   */
  filterFundedSelectedIds: string[];
  /**
   * The ids `escrowsByEvent` selects from the filter batch for
   * "SUBMIT_MILESTONE": DEMO-FILTER-02 and DEMO-FILTER-04, in
   * input order — the event slice: both escrows that ever
   * submitted a milestone, whatever their current state.
   */
  filterSubmittedSelectedIds: string[];
  /**
   * The combined-filter + settlement-aging batch, in screening
   * order: the disputed sponsor escrow, the mid-age sponsor
   * escrow, the fresh creator escrow, and the never-funded
   * escrow (see the aging fixture comment above for the pinned
   * verdict on each).
   */
  agingEscrows: Escrow[];
  /**
   * The ids `escrowsByFilters` selects from the aging batch for
   * { state: "DISPUTED", actor: "sponsor", event: "DISPUTE" }:
   * DEMO-AGING-01 alone — the only escrow that is DISPUTED,
   * sponsor-touched, and ever disputed.
   */
  agingCombinedSelectedIds: string[];
  /**
   * `settlementAging` over the aging batch at the fixed
   * DEMO_STALE_NOW: under 7 days DEMO-AGING-03 (4 days), 7–30
   * days DEMO-AGING-02 (12 days), over 30 days DEMO-AGING-01
   * (36 days), unknown DEMO-AGING-04.
   */
  agingResult: SettlementAgingResult;
  /**
   * The oldest unsettled funds in {@link DemoResult.agingResult}:
   * the first entry of the over-30-day bucket, DEMO-AGING-01.
   */
  agingOldestId: string;
  /**
   * Age in whole days of {@link DemoResult.agingOldestId}: 36.
   */
  agingOldestAgeDays: number;
  /**
   * The settlement-reference screening batch, in screening
   * order: the day-end batch the unreconciled segment already
   * built (DEMO-ESC-001, DEMO-ESC-003, DEMO-ESC-002,
   * DEMO-ESC-037, DEMO-ESC-038) plus the two further escrows
   * this segment drives (DEMO-SETTLEMENT-REF-02 sharing
   * DEMO-ESC-037's ref, DEMO-SETTLEMENT-REF-03 on its own ref).
   */
  settlementRefEscrows: Escrow[];
  /**
   * The ids `escrowsBySettlementRef` selects from the
   * settlement-reference batch for the shared ref
   * wire-2026-03-09-001: DEMO-ESC-037 and
   * DEMO-SETTLEMENT-REF-02, in input order — one transfer
   * settling two escrows.
   */
  settlementRefSharedSelectedIds: string[];
  /**
   * The ids `escrowsBySettlementRef` selects from the
   * settlement-reference batch for the other ref
   * wire-2026-03-10-002: DEMO-SETTLEMENT-REF-03 alone.
   */
  settlementRefOtherSelectedIds: string[];
  /**
   * The ids `escrowsByFilters` selects from the same batch
   * for { settlementRef: "wire-2026-03-09-001" }: identical
   * to {@link DemoResult.settlementRefSharedSelectedIds} —
   * the combined filter's settlementRef axis agrees with the
   * single-axis selector.
   */
  settlementRefFiltersSelectedIds: string[];
  /**
   * True when `escrowsBySettlementRef` for the never-matching
   * ref wire-2026-03-11-999 returns [] — an unknown ref is an
   * empty list, not an error.
   */
  settlementRefNoMatchEmpty: boolean;
  /**
   * The refund-settlement escrow (DEMO-ESC-028): walked to REFUNDED
   * on its own via quorum arbitration, so the `settleRefund`
   * segment has an escrow to point at.
   */
  refundEscrow: Escrow;
  /**
   * `settleRefund({ deposit: 10630 })` on that escrow: sponsor
   * 10630, creator/platform/referrer 0, totalOutflow 10630,
   * balanced true — a refund charges no fee.
   */
  refundSettlement: RefundSettlement;
  /**
   * The golden deposit (10,630) released in two tranches through
   * `settlePartialRelease`: first 4,252 (40%), then the remaining
   * 6,378 — each tranche charged the 5% pro fee on its own
   * released amount only, so the two fees (212.60 + 318.90) sum to
   * the single-release fee 531.50 and the two nets (4,039.40 +
   * 6,059.10) sum to the single-release net 10,098.50.
   */
  partialReleaseGross: number;
  /**
   * `settlePartialRelease({ gross: 10630, released: 4252,
   * proFeeBps: 500 })`: proFee 212.6, net 4039.4, remaining 6378.
   */
  partialReleaseFirst: PartialSettlement;
  /**
   * `settlePartialRelease({ gross: 6378, released: 6378,
   * proFeeBps: 500 })` on the first tranche's remainder: proFee
   * 318.9, net 6059.1, remaining 0 — the release is complete.
   */
  partialReleaseSecond: PartialSettlement;
  /**
   * `settlePartialReleases({ gross: 10630, releases: [4252, 6378],
   * proFeeBps: 500 })` on the same golden deposit: the
   * per-tranche ledger (4252 then 6378) with totals
   * totalReleased 10630, totalProFee 531.5, totalNet 10098.5,
   * remaining 0 — each tranche identical to the matching
   * `settlePartialRelease` call above, so the batch path cannot
   * drift from the single path.
   */
  partialReleasesBatch: PartialReleases;
  /**
   * The cumulative-guard escrow (DEMO-ESC-036): funded on a 1,000
   * gross and left FUNDED — the refused 600 + 600 batch below
   * never touched it.
   */
  partialReleasesGuardEscrow: Escrow;
  /**
   * The pinned rejection for `settlePartialReleases({ gross: 1000,
   * releases: [600, 600], proFeeBps: 500 })`: exactly
   * `cumulative released 1200 exceeds gross 1000 (release 2 of 2:
   * 600 would bring the total to 1200)` — printed as a negative
   * example, never a demo failure.
   */
  partialReleasesGuardError: string;
  /**
   * The partial-release settlement-report escrow (DEMO-ESC-035):
   * funded on the golden deposit and left FUNDED — a partial
   * release is evidence of a slice, not a state change.
   */
  partialReleaseReportEscrow: Escrow;
  /**
   * `buildSettlementReport` on that escrow with `partialRelease:
   * { released: 4252, proFeeBps: 500 }`: outcome
   * "partially-released", remaining 6378, the slice settled per
   * `settlePartialRelease` (proFee 212.6, net 4039.4, identical to
   * `partialReleaseFirst`), the ledger kept over the full deposit
   * (sponsor inflow 6378 / outflow 10630, creator inflow 4039.4,
   * platform inflow 212.6, referrer 0 / 0), totals 10630 / 10630,
   * balanced true.
   */
  partialReleaseReport: SettlementReport;
  /**
   * `reconcileSettlements` over the three demo reports against the
   * four-row external ledger: one matched, one report-only, one
   * ledger-only, one amount mismatch — the four groups, in input
   * order, that a reconciliation run hands to operations.
   */
  reconcileResult: ReconcileSettlementsResult;
  /**
   * The snapshot-comparison escrow (DEMO-ESC-033): funded, then
   * advanced one step to MILESTONE_SUBMITTED between its two
   * snapshots, so the diff has a state change and one appended
   * history entry to report.
   */
  snapshotDiffEscrow: Escrow;
  /**
   * `diffEscrowSnapshots(before, after)` on that escrow: exactly
   * `stateChanged` FUNDED -> MILESTONE_SUBMITTED and
   * `historyAppended` seq 2..2 (the SUBMIT_MILESTONE entry) — no
   * deadline or role-policy change, so no other key appears.
   */
  snapshotDiff: EscrowSnapshotDiff;
  /**
   * `diffEscrowSnapshots(after, after)` on the same snapshot:
   * `{}` — an identical pair reports no change key at all.
   */
  snapshotDiffIdentical: EscrowSnapshotDiff;
  /**
   * The pinned rejection for diffing the escrow's snapshot against
   * a different escrow's snapshot (DEMO-ESC-034): exactly
   * `snapshot diff failed: cannot diff snapshots of different
   * escrows ("DEMO-ESC-033" vs "DEMO-ESC-034")` — printed as a
   * negative example, never a demo failure.
   */
  snapshotDiffCrossIdError: string;
  /**
   * `diffQuorumSnapshots(before, after)` on the quorum-comparison
   * segment's two snapshots: exactly `thresholdChanged` 3 -> 4,
   * `signersChanged` (arb-6 added to arb-1..arb-5), and
   * `maxApprovalAgeMsChanged` 3600000 -> 7200000 — the same two
   * approvals (arb-1, arb-2) at the same fixed timestamps in both
   * snapshots, so no approval key appears and `approvalsChanged`
   * reads false: the charter moved, no vote did.
   */
  quorumSnapshotDiff: QuorumSnapshotDiff;
  /**
   * `diffQuorumSnapshots(after, after)` on the same snapshot:
   * `{ approvalsChanged: false }` — the master switch is always
   * present, so an identical pair reports that one key instead of
   * the empty object `diffEscrowSnapshots` returns.
   */
  quorumSnapshotDiffIdentical: QuorumSnapshotDiff;
  /**
   * The webhook-outbox ledger after the demo's dead-letter run:
   * the billing endpoint's failure record for the main webhook's
   * eventId, after three scripted 500s. Exposed so tests can assert
   * on the ledger itself, not just on the printed counts.
   */
  outbox: SettlementWebhookOutbox;
  /**
   * `outbox.pending()` after the first two recorded failures of
   * the dead-letter pair: exactly one entry — the billing
   * endpoint, the main webhook's eventId, attempts 2 — while
   * `deadLetter()` is still empty.
   */
  outboxPendingAfterTwo: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.deadLetter()` after the first two recorded failures:
   * empty — the pair is still retryable at attempts 2.
   */
  outboxDeadAfterTwo: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.pending()` after the third recorded failure: empty —
   * the pair has left the retryable set.
   */
  outboxPendingAfterThree: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.deadLetter()` after the third recorded failure:
   * exactly one entry — attempts 3, capped at
   * {@link DEMO_OUTBOX_MAX_ATTEMPTS}, `lastError` the exact
   * delivery error
   * {@link DEMO_OUTBOX_DEAD_LAST_ERROR}.
   */
  outboxDeadAfterThree: SettlementWebhookOutboxEntry[];
  /**
   * The recovered event's own signed webhook (same report, demo
   * secret, fixed `at` {@link DEMO_OUTBOX_RECOVERED_AT} and
   * eventId {@link DEMO_OUTBOX_RECOVERED_EVENT_ID}): it fails
   * once, then delivers 200.
   */
  outboxRecoveredWebhook: SettlementWebhook;
  /**
   * `deliverSettlementWebhook` result for the recovered event's
   * successful attempt: `{status: 200, attempts: 1}` — the
   * success the outbox records to clear the pair.
   */
  outboxRecoveredDelivery: WebhookDeliveryResult;
  /**
   * Scripted-fetch call counts for the outbox segment: 3 calls
   * against the dead-letter pair (one per recorded failure, no
   * retries) and 2 against the recovered pair (one failed, one
   * successful).
   */
  outboxDeadFetchCalls: number;
  outboxRecoveredFetchCalls: number;
  /**
   * `outbox.pending()` at the end of the segment: empty — the
   * dead-lettered pair is not pending, and the recovered pair
   * was cleared by its success.
   */
  outboxPendingFinal: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.deadLetter()` at the end of the segment: still
   * exactly the one dead-lettered pair — the recovery cleared
   * only its own pair, never the dead letter.
   */
  outboxDeadFinal: SettlementWebhookOutboxEntry[];
  /**
   * The outbox error-truncation segment (backlog #1307): the
   * 1500-char fixed long error
   * {@link DEMO_OUTBOX_LONG_ERROR} truncated by
   * `truncateOutboxError` to exactly
   * {@link MAX_OUTBOX_ERROR_LENGTH} chars, ending with the
   * {@link DEMO_OUTBOX_ERROR_MARKER} marker; the short error
   * {@link DEMO_OUTBOX_SHORT_ERROR} kept verbatim; and
   * `pending()` of a fresh outbox that recorded the long error —
   * its `lastError` is the truncated form, proving the cap is
   * applied at record time.
   */
  outboxErrorTruncation: {
    truncatedLongError: string;
    shortErrorKept: string;
    ledgerPending: SettlementWebhookOutboxEntry[];
  };
  /**
   * `outbox.deadLetter()` just before the redrive: exactly the
   * one dead-lettered pair — attempts 3, capped at
   * {@link DEMO_OUTBOX_MAX_ATTEMPTS}, `lastError` the exact
   * delivery error {@link DEMO_OUTBOX_DEAD_LAST_ERROR}.
   */
  outboxRedriveDeadBefore: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.pending()` just after the redrive: exactly one entry
   * — the same pair, `attempts` reset to 0, `lastAt` stamped with
   * the redrive time {@link DEMO_OUTBOX_REDRIVE_NOW}, no
   * `lastError` — the old error belonged to the exhausted round.
   */
  outboxRedrivePendingAfter: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.deadLetter()` just after the redrive: empty — the
   * pair left the dead letter.
   */
  outboxRedriveDeadAfter: SettlementWebhookOutboxEntry[];
  /**
   * The exact error redriving the just-redriven (now pending)
   * pair threw ({@link DEMO_OUTBOX_REDRIVE_PENDING_ERROR}):
   * only a dead-lettered pair can be redriven.
   */
  outboxRedrivePendingError: string;
  /**
   * `deliverSettlementWebhook` result for the redelivery after
   * the fix: `{status: 200, attempts: 1}` — the success the
   * outbox records to clear the pair.
   */
  outboxRedriveDelivery: WebhookDeliveryResult;
  /**
   * Scripted-fetch call count for the redrive segment: 1 call
   * against the redriven pair (the single 200 redelivery, no
   * retries).
   */
  outboxRedriveFetchCalls: number;
  /**
   * `outbox.pending()` at the end of the redrive segment: empty
   * — the redriven pair was cleared by its successful
   * redelivery.
   */
  outboxPendingAfterRedrive: SettlementWebhookOutboxEntry[];
  /**
   * `outbox.deadLetter()` at the end of the redrive segment:
   * empty — the dead letter is fully drained.
   */
  outboxDeadAfterRedrive: SettlementWebhookOutboxEntry[];
  /**
   * The retry segment's own ledger (backlog #1205): a fresh
   * `SettlementWebhookOutbox` the runner re-delivers from, so
   * the retry story never disturbs the main outbox's drained
   * ledger above.
   */
  outboxRetryOutbox: SettlementWebhookOutbox;
  /**
   * The live run's summary: attempted 2 (one failed
   * re-delivery, one successful), acknowledged 1, still
   * pending 0, dead letter 0 — the pair is cleared by its 200.
   */
  outboxRetrySummary: SettlementWebhookOutboxRetrySummary;
  /**
   * The stub `deliverOne` calls the live run made, in order:
   * first `{ endpoint, eventId, ok: false }` (the scripted
   * 500), then `{ endpoint, eventId, ok: true }` (the scripted
   * 200). The dry run below adds none.
   */
  outboxRetryDeliverCalls: Array<{
    endpoint: string;
    eventId: string;
    ok: boolean;
  }>;
  /**
   * `outboxRetryOutbox.pending()` right after the live run:
   * empty — the retried pair was acknowledged.
   */
  outboxRetryPendingAfterLive: SettlementWebhookOutboxEntry[];
  /**
   * `outboxRetryOutbox.deadLetter()` right after the live run:
   * empty — no pair exhausted its retries.
   */
  outboxRetryDeadAfterLive: SettlementWebhookOutboxEntry[];
  /**
   * The dry-run rehearsal's summary: attempted 0,
   * acknowledged 0, still pending 1, dead letter 0, with
   * `wouldRetry` listing the one pending pair — the rehearsal
   * delivers nothing and writes nothing.
   */
  outboxRetryDryRunSummary: SettlementWebhookOutboxRetrySummary;
  /**
   * `outboxRetryOutbox.pending()` after the dry run: still
   * exactly the rehearsed pair — attempts 1, `lastError` the
   * exact delivery error — the dry run changed nothing.
   */
  outboxRetryDryRunPendingAfter: SettlementWebhookOutboxEntry[];
  /**
   * The caller-string-length-limits segment's branch escrow
   * ({@link DEMO_LIMITS_ESCROW_ID}), after its single
   * successful FUND (at-cap actor + at-cap idempotency key)
   * and the no-op replay of that same FUND: FUNDED with 1
   * history entry — every over-cap attempt left no residue.
   */
  limitsEscrow: Escrow;
  /**
   * The exact error the overlong-actor FUND threw
   * ({@link DEMO_LIMITS_ACTOR_ERROR}), hand-pinned from the
   * dispatch guard wording and cross-checked against
   * `test/maxActorLength.test.ts`.
   */
  limitsActorError: string;
  /**
   * The exact error the overlong-`eventId` webhook build
   * threw ({@link DEMO_LIMITS_EVENT_ID_ERROR}), hand-pinned
   * from the webhook guard wording and cross-checked against
   * `test/maxEventIdLength.test.ts`.
   */
  limitsEventIdError: string;
  /**
   * The exact error the overlong-id construction threw
   * ({@link DEMO_LIMITS_ESCROW_ID_ERROR}), hand-pinned from
   * the constructor guard wording and cross-checked against
   * `test/maxEscrowIdLength.test.ts`.
   */
  limitsEscrowIdError: string;
  /**
   * The exact error the overlong-evidence `approve()` threw
   * ({@link DEMO_LIMITS_EVIDENCE_ERROR}), hand-pinned from
   * the quorum guard wording and cross-checked against
   * `test/maxQuorumEvidenceLength.test.ts`.
   */
  limitsEvidenceError: string;
  /**
   * The exact error the overlong-key FUND threw
   * ({@link DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR}), hand-pinned
   * from the dispatch guard wording and cross-checked against
   * `test/idempotencyKeyLength.test.ts`.
   */
  limitsIdempotencyKeyError: string;
  /**
   * `verifySettlementWebhook` verdict on the webhook built
   * with the exact at-cap `eventId`
   * ({@link DEMO_LIMITS_AT_LIMIT_EVENT_ID}): `true` — the
   * cap accepts the boundary value and the signature still
   * verifies.
   */
  limitsAtLimitWebhookVerified: boolean;
  /**
   * `approvalCount()` of the limits segment's quorum after
   * the single at-cap-evidence approval: 1 — the overlong
   * evidence was refused before anything was recorded.
   */
  limitsQuorumApprovalCount: number;
  /**
   * The exact error the overlong-note FUND threw
   * ({@link DEMO_LIMITS_NOTE_ERROR}), hand-pinned from the
   * dispatch guard wording and cross-checked against
   * `test/maxNoteLength.test.ts`. The at-cap note is the note
   * on {@link limitsEscrow}'s single FUND entry.
   */
  limitsNoteError: string;
  /**
   * The limits segment's settlement-ref branch escrow
   * ({@link DEMO_LIMITS_REF_ESCROW_ID}): RELEASED with 4
   * history entries — the overlong-ref RELEASE left it
   * VERIFIED, then the at-cap ref released it and is recorded
   * verbatim on the RELEASE entry.
   */
  limitsRefEscrow: Escrow;
  /**
   * The exact error the overlong-`settlementRef` RELEASE threw
   * ({@link DEMO_LIMITS_SETTLEMENT_REF_ERROR}), hand-pinned
   * from the dispatch guard wording and cross-checked against
   * `test/settlementRef.test.ts`.
   */
  limitsSettlementRefError: string;
  /**
   * The event-level RBAC segment's policy escrow
   * ({@link DEMO_ROLE_POLICY_ESCROW_ID}), constructed with the
   * pinned {@link DEMO_ROLE_POLICY}: RELEASED after the
   * allowlisted arbiter arbitrates — every wrong-actor and
   * missing-actor dispatch before it was rejected with no
   * residue.
   */
  rolePolicyEscrow: Escrow;
  /**
   * The segment's pinned policy ({@link DEMO_ROLE_POLICY}):
   * FUND only by sponsor, DISPUTE only by moderator,
   * arbitration only by arbiter.
   */
  rolePolicy: RolePolicy;
  /**
   * The exact error the wrong-actor FUND threw — hand-pinned
   * from the RBAC guard wording in `src/stateMachine.ts` and
   * cross-checked against `test/rbac.test.ts`.
   */
  rolePolicyFundUnauthorizedError: string;
  /**
   * The exact error the actor-less FUND threw — hand-pinned
   * from the same guard wording.
   */
  rolePolicyFundMissingActorError: string;
  /**
   * State of the policy escrow after both rejected FUNDs:
   * CREATED — a rejected dispatch appends nothing.
   */
  rolePolicyStateAfterFundRejects: EscrowState;
  /**
   * History length of the policy escrow after both rejected
   * FUNDs: 0.
   */
  rolePolicyHistoryLengthAfterFundRejects: number;
  /**
   * The exact error the wrong-actor DISPUTE threw — hand-pinned
   * from the RBAC guard wording.
   */
  rolePolicyDisputeUnauthorizedError: string;
  /**
   * The exact error the actor-less DISPUTE threw — hand-pinned
   * from the same guard wording.
   */
  rolePolicyDisputeMissingActorError: string;
  /**
   * State of the policy escrow after both rejected DISPUTEs:
   * VERIFIED — the milestone round trip before it stands.
   */
  rolePolicyStateAfterDisputeRejects: EscrowState;
  /**
   * History length of the policy escrow after both rejected
   * DISPUTEs: 3 (FUND, SUBMIT_MILESTONE, VERIFY_PASS).
   */
  rolePolicyHistoryLengthAfterDisputeRejects: number;
  /**
   * The exact error the wrong-actor ARBITRATE_RELEASE threw —
   * hand-pinned from the RBAC guard wording.
   */
  rolePolicyArbitrateUnauthorizedError: string;
  /**
   * The exact error the actor-less ARBITRATE_RELEASE threw —
   * hand-pinned from the same guard wording.
   */
  rolePolicyArbitrateMissingActorError: string;
  /**
   * State of the policy escrow after both rejected
   * ARBITRATE_RELEASEs: DISPUTED.
   */
  rolePolicyStateAfterArbitrateRejects: EscrowState;
  /**
   * History length of the policy escrow after both rejected
   * ARBITRATE_RELEASEs: 4 (the DISPUTE entry included).
   */
  rolePolicyHistoryLengthAfterArbitrateRejects: number;
  /**
   * The event-level RBAC segment's policy-free escrow
   * ({@link DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID}): driven the
   * same route with no actor at all — RELEASED with 5 history
   * entries, the pre-policy behavior unchanged.
   */
  rolePolicyDefaultEscrow: Escrow;
  /**
   * The settlement-position segment's funded-only escrow
   * ({@link DEMO_SETTLEMENT_POSITION_FUNDED_ID}): FUNDED after
   * the golden 10,630 deposit, never settled.
   */
  settlementPositionFundedEscrow: Escrow;
  /**
   * The segment's partially-released escrow
   * ({@link DEMO_SETTLEMENT_POSITION_PARTIAL_ID}): still FUNDED
   * after one 4,000 PARTIAL_RELEASE tranche.
   */
  settlementPositionPartialEscrow: Escrow;
  /**
   * The segment's released escrow
   * ({@link DEMO_SETTLEMENT_POSITION_RELEASED_ID}): RELEASED
   * after the full milestone round trip.
   */
  settlementPositionReleasedEscrow: Escrow;
  /**
   * `settlementPosition` of the funded-only escrow:
   * `{ funded: 10630, released: 0, refunded: 0, locked: 10630 }`.
   */
  settlementPositionFunded: SettlementPosition;
  /**
   * `settlementPosition` of the partially-released escrow:
   * `{ funded: 10630, released: 4000, refunded: 0, locked: 6630 }` — before
   * any terminal event the triple adds up.
   */
  settlementPositionPartial: SettlementPosition;
  /**
   * `settlementPosition` of the released escrow:
   * `{ funded: 10630, released: 0, refunded: 0, locked: 0 }` — the terminal
   * leg is not a tranche, so after settlement the triple does
   * not add up; read `locked`, not `funded - released`.
   */
  settlementPositionReleased: SettlementPosition;
  /**
   * The NDJSON transport segment's batch: released report,
   * partially-released report (remaining 6378), and the pending
   * escrow's per-entry error, in that order.
   */
  reportsNdjsonResults: SettlementReportResult[];
  /** Plain NDJSON export of {@link reportsNdjsonResults}: 3 lines. */
  reportsNdjsonText: string;
  /** Plain import of {@link reportsNdjsonText}: deep-equals the batch. */
  reportsNdjsonImported: SettlementReportResult[];
  /**
   * Keyed NDJSON export of the same batch under
   * {@link DEMO_REPORTS_NDJSON_AUDIT_KEY}: 3 lines, each carrying
   * `v: 1` and a 64-hex per-line MAC.
   */
  reportsNdjsonKeyedText: string;
  /** Keyed import of {@link reportsNdjsonKeyedText}: deep-equals the batch. */
  reportsNdjsonKeyedImported: SettlementReportResult[];
  /**
   * Rejection of the keyed text with one MAC character flipped on
   * line 1: {@link DEMO_REPORTS_NDJSON_TAMPERED_ERROR}.
   */
  reportsNdjsonTamperedError: string;
  /**
   * The minor-unit conversion segment's round-trips, in printed
   * order: whole 10630 -> 1063000 -> 10630, cents 19.99 -> 1999
   * -> 19.99, negative -19.99 -> -1999 -> -19.99, and the float
   * sum 0.1 + 0.2 (0.30000000000000004) -> 30 -> 0.3, each
   * cent-exact on re-conversion.
   */
  minorUnitConversions: Array<{
    label: string;
    amount: number;
    minorUnits: number;
    roundTripped: number;
  }>;
  /**
   * The `isSettlementComplete` truth table, in printed order:
   * the main RELEASED escrow and the REFUNDED refund escrow read
   * complete (default and `{ exact: true }`), the still-FUNDED
   * pending escrow reads incomplete under both.
   */
  settlementCompleteReadings: Array<{
    escrowId: string;
    state: EscrowState;
    complete: boolean;
    exactComplete: boolean;
  }>;
  /**
   * The arbitration-split segment's dollar settlement of
   * {@link DEMO_ARBITRATION_SPLIT_INPUTS}: creator gross 7441,
   * sponsor 3189, proFee 372.05 on the creator share only,
   * creatorNet 7068.95, totalOutflow 10630, balanced — agreeing
   * with the earlier cents split at exactly x100.
   */
  arbitrationSplitDollarSettlement: ArbitrationSplitSettlement;
  /**
   * The staged partial-releases segment's cents batch over
   * {@link DEMO_PARTIAL_RELEASES_CENTS_INPUTS}: tranches 425200 /
   * 318900 / 318900 with fees 21260 / 15945 / 15945 and nets
   * 403940 / 302955 / 302955, totalReleasedCents 1063000,
   * totalProFeeCents 53150, totalNetCents 1009850,
   * remainingCents 0.
   */
  partialReleasesCentsBatch: PartialReleasesCents;
  /**
   * The batch-totals segment's readings over
   * {@link DEMO_BATCH_TOTALS_INPUTS}, in printed order: per-escrow
   * deposited / locked / released / returned (FUNDED 1000/1000/0/0,
   * RELEASED 2500/0/2500/0, REFUNDED 700/0/200/500, partial FUNDED
   * 400/250/150/0) and the batch totals deposited 4600, locked
   * 1250, released 2850, returned 500.
   */
  batchTotals: {
    escrows: Array<{
      escrowId: string;
      state: EscrowState;
      deposited: number;
      locked: number;
      released: number;
      returned: number;
    }>;
    totalDeposited: number;
    totalLocked: number;
    totalReleased: number;
    totalReturned: number;
  };
  /**
   * The unspecified-currency segment's readings over
   * {@link DEMO_UNSPECIFIED_CURRENCY_INPUTS}: the
   * `UNSPECIFIED_SETTLEMENT_CURRENCY` constant verbatim, the
   * currency-less report's absent `currency` field (read as
   * `null`, with no key on the report), the explicit report's
   * `"USD"`, and the summary's `byCurrency` bucket keys in order
   * (`["UNSPECIFIED", "USD"]`, one report and the golden 10630
   * deposit in each bucket).
   */
  unspecifiedCurrency: {
    constant: string;
    unspecifiedEscrowId: string;
    unspecifiedReportCurrency: string | null;
    unspecifiedBucketReports: number;
    unspecifiedBucketTotalDeposit: number;
    explicitEscrowId: string;
    explicitReportCurrency: string | null;
    explicitBucketReports: number;
    explicitBucketTotalDeposit: number;
    bucketKeys: string[];
  };
  lines: string[];
}

/**
 * Run the demo lifecycle without printing anything, and return the
 * escrow, its settlement report, and the exact lines `main()` prints —
 * so tests can assert on the demo itself, not just on the library.
 */
export async function runDemo(): Promise<DemoResult> {
  const fees = calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });

  const escrow = new Escrow(DEMO_ESCROW_ID);
  const lines: string[] = [
    `Escrow ${escrow.id}: ${escrow.state}`,
    `Deposit preview: ${fees.deposit} (pool ${fees.creatorPool} + base ${fees.baseFee}×${fees.complexityMultiplier} − loyalty ${fees.loyaltyDiscount} + oracle ${fees.oracleFee})`,
    "",
  ];

  // --- Fee breakdown: the adjustedBaseFee intermediate (payments) ---
  // The preview line above inlines `base × multiplier` as a bare
  // product, but the README's fee formula names the rounded
  // intermediate `adjustedBaseFee = round2(baseFee ×
  // complexityMultiplier)` (src/feeCalculator.ts) and the reader can
  // never match the README formula to the breakdown's fields one by
  // one from the preview alone. This segment calls `calculateDeposit`
  // twice: the portfolio golden vector (multiplier 1.0x, no rounding
  // exercised) and a pinned fractional-multiplier vector (1.25x, raw
  // product 599.99 × 1.25 = 749.9875, so `round2` actually rounds).
  // Hand-pinned expectations (see the fixture comment above),
  // asserted HERE, outside the printing: the golden breakdown's
  // `adjustedBaseFee` is exactly 600 and its `deposit` is exactly the
  // sum of its components (10630); the fractional breakdown's
  // `adjustedBaseFee` is exactly 749.99 and its `deposit` is exactly
  // the sum of its components (10779.99) — a changed formula, a
  // rounding regression, or an input drift would fail the demo
  // itself, not just a test. All inputs pinned, no wall clock, no
  // randomness, no network.
  const fractionalFees = calculateDeposit(DEMO_FEE_FRACTIONAL_INPUTS);
  if (
    fees.adjustedBaseFee !== DEMO_FEE_GOLDEN_ADJUSTED_BASE_FEE ||
    fees.deposit !== DEMO_FEE_GOLDEN_DEPOSIT ||
    fees.creatorPool +
      fees.adjustedBaseFee -
      fees.loyaltyDiscount +
      fees.oracleFee !==
      fees.deposit ||
    fractionalFees.adjustedBaseFee !== DEMO_FEE_FRACTIONAL_ADJUSTED_BASE_FEE ||
    fractionalFees.deposit !== DEMO_FEE_FRACTIONAL_DEPOSIT ||
    fractionalFees.creatorPool +
      fractionalFees.adjustedBaseFee -
      fractionalFees.loyaltyDiscount +
      fractionalFees.oracleFee !==
      fractionalFees.deposit
  ) {
    throw new Error(
      "demo fixture broken: calculateDeposit fee breakdown does not match the pinned shape (golden adjustedBaseFee 600 with deposit 10630 as the exact components sum; fractional 1.25x adjustedBaseFee 749.99 with deposit 10779.99 as the exact components sum)",
    );
  }

  // --- Integer cents: the same two vectors, money-safe ---
  // A caller that already holds money as integer cents must never
  // have to round-trip through float dollars: `calculateDepositCents`
  // runs the same formula in whole cents, so its totals must agree
  // with the dollar path ×100 to the cent on both vectors — the
  // golden vector exactly, the fractional vector through Math.round
  // (the dollar side's 10779.99 × 100 is exact in float, and the
  // rounding is pinned here so a dust-level drift would fail the
  // demo itself, not just a test). The fractional vector exercises
  // the single rounding in cents as well (59,999 × 1.25 = 74,998.75
  // → 74,999, matching the dollar side's 749.99). All inputs pinned,
  // no wall clock, no randomness, no network.
  const centsFees = calculateDepositCents(DEMO_FEE_CENTS_INPUTS);
  const fractionalCentsFees = calculateDepositCents(
    DEMO_FEE_FRACTIONAL_CENTS_INPUTS,
  );
  if (
    centsFees.adjustedBaseFeeCents !== DEMO_FEE_CENTS_ADJUSTED_BASE_FEE ||
    centsFees.depositCents !== DEMO_FEE_CENTS_DEPOSIT ||
    centsFees.creatorPoolCents +
      centsFees.adjustedBaseFeeCents -
      centsFees.loyaltyDiscountCents +
      centsFees.oracleFeeCents !==
      centsFees.depositCents ||
    centsFees.depositCents !== fees.deposit * 100 ||
    centsFees.adjustedBaseFeeCents !== fees.adjustedBaseFee * 100 ||
    fractionalCentsFees.adjustedBaseFeeCents !==
      DEMO_FEE_FRACTIONAL_CENTS_ADJUSTED_BASE_FEE ||
    fractionalCentsFees.depositCents !== DEMO_FEE_FRACTIONAL_CENTS_DEPOSIT ||
    fractionalCentsFees.creatorPoolCents +
      fractionalCentsFees.adjustedBaseFeeCents -
      fractionalCentsFees.loyaltyDiscountCents +
      fractionalCentsFees.oracleFeeCents !==
      fractionalCentsFees.depositCents ||
    fractionalCentsFees.depositCents !==
      Math.round(fractionalFees.deposit * 100) ||
    fractionalCentsFees.adjustedBaseFeeCents !==
      Math.round(fractionalFees.adjustedBaseFee * 100)
  ) {
    throw new Error(
      "demo fixture broken: calculateDepositCents integer-cents fee breakdown does not match the pinned shape (golden adjustedBaseFeeCents 60000 with depositCents 1063000 == golden deposit 10630 × 100; fractional 1.25x adjustedBaseFeeCents 74999 with depositCents 1077999 == fractional deposit 10779.99 × 100)",
    );
  }

  // The cents deposit does not fit under a 10,000 cap: funding a
  // fresh maxDeposit-10000 escrow with the cents-derived dollars
  // (1,063,000¢ → $10,630 via /100) is refused with the pinned
  // error and leaves zero history residue — the same cap wording the
  // closing deposit-cap segment pins, here driven by the cents path
  // instead of a hand-written dollar amount.
  const centsCapEscrow = new Escrow(DEMO_FEE_CENTS_CAP_ESCROW_ID, {
    maxDeposit: DEMO_FEE_CENTS_CAP_MAX,
  });
  const centsDepositDollars = centsFees.depositCents / 100;
  let centsCapOverfundError: string | undefined;
  try {
    centsCapEscrow.dispatch(
      "FUND",
      "Cents-derived deposit",
      centsDepositDollars,
      { actor: "sponsor", at: DEMO_FEE_CENTS_CAP_FUND_AT },
    );
  } catch (err) {
    centsCapOverfundError = err instanceof Error ? err.message : String(err);
  }
  if (centsCapOverfundError !== DEMO_FEE_CENTS_CAP_OVERFUND_ERROR) {
    throw new Error(
      `demo fixture broken: cents-derived FUND did not throw the pinned deposit cap exceeded error (got ${JSON.stringify(
        centsCapOverfundError,
      )})`,
    );
  }
  if (
    centsCapEscrow.state !== "CREATED" ||
    centsCapEscrow.history.length !== 0
  ) {
    throw new Error(
      "demo fixture broken: rejected cents-derived FUND left history residue or moved the escrow",
    );
  }
  lines.push(
    "",
    "Fee breakdown (calculateDeposit adjustedBaseFee — the intermediate the preview line inlines as a bare product):",
    `  golden 1.0x: inputs { pool ${fees.creatorPool}, base ${fees.baseFee}, mult ${fees.complexityMultiplier}, loyalty ${fees.loyaltyDiscount}, oracle ${fees.oracleFee} } -> adjustedBaseFee = round2(600 × 1) = ${fees.adjustedBaseFee}; deposit = round2(${fees.creatorPool} + ${fees.adjustedBaseFee} − ${fees.loyaltyDiscount} + ${fees.oracleFee}) = ${fees.deposit} (equals the components sum, exactly)`,
    `  fractional 1.25x: inputs { pool ${fractionalFees.creatorPool}, base ${fractionalFees.baseFee}, mult ${fractionalFees.complexityMultiplier}, loyalty ${fractionalFees.loyaltyDiscount}, oracle ${fractionalFees.oracleFee} } -> raw 599.99 × 1.25 = 749.9875, round2 -> adjustedBaseFee = ${fractionalFees.adjustedBaseFee}; deposit = round2(${fractionalFees.creatorPool} + ${fractionalFees.adjustedBaseFee} − ${fractionalFees.loyaltyDiscount} + ${fractionalFees.oracleFee}) = ${fractionalFees.deposit} (equals the components sum, exactly)`,
    "Integer cents (calculateDepositCents — the money-safe path for callers holding cents):",
    `  golden 1.0x: inputs { pool ${centsFees.creatorPoolCents}¢, base ${centsFees.baseFeeCents}¢, mult ${centsFees.complexityMultiplier}, loyalty ${centsFees.loyaltyDiscountCents}¢, oracle ${centsFees.oracleFeeCents}¢ } -> adjustedBaseFeeCents = round(60000 × 1) = ${centsFees.adjustedBaseFeeCents}; depositCents = ${centsFees.creatorPoolCents} + ${centsFees.adjustedBaseFeeCents} − ${centsFees.loyaltyDiscountCents} + ${centsFees.oracleFeeCents} = ${centsFees.depositCents} (== golden deposit ${fees.deposit} × 100, exactly)`,
    `  fractional 1.25x: inputs { pool ${fractionalCentsFees.creatorPoolCents}¢, base ${fractionalCentsFees.baseFeeCents}¢, mult ${fractionalCentsFees.complexityMultiplier}, loyalty ${fractionalCentsFees.loyaltyDiscountCents}¢, oracle ${fractionalCentsFees.oracleFeeCents}¢ } -> raw 59999 × 1.25 = 74998.75, round -> adjustedBaseFeeCents = ${fractionalCentsFees.adjustedBaseFeeCents}; depositCents = ${fractionalCentsFees.creatorPoolCents} + ${fractionalCentsFees.adjustedBaseFeeCents} − ${fractionalCentsFees.loyaltyDiscountCents} + ${fractionalCentsFees.oracleFeeCents} = ${fractionalCentsFees.depositCents} (== fractional deposit ${fractionalFees.deposit} × 100, exactly)`,
    `  cap check: the cents deposit ${centsFees.depositCents}¢ formats as $${formatMinorUnits(centsFees.depositCents)} and does not fit the ${DEMO_FEE_CENTS_CAP_MAX} cap — FUND ${centsDepositDollars} on a fresh maxDeposit-${DEMO_FEE_CENTS_CAP_MAX} escrow -> "${centsCapOverfundError}" (history unchanged, still CREATED)`,
  );

  // --- Amount strings: the cents path is only half the story ---
  // Reconciliation and CSV-import callers receive amounts as text,
  // and going through `Number()` first silently accepted "10.005"
  // (sub-cent, then rounded by the converter), "1,234.56"
  // (thousands separator), and "1.2e3" (scientific notation) with no
  // single answer for any of them. `parseMinorUnits` is the one
  // strict answer: optional minus, at most 2 decimal places, no
  // separator, no notation, exact integer arithmetic. The three
  // printed vectors are the backlog item's pinned cases, and the
  // golden deposit itself as a string — "10630.00" must parse to the
  // same 1,063,000 the integer-cents segment computed — so a drift
  // in either direction fails fast. Rejected shapes are pinned to
  // their exact fail-fast wording. Any drift fails fast (non-zero
  // demo exit), exactly like the fee segments' hand-written
  // expectations above. All inputs pinned, no wall clock, no
  // randomness, no network.
  const PARSE_MINOR_UNITS_CASES: Array<{ input: string; minor: number }> =
    [
      { input: "106.30", minor: 10630 },
      { input: "0.05", minor: 5 },
      { input: "106", minor: 10600 },
    ];
  const parseMinorUnitsCases = PARSE_MINOR_UNITS_CASES.map(
    ({ input, minor }) => {
      const parsed = parseMinorUnits(input);
      if (parsed !== minor) {
        throw new Error(
          `demo minor-unit parsing segment broken: parseMinorUnits(${JSON.stringify(input)}) is ${parsed}, expected ${minor}`,
        );
      }
      return { input, minor: parsed };
    },
  );
  const parseMinorUnitsGoldenDeposit = parseMinorUnits("10630.00");
  if (parseMinorUnitsGoldenDeposit !== centsFees.depositCents) {
    throw new Error(
      `demo minor-unit parsing segment broken: parseMinorUnits("10630.00") is ${parseMinorUnitsGoldenDeposit}, expected the integer-cents segment's ${centsFees.depositCents}`,
    );
  }
  const PARSE_MINOR_UNITS_REJECTED: Array<{ input: string; error: string }> =
    [
      {
        input: "10.005",
        error:
          'invalid minor units amount: "10.005" is not a strict decimal amount (optional minus, at most 2 decimal places, no thousands separator, no scientific notation)',
      },
      {
        input: "abc",
        error:
          'invalid minor units amount: "abc" is not a strict decimal amount (optional minus, at most 2 decimal places, no thousands separator, no scientific notation)',
      },
    ];
  const parseMinorUnitsRejected = PARSE_MINOR_UNITS_REJECTED.map(
    ({ input, error }) => {
      let caught = "";
      try {
        parseMinorUnits(input);
      } catch (err) {
        caught = err instanceof Error ? err.message : String(err);
      }
      if (caught !== error) {
        throw new Error(
          `demo minor-unit parsing segment broken: parseMinorUnits(${JSON.stringify(input)}) was not rejected as expected, got ${caught || "no error"}`,
        );
      }
      return { input, error: caught };
    },
  );
  lines.push(
    "",
    "Amount strings (parseMinorUnits — the strict decimal-to-cents path for callers holding text):",
    ...parseMinorUnitsCases.map(
      ({ input, minor }) =>
        `  parseMinorUnits(${JSON.stringify(input)}) = ${minor}`,
    ),
    `  golden deposit as text: parseMinorUnits("10630.00") = ${parseMinorUnitsGoldenDeposit} (the same ${centsFees.depositCents}¢ the integer-cents segment computed — the string and the cents paths agree)`,
    `  parseMinorUnits("10.005") rejected: ${parseMinorUnitsRejected[0]!.error} (more than 2 decimal places is a caller error, not a rounded amount)`,
    `  parseMinorUnits("abc") rejected: ${parseMinorUnitsRejected[1]!.error} (not a strict decimal amount at all)`,
  );

  for (const { event, actor, note, at, amount, evidence } of steps) {
    const from = escrow.state;
    const to = escrow.dispatch(event, note, amount, {
      actor,
      at,
      ...(evidence !== undefined ? { evidence } : {}),
    });
    lines.push(`  ${event.padEnd(18)} ${from.padEnd(19)} -> ${to}  (${actor})`);
  }

  const report = buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: fees,
    settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
  });

  lines.push("", `Final state: ${escrow.state} (terminal: ${escrow.isTerminal})`);
  lines.push("History (append-only audit trail):");
  lines.push("  seq  event              from                 -> to                   actor        at");
  for (const h of escrow.history) {
    const amount = h.amount !== undefined ? `  amount ${h.amount}` : "";
    lines.push(
      `  ${String(h.seq).padStart(3)}  ${h.event.padEnd(18)} ${h.from.padEnd(20)} -> ${h.to.padEnd(20)} ${String(h.actor ?? "-").padEnd(12)} ${h.at}${amount}`,
    );
  }
  lines.push("", "Settlement report:");
  lines.push(renderReport(report));

  // --- Settlement report as CSV: renderReportCsv ---
  // The prose report above is for humans; a bookkeeping import must
  // never have to parse it. The same released report renders as CSV
  // next to it, so a caller sees the header, the fixed party row
  // order, and the TOTAL summary row in one place. The demo asserts the
  // CSV's own shape before printing it: the header verbatim, one row
  // per party plus header and TOTAL, and a TOTAL row whose three
  // money columns equal the report's totals (inflow/outflow) and the
  // party nets' sum — a mismatch fails the demo outright instead of
  // printing a plausible-looking but inconsistent export.
  const reportCsv = renderReportCsv(report);
  const reportCsvLines = reportCsv.split("\n");
  const reportCsvTotal = reportCsvLines[reportCsvLines.length - 1]!.split(",");
  const reportCsvNetSum =
    Math.round(report.parties.reduce((sum, p) => sum + p.net, 0) * 100) / 100;
  if (
    reportCsvLines[0] !== "escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net" ||
    reportCsvLines.length !== report.parties.length + 2 ||
    reportCsvTotal[5] !== "TOTAL" ||
    reportCsvTotal[6] !== report.totalInflow.toFixed(2) ||
    reportCsvTotal[7] !== report.totalOutflow.toFixed(2) ||
    reportCsvTotal[8] !== reportCsvNetSum.toFixed(2)
  ) {
    throw new Error(
      "demo fixture broken: renderReportCsv on the main settlement report does not match the pinned shape (header escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net, one row per party, and a TOTAL row summing the party rows to the report totals)",
    );
  }
  lines.push(
    "",
    "Settlement report as CSV (renderReportCsv — the same released report, for bookkeeping imports):",
    ...reportCsvLines.map((line) => `  ${line}`),
    `  TOTAL row check: inflow ${reportCsvTotal[6]} = report totalInflow ${report.totalInflow.toFixed(2)}, outflow ${reportCsvTotal[7]} = report totalOutflow ${report.totalOutflow.toFixed(2)}, net ${reportCsvTotal[8]} = party nets sum ${reportCsvNetSum.toFixed(2)} (the CSV sums its own party rows — an importer reads columns, never the prose report above)`,
  );

  // --- Settlement report as JSON: renderReportJson ---
  // The CSV above is for spreadsheet imports; an API or database wants
  // the same report as typed JSON instead. The JSON form carries exactly
  // the report's fields with amounts as numbers — a consumer parses
  // 10098.5, never the string "10098.50" — and the shape check fails
  // fast on a malformed report rather than serializing a non-finite
  // amount as null. The demo asserts both properties before printing:
  // the parsed JSON matches the report field for field with every money
  // figure a number, and a copy with totalInflow set to Infinity is
  // rejected with the pinned `cannot render settlement report as
  // JSON: …` message (the backlog item's shorter quoted wording is
  // stale; the real #579 message carries the full function name).
  const reportJson = renderReportJson(report);
  const parsedReport = JSON.parse(reportJson) as Record<string, unknown>;
  const parsedParties = parsedReport.parties as Array<Record<string, unknown>>;
  const parsedDeposit = parsedReport.deposit as Record<string, unknown>;
  const amountsAreNumbers =
    typeof parsedDeposit.deposit === "number" &&
    Array.isArray(parsedParties) &&
    parsedParties.length === report.parties.length &&
    parsedParties.every(
      (p) =>
        typeof p.inflow === "number" &&
        typeof p.outflow === "number" &&
        typeof p.net === "number",
    ) &&
    typeof parsedReport.totalInflow === "number" &&
    typeof parsedReport.totalOutflow === "number";
  let illegalReportError = "";
  try {
    renderReportJson({ ...report, totalInflow: Number.POSITIVE_INFINITY });
  } catch (error) {
    illegalReportError = error instanceof Error ? error.message : String(error);
  }
  if (
    parsedReport.escrowId !== report.escrowId ||
    parsedReport.outcome !== report.outcome ||
    !amountsAreNumbers ||
    JSON.stringify(parsedReport) !== reportJson ||
    !illegalReportError.startsWith("cannot render settlement report as JSON: ")
  ) {
    throw new Error(
      "demo fixture broken: renderReportJson on the main settlement report does not match the pinned shape (parsed JSON equals the report with amounts as numbers, and a non-finite totalInflow is rejected with 'cannot render settlement report as JSON: …')",
    );
  }
  lines.push(
    "",
    "Settlement report as JSON (renderReportJson — the same released report, for APIs and storage):",
    `  ${reportJson}`,
    `  amounts are JSON numbers, not CSV strings: deposit ${parsedDeposit.deposit}, totalInflow ${parsedReport.totalInflow} (a consumer parses numbers, never two-decimal strings)`,
    `  illegal report rejected: totalInflow Infinity -> "${illegalReportError}" (the shape check fails fast instead of serializing Infinity as null)`,
  );

  // --- Settlement report as JSON, imported back: parseSettlementReportJson ---
  // The JSON above is the export side; a caller that stored it must be
  // able to read it back without hand-writing a parser per field. The
  // import side applies exactly the same shape check in the other
  // direction, so the demo asserts the full round-trip before printing
  // it: parsing the exported JSON yields a report deep-equal to the
  // original that re-renders byte-identically, and a damaged copy with
  // the `parties` field removed is rejected with the pinned
  // `cannot parse settlement report JSON: parties must be a non-empty
  // array` message — a party-less document never becomes a
  // plausible-looking report. The import is structural validation only,
  // not a re-verification of the audit chain (that stays with
  // verifyHistoryChain below); a hand-built document with internally
  // consistent fields would parse, and the demo does not pretend
  // otherwise.
  const importedReport = parseSettlementReportJson(reportJson);
  const importedReportJson = renderReportJson(importedReport);
  const damagedParsed = JSON.parse(reportJson) as Record<string, unknown>;
  delete damagedParsed.parties;
  const damagedReportJson = JSON.stringify(damagedParsed);
  let damagedReportError = "";
  try {
    parseSettlementReportJson(damagedReportJson);
  } catch (error) {
    damagedReportError = error instanceof Error ? error.message : String(error);
  }
  if (
    JSON.stringify(importedReport) !== reportJson ||
    importedReportJson !== reportJson ||
    damagedReportError !==
      "cannot parse settlement report JSON: parties must be a non-empty array"
  ) {
    throw new Error(
      "demo fixture broken: parseSettlementReportJson on the main settlement report does not match the pinned shape (parsed JSON deep-equals the report and re-renders byte-identically, and a copy with the parties field missing is rejected with 'cannot parse settlement report JSON: parties must be a non-empty array')",
    );
  }
  lines.push(
    "",
    "Settlement report as JSON, imported back (parseSettlementReportJson — the same released report, read back from storage):",
    `  round-trip: parseSettlementReportJson(reportJson) deep-equals the report and re-renders byte-identically (escrowId ${importedReport.escrowId}, outcome ${importedReport.outcome})`,
    `  damaged JSON rejected: parties field missing -> "${damagedReportError}" (the import fails fast instead of returning a party-less report)`,
  );

  // --- Settlement report as CSV, imported back: parseSettlementReportCsv ---
  // The CSV above is the export side; a bookkeeping importer that
  // received it must be able to read it back without hand-writing a
  // CSV parser per row. The import side applies the same shape check
  // in the other direction, so the demo asserts the full round-trip
  // before printing it: parsing the exported CSV yields the
  // CSV-carried subset (escrowId, outcome, the four party ledgers,
  // the TOTAL row's totals, `balanced`) whose party ledgers match the
  // report's field for field and which re-renders byte-identically —
  // and a damaged copy whose TOTAL inflow is 1 higher than the
  // party-row sum is rejected with the pinned `cannot parse
  // settlement report CSV: TOTAL row inflow …` message, so a
  // self-inconsistent export never becomes a plausible-looking
  // import. The honest limit is printed, not hidden: the CSV never
  // carried the deposit breakdown, settlement parameters,
  // `releasePath`, `eventCount`, or audit window, so the import does
  // not reconstruct them — but it does carry the `currency` column
  // when the report was built with one (empty here, because this
  // report carries none), the `settlementRef` column when the
  // report carries one (empty here too), and the `refundRef` column
  // when the report carries one (empty here too — a released report
  // never carries one) — and, as with the JSON import, the import
  // is structural validation only, not a re-verification of the audit
  // chain (that stays with verifyHistoryChain below); a hand-built
  // CSV with internally consistent rows would parse, and the demo
  // does not pretend otherwise.
  const importedReportCsv = parseSettlementReportCsv(reportCsv);
  const importedReportCsvText = renderReportCsv(importedReportCsv);
  const damagedCsvLines = reportCsv.split("\n");
  const damagedCsvTotal = damagedCsvLines[damagedCsvLines.length - 1]!.split(",");
  damagedCsvTotal[6] = "10631.00";
  damagedCsvLines[damagedCsvLines.length - 1] = damagedCsvTotal.join(",");
  const damagedReportCsv = damagedCsvLines.join("\n");
  let damagedReportCsvError = "";
  try {
    parseSettlementReportCsv(damagedReportCsv);
  } catch (error) {
    damagedReportCsvError =
      error instanceof Error ? error.message : String(error);
  }
  const importedCsvPartiesMatch =
    importedReportCsv.parties.length === report.parties.length &&
    importedReportCsv.parties.every(
      (p, i) =>
        p.party === report.parties[i]!.party &&
        p.inflow === report.parties[i]!.inflow &&
        p.outflow === report.parties[i]!.outflow &&
        p.net === report.parties[i]!.net,
    );
  if (
    importedReportCsv.escrowId !== report.escrowId ||
    importedReportCsv.outcome !== report.outcome ||
    !importedCsvPartiesMatch ||
    importedReportCsv.totalInflow !== report.totalInflow ||
    importedReportCsv.totalOutflow !== report.totalOutflow ||
    importedReportCsv.balanced !== true ||
    importedReportCsvText !== reportCsv ||
    damagedReportCsvError !==
      "cannot parse settlement report CSV: TOTAL row inflow 10631 does not equal the sum over party rows 10630"
  ) {
    throw new Error(
      "demo fixture broken: parseSettlementReportCsv on the main settlement report does not match the pinned shape (parsed CSV subset matches the report's carried fields and re-renders byte-identically, and a copy with a TOTAL row inconsistent with the party rows is rejected with 'cannot parse settlement report CSV: TOTAL row inflow 10631 does not equal the sum over party rows 10630')",
    );
  }
  lines.push(
    "",
    "Settlement report as CSV, imported back (parseSettlementReportCsv — the same released report, read back from a bookkeeping import):",
    `  round-trip: parseSettlementReportCsv(reportCsv) recovers the CSV-carried subset and re-renders byte-identically (escrowId ${importedReportCsv.escrowId}, outcome ${importedReportCsv.outcome}, ${importedReportCsv.parties.length} party rows, TOTAL ${importedReportCsv.totalInflow.toFixed(2)}/${importedReportCsv.totalOutflow.toFixed(2)}, balanced ${importedReportCsv.balanced})`,
    `  carried fields only: the deposit breakdown, settlement parameters, releasePath, eventCount and audit window are not in the CSV and are not reconstructed (the currency column is empty here because this report was built without a currency, and the settlementRef column is empty because its RELEASE entry carries no ref; a report built with one carries it in every row — the refundRef column is likewise empty here, because a released report never carries one — the import is structural validation, not a re-verification of the audit chain)`,
    `  damaged CSV rejected: TOTAL inflow 10631.00 against party-row sum 10630.00 -> "${damagedReportCsvError}" (the import fails fast instead of returning a self-inconsistent report)`,
  );

  // --- Audit hash chain: verifyHistoryChain on the history above ---
  // The settlement just printed is derived from this history, and the
  // history is hash-chained (each entry links to its predecessor,
  // genesis-linked to GENESIS_PREV_HASH): verifyHistoryChain
  // recomputes every link and returns a plain boolean — true for
  // the intact chain. To show what a rewrite looks like, build a
  // detached copy (fresh entry objects — the escrow's history getter
  // hands out frozen copies), alter the FUND entry's amount by 1,
  // and verify again: the stored hash no longer recomputes from the
  // altered canonical content, so the verdict flips to false. The
  // escrow's own history is never touched, and re-verifying it
  // after the tamper check still passes.
  const historyChainVerified = verifyHistoryChain(escrow.history);
  const tamperedHistory = escrow.history.map((entry) => ({ ...entry }));
  const tamperedFund = tamperedHistory.find((entry) => entry.event === "FUND");
  if (tamperedFund === undefined || tamperedFund.amount === undefined) {
    throw new Error("demo fixture broken: main history has no FUND amount");
  }
  const originalFundAmount = tamperedFund.amount;
  tamperedFund.amount = originalFundAmount + 1;
  const tamperedFundAmount = tamperedFund.amount;
  const tamperedChainVerified = verifyHistoryChain(tamperedHistory);
  lines.push(
    "",
    "Audit hash chain (verifyHistoryChain on the main escrow history):",
    `  intact history: verifyHistoryChain: ${historyChainVerified} (${escrow.history.length} entries, genesis-linked, every hash recomputes)`,
    `  tampered copy: FUND amount ${originalFundAmount} -> ${tamperedFundAmount} — verifyHistoryChain: ${tamperedChainVerified} (tamper detected: the stored hash no longer recomputes)`,
    `  original history after the tamper check: verifyHistoryChain: ${verifyHistoryChain(escrow.history)} (detached copy — the escrow's own history is untouched)`,
  );

  // RELEASE is where settlement webhooks fire: build the signed
  // `escrow.settled` notification from the settlement report (fixed
  // now/eventId, demo-only secret above — see its comment), print what
  // a receiver would get, then verify it with the same secret over the
  // raw body bytes, the transport-safe receiver path.
  const webhook = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_WEBHOOK_EVENT_ID,
  });
  const webhookVerified = verifySettlementWebhook(
    JSON.stringify(webhook.payload),
    webhook.signature,
    DEMO_WEBHOOK_SECRET,
  );
  lines.push("", "Settlement webhook (signed escrow.settled notification):");
  lines.push(`  event:        ${webhook.payload.event}`);
  lines.push(`  eventId:      ${webhook.payload.eventId}`);
  lines.push(`  escrowId:     ${webhook.payload.escrowId}`);
  lines.push(`  outcome:      ${webhook.payload.outcome}`);
  lines.push(`  releasePath:  ${webhook.payload.releasePath ?? "-"}`);
  lines.push(`  deposit:      ${webhook.payload.deposit}`);
  lines.push(
    `  parties:      ${webhook.payload.parties.map((p) => `${p.party} net ${p.net}`).join(", ")}`,
  );
  lines.push(`  at:           ${webhook.payload.at}`);
  lines.push(`  signature:    ${webhook.signature}`);
  lines.push(
    `  verifySettlementWebhook: ${webhookVerified ? "ok" : "FAILED"}`,
  );

  // Ed25519 public-key webhook segment (backlog #1577): the same
  // settled escrow, the same `escrow.settled` payload — signed the
  // other way. The HMAC segment above is the shared-secret path;
  // this one is the opt-in public-key path #1567 added: the sender
  // signs with an Ed25519 private key and the receiver verifies
  // against the published public key, with the keyId travelling as
  // the X-Key-Id header. The key pair is derived in-process from
  // the fixed demo seed (DEMO_WEBHOOK_ED25519_SEED), so the
  // signature is identical on every run; only the keyId is printed,
  // never key material, and only the first 16 base64 characters of
  // the signature are printed (the full signature is 88 base64
  // characters — the truncation is marked with an ellipsis, so the
  // printed shape can never be mistaken for the signature itself).
  // The segment pins its own signing instant and event id, so the
  // payload differs from the HMAC one only in `at` / `eventId`:
  //   build — `buildSettlementWebhook(report, { signingKey })`
  //     returns `ed25519=<base64>` plus the keyId;
  //   verify — `verifySettlementWebhook(payload, signature,
  //     { publicKey })` passes, and the same signature passes
  //     through a `keyResolver` asked for the demo keyId;
  //   tamper — the same call on a copy whose deposit moved by
  //     one unit (10630 -> 10631, exactly one byte of the
  //     canonical signed body) returns false;
  //   wrong keyId — the same signature under a `keyResolver` asked
  //     for an unknown keyId returns false (fail-closed: the
  //     resolver has nothing to return for that id).
  if (DEMO_WEBHOOK_ED25519_SEED.length !== 32) {
    throw new Error(
      "demo fixture broken: DEMO_WEBHOOK_ED25519_SEED must be exactly 32 bytes",
    );
  }
  const ed25519PrivateKey = createPrivateKey({
    key: Buffer.concat([
      DEMO_ED25519_PKCS8_PREFIX,
      Buffer.from(DEMO_WEBHOOK_ED25519_SEED, "utf8"),
    ]),
    format: "der",
    type: "pkcs8",
  });
  const ed25519PublicKey = createPublicKey(ed25519PrivateKey);
  const ed25519Webhook = buildSettlementWebhook(report, {
    signingKey: {
      keyId: DEMO_WEBHOOK_ED25519_KEY_ID,
      privateKey: ed25519PrivateKey,
    },
    now: DEMO_WEBHOOK_ED25519_NOW,
    eventId: DEMO_WEBHOOK_ED25519_EVENT_ID,
  });
  const ed25519Signature = ed25519Webhook.signature;
  if (ed25519Webhook.keyId !== DEMO_WEBHOOK_ED25519_KEY_ID) {
    throw new Error("demo fixture broken: Ed25519 webhook must carry the demo keyId");
  }
  if (!/^ed25519=[A-Za-z0-9+/]{86}==$/.test(ed25519Signature)) {
    throw new Error(
      "demo fixture broken: Ed25519 webhook signature must be ed25519=<88 base64 chars>",
    );
  }
  const ed25519WebhookVerified = verifySettlementWebhook(
    JSON.stringify(ed25519Webhook.payload),
    ed25519Signature,
    { publicKey: ed25519PublicKey },
  );
  if (!ed25519WebhookVerified) {
    throw new Error(
      "demo fixture broken: Ed25519 webhook must verify under its public key",
    );
  }
  const ed25519WebhookKeyResolverVerified = verifySettlementWebhook(
    JSON.stringify(ed25519Webhook.payload),
    ed25519Signature,
    {
      keyResolver: (keyId) =>
        keyId === DEMO_WEBHOOK_ED25519_KEY_ID ? ed25519PublicKey : undefined,
      keyId: DEMO_WEBHOOK_ED25519_KEY_ID,
    },
  );
  if (!ed25519WebhookKeyResolverVerified) {
    throw new Error(
      "demo fixture broken: Ed25519 webhook must verify via keyResolver for the demo keyId",
    );
  }
  const ed25519Deposit = ed25519Webhook.payload.deposit;
  const ed25519TamperedPayload = {
    ...ed25519Webhook.payload,
    deposit: ed25519Deposit + 1,
  };
  const ed25519WebhookTamperedVerified = verifySettlementWebhook(
    JSON.stringify(ed25519TamperedPayload),
    ed25519Signature,
    { publicKey: ed25519PublicKey },
  );
  if (ed25519WebhookTamperedVerified) {
    throw new Error("demo fixture broken: tampered Ed25519 webhook must not verify");
  }
  const ed25519WebhookWrongKeyIdVerified = verifySettlementWebhook(
    JSON.stringify(ed25519Webhook.payload),
    ed25519Signature,
    {
      keyResolver: (keyId) =>
        keyId === DEMO_WEBHOOK_ED25519_KEY_ID ? ed25519PublicKey : undefined,
      keyId: "demo-unknown-key-999",
    },
  );
  if (ed25519WebhookWrongKeyIdVerified) {
    throw new Error("demo fixture broken: unknown keyId must fail closed");
  }
  lines.push(
    "",
    "Settlement webhook, Ed25519 public-key path (signed escrow.settled notification):",
  );
  lines.push(`  keyId:       ${ed25519Webhook.keyId} (sent as the X-Key-Id header)`);
  lines.push(`  signature:   ${ed25519Signature.slice(0, 8 + 16)}…`);
  lines.push(
    `  verifySettlementWebhook with publicKey: ${ed25519WebhookVerified ? "ok" : "FAILED"}`,
  );
  lines.push(
    `  verifySettlementWebhook via keyResolver (demo keyId): ${ed25519WebhookKeyResolverVerified ? "ok" : "FAILED"}`,
  );
  lines.push(
    `  tampered payload (deposit ${ed25519Deposit} -> ${ed25519Deposit + 1}, one byte of the signed body): verifySettlementWebhook: ${ed25519WebhookTamperedVerified ? "ok" : "false"}`,
  );
  lines.push(
    `  unknown keyId via keyResolver: verifySettlementWebhook: ${ed25519WebhookWrongKeyIdVerified ? "ok" : "false"} (fail-closed)`,
  );

  // --- Webhook freshness window: the opt-in replay bound ---
  // The signature check above proves authenticity, but a captured
  // authentic notification could be replayed later. The opt-in
  // freshness window is the receiver's replay bound: with
  // `maxAgeMs` set, verification additionally requires the
  // payload's `at` to sit inside the window ending at the injected
  // `now` — the boundary is inclusive (only `now - at > maxAgeMs`
  // fails). The main webhook's body bytes and signature are reused
  // verbatim at three injected instants (inside / boundary /
  // expired), and a fourth call bounds the other direction: with
  // `now` 10 minutes before `at`, the sender's clock reads ahead
  // by more than the 5-minute `maxFutureSkewMs`, so that call
  // fails too. All four verdicts are asserted outside the printing.
  const webhookBody = JSON.stringify(webhook.payload);
  const webhookFreshnessOpts = {
    secrets: [DEMO_WEBHOOK_SECRET],
    maxAgeMs: DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS,
  };
  const webhookFreshnessWithinWindow = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    { ...webhookFreshnessOpts, now: DEMO_WEBHOOK_FRESHNESS_WITHIN_NOW_MS },
  );
  const webhookFreshnessBoundary = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    { ...webhookFreshnessOpts, now: DEMO_WEBHOOK_FRESHNESS_BOUNDARY_NOW_MS },
  );
  const webhookFreshnessExpired = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    { ...webhookFreshnessOpts, now: DEMO_WEBHOOK_FRESHNESS_EXPIRED_NOW_MS },
  );
  const webhookFreshnessFutureSkewExceeded = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      maxFutureSkewMs: DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS,
      now: DEMO_WEBHOOK_FRESHNESS_FUTURE_NOW_MS,
    },
  );
  if (
    webhookFreshnessWithinWindow !== true ||
    webhookFreshnessBoundary !== true ||
    webhookFreshnessExpired !== false ||
    webhookFreshnessFutureSkewExceeded !== false
  ) {
    throw new Error(
      "demo fixture broken: webhook freshness window does not match the pinned shape (inside the 1-hour maxAgeMs window and at its inclusive boundary the main webhook verifies; past the window and beyond the 5-minute future-skew bound the same signed body is refused)",
    );
  }
  lines.push(
    "",
    "Webhook freshness window (verifySettlementWebhook maxAgeMs / maxFutureSkewMs on the main webhook, injected now):",
    `  payload at ${webhook.payload.at}, maxAgeMs ${DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS} ms: now at +${DEMO_WEBHOOK_FRESHNESS_WITHIN_NOW_MS - DEMO_DEDUPE_START_MS} ms — verifySettlementWebhook: ${webhookFreshnessWithinWindow} (signature valid and inside the window)`,
    `  boundary: now at exactly +${DEMO_WEBHOOK_FRESHNESS_BOUNDARY_NOW_MS - DEMO_DEDUPE_START_MS} ms = maxAgeMs — verifySettlementWebhook: ${webhookFreshnessBoundary} (inclusive boundary — only a larger age fails)`,
    `  expired: now at +${DEMO_WEBHOOK_FRESHNESS_EXPIRED_NOW_MS - DEMO_DEDUPE_START_MS} ms — verifySettlementWebhook: ${webhookFreshnessExpired} (signature still valid, but the replay window has closed — fail-closed)`,
    `  sender clock ahead: payload at is ${DEMO_DEDUPE_START_MS - DEMO_WEBHOOK_FRESHNESS_FUTURE_NOW_MS} ms ahead of now, maxFutureSkewMs ${DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS} ms — verifySettlementWebhook: ${webhookFreshnessFutureSkewExceeded} (future skew beyond the bound)`,
  );

  // --- Webhook secret rotation: the { secrets: [new, old] } window ---
  // Freshness bounds WHEN a signed notification may be replayed;
  // rotation is the receiver's other operational move: rolling the
  // HMAC secret without dropping notifications signed just before
  // the roll. The main webhook above is signed with
  // DEMO_WEBHOOK_SECRET, which plays the OLD secret here. Two twins
  // are built over the identical payload (same fixed now/eventId,
  // so the body bytes are byte-identical and only the signature
  // differs): one signed with the rotated-in NEW secret, one with
  // an UNRELATED secret. Under the candidate set
  // `{ secrets: [new, old] }` the old-signed and new-signed bodies
  // both verify (the first matching candidate wins), the
  // unrelated-signed body returns false without throwing
  // (all-mismatch fails closed), and an empty candidate set throws
  // the pinned configuration error instead of silently passing.
  // All four shapes are asserted outside the printing.
  const webhookRotationOpts = {
    secrets: [DEMO_WEBHOOK_ROTATION_NEW_SECRET, DEMO_WEBHOOK_SECRET],
  };
  const webhookRotationOldVerified = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    webhookRotationOpts,
  );
  const webhookRotationNewWebhook = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_ROTATION_NEW_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_WEBHOOK_EVENT_ID,
  });
  const webhookRotationNewVerified = verifySettlementWebhook(
    JSON.stringify(webhookRotationNewWebhook.payload),
    webhookRotationNewWebhook.signature,
    webhookRotationOpts,
  );
  const webhookRotationUnrelatedWebhook = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_WEBHOOK_EVENT_ID,
  });
  const webhookRotationUnrelatedVerified = verifySettlementWebhook(
    JSON.stringify(webhookRotationUnrelatedWebhook.payload),
    webhookRotationUnrelatedWebhook.signature,
    webhookRotationOpts,
  );
  let webhookRotationEmptySecretsError = "";
  try {
    verifySettlementWebhook(webhookBody, webhook.signature, { secrets: [] });
  } catch (err) {
    webhookRotationEmptySecretsError =
      err instanceof Error ? err.message : String(err);
  }
  if (
    JSON.stringify(webhookRotationNewWebhook.payload) !== webhookBody ||
    JSON.stringify(webhookRotationUnrelatedWebhook.payload) !== webhookBody ||
    webhookRotationNewWebhook.signature === webhook.signature ||
    webhookRotationUnrelatedWebhook.signature === webhook.signature ||
    webhookRotationOldVerified !== true ||
    webhookRotationNewVerified !== true ||
    webhookRotationUnrelatedVerified !== false ||
    webhookRotationEmptySecretsError !==
      DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR
  ) {
    throw new Error(
      "demo fixture broken: webhook secret rotation does not match the pinned shape (the old-signed and new-signed bodies verify under { secrets: [new, old] }, the unrelated-signed body is refused without throwing, and an empty secrets array throws the pinned configuration error)",
    );
  }
  lines.push(
    "",
    "Webhook secret rotation (verifySettlementWebhook { secrets: [new, old] } on the main webhook):",
    `  signed with the old secret (the main webhook): verifySettlementWebhook { secrets: [new, old] }: ${webhookRotationOldVerified} (the old secret still verifies inside the rotation window)`,
    `  signed with the new secret (identical payload, same fixed at / eventId): verifySettlementWebhook { secrets: [new, old] }: ${webhookRotationNewVerified} (the rotated-in secret verifies too)`,
    `  signed with an unrelated secret: verifySettlementWebhook { secrets: [new, old] }: ${webhookRotationUnrelatedVerified} (no candidate matches — fail-closed, returns false without throwing)`,
    `  empty candidate set: verifySettlementWebhook { secrets: [] } throws "${webhookRotationEmptySecretsError}" (a caller configuration error, never a silent pass)`,
  );

  // --- Webhook eventId gate: the opt-in requireEventId check ---
  // The signature check above proves authenticity, and rotation
  // proves the receiver tolerates a secret roll — but neither
  // proves the notification carries a dedupe key. A signed payload
  // can arrive without an `eventId`: the type says it is required,
  // but a raw string body bypasses the type layer, and a keyless
  // notification that verifies leaves a receiver that deduplicates
  // on `eventId` with no key — replay detection silently defeated
  // while the signature looks fine. The opt-in `requireEventId`
  // gate closes that gap: it runs only after the signature
  // matches, so a forged signature still fails on the comparison
  // and never reaches the gate. The main webhook carries its fixed
  // `eventId`, so it passes under the gate. The keyless twin is
  // the identical payload with `eventId` stripped and re-signed
  // over the keyless bytes (demo-side signer, the same `sha256=`
  // HMAC form the library uses — `buildSettlementWebhook` always
  // attaches an `eventId`, so no library call can build it): it
  // is refused under the gate and still verifies with the option
  // off, pinning the legacy signature-only behavior. All three
  // verdicts are asserted outside the printing.
  const webhookRequireEventIdOpts = {
    secrets: [DEMO_WEBHOOK_SECRET],
    requireEventId: true,
  };
  const webhookKeyedRequireEventId = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    webhookRequireEventIdOpts,
  );
  const { eventId: _demoDroppedEventId, ...webhookKeylessPayload } =
    webhook.payload;
  const webhookKeylessBody = JSON.stringify(webhookKeylessPayload);
  const webhookKeylessSignature =
    "sha256=" +
    createHmac("sha256", DEMO_WEBHOOK_SECRET)
      .update(webhookKeylessBody, "utf8")
      .digest("hex");
  const webhookKeylessRequireEventId = verifySettlementWebhook(
    webhookKeylessBody,
    webhookKeylessSignature,
    webhookRequireEventIdOpts,
  );
  const webhookKeylessLegacy = verifySettlementWebhook(
    webhookKeylessBody,
    webhookKeylessSignature,
    DEMO_WEBHOOK_SECRET,
  );
  if (
    webhookKeyedRequireEventId !== true ||
    webhookKeylessRequireEventId !== false ||
    webhookKeylessLegacy !== true
  ) {
    throw new Error(
      "demo fixture broken: webhook requireEventId gate does not match the pinned shape (the keyed main webhook verifies under { secrets, requireEventId: true }, the keyless twin is refused under the gate, and the same keyless twin still verifies with the option off)",
    );
  }
  lines.push(
    "",
    "Webhook eventId gate (verifySettlementWebhook requireEventId on the main webhook):",
    `  with eventId (${DEMO_WEBHOOK_EVENT_ID}), requireEventId: true — verifySettlementWebhook: ${webhookKeyedRequireEventId} (the dedupe key is present, so the gate passes)`,
    `  without eventId (same payload, eventId stripped, re-signed), requireEventId: true — verifySettlementWebhook: ${webhookKeylessRequireEventId} (signature valid, but no key to deduplicate on — fail-closed)`,
    `  without eventId, requireEventId off (legacy) — verifySettlementWebhook: ${webhookKeylessLegacy} (verifies on its signature alone — the old behavior the gate closes)`,
  );

  // --- Strict webhook verification: all three gates on at once ---
  // The freshness, rotation, and eventId sections above each prove
  // one receiver gate in isolation — but the recommended receiver
  // path is `verifySettlementWebhookStrict()`, which switches all
  // three on by default in a single call (5-minute `maxAgeMs`,
  // 60-second `maxFutureSkewMs`, `requireEventId: true`). The same
  // signed main webhook is verified three ways under the strict
  // defaults on the fixed clock: fresh (now 1 minute after `at`)
  // it passes; the identical signed body 10 minutes after `at` is
  // refused — the signature is still valid, the replay window has
  // closed; and the keyless twin from the eventId section is
  // refused at the fresh instant — no dedupe key, fail-closed.
  // All three verdicts are asserted outside the printing.
  const webhookStrictFresh = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
    },
  );
  const webhookStrictStale = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_STALE_NOW_MS,
    },
  );
  const webhookStrictKeyless = verifySettlementWebhookStrict(
    webhookKeylessBody,
    webhookKeylessSignature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
    },
  );
  // The max-age boundary itself (backlog #1701): exactly at the
  // strict default window edge the age gate is inclusive and the
  // payload still verifies; 1 ms past it the identical signed body
  // is refused, while the signature alone still verifies — the
  // refusal is the age gate, not the signature. The boundary
  // instants derive from STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS.
  const webhookStrictMaxAgeBoundary = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS,
    },
  );
  const webhookStrictMaxAgeExpired = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS,
    },
  );
  const webhookStrictMaxAgeSignatureOnly = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS,
    },
  );
  // The future-skew boundary itself (backlog #1713): the
  // future-side twin of the max-age edge above. With the receiver
  // clock 30 seconds before `at` the payload reads 30 seconds
  // ahead and still verifies; exactly
  // STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS before `at` the
  // skew gate is inclusive and it still verifies; 1 ms earlier
  // the identical signed body is refused, while the signature
  // alone still verifies — the refusal is the skew gate, not the
  // signature. The boundary instants derive from
  // STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS.
  const webhookStrictWithinFutureSkew = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_WITHIN_FUTURE_SKEW_NOW_MS,
    },
  );
  const webhookStrictAtFutureSkewBoundary = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS,
    },
  );
  const webhookStrictPastFutureSkewBoundary = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS,
    },
  );
  const webhookStrictFutureSkewSignatureOnly = verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS,
    },
  );
  if (
    webhookStrictFresh !== true ||
    webhookStrictStale !== false ||
    webhookStrictKeyless !== false ||
    webhookStrictMaxAgeBoundary !== true ||
    webhookStrictMaxAgeExpired !== false ||
    webhookStrictMaxAgeSignatureOnly !== true ||
    STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS !== 60_000 ||
    webhookStrictWithinFutureSkew !== true ||
    webhookStrictAtFutureSkewBoundary !== true ||
    webhookStrictPastFutureSkewBoundary !== false ||
    webhookStrictFutureSkewSignatureOnly !== true
  ) {
    throw new Error(
      "demo fixture broken: strict webhook verification does not match the pinned shape (the fresh main webhook verifies under the strict defaults, the same signed body 10 minutes after `at` is refused, the keyless twin is refused at the fresh instant, exactly at the max-age boundary it still verifies, 1 ms past the boundary it is refused, the signature alone still verifies at the expired instant, with the payload 30 seconds ahead it verifies, exactly at the future-skew boundary it still verifies, 1 ms past that boundary it is refused, and the signature alone still verifies at the past-boundary instant)",
    );
  }
  lines.push(
    "",
    "Strict webhook verification (verifySettlementWebhookStrict on the main webhook, all three gates on by default):",
    `  fresh (now 1 minute after at ${webhook.payload.at}) — verifySettlementWebhookStrict: ${webhookStrictFresh} (signature valid, inside the 5-minute window, eventId present)`,
    `  10 minutes old (now at +600000 ms, past the 5-minute maxAgeMs) — verifySettlementWebhookStrict: ${webhookStrictStale} (signature still valid, but the replay window has closed — fail-closed)`,
    `  without eventId at the fresh instant — verifySettlementWebhookStrict: ${webhookStrictKeyless} (signature valid, but no key to deduplicate on — fail-closed)`,
    `  exactly at the max-age boundary (now at +${STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS} ms = STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS) — verifySettlementWebhookStrict: ${webhookStrictMaxAgeBoundary} (the age gate is inclusive — exactly 5 minutes old still passes)`,
    `  1 ms past the max-age boundary (now at +${STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS + 1} ms) — verifySettlementWebhookStrict: ${webhookStrictMaxAgeExpired} (the replay window has closed — fail-closed)`,
    `  signature-only at that expired instant — verifySettlementWebhook: ${webhookStrictMaxAgeSignatureOnly} (the signature itself is still valid; only the strict age gate refuses it)`,
    `  payload 30 seconds ahead (now at -30000 ms, inside the 60-second maxFutureSkewMs) — verifySettlementWebhookStrict: ${webhookStrictWithinFutureSkew} (a sender clock 30 seconds fast still passes)`,
    `  exactly at the future-skew boundary (now at -${STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS} ms = STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS) — verifySettlementWebhookStrict: ${webhookStrictAtFutureSkewBoundary} (the skew gate is inclusive — exactly 60 seconds ahead still passes)`,
    `  1 ms past the future-skew boundary (now at -${STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS + 1} ms) — verifySettlementWebhookStrict: ${webhookStrictPastFutureSkewBoundary} (the future-side window has closed — fail-closed)`,
    `  signature-only at that past-boundary instant — verifySettlementWebhook: ${webhookStrictFutureSkewSignatureOnly} (the signature itself is still valid; only the strict future-skew gate refuses it)`,
  );

  // --- Receiver dedupe: the same eventId delivered three times ---
  // Verification proves a delivery is authentic; dedupe is the other
  // half of the receiver's at-most-once story (see the README's
  // receiver guidance): a retried delivery re-POSTs the same eventId,
  // and booking it twice would settle twice. The dedupe runs on a
  // fixed clock starting at the webhook's `at` (DEMO_DEDUPE_START_MS)
  // with an explicit 1-hour TTL. Deliveries 1 and 2 happen at the
  // same fixed instant; the clock then advances by exactly the TTL,
  // at which point the record has expired (duplicates are only
  // `now - firstSeenAt < ttlMs`), so delivery 3 counts as new again.
  let dedupeNowMs = DEMO_DEDUPE_START_MS;
  const webhookDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => dedupeNowMs,
  });
  const dedupeFirst = webhookDedupe.checkAndRecord(webhook.payload.eventId);
  const dedupeSecond = webhookDedupe.checkAndRecord(webhook.payload.eventId);
  dedupeNowMs += DEMO_DEDUPE_TTL_MS;
  const dedupeAfterTtl = webhookDedupe.checkAndRecord(webhook.payload.eventId);
  const dedupeStats = webhookDedupe.stats();
  lines.push(
    "",
    "Receiver dedupe (SettlementEventDedupe on the webhook eventId):",
    `  delivery 1: eventId ${webhook.payload.eventId} — checkAndRecord: ${dedupeFirst} (new event, book the settlement)`,
    `  delivery 2: eventId ${webhook.payload.eventId} — checkAndRecord: ${dedupeSecond} (duplicate, skip — no second booking)`,
    `  delivery 3 (fixed clock +${DEMO_DEDUPE_TTL_MS} ms = TTL): eventId ${webhook.payload.eventId} — checkAndRecord: ${dedupeAfterTtl} (new event again, TTL expired)`,
    `  dedupe stats: size ${dedupeStats.size}, hits ${dedupeStats.hits}, misses ${dedupeStats.misses}, evictions ${dedupeStats.evictions}`,
  );

  // --- Chained receiver decision: strict verify feeds the dedupe ---
  // The strict and dedupe segments above each prove one half of the
  // receiver's at-most-once story in isolation — but a real receiver
  // chains them into one booking decision: verify first, deduplicate
  // second, book only when both agree. This segment runs that chain
  // on a FRESH dedupe (same 1-hour TTL, fixed clock at the strict
  // fresh instant, 1 minute after `at`) over the same fixed main
  // webhook and secret. Delivery 1 is fresh: strict verifies and
  // the id is new, so the settlement is booked. Delivery 2 is the
  // replay at the same instant: strict STILL verifies — the
  // signature is authentic and the 5-minute window has not closed
  // — and only the dedupe catches it, so the second booking is
  // skipped. Delivery 3 is the forged twin: the main payload with
  // only the eventId swapped for
  // DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID and re-signed with the
  // unrelated secret (demo-side signer, the same `sha256=` HMAC
  // form the library uses — `buildSettlementWebhook` never signs
  // under a wrong secret, so no library call can build it). Its
  // freshness and eventId gates would pass, but the signature
  // fails, so it never reaches the dedupe — a later `has` on the
  // forged id reads `false`, proving the forgery was never
  // recorded. All six verdicts plus the store stats are asserted
  // outside the printing.
  const chainedForgedPayload = {
    ...webhook.payload,
    eventId: DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID,
  };
  const chainedForgedBody = JSON.stringify(chainedForgedPayload);
  const chainedForgedSignature =
    "sha256=" +
    createHmac("sha256", DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET)
      .update(chainedForgedBody, "utf8")
      .digest("hex");
  const chainedReceiverNowMs = DEMO_WEBHOOK_STRICT_FRESH_NOW_MS;
  const chainedReceiverDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => chainedReceiverNowMs,
  });
  const chainedReceiverStrictFresh = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
    },
  );
  const chainedReceiverFirst = chainedReceiverDedupe.checkAndRecord(
    webhook.payload.eventId,
  );
  const chainedReceiverReplayStrict = verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
    },
  );
  const chainedReceiverReplayDuplicate =
    chainedReceiverDedupe.checkAndRecord(webhook.payload.eventId);
  const chainedReceiverForgedStrict = verifySettlementWebhookStrict(
    chainedForgedBody,
    chainedForgedSignature,
    {
      secrets: [DEMO_WEBHOOK_SECRET],
      now: DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
    },
  );
  const chainedReceiverForgedSeen = chainedReceiverDedupe.has(
    DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID,
  );
  const chainedReceiverStats = chainedReceiverDedupe.stats();
  if (
    chainedReceiverStrictFresh !== true ||
    chainedReceiverFirst !== false ||
    chainedReceiverReplayStrict !== true ||
    chainedReceiverReplayDuplicate !== true ||
    chainedReceiverForgedStrict !== false ||
    chainedReceiverForgedSeen !== false ||
    chainedReceiverStats.size !== 1 ||
    chainedReceiverStats.hits !== 1 ||
    chainedReceiverStats.misses !== 1 ||
    chainedReceiverStats.evictions !== 0
  ) {
    throw new Error(
      "demo fixture broken: chained receiver decision does not match the pinned shape (delivery 1 verifies strict and is new so it books, the same-instant replay still verifies strict but is a duplicate so it is skipped, and the forged twin fails strict so its id is never recorded)",
    );
  }
  lines.push(
    "",
    "Chained receiver decision (strict verify feeds receiver dedupe on the main webhook):",
    `  delivery 1: eventId ${webhook.payload.eventId} — verifySettlementWebhookStrict: ${chainedReceiverStrictFresh} (fresh, signature valid, inside the 5-minute window) + checkAndRecord: ${chainedReceiverFirst} (new event — book the settlement)`,
    `  delivery 2 (replay, same instant): eventId ${webhook.payload.eventId} — verifySettlementWebhookStrict: ${chainedReceiverReplayStrict} (still fresh and valid — only the dedupe catches the replay) + checkAndRecord: ${chainedReceiverReplayDuplicate} (duplicate — skip, no second booking)`,
    `  delivery 3 (forged twin, eventId ${DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID}, signed with an unrelated secret): verifySettlementWebhookStrict: ${chainedReceiverForgedStrict} (signature fails — never reaches the dedupe); has(${DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID}): ${chainedReceiverForgedSeen} (the forgery was never recorded)`,
    `  dedupe stats: size ${chainedReceiverStats.size}, hits ${chainedReceiverStats.hits}, misses ${chainedReceiverStats.misses}, evictions ${chainedReceiverStats.evictions}`,
  );

  // --- Dedupe read-only probe: `has` asks without recording ---
  // `checkAndRecord` is the consuming half of the receiver story:
  // it books an id the moment it is seen, so probing an unverified
  // delivery through it would turn a forged delivery into a recorded
  // id and make the later genuine delivery look like a duplicate.
  // `has` is the check-before-verify half: it answers whether an
  // eventId was already recorded inside its TTL without recording
  // anything, refreshing nothing, or touching the observability
  // counters. A FRESH dedupe on the same fixed clock and 1-hour TTL
  // as the receiver-dedupe segment above probes one fixed id:
  // unseen before any record, first-seen on `checkAndRecord`, seen
  // on both probes after (the counters read exactly as they did
  // right after the recording — the probes moved nothing), and
  // unseen again once the clock advances by exactly the TTL — the
  // probes did not renew the record, and the expired probe did not
  // revive it: a re-record after expiry still counts as new.
  let dedupeHasNowMs = DEMO_DEDUPE_START_MS;
  const dedupeHasDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => dedupeHasNowMs,
  });
  const dedupeHasUnseen = dedupeHasDedupe.has(DEMO_DEDUPE_HAS_EVENT_ID);
  const dedupeHasFirstRecord = dedupeHasDedupe.checkAndRecord(
    DEMO_DEDUPE_HAS_EVENT_ID,
  );
  const dedupeHasStatsAfterRecord = dedupeHasDedupe.stats();
  const dedupeHasSeen = dedupeHasDedupe.has(DEMO_DEDUPE_HAS_EVENT_ID);
  const dedupeHasSeenAgain = dedupeHasDedupe.has(DEMO_DEDUPE_HAS_EVENT_ID);
  const dedupeHasStatsAfterProbes = dedupeHasDedupe.stats();
  dedupeHasNowMs += DEMO_DEDUPE_TTL_MS;
  const dedupeHasExpired = dedupeHasDedupe.has(DEMO_DEDUPE_HAS_EVENT_ID);
  const dedupeHasRerecord = dedupeHasDedupe.checkAndRecord(
    DEMO_DEDUPE_HAS_EVENT_ID,
  );
  const dedupeHasStatsFinal = dedupeHasDedupe.stats();
  if (
    dedupeHasUnseen !== false ||
    dedupeHasFirstRecord !== false ||
    dedupeHasStatsAfterRecord.size !== 1 ||
    dedupeHasStatsAfterRecord.hits !== 0 ||
    dedupeHasStatsAfterRecord.misses !== 1 ||
    dedupeHasStatsAfterRecord.evictions !== 0 ||
    dedupeHasSeen !== true ||
    dedupeHasSeenAgain !== true ||
    dedupeHasStatsAfterProbes.size !== 1 ||
    dedupeHasStatsAfterProbes.hits !== 0 ||
    dedupeHasStatsAfterProbes.misses !== 1 ||
    dedupeHasStatsAfterProbes.evictions !== 0 ||
    dedupeHasExpired !== false ||
    dedupeHasRerecord !== false ||
    dedupeHasStatsFinal.size !== 1 ||
    dedupeHasStatsFinal.hits !== 0 ||
    dedupeHasStatsFinal.misses !== 2 ||
    dedupeHasStatsFinal.evictions !== 0
  ) {
    throw new Error(
      "demo fixture broken: SettlementEventDedupe read-only has probe does not match the pinned shape (unseen before any record, first sighting still new after the probe, both probes seen with stats untouched, expired after exactly the TTL, re-record still new)",
    );
  }
  lines.push(
    "",
    "Dedupe read-only probe (SettlementEventDedupe.has on a fixed clock):",
    `  has(${DEMO_DEDUPE_HAS_EVENT_ID}) before any record: ${dedupeHasUnseen} (unseen — the probe recorded nothing)`,
    `  checkAndRecord(${DEMO_DEDUPE_HAS_EVENT_ID}): ${dedupeHasFirstRecord} (first sighting, recorded)`,
    `  has(${DEMO_DEDUPE_HAS_EVENT_ID}): ${dedupeHasSeen} (seen — and again: ${dedupeHasSeenAgain}); stats size ${dedupeHasStatsAfterProbes.size}, hits ${dedupeHasStatsAfterProbes.hits}, misses ${dedupeHasStatsAfterProbes.misses}, evictions ${dedupeHasStatsAfterProbes.evictions} — unchanged by the probes`,
    `  fixed clock +${DEMO_DEDUPE_TTL_MS} ms = TTL: has(${DEMO_DEDUPE_HAS_EVENT_ID}): ${dedupeHasExpired} (expired — the probes did not renew the record); checkAndRecord: ${dedupeHasRerecord} (new again — the expired probe did not revive it)`,
  );

  // --- Dedupe signed snapshot: sealed ids survive a restart ---
  // The unsigned snapshot above is trusted configuration: anyone
  // who can rewrite the persisted file can delete a consumed id
  // or inject a forged one, and the unsigned restore would
  // install it without a word. Here the same two-id story is
  // sealed instead: a FRESH dedupe under the same fixed clock and
  // 1-hour TTL records two fixed settlement eventIds (each new on
  // first sight, a duplicate on immediate redelivery), exports
  // them with exportSignedSnapshot() under a fixed demo-only
  // secret, and the envelope is round-tripped through JSON text —
  // the persistence channel a real receiver writes before
  // shutdown. A detached copy of the envelope with ONE byte
  // changed in the first entry's seenAtMs is then refused by
  // restoreSignedSnapshot() with the exact MAC-mismatch error,
  // and the untampered envelope restores with
  // restoreSignedSnapshot(): the restored store's observability
  // counters start at zero, the read-only `has` probe (#1176)
  // reads both ids as seen and an unseen id as new without
  // recording anything (stats unmoved), and a final
  // checkAndRecord pass confirms the probes consumed nothing —
  // both ids still read as duplicates and the unseen id still
  // reads as new. Hand-written expectations — written out here
  // from the signed snapshot docs in src/webhooks.ts and the
  // settlementEventDedupeSignedSnapshot tests, never derived by
  // calling the signed snapshot pair itself:
  //   - each fixed id's first checkAndRecord is false (new
  //     event) and its immediate second is true (duplicate);
  //   - exportSignedSnapshot() is exactly
  //     { v: 1, snapshot: { v: 1, entries: [[id1, startMs],
  //     [id2, startMs]] }, mac } with mac a 64-character
  //     lowercase hex HMAC-SHA256 digest;
  //   - the one-byte-tampered copy throws exactly
  //     DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR;
  //   - the restored store's stats() read immediately after
  //     restore is exactly { size: 2, hits: 0, misses: 0,
  //     evictions: 0 } — counters do not travel with the
  //     envelope;
  //   - on the restored store `has` reads [true, true] for the
  //     recorded ids and false for the unseen id, and stats()
  //     after those probes is still { size: 2, hits: 0, misses: 0,
  //     evictions: 0 };
  //   - a final checkAndRecord pass on the restored store reads
  //     [true, true] for the recorded ids and false for the
  //     unseen id, leaving its size at 3.
  // Only the envelope's version, the first 16 hex chars of its
  // MAC, and the entry count are printed — never the secret,
  // never the full MAC, never the full entries. The clock never
  // advances, so zero network, zero randomness, and no wall clock
  // enter the segment. The segment asserts all of this here,
  // outside the printed lines: a tamper that slipped through, a
  // restore that reopened the window, a probe that recorded an
  // id, or counters that travelled with the envelope would fail
  // the demo itself, not just a test.
  const dedupeSignedSnapshotSource = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_DEDUPE_START_MS,
  });
  const dedupeSignedSnapshotFirst = DEMO_DEDUPE_SIGNED_EVENT_IDS.map(
    (eventId) => dedupeSignedSnapshotSource.checkAndRecord(eventId),
  );
  const dedupeSignedSnapshotDuplicate =
    DEMO_DEDUPE_SIGNED_EVENT_IDS.map((eventId) =>
      dedupeSignedSnapshotSource.checkAndRecord(eventId),
    );
  const dedupeSignedSnapshot =
    dedupeSignedSnapshotSource.exportSignedSnapshot(
      DEMO_DEDUPE_SIGNED_SECRET,
    );
  const dedupeSignedSnapshotTamperedEnvelope: SettlementEventDedupeSignedSnapshotEnvelope =
    JSON.parse(JSON.stringify(dedupeSignedSnapshot)) as SettlementEventDedupeSignedSnapshotEnvelope;
  dedupeSignedSnapshotTamperedEnvelope.snapshot.entries[0]![1] =
    DEMO_DEDUPE_START_MS + 1;
  let dedupeSignedSnapshotTamperedError = "";
  try {
    SettlementEventDedupe.restoreSignedSnapshot(
      dedupeSignedSnapshotTamperedEnvelope,
      DEMO_DEDUPE_SIGNED_SECRET,
      {
        ttlMs: DEMO_DEDUPE_TTL_MS,
        now: () => DEMO_DEDUPE_START_MS,
      },
    );
  } catch (err) {
    dedupeSignedSnapshotTamperedError =
      err instanceof Error ? err.message : String(err);
  }
  const dedupeSignedSnapshotRestored =
    SettlementEventDedupe.restoreSignedSnapshot(
      JSON.parse(JSON.stringify(dedupeSignedSnapshot)) as unknown,
      DEMO_DEDUPE_SIGNED_SECRET,
      {
        ttlMs: DEMO_DEDUPE_TTL_MS,
        now: () => DEMO_DEDUPE_START_MS,
      },
    );
  const dedupeSignedSnapshotStatsAfterRestore =
    dedupeSignedSnapshotRestored.stats();
  const dedupeSignedSnapshotHasSeen = DEMO_DEDUPE_SIGNED_EVENT_IDS.map(
    (eventId) => dedupeSignedSnapshotRestored.has(eventId),
  );
  const dedupeSignedSnapshotHasUnseen =
    dedupeSignedSnapshotRestored.has(DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID);
  const dedupeSignedSnapshotStatsAfterHas =
    dedupeSignedSnapshotRestored.stats();
  const dedupeSignedSnapshotRestoredSeen =
    DEMO_DEDUPE_SIGNED_EVENT_IDS.map((eventId) =>
      dedupeSignedSnapshotRestored.checkAndRecord(eventId),
    );
  const dedupeSignedSnapshotRestoredUnseen =
    dedupeSignedSnapshotRestored.checkAndRecord(
      DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID,
    );
  if (
    JSON.stringify(dedupeSignedSnapshotFirst) !== JSON.stringify([false, false]) ||
    JSON.stringify(dedupeSignedSnapshotDuplicate) !==
      JSON.stringify([true, true]) ||
    dedupeSignedSnapshot.v !== 1 ||
    !/^[0-9a-f]{64}$/.test(dedupeSignedSnapshot.mac) ||
    JSON.stringify(dedupeSignedSnapshot.snapshot) !==
      JSON.stringify({
        v: 1,
        entries: [
          [DEMO_DEDUPE_SIGNED_EVENT_IDS[0], DEMO_DEDUPE_START_MS],
          [DEMO_DEDUPE_SIGNED_EVENT_IDS[1], DEMO_DEDUPE_START_MS],
        ],
      }) ||
    dedupeSignedSnapshotTamperedError !==
      DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR ||
    JSON.stringify(dedupeSignedSnapshotStatsAfterRestore) !==
      JSON.stringify({ size: 2, hits: 0, misses: 0, evictions: 0 }) ||
    JSON.stringify(dedupeSignedSnapshotHasSeen) !==
      JSON.stringify([true, true]) ||
    dedupeSignedSnapshotHasUnseen !== false ||
    JSON.stringify(dedupeSignedSnapshotStatsAfterHas) !==
      JSON.stringify({ size: 2, hits: 0, misses: 0, evictions: 0 }) ||
    JSON.stringify(dedupeSignedSnapshotRestoredSeen) !==
      JSON.stringify([true, true]) ||
    dedupeSignedSnapshotRestoredUnseen !== false ||
    dedupeSignedSnapshotRestored.size !== 3
  ) {
    throw new Error(
      "demo fixture broken: SettlementEventDedupe signed snapshot does not match the hand-pinned contract (two ids new then duplicate, envelope exactly the pinned v1 snapshot with a 64-hex MAC, one-byte tamper refused with the pinned MAC-mismatch error, restored counters at zero, has probes read both ids seen and the unseen id new without moving stats, final checkAndRecord confirms both ids still duplicates and the unseen id new after restore)",
    );
  }
  lines.push(
    "",
    "Dedupe signed snapshot (SettlementEventDedupe exportSignedSnapshot / restoreSignedSnapshot across a restart):",
    `  source dedupe (fixed clock ${new Date(DEMO_DEDUPE_START_MS).toISOString()}, TTL ${DEMO_DEDUPE_TTL_MS} ms): eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[0]} — checkAndRecord: ${dedupeSignedSnapshotFirst[0]} (new event), again: ${dedupeSignedSnapshotDuplicate[0]} (duplicate); eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[1]} — checkAndRecord: ${dedupeSignedSnapshotFirst[1]} (new event), again: ${dedupeSignedSnapshotDuplicate[1]} (duplicate)`,
    `  exportSignedSnapshot(): v ${dedupeSignedSnapshot.v}, mac ${dedupeSignedSnapshot.mac.slice(0, 16)}… (64 lowercase hex chars, HMAC-SHA256 over the canonical snapshot under the demo secret — the secret is never printed or persisted), ${dedupeSignedSnapshot.snapshot.entries.length} entries`,
    `  tampered envelope rejected: one byte changed in the first entry's seenAtMs (${DEMO_DEDUPE_START_MS} -> ${DEMO_DEDUPE_START_MS + 1}) throws "${dedupeSignedSnapshotTamperedError}" — a rewritten entry fails before any snapshot parsing`,
    `  after JSON round-trip + SettlementEventDedupe.restoreSignedSnapshot(): stats size ${dedupeSignedSnapshotStatsAfterRestore.size}, hits ${dedupeSignedSnapshotStatsAfterRestore.hits}, misses ${dedupeSignedSnapshotStatsAfterRestore.misses}, evictions ${dedupeSignedSnapshotStatsAfterRestore.evictions} — counters restart at zero, the recorded ids do not`,
    `  restored dedupe: has(${DEMO_DEDUPE_SIGNED_EVENT_IDS[0]}): ${dedupeSignedSnapshotHasSeen[0]}, has(${DEMO_DEDUPE_SIGNED_EVENT_IDS[1]}): ${dedupeSignedSnapshotHasSeen[1]}, has(${DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID}): ${dedupeSignedSnapshotHasUnseen} — probes record nothing, stats still size ${dedupeSignedSnapshotStatsAfterHas.size}, hits ${dedupeSignedSnapshotStatsAfterHas.hits}, misses ${dedupeSignedSnapshotStatsAfterHas.misses}, evictions ${dedupeSignedSnapshotStatsAfterHas.evictions}`,
    `  restored dedupe: eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[0]} — checkAndRecord: ${dedupeSignedSnapshotRestoredSeen[0]} (duplicate — the signed restore did not reopen the dedupe window); eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[1]} — checkAndRecord: ${dedupeSignedSnapshotRestoredSeen[1]} (duplicate); eventId ${DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID} — checkAndRecord: ${dedupeSignedSnapshotRestoredUnseen} (new event, recorded)`,
  );

  // --- Retry-After parsing: how the sender reads a 429 hint ---
  // Dedupe is the receiver's half of a retried delivery; this is the
  // sender's half. When a settlement-webhook endpoint answers 429,
  // `deliverSettlementWebhook` reads its `Retry-After` header through
  // `parseRetryAfter` before the next attempt — but the demo never
  // runs a live delivery, so the two hint forms were never shown.
  // A fixed 9-value corpus is parsed against one injected fixed now
  // (DEMO_RETRY_AFTER_NOW_MS — the webhook's `at`, second-aligned so
  // the HTTP-date strings below land exactly). Hand-pinned
  // expectations, written from the documented semantics
  // (delay-seconds -> seconds * 1000; an HTTP-date ->
  // max(0, date - now); signed numbers, garbage, and absent values
  // -> undefined), never derived by calling parseRetryAfter itself
  // (the demo tests cross-check the printed results against the
  // bench fixture's independently pinned corpus as well). The last
  // two cases pin the Node timer ceiling (backlog #1476):
  // `parseRetryAfter` clamps both branches to 2^31 - 1 ms, so an
  // over-ceiling delay-seconds hint and a far-future HTTP-date both
  // wait the ceiling instead of misfiring after ~1ms:
  //   "2"                                    -> 2000
  //   " 30 " (whitespace is trimmed)         -> 30000
  //   "Fri, 06 Mar 2026 08:17:05 GMT" (+5 s) -> 5000
  //   "Fri, 06 Mar 2026 08:16:59 GMT" (-1 s) -> 0
  //   "-5" (signed)                          -> undefined
  //   "banana"                               -> undefined
  //   "999999999999999999999" (over ceiling)  -> 2147483647
  //   "Sun, 05 Apr 2026 08:17:00 GMT" (+30 d)-> 2147483647
  //   null                                   -> undefined
  const RETRY_AFTER_CASES: ReadonlyArray<string | null> = [
    "2",
    " 30 ",
    new Date(DEMO_RETRY_AFTER_NOW_MS + 5000).toUTCString(),
    new Date(DEMO_RETRY_AFTER_NOW_MS - 1000).toUTCString(),
    "-5",
    "banana",
    "999999999999999999999",
    new Date(DEMO_RETRY_AFTER_NOW_MS + 30 * 24 * 60 * 60 * 1000).toUTCString(),
    null,
  ];
  const retryAfterParsed = RETRY_AFTER_CASES.map((value) => ({
    value,
    parsed: parseRetryAfter(value, DEMO_RETRY_AFTER_NOW_MS),
  }));
  lines.push(
    "",
    "Retry-After parsing (parseRetryAfter on a fixed clock):",
    `  fixed now: ${DEMO_WEBHOOK_AT} — every value below is parsed against this injected instant, never the wall clock`,
  );
  for (const { value, parsed } of retryAfterParsed) {
    const shown = value === null ? "null" : `"${value}"`;
    lines.push(
      `  parseRetryAfter(${shown}) -> ${parsed === undefined ? "undefined" : parsed}`,
    );
  }
  lines.push(
    "  sender rule: on a 429 the parsed hint, clamped by maxRetryDelayMs, sets the wait before the next attempt; undefined — absent or unparsable — falls back to exponential backoff",
    "  sender rule: a hint past the Node timer ceiling (2^31 - 1 ms, ~24.8 days) waits the ceiling instead of misfiring after ~1ms — an over-large hint never becomes an immediate retry",
  );

  // --- Dispute branch: DISPUTED -> quorum arbitration -> REFUNDED ---
  // A second escrow, funded with the same golden deposit, whose
  // milestone fails verification. The quorum clock is injected with
  // the fixed approval timestamps above, so approvalLog() — and the
  // whole printout — stays deterministic.
  const disputeEscrow = new Escrow(DEMO_DISPUTE_ESCROW_ID);
  let approvalTick = 0;
  // One config object, shared by createQuorum below and the later
  // restoreQuorum call: restore validates the snapshot against the
  // config it is restored into (threshold / signer set must match),
  // and the shared injected clock keeps approval timestamps on the
  // fixed DEMO_QUORUM_APPROVAL_ATS sequence across the restore —
  // the first approval stamps ATS[0], the post-restore approval
  // stamps ATS[1], exactly as without a restart. (Counting never
  // consults the clock here: with no maxApprovalAgeMs configured,
  // approvals do not expire.)
  const quorumConfig: QuorumConfig = {
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_QUORUM_APPROVAL_ATS[
          Math.min(approvalTick++, DEMO_QUORUM_APPROVAL_ATS.length - 1)
        ]!,
      ),
  };
  let disputeQuorum = createQuorum(quorumConfig);
  lines.push(
    "",
    "Dispute branch (DISPUTE -> quorum arbitration -> refund):",
    `Escrow ${disputeEscrow.id}: ${disputeEscrow.state}`,
    `  quorum: ${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length} arbitrators (${DEMO_QUORUM_SIGNERS.join(", ")}) — demo scale of the README FAQ's 5/9 DAO multi-sig, same M-of-N rule`,
  );
  for (const { event, actor, note, at, amount } of disputeSteps) {
    const from = disputeEscrow.state;
    const to = disputeEscrow.dispatch(event, note, amount, { actor, at });
    lines.push(`  ${event.padEnd(18)} ${from.padEnd(19)} -> ${to}  (${actor})`);
  }

  // Remaining approvals: the number a multi-sig UI shows before the
  // next vote is cast. Read before the first vote, after it, and at
  // threshold — collected + remaining always equals the threshold,
  // and each reading is hand-pinned to its exact value.
  const quorumRemainingBeforeFirstVote = disputeQuorum.remainingApprovals();
  if (quorumRemainingBeforeFirstVote !== DEMO_QUORUM_THRESHOLD) {
    throw new Error(
      "demo fixture broken: dispute quorum remaining approvals are not the full threshold before the first vote",
    );
  }
  if (
    disputeQuorum.approvalCount() + quorumRemainingBeforeFirstVote !==
    DEMO_QUORUM_THRESHOLD
  ) {
    throw new Error(
      "demo fixture broken: dispute quorum collected + remaining do not add up to the threshold before the first vote",
    );
  }
  lines.push(
    `  remaining approvals before first vote: ${quorumRemainingBeforeFirstVote} (collected ${disputeQuorum.approvalCount()} + remaining ${quorumRemainingBeforeFirstVote} = threshold ${DEMO_QUORUM_THRESHOLD})`,
  );

  // First vote: 1/2, below threshold. The arbitration attempt must be
  // refused with the explicit quorum error and leave no trace: same
  // state, same history length before and after.
  disputeQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  lines.push(
    `  approve ${DEMO_QUORUM_SIGNERS[0]}        quorum ${disputeQuorum.approvalCount()}/${disputeQuorum.threshold} — hasQuorum: ${disputeQuorum.hasQuorum()}`,
  );
  const quorumRemainingAfterFirstVote = disputeQuorum.remainingApprovals();
  if (quorumRemainingAfterFirstVote !== DEMO_QUORUM_THRESHOLD - 1) {
    throw new Error(
      "demo fixture broken: dispute quorum remaining approvals are not threshold - 1 after the first vote",
    );
  }
  if (
    disputeQuorum.approvalCount() + quorumRemainingAfterFirstVote !==
    DEMO_QUORUM_THRESHOLD
  ) {
    throw new Error(
      "demo fixture broken: dispute quorum collected + remaining do not add up to the threshold after the first vote",
    );
  }
  lines.push(
    `  remaining approvals after first vote: ${quorumRemainingAfterFirstVote} (collected ${disputeQuorum.approvalCount()} + remaining ${quorumRemainingAfterFirstVote} = threshold ${DEMO_QUORUM_THRESHOLD})`,
  );

  // --- Simulated restart: snapshot -> JSON -> restoreQuorum ---
  // The arbitration process restarts mid-collection: the quorum's
  // state survives only as its snapshot, persisted as JSON text and
  // parsed back (the snapshot is the export format — restore
  // re-validates the signer set and threshold against the config).
  // The restored quorum must count exactly what the pre-snapshot
  // quorum counted (1 approval, below threshold); collection then
  // continues on the restored instance, not the original — the
  // refused attempt and the second vote below both run against it.
  const countBeforeSnapshot = disputeQuorum.approvalCount();
  const hasQuorumBeforeSnapshot = disputeQuorum.hasQuorum();
  const quorumSnapshot = disputeQuorum.snapshot();
  const restoredQuorum = restoreQuorum(
    quorumConfig,
    JSON.parse(JSON.stringify(quorumSnapshot)),
  );
  const quorumRestoredApprovalCount = restoredQuorum.approvalCount();
  const quorumRestoredHasQuorum = restoredQuorum.hasQuorum();
  lines.push(
    `  quorum snapshot: ${quorumSnapshot.approvals.length} approval(s) persisted via JSON round-trip (v${quorumSnapshot.v}, threshold ${quorumSnapshot.threshold}, signers ${quorumSnapshot.signers.join(", ")})`,
    `  quorum restored: approvalCount ${quorumRestoredApprovalCount}/${restoredQuorum.threshold} — hasQuorum: ${quorumRestoredHasQuorum} (matches pre-snapshot ${countBeforeSnapshot}/${quorumSnapshot.threshold} — hasQuorum: ${hasQuorumBeforeSnapshot})`,
  );
  disputeQuorum = restoredQuorum;

  const historyBeforeAttempt = disputeEscrow.history.length;
  let arbitrationRejection = "";
  try {
    dispatchArbitration(disputeEscrow, disputeQuorum, "refund", "Refund the sponsor", {
      actor: DEMO_QUORUM_SIGNERS[0],
      at: DEMO_ARBITRATION_ATTEMPT_AT,
    });
  } catch (err) {
    arbitrationRejection = err instanceof Error ? err.message : String(err);
  }
  lines.push(
    `  dispatchArbitration("refund") rejected: ${arbitrationRejection} — escrow unchanged at ${disputeEscrow.state} (history ${historyBeforeAttempt} -> ${disputeEscrow.history.length} entries)`,
  );

  // Second vote — cast on the restored quorum — reaches the
  // threshold; the same call now dispatches
  // ARBITRATE_REFUND (actor + fixed `at` forwarded to the audit entry)
  // and the full deposit returns to the sponsor.
  disputeQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  lines.push(
    `  approve ${DEMO_QUORUM_SIGNERS[1]}        quorum ${disputeQuorum.approvalCount()}/${disputeQuorum.threshold} — hasQuorum: ${disputeQuorum.hasQuorum()}`,
  );
  const quorumRemainingAtThreshold = disputeQuorum.remainingApprovals();
  if (quorumRemainingAtThreshold !== 0) {
    throw new Error(
      "demo fixture broken: dispute quorum remaining approvals are not 0 at threshold",
    );
  }
  if (
    disputeQuorum.approvalCount() + quorumRemainingAtThreshold !==
    DEMO_QUORUM_THRESHOLD
  ) {
    throw new Error(
      "demo fixture broken: dispute quorum collected + remaining do not add up to the threshold at threshold",
    );
  }
  lines.push(
    `  remaining approvals at threshold: ${quorumRemainingAtThreshold} (collected ${disputeQuorum.approvalCount()} + remaining ${quorumRemainingAtThreshold} = threshold ${DEMO_QUORUM_THRESHOLD})`,
  );
  const disputeFrom = disputeEscrow.state;
  const disputeTo = dispatchArbitration(
    disputeEscrow,
    disputeQuorum,
    "refund",
    "Dispute upheld — refund the sponsor",
    { actor: DEMO_QUORUM_SIGNERS[1], at: DEMO_ARBITRATION_AT },
  );
  lines.push(
    `  ${"ARBITRATE_REFUND".padEnd(18)} ${disputeFrom.padEnd(19)} -> ${disputeTo}  (${DEMO_QUORUM_SIGNERS[1]})`,
  );

  const disputeReport = buildSettlementReport({
    escrowId: disputeEscrow.id,
    history: disputeEscrow.history,
    finalState: disputeEscrow.state,
    deposit: fees,
  });
  lines.push(
    "",
    `Final state: ${disputeEscrow.state} (terminal: ${disputeEscrow.isTerminal})`,
    "History (append-only audit trail):",
    "  seq  event              from                 -> to                   actor        at",
  );
  for (const h of disputeEscrow.history) {
    const amount = h.amount !== undefined ? `  amount ${h.amount}` : "";
    lines.push(
      `  ${String(h.seq).padStart(3)}  ${h.event.padEnd(18)} ${h.from.padEnd(20)} -> ${h.to.padEnd(20)} ${String(h.actor ?? "-").padEnd(12)} ${h.at}${amount}`,
    );
  }
  lines.push("", "Settlement report (dispute refund):");
  lines.push(renderReport(disputeReport));

  // --- Settlement webhook deterministic eventId: the rebuild contract ---
  // #1430 made the default `eventId` deterministic: it is derived from
  // the report's settlement-evidence anchor (`terminalSeq` +
  // `terminalHash`, stamped by `buildSettlementReport` from the audit
  // chain tip) as `settlement-<escrowId>-<terminalSeq>-<first 12 hex
  // of terminalHash>`. Rebuilding the SAME settlement (the same report,
  // fixed `now`, no `eventId` option) must therefore re-issue the SAME
  // `eventId` and — the payload bytes being identical — the SAME
  // signature: a redelivery is a redelivery, not a second settlement.
  // A DIFFERENT escrow's settlement derives a different id, and an
  // explicit `eventId` still overrides the derived default. The two
  // rebuilds are then fed to a fresh `SettlementEventDedupe` on the
  // fixed clock: the first sighting is new, the rebuild is a duplicate,
  // so the receiver books the settlement once. All shapes are asserted
  // HERE, outside the printing: a rebuild that minted a fresh id, a
  // signature that moved, or a dedupe that booked twice would fail the
  // demo itself, not just a test. No wall clock, randomness, or network
  // enters it: both builds share the fixed `now`, and the reports carry
  // their anchors from the hash-chained histories above.
  const webhookDeterministicFirst = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_WEBHOOK_AT,
  });
  const webhookDeterministicSecond = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_WEBHOOK_AT,
  });
  const webhookDeterministicOther = buildSettlementWebhook(disputeReport, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_WEBHOOK_AT,
  });
  const webhookDeterministicExplicit = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_WEBHOOK_EVENT_ID,
  });
  const webhookDeterministicDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_DEDUPE_START_MS,
  });
  const webhookDeterministicDedupeFirst =
    webhookDeterministicDedupe.checkAndRecord(
      webhookDeterministicFirst.payload.eventId,
    );
  const webhookDeterministicDedupeSecond =
    webhookDeterministicDedupe.checkAndRecord(
      webhookDeterministicSecond.payload.eventId,
    );
  if (
    webhookDeterministicFirst.payload.eventId !==
      webhookDeterministicSecond.payload.eventId ||
    webhookDeterministicFirst.signature !==
      webhookDeterministicSecond.signature ||
    webhookDeterministicFirst.payload.eventId ===
      webhookDeterministicOther.payload.eventId ||
    webhookDeterministicExplicit.payload.eventId !== DEMO_WEBHOOK_EVENT_ID ||
    webhookDeterministicDedupeFirst !== false ||
    webhookDeterministicDedupeSecond !== true ||
    !verifySettlementWebhook(
      JSON.stringify(webhookDeterministicFirst.payload),
      webhookDeterministicFirst.signature,
      DEMO_WEBHOOK_SECRET,
    )
  ) {
    throw new Error(
      "demo fixture broken: settlement webhook deterministic eventId does not match the pinned shape (rebuilding the same settlement re-issues the same eventId and signature, a different escrow derives a different id, an explicit eventId still overrides, and the receiver dedupe counts the first build new and the rebuild a duplicate)",
    );
  }
  lines.push(
    "",
    "Settlement webhook deterministic eventId (same settlement rebuilt, no eventId option):",
    `  first build:  eventId ${webhookDeterministicFirst.payload.eventId} (signature ${webhookDeterministicFirst.signature})`,
    `  second build: eventId ${webhookDeterministicSecond.payload.eventId} — identical eventId and signature (a rebuild re-issues the notification, it is not a new settlement)`,
    `  other escrow: eventId ${webhookDeterministicOther.payload.eventId} (a different settlement derives a different id)`,
    `  explicit eventId: ${webhookDeterministicExplicit.payload.eventId} (an explicit eventId still overrides the derived default)`,
    `  receiver dedupe: first delivery new (${webhookDeterministicDedupeFirst}), rebuild duplicate (${webhookDeterministicDedupeSecond}) — the rebuild is dropped, not booked twice`,
  );

  // --- Signed quorum snapshot: HMAC envelope (tamper-evident restart) ---
  // The dispute branch above restarts the quorum through its UNSIGNED
  // snapshot — trusted configuration, fine inside one process. A
  // snapshot that crosses an untrusted boundary (a persisted file a
  // restart reads back) needs the HMAC envelope instead: a rewritten
  // approval, a flipped `verified` flag, or an invented vote must
  // fail at restore, not install silently. A FRESH quorum (2-of-3,
  // same signer ids as the dispute quorum, its own injected clock on
  // the same fixed approval timestamps) collects two votes to
  // threshold and is sealed with exportSignedQuorumSnapshot under the
  // fixed demo secret. A detached copy with exactly one byte changed
  // inside the snapshot — the final digit of the first approval's
  // timestamp (".000Z" -> ".001Z") — is then refused with the pinned
  // MAC-mismatch error; the untampered envelope restores through a
  // JSON round-trip at the identical count with identical approvals;
  // an envelope sealed with a fixed past expiresAt is refused once
  // the injected restore clock passes it; and restoring the untampered
  // envelope under a different secret fails exactly like tampering.
  // Hand-pinned expectations, asserted HERE, outside the printing: a
  // tamper that slipped through, a restore that lost a vote, an
  // expired envelope that installed, or a wrong secret that verified
  // would fail the demo itself, not just a test. Only the envelope's
  // version, the first 16 hex chars of its MAC, and the approval
  // timestamps are printed — never the secret, never the full MAC.
  // The clock never advances past the fixed fixtures, so zero network,
  // zero randomness, and no wall clock enter the segment.
  let signedQuorumApprovalTick = 0;
  const signedQuorumConfig: QuorumConfig = {
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_QUORUM_APPROVAL_ATS[
          Math.min(
            signedQuorumApprovalTick++,
            DEMO_QUORUM_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
  };
  const signedQuorum = createQuorum(signedQuorumConfig);
  signedQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  signedQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const quorumSignedEnvelope = exportSignedQuorumSnapshot(
    signedQuorum,
    DEMO_QUORUM_SIGNED_SECRET,
  );
  const signedFirstApproval =
    quorumSignedEnvelope.snapshot.approvals[0];
  if (signedFirstApproval === undefined) {
    throw new Error(
      "demo fixture broken: signed quorum snapshot segment expects at least one approval in the sealed snapshot",
    );
  }
  const signedFirstApprovalAt = signedFirstApproval.at;
  if (!signedFirstApprovalAt.endsWith("0Z")) {
    throw new Error(
      "demo fixture broken: signed quorum snapshot segment expects the first approval timestamp to end in 0Z so the one-byte tamper is well-defined",
    );
  }
  const signedTamperedApprovalAt = `${signedFirstApprovalAt.slice(0, -2)}1Z`;
  const quorumSignedTamperedEnvelope: QuorumSignedSnapshotEnvelope = {
    ...quorumSignedEnvelope,
    snapshot: {
      ...quorumSignedEnvelope.snapshot,
      approvals: [
        {
          ...signedFirstApproval,
          at: signedTamperedApprovalAt,
        },
        ...quorumSignedEnvelope.snapshot.approvals.slice(1),
      ],
    },
  };
  let quorumSignedTamperError = "";
  try {
    restoreSignedQuorumSnapshot(
      signedQuorumConfig,
      JSON.parse(JSON.stringify(quorumSignedTamperedEnvelope)),
      DEMO_QUORUM_SIGNED_SECRET,
    );
  } catch (err) {
    quorumSignedTamperError = err instanceof Error ? err.message : String(err);
  }
  const quorumSignedRestored = restoreSignedQuorumSnapshot(
    signedQuorumConfig,
    JSON.parse(JSON.stringify(quorumSignedEnvelope)),
    DEMO_QUORUM_SIGNED_SECRET,
  );
  const quorumSignedRestoredApprovalCount =
    quorumSignedRestored.approvalCount();
  const quorumSignedRestoredHasQuorum = quorumSignedRestored.hasQuorum();
  const quorumSignedRestoredApprovals = [...quorumSignedRestored.approvals()];
  const quorumSignedExpiredEnvelope = exportSignedQuorumSnapshot(
    signedQuorum,
    DEMO_QUORUM_SIGNED_SECRET,
    { expiresAt: DEMO_QUORUM_SIGNED_EXPIRES_AT },
  );
  let quorumSignedExpiredError = "";
  try {
    restoreSignedQuorumSnapshot(
      signedQuorumConfig,
      JSON.parse(JSON.stringify(quorumSignedExpiredEnvelope)),
      DEMO_QUORUM_SIGNED_SECRET,
      { now: DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS },
    );
  } catch (err) {
    quorumSignedExpiredError =
      err instanceof Error ? err.message : String(err);
  }
  let quorumSignedWrongSecretError = "";
  try {
    restoreSignedQuorumSnapshot(
      signedQuorumConfig,
      JSON.parse(JSON.stringify(quorumSignedEnvelope)),
      DEMO_QUORUM_SIGNED_WRONG_SECRET,
    );
  } catch (err) {
    quorumSignedWrongSecretError =
      err instanceof Error ? err.message : String(err);
  }
  if (
    quorumSignedEnvelope.v !== 1 ||
    !/^[0-9a-f]{64}$/.test(quorumSignedEnvelope.mac) ||
    signedQuorum.approvalCount() !== DEMO_QUORUM_THRESHOLD ||
    signedQuorum.hasQuorum() !== true ||
    quorumSignedTamperError !== DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR ||
    quorumSignedRestoredApprovalCount !== DEMO_QUORUM_THRESHOLD ||
    quorumSignedRestoredHasQuorum !== true ||
    JSON.stringify(quorumSignedRestoredApprovals) !==
      JSON.stringify([
        DEMO_QUORUM_SIGNERS[0],
        DEMO_QUORUM_SIGNERS[1],
      ]) ||
    JSON.stringify(quorumSignedRestored.snapshot().approvals) !==
      JSON.stringify(quorumSignedEnvelope.snapshot.approvals) ||
    quorumSignedExpiredEnvelope.expiresAt !==
      DEMO_QUORUM_SIGNED_EXPIRES_AT ||
    quorumSignedExpiredError !== DEMO_QUORUM_SIGNED_EXPIRED_ERROR ||
    quorumSignedWrongSecretError !== DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR
  ) {
    throw new Error(
      "demo fixture broken: signed quorum snapshot segment does not match the pinned shape (fresh 2-of-3 quorum at threshold, v1 envelope with a 64-hex MAC, one-byte tamper refused with the pinned MAC-mismatch error, untampered envelope restoring at the identical count with identical approvals, expired envelope refused with the pinned expiry error, wrong secret refused exactly like tampering)",
    );
  }
  lines.push(
    "",
    "Signed quorum snapshot (HMAC envelope — a rewritten snapshot fails at restore):",
    `  quorum: ${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length} arbitrators (${DEMO_QUORUM_SIGNERS.join(", ")}) — ${DEMO_QUORUM_SIGNERS[0]} and ${DEMO_QUORUM_SIGNERS[1]} approved at ${DEMO_QUORUM_APPROVAL_ATS[0]} / ${DEMO_QUORUM_APPROVAL_ATS[1]}, quorum ${signedQuorum.approvalCount()}/${DEMO_QUORUM_THRESHOLD} — hasQuorum: ${signedQuorum.hasQuorum()}`,
    `  exportSignedQuorumSnapshot(): v ${quorumSignedEnvelope.v}, mac ${quorumSignedEnvelope.mac.slice(0, 16)}… (64 lowercase hex chars, HMAC-SHA256 over the canonical snapshot under the demo secret — the secret is never printed or persisted)`,
    `  tampered envelope rejected: one byte changed in the first approval's timestamp (${signedFirstApprovalAt} -> ${signedTamperedApprovalAt}) throws "${quorumSignedTamperError}" — a rewritten vote fails before any snapshot parsing`,
    `  original envelope restores: approvalCount ${quorumSignedRestoredApprovalCount}/${DEMO_QUORUM_THRESHOLD} — hasQuorum: ${quorumSignedRestoredHasQuorum}, approvals [${quorumSignedRestoredApprovals.join(", ")}] identical to the sealed snapshot`,
    `  expired envelope rejected: sealed with expiresAt ${DEMO_QUORUM_SIGNED_EXPIRES_AT}, restore at ${new Date(DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS).toISOString()} throws "${quorumSignedExpiredError}"`,
    `  wrong secret rejected: restore under a different secret throws "${quorumSignedWrongSecretError}" — a wrong key reads exactly like tampering`,
  );

  // --- Signed quorum approvals: approveSigned() verifies each vote ---
  // The envelope above protects a quorum's votes at rest; it says
  // nothing about how a vote got in. A FRESH quorum (2-of-3, same
  // signer ids as the dispute quorum, its own injected clock on the
  // same fixed approval timestamps) registers Ed25519 public keys
  // for arb-1 and arb-2 — arb-3 has none — and collects votes with
  // `approveSigned()`: each signer signs the canonical statement
  // `escrow-quorum:approve:<signerId>` (see the exported
  // `approvalStatement()` helper). arb-1's valid signature counts
  // and its log entry is marked `verified: true`; arb-2's signature
  // made with a different key is refused with the pinned
  // verification error and records nothing (count and log length
  // unchanged); arb-3, with no registered key, cannot use
  // `approveSigned()` at all and is refused with the pinned no-key
  // error; arb-2's valid signature then counts and the quorum
  // reaches threshold with both entries verified. The key pairs are
  // generated fresh on every run (Ed25519, demo-only, outside any
  // timing) — only the verification verdicts are printed, never a
  // key or a signature, so the segment prints byte-identical lines
  // on every run. Hand-pinned expectations, asserted HERE, outside
  // the printing: a bad signature that counted, an unregistered
  // signer that voted, or a missing `verified` flag would fail the
  // demo itself, not just a test. The clock never advances past the
  // fixed fixtures, so zero network, zero randomness, and no wall
  // clock enter the segment.
  let signedApprovalTick = 0;
  const signedApprovalKeyPairs = {
    [DEMO_QUORUM_SIGNERS[0]]: generateKeyPairSync("ed25519"),
    [DEMO_QUORUM_SIGNERS[1]]: generateKeyPairSync("ed25519"),
  };
  const signedApprovalWrongKeyPair = generateKeyPairSync("ed25519");
  const signedApprovalConfig: QuorumConfig = {
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_QUORUM_APPROVAL_ATS[
          Math.min(
            signedApprovalTick++,
            DEMO_QUORUM_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
    signerPublicKeys: {
      [DEMO_QUORUM_SIGNERS[0]]:
        signedApprovalKeyPairs[DEMO_QUORUM_SIGNERS[0]].publicKey,
      [DEMO_QUORUM_SIGNERS[1]]:
        signedApprovalKeyPairs[DEMO_QUORUM_SIGNERS[1]].publicKey,
    },
  };
  const signedApprovalQuorum = createQuorum(signedApprovalConfig);
  signedApprovalQuorum.approveSigned(
    DEMO_QUORUM_SIGNERS[0],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[0]),
      signedApprovalKeyPairs[DEMO_QUORUM_SIGNERS[0]].privateKey,
    ),
  );
  const quorumSignedApprovalCountAfterFirst =
    signedApprovalQuorum.approvalCount();
  const quorumSignedApprovalLogAfterFirst =
    signedApprovalQuorum.approvalLog();
  let quorumSignedApprovalWrongKeyError = "";
  try {
    signedApprovalQuorum.approveSigned(
      DEMO_QUORUM_SIGNERS[1],
      sign(
        null,
        approvalStatement(DEMO_QUORUM_SIGNERS[1]),
        signedApprovalWrongKeyPair.privateKey,
      ),
    );
  } catch (err) {
    quorumSignedApprovalWrongKeyError =
      err instanceof Error ? err.message : String(err);
  }
  const quorumSignedApprovalCountAfterWrongKey =
    signedApprovalQuorum.approvalCount();
  const quorumSignedApprovalLogAfterWrongKey =
    signedApprovalQuorum.approvalLog();
  let quorumSignedApprovalNoKeyError = "";
  try {
    signedApprovalQuorum.approveSigned(
      DEMO_QUORUM_SIGNERS[2],
      sign(
        null,
        approvalStatement(DEMO_QUORUM_SIGNERS[2]),
        signedApprovalWrongKeyPair.privateKey,
      ),
    );
  } catch (err) {
    quorumSignedApprovalNoKeyError =
      err instanceof Error ? err.message : String(err);
  }
  signedApprovalQuorum.approveSigned(
    DEMO_QUORUM_SIGNERS[1],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[1]),
      signedApprovalKeyPairs[DEMO_QUORUM_SIGNERS[1]].privateKey,
    ),
  );
  const quorumSignedApprovalCount = signedApprovalQuorum.approvalCount();
  const quorumSignedApprovalHasQuorum = signedApprovalQuorum.hasQuorum();
  const quorumSignedApprovalLog = [...signedApprovalQuorum.approvalLog()];
  if (
    quorumSignedApprovalCountAfterFirst !== 1 ||
    quorumSignedApprovalLogAfterFirst.length !== 1 ||
    quorumSignedApprovalLogAfterFirst[0]!.verified !== true ||
    quorumSignedApprovalWrongKeyError !==
      DEMO_QUORUM_SIGNED_WRONG_KEY_ERROR ||
    quorumSignedApprovalCountAfterWrongKey !== 1 ||
    quorumSignedApprovalLogAfterWrongKey.length !== 1 ||
    quorumSignedApprovalNoKeyError !== DEMO_QUORUM_SIGNED_NO_KEY_ERROR ||
    quorumSignedApprovalCount !== DEMO_QUORUM_THRESHOLD ||
    quorumSignedApprovalHasQuorum !== true ||
    JSON.stringify(quorumSignedApprovalLog) !==
      JSON.stringify([
        {
          signerId: DEMO_QUORUM_SIGNERS[0],
          at: DEMO_QUORUM_APPROVAL_ATS[0],
          verified: true,
        },
        {
          signerId: DEMO_QUORUM_SIGNERS[1],
          at: DEMO_QUORUM_APPROVAL_ATS[1],
          verified: true,
        },
      ])
  ) {
    throw new Error(
      "demo fixture broken: signed quorum approvals segment does not match the pinned shape (fresh 2-of-3 quorum with Ed25519 keys registered for arb-1 and arb-2, arb-3 unregistered; arb-1's valid signature counts with a verified log entry; arb-2's wrong-key signature is refused with the pinned verification error and records nothing; arb-3's approveSigned is refused with the pinned no-key error; arb-2's valid signature then counts and the quorum reaches threshold with both log entries verified at the fixed approval timestamps)",
    );
  }
  lines.push(
    "",
    "Signed quorum approvals (approveSigned — a vote counts only after its Ed25519 signature verifies):",
    `  quorum: ${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length} arbitrators (${DEMO_QUORUM_SIGNERS.join(", ")}) — ${DEMO_QUORUM_SIGNERS[0]} and ${DEMO_QUORUM_SIGNERS[1]} registered Ed25519 public keys, ${DEMO_QUORUM_SIGNERS[2]} has none`,
    `  approveSigned ${DEMO_QUORUM_SIGNERS[0]} quorum ${quorumSignedApprovalCountAfterFirst}/${DEMO_QUORUM_THRESHOLD} — hasQuorum: false, log verified: [true]`,
    `  approveSigned ${DEMO_QUORUM_SIGNERS[1]} (wrong key) rejected: ${quorumSignedApprovalWrongKeyError} — no vote recorded (quorum still ${quorumSignedApprovalCountAfterWrongKey}/${DEMO_QUORUM_THRESHOLD}, log still ${quorumSignedApprovalLogAfterWrongKey.length} entry)`,
    `  approveSigned ${DEMO_QUORUM_SIGNERS[2]} (no key) rejected: ${quorumSignedApprovalNoKeyError}`,
    `  approveSigned ${DEMO_QUORUM_SIGNERS[1]} quorum ${quorumSignedApprovalCount}/${DEMO_QUORUM_THRESHOLD} — hasQuorum: ${quorumSignedApprovalHasQuorum}, log verified: [${quorumSignedApprovalLog.map((entry) => String(entry.verified)).join(", ")}]`,
  );

  // --- Verified-only arbitration: requireVerifiedApprovals gates on verified votes ---
  // The signed-approvals segment proved a vote counts only after its
  // signature verifies; this segment shows what that proof is *for*.
  // A FRESH escrow (DEMO-ESC-046, its own fixed timestamps) is funded
  // with the golden deposit, its milestone fails verification, and it
  // sits DISPUTED. A fresh 2-of-3 quorum (same signer ids, its own
  // injected clock on the segment's fixed approval timestamps,
  // Ed25519 keys registered for arb-1 and arb-2) collects a MIXED
  // quorum: arb-1 votes with a valid signature (verified), arb-2
  // votes with a plain `approve()` claim (unverified). The plain
  // count reaches threshold (2/2) and `hasQuorum()` reads true — but
  // the verified-only count reads 1/2, so `dispatchArbitration(...,
  // { requireVerifiedApprovals: true })` refuses with the pinned
  // `arbitration requires quorum: 1/2 verified approvals` error and
  // leaves the escrow untouched: same state, same history length.
  // arb-2 then upgrades the same vote in place with
  // `approveSigned()` — the log entry keeps its timestamp, only the
  // `verified` flag flips — and the *same* arbitration call now
  // releases the escrow: the audit note records the verified count
  // and verified signers only, so the plain claim never appears in
  // it. The key pairs are generated fresh on every run (Ed25519,
  // demo-only, outside any timing) — only the verdicts are printed,
  // never a key or a signature, so the segment prints byte-identical
  // lines on every run. Hand-pinned expectations, asserted HERE,
  // outside the printing: a plain claim that passed the verified
  // gate, a refusal that mutated the escrow, or an upgrade that
  // appended a second log entry would fail the demo itself, not just
  // a test. The clock never advances past the fixed fixtures, so zero
  // network, zero randomness, and no wall clock enter the segment.
  const verifiedArbitrationEscrow = new Escrow(
    DEMO_VERIFIED_ARBITRATION_ESCROW_ID,
  );
  for (const { event, actor, note, at, amount } of verifiedArbitrationSteps) {
    verifiedArbitrationEscrow.dispatch(event, note, amount, { actor, at });
  }
  let verifiedArbitrationTick = 0;
  const verifiedArbitrationKeyPairs = {
    [DEMO_QUORUM_SIGNERS[0]]: generateKeyPairSync("ed25519"),
    [DEMO_QUORUM_SIGNERS[1]]: generateKeyPairSync("ed25519"),
  };
  const verifiedArbitrationConfig: QuorumConfig = {
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[
          Math.min(
            verifiedArbitrationTick++,
            DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
    signerPublicKeys: {
      [DEMO_QUORUM_SIGNERS[0]]:
        verifiedArbitrationKeyPairs[DEMO_QUORUM_SIGNERS[0]].publicKey,
      [DEMO_QUORUM_SIGNERS[1]]:
        verifiedArbitrationKeyPairs[DEMO_QUORUM_SIGNERS[1]].publicKey,
    },
  };
  const verifiedArbitrationQuorum = createQuorum(
    verifiedArbitrationConfig,
  );
  verifiedArbitrationQuorum.approveSigned(
    DEMO_QUORUM_SIGNERS[0],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[0]),
      verifiedArbitrationKeyPairs[DEMO_QUORUM_SIGNERS[0]].privateKey,
    ),
  );
  const verifiedArbitrationPlainCountAfterFirst =
    verifiedArbitrationQuorum.approvalCount();
  const verifiedArbitrationHasQuorumAfterFirst =
    verifiedArbitrationQuorum.hasQuorum();
  // The plain claim: arb-2 votes without a signature. It counts
  // toward the plain threshold and toward `hasQuorum()`, and toward
  // nothing in the verified-only view.
  verifiedArbitrationQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const verifiedArbitrationVerifiedCountBefore =
    verifiedArbitrationQuorum.verifiedApprovalCount();
  const verifiedArbitrationPlainCount =
    verifiedArbitrationQuorum.approvalCount();
  const verifiedArbitrationHasQuorum =
    verifiedArbitrationQuorum.hasQuorum();
  const verifiedArbitrationHistoryBeforeAttempt =
    verifiedArbitrationEscrow.history.length;
  let verifiedArbitrationRejection = "";
  try {
    dispatchArbitration(
      verifiedArbitrationEscrow,
      verifiedArbitrationQuorum,
      "release",
      DEMO_VERIFIED_ARBITRATION_NOTE,
      {
        actor: DEMO_QUORUM_SIGNERS[0],
        at: DEMO_VERIFIED_ARBITRATION_ATTEMPT_AT,
        requireVerifiedApprovals: true,
      },
    );
  } catch (err) {
    verifiedArbitrationRejection =
      err instanceof Error ? err.message : String(err);
  }
  const verifiedArbitrationHistoryAfterAttempt =
    verifiedArbitrationEscrow.history.length;
  // The same signer upgrades the same vote in place: the entry keeps
  // the timestamp its plain claim stamped, only `verified` flips.
  verifiedArbitrationQuorum.approveSigned(
    DEMO_QUORUM_SIGNERS[1],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[1]),
      verifiedArbitrationKeyPairs[DEMO_QUORUM_SIGNERS[1]].privateKey,
    ),
  );
  const verifiedArbitrationVerifiedCountAfter =
    verifiedArbitrationQuorum.verifiedApprovalCount();
  const verifiedArbitrationLog = [
    ...verifiedArbitrationQuorum.approvalLog(),
  ];
  const verifiedArbitrationFrom = verifiedArbitrationEscrow.state;
  const verifiedArbitrationTo = dispatchArbitration(
    verifiedArbitrationEscrow,
    verifiedArbitrationQuorum,
    "release",
    DEMO_VERIFIED_ARBITRATION_NOTE,
    {
      actor: DEMO_QUORUM_SIGNERS[0],
      at: DEMO_VERIFIED_ARBITRATION_RELEASE_AT,
      requireVerifiedApprovals: true,
    },
  );
  const verifiedArbitrationReleaseNote =
    verifiedArbitrationEscrow.history[
      verifiedArbitrationEscrow.history.length - 1
    ]!.note ?? "";
  if (
    verifiedArbitrationPlainCountAfterFirst !== 1 ||
    verifiedArbitrationHasQuorumAfterFirst !== false ||
    verifiedArbitrationVerifiedCountBefore !== 1 ||
    verifiedArbitrationPlainCount !== DEMO_QUORUM_THRESHOLD ||
    verifiedArbitrationHasQuorum !== true ||
    verifiedArbitrationRejection !==
      DEMO_VERIFIED_ARBITRATION_REJECTION ||
    verifiedArbitrationHistoryBeforeAttempt !== 3 ||
    verifiedArbitrationHistoryAfterAttempt !== 3 ||
    verifiedArbitrationVerifiedCountAfter !== DEMO_QUORUM_THRESHOLD ||
    JSON.stringify(verifiedArbitrationLog) !==
      JSON.stringify([
        {
          signerId: DEMO_QUORUM_SIGNERS[0],
          at: DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[0],
          verified: true,
        },
        {
          signerId: DEMO_QUORUM_SIGNERS[1],
          at: DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[1],
          verified: true,
        },
      ]) ||
    verifiedArbitrationFrom !== "DISPUTED" ||
    verifiedArbitrationTo !== "RELEASED" ||
    verifiedArbitrationEscrow.history.length !== 4 ||
    verifiedArbitrationEscrow.history[
      verifiedArbitrationEscrow.history.length - 1
    ]!.event !== "ARBITRATE_RELEASE" ||
    verifiedArbitrationReleaseNote !==
      `${DEMO_VERIFIED_ARBITRATION_NOTE} [quorum 2/2 [${DEMO_QUORUM_SIGNERS[0]}, ${DEMO_QUORUM_SIGNERS[1]}]]`
  ) {
    throw new Error(
      "demo fixture broken: verified-only arbitration segment does not match the pinned shape (fresh DISPUTED escrow DEMO-ESC-046 with a 3-entry history; mixed quorum of one verified vote and one plain claim reaches the plain threshold 2/2 while the verified count reads 1/2; the verified-only arbitration attempt is refused with the pinned error and leaves state and history untouched; the plain claim upgrades in place to verified with the same timestamp; the same call then releases the escrow and the audit note records only the verified signers)",
    );
  }
  lines.push(
    "",
    "Verified-only arbitration (requireVerifiedApprovals — only Ed25519-verified votes count toward the quorum):",
    `  Escrow ${verifiedArbitrationEscrow.id}: ${verifiedArbitrationFrom} (funded 10630, milestone failed verification)`,
    `  approveSigned ${DEMO_QUORUM_SIGNERS[0]} quorum ${verifiedArbitrationPlainCountAfterFirst}/${DEMO_QUORUM_THRESHOLD} — verified ${verifiedArbitrationVerifiedCountBefore}/${DEMO_QUORUM_THRESHOLD}, hasQuorum: ${verifiedArbitrationHasQuorumAfterFirst}`,
    `  approve ${DEMO_QUORUM_SIGNERS[1]} (unverified claim) quorum ${verifiedArbitrationPlainCount}/${DEMO_QUORUM_THRESHOLD} — verified ${verifiedArbitrationVerifiedCountBefore}/${DEMO_QUORUM_THRESHOLD}, hasQuorum: ${verifiedArbitrationHasQuorum}`,
    `  dispatchArbitration("release", requireVerifiedApprovals: true) rejected: ${verifiedArbitrationRejection} — escrow unchanged at ${verifiedArbitrationFrom} (history ${verifiedArbitrationHistoryBeforeAttempt} -> ${verifiedArbitrationHistoryAfterAttempt} entries)`,
    `  approveSigned ${DEMO_QUORUM_SIGNERS[1]} (in-place upgrade) quorum ${verifiedArbitrationVerifiedCountAfter}/${DEMO_QUORUM_THRESHOLD} — verified ${verifiedArbitrationVerifiedCountAfter}/${DEMO_QUORUM_THRESHOLD}, hasQuorum: ${verifiedArbitrationQuorum.hasQuorum()}`,
    `  dispatchArbitration("release", requireVerifiedApprovals: true) released: ${"ARBITRATE_RELEASE".padEnd(18)} ${verifiedArbitrationFrom.padEnd(19)} -> ${verifiedArbitrationTo}  (${DEMO_QUORUM_SIGNERS[0]}) — note "${verifiedArbitrationReleaseNote}"`,
  );

  // --- Time travel: Escrow.stateAt(time) over a fixed audit history ---
  // The audit trail is append-only, so any past moment's state is
  // recoverable without rebuilding the escrow: `stateAt` answers the
  // audit/support question ("what state was this escrow in yesterday
  // at 15:00?") straight off the history. A FRESH escrow (its own
  // id, its own fixed timestamps — the main escrow's chain is
  // untouched) walks FUND -> SUBMIT_MILESTONE -> PARTIAL_RELEASE:
  // the partial release pays a 1000 tranche and re-opens the escrow
  // to FUNDED instead of settling it. Five fixed query moments pin
  // the semantics: before the first entry the escrow had not moved
  // yet (CREATED); exactly ON the FUND entry the boundary is
  // inclusive, so the entry's effect is already visible (FUNDED);
  // between SUBMIT_MILESTONE and PARTIAL_RELEASE the milestone is
  // still pending (MILESTONE_SUBMITTED); exactly on the
  // PARTIAL_RELEASE entry the escrow is back to FUNDED; after the
  // last entry the answer is the current state (FUNDED). The
  // module-level `stateAtFromHistory` is asked the same mid-milestone
  // instant over the raw log — no Escrow instance at all — and must
  // agree. An unparseable time is refused with the pinned error
  // instead of guessing a state. Hand-pinned expectations, asserted
  // HERE, outside the printing: a wrong answer at any moment, a
  // disagreement between the two query forms, or a silently accepted
  // bad time would fail the demo itself, not just a test. The clock
  // never advances past the fixed fixtures, so zero network, zero
  // randomness, and no wall clock enter the segment.
  const stateAtEscrow = new Escrow(DEMO_STATE_AT_ESCROW_ID);
  stateAtEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_STATE_AT_FUND_AT,
  });
  stateAtEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Milestone submitted for review",
    undefined,
    { actor: "creator", at: DEMO_STATE_AT_SUBMIT_AT },
  );
  stateAtEscrow.dispatch(
    "PARTIAL_RELEASE",
    "First tranche released",
    DEMO_STATE_AT_PARTIAL_RELEASE_AMOUNT,
    { actor: "sponsor", at: DEMO_STATE_AT_PARTIAL_RELEASE_AT },
  );
  const stateAtBeforeFund = stateAtEscrow.stateAt(DEMO_STATE_AT_BEFORE_FUND);
  const stateAtAtFund = stateAtEscrow.stateAt(DEMO_STATE_AT_FUND_AT);
  const stateAtMidMilestone = stateAtEscrow.stateAt(
    DEMO_STATE_AT_MID_MILESTONE,
  );
  const stateAtAtPartialRelease = stateAtEscrow.stateAt(
    DEMO_STATE_AT_PARTIAL_RELEASE_AT,
  );
  const stateAtAfterRelease = stateAtEscrow.stateAt(
    DEMO_STATE_AT_AFTER_RELEASE,
  );
  const stateAtFromHistoryMidMilestone = stateAtFromHistory(
    stateAtEscrow.history,
    DEMO_STATE_AT_MID_MILESTONE,
  );
  let stateAtInvalidTimeError = "";
  try {
    stateAtEscrow.stateAt(DEMO_STATE_AT_INVALID_TIME);
  } catch (err) {
    stateAtInvalidTimeError =
      err instanceof Error ? err.message : String(err);
  }
  if (
    stateAtEscrow.state !== "FUNDED" ||
    stateAtEscrow.history.length !== 3 ||
    stateAtBeforeFund !== "CREATED" ||
    stateAtAtFund !== "FUNDED" ||
    stateAtMidMilestone !== "MILESTONE_SUBMITTED" ||
    stateAtAtPartialRelease !== "FUNDED" ||
    stateAtAfterRelease !== "FUNDED" ||
    stateAtFromHistoryMidMilestone !== "MILESTONE_SUBMITTED" ||
    stateAtInvalidTimeError !== DEMO_STATE_AT_INVALID_TIME_ERROR
  ) {
    throw new Error(
      "demo fixture broken: stateAt segment does not match the pinned shape (fresh escrow FUND -> SUBMIT_MILESTONE -> PARTIAL_RELEASE at fixed timestamps, ending FUNDED with 3 history entries; before the first entry CREATED, exactly on the FUND entry FUNDED, between SUBMIT_MILESTONE and PARTIAL_RELEASE MILESTONE_SUBMITTED, exactly on the PARTIAL_RELEASE entry FUNDED, after the last entry FUNDED; the module-level stateAtFromHistory agrees at the mid-milestone instant; an unparseable time throws the pinned invalid stateAt time error)",
    );
  }
  lines.push(
    "",
    "Time travel (Escrow.stateAt — the state an escrow was in at a moment, read off the append-only audit history):",
    `  ${DEMO_STATE_AT_ESCROW_ID}: FUND ${DEMO_STATE_AT_FUND_AT} -> SUBMIT_MILESTONE ${DEMO_STATE_AT_SUBMIT_AT} -> PARTIAL_RELEASE ${DEMO_STATE_AT_PARTIAL_RELEASE_AMOUNT} at ${DEMO_STATE_AT_PARTIAL_RELEASE_AT} (final state ${stateAtEscrow.state}, ${stateAtEscrow.history.length} history entries)`,
    `  stateAt(${DEMO_STATE_AT_BEFORE_FUND}) = ${stateAtBeforeFund} — before the first entry, the escrow had not moved yet`,
    `  stateAt(${DEMO_STATE_AT_FUND_AT}) = ${stateAtAtFund} — exactly on the FUND entry: the boundary is inclusive, the entry's effect is already visible`,
    `  stateAt(${DEMO_STATE_AT_MID_MILESTONE}) = ${stateAtMidMilestone} — between SUBMIT_MILESTONE and PARTIAL_RELEASE`,
    `  stateAt(${DEMO_STATE_AT_PARTIAL_RELEASE_AT}) = ${stateAtAtPartialRelease} — exactly on the PARTIAL_RELEASE entry: back to FUNDED, the release re-opens the escrow`,
    `  stateAt(${DEMO_STATE_AT_AFTER_RELEASE}) = ${stateAtAfterRelease} — after the last entry, the current state`,
    `  stateAtFromHistory(history, ${DEMO_STATE_AT_MID_MILESTONE}) = ${stateAtFromHistoryMidMilestone} — the same query over the raw log, no Escrow instance needed`,
    `  stateAt("${DEMO_STATE_AT_INVALID_TIME}") throws "${stateAtInvalidTimeError}" — an unparseable time fails fast instead of guessing a state`,
  );

  // --- Batch settlement: one batch -> per-item reports -> one summary ---
  // The day-end pipeline the single-report sections above feed into.
  // The batch set is the demo's fixed escrows in a deliberate order —
  // released, still-FUNDED, refunded — so the failing item sits in the
  // middle: its entry lands as {escrowId, error} and the refunded
  // report after it still builds, proving per-item error isolation.
  // Hand-computed expectations (golden deposit 10,630 on both terminal
  // escrows; the error entry contributes nothing to any total):
  // reports 2, errors 1; totalDeposit = totalInflow = totalOutflow =
  // 21,260; sponsor net -10,630 (the released outflow; on the refunded
  // escrow its inflow cancels its own outflow), creator net 10,098.50,
  // platform net 531.50, referrer net 0; balanced true.
  // totalRemaining is 0 by the same arithmetic: both successful reports
  // are fully settled (a full release and a full refund), and only a
  // partially-released report carries a `remaining` — the error entry
  // contributes nothing here either. A non-zero remainder is shown by
  // the partial-release segment later in the demo (remaining 6,378).
  const pendingEscrow = new Escrow(DEMO_PENDING_ESCROW_ID);
  pendingEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_PENDING_FUND_AT,
  });
  const batchResults = buildSettlementReports([
    {
      escrowId: escrow.id,
      history: escrow.history,
      finalState: escrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    },
    {
      escrowId: pendingEscrow.id,
      history: pendingEscrow.history,
      finalState: pendingEscrow.state,
      deposit: fees,
    },
    {
      escrowId: disputeEscrow.id,
      history: disputeEscrow.history,
      finalState: disputeEscrow.state,
      deposit: fees,
    },
  ]);
  const batchSummary = summarizeSettlementReports(batchResults);
  lines.push(
    "",
    "Batch settlement reports (batch -> per-item isolation -> summary):",
  );
  for (const result of batchResults) {
    if (result.report) {
      lines.push(
        `  ${result.escrowId}: report — outcome ${result.report.outcome}, deposit ${result.report.deposit.deposit}, balanced ${result.report.balanced}`,
      );
    } else {
      lines.push(`  ${result.escrowId}: error — ${result.error}`);
    }
  }
  lines.push(
    `  summary: ${batchSummary.total} escrows — ${batchSummary.reports} reports, ${batchSummary.errors} error (released ${batchSummary.outcomes.released}, refunded ${batchSummary.outcomes.refunded}, expired ${batchSummary.outcomes.expired})`,
    `  summary totals: deposit ${batchSummary.totalDeposit}, inflow ${batchSummary.totalInflow}, outflow ${batchSummary.totalOutflow}, remaining ${batchSummary.totalRemaining} — ${batchSummary.balanced ? "balanced ✓" : "UNBALANCED ✗"}`,
    `  summary parties: ${batchSummary.parties.map((p) => `${p.party} net ${p.net}`).join(", ")}`,
  );

  // --- Batch summary as text, CSV and JSON + diff: export, import, compare ---
  // The summary above is the in-memory object; a caller that wants it
  // in a log, a spreadsheet, or storage needs the three wire forms,
  // and a caller that stored one needs the way back. This segment
  // renders the same fixed batch summary three ways — the plain text
  // for eyeballing, the CSV for bookkeeping imports, the JSON for APIs
  // and storage — and reads the CSV and JSON back: each import
  // deep-equals the summary and re-renders byte-identically, so the
  // export is lossless in both directions. Then the batch is
  // re-summarized with one more escrow settled
  // (DEMO_SUMMARY_DIFF_ID, released on the golden deposit at the
  // standard 500 bps) and the two summaries are diffed: the move is
  // in both dimensions at once — the status dimension (total 3 -> 4,
  // reports 2 -> 3, released 1 -> 2) and the money dimension (totals
  // 21,260 -> 31,890, creator net 10,098.50 -> 20,197, platform net
  // 531.50 -> 1,063, sponsor net -10,630 -> -21,260) — while errors
  // (1), refunded (1), remaining (0), and balanced (true) stay put
  // and stay out of the diff. A tampered CSV header is refused with
  // the pinned error, so a misaligned import never becomes a
  // plausible-looking summary. Hand-pinned expectations, asserted
  // HERE before printing (the same fail-fast shape the keyed batch
  // uses): the after-summary's counts, totals, and party nets; both
  // round-trips deep-equal and byte-identical; the diff's exact key
  // set and every moved value; the empty diff on identical summaries;
  // the damaged-header rejection verbatim.
  const summaryDiffEscrow = new Escrow(DEMO_SUMMARY_DIFF_ID);
  summaryDiffEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SUMMARY_DIFF_FUND_AT,
  });
  summaryDiffEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_SUMMARY_DIFF_SUBMIT_AT },
  );
  summaryDiffEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs met — verification passed",
    undefined,
    { actor: "oracle", at: DEMO_SUMMARY_DIFF_VERIFY_PASS_AT },
  );
  summaryDiffEscrow.dispatch("RELEASE", "Milestone accepted — release", undefined, {
    actor: "oracle",
    at: DEMO_SUMMARY_DIFF_RELEASE_AT,
  });
  const batchSummaryAfterResults = buildSettlementReports([
    {
      escrowId: escrow.id,
      history: escrow.history,
      finalState: escrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    },
    {
      escrowId: pendingEscrow.id,
      history: pendingEscrow.history,
      finalState: pendingEscrow.state,
      deposit: fees,
    },
    {
      escrowId: disputeEscrow.id,
      history: disputeEscrow.history,
      finalState: disputeEscrow.state,
      deposit: fees,
    },
    {
      escrowId: summaryDiffEscrow.id,
      history: summaryDiffEscrow.history,
      finalState: summaryDiffEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    },
  ]);
  const batchSummaryAfter = summarizeSettlementReports(
    batchSummaryAfterResults,
  );
  const batchSummaryText = renderSettlementReportsSummary(batchSummary);
  const batchSummaryCsv = renderSettlementReportsSummaryCsv(batchSummary);
  const batchSummaryCsvLines = batchSummaryCsv.split("\n");
  const batchSummaryCsvImported =
    parseSettlementReportsSummaryCsv(batchSummaryCsv);
  const batchSummaryJson = renderSettlementReportsSummaryJson(batchSummary);
  const batchSummaryJsonImported =
    parseSettlementReportsSummaryJson(batchSummaryJson);
  const batchSummaryDiff = diffSettlementReportsSummaries(
    batchSummary,
    batchSummaryAfter,
  );
  const batchSummaryDiffChangedParties =
    batchSummaryDiff.partiesChanged?.changed.map((entry) => entry.role) ?? [];
  const batchSummaryDiffChangedCurrencies =
    batchSummaryDiff.byCurrencyChanged?.changed.map(
      (entry) => entry.currency,
    ) ?? [];
  const damagedSummaryCsv = batchSummaryCsv.replace(/^section,/, "sectio,");
  let batchSummaryCsvDamagedError = "";
  try {
    parseSettlementReportsSummaryCsv(damagedSummaryCsv);
  } catch (error) {
    batchSummaryCsvDamagedError =
      error instanceof Error ? error.message : String(error);
  }
  if (
    summaryDiffEscrow.state !== "RELEASED" ||
    batchSummaryAfter.total !== 4 ||
    batchSummaryAfter.reports !== 3 ||
    batchSummaryAfter.errors !== 1 ||
    batchSummaryAfter.outcomes.released !== 2 ||
    batchSummaryAfter.outcomes.refunded !== 1 ||
    batchSummaryAfter.outcomes.expired !== 0 ||
    batchSummaryAfter.outcomes["partially-released"] !== 0 ||
    batchSummaryAfter.totalDeposit !== 31890 ||
    batchSummaryAfter.totalInflow !== 31890 ||
    batchSummaryAfter.totalOutflow !== 31890 ||
    batchSummaryAfter.totalRemaining !== 0 ||
    batchSummaryAfter.balanced !== true ||
    batchSummaryAfter.parties
      .map((p) => `${p.party} net ${p.net}`)
      .join(", ") !==
      "sponsor net -21260, creator net 20197, platform net 1063, referrer net 0" ||
    !batchSummaryText.includes("Reports: 2 (errors: 1)") ||
    !batchSummaryText.includes("Total deposit: 21260.00") ||
    batchSummaryCsvLines[0] !==
      "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced" ||
    JSON.stringify(batchSummaryCsvImported) !== batchSummaryJson ||
    renderSettlementReportsSummaryCsv(batchSummaryCsvImported) !==
      batchSummaryCsv ||
    JSON.stringify(batchSummaryJsonImported) !== batchSummaryJson ||
    renderSettlementReportsSummaryJson(batchSummaryJsonImported) !==
      batchSummaryJson ||
    Object.keys(batchSummaryDiff).sort().join(",") !==
      "byCurrencyChanged,outcomesChanged,partiesChanged,reportsChanged,totalChanged,totalDepositChanged,totalInflowChanged,totalOutflowChanged" ||
    batchSummaryDiff.totalChanged?.from !== 3 ||
    batchSummaryDiff.totalChanged?.to !== 4 ||
    batchSummaryDiff.reportsChanged?.from !== 2 ||
    batchSummaryDiff.reportsChanged?.to !== 3 ||
    batchSummaryDiff.outcomesChanged?.from.released !== 1 ||
    batchSummaryDiff.outcomesChanged?.to.released !== 2 ||
    batchSummaryDiff.totalDepositChanged?.from !== 21260 ||
    batchSummaryDiff.totalDepositChanged?.to !== 31890 ||
    batchSummaryDiff.totalInflowChanged?.from !== 21260 ||
    batchSummaryDiff.totalInflowChanged?.to !== 31890 ||
    batchSummaryDiff.totalOutflowChanged?.from !== 21260 ||
    batchSummaryDiff.totalOutflowChanged?.to !== 31890 ||
    batchSummaryDiffChangedParties.join(",") !== "sponsor,creator,platform" ||
    batchSummaryDiff.partiesChanged?.changed[0]?.from.net !== -10630 ||
    batchSummaryDiff.partiesChanged?.changed[0]?.to.net !== -21260 ||
    batchSummaryDiff.partiesChanged?.changed[1]?.from.net !== 10098.5 ||
    batchSummaryDiff.partiesChanged?.changed[1]?.to.net !== 20197 ||
    batchSummaryDiff.partiesChanged?.changed[2]?.from.net !== 531.5 ||
    batchSummaryDiff.partiesChanged?.changed[2]?.to.net !== 1063 ||
    batchSummaryDiffChangedCurrencies.join(",") !== "UNSPECIFIED" ||
    batchSummaryDiff.byCurrencyChanged?.changed[0]?.from.reports !== 2 ||
    batchSummaryDiff.byCurrencyChanged?.changed[0]?.to.reports !== 3 ||
    batchSummaryDiff.byCurrencyChanged?.changed[0]?.from.totalDeposit !==
      21260 ||
    batchSummaryDiff.byCurrencyChanged?.changed[0]?.to.totalDeposit !==
      31890 ||
    batchSummaryDiff.errorsChanged !== undefined ||
    batchSummaryDiff.totalRemainingChanged !== undefined ||
    batchSummaryDiff.balancedChanged !== undefined ||
    Object.keys(diffSettlementReportsSummaries(batchSummary, batchSummary))
      .length !== 0 ||
    batchSummaryCsvDamagedError !==
      'cannot parse settlement reports summary CSV: header must be exactly "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced"'
  ) {
    throw new Error(
      "demo fixture broken: batch summary export/import/diff does not match the pinned shape (after-summary total 4 / reports 3 / released 2 / totals 31890 with sponsor -21260, creator 20197, platform 1063; both CSV and JSON round-trips deep-equal and byte-identical; the diff carries exactly total/reports/outcomes/deposit/inflow/outflow/parties/currency changes with errors, remaining and balanced absent; identical summaries diff to {}; a tampered CSV header is rejected verbatim)",
    );
  }
  lines.push(
    "",
    "Batch settlement summary as text, CSV and JSON (export -> import -> diff):",
    batchSummaryText,
    "  summary CSV (renderSettlementReportsSummaryCsv — the same summary, for bookkeeping imports):",
    ...batchSummaryCsvLines.map((line) => `  ${line}`),
    "  CSV round-trip: parseSettlementReportsSummaryCsv(csv) deep-equals the summary and re-renders byte-identically",
    "  summary JSON (renderSettlementReportsSummaryJson — the same summary, for APIs and storage):",
    `  ${batchSummaryJson}`,
    "  JSON round-trip: parseSettlementReportsSummaryJson(json) deep-equals the summary and re-renders byte-identically",
    `  summary diff (one more escrow settled — ${DEMO_SUMMARY_DIFF_ID} released at 500 bps): total ${batchSummaryDiff.totalChanged?.from} -> ${batchSummaryDiff.totalChanged?.to}, reports ${batchSummaryDiff.reportsChanged?.from} -> ${batchSummaryDiff.reportsChanged?.to}, released ${batchSummaryDiff.outcomesChanged?.from.released} -> ${batchSummaryDiff.outcomesChanged?.to.released}, deposit ${batchSummaryDiff.totalDepositChanged?.from} -> ${batchSummaryDiff.totalDepositChanged?.to}, inflow/outflow ${batchSummaryDiff.totalInflowChanged?.from} -> ${batchSummaryDiff.totalInflowChanged?.to}`,
    "  diff parties: sponsor net -10630 -> -21260, creator net 10098.5 -> 20197, platform net 531.5 -> 1063 (referrer 0 unchanged); currency UNSPECIFIED 2 reports -> 3, deposit 21260 -> 31890",
    "  unchanged (absent from the diff): errors 1, refunded 1, remaining 0, balanced true — and identical summaries diff to {}",
    `  damaged CSV rejected: header tampered (section -> sectio) -> "${batchSummaryCsvDamagedError}" (the import fails fast instead of reading the wrong columns)`,
  );

  // --- Unreconciled settlements: which releases lack payment evidence ---
  // The batch summary above counts what the reports claim; this
  // segment asks the other question — which released escrows still
  // have no pointer to the external transfer. The input batch is
  // the demo's day-end batch (main, pending, dispute) plus the two
  // cases it lacks: a release that carries a settlementRef, and an
  // arbitration release, which by construction can never carry one.
  // Hand-pinned expectations:
  //   unreconciled, in input order: DEMO-ESC-001 (RELEASED, its
  //     RELEASE entry without a ref) and DEMO-ESC-038 (RELEASED via
  //     ARBITRATE_RELEASE — no RELEASE entry at all);
  //   excluded: DEMO-ESC-037 (RELEASED with settlementRef
  //     wire-2026-03-09-001), DEMO-ESC-003 (still FUNDED),
  //     DEMO-ESC-002 (REFUNDED, never released).
  const unreconciledRefEscrow = new Escrow(DEMO_UNRECONCILED_REF_ID);
  unreconciledRefEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_UNRECONCILED_FUND_AT,
  });
  unreconciledRefEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_UNRECONCILED_SUBMIT_AT },
  );
  unreconciledRefEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs met — verification passed",
    undefined,
    { actor: "oracle", at: DEMO_UNRECONCILED_VERIFY_PASS_AT },
  );
  unreconciledRefEscrow.dispatch("RELEASE", "Milestone accepted — release", undefined, {
    actor: "oracle",
    at: DEMO_UNRECONCILED_RELEASE_AT,
    settlementRef: DEMO_UNRECONCILED_REF_SETTLEMENT_REF,
  });
  const unreconciledArbEscrow = new Escrow(DEMO_UNRECONCILED_ARB_ID);
  unreconciledArbEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_UNRECONCILED_FUND_AT,
  });
  unreconciledArbEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_UNRECONCILED_SUBMIT_AT },
  );
  unreconciledArbEscrow.dispatch(
    "VERIFY_FAIL",
    "KPIs missed — verification failed, dispute opened",
    undefined,
    { actor: "oracle", at: DEMO_UNRECONCILED_VERIFY_FAIL_AT },
  );
  let unreconciledArbApprovalTick = 0;
  const unreconciledArbQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_UNRECONCILED_ARB_APPROVAL_ATS[
          Math.min(
            unreconciledArbApprovalTick++,
            DEMO_UNRECONCILED_ARB_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
  });
  unreconciledArbQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  unreconciledArbQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  dispatchArbitration(
    unreconciledArbEscrow,
    unreconciledArbQuorum,
    "release",
    "Dispute upheld — release to creator",
    { actor: DEMO_QUORUM_SIGNERS[1], at: DEMO_UNRECONCILED_ARB_AT },
  );
  const unreconciledBatch = [
    escrow,
    pendingEscrow,
    disputeEscrow,
    unreconciledRefEscrow,
    unreconciledArbEscrow,
  ];
  const unreconciledSettlementIds = unreconciledSettlements(
    unreconciledBatch,
  ).map((item) => item.id);
  const unreconciledRefReleaseEntry = unreconciledRefEscrow.history.find(
    (entry) => entry.event === "RELEASE",
  );
  const unreconciledArbLastEntry =
    unreconciledArbEscrow.history[unreconciledArbEscrow.history.length - 1];
  if (
    unreconciledSettlementIds.join(",") !==
      `${DEMO_ESCROW_ID},${DEMO_UNRECONCILED_ARB_ID}` ||
    unreconciledRefEscrow.state !== "RELEASED" ||
    unreconciledRefReleaseEntry?.settlementRef !==
      DEMO_UNRECONCILED_REF_SETTLEMENT_REF ||
    unreconciledArbEscrow.state !== "RELEASED" ||
    unreconciledArbLastEntry?.event !== "ARBITRATE_RELEASE"
  ) {
    throw new Error(
      "demo fixture broken: unreconciledSettlements segment does not match the pinned shape (unreconciled DEMO-ESC-001 + DEMO-ESC-038 in batch order; DEMO-ESC-037 released with settlementRef wire-2026-03-09-001, DEMO-ESC-003 still FUNDED, DEMO-ESC-002 refunded)",
    );
  }
  lines.push(
    "",
    "Unreconciled settlements (unreconciledSettlements over the day-end batch):",
    `  ${DEMO_ESCROW_ID}: released without settlementRef — the RELEASE entry names no external transfer`,
    `  ${DEMO_UNRECONCILED_ARB_ID}: released by arbitration (ARBITRATE_RELEASE) — no RELEASE entry, so no ref is possible`,
    `  reconciled (excluded): ${DEMO_UNRECONCILED_REF_ID} released with settlementRef ${DEMO_UNRECONCILED_REF_SETTLEMENT_REF}; ${DEMO_PENDING_ESCROW_ID} still FUNDED; ${DEMO_DISPUTE_ESCROW_ID} refunded, never released`,
    `  unreconciled: ${unreconciledSettlementIds.length} of ${unreconciledBatch.length} escrows — finance chases ${unreconciledSettlementIds.join(", ")}`,
  );

  // --- Single-report diff: same escrow, re-settled at a new fee rate ---
  // The batch above compares different escrows; this segment compares
  // one escrow against itself. The main escrow is re-settled with the
  // same escrowId, history, final state and deposit — only the fee rate
  // moves (500 -> 600 bps), the "we renegotiated the platform fee"
  // re-run a bookkeeping caller does when a rate changes after the
  // fact. The deposit never moves, so the totals stay put: the fee
  // moves from the creator to the platform, and that is exactly what
  // the diff reports. Hand-computed expectations, pinned before
  // printing (the same fail-fast shape the keyed batch uses):
  //   diff keys exactly { settlementChanged, partiesChanged }
  //   settlement: gross 10630 unchanged, proFee 531.5 -> 637.8,
  //     net 10098.5 -> 9992.2, referralCredits 0 on both sides
  //   parties: creator net 10098.5 -> 9992.2, platform net
  //     531.5 -> 637.8; sponsor/referrer untouched, nothing
  //     added or removed
  //   absent from the diff: currency (undefined on both sides),
  //     outcome (released on both sides), deposit, totals,
  //     balanced, eventCount, audit window — unchanged fields are
  //     not reported
  //   two identical reports diff to {} — checked here, not just in
  //     the unit tests, so the demo itself proves the empty case
  const reportAtHigherFee = buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: fees,
    settlement: { proFeeBps: DEMO_REPORT_DIFF_PRO_FEE_BPS },
  });
  const reportDiff = diffSettlementReports(report, reportAtHigherFee);
  const reportDiffChangedParties =
    reportDiff.partiesChanged?.changed.map((entry) => entry.role) ?? [];
  if (
    Object.keys(reportDiff).sort().join(",") !==
      "partiesChanged,settlementChanged" ||
    reportDiff.settlementChanged?.from?.proFee !== 531.5 ||
    reportDiff.settlementChanged?.to?.proFee !== 637.8 ||
    reportDiff.settlementChanged?.from?.net !== 10098.5 ||
    reportDiff.settlementChanged?.to?.net !== 9992.2 ||
    reportDiff.settlementChanged?.from?.gross !== 10630 ||
    reportDiff.settlementChanged?.to?.gross !== 10630 ||
    reportDiff.partiesChanged?.added.length !== 0 ||
    reportDiff.partiesChanged?.removed.length !== 0 ||
    reportDiffChangedParties.join(",") !== "creator,platform" ||
    reportDiff.partiesChanged?.changed[0]?.from.net !== 10098.5 ||
    reportDiff.partiesChanged?.changed[0]?.to.net !== 9992.2 ||
    reportDiff.partiesChanged?.changed[1]?.from.net !== 531.5 ||
    reportDiff.partiesChanged?.changed[1]?.to.net !== 637.8 ||
    reportDiff.currencyChanged !== undefined ||
    reportDiff.outcomeChanged !== undefined ||
    reportDiff.totalInflowChanged !== undefined ||
    reportDiff.totalOutflowChanged !== undefined ||
    Object.keys(diffSettlementReports(report, report)).length !== 0
  ) {
    throw new Error(
      "demo fixture broken: single-report diff does not match the pinned shape (500 -> 600 bps moves only the fee: proFee 531.5 -> 637.8, creator net 10098.5 -> 9992.2, platform net 531.5 -> 637.8; outcome, currency, totals and event count stay out of the diff)",
    );
  }
  lines.push(
    "",
    "Single-report diff (same escrow, re-settled at a higher fee rate):",
    `  ${escrow.id}: ${DEMO_PRO_FEE_BPS} bps -> ${DEMO_REPORT_DIFF_PRO_FEE_BPS} bps — proFee ${reportDiff.settlementChanged?.from?.proFee} -> ${reportDiff.settlementChanged?.to?.proFee}, net ${reportDiff.settlementChanged?.from?.net} -> ${reportDiff.settlementChanged?.to?.net} (gross ${reportDiff.settlementChanged?.from?.gross} unchanged)`,
    "  changed parties: creator net 10098.5 -> 9992.2, platform net 531.5 -> 637.8 (sponsor/referrer untouched, nothing added or removed)",
    "  unchanged (absent from the diff): outcome released, currency, totals inflow/outflow 10630, balanced true, eventCount 4",
    "  identical reports diff to {} — re-running the same settlement reports no change",
  );

  // --- Batch webhooks: batch reports -> per-item signed webhooks ---
  // The second half of the day-end pipeline: the batch results go
  // straight into buildSettlementWebhooks, no hand-written loop and
  // no pre-filtering. One shared secret and one shared fixed `now`;
  // the eventIds come from a deterministic factory (see the fixture
  // comment above) — a factory, never one fixed id, because every
  // settlement in the batch is a distinct event. The FUNDED entry's
  // report error is forwarded untouched as {escrowId, error} and
  // does not block the refunded webhook after it. Each built webhook
  // is re-verified the way a receiver would, over the raw body
  // bytes, and that verdict is printed on its line.
  let batchEventSeq = 0;
  const batchWebhooks = buildSettlementWebhooks(batchResults, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_BATCH_WEBHOOK_AT,
    // Sequential factory: evt_demo_batch_001, evt_demo_batch_002, …
    // (DEMO_BATCH_WEBHOOK_EVENT_IDS) — a fresh id per report, by
    // construction never reused.
    eventIdFactory: () =>
      `evt_demo_batch_${String(++batchEventSeq).padStart(3, "0")}`,
  });
  const batchVerifications = batchWebhooks.map((entry) =>
    entry.webhook
      ? verifySettlementWebhook(
          JSON.stringify(entry.webhook.payload),
          entry.webhook.signature,
          DEMO_WEBHOOK_SECRET,
        )
      : undefined,
  );
  const builtCount = batchWebhooks.filter((entry) => entry.webhook).length;
  const batchWebhooksVerified =
    builtCount > 0 &&
    batchVerifications.every((verified) => verified !== false);
  lines.push(
    "",
    "Batch settlement webhooks (batch reports -> per-item signed webhooks):",
  );
  for (const [i, entry] of batchWebhooks.entries()) {
    if (entry.webhook) {
      lines.push(
        `  ${entry.escrowId}: webhook — eventId ${entry.webhook.payload.eventId}, outcome ${entry.webhook.payload.outcome}, at ${entry.webhook.payload.at}, verifySettlementWebhook: ${batchVerifications[i] ? "ok" : "FAILED"}`,
      );
    } else {
      lines.push(`  ${entry.escrowId}: error — ${entry.error}`);
    }
  }
  lines.push(
    `  batch webhooks: ${builtCount} webhooks, ${batchWebhooks.length - builtCount} error — eventIds distinct (${DEMO_BATCH_WEBHOOK_EVENT_IDS.join(", ")}), factory-generated per report, never reused`,
  );

  // --- Fan-out delivery: deliverSettlementWebhookToMany (after batch) ---
  // Building a webhook is not delivering it: the sections above
  // sign webhooks and verify them in-process, but no delivery
  // ever runs — yet fan-out to the accounting / notifications /
  // ledger endpoints is how a settlement actually lands. The main
  // escrow's report is delivered as ONE logical event to the
  // three fixed endpoints above. This library's delivery layer
  // calls the global `fetch` (there is no fetchImpl option), so
  // a deterministic fake is installed on `globalThis` for this
  // segment only and the original is restored in the `finally`
  // — zero network, and no later code can observe the fake. The
  // fake records each call and answers 200 immediately, so no
  // retry / backoff path is ever reached. Hand-pinned
  // expectations — written out in the fixture comment above from
  // src/webhooks.ts's documented semantics, never derived by
  // calling the fan-out itself (test/webhookFanout.test.ts and
  // the bench fan-out fixture pin the same shape independently):
  //   3 endpoints -> delivered 3, failed 0
  //   every result {ok: true, attempts: 1, status: 200}, in order
  //   every captured body byte-identical, eventId / at shared
  //   each signature verifies under its own endpoint's secret
  // Asserted HERE, outside the printing — a mismatch throws
  // instead of printing a false verdict.
  const fanoutCalls: Array<{ url: string; body: string; signature: string }> =
    [];
  const fanoutFetch: typeof fetch = async (input, init) => {
    fanoutCalls.push({
      url: String(input),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const originalFetch = globalThis.fetch;
  let fanoutResult: DeliverSettlementWebhookToManyResult;
  globalThis.fetch = fanoutFetch;
  try {
    fanoutResult = await deliverSettlementWebhookToMany(
      report,
      DEMO_FANOUT_ENDPOINTS.map((endpoint) => ({ ...endpoint })),
      { now: DEMO_FANOUT_AT, eventId: DEMO_FANOUT_EVENT_ID },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  if (
    fanoutResult.results.length !== 3 ||
    fanoutResult.delivered !== 3 ||
    fanoutResult.failed !== 0 ||
    fanoutResult.results.some(
      (result, i) =>
        !result.ok ||
        result.attempts !== 1 ||
        result.status !== 200 ||
        result.url !== DEMO_FANOUT_ENDPOINTS[i]!.url,
    ) ||
    fanoutCalls.length !== 3 ||
    fanoutCalls.some((call) => call.body !== fanoutCalls[0]!.body) ||
    JSON.parse(fanoutCalls[0]!.body).eventId !== "evt_demo_fanout_001" ||
    JSON.parse(fanoutCalls[0]!.body).at !== "2026-03-08T10:00:00.000Z" ||
    DEMO_FANOUT_ENDPOINTS.some((endpoint, i) => {
      const call = fanoutCalls.find((c) => c.url === endpoint.url);
      if (!call) return true;
      if (!verifySettlementWebhook(call.body, call.signature, endpoint.secret!)) {
        return true;
      }
      return DEMO_FANOUT_ENDPOINTS.some(
        (other, j) =>
          j !== i &&
          verifySettlementWebhook(call.body, call.signature, other.secret!),
      );
    })
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhookToMany fan-out does not have the pinned shape (3 endpoints, 3 delivered / 0 failed, one attempt each at status 200, byte-identical shared bodies, per-endpoint signatures verifiable only under their own secret)",
    );
  }
  lines.push(
    "",
    "Settlement webhook fan-out (deliverSettlementWebhookToMany via fake fetch, zero network):",
    `  one logical event: eventId ${DEMO_FANOUT_EVENT_ID}, at ${DEMO_FANOUT_AT} — the payload body is built once and shared by every endpoint, signed per endpoint with its own secret`,
  );
  for (const result of fanoutResult.results) {
    lines.push(
      `  ${result.url}: ok ${result.ok} — attempts ${result.attempts}, status ${result.status}`,
    );
  }
  lines.push(
    `  fan-out: ${fanoutResult.results.length} endpoints, ${fanoutResult.delivered} delivered, ${fanoutResult.failed} failed — every endpoint received byte-identical body bytes, each signature verifies under its own endpoint's secret only`,
  );

  // --- Watchdog dry-run snapshot (backlog #1494): a rehearsal's
  // zero-residue claim is checkable only against a snapshot taken
  // BEFORE the dry run — state plus history length per escrow, in
  // batch order, as one comparable string.
  const snapshotEscrows = (escrows: readonly Escrow[]): string =>
    escrows
      .map((e) => `${e.id}:${e.state}:${e.history.length}`)
      .join("|");
  // The stale disposition, shared by the rehearsal and the live run
  // below so the dry run predicts exactly the action that will run:
  // dispatch EXPIRE as `watchdog`, pinned to the fixed `now`.
  const staleExpireAction: StaleEscrowAction = (e) =>
    e.dispatch(
      "EXPIRE",
      "Stale in current state past the 7-day budget — expired by watchdog",
      undefined,
      { actor: "watchdog", at: DEMO_STALE_NOW },
    );

  // --- Watchdog screening: staleEscrows (dwell) vs expiredEscrows ---
  // Two production screening axes over one fresh batch of three
  // escrows, all on the fixed DEMO_STALE_NOW — see the fixture
  // comment above for the hand-computed expectations. staleEscrows
  // measures dwell in the CURRENT state (last history entry's `at`
  // against a per-state budget) and never looks at the deadline;
  // expiredEscrows looks only at the absolute deadline and never at
  // dwell. Both selections are captured BEFORE any action runs, so
  // the printed comparison is a snapshot of the same pre-action
  // batch. The disposition then goes through actOnStaleEscrows with
  // an EXPIRE dispatch pinned to the fixed `now`: dispatching
  // without an explicit `at` would stamp the wall clock into the
  // audit history and break the demo's determinism.
  const staleOnlyEscrow = new Escrow(DEMO_STALE_ESCROW_ID);
  staleOnlyEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_STALE_FUND_AT,
  });
  staleOnlyEscrow.setDeadline(DEMO_STALE_DEADLINE);
  const overdueOnlyEscrow = new Escrow(DEMO_OVERDUE_ONLY_ESCROW_ID);
  overdueOnlyEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_OVERDUE_ONLY_FUND_AT,
  });
  overdueOnlyEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_OVERDUE_ONLY_SUBMIT_AT },
  );
  overdueOnlyEscrow.setDeadline(DEMO_OVERDUE_ONLY_DEADLINE);
  const freshEscrow = new Escrow(DEMO_FRESH_ESCROW_ID);
  freshEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_FRESH_FUND_AT,
  });
  freshEscrow.setDeadline(DEMO_FRESH_DEADLINE);
  const watchdogEscrows = [staleOnlyEscrow, overdueOnlyEscrow, freshEscrow];
  const staleMaxAgeByState = {
    FUNDED: DEMO_STALE_MAX_AGE_MS,
    MILESTONE_SUBMITTED: DEMO_STALE_MAX_AGE_MS,
  };
  const staleNow = new Date(DEMO_STALE_NOW);
  const staleSelected = staleEscrows(
    watchdogEscrows,
    staleMaxAgeByState,
    staleNow,
  );
  const expiredSelected = expiredEscrows(watchdogEscrows, staleNow);
  const staleIds = new Set(staleSelected.map((e) => e.id));
  const expiredIds = new Set(expiredSelected.map((e) => e.id));
  const staleNowMs = Date.parse(DEMO_STALE_NOW);
  lines.push(
    "",
    "Watchdog screening (stale dwell axis vs expired deadline axis):",
    `  fixed now: ${DEMO_STALE_NOW} — stale budgets: FUNDED 7 days, MILESTONE_SUBMITTED 7 days (dwell from the last history entry, strictly past the budget)`,
  );
  for (const watchdogEscrow of watchdogEscrows) {
    const lastEntry =
      watchdogEscrow.history[watchdogEscrow.history.length - 1];
    if (lastEntry === undefined) {
      throw new Error(
        "demo fixture broken: watchdog escrow has no history entry to measure dwell from",
      );
    }
    const dwellDays =
      (staleNowMs - Date.parse(lastEntry.at)) / DEMO_STALE_DAY_MS;
    lines.push(
      `  ${watchdogEscrow.id}: state ${watchdogEscrow.state}, entered ${lastEntry.at}, dwell ${dwellDays} ${dwellDays === 1 ? "day" : "days"}, deadline ${watchdogEscrow.getDeadline()} — stale: ${staleIds.has(watchdogEscrow.id)}, expired: ${expiredIds.has(watchdogEscrow.id)}`,
    );
  }
  lines.push(
    `  stale vs expired on the same batch: stale [${staleSelected.map((e) => e.id).join(", ")}], expired [${expiredSelected.map((e) => e.id).join(", ")}] — different axes, different subsets (dwell in the current state vs absolute deadline)`,
  );
  // --- Watchdog dry-run rehearsal, stale axis (backlog #1494): run
  // the same stale disposition over the SAME batch with
  // `dryRun: true` BEFORE the live run — the executor screens the
  // same set in the same order but calls the action for none of
  // them, so the rehearsal must predict exactly the live attempted
  // set (one entry, wouldAct true, acted false, no error, no
  // entry) and leave every escrow's state and history length
  // untouched. Any drift fails the demo outright: a rehearsal that
  // disagrees with the run it previews is worse than no rehearsal.
  const watchdogSnapshotBeforeDryRun = snapshotEscrows(watchdogEscrows);
  const staleActionDryRunResults = actOnStaleEscrows(
    watchdogEscrows,
    staleExpireAction,
    staleMaxAgeByState,
    staleNow,
    { dryRun: true },
  );
  if (
    staleActionDryRunResults.length !== staleSelected.length ||
    staleActionDryRunResults.some(
      (result, i) =>
        result.escrow !== staleSelected[i] ||
        result.wouldAct !== true ||
        result.acted !== false ||
        result.error !== undefined ||
        result.entry !== undefined,
    )
  ) {
    throw new Error(
      "demo fixture broken: actOnStaleEscrows dry run does not predict the live stale selection (expected one result, wouldAct true, acted false, no error, no entry, for the stale escrow)",
    );
  }
  const staleDryRunUnchanged =
    snapshotEscrows(watchdogEscrows) === watchdogSnapshotBeforeDryRun;
  if (!staleDryRunUnchanged) {
    throw new Error(
      "demo fixture broken: actOnStaleEscrows dry run changed a watchdog escrow (state or history length moved during the rehearsal)",
    );
  }
  const staleActionResults = actOnStaleEscrows(
    watchdogEscrows,
    staleExpireAction,
    staleMaxAgeByState,
    staleNow,
  );
  lines.push(
    `  actOnStaleEscrows (action: dispatch EXPIRE at the fixed now): ${staleActionResults.length} attempted`,
  );
  for (const result of staleActionResults) {
    lines.push(
      result.acted
        ? `  ${result.escrow.id}: acted true — now ${result.escrow.state}`
        : `  ${result.escrow.id}: acted false — error: ${result.error}`,
    );
  }
  lines.push(
    `  non-stale escrows untouched: ${overdueOnlyEscrow.id} still ${overdueOnlyEscrow.state}, ${freshEscrow.id} still ${freshEscrow.state}`,
  );

  // --- Deadline watchdog: expiredEscrows -> expireOverdueEscrows ---
  // The execution half of the deadline axis, over a fresh batch of
  // three escrows on the same fixed `now` and the same 7-day stale
  // budgets — see the fixture comment above for the hand-computed
  // expectations. Both selections are captured BEFORE the executor
  // runs, so the printed comparison is a snapshot of the same
  // pre-action batch. The executor then attempts exactly the
  // expired selection: the DISPUTED escrow has no EXPIRE edge, so
  // it lands as unexpirable and the batch continues to the
  // FUNDED escrow after it, which expires. (The executor pins the
  // fixed screening `now` as each EXPIRE entry's `at`, so no wall
  // clock enters the audit history; see the fixture comment.)
  const unexpirableEscrow = new Escrow(DEMO_UNEXPIRABLE_ESCROW_ID);
  unexpirableEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_UNEXPIRABLE_FUND_AT,
  });
  unexpirableEscrow.dispatch("DISPUTE", "Buyer unhappy with the milestone", undefined, {
    actor: "creator",
    at: DEMO_UNEXPIRABLE_DISPUTE_AT,
  });
  unexpirableEscrow.setDeadline(DEMO_UNEXPIRABLE_DEADLINE);
  const expirableEscrow = new Escrow(DEMO_EXPIRABLE_ESCROW_ID);
  expirableEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_EXPIRABLE_FUND_AT,
  });
  expirableEscrow.setDeadline(DEMO_EXPIRABLE_DEADLINE);
  const deadlineStaleEscrow = new Escrow(DEMO_DEADLINE_STALE_ESCROW_ID);
  deadlineStaleEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_DEADLINE_STALE_FUND_AT },
  );
  deadlineStaleEscrow.setDeadline(DEMO_DEADLINE_STALE_DEADLINE);
  const deadlineEscrows = [
    unexpirableEscrow,
    expirableEscrow,
    deadlineStaleEscrow,
  ];
  const deadlineExpiredSelected = expiredEscrows(deadlineEscrows, staleNow);
  const deadlineStaleSelected = staleEscrows(
    deadlineEscrows,
    staleMaxAgeByState,
    staleNow,
  );
  const deadlineExpiredIds = new Set(
    deadlineExpiredSelected.map((e) => e.id),
  );
  const deadlineStaleIds = new Set(deadlineStaleSelected.map((e) => e.id));
  lines.push(
    "",
    "Deadline watchdog (expiredEscrows screening -> expireOverdueEscrows execution):",
    `  fixed now: ${DEMO_STALE_NOW} — screening and execution on the deadline axis; the stale budgets above (FUNDED 7 days, MILESTONE_SUBMITTED 7 days) are reused for the comparison line`,
  );
  for (const deadlineEscrow of deadlineEscrows) {
    const lastEntry =
      deadlineEscrow.history[deadlineEscrow.history.length - 1];
    if (lastEntry === undefined) {
      throw new Error(
        "demo fixture broken: deadline escrow has no history entry to measure dwell from",
      );
    }
    const dwellDays =
      (staleNowMs - Date.parse(lastEntry.at)) / DEMO_STALE_DAY_MS;
    lines.push(
      `  ${deadlineEscrow.id}: state ${deadlineEscrow.state}, entered ${lastEntry.at}, dwell ${dwellDays} ${dwellDays === 1 ? "day" : "days"}, deadline ${deadlineEscrow.getDeadline()} — expired: ${deadlineExpiredIds.has(deadlineEscrow.id)}, stale: ${deadlineStaleIds.has(deadlineEscrow.id)}`,
    );
  }
  lines.push(
    `  expiredEscrows selection: [${deadlineExpiredSelected.map((e) => e.id).join(", ")}] — the stale-only escrow ${deadlineStaleEscrow.id} is not selected (its deadline is still ahead)`,
  );
  // --- Watchdog dry-run rehearsal, deadline axis (backlog #1494):
  // same shape as the stale axis above — `dryRun: true` over the
  // SAME batch BEFORE the live executor runs. The prediction must
  // match the live attempted set exactly: the DISPUTED escrow as
  // `{wouldExpire: false, unexpirable: true}` (its state has no
  // EXPIRE edge, so the live run classifies it the same way), the
  // FUNDED escrow as `{wouldExpire: true}` — both with
  // `expired: false` and no entry — and the rehearsal must leave
  // every escrow's state and history length untouched.
  const deadlineSnapshotBeforeDryRun = snapshotEscrows(deadlineEscrows);
  // The stuck escrow's own pre-run snapshot: the stuck-screening
  // segment below screens it AFTER the executor ran, so its
  // "unchanged" claim is checkable only against state + history
  // length captured here, before either the dry run or the live run.
  const stuckEscrowSnapshotBeforeDryRun =
    `${unexpirableEscrow.state}:${unexpirableEscrow.history.length}`;
  const deadlineExpireDryRunResults = expireOverdueEscrows(
    deadlineEscrows,
    staleNow,
    { dryRun: true },
  );
  if (
    deadlineExpireDryRunResults.length !==
      deadlineExpiredSelected.length ||
    deadlineExpireDryRunResults.some(
      (result, i) => result.escrow !== deadlineExpiredSelected[i],
    ) ||
    deadlineExpireDryRunResults[0]?.wouldExpire !== false ||
    deadlineExpireDryRunResults[0]?.unexpirable !== true ||
    deadlineExpireDryRunResults[1]?.wouldExpire !== true ||
    deadlineExpireDryRunResults.some(
      (result) => result.expired !== false || result.entry !== undefined,
    )
  ) {
    throw new Error(
      "demo fixture broken: expireOverdueEscrows dry run does not predict the live deadline selection (expected the DISPUTED escrow unexpirable and the FUNDED escrow wouldExpire, both expired false with no entry)",
    );
  }
  const deadlineDryRunUnchanged =
    snapshotEscrows(deadlineEscrows) === deadlineSnapshotBeforeDryRun;
  if (!deadlineDryRunUnchanged) {
    throw new Error(
      "demo fixture broken: expireOverdueEscrows dry run changed a deadline escrow (state or history length moved during the rehearsal)",
    );
  }
  const deadlineExpireResults = expireOverdueEscrows(
    deadlineEscrows,
    staleNow,
  );
  // Backlog #615 self-check: a successful result's `entry` must be
  // exactly the escrow history's last entry (the EXPIRE record just
  // appended, stamped with the pinned screening `now`); a failed or
  // unexpirable result must carry no entry, because neither appends
  // anything. Any drift fails the demo outright, so the printed
  // entry citations below can never disagree with the audit log.
  for (const result of deadlineExpireResults) {
    const lastEntry =
      result.escrow.history[result.escrow.history.length - 1];
    if (result.expired) {
      if (
        result.entry === undefined ||
        lastEntry === undefined ||
        result.entry.seq !== lastEntry.seq ||
        result.entry.event !== "EXPIRE" ||
        result.entry.from !== lastEntry.from ||
        result.entry.to !== lastEntry.to ||
        result.entry.at !== lastEntry.at ||
        result.entry.at !== DEMO_STALE_NOW
      ) {
        throw new Error(
          `demo fixture broken: expireOverdueEscrows entry for ${result.escrow.id} does not match the escrow history's last entry (expected the EXPIRE entry at ${DEMO_STALE_NOW})`,
        );
      }
    } else if (result.entry !== undefined) {
      throw new Error(
        `demo fixture broken: non-expired expireOverdueEscrows outcome for ${result.escrow.id} must carry no entry`,
      );
    }
  }
  lines.push(
    `  expireOverdueEscrows: ${deadlineExpireResults.length} attempted`,
  );
  for (const result of deadlineExpireResults) {
    lines.push(
      result.expired
        ? `  ${result.escrow.id}: expired true — now ${result.escrow.state}`
        : result.unexpirable === true
          ? `  ${result.escrow.id}: expired false — unexpirable: ${result.escrow.state} has no EXPIRE edge (escrow unchanged at ${result.escrow.state})`
          : `  ${result.escrow.id}: expired false — error: ${result.error} (escrow unchanged at ${result.escrow.state})`,
    );
  }
  lines.push(
    "  expireOverdueEscrows audit entries (result.entry — the EXPIRE audit record, cited without re-reading escrow.history):",
  );
  for (const result of deadlineExpireResults) {
    lines.push(
      result.entry === undefined
        ? `  ${result.escrow.id}: no entry — no EXPIRE entry was appended`
        : `  ${result.escrow.id}: entry seq ${result.entry.seq} EXPIRE ${result.entry.from} -> ${result.entry.to} at ${result.entry.at} — matches escrow history last entry`,
    );
  }
  lines.push(
    `  deadline vs stale on the same batch: expired [${deadlineExpiredSelected.map((e) => e.id).join(", ")}], stale [${deadlineStaleSelected.map((e) => e.id).join(", ")}] — different axes, different subsets (absolute deadline vs dwell in the current state)`,
    `  non-expired escrows untouched: ${deadlineStaleEscrow.id} still ${deadlineStaleEscrow.state}`,
  );

  // --- Watchdog dry-run rehearsal (backlog #1494): the closing
  // segment — both dry runs above already ran, BEFORE the live
  // executors, over the same batches; this prints what they
  // predicted, that neither left any residue, and that the
  // rehearsal matched the live attempted sets on both axes. The
  // verdicts are computed from the stored dry-run results, not
  // re-derived, so the printed lines can never disagree with the
  // rehearsal itself. A finance operator about to expire a batch
  // runs exactly this shape first: rehearse, read the would-be
  // set, then execute.
  const staleDryRunIds = staleActionDryRunResults.map((r) => r.escrow.id);
  const deadlineDryRunIds = deadlineExpireDryRunResults.map(
    (r) => r.escrow.id,
  );
  const deadlineWouldExpireIds = deadlineExpireDryRunResults
    .filter((r) => r.wouldExpire === true)
    .map((r) => r.escrow.id);
  const deadlineUnexpirableIds = deadlineExpireDryRunResults
    .filter((r) => r.unexpirable === true)
    .map((r) => r.escrow.id);
  const watchdogDryRunMatchesLive =
    staleDryRunIds.join(",") ===
      staleActionResults.map((r) => r.escrow.id).join(",") &&
    deadlineDryRunIds.join(",") ===
      deadlineExpireResults.map((r) => r.escrow.id).join(",");
  if (!watchdogDryRunMatchesLive) {
    throw new Error(
      "demo fixture broken: watchdog dry-run selections do not match the live attempted sets (rehearsal must predict exactly what the live runs attempted)",
    );
  }
  lines.push(
    "",
    "Watchdog dry-run rehearsal (rehearse first, zero side effects, then execute):",
    `  stale axis: actOnStaleEscrows dry run over the same batch — would act [${staleDryRunIds.join(", ")}], ${staleActionDryRunResults.length} rehearsed, 0 acted, 0 errors, 0 entries appended`,
    `  deadline axis: expireOverdueEscrows dry run over the same batch — would expire [${deadlineWouldExpireIds.join(", ")}], ${deadlineWouldExpireIds.length} would expire, ${deadlineUnexpirableIds.length} unexpirable (${deadlineUnexpirableIds.join(", ")}, DISPUTED has no EXPIRE edge), 0 expired, 0 entries appended`,
    `  rehearsal left zero residue: all ${watchdogEscrows.length + deadlineEscrows.length} escrows kept their state and history length through both dry runs`,
    `  rehearsal matched the live run: dry-run selections [${staleDryRunIds.join(", ")}] / [${deadlineDryRunIds.join(", ")}] equal the live attempted sets on both axes — rehearse, then execute`,
  );

  // --- Stuck-escrow screening: stuckEscrows over the deadline batch
  // AFTER the executor ran (backlog #1500) ---
  // The screening half the deadline watchdog could not show: the
  // executor's own run classified the DISPUTED escrow unexpirable
  // and moved on, but a reader never saw what an operator does
  // with the overdue escrows expiry can never clear. This segment
  // screens the SAME batch at the same fixed `now`, after the live
  // run, with `stuckEscrows()`:
  //   DEMO-ESC-007 is still DISPUTED and still past its deadline —
  //     overdue, and DISPUTED has no EXPIRE edge, so it is stuck:
  //     it needs an arbitrator, not another expiry attempt.
  //   DEMO-ESC-008 is now EXPIRED (terminal) — no longer overdue,
  //     so the next screening drops it.
  //   DEMO-ESC-009 was never overdue (deadline still ahead) — so
  //     neither selector picks it.
  // Hand-written expectations: `stuckEscrows()` selects exactly
  // [DEMO-ESC-007]; that set equals the executor's own
  // `unexpirable` list from `deadlineExpireResults` — two
  // independent derivations of the same set (selector vs executor
  // classification); stuck + expirable partitions the
  // pre-execution overdue set (`deadlineExpiredSelected`), no
  // overlap and no gap; and the stuck escrow kept its state
  // (DISPUTED) and history length through the dry run and the live
  // run — the executor never dispatched for it, so nothing was
  // appended. The segment is pure screening: it dispatches nothing
  // and mutates nothing.
  const deadlineStuckSelected = stuckEscrows(deadlineEscrows, staleNow);
  const deadlineStuckUnexpirableIds = deadlineExpireResults
    .filter((result) => result.unexpirable === true)
    .map((result) => result.escrow.id);
  const deadlineStuckExpirable = deadlineExpiredSelected.filter(
    (escrow) => !deadlineStuckSelected.includes(escrow),
  );
  const deadlineStuckPartitionHolds =
    deadlineStuckSelected.length + deadlineStuckExpirable.length ===
      deadlineExpiredSelected.length &&
    deadlineStuckSelected.every((escrow) =>
      deadlineExpiredSelected.includes(escrow),
    ) &&
    deadlineStuckExpirable.every((escrow) =>
      deadlineExpiredSelected.includes(escrow),
    ) &&
    deadlineStuckSelected.every(
      (escrow) => !deadlineStuckExpirable.includes(escrow),
    );
  const deadlineStuckUnchanged =
    `${unexpirableEscrow.state}:${unexpirableEscrow.history.length}` ===
    stuckEscrowSnapshotBeforeDryRun;
  if (
    deadlineStuckSelected.length !== 1 ||
    deadlineStuckSelected[0] !== unexpirableEscrow ||
    deadlineStuckUnexpirableIds.join(",") !==
      deadlineStuckSelected.map((escrow) => escrow.id).join(",") ||
    !deadlineStuckPartitionHolds ||
    !deadlineStuckUnchanged ||
    unexpirableEscrow.state !== "DISPUTED"
  ) {
    throw new Error(
      "demo fixture broken: stuckEscrows selection must be exactly the DISPUTED escrow, equal the executor's unexpirable list, partition the overdue set with the expirable remainder, and leave the stuck escrow's state and history length untouched through the dry run and the live run",
    );
  }
  lines.push(
    "",
    "Stuck-escrow screening (stuckEscrows routes the unexpirable overdue set to arbitration):",
    `  screened at: ${staleNow.toISOString()} — the same fixed screening now, over the same deadline batch AFTER the executor ran`,
    `  stuckEscrows([${deadlineEscrows.map((e) => e.id).join(", ")}], ${staleNow.toISOString()}): [${deadlineStuckSelected.map((e) => e.id).join(", ")}] (${deadlineStuckSelected.length} stuck) — only the DISPUTED escrow: overdue, and DISPUTED has no EXPIRE edge`,
    `  executor unexpirable list: [${deadlineStuckUnexpirableIds.join(", ")}] — the same set, derived independently by expireOverdueEscrows' classification`,
    `  partition: stuck [${deadlineStuckSelected.map((e) => e.id).join(", ")}] + expirable [${deadlineStuckExpirable.map((e) => e.id).join(", ")}] == overdue [${deadlineExpiredSelected.map((e) => e.id).join(", ")}]: ${deadlineStuckPartitionHolds} (no overlap, no omission — every overdue escrow is in exactly one side)`,
    `  ${unexpirableEscrow.id}: still ${unexpirableEscrow.state}, history ${unexpirableEscrow.history.length} entries — the executor never dispatched for it, so nothing was appended`,
    `  ${expirableEscrow.id}: now ${expirableEscrow.state} (terminal) — no longer overdue, so the next screening drops it`,
    `  ${deadlineStaleEscrow.id}: never overdue (deadline ${deadlineStaleEscrow.getDeadline()} still ahead) — selected by neither, untouched in ${deadlineStaleEscrow.state}`,
    `  routing: stuck [${deadlineStuckSelected.map((e) => e.id).join(", ")}] -> an arbitrator (a human decision, not another expiry attempt); the expirable side already expired, so the next screening round sees only the stuck escrow`,
  );

  // --- Stale patrol: staleEscrows / maxAgeByState edge forms ---
  // A dedicated patrol over five further escrows on the same fixed
  // `now`, screened by `staleEscrows` ALONE under a patrol budget map
  // (CREATED / FUNDED / RELEASED at 7 days each; VERIFIED deliberately
  // absent) — see the fixture comment above for the hand-computed
  // expectations. Exactly one escrow is stale; the other four are each
  // excluded for a different pinned reason (exactly at the budget,
  // terminal, no history, unmapped state). The disposition is a
  // notify-only action through actOnStaleEscrows: it records the
  // notified ids and dispatches nothing, so the patrol changes no
  // escrow. A fail-fast check then pins the exact configuration error
  // for an unknown state name in the map.
  const patrolStaleEscrow = new Escrow(DEMO_PATROL_STALE_ESCROW_ID);
  patrolStaleEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_PATROL_STALE_FUND_AT,
  });
  const patrolExactEscrow = new Escrow(DEMO_PATROL_EXACT_ESCROW_ID);
  patrolExactEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_PATROL_EXACT_FUND_AT,
  });
  const patrolTerminalEscrow = new Escrow(DEMO_PATROL_TERMINAL_ESCROW_ID);
  patrolTerminalEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_PATROL_TERMINAL_FUND_AT },
  );
  patrolTerminalEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_PATROL_TERMINAL_SUBMIT_AT },
  );
  patrolTerminalEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_PATROL_TERMINAL_VERIFY_AT,
      evidence: "demo-oracle-attestation-patrol",
    },
  );
  patrolTerminalEscrow.dispatch(
    "RELEASE",
    "Verification passed — release funds",
    undefined,
    { actor: "system", at: DEMO_PATROL_TERMINAL_RELEASE_AT },
  );
  const patrolNoHistoryEscrow = new Escrow(DEMO_PATROL_NO_HISTORY_ESCROW_ID);
  const patrolUnmappedEscrow = new Escrow(DEMO_PATROL_UNMAPPED_ESCROW_ID);
  patrolUnmappedEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_PATROL_UNMAPPED_FUND_AT },
  );
  patrolUnmappedEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_PATROL_UNMAPPED_SUBMIT_AT },
  );
  patrolUnmappedEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_PATROL_UNMAPPED_VERIFY_AT,
      evidence: "demo-oracle-attestation-patrol",
    },
  );
  const patrolEscrows = [
    patrolStaleEscrow,
    patrolExactEscrow,
    patrolTerminalEscrow,
    patrolNoHistoryEscrow,
    patrolUnmappedEscrow,
  ];
  const patrolMaxAgeByState = {
    CREATED: DEMO_STALE_MAX_AGE_MS,
    FUNDED: DEMO_STALE_MAX_AGE_MS,
    RELEASED: DEMO_STALE_MAX_AGE_MS,
  };
  const patrolStaleSelected = staleEscrows(
    patrolEscrows,
    patrolMaxAgeByState,
    staleNow,
  );
  const patrolStaleNotifiedIds: string[] = [];
  const patrolStaleActionResults = actOnStaleEscrows(
    patrolEscrows,
    (e) => {
      patrolStaleNotifiedIds.push(e.id);
    },
    patrolMaxAgeByState,
    staleNow,
  );
  let patrolStaleConfigError = "";
  try {
    staleEscrows(patrolEscrows, { BOGUS: 1000 } as never, staleNow);
  } catch (err) {
    patrolStaleConfigError = err instanceof Error ? err.message : String(err);
  }
  if (
    patrolStaleSelected.length !== 1 ||
    patrolStaleSelected[0] !== patrolStaleEscrow ||
    patrolStaleActionResults.length !== 1 ||
    patrolStaleActionResults[0]!.escrow !== patrolStaleEscrow ||
    patrolStaleActionResults[0]!.acted !== true ||
    patrolStaleActionResults[0]!.error !== undefined ||
    patrolStaleNotifiedIds.length !== 1 ||
    patrolStaleNotifiedIds[0] !== DEMO_PATROL_STALE_ESCROW_ID ||
    patrolStaleConfigError !== DEMO_PATROL_STALE_CONFIG_ERROR ||
    patrolEscrows.map((e) => e.state).join(",") !==
      "FUNDED,FUNDED,RELEASED,CREATED,VERIFIED" ||
    patrolEscrows.map((e) => e.history.length).join(",") !== "1,1,4,0,3"
  ) {
    throw new Error(
      "demo fixture broken: stale patrol does not have the pinned shape (only the stale FUNDED escrow selected and notified; exactly-at-budget, terminal, no-history and unmapped escrows excluded; unknown-state config error pinned)",
    );
  }
  const patrolSelectedIds = new Set(patrolStaleSelected.map((e) => e.id));
  lines.push(
    "",
    "Stale patrol (staleEscrows / maxAgeByState screening, notify-only action):",
    `  fixed now: ${DEMO_STALE_NOW} — patrol budgets: CREATED 7 days, FUNDED 7 days, RELEASED 7 days (VERIFIED has no budget; dwell from the last history entry, strictly past the budget)`,
  );
  for (const patrolEscrow of patrolEscrows) {
    const lastEntry = patrolEscrow.history[patrolEscrow.history.length - 1];
    const dwellText =
      lastEntry === undefined
        ? "no history (no measurable dwell)"
        : `entered ${lastEntry.at}, dwell ${(staleNowMs - Date.parse(lastEntry.at)) / DEMO_STALE_DAY_MS} days`;
    lines.push(
      `  ${patrolEscrow.id}: state ${patrolEscrow.state}, ${dwellText} — stale: ${patrolSelectedIds.has(patrolEscrow.id)}`,
    );
  }
  lines.push(
    `  staleEscrows selection: [${patrolStaleSelected.map((e) => e.id).join(", ")}] — exactly-at-budget (${DEMO_PATROL_EXACT_ESCROW_ID}), terminal (${DEMO_PATROL_TERMINAL_ESCROW_ID}), no-history (${DEMO_PATROL_NO_HISTORY_ESCROW_ID}) and unmapped-state (${DEMO_PATROL_UNMAPPED_ESCROW_ID}) escrows are not selected`,
    `  actOnStaleEscrows (action: notify the parties, dispatch nothing): ${patrolStaleActionResults.length} attempted`,
  );
  for (const result of patrolStaleActionResults) {
    lines.push(
      result.acted
        ? `  ${result.escrow.id}: acted true — notified, escrow unchanged at ${result.escrow.state}`
        : `  ${result.escrow.id}: acted false — error: ${result.error}`,
    );
  }
  lines.push(
    `  invalid patrol configuration fails fast: staleEscrows with an unknown state name throws ${patrolStaleConfigError} before any escrow is read`,
  );

  // --- Allowed-events listing: allowedEvents over all 8 states ---
  // Every section above dispatches a fixed script, so a reader never
  // sees the query an escrow-list UI or a watchdog consults BEFORE
  // dispatching — "what can this escrow do next?" `allowedEvents(state)`
  // answers it from the transition table alone: pure, no escrow
  // instance, no dispatch, no mutation (no network, no randomness,
  // no wall clock). All 8 states are listed in transition-table
  // declaration order. Hand-pinned expectations — written out here
  // from TRANSITIONS in src/stateMachine.ts, never derived by calling
  // allowedEvents itself (the demo tests cross-check the printed
  // listing against the transitionTable snapshot as well, and bench
  // #304's fixture pins the same lists):
  //   CREATED:             FUND, EXPIRE
  //   FUNDED:              FUND, SUBMIT_MILESTONE, DISPUTE, EXPIRE
  //   MILESTONE_SUBMITTED: VERIFY_PASS, VERIFY_FAIL, DISPUTE, EXPIRE
  //   VERIFIED:            RELEASE, DISPUTE, EXPIRE
  //   DISPUTED:            ARBITRATE_RELEASE, ARBITRATE_REFUND
  //   RELEASED:            (none — terminal)
  //   REFUNDED:            (none — terminal)
  //   EXPIRED:             (none — terminal)
  const ALL_STATES: EscrowState[] = [
    "CREATED",
    "FUNDED",
    "MILESTONE_SUBMITTED",
    "VERIFIED",
    "DISPUTED",
    "RELEASED",
    "REFUNDED",
    "EXPIRED",
  ];
  const allowedEventsByState = ALL_STATES.map((state) => ({
    state,
    events: allowedEvents(state),
  }));
  const mainEscrowAllowedEvents = allowedEvents(escrow.state);
  lines.push(
    "",
    "Allowed events by state (allowedEvents over all 8 states):",
  );
  for (const { state, events } of allowedEventsByState) {
    lines.push(
      `  ${state.padEnd(20)} -> ${events.length > 0 ? events.join(", ") : "(none — terminal)"}`,
    );
  }
  lines.push(
    `  main escrow ${escrow.id} (${escrow.state}): allowedEvents -> ${mainEscrowAllowedEvents.length > 0 ? mainEscrowAllowedEvents.join(", ") : "(none)"} — a terminal escrow offers no further events, so an escrow-list UI renders no actions for it`,
  );

  // --- Deposit provenance: depositAmountFromHistory (closing) ---
  // Every figure in the settlement report printed at the top of the
  // demo rests on the locked deposit, but the report receives that
  // deposit from the caller (`calculateDeposit`) — a reader never
  // sees it corroborated by the audit trail alone, which is the
  // reconciliation / audit question: "show me, from the history
  // only, how much was actually locked." `depositAmountFromHistory`
  // answers it: the SUM of the `amount` on every FUND entry (the
  // initial deposit plus any top-ups). Hand-pinned expectation —
  // written out here from the main escrow's fixed steps above,
  // never derived by calling the function itself (the demo tests
  // cross-check the printed amount against the settlement report's
  // deposit as well):
  //   main history FUND entries: one, amount 10630 -> traced 10630
  // The failure half runs on a fixed detached copy of the same
  // history with every FUND entry removed (the remaining entries
  // are SUBMIT_MILESTONE / VERIFY_PASS / RELEASE): with no FUND
  // event at all, the function must throw the explicit
  // `settlement requires a FUND amount` error instead of returning
  // undefined / NaN and poisoning settlement math downstream. The
  // throw is asserted outside the printing (captured as a string),
  // and the escrow's own history is never touched — the copy is
  // built by filtering the frozen entries the history getter hands
  // out. Pure: no dispatch, no network, no randomness, no wall clock.
  const tracedDepositAmount = depositAmountFromHistory(
    escrow.history,
    escrow.id,
  );
  const noFundHistory = escrow.history.filter(
    (entry) => entry.event !== "FUND",
  );
  let noFundDepositError = "";
  try {
    depositAmountFromHistory(noFundHistory, escrow.id);
  } catch (err) {
    noFundDepositError = err instanceof Error ? err.message : String(err);
  }
  lines.push(
    "",
    "Deposit provenance (depositAmountFromHistory on the main escrow history):",
    `  main escrow ${escrow.id}: depositAmountFromHistory -> ${tracedDepositAmount} (the sum of every FUND amount in the audit trail — matches the settlement report deposit 10630)`,
    `  no-FUND copy (${noFundHistory.length} entries, every FUND entry removed): depositAmountFromHistory FAILED — ${noFundDepositError} (a history with no FUND event cannot corroborate a deposit, so settlement refuses rather than guessing)`,
  );

  // --- Locked balance: lockedBalanceFromHistory (closing) ---
  // The deposit-provenance segment traces the locked deposit out of
  // the audit history, and the released reader traces the paid-out
  // tranches — but neither answers "how much is still locked" on
  // its own, and hand-subtracting them gets the terminal case
  // wrong: a RELEASE entry carries no amount, so after a full
  // release the naive `deposit - released` still reads the
  // pre-release remainder. `lockedBalanceFromHistory` is the third
  // history reader — `deposit - released` while the escrow is open,
  // 0 once a terminal settlement event has landed. A fresh escrow
  // (DEMO-ESC-047) walks the same shape the bench corpus pins
  // (#1543): FUND the golden 10,630, PARTIAL_RELEASE one 4,252
  // tranche, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE to the
  // terminal state. Hand-pinned expectations — written out here
  // from the fixed steps above, never derived by calling the
  // function itself (the demo tests cross-check the printed
  // balances against `lockedBalanceFromHistory.test.ts`'s pinned
  // vectors and against the bench fixture, which pins this same
  // pair independently):
  //   mid-settlement: 10630 - 4252 = 6378 (naive agrees: 6378)
  //   after RELEASE: locked 0, naive still 6378 (overstates)
  // Pure: no dispatch beyond the fixed steps, no network, no
  // randomness, no wall clock.
  const lockedBalanceEscrow = new Escrow(DEMO_LOCKED_BALANCE_ESCROW_ID);
  lockedBalanceEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_LOCKED_BALANCE_DEPOSIT,
    { actor: "sponsor", at: DEMO_LOCKED_BALANCE_FUND_AT },
  );
  lockedBalanceEscrow.dispatch(
    "PARTIAL_RELEASE",
    "First tranche released",
    DEMO_LOCKED_BALANCE_TRANCHE,
    { actor: "sponsor", at: DEMO_LOCKED_BALANCE_PARTIAL_RELEASE_AT },
  );
  const lockedBalanceAfterPartialRelease = lockedBalanceFromHistory(
    lockedBalanceEscrow.history,
    lockedBalanceEscrow.id,
  );
  const lockedBalanceNaiveAfterPartialRelease =
    depositAmountFromHistory(
      lockedBalanceEscrow.history,
      lockedBalanceEscrow.id,
    ) -
    releasedAmountFromHistory(
      lockedBalanceEscrow.history,
      lockedBalanceEscrow.id,
    );
  lockedBalanceEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    {
      actor: "creator",
      at: DEMO_LOCKED_BALANCE_SUBMIT_AT,
    },
  );
  lockedBalanceEscrow.dispatch("VERIFY_PASS", "Milestone verified", undefined, {
    actor: "oracle",
    at: DEMO_LOCKED_BALANCE_VERIFY_PASS_AT,
  });
  const lockedBalanceFrom = lockedBalanceEscrow.state;
  const lockedBalanceTo = lockedBalanceEscrow.dispatch(
    "RELEASE",
    "Final release",
    undefined,
    { actor: "sponsor", at: DEMO_LOCKED_BALANCE_RELEASE_AT },
  );
  const lockedBalanceAfterRelease = lockedBalanceFromHistory(
    lockedBalanceEscrow.history,
    lockedBalanceEscrow.id,
  );
  const lockedBalanceNaiveAfterRelease =
    depositAmountFromHistory(
      lockedBalanceEscrow.history,
      lockedBalanceEscrow.id,
    ) -
    releasedAmountFromHistory(
      lockedBalanceEscrow.history,
      lockedBalanceEscrow.id,
    );
  if (
    lockedBalanceAfterPartialRelease !==
      DEMO_LOCKED_BALANCE_AFTER_PARTIAL_RELEASE ||
    lockedBalanceNaiveAfterPartialRelease !==
      DEMO_LOCKED_BALANCE_AFTER_PARTIAL_RELEASE ||
    lockedBalanceFrom !== "VERIFIED" ||
    lockedBalanceTo !== "RELEASED" ||
    lockedBalanceEscrow.history.length !== 5 ||
    lockedBalanceAfterRelease !== DEMO_LOCKED_BALANCE_AFTER_RELEASE ||
    lockedBalanceNaiveAfterRelease !==
      DEMO_LOCKED_BALANCE_AFTER_PARTIAL_RELEASE
  ) {
    throw new Error(
      "demo fixture broken: locked-balance segment does not match the pinned shape (fresh escrow DEMO-ESC-047 funded 10630, one PARTIAL_RELEASE tranche of 4252, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE; lockedBalanceFromHistory reads 6378 while FUNDED and 0 after the terminal RELEASE, while the plain deposit - released subtraction still reads 6378 after release)",
    );
  }
  lines.push(
    "",
    "Locked balance (lockedBalanceFromHistory — the still-locked remainder straight from the audit history):",
    `  Escrow ${lockedBalanceEscrow.id}: funded ${DEMO_LOCKED_BALANCE_DEPOSIT}, PARTIAL_RELEASE ${DEMO_LOCKED_BALANCE_TRANCHE} -> lockedBalanceFromHistory ${lockedBalanceAfterPartialRelease} (deposit ${DEMO_LOCKED_BALANCE_DEPOSIT} - released ${DEMO_LOCKED_BALANCE_TRANCHE}, still FUNDED)`,
    `  after RELEASE: lockedBalanceFromHistory -> ${lockedBalanceAfterRelease} (the terminal leg moves the whole remainder out — a plain deposit - released still reads ${lockedBalanceNaiveAfterRelease}, overstating the balance, which is why the reader exists)`,
  );

  // --- Settlement split: settleRelease (closing) ---
  // The settlement report printed at the top of the demo derives
  // its RELEASE payout from settleRelease internally, so a reader
  // sees the split only as report party rows and never as the pure
  // function's own input -> output — yet this gross-to-net step is
  // the core money step of the RELEASE path. Here it runs in
  // isolation on the main escrow's own fixed inputs: the golden
  // deposit (fees.deposit, the calculateDeposit result already
  // corroborated by the provenance segment above) as gross, the
  // main escrow's DEMO_PRO_FEE_BPS as the fee rate, and no referral
  // credits — exactly the parameters the report was built with.
  // Hand-pinned expectations — written out here from settlement.ts's
  // documented arithmetic (proFee = round2(gross * bps / 10000);
  // net = round2(gross - proFee - referralCredits)), never derived
  // by calling settleRelease itself (the demo tests cross-check the
  // printed split against economics.test.ts's pinned vectors —
  // 1,000 at 500 bps -> proFee 50 / net 950 — and against the bench
  // fixture, which pins this same golden input independently):
  //   gross 10630, proFeeBps 500 -> proFee 531.5
  //   referralCredits 0 (the report passes none) -> net 10098.5
  //   conservation: net 10098.5 + proFee 531.5 + credits 0 = 10630
  // Pure: no dispatch, no network, no randomness, no wall clock.
  const releaseSettlement = settleRelease({
    gross: fees.deposit,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const releaseSplitSum =
    releaseSettlement.net +
    releaseSettlement.proFee +
    releaseSettlement.referralCredits;
  lines.push(
    "",
    "Settlement split (settleRelease on the main escrow deposit):",
    `  main escrow ${escrow.id}: settleRelease(gross ${releaseSettlement.gross}, proFeeBps ${DEMO_PRO_FEE_BPS}, referralCredits ${releaseSettlement.referralCredits}) -> net ${releaseSettlement.net}, proFee ${releaseSettlement.proFee}`,
    `  conservation: net ${releaseSettlement.net} + proFee ${releaseSettlement.proFee} + referralCredits ${releaseSettlement.referralCredits} = ${releaseSplitSum} — equals gross ${releaseSettlement.gross}, the main escrow deposit (every part of the deposit is accounted for)`,
    `  cross-check: the settlement report above is this same split — creator net ${releaseSettlement.net} (= net), platform net ${releaseSettlement.proFee} (= proFee), referrer net ${releaseSettlement.referralCredits} (= referralCredits)`,
  );

  // --- Integer cents: the same golden release, money-safe ---
  // The dollar split above is the legacy path: its fee is
  // round2(gross * bps / 10000) on binary floats, and on
  // cent-exact inputs the dust flips a half-cent — gross 1.15 at
  // 5000 bps fees 0.57 in settleRelease (1.15 * 5000 / 10000 * 100
  // is 57.49999999999999, so Math.round takes 57), while the exact
  // half-up fee is 58 cents. The cents helpers are the
  // recommended path for callers that already hold cents (see
  // settlement.ts's JSDoc): same gross-to-net shape, every money
  // field a whole number of cents in and out, fee rounded once,
  // half-up, in BigInt. This segment settles the same golden
  // deposit three ways in cents — full release, full refund, and
  // a two-tranche partial release — and pins the one-cent dust
  // disagreement instead of hiding it. Hand-pinned expectations —
  // written out here from settlement.ts's documented arithmetic,
  // never derived by calling the helpers themselves (the demo
  // tests cross-check them against test/settleReleaseCents.test.ts
  // and test/partialReleaseFeeDivergence.test.ts, which pin the
  // same vectors independently):
  //   grossCents 1063000, proFeeBps 500 -> proFeeCents 53150
  //   referralCreditsCents 0 -> netCents 1009850
  //   conservation: 1009850 + 53150 + 0 = 1063000
  //   dust: 115 cents at 5000 bps -> fee 58, net 57; the dollar
  //     twin 1.15 at 5000 bps -> fee 0.57, net 0.58 (a cent apart)
  //   refund: depositCents 1063000 -> sponsorCents 1063000,
  //     balanced true
  //   partial: 425200 + 637800 at 500 bps -> fees 21260 +
  //     31890, nets 403940 + 605910, sums to the single split
  // Pure: no dispatch, no network, no randomness, no wall clock.
  const releaseSettlementCents = settleReleaseCents({
    grossCents: fees.deposit * 100,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const dustReleaseCents = settleReleaseCents({
    grossCents: 115,
    proFeeBps: 5000,
  });
  const dustReleaseDollars = settleRelease({
    gross: 1.15,
    proFeeBps: 5000,
  });
  const refundSettlementCents = settleRefundCents({
    depositCents: fees.deposit * 100,
  });
  const partialReleaseCentsFirst = settlePartialReleaseCents({
    grossCents: fees.deposit * 100,
    releasedCents: 425200,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const partialReleaseCentsSecond = settlePartialReleaseCents({
    grossCents: partialReleaseCentsFirst.remainingCents,
    releasedCents: partialReleaseCentsFirst.remainingCents,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  let centsOverReleaseError = "";
  try {
    settlePartialReleaseCents({
      grossCents: fees.deposit * 100,
      releasedCents: fees.deposit * 100 + 1,
      proFeeBps: DEMO_PRO_FEE_BPS,
    });
  } catch (err) {
    centsOverReleaseError = err instanceof Error ? err.message : String(err);
  }
  if (
    releaseSettlementCents.grossCents !== 1063000 ||
    releaseSettlementCents.proFeeCents !== 53150 ||
    releaseSettlementCents.referralCreditsCents !== 0 ||
    releaseSettlementCents.netCents !== 1009850 ||
    releaseSettlementCents.proFeeCents !== releaseSettlement.proFee * 100 ||
    releaseSettlementCents.netCents !== releaseSettlement.net * 100 ||
    releaseSettlementCents.netCents +
      releaseSettlementCents.proFeeCents +
      releaseSettlementCents.referralCreditsCents !==
      releaseSettlementCents.grossCents ||
    dustReleaseCents.grossCents !== 115 ||
    dustReleaseCents.proFeeCents !== 58 ||
    dustReleaseCents.referralCreditsCents !== 0 ||
    dustReleaseCents.netCents !== 57 ||
    dustReleaseDollars.gross !== 1.15 ||
    dustReleaseDollars.proFee !== 0.57 ||
    dustReleaseDollars.net !== 0.58 ||
    Math.round(dustReleaseDollars.proFee * 100) !==
      dustReleaseCents.proFeeCents - 1 ||
    refundSettlementCents.depositCents !== 1063000 ||
    refundSettlementCents.sponsorCents !== 1063000 ||
    refundSettlementCents.creatorCents !== 0 ||
    refundSettlementCents.platformCents !== 0 ||
    refundSettlementCents.referrerCents !== 0 ||
    refundSettlementCents.totalOutflowCents !== 1063000 ||
    refundSettlementCents.balanced !== true ||
    partialReleaseCentsFirst.releasedCents !== 425200 ||
    partialReleaseCentsFirst.proFeeCents !== 21260 ||
    partialReleaseCentsFirst.referralCreditsCents !== 0 ||
    partialReleaseCentsFirst.netCents !== 403940 ||
    partialReleaseCentsFirst.remainingCents !== 637800 ||
    partialReleaseCentsSecond.releasedCents !== 637800 ||
    partialReleaseCentsSecond.proFeeCents !== 31890 ||
    partialReleaseCentsSecond.referralCreditsCents !== 0 ||
    partialReleaseCentsSecond.netCents !== 605910 ||
    partialReleaseCentsSecond.remainingCents !== 0 ||
    partialReleaseCentsFirst.proFeeCents +
      partialReleaseCentsSecond.proFeeCents !==
      releaseSettlementCents.proFeeCents ||
    partialReleaseCentsFirst.netCents +
      partialReleaseCentsSecond.netCents !==
      releaseSettlementCents.netCents ||
    centsOverReleaseError !== "releasedCents must not exceed grossCents"
  ) {
    throw new Error(
      "demo fixture broken: integer-cents settlement segment does not match the pinned shape (golden settleReleaseCents 1063000 cents at 500 bps -> proFeeCents 53150 / netCents 1009850, the dollar split ×100; dust 115 cents at 5000 bps -> fee 58 / net 57 while the dollar twin fees 0.57; refund sponsorCents 1063000 balanced; partial tranches 425200 + 637800 with fees 21260 + 31890 and nets 403940 + 605910 summing to the single split; over-release refused with the pinned error)",
    );
  }
  lines.push(
    "",
    "Integer cents (settleReleaseCents / settleRefundCents / settlePartialReleaseCents — the money-safe path for callers holding cents):",
    `  golden release: settleReleaseCents(grossCents ${releaseSettlementCents.grossCents}, proFeeBps ${DEMO_PRO_FEE_BPS}, referralCreditsCents ${releaseSettlementCents.referralCreditsCents}) -> netCents ${releaseSettlementCents.netCents}, proFeeCents ${releaseSettlementCents.proFeeCents}`,
    `  cross-check: proFeeCents ${releaseSettlementCents.proFeeCents} == dollar proFee ${releaseSettlement.proFee} × 100 and netCents ${releaseSettlementCents.netCents} == dollar net ${releaseSettlement.net} × 100 — the two paths agree to the cent on the golden input`,
    `  float dust: 115 cents at 5000 bps -> fee 58 cents (exact half-up BigInt); the dollar twin settleRelease(gross 1.15, proFeeBps 5000) -> proFee 0.57, net 0.58 — 1.15 * 5000 / 10000 * 100 is 57.49999999999999, so Math.round takes 57 and the dollar path lands a cent low`,
    `  refund: settleRefundCents(depositCents ${refundSettlementCents.depositCents}) -> sponsorCents ${refundSettlementCents.sponsorCents}, balanced ${refundSettlementCents.balanced} (a refund charges no fee, same as the dollar path)`,
    `  partial release: first tranche releasedCents ${partialReleaseCentsFirst.releasedCents} of grossCents ${releaseSettlementCents.grossCents} (40%) — proFeeCents ${partialReleaseCentsFirst.proFeeCents}, netCents ${partialReleaseCentsFirst.netCents}, remainingCents ${partialReleaseCentsFirst.remainingCents}`,
    `  second tranche: releasedCents ${partialReleaseCentsSecond.releasedCents} of remaining ${partialReleaseCentsFirst.remainingCents} — proFeeCents ${partialReleaseCentsSecond.proFeeCents}, netCents ${partialReleaseCentsSecond.netCents}, remainingCents ${partialReleaseCentsSecond.remainingCents}`,
    `  total: proFeeCents ${partialReleaseCentsFirst.proFeeCents + partialReleaseCentsSecond.proFeeCents}, netCents ${partialReleaseCentsFirst.netCents + partialReleaseCentsSecond.netCents} — identical to one settleReleaseCents(grossCents ${releaseSettlementCents.grossCents}): splitting a release never double-charges the fee`,
    `  over-release refused: settlePartialReleaseCents(grossCents ${releaseSettlementCents.grossCents}, releasedCents ${releaseSettlementCents.grossCents + 1}, …) -> "${centsOverReleaseError}" (a refused tranche settles nothing)`,
  );

  // --- Arbitrated split: ARBITRATE_SPLIT walkthrough (closing) ---
  // The dispute branch above walks ARBITRATE_REFUND and the
  // unreconciled segment walks ARBITRATE_RELEASE, but the third
  // arbitration outcome — a disputed escrow divided between creator
  // and sponsor — never got a walkthrough: `settleArbitrationSplitCents`
  // (#1449) and the bench row (#1461) pin the same 70/30 split, yet
  // no demo escrow has ever been split. This escrow closes that gap:
  // funded with the golden deposit, milestone submitted, verification
  // failed (DISPUTED), then a 2-of-3 quorum splits the locked balance
  // 70/30 — the creator keeps 70% (settled like a partial release of
  // the same amount, fee on the creator share only) and the sponsor
  // is refunded the remaining 30% in full. Hand-pinned expectations
  // — written out here from settlement.ts's documented arithmetic
  // and stateMachine.ts's split rule (see the fixture comment above),
  // never derived by calling the functions themselves (the demo tests
  // cross-check them against test/arbitrationSplit.test.ts's golden
  // vectors and the bench fixture, which pin the same split
  // independently):
  //   gross 1,063,000 cents ($10,630) -> creator 744,100 /
  //     sponsor 318,900 (70/30, sums to the locked balance)
  //   creator leg at 500 bps -> proFee 37,205, net 706,895
  //   conservation: 706,895 + 37,205 + 0 + 318,900 = 1,063,000
  // The settlement report cross-checks this split the way it does
  // the release split above (backlog #1535): `buildSettlementReport`
  // reports a split-terminal history with outcome "split", dividing
  // only the still-locked remainder per the entry's `splitCents`
  // with the fee on the creator leg only — restating the split as a
  // full release would credit the creator with the sponsor's 30%.
  // The party rows below are therefore the report's own rows,
  // checked against the same conservation the report enforces
  // (inflows == outflows == gross, nets sum to zero). All dispatches
  // carry fixed `at` literals; the quorum clock is the fixed
  // DEMO_ARB_SPLIT_QUORUM_NOW_MS — no wall clock, no randomness,
  // no network.
  const arbitrationSplitEscrow = new Escrow(DEMO_ARB_SPLIT_ESCROW_ID);
  arbitrationSplitEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_ARB_SPLIT_FUND_AT,
  });
  arbitrationSplitEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_ARB_SPLIT_SUBMIT_AT },
  );
  arbitrationSplitEscrow.dispatch(
    "VERIFY_FAIL",
    "KPIs missed — verification failed, dispute opened",
    undefined,
    { actor: "oracle", at: DEMO_ARB_SPLIT_VERIFY_FAIL_AT },
  );
  const arbitrationSplitQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => DEMO_ARB_SPLIT_QUORUM_NOW_MS,
  });
  arbitrationSplitQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  arbitrationSplitQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const arbitrationSplitFrom = arbitrationSplitEscrow.state;
  const arbitrationSplitTo = dispatchArbitration(
    arbitrationSplitEscrow,
    arbitrationSplitQuorum,
    "split",
    "Dispute settled — split the deposit 70/30",
    {
      actor: DEMO_QUORUM_SIGNERS[1],
      at: DEMO_ARB_SPLIT_AT,
      split: {
        creatorCents: DEMO_ARB_SPLIT_CREATOR_CENTS,
        sponsorCents: DEMO_ARB_SPLIT_SPONSOR_CENTS,
      },
    },
  );
  const arbitrationSplitSettlement = settleArbitrationSplitCents({
    grossCents: DEMO_ARB_SPLIT_GROSS_CENTS,
    creatorCents: DEMO_ARB_SPLIT_CREATOR_CENTS,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const arbitrationSplitLastEntry =
    arbitrationSplitEscrow.history[arbitrationSplitEscrow.history.length - 1];
  const arbitrationSplitReport = buildSettlementReport({
    escrowId: arbitrationSplitEscrow.id,
    history: arbitrationSplitEscrow.history,
    finalState: arbitrationSplitEscrow.state,
    deposit: fees,
    settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
  });
  if (
    arbitrationSplitEscrow.state !== "RELEASED" ||
    arbitrationSplitTo !== "RELEASED" ||
    arbitrationSplitEscrow.history.length !== 4 ||
    arbitrationSplitLastEntry?.event !== "ARBITRATE_SPLIT" ||
    arbitrationSplitLastEntry?.splitCents?.creatorCents !==
      DEMO_ARB_SPLIT_CREATOR_CENTS ||
    arbitrationSplitLastEntry?.splitCents?.sponsorCents !==
      DEMO_ARB_SPLIT_SPONSOR_CENTS ||
    arbitrationSplitSettlement.grossCents !== DEMO_ARB_SPLIT_GROSS_CENTS ||
    arbitrationSplitSettlement.creatorCents !== DEMO_ARB_SPLIT_CREATOR_CENTS ||
    arbitrationSplitSettlement.sponsorCents !== DEMO_ARB_SPLIT_SPONSOR_CENTS ||
    arbitrationSplitSettlement.proFeeCents !== DEMO_ARB_SPLIT_PRO_FEE_CENTS ||
    arbitrationSplitSettlement.referralCreditsCents !== 0 ||
    arbitrationSplitSettlement.creatorNetCents !==
      DEMO_ARB_SPLIT_CREATOR_NET_CENTS ||
    arbitrationSplitSettlement.totalOutflowCents !==
      DEMO_ARB_SPLIT_GROSS_CENTS ||
    arbitrationSplitSettlement.balanced !== true ||
    arbitrationSplitSettlement.creatorNetCents +
      arbitrationSplitSettlement.proFeeCents +
      arbitrationSplitSettlement.referralCreditsCents +
      arbitrationSplitSettlement.sponsorCents !==
      DEMO_ARB_SPLIT_GROSS_CENTS ||
    arbitrationSplitReport.outcome !== "split" ||
    arbitrationSplitReport.splitSettlement?.gross !== 10630 ||
    arbitrationSplitReport.splitSettlement?.creator !== 7441 ||
    arbitrationSplitReport.splitSettlement?.sponsor !== 3189 ||
    arbitrationSplitReport.splitSettlement?.proFee !== 372.05 ||
    arbitrationSplitReport.splitSettlement?.referralCredits !== 0 ||
    arbitrationSplitReport.splitSettlement?.creatorNet !== 7068.95 ||
    arbitrationSplitReport.splitSettlement?.totalOutflow !== 10630 ||
    arbitrationSplitReport.splitSettlement?.balanced !== true ||
    arbitrationSplitReport.totalInflow !== 10630 ||
    arbitrationSplitReport.totalOutflow !== 10630 ||
    arbitrationSplitReport.balanced !== true ||
    arbitrationSplitReport.parties.length !== 4 ||
    arbitrationSplitReport.parties[0]?.party !== "sponsor" ||
    arbitrationSplitReport.parties[0]?.inflow !== 3189 ||
    arbitrationSplitReport.parties[0]?.outflow !== 10630 ||
    arbitrationSplitReport.parties[0]?.net !== -7441 ||
    arbitrationSplitReport.parties[1]?.party !== "creator" ||
    arbitrationSplitReport.parties[1]?.inflow !== 7068.95 ||
    arbitrationSplitReport.parties[1]?.outflow !== 0 ||
    arbitrationSplitReport.parties[1]?.net !== 7068.95 ||
    arbitrationSplitReport.parties[2]?.party !== "platform" ||
    arbitrationSplitReport.parties[2]?.inflow !== 372.05 ||
    arbitrationSplitReport.parties[2]?.outflow !== 0 ||
    arbitrationSplitReport.parties[2]?.net !== 372.05 ||
    arbitrationSplitReport.parties[3]?.party !== "referrer" ||
    arbitrationSplitReport.parties[3]?.inflow !== 0 ||
    arbitrationSplitReport.parties[3]?.outflow !== 0 ||
    arbitrationSplitReport.parties[3]?.net !== 0
  ) {
    throw new Error(
      "demo fixture broken: arbitrated-split segment does not match the pinned shape (escrow RELEASED via ARBITRATE_SPLIT with 4 audit entries and the 70/30 split on the entry; settleArbitrationSplitCents proFee 37205 / creator net 706895 / sponsor 318900 with conservation; the settlement report reports the split with outcome \"split\", splitSettlement gross 10630 / creator 7441 / sponsor 3189 / proFee 372.05 / creator net 7068.95, balanced, party rows sponsor 3189 in / 10630 out, creator 7068.95 in, platform 372.05 in, referrer 0)",
    );
  }
  const arbitrationSplitPartyNets = {
    // The sponsor pays the gross out but is refunded the sponsor
    // share, so its net is the creator share out, not the whole
    // gross (the full-release segment's sponsor -gross only holds
    // when the sponsor gets nothing back).
    sponsor:
      arbitrationSplitSettlement.sponsorCents - DEMO_ARB_SPLIT_GROSS_CENTS,
    creator: arbitrationSplitSettlement.creatorNetCents,
    platform: arbitrationSplitSettlement.proFeeCents,
    referrer: arbitrationSplitSettlement.referralCreditsCents,
  };
  const arbitrationSplitPartyNetSum =
    arbitrationSplitPartyNets.sponsor +
    arbitrationSplitPartyNets.creator +
    arbitrationSplitPartyNets.platform +
    arbitrationSplitPartyNets.referrer;
  if (arbitrationSplitPartyNetSum !== 0) {
    throw new Error(
      "demo fixture broken: arbitrated-split party nets do not sum to zero",
    );
  }
  lines.push(
    "",
    "Arbitrated split (a disputed escrow split 70/30 by 2-of-3 quorum — the third arbitration outcome):",
    `  escrow ${arbitrationSplitEscrow.id}: FUND 10630 -> SUBMIT_MILESTONE -> VERIFY_FAIL (${arbitrationSplitFrom}) -> ARBITRATE_SPLIT by quorum ${arbitrationSplitQuorum.approvalCount()}/${DEMO_QUORUM_THRESHOLD} — final state ${arbitrationSplitTo} (${arbitrationSplitEscrow.history.length} audit entries)`,
    `  split recorded on the audit entry: creator ${DEMO_ARB_SPLIT_CREATOR_CENTS} cents / sponsor ${DEMO_ARB_SPLIT_SPONSOR_CENTS} cents — the two shares sum to the locked ${DEMO_ARB_SPLIT_GROSS_CENTS} cents, nothing stays locked`,
    `  settleArbitrationSplitCents(grossCents ${arbitrationSplitSettlement.grossCents}, creatorCents ${arbitrationSplitSettlement.creatorCents}, proFeeBps ${DEMO_PRO_FEE_BPS}) -> creatorNetCents ${arbitrationSplitSettlement.creatorNetCents}, proFeeCents ${arbitrationSplitSettlement.proFeeCents}, sponsorCents ${arbitrationSplitSettlement.sponsorCents}`,
    `  conservation: creatorNetCents ${arbitrationSplitSettlement.creatorNetCents} + proFeeCents ${arbitrationSplitSettlement.proFeeCents} + referralCreditsCents ${arbitrationSplitSettlement.referralCreditsCents} + sponsorCents ${arbitrationSplitSettlement.sponsorCents} = ${arbitrationSplitSettlement.totalOutflowCents} — equals grossCents ${arbitrationSplitSettlement.grossCents} (every cent of the deposit is accounted for)`,
    `  party rows (same conservation the settlement report enforces): sponsor ${arbitrationSplitPartyNets.sponsor} / creator ${arbitrationSplitPartyNets.creator} / platform ${arbitrationSplitPartyNets.platform} / referrer ${arbitrationSplitPartyNets.referrer} — inflows ${DEMO_ARB_SPLIT_GROSS_CENTS}, outflows ${DEMO_ARB_SPLIT_GROSS_CENTS}, nets sum to 0, balanced ${arbitrationSplitSettlement.balanced}`,
    `  settlement report: buildSettlementReport reports the split-terminal escrow — outcome "split", split gross ${arbitrationSplitReport.splitSettlement?.gross} / creator ${arbitrationSplitReport.splitSettlement?.creator} / sponsor ${arbitrationSplitReport.splitSettlement?.sponsor}, proFee ${arbitrationSplitReport.splitSettlement?.proFee}, creator net ${arbitrationSplitReport.splitSettlement?.creatorNet} — balanced ${arbitrationSplitReport.balanced} (the split result above, in dollars, is the settlement record)`,
  );

  // --- Staged top-up: two FUND instalments, then the happy path (closing) ---
  // The golden path above funds once. Real escrows are often funded
  // in instalments, and the FUNDED self-loop (#43) plus
  // depositAmountFromHistory's sum-of-every-FUND semantics exist for
  // exactly that — but the demo never walked the path. This segment
  // is a separate escrow (DEMO-ESC-025) and never touches the main
  // chain: 10630 first, then a 2,000 top-up on the FUNDED self-loop,
  // then SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE, settled at
  // DEMO_PRO_FEE_BPS with no referral credits.
  // Hand-pinned expectations — written out here from the
  // documented semantics (stateMachine.ts's FUNDED self-loop,
  // settlementReport.ts's FUND-total corroboration, settlement.ts's
  // settleRelease arithmetic), never derived by calling the
  // functions themselves (the demo tests cross-check the same
  // numbers against test/topup.test.ts's self-loop shape and
  // test/fundTotalCentsComparison.test.ts's corroboration shape):
  //   FUND 10630 (seq 1, CREATED -> FUNDED) +
  //   FUND 2000 (seq 2, FUNDED -> FUNDED, the top-up edge)
  //   -> depositAmountFromHistory = 12630
  //   calculateDeposit on DEMO_TOPUP_FEE_INPUTS -> deposit 12630
  //   (so the report's FUND-total check corroborates, cent-exact)
  //   settleRelease(gross 12630, 500 bps) ->
  //     proFee round2(12630 × 500 / 10000) = 631.5,
  //     net round2(12630 − 631.5 − 0) = 11998.5
  //   released report party nets: sponsor −12630 (outflow 12630) /
  //     creator +11998.5 (inflow net) / platform +631.5 (inflow
  //     proFee) / referrer 0 — inflows 12630, outflows 12630,
  //     the four nets summing to zero (conservation)
  // All dispatches carry fixed `at` literals — no wall clock, no
  // randomness, no network.
  const topupFees = calculateDeposit(DEMO_TOPUP_FEE_INPUTS);
  if (topupFees.deposit !== DEMO_TOPUP_DEPOSIT) {
    throw new Error(
      "demo fixture broken: top-up fee inputs do not yield the pinned deposit 12630",
    );
  }
  const topupEscrow = new Escrow(DEMO_TOPUP_ESCROW_ID);
  const topupSteps: Array<{
    event: EscrowEvent;
    actor: string;
    note: string;
    at: string;
    amount?: number;
    evidence?: string;
  }> = [
    {
      event: "FUND",
      actor: "sponsor",
      note: "Deposit locked — first instalment",
      at: DEMO_TOPUP_FIRST_FUND_AT,
      amount: DEMO_TOPUP_FIRST_FUND_AMOUNT,
    },
    {
      event: "FUND",
      actor: "sponsor",
      note: "Staged top-up — second instalment",
      at: DEMO_TOPUP_SECOND_FUND_AT,
      amount: DEMO_TOPUP_SECOND_FUND_AMOUNT,
    },
    {
      event: "SUBMIT_MILESTONE",
      actor: "creator",
      note: "Deliverable URLs + IPFS metadata hash",
      at: DEMO_TOPUP_SUBMIT_AT,
    },
    {
      event: "VERIFY_PASS",
      actor: "oracle",
      note: "KPIs validated by oracle",
      at: DEMO_TOPUP_VERIFY_AT,
      evidence: DEMO_TOPUP_VERIFY_EVIDENCE,
    },
    {
      event: "RELEASE",
      actor: "system",
      note: "Verification passed — release funds",
      at: DEMO_TOPUP_RELEASE_AT,
    },
  ];
  for (const { event, actor, note, at, amount, evidence } of topupSteps) {
    topupEscrow.dispatch(event, note, amount, {
      actor,
      at,
      ...(evidence !== undefined ? { evidence } : {}),
    });
  }
  if (topupEscrow.state !== "RELEASED" || topupEscrow.history.length !== 5) {
    throw new Error(
      "demo fixture broken: top-up escrow did not reach RELEASED with 5 audit entries",
    );
  }
  const [topupFundOne, topupFundTwo] = topupEscrow.history;
  if (topupFundOne === undefined || topupFundTwo === undefined) {
    throw new Error(
      "demo fixture broken: top-up escrow history does not carry the two pinned FUND entries",
    );
  }
  if (
    topupFundOne.event !== "FUND" ||
    topupFundOne.from !== "CREATED" ||
    topupFundOne.to !== "FUNDED" ||
    topupFundOne.amount !== DEMO_TOPUP_FIRST_FUND_AMOUNT ||
    topupFundTwo.event !== "FUND" ||
    topupFundTwo.from !== "FUNDED" ||
    topupFundTwo.to !== "FUNDED" ||
    topupFundTwo.amount !== DEMO_TOPUP_SECOND_FUND_AMOUNT
  ) {
    throw new Error(
      "demo fixture broken: top-up FUND audit entries do not pin the staged shape (10630 then 2000 on the FUNDED self-loop)",
    );
  }
  const topupTracedDeposit = depositAmountFromHistory(topupEscrow.history);
  if (topupTracedDeposit !== DEMO_TOPUP_DEPOSIT) {
    throw new Error(
      "demo fixture broken: depositAmountFromHistory on the top-up history is not the pinned 12630",
    );
  }
  const topupSettlement = settleRelease({
    gross: topupTracedDeposit,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  if (
    topupSettlement.gross !== DEMO_TOPUP_DEPOSIT ||
    topupSettlement.proFee !== DEMO_TOPUP_PRO_FEE ||
    topupSettlement.referralCredits !== 0 ||
    topupSettlement.net !== DEMO_TOPUP_NET ||
    topupSettlement.net + topupSettlement.proFee + topupSettlement.referralCredits !==
      DEMO_TOPUP_DEPOSIT
  ) {
    throw new Error(
      "demo fixture broken: settleRelease on the staged deposit does not pin proFee 631.5 / net 11998.5 with conservation",
    );
  }
  const topupReport = buildSettlementReport({
    escrowId: topupEscrow.id,
    history: topupEscrow.history,
    finalState: topupEscrow.state,
    deposit: topupFees,
    settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
  });
  const topupByParty = Object.fromEntries(
    topupReport.parties.map((p) => [p.party, p.net]),
  );
  if (
    topupReport.outcome !== "released" ||
    topupReport.balanced !== true ||
    topupByParty.sponsor !== -DEMO_TOPUP_DEPOSIT ||
    topupByParty.creator !== DEMO_TOPUP_NET ||
    topupByParty.platform !== DEMO_TOPUP_PRO_FEE ||
    topupByParty.referrer !== 0 ||
    topupReport.totalInflow !== DEMO_TOPUP_DEPOSIT ||
    topupReport.totalOutflow !== DEMO_TOPUP_DEPOSIT
  ) {
    throw new Error(
      "demo fixture broken: top-up released report party nets do not pin sponsor -12630 / creator 11998.5 / platform 631.5 / referrer 0 with conservation",
    );
  }
  lines.push(
    "",
    "Staged top-up (a separate escrow, funded in two instalments — the main chain untouched):",
    `  escrow ${topupEscrow.id}: FUND ${DEMO_TOPUP_FIRST_FUND_AMOUNT} (seq 1, CREATED -> FUNDED) + FUND ${DEMO_TOPUP_SECOND_FUND_AMOUNT} (seq 2, FUNDED -> FUNDED, the top-up self-loop) — two FUND audit entries in one trail`,
    `  depositAmountFromHistory -> ${topupTracedDeposit} (the sum of every FUND amount; the report corroborates against the caller's deposit ${topupFees.deposit} at cent precision)`,
    `  then SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE: final state ${topupEscrow.state} (${topupEscrow.history.length} audit entries)`,
    `  settleRelease(gross ${topupSettlement.gross}, proFeeBps ${DEMO_PRO_FEE_BPS}, referralCredits ${topupSettlement.referralCredits}) -> net ${topupSettlement.net}, proFee ${topupSettlement.proFee}`,
    `  conservation: net ${topupSettlement.net} + proFee ${topupSettlement.proFee} + referralCredits ${topupSettlement.referralCredits} = ${topupSettlement.net + topupSettlement.proFee + topupSettlement.referralCredits} — equals gross ${topupSettlement.gross} (every part of the staged deposit is accounted for)`,
    `  released report party nets: sponsor ${topupByParty.sponsor} / creator ${topupByParty.creator} / platform ${topupByParty.platform} / referrer ${topupByParty.referrer} — inflows ${topupReport.totalInflow}, outflows ${topupReport.totalOutflow}, balanced ${topupReport.balanced}`,
  );

  // --- Audit history NDJSON round-trip: historyToNdjson /
  // historyFromNdjson (closing) ---
  // The audit history printed at the top of the demo lives in
  // memory; shipping it to disk, appending it line by line, or
  // feeding it to a reconciliation pipeline is the NDJSON
  // transport's job — one canonical JSON entry per line, line
  // order = seq order, every line `\n`-terminated. Hand-pinned
  // expectations — written out here from the main escrow's fixed
  // steps above, never derived by calling the NDJSON functions
  // themselves (the demo tests cross-check them against independent
  // calls and against test/ndjson.test.ts's pinned behaviour):
  //   4 entries -> 4 lines; seq 1 (FUND, CREATED -> FUNDED),
  //   2 (SUBMIT_MILESTONE), 3 (VERIFY_PASS), 4 (RELEASE, -> RELEASED)
  // The round-trip is asserted HERE, outside the printing: entry
  // count, seq continuity, from/to chain continuity, the final
  // entry's state, and verbatim equality with the original history
  // — a mismatch throws instead of printing a false verdict. Pure:
  // no dispatch, no network, no randomness, no wall clock.
  const historyNdjson = historyToNdjson(escrow.history);
  const historyNdjsonRoundTripped = historyFromNdjson(historyNdjson);
  const historyNdjsonLines = historyNdjson.replace(/\n$/, "").split("\n");
  const historyNdjsonLineCount = historyNdjsonLines.length;
  const historyNdjsonFirstLine = historyNdjsonLines[0]!;
  if (historyNdjsonRoundTripped.length !== escrow.history.length) {
    throw new Error("demo fixture broken: NDJSON round-trip entry count differs");
  }
  for (const [i, entry] of historyNdjsonRoundTripped.entries()) {
    if (entry.seq !== i + 1) {
      throw new Error("demo fixture broken: NDJSON round-trip seq chain is not continuous");
    }
    if (i > 0 && entry.from !== historyNdjsonRoundTripped[i - 1]!.to) {
      throw new Error("demo fixture broken: NDJSON round-trip from/to chain is not continuous");
    }
  }
  const ndjsonLastEntry =
    historyNdjsonRoundTripped[historyNdjsonRoundTripped.length - 1];
  if (ndjsonLastEntry === undefined) {
    throw new Error(
      "demo fixture broken: NDJSON round-trip produced no entries",
    );
  }
  if (ndjsonLastEntry.to !== escrow.state) {
    throw new Error("demo fixture broken: NDJSON round-trip final state differs");
  }
  if (
    JSON.stringify(historyNdjsonRoundTripped) !==
    JSON.stringify([...escrow.history])
  ) {
    throw new Error("demo fixture broken: NDJSON round-trip entries differ from the original history");
  }
  if (historyToNdjson(historyNdjsonRoundTripped) !== historyNdjson) {
    throw new Error("demo fixture broken: NDJSON re-export differs from the original export");
  }
  lines.push(
    "",
    "Audit history NDJSON round-trip (historyToNdjson / historyFromNdjson on the main escrow history):",
    `  main escrow ${escrow.id}: historyToNdjson -> ${historyNdjsonLineCount} lines (one JSON entry per line, seq order, every line terminated)`,
    `  first line: ${historyNdjsonFirstLine}`,
    `  historyFromNdjson -> ${historyNdjsonRoundTripped.length} entries — round-trip identical: seq chain 1 -> ${ndjsonLastEntry.seq} continuous, final entry lands in ${ndjsonLastEntry.to}, every entry matches the original history verbatim`,
    `  re-export: historyToNdjson(round-tripped entries) reproduces the NDJSON text byte-for-byte`,
  );

  // --- Overdue judgement: isOverdue at three fixed instants (closing) ---
  // Every watchdog section above reaches the deadline axis only
  // through the batch helpers (`expiredEscrows` /
  // `expireOverdueEscrows`), so a reader never sees the single-
  // escrow boolean those helpers are built on — yet that boolean
  // is the SLA question every escrow row answers before any
  // EXPIRE / refund decision: "is this one escrow past its
  // deadline right now?" A further funded escrow with a fixed
  // deadline is judged at three fixed instants. Hand-pinned
  // expectations — written out in the fixture comment above from
  // src/stateMachine.ts (`now >= deadline` for a non-terminal
  // escrow with a deadline), never derived by calling isOverdue
  // itself (test/deadline.test.ts pins the same boundary case
  // independently — now exactly at the deadline is true):
  //   before (2026-03-09) -> false
  //   at deadline (2026-03-10) -> true
  //   after (2026-03-11) -> true
  // The three verdicts are asserted HERE, outside the printing —
  // a mismatch throws instead of printing a false verdict. Pure:
  // isOverdue reads the escrow and never dispatches, so the
  // escrow stays FUNDED with its one FUND entry; no network, no
  // randomness, no wall clock (every `now` is a fixed constant).
  const overdueCheckEscrow = new Escrow(DEMO_OVERDUE_CHECK_ESCROW_ID);
  overdueCheckEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_OVERDUE_CHECK_FUND_AT,
  });
  overdueCheckEscrow.setDeadline(DEMO_OVERDUE_CHECK_DEADLINE);
  const overdueCheckAts = [
    DEMO_OVERDUE_CHECK_BEFORE_AT,
    DEMO_OVERDUE_CHECK_AT_DEADLINE,
    DEMO_OVERDUE_CHECK_AFTER_AT,
  ] as const;
  const overdueChecks = overdueCheckAts.map((at) => ({
    at,
    overdue: isOverdue(overdueCheckEscrow, new Date(at)),
  }));
  const overdueExpected: readonly boolean[] = [false, true, true];
  for (const [i, check] of overdueChecks.entries()) {
    if (check.overdue !== overdueExpected[i]) {
      throw new Error(
        `demo fixture broken: isOverdue at ${check.at} is ${check.overdue}, expected ${overdueExpected[i]}`,
      );
    }
  }
  if (
    overdueCheckEscrow.state !== "FUNDED" ||
    overdueCheckEscrow.history.length !== 1
  ) {
    throw new Error(
      "demo fixture broken: isOverdue mutated the escrow it judged",
    );
  }
  lines.push(
    "",
    "Overdue judgement (isOverdue on a funded escrow at three fixed instants):",
    `  escrow ${overdueCheckEscrow.id}: state ${overdueCheckEscrow.state}, deadline ${overdueCheckEscrow.getDeadline()} — isOverdue is advisory only (it reads the escrow, dispatches nothing)`,
    `  before deadline (${overdueChecks[0]!.at}): isOverdue -> ${overdueChecks[0]!.overdue}`,
    `  at deadline (${overdueChecks[1]!.at}): isOverdue -> ${overdueChecks[1]!.overdue} (boundary: now >= deadline counts as overdue)`,
    `  after deadline (${overdueChecks[2]!.at}): isOverdue -> ${overdueChecks[2]!.overdue}`,
    `  escrow unchanged after the three judgements: still ${overdueCheckEscrow.state} (${overdueCheckEscrow.history.length} history entry) — a watchdog dispatches EXPIRE explicitly`,
  );

  // --- State diagram generation: stateDiagram ---
  // Every section above walks the transition table one dispatch
  // at a time, so a reader never sees the table rendered the way
  // the README presents it — `stateDiagram()` generates the
  // Mermaid stateDiagram-v2 block from transitionTable() (the
  // single source of truth), the exact block the README embeds
  // verbatim and test/diagram.test.ts guards against drift.
  // The demo prints a summary, not the 24-line block: the line
  // total and edge count plus the first, second, initial,
  // first-edge, last-edge, terminal, and last lines.
  // Hand-pinned expectations — written out here from
  // TRANSITIONS in src/stateMachine.ts, never derived by calling
  // stateDiagram itself (the demo tests cross-check the full
  // generated block line by line as well, and bench's
  // stateDiagram fixture pins the same shape independently):
  //   26 lines in total, 19 of them edge lines
  //   line 1:  ```mermaid (the opening fence)
  //   line 2:  stateDiagram-v2
  //   line 3:      [*] --> CREATED (the initial transition)
  //   line 4:      CREATED --> FUNDED : FUND (the first edge)
  //   line 22:     DISPUTED --> RELEASED : ARBITRATE_SPLIT (last edge)
  //   lines 23-25: RELEASED / REFUNDED / EXPIRED --> [*] (terminals)
  //   line 26: ``` (the closing fence)
  // The edge-line count must equal the transition table's edge
  // count — the same 19 the committed snapshot pins — and the
  // segment asserts that here, outside the printed summary: a
  // diagram whose shape broke would fail the demo itself, not
  // just a test. The segment is pure: no escrow instance, no
  // dispatch, no network, no randomness, no wall clock.
  const stateDiagramText = stateDiagram();
  const stateDiagramLines = stateDiagramText.split("\n");
  const stateDiagramEdgeLines = stateDiagramLines.slice(3, -4);
  const stateDiagramEdgeCount = stateDiagramEdgeLines.length;
  const stateDiagramTerminalLines = stateDiagramLines.slice(-4, -1);
  if (
    stateDiagramLines.length !== 26 ||
    stateDiagramLines[0] !== "```mermaid" ||
    stateDiagramLines[1] !== "stateDiagram-v2" ||
    stateDiagramLines[2] !== "    [*] --> CREATED" ||
    stateDiagramEdgeCount !== transitionTable().length ||
    stateDiagramEdgeLines[0] !== "    CREATED --> FUNDED : FUND" ||
    stateDiagramEdgeLines[stateDiagramEdgeLines.length - 1] !==
      "    DISPUTED --> RELEASED : ARBITRATE_SPLIT" ||
    stateDiagramTerminalLines.join("\n") !==
      "    RELEASED --> [*]\n    REFUNDED --> [*]\n    EXPIRED --> [*]" ||
    stateDiagramLines[stateDiagramLines.length - 1] !== "```"
  ) {
    throw new Error(
      "demo fixture broken: stateDiagram() output does not have the pinned shape (26 lines, mermaid fence, stateDiagram-v2 header, CREATED start, one edge line per transition-table edge, RELEASED/REFUNDED/EXPIRED terminals, closing fence)",
    );
  }
  lines.push(
    "",
    "State diagram generation (stateDiagram from the transition table):",
    `  stateDiagram(): ${stateDiagramLines.length} lines, ${stateDiagramEdgeCount} edges (generated from transitionTable() — the Mermaid block the README embeds verbatim)`,
    `  first line: ${stateDiagramLines[0]}`,
    `  second line: ${stateDiagramLines[1]}`,
    `  initial transition (line 3): ${stateDiagramLines[2].trim()}`,
    `  first edge (line 4): ${stateDiagramEdgeLines[0].trim()}`,
    `  last edge (line 22): ${stateDiagramEdgeLines.at(-1)!.trim()}`,
    `  terminal lines (lines 23-25): ${stateDiagramTerminalLines.map((line) => line.trim()).join(", ")}`,
    `  last line: ${stateDiagramLines.at(-1)}`,
  );

  // --- README diagram sync check: readmeDiagramInSync ---
  // The segment above generates the diagram block; this one
  // reports the conclusion the whole docs-drift guard exists
  // for — `readmeDiagramInSync()` (imported directly from
  // src/diagram.ts, as the benchmark does — it is not
  // re-exported from the package entry) reads this repo's
  // README.md and returns true iff it embeds the exact
  // generated block. Hand-pinned expectation — written out
  // here from the state the test suite pins, never derived
  // by calling readmeDiagramInSync itself:
  //   - the return value is exactly true: test/diagram.test.ts
  //     asserts the README embeds the exact generated diagram
  //     and runs the CLI `--check` form of this same function
  //     requiring the in-sync outcome. A drifted README would
  //     fail the test suite before it could fail here, so true
  //     is the only expectation consistent with a green suite.
  // The segment asserts that here, outside the printed
  // verdict: a drifted README would fail the demo itself, not
  // just a test, and the failure message says how to repair
  // the drift. The only file read is this repo's README.md;
  // no network, no randomness, no wall clock.
  const readmeDiagramInSyncValue = readmeDiagramInSync();
  if (readmeDiagramInSyncValue !== true) {
    throw new Error(
      "demo fixture broken: readmeDiagramInSync() returned false — README.md diagram drifted from stateDiagram(); regenerate with `npm run diagram` and paste the generated block into README.md",
    );
  }
  lines.push(
    "",
    "README diagram sync check (readmeDiagramInSync on this repo's README):",
    `  readmeDiagramInSync(): ${readmeDiagramInSyncValue} (README.md embeds the exact stateDiagram() block generated above — no diagram drift)`,
    "  checked file: README.md (this repo only — the sole file read by the check; no network, no wall clock)",
    "  if drifted: run `npm run diagram`, paste the generated block into README.md, and re-run — the demo fails here until the README matches the code again",
    "  CLI equivalent: node dist/src/diagram.js --check (exit 0 in sync, exit 1 on drift — the same check test/diagram.test.ts runs)",
  );

  // --- Standalone history parsing: parseEscrowHistory (closing) ---
  // Every segment above either drives an Escrow or reads its
  // history back through one (the NDJSON segment's
  // historyFromNdjson feeds a transport parser; fromHistory /
  // fromJSON rebuild an instance). A recovery or reconciliation
  // tool often holds only a bare history value — JSON text from
  // a log shipper or another store — and needs it validated on
  // its own, with no Escrow instance at all, before anything
  // rebuilds from it. That is `parseEscrowHistory(history)`: the
  // exact parseEscrowSnapshot validation (seq from 1 with no
  // gaps, from/to chain continuous from CREATED, every edge
  // legal, canonical non-decreasing timestamps, amount only on
  // FUND, evidence only on VERIFY_PASS, unknown fields rejected,
  // and a fully chained history's hash chain re-verified),
  // returning sanitized detached copies in canonical field
  // order. The corpus here is the main escrow's own history,
  // serialized with JSON.stringify and parsed back from plain
  // JSON values (no network, no randomness, no wall clock).
  // Hand-pinned expectations — written out in the fixture
  // comment above from src/stateMachine.ts, never derived by
  // calling parseEscrowHistory itself (test/historyParserFuzz
  // pins the same parser independently):
  //   4 entries -> seq 1 FUND / 2 SUBMIT_MILESTONE /
  //   3 VERIFY_PASS / 4 RELEASE, final entry lands in RELEASED,
  //   every entry identical to the original history verbatim
  // The success parse is asserted HERE, outside the printing.
  // The tamper check then runs on a detached copy whose middle
  // entry (seq 2) carries a rewritten note: structurally
  // well-formed, but its stored hash no longer recomputes from
  // the altered canonical content, so the parse must throw
  // DEMO_PARSED_HISTORY_TAMPER_ERROR exactly — and the escrow's
  // own history (original note intact) still parses afterwards.
  const parsedHistoryEntries = parseEscrowHistory(
    JSON.parse(JSON.stringify(escrow.history)) as unknown,
  );
  if (
    parsedHistoryEntries.length !== escrow.history.length ||
    JSON.stringify(parsedHistoryEntries) !==
      JSON.stringify([...escrow.history])
  ) {
    throw new Error(
      "demo fixture broken: parseEscrowHistory round-trip entries differ from the original history",
    );
  }
  const parsedHistoryLast = parsedHistoryEntries.at(-1)!;
  if (
    parsedHistoryLast.seq !== 4 ||
    parsedHistoryLast.event !== "RELEASE" ||
    parsedHistoryLast.to !== escrow.state
  ) {
    throw new Error(
      "demo fixture broken: parseEscrowHistory final entry does not land in the main escrow state",
    );
  }
  const tamperedParsedHistory = (
    JSON.parse(JSON.stringify(escrow.history)) as Array<
      Record<string, unknown>
    >
  ).map((entry) => ({ ...entry }));
  const tamperedParsedEntry = tamperedParsedHistory.find(
    (entry) => entry.seq === DEMO_PARSED_HISTORY_TAMPERED_SEQ,
  );
  if (tamperedParsedEntry === undefined) {
    throw new Error(
      "demo fixture broken: serialized history has no entry at the tamper seq",
    );
  }
  tamperedParsedEntry.note = DEMO_PARSED_HISTORY_TAMPERED_NOTE;
  let parsedHistoryTamperError = "";
  try {
    parseEscrowHistory(tamperedParsedHistory);
  } catch (err) {
    parsedHistoryTamperError =
      err instanceof Error ? err.message : String(err);
  }
  if (parsedHistoryTamperError !== DEMO_PARSED_HISTORY_TAMPER_ERROR) {
    throw new Error(
      `demo fixture broken: tampered history parse error is ${JSON.stringify(parsedHistoryTamperError)}, expected ${JSON.stringify(DEMO_PARSED_HISTORY_TAMPER_ERROR)}`,
    );
  }
  if (
    parseEscrowHistory(
      JSON.parse(JSON.stringify(escrow.history)) as unknown,
    ).length !== escrow.history.length ||
    escrow.history[DEMO_PARSED_HISTORY_TAMPERED_SEQ - 1]!.note ===
      DEMO_PARSED_HISTORY_TAMPERED_NOTE
  ) {
    throw new Error(
      "demo fixture broken: the tamper check touched the escrow's own history",
    );
  }
  lines.push(
    "",
    "Standalone history parsing (parseEscrowHistory on the main escrow history):",
    `  main escrow ${escrow.id}: history serialized to JSON, parsed standalone (no Escrow instance) -> ${parsedHistoryEntries.length} entries, final entry lands in ${parsedHistoryLast.to} (seq ${parsedHistoryLast.seq} ${parsedHistoryLast.event} ${parsedHistoryLast.from} -> ${parsedHistoryLast.to})`,
    `  parsed entries match the original history verbatim: every entry identical (seq chain 1 -> ${parsedHistoryLast.seq} continuous, hash chain re-verified)`,
    `  tampered copy: entry seq ${DEMO_PARSED_HISTORY_TAMPERED_SEQ} (SUBMIT_MILESTONE) note rewritten — parseEscrowHistory FAILED — ${parsedHistoryTamperError}`,
    `  original history after the tamper check: parseEscrowHistory still returns ${parsedHistoryEntries.length} entries (detached copy — the escrow's own history is untouched)`,
  );

  // --- Event-sourced rebuild: Escrow.fromHistory (closing) ---
  // Every segment above either drives an Escrow or reads its
  // history back through a parser (the closing segment above
  // validates the bare history on its own) — none of them shows
  // the event-sourcing payoff itself: rebuilding the escrow
  // from the audit log alone, with no snapshot envelope at all.
  // That is `Escrow.fromHistory(id, history)`: the history is
  // validated exactly as `parseEscrowHistory` validates it
  // (seq chain, legal edges, canonical timestamps, hash-chain
  // re-verification) and the final entry's `to` becomes the
  // rebuilt state. To make the rebuild trade-off visible, a
  // fixed advisory deadline is attached to the main escrow
  // first: the deadline lives only in the snapshot envelope,
  // never in the history, so it cannot come back.
  // Hand-pinned expectations — written out in the fixture
  // comment above from the `fromHistory` doc comment in
  // src/stateMachine.ts, never derived by calling fromHistory
  // itself (test/fromHistory.test.ts pins the same semantics
  // independently, including the honest-limits deadline case):
  //   rebuilt state RELEASED, 4 history entries identical to
  //   the original verbatim, rebuilt deadline undefined while
  //   the original keeps DEMO_REBUILT_DEADLINE
  // The rebuild is asserted HERE, outside the printing — a
  // mismatch throws instead of printing a false verdict. Pure:
  // the rebuild only reads the history (setDeadline is the
  // advisory setter, it appends no history entry), no network,
  // no randomness, no wall clock.
  escrow.setDeadline(DEMO_REBUILT_DEADLINE);
  const historyRebuiltEscrow = Escrow.fromHistory(escrow.id, escrow.history);
  const historyRebuiltDeadline = historyRebuiltEscrow.getDeadline();
  if (
    historyRebuiltEscrow.id !== escrow.id ||
    historyRebuiltEscrow.state !== "RELEASED" ||
    historyRebuiltEscrow.state !== escrow.state
  ) {
    throw new Error(
      "demo fixture broken: Escrow.fromHistory rebuild does not land in the main escrow state",
    );
  }
  if (
    historyRebuiltEscrow.history.length !== escrow.history.length ||
    JSON.stringify(historyRebuiltEscrow.history) !==
      JSON.stringify([...escrow.history])
  ) {
    throw new Error(
      "demo fixture broken: Escrow.fromHistory rebuilt history differs from the original history",
    );
  }
  if (
    historyRebuiltDeadline !== undefined ||
    escrow.getDeadline() !== DEMO_REBUILT_DEADLINE
  ) {
    throw new Error(
      "demo fixture broken: Escrow.fromHistory restored a deadline a bare history cannot carry",
    );
  }
  lines.push(
    "",
    "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
    `  main escrow ${escrow.id}: Escrow.fromHistory(id, history) -> rebuilt escrow in state ${historyRebuiltEscrow.state} with ${historyRebuiltEscrow.history.length} history entries (history alone — no snapshot envelope)`,
    `  rebuilt history matches the original verbatim: every entry identical (seq chain 1 -> ${historyRebuiltEscrow.history.length} continuous, hash chain re-verified on rebuild)`,
    `  deadline NOT restored: main escrow deadline is ${DEMO_REBUILT_DEADLINE}, rebuilt escrow deadline is ${String(historyRebuiltDeadline)} — a bare history carries no deadline (nor the consumed idempotency keys); use fromJSON when those must survive`,
    `  original escrow after the rebuild: still ${escrow.state} with its deadline ${escrow.getDeadline()} intact (the rebuild reads the history and dispatches nothing)`,
  );

  // --- Snapshot round-trip: toJSON / fromJSON (closing) ---
  // The rebuild segment above shows what a bare history can
  // restore — and what it cannot: the deadline (and the
  // consumed idempotency-key set) live only in the snapshot
  // envelope, never in the history. This closing segment
  // shows that envelope itself: the persistence channel an
  // escrow actually lands in when a service stores it in a
  // document store and rehydrates it after a restart.
  // `toJSON()` exports v + id + state + history, plus the
  // deadline when one is set (the main escrow carries
  // DEMO_REBUILT_DEADLINE from the rebuild segment); the
  // consumed idempotency keys and the RBAC policy are
  // exported only when non-empty, and the main escrow has
  // neither, so neither field appears. The snapshot is
  // serialized with JSON.stringify (its UTF-8 byte count is
  // printed — the size a store would keep), parsed back
  // from plain JSON, and restored with `Escrow.fromJSON()`,
  // which re-validates the envelope strictly and
  // re-verifies the hash chain on the way in.
  // Hand-pinned expectations — written out in the fixture
  // comment above from src/stateMachine.ts, never derived
  // by calling toJSON itself (test/serialization.test.ts
  // and test/deadline.test.ts pin the same round-trip
  // independently):
  //   snapshot v 1, RELEASED, 4 entries, deadline
  //   DEMO_REBUILT_DEADLINE, serialized to exactly
  //   DEMO_SNAPSHOT_SERIALIZED_BYTES bytes; restored
  //   escrow RELEASED with the same 4 entries verbatim
  //   and the deadline restored
  // The round-trip is asserted HERE, outside the printing
  // — a mismatch throws instead of printing a false
  // verdict. Pure: toJSON only reads the escrow and
  // fromJSON only builds a new one; no dispatch, no
  // network, no randomness, no wall clock.
  const escrowSnapshot = escrow.toJSON();
  const snapshotJson = JSON.stringify(escrowSnapshot);
  const snapshotJsonBytes = Buffer.byteLength(snapshotJson, "utf8");
  const snapshotRestoredEscrow = Escrow.fromJSON(
    JSON.parse(snapshotJson) as unknown,
  );
  const snapshotRestoredDeadline = snapshotRestoredEscrow.getDeadline();
  if (
    escrowSnapshot.v !== 1 ||
    escrowSnapshot.id !== escrow.id ||
    escrowSnapshot.state !== "RELEASED" ||
    escrowSnapshot.history.length !== 4 ||
    escrowSnapshot.deadline !== DEMO_REBUILT_DEADLINE ||
    escrowSnapshot.idempotencyKeys !== undefined ||
    escrowSnapshot.rolePolicy !== undefined
  ) {
    throw new Error(
      "demo fixture broken: toJSON snapshot envelope does not have the pinned shape (v 1, main id, RELEASED, 4 entries, fixed deadline, no key/policy fields)",
    );
  }
  if (snapshotJsonBytes !== DEMO_SNAPSHOT_SERIALIZED_BYTES) {
    throw new Error(
      `demo fixture broken: serialized snapshot is ${snapshotJsonBytes} bytes, expected ${DEMO_SNAPSHOT_SERIALIZED_BYTES}`,
    );
  }
  if (
    snapshotRestoredEscrow.id !== escrow.id ||
    snapshotRestoredEscrow.state !== "RELEASED" ||
    snapshotRestoredEscrow.state !== escrow.state
  ) {
    throw new Error(
      "demo fixture broken: Escrow.fromJSON restored escrow does not land in the main escrow state",
    );
  }
  if (
    snapshotRestoredEscrow.history.length !== escrow.history.length ||
    JSON.stringify(snapshotRestoredEscrow.history) !==
      JSON.stringify([...escrow.history])
  ) {
    throw new Error(
      "demo fixture broken: Escrow.fromJSON restored history differs from the original history",
    );
  }
  if (
    snapshotRestoredDeadline !== DEMO_REBUILT_DEADLINE ||
    escrow.getDeadline() !== DEMO_REBUILT_DEADLINE ||
    escrow.state !== "RELEASED" ||
    escrow.history.length !== 4
  ) {
    throw new Error(
      "demo fixture broken: Escrow.fromJSON did not restore the deadline the snapshot envelope carries, or the original escrow changed",
    );
  }
  lines.push(
    "",
    "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
    `  main escrow ${escrow.id}: toJSON() -> snapshot v ${escrowSnapshot.v} (id + state + ${escrowSnapshot.history.length} history entries + deadline) serialized to ${snapshotJsonBytes} bytes — the persistence envelope a document store keeps`,
    `  Escrow.fromJSON(parsed snapshot) -> restored escrow in state ${snapshotRestoredEscrow.state} with ${snapshotRestoredEscrow.history.length} history entries — state and every entry identical to the original verbatim`,
    `  deadline restored: main escrow deadline is ${DEMO_REBUILT_DEADLINE}, restored escrow deadline is ${String(snapshotRestoredDeadline)} — the envelope carries the deadline (and the consumed idempotency keys) that a bare history cannot`,
    `  original escrow after the round-trip: still ${escrow.state} with its deadline ${escrow.getDeadline()} intact (the round-trip reads the escrow and dispatches nothing)`,
  );

  // --- Machine-readable transition table: transitionTableJson (closing) ---
  // The state-diagram segment above shows the transition
  // table rendered for humans (the Mermaid block the README
  // embeds), but a caller doing static validation or code
  // generation never parses a diagram — it consumes the same
  // table as data. That is `transitionTableJson()`: canonical
  // JSON (declaration order, 2-space indent, exactly one
  // trailing newline), byte-identical to the committed
  // snapshot test/__snapshots__/transitionTable.snapshot.json
  // that test/transitionSnapshot.test.ts guards against
  // drift. The demo prints the serialized byte count and the
  // edge total, not the 1,580-byte text itself.
  // Hand-pinned expectations — written out here from
  // TRANSITIONS in src/stateMachine.ts, never derived by
  // calling transitionTableJson itself (the transition
  // snapshot tests and bench's transitionTableJson fixture
  // pin the same shape independently):
  //   19 edges, 1,580 serialized bytes, first edge
  //   CREATED --FUND--> FUNDED, last edge
  //   DISPUTED --ARBITRATE_SPLIT--> RELEASED, every parsed
  //   edge carrying exactly the keys from/event/to in order
  // The parse-back is asserted HERE, outside the printing:
  // the triples parsed from the JSON must equal the
  // transitionTable() triples as a set and edge for edge in
  // order — a serialization whose shape broke would fail
  // the demo itself, not just a test. The segment is pure:
  // no escrow instance, no dispatch, no network, no
  // randomness, no wall clock.
  const transitionTableJsonText = transitionTableJson();
  const transitionTableJsonBytes = Buffer.byteLength(
    transitionTableJsonText,
    "utf8",
  );
  const transitionTableEdges = JSON.parse(
    transitionTableJsonText,
  ) as TransitionEdge[];
  const transitionTableEdgeCount = transitionTableEdges.length;
  const transitionTableExpected = transitionTable();
  const transitionTableTriple = (edge: TransitionEdge): string =>
    `${edge.from}:${edge.event}:${edge.to}`;
  const parsedTripleSet = new Set(
    transitionTableEdges.map(transitionTableTriple),
  );
  const expectedTripleSet = new Set(
    transitionTableExpected.map(transitionTableTriple),
  );
  if (
    transitionTableJsonBytes !== DEMO_TRANSITION_TABLE_JSON_BYTES ||
    !transitionTableJsonText.endsWith("]\n") ||
    transitionTableJsonText.endsWith("]\n\n") ||
    transitionTableEdgeCount !== DEMO_TRANSITION_TABLE_EDGE_COUNT ||
    transitionTableEdgeCount !== transitionTableExpected.length ||
    parsedTripleSet.size !== transitionTableEdgeCount ||
    parsedTripleSet.size !== expectedTripleSet.size ||
    [...expectedTripleSet].some((triple) => !parsedTripleSet.has(triple)) ||
    JSON.stringify(transitionTableEdges) !==
      JSON.stringify(transitionTableExpected) ||
    transitionTableEdges.some(
      (edge) =>
        JSON.stringify(Object.keys(edge)) !==
        JSON.stringify(["from", "event", "to"]),
    ) ||
    transitionTableTriple(transitionTableEdges[0]!) !==
      "CREATED:FUND:FUNDED" ||
    transitionTableTriple(transitionTableEdges.at(-1)!) !==
      "DISPUTED:ARBITRATE_SPLIT:RELEASED"
  ) {
    throw new Error(
      "demo fixture broken: transitionTableJson() output does not have the pinned shape (1,580 bytes, 19 edges matching transitionTable() edge for edge, pinned key order, first CREATED --FUND--> FUNDED, last DISPUTED --ARBITRATE_SPLIT--> RELEASED, exactly one trailing newline)",
    );
  }
  lines.push(
    "",
    "Machine-readable transition table (transitionTableJson from the transition table):",
    `  transitionTableJson(): ${transitionTableJsonBytes} bytes, ${transitionTableEdgeCount} edges (canonical JSON — the machine-readable form of the same table stateDiagram() renders for humans, byte-identical to the committed transition-table snapshot)`,
    `  parsed back: ${transitionTableEdges.length} edges, every (from, event, to) triple matches transitionTable() edge for edge`,
    `  first edge: ${transitionTableEdges[0]!.from} --${transitionTableEdges[0]!.event}--> ${transitionTableEdges[0]!.to}`,
    `  last edge: ${transitionTableEdges.at(-1)!.from} --${transitionTableEdges.at(-1)!.event}--> ${transitionTableEdges.at(-1)!.to}`,
  );

  // --- Money guard: assertNonNegativeMoney (closing) ---
  // Every amount entry point in the segments above — a
  // FUND dispatch, a maxDeposit cap, a settlement input —
  // funnels through one shared boundary check:
  // `assertNonNegativeMoney(name, value)` requires a
  // finite, non-negative number and throws
  // `${name} must be a finite non-negative number` on
  // anything else, so illegal money fails fast at the
  // boundary instead of silently poisoning downstream
  // accounting. The demo runs the guard directly, under
  // the name "amount", over the fixed legal corpus the
  // bench fixture also pins (0, a cent, the golden
  // deposit, a large amount with cents) and over a fixed
  // illegal pair (a negative amount and NaN).
  // Hand-pinned expectations — written from the
  // documented semantics in src/stateMachine.ts and
  // cross-checked against test/inputValidation.test.ts,
  // never derived by calling the guard itself: the legal
  // corpus passes without throwing, and each illegal
  // value throws exactly DEMO_MONEY_GUARD_ERROR. Both
  // sides are asserted HERE, outside the printing — a
  // guard that started accepting a negative amount, or
  // whose error wording drifted, would fail the demo
  // itself, not just a test. The segment is pure: no
  // escrow instance, no dispatch, no network, no
  // randomness, no wall clock.
  const moneyGuardLegalAmounts = DEMO_MONEY_GUARD_LEGAL_AMOUNTS;
  for (const value of moneyGuardLegalAmounts) {
    assertNonNegativeMoney("amount", value);
  }
  const moneyGuardRejections: Array<{ value: number; message: string }> = [];
  for (const value of DEMO_MONEY_GUARD_ILLEGAL_AMOUNTS) {
    let message: string | undefined;
    try {
      assertNonNegativeMoney("amount", value);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    if (message !== DEMO_MONEY_GUARD_ERROR) {
      throw new Error(
        "demo fixture broken: assertNonNegativeMoney did not reject an illegal amount with the pinned error (amount must be a finite non-negative number)",
      );
    }
    moneyGuardRejections.push({ value, message });
  }
  lines.push(
    "",
    "Money guard (assertNonNegativeMoney on the shared amount boundary):",
    `  accepted: ${moneyGuardLegalAmounts.join(", ")} — every legal amount passes without throwing (zero, a cent, the golden deposit, a large amount with cents)`,
    ...moneyGuardRejections.map(
      (rejection) =>
        `  rejected: ${String(rejection.value)} -> "${rejection.message}"`,
    ),
  );

  // --- Deposit cap (maxDeposit risk control, closing) ---
  // A separate risk control from the money guard above: the cap is a
  // per-instance constructor configuration, not a boundary shape
  // check. A branch escrow is constructed with maxDeposit 10000, so
  // a FUND that would push the running locked total (sum of all FUND
  // amounts, compared at cent precision per the library's money
  // model) above the cap throws and appends nothing — the rejected
  // attempt leaves zero history residue, mirroring the budget
  // exhaustion semantics of the dataquest lifecycle. All three
  // dispatches are asserted HERE, outside the printing, against the
  // hand-pinned fixtures above: a guard that silently passed an
  // over-cap FUND, or whose error wording drifted, would fail the
  // demo itself, not just a test. The segment is pure: no network,
  // no randomness, no wall clock (dispatch timestamps injected).
  const depositCapEscrow = new Escrow(DEMO_DEPOSIT_CAP_ESCROW_ID, {
    maxDeposit: DEMO_DEPOSIT_CAP_MAX,
  });
  depositCapEscrow.dispatch(
    "FUND",
    "Initial instalment",
    DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT,
    { actor: "sponsor", at: DEMO_DEPOSIT_CAP_FIRST_FUND_AT },
  );
  if (depositCapEscrow.state !== "FUNDED") {
    throw new Error(
      "demo fixture broken: deposit-cap escrow did not reach FUNDED after the initial FUND",
    );
  }
  // TypeScript narrows the `history` getter's length across checks, so
  // each assertion reads its own snapshot into a local.
  const depositCapAfterFirstLen = depositCapEscrow.history.length;
  if (depositCapAfterFirstLen !== 1) {
    throw new Error(
      "demo fixture broken: deposit-cap escrow history is not 1 entry after the initial FUND",
    );
  }
  const depositCapLockedAfterFirst = depositAmountFromHistory(
    depositCapEscrow.history,
  );
  if (depositCapLockedAfterFirst !== DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT) {
    throw new Error(
      "demo fixture broken: locked total is not 9000 after the initial FUND",
    );
  }
  // The over-cap attempt: 9000 locked + 2000 new funding would exceed
  // the 10000 cap. The error wording is pinned verbatim.
  let depositCapOverfundError: string | undefined;
  try {
    depositCapEscrow.dispatch(
      "FUND",
      "Second instalment",
      DEMO_DEPOSIT_CAP_OVERFUND_AMOUNT,
      { actor: "sponsor", at: DEMO_DEPOSIT_CAP_OVERFUND_AT },
    );
  } catch (err) {
    depositCapOverfundError =
      err instanceof Error ? err.message : String(err);
  }
  if (depositCapOverfundError !== DEMO_DEPOSIT_CAP_OVERFUND_ERROR) {
    throw new Error(
      `demo fixture broken: over-cap FUND did not throw the pinned deposit cap exceeded error (got ${JSON.stringify(
        depositCapOverfundError,
      )})`,
    );
  }
  // Zero residue: the rejected attempt appended nothing and changed
  // neither the state nor the locked total.
  const depositCapAfterRejectLen = depositCapEscrow.history.length;
  if (depositCapAfterRejectLen !== 1) {
    throw new Error(
      "demo fixture broken: rejected over-cap FUND left history residue",
    );
  }
  if (
    depositAmountFromHistory(depositCapEscrow.history) !==
    DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT
  ) {
    throw new Error(
      "demo fixture broken: locked total moved after the rejected over-cap FUND",
    );
  }
  // Boundary top-up: 9000 locked + 1000 = exactly the cap — cent
  // precision, so this passes.
  depositCapEscrow.dispatch(
    "FUND",
    "Boundary top-up",
    DEMO_DEPOSIT_CAP_TOPUP_AMOUNT,
    { actor: "sponsor", at: DEMO_DEPOSIT_CAP_TOPUP_AT },
  );
  const depositCapLockedTotal = depositAmountFromHistory(
    depositCapEscrow.history,
  );
  const depositCapAfterTopupLen = depositCapEscrow.history.length;
  if (depositCapEscrow.state !== "FUNDED" || depositCapAfterTopupLen !== 2) {
    throw new Error(
      "demo fixture broken: deposit-cap escrow did not reach FUNDED with 2 history entries after the boundary top-up",
    );
  }
  if (depositCapLockedTotal !== DEMO_DEPOSIT_CAP_LOCKED_TOTAL) {
    throw new Error(
      `demo fixture broken: locked total is not 10000 after the boundary top-up (got ${depositCapLockedTotal})`,
    );
  }
  lines.push(
    "",
    "Deposit cap (maxDeposit risk control):",
    `  cap: ${DEMO_DEPOSIT_CAP_MAX} — FUND ${DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT} accepted (locked ${DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT})`,
    `  rejected: FUND ${DEMO_DEPOSIT_CAP_OVERFUND_AMOUNT} -> "${depositCapOverfundError}" — history unchanged, locked still ${DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT}`,
    `  accepted: FUND ${DEMO_DEPOSIT_CAP_TOPUP_AMOUNT} -> locked ${depositCapLockedTotal} (exactly on cap passes, cent-precision comparison)`,
  );

  // --- State visit budget (maxVisitsByState risk control, closing) ---
  // The sister control to the deposit cap above: the cap bounds the
  // locked total, the budget bounds how many times the escrow may
  // ENTER a state. A branch escrow is constructed with
  // maxVisitsByState { FUNDED: 2 }, so the first FUND already spends
  // one visit (the budget counts total visits, not re-entries on top
  // of the first visit — the initial state's visit is counted, see
  // test/stateVisitBudget.test.ts), the first milestone round's
  // PARTIAL_RELEASE back to FUNDED spends the second, and the second
  // round's PARTIAL_RELEASE is refused with the pinned error and
  // appends nothing — the refused attempt leaves zero history
  // residue and moves neither the state nor the locked total,
  // mirroring the deposit cap's exhaustion semantics. A control
  // escrow with no budget runs the same three milestone rounds and
  // every one passes: the library default is unlimited, so the cap
  // above is a demo policy choice, not a built-in limit. All
  // dispatches are asserted HERE, outside the printing, against the
  // hand-pinned fixtures above: a guard that silently passed a third
  // FUNDED entry, or whose error wording drifted, would fail the demo
  // itself, not just a test. The segment is pure: no network, no
  // randomness, no wall clock (dispatch timestamps injected).
  const visitBudgetEscrow = new Escrow(DEMO_VISIT_BUDGET_ESCROW_ID, {
    maxVisitsByState: { FUNDED: DEMO_VISIT_BUDGET_CAP },
  });
  lines.push(
    "",
    "State visit budget (maxVisitsByState caps re-entries into a state — the budget counts total visits, not re-entries):",
  );
  lines.push(`Escrow ${visitBudgetEscrow.id}: ${visitBudgetEscrow.state}`);
  for (const [event, note, amount, at, actor] of [
    [
      "FUND",
      "Initial funding",
      DEMO_VISIT_BUDGET_FUND_AMOUNT,
      DEMO_VISIT_BUDGET_FUND_AT,
      "sponsor",
    ],
    [
      "SUBMIT_MILESTONE",
      "First milestone",
      undefined,
      DEMO_VISIT_BUDGET_FIRST_SUBMIT_AT,
      "creator",
    ],
    [
      "PARTIAL_RELEASE",
      "First tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      DEMO_VISIT_BUDGET_FIRST_RELEASE_AT,
      "sponsor",
    ],
  ] as const) {
    const from = visitBudgetEscrow.state;
    const to = visitBudgetEscrow.dispatch(event, note, amount, {
      actor,
      at,
    });
    lines.push(`  ${event.padEnd(18)} ${from.padEnd(19)} -> ${to}  (${actor})`);
  }
  const visitBudgetVisits = visitBudgetEscrow.visitCount("FUNDED");
  if (visitBudgetVisits !== DEMO_VISIT_BUDGET_CAP) {
    throw new Error(
      `demo fixture broken: visit-budget escrow FUNDED visit count is not 2 of 2 after the first milestone round (got ${visitBudgetVisits})`,
    );
  }
  lines.push(
    `  FUNDED visits: 2 of 2 used (demo sets maxVisitsByState: { FUNDED: ${DEMO_VISIT_BUDGET_CAP} }; the first FUND spent 1, this milestone round spent the second)`,
  );
  // The second milestone round starts fine — MILESTONE_SUBMITTED is
  // unbudgeted — but the PARTIAL_RELEASE that would re-enter FUNDED
  // a third time is the dispatch the budget stops.
  const visitBudgetSecondSubmitFrom = visitBudgetEscrow.state;
  const visitBudgetSecondSubmitTo = visitBudgetEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Second milestone",
    undefined,
    { actor: "creator", at: DEMO_VISIT_BUDGET_SECOND_SUBMIT_AT },
  );
  lines.push(
    `  ${"SUBMIT_MILESTONE".padEnd(18)} ${visitBudgetSecondSubmitFrom.padEnd(19)} -> ${visitBudgetSecondSubmitTo}  (creator)`,
  );
  let visitBudgetError = "";
  let visitBudgetRejected = false;
  try {
    visitBudgetEscrow.dispatch(
      "PARTIAL_RELEASE",
      "Second tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      { actor: "sponsor", at: DEMO_VISIT_BUDGET_SECOND_RELEASE_AT },
    );
  } catch (err) {
    visitBudgetRejected = true;
    visitBudgetError = err instanceof Error ? err.message : String(err);
  }
  if (!visitBudgetRejected) {
    throw new Error(
      "demo fixture broken: second round PARTIAL_RELEASE past the visit budget was expected to throw",
    );
  }
  if (visitBudgetError !== DEMO_VISIT_BUDGET_ERROR) {
    throw new Error(
      `demo fixture broken: second round PARTIAL_RELEASE rejected with unexpected message: ${visitBudgetError}`,
    );
  }
  const visitBudgetStateAfterReject = visitBudgetEscrow.state;
  const visitBudgetHistoryLengthAfterReject =
    visitBudgetEscrow.history.length;
  const visitBudgetLockedAfterReject =
    depositAmountFromHistory(visitBudgetEscrow.history) -
    releasedAmountFromHistory(visitBudgetEscrow.history);
  if (
    visitBudgetStateAfterReject !== "MILESTONE_SUBMITTED" ||
    visitBudgetHistoryLengthAfterReject !== 4 ||
    visitBudgetLockedAfterReject !== DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS
  ) {
    throw new Error(
      `demo fixture broken: visit-budget rejection left the escrow at ${visitBudgetStateAfterReject} with ${visitBudgetHistoryLengthAfterReject} history entries and locked ${visitBudgetLockedAfterReject} (expected MILESTONE_SUBMITTED, 4, 9900)`,
    );
  }
  lines.push(
    `  second round PARTIAL_RELEASE -> rejected: "${visitBudgetError}"; state after rejection: ${visitBudgetStateAfterReject}, history entries: ${visitBudgetHistoryLengthAfterReject}, locked: ${visitBudgetLockedAfterReject} (nothing was appended — the gate is fail-fast, checked before the audit entry is written)`,
  );
  // The same three milestone rounds without a budget all pass: the
  // library default is unlimited, so the cap above is a demo policy
  // choice, not a built-in limit.
  const visitBudgetDefaultEscrow = new Escrow(
    DEMO_VISIT_BUDGET_DEFAULT_ESCROW_ID,
  );
  lines.push(
    `Escrow ${visitBudgetDefaultEscrow.id}: ${visitBudgetDefaultEscrow.state}`,
  );
  for (const [event, note, amount, at, actor] of [
    [
      "FUND",
      "Initial funding",
      DEMO_VISIT_BUDGET_FUND_AMOUNT,
      DEMO_VISIT_BUDGET_DEFAULT_FUND_AT,
      "sponsor",
    ],
    [
      "SUBMIT_MILESTONE",
      "First milestone",
      undefined,
      DEMO_VISIT_BUDGET_FIRST_SUBMIT_AT,
      "creator",
    ],
    [
      "PARTIAL_RELEASE",
      "First tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      DEMO_VISIT_BUDGET_FIRST_RELEASE_AT,
      "sponsor",
    ],
    [
      "SUBMIT_MILESTONE",
      "Second milestone",
      undefined,
      DEMO_VISIT_BUDGET_SECOND_SUBMIT_AT,
      "creator",
    ],
    [
      "PARTIAL_RELEASE",
      "Second tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      DEMO_VISIT_BUDGET_SECOND_RELEASE_AT,
      "sponsor",
    ],
    [
      "SUBMIT_MILESTONE",
      "Third milestone",
      undefined,
      DEMO_VISIT_BUDGET_DEFAULT_THIRD_SUBMIT_AT,
      "creator",
    ],
    [
      "PARTIAL_RELEASE",
      "Third tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      DEMO_VISIT_BUDGET_DEFAULT_THIRD_RELEASE_AT,
      "sponsor",
    ],
  ] as const) {
    const from = visitBudgetDefaultEscrow.state;
    const to = visitBudgetDefaultEscrow.dispatch(event, note, amount, {
      actor,
      at,
    });
    lines.push(`  ${event.padEnd(18)} ${from.padEnd(19)} -> ${to}  (${actor})`);
  }
  const visitBudgetDefaultVisits =
    visitBudgetDefaultEscrow.visitCount("FUNDED");
  const visitBudgetDefaultLockedTotal =
    depositAmountFromHistory(visitBudgetDefaultEscrow.history) -
    releasedAmountFromHistory(visitBudgetDefaultEscrow.history);
  const visitBudgetDefaultHistoryLength =
    visitBudgetDefaultEscrow.history.length;
  if (
    visitBudgetDefaultEscrow.state !== "FUNDED" ||
    visitBudgetDefaultVisits !== DEMO_VISIT_BUDGET_DEFAULT_VISITS ||
    visitBudgetDefaultLockedTotal !==
      DEMO_VISIT_BUDGET_DEFAULT_LOCKED_TOTAL ||
    visitBudgetDefaultHistoryLength !==
      DEMO_VISIT_BUDGET_DEFAULT_HISTORY_LENGTH
  ) {
    throw new Error(
      `demo fixture broken: default (unbudgeted) escrow ended at ${visitBudgetDefaultEscrow.state} with ${visitBudgetDefaultVisits} FUNDED visits, locked ${visitBudgetDefaultLockedTotal}, ${visitBudgetDefaultHistoryLength} history entries (expected FUNDED, 4, 9700, 7)`,
    );
  }
  lines.push(
    `  default escrow ${visitBudgetDefaultEscrow.id} (no maxVisitsByState — the library default is unlimited): 3 milestone rounds all pass, state ${visitBudgetDefaultEscrow.state}, FUNDED visits: ${visitBudgetDefaultVisits}, history entries: ${visitBudgetDefaultHistoryLength}, locked: ${visitBudgetDefaultLockedTotal}`,
  );

  // --- Remaining visit budget (remainingVisits(state), the read ---
  // side of the visit budget) ---
  // A watchdog or budget dashboard reads the remaining budget
  // BEFORE dispatching, instead of discovering the refusal
  // afterwards: `remainingVisits(state)` is derived from the same
  // history-derived count the visit-budget check reads, so used +
  // remaining always equals the budget and 0 means the next entry
  // into that state is refused with the error naming the same
  // numbers. A fresh branch escrow carries the same pinned budget
  // as the segment above (maxVisitsByState { FUNDED: 2 }) and is
  // driven through the same two milestone rounds, with the
  // remaining value read and cross-checked at each step; the
  // unbudgeted states on the same escrow, and FUNDED on the
  // segment's control escrow, read Infinity — unlimited is not
  // uncounted, the used counts still step. All assertions live
  // HERE, outside the printing, against the hand-pinned fixtures
  // above: a remaining value that drifted from its visit count
  // would fail the demo itself, not just a test. The section is
  // pure: no network, no randomness, no wall clock (dispatch
  // timestamps injected).
  const remainingVisitsEscrow = new Escrow(DEMO_REMAINING_VISITS_ESCROW_ID, {
    maxVisitsByState: { FUNDED: DEMO_VISIT_BUDGET_CAP },
  });
  const remainingVisitsInitialFunded =
    remainingVisitsEscrow.remainingVisits("FUNDED");
  const remainingVisitsUnbudgetedCreated =
    remainingVisitsEscrow.remainingVisits("CREATED");
  const remainingVisitsUnbudgetedMilestoneSubmitted =
    remainingVisitsEscrow.remainingVisits("MILESTONE_SUBMITTED");
  if (
    remainingVisitsInitialFunded !== DEMO_VISIT_BUDGET_CAP ||
    remainingVisitsEscrow.visitCount("FUNDED") +
      remainingVisitsInitialFunded !==
      DEMO_VISIT_BUDGET_CAP ||
    remainingVisitsUnbudgetedCreated !== Infinity ||
    remainingVisitsUnbudgetedMilestoneSubmitted !== Infinity
  ) {
    throw new Error(
      `demo fixture broken: remaining-visits escrow starts at FUNDED remaining ${remainingVisitsInitialFunded} with ${remainingVisitsEscrow.visitCount("FUNDED")} visits, CREATED remaining ${remainingVisitsUnbudgetedCreated}, MILESTONE_SUBMITTED remaining ${remainingVisitsUnbudgetedMilestoneSubmitted} (expected 2 with 0 visits, Infinity, Infinity)`,
    );
  }
  lines.push(
    "",
    "Remaining visit budget (remainingVisits(state) — the read side of the visit budget, before dispatching instead of after the refusal):",
    `Escrow ${remainingVisitsEscrow.id}: ${remainingVisitsEscrow.state}`,
    `  remaining at construction: FUNDED ${remainingVisitsInitialFunded} (used ${remainingVisitsEscrow.visitCount("FUNDED")} + remaining ${remainingVisitsInitialFunded} = budget ${DEMO_VISIT_BUDGET_CAP}), CREATED ${remainingVisitsUnbudgetedCreated}, MILESTONE_SUBMITTED ${remainingVisitsUnbudgetedMilestoneSubmitted} (no budget configured — unlimited is not uncounted)`,
  );
  let remainingVisitsAfterFund = -1;
  for (const [event, note, amount, at, actor] of [
    [
      "FUND",
      "Initial funding",
      DEMO_VISIT_BUDGET_FUND_AMOUNT,
      DEMO_REMAINING_VISITS_FUND_AT,
      "sponsor",
    ],
    [
      "SUBMIT_MILESTONE",
      "First milestone",
      undefined,
      DEMO_REMAINING_VISITS_FIRST_SUBMIT_AT,
      "creator",
    ],
    [
      "PARTIAL_RELEASE",
      "First tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      DEMO_REMAINING_VISITS_FIRST_RELEASE_AT,
      "sponsor",
    ],
  ] as const) {
    const from = remainingVisitsEscrow.state;
    const to = remainingVisitsEscrow.dispatch(event, note, amount, {
      actor,
      at,
    });
    lines.push(`  ${event.padEnd(18)} ${from.padEnd(19)} -> ${to}  (${actor})`);
    if (event === "FUND") {
      remainingVisitsAfterFund =
        remainingVisitsEscrow.remainingVisits("FUNDED");
      if (
        remainingVisitsAfterFund !== DEMO_VISIT_BUDGET_CAP - 1 ||
        remainingVisitsEscrow.visitCount("FUNDED") +
          remainingVisitsAfterFund !==
          DEMO_VISIT_BUDGET_CAP
      ) {
        throw new Error(
          `demo fixture broken: remaining-visits escrow after FUND reads FUNDED remaining ${remainingVisitsAfterFund} with ${remainingVisitsEscrow.visitCount("FUNDED")} visits (expected 1 with 1 visit)`,
        );
      }
      lines.push(
        `  remaining after FUND: FUNDED ${remainingVisitsAfterFund} (used ${remainingVisitsEscrow.visitCount("FUNDED")} + remaining ${remainingVisitsAfterFund} = budget ${DEMO_VISIT_BUDGET_CAP})`,
      );
    }
  }
  const remainingVisitsAfterFirstRound =
    remainingVisitsEscrow.remainingVisits("FUNDED");
  if (
    remainingVisitsAfterFirstRound !== 0 ||
    remainingVisitsEscrow.visitCount("FUNDED") +
      remainingVisitsAfterFirstRound !==
      DEMO_VISIT_BUDGET_CAP
  ) {
    throw new Error(
      `demo fixture broken: remaining-visits escrow after the first milestone round reads FUNDED remaining ${remainingVisitsAfterFirstRound} with ${remainingVisitsEscrow.visitCount("FUNDED")} visits (expected 0 with 2 visits)`,
    );
  }
  lines.push(
    `  remaining after first milestone round: FUNDED ${remainingVisitsAfterFirstRound} (used ${remainingVisitsEscrow.visitCount("FUNDED")} + remaining ${remainingVisitsAfterFirstRound} = budget ${DEMO_VISIT_BUDGET_CAP} — the budget is spent)`,
  );
  // The second milestone round starts fine — MILESTONE_SUBMITTED is
  // unbudgeted — but the PARTIAL_RELEASE that would re-enter FUNDED
  // a third time is the dispatch the 0 remaining stops.
  const remainingVisitsSecondSubmitFrom = remainingVisitsEscrow.state;
  const remainingVisitsSecondSubmitTo = remainingVisitsEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Second milestone",
    undefined,
    { actor: "creator", at: DEMO_REMAINING_VISITS_SECOND_SUBMIT_AT },
  );
  lines.push(
    `  ${"SUBMIT_MILESTONE".padEnd(18)} ${remainingVisitsSecondSubmitFrom.padEnd(19)} -> ${remainingVisitsSecondSubmitTo}  (creator)`,
  );
  let remainingVisitsError = "";
  let remainingVisitsRejected = false;
  try {
    remainingVisitsEscrow.dispatch(
      "PARTIAL_RELEASE",
      "Second tranche released",
      DEMO_VISIT_BUDGET_TRANCHE,
      { actor: "sponsor", at: DEMO_REMAINING_VISITS_SECOND_RELEASE_AT },
    );
  } catch (err) {
    remainingVisitsRejected = true;
    remainingVisitsError = err instanceof Error ? err.message : String(err);
  }
  if (!remainingVisitsRejected) {
    throw new Error(
      "demo fixture broken: second round PARTIAL_RELEASE past the visit budget was expected to throw",
    );
  }
  if (remainingVisitsError !== DEMO_VISIT_BUDGET_ERROR) {
    throw new Error(
      `demo fixture broken: second round PARTIAL_RELEASE rejected with unexpected message: ${remainingVisitsError}`,
    );
  }
  const remainingVisitsStateAfterReject = remainingVisitsEscrow.state;
  const remainingVisitsHistoryLengthAfterReject =
    remainingVisitsEscrow.history.length;
  const remainingVisitsLockedAfterReject =
    depositAmountFromHistory(remainingVisitsEscrow.history) -
    releasedAmountFromHistory(remainingVisitsEscrow.history);
  if (
    remainingVisitsStateAfterReject !== "MILESTONE_SUBMITTED" ||
    remainingVisitsHistoryLengthAfterReject !== 4 ||
    remainingVisitsLockedAfterReject !== DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS
  ) {
    throw new Error(
      `demo fixture broken: remaining-visits rejection left the escrow at ${remainingVisitsStateAfterReject} with ${remainingVisitsHistoryLengthAfterReject} history entries and locked ${remainingVisitsLockedAfterReject} (expected MILESTONE_SUBMITTED, 4, 9900)`,
    );
  }
  const remainingVisitsAfterReject =
    remainingVisitsEscrow.remainingVisits("FUNDED");
  if (remainingVisitsAfterReject !== 0) {
    throw new Error(
      `demo fixture broken: remaining-visits escrow after the rejected PARTIAL_RELEASE reads FUNDED remaining ${remainingVisitsAfterReject} (expected 0 — the refusal appends nothing)`,
    );
  }
  lines.push(
    `  second round PARTIAL_RELEASE -> rejected: "${remainingVisitsError}"; remaining FUNDED after rejection: ${remainingVisitsAfterReject} (state ${remainingVisitsStateAfterReject}, history entries: ${remainingVisitsHistoryLengthAfterReject}, locked: ${remainingVisitsLockedAfterReject} — the refusal appends nothing, so the reading is unchanged)`,
  );
  // The same three rounds without a budget still read Infinity:
  // the visit-budget segment's control escrow visited FUNDED four
  // times and its remaining budget is still unlimited.
  const remainingVisitsDefaultFunded =
    visitBudgetDefaultEscrow.remainingVisits("FUNDED");
  if (remainingVisitsDefaultFunded !== Infinity) {
    throw new Error(
      `demo fixture broken: unbudgeted control escrow reads FUNDED remaining ${remainingVisitsDefaultFunded} after ${visitBudgetDefaultVisits} visits (expected Infinity)`,
    );
  }
  lines.push(
    `  default escrow ${visitBudgetDefaultEscrow.id} (no maxVisitsByState): FUNDED remaining ${remainingVisitsDefaultFunded} after ${visitBudgetDefaultVisits} visits — unlimited is not uncounted`,
  );

  // dispatch() appends to the audit history and then fans out to
  // subscribers: the seam a reconciliation or notification side
  // wires into. A branch escrow carries one fixed collecting
  // listener, subscribed before any dispatch, so it receives
  // (event, from, to, entry) after each of the first two fixed
  // dispatches, in order. The listener is then unsubscribed —
  // twice, because unsubscribe is idempotent — and a third
  // fixed dispatch still moves the escrow while producing zero
  // new notifications. Hand-pinned expectations (see the fixture
  // comment above), asserted HERE, outside the printing: the
  // two notifications match the escrow's first two audit
  // entries seq for seq, the count stays 2 after the third
  // dispatch, and listenerCount reads 0 — a fan-out that
  // dropped, reordered, or kept firing after unsubscribe
  // would fail the demo itself, not just a test. Zero
  // network, zero randomness, fixed timestamps throughout.
  const subscribeEscrow = new Escrow(DEMO_SUBSCRIBE_ESCROW_ID);
  const subscribeNotifications: Array<{
    event: EscrowEvent;
    from: EscrowState;
    to: EscrowState;
    seq: number;
  }> = [];
  const unsubscribeSubscribe = subscribeEscrow.subscribe(
    (event, from, to, entry) => {
      subscribeNotifications.push({ event, from, to, seq: entry.seq });
    },
  );
  subscribeEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SUBSCRIBE_FUND_AT,
  });
  subscribeEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_SUBSCRIBE_SUBMIT_AT },
  );
  const subscribeMatchesHistory =
    subscribeNotifications.length === 2 &&
    subscribeNotifications.every((n) => {
      const entry = subscribeEscrow.history[n.seq - 1];
      return (
        entry !== undefined &&
        entry.seq === n.seq &&
        entry.event === n.event &&
        entry.from === n.from &&
        entry.to === n.to
      );
    });
  unsubscribeSubscribe();
  unsubscribeSubscribe(); // idempotent: second call is a no-op
  const subscribeFrom = subscribeEscrow.state;
  const subscribeTo = subscribeEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_SUBSCRIBE_VERIFY_AT,
      evidence: DEMO_SUBSCRIBE_VERIFY_EVIDENCE,
    },
  );
  const subscribeCountAfterUnsubscribe = subscribeNotifications.length;
  if (
    !subscribeMatchesHistory ||
    subscribeNotifications[0]?.event !== "FUND" ||
    subscribeNotifications[0]?.from !== "CREATED" ||
    subscribeNotifications[0]?.to !== "FUNDED" ||
    subscribeNotifications[0]?.seq !== 1 ||
    subscribeNotifications[1]?.event !== "SUBMIT_MILESTONE" ||
    subscribeNotifications[1]?.from !== "FUNDED" ||
    subscribeNotifications[1]?.to !== "MILESTONE_SUBMITTED" ||
    subscribeNotifications[1]?.seq !== 2 ||
    subscribeCountAfterUnsubscribe !== 2 ||
    subscribeEscrow.listenerCount !== 0 ||
    subscribeEscrow.state !== "VERIFIED" ||
    subscribeEscrow.history.length !== 3
  ) {
    throw new Error(
      "demo fixture broken: Escrow.subscribe notifications do not match the pinned shape (FUND seq 1 + SUBMIT_MILESTONE seq 2 matching history, zero new notifications after idempotent unsubscribe, escrow VERIFIED with 3 entries)",
    );
  }
  lines.push(
    "",
    "Subscription notifications (Escrow.subscribe on a branch escrow):",
    `  escrow ${subscribeEscrow.id}: subscribed 1 collecting listener (notified after each audit append, in subscription order)`,
    ...subscribeNotifications.map(
      (n, i) =>
        `  notification ${i + 1}: ${n.event} ${n.from} -> ${n.to} (entry seq ${n.seq})`,
    ),
    `  notifications match history: ${subscribeMatchesHistory} (each (event, from, to) equals the history entry with the same seq)`,
    `  unsubscribed: listenerCount ${subscribeEscrow.listenerCount} (second unsubscribe call is a no-op — idempotent)`,
    `  ${"VERIFY_PASS".padEnd(18)} ${subscribeFrom.padEnd(19)} -> ${subscribeTo}  (oracle)`,
    `  listener received after unsubscribe: ${subscribeCountAfterUnsubscribe} notification(s) (unchanged — VERIFY_PASS produced no new notification)`,
  );

  // --- Deadline clearing: clearDeadline (closing) ---
  // A deadline is advisory only, and clearDeadline() is the
  // sole entry point that removes one — the shape a deadline
  // cancelled by an extension agreement takes. A funded
  // escrow carries a fixed deadline already past at the
  // fixed check instant, so it reads overdue; clearing
  // removes the deadline, getDeadline() reads back
  // undefined, and the same judgement at the same instant
  // turns false. A second funded escrow never carried a
  // deadline, so the same call is a harmless no-op there.
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: the
  // before/after deadline reads and overdue verdicts match
  // the pinned values exactly, and both escrows stay FUNDED
  // with their single FUND entry — clearing dispatches
  // nothing, so a clear that moved state, appended history,
  // or left the deadline behind would fail the demo itself,
  // not just a test. Zero network, zero randomness, fixed
  // timestamps throughout.
  const deadlineClearEscrow = new Escrow(DEMO_CLEAR_DEADLINE_ESCROW_ID);
  deadlineClearEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_CLEAR_DEADLINE_FUND_AT },
  );
  deadlineClearEscrow.setDeadline(DEMO_CLEAR_DEADLINE_DEADLINE);
  const deadlineClearDeadlineBefore = deadlineClearEscrow.getDeadline();
  const deadlineClearOverdueBefore = isOverdue(
    deadlineClearEscrow,
    new Date(DEMO_CLEAR_DEADLINE_CHECK_AT),
  );
  deadlineClearEscrow.clearDeadline();
  const deadlineClearDeadlineAfter = deadlineClearEscrow.getDeadline();
  const deadlineClearOverdueAfter = isOverdue(
    deadlineClearEscrow,
    new Date(DEMO_CLEAR_DEADLINE_CHECK_AT),
  );
  const deadlineClearNoDeadlineEscrow = new Escrow(
    DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID,
  );
  deadlineClearNoDeadlineEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_CLEAR_DEADLINE_NO_DEADLINE_FUND_AT },
  );
  deadlineClearNoDeadlineEscrow.clearDeadline();
  const deadlineClearNoDeadlineOverdue = isOverdue(
    deadlineClearNoDeadlineEscrow,
    new Date(DEMO_CLEAR_DEADLINE_CHECK_AT),
  );
  if (
    deadlineClearDeadlineBefore !== DEMO_CLEAR_DEADLINE_DEADLINE ||
    deadlineClearOverdueBefore !== true ||
    deadlineClearDeadlineAfter !== undefined ||
    deadlineClearOverdueAfter !== false ||
    deadlineClearEscrow.state !== "FUNDED" ||
    deadlineClearEscrow.history.length !== 1 ||
    deadlineClearNoDeadlineEscrow.getDeadline() !== undefined ||
    deadlineClearNoDeadlineOverdue !== false ||
    deadlineClearNoDeadlineEscrow.state !== "FUNDED" ||
    deadlineClearNoDeadlineEscrow.history.length !== 1
  ) {
    throw new Error(
      "demo fixture broken: clearDeadline does not match the pinned shape (deadline read back, overdue true before and false after at the fixed check instant, no-deadline clear a no-op, both escrows FUNDED with 1 entry)",
    );
  }
  lines.push(
    "",
    "Deadline clearing (clearDeadline on funded escrows):",
    `  escrow ${deadlineClearEscrow.id}: state ${deadlineClearEscrow.state}, deadline ${deadlineClearDeadlineBefore} — at ${DEMO_CLEAR_DEADLINE_CHECK_AT} isOverdue -> ${deadlineClearOverdueBefore} (past the deadline, non-terminal)`,
    `  after clearDeadline(): getDeadline() -> ${String(deadlineClearDeadlineAfter)}, isOverdue at ${DEMO_CLEAR_DEADLINE_CHECK_AT} -> ${deadlineClearOverdueAfter} (deadline removed — clearing dispatches nothing, escrow still ${deadlineClearEscrow.state})`,
    `  escrow ${deadlineClearNoDeadlineEscrow.id} (no deadline set): clearDeadline() is a no-op — getDeadline() -> ${String(deadlineClearNoDeadlineEscrow.getDeadline())}, isOverdue at ${DEMO_CLEAR_DEADLINE_CHECK_AT} -> ${deadlineClearNoDeadlineOverdue}, state still ${deadlineClearNoDeadlineEscrow.state} (${deadlineClearNoDeadlineEscrow.history.length} history entry)`,
  );

  // --- Quorum approval log: approvalLog (final closing) ---
  // The dispute branch above printed only the quorum's
  // counting views (approvalCount / hasQuorum); the audit
  // face of the same quorum is its approvalLog(): who
  // approved and when, in record order. The dispute
  // quorum's trail must be exactly the two fixed votes —
  // the pre-restart vote kept its original timestamp
  // through the snapshot -> JSON -> restoreQuorum
  // round-trip, and the post-restore vote follows it.
  // A separate expiring quorum (same signer ids and
  // threshold, fixed maxApprovalAgeMs window) then shows
  // the expiry contrast on a fixed clock: two votes land
  // inside the window (count 2, quorum reached); the
  // clock advances past the window for the first vote
  // only, so that vote stops counting (count 1, quorum
  // lost, approvals() exactly [arb-2]) — yet approvalLog()
  // still returns both entries with their original
  // timestamps, because expiry never deletes the audit
  // trail (only revoke() removes a signer's entries).
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: a trail
  // that dropped, reordered, or re-stamped a vote, or an
  // expiry that deleted the expired entry, would fail
  // the demo itself, not just a test. Zero network, zero
  // randomness; the expiring quorum's clock is set to
  // fixed instants only.
  const approvalLogEntries = disputeQuorum.approvalLog();
  let approvalLogNowMs = Date.parse(DEMO_APPROVAL_LOG_FIRST_AT);
  const approvalLogExpiryQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => approvalLogNowMs,
    maxApprovalAgeMs: DEMO_APPROVAL_LOG_WINDOW_MS,
  });
  approvalLogExpiryQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  approvalLogNowMs = Date.parse(DEMO_APPROVAL_LOG_SECOND_AT);
  approvalLogExpiryQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const approvalLogExpiryCountBefore = approvalLogExpiryQuorum.approvalCount();
  const approvalLogExpiryHasQuorumBefore =
    approvalLogExpiryQuorum.hasQuorum();
  approvalLogNowMs = Date.parse(DEMO_APPROVAL_LOG_CHECK_AT);
  const approvalLogExpiryCountAfter = approvalLogExpiryQuorum.approvalCount();
  const approvalLogExpiryHasQuorumAfter = approvalLogExpiryQuorum.hasQuorum();
  const approvalLogExpiryLogAfter = approvalLogExpiryQuorum.approvalLog();
  const sameApprovalEntries = (
    actual: ReadonlyArray<ApprovalLogEntry>,
    expected: readonly ApprovalLogEntry[],
  ): boolean =>
    actual.length === expected.length &&
    actual.every(
      (e, i) => e.signerId === expected[i]!.signerId && e.at === expected[i]!.at,
    );
  if (
    !sameApprovalEntries(approvalLogEntries, DEMO_DISPUTE_APPROVAL_LOG_ENTRIES) ||
    approvalLogExpiryCountBefore !== 2 ||
    approvalLogExpiryHasQuorumBefore !== true ||
    approvalLogExpiryCountAfter !== 1 ||
    approvalLogExpiryHasQuorumAfter !== false ||
    approvalLogExpiryQuorum.approvals().length !== 1 ||
    approvalLogExpiryQuorum.approvals()[0] !== DEMO_QUORUM_SIGNERS[1] ||
    !sameApprovalEntries(approvalLogExpiryLogAfter, DEMO_APPROVAL_LOG_ENTRIES)
  ) {
    throw new Error(
      "demo fixture broken: approvalLog does not match the pinned shape (dispute trail exactly the two fixed votes in record order, expiring quorum 2 counted / quorum before and 1 counted / no quorum after the fixed advance, expired entry retained in the trail)",
    );
  }
  lines.push(
    "",
    "Quorum approval log (approvalLog audit trail):",
    `  dispute quorum (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}): approvalLog() — the full audit trail in record order, one line per vote`,
    ...approvalLogEntries.map(
      (e, i) => `  approval ${i + 1}: ${e.signerId} at ${e.at}`,
    ),
    `  trail survives the restart: the pre-restart vote (${DEMO_QUORUM_SIGNERS[0]}) kept its original timestamp ${DEMO_QUORUM_APPROVAL_ATS[0]} through the snapshot round-trip`,
    `  expiring quorum (maxApprovalAgeMs ${DEMO_APPROVAL_LOG_WINDOW_MS}): approvals at ${DEMO_APPROVAL_LOG_FIRST_AT} and ${DEMO_APPROVAL_LOG_SECOND_AT} — approvalCount ${approvalLogExpiryCountBefore}, hasQuorum: ${approvalLogExpiryHasQuorumBefore}`,
    `  at ${DEMO_APPROVAL_LOG_CHECK_AT} the first vote is ${Date.parse(DEMO_APPROVAL_LOG_CHECK_AT) - Date.parse(DEMO_APPROVAL_LOG_FIRST_AT)} ms old — past the window: approvalCount ${approvalLogExpiryCountAfter}, hasQuorum: ${approvalLogExpiryHasQuorumAfter}`,
    `  approvalLog() after expiry: ${approvalLogExpiryLogAfter.length} entries retained (${approvalLogExpiryLogAfter.map((e) => e.signerId).join(", ")}) — expiry never deletes the audit trail; only revoke() removes a signer's entries`,
  );

  // --- Quorum approval evidence: approve() evidence references (final closing) ---
  // The approval-log segment above prints the dispute quorum's
  // trail, but every vote there is evidence-free, so the
  // evidence references #831 added to `approve()` never
  // appear in the demo: a vote can carry a caller-supplied
  // reference (a vote-record link, a governance proposal
  // id) that the quorum records verbatim on the log entry
  // and on the snapshot — it never verifies the reference,
  // and counting is identical with or without it. Here a
  // fresh quorum on a fixed clock (same signer ids and
  // threshold as the dispute quorum) collects two votes on
  // the same quorum: arb-1 with an evidence reference, arb-2
  // without one. The trail is printed with its evidence
  // fields; the quorum is snapshotted, round-tripped
  // through JSON text and restored with `restoreQuorum`
  // (the restart shape the dispute branch already uses);
  // then arb-1 revokes on the restored quorum, so the
  // count drops below threshold and the trail keeps only
  // arb-2's entry — revoke removes the signer's entries
  // together with their evidence. Hand-pinned expectations
  // (see the fixture comment above), asserted HERE,
  // outside the printing: an evidence reference dropped,
  // re-stamped, or left behind by a revoke would fail the
  // demo itself, not just a test. Zero network, zero
  // randomness; the quorum's clock is set to fixed
  // instants only.
  let quorumEvidenceNowMs = Date.parse(DEMO_QUORUM_EVIDENCE_FIRST_AT);
  const quorumEvidenceSourceQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => quorumEvidenceNowMs,
  });
  quorumEvidenceSourceQuorum.approve(
    DEMO_QUORUM_SIGNERS[0],
    DEMO_QUORUM_EVIDENCE_REF,
  );
  quorumEvidenceNowMs = Date.parse(DEMO_QUORUM_EVIDENCE_SECOND_AT);
  quorumEvidenceSourceQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const quorumEvidenceLogBefore = quorumEvidenceSourceQuorum.approvalLog();
  const quorumEvidenceCountBefore =
    quorumEvidenceSourceQuorum.approvalCount();
  const quorumEvidenceHasQuorumBefore =
    quorumEvidenceSourceQuorum.hasQuorum();
  const quorumEvidenceQuorum = restoreQuorum(
    {
      threshold: DEMO_QUORUM_THRESHOLD,
      signers: [...DEMO_QUORUM_SIGNERS],
      now: () => quorumEvidenceNowMs,
    },
    JSON.parse(JSON.stringify(quorumEvidenceSourceQuorum.snapshot())),
  );
  const quorumEvidenceLogAfterRestore = quorumEvidenceQuorum.approvalLog();
  const quorumEvidenceSnapshotMatches =
    JSON.stringify(quorumEvidenceQuorum.snapshot()) ===
    JSON.stringify(quorumEvidenceSourceQuorum.snapshot());
  quorumEvidenceQuorum.revoke(DEMO_QUORUM_SIGNERS[0]);
  const quorumEvidenceCountAfterRevoke = quorumEvidenceQuorum.approvalCount();
  const quorumEvidenceHasQuorumAfterRevoke =
    quorumEvidenceQuorum.hasQuorum();
  const quorumEvidenceApprovalsAfterRevoke = quorumEvidenceQuorum.approvals();
  const quorumEvidenceLogAfterRevoke = quorumEvidenceQuorum.approvalLog();
  const sameApprovalEntriesWithEvidence = (
    actual: ReadonlyArray<ApprovalLogEntry>,
    expected: readonly ApprovalLogEntry[],
  ): boolean =>
    actual.length === expected.length &&
    actual.every(
      (e, i) =>
        e.signerId === expected[i]!.signerId &&
        e.at === expected[i]!.at &&
        e.evidence === expected[i]!.evidence,
    );
  if (
    quorumEvidenceCountBefore !== 2 ||
    quorumEvidenceHasQuorumBefore !== true ||
    !sameApprovalEntriesWithEvidence(
      quorumEvidenceLogBefore,
      DEMO_QUORUM_EVIDENCE_LOG_BEFORE,
    ) ||
    !sameApprovalEntriesWithEvidence(
      quorumEvidenceLogAfterRestore,
      DEMO_QUORUM_EVIDENCE_LOG_BEFORE,
    ) ||
    !quorumEvidenceSnapshotMatches ||
    quorumEvidenceCountAfterRevoke !== 1 ||
    quorumEvidenceHasQuorumAfterRevoke !== false ||
    quorumEvidenceApprovalsAfterRevoke.length !== 1 ||
    quorumEvidenceApprovalsAfterRevoke[0] !== DEMO_QUORUM_SIGNERS[1] ||
    !sameApprovalEntriesWithEvidence(
      quorumEvidenceLogAfterRevoke,
      DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE,
    )
  ) {
    throw new Error(
      "demo fixture broken: quorum approval evidence does not match the pinned shape (arb-1 with evidence + arb-2 without, 2 counted / quorum before; snapshot JSON round-trip preserves the evidence and timestamps; revoke drops arb-1 to 1 counted / no quorum with only arb-2's evidence-free entry in the trail)",
    );
  }
  lines.push(
    "",
    "Quorum approval evidence (approve() evidence references):",
    `  quorum (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}): arb-1 approves at ${DEMO_QUORUM_EVIDENCE_FIRST_AT} with evidence "${DEMO_QUORUM_EVIDENCE_REF}", arb-2 approves at ${DEMO_QUORUM_EVIDENCE_SECOND_AT} without evidence — approvalCount ${quorumEvidenceCountBefore}, hasQuorum: ${quorumEvidenceHasQuorumBefore}`,
    ...quorumEvidenceLogBefore.map(
      (e, i) =>
        `  approval ${i + 1}: ${e.signerId} at ${e.at} — evidence: ${e.evidence ?? "none"}`,
    ),
    `  snapshot() -> JSON -> restoreQuorum(): the restored trail is identical — arb-1's evidence "${DEMO_QUORUM_EVIDENCE_REF}" survived the restart with its original timestamp ${DEMO_QUORUM_EVIDENCE_FIRST_AT} (evidence is a caller assertion: the quorum records it, it does not verify it)`,
    `  revoke ${DEMO_QUORUM_SIGNERS[0]} on the restored quorum: approvalCount ${quorumEvidenceCountAfterRevoke}, hasQuorum: ${quorumEvidenceHasQuorumAfterRevoke} — approvals now [${quorumEvidenceApprovalsAfterRevoke.join(", ")}], approvalLog keeps ${quorumEvidenceLogAfterRevoke.length} entry (revoke removes the signer's entries together with their evidence)`,
  );

  // --- Single-target delivery: deliverSettlementWebhook (final closing) ---
  // Every delivery shown so far went through the fan-out
  // wrapper; the single-endpoint entry point underneath it
  // — the one most integrators call first — never ran on
  // its own, and no demo delivery ever took the retry path
  // (the fan-out fake answers 200 immediately). Here the
  // main escrow's signed webhook (built in the webhook
  // segment above) is delivered alone to one fixed
  // endpoint through a scripted fake fetch installed on
  // `globalThis` for this segment only (the library calls
  // the global `fetch`; the original is restored in the
  // `finally`): attempt 1 answers 500 — a retryable 5xx —
  // and attempt 2 answers 200, so the delivery resolves
  // {status: 200, attempts: 2}. backoffMs 0 keeps the one
  // retry wait at zero. Hand-pinned expectations (see the
  // fixture comment above), asserted HERE, outside the
  // printing: both captured requests are POSTs to the
  // pinned URL carrying byte-identical bodies equal to
  // the canonical body of the demo webhook, and the
  // captured X-Signature equals the webhook's signature
  // and verifies over the captured body under the demo
  // secret — a delivery that dropped the retry, altered
  // the body between attempts, or sent an unverifiable
  // signature would fail the demo itself. Zero network,
  // zero real waiting, no wall clock.
  const singleDeliveryCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }> = [];
  const singleDeliveryFetch: typeof fetch = async (input, init) => {
    singleDeliveryCalls.push({
      url: String(input),
      method: String(init?.method ?? ""),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status =
      DEMO_SINGLE_DELIVERY_SCRIPTED_STATUSES[
        Math.min(
          singleDeliveryCalls.length - 1,
          DEMO_SINGLE_DELIVERY_SCRIPTED_STATUSES.length - 1,
        )
      ]!;
    return new Response(status === 200 ? "{}" : "boom", {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  const originalFetchForSingle = globalThis.fetch;
  let singleDeliveryResult: WebhookDeliveryResult;
  globalThis.fetch = singleDeliveryFetch;
  try {
    singleDeliveryResult = await deliverSettlementWebhook(
      DEMO_SINGLE_DELIVERY_URL,
      webhook,
      { backoffMs: 0 },
    );
  } finally {
    globalThis.fetch = originalFetchForSingle;
  }
  const singleDeliveryFinalCall =
    singleDeliveryCalls[singleDeliveryCalls.length - 1];
  const singleDeliverySignatureVerified =
    singleDeliveryFinalCall !== undefined &&
    verifySettlementWebhook(
      singleDeliveryFinalCall.body,
      singleDeliveryFinalCall.signature,
      DEMO_WEBHOOK_SECRET,
    );
  if (
    singleDeliveryResult.status !== 200 ||
    singleDeliveryResult.attempts !== 2 ||
    singleDeliveryCalls.length !== 2 ||
    singleDeliveryCalls.some(
      (call) =>
        call.url !== DEMO_SINGLE_DELIVERY_URL ||
        call.method !== "POST" ||
        call.body !== JSON.stringify(webhook.payload) ||
        call.signature !== webhook.signature,
    ) ||
    !singleDeliverySignatureVerified
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook single-target delivery does not match the pinned shape (scripted 500 then 200, result {status: 200, attempts: 2}, two POSTs with byte-identical signed bodies, captured X-Signature verifiable under the demo secret)",
    );
  }
  lines.push(
    "",
    "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
    `  endpoint: ${DEMO_SINGLE_DELIVERY_URL} — the main escrow's signed webhook (eventId ${webhook.payload.eventId}) delivered alone, the single-endpoint entry point under the fan-out wrapper`,
    `  attempt 1: scripted 500 (retryable 5xx) — attempt 2: scripted 200; result: status ${singleDeliveryResult.status}, attempts ${singleDeliveryResult.attempts} (succeeded after exactly one retry, backoffMs 0 — no real waiting)`,
    `  wire check: ${singleDeliveryCalls.length} captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received verifies over the captured body: verifySettlementWebhook: ${singleDeliverySignatureVerified ? "ok" : "FAILED"}`,
  );

  // --- X-Event-Id header: deliverSettlementWebhook retry + fan-out (closing) ---
  // The delivery segments so far prove the signature
  // header (`X-Signature`) end to end, but no demo
  // delivery ever showed the transport header that
  // receivers deduplicate on: `X-Event-Id`. Here the
  // main escrow's signed webhook is delivered for real
  // over HTTP to a loopback server (ephemeral port,
  // paths pinned below — the port itself is never
  // printed, so the output stays byte-identical across
  // runs). The loopback endpoint answers 500 on the
  // first attempt and 200 on the retry, so the delivery
  // resolves {status: 200, attempts: 2} through a
  // genuine retry, not a scripted fake. Hand-pinned
  // expectations (see the fixture comment above),
  // asserted HERE, outside the printing: both captured
  // requests carry X-Event-Id exactly equal to the
  // body's eventId — the header does not drift across
  // the retry — and the fan-out comparison below shows the
  // same rule per endpoint: one logical event means one
  // shared eventId, so each endpoint's header equals
  // the shared body eventId rather than a per-endpoint
  // value. A delivery that minted a fresh eventId per
  // attempt or per endpoint would fail the demo
  // itself. `backoffMs: 0` keeps the retry wait at zero
  // and `allowInsecureHttp: true` is the explicit
  // loopback opt-out (plaintext is refused by default).
  const eventIdHeaderRetryCalls: Array<{
    path: string;
    status: number;
    eventIdHeader: string;
    body: string;
    bodyEventId: string;
  }> = [];
  const eventIdHeaderFanoutCalls: Array<{
    path: string;
    eventIdHeader: string;
    body: string;
    bodyEventId: string;
  }> = [];
  const eventIdHeaderServer = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      let bodyEventId = "";
      try {
        const parsed = JSON.parse(body) as { eventId?: unknown };
        bodyEventId =
          typeof parsed.eventId === "string" ? parsed.eventId : "";
      } catch {
        bodyEventId = "";
      }
      const eventIdHeader = String(req.headers["x-event-id"] ?? "");
      if (req.url === DEMO_EVENT_ID_HEADER_RETRY_PATH) {
        const status =
          DEMO_EVENT_ID_HEADER_RETRY_STATUSES[
            Math.min(
              eventIdHeaderRetryCalls.length,
              DEMO_EVENT_ID_HEADER_RETRY_STATUSES.length - 1,
            )
          ]!;
        eventIdHeaderRetryCalls.push({
          path: DEMO_EVENT_ID_HEADER_RETRY_PATH,
          status,
          eventIdHeader,
          body,
          bodyEventId,
        });
        res.writeHead(status, { "content-type": "application/json" });
        res.end(status === 200 ? "{}" : "boom");
        return;
      }
      if (
        (DEMO_EVENT_ID_HEADER_FANOUT_PATHS as readonly string[]).includes(
          req.url ?? "",
        )
      ) {
        eventIdHeaderFanoutCalls.push({
          path: req.url ?? "",
          eventIdHeader,
          body,
          bodyEventId,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    })();
  });
  await new Promise<void>((resolve, reject) => {
    eventIdHeaderServer.once("error", reject);
    eventIdHeaderServer.listen(0, "127.0.0.1", () => resolve());
  });
  const eventIdHeaderAddress = eventIdHeaderServer.address();
  if (
    eventIdHeaderAddress === null ||
    typeof eventIdHeaderAddress === "string"
  ) {
    eventIdHeaderServer.close();
    throw new Error(
      "demo fixture broken: X-Event-Id loopback server did not bind to a TCP port",
    );
  }
  const eventIdHeaderBase = `http://127.0.0.1:${eventIdHeaderAddress.port}`;
  let eventIdHeaderRetryResult: WebhookDeliveryResult;
  let eventIdHeaderFanoutResult: DeliverSettlementWebhookToManyResult;
  try {
    eventIdHeaderRetryResult = await deliverSettlementWebhook(
      `${eventIdHeaderBase}${DEMO_EVENT_ID_HEADER_RETRY_PATH}`,
      webhook,
      { backoffMs: 0, allowInsecureHttp: true },
    );
    eventIdHeaderFanoutResult = await deliverSettlementWebhookToMany(
      report,
      [
        {
          url: `${eventIdHeaderBase}${DEMO_EVENT_ID_HEADER_FANOUT_PATHS[0]}`,
          secret: DEMO_EVENT_ID_HEADER_FANOUT_SECRET_A,
        },
        {
          url: `${eventIdHeaderBase}${DEMO_EVENT_ID_HEADER_FANOUT_PATHS[1]}`,
          secret: DEMO_EVENT_ID_HEADER_FANOUT_SECRET_B,
        },
      ],
      {
        now: DEMO_EVENT_ID_HEADER_FANOUT_AT,
        eventId: DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID,
        backoffMs: 0,
        allowInsecureHttp: true,
      },
    );
  } finally {
    eventIdHeaderServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      eventIdHeaderServer.close(() => resolve());
    });
  }
  if (
    eventIdHeaderRetryResult.status !== 200 ||
    eventIdHeaderRetryResult.attempts !== 2 ||
    eventIdHeaderRetryCalls.length !== 2 ||
    eventIdHeaderRetryCalls.some(
      (call, i) =>
        call.path !== DEMO_EVENT_ID_HEADER_RETRY_PATH ||
        call.status !== DEMO_EVENT_ID_HEADER_RETRY_STATUSES[i] ||
        call.eventIdHeader !== DEMO_WEBHOOK_EVENT_ID ||
        call.bodyEventId !== DEMO_WEBHOOK_EVENT_ID ||
        call.body !== JSON.stringify(webhook.payload),
    ) ||
    eventIdHeaderFanoutResult.results.length !== 2 ||
    eventIdHeaderFanoutResult.delivered !== 2 ||
    eventIdHeaderFanoutResult.failed !== 0 ||
    eventIdHeaderFanoutResult.results.some(
      (result) =>
        !result.ok || result.attempts !== 1 || result.status !== 200,
    ) ||
    eventIdHeaderFanoutCalls.length !== 2 ||
    eventIdHeaderFanoutCalls.some(
      (call, i) =>
        call.path !== DEMO_EVENT_ID_HEADER_FANOUT_PATHS[i] ||
        call.eventIdHeader !== DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID ||
        call.bodyEventId !== DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID,
    ) ||
    eventIdHeaderFanoutCalls[0]!.body !== eventIdHeaderFanoutCalls[1]!.body
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook X-Event-Id header does not match the pinned shape (loopback 500 then 200, result {status: 200, attempts: 2}, both attempts' X-Event-Id equal to the body eventId; fan-out 2 endpoints delivered / 0 failed, each endpoint's X-Event-Id equal to the shared body eventId, bodies byte-identical)",
    );
  }
  lines.push(
    "",
    "Settlement webhook X-Event-Id header (deliverSettlementWebhook retry + fan-out over a loopback server):",
    `  retry: the main escrow's signed webhook (body eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered to ${DEMO_EVENT_ID_HEADER_RETRY_PATH} — attempt 1 answered 500, attempt 2 answered 200; result: status ${eventIdHeaderRetryResult.status}, attempts ${eventIdHeaderRetryResult.attempts} (succeeded after exactly one retry, backoffMs 0 — no real waiting)`,
    `  retry wire check: ${eventIdHeaderRetryCalls.length} captured POSTs — the X-Event-Id header on attempt 1 and on the retry are both ${DEMO_WEBHOOK_EVENT_ID}, identical to each other and to the body eventId on both attempts`,
    `  fan-out: the same report fanned out as one logical event (eventId ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID}, at ${DEMO_EVENT_ID_HEADER_FANOUT_AT}) — one shared body eventId, not one per endpoint:`,
    `  ${DEMO_EVENT_ID_HEADER_FANOUT_PATHS[0]}: X-Event-Id ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID} = body eventId ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID}`,
    `  ${DEMO_EVENT_ID_HEADER_FANOUT_PATHS[1]}: X-Event-Id ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID} = body eventId ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID}`,
    "  note: the header is a transport hint only — it is NOT covered by the signature, so a receiver verifies the signature first and then trusts the body's eventId, never the header, as the deduplication key",
  );

  // --- 429 Retry-After delivery: deliverSettlementWebhook (closing) ---
  // The Retry-After parsing segment above only ever
  // parsed hints on a fixed clock — its own text concedes
  // the demo never runs a live delivery, and no delivery
  // segment so far has taken the 429 path at all (the
  // fan-out fake answers 200 immediately, the
  // single-target fake answers 500 then 200). Here the
  // same signed webhook is delivered alone once more,
  // through a scripted fake fetch installed on
  // `globalThis` for this segment only (the original is
  // restored in the `finally`): attempt 1 answers 429
  // carrying the pinned `Retry-After` hint, and
  // `deliverSettlementWebhook` runs it through
  // `retryDelayMs` — parsed to the pinned hint ms, then
  // clamped by `maxRetryDelayMs: 0` to a zero wait, so
  // the hint is genuinely parsed and applied yet no real
  // waiting happens — and `sleepAbortable`, after which
  // attempt 2 answers 200 and the delivery resolves
  // {status: 200, attempts: 2}. Hand-pinned expectations
  // (see the fixture comment above), asserted HERE,
  // outside the printing: the parsed hint equals the
  // pinned hint ms, exactly 2 requests are captured,
  // both POSTs to the pinned URL carrying byte-identical
  // bodies equal to the canonical body of the demo
  // webhook, and the re-delivered attempt's X-Signature
  // equals the webhook's signature and verifies over
  // the captured body under the demo secret — a delivery
  // that skipped the retry, waited on the unclamped
  // hint, or altered the body between attempts would
  // fail (or visibly stall) the demo itself. Zero
  // network, zero real waiting, no wall clock.
  const retryAfterDeliveryHintMs = parseRetryAfter(
    DEMO_RETRY_AFTER_DELIVERY_HINT,
  );
  const retryAfterDeliveryCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }> = [];
  const retryAfterDeliveryFetch: typeof fetch = async (input, init) => {
    retryAfterDeliveryCalls.push({
      url: String(input),
      method: String(init?.method ?? ""),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status =
      DEMO_RETRY_AFTER_DELIVERY_SCRIPTED_STATUSES[
        Math.min(
          retryAfterDeliveryCalls.length - 1,
          DEMO_RETRY_AFTER_DELIVERY_SCRIPTED_STATUSES.length - 1,
        )
      ]!;
    return new Response(status === 200 ? "{}" : "rate limited", {
      status,
      headers:
        status === 429
          ? { "retry-after": DEMO_RETRY_AFTER_DELIVERY_HINT }
          : { "content-type": "application/json" },
    });
  };
  const originalFetchForRetryAfter = globalThis.fetch;
  let retryAfterDeliveryResult: WebhookDeliveryResult;
  globalThis.fetch = retryAfterDeliveryFetch;
  try {
    retryAfterDeliveryResult = await deliverSettlementWebhook(
      DEMO_RETRY_AFTER_DELIVERY_URL,
      webhook,
      { maxRetryDelayMs: 0 },
    );
  } finally {
    globalThis.fetch = originalFetchForRetryAfter;
  }
  const retryAfterDeliveryFinalCall =
    retryAfterDeliveryCalls[retryAfterDeliveryCalls.length - 1];
  const retryAfterDeliverySignatureVerified =
    retryAfterDeliveryFinalCall !== undefined &&
    verifySettlementWebhook(
      retryAfterDeliveryFinalCall.body,
      retryAfterDeliveryFinalCall.signature,
      DEMO_WEBHOOK_SECRET,
    );
  if (
    retryAfterDeliveryResult.status !== 200 ||
    retryAfterDeliveryResult.attempts !== 2 ||
    retryAfterDeliveryHintMs !== DEMO_RETRY_AFTER_DELIVERY_HINT_MS ||
    retryAfterDeliveryCalls.length !== 2 ||
    retryAfterDeliveryCalls.some(
      (call) =>
        call.url !== DEMO_RETRY_AFTER_DELIVERY_URL ||
        call.method !== "POST" ||
        call.body !== JSON.stringify(webhook.payload) ||
        call.signature !== webhook.signature,
    ) ||
    !retryAfterDeliverySignatureVerified
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook 429 Retry-After delivery does not match the pinned shape (scripted 429 with the pinned Retry-After hint then 200, hint parsed to the pinned ms, result {status: 200, attempts: 2}, two POSTs with byte-identical signed bodies, captured X-Signature verifiable under the demo secret)",
    );
  }
  lines.push(
    "",
    "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
    `  endpoint: ${DEMO_RETRY_AFTER_DELIVERY_URL} — the main escrow's signed webhook (eventId ${webhook.payload.eventId}) delivered alone against a rate-limiting endpoint, the first demo delivery to run the 429 retry path end to end`,
    `  attempt 1: scripted 429 with Retry-After: ${DEMO_RETRY_AFTER_DELIVERY_HINT} (parseRetryAfter -> ${retryAfterDeliveryHintMs} ms) — attempt 2: scripted 200; result: status ${retryAfterDeliveryResult.status}, attempts ${retryAfterDeliveryResult.attempts}`,
    `  wait: retryDelayMs parses the hint and maxRetryDelayMs 0 clamps the parsed ${DEMO_RETRY_AFTER_DELIVERY_HINT_MS} ms to 0 — the hint is parsed and applied, and the retry fires with zero real waiting`,
    `  wire check: ${retryAfterDeliveryCalls.length} captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ${retryAfterDeliverySignatureVerified ? "ok" : "FAILED"}`,
  );

  // --- Recorded-sleep delivery: deliverSettlementWebhook + sleepImpl (closing) ---
  // The 429 segment above proves the hint is parsed and
  // clamped — but only by the wait it did NOT take (the
  // clamp to zero). Nothing so far has ever OBSERVED a
  // retry wait: the default sleep is a real `setTimeout`,
  // invisible to the caller. Here the same signed
  // webhook is delivered alone once more, through a
  // scripted fake fetch installed on `globalThis` for
  // this segment only (the original is restored in the
  // `finally`), with a recording `sleepImpl` injected:
  // attempt 1 answers 429 carrying the pinned
  // `Retry-After` hint, the recording sleep receives
  // exactly the parsed hint clamped by
  // `maxRetryDelayMs: 5000` to 5,000 ms — the
  // exponential backoff (`backoffMs: 100`) never runs —
  // and attempt 2 answers 200, so the delivery
  // resolves `{status: 200, attempts: 2}` with zero
  // real waiting. Hand-pinned expectations (see the
  // fixture comment above), asserted HERE, outside the
  // printing: the recorded sleeps are exactly `[5000]`,
  // exactly 2 requests are captured, both POSTs to the
  // pinned URL carrying byte-identical bodies equal to
  // the canonical body of the demo webhook, and the
  // re-delivered attempt's X-Signature equals the
  // webhook's signature and verifies over the captured
  // body under the demo secret — a delivery that waited
  // on the unclamped hint, ran the backoff instead, or
  // altered the body between attempts would fail (or
  // visibly stall) the demo itself. Zero network, zero
  // real waiting, no wall clock.
  const recordedSleepDeliverySleeps: number[] = [];
  const recordedSleepDeliveryCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }> = [];
  const recordedSleepDeliveryFetch: typeof fetch = async (input, init) => {
    recordedSleepDeliveryCalls.push({
      url: String(input),
      method: String(init?.method ?? ""),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status =
      DEMO_RECORDED_SLEEP_SCRIPTED_STATUSES[
        Math.min(
          recordedSleepDeliveryCalls.length - 1,
          DEMO_RECORDED_SLEEP_SCRIPTED_STATUSES.length - 1,
        )
      ]!;
    return new Response(status === 200 ? "{}" : "rate limited", {
      status,
      headers:
        status === 429
          ? { "retry-after": DEMO_RECORDED_SLEEP_RETRY_AFTER }
          : { "content-type": "application/json" },
    });
  };
  const originalFetchForRecordedSleep = globalThis.fetch;
  let recordedSleepDeliveryResult: WebhookDeliveryResult;
  globalThis.fetch = recordedSleepDeliveryFetch;
  try {
    recordedSleepDeliveryResult = await deliverSettlementWebhook(
      DEMO_RECORDED_SLEEP_DELIVERY_URL,
      webhook,
      {
        sleepImpl: async (ms: number) => {
          recordedSleepDeliverySleeps.push(ms);
        },
        backoffMs: DEMO_RECORDED_SLEEP_BACKOFF_MS,
        maxRetryDelayMs: DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS,
      },
    );
  } finally {
    globalThis.fetch = originalFetchForRecordedSleep;
  }
  const recordedSleepDeliveryFinalCall =
    recordedSleepDeliveryCalls[recordedSleepDeliveryCalls.length - 1];
  const recordedSleepDeliverySignatureVerified =
    recordedSleepDeliveryFinalCall !== undefined &&
    verifySettlementWebhook(
      recordedSleepDeliveryFinalCall.body,
      recordedSleepDeliveryFinalCall.signature,
      DEMO_WEBHOOK_SECRET,
    );
  if (
    recordedSleepDeliveryResult.status !== 200 ||
    recordedSleepDeliveryResult.attempts !== 2 ||
    JSON.stringify(recordedSleepDeliverySleeps) !==
      JSON.stringify([DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS]) ||
    recordedSleepDeliveryCalls.length !== 2 ||
    recordedSleepDeliveryCalls.some(
      (call) =>
        call.url !== DEMO_RECORDED_SLEEP_DELIVERY_URL ||
        call.method !== "POST" ||
        call.body !== JSON.stringify(webhook.payload) ||
        call.signature !== webhook.signature,
    ) ||
    !recordedSleepDeliverySignatureVerified
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook recorded-sleep delivery does not match the pinned shape (scripted 429 with the pinned Retry-After hint then 200, recording sleepImpl must receive exactly the hint clamped to maxRetryDelayMs 5000, result {status: 200, attempts: 2}, two POSTs with byte-identical signed bodies, captured X-Signature verifiable under the demo secret)",
    );
  }
  lines.push(
    "",
    "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
    `  endpoint: ${DEMO_RECORDED_SLEEP_DELIVERY_URL} — the main escrow's signed webhook (eventId ${webhook.payload.eventId}) delivered alone against a rate-limiting endpoint, with a recording sleepImpl instead of the default setTimeout sleep`,
    `  attempt 1: scripted 429 with Retry-After: ${DEMO_RECORDED_SLEEP_RETRY_AFTER} (parsed hint ${DEMO_RECORDED_SLEEP_RETRY_AFTER_MS} ms, clamped to maxRetryDelayMs ${DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS}) -> recorded sleep: [${recordedSleepDeliverySleeps.join(", ")}] ms (the recording sleepImpl received exactly the clamped hint — exponential backoff, here backoffMs ${DEMO_RECORDED_SLEEP_BACKOFF_MS}, never ran, and nothing really waited)`,
    `  delivery: status ${recordedSleepDeliveryResult.status}, attempts ${recordedSleepDeliveryResult.attempts} (the retry after the recorded wait succeeded)`,
    `  wire check: ${recordedSleepDeliveryCalls.length} captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ${recordedSleepDeliverySignatureVerified ? "ok" : "FAILED"}`,
  );

  // --- Dedupe snapshot persistence: exportSnapshot / restore (closing) ---
  // The receiver-dedupe segment above ran entirely in
  // memory: a receiver restart would forget every id
  // inside its TTL and reopen exactly the
  // double-settlement window the store exists to close —
  // at deploy time. Here a FRESH dedupe on the same
  // fixed clock records two fixed ids (each new on first
  // sight, a duplicate on immediate redelivery), exports
  // them with exportSnapshot(), round-trips the snapshot
  // through JSON text — the persistence channel a real
  // receiver writes before shutdown — and restores it
  // with SettlementEventDedupe.restore(): the restored
  // store's counters start at zero (captured before any
  // probe runs), yet both ids still read as duplicates,
  // while a never-seen id reads as new. A detached copy
  // of the snapshot with its version rewritten to 2 is
  // then rejected with the exact invalid-snapshot error.
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: a
  // snapshot that dropped or re-stamped an entry, a
  // restore that reopened the window or carried the
  // counters across, or a tampered version that slipped
  // through would fail the demo itself, not just a test.
  // Only the snapshot's version and entry count are
  // printed — never the full entries. The clock never
  // advances, so zero network, zero randomness, and no
  // wall clock enter the segment.
  const dedupeSnapshotSource = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_DEDUPE_SNAPSHOT_START_MS,
  });
  const dedupeSnapshotFirst = DEMO_DEDUPE_SNAPSHOT_EVENT_IDS.map((eventId) =>
    dedupeSnapshotSource.checkAndRecord(eventId),
  );
  const dedupeSnapshotDuplicate = DEMO_DEDUPE_SNAPSHOT_EVENT_IDS.map(
    (eventId) => dedupeSnapshotSource.checkAndRecord(eventId),
  );
  const dedupeSnapshot = dedupeSnapshotSource.exportSnapshot();
  const dedupeSnapshotRestored = SettlementEventDedupe.restore(
    JSON.parse(JSON.stringify(dedupeSnapshot)) as unknown,
    {
      ttlMs: DEMO_DEDUPE_TTL_MS,
      now: () => DEMO_DEDUPE_SNAPSHOT_START_MS,
    },
  );
  const dedupeSnapshotStatsAfterRestore = dedupeSnapshotRestored.stats();
  const dedupeSnapshotRestoredSeen = DEMO_DEDUPE_SNAPSHOT_EVENT_IDS.map(
    (eventId) => dedupeSnapshotRestored.checkAndRecord(eventId),
  );
  const dedupeSnapshotRestoredUnseen = dedupeSnapshotRestored.checkAndRecord(
    DEMO_DEDUPE_SNAPSHOT_UNSEEN_EVENT_ID,
  );
  let dedupeSnapshotTamperedError = "";
  try {
    SettlementEventDedupe.restore(
      { ...dedupeSnapshot, v: 2 },
      {
        ttlMs: DEMO_DEDUPE_TTL_MS,
        now: () => DEMO_DEDUPE_SNAPSHOT_START_MS,
      },
    );
  } catch (err) {
    dedupeSnapshotTamperedError =
      err instanceof Error ? err.message : String(err);
  }
  if (
    dedupeSnapshotFirst.length !== 2 ||
    dedupeSnapshotFirst.some((seen) => seen !== false) ||
    dedupeSnapshotDuplicate.length !== 2 ||
    dedupeSnapshotDuplicate.some((seen) => seen !== true) ||
    dedupeSnapshot.v !== 1 ||
    dedupeSnapshot.entries.length !==
      DEMO_DEDUPE_SNAPSHOT_ENTRIES.length ||
    dedupeSnapshot.entries.some(
      (entry, i) =>
        entry[0] !== DEMO_DEDUPE_SNAPSHOT_ENTRIES[i]![0] ||
        entry[1] !== DEMO_DEDUPE_SNAPSHOT_ENTRIES[i]![1],
    ) ||
    dedupeSnapshotStatsAfterRestore.size !== 2 ||
    dedupeSnapshotStatsAfterRestore.hits !== 0 ||
    dedupeSnapshotStatsAfterRestore.misses !== 0 ||
    dedupeSnapshotStatsAfterRestore.evictions !== 0 ||
    dedupeSnapshotRestoredSeen.length !== 2 ||
    dedupeSnapshotRestoredSeen.some((seen) => seen !== true) ||
    dedupeSnapshotRestoredUnseen !== false ||
    dedupeSnapshotRestored.size !== 3 ||
    dedupeSnapshotTamperedError !== DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR
  ) {
    throw new Error(
      "demo fixture broken: SettlementEventDedupe snapshot persistence does not match the pinned shape (two ids new then duplicate, snapshot exactly the pinned v1 entries, restored counters at zero, both ids still duplicates and the unseen id new after restore, the v:2 copy rejected with the pinned error)",
    );
  }
  lines.push(
    "",
    "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
    `  source dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms): eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[0]} — checkAndRecord: ${dedupeSnapshotFirst[0]} (new event), again: ${dedupeSnapshotDuplicate[0]} (duplicate); eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[1]} — checkAndRecord: ${dedupeSnapshotFirst[1]} (new event), again: ${dedupeSnapshotDuplicate[1]} (duplicate)`,
    `  exportSnapshot(): v ${dedupeSnapshot.v}, ${dedupeSnapshot.entries.length} entries — only the version and entry count are printed, never the full entries (persist the JSON before shutdown)`,
    `  after JSON round-trip + SettlementEventDedupe.restore(): stats size ${dedupeSnapshotStatsAfterRestore.size}, hits ${dedupeSnapshotStatsAfterRestore.hits}, misses ${dedupeSnapshotStatsAfterRestore.misses}, evictions ${dedupeSnapshotStatsAfterRestore.evictions} — counters restart at zero, the recorded ids do not`,
    `  restored dedupe: eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[0]} — checkAndRecord: ${dedupeSnapshotRestoredSeen[0]} (duplicate — the restart did not reopen the dedupe window); eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[1]} — checkAndRecord: ${dedupeSnapshotRestoredSeen[1]} (duplicate); eventId ${DEMO_DEDUPE_SNAPSHOT_UNSEEN_EVENT_ID} — checkAndRecord: ${dedupeSnapshotRestoredUnseen} (new event, recorded)`,
    `  tampered snapshot rejected: a detached copy with v changed to 2 throws "${dedupeSnapshotTamperedError}" — a corrupt snapshot fails loudly at startup instead of silently disabling deduplication`,
  );

  // --- Dedupe clear: clear() (explicit window reset) ---
  // The snapshot segment above carries the recorded ids
  // across a restart on purpose; this segment shows the
  // deliberate opposite. A FRESH dedupe on the same
  // fixed clock records one fixed id (new on first
  // sight, a duplicate on immediate redelivery, stats
  // captured), then clear() drops every recorded id and
  // resets every observability counter to zero (size and
  // stats captured immediately after, before any probe),
  // and the same id then counts as new again and is
  // re-recorded, its stats counting up from zero. That
  // is the explicit reset a receiver reaches for at key
  // rotation, in test isolation, or at a window reset.
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: a clear
  // that kept an id, left a counter standing, or a
  // re-record that still read as a duplicate would fail
  // the demo itself, not just a test. The clock never
  // advances, so zero network, zero randomness, and no
  // wall clock enter the segment.
  const dedupeClearDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_DEDUPE_CLEAR_START_MS,
  });
  const dedupeClearFirst = dedupeClearDedupe.checkAndRecord(
    DEMO_DEDUPE_CLEAR_EVENT_ID,
  );
  const dedupeClearDuplicate = dedupeClearDedupe.checkAndRecord(
    DEMO_DEDUPE_CLEAR_EVENT_ID,
  );
  const dedupeClearStatsBefore = dedupeClearDedupe.stats();
  dedupeClearDedupe.clear();
  const dedupeClearSizeAfterClear = dedupeClearDedupe.size;
  const dedupeClearStatsAfterClear = dedupeClearDedupe.stats();
  const dedupeClearRerecord = dedupeClearDedupe.checkAndRecord(
    DEMO_DEDUPE_CLEAR_EVENT_ID,
  );
  const dedupeClearStatsAfterRerecord = dedupeClearDedupe.stats();
  if (
    dedupeClearFirst !== false ||
    dedupeClearDuplicate !== true ||
    dedupeClearStatsBefore.size !== 1 ||
    dedupeClearStatsBefore.hits !== 1 ||
    dedupeClearStatsBefore.misses !== 1 ||
    dedupeClearStatsBefore.evictions !== 0 ||
    dedupeClearSizeAfterClear !== 0 ||
    dedupeClearStatsAfterClear.size !== 0 ||
    dedupeClearStatsAfterClear.hits !== 0 ||
    dedupeClearStatsAfterClear.misses !== 0 ||
    dedupeClearStatsAfterClear.evictions !== 0 ||
    dedupeClearRerecord !== false ||
    dedupeClearStatsAfterRerecord.size !== 1 ||
    dedupeClearStatsAfterRerecord.hits !== 0 ||
    dedupeClearStatsAfterRerecord.misses !== 1 ||
    dedupeClearStatsAfterRerecord.evictions !== 0 ||
    dedupeClearDedupe.size !== 1
  ) {
    throw new Error(
      "demo fixture broken: SettlementEventDedupe clear reset does not match the pinned shape (one id new then duplicate with stats 1/1/1/0, clear to size 0 with stats all zero, the same id new again after the clear with stats counting from zero)",
    );
  }
  lines.push(
    "",
    "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
    `  dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms): eventId ${DEMO_DEDUPE_CLEAR_EVENT_ID} — checkAndRecord: ${dedupeClearFirst} (new event), again: ${dedupeClearDuplicate} (duplicate); stats before clear: size ${dedupeClearStatsBefore.size}, hits ${dedupeClearStatsBefore.hits}, misses ${dedupeClearStatsBefore.misses}, evictions ${dedupeClearStatsBefore.evictions}`,
    `  clear(): size ${dedupeClearSizeAfterClear} — stats size ${dedupeClearStatsAfterClear.size}, hits ${dedupeClearStatsAfterClear.hits}, misses ${dedupeClearStatsAfterClear.misses}, evictions ${dedupeClearStatsAfterClear.evictions} (every recorded id dropped, every counter reset to zero)`,
    `  same eventId after clear — checkAndRecord: ${dedupeClearRerecord} (new event again, recorded — the reset reopened the window on purpose); stats after re-record: size ${dedupeClearStatsAfterRerecord.size}, hits ${dedupeClearStatsAfterRerecord.hits}, misses ${dedupeClearStatsAfterRerecord.misses}, evictions ${dedupeClearStatsAfterRerecord.evictions} (counting restarts from zero)`,
  );

  // --- Dedupe capacity eviction: maxEntries LRU eviction ---
  // The snapshot segment carried recorded ids across a
  // restart, the clear segment reset them on purpose; this
  // segment shows the third memory bound of the dedupe:
  // the capacity limit. A dedupe with a tiny
  // `maxEntries: 3` on the same fixed clock records four
  // fixed eventIds in order: the fourth distinct id
  // forces the LRU eviction of the oldest entry (its
  // eviction is counted in `stats().evictions`), and when
  // the evicted id is seen again it counts as a new event
  // — an eviction reopens the dedupe window for that id,
  // which is exactly the memory-vs-duplication trade-off
  // a receiver operator must understand at capacity.
  // An immediate re-record of the first id before the
  // store fills is a duplicate (its LRU recency is
  // refreshed); a `maxEntries: 0` construction is
  // rejected with the exact configuration error.
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: call
  // order [new, duplicate, new, new, new (evicts the
  // oldest), new again (the evicted id, evicting the next
  // oldest)] with stats `{size: 3, hits: 1, misses: 4,
  // evictions: 1}` after the fifth call and `{size: 3,
  // hits: 1, misses: 5, evictions: 2}` after the sixth —
  // a different eviction order, a miscounted eviction, or
  // an accepted maxEntries: 0 would fail the demo itself,
  // not just a test. The clock never advances, so every
  // id stays inside its TTL and the evictions shown are
  // capacity evictions only — zero network, zero
  // randomness, no wall clock.
  const dedupeCapacityDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    maxEntries: DEMO_DEDUPE_CAPACITY_MAX_ENTRIES,
    now: () => DEMO_DEDUPE_CAPACITY_START_MS,
  });
  const [capId1, capId2, capId3, capId4] = DEMO_DEDUPE_CAPACITY_EVENT_IDS;
  const dedupeCapacityVerdicts: boolean[] = [
    dedupeCapacityDedupe.checkAndRecord(capId1), // new
    dedupeCapacityDedupe.checkAndRecord(capId1), // duplicate
    dedupeCapacityDedupe.checkAndRecord(capId2), // new
    dedupeCapacityDedupe.checkAndRecord(capId3), // new (store now full: 3)
    dedupeCapacityDedupe.checkAndRecord(capId4), // new — evicts capId1
  ];
  const dedupeCapacityStatsAfterEviction = dedupeCapacityDedupe.stats();
  const dedupeCapacityEvictedRerecord =
    dedupeCapacityDedupe.checkAndRecord(capId1); // new again — evicts capId2
  dedupeCapacityVerdicts.push(dedupeCapacityEvictedRerecord);
  const dedupeCapacityStatsFinal = dedupeCapacityDedupe.stats();
  let dedupeCapacityInvalidMaxEntriesError = "";
  try {
    new SettlementEventDedupe({ maxEntries: 0 });
  } catch (err) {
    dedupeCapacityInvalidMaxEntriesError =
      err instanceof Error ? err.message : String(err);
  }
  if (
    dedupeCapacityVerdicts.length !== 6 ||
    dedupeCapacityVerdicts.join(",") !== "false,true,false,false,false,false" ||
    dedupeCapacityStatsAfterEviction.size !== 3 ||
    dedupeCapacityStatsAfterEviction.hits !== 1 ||
    dedupeCapacityStatsAfterEviction.misses !== 4 ||
    dedupeCapacityStatsAfterEviction.evictions !== 1 ||
    dedupeCapacityEvictedRerecord !== false ||
    dedupeCapacityStatsFinal.size !== 3 ||
    dedupeCapacityStatsFinal.hits !== 1 ||
    dedupeCapacityStatsFinal.misses !== 5 ||
    dedupeCapacityStatsFinal.evictions !== 2 ||
    dedupeCapacityDedupe.size !== 3 ||
    dedupeCapacityInvalidMaxEntriesError !==
      DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR
  ) {
    throw new Error(
      "demo fixture broken: SettlementEventDedupe capacity eviction does not match the pinned shape (four distinct ids under maxEntries 3 with the oldest evicted at the fourth id and the evicted id new again when seen once more, stats 3/1/4/1 then 3/1/5/2, maxEntries 0 rejected with the pinned configuration error)",
    );
  }
  lines.push(
    "",
    "Dedupe capacity eviction (SettlementEventDedupe maxEntries — bounded memory at the receiver):",
    `  dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms, maxEntries ${DEMO_DEDUPE_CAPACITY_MAX_ENTRIES}): eventId ${capId1} — checkAndRecord: ${dedupeCapacityVerdicts[0]} (new event), again: ${dedupeCapacityVerdicts[1]} (duplicate); eventIds ${capId2}, ${capId3} — checkAndRecord: ${dedupeCapacityVerdicts[2]}, ${dedupeCapacityVerdicts[3]} (new events; the store is now full at 3)`,
    `  eventId ${capId4} — checkAndRecord: ${dedupeCapacityVerdicts[4]} (new event; capacity exceeded, oldest entry ${capId1} evicted by LRU); stats: size ${dedupeCapacityStatsAfterEviction.size}, hits ${dedupeCapacityStatsAfterEviction.hits}, misses ${dedupeCapacityStatsAfterEviction.misses}, evictions ${dedupeCapacityStatsAfterEviction.evictions}`,
    `  evicted eventId ${capId1} seen again — checkAndRecord: ${dedupeCapacityEvictedRerecord} (new event again — the eviction reopened its dedupe window, the next oldest entry ${capId2} evicted in turn); stats: size ${dedupeCapacityStatsFinal.size}, hits ${dedupeCapacityStatsFinal.hits}, misses ${dedupeCapacityStatsFinal.misses}, evictions ${dedupeCapacityStatsFinal.evictions} (bounded memory, visible in the counters)`,
    `  invalid capacity rejected: new SettlementEventDedupe({ maxEntries: 0 }) throws "${dedupeCapacityInvalidMaxEntriesError}"`,
  );

  // --- Subscribe onError routing: subscribe(listener, { onError }) (final closing) ---
  // The subscription segment above used a well-behaved
  // collecting listener; the error path never ran. Here a
  // branch escrow subscribes ONE pinned throwing listener
  // with a collecting onError and runs a short fixed-
  // timestamp chain — FUND, SUBMIT_MILESTONE, VERIFY_PASS:
  // every dispatch succeeds (the throw is caught and
  // swallowed, so dispatch and the audit trail are never
  // broken) and onError receives exactly one report per
  // dispatch, the caught error travelling with its
  // ListenerErrorContext (event / from / to). A probe
  // escrow whose onError ITSELF throws still dispatches
  // successfully — a broken error hook is isolated the
  // same way — and a non-function onError is rejected at
  // subscribe time with the exact invalid-subscribe error,
  // registering nothing. Hand-pinned expectations (see the
  // fixture comment above), asserted HERE, outside the
  // printing: the three reports equal the pinned contexts
  // in order and match the escrow's audit entries seq for
  // seq — a routing that dropped, reordered, or mislabelled
  // a report, or a throw that broke a dispatch, would fail
  // the demo itself, not just a test. Zero network, zero
  // randomness, fixed timestamps throughout.
  const onErrorEscrow = new Escrow(DEMO_ONERROR_ESCROW_ID);
  const onErrorReports: Array<{
    message: string;
    event: EscrowEvent;
    from: EscrowState;
    to: EscrowState;
  }> = [];
  onErrorEscrow.subscribe(
    () => {
      throw new Error(DEMO_ONERROR_LISTENER_ERROR);
    },
    {
      onError: (err, ctx) => {
        onErrorReports.push({
          message: err instanceof Error ? err.message : String(err),
          event: ctx.event,
          from: ctx.from,
          to: ctx.to,
        });
      },
    },
  );
  const onErrorStates: EscrowState[] = [];
  onErrorStates.push(
    onErrorEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
      actor: "sponsor",
      at: DEMO_ONERROR_FUND_AT,
    }),
  );
  onErrorStates.push(
    onErrorEscrow.dispatch(
      "SUBMIT_MILESTONE",
      "Deliverable URLs + IPFS metadata hash",
      undefined,
      { actor: "creator", at: DEMO_ONERROR_SUBMIT_AT },
    ),
  );
  onErrorStates.push(
    onErrorEscrow.dispatch(
      "VERIFY_PASS",
      "KPIs validated by oracle",
      undefined,
      {
        actor: "oracle",
        at: DEMO_ONERROR_VERIFY_AT,
        evidence: DEMO_ONERROR_VERIFY_EVIDENCE,
      },
    ),
  );
  const onErrorProbeEscrow = new Escrow(DEMO_ONERROR_PROBE_ESCROW_ID);
  onErrorProbeEscrow.subscribe(
    () => {
      throw new Error(DEMO_ONERROR_LISTENER_ERROR);
    },
    {
      onError: () => {
        throw new Error("demo error hook blew up");
      },
    },
  );
  const onErrorProbeState = onErrorProbeEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    500,
    { actor: "sponsor", at: DEMO_ONERROR_FUND_AT },
  );
  let onErrorInvalidError = "";
  try {
    onErrorEscrow.subscribe(() => {}, {
      onError: "x" as never,
    });
  } catch (err) {
    onErrorInvalidError = err instanceof Error ? err.message : String(err);
  }
  if (
    onErrorStates.join(",") !== "FUNDED,MILESTONE_SUBMITTED,VERIFIED" ||
    onErrorReports.length !== DEMO_ONERROR_EXPECTED_REPORTS.length ||
    onErrorReports.some((report, i) => {
      const expected = DEMO_ONERROR_EXPECTED_REPORTS[i];
      const entry = onErrorEscrow.history[i];
      return (
        expected === undefined ||
        report.message !== expected.message ||
        report.event !== expected.event ||
        report.from !== expected.from ||
        report.to !== expected.to ||
        entry === undefined ||
        entry.event !== report.event ||
        entry.from !== report.from ||
        entry.to !== report.to
      );
    }) ||
    onErrorEscrow.state !== "VERIFIED" ||
    onErrorEscrow.history.length !== 3 ||
    onErrorProbeState !== "FUNDED" ||
    onErrorProbeEscrow.state !== "FUNDED" ||
    onErrorProbeEscrow.history.length !== 1 ||
    onErrorInvalidError !== DEMO_ONERROR_INVALID_ERROR ||
    onErrorEscrow.listenerCount !== 1
  ) {
    throw new Error(
      "demo fixture broken: Escrow.subscribe onError routing does not match the pinned shape (three successful dispatches to VERIFIED with 3 history entries, one report per dispatch with the pinned message and context matching history, throwing onError swallowed on the probe escrow, non-function onError rejected with the pinned error and nothing registered)",
    );
  }
  lines.push(
    "",
    "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
    `  escrow ${onErrorEscrow.id}: 1 throwing listener + 1 collecting onError — 3 fixed dispatches (FUND, SUBMIT_MILESTONE, VERIFY_PASS) all succeeded: state ${onErrorEscrow.state}, ${onErrorEscrow.history.length} history entries (a throwing listener never breaks dispatch or the audit trail)`,
    `  onError received: ${onErrorReports.length} report(s) — first: "${onErrorReports[0]!.message}" on ${onErrorReports[0]!.event} ${onErrorReports[0]!.from} -> ${onErrorReports[0]!.to} (the error travels with its dispatch context)`,
    `  all contexts: ${onErrorReports.map((r) => `${r.event} ${r.from} -> ${r.to}`).join("; ")}`,
    `  probe escrow ${onErrorProbeEscrow.id}: an onError that itself throws is swallowed too — dispatch FUND still returned ${onErrorProbeState} (${onErrorProbeEscrow.history.length} history entry)`,
    `  non-function onError rejected at subscribe time: "${onErrorInvalidError}" — nothing was registered (listenerCount still ${onErrorEscrow.listenerCount})`,
  );

  // --- Quorum revoke: revoke() vote change (final closing) ---
  // The approval-log segment above narrates that only
  // revoke() removes a signer's entries, but no demo
  // segment ever called it: the change-of-vote semantics
  // lived only in the unit tests and the bench. Here a
  // fresh quorum (2-of-3, same signer ids, fixed clock)
  // collects arb-1 and arb-2 and reaches its threshold;
  // arb-1 then revokes — the count drops to 1, hasQuorum
  // turns false, approvals() is exactly [arb-2], and the
  // audit trail keeps only arb-2's entry — and arb-1
  // re-approves at a later fixed instant, restoring the
  // threshold with the re-voter last in approvals()
  // order. Two failed revokes close the segment: an
  // unknown signer and a signer that never approved
  // (arb-3) are each rejected with their exact error and
  // leave the quorum untouched. Hand-pinned expectations
  // (see the fixture comment above), asserted HERE,
  // outside the printing: a revoke that left the entry in
  // the trail, a re-approval that kept the old order, or
  // a failed revoke that mutated the quorum would fail
  // the demo itself, not just a test. Zero network, zero
  // randomness; the quorum clock is set to fixed instants
  // only.
  let quorumRevokeNowMs = Date.parse(DEMO_REVOKE_FIRST_AT);
  const quorumRevokeQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => quorumRevokeNowMs,
  });
  quorumRevokeQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  quorumRevokeNowMs = Date.parse(DEMO_REVOKE_SECOND_AT);
  quorumRevokeQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const quorumRevokeCountBefore = quorumRevokeQuorum.approvalCount();
  const quorumRevokeHasQuorumBefore = quorumRevokeQuorum.hasQuorum();
  quorumRevokeQuorum.revoke(DEMO_QUORUM_SIGNERS[0]);
  const quorumRevokeCountAfterRevoke = quorumRevokeQuorum.approvalCount();
  const quorumRevokeHasQuorumAfterRevoke = quorumRevokeQuorum.hasQuorum();
  const quorumRevokeApprovalsAfterRevoke = quorumRevokeQuorum.approvals();
  const quorumRevokeLogAfterRevoke = quorumRevokeQuorum.approvalLog();
  quorumRevokeNowMs = Date.parse(DEMO_REVOKE_REAPPROVE_AT);
  quorumRevokeQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  const quorumRevokeCountAfterReapprove = quorumRevokeQuorum.approvalCount();
  const quorumRevokeHasQuorumAfterReapprove = quorumRevokeQuorum.hasQuorum();
  const quorumRevokeApprovalsAfterReapprove = quorumRevokeQuorum.approvals();
  const quorumRevokeLogFinal = quorumRevokeQuorum.approvalLog();
  let quorumRevokeUnknownError = "";
  try {
    quorumRevokeQuorum.revoke(DEMO_REVOKE_UNKNOWN_SIGNER);
  } catch (err) {
    quorumRevokeUnknownError = err instanceof Error ? err.message : String(err);
  }
  let quorumRevokeNotApprovedError = "";
  try {
    quorumRevokeQuorum.revoke(DEMO_QUORUM_SIGNERS[2]);
  } catch (err) {
    quorumRevokeNotApprovedError =
      err instanceof Error ? err.message : String(err);
  }
  const sameStringList = (
    actual: readonly string[],
    expected: readonly string[],
  ): boolean =>
    actual.length === expected.length &&
    actual.every((v, i) => v === expected[i]);
  if (
    quorumRevokeCountBefore !== 2 ||
    quorumRevokeHasQuorumBefore !== true ||
    quorumRevokeCountAfterRevoke !== 1 ||
    quorumRevokeHasQuorumAfterRevoke !== false ||
    !sameStringList(quorumRevokeApprovalsAfterRevoke, [
      DEMO_QUORUM_SIGNERS[1],
    ]) ||
    !sameApprovalEntries(
      quorumRevokeLogAfterRevoke,
      DEMO_REVOKE_LOG_AFTER_REVOKE,
    ) ||
    quorumRevokeCountAfterReapprove !== 2 ||
    quorumRevokeHasQuorumAfterReapprove !== true ||
    !sameStringList(quorumRevokeApprovalsAfterReapprove, [
      DEMO_QUORUM_SIGNERS[1],
      DEMO_QUORUM_SIGNERS[0],
    ]) ||
    !sameApprovalEntries(quorumRevokeLogFinal, DEMO_REVOKE_LOG_FINAL) ||
    quorumRevokeUnknownError !== DEMO_REVOKE_UNKNOWN_ERROR ||
    quorumRevokeNotApprovedError !== DEMO_REVOKE_NOT_APPROVED_ERROR ||
    quorumRevokeQuorum.approvalCount() !== 2 ||
    quorumRevokeQuorum.hasQuorum() !== true
  ) {
    throw new Error(
      "demo fixture broken: quorum revoke does not match the pinned shape (2 counted / quorum before, revoke drops to 1 counted / no quorum with approvals [arb-2] and only arb-2 in the trail, re-approval restores 2 counted / quorum with the re-voter last, unknown-signer and never-approved revokes rejected with the pinned errors and the quorum untouched)",
    );
  }
  lines.push(
    "",
    "Quorum revoke (Quorum.revoke() — a signer changes their vote):",
    `  quorum (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}): approvals at ${DEMO_REVOKE_FIRST_AT} (${DEMO_QUORUM_SIGNERS[0]}) and ${DEMO_REVOKE_SECOND_AT} (${DEMO_QUORUM_SIGNERS[1]}) — approvalCount ${quorumRevokeCountBefore}, hasQuorum: ${quorumRevokeHasQuorumBefore}`,
    `  revoke ${DEMO_QUORUM_SIGNERS[0]}: approvalCount ${quorumRevokeCountAfterRevoke}, hasQuorum: ${quorumRevokeHasQuorumAfterRevoke} — approvals now [${quorumRevokeApprovalsAfterRevoke.join(", ")}], approvalLog keeps ${quorumRevokeLogAfterRevoke.length} entry (revoke removes the signer's entries; expiry never does)`,
    `  re-approve ${DEMO_QUORUM_SIGNERS[0]} at ${DEMO_REVOKE_REAPPROVE_AT}: approvalCount ${quorumRevokeCountAfterReapprove}, hasQuorum: ${quorumRevokeHasQuorumAfterReapprove} — approvals [${quorumRevokeApprovalsAfterReapprove.join(", ")}] (the re-voter sorts last, by latest approval)`,
    `  revoke unknown signer "${DEMO_REVOKE_UNKNOWN_SIGNER}" rejected: "${quorumRevokeUnknownError}"`,
    `  revoke ${DEMO_QUORUM_SIGNERS[2]} (never approved) rejected: "${quorumRevokeNotApprovedError}" — both failed revokes leave the quorum untouched (approvalCount still ${quorumRevokeQuorum.approvalCount()}, hasQuorum: ${quorumRevokeQuorum.hasQuorum()})`,
  );

  // --- Webhook AbortSignal: deliverSettlementWebhook(signal) (final closing) ---
  // Every delivery segment above ran to completion (or
  // retried to completion): the caller's power to CANCEL a
  // delivery lived only in the unit tests. Here the main
  // escrow's signed webhook is delivered twice more, each
  // time with a caller-owned AbortSignal wired into both
  // the in-flight request and the backoff sleep. Shape one
  // is pre-aborted: the controller aborts BEFORE the call,
  // and the delivery throws the pinned abort error with
  // the counting fake fetch never called — zero attempts,
  // exactly the shape a caller cancelling a queued webhook
  // needs. Shape two aborts DURING the backoff sleep: the
  // fake answers 500 on attempt 1 and schedules the abort
  // for the next macrotask from inside the fetch itself;
  // the pending 60-second sleep is rejected the moment the
  // abort lands, the delivery rejects with the same pinned
  // error, and no second fetch ever fires (the timer is
  // cleared, so the demo does not actually wait).
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: a delivery
  // that fetched despite a pre-abort, retried after a
  // backoff abort, or surfaced a different error would fail
  // the demo itself, not just a test. Scripted fakes on
  // `globalThis` only, restored afterwards: zero network,
  // zero real waiting, zero randomness, no wall clock.
  const abortPreController = new AbortController();
  abortPreController.abort();
  let abortPreAbortedFetchCalls = 0;
  const abortPreFetch: typeof fetch = async () => {
    abortPreAbortedFetchCalls += 1;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const originalFetchForAbortPre = globalThis.fetch;
  let abortPreAbortedError = "";
  globalThis.fetch = abortPreFetch;
  try {
    await deliverSettlementWebhook(DEMO_ABORT_PRE_URL, webhook, {
      signal: abortPreController.signal,
    });
  } catch (err) {
    abortPreAbortedError = err instanceof Error ? err.message : String(err);
  } finally {
    globalThis.fetch = originalFetchForAbortPre;
  }
  const abortBackoffController = new AbortController();
  let abortDuringBackoffFetchCalls = 0;
  const abortBackoffFetch: typeof fetch = async () => {
    abortDuringBackoffFetchCalls += 1;
    setTimeout(() => abortBackoffController.abort(), 0);
    return new Response("boom", { status: 500 });
  };
  const originalFetchForAbortBackoff = globalThis.fetch;
  let abortDuringBackoffError = "";
  globalThis.fetch = abortBackoffFetch;
  try {
    await deliverSettlementWebhook(DEMO_ABORT_BACKOFF_URL, webhook, {
      signal: abortBackoffController.signal,
      backoffMs: DEMO_ABORT_BACKOFF_MS,
    });
  } catch (err) {
    abortDuringBackoffError =
      err instanceof Error ? err.message : String(err);
  } finally {
    globalThis.fetch = originalFetchForAbortBackoff;
  }
  if (
    abortPreAbortedError !== DEMO_ABORT_ERROR ||
    abortPreAbortedFetchCalls !== 0 ||
    abortDuringBackoffError !== DEMO_ABORT_ERROR ||
    abortDuringBackoffFetchCalls !== 1
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook AbortSignal does not match the pinned shape (pre-aborted signal throws the pinned abort error with zero fetch calls; abort during the pinned backoff rejects with the same error after exactly one fetch and no retry)",
    );
  }
  lines.push(
    "",
    "Webhook delivery abort (deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network):",
    `  pre-aborted signal: endpoint ${DEMO_ABORT_PRE_URL} — delivery throws "${abortPreAbortedError}" before any request: fake fetch called ${abortPreAbortedFetchCalls} time(s), zero attempts made`,
    `  abort during backoff: endpoint ${DEMO_ABORT_BACKOFF_URL} — attempt 1 answered scripted 500, the caller aborts during the pinned ${DEMO_ABORT_BACKOFF_MS} ms backoff sleep: delivery rejects "${abortDuringBackoffError}", fake fetch called ${abortDuringBackoffFetchCalls} time(s) — no retry fires and the wait never elapses`,
    "  an abort is a caller request to stop, never a retryable failure: neither shape retries, sleeps it off, or reports success",
  );

  // --- Optimistic concurrency: dispatch expectedSeq guard (final closing) ---
  // Two writers that read the same escrow snapshot and
  // then race to dispatch off it are the payment
  // state-machine hazard the `expectedSeq` guard exists
  // for: the caller pins the seq it based its decision
  // on, and a stale pin fails loudly instead of silently
  // advancing a state it never saw. A fresh branch
  // escrow walks the guard in every shape on fixed
  // timestamps: two guarded dispatches whose pins match
  // the current seq advance exactly one entry each; a
  // VERIFY_PASS retried with the now-stale seq-1 pin (the
  // second writer's view) throws the pinned conflict
  // error and leaves state and history untouched; a
  // negative pin and a non-integer pin each throw the
  // pinned validation error — a caller configuration
  // error, checked before the transition itself; and a
  // final VERIFY_PASS with no pin at all succeeds,
  // because omitting the guard preserves the exact
  // pre-guard behavior. Hand-pinned expectations (see
  // the fixture comment above), asserted HERE, outside
  // the printing: a guarded dispatch that appended
  // anything but exactly one entry, a conflict that
  // moved the escrow, or a different error message
  // would fail the demo itself, not just a test. Zero
  // network, zero randomness, fixed timestamps.
  const expectedSeqEscrow = new Escrow(DEMO_EXPECTED_SEQ_ESCROW_ID);
  const expectedSeqFundState = expectedSeqEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_EXPECTED_SEQ_FUND_AT,
      expectedSeq: 0,
    },
  );
  const expectedSeqSeqAfterFund = expectedSeqEscrow.history.length;
  const expectedSeqSubmitState = expectedSeqEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    {
      actor: "creator",
      at: DEMO_EXPECTED_SEQ_SUBMIT_AT,
      expectedSeq: 1,
    },
  );
  const expectedSeqSeqAfterSubmit = expectedSeqEscrow.history.length;
  let expectedSeqStaleError = "";
  try {
    expectedSeqEscrow.dispatch("VERIFY_PASS", undefined, undefined, {
      expectedSeq: 1,
    });
  } catch (err) {
    expectedSeqStaleError =
      err instanceof Error ? err.message : String(err);
  }
  const expectedSeqStateAfterStale = expectedSeqEscrow.state;
  const expectedSeqHistoryLengthAfterStale =
    expectedSeqEscrow.history.length;
  let expectedSeqInvalidNegativeError = "";
  try {
    expectedSeqEscrow.dispatch("VERIFY_PASS", undefined, undefined, {
      expectedSeq: -1,
    });
  } catch (err) {
    expectedSeqInvalidNegativeError =
      err instanceof Error ? err.message : String(err);
  }
  let expectedSeqInvalidFractionError = "";
  try {
    expectedSeqEscrow.dispatch("VERIFY_PASS", undefined, undefined, {
      expectedSeq: 1.5,
    });
  } catch (err) {
    expectedSeqInvalidFractionError =
      err instanceof Error ? err.message : String(err);
  }
  const expectedSeqUnguardedState = expectedSeqEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_EXPECTED_SEQ_VERIFY_AT,
      evidence: DEMO_EXPECTED_SEQ_VERIFY_EVIDENCE,
    },
  );
  const expectedSeqFinalHistoryLength = expectedSeqEscrow.history.length;
  if (
    expectedSeqFundState !== "FUNDED" ||
    expectedSeqSeqAfterFund !== 1 ||
    expectedSeqSubmitState !== "MILESTONE_SUBMITTED" ||
    expectedSeqSeqAfterSubmit !== 2 ||
    expectedSeqStaleError !== DEMO_EXPECTED_SEQ_STALE_ERROR ||
    expectedSeqStateAfterStale !== "MILESTONE_SUBMITTED" ||
    expectedSeqHistoryLengthAfterStale !== 2 ||
    expectedSeqInvalidNegativeError !==
      DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR ||
    expectedSeqInvalidFractionError !==
      DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR ||
    expectedSeqUnguardedState !== "VERIFIED" ||
    expectedSeqFinalHistoryLength !== 3 ||
    expectedSeqEscrow.state !== "VERIFIED"
  ) {
    throw new Error(
      "demo fixture broken: dispatch expectedSeq guard does not match the pinned shape (matching pins advance exactly one entry each, a stale pin throws the pinned conflict and changes nothing, negative and non-integer pins throw the pinned validation errors, and an unguarded dispatch keeps the pre-guard behavior)",
    );
  }
  lines.push(
    "",
    "Optimistic concurrency (dispatch expectedSeq guard on a branch escrow):",
    `  escrow ${expectedSeqEscrow.id}: FUND with expectedSeq 0 (the empty history): -> ${expectedSeqFundState}, seq 0 -> ${expectedSeqSeqAfterFund} (a matching guard advances exactly one entry)`,
    `  SUBMIT_MILESTONE with expectedSeq 1: -> ${expectedSeqSubmitState}, seq 1 -> ${expectedSeqSeqAfterSubmit} (the fresh pin matches again)`,
    `  VERIFY_PASS retried with stale expectedSeq 1 (a second writer still holding the seq-1 snapshot): throws "${expectedSeqStaleError}" — state stays ${expectedSeqStateAfterStale}, history stays ${expectedSeqHistoryLengthAfterStale} entries (nothing appended, nothing overwritten)`,
    `  VERIFY_PASS with expectedSeq -1: throws "${expectedSeqInvalidNegativeError}" (a caller configuration error, checked before the transition)`,
    `  VERIFY_PASS with expectedSeq 1.5: throws "${expectedSeqInvalidFractionError}" (a non-integer pin is rejected the same way)`,
    `  VERIFY_PASS without expectedSeq: -> ${expectedSeqUnguardedState}, seq 2 -> ${expectedSeqFinalHistoryLength} (omitting the guard preserves the pre-guard behavior)`,
  );

  // --- Verify evidence gate: requireVerifyEvidence (final closing) ---
  // VERIFY_PASS is a caller trust decision: nothing in
  // this library verifies an oracle signature, a zk
  // proof, or a TEE attestation. The opt-in
  // `requireVerifyEvidence` flag is the audit guardrail
  // on top of that decision — it makes the caller cite
  // the evidence reference it relied on, recorded
  // verbatim on the audit entry, and refuses the
  // dispatch outright when no reference is given. Two
  // fresh branch escrows walk the gate in every shape
  // on fixed timestamps: the strict escrow
  // (DEMO-ESC-017, flag on) is driven to
  // MILESTONE_SUBMITTED, its evidence-free VERIFY_PASS
  // throws the pinned error and leaves state and
  // history untouched, and the same dispatch carrying
  // the pinned evidence reference then succeeds with
  // the reference on the audit entry; the default
  // escrow (DEMO-ESC-018, flag off) dispatches the
  // same evidence-free VERIFY_PASS successfully,
  // because omitting the flag preserves the exact
  // pre-gate behavior. Hand-pinned expectations (see
  // the fixture comment above), asserted HERE, outside
  // the printing: a rejection that appended anything,
  // a recorded reference that differed, or a default
  // escrow that behaved differently would fail the
  // demo itself, not just a test. Zero network, zero
  // randomness, fixed timestamps.
  const verifyEvidenceEscrow = new Escrow(DEMO_VERIFY_EVIDENCE_ESCROW_ID, {
    requireVerifyEvidence: true,
  });
  verifyEvidenceEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_VERIFY_EVIDENCE_FUND_AT,
    },
  );
  verifyEvidenceEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    {
      actor: "creator",
      at: DEMO_VERIFY_EVIDENCE_SUBMIT_AT,
    },
  );
  let verifyEvidenceError = "";
  try {
    verifyEvidenceEscrow.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, {
      actor: "oracle",
      at: DEMO_VERIFY_EVIDENCE_VERIFY_AT,
    });
  } catch (err) {
    verifyEvidenceError =
      err instanceof Error ? err.message : String(err);
  }
  const verifyEvidenceStateAfterReject = verifyEvidenceEscrow.state;
  const verifyEvidenceHistoryLengthAfterReject =
    verifyEvidenceEscrow.history.length;
  const verifyEvidenceVerifiedState = verifyEvidenceEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_VERIFY_EVIDENCE_VERIFY_AT,
      evidence: DEMO_VERIFY_EVIDENCE_REF,
    },
  );
  const verifyEvidenceRecordedEvidence =
    verifyEvidenceEscrow.history[verifyEvidenceEscrow.history.length - 1]!
      .evidence ?? "";
  const verifyEvidenceDefaultEscrow = new Escrow(
    DEMO_VERIFY_EVIDENCE_DEFAULT_ESCROW_ID,
  );
  verifyEvidenceDefaultEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_VERIFY_EVIDENCE_FUND_AT,
    },
  );
  verifyEvidenceDefaultEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    {
      actor: "creator",
      at: DEMO_VERIFY_EVIDENCE_SUBMIT_AT,
    },
  );
  const verifyEvidenceDefaultState = verifyEvidenceDefaultEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_VERIFY_EVIDENCE_VERIFY_AT,
    },
  );
  if (
    verifyEvidenceError !== DEMO_VERIFY_EVIDENCE_ERROR ||
    verifyEvidenceStateAfterReject !== "MILESTONE_SUBMITTED" ||
    verifyEvidenceHistoryLengthAfterReject !== 2 ||
    verifyEvidenceVerifiedState !== "VERIFIED" ||
    verifyEvidenceRecordedEvidence !== DEMO_VERIFY_EVIDENCE_REF ||
    verifyEvidenceEscrow.state !== "VERIFIED" ||
    verifyEvidenceEscrow.history.length !== 3 ||
    verifyEvidenceDefaultState !== "VERIFIED" ||
    verifyEvidenceDefaultEscrow.history.length !== 3 ||
    "evidence" in
      verifyEvidenceDefaultEscrow.history[
        verifyEvidenceDefaultEscrow.history.length - 1
      ]!
  ) {
    throw new Error(
      "demo fixture broken: requireVerifyEvidence gate does not match the pinned shape (an evidence-free VERIFY_PASS on the strict escrow throws the pinned error and changes nothing, the same dispatch with evidence succeeds and records the reference verbatim, and a default escrow keeps the pre-gate behavior)",
    );
  }
  lines.push(
    "",
    "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
    `  escrow ${verifyEvidenceEscrow.id} (requireVerifyEvidence: true): FUND 10630 -> FUNDED, SUBMIT_MILESTONE -> MILESTONE_SUBMITTED on fixed timestamps (the gate is armed)`,
    `  VERIFY_PASS without evidence: throws "${verifyEvidenceError}" — state stays ${verifyEvidenceStateAfterReject}, history stays ${verifyEvidenceHistoryLengthAfterReject} entries (nothing appended)`,
    `  VERIFY_PASS with evidence "${DEMO_VERIFY_EVIDENCE_REF}": -> ${verifyEvidenceVerifiedState}, evidence recorded verbatim on the audit entry (the library records the caller's reference; it does not verify the oracle or proof itself)`,
    `  escrow ${verifyEvidenceDefaultEscrow.id} (default, flag off): VERIFY_PASS without evidence -> ${verifyEvidenceDefaultState} (omitting the flag preserves the pre-gate behavior)`,
  );

  // --- Settlement and refund reference gates: requireSettlementRef / requireRefundRef (final closing) ---
  // A settlement reference is the reconciliation anchor
  // for a release: the bank transfer ref, chain tx hash,
  // or payout batch id the external ledger files the
  // payment under. A refund reference is the same anchor
  // on the refund side. The opt-in
  // `requireSettlementRef` / `requireRefundRef` flags
  // make the caller cite that reference up front —
  // recorded verbatim on the audit entry — and refuse
  // the dispatch outright when no reference is given.
  // Four fresh branch escrows walk the gates in every
  // shape on fixed timestamps: the strict settlement
  // escrow (DEMO-ESC-041, settlement gate on) is driven
  // to VERIFIED, its reference-free RELEASE throws the
  // pinned error and leaves state and history untouched,
  // a `fromJSON(toJSON())` restore of it throws the
  // same error on a reference-free RELEASE and then
  // releases with the pinned reference, and the
  // original escrow then releases with the same
  // reference; the default settlement escrow
  // (DEMO-ESC-042, flag off) releases without a
  // reference, because omitting the flag preserves the
  // exact pre-gate behavior. The strict refund escrow
  // (DEMO-ESC-043, refund gate on) is driven to
  // DISPUTED, its reference-free ARBITRATE_REFUND
  // throws the pinned error and leaves state and
  // history untouched, a `fromJSON(toJSON())` restore
  // of it throws the same error on a reference-free
  // ARBITRATE_REFUND and then refunds with the pinned
  // reference, and the original escrow then refunds
  // with the same reference; the default refund escrow
  // (DEMO-ESC-044, flag off) refunds without a
  // reference. Hand-pinned expectations (see the
  // fixture comment above), asserted HERE, outside the
  // printing: a rejection that appended anything, a
  // recorded reference that differed, a restored
  // escrow that dropped its gate, or a default escrow
  // that behaved differently would fail the demo
  // itself, not just a test. Zero network, zero
  // randomness, fixed timestamps.
  const settlementRefGateEscrow = new Escrow(
    DEMO_SETTLEMENT_REF_GATE_ESCROW_ID,
    {
      requireSettlementRef: true,
    },
  );
  settlementRefGateEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_SETTLEMENT_REF_GATE_FUND_AT,
    },
  );
  settlementRefGateEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    {
      actor: "creator",
      at: DEMO_SETTLEMENT_REF_GATE_SUBMIT_AT,
    },
  );
  settlementRefGateEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_SETTLEMENT_REF_GATE_VERIFY_AT,
      evidence: DEMO_SETTLEMENT_REF_GATE_VERIFY_EVIDENCE,
    },
  );
  let settlementRefGateError = "";
  try {
    settlementRefGateEscrow.dispatch("RELEASE", "Settlement released", undefined, {
      actor: "treasury",
      at: DEMO_SETTLEMENT_REF_GATE_RELEASE_AT,
    });
  } catch (err) {
    settlementRefGateError =
      err instanceof Error ? err.message : String(err);
  }
  const settlementRefGateStateAfterReject = settlementRefGateEscrow.state;
  const settlementRefGateHistoryLengthAfterReject =
    settlementRefGateEscrow.history.length;
  const settlementRefGateRestoredEscrow = Escrow.fromJSON(
    JSON.parse(JSON.stringify(settlementRefGateEscrow.toJSON())),
  );
  let settlementRefGateRestoredError = "";
  try {
    settlementRefGateRestoredEscrow.dispatch(
      "RELEASE",
      "Settlement released",
      undefined,
      {
        actor: "treasury",
        at: DEMO_SETTLEMENT_REF_GATE_RELEASE_AT,
      },
    );
  } catch (err) {
    settlementRefGateRestoredError =
      err instanceof Error ? err.message : String(err);
  }
  const settlementRefGateRestoredReleasedState =
    settlementRefGateRestoredEscrow.dispatch(
      "RELEASE",
      "Settlement released",
      undefined,
      {
        actor: "treasury",
        at: DEMO_SETTLEMENT_REF_GATE_RELEASE_AT,
        settlementRef: DEMO_SETTLEMENT_REF_GATE_REF,
      },
    );
  const settlementRefGateRestoredRecordedRef =
    settlementRefGateRestoredEscrow.history[
      settlementRefGateRestoredEscrow.history.length - 1
    ]!.settlementRef ?? "";
  const settlementRefGateReleasedState = settlementRefGateEscrow.dispatch(
    "RELEASE",
    "Settlement released",
    undefined,
    {
      actor: "treasury",
      at: DEMO_SETTLEMENT_REF_GATE_RELEASE_AT,
      settlementRef: DEMO_SETTLEMENT_REF_GATE_REF,
    },
  );
  const settlementRefGateRecordedRef =
    settlementRefGateEscrow.history[
      settlementRefGateEscrow.history.length - 1
    ]!.settlementRef ?? "";
  const settlementRefGateDefaultEscrow = new Escrow(
    DEMO_SETTLEMENT_REF_GATE_DEFAULT_ESCROW_ID,
  );
  settlementRefGateDefaultEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_SETTLEMENT_REF_GATE_FUND_AT,
    },
  );
  settlementRefGateDefaultEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    {
      actor: "creator",
      at: DEMO_SETTLEMENT_REF_GATE_SUBMIT_AT,
    },
  );
  settlementRefGateDefaultEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_SETTLEMENT_REF_GATE_VERIFY_AT,
      evidence: DEMO_SETTLEMENT_REF_GATE_VERIFY_EVIDENCE,
    },
  );
  const settlementRefGateDefaultState = settlementRefGateDefaultEscrow.dispatch(
    "RELEASE",
    "Settlement released",
    undefined,
    {
      actor: "treasury",
      at: DEMO_SETTLEMENT_REF_GATE_RELEASE_AT,
    },
  );
  const refundRefGateEscrow = new Escrow(DEMO_REFUND_REF_GATE_ESCROW_ID, {
    requireRefundRef: true,
  });
  refundRefGateEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_REFUND_REF_GATE_FUND_AT,
    },
  );
  refundRefGateEscrow.dispatch("DISPUTE", "Delivery disputed by sponsor", undefined, {
    actor: "sponsor",
    at: DEMO_REFUND_REF_GATE_DISPUTE_AT,
  });
  let refundRefGateError = "";
  try {
    refundRefGateEscrow.dispatch(
      "ARBITRATE_REFUND",
      "Refund arbitrated",
      undefined,
      {
        actor: "arbiter",
        at: DEMO_REFUND_REF_GATE_REFUND_AT,
      },
    );
  } catch (err) {
    refundRefGateError = err instanceof Error ? err.message : String(err);
  }
  const refundRefGateStateAfterReject = refundRefGateEscrow.state;
  const refundRefGateHistoryLengthAfterReject =
    refundRefGateEscrow.history.length;
  const refundRefGateRestoredEscrow = Escrow.fromJSON(
    JSON.parse(JSON.stringify(refundRefGateEscrow.toJSON())),
  );
  let refundRefGateRestoredError = "";
  try {
    refundRefGateRestoredEscrow.dispatch(
      "ARBITRATE_REFUND",
      "Refund arbitrated",
      undefined,
      {
        actor: "arbiter",
        at: DEMO_REFUND_REF_GATE_REFUND_AT,
      },
    );
  } catch (err) {
    refundRefGateRestoredError =
      err instanceof Error ? err.message : String(err);
  }
  const refundRefGateRestoredRefundedState =
    refundRefGateRestoredEscrow.dispatch(
      "ARBITRATE_REFUND",
      "Refund arbitrated",
      undefined,
      {
        actor: "arbiter",
        at: DEMO_REFUND_REF_GATE_REFUND_AT,
        refundRef: DEMO_REFUND_REF_GATE_REF,
      },
    );
  const refundRefGateRestoredRecordedRef =
    refundRefGateRestoredEscrow.history[
      refundRefGateRestoredEscrow.history.length - 1
    ]!.refundRef ?? "";
  const refundRefGateRefundedState = refundRefGateEscrow.dispatch(
    "ARBITRATE_REFUND",
    "Refund arbitrated",
    undefined,
    {
      actor: "arbiter",
      at: DEMO_REFUND_REF_GATE_REFUND_AT,
      refundRef: DEMO_REFUND_REF_GATE_REF,
    },
  );
  const refundRefGateRecordedRef =
    refundRefGateEscrow.history[refundRefGateEscrow.history.length - 1]!
      .refundRef ?? "";
  const refundRefGateDefaultEscrow = new Escrow(
    DEMO_REFUND_REF_GATE_DEFAULT_ESCROW_ID,
  );
  refundRefGateDefaultEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_REFUND_REF_GATE_FUND_AT,
    },
  );
  refundRefGateDefaultEscrow.dispatch("DISPUTE", "Delivery disputed by sponsor", undefined, {
    actor: "sponsor",
    at: DEMO_REFUND_REF_GATE_DISPUTE_AT,
  });
  const refundRefGateDefaultState = refundRefGateDefaultEscrow.dispatch(
    "ARBITRATE_REFUND",
    "Refund arbitrated",
    undefined,
    {
      actor: "arbiter",
      at: DEMO_REFUND_REF_GATE_REFUND_AT,
    },
  );
  if (
    settlementRefGateError !== DEMO_SETTLEMENT_REF_GATE_ERROR ||
    settlementRefGateStateAfterReject !== "VERIFIED" ||
    settlementRefGateHistoryLengthAfterReject !== 3 ||
    settlementRefGateRestoredError !== DEMO_SETTLEMENT_REF_GATE_ERROR ||
    settlementRefGateRestoredEscrow.state !== "RELEASED" ||
    settlementRefGateRestoredEscrow.history.length !== 4 ||
    settlementRefGateRestoredReleasedState !== "RELEASED" ||
    settlementRefGateRestoredRecordedRef !== DEMO_SETTLEMENT_REF_GATE_REF ||
    settlementRefGateReleasedState !== "RELEASED" ||
    settlementRefGateRecordedRef !== DEMO_SETTLEMENT_REF_GATE_REF ||
    settlementRefGateEscrow.state !== "RELEASED" ||
    settlementRefGateEscrow.history.length !== 4 ||
    settlementRefGateDefaultState !== "RELEASED" ||
    settlementRefGateDefaultEscrow.history.length !== 4 ||
    "settlementRef" in
      settlementRefGateDefaultEscrow.history[
        settlementRefGateDefaultEscrow.history.length - 1
      ]! ||
    refundRefGateError !== DEMO_REFUND_REF_GATE_ERROR ||
    refundRefGateStateAfterReject !== "DISPUTED" ||
    refundRefGateHistoryLengthAfterReject !== 2 ||
    refundRefGateRestoredError !== DEMO_REFUND_REF_GATE_ERROR ||
    refundRefGateRestoredEscrow.state !== "REFUNDED" ||
    refundRefGateRestoredEscrow.history.length !== 3 ||
    refundRefGateRestoredRefundedState !== "REFUNDED" ||
    refundRefGateRestoredRecordedRef !== DEMO_REFUND_REF_GATE_REF ||
    refundRefGateRefundedState !== "REFUNDED" ||
    refundRefGateRecordedRef !== DEMO_REFUND_REF_GATE_REF ||
    refundRefGateEscrow.state !== "REFUNDED" ||
    refundRefGateEscrow.history.length !== 3 ||
    refundRefGateDefaultState !== "REFUNDED" ||
    refundRefGateDefaultEscrow.history.length !== 3 ||
    "refundRef" in
      refundRefGateDefaultEscrow.history[
        refundRefGateDefaultEscrow.history.length - 1
      ]!
  ) {
    throw new Error(
      "demo fixture broken: settlement/refund reference gates do not match the pinned shape (a reference-free RELEASE on the strict settlement escrow throws the pinned error and changes nothing, a snapshot restore of it throws the same error and then releases with the pinned reference, the original releases with the same reference, a default escrow releases without a reference, and the refund side mirrors all four shapes for ARBITRATE_REFUND)",
    );
  }
  lines.push(
    "",
    "Settlement and refund reference gates (EscrowOptions.requireSettlementRef / requireRefundRef on branch escrows):",
    `  escrow ${settlementRefGateEscrow.id} (requireSettlementRef: true): FUND 10630 -> FUNDED, SUBMIT_MILESTONE -> MILESTONE_SUBMITTED, VERIFY_PASS -> VERIFIED on fixed timestamps (the settlement gate is armed)`,
    `  RELEASE without settlementRef: throws "${settlementRefGateError}" — state stays ${settlementRefGateStateAfterReject}, history stays ${settlementRefGateHistoryLengthAfterReject} entries (nothing appended)`,
    `  RELEASE with settlementRef "${DEMO_SETTLEMENT_REF_GATE_REF}": -> ${settlementRefGateReleasedState}, reference recorded verbatim on the audit entry (the reference names the external transfer; the library does not verify the transfer happened)`,
    `  snapshot round-trip: Escrow.fromJSON(toJSON()) still refuses a reference-free RELEASE with the same error, then releases with "${DEMO_SETTLEMENT_REF_GATE_REF}" -> ${settlementRefGateRestoredReleasedState} (the gate survives the snapshot)`,
    `  escrow ${settlementRefGateDefaultEscrow.id} (default, flag off): RELEASE without settlementRef -> ${settlementRefGateDefaultState} (omitting the flag preserves the pre-gate behavior)`,
    `  escrow ${refundRefGateEscrow.id} (requireRefundRef: true): FUND 10630 -> FUNDED, DISPUTE -> DISPUTED on fixed timestamps (the refund gate is armed)`,
    `  ARBITRATE_REFUND without refundRef: throws "${refundRefGateError}" — state stays ${refundRefGateStateAfterReject}, history stays ${refundRefGateHistoryLengthAfterReject} entries (nothing appended)`,
    `  ARBITRATE_REFUND with refundRef "${DEMO_REFUND_REF_GATE_REF}": -> ${refundRefGateRefundedState}, reference recorded verbatim on the audit entry (the reference names the external refund; the library does not verify the refund happened)`,
    `  snapshot round-trip: Escrow.fromJSON(toJSON()) still refuses a reference-free ARBITRATE_REFUND with the same error, then refunds with "${DEMO_REFUND_REF_GATE_REF}" -> ${refundRefGateRestoredRefundedState} (the gate survives the snapshot)`,
    `  escrow ${refundRefGateDefaultEscrow.id} (default, flag off): ARBITRATE_REFUND without refundRef -> ${refundRefGateDefaultState} (omitting the flag preserves the pre-gate behavior)`,
  );

  // --- Keyed audit chain: verifyHistoryChain auditKey (final closing) ---
  // The main escrow's audit chain above is the UNKEYED
  // form: plain SHA-256 links are tamper evidence, but
  // anyone who rewrites the whole log can recompute
  // them. The opt-in keyed mode is the upgrade to a
  // real MAC: an escrow constructed with
  // `EscrowOptions.auditKey` links every entry with
  // HMAC-SHA256 under that key, so a full-log rewrite
  // is detected without the key. One fresh branch
  // escrow walks the keyed chain in every shape on
  // fixed timestamps: the full lifecycle lands on
  // RELEASED with 4 HMAC-linked entries; the correct
  // key verifies; a wrong key and no key at all both
  // fail closed (the two modes reject each other); a
  // detached copy with its middle entry's note
  // rewritten fails even under the correct key; and
  // the escrow's own history still verifies after the
  // tamper check. The key is per-instance
  // configuration — never written into snapshots —
  // and key management stays the caller's problem.
  // Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: a
  // keyed chain that verified keylessly, under a wrong
  // key, or after a rewrite would fail the demo
  // itself, not just a test. Zero network, zero
  // randomness, fixed timestamps.
  const auditKeyEscrow = new Escrow(DEMO_AUDIT_KEY_ESCROW_ID, {
    auditKey: DEMO_AUDIT_KEY,
  });
  auditKeyEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_AUDIT_KEY_FUND_AT,
    },
  );
  auditKeyEscrow.dispatch(
    "SUBMIT_MILESTONE",
    DEMO_AUDIT_KEY_SUBMIT_NOTE,
    undefined,
    {
      actor: "creator",
      at: DEMO_AUDIT_KEY_SUBMIT_AT,
    },
  );
  auditKeyEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_AUDIT_KEY_VERIFY_AT,
      evidence: DEMO_AUDIT_KEY_VERIFY_EVIDENCE,
    },
  );
  auditKeyEscrow.dispatch(
    "RELEASE",
    "Verification passed — release funds",
    undefined,
    {
      actor: "system",
      at: DEMO_AUDIT_KEY_RELEASE_AT,
    },
  );
  const auditKeyHistoryLength = auditKeyEscrow.history.length;
  const auditKeyChainVerified = verifyHistoryChain(
    auditKeyEscrow.history,
    DEMO_AUDIT_KEY,
  );
  const auditKeyWrongKeyVerified = verifyHistoryChain(
    auditKeyEscrow.history,
    DEMO_AUDIT_WRONG_KEY,
  );
  const auditKeyNoKeyVerified = verifyHistoryChain(auditKeyEscrow.history);
  const auditKeyTamperedHistory = auditKeyEscrow.history.map((entry) => ({
    ...entry,
  }));
  const auditKeyTamperedEntry = auditKeyTamperedHistory[1];
  if (
    auditKeyTamperedEntry === undefined ||
    auditKeyTamperedEntry.event !== "SUBMIT_MILESTONE"
  ) {
    throw new Error(
      "demo fixture broken: keyed history has no SUBMIT_MILESTONE middle entry",
    );
  }
  auditKeyTamperedEntry.note = DEMO_AUDIT_KEY_TAMPERED_NOTE;
  const auditKeyTamperedNote = auditKeyTamperedEntry.note;
  const auditKeyTamperedVerified = verifyHistoryChain(
    auditKeyTamperedHistory,
    DEMO_AUDIT_KEY,
  );
  const auditKeyRecheckVerified = verifyHistoryChain(
    auditKeyEscrow.history,
    DEMO_AUDIT_KEY,
  );
  if (
    auditKeyEscrow.state !== "RELEASED" ||
    auditKeyHistoryLength !== 4 ||
    auditKeyChainVerified !== true ||
    auditKeyWrongKeyVerified !== false ||
    auditKeyNoKeyVerified !== false ||
    auditKeyTamperedVerified !== false ||
    auditKeyTamperedNote !== DEMO_AUDIT_KEY_TAMPERED_NOTE ||
    auditKeyRecheckVerified !== true ||
    auditKeyEscrow.history[0]!.prevHash !== GENESIS_PREV_HASH ||
    auditKeyEscrow.history.some(
      (entry, i) =>
        i > 0 &&
        entry.prevHash !== auditKeyEscrow.history[i - 1]!.hash,
    )
  ) {
    throw new Error(
      "demo fixture broken: verifyHistoryChain auditKey does not match the pinned shape (the correct key verifies the intact keyed chain, a wrong key and no key both fail closed, a rewritten middle entry fails even under the correct key, and the escrow's own history is untouched)",
    );
  }
  lines.push(
    "",
    "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
    `  escrow ${auditKeyEscrow.id} (auditKey set): FUND 10630 -> FUNDED, SUBMIT_MILESTONE -> MILESTONE_SUBMITTED, VERIFY_PASS -> VERIFIED, RELEASE -> RELEASED on fixed timestamps (${auditKeyHistoryLength} entries, every hash an HMAC-SHA256 link under the pinned key)`,
    `  verifyHistoryChain(history, auditKey): ${auditKeyChainVerified} (the correct key recomputes every HMAC link)`,
    `  verifyHistoryChain(history, wrong key): ${auditKeyWrongKeyVerified} (a wrong key recomputes nothing — fail-closed)`,
    `  verifyHistoryChain(history) without a key: ${auditKeyNoKeyVerified} (a keyed chain never verifies keylessly — the two modes fail closed against each other)`,
    `  tampered copy: SUBMIT_MILESTONE note rewritten to "${auditKeyTamperedNote}" — verifyHistoryChain(tampered, auditKey): ${auditKeyTamperedVerified} (tamper detected even for the key holder: the stored HMAC no longer recomputes)`,
    `  original history after the tamper check: verifyHistoryChain: ${auditKeyRecheckVerified} (detached copy — the escrow's own history is untouched; the demo key is a printed placeholder, not a real secret)`,
  );

  // --- Batch settlement reports over keyed audit chains: buildSettlementReports with per-escrow auditKey (final closing) ---
  // The batch section above ran over unkeyed histories
  // and the keyed-chain section above verified one
  // keyed history in isolation — but a day-end batch
  // mixes both, and the question the batch reader
  // actually faces is per-item: does each escrow
  // report under ITS OWN key mode, and does one
  // wrong key poison only its own entry? Three fresh
  // inputs, identical except for key mode: the
  // DEMO-ESC-019 keyed escrow reported under the
  // correct key, a new unkeyed escrow reported with
  // no key, and a new keyed escrow reported under
  // the wrong key. The batch wrapper delegates to
  // `buildSettlementReport` unchanged, so the wrong
  // key fails closed exactly as the single-report
  // path does — the entry lands as {escrowId, error}
  // and never blocks the reports around it — and
  // `summarizeSettlementReports` counts the error
  // while summing money over the successful reports
  // only. Hand-pinned expectations (see the fixture
  // comment above), asserted HERE, outside the
  // printing: a wrong-key entry that produced a
  // report, or an error entry leaking into the money
  // totals, would fail the demo itself, not just a
  // test. Zero network, zero randomness, fixed
  // timestamps.
  const keyedBatchUnkeyedEscrow = new Escrow(
    DEMO_KEYED_BATCH_UNKEYED_ESCROW_ID,
  );
  keyedBatchUnkeyedEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_KEYED_BATCH_FUND_AT,
    },
  );
  keyedBatchUnkeyedEscrow.dispatch(
    "SUBMIT_MILESTONE",
    DEMO_AUDIT_KEY_SUBMIT_NOTE,
    undefined,
    {
      actor: "creator",
      at: DEMO_KEYED_BATCH_SUBMIT_AT,
    },
  );
  keyedBatchUnkeyedEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_KEYED_BATCH_VERIFY_AT,
    },
  );
  keyedBatchUnkeyedEscrow.dispatch(
    "RELEASE",
    "Verification passed — release funds",
    undefined,
    {
      actor: "system",
      at: DEMO_KEYED_BATCH_RELEASE_AT,
    },
  );
  const keyedBatchWrongKeyEscrow = new Escrow(
    DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID,
    {
      auditKey: DEMO_AUDIT_KEY,
    },
  );
  keyedBatchWrongKeyEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    {
      actor: "sponsor",
      at: DEMO_KEYED_BATCH_FUND_AT,
    },
  );
  keyedBatchWrongKeyEscrow.dispatch(
    "SUBMIT_MILESTONE",
    DEMO_AUDIT_KEY_SUBMIT_NOTE,
    undefined,
    {
      actor: "creator",
      at: DEMO_KEYED_BATCH_SUBMIT_AT,
    },
  );
  keyedBatchWrongKeyEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs validated by oracle",
    undefined,
    {
      actor: "oracle",
      at: DEMO_KEYED_BATCH_VERIFY_AT,
    },
  );
  keyedBatchWrongKeyEscrow.dispatch(
    "RELEASE",
    "Verification passed — release funds",
    undefined,
    {
      actor: "system",
      at: DEMO_KEYED_BATCH_RELEASE_AT,
    },
  );
  const keyedBatchResults = buildSettlementReports([
    {
      escrowId: auditKeyEscrow.id,
      history: auditKeyEscrow.history,
      finalState: auditKeyEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
      auditKey: DEMO_AUDIT_KEY,
    },
    {
      escrowId: keyedBatchUnkeyedEscrow.id,
      history: keyedBatchUnkeyedEscrow.history,
      finalState: keyedBatchUnkeyedEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    },
    {
      escrowId: keyedBatchWrongKeyEscrow.id,
      history: keyedBatchWrongKeyEscrow.history,
      finalState: keyedBatchWrongKeyEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
      auditKey: DEMO_AUDIT_WRONG_KEY,
    },
  ]);
  const keyedBatchSummary = summarizeSettlementReports(keyedBatchResults);
  const keyedBatchWrongKeyError = `cannot build settlement report for ${DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID}: audit history hash chain is broken or mixes chained and hashless entries (an entry was tampered with, deleted, or reordered)`;
  if (
    keyedBatchResults.length !== 3 ||
    keyedBatchResults[0]?.report?.outcome !== "released" ||
    keyedBatchResults[0]?.report?.deposit.deposit !== 10630 ||
    keyedBatchResults[1]?.report?.outcome !== "released" ||
    keyedBatchResults[1]?.report?.deposit.deposit !== 10630 ||
    keyedBatchResults[2]?.report !== undefined ||
    keyedBatchResults[2]?.error !== keyedBatchWrongKeyError ||
    keyedBatchSummary.total !== 3 ||
    keyedBatchSummary.reports !== 2 ||
    keyedBatchSummary.errors !== 1 ||
    keyedBatchSummary.outcomes.released !== 2 ||
    keyedBatchSummary.outcomes.refunded !== 0 ||
    keyedBatchSummary.outcomes.expired !== 0 ||
    keyedBatchSummary.totalDeposit !== 21260 ||
    keyedBatchSummary.totalInflow !== 21260 ||
    keyedBatchSummary.totalOutflow !== 21260 ||
    keyedBatchSummary.totalRemaining !== 0 ||
    keyedBatchSummary.balanced !== true
  ) {
    throw new Error(
      "demo fixture broken: keyed batch settlement does not match the pinned shape (the correct-key and unkeyed escrows each report released at 10630, the wrong-key escrow is an isolated error, and the summary sums only the two successful reports)",
    );
  }
  lines.push(
    "",
    "Batch settlement reports over keyed audit chains (buildSettlementReports with per-escrow auditKey):",
    `  ${auditKeyEscrow.id} (keyed, correct key): report — outcome released, deposit 10630, balanced true`,
    `  ${keyedBatchUnkeyedEscrow.id} (unkeyed, no key): report — outcome released, deposit 10630, balanced true`,
    `  ${keyedBatchWrongKeyEscrow.id} (keyed, wrong key): error — ${keyedBatchWrongKeyError}`,
    `  summary: ${keyedBatchSummary.total} escrows — ${keyedBatchSummary.reports} reports, ${keyedBatchSummary.errors} error (released ${keyedBatchSummary.outcomes.released}, refunded ${keyedBatchSummary.outcomes.refunded}, expired ${keyedBatchSummary.outcomes.expired})`,
    `  summary totals: deposit ${keyedBatchSummary.totalDeposit}, inflow ${keyedBatchSummary.totalInflow}, outflow ${keyedBatchSummary.totalOutflow}, remaining ${keyedBatchSummary.totalRemaining} — ${keyedBatchSummary.balanced ? "balanced ✓" : "UNBALANCED ✗"} (the error entry contributes nothing to any total)`,
    `  summary parties: ${keyedBatchSummary.parties.map((p) => `${p.party} net ${p.net}`).join(", ")}`,
  );

  // --- Webhook delivery timeout: deliverSettlementWebhook timeoutMs (final closing) ---
  // Every delivery segment above answered promptly (or
  // was cancelled by the caller): a SLOW endpoint that
  // never answers — the failure the per-attempt
  // `timeoutMs` bound exists for — lived only in the
  // unit tests. Here the main escrow's signed webhook is
  // delivered three more times against scripted fake
  // `fetch` seams installed on `globalThis` for this
  // segment only (the original restored afterwards).
  // Shape one hangs: the fake only ever rejects when its
  // request signal aborts, so with the pinned short
  // `timeoutMs` and `retries: 0` the per-attempt timeout
  // is the only thing that can end the attempt — the
  // delivery fails after exactly 1 attempt with the
  // pinned timeout text as its last cause, and the fake
  // is called exactly once. Shape two is configuration:
  // `timeoutMs: 0` throws the pinned configuration error
  // before any request, with the counting fake never
  // called. Shape three is the control: under the
  // generous pinned timeout an immediately-200 fake
  // delivers successfully with the unchanged
  // `{status: 200, attempts: 1}` shape. Hand-pinned
  // expectations (see the fixture comment above),
  // asserted HERE, outside the printing: a delivery that
  // hung past its timeout, retried despite `retries: 0`,
  // fetched despite the illegal value, or changed its
  // success shape would fail the demo itself, not just a
  // test. Honest limit: the timeout wait is the object
  // under test and is the pinned short duration — no
  // elapsed-time (wall-clock) assertion is made, and no
  // duration is printed, so the output stays
  // byte-identical across runs. Zero real network, zero
  // randomness.
  let timeoutDeliveryFetchCalls = 0;
  const timeoutHangingFetch: typeof fetch = async (_input, init) => {
    timeoutDeliveryFetchCalls += 1;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === null || signal === undefined) {
        reject(new Error("demo hanging fetch received no request signal"));
        return;
      }
      if (signal.aborted) {
        reject(new Error("demo hanging fetch aborted"));
        return;
      }
      signal.addEventListener(
        "abort",
        () => reject(new Error("demo hanging fetch aborted")),
        { once: true },
      );
    });
  };
  const originalFetchForTimeout = globalThis.fetch;
  let timeoutDeliveryError = "";
  globalThis.fetch = timeoutHangingFetch;
  try {
    await deliverSettlementWebhook(DEMO_TIMEOUT_URL, webhook, {
      timeoutMs: DEMO_TIMEOUT_MS,
      retries: 0,
    });
  } catch (err) {
    timeoutDeliveryError = err instanceof Error ? err.message : String(err);
  } finally {
    globalThis.fetch = originalFetchForTimeout;
  }
  let timeoutInvalidFetchCalls = 0;
  const timeoutCountingFetch: typeof fetch = async () => {
    timeoutInvalidFetchCalls += 1;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const originalFetchForTimeoutInvalid = globalThis.fetch;
  let timeoutInvalidError = "";
  globalThis.fetch = timeoutCountingFetch;
  try {
    await deliverSettlementWebhook(DEMO_TIMEOUT_URL, webhook, {
      timeoutMs: 0,
      retries: 0,
    });
  } catch (err) {
    timeoutInvalidError = err instanceof Error ? err.message : String(err);
  } finally {
    globalThis.fetch = originalFetchForTimeoutInvalid;
  }
  let timeoutOkFetchCalls = 0;
  const timeoutOkFetch: typeof fetch = async () => {
    timeoutOkFetchCalls += 1;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const originalFetchForTimeoutOk = globalThis.fetch;
  let timeoutOkResult: WebhookDeliveryResult;
  globalThis.fetch = timeoutOkFetch;
  try {
    timeoutOkResult = await deliverSettlementWebhook(DEMO_TIMEOUT_OK_URL, webhook, {
      timeoutMs: DEMO_TIMEOUT_GENEROUS_MS,
      retries: 0,
    });
  } finally {
    globalThis.fetch = originalFetchForTimeoutOk;
  }
  if (
    timeoutDeliveryError !== DEMO_TIMEOUT_DELIVERY_ERROR ||
    timeoutDeliveryFetchCalls !== 1 ||
    timeoutInvalidError !== DEMO_TIMEOUT_INVALID_ERROR ||
    timeoutInvalidFetchCalls !== 0 ||
    timeoutOkResult.status !== 200 ||
    timeoutOkResult.attempts !== 1 ||
    timeoutOkFetchCalls !== 1
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook timeoutMs does not match the pinned shape (hanging fetch with the pinned short timeout and retries 0 fails after exactly 1 attempt with the pinned timeout text and exactly 1 fetch call, timeoutMs 0 throws the pinned configuration error with zero fetch calls, and a generous timeout over an immediate 200 resolves {status: 200, attempts: 1} after exactly 1 fetch call)",
    );
  }
  lines.push(
    "",
    "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
    `  timed out: endpoint ${DEMO_TIMEOUT_URL} never answers (the hanging fake fetch only rejects on abort), timeoutMs ${DEMO_TIMEOUT_MS} ms, retries 0 — delivery fails "${timeoutDeliveryError}": fake fetch called ${timeoutDeliveryFetchCalls} time(s), exactly 1 attempt`,
    `  illegal timeoutMs 0: delivery throws "${timeoutInvalidError}" before any request: fake fetch called ${timeoutInvalidFetchCalls} time(s)`,
    `  generous timeout: endpoint ${DEMO_TIMEOUT_OK_URL} answers 200 immediately, timeoutMs ${DEMO_TIMEOUT_GENEROUS_MS} ms — result: status ${timeoutOkResult.status}, attempts ${timeoutOkResult.attempts} (the success shape is unchanged under a generous timeout), fake fetch called ${timeoutOkFetchCalls} time(s)`,
    "  a timeout is a per-attempt bound, handled by the retry policy like any network error: the pinned short wait above is the object under test itself — no elapsed time is asserted or printed",
  );

  // --- Idempotency-Key header: deliverSettlementWebhook retry (closing) ---
  // The X-Event-Id segment proved the vendor header
  // survives a genuine retry, but no demo delivery ever
  // showed the standard payment-gateway header receivers
  // deduplicate on: `Idempotency-Key`. Here the main
  // escrow's signed webhook is delivered for real over
  // HTTP to a loopback server (ephemeral port, path
  // pinned above — the port itself is never printed, so
  // the output stays byte-identical across runs). The
  // loopback endpoint answers 500 on the first attempt
  // and 200 on the retry, so the delivery resolves
  // {status: 200, attempts: 2} through a genuine retry,
  // not a scripted fake. Hand-pinned expectations (see
  // the fixture comment above), asserted HERE, outside
  // the printing: both captured requests carry
  // Idempotency-Key exactly equal to the body's
  // eventId — the header does not drift across the
  // retry, so a retried delivery is not mistaken for a
  // second event — and both carry X-Event-Id equal to
  // that same body eventId, so the two headers coexist
  // on one wire keyed to the one logical event. A
  // delivery that minted a fresh key per attempt would
  // fail the demo itself. `backoffMs: 0` keeps the
  // retry wait at zero and `allowInsecureHttp: true`
  // is the explicit loopback opt-out (plaintext is
  // refused by default).
  const idempotencyHeaderRetryCalls: Array<{
    path: string;
    status: number;
    idempotencyKeyHeader: string;
    eventIdHeader: string;
    body: string;
    bodyEventId: string;
  }> = [];
  const idempotencyHeaderServer = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      let bodyEventId = "";
      try {
        const parsed = JSON.parse(body) as { eventId?: unknown };
        bodyEventId =
          typeof parsed.eventId === "string" ? parsed.eventId : "";
      } catch {
        bodyEventId = "";
      }
      const idempotencyKeyHeader = String(
        req.headers["idempotency-key"] ?? "",
      );
      const eventIdHeader = String(req.headers["x-event-id"] ?? "");
      if (req.url === DEMO_IDEMPOTENCY_HEADER_RETRY_PATH) {
        const status =
          DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES[
            Math.min(
              idempotencyHeaderRetryCalls.length,
              DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES.length - 1,
            )
          ]!;
        idempotencyHeaderRetryCalls.push({
          path: DEMO_IDEMPOTENCY_HEADER_RETRY_PATH,
          status,
          idempotencyKeyHeader,
          eventIdHeader,
          body,
          bodyEventId,
        });
        res.writeHead(status, { "content-type": "application/json" });
        res.end(status === 200 ? "{}" : "boom");
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    })();
  });
  await new Promise<void>((resolve, reject) => {
    idempotencyHeaderServer.once("error", reject);
    idempotencyHeaderServer.listen(0, "127.0.0.1", () => resolve());
  });
  const idempotencyHeaderAddress = idempotencyHeaderServer.address();
  if (
    idempotencyHeaderAddress === null ||
    typeof idempotencyHeaderAddress === "string"
  ) {
    idempotencyHeaderServer.close();
    throw new Error(
      "demo fixture broken: Idempotency-Key loopback server did not bind to a TCP port",
    );
  }
  const idempotencyHeaderBase = `http://127.0.0.1:${idempotencyHeaderAddress.port}`;
  let idempotencyHeaderRetryResult: WebhookDeliveryResult;
  try {
    idempotencyHeaderRetryResult = await deliverSettlementWebhook(
      `${idempotencyHeaderBase}${DEMO_IDEMPOTENCY_HEADER_RETRY_PATH}`,
      webhook,
      { backoffMs: 0, allowInsecureHttp: true },
    );
  } finally {
    idempotencyHeaderServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      idempotencyHeaderServer.close(() => resolve());
    });
  }
  if (
    idempotencyHeaderRetryResult.status !== 200 ||
    idempotencyHeaderRetryResult.attempts !== 2 ||
    idempotencyHeaderRetryCalls.length !== 2 ||
    idempotencyHeaderRetryCalls.some(
      (call, i) =>
        call.path !== DEMO_IDEMPOTENCY_HEADER_RETRY_PATH ||
        call.status !== DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES[i] ||
        call.idempotencyKeyHeader !== DEMO_WEBHOOK_EVENT_ID ||
        call.eventIdHeader !== DEMO_WEBHOOK_EVENT_ID ||
        call.bodyEventId !== DEMO_WEBHOOK_EVENT_ID ||
        call.body !== JSON.stringify(webhook.payload),
    )
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook Idempotency-Key header does not match the pinned shape (loopback 500 then 200, result {status: 200, attempts: 2}, both attempts' Idempotency-Key equal to the body eventId, both attempts' X-Event-Id equal to that same body eventId, bodies byte-identical)",
    );
  }
  lines.push(
    "",
    "Settlement webhook Idempotency-Key header (deliverSettlementWebhook retry over a loopback server):",
    `  retry: the main escrow's signed webhook (body eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered to ${DEMO_IDEMPOTENCY_HEADER_RETRY_PATH} — attempt 1 answered 500, attempt 2 answered 200; result: status ${idempotencyHeaderRetryResult.status}, attempts ${idempotencyHeaderRetryResult.attempts} (succeeded after exactly one retry, backoffMs 0 — no real waiting)`,
    `  retry wire check: ${idempotencyHeaderRetryCalls.length} captured POSTs — the Idempotency-Key header on attempt 1 and on the retry are both ${DEMO_WEBHOOK_EVENT_ID}, identical to each other and to the body eventId on both attempts`,
    `  coexistence: the same 2 captured POSTs also carry X-Event-Id ${DEMO_WEBHOOK_EVENT_ID} = body eventId ${DEMO_WEBHOOK_EVENT_ID} — the standard idempotency header and the vendor header travel on one wire, both keyed to the one logical event, so a receiver deduplicating on either header sees the same key`,
    "  note: the header is a transport hint only — it is NOT covered by the signature, so a receiver verifies the signature first and then trusts the body's eventId, never the header, as the deduplication key",
  );

  // --- Fan-out limits: deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs (closing) ---
  // The fan-out segment above proved one logical event reaches
  // every endpoint, and the unit tests proved the two fan-out
  // guards - but no demo segment ever showed them: a caller
  // reading the demo learned the fan-out shape and never saw
  // the cap that keeps one settlement event from turning into
  // an endpoint explosion, nor the wall-clock budget that keeps
  // one hanging endpoint from holding the whole fan-out open.
  // Here the main escrow's report is fanned out over a real
  // loopback server (ephemeral port, paths pinned above - the
  // port itself is never printed, so the output stays
  // byte-identical across runs). Shape one is the cap: 3
  // endpoints under `maxEndpoints: 2` throw the pinned
  // configuration error before any request, so the loopback
  // server records 0 requests. Shape two is the deadline:
  // the same report goes to one fast endpoint and one endpoint
  // that never answers, under `overallDeadlineMs: 1000` with a
  // 10,000 ms per-attempt timeout and `retries: 0` - so the
  // deadline, not the per-attempt timeout, is the only thing
  // that can stop the hanging delivery, and no retry can
  // mask it. Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: the cap error
  // equals the pinned text and the server recorded 0 requests
  // at that point; the deadline call then records exactly one
  // fast and one hanging request and no second fast request,
  // the fast result is `{ok: true, attempts: 1, status: 200}`,
  // the hanging result is `{ok: false, attempts: 1}` with the
  // pinned deadline error, and the aggregate reads delivered
  // 1 / failed 1 with `deadlineExceeded: true`. A cap that
  // fetched, a deadline that waited out the per-attempt
  // timeout, or a completed endpoint dropped by the deadline
  // would fail the demo itself. Honest limit: the 1000 ms
  // deadline is the object under test - no elapsed time is
  // asserted or printed.
  const fanoutLimitCalls: Array<{ path: string }> = [];
  const fanoutLimitServer = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const path = req.url ?? "";
      if (
        path === DEMO_FANOUT_LIMIT_FAST_A_PATH ||
        path === DEMO_FANOUT_LIMIT_FAST_B_PATH
      ) {
        fanoutLimitCalls.push({ path });
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      if (path === DEMO_FANOUT_LIMIT_HANG_PATH) {
        fanoutLimitCalls.push({ path });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    })();
  });
  await new Promise<void>((resolve, reject) => {
    fanoutLimitServer.once("error", reject);
    fanoutLimitServer.listen(0, "127.0.0.1", () => resolve());
  });
  const fanoutLimitAddress = fanoutLimitServer.address();
  if (
    fanoutLimitAddress === null ||
    typeof fanoutLimitAddress === "string"
  ) {
    fanoutLimitServer.close();
    throw new Error(
      "demo fixture broken: fan-out limit loopback server did not bind to a TCP port",
    );
  }
  const fanoutLimitBase = `http://127.0.0.1:${fanoutLimitAddress.port}`;
  let fanoutLimitCapError = "";
  let fanoutLimitCallsAfterCap = -1;
  let fanoutLimitDeadlineResult: DeliverSettlementWebhookToManyResult;
  try {
    try {
      await deliverSettlementWebhookToMany(
        report,
        [
          {
            url: `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_FAST_A_PATH}`,
            secret: DEMO_FANOUT_LIMIT_SECRET_A,
          },
          {
            url: `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_FAST_B_PATH}`,
            secret: DEMO_FANOUT_LIMIT_SECRET_B,
          },
          {
            url: `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_HANG_PATH}`,
            secret: DEMO_FANOUT_LIMIT_SECRET_C,
          },
        ],
        {
          now: DEMO_FANOUT_LIMIT_AT,
          eventId: DEMO_FANOUT_LIMIT_EVENT_ID,
          maxEndpoints: DEMO_FANOUT_LIMIT_CAP,
          backoffMs: 0,
          allowInsecureHttp: true,
        },
      );
    } catch (err) {
      fanoutLimitCapError = err instanceof Error ? err.message : String(err);
    }
    fanoutLimitCallsAfterCap = fanoutLimitCalls.length;
    fanoutLimitDeadlineResult = await deliverSettlementWebhookToMany(
      report,
      [
        {
          url: `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_FAST_A_PATH}`,
          secret: DEMO_FANOUT_LIMIT_SECRET_A,
        },
        {
          url: `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_HANG_PATH}`,
          secret: DEMO_FANOUT_LIMIT_SECRET_B,
        },
      ],
      {
        now: DEMO_FANOUT_LIMIT_AT,
        eventId: DEMO_FANOUT_LIMIT_EVENT_ID,
        backoffMs: 0,
        retries: 0,
        timeoutMs: DEMO_FANOUT_LIMIT_TIMEOUT_MS,
        overallDeadlineMs: DEMO_FANOUT_LIMIT_DEADLINE_MS,
        allowInsecureHttp: true,
      },
    );
  } finally {
    fanoutLimitServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      fanoutLimitServer.close(() => resolve());
    });
  }
  const fanoutLimitFastCalls = fanoutLimitCalls.filter(
    (call) => call.path === DEMO_FANOUT_LIMIT_FAST_A_PATH,
  ).length;
  const fanoutLimitFastBCalls = fanoutLimitCalls.filter(
    (call) => call.path === DEMO_FANOUT_LIMIT_FAST_B_PATH,
  ).length;
  const fanoutLimitHangCalls = fanoutLimitCalls.filter(
    (call) => call.path === DEMO_FANOUT_LIMIT_HANG_PATH,
  ).length;
  if (
    fanoutLimitCapError !== DEMO_FANOUT_LIMIT_CAP_ERROR ||
    fanoutLimitCallsAfterCap !== 0 ||
    fanoutLimitFastCalls !== 1 ||
    fanoutLimitFastBCalls !== 0 ||
    fanoutLimitHangCalls !== 1 ||
    fanoutLimitDeadlineResult.results.length !== 2 ||
    fanoutLimitDeadlineResult.delivered !== 1 ||
    fanoutLimitDeadlineResult.failed !== 1 ||
    fanoutLimitDeadlineResult.deadlineExceeded !== true ||
    fanoutLimitDeadlineResult.results[0]!.url !==
      `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_FAST_A_PATH}` ||
    fanoutLimitDeadlineResult.results[0]!.ok !== true ||
    fanoutLimitDeadlineResult.results[0]!.attempts !== 1 ||
    fanoutLimitDeadlineResult.results[0]!.status !== 200 ||
    fanoutLimitDeadlineResult.results[1]!.url !==
      `${fanoutLimitBase}${DEMO_FANOUT_LIMIT_HANG_PATH}` ||
    fanoutLimitDeadlineResult.results[1]!.ok !== false ||
    fanoutLimitDeadlineResult.results[1]!.attempts !== 1 ||
    fanoutLimitDeadlineResult.results[1]!.error !==
      DEMO_FANOUT_LIMIT_DEADLINE_ERROR
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhookToMany fan-out limits do not match the pinned shape (3 endpoints under maxEndpoints 2 throw the pinned cap error with 0 loopback requests; under overallDeadlineMs 1000 the fast endpoint delivers {ok: true, attempts: 1, status: 200}, the hanging endpoint reports the pinned deadline error after 1 attempt, aggregate delivered 1 / failed 1 with deadlineExceeded true)",
    );
  }
  lines.push(
    "",
    "Settlement webhook fan-out limits (deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs over a loopback server):",
    `  over-cap: 3 endpoints under maxEndpoints ${DEMO_FANOUT_LIMIT_CAP} - throws "${fanoutLimitCapError}" before any request: loopback server recorded ${fanoutLimitCallsAfterCap} request(s)`,
    `  deadline: the same report fanned out as one logical event (eventId ${DEMO_FANOUT_LIMIT_EVENT_ID}, at ${DEMO_FANOUT_LIMIT_AT}) to ${DEMO_FANOUT_LIMIT_FAST_A_PATH} and ${DEMO_FANOUT_LIMIT_HANG_PATH} under overallDeadlineMs ${DEMO_FANOUT_LIMIT_DEADLINE_MS} ms, per-attempt timeoutMs ${DEMO_FANOUT_LIMIT_TIMEOUT_MS} ms, retries 0 - the deadline, not the per-attempt timeout, is what can stop the call`,
    `  fast: ${DEMO_FANOUT_LIMIT_FAST_A_PATH} answered 200 - result: ok ${fanoutLimitDeadlineResult.results[0]!.ok}, attempts ${fanoutLimitDeadlineResult.results[0]!.attempts}, status ${fanoutLimitDeadlineResult.results[0]!.status} (the completed endpoint keeps its result)`,
    `  hanging: ${DEMO_FANOUT_LIMIT_HANG_PATH} never answered - result: ok ${fanoutLimitDeadlineResult.results[1]!.ok}, attempts ${fanoutLimitDeadlineResult.results[1]!.attempts}, error "${fanoutLimitDeadlineResult.results[1]!.error}" (the deadline error, not the per-attempt timeout text and not the plain abort text)`,
    `  aggregate: ${fanoutLimitDeadlineResult.delivered} delivered, ${fanoutLimitDeadlineResult.failed} failed, deadlineExceeded ${fanoutLimitDeadlineResult.deadlineExceeded} - the cap and the deadline are caller-side guards: the cap fails the call before any request, the deadline stops only the in-flight endpoints`,
  );

  // --- Settlement webhook delivery jitter: deliverSettlementWebhook jitterMs (closing) ---
  // The fan-out segment above proved one logical event reaches
  // every endpoint, and the unit tests proved the jitter option -
  // but no demo segment ever showed it: a caller reading the
  // demo learned the retry shape (500 then 200) and never saw
  // that an opt-in uniform spread is added to each exponential
  // backoff wait, nor that jitterMs 0 keeps the exact
  // deterministic schedule. Here the main escrow's signed
  // webhook is delivered twice over a real loopback server
  // (ephemeral port, paths pinned above - the port itself is
  // never printed, so the output stays byte-identical across
  // runs). Shape one is jittered: 500, 500, 200 under
  // backoffMs 10 and jitterMs 50, so the two backoff waits
  // must fall inside [10, 60] and [20, 70]. Shape two is the
  // exact control: the same script under jitterMs 0, so the
  // two waits must be exactly [10, 20]. The waits are
  // recorded by wrapping globalThis.setTimeout for the two
  // deliveries only (see the fixture comment above for why
  // only sleepAbortable-created timers count) and the
  // original is restored afterwards, even on failure. All
  // of this is asserted HERE, outside the printing: a
  // schedule that drifted, a retry that changed the body,
  // or a signature that stopped verifying would fail the
  // demo itself. Honest limit: jitter only spreads the
  // waits - it never changes the signed payload, the
  // eventId, or the per-attempt signature, and it is no
  // cross-process coordination (two processes retrying
  // together can still collide by chance).
  const jitterCounts: Record<string, number> = {};
  const jitterBodies: Record<string, string[]> = {};
  const jitterServer = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const path = req.url ?? "";
      jitterCounts[path] = (jitterCounts[path] ?? 0) + 1;
      (jitterBodies[path] ??= []).push(
        Buffer.concat(chunks).toString("utf8"),
      );
      const scriptIndex = Math.min(
        (jitterCounts[path] ?? 1) - 1,
        DEMO_JITTER_SCRIPTED_STATUSES.length - 1,
      );
      res.writeHead(DEMO_JITTER_SCRIPTED_STATUSES[scriptIndex]!, {
        "content-type": "application/json",
      });
      res.end("{}");
    })();
  });
  await new Promise<void>((resolve, reject) => {
    jitterServer.once("error", reject);
    jitterServer.listen(0, "127.0.0.1", () => resolve());
  });
  const jitterAddress = jitterServer.address();
  if (jitterAddress === null || typeof jitterAddress === "string") {
    jitterServer.close();
    throw new Error(
      "demo fixture broken: delivery-jitter loopback server did not bind to a TCP port",
    );
  }
  const jitterBase = `http://127.0.0.1:${jitterAddress.port}`;
  const jitterSleeps: number[] = [];
  const jitterExactSleeps: number[] = [];
  let jitterActiveSleeps: number[] | null = null;
  // Node's setTimeout function object carries a
  // `__promisify__` property (and the DOM and Node
  // declarations disagree on its return type), so a
  // plain wrapper is not assignable to its type -
  // assign through one narrow function type instead;
  // at runtime this still replaces (and later restores)
  // the same global timer.
  type TimerFn = (
    callback: (...args: never[]) => void,
    ms?: number,
    ...args: never[]
  ) => unknown;
  const globalTimers = globalThis as unknown as {
    setTimeout: TimerFn;
  };
  const originalSetTimeout = globalTimers.setTimeout;
  const recordingSetTimeout = (
    callback: (...args: never[]) => void,
    ms?: number,
    ...args: never[]
  ): unknown => {
    if (
      jitterActiveSleeps !== null &&
      typeof ms === "number" &&
      (new Error().stack ?? "").includes("sleepAbortable")
    ) {
      jitterActiveSleeps.push(ms);
    }
    return originalSetTimeout(callback, ms, ...args);
  };
  let jitterResult: WebhookDeliveryResult;
  let jitterExactResult: WebhookDeliveryResult;
  try {
    globalTimers.setTimeout = recordingSetTimeout;
    try {
      jitterActiveSleeps = jitterSleeps;
      jitterResult = await deliverSettlementWebhook(
        `${jitterBase}${DEMO_JITTER_PATH}`,
        webhook,
        {
          backoffMs: DEMO_JITTER_BACKOFF_MS,
          jitterMs: DEMO_JITTER_MS,
          retries: DEMO_JITTER_RETRIES,
          timeoutMs: DEMO_JITTER_TIMEOUT_MS,
          allowInsecureHttp: true,
        },
      );
      jitterActiveSleeps = jitterExactSleeps;
      jitterExactResult = await deliverSettlementWebhook(
        `${jitterBase}${DEMO_JITTER_EXACT_PATH}`,
        webhook,
        {
          backoffMs: DEMO_JITTER_BACKOFF_MS,
          jitterMs: 0,
          retries: DEMO_JITTER_RETRIES,
          timeoutMs: DEMO_JITTER_TIMEOUT_MS,
          allowInsecureHttp: true,
        },
      );
    } finally {
      jitterActiveSleeps = null;
      globalTimers.setTimeout = originalSetTimeout;
    }
  } finally {
    jitterServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      jitterServer.close(() => resolve());
    });
  }
  const jitterCalls = jitterCounts[DEMO_JITTER_PATH] ?? 0;
  const jitterExactCalls = jitterCounts[DEMO_JITTER_EXACT_PATH] ?? 0;
  const jitterBodiesForPath = jitterBodies[DEMO_JITTER_PATH] ?? [];
  const jitterExactBodiesForPath =
    jitterBodies[DEMO_JITTER_EXACT_PATH] ?? [];
  const jitterBodyVerifies =
    jitterBodiesForPath.length > 0 &&
    verifySettlementWebhook(
      jitterBodiesForPath[0]!,
      webhook.signature,
      DEMO_WEBHOOK_SECRET,
    );
  const jitterExactBodyVerifies =
    jitterExactBodiesForPath.length > 0 &&
    verifySettlementWebhook(
      jitterExactBodiesForPath[0]!,
      webhook.signature,
      DEMO_WEBHOOK_SECRET,
    );
  if (
    jitterResult.status !== 200 ||
    jitterResult.attempts !== 3 ||
    jitterExactResult.status !== 200 ||
    jitterExactResult.attempts !== 3 ||
    jitterSleeps.length !== 2 ||
    jitterSleeps[0]! < DEMO_JITTER_BACKOFF_MS ||
    jitterSleeps[0]! > DEMO_JITTER_BACKOFF_MS + DEMO_JITTER_MS ||
    jitterSleeps[1]! < 2 * DEMO_JITTER_BACKOFF_MS ||
    jitterSleeps[1]! >
      2 * DEMO_JITTER_BACKOFF_MS + DEMO_JITTER_MS ||
    jitterExactSleeps.length !== 2 ||
    jitterExactSleeps[0] !== DEMO_JITTER_BACKOFF_MS ||
    jitterExactSleeps[1] !== 2 * DEMO_JITTER_BACKOFF_MS ||
    jitterCalls !== 3 ||
    jitterExactCalls !== 3 ||
    jitterBodiesForPath.some((body) => body !== webhookBody) ||
    jitterExactBodiesForPath.some((body) => body !== webhookBody) ||
    !jitterBodyVerifies ||
    !jitterExactBodyVerifies
  ) {
    throw new Error(
      "demo fixture broken: deliverSettlementWebhook jitter does not match the pinned shape (500/500/200 under backoffMs 10 and jitterMs 50 must succeed in 3 attempts with 2 backoff waits inside [10, 60] and [20, 70]; the same script under jitterMs 0 must succeed in 3 attempts with waits exactly [10, 20]; both paths must capture 3 byte-identical bodies whose signature verifies under the demo secret)",
    );
  }
  lines.push(
    "",
    "Settlement webhook delivery jitter (deliverSettlementWebhook jitterMs retry backoff over a loopback server):",
    `  jittered: ${DEMO_JITTER_PATH} answered 500, 500, 200 under backoffMs ${DEMO_JITTER_BACKOFF_MS}, jitterMs ${DEMO_JITTER_MS}, retries ${DEMO_JITTER_RETRIES} - result: status ${jitterResult.status}, attempts ${jitterResult.attempts}; the 2 backoff waits fell inside [${DEMO_JITTER_BACKOFF_MS}, ${DEMO_JITTER_BACKOFF_MS + DEMO_JITTER_MS}] and [${2 * DEMO_JITTER_BACKOFF_MS}, ${2 * DEMO_JITTER_BACKOFF_MS + DEMO_JITTER_MS}] (only the intervals are printed, never the random draws, so the output stays byte-identical across runs)`,
    `  exact: ${DEMO_JITTER_EXACT_PATH} answered 500, 500, 200 under backoffMs ${DEMO_JITTER_BACKOFF_MS}, jitterMs 0 - result: status ${jitterExactResult.status}, attempts ${jitterExactResult.attempts}; the 2 backoff waits were exactly [${DEMO_JITTER_BACKOFF_MS}, ${2 * DEMO_JITTER_BACKOFF_MS}], the pure exponential schedule`,
    `  unchanged: ${jitterCalls} captured POSTs on each path carried byte-identical bodies and the X-Signature verifies over the wire body under the demo secret (jittered ${jitterBodyVerifies}, exact ${jitterExactBodyVerifies}) - jitter only spreads the waits, it never changes the signed payload or the eventId ${DEMO_WEBHOOK_EVENT_ID}`,
  );

  // --- Scheduler: nextEscrowDeadline over a mixed batch ---
  // The watchdog sections answer "what is already overdue or
  // stale"; the scheduler answers the complementary question —
  // "which escrow comes due next, and when" — so a caller can
  // arm one timer for the earliest upcoming deadline instead
  // of polling the whole batch. All seven escrows are built
  // on the same fixed `now` as the watchdog sections
  // (DEMO_STALE_NOW); see the fixture comment above for the
  // hand-computed verdict on each member. The call is pure:
  // it dispatches nothing and mutates no escrow, and the
  // section asserts that (states and history lengths
  // identical before and after the call). The closed loop is
  // the point of the helper: when the armed timer fires, the
  // caller re-screens with `expiredEscrows` and expires via
  // `expireOverdueEscrows` — a deadline that moved (or an
  // escrow that settled) between arming and firing must not
  // expire something that should no longer expire.
  const schedEarliest = new Escrow(DEMO_SCHED_EARLIEST_ID);
  schedEarliest.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_EARLIEST_FUND_AT,
  });
  schedEarliest.setDeadline(DEMO_SCHED_EARLIEST_DEADLINE);
  const schedTie = new Escrow(DEMO_SCHED_TIE_ID);
  schedTie.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_TIE_FUND_AT,
  });
  schedTie.setDeadline(DEMO_SCHED_TIE_DEADLINE);
  const schedLater = new Escrow(DEMO_SCHED_LATER_ID);
  schedLater.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_LATER_FUND_AT,
  });
  schedLater.setDeadline(DEMO_SCHED_LATER_DEADLINE);
  const schedOverdue = new Escrow(DEMO_SCHED_OVERDUE_ID);
  schedOverdue.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_OVERDUE_FUND_AT,
  });
  schedOverdue.setDeadline(DEMO_SCHED_OVERDUE_DEADLINE);
  const schedNoDeadline = new Escrow(DEMO_SCHED_NO_DEADLINE_ID);
  schedNoDeadline.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_NO_DEADLINE_FUND_AT,
  });
  const schedTerminal = new Escrow(DEMO_SCHED_TERMINAL_ID);
  schedTerminal.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_TERMINAL_FUND_AT,
  });
  schedTerminal.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_SCHED_TERMINAL_SUBMIT_AT },
  );
  schedTerminal.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, {
    actor: "oracle",
    at: DEMO_SCHED_TERMINAL_VERIFY_AT,
  });
  schedTerminal.dispatch("RELEASE", "Release approved", undefined, {
    actor: "treasury",
    at: DEMO_SCHED_TERMINAL_RELEASE_AT,
  });
  schedTerminal.setDeadline(DEMO_SCHED_TERMINAL_DEADLINE);
  const schedDueNow = new Escrow(DEMO_SCHED_DUE_NOW_ID);
  schedDueNow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SCHED_DUE_NOW_FUND_AT,
  });
  schedDueNow.setDeadline(DEMO_SCHED_DUE_NOW_DEADLINE);
  const schedulerEscrows = [
    schedEarliest,
    schedTie,
    schedLater,
    schedOverdue,
    schedNoDeadline,
    schedTerminal,
    schedDueNow,
  ];
  const schedulerStatesBefore = schedulerEscrows.map((e) => e.state);
  const schedulerHistoryLengthsBefore = schedulerEscrows.map(
    (e) => e.history.length,
  );
  const schedulerNext = nextEscrowDeadline(
    schedulerEscrows,
    new Date(DEMO_STALE_NOW),
  );
  const schedulerNoCandidateResult = nextEscrowDeadline(
    [schedTerminal, schedOverdue, schedNoDeadline, schedDueNow],
    new Date(DEMO_STALE_NOW),
  );
  if (
    schedulerNext === undefined ||
    schedulerNext.escrow.id !== DEMO_SCHED_EARLIEST_ID ||
    schedulerNext.deadline !== DEMO_SCHED_EARLIEST_DEADLINE ||
    schedulerNoCandidateResult !== undefined ||
    schedulerEscrows.some(
      (e, i) =>
        e.state !== schedulerStatesBefore[i] ||
        e.history.length !== schedulerHistoryLengthsBefore[i],
    )
  ) {
    throw new Error(
      "demo fixture broken: nextEscrowDeadline scheduler batch does not match the pinned shape (winner DEMO-SCHED-01 at 2026-03-12T09:00:00.000Z; the batch of only the four excluded escrows must return undefined; the call must dispatch nothing and change no state or history length)",
    );
  }
  const schedulerEscrowIds = schedulerEscrows.map((e) => e.id);
  const schedulerWinnerId = schedulerNext.escrow.id;
  const schedulerWinnerDeadline = schedulerNext.deadline;
  const schedulerNoCandidate = schedulerNoCandidateResult === undefined;
  lines.push(
    "",
    "Scheduler next deadline (nextEscrowDeadline over a mixed batch):",
    `  fixed now: ${DEMO_STALE_NOW} — only non-terminal escrows with a deadline strictly in the future qualify; ties keep input order`,
    `  ${schedEarliest.id}: ${schedEarliest.state}, deadline ${schedEarliest.getDeadline()} — earliest upcoming, the scheduler wakes for this one`,
    `  ${schedTie.id}: ${schedTie.state}, deadline ${schedTie.getDeadline()} — same deadline as the winner, input order keeps the first`,
    `  ${schedLater.id}: ${schedLater.state}, deadline ${schedLater.getDeadline()} — upcoming but later, not earliest`,
    `  ${schedOverdue.id}: ${schedOverdue.state}, deadline ${schedOverdue.getDeadline()} — already past, belongs to expiredEscrows, not scheduled`,
    `  ${schedNoDeadline.id}: ${schedNoDeadline.state}, no deadline — nothing to schedule`,
    `  ${schedTerminal.id}: ${schedTerminal.state} (terminal), deadline ${schedTerminal.getDeadline()} — future and earlier than the winner, yet excluded: a settled escrow's deadline schedules nothing`,
    `  ${schedDueNow.id}: ${schedDueNow.state}, deadline ${schedDueNow.getDeadline()} — due exactly now, not upcoming`,
    `  next: ${schedulerWinnerId} at ${schedulerWinnerDeadline} — arm one timer for this deadline; when it fires, re-screen with expiredEscrows and expire via expireOverdueEscrows, so a deadline that moved (or an escrow that settled) between arming and firing cannot expire something that should no longer expire`,
    `  no candidate: the batch of only the four excluded escrows returns undefined — the scheduler arms nothing`,
    `  pure: the call dispatched nothing — all seven escrows keep their state and history length`,
  );

  // --- Deadline warning: escrowsApproachingDeadline over a mixed batch ---
  // The scheduler answers "which escrow comes due next"; the
  // warning screen answers the complementary question — "which
  // escrows come due SOON, so the parties can be nudged before
  // the deadline passes". It is the "warn before it is too late"
  // counterpart to `expiredEscrows`: overdue escrows belong to
  // the expired screen, never to both. All seven escrows are
  // built on the same fixed `now` as the scheduler batch
  // (DEMO_STALE_NOW); see the fixture comment above for the
  // hand-computed verdict on each member. The call is pure:
  // it dispatches nothing and mutates no escrow, and the
  // section asserts that (states and history lengths
  // identical before and after the call). The closed loop is
  // the point of the helper: nudge the parties for the
  // returned escrows now; when a deadline actually passes,
  // re-screen with `expiredEscrows` and expire via
  // `expireOverdueEscrows`.
  const warnInWindow = new Escrow(DEMO_WARN_IN_WINDOW_ID);
  warnInWindow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_IN_WINDOW_FUND_AT,
  });
  warnInWindow.setDeadline(DEMO_WARN_IN_WINDOW_DEADLINE);
  const warnEdge = new Escrow(DEMO_WARN_EDGE_ID);
  warnEdge.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_EDGE_FUND_AT,
  });
  warnEdge.setDeadline(DEMO_WARN_EDGE_DEADLINE);
  const warnBeyond = new Escrow(DEMO_WARN_BEYOND_ID);
  warnBeyond.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_BEYOND_FUND_AT,
  });
  warnBeyond.setDeadline(DEMO_WARN_BEYOND_DEADLINE);
  const warnTerminal = new Escrow(DEMO_WARN_TERMINAL_ID);
  warnTerminal.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_TERMINAL_FUND_AT,
  });
  warnTerminal.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_WARN_TERMINAL_SUBMIT_AT },
  );
  warnTerminal.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, {
    actor: "oracle",
    at: DEMO_WARN_TERMINAL_VERIFY_AT,
  });
  warnTerminal.dispatch("RELEASE", "Release approved", undefined, {
    actor: "treasury",
    at: DEMO_WARN_TERMINAL_RELEASE_AT,
  });
  warnTerminal.setDeadline(DEMO_WARN_TERMINAL_DEADLINE);
  const warnOverdue = new Escrow(DEMO_WARN_OVERDUE_ID);
  warnOverdue.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_OVERDUE_FUND_AT,
  });
  warnOverdue.setDeadline(DEMO_WARN_OVERDUE_DEADLINE);
  const warnNoDeadline = new Escrow(DEMO_WARN_NO_DEADLINE_ID);
  warnNoDeadline.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_NO_DEADLINE_FUND_AT,
  });
  const warnDueNow = new Escrow(DEMO_WARN_DUE_NOW_ID);
  warnDueNow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_WARN_DUE_NOW_FUND_AT,
  });
  warnDueNow.setDeadline(DEMO_WARN_DUE_NOW_DEADLINE);
  const warningEscrows = [
    warnInWindow,
    warnEdge,
    warnBeyond,
    warnTerminal,
    warnOverdue,
    warnNoDeadline,
    warnDueNow,
  ];
  const warningStatesBefore = warningEscrows.map((e) => e.state);
  const warningHistoryLengthsBefore = warningEscrows.map(
    (e) => e.history.length,
  );
  const warningSelected = escrowsApproachingDeadline(
    warningEscrows,
    DEMO_WARN_WINDOW_MS,
    new Date(DEMO_STALE_NOW),
  );
  const warningZeroWindow = escrowsApproachingDeadline(
    warningEscrows,
    0,
    new Date(DEMO_STALE_NOW),
  );
  if (
    warningSelected.length !== 2 ||
    warningSelected[0]!.id !== DEMO_WARN_IN_WINDOW_ID ||
    warningSelected[1]!.id !== DEMO_WARN_EDGE_ID ||
    warningZeroWindow.length !== 0 ||
    warningEscrows.some(
      (e, i) =>
        e.state !== warningStatesBefore[i] ||
        e.history.length !== warningHistoryLengthsBefore[i],
    )
  ) {
    throw new Error(
      "demo fixture broken: escrowsApproachingDeadline warning batch does not match the pinned shape (7-day window from 2026-03-09T09:00 selects exactly DEMO-WARN-01 at 2026-03-12T09:00 and DEMO-WARN-02 at the 2026-03-16T09:00 window edge; the zero-window control over the whole batch must return []; the call must dispatch nothing and change no state or history length)",
    );
  }
  const warningEscrowIds = warningEscrows.map((e) => e.id);
  const warningSelectedIds = warningSelected.map((e) => e.id);
  const warningWindowMs = DEMO_WARN_WINDOW_MS;
  const warningZeroWindowEmpty = warningZeroWindow.length === 0;
  lines.push(
    "",
    "Deadline warning (escrowsApproachingDeadline over a mixed batch):",
    `  fixed now: ${DEMO_STALE_NOW} — 7-day window (now, now + 7 days]: the lower bound is exclusive, the upper bound inclusive`,
    `  ${warnInWindow.id}: ${warnInWindow.state}, deadline ${warnInWindow.getDeadline()} — inside the window, warn the parties now`,
    `  ${warnEdge.id}: ${warnEdge.state}, deadline ${warnEdge.getDeadline()} — exactly at now + 7 days, the inclusive upper bound, still warned`,
    `  ${warnBeyond.id}: ${warnBeyond.state}, deadline ${warnBeyond.getDeadline()} — upcoming but beyond the window, not warned yet`,
    `  ${warnTerminal.id}: ${warnTerminal.state} (terminal), deadline ${warnTerminal.getDeadline()} — inside the window, yet excluded: a settled escrow needs no warning`,
    `  ${warnOverdue.id}: ${warnOverdue.state}, deadline ${warnOverdue.getDeadline()} — already past, belongs to expiredEscrows, not warned twice`,
    `  ${warnNoDeadline.id}: ${warnNoDeadline.state}, no deadline — nothing to warn about`,
    `  ${warnDueNow.id}: ${warnDueNow.state}, deadline ${warnDueNow.getDeadline()} — due exactly now, the exclusive lower bound, not approaching`,
    `  selected: ${warningSelectedIds[0]} at ${DEMO_WARN_IN_WINDOW_DEADLINE}, ${warningSelectedIds[1]} at ${DEMO_WARN_EDGE_DEADLINE} — nudge the parties for these two before their deadlines pass; when one passes, re-screen with expiredEscrows and expire via expireOverdueEscrows`,
    `  zero window: escrowsApproachingDeadline(batch, 0, now) returns [] — with no window, even an in-window deadline is not approaching`,
    `  pure: the call dispatched nothing — all seven escrows keep their state and history length`,
  );

  // --- Batch filters: escrowsByState / escrowsByActor / escrowsByEvent over a mixed batch ---
  // The watchdog screens answer "which escrows need attention";
  // the batch filters answer the plainer listing questions —
  // "which escrows are FUNDED right now", "which escrows did
  // this actor ever touch", and "which escrows ever saw this
  // event" — and the demo shows all three lenses on the same
  // four escrows at once, mirroring the dataquest lifecycle
  // demo's actor-filter branch. The state lens reads the current
  // state; the actor and event lenses scan the audit history,
  // so the three slices are orthogonal by construction (see the
  // fixture comment above for the hand-computed verdict on each
  // member). All three calls are pure: they dispatch nothing and
  // mutate no escrow, and the section asserts that (states and
  // history lengths identical before and after the calls).
  // The printed actor list per escrow is derived from its own
  // history (deduplicated, "anonymous" for entries without an
  // actor), never hand-written.
  const filterSponsor = new Escrow(DEMO_FILTER_SPONSOR_ID);
  filterSponsor.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_FILTER_SPONSOR_FUND_AT,
  });
  const filterBoth = new Escrow(DEMO_FILTER_BOTH_ID);
  filterBoth.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "creator",
    at: DEMO_FILTER_BOTH_FUND_AT,
  });
  filterBoth.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "sponsor", at: DEMO_FILTER_BOTH_SUBMIT_AT },
  );
  const filterAnonymous = new Escrow(DEMO_FILTER_ANONYMOUS_ID);
  filterAnonymous.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    at: DEMO_FILTER_ANONYMOUS_FUND_AT,
  });
  const filterTwice = new Escrow(DEMO_FILTER_TWICE_ID);
  filterTwice.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_FILTER_TWICE_FUND_AT,
  });
  filterTwice.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "sponsor", at: DEMO_FILTER_TWICE_SUBMIT_AT },
  );
  const filterEscrows = [
    filterSponsor,
    filterBoth,
    filterAnonymous,
    filterTwice,
  ];
  const filterStatesBefore = filterEscrows.map((e) => e.state);
  const filterHistoryLengthsBefore = filterEscrows.map(
    (e) => e.history.length,
  );
  const filterSponsorSelected = escrowsByActor(filterEscrows, "sponsor");
  const filterCreatorSelected = escrowsByActor(filterEscrows, "creator");
  const filterFundedSelected = escrowsByState(filterEscrows, "FUNDED");
  const filterSubmittedSelected = escrowsByEvent(
    filterEscrows,
    "SUBMIT_MILESTONE",
  );
  if (
    filterSponsorSelected.map((e) => e.id).join(",") !==
      [
        DEMO_FILTER_SPONSOR_ID,
        DEMO_FILTER_BOTH_ID,
        DEMO_FILTER_TWICE_ID,
      ].join(",") ||
    filterCreatorSelected.map((e) => e.id).join(",") !==
      DEMO_FILTER_BOTH_ID ||
    filterFundedSelected.map((e) => e.id).join(",") !==
      [DEMO_FILTER_SPONSOR_ID, DEMO_FILTER_ANONYMOUS_ID].join(",") ||
    filterSubmittedSelected.map((e) => e.id).join(",") !==
      [DEMO_FILTER_BOTH_ID, DEMO_FILTER_TWICE_ID].join(",") ||
    filterEscrows.some(
      (e, i) =>
        e.state !== filterStatesBefore[i] ||
        e.history.length !== filterHistoryLengthsBefore[i],
    )
  ) {
    throw new Error(
      "demo fixture broken: escrowsByState/escrowsByActor/escrowsByEvent filter batch does not match the pinned shape (sponsor selects DEMO-FILTER-01, DEMO-FILTER-02, DEMO-FILTER-04; creator selects DEMO-FILTER-02 alone; FUNDED selects DEMO-FILTER-01 and DEMO-FILTER-03; SUBMIT_MILESTONE selects DEMO-FILTER-02 and DEMO-FILTER-04; the calls must dispatch nothing and change no state or history length)",
    );
  }
  const filterSponsorSelectedIds = filterSponsorSelected.map((e) => e.id);
  const filterCreatorSelectedIds = filterCreatorSelected.map((e) => e.id);
  const filterFundedSelectedIds = filterFundedSelected.map((e) => e.id);
  const filterSubmittedSelectedIds = filterSubmittedSelected.map(
    (e) => e.id,
  );
  const filterActors = (escrow: Escrow): string =>
    [
      ...new Set(
        escrow.history.map((entry) => entry.actor ?? "anonymous"),
      ),
    ].join(", ");
  lines.push(
    "",
    "Batch filters (escrowsByState / escrowsByActor / escrowsByEvent over a mixed batch):",
    `  ${filterSponsor.id}: ${filterSponsor.state}, actors ${filterActors(filterSponsor)} — sponsor-touched, in the FUNDED slice`,
    `  ${filterBoth.id}: ${filterBoth.state}, actors ${filterActors(filterBoth)} — touched by both actors, in neither actor's slice twice, outside the FUNDED slice`,
    `  ${filterAnonymous.id}: ${filterAnonymous.state}, actors ${filterActors(filterAnonymous)} — in the FUNDED slice, but in no actor's slice: anonymous work is never attributed to anyone`,
    `  ${filterTwice.id}: ${filterTwice.state}, actors ${filterActors(filterTwice)} — two sponsor entries, yet it matches the sponsor filter exactly once`,
    `  escrowsByActor(batch, "sponsor"): ${filterSponsorSelectedIds.join(", ")} (${filterSponsorSelectedIds.length} escrows)`,
    `  escrowsByActor(batch, "creator"): ${filterCreatorSelectedIds.join(", ")} (${filterCreatorSelectedIds.length} escrow)`,
    `  escrowsByEvent(batch, "SUBMIT_MILESTONE"): ${filterSubmittedSelectedIds.join(", ")} (${filterSubmittedSelectedIds.length} escrows) — the event lens reads history, not state: both submitters are MILESTONE_SUBMITTED now, but a RELEASED escrow that once submitted would still match`,
    `  contrast: escrowsByState(batch, "FUNDED"): ${filterFundedSelectedIds.join(", ")} (${filterFundedSelectedIds.length} escrows) — the three slices are orthogonal: DEMO-FILTER-03 is FUNDED but anonymous so no actor filter claims it, DEMO-FILTER-02 and DEMO-FILTER-04 are MILESTONE_SUBMITTED yet sponsor-touched, and DEMO-FILTER-04 matches once despite two sponsor entries`,
    `  pure: the calls dispatched nothing — all four escrows keep their state and history length`,
  );

  // --- Combined filter + settlement aging: escrowsByFilters + settlementAging over a mixed batch ---
  // The single-axis filters answer one question each; a patrol
  // usually asks all three at once — "which escrows did this
  // actor touch that are currently disputed after a dispute" —
  // and `escrowsByFilters` answers that intersection in one
  // pass, while `settlementAging` buckets the same batch by how
  // long its locked funds have sat unreleased, so finance ops
  // can chase the stalest settlement first. The segment reuses
  // the watchdog's fixed `now` (DEMO_STALE_NOW) for the aging
  // call, and asserts the pinned shape (states, history
  // lengths, and bucket membership) before printing anything.
  // Note the combination is DISPUTED, not FUNDED: DISPUTE moves
  // an escrow out of FUNDED, so "FUNDED and ever disputed" is
  // empty by construction — the printed line says so, rather
  // than demonstrating an empty result.
  const agingDisputed = new Escrow(DEMO_AGING_DISPUTED_ID);
  agingDisputed.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_AGING_DISPUTED_FUND_AT,
  });
  agingDisputed.dispatch("DISPUTE", "Buyer claims non-delivery", undefined, {
    actor: "sponsor",
    at: DEMO_AGING_DISPUTED_DISPUTE_AT,
  });
  const agingMid = new Escrow(DEMO_AGING_MID_ID);
  agingMid.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_AGING_MID_FUND_AT,
  });
  const agingFresh = new Escrow(DEMO_AGING_FRESH_ID);
  agingFresh.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "creator",
    at: DEMO_AGING_FRESH_FUND_AT,
  });
  const agingUnfunded = new Escrow(DEMO_AGING_UNFUNDED_ID);
  const agingEscrows = [
    agingDisputed,
    agingMid,
    agingFresh,
    agingUnfunded,
  ];
  const agingStatesBefore = agingEscrows.map((e) => e.state);
  const agingHistoryLengthsBefore = agingEscrows.map(
    (e) => e.history.length,
  );
  const agingCombinedSelected = escrowsByFilters(agingEscrows, {
    state: "DISPUTED",
    actor: "sponsor",
    event: "DISPUTE",
  });
  const agingResult = settlementAging(
    agingEscrows,
    new Date(DEMO_STALE_NOW),
  );
  const agingOldest = agingResult.over30Days[0];
  if (
    agingCombinedSelected.map((e) => e.id).join(",") !==
      DEMO_AGING_DISPUTED_ID ||
    agingResult.under7Days.length !== 1 ||
    agingResult.under7Days[0]?.id !== DEMO_AGING_FRESH_ID ||
    agingResult.under7Days[0]?.ageDays !== 4 ||
    agingResult.days7To30.length !== 1 ||
    agingResult.days7To30[0]?.id !== DEMO_AGING_MID_ID ||
    agingResult.days7To30[0]?.ageDays !== 12 ||
    agingResult.over30Days.length !== 1 ||
    agingResult.over30Days[0]?.id !== DEMO_AGING_DISPUTED_ID ||
    agingResult.over30Days[0]?.ageDays !== 36 ||
    agingResult.unknown.length !== 1 ||
    agingResult.unknown[0]?.id !== DEMO_AGING_UNFUNDED_ID ||
    agingOldest === undefined ||
    agingEscrows.some(
      (e, i) =>
        e.state !== agingStatesBefore[i] ||
        e.history.length !== agingHistoryLengthsBefore[i],
    )
  ) {
    throw new Error(
      "demo fixture broken: escrowsByFilters/settlementAging aging batch does not match the pinned shape (combined { DISPUTED, sponsor, DISPUTE } selects DEMO-AGING-01 alone; aging at 2026-03-09T09:00 buckets DEMO-AGING-03 at 4 days under 7 days, DEMO-AGING-02 at 12 days in 7–30 days, DEMO-AGING-01 at 36 days over 30 days, DEMO-AGING-04 unknown; the calls must dispatch nothing and change no state or history length)",
    );
  }
  const agingCombinedSelectedIds = agingCombinedSelected.map((e) => e.id);
  const agingOldestId = agingOldest.id;
  const agingOldestAgeDays = agingOldest.ageDays;
  const agingBucket = (
    entries: readonly { id: string; ageDays: number }[],
  ): string =>
    entries.map((e) => `${e.id} (${e.ageDays} days)`).join(", ");
  lines.push(
    "",
    "Combined filter + settlement aging (escrowsByFilters / settlementAging over a mixed batch):",
    `  ${agingDisputed.id}: ${agingDisputed.state}, funded ${DEMO_AGING_DISPUTED_FUND_AT}, disputed by sponsor — the only escrow that is DISPUTED, sponsor-touched, and ever disputed`,
    `  ${agingMid.id}: ${agingMid.state}, funded ${DEMO_AGING_MID_FUND_AT} — sponsor-touched but never disputed, so the combined filter skips it on the state and event axes`,
    `  ${agingFresh.id}: ${agingFresh.state}, funded ${DEMO_AGING_FRESH_FUND_AT} — creator-funded, 4 days old, so the combined filter skips it on the actor axis too`,
    `  ${agingUnfunded.id}: ${agingUnfunded.state}, never funded — no funding timestamp, so aging reports it unknown instead of silently dropping it`,
    `  escrowsByFilters(batch, { state: "DISPUTED", actor: "sponsor", event: "DISPUTE" }): ${agingCombinedSelectedIds.join(", ")} (${agingCombinedSelectedIds.length} escrow) — the three axes intersect in one pass; "FUNDED and ever disputed" would be empty by construction, since DISPUTE moves an escrow out of FUNDED`,
    `  settlementAging(batch, ${DEMO_STALE_NOW}): under 7 days: ${agingBucket(agingResult.under7Days)}; 7–30 days: ${agingBucket(agingResult.days7To30)}; over 30 days: ${agingBucket(agingResult.over30Days)}; unknown: ${agingResult.unknown.map((e) => e.id).join(", ")}`,
    `  oldest unsettled funds: ${agingOldestId} at ${agingOldestAgeDays} days — chase the over-30-day bucket first`,
    `  pure: the calls dispatched nothing — all four escrows keep their state and history length`,
  );

  // --- Settlement-reference filter: escrowsBySettlementRef over the day-end batch ---
  // The single-axis filters above slice by state, actor, and
  // event; the settlement-reference lens answers the reconciliation
  // question — "which escrows did this one transfer settle" — and
  // the demo shows it on the day-end batch the unreconciled
  // segment already built, extended with two further escrows
  // driven here on the same fixed RELEASE path (see the fixture
  // comment above for the hand-computed verdict on each member).
  // Only a RELEASE entry counts, so the escrow released without
  // a ref and the arbitration-released escrow match no ref at
  // all, and one ref may settle several escrows, so the shared
  // ref selects two. The section also cross-checks the combined
  // filter's `settlementRef` axis against the single-axis
  // selector, and reads an unknown ref as an empty list. All
  // calls are pure: they dispatch nothing and mutate no escrow,
  // and the section asserts that (states and history lengths
  // identical before and after the calls).
  const settlementRefShared = new Escrow(DEMO_SETTLEMENT_REF_SHARED_ID);
  settlementRefShared.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_SETTLEMENT_REF_SHARED_FUND_AT },
  );
  settlementRefShared.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_SETTLEMENT_REF_SHARED_SUBMIT_AT },
  );
  settlementRefShared.dispatch(
    "VERIFY_PASS",
    "KPIs met — verification passed",
    undefined,
    { actor: "oracle", at: DEMO_SETTLEMENT_REF_SHARED_VERIFY_PASS_AT },
  );
  settlementRefShared.dispatch(
    "RELEASE",
    "Milestone accepted — release",
    undefined,
    {
      actor: "oracle",
      at: DEMO_SETTLEMENT_REF_SHARED_RELEASE_AT,
      settlementRef: DEMO_UNRECONCILED_REF_SETTLEMENT_REF,
    },
  );
  const settlementRefOther = new Escrow(DEMO_SETTLEMENT_REF_OTHER_ID);
  settlementRefOther.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    10630,
    { actor: "sponsor", at: DEMO_SETTLEMENT_REF_OTHER_FUND_AT },
  );
  settlementRefOther.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_SETTLEMENT_REF_OTHER_SUBMIT_AT },
  );
  settlementRefOther.dispatch(
    "VERIFY_PASS",
    "KPIs met — verification passed",
    undefined,
    { actor: "oracle", at: DEMO_SETTLEMENT_REF_OTHER_VERIFY_PASS_AT },
  );
  settlementRefOther.dispatch(
    "RELEASE",
    "Milestone accepted — release",
    undefined,
    {
      actor: "oracle",
      at: DEMO_SETTLEMENT_REF_OTHER_RELEASE_AT,
      settlementRef: DEMO_SETTLEMENT_REF_OTHER,
    },
  );
  const settlementRefEscrows = [
    ...unreconciledBatch,
    settlementRefShared,
    settlementRefOther,
  ];
  const settlementRefStatesBefore = settlementRefEscrows.map(
    (e) => e.state,
  );
  const settlementRefHistoryLengthsBefore = settlementRefEscrows.map(
    (e) => e.history.length,
  );
  const settlementRefSharedSelected = escrowsBySettlementRef(
    settlementRefEscrows,
    DEMO_UNRECONCILED_REF_SETTLEMENT_REF,
  );
  const settlementRefOtherSelected = escrowsBySettlementRef(
    settlementRefEscrows,
    DEMO_SETTLEMENT_REF_OTHER,
  );
  const settlementRefFiltersSelected = escrowsByFilters(
    settlementRefEscrows,
    { settlementRef: DEMO_UNRECONCILED_REF_SETTLEMENT_REF },
  );
  const settlementRefNoMatchSelected = escrowsBySettlementRef(
    settlementRefEscrows,
    DEMO_SETTLEMENT_REF_NO_MATCH,
  );
  if (
    settlementRefSharedSelected.map((e) => e.id).join(",") !==
      [
        DEMO_UNRECONCILED_REF_ID,
        DEMO_SETTLEMENT_REF_SHARED_ID,
      ].join(",") ||
    settlementRefOtherSelected.map((e) => e.id).join(",") !==
      DEMO_SETTLEMENT_REF_OTHER_ID ||
    settlementRefFiltersSelected.map((e) => e.id).join(",") !==
      settlementRefSharedSelected.map((e) => e.id).join(",") ||
    settlementRefNoMatchSelected.length !== 0 ||
    settlementRefEscrows.some(
      (e, i) =>
        e.state !== settlementRefStatesBefore[i] ||
        e.history.length !== settlementRefHistoryLengthsBefore[i],
    )
  ) {
    throw new Error(
      "demo fixture broken: escrowsBySettlementRef settlement-reference batch does not match the pinned shape (shared ref wire-2026-03-09-001 selects DEMO-ESC-037 and DEMO-SETTLEMENT-REF-02; other ref wire-2026-03-10-002 selects DEMO-SETTLEMENT-REF-03 alone; escrowsByFilters { settlementRef } agrees with the single-axis selector; unknown ref wire-2026-03-11-999 returns []; the calls must dispatch nothing and change no state or history length)",
    );
  }
  const settlementRefSharedSelectedIds = settlementRefSharedSelected.map(
    (e) => e.id,
  );
  const settlementRefOtherSelectedIds = settlementRefOtherSelected.map(
    (e) => e.id,
  );
  const settlementRefFiltersSelectedIds = settlementRefFiltersSelected.map(
    (e) => e.id,
  );
  const settlementRefNoMatchEmpty =
    settlementRefNoMatchSelected.length === 0;
  lines.push(
    "",
    "Settlement-reference filter (escrowsBySettlementRef over the day-end batch):",
    `  ${DEMO_UNRECONCILED_REF_ID}: RELEASED with settlementRef ${DEMO_UNRECONCILED_REF_SETTLEMENT_REF} — the first escrow settled under this transfer`,
    `  ${DEMO_SETTLEMENT_REF_SHARED_ID}: RELEASED with the same settlementRef ${DEMO_UNRECONCILED_REF_SETTLEMENT_REF} — one transfer can settle several escrows`,
    `  ${DEMO_SETTLEMENT_REF_OTHER_ID}: RELEASED with settlementRef ${DEMO_SETTLEMENT_REF_OTHER} — a different transfer, a different slice`,
    `  escrowsBySettlementRef(batch, "${DEMO_UNRECONCILED_REF_SETTLEMENT_REF}"): ${settlementRefSharedSelectedIds.join(", ")} (${settlementRefSharedSelectedIds.length} escrows) — the shared ref selects both escrows in input order`,
    `  escrowsBySettlementRef(batch, "${DEMO_SETTLEMENT_REF_OTHER}"): ${settlementRefOtherSelectedIds.join(", ")} (${settlementRefOtherSelectedIds.length} escrow)`,
    `  escrowsByFilters(batch, { settlementRef: "${DEMO_UNRECONCILED_REF_SETTLEMENT_REF}" }): ${settlementRefFiltersSelectedIds.join(", ")} — the combined filter's settlementRef axis agrees with the single-axis selector`,
    `  no match: escrowsBySettlementRef(batch, "${DEMO_SETTLEMENT_REF_NO_MATCH}") returns [] — an unknown ref is an empty list, not an error`,
    `  never matches: ${DEMO_ESCROW_ID} released without a ref and ${DEMO_UNRECONCILED_ARB_ID} released by arbitration (ARBITRATE_RELEASE) — no RELEASE entry, no ref, so neither slice claims them`,
    `  pure: the calls dispatched nothing — all seven escrows keep their state and history length`,
  );

  // --- Refund settlement: settleRefund on a REFUNDED escrow ---
  // The dispute branch above settles its refund through the report
  // layer only; the pure `settleRefund` helper itself never got a
  // demo segment — a reader saw the RELEASE split in isolation but
  // never the refund split. This escrow walks the full REFUNDED
  // path on its own (FUND -> SUBMIT_MILESTONE -> VERIFY_FAIL ->
  // quorum arbitration -> ARBITRATE_REFUND) and is then settled
  // with `settleRefund` on the golden deposit: the sponsor is made
  // whole, every other party reads 0, and the split balances.
  const refundEscrow = new Escrow(DEMO_REFUND_ESCROW_ID);
  refundEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_REFUND_FUND_AT,
  });
  refundEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_REFUND_SUBMIT_AT },
  );
  refundEscrow.dispatch(
    "VERIFY_FAIL",
    "KPIs missed — verification failed, dispute opened",
    undefined,
    { actor: "oracle", at: DEMO_REFUND_VERIFY_FAIL_AT },
  );
  const refundQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => DEMO_REFUND_QUORUM_NOW_MS,
  });
  refundQuorum.approve(DEMO_QUORUM_SIGNERS[0]);
  refundQuorum.approve(DEMO_QUORUM_SIGNERS[1]);
  const refundFrom = refundEscrow.state;
  const refundTo = dispatchArbitration(
    refundEscrow,
    refundQuorum,
    "refund",
    "Dispute upheld — refund the sponsor",
    { actor: DEMO_QUORUM_SIGNERS[1], at: DEMO_REFUND_ARBITRATION_AT },
  );
  const refundSettlement = settleRefund({ deposit: 10630 });
  if (
    refundEscrow.state !== "REFUNDED" ||
    refundTo !== "REFUNDED" ||
    refundSettlement.deposit !== 10630 ||
    refundSettlement.sponsor !== 10630 ||
    refundSettlement.creator !== 0 ||
    refundSettlement.platform !== 0 ||
    refundSettlement.referrer !== 0 ||
    refundSettlement.totalOutflow !== 10630 ||
    refundSettlement.balanced !== true
  ) {
    throw new Error(
      "demo fixture broken: settleRefund refund segment does not match the pinned shape (escrow REFUNDED via ARBITRATE_REFUND; sponsor 10630, creator/platform/referrer 0, totalOutflow 10630, balanced true — a refund charges no fee)",
    );
  }
  lines.push(
    "",
    "Refund settlement (settleRefund on a refunded escrow):",
    `  ${refundEscrow.id}: ${refundFrom} -> ${refundTo} via quorum arbitration (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}) — the REFUNDED path the dispute branch settles only through its report`,
    `  deposit: ${refundSettlement.deposit} — settleRefund returns it in full, no fee deducted (the 5% pro fee is a release-time charge)`,
    `  sponsor: +${refundSettlement.sponsor} / creator: ${refundSettlement.creator} / platform: ${refundSettlement.platform} / referrer: ${refundSettlement.referrer}`,
    `  totalOutflow: ${refundSettlement.totalOutflow} — balanced: ${refundSettlement.balanced} (outflow equals the deposit exactly)`,
  );

  // --- Partial release: settlePartialRelease in two tranches ---
  // The refund segment above settles a whole deposit at once; a
  // partial release splits one locked gross across tranches, and
  // the fee is charged on each tranche's own released amount only
  // — never on the whole gross, never twice. The golden deposit
  // 10,630 goes out as 4,252 (40%) then the remaining 6,378; the
  // two tranche fees (212.60 + 318.90) and nets (4,039.40 +
  // 6,059.10) sum back to the single settleRelease split (531.50 /
  // 10,098.50) exactly, cross-checked below against the library
  // instead of hand-typed into the demo.
  const partialReleaseGross = 10630;
  const partialReleaseFirst = settlePartialRelease({
    gross: partialReleaseGross,
    released: 4252,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const partialReleaseSecond = settlePartialRelease({
    gross: partialReleaseFirst.remaining,
    released: partialReleaseFirst.remaining,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const partialReleaseWhole = settleRelease({
    gross: partialReleaseGross,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  if (
    partialReleaseFirst.released !== 4252 ||
    partialReleaseFirst.proFee !== 212.6 ||
    partialReleaseFirst.referralCredits !== 0 ||
    partialReleaseFirst.net !== 4039.4 ||
    partialReleaseFirst.remaining !== 6378 ||
    partialReleaseSecond.released !== 6378 ||
    partialReleaseSecond.proFee !== 318.9 ||
    partialReleaseSecond.referralCredits !== 0 ||
    partialReleaseSecond.net !== 6059.1 ||
    partialReleaseSecond.remaining !== 0 ||
    partialReleaseFirst.proFee + partialReleaseSecond.proFee !==
      partialReleaseWhole.proFee ||
    partialReleaseFirst.net + partialReleaseSecond.net !==
      partialReleaseWhole.net
  ) {
    throw new Error(
      "demo fixture broken: settlePartialRelease segment does not match the pinned shape (gross 10630 in two tranches 4252 + 6378 at 500 bps; fees 212.6 + 318.9 and nets 4039.4 + 6059.1 must sum to the single settleRelease split 531.5 / 10098.5)",
    );
  }
  lines.push(
    "",
    "Partial release (settlePartialRelease on the golden deposit, in two tranches):",
    `  first tranche: released ${partialReleaseFirst.released} of gross ${partialReleaseGross} (40%) — proFee ${partialReleaseFirst.proFee}, net ${partialReleaseFirst.net}, remaining ${partialReleaseFirst.remaining}`,
    `  second tranche: released ${partialReleaseSecond.released} of remaining ${partialReleaseFirst.remaining} — proFee ${partialReleaseSecond.proFee}, net ${partialReleaseSecond.net}, remaining ${partialReleaseSecond.remaining}`,
    `  total: proFee ${partialReleaseFirst.proFee + partialReleaseSecond.proFee}, net ${partialReleaseFirst.net + partialReleaseSecond.net} — identical to one settleRelease(gross ${partialReleaseGross}): splitting a release never double-charges the fee`,
  );

  // --- Cumulative partial release: settlePartialReleases in one batch ---
  // The two tranches above were settled one call at a time; the
  // batch form takes the whole list at once and guards the running
  // total, so two individually-legal releases can no longer
  // over-pay in total. The same golden deposit goes out as
  // [4252, 6378] in one call — each tranche identical to the
  // single-helper call above (same fee, same net, same
  // remaining), totals summing back to the single-release split.
  // The guard half then attempts [600, 600] against a gross of
  // 1000 on a still-FUNDED escrow: each 600 alone is legal, the
  // pair is not, so the batch refuses as a whole and the escrow
  // stays FUNDED with only its FUND entry — a refused batch
  // settles nothing.
  const partialReleasesBatch = settlePartialReleases({
    gross: partialReleaseGross,
    releases: [
      partialReleaseFirst.released,
      partialReleaseSecond.released,
    ],
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  const partialReleasesGuardEscrow = new Escrow(
    DEMO_PARTIAL_RELEASES_GUARD_ID,
  );
  partialReleasesGuardEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    1000,
    {
      actor: "sponsor",
      at: DEMO_PARTIAL_RELEASES_GUARD_FUND_AT,
    },
  );
  let partialReleasesGuardError = "";
  try {
    settlePartialReleases({
      gross: 1000,
      releases: [600, 600],
      proFeeBps: DEMO_PRO_FEE_BPS,
    });
  } catch (error) {
    partialReleasesGuardError =
      error instanceof Error ? error.message : String(error);
  }
  const partialReleaseBatchFirst = partialReleasesBatch.releases[0];
  const partialReleaseBatchSecond = partialReleasesBatch.releases[1];
  if (
    partialReleaseBatchFirst === undefined ||
    partialReleaseBatchSecond === undefined
  ) {
    throw new Error(
      "demo fixture broken: settlePartialReleases batch does not carry the two pinned tranches",
    );
  }
  if (
    partialReleasesBatch.gross !== partialReleaseGross ||
    partialReleasesBatch.releases.length !== 2 ||
    partialReleaseBatchFirst.released !==
      partialReleaseFirst.released ||
    partialReleaseBatchFirst.proFee !== partialReleaseFirst.proFee ||
    partialReleaseBatchFirst.referralCredits !==
      partialReleaseFirst.referralCredits ||
    partialReleaseBatchFirst.net !== partialReleaseFirst.net ||
    partialReleaseBatchFirst.remaining !==
      partialReleaseFirst.remaining ||
    partialReleaseBatchSecond.released !==
      partialReleaseSecond.released ||
    partialReleaseBatchSecond.proFee !==
      partialReleaseSecond.proFee ||
    partialReleaseBatchSecond.referralCredits !==
      partialReleaseSecond.referralCredits ||
    partialReleaseBatchSecond.net !== partialReleaseSecond.net ||
    partialReleaseBatchSecond.remaining !==
      partialReleaseSecond.remaining ||
    partialReleasesBatch.totalReleased !== partialReleaseGross ||
    partialReleasesBatch.totalProFee !== partialReleaseWhole.proFee ||
    partialReleasesBatch.totalReferralCredits !== 0 ||
    partialReleasesBatch.totalNet !== partialReleaseWhole.net ||
    partialReleasesBatch.remaining !== 0 ||
    partialReleasesGuardError !==
      "cumulative released 1200 exceeds gross 1000 (release 2 of 2: 600 would bring the total to 1200)" ||
    partialReleasesGuardEscrow.state !== "FUNDED" ||
    partialReleasesGuardEscrow.history.length !== 1 ||
    partialReleasesGuardEscrow.history[0]!.event !== "FUND"
  ) {
    throw new Error(
      "demo fixture broken: settlePartialReleases segment does not match the pinned shape (batch [4252, 6378] of gross 10630 at 500 bps with per-tranche fees 212.6 + 318.9 and nets 4039.4 + 6059.1, remaining 0; guard [600, 600] against gross 1000 refused with the cumulative error and DEMO-ESC-036 left FUNDED with only its FUND entry)",
    );
  }
  lines.push(
    "",
    "Cumulative partial release (settlePartialReleases on the golden deposit, in one batch):",
    `  batch: releases [${partialReleasesBatch.releases.map((r) => r.released).join(", ")}] of gross ${partialReleasesBatch.gross} — proFee ${partialReleaseBatchFirst.proFee} + ${partialReleaseBatchSecond.proFee} = ${partialReleasesBatch.totalProFee}, net ${partialReleaseBatchFirst.net} + ${partialReleaseBatchSecond.net} = ${partialReleasesBatch.totalNet}, remaining ${partialReleasesBatch.remaining}`,
    `  identical to the two settlePartialRelease tranches above — the batch path cannot drift from the single path`,
    `  guard: releases [600, 600] against gross 1000 refused as a whole — ${partialReleasesGuardError}`,
    `  ${partialReleasesGuardEscrow.id} stays FUNDED with only its FUND entry — a refused batch settles nothing`,
  );

  // --- Partial-release settlement report: buildSettlementReport with partialRelease ---
  // The tranche math above is pure arithmetic; the report is what
  // operations files at day end. A still-FUNDED escrow on the
  // golden deposit is reported on the same first 4,252 tranche, so
  // the report's slice figures cross-check against the pure
  // function exactly: outcome "partially-released", remaining
  // 6,378 still locked, sponsor outflow the whole deposit, sponsor
  // inflow the remainder, creator/platform the slice net/fee. The
  // escrow stays FUNDED — the report is evidence of the slice, not
  // a state change.
  const partialReleaseReportEscrow = new Escrow(DEMO_PARTIAL_RELEASE_REPORT_ID);
  partialReleaseReportEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_PARTIAL_RELEASE_REPORT_FUND_AT,
  });
  const partialReleaseReport = buildSettlementReport({
    escrowId: partialReleaseReportEscrow.id,
    history: partialReleaseReportEscrow.history,
    finalState: partialReleaseReportEscrow.state,
    deposit: fees,
    partialRelease: { released: 4252, proFeeBps: DEMO_PRO_FEE_BPS },
  });
  const partialReleaseReportSponsor = partialReleaseReport.parties[0];
  const partialReleaseReportCreator = partialReleaseReport.parties[1];
  const partialReleaseReportPlatform = partialReleaseReport.parties[2];
  const partialReleaseReportReferrer = partialReleaseReport.parties[3];
  if (
    partialReleaseReportSponsor === undefined ||
    partialReleaseReportCreator === undefined ||
    partialReleaseReportPlatform === undefined ||
    partialReleaseReportReferrer === undefined
  ) {
    throw new Error(
      "demo fixture broken: partial-release settlement report does not carry the four pinned parties",
    );
  }
  if (
    partialReleaseReportEscrow.state !== "FUNDED" ||
    partialReleaseReport.outcome !== "partially-released" ||
    partialReleaseReport.remaining !== 6378 ||
    partialReleaseReport.partialSettlement?.released !==
      partialReleaseFirst.released ||
    partialReleaseReport.partialSettlement?.proFee !==
      partialReleaseFirst.proFee ||
    partialReleaseReport.partialSettlement?.referralCredits !==
      partialReleaseFirst.referralCredits ||
    partialReleaseReport.partialSettlement?.net !== partialReleaseFirst.net ||
    partialReleaseReport.partialSettlement?.remaining !==
      partialReleaseFirst.remaining ||
    partialReleaseReportSponsor.party !== "sponsor" ||
    partialReleaseReportSponsor.inflow !== 6378 ||
    partialReleaseReportSponsor.outflow !== 10630 ||
    partialReleaseReportCreator.party !== "creator" ||
    partialReleaseReportCreator.inflow !== 4039.4 ||
    partialReleaseReportCreator.outflow !== 0 ||
    partialReleaseReportPlatform.party !== "platform" ||
    partialReleaseReportPlatform.inflow !== 212.6 ||
    partialReleaseReportPlatform.outflow !== 0 ||
    partialReleaseReportReferrer.party !== "referrer" ||
    partialReleaseReportReferrer.inflow !== 0 ||
    partialReleaseReportReferrer.outflow !== 0 ||
    partialReleaseReport.totalInflow !== 10630 ||
    partialReleaseReport.totalOutflow !== 10630 ||
    partialReleaseReport.balanced !== true
  ) {
    throw new Error(
      "demo fixture broken: partial-release settlement-report segment does not match the pinned shape (DEMO-ESC-035 FUNDED on the golden deposit, reported on the 4252 tranche at 500 bps: outcome partially-released, remaining 6378, slice proFee 212.6 / net 4039.4, sponsor inflow 6378 / outflow 10630, creator inflow 4039.4, platform inflow 212.6, totals 10630 / 10630, balanced true)",
    );
  }
  lines.push(
    "",
    "Partial-release settlement report (buildSettlementReport with partialRelease on a funded escrow):",
    `  ${DEMO_PARTIAL_RELEASE_REPORT_ID}: outcome partially-released — the first 4252 tranche of the golden deposit 10630, escrow stays FUNDED`,
    `  slice: released ${partialReleaseReport.partialSettlement?.released} — proFee ${partialReleaseReport.partialSettlement?.proFee}, net ${partialReleaseReport.partialSettlement?.net}, remaining ${partialReleaseReport.remaining}`,
    `  sponsor: inflow ${partialReleaseReportSponsor.inflow} (still locked) / outflow ${partialReleaseReportSponsor.outflow} (the whole deposit left the sponsor)`,
    `  creator: inflow ${partialReleaseReportCreator.inflow} / outflow ${partialReleaseReportCreator.outflow} — platform: inflow ${partialReleaseReportPlatform.inflow} / outflow ${partialReleaseReportPlatform.outflow} — referrer: inflow ${partialReleaseReportReferrer.inflow} / outflow ${partialReleaseReportReferrer.outflow}`,
    `  totalInflow: ${partialReleaseReport.totalInflow} — totalOutflow: ${partialReleaseReport.totalOutflow} — balanced: ${partialReleaseReport.balanced} (the report balances over the full deposit)`,
  );

  // --- Settlement reconciliation: reports vs an external ledger ---
  // The batch pipeline above summarizes what the reports claim, but
  // it cannot see whether the money actually left the external
  // account — that is the half `reconcileSettlements` closes. Three
  // fresh escrows are settled on their own (a released escrow on the
  // golden deposit, an expired escrow on a small 1,100 deposit, and
  // a second released escrow on the golden deposit) and paired
  // against a four-row ledger: one row agrees, one report has no
  // row, one row disagrees on amount, and one row has no report.
  // The segment prints all four groups with their amounts; a
  // mismatch is a finding to investigate, not a demo failure, so it
  // never makes the demo exit non-zero — the fail-fast check below
  // pins the grouping itself, not agreement.
  const reconcileMatchedEscrow = new Escrow(DEMO_RECONCILE_MATCHED_ID);
  reconcileMatchedEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_RECONCILE_FUND_AT,
  });
  reconcileMatchedEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_RECONCILE_SUBMIT_AT },
  );
  reconcileMatchedEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs met — verification passed",
    undefined,
    { actor: "oracle", at: DEMO_RECONCILE_VERIFY_PASS_AT },
  );
  reconcileMatchedEscrow.dispatch("RELEASE", "Milestone accepted — release", undefined, {
    actor: "oracle",
    at: DEMO_RECONCILE_RELEASE_AT,
  });
  const reconcileReportOnlyEscrow = new Escrow(DEMO_RECONCILE_REPORT_ONLY_ID);
  reconcileReportOnlyEscrow.dispatch("FUND", "Deposit locked (wire received)", 1100, {
    actor: "sponsor",
    at: DEMO_RECONCILE_FUND_AT,
  });
  reconcileReportOnlyEscrow.dispatch("EXPIRE", "Deadline passed — expire", undefined, {
    actor: "system",
    at: DEMO_RECONCILE_EXPIRE_AT,
  });
  const reconcileMismatchEscrow = new Escrow(DEMO_RECONCILE_MISMATCH_ID);
  reconcileMismatchEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_RECONCILE_FUND_AT,
  });
  reconcileMismatchEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_RECONCILE_SUBMIT_AT },
  );
  reconcileMismatchEscrow.dispatch(
    "VERIFY_PASS",
    "KPIs met — verification passed",
    undefined,
    { actor: "oracle", at: DEMO_RECONCILE_VERIFY_PASS_AT },
  );
  reconcileMismatchEscrow.dispatch("RELEASE", "Milestone accepted — release", undefined, {
    actor: "oracle",
    at: DEMO_RECONCILE_RELEASE_AT,
  });
  const reconcileSmallDeposit = calculateDeposit({
    creatorPool: 1000,
    baseFee: 100,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 0,
    oracleFee: 0,
  });
  const reconcileReports = [
    buildSettlementReport({
      escrowId: reconcileMatchedEscrow.id,
      history: reconcileMatchedEscrow.history,
      finalState: reconcileMatchedEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    }),
    buildSettlementReport({
      escrowId: reconcileReportOnlyEscrow.id,
      history: reconcileReportOnlyEscrow.history,
      finalState: reconcileReportOnlyEscrow.state,
      deposit: reconcileSmallDeposit,
    }),
    buildSettlementReport({
      escrowId: reconcileMismatchEscrow.id,
      history: reconcileMismatchEscrow.history,
      finalState: reconcileMismatchEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    }),
  ];
  const reconcileLedger: LedgerSettlement[] = [
    { escrowId: DEMO_RECONCILE_MATCHED_ID, amount: 10630 },
    {
      escrowId: DEMO_RECONCILE_MISMATCH_ID,
      amount: DEMO_RECONCILE_LEDGER_MISMATCH_AMOUNT,
    },
    {
      escrowId: DEMO_RECONCILE_LEDGER_ONLY_ID,
      amount: DEMO_RECONCILE_LEDGER_ONLY_AMOUNT,
    },
  ];
  const reconcileResult = reconcileSettlements(reconcileReports, reconcileLedger);
  const reconcileMismatch = reconcileResult.amountMismatch[0];
  const reconcileReportOnly = reconcileResult.reportOnly[0];
  if (reconcileMismatch === undefined || reconcileReportOnly === undefined) {
    throw new Error(
      "demo fixture broken: reconcileSettlements result does not carry the pinned mismatch and report-only entries",
    );
  }
  const reconcileMatchedTotalOutflow = reconcileResult.matched.reduce(
    (sum, report) => sum + report.totalOutflow,
    0,
  );
  if (
    reconcileSmallDeposit.deposit !== 1100 ||
    reconcileResult.matched.map((r) => r.escrowId).join(",") !==
      DEMO_RECONCILE_MATCHED_ID ||
    reconcileResult.reportOnly.map((r) => r.escrowId).join(",") !==
      DEMO_RECONCILE_REPORT_ONLY_ID ||
    reconcileResult.ledgerOnly.map((r) => r.escrowId).join(",") !==
      DEMO_RECONCILE_LEDGER_ONLY_ID ||
    reconcileResult.amountMismatch.length !== 1 ||
    reconcileMismatch.report.escrowId !== DEMO_RECONCILE_MISMATCH_ID ||
    reconcileMismatch.reportAmount !== 10630 ||
    reconcileMismatch.ledgerAmount !==
      DEMO_RECONCILE_LEDGER_MISMATCH_AMOUNT ||
    reconcileReportOnly.totalOutflow !== 1100 ||
    reconcileMatchedTotalOutflow !== 10630
  ) {
    throw new Error(
      "demo fixture broken: reconcileSettlements segment does not match the pinned shape (matched DEMO-ESC-029 at 10630, report-only DEMO-ESC-030 at 1100, mismatch DEMO-ESC-031 report 10630 vs ledger 10000, ledger-only DEMO-ESC-032 at 500)",
    );
  }
  lines.push(
    "",
    "Settlement reconciliation (reconcileSettlements against an external ledger):",
    `  ${DEMO_RECONCILE_MATCHED_ID}: matched — report outflow 10630, ledger 10630`,
    `  ${DEMO_RECONCILE_REPORT_ONLY_ID}: report-only — settled 1100, no ledger row carries it`,
    `  ${DEMO_RECONCILE_MISMATCH_ID}: amount mismatch — report 10630 vs ledger ${DEMO_RECONCILE_LEDGER_MISMATCH_AMOUNT}`,
    `  ${DEMO_RECONCILE_LEDGER_ONLY_ID}: ledger-only — ledger paid ${DEMO_RECONCILE_LEDGER_ONLY_AMOUNT}, no report accounts for it`,
    `  groups: matched ${reconcileResult.matched.length}, report-only ${reconcileResult.reportOnly.length}, ledger-only ${reconcileResult.ledgerOnly.length}, amount mismatch ${reconcileResult.amountMismatch.length} — matched outflow ${reconcileMatchedTotalOutflow}`,
  );

  // --- Snapshot comparison: what changed between two snapshots ---
  // The reconciliation segment answers "does the money agree with
  // the ledger"; this one answers the change-review question "what
  // moved since the last snapshot I stored". One escrow is funded,
  // snapshotted, advanced one step (SUBMIT_MILESTONE), and
  // snapshotted again — the diff reports exactly the state change
  // and the one appended history entry, and nothing else. Two
  // negative controls ride along: diffing a snapshot against
  // itself reports no change key, and diffing against a different
  // escrow's snapshot is rejected with a pinned error — printed
  // here as a negative example, never a demo failure, because a
  // cross-escrow diff would report nonsense as if it were one
  // escrow's evolution.
  const snapshotDiffEscrow = new Escrow(DEMO_SNAPSHOT_DIFF_ID);
  snapshotDiffEscrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_SNAPSHOT_DIFF_FUND_AT,
  });
  const snapshotDiffBefore = snapshotDiffEscrow.toJSON();
  snapshotDiffEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_SNAPSHOT_DIFF_SUBMIT_AT },
  );
  const snapshotDiffAfter = snapshotDiffEscrow.toJSON();
  const snapshotDiff = diffEscrowSnapshots(snapshotDiffBefore, snapshotDiffAfter);
  const snapshotDiffIdentical = diffEscrowSnapshots(
    snapshotDiffAfter,
    snapshotDiffAfter,
  );
  const snapshotDiffOtherEscrow = new Escrow(DEMO_SNAPSHOT_DIFF_OTHER_ID);
  let snapshotDiffCrossIdError = "";
  try {
    diffEscrowSnapshots(snapshotDiffAfter, snapshotDiffOtherEscrow.toJSON());
  } catch (error) {
    snapshotDiffCrossIdError =
      error instanceof Error ? error.message : String(error);
  }
  if (
    snapshotDiff.stateChanged?.from !== "FUNDED" ||
    snapshotDiff.stateChanged?.to !== "MILESTONE_SUBMITTED" ||
    snapshotDiff.deadlineChanged !== undefined ||
    snapshotDiff.rolePolicyChanged !== undefined ||
    snapshotDiff.historyAppended?.fromSeq !== 2 ||
    snapshotDiff.historyAppended?.toSeq !== 2 ||
    snapshotDiff.historyAppended?.entries.length !== 1 ||
    snapshotDiff.historyAppended?.entries[0]!.event !== "SUBMIT_MILESTONE" ||
    Object.keys(snapshotDiffIdentical).length !== 0 ||
    snapshotDiffCrossIdError !==
      `snapshot diff failed: cannot diff snapshots of different escrows (${JSON.stringify(DEMO_SNAPSHOT_DIFF_ID)} vs ${JSON.stringify(DEMO_SNAPSHOT_DIFF_OTHER_ID)})`
  ) {
    throw new Error(
      "demo fixture broken: diffEscrowSnapshots segment does not match the pinned shape (FUNDED -> MILESTONE_SUBMITTED with history appended seq 2..2, identical pair {}, cross-escrow diff rejected with the pinned error)",
    );
  }
  lines.push(
    "",
    "Snapshot comparison (diffEscrowSnapshots between two snapshots of one escrow):",
    `  ${DEMO_SNAPSHOT_DIFF_ID}: FUNDED -> MILESTONE_SUBMITTED — stateChanged, history appended seq 2..2 (SUBMIT_MILESTONE)`,
    `  identical snapshots: {} — no change key reported`,
    `  cross-escrow diff rejected: ${snapshotDiffCrossIdError}`,
  );

  // --- Quorum snapshot comparison: governance drift between two snapshots ---
  // The escrow comparison above answers "what moved in one escrow's
  // evolution"; this one answers the governance-audit question "what
  // changed in the committee since the last snapshot I stored".
  // Two quorums collect the SAME two votes — arb-1 and arb-2 at the
  // same fixed timestamps — but under different charters: the first
  // is 3-of-5 with a 1-hour approval window, the second is 4-of-5
  // with arb-6 added and a 2-hour window. The diff therefore
  // reports exactly the three charter keys (thresholdChanged,
  // signersChanged, maxApprovalAgeMsChanged) and `approvalsChanged:
  // false` — the charter moved, no vote did. The negative control
  // rides along: diffing a snapshot against itself reports
  // `{ approvalsChanged: false }`, not `{}` — the master switch is
  // always present, the one deliberate departure from
  // `diffEscrowSnapshots`. Hand-pinned expectations, asserted HERE,
  // outside the printing: a diff that missed a charter key, or
  // reported a vote that never moved, would fail the demo itself,
  // not just a test. Zero network, zero randomness, no wall clock.
  let quorumDiffBeforeTick = 0;
  const quorumDiffBefore = createQuorum({
    threshold: DEMO_QUORUM_DIFF_THRESHOLD_BEFORE,
    signers: [...DEMO_QUORUM_DIFF_SIGNERS_BEFORE],
    maxApprovalAgeMs: DEMO_QUORUM_DIFF_MAX_AGE_BEFORE_MS,
    now: () =>
      Date.parse(
        DEMO_QUORUM_DIFF_APPROVAL_ATS[
          Math.min(
            quorumDiffBeforeTick++,
            DEMO_QUORUM_DIFF_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
  });
  quorumDiffBefore.approve(DEMO_QUORUM_DIFF_SIGNERS_BEFORE[0]!);
  quorumDiffBefore.approve(DEMO_QUORUM_DIFF_SIGNERS_BEFORE[1]!);
  const quorumDiffBeforeSnapshot = quorumDiffBefore.snapshot();
  let quorumDiffAfterTick = 0;
  const quorumDiffAfter = createQuorum({
    threshold: DEMO_QUORUM_DIFF_THRESHOLD_AFTER,
    signers: [...DEMO_QUORUM_DIFF_SIGNERS_AFTER],
    maxApprovalAgeMs: DEMO_QUORUM_DIFF_MAX_AGE_AFTER_MS,
    now: () =>
      Date.parse(
        DEMO_QUORUM_DIFF_APPROVAL_ATS[
          Math.min(
            quorumDiffAfterTick++,
            DEMO_QUORUM_DIFF_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
  });
  quorumDiffAfter.approve(DEMO_QUORUM_DIFF_SIGNERS_AFTER[0]!);
  quorumDiffAfter.approve(DEMO_QUORUM_DIFF_SIGNERS_AFTER[1]!);
  const quorumDiffAfterSnapshot = quorumDiffAfter.snapshot();
  const quorumSnapshotDiff = diffQuorumSnapshots(
    quorumDiffBeforeSnapshot,
    quorumDiffAfterSnapshot,
  );
  const quorumSnapshotDiffIdentical = diffQuorumSnapshots(
    quorumDiffAfterSnapshot,
    quorumDiffAfterSnapshot,
  );
  if (
    quorumSnapshotDiff.thresholdChanged?.from !==
      DEMO_QUORUM_DIFF_THRESHOLD_BEFORE ||
    quorumSnapshotDiff.thresholdChanged?.to !==
      DEMO_QUORUM_DIFF_THRESHOLD_AFTER ||
    JSON.stringify(quorumSnapshotDiff.signersChanged?.from) !==
      JSON.stringify(DEMO_QUORUM_DIFF_SIGNERS_BEFORE) ||
    JSON.stringify(quorumSnapshotDiff.signersChanged?.to) !==
      JSON.stringify(DEMO_QUORUM_DIFF_SIGNERS_AFTER) ||
    quorumSnapshotDiff.maxApprovalAgeMsChanged?.from !==
      DEMO_QUORUM_DIFF_MAX_AGE_BEFORE_MS ||
    quorumSnapshotDiff.maxApprovalAgeMsChanged?.to !==
      DEMO_QUORUM_DIFF_MAX_AGE_AFTER_MS ||
    quorumSnapshotDiff.approvalsChanged !== false ||
    quorumSnapshotDiff.approvalsAdded !== undefined ||
    quorumSnapshotDiff.approvalsRemoved !== undefined ||
    quorumSnapshotDiff.approvalsModified !== undefined ||
    Object.keys(quorumSnapshotDiffIdentical).length !== 1 ||
    quorumSnapshotDiffIdentical.approvalsChanged !== false
  ) {
    throw new Error(
      "demo fixture broken: diffQuorumSnapshots segment does not match the pinned shape (3-of-5 -> 4-of-5 with arb-6 added and maxApprovalAgeMs 3600000 -> 7200000, same two approvals at the same timestamps so approvalsChanged is false, identical pair { approvalsChanged: false })",
    );
  }
  lines.push(
    "",
    "Quorum snapshot comparison (diffQuorumSnapshots between two snapshots of one quorum):",
    `  ${DEMO_QUORUM_DIFF_THRESHOLD_BEFORE}-of-${DEMO_QUORUM_DIFF_SIGNERS_BEFORE.length} -> ${DEMO_QUORUM_DIFF_THRESHOLD_AFTER}-of-${DEMO_QUORUM_DIFF_SIGNERS_AFTER.length}: thresholdChanged ${DEMO_QUORUM_DIFF_THRESHOLD_BEFORE} -> ${DEMO_QUORUM_DIFF_THRESHOLD_AFTER}, signersChanged ${DEMO_QUORUM_DIFF_SIGNERS_BEFORE.join(", ")} -> ${DEMO_QUORUM_DIFF_SIGNERS_AFTER.join(", ")} (arb-6 added), maxApprovalAgeMsChanged ${DEMO_QUORUM_DIFF_MAX_AGE_BEFORE_MS} -> ${DEMO_QUORUM_DIFF_MAX_AGE_AFTER_MS}`,
    `  approvals unchanged: approvalsChanged: false — no vote moved, only the charter did`,
    `  identical snapshots: { approvalsChanged: false } — the master switch is always present`,
  );

  // --- Webhook outbox: failed deliveries stay pending, then dead-letter ---
  // The delivery segments so far prove the signature and the retry
  // path, but none ever shows what happens to a delivery that keeps
  // failing: `deliverSettlementWebhook` returns one call's outcome
  // and keeps no memory, so a caller whose endpoint stays down had
  // no ready answer to "what is still undelivered, and what has
  // exhausted its retries". Here the main escrow's signed webhook
  // is delivered to the billing endpoint — the same receiver that
  // answered 200 in the fan-out segment, now down — through a
  // scripted `fetchImpl` (zero network, no `globalThis` swap: the
  // option exists precisely for this) that answers 500 every
  // time, with `retries: 0` so each scripted 500 is exactly one
  // recorded attempt, and each failure is recorded in a fresh
  // `SettlementWebhookOutbox` on the fixed clock: after two
  // failures the pair is pending (attempts 2) and the dead letter
  // is empty — still retryable — and after the third the pair
  // leaves pending and dead-letters at the maxAttempts cap of 3,
  // its `lastError` the exact delivery error. A second event
  // (its own fixed eventId, built over the same report with the
  // demo secret) then fails once and delivers 200 on its second
  // call, so the success record clears its own pair: the ledger
  // ends pending 0, dead letter 1. Hand-pinned expectations (see
  // the fixture comment above), asserted HERE, outside the
  // printing: the pending/dead-letter counts and attempt numbers
  // at each stage, the dead entry's `lastError` verbatim, every
  // captured call a POST to the pinned endpoint carrying the
  // byte-identical signed body, and the recovery's success
  // clearing only its own pair. Zero network, zero real waiting,
  // no wall clock.
  const outboxNowMs = Date.parse(DEMO_OUTBOX_NOW);
  const outbox = new SettlementWebhookOutbox({
    maxAttempts: DEMO_OUTBOX_MAX_ATTEMPTS,
    now: () => outboxNowMs,
  });
  const outboxDeadCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }> = [];
  const outboxDeadFetch: typeof fetch = async (input, init) => {
    outboxDeadCalls.push({
      url: String(input),
      method: String(init?.method ?? ""),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    return new Response("boom", {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };
  const recordDeadFailure = async (): Promise<void> => {
    try {
      await deliverSettlementWebhook(DEMO_OUTBOX_ENDPOINT, webhook, {
        retries: 0,
        backoffMs: 0,
        fetchImpl: outboxDeadFetch,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      outbox.recordAttempt({
        endpoint: DEMO_OUTBOX_ENDPOINT,
        eventId: webhook.payload.eventId,
        ok: false,
        status: 500,
        error: message,
        at: outboxNowMs,
      });
      return;
    }
    throw new Error(
      "demo fixture broken: outbox dead-letter delivery unexpectedly succeeded (scripted 500, retries 0)",
    );
  };
  await recordDeadFailure();
  await recordDeadFailure();
  const outboxPendingAfterTwo = outbox.pending();
  const outboxDeadAfterTwo = outbox.deadLetter();
  await recordDeadFailure();
  const outboxPendingAfterThree = outbox.pending();
  const outboxDeadAfterThree = outbox.deadLetter();
  const outboxRecoveredWebhook = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_OUTBOX_RECOVERED_AT,
    eventId: DEMO_OUTBOX_RECOVERED_EVENT_ID,
  });
  const outboxRecoveredCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }> = [];
  const outboxRecoveredFetch: typeof fetch = async (input, init) => {
    outboxRecoveredCalls.push({
      url: String(input),
      method: String(init?.method ?? ""),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status = outboxRecoveredCalls.length === 1 ? 500 : 200;
    return new Response(status === 200 ? "{}" : "boom", {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  let outboxRecoveredFailure: string | undefined;
  try {
    await deliverSettlementWebhook(
      DEMO_OUTBOX_ENDPOINT,
      outboxRecoveredWebhook,
      { retries: 0, backoffMs: 0, fetchImpl: outboxRecoveredFetch },
    );
  } catch (err) {
    outboxRecoveredFailure =
      err instanceof Error ? err.message : String(err);
    outbox.recordAttempt({
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_OUTBOX_RECOVERED_EVENT_ID,
      ok: false,
      status: 500,
      error: outboxRecoveredFailure,
      at: outboxNowMs,
    });
  }
  if (outboxRecoveredFailure === undefined) {
    throw new Error(
      "demo fixture broken: outbox recovery first delivery unexpectedly succeeded (scripted 500, retries 0)",
    );
  }
  const outboxRecoveredPendingAfterFailure = outbox.pending();
  const outboxRecoveredDelivery = await deliverSettlementWebhook(
    DEMO_OUTBOX_ENDPOINT,
    outboxRecoveredWebhook,
    { retries: 0, backoffMs: 0, fetchImpl: outboxRecoveredFetch },
  );
  outbox.recordAttempt({
    endpoint: DEMO_OUTBOX_ENDPOINT,
    eventId: DEMO_OUTBOX_RECOVERED_EVENT_ID,
    ok: true,
    status: outboxRecoveredDelivery.status,
    at: outboxNowMs,
  });
  const outboxPendingFinal = outbox.pending();
  const outboxDeadFinal = outbox.deadLetter();
  if (
    outboxPendingAfterTwo.length !== 1 ||
    outboxPendingAfterTwo[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxPendingAfterTwo[0]?.eventId !== webhook.payload.eventId ||
    outboxPendingAfterTwo[0]?.attempts !== 2 ||
    outboxPendingAfterTwo[0]?.lastAt !== outboxNowMs ||
    outboxDeadAfterTwo.length !== 0 ||
    outboxPendingAfterThree.length !== 0 ||
    outboxDeadAfterThree.length !== 1 ||
    outboxDeadAfterThree[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxDeadAfterThree[0]?.eventId !== webhook.payload.eventId ||
    outboxDeadAfterThree[0]?.attempts !== DEMO_OUTBOX_MAX_ATTEMPTS ||
    outboxDeadAfterThree[0]?.lastError !== DEMO_OUTBOX_DEAD_LAST_ERROR ||
    outboxDeadAfterThree[0]?.lastAt !== outboxNowMs ||
    outboxDeadCalls.length !== DEMO_OUTBOX_MAX_ATTEMPTS ||
    outboxDeadCalls.some(
      (call) =>
        call.url !== DEMO_OUTBOX_ENDPOINT ||
        call.method !== "POST" ||
        call.body !== JSON.stringify(webhook.payload) ||
        call.signature !== webhook.signature,
    ) ||
    outboxRecoveredFailure !== DEMO_OUTBOX_DEAD_LAST_ERROR ||
    outboxRecoveredPendingAfterFailure.length !== 1 ||
    outboxRecoveredPendingAfterFailure[0]?.eventId !==
      DEMO_OUTBOX_RECOVERED_EVENT_ID ||
    outboxRecoveredPendingAfterFailure[0]?.attempts !== 1 ||
    outboxRecoveredDelivery.status !== 200 ||
    outboxRecoveredDelivery.attempts !== 1 ||
    outboxRecoveredCalls.length !== 2 ||
    outboxRecoveredCalls.some(
      (call) =>
        call.url !== DEMO_OUTBOX_ENDPOINT ||
        call.method !== "POST" ||
        call.body !== JSON.stringify(outboxRecoveredWebhook.payload) ||
        call.signature !== outboxRecoveredWebhook.signature,
    ) ||
    outboxPendingFinal.length !== 0 ||
    outboxDeadFinal.length !== 1 ||
    outboxDeadFinal[0]?.eventId !== webhook.payload.eventId
  ) {
    throw new Error(
      "demo fixture broken: webhook outbox segment does not match the pinned shape (dead-letter pair pending 1 at attempts 2 after two 500s then dead-lettered at attempts 3 with the pinned last error, recovered pair pending at attempts 1 after one 500 then cleared by its 200, every captured call a POST carrying the byte-identical signed body)",
    );
  }
  lines.push(
    "",
    "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):",
    `  ${DEMO_OUTBOX_ENDPOINT} — event ${webhook.payload.eventId}: 3 scripted 500s, no retries (retries 0, backoffMs 0), each recorded in the outbox`,
    `  after 2 failures: pending 1 (attempts 2), dead letter 0 — still retryable`,
    `  after 3 failures: pending 0, dead letter 1 (attempts 3, capped at maxAttempts 3) — needs a human`,
    `  recovered event ${DEMO_OUTBOX_RECOVERED_EVENT_ID}: 1 failure (pending, attempts 1), then 200 — the success cleared the pair; ledger ends pending 0, dead letter 1`,
  );

  // --- Webhook outbox error truncation: the ledger caps long errors ---
  // The outbox segment above records the exact delivery error as
  // `lastError`, but a real failure can be a full HTML error page
  // or a long stack trace — `recordAttempt()` caps what it stores
  // at `MAX_OUTBOX_ERROR_LENGTH` (1024 chars) via
  // `truncateOutboxError`, so one oversized failure cannot bloat
  // the failure ledger or the snapshot exported from it. Here a
  // fixed 1500-char error is truncated to exactly the cap, keeping
  // its first 1012 chars and ending with the `…[truncated]`
  // marker, while a short error passes through verbatim; the same
  // long error is then recorded in a fresh outbox (its own fixed
  // eventId, same endpoint, fixed clock), and the ledger's
  // `lastError` is the truncated form — the cap is applied at
  // record time, before the entry ever reaches a snapshot.
  // Hand-pinned expectations, asserted HERE, outside the printing:
  // the truncated length and marker, the truncated prefix
  // verbatim, the short error untouched, and the fresh ledger's
  // single pending entry carrying the truncated error. Zero
  // network, zero real waiting, no wall clock.
  const outboxLongErrorTruncated = truncateOutboxError(
    DEMO_OUTBOX_LONG_ERROR,
  );
  const outboxShortErrorKept = truncateOutboxError(DEMO_OUTBOX_SHORT_ERROR);
  const outboxTruncationOutbox = new SettlementWebhookOutbox({
    maxAttempts: DEMO_OUTBOX_MAX_ATTEMPTS,
    now: () => outboxNowMs,
  });
  outboxTruncationOutbox.recordAttempt({
    endpoint: DEMO_OUTBOX_ENDPOINT,
    eventId: DEMO_OUTBOX_TRUNCATION_EVENT_ID,
    ok: false,
    status: 500,
    error: DEMO_OUTBOX_LONG_ERROR,
    at: outboxNowMs,
  });
  const outboxErrorTruncationLedger = outboxTruncationOutbox.pending();
  const outboxErrorTruncation = {
    truncatedLongError: outboxLongErrorTruncated,
    shortErrorKept: outboxShortErrorKept,
    ledgerPending: outboxErrorTruncationLedger,
  };
  if (
    outboxLongErrorTruncated.length !== MAX_OUTBOX_ERROR_LENGTH ||
    !outboxLongErrorTruncated.endsWith(DEMO_OUTBOX_ERROR_MARKER) ||
    outboxLongErrorTruncated !==
      "E".repeat(
        MAX_OUTBOX_ERROR_LENGTH - DEMO_OUTBOX_ERROR_MARKER.length,
      ) + DEMO_OUTBOX_ERROR_MARKER ||
    outboxShortErrorKept !== DEMO_OUTBOX_SHORT_ERROR ||
    outboxErrorTruncationLedger.length !== 1 ||
    outboxErrorTruncationLedger[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxErrorTruncationLedger[0]?.eventId !==
      DEMO_OUTBOX_TRUNCATION_EVENT_ID ||
    outboxErrorTruncationLedger[0]?.attempts !== 1 ||
    outboxErrorTruncationLedger[0]?.lastError !==
      outboxLongErrorTruncated ||
    outboxErrorTruncationLedger[0]?.lastAt !== outboxNowMs
  ) {
    throw new Error(
      "demo fixture broken: webhook outbox error-truncation segment does not match the pinned shape (1500-char error truncated to exactly 1024 chars ending with the …[truncated] marker, short error kept verbatim, fresh outbox ledger lastError is the truncated form)",
    );
  }
  lines.push(
    "",
    "Webhook outbox error truncation (truncateOutboxError: the failure ledger caps long errors at 1024 chars):",
    `  long error: ${DEMO_OUTBOX_LONG_ERROR.length} chars -> truncated to ${outboxLongErrorTruncated.length} chars, ends with "${DEMO_OUTBOX_ERROR_MARKER}"`,
    `  short error: "${DEMO_OUTBOX_SHORT_ERROR}" kept verbatim (${DEMO_OUTBOX_SHORT_ERROR.length} chars, no marker)`,
    `  the same long error recorded in a fresh outbox: ledger lastError is the truncated form (${outboxErrorTruncationLedger[0]?.lastError?.length} chars)`,
  );

  // --- Webhook outbox redrive: a dead letter is not a dead end ---
  // The outbox segment above ends with the main webhook's pair
  // dead-lettered at attempts 3 — the one that needs a human.
  // `redrive()` is that pair's only way back: once the downstream
  // endpoint is fixed, a human moves it back to pending for a fresh
  // delivery round. The redrive stamps `lastAt` with the injected
  // redrive time (13:30, later than the outbox's fixed 13:00 clock)
  // and resets `attempts` to 0, dropping the old `lastError`, so the
  // pair re-enters `pending()` and the retry runner's next pass.
  // Redriving it again while it is pending must fail fast (it still
  // has retries left), and one scripted 200 through the same signed
  // webhook clears the pair — the ledger ends pending 0, dead
  // letter 0. Hand-pinned expectations (see the fixture comment
  // above), asserted HERE, outside the printing: the dead-letter
  // snapshot before the redrive, the pending snapshot after it
  // (attempts 0, `lastAt` the redrive time, no `lastError`), the
  // pinned rejection for the second redrive, and the redelivery's
  // single POST carrying the byte-identical signed body. Zero
  // network, zero real waiting, no wall clock.
  const outboxRedriveNowMs = Date.parse(DEMO_OUTBOX_REDRIVE_NOW);
  const outboxRedriveDeadBefore = outbox.deadLetter();
  outbox.redrive(DEMO_OUTBOX_ENDPOINT, webhook.payload.eventId, {
    now: outboxRedriveNowMs,
  });
  const outboxRedrivePendingAfter = outbox.pending();
  const outboxRedriveDeadAfter = outbox.deadLetter();
  // Redriving the just-redriven pair again must fail fast: it is
  // pending now, with retries left — only a dead-lettered pair can
  // be redriven.
  let outboxRedrivePendingError: string | undefined;
  try {
    outbox.redrive(DEMO_OUTBOX_ENDPOINT, webhook.payload.eventId, {
      now: outboxRedriveNowMs,
    });
  } catch (err) {
    outboxRedrivePendingError =
      err instanceof Error ? err.message : String(err);
  }
  if (outboxRedrivePendingError !== DEMO_OUTBOX_REDRIVE_PENDING_ERROR) {
    throw new Error(
      `demo fixture broken: redriving the pending pair did not throw the pinned pending-redrive error (got ${JSON.stringify(
        outboxRedrivePendingError,
      )})`,
    );
  }
  const outboxRedriveCalls: Array<{
    url: string;
    method: string;
    body: string;
    signature: string;
  }> = [];
  const outboxRedriveFetch: typeof fetch = async (input, init) => {
    outboxRedriveCalls.push({
      url: String(input),
      method: String(init?.method ?? ""),
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const outboxRedriveDelivery = await deliverSettlementWebhook(
    DEMO_OUTBOX_ENDPOINT,
    webhook,
    { retries: 0, backoffMs: 0, fetchImpl: outboxRedriveFetch },
  );
  outbox.recordAttempt({
    endpoint: DEMO_OUTBOX_ENDPOINT,
    eventId: webhook.payload.eventId,
    ok: true,
    status: outboxRedriveDelivery.status,
    at: outboxRedriveNowMs,
  });
  const outboxPendingAfterRedrive = outbox.pending();
  const outboxDeadAfterRedrive = outbox.deadLetter();
  if (
    outboxRedriveDeadBefore.length !== 1 ||
    outboxRedriveDeadBefore[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxRedriveDeadBefore[0]?.eventId !== webhook.payload.eventId ||
    outboxRedriveDeadBefore[0]?.attempts !== DEMO_OUTBOX_MAX_ATTEMPTS ||
    outboxRedriveDeadBefore[0]?.lastError !==
      DEMO_OUTBOX_DEAD_LAST_ERROR ||
    outboxRedriveDeadBefore[0]?.lastAt !== outboxNowMs ||
    outboxRedrivePendingAfter.length !== 1 ||
    outboxRedrivePendingAfter[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxRedrivePendingAfter[0]?.eventId !== webhook.payload.eventId ||
    outboxRedrivePendingAfter[0]?.attempts !== 0 ||
    outboxRedrivePendingAfter[0]?.lastAt !== outboxRedriveNowMs ||
    outboxRedrivePendingAfter[0]?.lastError !== undefined ||
    outboxRedriveDeadAfter.length !== 0 ||
    outboxRedriveDelivery.status !== 200 ||
    outboxRedriveDelivery.attempts !== 1 ||
    outboxRedriveCalls.length !== 1 ||
    outboxRedriveCalls[0]?.url !== DEMO_OUTBOX_ENDPOINT ||
    outboxRedriveCalls[0]?.method !== "POST" ||
    outboxRedriveCalls[0]?.body !== JSON.stringify(webhook.payload) ||
    outboxRedriveCalls[0]?.signature !== webhook.signature ||
    outboxPendingAfterRedrive.length !== 0 ||
    outboxDeadAfterRedrive.length !== 0
  ) {
    throw new Error(
      "demo fixture broken: webhook outbox redrive segment does not match the pinned shape (dead-lettered pair at attempts 3 before the redrive, back to pending at attempts 0 with lastAt the redrive time and no lastError after it, one scripted 200 carrying the byte-identical signed body clearing the pair, ledger ends pending 0, dead letter 0)",
    );
  }
  lines.push(
    "",
    "Webhook outbox redrive (SettlementWebhookOutbox.redrive: the dead letter comes back to pending):",
    `  ${DEMO_OUTBOX_ENDPOINT} — event ${webhook.payload.eventId}: dead-lettered at attempts 3, redriven at ${DEMO_OUTBOX_REDRIVE_NOW} — back to pending, attempts reset to 0, lastAt stamped with the redrive time`,
    `  redriving the pending pair again rejected: ${DEMO_OUTBOX_REDRIVE_PENDING_ERROR}`,
    `  redelivery after the fix: 200 on the first attempt — the success cleared the pair; ledger ends pending 0, dead letter 0`,
  );

  // --- Webhook outbox retry: the opt-in retry loop over the pending ledger ---
  // The outbox and redrive segments above show the ledger and the
  // human's way back from the dead letter, but neither ever runs
  // the retry loop itself: `retrySettlementWebhookOutbox` is the
  // opt-in runner that re-delivers whatever is pending, so callers
  // do not hand-write the loop (and its two easiest mistakes:
  // retrying a dead letter, forgetting to clear a pair after a
  // success). Here it runs on its own fresh outbox — the main
  // outbox's ledger is already drained — with one pair that failed
  // once (pending, attempts 1): the stub `deliverOne` answers
  // 500 on the first re-delivery and 200 on the second, so with
  // `maxRounds: 2, backoffMs: 0, jitterMs: 0` the first round
  // records a second failure (attempts 2, still retryable) and
  // the second round's 200 acknowledges the pair — the summary
  // reports attempted 2, acknowledged 1, still pending 0, dead
  // letter 0. A `dryRun: true` rehearsal then runs over a second
  // pending pair (its own fixed eventId, one recorded failure):
  // it reports wouldRetry 1 with attempted 0 and acknowledged 0
  // and leaves the ledger untouched — the pair is still pending
  // at attempts 1 afterwards, and the stub was never called
  // again. Hand-pinned expectations, asserted HERE, outside the
  // printing: both summaries' exact counts, the stub's two calls
  // in order (false then true), the empty ledger after the live
  // run, and the untouched dry-run pair. Zero network, zero real
  // waiting (`backoffMs: 0`, and the runner's clock is the fixed
  // retry clock), no wall clock.
  const outboxRetryNowMs = Date.parse(DEMO_OUTBOX_RETRY_NOW);
  const outboxRetryOutbox = new SettlementWebhookOutbox({
    maxAttempts: DEMO_OUTBOX_MAX_ATTEMPTS,
    now: () => outboxRetryNowMs,
  });
  outboxRetryOutbox.recordAttempt({
    endpoint: DEMO_OUTBOX_ENDPOINT,
    eventId: DEMO_OUTBOX_RETRY_EVENT_ID,
    ok: false,
    status: 500,
    error: DEMO_OUTBOX_DEAD_LAST_ERROR,
    at: outboxRetryNowMs,
  });
  const outboxRetryDeliverCalls: Array<{
    endpoint: string;
    eventId: string;
    ok: boolean;
  }> = [];
  const outboxRetryDeliverOne = async (
    endpoint: string,
    eventId: string,
  ): Promise<boolean> => {
    // The endpoint is down on the first re-delivery (the scripted
    // 500) and back on the second (the scripted 200): a pair fails
    // at most once per call, so the per-pair call count decides.
    const priorCalls = outboxRetryDeliverCalls.filter(
      (call) => call.eventId === eventId,
    ).length;
    const ok = priorCalls >= 1;
    outboxRetryDeliverCalls.push({ endpoint, eventId, ok });
    return ok;
  };
  const outboxRetrySummary = await retrySettlementWebhookOutbox(
    outboxRetryOutbox,
    outboxRetryDeliverOne,
    {
      maxRounds: 2,
      backoffMs: 0,
      jitterMs: 0,
      now: () => outboxRetryNowMs,
    },
  );
  const outboxRetryPendingAfterLive = outboxRetryOutbox.pending();
  const outboxRetryDeadAfterLive = outboxRetryOutbox.deadLetter();
  outboxRetryOutbox.recordAttempt({
    endpoint: DEMO_OUTBOX_ENDPOINT,
    eventId: DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID,
    ok: false,
    status: 500,
    error: DEMO_OUTBOX_DEAD_LAST_ERROR,
    at: outboxRetryNowMs,
  });
  const outboxRetryDryRunSummary = await retrySettlementWebhookOutbox(
    outboxRetryOutbox,
    outboxRetryDeliverOne,
    { dryRun: true, backoffMs: 0, jitterMs: 0, now: () => outboxRetryNowMs },
  );
  const outboxRetryDryRunPendingAfter = outboxRetryOutbox.pending();
  if (
    outboxRetrySummary.attempted !== 2 ||
    outboxRetrySummary.acknowledged !== 1 ||
    outboxRetrySummary.stillPending !== 0 ||
    outboxRetrySummary.deadLettered !== 0 ||
    outboxRetrySummary.aborted !== false ||
    outboxRetrySummary.wouldRetry !== undefined ||
    outboxRetryDeliverCalls.length !== 2 ||
    outboxRetryDeliverCalls[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxRetryDeliverCalls[0]?.eventId !== DEMO_OUTBOX_RETRY_EVENT_ID ||
    outboxRetryDeliverCalls[0]?.ok !== false ||
    outboxRetryDeliverCalls[1]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxRetryDeliverCalls[1]?.eventId !== DEMO_OUTBOX_RETRY_EVENT_ID ||
    outboxRetryDeliverCalls[1]?.ok !== true ||
    outboxRetryPendingAfterLive.length !== 0 ||
    outboxRetryDeadAfterLive.length !== 0 ||
    outboxRetryDryRunSummary.attempted !== 0 ||
    outboxRetryDryRunSummary.acknowledged !== 0 ||
    outboxRetryDryRunSummary.stillPending !== 1 ||
    outboxRetryDryRunSummary.deadLettered !== 0 ||
    outboxRetryDryRunSummary.aborted !== false ||
    outboxRetryDryRunSummary.wouldRetry?.length !== 1 ||
    outboxRetryDryRunSummary.wouldRetry[0]?.endpoint !==
      DEMO_OUTBOX_ENDPOINT ||
    outboxRetryDryRunSummary.wouldRetry[0]?.eventId !==
      DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID ||
    outboxRetryDryRunSummary.wouldRetry[0]?.wouldRetry !== true ||
    outboxRetryDryRunPendingAfter.length !== 1 ||
    outboxRetryDryRunPendingAfter[0]?.endpoint !== DEMO_OUTBOX_ENDPOINT ||
    outboxRetryDryRunPendingAfter[0]?.eventId !==
      DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID ||
    outboxRetryDryRunPendingAfter[0]?.attempts !== 1 ||
    outboxRetryDryRunPendingAfter[0]?.lastError !==
      DEMO_OUTBOX_DEAD_LAST_ERROR ||
    outboxRetryDryRunPendingAfter[0]?.lastAt !== outboxRetryNowMs
  ) {
    throw new Error(
      "demo fixture broken: webhook outbox retry segment does not match the pinned shape (live run attempted 2, acknowledged 1, still pending 0, dead letter 0 with the stub answering 500 then 200; dry run wouldRetry 1 with attempted 0, acknowledged 0 and the rehearsed pair still pending at attempts 1)",
    );
  }
  lines.push(
    "",
    "Webhook outbox retry (retrySettlementWebhookOutbox: the opt-in retry loop over the pending ledger):",
    `  ${DEMO_OUTBOX_ENDPOINT} — event ${DEMO_OUTBOX_RETRY_EVENT_ID}: 1 recorded failure (pending, attempts 1), then the retry runner with maxRounds 2, backoffMs 0, jitterMs 0`,
    `  round 1: re-delivery 500 — recorded, attempts 2; round 2: re-delivery 200 — acknowledged; summary attempted 2, acknowledged 1, still pending 0, dead letter 0`,
    `  dry run rehearsal on event ${DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID}: 1 pending pair, wouldRetry 1 — attempted 0, acknowledged 0, ledger unchanged (pending 1, attempts 1)`,
  );

  // --- Caller string length limits: caller-supplied strings (final closing) ---
  // The seven caps the library enforces on caller-supplied
  // strings — dispatch `actor` (256), webhook `eventId`
  // (256), escrow id (256), quorum approval `evidence` (32,768),
  // dispatch `idempotencyKey` (256), dispatch `note` (32,768),
  // dispatch `settlementRef` (256) — are each shown twice on a
  // branch escrow / the main report / a fresh quorum: once one
  // character over the cap (rejected with the pinned error and
  // zero residue) and once exactly at the cap (accepted
  // verbatim, never truncated). The overlong `idempotencyKey`
  // is retried to prove it was never consumed, and the at-cap
  // FUND is replayed with the same key to prove the replay is
  // a no-op. The at-cap `eventId` builds a second signed
  // webhook over the main report that still verifies. All
  // expectations are asserted HERE, outside the printing,
  // against the hand-pinned fixtures above: a guard that
  // silently passed an overlong value, or whose error wording
  // drifted, would fail the demo itself, not just a test.
  // Zero network, zero randomness, fixed timestamps throughout
  // (the quorum's clock is pinned; the overlong strings are
  // never printed in full, only their lengths).
  const limitsEscrow = new Escrow(DEMO_LIMITS_ESCROW_ID);
  // Overlong note: rejected before any state moves. The at-cap
  // note below is the note on the successful FUND.
  let limitsNoteError: string | undefined;
  try {
    limitsEscrow.dispatch(
      "FUND",
      DEMO_LIMITS_OVERLONG_NOTE,
      DEMO_LIMITS_FUND_AMOUNT,
      { actor: "sponsor", at: DEMO_LIMITS_FUND_AT },
    );
  } catch (err) {
    limitsNoteError = err instanceof Error ? err.message : String(err);
  }
  if (limitsNoteError !== DEMO_LIMITS_NOTE_ERROR) {
    throw new Error(
      `demo fixture broken: overlong note FUND did not throw the pinned note length error (got ${JSON.stringify(
        limitsNoteError,
      )})`,
    );
  }
  const limitsAfterNoteRejectState = limitsEscrow.state;
  const limitsAfterNoteRejectLen = limitsEscrow.history.length;
  if (
    limitsAfterNoteRejectState !== "CREATED" ||
    limitsAfterNoteRejectLen !== 0
  ) {
    throw new Error(
      "demo fixture broken: rejected overlong-note FUND left state/history residue",
    );
  }
  // Overlong actor: rejected before any state moves.
  let limitsActorError: string | undefined;
  try {
    limitsEscrow.dispatch(
      "FUND",
      "Deposit locked (wire received)",
      DEMO_LIMITS_FUND_AMOUNT,
      { actor: DEMO_LIMITS_OVERLONG_ACTOR, at: DEMO_LIMITS_FUND_AT },
    );
  } catch (err) {
    limitsActorError = err instanceof Error ? err.message : String(err);
  }
  if (limitsActorError !== DEMO_LIMITS_ACTOR_ERROR) {
    throw new Error(
      `demo fixture broken: overlong actor FUND did not throw the pinned actor length error (got ${JSON.stringify(
        limitsActorError,
      )})`,
    );
  }
  // TypeScript narrows the `state` / `history` getters across
  // checks, so each assertion reads its own snapshot into a local.
  const limitsAfterActorRejectState = limitsEscrow.state;
  const limitsAfterActorRejectLen = limitsEscrow.history.length;
  if (
    limitsAfterActorRejectState !== "CREATED" ||
    limitsAfterActorRejectLen !== 0
  ) {
    throw new Error(
      "demo fixture broken: rejected overlong-actor FUND left state/history residue",
    );
  }
  // Overlong idempotency key: rejected, and the key is not consumed.
  let limitsIdempotencyKeyError: string | undefined;
  try {
    limitsEscrow.dispatch(
      "FUND",
      "Deposit locked (wire received)",
      DEMO_LIMITS_FUND_AMOUNT,
      {
        actor: "sponsor",
        at: DEMO_LIMITS_FUND_AT,
        idempotencyKey: DEMO_LIMITS_OVERLONG_IDEMPOTENCY_KEY,
      },
    );
  } catch (err) {
    limitsIdempotencyKeyError =
      err instanceof Error ? err.message : String(err);
  }
  if (limitsIdempotencyKeyError !== DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR) {
    throw new Error(
      `demo fixture broken: overlong idempotencyKey FUND did not throw the pinned key length error (got ${JSON.stringify(
        limitsIdempotencyKeyError,
      )})`,
    );
  }
  const limitsAfterKeyRejectState = limitsEscrow.state;
  const limitsAfterKeyRejectLen = limitsEscrow.history.length;
  if (
    limitsAfterKeyRejectState !== "CREATED" ||
    limitsAfterKeyRejectLen !== 0
  ) {
    throw new Error(
      "demo fixture broken: rejected overlong-key FUND left state/history residue",
    );
  }
  // The rejected key was never recorded: retrying it still reports
  // the length error, never a replay no-op.
  let limitsIdempotencyKeyRetryError: string | undefined;
  try {
    limitsEscrow.dispatch(
      "FUND",
      "Deposit locked (wire received)",
      DEMO_LIMITS_FUND_AMOUNT,
      {
        actor: "sponsor",
        at: DEMO_LIMITS_FUND_AT,
        idempotencyKey: DEMO_LIMITS_OVERLONG_IDEMPOTENCY_KEY,
      },
    );
  } catch (err) {
    limitsIdempotencyKeyRetryError =
      err instanceof Error ? err.message : String(err);
  }
  if (limitsIdempotencyKeyRetryError !== DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR) {
    throw new Error(
      `demo fixture broken: retrying the rejected overlong idempotencyKey did not throw the pinned key length error (got ${JSON.stringify(
        limitsIdempotencyKeyRetryError,
      )})`,
    );
  }
  // At-cap actor + at-cap key: the FUND lands, and replaying the
  // same FUND with the same key is a no-op (history stays 1).
  const limitsFundState = limitsEscrow.dispatch(
    "FUND",
    DEMO_LIMITS_AT_LIMIT_NOTE,
    DEMO_LIMITS_FUND_AMOUNT,
    {
      actor: DEMO_LIMITS_AT_LIMIT_ACTOR,
      at: DEMO_LIMITS_FUND_AT,
      idempotencyKey: DEMO_LIMITS_AT_LIMIT_IDEMPOTENCY_KEY,
    },
  );
  const limitsAfterFundState = limitsEscrow.state;
  const limitsAfterFundLen = limitsEscrow.history.length;
  if (
    limitsFundState !== "FUNDED" ||
    limitsAfterFundState !== "FUNDED" ||
    limitsAfterFundLen !== 1 ||
    limitsEscrow.history[0]?.note?.length !== MAX_NOTE_LENGTH
  ) {
    throw new Error(
      "demo fixture broken: at-cap actor/key/note FUND did not reach FUNDED with 1 history entry carrying the full 32768-character note",
    );
  }
  const limitsReplayState = limitsEscrow.dispatch(
    "FUND",
    DEMO_LIMITS_AT_LIMIT_NOTE,
    DEMO_LIMITS_FUND_AMOUNT,
    {
      actor: DEMO_LIMITS_AT_LIMIT_ACTOR,
      at: DEMO_LIMITS_FUND_AT,
      idempotencyKey: DEMO_LIMITS_AT_LIMIT_IDEMPOTENCY_KEY,
    },
  );
  const limitsAfterReplayLen = limitsEscrow.history.length;
  if (limitsReplayState !== "FUNDED" || limitsAfterReplayLen !== 1) {
    throw new Error(
      "demo fixture broken: replaying the at-cap-key FUND was not a no-op (history moved)",
    );
  }
  // Overlong eventId: the webhook is never built.
  let limitsEventIdError: string | undefined;
  try {
    buildSettlementWebhook(report, {
      secret: DEMO_WEBHOOK_SECRET,
      now: DEMO_WEBHOOK_AT,
      eventId: DEMO_LIMITS_OVERLONG_EVENT_ID,
    });
  } catch (err) {
    limitsEventIdError = err instanceof Error ? err.message : String(err);
  }
  if (limitsEventIdError !== DEMO_LIMITS_EVENT_ID_ERROR) {
    throw new Error(
      `demo fixture broken: overlong eventId webhook build did not throw the pinned eventId length error (got ${JSON.stringify(
        limitsEventIdError,
      )})`,
    );
  }
  // At-cap eventId: builds over the same report and still verifies.
  const limitsAtLimitWebhook = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_LIMITS_AT_LIMIT_EVENT_ID,
  });
  if (limitsAtLimitWebhook.payload.eventId !== DEMO_LIMITS_AT_LIMIT_EVENT_ID) {
    throw new Error(
      "demo fixture broken: at-cap eventId webhook did not carry the at-cap eventId verbatim",
    );
  }
  const limitsAtLimitWebhookVerified = verifySettlementWebhook(
    JSON.stringify(limitsAtLimitWebhook.payload),
    limitsAtLimitWebhook.signature,
    DEMO_WEBHOOK_SECRET,
  );
  if (!limitsAtLimitWebhookVerified) {
    throw new Error(
      "demo fixture broken: at-cap eventId webhook did not verify",
    );
  }
  // Overlong escrow id: nothing is constructed.
  let limitsEscrowIdError: string | undefined;
  try {
    new Escrow(DEMO_LIMITS_OVERLONG_ESCROW_ID);
  } catch (err) {
    limitsEscrowIdError = err instanceof Error ? err.message : String(err);
  }
  if (limitsEscrowIdError !== DEMO_LIMITS_ESCROW_ID_ERROR) {
    throw new Error(
      `demo fixture broken: overlong escrow id construction did not throw the pinned id length error (got ${JSON.stringify(
        limitsEscrowIdError,
      )})`,
    );
  }
  const limitsAtLimitEscrow = new Escrow(DEMO_LIMITS_AT_LIMIT_ESCROW_ID);
  if (limitsAtLimitEscrow.id !== DEMO_LIMITS_AT_LIMIT_ESCROW_ID) {
    throw new Error(
      "demo fixture broken: at-cap escrow id was not accepted verbatim",
    );
  }
  // Overlong quorum evidence: refused before anything is recorded.
  const limitsQuorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => Date.parse(DEMO_LIMITS_QUORUM_AT),
  });
  let limitsEvidenceError: string | undefined;
  try {
    limitsQuorum.approve(
      DEMO_QUORUM_SIGNERS[0],
      DEMO_LIMITS_OVERLONG_EVIDENCE,
    );
  } catch (err) {
    limitsEvidenceError = err instanceof Error ? err.message : String(err);
  }
  if (limitsEvidenceError !== DEMO_LIMITS_EVIDENCE_ERROR) {
    throw new Error(
      `demo fixture broken: overlong quorum evidence approve did not throw the pinned evidence length error (got ${JSON.stringify(
        limitsEvidenceError,
      )})`,
    );
  }
  if (
    limitsQuorum.approvalCount() !== 0 ||
    limitsQuorum.approvalLog().length !== 0
  ) {
    throw new Error(
      "demo fixture broken: rejected overlong-evidence approve left quorum residue",
    );
  }
  // At-cap evidence: recorded verbatim, counted once.
  limitsQuorum.approve(
    DEMO_QUORUM_SIGNERS[0],
    DEMO_LIMITS_AT_LIMIT_EVIDENCE,
  );
  const limitsQuorumApprovalCount = limitsQuorum.approvalCount();
  const limitsQuorumLog = limitsQuorum.approvalLog();
  if (
    limitsQuorumApprovalCount !== 1 ||
    limitsQuorumLog.length !== 1 ||
    limitsQuorumLog[0]?.signerId !== DEMO_QUORUM_SIGNERS[0] ||
    limitsQuorumLog[0]?.evidence?.length !== MAX_EVIDENCE_LENGTH
  ) {
    throw new Error(
      "demo fixture broken: at-cap evidence approve did not record one approval carrying the full 32768-character evidence",
    );
  }
  // Overlong settlementRef: a branch escrow driven to VERIFIED
  // refuses the RELEASE and stays VERIFIED; the at-cap ref then
  // releases it and is recorded verbatim.
  const limitsRefEscrow = new Escrow(DEMO_LIMITS_REF_ESCROW_ID);
  limitsRefEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_LIMITS_FUND_AMOUNT,
    { actor: "sponsor", at: DEMO_LIMITS_FUND_AT },
  );
  limitsRefEscrow.dispatch("SUBMIT_MILESTONE", "Milestone 1 delivered", undefined, {
    at: DEMO_LIMITS_FUND_AT,
  });
  limitsRefEscrow.dispatch("VERIFY_PASS", "Milestone 1 verified", undefined, {
    at: DEMO_LIMITS_FUND_AT,
  });
  let limitsSettlementRefError: string | undefined;
  try {
    limitsRefEscrow.dispatch("RELEASE", "Funds released", undefined, {
      at: DEMO_LIMITS_FUND_AT,
      settlementRef: DEMO_LIMITS_OVERLONG_SETTLEMENT_REF,
    });
  } catch (err) {
    limitsSettlementRefError =
      err instanceof Error ? err.message : String(err);
  }
  if (limitsSettlementRefError !== DEMO_LIMITS_SETTLEMENT_REF_ERROR) {
    throw new Error(
      `demo fixture broken: overlong settlementRef RELEASE did not throw the pinned settlementRef length error (got ${JSON.stringify(
        limitsSettlementRefError,
      )})`,
    );
  }
  const limitsAfterRefRejectState = limitsRefEscrow.state;
  const limitsAfterRefRejectLen = limitsRefEscrow.history.length;
  if (
    limitsAfterRefRejectState !== "VERIFIED" ||
    limitsAfterRefRejectLen !== 3
  ) {
    throw new Error(
      "demo fixture broken: rejected overlong-settlementRef RELEASE left state/history residue",
    );
  }
  const limitsRefReleaseState = limitsRefEscrow.dispatch(
    "RELEASE",
    "Funds released",
    undefined,
    {
      at: DEMO_LIMITS_FUND_AT,
      settlementRef: DEMO_LIMITS_AT_LIMIT_SETTLEMENT_REF,
    },
  );
  if (
    limitsRefReleaseState !== "RELEASED" ||
    limitsRefEscrow.history.length !== 4 ||
    limitsRefEscrow.history[3]?.settlementRef?.length !==
      MAX_SETTLEMENT_REF_LENGTH
  ) {
    throw new Error(
      "demo fixture broken: at-cap settlementRef RELEASE did not reach RELEASED carrying the full 256-character ref",
    );
  }
  lines.push(
    "",
    "Caller string length limits (caller-supplied identifiers are capped, never truncated):",
    `  actor: ${MAX_ACTOR_LENGTH + 1} chars rejected — "${limitsActorError}" — state/history unchanged; ${MAX_ACTOR_LENGTH} chars accepted`,
    `  eventId: ${MAX_EVENT_ID_LENGTH + 1} chars rejected — "${limitsEventIdError}" — no webhook built; ${MAX_EVENT_ID_LENGTH} chars accepted and verifies`,
    `  escrow id: ${MAX_ESCROW_ID_LENGTH + 1} chars rejected — "${limitsEscrowIdError}" — nothing constructed; ${MAX_ESCROW_ID_LENGTH} chars accepted`,
    `  quorum evidence: ${MAX_EVIDENCE_LENGTH + 1} chars rejected — "${limitsEvidenceError}" — approval log unchanged; ${MAX_EVIDENCE_LENGTH} chars accepted (approvalCount ${limitsQuorumApprovalCount})`,
    `  idempotencyKey: ${MAX_IDEMPOTENCY_KEY_LENGTH + 1} chars rejected — "${limitsIdempotencyKeyError}" — key not consumed, history unchanged; ${MAX_IDEMPOTENCY_KEY_LENGTH} chars accepted and a replay with the same key is a no-op`,
    `  note: ${MAX_NOTE_LENGTH + 1} chars rejected — "${limitsNoteError}" — state/history unchanged; ${MAX_NOTE_LENGTH} chars accepted on the FUND entry`,
    `  settlementRef: ${MAX_SETTLEMENT_REF_LENGTH + 1} chars rejected — "${limitsSettlementRefError}" — escrow stayed VERIFIED; ${MAX_SETTLEMENT_REF_LENGTH} chars accepted and recorded on the RELEASE entry`,
  );

  // --- Event-level RBAC: rolePolicy gates covered events to the listed actors (final closing) ---
  // Every segment above dispatches with named actors, but nothing
  // ever checked WHO may dispatch WHAT — the demo's actors were
  // pure audit decoration. The opt-in `rolePolicy`
  // (EscrowOptions, unit-tested since the RBAC tests landed)
  // maps covered events to an actor allowlist: a covered
  // dispatch whose actor is missing or outside the list throws
  // `actor not authorized for …` after the transition-legality
  // check and before anything is appended; uncovered events
  // skip the check entirely; an escrow built without a policy
  // skips it everywhere. Two dedicated escrows are driven under
  // fixed literal timestamps — no network, no randomness, no
  // wall clock:
  //   - DEMO-ESC-RBAC carries the pinned DEMO_ROLE_POLICY
  //     (FUND: [sponsor], DISPUTE: [moderator],
  //     ARBITRATE_RELEASE / ARBITRATE_REFUND: [arbiter]). Its
  //     FUND by creator and its actor-less FUND are both
  //     rejected with the pinned errors, leaving CREATED / 0
  //     entries; the allowlisted sponsor then funds it; the
  //     two uncovered events (SUBMIT_MILESTONE, VERIFY_PASS)
  //     run with no actor at all to VERIFIED / 3 entries;
  //     DISPUTE by creator and actor-less DISPUTE are both
  //     rejected, leaving VERIFIED / 3 entries; the moderator
  //     then disputes; ARBITRATE_RELEASE by moderator and
  //     actor-less ARBITRATE_RELEASE are both rejected,
  //     leaving DISPUTED / 4 entries; the arbiter then
  //     arbitrates to RELEASED.
  //   - DEMO-ESC-RBAC-DEFAULT carries no policy: the same drive
  //     to DISPUTED and an actor-less ARBITRATE_RELEASE both
  //     succeed — the pre-policy behavior, unchanged.
  // Hand-written expectations — written out here from the
  // EscrowOptions docs and the RBAC tests, never derived from
  // the gate itself. The segment asserts all of this here,
  // outside the printed lines: an authorization verdict that
  // drifted would fail the demo itself, not just a test.
  // Honest limit: the allowlist checks the actor NAME a
  // dispatch carries; authenticating that the caller really is
  // that actor is the caller's job, not this library's.
  const rolePolicyEscrow = new Escrow(DEMO_ROLE_POLICY_ESCROW_ID, {
    rolePolicy: DEMO_ROLE_POLICY,
  });
  let rolePolicyFundUnauthorizedError: string | undefined;
  try {
    rolePolicyEscrow.dispatch(
      "FUND",
      "Deposit locked (wire received)",
      DEMO_ROLE_POLICY_FUND_AMOUNT,
      { actor: "creator", at: DEMO_ROLE_POLICY_FUND_AT },
    );
  } catch (err) {
    rolePolicyFundUnauthorizedError =
      err instanceof Error ? err.message : String(err);
  }
  let rolePolicyFundMissingActorError: string | undefined;
  try {
    rolePolicyEscrow.dispatch(
      "FUND",
      "Deposit locked (wire received)",
      DEMO_ROLE_POLICY_FUND_AMOUNT,
      { at: DEMO_ROLE_POLICY_FUND_AT },
    );
  } catch (err) {
    rolePolicyFundMissingActorError =
      err instanceof Error ? err.message : String(err);
  }
  const rolePolicyStateAfterFundRejects = rolePolicyEscrow.state;
  const rolePolicyHistoryLengthAfterFundRejects =
    rolePolicyEscrow.history.length;
  rolePolicyEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_ROLE_POLICY_FUND_AMOUNT,
    { actor: "sponsor", at: DEMO_ROLE_POLICY_FUND_AT },
  );
  rolePolicyEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Milestone 1 delivered",
    undefined,
    { at: DEMO_ROLE_POLICY_SUBMIT_AT },
  );
  rolePolicyEscrow.dispatch("VERIFY_PASS", "Milestone 1 verified", undefined, {
    at: DEMO_ROLE_POLICY_VERIFY_AT,
  });
  let rolePolicyDisputeUnauthorizedError: string | undefined;
  try {
    rolePolicyEscrow.dispatch("DISPUTE", "Delivery disputed", undefined, {
      actor: "creator",
      at: DEMO_ROLE_POLICY_DISPUTE_AT,
    });
  } catch (err) {
    rolePolicyDisputeUnauthorizedError =
      err instanceof Error ? err.message : String(err);
  }
  let rolePolicyDisputeMissingActorError: string | undefined;
  try {
    rolePolicyEscrow.dispatch("DISPUTE", "Delivery disputed", undefined, {
      at: DEMO_ROLE_POLICY_DISPUTE_AT,
    });
  } catch (err) {
    rolePolicyDisputeMissingActorError =
      err instanceof Error ? err.message : String(err);
  }
  const rolePolicyStateAfterDisputeRejects = rolePolicyEscrow.state;
  const rolePolicyHistoryLengthAfterDisputeRejects =
    rolePolicyEscrow.history.length;
  rolePolicyEscrow.dispatch("DISPUTE", "Delivery disputed", undefined, {
    actor: "moderator",
    at: DEMO_ROLE_POLICY_DISPUTE_AT,
  });
  let rolePolicyArbitrateUnauthorizedError: string | undefined;
  try {
    rolePolicyEscrow.dispatch(
      "ARBITRATE_RELEASE",
      "Arbitration: release to creator",
      undefined,
      { actor: "moderator", at: DEMO_ROLE_POLICY_ARBITRATE_AT },
    );
  } catch (err) {
    rolePolicyArbitrateUnauthorizedError =
      err instanceof Error ? err.message : String(err);
  }
  let rolePolicyArbitrateMissingActorError: string | undefined;
  try {
    rolePolicyEscrow.dispatch(
      "ARBITRATE_RELEASE",
      "Arbitration: release to creator",
      undefined,
      { at: DEMO_ROLE_POLICY_ARBITRATE_AT },
    );
  } catch (err) {
    rolePolicyArbitrateMissingActorError =
      err instanceof Error ? err.message : String(err);
  }
  const rolePolicyStateAfterArbitrateRejects = rolePolicyEscrow.state;
  const rolePolicyHistoryLengthAfterArbitrateRejects =
    rolePolicyEscrow.history.length;
  rolePolicyEscrow.dispatch(
    "ARBITRATE_RELEASE",
    "Arbitration: release to creator",
    undefined,
    { actor: "arbiter", at: DEMO_ROLE_POLICY_ARBITRATE_AT },
  );
  const rolePolicyDefaultEscrow = new Escrow(
    DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID,
  );
  rolePolicyDefaultEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_ROLE_POLICY_FUND_AMOUNT,
    { at: DEMO_ROLE_POLICY_FUND_AT },
  );
  rolePolicyDefaultEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Milestone 1 delivered",
    undefined,
    { at: DEMO_ROLE_POLICY_SUBMIT_AT },
  );
  rolePolicyDefaultEscrow.dispatch(
    "VERIFY_PASS",
    "Milestone 1 verified",
    undefined,
    { at: DEMO_ROLE_POLICY_VERIFY_AT },
  );
  rolePolicyDefaultEscrow.dispatch("DISPUTE", "Delivery disputed", undefined, {
    at: DEMO_ROLE_POLICY_DISPUTE_AT,
  });
  rolePolicyDefaultEscrow.dispatch(
    "ARBITRATE_RELEASE",
    "Arbitration: release to creator",
    undefined,
    { at: DEMO_ROLE_POLICY_ARBITRATE_AT },
  );
  const rolePolicyDefaultState = rolePolicyDefaultEscrow.state;
  const rolePolicyDefaultHistoryLength =
    rolePolicyDefaultEscrow.history.length;
  if (
    rolePolicyFundUnauthorizedError !==
      'actor not authorized for FUND: "creator" is not in [sponsor]' ||
    rolePolicyFundMissingActorError !==
      "actor not authorized for FUND: policy requires an actor in [sponsor]" ||
    rolePolicyStateAfterFundRejects !== "CREATED" ||
    rolePolicyHistoryLengthAfterFundRejects !== 0 ||
    rolePolicyDisputeUnauthorizedError !==
      'actor not authorized for DISPUTE: "creator" is not in [moderator]' ||
    rolePolicyDisputeMissingActorError !==
      "actor not authorized for DISPUTE: policy requires an actor in [moderator]" ||
    rolePolicyStateAfterDisputeRejects !== "VERIFIED" ||
    rolePolicyHistoryLengthAfterDisputeRejects !== 3 ||
    rolePolicyArbitrateUnauthorizedError !==
      'actor not authorized for ARBITRATE_RELEASE: "moderator" is not in [arbiter]' ||
    rolePolicyArbitrateMissingActorError !==
      "actor not authorized for ARBITRATE_RELEASE: policy requires an actor in [arbiter]" ||
    rolePolicyStateAfterArbitrateRejects !== "DISPUTED" ||
    rolePolicyHistoryLengthAfterArbitrateRejects !== 4 ||
    rolePolicyEscrow.state !== "RELEASED" ||
    rolePolicyEscrow.history.length !== 5 ||
    rolePolicyEscrow.history[0]?.event !== "FUND" ||
    rolePolicyEscrow.history[0]?.actor !== "sponsor" ||
    rolePolicyEscrow.history[0]?.at !== DEMO_ROLE_POLICY_FUND_AT ||
    rolePolicyEscrow.history[1]?.actor !== undefined ||
    rolePolicyEscrow.history[4]?.event !== "ARBITRATE_RELEASE" ||
    rolePolicyEscrow.history[4]?.actor !== "arbiter" ||
    rolePolicyEscrow.history[4]?.at !== DEMO_ROLE_POLICY_ARBITRATE_AT ||
    rolePolicyDefaultState !== "RELEASED" ||
    rolePolicyDefaultHistoryLength !== 5 ||
    rolePolicyDefaultEscrow.history[4]?.event !== "ARBITRATE_RELEASE" ||
    rolePolicyDefaultEscrow.history[4]?.actor !== undefined
  ) {
    throw new Error(
      "demo fixture broken: rolePolicy does not match the hand-pinned contract (a covered event must reject an actor outside the allowlist and a missing actor with the pinned errors and no state or history change, an allowlisted actor must advance the escrow, uncovered events must run actor-less, and an escrow without a policy must arbitrate actor-less exactly as before)",
    );
  }
  lines.push(
    "",
    "Event-level RBAC (rolePolicy gates covered events to the listed actors):",
    `  policy escrow ${DEMO_ROLE_POLICY_ESCROW_ID} (constructed with rolePolicy { FUND: [sponsor], DISPUTE: [moderator], ARBITRATE_RELEASE: [arbiter], ARBITRATE_REFUND: [arbiter] }): FUND by sponsor at ${DEMO_ROLE_POLICY_FUND_AT} -> FUNDED; SUBMIT_MILESTONE and VERIFY_PASS with no actor -> VERIFIED (events the policy does not cover are unrestricted — no actor needed; the allowlist is an authorization check on the actor name, not identity authentication — a real deployment authenticates its actors itself)`,
    `  covered event, wrong or missing actor (${DEMO_ROLE_POLICY_ESCROW_ID}): FUND by creator -> rejected: "${rolePolicyFundUnauthorizedError}"; FUND with no actor -> rejected: "${rolePolicyFundMissingActorError}"; state after both rejections: ${rolePolicyStateAfterFundRejects}, history entries: ${rolePolicyHistoryLengthAfterFundRejects} (a rejected dispatch appends nothing — the check runs before the audit entry is written)`,
    `  DISPUTE by creator -> rejected: "${rolePolicyDisputeUnauthorizedError}"; DISPUTE with no actor -> rejected: "${rolePolicyDisputeMissingActorError}"; state after both rejections: ${rolePolicyStateAfterDisputeRejects}, history entries: ${rolePolicyHistoryLengthAfterDisputeRejects}`,
    `  ARBITRATE_RELEASE by moderator -> rejected: "${rolePolicyArbitrateUnauthorizedError}"; ARBITRATE_RELEASE with no actor -> rejected: "${rolePolicyArbitrateMissingActorError}"; state after both rejections: ${rolePolicyStateAfterArbitrateRejects}, history entries: ${rolePolicyHistoryLengthAfterArbitrateRejects}; ARBITRATE_RELEASE by arbiter -> RELEASED`,
    `  no policy, no check (${DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID}): an escrow constructed without rolePolicy is driven FUND -> SUBMIT_MILESTONE -> VERIFY_PASS -> DISPUTE -> ARBITRATE_RELEASE with no actor at all -> RELEASED, history entries: ${rolePolicyDefaultHistoryLength} (omitting the policy preserves the exact pre-policy behavior — no event requires an actor anywhere)`,
  );

  // --- Settlement position: settlementPosition funded/released/locked triple (final closing) ---
  // Three escrows on the golden 10,630 deposit mirror the bench
  // fixture (#1644): funded-only, one 4,000 PARTIAL_RELEASE
  // tranche, and fully RELEASED. The triples are hand-pinned
  // from settlementPosition's documented semantics, including
  // the terminal non-additivity the README warns about.
  const settlementPositionFundedEscrow = new Escrow(
    DEMO_SETTLEMENT_POSITION_FUNDED_ID,
  );
  settlementPositionFundedEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_SETTLEMENT_POSITION_FUND_AMOUNT,
    { at: DEMO_SETTLEMENT_POSITION_FUND_AT },
  );
  const settlementPositionPartialEscrow = new Escrow(
    DEMO_SETTLEMENT_POSITION_PARTIAL_ID,
  );
  settlementPositionPartialEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_SETTLEMENT_POSITION_FUND_AMOUNT,
    { at: DEMO_SETTLEMENT_POSITION_FUND_AT },
  );
  settlementPositionPartialEscrow.dispatch(
    "PARTIAL_RELEASE",
    "First tranche released",
    DEMO_SETTLEMENT_POSITION_PARTIAL_AMOUNT,
    { at: DEMO_SETTLEMENT_POSITION_PARTIAL_AT },
  );
  const settlementPositionReleasedEscrow = new Escrow(
    DEMO_SETTLEMENT_POSITION_RELEASED_ID,
  );
  settlementPositionReleasedEscrow.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_SETTLEMENT_POSITION_FUND_AMOUNT,
    { at: DEMO_SETTLEMENT_POSITION_FUND_AT },
  );
  settlementPositionReleasedEscrow.dispatch(
    "SUBMIT_MILESTONE",
    "Milestone 1 delivered",
    undefined,
    { at: DEMO_SETTLEMENT_POSITION_SUBMIT_AT },
  );
  settlementPositionReleasedEscrow.dispatch(
    "VERIFY_PASS",
    "Milestone 1 verified",
    undefined,
    { at: DEMO_SETTLEMENT_POSITION_VERIFY_AT },
  );
  settlementPositionReleasedEscrow.dispatch(
    "RELEASE",
    "Funds released to creator",
    undefined,
    { at: DEMO_SETTLEMENT_POSITION_RELEASE_AT },
  );
  const settlementPositionFunded = settlementPosition(
    settlementPositionFundedEscrow,
  );
  const settlementPositionPartial = settlementPosition(
    settlementPositionPartialEscrow,
  );
  const settlementPositionReleased = settlementPosition(
    settlementPositionReleasedEscrow,
  );
  if (
    settlementPositionFundedEscrow.state !== "FUNDED" ||
    settlementPositionFundedEscrow.history.length !== 1 ||
    settlementPositionPartialEscrow.state !== "FUNDED" ||
    settlementPositionPartialEscrow.history.length !== 2 ||
    settlementPositionReleasedEscrow.state !== "RELEASED" ||
    settlementPositionReleasedEscrow.history.length !== 4 ||
    settlementPositionFunded.funded !== 10630 ||
    settlementPositionFunded.released !== 0 ||
    settlementPositionFunded.locked !== 10630 ||
    settlementPositionPartial.funded !== 10630 ||
    settlementPositionPartial.released !== 4000 ||
    settlementPositionPartial.locked !== 6630 ||
    settlementPositionReleased.funded !== 10630 ||
    settlementPositionReleased.released !== 0 ||
    settlementPositionReleased.locked !== 0
  ) {
    throw new Error(
      "demo fixture broken: settlementPosition figures do not match the hand-pinned contract (funded-only { funded: 10630, released: 0, refunded: 0, locked: 10630 }, partially released { funded: 10630, released: 4000, refunded: 0, locked: 6630 }, released { funded: 10630, released: 0, refunded: 0, locked: 0 } — the terminal leg is not a tranche)",
    );
  }
  lines.push(
    "",
    "Settlement position (settlementPosition: the funded / released / refunded / locked figures for one escrow):",
    `  funded (${DEMO_SETTLEMENT_POSITION_FUNDED_ID}): FUND ${DEMO_SETTLEMENT_POSITION_FUND_AMOUNT} at ${DEMO_SETTLEMENT_POSITION_FUND_AT} -> FUNDED, settlementPosition -> { funded: ${settlementPositionFunded.funded}, released: ${settlementPositionFunded.released}, refunded: ${settlementPositionFunded.refunded}, locked: ${settlementPositionFunded.locked} } (nothing released yet, so funded = released + refunded + locked)`,
    `  partially released (${DEMO_SETTLEMENT_POSITION_PARTIAL_ID}): FUND ${DEMO_SETTLEMENT_POSITION_FUND_AMOUNT}, then PARTIAL_RELEASE ${DEMO_SETTLEMENT_POSITION_PARTIAL_AMOUNT} at ${DEMO_SETTLEMENT_POSITION_PARTIAL_AT} -> still FUNDED, settlementPosition -> { funded: ${settlementPositionPartial.funded}, released: ${settlementPositionPartial.released}, refunded: ${settlementPositionPartial.refunded}, locked: ${settlementPositionPartial.locked} } (before any terminal event the figures add up)`,
    `  released (${DEMO_SETTLEMENT_POSITION_RELEASED_ID}): FUND ${DEMO_SETTLEMENT_POSITION_FUND_AMOUNT} -> SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE at ${DEMO_SETTLEMENT_POSITION_RELEASE_AT} -> RELEASED, settlementPosition -> { funded: ${settlementPositionReleased.funded}, released: ${settlementPositionReleased.released}, refunded: ${settlementPositionReleased.refunded}, locked: ${settlementPositionReleased.locked} } (the terminal leg is not a tranche, so after settlement the figures do not add up — read locked, not funded - released)`,
  );

  // --- Settlement reports NDJSON transport: plain + keyed batch shipping (final closing) ---
  // The day-end batch above stays in memory; this segment ships
  // one: released + partially-released (the 4,252 tranche,
  // remaining 6,378) + the pending escrow's per-entry error, as
  // plain NDJSON (one canonical JSON object per line) and again
  // keyed, each line MAC'd under the fixed demo audit key. Both
  // imports must deep-equal the batch and re-export
  // byte-identically; flipping one MAC character on line 1 must
  // be refused with the pinned error, so a tampered line never
  // becomes a plausible-looking report.
  const reportsNdjsonResults = buildSettlementReports([
    {
      escrowId: escrow.id,
      history: escrow.history,
      finalState: escrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    },
    {
      escrowId: partialReleaseReportEscrow.id,
      history: partialReleaseReportEscrow.history,
      finalState: partialReleaseReportEscrow.state,
      deposit: fees,
      partialRelease: {
        released: DEMO_REPORTS_NDJSON_PARTIAL_RELEASED,
        proFeeBps: DEMO_PRO_FEE_BPS,
      },
    },
    {
      escrowId: pendingEscrow.id,
      history: pendingEscrow.history,
      finalState: pendingEscrow.state,
      deposit: fees,
    },
  ]);
  const reportsNdjsonText = settlementReportsToNdjson(reportsNdjsonResults);
  const reportsNdjsonImported =
    settlementReportsFromNdjson(reportsNdjsonText);
  const reportsNdjsonKeyedText = settlementReportsToNdjson(
    reportsNdjsonResults,
    { auditKey: DEMO_REPORTS_NDJSON_AUDIT_KEY },
  );
  const reportsNdjsonKeyedImported = settlementReportsFromNdjson(
    reportsNdjsonKeyedText,
    { auditKey: DEMO_REPORTS_NDJSON_AUDIT_KEY },
  );
  const reportsNdjsonKeyedLines = reportsNdjsonKeyedText
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const reportsNdjsonFirstMac = reportsNdjsonKeyedLines[0]?.mac;
  const reportsNdjsonTamperedText =
    typeof reportsNdjsonFirstMac === "string"
      ? reportsNdjsonKeyedText.replace(
          reportsNdjsonFirstMac,
          (reportsNdjsonFirstMac.startsWith("0") ? "1" : "0") +
            reportsNdjsonFirstMac.slice(1),
        )
      : reportsNdjsonKeyedText;
  let reportsNdjsonTamperedError = "";
  try {
    settlementReportsFromNdjson(reportsNdjsonTamperedText, {
      auditKey: DEMO_REPORTS_NDJSON_AUDIT_KEY,
    });
  } catch (error) {
    reportsNdjsonTamperedError =
      error instanceof Error ? error.message : String(error);
  }
  const reportsNdjsonReleased = reportsNdjsonResults[0];
  const reportsNdjsonPartial = reportsNdjsonResults[1];
  const reportsNdjsonError = reportsNdjsonResults[2];
  if (
    reportsNdjsonResults.length !== 3 ||
    reportsNdjsonReleased?.escrowId !== DEMO_ESCROW_ID ||
    reportsNdjsonReleased.report?.outcome !== "released" ||
    reportsNdjsonPartial?.escrowId !== DEMO_PARTIAL_RELEASE_REPORT_ID ||
    reportsNdjsonPartial.report?.outcome !== "partially-released" ||
    reportsNdjsonPartial.report?.remaining !== 6378 ||
    reportsNdjsonError?.escrowId !== DEMO_PENDING_ESCROW_ID ||
    reportsNdjsonError.error !==
      `cannot build settlement report for ${DEMO_PENDING_ESCROW_ID}: escrow is in FUNDED, no settlement has happened yet` ||
    reportsNdjsonImported.length !== 3 ||
    reportsNdjsonImported[0]?.report?.outcome !== "released" ||
    reportsNdjsonImported[1]?.report?.remaining !== 6378 ||
    reportsNdjsonImported[2]?.error !== reportsNdjsonError.error ||
    reportsNdjsonKeyedImported.length !== 3 ||
    reportsNdjsonKeyedImported[0]?.report?.outcome !== "released" ||
    reportsNdjsonKeyedImported[1]?.report?.remaining !== 6378 ||
    reportsNdjsonKeyedImported[2]?.error !== reportsNdjsonError.error ||
    reportsNdjsonText.trimEnd().split("\n").length !== 3 ||
    !reportsNdjsonText.endsWith("\n") ||
    settlementReportsToNdjson(reportsNdjsonImported) !== reportsNdjsonText ||
    reportsNdjsonKeyedLines.length !== 3 ||
    reportsNdjsonKeyedLines.some(
      (line) =>
        line.v !== 1 ||
        typeof line.mac !== "string" ||
        !/^[0-9a-f]{64}$/.test(line.mac),
    ) ||
    reportsNdjsonKeyedText.includes(DEMO_REPORTS_NDJSON_AUDIT_KEY) ||
    settlementReportsToNdjson(reportsNdjsonKeyedImported, {
      auditKey: DEMO_REPORTS_NDJSON_AUDIT_KEY,
    }) !== reportsNdjsonKeyedText ||
    reportsNdjsonTamperedText === reportsNdjsonKeyedText ||
    reportsNdjsonTamperedError !== DEMO_REPORTS_NDJSON_TAMPERED_ERROR
  ) {
    throw new Error(
      "demo fixture broken: settlement-reports NDJSON transport segment does not match the pinned shape (3-entry batch released / partially-released remaining 6378 / pending error; plain and keyed exports 3 lines each, both imports deep-equal the batch and re-export byte-identically, keyed lines carry v 1 and 64-hex MACs and never the key; one flipped MAC character on line 1 refused with the pinned mac-mismatch error)",
    );
  }
  lines.push(
    "",
    "Settlement reports NDJSON transport (settlementReportsToNdjson / settlementReportsFromNdjson: ship the day-end batch, plain and keyed):",
    `  batch: ${DEMO_ESCROW_ID} released, ${DEMO_PARTIAL_RELEASE_REPORT_ID} partially-released (tranche ${DEMO_REPORTS_NDJSON_PARTIAL_RELEASED}, remaining ${reportsNdjsonPartial.report.remaining}), ${DEMO_PENDING_ESCROW_ID} error — 3 entries, the failure rides along instead of aborting the batch`,
    `  plain: settlementReportsToNdjson -> 3 lines, one canonical JSON object per line; settlementReportsFromNdjson imports it back deep-equal and re-export is byte-identical`,
    `  keyed: settlementReportsToNdjson with { auditKey } -> 3 lines, each { v: 1, escrowId, report|error, mac } with a 64-hex HMAC-SHA256 MAC and the key itself never in the text; keyed import deep-equals the batch and re-export is byte-identical`,
    `  tampered: one flipped MAC character on line 1 -> rejected: "${reportsNdjsonTamperedError}" (a signed import cannot silently accept an edited line)`,
  );

  // --- Minor-unit conversion + settlement completeness (final closing) ---
  // The amount-strings segment above parses text into cents; this
  // segment covers the numeric direction callers holding a float
  // amount use: `toMinorUnits` / `fromMinorUnits` round-tripped
  // on fixed vectors (whole, cents, negative mirror, and the
  // 0.1 + 0.2 float sum whose dust must not become a 31st cent),
  // each re-converted to prove the round-trip is cent-exact.
  // It then reads `isSettlementComplete` on three escrows the
  // demo already drove — RELEASED, REFUNDED, and still FUNDED —
  // under both the default predicate and `{ exact: true }`, so
  // the truth table is printed from real histories, not asserted
  // in prose.
  const minorUnitConversions = DEMO_MINOR_UNIT_CONVERSION_VECTORS.map(
    ({ label, amount, minorUnits, roundTripped }) => {
      const converted = toMinorUnits(amount);
      const back = fromMinorUnits(converted);
      if (
        converted !== minorUnits ||
        back !== roundTripped ||
        toMinorUnits(back) !== minorUnits
      ) {
        throw new Error(
          `demo fixture broken: minor-unit conversion vector ${label} drifted (toMinorUnits(${amount}) = ${converted}, expected ${minorUnits}; fromMinorUnits(${converted}) = ${back}, expected ${roundTripped}; round-trip must re-convert cent-exact)`,
        );
      }
      return { label, amount, minorUnits: converted, roundTripped: back };
    },
  );
  const settlementCompleteReadings = [
    escrow,
    refundEscrow,
    pendingEscrow,
  ].map((candidate) => ({
    escrowId: candidate.id,
    state: candidate.state,
    complete: isSettlementComplete(candidate),
    exactComplete: isSettlementComplete(candidate, { exact: true }),
  }));
  if (
    minorUnitConversions.length !== 4 ||
    minorUnitConversions[0]?.minorUnits !== 1063000 ||
    minorUnitConversions[1]?.minorUnits !== 1999 ||
    minorUnitConversions[2]?.minorUnits !== -1999 ||
    minorUnitConversions[3]?.amount !== 0.1 + 0.2 ||
    minorUnitConversions[3]?.minorUnits !== 30 ||
    minorUnitConversions[3]?.roundTripped !== 0.3 ||
    settlementCompleteReadings.length !== 3 ||
    settlementCompleteReadings[0]?.escrowId !== DEMO_ESCROW_ID ||
    settlementCompleteReadings[0]?.state !== "RELEASED" ||
    settlementCompleteReadings[0]?.complete !== true ||
    settlementCompleteReadings[0]?.exactComplete !== true ||
    settlementCompleteReadings[1]?.escrowId !== DEMO_REFUND_ESCROW_ID ||
    settlementCompleteReadings[1]?.state !== "REFUNDED" ||
    settlementCompleteReadings[1]?.complete !== true ||
    settlementCompleteReadings[1]?.exactComplete !== true ||
    settlementCompleteReadings[2]?.escrowId !== DEMO_PENDING_ESCROW_ID ||
    settlementCompleteReadings[2]?.state !== "FUNDED" ||
    settlementCompleteReadings[2]?.complete !== false ||
    settlementCompleteReadings[2]?.exactComplete !== false
  ) {
    throw new Error(
      "demo fixture broken: minor-unit conversion + settlement-completeness segment does not match the pinned shape (10630 -> 1063000 -> 10630; 19.99 -> 1999 -> 19.99; -19.99 -> -1999 -> -19.99; 0.1 + 0.2 -> 30 -> 0.3, each cent-exact; isSettlementComplete RELEASED true, REFUNDED true, FUNDED false, exact agreeing on all three)",
    );
  }
  lines.push(
    "",
    "Minor-unit conversion + settlement completeness (toMinorUnits / fromMinorUnits / isSettlementComplete):",
    `  whole amount (golden deposit): toMinorUnits(${minorUnitConversions[0]!.amount}) = ${minorUnitConversions[0]!.minorUnits}; fromMinorUnits(${minorUnitConversions[0]!.minorUnits}) = ${minorUnitConversions[0]!.roundTripped} (round-trip cent-exact)`,
    `  cents amount: toMinorUnits(${minorUnitConversions[1]!.amount}) = ${minorUnitConversions[1]!.minorUnits}; fromMinorUnits(${minorUnitConversions[1]!.minorUnits}) = ${minorUnitConversions[1]!.roundTripped} (round-trip cent-exact)`,
    `  negative amount: toMinorUnits(${minorUnitConversions[2]!.amount}) = ${minorUnitConversions[2]!.minorUnits}; fromMinorUnits(${minorUnitConversions[2]!.minorUnits}) = ${minorUnitConversions[2]!.roundTripped} (sign-symmetric mirror of the cents amount, round-trip cent-exact)`,
    `  float sum 0.1 + 0.2: amount ${minorUnitConversions[3]!.amount} -> toMinorUnits(${minorUnitConversions[3]!.amount}) = ${minorUnitConversions[3]!.minorUnits}; fromMinorUnits(${minorUnitConversions[3]!.minorUnits}) = ${minorUnitConversions[3]!.roundTripped} (binary-float dust does not become a 31st cent; round-trip cent-exact)`,
    `  isSettlementComplete(${settlementCompleteReadings[0]!.escrowId} ${settlementCompleteReadings[0]!.state}) = ${settlementCompleteReadings[0]!.complete}; with { exact: true } = ${settlementCompleteReadings[0]!.exactComplete} (terminal, nothing locked, deposit conserved to the cent)`,
    `  isSettlementComplete(${settlementCompleteReadings[1]!.escrowId} ${settlementCompleteReadings[1]!.state}) = ${settlementCompleteReadings[1]!.complete}; with { exact: true } = ${settlementCompleteReadings[1]!.exactComplete} (a full refund is a completed settlement too)`,
    `  isSettlementComplete(${settlementCompleteReadings[2]!.escrowId} ${settlementCompleteReadings[2]!.state}) = ${settlementCompleteReadings[2]!.complete}; with { exact: true } = ${settlementCompleteReadings[2]!.exactComplete} (still funded, nothing settled yet)`,
  );

  // --- Arbitration split + staged partial releases (final closing) ---
  // The arbitrated-split segment above settled the 70/30 split in
  // integer cents (`settleArbitrationSplitCents`); the dollar twin
  // `settleArbitrationSplit` — the form dollar-denominated callers
  // actually invoke — never appeared. This segment runs it on the
  // same golden split and pins every party figure, so the two
  // paths are shown agreeing to the cent. It then settles three
  // staged tranches in one `settlePartialReleasesCents` batch
  // against the same deposit, printing cumulative released and
  // remaining per tranche until the final tranche clears the
  // locked balance exactly — conservation and the cumulative
  // guard read off real output, not prose.
  const arbitrationSplitDollarSettlement = settleArbitrationSplit(
    DEMO_ARBITRATION_SPLIT_INPUTS,
  );
  const partialReleasesCentsBatch = settlePartialReleasesCents({
    ...DEMO_PARTIAL_RELEASES_CENTS_INPUTS,
    releasesCents: [...DEMO_PARTIAL_RELEASES_CENTS_INPUTS.releasesCents],
  });
  const partialReleasesCumulative: number[] = [];
  for (const tranche of partialReleasesCentsBatch.releases) {
    partialReleasesCumulative.push(
      (partialReleasesCumulative.at(-1) ?? 0) + tranche.releasedCents,
    );
  }
  if (
    arbitrationSplitDollarSettlement.gross !== 10630 ||
    arbitrationSplitDollarSettlement.creator !== 7441 ||
    arbitrationSplitDollarSettlement.sponsor !== 3189 ||
    arbitrationSplitDollarSettlement.proFee !== 372.05 ||
    arbitrationSplitDollarSettlement.referralCredits !== 0 ||
    arbitrationSplitDollarSettlement.creatorNet !== 7068.95 ||
    arbitrationSplitDollarSettlement.totalOutflow !== 10630 ||
    arbitrationSplitDollarSettlement.balanced !== true ||
    partialReleasesCentsBatch.grossCents !== 1063000 ||
    partialReleasesCentsBatch.releases.length !== 3 ||
    partialReleasesCentsBatch.releases[0]?.releasedCents !== 425200 ||
    partialReleasesCentsBatch.releases[0]?.proFeeCents !== 21260 ||
    partialReleasesCentsBatch.releases[0]?.netCents !== 403940 ||
    partialReleasesCentsBatch.releases[0]?.remainingCents !== 637800 ||
    partialReleasesCentsBatch.releases[1]?.releasedCents !== 318900 ||
    partialReleasesCentsBatch.releases[1]?.proFeeCents !== 15945 ||
    partialReleasesCentsBatch.releases[1]?.netCents !== 302955 ||
    partialReleasesCentsBatch.releases[1]?.remainingCents !== 318900 ||
    partialReleasesCentsBatch.releases[2]?.releasedCents !== 318900 ||
    partialReleasesCentsBatch.releases[2]?.proFeeCents !== 15945 ||
    partialReleasesCentsBatch.releases[2]?.netCents !== 302955 ||
    partialReleasesCentsBatch.releases[2]?.remainingCents !== 0 ||
    partialReleasesCumulative[0] !== 425200 ||
    partialReleasesCumulative[1] !== 744100 ||
    partialReleasesCumulative[2] !== 1063000 ||
    partialReleasesCentsBatch.totalReleasedCents !== 1063000 ||
    partialReleasesCentsBatch.totalProFeeCents !== 53150 ||
    partialReleasesCentsBatch.totalReferralCreditsCents !== 0 ||
    partialReleasesCentsBatch.totalNetCents !== 1009850 ||
    partialReleasesCentsBatch.remainingCents !== 0
  ) {
    throw new Error(
      "demo fixture broken: arbitration-split + staged partial-releases segment does not match the pinned shape (settleArbitrationSplit gross 10630 creator 7441 sponsor 3189 proFee 372.05 creatorNet 7068.95 totalOutflow 10630 balanced; settlePartialReleasesCents tranches 425200/318900/318900 fees 21260/15945/15945 nets 403940/302955/302955 cumulative 425200/744100/1063000 remaining 637800/318900/0, totals released 1063000 fee 53150 net 1009850 remaining 0)",
    );
  }
  lines.push(
    "",
    "Arbitration split + staged partial releases (settleArbitrationSplit / settlePartialReleasesCents):",
    `  arbitration split: settleArbitrationSplit(gross ${arbitrationSplitDollarSettlement.gross}, creator ${arbitrationSplitDollarSettlement.creator}, proFeeBps ${DEMO_ARBITRATION_SPLIT_INPUTS.proFeeBps}) -> creatorNet ${arbitrationSplitDollarSettlement.creatorNet}, proFee ${arbitrationSplitDollarSettlement.proFee}, sponsor ${arbitrationSplitDollarSettlement.sponsor}, referralCredits ${arbitrationSplitDollarSettlement.referralCredits}, totalOutflow ${arbitrationSplitDollarSettlement.totalOutflow}, balanced ${arbitrationSplitDollarSettlement.balanced} (fee on the creator share only; creatorNet + proFee + sponsor conserves the gross to the cent, agreeing with the cents split above at exactly x100)`,
    `  staged releases: settlePartialReleasesCents(grossCents ${partialReleasesCentsBatch.grossCents}, releasesCents [${DEMO_PARTIAL_RELEASES_CENTS_INPUTS.releasesCents.join(", ")}], proFeeBps ${DEMO_PARTIAL_RELEASES_CENTS_INPUTS.proFeeBps}) -> ${partialReleasesCentsBatch.releases.length} tranches, totalReleasedCents ${partialReleasesCentsBatch.totalReleasedCents}, totalProFeeCents ${partialReleasesCentsBatch.totalProFeeCents}, totalNetCents ${partialReleasesCentsBatch.totalNetCents}, remainingCents ${partialReleasesCentsBatch.remainingCents}`,
    ...partialReleasesCentsBatch.releases.map(
      (tranche, i) =>
        `  tranche ${i + 1}: releasedCents ${tranche.releasedCents}, proFeeCents ${tranche.proFeeCents}, netCents ${tranche.netCents}, cumulativeReleasedCents ${partialReleasesCumulative[i]}, remainingCents ${tranche.remainingCents}${i === partialReleasesCentsBatch.releases.length - 1 ? " (final tranche clears the locked balance; cumulative never exceeds the gross)" : ""}`,
    ),
  );

  // --- Batch totals (final closing) ---
  // Every segment above read one escrow at a time; the batch
  // readers an operations dashboard opens with —
  // `totalDeposited` / `totalLocked` / `totalReleased` over a mixed
  // batch — never appeared. This segment drives four escrows on a
  // fixed clock (still FUNDED, RELEASED in full, REFUNDED after a
  // tranche via a 1-of-1 quorum, FUNDED after a tranche) and pins
  // the three totals plus the returned slice, so conservation
  // deposited = locked + released + returned is read off real
  // output. Note the semantics the pins encode: a RELEASED escrow
  // still counts in deposited (money that was locked in), a
  // REFUNDED escrow counts only its pre-refund tranche in released,
  // and terminal escrows contribute 0 to locked.
  const batchAt = (hourOffset: number): string =>
    `2026-03-13T${String(9 + hourOffset).padStart(2, "0")}:00:00.000Z`;
  const batchFunded = new Escrow(DEMO_BATCH_TOTALS_INPUTS[0].id);
  batchFunded.dispatch("FUND", undefined, DEMO_BATCH_TOTALS_INPUTS[0].deposit, {
    at: batchAt(0),
  });
  const batchReleased = new Escrow(DEMO_BATCH_TOTALS_INPUTS[1].id);
  batchReleased.dispatch(
    "FUND",
    undefined,
    DEMO_BATCH_TOTALS_INPUTS[1].deposit,
    { at: batchAt(1) },
  );
  batchReleased.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: batchAt(2),
  });
  batchReleased.dispatch("VERIFY_PASS", undefined, undefined, {
    at: batchAt(3),
  });
  batchReleased.dispatch("RELEASE", undefined, undefined, { at: batchAt(4) });
  const batchRefunded = new Escrow(DEMO_BATCH_TOTALS_INPUTS[2].id);
  batchRefunded.dispatch(
    "FUND",
    undefined,
    DEMO_BATCH_TOTALS_INPUTS[2].deposit,
    { at: batchAt(5) },
  );
  batchRefunded.dispatch(
    "PARTIAL_RELEASE",
    undefined,
    DEMO_BATCH_TOTALS_INPUTS[2].tranche,
    { at: batchAt(6) },
  );
  batchRefunded.dispatch("DISPUTE", undefined, undefined, { at: batchAt(7) });
  const batchQuorum = createQuorum({
    threshold: 1,
    signers: ["batch-arbiter"],
    now: () => Date.parse(batchAt(8)),
  });
  batchQuorum.approve("batch-arbiter");
  dispatchArbitration(batchRefunded, batchQuorum, "refund", undefined, {
    actor: "batch-arbiter",
    at: batchAt(8),
  });
  const batchPartial = new Escrow(DEMO_BATCH_TOTALS_INPUTS[3].id);
  batchPartial.dispatch("FUND", undefined, DEMO_BATCH_TOTALS_INPUTS[3].deposit, {
    at: batchAt(9),
  });
  batchPartial.dispatch(
    "PARTIAL_RELEASE",
    undefined,
    DEMO_BATCH_TOTALS_INPUTS[3].tranche,
    { at: batchAt(10) },
  );
  const batchEscrows = [batchFunded, batchReleased, batchRefunded, batchPartial];
  const batchTotals = {
    escrows: batchEscrows.map((escrow) => {
      const deposited = totalDeposited([escrow]);
      const locked = totalLocked([escrow]);
      const released = totalReleased([escrow]);
      return {
        escrowId: escrow.id,
        state: escrow.state,
        deposited,
        locked,
        released,
        returned: Math.round((deposited - locked - released) * 100) / 100,
      };
    }),
    totalDeposited: totalDeposited(batchEscrows),
    totalLocked: totalLocked(batchEscrows),
    totalReleased: totalReleased(batchEscrows),
    totalReturned: 0,
  };
  batchTotals.totalReturned =
    Math.round(
      (batchTotals.totalDeposited -
        batchTotals.totalLocked -
        batchTotals.totalReleased) *
        100,
    ) / 100;
  if (
    batchTotals.escrows[0]?.state !== "FUNDED" ||
    batchTotals.escrows[0]?.deposited !== 1000 ||
    batchTotals.escrows[0]?.locked !== 1000 ||
    batchTotals.escrows[0]?.released !== 0 ||
    batchTotals.escrows[0]?.returned !== 0 ||
    batchTotals.escrows[1]?.state !== "RELEASED" ||
    batchTotals.escrows[1]?.deposited !== 2500 ||
    batchTotals.escrows[1]?.locked !== 0 ||
    batchTotals.escrows[1]?.released !== 2500 ||
    batchTotals.escrows[1]?.returned !== 0 ||
    batchTotals.escrows[2]?.state !== "REFUNDED" ||
    batchTotals.escrows[2]?.deposited !== 700 ||
    batchTotals.escrows[2]?.locked !== 0 ||
    batchTotals.escrows[2]?.released !== 200 ||
    batchTotals.escrows[2]?.returned !== 500 ||
    batchTotals.escrows[3]?.state !== "FUNDED" ||
    batchTotals.escrows[3]?.deposited !== 400 ||
    batchTotals.escrows[3]?.locked !== 250 ||
    batchTotals.escrows[3]?.released !== 150 ||
    batchTotals.escrows[3]?.returned !== 0 ||
    batchTotals.totalDeposited !== 4600 ||
    batchTotals.totalLocked !== 1250 ||
    batchTotals.totalReleased !== 2850 ||
    batchTotals.totalReturned !== 500 ||
    batchTotals.totalDeposited !==
      batchTotals.totalLocked +
        batchTotals.totalReleased +
        batchTotals.totalReturned
  ) {
    throw new Error(
      "demo fixture broken: batch-totals segment does not match the pinned shape (per-escrow FUNDED 1000/1000/0/0, RELEASED 2500/0/2500/0, REFUNDED 700/0/200/500, partial FUNDED 400/250/150/0; totals deposited 4600, locked 1250, released 2850, returned 500, conserving 4600 = 1250 + 2850 + 500)",
    );
  }
  lines.push(
    "",
    "Batch totals (totalDeposited / totalLocked / totalReleased):",
    ...batchTotals.escrows.map(
      (row) =>
        `  ${row.escrowId} (${row.state}): deposited ${row.deposited}, locked ${row.locked}, released ${row.released}, returned ${row.returned}`,
    ),
    `  batch of ${batchTotals.escrows.length}: totalDeposited ${batchTotals.totalDeposited}, totalLocked ${batchTotals.totalLocked}, totalReleased ${batchTotals.totalReleased}, returned ${batchTotals.totalReturned} (conservation: deposited ${batchTotals.totalDeposited} = locked ${batchTotals.totalLocked} + released ${batchTotals.totalReleased} + returned ${batchTotals.totalReturned}; terminal escrows hold 0 locked, and the refunded escrow counts only its pre-refund tranche as released)`,
  );

  // --- Unspecified settlement currency (final closing) ---
  // A report built without a `currency` input carries no
  // `currency` key at all, and the batch summary groups it under
  // `UNSPECIFIED_SETTLEMENT_CURRENCY` ("UNSPECIFIED") — a missing
  // label is not a currency, so it is never folded into a real
  // currency's bucket. This segment releases two escrows on the
  // golden deposit, builds one report each way, and pins the
  // absent field, the constant, and the two summary buckets side
  // by side.
  const currencyAt = (hourOffset: number): string =>
    `2026-03-14T${String(9 + hourOffset).padStart(2, "0")}:00:00.000Z`;
  const driveCurrencyEscrow = (id: string, hourOffset: number): Escrow => {
    const currencyEscrow = new Escrow(id);
    currencyEscrow.dispatch("FUND", undefined, fees.deposit, {
      at: currencyAt(hourOffset),
    });
    currencyEscrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      at: currencyAt(hourOffset + 1),
    });
    currencyEscrow.dispatch("VERIFY_PASS", undefined, undefined, {
      at: currencyAt(hourOffset + 2),
    });
    currencyEscrow.dispatch("RELEASE", undefined, undefined, {
      at: currencyAt(hourOffset + 3),
    });
    return currencyEscrow;
  };
  const unspecifiedEscrow = driveCurrencyEscrow(
    DEMO_UNSPECIFIED_CURRENCY_INPUTS.unspecifiedId,
    0,
  );
  const explicitCurrencyEscrow = driveCurrencyEscrow(
    DEMO_UNSPECIFIED_CURRENCY_INPUTS.explicitId,
    4,
  );
  const currencyResults = buildSettlementReports([
    {
      escrowId: unspecifiedEscrow.id,
      history: unspecifiedEscrow.history,
      finalState: unspecifiedEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    },
    {
      escrowId: explicitCurrencyEscrow.id,
      history: explicitCurrencyEscrow.history,
      finalState: explicitCurrencyEscrow.state,
      deposit: fees,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
      currency: DEMO_UNSPECIFIED_CURRENCY_INPUTS.explicitCurrency,
    },
  ]);
  const unspecifiedReport = currencyResults[0]?.report;
  const explicitCurrencyReport = currencyResults[1]?.report;
  const currencySummary = summarizeSettlementReports(currencyResults);
  const unspecifiedCurrency = {
    constant: UNSPECIFIED_SETTLEMENT_CURRENCY,
    unspecifiedEscrowId: unspecifiedEscrow.id,
    unspecifiedReportCurrency: unspecifiedReport?.currency ?? null,
    unspecifiedBucketReports:
      currencySummary.byCurrency[UNSPECIFIED_SETTLEMENT_CURRENCY]?.reports ??
      0,
    unspecifiedBucketTotalDeposit:
      currencySummary.byCurrency[UNSPECIFIED_SETTLEMENT_CURRENCY]
        ?.totalDeposit ?? 0,
    explicitEscrowId: explicitCurrencyEscrow.id,
    explicitReportCurrency: explicitCurrencyReport?.currency ?? null,
    explicitBucketReports:
      currencySummary.byCurrency[
        DEMO_UNSPECIFIED_CURRENCY_INPUTS.explicitCurrency
      ]?.reports ?? 0,
    explicitBucketTotalDeposit:
      currencySummary.byCurrency[
        DEMO_UNSPECIFIED_CURRENCY_INPUTS.explicitCurrency
      ]?.totalDeposit ?? 0,
    bucketKeys: Object.keys(currencySummary.byCurrency),
  };
  if (
    unspecifiedCurrency.constant !== "UNSPECIFIED" ||
    unspecifiedReport === undefined ||
    "currency" in unspecifiedReport ||
    unspecifiedCurrency.unspecifiedReportCurrency !== null ||
    explicitCurrencyReport?.currency !==
      DEMO_UNSPECIFIED_CURRENCY_INPUTS.explicitCurrency ||
    unspecifiedCurrency.bucketKeys.join(",") !== "UNSPECIFIED,USD" ||
    unspecifiedCurrency.unspecifiedBucketReports !== 1 ||
    unspecifiedCurrency.explicitBucketReports !== 1 ||
    unspecifiedCurrency.unspecifiedBucketTotalDeposit !== fees.deposit ||
    unspecifiedCurrency.explicitBucketTotalDeposit !== fees.deposit
  ) {
    throw new Error(
      "demo fixture broken: unspecified-currency segment does not match the pinned shape (UNSPECIFIED_SETTLEMENT_CURRENCY is \"UNSPECIFIED\", the currency-less report carries no currency key, the explicit report carries \"USD\", and the summary buckets are [UNSPECIFIED, USD] with one golden-deposit report each)",
    );
  }
  lines.push(
    "",
    "Unspecified settlement currency (UNSPECIFIED_SETTLEMENT_CURRENCY):",
    `  ${unspecifiedCurrency.unspecifiedEscrowId}: report currency absent (no currency key) -> summary bucket "${unspecifiedCurrency.constant}" (UNSPECIFIED_SETTLEMENT_CURRENCY = "${unspecifiedCurrency.constant}"; a missing label is not folded into any real currency's bucket)`,
    `  ${unspecifiedCurrency.explicitEscrowId}: report currency "${unspecifiedCurrency.explicitReportCurrency}" -> summary bucket "${unspecifiedCurrency.explicitReportCurrency}" (explicit code carried verbatim)`,
    `  batch buckets: [${unspecifiedCurrency.bucketKeys.join(", ")}], ${unspecifiedCurrency.unspecifiedBucketReports} report each, totalDeposit ${unspecifiedCurrency.unspecifiedBucketTotalDeposit} per bucket (a mixed batch is read bucket by bucket, never as single-currency money)`,
  );

  return {
    escrow,
    report,
    reportCsv,
    reportJson,
    reportJsonImported: importedReport,
    reportJsonDamagedError: damagedReportError,
    reportCsvImported: importedReportCsv,
    reportCsvDamagedError: damagedReportCsvError,
    depositBreakdown: fees,
    fractionalFeeInputs: DEMO_FEE_FRACTIONAL_INPUTS,
    fractionalDepositBreakdown: fractionalFees,
    centsDepositBreakdown: centsFees,
    fractionalCentsFeeInputs: DEMO_FEE_FRACTIONAL_CENTS_INPUTS,
    fractionalCentsDepositBreakdown: fractionalCentsFees,
    centsCapEscrow,
    centsCapOverfundError,
    parseMinorUnitsCases,
    parseMinorUnitsGoldenDeposit,
    parseMinorUnitsRejected,
    historyChainVerified,
    tamperedChainVerified,
    tamperedFundAmount,
    webhook,
    webhookVerified,
    ed25519Webhook,
    ed25519WebhookVerified,
    ed25519WebhookKeyResolverVerified,
    ed25519WebhookTamperedVerified,
    ed25519WebhookWrongKeyIdVerified,
    webhookFreshnessMaxAgeMs: DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS,
    webhookFreshnessWithinWindow,
    webhookFreshnessBoundary,
    webhookFreshnessExpired,
    webhookFreshnessMaxFutureSkewMs: DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS,
    webhookFreshnessFutureSkewExceeded,
    webhookRotationOldVerified,
    webhookRotationNewVerified,
    webhookRotationUnrelatedVerified,
    webhookRotationEmptySecretsError,
    webhookKeyedRequireEventId,
    webhookKeylessRequireEventId,
    webhookKeylessLegacy,
    webhookStrictFresh,
    webhookStrictStale,
    webhookStrictKeyless,
    webhookStrictMaxAgeBoundary,
    webhookStrictMaxAgeExpired,
    webhookStrictMaxAgeSignatureOnly,
    webhookStrictMaxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
    webhookStrictWithinFutureSkew,
    webhookStrictAtFutureSkewBoundary,
    webhookStrictPastFutureSkewBoundary,
    webhookStrictFutureSkewSignatureOnly,
    webhookDedupe,
    chainedReceiverDedupe,
    chainedReceiverStrictFresh,
    chainedReceiverFirst,
    chainedReceiverReplayStrict,
    chainedReceiverReplayDuplicate,
    chainedReceiverForgedStrict,
    chainedReceiverForgedSeen,
    dedupeHasUnseen,
    dedupeHasFirstRecord,
    dedupeHasStatsAfterRecord,
    dedupeHasSeen,
    dedupeHasSeenAgain,
    dedupeHasStatsAfterProbes,
    dedupeHasExpired,
    dedupeHasRerecord,
    dedupeHasStatsFinal,
    dedupeSignedSnapshotSource,
    dedupeSignedSnapshotFirst,
    dedupeSignedSnapshotDuplicate,
    dedupeSignedSnapshot,
    dedupeSignedSnapshotTamperedError,
    dedupeSignedSnapshotRestored,
    dedupeSignedSnapshotStatsAfterRestore,
    dedupeSignedSnapshotHasSeen,
    dedupeSignedSnapshotHasUnseen,
    dedupeSignedSnapshotStatsAfterHas,
    dedupeSignedSnapshotRestoredSeen,
    dedupeSignedSnapshotRestoredUnseen,
    retryAfterParsed,
    disputeEscrow,
    disputeReport,
    webhookDeterministicFirst,
    webhookDeterministicSecond,
    webhookDeterministicOther,
    webhookDeterministicExplicit,
    webhookDeterministicDedupeFirst,
    webhookDeterministicDedupeSecond,
    disputeQuorum,
    quorumRemainingBeforeFirstVote,
    quorumRemainingAfterFirstVote,
    quorumRemainingAtThreshold,
    quorumSnapshot,
    quorumRestoredApprovalCount,
    quorumRestoredHasQuorum,
    arbitrationRejection,
    quorumSignedEnvelope,
    quorumSignedTamperError,
    quorumSignedRestoredApprovalCount,
    quorumSignedRestoredHasQuorum,
    quorumSignedRestoredApprovals,
    quorumSignedExpiredError,
    quorumSignedWrongSecretError,
    quorumSignedApprovalCount,
    quorumSignedApprovalHasQuorum,
    quorumSignedApprovalLog,
    quorumSignedApprovalWrongKeyError,
    quorumSignedApprovalNoKeyError,
    verifiedArbitrationEscrow,
    verifiedArbitrationRejection,
    verifiedArbitrationVerifiedCountBefore,
    verifiedArbitrationVerifiedCountAfter,
    verifiedArbitrationPlainCount,
    verifiedArbitrationHistoryBeforeAttempt,
    verifiedArbitrationHistoryAfterAttempt,
    verifiedArbitrationLog,
    verifiedArbitrationReleaseNote,
    stateAtEscrow,
    stateAtBeforeFund,
    stateAtAtFund,
    stateAtMidMilestone,
    stateAtAtPartialRelease,
    stateAtAfterRelease,
    stateAtFromHistoryMidMilestone,
    stateAtInvalidTimeError,
    pendingEscrow,
    batchResults,
    batchSummary,
    batchSummaryText,
    batchSummaryCsv,
    batchSummaryCsvImported,
    batchSummaryJson,
    batchSummaryJsonImported,
    summaryDiffEscrow,
    batchSummaryAfter,
    batchSummaryDiff,
    batchSummaryCsvDamagedError,
    unreconciledRefEscrow,
    unreconciledArbEscrow,
    unreconciledSettlementIds,
    reportAtHigherFee,
    reportDiff,
    batchWebhooks,
    batchWebhooksVerified,
    fanoutResult,
    fanoutCalls,
    watchdogEscrows,
    staleSelected,
    expiredSelected,
    staleActionResults,
    deadlineEscrows,
    deadlineExpiredSelected,
    deadlineStaleSelected,
    deadlineExpireResults,
    deadlineExpireEntryRefs: deadlineExpireResults.map((result) => ({
      escrowId: result.escrow.id,
      entry: result.entry,
    })),
    staleActionDryRunResults,
    staleDryRunUnchanged,
    deadlineExpireDryRunResults,
    deadlineDryRunUnchanged,
    watchdogDryRunMatchesLive,
    deadlineStuckSelected,
    deadlineStuckUnchanged,
    patrolEscrows,
    patrolStaleSelected,
    patrolStaleActionResults,
    patrolStaleNotifiedIds,
    patrolStaleConfigError,
    allowedEventsByState,
    mainEscrowAllowedEvents,
    tracedDepositAmount,
    noFundDepositError,
    lockedBalanceEscrow,
    lockedBalanceAfterPartialRelease,
    lockedBalanceAfterRelease,
    lockedBalanceNaiveAfterRelease,
    releaseSettlement,
    releaseSettlementCents,
    dustReleaseCents,
    dustReleaseDollars,
    refundSettlementCents,
    partialReleaseCentsFirst,
    partialReleaseCentsSecond,
    centsOverReleaseError,
    topupEscrow,
    topupTracedDeposit,
    topupSettlement,
    topupReport,
    arbitrationSplitEscrow,
    arbitrationSplitSettlement,
    arbitrationSplitReport,
    historyNdjson,
    historyNdjsonLineCount,
    historyNdjsonFirstLine,
    historyNdjsonRoundTripped,
    overdueCheckEscrow,
    overdueChecks,
    stateDiagramText,
    stateDiagramEdgeCount,
    readmeDiagramInSync: readmeDiagramInSyncValue,
    parsedHistoryEntries,
    parsedHistoryTamperError,
    historyRebuiltEscrow,
    historyRebuiltDeadline,
    escrowSnapshot,
    snapshotJsonBytes,
    snapshotRestoredEscrow,
    snapshotRestoredDeadline,
    transitionTableJsonText,
    transitionTableJsonBytes,
    transitionTableEdges,
    transitionTableEdgeCount,
    moneyGuardLegalAmounts,
    moneyGuardRejections,
    depositCapEscrow,
    depositCapLockedTotal,
    depositCapOverfundError,
    visitBudgetEscrow,
    visitBudgetCap: DEMO_VISIT_BUDGET_CAP,
    visitBudgetVisits,
    visitBudgetLockedAfterReject,
    visitBudgetError,
    visitBudgetStateAfterReject,
    visitBudgetHistoryLengthAfterReject,
    visitBudgetDefaultEscrow,
    visitBudgetDefaultVisits,
    visitBudgetDefaultLockedTotal,
    visitBudgetDefaultHistoryLength,
    remainingVisitsEscrow,
    remainingVisitsInitialFunded,
    remainingVisitsAfterFund,
    remainingVisitsAfterFirstRound,
    remainingVisitsAfterReject,
    remainingVisitsUnbudgetedCreated,
    remainingVisitsUnbudgetedMilestoneSubmitted,
    remainingVisitsDefaultFunded,
    remainingVisitsError,
    remainingVisitsStateAfterReject,
    remainingVisitsHistoryLengthAfterReject,
    remainingVisitsLockedAfterReject,
    subscribeEscrow,
    subscribeNotifications,
    subscribeMatchesHistory,
    subscribeCountAfterUnsubscribe,
    deadlineClearEscrow,
    deadlineClearDeadlineBefore,
    deadlineClearOverdueBefore,
    deadlineClearDeadlineAfter,
    deadlineClearOverdueAfter,
    deadlineClearNoDeadlineEscrow,
    deadlineClearNoDeadlineOverdue,
    approvalLogEntries,
    approvalLogExpiryQuorum,
    approvalLogExpiryCountBefore,
    approvalLogExpiryHasQuorumBefore,
    approvalLogExpiryCountAfter,
    approvalLogExpiryHasQuorumAfter,
    approvalLogExpiryLogAfter,
    quorumEvidenceQuorum,
    quorumEvidenceLogBefore,
    quorumEvidenceCountBefore,
    quorumEvidenceHasQuorumBefore,
    quorumEvidenceLogAfterRestore,
    quorumEvidenceLogAfterRevoke,
    quorumEvidenceCountAfterRevoke,
    quorumEvidenceHasQuorumAfterRevoke,
    quorumEvidenceApprovalsAfterRevoke,
    singleDeliveryResult,
    singleDeliveryCalls,
    singleDeliverySignatureVerified,
    eventIdHeaderRetryResult,
    eventIdHeaderRetryCalls,
    eventIdHeaderFanoutResult,
    eventIdHeaderFanoutCalls,
    retryAfterDeliveryResult,
    retryAfterDeliveryHintMs,
    retryAfterDeliveryCalls,
    retryAfterDeliverySignatureVerified,
    recordedSleepDeliveryResult,
    recordedSleepDeliverySleeps,
    recordedSleepDeliveryCalls,
    recordedSleepDeliverySignatureVerified,
    dedupeSnapshotSource,
    dedupeSnapshotFirst,
    dedupeSnapshotDuplicate,
    dedupeSnapshot,
    dedupeSnapshotRestored,
    dedupeSnapshotStatsAfterRestore,
    dedupeSnapshotRestoredSeen,
    dedupeSnapshotRestoredUnseen,
    dedupeSnapshotTamperedError,
    dedupeClearDedupe,
    dedupeClearFirst,
    dedupeClearDuplicate,
    dedupeClearStatsBefore,
    dedupeClearStatsAfterClear,
    dedupeClearSizeAfterClear,
    dedupeClearRerecord,
    dedupeClearStatsAfterRerecord,
    dedupeCapacityDedupe,
    dedupeCapacityVerdicts,
    dedupeCapacityStatsAfterEviction,
    dedupeCapacityEvictedRerecord,
    dedupeCapacityStatsFinal,
    dedupeCapacityInvalidMaxEntriesError,
    onErrorEscrow,
    onErrorReports,
    onErrorProbeEscrow,
    onErrorProbeState,
    onErrorInvalidError,
    quorumRevokeQuorum,
    quorumRevokeCountBefore,
    quorumRevokeHasQuorumBefore,
    quorumRevokeCountAfterRevoke,
    quorumRevokeHasQuorumAfterRevoke,
    quorumRevokeApprovalsAfterRevoke,
    quorumRevokeCountAfterReapprove,
    quorumRevokeHasQuorumAfterReapprove,
    quorumRevokeApprovalsAfterReapprove,
    quorumRevokeLogFinal,
    quorumRevokeUnknownError,
    quorumRevokeNotApprovedError,
    abortPreAbortedError,
    abortPreAbortedFetchCalls,
    abortDuringBackoffError,
    abortDuringBackoffFetchCalls,
    expectedSeqEscrow,
    expectedSeqFundState,
    expectedSeqSeqAfterFund,
    expectedSeqSubmitState,
    expectedSeqSeqAfterSubmit,
    expectedSeqStaleError,
    expectedSeqStateAfterStale,
    expectedSeqHistoryLengthAfterStale,
    expectedSeqInvalidNegativeError,
    expectedSeqInvalidFractionError,
    expectedSeqUnguardedState,
    expectedSeqFinalHistoryLength,
    verifyEvidenceEscrow,
    verifyEvidenceError,
    verifyEvidenceStateAfterReject,
    verifyEvidenceHistoryLengthAfterReject,
    verifyEvidenceVerifiedState,
    verifyEvidenceRecordedEvidence,
    verifyEvidenceDefaultEscrow,
    verifyEvidenceDefaultState,
    settlementRefGateEscrow,
    settlementRefGateError,
    settlementRefGateStateAfterReject,
    settlementRefGateHistoryLengthAfterReject,
    settlementRefGateReleasedState,
    settlementRefGateRecordedRef,
    settlementRefGateRestoredEscrow,
    settlementRefGateRestoredError,
    settlementRefGateRestoredReleasedState,
    settlementRefGateRestoredRecordedRef,
    settlementRefGateDefaultEscrow,
    settlementRefGateDefaultState,
    refundRefGateEscrow,
    refundRefGateError,
    refundRefGateStateAfterReject,
    refundRefGateHistoryLengthAfterReject,
    refundRefGateRefundedState,
    refundRefGateRecordedRef,
    refundRefGateRestoredEscrow,
    refundRefGateRestoredError,
    refundRefGateRestoredRefundedState,
    refundRefGateRestoredRecordedRef,
    refundRefGateDefaultEscrow,
    refundRefGateDefaultState,
    auditKeyEscrow,
    auditKeyChainVerified,
    auditKeyWrongKeyVerified,
    auditKeyNoKeyVerified,
    auditKeyTamperedVerified,
    auditKeyTamperedNote,
    auditKeyHistoryLength,
    keyedBatchResults,
    keyedBatchSummary,
    timeoutDeliveryError,
    timeoutDeliveryFetchCalls,
    timeoutInvalidError,
    timeoutInvalidFetchCalls,
    timeoutOkResult,
    timeoutOkFetchCalls,
    idempotencyHeaderRetryResult,
    idempotencyHeaderRetryCalls,
    fanoutLimitCapError,
    fanoutLimitDeadlineResult,
    fanoutLimitCalls,
    jitterResult,
    jitterSleeps,
    jitterCalls,
    jitterBodyVerifies,
    jitterExactResult,
    jitterExactSleeps,
    jitterExactCalls,
    jitterExactBodyVerifies,
    schedulerEscrowIds,
    schedulerWinnerId,
    schedulerWinnerDeadline,
    schedulerNoCandidate,
    warningEscrowIds,
    warningSelectedIds,
    warningWindowMs,
    warningZeroWindowEmpty,
    filterEscrows,
    filterSponsorSelectedIds,
    filterCreatorSelectedIds,
    filterFundedSelectedIds,
    filterSubmittedSelectedIds,
    agingEscrows,
    agingCombinedSelectedIds,
    agingResult,
    agingOldestId,
    agingOldestAgeDays,
    settlementRefEscrows,
    settlementRefSharedSelectedIds,
    settlementRefOtherSelectedIds,
    settlementRefFiltersSelectedIds,
    settlementRefNoMatchEmpty,
    refundEscrow,
    refundSettlement,
    partialReleaseGross,
    partialReleaseFirst,
    partialReleaseSecond,
    partialReleasesBatch,
    partialReleasesGuardEscrow,
    partialReleasesGuardError,
    partialReleaseReportEscrow,
    partialReleaseReport,
    reconcileResult,
    snapshotDiffEscrow,
    snapshotDiff,
    snapshotDiffIdentical,
    snapshotDiffCrossIdError,
    quorumSnapshotDiff,
    quorumSnapshotDiffIdentical,
    outbox,
    outboxPendingAfterTwo,
    outboxDeadAfterTwo,
    outboxPendingAfterThree,
    outboxDeadAfterThree,
    outboxRecoveredWebhook,
    outboxRecoveredDelivery,
    outboxDeadFetchCalls: outboxDeadCalls.length,
    outboxRecoveredFetchCalls: outboxRecoveredCalls.length,
    outboxPendingFinal,
    outboxDeadFinal,
    outboxErrorTruncation,
    outboxRedriveDeadBefore,
    outboxRedrivePendingAfter,
    outboxRedriveDeadAfter,
    outboxRedrivePendingError,
    outboxRedriveDelivery,
    outboxRedriveFetchCalls: outboxRedriveCalls.length,
    outboxPendingAfterRedrive,
    outboxDeadAfterRedrive,
    outboxRetryOutbox,
    outboxRetrySummary,
    outboxRetryDeliverCalls,
    outboxRetryPendingAfterLive,
    outboxRetryDeadAfterLive,
    outboxRetryDryRunSummary,
    outboxRetryDryRunPendingAfter,
    limitsEscrow,
    limitsActorError,
    limitsEventIdError,
    limitsEscrowIdError,
    limitsEvidenceError,
    limitsIdempotencyKeyError,
    limitsAtLimitWebhookVerified,
    limitsQuorumApprovalCount,
    limitsNoteError,
    limitsRefEscrow,
    limitsSettlementRefError,
    rolePolicyEscrow,
    rolePolicy: DEMO_ROLE_POLICY,
    rolePolicyFundUnauthorizedError,
    rolePolicyFundMissingActorError,
    rolePolicyStateAfterFundRejects,
    rolePolicyHistoryLengthAfterFundRejects,
    rolePolicyDisputeUnauthorizedError,
    rolePolicyDisputeMissingActorError,
    rolePolicyStateAfterDisputeRejects,
    rolePolicyHistoryLengthAfterDisputeRejects,
    rolePolicyArbitrateUnauthorizedError,
    rolePolicyArbitrateMissingActorError,
    rolePolicyStateAfterArbitrateRejects,
    rolePolicyHistoryLengthAfterArbitrateRejects,
    rolePolicyDefaultEscrow,
    settlementPositionFundedEscrow,
    settlementPositionPartialEscrow,
    settlementPositionReleasedEscrow,
    settlementPositionFunded,
    settlementPositionPartial,
    settlementPositionReleased,
    reportsNdjsonResults,
    reportsNdjsonText,
    reportsNdjsonImported,
    reportsNdjsonKeyedText,
    reportsNdjsonKeyedImported,
    reportsNdjsonTamperedError,
    minorUnitConversions,
    settlementCompleteReadings,
    arbitrationSplitDollarSettlement,
    partialReleasesCentsBatch,
    batchTotals,
    unspecifiedCurrency,
    lines,
  };
}

async function main(): Promise<void> {
  console.log((await runDemo()).lines.join("\n"));
}

// Run only when executed directly (`node dist/src/demo.js`), not when
// imported by tests.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void main();
}
