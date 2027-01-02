import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPayoutValueDateWebhookEvent,
  computePayoutValueDate,
  isPayoutBusinessDay,
  openPayoutValueDateLedger,
  verifyPayoutValueDateAuditLog,
  PayoutValueDateConflictError,
} from "../src/index.js";

// 2027-01-01 is a Friday; 01-02 Saturday, 01-03 Sunday, 01-04 Monday.
const FRI_10AM_UTC = Date.parse("2027-01-01T10:00:00.000Z");

test("payout cut-off: before the cut-off on a business day values same day", () => {
  const result = computePayoutValueDate(FRI_10AM_UTC);
  assert.equal(result.releaseLocalDate, "2027-01-01");
  assert.equal(result.processingDate, "2027-01-01");
  assert.equal(result.valueDate, "2027-01-01");
  assert.equal(result.rolled, false);
  assert.deepEqual(result.reasons, []);
});

test("payout cut-off: exact equality with the cut-off makes the cut", () => {
  const atCutOff = computePayoutValueDate(
    Date.parse("2027-01-01T16:00:00.000Z")
  );
  assert.equal(atCutOff.valueDate, "2027-01-01");
  assert.deepEqual(atCutOff.reasons, []);
});

test("payout cut-off: one millisecond after rolls over the weekend", () => {
  const after = computePayoutValueDate(
    Date.parse("2027-01-01T16:00:00.001Z")
  );
  assert.equal(after.processingDate, "2027-01-04");
  assert.equal(after.valueDate, "2027-01-04");
  assert.equal(after.rolled, true);
  assert.equal(after.skippedCalendarDays, 3);
  assert.deepEqual(after.reasons, ["AFTER_CUT_OFF"]);
});

test("payout cut-off: weekend release rolls to Monday named WEEKEND", () => {
  const saturday = computePayoutValueDate(
    Date.parse("2027-01-02T09:00:00.000Z")
  );
  assert.equal(saturday.valueDate, "2027-01-04");
  assert.deepEqual(saturday.reasons, ["WEEKEND"]);
});

test("payout cut-off: holiday stretch rolls across the year end", () => {
  // Thu 2026-12-31 after cut-off; Fri 2027-01-01 is a holiday,
  // then the weekend: processing lands Mon 2027-01-04.
  const result = computePayoutValueDate(
    Date.parse("2026-12-31T17:00:00.000Z"),
    { holidays: ["2027-01-01"] }
  );
  assert.equal(result.releaseLocalDate, "2026-12-31");
  assert.equal(result.processingDate, "2027-01-04");
  assert.equal(result.valueDate, "2027-01-04");
  assert.equal(result.skippedCalendarDays, 4);
  assert.deepEqual(result.reasons, ["AFTER_CUT_OFF"]);
});

test("payout cut-off: release on a holiday is named HOLIDAY", () => {
  const result = computePayoutValueDate(FRI_10AM_UTC, {
    holidays: ["2027-01-01"],
  });
  assert.equal(result.valueDate, "2027-01-04");
  assert.deepEqual(result.reasons, ["HOLIDAY"]);
  assert.equal(isPayoutBusinessDay("2027-01-01", { holidays: ["2027-01-01"] }), false);
  assert.equal(isPayoutBusinessDay("2027-01-04"), true);
  assert.equal(isPayoutBusinessDay("2027-01-02"), false);
});

test("payout cut-off: UTC offset decides the local date and cut-off", () => {
  // 09:00 UTC Friday is 17:00 at UTC+08:00: past a 16:00 cut-off.
  const beijing = computePayoutValueDate(
    Date.parse("2027-01-01T09:00:00.000Z"),
    { utcOffsetMinutes: 480 }
  );
  assert.equal(beijing.releaseLocalDate, "2027-01-01");
  assert.equal(beijing.valueDate, "2027-01-04");
  assert.deepEqual(beijing.reasons, ["AFTER_CUT_OFF"]);
  // 20:00 UTC Friday is already Saturday 04:00 at UTC+08:00.
  const saturdayLocal = computePayoutValueDate(
    Date.parse("2027-01-01T20:00:00.000Z"),
    { utcOffsetMinutes: 480 }
  );
  assert.equal(saturdayLocal.releaseLocalDate, "2027-01-02");
  assert.deepEqual(saturdayLocal.reasons, ["WEEKEND"]);
});

test("payout cut-off: settlement lag counts business days only", () => {
  const tPlus1 = computePayoutValueDate(FRI_10AM_UTC, {
    settlementLagBusinessDays: 1,
  });
  assert.equal(tPlus1.processingDate, "2027-01-01");
  assert.equal(tPlus1.valueDate, "2027-01-04");
  assert.equal(tPlus1.rolled, true);
});

test("payout cut-off: custom weekend days are honoured", () => {
  // Friday/Saturday weekend: Friday release rolls to Sunday.
  const result = computePayoutValueDate(FRI_10AM_UTC, {
    weekendDays: [5, 6],
  });
  assert.equal(result.valueDate, "2027-01-03");
  assert.deepEqual(result.reasons, ["WEEKEND"]);
});

test("payout cut-off: malformed calendars fail closed", () => {
  assert.throws(
    () => computePayoutValueDate(FRI_10AM_UTC, { holidays: ["2027-02-30"] }),
    /invalid calendar date/
  );
  assert.throws(
    () => computePayoutValueDate(FRI_10AM_UTC, { holidays: ["01/01/2027"] }),
    /YYYY-MM-DD/
  );
  assert.throws(
    () =>
      computePayoutValueDate(FRI_10AM_UTC, {
        holidays: ["2027-01-01", "2027-01-01"],
      }),
    /repeats/
  );
  assert.throws(
    () => computePayoutValueDate(FRI_10AM_UTC, { cutOffLocal: "24:00" }),
    /HH:MM/
  );
  assert.throws(
    () => computePayoutValueDate(FRI_10AM_UTC, { utcOffsetMinutes: 900 }),
    /utcOffsetMinutes/
  );
  assert.throws(
    () =>
      computePayoutValueDate(FRI_10AM_UTC, {
        weekendDays: [0, 1, 2, 3, 4, 5, 6],
      }),
    /no business day/
  );
  assert.throws(() => isPayoutBusinessDay("2027-13-01"), /invalid calendar date/);
});

test("payout cut-off: ledger records the promise and replays idempotently", () => {
  const ledger = openPayoutValueDateLedger();
  const receipt = ledger.schedulePayout({
    eventId: "pay-1",
    escrowId: "esc-1",
    amountMinor: 50_000,
    releasedAtMs: Date.parse("2027-01-01T17:30:00.000Z"),
  });
  assert.equal(receipt.valueDate, "2027-01-04");
  assert.equal(receipt.rolled, true);
  assert.deepEqual(receipt.reasons, ["AFTER_CUT_OFF"]);
  const replay = ledger.schedulePayout({
    eventId: "pay-1",
    escrowId: "esc-1",
    amountMinor: 50_000,
    releasedAtMs: Date.parse("2027-01-01T17:30:00.000Z"),
  });
  assert.equal(replay.duplicate, true);
  assert.equal(ledger.entries.length, 1);
  assert.throws(
    () =>
      ledger.schedulePayout({
        eventId: "pay-1",
        amountMinor: 60_000,
        releasedAtMs: Date.parse("2027-01-01T17:30:00.000Z"),
      }),
    PayoutValueDateConflictError
  );
  assert.equal(verifyPayoutValueDateAuditLog(ledger.entries), true);
});

test("payout cut-off: release after the funding deadline promises nothing", () => {
  const ledger = openPayoutValueDateLedger();
  const receipt = ledger.schedulePayout({
    eventId: "pay-late",
    amountMinor: 10_000,
    releasedAtMs: FRI_10AM_UTC,
    fundingDeadlineAtMs: FRI_10AM_UTC - 1,
  });
  assert.equal(receipt.status, "auto_refund_precedes_payout");
  assert.equal(receipt.valueDate, null);
  assert.deepEqual(receipt.reasons, [
    "FUNDING_DEADLINE_PASSED_AUTO_REFUND",
  ]);
  // Exactly on the deadline still schedules: only strictly after
  // hands precedence to the auto-refund.
  const onDeadline = ledger.schedulePayout({
    eventId: "pay-ontime",
    amountMinor: 10_000,
    releasedAtMs: FRI_10AM_UTC,
    fundingDeadlineAtMs: FRI_10AM_UTC,
  });
  assert.equal(onDeadline.status, "scheduled");
  assert.equal(onDeadline.valueDate, "2027-01-01");
  assert.throws(
    () => ledger.confirmArrival("pay-late", FRI_10AM_UTC + 1),
    /auto-refund/
  );
});

test("payout cut-off: report carries value dates and names overdue promises", () => {
  const ledger = openPayoutValueDateLedger();
  ledger.schedulePayout({
    eventId: "pay-a",
    escrowId: "esc-a",
    amountMinor: 30_000,
    releasedAtMs: FRI_10AM_UTC,
  });
  ledger.schedulePayout({
    eventId: "pay-b",
    escrowId: "esc-b",
    amountMinor: 20_000,
    releasedAtMs: Date.parse("2027-01-01T17:00:00.000Z"),
  });
  // On the value date itself nothing is overdue yet.
  const onDay = ledger.settlementReport(
    Date.parse("2027-01-01T23:59:00.000Z")
  );
  assert.equal(onDay.overdueCount, 0);
  assert.equal(onDay.totalsByValueDate["2027-01-01"], 30_000);
  assert.equal(onDay.totalsByValueDate["2027-01-04"], 20_000);
  // Monday: pay-a is past its Friday value date; pay-b values
  // today, so it is not overdue yet.
  const tuesday = ledger.settlementReport(
    Date.parse("2027-01-04T09:00:00.000Z")
  );
  assert.equal(tuesday.overdueCount, 1);
  assert.equal(tuesday.overdueMinor, 30_000);
  const rowA = tuesday.rows.find((r) => r.eventId === "pay-a");
  assert.equal(rowA?.status, "overdue");
  assert.deepEqual(rowA?.flags, ["VALUE_DATE_OVERDUE"]);
  assert.equal(rowA?.valueDate, "2027-01-01");
  // Confirming arrival clears the overdue flag and moves totals.
  ledger.confirmArrival("pay-a", Date.parse("2027-01-04T10:00:00.000Z"));
  const after = ledger.settlementReport(
    Date.parse("2027-01-04T11:00:00.000Z")
  );
  assert.equal(after.overdueCount, 0);
  assert.equal(after.arrivedMinor, 30_000);
  assert.equal(after.scheduledMinor, 20_000);
  assert.equal(verifyPayoutValueDateAuditLog(ledger.entries), true);
});

test("payout cut-off: webhook payload carries the roll reason", () => {
  const ledger = openPayoutValueDateLedger({ holidays: ["2027-01-04"] });
  const receipt = ledger.schedulePayout({
    eventId: "pay-hook",
    escrowId: "esc-9",
    amountMinor: 12_345,
    releasedAtMs: Date.parse("2027-01-01T17:00:00.000Z"),
  });
  // After cut-off Friday, Monday is a holiday: value Tuesday.
  assert.equal(receipt.valueDate, "2027-01-05");
  const event = buildPayoutValueDateWebhookEvent(receipt.entry);
  assert.equal(event.type, "escrow.payout.value_date_promised");
  assert.equal(event.data.valueDate, "2027-01-05");
  assert.deepEqual(event.data.reasons, ["AFTER_CUT_OFF"]);
  assert.equal(event.data.amountMinor, 12_345);
});

test("payout cut-off: tampered audit log fails verification", () => {
  const ledger = openPayoutValueDateLedger();
  ledger.schedulePayout({
    eventId: "pay-1",
    amountMinor: 1_000,
    releasedAtMs: FRI_10AM_UTC,
  });
  const entries = ledger.entries.map((e) => ({ ...e }));
  (entries[0] as { valueDate: string }).valueDate = "2027-01-01";
  entries[0]!.amountMinor = 999_999;
  assert.equal(verifyPayoutValueDateAuditLog(entries), false);
});
