import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementReports,
  buildSettlementWebhook,
  calculateDeposit,
  createQuorum,
  diffSettlementReports,
  dispatchArbitration,
  parseSettlementReportCsv,
  parseSettlementReportJson,
  reconcileSettlements,
  renderReport,
  renderReportCsv,
  renderReportJson,
  settleArbitrationSplitCents,
  summarizeSettlementReports,
  verifySettlementWebhook,
} from "../src/index.js";
import type { SettlementReport } from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

const SECRET = "whsec_test_split_report_20261202";
const FIXED_NOW = "2026-12-02T14:00:00.000Z";

/** Escrow sitting in DISPUTED: CREATED → FUNDED(10630) → DISPUTED. */
function disputedEscrow(id = "esc-1"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630);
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

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function splitEscrow(
  id = "esc-1",
  split: { creatorCents: number; sponsorCents: number } = SPLIT_70_30,
  opts: { settlementRef?: string } = {},
): Escrow {
  const escrow = disputedEscrow(id);
  dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
    split,
    ...(opts.settlementRef !== undefined
      ? { settlementRef: opts.settlementRef }
      : {}),
  });
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

function splitReport(
  escrow: Escrow,
  extra: Record<string, unknown> = {},
): SettlementReport {
  return buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
    ...extra,
  });
}

/**
 * Strip the hash chain from a snapshot history (delete prevHash/hash
 * from every entry): the history becomes legacy hashless, so the
 * report builder's chain check passes it through and the split
 * branch's own guards are the ones that fire — the same technique
 * the parser tests use to reach the entry validators.
 */
function stripChain(history: readonly unknown[]): void {
  for (const entry of history as Record<string, unknown>[]) {
    delete entry.prevHash;
    delete entry.hash;
  }
}

describe("buildSettlementReport split branch (backlog #1535)", () => {
  it("reports the golden 70/30 split with outcome \"split\"", () => {
    const report = splitReport(splitEscrow());

    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 10630,
      creator: 7441,
      sponsor: 3189,
      proFee: 372.05,
      referralCredits: 0,
      creatorNet: 7068.95,
      totalOutflow: 10630,
      balanced: true,
    });
    assert.equal(report.settlement, undefined);
    assert.deepEqual(report.parties, [
      { party: "sponsor", label: "Sponsor (depositor)", inflow: 3189, outflow: 10630, net: -7441 },
      { party: "creator", label: "Creator (payee)", inflow: 7068.95, outflow: 0, net: 7068.95 },
      { party: "platform", label: "Platform (pro fee)", inflow: 372.05, outflow: 0, net: 372.05 },
      { party: "referrer", label: "Referrer (referral credits)", inflow: 0, outflow: 0, net: 0 },
    ]);
    assert.equal(report.totalInflow, 10630);
    assert.equal(report.totalOutflow, 10630);
    assert.equal(report.balanced, true);
    assert.equal(report.eventCount, 3);
    assert.equal(report.terminalSeq, 3);
    assert.equal(typeof report.terminalHash, "string");
  });

  it("agrees with settleArbitrationSplitCents at exactly x100", () => {
    const report = splitReport(splitEscrow());
    const cents = settleArbitrationSplitCents({
      grossCents: 1063000,
      creatorCents: 744100,
      proFeeBps: 500,
    });

    assert.equal(report.splitSettlement!.gross * 100, cents.grossCents);
    assert.equal(report.splitSettlement!.creator * 100, cents.creatorCents);
    assert.equal(report.splitSettlement!.sponsor * 100, cents.sponsorCents);
    assert.equal(report.splitSettlement!.proFee * 100, cents.proFeeCents);
    assert.equal(
      report.splitSettlement!.creatorNet * 100,
      cents.creatorNetCents,
    );
    assert.equal(
      report.splitSettlement!.totalOutflow * 100,
      cents.totalOutflowCents,
    );
    assert.equal(report.splitSettlement!.balanced, cents.balanced);
  });

  it("settles the 100/0 boundary: creator takes all, fee on the full leg", () => {
    const report = splitReport(
      splitEscrow("esc-full-creator", {
        creatorCents: 1063000,
        sponsorCents: 0,
      }),
    );

    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 10630,
      creator: 10630,
      sponsor: 0,
      proFee: 531.5,
      referralCredits: 0,
      creatorNet: 10098.5,
      totalOutflow: 10630,
      balanced: true,
    });
    assert.equal(report.parties[0]!.inflow, 0);
    assert.equal(report.parties[1]!.inflow, 10098.5);
    assert.equal(report.parties[2]!.inflow, 531.5);
    assert.equal(report.balanced, true);
  });

  it("settles the 0/100 boundary: sponsor refunded in full, no fee", () => {
    const report = splitReport(
      splitEscrow("esc-full-sponsor", {
        creatorCents: 0,
        sponsorCents: 1063000,
      }),
    );

    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 10630,
      creator: 0,
      sponsor: 10630,
      proFee: 0,
      referralCredits: 0,
      creatorNet: 0,
      totalOutflow: 10630,
      balanced: true,
    });
    assert.equal(report.parties[0]!.inflow, 10630);
    assert.equal(report.parties[1]!.inflow, 0);
    assert.equal(report.parties[2]!.inflow, 0);
    assert.equal(report.balanced, true);
  });

  it("nets a prior partial release: the split divides only the remainder", () => {
    const escrow = new Escrow("esc-1");
    escrow.dispatch("FUND", undefined, 10630);
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    escrow.dispatch("DISPUTE");
    dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
      split: { creatorCents: 674100, sponsorCents: 288900 },
    });

    // Locked remainder 9630.00: 70% creator 6741, 30% sponsor 2889.
    const report = splitReport(escrow);

    assert.equal(report.outcome, "split");
    assert.deepEqual(report.splitSettlement, {
      gross: 9630,
      creator: 6741,
      sponsor: 2889,
      proFee: 337.05,
      referralCredits: 0,
      creatorNet: 6403.95,
      totalOutflow: 9630,
      balanced: true,
    });
    // Default: the prior tranche's fee is folded into the creator
    // row (the trail records only the released amount, not its split).
    assert.equal(report.parties[0]!.inflow, 2889);
    assert.equal(report.parties[1]!.inflow, 7403.95);
    assert.equal(report.parties[2]!.inflow, 337.05);
    assert.equal(report.parties[3]!.inflow, 0);
    assert.equal(report.totalInflow, 10630);
    assert.equal(report.totalOutflow, 10630);
    assert.equal(report.balanced, true);
  });

  it("splits a prior tranche at its recorded rate with priorTrancheSettlements", () => {
    const escrow = new Escrow("esc-1");
    escrow.dispatch("FUND", undefined, 10630);
    escrow.dispatch("PARTIAL_RELEASE", undefined, 1000);
    escrow.dispatch("DISPUTE");
    dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
      split: { creatorCents: 674100, sponsorCents: 288900 },
    });

    const report = splitReport(escrow, {
      priorTrancheSettlements: [{ released: 1000, proFeeBps: 500 }],
    });

    // Tranche at its own rate: net 950 + fee 50; split leg unchanged.
    assert.equal(report.parties[1]!.inflow, 7353.95);
    assert.equal(report.parties[2]!.inflow, 387.05);
    assert.equal(report.totalInflow, 10630);
    assert.equal(report.balanced, true);
  });

  it("fails closed when the terminal entry has no splitCents", () => {
    const escrow = splitEscrow();
    const snapshot = escrow.toJSON();
    stripChain(snapshot.history);
    delete snapshot.history[snapshot.history.length - 1]!.splitCents;

    assert.throws(
      () =>
        buildSettlementReport({
          escrowId: escrow.id,
          history: snapshot.history,
          finalState: "RELEASED",
          deposit: goldenDeposit(),
          settlement: { proFeeBps: 500 },
        }),
      /cannot build settlement report for esc-1: ARBITRATE_SPLIT entry has no splitCents \(the split amounts are the event\)/,
    );
  });

  it("fails closed when the split sums do not match the locked balance", () => {
    const escrow = splitEscrow();
    const snapshot = escrow.toJSON();
    stripChain(snapshot.history);
    snapshot.history[snapshot.history.length - 1]!.splitCents = {
      creatorCents: 744100,
      sponsorCents: 318901,
    };

    assert.throws(
      () =>
        buildSettlementReport({
          escrowId: escrow.id,
          history: snapshot.history,
          finalState: "RELEASED",
          deposit: goldenDeposit(),
          settlement: { proFeeBps: 500 },
        }),
      /cannot build settlement report for esc-1: split amounts must equal the locked balance: creator 744100 \+ sponsor 318901 = 1063001 cents but 1063000 cents are still locked/,
    );
  });

  it("fails closed on a malformed splitCents share", () => {
    const escrow = splitEscrow();
    const snapshot = escrow.toJSON();
    stripChain(snapshot.history);
    snapshot.history[snapshot.history.length - 1]!.splitCents = {
      creatorCents: -5,
      sponsorCents: 1063005,
    };

    assert.throws(
      () =>
        buildSettlementReport({
          escrowId: escrow.id,
          history: snapshot.history,
          finalState: "RELEASED",
          deposit: goldenDeposit(),
          settlement: { proFeeBps: 500 },
        }),
      /cannot build settlement report for esc-1: split creatorCents must be a non-negative safe integer number of cents, got -5/,
    );
  });

  it("requires settlement parameters for a split escrow", () => {
    const escrow = splitEscrow();

    assert.throws(
      () =>
        buildSettlementReport({
          escrowId: escrow.id,
          history: escrow.history,
          finalState: escrow.state,
          deposit: goldenDeposit(),
        }),
      /cannot build settlement report for esc-1: settlement parameters \(proFeeBps\) are required for a split escrow/,
    );
  });

  it("carries the terminal entry's settlementRef", () => {
    const report = splitReport(
      splitEscrow("esc-1", SPLIT_70_30, { settlementRef: "wire-split-001" }),
    );

    assert.equal(report.settlementRef, "wire-split-001");
    assert.equal(report.outcome, "split");
  });

  it("charges referral credits against the creator leg only", () => {
    const report = splitReport(splitEscrow(), {
      settlement: { proFeeBps: 500, referralCredits: 100 },
    });

    assert.equal(report.splitSettlement!.referralCredits, 100);
    assert.equal(report.splitSettlement!.creatorNet, 6968.95);
    assert.equal(report.splitSettlement!.sponsor, 3189);
    assert.equal(report.parties[1]!.inflow, 6968.95);
    assert.equal(report.parties[3]!.inflow, 100);
    assert.equal(report.balanced, true);
  });

  it("is not interchangeable with a full-release report", () => {
    const split = splitReport(splitEscrow("esc-1"));
    const releasedEscrow = new Escrow("esc-1");
    releasedEscrow.dispatch("FUND", undefined, 10630);
    releasedEscrow.dispatch("SUBMIT_MILESTONE");
    releasedEscrow.dispatch("VERIFY_PASS");
    releasedEscrow.dispatch("RELEASE");
    const released = buildSettlementReport({
      escrowId: releasedEscrow.id,
      history: releasedEscrow.history,
      finalState: releasedEscrow.state,
      deposit: goldenDeposit(),
      settlement: { proFeeBps: 500 },
    });

    assert.equal(split.outcome, "split");
    assert.equal(released.outcome, "released");
    assert.equal(split.splitSettlement !== undefined, true);
    assert.equal(released.settlement !== undefined, true);
    assert.equal(released.splitSettlement, undefined);
    const diff = diffSettlementReports(split, released);
    assert.deepEqual(diff.outcomeChanged, { from: "split", to: "released" });
    assert.ok(diff.splitSettlementChanged !== undefined);
    assert.ok(diff.settlementChanged !== undefined);
  });

  it("is accepted by the batch summary, reconciliation, and webhook", () => {
    const split = splitReport(splitEscrow("esc-split"));
    const releasedEscrow = new Escrow("esc-released");
    releasedEscrow.dispatch("FUND", undefined, 10630);
    releasedEscrow.dispatch("SUBMIT_MILESTONE");
    releasedEscrow.dispatch("VERIFY_PASS");
    releasedEscrow.dispatch("RELEASE");
    const released = buildSettlementReport({
      escrowId: releasedEscrow.id,
      history: releasedEscrow.history,
      finalState: releasedEscrow.state,
      deposit: goldenDeposit(),
      settlement: { proFeeBps: 500 },
    });

    const summary = summarizeSettlementReports(
      buildSettlementReports([
        {
          escrowId: split.escrowId,
          history: splitEscrow("esc-split").history,
          finalState: "RELEASED",
          deposit: goldenDeposit(),
          settlement: { proFeeBps: 500 },
        },
      ]),
    );
    assert.equal(summary.outcomes.split, 1);
    assert.equal(summary.outcomes.released, 0);
    assert.equal(summary.balanced, true);

    const reconciled = reconcileSettlements([split, released], [
      { escrowId: "esc-split", amount: 10630 },
      { escrowId: "esc-released", amount: 10630 },
    ]);
    assert.deepEqual(
      reconciled.matched.map((r) => r.escrowId),
      ["esc-split", "esc-released"],
    );
    assert.equal(reconciled.amountMismatch.length, 0);

    const { payload, signature } = buildSettlementWebhook(split, {
      secret: SECRET,
      now: FIXED_NOW,
      eventId: "evt-split-1",
    });
    assert.equal(payload.outcome, "split");
    assert.equal(verifySettlementWebhook(payload, signature, SECRET), true);
  });

  it("round-trips through the CSV and JSON renderers", () => {
    const report = splitReport(splitEscrow());

    const csv = renderReportCsv(report);
    assert.equal(renderReportCsv(parseSettlementReportCsv(csv)), csv);
    assert.ok(csv.includes(",split,"));

    const json = renderReportJson(report);
    const parsed = parseSettlementReportJson(json);
    assert.deepEqual(parsed, report);
    assert.deepEqual(parsed.splitSettlement, report.splitSettlement);

    const text = renderReport(report);
    assert.ok(
      text.includes(
        "Arbitrated split: $10,630.00 divided $7,441.00 to the creator / $3,189.00 to the sponsor (fee $372.05 on the creator leg, net $7,068.95), nothing remains locked.",
      ),
    );
  });

  it("diffs two split reports by their split figures", () => {
    const a = splitReport(splitEscrow("esc-1"));
    const b = splitReport(
      splitEscrow("esc-1", { creatorCents: 531500, sponsorCents: 531500 }),
    );

    const diff = diffSettlementReports(a, b);
    assert.equal(diff.outcomeChanged, undefined);
    assert.deepEqual(diff.splitSettlementChanged, {
      from: a.splitSettlement,
      to: b.splitSettlement,
    });
    assert.equal(diffSettlementReports(a, a).splitSettlementChanged, undefined);
    assert.deepEqual(diffSettlementReports(a, a), {});
  });
});
