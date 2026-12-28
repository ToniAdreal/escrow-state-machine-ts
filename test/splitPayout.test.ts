import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  allocateSplitPayout,
  calculateDeposit,
  openSplitPayout,
  validateSplitPayoutRules,
  verifySplitPayoutAuditLog,
} from "../src/index.js";
import type { SplitPayoutRule, SplitPayoutWaterfall } from "../src/index.js";

const T0 = Date.parse("2026-12-28T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const MARKETPLACE: SplitPayoutRule[] = [
  { beneficiaryId: "platform", kind: "fixed", fixedCents: 1500, priority: 0 },
  { beneficiaryId: "seller", kind: "percent", basisPoints: 9000, priority: 1 },
  { beneficiaryId: "affiliate", kind: "percent", basisPoints: 1000, priority: 2 },
];

function fundedEscrow(id: string, amount = 1000): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, amount, { at: iso(T0 - 10_000) });
  return escrow;
}

function open(
  escrow: Escrow,
  extra: Partial<Parameters<typeof openSplitPayout>[1]> = {}
): SplitPayoutWaterfall {
  return openSplitPayout(escrow, {
    rules: MARKETPLACE,
    now: () => T0,
    ...extra,
  });
}

describe("split payout waterfall (backlog #1905)", () => {
  it("percent shares allocate exactly in integer cents", () => {
    const allocation = allocateSplitPayout(100_000, [
      { beneficiaryId: "seller", kind: "percent", basisPoints: 7000 },
      { beneficiaryId: "platform", kind: "percent", basisPoints: 2000 },
      { beneficiaryId: "affiliate", kind: "percent", basisPoints: 1000 },
    ]);
    assert.deepEqual(
      allocation.lines.map((line) => [line.beneficiaryId, line.amountCents]),
      [
        ["seller", 70_000],
        ["platform", 20_000],
        ["affiliate", 10_000],
      ]
    );
    assert.equal(allocation.totalAllocatedCents, 100_000);
    assert.equal(allocation.fixedTotalCents, 0);
    assert.equal(allocation.percentBaseCents, 100_000);
  });

  it("largest remainder gives leftover cents to the largest fractions", () => {
    // 100 cents at 33.33/33.33/33.34: floors 33/33/33, remainders
    // 3300/3300/3400, so the single leftover cent goes to "c".
    const allocation = allocateSplitPayout(100, [
      { beneficiaryId: "a", kind: "percent", basisPoints: 3333 },
      { beneficiaryId: "b", kind: "percent", basisPoints: 3333 },
      { beneficiaryId: "c", kind: "percent", basisPoints: 3334 },
    ]);
    assert.deepEqual(
      allocation.lines.map((line) => [line.beneficiaryId, line.amountCents, line.roundingCents]),
      [
        ["a", 33, 0],
        ["b", 33, 0],
        ["c", 34, 1],
      ]
    );
    assert.equal(allocation.totalAllocatedCents, 100);
  });

  it("remainder ties break by priority, deterministically", () => {
    const rules: SplitPayoutRule[] = [
      { beneficiaryId: "second", kind: "percent", basisPoints: 5000, priority: 5 },
      { beneficiaryId: "first", kind: "percent", basisPoints: 5000, priority: 1 },
    ];
    const one = allocateSplitPayout(101, rules);
    const two = allocateSplitPayout(101, rules);
    assert.deepEqual(one, two);
    assert.deepEqual(
      one.lines.map((line) => [line.beneficiaryId, line.amountCents]),
      [
        ["first", 51],
        ["second", 50],
      ]
    );
  });

  it("lines always sum to the release amount across amounts", () => {
    for (const amount of [0, 1, 2, 3, 7, 99, 101, 12_345, 999_999]) {
      const allocation = allocateSplitPayout(amount, [
        { beneficiaryId: "a", kind: "percent", basisPoints: 3333 },
        { beneficiaryId: "b", kind: "percent", basisPoints: 3333 },
        { beneficiaryId: "c", kind: "percent", basisPoints: 3334 },
      ]);
      assert.equal(allocation.totalAllocatedCents, amount, `amount ${amount}`);
      assert.equal(
        allocation.lines.reduce((sum, line) => sum + line.amountCents, 0),
        amount
      );
    }
  });

  it("fixed fees are paid first, percent shares divide the remainder", () => {
    const allocation = allocateSplitPayout(100_000, MARKETPLACE);
    assert.equal(allocation.fixedTotalCents, 1500);
    assert.equal(allocation.percentBaseCents, 98_500);
    assert.deepEqual(
      allocation.lines.map((line) => [line.beneficiaryId, line.amountCents]),
      [
        ["platform", 1500],
        ["seller", 88_650],
        ["affiliate", 9850],
      ]
    );
    assert.equal(allocation.totalAllocatedCents, 100_000);
  });

  it("fixed tier orders by priority regardless of declaration order", () => {
    const allocation = allocateSplitPayout(10_000, [
      { beneficiaryId: "seller", kind: "percent", basisPoints: 10_000, priority: 9 },
      { beneficiaryId: "tax", kind: "fixed", fixedCents: 300, priority: 2 },
      { beneficiaryId: "platform", kind: "fixed", fixedCents: 200, priority: 1 },
    ]);
    assert.deepEqual(
      allocation.lines.map((line) => line.beneficiaryId),
      ["platform", "tax", "seller"]
    );
    assert.equal(allocation.lines[2]!.amountCents, 9500);
  });

  it("share sums over or under 10000 bps are rejected fail-closed", () => {
    assert.throws(
      () =>
        validateSplitPayoutRules([
          { beneficiaryId: "a", kind: "percent", basisPoints: 6000 },
          { beneficiaryId: "b", kind: "percent", basisPoints: 4001 },
        ]),
      /must sum to exactly 10000 basis points, got 10001/
    );
    assert.throws(
      () =>
        validateSplitPayoutRules([
          { beneficiaryId: "a", kind: "percent", basisPoints: 9999 },
        ]),
      /must sum to exactly 10000 basis points, got 9999/
    );
  });

  it("malformed rules are rejected by name", () => {
    assert.throws(() => validateSplitPayoutRules([]), /non-empty array/);
    assert.throws(
      () =>
        validateSplitPayoutRules([
          { beneficiaryId: "a", kind: "percent", basisPoints: 5000 },
          { beneficiaryId: "a", kind: "percent", basisPoints: 5000 },
        ]),
      /duplicate beneficiaryId "a"/
    );
    assert.throws(
      () =>
        validateSplitPayoutRules([
          { beneficiaryId: "a", kind: "fixed", fixedCents: 0 },
        ]),
      /fixedCents must be a positive integer/
    );
    assert.throws(
      () =>
        validateSplitPayoutRules([
          { beneficiaryId: "a", kind: "percent", basisPoints: 10_001 },
        ]),
      /basisPoints must be an integer in 1\.\.10000/
    );
    assert.throws(
      () =>
        validateSplitPayoutRules([
          {
            beneficiaryId: "a",
            kind: "percent",
            basisPoints: 10_000,
            share: 1,
          } as never,
        ]),
      /unknown field "share"/
    );
  });

  it("fixed fees above the release are refused; equal leaves percent at zero", () => {
    assert.throws(
      () => allocateSplitPayout(1000, MARKETPLACE),
      /fixed fees exceed release: fixed tier totals 1500 cents against a 1000 cent release/
    );
    const allocation = allocateSplitPayout(1500, MARKETPLACE);
    assert.deepEqual(
      allocation.lines.map((line) => line.amountCents),
      [1500, 0, 0]
    );
    assert.equal(allocation.totalAllocatedCents, 1500);
  });

  it("fixed-only rules must match the release exactly", () => {
    const rules: SplitPayoutRule[] = [
      { beneficiaryId: "a", kind: "fixed", fixedCents: 700 },
      { beneficiaryId: "b", kind: "fixed", fixedCents: 300 },
    ];
    assert.equal(allocateSplitPayout(1000, rules).totalAllocatedCents, 1000);
    assert.throws(
      () => allocateSplitPayout(1001, rules),
      /fixed-only rules total 1000 cents against a 1001 cent release, leaving 1 cents unallocated/
    );
  });

  it("partial releases split independently and accumulate to the cent", () => {
    const escrow = fundedEscrow("esc-split-partial");
    const waterfall = open(escrow, {
      rules: [
        { beneficiaryId: "seller", kind: "percent", basisPoints: 7000 },
        { beneficiaryId: "affiliate", kind: "percent", basisPoints: 3000 },
      ],
    });
    waterfall.dispatch("PARTIAL_RELEASE", "milestone 1", 400, {
      at: iso(T0 + 1000),
    });
    // 333.33 -> 33333 cents: seller floor 23333 (rem 1000),
    // affiliate floor 9999 (rem 9000) + leftover cent = 10000.
    waterfall.dispatch("PARTIAL_RELEASE", "milestone 2", 333.33, {
      at: iso(T0 + 2000),
    });
    const report = waterfall.report(T0 + 3000);
    assert.equal(report.releaseCount, 2);
    assert.equal(report.totalReleasedCents, 73_333);
    assert.equal(report.totalAllocatedCents, 73_333);
    assert.equal(report.reconciled, true);
    assert.deepEqual(
      report.beneficiaries.map((line) => [line.beneficiaryId, line.totalCents, line.releaseCount]),
      [
        ["seller", 51_333, 2],
        ["affiliate", 22_000, 2],
      ]
    );
    assert.equal(waterfall.releases()[1]!.historySeq, 3);
  });

  it("full RELEASE splits the still-locked balance after partials", () => {
    const escrow = fundedEscrow("esc-split-full");
    const waterfall = open(escrow);
    waterfall.dispatch("PARTIAL_RELEASE", "tranche", 400, { at: iso(T0 + 1000) });
    waterfall.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
      at: iso(T0 + 2000),
    });
    waterfall.dispatch("VERIFY_PASS", undefined, undefined, {
      at: iso(T0 + 3000),
    });
    assert.equal(
      waterfall.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 4000) }),
      "RELEASED"
    );
    const releases = waterfall.releases();
    assert.equal(releases.length, 2);
    // Locked was $600: platform fixed 1500, base 58500,
    // seller 52650, affiliate 5850.
    assert.deepEqual(
      releases[1]!.lines.map((line) => [line.beneficiaryId, line.amountCents]),
      [
        ["platform", 1500],
        ["seller", 52_650],
        ["affiliate", 5850],
      ]
    );
    const report = waterfall.report(T0 + 5000);
    assert.equal(report.totalReleasedCents, 100_000);
    assert.equal(report.reconciled, true);
  });

  it("a tranche below the fixed tier blocks the release, escrow untouched", () => {
    const escrow = fundedEscrow("esc-split-small");
    const waterfall = open(escrow);
    const historyBefore = escrow.history.length;
    assert.throws(
      () =>
        waterfall.dispatch("PARTIAL_RELEASE", "tiny", 10, { at: iso(T0 + 1000) }),
      /fixed fees exceed release/
    );
    assert.equal(escrow.history.length, historyBefore);
    assert.equal(escrow.state, "FUNDED");
    assert.equal(waterfall.releases().length, 0);
    assert.equal(waterfall.auditLog().at(-1)!.kind, "release-blocked");
  });

  it("cooldown applies to a newly added beneficiary, boundary exact", () => {
    const escrow = fundedEscrow("esc-split-cooldown");
    const waterfall = open(escrow, {
      rules: [{ beneficiaryId: "seller", kind: "percent", basisPoints: 10_000 }],
      cooldownMs: 60_000,
    });
    waterfall.replaceRules(
      [
        { beneficiaryId: "seller", kind: "percent", basisPoints: 5000 },
        { beneficiaryId: "newcomer", kind: "percent", basisPoints: 5000 },
      ],
      { destinations: { newcomer: "acct-new" }, atMs: T0 + 1000 }
    );
    const historyBefore = escrow.history.length;
    assert.throws(
      () =>
        waterfall.dispatch("PARTIAL_RELEASE", "too soon", 100, {
          at: iso(T0 + 60_999),
        }),
      /split payout beneficiary cooldown: PARTIAL_RELEASE blocked until .*beneficiary newcomer/
    );
    assert.equal(escrow.history.length, historyBefore);
    assert.equal(waterfall.releases().length, 0);
    // Exactly at armedAt + cooldownMs the release is allowed.
    waterfall.dispatch("PARTIAL_RELEASE", "cooled", 100, {
      at: iso(T0 + 61_000),
    });
    assert.equal(waterfall.releases().length, 1);
    assert.deepEqual(
      waterfall.releases()[0]!.lines.map((line) => line.amountCents),
      [5000, 5000]
    );
  });

  it("destination change arms the cooldown; same destination does not", () => {
    const escrow = fundedEscrow("esc-split-destination");
    const waterfall = open(escrow, {
      rules: [{ beneficiaryId: "seller", kind: "percent", basisPoints: 10_000 }],
      destinations: { seller: "acct-1" },
      cooldownMs: 60_000,
    });
    waterfall.setDestination("seller", "acct-1", { atMs: T0 + 1000 });
    waterfall.dispatch("PARTIAL_RELEASE", "unchanged", 100, {
      at: iso(T0 + 2000),
    });
    waterfall.setDestination("seller", "acct-2", { atMs: T0 + 3000 });
    assert.throws(
      () =>
        waterfall.dispatch("PARTIAL_RELEASE", "redirected", 100, {
          at: iso(T0 + 4000),
        }),
      /beneficiary cooldown/
    );
    waterfall.dispatch("PARTIAL_RELEASE", "cooled", 100, {
      at: iso(T0 + 63_000),
    });
    assert.equal(waterfall.releases().length, 2);
    assert.throws(
      () => waterfall.setDestination("ghost", "acct-9", { atMs: T0 + 64_000 }),
      /unknown split beneficiary: "ghost"/
    );
  });

  it("idempotent redelivery records no second allocation", () => {
    const escrow = fundedEscrow("esc-split-idempotent");
    const waterfall = open(escrow);
    const opts = { at: iso(T0 + 1000), idempotencyKey: "rel-1" };
    waterfall.dispatch("PARTIAL_RELEASE", "tranche", 400, opts);
    waterfall.dispatch("PARTIAL_RELEASE", "tranche", 400, {
      ...opts,
      at: iso(T0 + 2000),
    });
    assert.equal(waterfall.releases().length, 1);
    assert.equal(waterfall.report(T0 + 3000).totalReleasedCents, 40_000);
  });

  it("ARBITRATE_SPLIT splits the creator leg only", () => {
    const escrow = fundedEscrow("esc-split-arbitrate");
    const waterfall = open(escrow, {
      rules: [
        { beneficiaryId: "seller", kind: "percent", basisPoints: 8000 },
        { beneficiaryId: "platform", kind: "percent", basisPoints: 2000 },
      ],
    });
    waterfall.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 + 1000) });
    waterfall.dispatch("ARBITRATE_SPLIT", undefined, undefined, {
      at: iso(T0 + 2000),
      split: { creatorCents: 70_000, sponsorCents: 30_000 },
    });
    const release = waterfall.releases()[0]!;
    assert.equal(release.event, "ARBITRATE_SPLIT");
    assert.equal(release.amountCents, 70_000);
    assert.deepEqual(
      release.lines.map((line) => line.amountCents),
      [56_000, 14_000]
    );
  });

  it("refunds are never split and never cooldown-blocked", () => {
    const escrow = fundedEscrow("esc-split-refund");
    const waterfall = open(escrow, {
      rules: [{ beneficiaryId: "seller", kind: "percent", basisPoints: 10_000 }],
      cooldownMs: 60_000,
    });
    waterfall.setDestination("seller", "acct-new", { atMs: T0 + 1000 });
    waterfall.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 + 2000) });
    assert.equal(
      waterfall.dispatch("ARBITRATE_REFUND", undefined, undefined, {
        at: iso(T0 + 3000),
      }),
      "REFUNDED"
    );
    assert.equal(waterfall.releases().length, 0);
  });

  it("settlement report and webhook payload carry per-beneficiary lines", () => {
    const escrow = fundedEscrow("esc-split-report");
    const waterfall = open(escrow);
    waterfall.dispatch("PARTIAL_RELEASE", "tranche", 400, { at: iso(T0 + 1000) });
    const deposit = calculateDeposit({
      creatorPool: 940,
      baseFee: 60,
      complexityMultiplier: 1.0,
      loyaltyDiscount: 0,
      oracleFee: 0,
    });
    const report = waterfall.settlementReport(deposit, {
      currency: "USD",
      partialRelease: { released: 400, proFeeBps: 500 },
      atMs: T0 + 2000,
    });
    assert.equal(report.escrowId, escrow.id);
    assert.equal(report.splitPayouts.totalAllocatedCents, 40_000);
    assert.deepEqual(
      report.splitPayouts.beneficiaries.map((line) => [
        line.beneficiaryId,
        line.totalCents,
      ]),
      [
        ["platform", 1500],
        ["seller", 34_650],
        ["affiliate", 3850],
      ]
    );
    const payload = waterfall.webhookPayload();
    assert.equal(payload.event, "escrow.split_payout");
    assert.equal(payload.escrowId, escrow.id);
    assert.equal(payload.amountCents, 40_000);
    assert.equal(
      payload.lines.reduce((sum, line) => sum + line.amountCents, 0),
      40_000
    );
    assert.throws(() => waterfall.webhookPayload(99), /unknown split payout release/);
  });

  it("audit log hash chain verifies and detects tampering", () => {
    const escrow = fundedEscrow("esc-split-audit");
    const waterfall = open(escrow);
    waterfall.dispatch("PARTIAL_RELEASE", "tranche", 400, { at: iso(T0 + 1000) });
    const log = waterfall.auditLog();
    assert.equal(verifySplitPayoutAuditLog(log), true);
    const tampered = log.map((entry, index) =>
      index === log.length - 1
        ? { ...entry, amountCents: (entry.amountCents ?? 0) + 1 }
        : entry
    );
    assert.equal(verifySplitPayoutAuditLog(tampered), false);
  });

  it("removed beneficiaries keep historical totals, marked not current", () => {
    const escrow = fundedEscrow("esc-split-removed");
    const waterfall = open(escrow, {
      rules: [
        { beneficiaryId: "seller", kind: "percent", basisPoints: 7000 },
        { beneficiaryId: "affiliate", kind: "percent", basisPoints: 3000 },
      ],
    });
    waterfall.dispatch("PARTIAL_RELEASE", "tranche", 100, { at: iso(T0 + 1000) });
    waterfall.replaceRules(
      [{ beneficiaryId: "seller", kind: "percent", basisPoints: 10_000 }],
      { atMs: T0 + 2000 }
    );
    waterfall.dispatch("PARTIAL_RELEASE", "tranche 2", 100, {
      at: iso(T0 + 3000),
    });
    const report = waterfall.report(T0 + 4000);
    const affiliate = report.beneficiaries.find(
      (line) => line.beneficiaryId === "affiliate"
    )!;
    assert.equal(affiliate.totalCents, 3000);
    assert.equal(affiliate.current, false);
    assert.equal(report.reconciled, true);
    assert.equal(report.totalReleasedCents, 20_000);
  });

  it("config validation rejects unknown options and stray destinations", () => {
    const escrow = fundedEscrow("esc-split-config");
    assert.throws(
      () =>
        openSplitPayout(escrow, {
          rules: MARKETPLACE,
          cooldown: 5,
        } as never),
      /unknown option "cooldown"/
    );
    assert.throws(
      () =>
        openSplitPayout(escrow, {
          rules: MARKETPLACE,
          destinations: { ghost: "acct-1" },
        }),
      /destination for unknown beneficiary "ghost"/
    );
    assert.throws(
      () => allocateSplitPayout(-1, MARKETPLACE),
      /amountCents must be a non-negative safe integer/
    );
    assert.throws(
      () => allocateSplitPayout(100.5, MARKETPLACE),
      /amountCents must be a non-negative safe integer/
    );
  });
});
