import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  depositAmountFromHistory,
  isSettlementComplete,
  type IsSettlementCompleteOptions,
} from "../src/index.js";

/**
 * Shape-level pins for `IsSettlementCompleteOptions` (backlog #1806).
 * Behaviour of the two modes themselves is covered by
 * `test/isSettlementComplete.test.ts` (#1626) and
 * `test/isSettlementCompleteExact.test.ts` (#1637); this file pins
 * the options contract those suites leave implicit: the single-field
 * shape, `undefined` fallbacks, the validation order
 * (escrow → opts shape → `exact` boolean → state → locked balance →
 * exact report), verbatim rejection wording, and the one-cent
 * conservation boundary. Every expectation below was measured
 * against `src/stateMachine.ts` before being pinned.
 */

/** Live RELEASED escrow (plain release of the golden 10630.00). */
function releasedEscrow(id = "esc-opts-1"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630);
  escrow.dispatch("SUBMIT_MILESTONE");
  escrow.dispatch("VERIFY_PASS");
  escrow.dispatch("RELEASE");
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** Live FUNDED escrow (golden 10630.00, nothing settled). */
function fundedEscrow(id = "esc-opts-1"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630);
  assert.equal(escrow.state, "FUNDED");
  return escrow;
}

/**
 * Hand-restored RELEASED escrow with a sub-cent FUND of 100.005:
 * complete by default (terminal, locked 0), incomplete under
 * `{ exact: true }` (the report's cent-rounded totals are 100.01
 * against a 100.005 deposit). The discriminator between the two
 * modes used throughout this file.
 */
function restoredReleasedSubCentFund(id = "opts-subcent-fund"): Escrow {
  return Escrow.fromJSON({
    id,
    state: "RELEASED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100.005 },
      { seq: 2, event: "SUBMIT_MILESTONE", from: "FUNDED", to: "MILESTONE_SUBMITTED", at: "2026-01-01T00:01:00.000Z" },
      { seq: 3, event: "VERIFY_PASS", from: "MILESTONE_SUBMITTED", to: "VERIFIED", at: "2026-01-01T00:02:00.000Z" },
      { seq: 4, event: "RELEASE", from: "VERIFIED", to: "RELEASED", at: "2026-01-01T00:03:00.000Z" },
    ],
  });
}

/**
 * Hand-restored RELEASED escrow whose FUND entry carries no amount.
 * Any mode that reaches the locked-balance read throws
 * `settlement requires a FUND amount …` — used to pin that options
 * validation runs before that read and that `{ exact: true }` does
 * not fail-close this throw to `false`.
 */
function restoredReleasedNoFundAmount(id = "opts-no-fund-amount"): Escrow {
  return Escrow.fromJSON({
    id,
    state: "RELEASED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z" },
      { seq: 2, event: "SUBMIT_MILESTONE", from: "FUNDED", to: "MILESTONE_SUBMITTED", at: "2026-01-01T00:01:00.000Z" },
      { seq: 3, event: "VERIFY_PASS", from: "MILESTONE_SUBMITTED", to: "VERIFIED", at: "2026-01-01T00:02:00.000Z" },
      { seq: 4, event: "RELEASE", from: "VERIFIED", to: "RELEASED", at: "2026-01-01T00:03:00.000Z" },
    ],
  });
}

/** Hand-restored REFUNDED escrow: FUND 100.00, one tranche, refund. */
function restoredRefundedWithTranche(id: string, tranche: number): Escrow {
  return Escrow.fromJSON({
    id,
    state: "REFUNDED",
    history: [
      { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100 },
      { seq: 2, event: "PARTIAL_RELEASE", from: "FUNDED", to: "FUNDED", at: "2026-01-01T00:01:00.000Z", amount: tranche },
      { seq: 3, event: "DISPUTE", from: "FUNDED", to: "DISPUTED", at: "2026-01-01T00:02:00.000Z" },
      { seq: 4, event: "ARBITRATE_REFUND", from: "DISPUTED", to: "REFUNDED", at: "2026-01-01T00:03:00.000Z" },
    ],
  });
}

/** The settlement report the exact check reads (same synthesized
 * deposit breakdown and 5% golden fee rate as the implementation). */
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

describe("IsSettlementCompleteOptions shape (backlog #1806)", () => {
  it("is a single optional boolean field at the type level", () => {
    const omitted: IsSettlementCompleteOptions = {};
    const on: IsSettlementCompleteOptions = { exact: true };
    const off: IsSettlementCompleteOptions = { exact: false };
    // Under `exactOptionalPropertyTypes` an explicit `undefined` is
    // not assignable to `exact?: boolean` in typed code; the
    // runtime fallback below is what untyped callers observe.
    // @ts-expect-error exact?: boolean rejects an explicit undefined
    const typedUndefined: IsSettlementCompleteOptions = { exact: undefined };
    assert.equal(typedUndefined.exact, undefined);
    const explicitUndefined = { exact: undefined } as unknown as IsSettlementCompleteOptions;
    assert.deepEqual(Object.keys(omitted), []);
    assert.deepEqual(Object.keys(on), ["exact"]);
    assert.deepEqual(Object.keys(off), ["exact"]);
    assert.deepEqual(Object.keys(explicitUndefined), ["exact"]);
    assert.equal(on.exact, true);
    assert.equal(off.exact, false);
    assert.equal(explicitUndefined.exact, undefined);

    // Compile-time shape: a non-boolean `exact` and an unknown key
    // are both type errors (the build's `tsc` enforces these pins —
    // an unused @ts-expect-error would itself fail the build).
    // @ts-expect-error exact must be a boolean
    const badExact: IsSettlementCompleteOptions = { exact: "yes" };
    // @ts-expect-error unknown option key
    const badKey: IsSettlementCompleteOptions = { exact: true, bogus: 1 };
    assert.equal(typeof badExact, "object");
    assert.equal(typeof badKey, "object");
  });

  it("explicit undefined opts reads exactly like omitted opts", () => {
    const subCent = restoredReleasedSubCentFund();
    assert.equal(isSettlementComplete(subCent, undefined), true);
    assert.equal(isSettlementComplete(subCent, undefined), isSettlementComplete(subCent));
    assert.equal(isSettlementComplete(releasedEscrow(), undefined), true);
    assert.equal(isSettlementComplete(fundedEscrow(), undefined), false);
  });

  it("{ exact: undefined } and {} fall back to the default presence-only reading", () => {
    const subCent = restoredReleasedSubCentFund();
    // The sub-cent escrow separates the modes: default true, exact false.
    assert.equal(isSettlementComplete(subCent, { exact: true }), false);
    assert.equal(
      isSettlementComplete(subCent, { exact: undefined } as unknown as IsSettlementCompleteOptions),
      true,
    );
    assert.equal(isSettlementComplete(subCent, {}), true);
    assert.equal(isSettlementComplete(subCent, { exact: false }), true);
    const explicitUndefined = { exact: undefined } as unknown as IsSettlementCompleteOptions;
    assert.equal(isSettlementComplete(releasedEscrow(), explicitUndefined), true);
    assert.equal(isSettlementComplete(fundedEscrow(), explicitUndefined), false);
  });

  it("cent-exact conservation passes exact: FUND 100.01 released", () => {
    const escrow = Escrow.fromJSON({
      id: "opts-cent-exact",
      state: "RELEASED",
      history: [
        { seq: 1, event: "FUND", from: "CREATED", to: "FUNDED", at: "2026-01-01T00:00:00.000Z", amount: 100.01 },
        { seq: 2, event: "SUBMIT_MILESTONE", from: "FUNDED", to: "MILESTONE_SUBMITTED", at: "2026-01-01T00:01:00.000Z" },
        { seq: 3, event: "VERIFY_PASS", from: "MILESTONE_SUBMITTED", to: "VERIFIED", at: "2026-01-01T00:02:00.000Z" },
        { seq: 4, event: "RELEASE", from: "VERIFIED", to: "RELEASED", at: "2026-01-01T00:03:00.000Z" },
      ],
    });
    const report = reportFor(escrow);
    assert.equal(report.totalInflow, 100.01);
    assert.equal(report.totalOutflow, 100.01);
    assert.equal(report.balanced, true);
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
  });

  it("one-cent boundary: a 10.005 refund tranche makes inflow exactly one cent over", () => {
    // Tranche 10.004 (below the half-cent): the report absorbs it —
    // inflow and outflow both 100.00, exact passes.
    const absorbed = restoredRefundedWithTranche("opts-tranche-10004", 10.004);
    const absorbedReport = reportFor(absorbed);
    assert.equal(absorbedReport.totalInflow, 100);
    assert.equal(absorbedReport.totalOutflow, 100);
    assert.equal(absorbedReport.balanced, true);
    assert.equal(isSettlementComplete(absorbed), true);
    assert.equal(isSettlementComplete(absorbed, { exact: true }), true);

    // Tranche 10.005 (the half-cent): the tranche settles at 10.01 in
    // the report's inflow accounting, so totalInflow is exactly one
    // cent over the 100.00 deposit while outflow still conserves —
    // `balanced` needs both sides, so exact fails by that one cent.
    const oneCentOver = restoredRefundedWithTranche("opts-tranche-10005", 10.005);
    const report = reportFor(oneCentOver);
    assert.equal(report.deposit.deposit, 100);
    assert.equal(report.totalInflow, 100.01);
    // Exactly one cent over, compared in integer cents (the raw
    // float subtraction carries binary dust).
    assert.equal(Math.round((report.totalInflow - report.deposit.deposit) * 100), 1);
    assert.equal(report.totalOutflow, 100);
    assert.equal(report.balanced, false);
    assert.equal(isSettlementComplete(oneCentOver), true);
    assert.equal(isSettlementComplete(oneCentOver, { exact: true }), false);
  });

  it("escrow validation wins over every opts defect", () => {
    assert.throws(
      () => isSettlementComplete(null as never, null as never),
      { message: "invalid isSettlementComplete: escrow must be an Escrow, got null" },
    );
    assert.throws(
      () => isSettlementComplete(null as never, { exact: "x" } as never),
      { message: "invalid isSettlementComplete: escrow must be an Escrow, got null" },
    );
    assert.throws(
      () => isSettlementComplete("esc-1" as never, "exact" as never),
      { message: "invalid isSettlementComplete: escrow must be an Escrow, got string" },
    );
    assert.throws(
      () => isSettlementComplete(undefined as never, { exact: 1 } as never),
      { message: "invalid isSettlementComplete: escrow must be an Escrow, got undefined" },
    );
  });

  it("opts-shape validation wins over the exact check", () => {
    const escrow = fundedEscrow();
    // An array carrying an `exact` property is still rejected as
    // opts, never reaching the boolean check.
    const arrayOpts: unknown[] = [];
    (arrayOpts as { exact?: unknown }).exact = "yes";
    assert.throws(
      () => isSettlementComplete(escrow, arrayOpts as never),
      { message: "invalid isSettlementComplete: opts must be an object" },
    );
    for (const bad of [null, "exact", 42, true, () => ({})]) {
      assert.throws(
        () => isSettlementComplete(escrow, bad as never),
        { message: "invalid isSettlementComplete: opts must be an object" },
      );
    }
  });

  it("exact validation runs before the state early-return", () => {
    // FUNDED and EXPIRED would return false on state alone; a bad
    // `exact` still throws instead.
    assert.throws(
      () => isSettlementComplete(fundedEscrow(), { exact: "yes" } as never),
      { message: "invalid isSettlementComplete: exact must be a boolean, got yes" },
    );
    const expired = fundedEscrow("esc-opts-expired");
    expired.dispatch("EXPIRE");
    assert.throws(
      () => isSettlementComplete(expired, { exact: "x" } as never),
      { message: "invalid isSettlementComplete: exact must be a boolean, got x" },
    );
    // A never-funded CREATED escrow returns false without touching
    // the locked balance — but bad options still throw first.
    assert.throws(
      () => isSettlementComplete(new Escrow("esc-opts-created"), { exact: 1 } as never),
      { message: "invalid isSettlementComplete: exact must be a boolean, got 1" },
    );
    assert.throws(
      () => isSettlementComplete(new Escrow("esc-opts-created"), null as never),
      { message: "invalid isSettlementComplete: opts must be an object" },
    );
  });

  it("options validation runs before the locked-balance FUND-amount throw, which exact does not swallow", () => {
    const escrow = restoredReleasedNoFundAmount();
    assert.throws(
      () => isSettlementComplete(escrow, { exact: "x" } as never),
      { message: "invalid isSettlementComplete: exact must be a boolean, got x" },
    );
    assert.throws(
      () => isSettlementComplete(escrow, "x" as never),
      { message: "invalid isSettlementComplete: opts must be an object" },
    );
    // With valid options the FUND-amount throw propagates in both
    // modes — exact's fail-closed-to-false covers only reports that
    // cannot be built, never this earlier read.
    const fundAmountError = /settlement requires a FUND amount for opts-no-fund-amount: a FUND event was recorded without an amount/;
    assert.throws(() => isSettlementComplete(escrow), fundAmountError);
    assert.throws(() => isSettlementComplete(escrow, { exact: true }), fundAmountError);
    assert.throws(() => isSettlementComplete(escrow, { exact: false }), fundAmountError);
  });

  it("exact rejection wording is verbatim, String()-rendered", () => {
    const escrow = fundedEscrow();
    const cases: Array<[unknown, string]> = [
      ["yes", "invalid isSettlementComplete: exact must be a boolean, got yes"],
      [1, "invalid isSettlementComplete: exact must be a boolean, got 1"],
      [0, "invalid isSettlementComplete: exact must be a boolean, got 0"],
      [null, "invalid isSettlementComplete: exact must be a boolean, got null"],
      [{}, "invalid isSettlementComplete: exact must be a boolean, got [object Object]"],
      [[], "invalid isSettlementComplete: exact must be a boolean, got "],
    ];
    for (const [bad, message] of cases) {
      assert.throws(
        () => isSettlementComplete(escrow, { exact: bad } as never),
        { message },
      );
    }
  });

  it("unknown runtime keys are ignored, not rejected", () => {
    const subCent = restoredReleasedSubCentFund();
    assert.equal(
      isSettlementComplete(subCent, { exact: true, bogus: 1 } as never),
      false,
    );
    assert.equal(
      isSettlementComplete(subCent, { bogus: "x" } as never),
      true,
    );
    assert.equal(isSettlementComplete(releasedEscrow(), { bogus: 1 } as never), true);
    assert.equal(isSettlementComplete(fundedEscrow(), { bogus: 1 } as never), false);
  });

  it("any non-null, non-array object without exact reads as default options", () => {
    const subCent = restoredReleasedSubCentFund();
    assert.equal(isSettlementComplete(subCent, new Date(0) as never), true);
    assert.equal(isSettlementComplete(subCent, Object.create(null) as never), true);
    // An inherited `exact` is read through the prototype chain.
    assert.equal(
      isSettlementComplete(subCent, Object.create({ exact: true }) as never),
      false,
    );
  });

  it("opts are read live on every call and never mutated", () => {
    const subCent = restoredReleasedSubCentFund();
    const opts: IsSettlementCompleteOptions = { exact: false };
    assert.equal(isSettlementComplete(subCent, opts), true);
    opts.exact = true;
    assert.equal(isSettlementComplete(subCent, opts), false);
    opts.exact = false;
    assert.equal(isSettlementComplete(subCent, opts), true);
    assert.deepEqual(opts, { exact: false });

    const frozen = Object.freeze({ exact: true });
    assert.equal(isSettlementComplete(subCent, frozen), false);
    assert.deepEqual(frozen, { exact: true });
  });

  it("a throwing exact getter propagates verbatim, unwrapped", () => {
    const opts = {
      get exact(): boolean {
        throw new Error("getter boom");
      },
    };
    assert.throws(
      () => isSettlementComplete(fundedEscrow(), opts),
      { message: "getter boom" },
    );
  });

  it("rejected options leave the escrow untouched", () => {
    const escrow = releasedEscrow();
    const before = JSON.stringify(escrow.toJSON());
    assert.throws(() => isSettlementComplete(escrow, null as never));
    assert.throws(() => isSettlementComplete(escrow, { exact: "yes" } as never));
    assert.equal(JSON.stringify(escrow.toJSON()), before);
    assert.equal(isSettlementComplete(escrow, { exact: true }), true);
    assert.equal(JSON.stringify(escrow.toJSON()), before);
  });
});
