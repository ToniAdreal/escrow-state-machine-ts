import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  calculateDeposit,
  createQuorum,
  dispatchArbitration,
} from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

/** Escrow sitting in DISPUTED: CREATED → FUNDED(10630) → DISPUTED. */
function disputedEscrow(id = "esc-1"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630);
  escrow.dispatch("DISPUTE");
  assert.equal(escrow.state, "DISPUTED");
  assert.equal(escrow.history.length, 2);
  return escrow;
}

/** Quorum scoped to a split outcome for one escrow, 5/9 approved. */
function splitScopedQuorum(escrowId = "esc-1") {
  const quorum = createQuorum({
    threshold: 5,
    signers: SIGNERS,
    statementScope: { escrowId, outcome: "split" },
  });
  for (let i = 0; i < 5; i++) quorum.approve(SIGNERS[i]!);
  return quorum;
}

function reportFor(escrow: Escrow) {
  return buildSettlementReport({
    escrowId: "esc-1",
    history: escrow.history,
    finalState: "RELEASED",
    deposit: calculateDeposit({
      creatorPool: 10000,
      baseFee: 600,
      complexityMultiplier: 1.0,
      loyaltyDiscount: 30,
      oracleFee: 60,
    }),
    settlement: { proFeeBps: 500 },
  });
}

describe("split amounts are caller-asserted, not quorum-endorsed (backlog #1554)", () => {
  it("a split-scoped quorum dispatches a 99/1 split: the vote endorses the outcome, not the division", () => {
    // Backlog #1554: QuorumStatementScope binds escrowId + outcome
    // only — it has no amount field — and dispatchArbitration forwards
    // opts.split verbatim, checking only that the two shares sum to
    // the still-locked balance. A caller with dispatch rights can
    // therefore take a quorum that voted "split" and settle 99/1.
    const escrow = disputedEscrow();
    const quorum = splitScopedQuorum();

    assert.equal(
      dispatchArbitration(escrow, quorum, "split", undefined, {
        split: { creatorCents: 1052370, sponsorCents: 10630 },
      }),
      "RELEASED",
    );
    assert.deepEqual(
      escrow.history[escrow.history.length - 1]!.splitCents,
      { creatorCents: 1052370, sponsorCents: 10630 },
    );

    const report = reportFor(escrow);
    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 10630,
      creator: 10523.7,
      sponsor: 106.3,
      proFee: 526.19,
      referralCredits: 0,
      creatorNet: 9997.51,
      totalOutflow: 10630,
      balanced: true,
    });
    assert.equal(report.balanced, true);
  });

  it("the same quorum shape dispatches 1/99 as readily as 99/1", () => {
    // The mirror image: nothing about the quorum — same scope, same
    // threshold, same signers — prefers one division over the other.
    // The division is the caller's, not the arbitrators'.
    const escrow = disputedEscrow();
    const quorum = splitScopedQuorum();

    assert.equal(
      dispatchArbitration(escrow, quorum, "split", undefined, {
        split: { creatorCents: 10630, sponsorCents: 1052370 },
      }),
      "RELEASED",
    );
    assert.deepEqual(
      escrow.history[escrow.history.length - 1]!.splitCents,
      { creatorCents: 10630, sponsorCents: 1052370 },
    );

    const report = reportFor(escrow);
    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 10630,
      creator: 106.3,
      sponsor: 10523.7,
      proFee: 5.32,
      referralCredits: 0,
      creatorNet: 100.98,
      totalOutflow: 10630,
      balanced: true,
    });
    assert.equal(report.balanced, true);
  });

  it("buildSettlementReport accepts any legs summing to the locked remainder (50/50)", () => {
    // The report's sum check is an arithmetic guardrail, not an
    // endorsement of the division: any two legs adding up to the
    // still-locked 10,630 report as a balanced split. (A mismatched
    // sum still refuses fail-closed — pinned in
    // test/settlementReportSplit.test.ts.)
    const escrow = disputedEscrow();
    dispatchArbitration(escrow, splitScopedQuorum(), "split", undefined, {
      split: { creatorCents: 531500, sponsorCents: 531500 },
    });

    const report = reportFor(escrow);
    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 10630,
      creator: 5315,
      sponsor: 5315,
      proFee: 265.75,
      referralCredits: 0,
      creatorNet: 5049.25,
      totalOutflow: 10630,
      balanced: true,
    });
    assert.equal(report.balanced, true);
  });
});
