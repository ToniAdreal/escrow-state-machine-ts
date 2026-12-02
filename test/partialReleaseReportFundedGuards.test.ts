import test from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementReports,
  calculateDeposit,
  settlePartialRelease,
  summarizeSettlementReports,
} from "../src/index.js";

/**
 * Backlog #1491: `src/settlementReport.ts:1266-1280` guards a FUNDED
 * escrow's partial-release slice against two shapes of caller/history
 * disagreement — an empty audit history, and a history that already
 * contains a release event (a slice on top of a settled escrow would
 * double-count money). Both guards had zero test coverage: the existing
 * FUNDED partial-release tests only ever fed a non-empty, release-free
 * history. The sibling branches are pinned (RELEASED empty history in
 * `test/settlementReport.test.ts:185`, REFUNDED/EXPIRED at `:312`); this
 * file pins the FUNDED branch's pair.
 */

function goldenDeposit() {
  // Portfolio golden vector: pool $10,000, base $600 × 1.0, loyalty −$30,
  // oracle +$60 → deposit $10,630.
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function fundedEscrow(id = "esc-partial-guard") {
  const e = new Escrow(id);
  e.dispatch("FUND", undefined, 10630);
  return e;
}

function releasedEscrow(id = "esc-released-guard") {
  const e = new Escrow(id);
  e.dispatch("FUND", undefined, 10630);
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE");
  return e;
}

function arbitrationReleasedEscrow(id = "esc-arb-released-guard") {
  const e = new Escrow(id);
  e.dispatch("FUND", undefined, 10630);
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_FAIL");
  e.dispatch("ARBITRATE_RELEASE");
  return e;
}

const SLICE = { released: 4252, proFeeBps: 500 };

test("FUNDED + partialRelease + empty history throws the funded-empty error", () => {
  assert.throws(
    () =>
      buildSettlementReport({
        escrowId: "esc-guard-empty",
        history: [],
        finalState: "FUNDED",
        deposit: goldenDeposit(),
        partialRelease: SLICE,
      }),
    /funded escrow has an empty audit history/,
  );
});

test("FUNDED + partialRelease + history containing RELEASE throws the release-event error", () => {
  const escrow = releasedEscrow();
  assert.throws(
    () =>
      buildSettlementReport({
        escrowId: escrow.id,
        history: escrow.history,
        // Caller-supplied finalState disagrees with the trail: the
        // escrow already released, but the caller asks for a FUNDED slice.
        finalState: "FUNDED",
        deposit: goldenDeposit(),
        partialRelease: SLICE,
      }),
    /state is FUNDED but the audit history contains a release event/,
  );
});

test("FUNDED + partialRelease + history containing ARBITRATE_RELEASE throws the same error", () => {
  const escrow = arbitrationReleasedEscrow();
  assert.throws(
    () =>
      buildSettlementReport({
        escrowId: escrow.id,
        history: escrow.history,
        finalState: "FUNDED",
        deposit: goldenDeposit(),
        partialRelease: SLICE,
      }),
    /state is FUNDED but the audit history contains a release event/,
  );
});

test("legal FUNDED + partialRelease still reports the slice (control)", () => {
  const escrow = fundedEscrow("esc-guard-control");
  const report = buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: goldenDeposit(),
    partialRelease: SLICE,
  });
  assert.equal(report.outcome, "partially-released");
  assert.equal(report.remaining, 6378);
  assert.deepEqual(
    report.partialSettlement,
    settlePartialRelease({ gross: 10630, released: 4252, proFeeBps: 500 }),
  );
  assert.ok(report.balanced);
});

test("release-event guard fires before money math: an over-large slice still reports the guard, not over-release", () => {
  const escrow = releasedEscrow("esc-guard-order");
  // A 99,999 slice on a 10,630 deposit would fail the cumulative
  // over-release check on its own — the release-event guard must win,
  // because the disagreement is about the escrow's state, not the amount.
  assert.throws(
    () =>
      buildSettlementReport({
        escrowId: escrow.id,
        history: escrow.history,
        finalState: "FUNDED",
        deposit: goldenDeposit(),
        partialRelease: { released: 99999, proFeeBps: 500 },
      }),
    /state is FUNDED but the audit history contains a release event/,
  );
});

test("both failing calls are pure: source escrows untouched, legal report still works afterwards", () => {
  const released = releasedEscrow("esc-guard-pure");
  const historyBefore = JSON.stringify(released.history);
  assert.throws(
    () =>
      buildSettlementReport({
        escrowId: released.id,
        history: released.history,
        finalState: "FUNDED",
        deposit: goldenDeposit(),
        partialRelease: SLICE,
      }),
    /contains a release event/,
  );
  assert.throws(
    () =>
      buildSettlementReport({
        escrowId: "esc-guard-pure-empty",
        history: [],
        finalState: "FUNDED",
        deposit: goldenDeposit(),
        partialRelease: SLICE,
      }),
    /funded escrow has an empty audit history/,
  );
  // No residue: the source escrow is exactly as it was, and its own
  // legal full-release report still builds.
  assert.equal(released.state, "RELEASED");
  assert.equal(JSON.stringify(released.history), historyBefore);
  const legal = buildSettlementReport({
    escrowId: released.id,
    history: released.history,
    finalState: released.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
  });
  assert.equal(legal.outcome, "released");
  assert.ok(legal.balanced);
});

test("batch wrapper forwards the guard error per entry and does not block later entries", () => {
  const released = releasedEscrow("esc-batch-guard-bad");
  const partial = fundedEscrow("esc-batch-guard-good");
  const full = releasedEscrow("esc-batch-guard-full");
  const results = buildSettlementReports([
    {
      escrowId: released.id,
      history: released.history,
      finalState: "FUNDED",
      deposit: goldenDeposit(),
      partialRelease: SLICE,
    },
    {
      escrowId: partial.id,
      history: partial.history,
      finalState: partial.state,
      deposit: goldenDeposit(),
      partialRelease: SLICE,
    },
    {
      escrowId: full.id,
      history: full.history,
      finalState: full.state,
      deposit: goldenDeposit(),
      settlement: { proFeeBps: 500 },
    },
  ]);
  assert.match(results[0]!.error ?? "", /contains a release event/);
  assert.equal(results[0]!.report, undefined);
  assert.equal(results[1]!.report?.outcome, "partially-released");
  assert.equal(results[2]!.report?.outcome, "released");

  const summary = summarizeSettlementReports(results);
  assert.equal(summary.reports, 2);
  assert.equal(summary.errors, 1);
  assert.equal(summary.outcomes["partially-released"], 1);
  assert.equal(summary.outcomes.released, 1);
});
