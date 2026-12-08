/**
 * Standalone `replay()` tests (backlog #1621).
 *
 * dataquest has `export function replay(history, opts?)` (its
 * `TaskState` is the last entry's `to`, empty history -> `"DRAFT"`);
 * escrow had only `Escrow.fromHistory` (a live rebuild) and
 * `stateAtFromHistory` (time travel), no bare "where did this log
 * end" reader. `replay(history, opts?)` closes that gap: same
 * `parseEscrowHistory` checklist as `fromHistory`, empty history ->
 * `"CREATED"`, keyed chains need the same `auditKey` a rehydration
 * would, and a broken log throws instead of returning a guessed
 * state.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  replay,
  stateAtFromHistory,
  type EscrowHistoryEntry,
} from "../src/index.js";

const T1 = "2026-03-01T10:00:00.000Z";
const T2 = "2026-03-01T11:00:00.000Z";
const T3 = "2026-03-01T12:00:00.000Z";
const T4 = "2026-03-01T13:00:00.000Z";
const T5 = "2026-03-01T14:00:00.000Z";

/** Escrow driven CREATED -> FUNDED -> MILESTONE_SUBMITTED -> VERIFIED. */
function goldenEscrow(id = "escrow-replay-1"): Escrow {
  const e = new Escrow(id);
  e.dispatch("FUND", "sponsor deposit", 10630, { at: T1 });
  e.dispatch("SUBMIT_MILESTONE", "creator delivers KPI bundle", undefined, {
    at: T2,
  });
  e.dispatch("VERIFY_PASS", "oracle attestation ok", undefined, { at: T3 });
  return e;
}

/** Escrow driven all the way to the RELEASED terminal state. */
function releasedEscrow(id = "escrow-replay-2"): Escrow {
  const e = goldenEscrow(id);
  e.dispatch("RELEASE", "pay out", undefined, { at: T4 });
  return e;
}

/** The golden escrow's history as a detached plain-JSON value. */
function goldenHistory(id?: string): EscrowHistoryEntry[] {
  return JSON.parse(JSON.stringify(goldenEscrow(id).history));
}

/** Same history with every hash-chain field stripped (legacy form). */
function hashlessHistory(id?: string): EscrowHistoryEntry[] {
  return goldenHistory(id).map((e) => {
    const { prevHash: _p, hash: _h, ...rest } = e;
    return rest as EscrowHistoryEntry;
  });
}

describe("replay(history, opts?)", () => {
  it("replays a golden history to its final state", () => {
    assert.equal(replay(goldenHistory()), "VERIFIED");
  });

  it("replays a terminal history to the terminal state", () => {
    const live = releasedEscrow();
    assert.equal(live.state, "RELEASED");
    assert.equal(
      replay(JSON.parse(JSON.stringify(live.history))),
      "RELEASED",
    );
  });

  it("replays a single-entry history to that entry's to state", () => {
    const history = goldenHistory().slice(0, 1);
    assert.equal(history[0]!.to, "FUNDED");
    assert.equal(replay(history), "FUNDED");
  });

  it("empty history replays to CREATED, the genesis state", () => {
    assert.equal(replay([]), "CREATED");
  });

  it("agrees with Escrow.fromHistory on the same history", () => {
    const history = goldenHistory();
    const rebuilt = Escrow.fromHistory("escrow-replay-1", history);
    assert.equal(replay(history), rebuilt.state);
    const released = releasedEscrow();
    const releasedHistory = JSON.parse(JSON.stringify(released.history));
    assert.equal(
      replay(releasedHistory),
      Escrow.fromHistory("escrow-replay-2", releasedHistory).state,
    );
  });

  it("agrees with stateAtFromHistory at the last entry's timestamp", () => {
    const history = goldenHistory();
    assert.equal(
      replay(history),
      stateAtFromHistory(history, T3),
    );
    // And time travel one step back still sees the earlier state.
    assert.equal(stateAtFromHistory(history, T2), "MILESTONE_SUBMITTED");
    assert.equal(replay(history), "VERIFIED");
  });

  it("replays a legacy hashless history without inventing a chain", () => {
    assert.equal(replay(hashlessHistory()), "VERIFIED");
    // The entries stay hashless: replay reads the log, it does not chain it.
    const hashless = hashlessHistory();
    replay(hashless);
    assert.equal(hashless[0]!.hash, undefined);
    assert.equal(hashless[0]!.prevHash, undefined);
  });

  it("replays a keyed chain when the same auditKey is supplied", () => {
    const keyed = new Escrow("escrow-replay-keyed", {
      auditKey: "audit-secret-2026",
    });
    keyed.dispatch("FUND", "sponsor deposit", 10630, { at: T1 });
    keyed.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
      at: T2,
    });
    keyed.dispatch("VERIFY_PASS", "oracle ok", undefined, { at: T3 });
    keyed.dispatch("RELEASE", "pay out", undefined, { at: T4 });
    const history = JSON.parse(JSON.stringify(keyed.history));
    assert.equal(replay(history, { auditKey: "audit-secret-2026" }), "RELEASED");
    // A Buffer key carrying the same bytes is the same key.
    assert.equal(
      replay(history, { auditKey: Buffer.from("audit-secret-2026") }),
      "RELEASED",
    );
  });

  it("a keyed chain fails closed without its auditKey", () => {
    const keyed = new Escrow("escrow-replay-keyed-2", {
      auditKey: "audit-secret-2026",
    });
    keyed.dispatch("FUND", "sponsor deposit", 10630, { at: T1 });
    const history = JSON.parse(JSON.stringify(keyed.history));
    assert.throws(() => replay(history), /invalid snapshot: history/);
  });

  it("a keyed chain fails closed with the wrong auditKey", () => {
    const keyed = new Escrow("escrow-replay-keyed-3", {
      auditKey: "audit-secret-2026",
    });
    keyed.dispatch("FUND", "sponsor deposit", 10630, { at: T1 });
    keyed.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
      at: T2,
    });
    const history = JSON.parse(JSON.stringify(keyed.history));
    assert.throws(
      () => replay(history, { auditKey: "someone-elses-secret" }),
      /invalid snapshot: history/,
    );
  });

  it("a tampered chained entry throws instead of returning a guessed state", () => {
    const history = goldenHistory();
    history[0]!.amount = 10631; // the FUND amount the chain was built over
    assert.throws(() => replay(history), /hash chain is broken/);
  });

  it("a seq gap throws", () => {
    const history = goldenHistory();
    history.splice(1, 1); // drop seq 2, leaving 1, 3
    assert.throws(() => replay(history), /invalid snapshot/);
  });

  it("a from/to discontinuity throws", () => {
    const history = goldenHistory();
    history[1]!.from = "CREATED"; // entry 2 must start where entry 1 ended
    assert.throws(() => replay(history), /invalid snapshot/);
  });

  it("a non-array history throws", () => {
    assert.throws(() => replay("not-a-history"), /invalid history/);
    assert.throws(() => replay(null), /invalid history/);
  });

  it("is pure: the input log is byte-identical after the call", () => {
    const history = goldenHistory();
    const before = JSON.stringify(history);
    assert.equal(replay(history), "VERIFIED");
    assert.equal(JSON.stringify(history), before);
    // A frozen input replays fine: nothing is written back into it.
    const frozen = Object.freeze(
      goldenHistory().map((e) => Object.freeze(e)),
    );
    assert.equal(replay(frozen), "VERIFIED");
  });
});
