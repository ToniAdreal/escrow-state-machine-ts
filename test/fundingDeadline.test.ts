import assert from "node:assert/strict";
import test from "node:test";
import {
  createFundingCampaign,
  FundingContributionConflictError,
} from "../src/index.js";

const T0 = Date.parse("2026-12-31T00:00:00.000Z");
const HOUR = 3_600_000;

function campaign(overrides = {}) {
  return createFundingCampaign({
    campaignId: "camp-1",
    targetMinorUnits: 100_000,
    currency: "USD",
    opensAtMs: T0,
    deadlineMs: T0 + 24 * HOUR,
    graceMs: 2 * HOUR,
    ...overrides,
  });
}

test("funding deadline: reaching target funds and refunds only the excess", () => {
  const c = campaign();
  const r1 = c.recordContribution({
    contributionId: "c1",
    funderRef: "alice",
    amountMinorUnits: 60_000,
    atMs: T0 + HOUR,
  });
  assert.equal(r1.statusAfter, "open");
  assert.equal(r1.excessRefund, undefined);
  const r2 = c.recordContribution({
    contributionId: "c2",
    funderRef: "bob",
    amountMinorUnits: 55_000,
    atMs: T0 + 2 * HOUR,
  });
  assert.equal(r2.statusAfter, "funded");
  assert.equal(r2.excessRefund?.amountMinorUnits, 15_000);
  assert.equal(r2.excessRefund?.funderRef, "bob");
  assert.equal(r2.excessRefund?.reason, "excess_over_target");
  const s = c.summary(T0 + 3 * HOUR);
  assert.equal(s.lockedMinorUnits, 100_000);
  assert.equal(s.refundedMinorUnits, 15_000);
  assert.equal(s.fundedBps, 10_000);
  assert.equal(s.funderCount, 2);
  // Funded campaigns take no more contributions and cannot cancel.
  assert.throws(
    () =>
      c.recordContribution({
        contributionId: "c3",
        funderRef: "carol",
        amountMinorUnits: 1,
        atMs: T0 + 3 * HOUR,
      }),
    /already funded/
  );
  assert.throws(() => c.cancel(T0 + 3 * HOUR), /cannot be cancelled/);
  // A sweep on a funded campaign issues nothing.
  const sweep = c.sweepAutoRefunds(T0 + 72 * HOUR);
  assert.equal(sweep.status, "funded");
  assert.deepEqual(sweep.instructions, []);
});

test("funding deadline: missed target auto-refunds every funder once", () => {
  const c = campaign();
  c.recordContribution({
    contributionId: "c1",
    funderRef: "alice",
    amountMinorUnits: 30_000,
    atMs: T0 + HOUR,
  });
  c.recordContribution({
    contributionId: "c2",
    funderRef: "bob",
    amountMinorUnits: 20_000,
    atMs: T0 + 2 * HOUR,
  });
  c.recordContribution({
    contributionId: "c3",
    funderRef: "alice",
    amountMinorUnits: 5_000,
    atMs: T0 + 3 * HOUR,
  });
  // Before deadline+grace the sweep is a no-op.
  const early = c.sweepAutoRefunds(T0 + 25 * HOUR);
  assert.equal(early.status, "grace");
  assert.deepEqual(early.instructions, []);
  assert.equal(c.evaluate(T0 + 24 * HOUR), "open");
  assert.equal(c.evaluate(T0 + 26 * HOUR), "grace");
  assert.equal(c.evaluate(T0 + 26 * HOUR + 1), "refund_due");

  const sweep = c.sweepAutoRefunds(T0 + 27 * HOUR);
  assert.equal(sweep.status, "refunded");
  assert.equal(sweep.alreadyIssued, false);
  assert.equal(sweep.totalRefundMinorUnits, 55_000);
  assert.deepEqual(
    sweep.instructions.map((r) => [r.funderRef, r.amountMinorUnits, r.reason]),
    [
      ["alice", 35_000, "deadline_missed"],
      ["bob", 20_000, "deadline_missed"],
    ]
  );
  assert.equal(sweep.instructions[0]?.refundId, "refund:camp-1:alice");
  // Idempotent: a second sweep returns the same instructions.
  const again = c.sweepAutoRefunds(T0 + 28 * HOUR);
  assert.equal(again.alreadyIssued, true);
  assert.deepEqual(again.instructions, sweep.instructions);
  const s = c.summary(T0 + 28 * HOUR);
  assert.equal(s.lockedMinorUnits, 0);
  assert.equal(s.refundedMinorUnits, 55_000);
  assert.equal(s.remainingMinorUnits, 45_000);
});

test("funding deadline: grace window still accepts the funding contribution", () => {
  const c = campaign();
  c.recordContribution({
    contributionId: "c1",
    funderRef: "alice",
    amountMinorUnits: 90_000,
    atMs: T0 + HOUR,
  });
  const late = c.recordContribution({
    contributionId: "c2",
    funderRef: "bob",
    amountMinorUnits: 10_000,
    atMs: T0 + 25 * HOUR,
  });
  assert.equal(late.statusAfter, "funded");
  assert.equal(c.evaluate(T0 + 72 * HOUR), "funded");
});

test("funding deadline: contributions past grace and before open are refused", () => {
  const c = campaign();
  assert.throws(
    () =>
      c.recordContribution({
        contributionId: "c1",
        funderRef: "alice",
        amountMinorUnits: 1,
        atMs: T0 - 1,
      }),
    /predates/
  );
  assert.throws(
    () =>
      c.recordContribution({
        contributionId: "c2",
        funderRef: "alice",
        amountMinorUnits: 1,
        atMs: T0 + 26 * HOUR + 1,
      }),
    /past the funding deadline/
  );
});

test("funding deadline: contribution ids are idempotent and conflict-checked", () => {
  const c = campaign();
  const input = {
    contributionId: "c1",
    funderRef: "alice",
    amountMinorUnits: 10_000,
    atMs: T0 + HOUR,
  };
  c.recordContribution(input);
  const replay = c.recordContribution({ ...input, atMs: T0 + 2 * HOUR });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.atMs, T0 + HOUR);
  assert.equal(c.summary(T0 + 2 * HOUR).contributedMinorUnits, 10_000);
  assert.throws(
    () => c.recordContribution({ ...input, amountMinorUnits: 10_001 }),
    (err: unknown) =>
      err instanceof FundingContributionConflictError &&
      err.code === "FUNDING_CONTRIBUTION_CONFLICT"
  );
  assert.throws(
    () => c.recordContribution({ ...input, funderRef: "bob" }),
    FundingContributionConflictError
  );
});

test("funding deadline: cancel before funding makes refunds due at once", () => {
  const c = campaign();
  c.recordContribution({
    contributionId: "c1",
    funderRef: "alice",
    amountMinorUnits: 40_000,
    atMs: T0 + HOUR,
  });
  assert.equal(c.cancel(T0 + 2 * HOUR), "refund_due");
  assert.equal(c.cancel(T0 + 3 * HOUR), "refund_due");
  assert.throws(
    () =>
      c.recordContribution({
        contributionId: "c2",
        funderRef: "bob",
        amountMinorUnits: 1,
        atMs: T0 + 3 * HOUR,
      }),
    /was cancelled/
  );
  const sweep = c.sweepAutoRefunds(T0 + 3 * HOUR);
  assert.equal(sweep.instructions[0]?.reason, "cancelled");
  assert.equal(sweep.totalRefundMinorUnits, 40_000);
});

test("funding deadline: config and input validation fail closed", () => {
  assert.throws(() => campaign({ targetMinorUnits: 0 }), TypeError);
  assert.throws(() => campaign({ targetMinorUnits: 1.5 }), TypeError);
  assert.throws(() => campaign({ currency: "usd" }), TypeError);
  assert.throws(() => campaign({ deadlineMs: T0 }), RangeError);
  assert.throws(() => campaign({ graceMs: -1 }), TypeError);
  assert.throws(
    () => campaign({ surprise: true } as never),
    /unknown field/
  );
  const c = campaign();
  assert.throws(
    () =>
      c.recordContribution({
        contributionId: "c1",
        funderRef: "alice",
        amountMinorUnits: -5,
        atMs: T0,
      }),
    TypeError
  );
  assert.throws(
    () =>
      c.recordContribution({
        contributionId: " c1",
        funderRef: "alice",
        amountMinorUnits: 5,
        atMs: T0,
      }),
    TypeError
  );
});

test("funding deadline: audit history records the lifecycle in order", () => {
  const c = campaign();
  c.recordContribution({
    contributionId: "c1",
    funderRef: "alice",
    amountMinorUnits: 10_000,
    atMs: T0 + HOUR,
  });
  c.sweepAutoRefunds(T0 + 27 * HOUR);
  assert.deepEqual(
    c.history().map((h) => [h.seq, h.kind]),
    [
      [1, "opened"],
      [2, "contribution"],
      [3, "refund_sweep"],
    ]
  );
  assert.equal(c.summary(T0 + HOUR).fundedBps, 1000);
});
