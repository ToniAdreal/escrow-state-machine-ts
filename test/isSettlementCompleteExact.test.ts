import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  createQuorum,
  depositAmountFromHistory,
  dispatchArbitration,
  isSettlementComplete,
  verifyHistoryChain,
} from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

/** Escrow funded with the golden 10630.00, still in progress. */
function fundedEscrow(id = "esc-1"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630);
  assert.equal(escrow.state, "FUNDED");
  return escrow;
}

/** Escrow sitting in DISPUTED: CREATED → FUNDED(10630) → DISPUTED. */
function disputedEscrow(id = "esc-1"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("DISPUTE");
  assert.equal(escrow.state, "DISPUTED");
  return escrow;
}

/** Quorum with the first `n` signers approved (5/9 rule). */
function quorumWith(n: number) {
  const quorum = createQuorum({ threshold: 5, signers: SIGNERS });
  for (let i = 0; i < n; i++) quorum.approve(SIGNERS[i]!);
  return quorum;
}

/** 70/30 split of the golden 10630.00 locked balance, in cents. */
const SPLIT_70_30 = { creatorCents: 744100, sponsorCents: 318900 };

/** 70/30 split of the 9630.00 still locked after a 1000 tranche, in cents. */
const SPLIT_70_30_AFTER_TRANCHE = { creatorCents: 674100, sponsorCents: 288900 };

/** Live RELEASED escrow (plain release of the golden 10630.00). */
function releasedEscrow(id = "esc-1"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("SUBMIT_MILESTONE");
  escrow.dispatch("VERIFY_PASS");
  escrow.dispatch("RELEASE");
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** Build the settlement report the exact check reads, with the same
 * synthesized deposit breakdown the implementation uses, so the tests
 * pin the mechanism (balanced / totals) as well as the verdict. */
function reportFor(escrow: Escrow) {
  const total = depositAmountFromHistory(escrow.history, escrow.id);
  return buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: {
      creatorPool: total,
      baseFee: 0,
      complexityMultiplier: 1,
      loyaltyDiscount: 0,
      oracleFee: 0,
      adjustedBaseFee: 0,
      deposit: total,
    },
    settlement: { proFeeBps: 500 },
  });
}

/**
 * Hand-restored RELEASED escrow whose FUND carries a sub-cent amount.
 * Dispatch can never produce this (amounts are rounded to cents on
 * dispatch, backlog #542), but the parsers still accept legacy
 * snapshots carrying sub-cent amounts — the exact case #1637 closes.
 */
function restoredReleasedSubCentFund(): Escrow {
  return Escrow.fromJSON({
    id: "exact-subcent-fund",
    state: "RELEASED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100.005 },
      { seq: 2, event: "SUBMIT_MILESTONE", from: "FUNDED", to: "MILESTONE_SUBMITTED", at: "2026-01-01T00:01:00.000Z" },
      { seq: 3, event: "VERIFY_PASS", from: "MILESTONE_SUBMITTED", to: "VERIFIED", at: "2026-01-01T00:02:00.000Z" },
      { seq: 4, event: "RELEASE", from: "VERIFIED", to: "RELEASED", at: "2026-01-01T00:03:00.000Z" },
    ],
  });
}

/** Hand-restored REFUNDED escrow with the same sub-cent FUND, no tranches. */
function restoredRefundedSubCentFund(): Escrow {
  return Escrow.fromJSON({
    id: "exact-subcent-refund",
    state: "REFUNDED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100.005 },
      { seq: 2, event: "DISPUTE", from: "FUNDED", to: "DISPUTED", at: "2026-01-01T00:01:00.000Z" },
      { seq: 3, event: "ARBITRATE_REFUND", from: "DISPUTED", to: "REFUNDED", at: "2026-01-01T00:02:00.000Z" },
    ],
  });
}

/** Hand-restored REFUNDED escrow with a sub-cent FUND and a sub-cent tranche. */
function restoredRefundedSubCentTranche(): Escrow {
  return Escrow.fromJSON({
    id: "exact-subcent-refund-tranche",
    state: "REFUNDED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100.005 },
      { seq: 2, event: "PARTIAL_RELEASE", from: "FUNDED", to: "FUNDED", at: "2026-01-01T00:01:00.000Z", amount: 10.005 },
      { seq: 3, event: "DISPUTE", from: "FUNDED", to: "DISPUTED", at: "2026-01-01T00:02:00.000Z" },
      { seq: 4, event: "ARBITRATE_REFUND", from: "DISPUTED", to: "REFUNDED", at: "2026-01-01T00:03:00.000Z" },
    ],
  });
}

/**
 * Hand-restored RELEASED escrow whose sub-cent tranche makes the
 * settlement report unbuildable: the batch settler rounds the 10.005
 * tranche to 10.01, so the cumulative released (100.01) exceeds the
 * 100.00 gross and the builder throws instead of minting a report.
 */
function restoredReleasedOverReleasedTranche(): Escrow {
  return Escrow.fromJSON({
    id: "exact-subcent-tranche",
    state: "RELEASED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100 },
      { seq: 2, event: "PARTIAL_RELEASE", from: "FUNDED", to: "FUNDED", at: "2026-01-01T00:01:00.000Z", amount: 10.005 },
      { seq: 3, event: "SUBMIT_MILESTONE", from: "FUNDED", to: "MILESTONE_SUBMITTED", at: "2026-01-01T00:02:00.000Z" },
      { seq: 4, event: "VERIFY_PASS", from: "MILESTONE_SUBMITTED", to: "VERIFIED", at: "2026-01-01T00:03:00.000Z" },
      { seq: 5, event: "RELEASE", from: "VERIFIED", to: "RELEASED", at: "2026-01-01T00:04:00.000Z" },
    ],
  });
}

describe("isSettlementComplete exact mode (backlog #1637)", () => {
  it("plain RELEASE is exactly complete", () => {
    const escrow = releasedEscrow();
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
    assert.equal(reportFor(escrow).balanced, true);
  });

  it("ARBITRATE_RELEASE is exactly complete", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "release");
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("ARBITRATE_SPLIT is exactly complete", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
      split: SPLIT_70_30,
    });
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("ARBITRATE_REFUND is exactly complete", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "refund");
    assert.equal(escrow.state, "REFUNDED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("RELEASE after prior PARTIAL_RELEASE tranches is exactly complete (batch conservation)", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    escrow.dispatch("PARTIAL_RELEASE", undefined, 2000);
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    escrow.dispatch("RELEASE");
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
    assert.equal(reportFor(escrow).balanced, true);
  });

  it("REFUNDED after a prior PARTIAL_RELEASE is exactly complete", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    escrow.dispatch("DISPUTE");
    dispatchArbitration(escrow, quorumWith(5), "refund");
    assert.equal(escrow.state, "REFUNDED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("ARBITRATE_SPLIT after a prior tranche is exactly complete", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    escrow.dispatch("DISPUTE");
    dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
      split: SPLIT_70_30_AFTER_TRANCHE,
    });
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("top-up FUND then RELEASE is exactly complete", () => {
    const escrow = new Escrow("esc-1");
    escrow.dispatch("FUND", undefined, 10000);
    escrow.dispatch("FUND", undefined, 630);
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    escrow.dispatch("RELEASE");
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("FUNDED is not exactly complete", () => {
    assert.equal(isSettlementComplete(fundedEscrow(), { exact: true }), false);
  });

  it("DISPUTED is not exactly complete", () => {
    assert.equal(isSettlementComplete(disputedEscrow(), { exact: true }), false);
  });

  it("EXPIRED after funding is not exactly complete", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("EXPIRE");
    assert.equal(escrow.state, "EXPIRED");
    assert.equal(isSettlementComplete(escrow, { exact: true }), false);
  });

  it("default behavior is unchanged: no opts, { exact: false } and {} all agree", () => {
    const released = releasedEscrow();
    assert.equal(isSettlementComplete(released), true);
    assert.equal(isSettlementComplete(released, { exact: false }), true);
    assert.equal(isSettlementComplete(released, {}), true);
    const funded = fundedEscrow();
    assert.equal(isSettlementComplete(funded), false);
    assert.equal(isSettlementComplete(funded, { exact: false }), false);
    assert.equal(isSettlementComplete(funded, {}), false);
  });

  it("sub-cent FUND RELEASED: default true, exact false (the gap this option closes)", () => {
    const escrow = restoredReleasedSubCentFund();
    assert.equal(escrow.state, "RELEASED");
    // The default predicate cannot see the shortfall: terminal, locked 0.
    assert.equal(isSettlementComplete(escrow), true);
    // The report's cent-rounded party totals (100.01) cannot equal the
    // sub-cent deposit (100.005).
    const report = reportFor(escrow);
    assert.equal(report.balanced, false);
    assert.equal(report.totalInflow, 100.01);
    assert.equal(report.totalOutflow, 100.01);
    assert.equal(report.deposit.deposit, 100.005);
    assert.equal(isSettlementComplete(escrow, { exact: true }), false);
  });

  it("sub-cent FUND REFUNDED with no tranches: exact still true (full refund conserves)", () => {
    const escrow = restoredRefundedSubCentFund();
    assert.equal(escrow.state, "REFUNDED");
    assert.equal(isSettlementComplete(escrow), true);
    assert.equal(reportFor(escrow).balanced, true);
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("sub-cent FUND + sub-cent tranche REFUNDED: default true, exact false", () => {
    const escrow = restoredRefundedSubCentTranche();
    assert.equal(escrow.state, "REFUNDED");
    assert.equal(isSettlementComplete(escrow), true);
    assert.equal(reportFor(escrow).balanced, false);
    assert.equal(isSettlementComplete(escrow, { exact: true }), false);
  });

  it("over-released sub-cent tranche RELEASED: report unbuildable, exact fails closed to false", () => {
    const escrow = restoredReleasedOverReleasedTranche();
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow), true);
    assert.throws(
      () => reportFor(escrow),
      /cumulative released 100.01 exceeds gross 100/,
    );
    assert.equal(isSettlementComplete(escrow, { exact: true }), false);
  });

  it("non-boolean exact throws the dataquest-shaped error", () => {
    const escrow = releasedEscrow();
    for (const bad of ["yes", 1, 0, null, {}, []]) {
      assert.throws(
        () => isSettlementComplete(escrow, { exact: bad as never }),
        /invalid isSettlementComplete: exact must be a boolean, got /,
      );
    }
  });

  it("non-object opts throws", () => {
    const escrow = releasedEscrow();
    for (const bad of [null, "exact", 42, []]) {
      assert.throws(
        () => isSettlementComplete(escrow, bad as never),
        /invalid isSettlementComplete: opts must be an object/,
      );
    }
  });

  it("non-Escrow with opts still throws the escrow error first", () => {
    assert.throws(
      () => isSettlementComplete(null as never, { exact: true }),
      /invalid isSettlementComplete: escrow must be an Escrow, got /,
    );
  });

  it("is pure with exact: state, history and snapshot are unchanged, chain still verifies", () => {
    const escrow = releasedEscrow();
    const beforeState = escrow.state;
    const beforeHistory = JSON.stringify(escrow.history);
    const beforeSnapshot = JSON.stringify(escrow.toJSON());

    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);

    assert.equal(escrow.state, beforeState);
    assert.equal(JSON.stringify(escrow.history), beforeHistory);
    assert.equal(JSON.stringify(escrow.toJSON()), beforeSnapshot);
    assert.equal(verifyHistoryChain(escrow.history), true);
  });
});
