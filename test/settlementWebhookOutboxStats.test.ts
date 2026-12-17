import test from "node:test";
import assert from "node:assert/strict";
import {
  SettlementWebhookOutbox,
  type SettlementWebhookOutboxStats,
} from "../src/index.js";

/**
 * Settlement webhook outbox observability (backlog #1120).
 *
 * `pending()` / `deadLetter()` answer \"which pairs\" only by
 * materializing full entry lists; a caller that only needs the
 * counts — a dashboard, a health check, a log line — had to copy
 * both lists and count them. `stats()` fills that gap, mirroring
 * the sibling `SettlementEventDedupe.stats()` shape. Rules under
 * test:
 *  - `stats()` returns `{ size, pending, deadLettered, totalAttempts }`;
 *    `size` equals the `size` getter and `pending + deadLettered`
 *  - `pending` counts pairs with `attempts < maxAttempts`,
 *    `deadLettered` counts `attempts >= maxAttempts`
 *  - `totalAttempts` sums `attempts` over every tracked pair,
 *    dead-lettered pairs included, at their capped value (a pair
 *    failed 4 times under `maxAttempts: 3` contributes 3, not 4)
 *  - counts follow `recordAttempt` / `acknowledge()` / `clear()`:
 *    a success clears the pair, an acknowledge clears it, `clear()`
 *    zeroes everything
 *  - `stats()` is a pure read: the pending/dead-letter lists are
 *    byte-identical before and after the call, two calls agree, and
 *    mutating the returned object does not touch the ledger
 *  - `restore()` preserves the counts (including through a JSON
 *    stringify/parse hop), and the pending/dead-letter boundary is
 *    re-derived from the restoring outbox's `maxAttempts`
 *  - pairs are keyed by `(endpoint, eventId)`: the same eventId on
 *    two endpoints, and two eventIds on one endpoint, count
 *    independently
 */

const A = "https://books.example/hooks/settlement";
const B = "https://ledger.example/hooks/settlement";
const EVT_1 = "evt-0001";
const EVT_2 = "evt-0002";
const EVT_3 = "evt-0003";

function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function fail(
  outbox: SettlementWebhookOutbox,
  endpoint: string,
  eventId: string,
  times = 1,
  error = "server responded with status 500",
): void {
  for (let i = 0; i < times; i++) {
    outbox.recordAttempt({ endpoint, eventId, ok: false, error });
  }
}

test("an empty outbox reports all zeros", () => {
  const outbox = new SettlementWebhookOutbox();
  assert.deepEqual(outbox.stats(), {
    size: 0,
    pending: 0,
    deadLettered: 0,
    totalAttempts: 0,
  });
  assert.equal(outbox.stats().size, outbox.size);
});

test("a mixed ledger counts pending, dead-lettered, and attempts per field", () => {
  const clock = fakeClock();
  const outbox = new SettlementWebhookOutbox({ now: clock.now });
  fail(outbox, A, EVT_1, 1); // pending, 1 attempt
  fail(outbox, A, EVT_2, 2); // pending, 2 attempts
  fail(outbox, B, EVT_3, 3); // dead-lettered, 3 attempts

  assert.deepEqual(outbox.stats(), {
    size: 3,
    pending: 2,
    deadLettered: 1,
    totalAttempts: 6,
  });
  assert.equal(outbox.stats().size, outbox.size);
  assert.equal(outbox.pending().length, 2);
  assert.equal(outbox.deadLetter().length, 1);
});

test("attempts past the cap still contribute only the capped value", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 4);
  fail(outbox, A, EVT_2, 1);

  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 1,
    deadLettered: 1,
    totalAttempts: 4, // 3 (capped) + 1, not 4 + 1
  });
});

test("a successful attempt clears the pair and the counts follow", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 2);
  fail(outbox, A, EVT_2, 1);
  assert.equal(outbox.stats().totalAttempts, 3);

  outbox.recordAttempt({ endpoint: A, eventId: EVT_1, ok: true });
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 1,
    deadLettered: 0,
    totalAttempts: 1,
  });

  // A later failure for the cleared pair counts from 1 again.
  fail(outbox, A, EVT_1, 1);
  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 2,
    deadLettered: 0,
    totalAttempts: 2,
  });
});

test("acknowledge drops the pair and the counts follow; unknown pairs are a no-op", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 3); // dead-lettered
  fail(outbox, A, EVT_2, 1); // pending
  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 1,
    deadLettered: 1,
    totalAttempts: 4,
  });

  outbox.acknowledge(A, EVT_1);
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 1,
    deadLettered: 0,
    totalAttempts: 1,
  });

  outbox.acknowledge(A, "evt-never-seen");
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 1,
    deadLettered: 0,
    totalAttempts: 1,
  });
});

test("clear() zeroes every counter", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 3);
  fail(outbox, B, EVT_2, 2);
  assert.equal(outbox.stats().size, 2);

  outbox.clear();
  assert.deepEqual(outbox.stats(), {
    size: 0,
    pending: 0,
    deadLettered: 0,
    totalAttempts: 0,
  });
  assert.equal(outbox.size, 0);
});

test("stats() is a pure read and the returned object is detached", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 2);
  fail(outbox, B, EVT_2, 3);

  const pendingBefore = outbox.pending();
  const deadBefore = outbox.deadLetter();
  const first = outbox.stats();
  assert.deepEqual(outbox.pending(), pendingBefore);
  assert.deepEqual(outbox.deadLetter(), deadBefore);
  assert.deepEqual(outbox.stats(), first);

  // Mutating the returned snapshot must not touch the ledger.
  first.pending = 99;
  first.totalAttempts = 99;
  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 1,
    deadLettered: 1,
    totalAttempts: 5,
  });
});

test("restore preserves the counts, including through a JSON hop", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 1);
  fail(outbox, A, EVT_2, 2);
  fail(outbox, B, EVT_3, 3);
  const expected = {
    size: 3,
    pending: 2,
    deadLettered: 1,
    totalAttempts: 6,
  };
  assert.deepEqual(outbox.stats(), expected);

  const restored = SettlementWebhookOutbox.restore(
    JSON.parse(JSON.stringify(outbox.exportSnapshot())),
  );
  assert.deepEqual(restored.stats(), expected);
  assert.deepEqual(restored.pending(), outbox.pending());
  assert.deepEqual(restored.deadLetter(), outbox.deadLetter());
});

test("restore re-derives the boundary from the new outbox's maxAttempts", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 2); // pending under maxAttempts 3
  const snapshot = outbox.exportSnapshot();

  const stricter = SettlementWebhookOutbox.restore(snapshot, {
    maxAttempts: 2,
  });
  assert.deepEqual(stricter.stats(), {
    size: 1,
    pending: 0,
    deadLettered: 1,
    totalAttempts: 2,
  });

  const looser = SettlementWebhookOutbox.restore(snapshot, {
    maxAttempts: 5,
  });
  assert.deepEqual(looser.stats(), {
    size: 1,
    pending: 1,
    deadLettered: 0,
    totalAttempts: 2,
  });
});

test("the same eventId on two endpoints counts independently", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 3); // dead-lettered on A
  fail(outbox, B, EVT_1, 1); // pending on B
  fail(outbox, A, EVT_2, 1); // pending on A

  assert.deepEqual(outbox.stats(), {
    size: 3,
    pending: 2,
    deadLettered: 1,
    totalAttempts: 5,
  });

  // Acknowledging on one endpoint leaves the other endpoint's pair.
  outbox.acknowledge(B, EVT_1);
  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 1,
    deadLettered: 1,
    totalAttempts: 4,
  });
});

test("maxAttempts 1 dead-letters on the first failure", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 1 });
  fail(outbox, A, EVT_1, 1);
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 0,
    deadLettered: 1,
    totalAttempts: 1,
  });
});

/**
 * Shape-level pins (backlog #1803).
 *
 * The behaviour tests above pin what the counts mean; the tests
 * below pin the `SettlementWebhookOutboxStats` shape itself and
 * the boundary arithmetic a consumer of the shape relies on:
 *  - exactly four fields, in the declaration key order
 *    `size`/`pending`/`deadLettered`/`totalAttempts`, every value
 *    a non-negative integer
 *  - the identity `size === pending + deadLettered` (and `size`
 *    equal to the `size` getter and to the two list lengths) at
 *    every step of a scripted ledger history
 *  - the dead-letter boundary is inclusive: `attempts` exactly at
 *    `maxAttempts` is dead-lettered, one below is pending
 *  - failures recorded past the cap refresh the entry but never
 *    move `totalAttempts`
 *  - a redriven pair counts as pending with `attempts: 0` and
 *    contributes 0 to `totalAttempts`
 *  - `stats()` reads no clock and a rejected `recordAttempt`
 *    moves no counter
 *  - the counters are derived, never stored: the snapshot carries
 *    no counter field (a smuggled one is rejected by name), and
 *    restore re-derives the boundary against the restoring
 *    `maxAttempts` while `totalAttempts` keeps the recorded
 *    `attempts` values verbatim, even above the restoring cap
 *  - capacity eviction is reflected in the counts immediately
 */

test("the stats shape is exactly four integer fields in declaration order", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 2);
  fail(outbox, B, EVT_2, 3);

  const stats: SettlementWebhookOutboxStats = outbox.stats();
  assert.deepEqual(Object.keys(stats), [
    "size",
    "pending",
    "deadLettered",
    "totalAttempts",
  ]);
  for (const value of Object.values(stats)) {
    assert.equal(Number.isInteger(value), true);
    assert.ok(value >= 0);
  }
  // An empty ledger keeps the same shape, all zeros.
  assert.deepEqual(Object.keys(new SettlementWebhookOutbox().stats()), [
    "size",
    "pending",
    "deadLettered",
    "totalAttempts",
  ]);
});

test("size === pending + deadLettered at every step of a scripted history", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  const checkIdentity = (): void => {
    const stats = outbox.stats();
    assert.equal(stats.size, stats.pending + stats.deadLettered);
    assert.equal(stats.size, outbox.size);
    assert.equal(stats.pending, outbox.pending().length);
    assert.equal(stats.deadLettered, outbox.deadLetter().length);
    const listed = [...outbox.pending(), ...outbox.deadLetter()];
    assert.equal(
      stats.totalAttempts,
      listed.reduce((sum, entry) => sum + entry.attempts, 0),
    );
  };

  checkIdentity();
  fail(outbox, A, EVT_1, 1);
  checkIdentity();
  fail(outbox, A, EVT_1, 2); // crosses into the dead letter
  checkIdentity();
  fail(outbox, B, EVT_2, 2);
  checkIdentity();
  outbox.redrive(A, EVT_1, { now: 5_000 });
  checkIdentity();
  outbox.acknowledge(B, EVT_2);
  checkIdentity();
  outbox.clear();
  checkIdentity();
});

test("the dead-letter boundary is inclusive: exactly maxAttempts is dead, one below is pending", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 2); // attempts 2 = maxAttempts - 1
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 1,
    deadLettered: 0,
    totalAttempts: 2,
  });

  fail(outbox, A, EVT_1, 1); // attempts 3 = maxAttempts exactly
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 0,
    deadLettered: 1,
    totalAttempts: 3,
  });

  // Under maxAttempts 1 the single failure is already at the cap.
  const strict = new SettlementWebhookOutbox({ maxAttempts: 1 });
  fail(strict, A, EVT_1, 1);
  assert.equal(strict.stats().deadLettered, 1);
  assert.equal(strict.stats().pending, 0);
});

test("failures past the cap refresh the entry but never move totalAttempts", () => {
  const clock = fakeClock();
  const outbox = new SettlementWebhookOutbox({
    maxAttempts: 3,
    now: clock.now,
  });
  fail(outbox, A, EVT_1, 3);
  const atCap = outbox.stats();
  const lastAtAtCap = outbox.deadLetter()[0]!.lastAt;

  clock.advance(60_000);
  fail(outbox, A, EVT_1, 5, "still down");
  assert.deepEqual(outbox.stats(), atCap);
  // The record still describes the latest failure.
  const entry = outbox.deadLetter()[0]!;
  assert.equal(entry.attempts, 3);
  assert.equal(entry.lastError, "still down");
  assert.ok(entry.lastAt > lastAtAtCap);
});

test("totalAttempts is the hand-computed sum over every pair, redriven zeros included", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 2);
  fail(outbox, A, EVT_2, 3);
  fail(outbox, B, EVT_3, 1);
  assert.deepEqual(outbox.stats(), {
    size: 3,
    pending: 2,
    deadLettered: 1,
    totalAttempts: 6, // 2 + 3 + 1
  });

  // Redriving the dead pair resets its attempts to 0: it counts
  // as pending again and contributes 0 to the sum.
  outbox.redrive(A, EVT_2, { now: 9_000 });
  assert.deepEqual(outbox.stats(), {
    size: 3,
    pending: 3,
    deadLettered: 0,
    totalAttempts: 3, // 2 + 0 + 1
  });

  // Its next failure counts from 1 again.
  fail(outbox, A, EVT_2, 1);
  assert.equal(outbox.stats().totalAttempts, 4);
});

test("stats() reads no clock and returns a fresh object per call", () => {
  let clockReads = 0;
  const outbox = new SettlementWebhookOutbox({
    now: () => {
      clockReads++;
      return 1_000;
    },
  });
  fail(outbox, A, EVT_1, 1);
  const readsAfterRecord = clockReads;
  assert.ok(readsAfterRecord > 0);

  const first = outbox.stats();
  const second = outbox.stats();
  assert.equal(clockReads, readsAfterRecord);
  assert.notEqual(first, second);
  assert.deepEqual(first, second);
});

test("a rejected recordAttempt moves no counter", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 2);
  const before = outbox.stats();

  assert.throws(
    () =>
      outbox.recordAttempt({ endpoint: "", eventId: EVT_2, ok: false }),
    /endpoint must be a non-empty string/,
  );
  assert.throws(
    () =>
      outbox.recordAttempt({
        endpoint: A,
        eventId: EVT_2,
        ok: "no" as unknown as boolean,
      }),
    /ok must be a boolean/,
  );
  assert.deepEqual(outbox.stats(), before);
});

test("a success for an untracked pair leaves every counter unmoved", () => {
  const outbox = new SettlementWebhookOutbox();
  fail(outbox, A, EVT_1, 1);
  const before = outbox.stats();

  outbox.recordAttempt({ endpoint: B, eventId: EVT_2, ok: true });
  assert.deepEqual(outbox.stats(), before);
});

test("clear() zeroes the shape and later failures count from a clean ledger", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 2 });
  fail(outbox, A, EVT_1, 2);
  fail(outbox, B, EVT_2, 1);
  outbox.clear();
  assert.deepEqual(outbox.stats(), {
    size: 0,
    pending: 0,
    deadLettered: 0,
    totalAttempts: 0,
  });

  fail(outbox, A, EVT_1, 1);
  assert.deepEqual(outbox.stats(), {
    size: 1,
    pending: 1,
    deadLettered: 0,
    totalAttempts: 1,
  });
});

test("the snapshot stores no counters and restore rejects smuggled counter fields", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 3 });
  fail(outbox, A, EVT_1, 3);
  fail(outbox, B, EVT_2, 1);

  const snapshot = outbox.exportSnapshot();
  assert.deepEqual(Object.keys(snapshot), ["v", "entries"]);
  for (const entry of snapshot.entries) {
    for (const key of Object.keys(entry)) {
      assert.ok(
        ["endpoint", "eventId", "attempts", "lastError", "lastAt"].includes(
          key,
        ),
        `unexpected snapshot entry field ${key}`,
      );
    }
  }
  const text = JSON.stringify(snapshot);
  for (const counter of ["totalAttempts", "deadLettered", "pending", "size"]) {
    assert.equal(text.includes(`"${counter}"`), false);
  }

  // A counter smuggled into the persisted form is rejected by
  // name, at the top level and inside an entry alike — the
  // counts can only ever come from the entries.
  assert.throws(
    () =>
      SettlementWebhookOutbox.restore({ v: 1, entries: [], totalAttempts: 9 }),
    /invalid snapshot: unknown field "totalAttempts"/,
  );
  assert.throws(
    () =>
      SettlementWebhookOutbox.restore({
        v: 1,
        entries: [
          { endpoint: A, eventId: EVT_1, attempts: 1, lastAt: 1, pending: 1 },
        ],
      }),
    /invalid snapshot: entries\[0\]: unknown field "pending"/,
  );
});

test("restore re-derives the boundary per restoring maxAttempts while totalAttempts keeps recorded values", () => {
  // Hand-built ledger: attempts 5, 2, and a redriven 0.
  const snapshot = {
    v: 1,
    entries: [
      { endpoint: A, eventId: "h1", attempts: 5, lastAt: 10 },
      { endpoint: A, eventId: "h2", attempts: 2, lastAt: 20 },
      { endpoint: B, eventId: "h3", attempts: 0, lastAt: 30 },
    ],
  };
  const expected: Array<[number, SettlementWebhookOutboxStats]> = [
    // Even under maxAttempts 1 the 0-attempt pair stays pending.
    [1, { size: 3, pending: 1, deadLettered: 2, totalAttempts: 7 }],
    [2, { size: 3, pending: 1, deadLettered: 2, totalAttempts: 7 }],
    [3, { size: 3, pending: 2, deadLettered: 1, totalAttempts: 7 }],
    [6, { size: 3, pending: 3, deadLettered: 0, totalAttempts: 7 }],
  ];
  for (const [maxAttempts, stats] of expected) {
    assert.deepEqual(
      SettlementWebhookOutbox.restore(snapshot, { maxAttempts }).stats(),
      stats,
    );
  }
});

test("a restored attempts value above the restoring cap counts dead at its full recorded value", () => {
  const restored = SettlementWebhookOutbox.restore(
    {
      v: 1,
      entries: [{ endpoint: A, eventId: "h1", attempts: 5, lastAt: 10 }],
    },
    { maxAttempts: 2 },
  );
  // Dead-lettered (5 >= 2), and totalAttempts reports the
  // recorded 5 — restore does not re-cap history to the new
  // outbox's maxAttempts.
  assert.deepEqual(restored.stats(), {
    size: 1,
    pending: 0,
    deadLettered: 1,
    totalAttempts: 5,
  });
  assert.equal(restored.deadLetter()[0]!.attempts, 5);
});

test("capacity eviction is reflected in the counts immediately", () => {
  const clock = fakeClock();
  const outbox = new SettlementWebhookOutbox({
    maxAttempts: 2,
    maxEntries: 2,
    now: clock.now,
  });
  fail(outbox, A, EVT_1, 2); // dead-lettered
  clock.advance(100);
  fail(outbox, A, EVT_2, 1); // pending; ledger at capacity
  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 1,
    deadLettered: 1,
    totalAttempts: 3,
  });

  // Inserting a new pair evicts the dead letter first, and the
  // counts drop its attempts with it.
  clock.advance(100);
  fail(outbox, B, EVT_3, 1);
  assert.deepEqual(outbox.stats(), {
    size: 2,
    pending: 2,
    deadLettered: 0,
    totalAttempts: 2,
  });
  assert.deepEqual(
    outbox.pending().map((entry) => entry.eventId),
    [EVT_2, EVT_3],
  );
});

test("stats populations match the two lists read at the same instant", () => {
  const outbox = new SettlementWebhookOutbox({ maxAttempts: 4 });
  fail(outbox, A, EVT_1, 4); // dead
  fail(outbox, A, EVT_2, 3); // pending, one below the cap
  fail(outbox, B, EVT_1, 1); // pending on the other endpoint
  fail(outbox, B, EVT_3, 4); // dead

  const stats = outbox.stats();
  assert.deepEqual(stats, {
    size: 4,
    pending: 2,
    deadLettered: 2,
    totalAttempts: 12,
  });
  assert.equal(stats.pending, outbox.pending().length);
  assert.equal(stats.deadLettered, outbox.deadLetter().length);
  assert.deepEqual(
    outbox.pending().map((entry) => `${entry.endpoint}|${entry.eventId}`),
    [`${A}|${EVT_2}`, `${B}|${EVT_1}`],
  );
});
