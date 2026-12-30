/**
 * Local micro-benchmark for the escrow-state-machine-ts state machine.
 *
 * Measures real, locally-observed throughput for the hot paths a
 * batch escrow reconciliation / watchdog deployment actually hammers:
 *
 *   1. dispatch — one full CREATED -> RELEASED lifecycle (4 dispatches,
 *      each appending a hash-chained audit entry) on a fresh escrow;
 *   2. `verifyHistoryChain(history)` — full SHA-256 hash-chain
 *      re-verification of that fixed history. The timed path's
 *      per-iteration self-check pins the linkage that verdict
 *      rests on (see the verifyHistoryChain linkage fixture
 *      below): the first entry's `prevHash` is
 *      `GENESIS_PREV_HASH`, every later entry's `prevHash` is
 *      its predecessor's `hash`, and a detached tampered copy
 *      (a middle entry's note rewritten) returns `false` once,
 *      outside the timed loop.
 *   3. `buildSettlementReport(...)` — settlement accounting derived
 *      from the audit history (which itself re-verifies the chain);
 *   4. settlement webhook build / verify — `buildSettlementWebhook`
 *      (HMAC-SHA256 signing) and `verifySettlementWebhook` over the
 *      signed body, plus the opt-in Ed25519 pair: one
 *      `buildSettlementWebhook` signing pass with a pinned
 *      `signingKey`, and one `verifySettlementWebhook` pass verifying
 *      the same fixed Ed25519-signed webhook twice (a direct
 *      `publicKey` verification plus a `keyResolver` lookup for the
 *      same keyId), keys derived once at module load from a pinned
 *      32-byte seed;
 *   5. `buildSettlementReports(...)` — the batch settlement-reporting
 *      path a reconciliation job actually runs: one call over a fixed
 *      batch of 4 inputs (released / refunded / released, each a
 *      4-entry history comparable to the single-report fixture, plus
 *      one deliberately mismatched input whose report must land as a
 *      per-item `{ escrowId, error }` without aborting the batch).
 *      This measures the per-item try/catch and order-preserving
 *      mapping overhead the single-report path never exercises;
 *   6. NDJSON export / import — `historyToNdjson` (validated export)
 *      and `historyFromNdjson` (per-line JSON parsing interleaved with
 *      a full `parseEscrowHistory` hash-chain re-verification) over a
 *      fixed 8-entry chained history: the same lifecycle funded in
 *      five staged FUND dispatches (initial deposit + four top-ups
 *      summing to the golden 10,630), then milestone, verification,
 *      and release. This is the line-oriented audit-log transport a
 *      batch reconciliation / forwarding pipeline streams, shaped
 *      comparably to the dataquest lifecycle's 8-entry NDJSON bench;
 *   7. quorum approval — `createQuorum` with a fixed 9-signer set and
 *      threshold 5 (the 5/9 multi-sig arbitration shape), approving
 *      one signer at a time until the threshold is reached and calling
 *      `hasQuorum()` after each vote. This is the pre-check
 *      `dispatchArbitration` runs before any arbitration dispatch, so
 *      its per-vote accumulation cost is on the arbitration hot path.
 *      A companion row reads `remainingApprovals()` on a fixed pinned
 *      2-of-3 quorum with one vote in — the "votes to go" a multi-sig
 *      UI shows before the threshold is reached — pinned to 1 on
 *      every iteration, with the threshold-reached 0, the
 *      past-threshold still-0, the revoke-raises-it-again step, and
 *      the fresh-quorum full-threshold read pinned once, outside the
 *      timed loop.
 *   8. settlement webhook fan-out delivery —
 *      `deliverSettlementWebhookToMany()` to 4 fixed endpoints, each
 *      with its own signing secret, through a fake `fetch` installed
 *      on `globalThis` (this library's delivery layer calls the
 *      global `fetch`; the fake records each call and answers 200
 *      immediately). Zero network: the numbers measure the library's
 *      fan-out overhead only — not network throughput;
 *   9. settlement event dedupe — `SettlementEventDedupe.checkAndRecord()`
 *      duplicate hits cycling over 1,000 `eventId`s pre-recorded under
 *      an injected fixed clock, so no entry can expire or be evicted
 *      during the timed loop: the measured path is the pure
 *      steady-state duplicate hit, LRU recency refresh included;
 *  10. event-sourced replay — `Escrow.fromHistory(id, history)`
 *      rebuilding a live escrow from the same detached 4-entry chained
 *      history fixture the dispatch path produces (full
 *      `parseEscrowHistory` validation + hash-chain re-verification +
 *      state derivation on every call). This is the rebuild a
 *      reconciliation holder of a bare audit log pays per escrow.
 *      The fixture ends RELEASED (terminal, no legal next event), so
 *      the continuation self-check outside the timed loop rebuilds
 *      from the fixture's 3-entry VERIFIED prefix and dispatches the
 *      fixture's own RELEASE step: the rebuilt history must then
 *      equal the full fixture entry for entry, seq 1-4 with no gap.
 *      The timed path's per-iteration self-check pins the rebuild
 *      fidelity itself (see the fromHistory fidelity fixture below):
 *      the rebuilt escrow's id and state and every history entry
 *      field for field — `hash` / `prevHash` chain included,
 *      compared field-wise and through the canonical NDJSON
 *      serializer — and a detached tampered copy (the FUND entry's
 *      amount altered) is rejected with the hash-chain error once,
 *      outside the timed loop.
 *  11. settlement batch summary — `summarizeSettlementReports(results)`
 *      aggregating the batch path's fixed 4-item result list (built
 *      once, outside the timed loop) into outcome counts, deposit /
 *      inflow / outflow totals, and per-party nets: the day-end
 *      reconciliation roll-up a settlement holder runs over a whole
 *      batch after the per-item reports are built. The summarizer is
 *      pure (it only reads the results), so the same pre-built result
 *      list is re-summarized on every iteration.
 *  12. settlement batch webhook building — `buildSettlementWebhooks(
 *      results, ...)` over that same fixed 4-item result list (built
 *      once, outside the timed loop): the second half of the day-end
 *      pipeline, batch reports -> batch webhooks. The 3 successful
 *      reports are signed under the shared bench secret at the shared
 *      fixed `WEBHOOK_NOW`, each with a DISTINCT `eventId` from a
 *      deterministic counter factory (fresh per iteration, so the
 *      expected ids are hand-known: bench-batch-event-1..3, in input
 *      order); the batch's one per-item error entry is forwarded as
 *      `{ escrowId, error }` untouched and consumes no `eventId`.
 *      Every built webhook is re-verified with
 *      `verifySettlementWebhook` on every iteration.
 *  13. watchdog screening — `expiredEscrows(escrows, fixedNow)` and
 *      `staleEscrows(escrows, maxAgeByState, fixedNow)` over one fixed
 *      mixed batch of 100 escrows (composition hand-counted in the
 *      fixture comment below: 40 past-deadline non-terminal, 70 stale
 *      under the bench budgets), plus `stuckEscrows(escrows, fixedNow)`
 *      over a second fixed mixed batch of 40 escrows (composition
 *      hand-counted in its fixture comment below: 25 expirable-overdue,
 *      10 stuck DISPUTED, 5 not yet overdue). This is the periodic poll
 *      the README documents as the production watchdog wiring; all three
 *      filters are pure, so the same batches are re-screened on every
 *      iteration and each result is checked against the hand-counted
 *      expected id list (in batch order) on every iteration.
 *  14. quorum snapshot restore — `restoreQuorum(config, snapshot)`
 *      rebuilding a live quorum from a persisted snapshot (the JSON
 *      round-tripped form of `snapshot()`), over the bench's fixed
 *      9-signer / threshold-5 quorum shape carrying 7 recorded
 *      approvals (dao-1..dao-7, one second apart on the fixed
 *      clock). This is the restart path an arbitration service runs
 *      for every undecided quorum at startup: strict snapshot
 *      validation (signer set, threshold, per-entry audit-trail
 *      re-checks) plus the rebuild, on every call. The restored
 *      quorum is checked against hand-written expectations (quorum
 *      reached, 7 counted approvals in record order, 7 audit-log
 *      entries) on every iteration.
 *  15. release settlement netting — `settleRelease(inputs)` over one
 *      fixed set of 4 representative inputs (composition and
 *      hand-computed expectations in the fixture comment below: the
 *      golden-deposit case at the case study's 5% fee, a mid-size
 *      case with referral credits, one large-gross case, and one
 *      half-cent bps rounding edge). This is the amount origin of
 *      the whole settlement chain — gross minus pro fee (bps, via
 *      round2) minus referral credits, with the negative-net guard —
 *      that every report / webhook path downstream starts from, and
 *      the one step that previously had no measured baseline. Every
 *      timed iteration checks each result's proFee / net against
 *      the hand-written expectations (never re-derived through the
 *      implementation under test).
 *  16. watchdog execution — `expireOverdueEscrows(escrows, fixedNow)`
 *      and `actOnStaleEscrows(escrows, action, budgets, fixedNow)`
 *      with the production action `(e) => e.dispatch("EXPIRE")`, over
 *      the SAME mixed batch of 100 escrows as the screening paths —
 *      but rebuilt fresh on every iteration, because the executors
 *      mutate the escrows they act on (each successful EXPIRE
 *      dispatch appends a hash-chained audit entry). The rebuild
 *      cost is therefore inside the timed region, unlike screening.
 *      Hand-counted from the fixture composition and the transition
 *      table (never derived by calling the executors):
 *      expireOverdueEscrows attempts the 40 expired ids and ALL 40
 *      succeed (FUNDED and MILESTONE_SUBMITTED both carry an EXPIRE
 *      edge), ending EXPIRED with one extra audit entry each;
 *      actOnStaleEscrows attempts the 70 stale ids and ALL 70
 *      EXPIRE actions succeed for the same reason. Every timed
 *      iteration checks result ids in batch order, the success
 *      flags, the absence of errors, the post-states, and the
 *      appended EXPIRE audit entries against those expectations.
 *      (The executor pins the injected fixed `now` as each EXPIRE
 *      entry's `at`, so the bench could check timestamps — it
 *      checks states / flags / history shape here, while the
 *      production action `(e) => e.dispatch("EXPIRE")` used by the
 *      stale executor still carries the wall clock, so timestamps
 *      stay out of the shared check shape; the selections
 *      themselves use only the injected fixed `now`.)
 *  17. settlement event dedupe snapshot restore —
 *      `SettlementEventDedupe.restore(snapshot)` rebuilding a
 *      receiver-side dedupe from a persisted snapshot (the JSON
 *      round-tripped form of `exportSnapshot()`), over a fixed
 *      1,000-entry snapshot (see the restore fixture below for its
 *      composition and the hand-written expectations). This is the
 *      restart path a settlement receiver runs at startup before
 *      the first duplicate check: strict snapshot validation plus
 *      the rebuild, on every call. The restored dedupe is checked
 *      against hand-written expectations (1,000 live entries,
 *      observability counters restarting at zero, spot-checked
 *      first / middle / last ids all duplicates) on every
 *      iteration, and exhaustively (all 1,000 ids) once outside
 *      the timed loop.
 *  18. retry-after parsing — `parseRetryAfter(value, nowMs)` over
 *      a fixed 11-value corpus (delay-seconds, a fractional
 *      delay-seconds, a whitespace-padded value, zero, a future
 *      HTTP-date, a past HTTP-date, signed numbers, a garbage
 *      string, and null / undefined), always against the same
 *      injected fixed `nowMs`. This is the parse every 429
 *      settlement-webhook response pays before the retry delay is
 *      chosen, previously visible only inside the end-to-end
 *      delivery numbers. Every timed iteration re-checks each
 *      parsed result against the hand-pinned expectations in the
 *      corpus comment below.
 *  19. funded-total summation — `depositAmountFromHistory(history,
 *      escrowId)` over a fixed 4-shape corpus (a single FUND, a
 *      two-FUND top-up sequence, a FUND recorded without an amount,
 *      and a history with no FUND at all; composition and
 *      hand-pinned totals / error messages in the fixture comment
 *      below). This is the audit-trail scan every settlement
 *      reconciliation pays per escrow to establish the locked
 *      total (top-ups included) before any report math runs,
 *      previously visible only inside the `buildSettlementReport`
 *      numbers. Every timed iteration re-checks each returned
 *      total against its hand-written expectation and each
 *      fail-fast shape against its exact hand-written error
 *      message.
 *  20. settlement report rendering — `renderReport(report)` over
 *      the fixed golden released report built once outside the
 *      timed loop (deposit 10,630, released via
 *      VERIFY_PASS -> RELEASE, 4 party rows). This is the final
 *      day-end reconciliation step that turns a report into the
 *      fixed-width text ledger a human reads — per-party
 *      inflow / outflow / net rows plus the deposit formula line —
 *      previously visible only inside the `buildSettlementReport`
 *      numbers. Every timed iteration re-checks the rendered text
 *      against hand-written expected lines (header / outcome,
 *      deposit formula, and one party's net row).
 *  21. allowed-events lookup — `allowedEvents(state)` over all
 *      8 states of the transition table (one pass = every state
 *      queried once, in declaration order). This is the per-row
 *      primitive a UI or watchdog pays to decide what an escrow
 *      can do next — the demo's no-dead-end narrative and the
 *      state diagram both rest on it — previously visible only
 *      inside the dispatch numbers. Expected event lists are
 *      hand-pinned in the fixture comment below (declaration
 *      order; the three terminal states expect the empty list),
 *      and every timed iteration re-checks each state's result
 *      against them. (The backlog item that commissioned this
 *      path said "all 6 states"; the table in fact declares 8 —
 *      this path covers all 8.)
 *  22. fee calculation — `calculateDeposit(inputs)` over a fixed
 *      3-shape corpus (the golden vector, a complexity-multiplier
 *      case, and a large-pool case; composition and hand-computed
 *      `adjustedBaseFee` / `deposit` expectations in the fixture
 *      comment below). This is the deposit preview every escrow
 *      funding pays first — deposit = creatorPool + baseFee x
 *      complexityMultiplier - loyaltyDiscount + oracleFee, with
 *      per-field money validation and `round2` on both derived
 *      figures — previously visible only as one fixture-construction
 *      call at module scope. Every timed iteration re-checks each
 *      returned breakdown against its hand-written expectation.
 *  23. arbitration dispatch — `dispatchArbitration(escrow, quorum,
 *      "refund")` over a fixed DISPUTED escrow and a threshold-reached
 *      5/9 quorum: the combined cost of the `hasQuorum()` gate, the
 *      `Escrow.dispatch` transition, the hash-chained audit entry
 *      append, and the quorum-count note assembly that every disputed
 *      escrow pays once the vote reaches threshold. Because the
 *      dispatch mutates the escrow, every iteration rebuilds both
 *      sides from fixed prefixes first — the escrow via
 *      `Escrow.fromHistory` from its detached 2-entry prefix
 *      (FUND 10,630 at BASE, then DISPUTE at BASE + 1s) and the
 *      quorum via `createQuorum` approving dao-1..dao-5 on the
 *      fixed clock — so the reported number INCLUDES that rebuild
 *      cost and is a conservative lower bound on the dispatch-only
 *      throughput, the same accounting the watchdog-execution paths
 *      use. The dispatch itself is pinned to a fixed audit
 *      timestamp (BASE + 2s), so no wall clock enters the checks.
 *      Every timed iteration checks the returned and stored state
 *      is REFUNDED, the history grew by exactly one entry, and that
 *      entry is the ARBITRATE_REFUND from DISPUTED carrying the
 *      hand-pinned note `quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]`.
 *  24. deadline judgement — `isOverdue(escrow, now)` over a fixed
 *      4-case corpus (a past-deadline FUNDED escrow, a
 *      future-deadline FUNDED escrow, a deadline-less FUNDED
 *      escrow, and a past-deadline terminal RELEASED escrow),
 *      always against one injected fixed `now`. This is the
 *      per-escrow primitive the watchdog screening paths pay for
 *      every escrow in a batch — `expiredEscrows` is this check
 *      over a list — previously visible only inside the batch-100
 *      screening numbers. The function is pure (it reads the
 *      deadline and the terminal flag, never mutates or
 *      dispatches), so the same four escrows are re-judged on
 *      every iteration. Expected booleans are hand-pinned in the
 *      fixture comment below (true / false / false / false,
 *      written from the documented semantics — no deadline means
 *      never overdue, and a terminal escrow is never overdue even
 *      past its deadline), and every timed iteration re-checks
 *      each result against them.
 *  25. money guard — `assertNonNegativeMoney(name, value)` over a
 *      fixed legal corpus (zero, a cent, the golden 10,630, and a
 *      large amount), measuring only the legal branch's steady-state
 *      throughput: this is the boundary check every dispatch pays
 *      for its monetary inputs (the #15 input validation), previously
 *      visible only inside the dispatch numbers. The illegal branch
 *      (negative, NaN, ±Infinity, a numeric string, undefined, and
 *      null — each throwing the exact hand-pinned message
 *      `amount must be a finite non-negative number`) is asserted
 *      for correctness ONCE, outside the timed loop, never timed.
 *      Every timed iteration re-checks that the whole legal corpus
 *      passes without throwing.
 *  26. transition-table JSON export — `transitionTableJson()` with
 *      no arguments: the canonical JSON form (declaration order,
 *      2-space indent, trailing newline) that front-end and docs
 *      tooling consumes instead of re-deriving the state machine.
 *      This is the full-edge enumeration plus JSON assembly a docs
 *      or UI build pays per export, previously unmeasured. Every
 *      timed iteration parses the output back and checks it against
 *      hand-pinned expectations (19 edges, pinned first / release /
 *      last edges, pinned per-edge key order — expectations written
 *      from the committed snapshot, never derived by calling
 *      `transitionTable()` or the function under test).
 *
 *  27. state diagram generation — `stateDiagram()` with no
 *      arguments: the Mermaid stateDiagram-v2 block (fenced) that
 *      the README embeds verbatim and docs tooling regenerates via
 *      `npm run diagram`. This is the full-edge enumeration plus
 *      text assembly a docs build pays per render, previously
 *      unmeasured. Every timed iteration checks the output against
 *      hand-pinned expectations (26 lines, 19 edge lines written
 *      out in full, the start line, the 3 terminal lines, and all
 *      8 states present — expectations written from the committed
 *      snapshot and test/diagram.test.ts, never derived by calling
 *      `transitionTable()` or the function under test).
 *
 *  28. README diagram sync check — `readmeDiagramInSync()` with
 *      no arguments: reads this repo's README.md, regenerates the
 *      diagram from the transition table, and checks the exact
 *      generated block is embedded in the README. This is the
 *      documentation-sync check a docs CI pays per run (one README
 *      read plus a full diagram regeneration and byte inclusion
 *      check), previously unmeasured. File reading is limited to
 *      this repo's own README.md; no network, no randomness, and
 *      no wall-clock assertion enters the check. Every timed
 *      iteration checks the result against the hand-pinned
 *      expectation `true` — the same expectation the test suite
 *      pins (test/diagram.test.ts: README embeds the exact
 *      generated diagram block, and the diagram CLI `--check`
 *      passes), never derived by reading the README in the bench
 *      itself.
 *
 *  29. dispatch subscription notification — `subscribe()` with
 *      one fixed collecting listener on a fresh escrow, driven
 *      through the same fixed full CREATED -> RELEASED lifecycle
 *      as group 1 (see the subscribe fixture below). This is the
 *      in-process fan-out every successful dispatch pays after
 *      its audit entry is appended: listeners run in
 *      subscription order, and a throwing listener is isolated
 *      (the dispatch still succeeds and its peers still run).
 *      One timed pass is one full subscribed lifecycle of 4
 *      dispatches + 4 notifications; its per-iteration
 *      self-check pins the notification sequence to the
 *      hand-written (event, from, to) expectations and to the
 *      escrow's own history, entry for entry. Outside the timed
 *      loop, an unsubscribe check pins that a further dispatch
 *      notifies nobody, and an isolation check pins that a
 *      throwing listener neither breaks a dispatch nor starves
 *      its peer. No network, no randomness, and no wall
 *      clock: every dispatch timestamp is fixed.
 *  30. snapshot round-trip — `Escrow.fromJSON(snapshot)` over
 *      the fixed `toJSON()` snapshot of the same full lifecycle
 *      escrow, carrying a fixed deadline (see the snapshot
 *      fixture below). This is the persistence rehydration a
 *      service pays per escrow at restart: strict envelope
 *      validation plus hash-chain re-verification on the way
 *      in, previously visible only inside the demo. Every
 *      timed iteration checks the restored escrow's id, state,
 *      deadline, and history entry for entry (hash / prevHash
 *      chain included) against the source snapshot, and that
 *      re-exporting the restored escrow reproduces the source
 *      snapshot exactly. Outside the timed loop, the snapshot's
 *      serialized text is additionally restored after a
 *      JSON.parse/stringify round-trip and checked to come
 *      back unchanged.
 *  31. standalone history parsing — `parseEscrowHistory()` over
 *      the JSON-serialized text of the same fixed RELEASED
 *      history fixture (see the parseEscrowHistory fixture
 *      below). This is the validation a recovery or
 *      reconciliation tool holding only a bare history value —
 *      JSON text from a log shipper or another store, with no
 *      Escrow instance at all — pays before anything rebuilds
 *      from it: structural validation (seq chain, legal edges,
 *      canonical timestamps) plus full hash-chain
 *      re-verification, returning sanitized detached copies.
 *      The demo gained this as an independent segment in #359
 *      and the NDJSON / fromHistory paths exercise the same
 *      parser internally, but the standalone parse itself had
 *      no measured baseline. The serialized text is fixed
 *      once, outside the timed loop; every timed iteration
 *      parses the text back and runs the standalone parser,
 *      then checks the parsed entries against the original
 *      history entry for entry (hash / prevHash chain
 *      included, compared field-wise and through the canonical
 *      NDJSON serializer). Outside the timed loop, a detached
 *      tampered text (the middle entry's note rewritten, then
 *      re-serialized) is rejected with the exact hash-chain
 *      error, and the original text still parses afterwards.
 *  32. single-step transition dispatch — `benchTransition`:
 *      one legal step (`SUBMIT_MILESTONE`) dispatched on an
 *      escrow restored from the same fixed FUNDED snapshot
 *      (one FUND entry, the golden 10,630, at the fixed base
 *      instant) on every iteration. This is the steady-state
 *      cost of a single dispatch — restore plus one hash-chained
 *      audit append — that the full-lifecycle row (group 1)
 *      only reports as a 4-step aggregate, so a per-step
 *      regression could previously hide inside the lifecycle
 *      average. The restore cost is inside the timed region
 *      (dispatch mutates the escrow, so no instance can be
 *      reused), the same accounting the watchdog-execution
 *      rows use. Every timed iteration checks the state
 *      advanced exactly one step (FUNDED ->
 *      MILESTONE_SUBMITTED), the history grew by exactly one
 *      entry, and the appended entry's seq continues the
 *      snapshot's seq with no gap. Outside the timed loop, an
 *      exhaustive pure-`transition()` check pins every
 *      state/event pair: the 19 legal edges return their
 *      hand-pinned target and every other pair throws the
 *      exact message `invalid transition: <event> from
 *      <state>` — including the one-step illegal dispatch
 *      RELEASE from FUNDED, whose rejection through
 *      `Escrow.dispatch` is pinned with that same exact
 *      message and leaves the restored escrow untouched.
 *      No network, no randomness, and no wall clock: the
 *      step's audit timestamp is fixed at BASE + 1s.
 *  33. transition-table pure object construction —
 *      `transitionTable()` with no arguments: the plain-object
 *      edge list (declaration order, no serialization) that
 *      `transitionTableJson()` and `stateDiagram()` both derive
 *      from. The JSON row (group 26) measures construction plus
 *      serialization together, so the pure construction cost —
 *      and the serialization share — were previously invisible.
 *      Every timed iteration checks the result against
 *      hand-pinned expectations (19 edges in declaration order,
 *      written out in full from the committed snapshot, never
 *      derived by calling the function under test; per-edge key
 *      order from,event,to), spot-checked against the
 *      `transitionTableJson` edge set through the shared pinned
 *      first / release (index 13) / last edges. Outside the
 *      timed loop, an exhaustive check pins the full edge set
 *      equal to the parsed JSON edge set edge for edge and
 *      confirms a hand-pinned non-existent edge
 *      (CREATED / RELEASE / RELEASED) is absent from both.
 *  34. single-target settlement webhook delivery —
 *      `deliverSettlementWebhook(url, webhook)` to one fixed
 *      endpoint through a fake `fetch` installed on
 *      `globalThis` (this library's delivery layer calls the
 *      global `fetch`; the fake answers 200 immediately).
 *      This is the steady-state cost of building the signed
 *      body once, one fetch, and the result encapsulation —
 *      the single-target path under the fan-out wrapper
 *      (group 8), previously visible only inside the
 *      4-endpoint fan-out numbers. Every timed iteration
 *      checks the result is `{ status: 200, attempts: 1 }`,
 *      exactly one captured call went to the pinned URL,
 *      and its `X-Signature` equals the
 *      `buildSettlementWebhook` product's signature and
 *      verifies over the captured body. Outside the timed
 *      loop, a persistent-500 script (backoffMs 0, retries 2)
 *      is pinned to throw the exact exhaustion message
 *      `webhook delivery to <url> failed after 3 attempts:
 *      server responded with status 500` after exactly 3
 *      captured calls. Zero network, zero randomness, and
 *      no real waiting (backoffMs 0 on the timed path too).
 *
 *  35. deadline write cycle — `setDeadline` / `clearDeadline`
 *      on one shared FUNDED escrow: every timed iteration sets
 *      the deadline via a `Date` (BASE + 30 days), reads it back
 *      pinned to the canonical literal, overwrites it via a
 *      string (BASE + 120 days), reads that back pinned, then
 *      clears it and reads back `undefined`, so the escrow
 *      returns to its initial deadline-less state and the same
 *      instance is reused on the next iteration. State and
 *      history are checked unchanged on every iteration —
 *      writing a deadline is configuration, not a dispatch.
 *      This is the write side of the deadline pair: group 24
 *      measures only the `isOverdue` judgement over escrows
 *      whose deadlines were set once in fixture construction.
 *      Outside the timed loop, on separate probe escrows, the
 *      illegal inputs (`not-a-date` and an invalid `Date`) are
 *      pinned to their exact `invalid deadline: ...` messages
 *      and to leaving any stored value untouched, a
 *      non-canonical input is pinned to its normalized
 *      canonical form, and a terminal (RELEASED) probe is
 *      pinned to store a past deadline yet never judge
 *      overdue — the semantics `test/deadline.test.ts` pins.
 *  36. quorum revoke cycle — `revoke()` on a fresh 5/9 quorum
 *      (fixed injected clock) on every iteration: approve
 *      dao-1..dao-5 to the threshold, revoke dao-3 to drop to
 *      4/5 below the threshold, then re-approve dao-3 to return
 *      to 5/5. `approvalCount()` / `hasQuorum()` / `approvals()`
 *      are checked against hand-pinned expectations at every
 *      stage — the re-approved signer returns last in
 *      `approvals()` order, because ordering follows each
 *      signer's latest approval. This is the change-of-vote
 *      cost a multi-sig pays before the threshold is finally
 *      reached, previously visible only inside the
 *      approve-to-threshold numbers. Outside the timed loop,
 *      revoking an unknown signer and revoking a known signer
 *      that has not approved are pinned to their exact
 *      rejection messages and to leaving the quorum unchanged.
 *  37. subscribe `onError` error routing — `subscribe()` with
 *      one pinned throwing listener and a collecting `onError`
 *      on a fresh escrow, driven through a fixed short chain
 *      (FUND -> SUBMIT_MILESTONE -> VERIFY_PASS, ending
 *      VERIFIED; see the subscribe onError fixture below).
 *      This is the error-routing cost every dispatch pays when
 *      a fan-out consumer fails: the listener's throw is
 *      caught, the caught error is handed to `onError` with
 *      its dispatch context, and the dispatch still succeeds.
 *      Group 29 measures only the collecting-listener path, so
 *      this routing overhead was previously invisible. One
 *      timed pass is 3 dispatches + 3 error reports; its
 *      per-iteration self-check pins that every dispatch
 *      succeeded, the history holds exactly 3 entries, and the
 *      reports match the hand-pinned expectations report for
 *      report (pinned message plus event / from / to context,
 *      the first report's context included). Outside the
 *      timed loop, a probe pins that an `onError` that itself
 *      throws is swallowed (the dispatch still succeeds), and
 *      a non-function `onError` is pinned to its exact
 *      rejection message at subscribe time. No network, no
 *      randomness, and no wall clock: every dispatch
 *      timestamp is fixed.
 *  38. settlement event dedupe snapshot export —
 *      `SettlementEventDedupe.exportSnapshot()` over a fixed
 *      1,001-entry dedupe (1,000 live ids plus one entry aged
 *      exactly to the TTL boundary, so it is excluded) under a
 *      stepped fixed injected clock (see the export fixture
 *      below for its composition and the hand-written
 *      expectations). This is the shutdown path a settlement
 *      receiver runs to persist its dedupe window before a
 *      restart: live-entry filtering plus the detached
 *      `{ v: 1, entries }` copy, on every call. The exported
 *      snapshot is checked against hand-written expectations
 *      (envelope version, exactly the 1,000 live entries in
 *      record order with their pinned first-seen timestamps,
 *      the expired entry absent) on every iteration, and a
 *      detached-copy mutation plus the empty-store export are
 *      pinned once, outside the timed loop. Group 17 measures
 *      only the restore direction, so this export cost was
 *      previously visible only inside the restore fixture's
 *      one-time construction.
 *  39. settlement event dedupe clear —
 *      `SettlementEventDedupe.clear()` on a fresh dedupe rebuilt
 *      on every iteration (see the dedupe clear fixture
 *      below): 1,000 fixed ids recorded under an injected
 *      fixed clock, plus one duplicate hit on the first id,
 *      so the counters about to be zeroed are non-trivial
 *      (`{ size: 1,000, hits: 1, misses: 1,000, evictions: 0 }`).
 *      This is the window-reset path a receiver pays on key
 *      rotation, for test isolation, or for a deliberate
 *      dedupe-window reset: drop every tracked id and zero
 *      all three observability counters in one call. `clear()`
 *      mutates the store, so no instance can be reused — every
 *      timed iteration rebuilds the whole fixture first, and
 *      the reported numbers therefore include the fixture-
 *      rebuild cost (prefill plus clear), a conservative floor
 *      for the pure clear cost, not the pure cost itself (the
 *      same accounting the watchdog-execution rows use). One
 *      timed pass is one rebuild + one clear + the post-clear
 *      self-checks; its per-iteration self-check pins the size
 *      and every counter at zero right after the clear, and
 *      pins that the first id records as a new event again
 *      (counters re-accumulating from zero). Outside the timed
 *      loop, clearing an empty dedupe is pinned as a harmless
 *      no-op. No network, no randomness, and no wall clock:
 *      the clear clock is fixed.
 *  40. settlement event dedupe stats —
 *      `SettlementEventDedupe.stats()` on a fixed dedupe
 *      (see the dedupe stats fixture below): 7 ids recorded
 *      under an injectable clock that advances only during
 *      fixture construction, with a 60-second TTL and a
 *      capacity of 6 — one id is LRU-evicted during
 *      construction, one id sits expired in the map at the
 *      stats instant, and 5 ids are live, with the counters
 *      pinned at 1 hit / 7 misses / 1 eviction from the
 *      construction script. This is the observability
 *      snapshot a receiver's monitoring polls on every tick:
 *      traverse the map counting only the live entries
 *      against the store's own clock, then copy the three
 *      counters into a detached object. Its cost was
 *      previously invisible inside the checkAndRecord /
 *      restore rows (those paths read `stats()` only as a
 *      fixture self-check, never as the timed object). One
 *      timed pass is one full `stats()` call; its
 *      per-iteration self-check pins the snapshot to the
 *      hand-written expectation (`{ size: 5, hits: 1,
 *      misses: 7, evictions: 1 }` — size counts only the
 *      live ids, so the expired id still sitting in the map
 *      is excluded). Outside the timed loop, a mutated
 *      detached snapshot is pinned to leave a re-read
 *      unchanged, and an empty dedupe is pinned to report
 *      all-zero stats. No network, no randomness, and no
 *      wall clock after fixture construction: the stats
 *      clock is fixed.
 *  41. quorum snapshot export — `snapshot()` on the fixed
 *      9-signer / threshold-5 quorum carrying 7 recorded
 *      approvals (dao-1..dao-7, one second apart on a stepped
 *      fixed clock starting at BASE_MS — the same shape the
 *      restore fixture in group 14 persists), checked against
 *      hand-pinned expectations on every iteration (the
 *      `{ v: 1, ... }` envelope in its pinned key order,
 *      threshold 5, the 9 signers in config order, no
 *      `maxApprovalAgeMs` key, and the 7 approval entries in
 *      record order with their pinned canonical timestamps).
 *      This is the checkpoint export an arbitration service
 *      pays on every persist: group 14 measures only the
 *      restore direction, so this export cost was previously
 *      visible only as one fixture-construction call.
 *      `snapshot()` is pure, so the same source quorum is
 *      re-exported on every iteration. Outside the timed
 *      loop, a detached-copy mutation is pinned to leave a
 *      re-export unchanged, and the export pushed through a
 *      JSON round-trip is pinned to restore via
 *      `restoreQuorum` into a quorum equivalent to the
 *      group-14 fixture (cross-checked against its persisted
 *      snapshot byte-for-byte).
 *  42. quorum approval expiry — the counting views
 *      (`approvalCount()` / `hasQuorum()` / `approvals()`)
 *      of a fresh 5/9 quorum configured with
 *      `maxApprovalAgeMs` (a 60-second window) on an
 *      advancing injected clock, on every iteration:
 *      approvals are recorded staggered (dao-1 at BASE,
 *      dao-2 at BASE + 30s, dao-3..dao-5 at BASE + 60s) and
 *      the views are checked against hand-pinned
 *      expectations at every pinned instant — all five
 *      count with dao-1 exactly at the inclusive boundary
 *      (age == window), then dao-1 expires one millisecond
 *      later (4 counted), dao-2 sits exactly at the
 *      boundary at BASE + 90s (still 4), then expires too
 *      (3 counted) — while `approvalLog()` keeps all 5
 *      entries at every instant (expiry never deletes).
 *      The two expired signers then re-approve and restore
 *      the quorum (5 counted, re-approved signers last in
 *      `approvals()` order, log grown to 7). This is the
 *      freshness cost a long-running arbitration pays on
 *      every quorum poll; the other quorum rows never set
 *      an expiry window, so the age filtering was
 *      previously unmeasured. Outside the timed loop, a
 *      probe pins that a fully expired quorum still holds
 *      its complete audit log and that re-approving one
 *      expired signer restores exactly its count with the
 *      fresh timestamp appended. No network, no
 *      randomness, and no wall clock: the clock is
 *      injected and only ever set to pinned instants.
 *  43. settlement webhook secret-rotation verification —
 *      `verifySettlementWebhook` with the rotation candidate
 *      set `{ secrets: [newSecret, oldSecret] }` over the
 *      fixed webhook fixture (signed with the OLD secret at
 *      the fixed `WEBHOOK_NOW` / `WEBHOOK_EVENT_ID`, so the
 *      matching candidate is the SECOND one tried) on every
 *      iteration, checked to return exactly `true` on every
 *      iteration. This is the steady-state receiver cost
 *      inside a rotation window: every delivery pays one
 *      failed HMAC trial before the match, a cost the
 *      single-secret verify row (group 4) never exercises.
 *      Outside the timed loop, a candidate pair in which
 *      neither secret matches is pinned to return `false`
 *      (all-mismatch fails closed, no throw), and an empty
 *      `secrets` array is pinned to throw the exact
 *      configuration error. No network, no randomness, and
 *      no wall clock: the signed fixture is built once from
 *      pinned secret / timestamp / eventId.
 *  44. keyed audit-chain verification — `verifyHistoryChain`
 *      with the pinned `auditKey` over a fixed 4-entry history
 *      produced by an escrow constructed with that key (the
 *      same lifecycle, id, and fixed dispatch timestamps as
 *      the unkeyed `historyFixture`, so the two chains differ
 *      only in their hash function: HMAC-SHA256 instead of
 *      plain SHA-256), checked to return exactly `true` on
 *      every iteration, with the genesis link and every
 *      successor link pinned on every iteration as well.
 *      This is the tamper-evidence check a holder of a keyed
 *      audit log pays per escrow; the unkeyed verify row
 *      (group 2) never exercises the HMAC form. Outside the
 *      timed loop, a wrong key is pinned to return `false`,
 *      verification with no key is pinned to return `false`
 *      (the two modes fail closed against each other), and a
 *      detached tampered copy (the middle entry gaining a
 *      note it never carried) is pinned to return `false`
 *      under the correct key. No network, no randomness, and
 *      no wall clock: the keyed fixture is built once from
 *      the pinned key and pinned dispatch timestamps.
 *  45. settlement webhook maxAgeMs freshness verification —
 *      `verifySettlementWebhook` with
 *      `{ secrets: [secret], maxAgeMs, now }` over the fixed
 *      webhook fixture (signed at the fixed `WEBHOOK_NOW`,
 *      so its payload `at` is pinned; the injected `now` is
 *      pinned at `at + 120s` and the window at 300,000 ms,
 *      so the payload is inside the window) on every
 *      iteration, checked to return exactly `true` on every
 *      iteration. This is the steady-state receiver cost of
 *      the opt-in replay bound: the signature is checked
 *      first and the freshness gate runs only after a match,
 *      a cost the plain and rotation verify rows never
 *      exercise (neither sets a window). Outside the timed
 *      loop, an over-age payload (injected `now` at
 *      `at + maxAgeMs + 1`) is pinned to return `false`, a
 *      payload aged exactly to the boundary
 *      (`now - at == maxAgeMs`, inclusive) is pinned to
 *      still return `true`, and an illegal `maxAgeMs`
 *      (-1) is pinned to throw the exact configuration
 *      error. No network, no randomness, and no wall
 *      clock: the signed fixture is built once from pinned
 *      secret / timestamp / eventId and every freshness
 *      instant is injected.
 *  46. settlement webhook maxFutureSkewMs future-skew
 *      verification — `verifySettlementWebhook` with
 *      `{ secrets: [secret], maxFutureSkewMs, now }` over
 *      the fixed webhook fixture (signed at the fixed
 *      `WEBHOOK_NOW`, so its payload `at` is pinned; the
 *      injected `now` is pinned at `at - 120s` and the
 *      skew window at 300,000 ms, so the payload sits
 *      120 s in the future, inside the window) on every
 *      iteration, checked to return exactly `true` on
 *      every iteration. This is the future side of the
 *      two-sided freshness window: `maxAgeMs` alone never
 *      rejects a future timestamp (a negative age always
 *      passes), so the plain, rotation, and maxAgeMs
 *      verify rows never exercise this bound. Outside the
 *      timed loop, an over-skew payload (injected `now`
 *      at `at - maxFutureSkewMs - 1`) is pinned to return
 *      `false`, a payload skewed exactly to the boundary
 *      (`at - now == maxFutureSkewMs`, inclusive) is
 *      pinned to still return `true`, both bounds set
 *      together are pinned to reject on each side (a
 *      future-side rejection while the age side passes,
 *      and an age-side rejection while the skew side
 *      passes, with a payload inside both windows still
 *      verifying), and an illegal `maxFutureSkewMs` (-1)
 *      is pinned to throw the exact configuration error.
 *      No network, no randomness, and no wall clock: the
 *      signed fixture is built once from pinned secret /
 *      timestamp / eventId and every freshness instant
 *      is injected.
 *  47. settlement webhook pre-aborted delivery —
 *      `deliverSettlementWebhook` with a pre-aborted
 *      `AbortSignal` (`signal` already aborted before the
 *      call) over the fixed webhook fixture, through a
 *      counting fake `fetch` installed on `globalThis`,
 *      checked on every iteration to reject with the exact
 *      error `webhook delivery aborted` and to leave the
 *      fetch call count at exactly zero. This is the
 *      deterministic fail-fast guard a caller relies on
 *      when it cancels before dispatch: the aborted check
 *      runs before any request is made, so the pre-aborted
 *      form pays no network cost at all — a cost the
 *      single-target delivery row (group 34) never
 *      exercises, because its signal is never set. Outside
 *      the timed loop, a non-`AbortSignal` `signal` value
 *      is pinned to throw its exact configuration error
 *      before any request, and a signal that never aborts
 *      is pinned to leave the normal delivery path
 *      untouched (`{ status: 200, attempts: 1 }` after
 *      exactly one fetch). No network, no randomness, no
 *      real waiting, and no wall clock: the fake fetch
 *      answers 200 immediately and is never reached on the
 *      timed path.
 *  48. settlement webhook `maxRetryDelayMs` retry-delay
 *      clamp delivery — `deliverSettlementWebhook` with
 *      `maxRetryDelayMs: 0` over the fixed webhook fixture,
 *      through a fake `fetch` installed on `globalThis`
 *      that answers 429 with `Retry-After: 31536000`
 *      (a one-year hint, in seconds) on the first call of
 *      each iteration and 200 on the second, checked on
 *      every iteration to resolve to exactly
 *      `{ status: 200, attempts: 2 }` after exactly two
 *      fetch calls. The hint is clamped with
 *      `Math.min(hinted, maxRetryDelayMs)` before the
 *      retry sleep, so the cap of 0 turns the year-long
 *      hint into an immediate retry: this is the guard
 *      that keeps a faulty or hostile server from
 *      stalling a settlement delivery for a year — a
 *      cost the plain single-target delivery row never
 *      exercises, because its endpoint never answers
 *      429. Outside the timed loop, an illegal
 *      `maxRetryDelayMs` (-1) is pinned to throw its
 *      exact configuration error before any request, and
 *      a hint-less 500-then-200 script is pinned to keep
 *      the exponential-backoff fallback shape
 *      (`{ status: 200, attempts: 2 }`, backoffMs 0 so no
 *      real waiting). No network, no randomness, no real
 *      sleep, and no wall clock: the clamped wait is
 *      exactly 0 ms and every other wait is pinned to 0.
 *  49. verify-evidence gate dispatch — `dispatch("VERIFY_PASS")`
 *      on a fresh escrow constructed with
 *      `requireVerifyEvidence: true` and driven to
 *      MILESTONE_SUBMITTED on fixed timestamps (FUND of the
 *      golden 10,630 at BASE, SUBMIT_MILESTONE at BASE + 1s),
 *      then verified with the pinned evidence reference at
 *      BASE + 2s. This is the security gate that makes an
 *      evidence-free VERIFY_PASS impossible when the flag is
 *      on: the library records the caller's evidence claim
 *      verbatim on the audit entry but does NOT verify the
 *      oracle attestation behind it (honest limit, pinned in
 *      the demo and SECURITY.md). The strict escrow is
 *      rebuilt on every iteration because dispatch mutates
 *      it, so the rebuild cost is inside the timed region.
 *      Every iteration checks the state advances to VERIFIED
 *      and the history grows by exactly one entry (2 -> 3),
 *      whose VERIFY_PASS entry carries the pinned evidence
 *      verbatim. Outside the timed loop: an evidence-free
 *      VERIFY_PASS on the strict escrow is pinned to throw
 *      the exact gate error and to leave state and history
 *      unchanged entry for entry, after which the same
 *      escrow passes with evidence; a default escrow (flag
 *      off) is pinned to keep the pre-gate behavior (an
 *      evidence-free VERIFY_PASS succeeds and its entry
 *      carries no evidence field); and a non-boolean
 *      `requireVerifyEvidence` value is pinned to throw its
 *      exact constructor configuration error. Fixed
 *      timestamps, no network, no randomness, no wall clock.
 *  50. deposit-cap funding — two `dispatch("FUND")` calls
 *      on a fresh escrow constructed with
 *      `maxDeposit: 10630` (the golden deposit as the cap)
 *      on fixed timestamps: an initial FUND of 7,000 at
 *      BASE and a 3,630 top-up at BASE + 1s, landing the
 *      locked total exactly on the cap. This is the
 *      payments risk control that keeps a runaway or
 *      mistaken funding from locking more than the agreed
 *      ceiling: the cap is checked against the running
 *      funded total (every FUND amount, top-ups included)
 *      before anything is appended, so a capped-out FUND
 *      leaves no audit residue — a cost the plain dispatch
 *      row (group 1) never exercises, because its escrow
 *      carries no cap. The capped escrow is rebuilt on
 *      every iteration because dispatch mutates it, so the
 *      rebuild cost is inside the timed region. Every
 *      iteration checks the state is FUNDED, the history
 *      holds exactly two entries, and the two entries
 *      carry the pinned amounts summing to the cap.
 *      Outside the timed loop: a FUND one cent over the
 *      cap is pinned to throw the exact cap error and to
 *      leave state and history unchanged entry for entry;
 *      a FUND without an amount is pinned to stay
 *      uncapped even at the cap (it carries no money and
 *      contributes nothing to the locked total, so a
 *      later one-cent FUND still reports the same locked
 *      total); and an escrow without the option is
 *      pinned to keep the pre-cap behavior (two very
 *      large FUNDs accepted). Fixed timestamps, no
 *      network, no randomness, no wall clock.
 *  51. optimistic-concurrency dispatch — `dispatch("VERIFY_PASS")`
 *      with `expectedSeq: 2` on a fresh escrow driven to
 *      MILESTONE_SUBMITTED on fixed timestamps (FUND of the
 *      golden 10,630 at BASE, SUBMIT_MILESTONE at BASE + 1s,
 *      so the history holds exactly 2 entries). This is the
 *      guard that makes a write based on a stale snapshot
 *      fail loudly with `dispatch conflict: …` instead of
 *      silently advancing a state the writer never saw: the
 *      guard runs before every other dispatch validation, so
 *      a conflict changes nothing. The guarded escrow is
 *      rebuilt on every iteration because dispatch mutates
 *      it, so the rebuild cost is inside the timed region.
 *      Every iteration checks the state advances to VERIFIED
 *      and the history grows by exactly one entry (2 -> 3),
 *      whose VERIFY_PASS entry is pinned field for field.
 *      Outside the timed loop: a stale `expectedSeq` is
 *      pinned to throw the exact conflict error and to leave
 *      state and history unchanged entry for entry; an
 *      empty-history escrow is pinned to advance with
 *      `expectedSeq: 0`; illegal values (-1 and 1.5) are
 *      pinned to their exact configuration errors; and a
 *      dispatch without `expectedSeq` is pinned to keep the
 *      pre-guard behavior. Fixed timestamps, no network, no
 *      randomness, no wall clock.
 *  52. settlement webhook `timeoutMs` timeout delivery —
 *      `deliverSettlementWebhook` with `timeoutMs: 10` and
 *      `retries: 0` over the fixed webhook fixture, through
 *      a hanging fake `fetch` installed on `globalThis`
 *      that only ever rejects when its request signal
 *      aborts, checked on every iteration to reject with
 *      the exact error `webhook delivery to
 *      https://settlement.example.com/hooks/settlement
 *      failed after 1 attempt: webhook delivery timed out
 *      after 10ms` after exactly one fetch call. This is
 *      the per-attempt bound that ends a delivery to an
 *      endpoint that never answers — a cost the plain
 *      single-target delivery row never exercises, because
 *      its endpoint answers 200 immediately. Outside the
 *      timed loop, an illegal `timeoutMs` (0) is pinned to
 *      throw its exact configuration error before any
 *      request (zero fetch calls), and a generous
 *      `timeoutMs` (5000) over an immediately-200 fake is
 *      pinned to keep the normal success shape
 *      (`{ status: 200, attempts: 1 }` after exactly one
 *      fetch). Honest limit: the timeout wait itself is
 *      the object under test and is the pinned short
 *      10 ms — no elapsed-time (wall-clock) assertion is
 *      made anywhere. No network and no randomness: the
 *      hanging fake is installed on `globalThis` for this
 *      path and every other fake answers immediately.
 *  53. settlement report release path — `buildSettlementReport`
 *      over the fixed released history (same fixture as group 3)
 *      on every iteration, checked for outcome `released` and
 *      `releasePath` verbatim `VERIFY_PASS → RELEASE` on every
 *      iteration; the rendered outcome line
 *      `Outcome: released (via VERIFY_PASS → RELEASE)` is pinned
 *      once outside the timed loop. This is
 *      the settlement-path provenance a reconciliation reader
 *      routes on — how the release was reached — previously
 *      visible only as one field inside the plain report row.
 *      Outside the timed loop: a refunded report is pinned to
 *      carry no `releasePath` field at all, its webhook
 *      serialization is pinned to contain no `releasePath`
 *      key, and the released webhook's key order is pinned to
 *      the canonical order (releasePath between outcome and
 *      deposit). Fixed timestamps, no network, no randomness.
 *  54. settlement webhook fan-out per-endpoint `timeoutMs` override
 *      — `deliverSettlementWebhookToMany()` to 3 fixed endpoints
 *      where one endpoint pins its own tiny `timeoutMs` (10 ms,
 *      retries 0) and hangs — the fake `fetch` installed on
 *      `globalThis` only rejects its request when the per-attempt
 *      timer aborts — while the other two answer 200 immediately
 *      under the call-level `timeoutMs: 5000`. Every iteration
 *      checks the results keep input order, the slow endpoint
 *      fails with the pinned timeout text and `attempts: 1`, and
 *      the two fast endpoints keep the normal success shape. This
 *      is the per-endpoint timeout isolation the plain fan-out row
 *      never exercises: the override fails only its own endpoint
 *      and never slows or fails the others. Outside the timed
 *      loop, an illegal per-endpoint `timeoutMs` (0) is pinned to
 *      fail only its own endpoint with the exact configuration
 *      error and `attempts` 0 (zero fetch calls), and the same
 *      three endpoints without overrides are pinned to keep the
 *      normal fan-out success shape. Honest limit: the timeout
 *      wait itself is the object under test at the pinned short
 *      10 ms — no elapsed-time assertion is made anywhere. No
 *      network, no randomness.
 *  55. settlement report audit time window — `buildSettlementReport`
 *      over the fixed released history (same fixture as group 3)
 *      on every iteration, checked field for field against
 *      hand-pinned expectations: `eventCount` 4,
 *      `firstEventAt`/`lastEventAt` verbatim
 *      `2026-01-01T00:00:00.000Z`/`2026-01-01T00:00:03.000Z` — the
 *      per-report audit provenance a reconciliation reader uses
 *      to bound the history slice the figures were derived from —
 *      previously visible only as three unchecked fields inside
 *      the plain report row. Outside the timed loop: the golden
 *      released report's rendered `Audit:` line is pinned word
 *      for word, and the degenerate empty-history shape
 *      (`eventCount` 0, no `firstEventAt`/`lastEventAt` at all —
 *      the public API fail-fasts on empty histories by design, so
 *      the shape is pinned via a hand-built report object) is
 *      pinned to render exactly `Audit: 0 events` with the arrow
 *      span omitted. Fixed timestamps, no network, no randomness.
 *
 *  56. idempotency-key dispatch — `dispatch` with `idempotencyKey`
 *      on a fresh escrow (the payments hot path: FUND with a fresh
 *      key k1 -> FUNDED, the same FUND with k1 again -> the same
 *      state back with the history untouched at exactly 1 entry
 *      — the duplicate is a pure no-op — then SUBMIT_MILESTONE
 *      with a fresh key k2 -> MILESTONE_SUBMITTED, with both k1
 *      dispatches returning the same state, the pinned
 *      SUBMIT_MILESTONE entry checked field for field, and the
 *      hash chain verified on every iteration; outside the timed
 *      loop a key is pinned bound to its first dispatch — a
 *      SUBMIT_MILESTONE reusing the FUND key throws a dispatch
 *      conflict and leaves the history untouched — and a failed
 *      (negative-amount) dispatch is pinned to
 *      consume no key, so the same key retries successfully).
 *      The dedupe lookup the webhook-driven dispatcher pays on
 *      every delivery — hit or miss — previously had no measured
 *      baseline. Fixed timestamps, no network, no randomness.
 *  57. settlement report JSON round-trip import —
 *      `parseSettlementReportJson` over the JSON of the same
 *      fixed golden released report the CSV row renders
 *      (deposit 10,630, released via VERIFY_PASS -> RELEASE,
 *      4 party rows), the import a reconciliation reader pays
 *      for every stored report it reads back — JSON parsing
 *      plus the same structural shape check `renderReportJson`
 *      applies in the other direction. This is the receiving
 *      end of the API/storage hop the export row never
 *      exercises: the export serializes, the import must
 *      re-validate. Every timed iteration re-checks the
 *      parsed report against the golden report (stringified
 *      deep equality — the parsed key order is the JSON
 *      text's own order, which is the export's order) and
 *      re-renders it byte-identically through
 *      `renderReportJson`. Outside the timed loop: a copy
 *      with the `parties` field removed is pinned to throw
 *      the exact import error, and two parses of the same
 *      text are pinned to yield independent object graphs
 *      (mutating one leaves a fresh parse untouched).
 *      Fixed report, no network, no randomness.
 *  58. settlement report CSV round-trip import —
 *      `parseSettlementReportCsv` over the CSV of the same
 *      fixed golden released report the JSON row imports
 *      (deposit 10,630, released via VERIFY_PASS -> RELEASE,
 *      4 party rows), the import a bookkeeping reader pays
 *      for every stored report CSV it reads back — RFC 4180
 *      record parsing plus the structural and TOTAL-row
 *      self-consistency checks `renderReportCsv` applies in
 *      the other direction. This is the receiving end of
 *      the spreadsheet hop the export row never exercises:
 *      the export serializes, the import must re-validate.
 *      Every timed iteration re-checks the parsed subset
 *      field for field against the golden report's
 *      CSV-carried fields (escrowId, outcome, currency when the report carries one,
 *      settlementRef when it carries one, party ledgers, totals, balanced flag) and re-renders it
 *      byte-identically through `renderReportCsv` — the CSV
 *      carries only that subset, so the check is subset
 *      equality plus byte-identical re-render, not equality
 *      against the full report. Outside the timed loop: a
 *      copy whose TOTAL inflow is 1 higher than the party-row
 *      sum is pinned to throw the exact import error, and two
 *      parses of the same text are pinned to yield
 *      independent object graphs (mutating one leaves a fresh
 *      parse untouched). Fixed report, no network, no
 *      randomness.
 *  59. settlement report JSON rendering —
 *      `renderReportJson` over the same fixed golden released
 *      report the CSV row renders (deposit 10,630, released
 *      via VERIFY_PASS -> RELEASE, 4 party rows), the export
 *      an API/storage caller pays for every report it
 *      stores — the structural shape check plus
 *      `JSON.stringify`, with amounts kept as numbers, not
 *      two-decimal text. Every timed iteration re-checks
 *      the parsed JSON against the golden report's amount
 *      fields (escrowId, outcome, releasePath, deposit
 *      breakdown, party ledgers, totals, balanced flag,
 *      eventCount) and pins the numeric (not string) form
 *      of the creator inflow. Outside the timed loop: a
 *      copy with a non-finite creator inflow is pinned to
 *      throw the exact render error, so no `Infinity`
 *      literal ever reaches a stored document. Fixed
 *      report, no network, no randomness.
 *  60. dispatch rolePolicy RBAC — `dispatch("ARBITRATE_RELEASE")`
 *      on a fresh DISPUTED escrow built with
 *      `rolePolicy: { ARBITRATE_RELEASE: ["moderator"] }`
 *      (FUND of the golden 10,630 at BASE, DISPUTE at
 *      BASE + 1s). This is the per-dispatch allowlist check
 *      every gated arbitration pays — the policy lookup, the
 *      actor comparison, and the hash-chained audit append
 *      that only an allowlisted actor may trigger — previously
 *      visible only inside the dispatchArbitration numbers,
 *      which run with no policy at all. Every timed
 *      iteration rebuilds the escrow (dispatch mutates it),
 *      then pins both halves of the contract: a
 *      "contributor" dispatch throws the exact
 *      `actor not authorized for ARBITRATE_RELEASE` error
 *      and leaves the history at exactly 2 entries, and the
 *      "moderator" dispatch then succeeds to RELEASED with
 *      exactly one appended entry pinned field for field
 *      (seq 3, ARBITRATE_RELEASE, DISPUTED -> RELEASED,
 *      at BASE + 2s, actor "moderator") and an intact hash
 *      chain. Outside the timed loop, an actor-less dispatch
 *      is pinned to the exact policy-requires-an-actor error
 *      with the history untouched, and the same escrow then
 *      still arbitrates with "moderator". Fixed timestamps,
 *      no network, no randomness.
 *
 *  61. settlement webhook fan-out limits — `deliverSettlementWebhookToMany()`
 *      with the #630 `maxEndpoints` / `overallDeadlineMs` guards: every
 *      timed iteration runs both halves of the contract — a 3-endpoint
 *      batch under `maxEndpoints: 2` throws the pinned cap error before
 *      any request (0 fetch calls), and a fast + hanging pair under a
 *      bench-local `overallDeadlineMs: 50` (10,000 ms per-attempt timeout,
 *      retries 0) keeps the fast result `{ok: true, attempts: 1,
 *      status: 200}` while the hanging endpoint reports the pinned
 *      deadline error after exactly 1 attempt, aggregate delivered 1 /
 *      failed 1 with `deadlineExceeded: true`. The 50 ms value is
 *      bench-local (the fake fetch answers in microseconds, so it
 *      still proves the deadline — not the per-attempt timeout —
 *      stops the call, without adding ~5 minutes of pure waiting to
 *      the 3,000-iteration loop); the 100 ms semantics are pinned by
 *      the #630 unit tests and the #649 demo segment. Outside the
 *      timed loop, an invalid `maxEndpoints: 0` is pinned to the
 *      exact configuration error with zero fetch calls, and a
 *      cap-equal 2-endpoint batch is pinned to deliver both with
 *      `deadlineExceeded: false`. No network, no randomness, and
 *      no elapsed-time assertion anywhere (the deadline wait is
 *      the object under test).
 *
 *  62. settlement webhook delivery headers — `deliverSettlementWebhook()`
 *      to a real loopback HTTP server (not a fake fetch): the server
 *      answers 500 on the first attempt of each delivery and 200 on
 *      the retry, and every timed iteration pins that both attempts
 *      carry `X-Event-Id` and `Idempotency-Key` equal to the body
 *      `eventId`, identical across the retry, with the signed body
 *      and `X-Signature` unchanged. Outside the timed loop, a
 *      forged header value is pinned not to break body verification
 *      (the headers are transport hints, not signature-covered — a
 *      receiver must trust the verified body `eventId`, never the
 *      header), and a body with a mutated `eventId` is pinned to
 *      fail verification (the signature does cover the body
 *      `eventId`). Loopback http needs `allowInsecureHttp: true`;
 *      backoffMs 0 keeps the retry immediate. No randomness, no
 *      elapsed-time assertion.
 *
 *  63. settlement webhook jitterMs backoff — `deliverSettlementWebhook()`
 *      with `jitterMs` over a 500 / 500 / 200 script through a fake
 *      fetch (backoffMs 100, retries 2): one timed pass is two
 *      deliveries — the jittered script, whose two backoff waits must
 *      land inside [100, 1100] and [200, 1200] (the exponential bases
 *      100 * 2^0 and 100 * 2^1 plus a uniform `Math.random() * 1000`
 *      spread), and the zero-jitter control, whose waits must be
 *      exactly [100, 200]. The delivery layer exposes no sleep
 *      injection, so the waits are recorded by a `setTimeout` wrapper
 *      installed for each delivery only (the same technique the
 *      #679 demo segment uses): it keeps only timers created inside
 *      `sleepAbortable` — identified by their creation stack — and
 *      shortens those timers to 0 ms, so the row measures the
 *      jittered delivery logic, not a wall-clock backoff, and no
 *      elapsed-time assertion is made anywhere. The wrapper is
 *      restored after every delivery, so no other bench row's timers
 *      are touched. Outside the timed loop, a deterministic probe
 *      stubs `Math.random` to the fixed sequence [0, 0.5] and pins
 *      the jittered waits to exactly [100, 700] (100 + 0 * 1000,
 *      then 200 + 0.5 * 1000), proving the spread is applied per
 *      attempt on top of the exponential base, and the zero-jitter
 *      waits to exactly [100, 200], proving the random source is
 *      never consulted when jitter is off; the stub is restored and
 *      the restore itself is asserted. The timed loop asserts
 *      intervals only, never exact values, because with live
 *      `Math.random` an exact wait is unknowable in advance.
 *
 *  64. settlement webhook fan-out jitterMs — `deliverSettlementWebhookToMany()`
 *      with call-level `jitterMs` over 4 fixed endpoints: one flaky
 *      endpoint on a 500 / 500 / 200 script (backoffMs 100, retries 2)
 *      plus three endpoints answering 200 immediately. One timed pass
 *      is two fan-outs — the jittered fan-out, whose only two backoff
 *      waits (the flaky endpoint's, the healthy endpoints never sleep)
 *      must land inside [100, 1100] and [200, 1200], and the
 *      zero-jitter control, whose waits must be exactly [100, 200].
 *      This is the combination the plain fan-out row (#8) and the
 *      single-target jitter row (#63) never exercise together: the
 *      fan-out must not serialize, drop, or cross-wire the flaky
 *      endpoint's jittered retries, and the healthy endpoints must
 *      still deliver on their first attempt while the flaky one
 *      backs off. The waits are recorded with the same `setTimeout`
 *      wrapper as #63 (only timers created inside `sleepAbortable`
 *      count, shortened to 0 ms, wrapper restored after every
 *      fan-out), so the row measures fan-out + jitter logic, not a
 *      wall-clock backoff, and no elapsed-time assertion is made
 *      anywhere. Every timed iteration also pins the aggregate
 *      (delivered 4 / failed 0), per-endpoint results in input order
 *      (flaky attempts 3 / status 200, healthy attempts 1 / status
 *      200), per-endpoint fetch call counts (3 / 1 / 1 / 1), and
 *      that each endpoint's copy verifies under its own secret.
 *      Outside the timed loop, a deterministic probe stubs
 *      `Math.random` to [0, 0.5] and pins the jittered waits to
 *      exactly [100, 700] and the zero-jitter waits to exactly
 *      [100, 200], with the stub's restore asserted.
 *
 *  65. settlement webhook fan-out maxRetryDelayMs —
 *      `deliverSettlementWebhookToMany()` with a call-level
 *      `maxRetryDelayMs` of 50 over 4 fixed endpoints: one
 *      rate-limited endpoint answering 429 with
 *      `Retry-After: 31536000` (a one-year hint, in seconds) on
 *      its first attempt and 200 on the retry, plus three
 *      endpoints answering 200 immediately. This is the
 *      combination the plain fan-out row (#8), the fan-out
 *      jitter row (#64), and the single-target clamp row (#48)
 *      never exercise together: the fan-out must pass the
 *      call-level cap through to the per-endpoint delivery, so
 *      the runaway hint is clamped to exactly 50 ms for the
 *      hinted endpoint only. Every timed iteration pins the
 *      aggregate (delivered 4 / failed 0), per-endpoint results
 *      in input order (hinted attempts 2 / status 200, healthy
 *      attempts 1 / status 200), per-endpoint fetch call counts
 *      (2 / 1 / 1 / 1), and exactly one recorded backoff wait
 *      equal to the 50 ms cap (the healthy endpoints never
 *      sleep). The wait is recorded with the same `setTimeout`
 *      wrapper as #63/#64 (only timers created inside
 *      `sleepAbortable` count, shortened to 0 ms, wrapper
 *      restored after every fan-out), so the row measures
 *      fan-out + clamp logic, not a wall-clock backoff, and no
 *      elapsed-time assertion is made anywhere. Outside the
 *      timed loop, every endpoint's copy is verified under its
 *      own secret, and an illegal call-level cap (-1) is pinned
 *      to its exact configuration error with zero fetch calls.
 *
 *  66. arbitration dispatch x rolePolicy — `dispatchArbitration(escrow, quorum, "release", ...)`
 *      over a DISPUTED escrow whose `rolePolicy` allowlists
 *      `ARBITRATE_RELEASE` to ["moderator"] only, with a
 *      threshold-reached 5/9 quorum. This is the combination
 *      the plain arbitration row (#23, no policy) and the
 *      plain rolePolicy row (#60, a direct `dispatch`, not
 *      `dispatchArbitration`) never exercise together: the
 *      quorum gate and the policy gate must both be paid,
 *      in that order, on the arbitration hot path. Every
 *      timed iteration rebuilds both sides — the escrow via
 *      `Escrow.fromHistory` from its detached 2-entry prefix
 *      (FUND of the golden 10,630 at BASE, then DISPUTE at
 *      BASE + 1s) with the policy installed through the
 *      `fromHistory` opts (a bare history carries no policy
 *      at all, so the opts are the only source), and the
 *      quorum via `runQuorumToThreshold` — so the reported
 *      number INCLUDES that rebuild cost and is a
 *      conservative lower bound on the dispatch-only
 *      throughput, the same accounting the arbitration and
 *      watchdog rows use. One measured op pins both halves
 *      of the contract: a "contributor" arbitration dispatch
 *      throws the exact `actor not authorized for
 *      ARBITRATE_RELEASE` error and leaves the state,
 *      history, and quorum count untouched, and a
 *      "moderator" arbitration dispatch then succeeds to
 *      RELEASED with exactly one appended entry pinned field
 *      for field (seq 3, ARBITRATE_RELEASE, DISPUTED ->
 *      RELEASED, at BASE + 2s, actor "moderator", note
 *      "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]") and an intact hash chain. Outside the
 *      timed loop, a below-threshold quorum with an
 *      unauthorized actor is pinned to the quorum error, not
 *      the policy error, proving the quorum gate runs first.
 *      Fixed timestamps, no network, no randomness.
 *  67. settlement webhook verify x dedupe receiver flow —
 *      `verifySettlementWebhook` + `SettlementEventDedupe.checkAndRecord()`
 *      over the fixed signed webhook. This is the #725 test row's bench
 *      variant: the plain verify rows never touch a dedupe store and the
 *      plain dedupe rows never verify a signature, so neither measures
 *      the receiver order the README documents (verify first, record
 *      only on success). One measured op is three deliveries against a
 *      dedicated dedupe under a fixed injected clock with capacity
 *      100,000 — one measured op records exactly two ids, and warmup +
 *      timed calls total 3,200 ops, so 6,400 live entries stay far under
 *      the cap and nothing expires or is evicted in the timed loop:
 *      a first sighting (genuine body verifies, a per-iteration fresh id
 *      records as new), a redelivery (the same body verifies again, the
 *      same id reports duplicate), and a tampered delivery (the body
 *      with the fixed eventId swapped for a second id fails
 *      verification, so the receiver never reaches the dedupe step —
 *      proven by the genuine body then recording the tampered
 *      delivery's claimed id as still-new). The verify step reuses the
 *      real fixed signed body and its signature; the dedupe step uses
 *      per-iteration synthetic ids standing in for `payload.eventId`,
 *      because the fixed body's own id can only be first-seen once.
 *      Fixed timestamps, no network, no randomness.
 *  68. settlement webhook fan-out x dedupe receiver flow —
 *      `deliverSettlementWebhookToMany()` + per-endpoint
 *      `SettlementEventDedupe.checkAndRecord()`. This is the #741
 *      test row's bench variant and the escrow-side peer of the
 *      dataquest #744 row: the plain fan-out row never touches a
 *      dedupe store and the single-endpoint receiver row never
 *      fans out, so neither measures the receiver order a fan-out
 *      consumer actually pays (verify each endpoint's own copy,
 *      record only on success, per endpoint). One measured op is
 *      two fan-outs of the same fresh eventId to the 4 fixed
 *      endpoints under a fake global fetch (immediate 200, no
 *      network): the first fan-out delivers 4 / fails 0 and every
 *      endpoint's copy verifies under its own secret and records
 *      as a first sighting in that endpoint's own dedupe; the
 *      redelivery delivers 4 / fails 0 again, verifies again, and
 *      reports duplicate on all four dedupes. One measured op
 *      records exactly one id per dedupe, and warmup + timed calls
 *      total 3,200 ops, so 3,200 live entries per dedupe stay far
 *      under the 100,000 cap under a fixed injected clock and
 *      nothing expires or is evicted in the timed loop.
 *      Fixed timestamps, no network, no randomness.
 *  69. watchdog stale-action x subscribe notification —
 *      `actOnStaleEscrows()` with an `EXPIRE`-dispatch action over
 *      fresh rebuilds of the same 100-escrow watchdog batch as
 *      group 16, with one collecting listener subscribed to every
 *      escrow in the batch. This is the #735 test row's bench
 *      variant: the plain stale-action row never pays a
 *      notification, and the plain subscribe row never runs a
 *      watchdog batch, so neither measures the batch EXPIRE +
 *      fan-out cost a watchdog deployment actually pays. One
 *      measured op is one batch action: 70 stale escrows EXPIRE
 *      and exactly 70 notifications arrive, one per acted escrow,
 *      each carrying the appended EXPIRE audit entry field for
 *      field (seq/event/from/to/at) against that escrow's history
 *      tail and the executor's report entry. The fresh-fixture
 *      rebuild cost is inside the timed region, as in group 16.
 *      Outside the timed loop, a notify-only action is pinned to
 *      zero notifications with all 70 stale escrows still acted,
 *      and an unsubscribe-before-the-executor run is pinned to
 *      zero notifications with all 70 still expiring. Fixed
 *      timestamps, no network, no randomness.
 *  70. watchdog deadline-expiry x subscribe notification —
 *      `expireOverdueEscrows()` over fresh rebuilds of the same
 *      100-escrow watchdog batch as group 16, with one collecting
 *      listener subscribed to every escrow in the batch. This is the
 *      #739 test row's bench variant: the plain deadline-expiry row
 *      never pays a notification, and the plain subscribe row never
 *      runs a watchdog batch, so neither measures the batch EXPIRE +
 *      fan-out cost a watchdog deployment actually pays. One
 *      measured op is one batch execution: 40 overdue escrows EXPIRE
 *      and exactly 40 notifications arrive, one per expired escrow,
 *      each carrying the appended EXPIRE audit entry field for
 *      field (seq/event/from/to/at) against that escrow's history
 *      tail and the executor's report entry. The fresh-fixture
 *      rebuild cost is inside the timed region, as in group 16.
 *      Outside the timed loop, a failure-isolated DISPUTED overdue
 *      escrow is pinned to zero notifications with the batch still
 *      expiring the rest, and an unsubscribe-before-the-executor run
 *      is pinned to zero notifications with all 40 still expiring.
 *      Fixed timestamps, no network, no randomness.
 *  71. settlement webhook fan-out x secrets-rotation verify x dedupe
 *      receiver flow — `deliverSettlementWebhookToMany()` + per-endpoint
 *      `verifySettlementWebhook` with a [new, old] candidate list +
 *      per-endpoint `SettlementEventDedupe.checkAndRecord()`. This is
 *      the #765 row: the fan-out x dedupe row never verifies under a
 *      rotation candidate list and the rotation row never fans out or
 *      touches a dedupe store, so neither measures the receiver cost a
 *      fan-out consumer actually pays inside a rotation window
 *      (verify each endpoint's copy against its own [new, old]
 *      candidates — the copy is signed under the old secret, so every
 *      verify pays one failed HMAC trial before the match — and record
 *      only on success, per endpoint). One measured op is two fan-outs
 *      of the same fresh eventId to the 4 fixed rotation endpoints
 *      under a fake global fetch (immediate 200, no network) plus one
 *      tampered-copy probe per endpoint: the first fan-out delivers 4 /
 *      fails 0 and every endpoint's copy verifies under its [new, old]
 *      candidates and records as a first sighting in that endpoint's
 *      own dedupe; the redelivery delivers 4 / fails 0 again, verifies
 *      again, and reports duplicate on all four dedupes; each tampered
 *      copy (that endpoint's fresh eventId swapped for a second id in
 *      the body, signature untouched) fails verification, so the
 *      receiver never reaches the dedupe step — proven by each tampered
 *      id still recording as new afterwards. One measured op records
 *      exactly two ids per dedupe, and warmup + timed calls total 3,200
 *      ops, so 6,400 live entries per dedupe stay far under the 100,000
 *      cap under a fixed injected clock and nothing expires or is
 *      evicted in the timed loop. Fixed timestamps, no network, no
 *      randomness.
 *  72. settlement webhook fan-out limits x dedupe receiver flow —
 *      `deliverSettlementWebhookToMany()` with `maxEndpoints` +
 *      per-endpoint `SettlementEventDedupe.checkAndRecord()`. This is
 *      the #758 test row's bench variant: the plain fan-out limits
 *      row (#61) never touches a dedupe store and the fan-out x
 *      dedupe row (#68) never refuses a batch, so neither measures
 *      the receiver cost a fan-out consumer actually pays when a
 *      batch is refused outright (a refused batch must record
 *      nothing) and when the in-limit batch then delivers. One
 *      measured op is an over-cap batch plus two fan-outs of the
 *      same fresh eventId to the 4 fixed endpoints under a fake
 *      global fetch (immediate 200, no network): the 4-endpoint
 *      batch under `maxEndpoints: 3` throws the pinned cap error
 *      before any request (0 fetch calls), and the refused batch
 *      records nothing — proven by the in-limit first fan-out
 *      recording as a first sighting on all four dedupes, not a
 *      duplicate; the in-limit first fan-out delivers 4 / fails 0
 *      with every endpoint's copy verifying under its own secret
 *      and recording as a first sighting in that endpoint's own
 *      dedupe, and the redelivery delivers 4 / fails 0 again,
 *      verifies again, and reports duplicate on all four dedupes.
 *      One measured op records exactly one id per dedupe, and
 *      warmup + timed calls total 3,200 ops, so 3,200 live entries
 *      per dedupe stay far under the 100,000 cap under a fixed
 *      injected clock and nothing expires or is evicted in the
 *      timed loop. Outside the timed loop, the fixture eventId's
 *      cap / first-sighting / redelivery shapes are pinned once,
 *      and an invalid `maxEndpoints: 0` is pinned to its exact
 *      configuration error with zero fetch calls. Fixed
 *      timestamps, no network, no randomness.
 *  73. settlement batch reports x top-up —
 *      `buildSettlementReports(...)` over a 2-escrow batch. This is
 *      the #695 test row's bench variant: the plain batch row (#5)
 *      never contains a topped-up escrow, so it never exercises
 *      the FUND-summation path a reconciliation job actually pays
 *      when a deposit arrives in two wires. One measured op builds
 *      the batch — a topped-up released escrow (FUND 10000 + 630,
 *      5 entries) plus a single-FUND released control (FUND 5000,
 *      4 entries) — and summarizes the two results for the
 *      balanced check. The per-iteration self-check pins the
 *      top-up report's deposit at 10630 (the FUND sum, not the
 *      first FUND), outcome released, and balanced; the control
 *      report's deposit at 5000 and balanced; and the summary at
 *      totalDeposit / totalInflow / totalOutflow 15630 with
 *      balanced true. Fixed timestamps, no network, no randomness.
 *  74. day-end pipeline — `buildSettlementReports(...)` ->
 *      `buildSettlementWebhooks(...)` ->
 *      `deliverSettlementWebhookToMany(...)`. This is the #809 test
 *      row's bench variant: the batch-report row, the batch-webhook
 *      row, and the fan-out row never ran as one measured op, so the
 *      whole reconciliation job had no steady-state cost row. One
 *      measured op builds the fixed 4-input batch (released /
 *      refunded / released / per-item error), builds its 3 signed
 *      webhooks (bench-batch-event-1..3, error forwarded, no eventId
 *      consumed), then fans each successful report out to the 4
 *      fixed endpoints — 3 settlements x 4 endpoints = 12
 *      first-attempt deliveries through a fake fetch answering 200
 *      immediately. The per-iteration self-check pins each fan-out
 *      at delivered 4 / failed 0 with results in endpoint order
 *      (attempts 1, status 200), exactly 12 fetch calls, each
 *      endpoint's 3 bodies in batch order byte-identical to the
 *      built webhook payloads, and no call carrying the batch's
 *      error escrow; the per-endpoint signature check runs once,
 *      outside the timed loop. Fixed timestamps, no network, no
 *      randomness.
 *  75. refund settlement arithmetic — `settleRefund(inputs)` over 4
 *      fixed representative inputs (the golden 10,630, 1,000, a
 *      large 1,000,000, and a 0.01 cent edge). This is the #862
 *      helper's bench counterpart to the settleRelease netting row:
 *      the release path had a measured cost row while the refund
 *      path — the one a dispute-heavy deployment actually pays —
 *      had none, so the two settlement arithmetics could not be
 *      compared. Every timed iteration checks the sponsor receives
 *      the full deposit, creator / platform / referrer are exactly
 *      0, totalOutflow equals the deposit, and balanced is true;
 *      a negative deposit is pinned once, outside the timed loop,
 *      to throw the exact `deposit must be a finite non-negative
 *      number` error. Pure arithmetic, no state, no network.
 *  76. settlement reconciliation — `reconcileSettlements(reports,
 *      ledger)` over a fixed 3-report / 3-row fixture (one matched,
 *      one report-only, one amount mismatch, plus one ledger-only
 *      row): the #863 helper's bench counterpart to the batch-report
 *      and summary rows, which aggregate what the reports claim but
 *      never pair them against an external ledger, so the cost of
 *      closing that gap in both directions had no measured
 *      baseline. Every timed iteration checks the four group counts
 *      (1 / 1 / 1 / 1), the group ids in input order, the
 *      mismatch's report / ledger amounts (10,630 / 10,000), and
 *      the matched outflow total (10,630); a duplicated ledger id
 *      is pinned once, outside the timed loop, to throw the exact
 *      duplicate-ledger error. Pure pairing, no dispatch, no
 *      network.
 *  77. snapshot comparison — `diffEscrowSnapshots(before, after)`
 *      over a fixed pair of snapshots of one escrow with a long
 *      history (FUND 10,630 plus 20 top-ups of 100, then one more
 *      top-up and a SUBMIT_MILESTONE step): the #858 helper's bench
 *      counterpart — the prefix-extension check canonicalizes every
 *      history entry of the before snapshot on every call, so the
 *      cost of comparing a long audit log had no measured
 *      baseline. Every timed iteration checks the change-key set
 *      (exactly stateChanged + historyAppended), the state
 *      transition FUNDED -> MILESTONE_SUBMITTED, and the appended
 *      seq range 22..23 with the top-up entry first; an identical
 *      pair reporting {} and a rewritten history entry throwing
 *      the exact divergence error are pinned once, outside the
 *      timed loop. Pure comparison, no dispatch, no network.
 *  78. batch filters — `escrowsByState(batch, state)`,
 *      `escrowsByActor(batch, actor)`, `escrowsByEvent(batch,
 *      event)`, and `escrowsBySettlementRef(batch, ref)` over one
 *      fixed mixed batch of 60 escrows
 *      (composition hand-counted in the fixture comment below: 22
 *      FUNDED, 39 ever touched by alice, 6 ever disputed, 55 ever
 *      funded, 5 ever expired, plus multi-entry histories and
 *      actor-less entries). The #843 / #927 helpers previously had
 *      unit tests only, so listing a portfolio by state, by
 *      operator, or by event — the batch reconciliation screen —
 *      had no throughput baseline. All four slices are pure, so
 *      the same batch is re-screened on every iteration and each
 *      result is checked against the hand-counted expected id list
 *      (in batch order) on every iteration; the fail-fast shapes
 *      (unknown state, empty or non-string actor, unknown event)
 *      are pinned once, outside the timed loop. The
 *      settlement-reference slice reuses the same batch: the 6
 *      RELEASED escrows share one fixed settlementRef, so
 *      `escrowsBySettlementRef(batch, ref)` — the reconciliation
 *      screen's "which escrows did this bank transfer settle" —
 *      pins its hand-counted 6-id hit list on every iteration; a
 *      missing ref returning [], the case-sensitive miss, and the
 *      empty-ref fail-fast are pinned once, outside the timed loop.
 *  79. deadline warning — `escrowsApproachingDeadline(batch, withinMs,
 *      now)` over one fixed mixed batch of 14 escrows (deadlines
 *      in-window, exactly at the inclusive upper edge, 1 ms past it,
 *      beyond the window, overdue, due exactly now, and absent;
 *      terminal RELEASED / EXPIRED / REFUNDED escrows with in-window
 *      deadlines; non-terminal DISPUTED / MILESTONE_SUBMITTED /
 *      VERIFIED / CREATED members). The #840 helper previously had
 *      unit tests only, so the "warn before it is too late" screen —
 *      the batch reconciliation screen's deadline nudge — had no
 *      throughput baseline. The helper is pure, so the same batch is
 *      re-screened on every iteration and each result is checked
 *      against the hand-counted hit list (6 ids, in batch order) on
 *      every iteration; the fail-fast shapes (invalid window, invalid
 *      now), the terminal-only batch returning [], and the zero
 *      window returning [] are pinned once, outside the timed loop.
 *  80. next deadline — `nextEscrowDeadline(batch, now)` over one
 *      fixed mixed batch of 10 escrows (future deadlines, a tie for
 *      the earliest, an overdue deadline, one due exactly now, and
 *      an absent deadline; terminal RELEASED / EXPIRED escrows
 *      carrying earlier deadlines; a non-terminal DISPUTED member).
 *      The #834 helper previously had unit tests only, so the
 *      "which escrow comes due next" screen — the scheduler's
 *      single-timer arm — had no throughput baseline. The helper is
 *      pure, so the same batch is re-screened on every iteration
 *      and each result is checked against the hand-pinned winner
 *      (BENCH-NEXT-02 at 2026-06-03T00:00:00.000Z) on every
 *      iteration; the fail-fast shape (invalid `now`), the empty
 *      batch, and the all-excluded batch returning undefined are
 *      pinned once, outside the timed loop.
 *  81. cumulative partial-release settlement — `settlePartialReleases(inputs)`
 *      over one fixed set of 4 representative batches (composition and
 *      hand-computed expectations in the fixture comment below: the
 *      golden 10630 settled in one batch [4252, 6378] at 500 bps, a
 *      mid-size 2000 batch with 25 referral credits, one large-gross
 *      1000000 batch at 250 bps, and one half-cent bps rounding edge).
 *      This is the batch counterpart of the single-tranche row: the
 *      cumulative guard (each tranche checked against the still-locked
 *      balance before it settles) is what stops two individually-legal
 *      releases from over-paying in total, and it had no measured
 *      baseline. Every timed iteration checks each batch's per-tranche
 *      fee / net / remaining and the batch totals against the
 *      hand-written expectations, and re-checks the golden batch's
 *      tranches against the single `settlePartialRelease` helper and
 *      its totals against the single-release split, so the two paths
 *      cannot drift apart. The over-pay refusal ([600, 600] against a
 *      gross of 1000) is pinned once, outside the timed loop, to throw
 *      the exact cumulative error.
 *  82. combined batch filter — `escrowsByFilters(batch, { state,
 *      actor, event })` over the same fixed mixed batch of 60 escrows
 *      the single-axis rows screen (composition hand-counted in the
 *      fixture comment below). The #991 helper previously had unit
 *      tests only, so the patrol query "escrows carol disputed that
 *      are currently DISPUTED" — the three-axis intersection in one
 *      pass, instead of chaining three single-axis filters and
 *      intersecting — had no throughput baseline. One measured op
 *      screens the batch for { state: "DISPUTED", actor: "carol",
 *      event: "DISPUTE" } and pins the hand-counted hit list of 6
 *      ids (all of the DISPUTED group, in batch order) on every
 *      iteration. The backlog's literal combo — FUNDED + DISPUTE —
 *      is pinned once, outside the timed loop, to return []: a
 *      DISPUTE always moves an escrow out of FUNDED, so that slice
 *      is empty by construction (the helper's own JSDoc says so),
 *      and the timed row measures the non-empty intersection
 *      instead.
 *  83. settlement funding aging — `settlementAging(batch, now)` over
 *      one fixed mixed batch of 10 escrows (composition hand-counted
 *      in the fixture comment below: 3 under 7 days, 3 in 7–30 days,
 *      2 over 30 days, 2 never funded — including the pinned 7-day
 *      and 30-day bucket endpoints and the 6-day / 29-day
 *      just-inside cases). The #992 helper previously had unit tests
 *      only, so the finance-ops "chase the stale settlements first"
 *      screen — bucketing the funded, not-yet-settled population by
 *      whole days since its most recent FUND — had no throughput
 *      baseline. The helper is pure, so the same batch is
 *      re-bucketed on every iteration and each result is checked
 *      against the hand-counted bucket contents (ids and ageDays,
 *      in batch order) on every iteration, at fixture build time as
 *      well.
 *  84. settlement webhook outbox — `SettlementWebhookOutbox` (the
 *      failure ledger a gateway keeps for its settlement webhooks),
 *      nine rows over a fixed outbox (`maxAttempts: 3`, injected
 *      fixed clock — see the outbox fixture below): recording one
 *      failure per fresh `(endpoint, eventId)` pair (`recordAttempt`
 *      with the pinned 500 error), driving one pair through the
 *      3-failure dead-letter boundary, listing the pending and
 *      dead-lettered pairs (`pending()` / `deadLetter()` over a
 *      fixed 1,000-pair ledger: 700 pending, 300 dead-lettered),
 *      acknowledging a pending pair clear (`acknowledge`), reading
 *      the observability snapshot (`stats()`) of a fixed 3-pair
 *      ledger — 2 pending at 1 and 2 attempts, 1 dead-lettered at
 *      3, one acknowledged pair cleared — with the snapshot pinned
 *      to `{ size: 3, pending: 2, deadLettered: 1, totalAttempts: 6 }`
 *      on every iteration,
 *      exporting that 1,000-pair ledger (`exportSnapshot`),
 *      restoring it from its JSON round-tripped form (`restore`),
 *      and redriving one dead-lettered pair (the settled report's
 *      own webhook event) back to pending at a fixed later clock
 *      and re-delivering its signed webhook through a fake fetch
 *      that answers 200 on the first attempt — the success clearing
 *      the pair, so the ledger ends pending 0, dead letter 0; and
 *      truncating one oversized error to the 1,024-character cap
 *      with its marker (`truncateOutboxError` over a fixed 3-case
 *      corpus: a short error, one exactly at the cap, and a 10 KB
 *      error) — the pure guard `recordAttempt` runs before a
 *      `lastError` enters the failure ledger.
 *      This is the bookkeeping cost every failed webhook delivery
 *      pays — the hot path a gateway hammers on every 500 — and it
 *      previously had unit tests only, no throughput baseline. The
 *      per-iteration self-checks pin the counts and the dead-letter
 *      state exactly where they are cheap to read (the ledger size
 *      after each fresh failure; the pending / dead-letter lists
 *      and their pinned attempts / error / timestamp on the
 *      boundary and list rows), while the full entry-for-entry
 *      ledger comparison runs once, outside the timed loop, and
 *      malformed snapshots are pinned to be rejected by `restore`
 *      once, outside the timed loop. The `stats()` pure-read probe
 *      (the pending / dead-letter lists byte-identical before and
 *      after the call, a mutated detached snapshot leaving a
 *      re-read unchanged, an empty outbox reporting all-zero stats)
 *      and the redrive step (one dead-lettered pair back to pending,
 *      the counts stepping to `{ size: 3, pending: 3,
 *      deadLettered: 0, totalAttempts: 3 }`) run once, outside the
 *      timed loop. No network, no randomness,
 *      and no wall clock: the clock is injected and fixed.
 *  85. signed-snapshot envelopes — `exportSignedSnapshot` /
 *      `restoreSignedSnapshot` on all three HMAC-SHA256 signed
 *      snapshot envelopes (`SettlementEventDedupe` #1010,
 *      `Escrow` #1017, `SettlementWebhookOutbox` #1030), six rows
 *      over the fixtures the unsigned snapshot rows already pin:
 *      the dedupe exports / restores its fixed 1,000-entry
 *      snapshot (ids `bench-restore-0000` ..
 *      `bench-restore-0999` under the fixed restore clock), the
 *      escrow exports / restores the fixed BENCH-001 FUND ->
 *      RELEASED 4-entry chain, and the outbox exports / restores
 *      its fixed 1,000-pair ledger (700 pending, 300
 *      dead-lettered). The restore rows run through the JSON
 *      round-tripped envelope on every iteration — the persisted
 *      form a process reloads at startup — and every
 *      per-iteration self-check pins the restored state against
 *      the hand-written composition (dedupe size 1,000 with the
 *      first / middle / last ids still duplicates, escrow id /
 *      state / 4-entry history entry for entry through the
 *      canonical NDJSON serializer, outbox size / pending /
 *      dead-letter counts with their pinned attempts / error /
 *      timestamp). Outside the timed loop, a tampered envelope
 *      and a wrong secret are pinned to be rejected by each
 *      `restoreSignedSnapshot` with the MAC-mismatch error while
 *      a previously restored instance keeps its state. This is
 *      the restart cost a gateway pays for tamper-evident
 *      persistence — the canonical-JSON + HMAC overhead over the
 *      unsigned snapshot rows — and it previously had unit tests
 *      only, no throughput baseline.
 *  86. settlement-report comparison — `diffSettlementReports(before, after)`
 *      over a fixed pair of reports of one escrow (the golden
 *      released report at 500 bps, re-settled at 600 bps: proFee
 *      531.5 -> 637.8, net 10,098.5 -> 9,992.2, gross 10,630
 *      unchanged; creator and platform nets move, sponsor /
 *      referrer untouched): the #1092 helper's bench counterpart —
 *      the field-by-field cent-exact comparison a day-end
 *      reconciliation pays to answer "what changed between two
 *      settlements of the same escrow" had no measured baseline.
 *      Every timed iteration checks the change-key set (exactly
 *      settlementChanged + partiesChanged), the settlement figures
 *      and the two moved party nets; an identical pair reporting {}
 *      and a cross-escrow pair throwing the exact identity error
 *      are pinned once, outside the timed loop. Pure comparison, no
 *      dispatch, no network.
 *  87. batch-summary rendering — `renderSettlementReportsSummary(summary)`
 *      over the fixed batch-4 summary (3 reports + 1 error: released
 *      2, refunded 1, totals 31,890, UNSPECIFIED currency bucket):
 *      the #1102 plain-text renderer's bench counterpart — the
 *      operator-paste text form of a day-end batch had no measured
 *      baseline. Every timed iteration checks the rendered text
 *      byte-for-byte (all 17 lines in order, figures and the
 *      units line included); the render is pure, the same summary
 *      is re-rendered on every iteration. No network.
 *  88. batch-summary comparison — `diffSettlementReportsSummaries(before, after)`
 *      over a fixed pair of summaries (the batch-4 summary against
 *      the top-up batch-2 summary: total 4 -> 2, reports 3 -> 2,
 *      errors 1 -> 0, refunded 1 -> 0, totals 31,890 -> 15,630,
 *      sponsor / creator / platform ledgers move, referrer untouched,
 *      UNSPECIFIED bucket 3 -> 2 reports, balanced stays true): the
 *      #1101 helper's bench counterpart — the field-by-field
 *      comparison a stored-summary reconciliation pays to answer
 *      "what moved since last night's summary" had no measured
 *      baseline. Every timed iteration checks the change-key set
 *      (exactly the eight moved top-level fields plus partiesChanged
 *      and byCurrencyChanged, with totalRemaining and balanced
 *      absent), the moved figures, and the three moved party ledgers;
 *      an identical pair reporting {} is pinned once, outside the
 *      timed loop. Pure comparison, no dispatch, no network.
 *  89. unreconciled settlements — `unreconciledSettlements(batch)`
 *      over one fixed mixed batch of 10 escrows (composition
 *      hand-counted in the fixture comment below: 2 RELEASED with a
 *      settlementRef, 2 RELEASED without one, 1 arbitration-released,
 *      1 arbitration-refunded, 1 EXPIRED, and 3 in progress — FUNDED,
 *      VERIFIED, DISPUTED). The #1116 helper previously had unit
 *      tests only, so the finance-ops "which releases still need
 *      chasing" screen — the RELEASED escrows whose RELEASE entry
 *      carries no `settlementRef` — had no throughput baseline. The
 *      helper is pure, so the same batch is re-screened on every
 *      iteration and each result is checked against the hand-counted
 *      id list (3 ids, in batch order) on every iteration, at fixture
 *      build time as well; the empty batch returning [] is pinned
 *      once, outside the timed loop.
 *  90. time-travel read — `Escrow.stateAt(time)` over one fixed
 *      64-entry hash-chained history (composition hand-counted in
 *      the fixture comment below: the golden 10,630 funded once,
 *      then 60 top-ups of 1, then SUBMIT_MILESTONE / VERIFY_PASS /
 *      RELEASE). The #1134 read is a linear scan, so its cost grows
 *      with history length — a support-desk "what state was this
 *      escrow in at 15:00?" query had no throughput baseline at a
 *      realistic log size. The query is a pure read, so the same
 *      escrow is re-queried on every iteration and each result is
 *      checked against the hand-pinned mid-history state on every
 *      iteration, at fixture build time as well; the before-first
 *      (CREATED) and after-last (RELEASED) answers, and both
 *      inclusive boundaries, are pinned once, outside the timed loop.
 *  91. quorum signed-snapshot round-trip —
 *      `exportSignedQuorumSnapshot` -> `restoreSignedQuorumSnapshot`
 *      over the fixed 9-signer / threshold-5 quorum carrying 7
 *      recorded approvals (the same group-14 shape the unsigned
 *      quorum snapshot rows use: dao-1..dao-7, one second apart on a
 *      stepped fixed clock): one measured op seals the quorum into
 *      its HMAC-signed envelope and restores it from the JSON
 *      round-tripped persisted form, and each result is checked
 *      against the hand-pinned approvals (7, dao-1..dao-7 in record
 *      order, threshold reached, audit log of 7) on every iteration.
 *      The #1137 envelope's seal/verify cost had no measured
 *      baseline. A tampered envelope and a wrong secret are pinned
 *      to throw the MAC-mismatch error once, outside the timed loop.
 *  92. integer-cents fee calculation — `calculateDepositCents(inputs)`
 *      over a fixed 3-shape corpus that is the exact cents mirror of
 *      the dollar corpus in path 22 (the golden vector in cents, a
 *      complexity-multiplier case, and a large-pool case; composition
 *      and hand-computed `adjustedBaseFeeCents` / `depositCents`
 *      expectations in the fixture comment below). This is the
 *      settlement path's recommended deposit preview — integer cents
 *      end to end, no float-dollar round-trip, one half-up rounding
 *      of the adjusted base fee — previously visible only inside the
 *      settlement numbers. Every timed iteration re-checks each
 *      returned breakdown against its hand-written expectation, and
 *      the ±0¢ agreement with the dollar `calculateDeposit` on the
 *      same inputs is pinned once, outside the timed loop (the cents
 *      expectations are exactly the dollar expectations × 100).
 *      Negative and fractional-cent inputs, the 1e308-scale overflow
 *      (multiplier and pool-plus-base shapes), and the zero-fee
 *      boundary (all fees zero, deposit equals the pool) are pinned
 *      once, outside the timed loop. Note: the implementation has no
 *      `Number.MAX_SAFE_INTEGER` guard — 2^53-scale cent inputs are
 *      accepted, not rejected; the overflow guard is the
 *      non-finite-deposit check, so the out-of-loop pins use the
 *      1e308 shapes the test suite pins, not a 2^53 boundary.
 *  93. settlement webhook requireEventId gate — `verifySettlementWebhook`
 *      with `{ secrets: [secret], requireEventId: true }` over the fixed
 *      webhook fixture (signed at the fixed `WEBHOOK_NOW` with the fixed
 *      `WEBHOOK_EVENT_ID`, so the payload carries a usable dedupe key)
 *      on every iteration, checked to return exactly `true` on every
 *      iteration. This is the steady-state receiver cost of the opt-in
 *      event-id presence gate: the signature is checked first and the
 *      payload's `eventId` is read only after a match (a string body is
 *      JSON-parsed for it), a cost the plain, rotation, and freshness
 *      verify rows never exercise (none sets the gate). Outside the
 *      timed loop, a signed payload built the same way but with
 *      `eventId` stripped before signing is pinned to return `false`
 *      under the gate (fail-closed: a verified signature with no dedupe
 *      key is refused) and to still return `true` without the option
 *      (the legacy signature-only behavior is unchanged). No network, no
 *      randomness, and no wall clock: the signed fixtures are built once
 *      from pinned secret / timestamp / eventId.
 *  94. quorum snapshot comparison — `diffQuorumSnapshots(before, after)`
 *      over a fixed pair of snapshots of the 9-signer / threshold-5
 *      quorum carrying 7 recorded approvals (dao-1..dao-7, one second
 *      apart on a stepped fixed clock): the #1175 helper's bench
 *      counterpart — the charter check compares the threshold, the
 *      signer set, and the approval set on every call, so the cost of
 *      a governance-drift patrol pass over a full approval log had no
 *      measured baseline. The after snapshot moves the threshold to 6
 *      and swaps dao-9 for dao-10 while the 7 approvals sit at the
 *      same fixed timestamps in both, so every timed iteration checks
 *      the change-key set (exactly thresholdChanged + signersChanged
 *      with approvalsChanged false); an identical pair reporting
 *      `{ approvalsChanged: false }` is pinned once, outside the
 *      timed loop. Pure comparison, no dispatch, no network.
 *  95. settlement event dedupe read-only probe —
 *      `SettlementEventDedupe.has()` on a fixed dedupe (see the
 *      dedupe `has` fixture below): capacity 3, 60-second TTL,
 *      2 pre-recorded `eventId`s under an injected fixed clock.
 *      One measured op probes exactly one of the three states in
 *      rotation — a live hit, an unseen id, and the first id read
 *      at exactly one TTL after its first sighting (expired,
 *      reached through the explicit-`now` argument, never by
 *      moving the store's clock) — and self-checks the verdict
 *      on every iteration. This is the check-before-verify step
 *      a receiver pays before spending the signature
 *      verification: the probe itself must not turn an
 *      unverified delivery into a recorded id, a cost the
 *      `checkAndRecord` rows never isolate (they always record).
 *      Outside the timed loop, the three probe states are pinned
 *      once, the stats snapshot is pinned identical before and
 *      after probing, and a scratch dedupe pins that a probed
 *      unseen id still records as a first sighting and a probed
 *      seen id still reports a duplicate. No network, no
 *      randomness, and no wall clock: the probe clock is fixed.
 *  96. quorum signed approval — `approveSigned()` on a fixed
 *      5-signer / threshold-5 quorum with Ed25519 public keys
 *      registered for all five signers (dao-1..dao-5, the same
 *      signers the statement row covers): the key pairs are
 *      generated once, outside the timed loop, and each signer's
 *      canonical statement is pre-signed once with its own key.
 *      One measured op builds a fresh quorum from that fixed
 *      config and collects all five signed votes to the threshold,
 *      calling `hasQuorum()` after each vote — the Ed25519
 *      verification + counting + verified-log cost every
 *      arbitration vote pays. The timed path self-checks the
 *      threshold, the count of 5, and that every audit-log entry
 *      carries `verified: true` on every iteration. Outside the
 *      timed loop, a signature made with the wrong signer's key
 *      is pinned to throw the exact verification error and record
 *      nothing. No network, no randomness in the measured path,
 *      and no wall clock: the quorum clock is fixed.
 *  97. state visit budget dispatch — `dispatch()` on a fixed
 *      escrow with `maxVisitsByState: { FUNDED: 2 }`: FUND of
 *      10,000 at BASE (FUNDED visited 1 of 2), then one milestone
 *      round — SUBMIT_MILESTONE at BASE + 1s and PARTIAL_RELEASE
 *      of 100 at BASE + 2s back to FUNDED (2 of 2). One measured
 *      op is the whole round trip on a fresh escrow (the rebuild
 *      cost is inside the timed region, as in the maxDeposit row),
 *      and self-checks the FUNDED state, `visitCount("FUNDED")`
 *      stepping to 2, and the three pinned history entries on
 *      every iteration. Outside the timed loop, a second round's
 *      PARTIAL_RELEASE is pinned to throw the exact
 *      `state visit budget exhausted: FUNDED already visited 2 of
 *      2 times` error and leave state and history unchanged, an
 *      escrow without the budget is pinned to run three rounds
 *      unimpeded (FUNDED visited 4 times), and a
 *      `toJSON()` / `fromJSON()` round-trip is pinned to keep the
 *      budget and the used count (the restored escrow still
 *      refuses the third re-entry with the same error). No
 *      network, no randomness, and no wall clock: every dispatch
 *      timestamp is fixed.
 *  98. settlement webhook outbox retry — `retrySettlementWebhookOutbox`
 *      over a fresh outbox with three fixed pending pairs (one recorded
 *      500 failure each, `maxAttempts: 3`, injected fixed clock): the
 *      stub `deliverOne` answers 500 on a pair's first re-delivery and
 *      200 on its second, so with `maxRounds: 2, backoffMs: 0,
 *      jitterMs: 0` one measured op runs the whole two-round loop
 *      (the rebuild cost is inside the timed region, as in the
 *      dead-letter and redrive rows) and self-checks the summary
 *      (attempted 6, acknowledged 3, still pending 0, dead letter 0),
 *      the stub's six calls in order (500, 500, 500, then 200, 200,
 *      200), and the empty ledger afterwards, on every iteration.
 *      Outside the timed loop, a `dryRun: true` rehearsal is pinned
 *      to report wouldRetry 1 with attempted 0 and acknowledged 0
 *      and leave the ledger untouched, and a dead-lettered pair is
 *      pinned to never be re-delivered (only the pending pair is
 *      retried, the dead letter stays at attempts 3). No network, no
 *      randomness, and no wall clock: the clock is injected and fixed.
 *  99. history getter (defensive copy, 64 entries) — `get history()`
 *      on the fixed 64-entry RELEASED escrow the `stateAt` row
 *      measures: one measured op is a single getter call, self-checked
 *      on every iteration for exactly 64 entries, seq 1..64, a frozen
 *      array of frozen entries, content byte-identical to the fixture
 *      baseline, and consecutive calls never sharing entry references.
 *      The O(n) copy + per-entry `Object.freeze` tax the
 *      audit-immutability guarantee costs on every read was previously
 *      invisible inside the subscribe / replay / snapshot rows, which
 *      never isolated the getter itself. Outside the timed loop, a
 *      push, a splice, and an entry-field write on the returned
 *      snapshot are pinned to throw, a detached copy mutated
 *      off-timer leaves the internal history untouched, and the
 *      escrow's own hash chain still verifies (`verifyHistoryChain`
 *      true) afterwards — the same assertions the historyFreeze unit
 *      tests pin. No network, no randomness, and no wall clock: the
 *      fixture is built once on fixed timestamps.
 * 100. released-total summation — `releasedAmountFromHistory(history,
 *      escrowId)` over a fixed 4-shape corpus (a two-tranche release
 *      summing to the golden 10,630, a single release of 5,000, a funded
 *      escrow with no release at all, and a PARTIAL_RELEASE recorded
 *      without an amount; composition and hand-pinned totals / error
 *      message in the fixture comment below). This is the audit-trail
 *      scan every settlement report pays per escrow to establish the
 *      paid-out tranche total (and, against the funded total, the
 *      still-locked balance) before any report math runs, previously
 *      visible only inside the `buildSettlementReport` numbers. Every
 *      timed iteration re-checks each returned total against its
 *      hand-written expectation and the fail-fast shape against its
 *      exact hand-written error message.
 * 101. cumulative partial-release settlement in integer cents —
 *      `settlePartialReleasesCents(inputs)` over one fixed set of 4
 *      representative batches in whole cents (composition and
 *      hand-computed expectations in the fixture comment below: the
 *      golden 1,063,000 settled in one batch [425,200, 637,800] at
 *      500 bps, a mid-size 200,000 batch with 2,500 referral credits,
 *      one large-gross 100,000,000 batch at 250 bps with 125,025
 *      credits, and ten 1-cent tranches at 5,000 bps — the #1441
 *      bound-attaining shape). This is the integer-cents counterpart
 *      of the dollar row: the batch settlement the hot path actually
 *      runs — exact `BigInt` fee arithmetic, no float-dollar
 *      round-trip — had no measured baseline. Every timed iteration
 *      checks each batch's per-tranche fee / net / remaining and the
 *      batch totals against the hand-written expectations, re-checks
 *      net conservation (net + fee + credits = released, remaining =
 *      gross - released) on every batch, and pins the ten-tranche
 *      batch's fee exactly 5 cents above the one-shot fee on the
 *      same 10 cents — the floor(n / 2) divergence bound attained,
 *      not just respected. The golden batch's totals against the
 *      dollar `settlePartialReleases` on the same inputs at exactly
 *      x100 (±0¢) and the over-pay refusal ([60,000, 60,000] against
 *      a gross of 100,000) are pinned once, outside the timed loop,
 *      to throw the exact cumulative error.
 * 102. arbitrated-split settlement in integer cents —
 *      `settleArbitrationSplitCents(inputs)` over the #1449 golden
 *      70/30 split (gross 1,063,000, creator 744,100 at 500 bps).
 *      One measured op is a single call on that split — the
 *      arbitration hot path settles two legs per call, so this is
 *      the per-dispute cost. Every timed iteration checks the split
 *      against its hand-written expectations (proFee 37,205,
 *      creator net 706,895, sponsor 318,900, outflow 1,063,000,
 *      balanced) and the creator leg against the independent
 *      `settlePartialReleaseCents` call on the same amount. The
 *      credits variant (10,000 referral credits -> creator net
 *      696,895, sponsor unchanged), the half-up edge (gross 115 at
 *      5000 bps -> fee 58, net 57, sponsor 0), the golden split's
 *      agreement with the dollar `settleArbitrationSplit` at exactly
 *      x100, and the over-gross refusal are pinned once, outside the
 *      timed loop.
 * 103. strict settlement webhook verification —
 *      `verifySettlementWebhookStrict` with `{ secrets: [secret], now }`
 *      over the fixed webhook fixture (signed at the fixed `WEBHOOK_NOW`
 *      with the fixed `WEBHOOK_EVENT_ID`, so the payload carries a usable
 *      dedupe key): the three strict defaults — 5-minute `maxAgeMs`,
 *      60-second `maxFutureSkewMs`, `requireEventId: true` — are resolved
 *      on every call from the options object (only `secrets` and `now`
 *      are passed), and the measured op pins `true` on every iteration.
 *      This is the recommended receiver path's steady-state cost: the
 *      signature is checked first, then the age gate, the future-skew
 *      gate, and the event-id gate — a cost the plain and single-gate
 *      verify rows never exercise together. Outside the timed loop, the
 *      same signed body 1 ms past the 5-minute window is pinned to
 *      `false` while the signature itself still verifies under the
 *      legacy verifier (only the strict age gate rejects it), the exact
 *      5-minute boundary still verifies (inclusive), and the keyless
 *      twin from the requireEventId fixture is pinned to `false`
 *      (fail-closed: a verified signature with no dedupe key is
 *      refused). No network, no randomness, and no wall clock: the
 *      signed fixtures are built once from pinned secret / timestamp /
 *      eventId.
 * 104. refund settlement arithmetic in integer cents —
 *      `settleRefundCents(inputs)` over 4 fixed representative inputs
 *      in whole cents (the golden 1,063,000, 100,000, a large
 *      100,000,000, and a 1-cent edge — the dollar row's inputs at
 *      exactly x100). This is the integer-cents counterpart of the
 *      dollar refund row and the cents family's only unmeasured
 *      member: every other cents settlement helper already had a row,
 *      so the recommended refund path — the one the JSDoc points
 *      callers at — had no measured baseline. Every timed iteration
 *      checks the sponsor receives the full deposit in cents, creator
 *      / platform / referrer are exactly 0, totalOutflowCents equals
 *      the deposit, and balanced is true, and re-checks the result
 *      against the dollar `settleRefund` on the same deposit at
 *      exactly x100. A negative depositCents and a fractional
 *      depositCents are pinned once, outside the timed loop, to throw
 *      the exact `depositCents must be a finite non-negative integer
 *      number of cents` error. Pure safe-integer arithmetic, no float
 *      round-trip, no state, no network.
 * 105. arbitrated-split settlement in float dollars —
 *      `settleArbitrationSplit(inputs)` over the #1449 golden
 *      70/30 split (gross 10,630, creator 7,441 at 500 bps) — the
 *      dollar twin of row 102, and the arbitration settlement's
 *      default calling convention. One measured op is a single
 *      call on that split. Every timed iteration checks the split
 *      against its hand-written expectations (proFee 372.05,
 *      creator net 7,068.95, sponsor 3,189, outflow 10,630,
 *      balanced) and the creator leg against the independent
 *      `settlePartialRelease` call on the same amount. The
 *      credits variant (100 referral credits -> creator net
 *      6,968.95, sponsor unchanged), the half-up 1.15-at-5000-bps
 *      edge (fee 0.57 here — float dust — versus 58 cents exactly
 *      in the cents twin), the golden split's agreement with the
 *      cents `settleArbitrationSplitCents` at exactly x100, and
 *      the over-gross refusal are pinned once, outside the
 *      timed loop.
 * 106. release settlement netting in integer cents —
 *      `settleReleaseCents(inputs)` over 4 fixed representative
 *      inputs in whole cents (the golden 1,063,000, 100,000, a large
 *      100,000,000, and the 1,000-at-125-bps half-cent edge — the
 *      dollar row's inputs at exactly x100). This is the
 *      integer-cents counterpart of the dollar release row and the
 *      cents family's recommended single-release path: the JSDoc
 *      points new callers here, yet it was the only cents
 *      settlement helper with no measured baseline. Every timed
 *      iteration checks each case against its hand-written
 *      proFeeCents / netCents expectations, re-checks net
 *      conservation (net + fee + credits = gross, so the
 *      still-locked remainder is exactly 0 on a full release) and
 *      the dollar `settleRelease` agreement at exactly x100. The
 *      half-up boundary (115 cents at 5000 bps -> fee 58, net 57)
 *      and the over-release refusal (credits past gross - fee ->
 *      `net payout would be negative`) are pinned once, outside
 *      the timed loop.
 * 107. arbitration dispatch x requireVerifiedApprovals —
 *      `dispatchArbitration(escrow, quorum, "refund", undefined,
 *      { requireVerifiedApprovals: true })` over the same fixed
 *      DISPUTED escrow prefix as the plain arbitration row (#23),
 *      but a mixed 5/9 quorum: dao-1..dao-5 vote with pre-signed
 *      Ed25519 votes and dao-6..dao-7 vote with plain `approve()`
 *      claims, so the plain count reads 7/5 while the verified
 *      count reads exactly 5/5 — the threshold, no more. This is
 *      the verified-only gate's cost path: the gate re-counts the
 *      threshold on verified votes only, then the dispatch appends
 *      the hash-chained audit entry. Every timed iteration rebuilds
 *      both sides — the escrow via `Escrow.fromHistory` from its
 *      detached 2-entry prefix and the quorum via `createQuorum`
 *      with keys registered for dao-1..dao-5 only — so the reported
 *      number INCLUDES that rebuild cost and is a conservative
 *      lower bound on the dispatch-only throughput, the same
 *      accounting the plain arbitration row uses. One measured op
 *      pins the mixed shape before the gate (plain 7/5, verified
 *      5/5, verified list in vote order) and the dispatch outcome
 *      (REFUNDED, exactly one appended ARBITRATE_REFUND entry, the
 *      note listing only the verified signers: `quorum 5/5
 *      [dao-1, dao-2, dao-3, dao-4, dao-5]`). Outside the timed
 *      loop, a verified-short twin (4 verified, plain still 6/5)
 *      is pinned to the exact `arbitration requires quorum: 4/5
 *      verified approvals` error with the escrow untouched, and
 *      the same twin is pinned to pass the plain gate — proving
 *      the refusal came from the verified gate, not the plain
 *      count.
 * 108. still-locked remainder summation —
 *      `lockedBalanceFromHistory(history, escrowId)` over a fixed
 *      2-shape corpus (a mid-settlement history — FUND of the
 *      golden 10,630, one PARTIAL_RELEASE tranche of 4,252 — and
 *      the same history carried through SUBMIT_MILESTONE /
 *      VERIFY_PASS / RELEASE to the terminal state; composition
 *      and hand-pinned expectations in the fixture comment
 *      below). This is the audit-trail scan every settlement
 *      report pays per escrow to establish what a terminal
 *      settlement must still cover, previously visible only
 *      inside the `buildSettlementReport` numbers. Every timed
 *      iteration re-checks each returned balance against its
 *      hand-written expectation and the mid-settlement remainder
 *      against the independent `settlePartialRelease` helper's
 *      `remaining` for the same tranche — and pins the terminal
 *      divergence: the reader reports 0 after release while the
 *      tranche helper still reports 6,378 remaining.
 * 109. arbitration dispatch "split" — `dispatchArbitration(escrow,
 *      quorum, "split", undefined, { split })` over the same fixed
 *      DISPUTED escrow prefix as the plain arbitration row (#23)
 *      and the same threshold-reached 5/9 quorum: the split
 *      outcome's cost path, the third outcome the refund row
 *      (#23) and the verified-only row (#107) never exercise.
 *      The split is the #1449 golden 70/30 division of the locked
 *      10,630 — creator 744,100 cents, sponsor 318,900 cents —
 *      the same shares the dispatch tests pin
 *      (`test/arbitrationSplit.test.ts`) and the
 *      `settleArbitrationSplitCents` row settles. Every timed
 *      iteration rebuilds both sides — the escrow via
 *      `Escrow.fromHistory` from its detached 2-entry prefix and
 *      the quorum via `createQuorum` approving dao-1..dao-5 on the
 *      fixed clock — so the reported number INCLUDES that rebuild
 *      cost and is a conservative lower bound on the dispatch-only
 *      throughput, the same accounting the plain arbitration row
 *      uses. One measured op pins the dispatch outcome (RELEASED,
 *      exactly one appended ARBITRATE_SPLIT entry carrying the
 *      golden `splitCents` verbatim and the quorum note, and an
 *      intact hash chain). Outside the timed loop, a split-less
 *      dispatch and a wrong-sum split (744,100 / 318,899 — one
 *      cent short of the locked 1,063,000) are pinned to their
 *      exact errors with the escrow untouched.
 * 110. single-target Ed25519 settlement webhook delivery —
 *      `deliverSettlementWebhook(url, ed25519Webhook)` to the same
 *      fixed endpoint as the HMAC single-target row (#34) through
 *      the same fake `fetch` installed on `globalThis` (answers
 *      200 immediately). This is the delivery half of the #1567
 *      `signingKey` / `X-Key-Id` forwarding: the build row measures
 *      the Ed25519 signing and the verify row measures the
 *      receiver-side check, but neither ever posts the signed
 *      webhook — the `X-Key-Id` header only exists on the wire.
 *      Every timed iteration checks the result is
 *      `{ status: 200, attempts: 1 }`, exactly one captured call
 *      went to the pinned URL, its body is the pinned Ed25519
 *      webhook body, its `X-Signature` is the `ed25519=<base64>`
 *      signature the build row produces and verifies over the
 *      captured body under the pinned public key, and its
 *      `X-Key-Id` header is the pinned keyId. The per-iteration
 *      verification is part of the measured op — the row pays the
 *      one Ed25519 verify the receiver would run — so the number
 *      is a delivery-plus-verify cost, not a bare POST. Zero
 *      network, zero randomness, and no real waiting (backoffMs 0
 *      on the timed path too).
 * 111. Ed25519 settlement webhook fan-out — `deliverSettlementWebhookToMany()`
 *      to 3 fixed endpoints through the same fake `fetch` installed on
 *      `globalThis` (answers 200 immediately): two endpoints carry the
 *      pinned Ed25519 `signingKey` (one gateway key fanning out to two
 *      receivers, so each copy is signed independently under the same
 *      key and carries the pinned `X-Key-Id` header), the third carries
 *      BOTH a secret and a `signingKey` — the #1567 bad-credential
 *      shape, which must fail as that endpoint's own result without
 *      blocking the other two. Every timed iteration pins delivered 2 /
 *      failed 1 with results in endpoint order, the two good results at
 *      `{ ok: true, attempts: 1, status: 200 }`, the bad result at
 *      `{ ok: false, attempts: 0 }` with the pinned mutual-exclusion
 *      error, exactly two captured calls with byte-identical bodies,
 *      and each captured `ed25519=` signature verifying over its body
 *      under the pinned public key with the pinned keyId header. The
 *      per-iteration verification is part of the measured op, so the
 *      number is a fan-out-plus-verify cost. Zero network, zero
 *      randomness, and no retry sleep is ever reached (the good
 *      endpoints answer 200 on the first attempt, the bad endpoint
 *      never issues a request).
 * 112. standalone event-sourced replay — `replay(history)` over the
 *      fixed 8-entry staged-funding history the NDJSON rows use (5
 *      FUND dispatches summing to the golden 10,630, then
 *      SUBMIT_MILESTONE / VERIFY_PASS / RELEASE, ending RELEASED) —
 *      the same scale as the dataquest `replay` row (8 entries).
 *      One measured op is a single `replay()` call, self-checked on
 *      every iteration for the hand-pinned RELEASED final state (the
 *      last entry's `to`, written out here from the fixture
 *      composition and cross-checked against test/replay.test.ts,
 *      never derived by calling `replay` itself). This is the
 *      bare-log read a reconciliation holder pays when it only
 *      needs "where did this log end" — full `parseEscrowHistory`
 *      validation and hash-chain re-verification on every call,
 *      without rebuilding a live escrow, so it isolates the
 *      validation cost from the `Escrow.fromHistory` rebuild cost
 *      the neighbouring row measures. Outside the timed loop, the
 *      empty log is pinned to replay to CREATED (the genesis
 *      state), the 7-entry VERIFIED prefix is pinned to replay to
 *      VERIFIED, a detached copy whose middle entry (index 1, the
 *      second FUND) carries an amount it never carried is pinned to
 *      be rejected with the hash-chain error, and the intact
 *      fixture is pinned to replay to RELEASED again afterwards —
 *      proving the tamper copy was detached and the timed path
 *      really re-validates the chain. No network, no randomness,
 *      and no wall clock: the fixture is built once on fixed
 *      timestamps.
 * 113. single-target settlement webhook delivery with injected
 *      transport and sleep — `deliverSettlementWebhook(url, webhook)`
 *      to the same fixed endpoint as the plain single-target row
 *      (#34) over the same fixed signed webhook, but through the
 *      injected `fetchImpl` / `sleepImpl` options (#1625) instead of
 *      the global `fetch` and the default `setTimeout` sleep: the
 *      fake fetch records the call and answers 200 immediately, the
 *      injected sleep is a no-op that records every wait it is asked
 *      for. Every timed iteration checks the result is
 *      `{ status: 200, attempts: 1 }`, exactly one captured call went
 *      to the pinned URL, its body is byte-identical to the signed
 *      body, its `X-Signature` equals the `buildSettlementWebhook`
 *      product's signature and verifies over the captured body, and
 *      the injected sleep was never asked to wait. The per-iteration
 *      verification is part of the measured op, so the number is a
 *      delivery-plus-verify cost, not a bare POST — the same shape
 *      as the plain row, so the two numbers isolate the cost of the
 *      injection points themselves. Outside the timed loop, a
 *      persistent-500 script (backoffMs 0, retries 2) is pinned to
 *      throw the exact exhaustion message `webhook delivery to <url>
 *      failed after 3 attempts: server responded with status 500`
 *      after exactly 3 captured calls, with the injected sleep asked
 *      for exactly the two backoff waits (0 ms each) — proving the
 *      retry path really went through the injected sleep instead of
 *      the default timer. Zero network, zero randomness, and no real
 *      waiting (backoffMs 0 on the timed path too).
 * 114. settlement-complete predicate — `isSettlementComplete(escrow)`
 *      over three fixed live escrows, one per verdict the predicate
 *      distinguishes (the escrow-side peer of dataquest's
 *      `isSettlementComplete` row): a RELEASED escrow (the golden
 *      10,630 funded, milestone submitted, verified, released),
 *      a REFUNDED escrow (the same funding, milestone submitted,
 *      verification failed, arbitrated refund), and a FUNDED escrow
 *      (the golden 10,630 funded, never settled). Every timed
 *      iteration calls the predicate once per escrow and pins all
 *      three verdicts (true, true, false) — the state check plus the
 *      locked-balance scan the predicate pays per escrow, previously
 *      visible only inside the `buildSettlementReport` numbers.
 *      Outside the timed loop, two controls pin the axes the three
 *      fixtures cannot: a hand-restored RELEASED escrow whose FUND
 *      entry carries no amount (a legacy snapshot shape the parsers
 *      still accept) must throw the named
 *      `settlement requires a FUND amount …` error instead of
 *      reading complete, and a DISPUTED escrow (funded, then
 *      disputed — non-terminal) must read false.
 * 115. Minor-unit conversion, major to minor — `toMinorUnits`
 *      over the fixed 12-vector corpus (the same amounts the
 *      #1165 display/parse row formats, in major units — zero, a
 *      single cent, the sub-yuan and one-yuan boundaries, the
 *      golden 10,630, their negatives, a large 12,345,678,901.23,
 *      and the safe-range boundary 90,071,992,547,409.91, whose
 *      literal collapses to the double 90,071,992,547,409.9):
 *      one conversion per measured op, rotating through the
 *      corpus, each result pinned against its hand-computed
 *      minor-unit count — the cost a caller pays to turn one
 *      float dollar amount into integer cents. Outside the
 *      timed loop, the 0.333 rounding probe (33, never truncate),
 *      a non-finite input, and an amount past the safe-integer
 *      range are pinned to their exact errors. Pure, so no
 *      fixture rebuild is needed. No network, no randomness, and
 *      no wall clock.
 * 116. Minor-unit conversion, minor to major — `fromMinorUnits`
 *      over the same fixed 12-vector corpus: one conversion per
 *      measured op, rotating through the corpus, each result
 *      pinned against its hand-computed major-unit amount
 *      (including the boundary count 9,007,199,254,740,990
 *      restoring to 90,071,992,547,409.9). Outside the timed
 *      loop, a fractional minor-unit input is pinned to the
 *      exact integer error. Pure, so no fixture rebuild is
 *      needed. No network, no randomness, and no wall clock.
 * 117. settlement position — `settlementPosition(escrow)` over
 *      three fixed live escrows, one per shape the triple
 *      distinguishes (the escrow-side peer of dataquest's
 *      `remainingOwed` row): a FUNDED escrow (the golden 10,630
 *      funded, never settled), a FUNDED escrow after one
 *      PARTIAL_RELEASE tranche of 4,000, and a RELEASED escrow
 *      (the golden 10,630 funded, milestone submitted, verified,
 *      released). Every timed iteration calls the reader once per
 *      escrow and pins all three numbers per escrow — both against
 *      the hand-pinned triple and against the three history-level
 *      helpers (`depositAmountFromHistory` /
 *      `releasedAmountFromHistory` / `lockedBalanceFromHistory`)
 *      item by item. The RELEASED triple pins the honest
 *      consequence the reader documents: the terminal leg is not
 *      a tranche, so `locked` reads 0 while `released` stays 0
 *      and the triple does not add up after settlement. Pure, so
 *      no fixture rebuild is needed. No network, no randomness,
 *      and no wall clock;
 * 118. settlement-report NDJSON transport — one whole-batch
 *      `settlementReportsToNdjson(results)` export and one
 *      whole-batch `settlementReportsFromNdjson(text)` import per
 *      timed pass, over a fixed 5-result mixed batch (released /
 *      refunded / partially-released / expired, each on the golden
 *      10,630 deposit, plus one per-entry error for a still-FUNDED
 *      escrow — the escrow-side peer of dataquest's NDJSON rows).
 *      The export row pins the emitted text byte-identical to the
 *      module-load fixture on every iteration; the import row pins
 *      every result's id, outcome, deposit, balance flag, the
 *      partial remainder, and the error text against hand-written
 *      expectations. Outside the timed loops, export -> import ->
 *      export is pinned byte-stable;
 * 119. batch totals — `totalDeposited(escrows)` and
 *      `totalLocked(escrows)` over one fixed mixed batch of five
 *      escrows (funded / partially-released after a 4,000 tranche /
 *      released / refunded, each on the golden 10,630, plus one
 *      never-funded escrow contributing 0). Every timed iteration
 *      pins the hand-computed total (deposited 42,520 = 4 x 10,630,
 *      terminal escrows included; locked 17,260 = 10,630 + 6,630,
 *      terminal escrows contributing 0). Outside the timed loops,
 *      the empty batch is pinned to 0 for both and a duplicated
 *      escrow id is pinned to throw before any figure is summed.
 *      Pure, so no fixture rebuild is needed. No network, no
 *      randomness, and no wall clock.
 * 120. strict settlement webhook future-skew guard —
 *      `verifySettlementWebhookStrict` with `{ secrets: [secret], now }`
 *      over the fixed webhook fixture, the injected clock pinned
 *      30 seconds before the payload `at`, so the payload sits
 *      30 seconds in the future — inside the strict default
 *      `STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS` (60 seconds)
 *      guard, the future-side twin of row 103's age-side clock.
 *      Only `secrets` and `now` are passed, so all three strict
 *      defaults resolve on every call and the future-skew gate is
 *      the binding one; the measured op pins `true` on every
 *      iteration. Outside the timed loop, a clock 1 ms before the
 *      60-second boundary is pinned to `false` while the signature
 *      itself still verifies under the legacy verifier (only the
 *      strict future-skew gate rejects it), and a clock exactly at
 *      the boundary still verifies (inclusive). The guard window
 *      is read off the library default constant, not re-pinned
 *      here. No network, no randomness, and no wall clock;
 * 121. escrow-id and idempotency-key length caps — two rows
 *      sitting exactly on the 256-character guards. The escrow-id
 *      row constructs a fresh `Escrow` with a 256-character id on
 *      every iteration and pins the id verbatim, the CREATED
 *      state, and the empty history. The idempotency-key row
 *      dispatches FUND of the golden 10,630 at the base instant
 *      with a 256-character `idempotencyKey` on a fresh escrow on
 *      every iteration and pins the FUNDED state, the single
 *      history entry, and the key recorded verbatim in the
 *      snapshot's `idempotencyKeys`. Boundary sizes are
 *      hand-pinned literals (256 accepted, 257 rejected), and
 *      the exported `MAX_ESCROW_ID_LENGTH` /
 *      `MAX_IDEMPOTENCY_KEY_LENGTH` constants are pinned to 256
 *      outside the timed loops so a drift in either cap fails
 *      the bench instead of silently moving the fixture. Also
 *      outside the timed loops, a 257-character id is pinned to
 *      the exact constructor rejection and a 257-character key
 *      to the exact dispatch rejection, with the rejected key
 *      leaving the escrow untouched and unconsumed (the at-cap
 *      key then succeeds on the same escrow). No network, no
 *      randomness, and no wall clock.
 * 122. note and eventId length caps — two rows sitting exactly
 *      on the dispatch-note and webhook-eventId guards. The note
 *      row dispatches FUND of the golden 10,630 at the base
 *      instant with a 32,768-character note on a fresh escrow on
 *      every iteration and pins the FUNDED state, the single
 *      history entry, the note recorded verbatim, and the entry
 *      hash (the at-cap note is hashed into the audit chain, so
 *      that hashing cost is inside the timed region). The
 *      eventId row builds the settlement webhook for the fixed
 *      report with a 256-character `eventId` on every iteration
 *      and pins the payload's event, eventId, escrowId, outcome,
 *      deposit, and timestamp plus the deterministic HMAC
 *      signature. Boundary sizes are hand-pinned literals
 *      (32,768 / 256 accepted, 32,769 / 257 rejected), and the
 *      exported `MAX_NOTE_LENGTH` / `MAX_EVENT_ID_LENGTH`
 *      constants are pinned to 32,768 / 256 outside the timed
 *      loops so a drift in either cap fails the bench instead of
 *      silently moving the fixture. Also outside the timed
 *      loops, the at-cap webhook signature is pinned to verify
 *      under the legacy verifier, a 32,769-character note is
 *      pinned to the exact dispatch rejection leaving the escrow
 *      untouched (the at-cap note then succeeds on the same
 *      escrow), and a 257-character eventId is pinned to the
 *      exact build rejection. No network, no randomness, and no
 *      wall clock.
 * 123. evidence and actor length caps — two rows sitting exactly
 *      on the VERIFY_PASS evidence and dispatch-actor guards. The
 *      evidence row rebuilds a submitted escrow (FUND of the
 *      golden 10,630 at the base instant, SUBMIT_MILESTONE at
 *      BASE + 1s) and dispatches VERIFY_PASS at BASE + 2s with a
 *      32,768-character evidence reference on every iteration,
 *      pinning the VERIFIED state, the three-entry history, the
 *      evidence recorded verbatim on the VERIFY_PASS entry, and
 *      the entry hash (the at-cap evidence is hashed into the
 *      audit chain, so that hashing cost is inside the timed
 *      region). The actor row dispatches FUND of the golden
 *      10,630 at the base instant with a 256-character `actor`
 *      on a fresh escrow on every iteration and pins the FUNDED
 *      state, the single history entry, the actor recorded
 *      verbatim, and the entry hash. Boundary sizes are
 *      hand-pinned literals (32,768 / 256 accepted, 32,769 / 257
 *      rejected), and the exported `MAX_EVIDENCE_LENGTH` /
 *      `MAX_ACTOR_LENGTH` constants are pinned to 32,768 / 256
 *      outside the timed loops so a drift in either cap fails
 *      the bench instead of silently moving the fixture. Also
 *      outside the timed loops, a 32,769-character evidence is
 *      pinned to the exact dispatch rejection leaving the
 *      submitted escrow's state and history byte-identical (the
 *      at-cap evidence then passes on the same escrow), and a
 *      257-character actor is pinned to the exact dispatch
 *      rejection leaving the escrow untouched (the at-cap actor
 *      then succeeds on the same escrow). With these two rows
 *      every `MAX_*` input cap in the library has a throughput
 *      row. No network, no randomness, and no wall clock.
 * 124. settlement-ref length cap in history parsing — one row
 *      sitting exactly on the shared 256-character
 *      settlementRef/refundRef parse guard, the one `MAX_*` cap
 *      item 123's closing claim missed because its guard sits in
 *      history parsing (and the fingerprint record) rather than
 *      only in dispatch. The timed row parses a fixed 4-entry
 *      RELEASED history (FUND of the golden 10,630 at the base
 *      instant, SUBMIT_MILESTONE at BASE + 1s, VERIFY_PASS at
 *      BASE + 2s, RELEASE at BASE + 3s) whose RELEASE entry
 *      carries a 256-character settlementRef, starting from the
 *      serialized JSON text on every iteration and pinning the
 *      parsed entries entry-for-entry (canonical NDJSON form,
 *      the at-cap ref verbatim, and the RELEASE entry hash —
 *      the ref is hashed into the audit chain, so the chain
 *      re-verification over it is inside the timed region).
 *      Boundary sizes are hand-pinned literals (256 accepted,
 *      257 rejected) and the exported
 *      `MAX_SETTLEMENT_REF_LENGTH` constant is pinned to 256
 *      outside the timed loop. Also outside the timed loop, a
 *      257-character settlementRef is pinned to the exact parse
 *      rejection naming history[3], and a fixed 3-entry REFUNDED
 *      history carrying a 256-character refundRef is pinned to
 *      parse accepted while its 257-character twin is pinned to
 *      the exact parse rejection naming history[2] — the same
 *      shared cap on both external references. No network, no
 *      randomness, and no wall clock.
 * 125. unspecified-currency fallback in the batch summary — one
 *      row over a fixed mixed-currency batch of 4 reports
 *      (released and refunded reports built with no currency,
 *      a released report in USD on the golden 10,630, and a
 *      released report in EUR on a 5,000 single-FUND deposit).
 *      The plain batch-summary row (item 11) never asserts the
 *      per-currency breakdown, so the fallback path that groups
 *      currency-less reports under
 *      `UNSPECIFIED_SETTLEMENT_CURRENCY` ("UNSPECIFIED") had
 *      no throughput row. Every timed iteration re-summarizes
 *      the pre-built results and pins the fallback bucket
 *      (2 reports, 21,260 deposit/inflow/outflow, 0 remaining),
 *      the USD bucket (1 report, 10,630), the EUR bucket
 *      (1 report, 5,000), the exact bucket key set, the
 *      top-level totals (36,890), and the party ledgers, so a
 *      currency-less report leaking into a real currency's
 *      bucket fails the bench instead of silently moving
 *      money. The exported fallback constant is pinned to the
 *      hand-written "UNSPECIFIED" literal outside the timed
 *      loop, the fixture's own currency fields are pinned
 *      there too (absent on the two fallback reports, "USD"
 *      and "EUR" on the others), and an all-unspecified batch
 *      is pinned outside the timed loop to a single
 *      UNSPECIFIED bucket (2 reports, 21,260), with the plain
 *      batch's 3 reports + 1 error pinned to the same single
 *      bucket at 31,890 — the error entry counted in the
 *      summary's error total but in no currency bucket. No
 *      network, no randomness, and no wall clock.
 *
 * Fixtures are fully deterministic: fixed escrow id, the portfolio
 * golden deposit (10,000 / 600 / 1.0x / -30 / +60 -> 10,630), fixed
 * dispatch timestamps (a fixed base instant plus per-step offsets),
 * webhook secret, payload timestamp and `eventId`. Nothing here reads
 * the network, a random source, or the wall clock for fixture data —
 * only the timing loop itself uses `process.hrtime`. Numbers vary with
 * hardware — do not treat them as guaranteed throughput.
 *
 * Run: `npm run bench`
 */
import {
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { cpus } from "node:os";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  actOnStaleEscrows,
  allowedEvents,
  approvalStatement,
  assertNonNegativeMoney,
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
  Escrow,
  GENESIS_PREV_HASH,
  SNAPSHOT_VERSION,
  escrowsApproachingDeadline,
  escrowsByActor,
  escrowsByEvent,
  escrowsByFilters,
  escrowsBySettlementRef,
  escrowsByState,
  expiredEscrows,
  expireOverdueEscrows,
  exportSignedQuorumSnapshot,
  formatMinorUnits,
  fromMinorUnits,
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
  replay,
  restoreQuorum,
  restoreSignedQuorumSnapshot,
  retrySettlementWebhookOutbox,
  settleRelease,
  settleReleaseCents,
  settlePartialRelease,
  settlePartialReleaseCents,
  settlePartialReleases,
  settlePartialReleasesCents,
  settleArbitrationSplit,
  settleArbitrationSplitCents,
  settleRefund,
  settleRefundCents,
  settlementAging,
  SettlementEventDedupe,
  settlementPosition,
  settlementReportsFromNdjson,
  settlementReportsToNdjson,
  SettlementWebhookOutbox,
  staleEscrows,
  stateAtFromHistory,
  stateDiagram,
  STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
  stuckEscrows,
  transitionTable,
  transitionTableJson,
  toMinorUnits,
  totalDeposited,
  totalLocked,
  truncateOutboxError,
  summarizeSettlementReports,
  transition,
  UNSPECIFIED_SETTLEMENT_CURRENCY,
  unreconciledSettlements,
  verifyHistoryChain,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
  type EscrowEvent,
  type EscrowHistoryEntry,
  type EscrowSignedSnapshotEnvelope,
  type EscrowSnapshot,
  type EscrowState,
  type Quorum,
  type QuorumSignedSnapshotEnvelope,
  type RefundSettlementInputs,
  type RefundSettlementInputsCents,
  type RolePolicy,
  type QuorumSnapshot,
  type SettlementInputs,
  type SettlementInputsCents,
  type PartialSettlementInputs,
  type PartialReleasesInputs,
  type PartialReleasesInputsCents,
  type ArbitrationSplitSettlement,
  type ArbitrationSplitSettlementCents,
  type ArbitrationSplitSettlementInputs,
  type ArbitrationSplitSettlementInputsCents,
  type SettlementPosition,
  type SettlementReport,
  type SettlementAgingResult,
  type SettlementEventDedupeSignedSnapshotEnvelope,
  type SettlementReportCsv,
  type SettlementReportsSummary,
  type SettlementReportInputs,
  type SettlementWebhookEndpoint,
  type SettlementWebhookFetchImpl,
  type SettlementWebhookOutboxSignedSnapshotEnvelope,
  type SettlementWebhookOutboxSnapshot,
  type TransitionEdge,
} from "../src/index.js";
import { readmeDiagramInSync } from "../src/diagram.js";

// The genuine global fetch, captured before any bench fixture replaces
// it with a counting fake: the loopback delivery-header section below
// needs real network fetch against a local HTTP server.
const ORIGINAL_FETCH = globalThis.fetch;

const ITERATIONS = 3000;
const WARMUP = 200;

/** Fixed base instant for every dispatch timestamp (deterministic). */
const BASE_MS = Date.parse("2026-01-01T00:00:00.000Z");
const WEBHOOK_SECRET = "bench-settlement-secret-2026";
const WEBHOOK_NOW = new Date(BASE_MS + 60_000);
const WEBHOOK_EVENT_ID = "bench-event-001";
const WEBHOOK_ROTATION_NEW_SECRET = "bench-webhook-secret-rotated-in";
const WEBHOOK_ROTATION_UNRELATED_SECRET = "bench-webhook-secret-unrelated";
const WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR =
  "cannot verify settlement webhook: secrets must be a non-empty array";
const WEBHOOK_MAX_AGE_MS = 300_000;
const WEBHOOK_MAX_AGE_NOW_MS = BASE_MS + 60_000 + 120_000;
const WEBHOOK_MAX_AGE_ILLEGAL_ERROR =
  "cannot verify settlement webhook: maxAgeMs must be a finite non-negative number, got -1";
const WEBHOOK_MAX_FUTURE_SKEW_MS = 300_000;
const WEBHOOK_MAX_FUTURE_SKEW_NOW_MS = BASE_MS + 60_000 - 120_000;
const WEBHOOK_MAX_FUTURE_SKEW_ILLEGAL_ERROR =
  "cannot verify settlement webhook: maxFutureSkewMs must be a finite non-negative number, got -1";
const WEBHOOK_REQUIRE_EVENT_ID_OPTS = {
  secrets: [WEBHOOK_SECRET],
  requireEventId: true,
};
// Strict webhook verification fixture clock: the main webhook above
// was built at WEBHOOK_NOW, so its payload `at` is BASE + 60s; the
// timed options inject now = at + 60s, fresh under the strict
// defaults (5-minute maxAgeMs, 60-second maxFutureSkewMs,
// requireEventId true). Only `secrets` and `now` are passed — the
// three gates resolve to their library defaults on every call, which
// is the cost the strict row measures.
const WEBHOOK_STRICT_NOW_MS = BASE_MS + 60_000 + 60_000;
const WEBHOOK_STRICT_OPTS = {
  secrets: [WEBHOOK_SECRET],
  now: WEBHOOK_STRICT_NOW_MS,
};
// Strict future-skew fixture clock: the payload `at` is BASE + 60s,
// so now = at - 30s puts the payload 30 seconds in the future —
// inside the strict default 60-second future-skew guard, which is
// the binding gate on this row (the age gate cannot bind on a
// future payload). Only `secrets` and `now` are passed, as on the
// age-side strict row.
const WEBHOOK_STRICT_FUTURE_SKEW_NOW_MS = BASE_MS + 60_000 - 30_000;
const WEBHOOK_STRICT_FUTURE_SKEW_OPTS = {
  secrets: [WEBHOOK_SECRET],
  now: WEBHOOK_STRICT_FUTURE_SKEW_NOW_MS,
};
const WEBHOOK_ED25519_SEED = "bench-ed25519-webhook-key-seed-1";
/** Second pinned 32-byte seed: the wrong-key control for the same row. */
const WEBHOOK_ED25519_WRONG_SEED = "bench-ed25519-webhook-key-seed-2";
const WEBHOOK_ED25519_KEY_ID = "bench-ed25519-key-001";
const WEBHOOK_ED25519_UNKNOWN_KEY_ID = "bench-ed25519-key-unknown";
/** PKCS#8 DER prefix for a raw 32-byte Ed25519 seed (RFC 8410). */
const WEBHOOK_ED25519_PKCS8_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex",
);
const DELIVERY_ABORTED_ERROR = "webhook delivery aborted";
const DELIVERY_BAD_SIGNAL_ERROR =
  "cannot deliver settlement webhook: signal must be an AbortSignal, got bench-not-a-signal";
const DELIVERY_MAX_RETRY_DELAY_HINT = "31536000";
const DELIVERY_MAX_RETRY_DELAY_ILLEGAL_ERROR =
  "cannot deliver settlement webhook: maxRetryDelayMs must be a non-negative number, got -1";
const VERIFY_EVIDENCE_REF = "bench-oracle-attestation-494";
const VERIFY_EVIDENCE_ERROR =
  'verify evidence required: dispatch("VERIFY_PASS") requires a non-empty evidence reference when requireVerifyEvidence is enabled';
const VERIFY_EVIDENCE_ILLEGAL_ERROR =
  "invalid escrow options: requireVerifyEvidence must be a boolean, got string";
const MAX_DEPOSIT_CAP = 10630;
const MAX_DEPOSIT_FIRST_FUND = 7000;
const MAX_DEPOSIT_TOP_UP = 3630;
const MAX_DEPOSIT_OVER_ERROR =
  "deposit cap exceeded: locked 10630 + new funding 0.01 would exceed maxDeposit 10630";
const EXPECTED_SEQ_CONFLICT_ERROR =
  "dispatch conflict: expected seq 1 but escrow is at seq 2";
const EXPECTED_SEQ_ILLEGAL_NEG_ERROR =
  "invalid dispatch options: expectedSeq must be a non-negative integer, got -1";
const EXPECTED_SEQ_ILLEGAL_FRAC_ERROR =
  "invalid dispatch options: expectedSeq must be a non-negative integer, got 1.5";
const AUDIT_KEY = "bench-audit-key";
const AUDIT_WRONG_KEY = "bench-audit-key-wrong";
const DEPOSIT_AMOUNT = 10630;

const LIFECYCLE: Array<{ event: EscrowEvent; amount?: number }> = [
  { event: "FUND", amount: DEPOSIT_AMOUNT },
  { event: "SUBMIT_MILESTONE" },
  { event: "VERIFY_PASS" },
  { event: "RELEASE" },
];

/** One full deterministic CREATED -> RELEASED lifecycle on a fresh escrow. */
function runLifecycle(): Escrow {
  const escrow = new Escrow("BENCH-001");
  LIFECYCLE.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}

const REFUNDED_LIFECYCLE: Array<{ event: EscrowEvent; amount?: number }> = [
  { event: "FUND", amount: DEPOSIT_AMOUNT },
  { event: "SUBMIT_MILESTONE" },
  { event: "VERIFY_FAIL" },
  { event: "ARBITRATE_REFUND" },
];

/** One full deterministic CREATED -> REFUNDED lifecycle (4 entries). */
function runRefundedLifecycle(id: string): Escrow {
  const escrow = new Escrow(id);
  REFUNDED_LIFECYCLE.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}

/** One full deterministic CREATED -> RELEASED lifecycle under a given id. */
function runReleasedLifecycle(id: string): Escrow {
  const escrow = new Escrow(id);
  LIFECYCLE.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}

function settlementInputsFor(
  escrow: Escrow,
): SettlementReportInputs {
  return {
    escrowId: escrow.id,
    history: escrow.history.map((e) => ({ ...e })),
    finalState: escrow.state,
    deposit,
    settlement: { proFeeBps: 500 },
  };
}

/**
 * The NDJSON fixture lifecycle: the golden deposit funded in five
 * staged FUND dispatches (10,000 + 300 + 150 + 100 + 80 = 10,630),
 * then milestone submission, verification, and release — 8 chained
 * audit entries ending RELEASED, comparable in size to the dataquest
 * lifecycle's 8-entry NDJSON bench fixture.
 */
const NDJSON_LIFECYCLE: Array<{ event: EscrowEvent; amount?: number }> = [
  { event: "FUND", amount: 10000 },
  { event: "FUND", amount: 300 },
  { event: "FUND", amount: 150 },
  { event: "FUND", amount: 100 },
  { event: "FUND", amount: 80 },
  { event: "SUBMIT_MILESTONE" },
  { event: "VERIFY_PASS" },
  { event: "RELEASE" },
];

/** One full deterministic 8-entry staged-funding lifecycle. */
function runNdjsonLifecycle(): Escrow {
  const escrow = new Escrow("BENCH-NDJSON-001");
  NDJSON_LIFECYCLE.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}

const QUORUM_SIGNERS: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-3",
  "dao-4",
  "dao-5",
  "dao-6",
  "dao-7",
  "dao-8",
  "dao-9",
];
const QUORUM_THRESHOLD = 5;

/**
 * One deterministic 5/9 quorum accumulation: a fresh quorum on a fixed
 * injected clock, approving signers in order until the threshold is
 * reached, checking `hasQuorum()` after each vote.
 */
function runQuorumToThreshold(): Quorum {
  const quorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < QUORUM_THRESHOLD; i++) {
    quorum.approve(QUORUM_SIGNERS[i]!);
    quorum.hasQuorum();
  }
  return quorum;
}

function measure(fn: () => void, iterations: number): number {
  for (let i = 0; i < WARMUP; i++) fn(); // warmup: JIT, module caches
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) fn();
  const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
  return iterations / elapsedSec;
}

async function measureAsync(
  fn: () => Promise<void>,
  iterations: number,
): Promise<number> {
  for (let i = 0; i < WARMUP; i++) await fn(); // warmup: JIT, module caches
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) await fn();
  const elapsedSec = Number(process.hrtime.bigint() - start) / 1e9;
  return iterations / elapsedSec;
}

function fmt(ops: number): string {
  const s =
    ops >= 1000
      ? ops.toLocaleString("en-US", { maximumFractionDigits: 0 })
      : ops.toFixed(1);
  const perOpUs = (1e6 / ops).toFixed(2);
  return `${s} ops/sec (${perOpUs} µs/op)`;
}

// ---------------------------------------------------------------------
// Deterministic fixtures, built once outside the timed loops.
// ---------------------------------------------------------------------
const deposit = calculateDeposit({
  creatorPool: 10000,
  baseFee: 600,
  complexityMultiplier: 1.0,
  loyaltyDiscount: 30,
  oracleFee: 60,
});
if (deposit.deposit !== DEPOSIT_AMOUNT) {
  throw new Error("benchmark fixture failed: golden deposit mismatch");
}
const releasedEscrow = runLifecycle();
if (releasedEscrow.state !== "RELEASED" || releasedEscrow.history.length !== 4) {
  throw new Error("benchmark fixture failed: lifecycle did not reach RELEASED");
}
// Detached plain copies, exactly what a persisted audit log looks like.
const historyFixture: EscrowHistoryEntry[] = releasedEscrow.history.map((e) => ({
  ...e,
}));
if (!verifyHistoryChain(historyFixture)) {
  throw new Error("benchmark fixture failed: history chain does not verify");
}
// Keyed-chain fixture: the same lifecycle, id, and fixed dispatch
// timestamps as the unkeyed fixture above, but produced by an escrow
// constructed with the pinned audit key — so its entries differ from
// historyFixture only in their hashes (HMAC-SHA256 instead of plain
// SHA-256). Outside-the-timed-loop pins: the correct key verifies,
// a wrong key returns false, and no key returns false (the keyed and
// unkeyed modes fail closed against each other).
const keyedEscrow = new Escrow("BENCH-001", { auditKey: AUDIT_KEY });
LIFECYCLE.forEach(({ event, amount }, i) => {
  keyedEscrow.dispatch(event, undefined, amount, {
    at: new Date(BASE_MS + i * 1000).toISOString(),
  });
});
if (keyedEscrow.state !== "RELEASED" || keyedEscrow.history.length !== 4) {
  throw new Error("benchmark fixture failed: keyed lifecycle shape");
}
const keyedHistoryFixture: EscrowHistoryEntry[] = keyedEscrow.history.map(
  (e) => ({ ...e }),
);
if (!verifyHistoryChain(keyedHistoryFixture, AUDIT_KEY)) {
  throw new Error("benchmark fixture failed: keyed history chain does not verify");
}
if (verifyHistoryChain(keyedHistoryFixture, AUDIT_WRONG_KEY)) {
  throw new Error("benchmark fixture failed: keyed chain verified with a wrong key");
}
if (verifyHistoryChain(keyedHistoryFixture)) {
  throw new Error("benchmark fixture failed: keyed chain verified without a key");
}
for (let i = 0; i < keyedHistoryFixture.length; i++) {
  if (keyedHistoryFixture[i]!.hash === historyFixture[i]!.hash) {
    throw new Error("benchmark fixture failed: keyed hash matches unkeyed hash");
  }
}
const report = buildSettlementReport({
  escrowId: releasedEscrow.id,
  history: historyFixture,
  finalState: "RELEASED",
  deposit,
  settlement: { proFeeBps: 500 },
});
if (!report.balanced || report.outcome !== "released") {
  throw new Error("benchmark fixture failed: settlement report not balanced");
}
// Batch fixture: 4 inputs, each a 4-entry history comparable to the
// single-report fixture — released / refunded / released, plus one
// deliberately mismatched input (a RELEASED history claimed as
// REFUNDED) that must land as a per-item error without aborting the
// batch. Expected outcomes are hand-derived from those lifecycles.
const batchEscrows = [
  runReleasedLifecycle("BENCH-BATCH-001"),
  runRefundedLifecycle("BENCH-BATCH-002"),
  runReleasedLifecycle("BENCH-BATCH-003"),
  runReleasedLifecycle("BENCH-BATCH-004"),
];
const batchInputs: SettlementReportInputs[] = [
  settlementInputsFor(batchEscrows[0]!),
  settlementInputsFor(batchEscrows[1]!),
  settlementInputsFor(batchEscrows[2]!),
  { ...settlementInputsFor(batchEscrows[3]!), finalState: "REFUNDED" },
];
const BATCH_EXPECTED_OUTCOMES: Array<string | undefined> = [
  "released",
  "refunded",
  "released",
  undefined,
];
function checkBatchResults(
  results: ReturnType<typeof buildSettlementReports>,
): void {
  if (results.length !== batchInputs.length) {
    throw new Error("benchmark batch check failed: result count mismatch");
  }
  for (let i = 0; i < results.length; i++) {
    if (results[i]!.escrowId !== batchInputs[i]!.escrowId) {
      throw new Error("benchmark batch check failed: order not preserved");
    }
    const expected = BATCH_EXPECTED_OUTCOMES[i];
    if (expected === undefined) {
      const err = results[i]!.error;
      if (
        results[i]!.report !== undefined ||
        typeof err !== "string" ||
        !err.includes(
          "state is REFUNDED but the last audit event is RELEASE",
        )
      ) {
        throw new Error("benchmark batch check failed: bad item shape");
      }
    } else if (
      results[i]!.error !== undefined ||
      results[i]!.report?.outcome !== expected ||
      !results[i]!.report?.balanced
    ) {
      throw new Error("benchmark batch check failed: outcome mismatch");
    }
  }
}
checkBatchResults(buildSettlementReports(batchInputs));
// Summary fixture: the batch results above, built ONCE outside the
// timed loop (the summarizer only reads them, so every timed iteration
// re-summarizes this same list). Expected summary, hand-derived from
// the batch composition — NOT produced by the implementation:
//   items: released / refunded / released / error (mismatched input)
//   each successful report locks the golden deposit 10,630 and is
//   internally balanced at 10,630 in = 10,630 out; a released report
//   at proFeeBps 500 pays proFee = 10,630 * 5% = 531.50 to the
//   platform and creator net = 10,630 - 531.50 = 10,098.50; a
//   refunded report returns the full 10,630 to the sponsor.
//   total = 4, reports = 3, errors = 1 (the error counts, but
//   contributes nothing to any money figure)
//   outcomes = { released: 2, refunded: 1, expired: 0 }
//   totalDeposit = totalInflow = totalOutflow = 3 * 10,630 = 31,890
//   sponsor:  inflow 10,630 (refund only), outflow 3 * 10,630 =
//             31,890, net = 10,630 - 31,890 = -21,260
//   creator:  inflow 2 * 10,098.50 = 20,197, outflow 0, net 20,197
//   platform: inflow 2 * 531.50 = 1,063, outflow 0, net 1,063
//   referrer: inflow 0, outflow 0, net 0
//   balanced = true (every successful report is balanced)
const batchResults = buildSettlementReports(batchInputs);
function checkBatchSummary(
  summary: ReturnType<typeof summarizeSettlementReports>,
): void {
  const parties: Array<[string, number, number, number]> = [
    ["sponsor", 10630, 31890, -21260],
    ["creator", 20197, 0, 20197],
    ["platform", 1063, 0, 1063],
    ["referrer", 0, 0, 0],
  ];
  if (
    summary.total !== 4 ||
    summary.reports !== 3 ||
    summary.errors !== 1 ||
    summary.outcomes.released !== 2 ||
    summary.outcomes.refunded !== 1 ||
    summary.outcomes.expired !== 0 ||
    summary.totalDeposit !== 31890 ||
    summary.totalInflow !== 31890 ||
    summary.totalOutflow !== 31890 ||
    summary.balanced !== true ||
    summary.parties.length !== parties.length ||
    summary.parties.some(
      (p, i) =>
        p.party !== parties[i]![0] ||
        p.inflow !== parties[i]![1] ||
        p.outflow !== parties[i]![2] ||
        p.net !== parties[i]![3],
    )
  ) {
    throw new Error("benchmark summary check failed: summarize mismatch");
  }
}
checkBatchSummary(summarizeSettlementReports(batchResults));
// Top-up batch fixture (backlog #789, the bench variant of the #695
// test row): the plain batch above never contains a topped-up escrow,
// so it never exercises the FUND-summation path. One measured op
// builds a 2-report batch — a topped-up released escrow (FUND 10000
// + 630, 5 entries) plus a single-FUND released control (FUND 5000,
// 4 entries) — and summarizes the two results for the balanced
// check. Hand-derived expectations (NOT produced by the
// implementation): the top-up report's deposit is the FUND sum
// 10630, outcome released, balanced; the control report's deposit
// is the single FUND 5000, outcome released, balanced; the summary
// is total 2 / reports 2 / errors 0, totalDeposit = totalInflow =
// totalOutflow = 10630 + 5000 = 15630, balanced true (sponsor
// outflow 15630, creator inflow 10098.50 + 4750 = 14848.50,
// platform inflow 531.50 + 250 = 781.50).
function runTopupReleasedLifecycle(id: string): Escrow {
  const escrow = new Escrow(id);
  const steps: Array<{ event: EscrowEvent; amount?: number }> = [
    { event: "FUND", amount: 10000 },
    { event: "FUND", amount: 630 },
    { event: "SUBMIT_MILESTONE" },
    { event: "VERIFY_PASS" },
    { event: "RELEASE" },
  ];
  steps.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}
function runSingleFundReleasedLifecycle(id: string): Escrow {
  const escrow = new Escrow(id);
  const steps: Array<{ event: EscrowEvent; amount?: number }> = [
    { event: "FUND", amount: 5000 },
    { event: "SUBMIT_MILESTONE" },
    { event: "VERIFY_PASS" },
    { event: "RELEASE" },
  ];
  steps.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}
const topupControlDeposit = calculateDeposit({
  creatorPool: 4370,
  baseFee: 600,
  complexityMultiplier: 1.0,
  loyaltyDiscount: 30,
  oracleFee: 60,
});
if (topupControlDeposit.deposit !== 5000) {
  throw new Error("benchmark fixture failed: top-up control deposit mismatch");
}
const topupBatchInputs: SettlementReportInputs[] = [
  settlementInputsFor(runTopupReleasedLifecycle("BENCH-TOPUP-001")),
  {
    ...settlementInputsFor(runSingleFundReleasedLifecycle("BENCH-TOPUP-002")),
    deposit: topupControlDeposit,
  },
];
function checkTopupBatchResults(
  results: ReturnType<typeof buildSettlementReports>,
): void {
  if (results.length !== topupBatchInputs.length) {
    throw new Error("benchmark top-up batch check failed: result count mismatch");
  }
  const topup = results[0]!;
  const control = results[1]!;
  if (
    topup.escrowId !== topupBatchInputs[0]!.escrowId ||
    control.escrowId !== topupBatchInputs[1]!.escrowId ||
    topup.error !== undefined ||
    topup.report?.outcome !== "released" ||
    topup.report?.deposit.deposit !== 10630 ||
    topup.report?.balanced !== true ||
    control.error !== undefined ||
    control.report?.outcome !== "released" ||
    control.report?.deposit.deposit !== 5000 ||
    control.report?.balanced !== true
  ) {
    throw new Error("benchmark top-up batch check failed: report mismatch");
  }
  const summary = summarizeSettlementReports(results);
  if (
    summary.total !== 2 ||
    summary.reports !== 2 ||
    summary.errors !== 0 ||
    summary.totalDeposit !== 15630 ||
    summary.totalInflow !== 15630 ||
    summary.totalOutflow !== 15630 ||
    summary.balanced !== true
  ) {
    throw new Error("benchmark top-up batch check failed: summary mismatch");
  }
}
const topupBatchResults = buildSettlementReports(topupBatchInputs);
checkTopupBatchResults(topupBatchResults);
// Mixed-currency summary fixture (backlog #1722): the plain batch
// above carries no currency on any report, and checkBatchSummary
// never asserts the per-currency breakdown, so the fallback path
// that groups currency-less reports under
// UNSPECIFIED_SETTLEMENT_CURRENCY had no throughput row. This
// fixture mixes specified and unspecified currencies in one fixed
// batch of 4 reports, built ONCE outside the timed loop (the
// summarizer only reads them). Hand-derived expectations (NOT
// produced by the implementation), cross-checked against
// test/settlementReportsSummaryCurrency.test.ts:
//   - BENCH-CURRENCY-001 released, no currency -> fallback bucket,
//     golden deposit 10,630 in = 10,630 out (creator 10,098.50 +
//     platform 531.50 at proFeeBps 500);
//   - BENCH-CURRENCY-002 refunded, no currency -> fallback bucket,
//     the full 10,630 returns to the sponsor;
//   - BENCH-CURRENCY-003 released, USD, golden deposit 10,630;
//   - BENCH-CURRENCY-004 released, EUR, single-FUND deposit 5,000
//     (creator 4,750 + platform 250 at proFeeBps 500).
//   summary: total 4, reports 4, errors 0; outcomes released 3,
//   refunded 1; totalDeposit = totalInflow = totalOutflow =
//   3 * 10,630 + 5,000 = 36,890; totalRemaining 0; balanced true.
//   byCurrency keys exactly {UNSPECIFIED, USD, EUR}:
//     UNSPECIFIED: 2 reports, 21,260 / 21,260 / 21,260 / 0
//     USD:         1 report,  10,630 / 10,630 / 10,630 / 0
//     EUR:         1 report,   5,000 /  5,000 /  5,000 / 0
//   The three buckets sum back to the top-level totals — no
//   currency-less money leaks into a real currency's bucket and
//   nothing is double-counted. Parties: sponsor inflow 10,630
//   (the refund), outflow 36,890, net -26,260; creator inflow
//   2 * 10,098.50 + 4,750 = 24,947; platform inflow
//   2 * 531.50 + 250 = 1,313; referrer 0.
// Outside the timed loop, an all-unspecified batch (released +
// refunded, both currency-less) is pinned to a single
// UNSPECIFIED bucket (2 reports, 21,260), and the plain batch
// above (3 reports + 1 error, all currency-less) to the same
// single bucket at 31,890 with the error in no bucket.
if (UNSPECIFIED_SETTLEMENT_CURRENCY !== "UNSPECIFIED") {
  throw new Error(
    "benchmark fixture failed: UNSPECIFIED_SETTLEMENT_CURRENCY differs from the hand-pinned UNSPECIFIED",
  );
}
const mixedCurrencyInputs: SettlementReportInputs[] = [
  settlementInputsFor(runReleasedLifecycle("BENCH-CURRENCY-001")),
  settlementInputsFor(runRefundedLifecycle("BENCH-CURRENCY-002")),
  {
    ...settlementInputsFor(runReleasedLifecycle("BENCH-CURRENCY-003")),
    currency: "USD",
  },
  {
    ...settlementInputsFor(
      runSingleFundReleasedLifecycle("BENCH-CURRENCY-004"),
    ),
    deposit: topupControlDeposit,
    currency: "EUR",
  },
];
const mixedCurrencyResults = buildSettlementReports(mixedCurrencyInputs);
// Outside the timed loop: the fixture really is mixed — the two
// fallback reports carry no currency at all, the USD/EUR reports
// carry their codes, and every entry produced a balanced report.
{
  const [fallbackReleased, fallbackRefunded, usd, eur] =
    mixedCurrencyResults;
  if (
    mixedCurrencyResults.length !== 4 ||
    mixedCurrencyResults.some((r) => r.error !== undefined || !r.report?.balanced) ||
    fallbackReleased!.report?.outcome !== "released" ||
    fallbackReleased!.report?.currency !== undefined ||
    fallbackRefunded!.report?.outcome !== "refunded" ||
    fallbackRefunded!.report?.currency !== undefined ||
    usd!.report?.outcome !== "released" ||
    usd!.report?.currency !== "USD" ||
    usd!.report?.deposit.deposit !== 10630 ||
    eur!.report?.outcome !== "released" ||
    eur!.report?.currency !== "EUR" ||
    eur!.report?.deposit.deposit !== 5000
  ) {
    throw new Error("benchmark fixture failed: mixed currency fixture mismatch");
  }
}
function checkMixedCurrencySummary(
  summary: ReturnType<typeof summarizeSettlementReports>,
  where: string,
): void {
  const fallback = summary.byCurrency[UNSPECIFIED_SETTLEMENT_CURRENCY];
  const usd = summary.byCurrency.USD;
  const eur = summary.byCurrency.EUR;
  const parties: Array<[string, number, number, number]> = [
    ["sponsor", 10630, 36890, -26260],
    ["creator", 24947, 0, 24947],
    ["platform", 1313, 0, 1313],
    ["referrer", 0, 0, 0],
  ];
  if (
    summary.total !== 4 ||
    summary.reports !== 4 ||
    summary.errors !== 0 ||
    summary.outcomes.released !== 3 ||
    summary.outcomes.refunded !== 1 ||
    summary.outcomes.expired !== 0 ||
    summary.outcomes.split !== 0 ||
    summary.outcomes["partially-released"] !== 0 ||
    summary.totalDeposit !== 36890 ||
    summary.totalInflow !== 36890 ||
    summary.totalOutflow !== 36890 ||
    summary.totalRemaining !== 0 ||
    summary.balanced !== true ||
    Object.keys(summary.byCurrency).sort().join(",") !==
      "EUR,UNSPECIFIED,USD" ||
    fallback?.reports !== 2 ||
    fallback?.totalDeposit !== 21260 ||
    fallback?.totalInflow !== 21260 ||
    fallback?.totalOutflow !== 21260 ||
    fallback?.totalRemaining !== 0 ||
    usd?.reports !== 1 ||
    usd?.totalDeposit !== 10630 ||
    usd?.totalInflow !== 10630 ||
    usd?.totalOutflow !== 10630 ||
    usd?.totalRemaining !== 0 ||
    eur?.reports !== 1 ||
    eur?.totalDeposit !== 5000 ||
    eur?.totalInflow !== 5000 ||
    eur?.totalOutflow !== 5000 ||
    eur?.totalRemaining !== 0 ||
    fallback.totalDeposit + usd.totalDeposit + eur.totalDeposit !==
      summary.totalDeposit ||
    fallback.totalInflow + usd.totalInflow + eur.totalInflow !==
      summary.totalInflow ||
    fallback.totalOutflow + usd.totalOutflow + eur.totalOutflow !==
      summary.totalOutflow ||
    summary.parties.length !== parties.length ||
    summary.parties.some(
      (party, i) =>
        party.party !== parties[i]![0] ||
        party.inflow !== parties[i]![1] ||
        party.outflow !== parties[i]![2] ||
        party.net !== parties[i]![3],
    )
  ) {
    throw new Error(`benchmark summary check failed: ${where}`);
  }
}
checkMixedCurrencySummary(
  summarizeSettlementReports(mixedCurrencyResults),
  "mixed currency fixture",
);
// Outside the timed loop: an all-unspecified batch lands in the
// single fallback bucket and nowhere else, and the plain batch's
// error entry is counted as an error but enters no bucket.
{
  const allUnspecifiedResults = buildSettlementReports([
    settlementInputsFor(runReleasedLifecycle("BENCH-CURRENCY-ALL-001")),
    settlementInputsFor(runRefundedLifecycle("BENCH-CURRENCY-ALL-002")),
  ]);
  const allUnspecified = summarizeSettlementReports(allUnspecifiedResults);
  const fallbackOnly =
    allUnspecified.byCurrency[UNSPECIFIED_SETTLEMENT_CURRENCY];
  if (
    allUnspecified.total !== 2 ||
    allUnspecified.reports !== 2 ||
    allUnspecified.errors !== 0 ||
    Object.keys(allUnspecified.byCurrency).join(",") !== "UNSPECIFIED" ||
    fallbackOnly?.reports !== 2 ||
    fallbackOnly?.totalDeposit !== 21260 ||
    fallbackOnly?.totalInflow !== 21260 ||
    fallbackOnly?.totalOutflow !== 21260 ||
    fallbackOnly?.totalRemaining !== 0 ||
    fallbackOnly.totalDeposit !== allUnspecified.totalDeposit
  ) {
    throw new Error(
      "benchmark fixture failed: all-unspecified single-bucket mismatch",
    );
  }
  const plainBatch = summarizeSettlementReports(batchResults);
  const plainFallback =
    plainBatch.byCurrency[UNSPECIFIED_SETTLEMENT_CURRENCY];
  if (
    plainBatch.errors !== 1 ||
    Object.keys(plainBatch.byCurrency).join(",") !== "UNSPECIFIED" ||
    plainFallback?.reports !== 3 ||
    plainFallback?.totalDeposit !== 31890 ||
    plainFallback?.totalInflow !== 31890 ||
    plainFallback?.totalOutflow !== 31890 ||
    plainFallback?.totalRemaining !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: plain batch fallback bucket mismatch",
    );
  }
}
// Batch-webhook fixture: the pre-built batch results above are piped
// straight into `buildSettlementWebhooks` — the reports -> webhooks
// hand-off the batch API is designed for. Expectations are hand-derived
// from the batch composition (NOT produced by the implementation):
// entries 1..3 (released / refunded / released) each build a webhook
// whose payload carries that entry's escrowId and the hand-known
// outcome, signed under the shared bench secret at the shared fixed
// WEBHOOK_NOW, with eventIds bench-batch-event-1..3 in input order
// (the deterministic counter factory below is created fresh for every
// call, so the sequence restarts per call); entry 4 is the batch's
// per-item error: it must come back as { escrowId, error } with the
// error forwarded byte-identical from batchResults and NO webhook,
// and it must not consume an eventId. Every built webhook must
// re-verify under the bench secret.
const BATCH_WEBHOOK_EVENT_IDS = [
  "bench-batch-event-1",
  "bench-batch-event-2",
  "bench-batch-event-3",
];
function batchWebhookEventIdFactory(): () => string {
  let n = 0;
  return () => `bench-batch-event-${++n}`;
}
function checkBatchWebhooks(
  built: ReturnType<typeof buildSettlementWebhooks>,
): void {
  if (built.length !== batchResults.length) {
    throw new Error("benchmark batch webhook check failed: count mismatch");
  }
  const seenEventIds = new Set<string>();
  for (let i = 0; i < built.length; i++) {
    if (built[i]!.escrowId !== batchResults[i]!.escrowId) {
      throw new Error("benchmark batch webhook check failed: order not preserved");
    }
    const expectedOutcome = BATCH_EXPECTED_OUTCOMES[i];
    if (expectedOutcome === undefined) {
      const entryError = built[i]!.error;
      if (
        built[i]!.webhook !== undefined ||
        entryError !== batchResults[i]!.error ||
        typeof entryError !== "string" ||
        entryError.length === 0
      ) {
        throw new Error("benchmark batch webhook check failed: error not forwarded");
      }
    } else {
      const webhook = built[i]!.webhook;
      if (
        built[i]!.error !== undefined ||
        webhook === undefined ||
        webhook.payload.escrowId !== batchResults[i]!.escrowId ||
        webhook.payload.outcome !== expectedOutcome ||
        webhook.payload.eventId !==
          BATCH_WEBHOOK_EVENT_IDS[seenEventIds.size] ||
        seenEventIds.has(webhook.payload.eventId) ||
        !verifySettlementWebhook(
          JSON.stringify(webhook.payload),
          webhook.signature,
          WEBHOOK_SECRET,
        )
      ) {
        throw new Error("benchmark batch webhook check failed: webhook mismatch");
      }
      seenEventIds.add(webhook.payload.eventId);
    }
  }
  if (seenEventIds.size !== BATCH_WEBHOOK_EVENT_IDS.length) {
    throw new Error("benchmark batch webhook check failed: eventId set mismatch");
  }
}
checkBatchWebhooks(
  buildSettlementWebhooks(batchResults, {
    secret: WEBHOOK_SECRET,
    now: WEBHOOK_NOW,
    eventIdFactory: batchWebhookEventIdFactory(),
  }),
);
const webhook = buildSettlementWebhook(report, {
  secret: WEBHOOK_SECRET,
  now: WEBHOOK_NOW,
  eventId: WEBHOOK_EVENT_ID,
});
const webhookBody = JSON.stringify(webhook.payload);
if (!verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)) {
  throw new Error("benchmark fixture failed: webhook does not verify");
}
// Secret-rotation fixture checks, outside the timed loop: the main
// webhook above is signed with WEBHOOK_SECRET, which plays the OLD
// secret; under { secrets: [new, old] } it must verify (the match is
// the second candidate tried), a candidate pair with no match must
// return false without throwing, and an empty candidate set must
// throw the pinned configuration error.
const WEBHOOK_ROTATION_OPTS = {
  secrets: [WEBHOOK_ROTATION_NEW_SECRET, WEBHOOK_SECRET],
};
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_ROTATION_OPTS)
) {
  throw new Error("benchmark fixture failed: webhook rotation verify");
}
if (
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_ROTATION_NEW_SECRET, WEBHOOK_ROTATION_UNRELATED_SECRET],
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook rotation all-mismatch must be false",
  );
}
let webhookRotationEmptyError = "";
try {
  verifySettlementWebhook(webhookBody, webhook.signature, { secrets: [] });
} catch (err) {
  webhookRotationEmptyError = err instanceof Error ? err.message : String(err);
}
if (webhookRotationEmptyError !== WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR) {
  throw new Error(
    "benchmark fixture failed: webhook rotation empty secrets error mismatch",
  );
}
// MaxAgeMs freshness fixture checks, outside the timed loop: the main
// webhook above was built at WEBHOOK_NOW, so its payload `at` is
// BASE + 60s; the timed options inject now = at + 120s under a
// 300,000 ms window (inside the window, must verify), an injected
// now one millisecond past the boundary must return false, an
// injected now exactly at the boundary must still verify
// (inclusive), and an illegal maxAgeMs must throw the pinned
// configuration error.
const WEBHOOK_MAX_AGE_OPTS = {
  secrets: [WEBHOOK_SECRET],
  maxAgeMs: WEBHOOK_MAX_AGE_MS,
  now: WEBHOOK_MAX_AGE_NOW_MS,
};
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_MAX_AGE_OPTS)
) {
  throw new Error("benchmark fixture failed: webhook maxAgeMs verify");
}
if (
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxAgeMs: WEBHOOK_MAX_AGE_MS,
    now: BASE_MS + 60_000 + WEBHOOK_MAX_AGE_MS + 1,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook maxAgeMs over-age must be false",
  );
}
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxAgeMs: WEBHOOK_MAX_AGE_MS,
    now: BASE_MS + 60_000 + WEBHOOK_MAX_AGE_MS,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook maxAgeMs boundary must verify",
  );
}
let webhookMaxAgeIllegalError = "";
try {
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxAgeMs: -1,
    now: WEBHOOK_MAX_AGE_NOW_MS,
  });
} catch (err) {
  webhookMaxAgeIllegalError = err instanceof Error ? err.message : String(err);
}
if (webhookMaxAgeIllegalError !== WEBHOOK_MAX_AGE_ILLEGAL_ERROR) {
  throw new Error(
    "benchmark fixture failed: webhook maxAgeMs illegal error mismatch",
  );
}
// MaxFutureSkewMs future-skew fixture checks, outside the timed loop:
// the main webhook above was built at WEBHOOK_NOW, so its payload `at`
// is BASE + 60s; the timed options inject now = at - 120s under a
// 300,000 ms skew window (the payload sits 120 s in the future, inside
// the window, must verify), an injected now one millisecond before
// the boundary must return false, an injected now exactly at the
// boundary must still verify (inclusive), both bounds set together
// must reject on each side while a payload inside both windows still
// verifies, and an illegal maxFutureSkewMs must throw the pinned
// configuration error.
const WEBHOOK_MAX_FUTURE_SKEW_OPTS = {
  secrets: [WEBHOOK_SECRET],
  maxFutureSkewMs: WEBHOOK_MAX_FUTURE_SKEW_MS,
  now: WEBHOOK_MAX_FUTURE_SKEW_NOW_MS,
};
if (
  !verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    WEBHOOK_MAX_FUTURE_SKEW_OPTS,
  )
) {
  throw new Error("benchmark fixture failed: webhook maxFutureSkewMs verify");
}
if (
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxFutureSkewMs: WEBHOOK_MAX_FUTURE_SKEW_MS,
    now: BASE_MS + 60_000 - WEBHOOK_MAX_FUTURE_SKEW_MS - 1,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook maxFutureSkewMs over-skew must be false",
  );
}
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxFutureSkewMs: WEBHOOK_MAX_FUTURE_SKEW_MS,
    now: BASE_MS + 60_000 - WEBHOOK_MAX_FUTURE_SKEW_MS,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook maxFutureSkewMs boundary must verify",
  );
}
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxAgeMs: WEBHOOK_MAX_AGE_MS,
    maxFutureSkewMs: WEBHOOK_MAX_FUTURE_SKEW_MS,
    now: WEBHOOK_MAX_FUTURE_SKEW_NOW_MS,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook two-sided window inside must verify",
  );
}
if (
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxAgeMs: 600_000,
    maxFutureSkewMs: WEBHOOK_MAX_FUTURE_SKEW_MS,
    now: BASE_MS + 60_000 - WEBHOOK_MAX_FUTURE_SKEW_MS - 1,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook two-sided window future side must reject",
  );
}
if (
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxAgeMs: WEBHOOK_MAX_AGE_MS,
    maxFutureSkewMs: 600_000,
    now: BASE_MS + 60_000 + WEBHOOK_MAX_AGE_MS + 1,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook two-sided window age side must reject",
  );
}
let webhookMaxFutureSkewIllegalError = "";
try {
  verifySettlementWebhook(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    maxFutureSkewMs: -1,
    now: WEBHOOK_MAX_FUTURE_SKEW_NOW_MS,
  });
} catch (err) {
  webhookMaxFutureSkewIllegalError =
    err instanceof Error ? err.message : String(err);
}
if (webhookMaxFutureSkewIllegalError !== WEBHOOK_MAX_FUTURE_SKEW_ILLEGAL_ERROR) {
  throw new Error(
    "benchmark fixture failed: webhook maxFutureSkewMs illegal error mismatch",
  );
}
// RequireEventId gate fixture checks, outside the timed loop: the main
// webhook above was built at WEBHOOK_NOW with WEBHOOK_EVENT_ID, so
// under { secrets, requireEventId: true } it must verify. A second
// fixture is the same payload with `eventId` stripped and re-signed
// over the keyless bytes (bench-side signer, same "sha256=" HMAC form
// as the library): it must return false under the gate — a verified
// signature with no dedupe key is refused — and still verify without
// the option, pinning the legacy signature-only behavior unchanged.
if (
  !verifySettlementWebhook(
    webhookBody,
    webhook.signature,
    WEBHOOK_REQUIRE_EVENT_ID_OPTS,
  )
) {
  throw new Error("benchmark fixture failed: webhook requireEventId verify");
}
const { eventId: _benchDroppedEventId, ...webhookPayloadNoEventId } =
  webhook.payload;
const webhookKeylessBody = JSON.stringify(webhookPayloadNoEventId);
const webhookKeylessSignature =
  "sha256=" +
  createHmac("sha256", WEBHOOK_SECRET)
    .update(webhookKeylessBody, "utf8")
    .digest("hex");
if (
  verifySettlementWebhook(
    webhookKeylessBody,
    webhookKeylessSignature,
    WEBHOOK_REQUIRE_EVENT_ID_OPTS,
  )
) {
  throw new Error(
    "benchmark fixture failed: webhook requireEventId keyless must be false",
  );
}
if (
  !verifySettlementWebhook(
    webhookKeylessBody,
    webhookKeylessSignature,
    WEBHOOK_SECRET,
  )
) {
  throw new Error(
    "benchmark fixture failed: webhook keyless without requireEventId must verify",
  );
}
// Strict settlement webhook verification fixture checks, outside the
// timed loop: the main webhook above was built at WEBHOOK_NOW, so its
// payload `at` is BASE + 60s; the timed options inject now = at + 60s
// under the strict defaults (5-minute maxAgeMs, 60-second
// maxFutureSkewMs, requireEventId true), so it must verify. The same
// signed body 1 ms past the 5-minute window must return false while
// the signature itself still verifies under the legacy verifier (only
// the strict age gate rejects it), the exact 5-minute boundary must
// still verify (inclusive), and the keyless twin from the
// requireEventId fixture must return false (fail-closed: a verified
// signature with no dedupe key is refused). The strict window is read
// off the library default (`STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS`),
// not re-pinned here, so the fixture tracks the documented default.
if (
  verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    WEBHOOK_STRICT_OPTS,
  ) !== true
) {
  throw new Error("benchmark fixture failed: webhook strict verify");
}
if (
  verifySettlementWebhookStrict(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    now: BASE_MS + 60_000 + STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS + 1,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook strict over-age must be false",
  );
}
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)
) {
  throw new Error(
    "benchmark fixture failed: webhook strict stale signature-only control must verify",
  );
}
if (
  verifySettlementWebhookStrict(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    now: BASE_MS + 60_000 + STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  }) !== true
) {
  throw new Error(
    "benchmark fixture failed: webhook strict age boundary must verify",
  );
}
if (
  verifySettlementWebhookStrict(
    webhookKeylessBody,
    webhookKeylessSignature,
    WEBHOOK_STRICT_OPTS,
  )
) {
  throw new Error(
    "benchmark fixture failed: webhook strict keyless must be false",
  );
}
// Strict future-skew guard fixture checks, outside the timed loop:
// the timed options inject now = at - 30s, so the payload sits
// 30 seconds in the future, inside the strict default 60-second
// guard, and must verify. A clock 1 ms before the boundary (the
// payload 60,001 ms in the future) must return false while the
// signature itself still verifies under the legacy verifier (only
// the strict future-skew gate rejects it), and a clock exactly at
// the boundary must still verify (inclusive). The guard window is
// read off the library default
// (`STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS`), not re-pinned
// here, so the fixture tracks the documented default.
if (
  verifySettlementWebhookStrict(
    webhookBody,
    webhook.signature,
    WEBHOOK_STRICT_FUTURE_SKEW_OPTS,
  ) !== true
) {
  throw new Error(
    "benchmark fixture failed: webhook strict future-skew verify",
  );
}
if (
  verifySettlementWebhookStrict(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    now: BASE_MS + 60_000 - STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS - 1,
  })
) {
  throw new Error(
    "benchmark fixture failed: webhook strict over-skew must be false",
  );
}
if (
  !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)
) {
  throw new Error(
    "benchmark fixture failed: webhook strict future signature-only control must verify",
  );
}
if (
  verifySettlementWebhookStrict(webhookBody, webhook.signature, {
    secrets: [WEBHOOK_SECRET],
    now: BASE_MS + 60_000 - STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
  }) !== true
) {
  throw new Error(
    "benchmark fixture failed: webhook strict future-skew boundary must verify",
  );
}
// Ed25519 settlement webhook fixture checks, outside the timed loop:
// the key pair is derived once at module load from a pinned 32-byte
// seed (PKCS#8 DER, RFC 8410 — the same derivation the dataquest
// bench's Ed25519 row uses), so the fixture is identical on every
// run and the timed regions pay only the signing / verifying. The
// same released report is signed with the Ed25519 key at the fixed
// WEBHOOK_NOW with the fixed WEBHOOK_EVENT_ID, so the payload
// differs from the HMAC one only in the signature scheme. An unknown
// keyId must fail closed (the resolver has nothing to return for
// that id), a wrong public key must reject, and the same signature
// over a tampered body (deposit moved by one unit, 10630 -> 10631)
// must reject.
if (WEBHOOK_ED25519_SEED.length !== 32) {
  throw new Error(
    "benchmark fixture failed: WEBHOOK_ED25519_SEED must be exactly 32 bytes",
  );
}
if (WEBHOOK_ED25519_WRONG_SEED.length !== 32) {
  throw new Error(
    "benchmark fixture failed: WEBHOOK_ED25519_WRONG_SEED must be exactly 32 bytes",
  );
}
const ed25519PrivateKey = createPrivateKey({
  key: Buffer.concat([
    WEBHOOK_ED25519_PKCS8_PREFIX,
    Buffer.from(WEBHOOK_ED25519_SEED, "utf8"),
  ]),
  format: "der",
  type: "pkcs8",
});
const ed25519PublicKey = createPublicKey(ed25519PrivateKey);
const ed25519WrongPublicKey = createPublicKey(
  createPrivateKey({
    key: Buffer.concat([
      WEBHOOK_ED25519_PKCS8_PREFIX,
      Buffer.from(WEBHOOK_ED25519_WRONG_SEED, "utf8"),
    ]),
    format: "der",
    type: "pkcs8",
  }),
);
const ed25519KeyResolver = (
  keyId: string,
): import("node:crypto").KeyObject | undefined =>
  keyId === WEBHOOK_ED25519_KEY_ID ? ed25519PublicKey : undefined;
const ed25519Webhook = buildSettlementWebhook(report, {
  signingKey: { keyId: WEBHOOK_ED25519_KEY_ID, privateKey: ed25519PrivateKey },
  now: WEBHOOK_NOW,
  eventId: WEBHOOK_EVENT_ID,
});
if (ed25519Webhook.keyId !== WEBHOOK_ED25519_KEY_ID) {
  throw new Error(
    "benchmark fixture failed: Ed25519 webhook keyId mismatch",
  );
}
const ed25519WebhookBody = JSON.stringify(ed25519Webhook.payload);
if (
  !verifySettlementWebhook(ed25519WebhookBody, ed25519Webhook.signature, {
    publicKey: ed25519PublicKey,
  }) ||
  !verifySettlementWebhook(ed25519WebhookBody, ed25519Webhook.signature, {
    keyResolver: ed25519KeyResolver,
    keyId: WEBHOOK_ED25519_KEY_ID,
  })
) {
  throw new Error(
    "benchmark fixture failed: Ed25519 webhook does not verify",
  );
}
if (
  verifySettlementWebhook(ed25519WebhookBody, ed25519Webhook.signature, {
    keyResolver: ed25519KeyResolver,
    keyId: WEBHOOK_ED25519_UNKNOWN_KEY_ID,
  })
) {
  throw new Error(
    "benchmark fixture failed: Ed25519 webhook unknown keyId must be false",
  );
}
if (
  verifySettlementWebhook(ed25519WebhookBody, ed25519Webhook.signature, {
    publicKey: ed25519WrongPublicKey,
  })
) {
  throw new Error(
    "benchmark fixture failed: Ed25519 webhook wrong key must be false",
  );
}
const ed25519TamperedBody = JSON.stringify({
  ...ed25519Webhook.payload,
  deposit: 10631,
});
if (
  verifySettlementWebhook(ed25519TamperedBody, ed25519Webhook.signature, {
    publicKey: ed25519PublicKey,
  })
) {
  throw new Error(
    "benchmark fixture failed: Ed25519 webhook tampered body must be false",
  );
}
const ndjsonEscrow = runNdjsonLifecycle();
if (ndjsonEscrow.state !== "RELEASED" || ndjsonEscrow.history.length !== 8) {
  throw new Error("benchmark fixture failed: NDJSON lifecycle shape");
}
// Detached plain copies, exactly what a persisted audit log looks like.
const ndjsonHistoryFixture: EscrowHistoryEntry[] = ndjsonEscrow.history.map(
  (e) => ({ ...e }),
);
if (!verifyHistoryChain(ndjsonHistoryFixture)) {
  throw new Error("benchmark fixture failed: NDJSON history chain");
}
// Quorum fixture self-check, outside the timed loop: the threshold
// boundary must be exact (4/9 does not reach quorum, 5/9 does), the
// counted approvals must match the votes cast, and a duplicate
// approval must be idempotent (no double count).
{
  const quorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < QUORUM_THRESHOLD - 1; i++) {
    quorum.approve(QUORUM_SIGNERS[i]!);
  }
  if (quorum.hasQuorum() || quorum.approvalCount() !== QUORUM_THRESHOLD - 1) {
    throw new Error("benchmark fixture failed: quorum below threshold");
  }
  quorum.approve(QUORUM_SIGNERS[QUORUM_THRESHOLD - 1]!);
  if (!quorum.hasQuorum() || quorum.approvalCount() !== QUORUM_THRESHOLD) {
    throw new Error("benchmark fixture failed: quorum at threshold");
  }
  quorum.approve(QUORUM_SIGNERS[0]!);
  if (
    quorum.approvalCount() !== QUORUM_THRESHOLD ||
    quorum.approvals().length !== QUORUM_THRESHOLD
  ) {
    throw new Error("benchmark fixture failed: duplicate approve double-counted");
  }
  const measured = runQuorumToThreshold();
  if (!measured.hasQuorum() || measured.approvalCount() !== QUORUM_THRESHOLD) {
    throw new Error("benchmark fixture failed: quorum accumulation shape");
  }
}

// ---------------------------------------------------------------------
// Quorum revoke-cycle fixture: hand-pinned expectations for one
// change-of-vote cycle on a fresh 5/9 quorum (fixed injected clock),
// cross-checked against test/revoke.test.ts — never derived by
// calling the implementation under test:
//   approve dao-1..dao-5 -> count 5, hasQuorum true,
//     approvals [dao-1, dao-2, dao-3, dao-4, dao-5]
//   revoke dao-3         -> count 4, hasQuorum false,
//     approvals [dao-1, dao-2, dao-4, dao-5]
//   re-approve dao-3     -> count 5, hasQuorum true,
//     approvals [dao-1, dao-2, dao-4, dao-5, dao-3]
//     (the re-approved signer returns LAST: approvals() is ordered
//     by each signer's latest approval, and the re-approval is the
//     latest entry in the log)
// ---------------------------------------------------------------------
const REVOKE_SIGNER = "dao-3";
const REVOKE_AT_THRESHOLD_APPROVALS: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-3",
  "dao-4",
  "dao-5",
];
const REVOKE_BELOW_APPROVALS: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-4",
  "dao-5",
];
const REVOKE_RESTORED_APPROVALS: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-4",
  "dao-5",
  "dao-3",
];

function checkQuorumRevokeState(
  quorum: Quorum,
  expectedCount: number,
  expectedHasQuorum: boolean,
  expectedApprovals: readonly string[],
  stage: string,
): void {
  const approvals = quorum.approvals();
  if (
    quorum.approvalCount() !== expectedCount ||
    quorum.hasQuorum() !== expectedHasQuorum ||
    approvals.length !== expectedApprovals.length ||
    approvals.some((s, i) => s !== expectedApprovals[i])
  ) {
    throw new Error(
      `benchmark self-check failed: quorum revoke cycle (${stage})`,
    );
  }
}

function runQuorumRevokeCycle(): Quorum {
  const quorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < QUORUM_THRESHOLD; i++) {
    quorum.approve(QUORUM_SIGNERS[i]!);
  }
  checkQuorumRevokeState(
    quorum,
    QUORUM_THRESHOLD,
    true,
    REVOKE_AT_THRESHOLD_APPROVALS,
    "at threshold",
  );
  quorum.revoke(REVOKE_SIGNER);
  checkQuorumRevokeState(
    quorum,
    QUORUM_THRESHOLD - 1,
    false,
    REVOKE_BELOW_APPROVALS,
    "after revoke",
  );
  quorum.approve(REVOKE_SIGNER);
  checkQuorumRevokeState(
    quorum,
    QUORUM_THRESHOLD,
    true,
    REVOKE_RESTORED_APPROVALS,
    "after re-approve",
  );
  return quorum;
}
// Pre-check outside the timed loop: one full revoke cycle runs
// clean before any number is reported.
runQuorumRevokeCycle();

// Revoke rejection probes (outside the timed loop, never timed):
// revoking an unknown signer and revoking a known signer that has
// not approved both throw their exact hand-pinned messages (from
// src/quorum.ts, cross-checked against test/revoke.test.ts) and
// leave the quorum's counted approvals unchanged.
{
  const probe = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => BASE_MS,
  });
  probe.approve(QUORUM_SIGNERS[0]!);
  let unknownError: unknown;
  try {
    probe.revoke("mallory");
  } catch (err) {
    unknownError = err;
  }
  if (
    !(unknownError instanceof Error) ||
    unknownError.message !== 'unknown quorum signer: "mallory"' ||
    probe.approvalCount() !== 1 ||
    probe.hasQuorum() !== false
  ) {
    throw new Error(
      "benchmark fixture failed: quorum revoke probe (unknown signer)",
    );
  }
  let notApprovedError: unknown;
  try {
    probe.revoke("dao-6");
  } catch (err) {
    notApprovedError = err;
  }
  if (
    !(notApprovedError instanceof Error) ||
    notApprovedError.message !==
      'cannot revoke: signer "dao-6" has not approved' ||
    probe.approvalCount() !== 1 ||
    probe.approvals().length !== 1 ||
    probe.approvals()[0] !== QUORUM_SIGNERS[0]
  ) {
    throw new Error(
      "benchmark fixture failed: quorum revoke probe (not approved)",
    );
  }
}

// ---------------------------------------------------------------------
// Quorum approval-expiry fixture: hand-pinned expectations for one
// expiry cycle on a fresh 5/9 quorum configured with
// `maxApprovalAgeMs` = 60s (the window test/quorumExpiry.test.ts
// uses) on an advancing injected clock, cross-checked against
// test/quorumExpiry.test.ts — never derived by calling the
// implementation under test. Approvals are recorded staggered:
//   dao-1 at BASE, dao-2 at BASE + 30s, dao-3..dao-5 at BASE + 60s
// Counting-view expectations at each pinned instant:
//   BASE + 60s     -> count 5, hasQuorum true,
//     approvals [dao-1, dao-2, dao-3, dao-4, dao-5], log 5
//     (dao-1's age is exactly the window: the boundary is
//     inclusive, so the boundary ticket still counts)
//   BASE + 60s + 1 -> count 4, hasQuorum false,
//     approvals [dao-2, dao-3, dao-4, dao-5], log 5
//     (dao-1 expired; expiry never deletes the audit log)
//   BASE + 90s     -> count 4, hasQuorum false,
//     approvals [dao-2, dao-3, dao-4, dao-5], log 5
//     (dao-2's age is now exactly the window: still counted)
//   BASE + 90s + 1 -> count 3, hasQuorum false,
//     approvals [dao-3, dao-4, dao-5], log 5 (dao-2 expired too)
//   re-approve dao-1 at BASE + 90s + 1
//                  -> count 4, hasQuorum false,
//     approvals [dao-3, dao-4, dao-5, dao-1], log 6
//     (the re-approved signer returns LAST: approvals() is
//     ordered by each signer's latest approval)
//   re-approve dao-2 at BASE + 90s + 1
//                  -> count 5, hasQuorum true,
//     approvals [dao-3, dao-4, dao-5, dao-1, dao-2], log 7
// ---------------------------------------------------------------------
const EXPIRY_WINDOW_MS = 60_000;
const EXPIRY_ALL_COUNTED: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-3",
  "dao-4",
  "dao-5",
];
const EXPIRY_AFTER_DAO1: readonly string[] = [
  "dao-2",
  "dao-3",
  "dao-4",
  "dao-5",
];
const EXPIRY_AFTER_DAO2: readonly string[] = ["dao-3", "dao-4", "dao-5"];
const EXPIRY_DAO1_RESTORED: readonly string[] = [
  "dao-3",
  "dao-4",
  "dao-5",
  "dao-1",
];
const EXPIRY_RESTORED: readonly string[] = [
  "dao-3",
  "dao-4",
  "dao-5",
  "dao-1",
  "dao-2",
];

function checkQuorumExpiryState(
  quorum: Quorum,
  expectedCount: number,
  expectedHasQuorum: boolean,
  expectedApprovals: readonly string[],
  expectedLogLength: number,
  stage: string,
): void {
  const approvals = quorum.approvals();
  if (
    quorum.approvalCount() !== expectedCount ||
    quorum.hasQuorum() !== expectedHasQuorum ||
    approvals.length !== expectedApprovals.length ||
    approvals.some((s, i) => s !== expectedApprovals[i]) ||
    quorum.approvalLog().length !== expectedLogLength
  ) {
    throw new Error(
      `benchmark self-check failed: quorum maxApprovalAgeMs expiry (${stage})`,
    );
  }
}

function runQuorumApprovalExpiry(): Quorum {
  let clockMs = BASE_MS;
  const quorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => clockMs,
    maxApprovalAgeMs: EXPIRY_WINDOW_MS,
  });
  quorum.approve(QUORUM_SIGNERS[0]!); // dao-1 at BASE
  clockMs = BASE_MS + 30_000;
  quorum.approve(QUORUM_SIGNERS[1]!); // dao-2 at BASE + 30s
  clockMs = BASE_MS + EXPIRY_WINDOW_MS;
  quorum.approve(QUORUM_SIGNERS[2]!); // dao-3..dao-5 at BASE + 60s
  quorum.approve(QUORUM_SIGNERS[3]!);
  quorum.approve(QUORUM_SIGNERS[4]!);
  checkQuorumExpiryState(
    quorum,
    QUORUM_THRESHOLD,
    true,
    EXPIRY_ALL_COUNTED,
    5,
    "all counted, dao-1 at boundary",
  );
  clockMs = BASE_MS + EXPIRY_WINDOW_MS + 1;
  checkQuorumExpiryState(
    quorum,
    QUORUM_THRESHOLD - 1,
    false,
    EXPIRY_AFTER_DAO1,
    5,
    "dao-1 expired",
  );
  clockMs = BASE_MS + 90_000;
  checkQuorumExpiryState(
    quorum,
    QUORUM_THRESHOLD - 1,
    false,
    EXPIRY_AFTER_DAO1,
    5,
    "dao-2 at boundary",
  );
  clockMs = BASE_MS + 90_001;
  checkQuorumExpiryState(
    quorum,
    QUORUM_THRESHOLD - 2,
    false,
    EXPIRY_AFTER_DAO2,
    5,
    "dao-2 expired",
  );
  quorum.approve(QUORUM_SIGNERS[0]!); // dao-1 re-approves at BASE + 90s + 1
  checkQuorumExpiryState(
    quorum,
    QUORUM_THRESHOLD - 1,
    false,
    EXPIRY_DAO1_RESTORED,
    6,
    "dao-1 re-approved",
  );
  quorum.approve(QUORUM_SIGNERS[1]!); // dao-2 re-approves at BASE + 90s + 1
  checkQuorumExpiryState(
    quorum,
    QUORUM_THRESHOLD,
    true,
    EXPIRY_RESTORED,
    7,
    "quorum restored",
  );
  return quorum;
}
// Pre-check outside the timed loop: one full expiry cycle runs
// clean before any number is reported.
runQuorumApprovalExpiry();

// Expiry retention probe (outside the timed loop, never timed):
// a quorum whose approvals have ALL expired still holds its
// complete audit log (expiry never deletes), and re-approving
// one expired signer restores exactly that signer's count with
// a fresh entry — pinned to its literal canonical timestamp —
// appended to the log.
{
  let probeClockMs = BASE_MS;
  const probe = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => probeClockMs,
    maxApprovalAgeMs: EXPIRY_WINDOW_MS,
  });
  for (let i = 0; i < QUORUM_THRESHOLD; i++) {
    probe.approve(QUORUM_SIGNERS[i]!);
  }
  probeClockMs = BASE_MS + EXPIRY_WINDOW_MS + 1;
  const logAfterExpiry = probe.approvalLog();
  if (
    probe.approvalCount() !== 0 ||
    probe.hasQuorum() !== false ||
    probe.approvals().length !== 0 ||
    logAfterExpiry.length !== QUORUM_THRESHOLD ||
    logAfterExpiry.some(
      (e, i) =>
        e.signerId !== QUORUM_SIGNERS[i] ||
        e.at !== "2026-01-01T00:00:00.000Z",
    )
  ) {
    throw new Error(
      "benchmark fixture failed: quorum expiry probe (log retention)",
    );
  }
  probe.approve(QUORUM_SIGNERS[0]!);
  const logAfterReapprove = probe.approvalLog();
  if (
    probe.approvalCount() !== 1 ||
    probe.approvals().length !== 1 ||
    probe.approvals()[0] !== QUORUM_SIGNERS[0] ||
    logAfterReapprove.length !== QUORUM_THRESHOLD + 1 ||
    logAfterReapprove[QUORUM_THRESHOLD]!.signerId !== QUORUM_SIGNERS[0] ||
    logAfterReapprove[QUORUM_THRESHOLD]!.at !== "2026-01-01T00:01:00.001Z"
  ) {
    throw new Error(
      "benchmark fixture failed: quorum expiry probe (re-approval)",
    );
  }
}

// ---------------------------------------------------------------------
// Quorum remaining-approvals fixture (backlog #1226): a fixed pinned
// 2-of-3 quorum with exactly one counted approval — dao-1 approved at
// the fixed injected clock, dao-2 and dao-3 not yet — so
// `remainingApprovals()` reads 1, the "1 to go" a multi-sig UI shows
// before the threshold is reached. `remainingApprovals()` is a pure
// read (`Math.max(0, threshold - approvalCount())` from the same
// counted set `approvalCount()` reads), so the one fixture is reused
// on every iteration. Hand-written expectation — written from the
// documented semantics in src/quorum.ts, never derived by calling
// `remainingApprovals()` itself (cross-checked against
// test/remainingApprovals.test.ts): remaining 1, count 1, no quorum.
// ---------------------------------------------------------------------
const REMAINING_APPROVALS_THRESHOLD = 2;
const REMAINING_APPROVALS_SIGNERS: readonly string[] =
  QUORUM_SIGNERS.slice(0, 3);
const REMAINING_APPROVALS_EXPECTED = 1;
const remainingApprovalsQuorum = createQuorum({
  threshold: REMAINING_APPROVALS_THRESHOLD,
  signers: REMAINING_APPROVALS_SIGNERS,
  now: () => BASE_MS,
});
remainingApprovalsQuorum.approve(REMAINING_APPROVALS_SIGNERS[0]!);
function checkRemainingApprovals(where: string): void {
  // One measured op is exactly one `remainingApprovals()` call; the
  // count / quorum cross-checks live in the fixture validation below,
  // not in the timed region.
  const remaining = remainingApprovalsQuorum.remainingApprovals();
  if (remaining !== REMAINING_APPROVALS_EXPECTED) {
    throw new Error(
      `benchmark ${where} failed: quorum remainingApprovals`,
    );
  }
}
// Fixture validation (outside the timed loop): the pinned quorum
// reads 1 remaining, 1 counted approval, no quorum, the one approval
// recorded in the log at the pinned timestamp.
if (
  remainingApprovalsQuorum.approvalCount() !== 1 ||
  remainingApprovalsQuorum.hasQuorum() !== false ||
  remainingApprovalsQuorum.approvals().length !== 1 ||
  remainingApprovalsQuorum.approvals()[0] !==
    REMAINING_APPROVALS_SIGNERS[0] ||
  remainingApprovalsQuorum.approvalLog().length !== 1 ||
  remainingApprovalsQuorum.approvalLog()[0]!.signerId !==
    REMAINING_APPROVALS_SIGNERS[0] ||
  remainingApprovalsQuorum.approvalLog()[0]!.at !==
    "2026-01-01T00:00:00.000Z"
) {
  throw new Error(
    "benchmark fixture failed: quorum remainingApprovals shape",
  );
}
checkRemainingApprovals("fixture");
// Pure-read check (outside the timed loop): two reads agree and the
// approval log is byte-identical before and after a call.
{
  const logBefore = JSON.stringify(
    remainingApprovalsQuorum.approvalLog(),
  );
  const first = remainingApprovalsQuorum.remainingApprovals();
  const second = remainingApprovalsQuorum.remainingApprovals();
  if (
    first !== REMAINING_APPROVALS_EXPECTED ||
    second !== REMAINING_APPROVALS_EXPECTED ||
    JSON.stringify(remainingApprovalsQuorum.approvalLog()) !== logBefore
  ) {
    throw new Error(
      "benchmark fixture failed: quorum remainingApprovals moved the quorum",
    );
  }
}
// Threshold / revoke / fresh-quorum probes (outside the timed loop,
// never timed): reaching the threshold reads 0 — and stays 0 for
// approvals past the threshold, never negative; revoking one vote
// raises it again and re-approving lowers it back; a fresh quorum
// reads the full threshold.
{
  const probe = createQuorum({
    threshold: REMAINING_APPROVALS_THRESHOLD,
    signers: REMAINING_APPROVALS_SIGNERS,
    now: () => BASE_MS,
  });
  if (probe.remainingApprovals() !== REMAINING_APPROVALS_THRESHOLD) {
    throw new Error(
      "benchmark fixture failed: fresh quorum remainingApprovals shape",
    );
  }
  probe.approve(REMAINING_APPROVALS_SIGNERS[0]);
  probe.approve(REMAINING_APPROVALS_SIGNERS[1]!);
  if (
    probe.remainingApprovals() !== 0 ||
    probe.hasQuorum() !== true
  ) {
    throw new Error(
      "benchmark fixture failed: quorum remainingApprovals at threshold",
    );
  }
  // Revoke while exactly at the threshold: one counted vote leaves,
  // so the remaining rises to 1 and the quorum drops below threshold.
  // (A third approval would still count, so the past-threshold pin
  // below runs after the re-approval, not before the revoke.)
  probe.revoke(REMAINING_APPROVALS_SIGNERS[1]!);
  if (probe.remainingApprovals() !== 1 || probe.hasQuorum() !== false) {
    throw new Error(
      "benchmark fixture failed: quorum remainingApprovals after revoke",
    );
  }
  probe.approve(REMAINING_APPROVALS_SIGNERS[1]!);
  if (probe.remainingApprovals() !== 0) {
    throw new Error(
      "benchmark fixture failed: quorum remainingApprovals after re-approve",
    );
  }
  probe.approve(REMAINING_APPROVALS_SIGNERS[2]!);
  if (probe.remainingApprovals() !== 0) {
    throw new Error(
      "benchmark fixture failed: quorum remainingApprovals past threshold",
    );
  }
}

// Restore fixture: a snapshot of that same 9-signer / threshold-5
// quorum shape, carrying 7 recorded approvals — dao-1..dao-7 approving
// in order, one second apart on a stepped fixed clock starting at
// BASE_MS (approval i at BASE_MS + i * 1000). Built once, outside the
// timed loop, then pushed through a JSON stringify/parse round-trip
// so the timed path restores exactly the plain-data form a persisted
// snapshot has after a restart. Hand-written expectations (NOT
// produced by the implementation): 7 approvals recorded, all 7 count
// (no expiry window is configured), the threshold of 5 is reached,
// the counted approvals are dao-1..dao-7 in record order, and the
// audit log holds exactly those 7 entries.
const RESTORE_APPROVAL_COUNT = 7;
const RESTORE_EXPECTED_APPROVALS: readonly string[] = QUORUM_SIGNERS.slice(
  0,
  RESTORE_APPROVAL_COUNT,
);
const RESTORE_CONFIG = {
  threshold: QUORUM_THRESHOLD,
  signers: QUORUM_SIGNERS,
  now: () => BASE_MS,
};
const restoreSnapshot: QuorumSnapshot = ((): QuorumSnapshot => {
  let clockMs = BASE_MS;
  const source = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => clockMs,
  });
  for (let i = 0; i < RESTORE_APPROVAL_COUNT; i++) {
    clockMs = BASE_MS + i * 1000;
    source.approve(QUORUM_SIGNERS[i]!);
  }
  return source.snapshot();
})();
const restorePersisted: unknown = JSON.parse(JSON.stringify(restoreSnapshot));
function checkRestoredQuorum(restored: Quorum): void {
  const approvals = restored.approvals();
  if (
    !restored.hasQuorum() ||
    restored.approvalCount() !== RESTORE_APPROVAL_COUNT ||
    approvals.length !== RESTORE_APPROVAL_COUNT ||
    approvals.some((s, i) => s !== RESTORE_EXPECTED_APPROVALS[i]) ||
    restored.approvalLog().length !== RESTORE_APPROVAL_COUNT
  ) {
    throw new Error("benchmark restore check failed: restored quorum shape");
  }
}
// Restore pre-checks (outside the timed loop): the restored quorum
// matches the hand-written expectations, and re-snapshotting it
// reproduces the persisted snapshot byte-for-byte (canonical JSON),
// so the timed path restores a snapshot that itself round-trips.
{
  const restored = restoreQuorum(RESTORE_CONFIG, restorePersisted);
  checkRestoredQuorum(restored);
  if (JSON.stringify(restored.snapshot()) !== JSON.stringify(restoreSnapshot)) {
    throw new Error("benchmark fixture failed: restored snapshot mismatch");
  }
}
// Quorum snapshot-export fixture: the export direction of the
// group-14 shape — a 9-signer / threshold-5 quorum carrying the
// same 7 recorded approvals (dao-1..dao-7, one second apart on a
// stepped fixed clock, approval i at BASE_MS + i * 1000), built
// once, outside the timed loop. `snapshot()` is pure, so the
// timed path re-exports this one source quorum on every
// iteration. Hand-written expectations — written out in full
// below, never derived by calling `snapshot()` itself:
//   - the envelope is exactly `{ v, threshold, signers,
//     approvals }` in that key order, with NO `maxApprovalAgeMs`
//     key (no expiry window is configured on this quorum);
//   - `signers` is the 9 bench signers in config order;
//   - `approvals` holds exactly the 7 entries below, in record
//     order, each `at` the canonical ISO form of its pinned
//     instant (BASE_MS + i * 1000, written out literally).
// The detached-copy and JSON-round-trip restore checks run
// ONCE, outside the timed loop, below; the timed path re-checks
// the full exported shape on every iteration (see
// `benchQuorumSnapshotExport`).
const QUORUM_EXPORT_APPROVAL_COUNT = 7;
const QUORUM_EXPORT_EXPECTED_APPROVALS: ReadonlyArray<{
  signerId: string;
  at: string;
}> = [
  { signerId: "dao-1", at: "2026-01-01T00:00:00.000Z" },
  { signerId: "dao-2", at: "2026-01-01T00:00:01.000Z" },
  { signerId: "dao-3", at: "2026-01-01T00:00:02.000Z" },
  { signerId: "dao-4", at: "2026-01-01T00:00:03.000Z" },
  { signerId: "dao-5", at: "2026-01-01T00:00:04.000Z" },
  { signerId: "dao-6", at: "2026-01-01T00:00:05.000Z" },
  { signerId: "dao-7", at: "2026-01-01T00:00:06.000Z" },
];
const quorumExportSource: Quorum = ((): Quorum => {
  let clockMs = BASE_MS;
  const source = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => clockMs,
  });
  for (let i = 0; i < QUORUM_EXPORT_APPROVAL_COUNT; i++) {
    clockMs = BASE_MS + i * 1000;
    source.approve(QUORUM_SIGNERS[i]!);
  }
  return source;
})();
function checkQuorumSnapshotExport(
  snapshot: QuorumSnapshot,
  where: string,
): void {
  if (
    snapshot.v !== 1 ||
    snapshot.threshold !== QUORUM_THRESHOLD ||
    Object.keys(snapshot).join(",") !== "v,threshold,signers,approvals" ||
    "maxApprovalAgeMs" in snapshot ||
    snapshot.signers.length !== QUORUM_SIGNERS.length ||
    snapshot.signers.some((s, i) => s !== QUORUM_SIGNERS[i]) ||
    snapshot.approvals.length !== QUORUM_EXPORT_APPROVAL_COUNT ||
    snapshot.approvals.some(
      (entry, i) =>
        entry.signerId !== QUORUM_EXPORT_EXPECTED_APPROVALS[i]!.signerId ||
        entry.at !== QUORUM_EXPORT_EXPECTED_APPROVALS[i]!.at,
    )
  ) {
    throw new Error(`benchmark ${where} failed: quorum snapshot export shape`);
  }
}
// Fixture validation (outside the timed loop): the fixture
// export matches the hand-written expectations above.
checkQuorumSnapshotExport(quorumExportSource.snapshot(), "fixture");
// Detached-copy check (outside the timed loop): mutating a
// returned snapshot — rewriting its first approval entry and
// appending an extra one — leaves a re-export from the same
// quorum unchanged.
{
  const detached = quorumExportSource.snapshot();
  detached.approvals[0] = { signerId: "dao-9", at: "2026-01-01T00:00:09.000Z" };
  detached.approvals.push({ signerId: "dao-8", at: "2026-01-01T00:00:07.000Z" });
  checkQuorumSnapshotExport(quorumExportSource.snapshot(), "fixture");
}
// JSON round-trip restore check (outside the timed loop): the
// export, pushed through the persisted JSON form, restores via
// `restoreQuorum` into a quorum that matches the group-14
// hand-written expectations and re-exports byte-for-byte the
// group-14 persisted snapshot (the two fixtures share one
// shape, so their exports must agree exactly).
{
  const persisted: unknown = JSON.parse(
    JSON.stringify(quorumExportSource.snapshot()),
  );
  const restored = restoreQuorum(RESTORE_CONFIG, persisted);
  checkRestoredQuorum(restored);
  if (JSON.stringify(restored.snapshot()) !== JSON.stringify(restoreSnapshot)) {
    throw new Error(
      "benchmark fixture failed: quorum export round-trip snapshot mismatch",
    );
  }
}
// Fan-out delivery fixture: the same settled report fanned out to 4
// fixed endpoints, each with its own signing secret, under the shared
// fixed `WEBHOOK_NOW` / `WEBHOOK_EVENT_ID` above. This library's
// delivery layer calls the global `fetch` (there is no fetchImpl
// option), so the fake is installed on `globalThis`: it records the
// calls of the current fan-out, then answers 200 immediately — no
// network, no randomness, and no retry sleep is ever reached on a 200.
const FANOUT_ENDPOINTS: SettlementWebhookEndpoint[] = [
  { url: "https://billing.example.com/hooks/settlement", secret: "bench-fanout-secret-billing" },
  { url: "https://risk.example.com/hooks/settlement", secret: "bench-fanout-secret-risk" },
  { url: "https://notifications.example.com/hooks/settlement", secret: "bench-fanout-secret-notifications" },
  { url: "https://ledger.example.com/hooks/settlement", secret: "bench-fanout-secret-ledger" },
];
let fanoutCalls: Array<{ url: string; body: string; signature: string }> = [];
const fanoutFetch: typeof fetch = async (input, init) => {
  fanoutCalls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function runFanout() {
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const out = await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
    now: WEBHOOK_NOW,
    eventId: WEBHOOK_EVENT_ID,
  });
  if (
    out.results.length !== FANOUT_ENDPOINTS.length ||
    out.delivered !== FANOUT_ENDPOINTS.length ||
    out.failed !== 0 ||
    out.results.some((r, i) => !r.ok || r.attempts !== 1 || r.status !== 200 || r.url !== FANOUT_ENDPOINTS[i]!.url) ||
    fanoutCalls.length !== FANOUT_ENDPOINTS.length ||
    fanoutCalls.some((c) => c.body !== fanoutCalls[0]!.body) ||
    JSON.parse(fanoutCalls[0]!.body).eventId !== WEBHOOK_EVENT_ID
  ) {
    throw new Error("benchmark self-check failed: deliverSettlementWebhookToMany");
  }
  return out;
}

// One-time fixture validation (outside the timed loop): every endpoint
// received a copy signed with its OWN secret.
await runFanout();
for (const [i, endpoint] of FANOUT_ENDPOINTS.entries()) {
  const call = fanoutCalls.find((c) => c.url === endpoint.url);
  if (!call || !verifySettlementWebhook(call.body, call.signature, endpoint.secret!)) {
    throw new Error(
      `benchmark fixture failed: fan-out endpoint ${i} signature does not verify`,
    );
  }
}

// Day-end pipeline fixture (backlog #812, the bench variant of the
// #809 test row): the batch-report row, the batch-webhook row, and
// the fan-out row never ran as one measured op, so the whole
// reconciliation job — reports -> webhooks -> first delivery to 4
// endpoints — had no steady-state cost row. One measured op is:
//   buildSettlementReports(batchInputs) — the fixed 4-input batch
//     (released / refunded / released / per-item error, checked by
//     checkBatchResults);
//   buildSettlementWebhooks(results, { secret: WEBHOOK_SECRET,
//     now: WEBHOOK_NOW, eventIdFactory: fresh counter }) — 3 signed
//     webhooks with bench-batch-event-1..3, error forwarded, checked
//     by checkBatchWebhooks (which re-verifies every signature);
//   deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS,
//     { now: WEBHOOK_NOW, eventId: built eventId }) per successful
//     report — 3 settlements x 4 endpoints = 12 first-attempt
//     deliveries through a fake global fetch answering 200
//     immediately. Zero network, no retry sleep is ever reached.
// Per-iteration self-check: each fan-out reports delivered 4 /
// failed 0 with results in endpoint order (attempts 1, status 200),
// exactly 12 fetch calls, each endpoint receiving its 3 settlements
// in batch order with bodies byte-identical to the built webhook
// payloads, and no call carrying the batch's error escrow
// (BENCH-BATCH-004). The delivery layer rebuilds the payload from
// the report (see the #809 honesty note), so threading the built
// eventId back in as the fan-out option is what makes the delivered
// body byte-identical to the built one — that threading is exactly
// what this row pins.
// Outside the timed loop, every endpoint's copy is pinned to verify
// under that endpoint's own secret and under no other endpoint's
// secret (the per-iteration check pins body identity, not crypto,
// so the crypto check runs once).
let batchPipelineCalls: Array<{ url: string; body: string; signature: string }> = [];
const batchPipelineFetch: typeof fetch = async (input, init) => {
  batchPipelineCalls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function runBatchPipelineDelivery(): Promise<void> {
  batchPipelineCalls = [];
  globalThis.fetch = batchPipelineFetch;
  const results = buildSettlementReports(batchInputs);
  checkBatchResults(results);
  const built = buildSettlementWebhooks(results, {
    secret: WEBHOOK_SECRET,
    now: WEBHOOK_NOW,
    eventIdFactory: batchWebhookEventIdFactory(),
  });
  checkBatchWebhooks(built);
  const successful = built.filter((entry) => entry.webhook !== undefined);
  for (let i = 0; i < built.length; i++) {
    const entry = built[i]!;
    if (entry.webhook === undefined || results[i]!.report === undefined) {
      continue;
    }
    const out = await deliverSettlementWebhookToMany(
      results[i]!.report!,
      FANOUT_ENDPOINTS,
      {
        now: WEBHOOK_NOW,
        eventId: entry.webhook.payload.eventId,
      },
    );
    if (
      out.delivered !== FANOUT_ENDPOINTS.length ||
      out.failed !== 0 ||
      out.results.some(
        (r, j) =>
          !r.ok ||
          r.attempts !== 1 ||
          r.status !== 200 ||
          r.url !== FANOUT_ENDPOINTS[j]!.url,
      )
    ) {
      throw new Error(
        "benchmark self-check failed: batch pipeline delivery fan-out",
      );
    }
  }
  if (batchPipelineCalls.length !== 12) {
    throw new Error(
      "benchmark self-check failed: batch pipeline delivery call count",
    );
  }
  if (batchPipelineCalls.some((c) => c.body.includes("BENCH-BATCH-004"))) {
    throw new Error(
      "benchmark self-check failed: batch pipeline delivered the error escrow",
    );
  }
  for (const endpoint of FANOUT_ENDPOINTS) {
    const mine = batchPipelineCalls.filter((c) => c.url === endpoint.url);
    if (mine.length !== successful.length) {
      throw new Error(
        "benchmark self-check failed: batch pipeline delivery per-endpoint count",
      );
    }
    for (let i = 0; i < successful.length; i++) {
      if (mine[i]!.body !== JSON.stringify(successful[i]!.webhook!.payload)) {
        throw new Error(
          "benchmark self-check failed: batch pipeline delivery body mismatch",
        );
      }
    }
  }
}

// One-time fixture validation (outside the timed loop): every
// endpoint's copy verifies under its own secret and no other's.
await runBatchPipelineDelivery();
for (const endpoint of FANOUT_ENDPOINTS) {
  const mine = batchPipelineCalls.filter((c) => c.url === endpoint.url);
  for (const call of mine) {
    if (!verifySettlementWebhook(call.body, call.signature, endpoint.secret!)) {
      throw new Error(
        "benchmark fixture failed: batch pipeline endpoint signature does not verify",
      );
    }
    for (const other of FANOUT_ENDPOINTS) {
      if (
        other.url !== endpoint.url &&
        verifySettlementWebhook(call.body, call.signature, other.secret!)
      ) {
        throw new Error(
          "benchmark fixture failed: batch pipeline signature verifies under a foreign secret",
        );
      }
    }
  }
}

// Fan-out per-endpoint `timeoutMs` override fixture:
// `deliverSettlementWebhookToMany` resolves each endpoint's timeout
// from `endpoint.timeoutMs ?? opts.timeoutMs` (the `SettlementWebhookEndpoint.timeoutMs`
// per-endpoint override), and an endpoint that fails — retries
// exhausted, or a pre-flight configuration failure — is reported as
// that endpoint's own `{ ok: false, attempts, error }` result: it
// never fails or delays the other endpoints. Three fixed endpoints:
// one pins a tiny per-endpoint `timeoutMs` override (10 ms, retries
// 0) and hangs — the fake `fetch` installed on `globalThis` only
// ever rejects its request when the per-attempt timer aborts,
// exactly like the single-target timeout fixture — while the other
// two answer 200 immediately under the call-level `timeoutMs: 5000`.
// The timed runner pins, on every iteration, that results keep input
// order, that the slow endpoint fails with the pinned timeout text,
// and that the two fast endpoints keep the normal success shape —
// this is the per-endpoint timeout isolation the plain fan-out row
// never exercises. Honest limit: the pinned 10 ms timeout wait is
// the object under test on every timed iteration — no elapsed-time
// (wall-clock) assertion is made anywhere. No network, no
// randomness.
const FANOUT_TIMEOUT_ENDPOINT_URL =
  "https://slow.example.com/hooks/settlement";
const FANOUT_TIMEOUT_ENDPOINTS: SettlementWebhookEndpoint[] = [
  {
    url: FANOUT_TIMEOUT_ENDPOINT_URL,
    secret: "bench-fanout-timeout-secret-slow",
    timeoutMs: 10,
    retries: 0,
  },
  {
    url: "https://fast-a.example.com/hooks/settlement",
    secret: "bench-fanout-timeout-secret-fast-a",
  },
  {
    url: "https://fast-b.example.com/hooks/settlement",
    secret: "bench-fanout-timeout-secret-fast-b",
  },
];
const FANOUT_TIMEOUT_ERROR =
  `webhook delivery to ${FANOUT_TIMEOUT_ENDPOINT_URL} failed after 1 attempt: ` +
  "webhook delivery timed out after 10ms";
const FANOUT_TIMEOUT_CALL_OPTS = {
  now: WEBHOOK_NOW,
  eventId: WEBHOOK_EVENT_ID,
  retries: 0,
  backoffMs: 0,
  timeoutMs: 5000,
};
let fanoutTimeoutCalls: Array<{
  url: string;
  body: string;
  signature: string;
}> = [];
const fanoutTimeoutFetch: typeof fetch = async (input, init) => {
  fanoutTimeoutCalls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
  });
  if (String(input) === FANOUT_TIMEOUT_ENDPOINT_URL) {
    // The slow endpoint: hangs until the per-attempt timeout aborts
    // the request (the only thing that can end this attempt).
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === null || signal === undefined) {
        reject(
          new Error("benchmark hanging fetch received no request signal"),
        );
        return;
      }
      if (signal.aborted) {
        reject(new Error("benchmark hanging fetch aborted"));
        return;
      }
      signal.addEventListener(
        "abort",
        () => reject(new Error("benchmark hanging fetch aborted")),
        { once: true },
      );
    });
  }
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

function checkFanoutTimeoutResult(
  out: Awaited<ReturnType<typeof deliverSettlementWebhookToMany>>,
  why: string,
): void {
  const slow = out.results[0]!;
  const fastA = out.results[1]!;
  const fastB = out.results[2]!;
  if (
    out.results.length !== FANOUT_TIMEOUT_ENDPOINTS.length ||
    slow.url !== FANOUT_TIMEOUT_ENDPOINT_URL ||
    fastA.url !== FANOUT_TIMEOUT_ENDPOINTS[1]!.url ||
    fastB.url !== FANOUT_TIMEOUT_ENDPOINTS[2]!.url ||
    slow.ok !== false ||
    slow.attempts !== 1 ||
    slow.error !== FANOUT_TIMEOUT_ERROR ||
    fastA.ok !== true ||
    fastA.attempts !== 1 ||
    fastA.status !== 200 ||
    fastB.ok !== true ||
    fastB.attempts !== 1 ||
    fastB.status !== 200 ||
    out.delivered !== 2 ||
    out.failed !== 1 ||
    fanoutTimeoutCalls.filter((c) => c.url === FANOUT_TIMEOUT_ENDPOINT_URL)
      .length !== 1 ||
    fanoutTimeoutCalls.filter(
      (c) => c.url === FANOUT_TIMEOUT_ENDPOINTS[1]!.url,
    ).length !== 1 ||
    fanoutTimeoutCalls.filter(
      (c) => c.url === FANOUT_TIMEOUT_ENDPOINTS[2]!.url,
    ).length !== 1
  ) {
    throw new Error(`benchmark self-check failed: ${why}`);
  }
}

async function runFanoutTimeoutDelivery() {
  fanoutTimeoutCalls = [];
  globalThis.fetch = fanoutTimeoutFetch;
  const out = await deliverSettlementWebhookToMany(
    report,
    FANOUT_TIMEOUT_ENDPOINTS,
    FANOUT_TIMEOUT_CALL_OPTS,
  );
  checkFanoutTimeoutResult(
    out,
    "deliverSettlementWebhookToMany per-endpoint timeoutMs override",
  );
}

// One-time fixture validation (outside the timed loop): the timed
// runner re-checks all of it on every iteration.
await runFanoutTimeoutDelivery();

// Illegal per-endpoint override (outside the timed loop, never
// timed): `timeoutMs: 0` on one endpoint must fail only that
// endpoint — the pinned configuration error, `attempts` exactly 0
// (the delivery layer rejects the merged options before any
// request), zero fetch calls for it — while the other two endpoints
// deliver normally.
{
  const illegalEndpoints: SettlementWebhookEndpoint[] = [
    {
      url: FANOUT_TIMEOUT_ENDPOINT_URL,
      secret: "bench-fanout-timeout-secret-slow",
      timeoutMs: 0,
      retries: 0,
    },
    {
      url: "https://fast-a.example.com/hooks/settlement",
      secret: "bench-fanout-timeout-secret-fast-a",
    },
    {
      url: "https://fast-b.example.com/hooks/settlement",
      secret: "bench-fanout-timeout-secret-fast-b",
    },
  ];
  let illegalCalls = 0;
  const illegalFetch: typeof fetch = async () => {
    illegalCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = illegalFetch;
  const out = await deliverSettlementWebhookToMany(
    report,
    illegalEndpoints,
    FANOUT_TIMEOUT_CALL_OPTS,
  );
  const slow = out.results[0]!;
  const fastA = out.results[1]!;
  const fastB = out.results[2]!;
  if (
    out.results.length !== 3 ||
    slow.ok !== false ||
    slow.attempts !== 0 ||
    slow.error !==
      "cannot deliver settlement webhook: timeoutMs must be a positive number, got 0" ||
    fastA.ok !== true ||
    fastB.ok !== true ||
    out.delivered !== 2 ||
    out.failed !== 1 ||
    illegalCalls !== 2
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhookToMany per-endpoint timeoutMs illegal override shape",
    );
  }
}

// No-override fan-out shape (outside the timed loop, never timed):
// the same three endpoints with no per-endpoint overrides deliver
// normally — the per-endpoint override is opt-in, the pre-override
// fan-out behavior is unchanged.
{
  const noOverrideEndpoints: SettlementWebhookEndpoint[] = [
    {
      url: "https://slow.example.com/hooks/settlement",
      secret: "bench-fanout-timeout-secret-slow",
    },
    {
      url: "https://fast-a.example.com/hooks/settlement",
      secret: "bench-fanout-timeout-secret-fast-a",
    },
    {
      url: "https://fast-b.example.com/hooks/settlement",
      secret: "bench-fanout-timeout-secret-fast-b",
    },
  ];
  let noOverrideCalls = 0;
  const noOverrideFetch: typeof fetch = async () => {
    noOverrideCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = noOverrideFetch;
  const out = await deliverSettlementWebhookToMany(
    report,
    noOverrideEndpoints,
    FANOUT_TIMEOUT_CALL_OPTS,
  );
  if (
    out.delivered !== 3 ||
    out.failed !== 0 ||
    out.results.some(
      (r, i) =>
        !r.ok ||
        r.attempts !== 1 ||
        r.status !== 200 ||
        r.url !== noOverrideEndpoints[i]!.url,
    ) ||
    noOverrideCalls !== 3
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhookToMany no-override fan-out shape",
    );
  }
}

// Fan-out limits fixture: `deliverSettlementWebhookToMany` with the
// `maxEndpoints` / `overallDeadlineMs` options backlog #630 landed and
// the demo #649 segment shows over a loopback server — here measured
// as a cost path through a fake `fetch` installed on `globalThis`
// (no network, no randomness), with the same two endpoint batches
// the #630 tests pin, adapted to bench-local values where the loop
// cost forces it:
//  - over-cap batch: 3 endpoints under `maxEndpoints: 2` throw the
//    pinned cap error before any request, so the fake fetch records
//    0 calls. This half of the timed iteration costs nothing but
//    the validation itself — the cap is a pre-flight check, not a
//    delivery, and its throughput is the validation's throughput.
//  - deadline batch: one fast endpoint (200 immediately) and one
//    hanging endpoint (never answers until its request signal
//    aborts, exactly like the fan-out timeout fixture) under
//    `overallDeadlineMs: 50` with a 10,000 ms per-attempt timeout
//    and `retries: 0`, so the deadline — not the per-attempt
//    timeout and not a retry — is the only thing that can stop
//    the hanging delivery. The deadline value is bench-local:
//    the fake fetch answers in microseconds, so 50 ms still
//    proves the deadline path while keeping the 3,000-iteration
//    timed loop tractable (a 100 ms deadline would add ~5
//    minutes of pure waiting to every bench run); the 100 ms
//    semantics are pinned by the #630 unit tests and the #649
//    demo segment instead. The fast result is kept, the
//    hanging result carries the pinned deadline error after
//    exactly 1 attempt, and the aggregate reads delivered 1 /
//    failed 1 with `deadlineExceeded: true`. Honest limit: the
//    deadline wait itself is the object under test on every
//    timed iteration — no elapsed-time assertion is made
//    anywhere.
const FANOUT_LIMIT_FAST_URL =
  "https://limit-fast.example.com/hooks/settlement";
const FANOUT_LIMIT_HANG_URL =
  "https://limit-hang.example.com/hooks/settlement";
const FANOUT_LIMIT_CAP = 2;
const FANOUT_LIMIT_DEADLINE_MS = 50;
const FANOUT_LIMIT_CAP_ERROR =
  "cannot deliver settlement webhook to many endpoints: 3 endpoints exceed maxEndpoints 2";
const FANOUT_LIMIT_DEADLINE_ERROR =
  `settlement webhook delivery timed out: overall deadline of ${FANOUT_LIMIT_DEADLINE_MS}ms exceeded`;
const FANOUT_LIMIT_ENDPOINTS: SettlementWebhookEndpoint[] = [
  {
    url: FANOUT_LIMIT_FAST_URL,
    secret: "bench-fanout-limit-secret-fast",
  },
  {
    url: FANOUT_LIMIT_HANG_URL,
    secret: "bench-fanout-limit-secret-hang",
  },
];
const FANOUT_LIMIT_CALL_OPTS = {
  now: WEBHOOK_NOW,
  eventId: WEBHOOK_EVENT_ID,
  retries: 0,
  backoffMs: 0,
  timeoutMs: 10000,
};
let fanoutLimitCalls: Array<{
  url: string;
  body: string;
  signature: string;
}> = [];
const fanoutLimitFetch: typeof fetch = async (input, init) => {
  fanoutLimitCalls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
  });
  if (String(input) === FANOUT_LIMIT_HANG_URL) {
    // The hanging endpoint: never answers until the overall
    // deadline aborts the request (the only thing that can end
    // this attempt, as the per-attempt timeout is 10,000 ms).
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === null || signal === undefined) {
        reject(
          new Error("benchmark hanging fetch received no request signal"),
        );
        return;
      }
      if (signal.aborted) {
        reject(new Error("benchmark hanging fetch aborted"));
        return;
      }
      signal.addEventListener(
        "abort",
        () => reject(new Error("benchmark hanging fetch aborted")),
        { once: true },
      );
    });
  }
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

function checkFanoutLimitResult(
  out: Awaited<ReturnType<typeof deliverSettlementWebhookToMany>>,
  why: string,
): void {
  const fast = out.results[0]!;
  const hang = out.results[1]!;
  if (
    out.results.length !== FANOUT_LIMIT_ENDPOINTS.length ||
    fast.url !== FANOUT_LIMIT_FAST_URL ||
    hang.url !== FANOUT_LIMIT_HANG_URL ||
    fast.ok !== true ||
    fast.attempts !== 1 ||
    fast.status !== 200 ||
    hang.ok !== false ||
    hang.attempts !== 1 ||
    hang.error !== FANOUT_LIMIT_DEADLINE_ERROR ||
    out.delivered !== 1 ||
    out.failed !== 1 ||
    out.deadlineExceeded !== true ||
    fanoutLimitCalls.filter((c) => c.url === FANOUT_LIMIT_FAST_URL)
      .length !== 1 ||
    fanoutLimitCalls.filter((c) => c.url === FANOUT_LIMIT_HANG_URL)
      .length !== 1
  ) {
    throw new Error(`benchmark self-check failed: ${why}`);
  }
}

async function runFanoutLimits() {
  // Over-cap half: 3 endpoints under maxEndpoints 2 throw the
  // pinned cap error before any request.
  fanoutLimitCalls = [];
  globalThis.fetch = fanoutLimitFetch;
  let capError = "";
  try {
    await deliverSettlementWebhookToMany(
      report,
      [
        ...FANOUT_LIMIT_ENDPOINTS,
        {
          url: "https://limit-fast-b.example.com/hooks/settlement",
          secret: "bench-fanout-limit-secret-fast-b",
        },
      ],
      { ...FANOUT_LIMIT_CALL_OPTS, maxEndpoints: FANOUT_LIMIT_CAP },
    );
  } catch (err) {
    capError = err instanceof Error ? err.message : String(err);
  }
  if (
    capError !== FANOUT_LIMIT_CAP_ERROR ||
    fanoutLimitCalls.length !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhookToMany fan-out limits cap",
    );
  }
  // Deadline half: fast + hanging under the overall deadline.
  fanoutLimitCalls = [];
  globalThis.fetch = fanoutLimitFetch;
  const out = await deliverSettlementWebhookToMany(
    report,
    FANOUT_LIMIT_ENDPOINTS,
    {
      ...FANOUT_LIMIT_CALL_OPTS,
      overallDeadlineMs: FANOUT_LIMIT_DEADLINE_MS,
    },
  );
  checkFanoutLimitResult(
    out,
    "deliverSettlementWebhookToMany fan-out limits deadline",
  );
}

// One-time fixture validation (outside the timed loop): the timed
// runner re-checks all of it on every iteration.
await runFanoutLimits();

// Invalid cap (outside the timed loop, never timed): `maxEndpoints:
// 0` throws the pinned configuration error before any request,
// with zero fetch calls.
{
  let invalidCapError = "";
  fanoutLimitCalls = [];
  globalThis.fetch = fanoutLimitFetch;
  try {
    await deliverSettlementWebhookToMany(
      report,
      FANOUT_LIMIT_ENDPOINTS,
      { ...FANOUT_LIMIT_CALL_OPTS, maxEndpoints: 0 },
    );
  } catch (err) {
    invalidCapError = err instanceof Error ? err.message : String(err);
  }
  if (
    invalidCapError !==
      "cannot deliver settlement webhook to many endpoints: maxEndpoints must be a positive integer, got 0" ||
    fanoutLimitCalls.length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhookToMany fan-out limits invalid cap shape",
    );
  }
}

// Cap-equal fan-out (outside the timed loop, never timed): exactly
// the cap passes, both endpoints deliver, deadlineExceeded false —
// the cap is a ceiling, not a reservation. Two fast endpoints, not
// the fast + hanging pair: with no deadline set, the hanging
// endpoint could only fail on its 10,000 ms per-attempt timeout,
// which would make this shape a timeout test, not a cap test.
{
  const capEqualEndpoints: SettlementWebhookEndpoint[] = [
    {
      url: FANOUT_LIMIT_FAST_URL,
      secret: "bench-fanout-limit-secret-fast",
    },
    {
      url: "https://limit-fast-b.example.com/hooks/settlement",
      secret: "bench-fanout-limit-secret-fast-b",
    },
  ];
  fanoutLimitCalls = [];
  globalThis.fetch = fanoutLimitFetch;
  const out = await deliverSettlementWebhookToMany(
    report,
    capEqualEndpoints,
    { ...FANOUT_LIMIT_CALL_OPTS, maxEndpoints: FANOUT_LIMIT_CAP },
  );
  if (
    out.delivered !== 2 ||
    out.failed !== 0 ||
    out.deadlineExceeded !== false ||
    out.results.some(
      (r, i) =>
        !r.ok ||
        r.attempts !== 1 ||
        r.status !== 200 ||
        r.url !== capEqualEndpoints[i]!.url,
    ) ||
    fanoutLimitCalls.length !== 2
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhookToMany fan-out limits cap-equal shape",
    );
  }
}

// Delivery-header fixture: the same settled report's signed webhook
// (`webhook`, built once above via `buildSettlementWebhook`)
// delivered to a real loopback HTTP server — not a fake fetch — so
// the wire headers are captured exactly as a receiver would see
// them. The server answers 500 on the first attempt of each
// delivery and 200 on the retry; the loopback URL is plaintext
// http, so `allowInsecureHttp: true` is required (the delivery
// layer refuses plaintext http by default), and backoffMs 0 keeps
// the retry immediate. The genuine fetch is restored from
// ORIGINAL_FETCH because earlier fixtures replaced globalThis.fetch
// with counting fakes.
interface HeaderDeliveryCall {
  eventId: string | undefined;
  idempotencyKey: string | undefined;
  signature: string | undefined;
  body: string;
}
let headerCalls: HeaderDeliveryCall[] = [];
let headerAttemptCount = 0;
const headerServer = createServer(
  (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      headerCalls.push({
        eventId: req.headers["x-event-id"] as string | undefined,
        idempotencyKey: req.headers["idempotency-key"] as string | undefined,
        signature: req.headers["x-signature"] as string | undefined,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      headerAttemptCount++;
      // First attempt of each delivery fails, the retry succeeds:
      // the count is reset before every delivery (and before the
      // forged-header probe below), so odd counts are first attempts.
      const status = headerAttemptCount % 2 === 1 ? 500 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(status === 200 ? "{}" : "boom");
    });
  },
);
await new Promise<void>((resolve) =>
  headerServer.listen(0, "127.0.0.1", resolve),
);
const headerServerAddress = headerServer.address() as AddressInfo;
const HEADER_DELIVERY_URL = `http://127.0.0.1:${headerServerAddress.port}/hooks/settlement`;

function checkHeaderDeliveryCalls(calls: HeaderDeliveryCall[]): void {
  if (calls.length !== 2) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook delivery headers call count",
    );
  }
  for (const call of calls) {
    if (
      call.eventId !== webhook.payload.eventId ||
      call.idempotencyKey !== webhook.payload.eventId ||
      call.signature !== webhook.signature ||
      call.body !== webhookBody
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhook delivery headers mismatch",
      );
    }
  }
  if (
    calls[0]!.eventId !== calls[1]!.eventId ||
    calls[0]!.idempotencyKey !== calls[1]!.idempotencyKey
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook delivery headers changed across retry",
    );
  }
}

async function runHeaderDelivery() {
  headerCalls = [];
  headerAttemptCount = 0;
  globalThis.fetch = ORIGINAL_FETCH;
  const result = await deliverSettlementWebhook(HEADER_DELIVERY_URL, webhook, {
    retries: 1,
    backoffMs: 0,
    allowInsecureHttp: true,
  });
  if (result.attempts !== 2 || result.status !== 200) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook delivery headers result",
    );
  }
  checkHeaderDeliveryCalls(headerCalls);
  return result;
}

// One-time fixture validation (outside the timed loop): one honest
// delivery pins the header contract, then two transport-hint probes
// pin the #567/#576 semantics — a forged header value does not break
// body verification (verification takes body + signature + secret
// only; the headers are not signature-covered, so a receiver must
// trust the verified body eventId, never the header), while a body
// with a mutated eventId fails verification (the signature does
// cover the body eventId).
await runHeaderDelivery();
{
  // Forged-header probe: a raw POST carrying lying headers but the
  // honest body + signature must still verify.
  headerCalls = [];
  headerAttemptCount = 0;
  globalThis.fetch = ORIGINAL_FETCH;
  await ORIGINAL_FETCH(HEADER_DELIVERY_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature": webhook.signature,
      "x-event-id": "forged-event-id",
      "idempotency-key": "forged-event-id",
    },
    body: webhookBody,
  });
  if (
    headerCalls.length !== 1 ||
    headerCalls[0]!.eventId !== "forged-event-id" ||
    headerCalls[0]!.idempotencyKey !== "forged-event-id" ||
    !verifySettlementWebhook(
      headerCalls[0]!.body,
      headerCalls[0]!.signature ?? "",
      WEBHOOK_SECRET,
    )
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook forged headers must not break body verification",
    );
  }
  // Mutated-body probe: the same signature over a body whose eventId
  // was swapped must fail — the signature covers the body eventId.
  const mutatedBody = JSON.stringify({
    ...webhook.payload,
    eventId: "mutated-event-id",
  });
  if (
    verifySettlementWebhook(mutatedBody, webhook.signature, WEBHOOK_SECRET)
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook mutated body eventId must fail verification",
    );
  }
}

// Jitter-delivery fixture: the same settled report's signed webhook
// (`webhook`, built once above via `buildSettlementWebhook`)
// delivered over a fake fetch answering 500 on the first two
// attempts of every delivery and 200 on the third, with backoffMs
// 100 and retries 2. The 500 path carries no Retry-After hint, so
// no hint clamping is involved; the jitter spread is the only
// thing moving the waits. The delivery layer has no sleep
// injection point (unlike the dataquest sister bench, whose
// `deliverPayoutWebhook` accepts a `sleepImpl`), so the waits are
// recorded by wrapping the global `setTimeout` for the delivery
// only — the same technique the #679 demo segment uses: a timer
// counts as a backoff wait only when its creation stack includes
// `sleepAbortable` (per-attempt timeout timers and transport
// timers are filtered out by their own stacks), the recorded wait
// is the computed jittered value, and the timer itself is
// shortened to 0 ms so the row measures delivery logic, not a
// wall-clock backoff. The wrapper is restored in a finally block
// after every delivery, so other bench rows never see it.
const JITTER_DELIVERY_URL =
  "https://settlement-jitter.example.com/hooks/settlement";
const JITTER_BACKOFF_MS = 100;
const JITTER_JITTER_MS = 1000;
const JITTER_RETRIES = 2;
let jitterActiveSleeps: number[] | null = null;
// Node's setTimeout function object carries a `__promisify__`
// property (and the DOM and Node declarations disagree on its
// return type), so a plain wrapper is not assignable to its type —
// assign through one narrow function type instead; at runtime this
// still replaces (and later restores) the same global timer.
type JitterTimerFn = (
  callback: (...args: never[]) => void,
  ms?: number,
  ...args: never[]
) => unknown;
const jitterGlobalTimers = globalThis as unknown as {
  setTimeout: JitterTimerFn;
};
const jitterOriginalSetTimeout = jitterGlobalTimers.setTimeout;
const jitterRecordingSetTimeout = (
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
    // Record only: the backoff wait itself is not waited, so the
    // timed row stays a logic-throughput row, not a sleep timer.
    return jitterOriginalSetTimeout(callback, 0, ...args);
  }
  return jitterOriginalSetTimeout(callback, ms, ...args);
};

async function runJitterDelivery(jitterMs: number): Promise<number[]> {
  let calls = 0;
  const jitterFetch: typeof fetch = async () => {
    calls++;
    const status = calls % 3 === 0 ? 200 : 500;
    return new Response(status === 200 ? "{}" : "boom", {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  const sleeps: number[] = [];
  globalThis.fetch = jitterFetch;
  jitterActiveSleeps = sleeps;
  jitterGlobalTimers.setTimeout = jitterRecordingSetTimeout;
  try {
    const result = await deliverSettlementWebhook(
      JITTER_DELIVERY_URL,
      webhook,
      {
        backoffMs: JITTER_BACKOFF_MS,
        jitterMs,
        retries: JITTER_RETRIES,
      },
    );
    if (
      result.status !== 200 ||
      result.attempts !== JITTER_RETRIES + 1 ||
      calls !== JITTER_RETRIES + 1 ||
      sleeps.length !== JITTER_RETRIES
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhook jitterMs backoff",
      );
    }
  } finally {
    jitterActiveSleeps = null;
    jitterGlobalTimers.setTimeout = jitterOriginalSetTimeout;
  }
  if (jitterMs > 0) {
    const bases = [JITTER_BACKOFF_MS, JITTER_BACKOFF_MS * 2];
    const inWindow = sleeps.every(
      (sleep, i) => sleep >= bases[i]! && sleep <= bases[i]! + jitterMs,
    );
    if (!inWindow) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhook jitterMs sleep outside [backoff, backoff + jitterMs]",
      );
    }
  } else if (
    sleeps[0] !== JITTER_BACKOFF_MS ||
    sleeps[1] !== JITTER_BACKOFF_MS * 2
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook jitterMs=0 not pure exponential",
    );
  }
  return sleeps;
}

// One-time fixture validation (outside the timed loop): one
// jittered and one zero-jitter delivery each, then the
// deterministic jitter probe — with Math.random stubbed to the
// fixed sequence [0, 0.5], the two jittered sleeps must be exactly
// [100, 700] (100 + 0 * 1000, then 200 + 0.5 * 1000), proving the
// spread is applied per attempt on top of the exponential base,
// not once and not at all; with jitterMs 0 the same stubbed
// sequence must still sleep exactly [100, 200], proving the random
// source is never consulted when jitter is off. The stub is
// restored in a finally block, and the restore itself is asserted.
await runJitterDelivery(JITTER_JITTER_MS);
await runJitterDelivery(0);
{
  const originalRandom = Math.random;
  const stubSequence = [0, 0.5];
  let stubIndex = 0;
  Math.random = () => stubSequence[stubIndex++ % stubSequence.length]!;
  try {
    const stubbed = await runJitterDelivery(JITTER_JITTER_MS);
    if (stubbed[0] !== 100 || stubbed[1] !== 700) {
      throw new Error(
        "benchmark fixture failed: deliverSettlementWebhook jitterMs deterministic spread",
      );
    }
    const stubbedZero = await runJitterDelivery(0);
    if (stubbedZero[0] !== 100 || stubbedZero[1] !== 200) {
      throw new Error(
        "benchmark fixture failed: deliverSettlementWebhook jitterMs=0 ignores Math.random",
      );
    }
  } finally {
    Math.random = originalRandom;
  }
  if (Math.random !== originalRandom) {
    throw new Error(
      "benchmark fixture failed: Math.random not restored after jitter probe",
    );
  }
}

// Fan-out jitter fixture: the same settled report fanned out via
// `deliverSettlementWebhookToMany` to 4 fixed endpoints — one flaky
// endpoint on a 500 / 500 / 200 script plus three endpoints answering
// 200 immediately — under call-level `jitterMs` (backoffMs 100,
// retries 2, the same constants as the single-target jitter fixture
// above). This is the combination the plain fan-out row and the
// single-target jitter row never exercise together: the fan-out runs
// its endpoints concurrently, so the flaky endpoint's two jittered
// backoff waits must be recorded exactly once each (the healthy
// endpoints never sleep), and the healthy endpoints must still
// deliver on their first attempt while the flaky one backs off —
// neither serialized behind the retries nor cross-wired with them.
// The waits reuse the #63 `setTimeout` wrapper (only timers created
// inside `sleepAbortable` count, shortened to 0 ms, restored in a
// finally block after every fan-out), and the fake fetch counts
// calls per URL so the per-endpoint attempt counts are pinned, not
// just the aggregate. Each endpoint signs with its own secret, so
// the one-time validation below also verifies every copy under its
// own secret, exactly like the plain fan-out fixture.
const FANOUT_JITTER_FLAKY_URL =
  "https://flaky.example.com/hooks/settlement";
const FANOUT_JITTER_ENDPOINTS: SettlementWebhookEndpoint[] = [
  { url: FANOUT_JITTER_FLAKY_URL, secret: "bench-fanout-jitter-secret-flaky" },
  { url: "https://billing.example.com/hooks/settlement", secret: "bench-fanout-jitter-secret-billing" },
  { url: "https://risk.example.com/hooks/settlement", secret: "bench-fanout-jitter-secret-risk" },
  { url: "https://ledger.example.com/hooks/settlement", secret: "bench-fanout-jitter-secret-ledger" },
];
let fanoutJitterCalls: Array<{ url: string; body: string; signature: string }> =
  [];
async function runFanoutJitterDelivery(jitterMs: number): Promise<number[]> {
  const callsByUrl = new Map<string, number>();
  fanoutJitterCalls = [];
  const fanoutJitterFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    fanoutJitterCalls.push({
      url,
      body: String(init?.body ?? ""),
      signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
    });
    const attempt = (callsByUrl.get(url) ?? 0) + 1;
    callsByUrl.set(url, attempt);
    const status = url === FANOUT_JITTER_FLAKY_URL && attempt < 3 ? 500 : 200;
    return new Response(status === 200 ? "{}" : "boom", {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  const sleeps: number[] = [];
  globalThis.fetch = fanoutJitterFetch;
  jitterActiveSleeps = sleeps;
  jitterGlobalTimers.setTimeout = jitterRecordingSetTimeout;
  try {
    const out = await deliverSettlementWebhookToMany(
      report,
      FANOUT_JITTER_ENDPOINTS,
      {
        now: WEBHOOK_NOW,
        eventId: WEBHOOK_EVENT_ID,
        backoffMs: JITTER_BACKOFF_MS,
        jitterMs,
        retries: JITTER_RETRIES,
      },
    );
    if (
      out.results.length !== FANOUT_JITTER_ENDPOINTS.length ||
      out.delivered !== FANOUT_JITTER_ENDPOINTS.length ||
      out.failed !== 0 ||
      out.results.some(
        (r, i) => !r.ok || r.url !== FANOUT_JITTER_ENDPOINTS[i]!.url,
      ) ||
      out.results[0]!.attempts !== JITTER_RETRIES + 1 ||
      out.results[0]!.status !== 200 ||
      out.results.slice(1).some((r) => r.attempts !== 1 || r.status !== 200) ||
      (callsByUrl.get(FANOUT_JITTER_FLAKY_URL) ?? 0) !== JITTER_RETRIES + 1 ||
      FANOUT_JITTER_ENDPOINTS.slice(1).some(
        (e) => (callsByUrl.get(e.url) ?? 0) !== 1,
      ) ||
      fanoutJitterCalls.length !== FANOUT_JITTER_ENDPOINTS.length + JITTER_RETRIES ||
      sleeps.length !== JITTER_RETRIES
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany jitterMs fan-out",
      );
    }
  } finally {
    jitterActiveSleeps = null;
    jitterGlobalTimers.setTimeout = jitterOriginalSetTimeout;
  }
  if (jitterMs > 0) {
    const bases = [JITTER_BACKOFF_MS, JITTER_BACKOFF_MS * 2];
    const inWindow = sleeps.every(
      (sleep, i) => sleep >= bases[i]! && sleep <= bases[i]! + jitterMs,
    );
    if (!inWindow) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany jitterMs sleep outside [backoff, backoff + jitterMs]",
      );
    }
  } else if (
    sleeps[0] !== JITTER_BACKOFF_MS ||
    sleeps[1] !== JITTER_BACKOFF_MS * 2
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhookToMany jitterMs=0 not pure exponential",
    );
  }
  return sleeps;
}

// One-time fixture validation (outside the timed loop): one jittered
// and one zero-jitter fan-out each, every endpoint's copy verified
// under its own secret, then the deterministic jitter probe — with
// Math.random stubbed to the fixed sequence [0, 0.5], the flaky
// endpoint's two jittered waits must be exactly [100, 700] (the
// healthy endpoints never consult the random source: they never
// retry), and the zero-jitter waits exactly [100, 200]; the stub is
// restored in a finally block, and the restore itself is asserted.
await runFanoutJitterDelivery(JITTER_JITTER_MS);
await runFanoutJitterDelivery(0);
for (const endpoint of FANOUT_JITTER_ENDPOINTS) {
  const call = fanoutJitterCalls.find((c) => c.url === endpoint.url);
  if (
    !call ||
    !verifySettlementWebhook(call.body, call.signature, endpoint.secret!)
  ) {
    throw new Error(
      `benchmark fixture failed: fan-out jitter endpoint ${endpoint.url} signature does not verify`,
    );
  }
}
{
  const originalRandom = Math.random;
  const stubSequence = [0, 0.5];
  let stubIndex = 0;
  Math.random = () => stubSequence[stubIndex++ % stubSequence.length]!;
  try {
    const stubbed = await runFanoutJitterDelivery(JITTER_JITTER_MS);
    if (stubbed[0] !== 100 || stubbed[1] !== 700) {
      throw new Error(
        "benchmark fixture failed: deliverSettlementWebhookToMany jitterMs deterministic spread",
      );
    }
    const stubbedZero = await runFanoutJitterDelivery(0);
    if (stubbedZero[0] !== 100 || stubbedZero[1] !== 200) {
      throw new Error(
        "benchmark fixture failed: deliverSettlementWebhookToMany jitterMs=0 ignores Math.random",
      );
    }
  } finally {
    Math.random = originalRandom;
  }
  if (Math.random !== originalRandom) {
    throw new Error(
      "benchmark fixture failed: Math.random not restored after fan-out jitter probe",
    );
  }
}

// Fan-out maxRetryDelayMs fixture: the same settled report fanned out via
// `deliverSettlementWebhookToMany` to 4 fixed endpoints — one rate-limited
// endpoint answering 429 with `Retry-After: 31536000` (a one-year hint, in
// seconds) on its first attempt and 200 on the retry, plus three endpoints
// answering 200 immediately — under a call-level `maxRetryDelayMs` of 50.
// This is the combination the plain fan-out row (#8), the fan-out jitter
// row (#64), and the single-target clamp row (#48) never exercise
// together: the fan-out must pass the call-level cap through to the
// per-endpoint delivery (src/webhooks.ts, ToMany path), so the runaway
// hint is clamped to exactly 50 ms for the hinted endpoint only, while
// the healthy endpoints deliver on their first attempt and never sleep.
// The wait is recorded with the same `setTimeout` wrapper as #63/#64
// (only timers created inside `sleepAbortable` count, shortened to 0 ms,
// wrapper restored after every fan-out), so the row measures fan-out +
// clamp logic, not a wall-clock backoff, and no elapsed-time assertion
// is made anywhere.
const FANOUT_MAXRETRY_HINTED_URL =
  "https://rate-limited.example.com/hooks/settlement";
const FANOUT_MAXRETRY_CAP_MS = 50;
const FANOUT_MAXRETRY_ENDPOINTS: SettlementWebhookEndpoint[] = [
  { url: FANOUT_MAXRETRY_HINTED_URL, secret: "bench-fanout-maxretry-secret-limited" },
  { url: "https://billing.example.com/hooks/settlement", secret: "bench-fanout-maxretry-secret-billing" },
  { url: "https://risk.example.com/hooks/settlement", secret: "bench-fanout-maxretry-secret-risk" },
  { url: "https://ledger.example.com/hooks/settlement", secret: "bench-fanout-maxretry-secret-ledger" },
];
let fanoutMaxRetryCalls: Array<{ url: string; body: string; signature: string }> =
  [];
async function runFanoutMaxRetryDelivery(): Promise<number[]> {
  const callsByUrl = new Map<string, number>();
  fanoutMaxRetryCalls = [];
  const fanoutMaxRetryFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    fanoutMaxRetryCalls.push({
      url,
      body: String(init?.body ?? ""),
      signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
    });
    const attempt = (callsByUrl.get(url) ?? 0) + 1;
    callsByUrl.set(url, attempt);
    const rateLimited = url === FANOUT_MAXRETRY_HINTED_URL && attempt === 1;
    return new Response(rateLimited ? "rate limited" : "{}", {
      status: rateLimited ? 429 : 200,
      headers: rateLimited
        ? { "content-type": "application/json", "retry-after": DELIVERY_MAX_RETRY_DELAY_HINT }
        : { "content-type": "application/json" },
    });
  };
  const sleeps: number[] = [];
  globalThis.fetch = fanoutMaxRetryFetch;
  jitterActiveSleeps = sleeps;
  jitterGlobalTimers.setTimeout = jitterRecordingSetTimeout;
  try {
    const out = await deliverSettlementWebhookToMany(
      report,
      FANOUT_MAXRETRY_ENDPOINTS,
      {
        now: WEBHOOK_NOW,
        eventId: WEBHOOK_EVENT_ID,
        maxRetryDelayMs: FANOUT_MAXRETRY_CAP_MS,
        backoffMs: 0,
        retries: 2,
      },
    );
    if (
      out.results.length !== FANOUT_MAXRETRY_ENDPOINTS.length ||
      out.delivered !== FANOUT_MAXRETRY_ENDPOINTS.length ||
      out.failed !== 0 ||
      out.results.some(
        (r, i) => !r.ok || r.url !== FANOUT_MAXRETRY_ENDPOINTS[i]!.url,
      ) ||
      out.results[0]!.attempts !== 2 ||
      out.results[0]!.status !== 200 ||
      out.results.slice(1).some((r) => r.attempts !== 1 || r.status !== 200) ||
      (callsByUrl.get(FANOUT_MAXRETRY_HINTED_URL) ?? 0) !== 2 ||
      FANOUT_MAXRETRY_ENDPOINTS.slice(1).some(
        (e) => (callsByUrl.get(e.url) ?? 0) !== 1,
      ) ||
      fanoutMaxRetryCalls.length !== FANOUT_MAXRETRY_ENDPOINTS.length + 1 ||
      sleeps.length !== 1 ||
      sleeps[0] !== FANOUT_MAXRETRY_CAP_MS
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany maxRetryDelayMs fan-out",
      );
    }
  } finally {
    jitterActiveSleeps = null;
    jitterGlobalTimers.setTimeout = jitterOriginalSetTimeout;
  }
  return sleeps;
}

// One-time fixture validation (outside the timed loop): one clamped
// fan-out, every endpoint's copy verified under its own secret, then an
// illegal call-level cap pinned to its exact configuration error with
// zero fetch calls (the call-level validation runs before any request,
// exactly like the single-target clamp row).
await runFanoutMaxRetryDelivery();
for (const endpoint of FANOUT_MAXRETRY_ENDPOINTS) {
  const call = fanoutMaxRetryCalls.find((c) => c.url === endpoint.url);
  if (
    !call ||
    !verifySettlementWebhook(call.body, call.signature, endpoint.secret!)
  ) {
    throw new Error(
      `benchmark fixture failed: fan-out maxRetryDelay endpoint ${endpoint.url} signature does not verify`,
    );
  }
}
{
  let illegalCalls = 0;
  const illegalFetch: typeof fetch = async () => {
    illegalCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = illegalFetch;
  let illegalError: unknown;
  try {
    await deliverSettlementWebhookToMany(report, FANOUT_MAXRETRY_ENDPOINTS, {
      now: WEBHOOK_NOW,
      eventId: WEBHOOK_EVENT_ID,
      maxRetryDelayMs: -1,
    });
  } catch (err) {
    illegalError = err;
  }
  if (
    !(illegalError instanceof Error) ||
    illegalError.message !== DELIVERY_MAX_RETRY_DELAY_ILLEGAL_ERROR ||
    illegalCalls !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhookToMany maxRetryDelayMs illegal shape",
    );
  }
}

// Single-target delivery fixture: the same settled report's signed
// webhook (`webhook`, built once above via `buildSettlementWebhook`)
// delivered alone to one fixed endpoint through a fake `fetch`
// installed on `globalThis` (the delivery layer calls the global
// `fetch`; there is no fetchImpl option): the fake records the call
// and answers 200 immediately — no network, no randomness, and no
// retry sleep is ever reached on a 200 (backoffMs 0 regardless).
const SINGLE_DELIVERY_URL = "https://settlement.example.com/hooks/settlement";
let singleCalls: Array<{ url: string; body: string; signature: string }> = [];
const singleFetch: typeof fetch = async (input, init) => {
  singleCalls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function runSingleDelivery() {
  singleCalls = [];
  globalThis.fetch = singleFetch;
  const result = await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
    backoffMs: 0,
  });
  if (
    result.attempts !== 1 ||
    result.status !== 200 ||
    singleCalls.length !== 1 ||
    singleCalls[0]!.url !== SINGLE_DELIVERY_URL ||
    singleCalls[0]!.body !== webhookBody ||
    singleCalls[0]!.signature !== webhook.signature
  ) {
    throw new Error("benchmark self-check failed: deliverSettlementWebhook");
  }
  return result;
}

// One-time fixture validation (outside the timed loop): the captured
// signature verifies over the captured body under the bench secret.
await runSingleDelivery();
if (
  !verifySettlementWebhook(singleCalls[0]!.body, singleCalls[0]!.signature, WEBHOOK_SECRET)
) {
  throw new Error(
    "benchmark fixture failed: single-target signature does not verify",
  );
}

// Retry-exhaustion check (outside the timed loop, never timed): a
// persistent-500 script with retries 2 and backoffMs 0 must throw the
// exact hand-pinned exhaustion message after exactly 3 attempts.
{
  let exhaustedCalls = 0;
  const exhaustedFetch: typeof fetch = async () => {
    exhaustedCalls++;
    return new Response("boom", {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = exhaustedFetch;
  let exhaustedError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      retries: 2,
      backoffMs: 0,
    });
  } catch (err) {
    exhaustedError = err;
  }
  const expectedExhausted =
    `webhook delivery to ${SINGLE_DELIVERY_URL} failed after 3 attempts: ` +
    "server responded with status 500";
  if (
    !(exhaustedError instanceof Error) ||
    exhaustedError.message !== expectedExhausted ||
    exhaustedCalls !== 3
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook exhaustion shape",
    );
  }
}

// Single-target injected-sleep delivery fixture (backlog #1632): the
// same settled report's signed webhook (`webhook`, built once above
// via `buildSettlementWebhook`) delivered alone to the same fixed
// endpoint as the plain single-target row, but through the injected
// `fetchImpl` / `sleepImpl` options (#1625) instead of the global
// `fetch` and the default `setTimeout` sleep: the fake fetch records
// the call and answers 200 immediately, the injected sleep is a no-op
// that records every wait it is asked for. No network, no randomness,
// and no retry sleep is ever reached on a 200 (backoffMs 0 and an
// injected no-op sleep regardless) — the difference from the plain
// row is that the timed path now exercises the injection points a
// caller with a custom transport or clock actually uses, so the two
// numbers isolate the cost of the injection points themselves.
let injectedSleepCalls: Array<{ url: string; body: string; signature: string }> =
  [];
const injectedSleepFetch: SettlementWebhookFetchImpl = async (url, init) => {
  injectedSleepCalls.push({
    url,
    body: String(init.body ?? ""),
    signature: String(new Headers(init.headers).get("x-signature") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
const injectedSleeps: number[] = [];
const injectedNoSleep = async (ms: number) => {
  injectedSleeps.push(ms);
};

async function runSingleDeliveryInjectedSleep() {
  injectedSleepCalls = [];
  injectedSleeps.length = 0;
  const result = await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
    fetchImpl: injectedSleepFetch,
    sleepImpl: injectedNoSleep,
    backoffMs: 0,
  });
  if (
    result.attempts !== 1 ||
    result.status !== 200 ||
    injectedSleepCalls.length !== 1 ||
    injectedSleepCalls[0]!.url !== SINGLE_DELIVERY_URL ||
    injectedSleepCalls[0]!.body !== webhookBody ||
    injectedSleepCalls[0]!.signature !== webhook.signature ||
    !verifySettlementWebhook(
      injectedSleepCalls[0]!.body,
      injectedSleepCalls[0]!.signature,
      WEBHOOK_SECRET,
    ) ||
    injectedSleeps.length !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook injected sleep",
    );
  }
  return result;
}

// One-time fixture validation (outside the timed loop): the captured
// signature verifies over the captured body under the bench secret,
// and the 200 path never asked the injected sleep to wait.
await runSingleDeliveryInjectedSleep();

// Retry-exhaustion check (outside the timed loop, never timed): a
// persistent-500 script with retries 2 and backoffMs 0 must throw the
// exact hand-pinned exhaustion message after exactly 3 attempts —
// and the injected sleep must have been asked for exactly the two
// backoff waits (0 ms each), proving the retry path really went
// through the injected sleep instead of the default timer.
{
  let injectedExhaustedCalls = 0;
  const injectedExhaustedFetch: SettlementWebhookFetchImpl = async () => {
    injectedExhaustedCalls++;
    return new Response("boom", {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };
  const injectedExhaustedSleeps: number[] = [];
  let injectedExhaustedError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      fetchImpl: injectedExhaustedFetch,
      sleepImpl: async (ms: number) => {
        injectedExhaustedSleeps.push(ms);
      },
      retries: 2,
      backoffMs: 0,
    });
  } catch (err) {
    injectedExhaustedError = err;
  }
  const expectedInjectedExhausted =
    `webhook delivery to ${SINGLE_DELIVERY_URL} failed after 3 attempts: ` +
    "server responded with status 500";
  if (
    !(injectedExhaustedError instanceof Error) ||
    injectedExhaustedError.message !== expectedInjectedExhausted ||
    injectedExhaustedCalls !== 3 ||
    injectedExhaustedSleeps.length !== 2 ||
    injectedExhaustedSleeps.some((ms) => ms !== 0)
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook injected-sleep exhaustion shape",
    );
  }
}

// Single-target Ed25519 delivery fixture (backlog #1603): the same
// settled report's Ed25519-signed webhook (`ed25519Webhook`, built
// once above via `buildSettlementWebhook` with `signingKey`)
// delivered alone to the same fixed endpoint through a fake `fetch`
// installed on `globalThis`: the fake records the call — url, body,
// signature, and the `X-Key-Id` header — and answers 200
// immediately. No network, no randomness, and no retry sleep is ever
// reached on a 200 (backoffMs 0 regardless). The Ed25519 path is the
// delivery half of the #1567 `signingKey` / `X-Key-Id` forwarding
// the build and verify rows already measure; this row closes the
// pair by timing the signed POST itself.
let singleEd25519Calls: Array<{
  url: string;
  body: string;
  signature: string;
  keyId: string;
}> = [];
const singleEd25519Fetch: typeof fetch = async (input, init) => {
  singleEd25519Calls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
    keyId: String(new Headers(init?.headers).get("x-key-id") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function runSingleDeliveryEd25519() {
  singleEd25519Calls = [];
  globalThis.fetch = singleEd25519Fetch;
  const result = await deliverSettlementWebhook(
    SINGLE_DELIVERY_URL,
    ed25519Webhook,
    { backoffMs: 0 },
  );
  const call = singleEd25519Calls[0];
  if (
    result.attempts !== 1 ||
    result.status !== 200 ||
    singleEd25519Calls.length !== 1 ||
    call === undefined ||
    call.url !== SINGLE_DELIVERY_URL ||
    call.body !== ed25519WebhookBody ||
    call.signature !== ed25519Webhook.signature ||
    !call.signature.startsWith("ed25519=") ||
    call.keyId !== WEBHOOK_ED25519_KEY_ID ||
    !verifySettlementWebhook(call.body, call.signature, {
      publicKey: ed25519PublicKey,
    })
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook Ed25519",
    );
  }
  return result;
}

// One-time fixture validation (outside the timed loop): the timed
// runner re-checks the captured signature on every iteration, so
// this single pass pins the fixture shape — one call, the pinned
// `ed25519=` signature, the pinned keyId header — before any
// number is reported.
await runSingleDeliveryEd25519();

// Ed25519 fan-out delivery fixture (backlog #1609): the same settled
// report fanned out to 3 fixed endpoints through a fake `fetch`
// installed on `globalThis` — two endpoints carry the pinned Ed25519
// `signingKey` (one gateway key fanning out to two receivers), the
// third carries BOTH a secret and a `signingKey`, the #1567
// bad-credential shape (see the `fan-out: an endpoint with neither
// credential, or both, fails only itself` test): it must fail as its
// own per-endpoint result — 0 attempts, no request — while the other
// two deliver. The fake records url, body, signature, and the
// `X-Key-Id` header of every call and answers 200 immediately. No
// network, no randomness, and no retry sleep is ever reached.
const FANOUT_ED25519_ENDPOINTS: SettlementWebhookEndpoint[] = [
  {
    url: "https://billing.example.com/hooks/settlement",
    signingKey: {
      keyId: WEBHOOK_ED25519_KEY_ID,
      privateKey: ed25519PrivateKey,
    },
  },
  {
    url: "https://risk.example.com/hooks/settlement",
    signingKey: {
      keyId: WEBHOOK_ED25519_KEY_ID,
      privateKey: ed25519PrivateKey,
    },
  },
  {
    url: "https://ledger.example.com/hooks/settlement",
    secret: "bench-fanout-ed25519-bad-credential-secret",
    signingKey: {
      keyId: WEBHOOK_ED25519_KEY_ID,
      privateKey: ed25519PrivateKey,
    },
  },
];
const FANOUT_ED25519_BAD_CREDENTIAL_ERROR =
  "cannot deliver settlement webhook to many endpoints: endpoints[2] pass either 'secret' or 'signingKey', not both";
let fanoutEd25519Calls: Array<{
  url: string;
  body: string;
  signature: string;
  keyId: string;
}> = [];
const fanoutEd25519Fetch: typeof fetch = async (input, init) => {
  fanoutEd25519Calls.push({
    url: String(input),
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
    keyId: String(new Headers(init?.headers).get("x-key-id") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function runFanoutEd25519() {
  fanoutEd25519Calls = [];
  globalThis.fetch = fanoutEd25519Fetch;
  const out = await deliverSettlementWebhookToMany(
    report,
    FANOUT_ED25519_ENDPOINTS,
    {
      now: WEBHOOK_NOW,
      eventId: WEBHOOK_EVENT_ID,
    },
  );
  const bad = out.results[2];
  if (
    out.results.length !== FANOUT_ED25519_ENDPOINTS.length ||
    out.delivered !== 2 ||
    out.failed !== 1 ||
    out.results.some(
      (r, i) =>
        i < 2 &&
        (!r.ok ||
          r.attempts !== 1 ||
          r.status !== 200 ||
          r.url !== FANOUT_ED25519_ENDPOINTS[i]!.url),
    ) ||
    bad === undefined ||
    bad.ok ||
    bad.attempts !== 0 ||
    bad.error !== FANOUT_ED25519_BAD_CREDENTIAL_ERROR ||
    fanoutEd25519Calls.length !== 2 ||
    fanoutEd25519Calls.some((c) => c.body !== fanoutEd25519Calls[0]!.body) ||
    JSON.parse(fanoutEd25519Calls[0]!.body).eventId !== WEBHOOK_EVENT_ID ||
    fanoutEd25519Calls.some(
      (c) =>
        !c.signature.startsWith("ed25519=") ||
        c.keyId !== WEBHOOK_ED25519_KEY_ID ||
        !verifySettlementWebhook(c.body, c.signature, {
          publicKey: ed25519PublicKey,
        }),
    )
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhookToMany Ed25519 fan-out",
    );
  }
  return out;
}

// One-time fixture validation (outside the timed loop): the timed
// runner re-checks the 2-delivered / 1-failed shape, the pinned bad
// credential error, and both captured signatures on every iteration,
// so this single pass pins the fixture shape — two good endpoints,
// one bad-credential endpoint, zero calls for the bad one — before
// any number is reported.
await runFanoutEd25519();

// Pre-aborted delivery fixture: the same signed webhook (`webhook`,
// built once above) delivered with a signal that is already aborted
// before the call, through a counting fake `fetch` installed on
// `globalThis` (the delivery layer calls the global `fetch`; there
// is no fetchImpl option): the fake would answer 200 immediately,
// but the pre-aborted check runs before any request, so it must
// never be reached — the call count stays at exactly zero on every
// iteration. No network, no randomness, and no wall clock.
let abortedCalls = 0;
const abortedFetch: typeof fetch = async () => {
  abortedCalls++;
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};
const abortedController = new AbortController();
abortedController.abort();

async function runPreAbortedDelivery() {
  globalThis.fetch = abortedFetch;
  let abortedError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      signal: abortedController.signal,
    });
  } catch (err) {
    abortedError = err;
  }
  if (
    !(abortedError instanceof Error) ||
    abortedError.message !== DELIVERY_ABORTED_ERROR ||
    abortedCalls !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook pre-aborted",
    );
  }
}

// One-time fixture validation (outside the timed loop): the
// pre-aborted call itself rejects with the pinned error and zero
// fetch calls (the timed runner re-checks both on every iteration).
await runPreAbortedDelivery();

// Bad-signal check (outside the timed loop, never timed): a
// non-AbortSignal `signal` value must throw the exact pinned
// configuration error before any request — the counting fake
// fetch above must still be at zero calls afterwards.
{
  globalThis.fetch = abortedFetch;
  let badSignalError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      signal: "bench-not-a-signal" as unknown as AbortSignal,
    });
  } catch (err) {
    badSignalError = err;
  }
  if (
    !(badSignalError instanceof Error) ||
    badSignalError.message !== DELIVERY_BAD_SIGNAL_ERROR ||
    abortedCalls !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook bad signal shape",
    );
  }
}

// Un-aborted signal check (outside the timed loop, never timed): a
// signal that never aborts must leave the normal delivery path
// untouched — one fetch, answered 200, result { status: 200,
// attempts: 1 }.
{
  let liveSignalCalls = 0;
  const liveSignalFetch: typeof fetch = async () => {
    liveSignalCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = liveSignalFetch;
  const liveController = new AbortController();
  const liveResult = await deliverSettlementWebhook(
    SINGLE_DELIVERY_URL,
    webhook,
    { signal: liveController.signal },
  );
  if (
    liveResult.status !== 200 ||
    liveResult.attempts !== 1 ||
    liveSignalCalls !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook un-aborted signal shape",
    );
  }
}

// maxRetryDelayMs clamp fixture: the same signed webhook (`webhook`,
// built once above) delivered with `maxRetryDelayMs: 0` through a
// fake `fetch` installed on `globalThis` (the delivery layer calls
// the global `fetch`; there is no fetchImpl option): the fake answers
// 429 with `Retry-After: 31536000` (31,536,000 seconds — a one-year
// hint) on the first call of each run and 200 on the second. The
// delivery layer parses the hint to 31,536,000,000 ms and clamps it
// with `Math.min(hinted, maxRetryDelayMs)` to exactly 0, so the retry
// is immediate — no real sleep ever happens. The call count is reset
// at the start of every run, so each run must see exactly two calls.
// No network, no randomness, and no wall clock.
let clampCalls = 0;
const clampFetch: typeof fetch = async () => {
  clampCalls++;
  if (clampCalls === 1) {
    return new Response("rate limited", {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": DELIVERY_MAX_RETRY_DELAY_HINT,
      },
    });
  }
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function runMaxRetryDelayClampDelivery() {
  clampCalls = 0;
  globalThis.fetch = clampFetch;
  const result = await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
    maxRetryDelayMs: 0,
  });
  if (
    result.status !== 200 ||
    result.attempts !== 2 ||
    clampCalls !== 2
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook maxRetryDelayMs clamp",
    );
  }
  return result;
}

// One-time fixture validation (outside the timed loop): the clamped
// delivery itself resolves with the pinned shape after exactly two
// fetch calls (the timed runner re-checks all of it on every
// iteration).
await runMaxRetryDelayClampDelivery();

// Illegal maxRetryDelayMs check (outside the timed loop, never
// timed): a negative cap must throw the exact pinned configuration
// error before any request — the counting fake fetch above must
// still be at zero calls for this run afterwards.
{
  let illegalCalls = 0;
  const illegalFetch: typeof fetch = async () => {
    illegalCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = illegalFetch;
  let illegalError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      maxRetryDelayMs: -1,
    });
  } catch (err) {
    illegalError = err;
  }
  if (
    !(illegalError instanceof Error) ||
    illegalError.message !== DELIVERY_MAX_RETRY_DELAY_ILLEGAL_ERROR ||
    illegalCalls !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook maxRetryDelayMs illegal shape",
    );
  }
}

// Hint-less 5xx fallback check (outside the timed loop, never
// timed): a 500 without any `Retry-After` hint, then a 200, must
// keep the exponential-backoff fallback shape — with backoffMs 0
// the computed backoff is 0, so no real waiting happens and the
// result is `{ status: 200, attempts: 2 }` after exactly two calls.
{
  let fallbackCalls = 0;
  const fallbackFetch: typeof fetch = async () => {
    fallbackCalls++;
    if (fallbackCalls === 1) {
      return new Response("boom", {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = fallbackFetch;
  const fallbackResult = await deliverSettlementWebhook(
    SINGLE_DELIVERY_URL,
    webhook,
    { backoffMs: 0, maxRetryDelayMs: 0 },
  );
  if (
    fallbackResult.status !== 200 ||
    fallbackResult.attempts !== 2 ||
    fallbackCalls !== 2
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook 5xx backoff fallback shape",
    );
  }
}

// timeoutMs timeout fixture: the same signed webhook (`webhook`,
// built once above) delivered with `timeoutMs: 10` and
// `retries: 0` through a hanging fake `fetch` installed on
// `globalThis` (the delivery layer calls the global `fetch`;
// there is no fetchImpl option): the fake only ever rejects
// when its request signal aborts, so the pinned short timeout
// is the only thing that can end the attempt — the delivery
// fails after exactly 1 attempt with the pinned timeout text
// as its last cause, and the fake is called exactly once per
// run. The call count is reset at the start of every run.
// Honest limit: the timeout wait is the object under test and
// is the pinned short 10 ms — no elapsed-time assertion is
// made anywhere. No network, no randomness.
const DELIVERY_TIMEOUT_MS = 10;
const DELIVERY_TIMEOUT_GENEROUS_MS = 5000;
const DELIVERY_TIMEOUT_ERROR =
  `webhook delivery to ${SINGLE_DELIVERY_URL} failed after 1 attempt: ` +
  "webhook delivery timed out after 10ms";
const DELIVERY_TIMEOUT_ILLEGAL_ERROR =
  "cannot deliver settlement webhook: timeoutMs must be a positive number, got 0";
let timeoutCalls = 0;
const timeoutHangingFetch: typeof fetch = async (_input, init) => {
  timeoutCalls++;
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal === null || signal === undefined) {
      reject(new Error("benchmark hanging fetch received no request signal"));
      return;
    }
    if (signal.aborted) {
      reject(new Error("benchmark hanging fetch aborted"));
      return;
    }
    signal.addEventListener(
      "abort",
      () => reject(new Error("benchmark hanging fetch aborted")),
      { once: true },
    );
  });
};

async function runTimeoutDelivery() {
  timeoutCalls = 0;
  globalThis.fetch = timeoutHangingFetch;
  let timeoutError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      timeoutMs: DELIVERY_TIMEOUT_MS,
      retries: 0,
    });
  } catch (err) {
    timeoutError = err;
  }
  if (
    !(timeoutError instanceof Error) ||
    timeoutError.message !== DELIVERY_TIMEOUT_ERROR ||
    (timeoutError as { attempts?: unknown }).attempts !== 1 ||
    timeoutCalls !== 1
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhook timeoutMs timeout",
    );
  }
}

// One-time fixture validation (outside the timed loop): the
// timed-out delivery itself rejects with the pinned error
// after exactly one fetch call (the timed runner re-checks
// all of it on every iteration).
await runTimeoutDelivery();

// Illegal timeoutMs check (outside the timed loop, never
// timed): `timeoutMs: 0` must throw the exact pinned
// configuration error before any request — the counting fake
// fetch must still be at zero calls afterwards.
{
  let illegalTimeoutCalls = 0;
  const illegalTimeoutFetch: typeof fetch = async () => {
    illegalTimeoutCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = illegalTimeoutFetch;
  let illegalTimeoutError: unknown;
  try {
    await deliverSettlementWebhook(SINGLE_DELIVERY_URL, webhook, {
      timeoutMs: 0,
      retries: 0,
    });
  } catch (err) {
    illegalTimeoutError = err;
  }
  if (
    !(illegalTimeoutError instanceof Error) ||
    illegalTimeoutError.message !== DELIVERY_TIMEOUT_ILLEGAL_ERROR ||
    illegalTimeoutCalls !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook timeoutMs illegal shape",
    );
  }
}

// Generous timeoutMs check (outside the timed loop, never
// timed): under the generous pinned timeout an immediately-200
// fake delivers successfully with the unchanged
// `{ status: 200, attempts: 1 }` shape after exactly one call.
{
  let generousTimeoutCalls = 0;
  const generousTimeoutFetch: typeof fetch = async () => {
    generousTimeoutCalls++;
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  globalThis.fetch = generousTimeoutFetch;
  const generousResult = await deliverSettlementWebhook(
    SINGLE_DELIVERY_URL,
    webhook,
    { timeoutMs: DELIVERY_TIMEOUT_GENEROUS_MS, retries: 0 },
  );
  if (
    generousResult.status !== 200 ||
    generousResult.attempts !== 1 ||
    generousTimeoutCalls !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhook timeoutMs generous shape",
    );
  }
}

// Dedupe fixture: 1,000 fixed `eventId`s pre-recorded in a
// `SettlementEventDedupe` under an injected FIXED clock — the clock
// never advances, so in the timed loop no entry can expire (default
// TTL is 1 hour) and none is evicted (1,001 live entries, far under
// the default 10,000 cap): the measured path is the pure steady-state
// duplicate hit, LRU recency refresh included. No network, no
// randomness, no wall clock.
const DEDUPE_PREFILL = 1000;
const DEDUPE_NOW_MS = BASE_MS + 120_000;
const dedupeIds: string[] = Array.from(
  { length: DEDUPE_PREFILL },
  (_, i) => `bench-dedupe-${String(i).padStart(4, "0")}`,
);
const dedupe = new SettlementEventDedupe({ now: () => DEDUPE_NOW_MS });
for (const id of dedupeIds) {
  if (dedupe.checkAndRecord(id)) {
    throw new Error("benchmark fixture failed: dedupe prefill saw a duplicate");
  }
}
// Semantics self-checks (outside the timed loop): an already-recorded
// id is a duplicate; an unseen id is admitted on first sight and
// judged a duplicate on the second; and the stats counters agree
// exactly with the calls made so far (1,000 prefill misses, then
// hit + miss + hit, no evictions).
if (!dedupe.checkAndRecord(dedupeIds[0]!)) {
  throw new Error("benchmark fixture failed: dedupe missed a recorded id");
}
if (dedupe.checkAndRecord("bench-dedupe-unseen")) {
  throw new Error("benchmark fixture failed: dedupe flagged a first sighting");
}
if (!dedupe.checkAndRecord("bench-dedupe-unseen")) {
  throw new Error("benchmark fixture failed: dedupe missed a second sighting");
}
const dedupeStatsFixture = dedupe.stats();
if (
  dedupeStatsFixture.size !== DEDUPE_PREFILL + 1 ||
  dedupeStatsFixture.hits !== 2 ||
  dedupeStatsFixture.misses !== DEDUPE_PREFILL + 1 ||
  dedupeStatsFixture.evictions !== 0
) {
  throw new Error("benchmark fixture failed: dedupe stats do not match calls");
}
let dedupeCursor = 0;

// Dedupe `has` fixture: a fixed capacity-3 `SettlementEventDedupe` with
// 2 pre-recorded ids under an injected FIXED clock — the clock never
// advances, so in the timed loop no entry can expire on its own and
// none is evicted (2 live entries, under the cap of 3): the measured
// path is the pure read-only probe, the check-before-verify step a
// receiver pays before spending the signature verification. The
// expired state is reached through the explicit-`now` argument of
// `has` (probed exactly one TTL after first sighting), never by
// moving the store's clock, so the fixture stays live for every
// iteration. No network, no randomness, no wall clock.
const DEDUPE_HAS_TTL_MS = 60_000;
const DEDUPE_HAS_NOW_MS = BASE_MS + 420_000;
const DEDUPE_HAS_SEEN_ID = "bench-dedupe-has-seen-01";
const DEDUPE_HAS_SEEN_ID_2 = "bench-dedupe-has-seen-02";
const DEDUPE_HAS_UNSEEN_ID = "bench-dedupe-has-unseen";
const dedupeHas = new SettlementEventDedupe({
  ttlMs: DEDUPE_HAS_TTL_MS,
  maxEntries: 3,
  now: () => DEDUPE_HAS_NOW_MS,
});
for (const id of [DEDUPE_HAS_SEEN_ID, DEDUPE_HAS_SEEN_ID_2]) {
  if (dedupeHas.checkAndRecord(id)) {
    throw new Error(
      "benchmark fixture failed: dedupe has prefill saw a duplicate",
    );
  }
}
// Semantics self-checks (outside the timed loop): the three probe
// states read exactly hit / unseen / expired (the expired probe is
// the first id read at exactly one TTL after its first sighting),
// and probing moves nothing — the stats snapshot is identical
// before and after the probes.
const dedupeHasStatsBefore = dedupeHas.stats();
if (
  !dedupeHas.has(DEDUPE_HAS_SEEN_ID) ||
  dedupeHas.has(DEDUPE_HAS_UNSEEN_ID) ||
  dedupeHas.has(
    DEDUPE_HAS_SEEN_ID,
    DEDUPE_HAS_NOW_MS + DEDUPE_HAS_TTL_MS,
  )
) {
  throw new Error("benchmark fixture failed: dedupe has probe states");
}
const dedupeHasStatsAfterProbes = dedupeHas.stats();
if (
  dedupeHasStatsAfterProbes.size !== dedupeHasStatsBefore.size ||
  dedupeHasStatsAfterProbes.hits !== dedupeHasStatsBefore.hits ||
  dedupeHasStatsAfterProbes.misses !== dedupeHasStatsBefore.misses ||
  dedupeHasStatsAfterProbes.evictions !==
    dedupeHasStatsBefore.evictions
) {
  throw new Error(
    "benchmark fixture failed: dedupe has probes moved stats",
  );
}
// Non-consumption self-check on a scratch dedupe built identically
// (the timed fixture must keep its unseen id unseen): probing an
// unseen id leaves it unrecorded — the following `checkAndRecord`
// still reports a first sighting — and probing a seen id twice
// leaves the record in place for a duplicate `checkAndRecord`.
const dedupeHasScratch = new SettlementEventDedupe({
  ttlMs: DEDUPE_HAS_TTL_MS,
  maxEntries: 3,
  now: () => DEDUPE_HAS_NOW_MS,
});
for (const id of [DEDUPE_HAS_SEEN_ID, DEDUPE_HAS_SEEN_ID_2]) {
  if (dedupeHasScratch.checkAndRecord(id)) {
    throw new Error(
      "benchmark fixture failed: dedupe has scratch prefill saw a duplicate",
    );
  }
}
if (dedupeHasScratch.has(DEDUPE_HAS_UNSEEN_ID)) {
  throw new Error(
    "benchmark fixture failed: dedupe has scratch flagged an unseen id",
  );
}
if (dedupeHasScratch.checkAndRecord(DEDUPE_HAS_UNSEEN_ID)) {
  throw new Error(
    "benchmark fixture failed: dedupe has probe consumed the unseen id",
  );
}
if (
  !dedupeHasScratch.has(DEDUPE_HAS_SEEN_ID) ||
  !dedupeHasScratch.has(DEDUPE_HAS_SEEN_ID)
) {
  throw new Error(
    "benchmark fixture failed: dedupe has scratch missed a recorded id",
  );
}
if (!dedupeHasScratch.checkAndRecord(DEDUPE_HAS_SEEN_ID)) {
  throw new Error(
    "benchmark fixture failed: dedupe has probe consumed the seen id",
  );
}
let dedupeHasCursor = 0;

// Settlement webhook verify x dedupe receiver-flow fixture (backlog
// #731, the bench variant of the #725 test row): the fixed signed
// webhook above plus a tampered twin whose eventId is swapped, and a
// dedicated dedupe under the same fixed injected clock (so no entry
// expires) with capacity 100,000 — one measured op records exactly two
// ids, and warmup + timed calls total 3,200 ops, so 6,400 live entries
// stay far under the cap and nothing is evicted in the timed loop.
// The verify step reuses the real fixed signed body; the dedupe step
// uses per-iteration synthetic ids standing in for `payload.eventId`,
// because the fixed body's own id can only be first-seen once.
const WEBHOOK_TAMPERED_BODY = webhookBody.replace(
  WEBHOOK_EVENT_ID,
  "bench-event-002",
);
if (
  WEBHOOK_TAMPERED_BODY === webhookBody ||
  verifySettlementWebhook(
    WEBHOOK_TAMPERED_BODY,
    webhook.signature,
    WEBHOOK_SECRET,
  )
) {
  throw new Error(
    "benchmark fixture failed: tampered webhook body must fail verification",
  );
}
const receiverDedupe = new SettlementEventDedupe({
  now: () => DEDUPE_NOW_MS,
  maxEntries: 100_000,
});
let receiverDedupeCounter = 0;

// Settlement webhook fan-out x dedupe receiver-flow fixture (backlog
// #745, the bench variant of the #741 test row and the escrow-side
// peer of dataquest #744): the plain fan-out row never touches a
// dedupe store and the single-endpoint receiver row never fans out,
// so neither measures the receiver order a fan-out consumer actually
// pays — verify each endpoint's own per-secret copy, record only on
// success, per endpoint, never shared. One measured op is two
// fan-outs of the same fresh eventId to the 4 fixed FANOUT_ENDPOINTS
// through the fake global fetch (immediate 200, no network): the
// first fan-out delivers 4 / fails 0 and every endpoint's copy
// verifies under its own secret and records as a first sighting in
// that endpoint's own dedupe; the redelivery delivers 4 / fails 0
// again, verifies again, and reports duplicate on all four dedupes.
// One measured op records exactly one id per dedupe, and warmup +
// timed calls total 3,200 ops, so 3,200 live entries per dedupe stay
// far under the 100,000 cap under a fixed injected clock and nothing
// expires or is evicted in the timed loop. The fan-out calls are
// matched to endpoints by url (Promise.all settles in no guaranteed
// order), and each copy's body must carry the fresh eventId.
const fanoutReceiverDedupes: SettlementEventDedupe[] = FANOUT_ENDPOINTS.map(
  () =>
    new SettlementEventDedupe({
      now: () => DEDUPE_NOW_MS,
      maxEntries: 100_000,
    }),
);
let fanoutReceiverCounter = 0;

async function runFanoutReceiverFlow(): Promise<void> {
  const n = fanoutReceiverCounter++;
  const eventId = `bench-fanout-recv-${n}`;
  const checkFanout = (
    out: Awaited<ReturnType<typeof deliverSettlementWebhookToMany>>,
    stage: string,
  ): Array<{ url: string; body: string; signature: string }> => {
    if (
      out.delivered !== FANOUT_ENDPOINTS.length ||
      out.failed !== 0 ||
      out.results.length !== FANOUT_ENDPOINTS.length ||
      out.results.some(
        (r, i) =>
          !r.ok ||
          r.attempts !== 1 ||
          r.status !== 200 ||
          r.url !== FANOUT_ENDPOINTS[i]!.url,
      ) ||
      fanoutCalls.length !== FANOUT_ENDPOINTS.length
    ) {
      throw new Error(
        `benchmark self-check failed: deliverSettlementWebhookToMany x dedupe ${stage} fan-out`,
      );
    }
    return [...fanoutCalls];
  };
  // First fan-out: every endpoint's copy verifies under its own
  // secret and records as a first sighting in its own dedupe.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const first = await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
    now: WEBHOOK_NOW,
    eventId,
  });
  const firstCalls = checkFanout(first, "first");
  for (let i = 0; i < FANOUT_ENDPOINTS.length; i++) {
    const call = firstCalls.find((c) => c.url === FANOUT_ENDPOINTS[i]!.url);
    if (
      !call ||
      !verifySettlementWebhook(
        call.body,
        call.signature,
        FANOUT_ENDPOINTS[i]!.secret!,
      ) ||
      JSON.parse(call.body).eventId !== eventId ||
      fanoutReceiverDedupes[i]!.checkAndRecord(eventId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x dedupe first sighting",
      );
    }
  }
  // Redelivery: the same eventId fanned out again verifies again on
  // every endpoint but reports duplicate on every dedupe.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const second = await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
    now: WEBHOOK_NOW,
    eventId,
  });
  const secondCalls = checkFanout(second, "redelivery");
  for (let i = 0; i < FANOUT_ENDPOINTS.length; i++) {
    const call = secondCalls.find((c) => c.url === FANOUT_ENDPOINTS[i]!.url);
    if (
      !call ||
      !verifySettlementWebhook(
        call.body,
        call.signature,
        FANOUT_ENDPOINTS[i]!.secret!,
      ) ||
      JSON.parse(call.body).eventId !== eventId ||
      !fanoutReceiverDedupes[i]!.checkAndRecord(eventId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x dedupe redelivery must be duplicate",
      );
    }
  }
}

// One-time fixture validation (outside the timed loop): the fixture
// eventId's first-sighting / redelivery shapes, before the timed loop
// starts consuming fresh ids.
await runFanoutReceiverFlow();

// Settlement webhook fan-out x secrets-rotation verify x dedupe
// receiver-flow fixture (backlog #765): the fan-out x dedupe row
// (#741 bench variant) verifies each endpoint's copy under that
// endpoint's single secret, and the rotation row verifies one fixed
// webhook under a [new, old] candidate list — but no row measures
// the three together, the steady-state cost a fan-out consumer pays
// inside a rotation window: fan out, verify each endpoint's copy
// against its own [new, old] candidate list (the copy is signed
// under the old secret, so every verify pays one failed HMAC trial
// before the match), and record only on success, per endpoint.
// One measured op is two fan-outs of the same fresh eventId to the
// 4 fixed rotation endpoints through the fake global fetch
// (immediate 200, no network) plus one tampered-copy probe per
// endpoint: the first fan-out delivers 4 / fails 0 and every
// endpoint's copy verifies under its [new, old] candidates and
// records as a first sighting in that endpoint's own dedupe; the
// redelivery delivers 4 / fails 0 again, verifies again, and
// reports duplicate on all four dedupes; each tampered copy (that
// endpoint's fresh eventId swapped for a second id in the body,
// signature untouched) fails verification under the rotation
// candidates, so the receiver never reaches the dedupe step —
// proven by each tampered id still recording as new afterwards.
// One measured op records exactly two ids per dedupe, and warmup +
// timed calls total 3,200 ops, so 6,400 live entries per dedupe
// stay far under the 100,000 cap under a fixed injected clock and
// nothing expires or is evicted in the timed loop. The fan-out
// calls are matched to endpoints by url (Promise.all settles in no
// guaranteed order), and each copy's body must carry the fresh
// eventId.
const FANOUT_ROTATION_ENDPOINTS: SettlementWebhookEndpoint[] = [
  {
    url: "https://billing.example.com/hooks/settlement",
    secret: "bench-fanout-rot-old-secret-billing",
  },
  {
    url: "https://risk.example.com/hooks/settlement",
    secret: "bench-fanout-rot-old-secret-risk",
  },
  {
    url: "https://notifications.example.com/hooks/settlement",
    secret: "bench-fanout-rot-old-secret-notifications",
  },
  {
    url: "https://ledger.example.com/hooks/settlement",
    secret: "bench-fanout-rot-old-secret-ledger",
  },
];
const FANOUT_ROTATION_NEW_SECRETS = [
  "bench-fanout-rot-new-secret-billing",
  "bench-fanout-rot-new-secret-risk",
  "bench-fanout-rot-new-secret-notifications",
  "bench-fanout-rot-new-secret-ledger",
];
const fanoutRotationDedupes: SettlementEventDedupe[] =
  FANOUT_ROTATION_ENDPOINTS.map(
    () =>
      new SettlementEventDedupe({
        now: () => DEDUPE_NOW_MS,
        maxEntries: 100_000,
      }),
  );
let fanoutRotationCounter = 0;

async function runFanoutRotationDedupeFlow(): Promise<void> {
  const n = fanoutRotationCounter++;
  const eventId = `bench-fanout-rot-dedupe-${n}`;
  const tamperedId = `${eventId}-tampered`;
  const checkFanout = (
    out: Awaited<ReturnType<typeof deliverSettlementWebhookToMany>>,
    stage: string,
  ): Array<{ url: string; body: string; signature: string }> => {
    if (
      out.delivered !== FANOUT_ROTATION_ENDPOINTS.length ||
      out.failed !== 0 ||
      out.results.length !== FANOUT_ROTATION_ENDPOINTS.length ||
      out.results.some(
        (r, i) =>
          !r.ok ||
          r.attempts !== 1 ||
          r.status !== 200 ||
          r.url !== FANOUT_ROTATION_ENDPOINTS[i]!.url,
      ) ||
      fanoutCalls.length !== FANOUT_ROTATION_ENDPOINTS.length
    ) {
      throw new Error(
        `benchmark self-check failed: deliverSettlementWebhookToMany x rotation x dedupe ${stage} fan-out`,
      );
    }
    return [...fanoutCalls];
  };
  const rotationOpts = (i: number) => ({
    secrets: [FANOUT_ROTATION_NEW_SECRETS[i]!, FANOUT_ROTATION_ENDPOINTS[i]!.secret!],
  });
  // First fan-out: every endpoint's copy verifies under its own
  // [new, old] candidates (signed under old: one failed HMAC trial,
  // then the match) and records as a first sighting in its own
  // dedupe.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const first = await deliverSettlementWebhookToMany(
    report,
    FANOUT_ROTATION_ENDPOINTS,
    { now: WEBHOOK_NOW, eventId },
  );
  const firstCalls = checkFanout(first, "first");
  for (let i = 0; i < FANOUT_ROTATION_ENDPOINTS.length; i++) {
    const call = firstCalls.find(
      (c) => c.url === FANOUT_ROTATION_ENDPOINTS[i]!.url,
    );
    if (
      !call ||
      !verifySettlementWebhook(call.body, call.signature, rotationOpts(i)) ||
      JSON.parse(call.body).eventId !== eventId ||
      fanoutRotationDedupes[i]!.checkAndRecord(eventId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x rotation x dedupe first sighting",
      );
    }
  }
  // Redelivery: the same eventId fanned out again verifies again on
  // every endpoint but reports duplicate on every dedupe.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const second = await deliverSettlementWebhookToMany(
    report,
    FANOUT_ROTATION_ENDPOINTS,
    { now: WEBHOOK_NOW, eventId },
  );
  const secondCalls = checkFanout(second, "redelivery");
  for (let i = 0; i < FANOUT_ROTATION_ENDPOINTS.length; i++) {
    const call = secondCalls.find(
      (c) => c.url === FANOUT_ROTATION_ENDPOINTS[i]!.url,
    );
    if (
      !call ||
      !verifySettlementWebhook(call.body, call.signature, rotationOpts(i)) ||
      JSON.parse(call.body).eventId !== eventId ||
      !fanoutRotationDedupes[i]!.checkAndRecord(eventId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x rotation x dedupe redelivery must be duplicate",
      );
    }
  }
  // Tampered probe, per endpoint: the copy's body with the fresh
  // eventId swapped for a second id, signature untouched, must fail
  // verification under the rotation candidates, so the receiver
  // never reaches the dedupe step — proven by the tampered id
  // still recording as new afterwards.
  for (let i = 0; i < FANOUT_ROTATION_ENDPOINTS.length; i++) {
    const call = firstCalls.find(
      (c) => c.url === FANOUT_ROTATION_ENDPOINTS[i]!.url,
    );
    if (!call) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x rotation x dedupe tampered probe missing call",
      );
    }
    const tamperedBody = call.body.replace(eventId, tamperedId);
    if (
      JSON.parse(tamperedBody).eventId !== tamperedId ||
      verifySettlementWebhook(tamperedBody, call.signature, rotationOpts(i)) ||
      fanoutRotationDedupes[i]!.checkAndRecord(tamperedId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x rotation x dedupe tampered copy must verify-fail and record nothing",
      );
    }
  }
}

// One-time fixture validation (outside the timed loop): the fixture
// eventId's first-sighting / redelivery / tampered shapes, before the
// timed loop starts consuming fresh ids.
await runFanoutRotationDedupeFlow();

// Settlement webhook fan-out limits x dedupe receiver-flow fixture
// (backlog #776, the bench variant of the #758 test row): the
// fan-out limits row never touches a dedupe store and the fan-out x
// dedupe row never refuses a batch, so neither measures what a
// fan-out consumer actually pays when a batch is refused outright
// and the in-limit batch then delivers — a refused batch must
// record nothing anywhere, and the in-limit deliveries must still
// record independently per endpoint. One measured op is an
// over-cap batch plus two fan-outs of the same fresh eventId to
// the 4 fixed FANOUT_ENDPOINTS through the fake global fetch
// (immediate 200, no network): the 4-endpoint batch under
// `maxEndpoints: 3` throws the pinned cap error before any
// request (0 fetch calls); the in-limit first fan-out delivers
// 4 / fails 0 with every endpoint's copy verifying under its own
// secret and recording as a first sighting in that endpoint's own
// dedupe — which also proves the refused batch recorded nothing,
// since a recorded id would report duplicate here; the redelivery
// delivers 4 / fails 0 again, verifies again, and reports
// duplicate on all four dedupes. One measured op records exactly
// one id per dedupe, and warmup + timed calls total 3,200 ops, so
// 3,200 live entries per dedupe stay far under the 100,000 cap
// under a fixed injected clock and nothing expires or is evicted
// in the timed loop. The fan-out calls are matched to endpoints by
// url (Promise.all settles in no guaranteed order), and each
// copy's body must carry the fresh eventId.
const FANOUT_LIMITS_DEDUPE_CAP = 3;
const FANOUT_LIMITS_DEDUPE_CAP_ERROR =
  "cannot deliver settlement webhook to many endpoints: 4 endpoints exceed maxEndpoints 3";
const fanoutLimitsDedupes: SettlementEventDedupe[] = FANOUT_ENDPOINTS.map(
  () =>
    new SettlementEventDedupe({
      now: () => DEDUPE_NOW_MS,
      maxEntries: 100_000,
    }),
);
let fanoutLimitsDedupeCounter = 0;

async function runFanoutLimitsDedupe(): Promise<void> {
  const n = fanoutLimitsDedupeCounter++;
  const eventId = `bench-fanout-limits-dedupe-${n}`;
  const checkFanout = (
    out: Awaited<ReturnType<typeof deliverSettlementWebhookToMany>>,
    stage: string,
  ): Array<{ url: string; body: string; signature: string }> => {
    if (
      out.delivered !== FANOUT_ENDPOINTS.length ||
      out.failed !== 0 ||
      out.results.length !== FANOUT_ENDPOINTS.length ||
      out.results.some(
        (r, i) =>
          !r.ok ||
          r.attempts !== 1 ||
          r.status !== 200 ||
          r.url !== FANOUT_ENDPOINTS[i]!.url,
      ) ||
      fanoutCalls.length !== FANOUT_ENDPOINTS.length
    ) {
      throw new Error(
        `benchmark self-check failed: deliverSettlementWebhookToMany x fan-out limits x dedupe ${stage} fan-out`,
      );
    }
    return [...fanoutCalls];
  };
  // Over-cap half: 4 endpoints under maxEndpoints 3 throw the
  // pinned cap error before any request.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  let capError = "";
  try {
    await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
      now: WEBHOOK_NOW,
      eventId,
      maxEndpoints: FANOUT_LIMITS_DEDUPE_CAP,
    });
  } catch (err) {
    capError = err instanceof Error ? err.message : String(err);
  }
  if (
    capError !== FANOUT_LIMITS_DEDUPE_CAP_ERROR ||
    fanoutCalls.length !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: deliverSettlementWebhookToMany x fan-out limits x dedupe cap",
    );
  }
  // In-limit first fan-out: every endpoint's copy verifies under
  // its own secret and records as a first sighting in its own
  // dedupe — a refused batch that had recorded anything would
  // report duplicate here instead.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const first = await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
    now: WEBHOOK_NOW,
    eventId,
  });
  const firstCalls = checkFanout(first, "first");
  for (let i = 0; i < FANOUT_ENDPOINTS.length; i++) {
    const call = firstCalls.find((c) => c.url === FANOUT_ENDPOINTS[i]!.url);
    if (
      !call ||
      !verifySettlementWebhook(
        call.body,
        call.signature,
        FANOUT_ENDPOINTS[i]!.secret!,
      ) ||
      JSON.parse(call.body).eventId !== eventId ||
      fanoutLimitsDedupes[i]!.checkAndRecord(eventId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x fan-out limits x dedupe first sighting",
      );
    }
  }
  // Redelivery: the same eventId fanned out again verifies again
  // on every endpoint but reports duplicate on every dedupe.
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  const second = await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
    now: WEBHOOK_NOW,
    eventId,
  });
  const secondCalls = checkFanout(second, "redelivery");
  for (let i = 0; i < FANOUT_ENDPOINTS.length; i++) {
    const call = secondCalls.find((c) => c.url === FANOUT_ENDPOINTS[i]!.url);
    if (
      !call ||
      !verifySettlementWebhook(
        call.body,
        call.signature,
        FANOUT_ENDPOINTS[i]!.secret!,
      ) ||
      JSON.parse(call.body).eventId !== eventId ||
      !fanoutLimitsDedupes[i]!.checkAndRecord(eventId)
    ) {
      throw new Error(
        "benchmark self-check failed: deliverSettlementWebhookToMany x fan-out limits x dedupe redelivery must be duplicate",
      );
    }
  }
}

// One-time fixture validation (outside the timed loop): the fixture
// eventId's cap / first-sighting / redelivery shapes, before the
// timed loop starts consuming fresh ids.
await runFanoutLimitsDedupe();

// Invalid cap (outside the timed loop, never timed): `maxEndpoints:
// 0` throws the pinned configuration error before any request,
// with zero fetch calls.
{
  let invalidCapError = "";
  fanoutCalls = [];
  globalThis.fetch = fanoutFetch;
  try {
    await deliverSettlementWebhookToMany(report, FANOUT_ENDPOINTS, {
      now: WEBHOOK_NOW,
      eventId: "bench-fanout-limits-dedupe-invalid-cap",
      maxEndpoints: 0,
    });
  } catch (err) {
    invalidCapError = err instanceof Error ? err.message : String(err);
  }
  if (
    invalidCapError !==
      "cannot deliver settlement webhook to many endpoints: maxEndpoints must be a positive integer, got 0" ||
    fanoutCalls.length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: deliverSettlementWebhookToMany x fan-out limits x dedupe invalid cap",
    );
  }
}

// Dedupe-restore fixture: a 1,000-entry snapshot of a dedupe that
// recorded the fixed ids `bench-restore-0000` ..
// `bench-restore-0999`, in that order, under an injected FIXED clock
// (`DEDUPE_RESTORE_NOW_MS`, a fixed instant after BASE_MS — the
// clock never advances). The snapshot goes through a JSON
// stringify/parse round-trip, exactly the persisted form a receiver
// reloads at startup. Restore runs under the default TTL (1 hour)
// and the default capacity (10,000): every entry was first seen at
// the restore instant itself (age 0), so no entry is expired at
// load and none is evicted for capacity. Hand-written expectations
// — written out here from the composition above, never derived by
// calling `restore` itself:
//   - the snapshot is `{ v: 1, entries }` with exactly 1,000 pairs,
//     in prefill order, each `seenAtMs` exactly
//     DEDUPE_RESTORE_NOW_MS;
//   - a restored dedupe reports size 1,000 with all observability
//     counters at zero (counters are not part of a snapshot);
//   - `checkAndRecord` on every snapshot id is a duplicate (true):
//     1,000 hits in total, the size stays 1,000, and an unseen id is
//     still a first sighting (false) followed by a duplicate (true).
// The exhaustive 1,000-id check runs ONCE, outside the timed loop,
// below; the timed path re-checks the counters and spot-checks the
// first / middle / last ids on every iteration (see
// `benchSettlementEventDedupeRestore`).
const DEDUPE_RESTORE_PREFILL = 1000;
const DEDUPE_RESTORE_NOW_MS = BASE_MS + 180_000;
const dedupeRestoreIds: string[] = Array.from(
  { length: DEDUPE_RESTORE_PREFILL },
  (_, i) => `bench-restore-${String(i).padStart(4, "0")}`,
);
const dedupeRestoreSource = new SettlementEventDedupe({
  now: () => DEDUPE_RESTORE_NOW_MS,
});
for (const id of dedupeRestoreIds) {
  if (dedupeRestoreSource.checkAndRecord(id)) {
    throw new Error(
      "benchmark fixture failed: dedupe restore prefill saw a duplicate",
    );
  }
}
const dedupeRestoreSnapshot = JSON.parse(
  JSON.stringify(dedupeRestoreSource.exportSnapshot()),
) as { v: unknown; entries: Array<[string, number]> };
if (
  dedupeRestoreSnapshot.v !== 1 ||
  !Array.isArray(dedupeRestoreSnapshot.entries) ||
  dedupeRestoreSnapshot.entries.length !== DEDUPE_RESTORE_PREFILL ||
  dedupeRestoreSnapshot.entries.some(
    (pair, i) =>
      pair[0] !== dedupeRestoreIds[i] || pair[1] !== DEDUPE_RESTORE_NOW_MS,
  )
) {
  throw new Error("benchmark fixture failed: dedupe restore snapshot shape");
}
// Exhaustive validation (outside the timed loop): every snapshot id
// restores as a duplicate, the counts agree exactly with the calls
// made, and an unseen id keeps first-sighting semantics.
const dedupeRestoreProbe = SettlementEventDedupe.restore(dedupeRestoreSnapshot, {
  now: () => DEDUPE_RESTORE_NOW_MS,
});
const dedupeRestoreProbeFresh = dedupeRestoreProbe.stats();
if (
  dedupeRestoreProbeFresh.size !== DEDUPE_RESTORE_PREFILL ||
  dedupeRestoreProbeFresh.hits !== 0 ||
  dedupeRestoreProbeFresh.misses !== 0 ||
  dedupeRestoreProbeFresh.evictions !== 0
) {
  throw new Error(
    "benchmark fixture failed: restored dedupe counters do not start at zero",
  );
}
for (const id of dedupeRestoreIds) {
  if (!dedupeRestoreProbe.checkAndRecord(id)) {
    throw new Error(
      "benchmark fixture failed: restored dedupe missed a snapshot id",
    );
  }
}
const dedupeRestoreProbeHits = dedupeRestoreProbe.stats();
if (
  dedupeRestoreProbeHits.size !== DEDUPE_RESTORE_PREFILL ||
  dedupeRestoreProbeHits.hits !== DEDUPE_RESTORE_PREFILL ||
  dedupeRestoreProbeHits.misses !== 0 ||
  dedupeRestoreProbeHits.evictions !== 0
) {
  throw new Error(
    "benchmark fixture failed: restored dedupe hit count differs from the hand-written expectation",
  );
}
if (dedupeRestoreProbe.checkAndRecord("bench-restore-unseen")) {
  throw new Error(
    "benchmark fixture failed: restored dedupe flagged a first sighting",
  );
}
if (!dedupeRestoreProbe.checkAndRecord("bench-restore-unseen")) {
  throw new Error(
    "benchmark fixture failed: restored dedupe missed a second sighting",
  );
}

// Dedupe-export fixture: a 1,001-entry dedupe whose export is the
// timed path. Composition, built under a STEPPED injected clock
// (the clock variable is advanced exactly once, during fixture
// construction, and never inside the timed loop):
//   - one expired entry, `bench-export-expired`, recorded first at
//     DEDUPE_EXPORT_EXPIRED_AT_MS;
//   - 1,000 live ids `bench-export-0000` .. `bench-export-0999`,
//     in that order, recorded at DEDUPE_EXPORT_NOW_MS, which is
//     exactly DEDUPE_EXPORT_TTL_MS after the expired entry's
//     first-seen instant — so at export time the expired entry's
//     age equals the TTL exactly and the live test
//     (`age < ttlMs`) excludes it, while every live id has age 0.
// Hand-written expectations — written out here from the
// composition above, never derived by calling `exportSnapshot`
// itself:
//   - the export is `{ v: 1, entries }` with exactly 1,000 pairs,
//     in record order, each `seenAtMs` exactly
//     DEDUPE_EXPORT_NOW_MS (so the first pair is
//     `bench-export-0000` and the last is `bench-export-0999`,
//     both pinned field for field);
//   - the expired id appears nowhere in the export;
//   - mutating a detached export (rewriting its first pair and
//     appending an extra pair) leaves a re-export from the same
//     store byte-identical to the pinned expectation (the export
//     is a detached copy, not a view of the store);
//   - an empty dedupe exports exactly `{ v: 1, entries: [] }`.
// The detached-copy and empty-store checks run ONCE, outside the
// timed loop, below; the timed path re-checks the full exported
// shape on every iteration (see
// `benchSettlementEventDedupeExportSnapshot`).
const DEDUPE_EXPORT_PREFILL = 1000;
const DEDUPE_EXPORT_TTL_MS = 3_600_000;
const DEDUPE_EXPORT_EXPIRED_ID = "bench-export-expired";
const DEDUPE_EXPORT_EXPIRED_AT_MS = BASE_MS + 240_000;
const DEDUPE_EXPORT_NOW_MS =
  DEDUPE_EXPORT_EXPIRED_AT_MS + DEDUPE_EXPORT_TTL_MS;
const dedupeExportIds: string[] = Array.from(
  { length: DEDUPE_EXPORT_PREFILL },
  (_, i) => `bench-export-${String(i).padStart(4, "0")}`,
);
let dedupeExportClockMs = DEDUPE_EXPORT_EXPIRED_AT_MS;
const dedupeExportSource = new SettlementEventDedupe({
  ttlMs: DEDUPE_EXPORT_TTL_MS,
  now: () => dedupeExportClockMs,
});
if (dedupeExportSource.checkAndRecord(DEDUPE_EXPORT_EXPIRED_ID)) {
  throw new Error(
    "benchmark fixture failed: dedupe export prefill saw a duplicate",
  );
}
dedupeExportClockMs = DEDUPE_EXPORT_NOW_MS;
for (const id of dedupeExportIds) {
  if (dedupeExportSource.checkAndRecord(id)) {
    throw new Error(
      "benchmark fixture failed: dedupe export prefill saw a duplicate",
    );
  }
}
function checkDedupeExportSnapshot(
  snapshot: { v: unknown; entries: Array<[string, number]> },
  where: string,
): void {
  if (
    snapshot.v !== 1 ||
    !Array.isArray(snapshot.entries) ||
    snapshot.entries.length !== DEDUPE_EXPORT_PREFILL ||
    snapshot.entries.some(
      (pair, i) =>
        pair[0] !== dedupeExportIds[i] || pair[1] !== DEDUPE_EXPORT_NOW_MS,
    ) ||
    snapshot.entries.some((pair) => pair[0] === DEDUPE_EXPORT_EXPIRED_ID)
  ) {
    throw new Error(`benchmark self-check failed: dedupe export ${where}`);
  }
}
// One-time validation (outside the timed loop): the fixture export
// matches the hand-written expectations, a detached export can be
// mutated without reaching the store, and an empty dedupe exports
// the pinned empty envelope.
checkDedupeExportSnapshot(
  dedupeExportSource.exportSnapshot(),
  "fixture export",
);
{
  const detached = dedupeExportSource.exportSnapshot();
  detached.entries[0] = ["bench-export-tampered", 0];
  detached.entries.push(["bench-export-extra", DEDUPE_EXPORT_NOW_MS]);
  checkDedupeExportSnapshot(
    dedupeExportSource.exportSnapshot(),
    "detached-copy re-export",
  );
  const empty = new SettlementEventDedupe({
    now: () => DEDUPE_EXPORT_NOW_MS,
  }).exportSnapshot();
  if (JSON.stringify(empty) !== '{"v":1,"entries":[]}') {
    throw new Error(
      "benchmark fixture failed: empty dedupe export shape differs from the hand-written expectation",
    );
  }
}

// Dedupe-clear fixture: 1,000 fixed `eventId`s recorded in a fresh
// `SettlementEventDedupe` under an injected FIXED clock (the clock
// never advances, so no entry expires and none is evicted), plus
// one duplicate hit on the first id. Hand-written expectations —
// written out here from the composition above and cross-checked
// against the dedupe clear test / demo segment, never derived by
// calling `clear()` itself:
//   - before the clear the stats are exactly
//     `{ size: 1,000, hits: 1, misses: 1,000, evictions: 0 }`;
//   - right after `clear()` the size is 0 and the stats are
//     exactly `{ size: 0, hits: 0, misses: 0, evictions: 0 }`;
//   - recording the first id again after the clear is a first
//     sighting (false), and the stats then read exactly
//     `{ size: 1, hits: 0, misses: 1, evictions: 0 }`.
// `clear()` mutates the store, so the fixture is a builder: every
// timed iteration constructs a fresh dedupe, and the reported
// numbers include that rebuild cost (see group 39 above).
const DEDUPE_CLEAR_PREFILL = 1000;
const DEDUPE_CLEAR_NOW_MS = BASE_MS + 300_000;
const dedupeClearIds: string[] = Array.from(
  { length: DEDUPE_CLEAR_PREFILL },
  (_, i) => `bench-clear-${String(i).padStart(4, "0")}`,
);
function buildDedupeClearFixture(): SettlementEventDedupe {
  const fresh = new SettlementEventDedupe({
    now: () => DEDUPE_CLEAR_NOW_MS,
  });
  for (const id of dedupeClearIds) {
    if (fresh.checkAndRecord(id)) {
      throw new Error(
        "benchmark fixture failed: dedupe clear prefill saw a duplicate",
      );
    }
  }
  if (!fresh.checkAndRecord(dedupeClearIds[0]!)) {
    throw new Error(
      "benchmark fixture failed: dedupe clear prefill missed a recorded id",
    );
  }
  const before = fresh.stats();
  if (
    before.size !== DEDUPE_CLEAR_PREFILL ||
    before.hits !== 1 ||
    before.misses !== DEDUPE_CLEAR_PREFILL ||
    before.evictions !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: dedupe clear stats before the clear",
    );
  }
  return fresh;
}
function checkDedupeClear(where: string): void {
  const fresh = buildDedupeClearFixture();
  fresh.clear();
  const afterClear = fresh.stats();
  if (
    fresh.size !== 0 ||
    afterClear.size !== 0 ||
    afterClear.hits !== 0 ||
    afterClear.misses !== 0 ||
    afterClear.evictions !== 0 ||
    fresh.checkAndRecord(dedupeClearIds[0]!)
  ) {
    throw new Error(`benchmark ${where} failed: SettlementEventDedupe clear`);
  }
  const afterReRecord = fresh.stats();
  if (
    afterReRecord.size !== 1 ||
    afterReRecord.hits !== 0 ||
    afterReRecord.misses !== 1 ||
    afterReRecord.evictions !== 0
  ) {
    throw new Error(`benchmark ${where} failed: SettlementEventDedupe clear`);
  }
}
// Fixture validation (outside the timed loop): a full rebuild +
// clear + re-record pass matches the hand-written expectations
// above.
checkDedupeClear("fixture");
// Empty-store check (outside the timed loop): clearing a dedupe
// that has recorded nothing — twice — is a harmless no-op, and the
// store still records a first sighting afterwards.
{
  const empty = new SettlementEventDedupe({
    now: () => DEDUPE_CLEAR_NOW_MS,
  });
  empty.clear();
  empty.clear();
  const emptyStats = empty.stats();
  if (
    empty.size !== 0 ||
    emptyStats.size !== 0 ||
    emptyStats.hits !== 0 ||
    emptyStats.misses !== 0 ||
    emptyStats.evictions !== 0 ||
    empty.checkAndRecord(dedupeClearIds[0]!)
  ) {
    throw new Error(
      "benchmark fixture failed: empty dedupe clear is not a no-op",
    );
  }
}

// Dedupe-stats fixture: 7 fixed `eventId`s recorded in a
// `SettlementEventDedupe` under an injectable clock that advances only
// while the fixture is built (a 60-second TTL and a capacity of 6
// throughout):
//   - at the fixture base instant, `bench-stats-evicted` and
//     `bench-stats-expired` are recorded (2 misses);
//   - the clock then advances 50 seconds and 4 live ids
//     `bench-stats-live-00` .. `bench-stats-live-03` are recorded
//     at that instant (4 more misses; the map is now full at 6);
//   - the first live id is recorded again (1 hit, refreshing its
//     LRU recency, so the earlier `bench-stats-evicted` stays at
//     the head of the map);
//   - one further id, `bench-stats-new`, is recorded (1 more
//     miss): making room LRU-evicts `bench-stats-evicted` —
//     nothing is expired yet at that instant — (1 eviction);
//   - the clock then advances 10 more seconds to the stats
//     instant and stays fixed there: `bench-stats-expired` is
//     now exactly one TTL old (age >= TTL — the boundary rule
//     the dedupe tests pin), so it is expired but still sits in
//     the map (no miss has run since, so nothing pruned it),
//     and the 5 later ids are 10 seconds old and live.
// Hand-written expectation — written out here from the script
// above and cross-checked against the dedupe stats test, never
// derived by calling `stats()` itself: the snapshot is exactly
// `{ size: 5, hits: 1, misses: 7, evictions: 1 }`, where `size`
// counts only the 5 live ids (the expired id in the map is
// excluded) and the `size` getter agrees. `stats()` is a pure
// read, so the timed loop reuses this one fixture — no rebuild.
const DEDUPE_STATS_TTL_MS = 60_000;
const DEDUPE_STATS_MAX_ENTRIES = 6;
const DEDUPE_STATS_BASE_MS = BASE_MS + 360_000;
const DEDUPE_STATS_NOW_MS = DEDUPE_STATS_BASE_MS + DEDUPE_STATS_TTL_MS;
const DEDUPE_STATS_EXPECTED = { size: 5, hits: 1, misses: 7, evictions: 1 };
let dedupeStatsClockMs = DEDUPE_STATS_BASE_MS;
const dedupeStats = new SettlementEventDedupe({
  ttlMs: DEDUPE_STATS_TTL_MS,
  maxEntries: DEDUPE_STATS_MAX_ENTRIES,
  now: () => dedupeStatsClockMs,
});
if (dedupeStats.checkAndRecord("bench-stats-evicted")) {
  throw new Error(
    "benchmark fixture failed: dedupe stats prefill saw a duplicate",
  );
}
if (dedupeStats.checkAndRecord("bench-stats-expired")) {
  throw new Error(
    "benchmark fixture failed: dedupe stats prefill saw a duplicate",
  );
}
dedupeStatsClockMs = DEDUPE_STATS_BASE_MS + 50_000;
const DEDUPE_STATS_LIVE_IDS: string[] = Array.from(
  { length: 4 },
  (_, i) => `bench-stats-live-${String(i).padStart(2, "0")}`,
);
for (const id of DEDUPE_STATS_LIVE_IDS) {
  if (dedupeStats.checkAndRecord(id)) {
    throw new Error(
      "benchmark fixture failed: dedupe stats prefill saw a duplicate",
    );
  }
}
if (!dedupeStats.checkAndRecord(DEDUPE_STATS_LIVE_IDS[0]!)) {
  throw new Error(
    "benchmark fixture failed: dedupe stats prefill missed a recorded id",
  );
}
if (dedupeStats.checkAndRecord("bench-stats-new")) {
  throw new Error(
    "benchmark fixture failed: dedupe stats prefill saw a duplicate",
  );
}
dedupeStatsClockMs = DEDUPE_STATS_NOW_MS;
function checkDedupeStats(where: string): void {
  const snapshot = dedupeStats.stats();
  if (
    snapshot.size !== DEDUPE_STATS_EXPECTED.size ||
    snapshot.hits !== DEDUPE_STATS_EXPECTED.hits ||
    snapshot.misses !== DEDUPE_STATS_EXPECTED.misses ||
    snapshot.evictions !== DEDUPE_STATS_EXPECTED.evictions ||
    dedupeStats.size !== DEDUPE_STATS_EXPECTED.size
  ) {
    throw new Error(`benchmark ${where} failed: SettlementEventDedupe stats`);
  }
}
// Fixture validation (outside the timed loop): the full snapshot
// matches the hand-written expectation above.
checkDedupeStats("fixture");
// Detached-copy check (outside the timed loop): mutating a
// returned snapshot — rewriting every field — leaves a re-read
// unchanged.
{
  const detached = dedupeStats.stats();
  detached.size = 999;
  detached.hits = 999;
  detached.misses = 999;
  detached.evictions = 999;
  checkDedupeStats("fixture");
}
// Empty-store check (outside the timed loop): a dedupe that has
// recorded nothing reports all-zero stats.
{
  const empty = new SettlementEventDedupe({
    ttlMs: DEDUPE_STATS_TTL_MS,
    maxEntries: DEDUPE_STATS_MAX_ENTRIES,
    now: () => DEDUPE_STATS_NOW_MS,
  });
  const emptyStats = empty.stats();
  if (
    empty.size !== 0 ||
    emptyStats.size !== 0 ||
    emptyStats.hits !== 0 ||
    emptyStats.misses !== 0 ||
    emptyStats.evictions !== 0
  ) {
    throw new Error("benchmark fixture failed: empty dedupe stats shape");
  }
}

// Settlement webhook outbox fixture (backlog #1038): the failure
// ledger a gateway keeps for its settlement webhooks. One fixed
// endpoint, one fixed 500 error, one fixed injected clock — the
// clock never advances, so every `lastAt` is OUTBOX_NOW_MS and no
// timing assertion ever reads the wall clock. `maxAttempts: 3`
// throughout (the default), so the dead-letter boundary is the
// third consecutive failure.
const OUTBOX_NOW_MS = BASE_MS + 480_000;
const OUTBOX_ENDPOINT = "https://billing.example.com/hooks/settlement";
const OUTBOX_ERROR = "server responded with status 500";
const OUTBOX_MAX_ATTEMPTS = 3;

// Outbox-stats fixture (backlog #1221): a fixed
// `SettlementWebhookOutbox` under the same injected fixed clock the
// other outbox rows use (`maxAttempts: 3`, so the dead-letter
// boundary is the third consecutive failure), holding exactly three
// tracked pairs:
//   - `bench-stats-evt-001` on OUTBOX_ENDPOINT, failed once: pending
//     at 1 attempt;
//   - `bench-stats-evt-002` on OUTBOX_ENDPOINT, failed twice: pending
//     at 2 attempts;
//   - `bench-stats-evt-003` on a second endpoint, failed three times:
//     dead-lettered at 3 attempts (the cap).
// A fourth pair, `bench-stats-evt-004`, failed once and was then
// acknowledged, so it is cleared and contributes nothing — the
// fixture pins that a delivered pair leaves the ledger. The clock
// never advances, so every `lastAt` is OUTBOX_NOW_MS.
// Hand-written expectation — written out here from the script above
// and cross-checked against the outbox stats test, never derived by
// calling `stats()` itself: the snapshot is exactly
// `{ size: 3, pending: 2, deadLettered: 1, totalAttempts: 6 }`, and
// the `size` getter agrees. `stats()` is a pure read, so the timed
// loop reuses this one fixture — no rebuild.
const OUTBOX_STATS_ENDPOINT_B =
  "https://ledger.example.com/hooks/settlement";
const OUTBOX_STATS_EXPECTED = {
  size: 3,
  pending: 2,
  deadLettered: 1,
  totalAttempts: 6,
};
const outboxStats = new SettlementWebhookOutbox({
  maxAttempts: OUTBOX_MAX_ATTEMPTS,
  now: () => OUTBOX_NOW_MS,
});
function recordOutboxStatsFailure(
  endpoint: string,
  eventId: string,
  times: number,
): void {
  for (let i = 0; i < times; i++) {
    outboxStats.recordAttempt({
      endpoint,
      eventId,
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
}
recordOutboxStatsFailure(OUTBOX_ENDPOINT, "bench-stats-evt-001", 1);
recordOutboxStatsFailure(OUTBOX_ENDPOINT, "bench-stats-evt-002", 2);
recordOutboxStatsFailure(OUTBOX_STATS_ENDPOINT_B, "bench-stats-evt-003", 3);
recordOutboxStatsFailure(OUTBOX_ENDPOINT, "bench-stats-evt-004", 1);
outboxStats.acknowledge(OUTBOX_ENDPOINT, "bench-stats-evt-004");
function checkOutboxStats(where: string): void {
  const snapshot = outboxStats.stats();
  if (
    snapshot.size !== OUTBOX_STATS_EXPECTED.size ||
    snapshot.pending !== OUTBOX_STATS_EXPECTED.pending ||
    snapshot.deadLettered !== OUTBOX_STATS_EXPECTED.deadLettered ||
    snapshot.totalAttempts !== OUTBOX_STATS_EXPECTED.totalAttempts ||
    outboxStats.size !== OUTBOX_STATS_EXPECTED.size
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox stats`,
    );
  }
}
// Fixture validation (outside the timed loop): the full snapshot
// matches the hand-written expectation above.
checkOutboxStats("fixture");
// Detached-copy check (outside the timed loop): mutating a
// returned snapshot — rewriting every field — leaves a re-read
// unchanged.
{
  const detached = outboxStats.stats();
  detached.size = 999;
  detached.pending = 999;
  detached.deadLettered = 999;
  detached.totalAttempts = 999;
  checkOutboxStats("fixture");
}
// Pure-read check (outside the timed loop): the pending /
// dead-letter lists are byte-identical before and after a `stats()`
// call, and two calls agree.
{
  const pendingBefore = JSON.stringify(outboxStats.pending());
  const deadBefore = JSON.stringify(outboxStats.deadLetter());
  const first = outboxStats.stats();
  const second = outboxStats.stats();
  if (
    JSON.stringify(outboxStats.pending()) !== pendingBefore ||
    JSON.stringify(outboxStats.deadLetter()) !== deadBefore ||
    JSON.stringify(first) !== JSON.stringify(second)
  ) {
    throw new Error(
      "benchmark fixture failed: SettlementWebhookOutbox stats moved the ledger",
    );
  }
}
// Empty-store check (outside the timed loop): an outbox that has
// recorded nothing reports all-zero stats.
{
  const empty = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  const emptyStats = empty.stats();
  if (
    empty.size !== 0 ||
    emptyStats.size !== 0 ||
    emptyStats.pending !== 0 ||
    emptyStats.deadLettered !== 0 ||
    emptyStats.totalAttempts !== 0
  ) {
    throw new Error("benchmark fixture failed: empty outbox stats shape");
  }
}


// Record fixture: one shared outbox; every timed iteration records
// a failure for a fresh `(endpoint, eventId)` pair, so the ledger
// grows by exactly one pair per call (warmup included) and the
// per-iteration self-check pins `size` to the hand-counted total.
// The full entry-for-entry comparison runs once, after the timed
// loop, in `benchSettlementWebhookOutboxRecord` below.
const outboxRecord = new SettlementWebhookOutbox({
  maxAttempts: OUTBOX_MAX_ATTEMPTS,
  now: () => OUTBOX_NOW_MS,
});
let outboxRecordCounter = 0;
function checkOutboxRecord(where: string): void {
  const n = outboxRecordCounter++;
  outboxRecord.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: `bench-outbox-record-${n}`,
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  if (outboxRecord.size !== n + 1) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox record size`,
    );
  }
}

// Dead-letter fixture: one pair driven through the boundary, built
// fresh on every timed iteration (see `checkOutboxDeadLetter`
// below), so the reported numbers include the rebuild cost —
// the same accounting the dedupe-clear row uses.
function checkOutboxDeadLetter(where: string): void {
  const fresh = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  for (let f = 0; f < OUTBOX_MAX_ATTEMPTS; f++) {
    fresh.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId: "bench-outbox-dead-001",
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
  const pending = fresh.pending();
  const dead = fresh.deadLetter();
  if (
    fresh.size !== 1 ||
    pending.length !== 0 ||
    dead.length !== 1 ||
    dead[0]!.endpoint !== OUTBOX_ENDPOINT ||
    dead[0]!.eventId !== "bench-outbox-dead-001" ||
    dead[0]!.attempts !== OUTBOX_MAX_ATTEMPTS ||
    dead[0]!.lastError !== OUTBOX_ERROR ||
    dead[0]!.lastAt !== OUTBOX_NOW_MS
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox dead-letter boundary`,
    );
  }
}
// One-time validation (outside the timed loop): two failures leave
// the pair pending at exactly 2 attempts; a fourth failure after
// the dead letter keeps the count capped at 3, still dead-lettered,
// and refreshes `lastError` to the latest failure; a success clears
// a pending pair entirely.
{
  const probe = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  probe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-dead-probe",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  probe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-dead-probe",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  const stillPending = probe.pending();
  if (
    probe.size !== 1 ||
    stillPending.length !== 1 ||
    probe.deadLetter().length !== 0 ||
    stillPending[0]!.attempts !== 2 ||
    stillPending[0]!.lastError !== OUTBOX_ERROR
  ) {
    throw new Error(
      "benchmark fixture failed: outbox pair at 2 failures is not pending",
    );
  }
  probe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-dead-probe",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  probe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-dead-probe",
    ok: false,
    status: 500,
    error: "connection reset",
  });
  const stillDead = probe.deadLetter();
  if (
    probe.size !== 1 ||
    probe.pending().length !== 0 ||
    stillDead.length !== 1 ||
    stillDead[0]!.attempts !== OUTBOX_MAX_ATTEMPTS ||
    stillDead[0]!.lastError !== "connection reset" ||
    stillDead[0]!.lastAt !== OUTBOX_NOW_MS
  ) {
    throw new Error(
      "benchmark fixture failed: outbox 4th failure did not stay capped at the dead letter",
    );
  }
  const clearing = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  clearing.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-clear-probe",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  clearing.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-clear-probe",
    ok: true,
  });
  if (
    clearing.size !== 0 ||
    clearing.pending().length !== 0 ||
    clearing.deadLetter().length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: outbox success did not clear the pair",
    );
  }
}

// Redrive fixture (backlog #1153): the dead letter coming back. One
// fixed pair — the settled report's own signed webhook event
// (`WEBHOOK_EVENT_ID`, delivered to the same billing endpoint) —
// driven to the dead letter (3 failures at the fixed injected clock),
// redriven at a fixed later clock, then re-delivered through a fake
// fetch that answers 200 on the first attempt. Built fresh on every
// timed iteration (see `checkOutboxRedrive` below), so the reported
// numbers include the rebuild cost — the same accounting the
// dead-letter row uses. The fake records the call so the per-iteration
// self-check can pin the delivered body and signature; it never
// touches the global fetch (the delivery goes through the injected
// `fetchImpl`, not `globalThis.fetch`).
const OUTBOX_REDRIVE_NOW_MS = OUTBOX_NOW_MS + 3_600_000;
let redriveCalls: Array<{ url: string; body: string; signature: string }> =
  [];
const redriveFetch = async (
  url: string,
  init: RequestInit,
): Promise<Response> => {
  redriveCalls.push({
    url,
    body: String(init?.body ?? ""),
    signature: String(new Headers(init?.headers).get("x-signature") ?? ""),
  });
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

async function checkOutboxRedrive(where: string): Promise<void> {
  const fresh = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  for (let f = 0; f < OUTBOX_MAX_ATTEMPTS; f++) {
    fresh.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId: WEBHOOK_EVENT_ID,
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
  if (
    fresh.size !== 1 ||
    fresh.pending().length !== 0 ||
    fresh.deadLetter().length !== 1
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox redrive fixture is not dead-lettered`,
    );
  }
  // The recovery step: back to pending, attempts reset to 0, `lastAt`
  // stamped with the redrive time, no `lastError` carried over.
  fresh.redrive(OUTBOX_ENDPOINT, WEBHOOK_EVENT_ID, {
    now: OUTBOX_REDRIVE_NOW_MS,
  });
  const redriven = fresh.pending();
  if (
    fresh.size !== 1 ||
    redriven.length !== 1 ||
    fresh.deadLetter().length !== 0 ||
    redriven[0]!.endpoint !== OUTBOX_ENDPOINT ||
    redriven[0]!.eventId !== WEBHOOK_EVENT_ID ||
    redriven[0]!.attempts !== 0 ||
    redriven[0]!.lastAt !== OUTBOX_REDRIVE_NOW_MS ||
    redriven[0]!.lastError !== undefined
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox redrive did not return the pair to pending`,
    );
  }
  // The first delivery after the fix: one fake 200, no retry, then
  // the success clears the pair — the ledger ends pending 0,
  // dead letter 0.
  redriveCalls = [];
  const result = await deliverSettlementWebhook(OUTBOX_ENDPOINT, webhook, {
    backoffMs: 0,
    fetchImpl: redriveFetch,
  });
  if (
    result.attempts !== 1 ||
    result.status !== 200 ||
    redriveCalls.length !== 1 ||
    redriveCalls[0]!.url !== OUTBOX_ENDPOINT ||
    redriveCalls[0]!.body !== webhookBody ||
    redriveCalls[0]!.signature !== webhook.signature
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox redrive redelivery`,
    );
  }
  fresh.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: WEBHOOK_EVENT_ID,
    ok: true,
  });
  const stats = fresh.stats();
  if (
    stats.size !== 0 ||
    stats.pending !== 0 ||
    stats.deadLettered !== 0 ||
    stats.totalAttempts !== 0 ||
    fresh.pending().length !== 0 ||
    fresh.deadLetter().length !== 0
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox redrive ledger is not empty after the successful redelivery`,
    );
  }
}

// One-time validation (outside the timed loop): redriving a pending
// pair and an untracked pair both fail fast with the pinned errors
// and leave the ledger untouched, and the redelivery the timed loop
// sends carries a signature that verifies under the bench secret.
{
  const probe = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  probe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-redrive-probe",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  probe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-redrive-probe",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  let pendingError: unknown;
  try {
    probe.redrive(OUTBOX_ENDPOINT, "bench-outbox-redrive-probe");
  } catch (err) {
    pendingError = err;
  }
  if (
    !(pendingError instanceof Error) ||
    pendingError.message !==
      "SettlementWebhookOutbox: cannot redrive a pending pair (only dead-lettered pairs can be redriven)" ||
    probe.size !== 1 ||
    probe.pending().length !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: outbox redrive of a pending pair did not fail fast with the pinned error",
    );
  }
  let untrackedError: unknown;
  try {
    probe.redrive(OUTBOX_ENDPOINT, "bench-outbox-redrive-missing");
  } catch (err) {
    untrackedError = err;
  }
  if (
    !(untrackedError instanceof Error) ||
    untrackedError.message !==
      "SettlementWebhookOutbox: cannot redrive an untracked pair" ||
    probe.size !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: outbox redrive of an untracked pair did not fail fast with the pinned error",
    );
  }
}
await checkOutboxRedrive("fixture");
if (
  !verifySettlementWebhook(
    redriveCalls[0]!.body,
    redriveCalls[0]!.signature,
    WEBHOOK_SECRET,
  )
) {
  throw new Error(
    "benchmark fixture failed: outbox redrive redelivery signature does not verify",
  );
}

// Retry fixture (backlog #1206): the opt-in retry loop over the
// pending ledger. Three fixed pairs, each with one recorded
// failure (attempts 1, pending), on the same endpoint and fixed
// injected clock as the outbox rows above. Built fresh on every
// timed iteration (see `checkOutboxRetry` below), so the reported
// numbers include the rebuild cost — the same accounting the
// dead-letter and redrive rows use. The stub `deliverOne` answers
// 500 on a pair's first re-delivery and 200 on its second
// (per-pair call count decides, as in the demo's retry segment),
// so with `maxRounds: 2, backoffMs: 0, jitterMs: 0` round 1
// records a second failure for each pair (attempts 2, still
// retryable) and round 2's 200 acknowledges all three — the
// summary reports attempted 6, acknowledged 3, still pending 0,
// dead letter 0. Zero network, zero real waiting (`backoffMs: 0`,
// and the runner's clock is the fixed outbox clock), no wall clock.
const OUTBOX_RETRY_EVENT_IDS: string[] = [
  "bench-outbox-retry-001",
  "bench-outbox-retry-002",
  "bench-outbox-retry-003",
];

async function checkOutboxRetry(where: string): Promise<void> {
  const fresh = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  for (const eventId of OUTBOX_RETRY_EVENT_IDS) {
    fresh.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId,
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
  if (
    fresh.size !== OUTBOX_RETRY_EVENT_IDS.length ||
    fresh.pending().length !== OUTBOX_RETRY_EVENT_IDS.length ||
    fresh.deadLetter().length !== 0
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox retry fixture is not 3 pending pairs`,
    );
  }
  const calls: Array<{ endpoint: string; eventId: string; ok: boolean }> =
    [];
  const deliverOne = async (
    endpoint: string,
    eventId: string,
  ): Promise<boolean> => {
    // A pair fails at most once per call, so the per-pair call
    // count decides: first re-delivery 500, second 200.
    const priorCalls = calls.filter(
      (call) => call.eventId === eventId,
    ).length;
    const ok = priorCalls >= 1;
    calls.push({ endpoint, eventId, ok });
    return ok;
  };
  const summary = await retrySettlementWebhookOutbox(fresh, deliverOne, {
    maxRounds: 2,
    backoffMs: 0,
    jitterMs: 0,
    now: () => OUTBOX_NOW_MS,
  });
  if (
    summary.attempted !== 6 ||
    summary.acknowledged !== 3 ||
    summary.stillPending !== 0 ||
    summary.deadLettered !== 0 ||
    summary.aborted !== false ||
    summary.wouldRetry !== undefined ||
    calls.length !== 6 ||
    calls[0]!.endpoint !== OUTBOX_ENDPOINT ||
    calls[0]!.eventId !== OUTBOX_RETRY_EVENT_IDS[0] ||
    calls[0]!.ok !== false ||
    calls[1]!.endpoint !== OUTBOX_ENDPOINT ||
    calls[1]!.eventId !== OUTBOX_RETRY_EVENT_IDS[1] ||
    calls[1]!.ok !== false ||
    calls[2]!.endpoint !== OUTBOX_ENDPOINT ||
    calls[2]!.eventId !== OUTBOX_RETRY_EVENT_IDS[2] ||
    calls[2]!.ok !== false ||
    calls[3]!.endpoint !== OUTBOX_ENDPOINT ||
    calls[3]!.eventId !== OUTBOX_RETRY_EVENT_IDS[0] ||
    calls[3]!.ok !== true ||
    calls[4]!.endpoint !== OUTBOX_ENDPOINT ||
    calls[4]!.eventId !== OUTBOX_RETRY_EVENT_IDS[1] ||
    calls[4]!.ok !== true ||
    calls[5]!.endpoint !== OUTBOX_ENDPOINT ||
    calls[5]!.eventId !== OUTBOX_RETRY_EVENT_IDS[2] ||
    calls[5]!.ok !== true ||
    fresh.size !== 0 ||
    fresh.pending().length !== 0 ||
    fresh.deadLetter().length !== 0
  ) {
    throw new Error(
      `benchmark ${where} failed: retrySettlementWebhookOutbox did not retry 3 pending pairs to acknowledged (attempted 6, acknowledged 3, still pending 0, dead letter 0)`,
    );
  }
}

// One-time validation (outside the timed loop): a `dryRun: true`
// rehearsal reports what it would retry without calling
// `deliverOne` or touching the ledger, and a dead-lettered pair
// is never re-delivered — only the pending pair is retried.
{
  const dryRunOutbox = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  dryRunOutbox.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-retry-dryrun",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  let dryRunCalls = 0;
  const dryRunSummary = await retrySettlementWebhookOutbox(
    dryRunOutbox,
    async () => {
      dryRunCalls += 1;
      return true;
    },
    { dryRun: true, backoffMs: 0, jitterMs: 0, now: () => OUTBOX_NOW_MS },
  );
  const dryRunPending = dryRunOutbox.pending();
  if (
    dryRunSummary.attempted !== 0 ||
    dryRunSummary.acknowledged !== 0 ||
    dryRunSummary.stillPending !== 1 ||
    dryRunSummary.deadLettered !== 0 ||
    dryRunSummary.aborted !== false ||
    dryRunSummary.wouldRetry?.length !== 1 ||
    dryRunSummary.wouldRetry[0]?.endpoint !== OUTBOX_ENDPOINT ||
    dryRunSummary.wouldRetry[0]?.eventId !== "bench-outbox-retry-dryrun" ||
    dryRunSummary.wouldRetry[0]?.wouldRetry !== true ||
    dryRunCalls !== 0 ||
    dryRunPending.length !== 1 ||
    dryRunPending[0]!.attempts !== 1 ||
    dryRunPending[0]!.lastError !== OUTBOX_ERROR ||
    dryRunPending[0]!.lastAt !== OUTBOX_NOW_MS
  ) {
    throw new Error(
      "benchmark fixture failed: retrySettlementWebhookOutbox dry run changed the ledger or called deliverOne",
    );
  }

  const deadLetterOutbox = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  for (let f = 0; f < OUTBOX_MAX_ATTEMPTS; f++) {
    deadLetterOutbox.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId: "bench-outbox-retry-dead",
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
  deadLetterOutbox.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-retry-live",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  const deadLetterCalls: string[] = [];
  const deadLetterSummary = await retrySettlementWebhookOutbox(
    deadLetterOutbox,
    async (_endpoint, eventId) => {
      deadLetterCalls.push(eventId);
      return deadLetterCalls.filter((id) => id === eventId).length >= 2;
    },
    { maxRounds: 2, backoffMs: 0, jitterMs: 0, now: () => OUTBOX_NOW_MS },
  );
  const deadLettered = deadLetterOutbox.deadLetter();
  if (
    deadLetterSummary.attempted !== 2 ||
    deadLetterSummary.acknowledged !== 1 ||
    deadLetterSummary.stillPending !== 0 ||
    deadLetterSummary.deadLettered !== 1 ||
    deadLetterSummary.aborted !== false ||
    deadLetterCalls.length !== 2 ||
    deadLetterCalls[0] !== "bench-outbox-retry-live" ||
    deadLetterCalls[1] !== "bench-outbox-retry-live" ||
    deadLettered.length !== 1 ||
    deadLettered[0]!.eventId !== "bench-outbox-retry-dead" ||
    deadLettered[0]!.attempts !== OUTBOX_MAX_ATTEMPTS ||
    deadLettered[0]!.lastError !== OUTBOX_ERROR ||
    deadLetterOutbox.pending().length !== 0 ||
    deadLetterOutbox.size !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: retrySettlementWebhookOutbox retried a dead-lettered pair",
    );
  }
}
await checkOutboxRetry("fixture");

// List / export / restore fixture: one fixed 1,000-pair ledger on
// a single endpoint, built under the fixed injected clock.
// Composition, hand-counted (never derived by calling the
// implementation under test):
//   - ids `bench-outbox-list-0000` .. `bench-outbox-list-0349`
//     failed once (attempts 1, pending);
//   - ids `bench-outbox-list-0350` .. `bench-outbox-list-0699`
//     failed twice (attempts 2, pending);
//   - ids `bench-outbox-list-0700` .. `bench-outbox-list-0999`
//     failed three times (attempts 3, dead-lettered).
// So `pending()` is exactly the first 700 ids in record order and
// `deadLetter()` exactly the last 300, every entry carrying the
// pinned error and timestamp. `exportSnapshot()` and
// `pending()` / `deadLetter()` are pure reads, so the timed loops
// reuse this one fixture; `restore` reads the JSON round-tripped
// form, exactly the persisted form a gateway reloads at startup.
const OUTBOX_LIST_PREFILL = 1000;
const OUTBOX_LIST_PENDING = 700;
const outboxListIds: string[] = Array.from(
  { length: OUTBOX_LIST_PREFILL },
  (_, i) => `bench-outbox-list-${String(i).padStart(4, "0")}`,
);
const outboxListExpectedAttempts = (i: number): number =>
  i < 350 ? 1 : i < 700 ? 2 : 3;
const outboxListSource = new SettlementWebhookOutbox({
  maxAttempts: OUTBOX_MAX_ATTEMPTS,
  now: () => OUTBOX_NOW_MS,
});
for (let i = 0; i < OUTBOX_LIST_PREFILL; i++) {
  for (let f = 0; f < outboxListExpectedAttempts(i); f++) {
    outboxListSource.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId: outboxListIds[i]!,
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
}
const outboxRestoreSnapshot = JSON.parse(
  JSON.stringify(outboxListSource.exportSnapshot()),
) as SettlementWebhookOutboxSnapshot;
function checkOutboxLists(where: string): void {
  const pending = outboxListSource.pending();
  const dead = outboxListSource.deadLetter();
  if (
    outboxListSource.size !== OUTBOX_LIST_PREFILL ||
    pending.length !== OUTBOX_LIST_PENDING ||
    dead.length !== OUTBOX_LIST_PREFILL - OUTBOX_LIST_PENDING ||
    pending[0]!.eventId !== outboxListIds[0] ||
    pending[0]!.attempts !== 1 ||
    pending[0]!.lastError !== OUTBOX_ERROR ||
    pending[0]!.lastAt !== OUTBOX_NOW_MS ||
    pending[349]!.eventId !== outboxListIds[349] ||
    pending[349]!.attempts !== 1 ||
    pending[350]!.eventId !== outboxListIds[350] ||
    pending[350]!.attempts !== 2 ||
    pending[699]!.eventId !== outboxListIds[699] ||
    pending[699]!.attempts !== 2 ||
    dead[0]!.eventId !== outboxListIds[700] ||
    dead[0]!.attempts !== 3 ||
    dead[0]!.lastError !== OUTBOX_ERROR ||
    dead[0]!.lastAt !== OUTBOX_NOW_MS ||
    dead[299]!.eventId !== outboxListIds[999] ||
    dead[299]!.attempts !== 3
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox pending/deadLetter lists`,
    );
  }
}
function checkOutboxExportSnapshot(
  snapshot: SettlementWebhookOutboxSnapshot,
  where: string,
): void {
  if (
    snapshot.v !== 1 ||
    !Array.isArray(snapshot.entries) ||
    snapshot.entries.length !== OUTBOX_LIST_PREFILL ||
    snapshot.entries.some(
      (entry, i) =>
        entry.endpoint !== OUTBOX_ENDPOINT ||
        entry.eventId !== outboxListIds[i] ||
        entry.attempts !== outboxListExpectedAttempts(i) ||
        entry.lastError !== OUTBOX_ERROR ||
        entry.lastAt !== OUTBOX_NOW_MS,
    )
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox exportSnapshot`,
    );
  }
}
function checkOutboxRestore(where: string): void {
  const restored = SettlementWebhookOutbox.restore(
    outboxRestoreSnapshot,
    {
      maxAttempts: OUTBOX_MAX_ATTEMPTS,
      now: () => OUTBOX_NOW_MS,
    },
  );
  const pending = restored.pending();
  const dead = restored.deadLetter();
  if (
    restored.size !== OUTBOX_LIST_PREFILL ||
    pending.length !== OUTBOX_LIST_PENDING ||
    dead.length !== OUTBOX_LIST_PREFILL - OUTBOX_LIST_PENDING ||
    pending[0]!.eventId !== outboxListIds[0] ||
    pending[0]!.attempts !== 1 ||
    pending[0]!.lastError !== OUTBOX_ERROR ||
    pending[699]!.eventId !== outboxListIds[699] ||
    pending[699]!.attempts !== 2 ||
    dead[0]!.eventId !== outboxListIds[700] ||
    dead[0]!.attempts !== 3 ||
    dead[0]!.lastError !== OUTBOX_ERROR ||
    dead[0]!.lastAt !== OUTBOX_NOW_MS ||
    dead[299]!.eventId !== outboxListIds[999] ||
    dead[299]!.attempts !== 3
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox restore`,
    );
  }
}
// One-time validation (outside the timed loop): the lists match the
// hand-written composition entry for entry; the export matches it
// too; a detached export can be mutated without reaching the
// ledger; an empty outbox exports the pinned empty envelope; the
// restore matches the composition entry for entry and keeps
// counting after the restore (a third failure moves a restored
// pending pair into the dead letter); restoring under a different
// `maxAttempts` re-derives the boundary honestly (under
// `maxAttempts: 1` every recorded pair is dead-lettered);
// and malformed snapshots are rejected.
checkOutboxLists("fixture");
checkOutboxExportSnapshot(outboxListSource.exportSnapshot(), "fixture export");
{
  const detached = outboxListSource.exportSnapshot();
  detached.entries[0] = {
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-tampered",
    attempts: 3,
    lastAt: 0,
  };
  detached.entries.push({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-extra",
    attempts: 1,
    lastAt: OUTBOX_NOW_MS,
  });
  checkOutboxExportSnapshot(
    outboxListSource.exportSnapshot(),
    "detached-copy re-export",
  );
  const empty = new SettlementWebhookOutbox({
    now: () => OUTBOX_NOW_MS,
  }).exportSnapshot();
  if (JSON.stringify(empty) !== '{"v":1,"entries":[]}') {
    throw new Error(
      "benchmark fixture failed: empty outbox export shape differs from the hand-written expectation",
    );
  }
  const restoredProbe = SettlementWebhookOutbox.restore(
    outboxRestoreSnapshot,
    {
      maxAttempts: OUTBOX_MAX_ATTEMPTS,
      now: () => OUTBOX_NOW_MS,
    },
  );
  const restoredPending = restoredProbe.pending();
  const restoredDead = restoredProbe.deadLetter();
  if (
    restoredPending.length !== OUTBOX_LIST_PENDING ||
    restoredDead.length !== OUTBOX_LIST_PREFILL - OUTBOX_LIST_PENDING ||
    restoredPending.some(
      (entry, i) =>
        entry.eventId !== outboxListIds[i] ||
        entry.attempts !== outboxListExpectedAttempts(i) ||
        entry.lastError !== OUTBOX_ERROR ||
        entry.lastAt !== OUTBOX_NOW_MS,
    ) ||
    restoredDead.some(
      (entry, i) =>
        entry.eventId !== outboxListIds[OUTBOX_LIST_PENDING + i] ||
        entry.attempts !== 3 ||
        entry.lastError !== OUTBOX_ERROR ||
        entry.lastAt !== OUTBOX_NOW_MS,
    )
  ) {
    throw new Error(
      "benchmark fixture failed: restored outbox does not match the hand-written composition",
    );
  }
  restoredProbe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: outboxListIds[0]!,
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  restoredProbe.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: outboxListIds[0]!,
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  if (
    restoredProbe.pending().length !== OUTBOX_LIST_PENDING - 1 ||
    restoredProbe.deadLetter().length !==
      OUTBOX_LIST_PREFILL - OUTBOX_LIST_PENDING + 1 ||
    restoredProbe.deadLetter()[0]!.eventId !== outboxListIds[0] ||
    restoredProbe.deadLetter()[0]!.attempts !== 3
  ) {
    throw new Error(
      "benchmark fixture failed: restored outbox did not keep counting after restore",
    );
  }
  const rederived = SettlementWebhookOutbox.restore(outboxRestoreSnapshot, {
    maxAttempts: 1,
    now: () => OUTBOX_NOW_MS,
  });
  if (
    rederived.pending().length !== 0 ||
    rederived.deadLetter().length !== OUTBOX_LIST_PREFILL
  ) {
    throw new Error(
      "benchmark fixture failed: outbox restore under maxAttempts 1 did not re-derive the boundary",
    );
  }
  const malformed: Array<{ label: string; snapshot: unknown }> = [
    { label: "non-object", snapshot: "bench-outbox-not-an-object" },
    {
      label: "unknown top-level field",
      snapshot: { v: 1, entries: [], smuggled: true },
    },
    { label: "version 2", snapshot: { v: 2, entries: [] } },
    { label: "entries not an array", snapshot: { v: 1, entries: {} } },
    {
      // attempts: 0 is legitimate since #1126 (a redriven pair's
      // export); the still-malformed shape is a negative count.
      label: "attempts -1",
      snapshot: {
        v: 1,
        entries: [
          {
            endpoint: OUTBOX_ENDPOINT,
            eventId: "bench-outbox-bad-001",
            attempts: -1,
            lastAt: OUTBOX_NOW_MS,
          },
        ],
      },
    },
    {
      label: "missing lastAt",
      snapshot: {
        v: 1,
        entries: [
          {
            endpoint: OUTBOX_ENDPOINT,
            eventId: "bench-outbox-bad-001",
            attempts: 1,
          },
        ],
      },
    },
    {
      label: "unknown entry field",
      snapshot: {
        v: 1,
        entries: [
          {
            endpoint: OUTBOX_ENDPOINT,
            eventId: "bench-outbox-bad-001",
            attempts: 1,
            lastAt: OUTBOX_NOW_MS,
            secret: "bench-smuggled",
          },
        ],
      },
    },
  ];
  for (const { label, snapshot } of malformed) {
    let threw = false;
    try {
      SettlementWebhookOutbox.restore(snapshot, {
        now: () => OUTBOX_NOW_MS,
      });
    } catch {
      threw = true;
    }
    if (!threw) {
      throw new Error(
        `benchmark fixture failed: malformed outbox snapshot (${label}) was accepted`,
      );
    }
  }
}

// Signed-snapshot envelope fixture (backlog #1040): one shared
// secret for all three envelopes — a bench-only literal, never a
// production secret — and the fixtures the unsigned snapshot rows
// already pin, so the signed rows measure exactly the envelope
// overhead (canonical JSON + HMAC-SHA256) over the unsigned rows:
//   - dedupe: `dedupeRestoreSource`, the fixed 1,000-entry store
//     (ids `bench-restore-0000` .. `bench-restore-0999` under the
//     fixed restore clock);
//   - escrow: `releasedEscrow`, the fixed BENCH-001 FUND -> RELEASED
//     4-entry chain;
//   - outbox: `outboxListSource`, the fixed 1,000-pair ledger
//     (700 pending, 300 dead-lettered).
// The three signed envelopes are built once here; the restore rows
// JSON round-trip them on every iteration — the persisted form a
// process reloads at startup — while the export rows re-export
// from the same live sources on every iteration (both exports are
// pure). The export self-checks pin the envelope shape (v, 64-hex
// MAC, snapshot composition) on every iteration; the full
// byte-equality of each signed envelope's snapshot with its
// unsigned snapshot, and the tampered-envelope / wrong-secret
// rejections, run once, outside the timed loop, below.
const SIGNED_SNAPSHOT_SECRET = "bench-signed-snapshot-secret";
const SIGNED_SNAPSHOT_WRONG_SECRET =
  "bench-signed-snapshot-wrong-secret";
const SIGNED_SNAPSHOT_MAC_RE = /^[0-9a-f]{64}$/;
const dedupeSignedSnapshotEnvelope =
  dedupeRestoreSource.exportSignedSnapshot(SIGNED_SNAPSHOT_SECRET);
const escrowSignedSnapshotEnvelope =
  releasedEscrow.exportSignedSnapshot(SIGNED_SNAPSHOT_SECRET);
const outboxSignedSnapshotEnvelope =
  outboxListSource.exportSignedSnapshot(SIGNED_SNAPSHOT_SECRET);
function checkDedupeSignedSnapshotExport(
  envelope: SettlementEventDedupeSignedSnapshotEnvelope,
  where: string,
): void {
  if (
    envelope.v !== 1 ||
    !SIGNED_SNAPSHOT_MAC_RE.test(envelope.mac) ||
    !Array.isArray(envelope.snapshot.entries) ||
    envelope.snapshot.entries.length !== DEDUPE_RESTORE_PREFILL ||
    envelope.snapshot.entries[0]![0] !== dedupeRestoreIds[0] ||
    envelope.snapshot.entries[0]![1] !== DEDUPE_RESTORE_NOW_MS ||
    envelope.snapshot.entries[DEDUPE_RESTORE_PREFILL - 1]![0] !==
      dedupeRestoreIds[DEDUPE_RESTORE_PREFILL - 1] ||
    envelope.snapshot.entries[DEDUPE_RESTORE_PREFILL - 1]![1] !==
      DEDUPE_RESTORE_NOW_MS
  ) {
    throw new Error(
      `benchmark self-check failed: SettlementEventDedupe exportSignedSnapshot ${where}`,
    );
  }
}
function checkEscrowSignedSnapshotExport(
  envelope: EscrowSignedSnapshotEnvelope,
  where: string,
): void {
  if (
    envelope.v !== 1 ||
    !SIGNED_SNAPSHOT_MAC_RE.test(envelope.mac) ||
    envelope.snapshot.v !== 1 ||
    envelope.snapshot.id !== "BENCH-001" ||
    envelope.snapshot.state !== "RELEASED" ||
    envelope.snapshot.history.length !== 4 ||
    envelope.snapshot.history[0]!.seq !== 1 ||
    envelope.snapshot.history[3]!.seq !== 4
  ) {
    throw new Error(
      `benchmark self-check failed: Escrow exportSignedSnapshot ${where}`,
    );
  }
}
function checkOutboxSignedSnapshotExport(
  envelope: SettlementWebhookOutboxSignedSnapshotEnvelope,
  where: string,
): void {
  if (
    envelope.v !== 1 ||
    !SIGNED_SNAPSHOT_MAC_RE.test(envelope.mac)
  ) {
    throw new Error(
      `benchmark self-check failed: SettlementWebhookOutbox exportSignedSnapshot ${where}`,
    );
  }
  checkOutboxExportSnapshot(envelope.snapshot, where);
}
function checkDedupeSignedSnapshotRestore(where: string): void {
  const restored = SettlementEventDedupe.restoreSignedSnapshot(
    JSON.parse(JSON.stringify(dedupeSignedSnapshotEnvelope)),
    SIGNED_SNAPSHOT_SECRET,
    { now: () => DEDUPE_RESTORE_NOW_MS },
  );
  // Per-iteration self-check against the hand-written expectations
  // above: the restore kept all 1,000 entries, the observability
  // counters restarted at zero, and the first / middle / last
  // snapshot ids are all duplicates (3 hits). The exhaustive
  // all-ids check runs once, outside the timed loop, in the
  // fixture validation.
  const fresh = restored.stats();
  if (
    fresh.size !== DEDUPE_RESTORE_PREFILL ||
    fresh.hits !== 0 ||
    fresh.misses !== 0 ||
    fresh.evictions !== 0 ||
    !restored.checkAndRecord(dedupeRestoreIds[0]!) ||
    !restored.checkAndRecord(
      dedupeRestoreIds[DEDUPE_RESTORE_PREFILL / 2]!,
    ) ||
    !restored.checkAndRecord(
      dedupeRestoreIds[DEDUPE_RESTORE_PREFILL - 1]!,
    ) ||
    restored.stats().hits !== 3
  ) {
    throw new Error(
      `benchmark self-check failed: SettlementEventDedupe restoreSignedSnapshot ${where}`,
    );
  }
}
function checkEscrowSignedSnapshotRestore(where: string): void {
  const restored = Escrow.restoreSignedSnapshot(
    JSON.parse(JSON.stringify(escrowSignedSnapshotEnvelope)),
    SIGNED_SNAPSHOT_SECRET,
  );
  if (
    restored.id !== "BENCH-001" ||
    restored.state !== "RELEASED" ||
    restored.history.length !== 4 ||
    historyToNdjson(restored.history) !== historyToNdjson(historyFixture)
  ) {
    throw new Error(
      `benchmark self-check failed: Escrow restoreSignedSnapshot ${where}`,
    );
  }
}
function checkOutboxSignedSnapshotRestore(where: string): void {
  const restored = SettlementWebhookOutbox.restoreSignedSnapshot(
    JSON.parse(JSON.stringify(outboxSignedSnapshotEnvelope)),
    SIGNED_SNAPSHOT_SECRET,
    {
      maxAttempts: OUTBOX_MAX_ATTEMPTS,
      now: () => OUTBOX_NOW_MS,
    },
  );
  const pending = restored.pending();
  const dead = restored.deadLetter();
  if (
    restored.size !== OUTBOX_LIST_PREFILL ||
    pending.length !== OUTBOX_LIST_PENDING ||
    dead.length !== OUTBOX_LIST_PREFILL - OUTBOX_LIST_PENDING ||
    pending[0]!.eventId !== outboxListIds[0] ||
    pending[0]!.attempts !== 1 ||
    pending[0]!.lastError !== OUTBOX_ERROR ||
    pending[699]!.eventId !== outboxListIds[699] ||
    pending[699]!.attempts !== 2 ||
    dead[0]!.eventId !== outboxListIds[700] ||
    dead[0]!.attempts !== 3 ||
    dead[0]!.lastError !== OUTBOX_ERROR ||
    dead[0]!.lastAt !== OUTBOX_NOW_MS ||
    dead[299]!.eventId !== outboxListIds[999] ||
    dead[299]!.attempts !== 3
  ) {
    throw new Error(
      `benchmark self-check failed: SettlementWebhookOutbox restoreSignedSnapshot ${where}`,
    );
  }
}
// Quorum signed-snapshot fixture (backlog #1152): the #1137 envelope
// over the same group-14 shape the unsigned quorum rows use — the
// 9-signer / threshold-5 quorum carrying 7 recorded approvals
// (dao-1..dao-7, one second apart on a stepped fixed clock),
// `quorumExportSource` above — sealed once under the shared fixed
// secret. The envelope wraps the unsigned snapshot, never rewrites
// it; the restore side JSON round-trips the envelope on every
// iteration, the persisted form a process reloads at startup.
// Hand-written expectations (NOT produced by the implementation):
// the envelope is v 1 with a 64-hex MAC and no `expiresAt` (no
// expiry was requested); the restored quorum reaches the threshold
// with exactly the 7 approvals dao-1..dao-7 in record order and an
// audit log of exactly those 7 entries; a re-export of the restored
// quorum reproduces the unsigned snapshot byte-for-byte.
const quorumSignedSnapshotEnvelope: QuorumSignedSnapshotEnvelope =
  exportSignedQuorumSnapshot(quorumExportSource, SIGNED_SNAPSHOT_SECRET);
function checkQuorumSignedSnapshotExport(
  envelope: QuorumSignedSnapshotEnvelope,
  where: string,
): void {
  if (
    envelope.v !== 1 ||
    !SIGNED_SNAPSHOT_MAC_RE.test(envelope.mac) ||
    envelope.expiresAt !== undefined
  ) {
    throw new Error(
      `benchmark self-check failed: quorum exportSignedQuorumSnapshot ${where}`,
    );
  }
  checkQuorumSnapshotExport(envelope.snapshot, where);
}
function checkQuorumSignedSnapshotRoundTrip(where: string): void {
  // One measured op: seal the fixed 7-approval quorum into its
  // HMAC-signed envelope, restore it from the JSON round-tripped
  // persisted form, and pin the envelope shape plus the restored
  // approvals on every iteration. `exportSignedQuorumSnapshot` is
  // pure and the restore starts from a fresh JSON parse, so the
  // same source quorum is re-sealed on every iteration.
  const envelope = exportSignedQuorumSnapshot(
    quorumExportSource,
    SIGNED_SNAPSHOT_SECRET,
  );
  checkQuorumSignedSnapshotExport(envelope, where);
  const restored = restoreSignedQuorumSnapshot(
    RESTORE_CONFIG,
    JSON.parse(JSON.stringify(envelope)),
    SIGNED_SNAPSHOT_SECRET,
  );
  if (
    !restored.hasQuorum() ||
    restored.approvalCount() !== RESTORE_APPROVAL_COUNT ||
    restored.approvals().length !== RESTORE_APPROVAL_COUNT ||
    restored
      .approvals()
      .some((s, i) => s !== RESTORE_EXPECTED_APPROVALS[i]) ||
    restored.approvalLog().length !== RESTORE_APPROVAL_COUNT ||
    JSON.stringify(restored.snapshot()) !== JSON.stringify(restoreSnapshot)
  ) {
    throw new Error(
      `benchmark self-check failed: quorum signed snapshot round-trip ${where}`,
    );
  }
}
// One-time validation (outside the timed loop): each signed
// envelope's snapshot is byte-identical to its unsigned snapshot
// (the envelope wraps, never rewrites); the export / restore
// self-checks pass on the pinned envelopes; a tampered envelope
// (one field rewritten under the original MAC) and a wrong secret
// are rejected by each `restoreSignedSnapshot` with the
// MAC-mismatch error, while a previously restored instance keeps
// its state after the rejected restores.
if (
  JSON.stringify(dedupeSignedSnapshotEnvelope.snapshot) !==
  JSON.stringify(dedupeRestoreSnapshot)
) {
  throw new Error(
    "benchmark fixture failed: dedupe signed envelope snapshot differs from the unsigned snapshot",
  );
}
if (
  JSON.stringify(escrowSignedSnapshotEnvelope.snapshot) !==
  JSON.stringify(releasedEscrow.toJSON())
) {
  throw new Error(
    "benchmark fixture failed: escrow signed envelope snapshot differs from the unsigned snapshot",
  );
}
if (
  JSON.stringify(outboxSignedSnapshotEnvelope.snapshot) !==
  JSON.stringify(outboxRestoreSnapshot)
) {
  throw new Error(
    "benchmark fixture failed: outbox signed envelope snapshot differs from the unsigned snapshot",
  );
}
if (
  JSON.stringify(quorumSignedSnapshotEnvelope.snapshot) !==
  JSON.stringify(restoreSnapshot)
) {
  throw new Error(
    "benchmark fixture failed: quorum signed envelope snapshot differs from the unsigned snapshot",
  );
}
checkDedupeSignedSnapshotExport(
  dedupeSignedSnapshotEnvelope,
  "fixture export",
);
checkEscrowSignedSnapshotExport(
  escrowSignedSnapshotEnvelope,
  "fixture export",
);
checkOutboxSignedSnapshotExport(
  outboxSignedSnapshotEnvelope,
  "fixture export",
);
checkQuorumSignedSnapshotExport(
  quorumSignedSnapshotEnvelope,
  "fixture export",
);
checkDedupeSignedSnapshotRestore("fixture restore");
checkEscrowSignedSnapshotRestore("fixture restore");
checkOutboxSignedSnapshotRestore("fixture restore");
checkQuorumSignedSnapshotRoundTrip("fixture restore");
{
  const dedupeSignedGood =
    SettlementEventDedupe.restoreSignedSnapshot(
      JSON.parse(JSON.stringify(dedupeSignedSnapshotEnvelope)),
      SIGNED_SNAPSHOT_SECRET,
      { now: () => DEDUPE_RESTORE_NOW_MS },
    );
  const tamperedDedupe = JSON.parse(
    JSON.stringify(dedupeSignedSnapshotEnvelope),
  );
  tamperedDedupe.snapshot.entries[0][1] = DEDUPE_RESTORE_NOW_MS + 1;
  let dedupeTamperedThrew = false;
  try {
    SettlementEventDedupe.restoreSignedSnapshot(
      tamperedDedupe,
      SIGNED_SNAPSHOT_SECRET,
      { now: () => DEDUPE_RESTORE_NOW_MS },
    );
  } catch (error) {
    dedupeTamperedThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!dedupeTamperedThrew) {
    throw new Error(
      "benchmark fixture failed: tampered dedupe signed snapshot was accepted",
    );
  }
  let dedupeWrongSecretThrew = false;
  try {
    SettlementEventDedupe.restoreSignedSnapshot(
      JSON.parse(JSON.stringify(dedupeSignedSnapshotEnvelope)),
      SIGNED_SNAPSHOT_WRONG_SECRET,
      { now: () => DEDUPE_RESTORE_NOW_MS },
    );
  } catch (error) {
    dedupeWrongSecretThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!dedupeWrongSecretThrew) {
    throw new Error(
      "benchmark fixture failed: dedupe signed snapshot under a wrong secret was accepted",
    );
  }
  if (
    dedupeSignedGood.stats().size !== DEDUPE_RESTORE_PREFILL ||
    !dedupeSignedGood.checkAndRecord(dedupeRestoreIds[0]!)
  ) {
    throw new Error(
      "benchmark fixture failed: restored dedupe changed after rejected signed restores",
    );
  }
}
{
  const escrowSignedGood = Escrow.restoreSignedSnapshot(
    JSON.parse(JSON.stringify(escrowSignedSnapshotEnvelope)),
    SIGNED_SNAPSHOT_SECRET,
  );
  const tamperedEscrow = JSON.parse(
    JSON.stringify(escrowSignedSnapshotEnvelope),
  );
  tamperedEscrow.snapshot.history[0].amount = DEPOSIT_AMOUNT + 1;
  let escrowTamperedThrew = false;
  try {
    Escrow.restoreSignedSnapshot(
      tamperedEscrow,
      SIGNED_SNAPSHOT_SECRET,
    );
  } catch (error) {
    escrowTamperedThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!escrowTamperedThrew) {
    throw new Error(
      "benchmark fixture failed: tampered escrow signed snapshot was accepted",
    );
  }
  let escrowWrongSecretThrew = false;
  try {
    Escrow.restoreSignedSnapshot(
      JSON.parse(JSON.stringify(escrowSignedSnapshotEnvelope)),
      SIGNED_SNAPSHOT_WRONG_SECRET,
    );
  } catch (error) {
    escrowWrongSecretThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!escrowWrongSecretThrew) {
    throw new Error(
      "benchmark fixture failed: escrow signed snapshot under a wrong secret was accepted",
    );
  }
  if (
    escrowSignedGood.id !== "BENCH-001" ||
    escrowSignedGood.state !== "RELEASED" ||
    historyToNdjson(escrowSignedGood.history) !==
      historyToNdjson(historyFixture)
  ) {
    throw new Error(
      "benchmark fixture failed: restored escrow changed after rejected signed restores",
    );
  }
}
{
  const outboxSignedGood =
    SettlementWebhookOutbox.restoreSignedSnapshot(
      JSON.parse(JSON.stringify(outboxSignedSnapshotEnvelope)),
      SIGNED_SNAPSHOT_SECRET,
      {
        maxAttempts: OUTBOX_MAX_ATTEMPTS,
        now: () => OUTBOX_NOW_MS,
      },
    );
  const tamperedOutbox = JSON.parse(
    JSON.stringify(outboxSignedSnapshotEnvelope),
  );
  tamperedOutbox.snapshot.entries[0].attempts =
    OUTBOX_MAX_ATTEMPTS + 1;
  let outboxTamperedThrew = false;
  try {
    SettlementWebhookOutbox.restoreSignedSnapshot(
      tamperedOutbox,
      SIGNED_SNAPSHOT_SECRET,
      {
        maxAttempts: OUTBOX_MAX_ATTEMPTS,
        now: () => OUTBOX_NOW_MS,
      },
    );
  } catch (error) {
    outboxTamperedThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!outboxTamperedThrew) {
    throw new Error(
      "benchmark fixture failed: tampered outbox signed snapshot was accepted",
    );
  }
  let outboxWrongSecretThrew = false;
  try {
    SettlementWebhookOutbox.restoreSignedSnapshot(
      JSON.parse(JSON.stringify(outboxSignedSnapshotEnvelope)),
      SIGNED_SNAPSHOT_WRONG_SECRET,
      {
        maxAttempts: OUTBOX_MAX_ATTEMPTS,
        now: () => OUTBOX_NOW_MS,
      },
    );
  } catch (error) {
    outboxWrongSecretThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!outboxWrongSecretThrew) {
    throw new Error(
      "benchmark fixture failed: outbox signed snapshot under a wrong secret was accepted",
    );
  }
  if (
    outboxSignedGood.size !== OUTBOX_LIST_PREFILL ||
    outboxSignedGood.pending().length !== OUTBOX_LIST_PENDING ||
    outboxSignedGood.deadLetter().length !==
      OUTBOX_LIST_PREFILL - OUTBOX_LIST_PENDING
  ) {
    throw new Error(
      "benchmark fixture failed: restored outbox changed after rejected signed restores",
    );
  }
}
{
  const quorumSignedGood = restoreSignedQuorumSnapshot(
    RESTORE_CONFIG,
    JSON.parse(JSON.stringify(quorumSignedSnapshotEnvelope)),
    SIGNED_SNAPSHOT_SECRET,
  );
  const tamperedQuorum = JSON.parse(
    JSON.stringify(quorumSignedSnapshotEnvelope),
  );
  tamperedQuorum.snapshot.approvals[0].signerId = "dao-9";
  let quorumTamperedThrew = false;
  try {
    restoreSignedQuorumSnapshot(
      RESTORE_CONFIG,
      tamperedQuorum,
      SIGNED_SNAPSHOT_SECRET,
    );
  } catch (error) {
    quorumTamperedThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!quorumTamperedThrew) {
    throw new Error(
      "benchmark fixture failed: tampered quorum signed snapshot was accepted",
    );
  }
  let quorumWrongSecretThrew = false;
  try {
    restoreSignedQuorumSnapshot(
      RESTORE_CONFIG,
      JSON.parse(JSON.stringify(quorumSignedSnapshotEnvelope)),
      SIGNED_SNAPSHOT_WRONG_SECRET,
    );
  } catch (error) {
    quorumWrongSecretThrew =
      error instanceof Error && error.message.includes("MAC mismatch");
  }
  if (!quorumWrongSecretThrew) {
    throw new Error(
      "benchmark fixture failed: quorum signed snapshot under a wrong secret was accepted",
    );
  }
  if (
    !quorumSignedGood.hasQuorum() ||
    quorumSignedGood.approvalCount() !== RESTORE_APPROVAL_COUNT ||
    quorumSignedGood
      .approvals()
      .some((s, i) => s !== RESTORE_EXPECTED_APPROVALS[i])
  ) {
    throw new Error(
      "benchmark fixture failed: restored quorum changed after rejected signed restores",
    );
  }
}

// Acknowledge fixture: one pair at 2 failures, built fresh on every
// timed iteration (see `checkOutboxAcknowledge` below) — the
// reported numbers include the rebuild cost, the same accounting
// the dedupe-clear row uses.
function checkOutboxAcknowledge(where: string): void {
  const fresh = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  for (let f = 0; f < 2; f++) {
    fresh.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId: "bench-outbox-ack-001",
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
  const before = fresh.pending();
  if (
    before.length !== 1 ||
    before[0]!.attempts !== 2 ||
    before[0]!.lastError !== OUTBOX_ERROR
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox acknowledge setup`,
    );
  }
  fresh.acknowledge(OUTBOX_ENDPOINT, "bench-outbox-ack-001");
  if (
    fresh.size !== 0 ||
    fresh.pending().length !== 0 ||
    fresh.deadLetter().length !== 0
  ) {
    throw new Error(
      `benchmark ${where} failed: SettlementWebhookOutbox acknowledge did not clear the pair`,
    );
  }
}
// One-time validation (outside the timed loop): acknowledging a
// dead-lettered pair clears it too, and acknowledging an untracked
// pair is a harmless no-op.
{
  const dead = new SettlementWebhookOutbox({
    maxAttempts: OUTBOX_MAX_ATTEMPTS,
    now: () => OUTBOX_NOW_MS,
  });
  for (let f = 0; f < OUTBOX_MAX_ATTEMPTS; f++) {
    dead.recordAttempt({
      endpoint: OUTBOX_ENDPOINT,
      eventId: "bench-outbox-ack-dead",
      ok: false,
      status: 500,
      error: OUTBOX_ERROR,
    });
  }
  dead.acknowledge(OUTBOX_ENDPOINT, "bench-outbox-ack-dead");
  if (
    dead.size !== 0 ||
    dead.pending().length !== 0 ||
    dead.deadLetter().length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: acknowledging a dead-lettered pair did not clear it",
    );
  }
  dead.acknowledge(OUTBOX_ENDPOINT, "bench-outbox-ack-unknown");
  if (dead.size !== 0) {
    throw new Error(
      "benchmark fixture failed: acknowledging an untracked pair is not a no-op",
    );
  }
}

// Watchdog screening fixture: one fixed mixed batch of 100 escrows,
// screened at the fixed WATCHDOG_NOW = BASE + 90 days. Composition,
// hand-counted group by group (ids are BENCH-WD-<group>-<nn>):
//   A x30  FUNDED, funded at BASE (90d ago), deadline BASE+30d (past)
//          -> expired YES, stale YES (dwell 90d > FUNDED budget 7d)
//   B x20  FUNDED, funded at BASE+80d (10d ago), deadline BASE+120d
//          (future) -> expired no, stale YES (dwell 10d > 7d)
//   C x10  FUNDED, funded at BASE+88d (2d ago), deadline BASE+120d
//          -> expired no, stale no (dwell 2d < 7d)
//   D x10  MILESTONE_SUBMITTED, funded at BASE, milestone at BASE+50d
//          (40d ago), deadline BASE+30d (past)
//          -> expired YES, stale YES (dwell 40d > MILESTONE budget 30d)
//   E x10  MILESTONE_SUBMITTED, funded at BASE, milestone at BASE+85d
//          (5d ago), deadline BASE+120d -> expired no, stale no (5d < 30d)
//   F x10  RELEASED (terminal; funded/milestone/verify/release at
//          BASE/+1d/+2d/+3d), deadline BASE+30d (past)
//          -> expired no (terminal), stale no (terminal)
//   G x10  FUNDED, funded at BASE (90d ago), NO deadline
//          -> expired no (no deadline), stale YES (dwell 90d > 7d)
// Hand-counted expectations (NOT produced by the implementation):
//   expiredEscrows -> 40 ids: all of A (30) + all of D (10), batch order
//   staleEscrows under WATCHDOG_BUDGETS -> 70 ids: A (30) + B (20) +
//     D (10) + G (10), batch order
const DAY_MS = 24 * 3600_000;
const WATCHDOG_NOW = new Date(BASE_MS + 90 * DAY_MS);
const WATCHDOG_BUDGETS: Partial<Record<EscrowState, number>> = {
  FUNDED: 7 * DAY_MS,
  MILESTONE_SUBMITTED: 30 * DAY_MS,
};
const isoAt = (ms: number): string => new Date(ms).toISOString();
function watchdogFunded(
  id: string,
  fundedMs: number,
  deadlineMs?: number,
): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: isoAt(fundedMs) });
  if (deadlineMs !== undefined) escrow.setDeadline(new Date(deadlineMs));
  return escrow;
}
function watchdogMilestone(
  id: string,
  milestoneMs: number,
  deadlineMs: number,
): Escrow {
  const escrow = watchdogFunded(id, BASE_MS);
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: isoAt(milestoneMs),
  });
  escrow.setDeadline(new Date(deadlineMs));
  return escrow;
}
function watchdogIds(group: string, count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `BENCH-WD-${group}-${String(i + 1).padStart(2, "0")}`,
  );
}
function buildWatchdogBatch(): Escrow[] {
  return [
  ...watchdogIds("A", 30).map((id) =>
    watchdogFunded(id, BASE_MS, BASE_MS + 30 * DAY_MS),
  ),
  ...watchdogIds("B", 20).map((id) =>
    watchdogFunded(id, BASE_MS + 80 * DAY_MS, BASE_MS + 120 * DAY_MS),
  ),
  ...watchdogIds("C", 10).map((id) =>
    watchdogFunded(id, BASE_MS + 88 * DAY_MS, BASE_MS + 120 * DAY_MS),
  ),
  ...watchdogIds("D", 10).map((id) =>
    watchdogMilestone(id, BASE_MS + 50 * DAY_MS, BASE_MS + 30 * DAY_MS),
  ),
  ...watchdogIds("E", 10).map((id) =>
    watchdogMilestone(id, BASE_MS + 85 * DAY_MS, BASE_MS + 120 * DAY_MS),
  ),
  ...watchdogIds("F", 10).map((id) => {
    const escrow = watchdogFunded(id, BASE_MS, BASE_MS + 30 * DAY_MS);
    escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      at: isoAt(BASE_MS + 1 * DAY_MS),
    });
    escrow.dispatch("VERIFY_PASS", undefined, undefined, {
      at: isoAt(BASE_MS + 2 * DAY_MS),
    });
    escrow.dispatch("RELEASE", undefined, undefined, {
      at: isoAt(BASE_MS + 3 * DAY_MS),
    });
    return escrow;
  }),
  ...watchdogIds("G", 10).map((id) => watchdogFunded(id, BASE_MS)),
  ];
}
const watchdogBatch: Escrow[] = buildWatchdogBatch();
if (watchdogBatch.length !== 100) {
  throw new Error("benchmark fixture failed: watchdog batch size");
}
const WATCHDOG_EXPIRED_IDS: string[] = [
  ...watchdogIds("A", 30),
  ...watchdogIds("D", 10),
];
const WATCHDOG_STALE_IDS: string[] = [
  ...watchdogIds("A", 30),
  ...watchdogIds("B", 20),
  ...watchdogIds("D", 10),
  ...watchdogIds("G", 10),
];
function checkWatchdogIds(
  found: Escrow[],
  expected: string[],
  label: string,
): void {
  if (
    found.length !== expected.length ||
    found.some((e, i) => e.id !== expected[i])
  ) {
    throw new Error(`benchmark watchdog check failed: ${label}`);
  }
}
checkWatchdogIds(
  expiredEscrows(watchdogBatch, WATCHDOG_NOW),
  WATCHDOG_EXPIRED_IDS,
  "expiredEscrows",
);
checkWatchdogIds(
  staleEscrows(watchdogBatch, WATCHDOG_BUDGETS, WATCHDOG_NOW),
  WATCHDOG_STALE_IDS,
  "staleEscrows",
);

// Stuck-screening fixture (backlog #1442): one fixed mixed batch of
// 40 escrows, screened by `stuckEscrows` at the same fixed
// WATCHDOG_NOW = BASE + 90 days. Reuses the watchdog helper shapes
// above; composition, hand-counted group by group (ids are
// BENCH-STK-<group>-<nn>):
//   A x15  FUNDED, funded at BASE (90d ago), deadline BASE+30d (past)
//          -> expired YES, expirable (EXPIRE edge from FUNDED)
//   B x10  MILESTONE_SUBMITTED, funded at BASE, milestone at BASE+50d
//          (40d ago), deadline BASE+30d (past)
//          -> expired YES, expirable (EXPIRE edge from
//          MILESTONE_SUBMITTED)
//   C x10  DISPUTED, funded at BASE, dispute at BASE+50d (40d ago),
//          deadline BASE+30d (past)
//          -> expired YES, STUCK (no EXPIRE edge from DISPUTED:
//          expiry must not let a party walk out of an open
//          arbitration unilaterally, backlog #1422)
//   D x5   FUNDED, funded at BASE+88d (2d ago), deadline BASE+120d
//          -> expired no (not yet overdue), control group
// Hand-counted expectations (NOT produced by the implementation):
//   stuckEscrows -> 10 ids: all of C (10), batch order
//   expiredEscrows -> 35 ids: all of A (15) + all of B (10) + all of
//     C (10), batch order — so stuck (10) + expirable-overdue (25)
//     partition the expired selection with no overlap and no gap.
function watchdogDisputed(
  id: string,
  disputeMs: number,
  deadlineMs: number,
): Escrow {
  const escrow = watchdogFunded(id, BASE_MS);
  escrow.dispatch("DISPUTE", "buyer unhappy", undefined, {
    at: isoAt(disputeMs),
  });
  escrow.setDeadline(new Date(deadlineMs));
  return escrow;
}
function stuckIds(group: string, count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `BENCH-STK-${group}-${String(i + 1).padStart(2, "0")}`,
  );
}
function buildStuckBatch(): Escrow[] {
  return [
    ...stuckIds("A", 15).map((id) =>
      watchdogFunded(id, BASE_MS, BASE_MS + 30 * DAY_MS),
    ),
    ...stuckIds("B", 10).map((id) =>
      watchdogMilestone(id, BASE_MS + 50 * DAY_MS, BASE_MS + 30 * DAY_MS),
    ),
    ...stuckIds("C", 10).map((id) =>
      watchdogDisputed(id, BASE_MS + 50 * DAY_MS, BASE_MS + 30 * DAY_MS),
    ),
    ...stuckIds("D", 5).map((id) =>
      watchdogFunded(id, BASE_MS + 88 * DAY_MS, BASE_MS + 120 * DAY_MS),
    ),
  ];
}
const stuckBatch: Escrow[] = buildStuckBatch();
if (stuckBatch.length !== 40) {
  throw new Error("benchmark fixture failed: stuck batch size");
}
const STUCK_IDS: string[] = [...stuckIds("C", 10)];
const STUCK_EXPIRED_IDS: string[] = [
  ...stuckIds("A", 15),
  ...stuckIds("B", 10),
  ...stuckIds("C", 10),
];
// One-time stuck-screening validation (backlog #1442, outside the
// timed loop): the selected set is exactly the DISPUTED group, the
// not-overdue group is absent, input order is preserved, the batch
// is untouched by the pure selector, and stuck + expirable-overdue
// partition the expired selection with no overlap and no gap.
checkWatchdogIds(
  stuckEscrows(stuckBatch, WATCHDOG_NOW),
  STUCK_IDS,
  "stuckEscrows",
);
checkWatchdogIds(
  expiredEscrows(stuckBatch, WATCHDOG_NOW),
  STUCK_EXPIRED_IDS,
  "expiredEscrows (stuck batch)",
);
{
  const before = stuckBatch.map(
    (e) => `${e.state}:${e.history.length}`,
  );
  stuckEscrows(stuckBatch, WATCHDOG_NOW);
  const after = stuckBatch.map((e) => `${e.state}:${e.history.length}`);
  if (before.join("|") !== after.join("|")) {
    throw new Error("benchmark watchdog check failed: stuckEscrows purity");
  }
  // Partition arithmetic on the hand-counted lists: 35 expired minus
  // 10 stuck leaves 25 expirable-overdue, and the union is exactly
  // the 35 expired ids — no overlap, no gap.
  const stuck = new Set(STUCK_IDS);
  const expirable = STUCK_EXPIRED_IDS.filter((id) => !stuck.has(id));
  if (
    expirable.length !== 25 ||
    new Set([...STUCK_IDS, ...expirable]).size !== 35
  ) {
    throw new Error(
      "benchmark watchdog check failed: stuckEscrows partition",
    );
  }
}

// Batch filter fixture: one fixed mixed batch of 60 escrows, screened
// by escrowsByState / escrowsByActor / escrowsByEvent (the #843 / #927
// helpers, previously unit-tested only, no throughput baseline).
// Composition, hand-counted group by group (ids are
// BENCH-FLT-<group>-<nn>):
//   A x12  FUNDED, FUND by alice + one FUND top-up by bob (2 entries)
//   B x10  FUNDED, FUND by bob only (1 entry)
//   C x8   MILESTONE_SUBMITTED, FUND by carol + SUBMIT_MILESTONE by alice
//   D x8   VERIFIED, FUND by bob + SUBMIT_MILESTONE by alice +
//          VERIFY_PASS by carol
//   E x6   RELEASED, FUND by alice + SUBMIT_MILESTONE by bob +
//          VERIFY_PASS by carol + RELEASE by alice (alice twice),
//          the RELEASE entry carrying the shared settlementRef
//          FILTER_SETTLEMENT_REF (one payout batch, one bank
//          transfer settling six escrows)
//   F x6   DISPUTED, FUND by bob + DISPUTE by carol
//   G x5   CREATED, no history at all
//   H x5   EXPIRED, FUND by alice + EXPIRE with no actor
// Hand-counted expectations (NOT produced by the implementation):
//   escrowsByState(batch, "FUNDED") -> 22 ids: all of A (12) + all of
//     B (10), batch order
//   escrowsByActor(batch, "alice") -> 39 ids: A (12) + C (8) + D (8) +
//     E (6) + H (5), batch order (B/F touch only bob/carol, G has no
//     history; E matches once despite two alice entries)
//   escrowsByEvent(batch, "DISPUTE") -> 6 ids: all of F (6), batch
//     order (only F ever carries a DISPUTE entry; the terminal E
//     escrows were released, never disputed)
//   escrowsByEvent(batch, "FUND") -> 55 ids: A (12) + B (10) + C (8)
//     + D (8) + E (6) + F (6) + H (5), batch order (G has no history;
//     A matches once despite its two FUND entries, the top-up)
//   escrowsByEvent(batch, "EXPIRE") -> 5 ids: all of H (5), batch
//     order (the actor-less EXPIRE entry still counts: the event
//     lens reads entries, not actors)
//   escrowsBySettlementRef(batch, FILTER_SETTLEMENT_REF) -> 6 ids:
//     all of E (6), batch order (only E ever carries a RELEASE
//     entry, and every E RELEASE carries the shared ref; a
//     RELEASED escrow without a ref would never match)
const FILTER_SETTLEMENT_REF = "BENCH-SETTLEMENT-REF";
let filterClock = 0;
const filterAt = (): string => isoAt(BASE_MS + filterClock++ * 1000);
function filterFunded(
  id: string,
  actor: string,
  topUpActor?: string,
): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { actor, at: filterAt() });
  if (topUpActor !== undefined) {
    escrow.dispatch("FUND", undefined, 100, {
      actor: topUpActor,
      at: filterAt(),
    });
  }
  return escrow;
}
function filterIds(group: string, count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `BENCH-FLT-${group}-${String(i + 1).padStart(2, "0")}`,
  );
}
function buildFilterBatch(): Escrow[] {
  return [
    ...filterIds("A", 12).map((id) => filterFunded(id, "alice", "bob")),
    ...filterIds("B", 10).map((id) => filterFunded(id, "bob")),
    ...filterIds("C", 8).map((id) => {
      const escrow = filterFunded(id, "carol");
      escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
        actor: "alice",
        at: filterAt(),
      });
      return escrow;
    }),
    ...filterIds("D", 8).map((id) => {
      const escrow = filterFunded(id, "bob");
      escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
        actor: "alice",
        at: filterAt(),
      });
      escrow.dispatch("VERIFY_PASS", undefined, undefined, {
        actor: "carol",
        at: filterAt(),
      });
      return escrow;
    }),
    ...filterIds("E", 6).map((id) => {
      const escrow = filterFunded(id, "alice");
      escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
        actor: "bob",
        at: filterAt(),
      });
      escrow.dispatch("VERIFY_PASS", undefined, undefined, {
        actor: "carol",
        at: filterAt(),
      });
      escrow.dispatch("RELEASE", undefined, undefined, {
        actor: "alice",
        at: filterAt(),
        settlementRef: FILTER_SETTLEMENT_REF,
      });
      return escrow;
    }),
    ...filterIds("F", 6).map((id) => {
      const escrow = filterFunded(id, "bob");
      escrow.dispatch("DISPUTE", undefined, undefined, {
        actor: "carol",
        at: filterAt(),
      });
      return escrow;
    }),
    ...filterIds("G", 5).map((id) => new Escrow(id)),
    ...filterIds("H", 5).map((id) => {
      const escrow = filterFunded(id, "alice");
      escrow.dispatch("EXPIRE", undefined, undefined, { at: filterAt() });
      return escrow;
    }),
  ];
}
const filterBatch: Escrow[] = buildFilterBatch();
if (filterBatch.length !== 60) {
  throw new Error("benchmark fixture failed: filter batch size");
}
const FILTER_FUNDED_IDS: string[] = [
  ...filterIds("A", 12),
  ...filterIds("B", 10),
];
const FILTER_ALICE_IDS: string[] = [
  ...filterIds("A", 12),
  ...filterIds("C", 8),
  ...filterIds("D", 8),
  ...filterIds("E", 6),
  ...filterIds("H", 5),
];
const FILTER_DISPUTE_IDS: string[] = [...filterIds("F", 6)];
const FILTER_FUND_IDS: string[] = [
  ...filterIds("A", 12),
  ...filterIds("B", 10),
  ...filterIds("C", 8),
  ...filterIds("D", 8),
  ...filterIds("E", 6),
  ...filterIds("F", 6),
  ...filterIds("H", 5),
];
const FILTER_EXPIRE_IDS: string[] = [...filterIds("H", 5)];
const FILTER_SETTLEMENT_REF_IDS: string[] = [...filterIds("E", 6)];
function checkFilterIds(
  found: Escrow[],
  expected: string[],
  label: string,
): void {
  if (
    found.length !== expected.length ||
    found.some((e, i) => e.id !== expected[i])
  ) {
    throw new Error(`benchmark filter check failed: ${label}`);
  }
}
function checkFilterThrows(
  fn: () => unknown,
  pattern: RegExp,
  label: string,
): void {
  try {
    fn();
  } catch (e) {
    if (e instanceof Error && pattern.test(e.message)) return;
    throw new Error(`benchmark filter check failed: ${label} wrong error`);
  }
  throw new Error(`benchmark filter check failed: ${label} did not throw`);
}
checkFilterIds(
  escrowsByState(filterBatch, "FUNDED"),
  FILTER_FUNDED_IDS,
  "escrowsByState",
);
checkFilterIds(
  escrowsByActor(filterBatch, "alice"),
  FILTER_ALICE_IDS,
  "escrowsByActor",
);
checkFilterIds(
  escrowsByEvent(filterBatch, "DISPUTE"),
  FILTER_DISPUTE_IDS,
  "escrowsByEvent DISPUTE",
);
checkFilterIds(
  escrowsByEvent(filterBatch, "FUND"),
  FILTER_FUND_IDS,
  "escrowsByEvent FUND",
);
checkFilterIds(
  escrowsByEvent(filterBatch, "EXPIRE"),
  FILTER_EXPIRE_IDS,
  "escrowsByEvent EXPIRE",
);
checkFilterIds(
  escrowsBySettlementRef(filterBatch, FILTER_SETTLEMENT_REF),
  FILTER_SETTLEMENT_REF_IDS,
  "escrowsBySettlementRef",
);
checkFilterIds(
  escrowsBySettlementRef(filterBatch, "BENCH-NO-SUCH-REF"),
  [],
  "escrowsBySettlementRef missing ref",
);
checkFilterIds(
  escrowsBySettlementRef(filterBatch, "bench-settlement-ref"),
  [],
  "escrowsBySettlementRef case-sensitive",
);
checkFilterThrows(
  () => escrowsBySettlementRef(filterBatch, ""),
  /invalid escrowsBySettlementRef: settlementRef must be a non-empty string, got ""/,
  "escrowsBySettlementRef empty ref",
);
checkFilterThrows(
  () => escrowsByState(filterBatch, "FUNDEDD" as never),
  /invalid escrowsByState: unknown state "FUNDEDD"/,
  "escrowsByState unknown state",
);
checkFilterThrows(
  () => escrowsByActor(filterBatch, ""),
  /invalid escrowsByActor: actor must be a non-empty string, got ""/,
  "escrowsByActor empty actor",
);
checkFilterThrows(
  () => escrowsByActor(filterBatch, 42 as never),
  /invalid escrowsByActor: actor must be a non-empty string, got 42/,
  "escrowsByActor non-string actor",
);
checkFilterThrows(
  () => escrowsByEvent(filterBatch, "DISPUT" as never),
  /invalid escrowsByEvent: unknown event "DISPUT"/,
  "escrowsByEvent unknown event",
);
checkFilterThrows(
  () => escrowsByEvent(filterBatch, "DISPUTED" as never),
  /invalid escrowsByEvent: unknown event "DISPUTED"/,
  "escrowsByEvent state name is not an event",
);

// Combined-filter expectation over the same 60-escrow batch (#991
// helper, previously unit-tested only): { state: "DISPUTED", actor:
// "carol", event: "DISPUTE" } selects exactly the DISPUTED group —
// F funded by bob and disputed by carol, and no other group is
// DISPUTED, so no other escrow can match all three axes. Hand-counted
// (NOT produced by the implementation): 6 ids, batch order.
const FILTER_COMBINED_IDS: string[] = [...filterIds("F", 6)];
checkFilterIds(
  escrowsByFilters(filterBatch, {
    state: "DISPUTED",
    actor: "carol",
    event: "DISPUTE",
  }),
  FILTER_COMBINED_IDS,
  "escrowsByFilters",
);
// The backlog's literal combo, pinned to its honest answer: a DISPUTE
// always moves an escrow out of FUNDED (see `escrowsByFilters`' own
// JSDoc and the #1003 demo segment), so "FUNDED and ever disputed"
// is empty by construction — the filter reports that empty slice, it
// does not invent one. Any actor gives the same [] here; bob is the
// F group's funder, so this is the sharpest form of the question.
checkFilterIds(
  escrowsByFilters(filterBatch, {
    state: "FUNDED",
    actor: "bob",
    event: "DISPUTE",
  }),
  [],
  "escrowsByFilters FUNDED+DISPUTE is empty by construction",
);

// Settlement-aging fixture: one fixed mixed batch of 10 escrows,
// bucketed by `settlementAging` at the fixed AGING_NOW =
// 2026-03-09T09:00:00.000Z — the same `now` the #1003 demo segment
// pins, so the bench ages agree with the demo's printed ages.
// Composition, hand-counted (ids are BENCH-AGE-<nn>; every FUND is
// by alice for 1000, at 09:00:00.000Z sharp so whole-day ages are
// exact, no floor ambiguity; 2026 is not a leap year, so Feb has
// 28 days: Feb 25 -> Mar 9 is 3 + 9 = 12 days, Feb 8 -> Mar 9 is
// 20 + 9 = 29 days, Feb 7 -> Mar 9 is 21 + 9 = 30 days, Feb 1 ->
// Mar 9 is 27 + 9 = 36 days):
//   01  FUND 2026-03-08 (1 day)   -> under7Days
//   02  FUND 2026-03-05 (4 days)  -> under7Days
//   03  FUND 2026-03-03 (6 days, just inside) -> under7Days
//   04  FUND 2026-03-02 (7 days, pinned endpoint) -> days7To30
//   05  FUND 2026-02-25 (12 days) -> days7To30
//   06  FUND 2026-02-08 (29 days, just inside) -> days7To30
//   07  FUND 2026-02-07 (30 days, pinned endpoint) -> over30Days
//   08  FUND 2026-02-01 (36 days) -> over30Days
//   09  CREATED, never funded -> unknown
//   10  CREATED, never funded -> unknown
// Hand-counted expectations (NOT produced by the implementation):
//   under7Days: 01 (1), 02 (4), 03 (6) — 3 entries
//   days7To30: 04 (7), 05 (12), 06 (29) — 3 entries
//   over30Days: 07 (30), 08 (36) — 2 entries
//   unknown: 09, 10 — 2 entries
const AGING_NOW = new Date("2026-03-09T09:00:00.000Z");
function agingFunded(id: string, fundedAt: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { actor: "alice", at: fundedAt });
  return escrow;
}
function agingIds(count: number): string[] {
  return Array.from(
    { length: count },
    (_, i) => `BENCH-AGE-${String(i + 1).padStart(2, "0")}`,
  );
}
const agingBatch: Escrow[] = [
  agingFunded("BENCH-AGE-01", "2026-03-08T09:00:00.000Z"),
  agingFunded("BENCH-AGE-02", "2026-03-05T09:00:00.000Z"),
  agingFunded("BENCH-AGE-03", "2026-03-03T09:00:00.000Z"),
  agingFunded("BENCH-AGE-04", "2026-03-02T09:00:00.000Z"),
  agingFunded("BENCH-AGE-05", "2026-02-25T09:00:00.000Z"),
  agingFunded("BENCH-AGE-06", "2026-02-08T09:00:00.000Z"),
  agingFunded("BENCH-AGE-07", "2026-02-07T09:00:00.000Z"),
  agingFunded("BENCH-AGE-08", "2026-02-01T09:00:00.000Z"),
  new Escrow("BENCH-AGE-09"),
  new Escrow("BENCH-AGE-10"),
];
if (agingBatch.length !== 10) {
  throw new Error("benchmark fixture failed: aging batch size");
}
const AGING_EXPECTED: SettlementAgingResult = {
  under7Days: [
    { id: "BENCH-AGE-01", ageDays: 1 },
    { id: "BENCH-AGE-02", ageDays: 4 },
    { id: "BENCH-AGE-03", ageDays: 6 },
  ],
  days7To30: [
    { id: "BENCH-AGE-04", ageDays: 7 },
    { id: "BENCH-AGE-05", ageDays: 12 },
    { id: "BENCH-AGE-06", ageDays: 29 },
  ],
  over30Days: [
    { id: "BENCH-AGE-07", ageDays: 30 },
    { id: "BENCH-AGE-08", ageDays: 36 },
  ],
  unknown: [{ id: "BENCH-AGE-09" }, { id: "BENCH-AGE-10" }],
};
function checkAgingResult(
  found: SettlementAgingResult,
  expected: SettlementAgingResult,
  label: string,
): void {
  for (const bucket of ["under7Days", "days7To30", "over30Days"] as const) {
    const f = found[bucket];
    const e = expected[bucket];
    if (
      f.length !== e.length ||
      f.some((entry, i) => entry.id !== e[i]!.id || entry.ageDays !== e[i]!.ageDays)
    ) {
      throw new Error(`benchmark aging check failed: ${label} ${bucket}`);
    }
  }
  if (
    found.unknown.length !== expected.unknown.length ||
    found.unknown.some((entry, i) => entry.id !== expected.unknown[i]!.id)
  ) {
    throw new Error(`benchmark aging check failed: ${label} unknown`);
  }
}
checkAgingResult(
  settlementAging(agingBatch, AGING_NOW),
  AGING_EXPECTED,
  "settlementAging",
);

// Unreconciled-settlements fixture: one fixed mixed batch of 10
// escrows, screened by `unreconciledSettlements` (the #1116 helper,
// previously unit-tested only): the finance-ops "which releases
// still need chasing" screen — the RELEASED escrows whose RELEASE
// entry carries no `settlementRef` — had no throughput baseline.
// Composition, hand-counted (ids are BENCH-UNREC-<nn>; every FUND
// is 1000, at the fixed 2026-03-01T00:00:00.000Z instant; RELEASE
// at 03:00:00.000Z; arbitration releases/refunds through a fresh
// 5-of-9 quorum with the ARBITRATE entry pinned at 03:00:00.000Z):
//   01  RELEASED, settlementRef "wire-001" -> reconciled
//   02  RELEASED, no ref -> UNRECONCILED
//   03  RELEASED, settlementRef "wire-002" -> reconciled
//   04  arbitration-released (no RELEASE entry) -> UNRECONCILED
//   05  RELEASED, no ref -> UNRECONCILED
//   06  arbitration-refunded -> REFUNDED, never appears
//   07  EXPIRED -> never appears
//   08  FUNDED, in progress -> never appears
//   09  VERIFIED, in progress -> never appears
//   10  DISPUTED, in progress -> never appears
// Hand-counted expectation (NOT produced by the implementation):
//   ["BENCH-UNREC-02", "BENCH-UNREC-04", "BENCH-UNREC-05"], input order.
const UNREC_AT = [
  "2026-03-01T00:00:00.000Z",
  "2026-03-01T01:00:00.000Z",
  "2026-03-01T02:00:00.000Z",
  "2026-03-01T03:00:00.000Z",
];
function unrecReleased(id: string, settlementRef?: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: UNREC_AT[0]! });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: UNREC_AT[1]!,
  });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: UNREC_AT[2]! });
  escrow.dispatch("RELEASE", undefined, undefined, {
    at: UNREC_AT[3]!,
    ...(settlementRef !== undefined ? { settlementRef } : {}),
  });
  return escrow;
}
function unrecDisputed(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: UNREC_AT[0]! });
  escrow.dispatch("DISPUTE", undefined, undefined, { at: UNREC_AT[1]! });
  return escrow;
}
function unrecQuorum(): Quorum {
  const quorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < QUORUM_THRESHOLD; i++) {
    quorum.approve(QUORUM_SIGNERS[i]!);
  }
  return quorum;
}
/** DISPUTED escrow released by arbitration (no RELEASE entry). */
function unrecArbitrationReleased(id: string): Escrow {
  const escrow = unrecDisputed(id);
  dispatchArbitration(escrow, unrecQuorum(), "release", undefined, {
    at: UNREC_AT[3]!,
  });
  return escrow;
}
/** DISPUTED escrow refunded by arbitration. */
function unrecArbitrationRefunded(id: string): Escrow {
  const escrow = unrecDisputed(id);
  dispatchArbitration(escrow, unrecQuorum(), "refund", undefined, {
    at: UNREC_AT[3]!,
  });
  return escrow;
}
function unrecExpired(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: UNREC_AT[0]! });
  escrow.dispatch("EXPIRE", undefined, undefined, { at: UNREC_AT[1]! });
  return escrow;
}
function unrecFunded(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: UNREC_AT[0]! });
  return escrow;
}
function unrecVerified(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: UNREC_AT[0]! });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: UNREC_AT[1]!,
  });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: UNREC_AT[2]! });
  return escrow;
}
const unrecBatch: Escrow[] = [
  unrecReleased("BENCH-UNREC-01", "wire-001"),
  unrecReleased("BENCH-UNREC-02"),
  unrecReleased("BENCH-UNREC-03", "wire-002"),
  unrecArbitrationReleased("BENCH-UNREC-04"),
  unrecReleased("BENCH-UNREC-05"),
  unrecArbitrationRefunded("BENCH-UNREC-06"),
  unrecExpired("BENCH-UNREC-07"),
  unrecFunded("BENCH-UNREC-08"),
  unrecVerified("BENCH-UNREC-09"),
  unrecDisputed("BENCH-UNREC-10"),
];
if (unrecBatch.length !== 10) {
  throw new Error("benchmark fixture failed: unreconciled batch size");
}
const UNREC_EXPECTED_IDS: string[] = [
  "BENCH-UNREC-02",
  "BENCH-UNREC-04",
  "BENCH-UNREC-05",
];
checkFilterIds(
  unreconciledSettlements(unrecBatch),
  UNREC_EXPECTED_IDS,
  "unreconciledSettlements",
);
// The empty batch reports nothing to chase, pinned once outside
// the timed loop.
checkFilterIds(
  unreconciledSettlements([]),
  [],
  "unreconciledSettlements empty batch",
);

// stateAt fixture: one fixed 64-entry hash-chained history, built
// by driving a real escrow — the #1134 time-travel read is a linear
// scan, so its cost is history-length sensitive and the bench needs
// a realistic log size. Composition, hand-counted (id
// BENCH-STATEAT-001; every dispatch at BASE + i seconds, i = 0..63):
//   seq 1      FUND 10630 (the golden deposit) -> FUNDED
//   seq 2..61  sixty FUND top-ups of 1 -> FUNDED throughout
//   seq 62     SUBMIT_MILESTONE -> MILESTONE_SUBMITTED
//   seq 63     VERIFY_PASS -> VERIFIED
//   seq 64     RELEASE -> RELEASED (terminal)
// Hand-pinned expectations (NOT produced by the implementation):
//   - mid query at BASE + 31.5s (between the seq-32 and seq-33 FUND
//     entries) -> FUNDED;
//   - a query before the first entry (BASE - 1s) -> CREATED;
//   - a query exactly on the first entry (BASE) -> FUNDED: the
//     boundary is inclusive;
//   - a query exactly on the last entry (BASE + 63s) -> RELEASED;
//   - a query after the last entry (BASE + 64s) -> RELEASED.
// `stateAt` is a pure read, so the same escrow is re-queried on
// every iteration; the fixture asserts the escrow's state and
// history are untouched by the query.
const STATE_AT_ESCROW_ID = "BENCH-STATEAT-001";
const STATE_AT_TOP_UP_COUNT = 60;
const STATE_AT_TOP_UP_AMOUNT = 1;
const STATE_AT_MID_MS = BASE_MS + 31_500;
const STATE_AT_MID = new Date(STATE_AT_MID_MS);
const stateAtEscrow: Escrow = ((): Escrow => {
  const escrow = new Escrow(STATE_AT_ESCROW_ID);
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  for (let i = 1; i <= STATE_AT_TOP_UP_COUNT; i++) {
    escrow.dispatch("FUND", undefined, STATE_AT_TOP_UP_AMOUNT, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  }
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 61_000).toISOString(),
  });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 62_000).toISOString(),
  });
  escrow.dispatch("RELEASE", undefined, undefined, {
    at: new Date(BASE_MS + 63_000).toISOString(),
  });
  if (escrow.state !== "RELEASED" || escrow.history.length !== 64) {
    throw new Error("benchmark fixture failed: stateAt history shape");
  }
  if (!verifyHistoryChain(escrow.history)) {
    throw new Error("benchmark fixture failed: stateAt history chain");
  }
  return escrow;
})();
function checkStateAt(
  actual: EscrowState,
  expected: EscrowState,
  label: string,
): void {
  if (actual !== expected) {
    throw new Error(
      `benchmark self-check failed: stateAt ${label}: expected ${expected}, got ${actual}`,
    );
  }
}
checkStateAt(
  stateAtEscrow.stateAt(STATE_AT_MID),
  "FUNDED",
  "mid-history query",
);
checkStateAt(
  stateAtEscrow.stateAt(new Date(BASE_MS - 1000)),
  "CREATED",
  "before first entry",
);
checkStateAt(
  stateAtEscrow.stateAt(new Date(BASE_MS)),
  "FUNDED",
  "on first entry (inclusive)",
);
checkStateAt(
  stateAtEscrow.stateAt(new Date(BASE_MS + 63_000)),
  "RELEASED",
  "on last entry (inclusive)",
);
checkStateAt(
  stateAtEscrow.stateAt(new Date(BASE_MS + 64_000)),
  "RELEASED",
  "after last entry",
);

// stateAtFromHistory fixture (backlog #1164): the same fixed 64-entry
// hash-chained history the #1151 `stateAt` row measures, as detached
// plain copies — exactly what a persisted audit log looks like. The
// module-level `stateAtFromHistory` query re-validates the whole log
// (`parseEscrowHistory` hash-chain check) on every call, unlike the
// instance read which scans the already-trusted in-memory history,
// so the two rows over the same log isolate the validation cost of
// the bare-log path. Hand-pinned expectations are the same five
// moments the #1151 fixture pins (NOT produced by the implementation):
//   - mid query at BASE + 31.5s (between the seq-32 and seq-33 FUND
//     entries) -> FUNDED;
//   - a query before the first entry (BASE - 1s) -> CREATED;
//   - a query exactly on the first entry (BASE) -> FUNDED: the
//     boundary is inclusive;
//   - a query exactly on the last entry (BASE + 63s) -> RELEASED;
//   - a query after the last entry (BASE + 64s) -> RELEASED.
// The query is a pure read, so the same log is re-queried on every
// iteration; the fixture asserts the log is untouched by the query.
const stateAtFromHistoryFixture: EscrowHistoryEntry[] =
  stateAtEscrow.history.map((e) => ({ ...e }));
if (
  stateAtFromHistoryFixture.length !== 64 ||
  !verifyHistoryChain(stateAtFromHistoryFixture)
) {
  throw new Error(
    "benchmark fixture failed: stateAtFromHistory history shape",
  );
}
function checkStateAtFromHistory(
  actual: EscrowState,
  expected: EscrowState,
  label: string,
): void {
  if (actual !== expected) {
    throw new Error(
      `benchmark self-check failed: stateAtFromHistory ${label}: expected ${expected}, got ${actual}`,
    );
  }
}
checkStateAtFromHistory(
  stateAtFromHistory(stateAtFromHistoryFixture, STATE_AT_MID),
  "FUNDED",
  "mid-history query",
);
checkStateAtFromHistory(
  stateAtFromHistory(
    stateAtFromHistoryFixture,
    new Date(BASE_MS - 1000),
  ),
  "CREATED",
  "before first entry",
);
checkStateAtFromHistory(
  stateAtFromHistory(stateAtFromHistoryFixture, new Date(BASE_MS)),
  "FUNDED",
  "on first entry (inclusive)",
);
checkStateAtFromHistory(
  stateAtFromHistory(
    stateAtFromHistoryFixture,
    new Date(BASE_MS + 63_000),
  ),
  "RELEASED",
  "on last entry (inclusive)",
);
checkStateAtFromHistory(
  stateAtFromHistory(
    stateAtFromHistoryFixture,
    new Date(BASE_MS + 64_000),
  ),
  "RELEASED",
  "after last entry",
);
// Tamper rejection (outside the timed loop): the note-tampered copy
// must be rejected with the hash-chain error — and the intact fixture
// must still answer afterwards, proving the tamper copy was detached
// and that the timed path really re-validates the chain (a bench that
// skipped validation would answer the tampered log instead of
// throwing).
const stateAtFromHistoryTampered: EscrowHistoryEntry[] =
  stateAtFromHistoryFixture.map((e) => ({ ...e }));
stateAtFromHistoryTampered[31] = {
  ...stateAtFromHistoryTampered[31]!,
  note: "mallory",
};
let stateAtFromHistoryTamperRejected = false;
try {
  stateAtFromHistory(stateAtFromHistoryTampered, STATE_AT_MID);
} catch (err) {
  stateAtFromHistoryTamperRejected =
    err instanceof Error &&
    err.message.includes("history hash chain is broken");
}
if (!stateAtFromHistoryTamperRejected) {
  throw new Error(
    "benchmark fixture failed: stateAtFromHistory accepted a tampered history",
  );
}
checkStateAtFromHistory(
  stateAtFromHistory(stateAtFromHistoryFixture, STATE_AT_MID),
  "FUNDED",
  "mid-history query after tamper check",
);

// ---------------------------------------------------------------------
// history getter (defensive copy, 64 entries): `get history()` returns
// a frozen array of frozen entry copies on every call — the O(n) copy
// + per-entry Object.freeze the audit-immutability guarantee costs on
// every read. The fixture is the same fixed 64-entry hash-chained
// history the #1151 `stateAt` row measures (BENCH-STATEAT-001:
// FUND of the golden 10,630 at BASE, 60 top-ups of 1, then
// SUBMIT_MILESTONE / VERIFY_PASS / RELEASE, ending RELEASED) —
// reusing that escrow keeps the two rows on one log instead of
// building a second 64-entry escrow, and matches the dataquest
// precedent (#539, "history getter (defensive copy, 64 entries)")
// at the same 64-entry scale. The frozen shape, frozen entries,
// exact content, and reference independence of consecutive
// snapshots are pinned by the checks below.
const HISTORY_GETTER_ENTRY_COUNT = 64;
const historyGetterEscrow = stateAtEscrow;
// Content baseline frozen at fixture build: every timed iteration
// compares its fresh snapshot against this JSON. Reference
// independence is checked across consecutive timed calls (the
// previous snapshot's first entry must never be the same object
// as this call's), so a getter that returned shared entry
// references would fail here even though the content matched.
const HISTORY_GETTER_JSON = JSON.stringify(historyGetterEscrow.history);
let historyGetterPreviousSnapshot: readonly EscrowHistoryEntry[] | null =
  null;
function checkHistoryGetter(where: string): void {
  const snapshot = historyGetterEscrow.history;
  if (snapshot.length !== HISTORY_GETTER_ENTRY_COUNT) {
    throw new Error(
      `benchmark self-check failed: ${where}: history length ${snapshot.length}, expected ${HISTORY_GETTER_ENTRY_COUNT}`,
    );
  }
  const first = snapshot[0];
  const last = snapshot[snapshot.length - 1];
  if (
    first === undefined ||
    last === undefined ||
    first.seq !== 1 ||
    last.seq !== HISTORY_GETTER_ENTRY_COUNT
  ) {
    throw new Error(
      `benchmark self-check failed: ${where}: seq range ${first?.seq}..${last?.seq}, expected 1..${HISTORY_GETTER_ENTRY_COUNT}`,
    );
  }
  if (!Object.isFrozen(snapshot)) {
    throw new Error(
      `benchmark self-check failed: ${where}: snapshot array not frozen`,
    );
  }
  for (const entry of snapshot) {
    if (!Object.isFrozen(entry)) {
      throw new Error(
        `benchmark self-check failed: ${where}: entry seq ${entry.seq} not frozen`,
      );
    }
  }
  if (JSON.stringify(snapshot) !== HISTORY_GETTER_JSON) {
    throw new Error(
      `benchmark self-check failed: ${where}: snapshot content drift`,
    );
  }
  if (
    historyGetterPreviousSnapshot !== null &&
    snapshot[0] === historyGetterPreviousSnapshot[0]
  ) {
    throw new Error(
      `benchmark self-check failed: ${where}: consecutive snapshots share entry references`,
    );
  }
  historyGetterPreviousSnapshot = snapshot;
}
function benchHistoryGetter(): number {
  return measure(() => {
    // Shared fixture escrow per iteration: the getter never mutates,
    // so no rebuild is needed. Per-iteration self-check: exactly 64
    // frozen entries, seq 1..64, content byte-identical to the
    // fixture baseline, and consecutive calls never share entry
    // references (see the history-getter fixture above).
    checkHistoryGetter("history getter");
  }, ITERATIONS);
}
// Off-timer hardening, run once at fixture build: a push, a splice,
// and an entry-field write on the returned snapshot all throw; a
// detached copy mutated off-timer leaves the internal history
// untouched; and the escrow's own hash chain still verifies.
{
  const probe = historyGetterEscrow.history;
  const expectThrow = (fn: () => void, what: string): void => {
    let threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    if (!threw) {
      throw new Error(
        `benchmark fixture failed: history getter ${what} must throw`,
      );
    }
  };
  expectThrow(
    () => (probe as unknown as EscrowHistoryEntry[]).push(probe[0]!),
    "push",
  );
  expectThrow(
    () => (probe as unknown as EscrowHistoryEntry[]).splice(0, 1),
    "splice",
  );
  expectThrow(
    () => ((probe[0] as { note?: string }).note = "forged"),
    "entry-field write",
  );
  const detached = historyGetterEscrow.history.map((e) => ({ ...e }));
  detached[0]!.note = "forged";
  if (
    historyGetterEscrow.history.length !== HISTORY_GETTER_ENTRY_COUNT ||
    historyGetterEscrow.history[0]?.note === "forged" ||
    historyGetterEscrow.state !== "RELEASED" ||
    !verifyHistoryChain(historyGetterEscrow.history)
  ) {
    throw new Error(
      "benchmark fixture failed: history getter probe mutated the escrow",
    );
  }
}

// Deadline-warning fixture: one fixed mixed batch of 14 escrows,
// screened by escrowsApproachingDeadline (the #840 helper, previously
// unit-tested only, no throughput baseline) over a fixed 7-day window
// from WARN_NOW = 2026-06-01T00:00:00.000Z — the same `now` the unit
// tests pin. Composition, hand-counted (ids BENCH-WARN-<nn>):
//   01 FUNDED, deadline 2026-06-03 (in window) -> HIT
//   02 FUNDED, deadline 2026-06-08T00:00:00.000Z, exactly at now + 7d
//      (inclusive upper bound) -> HIT
//   03 FUNDED, deadline 2026-06-08T00:00:00.001Z, 1 ms past the edge
//      -> miss
//   04 FUNDED, deadline 2026-06-15 (beyond the window) -> miss
//   05 FUNDED, deadline 2026-05-30 (already overdue) -> miss
//   06 FUNDED, deadline exactly now (exclusive lower bound) -> miss
//   07 FUNDED, no deadline -> miss
//   08 RELEASED, deadline 2026-06-03 in window -> miss (terminal:
//      a settled escrow needs no warning)
//   09 DISPUTED, deadline 2026-06-05 -> HIT
//   10 MILESTONE_SUBMITTED, deadline 2026-06-07 -> HIT
//   11 EXPIRED, deadline 2026-06-04 in window -> miss (terminal)
//   12 REFUNDED (quorum arbitration), deadline 2026-06-06 in window
//      -> miss (terminal)
//   13 VERIFIED, deadline 2026-06-02 -> HIT
//   14 CREATED, deadline 2026-06-04 in window -> HIT (non-terminal:
//      the helper screens state, not funding — a deadline attached
//      at construction is warnable before any deposit)
// Hand-counted expectation (NOT produced by the implementation):
//   escrowsApproachingDeadline(batch, 7 * DAY_MS, WARN_NOW) -> 6 ids:
//     01, 02, 09, 10, 13, 14, in batch order.
const WARN_NOW = new Date("2026-06-01T00:00:00.000Z");
const WARN_WINDOW_MS = 7 * DAY_MS;
let warnClock = 0;
const warnAt = (): string => isoAt(BASE_MS + warnClock++ * 1000);
function warnFunded(id: string, deadline?: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: warnAt() });
  if (deadline !== undefined) escrow.setDeadline(deadline);
  return escrow;
}
function buildWarnBatch(): Escrow[] {
  const released = warnFunded("BENCH-WARN-08", "2026-06-03T00:00:00.000Z");
  released.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: warnAt(),
  });
  released.dispatch("VERIFY_PASS", undefined, undefined, { at: warnAt() });
  released.dispatch("RELEASE", undefined, undefined, { at: warnAt() });
  const disputed = warnFunded("BENCH-WARN-09", "2026-06-05T00:00:00.000Z");
  disputed.dispatch("DISPUTE", undefined, undefined, { at: warnAt() });
  const submitted = warnFunded(
    "BENCH-WARN-10",
    "2026-06-07T00:00:00.000Z",
  );
  submitted.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: warnAt(),
  });
  const expired = warnFunded("BENCH-WARN-11", "2026-06-04T00:00:00.000Z");
  expired.dispatch("EXPIRE", undefined, undefined, { at: warnAt() });
  const refunded = warnFunded("BENCH-WARN-12", "2026-06-06T00:00:00.000Z");
  refunded.dispatch("DISPUTE", undefined, undefined, { at: warnAt() });
  dispatchArbitration(refunded, runQuorumToThreshold(), "refund");
  const verified = warnFunded("BENCH-WARN-13", "2026-06-02T00:00:00.000Z");
  verified.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: warnAt(),
  });
  verified.dispatch("VERIFY_PASS", undefined, undefined, { at: warnAt() });
  const created = new Escrow("BENCH-WARN-14");
  created.setDeadline("2026-06-04T00:00:00.000Z");
  return [
    warnFunded("BENCH-WARN-01", "2026-06-03T00:00:00.000Z"),
    warnFunded("BENCH-WARN-02", "2026-06-08T00:00:00.000Z"),
    warnFunded("BENCH-WARN-03", "2026-06-08T00:00:00.001Z"),
    warnFunded("BENCH-WARN-04", "2026-06-15T00:00:00.000Z"),
    warnFunded("BENCH-WARN-05", "2026-05-30T00:00:00.000Z"),
    warnFunded("BENCH-WARN-06", "2026-06-01T00:00:00.000Z"),
    warnFunded("BENCH-WARN-07"),
    released,
    disputed,
    submitted,
    expired,
    refunded,
    verified,
    created,
  ];
}
const warnBatch: Escrow[] = buildWarnBatch();
if (warnBatch.length !== 14) {
  throw new Error("benchmark fixture failed: deadline-warning batch size");
}
const WARN_HIT_IDS: string[] = [
  "BENCH-WARN-01",
  "BENCH-WARN-02",
  "BENCH-WARN-09",
  "BENCH-WARN-10",
  "BENCH-WARN-13",
  "BENCH-WARN-14",
];
function checkApproachingThrows(
  fn: () => unknown,
  pattern: RegExp,
  label: string,
): void {
  try {
    fn();
  } catch (e) {
    if (e instanceof Error && pattern.test(e.message)) return;
    throw new Error(
      `benchmark deadline-warning check failed: ${label} wrong error`,
    );
  }
  throw new Error(
    `benchmark deadline-warning check failed: ${label} did not throw`,
  );
}
checkWatchdogIds(
  escrowsApproachingDeadline(warnBatch, WARN_WINDOW_MS, WARN_NOW),
  WARN_HIT_IDS,
  "escrowsApproachingDeadline",
);
checkWatchdogIds(
  escrowsApproachingDeadline(warnBatch, 0, WARN_NOW),
  [],
  "escrowsApproachingDeadline zero window",
);
const WARN_TERMINAL_IDS: string[] = [
  "BENCH-WARN-08",
  "BENCH-WARN-11",
  "BENCH-WARN-12",
];
const warnTerminalOnly = warnBatch.filter((e) =>
  WARN_TERMINAL_IDS.includes(e.id),
);
if (warnTerminalOnly.length !== WARN_TERMINAL_IDS.length) {
  throw new Error(
    "benchmark fixture failed: deadline-warning terminal-only batch",
  );
}
checkWatchdogIds(
  escrowsApproachingDeadline(
    warnTerminalOnly,
    WARN_WINDOW_MS,
    WARN_NOW,
  ),
  [],
  "escrowsApproachingDeadline terminal-only batch",
);
checkApproachingThrows(
  () => escrowsApproachingDeadline(warnBatch, -1, WARN_NOW),
  /invalid escrowsApproachingDeadline: withinMs must be a non-negative finite number of milliseconds/,
  "escrowsApproachingDeadline negative window",
);
checkApproachingThrows(
  () => escrowsApproachingDeadline(warnBatch, Number.NaN, WARN_NOW),
  /invalid escrowsApproachingDeadline: withinMs must be a non-negative finite number of milliseconds/,
  "escrowsApproachingDeadline NaN window",
);
checkApproachingThrows(
  () =>
    escrowsApproachingDeadline(
      warnBatch,
      Number.POSITIVE_INFINITY,
      WARN_NOW,
    ),
  /invalid escrowsApproachingDeadline: withinMs must be a non-negative finite number of milliseconds/,
  "escrowsApproachingDeadline infinite window",
);
checkApproachingThrows(
  () => escrowsApproachingDeadline(warnBatch, "7" as never, WARN_NOW),
  /invalid escrowsApproachingDeadline: withinMs must be a non-negative finite number of milliseconds/,
  "escrowsApproachingDeadline non-number window",
);
checkApproachingThrows(
  () =>
    escrowsApproachingDeadline(
      warnBatch,
      WARN_WINDOW_MS,
      new Date(Number.NaN),
    ),
  /invalid now: expected a valid Date/,
  "escrowsApproachingDeadline invalid now",
);

// Next-deadline fixture: one fixed mixed batch of 10 escrows,
// screened by nextEscrowDeadline (the #834 helper, previously
// unit-tested only, no throughput baseline) from NEXT_NOW =
// 2026-06-01T00:00:00.000Z — the same `now` the unit tests pin.
// Composition, hand-counted (ids BENCH-NEXT-<nn>):
//   01 FUNDED, deadline 2026-06-15 (future, not earliest) -> miss
//   02 FUNDED, deadline 2026-06-03 (earliest future) -> WINNER
//   03 FUNDED, deadline 2026-06-03 (tie with 02, later in input
//      order -> loses: ties keep input order)
//   04 FUNDED, deadline 2026-06-08 (future) -> miss
//   05 FUNDED, deadline 2026-05-30 (already overdue) -> miss
//   06 FUNDED, deadline exactly now (due, not upcoming) -> miss
//   07 FUNDED, no deadline -> miss
//   08 RELEASED, deadline 2026-06-02 (earlier than the winner, but
//      terminal: a settled escrow schedules nothing) -> miss
//   09 DISPUTED, deadline 2026-06-04 (future, non-terminal) -> miss
//   10 EXPIRED, deadline 2026-06-02 (earlier than the winner, but
//      terminal) -> miss
// Hand-counted expectation (NOT produced by the implementation):
//   nextEscrowDeadline(batch, NEXT_NOW) -> { escrow: 02, deadline:
//   "2026-06-03T00:00:00.000Z" }.
const NEXT_NOW = new Date("2026-06-01T00:00:00.000Z");
const NEXT_EARLIEST = "2026-06-03T00:00:00.000Z";
const NEXT_WINNER_ID = "BENCH-NEXT-02";
let nextClock = 0;
const nextAt = (): string => isoAt(BASE_MS + nextClock++ * 1000);
function nextFunded(id: string, deadline?: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: nextAt() });
  if (deadline !== undefined) escrow.setDeadline(deadline);
  return escrow;
}
function buildNextBatch(): Escrow[] {
  const released = nextFunded("BENCH-NEXT-08", "2026-06-02T00:00:00.000Z");
  released.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: nextAt(),
  });
  released.dispatch("VERIFY_PASS", undefined, undefined, { at: nextAt() });
  released.dispatch("RELEASE", undefined, undefined, { at: nextAt() });
  const disputed = nextFunded("BENCH-NEXT-09", "2026-06-04T00:00:00.000Z");
  disputed.dispatch("DISPUTE", undefined, undefined, { at: nextAt() });
  const expired = nextFunded("BENCH-NEXT-10", "2026-06-02T00:00:00.000Z");
  expired.dispatch("EXPIRE", undefined, undefined, { at: nextAt() });
  return [
    nextFunded("BENCH-NEXT-01", "2026-06-15T00:00:00.000Z"),
    nextFunded("BENCH-NEXT-02", NEXT_EARLIEST),
    nextFunded("BENCH-NEXT-03", NEXT_EARLIEST),
    nextFunded("BENCH-NEXT-04", "2026-06-08T00:00:00.000Z"),
    nextFunded("BENCH-NEXT-05", "2026-05-30T00:00:00.000Z"),
    nextFunded("BENCH-NEXT-06", "2026-06-01T00:00:00.000Z"),
    nextFunded("BENCH-NEXT-07"),
    released,
    disputed,
    expired,
  ];
}
const nextBatch: Escrow[] = buildNextBatch();
if (nextBatch.length !== 10) {
  throw new Error("benchmark fixture failed: next-deadline batch size");
}
function checkNextEscrowDeadline(
  result: ReturnType<typeof nextEscrowDeadline>,
  label: string,
): void {
  if (
    result === undefined ||
    result.escrow.id !== NEXT_WINNER_ID ||
    result.deadline !== NEXT_EARLIEST
  ) {
    throw new Error(`benchmark next-deadline check failed: ${label}`);
  }
}
checkNextEscrowDeadline(
  nextEscrowDeadline(nextBatch, NEXT_NOW),
  "nextEscrowDeadline",
);
if (nextEscrowDeadline([], NEXT_NOW) !== undefined) {
  throw new Error(
    "benchmark next-deadline check failed: empty batch did not return undefined",
  );
}
const nextAllExcluded = nextBatch.filter((e) =>
  ["BENCH-NEXT-05", "BENCH-NEXT-07", "BENCH-NEXT-08"].includes(e.id),
);
if (nextAllExcluded.length !== 3) {
  throw new Error(
    "benchmark fixture failed: next-deadline all-excluded batch",
  );
}
if (nextEscrowDeadline(nextAllExcluded, NEXT_NOW) !== undefined) {
  throw new Error(
    "benchmark next-deadline check failed: all-excluded batch did not return undefined",
  );
}
try {
  nextEscrowDeadline(nextBatch, new Date(Number.NaN));
  throw new Error(
    "benchmark next-deadline check failed: invalid now did not throw",
  );
} catch (e) {
  if (
    e instanceof Error &&
    e.message ===
      "benchmark next-deadline check failed: invalid now did not throw"
  ) {
    throw e;
  }
  if (
    !(e instanceof Error) ||
    !/invalid now: expected a valid Date/.test(e.message)
  ) {
    throw new Error(
      "benchmark next-deadline check failed: invalid now wrong error",
    );
  }
}

// Watchdog-executor expectations, hand-counted from the fixture
// composition above and the transition table — never derived by
// calling the executors:
//   expireOverdueEscrows attempts the 40 expired ids (A x30 FUNDED +
//   D x10 MILESTONE_SUBMITTED), in batch order. EXPIRE has an edge
//   from both states, so expired = true for all 40, no entry carries
//   an error, every attempted escrow ends EXPIRED, and its history
//   grows by exactly the EXPIRE entry (A: 1 -> 2 entries, D: 2 -> 3).
//   Each successful result's own `entry` must also equal that
//   escrow's history last entry field for field (seq/event/from/to/at),
//   so a caller citing `result.entry` reports the same audit record
//   as a caller re-reading `escrow.history`.
//   actOnStaleEscrows with the action (e) => e.dispatch("EXPIRE")
//   attempts the 70 stale ids (A x30 + B x20 + D x10 + G x10), in
//   batch order. The stale states are FUNDED (A/B/G) and
//   MILESTONE_SUBMITTED (D) — both carry an EXPIRE edge, so acted =
//   true for all 70, no entry carries an error, every attempted
//   escrow ends EXPIRED, and its history grows by the EXPIRE entry
//   (A/B/G: 1 -> 2 entries, D: 2 -> 3).
// Non-attempted escrows are not checked here (they are untouched by
// construction: the checks below run on fresh batches and the
// result lists name exactly the attempted ids).
function checkExpireOverdueResults(
  results: ReturnType<typeof expireOverdueEscrows>,
  label: string,
): void {
  const expectedHistoryLengths = [
    ...Array<number>(30).fill(2),
    ...Array<number>(10).fill(3),
  ];
  if (
    results.length !== WATCHDOG_EXPIRED_IDS.length ||
    results.some(
      (r, i) =>
        r.escrow.id !== WATCHDOG_EXPIRED_IDS[i] ||
        r.expired !== true ||
        r.error !== undefined ||
        r.escrow.state !== "EXPIRED" ||
        r.escrow.history.length !== expectedHistoryLengths[i] ||
        r.escrow.history[r.escrow.history.length - 1]!.event !== "EXPIRE" ||
        r.escrow.history[r.escrow.history.length - 1]!.to !== "EXPIRED",
    )
  ) {
    throw new Error(`benchmark watchdog check failed: ${label}`);
  }
  // The result's own `entry` citation must be the audit record the
  // dispatch appended — field for field equal to the escrow history's
  // last entry (seq/event/from/to/at). Checking only the history's
  // last entry, as before, left a drifted `entry` undetected: a caller
  // citing `result.entry` instead of re-reading history would have
  // reported the wrong audit record with no bench check failing.
  if (
    results.some((r) => {
      const last = r.escrow.history[r.escrow.history.length - 1]!;
      return (
        r.entry === undefined ||
        r.entry.seq !== last.seq ||
        r.entry.event !== last.event ||
        r.entry.from !== last.from ||
        r.entry.to !== last.to ||
        r.entry.at !== last.at
      );
    })
  ) {
    throw new Error(`benchmark watchdog check failed: ${label}`);
  }
}
function checkActOnStaleResults(
  results: ReturnType<typeof actOnStaleEscrows>,
  label: string,
): void {
  const expectedHistoryLengths = [
    ...Array<number>(30).fill(2),
    ...Array<number>(20).fill(2),
    ...Array<number>(10).fill(3),
    ...Array<number>(10).fill(2),
  ];
  if (
    results.length !== WATCHDOG_STALE_IDS.length ||
    results.some(
      (r, i) =>
        r.escrow.id !== WATCHDOG_STALE_IDS[i] ||
        r.acted !== true ||
        r.error !== undefined ||
        r.escrow.state !== "EXPIRED" ||
        r.escrow.history.length !== expectedHistoryLengths[i] ||
        r.escrow.history[r.escrow.history.length - 1]!.event !== "EXPIRE" ||
        r.escrow.history[r.escrow.history.length - 1]!.to !== "EXPIRED",
    )
  ) {
    throw new Error(`benchmark watchdog check failed: ${label}`);
  }
}
// The #735 test row's bench variant (backlog #749): the same
// stale-action batch as checkActOnStaleResults, plus the subscribe
// fan-out. One notification per acted escrow, in batch order, each
// carrying the appended EXPIRE entry field for field against both
// the escrow's history tail and the executor's report entry — so a
// notification that cites the wrong audit record, or a batch that
// notifies twice / drops one, fails the timed loop itself, not just
// a one-time fixture check.
function checkActOnStaleSubscribeResults(
  results: ReturnType<typeof actOnStaleEscrows>,
  notifications: SubscribeNotification[],
  label: string,
): void {
  checkActOnStaleResults(results, label);
  if (notifications.length !== results.length) {
    throw new Error(`benchmark watchdog check failed: ${label}`);
  }
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const n = notifications[i]!;
    const last = r.escrow.history[r.escrow.history.length - 1]!;
    if (
      n.event !== "EXPIRE" ||
      n.to !== "EXPIRED" ||
      r.entry === undefined ||
      n.entry.seq !== r.entry.seq ||
      n.entry.event !== last.event ||
      n.entry.from !== last.from ||
      n.entry.to !== last.to ||
      n.entry.at !== last.at ||
      r.entry.seq !== last.seq ||
      r.entry.event !== last.event ||
      r.entry.from !== last.from ||
      r.entry.to !== last.to ||
      r.entry.at !== last.at
    ) {
      throw new Error(`benchmark watchdog check failed: ${label}`);
    }
  }
}
function runActOnStaleEscrowsSubscribe(): {
  results: ReturnType<typeof actOnStaleEscrows>;
  notifications: SubscribeNotification[];
} {
  const batch = buildWatchdogBatch();
  const notifications: SubscribeNotification[] = [];
  for (const escrow of batch) {
    escrow.subscribe((event, from, to, entry) => {
      notifications.push({ event, from, to, entry });
    });
  }
  const results = actOnStaleEscrows(
    batch,
    (e) => e.dispatch("EXPIRE"),
    WATCHDOG_BUDGETS,
    WATCHDOG_NOW,
  );
  return { results, notifications };
}
// The #739 test row's bench variant (backlog #750): the same
// deadline-expiry batch as checkExpireOverdueResults, plus the
// subscribe fan-out. One notification per expired escrow, in batch
// order, each carrying the appended EXPIRE entry field for field
// against both the escrow's history tail and the executor's report
// entry — so a notification that cites the wrong audit record, or a
// batch that notifies twice / drops one, fails the timed loop
// itself, not just a one-time fixture check.
function checkExpireOverdueSubscribeResults(
  results: ReturnType<typeof expireOverdueEscrows>,
  notifications: SubscribeNotification[],
  label: string,
): void {
  checkExpireOverdueResults(results, label);
  if (notifications.length !== results.length) {
    throw new Error(`benchmark watchdog check failed: ${label}`);
  }
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const n = notifications[i]!;
    const last = r.escrow.history[r.escrow.history.length - 1]!;
    if (
      n.event !== "EXPIRE" ||
      n.to !== "EXPIRED" ||
      r.entry === undefined ||
      n.entry.seq !== r.entry.seq ||
      n.entry.event !== last.event ||
      n.entry.from !== last.from ||
      n.entry.to !== last.to ||
      n.entry.at !== last.at ||
      r.entry.seq !== last.seq ||
      r.entry.event !== last.event ||
      r.entry.from !== last.from ||
      r.entry.to !== last.to ||
      r.entry.at !== last.at
    ) {
      throw new Error(`benchmark watchdog check failed: ${label}`);
    }
  }
}
function runExpireOverdueEscrowsSubscribe(): {
  results: ReturnType<typeof expireOverdueEscrows>;
  notifications: SubscribeNotification[];
} {
  const batch = buildWatchdogBatch();
  const notifications: SubscribeNotification[] = [];
  for (const escrow of batch) {
    escrow.subscribe((event, from, to, entry) => {
      notifications.push({ event, from, to, entry });
    });
  }
  const results = expireOverdueEscrows(batch, WATCHDOG_NOW);
  return { results, notifications };
}
// One-time executor validation (outside the timed loops), each on a
// throwaway fresh batch so the module-scope screening batch above
// stays unmutated for its own paths.
checkExpireOverdueResults(
  expireOverdueEscrows(buildWatchdogBatch(), WATCHDOG_NOW),
  "expireOverdueEscrows fixture",
);
checkActOnStaleResults(
  actOnStaleEscrows(
    buildWatchdogBatch(),
    (e) => e.dispatch("EXPIRE"),
    WATCHDOG_BUDGETS,
    WATCHDOG_NOW,
  ),
  "actOnStaleEscrows fixture",
);
// One-time stale-action x subscribe validation (backlog #749,
// outside the timed loop): the subscribed timed path itself, plus
// the two silent shapes the timed loop cannot show — a notify-only
// action (acted, no dispatch, zero notifications, states
// untouched) and unsubscribe-before-the-executor (all 70 still
// expire, zero notifications).
{
  const { results, notifications } = runActOnStaleEscrowsSubscribe();
  checkActOnStaleSubscribeResults(
    results,
    notifications,
    "actOnStaleEscrows x subscribe fixture",
  );
}
{
  const batch = buildWatchdogBatch();
  const notifications: SubscribeNotification[] = [];
  for (const escrow of batch) {
    escrow.subscribe((event, from, to, entry) => {
      notifications.push({ event, from, to, entry });
    });
  }
  const results = actOnStaleEscrows(
    batch,
    () => {},
    WATCHDOG_BUDGETS,
    WATCHDOG_NOW,
  );
  if (
    results.length !== WATCHDOG_STALE_IDS.length ||
    results.some((r) => r.acted !== true || r.error !== undefined) ||
    notifications.length !== 0 ||
    batch.some((e) => e.state === "EXPIRED")
  ) {
    throw new Error(
      "benchmark watchdog check failed: actOnStaleEscrows x subscribe notify-only fixture",
    );
  }
}
{
  const batch = buildWatchdogBatch();
  const notifications: SubscribeNotification[] = [];
  const unsubscribes: Array<() => void> = [];
  for (const escrow of batch) {
    unsubscribes.push(
      escrow.subscribe((event, from, to, entry) => {
        notifications.push({ event, from, to, entry });
      }),
    );
  }
  for (const unsubscribe of unsubscribes) unsubscribe();
  const results = actOnStaleEscrows(
    batch,
    (e) => e.dispatch("EXPIRE"),
    WATCHDOG_BUDGETS,
    WATCHDOG_NOW,
  );
  if (
    results.length !== WATCHDOG_STALE_IDS.length ||
    results.some((r) => r.acted !== true || r.error !== undefined) ||
    notifications.length !== 0
  ) {
    throw new Error(
      "benchmark watchdog check failed: actOnStaleEscrows x subscribe unsubscribe fixture",
    );
  }
  checkActOnStaleResults(results, "actOnStaleEscrows x subscribe unsubscribe fixture");
}
// One-time deadline-expiry x subscribe validation (backlog #750,
// outside the timed loop): the subscribed timed path itself, plus
// the two silent shapes the timed loop cannot show — a
// failure-isolated VERIFIED overdue escrow (attempted, refused,
// zero notifications, untouched, batch still expiring the rest) and
// unsubscribe-before-the-executor (all 40 still expire, zero
// notifications).
{
  const { results, notifications } = runExpireOverdueEscrowsSubscribe();
  checkExpireOverdueSubscribeResults(
    results,
    notifications,
    "expireOverdueEscrows x subscribe fixture",
  );
}
{
  // DISPUTED escrow past its deadline: overdue, but no EXPIRE edge
  // (backlog #1422: expiry must not let a party walk out of
  // arbitration), so the executor classifies it as unexpirable
  // (no error, no dispatch) instead of failing it.
  const stuck = watchdogFunded(
    "BENCH-WD-STUCK-01",
    BASE_MS,
    BASE_MS + 30 * DAY_MS,
  );
  stuck.dispatch("DISPUTE", undefined, undefined, {
    at: isoAt(BASE_MS + 51 * DAY_MS),
  });
  const open = watchdogFunded(
    "BENCH-WD-OPEN-01",
    BASE_MS,
    BASE_MS + 30 * DAY_MS,
  );
  const notifications: SubscribeNotification[] = [];
  for (const escrow of [stuck, open]) {
    escrow.subscribe((event, from, to, entry) => {
      notifications.push({ event, from, to, entry });
    });
  }
  const results = expireOverdueEscrows([stuck, open], WATCHDOG_NOW);
  if (
    results.length !== 2 ||
    results[0]!.expired !== false ||
    results[0]!.unexpirable !== true ||
    "error" in results[0]! ||
    "entry" in results[0]! ||
    results[1]!.expired !== true ||
    results[1]!.error !== undefined ||
    notifications.length !== 1 ||
    notifications[0]!.event !== "EXPIRE" ||
    stuck.state !== "DISPUTED" ||
    stuck.history.length !== 2 ||
    open.state !== "EXPIRED"
  ) {
    throw new Error(
      "benchmark watchdog check failed: expireOverdueEscrows x subscribe failure-isolation fixture",
    );
  }
}
{
  const batch = buildWatchdogBatch();
  const notifications: SubscribeNotification[] = [];
  const unsubscribes: Array<() => void> = [];
  for (const escrow of batch) {
    unsubscribes.push(
      escrow.subscribe((event, from, to, entry) => {
        notifications.push({ event, from, to, entry });
      }),
    );
  }
  for (const unsubscribe of unsubscribes) unsubscribe();
  const results = expireOverdueEscrows(batch, WATCHDOG_NOW);
  if (notifications.length !== 0) {
    throw new Error(
      "benchmark watchdog check failed: expireOverdueEscrows x subscribe unsubscribe fixture",
    );
  }
  checkExpireOverdueResults(
    results,
    "expireOverdueEscrows x subscribe unsubscribe fixture",
  );
}

const ndjsonFixture = historyToNdjson(ndjsonHistoryFixture);
const ndjsonRoundTrip = historyFromNdjson(ndjsonFixture);
// parseEscrowHistory returns entries in canonical key order, so compare
// the round-trip through the canonical serializer (historyToNdjson)
// rather than raw object stringification.
if (
  ndjsonRoundTrip.length !== 8 ||
  ndjsonRoundTrip[7]!.to !== "RELEASED" ||
  historyToNdjson(ndjsonRoundTrip) !== ndjsonFixture
) {
  throw new Error("benchmark fixture failed: NDJSON round-trip mismatch");
}

// ---------------------------------------------------------------------
// parseRetryAfter fixture: a fixed 11-value corpus parsed against one
// injected fixed instant RETRY_AFTER_NOW_MS = BASE_MS + 300,000 ms
// (2026-01-01T00:05:00.000Z, second-aligned so the HTTP-date strings
// below — which carry one-second precision — land exactly).
// Hand-pinned expectations, written from the documented semantics
// (delay-seconds -> seconds * 1000; an HTTP-date -> max(0, date -
// now); signed numbers, garbage, and absent values -> undefined, the
// caller's cue to fall back to exponential backoff), never derived
// by calling parseRetryAfter itself:
//   "2"                                  -> 2000
//   "1.5"                                -> 1500
//   " 30 " (whitespace is trimmed)      -> 30000
//   "0"                                  -> 0
//   HTTP-date at now + 5 s               -> 5000
//   HTTP-date at now - 1 s (past)        -> 0
//   "-5" (signed)                        -> undefined
//   "+5" (signed)                        -> undefined
//   "banana"                             -> undefined
//   null                                 -> undefined
//   undefined                            -> undefined
// ---------------------------------------------------------------------
const RETRY_AFTER_NOW_MS = BASE_MS + 300_000;
const RETRY_AFTER_CASES: ReadonlyArray<{
  value: string | null | undefined;
  expected: number | undefined;
}> = [
  { value: "2", expected: 2000 },
  { value: "1.5", expected: 1500 },
  { value: " 30 ", expected: 30_000 },
  { value: "0", expected: 0 },
  {
    value: new Date(RETRY_AFTER_NOW_MS + 5000).toUTCString(),
    expected: 5000,
  },
  {
    value: new Date(RETRY_AFTER_NOW_MS - 1000).toUTCString(),
    expected: 0,
  },
  { value: "-5", expected: undefined },
  { value: "+5", expected: undefined },
  { value: "banana", expected: undefined },
  { value: null, expected: undefined },
  { value: undefined, expected: undefined },
];

function checkRetryAfterCorpus(): void {
  for (const c of RETRY_AFTER_CASES) {
    if (parseRetryAfter(c.value, RETRY_AFTER_NOW_MS) !== c.expected) {
      throw new Error("benchmark self-check failed: parseRetryAfter");
    }
  }
}
// Pre-check outside the timed loop: the whole corpus parses to its
// hand-pinned expectations before any number is reported.
checkRetryAfterCorpus();

// ---------------------------------------------------------------------
// depositAmountFromHistory fixture: a fixed 4-shape corpus of audit
// histories, built once outside the timed loop by driving real
// escrows on the shared fixed clock (BASE_MS plus per-step offsets)
// and detaching plain copies — exactly what a persisted audit log
// looks like. Hand-pinned expectations, written out here from the
// documented semantics (the locked total is the SUM of every FUND
// entry's amount, top-ups included; a total that cannot be
// established in full is never silently treated as zero), never
// derived by calling depositAmountFromHistory itself:
//   1. single FUND — one FUND of the golden 10,630
//      (BENCH-DEPOSIT-SINGLE) -> total 10,630.
//   2. top-up sum — FUND 10,630 then a second FUND of 2,000 while
//      still FUNDED (BENCH-DEPOSIT-TOPUP, the #43 top-up shape)
//      -> total 12,630.
//   3. FUND without an amount (BENCH-DEPOSIT-NOAMT) -> throws
//      exactly "settlement requires a FUND amount for
//      BENCH-DEPOSIT-NOAMT: a FUND event was recorded without an
//      amount".
//   4. no FUND at all — the empty history (BENCH-DEPOSIT-NOFUND)
//      -> throws exactly "settlement requires a FUND amount for
//      BENCH-DEPOSIT-NOFUND: no FUND event in the audit history".
// One bench iteration runs all four shapes: the two totals are the
// steady-state scan cost, and the two fail-fast shapes pin the
// error boundary on every iteration at the same time.
// ---------------------------------------------------------------------
function depositCorpusEscrow(
  id: string,
  steps: Array<{ event: EscrowEvent; amount?: number }>,
): EscrowHistoryEntry[] {
  const escrow = new Escrow(id);
  steps.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow.history.map((e) => ({ ...e }));
}

const DEPOSIT_CASES: ReadonlyArray<{
  escrowId: string;
  history: EscrowHistoryEntry[];
  total?: number;
  error?: string;
}> = [
  {
    escrowId: "BENCH-DEPOSIT-SINGLE",
    history: depositCorpusEscrow("BENCH-DEPOSIT-SINGLE", [
      { event: "FUND", amount: 10630 },
    ]),
    total: 10630,
  },
  {
    escrowId: "BENCH-DEPOSIT-TOPUP",
    history: depositCorpusEscrow("BENCH-DEPOSIT-TOPUP", [
      { event: "FUND", amount: 10630 },
      { event: "FUND", amount: 2000 },
    ]),
    total: 12630,
  },
  {
    escrowId: "BENCH-DEPOSIT-NOAMT",
    history: depositCorpusEscrow("BENCH-DEPOSIT-NOAMT", [
      { event: "FUND" },
    ]),
    error:
      "settlement requires a FUND amount for BENCH-DEPOSIT-NOAMT: " +
      "a FUND event was recorded without an amount",
  },
  {
    escrowId: "BENCH-DEPOSIT-NOFUND",
    history: [],
    error:
      "settlement requires a FUND amount for BENCH-DEPOSIT-NOFUND: " +
      "no FUND event in the audit history",
  },
];

function checkDepositCorpus(): void {
  for (const c of DEPOSIT_CASES) {
    if (c.error === undefined) {
      if (depositAmountFromHistory(c.history, c.escrowId) !== c.total) {
        throw new Error(
          "benchmark self-check failed: depositAmountFromHistory total",
        );
      }
    } else {
      let thrown: unknown;
      try {
        depositAmountFromHistory(c.history, c.escrowId);
      } catch (err) {
        thrown = err;
      }
      if (!(thrown instanceof Error) || thrown.message !== c.error) {
        throw new Error(
          "benchmark self-check failed: depositAmountFromHistory error",
        );
      }
    }
  }
}
// Pre-check outside the timed loop: the whole corpus sums / fails
// to its hand-pinned expectations before any number is reported.
checkDepositCorpus();

// ---------------------------------------------------------------------
// releasedAmountFromHistory fixture: a fixed 4-shape corpus of audit
// histories, built once outside the timed loop by driving real
// escrows on the shared fixed clock (BASE_MS plus per-step offsets)
// and detaching plain copies — exactly what a persisted audit log
// looks like. Hand-pinned expectations, written out here from the
// documented semantics (the released total is the SUM of every
// PARTIAL_RELEASE entry's amount; an escrow with no PARTIAL_RELEASE
// event at all has released 0, not an error — a fresh escrow's
// released total is 0 by definition — while a PARTIAL_RELEASE entry
// recorded without an amount is never silently treated as zero),
// never derived by calling releasedAmountFromHistory itself:
//   1. two tranches — FUND of the golden 10,630, then PARTIAL_RELEASE
//      4,252 and the remaining 6,378 (BENCH-RELEASED-TWO, the
//      settlePartialRelease shape) -> total 10,630.
//   2. single release — FUND 10,630, one PARTIAL_RELEASE of 5,000
//      (BENCH-RELEASED-SINGLE) -> total 5,000.
//   3. no release at all — FUND 10,630 with no PARTIAL_RELEASE
//      (BENCH-RELEASED-NONE) -> 0.
//   4. PARTIAL_RELEASE without an amount (BENCH-RELEASED-NOAMT) ->
//      throws exactly "settlement requires a PARTIAL_RELEASE amount
//      for BENCH-RELEASED-NOAMT: a PARTIAL_RELEASE event was recorded
//      without an amount". Dispatch always records an amount on
//      PARTIAL_RELEASE, so this history is hand-built: a real escrow
//      is driven through FUND + PARTIAL_RELEASE and the amount is
//      deleted from a detached plain copy.
// One bench iteration runs all four shapes: the three totals are the
// steady-state scan cost, and the fail-fast shape pins the error
// boundary on every iteration at the same time.
// ---------------------------------------------------------------------
function releasedNoAmountHistory(): EscrowHistoryEntry[] {
  const history = depositCorpusEscrow("BENCH-RELEASED-NOAMT", [
    { event: "FUND", amount: 10630 },
    { event: "PARTIAL_RELEASE", amount: 100 },
  ]);
  const release = history[1];
  if (release === undefined) {
    throw new Error(
      "benchmark fixture failed: released no-amount history",
    );
  }
  delete release.amount;
  return history;
}

const RELEASED_CASES: ReadonlyArray<{
  escrowId: string;
  history: EscrowHistoryEntry[];
  total?: number;
  error?: string;
}> = [
  {
    escrowId: "BENCH-RELEASED-TWO",
    history: depositCorpusEscrow("BENCH-RELEASED-TWO", [
      { event: "FUND", amount: 10630 },
      { event: "PARTIAL_RELEASE", amount: 4252 },
      { event: "PARTIAL_RELEASE", amount: 6378 },
    ]),
    total: 10630,
  },
  {
    escrowId: "BENCH-RELEASED-SINGLE",
    history: depositCorpusEscrow("BENCH-RELEASED-SINGLE", [
      { event: "FUND", amount: 10630 },
      { event: "PARTIAL_RELEASE", amount: 5000 },
    ]),
    total: 5000,
  },
  {
    escrowId: "BENCH-RELEASED-NONE",
    history: depositCorpusEscrow("BENCH-RELEASED-NONE", [
      { event: "FUND", amount: 10630 },
    ]),
    total: 0,
  },
  {
    escrowId: "BENCH-RELEASED-NOAMT",
    history: releasedNoAmountHistory(),
    error:
      "settlement requires a PARTIAL_RELEASE amount for BENCH-RELEASED-NOAMT: " +
      "a PARTIAL_RELEASE event was recorded without an amount",
  },
];

function checkReleasedCorpus(): void {
  for (const c of RELEASED_CASES) {
    if (c.error === undefined) {
      if (releasedAmountFromHistory(c.history, c.escrowId) !== c.total) {
        throw new Error(
          "benchmark self-check failed: releasedAmountFromHistory total",
        );
      }
    } else {
      let thrown: unknown;
      try {
        releasedAmountFromHistory(c.history, c.escrowId);
      } catch (err) {
        thrown = err;
      }
      if (!(thrown instanceof Error) || thrown.message !== c.error) {
        throw new Error(
          "benchmark self-check failed: releasedAmountFromHistory error",
        );
      }
    }
  }
}
// Pre-check outside the timed loop: the whole corpus sums / fails
// to its hand-pinned expectations before any number is reported.
checkReleasedCorpus();

// ---------------------------------------------------------------------
// lockedBalanceFromHistory fixture: a fixed 2-shape corpus of audit
// histories, built once outside the timed loop by driving real
// escrows on the shared fixed clock (BASE_MS plus per-step offsets)
// and detaching plain copies — exactly what a persisted audit log
// looks like. Hand-pinned expectations, written out here from the
// documented semantics (the locked balance is the FUND total minus
// every PARTIAL_RELEASE tranche while the escrow is open, and 0
// once a terminal settlement event has landed — the terminal leg
// moves the remainder out, so a plain `deposit - released` would
// overstate it after a full release), never derived by calling
// lockedBalanceFromHistory itself:
//   1. mid-settlement — FUND of the golden 10,630, then
//      PARTIAL_RELEASE 4,252 (BENCH-LOCKED-PARTIAL, the
//      settlePartialRelease shape) -> locked 6,378.
//   2. terminal release — the same FUND and tranche, then
//      SUBMIT_MILESTONE / VERIFY_PASS / RELEASE
//      (BENCH-LOCKED-RELEASED) -> locked 0, even though the
//      tranche still reports 6,378 remaining.
// One bench iteration runs both shapes: the mid-settlement total
// is the steady-state scan cost, and the terminal shape pins the
// reader's own semantics — the zero after release — on every
// iteration at the same time.
// ---------------------------------------------------------------------
const LOCKED_BALANCE_CASES: ReadonlyArray<{
  escrowId: string;
  history: EscrowHistoryEntry[];
  locked: number;
}> = [
  {
    escrowId: "BENCH-LOCKED-PARTIAL",
    history: depositCorpusEscrow("BENCH-LOCKED-PARTIAL", [
      { event: "FUND", amount: 10630 },
      { event: "PARTIAL_RELEASE", amount: 4252 },
    ]),
    locked: 6378,
  },
  {
    escrowId: "BENCH-LOCKED-RELEASED",
    history: depositCorpusEscrow("BENCH-LOCKED-RELEASED", [
      { event: "FUND", amount: 10630 },
      { event: "PARTIAL_RELEASE", amount: 4252 },
      { event: "SUBMIT_MILESTONE" },
      { event: "VERIFY_PASS" },
      { event: "RELEASE" },
    ]),
    locked: 0,
  },
];

function checkLockedBalanceCorpus(): void {
  for (const c of LOCKED_BALANCE_CASES) {
    if (lockedBalanceFromHistory(c.history, c.escrowId) !== c.locked) {
      throw new Error(
        "benchmark self-check failed: lockedBalanceFromHistory total",
      );
    }
  }
  // Cross-check against the independent settlePartialRelease helper:
  // the mid-settlement remainder is exactly the helper's `remaining`
  // for the same 4,252-of-10,630 tranche at 500 bps, while the
  // terminal history still reads 0 even though that tranche reports
  // 6,378 remaining — the terminal leg moved the remainder out, so
  // the reader is not a plain `deposit - released`.
  const leg = settlePartialRelease({
    gross: 10630,
    released: 4252,
    proFeeBps: 500,
  });
  if (leg.remaining !== LOCKED_BALANCE_CASES[0]!.locked) {
    throw new Error(
      "benchmark self-check failed: lockedBalanceFromHistory leg cross-check",
    );
  }
  const released = LOCKED_BALANCE_CASES[1]!;
  if (
    lockedBalanceFromHistory(released.history, released.escrowId) !== 0 ||
    leg.remaining === 0
  ) {
    throw new Error(
      "benchmark self-check failed: lockedBalanceFromHistory terminal cross-check",
    );
  }
}
// Pre-check outside the timed loop: both shapes read to their
// hand-pinned expectations before any number is reported.
checkLockedBalanceCorpus();

// ---------------------------------------------------------------------
// renderReport fixture: the module-scope `report` above, built once
// outside the timed loop — the fixed golden released report
// (escrow BENCH-001, 4-entry history, deposit 10,630 = pool 10,000 +
// base 600 x1.0 - loyalty 30 + oracle 60, settled at proFeeBps 500:
// platform pro fee 531.50, creator net 10,098.50, sponsor net
// -10,630, referrer 0). renderReport is pure (it only reads the
// report), so the same report is re-rendered on every iteration.
// Hand-written expected lines, written out from the documented
// ledger layout (party label padded to 30 chars, each money column
// padded to 14 chars) and the golden figures above — never produced
// by calling renderReport itself:
//   header:  "Escrow settlement report — BENCH-001"
//   outcome: "Outcome: released (via VERIFY_PASS → RELEASE)"
//   deposit: "Deposit: $10,630.00 (pool $10,000.00 + base
//             $600.00×1 − loyalty $30.00 + oracle $60.00)"
//   creator: label "Creator (payee)", inflow $10,098.50, outflow
//            $0.00, net $10,098.50 in the 30/14/14/14 columns.
// ---------------------------------------------------------------------
const RENDER_EXPECTED_LINES: readonly string[] = [
  "Escrow settlement report — BENCH-001",
  "Outcome: released (via VERIFY_PASS → RELEASE)",
  "Deposit: $10,630.00 (pool $10,000.00 + base $600.00×1 − loyalty $30.00 + oracle $60.00)",
  "Creator (payee)                   $10,098.50         $0.00    $10,098.50",
];

function checkRenderReport(text: string): void {
  for (const line of RENDER_EXPECTED_LINES) {
    if (!text.includes(line)) {
      throw new Error("benchmark self-check failed: renderReport");
    }
  }
}
// Pre-check outside the timed loop: the rendered ledger carries
// every hand-written expected line before any number is reported.
checkRenderReport(renderReport(report));

// ---------------------------------------------------------------------
// renderReport refunded/expired fixture: the released-report bench only
// renders the released shape. Refunds and expiries render a different
// ledger (sponsor inflow = outflow = the full deposit, every other
// party 0/0/0 — the shape day-end reconciliation actually runs against
// for refunded and expired escrows), so each gets its own fixed report
// and hand-written expected lines, built once outside the timed loop:
//   refunded:  FUND / SUBMIT_MILESTONE / DISPUTE / ARBITRATE_REFUND at
//              BASE..BASE+3s (escrow BENCH-RENDER-REFUND), so the
//              report has no releasePath and 4 audit entries;
//   expired:   FUND / EXPIRE at BASE..BASE+1s (escrow
//              BENCH-RENDER-EXPIRE), 2 audit entries.
// Hand-written expected lines, written out from the documented ledger
// layout (party label padded to 30 chars, each money column padded to
// 14 chars) and the golden figures above — never produced by calling
// renderReport itself:
//   refunded header:  "Escrow settlement report — BENCH-RENDER-REFUND"
//   refunded outcome: "Outcome: refunded" (no releasePath "(via …)"
//                     suffix — that suffix is released-only)
//   refunded sponsor: "Sponsor (depositor)", inflow $10,630.00, outflow
//                     $10,630.00, net $0.00 in the 30/14/14/14 columns;
//   expired header:   "Escrow settlement report — BENCH-RENDER-EXPIRE"
//   expired outcome:  "Outcome: expired"
//   expired audit:    "Audit: 2 events, …→…".
// Neither render carries the released-only "Note: oracle fee is bundled
// …" line — its absence is pinned too.
// ---------------------------------------------------------------------
const REFUNDED_RENDER_LIFECYCLE: Array<{ event: EscrowEvent; amount?: number }> = [
  { event: "FUND", amount: DEPOSIT_AMOUNT },
  { event: "SUBMIT_MILESTONE" },
  { event: "DISPUTE" },
  { event: "ARBITRATE_REFUND" },
];
const EXPIRED_RENDER_LIFECYCLE: Array<{ event: EscrowEvent; amount?: number }> = [
  { event: "FUND", amount: DEPOSIT_AMOUNT },
  { event: "EXPIRE" },
];

function runLifecycleAt(id: string, lifecycle: typeof REFUNDED_RENDER_LIFECYCLE): Escrow {
  const escrow = new Escrow(id);
  lifecycle.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return escrow;
}

const refundedRenderEscrow = runLifecycleAt("BENCH-RENDER-REFUND", REFUNDED_RENDER_LIFECYCLE);
if (
  refundedRenderEscrow.state !== "REFUNDED" ||
  refundedRenderEscrow.history.length !== 4
) {
  throw new Error("benchmark fixture failed: refunded render lifecycle shape");
}
const expiredRenderEscrow = runLifecycleAt("BENCH-RENDER-EXPIRE", EXPIRED_RENDER_LIFECYCLE);
if (
  expiredRenderEscrow.state !== "EXPIRED" ||
  expiredRenderEscrow.history.length !== 2
) {
  throw new Error("benchmark fixture failed: expired render lifecycle shape");
}
const refundedRenderReport = buildSettlementReport({
  escrowId: refundedRenderEscrow.id,
  history: refundedRenderEscrow.history.map((e) => ({ ...e })),
  finalState: "REFUNDED",
  deposit,
});
const expiredRenderReport = buildSettlementReport({
  escrowId: expiredRenderEscrow.id,
  history: expiredRenderEscrow.history.map((e) => ({ ...e })),
  finalState: "EXPIRED",
  deposit,
});
// Hand-pinned report shapes (never derived by calling buildSettlementReport
// in the expectation itself): full refund / full expiry means every party
// net is 0, sponsor inflow = outflow = the deposit, no releasePath on
// either report, balanced, and the audit window fields follow the fixed
// dispatch instants.
for (const [built, label, eventCount, firstAt, lastAt] of [
  [refundedRenderReport, "refunded", 4, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:03.000Z"],
  [expiredRenderReport, "expired", 2, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z"],
] as const) {
  const nets = built.parties.map((p) => p.net);
  if (
    built.outcome !== label ||
    built.releasePath !== undefined ||
    "releasePath" in built ||
    !built.balanced ||
    built.totalInflow !== DEPOSIT_AMOUNT ||
    built.totalOutflow !== DEPOSIT_AMOUNT ||
    nets.some((n) => n !== 0) ||
    built.eventCount !== eventCount ||
    built.firstEventAt !== firstAt ||
    built.lastEventAt !== lastAt
  ) {
    throw new Error(`benchmark fixture failed: ${label} render report shape`);
  }
}
const RENDER_REFUNDED_EXPECTED_LINES: readonly string[] = [
  "Escrow settlement report — BENCH-RENDER-REFUND",
  "Outcome: refunded",
  "Deposit: $10,630.00 (pool $10,000.00 + base $600.00×1 − loyalty $30.00 + oracle $60.00)",
  "Sponsor (depositor)               $10,630.00    $10,630.00         $0.00",
  "Creator (payee)                        $0.00         $0.00         $0.00",
  "Totals: inflow $10,630.00 = outflow $10,630.00 — balanced ✓",
  "Audit: 4 events, 2026-01-01T00:00:00.000Z → 2026-01-01T00:00:03.000Z",
];
const RENDER_EXPIRED_EXPECTED_LINES: readonly string[] = [
  "Escrow settlement report — BENCH-RENDER-EXPIRE",
  "Outcome: expired",
  "Deposit: $10,630.00 (pool $10,000.00 + base $600.00×1 − loyalty $30.00 + oracle $60.00)",
  "Sponsor (depositor)               $10,630.00    $10,630.00         $0.00",
  "Creator (payee)                        $0.00         $0.00         $0.00",
  "Totals: inflow $10,630.00 = outflow $10,630.00 — balanced ✓",
  "Audit: 2 events, 2026-01-01T00:00:00.000Z → 2026-01-01T00:00:01.000Z",
];

function checkRenderRefundedExpiredReport(text: string, label: string): void {
  const expected =
    label === "refunded" ? RENDER_REFUNDED_EXPECTED_LINES : RENDER_EXPIRED_EXPECTED_LINES;
  for (const line of expected) {
    if (!text.includes(line)) {
      throw new Error("benchmark self-check failed: renderReport non-released");
    }
  }
  // The "Note: oracle fee …" line is released-only; a refunded/expired
  // render carrying it (or a released "(via …)" outcome line) is a shape
  // drift that the includes-checks above would not catch.
  if (text.includes("Note:") || text.includes("(via ")) {
    throw new Error("benchmark self-check failed: renderReport non-released shape");
  }
}
// Pre-check outside the timed loop: both non-released renders carry
// every hand-written expected line before any number is reported.
checkRenderRefundedExpiredReport(renderReport(refundedRenderReport), "refunded");
checkRenderRefundedExpiredReport(renderReport(expiredRenderReport), "expired");

// ---------------------------------------------------------------------
// releasePath fixture: the module-scope released `report` above
// carries releasePath `VERIFY_PASS → RELEASE` (its history is
// FUND / SUBMIT_MILESTONE / VERIFY_PASS / RELEASE, so the path is
// the last two events joined by ` → ` — hand-written from that
// history and cross-checked against test/settlementReport.test.ts
// and test/webhookReleasePath.test.ts, never derived by calling
// buildSettlementReport in the expectation itself). A refunded
// escrow built on fixed timestamps (FUND / SUBMIT_MILESTONE /
// VERIFY_FAIL / ARBITRATE_REFUND at BASE..BASE+3s) carries no
// releasePath at all.
// ---------------------------------------------------------------------
const RELEASE_PATH_EXPECTED = "VERIFY_PASS → RELEASE";
const RELEASE_PATH_RENDER_LINE =
  "Outcome: released (via VERIFY_PASS → RELEASE)";
const RELEASE_PATH_RELEASED_WEBHOOK_KEYS: readonly string[] = [
  "event",
  "eventId",
  "escrowId",
  "outcome",
  "releasePath",
  "deposit",
  "parties",
  "at",
];
const RELEASE_PATH_REFUNDED_WEBHOOK_KEYS: readonly string[] = [
  "event",
  "eventId",
  "escrowId",
  "outcome",
  "deposit",
  "parties",
  "at",
];
const releasePathRefundedEscrow = runRefundedLifecycle(
  "BENCH-RELEASEPATH-REFUND",
);
const releasePathRefundedReport = buildSettlementReport({
  escrowId: releasePathRefundedEscrow.id,
  history: releasePathRefundedEscrow.history.map((e) => ({ ...e })),
  finalState: "REFUNDED",
  deposit,
});
function checkReleasePathReport(
  built: ReturnType<typeof buildSettlementReport>,
  label: string,
): void {
  if (
    built.outcome !== "released" ||
    built.releasePath !== RELEASE_PATH_EXPECTED ||
    !("releasePath" in built) ||
    !built.balanced
  ) {
    throw new Error(`benchmark self-check failed: ${label}`);
  }
}
// Pre-check outside the timed loop: the timed shape itself is correct.
checkReleasePathReport(report, "releasePath fixture");
if (!renderReport(report).includes(RELEASE_PATH_RENDER_LINE)) {
  throw new Error("benchmark fixture failed: releasePath render line");
}
// Outside the timed loop: non-released reports and their webhooks
// never carry releasePath, and the released webhook key order is
// the canonical one from src/webhooks.ts.
if (
  releasePathRefundedReport.outcome !== "refunded" ||
  releasePathRefundedReport.releasePath !== undefined ||
  "releasePath" in releasePathRefundedReport
) {
  throw new Error("benchmark fixture failed: refunded report releasePath");
}
{
  const refundedWebhook = buildSettlementWebhook(releasePathRefundedReport, {
    secret: WEBHOOK_SECRET,
    now: WEBHOOK_NOW,
    eventId: "bench-releasepath-refunded",
  });
  const refundedKeys = Object.keys(refundedWebhook.payload);
  if (
    "releasePath" in refundedWebhook.payload ||
    JSON.stringify(refundedWebhook.payload).includes("releasePath") ||
    refundedKeys.length !== RELEASE_PATH_REFUNDED_WEBHOOK_KEYS.length ||
    refundedKeys.some((k, i) => k !== RELEASE_PATH_REFUNDED_WEBHOOK_KEYS[i])
  ) {
    throw new Error("benchmark fixture failed: refunded webhook releasePath");
  }
  const releasedKeys = Object.keys(webhook.payload);
  if (
    webhook.payload.releasePath !== RELEASE_PATH_EXPECTED ||
    releasedKeys.length !== RELEASE_PATH_RELEASED_WEBHOOK_KEYS.length ||
    releasedKeys.some((k, i) => k !== RELEASE_PATH_RELEASED_WEBHOOK_KEYS[i]) ||
    JSON.stringify(webhook.payload).indexOf('"releasePath"') >
      JSON.stringify(webhook.payload).indexOf('"deposit"')
  ) {
    throw new Error("benchmark fixture failed: released webhook releasePath");
  }
}

// ---------------------------------------------------------------------
// audit-window fixture: the module-scope released `report` above is
// built over the fixed 4-entry lifecycle history — FUND at BASE,
// SUBMIT_MILESTONE at BASE+1s, VERIFY_PASS at BASE+2s, RELEASE at
// BASE+3s — so the audit time-window fields it carries are hand-pinned
// here verbatim (never derived by calling buildSettlementReport in the
// expectation itself; read off the derive rule in src/settlementReport.ts
// `eventCount: history.length`, `firstEventAt: history[0]?.at`,
// `lastEventAt: history[history.length - 1]?.at`). The degenerate
// empty-history shape is unreachable through the public API by design —
// buildSettlementReport fail-fasts on an empty audit history for every
// terminal finalState and rejects non-terminal states outright — so the
// missing-window render branch (`Audit: 0 events`, arrow span omitted)
// is pinned via a hand-built report object carrying the same absent
// fields, outside the timed loop.
// ---------------------------------------------------------------------
const AUDIT_WINDOW_EVENT_COUNT = 4;
const AUDIT_WINDOW_FIRST_AT = "2026-01-01T00:00:00.000Z";
const AUDIT_WINDOW_LAST_AT = "2026-01-01T00:00:03.000Z";
const AUDIT_WINDOW_RENDER_LINE =
  "Audit: 4 events, 2026-01-01T00:00:00.000Z → 2026-01-01T00:00:03.000Z";
const AUDIT_WINDOW_EMPTY_RENDER_LINE = "Audit: 0 events";

function checkAuditWindowReport(built: SettlementReport, where: string): void {
  if (
    built.eventCount !== AUDIT_WINDOW_EVENT_COUNT ||
    built.firstEventAt !== AUDIT_WINDOW_FIRST_AT ||
    built.lastEventAt !== AUDIT_WINDOW_LAST_AT
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}
checkAuditWindowReport(report, "audit window fixture");
{
  // Outside-the-timed-loop pin: the golden released report's rendered
  // Audit line, word for word.
  const auditLine = renderReport(report)
    .split("\n")
    .find((line) => line.startsWith("Audit:"));
  if (auditLine !== AUDIT_WINDOW_RENDER_LINE) {
    throw new Error("benchmark fixture failed: audit window render line");
  }
}
{
  // Degenerate shape: a report over an empty audit history carries
  // eventCount 0 and no window endpoints at all, and the renderer
  // omits the arrow span. Hand-built because the public API refuses
  // empty histories (fail-fast), so this shape is pinned here rather
  // than observed from a live call. The parties table is the zeroed
  // four-role table a real report carries — `renderReport` rejects
  // an empty parties array by design (pinned in
  // renderReportCsvShape.test.ts), so only the audit window is
  // degenerate, not the report shape.
  const emptyWindowReport: SettlementReport = {
    escrowId: "BENCH-EMPTY",
    outcome: "refunded",
    deposit,
    parties: [
      { party: "sponsor", label: "Sponsor (depositor)", inflow: 0, outflow: 0, net: 0 },
      { party: "creator", label: "Creator (payee)", inflow: 0, outflow: 0, net: 0 },
      { party: "platform", label: "Platform (pro fee)", inflow: 0, outflow: 0, net: 0 },
      { party: "referrer", label: "Referrer (referral credits)", inflow: 0, outflow: 0, net: 0 },
    ],
    totalInflow: 0,
    totalOutflow: 0,
    balanced: true,
    eventCount: 0,
  };
  if (
    emptyWindowReport.eventCount !== 0 ||
    "firstEventAt" in emptyWindowReport ||
    "lastEventAt" in emptyWindowReport
  ) {
    throw new Error("benchmark fixture failed: empty audit window shape");
  }
  const emptyAuditLine = renderReport(emptyWindowReport)
    .split("\n")
    .find((line) => line.startsWith("Audit:"));
  if (emptyAuditLine !== AUDIT_WINDOW_EMPTY_RENDER_LINE) {
    throw new Error("benchmark fixture failed: empty audit window render line");
  }
}

// ---------------------------------------------------------------------
// allowedEvents fixture: every state of the transition table, in
// declaration order, with its hand-pinned expected event list
// (declaration order within each row; never derived by calling
// allowedEvents itself — read off TRANSITIONS in src/stateMachine.ts
// and cross-checked against test/stateMachine.test.ts):
//   CREATED:             FUND, EXPIRE
//   FUNDED:              FUND, PARTIAL_RELEASE, PARTIAL_REFUND, SUBMIT_MILESTONE, DISPUTE, EXPIRE
//   MILESTONE_SUBMITTED: VERIFY_PASS, VERIFY_FAIL, PARTIAL_RELEASE, DISPUTE, EXPIRE
//   VERIFIED:            RELEASE, DISPUTE, EXPIRE
//   DISPUTED:            ARBITRATE_RELEASE, ARBITRATE_REFUND, ARBITRATE_SPLIT
//   RELEASED:            (none — terminal)
//   REFUNDED:            (none — terminal)
//   EXPIRED:             (none — terminal)
// One bench pass queries all 8 states once.
// ---------------------------------------------------------------------
const ALLOWED_EVENTS_CASES: ReadonlyArray<{
  state: EscrowState;
  expected: readonly EscrowEvent[];
}> = [
  { state: "CREATED", expected: ["FUND", "EXPIRE"] },
  {
    state: "FUNDED",
    expected: ["FUND", "PARTIAL_RELEASE", "PARTIAL_REFUND", "SUBMIT_MILESTONE", "DISPUTE", "EXPIRE"],
  },
  {
    state: "MILESTONE_SUBMITTED",
    expected: ["VERIFY_PASS", "VERIFY_FAIL", "PARTIAL_RELEASE", "DISPUTE", "EXPIRE"],
  },
  { state: "VERIFIED", expected: ["RELEASE", "DISPUTE", "EXPIRE"] },
  {
    state: "DISPUTED",
    expected: ["ARBITRATE_RELEASE", "ARBITRATE_REFUND", "ARBITRATE_SPLIT"],
  },
  { state: "RELEASED", expected: [] },
  { state: "REFUNDED", expected: [] },
  { state: "EXPIRED", expected: [] },
];

function checkAllowedEventsPass(): void {
  for (const c of ALLOWED_EVENTS_CASES) {
    const got = allowedEvents(c.state);
    if (
      got.length !== c.expected.length ||
      got.some((e, i) => e !== c.expected[i])
    ) {
      throw new Error("benchmark self-check failed: allowedEvents");
    }
  }
}
// Pre-check outside the timed loop: every state's allowed-event list
// matches its hand-pinned expectation before any number is reported.
checkAllowedEventsPass();

// ---------------------------------------------------------------------
// calculateDeposit fixture: a fixed 3-shape corpus, built once
// outside the timed loop. Expectations are hand-computed from the
// documented formula (adjustedBaseFee = round2(baseFee x
// complexityMultiplier); deposit = round2(creatorPool +
// adjustedBaseFee - loyaltyDiscount + oracleFee)) — written out as
// arithmetic here, never derived by calling calculateDeposit itself:
//   1. golden vector — pool 10,000, base 600, complexity 1.0,
//      loyalty 30, oracle 60: adjusted = 600 x 1.0 = 600;
//      deposit = 10,000 + 600 - 30 + 60 = 10,630.
//   2. complexity != 1 — pool 5,000, base 800, complexity 1.5,
//      loyalty 50, oracle 40: adjusted = 800 x 1.5 = 1,200;
//      deposit = 5,000 + 1,200 - 50 + 40 = 6,190.
//   3. large pool — pool 1,000,000, base 2,500, complexity 2.25,
//      loyalty 500, oracle 250: adjusted = 2,500 x 2.25 = 5,625;
//      deposit = 1,000,000 + 5,625 - 500 + 250 = 1,005,375.
// One bench pass runs the whole corpus (all 3 shapes).
// ---------------------------------------------------------------------
const CALCULATE_DEPOSIT_CASES: ReadonlyArray<{
  inputs: Parameters<typeof calculateDeposit>[0];
  adjustedBaseFee: number;
  deposit: number;
}> = [
  {
    inputs: {
      creatorPool: 10000,
      baseFee: 600,
      complexityMultiplier: 1.0,
      loyaltyDiscount: 30,
      oracleFee: 60,
    },
    adjustedBaseFee: 600,
    deposit: 10630,
  },
  {
    inputs: {
      creatorPool: 5000,
      baseFee: 800,
      complexityMultiplier: 1.5,
      loyaltyDiscount: 50,
      oracleFee: 40,
    },
    adjustedBaseFee: 1200,
    deposit: 6190,
  },
  {
    inputs: {
      creatorPool: 1000000,
      baseFee: 2500,
      complexityMultiplier: 2.25,
      loyaltyDiscount: 500,
      oracleFee: 250,
    },
    adjustedBaseFee: 5625,
    deposit: 1005375,
  },
];

function checkCalculateDepositCorpus(): void {
  for (const c of CALCULATE_DEPOSIT_CASES) {
    const got = calculateDeposit(c.inputs);
    if (
      got.creatorPool !== c.inputs.creatorPool ||
      got.baseFee !== c.inputs.baseFee ||
      got.complexityMultiplier !== c.inputs.complexityMultiplier ||
      got.loyaltyDiscount !== c.inputs.loyaltyDiscount ||
      got.oracleFee !== c.inputs.oracleFee ||
      got.adjustedBaseFee !== c.adjustedBaseFee ||
      got.deposit !== c.deposit
    ) {
      throw new Error("benchmark self-check failed: calculateDeposit");
    }
  }
}
// Pre-check outside the timed loop: the whole corpus computes to
// its hand-computed expectations before any number is reported.
checkCalculateDepositCorpus();

// ---------------------------------------------------------------------
// calculateDepositCents fixture: a fixed 3-shape corpus that is the
// exact cents mirror of the dollar corpus above (every money field
// x100), built once outside the timed loop. Expectations are
// hand-computed from the documented formula (adjustedBaseFeeCents =
// roundHalfUp(baseFeeCents x complexityMultiplier); depositCents =
// creatorPoolCents + adjustedBaseFeeCents - loyaltyDiscountCents +
// oracleFeeCents) — written out as arithmetic here, never derived by
// calling calculateDepositCents itself:
//   1. golden vector in cents — pool 1,000,000, base 60,000,
//      complexity 1.0, loyalty 3,000, oracle 6,000: adjusted =
//      60,000 x 1.0 = 60,000; deposit = 1,000,000 + 60,000 - 3,000
//      + 6,000 = 1,063,000.
//   2. complexity != 1 — pool 500,000, base 80,000, complexity 1.5,
//      loyalty 5,000, oracle 4,000: adjusted = 80,000 x 1.5 =
//      120,000; deposit = 500,000 + 120,000 - 5,000 + 4,000 = 619,000.
//   3. large pool — pool 100,000,000, base 250,000, complexity 2.25,
//      loyalty 50,000, oracle 25,000: adjusted = 250,000 x 2.25 =
//      562,500; deposit = 100,000,000 + 562,500 - 50,000 + 25,000 =
//      100,537,500.
// Each expectation is exactly the dollar corpus's expectation x100
// (10,630 -> 1,063,000; 6,190 -> 619,000; 1,005,375 ->
// 100,537,500), so the cents path agrees with the dollar path to
// the cent on the same inputs. One bench pass runs the whole corpus
// (all 3 shapes).
// ---------------------------------------------------------------------
const CALCULATE_DEPOSIT_CENTS_CASES: ReadonlyArray<{
  inputs: Parameters<typeof calculateDepositCents>[0];
  adjustedBaseFeeCents: number;
  depositCents: number;
}> = [
  {
    inputs: {
      creatorPoolCents: 1000000,
      baseFeeCents: 60000,
      complexityMultiplier: 1.0,
      loyaltyDiscountCents: 3000,
      oracleFeeCents: 6000,
    },
    adjustedBaseFeeCents: 60000,
    depositCents: 1063000,
  },
  {
    inputs: {
      creatorPoolCents: 500000,
      baseFeeCents: 80000,
      complexityMultiplier: 1.5,
      loyaltyDiscountCents: 5000,
      oracleFeeCents: 4000,
    },
    adjustedBaseFeeCents: 120000,
    depositCents: 619000,
  },
  {
    inputs: {
      creatorPoolCents: 100000000,
      baseFeeCents: 250000,
      complexityMultiplier: 2.25,
      loyaltyDiscountCents: 50000,
      oracleFeeCents: 25000,
    },
    adjustedBaseFeeCents: 562500,
    depositCents: 100537500,
  },
];

function checkCalculateDepositCentsCorpus(): void {
  for (const c of CALCULATE_DEPOSIT_CENTS_CASES) {
    const got = calculateDepositCents(c.inputs);
    if (
      got.creatorPoolCents !== c.inputs.creatorPoolCents ||
      got.baseFeeCents !== c.inputs.baseFeeCents ||
      got.complexityMultiplier !== c.inputs.complexityMultiplier ||
      got.loyaltyDiscountCents !== c.inputs.loyaltyDiscountCents ||
      got.oracleFeeCents !== c.inputs.oracleFeeCents ||
      got.adjustedBaseFeeCents !== c.adjustedBaseFeeCents ||
      got.depositCents !== c.depositCents
    ) {
      throw new Error("benchmark self-check failed: calculateDepositCents");
    }
  }
}
// Pre-check outside the timed loop: the whole corpus computes to
// its hand-computed expectations before any number is reported.
checkCalculateDepositCentsCorpus();

// One-time pins outside the timed loop:
// (a) the ±0¢ agreement with the dollar path: running
// calculateDeposit on the dollar mirror of each cents case gives
// exactly the cents expectation / 100 (verified by a probe run
// before this row was added — 10,630 -> 1,063,000; 6,190 ->
// 619,000; 1,005,375 -> 100,537,500 — never derived inside the
// timed loop).
for (const [i, c] of CALCULATE_DEPOSIT_CENTS_CASES.entries()) {
  const dollar = calculateDeposit({
    creatorPool: c.inputs.creatorPoolCents / 100,
    baseFee: c.inputs.baseFeeCents / 100,
    complexityMultiplier: c.inputs.complexityMultiplier,
    loyaltyDiscount: c.inputs.loyaltyDiscountCents / 100,
    oracleFee: c.inputs.oracleFeeCents / 100,
  });
  if (
    Math.round(dollar.deposit * 100) !== c.depositCents ||
    Math.round(dollar.adjustedBaseFee * 100) !== c.adjustedBaseFeeCents
  ) {
    throw new Error(
      `benchmark self-check failed: calculateDepositCents case ${i + 1} disagrees with calculateDeposit`,
    );
  }
}
// (b) rejection behaviour, unchanged by this row: a negative cent
// input and a fractional-cent input fail fast with the exact
// validation message; the 1e308-scale overflow shapes (a 1e308
// multiplier, and a 1.7e308 pool plus a 1e308 base fee) fail fast
// with the exact overflow message; the zero-fee boundary (all fees
// zero) returns the pool as the deposit. Deliberately NOT pinned:
// rejection at a 2^53-cent boundary — the implementation has no
// MAX_SAFE_INTEGER guard (probe-verified: a 2^53 pool is accepted),
// the overflow guard is the non-finite-deposit check.
function expectCentsThrow(
  inputs: Parameters<typeof calculateDepositCents>[0],
  message: string,
  where: string,
): void {
  let thrown: unknown;
  try {
    calculateDepositCents(inputs);
  } catch (err) {
    thrown = err;
  }
  if (!(thrown instanceof Error) || thrown.message !== message) {
    throw new Error(
      `benchmark self-check failed: calculateDepositCents ${where}: expected throw ${JSON.stringify(message)}, got ${thrown instanceof Error ? JSON.stringify(thrown.message) : "no throw"}`,
    );
  }
}
const CENTS_GOLDEN: Parameters<typeof calculateDepositCents>[0] = {
  creatorPoolCents: 1000000,
  baseFeeCents: 60000,
  complexityMultiplier: 1.0,
  loyaltyDiscountCents: 3000,
  oracleFeeCents: 6000,
};
expectCentsThrow(
  { ...CENTS_GOLDEN, creatorPoolCents: -1 },
  "creatorPoolCents must be a finite non-negative integer number of cents",
  "negative pool",
);
expectCentsThrow(
  { ...CENTS_GOLDEN, creatorPoolCents: 10.5 },
  "creatorPoolCents must be a finite non-negative integer number of cents",
  "fractional pool",
);
expectCentsThrow(
  { ...CENTS_GOLDEN, complexityMultiplier: 1e308 },
  "deposit computation overflowed: inputs too large",
  "1e308 multiplier overflow",
);
expectCentsThrow(
  // Stale shape fixed 2026-11-28 (backlog #1442 bench repair): the
  // 1.7e308 / 1e308 inputs predate the safe-integer input gate
  // (backlog #1417) and now hit the input validation instead of the
  // overflow path. The overflow case the tests pin
  // (feeCalculatorCents.test.ts) uses safe-integer inputs whose exact
  // sum is twice MAX_SAFE_INTEGER — unrepresentable, so it overflows.
  {
    ...CENTS_GOLDEN,
    creatorPoolCents: Number.MAX_SAFE_INTEGER,
    baseFeeCents: Number.MAX_SAFE_INTEGER,
    complexityMultiplier: 1,
  },
  "deposit computation overflowed: inputs too large",
  "huge pool plus huge base overflow",
);
{
  const zeroFee = calculateDepositCents({
    creatorPoolCents: 500000,
    baseFeeCents: 0,
    complexityMultiplier: 1.0,
    loyaltyDiscountCents: 0,
    oracleFeeCents: 0,
  });
  if (zeroFee.adjustedBaseFeeCents !== 0 || zeroFee.depositCents !== 500000) {
    throw new Error(
      "benchmark self-check failed: calculateDepositCents zero-fee boundary",
    );
  }
}

// ---------------------------------------------------------------------
// dispatchArbitration fixture: a fixed DISPUTED escrow prefix and a
// threshold-reached 5/9 quorum, both rebuilt on every iteration
// because the dispatch mutates the escrow (see the header: the
// rebuild cost is inside the timed region, so the reported number
// is a conservative lower bound on the dispatch-only throughput).
// The prefix is built once, outside the timed loop, by driving a
// real escrow on the shared fixed clock — FUND the golden 10,630
// at BASE_MS, then DISPUTE at BASE_MS + 1s — and detaching plain
// copies, exactly what a persisted audit log looks like (2 entries,
// ending DISPUTED). The quorum is rebuilt per iteration by
// `runQuorumToThreshold` above (a fresh `createQuorum` on the fixed
// clock approving dao-1..dao-5). Hand-pinned expectations, written
// from the documented arbitration semantics — never derived by
// calling dispatchArbitration itself: the call returns REFUNDED,
// the history grows by exactly one entry, and that entry is
// ARBITRATE_REFUND from DISPUTED to REFUNDED carrying the note
// "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" (approvalCount 5 over threshold 5, no caller note)
// at the pinned dispatch timestamp BASE_MS + 2s.
// ---------------------------------------------------------------------
const ARBITRATION_ESCROW_ID = "BENCH-ARB-001";
const ARBITRATION_AT = new Date(BASE_MS + 2000).toISOString();
const arbitrationPrefix: EscrowHistoryEntry[] = ((): EscrowHistoryEntry[] => {
  const escrow = new Escrow(ARBITRATION_ESCROW_ID);
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("DISPUTE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  if (escrow.state !== "DISPUTED" || escrow.history.length !== 2) {
    throw new Error("benchmark fixture failed: arbitration prefix shape");
  }
  return escrow.history.map((e) => ({ ...e }));
})();

function checkDispatchArbitration(): void {
  const escrow = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const quorum = runQuorumToThreshold();
  const historyBefore = escrow.history.length;
  const state = dispatchArbitration(escrow, quorum, "refund", undefined, {
    at: ARBITRATION_AT,
  });
  const last = escrow.history[escrow.history.length - 1]!;
  if (
    escrow.state !== "REFUNDED" ||
    state !== "REFUNDED" ||
    historyBefore !== arbitrationPrefix.length ||
    escrow.history.length !== historyBefore + 1 ||
    last.event !== "ARBITRATE_REFUND" ||
    last.from !== "DISPUTED" ||
    last.to !== "REFUNDED" ||
    last.note !== "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" ||
    last.at !== ARBITRATION_AT
  ) {
    throw new Error("benchmark self-check failed: dispatchArbitration");
  }
}
// Pre-check outside the timed loop: the rebuilt disputed escrow and
// threshold quorum dispatch to the hand-pinned refund outcome
// before any number is reported.
checkDispatchArbitration();

// ---------------------------------------------------------------------
// dispatchArbitration "split" fixture (backlog #1595): the same
// fixed DISPUTED escrow prefix and threshold-reached 5/9 quorum as
// the plain arbitration row above — the split outcome's cost path,
// the third outcome the refund row never exercises. The split is
// the #1449 golden 70/30 division of the locked 10,630 — creator
// 744,100 cents, sponsor 318,900 cents — the same shares the
// dispatch tests pin (`test/arbitrationSplit.test.ts`) and the
// `settleArbitrationSplitCents` row settles. Hand-pinned
// expectations, written from the documented split semantics in
// src/stateMachine.ts and src/arbitration.ts — never derived by
// calling dispatchArbitration itself: the call returns RELEASED,
// the history grows by exactly one entry, and that entry is
// ARBITRATE_SPLIT from DISPUTED to RELEASED carrying the golden
// `splitCents` verbatim and the note
// "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" (approvalCount 5
// over threshold 5, no caller note) at the pinned dispatch
// timestamp BASE_MS + 2s, and the full hash chain still verifies
// (the split entry is hash-chained like every other entry).
// ---------------------------------------------------------------------
const ARBITRATION_SPLIT_70_30 = { creatorCents: 744100, sponsorCents: 318900 };

function checkDispatchArbitrationSplit(): void {
  const escrow = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const quorum = runQuorumToThreshold();
  const historyBefore = escrow.history.length;
  const state = dispatchArbitration(escrow, quorum, "split", undefined, {
    at: ARBITRATION_AT,
    split: ARBITRATION_SPLIT_70_30,
  });
  const last = escrow.history[escrow.history.length - 1]!;
  if (
    escrow.state !== "RELEASED" ||
    state !== "RELEASED" ||
    historyBefore !== arbitrationPrefix.length ||
    escrow.history.length !== historyBefore + 1 ||
    last.event !== "ARBITRATE_SPLIT" ||
    last.from !== "DISPUTED" ||
    last.to !== "RELEASED" ||
    last.splitCents?.creatorCents !== ARBITRATION_SPLIT_70_30.creatorCents ||
    last.splitCents?.sponsorCents !== ARBITRATION_SPLIT_70_30.sponsorCents ||
    last.note !== "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" ||
    last.at !== ARBITRATION_AT ||
    verifyHistoryChain(escrow.history) !== true
  ) {
    throw new Error("benchmark self-check failed: dispatchArbitration split");
  }
}
// Pre-check outside the timed loop: the rebuilt disputed escrow and
// threshold quorum dispatch to the hand-pinned split outcome before
// any number is reported.
checkDispatchArbitrationSplit();

function checkDispatchArbitrationSplitMissing(): void {
  // Split-less twin, pinned once outside the timed loop: a split
  // without amounts is refused with the exact error and the escrow
  // is left untouched — the split amounts are the event.
  const escrow = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const quorum = runQuorumToThreshold();
  let thrown: unknown;
  try {
    dispatchArbitration(escrow, quorum, "split", undefined, {
      at: ARBITRATION_AT,
    });
  } catch (error) {
    thrown = error;
  }
  if (
    !(thrown instanceof Error) ||
    thrown.message !==
      "split is required on ARBITRATE_SPLIT: the split amounts are the event" ||
    escrow.state !== "DISPUTED" ||
    escrow.history.length !== arbitrationPrefix.length
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration split missing amounts",
    );
  }
}
checkDispatchArbitrationSplitMissing();

function checkDispatchArbitrationSplitWrongSum(): void {
  // Wrong-sum twin, pinned once outside the timed loop: a split
  // one cent short of the locked 1,063,000 is refused with the
  // exact error and the escrow is left untouched — a split divides
  // the whole balance, so nothing may stay locked.
  const escrow = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const quorum = runQuorumToThreshold();
  let thrown: unknown;
  try {
    dispatchArbitration(escrow, quorum, "split", undefined, {
      at: ARBITRATION_AT,
      split: { creatorCents: 744100, sponsorCents: 318899 },
    });
  } catch (error) {
    thrown = error;
  }
  if (
    !(thrown instanceof Error) ||
    thrown.message !==
      "split amounts must equal the locked balance: creator 744100 + sponsor 318899 = 1062999 cents but 1063000 cents are still locked" ||
    escrow.state !== "DISPUTED" ||
    escrow.history.length !== arbitrationPrefix.length
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration split wrong sum",
    );
  }
}
checkDispatchArbitrationSplitWrongSum();

// ---------------------------------------------------------------------
// isOverdue fixture: a fixed 4-case corpus judged against one
// injected fixed instant IS_OVERDUE_NOW = BASE + 90 days (the same
// screening instant as the watchdog batch). The four escrows are
// built once, outside the timed loop, by driving real escrows on
// the shared fixed clock; `isOverdue` is pure, so the same four
// instances are re-judged on every iteration. Hand-pinned
// expectations, written from the documented semantics in
// src/stateMachine.ts — never derived by calling isOverdue
// itself (cross-checked against test/deadline.test.ts):
//   1. FUNDED, deadline BASE+30d (past)               -> true
//   2. FUNDED, deadline BASE+120d (future)            -> false
//   3. FUNDED, no deadline                            -> false
//   4. RELEASED (terminal), deadline BASE+30d (past) -> false
// One bench pass judges all 4 cases once.
// ---------------------------------------------------------------------
const IS_OVERDUE_NOW = new Date(BASE_MS + 90 * DAY_MS);
const IS_OVERDUE_CASES: ReadonlyArray<{
  escrow: Escrow;
  expected: boolean;
}> = (() => {
  const overdue = watchdogFunded(
    "BENCH-OVERDUE-001",
    BASE_MS,
    BASE_MS + 30 * DAY_MS,
  );
  const future = watchdogFunded(
    "BENCH-OVERDUE-002",
    BASE_MS,
    BASE_MS + 120 * DAY_MS,
  );
  const noDeadline = watchdogFunded("BENCH-OVERDUE-003", BASE_MS);
  const terminal = watchdogFunded(
    "BENCH-OVERDUE-004",
    BASE_MS,
    BASE_MS + 30 * DAY_MS,
  );
  terminal.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: isoAt(BASE_MS + 1 * DAY_MS),
  });
  terminal.dispatch("VERIFY_PASS", undefined, undefined, {
    at: isoAt(BASE_MS + 2 * DAY_MS),
  });
  terminal.dispatch("RELEASE", undefined, undefined, {
    at: isoAt(BASE_MS + 3 * DAY_MS),
  });
  if (terminal.state !== "RELEASED" || !terminal.isTerminal) {
    throw new Error("benchmark fixture failed: isOverdue terminal shape");
  }
  return [
    { escrow: overdue, expected: true },
    { escrow: future, expected: false },
    { escrow: noDeadline, expected: false },
    { escrow: terminal, expected: false },
  ];
})();

function checkIsOverdueCorpus(): void {
  for (const c of IS_OVERDUE_CASES) {
    if (isOverdue(c.escrow, IS_OVERDUE_NOW) !== c.expected) {
      throw new Error("benchmark self-check failed: isOverdue");
    }
  }
}
// Pre-check outside the timed loop: every case judges to its
// hand-pinned expectation before any number is reported.
checkIsOverdueCorpus();

// ---------------------------------------------------------------------
// setDeadline/clearDeadline write-cycle fixture: ONE shared FUNDED
// escrow (watchdogFunded at BASE, deposit 1000, 1 history entry, no
// deadline initially). Every timed iteration runs one full write
// cycle on that same escrow and leaves it exactly as it found it:
//   1. setDeadline(new Date(BASE + 30 days)) — a Date input — then
//      getDeadline() must read back the hand-pinned canonical
//      literal "2026-01-31T00:00:00.000Z";
//   2. setDeadline("2026-05-01T00:00:00.000Z") — a string input at
//      BASE + 120 days — overwrites, and getDeadline() must read
//      back that literal;
//   3. clearDeadline() — then getDeadline() must read back
//      undefined, the fixture's initial state, so the next
//      iteration starts from the same shape.
// The expected literals are written out separately from the inputs
// (a Date computed from BASE_MS for step 1), so a drift on either
// side fails the check. State (FUNDED) and history length (1) are
// checked on every iteration: a deadline write is configuration,
// never a dispatch. Hand-pinned from the documented semantics in
// src/stateMachine.ts, cross-checked against test/deadline.test.ts.
// ---------------------------------------------------------------------
const deadlineWriteEscrow = watchdogFunded(
  "BENCH-DEADLINE-WRITE-001",
  BASE_MS,
);
if (
  deadlineWriteEscrow.state !== "FUNDED" ||
  deadlineWriteEscrow.history.length !== 1 ||
  deadlineWriteEscrow.getDeadline() !== undefined
) {
  throw new Error("benchmark fixture failed: deadline write-cycle shape");
}

function runDeadlineWriteCycle(): void {
  deadlineWriteEscrow.setDeadline(new Date(BASE_MS + 30 * DAY_MS));
  if (deadlineWriteEscrow.getDeadline() !== "2026-01-31T00:00:00.000Z") {
    throw new Error(
      "benchmark self-check failed: setDeadline/clearDeadline write cycle (initial set)",
    );
  }
  deadlineWriteEscrow.setDeadline("2026-05-01T00:00:00.000Z");
  if (deadlineWriteEscrow.getDeadline() !== "2026-05-01T00:00:00.000Z") {
    throw new Error(
      "benchmark self-check failed: setDeadline/clearDeadline write cycle (overwrite)",
    );
  }
  deadlineWriteEscrow.clearDeadline();
  if (
    deadlineWriteEscrow.getDeadline() !== undefined ||
    deadlineWriteEscrow.state !== "FUNDED" ||
    deadlineWriteEscrow.history.length !== 1
  ) {
    throw new Error(
      "benchmark self-check failed: setDeadline/clearDeadline write cycle (clear)",
    );
  }
}
// Pre-check outside the timed loop: one full cycle runs clean
// before any number is reported.
runDeadlineWriteCycle();

// Deadline write probes (outside the timed loop, never timed, on
// probe escrows separate from the shared timed fixture):
//   - illegal inputs throw their exact hand-pinned messages and
//     leave nothing stored on a fresh escrow;
//   - an illegal attempt after a valid set preserves the stored
//     value (validation runs before assignment);
//   - a non-canonical parseable input is stored normalized to
//     canonical ISO-8601;
//   - terminal behaviour: the setter carries no state guard, so a
//     RELEASED escrow stores a past deadline and reads it back,
//     yet isOverdue still judges it false — terminal states are
//     never overdue (test/deadline.test.ts pins the same shape).
{
  const probe = new Escrow("BENCH-DEADLINE-WRITE-PROBE");
  let stringError: unknown;
  try {
    probe.setDeadline("not-a-date");
  } catch (err) {
    stringError = err;
  }
  if (
    !(stringError instanceof Error) ||
    stringError.message !== "invalid deadline: not-a-date" ||
    probe.getDeadline() !== undefined
  ) {
    throw new Error(
      "benchmark fixture failed: deadline write probe (string rejection)",
    );
  }
  let dateError: unknown;
  try {
    probe.setDeadline(new Date(NaN));
  } catch (err) {
    dateError = err;
  }
  if (
    !(dateError instanceof Error) ||
    dateError.message !== "invalid deadline: Invalid Date" ||
    probe.getDeadline() !== undefined
  ) {
    throw new Error(
      "benchmark fixture failed: deadline write probe (Date rejection)",
    );
  }
  probe.setDeadline("2027-1-1");
  if (probe.getDeadline() !== "2027-01-01T00:00:00.000Z") {
    throw new Error(
      "benchmark fixture failed: deadline write probe (normalization)",
    );
  }
  let preservedError: unknown;
  try {
    probe.setDeadline("not-a-date");
  } catch (err) {
    preservedError = err;
  }
  if (
    !(preservedError instanceof Error) ||
    preservedError.message !== "invalid deadline: not-a-date" ||
    probe.getDeadline() !== "2027-01-01T00:00:00.000Z"
  ) {
    throw new Error(
      "benchmark fixture failed: deadline write probe (stored value preserved)",
    );
  }
  const terminalProbe = runReleasedLifecycle("BENCH-DEADLINE-WRITE-TERMINAL");
  terminalProbe.setDeadline(new Date(BASE_MS + 30 * DAY_MS));
  if (
    terminalProbe.state !== "RELEASED" ||
    terminalProbe.getDeadline() !== "2026-01-31T00:00:00.000Z" ||
    isOverdue(terminalProbe, IS_OVERDUE_NOW) !== false
  ) {
    throw new Error(
      "benchmark fixture failed: deadline write probe (terminal behaviour)",
    );
  }
  terminalProbe.clearDeadline();
  if (terminalProbe.getDeadline() !== undefined) {
    throw new Error(
      "benchmark fixture failed: deadline write probe (terminal clear)",
    );
  }
}

// ---------------------------------------------------------------------
// assertNonNegativeMoney fixture: a fixed legal corpus and a fixed
// illegal corpus, both hand-pinned from the documented semantics in
// src/stateMachine.ts (a monetary input must be a finite,
// non-negative number; anything else throws
// `${name} must be a finite non-negative number`) — cross-checked
// against test/inputValidation.test.ts, never derived by calling
// the guard itself:
//   legal (must pass without throwing): 0, 0.01, 10630 (the golden
//     deposit), 1000000.25 (a large amount with cents)
//   illegal (must throw the exact message below, with name
//     "amount"): -1, NaN, Infinity, -Infinity, "10630" (a numeric
//     string), undefined, null
// One bench pass runs the whole legal corpus once. The illegal
// corpus is asserted ONCE, outside the timed loop (see
// checkMoneyGuardIllegalCorpus below) — only the legal branch is
// timed, so the reported number is the steady-state cost a valid
// dispatch pays, with no exception construction in the timed
// region.
// ---------------------------------------------------------------------
const MONEY_GUARD_NAME = "amount";
const MONEY_GUARD_ERROR = "amount must be a finite non-negative number";
const MONEY_GUARD_LEGAL: readonly unknown[] = [0, 0.01, 10630, 1000000.25];
const MONEY_GUARD_ILLEGAL: readonly unknown[] = [
  -1,
  NaN,
  Infinity,
  -Infinity,
  "10630",
  undefined,
  null,
];

function checkMoneyGuardLegalCorpus(): void {
  for (const value of MONEY_GUARD_LEGAL) {
    assertNonNegativeMoney(MONEY_GUARD_NAME, value);
  }
}

function checkMoneyGuardIllegalCorpus(): void {
  for (const value of MONEY_GUARD_ILLEGAL) {
    let message: string | undefined;
    try {
      assertNonNegativeMoney(MONEY_GUARD_NAME, value);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    if (message !== MONEY_GUARD_ERROR) {
      throw new Error("benchmark self-check failed: assertNonNegativeMoney");
    }
  }
}
// Pre-checks outside the timed loop: the legal corpus passes and
// every illegal value throws the exact hand-pinned message before
// any number is reported.
checkMoneyGuardLegalCorpus();
checkMoneyGuardIllegalCorpus();

// ---------------------------------------------------------------------
// transitionTableJson fixture: no input — the function exports the
// whole transition table. Expectations are hand-pinned from the
// committed snapshot test/__snapshots__/transitionTable.snapshot.json
// (cross-checked against test/transitionSnapshot.test.ts, which pins
// the same 17-edge count and trailing-newline shape), never derived
// by calling transitionTable() or transitionTableJson() itself:
//   edge count 18; first edge CREATED / FUND / FUNDED; the release
//   edge VERIFIED / RELEASE / RELEASED at index 13; last edge
//   DISPUTED / ARBITRATE_SPLIT / RELEASED; every edge's keys in the
//   pinned order from,event,to; the raw text ends with "]\n" and
//   not "]\n\n".
// ---------------------------------------------------------------------
const TRANSITION_TABLE_JSON_EDGE_COUNT = 19;
const TRANSITION_TABLE_JSON_FIRST = { from: "CREATED", event: "FUND", to: "FUNDED" };
const TRANSITION_TABLE_JSON_RELEASE_INDEX = 13;
const TRANSITION_TABLE_JSON_RELEASE = { from: "VERIFIED", event: "RELEASE", to: "RELEASED" };
const TRANSITION_TABLE_JSON_LAST = { from: "DISPUTED", event: "ARBITRATE_SPLIT", to: "RELEASED" };

function checkTransitionTableJson(): void {
  const text = transitionTableJson();
  if (!text.endsWith("]\n") || text.endsWith("]\n\n")) {
    throw new Error("benchmark self-check failed: transitionTableJson shape");
  }
  const edges = JSON.parse(text) as Array<{ from: string; event: string; to: string }>;
  const pinned = (edge: { from: string; event: string; to: string }, expected: typeof TRANSITION_TABLE_JSON_FIRST) =>
    edge.from === expected.from && edge.event === expected.event && edge.to === expected.to;
  if (
    edges.length !== TRANSITION_TABLE_JSON_EDGE_COUNT ||
    !pinned(edges[0]!, TRANSITION_TABLE_JSON_FIRST) ||
    !pinned(edges[TRANSITION_TABLE_JSON_RELEASE_INDEX]!, TRANSITION_TABLE_JSON_RELEASE) ||
    !pinned(edges[edges.length - 1]!, TRANSITION_TABLE_JSON_LAST) ||
    edges.some((edge) => Object.keys(edge).join(",") !== "from,event,to")
  ) {
    throw new Error("benchmark self-check failed: transitionTableJson");
  }
}
// Pre-check outside the timed loop: the export parses and matches
// every hand-pinned expectation before any number is reported.
checkTransitionTableJson();

// ---------------------------------------------------------------------
// transitionTable fixture: no input — the function builds the whole
// transition table as plain objects. Expectations are hand-pinned
// from the committed snapshot
// test/__snapshots__/transitionTable.snapshot.json (19 edges, in
// declaration order, written out in full below), never derived by
// calling transitionTable() itself:
//   edge count 18; every edge in the pinned order with keys in the
//   pinned order from,event,to; the shared pinned first / release
//   (index 13) / last edges are the same constants the
//   transitionTableJson bench pins, so the per-iteration check also
//   spot-checks consistency with the JSON edge set. Outside the
//   timed loop, an exhaustive check compares the full edge set to
//   the parsed transitionTableJson() edge set edge for edge and
//   confirms the hand-pinned non-existent edge
//   CREATED / RELEASE / RELEASED is absent from both.
// ---------------------------------------------------------------------
const TRANSITION_TABLE_EDGE_COUNT = 19;
const TRANSITION_TABLE_EDGES: readonly TransitionEdge[] = [
  { from: "CREATED", event: "FUND", to: "FUNDED" },
  { from: "CREATED", event: "EXPIRE", to: "EXPIRED" },
  { from: "FUNDED", event: "FUND", to: "FUNDED" },
  { from: "FUNDED", event: "PARTIAL_RELEASE", to: "FUNDED" },
  { from: "FUNDED", event: "PARTIAL_REFUND", to: "FUNDED" },
  { from: "FUNDED", event: "SUBMIT_MILESTONE", to: "MILESTONE_SUBMITTED" },
  { from: "FUNDED", event: "DISPUTE", to: "DISPUTED" },
  { from: "FUNDED", event: "EXPIRE", to: "EXPIRED" },
  { from: "MILESTONE_SUBMITTED", event: "VERIFY_PASS", to: "VERIFIED" },
  { from: "MILESTONE_SUBMITTED", event: "VERIFY_FAIL", to: "DISPUTED" },
  { from: "MILESTONE_SUBMITTED", event: "PARTIAL_RELEASE", to: "FUNDED" },
  { from: "MILESTONE_SUBMITTED", event: "DISPUTE", to: "DISPUTED" },
  { from: "MILESTONE_SUBMITTED", event: "EXPIRE", to: "EXPIRED" },
  { from: "VERIFIED", event: "RELEASE", to: "RELEASED" },
  { from: "VERIFIED", event: "DISPUTE", to: "DISPUTED" },
  { from: "VERIFIED", event: "EXPIRE", to: "EXPIRED" },
  { from: "DISPUTED", event: "ARBITRATE_RELEASE", to: "RELEASED" },
  { from: "DISPUTED", event: "ARBITRATE_REFUND", to: "REFUNDED" },
  { from: "DISPUTED", event: "ARBITRATE_SPLIT", to: "RELEASED" },
];
const TRANSITION_TABLE_ABSENT_EDGE: TransitionEdge = {
  from: "CREATED",
  event: "RELEASE",
  to: "RELEASED",
};
const transitionTableTriple = (edge: TransitionEdge): string =>
  `${edge.from}/${edge.event}/${edge.to}`;

function checkTransitionTable(): void {
  const edges = transitionTable();
  if (
    edges.length !== TRANSITION_TABLE_EDGE_COUNT ||
    edges.some(
      (edge, i) =>
        transitionTableTriple(edge) !==
          transitionTableTriple(TRANSITION_TABLE_EDGES[i]!) ||
        Object.keys(edge).join(",") !== "from,event,to",
    ) ||
    transitionTableTriple(edges[0]!) !==
      `${TRANSITION_TABLE_JSON_FIRST.from}/${TRANSITION_TABLE_JSON_FIRST.event}/${TRANSITION_TABLE_JSON_FIRST.to}` ||
    transitionTableTriple(
      edges[TRANSITION_TABLE_JSON_RELEASE_INDEX]!,
    ) !==
      `${TRANSITION_TABLE_JSON_RELEASE.from}/${TRANSITION_TABLE_JSON_RELEASE.event}/${TRANSITION_TABLE_JSON_RELEASE.to}` ||
    transitionTableTriple(edges[edges.length - 1]!) !==
      `${TRANSITION_TABLE_JSON_LAST.from}/${TRANSITION_TABLE_JSON_LAST.event}/${TRANSITION_TABLE_JSON_LAST.to}`
  ) {
    throw new Error("benchmark self-check failed: transitionTable");
  }
}
// Pre-check outside the timed loop: the pure construction matches
// every hand-pinned expectation before any number is reported.
checkTransitionTable();
// Exhaustive check outside the timed loop: the pure edge set equals
// the parsed transitionTableJson() edge set edge for edge, and the
// pinned non-existent edge is absent from both.
{
  const pureTriples = transitionTable().map(transitionTableTriple);
  const jsonTriples = (
    JSON.parse(transitionTableJson()) as TransitionEdge[]
  ).map(transitionTableTriple);
  const absent = transitionTableTriple(TRANSITION_TABLE_ABSENT_EDGE);
  if (
    pureTriples.length !== TRANSITION_TABLE_EDGE_COUNT ||
    jsonTriples.length !== TRANSITION_TABLE_EDGE_COUNT ||
    pureTriples.some((triple, i) => triple !== jsonTriples[i]) ||
    pureTriples.includes(absent) ||
    jsonTriples.includes(absent)
  ) {
    throw new Error(
      "benchmark fixture failed: transitionTable exhaustive JSON consistency / absent-edge check",
    );
  }
}

// ---------------------------------------------------------------------
// stateDiagram fixture: no input — the function renders the whole
// transition table as a fenced Mermaid block. Expectations are
// hand-pinned from the committed snapshot
// test/__snapshots__/transitionTable.snapshot.json (19 edges) and
// test/diagram.test.ts (26 lines: 2 header lines + the start line
// + 19 edges + 3 terminal lines + the closing fence), never derived
// by calling transitionTable() or stateDiagram() itself:
//   all 19 edge lines, written out in full in declaration order;
//   the start line pins CREATED as the first declared state; the
//   terminal lines pin RELEASED / REFUNDED / EXPIRED (the states
//   with no outgoing edges, in declaration order); and all 8
//   declared states appear as a source or target of an edge line
//   or as the start / a terminal line.
// ---------------------------------------------------------------------
const STATE_DIAGRAM_EDGE_LINES: readonly string[] = [
  "    CREATED --> FUNDED : FUND",
  "    CREATED --> EXPIRED : EXPIRE",
  "    FUNDED --> FUNDED : FUND",
  "    FUNDED --> FUNDED : PARTIAL_RELEASE",
  "    FUNDED --> FUNDED : PARTIAL_REFUND",
  "    FUNDED --> MILESTONE_SUBMITTED : SUBMIT_MILESTONE",
  "    FUNDED --> DISPUTED : DISPUTE",
  "    FUNDED --> EXPIRED : EXPIRE",
  "    MILESTONE_SUBMITTED --> VERIFIED : VERIFY_PASS",
  "    MILESTONE_SUBMITTED --> DISPUTED : VERIFY_FAIL",
  "    MILESTONE_SUBMITTED --> FUNDED : PARTIAL_RELEASE",
  "    MILESTONE_SUBMITTED --> DISPUTED : DISPUTE",
  "    MILESTONE_SUBMITTED --> EXPIRED : EXPIRE",
  "    VERIFIED --> RELEASED : RELEASE",
  "    VERIFIED --> DISPUTED : DISPUTE",
  "    VERIFIED --> EXPIRED : EXPIRE",
  "    DISPUTED --> RELEASED : ARBITRATE_RELEASE",
  "    DISPUTED --> REFUNDED : ARBITRATE_REFUND",
  "    DISPUTED --> RELEASED : ARBITRATE_SPLIT",
];
const STATE_DIAGRAM_STATES: readonly string[] = [
  "CREATED",
  "FUNDED",
  "MILESTONE_SUBMITTED",
  "VERIFIED",
  "DISPUTED",
  "RELEASED",
  "REFUNDED",
  "EXPIRED",
];
const STATE_DIAGRAM_TERMINAL_LINES: readonly string[] = [
  "    RELEASED --> [*]",
  "    REFUNDED --> [*]",
  "    EXPIRED --> [*]",
];

function checkStateDiagram(): void {
  const lines = stateDiagram().split("\n");
  if (
    lines.length !== 26 ||
    lines[0] !== "```mermaid" ||
    lines[1] !== "stateDiagram-v2" ||
    lines[2] !== "    [*] --> CREATED" ||
    lines[lines.length - 1] !== "```"
  ) {
    throw new Error("benchmark self-check failed: stateDiagram shape");
  }
  const edgeLines = lines.slice(3, 3 + STATE_DIAGRAM_EDGE_LINES.length);
  if (
    edgeLines.length !== STATE_DIAGRAM_EDGE_LINES.length ||
    edgeLines.some((line, i) => line !== STATE_DIAGRAM_EDGE_LINES[i])
  ) {
    throw new Error("benchmark self-check failed: stateDiagram edges");
  }
  const terminalLines = lines.slice(
    3 + STATE_DIAGRAM_EDGE_LINES.length,
    3 + STATE_DIAGRAM_EDGE_LINES.length + STATE_DIAGRAM_TERMINAL_LINES.length,
  );
  if (
    terminalLines.some((line, i) => line !== STATE_DIAGRAM_TERMINAL_LINES[i])
  ) {
    throw new Error("benchmark self-check failed: stateDiagram terminals");
  }
  for (const state of STATE_DIAGRAM_STATES) {
    if (
      !edgeLines.some(
        (line) => line.startsWith(`    ${state} -->`) || line.includes(`--> ${state} `) || line.includes(`--> ${state} :`),
      ) &&
      lines[2] !== `    [*] --> ${state}` &&
      !terminalLines.includes(`    ${state} --> [*]`)
    ) {
      throw new Error("benchmark self-check failed: stateDiagram states");
    }
  }
}
// Pre-check outside the timed loop: the rendering matches every
// hand-pinned expectation before any number is reported.
checkStateDiagram();

// ---------------------------------------------------------------------
// readmeDiagramInSync fixture: no input — the checker reads this
// repo's README.md (the only file this bench reads), regenerates the
// diagram, and reports whether the exact block is embedded. The
// expectation is hand-pinned as `true` from the test suite's own
// sync assertions (test/diagram.test.ts: "README embeds the exact
// generated diagram block" and the CLI `--check` pass), never
// derived by reading the README in the bench itself.
// ---------------------------------------------------------------------
const README_DIAGRAM_IN_SYNC_EXPECTED = true;

function checkReadmeDiagramInSync(): void {
  if (readmeDiagramInSync() !== README_DIAGRAM_IN_SYNC_EXPECTED) {
    throw new Error("benchmark self-check failed: readmeDiagramInSync");
  }
}
// Pre-check outside the timed loop: the README is in sync before any
// number is reported.
checkReadmeDiagramInSync();

// ---------------------------------------------------------------------
// Subscribe fixture: one fixed collecting listener subscribed to a
// fresh escrow BEFORE any dispatch, then the escrow is driven through
// the same fixed full lifecycle as `runLifecycle()` (the LIFECYCLE
// table above: same events, amounts, and per-step timestamp offsets
// from BASE_MS).
// Hand-written expectations — written out here from the transition
// table in src/stateMachine.ts and cross-checked against
// test/subscribe.test.ts, never derived by calling subscribe itself:
//   - exactly 4 notifications, one per successful dispatch, in
//     dispatch order, with these (event, from, to) triples:
//       FUND             CREATED            -> FUNDED
//       SUBMIT_MILESTONE FUNDED             -> MILESTONE_SUBMITTED
//       VERIFY_PASS      MILESTONE_SUBMITTED -> VERIFIED
//       RELEASE          VERIFIED           -> RELEASED
//   - notification i carries the audit entry appended by dispatch i:
//     its seq is i + 1 and every recorded field (event, from, to,
//     at, actor, note, amount, evidence, hash-chain links) equals
//     history[i] field for field;
//   - the escrow has exactly 1 listener while subscribed.
// ---------------------------------------------------------------------
const SUBSCRIBE_EXPECTED: Array<{
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
}> = [
  { event: "FUND", from: "CREATED", to: "FUNDED" },
  { event: "SUBMIT_MILESTONE", from: "FUNDED", to: "MILESTONE_SUBMITTED" },
  { event: "VERIFY_PASS", from: "MILESTONE_SUBMITTED", to: "VERIFIED" },
  { event: "RELEASE", from: "VERIFIED", to: "RELEASED" },
];
type SubscribeNotification = {
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
  entry: EscrowHistoryEntry;
};
function runSubscribedLifecycle(): {
  escrow: Escrow;
  notifications: SubscribeNotification[];
} {
  const escrow = new Escrow("BENCH-SUB-001");
  const notifications: SubscribeNotification[] = [];
  escrow.subscribe((event, from, to, entry) => {
    notifications.push({ event, from, to, entry });
  });
  LIFECYCLE.forEach(({ event, amount }, i) => {
    escrow.dispatch(event, undefined, amount, {
      at: new Date(BASE_MS + i * 1000).toISOString(),
    });
  });
  return { escrow, notifications };
}
function checkSubscribe(
  escrow: Escrow,
  notifications: SubscribeNotification[],
  where: string,
): void {
  if (
    escrow.state !== "RELEASED" ||
    escrow.listenerCount !== 1 ||
    escrow.history.length !== SUBSCRIBE_EXPECTED.length ||
    notifications.length !== SUBSCRIBE_EXPECTED.length
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 0; i < SUBSCRIBE_EXPECTED.length; i++) {
    const n = notifications[i]!;
    const expected = SUBSCRIBE_EXPECTED[i]!;
    const entry = escrow.history[i]!;
    if (
      n.event !== expected.event ||
      n.from !== expected.from ||
      n.to !== expected.to ||
      n.entry.seq !== i + 1 ||
      n.entry.event !== entry.event ||
      n.entry.from !== entry.from ||
      n.entry.to !== entry.to ||
      n.entry.at !== entry.at ||
      n.entry.actor !== entry.actor ||
      n.entry.note !== entry.note ||
      n.entry.amount !== entry.amount ||
      n.entry.evidence !== entry.evidence ||
      n.entry.prevHash !== entry.prevHash ||
      n.entry.hash !== entry.hash
    ) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
}
// One-time validation (outside the timed loop): a subscribed
// lifecycle produces exactly the hand-written notification
// sequence, entry for entry against the escrow's history.
{
  const { escrow, notifications } = runSubscribedLifecycle();
  checkSubscribe(escrow, notifications, "subscribe fixture");
}
// One-time unsubscribe validation (outside the timed loop): after
// unsubscribe, a further successful dispatch notifies nobody —
// the count stays at the 1 notification collected before it,
// while the escrow itself still moves (hand-written expectations
// from test/subscribe.test.ts: unsubscribe stops delivery and is
// idempotent).
{
  const escrow = new Escrow("BENCH-SUB-002");
  let count = 0;
  const unsubscribe = escrow.subscribe(() => {
    count++;
  });
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  unsubscribe();
  unsubscribe();
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  if (
    count !== 1 ||
    escrow.listenerCount !== 0 ||
    escrow.state !== "MILESTONE_SUBMITTED" ||
    escrow.history.length !== 2
  ) {
    throw new Error("benchmark self-check failed: subscribe unsubscribe");
  }
}
// One-time isolation validation (outside the timed loop): a
// throwing listener neither breaks the dispatch nor starves its
// peer — the dispatch returns the new state, the audit entry is
// appended, and the peer still receives the notification
// (hand-written expectations from test/subscribe.test.ts).
{
  const escrow = new Escrow("BENCH-SUB-003");
  const seen: string[] = [];
  escrow.subscribe(() => {
    throw new Error("bench: bad fan-out consumer");
  });
  escrow.subscribe(() => {
    seen.push("peer");
  });
  const to = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  if (
    to !== "FUNDED" ||
    escrow.history.length !== 1 ||
    escrow.history[0]!.event !== "FUND" ||
    seen.length !== 1
  ) {
    throw new Error("benchmark self-check failed: subscribe isolation");
  }
}

// ---------------------------------------------------------------------
// Subscribe onError fixture: one pinned throwing listener subscribed
// to a fresh escrow with a collecting `onError`, then the escrow is
// driven through a fixed short chain — the first three steps of the
// LIFECYCLE table above (same events, amounts, and per-step timestamp
// offsets from BASE_MS), ending VERIFIED.
// Hand-written expectations — written out here from the documented
// `subscribe()` semantics in src/stateMachine.ts and cross-checked
// against test/subscribe.test.ts, never derived by calling subscribe
// itself:
//   - all three dispatches succeed (a throwing listener never breaks
//     dispatch): the returned states are FUNDED,
//     MILESTONE_SUBMITTED, VERIFIED in order, and the escrow ends
//     VERIFIED with exactly 3 history entries;
//   - `onError` receives exactly 3 reports, one per dispatch, in
//     dispatch order, each carrying the pinned listener error message
//     and the context of its dispatch:
//       FUND             CREATED            -> FUNDED
//       SUBMIT_MILESTONE FUNDED             -> MILESTONE_SUBMITTED
//       VERIFY_PASS      MILESTONE_SUBMITTED -> VERIFIED
//     (the first report's context is FUND CREATED -> FUNDED);
//   - the escrow has exactly 1 listener while subscribed.
// Outside the timed loop, a probe escrow pins that an `onError` that
// itself throws is swallowed too (its FUND dispatch still returns
// FUNDED with 1 history entry), and a non-function `onError` is
// pinned to its exact rejection message at subscribe time,
// registering nothing.
// ---------------------------------------------------------------------
const SUBSCRIBE_ONERROR_LISTENER_ERROR =
  "bench: onError fan-out consumer blew up";
const SUBSCRIBE_ONERROR_INVALID_ERROR =
  "invalid subscribe: onError must be a function, got string";
const SUBSCRIBE_ONERROR_EXPECTED_STATES: readonly EscrowState[] = [
  "FUNDED",
  "MILESTONE_SUBMITTED",
  "VERIFIED",
];
const SUBSCRIBE_ONERROR_EXPECTED_REPORTS: ReadonlyArray<{
  message: string;
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
}> = [
  {
    message: SUBSCRIBE_ONERROR_LISTENER_ERROR,
    event: "FUND",
    from: "CREATED",
    to: "FUNDED",
  },
  {
    message: SUBSCRIBE_ONERROR_LISTENER_ERROR,
    event: "SUBMIT_MILESTONE",
    from: "FUNDED",
    to: "MILESTONE_SUBMITTED",
  },
  {
    message: SUBSCRIBE_ONERROR_LISTENER_ERROR,
    event: "VERIFY_PASS",
    from: "MILESTONE_SUBMITTED",
    to: "VERIFIED",
  },
];
type SubscribeOnErrorReport = {
  message: string;
  event: EscrowEvent;
  from: EscrowState;
  to: EscrowState;
};
function runSubscribeOnError(): {
  escrow: Escrow;
  reports: SubscribeOnErrorReport[];
  states: EscrowState[];
} {
  const escrow = new Escrow("BENCH-SUB-ONERROR-001");
  const reports: SubscribeOnErrorReport[] = [];
  escrow.subscribe(
    () => {
      throw new Error(SUBSCRIBE_ONERROR_LISTENER_ERROR);
    },
    {
      onError: (err, ctx) => {
        reports.push({
          message: err instanceof Error ? err.message : String(err),
          event: ctx.event,
          from: ctx.from,
          to: ctx.to,
        });
      },
    },
  );
  const states: EscrowState[] = [];
  LIFECYCLE.slice(0, 3).forEach(({ event, amount }, i) => {
    states.push(
      escrow.dispatch(event, undefined, amount, {
        at: new Date(BASE_MS + i * 1000).toISOString(),
      }),
    );
  });
  return { escrow, reports, states };
}
function checkSubscribeOnError(
  escrow: Escrow,
  reports: SubscribeOnErrorReport[],
  states: EscrowState[],
  where: string,
): void {
  if (
    escrow.state !== "VERIFIED" ||
    escrow.listenerCount !== 1 ||
    escrow.history.length !== SUBSCRIBE_ONERROR_EXPECTED_REPORTS.length ||
    reports.length !== SUBSCRIBE_ONERROR_EXPECTED_REPORTS.length ||
    states.length !== SUBSCRIBE_ONERROR_EXPECTED_STATES.length ||
    states.some((s, i) => s !== SUBSCRIBE_ONERROR_EXPECTED_STATES[i])
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 0; i < SUBSCRIBE_ONERROR_EXPECTED_REPORTS.length; i++) {
    const report = reports[i]!;
    const expected = SUBSCRIBE_ONERROR_EXPECTED_REPORTS[i]!;
    const entry = escrow.history[i]!;
    if (
      report.message !== expected.message ||
      report.event !== expected.event ||
      report.from !== expected.from ||
      report.to !== expected.to ||
      entry.event !== expected.event ||
      entry.from !== expected.from ||
      entry.to !== expected.to ||
      entry.seq !== i + 1
    ) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
}
// One-time validation (outside the timed loop): the onError routing
// path produces exactly the hand-written report sequence.
{
  const { escrow, reports, states } = runSubscribeOnError();
  checkSubscribeOnError(escrow, reports, states, "subscribe onError fixture");
}
// One-time throwing-onError validation (outside the timed loop): an
// `onError` that itself throws is swallowed — the probe escrow's FUND
// dispatch still returns FUNDED and appends its audit entry
// (hand-written expectations from test/subscribe.test.ts).
{
  const probe = new Escrow("BENCH-SUB-ONERROR-002");
  probe.subscribe(
    () => {
      throw new Error(SUBSCRIBE_ONERROR_LISTENER_ERROR);
    },
    {
      onError: () => {
        throw new Error("bench: broken onError hook");
      },
    },
  );
  const probeState = probe.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  if (
    probeState !== "FUNDED" ||
    probe.state !== "FUNDED" ||
    probe.history.length !== 1 ||
    probe.listenerCount !== 1
  ) {
    throw new Error("benchmark self-check failed: subscribe onError probe");
  }
}
// One-time invalid-onError validation (outside the timed loop): a
// non-function `onError` is rejected at subscribe time with the exact
// pinned message and registers nothing.
{
  const probe = new Escrow("BENCH-SUB-ONERROR-003");
  let invalidError = "";
  try {
    probe.subscribe(() => {}, {
      onError: "x" as never,
    });
  } catch (err) {
    invalidError = err instanceof Error ? err.message : String(err);
  }
  if (
    invalidError !== SUBSCRIBE_ONERROR_INVALID_ERROR ||
    probe.listenerCount !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: subscribe onError invalid onError",
    );
  }
}

// ---------------------------------------------------------------------
// Snapshot round-trip fixture: the same fixed full lifecycle as
// `runLifecycle()` (the LIFECYCLE table above: same events, amounts,
// and per-step timestamp offsets from BASE_MS, ending RELEASED with
// 4 hash-chained entries), plus one fixed deadline — BASE + 30 days,
// 2026-01-31T00:00:00.000Z — attached after the lifecycle, so the
// snapshot envelope carries the one field a bare history cannot (the
// deadline lives only in the envelope; see the demo's snapshot
// segment). The snapshot itself is exported ONCE, outside the timed
// loop; the timed path restores it with `Escrow.fromJSON()`.
// Hand-written expectations — written out here from the snapshot
// contract in src/stateMachine.ts and cross-checked against
// test/serialization.test.ts ("toJSON: snapshot shape is plain JSON
// and survives a stringify round-trip" / "fromJSON: full round-trip
// restores state, history, and FUND amount" / "fromJSON: valid
// snapshot survives the strict parser byte-for-byte"), never derived
// by calling fromJSON itself:
//   - the envelope is exactly { v: SNAPSHOT_VERSION (1), id
//     BENCH-001, state RELEASED, 4 history entries, deadline
//     2026-01-31T00:00:00.000Z } — no `idempotencyKeys` and no
//     `rolePolicy` field, because the fixture consumed no key and
//     carries no policy, so both stay absent by contract;
//   - a restored escrow carries that id and state, its deadline is
//     the fixture deadline, and every history entry equals the
//     snapshot's entry field for field (seq / event / from / to /
//     at / actor / note / amount / evidence / prevHash / hash);
//   - re-exporting a restored escrow reproduces the source snapshot
//     exactly (canonical JSON text identical);
//   - the snapshot's serialized text, parsed back after a
//     JSON.parse/stringify round-trip, restores an escrow whose
//     re-export is byte-identical to the original text — checked
//     once, outside the timed loop.
// ---------------------------------------------------------------------
const SNAPSHOT_DEADLINE = "2026-01-31T00:00:00.000Z";
const snapshotEscrow = runLifecycle();
snapshotEscrow.setDeadline(new Date(BASE_MS + 30 * DAY_MS));
if (snapshotEscrow.getDeadline() !== SNAPSHOT_DEADLINE) {
  throw new Error("benchmark fixture failed: snapshot deadline shape");
}
const snapshotFixture: EscrowSnapshot = snapshotEscrow.toJSON();
if (
  snapshotFixture.v !== SNAPSHOT_VERSION ||
  snapshotFixture.id !== snapshotEscrow.id ||
  snapshotFixture.state !== "RELEASED" ||
  snapshotFixture.history.length !== historyFixture.length ||
  snapshotFixture.deadline !== SNAPSHOT_DEADLINE ||
  snapshotFixture.idempotencyKeys !== undefined ||
  snapshotFixture.rolePolicy !== undefined
) {
  throw new Error("benchmark fixture failed: snapshot envelope shape");
}
function checkSnapshotRoundTrip(restored: Escrow, where: string): void {
  if (
    restored.id !== snapshotFixture.id ||
    restored.state !== snapshotFixture.state ||
    restored.getDeadline() !== SNAPSHOT_DEADLINE ||
    restored.history.length !== snapshotFixture.history.length
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 0; i < snapshotFixture.history.length; i++) {
    const a = restored.history[i]!;
    const b = snapshotFixture.history[i]!;
    if (
      a.seq !== b.seq ||
      a.event !== b.event ||
      a.from !== b.from ||
      a.to !== b.to ||
      a.at !== b.at ||
      a.actor !== b.actor ||
      a.note !== b.note ||
      a.amount !== b.amount ||
      a.evidence !== b.evidence ||
      a.prevHash !== b.prevHash ||
      a.hash !== b.hash
    ) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
  if (JSON.stringify(restored.toJSON()) !== JSON.stringify(snapshotFixture)) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}
// One-time validation (outside the timed loop): the intact snapshot
// restores to exactly the hand-written expectations.
checkSnapshotRoundTrip(
  Escrow.fromJSON(snapshotFixture),
  "snapshot round-trip fixture",
);
// Serialized-text validation (outside the timed loop): the snapshot
// text a document store would keep parses back and restores an
// escrow whose re-export is byte-identical to that text, and the
// source escrow is untouched by the whole round-trip.
{
  const snapshotText = JSON.stringify(snapshotFixture);
  const restoredFromText = Escrow.fromJSON(
    JSON.parse(snapshotText) as unknown,
  );
  checkSnapshotRoundTrip(restoredFromText, "snapshot text round-trip");
  if (JSON.stringify(restoredFromText.toJSON()) !== snapshotText) {
    throw new Error(
      "benchmark fixture failed: snapshot text round-trip mismatch",
    );
  }
  if (
    snapshotEscrow.state !== "RELEASED" ||
    snapshotEscrow.getDeadline() !== SNAPSHOT_DEADLINE ||
    snapshotEscrow.history.length !== historyFixture.length
  ) {
    throw new Error("benchmark fixture failed: snapshot source escrow changed");
  }
}

// ---------------------------------------------------------------------
// Policy snapshot round-trip fixture (backlog #1231): the gap the
// plain snapshot row (#30) leaves open — its fixture deliberately
// pins the default-option envelope shape ("no `idempotencyKeys`
// and no `rolePolicy` field"), so no timed path ever proves a
// custom policy survives `toJSON()` -> `fromJSON()` and is still
// enforced afterwards, even though `toJSON()` does write the
// fields (src/stateMachine.ts: the `rolePolicy` / `maxDeposit`
// spreads) and `fromJSON()` re-installs them. The dataquest
// precedent is #522 ("toJSON + fromJSON policy snapshot
// round-trip": rolePolicy + budgets fixture, RBAC + budget
// probes outside the timed loop). Hand-written expectations —
// written from the snapshot contract in src/stateMachine.ts
// (envelope fields written only when set; `fromJSON()`
// re-validates and re-installs `rolePolicy` / `maxDeposit`;
// dispatch runs the transition-legality check, then RBAC, then
// the amount / deposit-cap checks, before anything is appended)
// and cross-checked against test/rolePolicy.test.ts,
// test/maxDeposit.test.ts, and test/snapshotDepositCap.test.ts
// (#918), never derived by calling toJSON/fromJSON themselves:
//   - BENCH-1231 is constructed with rolePolicy
//     { DISPUTE: ["moderator"] } and maxDeposit 12,000, then
//     driven on fixed timestamps — FUND of the golden 10,630 at
//     BASE, SUBMIT_MILESTONE at BASE + 1s, PARTIAL_RELEASE of
//     1,000 at BASE + 2s back to FUNDED — and given the same fixed
//     deadline as the plain snapshot fixture (BASE + 30 days,
//     2026-01-31T00:00:00.000Z), so the envelope is exactly
//     { v: 1, id BENCH-1231, state FUNDED, 3 history entries,
//     deadline 2026-01-31T00:00:00.000Z, rolePolicy
//     { DISPUTE: ["moderator"] }, maxDeposit 12000 } — no
//     `idempotencyKeys` field, because the fixture consumed no
//     key; the locked total is 10,630 - 1,000 = 9,630;
//   - the timed path re-exports the fixture escrow with
//     `toJSON()` on every iteration, runs it through a JSON
//     stringify/parse round-trip, and restores it with
//     `Escrow.fromJSON()`; every iteration checks the restored
//     escrow's id, state, deadline, and full history entry for
//     entry (hash / prevHash chain included) against the source
//     snapshot, the envelope's rolePolicy byte-identical to the
//     pinned object and maxDeposit exactly 12,000, and that
//     re-exporting the restored escrow reproduces the source
//     snapshot exactly;
//   - outside the timed loop, two probe dispatches pin the
//     post-restore enforcement side: an unauthorized actor
//     ("intruder") on the policy-covered DISPUTE throws exactly
//     `actor not authorized for DISPUTE: "intruder" is not in
//     [moderator]` — DISPUTE is legal from FUNDED, so the RBAC
//     rejection is the error that surfaces — and a FUND of 3,000
//     (locked 9,630 + 3,000 = 12,630, over the 12,000 cap) throws
//     exactly `deposit cap exceeded: locked 9630 + new funding
//     3000 would exceed maxDeposit 12000`; both rejected
//     dispatches leave state (FUNDED) and history (3 entries,
//     re-export byte-identical to the source snapshot)
//     unchanged.
// Fixed timestamps, no network, no randomness, no wall clock.
// ---------------------------------------------------------------------
const POLICY_SNAPSHOT_ID = "BENCH-1231";
const POLICY_SNAPSHOT_ROLE_POLICY: RolePolicy = {
  DISPUTE: ["moderator"],
};
const POLICY_SNAPSHOT_MAX_DEPOSIT = 12000;
const POLICY_SNAPSHOT_TRANCHE = 1000;
const POLICY_SNAPSHOT_OVER_CAP_FUND = 3000;
const POLICY_SNAPSHOT_RBAC_ERROR =
  'actor not authorized for DISPUTE: "intruder" is not in [moderator]';
const POLICY_SNAPSHOT_CAP_ERROR =
  "deposit cap exceeded: locked 9630 + new funding 3000 would exceed maxDeposit 12000";
function buildPolicySnapshotEscrow(): Escrow {
  const escrow = new Escrow(POLICY_SNAPSHOT_ID, {
    rolePolicy: POLICY_SNAPSHOT_ROLE_POLICY,
    maxDeposit: POLICY_SNAPSHOT_MAX_DEPOSIT,
  });
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  escrow.dispatch("PARTIAL_RELEASE", undefined, POLICY_SNAPSHOT_TRANCHE, {
    at: new Date(BASE_MS + 2000).toISOString(),
  });
  escrow.setDeadline(new Date(BASE_MS + 30 * DAY_MS));
  if (
    escrow.state !== "FUNDED" ||
    escrow.history.length !== 3 ||
    escrow.getDeadline() !== SNAPSHOT_DEADLINE
  ) {
    throw new Error(
      "benchmark fixture failed: policy snapshot fixture shape",
    );
  }
  return escrow;
}
const policySnapshotEscrow = buildPolicySnapshotEscrow();
const policySnapshotFixture: EscrowSnapshot = policySnapshotEscrow.toJSON();
if (
  policySnapshotFixture.v !== SNAPSHOT_VERSION ||
  policySnapshotFixture.id !== POLICY_SNAPSHOT_ID ||
  policySnapshotFixture.state !== "FUNDED" ||
  policySnapshotFixture.history.length !== 3 ||
  policySnapshotFixture.deadline !== SNAPSHOT_DEADLINE ||
  policySnapshotFixture.idempotencyKeys !== undefined ||
  JSON.stringify(policySnapshotFixture.rolePolicy) !==
    JSON.stringify(POLICY_SNAPSHOT_ROLE_POLICY) ||
  policySnapshotFixture.maxDeposit !== POLICY_SNAPSHOT_MAX_DEPOSIT
) {
  throw new Error(
    "benchmark fixture failed: policy snapshot envelope shape",
  );
}
function checkPolicySnapshotRoundTrip(restored: Escrow, where: string): void {
  if (
    restored.id !== policySnapshotFixture.id ||
    restored.state !== policySnapshotFixture.state ||
    restored.getDeadline() !== SNAPSHOT_DEADLINE ||
    restored.history.length !== policySnapshotFixture.history.length ||
    JSON.stringify(restored.toJSON().rolePolicy) !==
      JSON.stringify(POLICY_SNAPSHOT_ROLE_POLICY) ||
    restored.toJSON().maxDeposit !== POLICY_SNAPSHOT_MAX_DEPOSIT
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 0; i < policySnapshotFixture.history.length; i++) {
    const a = restored.history[i]!;
    const b = policySnapshotFixture.history[i]!;
    if (
      a.seq !== b.seq ||
      a.event !== b.event ||
      a.from !== b.from ||
      a.to !== b.to ||
      a.at !== b.at ||
      a.actor !== b.actor ||
      a.note !== b.note ||
      a.amount !== b.amount ||
      a.evidence !== b.evidence ||
      a.prevHash !== b.prevHash ||
      a.hash !== b.hash
    ) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
  if (
    JSON.stringify(restored.toJSON()) !== JSON.stringify(policySnapshotFixture)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}
// One-time validation (outside the timed loop): the intact policy
// snapshot restores to exactly the hand-written expectations.
checkPolicySnapshotRoundTrip(
  Escrow.fromJSON(policySnapshotFixture),
  "policy snapshot round-trip fixture",
);
// One-time enforcement probes (outside the timed loop): a restored
// escrow keeps enforcing the policy and the cap — an unauthorized
// actor on DISPUTE and an over-cap FUND are both refused with their
// pinned errors and leave state and history untouched.
{
  const restored = Escrow.fromJSON(policySnapshotFixture);
  let rbacError = "";
  try {
    restored.dispatch("DISPUTE", undefined, undefined, {
      actor: "intruder",
      at: new Date(BASE_MS + 3000).toISOString(),
    });
  } catch (err) {
    rbacError = err instanceof Error ? err.message : String(err);
  }
  if (
    rbacError !== POLICY_SNAPSHOT_RBAC_ERROR ||
    restored.state !== "FUNDED" ||
    restored.history.length !== 3 ||
    JSON.stringify(restored.toJSON()) !== JSON.stringify(policySnapshotFixture)
  ) {
    throw new Error(
      "benchmark self-check failed: policy snapshot RBAC probe",
    );
  }
  let capError = "";
  try {
    restored.dispatch("FUND", undefined, POLICY_SNAPSHOT_OVER_CAP_FUND, {
      at: new Date(BASE_MS + 3000).toISOString(),
    });
  } catch (err) {
    capError = err instanceof Error ? err.message : String(err);
  }
  if (
    capError !== POLICY_SNAPSHOT_CAP_ERROR ||
    restored.state !== "FUNDED" ||
    restored.history.length !== 3 ||
    JSON.stringify(restored.toJSON()) !== JSON.stringify(policySnapshotFixture)
  ) {
    throw new Error(
      "benchmark self-check failed: policy snapshot maxDeposit probe",
    );
  }
}

// ---------------------------------------------------------------------
// parseEscrowHistory fixture: the module-scope `historyFixture`
// above — the same detached 4-entry chained RELEASED history the
// dispatch / replay paths use — serialized ONCE with
// JSON.stringify into the plain JSON text a log shipper or another
// store would hand a recovery tool. The timed path starts from
// that text on every iteration: JSON.parse back to plain values,
// then `parseEscrowHistory()` standalone (no Escrow instance).
// Hand-written expectations — written out here from the documented
// `parseEscrowHistory` semantics in src/stateMachine.ts (the exact
// parseEscrowSnapshot validation: seq from 1 with no gaps, from/to
// chain continuous from CREATED, every edge legal, canonical
// non-decreasing timestamps, amount only on FUND, unknown fields
// rejected, and a fully chained history's hash chain
// re-verified), cross-checked against the demo's standalone
// history-parsing segment (#359) and test/historyParserFuzz's
// independent pinning of the same parser, never derived by calling
// parseEscrowHistory itself:
//   - the intact text parses to the same 4 entries verbatim —
//     seq 1 FUND / 2 SUBMIT_MILESTONE / 3 VERIFY_PASS /
//     4 RELEASE, the final entry landing in RELEASED — every
//     entry equal to the original history field for field
//     (seq / event / from / to / at / actor / note / amount /
//     evidence / prevHash / hash), so its canonical NDJSON form
//     is the fixture's own (the parser returns entries in
//     canonical field order, so the comparison is field-wise and
//     through the canonical serializer, never raw JSON text of
//     the fixture objects);
//   - a detached copy whose middle entry (seq 2,
//     SUBMIT_MILESTONE) carries a rewritten note — the same
//     tampered note the demo pins — is structurally well-formed
//     but no longer recomputes its stored hash, so the parse
//     must throw exactly the demo-pinned error
//     "invalid snapshot: history[1]: history hash chain is broken
//     (an entry was tampered with, deleted, or reordered) at entry
//     seq 2" — the #1296 form naming the first broken entry —
//     checked once, outside the timed loop, and the original text
//     must still parse afterwards, proving the tamper copy was
//     detached.
// ---------------------------------------------------------------------
const PARSE_HISTORY_TAMPERED_SEQ = 2;
const PARSE_HISTORY_TAMPERED_NOTE =
  "REWRITTEN after the fact — milestone note altered";
const PARSE_HISTORY_TAMPER_ERROR =
  "invalid snapshot: history[1]: history hash chain is broken (an entry was tampered with, deleted, or reordered) at entry seq 2";
const parseHistoryText = JSON.stringify(historyFixture);
function checkParsedHistory(
  parsed: EscrowHistoryEntry[],
  where: string,
): void {
  if (
    parsed.length !== historyFixture.length ||
    historyToNdjson(parsed) !== historyToNdjson(historyFixture)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 0; i < historyFixture.length; i++) {
    const a = parsed[i]!;
    const b = historyFixture[i]!;
    if (
      a.seq !== b.seq ||
      a.event !== b.event ||
      a.from !== b.from ||
      a.to !== b.to ||
      a.at !== b.at ||
      a.actor !== b.actor ||
      a.note !== b.note ||
      a.amount !== b.amount ||
      a.evidence !== b.evidence ||
      a.prevHash !== b.prevHash ||
      a.hash !== b.hash
    ) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
  const last = parsed[parsed.length - 1]!;
  if (last.seq !== 4 || last.event !== "RELEASE" || last.to !== "RELEASED") {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}
// One-time validation (outside the timed loop): the intact text
// parses to exactly the hand-written expectations.
checkParsedHistory(
  parseEscrowHistory(JSON.parse(parseHistoryText) as unknown),
  "parseEscrowHistory fixture",
);
// Tamper rejection (outside the timed loop): the re-serialized
// tampered text must be rejected with the exact hash-chain error —
// and the original text must still parse afterwards, proving the
// tamper copy was detached.
{
  const tamperedHistory = (
    JSON.parse(parseHistoryText) as Array<Record<string, unknown>>
  ).map((entry) => ({ ...entry }));
  const tamperedEntry = tamperedHistory.find(
    (entry) => entry.seq === PARSE_HISTORY_TAMPERED_SEQ,
  );
  if (tamperedEntry === undefined) {
    throw new Error(
      "benchmark fixture failed: serialized history has no entry at the tamper seq",
    );
  }
  tamperedEntry.note = PARSE_HISTORY_TAMPERED_NOTE;
  let tamperError = "";
  try {
    parseEscrowHistory(JSON.parse(JSON.stringify(tamperedHistory)) as unknown);
  } catch (err) {
    tamperError = err instanceof Error ? err.message : String(err);
  }
  if (tamperError !== PARSE_HISTORY_TAMPER_ERROR) {
    throw new Error(
      "benchmark fixture failed: parseEscrowHistory tamper rejection mismatch",
    );
  }
}
checkParsedHistory(
  parseEscrowHistory(JSON.parse(parseHistoryText) as unknown),
  "parseEscrowHistory fixture after tamper check",
);

function benchParseEscrowHistory(): number {
  return measure(() => {
    // Per-iteration self-check: the entries parsed standalone from
    // the serialized text match the original history entry for
    // entry, hash chain included (see the parseEscrowHistory
    // fixture above).
    checkParsedHistory(
      parseEscrowHistory(JSON.parse(parseHistoryText) as unknown),
      "parseEscrowHistory",
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Scenarios (each with a self-check so a broken path cannot report a
// plausible-looking number).
// ---------------------------------------------------------------------
function benchDispatchLifecycle(): number {
  return measure(() => {
    const escrow = runLifecycle();
    if (escrow.state !== "RELEASED") {
      throw new Error("benchmark self-check failed: dispatch lifecycle");
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Single-step transition fixture: one fixed FUNDED escrow — the
// golden deposit 10,630 funded in a single FUND dispatch at BASE_MS —
// exported ONCE, outside the timed loop, as a plain snapshot. The
// timed path restores that snapshot with `Escrow.fromJSON()` and
// dispatches exactly one legal step, SUBMIT_MILESTONE, pinned to
// BASE_MS + 1s. Hand-written expectations — written out here from
// the transition table in src/stateMachine.ts (FUNDED carries
// SUBMIT_MILESTONE -> MILESTONE_SUBMITTED; RELEASE is not an edge
// from FUNDED) and cross-checked against test/stateMachine.test.ts,
// never derived by calling the timed path itself:
//   - the snapshot is exactly { state FUNDED, 1 history entry:
//     seq 1, FUND, CREATED -> FUNDED, amount 10,630, at BASE_MS };
//   - after the one step, the restored escrow is in
//     MILESTONE_SUBMITTED, its history holds exactly 2 entries, and
//     the appended entry is seq 2 (the snapshot's last seq + 1, no
//     gap), SUBMIT_MILESTONE, FUNDED -> MILESTONE_SUBMITTED, at
//     BASE_MS + 1s.
// ---------------------------------------------------------------------
const TRANSITION_STEP_AT = new Date(BASE_MS + 1000).toISOString();
const transitionFundedEscrow = new Escrow("BENCH-TRANSITION-001");
transitionFundedEscrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
const transitionSnapshot: EscrowSnapshot = transitionFundedEscrow.toJSON();
if (
  transitionSnapshot.state !== "FUNDED" ||
  transitionSnapshot.history.length !== 1 ||
  transitionSnapshot.history[0]!.seq !== 1 ||
  transitionSnapshot.history[0]!.event !== "FUND" ||
  transitionSnapshot.history[0]!.from !== "CREATED" ||
  transitionSnapshot.history[0]!.to !== "FUNDED" ||
  transitionSnapshot.history[0]!.amount !== DEPOSIT_AMOUNT ||
  transitionSnapshot.history[0]!.at !== new Date(BASE_MS).toISOString()
) {
  throw new Error("benchmark fixture failed: single-step transition snapshot shape");
}
function checkTransitionStep(restored: Escrow, where: string): void {
  const history = restored.history;
  const last = history[history.length - 1]!;
  if (
    restored.state !== "MILESTONE_SUBMITTED" ||
    history.length !== transitionSnapshot.history.length + 1 ||
    last.seq !== transitionSnapshot.history[transitionSnapshot.history.length - 1]!.seq + 1 ||
    last.event !== "SUBMIT_MILESTONE" ||
    last.from !== "FUNDED" ||
    last.to !== "MILESTONE_SUBMITTED" ||
    last.at !== TRANSITION_STEP_AT
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}
function runTransitionStep(): Escrow {
  const restored = Escrow.fromJSON(transitionSnapshot);
  restored.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: TRANSITION_STEP_AT,
  });
  return restored;
}
// One-time validation (outside the timed loop): the restored +
// stepped escrow matches the hand-written expectations exactly.
checkTransitionStep(runTransitionStep(), "single-step transition fixture");
// Exhaustive pure-transition check (outside the timed loop): every
// state/event pair is pinned — the 19 legal edges (hand-written
// from the transition table, in declaration order below) return
// their target, and every other pair throws the exact message
// `invalid transition: <event> from <state>`.
{
  const states: EscrowState[] = [
    "CREATED",
    "FUNDED",
    "MILESTONE_SUBMITTED",
    "VERIFIED",
    "DISPUTED",
    "RELEASED",
    "REFUNDED",
    "EXPIRED",
  ];
  const events: EscrowEvent[] = [
    "FUND",
    "SUBMIT_MILESTONE",
    "VERIFY_PASS",
    "VERIFY_FAIL",
    "RELEASE",
    "DISPUTE",
    "ARBITRATE_RELEASE",
    "ARBITRATE_REFUND",
    "ARBITRATE_SPLIT",
    "PARTIAL_RELEASE",
    "PARTIAL_REFUND",
    "EXPIRE",
  ];
  const legal = new Map<string, EscrowState>([
    ["CREATED/FUND", "FUNDED"],
    ["CREATED/EXPIRE", "EXPIRED"],
    ["FUNDED/FUND", "FUNDED"],
    ["FUNDED/PARTIAL_RELEASE", "FUNDED"],
    ["FUNDED/PARTIAL_REFUND", "FUNDED"],
    ["FUNDED/SUBMIT_MILESTONE", "MILESTONE_SUBMITTED"],
    ["FUNDED/DISPUTE", "DISPUTED"],
    ["FUNDED/EXPIRE", "EXPIRED"],
    ["MILESTONE_SUBMITTED/VERIFY_PASS", "VERIFIED"],
    ["MILESTONE_SUBMITTED/VERIFY_FAIL", "DISPUTED"],
    ["MILESTONE_SUBMITTED/PARTIAL_RELEASE", "FUNDED"],
    ["MILESTONE_SUBMITTED/DISPUTE", "DISPUTED"],
    ["MILESTONE_SUBMITTED/EXPIRE", "EXPIRED"],
    ["VERIFIED/RELEASE", "RELEASED"],
    ["VERIFIED/DISPUTE", "DISPUTED"],
    // 17th edge (commit 2970800): overdue VERIFIED escrows can
    // EXPIRE instead of locking funds forever.
    ["VERIFIED/EXPIRE", "EXPIRED"],
    ["DISPUTED/ARBITRATE_RELEASE", "RELEASED"],
    ["DISPUTED/ARBITRATE_REFUND", "REFUNDED"],
    // 18th edge (backlog #1449): a split arbitration divides the
    // still-locked balance and settles the escrow in RELEASED.
    ["DISPUTED/ARBITRATE_SPLIT", "RELEASED"],
  ]);
  if (legal.size !== 19) {
    throw new Error("benchmark fixture failed: single-step legal edge count");
  }
  for (const state of states) {
    for (const event of events) {
      const expected = legal.get(`${state}/${event}`);
      if (expected !== undefined) {
        if (transition(state, event) !== expected) {
          throw new Error(
            `benchmark fixture failed: transition ${event} from ${state}`,
          );
        }
      } else {
        let message = "";
        try {
          transition(state, event);
        } catch (err) {
          message = err instanceof Error ? err.message : String(err);
        }
        if (message !== `invalid transition: ${event} from ${state}`) {
          throw new Error(
            `benchmark fixture failed: transition rejection for ${event} from ${state}`,
          );
        }
      }
    }
  }
  // The one-step illegal dispatch, through Escrow.dispatch itself:
  // RELEASE from FUNDED is rejected with that same exact message
  // and leaves the restored escrow's state and history untouched.
  const illegal = Escrow.fromJSON(transitionSnapshot);
  let illegalMessage = "";
  try {
    illegal.dispatch("RELEASE", undefined, undefined, {
      at: TRANSITION_STEP_AT,
    });
  } catch (err) {
    illegalMessage = err instanceof Error ? err.message : String(err);
  }
  if (
    illegalMessage !== "invalid transition: RELEASE from FUNDED" ||
    illegal.state !== "FUNDED" ||
    illegal.history.length !== transitionSnapshot.history.length
  ) {
    throw new Error(
      "benchmark fixture failed: single-step illegal dispatch rejection",
    );
  }
}

function benchTransition(): number {
  return measure(() => {
    // Per-iteration self-check: the state advanced exactly one
    // step, the history grew by exactly one entry, and the
    // appended entry's seq continues the snapshot's seq with no
    // gap (see the single-step transition fixture above).
    checkTransitionStep(runTransitionStep(), "benchTransition");
  }, ITERATIONS);
}

// Replay self-checks (outside the timed loop): a rebuild from the
// full fixture must reproduce the original escrow's state and history
// exactly, and a rebuild from the fixture's 3-entry VERIFIED prefix
// must accept the fixture's own RELEASE step with no seq gap,
// landing byte-identical to the full fixture.
{
  const rebuilt = Escrow.fromHistory(releasedEscrow.id, historyFixture);
  if (
    rebuilt.state !== releasedEscrow.state ||
    rebuilt.history.length !== historyFixture.length ||
    historyToNdjson(rebuilt.history) !== historyToNdjson(historyFixture)
  ) {
    throw new Error("benchmark fixture failed: fromHistory rebuild mismatch");
  }
  const continued = Escrow.fromHistory(
    releasedEscrow.id,
    historyFixture.slice(0, 3),
  );
  if (continued.state !== "VERIFIED" || continued.history.length !== 3) {
    throw new Error("benchmark fixture failed: fromHistory prefix shape");
  }
  continued.dispatch("RELEASE", undefined, undefined, {
    at: new Date(BASE_MS + 3 * 1000).toISOString(),
  });
  const continuedState: string = continued.state;
  const continuedLength: number = continued.history.length;
  if (
    continuedState !== "RELEASED" ||
    continuedLength !== 4 ||
    continued.history[3]!.seq !== 4 ||
    historyToNdjson(continued.history) !== historyToNdjson(historyFixture)
  ) {
    throw new Error("benchmark fixture failed: fromHistory continuation gap");
  }
}

// FromHistory fidelity fixture: reuse the module-scope
// `historyFixture` above — the same detached 4-entry chained
// history the replay path uses. The bench has timed
// `Escrow.fromHistory` with a self-check that pinned only the
// rebuilt escrow's final state and history length; this fixture
// pins the rebuild fidelity itself. Hand-written expectations —
// written out here from the fixture composition and cross-checked
// against test/fromHistory.test.ts ("golden history replays to
// the correct final state with history intact"), never derived by
// calling fromHistory itself:
//   - the rebuilt escrow carries the requested id BENCH-001, lands
//     in RELEASED (the fixture's full CREATED -> RELEASED
//     lifecycle), and holds exactly 4 history entries;
//   - every rebuilt entry equals the source entry field for field
//     (seq / event / from / to / at / actor / note / amount /
//     evidence / prevHash / hash), so its canonical NDJSON form is
//     the fixture's own (fromHistory normalizes history-entry key
//     order on rehydration, so the comparison is field-wise and
//     through the canonical serializer, never raw JSON text);
//   - a detached copy whose FUND entry's amount is altered from
//     10630 to 10631 no longer recomputes its stored hash, so
//     fromHistory must reject it with the hash-chain error —
//     checked once, outside the timed loop, mirroring the
//     dataquest fromHistory tamper check.
function checkFromHistory(rebuilt: Escrow, where: string): void {
  if (
    rebuilt.id !== releasedEscrow.id ||
    rebuilt.state !== "RELEASED" ||
    rebuilt.history.length !== historyFixture.length ||
    historyToNdjson(rebuilt.history) !== historyToNdjson(historyFixture)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 0; i < historyFixture.length; i++) {
    const a = rebuilt.history[i]!;
    const b = historyFixture[i]!;
    if (
      a.seq !== b.seq ||
      a.event !== b.event ||
      a.from !== b.from ||
      a.to !== b.to ||
      a.at !== b.at ||
      a.actor !== b.actor ||
      a.note !== b.note ||
      a.amount !== b.amount ||
      a.evidence !== b.evidence ||
      a.prevHash !== b.prevHash ||
      a.hash !== b.hash
    ) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
}
// One-time validation (outside the timed loop): the intact fixture
// rebuilds to exactly the hand-written expectations.
checkFromHistory(
  Escrow.fromHistory(releasedEscrow.id, historyFixture),
  "fromHistory fixture",
);
// Tamper rejection (outside the timed loop): the altered copy must
// be rejected explicitly — and the original fixture must still
// rebuild afterwards, proving the tamper copy was detached.
const fromHistoryTampered: EscrowHistoryEntry[] = historyFixture.map(
  (e) => ({ ...e }),
);
fromHistoryTampered[0] = {
  ...fromHistoryTampered[0]!,
  amount: DEPOSIT_AMOUNT + 1,
};
let fromHistoryTamperRejected = false;
try {
  Escrow.fromHistory(releasedEscrow.id, fromHistoryTampered);
} catch (err) {
  fromHistoryTamperRejected =
    err instanceof Error && err.message.includes("hash chain is broken");
}
if (!fromHistoryTamperRejected) {
  throw new Error(
    "benchmark fixture failed: fromHistory accepted a tampered history",
  );
}
checkFromHistory(
  Escrow.fromHistory(releasedEscrow.id, historyFixture),
  "fromHistory fixture after tamper check",
);

function benchFromHistory(): number {
  return measure(() => {
    // Per-iteration self-check: the rebuilt escrow's id, state, and
    // full history match the source history entry for entry (see
    // the fromHistory fidelity fixture above).
    checkFromHistory(
      Escrow.fromHistory(releasedEscrow.id, historyFixture),
      "Escrow.fromHistory",
    );
  }, ITERATIONS);
}

// Standalone replay fixture (backlog #1631): the same fixed 8-entry
// staged-funding history the NDJSON rows use — 5 FUND dispatches
// summing to the golden 10,630, then SUBMIT_MILESTONE / VERIFY_PASS
// / RELEASE, ending RELEASED — the same scale as the dataquest
// `replay` row (8 entries). Hand-written expectations — written out
// here from the fixture composition (`NDJSON_LIFECYCLE` above) and
// cross-checked against test/replay.test.ts ("golden history replays
// to the correct final state", "empty history replays to CREATED"),
// never derived by calling `replay` itself:
//   - the intact 8-entry log replays to RELEASED (the last entry's
//     `to`);
//   - the empty log replays to CREATED (the genesis state);
//   - the 7-entry VERIFIED prefix (the same log minus its RELEASE
//     entry) replays to VERIFIED;
//   - a detached copy whose second FUND entry's amount is altered
//     from 300 to 301 no longer recomputes its stored hash, so
//     `replay` must reject it with the hash-chain error — checked
//     once, outside the timed loop, mirroring the fromHistory
//     tamper check.
function checkReplay(actual: EscrowState, where: string): void {
  if (actual !== "RELEASED") {
    throw new Error(
      `benchmark self-check failed: ${where}: expected RELEASED, got ${actual}`,
    );
  }
}
// One-time validation (outside the timed loop): the intact fixture
// replays to exactly the hand-written expectation.
checkReplay(replay(ndjsonHistoryFixture), "replay fixture");
if (replay([]) !== "CREATED") {
  throw new Error(
    "benchmark fixture failed: replay of an empty history must be CREATED",
  );
}
if (replay(ndjsonHistoryFixture.slice(0, 7)) !== "VERIFIED") {
  throw new Error(
    "benchmark fixture failed: replay of the 7-entry VERIFIED prefix must be VERIFIED",
  );
}
// Tamper rejection (outside the timed loop): the altered copy must
// be rejected explicitly — and the original fixture must still
// replay afterwards, proving the tamper copy was detached.
const replayTampered: EscrowHistoryEntry[] = ndjsonHistoryFixture.map(
  (e) => ({ ...e }),
);
replayTampered[1] = {
  ...replayTampered[1]!,
  amount: 301,
};
let replayTamperRejected = false;
try {
  replay(replayTampered);
} catch (err) {
  replayTamperRejected =
    err instanceof Error && err.message.includes("hash chain is broken");
}
if (!replayTamperRejected) {
  throw new Error(
    "benchmark fixture failed: replay accepted a tampered history",
  );
}
checkReplay(replay(ndjsonHistoryFixture), "replay fixture after tamper check");

function benchReplay(): number {
  return measure(() => {
    // Per-iteration self-check: the replayed final state matches
    // the hand-pinned RELEASED (see the replay fixture above).
    checkReplay(replay(ndjsonHistoryFixture), "replay");
  }, ITERATIONS);
}

// VerifyHistoryChain linkage fixture: reuse the module-scope
// `historyFixture` above — the same detached 4-entry chained
// history the dispatch / replay paths use. The bench has timed
// `verifyHistoryChain` since the first bench commit, but its
// self-check pinned only the boolean verdict on the intact
// fixture; this fixture pins the linkage that verdict rests
// on. Hand-written expectations — written out here from the
// chain convention in src/stateMachine.ts (the genesis entry
// links to GENESIS_PREV_HASH, every later entry links to its
// predecessor's hash) and cross-checked against
// test/historyHashChain.test.ts ("genesis entry links to the
// GENESIS_PREV_HASH constant" / "verifyHistoryChain fails
// when a middle entry's note is tampered with"), never derived
// by calling verifyHistoryChain itself:
//   - the intact fixture verifies (verifyHistoryChain returns
//     true);
//   - the first entry's prevHash is exactly GENESIS_PREV_HASH
//     (the genesis link — the boolean alone would not catch a
//     fixture whose genesis link drifted while its hashes were
//     recomputed to match);
//   - every later entry's prevHash equals its predecessor's
//     hash, entry for entry;
//   - a detached copy whose middle entry (index 1,
//     SUBMIT_MILESTONE) carries a note it never carried no
//     longer recomputes its stored hash, so verifyHistoryChain
//     must return false for it — checked once, outside the
//     timed loop, and the intact fixture must still verify
//     afterwards, proving the tamper copy was detached.
function checkVerifyHistoryChain(where: string): void {
  if (!verifyHistoryChain(historyFixture)) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  if (historyFixture[0]!.prevHash !== GENESIS_PREV_HASH) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 1; i < historyFixture.length; i++) {
    if (historyFixture[i]!.prevHash !== historyFixture[i - 1]!.hash) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
}
// One-time validation (outside the timed loop): the intact
// fixture verifies with its genesis and successor links pinned.
checkVerifyHistoryChain("verifyHistoryChain fixture");
// Tamper rejection (outside the timed loop): the altered copy
// must return false — and the original fixture must still
// verify afterwards, proving the tamper copy was detached.
const verifyChainTampered: EscrowHistoryEntry[] = historyFixture.map(
  (e) => ({ ...e }),
);
verifyChainTampered[1] = {
  ...verifyChainTampered[1]!,
  note: "rewritten by an attacker",
};
if (verifyHistoryChain(verifyChainTampered)) {
  throw new Error(
    "benchmark fixture failed: verifyHistoryChain accepted a tampered history",
  );
}
checkVerifyHistoryChain("verifyHistoryChain fixture after tamper check");

function benchVerifyHistoryChain(): number {
  return measure(() => {
    // Per-iteration self-check: the intact fixture verifies and
    // its genesis / successor links match the hand-written
    // linkage expectations (see the verifyHistoryChain linkage
    // fixture above).
    checkVerifyHistoryChain("verifyHistoryChain");
  }, ITERATIONS);
}

// Keyed-chain fixture checks: the timed path verifies the keyed
// fixture under the pinned audit key. Hand-written expectations,
// from the keyed-chain semantics in src/stateMachine.ts and
// cross-checked against test/keyedHashChain.test.ts ("keyed chain
// verifies with the correct key" / "keyed chain fails closed
// without a key and with the wrong key" / "tampering with a keyed
// entry breaks verification even for the key holder"), never
// derived by calling verifyHistoryChain itself:
//   - the intact keyed fixture verifies under AUDIT_KEY (exactly
//     true);
//   - its genesis link is GENESIS_PREV_HASH and every successor
//     link equals its predecessor's hash, entry for entry;
//   - a wrong key returns false, and no key returns false — both
//     pinned once at fixture build above and, for the tamper
//     shape, below.
function checkVerifyHistoryChainAuditKey(where: string): void {
  if (verifyHistoryChain(keyedHistoryFixture, AUDIT_KEY) !== true) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  if (keyedHistoryFixture[0]!.prevHash !== GENESIS_PREV_HASH) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  for (let i = 1; i < keyedHistoryFixture.length; i++) {
    if (keyedHistoryFixture[i]!.prevHash !== keyedHistoryFixture[i - 1]!.hash) {
      throw new Error(`benchmark self-check failed: ${where}`);
    }
  }
}
// One-time validation (outside the timed loop).
checkVerifyHistoryChainAuditKey("verifyHistoryChain auditKey fixture");
// Tamper rejection under the correct key (outside the timed loop):
// the altered copy must return false — and the intact fixture must
// still verify afterwards, proving the tamper copy was detached.
const keyedChainTampered: EscrowHistoryEntry[] = keyedHistoryFixture.map(
  (e) => ({ ...e }),
);
keyedChainTampered[1] = {
  ...keyedChainTampered[1]!,
  note: "rewritten by an attacker",
};
if (verifyHistoryChain(keyedChainTampered, AUDIT_KEY)) {
  throw new Error(
    "benchmark fixture failed: verifyHistoryChain accepted a tampered keyed history",
  );
}
checkVerifyHistoryChainAuditKey("verifyHistoryChain auditKey fixture after tamper check");

function benchVerifyHistoryChainAuditKey(): number {
  return measure(() => {
    // Per-iteration self-check: the keyed fixture verifies under
    // the pinned audit key and its genesis / successor links match
    // the hand-written linkage expectations (see above).
    checkVerifyHistoryChainAuditKey("verifyHistoryChain auditKey");
  }, ITERATIONS);
}

function benchBuildSettlementReport(): number {
  return measure(() => {
    const built = buildSettlementReport({
      escrowId: releasedEscrow.id,
      history: historyFixture,
      finalState: "RELEASED",
      deposit,
      settlement: { proFeeBps: 500 },
    });
    if (!built.balanced) {
      throw new Error("benchmark self-check failed: buildSettlementReport");
    }
  }, ITERATIONS);
}

function benchBuildSettlementReportReleasePath(): number {
  return measure(() => {
    const built = buildSettlementReport({
      escrowId: releasedEscrow.id,
      history: historyFixture,
      finalState: "RELEASED",
      deposit,
      settlement: { proFeeBps: 500 },
    });
    checkReleasePathReport(built, "buildSettlementReport releasePath");
  }, ITERATIONS);
}

function benchBuildSettlementReportAuditWindow(): number {
  // Per-iteration self-check: the three audit time-window fields are
  // checked field for field against the hand-pinned expectations (see
  // the audit-window fixture above) — eventCount plus the two window
  // endpoints verbatim — so a drift in the derive rule breaks the run.
  return measure(() => {
    const built = buildSettlementReport({
      escrowId: releasedEscrow.id,
      history: historyFixture,
      finalState: "RELEASED",
      deposit,
      settlement: { proFeeBps: 500 },
    });
    checkAuditWindowReport(built, "buildSettlementReport audit window");
  }, ITERATIONS);
}

function benchRenderReport(): number {
  return measure(() => {
    checkRenderReport(renderReport(report));
  }, ITERATIONS);
}

function benchRenderReportRefundedExpired(): number {
  // Per-iteration self-check: both non-released renders are checked
  // against their hand-written expected lines (header/outcome, deposit
  // formula, sponsor + creator rows, balanced totals, Audit window
  // line) — a drift in the refunded/expired ledger shapes breaks the
  // run instead of silently re-timing a changed output.
  return measure(() => {
    checkRenderRefundedExpiredReport(renderReport(refundedRenderReport), "refunded");
    checkRenderRefundedExpiredReport(renderReport(expiredRenderReport), "expired");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// renderReportCsv fixture: the module-scope golden released `report`
// above, re-rendered as CSV — the same report the #582 demo section
// prints (same golden vector: deposit 10,630 = pool 10,000 + base
// 600 x1.0 - loyalty 30 + oracle 60, settled at proFeeBps 500:
// sponsor 0 / 10,630 / -10,630, creator 10,098.50 / 0 / 10,098.50,
// platform 531.50 / 0 / 531.50, referrer 0 / 0 / 0), so the bench
// CSV row and the demo CSV section can never drift apart in
// figures. renderReportCsv is pure (it only reads the report), so
// the same report is re-rendered on every iteration.
// Hand-written expected lines — the header verbatim, one row per
// party in the report's party order, and the TOTAL row — written
// out from the documented CSV shape (header
// `escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net`, cent-rounded
// two-decimal amounts, no thousands separators) and the golden
// figures above, cross-checked against
// test/settlementReportCsv.test.ts — never produced by calling
// renderReportCsv itself:
//   header:   "escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net"
//   sponsor:  "BENCH-001,released,,,,sponsor,0.00,10630.00,-10630.00"
//   creator:  "BENCH-001,released,,,,creator,10098.50,0.00,10098.50"
//   platform: "BENCH-001,released,,,,platform,531.50,0.00,531.50"
//   referrer: "BENCH-001,released,,,,referrer,0.00,0.00,0.00"
//   TOTAL:    "BENCH-001,released,,,,TOTAL,10630.00,10630.00,0.00"
// The TOTAL row is additionally re-derived on every iteration from
// the party rows themselves (parsed back out of the CSV text and
// summed at cent precision), so the check pins the CSV's
// self-consistency claim — the TOTAL columns sum the rows above
// them — rather than only the pinned TOTAL line.
// ---------------------------------------------------------------------
const RENDER_CSV_EXPECTED_LINES: readonly string[] = [
  "escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net",
  "BENCH-001,released,,,,sponsor,0.00,10630.00,-10630.00",
  "BENCH-001,released,,,,creator,10098.50,0.00,10098.50",
  "BENCH-001,released,,,,platform,531.50,0.00,531.50",
  "BENCH-001,released,,,,referrer,0.00,0.00,0.00",
  "BENCH-001,released,,,,TOTAL,10630.00,10630.00,0.00",
];

function checkRenderReportCsv(text: string): void {
  const lines = text.split("\n");
  if (lines.length !== RENDER_CSV_EXPECTED_LINES.length) {
    throw new Error("benchmark self-check failed: renderReportCsv line count");
  }
  for (let i = 0; i < RENDER_CSV_EXPECTED_LINES.length; i++) {
    if (lines[i] !== RENDER_CSV_EXPECTED_LINES[i]) {
      throw new Error("benchmark self-check failed: renderReportCsv");
    }
  }
  // TOTAL self-consistency: re-derive the TOTAL columns from the
  // party rows above it, at cent precision, and compare against the
  // TOTAL row itself and against the report's totals (the fixture
  // report is pinned balanced at 10630 / 10630).
  let inflow = 0;
  let outflow = 0;
  let net = 0;
  for (let i = 1; i <= 4; i++) {
    const cols = lines[i]!.split(",");
    inflow = Math.round((inflow + Number(cols[6])) * 100) / 100;
    outflow = Math.round((outflow + Number(cols[7])) * 100) / 100;
    net = Math.round((net + Number(cols[8])) * 100) / 100;
  }
  const totalCols = lines[5]!.split(",");
  if (
    totalCols[5] !== "TOTAL" ||
    totalCols[6] !== inflow.toFixed(2) ||
    totalCols[7] !== outflow.toFixed(2) ||
    totalCols[8] !== net.toFixed(2) ||
    inflow !== report.totalInflow ||
    outflow !== report.totalOutflow
  ) {
    throw new Error("benchmark self-check failed: renderReportCsv TOTAL");
  }
}
// Pre-check outside the timed loop: the CSV render carries every
// hand-written expected line before any number is reported.
checkRenderReportCsv(renderReportCsv(report));

// Outside the timed loop: the illegal-report fail-fast probe. A
// premise correction, pinned here rather than assumed:
// renderReportCsv itself performs no shape validation (unlike
// renderReportJson's assertReportShape) — a hand-built report with
// a non-finite party amount renders the literal string "Infinity",
// it does not throw. The fail-fast gate that actually guards the
// CSV path therefore lives one step earlier, at report
// construction: buildSettlementReport refuses to produce a report
// whose deposit disagrees with the FUND total recorded in the
// audit history, so a mismatched-deposit report can never reach
// the renderer through the supported path. That gate is pinned
// here with its exact message; the renderer's missing shape check
// is a real gap, left for a follow-up item rather than silently
// papered over by this bench.
{
  const mismatchedDeposit = calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 61,
  });
  let mismatchError = "";
  try {
    buildSettlementReport({
      escrowId: releasedEscrow.id,
      history: historyFixture,
      finalState: "RELEASED",
      deposit: mismatchedDeposit,
      settlement: { proFeeBps: 500 },
    });
  } catch (err) {
    mismatchError = err instanceof Error ? err.message : String(err);
  }
  if (
    mismatchError !==
    "cannot build settlement report for BENCH-001: deposit 10631 does not match the FUND total 10630 recorded in the audit history"
  ) {
    throw new Error(
      "benchmark fixture failed: renderReportCsv illegal-report gate",
    );
  }
}

function benchRenderReportCsv(): number {
  // Per-iteration self-check: the full 6-line CSV against the
  // hand-written expected lines, plus the TOTAL row re-derived from
  // the party rows — a drift in the CSV shape or in the TOTAL
  // summation breaks the run instead of silently re-timing a
  // changed export.
  return measure(() => {
    checkRenderReportCsv(renderReportCsv(report));
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// renderReportJson fixture: the module-scope golden released `report`
// above — the same report the CSV row renders (deposit 10,630 =
// pool 10,000 + base 600 x1.0 - loyalty 30 + oracle 60, settled at
// proFeeBps 500: sponsor 0 / 10,630 / -10,630, creator
// 10,098.50 / 0 / 10,098.50, platform 531.50 / 0 / 531.50,
// referrer 0 / 0 / 0), so the bench JSON row and the demo JSON
// section can never drift apart in figures. renderReportJson is
// pure (it only reads the report: a structural shape check, then
// JSON.stringify), so the same report is re-rendered on every
// iteration. The per-iteration check parses the JSON back and
// compares it field for field against the golden report — not
// against a string produced by calling renderReportJson itself —
// plus the numeric-form pin: the creator inflow must appear as
// the number 10098.5, never as the two-decimal CSV text
// "10098.50" or a quoted string.
// ---------------------------------------------------------------------
const RENDER_JSON_EXPECTED_PARTIES: ReadonlyArray<
  readonly [string, number, number, number]
> = [
  ["sponsor", 0, 10630, -10630],
  ["creator", 10098.5, 0, 10098.5],
  ["platform", 531.5, 0, 531.5],
  ["referrer", 0, 0, 0],
];

function checkRenderReportJson(text: string): void {
  const parsed = JSON.parse(text) as SettlementReport;
  if (
    parsed.escrowId !== report.escrowId ||
    parsed.outcome !== report.outcome ||
    parsed.releasePath !== report.releasePath ||
    parsed.deposit.deposit !== report.deposit.deposit ||
    parsed.totalInflow !== report.totalInflow ||
    parsed.totalOutflow !== report.totalOutflow ||
    parsed.balanced !== report.balanced ||
    parsed.eventCount !== report.eventCount ||
    parsed.parties.length !== RENDER_JSON_EXPECTED_PARTIES.length
  ) {
    throw new Error("benchmark self-check failed: renderReportJson");
  }
  for (let i = 0; i < RENDER_JSON_EXPECTED_PARTIES.length; i++) {
    const expected = RENDER_JSON_EXPECTED_PARTIES[i]!;
    const actual = parsed.parties[i]!;
    if (
      actual.party !== expected[0] ||
      typeof actual.inflow !== "number" ||
      typeof actual.outflow !== "number" ||
      typeof actual.net !== "number" ||
      actual.inflow !== expected[1] ||
      actual.outflow !== expected[2] ||
      actual.net !== expected[3]
    ) {
      throw new Error("benchmark self-check failed: renderReportJson");
    }
  }
  // Numeric, not text: JSON amounts stay numbers, unlike the CSV
  // row's two-decimal strings.
  if (
    !text.includes('"inflow":10098.5') ||
    text.includes('"inflow":"10098.50"')
  ) {
    throw new Error("benchmark self-check failed: renderReportJson numeric amounts");
  }
}
// Pre-check outside the timed loop: the JSON render carries every
// hand-pinned amount field before any number is reported.
checkRenderReportJson(renderReportJson(report));

// Outside the timed loop: the illegal-report fail-fast probe.
// renderReportJson shape-checks before serializing, so a
// hand-built report with a non-finite party amount throws instead
// of emitting a JSON document carrying an `Infinity` literal
// (which JSON.stringify would silently turn into `null`).
{
  const damaged = {
    ...report,
    parties: report.parties.map((p) =>
      p.party === "creator" ? { ...p, inflow: Infinity } : p,
    ),
  };
  let damagedError = "";
  try {
    renderReportJson(damaged);
  } catch (err) {
    damagedError = err instanceof Error ? err.message : String(err);
  }
  if (
    damagedError !==
    "cannot render settlement report as JSON: each party.inflow must be a finite number"
  ) {
    throw new Error(
      "benchmark fixture failed: renderReportJson illegal-report gate",
    );
  }
}

function benchRenderReportJson(): number {
  // Per-iteration self-check: the parsed JSON matches the golden
  // report's amount fields and keeps amounts numeric — a drift in
  // the JSON shape or in the shape check breaks the run instead
  // of silently re-timing a changed export.
  return measure(() => {
    checkRenderReportJson(renderReportJson(report));
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// parseSettlementReportJson fixture: the JSON of the module-scope
// golden released `report` above — the same report the #597 demo
// section round-trips (same golden vector: deposit 10,630, settled
// at proFeeBps 500, 4 party rows), so the bench JSON row and the
// demo JSON section can never drift apart in figures.
// parseSettlementReportJson is pure (it only reads the text and
// returns a fresh object graph), so the same JSON text is re-parsed
// on every iteration. The deep-equality check below compares
// JSON.stringify(parsed) against the export text itself: the parsed
// key order is the JSON text's own order, which is the export's
// order (renderReportJson is JSON.stringify of the report), so
// string equality is exact deep equality here, not a shortcut
// past field comparison — and the re-render check additionally
// pins byte-identity through renderReportJson.
// ---------------------------------------------------------------------
const REPORT_JSON: string = renderReportJson(report);

function checkParseSettlementReportJson(parsed: SettlementReport): void {
  if (JSON.stringify(parsed) !== REPORT_JSON) {
    throw new Error(
      "benchmark self-check failed: parseSettlementReportJson deep equality",
    );
  }
  if (renderReportJson(parsed) !== REPORT_JSON) {
    throw new Error(
      "benchmark self-check failed: parseSettlementReportJson re-render",
    );
  }
}
// Pre-check outside the timed loop: the golden JSON round-trips
// before any number is reported.
checkParseSettlementReportJson(parseSettlementReportJson(REPORT_JSON));

// Outside the timed loop: the import fail-fast probe and the
// fresh-object-graph probe. A copy with the `parties` field removed
// must be rejected with the exact import error (a party-less
// document never becomes a plausible-looking report), and two
// parses of the same text must yield independent graphs (mutating
// one leaves a fresh parse untouched) — the import promises a
// fresh object graph, not a shared cache.
{
  const damagedParsed = JSON.parse(REPORT_JSON) as Record<string, unknown>;
  delete damagedParsed.parties;
  let damagedError = "";
  try {
    parseSettlementReportJson(JSON.stringify(damagedParsed));
  } catch (err) {
    damagedError = err instanceof Error ? err.message : String(err);
  }
  if (
    damagedError !==
    "cannot parse settlement report JSON: parties must be a non-empty array"
  ) {
    throw new Error(
      "benchmark fixture failed: parseSettlementReportJson damaged-input gate",
    );
  }
  const firstParse = parseSettlementReportJson(REPORT_JSON);
  firstParse.parties[0]!.inflow = -1;
  checkParseSettlementReportJson(parseSettlementReportJson(REPORT_JSON));
}

function benchParseSettlementReportJson(): number {
  // Per-iteration self-check: the parsed report deep-equals the
  // golden report and re-renders byte-identically — a drift in
  // the import shape or in the shape check breaks the run
  // instead of silently re-timing a changed import.
  return measure(() => {
    checkParseSettlementReportJson(parseSettlementReportJson(REPORT_JSON));
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// parseSettlementReportCsv fixture: the CSV of the module-scope
// golden released `report` above — the same report the #609 demo
// section round-trips (same golden vector: deposit 10,630, settled
// at proFeeBps 500, 4 party rows), so the bench CSV row and the
// demo CSV section can never drift apart in figures.
// parseSettlementReportCsv is pure (it only reads the text and
// returns a fresh object graph), so the same CSV text is re-parsed
// on every iteration. The check below compares the parsed subset
// field for field against the golden report's CSV-carried fields
// (escrowId, outcome, currency when the report carries one, settlementRef when it carries one, party ledgers, totals, balanced flag) and
// re-renders it byte-identically through renderReportCsv: the CSV
// carries only that subset — not the deposit breakdown,
// settlement parameters, releasePath, eventCount, or audit window —
// so equality against the full report is not the check here, and
// the subset comparison plus byte-identical re-render is the
// honest equivalent of the JSON row's deep-equality check.
// ---------------------------------------------------------------------
const REPORT_CSV: string = renderReportCsv(report);

function checkParseSettlementReportCsv(parsed: SettlementReportCsv): void {
  if (
    parsed.escrowId !== report.escrowId ||
    parsed.outcome !== report.outcome ||
    parsed.totalInflow !== report.totalInflow ||
    parsed.totalOutflow !== report.totalOutflow ||
    parsed.balanced !== (report.totalInflow === report.totalOutflow) ||
    parsed.parties.length !== report.parties.length
  ) {
    throw new Error(
      "benchmark self-check failed: parseSettlementReportCsv subset equality",
    );
  }
  for (let i = 0; i < report.parties.length; i++) {
    const expected = report.parties[i]!;
    const actual = parsed.parties[i]!;
    if (
      actual.party !== expected.party ||
      actual.label !== expected.label ||
      actual.inflow !== expected.inflow ||
      actual.outflow !== expected.outflow ||
      actual.net !== expected.net
    ) {
      throw new Error(
        "benchmark self-check failed: parseSettlementReportCsv subset equality",
      );
    }
  }
  if (renderReportCsv(parsed) !== REPORT_CSV) {
    throw new Error(
      "benchmark self-check failed: parseSettlementReportCsv re-render",
    );
  }
}
// Pre-check outside the timed loop: the golden CSV round-trips
// before any number is reported.
checkParseSettlementReportCsv(parseSettlementReportCsv(REPORT_CSV));

// Outside the timed loop: the import fail-fast probe and the
// fresh-object-graph probe. A copy whose TOTAL inflow is 1 higher
// than the party-row sum must be rejected with the exact import
// error (a TOTAL row that disagrees with its own rows never becomes
// a plausible-looking report), and two parses of the same text
// must yield independent graphs (mutating one leaves a fresh parse
// untouched) — the import promises a fresh object graph, not a
// shared cache.
{
  const damagedCsv = REPORT_CSV.replace(
    "BENCH-001,released,,,,TOTAL,10630.00,10630.00,0.00",
    "BENCH-001,released,,,,TOTAL,10631.00,10630.00,0.00",
  );
  let damagedError = "";
  try {
    parseSettlementReportCsv(damagedCsv);
  } catch (err) {
    damagedError = err instanceof Error ? err.message : String(err);
  }
  if (
    damagedError !==
    "cannot parse settlement report CSV: TOTAL row inflow 10631 does not equal the sum over party rows 10630"
  ) {
    throw new Error(
      "benchmark fixture failed: parseSettlementReportCsv damaged-input gate",
    );
  }
  const firstParse = parseSettlementReportCsv(REPORT_CSV);
  firstParse.parties[0]!.inflow = -1;
  checkParseSettlementReportCsv(parseSettlementReportCsv(REPORT_CSV));
}

function benchParseSettlementReportCsv(): number {
  // Per-iteration self-check: the parsed subset equals the golden
  // report's CSV-carried fields and re-renders byte-identically —
  // a drift in the import shape or in the TOTAL self-consistency
  // check breaks the run instead of silently re-timing a changed
  // import.
  return measure(() => {
    checkParseSettlementReportCsv(parseSettlementReportCsv(REPORT_CSV));
  }, ITERATIONS);
}

function benchDepositAmountFromHistory(): number {
  return measure(() => {
    checkDepositCorpus();
  }, ITERATIONS);
}

function benchReleasedAmountFromHistory(): number {
  return measure(() => {
    checkReleasedCorpus();
  }, ITERATIONS);
}

function benchLockedBalanceFromHistory(): number {
  return measure(() => {
    checkLockedBalanceCorpus();
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// isSettlementComplete fixture (backlog #1640): three fixed live
// escrows, one per verdict the predicate distinguishes, built once
// outside the timed loop by driving real escrows on the shared fixed
// clock (BASE_MS plus per-step offsets) — the same fixture builders
// the dispatch / replay rows use (runReleasedLifecycle /
// runRefundedLifecycle), plus a funded-only escrow that never
// settles. Hand-pinned verdicts, written out here from the
// predicate's documented semantics in src/stateMachine.ts
// (terminal RELEASED / REFUNDED with locked balance 0 -> true;
// every other state -> false), never derived by calling
// isSettlementComplete itself:
//   - BENCH-ISC-01: RELEASED, golden 10,630 funded, milestone
//     submitted, verified, released -> true;
//   - BENCH-ISC-02: REFUNDED, golden 10,630 funded, milestone
//     submitted, verification failed, arbitrated refund -> true;
//   - BENCH-ISC-03: FUNDED, golden 10,630 funded, never settled
//     -> false (the funds are still locked).
// One bench iteration calls the predicate once per escrow and pins
// all three verdicts. Two controls run once, outside the timed loop:
// a hand-restored RELEASED escrow whose FUND entry carries no amount
// (a legacy snapshot shape the parsers still accept) must throw the
// named `settlement requires a FUND amount` error — the predicate
// reads the locked balance, so a terminal history with no funded
// amount cannot be called complete — and a DISPUTED escrow (funded,
// then disputed, non-terminal) must read false.
// ---------------------------------------------------------------------
const settlementCompleteReleasedEscrow = runReleasedLifecycle("BENCH-ISC-01");
const settlementCompleteRefundedEscrow = runRefundedLifecycle("BENCH-ISC-02");
const settlementIncompleteFundedEscrow = new Escrow("BENCH-ISC-03");
settlementIncompleteFundedEscrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
const settlementIncompleteDisputedEscrow = new Escrow("BENCH-ISC-04");
settlementIncompleteDisputedEscrow.dispatch(
  "FUND",
  undefined,
  DEPOSIT_AMOUNT,
  { at: new Date(BASE_MS).toISOString() },
);
settlementIncompleteDisputedEscrow.dispatch("DISPUTE", undefined, undefined, {
  at: new Date(BASE_MS + 1000).toISOString(),
});
const settlementIncompleteNoAmountEscrow = Escrow.fromJSON({
  id: "BENCH-ISC-NOAMT",
  state: "RELEASED",
  history: [
    {
      seq: 1,
      event: "FUND",
      from: "CREATED",
      to: "FUNDED",
      at: new Date(BASE_MS).toISOString(),
    },
    {
      seq: 2,
      event: "SUBMIT_MILESTONE",
      from: "FUNDED",
      to: "MILESTONE_SUBMITTED",
      at: new Date(BASE_MS + 1000).toISOString(),
    },
    {
      seq: 3,
      event: "VERIFY_PASS",
      from: "MILESTONE_SUBMITTED",
      to: "VERIFIED",
      at: new Date(BASE_MS + 2000).toISOString(),
    },
    {
      seq: 4,
      event: "RELEASE",
      from: "VERIFIED",
      to: "RELEASED",
      at: new Date(BASE_MS + 3000).toISOString(),
    },
  ],
});

function checkIsSettlementComplete(where: string): void {
  if (
    isSettlementComplete(settlementCompleteReleasedEscrow) !== true ||
    isSettlementComplete(settlementCompleteRefundedEscrow) !== true ||
    isSettlementComplete(settlementIncompleteFundedEscrow) !== false
  ) {
    throw new Error(
      `benchmark self-check failed: ${where}: isSettlementComplete verdicts differ from the hand-pinned expectations`,
    );
  }
}
// Pre-check outside the timed loop: the three fixtures are in their
// hand-pinned states with the expected history lengths, and the
// verdicts match before any number is reported.
if (
  settlementCompleteReleasedEscrow.state !== "RELEASED" ||
  settlementCompleteReleasedEscrow.history.length !== 4 ||
  settlementCompleteRefundedEscrow.state !== "REFUNDED" ||
  settlementCompleteRefundedEscrow.history.length !== 4 ||
  settlementIncompleteFundedEscrow.state !== "FUNDED" ||
  settlementIncompleteFundedEscrow.history.length !== 1
) {
  throw new Error(
    "benchmark fixture failed: isSettlementComplete fixture states differ from the hand-pinned expectations",
  );
}
checkIsSettlementComplete("isSettlementComplete fixture");
// Control 1 (outside the timed loop): the hand-restored terminal
// history with no FUND amount must throw the named error — and the
// intact fixtures must still read their verdicts afterwards,
// proving the control escrow was detached.
{
  let noAmountError = "";
  try {
    isSettlementComplete(settlementIncompleteNoAmountEscrow);
  } catch (err) {
    noAmountError = err instanceof Error ? err.message : String(err);
  }
  if (
    noAmountError !==
    "settlement requires a FUND amount for BENCH-ISC-NOAMT: a FUND event was recorded without an amount"
  ) {
    throw new Error(
      "benchmark fixture failed: isSettlementComplete accepted a terminal history with no FUND amount",
    );
  }
}
// Control 2 (outside the timed loop): the DISPUTED escrow is
// non-terminal, so it must read false.
if (isSettlementComplete(settlementIncompleteDisputedEscrow) !== false) {
  throw new Error(
    "benchmark fixture failed: isSettlementComplete reads a DISPUTED escrow as complete",
  );
}
checkIsSettlementComplete("isSettlementComplete fixture after controls");

function benchIsSettlementComplete(): number {
  return measure(() => {
    // Per-iteration self-check: all three verdicts pinned to their
    // hand-written expectations (see the isSettlementComplete
    // fixture above).
    checkIsSettlementComplete("isSettlementComplete");
  }, ITERATIONS);
}

function benchBuildSettlementReports(): number {
  return measure(() => {
    checkBatchResults(buildSettlementReports(batchInputs));
  }, ITERATIONS);
}

function benchBuildSettlementReportsTopup(): number {
  return measure(() => {
    checkTopupBatchResults(buildSettlementReports(topupBatchInputs));
  }, ITERATIONS);
}

function benchSummarizeSettlementReports(): number {
  return measure(() => {
    checkBatchSummary(summarizeSettlementReports(batchResults));
  }, ITERATIONS);
}

function benchSummarizeSettlementReportsCurrencyFallback(): number {
  return measure(() => {
    checkMixedCurrencySummary(
      summarizeSettlementReports(mixedCurrencyResults),
      "mixed currency",
    );
  }, ITERATIONS);
}

function benchBuildSettlementWebhooks(): number {
  return measure(() => {
    checkBatchWebhooks(
      buildSettlementWebhooks(batchResults, {
        secret: WEBHOOK_SECRET,
        now: WEBHOOK_NOW,
        eventIdFactory: batchWebhookEventIdFactory(),
      }),
    );
  }, ITERATIONS);
}

async function benchBuildSettlementReportsWebhookFanout(): Promise<number> {
  const ops = await measureAsync(async () => {
    await runBatchPipelineDelivery();
  }, ITERATIONS);
  // The pipeline fixture installs its own fake fetch per run; hand
  // the global back to the genuine implementation (later rows
  // install their own fakes regardless).
  globalThis.fetch = ORIGINAL_FETCH;
  return ops;
}

function benchBuildSettlementWebhook(): number {
  return measure(() => {
    const built = buildSettlementWebhook(report, {
      secret: WEBHOOK_SECRET,
      now: WEBHOOK_NOW,
      eventId: WEBHOOK_EVENT_ID,
    });
    if (built.signature !== webhook.signature) {
      throw new Error("benchmark self-check failed: buildSettlementWebhook");
    }
  }, ITERATIONS);
}

function benchBuildSettlementWebhookEd25519(): number {
  return measure(() => {
    // Per-iteration self-check: Ed25519 signing is deterministic, so
    // every pass must reproduce the fixture webhook's signature
    // byte-for-byte and carry the same keyId. The verify side is
    // pinned once, outside the timed loop (see the Ed25519 fixture
    // above), so this row pays only the signing.
    const built = buildSettlementWebhook(report, {
      signingKey: {
        keyId: WEBHOOK_ED25519_KEY_ID,
        privateKey: ed25519PrivateKey,
      },
      now: WEBHOOK_NOW,
      eventId: WEBHOOK_EVENT_ID,
    });
    if (
      built.signature !== ed25519Webhook.signature ||
      built.keyId !== WEBHOOK_ED25519_KEY_ID
    ) {
      throw new Error(
        "benchmark self-check failed: buildSettlementWebhook Ed25519",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhook(): number {
  return measure(() => {
    if (!verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)) {
      throw new Error("benchmark self-check failed: verifySettlementWebhook");
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookEd25519(): number {
  return measure(() => {
    // Per-iteration self-check: the fixed Ed25519-signed webhook
    // verifies under both receiver paths — the direct `publicKey`
    // verification and the `keyResolver` lookup for the same keyId
    // (the resolver is called on every pass, so the row also pays
    // the per-call lookup). The unknown-keyId, wrong-key, and
    // tampered-body rejections are pinned once, outside the timed
    // loop (see the Ed25519 fixture above).
    if (
      !verifySettlementWebhook(ed25519WebhookBody, ed25519Webhook.signature, {
        publicKey: ed25519PublicKey,
      }) ||
      !verifySettlementWebhook(ed25519WebhookBody, ed25519Webhook.signature, {
        keyResolver: ed25519KeyResolver,
        keyId: WEBHOOK_ED25519_KEY_ID,
      })
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook Ed25519",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookSecretsRotation(): number {
  return measure(() => {
    if (
      verifySettlementWebhook(
        webhookBody,
        webhook.signature,
        WEBHOOK_ROTATION_OPTS,
      ) !== true
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook secrets rotation",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookMaxAge(): number {
  return measure(() => {
    if (
      verifySettlementWebhook(
        webhookBody,
        webhook.signature,
        WEBHOOK_MAX_AGE_OPTS,
      ) !== true
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook maxAgeMs",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookMaxFutureSkew(): number {
  return measure(() => {
    if (
      verifySettlementWebhook(
        webhookBody,
        webhook.signature,
        WEBHOOK_MAX_FUTURE_SKEW_OPTS,
      ) !== true
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook maxFutureSkewMs",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookRequireEventId(): number {
  return measure(() => {
    if (
      verifySettlementWebhook(
        webhookBody,
        webhook.signature,
        WEBHOOK_REQUIRE_EVENT_ID_OPTS,
      ) !== true
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook requireEventId",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookStrict(): number {
  return measure(() => {
    if (
      verifySettlementWebhookStrict(
        webhookBody,
        webhook.signature,
        WEBHOOK_STRICT_OPTS,
      ) !== true
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhookStrict",
      );
    }
  }, ITERATIONS);
}

function benchVerifySettlementWebhookStrictFutureSkew(): number {
  return measure(() => {
    if (
      verifySettlementWebhookStrict(
        webhookBody,
        webhook.signature,
        WEBHOOK_STRICT_FUTURE_SKEW_OPTS,
      ) !== true
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhookStrict future-skew",
      );
    }
  }, ITERATIONS);
}

function benchParseRetryAfter(): number {
  return measure(() => {
    checkRetryAfterCorpus();
  }, ITERATIONS);
}

function benchHistoryToNdjson(): number {
  return measure(() => {
    if (historyToNdjson(ndjsonHistoryFixture) !== ndjsonFixture) {
      throw new Error("benchmark self-check failed: historyToNdjson");
    }
  }, ITERATIONS);
}

function benchQuorumApproveToThreshold(): number {
  return measure(() => {
    const quorum = runQuorumToThreshold();
    if (!quorum.hasQuorum() || quorum.approvalCount() !== QUORUM_THRESHOLD) {
      throw new Error("benchmark self-check failed: quorum approve to threshold");
    }
  }, ITERATIONS);
}

function benchRestoreQuorum(): number {
  return measure(() => {
    checkRestoredQuorum(restoreQuorum(RESTORE_CONFIG, restorePersisted));
  }, ITERATIONS);
}

function benchQuorumSnapshotExport(): number {
  return measure(() => {
    // Per-iteration self-check against the hand-written
    // expectations above: the envelope version and key order,
    // the threshold, the 9 signers in config order, no
    // `maxApprovalAgeMs` key, and the 7 approval entries in
    // record order with their pinned timestamps. The
    // detached-copy and JSON round-trip restore checks run
    // once, outside the timed loop, in the fixture validation.
    // `snapshot()` is pure, so the same source quorum is
    // re-exported on every iteration.
    checkQuorumSnapshotExport(
      quorumExportSource.snapshot(),
      "self-check",
    );
  }, ITERATIONS);
}

function benchQuorumRevokeCycle(): number {
  return measure(() => {
    const quorum = runQuorumRevokeCycle();
    checkQuorumRevokeState(
      quorum,
      QUORUM_THRESHOLD,
      true,
      REVOKE_RESTORED_APPROVALS,
      "final",
    );
  }, ITERATIONS);
}

function benchQuorumApprovalExpiry(): number {
  return measure(() => {
    const quorum = runQuorumApprovalExpiry();
    checkQuorumExpiryState(
      quorum,
      QUORUM_THRESHOLD,
      true,
      EXPIRY_RESTORED,
      7,
      "final",
    );
  }, ITERATIONS);
}

function benchQuorumRemainingApprovals(): number {
  const ops = measure(() => {
    checkRemainingApprovals("self-check");
  }, ITERATIONS);
  // Post-loop validation (outside the timed loop): the fixture is a
  // pure read, so it still reads the pinned 1 — re-run the check to
  // prove the timed loop moved nothing.
  checkRemainingApprovals("self-check");
  return ops;
}

async function benchDeliverSettlementWebhookToMany(): Promise<number> {
  return measureAsync(async () => {
    await runFanout();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookToManyDedupe(): Promise<number> {
  return measureAsync(async () => {
    await runFanoutReceiverFlow();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookToManyRotationDedupe(): Promise<number> {
  return measureAsync(async () => {
    await runFanoutRotationDedupeFlow();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhook(): Promise<number> {
  return measureAsync(async () => {
    await runSingleDelivery();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookInjectedSleep(): Promise<number> {
  return measureAsync(async () => {
    await runSingleDeliveryInjectedSleep();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookEd25519(): Promise<number> {
  return measureAsync(async () => {
    await runSingleDeliveryEd25519();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookToManyEd25519(): Promise<number> {
  return measureAsync(async () => {
    await runFanoutEd25519();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookPreAborted(): Promise<number> {
  return measureAsync(async () => {
    await runPreAbortedDelivery();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookMaxRetryDelayClamp(): Promise<number> {
  return measureAsync(async () => {
    await runMaxRetryDelayClampDelivery();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookTimeout(): Promise<number> {
  return measureAsync(async () => {
    await runTimeoutDelivery();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookToManyTimeout(): Promise<number> {
  return measureAsync(async () => {
    await runFanoutTimeoutDelivery();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookToManyLimits(): Promise<number> {
  return measureAsync(async () => {
    await runFanoutLimits();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookToManyLimitsDedupe(): Promise<number> {
  return measureAsync(async () => {
    await runFanoutLimitsDedupe();
  }, ITERATIONS);
}

async function benchDeliverSettlementWebhookHeaders(): Promise<number> {
  const ops = await measureAsync(async () => {
    await runHeaderDelivery();
  }, ITERATIONS);
  // The loopback server must not keep the process alive after the
  // bench: close all keep-alive connections, then the listener, and
  // hand global fetch back to the genuine implementation (later rows
  // install their own fakes regardless).
  headerServer.closeAllConnections();
  await new Promise<void>((resolve) => headerServer.close(() => resolve()));
  globalThis.fetch = ORIGINAL_FETCH;
  return ops;
}

async function benchDeliverSettlementWebhookToManyJitter(): Promise<number> {
  const ops = await measureAsync(async () => {
    // One timed pass is two fan-outs: the jittered fan-out (the
    // flaky endpoint's sleeps inside [100, 1100] and [200, 1200],
    // healthy endpoints on first attempt) and the zero-jitter
    // control (sleeps exactly [100, 200]), each self-checked per
    // iteration (see the fan-out jitter fixture above).
    await runFanoutJitterDelivery(JITTER_JITTER_MS);
    await runFanoutJitterDelivery(0);
  }, ITERATIONS);
  // The fan-out jitter fixture installs its own fake fetch per
  // fan-out; hand the global back to the genuine implementation
  // (later rows install their own fakes regardless).
  globalThis.fetch = ORIGINAL_FETCH;
  return ops;
}

async function benchDeliverSettlementWebhookToManyMaxRetryDelay(): Promise<number> {
  const ops = await measureAsync(async () => {
    await runFanoutMaxRetryDelivery();
  }, ITERATIONS);
  // The fan-out maxRetryDelay fixture installs its own fake fetch per
  // fan-out; hand the global back to the genuine implementation
  // (later rows install their own fakes regardless).
  globalThis.fetch = ORIGINAL_FETCH;
  return ops;
}

async function benchDeliverSettlementWebhookJitter(): Promise<number> {
  const ops = await measureAsync(async () => {
    // One timed pass is two deliveries: the jittered script
    // (sleeps inside [100, 1100] and [200, 1200]) and the
    // zero-jitter control (sleeps exactly [100, 200]), each
    // self-checked per iteration (see the jitter fixture above).
    await runJitterDelivery(JITTER_JITTER_MS);
    await runJitterDelivery(0);
  }, ITERATIONS);
  // The jitter fixture installs its own fake fetch per delivery;
  // hand the global back to the genuine implementation (later rows
  // install their own fakes regardless).
  globalThis.fetch = ORIGINAL_FETCH;
  return ops;
}

function benchSettlementEventDedupe(): number {
  const hitsBefore = dedupe.stats().hits;
  const ops = measure(() => {
    const id = dedupeIds[dedupeCursor]!;
    dedupeCursor = (dedupeCursor + 1) % dedupeIds.length;
    if (!dedupe.checkAndRecord(id)) {
      throw new Error("benchmark self-check failed: SettlementEventDedupe hit");
    }
  }, ITERATIONS);
  // Stats consistency across the timed loop: every warmup + timed
  // call was a duplicate hit on a pre-recorded id, nothing else.
  const after = dedupe.stats();
  if (
    after.hits !== hitsBefore + WARMUP + ITERATIONS ||
    after.misses !== DEDUPE_PREFILL + 1 ||
    after.evictions !== 0 ||
    after.size !== DEDUPE_PREFILL + 1
  ) {
    throw new Error("benchmark self-check failed: SettlementEventDedupe stats");
  }
  return ops;
}

function benchSettlementEventDedupeHas(): number {
  const before = dedupeHas.stats();
  const ops = measure(() => {
    const state = dedupeHasCursor % 3;
    dedupeHasCursor++;
    if (state === 0) {
      if (!dedupeHas.has(DEDUPE_HAS_SEEN_ID)) {
        throw new Error(
          "benchmark self-check failed: SettlementEventDedupe.has hit",
        );
      }
    } else if (state === 1) {
      if (dedupeHas.has(DEDUPE_HAS_UNSEEN_ID)) {
        throw new Error(
          "benchmark self-check failed: SettlementEventDedupe.has unseen",
        );
      }
    } else if (
      dedupeHas.has(
        DEDUPE_HAS_SEEN_ID,
        DEDUPE_HAS_NOW_MS + DEDUPE_HAS_TTL_MS,
      )
    ) {
      throw new Error(
        "benchmark self-check failed: SettlementEventDedupe.has expired",
      );
    }
  }, ITERATIONS);
  // Stats consistency across the timed loop: `has` never records,
  // refreshes recency, or touches a counter, so the snapshot after
  // warmup + timed calls is exactly the pre-seed snapshot.
  const after = dedupeHas.stats();
  if (
    after.size !== before.size ||
    after.hits !== before.hits ||
    after.misses !== before.misses ||
    after.evictions !== before.evictions
  ) {
    throw new Error(
      "benchmark self-check failed: SettlementEventDedupe.has stats",
    );
  }
  return ops;
}

function benchSettlementEventDedupeRestore(): number {
  return measure(() => {
    const restored = SettlementEventDedupe.restore(dedupeRestoreSnapshot, {
      now: () => DEDUPE_RESTORE_NOW_MS,
    });
    // Per-iteration self-check against the hand-written
    // expectations above: the restore kept all 1,000 entries, the
    // observability counters restarted at zero, and the first /
    // middle / last snapshot ids are all duplicates (3 hits). The
    // exhaustive all-ids check runs once, outside the timed loop,
    // in the fixture validation.
    const fresh = restored.stats();
    if (
      fresh.size !== DEDUPE_RESTORE_PREFILL ||
      fresh.hits !== 0 ||
      fresh.misses !== 0 ||
      fresh.evictions !== 0 ||
      !restored.checkAndRecord(dedupeRestoreIds[0]!) ||
      !restored.checkAndRecord(
        dedupeRestoreIds[DEDUPE_RESTORE_PREFILL / 2]!,
      ) ||
      !restored.checkAndRecord(
        dedupeRestoreIds[DEDUPE_RESTORE_PREFILL - 1]!,
      ) ||
      restored.stats().hits !== 3
    ) {
      throw new Error(
        "benchmark self-check failed: SettlementEventDedupe restore",
      );
    }
  }, ITERATIONS);
}

function benchSettlementEventDedupeExportSnapshot(): number {
  return measure(() => {
    // Per-iteration self-check against the hand-written
    // expectations above: the export kept exactly the 1,000 live
    // entries in record order with their pinned first-seen
    // timestamps, and the TTL-boundary entry is absent. The
    // detached-copy and empty-store checks run once, outside the
    // timed loop, in the fixture validation. `exportSnapshot` is
    // pure, so the same source store is re-exported on every
    // iteration.
    checkDedupeExportSnapshot(
      dedupeExportSource.exportSnapshot(),
      "exportSnapshot",
    );
  }, ITERATIONS);
}

function benchSettlementEventDedupeClear(): number {
  return measure(() => {
    // `clear()` mutates the store, so every iteration rebuilds the
    // whole fixture first (see the dedupe clear fixture above):
    // the reported numbers include that rebuild cost. The
    // per-iteration self-check pins the size and every counter at
    // zero right after the clear, and pins that the first id
    // records as a new event again.
    checkDedupeClear("self-check");
  }, ITERATIONS);
}

function benchSettlementEventDedupeStats(): number {
  return measure(() => {
    checkDedupeStats("self-check");
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxStats(): number {
  const ops = measure(() => {
    checkOutboxStats("self-check");
  }, ITERATIONS);
  // Post-loop validation (outside the timed loop): redrive the one
  // dead-lettered pair at a fixed later clock — it returns to
  // pending with its attempts reset to 0, so the counts step to
  // `{ size: 3, pending: 3, deadLettered: 0, totalAttempts: 3 }` —
  // then re-fail it three times to restore the fixture's pinned
  // composition (the re-failures land at the fixed clock, so every
  // `lastAt` is OUTBOX_NOW_MS again).
  outboxStats.redrive(OUTBOX_STATS_ENDPOINT_B, "bench-stats-evt-003", {
    now: OUTBOX_NOW_MS + 60_000,
  });
  const afterRedrive = outboxStats.stats();
  if (
    afterRedrive.size !== 3 ||
    afterRedrive.pending !== 3 ||
    afterRedrive.deadLettered !== 0 ||
    afterRedrive.totalAttempts !== 3 ||
    outboxStats.deadLetter().length !== 0 ||
    outboxStats.pending().length !== 3
  ) {
    throw new Error(
      "benchmark self-check failed: SettlementWebhookOutbox stats redrive step",
    );
  }
  recordOutboxStatsFailure(OUTBOX_STATS_ENDPOINT_B, "bench-stats-evt-003", 3);
  checkOutboxStats("self-check");
  return ops;
}

function benchSettlementWebhookOutboxRecord(): number {
  const ops = measure(() => {
    checkOutboxRecord("self-check");
  }, ITERATIONS);
  // Post-loop validation (outside the timed loop): the ledger now
  // holds exactly the warmup + timed fresh pairs, all pending at
  // exactly 1 attempt, in record order, with the pinned error and
  // timestamp — the full entry-for-entry comparison the timed loop
  // cannot afford (it would read the whole ledger per iteration).
  // Continuation: a second failure on the first pair bumps it to
  // 2 attempts and keeps it pending, and a success then clears it.
  const pending = outboxRecord.pending();
  const dead = outboxRecord.deadLetter();
  if (
    outboxRecord.size !== WARMUP + ITERATIONS ||
    pending.length !== WARMUP + ITERATIONS ||
    dead.length !== 0 ||
    pending.some(
      (entry, i) =>
        entry.endpoint !== OUTBOX_ENDPOINT ||
        entry.eventId !== `bench-outbox-record-${i}` ||
        entry.attempts !== 1 ||
        entry.lastError !== OUTBOX_ERROR ||
        entry.lastAt !== OUTBOX_NOW_MS,
    )
  ) {
    throw new Error(
      "benchmark self-check failed: SettlementWebhookOutbox record ledger",
    );
  }
  outboxRecord.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-record-0",
    ok: false,
    status: 500,
    error: OUTBOX_ERROR,
  });
  const afterSecond = outboxRecord.pending();
  if (
    outboxRecord.size !== WARMUP + ITERATIONS ||
    afterSecond.length !== WARMUP + ITERATIONS ||
    afterSecond[0]!.attempts !== 2 ||
    outboxRecord.deadLetter().length !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: SettlementWebhookOutbox record continuation",
    );
  }
  outboxRecord.recordAttempt({
    endpoint: OUTBOX_ENDPOINT,
    eventId: "bench-outbox-record-0",
    ok: true,
  });
  if (
    outboxRecord.size !== WARMUP + ITERATIONS - 1 ||
    outboxRecord.pending().length !== WARMUP + ITERATIONS - 1
  ) {
    throw new Error(
      "benchmark self-check failed: SettlementWebhookOutbox record success clear",
    );
  }
  return ops;
}

function benchSettlementWebhookOutboxDeadLetter(): number {
  return measure(() => {
    checkOutboxDeadLetter("self-check");
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxLists(): number {
  return measure(() => {
    checkOutboxLists("self-check");
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxAcknowledge(): number {
  return measure(() => {
    checkOutboxAcknowledge("self-check");
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxExportSnapshot(): number {
  return measure(() => {
    // Per-iteration self-check against the hand-written
    // expectations above: the export kept exactly the 1,000
    // ledger pairs in record order with their pinned attempt
    // counts, error, and timestamps. The detached-copy and
    // empty-store checks run once, outside the timed loop, in
    // the fixture validation. `exportSnapshot` is pure, so the
    // same source ledger is re-exported on every iteration.
    checkOutboxExportSnapshot(
      outboxListSource.exportSnapshot(),
      "exportSnapshot",
    );
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxRestore(): number {
  return measure(() => {
    checkOutboxRestore("self-check");
  }, ITERATIONS);
}

async function benchSettlementWebhookOutboxRedrive(): Promise<number> {
  return measureAsync(async () => {
    await checkOutboxRedrive("self-check");
  }, ITERATIONS);
}

async function benchRetrySettlementWebhookOutbox(): Promise<number> {
  return measureAsync(async () => {
    await checkOutboxRetry("self-check");
  }, ITERATIONS);
}

function benchSettlementEventDedupeExportSignedSnapshot(): number {
  return measure(() => {
    // Per-iteration self-check against the hand-written
    // expectations above: the export kept exactly the 1,000
    // snapshot entries with their pinned first-seen timestamps
    // and a well-formed 64-hex MAC. The full byte-equality with
    // the unsigned snapshot runs once, outside the timed loop,
    // in the fixture validation. `exportSignedSnapshot` is pure,
    // so the same source store is re-exported on every iteration.
    checkDedupeSignedSnapshotExport(
      dedupeRestoreSource.exportSignedSnapshot(SIGNED_SNAPSHOT_SECRET),
      "exportSignedSnapshot",
    );
  }, ITERATIONS);
}

function benchSettlementEventDedupeRestoreSignedSnapshot(): number {
  return measure(() => {
    checkDedupeSignedSnapshotRestore("self-check");
  }, ITERATIONS);
}

function benchEscrowExportSignedSnapshot(): number {
  return measure(() => {
    // Per-iteration self-check: the export kept the BENCH-001
    // RELEASED snapshot — 4 chained entries, seq 1..4 — under a
    // well-formed 64-hex MAC. The full byte-equality with the
    // unsigned snapshot runs once, outside the timed loop, in the
    // fixture validation. `exportSignedSnapshot` is pure, so the
    // same source escrow is re-exported on every iteration.
    checkEscrowSignedSnapshotExport(
      releasedEscrow.exportSignedSnapshot(SIGNED_SNAPSHOT_SECRET),
      "exportSignedSnapshot",
    );
  }, ITERATIONS);
}

function benchEscrowRestoreSignedSnapshot(): number {
  return measure(() => {
    checkEscrowSignedSnapshotRestore("self-check");
  }, ITERATIONS);
}

function benchQuorumSignedSnapshotRoundTrip(): number {
  return measure(() => {
    checkQuorumSignedSnapshotRoundTrip("self-check");
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxExportSignedSnapshot(): number {
  return measure(() => {
    // Per-iteration self-check against the hand-written
    // expectations above: the export kept exactly the 1,000
    // ledger pairs in record order with their pinned attempt
    // counts, error, and timestamps, under a well-formed 64-hex
    // MAC. The full byte-equality with the unsigned snapshot
    // runs once, outside the timed loop, in the fixture
    // validation. `exportSignedSnapshot` is pure, so the same
    // source ledger is re-exported on every iteration.
    checkOutboxSignedSnapshotExport(
      outboxListSource.exportSignedSnapshot(SIGNED_SNAPSHOT_SECRET),
      "exportSignedSnapshot",
    );
  }, ITERATIONS);
}

function benchSettlementWebhookOutboxRestoreSignedSnapshot(): number {
  return measure(() => {
    checkOutboxSignedSnapshotRestore("self-check");
  }, ITERATIONS);
}

function benchVerifySettlementWebhookDedupe(): number {
  return measure(() => {
    const n = receiverDedupeCounter++;
    const freshId = `bench-recv-${n}`;
    const tamperedId = `bench-recv-tampered-${n}`;
    // First sighting: the genuine delivery verifies and records as
    // first-seen (process the event).
    if (
      !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe first sighting verify",
      );
    }
    if (receiverDedupe.checkAndRecord(freshId)) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe first sighting must be new",
      );
    }
    // Redelivery: the same body verifies again, but the same id now
    // reports duplicate (acknowledge, do not pay out twice).
    if (
      !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe redelivery verify",
      );
    }
    if (!receiverDedupe.checkAndRecord(freshId)) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe redelivery must be duplicate",
      );
    }
    // Tampered delivery: the signature fails, so the receiver never
    // reaches the dedupe step. Proven by the next step: a genuine
    // delivery carrying the tampered delivery's claimed id still
    // records as first-seen, so the rejection recorded nothing.
    if (
      verifySettlementWebhook(
        WEBHOOK_TAMPERED_BODY,
        webhook.signature,
        WEBHOOK_SECRET,
      )
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe tampered body must fail",
      );
    }
    if (
      !verifySettlementWebhook(webhookBody, webhook.signature, WEBHOOK_SECRET)
    ) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe post-tamper verify",
      );
    }
    if (receiverDedupe.checkAndRecord(tamperedId)) {
      throw new Error(
        "benchmark self-check failed: verifySettlementWebhook x dedupe tampered id must still be new",
      );
    }
  }, ITERATIONS);
}

function benchHistoryFromNdjson(): number {
  return measure(() => {
    const entries = historyFromNdjson(ndjsonFixture);
    if (
      entries.length !== 8 ||
      entries[7]!.to !== "RELEASED" ||
      historyToNdjson(entries) !== ndjsonFixture
    ) {
      throw new Error("benchmark self-check failed: historyFromNdjson");
    }
  }, ITERATIONS);
}


// ---------------------------------------------------------------------
// settleRelease fixture: 4 fixed representative settlement inputs.
// Hand-computed expectations (formula: proFee = round2(gross *
// proFeeBps / 10000); net = round2(gross - proFee - referralCredits);
// expectations written by hand here, never re-derived through
// settleRelease itself — the same hand-calc tradition as the golden
// 10630 deposit and the economicsRounding tests):
//   1. golden case: gross 10630, 500 bps (the case study's 5%),
//      no credits -> proFee 531.50, net 10098.50.
//   2. mid-size with credits: gross 1000, 500 bps, credits 100
//      -> proFee 50, net 850.
//   3. large gross: gross 1000000, 250 bps, credits 1250.25
//      -> proFee 25000, net 973749.75.
//   4. half-cent rounding edge: gross 10, 125 bps, no credits
//      -> proFee round2(0.125) = 0.13 (half rounds up), net 9.87.
// ---------------------------------------------------------------------
const SETTLE_RELEASE_CASES: ReadonlyArray<{
  inputs: SettlementInputs;
  proFee: number;
  net: number;
}> = [
  { inputs: { gross: 10630, proFeeBps: 500 }, proFee: 531.5, net: 10098.5 },
  {
    inputs: { gross: 1000, proFeeBps: 500, referralCredits: 100 },
    proFee: 50,
    net: 850,
  },
  {
    inputs: { gross: 1000000, proFeeBps: 250, referralCredits: 1250.25 },
    proFee: 25000,
    net: 973749.75,
  },
  { inputs: { gross: 10, proFeeBps: 125 }, proFee: 0.13, net: 9.87 },
];

function checkSettleReleaseCase(
  result: { gross: number; proFee: number; referralCredits: number; net: number },
  expected: (typeof SETTLE_RELEASE_CASES)[number],
): void {
  if (
    result.gross !== expected.inputs.gross ||
    result.proFee !== expected.proFee ||
    result.referralCredits !== (expected.inputs.referralCredits ?? 0) ||
    result.net !== expected.net ||
    result.net + result.proFee + result.referralCredits !== result.gross
  ) {
    throw new Error("benchmark self-check failed: settleRelease");
  }
}

// Pre-check outside timing: every fixture case nets to its
// hand-written expectation before any number is reported.
for (const c of SETTLE_RELEASE_CASES) {
  checkSettleReleaseCase(settleRelease(c.inputs), c);
}

function benchSettleRelease(): number {
  return measure(() => {
    for (const c of SETTLE_RELEASE_CASES) {
      checkSettleReleaseCase(settleRelease(c.inputs), c);
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settleRefund fixture: 4 fixed representative refund inputs.
// Hand-computed expectations (refund rule: the sponsor gets the full
// deposit back, every other party 0, totalOutflow equals the deposit,
// balanced — amounts pass through exactly, no cent rounding, so the
// expectations are the deposits themselves, written by hand here,
// never re-derived through settleRefund):
//   1. golden case: deposit 10630 -> sponsor 10630.
//   2. mid-size: deposit 1000 -> sponsor 1000.
//   3. large deposit: deposit 1000000 -> sponsor 1000000.
//   4. cent edge: deposit 0.01 -> sponsor 0.01 (exact passthrough,
//      no rounding drift on the smallest unit).
// ---------------------------------------------------------------------
const SETTLE_REFUND_CASES: ReadonlyArray<{
  inputs: RefundSettlementInputs;
  sponsor: number;
}> = [
  { inputs: { deposit: 10630 }, sponsor: 10630 },
  { inputs: { deposit: 1000 }, sponsor: 1000 },
  { inputs: { deposit: 1000000 }, sponsor: 1000000 },
  { inputs: { deposit: 0.01 }, sponsor: 0.01 },
];

function checkSettleRefundCase(
  result: {
    deposit: number;
    sponsor: number;
    creator: number;
    platform: number;
    referrer: number;
    totalOutflow: number;
    balanced: boolean;
  },
  expected: (typeof SETTLE_REFUND_CASES)[number],
): void {
  if (
    result.deposit !== expected.inputs.deposit ||
    result.sponsor !== expected.sponsor ||
    result.creator !== 0 ||
    result.platform !== 0 ||
    result.referrer !== 0 ||
    result.totalOutflow !== expected.inputs.deposit ||
    result.balanced !== true
  ) {
    throw new Error("benchmark self-check failed: settleRefund");
  }
}

// Pre-check outside timing: every fixture case refunds its deposit in
// full before any number is reported, and a negative deposit is
// refused with the exact configuration error (never timed).
for (const c of SETTLE_REFUND_CASES) {
  checkSettleRefundCase(settleRefund(c.inputs), c);
}
try {
  settleRefund({ deposit: -1 });
  throw new Error("benchmark self-check failed: settleRefund negative");
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !== "deposit must be a finite non-negative number"
  ) {
    throw e;
  }
}

function benchSettleRefund(): number {
  return measure(() => {
    for (const c of SETTLE_REFUND_CASES) {
      checkSettleRefundCase(settleRefund(c.inputs), c);
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settleRefundCents fixture: 4 fixed representative refund inputs in
// whole cents — the dollar row's inputs at exactly x100. Hand-computed
// expectations (refund rule: the sponsor gets the full deposit back,
// every other party 0, totalOutflowCents equals the deposit, balanced
// — amounts pass through exactly, no cent rounding, so the
// expectations are the deposits themselves, written by hand here,
// never re-derived through settleRefundCents; the dollar twin is
// re-checked at exactly x100 on every iteration as well):
//   1. golden case: depositCents 1063000 -> sponsorCents 1063000.
//   2. mid-size: depositCents 100000 -> sponsorCents 100000.
//   3. large deposit: depositCents 100000000 -> sponsorCents 100000000.
//   4. smallest unit: depositCents 1 -> sponsorCents 1 (exact
//      passthrough, no rounding drift on a single cent).
// ---------------------------------------------------------------------
const SETTLE_REFUND_CENTS_CASES: ReadonlyArray<{
  inputs: RefundSettlementInputsCents;
  sponsorCents: number;
}> = [
  { inputs: { depositCents: 1_063_000 }, sponsorCents: 1_063_000 },
  { inputs: { depositCents: 100_000 }, sponsorCents: 100_000 },
  { inputs: { depositCents: 100_000_000 }, sponsorCents: 100_000_000 },
  { inputs: { depositCents: 1 }, sponsorCents: 1 },
];

function checkSettleRefundCentsCase(
  result: {
    depositCents: number;
    sponsorCents: number;
    creatorCents: number;
    platformCents: number;
    referrerCents: number;
    totalOutflowCents: number;
    balanced: boolean;
  },
  expected: (typeof SETTLE_REFUND_CENTS_CASES)[number],
): void {
  if (
    result.depositCents !== expected.inputs.depositCents ||
    result.sponsorCents !== expected.sponsorCents ||
    result.creatorCents !== 0 ||
    result.platformCents !== 0 ||
    result.referrerCents !== 0 ||
    result.totalOutflowCents !== expected.inputs.depositCents ||
    result.balanced !== true
  ) {
    throw new Error("benchmark self-check failed: settleRefundCents");
  }
  // Dollar-twin agreement at exactly x100: the cents refund of
  // depositCents must match the dollar refund of depositCents / 100.
  const dollar = settleRefund({
    deposit: expected.inputs.depositCents / 100,
  });
  if (
    dollar.sponsor * 100 !== expected.sponsorCents ||
    dollar.totalOutflow * 100 !== expected.inputs.depositCents ||
    dollar.balanced !== true
  ) {
    throw new Error(
      "benchmark self-check failed: settleRefundCents dollar agreement",
    );
  }
}

// Pre-check outside timing: every fixture case refunds its deposit in
// full before any number is reported, and a negative or fractional
// depositCents is refused with the exact configuration error (never
// timed).
for (const c of SETTLE_REFUND_CENTS_CASES) {
  checkSettleRefundCentsCase(settleRefundCents(c.inputs), c);
}
for (const bad of [{ depositCents: -1 }, { depositCents: 1.5 }]) {
  try {
    settleRefundCents(bad);
    throw new Error(
      "benchmark self-check failed: settleRefundCents invalid input",
    );
  } catch (e) {
    if (
      !(e instanceof Error) ||
      e.message !==
        "depositCents must be a finite non-negative integer number of cents"
    ) {
      throw e;
    }
  }
}

function benchSettleRefundCents(): number {
  return measure(() => {
    for (const c of SETTLE_REFUND_CENTS_CASES) {
      checkSettleRefundCentsCase(settleRefundCents(c.inputs), c);
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settleReleaseCents fixture: 4 fixed representative release inputs in
// whole cents — the dollar row's inputs at exactly x100. Hand-computed
// expectations (fee rule: proFeeCents = round-half-up(grossCents *
// proFeeBps / 10000) in exact BigInt arithmetic; netCents = grossCents
// - proFeeCents - referralCreditsCents; expectations written by hand
// here, never re-derived through settleReleaseCents; the dollar twin
// is re-checked at exactly x100 on every iteration as well):
//   1. golden case: grossCents 1,063,000 at 500 bps, no credits ->
//      proFeeCents 53,150, netCents 1,009,850.
//   2. mid-size with credits: grossCents 100,000 at 500 bps,
//      credits 10,000 -> proFeeCents 5,000, netCents 85,000.
//   3. large gross: grossCents 100,000,000 at 250 bps, credits
//      125,025 -> proFeeCents 2,500,000, netCents 97,374,975.
//   4. half-cent rounding edge: grossCents 1,000 at 125 bps, no
//      credits -> proFeeCents round-half-up(12.5) = 13, netCents 987
//      (the dollar twin fees 0.13 here, so the x100 agreement is
//      exact on this edge too).
// ---------------------------------------------------------------------
const SETTLE_RELEASE_CENTS_CASES: ReadonlyArray<{
  inputs: SettlementInputsCents;
  proFeeCents: number;
  netCents: number;
}> = [
  {
    inputs: { grossCents: 1_063_000, proFeeBps: 500 },
    proFeeCents: 53_150,
    netCents: 1_009_850,
  },
  {
    inputs: {
      grossCents: 100_000,
      proFeeBps: 500,
      referralCreditsCents: 10_000,
    },
    proFeeCents: 5_000,
    netCents: 85_000,
  },
  {
    inputs: {
      grossCents: 100_000_000,
      proFeeBps: 250,
      referralCreditsCents: 125_025,
    },
    proFeeCents: 2_500_000,
    netCents: 97_374_975,
  },
  {
    inputs: { grossCents: 1_000, proFeeBps: 125 },
    proFeeCents: 13,
    netCents: 987,
  },
];

function checkSettleReleaseCentsCase(
  result: {
    grossCents: number;
    proFeeCents: number;
    referralCreditsCents: number;
    netCents: number;
  },
  expected: (typeof SETTLE_RELEASE_CENTS_CASES)[number],
): void {
  if (
    result.grossCents !== expected.inputs.grossCents ||
    result.proFeeCents !== expected.proFeeCents ||
    result.referralCreditsCents !==
      (expected.inputs.referralCreditsCents ?? 0) ||
    result.netCents !== expected.netCents ||
    // Net conservation on a full release: net + fee + credits =
    // gross, so the still-locked remainder is exactly 0.
    result.netCents + result.proFeeCents + result.referralCreditsCents !==
      result.grossCents
  ) {
    throw new Error("benchmark self-check failed: settleReleaseCents");
  }
  // Dollar-twin agreement at exactly x100: the cents release of
  // grossCents must match the dollar release of grossCents / 100.
  // Math.round on the dollar side: a float product like 18.99 * 100
  // is 1898.9999999999998, so the comparison rounds to the cent
  // (the same convention test/settleReleaseCents.test.ts uses).
  const dollar = settleRelease({
    gross: expected.inputs.grossCents / 100,
    proFeeBps: expected.inputs.proFeeBps,
    referralCredits: (expected.inputs.referralCreditsCents ?? 0) / 100,
  });
  if (
    Math.round(dollar.proFee * 100) !== expected.proFeeCents ||
    Math.round(dollar.net * 100) !== expected.netCents
  ) {
    throw new Error(
      "benchmark self-check failed: settleReleaseCents dollar agreement",
    );
  }
}

// Pre-check outside timing: every fixture case nets to its hand-written
// expectation before any number is reported; the half-up boundary
// (115 cents at 5000 bps -> fee 58, net 57 — the case where the dollar
// twin's float dust fees 0.57) and the over-release refusal (credits
// past gross - fee -> "net payout would be negative") are pinned once,
// never timed.
for (const c of SETTLE_RELEASE_CENTS_CASES) {
  checkSettleReleaseCentsCase(settleReleaseCents(c.inputs), c);
}
{
  const edge = settleReleaseCents({ grossCents: 115, proFeeBps: 5000 });
  if (edge.proFeeCents !== 58 || edge.netCents !== 57) {
    throw new Error(
      "benchmark self-check failed: settleReleaseCents half-up edge",
    );
  }
}
try {
  settleReleaseCents({
    grossCents: 100,
    proFeeBps: 500,
    referralCreditsCents: 100,
  });
  throw new Error(
    "benchmark self-check failed: settleReleaseCents over-release",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !== "net payout would be negative"
  ) {
    throw e;
  }
}

function benchSettleReleaseCents(): number {
  return measure(() => {
    for (const c of SETTLE_RELEASE_CENTS_CASES) {
      checkSettleReleaseCentsCase(settleReleaseCents(c.inputs), c);
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settlePartialRelease fixture: 4 fixed representative partial-release
// inputs. Hand-computed expectations (fee charged on the released
// amount only, via settleRelease with gross = released: proFee =
// round2(released * proFeeBps / 10000); net = round2(released -
// proFee - referralCredits); remaining = round2(gross - released);
// expectations written by hand here, never re-derived through
// settlePartialRelease itself — the same hand-calc tradition as the
// golden 10630 deposit and the settleRelease bench row):
//   1. golden first tranche: gross 10630, released 4252 (40%) at
//      500 bps, no credits -> proFee 212.60, net 4039.40,
//      remaining 6378.
//   2. golden second tranche: the remaining 6378 released in full
//      (gross 6378, released 6378) at 500 bps, no credits ->
//      proFee 318.90, net 6059.10, remaining 0. The two tranches'
//      fees sum to the single-release fee 531.50 and their nets to
//      10098.50, so splitting a release never double-charges the
//      fee — checked on every iteration against settleRelease
//      itself.
//   3. mid-size with credits: gross 2000, released 500 at 500 bps,
//      credits 25 -> proFee 25, net 450, remaining 1500.
//   4. half-cent rounding edge: gross 100, released 10 at 125 bps,
//      no credits -> proFee round2(0.125) = 0.13 (half rounds up),
//      net 9.87, remaining 90.
// ---------------------------------------------------------------------
const SETTLE_PARTIAL_RELEASE_CASES: ReadonlyArray<{
  inputs: PartialSettlementInputs;
  proFee: number;
  net: number;
  remaining: number;
}> = [
  {
    inputs: { gross: 10630, released: 4252, proFeeBps: 500 },
    proFee: 212.6,
    net: 4039.4,
    remaining: 6378,
  },
  {
    inputs: { gross: 6378, released: 6378, proFeeBps: 500 },
    proFee: 318.9,
    net: 6059.1,
    remaining: 0,
  },
  {
    inputs: {
      gross: 2000,
      released: 500,
      proFeeBps: 500,
      referralCredits: 25,
    },
    proFee: 25,
    net: 450,
    remaining: 1500,
  },
  {
    inputs: { gross: 100, released: 10, proFeeBps: 125 },
    proFee: 0.13,
    net: 9.87,
    remaining: 90,
  },
];

function checkSettlePartialReleaseCase(
  result: {
    released: number;
    proFee: number;
    referralCredits: number;
    net: number;
    remaining: number;
  },
  expected: (typeof SETTLE_PARTIAL_RELEASE_CASES)[number],
): void {
  if (
    result.released !== expected.inputs.released ||
    result.proFee !== expected.proFee ||
    result.referralCredits !== (expected.inputs.referralCredits ?? 0) ||
    result.net !== expected.net ||
    result.remaining !== expected.remaining ||
    result.net + result.proFee + result.referralCredits !== result.released ||
    result.remaining !== expected.inputs.gross - expected.inputs.released
  ) {
    throw new Error("benchmark self-check failed: settlePartialRelease");
  }
}

// Pre-check outside timing: every fixture case nets to its hand-written
// expectation before any number is reported, the two golden tranches
// cross-check against the single-release split, and illegal inputs are
// refused with the exact configuration errors (never timed).
for (const c of SETTLE_PARTIAL_RELEASE_CASES) {
  checkSettlePartialReleaseCase(settlePartialRelease(c.inputs), c);
}
{
  const first = settlePartialRelease(SETTLE_PARTIAL_RELEASE_CASES[0]!.inputs);
  const second = settlePartialRelease(SETTLE_PARTIAL_RELEASE_CASES[1]!.inputs);
  const single = settleRelease({ gross: 10630, proFeeBps: 500 });
  if (
    first.proFee + second.proFee !== single.proFee ||
    first.net + second.net !== single.net
  ) {
    throw new Error(
      "benchmark self-check failed: settlePartialRelease tranche cross-check",
    );
  }
}
for (const bad of [
  { gross: 10630, released: 10631, proFeeBps: 500 },
  { gross: 10630, released: -1, proFeeBps: 500 },
  { gross: -1, released: 0, proFeeBps: 500 },
] as const) {
  try {
    settlePartialRelease(bad);
    throw new Error("benchmark self-check failed: settlePartialRelease illegal");
  } catch (e) {
    if (
      !(e instanceof Error) ||
      (e.message !== "released must not exceed gross" &&
        e.message !== "released must be a finite non-negative number" &&
        e.message !== "gross must be a finite non-negative number")
    ) {
      throw e;
    }
  }
}

function benchSettlePartialRelease(): number {
  return measure(() => {
    for (const c of SETTLE_PARTIAL_RELEASE_CASES) {
      checkSettlePartialReleaseCase(settlePartialRelease(c.inputs), c);
    }
    // Per-iteration self-check: the two golden tranches' fees and
    // nets sum back to the single-release split, so a split release
    // never double-charges the fee.
    const first = settlePartialRelease(SETTLE_PARTIAL_RELEASE_CASES[0]!.inputs);
    const second = settlePartialRelease(SETTLE_PARTIAL_RELEASE_CASES[1]!.inputs);
    const single = settleRelease({ gross: 10630, proFeeBps: 500 });
    if (
      first.proFee + second.proFee !== single.proFee ||
      first.net + second.net !== single.net
    ) {
      throw new Error(
        "benchmark self-check failed: settlePartialRelease tranche cross-check",
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settlePartialReleases fixture: 4 fixed representative batch
// settlements. Hand-computed expectations (each tranche settles
// through settlePartialRelease against the still-locked balance:
// proFee = round2(released * proFeeBps / 10000); net =
// round2(released - proFee - referralCredits); remaining =
// round2(gross - cumulative released); batch referral credits land
// on the first tranche only; expectations written by hand here,
// never re-derived through settlePartialReleases itself — the same
// hand-calc tradition as the golden 10630 deposit and the
// settlePartialRelease bench row):
//   1. golden batch: gross 10630, releases [4252, 6378] at 500 bps,
//      no credits -> tranches (212.60 / 4039.40, remaining 6378)
//      and (318.90 / 6059.10, remaining 0); totals released 10630,
//      proFee 531.50, net 10098.50, remaining 0 — the same split
//      as the single-release fee and net, so batching never
//      double-charges the fee.
//   2. mid-size with credits: gross 2000, releases [500, 500] at
//      500 bps, credits 25 on the first tranche only -> tranches
//      (25 / 450, remaining 1500) and (25 / 475, remaining 1000);
//      totals released 1000, proFee 50, credits 25, net 925,
//      remaining 1000.
//   3. large gross: gross 1000000, releases [400000, 600000] at
//      250 bps, credits 1250.25 -> tranches (10000 / 388749.75,
//      remaining 600000) and (15000 / 585000, remaining 0); totals
//      released 1000000, proFee 25000, net 973749.75, remaining 0.
//   4. half-cent rounding edge: gross 100, releases [10] at 125 bps,
//      no credits -> proFee round2(0.125) = 0.13 (half rounds up),
//      net 9.87, remaining 90; totals released 10, proFee 0.13,
//      net 9.87, remaining 90.
// ---------------------------------------------------------------------
const SETTLE_PARTIAL_RELEASES_CASES: ReadonlyArray<{
  inputs: PartialReleasesInputs;
  tranches: ReadonlyArray<{ proFee: number; net: number; remaining: number }>;
  totalReleased: number;
  totalProFee: number;
  totalReferralCredits: number;
  totalNet: number;
  remaining: number;
}> = [
  {
    inputs: { gross: 10630, releases: [4252, 6378], proFeeBps: 500 },
    tranches: [
      { proFee: 212.6, net: 4039.4, remaining: 6378 },
      { proFee: 318.9, net: 6059.1, remaining: 0 },
    ],
    totalReleased: 10630,
    totalProFee: 531.5,
    totalReferralCredits: 0,
    totalNet: 10098.5,
    remaining: 0,
  },
  {
    inputs: {
      gross: 2000,
      releases: [500, 500],
      proFeeBps: 500,
      referralCredits: 25,
    },
    tranches: [
      { proFee: 25, net: 450, remaining: 1500 },
      { proFee: 25, net: 475, remaining: 1000 },
    ],
    totalReleased: 1000,
    totalProFee: 50,
    totalReferralCredits: 25,
    totalNet: 925,
    remaining: 1000,
  },
  {
    inputs: {
      gross: 1000000,
      releases: [400000, 600000],
      proFeeBps: 250,
      referralCredits: 1250.25,
    },
    tranches: [
      { proFee: 10000, net: 388749.75, remaining: 600000 },
      { proFee: 15000, net: 585000, remaining: 0 },
    ],
    totalReleased: 1000000,
    totalProFee: 25000,
    totalReferralCredits: 1250.25,
    totalNet: 973749.75,
    remaining: 0,
  },
  {
    inputs: { gross: 100, releases: [10], proFeeBps: 125 },
    tranches: [{ proFee: 0.13, net: 9.87, remaining: 90 }],
    totalReleased: 10,
    totalProFee: 0.13,
    totalReferralCredits: 0,
    totalNet: 9.87,
    remaining: 90,
  },
];

function checkSettlePartialReleasesCase(
  result: {
    gross: number;
    releases: Array<{
      released: number;
      proFee: number;
      referralCredits: number;
      net: number;
      remaining: number;
    }>;
    totalReleased: number;
    totalProFee: number;
    totalReferralCredits: number;
    totalNet: number;
    remaining: number;
  },
  expected: (typeof SETTLE_PARTIAL_RELEASES_CASES)[number],
): void {
  if (
    result.gross !== expected.inputs.gross ||
    result.releases.length !== expected.inputs.releases.length ||
    result.totalReleased !== expected.totalReleased ||
    result.totalProFee !== expected.totalProFee ||
    result.totalReferralCredits !== expected.totalReferralCredits ||
    result.totalNet !== expected.totalNet ||
    result.remaining !== expected.remaining ||
    result.totalNet + result.totalProFee + result.totalReferralCredits !==
      result.totalReleased ||
    result.remaining !== result.gross - result.totalReleased
  ) {
    throw new Error("benchmark self-check failed: settlePartialReleases");
  }
  for (let i = 0; i < expected.tranches.length; i++) {
    const tranche = result.releases[i]!;
    const want = expected.tranches[i]!;
    const wantCredits = i === 0 ? (expected.inputs.referralCredits ?? 0) : 0;
    if (
      tranche.released !== expected.inputs.releases[i] ||
      tranche.proFee !== want.proFee ||
      tranche.referralCredits !== wantCredits ||
      tranche.net !== want.net ||
      tranche.remaining !== want.remaining ||
      tranche.net + tranche.proFee + tranche.referralCredits !==
        tranche.released
    ) {
      throw new Error("benchmark self-check failed: settlePartialReleases");
    }
  }
}

// Pre-check outside timing: every fixture batch settles to its
// hand-written expectations before any number is reported, the
// golden batch's tranches cross-check against the single
// settlePartialRelease helper and its totals against the
// single-release split, and the over-pay batch is refused with the
// exact cumulative error (never timed).
for (const c of SETTLE_PARTIAL_RELEASES_CASES) {
  checkSettlePartialReleasesCase(settlePartialReleases(c.inputs), c);
}
{
  const golden = SETTLE_PARTIAL_RELEASES_CASES[0]!;
  const batch = settlePartialReleases(golden.inputs);
  const first = settlePartialRelease({
    gross: golden.inputs.gross,
    released: golden.inputs.releases[0]!,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const second = settlePartialRelease({
    gross: golden.inputs.gross - golden.inputs.releases[0]!,
    released: golden.inputs.releases[1]!,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const single = settleRelease({
    gross: golden.inputs.gross,
    proFeeBps: golden.inputs.proFeeBps,
  });
  if (
    first.proFee !== batch.releases[0]!.proFee ||
    first.net !== batch.releases[0]!.net ||
    second.proFee !== batch.releases[1]!.proFee ||
    second.net !== batch.releases[1]!.net ||
    batch.totalProFee !== single.proFee ||
    batch.totalNet !== single.net
  ) {
    throw new Error(
      "benchmark self-check failed: settlePartialReleases tranche cross-check",
    );
  }
}
try {
  settlePartialReleases({ gross: 1000, releases: [600, 600], proFeeBps: 500 });
  throw new Error("benchmark self-check failed: settlePartialReleases guard");
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !==
      "cumulative released 1200 exceeds gross 1000 (release 2 of 2: 600 would bring the total to 1200)"
  ) {
    throw e;
  }
}

function benchSettlePartialReleases(): number {
  return measure(() => {
    for (const c of SETTLE_PARTIAL_RELEASES_CASES) {
      checkSettlePartialReleasesCase(settlePartialReleases(c.inputs), c);
    }
    // Per-iteration self-check: the golden batch's tranches match the
    // single settlePartialRelease helper tranche for tranche, and the
    // batch totals match the single-release split, so batching a
    // release never changes its fee or net.
    const golden = SETTLE_PARTIAL_RELEASES_CASES[0]!;
    const batch = settlePartialReleases(golden.inputs);
    const first = settlePartialRelease({
      gross: golden.inputs.gross,
      released: golden.inputs.releases[0]!,
      proFeeBps: golden.inputs.proFeeBps,
    });
    const second = settlePartialRelease({
      gross: golden.inputs.gross - golden.inputs.releases[0]!,
      released: golden.inputs.releases[1]!,
      proFeeBps: golden.inputs.proFeeBps,
    });
    const single = settleRelease({
      gross: golden.inputs.gross,
      proFeeBps: golden.inputs.proFeeBps,
    });
    if (
      first.proFee !== batch.releases[0]!.proFee ||
      first.net !== batch.releases[0]!.net ||
      second.proFee !== batch.releases[1]!.proFee ||
      second.net !== batch.releases[1]!.net ||
      batch.totalProFee !== single.proFee ||
      batch.totalNet !== single.net
    ) {
      throw new Error(
        "benchmark self-check failed: settlePartialReleases tranche cross-check",
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settlePartialReleasesCents fixture: 4 fixed representative batch
// settlements in whole cents — the exact cents mirror of the dollar
// corpus above (every figure x100), plus the #1441 bound-attaining
// shape in place of the dollar half-cent edge. Hand-computed
// expectations (each tranche settles through
// settlePartialReleaseCents against the still-locked balance:
// proFeeCents = half-up(releasedCents * proFeeBps / 10000) in exact
// BigInt arithmetic; netCents = releasedCents - proFeeCents -
// referralCreditsCents; remainingCents = grossCents - cumulative
// released; batch referral credits land on the first tranche only;
// expectations written by hand here, never re-derived through
// settlePartialReleasesCents itself — the same hand-calc tradition
// as the golden 10630 deposit and the dollar bench row):
//   1. golden batch: gross 1,063,000, releases [425,200, 637,800] at
//      500 bps, no credits -> tranches (21,260 / 403,940,
//      remaining 637,800) and (31,890 / 605,910, remaining 0);
//      totals released 1,063,000, proFee 53,150, net 1,009,850,
//      remaining 0 — the same split as the single-release fee and
//      net, so batching never double-charges the fee, and exactly
//      x100 the dollar golden batch (±0¢).
//   2. mid-size with credits: gross 200,000, releases [50,000,
//      50,000] at 500 bps, credits 2,500 on the first tranche only
//      -> tranches (2,500 / 45,000, remaining 150,000) and (2,500 /
//      47,500, remaining 100,000); totals released 100,000, proFee
//      5,000, credits 2,500, net 92,500, remaining 100,000.
//   3. large gross: gross 100,000,000, releases [40,000,000,
//      60,000,000] at 250 bps, credits 125,025 -> tranches
//      (1,000,000 / 38,874,975, remaining 60,000,000) and
//      (1,500,000 / 58,500,000, remaining 0); totals released
//      100,000,000, proFee 2,500,000, net 97,374,975, remaining 0.
//   4. ten 1-cent tranches at 5,000 bps: gross 10, releases [1 x 10]
//      -> each tranche's exact fee is 0.5 cents, half-up rounded to
//      1, so the batch charges 10 cents where the one-shot fee on
//      the same 10 cents is 5 — divergence 5 = floor(10 / 2), the
//      #1441 bound attained exactly; totals released 10, proFee 10,
//      net 0, remaining 0.
// ---------------------------------------------------------------------
const SETTLE_PARTIAL_RELEASES_CENTS_CASES: ReadonlyArray<{
  inputs: PartialReleasesInputsCents;
  tranches: ReadonlyArray<{
    proFeeCents: number;
    netCents: number;
    remainingCents: number;
  }>;
  totalReleasedCents: number;
  totalProFeeCents: number;
  totalReferralCreditsCents: number;
  totalNetCents: number;
  remainingCents: number;
}> = [
  {
    inputs: {
      grossCents: 1_063_000,
      releasesCents: [425_200, 637_800],
      proFeeBps: 500,
    },
    tranches: [
      { proFeeCents: 21_260, netCents: 403_940, remainingCents: 637_800 },
      { proFeeCents: 31_890, netCents: 605_910, remainingCents: 0 },
    ],
    totalReleasedCents: 1_063_000,
    totalProFeeCents: 53_150,
    totalReferralCreditsCents: 0,
    totalNetCents: 1_009_850,
    remainingCents: 0,
  },
  {
    inputs: {
      grossCents: 200_000,
      releasesCents: [50_000, 50_000],
      proFeeBps: 500,
      referralCreditsCents: 2_500,
    },
    tranches: [
      { proFeeCents: 2_500, netCents: 45_000, remainingCents: 150_000 },
      { proFeeCents: 2_500, netCents: 47_500, remainingCents: 100_000 },
    ],
    totalReleasedCents: 100_000,
    totalProFeeCents: 5_000,
    totalReferralCreditsCents: 2_500,
    totalNetCents: 92_500,
    remainingCents: 100_000,
  },
  {
    inputs: {
      grossCents: 100_000_000,
      releasesCents: [40_000_000, 60_000_000],
      proFeeBps: 250,
      referralCreditsCents: 125_025,
    },
    tranches: [
      {
        proFeeCents: 1_000_000,
        netCents: 38_874_975,
        remainingCents: 60_000_000,
      },
      { proFeeCents: 1_500_000, netCents: 58_500_000, remainingCents: 0 },
    ],
    totalReleasedCents: 100_000_000,
    totalProFeeCents: 2_500_000,
    totalReferralCreditsCents: 125_025,
    totalNetCents: 97_374_975,
    remainingCents: 0,
  },
  {
    inputs: {
      grossCents: 10,
      releasesCents: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      proFeeBps: 5000,
    },
    tranches: [
      { proFeeCents: 1, netCents: 0, remainingCents: 9 },
      { proFeeCents: 1, netCents: 0, remainingCents: 8 },
      { proFeeCents: 1, netCents: 0, remainingCents: 7 },
      { proFeeCents: 1, netCents: 0, remainingCents: 6 },
      { proFeeCents: 1, netCents: 0, remainingCents: 5 },
      { proFeeCents: 1, netCents: 0, remainingCents: 4 },
      { proFeeCents: 1, netCents: 0, remainingCents: 3 },
      { proFeeCents: 1, netCents: 0, remainingCents: 2 },
      { proFeeCents: 1, netCents: 0, remainingCents: 1 },
      { proFeeCents: 1, netCents: 0, remainingCents: 0 },
    ],
    totalReleasedCents: 10,
    totalProFeeCents: 10,
    totalReferralCreditsCents: 0,
    totalNetCents: 0,
    remainingCents: 0,
  },
];

function checkSettlePartialReleasesCentsCase(
  result: {
    grossCents: number;
    releases: Array<{
      releasedCents: number;
      proFeeCents: number;
      referralCreditsCents: number;
      netCents: number;
      remainingCents: number;
    }>;
    totalReleasedCents: number;
    totalProFeeCents: number;
    totalReferralCreditsCents: number;
    totalNetCents: number;
    remainingCents: number;
  },
  expected: (typeof SETTLE_PARTIAL_RELEASES_CENTS_CASES)[number],
): void {
  if (
    result.grossCents !== expected.inputs.grossCents ||
    result.releases.length !== expected.inputs.releasesCents.length ||
    result.totalReleasedCents !== expected.totalReleasedCents ||
    result.totalProFeeCents !== expected.totalProFeeCents ||
    result.totalReferralCreditsCents !==
      expected.totalReferralCreditsCents ||
    result.totalNetCents !== expected.totalNetCents ||
    result.remainingCents !== expected.remainingCents ||
    result.totalNetCents + result.totalProFeeCents +
      result.totalReferralCreditsCents !==
      result.totalReleasedCents ||
    result.remainingCents !==
      result.grossCents - result.totalReleasedCents
  ) {
    throw new Error(
      "benchmark self-check failed: settlePartialReleasesCents",
    );
  }
  for (let i = 0; i < expected.tranches.length; i++) {
    const tranche = result.releases[i]!;
    const want = expected.tranches[i]!;
    const wantCredits =
      i === 0 ? (expected.inputs.referralCreditsCents ?? 0) : 0;
    if (
      tranche.releasedCents !== expected.inputs.releasesCents[i] ||
      tranche.proFeeCents !== want.proFeeCents ||
      tranche.referralCreditsCents !== wantCredits ||
      tranche.netCents !== want.netCents ||
      tranche.remainingCents !== want.remainingCents ||
      tranche.netCents + tranche.proFeeCents +
        tranche.referralCreditsCents !==
        tranche.releasedCents
    ) {
      throw new Error(
        "benchmark self-check failed: settlePartialReleasesCents",
      );
    }
  }
}

// Pre-check outside timing: every fixture batch settles to its
// hand-written expectations before any number is reported, the
// golden batch's tranches cross-check against the single
// settlePartialReleaseCents helper and its totals against the
// single-release split, the golden batch agrees with the dollar
// settlePartialReleases on the same inputs at exactly x100 (±0¢),
// the ten-tranche batch attains the floor(n / 2) divergence bound
// exactly against the one-shot fee, and the over-pay batch is
// refused with the exact cumulative error (never timed).
for (const c of SETTLE_PARTIAL_RELEASES_CENTS_CASES) {
  checkSettlePartialReleasesCentsCase(
    settlePartialReleasesCents(c.inputs),
    c,
  );
}
{
  const golden = SETTLE_PARTIAL_RELEASES_CENTS_CASES[0]!;
  const batch = settlePartialReleasesCents(golden.inputs);
  const first = settlePartialReleaseCents({
    grossCents: golden.inputs.grossCents,
    releasedCents: golden.inputs.releasesCents[0]!,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const second = settlePartialReleaseCents({
    grossCents:
      golden.inputs.grossCents - golden.inputs.releasesCents[0]!,
    releasedCents: golden.inputs.releasesCents[1]!,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const single = settleReleaseCents({
    grossCents: golden.inputs.grossCents,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const dollar = settlePartialReleases({
    gross: golden.inputs.grossCents / 100,
    releases: golden.inputs.releasesCents.map((r) => r / 100),
    proFeeBps: golden.inputs.proFeeBps,
  });
  if (
    first.proFeeCents !== batch.releases[0]!.proFeeCents ||
    first.netCents !== batch.releases[0]!.netCents ||
    second.proFeeCents !== batch.releases[1]!.proFeeCents ||
    second.netCents !== batch.releases[1]!.netCents ||
    batch.totalProFeeCents !== single.proFeeCents ||
    batch.totalNetCents !== single.netCents ||
    batch.totalProFeeCents !== dollar.totalProFee * 100 ||
    batch.totalNetCents !== dollar.totalNet * 100 ||
    batch.totalReleasedCents !== dollar.totalReleased * 100 ||
    batch.remainingCents !== dollar.remaining * 100
  ) {
    throw new Error(
      "benchmark self-check failed: settlePartialReleasesCents tranche cross-check",
    );
  }
}
{
  const bound = SETTLE_PARTIAL_RELEASES_CENTS_CASES[3]!;
  const batch = settlePartialReleasesCents(bound.inputs);
  const oneShot = settleReleaseCents({
    grossCents: bound.totalReleasedCents,
    proFeeBps: bound.inputs.proFeeBps,
  });
  if (
    Math.abs(batch.totalProFeeCents - oneShot.proFeeCents) !==
    Math.floor(bound.inputs.releasesCents.length / 2)
  ) {
    throw new Error(
      "benchmark self-check failed: settlePartialReleasesCents divergence bound",
    );
  }
}
try {
  settlePartialReleasesCents({
    grossCents: 100_000,
    releasesCents: [60_000, 60_000],
    proFeeBps: 500,
  });
  throw new Error(
    "benchmark self-check failed: settlePartialReleasesCents guard",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !==
      "cumulative released 120000 exceeds gross 100000 (release 2 of 2: 60000 would bring the total to 120000)"
  ) {
    throw e;
  }
}

function benchSettlePartialReleasesCents(): number {
  return measure(() => {
    for (const c of SETTLE_PARTIAL_RELEASES_CENTS_CASES) {
      checkSettlePartialReleasesCentsCase(
        settlePartialReleasesCents(c.inputs),
        c,
      );
    }
    // Per-iteration self-check: the golden batch's tranches match the
    // single settlePartialReleaseCents helper tranche for tranche,
    // the batch totals match the single-release split, and the
    // ten-tranche batch's fee sits exactly floor(10 / 2) = 5 cents
    // above the one-shot fee on the same 10 cents — the divergence
    // bound attained, so batching a release never silently changes
    // its fee or net by more than the pinned bound.
    const golden = SETTLE_PARTIAL_RELEASES_CENTS_CASES[0]!;
    const batch = settlePartialReleasesCents(golden.inputs);
    const first = settlePartialReleaseCents({
      grossCents: golden.inputs.grossCents,
      releasedCents: golden.inputs.releasesCents[0]!,
      proFeeBps: golden.inputs.proFeeBps,
    });
    const second = settlePartialReleaseCents({
      grossCents:
        golden.inputs.grossCents - golden.inputs.releasesCents[0]!,
      releasedCents: golden.inputs.releasesCents[1]!,
      proFeeBps: golden.inputs.proFeeBps,
    });
    const single = settleReleaseCents({
      grossCents: golden.inputs.grossCents,
      proFeeBps: golden.inputs.proFeeBps,
    });
    if (
      first.proFeeCents !== batch.releases[0]!.proFeeCents ||
      first.netCents !== batch.releases[0]!.netCents ||
      second.proFeeCents !== batch.releases[1]!.proFeeCents ||
      second.netCents !== batch.releases[1]!.netCents ||
      batch.totalProFeeCents !== single.proFeeCents ||
      batch.totalNetCents !== single.netCents
    ) {
      throw new Error(
        "benchmark self-check failed: settlePartialReleasesCents tranche cross-check",
      );
    }
    const bound = SETTLE_PARTIAL_RELEASES_CENTS_CASES[3]!;
    const boundBatch = settlePartialReleasesCents(bound.inputs);
    const oneShot = settleReleaseCents({
      grossCents: bound.totalReleasedCents,
      proFeeBps: bound.inputs.proFeeBps,
    });
    if (
      Math.abs(boundBatch.totalProFeeCents - oneShot.proFeeCents) !==
      Math.floor(bound.inputs.releasesCents.length / 2)
    ) {
      throw new Error(
        "benchmark self-check failed: settlePartialReleasesCents divergence bound",
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settleArbitrationSplitCents fixture: the #1449 golden 70/30 split
// in whole cents, plus the two shapes that pin its rounding and its
// credits rule — hand-computed expectations, never re-derived
// through settleArbitrationSplitCents itself:
//   1. golden split: gross 1,063,000, creator 744,100 at 500 bps, no
//      credits -> proFee 37,205 (744,100 * 500 / 10,000 exactly),
//      creator net 706,895, sponsor 318,900, total outflow
//      1,063,000, balanced — the same 70/30 split the dispatch
//      tests pin, and the creator leg is the single partial release
//      of 744,100 against the same gross at the same fee.
//   2. golden split with credits: the same split with 10,000
//      referral credits -> creator net 696,895, sponsor still
//      318,900: credits land on the creator leg only, never on the
//      sponsor share.
//   3. half-up edge: gross 115, creator 115 at 5000 bps -> the exact
//      fee is 57.5 cents, half-up rounded to 58, creator net 57,
//      sponsor 0 — the dollar twin fees 0.57 here (float dust), so
//      this case is also where the cents and dollar twins diverge.
// ---------------------------------------------------------------------
const SETTLE_ARBITRATION_SPLIT_CENTS_CASES: ReadonlyArray<{
  inputs: ArbitrationSplitSettlementInputsCents;
  proFeeCents: number;
  creatorNetCents: number;
  sponsorCents: number;
  totalOutflowCents: number;
}> = [
  {
    inputs: { grossCents: 1_063_000, creatorCents: 744_100, proFeeBps: 500 },
    proFeeCents: 37_205,
    creatorNetCents: 706_895,
    sponsorCents: 318_900,
    totalOutflowCents: 1_063_000,
  },
  {
    inputs: {
      grossCents: 1_063_000,
      creatorCents: 744_100,
      proFeeBps: 500,
      referralCreditsCents: 10_000,
    },
    proFeeCents: 37_205,
    creatorNetCents: 696_895,
    sponsorCents: 318_900,
    totalOutflowCents: 1_063_000,
  },
  {
    inputs: { grossCents: 115, creatorCents: 115, proFeeBps: 5000 },
    proFeeCents: 58,
    creatorNetCents: 57,
    sponsorCents: 0,
    totalOutflowCents: 115,
  },
];

function checkSettleArbitrationSplitCentsCase(
  result: ArbitrationSplitSettlementCents,
  expected: (typeof SETTLE_ARBITRATION_SPLIT_CENTS_CASES)[number],
): void {
  if (
    result.grossCents !== expected.inputs.grossCents ||
    result.creatorCents !== expected.inputs.creatorCents ||
    result.sponsorCents !== expected.sponsorCents ||
    result.proFeeCents !== expected.proFeeCents ||
    result.referralCreditsCents !==
      (expected.inputs.referralCreditsCents ?? 0) ||
    result.creatorNetCents !== expected.creatorNetCents ||
    result.totalOutflowCents !== expected.totalOutflowCents ||
    result.balanced !== true ||
    result.creatorNetCents + result.proFeeCents +
      result.referralCreditsCents + result.sponsorCents !==
      result.grossCents
  ) {
    throw new Error(
      "benchmark self-check failed: settleArbitrationSplitCents",
    );
  }
}

// Pre-check outside timing: every fixture split settles to its
// hand-written expectations before any number is reported, the
// golden split's creator leg cross-checks against the independent
// settlePartialReleaseCents call and the golden split agrees with
// the dollar settleArbitrationSplit on the same inputs at exactly
// x100, and the over-gross split is refused with the exact error
// (never timed).
for (const c of SETTLE_ARBITRATION_SPLIT_CENTS_CASES) {
  checkSettleArbitrationSplitCentsCase(
    settleArbitrationSplitCents(c.inputs),
    c,
  );
}
{
  const golden = SETTLE_ARBITRATION_SPLIT_CENTS_CASES[0]!;
  const split = settleArbitrationSplitCents(golden.inputs);
  const leg = settlePartialReleaseCents({
    grossCents: golden.inputs.grossCents,
    releasedCents: golden.inputs.creatorCents,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const dollar = settleArbitrationSplit({
    gross: golden.inputs.grossCents / 100,
    creator: golden.inputs.creatorCents / 100,
    proFeeBps: golden.inputs.proFeeBps,
  });
  if (
    leg.proFeeCents !== split.proFeeCents ||
    leg.netCents !== split.creatorNetCents ||
    leg.remainingCents !== split.sponsorCents ||
    dollar.proFee * 100 !== split.proFeeCents ||
    dollar.creatorNet * 100 !== split.creatorNetCents ||
    dollar.sponsor * 100 !== split.sponsorCents ||
    dollar.totalOutflow * 100 !== split.totalOutflowCents ||
    dollar.balanced !== split.balanced
  ) {
    throw new Error(
      "benchmark self-check failed: settleArbitrationSplitCents leg cross-check",
    );
  }
}
try {
  settleArbitrationSplitCents({
    grossCents: 1_063_000,
    creatorCents: 1_063_001,
    proFeeBps: 500,
  });
  throw new Error(
    "benchmark self-check failed: settleArbitrationSplitCents guard",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !== "releasedCents must not exceed grossCents"
  ) {
    throw e;
  }
}

function benchSettleArbitrationSplitCents(): number {
  return measure(() => {
    // One measured op is a single settleArbitrationSplitCents call
    // on the golden 70/30 split — the arbitration hot path settles
    // two legs per call, so this is the per-dispute cost. Every
    // iteration re-checks the split against its hand-written
    // expectations and the creator leg against the independent
    // settlePartialReleaseCents call on the same amount.
    const golden = SETTLE_ARBITRATION_SPLIT_CENTS_CASES[0]!;
    const split = settleArbitrationSplitCents(golden.inputs);
    checkSettleArbitrationSplitCentsCase(split, golden);
    const leg = settlePartialReleaseCents({
      grossCents: golden.inputs.grossCents,
      releasedCents: golden.inputs.creatorCents,
      proFeeBps: golden.inputs.proFeeBps,
    });
    if (
      leg.proFeeCents !== split.proFeeCents ||
      leg.netCents !== split.creatorNetCents ||
      leg.remainingCents !== split.sponsorCents
    ) {
      throw new Error(
        "benchmark self-check failed: settleArbitrationSplitCents leg cross-check",
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settleArbitrationSplit fixture: the dollar twin of the #1449 golden
// 70/30 split — the same split the cents row (#1461) times, in float
// dollars, because the dollar helper is the arbitration settlement's
// default calling convention. Hand-computed expectations, never
// re-derived through settleArbitrationSplit itself:
//   1. golden split: gross 10,630, creator 7,441 at 500 bps, no
//      credits -> proFee 372.05 (7,441 * 500 / 10,000 exactly),
//      creator net 7,068.95, sponsor 3,189, total outflow
//      10,630, balanced — agrees with the cents twin at exactly
//      x100, and the creator leg is the single partial release
//      of 7,441 against the same gross at the same fee.
//   2. golden split with credits: the same split with 100
//      referral credits -> creator net 6,968.95, sponsor still
//      3,189: credits land on the creator leg only, never on the
//      sponsor share.
//   3. half-up edge: gross 1.15, creator 1.15 at 5000 bps -> the
//      exact fee is 0.575, half-up rounded to 0.58 in exact
//      arithmetic, but the dollar twin fees 0.57 here (binary-float
//      dust) — the documented divergence from the cents twin
//      (58 cents), pinned so the row never silently re-agrees.
// ---------------------------------------------------------------------
const SETTLE_ARBITRATION_SPLIT_CASES: ReadonlyArray<{
  inputs: ArbitrationSplitSettlementInputs;
  proFee: number;
  creatorNet: number;
  sponsor: number;
  totalOutflow: number;
}> = [
  {
    inputs: { gross: 10_630, creator: 7_441, proFeeBps: 500 },
    proFee: 372.05,
    creatorNet: 7_068.95,
    sponsor: 3_189,
    totalOutflow: 10_630,
  },
  {
    inputs: {
      gross: 10_630,
      creator: 7_441,
      proFeeBps: 500,
      referralCredits: 100,
    },
    proFee: 372.05,
    creatorNet: 6_968.95,
    sponsor: 3_189,
    totalOutflow: 10_630,
  },
  {
    inputs: { gross: 1.15, creator: 1.15, proFeeBps: 5000 },
    proFee: 0.57,
    creatorNet: 0.58,
    sponsor: 0,
    totalOutflow: 1.15,
  },
];

function checkSettleArbitrationSplitCase(
  result: ArbitrationSplitSettlement,
  expected: (typeof SETTLE_ARBITRATION_SPLIT_CASES)[number],
): void {
  if (
    result.gross !== expected.inputs.gross ||
    result.creator !== expected.inputs.creator ||
    result.sponsor !== expected.sponsor ||
    result.proFee !== expected.proFee ||
    result.referralCredits !== (expected.inputs.referralCredits ?? 0) ||
    result.creatorNet !== expected.creatorNet ||
    result.totalOutflow !== expected.totalOutflow ||
    result.balanced !== true ||
    result.creatorNet + result.proFee + result.referralCredits +
      result.sponsor !==
      result.gross
  ) {
    throw new Error(
      "benchmark self-check failed: settleArbitrationSplit",
    );
  }
}

// Pre-check outside timing: every fixture split settles to its
// hand-written expectations before any number is reported, the
// golden split's creator leg cross-checks against the independent
// settlePartialRelease call and the golden split agrees with the
// cents settleArbitrationSplitCents on the same inputs at exactly
// x100, and the over-gross split is refused with the exact error
// (never timed).
for (const c of SETTLE_ARBITRATION_SPLIT_CASES) {
  checkSettleArbitrationSplitCase(settleArbitrationSplit(c.inputs), c);
}
{
  const golden = SETTLE_ARBITRATION_SPLIT_CASES[0]!;
  const split = settleArbitrationSplit(golden.inputs);
  const leg = settlePartialRelease({
    gross: golden.inputs.gross,
    released: golden.inputs.creator,
    proFeeBps: golden.inputs.proFeeBps,
  });
  const cents = settleArbitrationSplitCents({
    grossCents: golden.inputs.gross * 100,
    creatorCents: golden.inputs.creator * 100,
    proFeeBps: golden.inputs.proFeeBps,
  });
  if (
    leg.proFee !== split.proFee ||
    leg.net !== split.creatorNet ||
    leg.remaining !== split.sponsor ||
    cents.proFeeCents !== split.proFee * 100 ||
    cents.creatorNetCents !== split.creatorNet * 100 ||
    cents.sponsorCents !== split.sponsor * 100 ||
    cents.totalOutflowCents !== split.totalOutflow * 100 ||
    cents.balanced !== split.balanced
  ) {
    throw new Error(
      "benchmark self-check failed: settleArbitrationSplit leg cross-check",
    );
  }
}
try {
  settleArbitrationSplit({
    gross: 10_630,
    creator: 10_631,
    proFeeBps: 500,
  });
  throw new Error(
    "benchmark self-check failed: settleArbitrationSplit guard",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !== "creator must not exceed gross"
  ) {
    throw e;
  }
}

function benchSettleArbitrationSplit(): number {
  return measure(() => {
    // One measured op is a single settleArbitrationSplit call on
    // the golden 70/30 split — the arbitration hot path settles
    // two legs per call, so this is the per-dispute cost. Every
    // iteration re-checks the split against its hand-written
    // expectations and the creator leg against the independent
    // settlePartialRelease call on the same amount.
    const golden = SETTLE_ARBITRATION_SPLIT_CASES[0]!;
    const split = settleArbitrationSplit(golden.inputs);
    checkSettleArbitrationSplitCase(split, golden);
    const leg = settlePartialRelease({
      gross: golden.inputs.gross,
      released: golden.inputs.creator,
      proFeeBps: golden.inputs.proFeeBps,
    });
    if (
      leg.proFee !== split.proFee ||
      leg.net !== split.creatorNet ||
      leg.remaining !== split.sponsor
    ) {
      throw new Error(
        "benchmark self-check failed: settleArbitrationSplit leg cross-check",
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// reconcileSettlements fixture: 3 settled reports against a 3-row
// external ledger, one representative per group (the #863 helper's
// bench counterpart, mirroring the demo's reconciliation segment
// and the four-groups unit test — expectations written by hand
// here, never re-derived through reconcileSettlements):
//   matched: released escrow BENCH-RECONCILE-MATCHED, golden deposit
//     10,630 at 500 bps, report outflow 10,630, ledger row 10,630.
//   report-only: expired escrow BENCH-RECONCILE-REPORT-ONLY, small
//     deposit 1,100 (1,000 pool + 100 base fee), report outflow
//     1,100, no ledger row carries it.
//   amount mismatch: released escrow BENCH-RECONCILE-MISMATCH,
//     golden deposit 10,630, report outflow 10,630, ledger row
//     10,000.
//   ledger-only: ledger row BENCH-RECONCILE-LEDGER-ONLY at 500, no
//     report accounts for it.
// Hand-pinned expectations: matched 1 / report-only 1 / ledger-only
// 1 / amount mismatch 1, matched outflow total 10,630, mismatch
// report 10,630 vs ledger 10,000. The helper is pure (it reads both
// inputs and dispatches nothing), so the same reports and ledger
// are re-paired on every iteration.
// ---------------------------------------------------------------------
const RECONCILE_SMALL_DEPOSIT = calculateDeposit({
  creatorPool: 1000,
  baseFee: 100,
  complexityMultiplier: 1.0,
  loyaltyDiscount: 0,
  oracleFee: 0,
});
if (RECONCILE_SMALL_DEPOSIT.deposit !== 1100) {
  throw new Error("benchmark fixture failed: reconcile small deposit mismatch");
}
const reconcileReportOnlyEscrow = new Escrow("BENCH-RECONCILE-REPORT-ONLY");
reconcileReportOnlyEscrow.dispatch("FUND", undefined, 1100, {
  at: new Date(BASE_MS).toISOString(),
});
reconcileReportOnlyEscrow.dispatch("EXPIRE", undefined, undefined, {
  at: new Date(BASE_MS + 1000).toISOString(),
});
const RECONCILE_REPORTS = [
  buildSettlementReport({
    escrowId: "BENCH-RECONCILE-MATCHED",
    history: runReleasedLifecycle("BENCH-RECONCILE-MATCHED").history.map(
      (e) => ({ ...e }),
    ),
    finalState: "RELEASED",
    deposit,
    settlement: { proFeeBps: 500 },
  }),
  buildSettlementReport({
    escrowId: reconcileReportOnlyEscrow.id,
    history: reconcileReportOnlyEscrow.history.map((e) => ({ ...e })),
    finalState: reconcileReportOnlyEscrow.state,
    deposit: RECONCILE_SMALL_DEPOSIT,
  }),
  buildSettlementReport({
    escrowId: "BENCH-RECONCILE-MISMATCH",
    history: runReleasedLifecycle("BENCH-RECONCILE-MISMATCH").history.map(
      (e) => ({ ...e }),
    ),
    finalState: "RELEASED",
    deposit,
    settlement: { proFeeBps: 500 },
  }),
];
const RECONCILE_LEDGER = [
  { escrowId: "BENCH-RECONCILE-MATCHED", amount: 10630 },
  { escrowId: "BENCH-RECONCILE-MISMATCH", amount: 10000 },
  { escrowId: "BENCH-RECONCILE-LEDGER-ONLY", amount: 500 },
];

function checkReconcileSettlements(
  result: ReturnType<typeof reconcileSettlements>,
): void {
  const matchedTotal = result.matched.reduce(
    (sum, r) => sum + r.totalOutflow,
    0,
  );
  if (
    result.matched.map((r) => r.escrowId).join(",") !==
      "BENCH-RECONCILE-MATCHED" ||
    result.reportOnly.map((r) => r.escrowId).join(",") !==
      "BENCH-RECONCILE-REPORT-ONLY" ||
    result.ledgerOnly.map((r) => r.escrowId).join(",") !==
      "BENCH-RECONCILE-LEDGER-ONLY" ||
    result.amountMismatch.length !== 1 ||
    result.amountMismatch[0]!.report.escrowId !== "BENCH-RECONCILE-MISMATCH" ||
    result.amountMismatch[0]!.reportAmount !== 10630 ||
    result.amountMismatch[0]!.ledgerAmount !== 10000 ||
    matchedTotal !== 10630
  ) {
    throw new Error("benchmark self-check failed: reconcileSettlements");
  }
}

// Pre-check outside timing: the timed shape itself is correct, and a
// duplicated ledger id fails fast with the exact configuration error
// (never timed).
checkReconcileSettlements(
  reconcileSettlements(RECONCILE_REPORTS, RECONCILE_LEDGER),
);
try {
  reconcileSettlements(RECONCILE_REPORTS, [
    ...RECONCILE_LEDGER,
    { escrowId: "BENCH-RECONCILE-MATCHED", amount: 10630 },
  ]);
  throw new Error(
    "benchmark self-check failed: reconcileSettlements duplicate ledger",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !==
      'invalid reconcileSettlements: duplicate ledger escrowId: "BENCH-RECONCILE-MATCHED"'
  ) {
    throw e;
  }
}

function benchReconcileSettlements(): number {
  return measure(() => {
    checkReconcileSettlements(
      reconcileSettlements(RECONCILE_REPORTS, RECONCILE_LEDGER),
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// diffEscrowSnapshots fixture: one escrow with a long history — FUND
// 10,630 plus 20 top-ups of 100 (seq 1..21, state FUNDED) —
// snapshotted, then advanced by one more top-up and a
// SUBMIT_MILESTONE step (seq 22..23, state MILESTONE_SUBMITTED) and
// snapshotted again. The before snapshot is fixed at capture time
// (`toJSON()` detaches history entries), so the pair is safe to reuse
// across timed iterations; the diff itself is pure.
const DIFF_ESCROW = new Escrow("BENCH-DIFF");
DIFF_ESCROW.dispatch("FUND", undefined, 10630, {
  at: new Date(BASE_MS).toISOString(),
});
for (let i = 0; i < 20; i++) {
  DIFF_ESCROW.dispatch("FUND", undefined, 100, {
    at: new Date(BASE_MS + (i + 1) * 1000).toISOString(),
  });
}
const DIFF_BEFORE = DIFF_ESCROW.toJSON();
DIFF_ESCROW.dispatch("FUND", undefined, 100, {
  at: new Date(BASE_MS + 21 * 1000).toISOString(),
});
DIFF_ESCROW.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
  at: new Date(BASE_MS + 22 * 1000).toISOString(),
});
const DIFF_AFTER = DIFF_ESCROW.toJSON();

function checkDiffEscrowSnapshots(
  diff: ReturnType<typeof diffEscrowSnapshots>,
): void {
  const keys = Object.keys(diff).sort().join(",");
  if (
    keys !== "historyAppended,stateChanged" ||
    diff.stateChanged?.from !== "FUNDED" ||
    diff.stateChanged?.to !== "MILESTONE_SUBMITTED" ||
    diff.historyAppended?.fromSeq !== 22 ||
    diff.historyAppended?.toSeq !== 23 ||
    diff.historyAppended?.entries.length !== 2 ||
    diff.historyAppended?.entries[0]!.event !== "FUND" ||
    diff.historyAppended?.entries[0].amount !== 100 ||
    diff.historyAppended?.entries[1]!.event !== "SUBMIT_MILESTONE"
  ) {
    throw new Error("benchmark self-check failed: diffEscrowSnapshots");
  }
}

// Pre-checks outside timing: the timed shape itself is correct, an
// identical pair reports no change, and a rewritten history entry
// fails fast with the exact divergence error (never timed).
checkDiffEscrowSnapshots(diffEscrowSnapshots(DIFF_BEFORE, DIFF_AFTER));
if (Object.keys(diffEscrowSnapshots(DIFF_BEFORE, DIFF_BEFORE)).length !== 0) {
  throw new Error(
    "benchmark self-check failed: diffEscrowSnapshots identical pair",
  );
}
const DIFF_TAMPERED = JSON.parse(JSON.stringify(DIFF_AFTER)) as typeof DIFF_AFTER;
DIFF_TAMPERED.history[0]!.amount = 10631;
try {
  diffEscrowSnapshots(DIFF_BEFORE, DIFF_TAMPERED);
  throw new Error(
    "benchmark self-check failed: diffEscrowSnapshots rewritten history",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !==
      'snapshot diff failed: history of escrow "BENCH-DIFF" diverged at entry 1 (b is not an append-only extension of a)'
  ) {
    throw e;
  }
}

function benchDiffEscrowSnapshots(): number {
  return measure(() => {
    checkDiffEscrowSnapshots(diffEscrowSnapshots(DIFF_BEFORE, DIFF_AFTER));
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// diffQuorumSnapshots fixture: two snapshots of the same 9-signer
// quorum shape under different charters — threshold 5 vs 6, one signer
// swapped (dao-9 out, dao-10 in) — carrying the same 7 recorded
// approvals (dao-1..dao-7, one second apart on a stepped fixed clock
// starting at BASE_MS), so the diff reports exactly the two charter
// keys and `approvalsChanged: false`. Built once, outside the timed
// loop, via the same `createQuorum` + `approve` path the group-14
// restore fixture uses; the diff itself is pure.
// ---------------------------------------------------------------------
const QUORUM_DIFF_THRESHOLD_BEFORE = 5;
const QUORUM_DIFF_THRESHOLD_AFTER = 6;
const QUORUM_DIFF_SIGNERS_BEFORE: readonly string[] = QUORUM_SIGNERS;
const QUORUM_DIFF_SIGNERS_AFTER: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-3",
  "dao-4",
  "dao-5",
  "dao-6",
  "dao-7",
  "dao-8",
  "dao-10",
];
const QUORUM_DIFF_APPROVAL_COUNT = 7;
function buildQuorumDiffSnapshot(
  threshold: number,
  signers: readonly string[],
): QuorumSnapshot {
  let clockMs = BASE_MS;
  const quorum = createQuorum({
    threshold,
    signers,
    now: () => clockMs,
  });
  for (let i = 0; i < QUORUM_DIFF_APPROVAL_COUNT; i++) {
    clockMs = BASE_MS + i * 1000;
    quorum.approve(QUORUM_SIGNERS[i]!);
  }
  return quorum.snapshot();
}
const QUORUM_DIFF_BEFORE = buildQuorumDiffSnapshot(
  QUORUM_DIFF_THRESHOLD_BEFORE,
  QUORUM_DIFF_SIGNERS_BEFORE,
);
const QUORUM_DIFF_AFTER = buildQuorumDiffSnapshot(
  QUORUM_DIFF_THRESHOLD_AFTER,
  QUORUM_DIFF_SIGNERS_AFTER,
);

function checkDiffQuorumSnapshots(
  diff: ReturnType<typeof diffQuorumSnapshots>,
): void {
  const keys = Object.keys(diff).sort().join(",");
  if (
    keys !== "approvalsChanged,signersChanged,thresholdChanged" ||
    diff.approvalsChanged !== false ||
    diff.thresholdChanged?.from !== QUORUM_DIFF_THRESHOLD_BEFORE ||
    diff.thresholdChanged?.to !== QUORUM_DIFF_THRESHOLD_AFTER ||
    JSON.stringify(diff.signersChanged?.from) !==
      JSON.stringify(QUORUM_DIFF_SIGNERS_BEFORE) ||
    JSON.stringify(diff.signersChanged?.to) !==
      JSON.stringify(QUORUM_DIFF_SIGNERS_AFTER)
  ) {
    throw new Error("benchmark self-check failed: diffQuorumSnapshots");
  }
}

// Pre-checks outside timing: the timed shape itself is correct, and an
// identical pair reports exactly `{ approvalsChanged: false }` — the
// always-present master switch, never an empty object.
checkDiffQuorumSnapshots(
  diffQuorumSnapshots(QUORUM_DIFF_BEFORE, QUORUM_DIFF_AFTER),
);
if (
  JSON.stringify(
    diffQuorumSnapshots(QUORUM_DIFF_BEFORE, QUORUM_DIFF_BEFORE),
  ) !== '{"approvalsChanged":false}'
) {
  throw new Error(
    "benchmark self-check failed: diffQuorumSnapshots identical pair",
  );
}

function benchDiffQuorumSnapshots(): number {
  return measure(() => {
    checkDiffQuorumSnapshots(
      diffQuorumSnapshots(QUORUM_DIFF_BEFORE, QUORUM_DIFF_AFTER),
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// diffSettlementReports fixture: the module-scope golden released
// `report` (500 bps) re-settled at 600 bps from the same history and
// deposit — the same pair the demo's single-report diff segment pins
// (backlog #1109). Both reports are built once outside the timed loop;
// the diff itself is pure.
const REPORT_AT_HIGHER_FEE = buildSettlementReport({
  escrowId: releasedEscrow.id,
  history: historyFixture,
  finalState: "RELEASED",
  deposit,
  settlement: { proFeeBps: 600 },
});

function checkDiffSettlementReports(
  diff: ReturnType<typeof diffSettlementReports>,
): void {
  const keys = Object.keys(diff).sort().join(",");
  const changedParties =
    diff.partiesChanged?.changed.map((entry) => entry.role) ?? [];
  if (
    keys !== "partiesChanged,settlementChanged" ||
    diff.settlementChanged?.from?.gross !== 10630 ||
    diff.settlementChanged?.to?.gross !== 10630 ||
    diff.settlementChanged?.from?.proFee !== 531.5 ||
    diff.settlementChanged?.to?.proFee !== 637.8 ||
    diff.settlementChanged?.from?.net !== 10098.5 ||
    diff.settlementChanged?.to?.net !== 9992.2 ||
    diff.settlementChanged?.from?.referralCredits !== 0 ||
    diff.settlementChanged?.to?.referralCredits !== 0 ||
    diff.partiesChanged?.added.length !== 0 ||
    diff.partiesChanged?.removed.length !== 0 ||
    changedParties.join(",") !== "creator,platform" ||
    diff.partiesChanged?.changed[0]?.from.net !== 10098.5 ||
    diff.partiesChanged?.changed[0]?.to.net !== 9992.2 ||
    diff.partiesChanged?.changed[1]?.from.net !== 531.5 ||
    diff.partiesChanged?.changed[1]?.to.net !== 637.8 ||
    diff.currencyChanged !== undefined ||
    diff.outcomeChanged !== undefined ||
    diff.totalInflowChanged !== undefined ||
    diff.totalOutflowChanged !== undefined
  ) {
    throw new Error("benchmark self-check failed: diffSettlementReports");
  }
}

// Pre-checks outside timing: the timed shape itself is correct, an
// identical pair reports no change, and a cross-escrow pair fails fast
// with the exact identity error (never timed).
checkDiffSettlementReports(
  diffSettlementReports(report, REPORT_AT_HIGHER_FEE),
);
if (Object.keys(diffSettlementReports(report, report)).length !== 0) {
  throw new Error(
    "benchmark self-check failed: diffSettlementReports identical pair",
  );
}
const REPORT_OTHER_ESCROW = buildSettlementReport({
  escrowId: "BENCH-001-OTHER",
  history: historyFixture,
  finalState: "RELEASED",
  deposit,
  settlement: { proFeeBps: 500 },
});
try {
  diffSettlementReports(report, REPORT_OTHER_ESCROW);
  throw new Error(
    "benchmark self-check failed: diffSettlementReports cross-escrow pair",
  );
} catch (e) {
  if (
    !(e instanceof Error) ||
    e.message !==
      'settlement report diff failed: cannot diff reports of different escrows ("BENCH-001" vs "BENCH-001-OTHER")'
  ) {
    throw e;
  }
}

function benchDiffSettlementReports(): number {
  return measure(() => {
    checkDiffSettlementReports(
      diffSettlementReports(report, REPORT_AT_HIGHER_FEE),
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// renderSettlementReportsSummary / diffSettlementReportsSummaries
// fixtures: the module-scope batch-4 summary (built once from the
// pre-built batchResults — the summarizer and both measured ops only
// read it, so the same summaries are re-used on every iteration) and
// the top-up batch-2 summary (built once from topupBatchResults).
// Expected figures are hand-derived from the batch compositions — NOT
// produced by the implementation — and cross-checked against the
// batch checks above (checkBatchSummary pins the batch-4 figures,
// checkTopupBatchResults pins the top-up figures):
//   batch-4 summary: total 4, reports 3, errors 1; outcomes released
//     2, refunded 1, expired 0, partially-released 0; totals 31,890
//     (deposit = inflow = outflow; remaining 0 — two released and
//     one refunded report, all fully settled); sponsor inflow 10,630
//     (the refund only), outflow 31,890, net -21,260; creator inflow
//     2 x 10,098.50 = 20,197; platform inflow 2 x 531.50 = 1,063;
//     referrer 0; single UNSPECIFIED bucket (no input carries a
//     currency), 3 reports, 31,890 in = 31,890 out, remaining 0;
//     balanced true.
//   top-up summary: total 2, reports 2, errors 0; outcomes released
//     2; totals 15,630 (10,630 + 5,000); sponsor outflow 15,630,
//     creator inflow 10,098.50 + 4,750 = 14,848.50, platform inflow
//     531.50 + 250 = 781.50; UNSPECIFIED bucket, 2 reports, 15,630;
//     balanced true.
// The render pins the whole 17-line text verbatim and in order; the
// diff pins the change-key set (exactly the eight moved top-level
// fields plus partiesChanged and byCurrencyChanged — totalRemaining
// stays 0 on both sides and balanced stays true, so neither appears)
// and every moved figure.
const batchSummary = summarizeSettlementReports(batchResults);
const topupBatchSummary = summarizeSettlementReports(topupBatchResults);

const RENDER_SUMMARY_EXPECTED_LINES: readonly string[] = [
  "Settlement reports summary",
  "Reports: 3 (errors: 1)",
  "Released: 2",
  "Refunded: 1",
  "Expired: 0",
  "Split: 0",
  "Partially-released: 0",
  "Total deposit: 31890.00",
  "Total inflow: 31890.00",
  "Total outflow: 31890.00",
  "Total remaining: 0.00",
  "Sponsor (depositor): inflow 10630.00, outflow 31890.00, net -21260.00",
  "Creator (payee): inflow 20197.00, outflow 0.00, net 20197.00",
  "Platform (pro fee): inflow 1063.00, outflow 0.00, net 1063.00",
  "Referrer (referral credits): inflow 0.00, outflow 0.00, net 0.00",
  "UNSPECIFIED: 3 reports, deposit 31890.00, inflow 31890.00, outflow 31890.00, remaining 0.00",
  "Balanced: true",
  "Amounts are in the reports' currency units, shown with two decimals; top-level totals sum figures across currencies — read the per-currency rows for single-currency money.",
];

function checkRenderSettlementReportsSummary(text: string): void {
  if (text !== RENDER_SUMMARY_EXPECTED_LINES.join("\n")) {
    throw new Error(
      "benchmark self-check failed: renderSettlementReportsSummary",
    );
  }
}

function checkDiffSettlementReportsSummaries(
  diff: ReturnType<typeof diffSettlementReportsSummaries>,
): void {
  const keys = Object.keys(diff).sort().join(",");
  const changedParties =
    diff.partiesChanged?.changed.map((entry) => entry.role) ?? [];
  const changedCurrencies =
    diff.byCurrencyChanged?.changed.map((entry) => entry.currency) ?? [];
  if (
    keys !==
      "byCurrencyChanged,errorsChanged,outcomesChanged,partiesChanged,reportsChanged,totalChanged,totalDepositChanged,totalInflowChanged,totalOutflowChanged" ||
    diff.totalChanged?.from !== 4 ||
    diff.totalChanged?.to !== 2 ||
    diff.reportsChanged?.from !== 3 ||
    diff.reportsChanged?.to !== 2 ||
    diff.errorsChanged?.from !== 1 ||
    diff.errorsChanged?.to !== 0 ||
    diff.outcomesChanged?.from.released !== 2 ||
    diff.outcomesChanged?.from.refunded !== 1 ||
    diff.outcomesChanged?.from.expired !== 0 ||
    diff.outcomesChanged?.from["partially-released"] !== 0 ||
    diff.outcomesChanged?.to.released !== 2 ||
    diff.outcomesChanged?.to.refunded !== 0 ||
    diff.outcomesChanged?.to.expired !== 0 ||
    diff.outcomesChanged?.to["partially-released"] !== 0 ||
    diff.totalDepositChanged?.from !== 31890 ||
    diff.totalDepositChanged?.to !== 15630 ||
    diff.totalInflowChanged?.from !== 31890 ||
    diff.totalInflowChanged?.to !== 15630 ||
    diff.totalOutflowChanged?.from !== 31890 ||
    diff.totalOutflowChanged?.to !== 15630 ||
    diff.totalRemainingChanged !== undefined ||
    diff.balancedChanged !== undefined ||
    diff.partiesChanged?.added.length !== 0 ||
    diff.partiesChanged?.removed.length !== 0 ||
    changedParties.join(",") !== "sponsor,creator,platform" ||
    diff.partiesChanged?.changed[0]?.from.inflow !== 10630 ||
    diff.partiesChanged?.changed[0]?.from.outflow !== 31890 ||
    diff.partiesChanged?.changed[0]?.from.net !== -21260 ||
    diff.partiesChanged?.changed[0]?.to.inflow !== 0 ||
    diff.partiesChanged?.changed[0]?.to.outflow !== 15630 ||
    diff.partiesChanged?.changed[0]?.to.net !== -15630 ||
    diff.partiesChanged?.changed[1]?.from.inflow !== 20197 ||
    diff.partiesChanged?.changed[1]?.to.inflow !== 14848.5 ||
    diff.partiesChanged?.changed[1]?.from.net !== 20197 ||
    diff.partiesChanged?.changed[1]?.to.net !== 14848.5 ||
    diff.partiesChanged?.changed[2]?.from.inflow !== 1063 ||
    diff.partiesChanged?.changed[2]?.to.inflow !== 781.5 ||
    diff.partiesChanged?.changed[2]?.from.net !== 1063 ||
    diff.partiesChanged?.changed[2]?.to.net !== 781.5 ||
    diff.byCurrencyChanged?.added.length !== 0 ||
    diff.byCurrencyChanged?.removed.length !== 0 ||
    changedCurrencies.join(",") !== "UNSPECIFIED" ||
    diff.byCurrencyChanged?.changed[0]?.from.reports !== 3 ||
    diff.byCurrencyChanged?.changed[0]?.to.reports !== 2 ||
    diff.byCurrencyChanged?.changed[0]?.from.totalDeposit !== 31890 ||
    diff.byCurrencyChanged?.changed[0]?.to.totalDeposit !== 15630 ||
    diff.byCurrencyChanged?.changed[0]?.from.totalInflow !== 31890 ||
    diff.byCurrencyChanged?.changed[0]?.to.totalInflow !== 15630 ||
    diff.byCurrencyChanged?.changed[0]?.from.totalOutflow !== 31890 ||
    diff.byCurrencyChanged?.changed[0]?.to.totalOutflow !== 15630 ||
    diff.byCurrencyChanged?.changed[0]?.from.totalRemaining !== 0 ||
    diff.byCurrencyChanged?.changed[0]?.to.totalRemaining !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: diffSettlementReportsSummaries",
    );
  }
}

// Pre-checks outside timing: the rendered batch text is verbatim, the
// summary diff pins the moved fields, and an identical pair reports
// no change (never timed).
checkRenderSettlementReportsSummary(
  renderSettlementReportsSummary(batchSummary),
);
checkDiffSettlementReportsSummaries(
  diffSettlementReportsSummaries(batchSummary, topupBatchSummary),
);
if (
  Object.keys(diffSettlementReportsSummaries(batchSummary, batchSummary))
    .length !== 0
) {
  throw new Error(
    "benchmark self-check failed: diffSettlementReportsSummaries identical pair",
  );
}

function benchRenderSettlementReportsSummary(): number {
  return measure(() => {
    checkRenderSettlementReportsSummary(
      renderSettlementReportsSummary(batchSummary),
    );
  }, ITERATIONS);
}

function benchDiffSettlementReportsSummaries(): number {
  return measure(() => {
    checkDiffSettlementReportsSummaries(
      diffSettlementReportsSummaries(batchSummary, topupBatchSummary),
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// parseSettlementReportsSummaryCsv / parseSettlementReportsSummaryJson
// fixtures: the CSV and JSON of the module-scope batch-4 `batchSummary`
// above (3 reports + 1 error: released 2, refunded 1, totals 31,890,
// single UNSPECIFIED bucket) — the same summary the #1102 text-render
// row re-renders, so the bench CSV/JSON rows and the render row can
// never drift apart in figures. Both parsers are pure (they only read
// the text and return a fresh object graph), and the renderers are
// pure too, so each measured op is a full render → parse round-trip
// over the same summary. The check below compares the parsed summary
// field for field against the hand-derived batch-4 figures (the same
// figures `checkBatchSummary` pins: totals, outcome counts, the four
// party ledgers, the UNSPECIFIED bucket) and re-renders it
// byte-identically through the matching renderer: the CSV carries
// every field, so equality against the full summary is the check
// here — the JSON row additionally pins `JSON.stringify(parsed)`
// against the export text itself, exact deep equality, because the
// parsed key order is the export's canonical order (see the
// single-report `parseSettlementReportJson` row for the same
// argument). A drift in either import shape or in the shared
// self-consistency check breaks the run instead of silently
// re-timing a changed import.
// ---------------------------------------------------------------------
const SUMMARY_CSV: string = renderSettlementReportsSummaryCsv(batchSummary);
const SUMMARY_JSON: string =
  renderSettlementReportsSummaryJson(batchSummary);

function checkParsedSettlementReportsSummary(
  parsed: SettlementReportsSummary,
  text: string,
  render: (summary: SettlementReportsSummary) => string,
  label: string,
): void {
  if (
    parsed.total !== 4 ||
    parsed.reports !== 3 ||
    parsed.errors !== 1 ||
    parsed.outcomes.released !== 2 ||
    parsed.outcomes.refunded !== 1 ||
    parsed.outcomes.expired !== 0 ||
    parsed.outcomes["partially-released"] !== 0 ||
    parsed.totalDeposit !== 31890 ||
    parsed.totalInflow !== 31890 ||
    parsed.totalOutflow !== 31890 ||
    parsed.totalRemaining !== 0 ||
    parsed.balanced !== true ||
    parsed.parties.length !== 4 ||
    parsed.parties[0]!.party !== "sponsor" ||
    parsed.parties[0]!.inflow !== 10630 ||
    parsed.parties[0]!.outflow !== 31890 ||
    parsed.parties[0]!.net !== -21260 ||
    parsed.parties[1]!.party !== "creator" ||
    parsed.parties[1]!.inflow !== 20197 ||
    parsed.parties[1]!.outflow !== 0 ||
    parsed.parties[1]!.net !== 20197 ||
    parsed.parties[2]!.party !== "platform" ||
    parsed.parties[2]!.inflow !== 1063 ||
    parsed.parties[2]!.outflow !== 0 ||
    parsed.parties[2]!.net !== 1063 ||
    parsed.parties[3]!.party !== "referrer" ||
    parsed.parties[3]!.inflow !== 0 ||
    parsed.parties[3]!.outflow !== 0 ||
    parsed.parties[3]!.net !== 0 ||
    Object.keys(parsed.byCurrency).join(",") !== "UNSPECIFIED" ||
    parsed.byCurrency.UNSPECIFIED!.reports !== 3 ||
    parsed.byCurrency.UNSPECIFIED!.totalDeposit !== 31890 ||
    parsed.byCurrency.UNSPECIFIED!.totalInflow !== 31890 ||
    parsed.byCurrency.UNSPECIFIED!.totalOutflow !== 31890 ||
    parsed.byCurrency.UNSPECIFIED!.totalRemaining !== 0
  ) {
    throw new Error(
      `benchmark self-check failed: ${label} summary equality`,
    );
  }
  if (render(parsed) !== text) {
    throw new Error(`benchmark self-check failed: ${label} re-render`);
  }
}

function checkParsedSettlementReportsSummaryJson(
  parsed: SettlementReportsSummary,
): void {
  checkParsedSettlementReportsSummary(
    parsed,
    SUMMARY_JSON,
    renderSettlementReportsSummaryJson,
    "parseSettlementReportsSummaryJson",
  );
  if (JSON.stringify(parsed) !== SUMMARY_JSON) {
    throw new Error(
      "benchmark self-check failed: parseSettlementReportsSummaryJson deep equality",
    );
  }
}

// Pre-checks outside the timed loop: the batch-4 summary round-trips
// through both wire forms before any number is reported.
checkParsedSettlementReportsSummary(
  parseSettlementReportsSummaryCsv(SUMMARY_CSV),
  SUMMARY_CSV,
  renderSettlementReportsSummaryCsv,
  "parseSettlementReportsSummaryCsv",
);
checkParsedSettlementReportsSummaryJson(
  parseSettlementReportsSummaryJson(SUMMARY_JSON),
);

// Outside the timed loop: the import fail-fast probes and the
// fresh-object-graph probes. A copy whose summary-row totalDeposit is
// 1 higher than the currency buckets' sum must be rejected with the
// exact import error (a summary row that disagrees with its own
// buckets never becomes a plausible-looking summary), a JSON copy
// with the `parties` field removed must be rejected with the exact
// import error, and two parses of the same text must yield
// independent graphs (mutating one leaves a fresh parse untouched) —
// the imports promise a fresh object graph, not a shared cache.
{
  const damagedCsv = SUMMARY_CSV.replace(
    "31890.00,31890.00,31890.00,0.00",
    "31891.00,31890.00,31890.00,0.00",
  );
  let damagedCsvError = "";
  try {
    parseSettlementReportsSummaryCsv(damagedCsv);
  } catch (err) {
    damagedCsvError = err instanceof Error ? err.message : String(err);
  }
  if (
    damagedCsvError !==
    "cannot parse settlement reports summary CSV: currency buckets sum to totalDeposit 31890 but totalDeposit is 31891"
  ) {
    throw new Error(
      "benchmark fixture failed: parseSettlementReportsSummaryCsv damaged-input gate",
    );
  }
  const damagedJsonParsed = JSON.parse(SUMMARY_JSON) as Record<
    string,
    unknown
  >;
  delete damagedJsonParsed.parties;
  let damagedJsonError = "";
  try {
    parseSettlementReportsSummaryJson(JSON.stringify(damagedJsonParsed));
  } catch (err) {
    damagedJsonError = err instanceof Error ? err.message : String(err);
  }
  if (
    damagedJsonError !==
    'cannot parse settlement reports summary JSON: missing field "parties"'
  ) {
    throw new Error(
      "benchmark fixture failed: parseSettlementReportsSummaryJson damaged-input gate",
    );
  }
  const firstCsvParse = parseSettlementReportsSummaryCsv(SUMMARY_CSV);
  firstCsvParse.parties[0]!.inflow = -1;
  checkParsedSettlementReportsSummary(
    parseSettlementReportsSummaryCsv(SUMMARY_CSV),
    SUMMARY_CSV,
    renderSettlementReportsSummaryCsv,
    "parseSettlementReportsSummaryCsv",
  );
  const firstJsonParse = parseSettlementReportsSummaryJson(SUMMARY_JSON);
  firstJsonParse.parties[0]!.inflow = -1;
  checkParsedSettlementReportsSummaryJson(
    parseSettlementReportsSummaryJson(SUMMARY_JSON),
  );
}

function benchParseSettlementReportsSummaryCsv(): number {
  // Per-iteration self-check: the round-tripped summary equals the
  // hand-pinned batch-4 figures and re-renders byte-identically — a
  // drift in the import shape or in the TOTAL self-consistency check
  // breaks the run instead of silently re-timing a changed import.
  return measure(() => {
    checkParsedSettlementReportsSummary(
      parseSettlementReportsSummaryCsv(
        renderSettlementReportsSummaryCsv(batchSummary),
      ),
      SUMMARY_CSV,
      renderSettlementReportsSummaryCsv,
      "parseSettlementReportsSummaryCsv",
    );
  }, ITERATIONS);
}

function benchParseSettlementReportsSummaryJson(): number {
  // Per-iteration self-check: the round-tripped summary equals the
  // hand-pinned batch-4 figures, re-renders byte-identically, and
  // stringifies to the export text itself — a drift in the import
  // shape or in the shared self-consistency check breaks the run
  // instead of silently re-timing a changed import.
  return measure(() => {
    checkParsedSettlementReportsSummaryJson(
      parseSettlementReportsSummaryJson(
        renderSettlementReportsSummaryJson(batchSummary),
      ),
    );
  }, ITERATIONS);
}

// renderSettlementReportsSummaryCsv / renderSettlementReportsSummaryJson
// fixtures: the module-scope batch-4 `batchSummary` above (3 reports +
// 1 error: released 2, refunded 1, totals 31,890, single UNSPECIFIED
// bucket) — the pure-render counterpart of the #1162 round-trip rows:
// each measured op is one render, so the wire forms' rendering cost is
// metered apart from the parse cost. The CSV check pins the whole
// 12-line text verbatim and in order (header, summary row, five
// outcome rows, four party rows, one currency row — the figures are
// the same hand-derived batch-4 figures `checkBatchSummary` pins);
// the JSON check parses the text and pins the totals fields, then
// pins `JSON.stringify(parsed)` against the export text itself, exact
// deep equality, because the parsed key order is the export's
// canonical order (see the single-report `renderReportJson` row for
// the same argument). A drift in either renderer's output breaks the
// run instead of silently re-timing a changed export.
// ---------------------------------------------------------------------
const SUMMARY_CSV_EXPECTED_LINES: readonly string[] = [
  "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced",
  "summary,,,4,3,1,31890.00,31890.00,31890.00,0.00,,true",
  "outcome,released,2,,,,,,,,,",
  "outcome,refunded,1,,,,,,,,,",
  "outcome,expired,0,,,,,,,,,",
  "outcome,split,0,,,,,,,,,",
  "outcome,partially-released,0,,,,,,,,,",
  "party,sponsor,,,,,,10630.00,31890.00,,-21260.00,",
  "party,creator,,,,,,20197.00,0.00,,20197.00,",
  "party,platform,,,,,,1063.00,0.00,,1063.00,",
  "party,referrer,,,,,,0.00,0.00,,0.00,",
  "currency,UNSPECIFIED,3,,,,31890.00,31890.00,31890.00,0.00,,",
];

function checkRenderedSettlementReportsSummaryCsv(text: string): void {
  if (text !== SUMMARY_CSV_EXPECTED_LINES.join("\n")) {
    throw new Error(
      "benchmark self-check failed: renderSettlementReportsSummaryCsv",
    );
  }
}

function checkRenderedSettlementReportsSummaryJson(text: string): void {
  const parsed = JSON.parse(text) as SettlementReportsSummary;
  if (
    parsed.total !== 4 ||
    parsed.reports !== 3 ||
    parsed.errors !== 1 ||
    parsed.outcomes.released !== 2 ||
    parsed.outcomes.refunded !== 1 ||
    parsed.outcomes.expired !== 0 ||
    parsed.outcomes["partially-released"] !== 0 ||
    parsed.totalDeposit !== 31890 ||
    parsed.totalInflow !== 31890 ||
    parsed.totalOutflow !== 31890 ||
    parsed.totalRemaining !== 0 ||
    parsed.balanced !== true ||
    parsed.parties.length !== 4 ||
    parsed.parties[0]!.party !== "sponsor" ||
    parsed.parties[0]!.inflow !== 10630 ||
    parsed.parties[0]!.outflow !== 31890 ||
    parsed.parties[0]!.net !== -21260 ||
    parsed.parties[1]!.party !== "creator" ||
    parsed.parties[1]!.inflow !== 20197 ||
    parsed.parties[1]!.outflow !== 0 ||
    parsed.parties[1]!.net !== 20197 ||
    parsed.parties[2]!.party !== "platform" ||
    parsed.parties[2]!.inflow !== 1063 ||
    parsed.parties[2]!.outflow !== 0 ||
    parsed.parties[2]!.net !== 1063 ||
    parsed.parties[3]!.party !== "referrer" ||
    parsed.parties[3]!.inflow !== 0 ||
    parsed.parties[3]!.outflow !== 0 ||
    parsed.parties[3]!.net !== 0 ||
    Object.keys(parsed.byCurrency).join(",") !== "UNSPECIFIED" ||
    parsed.byCurrency.UNSPECIFIED!.reports !== 3 ||
    parsed.byCurrency.UNSPECIFIED!.totalDeposit !== 31890 ||
    parsed.byCurrency.UNSPECIFIED!.totalInflow !== 31890 ||
    parsed.byCurrency.UNSPECIFIED!.totalOutflow !== 31890 ||
    parsed.byCurrency.UNSPECIFIED!.totalRemaining !== 0
  ) {
    throw new Error(
      "benchmark self-check failed: renderSettlementReportsSummaryJson summary equality",
    );
  }
  if (JSON.stringify(parsed) !== text) {
    throw new Error(
      "benchmark self-check failed: renderSettlementReportsSummaryJson deep equality",
    );
  }
}

// Pre-checks outside the timed loop: the batch-4 summary renders to
// both wire forms before any number is reported.
checkRenderedSettlementReportsSummaryCsv(
  renderSettlementReportsSummaryCsv(batchSummary),
);
checkRenderedSettlementReportsSummaryJson(
  renderSettlementReportsSummaryJson(batchSummary),
);

function benchRenderSettlementReportsSummaryCsv(): number {
  // Per-iteration self-check: the rendered CSV is the hand-pinned
  // 12-line batch-4 table, byte-identical — a drift in the export
  // shape breaks the run instead of silently re-timing a changed
  // export.
  return measure(() => {
    checkRenderedSettlementReportsSummaryCsv(
      renderSettlementReportsSummaryCsv(batchSummary),
    );
  }, ITERATIONS);
}

function benchRenderSettlementReportsSummaryJson(): number {
  // Per-iteration self-check: the rendered JSON parses back to the
  // hand-pinned batch-4 figures and stringifies to the export text
  // itself — a drift in the export shape or in the canonical key
  // order breaks the run instead of silently re-timing a changed
  // export.
  return measure(() => {
    checkRenderedSettlementReportsSummaryJson(
      renderSettlementReportsSummaryJson(batchSummary),
    );
  }, ITERATIONS);
}

function benchExpiredEscrows(): number {
  return measure(() => {
    checkWatchdogIds(
      expiredEscrows(watchdogBatch, WATCHDOG_NOW),
      WATCHDOG_EXPIRED_IDS,
      "expiredEscrows",
    );
  }, ITERATIONS);
}

function benchStaleEscrows(): number {
  return measure(() => {
    checkWatchdogIds(
      staleEscrows(watchdogBatch, WATCHDOG_BUDGETS, WATCHDOG_NOW),
      WATCHDOG_STALE_IDS,
      "staleEscrows",
    );
  }, ITERATIONS);
}

function benchStuckEscrows(): number {
  // Pure selector over the fixed 40-escrow stuck batch (backlog
  // #1442): no fixture rebuild, no mutation. Per-iteration self-check
  // pins the selected set to exactly the 10 hand-counted DISPUTED
  // ids, in batch order — a drift in the selector (or in the
  // transition table it reads) breaks the run instead of silently
  // re-timing a changed selection. The not-overdue control group and
  // the stuck/expirable partition are pinned once outside the timed
  // loop, next to the fixture.
  return measure(() => {
    checkWatchdogIds(
      stuckEscrows(stuckBatch, WATCHDOG_NOW),
      STUCK_IDS,
      "stuckEscrows",
    );
  }, ITERATIONS);
}

function benchEscrowsByState(): number {
  return measure(() => {
    checkFilterIds(
      escrowsByState(filterBatch, "FUNDED"),
      FILTER_FUNDED_IDS,
      "escrowsByState",
    );
  }, ITERATIONS);
}

function benchEscrowsByActor(): number {
  return measure(() => {
    checkFilterIds(
      escrowsByActor(filterBatch, "alice"),
      FILTER_ALICE_IDS,
      "escrowsByActor",
    );
  }, ITERATIONS);
}

function benchEscrowsByEvent(): number {
  return measure(() => {
    checkFilterIds(
      escrowsByEvent(filterBatch, "DISPUTE"),
      FILTER_DISPUTE_IDS,
      "escrowsByEvent",
    );
  }, ITERATIONS);
}

function benchEscrowsByFilters(): number {
  return measure(() => {
    checkFilterIds(
      escrowsByFilters(filterBatch, {
        state: "DISPUTED",
        actor: "carol",
        event: "DISPUTE",
      }),
      FILTER_COMBINED_IDS,
      "escrowsByFilters",
    );
  }, ITERATIONS);
}

function benchEscrowsBySettlementRef(): number {
  return measure(() => {
    checkFilterIds(
      escrowsBySettlementRef(filterBatch, FILTER_SETTLEMENT_REF),
      FILTER_SETTLEMENT_REF_IDS,
      "escrowsBySettlementRef",
    );
  }, ITERATIONS);
}

function benchSettlementAging(): number {
  return measure(() => {
    checkAgingResult(
      settlementAging(agingBatch, AGING_NOW),
      AGING_EXPECTED,
      "settlementAging",
    );
  }, ITERATIONS);
}

function benchUnreconciledSettlements(): number {
  return measure(() => {
    checkFilterIds(
      unreconciledSettlements(unrecBatch),
      UNREC_EXPECTED_IDS,
      "unreconciledSettlements",
    );
  }, ITERATIONS);
}

function benchStateAt(): number {
  return measure(() => {
    // Per-iteration self-check: the mid-history query returns the
    // hand-pinned FUNDED state, and the pure read leaves the escrow's
    // terminal state and 64-entry history untouched (see the fixture
    // above).
    checkStateAt(
      stateAtEscrow.stateAt(STATE_AT_MID),
      "FUNDED",
      "mid-history query",
    );
    if (
      stateAtEscrow.state !== "RELEASED" ||
      stateAtEscrow.history.length !== 64
    ) {
      throw new Error(
        "benchmark self-check failed: stateAt query mutated the escrow",
      );
    }
  }, ITERATIONS);
}

function benchStateAtFromHistory(): number {
  return measure(() => {
    // Per-iteration self-check: the mid-history query over the raw
    // log returns the hand-pinned FUNDED state, and the pure read
    // leaves the 64-entry fixture untouched (see the fixture above).
    checkStateAtFromHistory(
      stateAtFromHistory(stateAtFromHistoryFixture, STATE_AT_MID),
      "FUNDED",
      "mid-history query",
    );
    if (stateAtFromHistoryFixture.length !== 64) {
      throw new Error(
        "benchmark self-check failed: stateAtFromHistory query mutated the history",
      );
    }
  }, ITERATIONS);
}

// Minor-unit display/parse round-trip fixture (backlog #1165): the
// fixed 12-vector corpus the `formatMinorUnits` / `parseMinorUnits`
// unit tests pin, spanning the boundaries the settlement display
// and reconciliation-import paths actually hit. Hand-pinned
// expectations (NOT produced by the implementation — each string
// was written out by hand from the integer-arithmetic rule and
// cross-checked against the unit tests):
//   - 0 -> "0.00" (zero renders with two decimals, no minus);
//   - 1 -> "0.01" (a single cent: the smallest non-zero amount);
//   - 99 -> "0.99" (largest sub-yuan amount);
//   - 100 -> "1.00" (one-yuan boundary);
//   - 101 -> "1.01" (just over one yuan);
//   - 10098 -> "100.98" (the golden deposit in cents);
//   - 1063000 -> "10630.00" (the golden deposit, 1,063,000 cents,
//     the fee calculator's agreement vector);
//   - -1 -> "-0.01" (negative cent keeps its minus);
//   - -100 -> "-1.00" (negative one yuan);
//   - -10098 -> "-100.98" (negative golden);
//   - 1234567890123 -> "12345678901.23" (large amount, exact
//     through integer arithmetic, never float division);
//   - Number.MAX_SAFE_INTEGER -> "90071992547409.91" (largest safe
//     integer formats exactly, remainder 91).
// The dataquest sibling benchmarks the two directions on separate
// rows; here they are one row because the settlement path always
// pays both (format for the statement, parse back for the import),
// so the round-trip is the cost the reconciliation job actually
// incurs per amount.
const MINOR_UNITS_ROUND_TRIP_CASES: Array<{
  input: number;
  formatted: string;
}> = [
  { input: 0, formatted: "0.00" },
  { input: 1, formatted: "0.01" },
  { input: 99, formatted: "0.99" },
  { input: 100, formatted: "1.00" },
  { input: 101, formatted: "1.01" },
  { input: 10098, formatted: "100.98" },
  { input: 1063000, formatted: "10630.00" },
  { input: -1, formatted: "-0.01" },
  { input: -100, formatted: "-1.00" },
  { input: -10098, formatted: "-100.98" },
  { input: 1234567890123, formatted: "12345678901.23" },
  { input: Number.MAX_SAFE_INTEGER, formatted: "90071992547409.91" },
];
if (MINOR_UNITS_ROUND_TRIP_CASES.length !== 12) {
  throw new Error(
    "benchmark fixture failed: minor-units round-trip corpus size",
  );
}
function checkMinorUnitsRoundTrip(
  input: number,
  formatted: string,
  label: string,
): void {
  if (formatMinorUnits(input) !== formatted) {
    throw new Error(
      `benchmark self-check failed (${label}): formatMinorUnits(${input}): expected ${formatted}, got ${formatMinorUnits(input)}`,
    );
  }
  if (parseMinorUnits(formatted) !== input) {
    throw new Error(
      `benchmark self-check failed (${label}): parseMinorUnits(${formatted}): expected ${input}, got ${parseMinorUnits(formatted)}`,
    );
  }
}
// Illegal-input rejection (outside the timed loop): a fractional
// "minor unit" is a caller error, not a representable amount, and
// the strict parser rejects over-precision, separators, scientific
// notation, and empty input — plus an amount past the safe-integer
// range, which must overflow loudly instead of returning a
// rounded-off integer.
let minorUnitsFractionalError = "";
try {
  formatMinorUnits(1.5);
} catch (err) {
  minorUnitsFractionalError = (err as Error).message;
}
if (
  minorUnitsFractionalError !== "minor units must be an integer, got 1.5"
) {
  throw new Error(
    "benchmark fixture failed: formatMinorUnits fractional input error mismatch",
  );
}
for (const bad of ["12.345", "1,234.56", "1.2e3", ""]) {
  let rejected = false;
  try {
    parseMinorUnits(bad);
  } catch (err) {
    rejected = (err as Error).message.includes(
      "is not a strict decimal amount",
    );
  }
  if (!rejected) {
    throw new Error(
      `benchmark fixture failed: parseMinorUnits accepted ${JSON.stringify(bad)}`,
    );
  }
}
let minorUnitsOverflowError = "";
try {
  parseMinorUnits("90071992547409.92");
} catch (err) {
  minorUnitsOverflowError = (err as Error).message;
}
if (!minorUnitsOverflowError.includes("minor units conversion overflowed")) {
  throw new Error(
    "benchmark fixture failed: parseMinorUnits overflow error mismatch",
  );
}
for (const { input, formatted } of MINOR_UNITS_ROUND_TRIP_CASES) {
  checkMinorUnitsRoundTrip(input, formatted, "fixture build");
}

function benchFormatMinorUnitsParseMinorUnitsRoundTrip(): number {
  return measure(() => {
    // Per-iteration self-check: every vector formats to exactly
    // its pinned string and parses back to exactly its input —
    // the round-trip the settlement display/import path pays per
    // amount. Pure functions, so no fixture rebuild is needed.
    for (const { input, formatted } of MINOR_UNITS_ROUND_TRIP_CASES) {
      checkMinorUnitsRoundTrip(input, formatted, "timed loop");
    }
  }, ITERATIONS);
}

// Minor-unit conversion fixture (backlog #1642): the conversion
// counterpart of the #1165 display/parse row — the same fixed
// 12-vector corpus in major units (the amounts the #1165 row
// formats), so the two rows read the same money. Hand-pinned
// expectations (NOT produced by the implementation — each count
// was written out by hand from the exact-decimal rule in
// `toMinorUnits` and cross-checked against
// `test/toMinorUnits.test.ts`):
//   - 0 -> 0 (zero converts to zero, never -0);
//   - 0.01 -> 1 (a single cent);
//   - 0.99 -> 99 (largest sub-yuan amount);
//   - 1 -> 100 (one-yuan boundary);
//   - 1.01 -> 101 (just over one yuan);
//   - 100.98 -> 10098 (the golden deposit, dollars);
//   - 10630 -> 1063000 (the golden deposit in cents);
//   - -0.01 -> -1 (negative cent keeps its minus);
//   - -1 -> -100 (negative one yuan);
//   - -100.98 -> -10098 (negative golden);
//   - 12345678901.23 -> 1234567890123 (large amount, exact
//     through integer arithmetic, never float multiply);
//   - 90071992547409.91 -> 9007199254740990 (the safe-range
//     boundary: the literal collapses to the double
//     90071992547409.9 — double spacing is 0.015625 at this
//     magnitude — so the count is one cent below
//     Number.MAX_SAFE_INTEGER, the largest reachable
//     conversion).
// The dataquest sibling benchmarks the two directions on one row
// (4 vectors both ways per op); here they are separate rows
// because the item asks for one conversion per measured op, so
// each direction gets its own throughput number — the cost a
// caller pays for a single conversion, not for a round-trip.
// The 0.333 vector is a rounding probe, not a round-trip vector
// — `toMinorUnits(0.333)` rounds to 33 while
// `fromMinorUnits(33)` is 0.33 — so it is pinned separately
// below instead of as a (major, minor) pair (the same split the
// dataquest conversion row makes).
const MINOR_UNITS_CONVERSION_CASES: Array<{
  major: number;
  minor: number;
}> = [
  { major: 0, minor: 0 },
  { major: 0.01, minor: 1 },
  { major: 0.99, minor: 99 },
  { major: 1, minor: 100 },
  { major: 1.01, minor: 101 },
  { major: 100.98, minor: 10098 },
  { major: 10630, minor: 1063000 },
  { major: -0.01, minor: -1 },
  { major: -1, minor: -100 },
  { major: -100.98, minor: -10098 },
  { major: 12345678901.23, minor: 1234567890123 },
  { major: 90071992547409.91, minor: 9007199254740990 },
];
if (MINOR_UNITS_CONVERSION_CASES.length !== 12) {
  throw new Error(
    "benchmark fixture failed: minor-units conversion corpus size",
  );
}
function checkMinorUnitsConversion(
  major: number,
  minor: number,
  label: string,
): void {
  // Fixture-build check only: both directions, so the corpus is
  // validated once at load; the timed rows below check only
  // their own direction, one conversion per measured op.
  const converted = toMinorUnits(major);
  if (converted !== minor || Object.is(converted, -0)) {
    throw new Error(
      `benchmark self-check failed (${label}): toMinorUnits(${major}): expected ${minor}, got ${converted}`,
    );
  }
  const restored = fromMinorUnits(minor);
  if (restored !== major || Object.is(restored, -0)) {
    throw new Error(
      `benchmark self-check failed (${label}): fromMinorUnits(${minor}): expected ${major}, got ${restored}`,
    );
  }
}
for (const { major, minor } of MINOR_UNITS_CONVERSION_CASES) {
  checkMinorUnitsConversion(major, minor, "fixture build");
}
// Rounding probe (outside the timed loop): a sub-cent amount
// rounds to the nearest cent, never truncates — the same vector
// the dataquest conversion row pins — and the 33-cent amount
// restores to exactly 0.33.
if (toMinorUnits(0.333) !== 33) {
  throw new Error(
    "benchmark self-check failed: toMinorUnits(0.333) rounding",
  );
}
if (fromMinorUnits(33) !== 0.33) {
  throw new Error(
    "benchmark self-check failed: fromMinorUnits(33) round-trip",
  );
}
// Illegal-input rejection (outside the timed loop): a non-finite
// amount and an amount past the safe-integer range fail fast with
// the exact overflow error, and a fractional "minor unit" fails
// fast with the exact integer error — never a rounded amount.
let minorUnitsConversionNonFiniteError = "";
try {
  toMinorUnits(Number.NaN);
} catch (err) {
  minorUnitsConversionNonFiniteError = (err as Error).message;
}
if (
  minorUnitsConversionNonFiniteError !==
  "minor units conversion overflowed: amount must be a finite number, got NaN"
) {
  throw new Error(
    "benchmark fixture failed: toMinorUnits non-finite input error mismatch",
  );
}
let minorUnitsConversionRangeError = "";
try {
  toMinorUnits(90071992547409.92);
} catch (err) {
  minorUnitsConversionRangeError = (err as Error).message;
}
if (
  !minorUnitsConversionRangeError.includes(
    "minor units conversion overflowed",
  )
) {
  throw new Error(
    "benchmark fixture failed: toMinorUnits safe-range error mismatch",
  );
}
let minorUnitsConversionFractionalError = "";
try {
  fromMinorUnits(1.5);
} catch (err) {
  minorUnitsConversionFractionalError = (err as Error).message;
}
if (
  minorUnitsConversionFractionalError !==
  "minor units must be an integer, got 1.5"
) {
  throw new Error(
    "benchmark fixture failed: fromMinorUnits fractional input error mismatch",
  );
}

let toMinorUnitsCursor = 0;
function benchToMinorUnits(): number {
  return measure(() => {
    // One conversion per measured op, rotating through the fixed
    // 12-vector corpus so every vector is timed: the cost a
    // caller pays to turn one float dollar amount into integer
    // cents. Pure, so no fixture rebuild is needed.
    const { major, minor } =
      MINOR_UNITS_CONVERSION_CASES[toMinorUnitsCursor]!;
    toMinorUnitsCursor =
      (toMinorUnitsCursor + 1) % MINOR_UNITS_CONVERSION_CASES.length;
    const converted = toMinorUnits(major);
    if (converted !== minor || Object.is(converted, -0)) {
      throw new Error(
        `benchmark self-check failed: toMinorUnits(${major}): expected ${minor}, got ${converted}`,
      );
    }
  }, ITERATIONS);
}

let fromMinorUnitsCursor = 0;
function benchFromMinorUnits(): number {
  return measure(() => {
    // One conversion per measured op, rotating through the fixed
    // 12-vector corpus so every vector is timed: the cost a
    // caller pays to turn integer cents back into a float dollar
    // amount. Pure, so no fixture rebuild is needed.
    const { major, minor } =
      MINOR_UNITS_CONVERSION_CASES[fromMinorUnitsCursor]!;
    fromMinorUnitsCursor =
      (fromMinorUnitsCursor + 1) % MINOR_UNITS_CONVERSION_CASES.length;
    const restored = fromMinorUnits(minor);
    if (restored !== major || Object.is(restored, -0)) {
      throw new Error(
        `benchmark self-check failed: fromMinorUnits(${minor}): expected ${major}, got ${restored}`,
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settlementPosition fixture (backlog #1644): three fixed live
// escrows, one per shape the triple distinguishes, built once
// outside the timed loop by driving real escrows on the shared fixed
// clock (BASE_MS plus per-step offsets) — the same fixture builders
// the dispatch / replay rows use (runReleasedLifecycle), plus a
// funded-only escrow and a partially-released escrow. Hand-pinned
// triples, written out here from `settlementPosition`'s documented
// semantics in src/settlementReport.ts (pure delegation to the
// three history readers), never derived by calling
// settlementPosition itself:
//   - BENCH-SP-01: FUNDED, golden 10,630 funded, never settled
//     -> { funded: 10630, released: 0, locked: 10630 };
//   - BENCH-SP-02: FUNDED after one PARTIAL_RELEASE tranche of
//     4,000 -> { funded: 10630, released: 4000, locked: 6630 };
//   - BENCH-SP-03: RELEASED, golden 10,630 funded, milestone
//     submitted, verified, released -> { funded: 10630,
//     released: 0, locked: 0 } — the terminal leg is not a
//     tranche, so the triple does NOT add up after settlement.
// One bench iteration calls the reader once per escrow and pins
// all three numbers per escrow, both against the hand-pinned
// triple and against the three history-level helpers
// (depositAmountFromHistory / releasedAmountFromHistory /
// lockedBalanceFromHistory) item by item.
// ---------------------------------------------------------------------
const settlementPositionFundedEscrow = new Escrow("BENCH-SP-01");
settlementPositionFundedEscrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
const settlementPositionPartialEscrow = new Escrow("BENCH-SP-02");
settlementPositionPartialEscrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
settlementPositionPartialEscrow.dispatch(
  "PARTIAL_RELEASE",
  undefined,
  4000,
  { at: new Date(BASE_MS + 1000).toISOString() },
);
const settlementPositionReleasedEscrow =
  runReleasedLifecycle("BENCH-SP-03");

function checkSettlementPositionHelpers(
  escrow: Escrow,
  position: SettlementPosition,
  where: string,
): void {
  // Cross-check against the three history-level helpers item by
  // item: the reader is pure delegation, so every field must equal
  // its helper's reading over the same escrow's history.
  if (
    position.funded !==
      depositAmountFromHistory(escrow.history, escrow.id) ||
    position.released !==
      releasedAmountFromHistory(escrow.history, escrow.id) ||
    position.locked !==
      lockedBalanceFromHistory(escrow.history, escrow.id)
  ) {
    throw new Error(
      `benchmark self-check failed: ${where}: settlementPosition disagrees with the history readers for ${escrow.id}`,
    );
  }
}

function checkSettlementPosition(where: string): void {
  const funded = settlementPosition(settlementPositionFundedEscrow);
  const partial = settlementPosition(settlementPositionPartialEscrow);
  const released = settlementPosition(settlementPositionReleasedEscrow);
  if (
    funded.funded !== 10630 ||
    funded.released !== 0 ||
    funded.locked !== 10630 ||
    partial.funded !== 10630 ||
    partial.released !== 4000 ||
    partial.locked !== 6630 ||
    released.funded !== 10630 ||
    released.released !== 0 ||
    released.locked !== 0
  ) {
    throw new Error(
      `benchmark self-check failed: ${where}: settlementPosition triples differ from the hand-pinned expectations`,
    );
  }
  checkSettlementPositionHelpers(
    settlementPositionFundedEscrow,
    funded,
    where,
  );
  checkSettlementPositionHelpers(
    settlementPositionPartialEscrow,
    partial,
    where,
  );
  checkSettlementPositionHelpers(
    settlementPositionReleasedEscrow,
    released,
    where,
  );
}
// Pre-check outside the timed loop: the three fixtures are in their
// hand-pinned states with the expected history lengths, and the
// triples match before any number is reported.
if (
  settlementPositionFundedEscrow.state !== "FUNDED" ||
  settlementPositionFundedEscrow.history.length !== 1 ||
  settlementPositionPartialEscrow.state !== "FUNDED" ||
  settlementPositionPartialEscrow.history.length !== 2 ||
  settlementPositionReleasedEscrow.state !== "RELEASED" ||
  settlementPositionReleasedEscrow.history.length !== 4
) {
  throw new Error(
    "benchmark fixture failed: settlementPosition fixture states differ from the hand-pinned expectations",
  );
}
checkSettlementPosition("settlementPosition fixture");

function benchSettlementPosition(): number {
  return measure(() => {
    // Per-iteration self-check: all three triples pinned to their
    // hand-written expectations, and each field cross-checked
    // against its history-level helper (see the
    // settlementPosition fixture above).
    checkSettlementPosition("settlementPosition");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// settlementReportsToNdjson / settlementReportsFromNdjson fixture
// (backlog #1662): the batch settlement-report NDJSON transport,
// measured on two rows of its own — one whole-batch export and one
// whole-batch import per timed pass. The batch is the mixed shape
// the NDJSON tests round-trip, trimmed to five results:
//   - BENCH-SRND-01: RELEASED on the golden 10,630 -> "released";
//   - BENCH-SRND-02: REFUNDED on the golden 10,630 -> "refunded";
//   - BENCH-SRND-03: FUNDED with a 1,000 partial release at
//     500 bps -> "partially-released", remaining 10,630 - 1,000 =
//     9,630;
//   - BENCH-SRND-04: EXPIRED after funding -> "expired";
//   - BENCH-SRND-05: still FUNDED, never settled -> the per-entry
//     error, carried verbatim.
// Every successful report is balanced on the golden deposit.
// Expectations are hand-written from those lifecycles, never
// derived by calling the NDJSON pair itself; the export text is
// pinned once at module load, and export -> import -> export is
// pinned byte-stable outside the timed loops.
// ---------------------------------------------------------------------
const settlementReportsNdjsonPartial = new Escrow("BENCH-SRND-03");
settlementReportsNdjsonPartial.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
const settlementReportsNdjsonExpired = new Escrow("BENCH-SRND-04");
settlementReportsNdjsonExpired.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
settlementReportsNdjsonExpired.dispatch("EXPIRE", undefined, undefined, {
  at: new Date(BASE_MS + 1000).toISOString(),
});
const settlementReportsNdjsonOpen = new Escrow("BENCH-SRND-05");
settlementReportsNdjsonOpen.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
const settlementReportsNdjsonBatch = buildSettlementReports([
  settlementInputsFor(runReleasedLifecycle("BENCH-SRND-01")),
  settlementInputsFor(runRefundedLifecycle("BENCH-SRND-02")),
  {
    ...settlementInputsFor(settlementReportsNdjsonPartial),
    partialRelease: { released: 1000, proFeeBps: 500 },
  },
  settlementInputsFor(settlementReportsNdjsonExpired),
  settlementInputsFor(settlementReportsNdjsonOpen),
]);
const SETTLEMENT_REPORTS_NDJSON_EXPECTED: Array<{
  escrowId: string;
  outcome?: string;
  remaining?: number;
}> = [
  { escrowId: "BENCH-SRND-01", outcome: "released" },
  { escrowId: "BENCH-SRND-02", outcome: "refunded" },
  { escrowId: "BENCH-SRND-03", outcome: "partially-released", remaining: 9630 },
  { escrowId: "BENCH-SRND-04", outcome: "expired" },
  { escrowId: "BENCH-SRND-05" },
];
const SETTLEMENT_REPORTS_NDJSON_ERROR =
  "cannot build settlement report for BENCH-SRND-05: escrow is in FUNDED, no settlement has happened yet";
function checkSettlementReportsNdjsonBatch(
  results: ReturnType<typeof buildSettlementReports>,
  where: string,
): void {
  if (results.length !== SETTLEMENT_REPORTS_NDJSON_EXPECTED.length) {
    throw new Error(
      `benchmark self-check failed (${where}): settlementReports NDJSON batch size`,
    );
  }
  for (let i = 0; i < results.length; i++) {
    const result = results[i]!;
    const expected = SETTLEMENT_REPORTS_NDJSON_EXPECTED[i]!;
    if (result.escrowId !== expected.escrowId) {
      throw new Error(
        `benchmark self-check failed (${where}): settlementReports NDJSON order at ${i}`,
      );
    }
    if (expected.outcome === undefined) {
      if (
        result.report !== undefined ||
        result.error !== SETTLEMENT_REPORTS_NDJSON_ERROR
      ) {
        throw new Error(
          `benchmark self-check failed (${where}): settlementReports NDJSON error entry`,
        );
      }
    } else if (
      result.error !== undefined ||
      result.report?.outcome !== expected.outcome ||
      result.report?.deposit.deposit !== DEPOSIT_AMOUNT ||
      result.report?.balanced !== true ||
      result.report?.remaining !== expected.remaining
    ) {
      throw new Error(
        `benchmark self-check failed (${where}): settlementReports NDJSON report ${expected.escrowId}`,
      );
    }
  }
}
checkSettlementReportsNdjsonBatch(
  settlementReportsNdjsonBatch,
  "settlementReports NDJSON fixture",
);
const settlementReportsNdjsonFixture = settlementReportsToNdjson(
  settlementReportsNdjsonBatch,
);
if (
  settlementReportsNdjsonFixture.split("\n").length !== 6 ||
  !settlementReportsNdjsonFixture.endsWith("\n")
) {
  throw new Error(
    "benchmark fixture failed: settlementReports NDJSON line shape",
  );
}
checkSettlementReportsNdjsonBatch(
  settlementReportsFromNdjson(settlementReportsNdjsonFixture),
  "settlementReports NDJSON import fixture",
);
if (
  settlementReportsToNdjson(
    settlementReportsFromNdjson(settlementReportsNdjsonFixture),
  ) !== settlementReportsNdjsonFixture
) {
  throw new Error(
    "benchmark fixture failed: settlementReports NDJSON export/import/export not byte-stable",
  );
}

function benchSettlementReportsToNdjson(): number {
  return measure(() => {
    if (
      settlementReportsToNdjson(settlementReportsNdjsonBatch) !==
      settlementReportsNdjsonFixture
    ) {
      throw new Error(
        "benchmark self-check failed: settlementReportsToNdjson",
      );
    }
  }, ITERATIONS);
}

function benchSettlementReportsFromNdjson(): number {
  return measure(() => {
    checkSettlementReportsNdjsonBatch(
      settlementReportsFromNdjson(settlementReportsNdjsonFixture),
      "settlementReportsFromNdjson",
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// totalDeposited / totalLocked fixture (backlog #1668): the batch
// totals, measured on two rows of their own over one fixed mixed
// batch of five escrows, each funded escrow on the golden 10,630:
//   - BENCH-BT-01: FUNDED, never settled;
//   - BENCH-BT-02: FUNDED after one PARTIAL_RELEASE tranche of
//     4,000 (still locked 10,630 - 4,000 = 6,630);
//   - BENCH-BT-03: RELEASED (terminal: deposited counts, locked 0);
//   - BENCH-BT-04: REFUNDED (terminal: deposited counts, locked 0);
//   - BENCH-BT-05: never funded (contributes 0 to both, not an
//     error).
// Hand-computed expectations, written out from the documented
// semantics in src/settlementReport.ts, never derived by calling
// either total itself:
//   totalDeposited = 4 x 10,630 = 42,520 (terminal included);
//   totalLocked    = 10,630 + 6,630 = 17,260 (terminal excluded).
// ---------------------------------------------------------------------
const batchTotalsFundedEscrow = new Escrow("BENCH-BT-01");
batchTotalsFundedEscrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
const batchTotalsPartialEscrow = new Escrow("BENCH-BT-02");
batchTotalsPartialEscrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
  at: new Date(BASE_MS).toISOString(),
});
batchTotalsPartialEscrow.dispatch("PARTIAL_RELEASE", undefined, 4000, {
  at: new Date(BASE_MS + 1000).toISOString(),
});
const batchTotalsBatch: Escrow[] = [
  batchTotalsFundedEscrow,
  batchTotalsPartialEscrow,
  runReleasedLifecycle("BENCH-BT-03"),
  runRefundedLifecycle("BENCH-BT-04"),
  new Escrow("BENCH-BT-05"),
];
function checkBatchTotals(where: string): void {
  if (
    totalDeposited(batchTotalsBatch) !== 42520 ||
    totalLocked(batchTotalsBatch) !== 17260
  ) {
    throw new Error(
      `benchmark self-check failed: ${where}: batch totals differ from the hand-pinned expectations`,
    );
  }
}
// Pre-checks outside the timed loops: fixture states, the pinned
// totals, the empty batch, and the duplicate-id guard.
if (
  batchTotalsBatch.map((escrow) => escrow.state).join(",") !==
  "FUNDED,FUNDED,RELEASED,REFUNDED,CREATED"
) {
  throw new Error(
    "benchmark fixture failed: batch-totals fixture states differ from the hand-pinned expectations",
  );
}
checkBatchTotals("batch totals fixture");
if (totalDeposited([]) !== 0 || totalLocked([]) !== 0) {
  throw new Error(
    "benchmark fixture failed: empty batch does not total 0",
  );
}
for (const total of [totalDeposited, totalLocked]) {
  let duplicateThrew = false;
  try {
    total([batchTotalsFundedEscrow, batchTotalsFundedEscrow]);
  } catch {
    duplicateThrew = true;
  }
  if (!duplicateThrew) {
    throw new Error(
      "benchmark fixture failed: duplicated escrow id was not rejected",
    );
  }
}
checkBatchTotals("batch totals fixture after controls");

function benchTotalDeposited(): number {
  return measure(() => {
    if (totalDeposited(batchTotalsBatch) !== 42520) {
      throw new Error(
        "benchmark self-check failed: totalDeposited differs from the hand-pinned expectation",
      );
    }
  }, ITERATIONS);
}

function benchTotalLocked(): number {
  return measure(() => {
    if (totalLocked(batchTotalsBatch) !== 17260) {
      throw new Error(
        "benchmark self-check failed: totalLocked differs from the hand-pinned expectation",
      );
    }
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Escrow-id / idempotency-key length-cap guard fixture (backlog
// #1704): the two 256-character caller-identifier caps as cost
// paths, each measured with a legal value sitting exactly on the
// cap. Boundary sizes are hand-pinned literals (256 accepted, 257
// rejected) rather than derived from the exported constants, and
// the constants themselves are pinned to 256 below, so a drift in
// either cap fails the bench instead of silently moving the
// fixture. Hand-written expectations, cross-checked against
// src/stateMachine.ts (the constructor id check and the dispatch
// idempotencyKey check, both up front, neither truncating):
//   - a 256-character escrow id constructs, is recorded verbatim,
//     and leaves the escrow CREATED with an empty history;
//   - FUND of the golden 10,630 at the base instant with a
//     256-character idempotencyKey lands FUNDED with exactly one
//     history entry (seq 1, FUND, CREATED -> FUNDED, amount
//     10,630, at the base instant) and the key recorded verbatim
//     in the snapshot's `idempotencyKeys`;
//   - a 257-character id throws the exact constructor error, and
//     a 257-character key throws the exact dispatch error leaving
//     the escrow CREATED with an empty history and nothing
//     consumed, so the at-cap key then succeeds on the same
//     escrow.
// Both escrows are rebuilt on every iteration (construction /
// dispatch mutate or consume), so the rebuild cost is inside the
// timed region. Fixed timestamps, no network, no randomness, no
// wall clock.
// ---------------------------------------------------------------------
const ESCROW_ID_AT_CAP = "e".repeat(256);
const ESCROW_ID_OVER_CAP = "e".repeat(257);
const IDEMPOTENCY_KEY_AT_CAP = "k".repeat(256);
const IDEMPOTENCY_KEY_OVER_CAP = "k".repeat(257);
const ESCROW_ID_OVER_CAP_ERROR =
  "invalid escrow: id must be at most 256 characters, got 257";
const IDEMPOTENCY_KEY_OVER_CAP_ERROR =
  "invalid dispatch options: idempotencyKey must be at most 256 characters, got 257";

// Outside the timed loops: the exported caps are the hand-pinned
// 256 the fixtures above sit on.
if (MAX_ESCROW_ID_LENGTH !== 256 || MAX_IDEMPOTENCY_KEY_LENGTH !== 256) {
  throw new Error(
    "benchmark fixture failed: MAX_ESCROW_ID_LENGTH / MAX_IDEMPOTENCY_KEY_LENGTH differ from the hand-pinned 256",
  );
}

function checkEscrowIdAtCap(escrow: Escrow, where: string): void {
  if (
    escrow.id !== ESCROW_ID_AT_CAP ||
    escrow.id.length !== 256 ||
    escrow.state !== "CREATED" ||
    escrow.history.length !== 0
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function checkIdempotencyKeyAtCap(
  escrow: Escrow,
  fundedState: EscrowState,
  where: string,
): void {
  const entry = escrow.history[0]!;
  const recordedKeys = escrow.toJSON().idempotencyKeys;
  if (
    fundedState !== "FUNDED" ||
    escrow.state !== "FUNDED" ||
    escrow.history.length !== 1 ||
    entry.seq !== 1 ||
    entry.event !== "FUND" ||
    entry.from !== "CREATED" ||
    entry.to !== "FUNDED" ||
    entry.amount !== DEPOSIT_AMOUNT ||
    entry.at !== new Date(BASE_MS).toISOString() ||
    recordedKeys === undefined ||
    recordedKeys.length !== 1 ||
    recordedKeys[0] !== IDEMPOTENCY_KEY_AT_CAP ||
    recordedKeys[0]!.length !== 256
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function runIdempotencyKeyAtCap(): { escrow: Escrow; fundedState: EscrowState } {
  const escrow = new Escrow("BENCH-IDEMPOTENCY-KEY-CAP");
  const fundedState = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    idempotencyKey: IDEMPOTENCY_KEY_AT_CAP,
    at: new Date(BASE_MS).toISOString(),
  });
  return { escrow, fundedState };
}

// Pre-checks outside timing: the timed shapes themselves are
// correct.
checkEscrowIdAtCap(new Escrow(ESCROW_ID_AT_CAP), "escrow id cap fixture");
{
  const run = runIdempotencyKeyAtCap();
  checkIdempotencyKeyAtCap(
    run.escrow,
    run.fundedState,
    "idempotencyKey cap fixture",
  );
}

// Outside the timed loops: one character over either cap is
// rejected with the exact named error, never truncated.
{
  let idError = "";
  try {
    new Escrow(ESCROW_ID_OVER_CAP);
  } catch (err) {
    idError = err instanceof Error ? err.message : String(err);
  }
  if (idError !== ESCROW_ID_OVER_CAP_ERROR) {
    throw new Error(
      "benchmark fixture failed: over-cap escrow id rejection mismatch",
    );
  }
}
{
  const escrow = new Escrow("BENCH-IDEMPOTENCY-KEY-OVER-CAP");
  let keyError = "";
  try {
    escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
      idempotencyKey: IDEMPOTENCY_KEY_OVER_CAP,
      at: new Date(BASE_MS).toISOString(),
    });
  } catch (err) {
    keyError = err instanceof Error ? err.message : String(err);
  }
  if (
    keyError !== IDEMPOTENCY_KEY_OVER_CAP_ERROR ||
    escrow.state !== "CREATED" ||
    escrow.history.length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: over-cap idempotencyKey rejection mismatch",
    );
  }
  // The rejected key consumed nothing: the at-cap key succeeds on
  // the same escrow and is recorded verbatim.
  const fundedState = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    idempotencyKey: IDEMPOTENCY_KEY_AT_CAP,
    at: new Date(BASE_MS).toISOString(),
  });
  checkIdempotencyKeyAtCap(
    escrow,
    fundedState,
    "idempotencyKey cap after over-cap rejection",
  );
}

function benchEscrowIdLengthCap(): number {
  return measure(() => {
    checkEscrowIdAtCap(new Escrow(ESCROW_ID_AT_CAP), "escrow id cap");
  }, ITERATIONS);
}

function benchIdempotencyKeyLengthCap(): number {
  return measure(() => {
    const run = runIdempotencyKeyAtCap();
    checkIdempotencyKeyAtCap(
      run.escrow,
      run.fundedState,
      "idempotencyKey cap",
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Note / eventId length-cap guard fixture (backlog #1707): the
// 32,768-character dispatch-note cap and the 256-character webhook
// eventId cap as cost paths, each measured with a legal value
// sitting exactly on the cap. Boundary sizes are hand-pinned
// literals (32,768 / 256 accepted, 32,769 / 257 rejected) rather
// than derived from the exported constants, and the constants
// themselves are pinned below, so a drift in either cap fails the
// bench instead of silently moving the fixture. Hand-written
// expectations, cross-checked against src/stateMachine.ts (the
// dispatch note check, up front, never truncating) and
// src/webhooks.ts (the buildPayload eventId check, before
// signing):
//   - FUND of the golden 10,630 at the base instant with a
//     32,768-character note lands FUNDED with exactly one history
//     entry (seq 1, FUND, CREATED -> FUNDED, amount 10,630, at
//     the base instant) carrying the note verbatim and the
//     pinned entry hash — the note is hashed into the audit
//     chain, so the at-cap hashing cost is inside the timed
//     region;
//   - buildSettlementWebhook for the fixed report (BENCH-001)
//     with a 256-character eventId pins the payload's event,
//     eventId, escrowId, outcome, deposit, and timestamp plus
//     the deterministic HMAC signature (the same fixed report,
//     secret, and instant as the plain build row);
//   - a 32,769-character note throws the exact dispatch error
//     leaving the escrow CREATED with an empty history, so the
//     at-cap note then succeeds on the same escrow; a
//     257-character eventId throws the exact build error, and
//     the at-cap signature verifies under the legacy verifier.
// The note escrow is rebuilt on every iteration (dispatch
// mutates), so the rebuild cost is inside the timed region.
// Fixed timestamps, no network, no randomness, no wall clock.
// ---------------------------------------------------------------------
const NOTE_AT_CAP = "n".repeat(32768);
const NOTE_OVER_CAP = "n".repeat(32769);
const EVENT_ID_AT_CAP = "e".repeat(256);
const EVENT_ID_OVER_CAP = "e".repeat(257);
const NOTE_OVER_CAP_ERROR =
  "invalid dispatch: note must be at most 32768 characters, got 32769";
const EVENT_ID_OVER_CAP_ERROR =
  "cannot build settlement webhook: 'eventId' must be at most 256 characters, got 257 for BENCH-001";

// Outside the timed loops: the exported caps are the hand-pinned
// 32,768 / 256 the fixtures above sit on.
if (MAX_NOTE_LENGTH !== 32768 || MAX_EVENT_ID_LENGTH !== 256) {
  throw new Error(
    "benchmark fixture failed: MAX_NOTE_LENGTH / MAX_EVENT_ID_LENGTH differ from the hand-pinned 32768 / 256",
  );
}

function runNoteAtCap(): { escrow: Escrow; fundedState: EscrowState } {
  const escrow = new Escrow("BENCH-NOTE-CAP");
  const fundedState = escrow.dispatch("FUND", NOTE_AT_CAP, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  return { escrow, fundedState };
}

// The at-cap FUND entry's hash, pinned from one deterministic
// run: every timed iteration must reproduce it exactly, which
// proves the 32,768-character note landed verbatim in the
// hash-chain input, not merely in a side field.
const NOTE_AT_CAP_HASH = runNoteAtCap().escrow.history[0]!.hash;

function checkNoteAtCap(
  escrow: Escrow,
  fundedState: EscrowState,
  where: string,
): void {
  const entry = escrow.history[0]!;
  if (
    fundedState !== "FUNDED" ||
    escrow.state !== "FUNDED" ||
    escrow.history.length !== 1 ||
    entry.seq !== 1 ||
    entry.event !== "FUND" ||
    entry.from !== "CREATED" ||
    entry.to !== "FUNDED" ||
    entry.amount !== DEPOSIT_AMOUNT ||
    entry.at !== new Date(BASE_MS).toISOString() ||
    entry.note !== NOTE_AT_CAP ||
    entry.note?.length !== 32768 ||
    entry.hash !== NOTE_AT_CAP_HASH
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function runEventIdAtCap(): ReturnType<typeof buildSettlementWebhook> {
  return buildSettlementWebhook(report, {
    secret: WEBHOOK_SECRET,
    now: WEBHOOK_NOW,
    eventId: EVENT_ID_AT_CAP,
  });
}

// The at-cap build's HMAC signature, pinned from one
// deterministic build (fixed report, secret, instant, eventId):
// every timed iteration must reproduce it exactly.
const EVENT_ID_AT_CAP_SIGNATURE = runEventIdAtCap().signature;

function checkEventIdAtCap(
  built: ReturnType<typeof buildSettlementWebhook>,
  where: string,
): void {
  if (
    built.payload.event !== "escrow.settled" ||
    built.payload.eventId !== EVENT_ID_AT_CAP ||
    built.payload.eventId.length !== 256 ||
    built.payload.escrowId !== "BENCH-001" ||
    built.payload.outcome !== "released" ||
    built.payload.deposit !== DEPOSIT_AMOUNT ||
    built.payload.at !== WEBHOOK_NOW.toISOString() ||
    built.signature !== EVENT_ID_AT_CAP_SIGNATURE
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Pre-checks outside timing: the timed shapes themselves are
// correct, and the pinned at-cap signature genuinely verifies
// (not merely stable across builds).
{
  const run = runNoteAtCap();
  checkNoteAtCap(run.escrow, run.fundedState, "note cap fixture");
}
{
  const built = runEventIdAtCap();
  checkEventIdAtCap(built, "eventId cap fixture");
  if (
    !verifySettlementWebhook(
      JSON.stringify(built.payload),
      built.signature,
      WEBHOOK_SECRET,
    )
  ) {
    throw new Error(
      "benchmark fixture failed: at-cap eventId webhook does not verify",
    );
  }
}

// Outside the timed loops: one character over either cap is
// rejected with the exact named error, never truncated.
{
  const escrow = new Escrow("BENCH-NOTE-OVER-CAP");
  let noteError = "";
  try {
    escrow.dispatch("FUND", NOTE_OVER_CAP, DEPOSIT_AMOUNT, {
      at: new Date(BASE_MS).toISOString(),
    });
  } catch (err) {
    noteError = err instanceof Error ? err.message : String(err);
  }
  if (
    noteError !== NOTE_OVER_CAP_ERROR ||
    escrow.state !== "CREATED" ||
    escrow.history.length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: over-cap note rejection mismatch",
    );
  }
  // The rejected note left no trace: the at-cap note succeeds on
  // the same escrow and is recorded verbatim.
  const fundedState = escrow.dispatch("FUND", NOTE_AT_CAP, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  checkNoteAtCap(escrow, fundedState, "note cap after over-cap rejection");
}
{
  let eventIdError = "";
  try {
    buildSettlementWebhook(report, {
      secret: WEBHOOK_SECRET,
      now: WEBHOOK_NOW,
      eventId: EVENT_ID_OVER_CAP,
    });
  } catch (err) {
    eventIdError = err instanceof Error ? err.message : String(err);
  }
  if (eventIdError !== EVENT_ID_OVER_CAP_ERROR) {
    throw new Error(
      "benchmark fixture failed: over-cap eventId rejection mismatch",
    );
  }
  checkEventIdAtCap(runEventIdAtCap(), "eventId cap after over-cap rejection");
}

function benchNoteLengthCap(): number {
  return measure(() => {
    const run = runNoteAtCap();
    checkNoteAtCap(run.escrow, run.fundedState, "note cap");
  }, ITERATIONS);
}

function benchEventIdLengthCap(): number {
  return measure(() => {
    checkEventIdAtCap(runEventIdAtCap(), "eventId cap");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Evidence / actor length-cap guard fixture (backlog #1710): the
// 32,768-character VERIFY_PASS evidence cap and the 256-character
// dispatch-actor cap as cost paths, each measured with a legal
// value sitting exactly on the cap. These are the last two
// `MAX_*` input caps without a throughput row (#1704 covered the
// escrow-id and idempotency-key caps, #1707 the note and
// eventId caps). Boundary sizes are hand-pinned literals
// (32,768 / 256 accepted, 32,769 / 257 rejected) rather than
// derived from the exported constants, and the constants
// themselves are pinned below, so a drift in either cap fails
// the bench instead of silently moving the fixture. Hand-written
// expectations, cross-checked against src/stateMachine.ts (the
// dispatch evidence check, before the requireVerifyEvidence
// gate, never truncating; the dispatch actor check, up front
// before the idempotency dedup and the RBAC check, never
// truncating):
//   - VERIFY_PASS at BASE + 2s with a 32,768-character evidence
//     reference on a submitted escrow (FUND of the golden
//     10,630 at the base instant, SUBMIT_MILESTONE at BASE + 1s)
//     lands VERIFIED with exactly three history entries, the
//     VERIFY_PASS entry (seq 3, MILESTONE_SUBMITTED -> VERIFIED)
//     carrying the evidence verbatim and the pinned entry hash
//     — the evidence is hashed into the audit chain, so the
//     at-cap hashing cost is inside the timed region;
//   - FUND of the golden 10,630 at the base instant with a
//     256-character actor lands FUNDED with exactly one history
//     entry (seq 1, FUND, CREATED -> FUNDED, amount 10,630, at
//     the base instant) carrying the actor verbatim and the
//     pinned entry hash;
//   - a 32,769-character evidence throws the exact dispatch
//     error leaving the submitted escrow's state and history
//     byte-identical, so the at-cap evidence then passes on
//     the same escrow; a 257-character actor throws the exact
//     dispatch error leaving the escrow CREATED with an empty
//     history, so the at-cap actor then succeeds on the same
//     escrow.
// Both escrows are rebuilt on every iteration (dispatch
// mutates), so the rebuild cost is inside the timed region.
// Fixed timestamps, no network, no randomness, no wall clock.
// ---------------------------------------------------------------------
const EVIDENCE_AT_CAP = "e".repeat(32768);
const EVIDENCE_OVER_CAP = "e".repeat(32769);
const ACTOR_AT_CAP = "a".repeat(256);
const ACTOR_OVER_CAP = "a".repeat(257);
const EVIDENCE_OVER_CAP_ERROR =
  "invalid dispatch: evidence must be at most 32768 characters, got 32769";
const ACTOR_OVER_CAP_ERROR =
  "invalid dispatch options: actor must be at most 256 characters, got 257";

// Outside the timed loops: the exported caps are the hand-pinned
// 32,768 / 256 the fixtures above sit on.
if (MAX_EVIDENCE_LENGTH !== 32768 || MAX_ACTOR_LENGTH !== 256) {
  throw new Error(
    "benchmark fixture failed: MAX_EVIDENCE_LENGTH / MAX_ACTOR_LENGTH differ from the hand-pinned 32768 / 256",
  );
}

function buildSubmittedEscrowForEvidenceCap(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  return escrow;
}

function runEvidenceAtCap(): { escrow: Escrow; verifiedState: EscrowState } {
  const escrow = buildSubmittedEscrowForEvidenceCap("BENCH-EVIDENCE-CAP");
  const verifiedState = escrow.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
    evidence: EVIDENCE_AT_CAP,
  });
  return { escrow, verifiedState };
}

// The at-cap VERIFY_PASS entry's hash, pinned from one
// deterministic run: every timed iteration must reproduce it
// exactly, which proves the 32,768-character evidence landed
// verbatim in the hash-chain input, not merely in a side field.
const EVIDENCE_AT_CAP_HASH = runEvidenceAtCap().escrow.history[2]!.hash;

function checkEvidenceAtCap(
  escrow: Escrow,
  verifiedState: EscrowState,
  where: string,
): void {
  const entry = escrow.history[2]!;
  if (
    verifiedState !== "VERIFIED" ||
    escrow.state !== "VERIFIED" ||
    escrow.history.length !== 3 ||
    entry.seq !== 3 ||
    entry.event !== "VERIFY_PASS" ||
    entry.from !== "MILESTONE_SUBMITTED" ||
    entry.to !== "VERIFIED" ||
    entry.at !== new Date(BASE_MS + 2000).toISOString() ||
    entry.evidence !== EVIDENCE_AT_CAP ||
    entry.evidence?.length !== 32768 ||
    entry.hash !== EVIDENCE_AT_CAP_HASH
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function runActorAtCap(): { escrow: Escrow; fundedState: EscrowState } {
  const escrow = new Escrow("BENCH-ACTOR-CAP");
  const fundedState = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    actor: ACTOR_AT_CAP,
    at: new Date(BASE_MS).toISOString(),
  });
  return { escrow, fundedState };
}

// The at-cap FUND entry's hash, pinned from one deterministic
// run: every timed iteration must reproduce it exactly, which
// proves the 256-character actor landed verbatim in the
// hash-chain input, not merely in a side field.
const ACTOR_AT_CAP_HASH = runActorAtCap().escrow.history[0]!.hash;

function checkActorAtCap(
  escrow: Escrow,
  fundedState: EscrowState,
  where: string,
): void {
  const entry = escrow.history[0]!;
  if (
    fundedState !== "FUNDED" ||
    escrow.state !== "FUNDED" ||
    escrow.history.length !== 1 ||
    entry.seq !== 1 ||
    entry.event !== "FUND" ||
    entry.from !== "CREATED" ||
    entry.to !== "FUNDED" ||
    entry.amount !== DEPOSIT_AMOUNT ||
    entry.at !== new Date(BASE_MS).toISOString() ||
    entry.actor !== ACTOR_AT_CAP ||
    entry.actor?.length !== 256 ||
    entry.hash !== ACTOR_AT_CAP_HASH
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Pre-checks outside timing: the timed shapes themselves are
// correct.
{
  const run = runEvidenceAtCap();
  checkEvidenceAtCap(run.escrow, run.verifiedState, "evidence cap fixture");
}
{
  const run = runActorAtCap();
  checkActorAtCap(run.escrow, run.fundedState, "actor cap fixture");
}

// Outside the timed loops: one character over either cap is
// rejected with the exact named error, never truncated.
{
  const escrow = buildSubmittedEscrowForEvidenceCap("BENCH-EVIDENCE-OVER-CAP");
  const historyBefore = historyToNdjson(escrow.history);
  let evidenceError = "";
  try {
    escrow.dispatch("VERIFY_PASS", undefined, undefined, {
      at: new Date(BASE_MS + 2000).toISOString(),
      evidence: EVIDENCE_OVER_CAP,
    });
  } catch (err) {
    evidenceError = err instanceof Error ? err.message : String(err);
  }
  if (
    evidenceError !== EVIDENCE_OVER_CAP_ERROR ||
    escrow.state !== "MILESTONE_SUBMITTED" ||
    escrow.history.length !== 2 ||
    historyToNdjson(escrow.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: over-cap evidence rejection mismatch",
    );
  }
  // The rejected evidence left no trace: the at-cap evidence
  // passes on the same escrow and is recorded verbatim.
  const verifiedState = escrow.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
    evidence: EVIDENCE_AT_CAP,
  });
  checkEvidenceAtCap(
    escrow,
    verifiedState,
    "evidence cap after over-cap rejection",
  );
}
{
  const escrow = new Escrow("BENCH-ACTOR-OVER-CAP");
  let actorError = "";
  try {
    escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
      actor: ACTOR_OVER_CAP,
      at: new Date(BASE_MS).toISOString(),
    });
  } catch (err) {
    actorError = err instanceof Error ? err.message : String(err);
  }
  if (
    actorError !== ACTOR_OVER_CAP_ERROR ||
    escrow.state !== "CREATED" ||
    escrow.history.length !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: over-cap actor rejection mismatch",
    );
  }
  // The rejected actor left no trace: the at-cap actor succeeds
  // on the same escrow and is recorded verbatim.
  const fundedState = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    actor: ACTOR_AT_CAP,
    at: new Date(BASE_MS).toISOString(),
  });
  checkActorAtCap(escrow, fundedState, "actor cap after over-cap rejection");
}

function benchEvidenceLengthCap(): number {
  return measure(() => {
    const run = runEvidenceAtCap();
    checkEvidenceAtCap(run.escrow, run.verifiedState, "evidence cap");
  }, ITERATIONS);
}

function benchActorLengthCap(): number {
  return measure(() => {
    const run = runActorAtCap();
    checkActorAtCap(run.escrow, run.fundedState, "actor cap");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Settlement-ref length-cap parse fixture (backlog #1716): the
// shared 256-character settlementRef/refundRef cap as a history-
// parsing cost path, measured with a legal ref sitting exactly on
// the cap. This is the one `MAX_*` cap the #1710 rows' closing
// claim missed: its guard does not sit only in dispatch — the
// history parser applies the same bar to untrusted logs
// (src/stateMachine.ts, the settlementRef/refundRef checks in the
// snapshot/history parse, settlementRef only on RELEASE and
// ARBITRATE_SPLIT entries, refundRef only on ARBITRATE_REFUND
// entries, both capped at MAX_SETTLEMENT_REF_LENGTH), and the
// idempotency-fingerprint record applies it too. Boundary sizes
// are hand-pinned literals (256 accepted, 257 rejected) rather
// than derived from the exported constant, and the constant
// itself is pinned below, so a drift in the cap fails the bench
// instead of silently moving the fixture. Hand-written
// expectations, cross-checked against src/stateMachine.ts and
// test/settlementRef.test.ts / test/refundRef.test.ts (a
// 256-character ref passes, cap inclusive, on both sides):
//   - the fixed 4-entry RELEASED history (FUND of the golden
//     10,630 at the base instant, SUBMIT_MILESTONE at BASE + 1s,
//     VERIFY_PASS at BASE + 2s, RELEASE at BASE + 3s carrying a
//     256-character settlementRef) parses from its serialized
//     JSON text to the same 4 entries verbatim — canonical
//     NDJSON form identical, the RELEASE entry (seq 4,
//     VERIFIED -> RELEASED) carrying the at-cap ref and its
//     pinned entry hash, the ref hashed into the audit chain
//     so the chain re-verification over it is inside the timed
//     region;
//   - a detached copy whose RELEASE entry carries a
//     257-character settlementRef is rejected with the exact
//     parse error naming history[3] — the length check runs in
//     the structural parse, before chain re-verification, so
//     the cap error is what surfaces, never a hash-chain error;
//   - the fixed 3-entry REFUNDED history (FUND at the base
//     instant, DISPUTE at BASE + 1s, ARBITRATE_REFUND at
//     BASE + 2s carrying a 256-character refundRef) parses
//     accepted with the refundRef verbatim, and its detached
//     257-character twin is rejected with the exact parse
//     error naming history[2] — the same shared cap.
// Fixed timestamps, no network, no randomness, no wall clock.
// ---------------------------------------------------------------------
const SETTLEMENT_REF_AT_CAP = "s".repeat(256);
const SETTLEMENT_REF_OVER_CAP = "s".repeat(257);
const REFUND_REF_AT_CAP = "r".repeat(256);
const REFUND_REF_OVER_CAP = "r".repeat(257);
const SETTLEMENT_REF_OVER_CAP_ERROR =
  "invalid snapshot: history[3]: settlementRef must be at most 256 characters, got 257";
const REFUND_REF_OVER_CAP_ERROR =
  "invalid snapshot: history[2]: refundRef must be at most 256 characters, got 257";

// Outside the timed loop: the exported cap is the hand-pinned
// 256 the fixtures below sit on.
if (MAX_SETTLEMENT_REF_LENGTH !== 256) {
  throw new Error(
    "benchmark fixture failed: MAX_SETTLEMENT_REF_LENGTH differs from the hand-pinned 256",
  );
}

function buildSettlementRefCapHistory(): EscrowHistoryEntry[] {
  const escrow = new Escrow("BENCH-SETTLEMENT-REF-CAP");
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
  });
  escrow.dispatch("RELEASE", undefined, undefined, {
    at: new Date(BASE_MS + 3000).toISOString(),
    settlementRef: SETTLEMENT_REF_AT_CAP,
  });
  return [...escrow.history];
}

const settlementRefCapHistory = buildSettlementRefCapHistory();
const SETTLEMENT_REF_CAP_HISTORY_TEXT = JSON.stringify(
  settlementRefCapHistory,
);
// The at-cap RELEASE entry's hash, pinned from the one
// deterministic fixture build: every timed iteration must
// reproduce it exactly, which proves the 256-character ref
// landed verbatim in the hash-chain input, not merely in a
// side field.
const SETTLEMENT_REF_AT_CAP_HASH = settlementRefCapHistory[3]!.hash;

function checkSettlementRefCapParsed(
  parsed: EscrowHistoryEntry[],
  where: string,
): void {
  const last = parsed[3]!;
  if (
    parsed.length !== 4 ||
    historyToNdjson(parsed) !== historyToNdjson(settlementRefCapHistory) ||
    parsed[0]!.event !== "FUND" ||
    parsed[0]!.amount !== DEPOSIT_AMOUNT ||
    parsed[1]!.event !== "SUBMIT_MILESTONE" ||
    parsed[2]!.event !== "VERIFY_PASS" ||
    last.seq !== 4 ||
    last.event !== "RELEASE" ||
    last.from !== "VERIFIED" ||
    last.to !== "RELEASED" ||
    last.at !== new Date(BASE_MS + 3000).toISOString() ||
    last.settlementRef !== SETTLEMENT_REF_AT_CAP ||
    last.settlementRef?.length !== 256 ||
    last.hash !== SETTLEMENT_REF_AT_CAP_HASH
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function buildRefundRefCapHistory(): EscrowHistoryEntry[] {
  const escrow = new Escrow("BENCH-REFUND-REF-CAP");
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("DISPUTE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  escrow.dispatch("ARBITRATE_REFUND", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
    refundRef: REFUND_REF_AT_CAP,
  });
  return [...escrow.history];
}

const refundRefCapHistory = buildRefundRefCapHistory();
const REFUND_REF_CAP_HISTORY_TEXT = JSON.stringify(refundRefCapHistory);

// Pre-checks outside timing: the at-cap settlementRef history
// parses to exactly the hand-written expectations, and the
// at-cap refundRef history parses accepted with the ref
// verbatim (the shared cap is inclusive on both sides).
checkSettlementRefCapParsed(
  parseEscrowHistory(JSON.parse(SETTLEMENT_REF_CAP_HISTORY_TEXT) as unknown),
  "settlement ref cap fixture",
);
{
  const parsed = parseEscrowHistory(
    JSON.parse(REFUND_REF_CAP_HISTORY_TEXT) as unknown,
  );
  const last = parsed[2]!;
  if (
    parsed.length !== 3 ||
    historyToNdjson(parsed) !== historyToNdjson(refundRefCapHistory) ||
    last.seq !== 3 ||
    last.event !== "ARBITRATE_REFUND" ||
    last.from !== "DISPUTED" ||
    last.to !== "REFUNDED" ||
    last.at !== new Date(BASE_MS + 2000).toISOString() ||
    last.refundRef !== REFUND_REF_AT_CAP ||
    last.refundRef?.length !== 256
  ) {
    throw new Error(
      "benchmark fixture failed: refund ref cap fixture mismatch",
    );
  }
}

// Outside the timed loop: one character over the cap is
// rejected with the exact named parse error on each side,
// never truncated — and the original texts still parse
// afterwards, proving the over-cap copies were detached.
{
  const overCap = (
    JSON.parse(SETTLEMENT_REF_CAP_HISTORY_TEXT) as Array<
      Record<string, unknown>
    >
  ).map((entry) => ({ ...entry }));
  overCap[3]!.settlementRef = SETTLEMENT_REF_OVER_CAP;
  let settlementRefError = "";
  try {
    parseEscrowHistory(JSON.parse(JSON.stringify(overCap)) as unknown);
  } catch (err) {
    settlementRefError = err instanceof Error ? err.message : String(err);
  }
  if (settlementRefError !== SETTLEMENT_REF_OVER_CAP_ERROR) {
    throw new Error(
      "benchmark fixture failed: over-cap settlementRef rejection mismatch",
    );
  }
  checkSettlementRefCapParsed(
    parseEscrowHistory(
      JSON.parse(SETTLEMENT_REF_CAP_HISTORY_TEXT) as unknown,
    ),
    "settlement ref cap after over-cap rejection",
  );
}
{
  const overCap = (
    JSON.parse(REFUND_REF_CAP_HISTORY_TEXT) as Array<
      Record<string, unknown>
    >
  ).map((entry) => ({ ...entry }));
  overCap[2]!.refundRef = REFUND_REF_OVER_CAP;
  let refundRefError = "";
  try {
    parseEscrowHistory(JSON.parse(JSON.stringify(overCap)) as unknown);
  } catch (err) {
    refundRefError = err instanceof Error ? err.message : String(err);
  }
  if (refundRefError !== REFUND_REF_OVER_CAP_ERROR) {
    throw new Error(
      "benchmark fixture failed: over-cap refundRef rejection mismatch",
    );
  }
  const parsed = parseEscrowHistory(
    JSON.parse(REFUND_REF_CAP_HISTORY_TEXT) as unknown,
  );
  if (parsed[2]!.refundRef !== REFUND_REF_AT_CAP) {
    throw new Error(
      "benchmark fixture failed: refund ref cap after over-cap rejection",
    );
  }
}

function benchSettlementRefLengthCap(): number {
  return measure(() => {
    checkSettlementRefCapParsed(
      parseEscrowHistory(
        JSON.parse(SETTLEMENT_REF_CAP_HISTORY_TEXT) as unknown,
      ),
      "settlement ref cap",
    );
  }, ITERATIONS);
}


// Quorum approval-statement construction fixture (backlog #1166):
// the fixed 5-of-9 quorum's five approvers (the first five of the
// bench's 9-signer set, dao-1..dao-5 — the same signers the quorum
// approval rows approve to the threshold). `approvalStatement` is
// the canonical byte string a signer signs for `approveSigned()`:
// `escrow-quorum:approve:<signerId>` (UTF-8, no trailing newline).
// The expected bytes below are hand-pinned (NOT produced by the
// implementation — each string was written out from the canonical
// format documented on `approvalStatement` and cross-checked
// against `test/quorumSignedApproval.test.ts`, which pins
// `escrow-quorum:approve:dao-1`).
const APPROVAL_STATEMENT_SIGNERS: readonly string[] = [
  "dao-1",
  "dao-2",
  "dao-3",
  "dao-4",
  "dao-5",
];
const APPROVAL_STATEMENT_EXPECTED: readonly string[] = [
  "escrow-quorum:approve:dao-1",
  "escrow-quorum:approve:dao-2",
  "escrow-quorum:approve:dao-3",
  "escrow-quorum:approve:dao-4",
  "escrow-quorum:approve:dao-5",
];
if (APPROVAL_STATEMENT_SIGNERS.length !== 5) {
  throw new Error(
    "benchmark fixture failed: approval-statement signer corpus size",
  );
}
if (APPROVAL_STATEMENT_EXPECTED.length !== 5) {
  throw new Error(
    "benchmark fixture failed: approval-statement expectation corpus size",
  );
}
function checkApprovalStatements(label: string): void {
  // Per-iteration self-check: every approver's statement is byte-
  // identical to its pinned canonical bytes; the same signer
  // constructed twice yields byte-identical output (deterministic,
  // no per-call randomness or state); and no two signers share a
  // statement (the signer id is bound into the bytes, so a
  // signature for dao-1 can never verify as dao-2's).
  const seen = new Set<string>();
  for (let i = 0; i < APPROVAL_STATEMENT_SIGNERS.length; i++) {
    const statement = approvalStatement(APPROVAL_STATEMENT_SIGNERS[i]!);
    const expected = Buffer.from(APPROVAL_STATEMENT_EXPECTED[i]!, "utf8");
    if (!statement.equals(expected)) {
      throw new Error(
        `benchmark self-check failed (${label}): approvalStatement(${APPROVAL_STATEMENT_SIGNERS[i]}): expected ${APPROVAL_STATEMENT_EXPECTED[i]}, got ${statement.toString("utf8")}`,
      );
    }
    seen.add(statement.toString("utf8"));
  }
  if (!approvalStatement("dao-1").equals(approvalStatement("dao-1"))) {
    throw new Error(
      `benchmark self-check failed (${label}): approvalStatement(dao-1) not deterministic`,
    );
  }
  if (seen.size !== APPROVAL_STATEMENT_SIGNERS.length) {
    throw new Error(
      `benchmark self-check failed (${label}): approval statements not distinct per signer`,
    );
  }
}
checkApprovalStatements("fixture build");

function benchApprovalStatement(): number {
  return measure(() => {
    // One measured op constructs the approval statement for each
    // of the 5 approvers and pins every statement byte for byte —
    // the per-signature statement cost `approveSigned()` pays
    // before the ed25519 sign call. Pure function, so no fixture
    // rebuild is needed.
    checkApprovalStatements("timed loop");
  }, ITERATIONS);
}

// Quorum signed-approval fixture (backlog #1200): the fixed 5-of-5
// quorum behind the `approveSigned` row — the same five approvers
// (dao-1..dao-5) the statement row covers, with Ed25519 public keys
// registered for all of them. The key pairs are generated once, at
// module load (outside the timed loop), and each signer's canonical
// statement is pre-signed once with its own private key; no key or
// signature is ever generated inside the timed region. Key bytes are
// the one non-deterministic input here — Ed25519 verification cost
// is key-independent and no asserted value depends on them, exactly
// like the CLI demo's fresh-per-run keys (backlog #1193) — so the
// measured numbers stay reproducible across runs.
const APPROVE_SIGNED_SIGNERS: readonly string[] = APPROVAL_STATEMENT_SIGNERS;
const APPROVE_SIGNED_THRESHOLD = 5;
const APPROVE_SIGNED_KEYS = APPROVE_SIGNED_SIGNERS.map(() =>
  generateKeyPairSync("ed25519"),
);
const APPROVE_SIGNED_PUBLIC_KEYS: Record<
  string,
  import("node:crypto").KeyObject
> = Object.fromEntries(
  APPROVE_SIGNED_SIGNERS.map((id, i) => [
    id,
    APPROVE_SIGNED_KEYS[i]!.publicKey,
  ]),
);
const APPROVE_SIGNED_SIGNATURES: readonly Buffer[] =
  APPROVE_SIGNED_SIGNERS.map((id, i) =>
    sign(null, approvalStatement(id), APPROVE_SIGNED_KEYS[i]!.privateKey),
  );
if (
  APPROVE_SIGNED_SIGNERS.length !== APPROVE_SIGNED_THRESHOLD ||
  APPROVE_SIGNED_KEYS.length !== APPROVE_SIGNED_THRESHOLD ||
  APPROVE_SIGNED_SIGNATURES.length !== APPROVE_SIGNED_THRESHOLD
) {
  throw new Error(
    "benchmark fixture failed: approveSigned signer corpus size",
  );
}

/**
 * One deterministic 5-of-5 signed quorum accumulation: a fresh
 * quorum on a fixed injected clock, collecting each signer's
 * pre-signed vote in order until the threshold is reached, checking
 * `hasQuorum()` after each vote — the signed mirror of
 * `runQuorumToThreshold`.
 */
function runSignedQuorumToThreshold(): Quorum {
  const quorum = createQuorum({
    threshold: APPROVE_SIGNED_THRESHOLD,
    signers: APPROVE_SIGNED_SIGNERS,
    signerPublicKeys: APPROVE_SIGNED_PUBLIC_KEYS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < APPROVE_SIGNED_THRESHOLD; i++) {
    quorum.approveSigned(
      APPROVE_SIGNED_SIGNERS[i]!,
      APPROVE_SIGNED_SIGNATURES[i]!,
    );
    quorum.hasQuorum();
  }
  return quorum;
}

function checkSignedQuorum(quorum: Quorum, label: string): void {
  // Per-iteration self-check: the threshold is reached, exactly
  // the five signers count, the approvals list them in vote order,
  // and every audit-log entry carries `verified: true` — the
  // signature proof the arbitration path relies on.
  if (
    !quorum.hasQuorum() ||
    quorum.approvalCount() !== APPROVE_SIGNED_THRESHOLD
  ) {
    throw new Error(
      `benchmark self-check failed (${label}): approveSigned to threshold`,
    );
  }
  const approvals = quorum.approvals();
  if (
    approvals.length !== APPROVE_SIGNED_THRESHOLD ||
    !approvals.every((id, i) => id === APPROVE_SIGNED_SIGNERS[i])
  ) {
    throw new Error(
      `benchmark self-check failed (${label}): approveSigned approvals order`,
    );
  }
  const log = quorum.approvalLog();
  if (
    log.length !== APPROVE_SIGNED_THRESHOLD ||
    !log.every((entry) => entry.verified === true)
  ) {
    throw new Error(
      `benchmark self-check failed (${label}): approveSigned log not verified`,
    );
  }
}
checkSignedQuorum(runSignedQuorumToThreshold(), "fixture build");

function checkApproveSignedWrongKeySignature(): void {
  // Wrong-key rejection, pinned once outside the timed loop: a
  // signature over dao-1's statement made with dao-2's key must
  // throw the exact verification error and record nothing. This is
  // the mutation guard for the row — if the verify gate ever stops
  // rejecting, this check fails the bench at startup.
  const probe = createQuorum({
    threshold: APPROVE_SIGNED_THRESHOLD,
    signers: APPROVE_SIGNED_SIGNERS,
    signerPublicKeys: APPROVE_SIGNED_PUBLIC_KEYS,
    now: () => BASE_MS,
  });
  const wrongKeySignature = sign(
    null,
    approvalStatement(APPROVE_SIGNED_SIGNERS[0]!),
    APPROVE_SIGNED_KEYS[1]!.privateKey,
  );
  let threw: unknown = null;
  try {
    probe.approveSigned(APPROVE_SIGNED_SIGNERS[0]!, wrongKeySignature);
  } catch (error) {
    threw = error;
  }
  if (
    !(threw instanceof Error) ||
    threw.message !==
      `quorum signature verification failed for signer ${JSON.stringify(APPROVE_SIGNED_SIGNERS[0])}`
  ) {
    throw new Error(
      "benchmark self-check failed (fixture build): approveSigned wrong-key signature was accepted",
    );
  }
  if (probe.approvalCount() !== 0 || probe.approvalLog().length !== 0) {
    throw new Error(
      "benchmark self-check failed (fixture build): approveSigned wrong-key signature recorded a vote",
    );
  }
}
checkApproveSignedWrongKeySignature();

function benchApproveSignedToThreshold(): number {
  return measure(() => {
    // One measured op collects all five pre-signed votes to the
    // threshold on a fresh quorum and pins the count plus the
    // verified log — the Ed25519 verification + counting cost
    // every arbitration vote pays. Keys and signatures are fixed
    // fixtures; only the quorum is rebuilt per iteration.
    checkSignedQuorum(runSignedQuorumToThreshold(), "timed loop");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// dispatchArbitration x requireVerifiedApprovals fixture (backlog
// #1540): the verified-only arbitration gate's cost path — the
// combination the plain arbitration row (#23, plain 5/9 quorum, no
// gate) and the signed-approval row (#96, votes collected but never
// dispatched) never exercise together: the gate re-counts the
// threshold on verified votes only, then the dispatch appends the
// hash-chained audit entry. The quorum is mixed on purpose: the
// first five signers (dao-1..dao-5, the same five the signed
// fixture pre-signed for) vote with `approveSigned()`, and dao-6
// and dao-7 vote with plain `approve()` claims, so the plain count
// reads 7/5 while the verified count reads exactly 5/5 — the
// threshold, no more. Keys and signatures are the fixed
// APPROVE_SIGNED_* fixtures (generated once at module load, never
// inside the timed region); only the quorum is rebuilt per
// iteration, on the fixed clock, exactly like
// `runSignedQuorumToThreshold`. The escrow side reuses the plain
// row's detached 2-entry DISPUTED prefix (BENCH-ARB-001, FUND the
// golden 10,630 at BASE, then DISPUTE at BASE + 1s) via
// `Escrow.fromHistory`, and the dispatch is pinned to the same
// fixed audit timestamp (BASE + 2s). Hand-pinned expectations,
// written from the documented gate semantics in
// src/arbitration.ts — never derived by calling
// dispatchArbitration itself: the call returns REFUNDED, the
// history grows by exactly one entry, and that entry is
// ARBITRATE_REFUND from DISPUTED to REFUNDED carrying the note
// "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" — the verified
// count and the verified signers only, so neither plain claim
// (dao-6, dao-7) may appear in it. Because the dispatch mutates
// the escrow, every iteration rebuilds both sides first — the
// rebuild cost is inside the timed region, so the reported number
// is a conservative lower bound on the dispatch-only throughput,
// the same accounting the plain arbitration row uses.
// ---------------------------------------------------------------------
const VERIFIED_ARBITRATION_PLAIN_SIGNERS: readonly string[] = [
  "dao-6",
  "dao-7",
];
const VERIFIED_ARBITRATION_NOTE =
  "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]";
const VERIFIED_ARBITRATION_SHORT_ERROR =
  "arbitration requires quorum: 4/5 verified approvals";
const VERIFIED_ARBITRATION_PLAIN_CONTROL_NOTE =
  "quorum 6/5 [dao-1, dao-2, dao-3, dao-4, dao-6, dao-7]";

/**
 * One deterministic mixed 5/9 quorum: `verifiedCount` signers vote
 * with their pre-signed Ed25519 votes (dao-1..dao-5 in order) and
 * dao-6 / dao-7 vote with plain `approve()` claims. Keys are
 * registered for dao-1..dao-5 only — the plain voters have none,
 * exactly like the CLI demo's mixed quorum (backlog #1538).
 */
function runMixedVerifiedQuorum(verifiedCount: number): Quorum {
  const quorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    signerPublicKeys: APPROVE_SIGNED_PUBLIC_KEYS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < verifiedCount; i++) {
    quorum.approveSigned(
      APPROVE_SIGNED_SIGNERS[i]!,
      APPROVE_SIGNED_SIGNATURES[i]!,
    );
  }
  for (const signer of VERIFIED_ARBITRATION_PLAIN_SIGNERS) {
    quorum.approve(signer);
  }
  return quorum;
}

function checkDispatchArbitrationRequireVerifiedApprovals(): void {
  const escrow = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const quorum = runMixedVerifiedQuorum(QUORUM_THRESHOLD);
  // The mixed shape itself, pinned before the dispatch pays the
  // gate: plain 7/5 (above threshold), verified exactly 5/5, the
  // verified list in vote order — a plain claim must never leak
  // into the verified view.
  if (
    quorum.approvalCount() !==
      QUORUM_THRESHOLD + VERIFIED_ARBITRATION_PLAIN_SIGNERS.length ||
    quorum.verifiedApprovalCount() !== QUORUM_THRESHOLD ||
    quorum.hasQuorum() !== true
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals mixed quorum counts",
    );
  }
  const verified = quorum.verifiedApprovals();
  if (
    verified.length !== QUORUM_THRESHOLD ||
    !verified.every((id, i) => id === APPROVE_SIGNED_SIGNERS[i])
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals verified signers",
    );
  }
  const historyBefore = escrow.history.length;
  const state = dispatchArbitration(escrow, quorum, "refund", undefined, {
    at: ARBITRATION_AT,
    requireVerifiedApprovals: true,
  });
  const last = escrow.history[escrow.history.length - 1]!;
  if (
    escrow.state !== "REFUNDED" ||
    state !== "REFUNDED" ||
    historyBefore !== arbitrationPrefix.length ||
    escrow.history.length !== historyBefore + 1 ||
    last.event !== "ARBITRATE_REFUND" ||
    last.from !== "DISPUTED" ||
    last.to !== "REFUNDED" ||
    last.note !== VERIFIED_ARBITRATION_NOTE ||
    last.at !== ARBITRATION_AT
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals",
    );
  }
}
// Pre-check outside the timed loop: the mixed quorum dispatches to
// the hand-pinned refund outcome under the verified-only gate
// before any number is reported.
checkDispatchArbitrationRequireVerifiedApprovals();

function checkDispatchArbitrationRequireVerifiedApprovalsShort(): void {
  // Verified-short twin, pinned once outside the timed loop: four
  // verified votes plus the same two plain claims — plain 6/5 still
  // reaches threshold, verified 4/5 does not — so only the
  // verified gate can refuse, with the exact error, leaving the
  // escrow untouched (DISPUTED, 2-entry history, no key consumed).
  const escrow = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const quorum = runMixedVerifiedQuorum(QUORUM_THRESHOLD - 1);
  if (
    !quorum.hasQuorum() ||
    quorum.approvalCount() !== QUORUM_THRESHOLD + 1 ||
    quorum.verifiedApprovalCount() !== QUORUM_THRESHOLD - 1
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals short quorum counts",
    );
  }
  let threw: unknown = null;
  try {
    dispatchArbitration(escrow, quorum, "refund", undefined, {
      at: ARBITRATION_AT,
      requireVerifiedApprovals: true,
    });
  } catch (error) {
    threw = error;
  }
  if (
    !(threw instanceof Error) ||
    threw.message !== VERIFIED_ARBITRATION_SHORT_ERROR
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals short quorum was accepted",
    );
  }
  if (
    escrow.state !== "DISPUTED" ||
    escrow.history.length !== arbitrationPrefix.length
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals short quorum mutated the escrow",
    );
  }
  // Control: the same short quorum passes the plain gate, proving
  // the refusal above came from the verified gate and not the
  // plain count. The plain note lists all six counted signers.
  const control = Escrow.fromHistory(
    ARBITRATION_ESCROW_ID,
    arbitrationPrefix.map((e) => ({ ...e })),
  );
  const controlState = dispatchArbitration(control, quorum, "refund", undefined, {
    at: ARBITRATION_AT,
  });
  const controlLast = control.history[control.history.length - 1]!;
  if (
    controlState !== "REFUNDED" ||
    control.state !== "REFUNDED" ||
    control.history.length !== arbitrationPrefix.length + 1 ||
    controlLast.note !== VERIFIED_ARBITRATION_PLAIN_CONTROL_NOTE
  ) {
    throw new Error(
      "benchmark self-check failed: dispatchArbitration requireVerifiedApprovals plain-gate control",
    );
  }
}
checkDispatchArbitrationRequireVerifiedApprovalsShort();

function benchDispatchArbitrationRequireVerifiedApprovals(): number {
  return measure(() => {
    checkDispatchArbitrationRequireVerifiedApprovals();
  }, ITERATIONS);
}

// Outbox error-truncation fixture (backlog #1167): a fixed 3-case
// corpus for `truncateOutboxError`, the pure guard `recordAttempt`
// runs before a `lastError` enters the failure ledger. Hand-written
// expectations — written out here from `src/webhooks.ts` (the
// exported constant and the pure function) and cross-checked against
// `test/outboxLastErrorCap.test.ts` ("truncateOutboxError is the
// identity at or under the cap" and "overlong error is truncated to
// the cap with a marker"), never derived by calling
// `truncateOutboxError` itself:
//   - `MAX_OUTBOX_ERROR_LENGTH` is 1024;
//   - the marker is `…[truncated]` (12 characters);
//   - a short error passes through byte-for-byte (the returned
//     string is the input string);
//   - an error of exactly 1024 characters passes through unchanged
//     and carries no marker;
//   - a 10 KB error (10240 characters) truncates to exactly 1024
//     characters: its first 1012 characters kept, ending with the
//     marker.
// The corpus strings are built once, outside the timed loop, from
// the hand-pinned cap below — a drift between that pin, the
// exported constant, and the marker fails the bench itself. The
// long error is presented only by length: neither filler string is
// ever printed.
const OUTBOX_ERROR_LIMIT_PINNED: number = 1024;
const OUTBOX_ERROR_MARKER = "…[truncated]";
const OUTBOX_ERROR_SHORT = "server responded with status 500";
const OUTBOX_ERROR_AT_CAP = "e".repeat(OUTBOX_ERROR_LIMIT_PINNED);
const OUTBOX_ERROR_LONG =
  "upstream gateway returned 502 Bad Gateway: "
    .repeat(256)
    .slice(0, 10_240);
function checkTruncateOutboxError(where: string): void {
  if (
    MAX_OUTBOX_ERROR_LENGTH !== OUTBOX_ERROR_LIMIT_PINNED ||
    OUTBOX_ERROR_MARKER.length !== 12 ||
    OUTBOX_ERROR_SHORT.length >= OUTBOX_ERROR_LIMIT_PINNED ||
    OUTBOX_ERROR_AT_CAP.length !== OUTBOX_ERROR_LIMIT_PINNED ||
    OUTBOX_ERROR_LONG.length !== 10_240
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
  const short = truncateOutboxError(OUTBOX_ERROR_SHORT);
  const atCap = truncateOutboxError(OUTBOX_ERROR_AT_CAP);
  const long = truncateOutboxError(OUTBOX_ERROR_LONG);
  const expectedLong =
    OUTBOX_ERROR_LONG.slice(
      0,
      OUTBOX_ERROR_LIMIT_PINNED - OUTBOX_ERROR_MARKER.length,
    ) + OUTBOX_ERROR_MARKER;
  if (
    short !== OUTBOX_ERROR_SHORT ||
    atCap !== OUTBOX_ERROR_AT_CAP ||
    long !== expectedLong ||
    long.length !== OUTBOX_ERROR_LIMIT_PINNED ||
    !long.endsWith(OUTBOX_ERROR_MARKER)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}
// One-time validation (outside the timed loop): the 3 corpus cases
// match their hand-written expectations, and the two boundary cases
// the timed loop does not cover — the empty error passes through,
// and an error one character over the cap truncates to exactly the
// cap with the marker.
checkTruncateOutboxError("truncateOutboxError fixture");
if (
  truncateOutboxError("") !== "" ||
  truncateOutboxError("f".repeat(OUTBOX_ERROR_LIMIT_PINNED + 1)).length !==
    OUTBOX_ERROR_LIMIT_PINNED ||
  !truncateOutboxError("f".repeat(OUTBOX_ERROR_LIMIT_PINNED + 1)).endsWith(
    OUTBOX_ERROR_MARKER,
  )
) {
  throw new Error(
    "benchmark fixture failed: truncateOutboxError boundary cases",
  );
}

function benchTruncateOutboxError(): number {
  return measure(() => {
    // One measured op truncates the fixed 3-case corpus and pins
    // every result — the per-failure guard cost `recordAttempt`
    // pays before a `lastError` enters the failure ledger. Pure
    // function, so no fixture rebuild is needed.
    checkTruncateOutboxError("timed loop");
  }, ITERATIONS);
}

function benchEscrowsApproachingDeadline(): number {
  return measure(() => {
    checkWatchdogIds(
      escrowsApproachingDeadline(warnBatch, WARN_WINDOW_MS, WARN_NOW),
      WARN_HIT_IDS,
      "escrowsApproachingDeadline",
    );
  }, ITERATIONS);
}

function benchNextEscrowDeadline(): number {
  return measure(() => {
    checkNextEscrowDeadline(
      nextEscrowDeadline(nextBatch, NEXT_NOW),
      "nextEscrowDeadline",
    );
  }, ITERATIONS);
}

function benchExpireOverdueEscrows(): number {
  return measure(() => {
    // Fresh fixture per iteration: the executor dispatches EXPIRE on
    // the escrows it expires, so no batch can be reused across calls.
    // The rebuild cost is inside the timed region (see the header).
    const batch = buildWatchdogBatch();
    checkExpireOverdueResults(
      expireOverdueEscrows(batch, WATCHDOG_NOW),
      "expireOverdueEscrows",
    );
  }, ITERATIONS);
}

function benchActOnStaleEscrows(): number {
  return measure(() => {
    // Fresh fixture per iteration, same reason as above: the action
    // dispatches EXPIRE on every stale escrow it can act on.
    const batch = buildWatchdogBatch();
    checkActOnStaleResults(
      actOnStaleEscrows(
        batch,
        (e) => e.dispatch("EXPIRE"),
        WATCHDOG_BUDGETS,
        WATCHDOG_NOW,
      ),
      "actOnStaleEscrows",
    );
  }, ITERATIONS);
}

function benchActOnStaleEscrowsSubscribe(): number {
  return measure(() => {
    // Fresh fixture per iteration, same reason as the plain
    // stale-action row: the action dispatches EXPIRE on every
    // stale escrow it can act on, and the collecting listeners
    // must be re-subscribed to the fresh escrows. The rebuild +
    // subscribe cost is inside the timed region, as in group 16.
    // Per-iteration self-check: 70 actions, exactly 70
    // notifications, each carrying the appended EXPIRE entry
    // field for field against history and the report entry.
    const { results, notifications } = runActOnStaleEscrowsSubscribe();
    checkActOnStaleSubscribeResults(
      results,
      notifications,
      "actOnStaleEscrows x subscribe",
    );
  }, ITERATIONS);
}

function benchExpireOverdueEscrowsSubscribe(): number {
  return measure(() => {
    // Fresh fixture per iteration, same reason as the plain
    // deadline-expiry row: the executor dispatches EXPIRE on every
    // overdue escrow it expires, and the collecting listeners
    // must be re-subscribed to the fresh escrows. The rebuild +
    // subscribe cost is inside the timed region, as in group 16.
    // Per-iteration self-check: 40 expiries, exactly 40
    // notifications, each carrying the appended EXPIRE entry
    // field for field against history and the report entry.
    const { results, notifications } = runExpireOverdueEscrowsSubscribe();
    checkExpireOverdueSubscribeResults(
      results,
      notifications,
      "expireOverdueEscrows x subscribe",
    );
  }, ITERATIONS);
}

function benchAllowedEvents(): number {
  return measure(() => {
    checkAllowedEventsPass();
  }, ITERATIONS);
}

function benchCalculateDeposit(): number {
  return measure(() => {
    checkCalculateDepositCorpus();
  }, ITERATIONS);
}

function benchCalculateDepositCents(): number {
  return measure(() => {
    checkCalculateDepositCentsCorpus();
  }, ITERATIONS);
}

function benchDispatchArbitration(): number {
  return measure(() => {
    checkDispatchArbitration();
  }, ITERATIONS);
}

function benchDispatchArbitrationSplit(): number {
  return measure(() => {
    checkDispatchArbitrationSplit();
  }, ITERATIONS);
}

function benchIsOverdue(): number {
  return measure(() => {
    checkIsOverdueCorpus();
  }, ITERATIONS);
}

function benchDeadlineWriteCycle(): number {
  return measure(() => {
    runDeadlineWriteCycle();
  }, ITERATIONS);
}

function benchAssertNonNegativeMoney(): number {
  return measure(() => {
    checkMoneyGuardLegalCorpus();
  }, ITERATIONS);
}

function benchTransitionTableJson(): number {
  return measure(() => {
    checkTransitionTableJson();
  }, ITERATIONS);
}

function benchTransitionTable(): number {
  return measure(() => {
    checkTransitionTable();
  }, ITERATIONS);
}

function benchStateDiagram(): number {
  return measure(() => {
    checkStateDiagram();
  }, ITERATIONS);
}

function benchReadmeDiagramInSync(): number {
  return measure(() => {
    checkReadmeDiagramInSync();
  }, ITERATIONS);
}

function benchSubscribe(): number {
  return measure(() => {
    // Fresh escrow per iteration: dispatch mutates the escrow, so no
    // subscribed lifecycle can be reused across calls. The
    // fixture rebuild cost is inside the timed region.
    // Per-iteration self-check: the notification sequence matches
    // the hand-written expectations and the escrow's own history,
    // entry for entry (see the fixture above).
    const { escrow, notifications } = runSubscribedLifecycle();
    checkSubscribe(escrow, notifications, "subscribe");
  }, ITERATIONS);
}

function benchSubscribeOnError(): number {
  return measure(() => {
    // Fresh escrow per iteration: dispatch mutates the escrow, so no
    // onError-routed short chain can be reused across calls. The
    // fixture rebuild cost is inside the timed region.
    // Per-iteration self-check: every dispatch succeeded, the history
    // holds exactly 3 entries, and the reports match the hand-pinned
    // expectations report for report (see the fixture above).
    const { escrow, reports, states } = runSubscribeOnError();
    checkSubscribeOnError(escrow, reports, states, "subscribe onError");
  }, ITERATIONS);
}

function benchSnapshotRoundTrip(): number {
  return measure(() => {
    // The snapshot is exported once, outside the timed loop (see
    // the snapshot fixture above); the timed path is the strict
    // restore. Per-iteration self-check: the restored escrow's id,
    // state, deadline, and full history match the source snapshot
    // entry for entry, and its re-export reproduces the source
    // snapshot exactly.
    checkSnapshotRoundTrip(
      Escrow.fromJSON(snapshotFixture),
      "Escrow.fromJSON snapshot round-trip",
    );
  }, ITERATIONS);
}

function benchPolicySnapshotRoundTrip(): number {
  return measure(() => {
    // The fixture escrow is built once, outside the timed loop
    // (see the policy snapshot fixture above); the timed path is
    // the full persistence round-trip — `toJSON()`, a JSON
    // stringify/parse hop, then the strict `Escrow.fromJSON()`
    // restore. Per-iteration self-check: the restored escrow's
    // id, state, deadline, and full history match the source
    // snapshot entry for entry, the envelope's rolePolicy and
    // maxDeposit survive byte-identically, and its re-export
    // reproduces the source snapshot exactly.
    const restored = Escrow.fromJSON(
      JSON.parse(JSON.stringify(policySnapshotEscrow.toJSON())) as unknown,
    );
    checkPolicySnapshotRoundTrip(restored, "policy snapshot round-trip");
  }, ITERATIONS);
}


// ---------------------------------------------------------------------
// requireVerifyEvidence fixture: a strict escrow (flag on) driven
// on fixed timestamps to MILESTONE_SUBMITTED — FUND of the golden
// 10,630 at BASE, SUBMIT_MILESTONE at BASE + 1s (2 entries, the
// gate armed). Hand-pinned expectations — written from the
// documented gate semantics in src/stateMachine.ts (with the flag
// on, a VERIFY_PASS without a non-empty evidence reference throws
// the pinned error BEFORE anything is appended; with evidence it
// proceeds and the reference is recorded verbatim; the library
// records the claim and does NOT verify it), cross-checked
// against src/demo.ts's verify-evidence segment and
// test/verifyEvidence.test.ts, never derived by calling the gated
// dispatch itself:
//   - the timed VERIFY_PASS with the pinned evidence at
//     BASE + 2s returns VERIFIED, the history grows by exactly
//     one entry (2 -> 3), and the appended entry is seq 3 /
//     VERIFY_PASS / MILESTONE_SUBMITTED -> VERIFIED carrying the
//     pinned evidence verbatim;
//   - outside the timed loop, an evidence-free VERIFY_PASS on a
//     strict escrow throws exactly VERIFY_EVIDENCE_ERROR and
//     leaves state (MILESTONE_SUBMITTED) and history (2 entries,
//     entry for entry via the canonical NDJSON serializer)
//     unchanged, after which the same escrow passes with
//     evidence;
//   - a default escrow (flag omitted) dispatches the same
//     evidence-free VERIFY_PASS to VERIFIED and its entry
//     carries no evidence field (pre-gate behavior unchanged);
//   - a non-boolean requireVerifyEvidence value throws exactly
//     VERIFY_EVIDENCE_ILLEGAL_ERROR at construction.
// The strict escrow is rebuilt on every iteration because
// dispatch mutates it; the rebuild cost is inside the timed
// region. Fixed timestamps, no network, no randomness, no wall
// clock.
// ---------------------------------------------------------------------
function buildStrictSubmittedEscrow(id: string): Escrow {
  const escrow = new Escrow(id, { requireVerifyEvidence: true });
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  return escrow;
}

function checkVerifyEvidencePass(escrow: Escrow, where: string): void {
  const last = escrow.history[escrow.history.length - 1]!;
  if (
    escrow.state !== "VERIFIED" ||
    escrow.history.length !== 3 ||
    last.seq !== 3 ||
    last.event !== "VERIFY_PASS" ||
    last.from !== "MILESTONE_SUBMITTED" ||
    last.to !== "VERIFIED" ||
    last.evidence !== VERIFY_EVIDENCE_REF ||
    last.at !== new Date(BASE_MS + 2000).toISOString()
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function runVerifyEvidencePass(): Escrow {
  const escrow = buildStrictSubmittedEscrow("BENCH-VERIFY-EVIDENCE");
  const beforeLength = escrow.history.length;
  const state = escrow.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
    evidence: VERIFY_EVIDENCE_REF,
  });
  if (
    state !== "VERIFIED" ||
    beforeLength !== 2 ||
    escrow.history.length !== beforeLength + 1
  ) {
    throw new Error("benchmark self-check failed: requireVerifyEvidence");
  }
  return escrow;
}

// Outside the timed loop: the evidence-free rejection leaves no
// residue, then the same escrow passes with evidence.
{
  const strict = buildStrictSubmittedEscrow("BENCH-VERIFY-EVIDENCE-REJECT");
  const historyBefore = historyToNdjson(strict.history);
  let gateError = "";
  try {
    strict.dispatch("VERIFY_PASS", undefined, undefined, {
      at: new Date(BASE_MS + 2000).toISOString(),
    });
  } catch (err) {
    gateError = err instanceof Error ? err.message : String(err);
  }
  if (
    gateError !== VERIFY_EVIDENCE_ERROR ||
    strict.state !== "MILESTONE_SUBMITTED" ||
    strict.history.length !== 2 ||
    historyToNdjson(strict.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: requireVerifyEvidence rejection mismatch",
    );
  }
  strict.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
    evidence: VERIFY_EVIDENCE_REF,
  });
  checkVerifyEvidencePass(strict, "requireVerifyEvidence after rejection");
}
// Outside the timed loop: the default escrow keeps pre-gate behavior.
{
  const plain = new Escrow("BENCH-VERIFY-EVIDENCE-DEFAULT");
  plain.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  plain.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  const state = plain.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
  });
  const last = plain.history[plain.history.length - 1]!;
  if (
    state !== "VERIFIED" ||
    plain.history.length !== 3 ||
    "evidence" in last
  ) {
    throw new Error(
      "benchmark fixture failed: requireVerifyEvidence default behavior mismatch",
    );
  }
}
// Outside the timed loop: a non-boolean flag is a constructor error.
{
  let configError = "";
  try {
    new Escrow("BENCH-VERIFY-EVIDENCE-ILLEGAL", {
      requireVerifyEvidence: "yes",
    } as never);
  } catch (err) {
    configError = err instanceof Error ? err.message : String(err);
  }
  if (configError !== VERIFY_EVIDENCE_ILLEGAL_ERROR) {
    throw new Error(
      "benchmark fixture failed: requireVerifyEvidence config error mismatch",
    );
  }
}
// Pre-check outside timing: the timed shape itself is correct.
checkVerifyEvidencePass(runVerifyEvidencePass(), "requireVerifyEvidence fixture");

function benchRequireVerifyEvidence(): number {
  return measure(() => {
    // Fresh strict escrow per iteration: dispatch mutates the
    // escrow, so no gated escrow can be reused across calls. The
    // fixture rebuild cost is inside the timed region.
    // Per-iteration self-check: state and history advance by
    // exactly one entry and the evidence is recorded verbatim
    // (see the fixture above).
    checkVerifyEvidencePass(
      runVerifyEvidencePass(),
      "requireVerifyEvidence",
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// maxDeposit fixture: a capped escrow (cap pinned to the golden
// deposit 10,630) funded in two dispatches on fixed timestamps —
// an initial FUND of 7,000 at BASE and a 3,630 top-up at
// BASE + 1s, landing the locked total exactly on the cap
// (2 entries). Hand-pinned expectations — written from the
// documented cap semantics in src/stateMachine.ts (the cap is
// checked against the running sum of all FUND amounts before
// anything is appended, so a capped-out FUND throws the pinned
// error and appends nothing; FUND dispatches without an amount
// carry no money and are never capped), cross-checked against
// test/maxDeposit.test.ts, never derived by calling the capped
// dispatch itself:
//   - the timed pair returns FUNDED twice, the history holds
//     exactly 2 entries — seq 1 / FUND / CREATED -> FUNDED /
//     7,000 at BASE and seq 2 / FUND / FUNDED -> FUNDED /
//     3,630 at BASE + 1s — and the two amounts sum to exactly
//     the cap;
//   - outside the timed loop, a FUND one cent over the cap on
//     the at-cap escrow throws exactly MAX_DEPOSIT_OVER_ERROR
//     and leaves state (FUNDED) and history (2 entries, entry
//     for entry via the canonical NDJSON serializer)
//     unchanged;
//   - a FUND without an amount on the at-cap escrow appends
//     (3 entries, no amount field on the new entry) and
//     contributes nothing: a later one-cent FUND still throws
//     the same pinned error naming the same locked total;
//   - an escrow constructed without maxDeposit accepts two
//     very large FUNDs (pre-cap behavior unchanged).
// The capped escrow is rebuilt on every iteration because
// dispatch mutates it; the rebuild cost is inside the timed
// region. Fixed timestamps, no network, no randomness, no wall
// clock.
// ---------------------------------------------------------------------
function runCappedFunding(): Escrow {
  const escrow = new Escrow("BENCH-MAX-DEPOSIT", {
    maxDeposit: MAX_DEPOSIT_CAP,
  });
  const first = escrow.dispatch("FUND", undefined, MAX_DEPOSIT_FIRST_FUND, {
    at: new Date(BASE_MS).toISOString(),
  });
  const second = escrow.dispatch("FUND", undefined, MAX_DEPOSIT_TOP_UP, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  if (first !== "FUNDED" || second !== "FUNDED") {
    throw new Error("benchmark self-check failed: maxDeposit");
  }
  return escrow;
}

function checkCappedFunding(escrow: Escrow, where: string): void {
  const first = escrow.history[0]!;
  const second = escrow.history[1]!;
  if (
    escrow.state !== "FUNDED" ||
    escrow.history.length !== 2 ||
    first.seq !== 1 ||
    first.event !== "FUND" ||
    first.from !== "CREATED" ||
    first.to !== "FUNDED" ||
    first.amount !== MAX_DEPOSIT_FIRST_FUND ||
    first.at !== new Date(BASE_MS).toISOString() ||
    second.seq !== 2 ||
    second.event !== "FUND" ||
    second.from !== "FUNDED" ||
    second.to !== "FUNDED" ||
    second.amount !== MAX_DEPOSIT_TOP_UP ||
    second.at !== new Date(BASE_MS + 1000).toISOString() ||
    (first.amount ?? 0) + (second.amount ?? 0) !== MAX_DEPOSIT_CAP
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Outside the timed loop: one cent over the cap throws the
// pinned error and leaves no residue.
{
  const capped = runCappedFunding();
  const historyBefore = historyToNdjson(capped.history);
  let capError = "";
  try {
    capped.dispatch("FUND", undefined, 0.01, {
      at: new Date(BASE_MS + 2000).toISOString(),
    });
  } catch (err) {
    capError = err instanceof Error ? err.message : String(err);
  }
  if (
    capError !== MAX_DEPOSIT_OVER_ERROR ||
    capped.state !== "FUNDED" ||
    capped.history.length !== 2 ||
    historyToNdjson(capped.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: maxDeposit over-cap rejection mismatch",
    );
  }
}
// Outside the timed loop: a FUND without an amount is never
// capped, even at the cap, and contributes nothing to the
// locked total.
{
  const capped = runCappedFunding();
  const state = capped.dispatch("FUND", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
  });
  const last = capped.history[capped.history.length - 1]!;
  let capError = "";
  try {
    capped.dispatch("FUND", undefined, 0.01, {
      at: new Date(BASE_MS + 3000).toISOString(),
    });
  } catch (err) {
    capError = err instanceof Error ? err.message : String(err);
  }
  if (
    state !== "FUNDED" ||
    capped.history.length !== 3 ||
    last.seq !== 3 ||
    last.event !== "FUND" ||
    "amount" in last ||
    capError !== MAX_DEPOSIT_OVER_ERROR
  ) {
    throw new Error(
      "benchmark fixture failed: maxDeposit amount-free FUND mismatch",
    );
  }
}
// Outside the timed loop: no cap configured, behavior unchanged.
{
  const uncapped = new Escrow("BENCH-MAX-DEPOSIT-UNCAPPED");
  uncapped.dispatch("FUND", undefined, 100_000_000, {
    at: new Date(BASE_MS).toISOString(),
  });
  uncapped.dispatch("FUND", undefined, 999_999_999, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  if (
    uncapped.state !== "FUNDED" ||
    uncapped.history.length !== 2 ||
    uncapped.history[0]!.amount !== 100_000_000 ||
    uncapped.history[1]!.amount !== 999_999_999
  ) {
    throw new Error(
      "benchmark fixture failed: maxDeposit uncapped behavior mismatch",
    );
  }
}
// Pre-check outside timing: the timed shape itself is correct.
checkCappedFunding(runCappedFunding(), "maxDeposit fixture");

function benchMaxDeposit(): number {
  return measure(() => {
    // Fresh capped escrow per iteration: dispatch mutates the
    // escrow, so no capped escrow can be reused across calls.
    // The fixture rebuild cost is inside the timed region.
    // Per-iteration self-check: state, history length, and the
    // two pinned FUND amounts summing exactly to the cap (see
    // the fixture above).
    checkCappedFunding(runCappedFunding(), "maxDeposit");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// maxVisitsByState fixture: a budgeted escrow (FUNDED budget 2)
// funded once and driven through one milestone round on fixed
// timestamps — FUND of 10,000 at BASE (FUNDED visited 1 of 2),
// SUBMIT_MILESTONE at BASE + 1s, PARTIAL_RELEASE of 100 at
// BASE + 2s back to FUNDED (2 of 2, 3 entries). Hand-pinned
// expectations — written from the documented budget semantics in
// src/stateMachine.ts (a visit is 1 for the initial state plus 1
// per history entry landing in that state, so the count is
// history-derived; the check runs after the transition-legality,
// RBAC, and amount / deposit-cap checks and before anything is
// appended or any idempotency key is consumed, so a rejected
// dispatch leaves no trace; the budget itself rides the
// toJSON()/fromJSON() snapshot), cross-checked against
// test/stateVisitBudget.test.ts and the demo's visit-budget
// segment (backlog #1203), never derived by calling the budgeted
// dispatch itself:
//   - the timed round trip returns FUNDED, the history holds
//     exactly 3 entries — seq 1 / FUND / CREATED -> FUNDED /
//     10,000 at BASE, seq 2 / SUBMIT_MILESTONE / FUNDED ->
//     MILESTONE_SUBMITTED at BASE + 1s, seq 3 / PARTIAL_RELEASE /
//     MILESTONE_SUBMITTED -> FUNDED / 100 at BASE + 2s — and
//     visitCount("FUNDED") steps to exactly 2;
//   - outside the timed loop, a second round's PARTIAL_RELEASE
//     throws exactly MAX_VISITS_EXHAUSTED_ERROR and leaves state
//     (MILESTONE_SUBMITTED) and history (4 entries, the first 3
//     byte-identical to the timed fixture) unchanged;
//   - an escrow constructed without maxVisitsByState runs three
//     full milestone rounds unimpeded (FUNDED visited 4 times,
//     history 7 entries);
//   - a toJSON()/fromJSON() round-trip of the timed fixture keeps
//     the budget and the used count: the restored escrow reports
//     visitCount("FUNDED") 2 with a byte-identical history, and
//     its next re-entry still throws the same pinned error and
//     leaves no trace.
// The budgeted escrow is rebuilt on every iteration because
// dispatch mutates it; the rebuild cost is inside the timed
// region. Fixed timestamps, no network, no randomness, no wall
// clock.
// ---------------------------------------------------------------------
const MAX_VISITS_BUDGET = 2;
const MAX_VISITS_FUND_AMOUNT = 10000;
const MAX_VISITS_TRANCHE = 100;
const MAX_VISITS_EXHAUSTED_ERROR =
  "state visit budget exhausted: FUNDED already visited 2 of 2 times";

function runVisitBudgetRound(): Escrow {
  const escrow = new Escrow("BENCH-VISITS-001", {
    maxVisitsByState: { FUNDED: MAX_VISITS_BUDGET },
  });
  escrow.dispatch("FUND", undefined, MAX_VISITS_FUND_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  const state = escrow.dispatch(
    "PARTIAL_RELEASE",
    undefined,
    MAX_VISITS_TRANCHE,
    {
      at: new Date(BASE_MS + 2000).toISOString(),
    },
  );
  if (state !== "FUNDED") {
    throw new Error("benchmark self-check failed: maxVisitsByState");
  }
  return escrow;
}

function checkVisitBudgetRound(escrow: Escrow, where: string): void {
  const first = escrow.history[0]!;
  const second = escrow.history[1]!;
  const third = escrow.history[2]!;
  if (
    escrow.state !== "FUNDED" ||
    escrow.visitCount("FUNDED") !== MAX_VISITS_BUDGET ||
    escrow.history.length !== 3 ||
    first.seq !== 1 ||
    first.event !== "FUND" ||
    first.from !== "CREATED" ||
    first.to !== "FUNDED" ||
    first.amount !== MAX_VISITS_FUND_AMOUNT ||
    first.at !== new Date(BASE_MS).toISOString() ||
    second.seq !== 2 ||
    second.event !== "SUBMIT_MILESTONE" ||
    second.from !== "FUNDED" ||
    second.to !== "MILESTONE_SUBMITTED" ||
    second.at !== new Date(BASE_MS + 1000).toISOString() ||
    third.seq !== 3 ||
    third.event !== "PARTIAL_RELEASE" ||
    third.from !== "MILESTONE_SUBMITTED" ||
    third.to !== "FUNDED" ||
    third.amount !== MAX_VISITS_TRANCHE ||
    third.at !== new Date(BASE_MS + 2000).toISOString()
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Outside the timed loop: the second round's re-entry throws the
// pinned budget error and leaves no residue.
{
  const budgeted = runVisitBudgetRound();
  const historyBefore = historyToNdjson(budgeted.history);
  budgeted.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 3000).toISOString(),
  });
  let budgetError = "";
  try {
    budgeted.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
      at: new Date(BASE_MS + 4000).toISOString(),
    });
  } catch (err) {
    budgetError = err instanceof Error ? err.message : String(err);
  }
  if (
    budgetError !== MAX_VISITS_EXHAUSTED_ERROR ||
    budgeted.state !== "MILESTONE_SUBMITTED" ||
    budgeted.history.length !== 4 ||
    historyToNdjson(budgeted.history.slice(0, 3)) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: maxVisitsByState exhaustion mismatch",
    );
  }
}
// Outside the timed loop: no budget configured, three full
// milestone rounds run unimpeded.
{
  const unbudgeted = new Escrow("BENCH-VISITS-UNBUDGETED");
  unbudgeted.dispatch("FUND", undefined, MAX_VISITS_FUND_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  for (let round = 0; round < 3; round += 1) {
    unbudgeted.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      at: new Date(BASE_MS + (round * 2 + 1) * 1000).toISOString(),
    });
    unbudgeted.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
      at: new Date(BASE_MS + (round * 2 + 2) * 1000).toISOString(),
    });
  }
  if (
    unbudgeted.state !== "FUNDED" ||
    unbudgeted.visitCount("FUNDED") !== 4 ||
    unbudgeted.history.length !== 7
  ) {
    throw new Error(
      "benchmark fixture failed: maxVisitsByState unbudgeted mismatch",
    );
  }
}
// Outside the timed loop: a snapshot round-trip keeps the budget
// and the used count, and the restored escrow still refuses the
// third re-entry with the same error and no trace.
{
  const budgeted = runVisitBudgetRound();
  const restored = Escrow.fromJSON(budgeted.toJSON());
  if (
    restored.state !== "FUNDED" ||
    restored.visitCount("FUNDED") !== MAX_VISITS_BUDGET ||
    restored.history.length !== 3 ||
    historyToNdjson(restored.history) !== historyToNdjson(budgeted.history)
  ) {
    throw new Error(
      "benchmark fixture failed: maxVisitsByState snapshot mismatch",
    );
  }
  restored.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 3000).toISOString(),
  });
  const historyBefore = historyToNdjson(restored.history);
  let budgetError = "";
  try {
    restored.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
      at: new Date(BASE_MS + 4000).toISOString(),
    });
  } catch (err) {
    budgetError = err instanceof Error ? err.message : String(err);
  }
  // Read the state through a plain string: the snapshot check above
  // already narrowed restored.state to "FUNDED" for the compiler,
  // and the rejection must move it to MILESTONE_SUBMITTED.
  const stateAfterReject: string = restored.state;
  if (
    budgetError !== MAX_VISITS_EXHAUSTED_ERROR ||
    stateAfterReject !== "MILESTONE_SUBMITTED" ||
    historyToNdjson(restored.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: maxVisitsByState snapshot budget mismatch",
    );
  }
}
// Pre-check outside timing: the timed shape itself is correct.
checkVisitBudgetRound(runVisitBudgetRound(), "maxVisitsByState fixture");

function benchDispatchMaxVisitsByState(): number {
  return measure(() => {
    // Fresh budgeted escrow per iteration: dispatch mutates the
    // escrow, so no budgeted escrow can be reused across calls.
    // The fixture rebuild cost is inside the timed region.
    // Per-iteration self-check: state, visitCount stepping to 2,
    // and the three pinned history entries (see the fixture above).
    checkVisitBudgetRound(runVisitBudgetRound(), "maxVisitsByState");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// remainingVisits fixture (backlog #1227): the read side of the
// visit budget above — `remainingVisits(state)` on the same fixed
// budgeted escrow the maxVisitsByState fixture drives (FUNDED
// budget 2, funded once and driven through one milestone round on
// fixed timestamps, so FUNDED is visited 2 of 2 and the timed
// fixture stays at FUNDED with 3 entries). Hand-pinned
// expectations — written from the documented remaining semantics
// in src/stateMachine.ts (`Math.max(0, budget -
// _stateVisitCount(state))`, so it reaches 0 exactly when dispatch
// would throw `state visit budget exhausted: …` naming the same
// numbers; a state with no budget configured reads `Infinity`,
// unlimited is not uncounted; the initial visit already counts, so
// a budget of 1 on an already-passed state reads 0), cross-checked
// against test/remainingVisits.test.ts, never derived by calling
// `remainingVisits` itself:
//   - the timed fixture reads 0 for FUNDED (2 of 2 spent) and
//     Infinity for the unbudgeted MILESTONE_SUBMITTED — one timed
//     pass is one read of each, no dispatch in the loop, the
//     fixture shared across iterations because the read is pure;
//   - outside the timed loop, a fresh budgeted escrow steps down
//     2 -> 1 -> 0 as FUND spends the first FUNDED visit and one
//     milestone round spends the second, with visitCount stepping
//     0 -> 1 -> 2 in lockstep;
//   - at 0, the next re-entry throws exactly
//     MAX_VISITS_EXHAUSTED_ERROR and leaves the remaining at 0
//     (never negative), the state, and the history untouched;
//   - an escrow constructed without maxVisitsByState reads
//     Infinity for FUNDED even after three milestone rounds
//     (visitCount 4), and for every unbudgeted state;
//   - a budget of 1 on the already-passed CREATED state reads 0
//     at construction, and a FUNDED budget of 1 reads 1 before
//     FUND and 0 after;
//   - a toJSON()/fromJSON() round-trip of the timed fixture keeps
//     the budget and the used count: the restored escrow reads 0
//     with a byte-identical history, and its next re-entry still
//     throws the same pinned error with the remaining at 0.
// Fixed timestamps, no network, no randomness, no wall clock.
// ---------------------------------------------------------------------
const REMAINING_VISITS_FUNDED_EXPECTED = 0;
const remainingVisitsEscrow = runVisitBudgetRound();
function checkRemainingVisits(where: string): void {
  // One measured op is exactly one `remainingVisits("FUNDED")`
  // call plus one `remainingVisits("MILESTONE_SUBMITTED")` call
  // (the unbudgeted-state Infinity read); the step-down /
  // exhaustion / snapshot probes live outside the timed loop.
  const funded = remainingVisitsEscrow.remainingVisits("FUNDED");
  const unbudgeted =
    remainingVisitsEscrow.remainingVisits("MILESTONE_SUBMITTED");
  if (
    funded !== REMAINING_VISITS_FUNDED_EXPECTED ||
    unbudgeted !== Infinity
  ) {
    throw new Error(
      `benchmark ${where} failed: remainingVisits reads ${funded}/${unbudgeted} (expected ${REMAINING_VISITS_FUNDED_EXPECTED}/Infinity)`,
    );
  }
}
// Fixture validation (outside the timed loop): the timed escrow is
// the spent 2-of-2 shape — FUNDED, 3 entries, visitCount 2 — and
// reads 0 for FUNDED, Infinity for the unbudgeted states.
if (
  remainingVisitsEscrow.state !== "FUNDED" ||
  remainingVisitsEscrow.history.length !== 3 ||
  remainingVisitsEscrow.visitCount("FUNDED") !== MAX_VISITS_BUDGET ||
  remainingVisitsEscrow.remainingVisits("CREATED") !== Infinity
) {
  throw new Error(
    "benchmark fixture failed: remainingVisits fixture shape",
  );
}
checkRemainingVisits("fixture");
// Pure-read check (outside the timed loop): two reads agree and
// the history is byte-identical before and after a call.
{
  const historyBefore = historyToNdjson(remainingVisitsEscrow.history);
  const first = remainingVisitsEscrow.remainingVisits("FUNDED");
  const second = remainingVisitsEscrow.remainingVisits("FUNDED");
  if (
    first !== REMAINING_VISITS_FUNDED_EXPECTED ||
    second !== REMAINING_VISITS_FUNDED_EXPECTED ||
    remainingVisitsEscrow.state !== "FUNDED" ||
    historyToNdjson(remainingVisitsEscrow.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits moved the escrow",
    );
  }
}
// Step-down probe (outside the timed loop): the remaining steps
// down 2 -> 1 -> 0 as visits are spent, with visitCount in
// lockstep.
{
  const probe = new Escrow("BENCH-REMAINING-VISITS-STEP", {
    maxVisitsByState: { FUNDED: MAX_VISITS_BUDGET },
  });
  if (
    probe.remainingVisits("FUNDED") !== 2 ||
    probe.visitCount("FUNDED") !== 0
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits step-down at construction",
    );
  }
  probe.dispatch("FUND", undefined, MAX_VISITS_FUND_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  if (
    probe.remainingVisits("FUNDED") !== 1 ||
    probe.visitCount("FUNDED") !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits step-down after FUND",
    );
  }
  probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  probe.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
    at: new Date(BASE_MS + 2000).toISOString(),
  });
  if (
    probe.remainingVisits("FUNDED") !== 0 ||
    probe.visitCount("FUNDED") !== 2 ||
    probe.state !== "FUNDED" ||
    probe.history.length !== 3
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits step-down after one round",
    );
  }
}
// Exhaustion probe (outside the timed loop): at 0 remaining, the
// next re-entry throws the pinned budget error and leaves the
// remaining at 0, the state, and the history untouched.
{
  const probe = runVisitBudgetRound();
  const historyBefore = historyToNdjson(probe.history);
  probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 3000).toISOString(),
  });
  let budgetError = "";
  try {
    probe.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
      at: new Date(BASE_MS + 4000).toISOString(),
    });
  } catch (err) {
    budgetError = err instanceof Error ? err.message : String(err);
  }
  if (
    budgetError !== MAX_VISITS_EXHAUSTED_ERROR ||
    probe.remainingVisits("FUNDED") !== 0 ||
    probe.visitCount("FUNDED") !== MAX_VISITS_BUDGET ||
    probe.state !== "MILESTONE_SUBMITTED" ||
    probe.history.length !== 4 ||
    historyToNdjson(probe.history.slice(0, 3)) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits exhaustion mismatch",
    );
  }
}
// Unbudgeted probe (outside the timed loop): no budget configured,
// three full milestone rounds run unimpeded and the remaining
// stays Infinity while the used count still steps.
{
  const unbudgeted = new Escrow("BENCH-REMAINING-VISITS-UNBUDGETED");
  unbudgeted.dispatch("FUND", undefined, MAX_VISITS_FUND_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  for (let round = 0; round < 3; round += 1) {
    unbudgeted.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      at: new Date(BASE_MS + (round * 2 + 1) * 1000).toISOString(),
    });
    unbudgeted.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
      at: new Date(BASE_MS + (round * 2 + 2) * 1000).toISOString(),
    });
  }
  if (
    unbudgeted.state !== "FUNDED" ||
    unbudgeted.visitCount("FUNDED") !== 4 ||
    unbudgeted.history.length !== 7 ||
    unbudgeted.remainingVisits("FUNDED") !== Infinity ||
    unbudgeted.remainingVisits("MILESTONE_SUBMITTED") !== Infinity
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits unbudgeted mismatch",
    );
  }
}
// Already-passed-state probe (outside the timed loop): a budget
// of 1 on CREATED reads 0 at construction — the initial visit
// already spent it — and a FUNDED budget of 1 reads 1 before FUND
// and 0 after.
{
  const created = new Escrow("BENCH-REMAINING-VISITS-CREATED", {
    maxVisitsByState: { CREATED: 1 },
  });
  if (
    created.remainingVisits("CREATED") !== 0 ||
    created.visitCount("CREATED") !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits already-passed CREATED",
    );
  }
  const fundedOne = new Escrow("BENCH-REMAINING-VISITS-FUNDED-ONE", {
    maxVisitsByState: { FUNDED: 1 },
  });
  if (fundedOne.remainingVisits("FUNDED") !== 1) {
    throw new Error(
      "benchmark fixture failed: remainingVisits single-budget before FUND",
    );
  }
  fundedOne.dispatch("FUND", undefined, MAX_VISITS_FUND_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  if (fundedOne.remainingVisits("FUNDED") !== 0) {
    throw new Error(
      "benchmark fixture failed: remainingVisits single-budget after FUND",
    );
  }
}
// Snapshot probe (outside the timed loop): a toJSON()/fromJSON()
// round-trip keeps the budget and the used count, and the restored
// escrow still refuses the third re-entry with the same error and
// the remaining at 0.
{
  const restored = Escrow.fromJSON(remainingVisitsEscrow.toJSON());
  if (
    restored.state !== "FUNDED" ||
    restored.visitCount("FUNDED") !== MAX_VISITS_BUDGET ||
    restored.history.length !== 3 ||
    restored.remainingVisits("FUNDED") !== 0 ||
    restored.remainingVisits("MILESTONE_SUBMITTED") !== Infinity ||
    historyToNdjson(restored.history) !==
      historyToNdjson(remainingVisitsEscrow.history)
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits snapshot mismatch",
    );
  }
  restored.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 3000).toISOString(),
  });
  const historyBefore = historyToNdjson(restored.history);
  let budgetError = "";
  try {
    restored.dispatch("PARTIAL_RELEASE", undefined, MAX_VISITS_TRANCHE, {
      at: new Date(BASE_MS + 4000).toISOString(),
    });
  } catch (err) {
    budgetError = err instanceof Error ? err.message : String(err);
  }
  const stateAfterReject: string = restored.state;
  if (
    budgetError !== MAX_VISITS_EXHAUSTED_ERROR ||
    restored.remainingVisits("FUNDED") !== 0 ||
    stateAfterReject !== "MILESTONE_SUBMITTED" ||
    historyToNdjson(restored.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: remainingVisits snapshot budget mismatch",
    );
  }
}

function benchRemainingVisits(): number {
  const ops = measure(() => {
    checkRemainingVisits("self-check");
  }, ITERATIONS);
  // Post-loop validation (outside the timed loop): the fixture is
  // a pure read, so it still reads the pinned 0 / Infinity —
  // re-run the check to prove the timed loop moved nothing.
  checkRemainingVisits("self-check");
  return ops;
}


// ---------------------------------------------------------------------
// expectedSeq fixture: an escrow driven on fixed timestamps to
// MILESTONE_SUBMITTED — FUND of the golden 10,630 at BASE,
// SUBMIT_MILESTONE at BASE + 1s (2 entries, the guard armed at
// seq 2). Hand-pinned expectations — written from the documented
// guard semantics in src/stateMachine.ts (expectedSeq asserts the
// current history length and is checked before every other
// dispatch validation; a mismatch throws the pinned conflict
// error and changes nothing; a non-integer or negative value
// throws the pinned configuration error), cross-checked against
// test/expectedSeq.test.ts, never derived by calling the guarded
// dispatch itself:
//   - the timed VERIFY_PASS with expectedSeq 2 at BASE + 2s
//     returns VERIFIED, the history grows by exactly one entry
//     (2 -> 3), and the appended entry is seq 3 / VERIFY_PASS /
//     MILESTONE_SUBMITTED -> VERIFIED at BASE + 2s;
//   - outside the timed loop, a stale expectedSeq 1 on the
//     2-entry escrow throws exactly EXPECTED_SEQ_CONFLICT_ERROR
//     and leaves state (MILESTONE_SUBMITTED) and history
//     (2 entries, entry for entry via the canonical NDJSON
//     serializer) unchanged;
//   - an empty-history escrow advances with expectedSeq 0
//     (FUND of the golden deposit at BASE -> FUNDED, 1 entry);
//   - illegal values -1 and 1.5 throw exactly their pinned
//     configuration errors and append nothing;
//   - a dispatch without expectedSeq keeps the pre-guard
//     behavior (the same VERIFY_PASS advances to VERIFIED).
// The guarded escrow is rebuilt on every iteration because
// dispatch mutates it; the rebuild cost is inside the timed
// region. Fixed timestamps, no network, no randomness, no wall
// clock.
// ---------------------------------------------------------------------
function buildExpectedSeqEscrow(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  return escrow;
}

function checkExpectedSeqAdvance(escrow: Escrow, where: string): void {
  const last = escrow.history[escrow.history.length - 1]!;
  if (
    escrow.state !== "VERIFIED" ||
    escrow.history.length !== 3 ||
    last.seq !== 3 ||
    last.event !== "VERIFY_PASS" ||
    last.from !== "MILESTONE_SUBMITTED" ||
    last.to !== "VERIFIED" ||
    last.at !== new Date(BASE_MS + 2000).toISOString()
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

function runExpectedSeqDispatch(): Escrow {
  const escrow = buildExpectedSeqEscrow("BENCH-EXPECTED-SEQ");
  const beforeLength = escrow.history.length;
  const state = escrow.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
    expectedSeq: 2,
  });
  if (
    state !== "VERIFIED" ||
    beforeLength !== 2 ||
    escrow.history.length !== beforeLength + 1
  ) {
    throw new Error("benchmark self-check failed: expectedSeq");
  }
  return escrow;
}

// Outside the timed loop: a stale expectedSeq throws the pinned
// conflict error and leaves no residue.
{
  const stale = buildExpectedSeqEscrow("BENCH-EXPECTED-SEQ-STALE");
  const historyBefore = historyToNdjson(stale.history);
  let conflictError = "";
  try {
    stale.dispatch("VERIFY_PASS", undefined, undefined, {
      at: new Date(BASE_MS + 2000).toISOString(),
      expectedSeq: 1,
    });
  } catch (err) {
    conflictError = err instanceof Error ? err.message : String(err);
  }
  if (
    conflictError !== EXPECTED_SEQ_CONFLICT_ERROR ||
    stale.state !== "MILESTONE_SUBMITTED" ||
    stale.history.length !== 2 ||
    historyToNdjson(stale.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: expectedSeq stale conflict mismatch",
    );
  }
}
// Outside the timed loop: expectedSeq 0 advances an empty history.
{
  const empty = new Escrow("BENCH-EXPECTED-SEQ-EMPTY");
  const state = empty.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
    expectedSeq: 0,
  });
  const only = empty.history[0]!;
  if (
    state !== "FUNDED" ||
    empty.history.length !== 1 ||
    only.seq !== 1 ||
    only.event !== "FUND" ||
    only.from !== "CREATED" ||
    only.to !== "FUNDED" ||
    only.amount !== DEPOSIT_AMOUNT ||
    only.at !== new Date(BASE_MS).toISOString()
  ) {
    throw new Error(
      "benchmark fixture failed: expectedSeq empty-history mismatch",
    );
  }
}
// Outside the timed loop: illegal expectedSeq values throw their
// pinned configuration errors and append nothing.
{
  const illegal = buildExpectedSeqEscrow("BENCH-EXPECTED-SEQ-ILLEGAL");
  const historyBefore = historyToNdjson(illegal.history);
  let negError = "";
  try {
    illegal.dispatch("VERIFY_PASS", undefined, undefined, {
      at: new Date(BASE_MS + 2000).toISOString(),
      expectedSeq: -1,
    });
  } catch (err) {
    negError = err instanceof Error ? err.message : String(err);
  }
  let fracError = "";
  try {
    illegal.dispatch("VERIFY_PASS", undefined, undefined, {
      at: new Date(BASE_MS + 2000).toISOString(),
      expectedSeq: 1.5,
    });
  } catch (err) {
    fracError = err instanceof Error ? err.message : String(err);
  }
  if (
    negError !== EXPECTED_SEQ_ILLEGAL_NEG_ERROR ||
    fracError !== EXPECTED_SEQ_ILLEGAL_FRAC_ERROR ||
    illegal.state !== "MILESTONE_SUBMITTED" ||
    illegal.history.length !== 2 ||
    historyToNdjson(illegal.history) !== historyBefore
  ) {
    throw new Error(
      "benchmark fixture failed: expectedSeq illegal-value mismatch",
    );
  }
}
// Outside the timed loop: no expectedSeq, pre-guard behavior.
{
  const unguarded = buildExpectedSeqEscrow("BENCH-EXPECTED-SEQ-UNGUARDED");
  const state = unguarded.dispatch("VERIFY_PASS", undefined, undefined, {
    at: new Date(BASE_MS + 2000).toISOString(),
  });
  if (state !== "VERIFIED") {
    throw new Error(
      "benchmark fixture failed: expectedSeq unguarded mismatch",
    );
  }
  checkExpectedSeqAdvance(unguarded, "expectedSeq unguarded fixture");
}
// Pre-check outside timing: the timed shape itself is correct.
checkExpectedSeqAdvance(runExpectedSeqDispatch(), "expectedSeq fixture");

function benchExpectedSeq(): number {
  return measure(() => {
    // Fresh guarded escrow per iteration: dispatch mutates the
    // escrow, so no guarded escrow can be reused across calls.
    // The fixture rebuild cost is inside the timed region.
    // Per-iteration self-check: state, history length, and the
    // appended VERIFY_PASS entry pinned field for field (see
    // the fixture above).
    checkExpectedSeqAdvance(runExpectedSeqDispatch(), "expectedSeq");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Idempotency-key dispatch fixture: the payments hot path a
// webhook-driven dispatcher actually hammers — every dispatch
// carries an idempotency key, so the dedupe lookup runs on every
// call, hit or miss. Hand-written expectations — written out here
// from the dispatch idempotency contract in src/stateMachine.ts
// (a seen key with the same fingerprint returns the current state
// as a pure no-op with no history append; the key is bound to the
// dispatch it first executed — event + actor + amount +
// settlementRef + refundRef + splitCents + evidence, with `at`,
// `expectedSeq`, and `note` excluded — so the same key under a
// different fingerprint throws a dispatch conflict instead of
// silently no-op'ing; the key is recorded only alongside a
// successful append; a failed dispatch consumes no key),
// cross-checked against test/idempotency.test.ts and
// test/idempotencyFingerprint.test.ts, never derived by calling
// the timed path itself:
//   - FUND of the golden 10,630 with a fresh key k1 at BASE ->
//     FUNDED, history holds exactly 1 entry (seq 1, FUND,
//     CREATED -> FUNDED, amount 10,630, at BASE);
//   - the same FUND with the same key k1 again -> returns the
//     same state FUNDED, history still holds exactly 1 entry:
//     the duplicate is a pure no-op (no seq advance);
//   - SUBMIT_MILESTONE with a fresh key k2 at BASE + 1s ->
//     MILESTONE_SUBMITTED, history holds exactly 2 entries,
//     the appended entry pinned field for field (seq 2,
//     SUBMIT_MILESTONE, FUNDED -> MILESTONE_SUBMITTED, at
//     BASE + 1s), and the hash chain verifies.
// The escrow is rebuilt on every iteration because dispatch
// mutates it; the rebuild cost is inside the timed region.
// Fixed timestamps, no network, no randomness, no wall clock.
// ---------------------------------------------------------------------
interface IdempotencyKeyRun {
  escrow: Escrow;
  firstState: EscrowState;
  dupState: EscrowState;
  historyLengthAfterHit: number;
  finalState: EscrowState;
}

function runIdempotencyKeyDispatch(): IdempotencyKeyRun {
  const escrow = new Escrow("BENCH-IDEMPOTENCY-KEY");
  const firstState = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    idempotencyKey: "bench-idem-k1",
    at: new Date(BASE_MS).toISOString(),
  });
  const dupState = escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    idempotencyKey: "bench-idem-k1",
    at: new Date(BASE_MS + 500).toISOString(),
  });
  const historyLengthAfterHit = escrow.history.length;
  const finalState = escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    idempotencyKey: "bench-idem-k2",
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  return { escrow, firstState, dupState, historyLengthAfterHit, finalState };
}

function checkIdempotencyKeyDispatch(
  run: IdempotencyKeyRun,
  where: string,
): void {
  const last = run.escrow.history[run.escrow.history.length - 1]!;
  if (
    run.firstState !== "FUNDED" ||
    run.dupState !== run.firstState ||
    run.historyLengthAfterHit !== 1 ||
    run.finalState !== "MILESTONE_SUBMITTED" ||
    run.escrow.state !== "MILESTONE_SUBMITTED" ||
    run.escrow.history.length !== 2 ||
    last.seq !== 2 ||
    last.event !== "SUBMIT_MILESTONE" ||
    last.from !== "FUNDED" ||
    last.to !== "MILESTONE_SUBMITTED" ||
    last.at !== new Date(BASE_MS + 1000).toISOString() ||
    !verifyHistoryChain(run.escrow.history)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Outside the timed loop: a key is bound to the dispatch it first
// executed (backlog #1508) — a SUBMIT_MILESTONE reusing the FUND
// key is a different dispatch, so it throws a dispatch conflict
// instead of no-op'ing, and leaves the history untouched.
{
  const crossEvent = new Escrow("BENCH-IDEMPOTENCY-CROSS");
  crossEvent.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    idempotencyKey: "bench-idem-cross",
    at: new Date(BASE_MS).toISOString(),
  });
  let crossError = "";
  try {
    crossEvent.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      idempotencyKey: "bench-idem-cross",
      at: new Date(BASE_MS + 1000).toISOString(),
    });
  } catch (err) {
    crossError = err instanceof Error ? err.message : String(err);
  }
  if (
    crossError !==
      'dispatch conflict: idempotency key "bench-idem-cross" was already used for FUND, got SUBMIT_MILESTONE' ||
    crossEvent.state !== "FUNDED" ||
    crossEvent.history.length !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: idempotencyKey cross-event mismatch",
    );
  }
}
// Outside the timed loop: a failed dispatch consumes no key —
// the same key retries successfully after the caller fixes the
// input.
const IDEMPOTENCY_KEY_RETRY_AMOUNT_ERROR =
  "amount must be a finite non-negative number";
{
  const retry = new Escrow("BENCH-IDEMPOTENCY-RETRY");
  let amountError = "";
  try {
    retry.dispatch("FUND", undefined, -5, {
      idempotencyKey: "bench-idem-retry",
      at: new Date(BASE_MS).toISOString(),
    });
  } catch (err) {
    amountError = err instanceof Error ? err.message : String(err);
  }
  const retryState = retry.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    idempotencyKey: "bench-idem-retry",
    at: new Date(BASE_MS).toISOString(),
  });
  if (
    amountError !== IDEMPOTENCY_KEY_RETRY_AMOUNT_ERROR ||
    retryState !== "FUNDED" ||
    retry.history.length !== 1
  ) {
    throw new Error(
      "benchmark fixture failed: idempotencyKey failed-dispatch mismatch",
    );
  }
}
// Pre-check outside timing: the timed shape itself is correct.
checkIdempotencyKeyDispatch(runIdempotencyKeyDispatch(), "idempotencyKey fixture");

function benchDispatchIdempotencyKey(): number {
  return measure(() => {
    // Per-iteration self-check: both k1 dispatches return FUNDED,
    // the hit appends nothing (history stays at 1 entry), the
    // k2 SUBMIT_MILESTONE advances to MILESTONE_SUBMITTED with a
    // pinned entry, and the hash chain is intact (see the fixture
    // above).
    checkIdempotencyKeyDispatch(
      runIdempotencyKeyDispatch(),
      "dispatch idempotencyKey",
    );
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// Dispatch rolePolicy RBAC fixture: the gated-arbitration path a
// webhook-driven dispatcher actually hammers — every gated dispatch
// pays the policy lookup and actor comparison before any audit
// append, and a rejected dispatch must leave no trace at all.
// Hand-written expectations — written out here from the RBAC
// contract in src/stateMachine.ts (a policy-listed event requires
// an actor exactly matching one allowlisted name; the check runs
// after the transition-legality check and before any append, so a
// rejected dispatch changes no state, appends no history, and
// consumes no idempotency key), cross-checked against
// test/rolePolicy.test.ts, never derived by calling the timed
// path itself:
//   - FUND of the golden 10,630 at BASE -> FUNDED, history
//     holds exactly 1 entry (seq 1, FUND, CREATED -> FUNDED,
//     amount 10,630, at BASE);
//   - DISPUTE at BASE + 1s -> DISPUTED, history holds exactly
//     2 entries (seq 2, DISPUTE, FUNDED -> DISPUTED, at
//     BASE + 1s);
//   - ARBITRATE_RELEASE with actor "contributor" at BASE + 2s
//     throws the exact error `actor not authorized for
//     ARBITRATE_RELEASE: "contributor" is not in [moderator]`
//     and leaves the history at exactly 2 entries;
//   - ARBITRATE_RELEASE with actor "moderator" at BASE + 2s
//     -> RELEASED, history holds exactly 3 entries, the
//     appended entry pinned field for field (seq 3,
//     ARBITRATE_RELEASE, DISPUTED -> RELEASED, at BASE + 2s,
//     actor "moderator"), and the hash chain verifies.
// The escrow is rebuilt on every iteration because the moderator
// dispatch mutates it to terminal RELEASED; the rebuild cost is
// inside the timed region. Fixed timestamps, no network, no
// randomness, no wall clock.
// ---------------------------------------------------------------------
const ROLE_POLICY_ARBITRATION_ERROR =
  'actor not authorized for ARBITRATE_RELEASE: "contributor" is not in [moderator]';
const ROLE_POLICY_MISSING_ACTOR_ERROR =
  "actor not authorized for ARBITRATE_RELEASE: policy requires an actor in [moderator]";

interface RolePolicyRun {
  escrow: Escrow;
  historyLengthAfterRejection: number;
  arbitratedState: EscrowState;
}

function runRolePolicyDispatch(): RolePolicyRun {
  const escrow = new Escrow("BENCH-ROLE-POLICY", {
    rolePolicy: { ARBITRATE_RELEASE: ["moderator"] },
  });
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("DISPUTE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  let rejectedError = "";
  try {
    escrow.dispatch("ARBITRATE_RELEASE", undefined, undefined, {
      actor: "contributor",
      at: new Date(BASE_MS + 2000).toISOString(),
    });
  } catch (err) {
    rejectedError = err instanceof Error ? err.message : String(err);
  }
  if (rejectedError !== ROLE_POLICY_ARBITRATION_ERROR) {
    throw new Error(
      "benchmark fixture failed: rolePolicy contributor rejection mismatch",
    );
  }
  const historyLengthAfterRejection = escrow.history.length;
  const arbitratedState = escrow.dispatch(
    "ARBITRATE_RELEASE",
    undefined,
    undefined,
    {
      actor: "moderator",
      at: new Date(BASE_MS + 2000).toISOString(),
    },
  );
  return { escrow, historyLengthAfterRejection, arbitratedState };
}

function checkRolePolicyDispatch(run: RolePolicyRun, where: string): void {
  const last = run.escrow.history[run.escrow.history.length - 1]!;
  if (
    run.historyLengthAfterRejection !== 2 ||
    run.arbitratedState !== "RELEASED" ||
    run.escrow.state !== "RELEASED" ||
    run.escrow.history.length !== 3 ||
    last.seq !== 3 ||
    last.event !== "ARBITRATE_RELEASE" ||
    last.from !== "DISPUTED" ||
    last.to !== "RELEASED" ||
    last.at !== new Date(BASE_MS + 2000).toISOString() ||
    last.actor !== "moderator" ||
    !verifyHistoryChain(run.escrow.history)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Pre-check outside timing: the timed shape itself is correct.
checkRolePolicyDispatch(runRolePolicyDispatch(), "rolePolicy fixture");

// Outside the timed loop: an actor-less dispatch on a gated event
// is rejected with the exact policy-requires-an-actor error, leaves
// the history untouched, and the same escrow still arbitrates with
// the allowlisted actor afterwards.
{
  const anonymous = new Escrow("BENCH-ROLE-POLICY-ANON", {
    rolePolicy: { ARBITRATE_RELEASE: ["moderator"] },
  });
  anonymous.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  anonymous.dispatch("DISPUTE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  let anonymousError = "";
  try {
    anonymous.dispatch("ARBITRATE_RELEASE", undefined, undefined, {
      at: new Date(BASE_MS + 2000).toISOString(),
    });
  } catch (err) {
    anonymousError = err instanceof Error ? err.message : String(err);
  }
  const anonymousState = anonymous.dispatch(
    "ARBITRATE_RELEASE",
    undefined,
    undefined,
    {
      actor: "moderator",
      at: new Date(BASE_MS + 2000).toISOString(),
    },
  );
  if (
    anonymousError !== ROLE_POLICY_MISSING_ACTOR_ERROR ||
    anonymous.history.length !== 3 ||
    anonymousState !== "RELEASED" ||
    anonymous.history[2]!.actor !== "moderator"
  ) {
    throw new Error(
      "benchmark fixture failed: rolePolicy missing-actor mismatch",
    );
  }
}

function benchDispatchRolePolicy(): number {
  return measure(() => {
    // Per-iteration self-check: the contributor rejection leaves
    // the history at 2 entries, the moderator dispatch advances
    // to RELEASED with one pinned entry, and the hash chain is
    // intact (see the fixture above).
    checkRolePolicyDispatch(runRolePolicyDispatch(), "dispatch rolePolicy");
  }, ITERATIONS);
}

// ---------------------------------------------------------------------
// dispatchArbitration x rolePolicy fixture: the combination the
// plain arbitration row (#23) and the plain rolePolicy row (#60)
// never exercise together — a threshold-reached 5/9 quorum gating
// an arbitration dispatch that is itself allowlisted to one actor.
// Hand-written expectations — written from the arbitration wiring
// in src/arbitration.ts (quorum gate first, then the escrow's own
// dispatch, which enforces the policy) and the RBAC contract in
// src/stateMachine.ts, cross-checked against
// test/arbitrationRolePolicy.test.ts (backlog #719), never derived
// by calling the timed path itself:
//   - The prefix is built once, outside the timed loop, by driving
//     a real policy-carrying escrow — FUND of the golden 10,630
//     at BASE, then DISPUTE at BASE + 1s — and detaching plain
//     copies, exactly what a persisted audit log looks like
//     (2 entries, ending DISPUTED). A bare history carries no
//     policy, so every rebuild installs it through the
//     `fromHistory` opts; that opts-installation is itself part
//     of the measured path and is stated here, not hidden.
//   - A "contributor" arbitration dispatch at BASE + 2s throws
//     the exact error `actor not authorized for
//     ARBITRATE_RELEASE: "contributor" is not in [moderator]`
//     and leaves the escrow DISPUTED with exactly 2 history
//     entries and the quorum still at 5 approvals.
//   - A "moderator" arbitration dispatch at BASE + 2s then
//     succeeds to RELEASED with exactly one appended entry
//     pinned field for field (seq 3, ARBITRATE_RELEASE,
//     DISPUTED -> RELEASED, at BASE + 2s, actor "moderator",
//     note "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" — no caller note was given) and an
//     intact hash chain.
// The escrow and quorum are rebuilt on every iteration because
// the moderator dispatch mutates the escrow to terminal
// RELEASED; the rebuild cost is inside the timed region.
// Fixed timestamps, no network, no randomness.
// ---------------------------------------------------------------------
const ARBITRATION_ROLE_POLICY: RolePolicy = {
  ARBITRATE_RELEASE: ["moderator"],
};
const ARBITRATION_ROLE_POLICY_ESCROW_ID = "BENCH-ARB-POLICY-001";
const arbitrationRolePolicyPrefix: EscrowHistoryEntry[] = ((): EscrowHistoryEntry[] => {
  const escrow = new Escrow(ARBITRATION_ROLE_POLICY_ESCROW_ID, {
    rolePolicy: ARBITRATION_ROLE_POLICY,
  });
  escrow.dispatch("FUND", undefined, DEPOSIT_AMOUNT, {
    at: new Date(BASE_MS).toISOString(),
  });
  escrow.dispatch("DISPUTE", undefined, undefined, {
    at: new Date(BASE_MS + 1000).toISOString(),
  });
  if (escrow.state !== "DISPUTED" || escrow.history.length !== 2) {
    throw new Error(
      "benchmark fixture failed: arbitration rolePolicy prefix shape",
    );
  }
  return escrow.history.map((e) => ({ ...e }));
})();

interface ArbitrationRolePolicyRun {
  escrow: Escrow;
  quorum: ReturnType<typeof runQuorumToThreshold>;
  historyLengthAfterRejection: number;
  arbitratedState: EscrowState;
}

function runArbitrationRolePolicy(): ArbitrationRolePolicyRun {
  const escrow = Escrow.fromHistory(
    ARBITRATION_ROLE_POLICY_ESCROW_ID,
    arbitrationRolePolicyPrefix.map((e) => ({ ...e })),
    { rolePolicy: ARBITRATION_ROLE_POLICY },
  );
  const quorum = runQuorumToThreshold();
  let rejectedError = "";
  try {
    dispatchArbitration(escrow, quorum, "release", undefined, {
      actor: "contributor",
      at: ARBITRATION_AT,
    });
  } catch (err) {
    rejectedError = err instanceof Error ? err.message : String(err);
  }
  if (rejectedError !== ROLE_POLICY_ARBITRATION_ERROR) {
    throw new Error(
      "benchmark fixture failed: arbitration rolePolicy contributor rejection mismatch",
    );
  }
  const historyLengthAfterRejection = escrow.history.length;
  const arbitratedState = dispatchArbitration(escrow, quorum, "release", undefined, {
    actor: "moderator",
    at: ARBITRATION_AT,
  });
  return { escrow, quorum, historyLengthAfterRejection, arbitratedState };
}

function checkArbitrationRolePolicy(
  run: ArbitrationRolePolicyRun,
  where: string,
): void {
  const last = run.escrow.history[run.escrow.history.length - 1]!;
  if (
    run.historyLengthAfterRejection !== 2 ||
    run.arbitratedState !== "RELEASED" ||
    run.escrow.state !== "RELEASED" ||
    run.escrow.history.length !== 3 ||
    last.seq !== 3 ||
    last.event !== "ARBITRATE_RELEASE" ||
    last.from !== "DISPUTED" ||
    last.to !== "RELEASED" ||
    last.at !== ARBITRATION_AT ||
    last.actor !== "moderator" ||
    last.note !== "quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]" ||
    run.quorum.approvalCount() !== 5 ||
    !run.quorum.hasQuorum() ||
    !verifyHistoryChain(run.escrow.history)
  ) {
    throw new Error(`benchmark self-check failed: ${where}`);
  }
}

// Pre-check outside timing: the timed shape itself is correct.
checkArbitrationRolePolicy(
  runArbitrationRolePolicy(),
  "arbitration rolePolicy fixture",
);

// Outside the timed loop: a below-threshold quorum with an
// unauthorized actor is pinned to the quorum error, never the
// policy error — the quorum gate runs before dispatch is ever
// reached, so the policy is never consulted.
{
  const escrow = Escrow.fromHistory(
    "BENCH-ARB-POLICY-SHORT",
    arbitrationRolePolicyPrefix.map((e) => ({ ...e })),
    { rolePolicy: ARBITRATION_ROLE_POLICY },
  );
  const shortQuorum = createQuorum({
    threshold: QUORUM_THRESHOLD,
    signers: QUORUM_SIGNERS,
    now: () => BASE_MS,
  });
  for (let i = 0; i < QUORUM_THRESHOLD - 1; i++) {
    shortQuorum.approve(QUORUM_SIGNERS[i]!);
  }
  let shortError = "";
  try {
    dispatchArbitration(escrow, shortQuorum, "release", undefined, {
      actor: "contributor",
      at: ARBITRATION_AT,
    });
  } catch (err) {
    shortError = err instanceof Error ? err.message : String(err);
  }
  if (
    shortError !== "arbitration requires quorum: 4/5 approvals" ||
    escrow.state !== "DISPUTED" ||
    escrow.history.length !== 2
  ) {
    throw new Error(
      "benchmark fixture failed: arbitration rolePolicy below-quorum mismatch",
    );
  }
}

function benchDispatchArbitrationRolePolicy(): number {
  return measure(() => {
    // Per-iteration self-check: the contributor arbitration
    // rejection leaves state, history, and quorum untouched,
    // and the moderator arbitration dispatch advances to
    // RELEASED with one pinned entry and an intact hash chain
    // (see the fixture above).
    checkArbitrationRolePolicy(
      runArbitrationRolePolicy(),
      "dispatchArbitration rolePolicy",
    );
  }, ITERATIONS);
}

console.log("escrow-state-machine-ts benchmark");
console.log(`Node: ${process.version} on ${process.platform}/${process.arch}`);
console.log(`CPU: ${cpus()[0]?.model ?? "unknown"}`);
console.log(
  "Fixture: one escrow, full CREATED -> RELEASED lifecycle (4 hash-chained audit entries), golden deposit 10630; settlement webhook HMAC-SHA256 with fixed secret/timestamp/eventId; batch of 4 settlement-report inputs (released/refunded/released, 4 entries each, plus 1 mismatched input expected to land as a per-item error); settlement batch summary over that batch's 4 pre-built results (3 reports + 1 error); settlement batch webhooks over that same batch (3 signed webhooks with distinct deterministic eventIds bench-batch-event-1..3 plus the 1 forwarded per-item error); NDJSON text exported from a fixed 8-entry staged-funding history (5 FUND dispatches summing to 10630, then milestone/verify/release); quorum of 9 signers with threshold 5 on a fixed injected clock, approved one vote at a time to the threshold; settlement webhook fan-out to 4 endpoints through a fake global fetch (immediate 200, no network); settlement webhook fan-out x dedupe receiver flow (one measured op = two fan-outs of the same fresh eventId to 4 endpoints through a fake global fetch, immediate 200, no network: the first fan-out delivers 4 with every endpoint's copy verifying under its own secret and recording as a first sighting in that endpoint's own dedupe, the redelivery delivers 4 again, verifies again, and reports duplicate on all four dedupes); settlement webhook fan-out x secrets-rotation verify x dedupe receiver flow (one measured op = two fan-outs of the same fresh eventId to 4 rotation endpoints through a fake global fetch, immediate 200, no network, plus one tampered-copy probe per endpoint: the first fan-out delivers 4 with every endpoint's copy verifying under its own [new, old] candidate list — signed under the old secret, so one failed HMAC trial before the match — and recording as a first sighting in that endpoint's own dedupe, the redelivery delivers 4 again, verifies again, and reports duplicate on all four dedupes, and each tampered copy fails verification and records nothing, proven by each tampered id still recording as new afterwards); settlement webhook single-target delivery (deliverSettlementWebhook to 1 fixed endpoint through a fake global fetch — immediate 200, no network, backoffMs 0 — checked for result {status: 200, attempts: 1}, exactly one captured call, and a captured X-Signature equal to the buildSettlementWebhook signature and verifiable over the captured body on every iteration, with a persistent-500 retry-exhaustion error — failed after 3 attempts at retries 2 — pinned once outside the timed loop); settlement webhook Ed25519 fan-out (deliverSettlementWebhookToMany to 3 fixed endpoints through a fake global fetch — immediate 200, no network: two endpoints carry the pinned Ed25519 signingKey, the third carries both a secret and a signingKey, so every iteration pins delivered 2 / failed 1 with the bad endpoint at 0 attempts and the pinned mutual-exclusion error, exactly two captured calls with byte-identical bodies, and each captured ed25519= signature verifying over its body under the pinned public key with the pinned X-Key-Id header); settlement webhook fan-out per-endpoint `timeoutMs` override (deliverSettlementWebhookToMany to 3 endpoints — one hanging under a pinned 10 ms per-endpoint timeoutMs override, two answering 200 under the call-level 5000 ms — through a fake global fetch, no network, result order and per-endpoint outcomes checked on every iteration, with the illegal 0 override and no-override shapes pinned once outside the timed loop); settlement event dedupe duplicate hits cycling over 1,000 pre-recorded eventIds under a fixed injected clock; settlement event dedupe read-only probe (SettlementEventDedupe.has) over a fixed capacity-3 dedupe with 2 pre-recorded ids under a fixed injected clock (60-second TTL), one measured op probing one of the three states in rotation — a live hit, an unseen id, and an id read exactly one TTL after its first sighting — self-checked per iteration for the verdict, with the probe's non-consumption and unmoved stats pinned outside the timed loop; settlement event dedupe restore from a 1,000-entry JSON-round-tripped snapshot under a fixed injected clock (all entries live at load, default TTL and capacity, observability counters restarting at zero); settlement event dedupe snapshot export from a 1,001-entry dedupe (1,000 live ids plus one entry aged exactly to its TTL boundary, so it is excluded) under a stepped fixed injected clock, checked entry for entry against hand-pinned expectations on every iteration, with a detached-copy mutation and the empty-store export pinned once outside the timed loop; settlement event dedupe clear (SettlementEventDedupe.clear) over a fresh 1,000-id dedupe rebuilt on every iteration under a fixed injected clock (1,000 first sightings plus 1 duplicate hit before the clear, so the reported numbers include the fixture-rebuild cost — prefill plus clear), self-checked on every iteration for an all-zero size and stats right after the clear and the first id recording as a new event again, with an empty-dedupe clear no-op check outside the timed loop; settlement event dedupe stats (SettlementEventDedupe.stats) over a fixed 7-record dedupe under an injectable clock that advances only during fixture construction (60-second TTL, capacity 6 — one id LRU-evicted during construction and one id expired at the stats instant, 5 live ids), self-checked on every iteration for the hand-pinned snapshot {size: 5, hits: 1, misses: 7, evictions: 1} where size counts only the live ids, with a detached-copy mutation check and an empty-dedupe all-zero check outside the timed loop; Escrow.fromHistory replay over the same detached 4-entry history, self-checked per iteration for the rebuilt id and state and the full history entry for entry (hashes included, compared field-wise and through the canonical NDJSON serializer, because rehydration normalizes entry key order), with a detached tampered copy (FUND amount altered from 10630 to 10631) rejected with the hash-chain error outside the timed loop; standalone replay(history) over the fixed 8-entry staged-funding history (5 FUND dispatches summing to 10630, then milestone/verify/release), self-checked per iteration for the RELEASED final state, with the empty-log CREATED shape, the 7-entry VERIFIED prefix, and a detached tampered copy (second FUND amount altered from 300 to 301) rejected with the hash-chain error pinned once outside the timed loop; watchdog screening over a fixed mixed batch of 100 escrows (40 hand-counted expired, 70 hand-counted stale under FUNDED 7d / MILESTONE_SUBMITTED 30d budgets) at a fixed screening instant, plus stuck-escrow screening over a second fixed mixed batch of 40 escrows (10 hand-counted stuck DISPUTED, 25 expirable-overdue, 5 not yet overdue) at the same instant; watchdog execution (expireOverdueEscrows / actOnStaleEscrows with an EXPIRE-dispatch action) over fresh rebuilds of that same 100-escrow batch on every iteration because the executors mutate their inputs (40 of 40 expire attempts and 70 of 70 stale actions succeed — both selected states carry an EXPIRE edge); watchdog stale-action x subscribe (actOnStaleEscrows with an EXPIRE-dispatch action over fresh rebuilds of that same 100-escrow batch, one collecting listener subscribed to every escrow, 70 actions and exactly 70 notifications, each carrying the appended EXPIRE entry field for field against history and the report entry, with a notify-only zero-notification shape and an unsubscribe-before-the-executor zero-notification shape pinned outside the timed loop); quorum snapshot restore from a persisted (JSON round-tripped) snapshot of the 9-signer / threshold-5 quorum carrying 7 recorded approvals; settleRelease netting over 4 fixed representative inputs (golden 10630 at 500 bps, 1000 at 500 bps with 100 credits, large gross 1000000 at 250 bps with 1250.25 credits, rounding edge 10 at 125 bps) checked against hand-computed proFee/net on every iteration; partial-release settlement netting over 4 fixed inputs (the golden 10630 split in two tranches — 4252 of 10630, then the remaining 6378 in full, both at 500 bps — plus a mid-size 500-of-2000 release with 25 credits and a 10-at-125-bps rounding edge) checked against hand-computed proFee/net/remaining on every iteration, with the two tranches' fees summing to the single-release fee 531.50 and their nets to 10098.50, and released-over-gross plus negative inputs pinned once outside the timed loop to throw their exact errors; cumulative partial-release settlement over 4 fixed batches (the golden 10630 in one batch [4252, 6378] at 500 bps, a mid-size 2000 batch with 25 referral credits, a large 1000000 batch at 250 bps with 1250.25 credits, and a 10-at-125-bps rounding edge) checked against hand-computed per-tranche fee/net/remaining and batch totals on every iteration, with the golden batch's tranches re-checked against the single settlePartialRelease helper and its totals against the single-release split, and the [600, 600]-against-1000 over-pay pinned once outside the timed loop to throw the exact cumulative error; parseRetryAfter over a fixed 11-value corpus (delay-seconds, fractional and whitespace-padded values, zero, future and past HTTP-dates, signed numbers, a garbage string, null and undefined) against one injected fixed now, every result checked against hand-pinned expectations on every iteration; depositAmountFromHistory over a fixed 4-shape corpus (a single FUND of the golden 10630, a two-FUND top-up sequence summing to 12630, a FUND recorded without an amount, and an empty no-FUND history) checked against hand-pinned totals and exact fail-fast error messages on every iteration; renderReport rendering of the fixed golden released report (deposit 10630, released via VERIFY_PASS -> RELEASE, 4 party rows) checked against hand-written expected lines (header/outcome, deposit formula, creator net row) on every iteration; renderReport rendering of the fixed refunded and expired reports (each carrying the full deposit refunded, sponsor inflow = outflow = 10630 and every party net 0 — the refunded report over a 4-entry FUND/SUBMIT_MILESTONE/DISPUTE/ARBITRATE_REFUND history with no releasePath, the expired report over a 2-entry FUND/EXPIRE history — both rendered texts checked against hand-written expected lines — header, outcome, deposit formula, sponsor + creator rows, balanced totals, Audit window line — with the released-only oracle-fee note line pinned absent, on every iteration); allowedEvents over all 8 states of the transition table (one pass = every state queried once in declaration order — CREATED, FUNDED, MILESTONE_SUBMITTED, VERIFIED, DISPUTED, RELEASED, REFUNDED, EXPIRED — with each result checked against its hand-pinned expected event list in declaration order, the three terminal states expecting the empty list) on every iteration; calculateDeposit over a fixed 3-shape corpus (the golden vector pool 10000 / base 600 / complexity 1.0 / loyalty 30 / oracle 60 -> deposit 10630, a complexity 1.5 case -> deposit 6190, and a large-pool 1000000 case -> deposit 1005375) checked against hand-computed adjustedBaseFee and deposit expectations on every iteration; arbitration dispatch (dispatchArbitration with outcome \"refund\", rebuilding a DISPUTED escrow from its fixed 2-entry history prefix via Escrow.fromHistory and a threshold-reached 5/9 quorum via createQuorum on every iteration — rebuild cost inside the timed region — pinned to a fixed audit timestamp, checked for the REFUNDED terminal state, exactly one appended ARBITRATE_REFUND entry, and its \"quorum 5/5\" note on every iteration; dispatchArbitration requireVerifiedApprovals (dispatchArbitration with outcome \"refund\" and { requireVerifiedApprovals: true } over the same rebuilt DISPUTED escrow, but a mixed 5/9 quorum — dao-1..dao-5 voting with pre-signed Ed25519 votes and dao-6..dao-7 voting with plain approve() claims, so the plain count reads 7/5 while the verified count reads exactly 5/5 — rebuild cost inside the timed region — pinned to the same fixed audit timestamp, checked for the REFUNDED terminal state, exactly one appended ARBITRATE_REFUND entry, and a note listing only the verified signers (\"quorum 5/5 [dao-1, dao-2, dao-3, dao-4, dao-5]\"), with a verified-short twin (4 verified, plain still 6/5) pinned once outside the timed loop to the exact \"arbitration requires quorum: 4/5 verified approvals\" error with the escrow untouched, and the same twin pinned to pass the plain gate, proving the refusal came from the verified gate); isOverdue over a fixed 4-case corpus (past-deadline FUNDED, future-deadline FUNDED, deadline-less FUNDED, and past-deadline terminal RELEASED escrows) checked against hand-pinned booleans (true/false/false/false) against one injected fixed now on every iteration; assertNonNegativeMoney over a fixed legal corpus (0, 0.01, the golden 10630, and 1000000.25) checked to pass without throwing on every iteration, with the illegal corpus (negative, NaN, Infinity, -Infinity, a numeric string, undefined, and null — each throwing the exact message \"amount must be a finite non-negative number\") asserted once outside the timed loop and never timed); transitionTableJson (fixed no-arg transition-table JSON export, parsed back and checked against hand-pinned expectations — 19 edges, first CREATED/FUND/FUNDED, release edge VERIFIED/RELEASE/RELEASED at index 13, last DISPUTED/ARBITRATE_SPLIT/RELEASED, per-edge key order from,event,to, and a single trailing newline — on every iteration); stateDiagram (fixed no-arg Mermaid rendering, checked against hand-pinned expectations — 26 lines, all 19 edge lines written out in full in declaration order, the start line pinning CREATED, the 3 terminal lines RELEASED/REFUNDED/EXPIRED, and all 8 states present — on every iteration); readmeDiagramInSync (fixed no-arg README diagram sync check — reads only this repo's README.md, regenerates the diagram, and checks the exact block is embedded, checked against the hand-pinned expectation true on every iteration); subscribe (full lifecycle, 1 collecting listener) over the same full 4-dispatch lifecycle on a fresh escrow per iteration, self-checked per iteration against the hand-written (event, from, to) sequence and the escrow's own history entry for entry, with unsubscribe and throwing-listener isolation checks outside the timed loop; subscribe onError error routing (1 pinned throwing listener + collecting onError) over a fixed 3-dispatch short chain (FUND, SUBMIT_MILESTONE, VERIFY_PASS to VERIFIED) on a fresh escrow per iteration, self-checked per iteration that every dispatch succeeded, the history holds exactly 3 entries, and the reports match the hand-pinned expectations report for report (pinned message plus event / from / to context, first report FUND CREATED -> FUNDED), with a throwing-onError-swallowed probe and a non-function onError pinned to its exact rejection message outside the timed loop; hash-chain verification (verifyHistoryChain) over the same fixed 4-entry history, self-checked per iteration for the genesis link (the first entry's prevHash is GENESIS_PREV_HASH) and every successor link (each entry's prevHash equals its predecessor's hash), with a detached tampered copy (the middle SUBMIT_MILESTONE entry gaining a note it never carried) returning false outside the timed loop; snapshot round-trip (Escrow.fromJSON restoring the fixed toJSON snapshot of the same full lifecycle escrow carrying the fixed deadline 2026-01-31T00:00:00.000Z, checked on every iteration for the restored id, state, and deadline and the full history entry for entry — hash chain included — and for a re-export identical to the source snapshot, with the serialized snapshot text additionally restored unchanged after a JSON.parse/stringify round-trip once outside the timed loop); standalone history parsing (parseEscrowHistory over the JSON-serialized text of that same fixed 4-entry RELEASED history, parsed back from the text and validated standalone — no Escrow instance — on every iteration, checked entry for entry against the original history, hash / prevHash chain included, field-wise and through the canonical NDJSON serializer, with a detached tampered text — the middle SUBMIT_MILESTONE entry's note rewritten and re-serialized — rejected with the exact hash-chain error once outside the timed loop and the original text still parsing afterwards); single-step transition dispatch (benchTransition restoring the fixed FUNDED snapshot — 1 FUND entry, golden 10630 at the base instant — on every iteration and dispatching one SUBMIT_MILESTONE step pinned at BASE + 1s, checked on every iteration for the one-step state advance FUNDED -> MILESTONE_SUBMITTED, exactly one appended entry, and a gap-free seq continuation, with an exhaustive pure-transition check over all 8 states x 12 events — 19 legal edges returning their hand-pinned targets, every other pair throwing the exact invalid-transition message, including the illegal RELEASE dispatch from FUNDED — asserted once outside the timed loop); transitionTable (fixed no-arg pure transition-table object construction, checked against hand-pinned 19 edges in declaration order on every iteration, spot-checked against the transitionTableJson edge set via the shared pinned first / release / last edges, with the full edge set compared to the parsed JSON edge set and a pinned non-existent CREATED/RELEASE/RELEASED edge confirmed absent exhaustively once outside the timed loop); deadline write cycle (setDeadline + clearDeadline on one shared FUNDED escrow — set via a Date to 2026-01-31 and read back pinned, overwritten via a string to 2026-05-01 and read back pinned, then cleared to undefined so the escrow returns to its initial deadline-less state for the next iteration, with state and history checked unchanged on every iteration, and, outside the timed loop, illegal-input rejection — invalid deadline: not-a-date and invalid deadline: Invalid Date — pinned to leave any stored value untouched, non-canonical input pinned to its normalized canonical form, and a terminal RELEASED probe pinned to store a past deadline yet never judge overdue); quorum revoke cycle (fresh 5/9 quorum on a fixed injected clock — approve dao-1..dao-5 to the threshold, revoke dao-3 to drop to 4/5 below the threshold, then re-approve dao-3 to return to 5/5, with approvalCount/hasQuorum/approvals checked against hand-pinned expectations at every stage and the re-approved signer returning last in approvals order, and unknown-signer / not-approved revoke rejections — unknown quorum signer: \"mallory\" and cannot revoke: signer \"dao-6\" has not approved — pinned once outside the timed loop); quorum snapshot export (snapshot() over the fixed 9-signer / threshold-5 quorum carrying 7 recorded approvals on a stepped fixed clock — dao-1..dao-7 at BASE + 0..6s — checked on every iteration against hand-pinned envelope expectations: v 1 in the pinned key order v,threshold,signers,approvals, threshold 5, the 9 signers in config order, no maxApprovalAgeMs key, and the 7 approval entries in record order with their pinned canonical timestamps, with a detached-copy mutation pinned to leave a re-export unchanged and the JSON-round-tripped export pinned to restore via restoreQuorum into a quorum re-exporting the group-14 persisted snapshot byte-for-byte, both once outside the timed loop); quorum maxApprovalAgeMs expiry (counting views on a fresh 5/9 quorum with a 60-second window on an advancing injected clock — approvals staggered at BASE, BASE + 30s and BASE + 60s checked while all five count with dao-1 exactly at the inclusive boundary, then expiring one at a time as the clock crosses each window with dao-2 pinned at its own boundary, the audit log pinned at its full 5 entries throughout, and the two expired signers re-approving to restore the quorum with the log grown to 7 — on every iteration, with the fully-expired log retention and the re-approval fresh timestamp pinned once outside the timed loop); settlement webhook secret-rotation verification (verifySettlementWebhook with { secrets: [new, old] } over the old-signed fixed webhook \u2014 the matching candidate is second, so every iteration pays one failed HMAC trial before the match \u2014 checked exactly true on every iteration, with an all-mismatch candidate pair pinned to false and an empty secrets array pinned to its exact configuration error, both once outside the timed loop); settlement webhook maxAgeMs freshness verification (verifySettlementWebhook with { secrets: [secret], maxAgeMs: 300000, now: at + 120s } over the fixed webhook — the injected now is pinned inside the 300,000 ms window, so the freshness gate runs after the signature match on every iteration — checked exactly true on every iteration, with an over-age payload pinned to false, a payload aged exactly to the inclusive boundary pinned to true, and an illegal maxAgeMs of -1 pinned to its exact configuration error, all once outside the timed loop); keyed audit-chain verification (verifyHistoryChain with the pinned auditKey over a fixed 4-entry HMAC-chained history — the same lifecycle, id, and fixed timestamps as the unkeyed fixture, so the two chains differ only in hash function — checked exactly true on every iteration with the genesis and successor links pinned, with a wrong key, no key, and a detached tampered copy (the middle entry gaining a note it never carried) all pinned to false outside the timed loop); settlement webhook maxFutureSkewMs future-skew verification (verifySettlementWebhook with { secrets: [secret], maxFutureSkewMs: 300000, now: at - 120s } over the fixed webhook — the injected now is pinned 120 s before the payload timestamp, so the payload sits in the future inside the 300,000 ms skew window and the freshness gate runs after the signature match on every iteration — checked exactly true on every iteration, with an over-skew payload pinned to false, a payload skewed exactly to the inclusive boundary pinned to true, both bounds set together pinned to reject on each side while a payload inside both windows still verifies, and an illegal maxFutureSkewMs of -1 pinned to its exact configuration error, all once outside the timed loop); settlement webhook pre-aborted delivery (deliverSettlementWebhook with a pre-aborted AbortSignal over the fixed webhook through a counting fake global fetch — rejected with the exact error webhook delivery aborted and the fetch call count pinned at exactly zero on every iteration, with a non-AbortSignal signal value pinned to its exact configuration error before any request and a never-aborting signal pinned to the normal {status: 200, attempts: 1} delivery after exactly one fetch, both once outside the timed loop); settlement webhook maxRetryDelayMs-clamped delivery (deliverSettlementWebhook with maxRetryDelayMs 0 over the fixed webhook through a fake global fetch — first answer 429 with Retry-After 31536000, second answer 200 — checked for result {status: 200, attempts: 2} and exactly two fetch calls on every iteration, the one-year hint clamped to 0 so no real sleep ever happens, with an illegal maxRetryDelayMs of -1 pinned to its exact configuration error before any request and a hint-less 500-then-200 script pinned to the exponential-backoff fallback shape, both once outside the timed loop); requireVerifyEvidence VERIFY_PASS (strict escrow with requireVerifyEvidence: true rebuilt fresh on every iteration — FUND of the golden 10630 at BASE and SUBMIT_MILESTONE at BASE + 1s, so the rebuild cost is inside the timed region — then VERIFY_PASS with the pinned evidence reference at BASE + 2s, checked on every iteration for the VERIFIED state, a history grown by exactly one entry (2 -> 3), and the appended entry carrying the pinned evidence verbatim, with an evidence-free VERIFY_PASS pinned once outside the timed loop to throw the exact gate error and leave state and history unchanged entry for entry before the same escrow passes with evidence, a default escrow pinned to keep the pre-gate evidence-free behavior with no evidence field on its entry, and a non-boolean flag value pinned to its exact constructor configuration error); maxDeposit capped funding (fresh escrow with maxDeposit pinned to the golden 10630 rebuilt on every iteration — FUND 7000 at BASE and a 3630 top-up at BASE + 1s landing exactly on the cap — checked on every iteration for the FUNDED state, exactly two history entries, and the two pinned FUND amounts summing to the cap, with a one-cent-over FUND pinned once outside the timed loop to throw the exact cap error and leave state and history unchanged entry for entry, a FUND without an amount pinned to stay uncapped at the cap and contribute nothing to the locked total, and an uncapped escrow pinned to keep the pre-cap behavior; dispatch expectedSeq optimistic-concurrency dispatch (fresh 2-entry escrow rebuilt on every iteration — FUND of the golden 10630 at BASE and SUBMIT_MILESTONE at BASE + 1s — then VERIFY_PASS with expectedSeq 2 at BASE + 2s, checked on every iteration for the VERIFIED state, a history grown by exactly one entry (2 -> 3), and the appended entry pinned field for field, with a stale expectedSeq pinned once outside the timed loop to throw the exact conflict error and leave state and history unchanged entry for entry, an empty-history expectedSeq 0 pinned to advance, illegal -1 / 1.5 values pinned to their exact configuration errors, and a guard-free dispatch pinned to keep the pre-guard behavior); idempotency-key dispatch (fresh escrow on every iteration — FUND with a fresh key k1 at BASE, the same FUND with k1 again returning the same state as a pure no-op with the history untouched at exactly 1 entry, then SUBMIT_MILESTONE with a fresh key k2 at BASE + 1s — checked on every iteration for both k1 dispatches returning FUNDED, no seq advance on the hit, a history of exactly 2 entries, the pinned SUBMIT_MILESTONE entry field for field, and an intact hash chain, with a cross-event key reuse pinned once outside the timed loop to the same no-op and a failed negative-amount dispatch pinned to consume no key so the same key retries successfully); settlement webhook timeoutMs timeout delivery (deliverSettlementWebhook with timeoutMs 10 and retries 0 over the fixed webhook through a hanging fake global fetch — the fake only rejects on abort, so the pinned short timeout is the only thing that ends the attempt — rejected with the exact error webhook delivery to the single endpoint failed after 1 attempt: webhook delivery timed out after 10ms, annotated attempts 1, after exactly one fetch call on every iteration; the timeout wait itself is the object under test at the pinned short 10 ms and no elapsed-time assertion is made, with an illegal timeoutMs of 0 pinned once outside the timed loop to throw its exact configuration error before any request at zero fetch calls and a generous timeoutMs of 5000 over an immediate 200 pinned to the normal {status: 200, attempts: 1} success shape after exactly one fetch); buildSettlementReport releasePath (buildSettlementReport over the fixed released history on every iteration — outcome released and releasePath VERIFY_PASS → RELEASE checked verbatim, with the rendered via line pinned once outside the timed loop, and a refunded report pinned outside the timed loop to carry no releasePath field, its webhook serialization pinned to contain no releasePath key, and the released webhook key order pinned to the canonical order with releasePath between outcome and deposit); buildSettlementReport audit window (the three audit time-window fields — eventCount 4, firstEventAt 2026-01-01T00:00:00.000Z, lastEventAt 2026-01-01T00:00:03.000Z — checked verbatim on the fixed released history on every iteration, with the golden report's rendered Audit line and the degenerate empty-history Audit line pinned once outside the timed loop); dispatch rolePolicy RBAC (fresh DISPUTED escrow with ARBITRATE_RELEASE allowlisted to moderator rebuilt on every iteration — a contributor dispatch rejected with the exact actor-not-authorized error leaving the history at 2 entries, then a moderator dispatch advancing to RELEASED with one pinned entry and an intact hash chain, with an actor-less rejection pinned once outside the timed loop); settlement webhook fan-out limits (deliverSettlementWebhookToMany with maxEndpoints 2 and a bench-local overallDeadlineMs 50 — a 3-endpoint batch throws the pinned cap error before any request with zero fetch calls, and a fast + hanging pair keeps the fast result while the hanging endpoint reports the pinned deadline error after 1 attempt, aggregate delivered 1 / failed 1 with deadlineExceeded true, checked on every iteration, with an invalid maxEndpoints 0 and a cap-equal batch pinned once outside the timed loop); settlement webhook fan-out limits x dedupe receiver flow (one measured op = an over-cap batch plus two fan-outs of the same fresh eventId to 4 endpoints through a fake global fetch, immediate 200, no network: the 4-endpoint batch under maxEndpoints 3 throws the pinned cap error before any request with zero fetch calls and records nothing — proven by the in-limit first fan-out recording as a first sighting on all four dedupes — the first fan-out delivers 4 with every endpoint's copy verifying under its own secret and recording as a first sighting in that endpoint's own dedupe, the redelivery delivers 4 again, verifies again, and reports duplicate on all four dedupes); settlement webhook delivery headers (deliverSettlementWebhook over a real loopback server — 500 then 200 per delivery, every iteration pins both attempts' X-Event-Id and Idempotency-Key equal to the body eventId and identical across the retry, with the headers-not-signature-covered shape pinned once outside the timed loop); dispatchArbitration rolePolicy (DISPUTED escrow with ARBITRATE_RELEASE allowlisted to moderator rebuilt via Escrow.fromHistory from its fixed 2-entry prefix with the policy installed through the fromHistory opts, plus a threshold-reached 5/9 quorum rebuilt on every iteration — a contributor arbitration dispatch rejected with the exact actor-not-authorized error leaving state, history, and quorum count untouched, then a moderator arbitration dispatch advancing to RELEASED with one pinned entry and an intact hash chain, with a below-threshold quorum pinned once outside the timed loop to the quorum error, never the policy error; settlement webhook verify x dedupe receiver flow (one measured op = three deliveries against a dedicated dedupe under a fixed injected clock at capacity 100,000: a first sighting that verifies and records as new, a redelivery that verifies again but reports duplicate, and a tampered body that fails verification and never reaches the dedupe step — proven by the tampered delivery's claimed id still recording as new afterwards; the verify step reuses the fixed signed webhook, the dedupe step uses per-iteration synthetic ids standing in for payload.eventId)",
);
console.log(`Iterations per op: ${ITERATIONS} (after ${WARMUP} warmup)`);
console.log("");

const results: Array<{ path: string; ops: number }> = [
  { path: "dispatch (full lifecycle, 4 dispatches)", ops: benchDispatchLifecycle() },
  { path: "benchTransition (single step, snapshot restore)", ops: benchTransition() },
  { path: "verifyHistoryChain (4 entries)", ops: benchVerifyHistoryChain() },
  { path: "verifyHistoryChain auditKey (4 entries, keyed)", ops: benchVerifyHistoryChainAuditKey() },
  { path: "Escrow.fromHistory (4 entries)", ops: benchFromHistory() },
  { path: "replay (8-entry history)", ops: benchReplay() },
  { path: "settleRelease (4 fixed inputs)", ops: benchSettleRelease() },
  { path: "settleRefund (4 fixed inputs)", ops: benchSettleRefund() },
  {
    path: "settleRefundCents (4 fixed inputs, integer cents)",
    ops: benchSettleRefundCents(),
  },
  {
    path: "settleReleaseCents (4 fixed inputs, integer cents)",
    ops: benchSettleReleaseCents(),
  },
  {
    path: "settlePartialRelease (4 fixed inputs, 2 tranches)",
    ops: benchSettlePartialRelease(),
  },
  {
    path: "settlePartialReleases (4 fixed batches)",
    ops: benchSettlePartialReleases(),
  },
  {
    path: "settlePartialReleasesCents (4 fixed batches, integer cents)",
    ops: benchSettlePartialReleasesCents(),
  },
  {
    path: "settleArbitrationSplitCents (golden 70/30 split, integer cents)",
    ops: benchSettleArbitrationSplitCents(),
  },
  {
    path: "settleArbitrationSplit (golden 70/30 split, float dollars)",
    ops: benchSettleArbitrationSplit(),
  },
  { path: "buildSettlementReport (4 entries)", ops: benchBuildSettlementReport() },
  { path: "buildSettlementReport releasePath (released report)", ops: benchBuildSettlementReportReleasePath() },
  { path: "buildSettlementReport audit window (eventCount/firstEventAt/lastEventAt)", ops: benchBuildSettlementReportAuditWindow() },
  { path: "renderReport (released report, 4 parties)", ops: benchRenderReport() },
  { path: "renderReport (refunded + expired, 2 reports)", ops: benchRenderReportRefundedExpired() },
  { path: "renderReportCsv (released report, 4 parties)", ops: benchRenderReportCsv() },
  { path: "renderReportJson (released report, 4 parties)", ops: benchRenderReportJson() },
  { path: "parseSettlementReportJson (released report, 4 parties)", ops: benchParseSettlementReportJson() },
  { path: "parseSettlementReportCsv (released report, 4 parties)", ops: benchParseSettlementReportCsv() },
  { path: "depositAmountFromHistory (4-shape corpus)", ops: benchDepositAmountFromHistory() },
  { path: "buildSettlementReports (batch 4 x 4 entries)", ops: benchBuildSettlementReports() },
  { path: "buildSettlementReports x top-up (batch 2, FUND sum 10630)", ops: benchBuildSettlementReportsTopup() },
  { path: "summarizeSettlementReports (batch 4 results)", ops: benchSummarizeSettlementReports() },
  { path: "summarizeSettlementReports (UNSPECIFIED fallback, mixed batch 4)", ops: benchSummarizeSettlementReportsCurrencyFallback() },
  { path: "reconcileSettlements (3 reports, 3 ledger rows, 4 groups)", ops: benchReconcileSettlements() },
  { path: "diffEscrowSnapshots (23-entry history, 2 appended)", ops: benchDiffEscrowSnapshots() },
  { path: "diffQuorumSnapshots (9 signers, threshold 5 vs 6, 7 approvals)", ops: benchDiffQuorumSnapshots() },
  { path: "diffSettlementReports (released report, 500 vs 600 bps)", ops: benchDiffSettlementReports() },
  { path: "renderSettlementReportsSummary (batch 4 summary)", ops: benchRenderSettlementReportsSummary() },
  { path: "renderSettlementReportsSummaryCsv (batch 4 summary)", ops: benchRenderSettlementReportsSummaryCsv() },
  { path: "renderSettlementReportsSummaryJson (batch 4 summary)", ops: benchRenderSettlementReportsSummaryJson() },
  { path: "diffSettlementReportsSummaries (batch 4 vs top-up batch 2)", ops: benchDiffSettlementReportsSummaries() },
  { path: "parseSettlementReportsSummaryCsv (batch 4 summary, CSV round-trip)", ops: benchParseSettlementReportsSummaryCsv() },
  { path: "parseSettlementReportsSummaryJson (batch 4 summary, JSON round-trip)", ops: benchParseSettlementReportsSummaryJson() },
  { path: "buildSettlementWebhooks (batch 4 results)", ops: benchBuildSettlementWebhooks() },
  { path: "buildSettlementReports x buildSettlementWebhooks x deliverSettlementWebhookToMany (batch 4, 3 settlements x 4 endpoints)", ops: await benchBuildSettlementReportsWebhookFanout() },
  { path: "buildSettlementWebhook (sign)", ops: benchBuildSettlementWebhook() },
  { path: "buildSettlementWebhook Ed25519 (signingKey)", ops: benchBuildSettlementWebhookEd25519() },
  { path: "verifySettlementWebhook", ops: benchVerifySettlementWebhook() },
  { path: "verifySettlementWebhook Ed25519 (publicKey + keyResolver, 2 verifications)", ops: benchVerifySettlementWebhookEd25519() },
  { path: "verifySettlementWebhook (secrets rotation, 2 candidates)", ops: benchVerifySettlementWebhookSecretsRotation() },
  { path: "verifySettlementWebhook (maxAgeMs freshness window)", ops: benchVerifySettlementWebhookMaxAge() },
  { path: "verifySettlementWebhook (maxFutureSkewMs future-skew window)", ops: benchVerifySettlementWebhookMaxFutureSkew() },
  { path: "verifySettlementWebhook (requireEventId gate)", ops: benchVerifySettlementWebhookRequireEventId() },
  { path: "verifySettlementWebhookStrict (recommended receiver path, 3 gates on)", ops: benchVerifySettlementWebhookStrict() },
  { path: "verifySettlementWebhookStrict (future-skew guard, payload 30s ahead)", ops: benchVerifySettlementWebhookStrictFutureSkew() },
  { path: "verifySettlementWebhook x SettlementEventDedupe receiver flow", ops: benchVerifySettlementWebhookDedupe() },
  { path: "parseRetryAfter (11-value corpus)", ops: benchParseRetryAfter() },
  { path: "historyToNdjson (8 entries)", ops: benchHistoryToNdjson() },
  { path: "historyFromNdjson (8 entries, chain re-verify)", ops: benchHistoryFromNdjson() },
  { path: "quorum approve to threshold (5 of 9)", ops: benchQuorumApproveToThreshold() },
  { path: "restoreQuorum (snapshot, 7 approvals of 9)", ops: benchRestoreQuorum() },
  { path: "quorum snapshot export (7 approvals of 9)", ops: benchQuorumSnapshotExport() },
  { path: "quorum revoke cycle (5 of 9, revoke + re-approve)", ops: benchQuorumRevokeCycle() },
  { path: "quorum maxApprovalAgeMs expiry (5 of 9, 60s window)", ops: benchQuorumApprovalExpiry() },
  { path: "quorum remainingApprovals (2 of 3, 1 approval, 1 to go)", ops: benchQuorumRemainingApprovals() },
  { path: "deliverSettlementWebhookToMany (4 endpoints)", ops: await benchDeliverSettlementWebhookToMany() },
  { path: "deliverSettlementWebhookToMany (fan-out x SettlementEventDedupe receiver flow)", ops: await benchDeliverSettlementWebhookToManyDedupe() },
  { path: "deliverSettlementWebhookToMany (fan-out x secrets rotation x SettlementEventDedupe receiver flow)", ops: await benchDeliverSettlementWebhookToManyRotationDedupe() },
  { path: "deliverSettlementWebhookToMany (per-endpoint timeoutMs override)", ops: await benchDeliverSettlementWebhookToManyTimeout() },
  { path: "deliverSettlementWebhookToMany (fan-out limits, maxEndpoints/overallDeadlineMs)", ops: await benchDeliverSettlementWebhookToManyLimits() },
  { path: "deliverSettlementWebhookToMany (fan-out limits x SettlementEventDedupe receiver flow)", ops: await benchDeliverSettlementWebhookToManyLimitsDedupe() },
  { path: "deliverSettlementWebhook (single endpoint)", ops: await benchDeliverSettlementWebhook() },
  { path: "deliverSettlementWebhook (injected sleep)", ops: await benchDeliverSettlementWebhookInjectedSleep() },
  { path: "deliverSettlementWebhook Ed25519 (signingKey)", ops: await benchDeliverSettlementWebhookEd25519() },
  { path: "deliverSettlementWebhookToMany Ed25519 fan-out (3 endpoints, 1 bad credential)", ops: await benchDeliverSettlementWebhookToManyEd25519() },
  { path: "deliverSettlementWebhook (loopback header check, 500→200 retry)", ops: await benchDeliverSettlementWebhookHeaders() },
  { path: "deliverSettlementWebhook (jitterMs backoff, 500/500→200)", ops: await benchDeliverSettlementWebhookJitter() },
  { path: "deliverSettlementWebhookToMany (fan-out jitterMs, 4 endpoints, 500/500→200)", ops: await benchDeliverSettlementWebhookToManyJitter() },
  { path: "deliverSettlementWebhookToMany (fan-out maxRetryDelayMs, 4 endpoints, 429 hint)", ops: await benchDeliverSettlementWebhookToManyMaxRetryDelay() },
  { path: "deliverSettlementWebhook (pre-aborted signal)", ops: await benchDeliverSettlementWebhookPreAborted() },
  { path: "deliverSettlementWebhook (maxRetryDelayMs clamp, 429 hint)", ops: await benchDeliverSettlementWebhookMaxRetryDelayClamp() },
  { path: "deliverSettlementWebhook (timeoutMs timeout)", ops: await benchDeliverSettlementWebhookTimeout() },
  { path: "SettlementEventDedupe checkAndRecord (hit, 1k)", ops: benchSettlementEventDedupe() },
  { path: "SettlementEventDedupe.has (hit / unseen / expired, 2 recorded ids)", ops: benchSettlementEventDedupeHas() },
  { path: "SettlementEventDedupe.restore (1,000-entry snapshot)", ops: benchSettlementEventDedupeRestore() },
  { path: "SettlementEventDedupe.exportSnapshot (1,000-entry snapshot)", ops: benchSettlementEventDedupeExportSnapshot() },
  { path: "SettlementEventDedupe.clear (1,000 recorded ids, fresh fixture)", ops: benchSettlementEventDedupeClear() },
  { path: "SettlementEventDedupe.stats (5 live entries, 1 expired)", ops: benchSettlementEventDedupeStats() },
  { path: "SettlementWebhookOutbox recordAttempt (failure, fresh pair)", ops: benchSettlementWebhookOutboxRecord() },
  { path: "SettlementWebhookOutbox recordAttempt (dead-letter boundary, 3 failures, 1 pair)", ops: benchSettlementWebhookOutboxDeadLetter() },
  { path: "SettlementWebhookOutbox pending/deadLetter (700 pending + 300 dead-lettered)", ops: benchSettlementWebhookOutboxLists() },
  { path: "SettlementWebhookOutbox acknowledge (pending pair, 2 failures)", ops: benchSettlementWebhookOutboxAcknowledge() },
  { path: "SettlementWebhookOutbox exportSnapshot (1,000-pair ledger)", ops: benchSettlementWebhookOutboxExportSnapshot() },
  { path: "SettlementWebhookOutbox restore (1,000-pair snapshot, JSON round-trip)", ops: benchSettlementWebhookOutboxRestore() },
  { path: "SettlementWebhookOutbox redrive + redelivery (dead-lettered pair, fake fetch 200 first attempt)", ops: await benchSettlementWebhookOutboxRedrive() },
  { path: "retrySettlementWebhookOutbox (3 pending pairs, 500→200, maxRounds 2)", ops: await benchRetrySettlementWebhookOutbox() },
  { path: "SettlementWebhookOutbox.stats (3 tracked pairs, 2 pending + 1 dead-lettered)", ops: benchSettlementWebhookOutboxStats() },
  { path: "SettlementEventDedupe exportSignedSnapshot (1,000-entry snapshot)", ops: benchSettlementEventDedupeExportSignedSnapshot() },
  { path: "SettlementEventDedupe restoreSignedSnapshot (1,000-entry snapshot, JSON round-trip)", ops: benchSettlementEventDedupeRestoreSignedSnapshot() },
  { path: "Escrow exportSignedSnapshot (4-entry history)", ops: benchEscrowExportSignedSnapshot() },
  { path: "Escrow restoreSignedSnapshot (4-entry history, JSON round-trip)", ops: benchEscrowRestoreSignedSnapshot() },
  { path: "SettlementWebhookOutbox exportSignedSnapshot (1,000-pair ledger)", ops: benchSettlementWebhookOutboxExportSignedSnapshot() },
  { path: "SettlementWebhookOutbox restoreSignedSnapshot (1,000-pair snapshot, JSON round-trip)", ops: benchSettlementWebhookOutboxRestoreSignedSnapshot() },
  { path: "expiredEscrows (batch 100 escrows)", ops: benchExpiredEscrows() },
  { path: "staleEscrows (batch 100 escrows)", ops: benchStaleEscrows() },
  { path: "stuckEscrows (batch 40 escrows, 10 DISPUTED)", ops: benchStuckEscrows() },
  { path: "expireOverdueEscrows (batch 100 escrows)", ops: benchExpireOverdueEscrows() },
  { path: "actOnStaleEscrows (batch 100 escrows)", ops: benchActOnStaleEscrows() },
  { path: "actOnStaleEscrows x subscribe (batch 100 escrows, 70 notifications)", ops: benchActOnStaleEscrowsSubscribe() },
  { path: "expireOverdueEscrows x subscribe (batch 100 escrows, 40 notifications)", ops: benchExpireOverdueEscrowsSubscribe() },
  { path: "allowedEvents (all 8 states)", ops: benchAllowedEvents() },
  { path: "calculateDeposit (3-shape corpus)", ops: benchCalculateDeposit() },
  { path: "calculateDepositCents (3-shape corpus, integer cents)", ops: benchCalculateDepositCents() },
  { path: "dispatchArbitration (refund, rebuilt fixture)", ops: benchDispatchArbitration() },
  { path: "dispatchArbitration (split, rebuilt fixture)", ops: benchDispatchArbitrationSplit() },
  { path: "dispatchArbitration requireVerifiedApprovals (refund, mixed quorum, rebuilt fixture)", ops: benchDispatchArbitrationRequireVerifiedApprovals() },
  { path: "isOverdue (4-case corpus)", ops: benchIsOverdue() },
  { path: "setDeadline + clearDeadline (FUNDED escrow write cycle)", ops: benchDeadlineWriteCycle() },
  { path: "assertNonNegativeMoney (legal corpus)", ops: benchAssertNonNegativeMoney() },
  { path: "transitionTableJson (19 edges)", ops: benchTransitionTableJson() },
  { path: "transitionTable (19 edges)", ops: benchTransitionTable() },
  { path: "stateDiagram (19 edges, 26 lines)", ops: benchStateDiagram() },
  { path: "readmeDiagramInSync (README sync check)", ops: benchReadmeDiagramInSync() },
  { path: "subscribe (full lifecycle, 1 collecting listener)", ops: benchSubscribe() },
  { path: "subscribe onError (short chain, 1 throwing listener)", ops: benchSubscribeOnError() },
  { path: "Escrow.fromJSON (snapshot round-trip, 4 entries)", ops: benchSnapshotRoundTrip() },
  { path: "Escrow.fromJSON (policy snapshot round-trip, 3 entries, rolePolicy + maxDeposit)", ops: benchPolicySnapshotRoundTrip() },
  { path: "parseEscrowHistory (4 entries, JSON text)", ops: benchParseEscrowHistory() },
  { path: "requireVerifyEvidence VERIFY_PASS (evidence gate)", ops: benchRequireVerifyEvidence() },
  { path: "maxDeposit FUND (deposit cap, funds to cap)", ops: benchMaxDeposit() },
  { path: "dispatch maxVisitsByState (visit budget, 2 FUNDED visits)", ops: benchDispatchMaxVisitsByState() },
  { path: "remainingVisits (FUNDED spent, 0 + unbudgeted Infinity)", ops: benchRemainingVisits() },
  { path: "dispatch expectedSeq (optimistic concurrency)", ops: benchExpectedSeq() },
  { path: "dispatch idempotencyKey (key hit/miss)", ops: benchDispatchIdempotencyKey() },
  { path: "dispatch rolePolicy (moderator arbitrate, contributor rejected)", ops: benchDispatchRolePolicy() },
  { path: "dispatchArbitration rolePolicy (moderator arbitrate, contributor rejected)", ops: benchDispatchArbitrationRolePolicy() },
  { path: "escrowsByState (batch 60 escrows, 22 FUNDED)", ops: benchEscrowsByState() },
  { path: "escrowsByActor (batch 60 escrows, 39 alice)", ops: benchEscrowsByActor() },
  { path: "escrowsByEvent (batch 60 escrows, 6 DISPUTE)", ops: benchEscrowsByEvent() },
  { path: "escrowsByFilters (batch 60 escrows, 6 DISPUTED+carol+DISPUTE)", ops: benchEscrowsByFilters() },
  { path: "escrowsBySettlementRef (batch 60 escrows, 6 shared ref)", ops: benchEscrowsBySettlementRef() },
  { path: "settlementAging (batch 10 escrows, 3/3/2/2 buckets)", ops: benchSettlementAging() },
  { path: "unreconciledSettlements (batch 10 escrows, 3 unreconciled)", ops: benchUnreconciledSettlements() },
  { path: "stateAt (64-entry history, mid-history query)", ops: benchStateAt() },
  { path: "stateAtFromHistory (64-entry history, mid-history query)", ops: benchStateAtFromHistory() },
  { path: "formatMinorUnits x parseMinorUnits round-trip (12-vector corpus)", ops: benchFormatMinorUnitsParseMinorUnitsRoundTrip() },
  { path: "quorum exportSignedQuorumSnapshot x restoreSignedQuorumSnapshot round-trip (7 approvals of 9, JSON round-trip)", ops: benchQuorumSignedSnapshotRoundTrip() },
  { path: "escrowsApproachingDeadline (batch 14 escrows, 6 approaching)", ops: benchEscrowsApproachingDeadline() },
  { path: "nextEscrowDeadline (batch 10 escrows, earliest 2026-06-03)", ops: benchNextEscrowDeadline() },
  { path: "approvalStatement (5 of 9 signers, canonical statement bytes)", ops: benchApprovalStatement() },
  { path: "approveSigned (5 of 5 signers, Ed25519 verify to threshold)", ops: benchApproveSignedToThreshold() },
  { path: "truncateOutboxError (3-case corpus, short/at-cap/10 KB)", ops: benchTruncateOutboxError() },
  { path: "history getter (defensive copy, 64 entries)", ops: benchHistoryGetter() },
  { path: "releasedAmountFromHistory (4-shape corpus)", ops: benchReleasedAmountFromHistory() },
  { path: "lockedBalanceFromHistory (2-shape corpus)", ops: benchLockedBalanceFromHistory() },
  { path: "isSettlementComplete (3 escrows: released/refunded/funded)", ops: benchIsSettlementComplete() },
  { path: "toMinorUnits (12-vector corpus)", ops: benchToMinorUnits() },
  { path: "fromMinorUnits (12-vector corpus)", ops: benchFromMinorUnits() },
  { path: "settlementPosition (3 escrows: funded/partially-released/released)", ops: benchSettlementPosition() },
  { path: "settlementReportsToNdjson (batch 5 results)", ops: benchSettlementReportsToNdjson() },
  { path: "settlementReportsFromNdjson (batch 5 results)", ops: benchSettlementReportsFromNdjson() },
  { path: "totalDeposited (batch 5 escrows, mixed)", ops: benchTotalDeposited() },
  { path: "totalLocked (batch 5 escrows, mixed)", ops: benchTotalLocked() },
  { path: "Escrow constructor (256-char id at MAX_ESCROW_ID_LENGTH cap)", ops: benchEscrowIdLengthCap() },
  { path: "dispatch FUND (256-char idempotencyKey at MAX_IDEMPOTENCY_KEY_LENGTH cap)", ops: benchIdempotencyKeyLengthCap() },
  { path: "dispatch FUND (32768-char note at MAX_NOTE_LENGTH cap)", ops: benchNoteLengthCap() },
  { path: "buildSettlementWebhook (256-char eventId at MAX_EVENT_ID_LENGTH cap)", ops: benchEventIdLengthCap() },
  { path: "dispatch VERIFY_PASS (32768-char evidence at MAX_EVIDENCE_LENGTH cap)", ops: benchEvidenceLengthCap() },
  { path: "dispatch FUND (256-char actor at MAX_ACTOR_LENGTH cap)", ops: benchActorLengthCap() },
  { path: "parseEscrowHistory (256-char settlementRef at MAX_SETTLEMENT_REF_LENGTH cap)", ops: benchSettlementRefLengthCap() },
];

console.log("path                                              throughput");
console.log("---------------------------------------------------------------------");
for (const r of results) {
  console.log(`${r.path.padEnd(50)} ${fmt(r.ops)}`);
}
console.log("");
console.log("Numbers are machine-local measurements, not guarantees.");
