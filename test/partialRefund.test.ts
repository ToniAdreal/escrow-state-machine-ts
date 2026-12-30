import test from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  allowedEvents,
  buildSettlementReport,
  calculateDeposit,
  lockedBalanceFromHistory,
  openChargebackLedger,
  refundedAmountFromHistory,
  releasedAmountFromHistory,
  settlePartialRefund,
  settlePartialRefundCents,
  settlementPosition,
  transition,
} from "../src/index.js";

/**
 * #1944: PARTIAL_REFUND — the refund-side mirror of PARTIAL_RELEASE.
 * Partial delivery (part of the scope cancelled, the rest still
 * locked) previously had no auditable form: the only refund paths
 * were terminal arbitration / expiry. A partial refund is a FUNDED
 * self-loop with a mandatory amount capped at the still-locked
 * balance (funded - released - refunded); terminal settlement
 * branches net prior refund tranches so returned money is never
 * released or refunded twice.
 */

const T0 = "2026-03-01T00:00:00.000Z";
const T1 = "2026-03-01T00:00:01.000Z";
const T2 = "2026-03-01T00:00:02.000Z";
const T3 = "2026-03-01T00:00:03.000Z";
const T4 = "2026-03-01T00:00:04.000Z";


function deposit1000() {
  return calculateDeposit({
    creatorPool: 1000,
    baseFee: 0,
    complexityMultiplier: 1,
    loyaltyDiscount: 0,
    oracleFee: 0,
  });
}

function fundedEscrow(id: string, amount = 1000): Escrow {
  const e = new Escrow(id);
  e.dispatch("FUND", "sponsor", amount, { at: T0 });
  return e;
}

test("PARTIAL_REFUND from FUNDED stays FUNDED and records the tranche", () => {
  const e = fundedEscrow("prf-1");
  assert.equal(transition("FUNDED", "PARTIAL_REFUND"), "FUNDED");
  assert.ok(allowedEvents("FUNDED").includes("PARTIAL_REFUND"));
  assert.equal(
    e.dispatch("PARTIAL_REFUND", "sponsor", 250, {
      at: T1,
      refundRef: "rfnd_1",
    }),
    "FUNDED",
  );
  const entry = e.history[1];
  assert.equal(entry!.event, "PARTIAL_REFUND");
  assert.equal(entry!.from, "FUNDED");
  assert.equal(entry!.to, "FUNDED");
  assert.equal(entry!.amount, 250);
  assert.equal(entry!.refundRef, "rfnd_1");
  assert.equal(refundedAmountFromHistory(e.history, "prf-1"), 250);
  assert.equal(lockedBalanceFromHistory(e.history, "prf-1"), 750);
  assert.deepEqual(settlementPosition(e), {
    funded: 1000,
    released: 0,
    refunded: 250,
    locked: 750,
  });
});

test("release and refund tranches share one locked balance", () => {
  const e = fundedEscrow("prf-2");
  e.dispatch("PARTIAL_RELEASE", "milestone 1", 400, { at: T1 });
  e.dispatch("PARTIAL_REFUND", "scope cut", 250, { at: T2 });
  assert.equal(releasedAmountFromHistory(e.history, "prf-2"), 400);
  assert.equal(refundedAmountFromHistory(e.history, "prf-2"), 250);
  assert.equal(lockedBalanceFromHistory(e.history, "prf-2"), 350);
  // Either side overdrawing the shared balance is refused whole.
  assert.throws(
    () => e.dispatch("PARTIAL_REFUND", "too much", 351, { at: T3 }),
    /partial refund exceeds locked balance: refund 351 exceeds locked 350/,
  );
  assert.throws(
    () => e.dispatch("PARTIAL_RELEASE", "too much", 351, { at: T3 }),
    /partial release exceeds locked balance: release 351 exceeds locked 350/,
  );
  assert.equal(e.history.length, 3);
  assert.equal(e.state, "FUNDED");
});

test("refunding exactly the remaining balance is legal and stays PARTIAL_REFUND", () => {
  const e = fundedEscrow("prf-3", 500);
  assert.equal(e.dispatch("PARTIAL_REFUND", "all of it", 500, { at: T1 }), "FUNDED");
  assert.equal(e.history[1]!.event, "PARTIAL_REFUND");
  assert.equal(lockedBalanceFromHistory(e.history, "prf-3"), 0);
  // Not silently rewritten as a terminal refund.
  assert.equal(e.state, "FUNDED");
  assert.throws(
    () => e.dispatch("PARTIAL_REFUND", "one cent more", 0.01, { at: T2 }),
    /partial refund exceeds locked balance: refund 0.01 exceeds locked 0/,
  );
});

test("zero, missing and malformed refund amounts are refused with no residue", () => {
  const e = fundedEscrow("prf-4");
  assert.throws(
    () => e.dispatch("PARTIAL_REFUND", "no amount"),
    /amount is required on PARTIAL_REFUND/,
  );
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => e.dispatch("PARTIAL_REFUND", "bad", bad, { at: T1 }),
      /amount must be a finite non-negative number|PARTIAL_REFUND amount must be greater than 0/,
    );
  }
  assert.equal(e.history.length, 1);
  assert.equal(refundedAmountFromHistory(e.history, "prf-4"), 0);
});

test("PARTIAL_REFUND is FUNDED-only", () => {
  const e = fundedEscrow("prf-5");
  e.dispatch("SUBMIT_MILESTONE", "creator", undefined, { at: T1 });
  assert.throws(
    () => e.dispatch("PARTIAL_REFUND", "sponsor", 100, { at: T2 }),
    /invalid transition: PARTIAL_REFUND from MILESTONE_SUBMITTED/,
  );
});

test("amount and refundRef stay off unrelated events", () => {
  const e = fundedEscrow("prf-6");
  assert.throws(
    () => e.dispatch("DISPUTE", "sponsor", 100, { at: T1 }),
    /amount is only accepted on FUND, PARTIAL_RELEASE and PARTIAL_REFUND, not on DISPUTE/,
  );
  assert.throws(
    () =>
      e.dispatch("PARTIAL_RELEASE", "sponsor", 100, {
        at: T1,
        refundRef: "rfnd_x",
      }),
    /refundRef is only accepted on ARBITRATE_REFUND and PARTIAL_REFUND, not on PARTIAL_RELEASE/,
  );
});

test("requireRefundRef gate covers PARTIAL_REFUND", () => {
  const e = new Escrow("prf-7", { requireRefundRef: true });
  e.dispatch("FUND", "sponsor", 1000, { at: T0 });
  assert.throws(
    () => e.dispatch("PARTIAL_REFUND", "sponsor", 100, { at: T1 }),
    /refund reference required: PARTIAL_REFUND must carry a non-empty refundRef/,
  );
  assert.equal(
    e.dispatch("PARTIAL_REFUND", "sponsor", 100, {
      at: T1,
      refundRef: "rfnd_7",
    }),
    "FUNDED",
  );
});

test("terminal release nets prior refund tranches and balances", () => {
  const e = fundedEscrow("prf-8");
  e.dispatch("PARTIAL_REFUND", "scope cut", 250, { at: T1 });
  e.dispatch("PARTIAL_RELEASE", "milestone 1", 300, { at: T2 });
  e.dispatch("SUBMIT_MILESTONE", "creator", undefined, { at: T3 });
  e.dispatch("VERIFY_PASS", "oracle", undefined, {
    at: T4,
    evidence: "kpi-met",
  });
  e.dispatch("RELEASE", "sponsor", undefined, { at: T4 });
  const report = buildSettlementReport({
    escrowId: "prf-8",
    finalState: "RELEASED",
    history: e.history,
    deposit: deposit1000(),
    settlement: { proFeeBps: 500 },
  });
  // Gross is funded minus refunded; sponsor row carries the refund.
  assert.equal(report.settlement!.gross, 750);
  assert.equal(report.balanced, true);
  assert.equal(report.totalInflow, 1000);
  const sponsor = report.parties.find((p) => p.party === "sponsor");
  assert.equal(sponsor!.inflow, 250);
  assert.equal(sponsor!.outflow, 1000);
});

test("terminal refund nets prior refund and release tranches", () => {
  const e = fundedEscrow("prf-9");
  e.dispatch("PARTIAL_RELEASE", "milestone 1", 300, { at: T1 });
  e.dispatch("PARTIAL_REFUND", "scope cut", 200, { at: T2 });
  e.dispatch("DISPUTE", "sponsor", undefined, { at: T3 });
  e.dispatch("ARBITRATE_REFUND", "arbitrator", undefined, { at: T4 });
  const report = buildSettlementReport({
    escrowId: "prf-9",
    finalState: "REFUNDED",
    history: e.history,
    deposit: deposit1000(),
  });
  assert.equal(report.balanced, true);
  const sponsor = report.parties.find((p) => p.party === "sponsor");
  // 500 terminal remainder + 200 already refunded in tranches.
  assert.equal(sponsor!.inflow, 700);
  const creator = report.parties.find((p) => p.party === "creator");
  assert.equal(creator!.inflow, 300);
});

test("arbitrated split divides only the balance net of refunds", () => {
  const e = fundedEscrow("prf-10");
  e.dispatch("PARTIAL_REFUND", "scope cut", 400, { at: T1 });
  e.dispatch("DISPUTE", "sponsor", undefined, { at: T2 });
  // Locked is 600: a split summing to the gross 1000 is refused.
  assert.throws(
    () =>
      e.dispatch("ARBITRATE_SPLIT", "arbitrator", undefined, {
        at: T3,
        split: { creatorCents: 60000, sponsorCents: 40000 },
      }),
    /split amounts must equal the locked balance/,
  );
  e.dispatch("ARBITRATE_SPLIT", "arbitrator", undefined, {
    at: T3,
    split: { creatorCents: 36000, sponsorCents: 24000 },
  });
  const report = buildSettlementReport({
    escrowId: "prf-10",
    finalState: "RELEASED",
    history: e.history,
    deposit: deposit1000(),
    settlement: { proFeeBps: 500 },
  });
  assert.equal(report.outcome, "split");
  assert.equal(report.balanced, true);
  const sponsor = report.parties.find((p) => p.party === "sponsor");
  // 240 split leg + 400 already refunded in tranches.
  assert.equal(sponsor!.inflow, 640);
});

test("settlePartialRefund fee policies reconcile to the tranche", () => {
  const refundFee = settlePartialRefund({
    gross: 1000,
    refunded: 250,
    proFeeBps: 500,
  });
  assert.deepEqual(refundFee, {
    refunded: 250,
    feeSlice: 12.5,
    feeRetained: 0,
    sponsorNet: 250,
    feePolicy: "refund-fee",
    remaining: 750,
  });
  const retainFee = settlePartialRefund({
    gross: 1000,
    refunded: 250,
    proFeeBps: 500,
    feePolicy: "retain-fee",
  });
  assert.equal(retainFee.feeRetained, 12.5);
  assert.equal(retainFee.sponsorNet, 237.5);
  assert.equal(retainFee.sponsorNet + retainFee.feeRetained, 250);
  assert.throws(
    () => settlePartialRefund({ gross: 100, refunded: 101, proFeeBps: 500 }),
    /refunded must not exceed gross/,
  );
  assert.throws(
    () =>
      settlePartialRefund({
        gross: 1000,
        refunded: 250,
        proFeeBps: 500,
        feePolicy: "keep" as never,
      }),
    /feePolicy must be "refund-fee" or "retain-fee"/,
  );
});

test("settlePartialRefundCents is exact half-up", () => {
  // 115 cents at 5000 bps: exact fee slice is 58 cents half-up.
  const r = settlePartialRefundCents({
    grossCents: 100000,
    refundedCents: 115,
    proFeeBps: 5000,
    feePolicy: "retain-fee",
  });
  assert.equal(r.feeSliceCents, 58);
  assert.equal(r.feeRetainedCents, 58);
  assert.equal(r.sponsorNetCents, 57);
  assert.equal(r.sponsorNetCents + r.feeRetainedCents, 115);
  assert.equal(r.remainingCents, 99885);
  assert.throws(
    () =>
      settlePartialRefundCents({
        grossCents: 100,
        refundedCents: 101,
        proFeeBps: 500,
      }),
    /refundedCents must not exceed grossCents/,
  );
});

test("chargeback cap is net of partial-refund tranches", () => {
  const e = fundedEscrow("prf-11");
  e.dispatch("PARTIAL_REFUND", "scope cut", 400, { at: T1 });
  const ledger = openChargebackLedger(e);
  // Net funded is 60000 cents; filing above it is refused even
  // though gross funded was 100000.
  assert.throws(
    () =>
      ledger.recordChargeback({
        chargebackId: "cb-1",
        amountCents: 60001,
        reasonCode: "fraudulent",
      }),
    /chargeback exceeds funded total: .* above the 60000 cents funded/,
  );
  const filed = ledger.recordChargeback({
    chargebackId: "cb-2",
    amountCents: 60000,
    reasonCode: "fraudulent",
  });
  assert.equal(filed.principalCents, 60000);
});

test("snapshot round-trip preserves partial-refund tranches", () => {
  const e = fundedEscrow("prf-12");
  e.dispatch("PARTIAL_REFUND", "scope cut", 125, {
    at: T1,
    refundRef: "rfnd_12",
  });
  const restored = Escrow.fromJSON(
    JSON.parse(JSON.stringify(e.toJSON())) as never,
  );
  assert.equal(restored.state, "FUNDED");
  assert.equal(refundedAmountFromHistory(restored.history, "prf-12"), 125);
  assert.equal(lockedBalanceFromHistory(restored.history, "prf-12"), 875);
});
