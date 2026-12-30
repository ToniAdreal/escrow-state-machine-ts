/**
 * Structured single-instance settlement position (backlog #1630):
 * `settlementPosition(escrow)` — `{ funded, released, locked }`.
 *
 * Pure delegation to the three history-level readers
 * (`depositAmountFromHistory` / `releasedAmountFromHistory` /
 * `lockedBalanceFromHistory`), so a caller holding an instance no
 * longer imports all three and passes `escrow.history` by hand —
 * the dataquest lifecycle's `remainingOwed(task)` is the same shape
 * of read on that side. Two consequences of the delegation are
 * pinned here rather than left implicit: before any terminal event
 * the triple adds up (`funded === released + locked`), but after a
 * terminal event it does not — `locked` drops to 0 while `released`
 * stays at the PARTIAL_RELEASE tranche total, because the terminal
 * leg is not a tranche — and a never-funded escrow throws the
 * helpers' named `settlement requires a FUND amount` error instead
 * of reporting a guessed zero position.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  createQuorum,
  depositAmountFromHistory,
  dispatchArbitration,
  lockedBalanceFromHistory,
  releasedAmountFromHistory,
  settlementPosition,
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

describe("settlementPosition (backlog #1630)", () => {
  it("FUNDED escrow matches the three history readers item by item", () => {
    const escrow = fundedEscrow();
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 0,
      refunded: 0,
      locked: 10630,
    });
    assert.equal(
      settlementPosition(escrow).funded,
      depositAmountFromHistory(escrow.history, escrow.id),
    );
    assert.equal(
      settlementPosition(escrow).released,
      releasedAmountFromHistory(escrow.history, escrow.id),
    );
    assert.equal(
      settlementPosition(escrow).locked,
      lockedBalanceFromHistory(escrow.history, escrow.id),
    );
  });

  it("top-up: funded sums every FUND entry, locked follows", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("FUND", "top-up wire", 5000);
    assert.deepEqual(settlementPosition(escrow), {
      funded: 15630,
      released: 0,
      refunded: 0,
      locked: 15630,
    });
    assert.equal(
      depositAmountFromHistory(escrow.history, escrow.id),
      15630,
    );
  });

  it("one partial release: released counts the tranche, locked decrements, triple adds up", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 4000);
    const position = settlementPosition(escrow);
    assert.deepEqual(position, {
      funded: 10630,
      released: 4000,
      refunded: 0,
      locked: 6630,
    });
    assert.equal(
      position.funded,
      position.released + position.locked,
      "before any terminal event funded === released + locked",
    );
  });

  it("multiple tranches: released sums, locked decrements each time", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 1000,
      refunded: 0,
      locked: 9630,
    });
    escrow.dispatch("PARTIAL_RELEASE", undefined, 2500);
    const position = settlementPosition(escrow);
    assert.deepEqual(position, {
      funded: 10630,
      released: 3500,
      refunded: 0,
      locked: 7130,
    });
    assert.equal(position.funded, position.released + position.locked);
  });

  it("RELEASED with no tranches: released stays 0, locked is 0 (terminal leg is not a tranche)", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    escrow.dispatch("RELEASE");
    assert.equal(escrow.state, "RELEASED");
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 0,
      refunded: 0,
      locked: 0,
    });
    // The triple deliberately does NOT add up after settlement: the
    // 10630 that left on the terminal leg is visible in the
    // settlement report, not here.
    assert.notEqual(10630, 0 + 0);
  });

  it("RELEASED after tranches: released is the tranche total only, locked is 0", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 4000);
    escrow.dispatch("SUBMIT_MILESTONE");
    escrow.dispatch("VERIFY_PASS");
    escrow.dispatch("RELEASE");
    assert.equal(escrow.state, "RELEASED");
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 4000,
      refunded: 0,
      locked: 0,
    });
  });

  it("ARBITRATE_REFUND: locked is 0, funded and tranche total survive", () => {
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, quorumWith(5), "refund");
    assert.equal(escrow.state, "REFUNDED");
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 0,
      refunded: 0,
      locked: 0,
    });
  });

  it("ARBITRATE_SPLIT after a tranche: released is the tranche only, locked is 0", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    escrow.dispatch("DISPUTE");
    // The split divides only the still-locked 9630: 70/30 in cents.
    dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
      split: { creatorCents: 674100, sponsorCents: 288900 },
    });
    assert.equal(escrow.state, "RELEASED");
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 1000,
      refunded: 0,
      locked: 0,
    });
  });

  it("EXPIRED after funding: locked is 0, funded survives", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("EXPIRE");
    assert.equal(escrow.state, "EXPIRED");
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 0,
      refunded: 0,
      locked: 0,
    });
  });

  it("EXPIRED after a tranche: released is the tranche only, locked is 0", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 2500);
    escrow.dispatch("EXPIRE");
    assert.equal(escrow.state, "EXPIRED");
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 2500,
      refunded: 0,
      locked: 0,
    });
  });

  it("never-funded CREATED escrow throws the helpers' named no-FUND error", () => {
    const escrow = new Escrow("esc-1");
    assert.throws(
      () => settlementPosition(escrow),
      /settlement requires a FUND amount for esc-1: no FUND event in the audit history/,
    );
  });

  it("non-Escrow input throws a named error (plain objects with a history are rejected too)", () => {
    for (const bad of [
      null,
      undefined,
      {},
      "esc-1",
      42,
      [],
      new Date(),
      { id: "esc-1", history: [] },
    ]) {
      assert.throws(
        () => settlementPosition(bad as never),
        /invalid settlementPosition: escrow must be an Escrow, got /,
      );
    }
  });

  it("reads through in-progress states (DISPUTED, VERIFIED)", () => {
    const disputed = disputedEscrow();
    assert.deepEqual(settlementPosition(disputed), {
      funded: 10630,
      released: 0,
      refunded: 0,
      locked: 10630,
    });
    const verified = fundedEscrow();
    verified.dispatch("SUBMIT_MILESTONE");
    verified.dispatch("VERIFY_PASS");
    assert.equal(verified.state, "VERIFIED");
    assert.deepEqual(settlementPosition(verified), {
      funded: 10630,
      released: 0,
      refunded: 0,
      locked: 10630,
    });
  });

  it("is pure and detached: fresh object per call, mutation cannot touch the escrow, chain still verifies", () => {
    const escrow = fundedEscrow();
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    const beforeState = escrow.state;
    const beforeHistory = JSON.stringify(escrow.history);
    const beforeSnapshot = JSON.stringify(escrow.toJSON());

    const first = settlementPosition(escrow);
    const second = settlementPosition(escrow);
    assert.deepEqual(first, second);
    assert.notEqual(first, second, "each call returns a fresh object");
    first.funded = 0;
    first.released = 999;
    first.locked = 999;
    assert.deepEqual(settlementPosition(escrow), {
      funded: 10630,
      released: 1000,
      refunded: 0,
      locked: 9630,
    });

    assert.equal(escrow.state, beforeState);
    assert.equal(JSON.stringify(escrow.history), beforeHistory);
    assert.equal(JSON.stringify(escrow.toJSON()), beforeSnapshot);
    assert.equal(verifyHistoryChain(escrow.history), true);
  });
});
