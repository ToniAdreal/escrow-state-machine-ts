import test from "node:test";
import assert from "node:assert/strict";
import { SettlementEventDedupe } from "../src/index.js";
import type { SettlementEventDedupeStats } from "../src/index.js";

/**
 * `SettlementEventDedupeStats` observability shape (backlog #1788).
 *
 * The dedupe's `stats()` return type had no dedicated pin: the four
 * counters' exact semantics were only exercised incidentally by the
 * behavior tests. Rules under test:
 *  - the shape is exactly `{ size, hits, misses, evictions }` in that
 *    key order, all plain numbers, zero on a fresh store
 *  - every successful `checkAndRecord` increments exactly one of
 *    `hits`/`misses`, so `hits + misses` equals the call count
 *  - an id re-recorded after expiry is a miss, never an eviction —
 *    even at capacity, where its own expired slot is dropped before
 *    any room-making runs
 *  - `evictions` counts only entries dropped while making room for a
 *    new entry: expired-entry reclamation and LRU eviction both
 *    count, one per dropped entry, and reclamation stops as soon as
 *    one slot is free (other expired entries stay for later)
 *  - idle expiry moves nothing: `size` reports live entries only,
 *    but the counters stay frozen until a recording call prunes
 *  - `stats()`, `size`, and `has()` are pure reads; a rejected
 *    `checkAndRecord` (bad id) moves no counter; a non-finite clock
 *    makes `stats()` throw instead of reporting a lying snapshot
 *  - the returned object is a detached copy
 *  - `clear()` zeroes every counter, evictions included
 *  - counters are not persisted: snapshots carry no counter fields,
 *    and a restored store starts at zero — load-time drops (expired
 *    or over-capacity entries) are not counted as evictions
 */

function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

test("stats shape is exactly size/hits/misses/evictions in order, zero when fresh", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: 60_000, now: clock.now });
  const stats: SettlementEventDedupeStats = dedupe.stats();
  assert.deepEqual(Object.keys(stats), ["size", "hits", "misses", "evictions"]);
  assert.deepEqual(stats, { size: 0, hits: 0, misses: 0, evictions: 0 });
  for (const value of Object.values(stats)) {
    assert.equal(typeof value, "number");
    assert.ok(Number.isInteger(value));
  }
});

test("hits + misses equals the successful checkAndRecord call count", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 1_000,
    maxEntries: 2,
    now: clock.now,
  });
  let calls = 0;
  for (const id of ["a", "a", "b", "c", "a"]) {
    dedupe.checkAndRecord(id);
    calls++;
  }
  const stats = dedupe.stats();
  assert.equal(stats.hits + stats.misses, calls);
  assert.deepEqual(stats, { size: 2, hits: 1, misses: 4, evictions: 2 });
});

test("an id re-recorded at exactly ttlMs is a miss, not a hit or an eviction", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: 1_000, now: clock.now });
  assert.equal(dedupe.checkAndRecord("a"), false);
  clock.advance(999);
  assert.equal(dedupe.checkAndRecord("a"), true);
  clock.advance(1);
  assert.equal(dedupe.checkAndRecord("a"), false);
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 1,
    misses: 2,
    evictions: 0,
  });
});

test("an expired re-record at capacity is not an eviction", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 1_000,
    maxEntries: 2,
    now: clock.now,
  });
  dedupe.checkAndRecord("a");
  dedupe.checkAndRecord("b");
  clock.advance(1_000);
  assert.equal(dedupe.checkAndRecord("a"), false);
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 3,
    evictions: 0,
  });
});

test("expired reclamation counts as evictions but stops once one slot is free", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 1_000,
    maxEntries: 3,
    now: clock.now,
  });
  dedupe.checkAndRecord("old1");
  dedupe.checkAndRecord("old2");
  clock.advance(500);
  dedupe.checkAndRecord("live");
  clock.advance(500);
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 3,
    evictions: 0,
  });
  dedupe.checkAndRecord("new");
  assert.deepEqual(dedupe.stats(), {
    size: 2,
    hits: 0,
    misses: 4,
    evictions: 1,
  });
  assert.equal(dedupe.checkAndRecord("old2"), false);
  assert.deepEqual(dedupe.stats(), {
    size: 3,
    hits: 0,
    misses: 5,
    evictions: 1,
  });
  assert.equal(dedupe.checkAndRecord("live"), true);
});

test("LRU eviction counts one per dropped entry, down to maxEntries 1", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 60_000,
    maxEntries: 1,
    now: clock.now,
  });
  dedupe.checkAndRecord("a");
  dedupe.checkAndRecord("b");
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 2,
    evictions: 1,
  });
  dedupe.checkAndRecord("a");
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 3,
    evictions: 2,
  });
});

test("idle expiry freezes counters; the next miss reclaims, a hit refreshes LRU", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 1_000,
    maxEntries: 2,
    now: clock.now,
  });
  dedupe.checkAndRecord("a");
  clock.advance(500);
  dedupe.checkAndRecord("b");
  clock.advance(500);
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 2,
    evictions: 0,
  });
  dedupe.checkAndRecord("c");
  assert.deepEqual(dedupe.stats(), {
    size: 2,
    hits: 0,
    misses: 3,
    evictions: 1,
  });
  assert.equal(dedupe.checkAndRecord("b"), true);
  dedupe.checkAndRecord("d");
  assert.deepEqual([dedupe.has("b"), dedupe.has("c"), dedupe.has("d")], [
    true,
    false,
    true,
  ]);
  assert.deepEqual(dedupe.stats(), {
    size: 2,
    hits: 1,
    misses: 4,
    evictions: 2,
  });
});

test("stats, size and has are pure reads; a rejected call moves no counter", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: 1_000, now: clock.now });
  dedupe.checkAndRecord("a");
  dedupe.checkAndRecord("a");
  const before = dedupe.stats();
  dedupe.has("a");
  dedupe.has("unseen");
  void dedupe.size;
  dedupe.stats();
  assert.deepEqual(dedupe.stats(), before);
  assert.throws(
    () => dedupe.checkAndRecord(""),
    /SettlementEventDedupe: eventId must be a non-empty string/,
  );
  assert.deepEqual(dedupe.stats(), before);
});

test("stats throws on a non-finite clock reading and the counters survive", () => {
  let t = 1_000_000;
  const dedupe = new SettlementEventDedupe({ ttlMs: 1_000, now: () => t });
  dedupe.checkAndRecord("a");
  t = Number.NaN;
  assert.throws(
    () => dedupe.stats(),
    /SettlementEventDedupe: clock must return a finite number of milliseconds since the epoch, got NaN/,
  );
  t = 1_000_000;
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 1,
    evictions: 0,
  });
});

test("the stats object is a detached copy, distinct on every call", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: 60_000, now: clock.now });
  dedupe.checkAndRecord("a");
  const first = dedupe.stats();
  const second = dedupe.stats();
  assert.notEqual(first, second);
  assert.deepEqual(first, second);
  first.hits = 999;
  first.size = 999;
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 1,
    evictions: 0,
  });
});

test("stats.size is the live count and matches the size getter", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: 1_000, now: clock.now });
  dedupe.checkAndRecord("a");
  clock.advance(500);
  dedupe.checkAndRecord("b");
  clock.advance(500);
  assert.equal(dedupe.stats().size, dedupe.size);
  assert.equal(dedupe.stats().size, 1);
  assert.equal(dedupe.stats().misses, 2);
});

test("clear zeroes every counter, evictions included", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 60_000,
    maxEntries: 1,
    now: clock.now,
  });
  dedupe.checkAndRecord("a");
  dedupe.checkAndRecord("b");
  dedupe.checkAndRecord("b");
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 1,
    misses: 2,
    evictions: 1,
  });
  dedupe.clear();
  assert.deepEqual(dedupe.stats(), {
    size: 0,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.equal(dedupe.checkAndRecord("b"), false);
  assert.deepEqual(dedupe.stats(), {
    size: 1,
    hits: 0,
    misses: 1,
    evictions: 0,
  });
});

test("snapshots carry no counters and a restored store starts at zero", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: 60_000, now: clock.now });
  dedupe.checkAndRecord("a");
  dedupe.checkAndRecord("a");
  const snapshot = dedupe.exportSnapshot();
  assert.deepEqual(Object.keys(snapshot), ["v", "entries"]);
  const restored = SettlementEventDedupe.restore(
    JSON.parse(JSON.stringify(snapshot)),
    { ttlMs: 60_000, now: clock.now },
  );
  assert.deepEqual(restored.stats(), {
    size: 1,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.equal(restored.checkAndRecord("a"), true);
  assert.deepEqual(restored.stats(), {
    size: 1,
    hits: 1,
    misses: 0,
    evictions: 0,
  });
});

test("restore load-time drops are not counted as evictions", () => {
  const clock = fakeClock();
  const snapshot = {
    v: 1,
    entries: [
      ["old", 1_000_000 - 5_000],
      ["a", 1_000_000],
      ["b", 1_000_000],
      ["c", 1_000_000],
    ],
  };
  const restored = SettlementEventDedupe.restore(snapshot, {
    ttlMs: 1_000,
    maxEntries: 2,
    now: clock.now,
  });
  assert.deepEqual(restored.stats(), {
    size: 2,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.deepEqual(
    [restored.has("old"), restored.has("a"), restored.has("b"), restored.has("c")],
    [false, false, true, true],
  );
});

test("a signed-snapshot restore also starts the counters at zero", () => {
  const clock = fakeClock();
  const dedupe = new SettlementEventDedupe({
    ttlMs: 60_000,
    maxEntries: 1,
    now: clock.now,
  });
  dedupe.checkAndRecord("a");
  dedupe.checkAndRecord("b");
  const envelope = dedupe.exportSignedSnapshot("stats-pin-secret");
  const restored = SettlementEventDedupe.restoreSignedSnapshot(
    envelope,
    "stats-pin-secret",
    { ttlMs: 60_000, maxEntries: 1, now: clock.now },
  );
  assert.deepEqual(restored.stats(), {
    size: 1,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
});
