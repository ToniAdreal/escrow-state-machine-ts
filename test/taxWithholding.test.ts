import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  calculateDeposit,
  calculateTaxWithholding,
  openTaxWithholding,
  verifyTaxWithholdingAuditLog,
} from "../src/index.js";
import type { TaxWithholdingLedger } from "../src/index.js";

const T0 = Date.parse("2026-12-28T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function fundedEscrow(id: string, amount = 1000): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, amount, { at: iso(T0 - 10_000) });
  return escrow;
}

function open(
  escrow: Escrow,
  extra: Partial<Parameters<typeof openTaxWithholding>[1]> = {}
): TaxWithholdingLedger {
  return openTaxWithholding(escrow, {
    payeeId: "creator-7",
    rateBps: 2400,
    now: () => T0,
    ...extra,
  });
}

describe("payout tax withholding + YTD totals (backlog #1914)", () => {
  it("withholds the configured rate, net + withholding = gross", () => {
    const calc = calculateTaxWithholding({
      grossCents: 100_000,
      rateBps: 2400,
    });
    assert.equal(calc.taxableCents, 100_000);
    assert.equal(calc.withholdingCents, 24_000);
    assert.equal(calc.netCents, 76_000);
    assert.equal(calc.reason, "withheld");
    assert.equal(calc.ytdGrossAfterCents, 100_000);
    assert.equal(calc.ytdWithholdingAfterCents, 24_000);
  });

  it("rounds half-up to the cent", () => {
    // 33333 * 2400 / 10000 = 7999.92 -> 8000.
    assert.equal(
      calculateTaxWithholding({ grossCents: 33_333, rateBps: 2400 })
        .withholdingCents,
      8000
    );
    // Exact half cent: 50 * 100 / 10000 = 0.5 -> 1 (half-up, not floor).
    assert.equal(
      calculateTaxWithholding({ grossCents: 50, rateBps: 100 })
        .withholdingCents,
      1
    );
    // Just below half: 49 * 100 / 10000 = 0.49 -> 0.
    assert.equal(
      calculateTaxWithholding({ grossCents: 49, rateBps: 100 })
        .withholdingCents,
      0
    );
  });

  it("gross below the annual threshold withholds nothing", () => {
    const calc = calculateTaxWithholding({
      grossCents: 40_000,
      rateBps: 2400,
      annualThresholdCents: 60_000,
    });
    assert.equal(calc.taxableCents, 0);
    assert.equal(calc.exemptPortionCents, 40_000);
    assert.equal(calc.withholdingCents, 0);
    assert.equal(calc.netCents, 40_000);
    assert.equal(calc.reason, "below-threshold");
  });

  it("landing exactly on the threshold withholds nothing (boundary)", () => {
    const calc = calculateTaxWithholding({
      grossCents: 20_000,
      rateBps: 2400,
      annualThresholdCents: 60_000,
      ytdGrossBeforeCents: 40_000,
    });
    assert.equal(calc.ytdGrossAfterCents, 60_000);
    assert.equal(calc.taxableCents, 0);
    assert.equal(calc.withholdingCents, 0);
    assert.equal(calc.reason, "below-threshold");
  });

  it("a threshold-crossing release is taxed only on the excess", () => {
    // YTD 40k + gross 50k crosses the 60k threshold by 30k;
    // 24% of 30k = 7200, the first 20k of this release is exempt.
    const calc = calculateTaxWithholding({
      grossCents: 50_000,
      rateBps: 2400,
      annualThresholdCents: 60_000,
      ytdGrossBeforeCents: 40_000,
    });
    assert.equal(calc.taxableCents, 30_000);
    assert.equal(calc.exemptPortionCents, 20_000);
    assert.equal(calc.withholdingCents, 7200);
    assert.equal(calc.netCents, 42_800);
    assert.equal(calc.reason, "withheld");
  });

  it("once past the threshold the full release is taxable", () => {
    const calc = calculateTaxWithholding({
      grossCents: 10_000,
      rateBps: 2400,
      annualThresholdCents: 60_000,
      ytdGrossBeforeCents: 90_000,
      ytdWithholdingBeforeCents: 7200,
    });
    assert.equal(calc.taxableCents, 10_000);
    assert.equal(calc.withholdingCents, 2400);
    assert.equal(calc.ytdWithholdingAfterCents, 9600);
  });

  it("exempt payees withhold nothing but still accumulate YTD", () => {
    const calc = calculateTaxWithholding({
      grossCents: 100_000,
      rateBps: 2400,
      exempt: true,
      ytdGrossBeforeCents: 5000,
    });
    assert.equal(calc.taxableCents, 0);
    assert.equal(calc.withholdingCents, 0);
    assert.equal(calc.netCents, 100_000);
    assert.equal(calc.reason, "exempt");
    assert.equal(calc.ytdGrossAfterCents, 105_000);
  });

  it("zero rate and zero gross name their reasons", () => {
    assert.equal(
      calculateTaxWithholding({ grossCents: 10_000, rateBps: 0 }).reason,
      "zero-rate"
    );
    const zero = calculateTaxWithholding({ grossCents: 0, rateBps: 2400 });
    assert.equal(zero.reason, "zero-gross");
    assert.equal(zero.netCents, 0);
  });

  it("rejects malformed calculation input fail-closed", () => {
    assert.throws(
      () => calculateTaxWithholding({ grossCents: -1, rateBps: 2400 }),
      /grossCents must be a non-negative safe integer/
    );
    assert.throws(
      () => calculateTaxWithholding({ grossCents: 100, rateBps: 10_001 }),
      /rateBps must be an integer between 0 and 10000/
    );
    assert.throws(
      () =>
        calculateTaxWithholding({
          grossCents: 100,
          rateBps: 2400,
          ytdGrossBeforeCents: 100,
          ytdWithholdingBeforeCents: 101,
        }),
      /ytdWithholdingBeforeCents 101 exceeds ytdGrossBeforeCents 100/
    );
    assert.throws(
      () =>
        calculateTaxWithholding({
          grossCents: 100,
          rateBps: 2400,
          // @ts-expect-error unknown option must be rejected at runtime
          jurisdiction: "US",
        }),
      /unknown option "jurisdiction"/
    );
  });

  it("partial releases withhold per tranche and accumulate YTD", () => {
    const escrow = fundedEscrow("esc-tax-partial");
    const ledger = open(escrow, { annualThresholdCents: 60_000 });
    ledger.dispatch("PARTIAL_RELEASE", "milestone 1", 400, {
      at: iso(T0 + 1000),
    });
    ledger.dispatch("PARTIAL_RELEASE", "milestone 2", 500, {
      at: iso(T0 + 2000),
    });
    const records = ledger.records();
    assert.equal(records.length, 2);
    // Tranche 1: 40k gross, all under the 60k threshold.
    assert.equal(records[0]!.withholdingCents, 0);
    assert.equal(records[0]!.reason, "below-threshold");
    // Tranche 2: 50k gross crosses by 30k, 24% = 7200 withheld.
    assert.equal(records[1]!.taxableCents, 30_000);
    assert.equal(records[1]!.withholdingCents, 7200);
    assert.equal(records[1]!.netCents, 42_800);
    assert.equal(records[1]!.ytdGrossCents, 90_000);
    assert.equal(records[1]!.ytdWithholdingCents, 7200);
    assert.equal(records[1]!.ytdNetCents, 82_800);
    const ytd = ledger.ytd(2026);
    assert.equal(ytd.grossCents, 90_000);
    assert.equal(ytd.releaseCount, 2);
    assert.equal(ytd.thresholdRemainingCents, 0);
    // 7200 / 90000 = 8% exactly.
    assert.equal(ytd.effectiveRateBps, 800);
    const report = ledger.report(T0 + 3000);
    assert.equal(report.totalGrossCents, 90_000);
    assert.equal(report.totalWithholdingCents, 7200);
    assert.equal(report.totalNetCents, 82_800);
    assert.equal(report.reconciled, true);
  });

  it("preview uses the current YTD position and records nothing", () => {
    const escrow = fundedEscrow("esc-tax-preview");
    const ledger = open(escrow, { annualThresholdCents: 60_000 });
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 400, {
      at: iso(T0 + 1000),
    });
    const preview = ledger.preview(50_000, T0 + 2000);
    assert.equal(preview.taxableCents, 30_000);
    assert.equal(preview.withholdingCents, 7200);
    assert.equal(ledger.records().length, 1);
    assert.equal(ledger.ytd(2026).grossCents, 40_000);
  });

  it("priorYtd seeds the threshold and YTD position", () => {
    const escrow = fundedEscrow("esc-tax-prior");
    const ledger = open(escrow, {
      annualThresholdCents: 60_000,
      priorYtd: {
        taxYear: 2026,
        grossCents: 55_000,
        withholdingCents: 0,
        releaseCount: 3,
      },
    });
    // Only 5k of threshold remains: a 10k release taxes 5k.
    const preview = ledger.preview(10_000, T0 + 1000);
    assert.equal(preview.taxableCents, 5000);
    assert.equal(preview.withholdingCents, 1200);
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 100, {
      at: iso(T0 + 1000),
    });
    const ytd = ledger.ytd(2026);
    assert.equal(ytd.grossCents, 65_000);
    assert.equal(ytd.withholdingCents, 1200);
    assert.equal(ytd.releaseCount, 4);
    assert.equal(ledger.report(T0 + 2000).releaseCount, 1);
  });

  it("YTD resets in a new tax year, prior year stays in the report", () => {
    const escrow = fundedEscrow("esc-tax-newyear", 2000);
    const ledger = open(escrow, { annualThresholdCents: 60_000 });
    ledger.dispatch("PARTIAL_RELEASE", "december", 900, {
      at: "2026-12-31T23:00:00.000Z",
    });
    ledger.dispatch("PARTIAL_RELEASE", "january", 500, {
      at: "2027-01-01T01:00:00.000Z",
    });
    const records = ledger.records();
    // 2026: 90k gross, 30k above threshold, 7200 withheld.
    assert.equal(records[0]!.taxYear, 2026);
    assert.equal(records[0]!.withholdingCents, 7200);
    // 2027: fresh threshold, 50k gross fully exempt.
    assert.equal(records[1]!.taxYear, 2027);
    assert.equal(records[1]!.withholdingCents, 0);
    assert.equal(records[1]!.reason, "below-threshold");
    const report = ledger.report(Date.parse("2027-01-02T00:00:00.000Z"));
    assert.deepEqual(
      report.years.map((y) => [y.taxYear, y.grossCents, y.withholdingCents]),
      [
        [2026, 90_000, 7200],
        [2027, 50_000, 0],
      ]
    );
    assert.equal(ledger.ytd(2027).thresholdRemainingCents, 10_000);
  });

  it("full RELEASE withholds on the still-locked balance", () => {
    const escrow = fundedEscrow("esc-tax-full");
    const ledger = open(escrow);
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 400, {
      at: iso(T0 + 1000),
    });
    ledger.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      at: iso(T0 + 2000),
    });
    ledger.dispatch("VERIFY_PASS", undefined, undefined, {
      at: iso(T0 + 3000),
    });
    assert.equal(
      ledger.dispatch("RELEASE", undefined, undefined, {
        at: iso(T0 + 4000),
      }),
      "RELEASED"
    );
    const records = ledger.records();
    assert.equal(records.length, 2);
    // Locked remainder was $600: 24% of 60000 = 14400.
    assert.equal(records[1]!.grossCents, 60_000);
    assert.equal(records[1]!.withholdingCents, 14_400);
    assert.equal(records[1]!.netCents, 45_600);
    assert.equal(ledger.ytd(2026).grossCents, 100_000);
    assert.equal(ledger.ytd(2026).withholdingCents, 24_000);
  });

  it("ARBITRATE_SPLIT withholds on the creator leg only", () => {
    const escrow = fundedEscrow("esc-tax-arbitrate");
    const ledger = open(escrow);
    ledger.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 + 1000) });
    ledger.dispatch("ARBITRATE_SPLIT", undefined, undefined, {
      at: iso(T0 + 2000),
      split: { creatorCents: 70_000, sponsorCents: 30_000 },
    });
    const record = ledger.records()[0]!;
    assert.equal(record.grossCents, 70_000);
    assert.equal(record.withholdingCents, 16_800);
    assert.equal(record.netCents, 53_200);
  });

  it("ARBITRATE_SPLIT without creatorCents is rejected by name", () => {
    const escrow = fundedEscrow("esc-tax-arbitrate-missing");
    const ledger = open(escrow);
    ledger.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 + 1000) });
    assert.throws(
      () =>
        ledger.dispatch("ARBITRATE_SPLIT", undefined, undefined, {
          at: iso(T0 + 2000),
        }),
      /ARBITRATE_SPLIT through the ledger requires opts\.split\.creatorCents/
    );
    assert.equal(ledger.records().length, 0);
  });

  it("refunds are never withheld and never reduce YTD", () => {
    const escrow = fundedEscrow("esc-tax-refund");
    const ledger = open(escrow);
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 400, {
      at: iso(T0 + 1000),
    });
    ledger.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 + 2000) });
    assert.equal(
      ledger.dispatch("ARBITRATE_REFUND", undefined, undefined, {
        at: iso(T0 + 3000),
      }),
      "REFUNDED"
    );
    assert.equal(ledger.records().length, 1);
    assert.equal(ledger.ytd(2026).grossCents, 40_000);
    assert.equal(ledger.ytd(2026).withholdingCents, 9600);
  });

  it("idempotent redelivery does not double-count YTD", () => {
    const escrow = fundedEscrow("esc-tax-idempotent");
    const ledger = open(escrow);
    const opts = { at: iso(T0 + 1000), idempotencyKey: "rel-1" };
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 400, opts);
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 400, {
      ...opts,
      at: iso(T0 + 2000),
    });
    assert.equal(ledger.records().length, 1);
    assert.equal(ledger.ytd(2026).grossCents, 40_000);
    assert.equal(ledger.ytd(2026).withholdingCents, 9600);
  });

  it("rate and exemption changes apply to subsequent releases only", () => {
    const escrow = fundedEscrow("esc-tax-changes", 2000);
    const ledger = open(escrow);
    ledger.dispatch("PARTIAL_RELEASE", "first", 500, { at: iso(T0 + 1000) });
    ledger.setRate(1000, { actor: "ops", atMs: T0 + 2000 });
    ledger.dispatch("PARTIAL_RELEASE", "second", 500, { at: iso(T0 + 3000) });
    ledger.setExempt(true, { actor: "ops", atMs: T0 + 4000 });
    ledger.dispatch("PARTIAL_RELEASE", "third", 500, { at: iso(T0 + 5000) });
    ledger.setExempt(false, { actor: "ops", atMs: T0 + 6000 });
    ledger.dispatch("PARTIAL_RELEASE", "fourth", 500, { at: iso(T0 + 7000) });
    assert.deepEqual(
      ledger.records().map((r) => [r.rateBps, r.withholdingCents, r.reason]),
      [
        [2400, 12_000, "withheld"],
        [1000, 5000, "withheld"],
        [1000, 0, "exempt"],
        [1000, 5000, "withheld"],
      ]
    );
    assert.equal(ledger.ytd(2026).grossCents, 200_000);
    assert.equal(ledger.ytd(2026).withholdingCents, 22_000);
    // No-op changes append no audit entries.
    const auditBefore = ledger.auditLog().length;
    ledger.setRate(1000, { atMs: T0 + 8000 });
    ledger.setExempt(false, { atMs: T0 + 9000 });
    assert.equal(ledger.auditLog().length, auditBefore);
  });

  it("settlement report and webhook payload carry withholding + YTD", () => {
    const escrow = fundedEscrow("esc-tax-report");
    const ledger = open(escrow, { annualThresholdCents: 60_000 });
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 900, {
      at: iso(T0 + 1000),
    });
    const deposit = calculateDeposit({
      creatorPool: 940,
      baseFee: 60,
      complexityMultiplier: 1.0,
      loyaltyDiscount: 0,
      oracleFee: 0,
    });
    // partialRelease is the incremental slice beyond the 900
    // already in history; 900 + 100 lands exactly on the deposit.
    const report = ledger.settlementReport(deposit, {
      currency: "USD",
      partialRelease: { released: 100, proFeeBps: 500 },
      atMs: T0 + 2000,
    });
    assert.equal(report.escrowId, escrow.id);
    assert.equal(report.taxWithholding.payeeId, "creator-7");
    assert.equal(report.taxWithholding.totalGrossCents, 90_000);
    assert.equal(report.taxWithholding.totalWithholdingCents, 7200);
    assert.equal(report.taxWithholding.reconciled, true);
    const payload = ledger.webhookPayload();
    assert.equal(payload.event, "escrow.tax_withholding");
    assert.equal(payload.grossCents, 90_000);
    assert.equal(payload.taxableCents, 30_000);
    assert.equal(payload.withholdingCents, 7200);
    assert.equal(payload.netCents, 82_800);
    assert.equal(payload.ytdGrossCents, 90_000);
    assert.equal(payload.ytdWithholdingCents, 7200);
    assert.throws(() => ledger.webhookPayload(99), /unknown tax withholding/);
  });

  it("audit log hash-chains and tampering is detected", () => {
    const escrow = fundedEscrow("esc-tax-audit");
    const ledger = open(escrow);
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 400, {
      at: iso(T0 + 1000),
    });
    ledger.setRate(1000, { actor: "ops", atMs: T0 + 2000 });
    const log = ledger.auditLog();
    assert.deepEqual(
      log.map((entry) => entry.kind),
      ["opened", "release-withheld", "rate-changed"]
    );
    assert.equal(verifyTaxWithholdingAuditLog(log), true);
    const tampered = log.map((entry) => ({ ...entry }));
    tampered[1]!.withholdingCents = 0;
    assert.equal(verifyTaxWithholdingAuditLog(tampered), false);
    assert.equal(verifyTaxWithholdingAuditLog([]), true);
  });

  it("rejects malformed config fail-closed", () => {
    const escrow = fundedEscrow("esc-tax-config");
    assert.throws(
      () => openTaxWithholding(escrow, { payeeId: "", rateBps: 2400 }),
      /payeeId must be a non-empty string/
    );
    assert.throws(
      () => openTaxWithholding(escrow, { payeeId: "p", rateBps: -1 }),
      /rateBps must be an integer between 0 and 10000/
    );
    assert.throws(
      () =>
        openTaxWithholding(escrow, {
          payeeId: "p",
          rateBps: 2400,
          priorYtd: { taxYear: 2026, grossCents: 100, withholdingCents: 101 },
        }),
      /priorYtd\.withholdingCents 101 exceeds priorYtd\.grossCents 100/
    );
    assert.throws(
      () =>
        openTaxWithholding(escrow, {
          payeeId: "p",
          rateBps: 2400,
          // @ts-expect-error unknown option must be rejected at runtime
          treaty: "US-UK",
        }),
      /unknown option "treaty"/
    );
  });

  it("clock never moves backwards", () => {
    const escrow = fundedEscrow("esc-tax-clock");
    const ledger = open(escrow);
    ledger.dispatch("PARTIAL_RELEASE", "tranche", 100, {
      at: iso(T0 + 5000),
    });
    assert.throws(
      () =>
        ledger.dispatch("PARTIAL_RELEASE", "backwards", 100, {
          at: iso(T0 + 4000),
        }),
      /tax withholding clock moved backwards/
    );
    assert.equal(ledger.records().length, 1);
  });
});
