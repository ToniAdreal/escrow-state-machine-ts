/**
 * actOnStaleEscrows pins an omitted `at` to the screening `now` (backlog #1517).
 *
 * The behaviour is already right — `src/stateMachine.ts` resolves
 * `const atIso = atOpt ?? now.toISOString()` and hands it to the action as
 * `context.at` — but no test nails it down. The sibling deadline executor
 * has the pin (`test/expireOverdueAt.test.ts`: every EXPIRE entry's `at`
 * is byte-identical to the screening `now`), and dataquest's stale
 * executor has its twin (`test/actOnStaleAtDefaultsToNow.test.ts`,
 * backlog #1406, which was a real bug fix: the omitted `at` used to
 * stamp the wall clock). The only existing entry.at assertion on this
 * side (`test/actOnStaleRolePolicy.test.ts`) dispatches with an explicit
 * `{ at: NOW }`, so it pins the explicit pin, not the omitted default —
 * and the default path is the one a caller actually leans on when they
 * pass no `opts` at all.
 *
 * This file pins the default: omitted `at` means "stamp the screening
 * `now`", an explicit pin still wins, a custom action that dispatches
 * with its own `at` is not steered by `context.at`, and a dry run
 * rehearses the same pin the live run then stamps.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Escrow, actOnStaleEscrows } from "../src/index.js";

const NOW = new Date("2026-10-06T12:00:00.000Z");
const DAY = 24 * 3600_000;
const iso = (d: Date): string => d.toISOString();
const daysAgo = (n: number): string => iso(new Date(NOW.getTime() - n * DAY));

function fundedAt(id: string, at: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", "initial deposit", 1000, { at });
  return escrow;
}

/** FUNDED 30d ago — stale against the 7-day budget, EXPIRE edge legal. */
function staleFunded(id: string): Escrow {
  return fundedAt(id, daysAgo(30));
}

const BUDGET = { FUNDED: 7 * DAY, VERIFIED: 7 * DAY, DISPUTED: 7 * DAY };

describe("actOnStaleEscrows pins omitted at to the screening now", () => {
  it("omitted at: the action receives the screening now as context.at, byte-identical", () => {
    const escrow = staleFunded("omitted-at");
    const seenAt: string[] = [];
    const results = actOnStaleEscrows(
      [escrow],
      (e, context) => {
        seenAt.push(context.at);
        e.dispatch("EXPIRE", undefined, undefined, { at: context.at });
      },
      BUDGET,
      NOW
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]!.acted, true);
    assert.deepEqual(seenAt, [NOW.toISOString()]);
    // The probe that motivated this pin: the screening instant is
    // 2026-10-06 while the wall clock runs 2026-12-01 — a wall-clock
    // stamp would be ~56 days later than the screening decision.
    assert.equal(results[0]!.entry?.event, "EXPIRE");
    assert.equal(results[0]!.entry?.at, NOW.toISOString());
    assert.equal(escrow.history[escrow.history.length - 1]!.at, NOW.toISOString());
  });

  it("an explicit at pin (string) still wins over the screening now", () => {
    const pin = "2026-10-07T09:30:00.000Z";
    const escrow = staleFunded("explicit-at");
    const seenAt: string[] = [];
    const results = actOnStaleEscrows(
      [escrow],
      (e, context) => {
        seenAt.push(context.at);
        e.dispatch("EXPIRE", undefined, undefined, { at: context.at });
      },
      BUDGET,
      NOW,
      { at: pin }
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]!.acted, true);
    assert.deepEqual(seenAt, [pin]);
    assert.equal(results[0]!.entry?.at, pin);
  });

  it("an explicit at pin as a Date still wins over the screening now", () => {
    const pin = new Date("2026-10-08T00:00:00.000Z");
    const escrow = staleFunded("explicit-date-at");
    const seenAt: string[] = [];
    const results = actOnStaleEscrows(
      [escrow],
      (e, context) => {
        seenAt.push(context.at);
        e.dispatch("EXPIRE", undefined, undefined, { at: context.at });
      },
      BUDGET,
      NOW,
      { at: pin }
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]!.acted, true);
    assert.deepEqual(seenAt, [pin.toISOString()]);
    assert.equal(results[0]!.entry?.at, pin.toISOString());
  });

  it("omitted at stamps every batch entry with the same screening now", () => {
    const batch = ["b1", "b2", "b3"].map((id) => staleFunded(id));
    const seenAt: string[] = [];
    const results = actOnStaleEscrows(
      batch,
      (e, context) => {
        seenAt.push(context.at);
        e.dispatch("EXPIRE", undefined, undefined, { at: context.at });
      },
      BUDGET,
      NOW
    );
    assert.equal(results.length, 3);
    assert.ok(results.every((r) => r.acted));
    assert.deepEqual(seenAt, [NOW.toISOString(), NOW.toISOString(), NOW.toISOString()]);
    assert.ok(results.every((r) => r.entry?.at === NOW.toISOString()));
    assert.ok(
      batch.every((e) => e.history[e.history.length - 1]!.at === NOW.toISOString())
    );
  });

  it("a custom action dispatching with its own at is not steered by context.at", () => {
    const ownPin = "2026-10-05T00:00:00.000Z";
    const escrow = staleFunded("own-at");
    const seenAt: string[] = [];
    const results = actOnStaleEscrows(
      [escrow],
      (e, context) => {
        seenAt.push(context.at);
        // Deliberately ignores context.at: the action owns its timestamp.
        e.dispatch("EXPIRE", undefined, undefined, { at: ownPin });
      },
      BUDGET,
      NOW
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]!.acted, true);
    assert.deepEqual(seenAt, [NOW.toISOString()]);
    assert.equal(results[0]!.entry?.at, ownPin);
    assert.notEqual(results[0]!.entry?.at, NOW.toISOString());
  });

  it("a past screening now stamps that past instant, never the wall clock", () => {
    // Everything lives in the past relative to the wall clock: the
    // screening `now` pins the entry, and the wall clock stays out.
    const pastNow = new Date("2026-09-01T00:00:00.000Z");
    const pastDaysAgo = (n: number): string =>
      iso(new Date(pastNow.getTime() - n * DAY));
    const escrow = fundedAt("past-screening", pastDaysAgo(40));
    const results = actOnStaleEscrows(
      [escrow],
      (e, context) => e.dispatch("EXPIRE", undefined, undefined, { at: context.at }),
      BUDGET,
      pastNow
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]!.acted, true);
    assert.equal(results[0]!.entry?.at, pastNow.toISOString());
    assert.equal(escrow.history[escrow.history.length - 1]!.at, "2026-09-01T00:00:00.000Z");
  });

  it("dry run shares the pin: rehearsal then live stamp the same instant", () => {
    const escrow = staleFunded("dry-run-pin");
    const seenAt: string[] = [];
    const action = (e: Escrow, context: { at: string }): void => {
      seenAt.push(context.at);
      e.dispatch("EXPIRE", undefined, undefined, { at: context.at });
    };
    // Rehearsal: nothing is called, nothing changes.
    const rehearsal = actOnStaleEscrows([escrow], action, BUDGET, NOW, {
      dryRun: true,
    });
    assert.deepEqual(
      rehearsal.map((r) => [r.acted, r.wouldAct, r.entry]),
      [[false, true, undefined]]
    );
    assert.deepEqual(seenAt, []);
    assert.equal(escrow.state, "FUNDED");
    assert.equal(escrow.history.length, 1);
    // Live run on the same batch stamps the same screening instant the
    // rehearsal predicted — rehearsal == live, no wall-clock drift
    // between the two runs.
    const live = actOnStaleEscrows([escrow], action, BUDGET, NOW);
    assert.equal(live.length, 1);
    assert.equal(live[0]!.acted, true);
    assert.deepEqual(seenAt, [NOW.toISOString()]);
    assert.equal(live[0]!.entry?.at, NOW.toISOString());
    // And a live-only run on a fresh batch stamps byte-identically.
    const control = staleFunded("dry-run-control");
    const controlResults = actOnStaleEscrows([control], action, BUDGET, NOW);
    assert.equal(
      JSON.stringify(live[0]!.entry),
      JSON.stringify(controlResults[0]!.entry)
    );
  });
});
