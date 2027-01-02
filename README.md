# escrow-state-machine-ts

Deterministic escrow fund-release state machine + campaign fee calculator,
reproduced from the **ALLWEB3** portfolio case study (three-sided Web3 growth
marketplace: creators, campaign managers, governance admins; escrow release
anchored to oracle-verified KPIs).

TypeScript, zero runtime dependencies. The case study's on-chain contracts are
*not* included here — this is the off-chain logic: who can move money, when,
and exactly how the numbers are computed.

## Install

Node.js ≥ 20.

```bash
npm install
npm run build
npm test   # 3851 tests, all local
```

## Quickstart

```ts
import { Escrow, calculateDeposit, settleRelease } from "./dist/src/index.js";

// 1. Deterministic fee preview (numbers from the case study)
const fees = calculateDeposit({
  creatorPool: 10000,
  baseFee: 600,
  complexityMultiplier: 1.0,
  loyaltyDiscount: 30,
  oracleFee: 60,
});
console.log(fees.deposit); // 10630

// 2. Milestone escrow lifecycle
const escrow = new Escrow("CMP-2026-042");
escrow.dispatch("FUND", "wire received", 10630); // optional amount: FUND-only,
// validated as a finite non-negative number and recorded on the audit entry
escrow.dispatch("SUBMIT_MILESTONE", "deliverable URLs + IPFS metadata hash");
escrow.dispatch("VERIFY_PASS", "KPIs validated by oracle");
escrow.dispatch("RELEASE");
console.log(escrow.state); // RELEASED

// 3. Gross-to-net settlement on release (5% pro fee)
console.log(settleRelease({ gross: 1000, proFeeBps: 500 }));
// { gross: 1000, proFee: 50, referralCredits: 0, net: 950 }
```

Or run the bundled demo — one command drives a deterministic escrow
through `CREATED → FUNDED → MILESTONE_SUBMITTED → VERIFIED → RELEASED`
(the golden 10,630 deposit, fixed timestamps) and prints the audit
history plus the balanced settlement report. Its fee-breakdown segment
also runs the same funding through `calculateDepositCents` — the golden
vector as 1,063,000¢ and the fractional 1.25x vector as 1,077,999¢ —
cross-checking both against the dollar path ×100 to the cent, then shows
the cents-derived $10,630 deposit refused by a 10,000 `maxDeposit` cap
with the pinned error and no audit residue. It then shows
`parseMinorUnits` parsing the same amounts from their text form —
`"106.30"` to 10630¢, `"0.05"` to 5¢, `"106"` to 10600¢ — with the
golden deposit parsed from `"10630.00"` landing on the same 1,063,000¢
the cents segment computed, and `"10.005"` and `"abc"` refused with the
pinned strict-decimal error. It then runs
`verifyHistoryChain` on that history — the intact, genesis-linked
chain passes — and on a detached copy whose FUND entry's amount is
altered by 1, which fails verification (the stored hash no longer
recomputes), while the escrow's own history stays untouched — then builds the signed
settlement webhook for the released escrow (fixed `eventId`/`at`,
demo-only secret printed in `src/demo.ts` — not a real credential)
and verifies it the way a receiver would. The same settlement is
then signed a second way — with the opt-in Ed25519 private key
(fixed demo-only seed, only the `keyId` printed), the receiver
verifying it against the published public key and through a
`keyId` → key resolver, while a copy whose deposit moved by one
unit and a verification under an unknown `keyId` both fail closed.
It then re-verifies that webhook under `requireEventId: true` — the keyed payload passes,
while a twin with `eventId` stripped and re-signed is refused even
though its signature is valid, and still verifies with the option
off (the legacy signature-only behavior). It then runs that same
webhook through `verifySettlementWebhookStrict` — the recommended
receiver path with all three gates on by default — which passes
fresh (1 minute after `at`), refuses the identical signed body 10
minutes later, and refuses the keyless twin at the fresh instant; it
then pins the strict max-age boundary itself — exactly
`STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS` (5 minutes) after `at` the
payload still verifies (the age gate is inclusive), 1 ms past the
boundary the identical signed body is refused, and the signature
alone still verifies at that expired instant, so the refusal is the
age gate, not the signature. It then pins the future-side twin —
with the receiver clock 30 seconds before `at` the payload (30
seconds ahead) still verifies, exactly
`STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` (60 seconds) before
`at` it still verifies (the skew gate is inclusive), 1 ms earlier
the identical signed body is refused, and the signature alone still
verifies at that past-boundary instant, so the refusal is the
future-skew gate, not the signature.
The receiver side then
runs that webhook's `eventId` through `SettlementEventDedupe` on a
fixed clock (1-hour TTL, starting at the webhook's `at`): the first
delivery is new and booked, an immediate redelivery is a duplicate
and skipped, and after the clock advances by exactly the TTL the
same id counts as new again. The receiver side then probes that
same story read-only: a fresh dedupe on the same fixed clock answers
`has` on one fixed id — unseen before any record (and the record
after still counts as first sighting), seen on both probes after the
record with the counters untouched, and unseen again once the clock
advances by exactly the TTL, the probes having renewed nothing and
the expired probe having revived nothing — the check-before-verify
probe a receiver runs before spending a signature verification. The receiver side then seals that
same story: a fresh dedupe on the same fixed clock records two fixed ids, exports them with
`exportSignedSnapshot()` under a fixed demo-only secret, and the envelope is round-tripped through
JSON — a detached copy with one byte changed in the first entry's `seenAtMs` is refused by
`restoreSignedSnapshot()` with the pinned MAC-mismatch error, while the untampered envelope
restores with the counters at zero, the `has` probe reading both ids as seen and an unseen id as
new without recording anything, and a final `checkAndRecord` pass confirming both ids still read
as duplicates and the unseen id as new — the signed restore does not reopen the dedupe window. The sender side then parses
`Retry-After` hints with `parseRetryAfter` on the same fixed
clock: a fixed corpus (delay-seconds, a whitespace-padded value,
future and past HTTP-dates, a signed value, a garbage string,
an over-ceiling delay-seconds value, a 30-day-out HTTP-date,
and null) is printed value by value — both hint forms normalize
to milliseconds, a past date yields 0, and unparsable or absent
values yield `undefined`, the sender's cue to fall back to
exponential backoff (on a 429 the parsed hint, clamped by
`maxRetryDelayMs`, sets the wait before the next attempt); the two
over-ceiling hints both clamp to the Node timer ceiling
(2^31 - 1 ms), so a server-prescribed long backoff waits the
ceiling instead of misfiring after ~1ms.
A second escrow then walks
the dispute branch: `VERIFY_FAIL` into `DISPUTED`, a 2-of-3 arbitrator
quorum collected vote by vote — `remainingApprovals()` is read before
the first vote, after it, and at threshold (2 → 1 → 0, collected +
remaining = threshold at each step) — after the first vote the quorum
is snapshotted, round-tripped through JSON, and restored with
`restoreQuorum` at the identical 1-of-2 count (the arbitration-restart
path), a below-threshold `dispatchArbitration`
attempt is refused with the escrow untouched — and the reached quorum
refunding the sponsor in full to `REFUNDED` with its refund settlement
report. Right after the refund, the demo rebuilds the main settlement's
webhook twice with no `eventId` option: both builds carry the same
deterministically derived `eventId`
(`settlement-DEMO-ESC-001-4-b63d4915502f`) and the same signature, the
dispute escrow's settlement derives a different id, an explicit `eventId`
still overrides, and a fresh receiver dedupe counts the first build new
and the rebuild a duplicate — the rebuild is dropped, not booked twice.
Right after that, the demo chains strict verification into the receiver
dedupe as one booking decision: the fresh delivery verifies strict and is
new, so the settlement is booked; the same-instant replay still verifies
strict — the signature is authentic and the 5-minute window has not
closed — but the dedupe catches it, so the second booking is skipped;
and a forged twin re-signed with an unrelated secret fails strict, never
reaches the dedupe, and a later `has` on its id reads `false`, proving
the forgery was never recorded.
Right after that, the demo seals a fresh 2-of-3 quorum at
threshold into an HMAC-signed snapshot envelope with
`exportSignedQuorumSnapshot`: a detached copy with exactly one byte
changed inside the snapshot is refused at restore with the pinned
MAC-mismatch error, the untampered envelope restores at the identical
2-of-2 count, and an envelope sealed with a past `expiresAt` and a
restore under the wrong secret are each refused with their pinned
errors — the tamper-evident restart. A signed-approvals segment then
shows the other half of quorum trust: a fresh 2-of-3 quorum with
Ed25519 public keys registered for two of the three arbitrators
collects votes with `approveSigned()` — a valid signature counts and
marks the log entry `verified: true`, a signature made with the wrong
key is refused and records nothing, and the signer with no registered
key cannot use `approveSigned()` at all; the key pairs are generated
fresh on every run and only the verdicts are printed, never a key or
a signature. A verified-only arbitration segment then shows what that
proof is for: a fresh disputed escrow (DEMO-ESC-046) with a mixed
quorum — one Ed25519-verified vote and one plain claim — reaches the
plain threshold 2/2 while the verified count reads 1/2, so
`dispatchArbitration(..., { requireVerifiedApprovals: true })` refuses
with the pinned `arbitration requires quorum: 1/2 verified approvals`
error and leaves the escrow untouched, and after the plain claim
upgrades in place to verified the same call releases it, the audit
note recording only the verified signers. A time-travel segment then walks a
fresh escrow through `FUND` → `SUBMIT_MILESTONE` → `PARTIAL_RELEASE` on
fixed timestamps and asks `stateAt` what state it was in at five fixed
moments — before the first entry (`CREATED`), exactly on the `FUND` entry
(`FUNDED`: the boundary is inclusive), between `SUBMIT_MILESTONE` and
`PARTIAL_RELEASE` (`MILESTONE_SUBMITTED`), exactly on the
`PARTIAL_RELEASE` entry and after it (`FUNDED` both times) — with the
module-level `stateAtFromHistory` agreeing on the raw log and an
unparseable time refused with the pinned error. The demo closes with the day-end batch pipeline over all three
escrows (a third escrow is left `FUNDED`): `buildSettlementReports`
builds one report per escrow with per-item error isolation — the
still-`FUNDED` escrow lands as `{escrowId, error}` in the middle of
the batch without blocking the refunded report after it — and
`summarizeSettlementReports` prints the batch's reconciliation
summary (2 reports, 1 error, totals of 21,260 on the two golden
deposits, and a still-locked `remaining` of 0 — both successful
reports are fully settled, so neither carries a remainder). Right
after the summary, the demo renders it three ways —
`renderSettlementReportsSummary` as plain text,
`renderSettlementReportsSummaryCsv` and
`renderSettlementReportsSummaryJson` as the interchange forms — reads
the CSV and JSON back (each import deep-equals the summary and
re-renders byte-identically), re-summarizes the batch with one more
escrow settled (DEMO-ESC-040, released on the golden deposit) and
diffs the two summaries with `diffSettlementReportsSummaries` (total
3 → 4, reports 2 → 3, released 1 → 2, totals 21,260 → 31,890, creator
net 10,098.50 → 20,197, platform net 531.50 → 1,063, sponsor net
−10,630 → −21,260; errors, refunded, remaining, and balanced
unchanged and absent from the diff), and refuses a CSV with a tampered
header with the pinned error. Right after that, the demo runs `unreconciledSettlements` over the
day-end batch plus two extra cases — a release carrying a
`settlementRef` (`wire-2026-03-09-001`) and an arbitration release —
and prints the two releases still missing payment evidence: the main
escrow (released, no ref) and the arbitration-released escrow (no
`RELEASE` entry, so no ref is possible), while the with-ref release,
the still-`FUNDED` escrow, and the refunded escrow are excluded.
Between the summary and the webhooks, the demo re-settles the main escrow
at 600 bps (up from 500) and runs `diffSettlementReports` on the two
reports of the same escrow: the diff carries exactly
`settlementChanged` (proFee 531.5 → 637.8, net 10,098.5 → 9,992.2,
gross 10,630 unchanged) and `partiesChanged` (creator and platform
nets move, sponsor/referrer untouched, nothing added or removed),
while outcome, currency, totals, balanced flag and event count are
unchanged and absent from the diff — and two identical reports diff
to `{}`. The batch results then go straight into
`buildSettlementWebhooks`, which signs one webhook per successful
report under the shared demo secret at one fixed batch timestamp —
one factory-generated `eventId` per report (`evt_demo_batch_001`,
`evt_demo_batch_002`, never reused, so a receiver deduplicating on
`eventId` keeps both), the failed entry forwarded as
`{escrowId, error}` — and the demo prints a receiver-side
`verifySettlementWebhook` verdict on each built webhook's line.
The demo closes with a watchdog screening over three further
escrows on one fixed `now`: `staleEscrows` selects by dwell in the
current state (7-day budgets; the escrow funded 17 days earlier is
stale even though its deadline is still ahead) while
`expiredEscrows` selects the same batch by absolute deadline (the
escrow submitted 1 day earlier is expired, not stale) — different
axes, different subsets — and `actOnStaleEscrows` then expires the
one stale escrow with its dispatch pinned to the same fixed `now`,
leaving the other two untouched. The demo then closes with a
deadline-watchdog section over three more escrows on the same
fixed `now`: `expiredEscrows` screens the batch by deadline and
`expireOverdueEscrows` executes that selection with per-item
isolation — the past-deadline `DISPUTED` escrow has no `EXPIRE`
edge (expiry must not let a party walk out of arbitration) and
lands as `{expired: false, error}` without blocking the
past-deadline `FUNDED` escrow after it, which expires, while the
stale-only escrow (deadline still ahead) is never attempted, so
the deadline and stale axes pick disjoint subsets of this batch
too. (The executor pins the fixed screening `now` as each `EXPIRE`
entry's `at`, so the appended entries are deterministic too; the
demo prints no timestamp for them and its printed output stays
deterministic.) Before either executor runs, the demo rehearses
both axes with `dryRun: true` over the same batches: the stale axis
would act on the one stale escrow, the deadline axis would expire
the past-deadline `FUNDED` escrow and classifies the `DISPUTED`
one unexpirable — and a closing rehearsal segment prints both
verdicts, the zero-residue check (no state or history change
through either dry run), and the rehearsal==live match — the
"rehearse first, then execute" shape a finance operator runs
before any batch expiry. The demo then screens the same deadline
batch once more with `stuckEscrows()` after the executor ran:
only the past-deadline `DISPUTED` escrow is stuck — the `FUNDED`
one is now `EXPIRED` (terminal) and the stale-only one was never
overdue — the stuck set equals the executor's own `unexpirable`
list, stuck + expirable partitions the overdue set, and the stuck
escrow kept its `DISPUTED` state and history length through the
dry run and the live run, so the operator routes it to an
arbitrator instead of retrying expiry. The demo
then prints an allowed-events listing that runs
`allowedEvents()` over all 8 states in transition-table order and
prints one line per state — the query an escrow-list UI or a
watchdog consults to decide what an escrow can do next — with the
three terminal states (RELEASED / REFUNDED / EXPIRED) returning
the empty list, and the main escrow's own RELEASED state called
out on its own line as that same empty set. The demo then prints
a deposit-provenance segment: `depositAmountFromHistory`
traces the locked deposit back out of the main escrow's audit
history alone — 10,630, the sum of every FUND amount, matching
the settlement report's deposit — and a fixed copy of that
history with every FUND entry removed fails with the explicit
`settlement requires a FUND amount` error, shown on one FAILED
line (a history that cannot corroborate a deposit settles
nothing, rather than guessing). A locked-balance segment then
reads the still-locked remainder straight from a fresh escrow's
audit history (DEMO-ESC-047): `lockedBalanceFromHistory` reads
6,378 after one 4,252 tranche of the golden 10,630 deposit, and
0 after the terminal RELEASE — while a plain `deposit -
released` subtraction still reads 6,378, overstating the
balance, because the RELEASE entry carries no amount. The demo
finally closes with a
settlement-split segment: `settleRelease` splits that same
golden deposit in isolation — gross 10,630 at the main escrow's
500 bps pro fee yields a 531.50 platform fee and a 10,098.50
creator net with zero referral credits, the three parts summing
back to the deposit exactly — the same split the settlement
report above was built on, shown as the pure function's own
input and output. Right after it, an integer-cents settlement
segment settles that same golden deposit in whole cents —
`settleReleaseCents` yields proFeeCents 53,150 and netCents
1,009,850, exactly the dollar split ×100; `settleRefundCents`
returns the full 1,063,000 cents to the sponsor; and
`settlePartialReleaseCents` splits it in two tranches (425,200
then 637,800) with fees 21,260 and 31,890 summing back to the
single-release split — and pins the one-cent float-dust
disagreement: 115 cents at 5000 bps fees 58 cents exactly, while
the dollar twin fees 0.57. An over-release of 1,063,001 cents
against the 1,063,000-cent gross is refused with the pinned
error. Right after that, an arbitrated-split segment
walks the third arbitration outcome: a disputed escrow split
70/30 by a 2-of-3 quorum, settled in whole cents by
`settleArbitrationSplitCents` — creator net 706,895 cents,
platform fee 37,205 cents, sponsor refund 318,900 cents,
conserving the 1,063,000-cent gross — and the demo now reports that
split through `buildSettlementReport` (outcome `split`,
`splitSettlement` the dollar twin of the cents split — gross 10,630,
creator 7,441, sponsor 3,189, proFee 372.05, creator net 7,068.95,
balanced — party rows sponsor 3,189 in / 10,630 out, creator 7,068.95
in, platform 372.05 in, referrer 0). For a partial release, `settlePartialRelease`
charges the fee on the released amount only and returns the
remaining locked balance; it is pure arithmetic and does not
change escrow state — state advancement still goes through
`dispatch`. The demo shows it splitting the same golden deposit
in two tranches — 4,252 (40%) then the remaining 6,378 — with
tranche fees 212.60 and 318.90 and nets 4,039.40 and 6,059.10
summing back to the single-release split (531.50 / 10,098.50),
so splitting a release never double-charges the fee. The demo then
settles that same deposit in one `settlePartialReleases` batch —
[4,252, 6,378] with totals identical to the single path — and shows
the cumulative guard refusing [600, 600] against a gross of 1,000
as a whole, leaving DEMO-ESC-036 FUNDED and untouched. The demo then
reports that same first tranche through `buildSettlementReport` with
`partialRelease`: outcome `partially-released` on a still-`FUNDED`
DEMO-ESC-035, remaining 6,378 still locked, sponsor outflow the
whole 10,630 against inflow 6,378, creator net 4,039.40 and platform
fee 212.60, totals 10,630 / 10,630 and balanced — the day-end view
of a partial release. For a refund, `settleRefund` returns the full deposit
to the sponsor with every other party at 0 and no fee charged,
matching the REFUNDED branch of `buildSettlementReport` exactly. The demo then shows a settlement-reconciliation segment: `reconcileSettlements` pairs three settled reports against a four-row external ledger — one matched at 10,630, one report-only at 1,100, one amount mismatch (report 10,630 vs ledger 10,000), and one ledger-only row at 500. The demo also shows a batch-filter
segment: `escrowsByState` / `escrowsByActor` / `escrowsByEvent` slice one four-escrow
batch three ways — the FUNDED slice is DEMO-FILTER-01 and
DEMO-FILTER-03, the sponsor-touched slice is DEMO-FILTER-01,
DEMO-FILTER-02 and DEMO-FILTER-04 (DEMO-FILTER-04 matching once
despite two sponsor entries), and the SUBMIT_MILESTONE slice is
DEMO-FILTER-02 and DEMO-FILTER-04, while the anonymous DEMO-FILTER-03
appears in no actor's slice — the state lens, the actor lens, and the
event lens are orthogonal, and all three calls are pure. The demo then shows a combined-filter segment: `escrowsByFilters` takes the one escrow that is DISPUTED, sponsor-touched, and ever disputed out of a four-escrow batch — "FUNDED and ever disputed" would be empty by construction, since DISPUTE moves an escrow out of FUNDED — and `settlementAging` buckets the same batch at the fixed 2026-03-09T09:00:00.000Z now (DEMO-AGING-03 at 4 days under 7 days, DEMO-AGING-02 at 12 days in 7–30 days, DEMO-AGING-01 at 36 days over 30 days, DEMO-AGING-04 unknown as never funded), printing the oldest unsettled funds, DEMO-AGING-01 at 36 days, so finance ops chase the over-30-day bucket first. The demo then shows a settlement-reference-filter segment: `escrowsBySettlementRef` takes the two escrows settled under `wire-2026-03-09-001` (DEMO-ESC-037 and DEMO-SETTLEMENT-REF-02) out of a seven-escrow day-end batch, the one escrow under `wire-2026-03-10-002` (DEMO-SETTLEMENT-REF-03), and nothing for an unknown ref — and `escrowsByFilters` with the `settlementRef` axis agrees with the single-axis selector; the escrow released without a ref and the arbitration-released escrow never match, and all calls are pure. The demo then shows a snapshot-comparison segment: `diffEscrowSnapshots` diffs one escrow's before/after snapshots across a single SUBMIT_MILESTONE step — stateChanged FUNDED -> MILESTONE_SUBMITTED with history appended seq 2..2 — alongside an identical pair reporting {} and a cross-escrow diff rejected with the pinned error. The demo then shows a quorum-snapshot-comparison segment: `diffQuorumSnapshots` diffs two snapshots of the same committee taken under different charters — threshold 3 vs 4, one signer added (arb-6, so 5 signers become 6), and the approval window doubled from 3600000 to 7200000 ms — reporting exactly the three charter keys with `approvalsChanged: false`, since the same two votes sit at the same fixed timestamps in both; an identical pair reports `{ approvalsChanged: false }`, the always-present master switch. The demo then shows a webhook-outbox segment: the main escrow's signed webhook is delivered to the billing endpoint through a scripted fetch that answers 500 three times — each failure recorded in a `SettlementWebhookOutbox` on a fixed clock — so after two failures the pair is still pending (attempts 2) and after the third it dead-letters at the maxAttempts cap of 3, the one that needs a human; a second event fails once and then delivers 200, so its success clears its own pair and the ledger ends pending 0, dead letter 1. The demo then shows the outbox's error cap: a fixed 1500-char failure is truncated to exactly 1024 chars ending with the `…[truncated]` marker, a short error is kept verbatim, and the same long error recorded in a fresh outbox lands in the ledger already truncated. The demo then shows the dead letter coming back: `redrive()` at a fixed later clock moves the pair back to pending with attempts reset to 0, a second redrive while pending is rejected with the pinned error, and one scripted 200 after the fix clears the pair, so the ledger ends pending 0, dead letter 0. The demo then shows the retry loop over a fresh ledger: `retrySettlementWebhookOutbox` re-delivers the one pending pair — first attempt 500, second 200 — with `maxRounds: 2, backoffMs: 0, jitterMs: 0`, so the summary reports attempted 2, acknowledged 1, still pending 0, dead letter 0; a `dryRun: true` rehearsal over a second pending pair reports wouldRetry 1 with attempted 0 and acknowledged 0 and leaves the ledger unchanged. The demo then shows a state-visit-budget segment: a branch escrow with `maxVisitsByState: { FUNDED: 2 }` spends one FUNDED visit on the first FUND and the second on the first milestone round's PARTIAL_RELEASE back to FUNDED, so the second round's PARTIAL_RELEASE is refused with the pinned `state visit budget exhausted: FUNDED already visited 2 of 2 times` error and leaves state, history, and the locked total untouched, while a control escrow with no budget runs the same three milestone rounds and every one passes. The demo then shows the read side of that budget: a branch escrow with the same `maxVisitsByState: { FUNDED: 2 }` reads `remainingVisits("FUNDED")` as 2 → 1 → 0 across the first FUND and the first milestone round, with used + remaining = budget cross-checked at each step, while the unbudgeted states read Infinity and the second round's PARTIAL_RELEASE is refused at exactly 0 with the same pinned error. The demo then shows a caller-string-length-limits segment: the seven caller-supplied string caps (dispatch `actor`, webhook `eventId`, escrow id, quorum approval `evidence`, dispatch `idempotencyKey`, dispatch `note` at 32,768, dispatch `settlementRef` at 256) each refuse a one-over-the-cap value with the pinned error and zero residue, then accept the exact at-cap value — the at-cap FUND replay is a no-op, the at-cap `eventId` webhook still verifies, the at-cap note rides the FUND entry, and the at-cap `settlementRef` is recorded on the RELEASE entry after the overlong ref left its escrow VERIFIED. The demo then shows an event-level RBAC segment: a dedicated escrow constructed with a pinned `rolePolicy` (FUND only by sponsor, DISPUTE only by moderator, arbitration only by arbiter) refuses a covered event from a wrong actor — or with no actor at all — with the pinned `actor not authorized for …` error and no state or history residue, while an allowlisted actor advances it and events the policy does not cover run with no actor at all; a second escrow built without a policy drives the same route with no actor at all. The demo then shows a settlement-position segment: `settlementPosition` prints the funded / released / refunded / locked figures for a funded-only escrow ({ funded: 10630, released: 0, refunded: 0, locked: 10630 }), one after a 4,000 PARTIAL_RELEASE tranche ({ funded: 10630, released: 4000, refunded: 0, locked: 6630 }), and a fully released one ({ funded: 10630, released: 0, refunded: 0, locked: 0 }) — the terminal leg is not a tranche, so after settlement the figures do not add up and `locked` is the figure to read. The demo then shows a settlement-reports NDJSON transport segment: a three-entry batch (released, partially-released on the 4,252 tranche with remaining 6378, and the still-FUNDED escrow's per-entry error) is exported with `settlementReportsToNdjson` as 3 plain canonical lines and again in the keyed form (each line `{ v: 1, escrowId, report|error, mac }` under a fixed demo-only audit key that never appears in the text), both imports via `settlementReportsFromNdjson` deep-equal the batch and re-export byte-identically, and one flipped MAC character on line 1 is refused with `invalid ndjson: line 1: mac mismatch`. The demo finally closes with a minor-unit conversion + settlement-completeness segment: `toMinorUnits` / `fromMinorUnits` round-trip fixed vectors cent-exactly (whole 10630 -> 1063000 -> 10630, cents 19.99 -> 1999 -> 19.99, negative -19.99 -> -1999 -> -19.99, and the float sum 0.1 + 0.2 = 0.30000000000000004 -> 30 -> 0.3, the binary-float dust never becoming a 31st cent), and `isSettlementComplete` prints its truth table over escrows the demo already drove (RELEASED true, REFUNDED true, still-FUNDED false, with `{ exact: true }` agreeing on all three). The demo then closes with the split-settlement segment: `settleArbitrationSplit` divides the golden 10630 gross between creator (7441) and sponsor (3189) in float dollars — fee 372.05 on the creator share only, creator net 7068.95, total outflow 10630 balanced, agreeing with the cents split at exactly x100 — and `settlePartialReleasesCents` settles three staged tranches [425200, 318900, 318900] against 1063000 cents in one batch, printing cumulative released and remaining per tranche until the final tranche clears the locked balance (total fee 53150, total net 1009850, remaining 0). The demo finally closes with a batch-totals segment: four escrows on a fixed clock (still FUNDED 1000, RELEASED 2500, REFUNDED after a 200 tranche on 700, FUNDED after a 150 tranche on 400) are read through `totalDeposited` / `totalLocked` / `totalReleased` as deposited 4600, locked 1250, released 2850, with the returned 500 (the refunded escrow's deposit minus its tranche) closing the conservation identity 4600 = 1250 + 2850 + 500 — terminal escrows hold 0 locked, and a refunded escrow counts only its pre-refund tranche as released. The demo finally closes with an unspecified-currency segment: two escrows released on the golden deposit, one report built with no `currency` input (no `currency` key on the report) and one with explicit `"USD"`, are summarized side by side — the currency-less report lands in the `UNSPECIFIED_SETTLEMENT_CURRENCY` (`"UNSPECIFIED"`) bucket and the explicit one in `"USD"`, one report and 10630 of deposit per bucket, so a missing label is visibly never folded into a real currency.

```bash
npm run demo
```

## State machine

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> FUNDED : FUND
    CREATED --> EXPIRED : EXPIRE
    FUNDED --> FUNDED : FUND
    FUNDED --> FUNDED : PARTIAL_RELEASE
    FUNDED --> FUNDED : PARTIAL_REFUND
    FUNDED --> MILESTONE_SUBMITTED : SUBMIT_MILESTONE
    FUNDED --> DISPUTED : DISPUTE
    FUNDED --> EXPIRED : EXPIRE
    MILESTONE_SUBMITTED --> VERIFIED : VERIFY_PASS
    MILESTONE_SUBMITTED --> DISPUTED : VERIFY_FAIL
    MILESTONE_SUBMITTED --> FUNDED : PARTIAL_RELEASE
    MILESTONE_SUBMITTED --> DISPUTED : DISPUTE
    MILESTONE_SUBMITTED --> EXPIRED : EXPIRE
    VERIFIED --> RELEASED : RELEASE
    VERIFIED --> DISPUTED : DISPUTE
    VERIFIED --> EXPIRED : EXPIRE
    DISPUTED --> RELEASED : ARBITRATE_RELEASE
    DISPUTED --> REFUNDED : ARBITRATE_REFUND
    DISPUTED --> RELEASED : ARBITRATE_SPLIT
    RELEASED --> [*]
    REFUNDED --> [*]
    EXPIRED --> [*]
```

(`EXPIRE` is available from `CREATED`, `FUNDED`, `MILESTONE_SUBMITTED`,
and `VERIFIED` once the campaign deadline passes — not from `DISPUTED`, where the
outcome is decided by arbitration (a verified-but-unreleased escrow that
passes its deadline expires back to the sponsor instead of locking funds
forever; a disputed escrow never expires out of arbitration); terminal states are
`RELEASED`, `REFUNDED`, `EXPIRED`. The diagram is generated from
`transitionTable()` in `src/stateMachine.ts` by `stateDiagram()` — do not
edit it by hand; regenerate it with `npm run diagram` (prints the block to
stdout; `node dist/src/diagram.js --check` exits 1 if the README copy
drifts; `--write <file>` writes bare mermaid source for standalone `.mmd`
use). `test/stateDiagram.test.ts` asserts edge parity and
`test/diagram.test.ts` guards the generator and CLI.)

### Transition table

Callers building their own diagram, audit view, or UI gating should read
the table from code instead of copying the diagram above:
`transitionTable()` returns every legal edge as a `TransitionEdge[]`
(18 edges today), and `TransitionEdge` is the plain-data shape of one
edge:

| Field | Type | Meaning |
| --- | --- | --- |
| `from` | `EscrowState` | State before the dispatch. |
| `event` | `EscrowEvent` | The event that takes the escrow along this edge. |
| `to` | `EscrowState` | State after the dispatch: `transition(from, event)` returns exactly this value, and `event` appears in `allowedEvents(from)`. |

All three fields are always present; an edge carries no optional fields
and no methods. Self-loops are ordinary edges with `from === to` (today:
`FUND` and `PARTIAL_RELEASE` from `FUNDED`). An edge existing means the
state/event pair is legal — dispatch-level payload rules (amounts,
evidence, budgets, role policy) can still reject a particular dispatch
along a legal edge, so the table answers "may this event fire from this
state", not "will this exact call succeed".

Ordering is declaration order, and it is part of the contract: states
appear in the order they are declared in the table (`CREATED`, `FUNDED`,
`MILESTONE_SUBMITTED`, `VERIFIED`, `DISPUTED`, then the three terminal
states, which contribute no edges), and within a state its events appear
in declaration order. `allowedEvents(state)` returns exactly the events
of the edges with that `from`, in the same order. Each call builds a
fresh array of fresh edge objects, so mutating a returned table cannot
affect the machine — the underlying table itself is module-private and
is not exported.

One table drives everything, which is what keeps the diagram honest:
`transition()`, `allowedEvents()`, `transitionTable()`, and
`stateDiagram()` all read the same declaration, so the rendered diagram
cannot drift from dispatch legality. `stateDiagram()` emits one line per
edge (`from --> to : event`), opens with the first declared state as the
start state (`[*] --> CREATED`), and closes with a `--> [*]` line for
each state with no outgoing edges, all in declaration order.

For tooling that wants the table as data, `transitionTableJson()`
serializes the same edges as canonical JSON (2-space indent, keys in
`from`/`event`/`to` order, trailing newline). The committed snapshot at
`test/__snapshots__/transitionTable.snapshot.json` pins that output, so
any table change shows up as a snapshot diff in review
(`test/transitionSnapshot.test.ts` fails until the snapshot is
regenerated).

```ts
import { transitionTable } from "escrow-state-machine-ts";

// Every event that can fire from FUNDED, in declaration order:
const fundedEvents = transitionTable()
  .filter((edge) => edge.from === "FUNDED")
  .map((edge) => edge.event);
// ["FUND", "PARTIAL_RELEASE", "PARTIAL_REFUND", "SUBMIT_MILESTONE", "DISPUTE", "EXPIRE"]
```

### Core types

The three exported core types in `src/stateMachine.ts` (re-exported from
the package entry) are the vocabulary every other API speaks. TypeScript
callers should not need to read the source to learn their shapes:

| Type | Shape | Notes |
| --- | --- | --- |
| `EscrowState` | String union: `"CREATED" \| "FUNDED" \| "MILESTONE_SUBMITTED" \| "VERIFIED" \| "DISPUTED" \| "RELEASED" \| "REFUNDED" \| "EXPIRED"` | The escrow's lifecycle position. `RELEASED`, `REFUNDED`, and `EXPIRED` are terminal (no outgoing edges; see `isTerminal(state)`). A new escrow starts at `CREATED`. |
| `EscrowEvent` | String union: `"FUND" \| "SUBMIT_MILESTONE" \| "VERIFY_PASS" \| "VERIFY_FAIL" \| "PARTIAL_RELEASE" \| "RELEASE" \| "DISPUTE" \| "ARBITRATE_RELEASE" \| "ARBITRATE_REFUND" \| "ARBITRATE_SPLIT" \| "EXPIRE"` | The dispatch verb. Legality is state-dependent: `transition(state, event)` throws `invalid transition: <event> from <state>` for an event with no edge from the current state, and `allowedEvents(state)` lists the events that do have one. Three self-loops exist: `FUND` from `FUNDED` (top-up), `PARTIAL_RELEASE` from `FUNDED` (one tranche out, escrow stays open), and `PARTIAL_REFUND` from `FUNDED` (one tranche back to the sponsor, escrow stays open). |
| `EscrowHistoryEntry` | Object interface (field table below) | One append-only audit-log record per successful dispatch. `Escrow.history` is a `readonly EscrowHistoryEntry[]`; snapshots serialize the same entries verbatim. |

`EscrowHistoryEntry` fields, in declaration order:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `seq` | `number` | Always | 1-based position in the log: the first entry is `seq: 1` and each next entry increments by exactly 1, with no gaps. Parsers reject any other numbering. |
| `event` | `EscrowEvent` | Always | The event that produced this entry. |
| `from` | `EscrowState` | Always | State before the dispatch. The first entry's `from` is `CREATED`, and every later entry's `from` equals the previous entry's `to` (the chain is continuous). |
| `to` | `EscrowState` | Always | State after the dispatch: `transition(from, event)`. Parsers reject an entry whose `to` is not the legal target of its `event` from its `from`. |
| `at` | `string` | Always | Canonical ISO-8601 timestamp of the dispatch. Timestamps are non-decreasing along the log; parsers reject a decreasing pair. |
| `actor` | `string` | Optional | Caller-supplied actor name for this dispatch, at most `MAX_ACTOR_LENGTH` (256) characters. Absent means anonymous; legacy pre-RBAC entries carry none. Covered by the hash chain. |
| `note` | `string \| undefined` | Optional | Caller-supplied human-readable annotation, at most `MAX_NOTE_LENGTH` (32,768) characters. |
| `amount` | `number \| undefined` | Only on `FUND`, `PARTIAL_RELEASE` and `PARTIAL_REFUND` | Deposit or tranche amount in base currency units: a finite non-negative number on `FUND`; on `PARTIAL_RELEASE` / `PARTIAL_REFUND` additionally greater than zero and no larger than the still-locked balance. |
| `evidence` | `string` | Only on `VERIFY_PASS` | Reference to the oracle/attestation evidence behind the pass (request ID, proof commitment, quote hash), non-empty and at most `MAX_EVIDENCE_LENGTH` (32,768) characters. The library records the reference; it does not verify the evidence is real. |
| `settlementRef` | `string` | Only on `RELEASE` and `ARBITRATE_SPLIT` | Reference to the external settlement (transaction hash, transfer reference, payout batch id), non-empty and at most `MAX_SETTLEMENT_REF_LENGTH` (256) characters. On a split it names the one batch carrying both legs. Recorded as the caller's claim, not verified; covered by the hash chain. |
| `refundRef` | `string` | Only on `ARBITRATE_REFUND` | The refund-side mirror of `settlementRef`: reference to the external refund, non-empty and at most `MAX_SETTLEMENT_REF_LENGTH` (256) characters. Recorded as the caller's claim, not verified; covered by the hash chain. |
| `splitCents` | `ArbitrationSplitCents` (`{ creatorCents: number, sponsorCents: number }`) | Only on `ARBITRATE_SPLIT` (required there) | How the still-locked balance was divided, in whole integer cents. The two shares must sum exactly to the still-locked balance at dispatch time; either share may be zero. Covered by the hash chain. |
| `prevHash` | `string` | On hash-chained entries | The previous entry's `hash`; the first entry links to `GENESIS_PREV_HASH` (`"GENESIS"`). Legacy pre-chain snapshots carry neither hash field and are still accepted; mixing chained and hashless entries in one log is rejected. |
| `hash` | `string` | On hash-chained entries | SHA-256 of the canonical entry serialization concatenated with `prevHash` — or HMAC-SHA256 under the escrow's `auditKey` when one is configured. `verifyHistoryChain(history)` recomputes every link. |

### Idempotency fingerprint types

`IdempotencyFingerprint` (`src/stateMachine.ts`, re-exported from the
package entry) is the dispatch a consumed idempotency key is bound to:
the event it first executed plus the payload fields that identify that
execution. It is the integration surface behind the retry-safety rule
below — a caller seeding or restoring bindings, or reading them back
out of a snapshot, should not have to read the source to learn the
shape. A fingerprint is recorded only when a dispatch carrying an
`idempotencyKey` succeeds; a failed dispatch consumes no key and
records no binding, so the caller can retry the same key with
corrected input.

`IdempotencyFingerprint` fields, in declaration order. `event` is
always present; every other field is present only when the dispatch
carried it:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `event` | `EscrowEvent` | Always | The event the key first executed. Seeding and snapshot validation reject an unknown event value: a fingerprint naming an event the machine does not know could never match a real dispatch, so it is refused instead of persisting as dead data. |
| `actor` | `string` | When the dispatch carried `opts.actor` | Who executed the dispatch, recorded verbatim. On seeding/restore it must be a non-empty string of at most `MAX_ACTOR_LENGTH` (256) characters. A retry by a different actor under the same key is a different dispatch, not a redelivery. |
| `amount` | `number` | When the dispatch carried a positional `amount` | The amount as `dispatch` records it, not the caller's raw sub-cent input: a finite amount is normalized with the same cent rounding (`round2`), so two calls whose raw inputs round to the same cent value are the same dispatch. On seeding/restore it must be a finite non-negative number. Comparison is numeric, so `100` and `100.0` are the same fingerprint. |
| `settlementRef` | `string` | When the dispatch carried `opts.settlementRef` | The external settlement reference the dispatch claimed (transaction hash, transfer reference, payout batch id), recorded verbatim. On seeding/restore it must be non-empty and at most `MAX_SETTLEMENT_REF_LENGTH` (256) characters. A retry naming a different settlement is a different dispatch. |
| `refundRef` | `string` | When the dispatch carried `opts.refundRef` | The refund-side mirror of `settlementRef`, recorded verbatim and held to the same bar on seeding/restore: non-empty, at most `MAX_SETTLEMENT_REF_LENGTH` (256) characters (the refund ref shares the settlement-ref cap; there is no separate constant). |
| `splitCents` | `ArbitrationSplitCents` (`{ creatorCents: number, sponsorCents: number }`) | When the dispatch carried `opts.split` | How an `ARBITRATE_SPLIT` divided the locked balance, copied as exactly the two cent fields: the split amounts are the arbitration ruling, so a retry dividing differently is a different arbitration. On seeding/restore it must be a plain object with only those two fields, each a non-negative safe integer; the fingerprint bar checks the shape only — the shares summing to the still-locked balance is a dispatch rule, checked against the live escrow, not a fingerprint property. Comparison requires both cent values to match. |
| `evidence` | `string` | When the dispatch carried `opts.evidence` | The evidence reference cited for a `VERIFY_PASS`, recorded verbatim: the cited basis identifies the decision, so a retry citing different evidence is a different dispatch. On seeding/restore it must be non-empty and at most `MAX_EVIDENCE_LENGTH` (32,768) characters. |

Reading rules for `IdempotencyFingerprint`:

- **Same dispatch means every recorded field matches.** An absent
  field compares equal to an absent field, so a retry that omits
  exactly what the first call omitted still matches; a retry that
  adds, drops, or changes any recorded field does not. A mismatch
  under a consumed key throws
  `dispatch conflict: idempotency key "<key>" was already used for <event>, got <event>`
  and leaves state, history, and the key untouched. The message
  names only the two events — when the events agree and a payload
  field differs (a different amount or actor under the same event),
  the same message reads `was already used for FUND, got FUND`; the
  conflict is real even though the named events match.
- **`at`, `expectedSeq`, and `note` are deliberately excluded.** A
  legitimate retry may carry a fresh timestamp or a fresh seq, and
  binding either would turn a retry into a conflict; `note` is an
  annotation, not payment identity, so two retries of one release
  that differ only in their note are the same dispatch. The key
  itself is the record key, not a fingerprint field.
- **The conflict check runs inside the dedupe, before the
  transition, RBAC, and amount checks** (after the `expectedSeq`
  guard and the dispatch-option shape checks), so a conflict reports
  itself rather than a downstream error — and a matching retry is a
  pure no-op returning the current state with no history append,
  without validating the transition: a duplicate delivery must not
  fail just because the escrow has since moved on. The fingerprint
  compared at the dedupe point and the one stored at the consume
  point are built the same way, and the cent rounding is idempotent,
  so the stored binding is always the one the check compared
  against.
- **A key with no fingerprint is a legacy bare key.** Seeded through
  `EscrowOptions.idempotencyKeys`, or restored from a snapshot
  written before fingerprints existed, it keeps the any-event
  no-op: it dedupes whatever event it is replayed under, returning
  the current state. The binding exists only where a dispatch
  recorded it; it is never invented after the fact.
- **The record rides in snapshots and constructor options under one
  shape.** `EscrowSnapshot.idempotencyKeyFingerprints` and
  `EscrowOptions.idempotencyKeyFingerprints` are both
  `Record<string, IdempotencyFingerprint>`. `toJSON()` writes the
  snapshot field only when at least one consumed key carries a
  fingerprint, so an escrow whose keys are all legacy keeps its
  exact legacy snapshot shape (the schema version stays 1), and the
  written fingerprints are detached copies — mutating a snapshot
  returned by `toJSON()`, including its nested `splitCents`, cannot
  rewrite the binding the live escrow enforces. Validation is
  fail-closed on both boundaries (`invalid option: …` at
  construction, `invalid snapshot: …` on restore): the record keys
  must be non-empty strings of at most
  `MAX_IDEMPOTENCY_KEY_LENGTH` (256) characters and every one must
  name a consumed key in `idempotencyKeys` — a fingerprint for a key
  the escrow never consumed is rejected, not silently stored — and
  each fingerprint must be an object carrying only the seven fields
  above, each held to the bar in its table row; an unknown field is
  rejected, never silently dropped. On `Escrow.fromJSON()`, an
  explicit `opts.idempotencyKeyFingerprints` is unioned with the
  snapshot's record rather than overriding it, with the caller's
  entry winning when both name the same key, so a restore keeps the
  binding a retry relies on while still letting the caller
  re-attach one explicitly (the `fromHistory()` route). A binding
  recorded, changed, or dropped on restore is reported by
  `diffEscrowSnapshots` as `idempotencyKeyFingerprintsChanged` (see
  Snapshot diff types below), even when the key set itself is
  byte-identical.

Worked example — one funding, one legitimate retry, one conflict:

```ts
escrow.dispatch("FUND", undefined, 100.004, {
  idempotencyKey: "fund-1",
  actor: "sponsor",
  at: "2026-03-09T09:00:00.000Z",
}); // "FUNDED", one history entry recording amount 100
escrow.toJSON().idempotencyKeyFingerprints;
// { "fund-1": { event: "FUND", actor: "sponsor", amount: 100 } }

escrow.dispatch("FUND", "retry note", 100.001, {
  idempotencyKey: "fund-1",
  actor: "sponsor",
  at: "2026-03-09T10:00:00.000Z",
}); // "FUNDED" — same recorded cent value, fresh `at`/`note`
    // excluded: a no-op, history still has one entry

escrow.dispatch("FUND", undefined, 200, {
  idempotencyKey: "fund-1",
  actor: "sponsor",
}); // throws: dispatch conflict: idempotency key "fund-1"
    // was already used for FUND, got FUND
```

### Subscription types

`EscrowEventListener`, `SubscribeOptions`, and `ListenerErrorContext`
(`src/stateMachine.ts`, re-exported from the package entry) are the
in-process notification surface behind `escrow.subscribe()`: the seam
where an audit integration, a metrics hook, or a fan-out adapter
learns that a dispatch landed without polling `history`. A listener
runs after the audit entry is appended, so it observes committed
history and can never roll a dispatch back.

`EscrowEventListener` is a callback type,
`(event, from, to, entry) => void`. Its parameters, in order:

| Parameter | Type | Meaning |
| --- | --- | --- |
| `event` | `EscrowEvent` | The event that just executed — the same value the dispatch was called with. |
| `from` | `EscrowState` | The state the escrow was in before this dispatch. |
| `to` | `EscrowState` | The state the dispatch landed in — also the value `dispatch` returns to its caller. |
| `entry` | `EscrowHistoryEntry` | The audit entry this dispatch appended, hash chain included: `seq`, `event`, `from`, `to`, `at`, `prevHash`, `hash`, plus whichever optional fields the dispatch carried (`actor`, `note`, `amount`, `evidence`, `settlementRef`, `refundRef`, `splitCents`). The object handed over is a frozen copy, detached from the stored entry, so rewriting its top-level fields cannot rewrite the audit trail — with one shallow-copy limit stated in the reading rules below. |

`SubscribeOptions` has exactly one field:

| Field | Type | Meaning |
| --- | --- | --- |
| `onError` | `((err: unknown, context: ListenerErrorContext) => void) \| undefined` | Called when this subscription's listener throws, with the caught value and the dispatch context. The error is still swallowed after `onError` runs, and a throwing `onError` is swallowed too: no error hook can break dispatch, starve later listeners, or corrupt the audit trail. Omitting it (or passing `undefined`) keeps the documented silence. |

`ListenerErrorContext` is the context object `onError` receives: a
fresh `{ event, from, to }` per failure — the same three values the
listener was called with, and deliberately no `entry` and no escrow
reference, so an error hook reports the failed notification without
gaining a handle on the audit trail.

Reading rules for the subscription surface:

- **Notification follows the append, and only a successful dispatch
  notifies.** Listeners run after the entry is pushed to `history`
  (and after a carried idempotency key is consumed), before
  `dispatch` returns the new state. A dispatch that throws — an
  invalid transition, a rejected amount, a fingerprint conflict —
  appends nothing and notifies nobody, and an idempotent no-op retry
  under a consumed key is likewise silent: listeners observe history
  growth, not dispatch attempts. Helpers that execute through
  `dispatch` notify through the same path, so a `dispatchArbitration`
  outcome and an `actOnStaleEscrows` action reach listeners exactly
  like a direct call.
- **Listeners run in subscription order, over a snapshot of the
  listener list.** Subscribing or unsubscribing from inside a
  listener takes effect from the next dispatch: a listener removed
  mid-round still receives the current notification if its turn has
  not come, and one added mid-round first hears the next dispatch.
  Every listener in one round receives the same frozen `entry`
  object, not a per-listener copy.
- **A throwing listener is isolated.** The throw is caught, the
  remaining listeners still run, and `dispatch` returns the new state
  with the audit entry intact — a bad fan-out consumer cannot break
  the state machine. `onError` receives the thrown value verbatim,
  including non-`Error` values, so failure visibility does not
  require wrapping every listener in `try`/`catch`.
- **The contract is synchronous.** `dispatch` does not await
  listeners: an `async` listener's post-`await` work runs after
  `dispatch` has returned, and its rejection is not caught by the
  isolation above and never reaches `onError` — it surfaces as an
  unhandled rejection. A listener that needs asynchronous fan-out
  should hand off to its own queue and return.
- **`subscribe` returns an unsubscribe function that removes by
  listener identity.** For a function registered once, calling it
  twice is a no-op. Registering the same function twice creates two
  registrations and the listener is called twice per dispatch; each
  unsubscribe call removes one registration of that function, so
  calling one unsubscribe twice removes both. `escrow.listenerCount`
  reports the live registration count for debugging and
  observability.
- **Argument validation is fail-fast, at subscribe time.** A
  non-function listener throws
  `invalid subscribe: listener must be a function, got <typeof>`;
  `opts` must be an object or `undefined` (`null` and arrays are
  named in the same `invalid subscribe: options must be an object`
  error); a present-but-non-function `onError` throws
  `invalid subscribe: onError must be a function, got <typeof>`. A
  failed `subscribe` registers nothing. Unknown `opts` keys are
  ignored — only `onError` is read — so a misspelled `onerror`
  silently subscribes without an error hook.
- **Subscriptions are in-memory only.** They are not part of the
  JSON snapshot: `toJSON()` writes no listener state, and an escrow
  restored with `fromJSON()` or `fromHistory()` starts with zero
  listeners. Durable fan-out — queues, webhooks, retries — stays the
  caller's infrastructure; the webhook outbox documented below is
  the durable counterpart of this in-process seam.
- **A listener may itself dispatch.** The nested dispatch appends
  its entry and runs its own notification round before the outer
  round moves to the next listener. Nothing guards against a
  listener that dispatches on every event it hears; recursion depth
  is the caller's responsibility.
- **The frozen entry is a shallow copy.** Its top-level fields
  cannot be rewritten, but the nested `splitCents` object on an
  `ARBITRATE_SPLIT` entry is the stored entry's own object and is
  not frozen: a listener that mutates `entry.splitCents` rewrites
  the live history entry's split. The rewrite is detectable —
  `verifyHistoryChain` then returns `false`, because the recorded
  hash no longer matches the mutated entry — but the in-memory
  entry is changed. Treat `entry` as read-only, nested objects
  included.

Worked example — one audit listener, one failing listener with an
error hook, one unsubscribe:

```ts
const audit: string[] = [];
const offAudit = escrow.subscribe((event, from, to, entry) => {
  audit.push(`${entry.seq}: ${from} --${event}--> ${to}`);
});
escrow.subscribe(
  () => {
    throw new Error("metrics sink down");
  },
  {
    onError: (err, ctx) =>
      console.warn(`listener failed on ${ctx.event}`, err),
  }
);

escrow.dispatch("FUND", undefined, 100); // "FUNDED"
// audit: ["1: CREATED --FUND--> FUNDED"]
// onError warned once; dispatch still returned "FUNDED"

offAudit();
escrow.dispatch("SUBMIT_MILESTONE"); // "MILESTONE_SUBMITTED"
// audit unchanged: the unsubscribed listener heard nothing
```

### Snapshot diff types

Two stored snapshots answer the audit question "what moved since the
last snapshot I stored?" through `diffEscrowSnapshots(a, b)` (escrow
snapshots, `src/stateMachine.ts`) and `diffQuorumSnapshots(a, b)`
(quorum snapshots, `src/quorum.ts`). Both return a structured diff
object whose shapes are documented here so a change-review caller does
not have to read the source to interpret a result. The shared reading
rule is that **an absent key means "unchanged"** — with one deliberate
exception on the quorum side, called out below.

`EscrowSnapshotDiff` fields, in declaration order. Every field is
optional, and two identical snapshots diff to the empty object `{}`:

| Field | Type | Present when | Meaning |
| --- | --- | --- | --- |
| `stateChanged` | `{ from: EscrowState, to: EscrowState }` | The live `state` moved | The escrow's lifecycle position before and after. |
| `deadlineChanged` | `{ from: string \| undefined, to: string \| undefined }` | The advisory `deadline` moved | Setting or clearing a deadline is a change even though it appends no history entry (`setDeadline` / `clearDeadline` touch no audit log), so `undefined` → a timestamp (or the reverse) is reported, not treated as a no-op. |
| `historyAppended` | `{ fromSeq: number, toSeq: number, entries: EscrowHistoryEntry[] }` | `b`'s history is longer than `a`'s | The appended tail: `fromSeq` is the first appended entry's `seq`, `toSeq` the last, and `entries` holds detached copies of those entries in log order. |
| `rolePolicyChanged` | `boolean` | The role policy moved | Always `true` when present (never `false`). The policy is compared as a whitelist set — event names and each event's roles are sorted and deduped — so reordering roles or listing one twice is not a change, and an absent policy compares equal to an empty one. |
| `depositCapChanged` | `{ from: number \| undefined, to: number \| undefined }` | The `maxDeposit` cap moved | Setting, clearing, or changing the cap is a change: absent means "no cap", so `undefined` → a number is reported. |
| `evidenceGateChanged` | `{ from: boolean, to: boolean }` | The `requireVerifyEvidence` gate flipped | Reported as plain booleans. An absent field and an explicit `false` are the same gate-off state, so only a true off→on or on→off flip is a change. |
| `actorGateChanged` | `{ from: boolean, to: boolean }` | The `requireActor` gate flipped | Same flip-only reporting as `evidenceGateChanged`: absent and `false` are the same gate-off state. |
| `settlementRefGateChanged` | `{ from: boolean, to: boolean }` | The `requireSettlementRef` gate flipped | Same flip-only reporting as `evidenceGateChanged`. |
| `refundRefGateChanged` | `{ from: boolean, to: boolean }` | The `requireRefundRef` gate flipped | Same flip-only reporting as `evidenceGateChanged`. |
| `idempotencyKeysChanged` | `boolean` | The consumed idempotency-key set moved | Always `true` when present. The set is compared order-insensitively (first-consumption order is not meaning), and a snapshot without the field — legacy, or no key consumed yet — compares as the empty set, so "no field" and an empty array are the same state. A key consumed, or dropped on restore, is reported: a dispatch replayed because its key vanished is exactly what the set exists to prevent. |
| `idempotencyKeyFingerprintsChanged` | `boolean` | The per-key fingerprint record moved | Always `true` when present. The record is compared as a whole (key order is not a change), and a missing field compares as the empty record. A binding recorded, changed, or dropped on restore is reported even when the key set itself is byte-identical — a dropped binding turns a loud dispatch conflict into a silent no-op, so it is a real audit signal. |

Reading rules for `diffEscrowSnapshots`:

- Only the dimensions above are compared. The snapshot version `v` is
  deliberately not reported: it is schema metadata, not escrow state.
- History is append-only, so `b`'s history must be an extension of
  `a`'s — the same entries in the same order (compared by canonical
  JSON, so key order alone is not a rewrite), then zero or more new
  ones. A shorter `b` or a rewritten entry throws
  `snapshot diff failed: history of escrow … diverged at entry N …`
  instead of being silently reported as an append: a rewritten audit
  entry is tampering (or a restore from a different lineage), not
  progress. Snapshots of different escrows throw the same way
  (`cannot diff snapshots of different escrows …`).
- Both inputs are shape-checked first (tagged `invalid snapshot
  diff`), so a non-snapshot fails here rather than diffing as "no
  change". This is a comparison, not a validation: transition
  legality, seq continuity, and the hash chain are not re-checked —
  run untrusted input through `Escrow.fromJSON()` (or
  `verifyHistoryChain`) first.
- The call is pure: neither snapshot is mutated, and
  `historyAppended.entries` are detached copies.

`QuorumSnapshotDiff` fields, in declaration order:

| Field | Type | Present when | Meaning |
| --- | --- | --- | --- |
| `thresholdChanged` | `{ from: number, to: number }` | The approval threshold moved | For example a 2-of-5 quorum re-chartered to 3-of-5. |
| `signersChanged` | `{ from: string[], to: string[] }` | The signer set moved | Compared as a set: `signers` is config order, not meaning, so a pure reordering is not a change. `from` / `to` each keep their own snapshot's order. |
| `maxApprovalAgeMsChanged` | `{ from: number \| undefined, to: number \| undefined }` | The approval expiry window moved | Absent means "no window", so setting or clearing the window (`undefined` → a number, or the reverse) is a change, not a no-op. |
| `approvalsAdded` | `ApprovalLogEntry[]` | At least one approval is in `b` but not in `a` | Detached copies of the new entries, in snapshot order. Present only when non-empty. |
| `approvalsRemoved` | `ApprovalLogEntry[]` | At least one approval is in `a` but not in `b` | Detached copies of the vanished entries (for example a revoke), in snapshot order. Present only when non-empty. |
| `approvalsModified` | `ApprovalLogEntry[]` | An entry kept its identity but its content moved | The `b` version of each such entry. In practice this is the in-place `verified` upgrade — `approveSigned()` on a still-counted approval flips its flag without appending a new entry — and its mirror, the unsigned-restore downgrade that drops the flags. Reporting either as an add plus a remove would double-count one vote. Present only when non-empty. |
| `approvalsChanged` | `boolean` | Always | The master switch: `true` when any approval was added, removed, or modified. A caller can branch on this one field without probing the three lists. |

Reading rules for `diffQuorumSnapshots`:

- `approvalsChanged` is the one deliberate departure from the
  absent-means-unchanged rule: it is always present, so two identical
  quorum snapshots diff to `{ approvalsChanged: false }`, not to
  `{}`. Every other key follows the shared rule.
- An approval's identity is its signer id plus its timestamp
  (`signerId` + `at`); its content is the whole entry (`evidence` /
  `verified`). That makes the three approval cases fall out exactly
  once each: a fresh approval is one added entry; a revoke removes
  the signer's entries; an expired signer's re-approval appends a
  fresh entry while the old one stays in the trail, so it is one
  added entry, not an add-plus-remove pair; and a same-identity
  content move is one modified entry, never an add-plus-remove pair.
- Only `threshold`, the `signers` set, `maxApprovalAgeMs`, and the
  approval set are compared; `v` is not reported. The two snapshots
  may legitimately have been taken under different configurations —
  that is the point of diffing them.
- Both inputs are validated through the same strict shape bar
  `restoreQuorum` applies (minus the config match), so a malformed
  snapshot throws `invalid quorum snapshot: …` instead of being
  silently compared. This is a comparison, not a lineage check: a
  quorum log legitimately shrinks on revoke, so no append-only
  invariant is enforced the way the escrow diff enforces one.
- The call is pure: neither snapshot is mutated, and the returned
  entries are detached copies.

Worked example — one milestone step on the escrow side, one fresh
vote on the quorum side:

```ts
const before = escrow.toJSON();
escrow.dispatch("SUBMIT_MILESTONE");
diffEscrowSnapshots(before, escrow.toJSON());
// { stateChanged: { from: "FUNDED", to: "MILESTONE_SUBMITTED" },
//   historyAppended: { fromSeq: 2, toSeq: 2, entries: [/* seq 2 */] } }

diffEscrowSnapshots(before, before); // {} — identical snapshots

const qBefore = quorum.snapshot();
quorum.approve("dao-3");
diffQuorumSnapshots(qBefore, quorum.snapshot());
// { approvalsAdded: [{ signerId: "dao-3", at: "…" }],
//   approvalsChanged: true }

diffQuorumSnapshots(qBefore, qBefore); // { approvalsChanged: false }
```

### Arbitration types

`dispatchArbitration(escrow, quorum, outcome, note?, opts?)`
(`src/arbitration.ts`) wires the quorum count to the escrow's
arbitration transitions: the dispatch happens only when the quorum
gate passes, and the escrow is left completely untouched when it
does not. Its two exported types are the integration surface — the
outcome discriminant and the dispatch options — documented here so a
caller wiring a multi-sig arbitration does not have to read the
source to learn their shapes. The quorum's persisted form,
`QuorumSnapshot`, is documented at the end of this section.

`ArbitrationOutcome` is the string union
`"release" | "refund" | "split"` — the three directions a `DISPUTED`
escrow can be arbitrated. The value is a lowercase outcome name, not
an event name; each value dispatches exactly one event:

| Value | Dispatch event | Lands in | Meaning |
| --- | --- | --- | --- |
| `"release"` | `ARBITRATE_RELEASE` | `RELEASED` | The creator side wins: the still-locked balance settles as a release. No split amounts are carried, and — unlike a plain `RELEASE` — the entry cannot carry a `settlementRef` (see the `settlementRef` row below). |
| `"refund"` | `ARBITRATE_REFUND` | `REFUNDED` | The sponsor side wins: the still-locked balance is refunded. A `refundRef` may name the external refund. |
| `"split"` | `ARBITRATE_SPLIT` | `RELEASED` | The still-locked balance is divided between creator and sponsor. `opts.split` is required (see below); the amounts are recorded as `splitCents` on the audit entry, so a split `RELEASED` is distinguishable from a full release, and `buildSettlementReport` reports it with outcome `"split"`. A `settlementRef` may name the one batch carrying both legs. |

Reading rules for the outcome:

- The three values are exhaustive. A runtime value outside the union
  throws `invalid arbitration outcome: … (expected "release",
  "refund", or "split")` before anything is dispatched — the outcome
  check runs first, ahead of the escrow/quorum shape guard and the
  quorum gate, so a misspelled outcome reports itself even when the
  quorum is also short.
- Do not confuse the outcome with the quorum scope's direction: a
  `QuorumConfig.statementScope` outcome may also be `"arbitration"`
  (direction left open), which is not an `ArbitrationOutcome` value
  and cannot be dispatched.
- The quorum endorses the outcome, not the division: a split-scoped
  quorum dispatches a 99/1 split as readily as a 70/30 one (see the
  FAQ). The split sum check is an arithmetic guardrail, not approval
  of the division.

`ArbitrationDispatchOptions` is
`Pick<DispatchOptions, "at" | "actor" | "idempotencyKey" |
"expectedSeq" | "split" | "settlementRef" | "refundRef"> &
{ requireVerifiedApprovals?: boolean }` — the plain dispatch's
audit/retry metadata, narrowed to the fields an arbitration entry
can carry, plus one gate-only flag. Every field is optional;
omitting `opts` entirely keeps the exact historical behavior.
Fields, in declaration order:

| Field | Type | Meaning |
| --- | --- | --- |
| `at` | `Date \| string` | Injectable audit timestamp for the arbitration entry. A string must already be canonical ISO-8601 (exactly `new Date(ms).toISOString()` form); a `Date` is normalized via `toISOString()` and an invalid `Date` throws. The value must not precede the previous entry's `at`. Recorded verbatim and covered by the hash chain. |
| `actor` | `string` | Caller-asserted actor name, non-empty and at most `MAX_ACTOR_LENGTH` (256) characters, recorded verbatim on the entry. When the escrow's `rolePolicy` lists the arbitration event, the actor must be present and allowlisted or dispatch throws `actor not authorized for …`. An assertion, not authentication. |
| `idempotencyKey` | `string` | Retry safety: non-empty, at most `MAX_IDEMPOTENCY_KEY_LENGTH` (256) characters. A repeat of the same dispatch under a consumed key is a pure no-op returning the current state. The key is consumed only when the arbitration dispatch itself succeeds — a quorum-gated rejection never uses it up, so the caller can gather approvals and retry with the same key. Reusing the key for a different event, actor, reference, or split throws `dispatch conflict: idempotency key …` (the fingerprint binding; `at` and `expectedSeq` are excluded from it). |
| `expectedSeq` | `number` | Optimistic-concurrency guard: the history length (last entry's `seq`; `0` for an empty history) the caller based its decision on. Checked first inside the dispatch, before the idempotency dedupe, so a stale seq throws `dispatch conflict: expected seq <n> but escrow is at seq <m>` instead of silently no-op'ing — a guarded retry must pin the seq it actually read. A conflict changes nothing and consumes no key. A non-integer or negative value throws `invalid dispatch options: …`. |
| `split` | `ArbitrationSplitCents` (`{ creatorCents: number, sponsorCents: number }`) | The arbitrated division, in whole cents. Required for `"split"` and rejected for the other outcomes (`split is only accepted on ARBITRATE_SPLIT, not on …`; a split without it throws `split is required on ARBITRATE_SPLIT: …`). Each share must be a non-negative safe integer (either may be zero; unknown fields are rejected), and the two must sum exactly to the still-locked balance — compared in `BigInt`, so an overflowing sum is a mismatch, never a rounded total. Recorded as a detached `splitCents` copy on the entry. |
| `settlementRef` | `string` | External settlement reference (transaction hash, transfer reference, payout batch id), non-empty and at most `MAX_SETTLEMENT_REF_LENGTH` (256) characters, recorded verbatim and not verified. Within arbitration it is accepted only on `"split"`, where it names the one batch carrying both legs: the dispatch accepts a `settlementRef` only on `RELEASE` and `ARBITRATE_SPLIT`, so a `"release"` outcome carrying one throws `settlementRef is only accepted on RELEASE and ARBITRATE_SPLIT, not on ARBITRATE_RELEASE` — an arbitrated release cannot carry a settlement reference; the plain `RELEASE` path is the one that records one. When the escrow was constructed with `requireSettlementRef: true`, a `"split"` without a ref is rejected. |
| `refundRef` | `string` | The refund-side mirror of `settlementRef`: accepted only on `"refund"` (`refundRef is only accepted on ARBITRATE_REFUND, not on …`), non-empty and at most `MAX_SETTLEMENT_REF_LENGTH` (256) characters, recorded verbatim and not verified. When the escrow was constructed with `requireRefundRef: true`, a `"refund"` without one is rejected. |
| `requireVerifiedApprovals` | `boolean` | Gate-only flag, default `false`. When `true`, the threshold is re-counted on signature-verified votes only (`verifiedApprovalCount()` / `verifiedApprovals()`, same expiry semantics as `hasQuorum()`): a short verified count throws `arbitration requires quorum: <verified>/<threshold> verified approvals` and leaves the escrow untouched, and the audit note records the verified signers only. `hasQuorum()` / `approvalCount()` / `approvals()` keep reporting the full count — the flag changes only what the gate requires. A duck-typed quorum without the verified views fails closed under this flag, and a non-boolean value throws before either gate runs. The flag is consumed by the gate and never forwarded to the dispatch. Verified means the signer held the key — signature authenticity, not arbitration fairness. |

Reading rules for `dispatchArbitration`:

- Check order: outcome, note type, escrow/quorum shape, statement
  scope binding, `requireVerifiedApprovals` shape, then the quorum
  gate, then the merged-note length check, then the dispatch itself
  (whose own validation — `expectedSeq`, unknown keys, actor/key
  shape, dedupe, reference/split placement and shape, transition
  legality, RBAC, split sum — runs last). A below-quorum call
  therefore reports the quorum error even when its `split` is also
  malformed, and every rejection leaves state, history, and the
  idempotency-key set untouched.
- `evidence` is deliberately absent from the pick: arbitration
  events take no evidence reference (the dispatch accepts one only on
  `VERIFY_PASS`). Runtime callers that smuggle extra keys past the
  type get the dispatch's own verdicts — an unknown key throws
  `invalid dispatch options: unknown option "<key>"`, and an
  `evidence` key throws `evidence is only accepted on VERIFY_PASS,
  not on …`.
- On success the call returns the new `EscrowState` (`RELEASED` or
  `REFUNDED`) and appends one audit entry whose note records the
  counted voters: `quorum <approvals>/<threshold> [signer, …]` —
  the approvals that actually counted, in approval-time order,
  deduplicated, with expired approvals excluded (the verified subset
  under `requireVerifiedApprovals`). A caller `note` rides in front
  of it as `<note> [quorum …]`; if the merged note exceeds
  `MAX_NOTE_LENGTH` (32,768) the call throws `arbitration note too
  long: …` naming the suffix as the cause, and the escrow is left
  untouched so the caller can shorten the note and retry.
- The gate runs on every call, including retries: a repeated call
  whose `idempotencyKey` was already consumed still has to pass the
  quorum gate before the dispatch dedupe can no-op it, so approvals
  that expired in the meantime fail the retry at the gate. A retry
  that pins a stale `expectedSeq` conflicts loudly instead of
  no-op'ing (see the `expectedSeq` row).
- A reached quorum does not override the state machine: only
  `DISPUTED` has arbitration edges, so calling from any other state
  fails with the usual `invalid transition` error once the gate has
  passed.

Worked example — a 2-of-3 split arbitration with retry-safe
metadata:

```ts
const quorum = createQuorum({
  threshold: 2,
  signers: ["dao-1", "dao-2", "dao-3"],
});
quorum.approve("dao-1");
quorum.approve("dao-2");

// Escrow is DISPUTED with 10630 still locked (1063000 cents):
dispatchArbitration(escrow, quorum, "split", "panel ruling 2026-03-09", {
  split: { creatorCents: 744100, sponsorCents: 318900 },
  settlementRef: "wire-2026-03-09-001",
  idempotencyKey: "arb-2026-03-09-split",
  actor: "dao-arbitrator",
});
// -> "RELEASED"; the ARBITRATE_SPLIT entry carries splitCents
//    { creatorCents: 744100, sponsorCents: 318900 }, the
//    settlementRef, and the note
//    "panel ruling 2026-03-09 [quorum 2/2 [dao-1, dao-2]]".
//    Repeating the same call returns "RELEASED" and appends
//    nothing (consumed idempotencyKey).
```

#### Quorum snapshot types

`QuorumSnapshot` (`src/quorum.ts`, re-exported from the package
entry) is the plain persisted form of a quorum: what
`quorum.snapshot()` produces, what `restoreQuorum(config, snapshot)`
consumes after a restart, what `diffQuorumSnapshots(a, b)` compares,
and what the signed envelope wraps verbatim. It carries the
configuration the approvals were collected under plus the complete
approval audit trail — expired and superseded entries included, with
their original timestamps:

| Field | Type | Semantics |
| --- | --- | --- |
| `v` | `1` | Snapshot format version, the literal `1` — the only version that exists. Restore rejects anything else instead of guessing: a missing `v` reports `unsupported snapshot version undefined (expected 1)`, and the string `"1"` is rejected the same way (`String(v)` in the message, so it reads `version 1`). |
| `threshold` | `number` | Approvals required, as configured. Must be an integer ≥ 1 and no larger than the signer count (`threshold 3 exceeds signer count 2`); a fractional, zero, or string value throws `threshold must be an integer ≥ 1, got …`. On restore it must also equal the restoring config's threshold exactly. |
| `signers` | `string[]` | Signer ids as configured, in config order — export preserves that order. Must be a non-empty array of unique non-empty strings (`signer id duplicated: "…"`). The restore config match compares signer *sets*, so a snapshot whose `signers` are reordered still restores, and the restored quorum re-exports in the config's order. |
| `maxApprovalAgeMs` | `number` (optional) | Approval-expiry window in milliseconds, present only when configured — export omits the key entirely when no window is set, and an explicit `undefined` on restore reads as absent. When present it must be a positive finite number (fractional values are accepted); absent means approvals never expire. On restore it must equal the config's window exactly: absent-vs-set, set-vs-absent, and a different value all throw. |
| `approvals` | `ApprovalLogEntry[]` | The approval audit trail in record order (an empty array is valid). Timestamps must be non-decreasing — equal timestamps are fine, out-of-order entries throw — and an exact duplicate (same signer, same timestamp) is rejected even if its evidence differs, while the same signer at different timestamps is legitimate (re-approval after expiry appends a fresh entry). Counting reads each signer's *latest* entry only; superseded entries stay in the trail without counting, and revoking a signer removes all of its entries, so the snapshot carries no revocation tombstone. |

Each `approvals` entry is an `ApprovalLogEntry` — exactly
`{ signerId, at }` plus two optional fields, exported in that key
order:

| Field | Type | Semantics |
| --- | --- | --- |
| `signerId` | `string` | Who approved. Must be a non-empty string naming a signer from the snapshot's own `signers` list (`approvals[i]: unknown signer "…"`). |
| `at` | `string` | When, a canonical ISO-8601 timestamp: exactly the `new Date(ms).toISOString()` spelling `Date.parse` round-trips, so date-only (`2030-01-01`), no-milliseconds (`…T00:00:00Z`), and offset spellings throw `approvals[i]: at must be canonical ISO-8601, got …`. The original approval time, never the export time — exporting and restoring never refresh an approval's age. |
| `evidence` | `string` (optional) | Caller-supplied reference to the off-chain evidence behind the vote, recorded verbatim and never verified. Present only when `approve()` / `approveSigned()` was called with one. Must be a non-empty string of at most `MAX_EVIDENCE_LENGTH` (32,768) characters; oversized evidence is rejected outright, never truncated. |
| `verified` | `boolean` (optional) | Present — and always `true` — only when the approval was recorded via `approveSigned()` after its Ed25519 signature verified. A present-but-not-`true` value throws `approvals[i]: verified must be true when present`. The flag does **not** survive a plain restore (see the trust rule below); only the signed-envelope restore keeps it. |

Reading rules:

- **Export is detached and complete; configuration is not data.**
  `snapshot()` returns a fresh object on every call — member order
  `v`, `threshold`, `signers`, `maxApprovalAgeMs` (when set),
  `approvals` — and mutating it cannot alter the quorum; restore
  likewise copies, so mutating the input snapshot afterwards cannot
  alter the restored quorum, and a failed restore leaves the input
  untouched and produces no quorum. Member order in the input is
  irrelevant (fields are read by name) and re-export normalizes
  entry key order. The `now` clock, `signerPublicKeys`,
  `statementContext`, and `statementScope` are never written into a
  snapshot: a restored quorum counts on the restoring config's
  clock and verifies new signatures under the restoring config's
  keys, context, and scope. Instance-only replay state is not
  persisted either: revoked-signature tombstones and consumed
  single-use nonces live only in the instance, so a restore forgets
  them — a signature revoked before the snapshot was taken can be
  presented again to the restored quorum and verifies as a fresh
  vote.
- **Restore validation order is fixed.** `restoreQuorum` validates
  the config first — a bad config throws its `quorum: …` error
  before the snapshot is even read — then the snapshot shape, then
  the config match. The shape bar runs: plain-object check (`null`
  and arrays throw `expected a JSON object`), unknown top-level
  field scan (an unknown field is reported as itself, ahead of a
  bad `v`), the `v` gate, the threshold integer check, the signer
  list (array shape, per-entry non-empty string, duplicates, then
  non-empty, then threshold-vs-count), the expiry window, and
  finally the approvals array entry by entry (`approvals[i]` tags:
  object shape, unknown field, signer id, known signer, canonical
  `at`, evidence, `verified`, duplicate pair, record order). Only
  then does the config match run — threshold, signer set, expiry
  window, in that order. Every snapshot problem throws
  `invalid quorum snapshot: …`. One honest seam: the shape bar
  itself checks signer ids only for non-empty and unique; the
  256-character cap reaches a restore through the config validation
  plus the set match (an overlong id in the config fails as the
  config's own error, an overlong id only in the snapshot fails
  the set match), while `diffQuorumSnapshots`, which applies the
  shape bar without a config, accepts such ids structurally.
- **Expiry counts from the original timestamp, inclusively.** With
  `maxApprovalAgeMs` set, a signer's latest entry counts while
  `now - at <= maxApprovalAgeMs`: an approval exactly one window old
  still counts, a strictly older one stops counting (it stays in
  the trail), and a future-dated approval counts (negative age).
  Restoring never refreshes an age, so an approval that had expired
  when the snapshot was taken is still expired after the restore,
  and re-approving appends a fresh entry instead of reviving the
  old one.
- **The plain form is structural validation only, and `verified`
  flags do not survive it.** A hand-built snapshot with internally
  consistent fields — known signers, canonical non-decreasing
  timestamps — restores silently, invented approvals included, and
  an invented approval still counts. But a `verified: true` flag in
  it — recorded by `snapshot()` or forged by hand — is dropped by
  the unsigned restore: the snapshot carries no signature to
  re-verify, so every restored approval enters as an unverified
  claim until a fresh `approveSigned()` re-earns the flag (an
  in-place upgrade that keeps the entry's original timestamp).
  The count is unchanged — verified and unverified approvals count
  identically, so it is the flag, not the vote, that is dropped —
  and a snapshot taken before the restore and one taken after it
  diff as one modified entry per verified approval, so the
  downgrade is visible, not silent. The signed envelope is the
  authenticated form of exactly this snapshot: it wraps the
  snapshot verbatim, checks its own field shape, then verifies the
  MAC in constant time before any snapshot shape parsing (a
  flipped `verified` flag fails as a MAC mismatch, never as a
  snapshot error; a tampered `expiresAt` fails the same way,
  because the MAC covers `{ expiresAt, snapshot }`), checks expiry
  after the MAC (`now <= expiresAt` still restores), and only then
  runs the same shape bar and config match — with the flags kept,
  because the MAC authenticates them. The two forms reject each
  other: a plain restore of an envelope throws
  `unknown field "snapshot"`, a signed restore of a plain snapshot
  throws the envelope's `unknown field "threshold"`.
  `diffQuorumSnapshots` is the comparison form: it applies the same
  shape bar to both sides *minus* the config match (the two
  snapshots may legitimately come from different configurations —
  that is the point of diffing them), compares the signer set so a
  pure reordering is not a change, treats an absent-vs-set expiry
  window as a change, identifies approvals by signer plus timestamp
  (an in-place `verified` upgrade — or the unsigned restore's
  downgrade — is one modification, never an add-plus-remove pair),
  and does not report `v` at all; the full `QuorumSnapshotDiff`
  table is in the "Snapshot diff types" section above.

Worked example: a 2-of-3 quorum under a fixed clock —

```ts
const config = {
  threshold: 2,
  signers: ["dao-2", "dao-1", "dao-3"], // config order is kept
  now: () => Date.parse("2030-01-01T00:00:00.000Z"),
};
const quorum = createQuorum(config);
quorum.approve("dao-1", "review-notes#1");
quorum.approve("dao-2");
quorum.snapshot();
// { v: 1, threshold: 2, signers: ["dao-2", "dao-1", "dao-3"],
//   approvals: [
//     { signerId: "dao-1", at: "2030-01-01T00:00:00.000Z",
//       evidence: "review-notes#1" },
//     { signerId: "dao-2", at: "2030-01-01T00:00:00.000Z" } ] }
// No maxApprovalAgeMs key: no window was configured.

const restored = restoreQuorum(config, JSON.parse(text));
restored.hasQuorum(); // true; re-export deep-equals the snapshot
// Restoring the same text under threshold: 3 throws
// `invalid quorum snapshot: threshold 2 does not match config
// threshold 3` — the approvals were collected under a different
// counting rule.
```

- `transition(state, event)` is a pure function; invalid transitions throw.
- `Escrow` wraps it with an append-only history (the case study's "immutable
  operational audit log"): every dispatch records seq, event, from → to,
  timestamp, and an optional note. Notes are capped at `MAX_NOTE_LENGTH`
  (32,768 characters, exported from the package entry): `dispatch()` and
  the snapshot/history parsers both reject longer notes, so an unbounded
  note can never inflate the append-only log or a persisted snapshot.
  Evidence references are capped the same way at `MAX_EVIDENCE_LENGTH`
  (32,768 characters, exported from the package entry): `dispatch()`
  and the snapshot/history parsers both reject longer references
  outright, never truncating them, so an oversized reference can never
  inflate the log or a persisted snapshot. Actor names are capped the
  same way at `MAX_ACTOR_LENGTH` (256 characters, exported from the
  package entry): `dispatch()` and the snapshot/history parsers both
  reject longer actors outright, never truncating them, so an
  oversized actor can never inflate the log or a persisted snapshot
  (`rolePolicy` names carry no cap — a policy is configuration, not
  audit data, and a name longer than the cap can never match a legal
  dispatch anyway; see `MAX_ACTOR_LENGTH` in `src/stateMachine.ts`).
  Escrow ids are capped the same way at `MAX_ESCROW_ID_LENGTH`
  (256 characters, exported from the package entry): the constructor
  and the snapshot/history parsers (including `Escrow.fromHistory`)
  all reject longer ids outright, never truncating them — an id is
  identity, and truncation would change which escrow a log belongs
  to — so an oversized id can never inflate the log, a snapshot, an
  NDJSON export, a settlement report, or a webhook payload.
  Each entry is also **hash-chained**:
  `prevHash` links to the previous entry's `hash` (genesis links to the
  `"GENESIS"` constant) and `hash` is SHA-256 over the canonical entry
  serialization, so a rewritten entry in a persisted JSON snapshot is
  detectable — `verifyHistoryChain(history)` returns `false`, and
  `Escrow.fromJSON()` rejects a broken chain — naming the first entry
  whose link or hash fails (`invalid snapshot: history[N]: history
  hash chain is broken (…) at entry seq <n>`, so a long audit log
  points at the tampered entry; NDJSON import retags that entry to
  its physical line number) — and `buildSettlementReport()`
  verifies the chain before producing any accounting (legacy hashless
  snapshots are still accepted and chained on rehydration; mixed
  chained/hashless snapshots are rejected, naming their first
  off-pattern entry the same way). A malformed history is not a
  verdict either way: `verifyHistoryChain` throws
  `invalid history: history must be an array` for a non-array history
  and `invalid history: entry[N]: entry must be an object` for a
  non-object entry (an array entry included), the same words
  `parseEscrowHistory` uses — only a well-shaped history gets a
  true/false verdict. By default the chain is unkeyed tamper *evidence*, not a
  MAC — see [SECURITY.md](SECURITY.md) for the honest limits. An optional
  keyed mode upgrades it to a real MAC: construct the escrow with
  `new Escrow(id, { auditKey })` and every link becomes HMAC-SHA256 under
  that key, so a full-log rewrite with recomputed hashes is detected
  without the key. Verification is fail-closed across modes (a keyed
  chain needs its key via `verifyHistoryChain(history, key)` /
  `Escrow.fromJSON(snapshot, { auditKey })`; an unkeyed chain rejects a
  supplied key), and the key is never written into snapshots. The CLI
  demo (`npm run demo`) walks the keyed mode end to end on a branch
  escrow: the correct key verifies the HMAC-chained history, a wrong
  key and no key both fail closed, and a detached copy with a rewritten
  middle entry fails even under the correct key. The demo's key is a
  fixed printed placeholder, not a real secret — key management stays
  the caller's problem, exactly as in a real deployment.
  Snapshots are versioned envelopes: `toJSON()` always writes
  `v: SNAPSHOT_VERSION` (currently `1`; the constant is exported from
  the package entry) as the snapshot's first field, ahead of `id`,
  `state`, and `history`. `Escrow.fromJSON()` accepts a snapshot with
  no `v` at all as a legacy pre-versioning snapshot, and re-exporting
  the restored escrow upgrades it to `v: 1`. A present `v` that is not
  exactly the number `1` — a future `2`, `0`, the string `"1"`, or
  `null` — is rejected with `invalid snapshot: unsupported snapshot
  version <value>`. The version gate runs before the unknown-field,
  structural, and hash-chain checks, so a snapshot written by an
  unknown future format reports its version problem instead of a
  misleading corruption error; `diffEscrowSnapshots` applies the same
  gate to both sides (tagged `invalid snapshot diff`). That is what
  keeps a future format evolution distinguishable from tampering.
  `FUND` accepts an optional `amount`
  argument — it is validated as a finite non-negative number at the dispatch
  boundary (anything else throws) and recorded on the audit entry; passing an
  amount with any other event throws, except `PARTIAL_RELEASE` and
  `PARTIAL_REFUND` (below).
  `FUND` from `CREATED` is the initial deposit; `FUND` from `FUNDED` is a
  self-loop that adds a top-up to the locked total — real escrows often need
  extra collateral, and the locked total is always the sum of every `FUND`
  entry's amount minus every `PARTIAL_RELEASE` and `PARTIAL_REFUND`
  entry's amount (see `depositAmountFromHistory` /
  `releasedAmountFromHistory` / `refundedAmountFromHistory` /
  `lockedBalanceFromHistory`).
- `PARTIAL_RELEASE` pays out one tranche while the escrow stays `FUNDED` —
  milestone-based staged payouts, one tranche per completed milestone. It is
  legal from `FUNDED` (self-loop) and from `MILESTONE_SUBMITTED` (back to
  `FUNDED`, re-opening the milestone for the remaining tranches). The amount
  is mandatory: it must be greater than zero, no larger than the still-locked
  balance (FUND total minus released and refunded totals), and is rounded to cents like
  every other amount; zero, negative, non-finite, missing, or over-balance
  amounts throw with no history residue and consume no idempotency key.
  Releasing exactly the remaining balance is legal and still records
  `PARTIAL_RELEASE` — it is not silently rewritten as a full `RELEASE`,
  which still requires `VERIFY_PASS` first. `releasedAmountFromHistory`
  reads the paid-out tranche total back out of the audit history (0 when
  nothing was released; it throws when a `PARTIAL_RELEASE` entry carries no
  amount), so reports and webhook payloads can read the still-locked
  balance straight from `lockedBalanceFromHistory` — deposit minus
  released and refunded while the escrow is open, 0 once a terminal settlement
  event (RELEASE, arbitrated release/refund/split, or EXPIRE) has
  landed. A plain subtraction would overstate the balance after a
  full release, because the terminal leg is never counted in the
  released total; the `maxDeposit` cap is judged on that net locked
  balance.
- `PARTIAL_REFUND` returns one tranche to the sponsor while the escrow
  stays `FUNDED` — the refund-side mirror of `PARTIAL_RELEASE` for
  partial delivery (part of the scope is cancelled, the rest stays
  locked). It is legal only from `FUNDED` (self-loop). The amount is
  mandatory, greater than zero, and no larger than the still-locked
  balance (FUND total minus released total minus refunded total);
  refunding exactly the remaining balance is legal and still records
  `PARTIAL_REFUND`, not a terminal refund. An optional `refundRef` in
  `opts` names the external refund transfer, and the
  `requireRefundRef` gate covers this event too.
  `refundedAmountFromHistory` reads the returned tranche total back
  out of the audit history. Terminal settlement reports net prior
  refund tranches on every branch (release, refund/expiry, arbitrated
  split, partially-released slice), so money already returned is
  never released or refunded twice, and the chargeback ledger caps
  cumulative principal at the net funded total (funded minus
  refunded). `settlePartialRefund` / `settlePartialRefundCents`
  settle one tranche's fee treatment: `feePolicy: "refund-fee"`
  (default) waives the platform fee slice back to the sponsor,
  `"retain-fee"` keeps it; either way `sponsorNet + feeRetained`
  reconciles to the tranche exactly. This is single-process
  accounting: dispatch records the refund, it does not move money.
- `RELEASE` accepts an optional `settlementRef` in `opts` — a chain
  transaction hash, bank transfer reference, or payout batch id —
  recorded verbatim on the RELEASE audit entry so finance ops can
  reconcile the release against the ledger without a second lookup.
  It is accepted only on RELEASE (any other event throws), must be a
  non-empty string no longer than `MAX_SETTLEMENT_REF_LENGTH` (256
  characters, exported from the package entry), and is rejected
  outright when oversized, never truncated. A RELEASE without a ref
  stays legal; no uniqueness is enforced, so one ref may settle
  several escrows (one payout batch, one bank transfer), mirroring
  the dataquest lifecycle's `payoutRef`. The ref is covered by the
  hash chain — rewriting it in a persisted snapshot breaks
  `verifyHistoryChain` — and survives `toJSON()`/`fromJSON()`,
  `fromHistory()`, and NDJSON round-trips.
  `escrowsBySettlementRef(escrows, ref)` lists every escrow whose
  RELEASE entry carries that exact ref (case-sensitive), and
  `escrowsByFilters()` gains the same `settlementRef` axis.
- `allowedEvents(state)` lists valid next events for UI gating.
- `isTerminal(state)` is a standalone pure function for the same question
  without an instance — batch screening and transition-table checks can
  ask whether a state is terminal (`RELEASED`, `REFUNDED`, `EXPIRED`)
  without constructing an escrow. Unknown states fail closed (throw),
  so a typo can never read as "not terminal". `Escrow.isTerminal`
  delegates to it, so the getter and the function can never drift apart.
- `transitionTableJson()` exports the whole transition table as canonical
  JSON; `test/__snapshots__/transitionTable.snapshot.json` is the committed
  snapshot (`test/transitionSnapshot.test.ts` fails if the table ever
  changes without regenerating it).
- Retry safety: `dispatch` accepts a fourth argument `opts` with an optional
  `idempotencyKey` (non-empty string, no longer than
  `MAX_IDEMPOTENCY_KEY_LENGTH` — 256 characters, exported from the package
  entry). A dispatch whose key was already seen with the *same* fingerprint
  is a no-op — it returns the *current* state and appends nothing to the
  audit history, so a retried `FUND` can never double-count the deposit.
  The fingerprint binds the key to the dispatch it first executed: `event`
  plus `actor`, `amount` (rounded to cents the way `dispatch` records it),
  `settlementRef`, `refundRef`, `splitCents`, and `evidence`; `at`,
  `expectedSeq`, and `note` are deliberately excluded, so a legitimate retry
  may carry a fresh timestamp or annotation. A dispatch under a seen key
  with a *different* fingerprint throws
  `dispatch conflict: idempotency key "<key>" was already used for <event>,
  got <event>` and leaves state, history, and the key untouched — a `$200`
  release can no longer hide behind a `$100` key. The conflict is checked
  after the `expectedSeq` guard and before transition and RBAC checks, so a
  stale sequence still reports itself first.
  An oversized key is rejected outright at `dispatch`, at constructor
  seeding (`idempotencyKeys`), and on snapshot restore — never truncated,
  because truncation would change which deliveries the key dedupes, and a
  rejected dispatch consumes no key.
  Keys are recorded only after a *successful* dispatch (a
  failed dispatch leaves the key unused, so the caller can retry with
  corrected input), and ARE part of `toJSON()`/`fromJSON()` snapshots: the
  consumed set rides along as `idempotencyKeys` (written only when
  non-empty, so a keyless snapshot keeps its legacy shape) with the
  per-key binding as `idempotencyKeyFingerprints`, and a restored
  escrow still treats an already-consumed key as a duplicate — replays stay
  exactly-once across restarts as long as snapshots are persisted through
  `toJSON()`. A key with no fingerprint — seeded through the constructor,
  or restored from a snapshot written before fingerprints existed — keeps
  the old any-event no-op: the binding is recorded where the dispatch
  happened, never invented afterwards. `diffEscrowSnapshots` reports a
  binding change as `idempotencyKeyFingerprintsChanged`, even when the key
  set is identical. This is per-escrow retry protection, not a distributed
  idempotency store: two processes restoring the same snapshot
  independently can each execute the same key once.
  Unknown `opts` keys fail closed: `dispatch` throws
  `invalid dispatch options: unknown option "<key>"` before any field is
  read, so a typo'd `idempotencykey` is reported instead of silently
  dropping the dedupe, and a typo'd `actorr` instead of silently dropping
  the audit attribution. The check runs after the `expectedSeq` guard
  (which stays first of all) and before the actor shape validation and
  the dedupe; the seven known keys are `actor`, `idempotencyKey`,
  `evidence`, `settlementRef`, `refundRef`, `at`, and `expectedSeq`.
- Injectable audit timestamps: `dispatch` opts also accept `at`
  (`Date | string`) to pin the audit entry's timestamp — for deterministic
  dispatch tests and replay (quorum approvals and webhook payloads already
  had injectable clocks; the audit clock did not). A `Date` is normalized
  via `toISOString()`; a string must already be canonical ISO-8601 (the
  same rule snapshot validation enforces) and must not be earlier than the
  previous entry's `at`. Invalid or backwards values throw before anything
  is appended, and a rejected dispatch consumes no idempotency key. When
  omitted, the wall clock is used as before. The injected value is covered
  by the entry's hash chain like every other field.
- Deposit caps: `new Escrow(id, { maxDeposit })` caps the total locked
  deposit at a finite non-negative number (risk control / contract limits).
  A `FUND` whose amount would push the locked total — the sum of every
  `FUND` entry's amount minus every `PARTIAL_RELEASE` entry's amount, the
  net locked balance — above the cap throws a `deposit cap exceeded`
  error *after* transition and amount validation and appends nothing, so a
  failed FUND leaves no audit residue. A partial release frees locked room
  again: after releasing, a top-up up to the freed amount is legal.
  `FUND` dispatches without an amount
  carry no money and are never capped. The cap IS part of
  `toJSON()`/`fromJSON()` snapshots (`maxDeposit`, written only when
  a cap is set, so a cap-free snapshot keeps its legacy shape), so a
  restored escrow keeps enforcing it — a legacy snapshot without the
  field restores uncapped — and an explicit
  `Escrow.fromJSON(snapshot, { maxDeposit })` overrides the
  snapshot's cap entirely. The audit key is the deliberate exception:
  it is never written into a snapshot.
- State visit budgets (opt-in): `new Escrow(id, { maxVisitsByState })`
  caps how many times the escrow may *enter* each listed state — the
  state-level answer to the milestone loop the transition table
  otherwise leaves unbounded (`FUNDED → SUBMIT_MILESTONE →
  MILESTONE_SUBMITTED → PARTIAL_RELEASE → FUNDED` re-opens the
  milestone for the remaining tranches). A visit counts as 1 for the
  escrow's initial state plus 1 per history entry landing in that
  state, so the count is derived from the append-only history and
  survives `toJSON()`/`fromJSON()` round-trips without resetting
  (the used count is never stored separately, so it cannot drift from
  the audit log). A dispatch whose target state already used its
  budget throws `state visit budget exhausted: …` after the
  transition, RBAC, and amount / deposit-cap checks and appends
  nothing, so a failed dispatch leaves no audit residue and does not
  consume an idempotency key. States absent from the map are
  unlimited, and omitting the map disables the check entirely. Each
  budget must be a positive integer (0 is a construction error: the
  initial visit already spent it). The budget IS part of
  `toJSON()`/`fromJSON()` snapshots (`maxVisitsByState`, written only
  when non-empty), and an explicit
  `Escrow.fromJSON(snapshot, { maxVisitsByState })` overrides it
  entirely; a bare history carries no budget, so
  `Escrow.fromHistory(id, history, { maxVisitsByState })` is the way
  to re-attach it there. Read the count any time with
  `escrow.visitCount(state)` (unknown states throw), and the
  remaining entries with `escrow.remainingVisits(state)` — the same
  count subtracted from the budget, clamped at 0, `Infinity` for an
  unbudgeted state, and the same unknown-state throw. A 0 remaining
  means the next dispatch into that state is rejected, and the
  `state visit budget exhausted: …` error names the same used and
  budget numbers. Honest limit:
  the budget caps re-entry into a state, not total history length,
  and a budget of 1 on `CREATED` does not block the first `FUND`
  (no edge re-enters `CREATED`).
- Event-level RBAC (opt-in): `new Escrow(id, { rolePolicy })` maps events
  to the actor names allowed to dispatch them, e.g.
  `{ RELEASE: ["treasury"], ARBITRATE_RELEASE: ["dao-arbitrator"] }`.
  `dispatch` then requires `opts.actor` (a non-empty string of at most
  `MAX_ACTOR_LENGTH` (256) characters, recorded on
  the audit entry and covered by its hash chain) to exactly match the
  allowlist for gated events — a missing or non-allowlisted actor throws
  `actor not authorized for …` after the transition-legality check and
  before anything is appended, and does not consume an idempotency key,
  so a retry with an authorized actor and the same key succeeds. Events
  the policy does not list are unrestricted, and an escrow with no policy
  behaves exactly as before. Invalid policies (unknown event, non-array
  value, empty array, empty/non-string actor name) throw
  `invalid option: rolePolicy …` at construction. Like the deposit
  cap and the evidence gate, the policy IS part of `toJSON()`/`fromJSON()` snapshots
  (`rolePolicy`, only when non-empty; a tampered policy in a stored
  snapshot is rejected), and an explicit
  `Escrow.fromJSON(snapshot, { rolePolicy })` overrides the snapshot's
  policy entirely. Honest limit: this is a *caller-supplied allowlist*,
  not identity authentication — the caller asserts the actor string and
  nothing verifies who the caller is (see SECURITY.md). The bundled demo's
  closing segment drives this end to end (`npm run demo`, event-level RBAC:
  wrong-actor and actor-less dispatches rejected, allowlisted actors advance,
  uncovered events and policy-free escrows unrestricted).
- Audit attribution (opt-in): `new Escrow(id, { requireActor: true })`
  makes every `dispatch` without an `actor` throw
  `actor required: dispatch must carry a non-empty actor when requireActor is enabled`.
  The gate runs after the transition-legality, RBAC, and deposit-cap checks
  and before anything is appended, so a rejected dispatch leaves no history
  residue and does not consume an idempotency key — a retry with an actor
  and the same key still executes. It complements `rolePolicy`: a policy
  only constrains the events it lists, while `requireActor` constrains all
  of them (a listed event without an actor still reports the RBAC error
  first, since that check runs earlier). Non-boolean values throw
  `invalid option: requireActor …` at construction. Like the deposit
  cap and the evidence gate, the switch IS part of `toJSON()`/`fromJSON()`
  snapshots (`requireActor`, only when true; a tampered gate in a stored
  snapshot is rejected), and an explicit
  `Escrow.fromJSON(snapshot, { requireActor: false })` overrides it. A
  legacy snapshot without the field restores with the gate off, so a
  restored escrow keeps enforcing attribution instead of silently
  dropping it. A bare history carries no gate, so
  `Escrow.fromHistory(id, history, { requireActor: true })` is still the
  way to re-attach it there. Honest limit:
  requiring an actor cannot verify who the actor really is — it only
  guarantees the audit trail names one (see SECURITY.md).
- Settlement reference (opt-in): `new Escrow(id, { requireSettlementRef: true })`
  makes `dispatch("RELEASE")` without a `settlementRef` throw
  `settlement reference required: RELEASE must carry a non-empty settlementRef when requireSettlementRef is enabled`.
  The gate runs after the transition-legality, RBAC, and deposit-cap checks
  (after the `requireActor` gate) and before anything is appended, so a
  rejected dispatch leaves no history residue and does not consume an
  idempotency key — a retry with a reference and the same key still
  executes. It only constrains RELEASE; other events are unaffected, and
  the default (gate off) keeps a reference-free RELEASE legal. Non-boolean
  values throw `invalid option: requireSettlementRef …` at construction.
  Like `requireActor`, the switch IS part of `toJSON()`/`fromJSON()`
  snapshots (`requireSettlementRef`, only when true; a tampered gate in a
  stored snapshot is rejected), and an explicit
  `Escrow.fromJSON(snapshot, { requireSettlementRef: false })` overrides it.
  A legacy snapshot without the field restores with the gate off, so a
  restored escrow keeps enforcing the reference instead of silently
  dropping it. A bare history carries no gate, so
  `Escrow.fromHistory(id, history, { requireSettlementRef: true })` is still
  the way to re-attach it there.
  Honest limit: requiring a reference cannot verify the external settlement
  happened — it only guarantees the audit trail says which transfer it was
  (see SECURITY.md).
- Refund reference (opt-in): `new Escrow(id, { requireRefundRef: true })`
  makes `dispatch("ARBITRATE_REFUND")` without a `refundRef` throw
  `refund reference required: ARBITRATE_REFUND must carry a non-empty refundRef when requireRefundRef is enabled`.
  The gate runs after the transition-legality, RBAC, and deposit-cap checks
  (after the `requireActor` and `requireSettlementRef` gates) and before
  anything is appended, so a rejected dispatch leaves no history residue
  and does not consume an idempotency key — a retry with a reference and
  the same key still executes. It only constrains ARBITRATE_REFUND; other
  events are unaffected, and the default (gate off) keeps a reference-free
  ARBITRATE_REFUND legal. Non-boolean values throw
  `invalid option: requireRefundRef …` at construction. Like
  `requireSettlementRef`, the switch IS part of `toJSON()`/`fromJSON()`
  snapshots (`requireRefundRef`, only when true; a tampered gate in a
  stored snapshot is rejected), and an explicit
  `Escrow.fromJSON(snapshot, { requireRefundRef: false })` overrides it.
  A legacy snapshot without the field restores with the gate off, so a
  restored escrow keeps enforcing the reference instead of silently
  dropping it. A bare history carries no gate, so
  `Escrow.fromHistory(id, history, { requireRefundRef: true })` is still
  the way to re-attach it there.
  Honest limit: requiring a reference cannot verify the external refund
  happened — it only guarantees the audit trail says which transfer it was
  (see SECURITY.md). The CLI demo (`npm run demo`) walks both gates end to
  end on branch escrows: a reference-free RELEASE on a
  `requireSettlementRef: true` escrow is refused with state and history
  untouched, the same dispatch carrying a settlement reference is accepted
  and recorded verbatim, a snapshot restore keeps refusing the
  reference-free RELEASE and then releases with the reference, and a
  default escrow (flag off) keeps the pre-gate behavior; the refund side
  mirrors all four shapes for ARBITRATE_REFUND under
  `requireRefundRef: true`. The demo's references are fixed strings, not
  verified transfers — the gates only guarantee the audit trail names the
  external transfer or refund.
- Optimistic concurrency (opt-in): `dispatch` opts accept `expectedSeq`
  — the history length (the last entry's `seq`; `0` for an empty
  history) the caller based its decision on. When set, the guard runs
  before every other dispatch check (option validation, the
  idempotency dedupe, transition legality, RBAC, amount/cap): a
  mismatch throws
  `dispatch conflict: expected seq <n> but escrow is at seq <m>` and
  changes nothing — no state move, no history entry, no idempotency
  key consumed, no listener notified — so two writers racing off the
  same snapshot cannot both advance the escrow, and the loser can
  re-read and retry with the fresh seq. A non-integer or negative
  value throws `invalid dispatch options: …`. Honest limit: this is a
  single-process optimistic lock only; two processes that each
  restored the same snapshot can still race, and cross-process writers
  need compare-and-swap in the durable store itself.
- Deadlines (advisory): `escrow.setDeadline(date)` attaches a deadline
  (stored as canonical ISO-8601; unparseable input throws), and
  `new Escrow(id, { deadline })` attaches the same deadline at
  construction (same validation, so a bad deadline fails the
  constructor) — which also lets `Escrow.fromHistory(id, history,
  { deadline })` carry a deadline into a history-only rebuild, where
  the bare log itself holds none; on `fromJSON`, an explicit
  `opts.deadline` overrides the snapshot's deadline, mirroring the
  `rolePolicy` override rule, and omitting it restores the snapshot's
  deadline as before.
  `getDeadline()`/`clearDeadline()` read and remove it. The deadline is
  *advisory*: nothing auto-expires — a watchdog (or a human) reads
  `isOverdue(escrow)` and dispatches `EXPIRE` explicitly, so expiry stays
  auditable in the append-only history. `isOverdue()` returns false with
  no deadline and for terminal states (a settled escrow is never
  "overdue"). It fails fast on bad input instead: a non-`Escrow`
  argument throws `invalid isOverdue: escrow must be an Escrow, got …`
  and an invalid `now` throws `invalid now: expected a valid Date`, so a
  watchdog never mistakes a malformed call for "not overdue".
  `expiredEscrows(escrows)` filters a batch down to the
  overdue non-terminal ones in one line — it never mutates or dispatches.
  `expireOverdueEscrows(escrows)` goes one step further and performs the
  explicit `EXPIRE` dispatch per overdue escrow, returning per-escrow
  `{ escrow, expired, error?, entry?, unexpirable? }` outcomes — a successful outcome
  also carries `entry`, a frozen detached copy of the appended EXPIRE
  audit entry, so an expiry operations report can cite it without
  re-reading `escrow.history`; failed outcomes leave it absent. The executor exists because of a
  real trap: `DISPUTED` escrows have no `EXPIRE` edge in
  the transition table, so a naive hand-written loop aborts the whole
  batch on the first such escrow — the executor instead classifies them
  `{ expired: false, unexpirable: true }` (no error, no dispatch attempted,
  escrow untouched) and keeps going. The two outcomes are distinct on
  purpose: `error` means the expiry was attempted and failed (a backdated
  `now`, or a `rolePolicy` that does not admit `system`); `unexpirable`
  means the escrow can never expire from its current state and belongs in
  arbitration, not in a retry queue. `stuckEscrows(escrows)` lists exactly
  that unexpirable subset of an overdue batch — `stuckEscrows` plus the
  expirable overdue escrows partitions `expiredEscrows` with no overlap
  and no gap. Failed escrows are left untouched.
  The executor pins the screening `now` as the `at` of every `EXPIRE`
  entry it appends (`dispatch("EXPIRE", …, { actor: "system", at: now })`),
  so a fixed screening instant produces identical audit entries across the batch
  and across replays — the wall clock never leaks in. Pass `opts.at`
  (`{ at }`, a `Date` or a canonical ISO-8601 string) to stamp the
  entries with a different known instant instead — screening at `now`,
  auditing at `at` — for deterministic replay or backfilling history;
  a malformed pin throws `invalid at: …` fail-fast before any escrow
  is touched, and a dry run only validates it. The `system`
  attribution also means the executor passes an escrow's opt-in
  `requireActor` gate, and a `rolePolicy` that lists `EXPIRE` must
  include `system` for the watchdog to get through (otherwise the
  refusal reports `"system" is not in [...]`, per escrow, batch
  continues). (Consequence:
  `now` must not predate an escrow's last history entry; a backdated
  `now` lands as a per-escrow `{expired: false, error}` and the batch
  continues.)
  For a safe rehearsal before expiring a batch, pass
  `{ dryRun: true }`: `expireOverdueEscrows(escrows, now, { dryRun:
  true })` screens the same set in the same order but dispatches
  nothing — no state change, no history append, no subscription
  notification — and each result carries `wouldExpire` (true exactly
  when the live run would have expired that escrow) and, when false,
  either the same-wording `error` the live run would have reported
  (backdated `now`, or a `rolePolicy` that does not admit `system`) or
  `unexpirable: true` when the escrow's state has no `EXPIRE` edge —
  the live run classifies those the same way, with no error; `expired`
  is false throughout and `entry` is never present. A dry run leaves
  no residue, so the same batch can immediately be expired for real.
  Illegal options throw fail-fast,
  and so does an invalid `now` (not a `Date`, or an invalid `Date`):
  it throws `invalid now: expected a valid Date` before any escrow
  is screened, instead of screening nothing and failing later on a
  bare `RangeError`. The full options contract — the
  `ExpireOverdueEscrowsOptions` field table, the validation order,
  and the dry-run prediction rules — is tabled under
  [Watchdog expiry types](#watchdog-expiry-types) below.
  The scheduler companion is `nextEscrowDeadline(escrows, now?)`: it
  returns the non-terminal escrow whose deadline comes first, as
  `{ escrow, deadline }` (canonical ISO), or `undefined` when none
  qualifies — terminal escrows are settled, overdue ones belong to
  `expiredEscrows`, deadline-less ones have nothing to schedule, and a
  deadline exactly at `now` is due, not upcoming; ties keep batch
  order. It is pure (no mutation, no dispatch): a caller arms one
  timer for the returned deadline and, when it fires, re-screens with
  `expiredEscrows` and expires via `expireOverdueEscrows`, so a
  deadline that moved or an escrow that settled in between cannot
  expire something that should no longer expire. The return shape —
  the `NextEscrowDeadline` field table, the four exclusions, and the
  validation order — is tabled under
  [Next deadline types](#next-deadline-types) below.
  The warn-before-it-is-too-late companion is
  `escrowsApproachingDeadline(escrows, withinMs, now?)`: it returns the
  non-terminal escrows whose deadline falls inside the half-open window
  `(now, now + withinMs]` — a deadline exactly at `now` is due, not
  upcoming, and belongs to `expiredEscrows`, so the two helpers never
  double-report the same escrow, while a deadline exactly at
  `now + withinMs` is included. It is pure (no mutation, no dispatch):
  a caller takes the returned list, nudges the parties, and when a
  deadline actually passes still expires via `expireOverdueEscrows`.
  An invalid `withinMs` (negative, non-finite, non-number) or an
  invalid `now` throws fail-fast instead of silently returning an
  empty list.
  The plain listing companions are `escrowsByState(escrows, state)`,
  `escrowsByActor(escrows, actor)`, `escrowsByEvent(escrows, event)`, and
  `escrowsBySettlementRef(escrows, settlementRef)`:
  the first returns every escrow currently in the given state (terminal
  states included), the second every escrow whose audit history carries
  at least one entry by that actor (note-only, actor-less entries never
  match), the third every escrow whose audit history carries at
  least one entry for that event (a terminal escrow still answers
  whether it was ever disputed), and the fourth every escrow whose
  RELEASE entry carries that exact settlement reference (an escrow
  released without a ref never matches; one ref may settle several
  escrows). All four are pure, return the same
  escrow objects in input order, and fail fast on an unknown state,
  an empty/non-string actor, an unknown event, or an empty/non-string
  ref instead of silently returning an empty list. The four selectors above each filter on
  one axis. `escrowsByFilters()` combines them: give any subset of
  `state`, `actor`, `event`, `settlementRef`, and `overdue`, and it returns the escrows
  matching every condition given, in input order, in a single pass
  over the batch — the patrol query "escrows alice touched that are
  currently DISPUTED after a dispute" without chaining filters and
  intersecting the results. The `settlementRef` axis follows
  `escrowsBySettlementRef`'s rule (only a RELEASE entry carrying that
  exact ref counts). The `overdue` axis follows `isOverdue`'s
  rule (past deadline, non-terminal, boundary `now >= deadline`
  inclusive); `false` selects the complement, and omitting it leaves
  the deadline out of the match. Its screening instant is the
  optional third argument `now` (default: the real clock). Each
  condition uses its single-axis selector's rule and validation, an
  empty condition object returns every escrow, and a typo in any axis
  throws instead of returning [] — including a typo in a filter key
  itself: an unknown key such as `states`
  throws `invalid escrowsByFilters: unknown filter "states"` instead
  of being silently ignored and returning the unfiltered batch, and
  a non-object filters argument throws a configuration error. (One honest
  limit: a DISPUTE always moves an escrow out of FUNDED, so "FUNDED
  and ever disputed" is empty by construction — the transition table
  has no edge back.)

### Querying escrows by combined filters

`escrowsByFilters(escrows, filters, now?)` is the query surface an
operations patrol runs against a batch of escrows: give any subset
of the five axes and it returns the escrows matching **every**
condition given — one AND intersection in a single pass, in input
order, holding the same live escrow objects so the caller can act
on a result directly. Sequential narrowing through the single-axis
selectors lands on the same set; the combined call exists so the
intersection, its validation, and its boundary rules have one
shared definition instead of being re-derived per patrol.

| Axis | Type | Matches when | Same rule as |
| --- | --- | --- | --- |
| `state` | `EscrowState` | the escrow is currently in that state (terminal states included) | `escrowsByState` |
| `actor` | `string` | at least one audit entry carries that actor (actor-less entries never match) | `escrowsByActor` |
| `event` | `EscrowEvent` | at least one audit entry carries that event (a terminal escrow still answers "was it ever disputed") | `escrowsByEvent` |
| `settlementRef` | `string` | a `RELEASE` entry carries that exact ref — the same string on a refund (`refundRef`) or an `ARBITRATE_SPLIT` entry does not match | `escrowsBySettlementRef` |
| `overdue` | `boolean` | `true`: past deadline and non-terminal, boundary inclusive (`now >= deadline`); `false`: the complement (no deadline, terminal, or deadline still ahead); omitted: deadline not consulted | `isOverdue` / `expiredEscrows` |

Reading rules:

- Every axis is optional; `{}` returns the whole batch (a fresh
  array holding the same objects — mutating the result never
  reaches the caller's batch).
- Each axis keeps its single-axis selector's validation: an unknown
  state or event, an empty or non-string `actor`/`settlementRef`, a
  non-boolean `overdue`, an unknown filter key (`states`), or a
  non-object `filters` argument all throw a named
  `invalid escrowsByFilters: ...` error instead of silently
  returning an empty or unfiltered list. The batch is validated
  first, so a non-`Escrow` entry fails fast even under `{}`.
- The `overdue` axis is judged against the optional third argument
  `now` (default: the real clock); an invalid `now` throws
  fail-fast when the axis is present and is inert without it.
- Two combinations are empty by construction and reported as such:
  "FUNDED and ever disputed" (no edge returns to FUNDED), and
  `settlementRef` with `overdue: true` (a ref needs a RELEASE,
  RELEASE is terminal, terminal escrows are never overdue).
- The call is pure: it reads states and histories, never dispatches
  or mutates.

Worked example — the morning patrol: every escrow alice touched
that is past its deadline and still unsettled, then expire them
through the returned live objects:

```ts
const patrol = escrowsByFilters(allEscrows, { actor: "alice", overdue: true }, now);
// alice's current escrows and her settled (terminal) ones stay out;
// bob's overdue escrow stays out. Each result is the batch's own
// escrow object, so the patrol acts on it in place:
for (const escrow of patrol) escrow.dispatch("EXPIRE");
```

The same batch answers the reconciliation question in one call —
escrows released under one wire, still exactly as settled:
`escrowsByFilters(allEscrows, { state: "RELEASED", event: "RELEASE", settlementRef: "wire-1", overdue: false })`.
  The deadline rides along in `toJSON()`/`fromJSON()` snapshots (a
  tampered or non-canonical deadline is rejected by snapshot validation).
  A distinct screening is `staleEscrows(escrows, maxAgeByState, now?)`:
  where the deadline helpers ask "past an *absolute* deadline", it asks
  "stuck in the *current state* too long" — dwell is measured from the
  last history entry's `at`, against a per-state millisecond budget,
  and an escrow is stale only when dwell is *strictly* past its state's
  budget (terminal states never qualify, states with no budget are
  ignored, and an escrow with no history has no measurable dwell). A
  FUNDED escrow whose milestone nobody submits for 30 days is picked
  up here even when its deadline is months away. It is a pure filter;
  its executor companion is `actOnStaleEscrows(escrows, action,
  maxAgeByState, now?, opts?)`, which runs a caller-supplied action for each
  stale escrow and returns per-escrow `{ escrow, acted, error?, entry? }`
  outcomes, isolating failures so one unactionable escrow never
  aborts the batch. The action receives a second argument,
  `{ at }` — the pinned audit timestamp for the run (`opts.at` when
  given, otherwise the screening `now`) — so a dispatch-style action
  can stamp its entries with the run's pinned instant
  (`dispatch(…, { at: context.at })`) instead of the wall clock; a
  notify-only action ignores it. Pass `{ dryRun: true }` to rehearse instead: the
  executor screens the same stale set, in the same order, but calls
  the action for none of them, returning `{ escrow, acted: false,
  wouldAct: true }` per selected escrow — `wouldAct` answers only
  "selected", never "would succeed", because an arbitrary
  caller-supplied action can still be illegal from the escrow's
  state. A successful outcome also carries `entry`, a
  frozen detached copy of the audit entry the action appended, when
  the action appended one (a notify-only action leaves it absent;
  failed actions leave it absent too). There is deliberately *no default* action: expiry
  is the single obvious action for an overdue escrow, but a stale
  escrow's right disposition — notify the parties, escalate to
  arbitration, or expire it — is a state-dependent caller decision,
  so the action is a required argument.

  The stale-action types (`src/stateMachine.ts`, re-exported from the
  package entry) are the callback contract of that executor. The
  action type is `StaleEscrowAction = (escrow: Escrow, context:
  StaleEscrowActionContext) => void`: it receives the escrow itself
  (the same object as in the batch, not a copy) plus a context
  carrying the run's pinned audit timestamp, and it runs
  synchronously (below).

  `StaleEscrowActionContext` has exactly one field, always present:

  | Field | Type | Meaning |
  | --- | --- | --- |
  | `at` | `string` | The run's pinned audit timestamp, canonical ISO-8601 (it round-trips through `new Date(Date.parse(at)).toISOString() === at`, so it always carries milliseconds and a `Z` suffix). It is `opts.at` normalized when a pin is given, otherwise the screening `now` rendered with `toISOString()` — never the wall clock at dispatch time, so a patrol screened at a fixed `now` stamps that instant even when the run happens later. The same pin string is handed to every escrow in the run, in a fresh context object per escrow, so an action that mutates its context cannot leak the change into the next escrow's context. |

  A dispatch-style action passes the pin through
  (`dispatch(…, { at: context.at })`) so its audit entry carries the
  run's instant; a notify-only action ignores the context entirely.
  The pin is advisory, not enforced: an action may dispatch with its
  own `at` instead, and the executor records that entry as-is
  without rewriting it to `context.at`.

  `ActOnStaleEscrowsOptions` is the optional last argument of
  `actOnStaleEscrows(escrows, action, maxAgeByState, now?, opts?)`.
  Both fields are optional, and an omitted `opts`, an empty object,
  and explicit `undefined` field values all behave identically:

  | Field | Type | Default | Meaning |
  | --- | --- | --- | --- |
  | `dryRun` | `boolean` | `false` | Rehearse instead of acting. With `true`, the executor screens the same stale set in the same batch order but calls the action for none of them: no dispatch, no history append, no subscription notification. Each result is exactly `{ escrow, acted: false, wouldAct: true }` — `error` and `entry` are never present on a dry-run result. `wouldAct` answers only "this escrow is in the stale selection", never "the action would succeed": a stale `DISPUTED` escrow rehearses as `wouldAct: true` even for an `EXPIRE`-dispatch action that the live run then reports as failed, because `DISPUTED` has no `EXPIRE` edge. A non-boolean `dryRun` throws `invalid actOnStaleEscrows options: dryRun must be a boolean, got …` (the value rendered with `JSON.stringify`, so a `BigInt` or circular `dryRun` value surfaces as that serializer's bare `TypeError` instead of the named error — pass a real boolean). |
  | `at` | `Date \| string` | The screening `now` | The audit-timestamp pin handed to the action as `context.at`. A `Date` is normalized with `toISOString()`; a string must already be canonical ISO-8601 under the round-trip rule above, so a date-only string (`"2026-10-07"`), a no-milliseconds string, and an offset form (`+09:00`) are all rejected. Anything else — a non-canonical string, a number, `null`, an invalid `Date` — throws `invalid at: …` before any escrow is screened or acted on, and a dry run validates the pin the same way while still calling nothing. The pin never affects screening: selection is decided by `now` and the per-state budgets alone, so a pin in the distant past still acts on the escrows stale at `now`, and a future pin does not make a fresh escrow stale. |

  Four reading rules complete the contract. Validation runs in a
  fixed order and any throw leaves every escrow untouched: the
  `opts` shape first (a `null`, array, or non-object `opts` throws
  `invalid actOnStaleEscrows options: opts must be an object`), then
  the action (a non-function throws `invalid action: expected a
  function (escrow) => void`), then the `at` pin, then screening
  (the batch, `maxAgeByState`, and `now` checks of `staleEscrows()`,
  with an invalid `now` reported as `invalid now: expected a valid
  Date`, never a bare `RangeError`). Unknown `opts` keys are
  ignored — this options type has no unknown-key gate — so a
  misspelled key silently does nothing; check the spelling against
  the table. The action contract is synchronous: the executor does
  not await a returned promise, so an `async` action is reported
  `acted: true` immediately, a dispatch it performs after an
  `await` is not captured in the result's `entry`, and a later
  rejection is not caught into `error` — keep the action
  synchronous. And a throwing action is isolated per escrow: its
  result carries `acted: false` with `error` set to the caught
  `Error`'s message (a non-`Error` throw is stringified), the batch
  continues, and an action that dispatched and then threw keeps its
  dispatch (there is no rollback) while its result still leaves
  `entry` absent. An empty batch, or a batch with no stale escrows,
  returns `[]` and calls nothing.

  ```ts
  import { actOnStaleEscrows } from "escrow-state-machine-ts";

  const expireStale = (escrow, context) =>
    escrow.dispatch("EXPIRE", undefined, undefined, { at: context.at });

  // Rehearse first: same selection, nothing called.
  const rehearsal = actOnStaleEscrows(allEscrows, expireStale, budgets, now, {
    dryRun: true,
  });
  // rehearsal: [{ escrow, acted: false, wouldAct: true }, …]

  // Then act for real; every EXPIRE entry is stamped with `now`
  // (or with opts.at, when a pin is given).
  const results = actOnStaleEscrows(allEscrows, expireStale, budgets, now);
  const expired = results.filter((r) => r.acted).length;
  const blocked = results.filter((r) => !r.acted); // e.g. DISPUTED: no EXPIRE edge
  ```

  A distinct aging view is
  `settlementAging(escrows, now?)`: it buckets every funded,
  non-terminal escrow by whole days since its most recent `FUND`
  entry — `under7Days` / `days7To30` / `over30Days`, with exactly 7
  days landing in `days7To30` and exactly 30 in `over30Days` — so
  finance ops can chase the stalest locked funds first (a top-up
  re-ages the escrow). Terminal escrows never appear; a non-terminal
  escrow with no `FUND` entry (never funded) lands in `unknown`
  rather than being silently dropped. It mirrors the dataquest
  lifecycle's `payoutAging` and is pure.

  The aging result types (`src/stateMachine.ts`, re-exported from the
  package entry) are three small plain-data shapes. Every non-terminal
  escrow in the batch lands in exactly one of the four buckets, and a
  terminal escrow (`RELEASED` / `REFUNDED` / `EXPIRED`) lands in none,
  so the four bucket lengths sum to the batch's non-terminal count:

  `SettlementAgingResult` (the return of
  `settlementAging(escrows, now?)`; all four fields always present,
  each bucket in input order, never sorted by age):

  | Field | Type | Bucket rule |
  | --- | --- | --- |
  | `under7Days` | `SettlementAgingEntry[]` | `0 <= ageDays < 7` |
  | `days7To30` | `SettlementAgingEntry[]` | `7 <= ageDays < 30` |
  | `over30Days` | `SettlementAgingEntry[]` | `ageDays >= 30` (exactly 30 included, despite the name) |
  | `unknown` | `UnknownSettlementAgingEntry[]` | No usable funding timestamp (below) |

  `SettlementAgingEntry` (one aged escrow; exactly these two fields,
  both always present, and no state, amount, or escrow reference —
  join back to the batch by `id` for those):

  | Field | Type | Meaning |
  | --- | --- | --- |
  | `id` | `string` | The escrow's id. |
  | `ageDays` | `number` | Whole days from the most recent `FUND` entry's `at` to `now`: the exact age floored to days (6 days 23 hours is 6), never negative — a `FUND` timestamp after `now` (clock skew, not a real age) counts as 0. |

  `UnknownSettlementAgingEntry` has a single field, `id: string`, and
  deliberately no `ageDays`: an escrow with no `FUND` entry — a
  never-funded `CREATED` escrow — has no age to report, so the type
  refuses to fabricate one (no `0`, no `null` placeholder), and a
  TypeScript caller cannot read an age off an unknown entry without
  handling that bucket separately. The code's second route into
  `unknown`, a most-recent `FUND` timestamp that does not parse, is
  defensive: histories the library itself produces carry canonical
  timestamps, so in practice an escrow reaches `unknown` by never
  having funded. The entry carries no reason field either, so
  never-funded and unparseable are indistinguishable from the result
  alone; inspect the escrow's history when the distinction matters.

  Three reading rules complete the contract. The age origin is the
  most recent `FUND` entry only: a top-up re-ages the escrow, but a
  `PARTIAL_RELEASE` tranche, a milestone submission, or a dispute
  does not — funds that partially paid out yesterday still age from
  their last funding. Every live state ages, not just `FUNDED`:
  `MILESTONE_SUBMITTED`, `VERIFIED`, and `DISPUTED` escrows bucket by
  the same rule. And the guards fail fast in a fixed order: the batch
  is validated first (a non-array batch or a non-`Escrow` entry throws
  `invalid settlementAging: …`), then `now` (an invalid `Date` throws
  `invalid now: expected a valid Date`); an empty batch is not an
  error and returns four empty buckets. Each call returns fresh
  arrays of fresh entry objects, so mutating a result cannot affect
  the escrows or a later call.

  ```ts
  import { settlementAging } from "escrow-state-machine-ts";

  const aging = settlementAging(allEscrows, now);
  const chaseFirst = aging.over30Days.map((entry) => entry.id);
  // aging.unknown entries carry no ageDays to sort by: fund or close
  // those escrows instead of chasing them as stale settlements.
  ```

  The released-side
  counterpart is `unreconciledSettlements(escrows)`: it returns the
  RELEASED escrows whose RELEASE entry carries no `settlementRef` —
  releases with no pointer to the real-world payment — so finance ops
  can chase the missing evidence instead of hand-scanning histories.
  An arbitration-released escrow is unreconciled too (its
  `ARBITRATE_RELEASE` entry carries no ref by construction); REFUNDED,
  EXPIRED, and in-progress escrows never appear. It mirrors the
  dataquest lifecycle's `unreconciledPayouts` and is pure. The
  settlement-complete predicate is `isSettlementComplete(escrow)`:
  true exactly for RELEASED or REFUNDED escrows whose audit history
  shows a locked balance of 0 (via `lockedBalanceFromHistory`, reused
  not re-summed) — so a plain release, an arbitrated release, a split,
  and an arbitrated refund all count, while EXPIRED and every
  in-progress state do not (a partial release leaves funds locked, and
  expiry is a refund for a closed window, not a settlement decision).
  Two honest limits: the locked-balance conjunct is defensive, not
  discriminating — the locked balance is 0 for any history holding a
  terminal settlement event, EXPIRED included, so the state check is
  what decides — and no `settlementRef` is required, because an
  arbitrated release carries none by construction; missing release
  evidence stays a reconciliation question for
  `unreconciledSettlements`. It mirrors the dataquest lifecycle's
  `isSettlementComplete(task)` and is pure. With `{ exact: true }` it
  additionally requires the settlement to conserve the deposit to the
  cent — the settlement report's `balanced` flag (`totalInflow ===
  deposit && totalOutflow === deposit`) — so a hand-restored terminal
  history whose released tranches sum to less than the deposit no
  longer reads complete; in practice only a sub-cent amount in a
  legacy restored history can fail this, because dispatch rounds every
  amount to cents. The fee rate the report needs is the 5% golden
  rate and the verdict does not depend on it, and when the report
  cannot be built from the history at all, exact fails closed to
  false instead of throwing. The options contract
  (`IsSettlementCompleteOptions`, pinned by
  `test/isSettlementCompleteOptions.test.ts`) is one optional field:
  `exact` defaults to `false`, and an omitted `opts`, an explicit
  `undefined` `opts`, `{}`, `{ exact: undefined }`, and
  `{ exact: false }` all read identically at runtime (typed code
  cannot write the explicit-`undefined` form: under
  `exactOptionalPropertyTypes` it is a compile error, so that
  fallback is what untyped callers observe). Validation runs in a
  fixed order — the escrow must be an `Escrow` first, then `opts`
  must be a non-null, non-array object, then `exact` must be a
  boolean — and all three checks run before the state check, so a
  bad `exact` throws even on a FUNDED or never-funded escrow that
  would otherwise return `false`, and before the locked-balance
  read, so it also wins over the `settlement requires a FUND
  amount` throw (which a valid `{ exact: true }` does not swallow:
  exact's fail-closed-to-false covers only reports that cannot be
  built). Rejections are named and verbatim:
  `invalid isSettlementComplete: opts must be an object` and
  `invalid isSettlementComplete: exact must be a boolean, got …`
  (the value `String()`-rendered). Unknown runtime keys are
  ignored rather than rejected (the type still rejects them at
  compile time), any object without `exact` reads as the defaults,
  and the options object is read live on every call and never
  mutated. The conservation boundary is exactly one cent: a
  REFUNDED escrow whose restored tranche is 10.004 still passes
  exact (the report absorbs the sub-half-cent dust, inflow and
  outflow both 100.00), while a 10.005 tranche settles at 10.01 in
  the report's inflow accounting — `totalInflow` 100.01 against a
  100.00 deposit, outflow still 100.00 — so `balanced` fails by
  that one cent and exact returns `false` where the default
  predicate returns `true`. The structured
  single-instance read is `settlementPosition(escrow)`:
  `{ funded, released, refunded, locked }` — the total funded (every FUND
  entry's amount, initial deposit plus top-ups), the total released
  in PARTIAL_RELEASE tranches, the total returned in PARTIAL_REFUND
  tranches, and the still-locked remainder — so a
  caller holding one escrow no longer imports the four
  history-level readers and passes `escrow.history` to each by hand
  (the dataquest lifecycle's `remainingOwed(task)` is the same shape
  of read on that side). It is pure delegation, no new summation
  logic, and it inherits the terminal locked-is-0 model: before any
  terminal event the figures add up at cent precision (the
  field-by-field contract is the Settlement position types table
  below), but after one it does not — `locked` drops to 0 while
  `released` stays at the tranche total, because the terminal leg is
  not a tranche, so a RELEASED escrow with no prior tranches reports
  `{ funded: 10630, released: 0, refunded: 0, locked: 0 }` and the amount that
  left on the terminal leg is visible only in the settlement report.
  A never-funded escrow throws the readers' named
  `settlement requires a FUND amount` error instead of reporting a
  guessed zero position, and a non-`Escrow` argument throws a named
  `invalid settlementPosition` error. Batch totals are
  `totalDeposited(escrows)` / `totalReleased(escrows)` /
  `totalLocked(escrows)`: the sum of `depositAmountFromHistory` /
  the per-escrow released total / `lockedBalanceFromHistory` over a
  batch, for a reconciliation screen that needs one locked-in, one
  paid-out, and one still-held figure without hand-rolling the loop
  and its guards. An unfunded escrow contributes 0 to the deposited
  and still-locked totals, and a terminal escrow (RELEASED, split,
  REFUNDED, or EXPIRED) contributes 0 to the still-locked total —
  the terminal leg moved the whole remainder out; a RELEASED
  escrow counts its full deposit as released, a split counts its
  tranches plus the creator's share (the sponsor's share was
  refunded, and a split whose shares do not sum to the still-locked
  balance fails closed), and a REFUNDED / EXPIRED escrow counts only
  the tranches already paid out before the remainder was returned to
  the sponsor. A repeated escrow id throws before any figure is
  summed — a duplicated entry would double-count — and a sum that
  stops being finite throws instead of returning `Infinity`. Both
  are pure, and both mirror the dataquest lifecycle's `totalPaidOut` /
  `totalQuoted` batch readers. Major-unit amounts convert to integer
  cents with `toMinorUnits(amount)` / `fromMinorUnits(minorUnits)`:
  a caller holding a float dollar amount no longer has to hand-write
  `Math.round(amount * 100)` before calling the `*Cents` family —
  that float multiply reads the binary double and loses a cent on
  `1.005` (`100` instead of `101`) and `37.785` (`3778` instead of
  `3779`), while the converter reads the amount as the shortest
  decimal that round-trips to it and converts in exact `BigInt`
  arithmetic, rounding to the nearest cent with ties half away from
  zero, sign-symmetrically, so a payout and its refund mirror each
  other to the cent. Non-finite inputs and counts past
  `Number.MAX_SAFE_INTEGER` throw `minor units conversion overflowed:
  …` instead of handing a silent `Infinity` downstream, and a
  fractional minor-unit input throws `minor units must be an integer`.
  Both mirror the dataquest sibling's helpers (same guards, same
  messages) and are pure.

### Settlement position types

`settlementPosition(escrow)` returns a `SettlementPosition` — the
four money figures for one escrow, read from its audit history so a
reconciliation screen can show funded, paid-out, returned, and still-held
amounts without re-deriving them from the entries. It is pure
delegation with no summation logic of its own: each field is one of
the history-level readers applied to the escrow's own history and
labelled with its id. All four fields are always present, in
declaration order, as major-unit `number`s:

| Field | Type | Meaning |
| --- | --- | --- |
| `funded` | `number` | Total funded, via `depositAmountFromHistory`: the sum of the `amount` on every `FUND` entry — the initial deposit plus every top-up, never just the first `FUND`. The sum is returned raw, not re-rounded. When the total cannot be corroborated the read throws instead of guessing: no `FUND` entry throws `settlement requires a FUND amount for <id>: no FUND event in the audit history`, and a `FUND` recorded without an amount throws the same prefix with `a FUND event was recorded without an amount` — an unknown slice of the total is never silently treated as zero. |
| `released` | `number` | Total released in `PARTIAL_RELEASE` tranches so far, via `releasedAmountFromHistory`: the sum of every tranche amount, also returned raw. No tranche at all reads `0`, not an error — a fresh escrow's released total is zero by definition. The one strict case is a `PARTIAL_RELEASE` entry recorded without an amount, which throws `settlement requires a PARTIAL_RELEASE amount for <id>: …` rather than understating the paid-out total; dispatch always records a tranche amount, so only hand-built or legacy histories reach that throw. The terminal leg is deliberately not counted: a full `RELEASE`, an arbitrated release / split / refund, or an expiry moves the still-locked remainder out without recording a tranche. |
| `refunded` | `number` | Total returned to the sponsor in `PARTIAL_REFUND` tranches so far, via `refundedAmountFromHistory`: the sum of every refund tranche amount. No tranche at all reads `0`; a `PARTIAL_REFUND` entry recorded without an amount throws `settlement requires a PARTIAL_REFUND amount for <id>: …`. |
| `locked` | `number` | Still-locked remainder, via `lockedBalanceFromHistory`: `round2(funded - released - refunded)` while the escrow is open, and `0` once a terminal settlement event has landed — `RELEASE`, `ARBITRATE_RELEASE`, `ARBITRATE_REFUND`, `ARBITRATE_SPLIT`, or `EXPIRE`. The `FUND` requirement is inherited, so a never-funded escrow throws the `funded` error above instead of reporting a zero position. |

Reading rules for `SettlementPosition`:

- Before any terminal settlement event the figures conserve at cent
  precision: `funded` equals `released + refunded + locked` to the cent. Compare
  in cents, not with `===` — `funded` and `released` are raw sums and
  can carry binary-float dust (top-ups of `0.1` and `0.2` read
  `funded: 0.30000000000000004` against `locked: 0.3`), while `locked`
  is the cent-rounded figure.
- After a terminal event the identity breaks by design: `locked`
  drops to `0` while `released` stays at the tranche total, because
  the terminal leg is not a tranche — a `RELEASED` escrow with no
  prior tranches reports `{ funded: 10630, released: 0, refunded: 0, locked: 0 }`,
  and an escrow expired after a 150 tranche on a 400 deposit reports
  `{ funded: 400, released: 150, refunded: 0, locked: 0 }`. The amount that left on
  the terminal leg is visible in the settlement report, not in this
  read. Do not read `funded - released - refunded` as "still locked" after
  settlement; read `locked`. This is also where the batch reader
  differs: `totalReleased` counts a terminal escrow's leg under its
  own per-escrow rule, while `SettlementPosition.released` never
  counts it — the two released figures answer different questions.
- A non-`Escrow` argument throws
  `invalid settlementPosition: escrow must be an Escrow, got …`
  (the same `instanceof Escrow` rule the batch selectors use), so a
  duck-typed object with the right fields is rejected rather than
  read. Callers holding a bare history instead of an instance use the
  three history-level readers directly; there the `escrowId`
  argument only labels error messages (default `"escrow"`, an
  explicitly passed label validated like a report identity).
- The call is pure: it reads the history, never dispatches or
  mutates, and returns a fresh object on every call, so mutating a
  returned triple cannot touch the escrow or a later read.

```ts
import { settlementPosition } from "escrow-state-machine-ts";

// FUND 10630, one 2500 tranche, then a 370 top-up:
const pos = settlementPosition(escrow);
// pos = { funded: 11000, released: 2500, locked: 8500 }

const stillHeld = pos.locked; // read this, not funded - released:
                              // after settlement locked is 0 while
                              // released keeps the tranche total
```

- Dispatch subscriptions (in-process fan-out seam): `escrow.subscribe(listener)`
  registers a listener called with `(event, from, to, entry)` after every
  *successful* dispatch, in subscription order; the returned function
  unsubscribes (idempotent). Listeners run *after* the audit entry is
  appended and can never roll it back — a throwing listener is isolated
  (its error is swallowed, remaining listeners still run, dispatch returns
  normally); pass `{ onError }` to observe those failures. The entry handed
  to listeners is a frozen, detached copy, so listeners cannot rewrite the
  audit trail. Failed dispatches and idempotency-key no-ops produce zero
  notifications. Subscriptions are in-memory only: they are NOT part of
  `toJSON()`/`fromJSON()` snapshots, and there is no durable fan-out
  (queues, webhooks, retries) — that stays the caller's infrastructure.
- Persistence-ready snapshots: `escrow.toJSON()` exports a plain-JSON
  `{ v, id, state, history }` snapshot (a detached deep copy;
  `JSON.stringify(escrow)` goes through it), and
  `Escrow.fromJSON(snapshot)` rebuilds a working escrow — the input is
  strictly validated as if untrusted (seq restarts at 1 with no gaps,
  from→to chain continuous from `CREATED`, every edge a legal transition,
  canonical ISO-8601 non-decreasing timestamps, `amount` finite and
  non-negative on FUND and PARTIAL_RELEASE entries only); malformed snapshots throw a
  descriptive `invalid snapshot: …` error instead of yielding a corrupt
  escrow. Unknown fields are rejected fail-closed at both levels —
  top level allows only `v`/`id`/`state`/`history`/`deadline`/`idempotencyKeys`/`rolePolicy`/`maxDeposit`/`maxVisitsByState`/`requireVerifyEvidence`/`requireActor`/`requireSettlementRef`/`requireRefundRef` and an
  entry only `seq`/`event`/`from`/`to`/`at`/`actor`/`note`/`amount`/`evidence`/
  `settlementRef`/`refundRef`/`prevHash`/`hash` — so a typo like `deadlline` or `amout` throws
  `invalid snapshot: unknown field "…"` instead of silently losing a
  deadline or a FUND amount. A `settlementRef` is only legal on RELEASE
  entries (and, like `evidence`, must be a non-empty string no longer
  than `MAX_SETTLEMENT_REF_LENGTH` — 256 characters). Snapshots carry a schema version (`v: 1`): a missing `v` is a
  legacy pre-versioning snapshot and is still accepted, while any other
  `v` value throws `unsupported snapshot version` (checked before the
  history/hash-chain validation), so a future format change stays
  distinguishable from corruption. The consumed idempotency-key set is
  part of the snapshot (`idempotencyKeys`, only when non-empty; entries
  must be non-empty strings and duplicates are deduped on restore) —
  `v` stays 1 because the field is optional and additive: snapshots
  without it load exactly as before, but a snapshot *carrying* it is
  rejected as an unknown field by older parsers that predate it (an old
  binary must not silently drop replay protection). The deposit cap
  (`maxDeposit`, only when set), the verify-evidence gate
  (`requireVerifyEvidence`, only when true), the audit-attribution
  gate (`requireActor`, only when true), the settlement-reference gate
  (`requireSettlementRef`, only when true), and the refund-reference gate
  (`requireRefundRef`, only when true) are likewise part of the
  snapshot — a restored escrow keeps enforcing all five, a legacy snapshot
  without them restores uncapped with the gates off, and an explicit
  `fromJSON` opt overrides any of them entirely; a tampered cap or
  gate in a stored snapshot is rejected. The per-state visit budget
  (`maxVisitsByState`, only when non-empty) is likewise part of the
  snapshot — the budget is restored, the used count is derived from
  the restored history, and an explicit `fromJSON` opt overrides the
  budget entirely; a tampered budget in a stored snapshot is
  rejected. The audit key is never in a
  snapshot. Signed snapshots close the remaining gap: the hash chain
  covers history entries only, so the snapshot-level fields
  (`state`, `deadline`, `rolePolicy`, `idempotencyKeys`,
  `maxDeposit`, `maxVisitsByState`, `requireVerifyEvidence`, `requireActor`,
  `requireSettlementRef`, `requireRefundRef`) sit outside it — a
  rewritten persisted file could push a deadline back, loosen a
  policy, clear consumed keys, lift a cap, or widen a visit budget
  without breaking any history link. `escrow.exportSignedSnapshot(secret)` wraps the
  snapshot in `{ v: 1, snapshot, mac }` (HMAC-SHA256 over the
  canonical JSON of the whole snapshot, same envelope shape as the
  `SettlementEventDedupe` signed snapshot), and
  `Escrow.restoreSignedSnapshot(envelope, secret, opts?)` (alias
  `fromSignedSnapshot`) verifies the MAC in constant time before any
  snapshot parsing — a tampered field, a wrong secret, or a smuggled
  extra field fails closed with no escrow produced, and a MAC-valid
  envelope whose snapshot is itself malformed still fails strict
  snapshot validation. `opts.auditKey` is handed through to
  `fromJSON`, so a keyed history chain still needs its own key on
  restore; the envelope secret need not equal the audit key. The
  secret is never written into the envelope, the MAC is integrity
  protection only (not encryption), and the unsigned path is
  unchanged — the two forms never accept each other, so a signed
  restore cannot silently downgrade to trusted configuration.
  An envelope can also carry an optional expiry:
  `exportSignedSnapshot(secret, { expiresAt })` or
  `{ maxAgeMs, now? }` writes a canonical ISO-8601 UTC `expiresAt`
  into the envelope, covered by the MAC, so a stolen envelope cannot
  resurrect the escrow's state after its expiry; `restoreSignedSnapshot`
  rejects an expired envelope (`now > expiresAt` — restoring at
  exactly `expiresAt` still succeeds) after the MAC check and before
  any snapshot parsing, with `opts.now` injecting the clock for
  deterministic tests. An envelope without `expiresAt` never expires,
  exactly as before. Unknown export option keys fail closed: a
  typo'd `expiry` throws `Escrow: exportSignedSnapshot: unknown
  option "expiry"` instead of silently producing a never-expiring
  envelope.

  Signed snapshot options (`EscrowExportSignedSnapshotOptions`
  / `EscrowRestoreSignedSnapshotOptions`, `src/stateMachine.ts`).
  The two option types look symmetric but validate very
  differently:

  Export options — a closed three-key set. The envelope secret
  is validated first, then the options-object shape, then the
  unknown-key scan, then the mutual-exclusion check, then the
  `now` rules, then the value checks, so a typo is always
  reported as itself:

  | Option | Type | Default | Meaning |
  | --- | --- | --- | --- |
  | `expiresAt` | `string` | — (no expiry) | Absolute envelope expiry, already in canonical ISO-8601 UTC form (`new Date(ms).toISOString()`); anything else throws `Escrow: exportSignedSnapshot option expiresAt must be a canonical ISO-8601 UTC timestamp string`. Mutually exclusive with `maxAgeMs`. A past timestamp exports fine — only restore judges expiry. |
  | `maxAgeMs` | `number` | — (no expiry) | Relative expiry: the envelope's `expiresAt` is `new Date(now + maxAgeMs).toISOString()`. Must be a positive finite number, else `Escrow: exportSignedSnapshot option maxAgeMs must be a positive finite number`. Fractional values truncate through `Date` (a 0.5 ms budget lands exactly on `now`). |
  | `now` | `number` (epoch milliseconds) | `Date.now()` | Clock used only with `maxAgeMs`. Supplying it without `maxAgeMs` throws `Escrow: exportSignedSnapshot option now is only used with maxAgeMs`; a non-finite or non-number value throws `Escrow: exportSignedSnapshot option now must be a finite number of milliseconds since the epoch`, judged before the `maxAgeMs` value check. Zero and negative readings are ordinary instants. |

  An unknown key throws `Escrow: exportSignedSnapshot:
  unknown option "<key>"` (the first unknown key in key
  order), even when its value is `undefined` — the scan reads
  key names. Combining the two expiry spellings throws
  `Escrow: exportSignedSnapshot options must not combine
  expiresAt and maxAgeMs`. Omitted options, `{}`, and
  all-`undefined` fields all mean no expiry; an explicit
  `undefined` spelling counts as absent, so the other spelling
  stays usable beside it. A non-object `opts` throws `Escrow:
  exportSignedSnapshot options must be an object`. Export is
  deterministic for a fixed escrow, secret, and options, and
  mutates neither the escrow nor the options object.

  Restore options — `EscrowOptions` plus a clock. Validation
  runs in a fixed order: envelope secret, envelope shape
  (unknown field, version, `expiresAt` form, `mac` form,
  snapshot object), MAC, then the `now` check and expiry,
  then snapshot parsing, then the `auditKey` assertion inside
  the chain check, then the constructor's option handling.
  A tampered envelope therefore fails as a MAC mismatch
  before any clock complaint, an expired envelope throws
  before a malformed snapshot or a bad option is looked at, a
  structurally malformed snapshot beats a bad `auditKey`, and
  a bad `auditKey` beats an unknown option key:

  | Option | Type | Default | Meaning |
  | --- | --- | --- | --- |
  | `now` | `number` (epoch milliseconds) | `Date.now()` | Clock for the envelope-expiry check, read only when the envelope carries `expiresAt`. Expiry is inclusive: the envelope is expired only when `now > Date.parse(expiresAt)`, so restoring at exactly `expiresAt` succeeds and any amount past it throws `Escrow: signed snapshot envelope expired at <expiresAt>`. `null` / `undefined` / omitted fall back to the real clock; a non-finite or non-number reading on an expiring envelope throws `Escrow: invalid signed snapshot envelope: restore option now must be a finite number of milliseconds since the epoch`, while the same value on a non-expiring envelope is never read. Stripped before `fromJSON`, so it is never an unknown constructor option. |
  | `auditKey` | `AuditKey` (`string \| Buffer`) | — (unkeyed chain) | Handed through to `fromJSON`: a keyed history chain restores only under its own key (string and same-bytes `Buffer` interchangeable; the `Buffer` is copied at construction, so mutating the caller's buffer after the restore cannot change what the restored escrow signs with), and the key is re-attached so the next dispatch extends the keyed chain. An empty or mistyped key throws `invalid audit key: …`. Independent of the envelope secret in both directions. |
  | `maxDeposit` | `number` | Snapshot's cap | Replaces the snapshot's deposit cap entirely when non-`undefined` (an explicit `undefined` keeps the snapshot's). Must be a finite non-negative number. |
  | `maxVisitsByState` | `Partial<Record<EscrowState, number>>` | Snapshot's budget | Replaces the snapshot's per-state visit budget entirely; the used count still derives from the restored history, so a budget of 1 on the current state binds immediately. Each budget must be a positive integer. |
  | `requireVerifyEvidence` / `requireActor` / `requireSettlementRef` / `requireRefundRef` | `boolean` | Snapshot's gates | Each gate turns on or off at restore when non-`undefined`; an explicit `undefined` keeps the snapshot's gate. A non-boolean value throws the gate's named error (`invalid option: requireActor must be a boolean, got <value>`; `requireVerifyEvidence` reports the value's type instead). |
  | `rolePolicy` | `RolePolicy` | Snapshot's policy | Replaces the snapshot's policy entirely — an empty object clears it, an explicit `undefined` keeps it. |
  | `deadline` | `string` | Snapshot's deadline | Replaces the snapshot's deadline entirely (canonical ISO-8601 UTC, validated as at construction); the moved deadline is live for `isOverdue` immediately. |
  | `idempotencyKeys` / `idempotencyKeyFingerprints` | `string[]` / `Record<string, IdempotencyFingerprint>` | Snapshot's keys | Unioned with the snapshot's consumed keys and fingerprints, never a replacement: a key seeded at restore and a key consumed before the snapshot both stay consumed, and a fingerprint naming a key neither side consumed is rejected. |

  Unknown restore keys fail closed through the constructor's
  whitelist (`invalid escrow options: unknown option
  "<key>"`), so a typo'd `noww` is an error, not a silent
  clock fallback — with one asymmetry against the export
  scan: an unknown key carrying `undefined` is filtered out
  by `fromJSON`'s merge before the constructor sees it, so it
  restores silently. Omitted options, `{}`, and a runtime
  `null` all restore plainly, and neither the caller's
  options object nor the envelope is mutated (`now` is
  stripped into a fresh object). A failed restore of any kind
  — expiry, MAC mismatch, clock, unknown key, audit key,
  gate value — consumes nothing: the same envelope restores
  once the options are fixed.

  Snapshot diffing:
  `diffEscrowSnapshots(before, after)` reports only what changed
  (`stateChanged` / `deadlineChanged` / `historyAppended` /
  `rolePolicyChanged` / `depositCapChanged` / `evidenceGateChanged` /
  `actorGateChanged` / `settlementRefGateChanged` / `refundRefGateChanged` /
  `idempotencyKeysChanged` — the consumed-key set, compared as a set,
  so a key consumed or dropped between two stored snapshots shows up
  instead of silently vanishing); a later history that is not an append-only
  extension of the earlier one throws instead of reporting progress.
  Both inputs are shape-checked first (`invalid snapshot diff: …`):
  an unknown state, a malformed `rolePolicy` / `idempotencyKeys`, or
  a missing field fails here rather than diffing as a phantom move
  or a bare `TypeError` — the diff is a comparison, not a validation,
  so transition legality and the hash chain are still the parser's job.
  A snapshot is an *export*, not a datastore — there is still no
  built-in storage or locking.
- History-only restore (event sourcing): `Escrow.fromHistory(id, history)`
  rebuilds a working escrow from a *bare* audit history — the history is
  the only source of truth and the state is derived from its last entry
  (an empty history rebuilds a fresh `CREATED` escrow), so a holder of a
  bare log (e.g. the receiving end of the NDJSON transport below) no
  longer has to hand-wrap entries in a snapshot envelope with a state
  field it derived itself. Validation is the exact `parseEscrowHistory`
  code path (seq/chain/edge/timestamp rules, hash chain re-verified with
  `auditKey` when keyed); legacy hashless histories are chained on
  rehydration exactly as in `fromJSON`, and a rebuilt escrow keeps
  dispatching with no seq gap. Options re-attach as in
  `fromJSON(snapshot, opts)` (`requireVerifyEvidence`/`maxDeposit`/
  `requireActor`/`requireSettlementRef`/`requireRefundRef`/`auditKey`/`rolePolicy`/`idempotencyKeys`) — with one honest difference: a snapshot
  *carries* its `rolePolicy`, `maxDeposit`,
  `requireVerifyEvidence`, `requireActor`, `requireSettlementRef`, and
  `requireRefundRef`, so there the option overrides stored
  state, while a bare history carries none of them, so here the
  option is the only source. What a bare history cannot restore at all: the
  deadline and subscriptions live only in the envelope / in memory, so a
  `fromHistory` rebuild starts with no deadline and zero listeners — use
  `fromJSON` when those must survive a restart. The consumed
  idempotency-key set is re-attached the same way as the other options:
  pass `idempotencyKeys` (the log itself carries none, so the caller
  supplies them); omit it and the rebuild still starts with an *empty*
  key set, so a key consumed before the log was taken would re-execute.
  Time travel over the same log needs no rebuild at all:
  `escrow.stateAt(time)` (or the module-level
  `stateAtFromHistory(log, time, auditKey?)` for a bare log) returns the
  state the escrow was in at a moment — the `to` of the last entry at or
  before it (inclusive boundary, a time before the first entry returns
  `CREATED`); a keyed chain needs its `auditKey`, and a broken chain
  throws instead of returning a guessed state. The final state alone
  is cheaper still: `replay(log, { auditKey })` (`src/stateMachine.ts`)
  returns the last entry's `to` — `"CREATED"` for an empty log — under
  the same validation checklist, so a caller that only needs the
  outcome (a watchdog verdict, a settlement gate) never builds an
  escrow it will throw away.
- NDJSON audit-log streaming: `historyToNdjson(history | escrow)` /
  `historyFromNdjson(text)` (`src/ndjson.ts`) export and import *only
  the audit log* — one canonical JSON entry per line, line order =
  `seq` order, trailing newline, empty history exports to `""`. Use a
  snapshot when you need state + configuration restored; use NDJSON
  when the log itself should stream to disk or a log pipeline.
  Import is as strict as the snapshot parser (it runs through
  `parseEscrowHistory`, the same code path): seq from 1 with no gaps,
  from/to chain continuous, the hash chain re-verified — a tampered,
  deleted, or reordered line throws, a non-JSON line throws naming
  its 1-based line number, and empty/whitespace-only input throws
  (a missing log is not a log of zero events). CRLF input is
  accepted. Keyed (HMAC) histories need the same `auditKey` on
  import, and the key never appears in the text. Imported entries feed
  `Escrow.fromHistory(id, entries)` directly when a working escrow —
  not just the log — is what the receiving end needs.

### Watchdog expiry types

`ExpireOverdueEscrowsOptions` (`src/stateMachine.ts`, re-exported
from the package entry) is the optional third argument of the batch
expiry executor — `expireOverdueEscrows(escrows, now, opts)`. It has
exactly two fields, and an omitted `opts`, an empty object,
`{ dryRun: undefined }`, and `{ dryRun: false }` all behave
identically (the live run); `{ at: undefined }` likewise means "no
pin":

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `dryRun` | `boolean` | `false` | Rehearse instead of expiring. With `true`, the executor screens the same overdue set in the same batch order but dispatches nothing: no state change, no history append, no subscription notification. Each result carries `wouldExpire` — true exactly when the live run would have expired that escrow (an `EXPIRE` edge is legal from its current state, the resolved audit timestamp is not earlier than its last history entry, and the `system` actor passes its `rolePolicy` when the policy lists `EXPIRE`) — and, when false, either the same-wording `error` the live run would have reported or `unexpirable: true` when the escrow's state has no `EXPIRE` edge. `expired` is false throughout a dry run and `entry` is never present. A non-boolean `dryRun` throws `invalid expireOverdueEscrows options: dryRun must be a boolean, got …` (the value rendered with `JSON.stringify`, so a `BigInt` or circular `dryRun` value surfaces as that serializer's bare `TypeError` instead of the named error — pass a real boolean). |
| `at` | `Date \| string` | The screening `now` | Audit-timestamp pin: the `at` stamped on every `EXPIRE` entry this run appends. A `Date` is normalized with `toISOString()`; a string must already be canonical ISO-8601 (it must survive the `Date.parse`/`toISOString` round-trip unchanged), and anything else — a non-string/non-`Date` value, an invalid `Date` (`invalid at: expected a valid Date`), a non-canonical string — throws `invalid at: …` fail-fast, before any escrow is screened or dispatched, on dry runs too (a dry run validates the pin and predicts against it, but dispatches nothing). Omitted, the pin stays the screening `now`, so a fixed screening instant yields identical audit entries across the batch and across replays; the wall clock never leaks in. The pin never changes selection — screening reads `now` alone — it only stamps (or, in a dry run, is predicted against). It inherits dispatch's no-backward-clock rule: a pin earlier than an escrow's last history entry lands as that escrow's `{ expired: false, error: "invalid dispatch options: at … is earlier than the previous entry's at …" }` and the batch continues; a pin exactly equal to the last entry's `at` is allowed. |

Unknown `opts` keys are ignored — this options type has no
unknown-key gate — so a misspelled key such as `dryrun` silently
runs live, and a misspelled pin (`att`) silently stamps the
screening `now`; check the spelling against the table.

Four reading rules complete the contract. Validation runs in a
fixed order and any throw leaves every escrow untouched: the `opts`
shape first (a `null`, array, or non-object `opts` throws
`invalid expireOverdueEscrows options: opts must be an object`,
then the `dryRun` boolean check), then the screening clock
(`invalid now: expected a valid Date` — the clock is checked before
the pin, so a bad `now` is reported even when the pin is also bad),
then the `at` pin (`invalid at: …`), then screening itself — the
batch guard (`invalid expiredEscrows: …` for a non-array batch or a
non-`Escrow` entry) inside `expiredEscrows`, which selects the
non-terminal escrows whose deadline is at or before `now` (the
boundary is inclusive). The result shapes are disjoint by mode: a
dry-run result always carries `wouldExpire` and never `entry`,
while a live result never carries `wouldExpire` — it reports
`{ escrow, expired: true, entry }` on success (the `entry` a frozen
detached copy of the appended `EXPIRE` audit entry),
`{ escrow, expired: false, unexpirable: true }` for an escrow whose
state has no `EXPIRE` edge (today: `DISPUTED`), and
`{ escrow, expired: false, error }` for an attempted expiry that
failed. The dry run predicts in a fixed check order — audit clock
first, then edge legality, then the `system` actor's RBAC standing
— which agrees with the live outcome on whether the escrow
expires, with one reporting divergence worth knowing: a backdated
pin on an unexpirable escrow (say an overdue `DISPUTED` escrow
whose last entry postdates the pin) predicts `wouldExpire: false`
with the clock `error`, because the predictor's clock check runs
first, while the live run reports the same escrow as
`unexpirable: true` with no error, because its failure path
classifies by edge presence after the dispatch attempt. Both leave
the escrow untouched and agree it will not expire; they differ
only in which reason is reported, so a rehearsal that flags a
clock error on a stuck escrow is telling you to fix the pin before
the next live run, not that the live run would have failed
differently. And a dry run leaves no residue: the same batch can
immediately be expired for real, and an empty batch (or one with
nothing overdue) returns `[]` in both modes.

One structural contrast with the sibling dataquest executor is
worth stating for integrators running both watchdogs:
dataquest's `expireOverdueTasks(tasks, now, at, opts)` takes the
pin as a positional third argument and its
`ExpireOverdueTasksOptions` carries only `dryRun`, while this
executor carries both fields in the single third-argument `opts`
above; the dataquest executor also resolves its pin before
screening, where this one checks the screening clock first. The
pin semantics themselves — the screening-`now` fallback, the
no-backward-clock per-item failure, fail-fast validation on dry
runs too — are the same on both sides.

```ts
import { expireOverdueEscrows, Escrow } from "./src/index.js";
import type { ExpireOverdueEscrowsOptions } from "./src/index.js";

const escrows: Escrow[] = loadEscrows(); // your store
const now = new Date("2026-06-01T00:00:00.000Z"); // pin the screening clock

// Rehearse first: same selection, nothing dispatched.
const rehearsalOpts: ExpireOverdueEscrowsOptions = { dryRun: true };
const rehearsal = expireOverdueEscrows(escrows, now, rehearsalOpts);
// rehearsal: [{ escrow, expired: false, wouldExpire: true }, …]
const stuck = rehearsal.filter((r) => r.unexpirable); // route to arbitration

// Then expire for real; every EXPIRE entry is stamped with `now`
// (or with the `at` pin, when one is given in the same opts object).
const outcomes = expireOverdueEscrows(escrows, now);
const expired = outcomes.filter((r) => r.expired).length;
```

### Next deadline types

`NextEscrowDeadline` (`src/stateMachine.ts`, re-exported from the
package entry) is the return shape of the scheduler helper
`nextEscrowDeadline(escrows, now?)`: the one escrow a caller should
arm a single timer for, instead of polling the whole batch. The
helper returns `undefined` when no escrow qualifies — an empty batch
included. When it does return a value, the object has exactly two
fields, in this order:

| Field | Type | Meaning |
| --- | --- | --- |
| `escrow` | `Escrow` | The escrow carrying the earliest upcoming deadline. This is the live object from the input batch — the identical reference (`===`), never a copy — so the caller can act on it directly, and its state and deadline keep moving under the reference if the escrow is dispatched or re-deadlined after the call. |
| `deadline` | `string` | That escrow's deadline as canonical ISO-8601, exactly `escrow.getDeadline()` at call time. Deadlines are normalized on the way in (`setDeadline` accepts a `Date` or any parseable string and stores `toISOString()` form), so an offset input such as `2026-06-20T20:00:00+08:00` is reported as `2026-06-20T12:00:00.000Z`. The string is a snapshot: if the deadline moves after the call, this field keeps the armed value while `escrow.getDeadline()` reports the new one — one more reason to re-screen when the timer fires (below). |

Qualification is a strict filter, and the only state test is
terminal-ness. An escrow qualifies exactly when it is non-terminal
(not `RELEASED`, `REFUNDED`, or `EXPIRED`), it has a deadline set,
and that deadline is strictly after `now`. Every non-terminal state
qualifies on the same terms — a `CREATED` escrow that has not been
funded yet, and a `DISPUTED` escrow whose arbitration is still open,
both schedule normally; the `DISPUTED` case only diverges later,
when the expiry executor classifies it `unexpirable`. Four
exclusions follow, each returning the escrow to a different owner:
terminal escrows are settled and their deadlines schedule nothing;
deadline-less escrows have nothing to schedule; overdue escrows
(deadline before `now`) belong to `expiredEscrows`, which should
already have acted on them; and an escrow whose deadline is exactly
`now` is due, not upcoming — it is excluded here and included by
`expiredEscrows`, whose boundary is inclusive, so the two helpers
neither double-report nor leave a gap (a deadline 1 ms after `now`
qualifies here). Among qualifying escrows the earliest deadline
wins, and ties keep input order — only a strictly earlier deadline
displaces the current best — so the result is deterministic for a
fixed batch and `now`.

Four reading rules complete the contract. Validation runs batch
first, clock second, scan last, and any throw leaves every escrow
untouched: a non-array batch throws `invalid nextEscrowDeadline:
escrows must be an array, got …` and a non-`Escrow` entry throws
`invalid nextEscrowDeadline: escrows[<i>] must be an Escrow, got …`
(an `instanceof` test, so a plain object that merely implements
`getDeadline()` is rejected), and either beats a bad clock; then an
invalid `Date` throws `invalid now: expected a valid Date` — even
for an empty batch, because the clock is checked before the scan.
The clock guard is a finiteness test on `now.getTime()`, not an
`instanceof Date` test (unlike `isOverdue`, which guards the type):
pass a real `Date`, since a string or `null` clock surfaces as a
bare `TypeError` from the `getTime` call rather than the named
error. Omitted, `now` defaults to the real clock. The helper is
pure: it reads states and deadlines, never mutates, dispatches, or
reorders the batch, and each call returns a fresh result object (the
`escrow` reference inside is shared, the wrapper is not). And the
intended use is two-step: arm one timer for the returned
`deadline`, and when it fires, re-screen with `expiredEscrows` and
expire via `expireOverdueEscrows` rather than expiring the armed
escrow directly — a deadline that moved, or an escrow that settled,
between arming and firing then cannot expire something that should
no longer expire, and the executor's per-escrow classification
(`unexpirable` for `DISPUTED`, per-escrow `error` for a backdated
clock) applies as usual.

```ts
import { Escrow, nextEscrowDeadline } from "./src/index.js";
import type { NextEscrowDeadline } from "./src/index.js";

const now = new Date("2026-06-01T00:00:00.000Z");
const mk = (id: string, deadline: string) => {
  const e = new Escrow(id);
  e.dispatch("FUND", "initial deposit", 1000);
  e.setDeadline(deadline);
  return e;
};
const batch = [
  mk("a", "2027-01-01T00:00:00.000Z"),
  mk("b", "2026-06-15T00:00:00.000Z"),
  mk("c", "2026-07-01T00:00:00.000Z"),
];

const next: NextEscrowDeadline | undefined = nextEscrowDeadline(batch, now);
// next.escrow === batch[1] (id "b"); next.deadline === "2026-06-15T00:00:00.000Z"
// Arm one timer for next.deadline; when it fires, re-screen and expire
// via expireOverdueEscrows(batch, new Date()) — never expire blindly.
```


## FAQ (honest)

- **Is this a smart contract?**
  No. This is pure TypeScript with zero runtime dependencies, running on
  Node.js ≥ 20. It reproduces the *off-chain* transition rules from the
  ALLWEB3 portfolio case study. There is no Solidity, no EVM bytecode, and
  no on-chain state here.

- **Where does the fee formula come from?**
  From the case study's "Deterministic Fee Calculator & Escrow Preview":
  `deposit = creatorPool + baseFee × complexityMultiplier − loyaltyDiscount + oracleFee`.
  The golden vector (10,000 / 600 / 1.0 / −30 / +60 → 10,630) is asserted by
  `test/economics.test.ts`. It is the case study's formula, not a general
  pricing engine.

- **The case study anchors settlement in Chainlink + zk-SNARK + TEE
  verification. Where is that here?**
  It isn't — deliberately. "Verification" here is the `VERIFY_PASS` event:
  dispatching it is a caller trust decision. This repo does *not* verify
  oracle signatures, zero-knowledge proofs, or TEE attestations. A production
  build would have to gate `VERIFY_PASS` on those.

  What *is* supported is an auditable opt-in: `new Escrow(id, {
  requireVerifyEvidence: true })` makes `dispatch("VERIFY_PASS")` require a
  non-empty `evidence` reference (Chainlink request ID, zk proof commitment,
  TEE quote hash — passed via `DispatchOptions.evidence`) and records it
  verbatim on the audit entry, surviving `toJSON()`/`fromJSON()` round-trips.
  Evidence references are capped at `MAX_EVIDENCE_LENGTH` (32,768 characters,
  exported from the package entry): `dispatch()` and the snapshot/history
  parsers reject longer references outright, never truncating them.
  It turns "someone said pass" into "someone said pass, citing X" — the
  reference is auditable but still *not* verified by the library. The flag
  IS part of the snapshot (`requireVerifyEvidence`, written only when
  true): a restored escrow keeps enforcing the gate, a legacy snapshot
  without the field restores with the gate off, and an explicit
  `Escrow.fromJSON(snapshot, { requireVerifyEvidence: false })`
  overrides it. The CLI demo (`npm run demo`) walks the gate end to end on branch
  escrows: an evidence-free `VERIFY_PASS` is refused with state and
  history untouched, the same dispatch carrying an evidence reference is
  accepted and recorded verbatim, and a default escrow (flag off) keeps
  the pre-gate behavior. The demo's evidence reference is a fixed string,
  not a verified oracle response — the gate is a caller-side hook shape,
  not a claim that any real oracle or proof was checked.

- **What about the 5/9 multi-sig DAO arbitration?**
  Partially modeled: `DISPUTE` → `ARBITRATE_RELEASE` /
  `ARBITRATE_REFUND` / `ARBITRATE_SPLIT` are the arbitration outcomes, and `src/quorum.ts`
  models the *counting rule* of an M-of-N quorum (`createQuorum({ threshold,
  signers })`, idempotent `approve()`, `revoke()` before the threshold is
  reached, `hasQuorum()` — see the usage example
  in its JSDoc). Per-signer Ed25519 signature verification is opt-in (see
  below); that is verification of individual votes, not a threshold
  signature scheme or an on-chain multi-sig contract.
  `approvalLog()` records who approved and when
  (timestamps injectable via `QuorumConfig.now` for deterministic tests).
  The arbitration audit entry itself also carries the counted signer list
  (`quorum 5/9 [dao-1, dao-2, dao-3, dao-4, dao-5]`), so the history alone
  proves who approved even after the `Quorum` object is dropped.
  A `split` outcome divides the still-locked balance between creator and
  sponsor (`splitCents`, whole cents, summing exactly to the locked
  balance — fee on the creator leg per `settleArbitrationSplit`
  (float dollars) or its exact-cents twin
  `settleArbitrationSplitCents`) and
  lands in `RELEASED`; `buildSettlementReport` reports it with outcome
  `split`, reusing the `settleArbitrationSplitCents` math (fee on the
  creator leg only, sponsor leg refunded in full) and reading
  `splitCents` from the `ARBITRATE_SPLIT` audit entry — a missing or
  mismatched `splitCents` still refuses fail-closed, so a split escrow
  is never restated as a full release. The division itself is
  caller-asserted, not quorum-endorsed: the quorum endorses only the
  outcome `"split"` — a split-scoped quorum dispatches a 99/1 split as
  readily as 70/30 — and the report's sum check is an arithmetic
  guardrail, not approval of the division (see SECURITY.md).
  `approve()` also accepts an optional `evidence` reference — a
  vote-record link, governance proposal id, or attestation reference —
  carried on the log entry and the snapshot. Evidence is a caller
  assertion, exactly like `VERIFY_PASS` evidence: the quorum records
  it verbatim, never verifies that it is real, and counting is
  identical with or without it. Evidence is capped at 32,768
  characters (the same `MAX_EVIDENCE_LENGTH` ceiling as escrow
  history evidence), enforced at `approve()`, `approveSigned()`, and
  snapshot restore — oversized evidence is rejected, never truncated.
  Signer ids are capped at 256 characters (`MAX_ACTOR_LENGTH`):
  they are written verbatim into the approval log and snapshots, so
  they are audit data, unlike `RolePolicy` names, which are uncapped
  configuration.
  Opt-in signature verification is available: register Ed25519 public
  keys in `QuorumConfig.signerPublicKeys` and collect votes with
  `approveSigned(signerId, signature)` — each vote is verified against
  the canonical statement `escrow-quorum:approve:<signerId>` (exact
  bytes; see the exported `approvalStatement()` helper), or
  `escrow-quorum:approve:<signerId>:<statementContext>` when the
  quorum is configured with `statementContext` — a signature minted
  for one arbitration then cannot be replayed into another quorum
  configured with a different context, or with no context at all —
  and the log entry is marked `verified: true`.
  By default `dispatchArbitration` counts verified and unverified
  approvals identically — a plain claim releases the escrow once the
  threshold is reached. Pass `requireVerifiedApprovals: true` in the
  arbitration options to gate on signature-verified votes only: the
  threshold is re-counted from `verifiedApprovalCount()` /
  `verifiedApprovals()` (same expiry semantics as `hasQuorum()`), a
  short verified count throws
  `arbitration requires quorum: <verified>/<threshold> verified approvals`
  and leaves the escrow untouched, and the audit note records the
  verified count and verified signers only. `hasQuorum()` /
  `approvalCount()` / `approvals()` keep reporting the full count —
  the option changes only what the gate requires. A `verified` flag
  is signature authenticity, not arbitration fairness: it proves the
  signer held the key, not that the outcome is just; and a quorum
  restored from an unsigned snapshot reads 0 verified votes until its
  signers re-earn the flag with a fresh `approveSigned()`.
  A quorum can also be bound to one escrow — and, when pinned, one
  arbitration outcome — with `QuorumConfig.statementScope:
  { escrowId, outcome? }` (`outcome` is `"release"`, `"refund"`, or
  `"arbitration"`): the scope is minted into every signed statement,
  so a vote for escrow A cannot verify in a quorum scoped to escrow
  B, or for the other outcome, and `dispatchArbitration` refuses a
  quorum scoped to a different escrow or outcome before it checks the
  count. Without a scope the statement carries no escrow or outcome
  segment, exactly as a context-less statement carries no context.
  `approveSigned()` also accepts an optional single-use `nonce`,
  minted into the statement and consumed only when the signature
  verifies, so a captured (nonce, signature) pair cannot be
  re-submitted. Revoking a signature-verified approval tombstones
  the SHA-256 digest of its signature, so replaying that exact
  signature after the revoke is refused — Ed25519 signatures are
  deterministic, so re-signing the same statement mints identical
  bytes and is not a way back in; a fresh nonce is. Tombstones and
  consumed nonces are instance state, never written into the log or
  a snapshot.
  A failed verification throws and
  records nothing; a signer with no registered key cannot use
  `approveSigned()` at all, and non-Ed25519 or private keys are
  rejected at construction. Verified and unverified approvals count
  identically toward the threshold — the flag only records *how* the
  vote was proven. Two honest limits: without a configured
  `statementContext` or `statementScope` the statement binds the
  signer id only, not an escrow or outcome, so use one quorum per
  arbitration (the `dispatchArbitration` pattern) unless one of them
  is set — with either set, the same signer keys can vote in several
  arbitrations and the statement itself carries the binding. The
  recommendation is to give every escrow its own unique
  `statementContext` (the escrow id is the natural value): without
  one, a single captured signature verifies in any quorum that
  registers the same signer key and can count toward, and dispatch,
  two different escrows — pinned in
  `test/quorumNoContextCrossEscrowReuse.test.ts`, which records the
  default-configuration reuse as-is and the binding once distinct
  contexts are set; and an
  unsigned `restoreQuorum()` drops the recorded `verified` flags —
  the snapshot carries no signature to re-verify, so every restored
  approval is an unverified claim until a fresh `approveSigned()`
  re-earns the flag (the HMAC-signed envelope restore is the one
  exception: its MAC authenticates the snapshot, so the flags it
  carries survive).
  (`statementContext` and `statementScope` are configuration, not
  snapshot data: a restored quorum verifies new signatures under
  the restoring config's context and scope.)
  An optional `maxApprovalAgeMs` gives approvals a shelf life: past the
  window (boundary inclusive) they stop counting toward the threshold —
  `hasQuorum()` can fall back to false — but they stay in `approvalLog()`,
  and re-approving records a fresh timestamp; revoking an expired
  approval is allowed and removes its entries. The injected clock must
  return a finite number of milliseconds since the epoch: a `NaN`,
  `Infinity`, or non-number reading fails closed with
  `quorum: now must return a finite number of milliseconds since the epoch, got …`
  — at `approve()` / `approveSigned()` before anything is recorded, and
  at the counting reads (`hasQuorum()` / `approvalCount()` / `approvals()` /
  `remainingApprovals()`) instead of silently reporting the approvals as
  expired — so a bad clock can never silently lock the quorum at zero
  votes, and the audit log can never be poisoned with an unprintable
  timestamp (the same fail-closed contract as
  `SettlementEventDedupe.resolveNow`). A caller that needs to
  show how many votes are still missing reads `remainingApprovals()` —
  `Math.max(0, threshold - approvalCount())` from the same counted set,
  so expired approvals are excluded automatically and it reads 0 exactly
  when `hasQuorum()` is true; it is a pure read and needs no new snapshot
  field, so `snapshot()` / `restoreQuorum()` preserve it. `src/arbitration.ts` wires the two together:
  `dispatchArbitration(escrow, quorum, outcome)` refuses to dispatch until
  `hasQuorum()` is true and auto-records `quorum <approvals>/<threshold> [signer, …]`
  in the audit note — the counted signers, in approval-time order,
  deduplicated, with expired approvals excluded — so the history alone
  proves *who* approved, not just how many; a null or foreign escrow/quorum
  is refused first with a named `invalid dispatchArbitration: …` error
  (after the outcome check, before the quorum gate) instead of dying as a
  bare `TypeError`, and the escrow is left untouched. An optional final argument forwards retry-safety
  metadata to the arbitration entry — an injectable audit timestamp /
  actor (the same `at` / `actor` the plain dispatch accepts) plus an
  `idempotencyKey` (a repeated, e.g. timed-out, arbitration call with the
  same key is a pure no-op instead of an `invalid transition` failure;
  the key is consumed only by a *successful* dispatch — a below-threshold
  rejection never "uses it up", so the caller can gather approvals and
  retry) and an `expectedSeq` optimistic-concurrency guard (a stale seq
  raises `dispatch conflict` loudly instead of no-op'ing through the
  dedupe) — plus `requireVerifiedApprovals` to gate on signature-verified
  votes only (see the quorum FAQ entry above; the flag is consumed by
  the gate and never forwarded to the dispatch). A quorum's collected approvals can survive a
  process restart: `quorum.snapshot()` exports the full approval log
  plus the configuration it was collected under as plain JSON, and
  `restoreQuorum(config, snapshot)` restores it under strict
  validation (unknown signers, duplicate entries, bad timestamps,
  illegal evidence, and config mismatches are rejected; expiry keeps
  aging from the original
  timestamps, never refreshed by the restore). Unknown `QuorumConfig`
  keys fail closed too: `createQuorum` / `restoreQuorum` reject them
  (`quorum: unknown option "<key>"`) before any field is read, so a
  typo'd `maxApprovalAge` cannot silently disable the expiry window
  and a typo'd `threshhold` cannot silently leave the threshold at 1;
  `restoreSignedQuorumSnapshot` likewise rejects unknown restore
  options (only `now` is legal). When the snapshot
  crosses an untrusted boundary, wrap it instead in the HMAC-signed
  envelope: `exportSignedQuorumSnapshot(quorum, secret)` returns
  `{ v: 1, snapshot, mac }` (same envelope shape as the escrow signed
  snapshot), and `restoreSignedQuorumSnapshot(config, envelope, secret, opts?)`
  verifies the MAC in constant time before any snapshot parsing — a
  tampered approval (including a flipped `verified` flag), a wrong
  secret, or a smuggled extra field fails closed with no quorum
  produced, and a MAC-valid envelope whose snapshot is itself
  malformed still fails strict snapshot validation. The envelope can
  also carry an optional expiry (`{ expiresAt }` or `{ maxAgeMs, now? }`,
  covered by the MAC; restoring at exactly `expiresAt` still succeeds),
  and unknown export option keys fail closed: a typo'd `expiry` throws
  `Quorum: exportSignedQuorumSnapshot: unknown option "expiry"` instead
  of silently producing a never-expiring envelope. The secret is never
  written into the envelope — the MAC is
  integrity protection only, not encryption. The snapshot is an
  export format, not a built-in store, and restored approvals are
  still caller-persisted data: an unsigned `restoreQuorum()` drops
  the recorded `verified` flags — the snapshot carries no signature
  to re-verify, so every restored approval is an unverified claim
  until a fresh `approveSigned()` re-earns the flag; only the
  HMAC-signed envelope restore keeps them, because its MAC
  authenticates the snapshot. Two stored snapshots can be compared without
  hand-written field compares: `diffQuorumSnapshots(a, b)` reports
  only what moved — `thresholdChanged` / `signersChanged` (compared
  as a set, so a pure reorder is not a change) /
  `maxApprovalAgeMsChanged` (each with `from` / `to`), the approval
  set as `approvalsAdded` / `approvalsRemoved` / `approvalsModified`,
  and an always-present `approvalsChanged` master switch (identical
  snapshots diff to `{ approvalsChanged: false }`). An approval's
  identity is its signer id plus its timestamp, so an expired
  signer's re-approval is exactly one added entry (the old entry
  stays in the trail) and a late `verified` flag — `approveSigned()`
  upgrading a still-counted approval in place — is exactly one
  modified entry, never an add-plus-remove pair. Both inputs pass
  the same strict shape validation `restoreQuorum` applies (minus
  the config match, since the two snapshots may come from different
  configurations), so a malformed snapshot throws instead of being
  silently compared; the diff is pure and returns detached copies.
  There is still no key management and no DAO
  governance in this repo — recording approvals is a caller trust
  decision for plain `approve()` votes, exactly like `VERIFY_PASS`,
  while `approveSigned()` votes carry a verified Ed25519 signature
  over the canonical statement. Production would need the approvals
  wired to real key management.

- **How precise is the money math?**
  All amounts are rounded to cents (`round2`). New `dispatch("FUND", …)`
  amounts are normalized to cents at entry — no new dispatch can produce
  a sub-cent amount in the audit trail (legacy snapshots with sub-cent
  amounts are still accepted by the parsers, not re-normalized).
  Callers that already keep money as integer cents can skip float
  dollars entirely with `calculateDepositCents` (the recommended path):
  it takes and returns whole cents (`creatorPoolCents` /
  `baseFeeCents` / `loyaltyDiscountCents` / `oracleFeeCents`, the
  `complexityMultiplier` unchanged), applies the multiplier once and
  rounds a single time, half-up, to the nearest cent — so it agrees
  with `calculateDeposit` to the cent on the same inputs, with no
  `0.1 + 0.2` dust to mop up. The product and the sum are computed in
  exact `BigInt` (the multiplier is read as the rational named by its
  shortest decimal string, so `100¢ × 1.005` is exactly 101¢), and
  money inputs must be safe integers: a value past
  `Number.MAX_SAFE_INTEGER` fails at the input gate, and an exact
  result past the ceiling throws instead of returning a rounded-off
  amount. The golden vector is 1,063,000 cents.
  Non-integer, negative, non-safe-integer, or non-finite cent inputs
  fail fast, as do a non-positive multiplier, a negative deposit, and
  an overflowing computation (same error messages as the dollar version).

  The fee calculator's cents types (`src/feeCalculator.ts`,
  re-exported from the package entry) are one input/result pair,
  `FeeInputsCents` → `FeeBreakdownCents` (`calculateDepositCents`).
  Every money field is a whole number of cents; the multiplier stays
  a plain ratio, exactly as in the dollar `FeeInputs`. The result
  extends the inputs, so all five input fields come back echoed
  alongside the two computed ones:

  | Field | In/Out | Meaning |
  | --- | --- | --- |
  | `creatorPoolCents` | In, echoed out | Creator pool in integer cents, e.g. 1000000 for $10,000. |
  | `baseFeeCents` | In, echoed out | Base service fee in integer cents, e.g. 60000. |
  | `complexityMultiplier` | In, echoed out | Complexity multiplier, e.g. 1.0. A plain ratio, not cents; must be finite and positive. |
  | `loyaltyDiscountCents` | In, echoed out | Loyalty discount in integer cents, subtracted, e.g. 3000. |
  | `oracleFeeCents` | In, echoed out | Oracle verification fee in integer cents, added, e.g. 6000. |
  | `adjustedBaseFeeCents` | Out | `roundHalfUp(baseFeeCents * complexityMultiplier)`, rounded a single time to the nearest cent. |
  | `depositCents` | Out | `creatorPoolCents + adjustedBaseFeeCents - loyaltyDiscountCents + oracleFeeCents`. |

  Reading rules for the pair: the input gates run shape-first — a
  non-object or array `inputs` throws `calculateDepositCents: inputs
  must be an object, got …`, an unknown key (the dollar field names
  such as `creatorPool` included) throws `calculateDepositCents:
  unknown field "…"` before any value is consumed, each money field
  must be a finite non-negative safe integer (fractional, negative,
  `NaN`/`Infinity`, and past-`Number.MAX_SAFE_INTEGER` values all
  throw `<field> must be a finite non-negative integer number of
  cents`), and the multiplier must be finite and positive
  (`complexityMultiplier must be a finite positive number`). All
  five fields are required: a missing multiplier fails with that
  named error, while a missing money field currently surfaces as a
  `TypeError` (`Cannot convert undefined to a BigInt`) from the exact
  arithmetic rather than the named cents error, so supply every
  field. The multiplier is applied once and rounded a single time,
  half-up, in exact `BigInt` arithmetic — the multiplier is first
  read as the exact rational named by its shortest decimal string,
  so `100¢ × 1.005` is exactly 100.5¢ and rounds up to 101¢, where
  the dollar twin's float product sits a hair below the tie
  (`calculateDeposit` with baseFee 1.00 at 1.005 gives 1.00); on
  ordinary inputs the two calculators agree to the cent. A deposit
  that would go negative throws `deposit would be negative`, and an
  adjusted fee or deposit total past `Number.MAX_SAFE_INTEGER`
  throws `deposit computation overflowed: inputs too large` — the
  adjusted fee is checked before the sum, so an overflowing
  `baseFeeCents × complexityMultiplier` reports overflow even when a
  large discount would have made the deposit negative. The result
  is a fresh object; the caller's `inputs` is not mutated. Worked
  example: the golden vector — pool 1,000,000¢, base 60,000¢ at
  1.0x, loyalty −3,000¢, oracle +6,000¢ — gives
  `adjustedBaseFeeCents` 60,000 and `depositCents` 1,063,000, the
  dollar golden 10,630 at exactly x100.

  Integer cents can be rendered exactly for statements and
  reconciliation text with `formatMinorUnits` (`1,063,000` cents →
  `"10630.00"`: exactly two decimals, no thousands separator, no
  currency symbol, negative amounts keep a leading minus, `-0`
  formats as `"0.00"`), and parsed back with the strict
  `parseMinorUnits` (optional minus, at most 2 decimal places, no
  separators or scientific notation; `BigInt` arithmetic, so values
  past `Number.MAX_SAFE_INTEGER` throw instead of rounding, and
  `parseMinorUnits(formatMinorUnits(n)) === n` round-trips, including
  negatives). Both fail loudly outside the safe range: `formatMinorUnits`
  throws on a non-safe integer instead of printing float dust, and
  `parseMinorUnits` rejects an input carrying more than 19 digits before
  any parsing work, with a short fixed message; the other rejection
  messages quote at most the first 32 characters of the input, so an
  error can never embed an unbounded caller-supplied string. Both mirror the dataquest sibling's helpers.
  The settlement path has the same integer-cents form:
  `settleReleaseCents` / `settlePartialReleaseCents` /
  `settlePartialReleasesCents` / `settleRefundCents` take and return
  whole cents (`grossCents` / `releasedCents` / `depositCents`, the
  `proFeeBps` unchanged), round the fee a single time, half-up, in
  exact integer arithmetic (`BigInt`, so even a
  `Number.MAX_SAFE_INTEGER` gross stays exact) — and agree with the
  dollar helpers to the cent on the same inputs, except where the
  float version's dust flips a half-cent: gross 1.15 at 5000 bps fees
  0.57 in `settleRelease` but 58 cents exactly here, which is why the
  cents form is the recommended path for new callers. The dollar
  helpers stay unchanged for existing callers. The batch helper's
  cumulative guard compares against `grossCents - cumulative` instead
  of adding first, so a batch near the safe-integer ceiling cannot
  over-pay by float addition rounding either.

  The cents settlement types (`src/settlement.ts`, re-exported from the
  package entry) come in input/result pairs, one pair per helper.
  Every money field is a whole number of cents: inputs must be finite,
  non-negative safe integers (anything else throws
  `<field> must be a finite non-negative integer number of cents`),
  `proFeeBps` must be an integer in [0, 10000] (500 = 5%), and unknown
  input keys are rejected rather than ignored. The fee is
  `round(grossCents * proFeeBps / 10000)`, rounded once, half-up, in
  `BigInt` arithmetic. `referralCreditsCents` is optional everywhere
  it appears and defaults to 0; a net that would go negative throws
  `net payout would be negative`.

  `SettlementInputsCents` → `SettlementCents`
  (`settleReleaseCents`, full release):

  | Field | In/Out | Meaning |
  | --- | --- | --- |
  | `grossCents` | In, echoed out | Gross amount in integer cents, e.g. 1999 for $19.99. |
  | `proFeeBps` | In | Platform fee in basis points, charged on the whole gross. |
  | `referralCreditsCents` | In (optional), echoed out | Referral credits deducted from the net, in cents. |
  | `proFeeCents` | Out | The platform fee: half-up `round(grossCents * proFeeBps / 10000)`. |
  | `netCents` | Out | Creator net: `grossCents - proFeeCents - referralCreditsCents`. |

  `PartialSettlementInputsCents` → `PartialSettlementCents`
  (`settlePartialReleaseCents`, one tranche out of a locked gross):

  | Field | In/Out | Meaning |
  | --- | --- | --- |
  | `grossCents` | In | The locked gross the tranche is split out of, in cents. Not echoed in the result. |
  | `releasedCents` | In, echoed out | Amount released now, in cents; must not exceed `grossCents` (`releasedCents must not exceed grossCents`). |
  | `proFeeBps` | In | Platform fee in basis points, charged on the released amount only, never on the whole gross. |
  | `referralCreditsCents` | In (optional), echoed out | Referral credits deducted from this tranche's net, in cents. |
  | `proFeeCents` | Out | Fee on `releasedCents`, with the same half-up rounding as the full release. |
  | `netCents` | Out | Tranche net: `releasedCents - proFeeCents - referralCreditsCents`. |
  | `remainingCents` | Out | Still locked after this tranche: `grossCents - releasedCents`. |

  `PartialReleasesInputsCents` → `PartialReleasesCents`
  (`settlePartialReleasesCents`, a batch of tranches in one call):

  | Field | In/Out | Meaning |
  | --- | --- | --- |
  | `grossCents` | In, echoed out | The locked gross the batch settles against, in cents. |
  | `releasesCents` | In | Release amounts in order, in cents; each tranche settles against the balance still locked after the previous ones, and the cumulative total must not exceed `grossCents`. An empty array is a valid no-op batch. |
  | `proFeeBps` | In | Platform fee in basis points, charged on each released amount, never on the whole gross. |
  | `referralCreditsCents` | In (optional) | Referral credits for the batch, in cents, applied to the first tranche only. Non-zero credits with no releases throw instead of being silently dropped. |
  | `releases` | Out | Per-tranche ledger (`PartialSettlementCents[]`), in the order the releases were given; each entry's `remainingCents` is the balance still locked after that tranche. |
  | `totalReleasedCents` | Out | Sum of all tranches, in cents. |
  | `totalProFeeCents` | Out | Sum of the per-tranche fees, in cents. |
  | `totalReferralCreditsCents` | Out | The batch's referral credits as applied: the input value, or 0 for an empty batch. |
  | `totalNetCents` | Out | Sum of the per-tranche nets, in cents. |
  | `remainingCents` | Out | Still locked after the whole batch: `grossCents - totalReleasedCents`. |

  `RefundSettlementInputsCents` → `RefundSettlementCents`
  (`settleRefundCents`, full refund):

  | Field | In/Out | Meaning |
  | --- | --- | --- |
  | `depositCents` | In, echoed out | Locked deposit to return in full, in cents. |
  | `sponsorCents` | Out | Full deposit returned to the sponsor (depositor): always equal to `depositCents`. |
  | `creatorCents` | Out | Always 0: no creator payout on the refund path. |
  | `platformCents` | Out | Always 0: no platform fee is charged on the refund path. |
  | `referrerCents` | Out | Always 0: no referral credit is paid out on the refund path. |
  | `totalOutflowCents` | Out | Sum of the party amounts; equals `depositCents` when balanced. |
  | `balanced` | Out | True when `totalOutflowCents` equals `depositCents` exactly. Amounts pass through with no rounding, so a refund result is always balanced. |

  `ArbitrationSplitSettlementInputsCents` →
  `ArbitrationSplitSettlementCents` (`settleArbitrationSplitCents`,
  arbitrated split of the still-locked balance):

  | Field | In/Out | Meaning |
  | --- | --- | --- |
  | `grossCents` | In, echoed out | Still-locked balance to divide, in cents. |
  | `creatorCents` | In, echoed out | Creator's gross share of the locked balance, in cents; must not exceed `grossCents`. |
  | `proFeeBps` | In | Platform fee in basis points, charged on the creator share only. |
  | `referralCreditsCents` | In (optional), echoed out | Referral credits deducted from the creator net, in cents. |
  | `sponsorCents` | Out | Sponsor's share (refund, no fee): `grossCents - creatorCents`. |
  | `proFeeCents` | Out | Platform fee on the creator share only, half-up like the partial release. |
  | `creatorNetCents` | Out | Creator's net payout: `creatorCents - proFeeCents - referralCreditsCents`. |
  | `totalOutflowCents` | Out | Sum of the party amounts (creator net + fee + referral credits + sponsor share); equals `grossCents` when balanced. |
  | `balanced` | Out | True when `totalOutflowCents` equals `grossCents` exactly. The two shares sum to the gross by construction, so a split result is always balanced. |

  Finite-but-huge fee inputs that would overflow the deposit computation
  to `Infinity` are rejected: `calculateDeposit` throws
  `deposit computation overflowed: inputs too large` instead of returning
  `{ deposit: Infinity }`, which would poison every downstream settlement
  ledger. The release path has the same guard: `settleRelease` throws
  `settlement computation overflowed: inputs too large` when the fee or the
  net overflows (a 0 bps fee on a 1e308 gross would otherwise return
  `{ net: Infinity }`, since the negative check never fires on `Infinity`).
  The partial-release paths share that error: `settlePartialRelease`
  throws it when the delegated release overflows or when the remaining
  balance itself overflows (`round2(gross - released)` on a 1e308 gross
  with a smaller release), and `settlePartialReleases` throws it when
  its cumulative total or its per-tranche still-locked balance overflows
  the cent rounding — a batch that would over-pay on finite inputs still
  takes the separate cumulative route instead. The integer-cents
  helpers never reach that error: they take only safe integers, so a
  1e308-scale split is rejected at the input gate, and at
  `Number.MAX_SAFE_INTEGER` the split settles exactly and stays balanced.
  Unknown keys in fee or settlement inputs are rejected
  (`<fn>: unknown field "<name>"`) instead of being silently ignored, so a
  typo'd field can never quietly drop out of the math;
  `buildSettlementReport` applies the same rule to its own inputs, the
  `deposit` breakdown, and the nested `settlement` / `partialRelease`
  objects.
  Invariant tests assert fund conservation within ±1 cent. This is
  not big-decimal arithmetic and has not been audited.

- **Can I use this in production?**
  No. `Escrow` is in-memory with no built-in store (snapshots are a JSON
  export via `toJSON()`/`Escrow.fromJSON()`, not a database), no concurrency
  control beyond the single-process `expectedSeq` optimistic guard on
  `dispatch` (cross-process writers still need store-level
  compare-and-swap), idempotency keys that persist only inside each escrow's own
  snapshot (no shared/distributed store),
  `EXPIRE` is dispatched by the caller — there is an advisory deadline
  field plus `isOverdue()`/`expiredEscrows()` watchdog helpers and an
  `expireOverdueEscrows()` batch executor (which skips escrows with no
  legal `EXPIRE` edge instead of aborting the batch), but no
  background timer or auto-expiry — and there is no identity
  authentication: the opt-in `rolePolicy` RBAC is only a
  caller-supplied actor allowlist (the caller asserts the actor
  string; nothing verifies who they are).
  Reference and demo use only.

## Limitations (honest)

- **Off-chain reproduction only.** The case study anchors settlement in smart
  contracts (Chainlink + zk-SNARK + TEE verification, 5/9 Safe multi-sig
  arbitration). None of that is implemented here — this models the *rules*,
  not the chain.
- **Simplified roles.** This repo now has opt-in event-level RBAC
  (`rolePolicy`: a caller-supplied actor allowlist, persisted in
  snapshots) and an opt-in `requireActor` gate (every dispatch must
  name an actor; configuration only, never persisted), but real
  deployments still need identity authentication
  on top of it (the library cannot verify who an actor really is), a real deadline
  scheduler (this repo has an advisory deadline field with
  `isOverdue()`/`expiredEscrows()` watchdog helpers plus an
  `expireOverdueEscrows()` batch executor and a
  `nextEscrowDeadline()` scheduler helper that names the next due
  escrow, but no background
  timer or auto-expire), and a shared/distributed idempotency store
  (this repo's consumed keys persist only inside each escrow's own
  snapshot); the `Escrow` class is in-memory.
- **No durable queue.** `deliverSettlementWebhook` keeps no memory of
  failed deliveries, and the `SettlementWebhookOutbox` failure ledger
  is in-process only: a process that dies loses it unless it exported
  a snapshot first. The outbox itself never retries, but the opt-in
  `retrySettlementWebhookOutbox` runner re-delivers the pending pairs
  in-process (bounded rounds, exponential backoff, dead letters never
  retried) — it is still process-local and persists nothing, so a
  deployment that needs retries across restarts or processes must
  build them over shared storage (a database outbox table, a
  queue, …) instead.
- **Fee formula is the case study's**, not a general pricing engine: arbitrary
  fee schedules are out of scope.
- **Trust boundaries.** What the library enforces (money input validation,
  fail-closed constant-time webhook verification, strict snapshot validation,
  opt-in Ed25519 quorum signature verification) versus what stays the
  caller's responsibility (plain `approve()` quorum votes have no signature
  verification, webhook secret distribution, cents-rounding money
  math) is documented in [SECURITY.md](SECURITY.md) — every statement there
  is verifiable against the source.

## Webhooks

Settled escrows can be pushed to accounting/bookkeeping systems as signed
webhook notifications:

```ts
import {
  buildSettlementReport,
  buildSettlementWebhook,
  verifySettlementWebhook,
} from "escrow-state-machine-ts";

const report = buildSettlementReport({ /* escrowId, history, finalState, deposit, settlement */ });
const { payload, signature } = buildSettlementWebhook(report, { secret: process.env.WEBHOOK_SECRET! });
// POST payload as JSON with header `X-Signature: signature` (shape: `sha256=<hex>`).

// On the receiving end, verify over the raw body bytes:
const ok = verifySettlementWebhook(rawBody, receivedSignature, secret);
```

`payload` is `{ event: "escrow.settled", eventId, escrowId, outcome, releasePath?, deposit, currency?, parties, at }`,
derived entirely from the audit-backed settlement report. The comparison is
constant-time (`timingSafeEqual`); malformed signatures fail closed as
`false`, never throw.

The payload type is `SettlementWebhookPayload` (`src/webhooks.ts`). The
signature is computed over the whole canonical JSON body, so every field
present in the payload is signature-covered: changing, adding, or stripping
any of them fails verification. The two optional fields are omitted entirely
(never serialized as `undefined`) when they do not apply, which keeps the
legacy payload shape exact.

| Field | Type | Meaning | Signed |
| --- | --- | --- | --- |
| `event` | `"escrow.settled"` | Constant event name for every settlement notification. | Yes |
| `eventId` | `string` (at most `MAX_EVENT_ID_LENGTH`, 256 characters) | Unique delivery id and the receiver's deduplication key. By default it is derived deterministically from the report's settlement-evidence anchor (`settlement-<escrowId>-<terminalSeq>-<first 12 hex of terminalHash>`), so rebuilding the same settlement re-issues the same id; a report without an anchor falls back to a UUID. Retries always reuse the original id. | Yes |
| `escrowId` | `string` | The settled escrow's id, copied from the settlement report. | Yes |
| `outcome` | `SettlementOutcome`: `"released"` \| `"refunded"` \| `"expired"` \| `"split"` \| `"partially-released"` | Settlement outcome, copied verbatim from the report, including `"partially-released"` for a still-funded escrow reported on one released slice. | Yes |
| `releasePath?` | `string`, optional | How a `released` settlement was reached (for example `"VERIFY_PASS → RELEASE"` or `"DISPUTE → ARBITRATE_RELEASE"`), copied verbatim from the report. Present only when the outcome is `released` and the report carries a path; omitted entirely otherwise. | Yes, when present |
| `deposit` | `number` | Locked deposit total accounted for by the report (`deposit.deposit`). | Yes |
| `currency?` | `string`, optional (3-letter uppercase ISO 4217 code) | Currency code copied verbatim from the report, present only when the report was built with one. A label only; no conversion is performed anywhere. | Yes, when present |
| `parties` | `Array<{ party: PartyRole; inflow: number; outflow: number; net: number }>` | Per-party ledger rows copied from the report. `PartyRole` is `"sponsor"` \| `"creator"` \| `"platform"` \| `"referrer"`. | Yes |
| `at` | `string` (ISO 8601) | Timestamp of when the payload was built. The freshness gates (`maxAgeMs`, `maxFutureSkewMs`) measure from this value. | Yes |

The signed envelope returned by `buildSettlementWebhook` is
`SettlementWebhook`: `{ payload, signature, keyId? }`, where `signature` is
`sha256=<hex>` on the HMAC path or `ed25519=<base64>` on the Ed25519 path,
and `keyId` is present only on the Ed25519 path (delivery sends the same
value as the `X-Key-Id` header).

Build options (`BuildWebhookOptions`, `src/webhooks.ts`). Unknown option
keys throw a configuration error before anything is signed.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `secret` | `string \| Buffer` | — (required unless `signingKey` is given) | HMAC-SHA256 secret; must be non-empty. Exactly one of `secret` and `signingKey` must be present; passing both or neither is a configuration error. |
| `signingKey` | `SettlementWebhookSigningKey` (`{ keyId: string; privateKey: KeyObject }`) | — (absent means the HMAC path) | Opt-in Ed25519 signing key: `keyId` must be a non-empty string and `privateKey` an Ed25519 private `KeyObject`. Mutually exclusive with `secret`. Only the `keyId` travels with the webhook; the private key is never copied into the payload. |
| `now` | `Date \| string` | Real clock (`new Date()`) | Payload `at` timestamp. Inject a fixed value for deterministic signatures; an invalid timestamp throws. |
| `eventId` | `string` | Derived anchor id, or a UUID when the report has no anchor | Payload `eventId` override. Must be a non-empty string of at most 256 characters. |

Verify options (`VerifyWebhookOptions`, `src/webhooks.ts`). The bare
string/Buffer third argument is the single-secret form. Unknown option keys
throw a configuration error before the signature is compared, and every
gate below runs only after the signature matches, so a forgery fails on the
signature and never reaches a gate.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `secrets` | `(string \| Buffer)[]` | — (required unless an Ed25519 credential is given) | Candidate HMAC secrets for rotation windows; must be a non-empty array of non-empty secrets. The first candidate whose HMAC matches wins, so order is a performance preference, never a security one. Composes with one Ed25519 shape (`publicKey`, or `keyResolver` + `keyId`) for dual-credential migration. |
| `maxAgeMs` | `number` | Unset (signature-only verification) | Maximum payload age in milliseconds, from `payload.at` to `now`. A verified payload older than the window returns `false`; the boundary is inclusive (an age exactly equal to `maxAgeMs` passes). Must be a finite non-negative number, else a configuration error throws. |
| `maxFutureSkewMs` | `number` | Unset (future timestamps unbounded) | Maximum tolerated future skew in milliseconds, from `now` to `payload.at`. A verified payload further in the future returns `false`; the boundary is inclusive. Must be a finite non-negative number, else a configuration error throws. Together with `maxAgeMs` it forms a two-sided freshness window; neither replaces deduplication on `eventId`. |
| `requireEventId` | `boolean` | `false` | When `true`, a verified payload whose `eventId` is missing, not a string, or empty returns `false` (an unparseable string body fails the same way, never throws). |
| `now` | `number` (epoch milliseconds) | `Date.now()` | Receiver clock for the freshness gates. Inject a fixed value in tests. |
| `publicKey` | `KeyObject` (Ed25519 public key) | — | Single-key Ed25519 verification for `ed25519=` signatures. Mutually exclusive with `keyResolver`; a non-KeyObject or non-Ed25519-public value throws a configuration error. |
| `keyResolver` | `(keyId: string) => KeyObject \| undefined` | — | Per-`keyId` Ed25519 public-key lookup, called with `keyId`. An unknown id, a bad return value, or a resolver that throws all fail closed as `false`; a non-function value throws a configuration error. Mutually exclusive with `publicKey`. |
| `keyId` | `string` | — | The `X-Key-Id` header value (or the built webhook's `keyId`). Required in effect with `keyResolver`: absent, verification returns `false`. Present without a resolver it throws, except alongside `publicKey` + `expectedKeyId`, where it is the observed header value checked against the pin. Must be a non-empty string when present. |
| `expectedKeyId` | `string` | — (no pin) | Pins the one signing-key id this receiver accepts. After an Ed25519 signature matches, `keyId` must equal this value or verification returns `false`; a missing `keyId` fails closed the same way. The HMAC path has no key id and is unaffected. Must be a non-empty string when present. |

`verifySettlementWebhookStrict` takes the same options and switches the
three gates on by default: `maxAgeMs` defaults to
`STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS` (300,000 ms),
`maxFutureSkewMs` to `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS`
(60,000 ms), and `requireEventId` to `true`. Each default is overridable
per field, but explicitly disabling a freshness window while also setting
`requireEventId: false` throws, so strict cannot be quietly downgraded to
signature-only verification.

**Ed25519 public-key signing (opt-in).** When receivers verify against a
published public key instead of a shared secret, pass a signing key
instead of a secret — the two paths are mutually exclusive:

```ts
import { generateKeyPairSync } from "node:crypto";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const { payload, signature, keyId } = buildSettlementWebhook(report, {
  signingKey: { keyId: "ed-key-2026-12", privateKey },
});
// signature is `ed25519=<base64>` (raw 64-byte signature, base64-encoded);
// delivery sends the keyId as the `X-Key-Id` header.
const ok = verifySettlementWebhook(rawBody, signature, { publicKey });
// or resolve per keyId: verifySettlementWebhook(rawBody, signature,
//   { keyResolver: (id) => keys.get(id), keyId: receivedKeyId });
```

The signature covers exactly the same canonical body bytes as the HMAC
path, so a receiver can verify either scheme over the same payload. An
unknown `keyId` fails closed as `false`, never throws; a `sha256=`
signature verified with only a public key (or an `ed25519=` signature
with only a secret) fails closed the same way. Opt-in key pinning: pass
`{ expectedKeyId: "ed-key-2026-12" }` to pin the one signing key this
receiver accepts — after the signature matches on the Ed25519 path, the
webhook's `keyId` (the `X-Key-Id` header value, passed as `keyId`) must
equal it, or verification returns `false`; a missing `keyId` fails closed
the same way, so a sender holding two registered keys cannot have either
one accepted. With `{ publicKey }`, pass the observed header value as
`keyId` alongside the pin. The HMAC path has no key id to bind and is
unaffected. `verifySettlementWebhookStrict`
accepts the same `publicKey` / `keyResolver` / `keyId` options.

**Dual credentials for an HMAC → Ed25519 migration (opt-in).** While
senders migrate from the shared secret to Ed25519 signing, pass the
rotation list together with one Ed25519 shape — `{ secrets, publicKey }`
or `{ secrets, keyResolver, keyId }` — to accept either scheme in a
single call:

```ts
// The sender still signs one way or the other per notification;
// the receiver accepts both while the migration runs.
const ok = verifySettlementWebhook(rawBody, signature, {
  secrets: [newSecret, oldSecret],
  publicKey,
});
```

The signature's scheme prefix selects the one path attempted, so a
`sha256=` signature is tried only against the HMAC candidates and an
`ed25519=` signature only against the Ed25519 key — the other credential
can never rescue a wrong-scheme signature — and the freshness /
`eventId` gates still run once, after whichever path matched. A dual
call is two alternative credentials for one signature, not two
signatures that must both pass, and never a double signature. The
single-secret overload (a bare string/Buffer third argument) does not
compose with an Ed25519 shape; the migration shape is always the
rotation list. `verifySettlementWebhookStrict` passes dual credentials
through unchanged, with its three gates on by default. The
`expectedKeyId` pin binds the Ed25519 leg of a dual call the same way
(the HMAC leg has no key id to bind and is unaffected). Key
distribution is the caller's responsibility: the sender keeps the private
key and publishes the public key (or its `keyId` → public-key mapping)
out of band — a public key is not a secret, but a receiver that resolves
keys from an untrusted directory can be pointed at an attacker's key, so
the mapping itself must come from a source the receiver trusts. The
batch build (`buildSettlementWebhooks`) and fan-out delivery
(`deliverSettlementWebhookToMany`, per-endpoint `signingKey`) accept the
same opt-in; an endpoint with neither credential fails as its own
per-endpoint result, never blocking the others.

`releasePath` is present only on `released` payloads: it is the report's
release path copied verbatim (e.g. `"VERIFY_PASS → RELEASE"` for the normal
path, `"DISPUTE → ARBITRATE_RELEASE"` for an arbitration release), so a
receiver can route arbitration settlements to manual review without
re-querying the settlement report. `refunded`/`expired` payloads omit the
key entirely. It sits between `outcome` and `deposit` in the canonical key
order and is covered by the signature — tampering with or stripping it
fails verification.

`currency` is present only when the report was built with one: it is the
report's `currency` copied verbatim (e.g. `"USD"`), sits after `deposit`
in the canonical key order, and is covered by the signature — changing
it or stripping it fails verification. Reports built without a currency
keep the legacy payload shape exactly. The code is a label only: no
conversion is performed anywhere. The CSV export carries it too:
`renderReportCsv` writes the code into a `currency` column on every row
(empty when the report was built without one), so a multi-currency
bookkeeping import can tell USD rows from EUR rows, and
`parseSettlementReportCsv` reads it back.

`eventId` is the receiver's idempotency key: for a report built by
`buildSettlementReport` from a hash-chained history, the default is derived
deterministically from the report's settlement-evidence anchor
(`settlement-<escrowId>-<terminalSeq>-<first 12 hex of terminalHash>`), so
rebuilding the same settlement re-issues the same `eventId` and a receiver
deduplicating on it drops the rebuild instead of booking the settlement
twice; a report without an anchor (hand-built, or built from a legacy
hashless history) still gets a fresh UUID v4. Inject your own via
`BuildWebhookOptions.eventId` to override either default (for deterministic
tests, or a short id when the derived one would exceed the length cap),
and the signature covers it, so tampering with it fails verification.
Retries of the same notification reuse the original `eventId`; two
independent settlements never share one. An `eventId` longer than
`MAX_EVENT_ID_LENGTH` (256 characters) is rejected wherever it can enter
the system — the build, `SettlementEventDedupe.checkAndRecord`, and
`SettlementWebhookOutbox.recordAttempt`, plus both snapshot restores —
never truncated, since truncation would change the deduplication key.
The default UUID is 36 characters, so the cap leaves orders of magnitude
of headroom; a caller that needs a longer reference should store it
out-of-band and deduplicate on a short id. Store seen `eventId`s on the
receiving end and drop duplicates — that is how you tell "retry re-send"
apart from "second settlement":

```ts
import { SettlementEventDedupe } from "escrow-state-machine-ts";

const dedupe = new SettlementEventDedupe({ ttlMs: 24 * 60 * 60_000 }); // defaults: 1h TTL, 10_000 entries
// in the webhook handler, after verifySettlementWebhook(rawBody, sig, secret):
if (dedupe.checkAndRecord(payload.eventId)) {
  return { status: 200, note: "duplicate delivery" };
}
// ... process the settlement exactly once
```

For a whole batch, `buildSettlementWebhooks(buildSettlementReports(inputs), { secret })` pipes the batch report results straight into signed webhooks — one `{ escrowId, webhook }` per settled escrow, an `{ escrowId, error }` per failed entry (forwarded untouched, never blocking later entries), a shared secret and `now`, and a distinct `eventId` per settlement via `eventIdFactory` (default `crypto.randomUUID()`), so receivers deduplicating on `eventId` never drop a settlement as an apparent duplicate. A factory bug that repeats an `eventId` is caught in the batch itself: the later report fails as `{ escrowId, error }` with a `duplicate eventId` message, is never signed, and does not block later reports — only successfully signed ids are recorded, so a report whose build fails never claims its id. A repeated `escrowId` in the batch is the one exception to per-entry isolation, mirroring `buildSettlementReports`: it aborts the whole batch with an error naming the duplicate id(s) and produces no webhooks, since two signed webhooks with different `eventId`s for one settlement would look like two different settlements to a receiver deduplicating on `eventId`. The two exported batch types are tabulated under Batch webhook build types below.

Option typos fail closed on the build side too: `buildSettlementWebhook` and `buildSettlementWebhooks` scan their options against their known keys (`secret`, `signingKey`, `now`, `eventId` / `secret`, `signingKey`, `now`, `eventIdFactory`) before any signing, and an unknown key throws `cannot build settlement webhook(s): unknown option "<key>"`. A typo'd `secrett` is therefore reported as itself instead of surfacing as a bare `TypeError` on the missing secret, and a typo'd `eventIdFactory` can never silently fall back to the default `randomUUID` factory. A missing or non-string/Buffer `secret` likewise throws a configuration error, never a bare `TypeError`.

#### Batch webhook build types

`BuildSettlementWebhooksOptions` and `BuildSettlementWebhooksResult`
(`src/webhooks.ts`, re-exported from the package entry) are the option
and result types of `buildSettlementWebhooks(results, options)`. The
input is the `readonly SettlementReportResult[]` list
`buildSettlementReports` returns (hand-assembled entries in the same
shape work too); the output is one result per input entry, in input
order. The split that matters is call-level versus per-report failure:
a caller bug in the options, a non-array input, or a repeated
`escrowId` throws for the whole batch before anything is signed,
while an already-failed input entry, a structurally broken report, or
a bad `eventIdFactory` return fails as that entry's own
`{ escrowId, error }` result and never blocks later entries.

`BuildSettlementWebhooksOptions` has exactly four fields, and an
explicit `undefined` counts as absent for each of them:

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `secret` | `string \| Buffer` | — (required unless `signingKey` is given) | HMAC-SHA256 secret shared by every webhook in the batch. Exactly one of `secret` and `signingKey` must be present: passing both throws `cannot build settlement webhooks: pass either 'secret' or 'signingKey', not both` (checked before the `signingKey` shape), and passing neither, or a non-string/non-`Buffer` secret, throws `cannot build settlement webhooks: signing secret must be a string or Buffer`. An empty string or zero-length `Buffer` passes that type check and then throws the shared single-build wording `cannot build settlement webhook: signing secret must not be empty`. |
| `signingKey` | `SettlementWebhookSigningKey` (`{ keyId: string; privateKey: KeyObject }`) | — (absent means the HMAC path) | Opt-in Ed25519 key for the whole batch: every webhook is signed under this one key, each built webhook carries the same `keyId`, and each signature is `ed25519=<base64>`. Validated up front, before any report is attempted: a non-object/array value, an empty or non-string `keyId`, a non-`KeyObject` `privateKey`, or a `privateKey` that is not an Ed25519 private key each throws its named `cannot build settlement webhook: signingKey…` configuration error. |
| `now` | `Date \| string` | Per-build real clock | Payload `at` timestamp. A supplied value is passed unchanged to every single build, so all payloads in the batch share the same `at` (`new Date(now).toISOString()`). When absent, each attempted report's single build reads the real clock at its own build time, so `at` values can differ by a millisecond across the batch; the batch is not pinned to one resolved instant. An invalid value throws call-level: `cannot build settlement webhooks: invalid 'now' timestamp`. |
| `eventIdFactory` | `() => string` | `crypto.randomUUID()` per report | Per-report `eventId` strategy: called once per report-carrying entry, in input order, and its return value becomes that report's `eventId` through the single-build validation — a non-string or empty return fails only that report with `'eventId' must be a non-empty string for <escrowId>`, and a return longer than `MAX_EVENT_ID_LENGTH` (256 characters) with `'eventId' must be at most 256 characters, got <n> for <escrowId>`. A non-function value throws call-level: `cannot build settlement webhooks: 'eventIdFactory' must be a function`. A factory that throws fails only its report (the thrown `Error`'s message, or `String(err)` for a non-`Error`). Runtime quirk, unreachable for typed `() => string` callers: a factory returning `undefined` is treated by the single build as no override, so the first such report signs under its derived default id (anchor-derived, or a UUID) and `undefined` is recorded as issued, making a second `undefined` return fail as `duplicate eventId "undefined" in batch`. |

Unknown option keys fail closed against the same four-field
allowlist: the scan runs first among the call-level validations, so a
typo'd `eventIdFactor` throws
`cannot build settlement webhooks: unknown option "eventIdFactor"`
before the input array or the credential is even read, and never
silently falls back to the default `randomUUID` factory. The options
argument itself is required: TypeScript callers cannot omit it, and
at runtime a missing or `null` options value throws a bare
`TypeError` reading `signingKey` — the configuration-error wordings
above cover the field-level failures, not a missing options object.

`BuildSettlementWebhooksResult` is a discriminated union of two arms,
`{ escrowId, webhook }` and `{ escrowId, error }`:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `escrowId` | `string` | Always | The input entry's `escrowId`, copied verbatim; a malformed entry with no string `escrowId` reports `"unknown"` here. The built webhook's `payload.escrowId` comes from the report itself: the two agree for `buildSettlementReports` output, and can differ only for a hand-assembled entry whose `escrowId` disagrees with its report. |
| `webhook` | `SettlementWebhook` | Only on the success arm | The signed webhook exactly as the single build returns it: `{ payload, signature, keyId? }`, with `sha256=<hex>` on the HMAC path and `ed25519=<base64>` plus the batch `keyId` on the Ed25519 path. The key is absent (reads `undefined`) on the error arm. |
| `error` | `string` | Only on the error arm | This entry's failure message (see the reading rules below). The key is absent (reads `undefined`) on the success arm. |

Exactly one arm per result, and `results.length` always equals the
input length when the call returns at all.

Four reading rules complete the contract. Call-level validation order
is fixed: the unknown-key scan, then the input-is-an-array check
(`cannot build settlement webhooks: results must be an array`), then
the credential exactly-one and shape checks, then the
factory-is-a-function check, then the `now` validity check, and only
then the duplicate-`escrowId` scan. That scan considers string
`escrowId`s only — a malformed entry with no string id keeps its
per-entry failure and is never counted as a duplicate — names every
distinct duplicate id quoted
(`buildSettlementWebhooks: duplicate escrowId "a", "b" in batch: escrowIds must be unique within a batch …`),
and aborts before the factory is ever called, so no webhook is
signed. An empty input returns `[]` only after the call-level checks
pass: an empty secret with an empty input still throws. Per entry,
an input that carries no report (not an object, or a missing/falsy
`report`) forwards its non-empty string `error` untouched, or fails
with `cannot build settlement webhook: missing settlement report`
when it has no usable error; a forwarded entry never calls the
factory, consumes no `eventId`, and claims none. A report-carrying
entry calls the factory once, is checked against the `eventId`s
already issued (successfully signed) in this batch before signing —
a duplicate fails unsigned as
`duplicate eventId "<id>" in batch: eventIds must be unique within a batch`
and later entries are still attempted — and then goes through the
single build, whose failures (a broken report shape, a bad factory
value, an invalid currency) are caught as that entry's `error`. Only
successfully signed ids are recorded as issued: a failed build never
claims its `eventId`, so a later report may legitimately reuse that
value. The input list, its entries, and the reports are only read,
never mutated. Rebuild semantics differ from the single build: the
factory supplies every id, so the single build's deterministic
anchor derivation does not run here (the runtime `undefined` quirk
above aside), the default batch mints a fresh UUID per report, and
rebuilding the same batch re-issues fresh ids that a receiver
deduplicating on `eventId` treats as new settlements — rebuild a
single report with `buildSettlementWebhook` when the same derived
`eventId` must be re-issued. Honest limit: this builds signed
payloads only; nothing is POSTed, queued, or retried here — delivery
is `deliverSettlementWebhook` per built webhook.

```ts
import { buildSettlementReports, buildSettlementWebhooks } from "./src/index.js";
import type {
  BuildSettlementWebhooksOptions,
  BuildSettlementWebhooksResult,
} from "./src/index.js";

let n = 0;
const batchOpts: BuildSettlementWebhooksOptions = {
  secret: process.env.WEBHOOK_SECRET!,
  now: "2026-12-16T00:00:00.000Z", // one shared `at` for the whole batch
  eventIdFactory: () => `evt-batch-${++n}`, // evt-batch-1, evt-batch-2, …
};

const batch: BuildSettlementWebhooksResult[] = buildSettlementWebhooks(
  buildSettlementReports(inputsList), // inputsList: SettlementReportInputs[]
  batchOpts,
);
// batch[i] answers inputsList[i]: exactly one of webhook / error is set.
for (const entry of batch) {
  if (entry.webhook) {
    // deliver entry.webhook (payload + signature) for entry.escrowId
  } else {
    // log entry.escrowId + entry.error; later entries were still attempted
  }
}
```

A hand-built report is validated before it is signed: `buildSettlementWebhook` (and the batch and fan-out paths, which share the same payload builder) checks that the report is an object with a non-empty-string `escrowId`, an `outcome` in the `SettlementOutcome` union (`released`, `refunded`, `expired`, `partially-released`), an object `deposit` with a finite non-negative `deposit`, and an array `parties` whose entries are objects with finite `inflow`/`outflow`/`net`. A malformed report throws a `cannot build settlement webhook: …` configuration error before anything is signed, so it can neither crash the signer with a bare `TypeError` nor ship a signed webhook whose figures are nonsense. Reports built by `buildSettlementReport` always pass this check.

`checkAndRecord(eventId)` returns `false` on first sighting and `true`
for a repeat within the TTL ("true = is a replay"); at exactly `ttlMs`
the record has expired and the id counts as unseen again, and a
duplicate hit never extends the window.
A first sighting is stamped at the latest time the store has observed,
never earlier: if the clock jumps backwards (NTP correction, a VM
restore), an id recorded during the rewind keeps its nominal TTL
instead of expiring early, and a restart restores the same floor from
the snapshot — the rewind shortens no window and retains no entry past
its TTL. At capacity, expired entries
are reclaimed before the least recently seen entry is evicted.
Illegal configuration (`ttlMs` not a positive finite number,
`maxEntries` not a positive integer) throws at construction, and an
unknown option key throws `SettlementEventDedupe: unknown option
"<key>"` before any field is read — a typo'd `ttl` is reported as
itself instead of silently falling back to the 1-hour default and
widening the replay window the caller thought it had narrowed.
An empty, non-string, or overlong (longer than `MAX_EVENT_ID_LENGTH`)
`eventId` throws instead of silently passing.
`size` and `stats()` (`{ size, hits, misses, evictions }`) expose
observability, and `clear()` resets both.

`stats()` returns a `SettlementEventDedupeStats` observability snapshot
with exactly these four fields, in this order:

| Field | Meaning |
| --- | --- |
| `size` | Live (unexpired) entries tracked, computed against the dedupe's clock — the same reading as the `size` getter. Expired records still sitting in the store do not count. |
| `hits` | `checkAndRecord` calls whose `eventId` was already recorded within the TTL (duplicates/replays). |
| `misses` | `checkAndRecord` calls whose `eventId` was unseen and got recorded — including an id whose previous record had expired, because expiry means "unseen". |
| `evictions` | Entries dropped while making room for a new entry: expired-entry reclamation and LRU eviction both count, one per dropped entry. |

Four reading rules pin the counters down. Every successful
`checkAndRecord` increments exactly one of `hits`/`misses`, so
`hits + misses` always equals the successful call count (a rejected
call — an empty or overlong `eventId` — moves no counter). An expired
id's delete-and-re-record inside `checkAndRecord` is part of the miss
path, never an eviction, even at capacity; and reclamation stops as
soon as one slot is free, leaving any other expired entries in place
for a later call. Idle expiry moves nothing by itself: `size` drops
as records age out, but `hits`/`misses`/`evictions` stay frozen until
a recording call actually prunes. The counters are process-local
observability only — they are not part of `exportSnapshot()` or the
signed envelope, a restored store starts them at zero, and load-time
drops (expired or over-capacity snapshot entries) are not counted as
`evictions`. `stats()`, `size`, and `has()` are pure reads, the
returned object is a detached copy, `clear()` zeroes all four fields,
and a non-finite clock reading makes `stats()` throw the same
configuration error as the other clock reads instead of reporting a
snapshot computed against `NaN`. For a read-only question —
"have I seen this `eventId`?" asked before the signature is verified,
e.g. for logging or metrics — use `has(eventId, now?)`: it returns
`true` when the id was recorded within the TTL and `false` otherwise,
without recording anything, so a forged delivery probed before
verification cannot make the later genuine delivery look like a
duplicate. It never refreshes LRU recency, never reclaims expired
entries, and never moves the `hits`/`misses`/`evictions` counters; an
expired id reads `false` (the TTL boundary matches `checkAndRecord`),
and an empty, non-string, or overlong `eventId` throws the same way.
An explicit `now` (milliseconds since the epoch) overrides the
injected clock for that one probe. Honest limit: the store is
single-process and in-memory only — two receiver processes cannot see
each other's records, so a multi-process receiver must deduplicate
over shared storage (a database unique constraint, Redis, …) instead.

A single process can still carry its ids across its own restart:
`exportSnapshot()` returns a detached, JSON-serializable
`SettlementEventDedupeSnapshot` of the entries still live against the
store's clock, and `SettlementEventDedupe.restore(snapshot, opts)`
(alias `fromSnapshot`) rebuilds a store from it:

```ts
// before shutdown:
persist(JSON.stringify(dedupe.exportSnapshot()));
// at startup:
const dedupe2 = SettlementEventDedupe.restore(JSON.parse(saved), { ttlMs: 24 * 60 * 60_000 });
```

`SettlementEventDedupeSnapshot` has exactly two fields, in this
order:

| Field | Meaning |
| --- | --- |
| `v` | Snapshot format version, the literal `1`. Restore rejects any other value — including a missing `v` — as an unsupported version instead of guessing. |
| `entries` | The recorded ids as `[eventId, seenAtMs]` pairs in LRU order, least recently seen first. Only entries still live at export time are included. |
| `entries[i][0]` (`eventId`) | The deduplication key, verbatim. Restore requires a non-empty string of at most `MAX_EVENT_ID_LENGTH` (256) characters; anything else is rejected by entry index. |
| `entries[i][1]` (`seenAtMs`) | The id's original first-seen time in milliseconds since the epoch — the same unit as the `now` clock — not the export time. Restore requires a finite, non-negative number. |

Four reading rules pin the snapshot down. **Export is live-only and
detached.** `exportSnapshot()` keeps an entry only while
`now - seenAtMs < ttlMs` against the exporting store's clock, so an
id exactly one TTL old is already gone from the export; the returned
object and every pair in it are fresh copies, and a non-finite clock
reading throws instead of exporting an empty snapshot that would
silently discard live ids. The pair order is recency order, not
timestamp order: a duplicate hit refreshes an id's LRU position
while keeping its original `seenAtMs`, so a recently re-seen old id
can sit behind a younger one. **Restore validates shape strictly,
then applies the new store's configuration.** A non-object snapshot,
an unknown top-level field, a `v` other than `1`, a non-array
`entries`, or a malformed pair (not a two-element pair, an
empty/non-string/overlong `eventId`, a non-finite or negative
`seenAtMs`) throws `SettlementEventDedupe: invalid snapshot: …`
instead of silently disabling deduplication. The snapshot carries
no configuration of its own — `ttlMs`, `maxEntries`, and `now` all
come from the restore options, validated exactly like the
constructor's — so the same snapshot restored under a shorter TTL
keeps fewer ids. **TTLs keep counting from `seenAtMs`; restore never
grants a fresh window.** An entry whose TTL already ran out against
the restoring clock (`now - seenAtMs >= ttlMs`) is dropped at load,
duplicate ids collapse to their last occurrence (position and
timestamp), and if the survivors exceed `maxEntries` the oldest by
`seenAtMs` are evicted first, ties breaking by snapshot order. The
`hits`/`misses`/`evictions` counters are not part of the snapshot: a
restored store starts them at zero, and the load-time drops above
are not counted as `evictions`. Restore also seeds the monotonic
clock floor from the kept timestamps, so a restart onto a rewound
clock cannot backdate new records before the latest time the
snapshot already recorded. **The plain form is structural validation
only.** A hand-built snapshot with well-formed pairs restores
silently, invented ids included — an invented id then blocks the
genuine delivery as an apparent duplicate, and a deleted id reopens
its window — because the snapshot itself carries no integrity
protection: it has no `mac` and no `expiresAt` field (restore
rejects both as unknown fields), and the signed envelope below is
the authenticated form of exactly this snapshot, wrapping it
unchanged and verifying its MAC before any snapshot parsing. The
two forms reject each other, so a signed restore cannot silently
downgrade to this trusted-configuration path. Worked example, with
`ttlMs: 1000` on a fixed clock: record `A` at t=0 and `B` at t=100,
then re-deliver `A` at t=200 — the hit moves `A` behind `B` but
keeps its t=0 stamp — so exporting at t=500 yields
`{ v: 1, entries: [["B", 100], ["A", 0]] }`; restoring that at
t=1000 drops `A` (exactly one TTL old) and keeps `B` with 100 ms of
its window left. The snapshot bridges one process across its own
restart only; two processes restoring the same snapshot afterwards
diverge, and ids recorded by one are invisible to the other, so it
is not a substitute for shared storage.

The unsigned snapshot above is trusted configuration: anyone who can
rewrite the persisted file can delete a consumed `eventId` (a retried
duplicate settlement is then processed a second time) or inject a
forged one (a legitimate settlement is then dropped as an apparent
duplicate). When the persisted file is not fully trusted, use the
signed envelope instead — `exportSignedSnapshot(secret)` returns
`{ v: 1, snapshot, mac }` with `mac` = HMAC-SHA256 over the canonical
JSON of the snapshot, and
`SettlementEventDedupe.restoreSignedSnapshot(envelope, secret, opts)`
(alias `fromSignedSnapshot`) verifies it before restoring:

```ts
// before shutdown:
persist(JSON.stringify(dedupe.exportSignedSnapshot(process.env.DEDUPE_SNAPSHOT_SECRET!)));
// at startup:
const dedupe2 = SettlementEventDedupe.restoreSignedSnapshot(JSON.parse(saved), process.env.DEDUPE_SNAPSHOT_SECRET!, { ttlMs: 24 * 60 * 60_000 });
```

The secret is never written into the envelope, and the two forms do
not accept each other — a signed envelope is rejected by the unsigned
`restore()`, and an unsigned snapshot is rejected by the signed
restore, so a signed restore cannot silently downgrade to the
trusted-configuration path. A tampered entry, a tampered `seenAtMs`,
a tampered `mac`, or a wrong secret all fail closed with no store
produced, and a MAC-valid envelope whose snapshot is itself malformed
still fails the strict snapshot validation. The envelope can also
carry an optional expiry: `exportSignedSnapshot(secret, { expiresAt })`
or `{ maxAgeMs, now? }` writes a canonical ISO-8601 UTC `expiresAt`
into the envelope, covered by the MAC; restore rejects an expired
envelope (`now > expiresAt` — restoring at exactly `expiresAt` still
succeeds) after the MAC check and before any snapshot parsing, with
`opts.now` as the clock. An envelope without `expiresAt` never
expires, exactly as before. Unknown export option keys fail closed:
a typo'd `expiry` throws `SettlementEventDedupe: exportSignedSnapshot:
unknown option "expiry"` instead of silently producing a
never-expiring envelope. The MAC is integrity
protection only, not encryption: the eventIds inside are wire-visible
values, so keep the secret where the snapshot writer keeps its other
signing-side secrets. This mirrors the sibling rfc9421
`ReplayCache` signed snapshot (`exportSignedSnapshot` /
`restoreSignedSnapshot`), same envelope shape and canonical form.

On the sending side, delivery itself keeps no memory: a failed
`deliverSettlementWebhook` call only tells you that one call failed.
`SettlementWebhookOutbox` is the in-memory ledger that answers "which
`(endpoint, eventId)` pairs are still undelivered, and which have
exhausted their retries":

```ts
import { SettlementWebhookOutbox } from "escrow-state-machine-ts";

const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
try {
  await deliverSettlementWebhook(url, webhook, { retries: 0 });
  outbox.acknowledge(url, webhook.payload.eventId);
} catch (err) {
  outbox.recordAttempt({ endpoint: url, eventId: webhook.payload.eventId, ok: false, error: (err as Error).message });
}
outbox.pending();    // failed but not yet exhausted — still worth a retry
outbox.deadLetter(); // 3 consecutive failures — needs a human: fix the endpoint, then redrive() it
outbox.stats();      // { size, pending, deadLettered, totalAttempts } — the same counts without materializing the lists
```

`stats()` is a pure read: `size` equals the `size` getter
(pending + dead-lettered), `totalAttempts` sums `attempts` over every
tracked pair — dead-lettered pairs included, at their capped value —
and the call changes nothing in the ledger, so a dashboard or health
check that only needs the counts never pays for `pending()` /
`deadLetter()` copies.

A dead letter is not a dead end: once the downstream endpoint is
fixed, `redrive(endpoint, eventId)` moves that pair back to
`pending()` for a fresh delivery round — `attempts` reset to 0,
`lastAt` stamped with the redrive time, and the old `lastError`
dropped, so a later failure counts from 1 again and the pair
re-enters the `retrySettlementWebhookOutbox` runner's next pass.
Only a dead-lettered pair can be redriven: redriving a pending pair
(it still has retries left) or an untracked pair throws.
`redrive(endpoint, eventId, { now })` takes an explicit timestamp
for deterministic tests. Redrive is distinct from `restore()`,
which replays a persisted ledger with its failure counts intact —
a redriven pair exports with `attempts: 0`, which `restore()`
accepts, so a persisted ledger never loses a pair that was moved
back to pending.

A failed attempt increments the pair's consecutive-failure count
(capped at `maxAttempts`, while later failures still refresh
`lastError`/`lastAt`); a success (`ok: true`, or `acknowledge()`)
clears the pair, so a later failure counts from 1 again. The stored
`lastError` is capped at `MAX_OUTBOX_ERROR_LENGTH` (1024 characters)
at record time — a longer error keeps its prefix and ends with
`…[truncated]`, so one oversized failure (a full HTML error page, a
long stack trace) cannot bloat the ledger or the snapshot exported
from it. The full error body belongs in the log where the delivery
happened; the outbox keeps only the diagnostic hint. Pairs are
keyed by `(endpoint, eventId)`, so one endpoint's failures never
pollute another's retry count, and an `eventId` longer than
`MAX_EVENT_ID_LENGTH` (256 characters) is rejected at `recordAttempt()`
and at snapshot restore, never truncated — truncation would change
the pair's key. The ledger is capped at `maxEntries` pairs (default
10_000, mirroring `SettlementEventDedupe`): recording a failure for a
new pair past the cap evicts dead-lettered pairs first (oldest
`lastAt` first) and only then the oldest pending pair, so a burst of
fresh failures never discards a pair that still has retries left
while a dead letter is available; re-failing a pair the ledger
already tracks never evicts anything, because the ledger does not
grow. `restore()` trims an over-capacity snapshot to the newest
`maxEntries` pairs by `lastAt` instead, so a persisted snapshot can
never resurrect a ledger past the cap. `exportSnapshot()` /
`SettlementWebhookOutbox.restore()` carry the ledger across a restart
of the same process (unsigned, trusted-configuration snapshot — the
same posture as the dedupe's unsigned snapshot above). When the
persisted file is not fully trusted, use the signed envelope instead
— `exportSignedSnapshot(secret)` returns `{ v: 1, snapshot, mac }`
with `mac` = HMAC-SHA256 over the canonical JSON of the snapshot,
and `SettlementWebhookOutbox.restoreSignedSnapshot(envelope, secret,
opts)` (alias `fromSignedSnapshot`) verifies it before restoring:

```ts
// before shutdown:
persist(JSON.stringify(outbox.exportSignedSnapshot(process.env.OUTBOX_SNAPSHOT_SECRET!)));
// at startup:
const outbox2 = SettlementWebhookOutbox.restoreSignedSnapshot(JSON.parse(saved), process.env.OUTBOX_SNAPSHOT_SECRET!, { maxAttempts: 3 });
```

The secret is never written into the envelope, and the two forms do
not accept each other — a signed envelope is rejected by the unsigned
`restore()`, and an unsigned snapshot is rejected by the signed
restore, so a signed restore cannot silently downgrade to the
trusted-configuration path. A tampered attempts count, a tampered
`lastError`/`lastAt`, a tampered `(endpoint, eventId)` key, a tampered
`mac`, or a wrong secret all fail closed with no outbox produced, and
a MAC-valid envelope whose snapshot is itself malformed still fails
the strict snapshot validation. The envelope can also carry an
optional expiry: `exportSignedSnapshot(secret, { expiresAt })` or
`{ maxAgeMs, now? }` writes a canonical ISO-8601 UTC `expiresAt`
into the envelope, covered by the MAC; restore rejects an expired
envelope (`now > expiresAt` — restoring at exactly `expiresAt` still
succeeds) after the MAC check and before any snapshot parsing, with
`opts.now` as the clock. An envelope without `expiresAt` never
expires, exactly as before. Unknown export option keys fail closed:
a typo'd `expiry` throws `SettlementWebhookOutbox:
exportSignedSnapshot: unknown option "expiry"` instead of silently
producing a never-expiring envelope, and the outbox constructor
likewise rejects unknown options, so a typo'd restore clock cannot
silently fall back to wall-clock. The MAC is integrity protection only,
not encryption: the endpoints and eventIds inside are wire-visible
values, so keep the secret where the snapshot writer keeps its other
signing-side secrets. Same envelope shape and canonical form as the
dedupe envelope above.

The outbox records only — it never retries on its own. The opt-in
`retrySettlementWebhookOutbox(outbox, deliverOne, opts?)` runner is
the one correct retry loop over the ledger, so callers do not have to
hand-write it (and hand-write its two easiest mistakes: retrying a
dead letter, and forgetting to clear a pair after a success). You
supply the re-delivery — usually one line wrapping
`deliverSettlementWebhook` — and the runner takes the pending list,
re-delivers each pair, acknowledges successes, records failures
toward the dead letter, and sleeps the exponential backoff between
rounds:

```ts
import { retrySettlementWebhookOutbox } from "escrow-state-machine-ts";

const summary = await retrySettlementWebhookOutbox(
  outbox,
  async (endpoint, eventId) => {
    try {
      // Rebuild the signed webhook for this (endpoint, eventId) pair
      // and deliver it; `true` means the receiver answered 2xx.
      await deliverSettlementWebhook(endpoint, webhook, { retries: 0 });
      return true;
    } catch {
      return false;
    }
  },
  { maxRounds: 3, backoffMs: 1000 },
);
// summary: { attempted, acknowledged, stillPending, deadLettered, aborted }
```

Each round re-reads `outbox.pending()`, so dead-lettered pairs are
never re-delivered and a pair that dead-letters mid-run is not
revisited. `maxRounds` (default 1) bounds the loop; `backoffMs`
(default 1000) is the exponential base between rounds, with opt-in
`jitterMs`; `maxConcurrency` (default 1, serial) bounds the
in-flight re-deliveries the same way `deliverSettlementWebhookToMany`
bounds its fan-out; `signal` aborts at round boundaries with
already-made attempts kept. A `deliverOne` that throws — or that
resolves to a non-boolean — is recorded as a failed attempt, never
a runner crash (see the `SettlementWebhookOutboxDeliverOne`
contract under "Outbox types" below). Pass
`dryRun: true` to rehearse instead of retrying: the runner takes
one pass over `outbox.pending()` and reports each pair as
`{ endpoint, eventId, wouldRetry: true }` on the summary's
`wouldRetry` field — no delivery, no ledger writes, no sleep — so a
retry storm over dozens of pending pairs can be previewed before it
is really sent. A dry run never changes the ledger, so rehearsing
and then running the live retry still delivers every pair; an
already-aborted signal reports `aborted: true` with an empty
`wouldRetry` list. `wouldRetry` answers only "in the pending
selection", never "would succeed": a pair whose delivery would fail
is still listed, because the dry run never calls `deliverOne`. The
CLI demo runs the runner over a scripted ledger (`npm run demo`,
webhook-outbox retry segment): one pending pair fails its first
re-delivery (500) and succeeds on the second (200), and a dry run
rehearses a second pair without touching the ledger. Honest
limit: the runner is in-process only and persists nothing — a dead
process loses the ledger unless it exported a snapshot first (see
Limitations).

#### Reliable settlement webhook delivery

`retrySettlementWebhookOutbox` is the delivery-reliability engine
over the failure ledger: it turns "some settlement webhooks
failed" into bounded, observable re-delivery without hand-writing
the loop. The guarantees it makes, each pinned by tests:

- **Rounds work on a fresh snapshot.** Every round re-reads
  `outbox.pending()`. A pair acknowledged in an earlier round is
  never revisited, a pair that dead-letters mid-run is not
  re-delivered, already dead-lettered pairs are never attempted,
  and a pair recorded as pending while the run is in flight is
  picked up by the next round.
- **Outcomes are recorded, never lost.** `true` acknowledges and
  clears the pair; `false`, a throw, and a non-boolean resolution
  each record exactly one failed attempt (stamped with the
  round's clock) and the run continues with the remaining pairs —
  one bad transport cannot starve the round or crash the runner.
- **Abort stops at round boundaries.** An abort raised during a
  round does not cancel it: every pair in the round's snapshot is
  still attempted, an in-flight delivery that resolves `true`
  after the abort still acknowledges, and only the next round is
  stopped (`aborted: true`). The runner does not cancel an
  in-flight `deliverOne` itself — pass the same signal into
  `deliverSettlementWebhook` inside the callback for prompt
  cancellation.
- **One clock reading per round, fail-closed.** `now` is resolved
  once per non-empty round, before any pair in that round is
  delivered, and that single reading stamps every attempt the
  round records. A non-finite reading throws a configuration
  error at the boundary with earlier rounds' attempts kept; a dry
  run never reads the clock.
- **Concurrency changes speed, not results.** `maxConcurrency`
  bounds the in-flight re-deliveries (default 1, serial), and the
  summary plus every pair's ledger outcome are identical at any
  concurrency.
- **Dry runs rehearse safely.** `dryRun: true` reports the
  pending selection as `wouldRetry` entries with zero deliveries,
  zero ledger writes, zero sleeps, and zero clock reads — but
  every option is still validated first, and an already-aborted
  signal reports `aborted: true` with an empty `wouldRetry` list.

The summary's accounting is exact: `attempted` is the number of
`deliverOne` calls made, `acknowledged` the pairs cleared by a
success during this run, and `stillPending` / `deadLettered` the
ledger's end-state populations when the run ended —
`deadLettered` therefore includes pairs that were already
dead-lettered before the run started.

`SettlementWebhookOutboxRetryOptions` is the runner's eight-field
options contract (all fields optional; validation runs in the
order outbox instance, `deliverOne`, then the fields below, before
any delivery, dry runs included):

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `maxRounds` | `number` | `1` | Rounds over the pending list; must be a positive integer. Each round re-reads `pending()`, so acknowledged and dead-lettered pairs drop out and mid-run arrivals join the next round. With the default there is no between-rounds sleep at all. |
| `backoffMs` | `number` | `1000` | Exponential base between rounds; must be finite and non-negative. The wait before the second round is `backoffMs`, before the third `backoffMs * 2`, before the fourth `backoffMs * 4`. |
| `jitterMs` | `number` | `0` | Opt-in de-synchronization spread added on top of each backoff (`Math.random() * jitterMs`, so waits land in `[backoff, backoff + jitterMs)`); must be finite and non-negative. It only spreads retry schedules — it never generates secret material. |
| `maxConcurrency` | `number` | `1` | Maximum re-deliveries in flight within a round; must be a positive integer. A bounded pool: a new pair starts only when one settles. Summary and per-pair outcomes do not depend on it. |
| `signal` | `AbortSignal` | — | External abort, checked at round boundaries and during the between-rounds sleep. Must be an `AbortSignal` instance. A mid-round abort finishes the current snapshot and stops the next round. |
| `sleepImpl` | `(ms, signal?) => Promise<void>` | abortable `setTimeout` sleep | Between-rounds sleep. It receives the runner's own `signal` (`undefined` when none was passed) and must honor it: rejecting while aborted ends the run as `aborted: true`; rejecting while live propagates as a sleep-implementation bug. The requested wait is passed verbatim, above the Node timer ceiling included — only the default sleep clamps the *armed* wait to `2^31 - 1` ms (~24.8 days) so a long backoff waits the ceiling instead of misfiring after 1 ms. |
| `now` | `() => number` | `Date.now` | The runner's clock for the `at` stamped on recorded attempts. Read exactly once per non-empty round; a non-finite reading throws `retrySettlementWebhookOutbox: now must return a finite number …` at the round boundary. This is the runner's clock only — the outbox keeps its own for attempts recorded without an explicit `at`. |
| `dryRun` | `boolean` | `false` | Rehearsal mode: one pass over `pending()` reported as `wouldRetry` entries, with no delivery, recording, sleep, or clock read. `maxRounds` / `backoffMs` are still validated but unused. Must be a boolean when present. |

Worked example: one pending pair whose receiver answers 500,
500, then 200, retried with `{ maxRounds: 3, backoffMs: 1000 }` —
round 1 fails, the runner waits 1000 ms, round 2 fails, it waits
2000 ms, round 3 succeeds and acknowledges the pair. The summary
is `{ attempted: 3, acknowledged: 1, stillPending: 0,
deadLettered: 0, aborted: false }` and the ledger is empty.

Secret rotation: while you roll from an old secret to a new one, pass both
as candidates — any candidate that matches verifies, all-mismatch still
fails closed:

```ts
const ok = verifySettlementWebhook(rawBody, receivedSignature, {
  secrets: [process.env.WEBHOOK_SECRET_NEW!, process.env.WEBHOOK_SECRET_OLD!],
});
```

An empty `secrets` array (or an empty secret inside it) is a caller
configuration error and throws instead of silently passing. The library does
not generate, store, or schedule the rotation itself — it only accepts the
candidate set the caller hands it (see [SECURITY.md](SECURITY.md)).

Signatures don't expire by themselves: a legitimately-signed payload from a
year ago still verifies. For an opt-in replay bound, pass `maxAgeMs` — the
signature is checked first, and only if it matches is `payload.at` checked
against the window (an unparseable `at` fails closed as `false`):

```ts
// Reject replays older than 5 minutes; `now` is injectable in tests.
const ok = verifySettlementWebhook(rawBody, receivedSignature, {
  secrets: [process.env.WEBHOOK_SECRET!],
  maxAgeMs: 5 * 60 * 1000,
  now: Date.now(), // optional; defaults to the real clock
});
```

`maxAgeMs` alone leaves the future direction unbounded: a
legitimately-signed payload issued far into the future (a sender clock
set wrong or fast) would gain a near-unbounded replay window. Pass
`maxFutureSkewMs` to bound that direction too:

```ts
const ok = verifySettlementWebhook(rawBody, receivedSignature, {
  secrets: [process.env.WEBHOOK_SECRET!],
  maxAgeMs: 5 * 60 * 1000,
  maxFutureSkewMs: 60 * 1000,
  now: Date.now(), // optional; defaults to the real clock
});
// => false when the signature is valid but payload.at - now > maxFutureSkewMs
```

It is enforced only after the signature matches, fails closed as
`false`, and its boundary is likewise inclusive (a skew of exactly
`maxFutureSkewMs` passes); an illegal value throws the same style of
configuration error as `maxAgeMs`. Together the two fields form a
two-sided freshness window. Left unset, `maxFutureSkewMs` changes
nothing — far-future timestamps still pass, exactly as before — and
neither bound replaces deduplication on `eventId`.

A signed payload can still arrive without an `eventId` — the type
says it is required, but a raw string body bypasses the type layer,
and a keyless notification that verifies leaves a receiver that
deduplicates on `eventId` with no key (the dedupe step either crashes
or silently skips, and replay detection is defeated while the
signature looks fine). Pass `requireEventId: true` to close that gap:

```ts
const ok = verifySettlementWebhook(rawBody, receivedSignature, {
  secrets: [process.env.WEBHOOK_SECRET!],
  requireEventId: true,
});
// => false when the signature is valid but the payload carries no
//    non-empty string eventId
```

It runs only after the signature matches — a forged signature still
fails on the signature comparison, never on this gate — and a missing,
non-string, or empty `eventId` (or an unparseable string body) fails
closed as `false`, never throws. A non-boolean value throws the same
style of configuration error as the other options. It composes with
the freshness window: both gates must pass. The sending side is
unaffected — `buildSettlementWebhook` always issues an `eventId`, and
`deliverSettlementWebhookToMany` verifies per endpoint with the
sender's own options, never this receiver-side requirement — so
enabling it only hardens receivers. Defaults to `false`: without it,
a keyless payload verifies on its signature alone, exactly as before.

New receivers should prefer the strict entry point instead of
assembling the three opt-in gates by hand:

```ts
verifySettlementWebhookStrict(rawBody, receivedSignature, secret);
// => maxAgeMs 5 * 60_000, maxFutureSkewMs 60_000, requireEventId: true
```

It is `verifySettlementWebhook` with all three gates switched on by
default: a legitimately-signed payload older than 5 minutes or more
than 60 seconds in the future returns `false`, as does a signed
payload without a usable `eventId`. Each default is overridable per
field — pass an explicit `maxAgeMs` (one hour accepts a 10-minute-old
payload), `maxFutureSkewMs`, or `requireEventId: false` — and an
explicit `undefined` for a window field means "use the strict
default". Two combinations throw a configuration error instead of
verifying: explicitly passing `maxAgeMs: undefined` — or
`maxFutureSkewMs: undefined` — together with `requireEventId: false`,
which would strip two of the three gates at once, so strict cannot
be quietly downgraded back to signature-only verification. The
defaults themselves are exported as
`STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS` and
`STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS`. The legacy
`verifySettlementWebhook()` defaults are unchanged — receivers that
already rely on signature-only verification keep verifying exactly as
before. Strict is defense-in-depth only: receivers MUST still
deduplicate on `eventId` after a successful verify. End-to-end replay
coverage pins the split between the two layers: the same captured
bytes verify on first delivery, are rejected 1ms past the 5-minute
window (while the signature itself still verifies), and are caught by
`SettlementEventDedupe` when replayed inside the window.

Option typos fail closed: the options object is scanned against the
five known keys (`secrets`, `maxAgeMs`, `maxFutureSkewMs`,
`requireEventId`, `now`) after the `secrets` non-empty check and
before any other field is read or the signature is compared, and an
unknown key throws `cannot verify settlement webhook: unknown option
"<key>"`. A typo'd `maxAge` can therefore never silently drop the
freshness window it was meant to set. The string/Buffer single-secret
overload takes no options object and is unaffected.

Delivery is handled by `deliverSettlementWebhook(url, webhook, options)` —
still zero runtime dependencies (Node ≥ 20 global `fetch`):

```ts
import { deliverSettlementWebhook } from "escrow-state-machine-ts";

const result = await deliverSettlementWebhook(
  "https://ledger.example.com/hooks/escrow",
  { payload, signature },
  { retries: 3, backoffMs: 1000, timeoutMs: 10000, maxRetryDelayMs: 60000 }, // all optional; these are the defaults
});
// result: { status: 200, attempts: 1 }

// Cancel a delivery stuck in retries or a hung request:
const controller = new AbortController();
const pending = deliverSettlementWebhook(url, { payload, signature }, {
  retries: 5,
  signal: controller.signal, // aborts the in-flight request and any backoff sleep
});
controller.abort(); // pending rejects with `webhook delivery aborted`, never retried
```

Option typos fail closed on the delivery side too: `deliverSettlementWebhook`
scans its options against the nine known keys before any other validation or
request is made, and an unknown key throws
`cannot deliver settlement webhook: unknown option "<key>"` — a typo'd
`timeouMs` is reported as itself instead of silently running with the default
10s timeout, and a typo'd `retry` instead of silently running with the default
3 retries. The scan runs first, so an unknown key is never masked by a value
error on a known key. `deliverSettlementWebhookToMany` scans its call-level
options the same way (the nine delivery keys plus `now`, `eventId`,
`maxEndpoints`, `maxConcurrency`, `overallDeadlineMs`), throwing before any
request when a key is unknown — a typo'd `maxEndpoint` can therefore never
silently drop the fan-out size cap, nor a typo'd `overallDeadline` the
wall-clock budget. A typo'd per-endpoint override is a per-endpoint
configuration failure instead: it is reported as that endpoint's
`{ ok: false, attempts: 0, error }` result, the endpoint makes no request, and
the other endpoints still deliver.

Semantics: the payload is POSTed as JSON with the `X-Signature` header,
byte-identical to what `buildSettlementWebhook` signed so the receiver can
verify it over the raw body. Every attempt also carries an `X-Event-Id`
header equal to the payload's `eventId` (the same value on every retry),
so a gateway can deduplicate on the header without parsing the body first.
Every attempt also carries an `Idempotency-Key` header with exactly the
same value, for receivers that deduplicate on the standard payment-gateway
idempotency header rather than on a vendor-specific one; fan-out endpoints
share the same logical eventId, so they share the same header value. Both
headers are transport hints only — neither is covered by the signature,
so a receiver must verify the signature and then trust the body's
`eventId`, never a header, as the deduplication key. 2xx returns
`{ status, attempts }`; 429, 5xx,
and network errors (including timeouts) are retried with exponential backoff
(retry n waits `backoffMs * 2^(n-1)`). Opt-in `jitterMs` (default 0) adds a
`Math.random() * jitterMs` spread on top of each backoff wait, so endpoints
that failed together do not retry in lockstep and thundering-herd the
receiver on restart. This is best-effort de-synchronization only: it does
not guarantee a uniform spread of retries, and it does not coordinate
retries across processes or restarts. A 429 `Retry-After` response header
(delay seconds or an HTTP-date) takes precedence over the backoff; an
absent or unparsable value falls back to it. A non-string value passed to
`parseRetryAfter` directly is a caller type error and throws
`parseRetryAfter: value must be a string, got …` instead of dying as a
bare `TypeError`; only an absent or unparsable *string* falls back to
backoff. The honored hint is clamped to
`maxRetryDelayMs` (default 60,000ms): a faulty or hostile server returning
`Retry-After: 31536000` can never stall the delivery promise beyond the cap.
Every wait the delivery arms — backoff sleeps, the per-attempt timeout,
and the fan-out deadline — is additionally capped at the Node `setTimeout`
ceiling (2^31 - 1 ms, about 24.8 days): an exponential schedule that grows
past it waits the ceiling instead of misfiring after 1ms, and an
above-ceiling timeout or deadline still enforces its wait up to the
ceiling. The exported `parseRetryAfter` returns a value already clamped
to the same ceiling, so a caller arming `setTimeout` directly on a
`Retry-After` hint never hits the 1ms misfire either. (An injected
`sleepImpl` is the caller's own timer and is not capped by this module —
see below.) Other 3xx/4xx throw
immediately without retrying, and redirects are never followed: a 3xx
response is returned as-is (the signed payload is never re-posted to a
third-party redirect target), surfacing as `failed with status 301 (not
retried)` so the caller fixes the endpoint URL. Plaintext `http:` endpoint
URLs are refused by default with `refusing to POST over plaintext http`
(the signed payload plus the `X-Signature` header are replayable over the
clear): pass `allowInsecureHttp: true` to explicitly opt out for local
loopback/dev servers; `https:` URLs are never gated, and the refusal does
not validate certificates or pin TLS. When every attempt fails, the error reads
`webhook delivery to <url> failed after <n> attempts: <last cause>`; a
per-attempt timeout surfaces as `timed out after <timeoutMs>ms`. An optional
`signal` (`AbortSignal`) aborts both the in-flight request and any pending
backoff sleep — the promise rejects with `webhook delivery aborted` and the
request is never retried after an abort (an abort is a caller request to
stop, not a retryable failure). Pass `fetchImpl` to replace the global
`fetch` for every attempt (same `(url: string, init)` shape): inject a stub
in tests to exercise delivery with no network at all, or a custom transport
(proxy, mTLS, record/replay) in production. The per-attempt timeout and the
external `signal` are still wired into `init.signal`, so the implementation
must honor it like the global `fetch` does — one that ignores its signal
cannot be force-stopped by a timeout or an abort. A non-function
`fetchImpl` is a configuration error thrown before any request. Pass
`sleepImpl` to replace the default abortable `setTimeout` sleep for the
backoff wait between retries: inject a recording sleep in tests to assert
the exact delay schedule — the exponential backoff sequence, or a 429
`Retry-After` hint clamped by `maxRetryDelayMs` — without really waiting,
or a custom clock in production. The injected sleep receives the delivery's
`signal` and must honor it like the default does; a sleep that rejects
while the signal is aborted ends the delivery with
`webhook delivery aborted`, and one that rejects while the signal is not
aborted is a bug in the sleep implementation and propagates. An injected
sleep is the caller's own timer: the Node `setTimeout` ceiling that caps
the default sleep's armed wait does not apply to it. The demo's
recorded-sleep segment shows the shape: a scripted 429 with
`Retry-After: 30`, a recording `sleepImpl`, and the recorded wait is
exactly `[5000]` — the parsed 30,000 ms hint clamped to
`maxRetryDelayMs: 5000`. Secret
distribution remains the caller's responsibility: whoever holds it can forge
signatures.

#### Delivery option types

`DeliverWebhookOptions` (`src/webhooks.ts`, re-exported from the
package entry) is the optional third argument of
`deliverSettlementWebhook(url, webhook, options)` — the collected
contract behind the delivery prose above. Every field is optional;
omitting `options` (or passing `undefined`) applies every default.
Delivery is success-only: a 2xx resolves `{ status, attempts }` and
every failure throws (see Delivery result types below).

| Field | Type | Semantics |
| --- | --- | --- |
| `retries` | `number` | Retries after the initial attempt, default `3` (up to 4 total attempts). Must be a non-negative integer; `0` disables retries. Fractional, negative, `NaN`, infinite, and non-number values throw `cannot deliver settlement webhook: retries must be a non-negative integer, got …`. |
| `backoffMs` | `number` | Base backoff between retries, default `1000`. Must be a finite non-negative number (`backoffMs must be a non-negative number, got …`); `0` and fractional values are accepted. Retry n (1-based) waits `backoffMs * 2^(n-1)`, plus jitter when configured. The default sleep arms the wait clamped to the Node `setTimeout` ceiling (`2^31 - 1` ms, ~24.8 days); an injected `sleepImpl` instead receives the requested wait verbatim — a `backoffMs` of `3e9` records a `3000000000` ms wait. |
| `timeoutMs` | `number` | Per-attempt request timeout, default `10000`. Must be a finite positive number — fractional values are accepted; `0`, negatives, `NaN`, infinities, and non-numbers throw `cannot deliver settlement webhook: timeoutMs must be a positive number, got …`. Enforced with an `AbortController` whose signal is passed to the fetch implementation; the armed timer is clamped to the `setTimeout` ceiling, while the timeout text still reports the configured value, fractional values verbatim: `webhook delivery timed out after <timeoutMs>ms`. A timeout is a retryable failure, counted like a network error. Honest limit: enforcement rides the signal, so a `fetchImpl` that ignores its signal and later resolves a 2xx still succeeds, and one that never settles cannot be force-stopped by the timeout either. |
| `maxRetryDelayMs` | `number` | Cap on the `Retry-After` wait honored on a 429, default `60000`. Must be a finite non-negative number (`maxRetryDelayMs must be a non-negative number, got …`); `0` retries a hinted 429 immediately. Only the hint is capped — the parsed hint is clamped to the `setTimeout` ceiling, then to this cap with `Math.min` — the exponential backoff used when the hint is absent or unparsable is unaffected. |
| `jitterMs` | `number` | Opt-in jitter added on top of each exponential backoff wait, default `0` (the deterministic schedule, unchanged). Must be a finite non-negative number (`jitterMs must be a non-negative number, got …`). When greater than `0`, each backoff wait becomes `backoffMs * 2^(n-1) + Math.random() * jitterMs`, spreading retries that failed together across `[backoff, backoff + jitterMs)`. `Math.random` is used only for de-synchronization — never for secrets or signatures. A 429 `Retry-After` hint is the receiver's own prescribed time and is always waited exactly, with no jitter added. |
| `signal` | `AbortSignal` | Optional external abort signal, wired into both the in-flight request and the backoff sleep. A value that is not an `AbortSignal` instance — `null` included — throws `cannot deliver settlement webhook: signal must be an AbortSignal, got …` before any request. A pre-aborted signal throws `webhook delivery aborted` with zero fetch calls; aborting mid-delivery rejects with the same text and makes no further attempts. An abort is a caller request to stop, never a retryable failure. The per-attempt `timeoutMs` still applies independently. |
| `allowInsecureHttp` | `boolean` | Opt-out of the default plaintext refusal, default `false`. A non-boolean value throws `allowInsecureHttp must be a boolean, got …`. With the default, an `http:` URL throws `cannot deliver settlement webhook: refusing to POST over plaintext http (pass allowInsecureHttp: true to opt out)` before any request is made, because the signed payload (full amount breakdown) and the `X-Signature` header are copyable — and replayable — over plaintext. Set `true` only for a loopback/dev receiver or an endpoint secured some other way; `https:` URLs are never gated. Honest limit: this only rejects plaintext — it performs no certificate validation or TLS pinning, so an `https:` URL to an untrusted endpoint is still accepted. |
| `fetchImpl` | `SettlementWebhookFetchImpl` | Fetch implementation, defaulting to the global `fetch`. A non-function value throws `fetchImpl must be a function, got …`. It is called as `fetchImpl(url, init)` with the normalized URL string and a `POST` init carrying the JSON body byte-identical to the signed bytes, the `content-type` / `X-Signature` / `X-Event-Id` / `Idempotency-Key` headers (plus `X-Key-Id` on the Ed25519 path only), the per-attempt `AbortSignal`, and `redirect: "manual"` — redirects are never followed with the signed payload. The implementation must honor `init.signal` exactly like the global `fetch`. Inject a stub to exercise delivery with no network at all, or a custom transport (proxy, mTLS, record/replay) in production. |
| `sleepImpl` | `(ms: number, signal?: AbortSignal) => Promise<void>` | Sleep used for the backoff wait between retries, defaulting to an abortable `setTimeout` sleep whose timer stays ref'd so an awaited delivery keeps the process alive until the backoff settles. A non-function value throws `sleepImpl must be a function, got …`. It receives the requested wait and the delivery's `signal`, and must honor the signal like the default does. It is the caller's own timer: the `setTimeout` ceiling that caps the default sleep's armed wait does not apply to it (a 429 hint wait is still ceiling-clamped before it arrives, because `parseRetryAfter` clamps at parse time). A rejection ends the delivery with that rejection — the default sleep rejects with `webhook delivery aborted` on abort, while an injected sleep that rejects while the signal is aborted propagates its own error. Shape note: this takes `(ms, signal?)`, the same shape the outbox retry runner uses; the dataquest sibling's `sleepImpl` takes `(ms)` only. |

Reading rules:

- **Validation order is fixed, and every configuration error throws
  before any request is made.** `deliverSettlementWebhook` scans
  `options` for unknown keys first (see the next rule), then checks
  the typed fields in the order `signal`, `allowInsecureHttp`,
  `fetchImpl`, `sleepImpl`, then a pre-aborted `signal` throws
  `webhook delivery aborted`, then the numeric fields in the order
  `retries`, `backoffMs`, `timeoutMs`, `maxRetryDelayMs`,
  `jitterMs`, and only then is the URL parsed (`invalid url …`),
  its protocol checked (`unsupported protocol … (http/https
  only)`), and the `http:` gate applied. The pinned consequences:
  a bad field type beats an abort, an abort beats bad numeric
  values and a bad URL alike (zero fetch calls either way), and a
  numeric error beats a bad URL. Every configuration throw carries
  the `cannot deliver settlement webhook: …` prefix and makes zero
  fetch calls; delivery outcomes themselves also throw, because
  the single-endpoint API is success-only.
- **Unknown keys fail closed; `undefined` reads as omitted, and a
  runtime `null` splits by field kind.** The options object is
  scanned against the nine known keys before any other validation,
  and an unknown key — even one whose value is `undefined` —
  throws `cannot deliver settlement webhook: unknown option
  "<key>"`, so a typo'd `timeouMs` is reported as itself instead
  of silently running with the default 10s timeout. For known
  keys, an explicit `undefined` reads as omitted field by field.
  A runtime `null` on a numeric field also reads as omitted (the
  defaults resolve with `??`), silently applying the default,
  while a `null` `signal`, `allowInsecureHttp`, `fetchImpl`, or
  `sleepImpl` is a type error — only `undefined` reads as absent
  there. Typed callers compiled with `exactOptionalPropertyTypes`
  (this repo's `tsconfig`) are held tighter: an explicit
  `undefined` is a compile-time error, omission only. Measured
  runtime shapes a typed caller cannot express: a `null` options
  argument dies as a bare `TypeError` on the first field read,
  while a string or an index-free array reads as all-defaults and
  delivery proceeds (an array index key is an unknown option
  `"0"`).
- **Retry classification and outcome texts are fixed.** A 2xx
  response resolves `{ status, attempts }`. Only 429, 5xx, and
  network errors (per-attempt timeouts included; a non-`Error`
  throw from the fetch implementation is wrapped with `String()`)
  are retried, up to `retries` additional attempts; any other
  3xx/4xx throws immediately as `webhook delivery to <url> failed
  with status <s> (not retried)`. When retries are exhausted the
  throw is `webhook delivery to <url> failed after <n>
  attempt(s): <last cause>` — `server responded with status <s>`
  for HTTP failures, the error's message for network failures,
  and `webhook delivery timed out after <timeoutMs>ms` for a
  final timeout.
- **The 429 hint wins over backoff; everything else backs off.**
  On a 429, a parsable `Retry-After` header — delay-seconds
  (fractional values accepted) or an HTTP-date — prescribes the
  wait: a past date means `0`, the parsed hint is clamped to the
  `setTimeout` ceiling, then to `maxRetryDelayMs`, and waited
  exactly with no jitter. An absent, unparsable, or signed hint
  (`-5` is neither delay-seconds nor a date) falls back to the
  exponential backoff plus jitter. The hint is honored on 429
  only: a 503 carrying `Retry-After` still waits the computed
  backoff. The same ceiling discipline covers every timer the
  delivery arms — default-sleep backoff waits and the per-attempt
  timeout — while timeout texts always report the configured
  value; an injected `sleepImpl` is the one exception, receiving
  requested backoff waits verbatim.
- **The fan-out inherits this contract.**
  `DeliverSettlementWebhookToManyOptions` extends
  `DeliverWebhookOptions`, and `deliverSettlementWebhookToMany`
  validates the call-level options once, up front, with the same
  unknown-key scan (the nine delivery keys plus `now`, `eventId`,
  `maxEndpoints`, `maxConcurrency`, `overallDeadlineMs`), the
  same type gates, and the same numeric rules and error texts.
  Each endpoint may override all nine delivery fields for itself,
  with retry budgets counted per endpoint; a typo'd per-endpoint
  override is reported as that endpoint's `{ ok: false,
  attempts: 0, error }` result with no request made, while the
  other endpoints still deliver.

Worked example: with `{ retries: 3, backoffMs: 1000,
maxRetryDelayMs: 5000, jitterMs: 0 }` and a recording `sleepImpl`,
an endpoint answering `429` with `Retry-After: 30`, then `500`,
then `200` records waits `[5000, 2000]` and resolves `{ status:
200, attempts: 3 }` — the 30-second hint clamped to the 5-second
cap, then the second retry's `1000 * 2^1` backoff. The same
endpoint under the defaults would wait `[30000, 2000]`: the hint
under the 60-second default cap, then the same backoff.

Multi-endpoint fan-out is included too:
`deliverSettlementWebhookToMany(report, endpoints)` delivers ONE
settlement event concurrently to every endpoint — the shape where
accounting, notifications, and reconciliation systems must all hear
about the same settlement at once, each holding its own secret:

```ts
import { deliverSettlementWebhookToMany } from "escrow-state-machine-ts";

const out = await deliverSettlementWebhookToMany(report, [
  { url: "https://ledger.example.com/hooks/escrow", secret: ledgerSecret },
  { url: "https://notify.example.com/hooks/escrow", secret: notifySecret },
]);
// out: { results: SettlementWebhookEndpointResult[], delivered: number, failed: number, deadlineExceeded: boolean }
// results[i] corresponds to endpoints[i], in input order, and
// delivered + failed always equals endpoints.length.
```

The payload body is built once from the report — one shared `eventId`,
one shared `at` — and signed independently per endpoint with that
endpoint's own secret (one endpoint's secret cannot verify another's
delivery). Each endpoint is delivered through
`deliverSettlementWebhook` itself, so the retry/backoff/`Retry-After`
semantics above apply unchanged, with retry budgets counted per
endpoint; an endpoint can also override `retries`/`backoffMs`/
`timeoutMs`/`maxRetryDelayMs`/`jitterMs`/`signal`/`fetchImpl`/`sleepImpl`
for itself.
One endpoint's failure — retries exhausted, network error, even an invalid
URL or an empty secret — marks only that endpoint's result
`{ ok: false, attempts, status?, error }` and never blocks the others.
Call-level configuration errors still throw before any request: an
empty/non-array `endpoints` list, invalid global delivery options, or
an invalid shared `now`/`eventId`.

Fan-out limits: pass `maxEndpoints` to cap the fan-out size (more
endpoints than the cap throws before any request, so one settlement
event cannot turn into an endpoint explosion) and
`overallDeadlineMs` to cap the whole call's wall-clock time. When the
deadline expires, every still-in-flight endpoint is aborted through a
deadline signal composed with that endpoint's own signal — a
per-endpoint `signal` override does not exempt an endpoint from the
deadline — the stopped endpoint reports
`settlement webhook delivery timed out: overall deadline of <ms>ms exceeded`,
endpoints that already completed keep their results, and the
aggregate carries `deadlineExceeded: true`. Both options are
call-level configuration: invalid values throw before any request.
The deadline timer is additionally capped at the Node `setTimeout`
ceiling (2^31 - 1 ms), so an above-ceiling budget still stops hanging
endpoints, just no later than the ceiling.

Pass `maxConcurrency` to cap how many deliveries run at once: the
fan-out then runs as a bounded pool (a new endpoint starts only when
one settles), so a 50-endpoint fan-out never opens 50 simultaneous
connections. Unset, every endpoint starts at once, as before. A
deadline that fires while endpoints are still queued reports those
endpoints as deadline failures with 0 attempts and no request made;
results stay in endpoint order either way.

#### Delivery result types

The three exported result types in `src/webhooks.ts` (re-exported from
the package entry) are what a TypeScript caller branches on after a
delivery. They are not interchangeable: a single delivery returns a
result only on success and throws every failure, while the fan-out
returns one outcome per endpoint and throws only call-level
configuration errors.

`WebhookDeliveryResult` is the success-only return of
`deliverSettlementWebhook`:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `status` | `number` | Always | HTTP status of the attempt that succeeded. The delivery returns only on a `response.ok`, so this is a 2xx status (200–299); no result is returned for a non-2xx response. |
| `attempts` | `number` | Always | Total HTTP attempts made, including the initial one: a first-try success reports `1`, and a success after k retries reports `k + 1`. |

There is deliberately no `ok` or `error` field on this type:
configuration errors, aborts, non-retryable 3xx/4xx responses, and
exhausted retries all throw instead of returning a result.

`SettlementWebhookEndpointResult` is one endpoint's outcome inside a
fan-out:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `url` | `string` | Always | The endpoint's URL exactly as supplied — the identifier joining this result back to its input endpoint. A malformed entry that is not an object with a string `url` reports `""` here and still gets its own failed result rather than failing the whole call. |
| `ok` | `boolean` | Always | `true` exactly when this endpoint returned a 2xx within its retry budget. |
| `attempts` | `number` | Always | Total HTTP attempts actually made for this endpoint, including the initial one. `0` when the endpoint failed before any request: a malformed entry or unknown per-endpoint key, a missing/conflicting/invalid credential, an invalid URL, an unsupported protocol, a plaintext-`http:` refusal, an invalid per-endpoint override — or, under `maxConcurrency`, an endpoint still queued when the overall deadline fired. |
| `status` | `number` | Only when a response was received | On `ok: true`, the successful 2xx status. On `ok: false`, the last failed response's status when one was received (an exhausted 429/5xx, or a non-retried 3xx/4xx). Absent when no response arrived: a final network error, timeout, or abort, and every `attempts: 0` pre-flight failure. |
| `error` | `string` | Only when `ok` is `false` | Failure summary: the single-endpoint delivery error's message. A deadline-stopped endpoint reports `settlement webhook delivery timed out: overall deadline of <ms>ms exceeded` instead of the plain abort text. Absent on success. |

`DeliverSettlementWebhookToManyResult` is the fan-out aggregate:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `results` | `SettlementWebhookEndpointResult[]` | Always | One result per input endpoint, with `results[i]` always corresponding to `endpoints[i]`: input order is preserved even though deliveries run concurrently or through the bounded `maxConcurrency` pool. |
| `delivered` | `number` | Always | How many endpoints reported `ok: true`. |
| `failed` | `number` | Always | How many endpoints reported `ok: false`. |
| `deadlineExceeded` | `boolean` | Always | `true` only when an `overallDeadlineMs` budget was set and its timer fired before every endpoint had settled. `false` in every other case, including a call with no deadline at all and a call where every endpoint settled before the timer fired. Endpoints that already completed keep their results either way. |

The aggregate invariant is `delivered + failed === results.length`
(and therefore `=== endpoints.length`). Call-level configuration
errors still throw before any request and produce no aggregate result
at all; only per-endpoint failures are reported as results.

Honest limit: there is no durable queue. If the process dies
mid-fan-out, some endpoints may have received the event and others
not — the caller reconciles by re-delivering and letting receivers
deduplicate on the shared `eventId` (see the receiver-side dedupe
example above).

#### Outbox types

The six exported outbox types in `src/webhooks.ts` (re-exported from
the package entry) are the failure ledger's data contract: the
accumulated per-pair record, its point-in-time counts, its persisted
snapshot, the retry runner's aggregate outcome, and the re-delivery
callback the runner drives. The input side is
deliberately a different shape — `recordAttempt()` takes a
`SettlementWebhookOutboxAttempt` describing one outcome (including an
informational HTTP `status`, which is validated but not stored) and
folds it into the accumulated entry below.

`SettlementWebhookOutboxEntry` is one tracked `(endpoint, eventId)`
pair's accumulated failure record, as returned by `pending()` and
`deadLetter()`:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `endpoint` | `string` | Always | The destination URL half of the pair key, exactly as recorded (a non-empty string, validated at record time). One endpoint's failures never count toward another endpoint's pair. |
| `eventId` | `string` | Always | The settlement event half of the pair key (non-empty, at most `MAX_EVENT_ID_LENGTH` — 256 — characters; an overlong id is rejected at record time, never truncated, because truncation would change the key). |
| `attempts` | `number` | Always | Consecutive failures recorded for this pair since its last success, capped at the outbox's `maxAttempts`: the pair is pending while `attempts < maxAttempts` and dead-lettered once `attempts` reaches the cap, and later failures refresh `lastError`/`lastAt` without pushing the count past it. `0` occurs only for a pair redriven from the dead letter that has not failed again yet in its new round; its next failure counts from `1`. |
| `lastError` | `string` | Only when the most recent recorded failure supplied one | The failure reason handed to `recordAttempt()`, truncated at record time to `MAX_OUTBOX_ERROR_LENGTH` (1024) characters: a truncated value ends with `…[truncated]` and is exactly the cap long, while a value at or under the cap is stored verbatim. A later failure recorded without an `error` clears the field — it is absent, never a stale earlier message — and a redriven entry carries none, because the old error belonged to the exhausted round. |
| `lastAt` | `number` | Always | Milliseconds since the epoch of the most recent recorded failure (the attempt's `at`, or the outbox clock when none was supplied). A redriven pair carries its redrive time here instead, until it fails again. |

Both list readers return fresh copies in first-recorded order —
mutating a returned entry does not affect the ledger — and a success
(`recordAttempt()` with `ok: true`, or `acknowledge()`) removes the
pair entirely, so it appears in neither list and a later failure
starts a new entry at `attempts: 1`.

`SettlementWebhookOutboxStats` is the point-in-time observability
snapshot returned by `stats()` — the same populations as the two
lists, counted without materializing them:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `size` | `number` | Always | Tracked `(endpoint, eventId)` pairs — the same number as the `size` getter, and always `pending + deadLettered`. |
| `pending` | `number` | Always | Pairs that have failed but not yet exhausted their retries (`attempts < maxAttempts`) — the same population as `pending()`, so `stats().pending === pending().length` at the same instant. |
| `deadLettered` | `number` | Always | Pairs that have exhausted their retries (`attempts >= maxAttempts`, which given the cap means `attempts === maxAttempts`) — the same population as `deadLetter()`, the pairs that need a human. |
| `totalAttempts` | `number` | Always | The sum of `attempts` over every tracked pair, dead-lettered pairs included at their capped value — a pair that failed three times contributes `3`, not `1`. It is a cumulative failure count, not a delivery count: a pair stops contributing the moment it is delivered and cleared. |

`stats()` is a pure read returning a fresh object: it records and
drops nothing, and an empty ledger reports four zeros. The reading
rules behind the table: the four fields always arrive in the order
`size`, `pending`, `deadLettered`, `totalAttempts`, each a
non-negative integer, with `size === pending + deadLettered` at
every instant; the dead-letter boundary is inclusive, so a pair at
exactly `maxAttempts` attempts is dead-lettered and one attempt
below the cap is pending; failures recorded past the cap refresh
the pair's `lastError`/`lastAt` without moving `totalAttempts`; a
redriven pair counts as pending with `attempts: 0` and contributes
`0` to `totalAttempts` until it fails again; the call reads no
clock and a rejected `recordAttempt()` moves no counter. The
counters are derived, never stored: the snapshot below carries no
counter field (restore rejects a smuggled one by name), restore
re-derives `pending`/`deadLettered` against the restoring
outbox's `maxAttempts`, and `totalAttempts` keeps each entry's
recorded `attempts` verbatim — a restored entry above the
restoring cap counts as dead-lettered at its full recorded value,
not re-capped. Capacity eviction shows up in the counts at once,
dead letters evicted first. Worked example (`maxAttempts: 3`):
`A/evt-1` failing twice, `A/evt-2` three times, and `B/evt-3` once
reads `{ size: 3, pending: 2, deadLettered: 1, totalAttempts: 6 }`;
one more `A/evt-1` failure reads `{ size: 3, pending: 1,
deadLettered: 2, totalAttempts: 7 }`; redriving `A/evt-1` reads
`{ size: 3, pending: 2, deadLettered: 1, totalAttempts: 4 }`.

`SettlementWebhookOutboxSnapshot` is the persisted form produced by
`exportSnapshot()` and consumed by
`SettlementWebhookOutbox.restore()`:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `v` | `1` | Always | Snapshot format version — the literal `1`, the only version that exists. `restore()` rejects any other value, including a missing `v`, instead of guessing. |
| `entries` | `SettlementWebhookOutboxEntry[]` | Always | One entry per tracked pair, in first-recorded order, each a fresh copy, in exactly the entry shape above (including `attempts: 0` for a redriven pair, which `restore()` accepts). The snapshot is plain JSON data — `JSON.stringify` it to persist it. |

The snapshot carries no configuration and no derived counts: the
pending/dead-lettered boundary is re-derived at restore from each
entry's `attempts` against the *restoring* outbox's `maxAttempts`
(supplied through the restore options), so the same snapshot restored
under a stricter cap can read a pair as dead-lettered that was pending
when exported, and vice versa — the counts are never stored, only the
per-pair records they are counted from. The unsigned snapshot is
trusted configuration, as described above: use the signed envelope
when the persisted file is not fully trusted.

`SettlementWebhookOutboxRetrySummary` is the aggregate outcome of
`retrySettlementWebhookOutbox(outbox, deliverOne, opts?)`:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `attempted` | `number` | Always | `deliverOne` calls made during the run, including calls that threw or resolved to a non-boolean (each is recorded as a failed attempt and the run continues). Across multiple rounds the same pair can be attempted again, so this can exceed the pending count the run started with. `0` on a dry run, which never calls `deliverOne`. |
| `acknowledged` | `number` | Always | Pairs cleared by a successful re-delivery during the run. `0` on a dry run. |
| `stillPending` | `number` | Always | `outbox.pending().length` when the run ended — pairs that still have retries left, including pairs the run never reached because it aborted. |
| `deadLettered` | `number` | Always | `outbox.deadLetter().length` when the run ended. This counts every dead-lettered pair in the ledger at that moment: pairs that exhausted their retries during the run and pairs that were already dead-lettered before it started (which are never attempted). |
| `aborted` | `boolean` | Always | `true` only when the run stopped early because the caller's `signal` aborted at a round boundary. Attempts already made keep their results either way. |
| `wouldRetry` | `SettlementWebhookOutboxRetryDryRunEntry[]` | Dry runs only | The pairs a dry run would have retried, in `pending()` order. Absent on every live run — a live summary never carries the field — and an already-aborted dry run reports an empty list, because the abort stops the run before any pair is selected. |

For a run over a ledger nothing else mutates, the counts close:
`acknowledged + stillPending + deadLettered` equals the number of
pairs the ledger tracked when the run started, because every tracked
pair ends the run either cleared, still pending, or dead-lettered.
Note the two easily confused names: an entry's `attempts` is that
pair's capped consecutive-failure count, while the summary's
`attempted` is the run's uncapped count of `deliverOne` calls; and
`deadLettered` means the same population in `stats()` and in the
summary, read at different moments — whenever `stats()` is called,
versus when the run ended.

`SettlementWebhookOutboxRetryDryRunEntry` is one pair a dry run would
have retried:

| Field | Type | Present | Meaning |
| --- | --- | --- | --- |
| `endpoint` | `string` | Always | The endpoint the pair would have been re-delivered to. |
| `eventId` | `string` | Always | The event the pair would have been re-delivered for. |
| `wouldRetry` | `true` | Always | The literal `true`: this pair is in the pending selection the dry run made. It answers only "would be attempted", never "would succeed" — the dry run never calls `deliverOne`, so a pair whose delivery would fail is still listed. Dead-lettered pairs are never listed. |

Each dry-run entry is a fresh object, and a dry run changes nothing
in the ledger — no delivery, no recording, no sleep — so rehearsing
and then running the live retry still delivers every pair:

```ts
const s = outbox.stats();
if (s.deadLettered > 0) {
  // Page a human with the exhausted pairs: outbox.deadLetter()
}
const preview = await retrySettlementWebhookOutbox(outbox, deliverOne, { dryRun: true });
// preview: { attempted: 0, acknowledged: 0, stillPending, deadLettered, aborted: false,
//            wouldRetry: [{ endpoint, eventId, wouldRetry: true }, ...] }
```

`SettlementWebhookOutboxDeliverOne` is the re-delivery callback
`retrySettlementWebhookOutbox(outbox, deliverOne, opts?)` drives — the
one part of the retry loop the caller supplies:

```ts
export type SettlementWebhookOutboxDeliverOne = (
  endpoint: string,
  eventId: string,
) => Promise<boolean>;
```

| Part | Type | Meaning |
| --- | --- | --- |
| `endpoint` | `string` | The destination URL half of the pair key, exactly as it sits in the round's `pending()` snapshot — the same string `recordAttempt()` stored, never normalized or rebuilt by the runner. |
| `eventId` | `string` | The settlement event half of the pair key. The callback receives the pair key and nothing else: no entry object, no attempt count, no clock reading, no `AbortSignal`, and no payload — exactly two arguments are passed. Rebuilding (and signing) the webhook for the pair is the callback's job; the runner never builds or signs a payload. |
| return value | `Promise<boolean>` | Resolve `true` when the receiver accepted the re-delivery (a 2xx answer), `false` when it did not. The usual implementation wraps `deliverSettlementWebhook`, which resolves `{ status, attempts }` only on a 2xx and throws on failure, so the wrapper returns `true` after the await — typically with `retries: 0`, leaving the retry policy to the runner instead of multiplying the two budgets. A plain synchronous function returning a boolean also works: the runner awaits the result either way. |

How the runner reads each outcome — one `deliverOne` call per
pending pair per round, in that round's `pending()` snapshot order
under the serial default (`maxConcurrency` above 1 lets calls for
different pairs overlap, a new pair starting only when one settles;
the same pair is never in flight twice at once, and rounds run one
after another; dead-lettered pairs are never passed, and a pair
that dead-letters mid-run is not revisited by a later round):

| Outcome | What the runner records |
| --- | --- |
| Resolves `true` | `acknowledge(endpoint, eventId)`: the pair is cleared from the ledger entirely, so a later failure starts counting from 1 again, and the summary's `acknowledged` rises by one. |
| Resolves `false` | A failed attempt (`recordAttempt({ endpoint, eventId, ok: false, at })`) stamped with the round's resolved clock: `attempts` rises by one toward the cap, `lastAt` becomes the round time, and `lastError` is cleared — no error was supplied, so the field is absent rather than a stale earlier message. |
| Throws or rejects | The same failed attempt, with `error` set to the thrown value's message (`Error` instances contribute their `message`; anything else is recorded as `String(err)`, so throwing `"plain string"` records `plain string` and throwing `42` records `42`). The message passes through `recordAttempt()`'s usual truncation to `MAX_OUTBOX_ERROR_LENGTH` (1024) characters ending in `…[truncated]`. A synchronous throw is treated exactly like a rejection. The run continues with the remaining pairs — a throwing transport never crashes the runner. |
| Resolves to a non-boolean | The same failed attempt, with the named error `retrySettlementWebhookOutbox: deliverOne must resolve to a boolean, got <typeof>` — `got string` for `"yes"`, `got number` for `1`, `got undefined`, and `got object` for `null` (that is what `typeof null` reports). Truthiness is never read as acceptance: resolving `1` records a failure, not a success. The run continues with the remaining pairs. |

Reading rules that follow from the table:

- Every call counts in the summary's `attempted`, including calls
  that threw or resolved to a non-boolean; only a `true` resolution
  counts in `acknowledged`. Across rounds the same still-pending
  pair is called again, so `attempted` can exceed the pending count
  the run started with.
- All failures recorded within one round share the round's single
  resolved clock reading as their `at` — the callback is not handed
  a timestamp, and a clock that goes bad mid-round cannot split the
  round's ledger entries across two times (it fails the run at the
  next round's boundary instead, with earlier rounds kept).
- The wrapper's catch is a real choice, not boilerplate: catching
  the delivery error and returning `false` records the failure with
  `lastError` cleared, while letting the throw escape preserves the
  delivery message (for example `webhook delivery to <url> failed
  after 1 attempt: …`) in `lastError` for whoever triages the dead
  letter. Either way the pair counts one failed attempt.
- A `deliverOne` that is not a function is a caller bug, not a
  delivery outcome: the runner throws
  `retrySettlementWebhookOutbox: deliverOne must be a function`
  before any pair is touched — on dry runs too, since the callback
  is validated before the rehearsal branch. The validation order
  is fixed — the `outbox` instance check first, then `deliverOne`,
  then the `opts` fields (`maxRounds`, `backoffMs`, `jitterMs`,
  `maxConcurrency`, `signal`, `sleepImpl`, `now`, `dryRun`) — so a
  bad callback is named even when `opts` is also malformed.
- A dry run (`dryRun: true`) never calls `deliverOne` at all; the
  callback's behaviour cannot make a rehearsal predict success.
- The runner's `signal` aborts at round boundaries and does not
  cancel a `deliverOne` call already in flight — a round in flight
  runs to its end, with its results recorded. The callback is not
  handed the signal, so a wrapper that wants prompt cancellation
  closes over the same `AbortSignal` and passes it to
  `deliverSettlementWebhook`'s `signal` option, which aborts the
  in-flight request and its backoff sleep.

```ts
const controller = new AbortController();
const summary = await retrySettlementWebhookOutbox(
  outbox,
  async (endpoint, eventId) => {
    const webhook = rebuildSignedWebhook(endpoint, eventId); // caller's store
    // No try/catch: a delivery failure throws, and the runner records
    // its message as the pair's lastError. Returning false instead
    // would record the same failed attempt with lastError cleared.
    await deliverSettlementWebhook(endpoint, webhook, {
      retries: 0,
      signal: controller.signal,
    });
    return true;
  },
  { maxRounds: 3, backoffMs: 1000, signal: controller.signal },
);
// summary.attempted counts every call above, thrown ones included;
// summary.acknowledged counts only the pairs that resolved true.
```

Honest limit: these types describe an in-memory ledger and an
in-process runner. The outbox never retries on its own, the runner
persists nothing, and a process that dies loses the ledger unless it
exported a snapshot first — retries across restarts or processes must
be built over shared storage, with these shapes as the per-pair
record to store.

For a whole batch of escrows, `buildSettlementReports(inputsList)` takes
the same per-escrow inputs as `buildSettlementReport` and returns one
`{ escrowId, report }` or `{ escrowId, error }` result per input, in input
order — a non-terminal escrow or a corrupted history fails only its own
entry, never the whole batch, and building reports mutates nothing.
One exception: a repeated `escrowId` in the batch aborts the whole call —
it throws an error naming the duplicate id(s) and produces no reports, so
a mistyped batch list can never double-count one settlement in
`summarizeSettlementReports`. Calling the single-escrow
`buildSettlementReport` twice for the same escrow stays legitimate.
`summarizeSettlementReports(results)` aggregates such a batch into one
reconciliation summary — per-outcome counts, error count, total locked
deposit, total inflow/outflow, the still-locked remainder
(`totalRemaining`, the sum of each successful report's `remaining` —
the money still held in partially-released escrows), and per-party net
totals — summing the already cent-rounded figures from each report
(aggregates are `round2` as well); error entries are counted but never
enter the money totals, and an empty batch yields an all-zero summary.
A repeated `escrowId` among the reports throws
`invalid summarizeSettlementReports: duplicate report escrowId: "<id>"`
before any figure is summed — the same settlement must never be counted
twice in the day-end totals (the batch builder and `reconcileSettlements`
already refuse duplicates the same way); error entries carry no report
and never trigger the check. A null or non-object entry in the batch
throws `invalid summarizeSettlementReports: results[N] must be an
object, got …` naming the first offending index, also before any figure
is summed — a mistyped entry can no longer die as a bare `TypeError` or
be silently counted as a failed escrow.
If any running total would leave the finite range — a hand-built or
upstream report carrying astronomical figures, or a batch whose figures
sum past `Number.MAX_VALUE` — the call throws
`settlement reports summary computation overflowed: inputs too large`
instead of returning `Infinity` totals; and every successful report is
shape-checked with the same `assertReportShape` the JSON/CSV renderers
apply before any figure is summed — an unknown `outcome`, an unknown
party role, a non-array `parties`, or a missing/non-finite `deposit` /
total / `remaining` throws
`invalid settlement reports summary: …` and returns no summary, so a
hand-built report can no longer produce an outcome count of `NaN`
(serialized as `null`) while its inflow is still added. Error entries
carry no report and are never checked; a hand-built report should go
through `parseSettlementReportJson` or `buildSettlementReport` first.
Read the still-locked remainder from `totalRemaining`, not from
`totalDeposit - totalOutflow`: a partial report's ledger runs over the
full deposit, so that difference is 0 even while money is still
locked. The summary also carries a per-currency breakdown,
`byCurrency`, keyed by each report's ISO 4217 code (reports built
without a currency — their report carries no `currency` key at all —
land in the bucket named by the exported
`UNSPECIFIED_SETTLEMENT_CURRENCY` constant, `"UNSPECIFIED"`, never
folded into a real currency's bucket): each bucket sums
only its own currency's reports, so a mixed-currency batch can be read
bucket by bucket as single-currency money, and each bucket carries its
own `totalRemaining` on the same rule. The top-level totals are kept
for backward compatibility and still sum raw figures across currencies
— read `byCurrency`, not the top-level totals, when the batch may mix
currencies.

The summary also has canonical text forms, so a caller doing batch
reconciliation no longer has to hand-write the export — the same
strict render/parse paradigm as the single-report CSV/JSON pair, for
the whole summary:

```ts
import {
  parseSettlementReportsSummaryCsv,
  parseSettlementReportsSummaryJson,
  renderSettlementReportsSummary,
  renderSettlementReportsSummaryCsv,
  renderSettlementReportsSummaryJson,
  summarizeSettlementReports,
} from "@toniadreal/escrow-state-machine-ts";

const summary = summarizeSettlementReports(results);
renderSettlementReportsSummaryCsv(summary);
// => "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced\nsummary,,,4,3,1,31890.00,31890.00,31890.00,6378.00,,true\noutcome,released,1,..."
renderSettlementReportsSummaryJson(summary);
// => '{"total":4,"reports":3,"errors":1,"outcomes":{"released":1,...},"totalDeposit":31890,...}'
renderSettlementReportsSummary(summary);
// => "Settlement reports summary\nReports: 3 (errors: 1)\nReleased: 1\n..."
parseSettlementReportsSummaryCsv(renderSettlementReportsSummaryCsv(summary)); // => the same summary
parseSettlementReportsSummaryJson(renderSettlementReportsSummaryJson(summary)); // => the same summary
```

For a log line or a terminal paste, `renderSettlementReportsSummary`
renders the same summary as plain human-readable text — title line,
counts line, four outcome rows, four money lines, one row per party,
one row per currency bucket, a `balanced` line, and a units line, in
that fixed order. Money is spelled with exactly two decimals, the
same spelling the CSV uses. It is a display form, not an interchange
form: there is no parser back (the CSV and JSON renderers are the
round-trippable text forms), and the units line says so in the output
itself — the top-level totals sum raw figures across currencies, so a
mixed-currency batch must be read bucket by bucket. The renderer
applies the same shape check as the CSV/JSON renderers and throws
`cannot render settlement reports summary: …` on a malformed summary
instead of emitting a document that reads consistent but is not.

The CSV is a table with one `summary` row (the batch totals), four
`outcome` rows in fixed order, four `party` rows in canonical role
order, and one `currency` row per `byCurrency` bucket in alphabetical
order (the `UNSPECIFIED` bucket sorts as the literal string it is) —
a row that pastes straight into a reconciliation spreadsheet or a
settlement statement. Money is the same cent value the JSON form
carries as a number, spelled with exactly two decimals; counts are
canonical integers. The JSON writes the same eleven fields as
numbers, in canonical key order, for the API/storage hop. Unlike the
single-report CSV, which drops the deposit breakdown and audit
window, the summary CSV carries the whole summary: a parsed value is
the full summary and re-renders byte-identically. Both parsers are
strict and fail closed — a bad header, a wrong column count, rows out
of canonical order, a non-canonical amount (`31890.0`, `1e3`,
`007`), a negative count or total, a `total` that does not equal
`reports + errors`, outcome counts that do not sum to `reports`,
party ledgers whose sums disagree with the totals, currency buckets
whose sums disagree with the top-level totals (including
`totalRemaining`), a `balanced: true` over disagreeing totals, a
missing or unknown field, or string amounts in JSON all throw with
the direction's prefix instead of returning a half-summary — and both
renderers apply the same shape check before emitting text, so a
malformed object never becomes a plausible-looking document. CRLF
endings, a trailing newline, trailing blank lines, a UTF-8 BOM, and
RFC 4180 quoted fields are transport artifacts and parse. Top-level
totals still sum raw figures across currencies — read `byCurrency`,
not the top-level totals, when the batch may mix currencies — and
import is structural validation only, not a re-verification of the
audit histories the summary claims to summarize. The JSON form also
has a keyed mode for that hop: pass `{ auditKey }` to
`renderSettlementReportsSummaryJson` / `parseSettlementReportsSummaryJson`
and the summary travels as an HMAC-SHA256 envelope
`{ v: 1, summary, mac }` instead of the bare summary — the same
`auditKey` shape the keyed audit hash chain takes, the same
`{ v: 1, <payload>, mac }` envelope shape as the signed snapshots,
and the MAC is compared in constant time. A wrong key, a tampered
summary or MAC, a non-`1` version, or any extra envelope field all
fail closed, and the two forms never accept each other, so a signed
import cannot silently downgrade to the unkeyed form. The MAC
authenticates the document only: it still does not re-verify the
audit histories, and the key itself is never written into the text.
#### Tamper-evident settlement report summaries

A settlement summary is a money document: whoever can edit the
stored file can move a total — or move money between parties while
every sum still balances. The keyed JSON form exists for that hop —
`renderSettlementReportsSummaryJson(summary, { auditKey })` wraps
the summary in an HMAC-SHA256 envelope so a silent edit to any
figure, at any nesting level, is detected at import, and
`parseSettlementReportsSummaryJson(text, { auditKey })` fails
closed on every forgery shape: a tampered field, an
arithmetic-consistent edit that moves money between party ledgers
with the sums intact, a MAC re-computed under a guessed key, a
wrong key, or a downgrade attempt that drops the envelope and
parses as plain JSON. The envelope type is
`KeyedSettlementReportsSummaryJson` (`src/settlementReport.ts`,
re-exported from the package entry):

| Field | Form | Meaning |
| --- | --- | --- |
| `v` | The number `1` (any numeric spelling, `1e0` included) | Envelope version. It sits outside the MAC coverage — the MAC authenticates the summary, not the tag — and any other value is rejected (`unsupported keyed summary version …`) before the MAC is compared, so a future format can never be read as this one. |
| `summary` | The eleven-field `SettlementReportsSummary` | The batch position being authenticated, written in canonical field order. On parse it must still pass the full shape and self-consistency check after the MAC verifies. |
| `mac` | 64 lowercase hex characters | HMAC-SHA256 over the canonical JSON of `summary`: object keys sorted recursively (outcomes, party ledgers, and currency buckets included), array order preserved, no whitespace. A JSON round-trip that reorders keys — or a pretty-printer that reflows the document — therefore still verifies, while any figure change, or a party-array reorder, does not. |

Reading rules, each pinned by
`test/keyedSettlementReportsSummary.test.ts` against
`src/settlementReport.ts`:

- Check order is deliberate and differs by direction. Render: key
  first (an empty or mistyped `auditKey` is a configuration error,
  never a verification result), then the shape and
  self-consistency check, then the MAC — a malformed summary is
  refused before any document exists. Parse: envelope shape first
  (exactly `v`/`summary`/`mac`, `v` exactly `1`, `mac` exactly 64
  lowercase hex characters), then the MAC in constant time, then
  the summary shape — so a correctly-signed but malformed summary
  reports a shape error, and a tampered one reports
  `mac mismatch` even when the edit kept the arithmetic
  consistent.
- The MAC comparison guards the decoded length before
  `timingSafeEqual`: a forged or truncated-then-padded digest is a
  `mac mismatch` verdict, never a length exception. A digest that
  is not 64 lowercase hex characters at all (truncated, overlong,
  uppercase, non-hex, or not a string) fails earlier, at the
  format gate.
- Canonicalization fails closed instead of normalizing: a
  non-finite figure (JSON text `1e999` parses as `Infinity`)
  reports as a MAC mismatch rather than being MACed as the `null`
  `JSON.stringify` would have substituted, and the render-side
  shape check refuses non-finite and `undefined` figures before
  canonicalization is reached.
- The key is a non-empty string or `Buffer` (the same `auditKey`
  shape the keyed audit hash chain takes, `EscrowOptions.auditKey`);
  the two shapes holding the same bytes produce the same MAC and
  verify each other's documents. The renderer writes only the
  three envelope fields and never serializes the key in any
  encoding. An explicit `undefined` key is an omission at runtime
  (the plain form); the type layer rejects it under
  `exactOptionalPropertyTypes`.
- The two forms never accept each other, in either direction, so
  a signed import cannot silently downgrade to the unkeyed form.
  Both calls are pure: rendering snapshots the summary (mutating
  the input afterwards changes nothing), and each parse returns a
  fresh object graph.
- This MAC is a different layer from the batch audit chain
  (`settlementReportsBatchAuditKey`): the chain MACs the
  individual reports in sequence, this envelope MACs the summary
  document itself, and the two keyed forms never accept each
  other's documents — a summary envelope fed to
  `parseSettlementReportJson` fails its envelope check even under
  the same key.
- Honest limit: a MAC is not a signature. Anyone holding the key
  can mint a valid envelope, so key storage and distribution
  remain the caller's responsibility, and the MAC authenticates
  the document only — it does not re-verify the audit histories
  the summary claims to summarize (that still belongs to
  `verifyHistoryChain` over the escrows' own histories).

```ts
import {
  parseSettlementReportsSummaryJson,
  renderSettlementReportsSummaryJson,
} from "@toniadreal/escrow-state-machine-ts";

// The golden batch summary from the example above.
const text = renderSettlementReportsSummaryJson(summary, { auditKey: "settlement-audit-key" });
// => '{"v":1,"summary":{"total":4,"reports":3,"errors":1,"outcomes":{"released":1,"refunded":1,"expired":0,"split":0,"partially-released":1},"totalDeposit":31890,"totalInflow":31890,"totalOutflow":31890,"totalRemaining":6378,"parties":[...],"byCurrency":{...},"balanced":true},"mac":"05194995bb49ef1e977266cac04e8d138b66f016b0793f2b53a1657c1b087830"}'
parseSettlementReportsSummaryJson(text, { auditKey: "settlement-audit-key" });
// => the same summary

// An arithmetic-consistent forgery: 100 moved from the platform
// fee to the creator, nets adjusted, so every party sum still
// equals the totals and the shape check still passes.
const forged = JSON.parse(text);
forged.summary.parties = forged.summary.parties.map((p) =>
  p.party === "creator" ? { ...p, inflow: p.inflow + 100, net: p.net + 100 }
  : p.party === "platform" ? { ...p, inflow: p.inflow - 100, net: p.net - 100 }
  : p);
parseSettlementReportsSummaryJson(JSON.stringify(forged), { auditKey: "settlement-audit-key" });
// => throws "cannot parse settlement reports summary JSON: mac mismatch"
```


The CSV form has the same keyed mode as a trailer line: pass
`{ auditKey }` to `renderSettlementReportsSummaryCsv` /
`parseSettlementReportsSummaryCsv` and a `#mac:v1:<hex>` line is
appended after the last table row — an HMAC-SHA256 over the
domain-separated input `settlement-reports-summary-csv:v1\n` plus
the plain CSV text, the same trailer shape as the keyed
single-report CSV, with a distinct domain tag so a trailer minted
for one document kind never verifies as another. The plain rows
stay byte-identical; the parser normalizes the BOM / CRLF /
trailing-blank transport noise, compares the MAC in constant time
before any CSV parsing, and only then runs the structural and
arithmetic checks, so a correctly-signed but arithmetically wrong
table still fails arithmetic. A wrong key, a tampered total or MAC,
a missing trailer, or a non-`v1` trailer all fail closed, and the
two forms never accept each other. The MAC authenticates the CSV
text only: it does not re-verify the audit histories, carries no
expiry, and the key is never written into the text.

Against an external payment ledger, `reconcileSettlements(reports, ledger)`
pairs reports with ledger rows by `escrowId` and returns five groups —
`matched`, `reportOnly`, `ledgerOnly`, `amountMismatch`, and
`currencyMismatch` — so both directions of a gap are visible: a
settlement the ledger never paid, and a ledger payment no report
accounts for. The report's amount is its `totalOutflow`, compared at
cent precision — except for a `partially-released` report, which is
compared against `partialSettlement.released`, the slice that actually
left escrow; a mismatch there reports `reportAmount` as the released
slice with a `reason` naming the partial-release basis, so a ledger
carrying the honest slice (4,252 of a 10,630 deposit) matches instead
of being misread as a 6,378 shortfall. A ledger row with no recorded amount matches on the
reference alone, and a duplicated report or ledger id or a malformed row fails
fast instead of pairing ambiguously. An `escrowId` longer than 256 characters
on either side is rejected outright (`invalid reconcileSettlements: … must be
at most 256 characters, got N`): the library can never mint an id that long
(the escrow constructor caps it at `MAX_ESCROW_ID_LENGTH`), so an overlong id
at the reconcile entry is a malformed input, not a pairing to attempt. The
same cap applies where a report is restored from CSV or JSON, so a
hand-built document carrying an overlong id is refused at the shape check
instead of only at reconciliation. The build path enforces it too:
`buildSettlementReport` throws `cannot build settlement report: …` on an
empty or overlong `escrowId` before the currency check, the chain check,
or any money math runs, so a report the library builds can always be
parsed and reconciled by the library itself; before even that, a
non-object `inputs` (or a missing/non-object `deposit`) throws the same
named family instead of a bare `TypeError` from destructuring. In the
batch wrapper a build failure is recorded per escrow, never aborting
the batch. The history
helpers `depositAmountFromHistory` / `releasedAmountFromHistory` validate
an explicitly passed label the same way; omit the label and the default
`"escrow"` is only an error-message label, not a report identity. When both sides carry a currency
code and the codes differ, the pair lands in `currencyMismatch` and in
no other group, even when the amounts also disagree; when either side
omits the code, the previous rules apply unchanged. The function is
pure: it reads both inputs, dispatches nothing, and an empty batch
against an empty ledger returns five empty groups.

The reconcile result types (`src/settlementReport.ts`, re-exported
from the package entry) are three plain-data shapes. The ledger side
of a pairing is a `LedgerSettlement`: an `escrowId: string` plus two
optional fields, `amount?: number` and `currency?: string` (an ISO
4217 alpha-3 code, shape-checked as three uppercase letters, registry
membership not verified). Both optional fields matter below: an
omitted amount and an omitted currency each change which group a pair
can land in. Every report lands in exactly one of `matched`,
`reportOnly`, `amountMismatch`, or `currencyMismatch`, and every
ledger row either pairs with a report or lands in `ledgerOnly`, so
the four report-group lengths always sum to the report count:

`ReconcileSettlementsResult` (the return of
`reconcileSettlements(reports, ledger)`; all five fields always
present, each group in input order — the report groups in `reports`
order, `ledgerOnly` in `ledger` order — and holding the caller's own
report and ledger objects, never copies):

| Field | Type | Group rule |
| --- | --- | --- |
| `matched` | `SettlementReport[]` | Paired by `escrowId`, not currency-mismatched, and either the ledger row recorded no amount (a reference-only match) or the amounts agree at cent precision. |
| `reportOnly` | `SettlementReport[]` | No ledger row carries the report's `escrowId`: a settlement the ledger never paid. |
| `ledgerOnly` | `LedgerSettlement[]` | No report carries the row's `escrowId`: a ledger payment no report accounts for. |
| `amountMismatch` | `SettlementAmountMismatch[]` | Paired by `escrowId`, the ledger row recorded an amount, and the amounts disagree at cent precision (and the pair is not currency-mismatched — see the verdict order below). |
| `currencyMismatch` | `SettlementCurrencyMismatch[]` | Paired by `escrowId`, both sides carry a currency code, and the codes differ. |

`SettlementAmountMismatch` (one paired disagreement on money; the
entry object is built per call, while `report` and `ledger` are the
caller's own objects):

| Field | Type | Meaning |
| --- | --- | --- |
| `report` | `SettlementReport` | The report whose settled amount disagrees with the ledger. |
| `ledger` | `LedgerSettlement` | The ledger row carrying the same `escrowId`. |
| `reportAmount` | `number` | The report-side figure that was compared: `totalOutflow` for the terminal outcomes, `partialSettlement.released` for a `partially-released` report — the amount that actually left escrow, which is what the ledger records. Never `undefined`. |
| `ledgerAmount` | `number` | The amount recorded on the ledger row. Never `undefined`: a row with no recorded amount is a reference-only match, not a disagreement. |
| `reason` | `string` (optional) | Why the report side carries this figure, present only when it is not the plain `totalOutflow`: for a `partially-released` report, exactly `"partial release: compared against partialSettlement.released, not totalOutflow"`. Absent for terminal outcomes, where the figure is `totalOutflow` and needs no explanation. |

`SettlementCurrencyMismatch` (one paired disagreement on the currency
label; exactly these four fields, and deliberately no amount fields —
the pair's amounts were never compared):

| Field | Type | Meaning |
| --- | --- | --- |
| `report` | `SettlementReport` | The report whose currency disagrees with the ledger row. |
| `ledger` | `LedgerSettlement` | The ledger row carrying the same `escrowId`. |
| `reportCurrency` | `string` | The currency code from the report. Never `undefined`: a pair is only currency-compared when both sides carry a code. |
| `ledgerCurrency` | `string` | The currency code from the ledger row. Never `undefined`, for the same reason. |

Three reading rules complete the contract. The currency verdict
comes first and stands alone: a pair whose codes both exist and
differ lands in `currencyMismatch` and in no other group, even when
its amounts also disagree, because figures in different currencies
are not comparable numbers — the code disagreement is the more
fundamental break, and reporting both verdicts would double-count
one bad pairing. No conversion is ever performed: a code is a label,
and a label disagreement is itself the finding. When either side
omits its code there is no currency verdict at all, and the amount
rules decide the pair. The amount verdict is taken at cent precision
(`round2` on both sides), the library's money model: a ledger figure
that differs only by float noise matches, a one-cent difference is a
mismatch; and a ledger row with no recorded amount can never be an
`amountMismatch` — it pairs on the reference alone and lands in
`matched`, which asserts the pairing, not that any amount was
verified. The `reason` field tracks the comparison basis exactly: it
is present precisely when `reportAmount` is a partial report's
released slice, and a hand-built `partially-released` report carrying
no `partialSettlement` (never produced by `buildSettlementReport`)
falls back to `totalOutflow` with no `reason`. Validation runs
before any pairing, so a malformed or duplicated input throws
instead of returning a partial result; an empty report batch against
an empty ledger returns five empty groups.

```ts
import { reconcileSettlements } from "escrow-state-machine-ts";

const result = reconcileSettlements(reports, ledgerRows);
const chase = [
  ...result.reportOnly.map((report) => report.escrowId),
  ...result.amountMismatch.map((mismatch) => mismatch.report.escrowId),
];
// currencyMismatch pairs need the code fixed first: their amounts
// were never compared, so no amount verdict exists for them yet.
```

To answer what changed between two stored reports of the same escrow,
`diffSettlementReports(a, b)` compares them field by field and returns
a `SettlementReportDiff` carrying only the fields that moved — an
identical pair diffs to `{}`. Money compares at integer-cent precision,
never on raw floats, so sub-cent noise is not a change; a moved
`settlementRef` is its own entry too, so a re-settlement against a new
payment is visible even when every figure agrees, and a moved
`refundRef` is its own entry the same way, so a re-refund against a new
refund is visible even when every figure agrees; parties align
by role, with a role present on one side only reported as added or
removed instead of silently dropped; and a `balanced` flip is its own
entry, so a report that stopped balancing is visible even when no
single amount looks wrong. Both inputs must be reports at all first:
a missing `deposit`, `parties`, total, event count, or `balanced`
flag, a wrong-type money figure, or an unknown `outcome` throws
`invalid settlement report diff: …` before any field compare
(backlog #1293), so a record-shaped but field-missing input no longer
dies with a bare `TypeError` or reports a phantom move. Reports of
different escrows throw
`settlement report diff failed: cannot diff reports of different escrows …`,
the same fail-fast identity rule `diffEscrowSnapshots` uses for
snapshots. The function is pure and returns detached copies.

The report diff types (`src/settlementReport.ts`, re-exported from
the package entry) are three plain-data shapes built on one rule:
absent means unchanged. Every field of `SettlementReportDiff` is
optional, so two identical reports diff to `{}` and a field present
in the diff always carries a real move — there is no
`changed: false` placeholder to filter out. The `escrowId` itself
is never reported: it is the identity the two reports must share,
and reports of different escrows throw instead of diffing.

`SettlementReportDiff` (the return of `diffSettlementReports(a, b)`;
each present field is a `{ from, to }` pair holding the `a` value
and the `b` value, with object values as detached copies):

| Field | `{ from, to }` types | Reported when |
| --- | --- | --- |
| `currencyChanged` | `string \| undefined` | The currency codes differ; an absent code and a present one are different states. |
| `settlementRefChanged` | `string \| undefined` | The settlement references differ — a re-settlement against a new real-world payment is a change even when every figure agrees. |
| `refundRefChanged` | `string \| undefined` | The refund references differ, the same rule on the refund side. |
| `outcomeChanged` | `SettlementOutcome` (`"released" \| "refunded" \| "expired" \| "split" \| "partially-released"`) | The outcomes differ. |
| `releasePathChanged` | `string \| undefined` | The release paths differ, absent versus present included. |
| `depositChanged` | `FeeBreakdown` | Any deposit money field moves at integer-cent precision, or the `complexityMultiplier` differs at all — the multiplier is a plain ratio and compares exactly, not at cent precision. |
| `settlementChanged` | `Settlement \| undefined` | The settlement figures move at cent precision, or the settlement is present on one side only. |
| `splitSettlementChanged` | `ArbitrationSplitSettlement \| undefined` | The split figures (including its `balanced` flag) move, or the split is present on one side only. |
| `partialSettlementChanged` | `PartialSettlement \| undefined` | The partial figures move at cent precision, or the partial settlement is present on one side only. |
| `remainingChanged` | `number \| undefined` | The still-locked remainder moves at cent precision, or appears/disappears. |
| `partiesChanged` | `SettlementReportPartiesDiff` | At least one party role was added, removed, or changed (see below); absent when the party ledgers are identical. |
| `totalInflowChanged` | `number` | The inflow total moves at cent precision. |
| `totalOutflowChanged` | `number` | The outflow total moves at cent precision. |
| `balancedChanged` | `boolean` | The `balanced` flag flips — its own entry, so a report that stopped balancing is visible even when no single amount looks wrong. |
| `eventCountChanged` | `number` | The audit event counts differ (exact compare; counts are integers, not money). |
| `firstEventAtChanged` | `string \| undefined` | The audit window's first timestamp differs. |
| `lastEventAtChanged` | `string \| undefined` | The audit window's last timestamp differs. |
| `terminalSeqChanged` | `number \| undefined` | The terminal entry's sequence differs, absent versus present included. |
| `terminalHashChanged` | `string \| undefined` | The terminal entry's hash differs, absent versus present included. |

`SettlementReportPartiesDiff` (how the party ledgers moved; all
three fields always present once `partiesChanged` itself is
present, each role listed at most once):

| Field | Type | Meaning |
| --- | --- | --- |
| `added` | `PartyRole[]` | Roles present in `b`'s parties but not in `a`'s, in `b`'s party order. |
| `removed` | `PartyRole[]` | Roles present in `a`'s parties but not in `b`'s, in `a`'s party order. |
| `changed` | `SettlementReportPartyDiff[]` | Roles present on both sides whose ledger row moved, in `a`'s party order. |

`SettlementReportPartyDiff` (one role whose ledger moved):

| Field | Type | Meaning |
| --- | --- | --- |
| `role` | `PartyRole` (`"sponsor" \| "creator" \| "platform" \| "referrer"`) | The party role the two rows belong to. |
| `from` | `PartyLedger` | The `a` row, as a detached copy — mutating it never touches either compared report. |
| `to` | `PartyLedger` | The `b` row, likewise detached. |

A `PartyLedger` row is `{ party, label, inflow, outflow, net }`
with `net` defined as `inflow − outflow`. A role counts as changed
when its `label` differs (exact compare) or any of `inflow`,
`outflow`, or `net` moves at integer-cent precision — a
label-only rename is a move, sub-cent float noise is not. Parties
align by role, never by array position, so reordering the party
rows is not a change; a role listed twice on one side compares by
its first row (the build path never emits a duplicate role).

Three reading rules complete the contract. Money compares at
integer-cent precision everywhere in this diff (`Math.round(n *
100)` on both sides), the library's money model: figures that
differ only below a cent are the same amount, a one-cent
difference is a change. Both inputs are shape-checked before any
field compare, so a non-report throws instead of diffing as "no
change" — but the diff is a comparison, not a validation: it does
not re-check that either report's figures are internally
consistent or that its history chain holds. And the call is pure:
neither report is mutated, and every object the diff carries —
the `FeeBreakdown`, settlement, and party-row copies — is
detached from the inputs.

```ts
import { diffSettlementReports } from "escrow-state-machine-ts";

const diff = diffSettlementReports(stored, rebuilt);
if (diff.balancedChanged) {
  // the rebuilt report stopped balancing: investigate before paying
}
for (const party of diff.partiesChanged?.changed ?? []) {
  // party.role moved from party.from.net to party.to.net
}
```

To answer what changed between two stored batch summaries — the same
reconciliation question one level up — `diffSettlementReportsSummaries(a, b)`
compares two `SettlementReportsSummary` values field by field and
returns a `SettlementReportsSummaryDiff` carrying only the fields that
moved; identical summaries diff to `{}`. Counts compare exactly and
money compares at integer-cent precision, the same rule as the
single-report diff; `outcomes` is one entry carrying the whole
five-tier record, parties align by role, and currency buckets align by
code, with a code present on one side only reported as added or
removed instead of silently dropped — a summary always carries
exactly the four party roles, so a missing role throws the shape
error below instead of diffing as removed. Both inputs must be
summaries at all first: a missing or unknown field, a non-integer
count, a non-cent-exact or non-finite money figure, a malformed
party entry, or a malformed currency bucket throws
`invalid settlement reports summary diff: …` before any field
compare (backlog #1292), so a record-shaped but field-missing input
no longer dies with a bare `TypeError` or reports a phantom move.
A summary carries no batch id,
so — unlike the single-report diff, which refuses to cross escrows —
there is no identity guard: diffing summaries of two different batches
is the caller's responsibility. The function is pure and returns
detached copies, and like the single-report diff it is a comparison,
not a validation: it does not re-check that either summary's
`totalRemaining` equals the sum of its reports' `remaining`, that its
currency buckets sum to the top-level totals, or that `balanced`
agrees with its totals.

The nested shapes of `SettlementReportsSummaryDiff` are four exported
subtypes, checked field by field against `src/settlementReport.ts`:

| Type | Fields | Reading rules |
| --- | --- | --- |
| `SettlementReportsSummaryPartyDiff` | `role: PartyRole`, `from: PartyLedger`, `to: PartyLedger` | One role's move. A row counts as moved when its `label` differs or any of `inflow`/`outflow`/`net` differs at integer-cent precision — a label-only rename is a move, a one-cent move is a move, and cent rounding (not truncation) decides, so `0.28 → 0.29` reports. `from`/`to` are detached copies in the `PartyLedger` field order (`party`, `label`, `inflow`, `outflow`, `net`). |
| `SettlementReportsSummaryPartiesDiff` | `added: PartyRole[]`, `removed: PartyRole[]`, `changed: SettlementReportsSummaryPartyDiff[]` | Present as `partiesChanged` only when at least one list is non-empty; once present, all three lists are present even when empty. `changed` follows `a`'s party order (row reorder alone is not a change). A shape-valid summary always carries exactly the four roles, so `added`/`removed` stay empty through this entry point — a missing or duplicated role throws the shape error instead of diffing. |
| `SettlementReportsSummaryCurrencyDiff` | `currency: string`, `from: SettlementCurrencySummary`, `to: SettlementCurrencySummary` | One bucket's move. A bucket counts as moved when `reports` differs exactly or any of its four money figures differs at integer-cent precision. `from`/`to` are detached copies in the bucket field order (`reports`, `totalDeposit`, `totalInflow`, `totalOutflow`, `totalRemaining`). |
| `SettlementReportsSummaryCurrenciesDiff` | `added: string[]`, `removed: string[]`, `changed: SettlementReportsSummaryCurrencyDiff[]` | Present as `byCurrencyChanged` only when at least one list is non-empty; once present, all three lists are present even when empty. `added` follows `b`'s key order; `removed` and `changed` follow `a`'s. A code present on one side only is reported whole in `added`/`removed`, never field by field in `changed`. |

The parent diff carries only the fields that moved, in declaration
order (`totalChanged`, `reportsChanged`, `errorsChanged`,
`outcomesChanged`, `totalDepositChanged`, `totalInflowChanged`,
`totalOutflowChanged`, `totalRemainingChanged`, `partiesChanged`,
`byCurrencyChanged`, `balancedChanged`); every scalar entry is
exactly `{ from, to }`. Money that is not cent-exact never reaches
the cent-precision compares: the shape gate rejects it first with
the field named (for example `parties.creator.inflow` or
`byCurrency.USD.totalInflow`), so sub-cent drift throws rather than
diffing as no change. Every object and list in the diff is a fresh
detached copy — mutating the diff never touches either summary, and
re-diffing the same inputs is unaffected.

```ts
const diff = diffSettlementReportsSummaries(lastNight, tonight);
for (const party of diff.partiesChanged?.changed ?? []) {
  // party.role: party.from.net -> party.to.net (label renames included)
}
for (const code of diff.byCurrencyChanged?.added ?? []) {
  // a currency bucket that was not in last night's summary at all
}
```

Currency: `buildSettlementReport({ ..., currency: "USD" })` accepts an
optional ISO 4217 alpha-3 code — exactly three uppercase letters, checked
for shape only, not against the published registry. Anything else throws
`invalid settlement currency: …` before any money math runs, and in the
batch wrapper that failure is recorded per escrow, never aborting the
batch. The code rides the report, the webhook payload, and both batch
wrappers verbatim; omit it and every shape stays exactly as before. It
is a label only: amounts are never converted, so a batch mixing
currencies still sums raw figures at the top level of the summary — read
the summary's per-currency `byCurrency` buckets, not the top-level
totals, when the batch may mix currencies. Each bucket also carries its
own `totalRemaining`, so the still-locked remainder is readable per
currency too. Reconciliation is the one place a currency
difference is a first-class finding: `reconcileSettlements` puts a
report/ledger pair whose codes differ into `currencyMismatch` (a
ledger row may carry its own optional `currency`, shape-checked the
same way), so a USD report paired with a stablecoin-denominated ledger
row is flagged instead of silently matching on equal numbers.

Settlement reference: a `released` report carries the terminal
RELEASE entry's `settlementRef` on `SettlementReport.settlementRef` —
the one pointer from the audit report to the real-world payment (bank
wire, chain transaction, payout id) that settled the escrow. A release
without a ref, and every other outcome, omit the key, so those shapes
are unchanged. The ref rides the CSV export (a `settlementRef` column
on every row, empty when absent) and the JSON export verbatim, appears
as a `Settlement ref:` line in the plain-text render, and is a
first-class diff field: `diffSettlementReports` reports a moved ref as
`settlementRefChanged`, so a re-settlement against a new payment is
visible even when every figure agrees. CSV files written before the
column existed (7-column header) still parse, with the ref simply
absent. An illegal ref on the terminal entry (empty, non-string, or
over `MAX_SETTLEMENT_REF_LENGTH` characters — the history parser's
rule) fails the build instead of minting a report the library's own
parsers would refuse, and a ref on an `ARBITRATE_RELEASE` entry is
rejected the same way. The batch summary is unaffected: it aggregates
money, not pointers, and carries no ref field.

Refund reference: a `refunded` report carries the terminal
ARBITRATE_REFUND entry's `refundRef` on `SettlementReport.refundRef` —
the mirror of `settlementRef` for the refund side, the one pointer from
the audit report to the real-world refund (bank refund reference,
payment-gateway refund id, payout batch id) that refunded the escrow.
A refund without a ref, and every other outcome, omit the key, so those
shapes are unchanged. The ref rides the CSV export (a `refundRef`
column on every row, empty when absent) and the JSON export verbatim,
appears as a `Refund ref:` line in the plain-text render, and is a
first-class diff field: `diffSettlementReports` reports a moved ref as
`refundRefChanged`, so a re-refund against a new refund is visible even
when every figure agrees. CSV files written before the column existed
(7- or 8-column header) still parse, with the ref simply absent. An
illegal ref on the terminal entry (empty, non-string, or over
`MAX_SETTLEMENT_REF_LENGTH` characters — the history parser's rule)
fails the build instead of minting a report the library's own parsers
would refuse, and a ref on any other terminal entry is rejected the
same way. The batch summary is unaffected: it aggregates money, not
pointers, and carries no ref field.

Keyed histories: an escrow built with `EscrowOptions.auditKey` produces
an HMAC-chained history, so its report must be built with the same key
(`buildSettlementReport({ ..., auditKey })`); without it, or with the
wrong key, the chain check fails closed and no report is produced. The
batch wrapper takes the same per-escrow `auditKey` through the shared
inputs shape, so a batch mixing keyed and unkeyed escrows reports each
under its own key. An invalid key (empty, or not a string/Buffer) throws
`invalid audit key: …` before any money math runs.

Partial release: a still-`FUNDED` escrow can be reported on one released
slice (`buildSettlementReport({ ..., partialRelease: { released, proFeeBps, referralCredits? } })`),
yielding outcome `"partially-released"`. The slice is settled per
`settlePartialRelease` with gross = the locked deposit (fee charged on
the released amount only, `released` must not exceed the deposit), and
the ledger is kept over the full deposit so the report still balances:
creator gets the slice net, platform the slice pro fee, referrer the
credits, and the sponsor's row carries the `remaining` balance as still
held — `remaining` is also a top-level field, with the full
`partialSettlement` beside it. With `released` equal to the deposit the
ledger is identical to the full-release report's. The escrow itself
stays FUNDED — a partial release is evidence of a slice, not a state
change — and `partialRelease` with a terminal state throws, as does a
FUNDED escrow reported without it. Since this release, the slice can also
be recorded as a real transition: `dispatch("PARTIAL_RELEASE", note, amount)`
from `FUNDED` or `MILESTONE_SUBMITTED` appends the tranche to the audit
history and stays `FUNDED`, so a staged payout is auditable tranche by
tranche instead of living only in the report inputs — `releasedAmountFromHistory`
reads the paid-out total back, and the report's `partialRelease` slice is
still a proposed slice, not a read-back of the recorded tranches. The batch wrapper inherits the
outcome, the summary counts it under `outcomes["partially-released"]`
and sums the still-locked remainder into `totalRemaining` (top level
and per-currency bucket), and the JSON/CSV round-trips carry it (the
CSV carries the same four party rows; the `remaining` figure is the
sponsor's inflow there).

For a multi-tranche payout, `settlePartialReleases` takes the whole list
of releases at once and returns the per-tranche ledger plus totals
(`totalReleased` / `totalProFee` / `totalReferralCredits` / `totalNet` /
`remaining`). The cumulative released amount is checked against the
gross before each tranche settles, so two individually-legal releases
can no longer over-pay in total (600 then 600 against a gross of 1000
fails with the cumulative figures in the error); each tranche still
settles through `settlePartialRelease`, so fee and net semantics cannot
drift from the single path. One rounding caveat, pinned by test: each
tranche's fee is half-up rounded separately, so the batched total fee
can differ from the one-shot fee on the same total released amount by
up to ⌊n/2⌋ cents for n tranches (each rounding moves the fee by at
most half a cent, and the bound is tight — two 10-cent tranches at 250
bps charge 0 cents against a 1-cent one-shot fee, ten 1-cent tranches
at 5000 bps charge 10 cents against a 5-cent one-shot fee). The golden
split happens to be exact, and net conservation still holds exactly
(nets + remaining = gross − fees − credits). Referral credits for the batch land on the
first tranche only, so the total is never double-counted, and credits
with no releases throw instead of being silently dropped. A terminal
report accounts for recorded tranches the same way: a RELEASED report
settles the whole escrow as one cumulative batch — the recorded
tranches plus the still-locked remainder as the final tranche — so the
platform fee is never charged twice on a released slice and the
`settlement` figures are the lifetime totals (by default the prior
tranches' splits are re-derived at the terminal settlement's rate: the
trail records only the released amounts, not the rate each slice was
reported at — pass `priorTrancheSettlements` with each tranche's
actual `{ released, proFeeBps, referralCredits? }` to settle each
prior tranche at its own recorded rate instead, with only the
remainder at the terminal rate). A REFUNDED / EXPIRED report refunds
only the still-locked remainder, with the released total shown on the
creator's row as money already paid out (same limitation: the prior
fee split is not recorded, so by default the platform fee portion of
prior tranches is folded into that figure while the sponsor's own
figures stay exact — with `priorTrancheSettlements` supplied, the
creator row instead shows the tranches' net total and the platform row
their pro-fee total). A supplied split whose amount or count does not
line up with the trail's tranches fails closed instead of settling the
wrong slices. An over-released trail — recorded tranches totalling more than the
deposit, possible only in a hand-built history since dispatch caps
every tranche at the locked balance — fails closed in both branches
instead of settling or refunding a negative remainder.
Reconciliation is the one exception to the full-deposit ledger: a
`partially-released` report pairs against a ledger row carrying the
released slice, not the deposit (see the reconciliation paragraph
above), so an honest ledger is not misread as a shortfall.

For bookkeeping imports, `renderReportCsv(report)` renders the same
report as CSV — the machine-readable counterpart to `renderReport`'s
human-readable text, so an importer never has to parse prose lines:
header `escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net`, one row per party in
fixed sponsor/creator/platform/referrer order (zero-amount parties
included, never silently absent), amounts at exactly two decimals with
no thousands separators, and a final `TOTAL` row whose columns are the
sums over the party rows. The `currency` column carries the report's ISO
4217 code on every row (empty when the report was built without one),
so a multi-currency import can tell USD rows from EUR rows without
re-querying the report. The `settlementRef` column carries the report's
external payment reference on every row (empty when the report carries
none), so an import can pair the report with the real-world payment
without re-querying it. The `refundRef` column carries the report's
external refund reference on every row (empty when the report carries
none), so an import can pair a refunded report with the real-world
refund without re-querying it. String fields follow RFC 4180 escaping
(comma/quote/newline fields are quoted, inner quotes doubled), and the
TOTAL row repeats the report's `escrowId`/`outcome`/`currency`/`settlementRef`/`refundRef` so imports can group
rows back to their escrow. As with the JSON renderer, the CSV renderer
shape-checks its input first: a non-object report, an empty `escrowId`,
an illegal `outcome`, an illegal `currency`, an illegal `settlementRef`
(empty, or over `MAX_SETTLEMENT_REF_LENGTH` characters), an illegal `refundRef`
(empty, or over `MAX_SETTLEMENT_REF_LENGTH` characters), an empty `parties` array, an unknown party role,
or a non-finite party amount throws
`cannot render settlement report as CSV: …` instead of emitting an
`Infinity`/`NaN` row — only the CSV-carried fields are required, so a
parsed `SettlementReportCsv` still re-renders.

`parseSettlementReportCsv(text)` is the inverse for the receiving end of
that hop: it parses the header, the four party rows, and the `TOTAL` row
with an RFC 4180 record parser (quoted fields may carry commas, quotes,
and line breaks), and it cross-checks the document before returning
anything — same `escrowId`/`outcome`/`currency`/`settlementRef`/`refundRef` on every row, exactly one row per
party role, every amount a finite two-decimal figure, every party `net`
equal to its `inflow − outflow`, and the `TOTAL` row equal to the sums
over the party rows. Anything else throws
`cannot parse settlement report CSV: …`. A CSV written before the
`settlementRef` column existed (7-column header) still parses, with the
ref simply absent, as does a CSV written before the `refundRef` column
existed (8-column header). The return value is a
`SettlementReportCsv`: the CSV-carried subset (`escrowId`, `outcome`,
`currency` when the report was built with one, `settlementRef` when it
carries one, `refundRef` when it carries one, party ledgers, totals,
`balanced`), not a full `SettlementReport` — the
CSV carries no deposit breakdown, settlement parameters, `releasePath`,
`eventCount`, or audit window, and the import does not invent them, so
a parsed value re-renders byte-identically through `renderReportCsv`
(a legacy 7- or 8-column file re-renders in the new 9-column shape)
but must not be read as the original breakdown. As with the JSON import,
this is structural validation only, not a re-verification of the audit
chain. The CSV form also has a keyed mode for that hop: pass
`{ auditKey }` to `renderReportCsv` / `parseSettlementReportCsv` and a
MAC trailer line `#mac:v1:<hex>` is appended after the `TOTAL` row —
an HMAC-SHA256 over the domain-separated input
`settlement-report-csv:v1\n` plus the plain CSV text, with the same
`auditKey` shape the keyed audit hash chain takes. The plain rows stay
byte-identical and readable; the trailer makes a silent edit to any
figure detectable. Import normalizes the transport noise the plain
parser tolerates (BOM, CRLF/CR endings, trailing blank lines), compares
the MAC in constant time before any CSV parsing, and only then runs the
structural and arithmetic checks, so a correctly-signed but
arithmetically wrong CSV still fails arithmetic. A wrong key, a
tampered figure or MAC, a missing trailer, or a non-`v1` trailer all
fail closed, and the two forms never accept each other, so a signed
import cannot silently downgrade to the unkeyed form. The MAC
authenticates the CSV text only: it still does not re-verify the audit
history, and the key itself is never written into the text. The full
options contract — the `SettlementReportCsvOptions` field table, the
MAC construction, and the trailer error wording — is tabled under
[Settlement report CSV option types](#settlement-report-csv-option-types)
below.

For programmatic consumers instead of imports, `renderReportJson(report)`
renders the same report as JSON — `JSON.stringify` of the report itself,
so it carries exactly the `SettlementReport` fields (escrowId, outcome,
releasePath when present, `settlementRef` when present, `refundRef` when present, deposit breakdown, settlement when present, the
four party ledgers, totals, balanced flag, and audit window) with no field
added, renamed, or dropped. The one deliberate difference from CSV: amounts
stay JSON numbers (`10098.5`), not two-decimal strings (`"10098.50"`), so
a bookkeeping API or database gets typed money figures rather than text
to re-parse. A value that is not a report at all — or a money figure that
is not finite — throws `cannot render settlement report as JSON: …`
instead of serializing (plain `JSON.stringify` would silently turn
`Infinity`/`NaN` into `null`). `parseSettlementReportJson(text)` is the
inverse for the receiving end of that hop: it applies exactly the same
shape check in the other direction and throws
`cannot parse settlement report JSON: …` on unparseable text, a
non-report JSON value, an empty `escrowId`, an illegal `outcome`, an
empty `parties` array, or a non-finite figure, so a report stored with
`renderReportJson` comes back as a typed `SettlementReport` that
re-renders byte-identically. The three exports therefore cover three
audiences: `renderReport` for humans, `renderReportCsv` for spreadsheet
imports, `renderReportJson` for APIs and storage — and the import is
structural validation only, not a re-verification of the audit chain:
a hand-built document with consistent fields parses, and chain
verification still belongs to `verifyHistoryChain` over the escrow's own
history. The JSON form also has a keyed mode for that hop: pass
`{ auditKey }` to `renderReportJson` / `parseSettlementReportJson` and
the report travels as an HMAC-SHA256 envelope `{ v: 1, report, mac }`
instead of the bare report — the same `auditKey` shape the keyed audit
hash chain takes, the same `{ v: 1, <payload>, mac }` envelope shape as
the keyed summary JSON, and the MAC is over the canonical JSON of the
report compared in constant time. A wrong key, a tampered report or
MAC, a non-`1` version, or any extra envelope field all fail closed,
and the two forms never accept each other, so a signed import cannot
silently downgrade to the unkeyed form. The MAC authenticates the
document only: it still does not re-verify the audit history, and the
key itself is never written into the text.

For a whole batch at once — a day-end file for a log pipeline or an
auditor — `settlementReportsToNdjson(results)` renders one canonical
JSON object per line (line order = batch order), one line per
`SettlementReportResult` exactly as `buildSettlementReports` returns
it: a success line is `{ escrowId, report }`, a failure line is
`{ escrowId, error }`. Object keys are sorted recursively, so the
export is byte-stable (export → import → export yields the identical
string) and an empty batch exports to the empty string. Before
serializing, every entry is validated — the envelope (unknown fields, a
missing or overlong `escrowId`, both or neither of `report` / `error`,
a non-string `error`) and a success entry's report by the same shape
check the JSON renderer applies — so a malformed report throws
`cannot render settlement reports as NDJSON: …` instead of producing a
file the import would refuse. `settlementReportsFromNdjson(text)` is
the inverse, strict the way the history NDJSON import is: empty input
throws, a non-JSON line throws naming its 1-based physical line number
(blank lines skipped, CRLF accepted), each line is envelope-checked and
its report shape-checked, a repeated `escrowId` throws (a batch never
contains two reports for one escrow, or summaries would double-count),
and — beyond the single-report JSON import — the import recomputes the
ledger arithmetic: every party `net` must equal its `inflow − outflow`
and the totals must equal the sums over the party ledgers, so a line
whose amount was tampered with throws `invalid ndjson: line N: …`
instead of flowing into a summary as plausible-looking totals. A success
line's envelope `escrowId` must also match the report's own
`escrowId`, so a line that names one escrow on the envelope and
another inside the report is rejected instead of filing the
figures under the wrong escrow (a failure entry carries no report
and is unaffected). That
recomputation is still structural, not a re-verification of the audit
chain: a hand-built document whose ledgers happen to add up still
parses, and chain verification still belongs to `verifyHistoryChain`
over the escrow's own history. The batch transport also has a keyed
mode for that hop: pass `{ auditKey }` to
`settlementReportsToNdjson` / `settlementReportsFromNdjson` and each
line travels as an HMAC-SHA256 envelope
`{ v: 1, escrowId, report|error, mac }` instead of the bare result —
the same `auditKey` shape the keyed audit hash chain takes, and the
MAC is over the canonical JSON of the line without `mac`, compared
in constant time before any result parsing. A wrong key, a tampered
amount, `error`, `escrowId`, version, or MAC, or any extra line
field all fail closed naming the line, the two forms never accept
each other (so a signed import cannot silently downgrade to the
unkeyed form), and an empty batch still exports to the empty string
while an empty document still throws on import. The MAC
authenticates each line only: it still does not re-verify the audit
histories, carries no expiry, and the key itself is never written
into the text.

#### Settlement report CSV option types

`SettlementReportCsvOptions` (`src/settlementReport.ts`, re-exported
from the package entry) is the optional second argument of both
single-report CSV entry points — `renderReportCsv(report, opts)` and
`parseSettlementReportCsv(text, opts)`. It has exactly one field, and
an omitted `opts`, an empty object, and `{ auditKey: undefined }` all
behave identically (the plain, unkeyed form):

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `auditKey` | `AuditKey` (`string \| Buffer`) | Absent (plain form) | Key for the HMAC-SHA256 MAC trailer: the same `auditKey` shape the keyed audit hash chain takes (`EscrowOptions.auditKey`), so a caller already holding the report's audit key reuses it here. A string key and a `Buffer` holding the same bytes are interchangeable on both sides (`Buffer.from(key, "utf8")` renders byte-identically and cross-parses); a key with different bytes produces a different MAC. The key is never written into the rendered text — only the hex trailer is. An empty key (`""` or a zero-length `Buffer`) or a mistyped key throws a configuration error before anything is rendered or parsed: `cannot render settlement report as CSV: auditKey must not be empty (an empty key provides no MAC security)` on the render side (`cannot parse settlement report CSV: …` on the parse side), or `… auditKey must be a non-empty string or Buffer, got <typeof>` for a non-string/non-`Buffer` value (a `null` key therefore reads `got object`). |

The MAC construction is fixed and has no other inputs. The plain text
is exactly what the unkeyed renderer writes — the header, the four
party rows, and the `TOTAL` row, joined by `\n` with no trailing
newline. The MAC is the lowercase hex HMAC-SHA256 over the UTF-8 bytes
of `settlement-report-csv:v1\n` followed by that plain text, and the
keyed document is the plain text plus one appended line,
`\n#mac:v1:<hex>`, where `<hex>` is 64 lowercase hex characters; the
plain rows stay byte-identical and the rendered keyed text carries no
trailing newline after the trailer. The domain tag is what separates
this MAC from every other HMAC the same key might produce: an untagged
HMAC over the plain text does not verify, and neither does a trailer
minted under the summary CSV tag (`settlement-reports-summary-csv:v1`)
— a keyed summary CSV document is refused by this parser, so a trailer
minted for one document kind never verifies as another. The trailer
carries no timestamp and no expiry: it authenticates the CSV text
only, for as long as the key is trusted, and it still does not
re-verify the audit history the report claims to summarize.

Unknown `opts` keys are ignored — this options type has no
unknown-key gate — so a misspelled key such as `auditkey` silently
selects the plain form on both sides: the render writes no trailer,
and the parse reads a keyed document as plain (and then refuses it on
the record count below). Check the spelling against the table; at
runtime a `null` `opts` also reads as the plain form, since only
`opts?.auditKey` is ever read.

Four reading rules complete the contract. Validation order is fixed
and key-first on both sides: the renderer checks the key before the
report shape check (a bad key with a bad report reports the key), and
the parser checks the key before the input-is-a-string check
(`cannot parse settlement report CSV: input must be a CSV string`),
then the trailer and MAC, and only then the plain structural and
arithmetic checks — so a correctly-signed but arithmetically wrong
CSV still fails arithmetic (for example `TOTAL row net … does not
equal the sum over party rows …`), never a silent accept. Before the
MAC is compared, the parser normalizes only the transport noise the
plain parser tolerates — a leading UTF-8 BOM is stripped, CRLF/CR
endings become `\n`, and trailing blank lines are dropped — and then
treats everything above the final line as the plain text exactly: a
blank line inserted between the `TOTAL` row and the trailer changes
the MAC input and reads as a mismatch, and any line after the trailer
makes the trailer not-final. Trailer failures split by wording, all
under the `cannot parse settlement report CSV: ` prefix: a final line
of the form `#mac:v<N>:…` with `N` other than exactly `1` (so `v0`,
`v2`, and `v01` alike) throws `unsupported mac trailer version
"v<N>"`; any other final line — a missing trailer (the plain `TOTAL`
row), an uppercase, short, overlong, or non-hex digest, or a
non-trailer last line — throws `keyed CSV must end with a
#mac:v1:<hex> trailer line`; and a well-formed trailer whose digest
does not match (a wrong key, a tampered figure, or a tampered MAC)
throws `mac mismatch`, the comparison being constant-time
(`timingSafeEqual` behind a decoded-length guard, so a forged digest
is a mismatch, never a throw). The two forms never accept each other:
a keyed document parsed without a key fails the plain record count
(`expected 6 records (header + 4 party rows + TOTAL row), got 7`,
the trailer counting as the seventh record), and a plain document
parsed with a key fails the trailer check — a signed import cannot
silently downgrade to the unkeyed form. And the keyed form is
deterministic and re-renderable: the same report under the same key
renders byte-identically across calls, and a parsed keyed value
re-renders byte-identically under the same key.

```ts
import { parseSettlementReportCsv, renderReportCsv } from "./src/index.js";
import type { SettlementReportCsvOptions } from "./src/index.js";

const auditKey = loadAuditKey(); // non-empty string | Buffer — the same
// key the escrow's audit hash chain uses; never written into the text.
const csvOpts: SettlementReportCsvOptions = { auditKey };

const text = renderReportCsv(report, csvOpts);
// text: the plain rows, then a final `#mac:v1:<hex>` line.
// A spreadsheet can still read the rows; any silent edit to a figure
// breaks the MAC at import.

const parsed = parseSettlementReportCsv(text, csvOpts);
// parsed: the CSV-carried subset (escrowId, outcome, parties, totals,
// balanced) — verified before any CSV parsing, then cross-checked.
// renderReportCsv(parsed, csvOpts) === text, byte for byte.
```

## Dispute evidence bundles

When a settlement is disputed, the evidence lives in three places: the
hash-chained audit history, the settlement report, and the webhook
delivery receipts. `exportDisputeEvidence(escrow, options)` folds all
three into one self-contained JSON package, and
`verifyDisputeEvidence(bundle, { auditKey })` — or the standalone
`scripts/verify-evidence.mjs` CLI — lets a third party re-check the
package without trusting the exporter:

```ts
import {
  Escrow,
  calculateDeposit,
  exportDisputeEvidence,
  renderDisputeEvidence,
  verifyDisputeEvidence,
} from "./dist/src/index.js";

const escrow = new Escrow("CMP-2026-042", { auditKey: "demo-evidence-key" });
escrow.dispatch("FUND", "wire received", 10630, { at: "2026-12-20T09:00:00.000Z" });
escrow.dispatch("SUBMIT_MILESTONE", "deliverable URLs + IPFS metadata hash", undefined, { at: "2026-12-20T10:00:00.000Z" });
escrow.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, { at: "2026-12-20T11:00:00.000Z" });
escrow.dispatch("RELEASE", undefined, undefined, { at: "2026-12-20T12:00:00.000Z", settlementRef: "wire-8841" });

const bundle = exportDisputeEvidence(escrow, {
  deposit: calculateDeposit({ creatorPool: 10000, baseFee: 600, complexityMultiplier: 1.0, loyaltyDiscount: 30, oracleFee: 60 }),
  settlement: { proFeeBps: 500 },
  auditKey: "demo-evidence-key", // same key the escrow's chain uses
  exportedBy: "platform-ops",
  exportedAt: "2026-12-21T00:00:00.000Z",
  webhookReceipts: [
    { endpoint: "https://receiver.example/settlements", status: "delivered", attempts: 2, httpStatus: 200 },
  ],
});

bundle.integrity.digest;
// "38c5a5785e3c54faf9909f09491aa693c3998ea73d2dbf62a9d9592a2d6643bc"
bundle.webhookReceipts[0].eventId;
// "settlement-CMP-2026-042-4-f782723349eb" (derived from the report anchor)

verifyDisputeEvidence(bundle, { auditKey: "demo-evidence-key" }).verdict;
// "PASS" — all 11 checks green
```

The bundle (`{ v: 1, kind: "escrow-dispute-evidence", … }`) carries the
exporter header (who exported, when, and an exporter statement), the
full hash-chained history, the settlement face (the rebuild inputs —
deposit, settlement parameters, currency — plus the report document,
sealed in its keyed MAC envelope when an `auditKey` is given), and the
webhook receipts with the report's terminal anchor (`terminalSeq` +
`terminalHash`) stamped onto each. Four section digests (header,
history, settlement, receipts) and one overall digest bind the
package: HMAC-SHA256 under the audit key in keyed mode, plain SHA-256
otherwise.

Verification is a per-check verdict, not a bare boolean — every
rejection names the face that was rewritten:

| Check | What it recomputes |
| --- | --- |
| `bundle.shape` | Exact v1 field set, versions, digest formats |
| `header.digest` | Exporter identity, timestamps, statement |
| `history.chain` | Structural parse + per-entry hash recomputation; names the first broken entry (`history[1]`, seq 2) |
| `history.digest` | The history section against its digest |
| `history.state` | Replay ends at `finalState`; tip and length match the integrity anchor |
| `settlement.mac` | Keyed report envelope MAC (keyed and unkeyed forms never accept each other) |
| `settlement.recompute` | The report rebuilt from the bundled history + inputs, compared field by field — an arithmetic forgery fails here even with recomputed digests |
| `settlement.digest` | The settlement section against its digest |
| `receipts.correspondence` | Every receipt anchors to the report's terminal entry; statuses and HTTP codes agree; no duplicate delivery pair |
| `receipts.digest` | The receipts section against its digest |
| `bundle.integrity` | The overall digest over the four section digests |

Tampering with the worked example's second history entry shows the
naming at work:

```ts
const tampered = JSON.parse(renderDisputeEvidence(bundle));
tampered.history[1].note = "rewritten";
const result = verifyDisputeEvidence(tampered, { auditKey: "demo-evidence-key" });
result.verdict; // "FAIL"
// FAIL history.chain — invalid snapshot: history[1]: history hash chain
//   is broken (an entry was tampered with, deleted, or reordered) at entry seq 2
// FAIL history.digest — history digest mismatch: the audit history
//   section was rewritten after export
```

The same verification runs standalone, for an arbitrator who never
touches the escrow object:

```bash
npm run build
ESCROW_EVIDENCE_KEY="demo-evidence-key" \
  node scripts/verify-evidence.mjs bundle.json
# PASS bundle.shape …
# PASS history.chain hash chain recomputes over all 4 entries
# PASS settlement.recompute report rebuilt from the bundled history …
# VERDICT PASS        (exit 0; FAIL exits 1, usage/IO errors exit 2)
```

The key is read from the environment (`ESCROW_EVIDENCE_KEY`, or
`--key-env VAR`), never from argv. Honest limits: a bundle proves
record integrity — the history, figures, and receipts are mutually
consistent and unrewritten since export (in keyed mode, unrewritten
by anyone without the audit key). It does not prove off-chain facts:
that the `wire-8841` transfer really settled, or that a receiver
acted on a delivered webhook, stays outside the package. Unkeyed
bundles use plain SHA-256 digests a forger can recompute; the history
chain and the settlement recomputation still bind the figures to the
trail, but keyed mode is the dispute-grade form. Receipts are the
exporter's recorded delivery outcomes — the bundle proves they were
not rewritten after export, not that the receiver's own logs agree.

## Dispute SLAs

`dispatchArbitration` wires a reached quorum to a ruling, but the
dispute lifecycle itself had no time dimension: evidence submission
carried no deadline, a silent party faced no consequence, and an
arbitrator who never ruled left the escrow frozen with nothing
recording the stall. `openDisputeSla(escrow, config)` puts a clock on
an escrow already in `DISPUTED` (backlog #1846):

- Opening the SLA starts a per-party evidence window
  (`evidenceWindowMs`). Each party (`"creator"` / `"sponsor"`) may
  submit one evidence reference with `submitEvidence(party, ref)`.
  A submission is timely only strictly before the evidence deadline —
  at the deadline the window is already closed, the same inclusive
  boundary `isOverdue` uses (`now >= deadline` is overdue).
- When both parties have submitted, the evidence phase closes
  immediately and the decision window (`decisionWindowMs`) starts at
  the second submission. When `tick(now)` reaches the evidence
  deadline first, every non-submitting party is recorded `defaulted`
  and the decision window starts at the deadline — a late tick cannot
  stretch it. The arbitrator then rules on the evidence that exists:
  one party's evidence alone, or no evidence when both defaulted.
- `decide(quorum, outcome)` delivers the ruling through the existing
  arbitration dispatch surface (`dispatchArbitration`, quorum-gated),
  with the SLA basis — who submitted, who defaulted, which deadlines
  applied — recorded in the escrow's audit note ahead of the quorum
  record. Split rulings flow through the same call (`opts.split`).
- If the decision window also expires, `tick(now)` escalates by
  policy. `"manual-queue"` (the default) records the escalation by
  name and leaves the escrow `DISPUTED` with funds frozen — nothing
  is auto-released, and `decide()` still works afterwards as the
  human queue's ruling. `"refund"` delivers the policy's default
  ruling: an `ARBITRATE_REFUND` dispatch through the escrow dispatch
  surface. A timeout refund is a system default rule, not a voted
  ruling, so it does not wait for a quorum; that is stated here
  rather than hidden, and a role policy on `ARBITRATE_REFUND` still
  applies (the dispatch actor defaults to `"dispute-sla"`,
  configurable via `timeoutActor`).
- Every SLA transition appends to the SLA's own append-only audit log
  (`auditLog()`): the deadline that applied, the logical time that
  triggered the transition, and the basis in recorded words. The
  escrow's hash-chained history still records the terminal
  arbitration dispatch itself; the SLA log records the clock that led
  there. Ticking is idempotent, the logical clock never moves
  backwards, and if the escrow leaves `DISPUTED` outside the SLA (a
  direct arbitration dispatch) the next tick records that external
  decision instead of escalating a settled dispute.

```ts
import { Escrow, createQuorum, openDisputeSla } from "./dist/src/index.js";

const T0 = Date.parse("2026-12-21T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const escrow = new Escrow("CMP-2026-043");
escrow.dispatch("FUND", "wire received", 10630, { at: iso(T0 - 7200_000) });
escrow.dispatch("SUBMIT_MILESTONE", "deliverable bundle", undefined, { at: iso(T0 - 3600_000) });
escrow.dispatch("VERIFY_FAIL", "KPIs below threshold", undefined, { at: iso(T0 - 60_000) });

// Dispute opens: 48h evidence window, 24h decision window.
const sla = openDisputeSla(escrow, {
  evidenceWindowMs: 48 * 3600_000,
  decisionWindowMs: 24 * 3600_000,
  now: () => T0,
});
sla.submitEvidence("creator", "ipfs://evidence/delivery-proof", T0 + 3600_000);
// Sponsor stays silent. At the evidence deadline the sponsor defaults.
sla.tick(T0 + 48 * 3600_000);
sla.phase; // "decision"
sla.status().sponsor; // { defaulted: true }
sla.status().decisionDeadline; // "2026-12-24T09:00:00.000Z"

const quorum = createQuorum({ threshold: 2, signers: ["dao-1", "dao-2", "dao-3"] });
quorum.approve("dao-1");
quorum.approve("dao-2");
sla.decide(quorum, "release", undefined, { atMs: T0 + 50 * 3600_000 });
// "RELEASED"
sla.auditLog().map((e) => e.kind);
// ["opened", "evidence-submitted", "party-defaulted", "evidence-closed", "decided"]
escrow.history.at(-1).note;
// dispute SLA ruling: evidence position: creator evidence
// "ipfs://evidence/delivery-proof" at 2026-12-21T10:00:00.000Z; sponsor
// defaulted (no evidence by the deadline); evidence deadline
// 2026-12-23T09:00:00.000Z, decision deadline 2026-12-24T09:00:00.000Z
// [quorum 2/2 [dao-1, dao-2]]
```

| `DisputeSlaConfig` field | Meaning |
| --- | --- |
| `evidenceWindowMs` | Per-party evidence window from SLA open; positive finite milliseconds. Timely only strictly before the deadline. |
| `decisionWindowMs` | Decision window from evidence close (second submission, or the evidence deadline on timeout); positive finite milliseconds. |
| `onDecisionTimeout` | `"manual-queue"` (default: escalate by name, funds stay frozen) or `"refund"` (dispatch the default `ARBITRATE_REFUND` ruling). |
| `now` | Clock override (epoch ms) read when a call omits its timestamp; defaults to `Date.now()`. |
| `timeoutActor` | Actor on the timeout-refund dispatch; default `"dispute-sla"`. |

Honest limits: the clock is a logical clock the caller advances
(`tick(now)` / the injectable `now()`), not a real timer — nothing
runs in the background, and a caller that never ticks never
escalates. Evidence references are caller claims recorded verbatim;
the SLA does not fetch, verify, or judge evidence content, and a
`defaulted` record means only that no reference arrived by the
deadline. The SLA object is in-memory orchestration state and is not
part of the escrow snapshot: a caller persisting escrows across
restarts must persist the SLA audit log (or rebuild the clock from
it) itself. A ruling delivered after the decision deadline but
before any tick records the escalation is still accepted — the
deadline binds the tick-driven escalation, not a late arbitrator.

## Payout destination cooldown

A RELEASE pays "the creator", but nothing named the destination the
money lands at — so a destination could be changed and immediately
withdrawn to, the account-takeover payout-redirection pattern.
`openPayoutDestinationGuard(escrow, config)` is the cooling-off
control (backlog #1881):

- `registerDestination(destination)` records the payout destination
  (an opaque caller string: wallet address, bank reference, payout
  account id). The first registration is exempt from the cooldown by
  default — initial setup is not a change — and
  `firstRegistrationExempt: false` makes even it cool down.
- Registering a *different* destination is a change: it arms a
  `cooldownMs` window, and every release-class dispatch through
  `guard.dispatch(...)` (`RELEASE`, `PARTIAL_RELEASE`,
  `ARBITRATE_RELEASE`, `ARBITRATE_SPLIT` — the events that pay the
  creator leg) is rejected by name while the cooldown is active,
  with the remaining milliseconds in the error. The boundary is
  exact: a release at `changedAt + cooldownMs` is allowed, one
  millisecond earlier is not. A change inside an active cooldown
  re-arms the window from the newest change. Refunds are never
  blocked — refunded money returns to the sponsor, not to the
  (possibly attacker-chosen) destination.
- Re-registering the *same* destination is a recorded no-op that
  neither starts nor extends a cooldown, so a duplicate
  registration cannot grief a legitimate payout into a fresh
  freeze. A release with no destination registered at all is
  blocked by name unless `requireDestination: false` (advisory
  mode, destination lives elsewhere).
- Every registration, change, and blocked release attempt appends
  to the guard's own SHA-256 hash-chained audit log (`auditLog()`,
  checked by `verifyPayoutDestinationAuditLog`); blocked attempts
  are recorded too, because repeated attempts inside a cooldown
  are themselves a fraud signal. `status()` exposes the cooldown
  state, and `settlementReport(deposit, opts)` returns the standard
  settlement report with the status attached as
  `payoutDestination`.

```ts
import { Escrow, openPayoutDestinationGuard } from "./dist/src/index.js";

const T0 = Date.parse("2026-12-24T09:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const escrow = new Escrow("CMP-2026-044");
escrow.dispatch("FUND", "wire received", 10630, { at: iso(T0 - 7200_000) });
escrow.dispatch("SUBMIT_MILESTONE", "deliverable", undefined, { at: iso(T0 - 3600_000) });
escrow.dispatch("VERIFY_PASS", "KPIs green", undefined, { at: iso(T0 - 60_000) });

const guard = openPayoutDestinationGuard(escrow, {
  cooldownMs: 72 * 3600_000, // 72h cooling-off after any change
  now: () => T0,
});
guard.registerDestination("0x1111…1111", { actor: "creator", atMs: T0 });

// Stolen session swaps the destination and tries to withdraw at once:
guard.registerDestination("0x2222…2222", { actor: "creator", atMs: T0 + 3600_000 });
guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 3660_000) });
// throws: payout destination cooldown: RELEASE blocked until
// 2026-12-27T10:00:00.000Z (259140000ms remaining) — …

guard.status(T0 + 3660_000).cooldownActive; // true
// After the window lapses the release proceeds to the destination
// on record; the freeze bought the owner 72h to react.
guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 3600_000 + 72 * 3600_000) });
// "RELEASED"
guard.auditLog().map((e) => e.kind);
// ["registered", "changed", "release-blocked"]
```

| `PayoutDestinationConfig` field | Meaning |
| --- | --- |
| `cooldownMs` | Cooling-off window after a change; positive finite milliseconds. Release exactly at `changedAt + cooldownMs` is allowed. |
| `firstRegistrationExempt` | Default `true`: first registration does not cool down. `false` arms a cooldown even for it. |
| `requireDestination` | Default `true`: release with no destination registered is blocked by name. `false` is advisory mode. |
| `now` | Clock override (epoch ms) read when a call omits its timestamp; defaults to `Date.now()`. |

Honest limits: this is a single-process state-machine control, not
an on-chain timelock and not identity verification — the recorded
actor is a caller assertion, and the guard only binds dispatches
routed through it, so a caller holding the raw `Escrow` can still
dispatch RELEASE directly; production use must route releases
through the guard. The destination string is stored verbatim in
status, audit, and report output — pass a destination identifier,
never a secret. The guard is in-memory orchestration state, not
part of the escrow snapshot: a caller persisting escrows across
restarts must persist the audit log (or rebuild the guard from it)
itself, or a restart silently drops an active cooldown.

## Chargeback / clawback reversal

A RELEASE is terminal in the state machine, but the funding leg is
not: a card chargeback, ACH return, or wire recall can reverse the
sponsor's funding weeks after the creator was paid, and the platform
is debited whether or not the escrow still holds the money.
`openChargebackLedger(escrow, config)` is the accounting overlay
(backlog #1893):

- `recordChargeback({ chargebackId, amountCents, reasonCode })`
  files one reversal in integer cents. Cumulative filed principal
  can never exceed the funded total read from the escrow history,
  and filing is idempotent by `chargebackId` (processor webhooks
  redeliver): the same id with the same amount and reason returns
  the existing case, the same id with different facts is a named
  conflict.
- Still-locked funds cover the reversal first
  (`coveredByLockedCents`); only the already-released remainder
  plus the per-chargeback processor fee becomes clawback debt.
  While unresolved cases earmark locked funds, release-class
  dispatches routed through `ledger.dispatch(...)` (`RELEASE`,
  `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`, `ARBITRATE_SPLIT`) are
  rejected by name, because releasing earmarked funds would pay
  the same money out twice. Refunds and expiry are never blocked.
- `recordClawback(id, { amountCents, source })` records partial
  recovery from the creator (balance debit, future-payout offset,
  manual repayment), applied to principal first, then the fee, and
  never above the outstanding balance — an over-clawback is
  rejected whole. `writeOff(id, { amountCents, actor, reason })`
  is the accounting exit for unrecoverable debt and requires a
  named actor and reason.
- `resolveRepresentment(id, { outcome })` records the issuer's
  decision. A win credits the remaining principal debt, turns
  clawed principal into a reimbursement owed to the creator
  (`creatorReimbursementDueCents`), and turns the locked cover
  into a restoration obligation (`lockedRestorationDueCents`);
  the processor fee is not refunded and stays outstanding. A loss
  leaves the debt standing for continued clawback. Each case
  carries a response deadline (`responseDueAt`); `report(atMs)`
  totals exposure, recovery, write-offs, and overdue responses,
  and `settlementReport(deposit, opts)` attaches those totals to
  the standard settlement report. Every filing, duplicate,
  clawback, write-off, outcome, and blocked release appends to a
  SHA-256 hash-chained audit log (`auditLog()`, checked by
  `verifyChargebackAuditLog`).

```ts
import { Escrow, openChargebackLedger } from "./dist/src/index.js";

const T0 = Date.parse("2026-12-26T09:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const escrow = new Escrow("CMP-2026-045");
escrow.dispatch("FUND", "card captured", 1000, { at: iso(T0 - 7200_000) });
escrow.dispatch("PARTIAL_RELEASE", "tranche 1", 400, { at: iso(T0 - 3600_000) });

const ledger = openChargebackLedger(escrow, { now: () => T0 });
// Issuer reverses $800 of the funding leg:
const filed = ledger.recordChargeback({
  chargebackId: "dp_1",
  amountCents: 80_000,
  reasonCode: "fraudulent",
  actor: "processor-webhook",
  atMs: T0,
});
filed.coveredByLockedCents; // 60000 — the still-locked $600 is earmarked
filed.outstandingCents;      // 21500 — $200 released remainder + $15 fee

ledger.dispatch("PARTIAL_RELEASE", undefined, 100, { at: iso(T0 + 1000) });
// throws: chargeback earmark: PARTIAL_RELEASE blocked … 60000 cents
// of locked funds are earmarked for unresolved chargebacks

ledger.recordClawback("dp_1", {
  amountCents: 21_500,
  source: "creator-balance",
  atMs: T0 + 2000,
}).status; // "recovered"
```

| `ChargebackConfig` field | Meaning |
| --- | --- |
| `chargebackFeeCents` | Processor fee per filed chargeback, integer cents, added to the debt. Default 1500. Not refunded on a representment win. |
| `representmentWindowMs` | Response window from filing, positive finite milliseconds. Default 21 days; configure it to the processor's actual deadline. |
| `now` | Clock override (epoch ms) read when a call omits its timestamp; defaults to `Date.now()`. |

Honest limits: this is a single-process accounting overlay, not a
payment processor integration — it does not debit anyone, submit
evidence, or move money; `recordClawback` records a recovery the
caller actually collected, and the recorded actor is a caller
assertion. The earmark only binds dispatches routed through the
ledger, so a caller holding the raw `Escrow` can still release
earmarked funds directly; production use must route releases
through the ledger. A lost or never-answered representment leaves
the earmark in place — settling the remainder is an arbitrated
split or a manual settlement outside this ledger. The ledger is
in-memory orchestration state, not part of the escrow snapshot: a
caller persisting escrows across restarts must persist the audit
log (or rebuild the ledger from it) itself, or a restart silently
drops open exposure.


## Split payout waterfall

A release used to pay exactly one party. Marketplace settlement is a
waterfall — a platform fixed fee, the seller's percentage share, an
affiliate's cut — and every cent must land somewhere named or
reconciliation breaks. `openSplitPayout(escrow, config)` is that
allocation layer (backlog #1905):

- Rules are `fixed` (integer cents, paid first in priority order) and
  `percent` (basis points of what remains after the fixed tier).
  Percent shares must sum to exactly 10000 bps; over- or
  under-subscribed rule sets are rejected fail-closed at configuration
  time, never silently normalised. A fixed-only rule set must sum to
  the release amount exactly, per release.
- Allocation is integer minor units end to end, using the
  largest-remainder method: percent shares floor, then leftover cents
  go one each to the largest fractional remainders, ties by priority
  then declaration order. Lines always sum to exactly the release
  amount, deterministically. `allocateSplitPayout(amountCents, rules)`
  is the pure form; `waterfall.preview(amountCents)` previews under
  the current rules.
- Release-class dispatches routed through `waterfall.dispatch(...)`
  (`RELEASE`, `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`,
  `ARBITRATE_SPLIT` on its creator leg) split independently per
  release — each milestone tranche on its own — and accumulate into a
  cumulative per-beneficiary report. The allocation is validated
  before dispatch, so fixed fees above a tranche block the release by
  name with the escrow untouched; an idempotent redelivery records no
  second allocation. Refunds and expiry are never split.
- With `cooldownMs` set, a beneficiary added by `replaceRules`, or one
  whose destination changes (or is first set after opening), arms a
  cooldown during which split releases are rejected by name — a new
  payout destination cannot receive split funds the moment it appears.
  Destinations supplied at opening are setup and exempt; the boundary
  is exact. `settlementReport(deposit, opts)` attaches the cumulative
  per-beneficiary lines as `splitPayouts`, `webhookPayload()` renders
  one release's lines as a plain payload object, and every opening,
  rule replacement, destination change, allocation, and blocked
  release appends to a SHA-256 hash-chained audit log
  (`verifySplitPayoutAuditLog`).

```ts
import { Escrow, openSplitPayout, allocateSplitPayout } from "./dist/src/index.js";

const rules = [
  { beneficiaryId: "platform", kind: "fixed", fixedCents: 1500, priority: 0 },
  { beneficiaryId: "seller", kind: "percent", basisPoints: 9000, priority: 1 },
  { beneficiaryId: "affiliate", kind: "percent", basisPoints: 1000, priority: 2 },
];
allocateSplitPayout(100_000, rules).lines.map((l) => [l.beneficiaryId, l.amountCents]);
// [["platform", 1500], ["seller", 88650], ["affiliate", 9850]] — sums to 100000

const T0 = Date.parse("2026-12-28T09:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const escrow = new Escrow("MKT-2026-118");
escrow.dispatch("FUND", "order captured", 1000, { at: iso(T0 - 3600_000) });
const waterfall = openSplitPayout(escrow, { rules, cooldownMs: 60_000, now: () => T0 });
waterfall.dispatch("PARTIAL_RELEASE", "milestone 1", 400, { at: iso(T0 + 1000) });
waterfall.report(T0 + 2000).beneficiaries.map((b) => [b.beneficiaryId, b.totalCents]);
// [["platform", 1500], ["seller", 34650], ["affiliate", 3850]] — reconciled: true
```

| `SplitPayoutConfig` field | Meaning |
| --- | --- |
| `rules` | Fixed/percent split rules; percent shares sum to exactly 10000 bps. |
| `cooldownMs` | New-beneficiary / destination-change cooldown in milliseconds. Default 0 (disabled). |
| `destinations` | Initial payout destinations by beneficiary id; setup, cooldown-exempt. |
| `now` | Clock override (epoch ms) read when a call omits its timestamp; defaults to `Date.now()`. |

Honest limits: this is a single-process allocation overlay, not an
on-chain split contract and not a payment processor — it computes and
records who each cent belongs to; moving the money, and signing and
delivering webhooks (`webhookPayload` is an unsigned plain object, not
the signed `escrow.settled` payload), is the caller's transport. It
only binds dispatches routed through the waterfall, so a caller holding
the raw `Escrow` can still release unsplit; production use must route
releases through it. Beneficiary ids and destinations are
caller-asserted opaque strings stored verbatim — pass identifiers,
never secrets. The waterfall is in-memory orchestration state, not
part of the escrow snapshot: a caller persisting escrows across
restarts must persist the audit log (or rebuild from it) itself, or a
restart silently drops cumulative split totals and any active
beneficiary cooldown.

## Payout tax withholding + YTD totals

A release amount is gross. Platforms paying creators/sellers often
must withhold a percentage for tax and track each payee's
year-to-date gross and withheld totals for annual reporting.
`openTaxWithholding(escrow, config)` is that layer (backlog #1914):

- Caller-configured `rateBps` (0..10000) applied to the taxable
  portion of each release in integer cents, rounded half-up in
  BigInt arithmetic. Net is always `gross - withholding`.
- `annualThresholdCents` is a per-tax-year exempt threshold: the
  first that many gross cents each UTC calendar year are not taxed,
  and a release crossing the threshold is taxed only on the portion
  above it — landing exactly on the threshold withholds nothing.
  YTD totals reset per year; prior years stay in the report, and
  `priorYtd` seeds one year's totals at opening (migration, or
  payouts made before the ledger existed).
- `exempt` payees withhold nothing but still accumulate YTD gross,
  so totals stay complete if exemption is revoked. Every record
  names its reason: `withheld`, `below-threshold`, `exempt`,
  `zero-rate`, or `zero-gross`. `calculateTaxWithholding(input)` is
  the pure form; `ledger.preview(grossCents, atMs)` previews against
  the current YTD position without recording.
- Release-class dispatches routed through `ledger.dispatch(...)`
  (`RELEASE`, `PARTIAL_RELEASE`, `ARBITRATE_RELEASE`,
  `ARBITRATE_SPLIT` on its creator leg) are calculated before
  dispatch and recorded only when the escrow appends history, so an
  idempotent redelivery never double-counts YTD. Refunds and expiry
  are never withheld. Rate and exemption changes
  (`setRate` / `setExempt`) apply to subsequent releases only.
  `settlementReport(deposit, opts)` attaches the report as
  `taxWithholding`, `webhookPayload()` renders one release's
  gross / taxable / withheld / net / YTD-after as a plain payload
  object, and every opening, release, and change appends to a
  SHA-256 hash-chained audit log (`verifyTaxWithholdingAuditLog`).

```ts
import { Escrow, openTaxWithholding, calculateTaxWithholding } from "./dist/src/index.js";

calculateTaxWithholding({ grossCents: 50_000, rateBps: 2400,
  annualThresholdCents: 60_000, ytdGrossBeforeCents: 40_000 });
// taxableCents 30000 (only the excess over the threshold),
// withholdingCents 7200, netCents 42800, reason "withheld"

const T0 = Date.parse("2026-12-28T09:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const escrow = new Escrow("MKT-2026-119");
escrow.dispatch("FUND", "order captured", 1000, { at: iso(T0 - 3600_000) });
const ledger = openTaxWithholding(escrow, {
  payeeId: "creator-7", rateBps: 2400,
  annualThresholdCents: 60_000, now: () => T0,
});
ledger.dispatch("PARTIAL_RELEASE", "milestone 1", 900, { at: iso(T0 + 1000) });
ledger.ytd(2026);
// grossCents 90000, withholdingCents 7200, netCents 82800,
// thresholdRemainingCents 0, effectiveRateBps 800
```

| `TaxWithholdingConfig` field | Meaning |
| --- | --- |
| `payeeId` | Caller-asserted payee identifier; never a tax id or secret. |
| `rateBps` | Withholding rate in basis points, 0..10000 (2400 = 24%). |
| `annualThresholdCents` | Per-tax-year exempt threshold in cents. Default 0. |
| `exempt` | Withhold nothing, still track YTD. Default false. |
| `priorYtd` | Seed one tax year's gross / withheld / release count. |
| `now` | Clock override (epoch ms); defaults to `Date.now()`. |

Honest limits: this computes arithmetic on a caller-configured rate
and threshold — it is not tax advice, does not determine which rate
or threshold any jurisdiction requires, does not validate taxpayer
identity or exemption eligibility, and does not remit withheld
amounts or file annual reports; the caller owns compliance,
remittance, and forms. Refunds/chargebacks after a release do not
retroactively reduce YTD here. It only binds dispatches routed
through the ledger, so a caller holding the raw `Escrow` can still
release gross. The ledger is in-memory orchestration state, not part
of the escrow snapshot: persist the audit log (or YTD totals) across
restarts, or a restart silently restarts YTD at zero and the
threshold would be granted twice.

## Multi-currency payout FX conversion

An escrow settles in one currency but often pays out in another.
`createFxQuote` / `convertFxPayout` are that conversion layer
(backlog #1924):

- A quote is caller-injected and expiring: currency pair, a
  fixed-point mid rate as an exact rational
  (`rateNumerator / rateDenominator`, USD->JPY 149.85 is
  14985/100), a `spreadBps` margin, and `expiresAtMs`.
  Converting at or after expiry fails closed with
  `FxQuoteExpiredError` (`code: "FX_QUOTE_EXPIRED"`) — a stale
  quote never settles at the old price.
- Conversion works in integer minor units on both sides,
  scaling by each currency's ISO 4217 exponent (JPY/KRW 0,
  most currencies 2, KWD/BHD/OMR 3; unlisted currencies need an
  explicit exponent override) and rounding half-up in BigInt
  arithmetic. It returns three reconciling target-currency
  lines: `grossMinorUnits` (mid-rate), `spreadMinorUnits`
  (margin), `netMinorUnits` (beneficiary receives), with
  `gross === spread + net` always and net pinned as
  `roundHalfUp(gross * (10000 - spreadBps) / 10000)`, so the
  spread recomputes exactly from gross + spreadBps.
- Composition with split payouts is pinned: split first, then
  convert each beneficiary leg. `convertSplitPayoutFx` takes a
  split allocation plus one quote per beneficiary (a missing
  quote fails closed, named) and totals per target currency —
  different currencies are never summed together.
  `buildFxPayoutReport` aggregates conversions per pair for
  settlement reporting, and `fxWebhookPayload` renders one
  conversion (quote id, rate, spread, three lines) as a plain
  payload object.

```ts
import { createFxQuote, convertFxPayout } from "./dist/src/index.js";

const quote = createFxQuote({
  quoteId: "fx-usd-jpy-1", fromCurrency: "USD", toCurrency: "JPY",
  rateNumerator: 14985, rateDenominator: 100, // 149.85 JPY/USD
  spreadBps: 50, expiresAtMs: Date.now() + 60_000,
});
convertFxPayout(quote, 10_000); // $100.00
// grossMinorUnits 14985, spreadMinorUnits 75, netMinorUnits 14910
```

Honest limits: the rate is a caller-injected quote, not a market
data feed — this does not fetch or guarantee any exchange rate,
execute a currency trade, or move money, and it does not handle
FX regulation, capital controls, or tax on FX gains. Persisting
or single-use enforcement of a quote id is the caller's job.

## Bank payout batch files

Released payouts reach a bank in a batch file, and the bank
answers per item. `openPayoutBatchLedger` is that layer
(backlog #1934):

- `assembleBatch` groups released payouts into one batch. A
  payout already batched or already accepted can never be
  selected again: re-selection fails closed with
  `DuplicatePayoutBatchError` (`code:
  "DUPLICATE_PAYOUT_BATCH"`) naming the payout and the batch
  that holds it, the duplicate-payment guard. Single-currency
  batches, released-only selection, and batch size/total
  limits are likewise fail-closed and named, and a refused
  batch leaves the ledger untouched.
- `renderBatchFile` renders a deterministic delimited file:
  a header line, one detail line per payout in payout-id
  order, and a trailer carrying the control totals (item
  count, total minor units) plus a SHA-256 checksum over the
  header and detail lines. `verifyBatchFile` re-parses a file
  and recomputes every control total and the checksum, so a
  tampered amount, a dropped line, or a forged trailer is a
  named refusal.
- `reconcileBankReturns` writes the bank's per-item answer
  back: `accepted` is terminal, `returned` carries a return
  reason code mapped to a named reason (unknown codes fail
  closed), and payouts the bank has not answered stay listed
  as pending. A returned payout may re-batch, only into a
  new batch, with the return and re-batch kept in its
  history trail.
- Composition order is pinned: split first, convert each leg
  (FX above), then batch the converted net.
  `payoutFromFxConversion` builds a batchable payout from a
  conversion's `netMinorUnits` in the target currency; gross
  and spread never enter a batch file. Beneficiary data is
  minimized by construction: payouts carry only an opaque
  `beneficiaryRef`, never account numbers or names.

```ts
import { openPayoutBatchLedger, verifyBatchFile } from "./dist/src/index.js";

const ledger = openPayoutBatchLedger();
ledger.assembleBatch({
  batchId: "batch-2026-12-29-a", currency: "USD",
  payouts: [
    { payoutId: "pay-1", beneficiaryRef: "ben-pay-1",
      amountMinorUnits: 10_000, currency: "USD", status: "released" },
    { payoutId: "pay-2", beneficiaryRef: "ben-pay-2",
      amountMinorUnits: 7_500, currency: "USD", status: "released" },
  ],
});
const file = ledger.renderBatchFile("batch-2026-12-29-a");
// HDR|batch-2026-12-29-a|USD|<iso>|2|17500
// DTL|1|pay-1|ben-pay-1|10000|USD
// DTL|2|pay-2|ben-pay-2|7500|USD
// TRL|batch-2026-12-29-a|2|17500|<sha256>
verifyBatchFile(file.content).controlTotals; // { itemCount: 2, totalMinorUnits: 17500 }
ledger.reconcileBankReturns("batch-2026-12-29-a", [
  { payoutId: "pay-1", outcome: "accepted" },
  { payoutId: "pay-2", outcome: "returned", returnCode: "AC04" }, // account closed
]);
```

Honest limits: the file format is a generic delimited sample
defined here, not NACHA, SEPA pain.001, or any bank's
proprietary specification, and the return codes are a small
illustrative subset, not a complete bank code table. This
does not transmit files to a bank or move money; the caller
owns delivery, bank enrollment, and confirming the real
format and codes with their bank. The ledger is in-memory:
persist batch and payout history across restarts, or a
restart forgets what was already batched.

## Funding deadline + auto-refund

All-or-nothing funding (backlog #1954): a campaign must reach
its target by a deadline or every contributor is refunded.
`createFundingCampaign` takes a target in minor units, a
deadline, and an optional grace window for late settlements
already in flight. `recordContribution` is idempotent by
contribution id (a replay returns the original receipt; reuse
with different facts throws `FundingContributionConflictError`),
and the contribution that crosses the target funds the
campaign and immediately yields an excess-refund instruction
for the overshoot, so locked funds equal the target exactly.
`sweepAutoRefunds(nowMs)` after deadline plus grace aggregates
each funder's contributions into one deterministic refund
instruction; the sweep is idempotent and never mints a second
refund for the same money. Cancelling before funding makes
refunds due immediately; a funded campaign cannot be
cancelled. Time is always caller-supplied, and every change
lands in a frozen audit history.

```ts
const campaign = createFundingCampaign({
  campaignId: "camp-1",
  targetMinorUnits: 100_000,
  currency: "USD",
  opensAtMs: t0,
  deadlineMs: t0 + 24 * 3_600_000,
  graceMs: 2 * 3_600_000,
});
campaign.recordContribution({
  contributionId: "c1",
  funderRef: "alice",
  amountMinorUnits: 40_000,
  atMs: t0 + 3_600_000,
});
campaign.sweepAutoRefunds(t0 + 27 * 3_600_000).instructions;
// [{ refundId: "refund:camp-1:alice", funderRef: "alice",
//    amountMinorUnits: 40000, reason: "deadline_missed", ... }]
```

Honest limits: this computes refund instructions, it does not
move money or talk to a payment provider; the caller executes
them and confirms settlement. State is in-memory: persist the
campaign across restarts, or a restart forgets which refunds
were already issued.

## Confirmation of Payee beneficiary check

Before a payout is released to a bank account, the name the
payer typed should be checked against the name on the account
(backlog #1964) — the Confirmation of Payee control the UK
runs on Faster Payments and the EU mandates as Verification of
Payee for instant credit transfers, and the main defence
against authorised-push-payment fraud and mistyped details.
`checkConfirmationOfPayee` normalizes both names (diacritics
folded, punctuation dropped, legal-form suffixes like
Ltd/Inc/GmbH stripped, middle initials ignored), then scores
them token by token: exact tokens, initials, common
diminutives (Bob for Robert), prefixes, and
Damerau-Levenshtein typo tolerance. Outcomes use the CoP
vocabulary — `match`, `close_match`, `no_match`,
`account_not_found`, `account_closed`, `account_switched` —
and a personal/business account-type mismatch answers
`no_match` without scoring. The name on file is revealed for
display only on `close_match`; on `no_match` revealing it
would hand a fraudster the correct name to retry with.

`decidePayeePayout` turns a check into an amount-tiered
release decision: a match proceeds, a close match proceeds
with a warning below the high-value threshold (default
100,000 minor units) and needs a recorded override at or
above it, a no-match is blocked unless two different people
override it under the override cap (default 1,000,000 minor
units), and account-state outcomes block unconditionally.
`openPayeeCheckLedger` records checks idempotently by
`checkId` in a SHA-256 hash-chained audit log
(`verifyPayeeCheckAuditLog`), so the name check that justified
a release is tamper-evident evidence, and `checkPayeeBatch`
screens a whole payout batch up front with per-outcome
counts.

```ts
import {
  checkConfirmationOfPayee,
  decidePayeePayout,
} from "./dist/src/index.js";

const check = checkConfirmationOfPayee({
  providedName: "J Smith",
  accountName: "John Smith", // from the caller's bank lookup
});
check.outcome; // "close_match"
check.displayAccountName; // "John Smith"
decidePayeePayout(check, { amountMinor: 250_000 }).decision;
// "require_override" (at/above the high-value threshold)
```

Honest limits: this scores names the caller already obtained;
it does not query a bank or a CoP directory, and a `match`
means the two name strings agree, not that the account
belongs to the intended beneficiary. The diminutive table is
a small built-in English list, and transliteration across
scripts is out of scope. Ledger state is in-memory: persist
the entries across restarts.

## Reserve fund + shortfall coverage

Chargeback reversal assumes the seller's balance can cover it
(backlog #1974). When it cannot, a governed reserve fund owes
the difference: `openReserveFund` withholds a policy share of
every release (`accrueRelease`, default 2%, floored to whole
minor units and clamped at an optional cap), and
`coverShortfall` draws the reserve down for the part of a
chargeback the seller cannot repay. If the reserve cannot cover
it all, the receipt is named `RESERVE_SHORTFALL` with the exact
uncovered amount recorded in the settlement report — the gap is
reported, never silently absorbed. A reserve exactly equal to
the shortfall covers it in full.

Replenishment is a state machine on the reserve ratio
(balance / cumulative released): at or above the floor
(default 1%, exact equality is healthy) the fund accrues at the
base rate; below the floor it accrues at the replenishment
rate (default 5%); below the critical line (default 0.5%) new
releases pause — `accrueRelease` fails closed and
`releaseGate()` says why — until a platform `topUp` lifts the
ratio back. Every movement is idempotent by `eventId`, appended
to a SHA-256 hash-chained audit log (`verifyReserveAuditLog`),
and renderable as a webhook payload
(`buildReserveWebhookEvent`).

```ts
import { openReserveFund } from "./dist/src/index.js";

const fund = openReserveFund();
fund.accrueRelease({
  eventId: "acc-1",
  escrowId: "esc-1",
  releaseMinor: 100_000,
  atMs: Date.now(),
}).accruedMinor; // 2_000 withheld, 98_000 net to the seller

const coverage = fund.coverShortfall({
  eventId: "cb-1",
  escrowId: "esc-1",
  chargebackMinor: 10_000,
  sellerRecoverableMinor: 1_000,
  atMs: Date.now(),
});
coverage.coverage; // "partially_covered"
coverage.uncoveredMinor; // 7_000, named RESERVE_SHORTFALL
```

Honest limits: the default rates are sample policy, not any
platform's real guarantee terms, and this moves no money — it
decides and records amounts the caller settles. The exposure
denominator is cumulative released volume, a simple proxy that
ignores open dispute windows and seller concentration. State
is in-memory: persist the audit entries across restarts.

## Payout cut-off + business-day value dating

A release event is not money in the seller's account (backlog
#1984). `computePayoutValueDate` states when it lands: under a
caller-supplied calendar (fixed UTC offset, local cut-off
default 16:00, weekend days, holiday list, optional T+n
settlement lag), a release at or before the cut-off on a
business day values that day — exact equality makes the cut —
and one millisecond after rolls to the next business day over
weekends, holiday stretches, and year ends, with the roll
reasons named (`AFTER_CUT_OFF`, `WEEKEND`, `HOLIDAY`).
Malformed or impossible calendars fail closed.

`openPayoutValueDateLedger` records the promised value date at
release time, idempotently by `eventId`, in a hash-chained
audit log. A release after its funding deadline promises
nothing: auto-refund precedes payout, named
`FUNDING_DEADLINE_PASSED_AUTO_REFUND`. `settlementReport`
lists every payout with its value-date column and totals by
value date, and names promises past their value date with no
`confirmArrival` as `VALUE_DATE_OVERDUE`.
`buildPayoutValueDateWebhookEvent` renders the promise (roll
reasons included) for the seller notification.

```ts
import { openPayoutValueDateLedger } from "./dist/src/index.js";

const ledger = openPayoutValueDateLedger({
  utcOffsetMinutes: 480, // UTC+08:00 clearing zone
  holidays: ["2027-01-01"],
});
const receipt = ledger.schedulePayout({
  eventId: "pay-1",
  escrowId: "esc-1",
  amountMinor: 50_000,
  releasedAtMs: Date.parse("2026-12-31T09:30:00.000Z"), // 17:30 local
});
receipt.valueDate; // "2027-01-04" (after cut-off, holiday, weekend)
receipt.reasons; // ["AFTER_CUT_OFF"]
```

Honest limits: the calendar and cut-off are sample
caller-supplied policy, not any bank's real clearing calendar;
the fixed UTC offset does not model daylight-saving changes.
This moves no money and guarantees no arrival — it computes
and records the promised value date and flags overdue
promises. State is in-memory: persist the audit entries across
restarts.

## Reproducibility


`npm test` runs 3919 tests, including the portfolio's exact fee numbers as a
golden vector (10,000 / 600 / 1.0x / −30 / +60 → 10,630). No network; the
only randomness asserted is that two generated `eventId`s differ (UUID v4),
everything else is deterministic.

## Benchmarks

`npm run bench` measures locally-observed throughput for the hot
paths (3000 timed iterations per op after 200 warmup, printing the Node
version and CPU): hash-chained `dispatch`, `verifyHistoryChain`
(over the same detached 4-entry history, with the genesis link —
the first entry's `prevHash` is `GENESIS_PREV_HASH` — and every
successor link checked on every iteration, and a detached
tampered copy — the middle `SUBMIT_MILESTONE` entry gaining a
note it never carried — returning `false` once, outside the
timed loop),
single-step transition dispatch (`benchTransition` restoring the
fixed FUNDED snapshot — one FUND entry, the golden 10,630 at the
fixed base instant — on every iteration and dispatching one
`SUBMIT_MILESTONE` step pinned at BASE + 1s, with the restore
cost inside the timed region because dispatch mutates the
escrow; every iteration checks the one-step advance
FUNDED → MILESTONE_SUBMITTED, exactly one appended entry, and a
gap-free seq continuation, and outside the timed loop an
exhaustive pure-`transition()` check pins all 8 states × 11
events — the 18 legal edges returning their hand-pinned targets
and every other pair throwing the exact
`invalid transition: <event> from <state>` message, including
the illegal RELEASE dispatch from FUNDED),
event-sourced replay (`Escrow.fromHistory` rebuilding a live escrow
from the same detached 4-entry history, full validation and chain
re-verification on every call — with the rebuilt escrow's id, state,
and full history checked entry for entry, hashes included,
field-wise and through the canonical NDJSON serializer, on every
iteration, and a detached tampered copy — the FUND amount altered
from 10,630 to 10,631 — rejected with the hash-chain error once,
outside the timed loop),
release settlement netting (`settleRelease` over 4 fixed
representative inputs — the golden 10,630 at 500 bps, 1,000 at
500 bps with 100 referral credits, a large gross of 1,000,000 at
250 bps with 1,250.25 credits, and a 10-at-125-bps half-cent
rounding edge — each checked against hand-computed proFee / net
expectations on every iteration),
refund settlement arithmetic (`settleRefund` over 4 fixed
representative inputs — the golden 10,630, 1,000, a large
1,000,000, and a 0.01 cent edge — each checked on every iteration
for the sponsor receiving the full deposit, creator / platform /
referrer exactly 0, totalOutflow equal to the deposit, and
balanced true, with a negative deposit pinned once outside the
timed loop to throw the exact configuration error),
refund settlement arithmetic in integer cents (`settleRefundCents`
over 4 fixed representative inputs in whole cents — the golden
1,063,000, 100,000, a large 100,000,000, and a 1-cent edge — each
checked on every iteration for the sponsor receiving the full
deposit, creator / platform / referrer exactly 0,
totalOutflowCents equal to the deposit, and balanced true, with
the dollar `settleRefund` agreement at exactly ×100 re-checked on
every iteration, and a negative and a fractional depositCents
pinned once outside the timed loop to throw the exact
configuration error),
release settlement netting in integer cents (`settleReleaseCents`
over 4 fixed representative inputs in whole cents — the golden
1,063,000, 100,000, a large 100,000,000, and a 1,000-at-125-bps
half-cent rounding edge — each checked on every iteration against
hand-computed proFeeCents / netCents expectations, with net
conservation (net + fee + credits = gross, so the still-locked
remainder is exactly 0 on a full release) and the dollar
`settleRelease` agreement at exactly ×100 re-checked on every
iteration, and the half-up 115-at-5000-bps boundary (fee 58) and the
over-release refusal pinned once outside the timed loop to throw
the exact configuration error),
partial-release settlement netting (`settlePartialRelease` over
4 fixed representative inputs — the golden 10,630 split in two
tranches, 4,252 of 10,630 then the remaining 6,378 in full, both
at 500 bps, plus a mid-size 500-of-2,000 release with 25 referral
credits and a 10-at-125-bps half-cent rounding edge — each
checked against hand-computed proFee / net / remaining
expectations on every iteration, with the two tranches' fees
summing to the single-release fee 531.50 and their nets to
10,098.50 on every iteration, and released-over-gross plus
negative inputs pinned once outside the timed loop to throw their
exact configuration errors),
cumulative partial-release settlement (`settlePartialReleases`
over 4 fixed representative batches — the golden 10,630 settled
in one batch [4,252, 6,378] at 500 bps, a mid-size 2,000 batch
with 25 referral credits, a large gross of 1,000,000 at 250 bps
with 1,250.25 credits, and a 10-at-125-bps half-cent rounding
edge — each checked against hand-computed per-tranche proFee /
net / remaining and batch totals on every iteration, with the
golden batch's tranches re-checked against the single
`settlePartialRelease` helper and its totals against the
single-release split, and the [600, 600]-against-1,000 over-pay
pinned once outside the timed loop to throw the exact cumulative
error),
cumulative partial-release settlement in integer cents
(`settlePartialReleasesCents` over 4 fixed representative batches
in whole cents — the golden 1,063,000 settled in one batch
[425,200, 637,800] at 500 bps, a mid-size 200,000 batch with
2,500 referral credits, a large gross of 100,000,000 at 250 bps
with 125,025 credits, and ten 1-cent tranches at 5,000 bps — each
checked against hand-computed per-tranche proFee / net / remaining
and batch totals on every iteration, with net conservation
re-checked on every batch, the ten-tranche batch's fee pinned
exactly 5 cents above the one-shot fee on the same 10 cents — the
⌊n/2⌋ divergence bound attained, not just respected — the golden
batch's totals re-checked against the dollar
`settlePartialReleases` on the same inputs at exactly ×100 (±0¢),
and the [60,000, 60,000]-against-100,000 over-pay pinned once
outside the timed loop to throw the exact cumulative error),
arbitrated-split settlement in integer cents
(`settleArbitrationSplitCents` over the golden 70/30 split —
gross 1,063,000, creator 744,100 at 500 bps: proFee 37,205,
creator net 706,895, sponsor 318,900, outflow 1,063,000,
balanced — one call per measured op, checked against the
hand-written expectations on every iteration, with the creator
leg re-checked against the independent `settlePartialReleaseCents`
call on the same amount; the 10,000-credit variant, the half-up
115-at-5000-bps edge, the golden split's agreement with the dollar
`settleArbitrationSplit` at exactly ×100, and the over-gross
refusal pinned once outside the timed loop),
arbitrated-split settlement in float dollars
(`settleArbitrationSplit` over the golden 70/30 split — gross
10,630, creator 7,441 at 500 bps: proFee 372.05, creator net
7,068.95, sponsor 3,189, outflow 10,630, balanced — one call per
measured op, checked against the hand-written expectations on
every iteration, with the creator leg re-checked against the
independent `settlePartialRelease` call on the same amount; the
100-referral-credit variant, the half-up 1.15-at-5000-bps edge
(fee 0.57 here — float dust — versus 58 cents exactly in the
cents twin), the golden split's agreement with the cents
`settleArbitrationSplitCents` at exactly ×100, and the over-gross
refusal pinned once outside the timed loop),
settlement reconciliation (`reconcileSettlements` over a fixed
3-report / 3-row fixture — one matched, one report-only, one
amount mismatch, plus one ledger-only row — with the four group
counts (1 / 1 / 1 / 1), the group ids in input order, the
mismatch's report / ledger amounts (10,630 / 10,000), and the
matched outflow total (10,630) checked on every iteration, and a
duplicated ledger id pinned once outside the timed loop to throw
the exact duplicate-ledger error),
snapshot comparison (`diffEscrowSnapshots` over a fixed pair of
snapshots of one escrow with a long history — FUND 10,630 plus 20
top-ups of 100, then one more top-up and a SUBMIT_MILESTONE step —
with the change-key set (exactly stateChanged + historyAppended),
the FUNDED -> MILESTONE_SUBMITTED transition, and the appended seq
range 22..23 checked on every iteration, and an identical pair
reporting {} plus a rewritten history entry throwing the exact
divergence error pinned once outside the timed loop),
settlement-report comparison (`diffSettlementReports` over a fixed
pair of reports of one escrow — the golden released report at
500 bps, re-settled at 600 bps: proFee 531.5 -> 637.8, net
10,098.5 -> 9,992.2, gross 10,630 unchanged, creator and platform
nets moving while sponsor / referrer stay untouched — with the
change-key set (exactly settlementChanged + partiesChanged), the
settlement figures and the two moved party nets checked on every
iteration, and an identical pair reporting {} plus a cross-escrow
pair throwing the exact identity error pinned once outside the
timed loop),
batch-summary rendering (`renderSettlementReportsSummary` over the
fixed batch-4 summary — 3 reports + 1 error: released 2, refunded
1, totals 31,890, UNSPECIFIED currency bucket — with the rendered
text checked byte-for-byte, all 17 lines in order, on every
iteration),
batch-summary CSV rendering (`renderSettlementReportsSummaryCsv` over
the fixed batch-4 summary — 3 reports + 1 error: released 2,
refunded 1, totals 31,890, UNSPECIFIED currency bucket — with the
rendered CSV checked byte-for-byte, all 11 lines in order, on every
iteration),
batch-summary JSON rendering (`renderSettlementReportsSummaryJson`
over the same fixed batch-4 summary — with the rendered JSON parsed
back and checked field for field against the hand-pinned batch-4
figures and stringified to the export text itself on every
iteration),
batch-summary comparison (`diffSettlementReportsSummaries` over a
fixed pair of summaries — the batch-4 summary against the top-up
batch-2 summary: total 4 -> 2, reports 3 -> 2, errors 1 -> 0,
refunded 1 -> 0, totals 31,890 -> 15,630, sponsor / creator /
platform ledgers moving while referrer stays untouched,
UNSPECIFIED bucket 3 -> 2 reports, balanced staying true — with
the change-key set (exactly the eight moved top-level fields plus
partiesChanged and byCurrencyChanged, with totalRemaining and
balanced absent), the moved figures, and the three moved party
ledgers checked on every iteration, and an identical pair reporting
{} pinned once outside the timed loop),
batch-summary CSV parsing (`parseSettlementReportsSummaryCsv` over
the fixed batch-4 summary — 3 reports + 1 error: released 2,
refunded 1, totals 31,890, UNSPECIFIED currency bucket — with one
measured op rendering the summary to CSV and parsing it back, the
round-tripped summary checked field for field against the
hand-pinned batch-4 figures and re-rendered byte-identically on
every iteration, and a summary-row totalDeposit 1 higher than the
currency buckets' sum pinned once outside the timed loop to throw
the exact import error),
batch-summary JSON parsing (`parseSettlementReportsSummaryJson` over
the same fixed batch-4 summary — with one measured op rendering the
summary to JSON and parsing it back, the round-tripped summary
checked field for field against the hand-pinned batch-4 figures,
re-rendered byte-identically, and stringified to the export text
itself on every iteration, and a copy with the `parties` field
removed pinned once outside the timed loop to throw the exact
import error),
`buildSettlementReport`,
settlement report release path (`buildSettlementReport` over the
fixed released history — outcome `released` and `releasePath`
`VERIFY_PASS → RELEASE` checked verbatim on every iteration, the
rendered `Outcome: released (via VERIFY_PASS → RELEASE)` line
pinned once outside the timed loop, a refunded report pinned
outside the timed loop to carry no `releasePath` field, its
webhook serialization pinned to contain no `releasePath` key,
and the released webhook's key order pinned to the canonical
order with `releasePath` between `outcome` and `deposit`),
settlement report audit time window (`buildSettlementReport` over
the same fixed released history — `eventCount` 4 and
`firstEventAt` / `lastEventAt` verbatim
`2026-01-01T00:00:00.000Z` / `2026-01-01T00:00:03.000Z` checked on
every iteration, the rendered
`Audit: 4 events, 2026-01-01T00:00:00.000Z → 2026-01-01T00:00:03.000Z`
line pinned once outside the timed loop, and the degenerate
empty-history shape — `eventCount` 0 with no window endpoints at
all, which the public API fail-fasts on by design, so the shape is
pinned via a hand-built report object — pinned to render exactly
`Audit: 0 events`),
settlement report rendering (`renderReport` over the fixed golden
released report — deposit 10,630, released via
VERIFY_PASS → RELEASE, 4 party rows — with the rendered text
checked against hand-written expected lines — header / outcome,
the deposit formula line, and the creator net row — on every
iteration),
settlement report rendering — refunded + expired (`renderReport`
over two fixed non-released reports: the refunded report over a
4-entry FUND/SUBMIT_MILESTONE/DISPUTE/ARBITRATE_REFUND history —
sponsor inflow = outflow = the full deposit, every party net 0,
no `releasePath` — and the expired report over a 2-entry
FUND/EXPIRE history; both rendered texts checked against
hand-written expected lines — header / outcome, the deposit
formula line, the sponsor and creator rows, the balanced totals
line, and the `Audit:` window line — with the released-only
oracle-fee note line pinned absent, on every iteration),
settlement report CSV rendering (`renderReportCsv` over the same
fixed golden released report — deposit 10,630, released via
VERIFY_PASS → RELEASE, 4 party rows — with the rendered CSV
checked against the hand-written 6 lines — header, one row per
party, and the TOTAL row — and the TOTAL columns re-derived from
the party rows on every iteration, with the mismatched-deposit
construction gate pinned once outside the timed loop: a report
whose deposit disagrees with the FUND total recorded in the audit
history is refused before it can reach the renderer),
settlement report JSON rendering (`renderReportJson` over the same
fixed golden released report — deposit 10,630, released via
VERIFY_PASS → RELEASE, 4 party rows — with the parsed JSON
checked on every iteration against the golden report's amount
fields — escrowId, outcome, releasePath, deposit breakdown, party
ledgers, totals, balanced flag, eventCount — and the creator
inflow pinned as the number 10098.5, not the CSV's two-decimal
text, with a non-finite creator inflow pinned once outside the
timed loop to the exact render error),
settlement report JSON round-trip import
(`parseSettlementReportJson` over the JSON of the same fixed
golden released report — deposit 10,630, released via
VERIFY_PASS → RELEASE, 4 party rows — with the parsed report
checked on every iteration to deep-equal the golden report and
to re-render byte-identically through `renderReportJson`, and
outside the timed loop a parties-less copy pinned to the exact
import error and two parses pinned to independent object graphs),
settlement report CSV round-trip import
(`parseSettlementReportCsv` over the CSV of the same fixed
golden released report — deposit 10,630, released via
VERIFY_PASS → RELEASE, 4 party rows — with the parsed subset
checked on every iteration field for field against the golden
report's CSV-carried fields and re-rendered byte-identically
through `renderReportCsv`, and outside the timed loop a
TOTAL-mismatched copy pinned to the exact import error and two
parses pinned to independent object graphs),
funded-total summation (`depositAmountFromHistory` over a fixed
4-shape corpus — a single FUND of the golden 10,630, a two-FUND
top-up sequence summing to 12,630, a FUND recorded without an
amount, and an empty no-FUND history — with the two totals checked
against hand-pinned expectations and both fail-fast shapes checked
against their exact error messages on every iteration),
released-total summation (`releasedAmountFromHistory` over a fixed
4-shape corpus — a two-tranche release of the golden 10,630 (4,252 +
6,378), a single release of 5,000, a funded escrow with no release at
all, and a PARTIAL_RELEASE recorded without an amount — with the three
totals checked against hand-pinned expectations and the fail-fast shape
checked against its exact error message on every iteration),
`buildSettlementReports` (batch),
`summarizeSettlementReports` (batch summary over the batch path's
4 pre-built results — 3 reports + 1 error — aggregating outcome
counts, deposit / inflow / outflow totals, and per-party nets),
`buildSettlementWebhooks` (batch webhook building over the same
4 pre-built results — 3 signed webhooks with distinct deterministic
`eventId`s plus the 1 forwarded per-item error, every built webhook
re-verified on every iteration),
settlement webhook build/verify (plus the opt-in Ed25519 pair: one
`buildSettlementWebhook` signing pass with a pinned `signingKey`,
checked byte-for-byte against the fixed fixture signature on every
iteration, and one `verifySettlementWebhook` pass verifying the same
fixed Ed25519-signed webhook twice — a direct `publicKey`
verification plus a `keyResolver` lookup for the same keyId — keys
derived once at module load from a pinned 32-byte seed, checked
exactly true on every iteration, with an unknown keyId, a wrong
public key, and a tampered body pinned to false once outside the
timed loop),
`Retry-After` parsing (`parseRetryAfter` over a fixed 11-value
corpus — delay-seconds, a fractional value, a whitespace-padded
value, zero, future and past HTTP-dates, signed numbers, a garbage
string, and null / undefined — against one injected fixed instant,
every parsed result checked against hand-pinned expectations on
every iteration), NDJSON
audit-log export/import (`historyToNdjson` / `historyFromNdjson`),
quorum approval to threshold (`createQuorum` approving one
signer at a time with a `hasQuorum()` check after each vote),
quorum snapshot restore (`restoreQuorum` rebuilding a live quorum
from a persisted, JSON round-tripped snapshot of the same
9-signer / threshold-5 quorum carrying 7 recorded approvals —
the restart path that strictly re-validates the snapshot's
signer set, threshold, and every audit-trail entry on every
call, self-checked against hand-written expectations on every
iteration),
quorum snapshot export (`snapshot()` exporting that same
9-signer / threshold-5 quorum carrying 7 recorded approvals —
the checkpoint export an arbitration service pays on every
persist, previously visible only as the restore fixture's
one construction call; the exported envelope is checked
against hand-pinned expectations on every iteration — the
`{ v: 1, ... }` envelope in its pinned key order, threshold 5,
the 9 signers in config order, no `maxApprovalAgeMs` key, and
the 7 approval entries in record order with their pinned
canonical timestamps — and outside the timed loop a
detached-copy mutation is pinned to leave a re-export
unchanged and the JSON round-tripped export is pinned to
restore via `restoreQuorum` into a quorum re-exporting the
restore fixture's persisted snapshot byte-for-byte),
quorum revoke cycle (`revoke()` on a fresh 5/9 quorum —
approve dao-1..dao-5 to the threshold, revoke dao-3 to drop
to 4/5 below it, then re-approve dao-3 to return to 5/5,
with `approvalCount()` / `hasQuorum()` / `approvals()`
checked against hand-pinned expectations at every stage,
the re-approved signer returning last in `approvals()`
order because ordering follows each signer's latest
approval, and the unknown-signer / not-approved revoke
rejections pinned to their exact messages once, outside
the timed loop),
quorum approval expiry (the `maxApprovalAgeMs` counting
views on a fresh 5/9 quorum with a 60-second window on an
advancing injected clock — approvals staggered at BASE,
BASE + 30s, and BASE + 60s, checked while all five count
with dao-1 exactly at the inclusive boundary, then
expiring one at a time as the clock crosses each window,
dao-2 pinned at its own boundary on the way, with
`approvalLog()` pinned at its full 5 entries throughout
— expiry never deletes — and the two expired signers
re-approving to restore the quorum with the log grown to
7; the fully-expired log retention and the re-approval's
fresh timestamp are pinned once, outside the timed loop),
quorum remainingApprovals (`remainingApprovals()` reading the
"votes to go" on a fixed pinned 2-of-3 quorum with one vote
in — pinned to 1 on every iteration, with the pure-read
shape (two reads agreeing and the approval log byte-identical
before and after a call) and the threshold-reached 0, the
past-threshold still-0, the revoke-raises-it-again step, and
the fresh-quorum full-threshold read pinned once outside the
timed loop),
settlement webhook fan-out delivery (`deliverSettlementWebhookToMany`
to 4 endpoints through a fake global `fetch` — zero network, so the
number measures fan-out overhead only),
settlement webhook fan-out per-endpoint `timeoutMs` override
(`deliverSettlementWebhookToMany` to 3 endpoints — one hanging
under a pinned 10 ms per-endpoint `timeoutMs` override, the
other two answering 200 immediately under the call-level
5000 ms — with result order, the pinned timeout text, and the
normal success shapes checked on every iteration, and the
illegal-0 override and no-override shapes pinned once,
outside the timed loop),
settlement webhook single-target delivery (`deliverSettlementWebhook`
to 1 fixed endpoint through a fake global `fetch` answering 200
immediately — zero network, `backoffMs` 0 — with the result
`{ status: 200, attempts: 1 }`, exactly one captured call, and the
captured `X-Signature` checked against the `buildSettlementWebhook`
signature and verified over the captured body on every iteration,
and a persistent-500 retry-exhaustion error — failed after
3 attempts at retries 2 — pinned once, outside the timed loop),
settlement event dedupe
(`SettlementEventDedupe.checkAndRecord` duplicate hits cycling over
1,000 pre-recorded `eventId`s under a fixed injected clock),
settlement event dedupe read-only probe
(`SettlementEventDedupe.has` probing a live hit, an unseen id, and an
id read exactly one TTL after its first sighting in rotation over a
fixed capacity-3 dedupe with 2 pre-recorded `eventId`s under a fixed
injected clock, self-checked per iteration for the verdict, with
non-consumption and unmoved stats pinned outside the timed loop),
settlement event dedupe snapshot restore
(`SettlementEventDedupe.restore` rebuilding a receiver-side dedupe
from a persisted, JSON round-tripped snapshot of 1,000 entries
under the same fixed clock — all entries live at load under the
default TTL and capacity, the observability counters restarting
at zero; the restored ids are checked exhaustively once outside
the timed loop — all 1,000 judged duplicates, an unseen id keeping
first-sighting semantics — and spot-checked (first / middle /
last) on every iteration),
settlement event dedupe snapshot export
(`SettlementEventDedupe.exportSnapshot` exporting a receiver-side
dedupe holding 1,001 recorded ids — 1,000 live ids plus one entry
aged exactly to its TTL boundary, so it is excluded — under a
stepped fixed injected clock; the exported snapshot is checked
entry for entry against hand-pinned expectations on every
iteration, and a detached-copy mutation plus the empty-store
export — exactly `{ v: 1, entries: [] }` — are pinned once,
outside the timed loop),
settlement event dedupe clear
(`SettlementEventDedupe.clear` resetting a receiver-side dedupe
holding 1,000 recorded ids under a fixed injected clock — the
fixture is rebuilt on every iteration because `clear()` mutates
the store, so the reported numbers include the rebuild cost,
prefill plus clear; the size and every observability counter
are pinned at zero right after the clear and the first id is
pinned to record as a new event again, with the counters
re-accumulating from zero, on every iteration, and clearing an
empty dedupe is pinned as a harmless no-op once, outside the
timed loop),
settlement event dedupe stats
(`SettlementEventDedupe.stats` reading the observability
snapshot of a fixed dedupe on every iteration — 7 ids recorded
under an injectable clock that advances only while the fixture
is built, with a 60-second TTL and a capacity of 6: one id is
LRU-evicted during construction, one id sits expired in the
map at the stats instant, and 5 ids are live; its
per-iteration self-check pins the snapshot to the hand-written
expectation — `{ size: 5, hits: 1, misses: 7, evictions: 1 }`,
`size` counting only the live ids, so the expired id still
sitting in the map is excluded — and outside the timed loop a
mutated detached snapshot is pinned to leave a re-read
unchanged and an empty dedupe is pinned to report all-zero
stats),
settlement webhook outbox
(`SettlementWebhookOutbox.recordAttempt` recording one failure
per fresh `(endpoint, eventId)` pair under a fixed injected
clock — `maxAttempts: 3`, so the dead-letter boundary is the
third consecutive failure — with the ledger size pinned to the
hand-counted total on every iteration; one pair driven through
the 3-failure dead-letter boundary on a fresh outbox on every
iteration, the rebuild cost inside the timed region, the same
accounting the dedupe-clear row uses; `pending()` /
`deadLetter()` over a fixed 1,000-pair ledger — 700 pending
(350 at 1 attempt, 350 at 2), 300 dead-lettered at 3 — with the
pinned attempts / error / timestamp spot-checked on every
iteration; `acknowledge` clearing a pending pair at 2 failures
on a fresh outbox on every iteration, again with the rebuild
cost inside the timed region; `stats()` reading the observability
snapshot of a fixed 3-pair ledger — 2 pending at 1 and 2 attempts,
1 dead-lettered at 3, one acknowledged pair cleared — pinned to
`{ size: 3, pending: 2, deadLettered: 1, totalAttempts: 6 }` on every
iteration, with the pure-read shape (the pending / dead-letter lists
byte-identical before and after the call, a mutated detached snapshot
leaving a re-read unchanged, an empty outbox reporting all-zero stats)
and the redrive step to `{ size: 3, pending: 3, deadLettered: 0,
totalAttempts: 3 }` pinned once outside the timed loop;
`exportSnapshot` exporting that
same 1,000-pair ledger and `restore` rebuilding it from its
JSON round-tripped form, the restored lists checked against the
hand-written composition on every iteration; `redrive` moving one dead-lettered pair (3 failures, the settled report's own webhook event) back to pending at a fixed later clock and re-delivering its signed webhook through a fake fetch that answers 200 on the first attempt, the success clearing the pair so the ledger ends pending 0, dead letter 0, with the redriven shape and the delivered body and signature pinned on every iteration; `retrySettlementWebhookOutbox` re-delivering three pending pairs (one recorded 500 failure each) through a stub that answers 500 on a pair's first re-delivery and 200 on its second, with `maxRounds: 2, backoffMs: 0, jitterMs: 0`, the summary pinned to attempted 6, acknowledged 3, still pending 0, dead letter 0, and the stub's six calls in order, on every iteration, with a `dryRun: true` rehearsal and a dead letter that is never re-delivered pinned once outside the timed loop; the full
entry-for-entry ledger comparison, the detached-copy and
empty-store export shapes, the restore-keeps-counting shape,
the `maxAttempts: 1` boundary re-derivation, and the 7 malformed
snapshots pinned to be rejected by `restore` all once, outside
the timed loop),
signed-snapshot envelopes
(`exportSignedSnapshot` / `restoreSignedSnapshot` on all three
HMAC-SHA256 signed snapshot envelopes — `SettlementEventDedupe`
#1010, `Escrow` #1017, `SettlementWebhookOutbox` #1030 — six
rows over the fixtures the unsigned snapshot rows already pin:
the dedupe exports / restores its fixed 1,000-entry snapshot
(ids `bench-restore-0000` .. `bench-restore-0999` under the fixed
restore clock), the escrow exports / restores the fixed BENCH-001
FUND -> RELEASED 4-entry chain, and the outbox exports / restores
its fixed 1,000-pair ledger (700 pending, 300 dead-lettered);
the restore rows run through the JSON round-tripped envelope on
every iteration — the persisted form a process reloads at startup
— and every per-iteration self-check pins the restored state
against the hand-written composition (dedupe size 1,000 with the
first / middle / last ids still duplicates, escrow id / state /
4-entry history entry for entry through the canonical NDJSON
serializer, outbox size / pending / dead-letter counts with their
pinned attempts / error / timestamp); outside the timed loop,
each signed envelope's snapshot is pinned byte-identical to its
unsigned snapshot, and a tampered envelope and a wrong secret are
pinned to be rejected by each `restoreSignedSnapshot` with the
MAC-mismatch error while a previously restored instance keeps its
state — this is the restart cost a gateway pays for
tamper-evident persistence, the canonical-JSON + HMAC overhead
over the unsigned snapshot rows),
settlement webhook verify x dedupe receiver flow
(`verifySettlementWebhook` + `SettlementEventDedupe.checkAndRecord`
over the fixed signed webhook — one measured op is three
deliveries: a first sighting that verifies and records as new, a
redelivery that verifies again but reports duplicate, and a
tampered body that fails verification and never reaches the dedupe
step, proven by the tampered delivery's claimed id still recording
as new afterwards; the verify step reuses the fixed signed webhook,
the dedupe step uses per-iteration synthetic ids standing in for
`payload.eventId`), and
watchdog screening (`expiredEscrows` / `staleEscrows` over one fixed
mixed batch of 100 escrows at a fixed screening instant — 40
hand-counted past-deadline non-terminal escrows, 70 hand-counted stale
under FUNDED 7d / MILESTONE_SUBMITTED 30d budgets — with every
screening result checked against the hand-counted expected id list on
every iteration), plus stuck-escrow screening (`stuckEscrows` over a
second fixed mixed batch of 40 escrows at the same instant — 10
hand-counted stuck DISPUTED, 25 expirable-overdue, 5 not yet overdue —
checked the same way, with the stuck + expirable-overdue partition of
the expired selection pinned once outside the timed loop), and
watchdog execution (`expireOverdueEscrows` /
`actOnStaleEscrows` with an `EXPIRE`-dispatch action over fresh
rebuilds of that same 100-escrow batch on every iteration, because
the executors mutate their inputs — 40 of 40 expire attempts and
70 of 70 stale actions succeed, since both selected states carry
an `EXPIRE` edge — with result ids, success flags, post-states,
and the appended `EXPIRE` audit entries checked against the
hand-counted expectations on every iteration; the expire row
additionally checks each successful result's `entry` against that
escrow's history last entry field for field (seq/event/from/to/at),
so the cited audit record cannot drift from the history itself;
the fresh-fixture
rebuild cost is inside these two rows' timed region, unlike the
pure screening rows above), and
allowed-events lookup (`allowedEvents` over all 8 states of the
transition table — one pass queries every state once in
declaration order, CREATED through EXPIRED, with each result
checked against its hand-pinned expected event list in
declaration order and the three terminal states — RELEASED,
REFUNDED, EXPIRED — expecting the empty list — on every
iteration), and
fee calculation (`calculateDeposit` over a fixed 3-shape corpus —
the golden vector (pool 10,000 / base 600 / complexity 1.0 /
loyalty 30 / oracle 60 → deposit 10,630), a complexity-1.5 case
(pool 5,000 / base 800 / loyalty 50 / oracle 40 → adjusted 1,200,
deposit 6,190), and a large-pool case (pool 1,000,000 / base
2,500 / complexity 2.25 / loyalty 500 / oracle 250 → adjusted
5,625, deposit 1,005,375) — with each returned `adjustedBaseFee`
and `deposit` checked against hand-computed expectations on
every iteration), and
integer-cents fee calculation (`calculateDepositCents` over the
exact cents mirror of the same 3-shape corpus — the golden vector
in cents (pool 1,000,000 / base 60,000 / complexity 1.0 / loyalty
3,000 / oracle 6,000 → deposit 1,063,000), a complexity-1.5 case
(pool 500,000 / base 80,000 / loyalty 5,000 / oracle 4,000 →
adjusted 120,000, deposit 619,000), and a large-pool case (pool
100,000,000 / base 250,000 / complexity 2.25 / loyalty 50,000 /
oracle 25,000 → adjusted 562,500, deposit 100,537,500) — with
each returned `adjustedBaseFeeCents` and `depositCents` checked
against hand-computed expectations on every iteration, and the
±0¢ agreement with `calculateDeposit` on the same inputs pinned
once, outside the timed loop), and
arbitration dispatch (`dispatchArbitration` with outcome
`"refund"` over a DISPUTED escrow rebuilt from its fixed 2-entry
history prefix via `Escrow.fromHistory` and a threshold-reached
5/9 quorum rebuilt via `createQuorum` on every iteration,
because the dispatch mutates the escrow — the rebuild cost is
inside this row's timed region, so the number is a conservative
lower bound on the dispatch-only throughput, the same accounting
the watchdog-execution rows use; the dispatch is pinned to a
fixed audit timestamp, and every iteration checks the REFUNDED
terminal state, exactly one appended `ARBITRATE_REFUND` entry,
and its `quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]` note), and
deadline judgement (`isOverdue` over a fixed 4-case corpus — a
past-deadline FUNDED escrow, a future-deadline FUNDED escrow, a
deadline-less FUNDED escrow, and a past-deadline terminal
RELEASED escrow — judged against one injected fixed instant,
never the wall clock, with each result checked against its
hand-pinned boolean — true / false / false / false — on every
iteration), and
deadline write cycle (`setDeadline` + `clearDeadline` on one
shared FUNDED escrow — set via a `Date` to 2026-01-31 and read
back pinned, overwritten via a string to 2026-05-01 and read
back pinned, then cleared to `undefined` so the escrow returns
to its initial deadline-less state for the next iteration, with
state and history checked unchanged on every iteration — a
deadline write is configuration, not a dispatch — and, outside
the timed loop, illegal inputs pinned to their exact
`invalid deadline: ...` messages and to leaving any stored
value untouched, a non-canonical input pinned to its
normalized canonical form, and a terminal RELEASED probe
pinned to store a past deadline yet never judge overdue), and
money guard (`assertNonNegativeMoney` over a fixed legal corpus —
0, 0.01, the golden 10,630, and 1,000,000.25 — with the whole
corpus checked to pass without throwing on every iteration; only
the legal branch is timed, while the illegal branch — a negative,
NaN, ±Infinity, a numeric string, undefined, and null, each
throwing the exact `amount must be a finite non-negative number`
message — is asserted once, outside the timed loop, never timed), and
transition-table JSON export (`transitionTableJson` with no
arguments — the canonical JSON form in declaration order with
2-space indent and a single trailing newline — parsed back on
every iteration and checked against hand-pinned expectations:
18 edges, the first edge CREATED → FUNDED via FUND, the release
edge VERIFIED → RELEASED via RELEASE at index 12, the last edge
DISPUTED → RELEASED via ARBITRATE_SPLIT, and every edge's keys
in from / event / to order), and
transition-table pure object construction (`transitionTable` with
no arguments — the plain-object edge list in declaration order,
without any serialization, that the JSON export and the diagram
both derive from — checked on every iteration against hand-pinned
expectations: all 18 edges written out in full in declaration
order with every edge's keys in from / event / to order,
spot-checked against the `transitionTableJson` edge set through
the shared pinned first / release (index 12) / last edges, and
outside the timed loop compared edge for edge to the parsed JSON
edge set with a hand-pinned non-existent edge
CREATED → RELEASED via RELEASE confirmed absent from both), and
state diagram generation (`stateDiagram` with no arguments —
the fenced Mermaid stateDiagram-v2 block the README embeds
verbatim — checked on every iteration against hand-pinned
expectations: 25 lines in total, all 18 edge lines written out
in full in declaration order, the start line pinning CREATED,
the 3 terminal lines RELEASED / REFUNDED / EXPIRED, and all 8
declared states present as an edge source or target), and
readme diagram sync check (`readmeDiagramInSync` with no
arguments — reads only this repo's README, regenerates the
diagram from the transition table, and checks the exact
generated block is embedded — checked on every iteration
against the hand-pinned expectation `true`, the same
expectation the diagram tests and the diagram CLI `--check`
pin; file reading is limited to this repo's README), and
dispatch subscription notification (`subscribe` with 1 fixed
collecting listener on a fresh escrow driven through the same
full CREATED → RELEASED lifecycle — 4 dispatches + 4
notifications per pass — with the notification sequence checked
against hand-written (event, from, to) expectations and the
escrow's own history entry for entry on every iteration, and
unsubscribe and throwing-listener isolation checks outside
the timed loop), and
subscribe `onError` error routing (`subscribe` with 1 pinned
throwing listener and a collecting `onError` on a fresh escrow
driven through a fixed short chain — FUND, SUBMIT_MILESTONE,
VERIFY_PASS to VERIFIED; 3 dispatches + 3 error reports per
pass — with every dispatch checked successful, the history
checked at exactly 3 entries, and the reports checked against
hand-pinned expectations report for report — pinned message
plus event / from / to context, the first report's context
included — on every iteration, and a throwing-`onError`
probe and the non-function `onError` rejection pinned to its
exact message outside the timed loop), and
snapshot round-trip (`Escrow.fromJSON` restoring the fixed
`toJSON()` snapshot of the same full-lifecycle escrow carrying
a fixed deadline — 2026-01-31T00:00:00.000Z, BASE + 30 days —
with the restored id, state, and deadline and the full history
checked entry for entry — hash chain included — and a
re-export checked identical to the source snapshot on every
iteration, and the serialized snapshot text restored unchanged
after a JSON parse/stringify round-trip once, outside the
timed loop), and
policy snapshot round-trip (`Escrow.fromJSON` restoring a fixed
policy-carrying escrow — BENCH-1231, rolePolicy
{ DISPUTE: ["moderator"] } and maxDeposit 12,000, driven FUND
of the golden 10,630 at BASE, SUBMIT_MILESTONE at BASE + 1s,
PARTIAL_RELEASE of 1,000 at BASE + 2s back to FUNDED, deadline
2026-01-31T00:00:00.000Z — with the restored id, state, and
deadline and the full history checked entry for entry — hash
chain included — the envelope's rolePolicy byte-identical to the
pinned object and maxDeposit exactly 12,000, and a re-export
checked identical to the source snapshot on every iteration, and
outside the timed loop an unauthorized actor on DISPUTE pinned to
throw the exact `actor not authorized for DISPUTE: "intruder" is
not in [moderator]` error and an over-cap FUND of 3,000 pinned to
throw the exact `deposit cap exceeded: locked 9630 + new funding
3000 would exceed maxDeposit 12000` error, both leaving state and
history unchanged), and
standalone history parsing (`parseEscrowHistory` over the
JSON-serialized text of the same fixed 4-entry RELEASED history
— the text is parsed back and validated standalone, with no
Escrow instance, on every iteration, the parsed entries
checked entry for entry against the original history — hash /
prevHash chain included, field-wise and through the canonical
NDJSON serializer — and a detached tampered text — the middle
`SUBMIT_MILESTONE` entry's note rewritten and re-serialized —
rejected with the exact hash-chain error once, outside the
timed loop, the original text still parsing afterwards), and
verify-evidence gate dispatch (`dispatch("VERIFY_PASS")` on a
fresh strict escrow — `requireVerifyEvidence: true` — rebuilt
on every iteration because dispatch mutates it, driven
FUND → SUBMIT_MILESTONE on fixed timestamps and then verified
with the pinned evidence reference, with the VERIFIED state,
the exactly-one-entry history growth (2 → 3), and the evidence
recorded verbatim on the appended entry checked on every
iteration, and outside the timed loop an evidence-free
VERIFY_PASS pinned to throw the exact gate error and to leave
state and history unchanged entry for entry before the same
escrow passes with evidence, a default escrow pinned to keep
the pre-gate evidence-free behavior with no evidence field on
its entry, and a non-boolean flag value pinned to its exact
constructor configuration error; the library records the
caller's evidence reference — it does not verify the oracle
attestation behind it), and
deposit-cap funding (`dispatch("FUND")` twice on a fresh
escrow — `maxDeposit: 10630`, the golden deposit as the cap —
rebuilt on every iteration because dispatch mutates it,
funded 7,000 at BASE and topped up 3,630 at BASE + 1s so the
locked total lands exactly on the cap, with the FUNDED
state, the exactly-two-entry history, and the two pinned
amounts summing to the cap checked on every iteration, and
outside the timed loop a one-cent-over FUND pinned to throw
the exact `deposit cap exceeded: locked 10630 + new funding
0.01 would exceed maxDeposit 10630` error and to leave state
and history unchanged entry for entry, a FUND without an
amount pinned to stay uncapped even at the cap — it carries
no money and contributes nothing to the locked total — and
an escrow without the option pinned to keep the pre-cap
behavior), and
state-visit-budget dispatch (`dispatch()` on a fresh escrow —
`maxVisitsByState: { FUNDED: 2 }` — rebuilt on every iteration
because dispatch mutates it, funded 10,000 at BASE and driven
through one milestone round — SUBMIT_MILESTONE at BASE + 1s and
PARTIAL_RELEASE of 100 at BASE + 2s back to FUNDED — with the
FUNDED state, `visitCount("FUNDED")` stepping to 2, and the three
pinned history entries checked on every iteration, and outside
the timed loop a second round's PARTIAL_RELEASE pinned to throw
the exact `state visit budget exhausted: FUNDED already visited 2
of 2 times` error and to leave state and history unchanged entry
for entry, an escrow without the budget pinned to run three rounds
unimpeded (FUNDED visited 4 times, history 7 entries), and a
`toJSON()`/`fromJSON()` round-trip pinned to keep the budget and
the used count so the restored escrow still refuses the third
re-entry with the same error and no trace), and
state-visit-budget remaining read (`remainingVisits(state)` on
the same fixed budgeted escrow the visit-budget row drives —
`maxVisitsByState: { FUNDED: 2 }`, funded 10,000 at BASE and
driven through one milestone round so FUNDED is visited 2 of 2 —
with `remainingVisits("FUNDED")` pinned to 0 and
`remainingVisits("MILESTONE_SUBMITTED")` pinned to Infinity for
the unbudgeted state on every iteration, and outside the timed
loop the remaining pinned to step down 2 → 1 → 0 as the visits
are spent with `visitCount` in lockstep, the next re-entry at 0
pinned to throw the exact `state visit budget exhausted: FUNDED
already visited 2 of 2 times` error and to leave the remaining
at 0 with state and history unchanged entry for entry, an
escrow without the budget pinned to read Infinity for FUNDED
even after three milestone rounds (visitCount 4), a budget of 1
on the already-passed CREATED state pinned to read 0 at
construction, and a `toJSON()`/`fromJSON()` round-trip pinned to
keep the budget and the used count so the restored escrow still
reads 0 and refuses the third re-entry with the same error), and
optimistic-concurrency dispatch (`dispatch("VERIFY_PASS")` with
`expectedSeq: 2` on a fresh escrow — rebuilt on every iteration
because dispatch mutates it, driven FUND → SUBMIT_MILESTONE on
fixed timestamps so the history holds exactly two entries — then
verified under the guard, with the VERIFIED state, the
exactly-one-entry history growth (2 → 3), and the appended entry
checked field for field on every iteration, and outside the
timed loop a stale `expectedSeq` pinned to throw the exact
`dispatch conflict: expected seq 1 but escrow is at seq 2` error
and to leave state and history unchanged entry for entry, an
empty-history escrow pinned to advance with `expectedSeq: 0`,
illegal values (-1 and 1.5) pinned to their exact
`invalid dispatch options: …` configuration errors, and a
guard-free dispatch pinned to keep the pre-guard behavior), and
idempotency-key dispatch (`dispatch` with `idempotencyKey` on a
fresh escrow — rebuilt on every iteration because dispatch
mutates it — FUND of the golden 10,630 with a fresh key k1 at
BASE, the same FUND with k1 again returning the same state as a
pure no-op with the history untouched at exactly 1 entry, then
SUBMIT_MILESTONE with a fresh key k2 at BASE + 1s, with both k1
dispatches returning FUNDED, no seq advance on the hit, a
history of exactly 2 entries, the pinned SUBMIT_MILESTONE entry
checked field for field, and the hash chain verified on every
iteration, and outside the timed loop a cross-event key reuse —
a SUBMIT_MILESTONE reusing the FUND key — pinned to the same
no-op, and a failed (negative-amount) dispatch pinned to
consume no key so the same key retries successfully; the dedupe
lookup the webhook-driven dispatcher pays on every delivery,
hit or miss), and
settlement webhook timeout delivery (`deliverSettlementWebhook`
with `timeoutMs: 10` and `retries: 0` over the fixed webhook
through a hanging fake global `fetch` — the fake only ever
rejects when its request signal aborts, so the pinned short
timeout is the only thing that can end the attempt — with the
rejection checked on every iteration for the exact
`webhook delivery to … failed after 1 attempt: webhook delivery
timed out after 10ms` error, the annotated attempt count 1, and
exactly one fetch call, and outside the timed loop an illegal
`timeoutMs` of 0 pinned to throw the exact
`cannot deliver settlement webhook: timeoutMs must be a positive
number, got 0` configuration error before any request at zero
fetch calls, and a generous `timeoutMs` of 5000 over an
immediate 200 pinned to the normal `{ status: 200, attempts: 1 }`
success shape after exactly one fetch; the timeout wait itself
is the object under test at the pinned short 10 ms — no
elapsed-time assertion is made).
Fixtures are deterministic — one escrow driven through the full
`CREATED → RELEASED` lifecycle (4 hash-chained audit entries, golden
deposit 10,630), with a fixed webhook secret, payload timestamp, and
`eventId`; the batch path runs one fixed batch of 4 inputs
(released / refunded / released, each a 4-entry history, plus one
deliberately mismatched input that must land as a per-item error);
the NDJSON paths use a second fixed history of 8 chained
entries (the golden deposit funded in five staged FUND dispatches,
then milestone, verification, and release); the quorum path uses a
fixed 9-signer set with threshold 5 on a fixed injected clock; the
restore path reuses that shape, snapshotting a quorum with 7
approvals (dao-1..dao-7, one second apart on a stepped fixed
clock) and restoring the JSON round-tripped snapshot; the
quorum snapshot-export path reuses that same 7-approval
source quorum on every iteration, because `snapshot()` is
pure; the
quorum-revoke path reuses that shape on a fresh quorum per
iteration, revoking dao-3 below the threshold and
re-approving it; the dedupe
restore path restores a JSON round-tripped snapshot of 1,000 fixed
ids (`bench-restore-0000`..`bench-restore-0999`, all first seen at
the restore instant on a fixed clock) under the default TTL and
capacity; the
dedupe export path reuses a stepped fixed clock to record one
entry exactly one TTL before its 1,000 live ids
(`bench-export-0000`..`bench-export-0999`, all first seen at the
export instant), so the boundary-aged entry is excluded from the
export; the
watchdog paths screen one fixed batch of 100 escrows (30 past-deadline
FUNDED, 20 in-budget-deadline FUNDED, 10 fresh FUNDED, 10
past-deadline MILESTONE_SUBMITTED, 10 fresh MILESTONE_SUBMITTED, 10
terminal RELEASED with a past deadline, and 10 deadline-less FUNDED);
the watchdog execution paths rebuild that same batch fresh on every
iteration (the executors dispatch `EXPIRE` and append audit entries,
so no batch can be reused); the
allowed-events path needs no fixture beyond the transition table
itself — all 8 states in declaration order with hand-pinned
expected event lists; the
fee-calculation path needs no fixture beyond its 3 fixed input
shapes with hand-computed expectations; the
arbitration path rebuilds its DISPUTED escrow (FUND 10,630, then
DISPUTE, on the fixed clock) from the detached 2-entry prefix and
its 5/9 quorum from scratch on every iteration; the
deadline-judgement path reuses its 4 fixed escrows on every
iteration, because `isOverdue` is pure; the
deadline-write-cycle path reuses its one shared FUNDED escrow
on every iteration, because every cycle ends cleared back to
its initial deadline-less state; the
money-guard path needs no fixture beyond its two fixed corpora
(the legal values timed, the illegal values asserted once
outside the timed loop); the
transition-table-JSON path needs no fixture beyond the transition
table itself — its expectations are hand-pinned from the committed
snapshot; the
transition-table pure-construction path likewise needs no fixture
beyond the transition table itself — its expectations are
hand-pinned from the same committed snapshot, written out in full,
and its exhaustive JSON-consistency and absent-edge checks run
once outside the timed loop; the
state-diagram path likewise needs no fixture beyond the transition
table itself — its expectations are hand-pinned from the same
committed snapshot and the diagram tests.
the readme-diagram-sync path needs no fixture beyond this
repo's README itself — its expectation is hand-pinned `true`
from the diagram tests, and its file reading is limited to
that README;
the subscribe path rebuilds its escrow fresh on every
iteration (one fixed collecting listener subscribed before
any dispatch), because dispatch mutates the escrow;
the subscribe `onError` path likewise rebuilds its escrow
fresh on every iteration (one pinned throwing listener with
a collecting `onError`, driven through a fixed 3-dispatch
short chain), because dispatch mutates the escrow;
the snapshot path exports its snapshot once from the same
full-lifecycle escrow plus the fixed deadline above (the
envelope is exactly v 1 / BENCH-001 / RELEASED / 4 entries /
that deadline, with no idempotency-key or role-policy field),
and the timed loop restores that one snapshot on every
iteration;
the standalone-history-parsing path reuses that same history's
serialized JSON text on every iteration (the parser returns
detached copies, so no iteration can mutate the fixture);
the single-step transition path restores its fixed FUNDED
snapshot (one FUND entry, the golden 10,630 at the base
instant) on every iteration, because the one dispatched step
mutates the restored escrow.
the verify-evidence path rebuilds its strict escrow fresh on
every iteration (FUND of the golden 10,630 at BASE,
SUBMIT_MILESTONE at BASE + 1s, VERIFY_PASS with the pinned
evidence reference at BASE + 2s), because the gated dispatch
mutates the escrow;
the deposit-cap path rebuilds its capped escrow fresh on
every iteration (FUND 7,000 at BASE, top-up 3,630 at
BASE + 1s, cap 10,630), because dispatch mutates the
escrow;
the optimistic-concurrency path rebuilds its guarded escrow
fresh on every iteration (FUND of the golden 10,630 at BASE,
SUBMIT_MILESTONE at BASE + 1s, VERIFY_PASS with
`expectedSeq: 2` at BASE + 2s), because dispatch mutates
the escrow.
the timeout path reuses the same signed webhook on every
iteration (its hanging fake fetch holds no state beyond the
call count, reset at the start of every run).
the fan-out timeout-override path pins per-endpoint
`timeoutMs` resolution (`endpoint.timeoutMs ?? opts.timeoutMs`)
on every iteration — the overridden endpoint fails alone
while the others succeed — with the illegal-0 override and
no-override shapes pinned once, outside the timed loop.
the releasePath path reuses the same released history on
every iteration (its refunded probe and webhook key-order
The new `dispatch rolePolicy` row measures the
gated-arbitration dispatch a webhook-driven dispatcher
actually pays: a fresh DISPUTED escrow with
`ARBITRATE_RELEASE` allowlisted to moderator, rebuilt on
every iteration, with a contributor dispatch rejected
(history untouched at 2 entries) and a moderator dispatch
advancing to RELEASED with one pinned entry and an intact
hash chain.
The new `deliverSettlementWebhookToMany` fan-out limits row
measures the #630 guards as a cost path: every iteration runs
both halves — a 3-endpoint batch under `maxEndpoints: 2`
throws the pinned cap error before any request (0 fetch calls),
and a fast + hanging pair under a bench-local
`overallDeadlineMs: 50` (10,000 ms per-attempt timeout, retries
0) keeps the fast result while the hanging endpoint reports the
pinned deadline error after exactly 1 attempt, aggregate delivered
1 / failed 1 with `deadlineExceeded: true`. The 50 ms value is
bench-local (the fake fetch answers in microseconds, so it still
proves the deadline — not the per-attempt timeout — stops the
call, without adding ~5 minutes of pure waiting to the
3,000-iteration loop); the 100 ms semantics are pinned by the
#630 unit tests and the #649 demo segment. Outside the timed
loop, an invalid `maxEndpoints: 0` is pinned to the exact
configuration error with zero fetch calls, and a cap-equal
2-endpoint batch is pinned to deliver both with
`deadlineExceeded: false`.
The new `deliverSettlementWebhook` loopback header-check row
measures the #567/#576 delivery-header contract as a cost path:
every iteration delivers the fixed signed webhook to a real
loopback server with a 500-then-200 script (retries 1, backoffMs
0) and pins both attempts' `X-Event-Id` and `Idempotency-Key`
equal to the body `eventId` and identical across the retry, with
the signed body and `X-Signature` unchanged. Outside the timed
loop, a forged header value is pinned not to break body
verification (headers are transport hints, not signature-covered)
and a body with a mutated `eventId` is pinned to fail
verification.
The new `deliverSettlementWebhook` jitterMs backoff row
measures the #665 jitter option as a cost path: every timed
pass runs two deliveries over a fake fetch answering 500, 500,
200 (backoffMs 100, retries 2) — the jittered delivery, whose
two backoff waits must land inside [100, 1100] and [200, 1200]
(the exponential bases 100 and 200 plus a uniform
`Math.random() * 1000` spread), and the zero-jitter control,
whose waits must be exactly [100, 200]. The delivery layer
exposes no sleep injection, so the waits are recorded by a
`setTimeout` wrapper installed for each delivery only (the same
technique the #679 demo segment uses): it keeps only timers
created inside `sleepAbortable` and shortens those timers to
0 ms, so the row measures delivery logic, not a wall-clock
backoff, and the wrapper is restored after every delivery.
Outside the timed loop, a stubbed `Math.random` sequence
[0, 0.5] pins the jittered waits to exactly [100, 700] and the
zero-jitter waits to exactly [100, 200], and the stub's restore
is asserted.
The new `deliverSettlementWebhookToMany` fan-out jitterMs row
measures the #665 jitter option crossed with fan-out as a cost
path: every timed pass runs two fan-outs to 4 endpoints — one
flaky endpoint on a 500, 500, 200 script plus three endpoints
answering 200 immediately (backoffMs 100, retries 2) — the
jittered fan-out, whose only two backoff waits (the flaky
endpoint's, the healthy endpoints never sleep) must land inside
[100, 1100] and [200, 1200], and the zero-jitter control, whose
waits must be exactly [100, 200]. Every timed iteration also
pins the aggregate (delivered 4 / failed 0), per-endpoint results
in input order (flaky attempts 3 / status 200, healthy attempts
1 / status 200), per-endpoint fetch call counts (3 / 1 / 1 / 1),
and that each endpoint's copy verifies under its own secret. The
waits are recorded with the same `setTimeout` wrapper as the
single-target jitter row (only timers created inside
`sleepAbortable` count, shortened to 0 ms, wrapper restored after
every fan-out), so the row measures fan-out + jitter logic, not a
wall-clock backoff. Outside the timed loop, a stubbed
`Math.random` sequence [0, 0.5] pins the jittered waits to exactly
[100, 700] and the zero-jitter waits to exactly [100, 200], and
the stub's restore is asserted.
The new `deliverSettlementWebhookToMany` fan-out maxRetryDelayMs row
measures the #716 combination as a cost path: every timed pass runs
one fan-out to 4 endpoints under a call-level `maxRetryDelayMs` of
50 — one endpoint answering 429 with a one-year
`Retry-After: 31536000` hint on its first attempt and 200 on the
retry, plus three endpoints answering 200 immediately — pinning the
aggregate (delivered 4 / failed 0), per-endpoint results in input
order (hinted attempts 2 / status 200, healthy attempts 1 / status
200), per-endpoint fetch call counts (2 / 1 / 1 / 1), and exactly
one recorded backoff wait equal to the 50 ms cap. The wait is
recorded with the same `setTimeout` wrapper as the jitter rows
(only timers created inside `sleepAbortable` count, shortened to
0 ms, wrapper restored after every fan-out), so the row measures
fan-out + clamp logic, not a wall-clock backoff.
The new `dispatchArbitration` rolePolicy row measures the #719 combination as a cost path: every timed iteration rebuilds a DISPUTED escrow via `Escrow.fromHistory` from its fixed 2-entry prefix with `ARBITRATE_RELEASE` allowlisted to moderator installed through the `fromHistory` opts (a bare history carries no policy, so the opts are the only source) plus a threshold-reached 5/9 quorum, then pins a contributor arbitration dispatch rejected with the exact actor-not-authorized error leaving state, history, and quorum count untouched, and a moderator arbitration dispatch advancing to RELEASED with one pinned entry and an intact hash chain. Outside the timed loop, a below-threshold quorum with an unauthorized actor is pinned to the quorum error, never the policy error, proving the quorum gate runs first.
The new `verifySettlementWebhook` x `SettlementEventDedupe` receiver-flow row measures the #725 test row as a cost path: one measured op is three deliveries against a dedicated dedupe under a fixed injected clock at capacity 100,000 — a first sighting that verifies and records as new, a redelivery that verifies again but reports duplicate, and a tampered body that fails verification and never reaches the dedupe step, proven by the tampered delivery's claimed id still recording as new afterwards. The verify step reuses the fixed signed webhook and its signature; the dedupe step uses per-iteration synthetic ids standing in for `payload.eventId`, because the fixed body's own id can only be first-seen once.
The new `deliverSettlementWebhookToMany` fan-out x `SettlementEventDedupe` receiver-flow row measures the #741 test row as a cost path and is the escrow-side peer of the dataquest #744 row: one measured op is two fan-outs of the same fresh eventId to the 4 fixed endpoints through a fake global fetch (immediate 200, no network) — the first fan-out delivers 4 / fails 0 with every endpoint's copy verifying under its own secret and recording as a first sighting in that endpoint's own dedupe, and the redelivery delivers 4 / fails 0 again, verifies again, and reports duplicate on all four dedupes. One measured op records exactly one id per dedupe, and warmup + timed calls total 3,200 ops, so 3,200 live entries per dedupe stay far under the 100,000 cap under a fixed injected clock and nothing expires or is evicted in the timed loop. Outside the timed loop, the fixture eventId's first-sighting / redelivery shapes are pinned once.
The new `actOnStaleEscrows` x `subscribe` row measures the #735 test row as a cost path: one measured op is one batch action over fresh rebuilds of the same 100-escrow watchdog batch, with one collecting listener subscribed to every escrow — 70 stale escrows EXPIRE and exactly 70 notifications arrive, each carrying the appended EXPIRE entry field for field against that escrow's history tail and the executor's report entry. Outside the timed loop, a notify-only action is pinned to zero notifications with all 70 stale escrows still acted, and an unsubscribe-before-the-executor run is pinned to zero notifications with all 70 still expiring.
The new `expireOverdueEscrows` x `subscribe` row measures the #739 test row as a cost path: one measured op is one batch execution over fresh rebuilds of the same 100-escrow watchdog batch, with one collecting listener subscribed to every escrow — 40 overdue escrows EXPIRE and exactly 40 notifications arrive, each carrying the appended EXPIRE entry field for field against that escrow's history tail and the executor's report entry. Outside the timed loop, an unexpirable DISPUTED overdue escrow is pinned to zero notifications with the batch still expiring the rest, and an unsubscribe-before-the-executor run is pinned to zero notifications with all 40 still expiring.
The new `deliverSettlementWebhookToMany` fan-out x secrets-rotation verify x `SettlementEventDedupe` receiver-flow row measures the #765 combination as a cost path: one measured op is two fan-outs of the same fresh eventId to the 4 fixed rotation endpoints through a fake global fetch (immediate 200, no network) plus one tampered-copy probe per endpoint — the first fan-out delivers 4 / fails 0 with every endpoint's copy verifying under its own [new, old] candidate list (signed under the old secret, so one failed HMAC trial before the match) and recording as a first sighting in that endpoint's own dedupe, the redelivery delivers 4 / fails 0 again, verifies again, and reports duplicate on all four dedupes, and each tampered copy (that endpoint's fresh eventId swapped for a second id in the body, signature untouched) fails verification and records nothing, proven by each tampered id still recording as new afterwards. One measured op records exactly two ids per dedupe, so warmup + timed calls total 3,200 ops and 6,400 live entries per dedupe stay far under the 100,000 cap under a fixed injected clock.
The new `deliverSettlementWebhookToMany` fan-out limits x `SettlementEventDedupe` receiver-flow row measures the #758 test row as a cost path: one measured op is an over-cap batch plus two fan-outs of the same fresh eventId to the 4 fixed endpoints through a fake global fetch (immediate 200, no network) — the 4-endpoint batch under `maxEndpoints: 3` throws the pinned cap error before any request (0 fetch calls) and records nothing, proven by the in-limit first fan-out recording as a first sighting on all four dedupes, and the redelivery then reports duplicate on all four dedupes. One measured op records exactly one id per dedupe, so warmup + timed calls total 3,200 ops and 3,200 live entries per dedupe stay far under the 100,000 cap under a fixed injected clock. Outside the timed loop, the fixture eventId's cap / first-sighting / redelivery shapes are pinned once, and an invalid `maxEndpoints: 0` is pinned to its exact configuration error with zero fetch calls.
The new `buildSettlementReports` x top-up row measures the #789 combination as a cost path: one measured op builds a 2-report batch — a topped-up released escrow (FUND 10000 + 630, 5 entries) plus a single-FUND released control (FUND 5000, 4 entries) — and summarizes the two results for the balanced check, pinning the top-up report's deposit at 10630 (the FUND sum, not the first FUND), outcome released, and balanced, the control report's deposit at 5000 and balanced, and the summary at totalDeposit / totalInflow / totalOutflow 15630 with balanced true.
The new day-end pipeline row measures the #809 combination as a cost path: one measured op runs the whole reconciliation job — building the fixed 4-input batch (released / refunded / released / per-item error), building its 3 signed webhooks (bench-batch-event-1..3, error forwarded, no eventId consumed), then fanning each successful report out to the 4 fixed endpoints (3 settlements x 4 endpoints = 12 first-attempt deliveries through a fake fetch answering 200 immediately) — pinning each fan-out at delivered 4 / failed 0 with results in endpoint order (attempts 1, status 200), exactly 12 fetch calls, each endpoint's 3 bodies in batch order byte-identical to the built webhook payloads, and no call carrying the batch's error escrow, with every endpoint's copy pinned once outside the timed loop to verify under its own secret and no other's.
The new `escrowsByState` / `escrowsByActor` rows measure the #892
combination as a cost path: one measured op screens one fixed mixed
batch of 60 escrows (12 FUNDED by alice with a bob top-up, 10 FUNDED
by bob, 8 MILESTONE_SUBMITTED funded by carol with an alice milestone,
8 VERIFIED, 6 RELEASED, 6 DISPUTED, 5 CREATED with no history, 5
EXPIRED funded by alice with an actor-less EXPIRE) and pins the
hand-counted hit lists on every iteration — 22 FUNDED ids for the
state filter, 39 alice ids for the actor filter (an escrow with two
alice entries still matches once, actor-less entries match nobody).
Outside the timed loop, the fail-fast shapes are pinned: an unknown
state and an empty or non-string actor each throw their exact error.
The new `escrowsByEvent` row measures the #932 addition as a cost
path: one measured op screens the same fixed batch of 60 escrows for
the DISPUTE event — the watchdog's "was it ever disputed" listing —
and pins the hand-counted hit list of 6 ids (all of the DISPUTED
group, in batch order) on every iteration. Outside the timed loop,
the other two event slices are pinned: FUND at 55 ids (every escrow
with a history entry, the topped-up group matching once despite its
two FUND entries) and EXPIRE at 5 ids (the actor-less EXPIRE entry
still counts, because the event lens reads entries, not actors),
and the fail-fast shapes are pinned: an unknown event and a state
name passed as an event (DISPUTED) each throw their exact error.
The new `escrowsByFilters` row measures the #991 combination as a
cost path: one measured op screens the same fixed batch of 60
escrows for { state: "DISPUTED", actor: "carol", event: "DISPUTE" }
— the patrol query "escrows carol disputed that are currently
DISPUTED", the three-axis intersection in one pass instead of
chaining three single-axis filters — and pins the hand-counted hit
list of 6 ids (all of the DISPUTED group, in batch order) on every
iteration. Outside the timed loop, the backlog's literal combo is
pinned to its honest answer: { state: "FUNDED", actor: "bob",
event: "DISPUTE" } returns [], because a DISPUTE always moves an
escrow out of FUNDED, so that slice is empty by construction.
The new `escrowsBySettlementRef` row measures the #1159 addition
as a cost path: one measured op screens the same fixed batch of 60
escrows for the shared settlementRef — the reconciliation screen's
"which escrows did this bank transfer settle" — and pins the
hand-counted hit list of 6 ids (all of the RELEASED group, whose
RELEASE entries all carry the shared ref, in batch order) on every
iteration. Outside the timed loop, a missing ref returning [], the
case-sensitive miss (lowercase ref matches nothing), and the
empty-ref fail-fast are pinned.
The new `settlementAging` row measures the #992 combination as a
cost path: one measured op buckets one fixed mixed batch of 10
escrows at the fixed 2026-03-09T09:00:00.000Z now (the same `now`
the CLI demo pins) — 3 under 7 days, 3 in 7–30 days, 2 over 30
days, 2 never funded — including the pinned 7-day and 30-day
bucket endpoints and the 6-day / 29-day just-inside cases, and
pins the hand-counted bucket contents (ids and ageDays, in batch
order) on every iteration, at fixture build time as well.
The new `escrowsApproachingDeadline` row measures the #902
combination as a cost path: one measured op screens one fixed mixed
batch of 14 escrows (deadlines in-window, exactly at the inclusive
upper edge, 1 ms past it, beyond the window, overdue, due exactly
now, and absent; terminal RELEASED / EXPIRED / REFUNDED escrows with
in-window deadlines; non-terminal DISPUTED / MILESTONE_SUBMITTED /
VERIFIED / CREATED members) over a fixed 7-day window from
2026-06-01T00:00:00.000Z and pins the hand-counted hit list — 6 ids
in batch order — on every iteration. Outside the timed loop, the
fail-fast shapes are pinned: an invalid window (negative, NaN,
infinite, non-number) and an invalid `now` each throw their exact
error, a terminal-only batch returns [], and a zero window returns [].
The new `nextEscrowDeadline` row measures the #930 combination as a
cost path: one measured op screens one fixed mixed batch of 10 escrows
(future deadlines, a tie for the earliest, an overdue deadline, one
due exactly now, and an absent deadline; terminal RELEASED / EXPIRED
escrows carrying earlier deadlines; a non-terminal DISPUTED member)
from 2026-06-01T00:00:00.000Z and pins the hand-counted winner —
BENCH-NEXT-02 at 2026-06-03T00:00:00.000Z — on every iteration.
Outside the timed loop, the fail-fast shape is pinned: an invalid
`now` throws its exact error, and the empty batch and an
all-excluded batch each return undefined.
The new `unreconciledSettlements` row measures the #1116 combination
as a cost path: one measured op screens one fixed mixed batch of 10
escrows (2 RELEASED with a settlementRef, 2 RELEASED without one, 1
arbitration-released, 1 arbitration-refunded, 1 EXPIRED, and 3 in
progress — FUNDED, VERIFIED, DISPUTED) and pins the hand-counted hit
list — 3 ids in batch order — on every iteration, at fixture build
time as well. Outside the timed loop, the empty batch returning [] is
pinned.
The new `stateAt` row measures the #1134 time-travel read as a cost
path: one measured op asks one fixed escrow carrying a 64-entry
hash-chained history (the golden 10,630 funded once, then 60 top-ups
of 1, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE) what state it
was in at BASE + 31.5s — between the 32nd and 33rd FUND entries —
and pins the hand-counted FUNDED answer on every iteration, plus
that the pure read leaves the escrow RELEASED with its 64 entries
untouched. Outside the timed loop, the before-first-entry answer
(CREATED), the after-last-entry answer (RELEASED), and both inclusive
boundaries (exactly on the first entry: FUNDED; exactly on the last:
RELEASED) are pinned.
The new `stateAtFromHistory` row measures the #1164 bare-log
time-travel read as a cost path: one measured op asks the same fixed
64-entry hash-chained history — the golden 10,630 funded once, then
60 top-ups of 1, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE, as
detached plain copies — what state it was in at BASE + 31.5s, and
pins the hand-counted FUNDED answer on every iteration, plus that
the pure read leaves the 64-entry log untouched. Unlike the instance
read, the bare-log query re-validates the whole log
(`parseEscrowHistory` hash-chain check) on every call, so it runs
about 17x slower than the `stateAt` row in the same run. Outside the timed loop, the before-first-entry answer
(CREATED), the after-last-entry answer (RELEASED), and both inclusive
boundaries are pinned, and a note-tampered copy is pinned to throw
the hash-chain error while the intact log still answers afterwards.
The new `formatMinorUnits x parseMinorUnits round-trip` row measures the #1165 minor-unit display/parse path as a cost path: one measured op formats a fixed 12-vector corpus of integer cents (zero, a single cent, the sub-yuan and one-yuan boundaries, the golden 10,630 and 1,063,000, their negatives, a large 1,234,567,890,123, and Number.MAX_SAFE_INTEGER) to its hand-pinned two-decimal strings and parses each back, pinning the exact string and the exact round-trip integer on every iteration. The two directions share one row because the settlement path always pays both — format for the statement, parse back for the import. Outside the timed loop, a fractional format input is pinned to throw the exact integer error, and over-precision, separator, scientific-notation, and empty parse inputs are pinned to throw the strict-decimal error, as is an amount past the safe-integer range, which must overflow loudly instead of returning a rounded-off integer.
The new `quorum signed-snapshot round-trip` row measures the #1137
envelope as a cost path: one measured op seals the fixed 9-signer /
threshold-5 quorum carrying 7 recorded approvals (dao-1..dao-7, one
second apart on a stepped fixed clock) into its HMAC-signed envelope
and restores it from the JSON round-tripped persisted form, pinning
the envelope shape (v 1, 64-hex MAC, no expiry) and the restored
approvals (7, dao-1..dao-7 in record order, threshold reached, audit
log of 7) on every iteration. Outside the timed loop, a tampered
envelope (one approval rewritten under the original MAC) and a wrong
secret are pinned to throw the MAC-mismatch error, and the
envelope's snapshot is pinned byte-identical to the unsigned
snapshot.
The new `approvalStatement` row measures the #1166 quorum
approval-statement construction as a cost path: one measured op
constructs the canonical statement bytes for each of the 5
approvers of the fixed 9-signer / threshold-5 quorum (dao-1..dao-5,
the same signers the quorum approval rows approve to the
threshold) and pins every statement byte for byte against its
hand-written `escrow-quorum:approve:<signerId>` expectation,
pinning on every iteration that the same signer constructed twice
yields byte-identical output and that no two signers share a
statement — the signer id is bound into the bytes, so a signature
for dao-1 can never verify as dao-2's. The five pinned
expectations are checked once at fixture build, outside the timed
loop.
The new `truncateOutboxError` row measures the #1167 outbox
error-truncation guard as a cost path: one measured op truncates a
fixed 3-case corpus — a short error, one exactly at the
1,024-character cap, and a 10 KB error — and pins every result byte
for byte: the short and at-cap errors pass through unchanged with
no marker, and the 10 KB error truncates to exactly 1,024
characters, keeping its first 1,012 characters and ending with the
`…[truncated]` marker. Outside the timed loop, the empty error
passing through and an error one character over the cap truncating
to exactly the cap with the marker are pinned.
The new `verifySettlementWebhook` requireEventId row measures the #1182 opt-in gate as a cost path: one measured op verifies the fixed signed webhook under `{ secrets: [secret], requireEventId: true }` — the signature is checked first and the payload's `eventId` is read only after a match — and pins `true` on every iteration. Outside the timed loop, a signed payload built the same way but with `eventId` stripped before signing is pinned to `false` under the gate and to `true` without the option, pinning the legacy signature-only behavior unchanged.
The new `verifySettlementWebhookStrict` row measures the #1432 recommended receiver path as a cost path: one measured op verifies the fixed signed webhook under `{ secrets: [secret], now }` — only `secrets` and `now` are passed, so the three strict defaults resolve on every call (5-minute `maxAgeMs`, 60-second `maxFutureSkewMs`, `requireEventId: true`) — the signature is checked first, then the age gate, the future-skew gate, and the event-id gate, and pins `true` on every iteration. Outside the timed loop, the same signed body 1 ms past the 5-minute window is pinned to `false` while the signature itself still verifies under the legacy verifier (only the strict age gate rejects it), the exact 5-minute boundary still verifies (inclusive), and the keyless twin from the requireEventId fixture is pinned to `false` (fail-closed: a verified signature with no dedupe key is refused).
The new `diffQuorumSnapshots` row measures the #1186 quorum-snapshot comparison as a cost path: one measured op diffs two snapshots of the fixed 9-signer / threshold-5 quorum carrying 7 recorded approvals — the after snapshot moves the threshold to 6 and swaps dao-9 for dao-10 while the approvals sit at the same fixed timestamps in both — and pins exactly the two charter keys (`thresholdChanged` 5 -> 6, `signersChanged`) with `approvalsChanged: false` on every iteration. Outside the timed loop, an identical pair is pinned to report exactly `{ approvalsChanged: false }`, the always-present master switch.
The new `SettlementEventDedupe.has` row measures the #1176 read-only
probe as a cost path: one measured op probes exactly one of the three
states in rotation — a live hit, an unseen id, and the first id read
at exactly one TTL after its first sighting (expired, reached through
the explicit-`now` argument, never by moving the store's clock) — over
a fixed capacity-3 dedupe with 2 pre-recorded ids under a fixed
injected clock (60-second TTL), and pins the verdict on every
iteration. Outside the timed loop, the three probe states are pinned
once, the stats snapshot is pinned identical before and after probing,
and a scratch dedupe pins that a probed unseen id still records as a
first sighting and a probed seen id still reports a duplicate.
The new `approveSigned` row measures the #1200 quorum signed
approval as a cost path: one measured op builds a fresh 5-of-5
quorum (dao-1..dao-5, Ed25519 public keys registered for all five)
and collects all five pre-signed votes to the threshold, calling
`hasQuorum()` after each vote, and pins the count of 5, the
approvals in vote order, and every audit-log entry marked
`verified: true` on every iteration. The key pairs are generated
once, outside the timed loop, and each signer's canonical statement
is pre-signed once with its own key, so the timed region pays only
the Ed25519 verification + counting cost every arbitration vote
pays. Outside the timed loop, a signature made with the wrong
signer's key is pinned to throw the exact verification error and
record nothing.
The new `history getter` row measures the #1238 defensive-copy read
cost as a cost path: one measured op is a single `get history()`
call on the fixed 64-entry RELEASED escrow the `stateAt` row
measures (BENCH-STATEAT-001: FUND of the golden 10,630, 60 top-ups
of 1, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE), and pins
exactly 64 entries, seq 1..64, a frozen array of frozen entries,
content byte-identical to the fixture baseline, and consecutive
calls never sharing entry references, on every iteration. Outside
the timed loop, a push, a splice, and an entry-field write on the
returned snapshot are pinned to throw, a detached copy mutated
off-timer leaves the internal history untouched, and the escrow's
own hash chain still verifies — the same assertions the
historyFreeze unit tests pin.
The new `dispatchArbitration` requireVerifiedApprovals row measures the #1540 verified-only arbitration gate as a cost path: every timed iteration rebuilds a DISPUTED escrow via `Escrow.fromHistory` from its fixed 2-entry prefix plus a mixed 5/9 quorum — dao-1..dao-5 voting with pre-signed Ed25519 votes, dao-6..dao-7 voting with plain `approve()` claims, so the plain count reads 7/5 while the verified count reads exactly 5/5 — then pins the mixed shape before the gate and the dispatch outcome (REFUNDED, exactly one appended ARBITRATE_REFUND entry, the note listing only the verified signers). Outside the timed loop, a verified-short twin (4 verified, plain still 6/5) is pinned to the exact `arbitration requires quorum: 4/5 verified approvals` error with the escrow untouched, and the same twin is pinned to pass the plain gate, proving the refusal came from the verified gate. The row is far slower than the plain arbitration row (13,424 ops/sec on the same run) because each iteration rebuilds the mixed quorum with five Ed25519 verifications — the `approveSigned` row measured 714.6 ops/sec on the same run, so the gate itself costs little beyond the signatures the verified votes require.
The new `replay` row measures the #1631 standalone event-sourced reader as a cost path — the escrow-side peer of the dataquest `replay` row: every timed iteration replays the fixed 8-entry staged-funding history (5 FUND dispatches summing to the golden 10,630, then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE) and pins the RELEASED final state. Outside the timed loop, the empty log is pinned to CREATED, the 7-entry VERIFIED prefix to VERIFIED, and a detached tampered copy (second FUND amount altered from 300 to 301) to the hash-chain error. The row runs faster than the `Escrow.fromHistory` row (6,226 ops/sec vs 3,855 ops/sec on the same run) because `replay` only returns the final state instead of rebuilding a live escrow — the same full validation and chain re-verification, minus the rebuild.
The new `deliverSettlementWebhook (injected sleep)` row measures the #1632 single-target delivery through the injected `fetchImpl` / `sleepImpl` options as a cost path — the same fixed settled report's signed webhook delivered alone to the same fixed endpoint as the plain single-target row, but through the #1625 injection points instead of the global `fetch` and the default `setTimeout` sleep: the fake fetch records the call and answers 200 immediately, the injected sleep is a no-op that records every wait it is asked for. Every timed iteration pins the delivery result (`{ status: 200, attempts: 1 }`), exactly one captured call to the pinned URL, the captured body byte-identical to the signed body, the captured `X-Signature` equal to the `buildSettlementWebhook` product's signature and verifiable over the captured body under the bench secret, and the injected sleep never asked to wait. Outside the timed loop, a persistent-500 script (backoffMs 0, retries 2) is pinned to throw the exact exhaustion message after exactly 3 captured calls, with the injected sleep asked for exactly the two backoff waits (0 ms each) — proving the retry path really went through the injected sleep instead of the default timer. The row runs slower than the plain single-target row (38,956 ops/sec vs 75,059 ops/sec on the same run) because the per-iteration check verifies the signature instead of only comparing it byte-for-byte — the same delivery-plus-verify shape the Ed25519 single-target row already measures.
The new `isSettlementComplete` row measures the #1640 settlement-complete predicate as a cost path — the escrow-side peer of the dataquest `isSettlementComplete` row: every timed iteration calls the predicate once per fixed escrow — a RELEASED escrow (the golden 10,630 funded, milestone submitted, verified, released), a REFUNDED escrow (the same funding, milestone submitted, verification failed, arbitrated refund), and a FUNDED escrow (the golden 10,630 funded, never settled) — and pins all three verdicts (true, true, false). Outside the timed loop, a hand-restored RELEASED escrow whose FUND entry carries no amount is pinned to throw the named `settlement requires a FUND amount …` error, and a DISPUTED escrow (funded, then disputed — non-terminal) is pinned to read false. The row runs slower than the `lockedBalanceFromHistory` row (240,447 ops/sec vs 710,151 ops/sec on the same run) because each iteration runs the predicate three times — once per escrow — and each call pays the history getter's defensive copy plus the locked-balance scan.
The new `toMinorUnits` and `fromMinorUnits` rows measure the #1642 guarded conversion pair as cost paths — the escrow-side peers of the dataquest `toMinorUnits` / `fromMinorUnits` row, split into one row per direction because the item asks for one conversion per measured op: each row rotates through the same fixed 12-vector corpus the #1165 display/parse row formats, read in major units (zero, a single cent, the sub-yuan and one-yuan boundaries, the golden 10,630, their negatives, a large 12,345,678,901.23, and the safe-range boundary 90,071,992,547,409.91, whose literal collapses to the double 90,071,992,547,409.9 for a count of 9,007,199,254,740,990) and pins each result against its hand-computed expectation on every iteration. Outside the timed loop, the 0.333 rounding probe (33, never truncate) and the 33 → 0.33 round-trip are pinned, a non-finite input and an amount past the safe-integer range are pinned to the exact overflow errors, and a fractional minor-unit input is pinned to the exact integer error. The to-direction runs ~6× slower than the from-direction (1,192,210 ops/sec vs 7,093,792 ops/sec on the same run) — the expected shape, since the to-direction pays the exact BigInt decimal path (String plus regex plus integer arithmetic) while the from-direction is a single division; the two rows are single-conversion rows, unlike the #1165 round-trip row, which pays 24 conversions per op (143,554 ops/sec on the same run).
The new `settlementPosition` row measures the #1644 structured single-instance settlement-position reader as a cost path — the escrow-side peer of the dataquest `remainingOwed` row: every timed iteration calls the reader once per fixed escrow — a FUNDED escrow (the golden 10,630 funded, never settled), a FUNDED escrow after one PARTIAL_RELEASE tranche of 4,000, and a RELEASED escrow (the golden 10,630 funded, milestone submitted, verified, released) — and pins all three numbers per escrow, both against the hand-pinned triple and against the three history-level helpers item by item. The RELEASED triple pins the reader's honest limit: the terminal leg is not a tranche, so `locked` reads 0 while `released` stays 0 and the triple does not add up after settlement. The row runs ~3× slower than the `isSettlementComplete` row (57,433 ops/sec vs 170,830 ops/sec on the same run) because each iteration calls the reader three times — once per escrow — and each call pays the history getter's defensive copy plus three full history scans (funded, released, locked), where the predicate pays one locked-balance scan per escrow.
The new `settlementReportsToNdjson` and `settlementReportsFromNdjson` rows measure the #1623 batch settlement-report NDJSON transport as cost paths — the escrow-side peers of the dataquest NDJSON rows: each row moves one fixed 5-result mixed batch (released / refunded / partially-released with 9,630 remaining / expired, each on the golden 10,630 deposit, plus one per-entry error for a still-FUNDED escrow) — the export row pins the emitted text byte-identical to the module-load fixture on every iteration, the import row pins every result's id, outcome, deposit, balance flag, the partial remainder, and the error text against hand-written expectations. Outside the timed loops, export -> import -> export is pinned byte-stable. On the 2026-12-10 run the export row measured 12,481 ops/sec and the import row 27,886 ops/sec.
The new `totalDeposited` and `totalLocked` rows measure the batch totals over one fixed mixed batch of five escrows (funded / partially-released after a 4,000 tranche / released / refunded, each on the golden 10,630, plus one never-funded escrow contributing 0): every timed iteration pins the hand-computed total — deposited 42,520 (4 x 10,630, terminal escrows included), locked 17,260 (10,630 + 6,630, terminal escrows contributing 0). Outside the timed loops, the empty batch is pinned to 0 for both and a duplicated escrow id is pinned to throw before any figure is summed. On the 2026-12-11 run `totalDeposited` measured 88,244 ops/sec and `totalLocked` 131,411 ops/sec.
The new `verifySettlementWebhookStrict (future-skew guard, payload 30s ahead)` row measures the strict receiver path with the future-skew gate as the binding one: the injected clock is pinned 30 seconds before the fixed payload's `at`, so the payload sits 30 seconds in the future — inside the strict default `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` (60 seconds) guard — and only `secrets` and `now` are passed, so all three strict defaults resolve on every call and every timed iteration pins `true`. Outside the timed loop, a clock 1 ms before the 60-second boundary is pinned to `false` while the signature itself still verifies under the legacy verifier (only the strict future-skew gate rejects it), and a clock exactly at the boundary still verifies (inclusive); the guard window is read off the library default constant, not re-pinned in the bench. On the 2026-12-11 run the row measured 74,310 ops/sec (13.46 µs/op), next to 76,402 ops/sec for the age-side strict row on the same run — the same three-gate cost, clocked from the other side of the payload timestamp.
The new `Escrow constructor (256-char id at MAX_ESCROW_ID_LENGTH cap)` and `dispatch FUND (256-char idempotencyKey at MAX_IDEMPOTENCY_KEY_LENGTH cap)` rows measure the two 256-character caller-identifier caps as cost paths, each with a legal value sitting exactly on the cap: the constructor row builds a fresh escrow with a 256-character id on every iteration and pins the id verbatim, the CREATED state, and the empty history; the dispatch row funds the golden 10,630 at the fixed base instant with a 256-character `idempotencyKey` on a fresh escrow on every iteration and pins the FUNDED state, the single history entry, and the key recorded verbatim in the snapshot's `idempotencyKeys`. Boundary sizes are hand-pinned literals (256 accepted, 257 rejected) and the exported constants are pinned to 256 outside the timed loops, so a drift in either cap fails the bench instead of silently moving the fixture; also outside the timed loops, a 257-character id is pinned to the exact `invalid escrow: id must be at most 256 characters, got 257` rejection and a 257-character key to the exact `invalid dispatch options: idempotencyKey must be at most 256 characters, got 257` rejection, with the rejected key leaving the escrow untouched and unconsumed. On the 2026-12-12 run the constructor row measured 1,497,674 ops/sec (0.67 µs/op) — construction is just the up-front length check plus option defaults, no hashing — and the dispatch row 108,414 ops/sec (9.22 µs/op), next to 27,958 ops/sec for the three-dispatch idempotencyKey hit/miss row on the same run.

The new `dispatch FUND (32768-char note at MAX_NOTE_LENGTH cap)` and `buildSettlementWebhook (256-char eventId at MAX_EVENT_ID_LENGTH cap)` rows measure the dispatch-note and webhook-eventId length caps as cost paths, each with a legal value sitting exactly on the cap: the note row funds the golden 10,630 at the fixed base instant with a 32,768-character note on a fresh escrow on every iteration and pins the FUNDED state, the single history entry, the note recorded verbatim, and the entry hash (the at-cap note is hashed into the audit chain, so that hashing cost is inside the timed region); the eventId row builds the settlement webhook for the fixed report with a 256-character `eventId` on every iteration and pins the payload's event, eventId, escrowId, outcome, deposit, and timestamp plus the deterministic HMAC signature. Boundary sizes are hand-pinned literals (32,768 / 256 accepted, 32,769 / 257 rejected) and the exported `MAX_NOTE_LENGTH` / `MAX_EVENT_ID_LENGTH` constants are pinned to 32,768 / 256 outside the timed loops, so a drift in either cap fails the bench instead of silently moving the fixture; also outside the timed loops, the at-cap webhook signature is pinned to verify under the legacy verifier, a 32,769-character note is pinned to the exact `invalid dispatch: note must be at most 32768 characters, got 32769` rejection leaving the escrow untouched (the at-cap note then succeeds on the same escrow), and a 257-character eventId is pinned to the exact `cannot build settlement webhook: 'eventId' must be at most 256 characters, got 257 for BENCH-001` rejection. On the 2026-12-12 run the note row measured 7,458 ops/sec (134.08 µs/op) — about 5× slower than the 39,704 ops/sec 256-character idempotencyKey dispatch row on the same run, the expected shape since the 32,768-character note is hashed into the audit chain on every dispatch — and the eventId row 47,475 ops/sec (21.06 µs/op), next to 50,792 ops/sec for the plain `buildSettlementWebhook` row on the same run.
The new `dispatch VERIFY_PASS (32768-char evidence at MAX_EVIDENCE_LENGTH cap)` and `dispatch FUND (256-char actor at MAX_ACTOR_LENGTH cap)` rows measure the VERIFY_PASS evidence and dispatch-actor length caps as cost paths, each with a legal value sitting exactly on the cap: the evidence row rebuilds a submitted escrow (FUND of the golden 10,630 at the fixed base instant, SUBMIT_MILESTONE at BASE + 1s) and dispatches VERIFY_PASS at BASE + 2s with a 32,768-character evidence reference on every iteration, pinning the VERIFIED state, the three-entry history, the evidence recorded verbatim on the VERIFY_PASS entry, and the entry hash (the at-cap evidence is hashed into the audit chain, so that hashing cost is inside the timed region); the actor row funds the golden 10,630 at the fixed base instant with a 256-character `actor` on a fresh escrow on every iteration and pins the FUNDED state, the single history entry, the actor recorded verbatim, and the entry hash. Boundary sizes are hand-pinned literals (32,768 / 256 accepted, 32,769 / 257 rejected) and the exported `MAX_EVIDENCE_LENGTH` / `MAX_ACTOR_LENGTH` constants are pinned to 32,768 / 256 outside the timed loops, so a drift in either cap fails the bench instead of silently moving the fixture; also outside the timed loops, a 32,769-character evidence is pinned to the exact `invalid dispatch: evidence must be at most 32768 characters, got 32769` rejection leaving the submitted escrow's state and history byte-identical (the at-cap evidence then passes on the same escrow), and a 257-character actor is pinned to the exact `invalid dispatch options: actor must be at most 256 characters, got 257` rejection leaving the escrow untouched (the at-cap actor then succeeds on the same escrow). With these two rows every `MAX_*` input cap in the library has a throughput row. On the 2026-12-12 run the evidence row measured 2,526 ops/sec (395.85 µs/op) — slower than the 3,400 ops/sec 32,768-character note row on the same run, the expected shape since the evidence row pays three dispatches (the FUND and SUBMIT_MILESTONE rebuild plus the VERIFY_PASS) and hashes the 32,768-character evidence into the audit chain — and the actor row 30,293 ops/sec (33.01 µs/op), next to 32,283 ops/sec for the 256-character idempotencyKey dispatch row on the same run: the same single-FUND shape carrying a 256-character audit field into the hash chain.
The new `parseEscrowHistory (256-char settlementRef at MAX_SETTLEMENT_REF_LENGTH cap)` row measures the shared settlementRef/refundRef length cap as a history-parsing cost path — the one `MAX_*` cap the two rows above missed, because its guard sits in history parsing (the same bar the parser applies to untrusted logs) rather than only in dispatch: every timed iteration parses a fixed 4-entry RELEASED history (FUND of the golden 10,630 at the fixed base instant, SUBMIT_MILESTONE at BASE + 1s, VERIFY_PASS at BASE + 2s, RELEASE at BASE + 3s) whose RELEASE entry carries a 256-character settlementRef, starting from the serialized JSON text and pinning the parsed entries entry-for-entry (canonical NDJSON form identical, the at-cap ref verbatim on the RELEASE entry, and the entry hash — the ref is hashed into the audit chain, so the chain re-verification over it is inside the timed region). Boundary sizes are hand-pinned literals (256 accepted, 257 rejected) and the exported `MAX_SETTLEMENT_REF_LENGTH` constant is pinned to 256 outside the timed loop, so a drift in the cap fails the bench instead of silently moving the fixture; also outside the timed loop, a 257-character settlementRef is pinned to the exact `invalid snapshot: history[3]: settlementRef must be at most 256 characters, got 257` parse rejection, and a fixed 3-entry REFUNDED history carrying a 256-character refundRef is pinned to parse accepted while its 257-character twin is pinned to the exact `invalid snapshot: history[2]: refundRef must be at most 256 characters, got 257` rejection — the same shared cap on both external references. On the 2026-12-12 run the row measured 3,018 ops/sec (331.29 µs/op), next to 7,359 ops/sec for the plain `parseEscrowHistory (4 entries, JSON text)` row on the same run: the same 4-entry parse-from-text shape with full chain re-verification, with the at-cap row additionally carrying the 256-character ref through the parse, the canonical-NDJSON self-check, and the chain hash on every iteration.
The new `summarizeSettlementReports (UNSPECIFIED fallback, mixed batch 4)` row measures the per-currency fallback path of the batch summary — the plain `summarizeSettlementReports (batch 4 results)` row summarizes 3 currency-less reports plus an error entry but never asserts the `byCurrency` breakdown, so the grouping of currency-less reports under `UNSPECIFIED_SETTLEMENT_CURRENCY` (`"UNSPECIFIED"`) had no throughput row: every timed iteration re-summarizes a fixed mixed batch of 4 pre-built reports (released and refunded reports built with no currency, a released USD report on the golden 10,630, and a released EUR report on a 5,000 single-FUND deposit) and pins the fallback bucket (2 reports, 21,260 deposit/inflow/outflow, 0 remaining), the USD bucket (1 report, 10,630), the EUR bucket (1 report, 5,000), the exact bucket key set, the top-level totals (36,890), the party ledgers, and the three buckets summing back to the top-level totals, so a currency-less report leaking into a real currency's bucket fails the bench instead of silently moving money. The exported fallback constant is pinned to the hand-written `"UNSPECIFIED"` literal outside the timed loop, as are the fixture reports' own currency fields (absent on the two fallback reports, `"USD"` and `"EUR"` on the others), an all-unspecified batch pinned to a single UNSPECIFIED bucket (2 reports, 21,260), and the plain batch's 3 reports + 1 error pinned to the same single bucket at 31,890 with the error entry counted as an error but in no currency bucket. On the 2026-12-13 run the row measured 19,210 ops/sec (52.06 µs/op), next to 76,839 ops/sec for the plain batch-summary row on the same run: the mixed row summarizes 4 successful reports (the plain row's fourth entry is an error entry, which skips shape-checking and summing) and its per-iteration self-check additionally asserts the three currency buckets and their key set.
One real run on 2026-12-04:

| path | throughput |
|------|------------|
| dispatch (full lifecycle, 4 dispatches) | ~28,484 ops/sec (35.11 µs/op) |
| benchTransition (single step, snapshot restore) | ~47,975 ops/sec (20.84 µs/op) |
| verifyHistoryChain (4 entries) | ~67,747 ops/sec (14.76 µs/op) |
| verifyHistoryChain auditKey (4 entries, keyed) | ~28,440 ops/sec (35.16 µs/op) |
| Escrow.fromHistory (4 entries) | ~11,127 ops/sec (89.87 µs/op) |
| replay (8-entry history) | ~6,226 ops/sec (160.63 µs/op) |
| settleRelease (4 fixed inputs) | ~1,015,616 ops/sec (0.98 µs/op) |
| settleRefund (4 fixed inputs) | ~1,288,071 ops/sec (0.78 µs/op) |
| settleRefundCents (4 fixed inputs, integer cents) | ~1,274,609 ops/sec (0.78 µs/op) |
| settleReleaseCents (4 fixed inputs, integer cents) | ~522,943 ops/sec (1.91 µs/op) |
| settlePartialRelease (4 fixed inputs, 2 tranches) | ~572,130 ops/sec (1.75 µs/op) |
| settlePartialReleases (4 fixed batches) | ~227,348 ops/sec (4.40 µs/op) |
| settlePartialReleasesCents (4 fixed batches, integer cents) | ~41,140 ops/sec (24.31 µs/op) |
| settleArbitrationSplitCents (golden 70/30 split, integer cents) | ~808,373 ops/sec (1.24 µs/op) |
| settleArbitrationSplit (golden 70/30 split, float dollars) | ~1,388,907 ops/sec (0.72 µs/op) |
| buildSettlementReport (4 entries) | ~65,100 ops/sec (15.36 µs/op) |
| buildSettlementReport releasePath (released report) | ~52,839 ops/sec (18.93 µs/op) |
| buildSettlementReport audit window (eventCount/firstEventAt/lastEventAt) | ~57,845 ops/sec (17.29 µs/op) |
| renderReport (released report, 4 parties) | ~1,583 ops/sec (631.71 µs/op) |
| renderReport (refunded + expired, 2 reports) | ~869.3 ops/sec (1150.29 µs/op) |
| renderReportCsv (released report, 4 parties) | ~64,171 ops/sec (15.58 µs/op) |
| renderReportJson (released report, 4 parties) | ~71,670 ops/sec (13.95 µs/op) |
| parseSettlementReportJson (released report, 4 parties) | ~49,152 ops/sec (20.35 µs/op) |
| parseSettlementReportCsv (released report, 4 parties) | ~51,481 ops/sec (19.42 µs/op) |
| depositAmountFromHistory (4-shape corpus) | ~1,949 ops/sec (513.02 µs/op) |
| buildSettlementReports (batch 4 x 4 entries) | ~3,235 ops/sec (309.13 µs/op) |
| buildSettlementReports x top-up (batch 2, FUND sum 10630) | ~19,159 ops/sec (52.20 µs/op) |
| summarizeSettlementReports (batch 4 results) | ~50,497 ops/sec (19.80 µs/op) |
| summarizeSettlementReports (UNSPECIFIED fallback, mixed batch 4) | ~19,210 ops/sec (52.06 µs/op) |
| reconcileSettlements (3 reports, 3 ledger rows, 4 groups) | ~409,654 ops/sec (2.44 µs/op) |
| diffEscrowSnapshots (23-entry history, 2 appended) | ~3,812 ops/sec (262.36 µs/op) |
| diffQuorumSnapshots (9 signers, threshold 5 vs 6, 7 approvals) | ~21,026 ops/sec (47.56 µs/op) |
| diffSettlementReports (released report, 500 vs 600 bps) | ~195,228 ops/sec (5.12 µs/op) |
| renderSettlementReportsSummary (batch 4 summary) | ~101,979 ops/sec (9.81 µs/op) |
| renderSettlementReportsSummaryCsv (batch 4 summary) | ~56,592 ops/sec (17.67 µs/op) |
| renderSettlementReportsSummaryJson (batch 4 summary) | ~33,495 ops/sec (29.85 µs/op) |
| diffSettlementReportsSummaries (batch 4 vs top-up batch 2) | ~80,788 ops/sec (12.38 µs/op) |
| parseSettlementReportsSummaryCsv (batch 4 summary, CSV round-trip) | ~19,710 ops/sec (50.74 µs/op) |
| parseSettlementReportsSummaryJson (batch 4 summary, JSON round-trip) | ~24,294 ops/sec (41.16 µs/op) |
| buildSettlementWebhooks (batch 4 results) | ~11,538 ops/sec (86.67 µs/op) |
| buildSettlementReports x buildSettlementWebhooks x deliverSettlementWebhookToMany (batch 4, 3 settlements x 4 endpoints) | ~2,016 ops/sec (495.92 µs/op) |
| buildSettlementWebhook (sign) | ~42,516 ops/sec (23.52 µs/op) |
| buildSettlementWebhook Ed25519 (signingKey) | ~11,812 ops/sec (84.66 µs/op) |
| verifySettlementWebhook | ~73,610 ops/sec (13.59 µs/op) |
| verifySettlementWebhook Ed25519 (publicKey + keyResolver, 2 verifications) | ~3,161 ops/sec (316.38 µs/op) |
| verifySettlementWebhook (secrets rotation, 2 candidates) | ~71,022 ops/sec (14.08 µs/op) |
| verifySettlementWebhook (maxAgeMs freshness window) | ~98,554 ops/sec (10.15 µs/op) |
| verifySettlementWebhook (maxFutureSkewMs future-skew window) | ~101,301 ops/sec (9.87 µs/op) |
| verifySettlementWebhook (requireEventId gate) | ~86,991 ops/sec (11.50 µs/op) |
| verifySettlementWebhookStrict (recommended receiver path, 3 gates on) | ~77,798 ops/sec (12.85 µs/op) |
| verifySettlementWebhookStrict (future-skew guard, payload 30s ahead) | ~74,310 ops/sec (13.46 µs/op) |
| verifySettlementWebhook x SettlementEventDedupe receiver flow | ~35,950 ops/sec (27.82 µs/op) |
| parseRetryAfter (11-value corpus) | ~464,423 ops/sec (2.15 µs/op) |
| historyToNdjson (8 entries) | ~21,158 ops/sec (47.26 µs/op) |
| historyFromNdjson (8 entries, chain re-verify) | ~8,758 ops/sec (114.18 µs/op) |
| quorum approve to threshold (5 of 9) | ~176,450 ops/sec (5.67 µs/op) |
| restoreQuorum (snapshot, 7 approvals of 9) | ~34,848 ops/sec (28.70 µs/op) |
| quorum snapshot export (7 approvals of 9) | ~160,453 ops/sec (6.23 µs/op) |
| quorum revoke cycle (5 of 9, revoke + re-approve) | ~125,850 ops/sec (7.95 µs/op) |
| quorum maxApprovalAgeMs expiry (5 of 9, 60s window) | ~18,107 ops/sec (55.23 µs/op) |
| quorum remainingApprovals (2 of 3, 1 approval, 1 to go) | ~4,632,332 ops/sec (0.22 µs/op) |
| deliverSettlementWebhookToMany (4 endpoints) | ~9,193 ops/sec (108.78 µs/op) |
| deliverSettlementWebhookToMany (fan-out x SettlementEventDedupe receiver flow) | ~2,977 ops/sec (335.86 µs/op) |
| deliverSettlementWebhookToMany (fan-out x secrets rotation x SettlementEventDedupe receiver flow) | ~2,391 ops/sec (418.23 µs/op) |
| deliverSettlementWebhookToMany (per-endpoint timeoutMs override) | ~95.4 ops/sec (10487.66 µs/op) |
| deliverSettlementWebhookToMany (fan-out limits, maxEndpoints/overallDeadlineMs) | ~19.7 ops/sec (50783.14 µs/op) |
| deliverSettlementWebhookToMany (fan-out limits x SettlementEventDedupe receiver flow) | ~2,309 ops/sec (433.03 µs/op) |
| deliverSettlementWebhook (single endpoint) | ~69,556 ops/sec (14.38 µs/op) |
| deliverSettlementWebhook (injected sleep) | ~38,956 ops/sec (25.67 µs/op) |
| deliverSettlementWebhook Ed25519 (signingKey) | ~6,383 ops/sec (156.66 µs/op) |
| deliverSettlementWebhookToMany Ed25519 fan-out (3 endpoints, 1 bad credential) | ~1,946 ops/sec (513.81 µs/op) |
| deliverSettlementWebhook (loopback header check, 500→200 retry) | ~433.3 ops/sec (2307.61 µs/op) |
| deliverSettlementWebhook (jitterMs backoff, 500/500→200) | ~167.5 ops/sec (5971.25 µs/op) |
| deliverSettlementWebhookToMany (fan-out jitterMs, 4 endpoints, 500/500→200) | ~181.6 ops/sec (5507.19 µs/op) |
| deliverSettlementWebhookToMany (fan-out maxRetryDelayMs, 4 endpoints, 429 hint) | ~661.1 ops/sec (1512.66 µs/op) |
| deliverSettlementWebhook (pre-aborted signal) | ~110,599 ops/sec (9.04 µs/op) |
| deliverSettlementWebhook (maxRetryDelayMs clamp, 429 hint) | ~830.4 ops/sec (1204.28 µs/op) |
| deliverSettlementWebhook (timeoutMs timeout) | ~70.2 ops/sec (14239.59 µs/op) |
| SettlementEventDedupe checkAndRecord (hit, 1k) | ~658,910 ops/sec (1.52 µs/op) |
| SettlementEventDedupe.has (hit / unseen / expired, 2 recorded ids) | ~2,125,385 ops/sec (0.47 µs/op) |
| SettlementEventDedupe.restore (1,000-entry snapshot) | ~1,189 ops/sec (840.93 µs/op) |
| SettlementEventDedupe.exportSnapshot (1,000-entry snapshot) | ~7,534 ops/sec (132.73 µs/op) |
| SettlementEventDedupe.clear (1,000 recorded ids, fresh fixture) | ~2,235 ops/sec (447.50 µs/op) |
| SettlementEventDedupe.stats (5 live entries, 1 expired) | ~5,227,474 ops/sec (0.19 µs/op) |
| SettlementWebhookOutbox recordAttempt (failure, fresh pair) | ~173,062 ops/sec (5.78 µs/op) |
| SettlementWebhookOutbox recordAttempt (dead-letter boundary, 3 failures, 1 pair) | ~189,441 ops/sec (5.28 µs/op) |
| SettlementWebhookOutbox pending/deadLetter (700 pending + 300 dead-lettered) | ~5,758 ops/sec (173.66 µs/op) |
| SettlementWebhookOutbox acknowledge (pending pair, 2 failures) | ~339,437 ops/sec (2.95 µs/op) |
| SettlementWebhookOutbox exportSnapshot (1,000-pair ledger) | ~7,081 ops/sec (141.23 µs/op) |
| SettlementWebhookOutbox restore (1,000-pair snapshot, JSON round-trip) | ~1,429 ops/sec (699.64 µs/op) |
| SettlementWebhookOutbox redrive + redelivery (dead-lettered pair, fake fetch 200 first attempt) | ~25,646 ops/sec (38.99 µs/op) |
| retrySettlementWebhookOutbox (3 pending pairs, 500→200, maxRounds 2) | ~405.1 ops/sec (2468.30 µs/op) |
| SettlementWebhookOutbox.stats (3 tracked pairs, 2 pending + 1 dead-lettered) | ~748,760 ops/sec (1.34 µs/op) |
| SettlementEventDedupe exportSignedSnapshot (1,000-entry snapshot) | ~644.6 ops/sec (1551.27 µs/op) |
| SettlementEventDedupe restoreSignedSnapshot (1,000-entry snapshot, JSON round-trip) | ~725.6 ops/sec (1378.11 µs/op) |
| Escrow exportSignedSnapshot (4-entry history) | ~49,583 ops/sec (20.17 µs/op) |
| Escrow restoreSignedSnapshot (4-entry history, JSON round-trip) | ~9,083 ops/sec (110.09 µs/op) |
| SettlementWebhookOutbox exportSignedSnapshot (1,000-pair ledger) | ~306.2 ops/sec (3265.85 µs/op) |
| SettlementWebhookOutbox restoreSignedSnapshot (1,000-pair snapshot, JSON round-trip) | ~123.1 ops/sec (8122.43 µs/op) |
| expiredEscrows (batch 100 escrows) | ~39,621 ops/sec (25.24 µs/op) |
| staleEscrows (batch 100 escrows) | ~16,410 ops/sec (60.94 µs/op) |
| stuckEscrows (batch 40 escrows, 10 DISPUTED) | ~71,590 ops/sec (13.97 µs/op) |
| expireOverdueEscrows (batch 100 escrows) | ~579.7 ops/sec (1724.88 µs/op) |
| actOnStaleEscrows (batch 100 escrows) | ~281.3 ops/sec (3554.76 µs/op) |
| actOnStaleEscrows x subscribe (batch 100 escrows, 70 notifications) | ~287.6 ops/sec (3476.80 µs/op) |
| expireOverdueEscrows x subscribe (batch 100 escrows, 40 notifications) | ~299.7 ops/sec (3337.18 µs/op) |
| allowedEvents (all 8 states) | ~325,079 ops/sec (3.08 µs/op) |
| calculateDeposit (3-shape corpus) | ~41,269 ops/sec (24.23 µs/op) |
| calculateDepositCents (3-shape corpus, integer cents) | ~33,411 ops/sec (29.93 µs/op) |
| dispatchArbitration (refund, rebuilt fixture) | ~13,424 ops/sec (74.49 µs/op) |
| dispatchArbitration (split, rebuilt fixture) | ~22,161 ops/sec (45.12 µs/op) |
| dispatchArbitration requireVerifiedApprovals (refund, mixed quorum, rebuilt fixture) | ~567.5 ops/sec (1762.01 µs/op) |
| isOverdue (4-case corpus) | ~909,413 ops/sec (1.10 µs/op) |
| setDeadline + clearDeadline (FUNDED escrow write cycle) | ~366,472 ops/sec (2.73 µs/op) |
| assertNonNegativeMoney (legal corpus) | ~2,443,868 ops/sec (0.41 µs/op) |
| transitionTableJson (18 edges) | ~16,932 ops/sec (59.06 µs/op) |
| transitionTable (18 edges) | ~31,555 ops/sec (31.69 µs/op) |
| stateDiagram (18 edges, 25 lines) | ~17,110 ops/sec (58.44 µs/op) |
| readmeDiagramInSync (README sync check) | ~484.8 ops/sec (2062.76 µs/op) |
| subscribe (full lifecycle, 1 collecting listener) | ~10,304 ops/sec (97.05 µs/op) |
| subscribe onError (short chain, 1 throwing listener) | ~543.7 ops/sec (1839.21 µs/op) |
| Escrow.fromJSON (snapshot round-trip, 4 entries) | ~15,775 ops/sec (63.39 µs/op) |
| Escrow.fromJSON (policy snapshot round-trip, 3 entries, rolePolicy + maxDeposit) | ~10,644 ops/sec (93.95 µs/op) |
| parseEscrowHistory (4 entries, JSON text) | ~7,738 ops/sec (129.24 µs/op) |
| requireVerifyEvidence VERIFY_PASS (evidence gate) | ~18,586 ops/sec (53.81 µs/op) |
| maxDeposit FUND (deposit cap, funds to cap) | ~25,974 ops/sec (38.50 µs/op) |
| dispatch maxVisitsByState (visit budget, 2 FUNDED visits) | ~25,757 ops/sec (38.82 µs/op) |
| remainingVisits (FUNDED spent, 0 + unbudgeted Infinity) | ~2,916,404 ops/sec (0.34 µs/op) |
| dispatch expectedSeq (optimistic concurrency) | ~23,075 ops/sec (43.34 µs/op) |
| dispatch idempotencyKey (key hit/miss) | ~29,473 ops/sec (33.93 µs/op) |
| dispatch rolePolicy (moderator arbitrate, contributor rejected) | ~1,996 ops/sec (500.99 µs/op) |
| dispatchArbitration rolePolicy (moderator arbitrate, contributor rejected) | ~2,035 ops/sec (491.28 µs/op) |
| escrowsByState (batch 60 escrows, 22 FUNDED) | ~240,434 ops/sec (4.16 µs/op) |
| escrowsByActor (batch 60 escrows, 39 alice) | ~16,809 ops/sec (59.49 µs/op) |
| escrowsByEvent (batch 60 escrows, 6 DISPUTE) | ~20,920 ops/sec (47.80 µs/op) |
| escrowsByFilters (batch 60 escrows, 6 DISPUTED+carol+DISPUTE) | ~58,369 ops/sec (17.13 µs/op) |
| escrowsBySettlementRef (batch 60 escrows, 6 shared ref) | ~16,176 ops/sec (61.82 µs/op) |
| settlementAging (batch 10 escrows, 3/3/2/2 buckets) | ~132,371 ops/sec (7.55 µs/op) |
| unreconciledSettlements (batch 10 escrows, 3 unreconciled) | ~50,651 ops/sec (19.74 µs/op) |
| stateAt (64-entry history, mid-history query) | ~25,472 ops/sec (39.26 µs/op) |
| stateAtFromHistory (64-entry history, mid-history query) | ~1,494 ops/sec (669.24 µs/op) |
| formatMinorUnits x parseMinorUnits round-trip (12-vector corpus) | ~48,995 ops/sec (20.41 µs/op) |
| quorum exportSignedQuorumSnapshot x restoreSignedQuorumSnapshot round-trip (7 approvals of 9, JSON round-trip) | ~5,889 ops/sec (169.80 µs/op) |
| escrowsApproachingDeadline (batch 14 escrows, 6 approaching) | ~119,170 ops/sec (8.39 µs/op) |
| nextEscrowDeadline (batch 10 escrows, earliest 2026-06-03) | ~76,727 ops/sec (13.03 µs/op) |
| approvalStatement (5 of 9 signers, canonical statement bytes) | ~129,267 ops/sec (7.74 µs/op) |
| approveSigned (5 of 5 signers, Ed25519 verify to threshold) | ~714.6 ops/sec (1399.35 µs/op) |
| truncateOutboxError (3-case corpus, short/at-cap/10 KB) | ~835,622 ops/sec (1.20 µs/op) |
| history getter (defensive copy, 64 entries) | ~13,593 ops/sec (73.57 µs/op) |
| releasedAmountFromHistory (4-shape corpus) | ~3,547 ops/sec (281.90 µs/op) |
| lockedBalanceFromHistory (2-shape corpus) | ~942,814 ops/sec (1.06 µs/op) |
| isSettlementComplete (3 escrows: released/refunded/funded) | ~240,447 ops/sec (4.16 µs/op) |
| toMinorUnits (12-vector corpus) | ~1,192,210 ops/sec (0.84 µs/op) |
| fromMinorUnits (12-vector corpus) | ~7,093,792 ops/sec (0.14 µs/op) |
| settlementPosition (3 escrows: funded/partially-released/released) | ~57,433 ops/sec (17.41 µs/op) |
| settlementReportsToNdjson (batch 5 results) | ~12,481 ops/sec (80.12 µs/op) |
| settlementReportsFromNdjson (batch 5 results) | ~27,886 ops/sec (35.86 µs/op) |
| totalDeposited (batch 5 escrows, mixed) | ~88,244 ops/sec (11.33 µs/op) |
| totalLocked (batch 5 escrows, mixed) | ~131,411 ops/sec (7.61 µs/op) |
| Escrow constructor (256-char id at MAX_ESCROW_ID_LENGTH cap) | ~1,497,674 ops/sec (0.67 µs/op) |
| dispatch FUND (256-char idempotencyKey at MAX_IDEMPOTENCY_KEY_LENGTH cap) | ~108,414 ops/sec (9.22 µs/op) |
| dispatch FUND (32768-char note at MAX_NOTE_LENGTH cap) | ~7,458 ops/sec (134.08 µs/op) |
| buildSettlementWebhook (256-char eventId at MAX_EVENT_ID_LENGTH cap) | ~47,475 ops/sec (21.06 µs/op) |
| dispatch VERIFY_PASS (32768-char evidence at MAX_EVIDENCE_LENGTH cap) | ~2,526 ops/sec (395.85 µs/op) |
| dispatch FUND (256-char actor at MAX_ACTOR_LENGTH cap) | ~30,293 ops/sec (33.01 µs/op) |
| parseEscrowHistory (256-char settlementRef at MAX_SETTLEMENT_REF_LENGTH cap) | ~3,018 ops/sec (331.29 µs/op) |

The two batch-filter rows, the escrowsApproachingDeadline row,
and the settlePartialRelease row above were measured on
2026-11-05 runs; the nextEscrowDeadline row and the
escrowsByEvent row above were measured on 2026-11-06 runs; the
settlePartialReleases row above was measured on a 2026-11-08 run; the
escrowsByFilters and settlementAging rows above were measured on a
2026-11-09 run; the outbox rows above were measured on a 2026-11-10 run; the signed-snapshot rows above were measured on a 2026-11-11 run; the diffSettlementReports row above was measured on a 2026-11-13 run; the renderSettlementReportsSummary and diffSettlementReportsSummaries rows above were measured on a 2026-11-13 run; the unreconciledSettlements row above was measured on a 2026-11-14 run; the stateAt row above was measured on a 2026-11-15 run; the stateAtFromHistory row above was measured on a 2026-11-15 run; the formatMinorUnits x parseMinorUnits round-trip row above was measured on a 2026-11-15 run; the quorum signed-snapshot round-trip row above was measured on a 2026-11-15 run; the calculateDepositCents row above was measured on a 2026-11-15 run; the escrowsBySettlementRef row above was measured on a 2026-11-15 run; the parseSettlementReportsSummaryCsv and parseSettlementReportsSummaryJson rows above were measured on a 2026-11-15 run; the renderSettlementReportsSummaryCsv and renderSettlementReportsSummaryJson rows above were measured on a 2026-11-15 run; the approvalStatement row above was measured on a 2026-11-15 run; the truncateOutboxError row above was measured on a 2026-11-15 run; the verifySettlementWebhook requireEventId row above was measured on a 2026-11-16 run; the diffQuorumSnapshots row above was measured on a 2026-11-16 run; the SettlementEventDedupe.has row above was measured on a 2026-11-16 run; the approveSigned row above was measured on a 2026-11-16 run; the dispatch maxVisitsByState row above was measured on a 2026-11-17 run; the retrySettlementWebhookOutbox row above was measured on a 2026-11-17 run; the SettlementWebhookOutbox.stats row above was measured on a 2026-11-18 run; the quorum remainingApprovals row above was measured on a 2026-11-18 run; the remainingVisits row above was measured on a 2026-11-18 run; the policy snapshot round-trip row above was measured on a 2026-11-18 run; the history getter row above was measured on a 2026-11-18 run; the releasedAmountFromHistory row above was measured on a 2026-11-21 run; the stuckEscrows row above was measured on a 2026-11-28 run (Node v24.22.1, AMD EPYC 9D25); the settlePartialReleasesCents row above was measured on a 2026-11-28 run (Node v24.22.1, AMD EPYC 9D25); the settleArbitrationSplitCents row above was measured on a 2026-11-29 run (Node v24.22.1, AMD EPYC 9D25); the verifySettlementWebhookStrict row above was measured on a 2026-11-29 run (Node v24.22.1, AMD EPYC 9D25); the settleRefundCents row above was measured on a 2026-11-30 run (Node v24.22.1, AMD EPYC 9D25); the settleArbitrationSplit row above was measured on a 2026-11-30 run (Node v24.22.1, AMD EPYC 9D25); the settleReleaseCents row above was measured on a 2026-12-01 run (Node v24.22.1, AMD EPYC 9D25); the dispatchArbitration requireVerifiedApprovals row above was measured on a 2026-12-02 run (Node v24.22.1, AMD EPYC 9D25); the lockedBalanceFromHistory row above was measured on a 2026-12-02 run (Node v24.22.1, AMD EPYC 9D25); the buildSettlementWebhook Ed25519 and verifySettlementWebhook Ed25519 rows above were measured on a 2026-12-04 run (Node v24.22.1, AMD EPYC 9D25); the dispatchArbitration split row above was measured on a 2026-12-05 run (Node v24.22.1, AMD EPYC 9D25); the deliverSettlementWebhook Ed25519 row above was measured on a 2026-12-07 run (Node v24.22.1, AMD EPYC 9D25); the deliverSettlementWebhookToMany Ed25519 fan-out row above was measured on a 2026-12-08 run (Node v24.22.1, AMD EPYC 9D25); the replay row above was measured on a 2026-12-09 run (Node v24.22.1, AMD EPYC 9D25); the deliverSettlementWebhook (injected sleep) row above was measured on a 2026-12-09 run (Node v24.22.1, AMD EPYC 9D25); the isSettlementComplete row above was measured on a 2026-12-09 run (Node v24.22.1, AMD EPYC 9D25); the toMinorUnits and fromMinorUnits rows above were measured on a 2026-12-09 run (Node v24.22.1, AMD EPYC 9D25); the settlementPosition row above was measured on a 2026-12-09 run (Node v24.22.1, AMD EPYC 9D25); the settlementReportsToNdjson and settlementReportsFromNdjson rows above were measured on a 2026-12-10 run (Node v24.22.1, AMD EPYC 9D25); the totalDeposited and totalLocked rows above were measured on a 2026-12-11 run (Node v24.22.1, AMD EPYC 9D25); the verifySettlementWebhookStrict future-skew guard row above was measured on a 2026-12-11 run (Node v24.22.1, AMD EPYC 9D25); the Escrow constructor 256-char id cap and dispatch FUND 256-char idempotencyKey cap rows above were measured on a 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25); the dispatch FUND 32768-char note cap and buildSettlementWebhook 256-char eventId cap rows above were measured on a 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25); the dispatch VERIFY_PASS 32768-char evidence cap and dispatch FUND 256-char actor cap rows above were measured on a 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25); the parseEscrowHistory 256-char settlementRef cap row above was measured on a 2026-12-12 run (Node v24.22.1, AMD EPYC 9D25); the summarizeSettlementReports UNSPECIFIED-fallback row above was measured on a 2026-12-13 run (Node v24.22.1, AMD EPYC 9D25); the rest of the table is the 2026-11-04 run. Those runs' other rows
came in mixed under shared-host load, so refreshing the whole
table would misreport changes in paths these additions never
touched.

## License

MIT
