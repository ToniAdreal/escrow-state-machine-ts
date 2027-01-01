import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReserveWebhookEvent,
  computeReserveAccrual,
  openReserveFund,
  verifyReserveAuditLog,
  ReserveEventConflictError,
  ReserveReleasesPausedError,
} from "../src/index.js";

const T0 = Date.parse("2027-01-01T00:00:00.000Z");

test("reserve fund: base accrual withholds the policy share of a release", () => {
  const fund = openReserveFund();
  const receipt = fund.accrueRelease({
    eventId: "acc-1",
    escrowId: "esc-1",
    releaseMinor: 100_000,
    atMs: T0,
  });
  assert.equal(receipt.appliedBps, 200);
  assert.equal(receipt.accruedMinor, 2_000);
  assert.equal(receipt.netReleaseMinor, 98_000);
  assert.equal(receipt.stateAfter, "healthy");
  assert.equal(fund.balanceMinor, 2_000);
  assert.equal(fund.reserveRatioBps(), 200);
  assert.equal(fund.releaseGate().allowed, true);
});

test("reserve fund: accrual floors to whole minor units", () => {
  assert.equal(computeReserveAccrual(49, 200), 0);
  assert.equal(computeReserveAccrual(50, 200), 1);
  assert.equal(computeReserveAccrual(10_001, 333), 333);
});

test("reserve fund: ratio exactly on the floor is healthy at the base rate", () => {
  const fund = openReserveFund({
    accrualBps: 100,
    replenishmentAccrualBps: 500,
    floorRatioBps: 100,
    criticalRatioBps: 50,
  });
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  assert.equal(fund.reserveRatioBps(), 100);
  assert.equal(fund.state(), "healthy");
  assert.equal(fund.effectiveAccrualBps(), 100);
});

test("reserve fund: accrual clamps at the reserve cap", () => {
  const fund = openReserveFund({ reserveCapMinor: 1_500 });
  const first = fund.accrueRelease({
    eventId: "a1",
    releaseMinor: 100_000,
    atMs: T0,
  });
  assert.equal(first.accruedMinor, 1_500);
  assert.ok(first.entry.reasons.includes("reserve_cap_reached"));
  const second = fund.accrueRelease({
    eventId: "a2",
    releaseMinor: 100_000,
    atMs: T0 + 1,
  });
  assert.equal(second.accruedMinor, 0);
  assert.equal(fund.balanceMinor, 1_500);
});

test("reserve fund: shortfall beyond seller recovery is covered from the reserve", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  const receipt = fund.coverShortfall({
    eventId: "cb-1",
    escrowId: "esc-1",
    chargebackMinor: 5_000,
    sellerRecoverableMinor: 3_500,
    atMs: T0 + 1,
  });
  assert.equal(receipt.shortfallMinor, 1_500);
  assert.equal(receipt.coveredMinor, 1_500);
  assert.equal(receipt.uncoveredMinor, 0);
  assert.equal(receipt.coverage, "fully_covered");
  assert.equal(fund.balanceMinor, 500);
  // 500 / 100_000 is exactly the 50 bps critical line:
  // replenishing at the elevated rate, not paused.
  assert.equal(receipt.stateAfter, "replenishing");
  assert.equal(fund.effectiveAccrualBps(), 500);
  assert.equal(fund.releaseGate().allowed, true);
});

test("reserve fund: below the floor, new releases accrue at the replenishment rate", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 5_000,
    sellerRecoverableMinor: 3_500,
    atMs: T0 + 1,
  });
  const receipt = fund.accrueRelease({
    eventId: "a2",
    releaseMinor: 10_000,
    atMs: T0 + 2,
  });
  assert.equal(receipt.appliedBps, 500);
  assert.equal(receipt.accruedMinor, 500);
  assert.ok(receipt.entry.reasons.includes("replenishment_accrual"));
  assert.equal(fund.balanceMinor, 1_000);
});

test("reserve fund: reserve exactly equal to the shortfall covers it and pauses releases", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  const receipt = fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 2_000,
    sellerRecoverableMinor: 0,
    atMs: T0 + 1,
  });
  assert.equal(receipt.coverage, "fully_covered");
  assert.equal(receipt.uncoveredMinor, 0);
  assert.equal(fund.balanceMinor, 0);
  assert.equal(receipt.stateAfter, "releases_paused");
  const gate = fund.releaseGate();
  assert.equal(gate.allowed, false);
  assert.ok(gate.reasons.includes("RESERVE_RELEASES_PAUSED"));
  assert.throws(
    () =>
      fund.accrueRelease({
        eventId: "a2",
        releaseMinor: 10_000,
        atMs: T0 + 2,
      }),
    ReserveReleasesPausedError
  );
});

test("reserve fund: a top-up back to the critical line resumes releases", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 2_000,
    sellerRecoverableMinor: 0,
    atMs: T0 + 1,
  });
  assert.equal(fund.state(), "releases_paused");
  const topUp = fund.topUp({
    eventId: "top-1",
    amountMinor: 500,
    source: "platform",
    atMs: T0 + 2,
  });
  assert.equal(topUp.stateAfter, "replenishing");
  assert.ok(topUp.entry.reasons.includes("releases_resumed"));
  const receipt = fund.accrueRelease({
    eventId: "a2",
    releaseMinor: 10_000,
    atMs: T0 + 3,
  });
  assert.equal(receipt.appliedBps, 500);
  assert.equal(fund.balanceMinor, 1_000);
});

test("reserve fund: an underfunded reserve names RESERVE_SHORTFALL with the uncovered amount", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  const receipt = fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 10_000,
    sellerRecoverableMinor: 1_000,
    atMs: T0 + 1,
  });
  assert.equal(receipt.shortfallMinor, 9_000);
  assert.equal(receipt.coveredMinor, 2_000);
  assert.equal(receipt.uncoveredMinor, 7_000);
  assert.equal(receipt.coverage, "partially_covered");
  assert.ok(receipt.entry.reasons.includes("RESERVE_SHORTFALL"));
  const report = fund.settlementReport();
  assert.equal(report.totalUncoveredShortfallMinor, 7_000);
  assert.equal(report.totalDrawnMinor, 2_000);
  assert.equal(report.balanceMinor, 0);
});

test("reserve fund: an empty reserve leaves the shortfall uncovered, never silent", () => {
  const fund = openReserveFund();
  const receipt = fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 100,
    sellerRecoverableMinor: 0,
    atMs: T0,
  });
  assert.equal(receipt.coverage, "uncovered");
  assert.equal(receipt.coveredMinor, 0);
  assert.equal(receipt.uncoveredMinor, 100);
  assert.equal(receipt.entry.deltaMinor, 0);
  assert.ok(receipt.entry.reasons.includes("RESERVE_SHORTFALL"));
});

test("reserve fund: a fully recoverable chargeback draws nothing", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  const receipt = fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 1_000,
    sellerRecoverableMinor: 1_500,
    atMs: T0 + 1,
  });
  assert.equal(receipt.coverage, "no_shortfall");
  assert.equal(receipt.shortfallMinor, 0);
  assert.equal(fund.balanceMinor, 2_000);
});

test("reserve fund: movements are idempotent by eventId and conflicts fail closed", () => {
  const fund = openReserveFund();
  const input = { eventId: "a1", releaseMinor: 100_000, atMs: T0 };
  const first = fund.accrueRelease(input);
  const replay = fund.accrueRelease(input);
  assert.equal(first.duplicate, false);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.entry.hash, first.entry.hash);
  assert.equal(fund.balanceMinor, 2_000);
  assert.equal(fund.history().length, 1);
  assert.throws(
    () =>
      fund.accrueRelease({ eventId: "a1", releaseMinor: 50_000, atMs: T0 }),
    ReserveEventConflictError
  );
  assert.throws(
    () =>
      fund.topUp({
        eventId: "a1",
        amountMinor: 100,
        source: "platform",
        atMs: T0,
      }),
    ReserveEventConflictError
  );
});

test("reserve fund: settlement report totals reconcile with the audit log", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  fund.topUp({
    eventId: "top-1",
    amountMinor: 1_000,
    source: "platform",
    atMs: T0 + 1,
  });
  fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 4_000,
    sellerRecoverableMinor: 3_000,
    atMs: T0 + 2,
  });
  const report = fund.settlementReport();
  assert.equal(report.totalAccruedMinor, 2_000);
  assert.equal(report.totalToppedUpMinor, 1_000);
  assert.equal(report.totalDrawnMinor, 1_000);
  assert.equal(report.balanceMinor, 2_000);
  assert.equal(report.cumulativeReleasedMinor, 100_000);
  assert.equal(report.entryCount, 3);
  assert.equal(verifyReserveAuditLog(fund.history()), true);
});

test("reserve fund: audit log verification catches tampering", () => {
  const fund = openReserveFund();
  fund.accrueRelease({ eventId: "a1", releaseMinor: 100_000, atMs: T0 });
  fund.topUp({
    eventId: "top-1",
    amountMinor: 1_000,
    source: "platform",
    atMs: T0 + 1,
  });
  const entries = fund.history();
  assert.equal(verifyReserveAuditLog(entries), true);
  const tampered = entries.map((entry, i) =>
    i === 0 ? { ...entry, deltaMinor: 1 } : entry
  );
  assert.equal(verifyReserveAuditLog(tampered), false);
  assert.equal(verifyReserveAuditLog([...entries].reverse()), false);
});

test("reserve fund: webhook events carry the reserve movement", () => {
  const fund = openReserveFund();
  const accrual = fund.accrueRelease({
    eventId: "a1",
    escrowId: "esc-9",
    releaseMinor: 100_000,
    atMs: T0,
  });
  const event = buildReserveWebhookEvent(accrual.entry);
  assert.equal(event.type, "escrow.reserve.accrued");
  assert.equal(event.createdAtMs, T0);
  assert.equal(event.data.eventId, "a1");
  assert.equal(event.data.escrowId, "esc-9");
  assert.equal(event.data.deltaMinor, 2_000);
  assert.equal(event.data.balanceAfterMinor, 2_000);
  assert.equal(event.data.stateAfter, "healthy");
  const drawdown = fund.coverShortfall({
    eventId: "cb-1",
    chargebackMinor: 500,
    sellerRecoverableMinor: 0,
    atMs: T0 + 1,
  });
  assert.equal(
    buildReserveWebhookEvent(drawdown.entry).type,
    "escrow.reserve.drawn_down"
  );
});

test("reserve fund: policy validation fails closed", () => {
  assert.throws(() => openReserveFund({ accrualBps: 0 }), RangeError);
  assert.throws(
    () =>
      openReserveFund({ accrualBps: 500, replenishmentAccrualBps: 200 }),
    RangeError
  );
  assert.throws(
    () => openReserveFund({ floorRatioBps: 50, criticalRatioBps: 50 }),
    RangeError
  );
  assert.throws(
    () => openReserveFund({ accrualBps: 10_001 }),
    TypeError
  );
  assert.throws(
    () =>
      openReserveFund({
        // @ts-expect-error unknown policy field must be rejected
        surprise: true,
      }),
    TypeError
  );
});

test("reserve fund: input validation rejects fractional and negative amounts", () => {
  const fund = openReserveFund();
  assert.throws(
    () => fund.accrueRelease({ eventId: "a1", releaseMinor: 1.5, atMs: T0 }),
    TypeError
  );
  assert.throws(
    () =>
      fund.coverShortfall({
        eventId: "cb-1",
        chargebackMinor: -1,
        sellerRecoverableMinor: 0,
        atMs: T0,
      }),
    TypeError
  );
  assert.throws(
    () =>
      fund.topUp({
        eventId: "top-1",
        amountMinor: 0,
        source: "platform",
        atMs: T0,
      }),
    TypeError
  );
});
