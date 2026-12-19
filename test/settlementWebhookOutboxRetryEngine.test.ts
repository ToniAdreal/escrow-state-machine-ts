import test from "node:test";
import assert from "node:assert/strict";
import {
  SettlementWebhookOutbox,
  retrySettlementWebhookOutbox,
} from "../src/index.js";

/**
 * Settlement webhook retry engine guarantees (backlog #1812).
 *
 * The base runner contract is pinned in
 * `test/settlementWebhookOutboxRetry.test.ts` (ack/fail/dead-letter,
 * sleep-boundary abort, the 3-round backoff sequence, option
 * validation), the dry run in
 * `test/settlementWebhookOutboxRetryDryRun.test.ts`, the fail-closed
 * clock in `test/settlementWebhookOutboxRetryClock.test.ts`, and the
 * default sleep's timer-ceiling clamp in
 * `test/webhookDeliveryTimerCeiling.test.ts`. This suite pins the
 * engine-level guarantees those files do not reach:
 *  - an abort raised *during* a round does not cancel the round:
 *    every pair in the round's snapshot is still attempted, an
 *    in-flight delivery that resolves `true` after the abort still
 *    acknowledges, and only the next round is stopped
 *  - an acknowledged pair is never revisited by a later round,
 *    while a still-pending sibling keeps retrying
 *  - the summary and the per-pair ledger outcome are invariant
 *    under `maxConcurrency` (serial vs a bounded pool)
 *  - a pair recorded as pending mid-run is picked up by the next
 *    round's fresh `pending()` re-read
 *  - `sleepImpl` receives the runner's own `signal` object (and
 *    `undefined` when no signal was passed)
 *  - an injected `sleepImpl` observes the requested backoff
 *    verbatim, above the Node timer ceiling included — only the
 *    default sleep clamps the armed wait
 *  - the runner clock is read exactly once per non-empty round and
 *    that single reading stamps every attempt the round records
 *  - the backoff sequence over four rounds is `[500, 1000, 2000]`
 *    with no sleep after the last round, and the default
 *    `maxRounds: 1` never sleeps at all
 *  - the README worked example (500, 500, then 200) reproduces
 *    exactly: sleeps `[1000, 2000]`, summary 3/1/0/0
 *  - the summary accounting with a pre-existing dead letter:
 *    `attempted` is the exact `deliverOne` call count, and
 *    `deadLettered` reports the ledger's end-state population
 *    (pre-existing dead letters included)
 *  - a synchronous (non-async) `deliverOne` works: the runner
 *    awaits either way, so a sync `true` acknowledges and a sync
 *    throw records a failed attempt
 */

const A = "https://books.example/hooks/settlement";
const B = "https://ledger.example/hooks/settlement";
const EVT_1 = "evt-0001";
const EVT_2 = "evt-0002";
const EVT_3 = "evt-0003";
const EVT_4 = "evt-0004";

function fail(
  outbox: SettlementWebhookOutbox,
  endpoint: string,
  eventId: string,
): void {
  outbox.recordAttempt({
    endpoint,
    eventId,
    ok: false,
    error: "server responded with status 500",
  });
}

test("abort during a round finishes the round snapshot and keeps its acks", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);
  fail(outbox, B, EVT_2);
  fail(outbox, A, EVT_3);

  const controller = new AbortController();
  const calls: string[] = [];
  const sleeps: number[] = [];
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async (_endpoint, eventId) => {
      calls.push(eventId);
      if (eventId === EVT_1) {
        // Abort while this delivery is in flight, then still
        // resolve true: the runner must not cancel the in-flight
        // call, and the acknowledgement must stick.
        controller.abort();
        await Promise.resolve();
        return true;
      }
      return false;
    },
    {
      maxRounds: 3,
      backoffMs: 1000,
      signal: controller.signal,
      // A resolving sleep: the abort is then caught at the next
      // round boundary instead of rejecting the sleep.
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  // All three snapshot pairs were attempted in round 1 (in
  // pending() order, endpoint-major); round 2 never started, so
  // no pair was attempted twice.
  assert.deepEqual(calls, [EVT_1, EVT_3, EVT_2]);
  assert.deepEqual(sleeps, [1000]);
  assert.deepEqual(summary, {
    attempted: 3,
    acknowledged: 1,
    stillPending: 2,
    deadLettered: 0,
    aborted: true,
  });
  // The in-flight success cleared its pair; the two failures kept
  // their recorded attempts.
  assert.deepEqual(
    outbox.pending().map((e) => [e.eventId, e.attempts]),
    [
      [EVT_3, 2],
      [EVT_2, 2],
    ],
  );
});

test("an acknowledged pair is never revisited while a sibling keeps retrying", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);
  fail(outbox, B, EVT_2);

  const calls: string[] = [];
  const bOutcomes = [false, true];
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async (_endpoint, eventId) => {
      calls.push(eventId);
      if (eventId === EVT_1) return true;
      return bOutcomes.shift() ?? false;
    },
    { maxRounds: 3, backoffMs: 0, sleepImpl: async () => {} },
  );
  // Round 1: EVT_1 acked, EVT_2 fails. Round 2 re-reads pending()
  // and only EVT_2 remains; round 3 finds nothing and stops.
  assert.deepEqual(calls, [EVT_1, EVT_2, EVT_2]);
  assert.deepEqual(summary, {
    attempted: 3,
    acknowledged: 2,
    stillPending: 0,
    deadLettered: 0,
    aborted: false,
  });
});

test("summary and per-pair outcomes are invariant under maxConcurrency", async () => {
  async function run(maxConcurrency: number) {
    const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
    const pairs: Array<[string, string]> = [
      [A, EVT_1],
      [A, EVT_2],
      [B, EVT_3],
      [B, EVT_4],
    ];
    for (const [endpoint, eventId] of pairs) fail(outbox, endpoint, eventId);
    // Per-pair script, independent of visit order: succeed on the
    // pair's 1st / 2nd / 3rd runner attempt, or never.
    const succeedOn: Record<string, number> = {
      [EVT_1]: 1,
      [EVT_2]: 2,
      [EVT_3]: 3,
      [EVT_4]: Number.POSITIVE_INFINITY,
    };
    const seen: Record<string, number> = {};
    const summary = await retrySettlementWebhookOutbox(
      outbox,
      async (_endpoint, eventId) => {
        seen[eventId] = (seen[eventId] ?? 0) + 1;
        return seen[eventId] === succeedOn[eventId];
      },
      {
        maxRounds: 3,
        backoffMs: 0,
        maxConcurrency,
        sleepImpl: async () => {},
      },
    );
    return {
      summary,
      seen,
      pending: outbox.pending().map((e) => [e.eventId, e.attempts]),
    };
  }

  const serial = await run(1);
  const pooled = await run(3);
  assert.deepEqual(pooled, serial);
  // 1 + 2 + 3 + 3 = 9 attempts; three pairs acked, EVT_4 still
  // pending at 1 initial + 3 runner failures.
  assert.deepEqual(serial.summary, {
    attempted: 9,
    acknowledged: 3,
    stillPending: 1,
    deadLettered: 0,
    aborted: false,
  });
  assert.deepEqual(serial.seen, { [EVT_1]: 1, [EVT_2]: 2, [EVT_3]: 3, [EVT_4]: 3 });
  assert.deepEqual(serial.pending, [[EVT_4, 4]]);
});

test("a pair recorded mid-run is picked up by the next round's re-read", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);

  const calls: string[] = [];
  let recordedMidRun = false;
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async (_endpoint, eventId) => {
      calls.push(eventId);
      if (eventId === EVT_1 && !recordedMidRun) {
        recordedMidRun = true;
        // A concurrent delivery failure lands in the ledger while
        // round 1 is running; round 1's snapshot does not contain
        // it, so it waits for round 2's fresh pending() read.
        fail(outbox, B, EVT_2);
        return false;
      }
      return true;
    },
    { maxRounds: 3, backoffMs: 0, sleepImpl: async () => {} },
  );
  assert.deepEqual(calls, [EVT_1, EVT_1, EVT_2]);
  assert.deepEqual(summary, {
    attempted: 3,
    acknowledged: 2,
    stillPending: 0,
    deadLettered: 0,
    aborted: false,
  });
});

test("sleepImpl receives the runner's own signal, or undefined without one", async () => {
  const controller = new AbortController();
  const withSignal: Array<AbortSignal | undefined> = [];
  const outbox1 = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox1, A, EVT_1);
  await retrySettlementWebhookOutbox(outbox1, async () => false, {
    maxRounds: 2,
    backoffMs: 10,
    signal: controller.signal,
    sleepImpl: async (_ms, signal) => {
      withSignal.push(signal);
    },
  });
  assert.equal(withSignal.length, 1);
  assert.equal(withSignal[0], controller.signal);

  const withoutSignal: Array<AbortSignal | undefined> = [];
  const outbox2 = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox2, A, EVT_1);
  await retrySettlementWebhookOutbox(outbox2, async () => false, {
    maxRounds: 2,
    backoffMs: 10,
    sleepImpl: async (_ms, signal) => {
      withoutSignal.push(signal);
    },
  });
  assert.deepEqual(withoutSignal, [undefined]);
});

test("an injected sleepImpl observes backoffs above the timer ceiling verbatim", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);

  const sleeps: number[] = [];
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async () => false,
    {
      maxRounds: 3,
      backoffMs: 1_200_000_000,
      jitterMs: 0,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  // The requested waits pass through uncapped: 1.2e9, then 2.4e9 —
  // above the 2^31 - 1 Node timer ceiling. Only the default sleep
  // clamps the armed wait (pinned in webhookDeliveryTimerCeiling).
  assert.deepEqual(sleeps, [1_200_000_000, 2_400_000_000]);
  assert.ok(sleeps[1]! > 2 ** 31 - 1);
  assert.equal(summary.attempted, 3);
});

test("the clock is read once per round and stamps every attempt in it", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);
  fail(outbox, B, EVT_2);

  const readings = [1_700_000_000_000, 1_700_000_005_000];
  let reads = 0;
  const now = () => {
    const value = readings[Math.min(reads, readings.length - 1)]!;
    reads += 1;
    return value;
  };
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async () => false,
    { maxRounds: 2, backoffMs: 0, now, sleepImpl: async () => {} },
  );
  assert.equal(summary.attempted, 4);
  // Two non-empty rounds, two readings — never one per pair.
  assert.equal(reads, 2);
  // Both pairs carry the second round's single reading as lastAt.
  assert.deepEqual(
    outbox.pending().map((e) => [e.eventId, e.attempts, e.lastAt]),
    [
      [EVT_1, 3, 1_700_000_005_000],
      [EVT_2, 3, 1_700_000_005_000],
    ],
  );
});

test("four rounds sleep [500, 1000, 2000]; the default single round never sleeps", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);

  const sleeps: number[] = [];
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async () => false,
    {
      maxRounds: 4,
      backoffMs: 500,
      jitterMs: 0,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  // Waits sit between rounds only: no sleep after the last round.
  assert.deepEqual(sleeps, [500, 1000, 2000]);
  assert.equal(summary.attempted, 4);
  assert.equal(outbox.pending()[0]!.attempts, 5);

  const defaultSleeps: number[] = [];
  const defaultSummary = await retrySettlementWebhookOutbox(
    outbox,
    async () => false,
    {
      backoffMs: 500,
      sleepImpl: async (ms) => {
        defaultSleeps.push(ms);
      },
    },
  );
  // maxRounds defaults to 1: one pass, no between-rounds wait.
  assert.deepEqual(defaultSleeps, []);
  assert.equal(defaultSummary.attempted, 1);
});

test("README worked example: 500, 500, then 200 acknowledges on round 3", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);

  const statuses = [500, 500, 200];
  const sleeps: number[] = [];
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async () => statuses.shift() === 200,
    {
      maxRounds: 3,
      backoffMs: 1000,
      jitterMs: 0,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    },
  );
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.deepEqual(summary, {
    attempted: 3,
    acknowledged: 1,
    stillPending: 0,
    deadLettered: 0,
    aborted: false,
  });
  assert.equal(outbox.size, 0);
});

test("summary accounting counts end-state populations, pre-existing dead letters included", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 2 });
  fail(outbox, A, EVT_3);
  fail(outbox, A, EVT_3); // dead-lettered before the run starts
  fail(outbox, A, EVT_1);
  fail(outbox, B, EVT_2);
  assert.equal(outbox.deadLetter().length, 1);
  assert.equal(outbox.pending().length, 2);

  let calls = 0;
  const summary = await retrySettlementWebhookOutbox(
    outbox,
    async (_endpoint, eventId) => {
      calls += 1;
      return eventId === EVT_1;
    },
    { maxRounds: 1 },
  );
  // EVT_1 acked; EVT_2's failure reaches maxAttempts and
  // dead-letters during the run; EVT_3 was never attempted.
  assert.equal(calls, 2);
  assert.deepEqual(summary, {
    attempted: 2,
    acknowledged: 1,
    stillPending: 0,
    deadLettered: 2,
    aborted: false,
  });
  // attempted is the exact deliverOne call count, and the pending
  // pairs at start are accounted for by acks + still-pending +
  // newly dead-lettered (deadLettered minus the pre-existing one).
  assert.equal(summary.attempted, calls);
  assert.equal(
    summary.acknowledged + summary.stillPending + (summary.deadLettered - 1),
    2,
  );
});

test("a synchronous deliverOne acknowledges and throws like an async one", async () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 10 });
  fail(outbox, A, EVT_1);
  fail(outbox, B, EVT_2);

  const syncDeliverOne = ((_endpoint: string, eventId: string) => {
    if (eventId === EVT_1) return true;
    throw new Error("sync boom");
  }) as unknown as (
    endpoint: string,
    eventId: string,
  ) => Promise<boolean>;
  const summary = await retrySettlementWebhookOutbox(outbox, syncDeliverOne, {
    maxRounds: 1,
  });
  assert.deepEqual(summary, {
    attempted: 2,
    acknowledged: 1,
    stillPending: 1,
    deadLettered: 0,
    aborted: false,
  });
  assert.equal(outbox.pending()[0]!.eventId, EVT_2);
  assert.equal(outbox.pending()[0]!.lastError, "sync boom");
});
