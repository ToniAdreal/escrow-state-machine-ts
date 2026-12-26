import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  calculateDeposit,
  openChargebackLedger,
  verifyChargebackAuditLog,
  DEFAULT_CHARGEBACK_FEE_CENTS,
  DEFAULT_REPRESENTMENT_WINDOW_MS,
} from "../src/index.js";
import type { ChargebackLedger } from "../src/index.js";

const T0 = Date.parse("2026-12-26T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** Escrow funded with $1,000 and fully released before T0. */
function releasedEscrow(id = "esc-cb-released"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: iso(T0 - 3000) });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: iso(T0 - 2000) });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: iso(T0 - 1000) });
  escrow.dispatch("RELEASE", undefined, undefined, { at: iso(T0 - 500) });
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** Escrow funded $1,000, $400 tranche released, $600 still locked. */
function partialEscrow(id = "esc-cb-partial"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: iso(T0 - 2000) });
  escrow.dispatch("PARTIAL_RELEASE", undefined, 400, { at: iso(T0 - 1000) });
  return escrow;
}

/** Escrow funded $1,000 and VERIFIED, ready to RELEASE. */
function verifiedEscrow(id = "esc-cb-verified"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 1000, { at: iso(T0 - 3000) });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: iso(T0 - 2000) });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: iso(T0 - 1000) });
  return escrow;
}

function openLedger(
  escrow: Escrow,
  extra: Partial<Parameters<typeof openChargebackLedger>[1]> = {}
): ChargebackLedger {
  return openChargebackLedger(escrow, { now: () => T0, ...extra });
}

describe("chargeback / clawback reversal ledger (backlog #1893)", () => {
  it("post-release chargeback becomes full clawback debt plus the processor fee", () => {
    const ledger = openLedger(releasedEscrow());
    const filed = ledger.recordChargeback({
      chargebackId: "dp_1",
      amountCents: 100_000,
      reasonCode: "fraudulent",
      actor: "processor-webhook",
      atMs: T0,
    });
    assert.equal(filed.status, "open");
    assert.equal(filed.coveredByLockedCents, 0);
    assert.equal(filed.feeCents, DEFAULT_CHARGEBACK_FEE_CENTS);
    assert.equal(filed.clawbackDueCents, 100_000 + DEFAULT_CHARGEBACK_FEE_CENTS);
    assert.equal(filed.outstandingCents, filed.clawbackDueCents);
    assert.equal(filed.filedAt, iso(T0));
    assert.equal(
      filed.responseDueAt,
      iso(T0 + DEFAULT_REPRESENTMENT_WINDOW_MS)
    );
  });

  it("still-locked funds cover the reversal before any clawback debt", () => {
    const ledger = openLedger(partialEscrow());
    const filed = ledger.recordChargeback({
      chargebackId: "dp_2",
      amountCents: 80_000,
      reasonCode: "product-not-received",
      atMs: T0,
    });
    // $600 locked covers first; only the $200 released remainder
    // plus the fee is owed back.
    assert.equal(filed.coveredByLockedCents, 60_000);
    assert.equal(filed.clawbackDueCents, 20_000 + DEFAULT_CHARGEBACK_FEE_CENTS);
    assert.equal(ledger.report(T0).earmarkedLockedCents, 60_000);
  });

  it("a second chargeback cannot re-spend the same locked cover", () => {
    const ledger = openLedger(partialEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_a",
      amountCents: 50_000,
      reasonCode: "duplicate",
      atMs: T0,
    });
    const second = ledger.recordChargeback({
      chargebackId: "dp_b",
      amountCents: 50_000,
      reasonCode: "duplicate",
      atMs: T0 + 1000,
    });
    // Only $100 of locked cover remained un-earmarked.
    assert.equal(second.coveredByLockedCents, 10_000);
    assert.equal(ledger.report(T0 + 1000).earmarkedLockedCents, 60_000);
  });

  it("earmarked locked funds block release-class dispatch until representment is won", () => {
    const escrow = verifiedEscrow();
    const ledger = openLedger(escrow);
    ledger.recordChargeback({
      chargebackId: "dp_hold",
      amountCents: 50_000,
      reasonCode: "fraudulent",
      atMs: T0,
    });
    const historyBefore = escrow.history.length;
    assert.throws(
      () => ledger.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 1000) }),
      /chargeback earmark: RELEASE blocked .* 50000 cents of locked funds are earmarked/
    );
    assert.equal(escrow.state, "VERIFIED");
    assert.equal(escrow.history.length, historyBefore);
    assert.equal(ledger.auditLog().at(-1)?.kind, "release-blocked");

    // Non-release events still pass through the gate.
    assert.equal(
      ledger.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 + 2000) }),
      "DISPUTED"
    );

    const won = ledger.resolveRepresentment("dp_hold", {
      outcome: "won",
      atMs: T0 + 3000,
    });
    assert.equal(won.status, "won");
    assert.equal(won.lockedRestorationDueCents, 50_000);
    assert.equal(ledger.report(T0 + 3000).earmarkedLockedCents, 0);
    assert.equal(
      ledger.dispatch("ARBITRATE_RELEASE", undefined, undefined, {
        at: iso(T0 + 4000),
      }),
      "RELEASED"
    );
  });

  it("filing is idempotent by chargeback id and conflicts on different facts", () => {
    const ledger = openLedger(releasedEscrow());
    const first = ledger.recordChargeback({
      chargebackId: "dp_dup",
      amountCents: 10_000,
      reasonCode: "duplicate",
      atMs: T0,
    });
    const again = ledger.recordChargeback({
      chargebackId: "dp_dup",
      amountCents: 10_000,
      reasonCode: "duplicate",
      atMs: T0 + 60_000,
    });
    assert.deepEqual(again, first);
    assert.equal(ledger.cases().length, 1);
    assert.equal(ledger.auditLog().at(-1)?.kind, "duplicate-ignored");
    assert.throws(
      () =>
        ledger.recordChargeback({
          chargebackId: "dp_dup",
          amountCents: 10_001,
          reasonCode: "duplicate",
          atMs: T0 + 61_000,
        }),
      /chargeback conflict: dp_dup is already filed .* refusing to re-file/
    );
    assert.throws(
      () =>
        ledger.recordChargeback({
          chargebackId: "dp_dup",
          amountCents: 10_000,
          reasonCode: "fraudulent",
          atMs: T0 + 62_000,
        }),
      /chargeback conflict/
    );
  });

  it("cumulative principal can reach but never exceed the funded total", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_x",
      amountCents: 60_000,
      reasonCode: "other",
      atMs: T0,
    });
    ledger.recordChargeback({
      chargebackId: "dp_y",
      amountCents: 40_000,
      reasonCode: "other",
      atMs: T0 + 1000,
    });
    assert.throws(
      () =>
        ledger.recordChargeback({
          chargebackId: "dp_z",
          amountCents: 1,
          reasonCode: "other",
          atMs: T0 + 2000,
        }),
      /chargeback exceeds funded total: .* above the 100000 cents funded/
    );
    assert.equal(ledger.cases().length, 2);
  });

  it("filing without a funded amount on record fails by name", () => {
    const unfunded = openLedger(new Escrow("esc-cb-unfunded"));
    assert.throws(
      () =>
        unfunded.recordChargeback({
          chargebackId: "dp_none",
          amountCents: 100,
          reasonCode: "other",
          atMs: T0,
        }),
      /chargeback cannot be filed for escrow esc-cb-unfunded: settlement requires a FUND amount/
    );
    const amountless = new Escrow("esc-cb-amountless");
    amountless.dispatch("FUND", undefined, undefined, { at: iso(T0 - 1000) });
    assert.throws(
      () =>
        openLedger(amountless).recordChargeback({
          chargebackId: "dp_none2",
          amountCents: 100,
          reasonCode: "other",
          atMs: T0,
        }),
      /a FUND event was recorded without an amount/
    );
  });

  it("clawbacks apply to principal first, then the fee, and recover the case", () => {
    const ledger = openLedger(partialEscrow(), { chargebackFeeCents: 1500 });
    ledger.recordChargeback({
      chargebackId: "dp_rec",
      amountCents: 80_000,
      reasonCode: "not-as-described",
      atMs: T0,
    });
    const partial = ledger.recordClawback("dp_rec", {
      amountCents: 10_000,
      source: "creator-balance",
      atMs: T0 + 1000,
    });
    assert.equal(partial.status, "partially-recovered");
    assert.equal(partial.outstandingCents, 11_500);
    const done = ledger.recordClawback("dp_rec", {
      amountCents: 11_500,
      source: "future-payout",
      actor: "ops",
      atMs: T0 + 2000,
    });
    assert.equal(done.status, "recovered");
    assert.equal(done.outstandingCents, 0);
    assert.equal(done.clawedBackCents, 21_500);
    assert.throws(
      () =>
        ledger.recordClawback("dp_rec", {
          amountCents: 1,
          source: "creator-balance",
          atMs: T0 + 3000,
        }),
      /clawback exceeds outstanding: 1 cents against 0 cents outstanding/
    );
  });

  it("an over-clawback is rejected whole and leaves the balance untouched", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_over",
      amountCents: 10_000,
      reasonCode: "fraudulent",
      atMs: T0,
    });
    assert.throws(
      () =>
        ledger.recordClawback("dp_over", {
          amountCents: 11_501,
          source: "manual-repayment",
          atMs: T0 + 1000,
        }),
      /refusing to over-collect/
    );
    assert.equal(ledger.case("dp_over")?.outstandingCents, 11_500);
    assert.equal(ledger.case("dp_over")?.clawedBackCents, 0);
  });

  it("a representment win credits remaining principal and makes clawed principal reimbursable", () => {
    const ledger = openLedger(partialEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_win",
      amountCents: 80_000,
      reasonCode: "fraudulent",
      atMs: T0,
    });
    // Collect $210 of the $215 debt: $200 principal + $10 of fee.
    ledger.recordClawback("dp_win", {
      amountCents: 21_000,
      source: "creator-balance",
      atMs: T0 + 1000,
    });
    const won = ledger.resolveRepresentment("dp_win", {
      outcome: "won",
      actor: "processor-webhook",
      atMs: T0 + 2000,
    });
    assert.equal(won.status, "won");
    assert.equal(won.representmentCreditCents, 0);
    assert.equal(won.creatorReimbursementDueCents, 20_000);
    assert.equal(won.lockedRestorationDueCents, 60_000);
    // The un-refunded fee remainder stays outstanding after a win.
    assert.equal(won.outstandingCents, 500);
    const settled = ledger.recordClawback("dp_win", {
      amountCents: 500,
      source: "creator-balance",
      atMs: T0 + 3000,
    });
    assert.equal(settled.outstandingCents, 0);
    assert.equal(settled.status, "won");
  });

  it("a win before any clawback credits the whole principal debt", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_win2",
      amountCents: 40_000,
      reasonCode: "credit-not-processed",
      atMs: T0,
    });
    const won = ledger.resolveRepresentment("dp_win2", {
      outcome: "won",
      atMs: T0 + 1000,
    });
    assert.equal(won.representmentCreditCents, 40_000);
    assert.equal(won.creatorReimbursementDueCents, 0);
    assert.equal(won.outstandingCents, DEFAULT_CHARGEBACK_FEE_CENTS);
  });

  it("a representment loss leaves the debt standing for continued clawback", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_lost",
      amountCents: 10_000,
      reasonCode: "cancelled-recurring",
      atMs: T0,
    });
    const lost = ledger.resolveRepresentment("dp_lost", {
      outcome: "lost",
      atMs: T0 + 1000,
    });
    assert.equal(lost.status, "lost");
    assert.equal(lost.outstandingCents, 11_500);
    const duplicate = ledger.resolveRepresentment("dp_lost", {
      outcome: "lost",
      atMs: T0 + 2000,
    });
    assert.deepEqual(duplicate, lost);
    assert.throws(
      () =>
        ledger.resolveRepresentment("dp_lost", {
          outcome: "won",
          atMs: T0 + 3000,
        }),
      /already resolved as lost; refusing to re-resolve it as won/
    );
    const recovered = ledger.recordClawback("dp_lost", {
      amountCents: 11_500,
      source: "future-payout",
      atMs: T0 + 4000,
    });
    assert.equal(recovered.status, "recovered");
  });

  it("write-off requires a named actor and reason and closes as written-off", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_wo",
      amountCents: 10_000,
      reasonCode: "fraudulent",
      atMs: T0,
    });
    assert.throws(
      () =>
        ledger.writeOff("dp_wo", {
          amountCents: 100,
          actor: "",
          reason: "uncollectible",
          atMs: T0 + 1000,
        }),
      /actor is required/
    );
    assert.throws(
      () =>
        ledger.writeOff("dp_wo", {
          amountCents: 100,
          actor: "finance-lead",
          reason: "  ",
          atMs: T0 + 1000,
        }),
      /reason is required/
    );
    ledger.recordClawback("dp_wo", {
      amountCents: 1500,
      source: "creator-balance",
      atMs: T0 + 2000,
    });
    const closed = ledger.writeOff("dp_wo", {
      amountCents: 10_000,
      actor: "finance-lead",
      reason: "creator account closed, balance uncollectible",
      atMs: T0 + 3000,
    });
    assert.equal(closed.status, "written-off");
    assert.equal(closed.outstandingCents, 0);
    assert.equal(closed.writtenOffCents, 10_000);
    assert.match(ledger.auditLog().at(-1)?.basis ?? "", /finance-lead/);
  });

  it("overdue responses flip strictly after the deadline and clear on resolution", () => {
    const ledger = openLedger(releasedEscrow(), {
      representmentWindowMs: 7 * 24 * 3600_000,
    });
    const filed = ledger.recordChargeback({
      chargebackId: "dp_due",
      amountCents: 5000,
      reasonCode: "other",
      atMs: T0,
    });
    const dueMs = Date.parse(filed.responseDueAt);
    assert.equal(ledger.report(dueMs).overdueResponseCount, 0);
    assert.equal(ledger.report(dueMs + 1).overdueResponseCount, 1);
    ledger.resolveRepresentment("dp_due", { outcome: "lost", atMs: T0 + 1000 });
    assert.equal(ledger.report(dueMs + 1).overdueResponseCount, 0);
  });

  it("report totals exposure and recovery across cases by status", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_r1",
      amountCents: 30_000,
      reasonCode: "fraudulent",
      atMs: T0,
    });
    ledger.recordChargeback({
      chargebackId: "dp_r2",
      amountCents: 20_000,
      reasonCode: "duplicate",
      atMs: T0 + 1000,
    });
    ledger.recordClawback("dp_r1", {
      amountCents: 31_500,
      source: "creator-balance",
      atMs: T0 + 2000,
    });
    const report = ledger.report(T0 + 3000);
    assert.equal(report.caseCount, 2);
    assert.equal(report.byStatus.recovered, 1);
    assert.equal(report.byStatus.open, 1);
    assert.equal(report.principalCents, 50_000);
    assert.equal(report.feeCents, 3000);
    assert.equal(report.clawedBackCents, 31_500);
    assert.equal(report.outstandingCents, 21_500);
    assert.equal(report.earmarkedLockedCents, 0);
  });

  it("audit log is hash-chained and tampering breaks verification", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_audit",
      amountCents: 10_000,
      reasonCode: "fraudulent",
      actor: "processor-webhook",
      atMs: T0,
    });
    ledger.recordClawback("dp_audit", {
      amountCents: 5000,
      source: "creator-balance",
      atMs: T0 + 1000,
    });
    const log = ledger.auditLog();
    assert.deepEqual(
      log.map((e) => e.kind),
      ["filed", "clawback"]
    );
    assert.equal(verifyChargebackAuditLog(log), true);
    const tampered = log.map((e, i) =>
      i === 1 ? { ...e, amountCents: 9999 } : e
    );
    assert.equal(verifyChargebackAuditLog(tampered), false);
    assert.equal(verifyChargebackAuditLog([]), true);
  });

  it("settlement report carries the chargeback totals", () => {
    const escrow = releasedEscrow();
    const ledger = openLedger(escrow);
    ledger.recordChargeback({
      chargebackId: "dp_report",
      amountCents: 25_000,
      reasonCode: "fraudulent",
      atMs: T0,
    });
    const deposit = calculateDeposit({
      creatorPool: 940,
      baseFee: 60,
      complexityMultiplier: 1.0,
      loyaltyDiscount: 0,
      oracleFee: 0,
    });
    const report = ledger.settlementReport(deposit, {
      currency: "USD",
      settlement: { proFeeBps: 500 },
      atMs: T0,
    });
    assert.equal(report.escrowId, escrow.id);
    assert.equal(report.chargebacks.caseCount, 1);
    assert.equal(report.chargebacks.outstandingCents, 26_500);
  });

  it("validation rejects malformed config, inputs, and unknown cases by name", () => {
    const escrow = releasedEscrow();
    assert.throws(
      () => openChargebackLedger(escrow, { chargebackFeeCents: -1 }),
      /chargebackFeeCents must be a non-negative integer/
    );
    assert.throws(
      () => openChargebackLedger(escrow, { representmentWindowMs: 0 }),
      /representmentWindowMs must be a positive finite/
    );
    assert.throws(
      () =>
        openChargebackLedger(escrow, {
          bogus: 1,
        } as Parameters<typeof openChargebackLedger>[1]),
      /unknown option "bogus"/
    );
    const ledger = openLedger(escrow);
    assert.throws(
      () =>
        ledger.recordChargeback({
          chargebackId: "dp_bad",
          amountCents: 10.5,
          reasonCode: "other",
          atMs: T0,
        }),
      /amountCents must be a positive integer/
    );
    assert.throws(
      () =>
        ledger.recordChargeback({
          chargebackId: "dp_bad",
          amountCents: 100,
          reasonCode: "nope" as never,
          atMs: T0,
        }),
      /reasonCode must be one of/
    );
    assert.throws(
      () =>
        ledger.recordChargeback({
          chargebackId: "x".repeat(129),
          amountCents: 100,
          reasonCode: "other",
          atMs: T0,
        }),
      /chargebackId must be at most 128 characters/
    );
    assert.throws(
      () =>
        ledger.recordClawback("dp_missing", {
          amountCents: 100,
          source: "creator-balance",
          atMs: T0,
        }),
      /unknown chargeback: no case "dp_missing"/
    );
    ledger.recordChargeback({
      chargebackId: "dp_ok",
      amountCents: 100,
      reasonCode: "other",
      atMs: T0,
    });
    assert.throws(
      () =>
        ledger.recordClawback("dp_ok", {
          amountCents: 100,
          source: "wallet" as never,
          atMs: T0 + 1000,
        }),
      /source must be one of/
    );
    assert.equal(ledger.case("dp_missing"), undefined);
  });

  it("the logical clock never moves backwards and report reads do not advance it", () => {
    const ledger = openLedger(releasedEscrow());
    ledger.recordChargeback({
      chargebackId: "dp_clock",
      amountCents: 1000,
      reasonCode: "other",
      atMs: T0 + 10_000,
    });
    assert.throws(
      () =>
        ledger.recordClawback("dp_clock", {
          amountCents: 100,
          source: "creator-balance",
          atMs: T0 + 9_999,
        }),
      /chargeback clock moved backwards/
    );
    ledger.report(T0 + 999_000_000);
    const after = ledger.recordClawback("dp_clock", {
      amountCents: 100,
      source: "creator-balance",
      atMs: T0 + 10_000,
    });
    assert.equal(after.clawedBackCents, 100);
  });
});
