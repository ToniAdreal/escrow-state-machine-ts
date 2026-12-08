import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  createQuorum,
  dispatchArbitration,
  isSettlementComplete,
  lockedBalanceFromHistory,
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

describe("isSettlementComplete (backlog #1626)", () => {
  it("plain RELEASE is complete", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    assert.equal(isSettlementComplete(escrow), false);
    escrow.dispatch("RELEASE");
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow), true);
  });

  it("RELEASE with a settlementRef is complete (ref is not required)", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    escrow.dispatch("RELEASE", undefined, undefined, {
      settlementRef: "0xabc123",
    });
    assert.equal(escrow.state, "RELEASED");
    assert.equal(isSettlementComplete(escrow), true);
  });

  it("ARBITRATE_RELEASE is complete despite carrying no settlementRef", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "release");
    assert.equal(escrow.state, "RELEASED");
    assert.equal(
      escrow.history.at(-1)!.settlementRef,
      undefined,
      "arbitration release carries no ref by construction",
    );
    assert.equal(isSettlementComplete(escrow), true);
  });

  it("ARBITRATE_SPLIT is complete (lands in RELEASED)", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
      split: SPLIT_70_30,
    });
    assert.equal(escrow.state, "RELEASED");
    assert.equal(escrow.history.at(-1)!.event, "ARBITRATE_SPLIT");
    assert.equal(isSettlementComplete(escrow), true);
  });

  it("ARBITRATE_REFUND is complete", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "refund");
    assert.equal(escrow.state, "REFUNDED");
    assert.equal(isSettlementComplete(escrow), true);
  });

  it("EXPIRED from CREATED (never funded) is not complete", () => {
    const escrow = new Escrow("esc-1");
    escrow.dispatch("EXPIRE");
    assert.equal(escrow.state, "EXPIRED");
    assert.equal(isSettlementComplete(escrow), false);
  });

  it("EXPIRED after funding is not complete", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("EXPIRE");
    assert.equal(escrow.state, "EXPIRED");
    assert.equal(isSettlementComplete(escrow), false);
  });

  it("CREATED with an empty history is not complete", () => {
    const escrow = new Escrow("esc-1");
    assert.equal(escrow.history.length, 0);
    assert.equal(isSettlementComplete(escrow), false);
  });

  it("FUNDED is not complete", () => {
    assert.equal(isSettlementComplete(fundedEscrow()), false);
  });

  it("FUNDED after a partial release is not complete (still locked)", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    assert.equal(escrow.state, "FUNDED");
    assert.equal(lockedBalanceFromHistory(escrow.history), 9630);
    assert.equal(isSettlementComplete(escrow), false);
  });

  it("DISPUTED is not complete", () => {
    assert.equal(isSettlementComplete(disputedEscrow()), false);
  });

  it("VERIFIED (pre-release) is not complete", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    assert.equal(escrow.state, "VERIFIED");
    assert.equal(isSettlementComplete(escrow), false);
  });

  it("terminal locked balance is 0 for RELEASED, REFUNDED and EXPIRED alike (invariant, not a discriminator)", () => {
    const released = fundedEscrow("esc-released");
    released.dispatch("SUBMIT_MILESTONE");
    released.dispatch("VERIFY_PASS");
    released.dispatch("RELEASE");

    const refunded = disputedEscrow("esc-refunded");
    dispatchArbitration(refunded, quorumWith(5), "refund");

    const expired = fundedEscrow("esc-expired");
    expired.dispatch("EXPIRE");

    // The locked==0 conjunct pins this invariant: it holds for the
    // expired escrow too, which is NOT complete — so locked==0 alone
    // never decides completeness, the state check does.
    for (const escrow of [released, refunded, expired]) {
      assert.equal(lockedBalanceFromHistory(escrow.history), 0);
    }
    assert.equal(isSettlementComplete(released), true);
    assert.equal(isSettlementComplete(refunded), true);
    assert.equal(isSettlementComplete(expired), false);
  });

  it("non-Escrow input throws a named error", () => {
    for (const bad of [null, undefined, {}, "esc-1", 42, [], new Date()]) {
      assert.throws(
        () => isSettlementComplete(bad as never),
        /invalid isSettlementComplete: escrow must be an Escrow, got /,
      );
    }
  });

  it("is pure: state, history and snapshot are unchanged, chain still verifies", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    escrow.dispatch("RELEASE");
    const beforeState = escrow.state;
    const beforeHistory = JSON.stringify(escrow.history);
    const beforeSnapshot = JSON.stringify(escrow.toJSON());

    assert.equal(isSettlementComplete(escrow), true);
    assert.equal(isSettlementComplete(escrow), true);

    assert.equal(escrow.state, beforeState);
    assert.equal(JSON.stringify(escrow.history), beforeHistory);
    assert.equal(JSON.stringify(escrow.toJSON()), beforeSnapshot);
    assert.equal(verifyHistoryChain(escrow.history), true);
  });

  it("reads the live state: false before release, true after", () => {
    const escrow = fundedEscrow();
    assert.equal(isSettlementComplete(escrow), false);
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    assert.equal(isSettlementComplete(escrow), false);
    escrow.dispatch("RELEASE");
    assert.equal(isSettlementComplete(escrow), true);
  });
});
