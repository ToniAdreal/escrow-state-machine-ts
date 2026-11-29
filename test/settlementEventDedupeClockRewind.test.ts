import test from "node:test";
import assert from "node:assert/strict";
import { SettlementEventDedupe } from "../src/index.js";

/**
 * `SettlementEventDedupe` clock-rewind behaviour (backlog #1464, the
 * escrow-side peer of the dataquest `PayoutEventDedupe` #1453 item).
 *
 * The dedupe's TTL comparisons are `t - prev < ttlMs`, and
 * `checkAndRecord` used to record a first sighting at the raw
 * injected-clock reading. When the clock jumps backwards (NTP
 * correction, a VM restore), an id recorded during the rewind was
 * stamped with the rewound time; once the clock recovered, that
 * entry aged by the rewind amount on top of its real age, so it
 * expired early and a replay arriving inside its nominal TTL was
 * re-admitted as a first sighting. The duplicate direction was
 * already fail-closed — a negative `t - prev` still counts as a
 * duplicate — but the recording direction quietly shortened the
 * window. Rules under test:
 *  - a first sighting is recorded at the monotonic floor: never
 *    earlier than the latest time the store has observed, so a
 *    rewind cannot backdate a record (the fix clamps the recorded
 *    timestamp to that floor)
 *  - the clamped entry still expires at its nominal TTL boundary —
 *    the rewind does not retain it past TTL + rewind, and the
 *    boundary matches `checkAndRecord` exactly at `ttlMs`
 *  - the duplicate direction stays fail-closed while the clock is
 *    rewound (a negative `t - prev` still reports a duplicate),
 *    `size` still counts the entry, and `exportSnapshot` carries
 *    the clamped timestamp
 *  - `restore()` seeds the floor from the snapshot's entries, so a
 *    restart onto a rewound clock cannot backdate new records
 *    either; `clear()` keeps the floor (the process has still
 *    observed the later time), it only drops the tracked ids
 *  - the normal path is unchanged: without a rewind, records carry
 *    the clock reading exactly
 */

const TTL = 3_600_000;
const T0 = 1_700_000_000_000;
const REWIND = 1_800_000; // 30 minutes

function mutableClock(start = T0) {
  let t = start;
  return {
    now: () => t,
    set: (value: number) => {
      t = value;
    },
  };
}

/** Record evt-1 at T0, rewind 30 min, record evt-2, restore to T0. */
function rewoundDedupe() {
  const clock = mutableClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: TTL, now: clock.now });
  assert.equal(dedupe.checkAndRecord("evt-1"), false);
  clock.set(T0 - REWIND);
  assert.equal(dedupe.checkAndRecord("evt-2"), false);
  clock.set(T0);
  return { clock, dedupe };
}

test("rewound clock: id recorded during the rewind keeps its nominal TTL", () => {
  const { clock, dedupe } = rewoundDedupe();

  // 1 ms before the nominal boundary both ids are still duplicates.
  clock.set(T0 + TTL - 1);
  assert.equal(dedupe.has("evt-1"), true);
  assert.equal(dedupe.has("evt-2"), true);
  assert.equal(dedupe.checkAndRecord("evt-2"), true);

  // Exactly at the boundary both expire — the rewound record was
  // never backdated, so evt-2 is not already gone.
  clock.set(T0 + TTL);
  assert.equal(dedupe.has("evt-1"), false);
  assert.equal(dedupe.has("evt-2"), false);
  assert.equal(dedupe.checkAndRecord("evt-2"), false);
});

test("rewound clock: the rewound entry is not retained past TTL + rewind", () => {
  const { clock, dedupe } = rewoundDedupe();

  // TTL + rewind after T0: long past the nominal expiry of both ids.
  clock.set(T0 + TTL + REWIND);
  assert.equal(dedupe.has("evt-2"), false);
  assert.equal(dedupe.checkAndRecord("evt-2"), false);
  assert.equal(dedupe.has("evt-1"), false);
});

test("rewound clock: duplicate direction stays fail-closed while rewound", () => {
  const clock = mutableClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: TTL, now: clock.now });
  assert.equal(dedupe.checkAndRecord("evt-1"), false);
  assert.equal(dedupe.size, 1);

  // Rewind 30 min: the entry's first-seen time is now in the future,
  // so the negative `t - prev` still counts as a duplicate.
  clock.set(T0 - REWIND);
  assert.equal(dedupe.checkAndRecord("evt-1"), true);
  assert.equal(dedupe.has("evt-1"), true);
  assert.equal(dedupe.size, 1);
  assert.equal(dedupe.stats().hits, 1);
  assert.equal(dedupe.stats().misses, 1);
});

test("rewound clock: snapshot export carries the clamped timestamp", () => {
  const { clock, dedupe } = rewoundDedupe();

  // evt-2 was recorded while the clock read T0 - 30 min, but its
  // exported timestamp is the monotonic floor T0, not the rewound
  // reading — the pin that makes the TTL assertions above hold.
  assert.deepEqual(dedupe.exportSnapshot(), {
    v: 1,
    entries: [
      ["evt-1", T0],
      ["evt-2", T0],
    ],
  });

  clock.set(T0 + TTL - 1);
  assert.equal(dedupe.size, 2);
  clock.set(T0 + TTL);
  assert.equal(dedupe.size, 0);
});

test("rewound clock: restore seeds the monotonic floor from the snapshot", () => {
  const clockA = mutableClock();
  const first = new SettlementEventDedupe({ ttlMs: TTL, now: clockA.now });
  assert.equal(first.checkAndRecord("evt-1"), false);
  const snapshot = first.exportSnapshot();

  // Restart onto a clock rewound 30 min, then restore: evt-1 is
  // still live (its timestamp is in the future of the rewound
  // clock), and a new record must not be backdated to the rewound
  // reading.
  const clockB = mutableClock(T0 - REWIND);
  const restored = SettlementEventDedupe.restore(snapshot, {
    ttlMs: TTL,
    now: clockB.now,
  });
  assert.equal(restored.checkAndRecord("evt-2"), false);

  clockB.set(T0 + TTL - 1);
  assert.equal(restored.has("evt-1"), true);
  assert.equal(restored.has("evt-2"), true);
  clockB.set(T0 + TTL);
  assert.equal(restored.has("evt-1"), false);
  assert.equal(restored.has("evt-2"), false);
});

test("clear keeps the monotonic floor: a cleared store still refuses to backdate", () => {
  const clock = mutableClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: TTL, now: clock.now });
  assert.equal(dedupe.checkAndRecord("evt-1"), false);
  dedupe.clear();
  assert.equal(dedupe.size, 0);

  // The ids are gone, but the process has still observed T0: a new
  // record made while the clock is rewound is stamped at T0.
  clock.set(T0 - REWIND);
  assert.equal(dedupe.checkAndRecord("evt-2"), false);
  clock.set(T0);
  assert.deepEqual(dedupe.exportSnapshot(), {
    v: 1,
    entries: [["evt-2", T0]],
  });
  clock.set(T0 + TTL - 1);
  assert.equal(dedupe.has("evt-2"), true);
  clock.set(T0 + TTL);
  assert.equal(dedupe.has("evt-2"), false);
});

test("no rewind: records carry the clock reading exactly", () => {
  const clock = mutableClock();
  const dedupe = new SettlementEventDedupe({ ttlMs: TTL, now: clock.now });
  assert.equal(dedupe.checkAndRecord("evt-1"), false);
  clock.set(T0 + 1_000);
  assert.equal(dedupe.checkAndRecord("evt-2"), false);
  assert.deepEqual(dedupe.exportSnapshot(), {
    v: 1,
    entries: [
      ["evt-1", T0],
      ["evt-2", T0 + 1_000],
    ],
  });
});
