import test from "node:test";
import assert from "node:assert/strict";
import {
  diffSettlementReportsSummaries,
  summarizeSettlementReports,
  type PartyLedger,
  type SettlementCurrencySummary,
  type SettlementReport,
  type SettlementReportResult,
  type SettlementReportsSummary,
  type SettlementReportsSummaryCurrenciesDiff,
  type SettlementReportsSummaryCurrencyDiff,
  type SettlementReportsSummaryDiff,
  type SettlementReportsSummaryPartiesDiff,
  type SettlementReportsSummaryPartyDiff,
} from "../src/index.js";

// Backlog #1101: `diffSettlementReportsSummaries` answers "what moved
// since the summary I stored last night?" for a whole batch, mirroring
// dataquest's `diffTaskSettlementsSummaries` (#1094) and following this
// file's own `diffSettlementReports` (#1092) for the nested shapes
// (parties by role, currency buckets by code). Counts compare exactly;
// money compares at integer-cent precision, so sub-cent float noise is
// not a change and a one-cent difference is.

const DIFF_MESSAGE =
  "invalid settlement reports summary diff: both summaries must be objects";

function fakeSummary(
  overrides: Partial<SettlementReportsSummary> = {},
): SettlementReportsSummary {
  const parties: PartyLedger[] = [
    {
      party: "sponsor",
      label: "Sponsor (depositor)",
      inflow: 10630,
      outflow: 10630,
      net: 0,
    },
    {
      party: "creator",
      label: "Creator (payee)",
      inflow: 10098.5,
      outflow: 0,
      net: 10098.5,
    },
    {
      party: "platform",
      label: "Platform (pro fee)",
      inflow: 531.5,
      outflow: 0,
      net: 531.5,
    },
    {
      party: "referrer",
      label: "Referrer (referral credits)",
      inflow: 0,
      outflow: 0,
      net: 0,
    },
  ];
  const byCurrency: Record<string, SettlementCurrencySummary> = {
    USD: {
      reports: 2,
      totalDeposit: 21260,
      totalInflow: 21260,
      totalOutflow: 21260,
      totalRemaining: 0,
    },
  };
  return {
    total: 2,
    reports: 2,
    errors: 0,
    outcomes: {
      released: 1,
      refunded: 1,
      expired: 0,
      split: 0,
      "partially-released": 0,
    },
    totalDeposit: 21260,
    totalInflow: 21260,
    totalOutflow: 21260,
    totalRemaining: 0,
    parties,
    byCurrency,
    balanced: true,
    ...overrides,
  };
}

function fakeReport(
  id: string,
  opts: { amount?: number; currency?: string; outcome?: "released" | "refunded" } = {},
): SettlementReportResult {
  const amount = opts.amount ?? 10630;
  const report: SettlementReport = {
    escrowId: id,
    outcome: opts.outcome ?? "released",
    deposit: {
      creatorPool: 10000,
      baseFee: 600,
      complexityMultiplier: 1,
      loyaltyDiscount: 0,
      oracleFee: 0,
      adjustedBaseFee: 600,
      deposit: amount,
    },
    parties: [
      {
        party: "sponsor",
        label: "Sponsor (depositor)",
        inflow: amount,
        outflow: amount,
        net: 0,
      },
      {
        party: "creator",
        label: "Creator (payee)",
        inflow: 10098.5,
        outflow: 0,
        net: 10098.5,
      },
      {
        party: "platform",
        label: "Platform (pro fee)",
        inflow: 531.5,
        outflow: 0,
        net: 531.5,
      },
      {
        party: "referrer",
        label: "Referrer (referral credits)",
        inflow: 0,
        outflow: 0,
        net: 0,
      },
    ],
    totalInflow: amount,
    totalOutflow: amount,
    balanced: true,
    eventCount: 4,
  };
  if (opts.currency !== undefined) report.currency = opts.currency;
  return { escrowId: id, report };
}

test("identical summaries diff to {}", () => {
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), fakeSummary()),
    {},
  );
});

test("a single count moving reports only that count", () => {
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), fakeSummary({ total: 3 })),
    { totalChanged: { from: 2, to: 3 } },
  );
  assert.deepEqual(
    diffSettlementReportsSummaries(
      fakeSummary(),
      fakeSummary({ reports: 1, errors: 1 }),
    ),
    {
      reportsChanged: { from: 2, to: 1 },
      errorsChanged: { from: 0, to: 1 },
    },
  );
});

test("a single money field moving reports only that field", () => {
  assert.deepEqual(
    diffSettlementReportsSummaries(
      fakeSummary(),
      fakeSummary({ totalDeposit: 31890 }),
    ),
    { totalDepositChanged: { from: 21260, to: 31890 } },
  );
});

test("a sub-cent money figure is rejected by the shape gate, not diffed as no change", () => {
  // Before backlog #1292 this diffed to {}: `sameMoney` compares at
  // cent precision, so 0.004 of drift read as no move. The shape
  // gate now runs first and a non-cent-exact money figure is not a
  // summary at all, so it throws instead — the cent rule still lives
  // in `sameMoney` for the field compares, but a sub-cent figure
  // never reaches them through this entry point.
  assert.throws(
    () =>
      diffSettlementReportsSummaries(
        fakeSummary(),
        fakeSummary({ totalDeposit: 21260.004 }),
      ),
    (err: unknown) =>
      err instanceof Error &&
      err.message ===
        "invalid settlement reports summary diff: totalDeposit must be a cent-exact number, got 21260.004",
  );
});

test("a one-cent money difference is a change", () => {
  assert.deepEqual(
    diffSettlementReportsSummaries(
      fakeSummary(),
      fakeSummary({ totalDeposit: 21260.01 }),
    ),
    { totalDepositChanged: { from: 21260, to: 21260.01 } },
  );
});

test("one outcome tier moving reports the whole outcomes record", () => {
  const after = fakeSummary({
    outcomes: {
      released: 2,
      refunded: 0,
      expired: 0,
      split: 0,
      "partially-released": 0,
    },
  });
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), after),
    {
      outcomesChanged: {
        from: {
          released: 1,
          refunded: 1,
          expired: 0,
          split: 0,
          "partially-released": 0,
        },
        to: {
          released: 2,
          refunded: 0,
          expired: 0,
          split: 0,
          "partially-released": 0,
        },
      },
    },
  );
});

test("a balanced flip is its own entry", () => {
  assert.deepEqual(
    diffSettlementReportsSummaries(
      fakeSummary(),
      fakeSummary({ balanced: false }),
    ),
    { balancedChanged: { from: true, to: false } },
  );
});

test("one party role moving one figure reports that role only", () => {
  const after = fakeSummary();
  after.parties[1] = { ...after.parties[1]!, outflow: 50, net: 10048.5 };
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), after),
    {
      partiesChanged: {
        added: [],
        removed: [],
        changed: [
          {
            role: "creator",
            from: {
              party: "creator",
              label: "Creator (payee)",
              inflow: 10098.5,
              outflow: 0,
              net: 10098.5,
            },
            to: {
              party: "creator",
              label: "Creator (payee)",
              inflow: 10098.5,
              outflow: 50,
              net: 10048.5,
            },
          },
        ],
      },
    },
  );
});

test("a summary missing a party role is rejected by the shape gate, not diffed as removed", () => {
  // Before backlog #1292 a three-party summary diffed as
  // `removed: ["referrer"]`. The shape gate now runs first and a
  // summary must carry exactly the four party roles, so the missing
  // role throws instead — party add/remove stays in the comparison
  // code (unchanged) but is unreachable for shape-valid summaries,
  // while currency add/remove is still reachable and still covered
  // by the currency test below.
  const withoutReferrer = fakeSummary();
  withoutReferrer.parties = withoutReferrer.parties.slice(0, 3);
  assert.throws(
    () => diffSettlementReportsSummaries(fakeSummary(), withoutReferrer),
    (err: unknown) =>
      err instanceof Error &&
      err.message ===
        "invalid settlement reports summary diff: parties must be an array of exactly 4 PartyLedger entries",
  );
  assert.throws(
    () => diffSettlementReportsSummaries(withoutReferrer, fakeSummary()),
    (err: unknown) =>
      err instanceof Error &&
      err.message ===
        "invalid settlement reports summary diff: parties must be an array of exactly 4 PartyLedger entries",
  );
});

test("one currency bucket moving one figure reports that bucket only", () => {
  const after = fakeSummary();
  after.byCurrency = {
    USD: { ...after.byCurrency.USD!, totalInflow: 22000 },
  };
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), after),
    {
      byCurrencyChanged: {
        added: [],
        removed: [],
        changed: [
          {
            currency: "USD",
            from: {
              reports: 2,
              totalDeposit: 21260,
              totalInflow: 21260,
              totalOutflow: 21260,
              totalRemaining: 0,
            },
            to: {
              reports: 2,
              totalDeposit: 21260,
              totalInflow: 22000,
              totalOutflow: 21260,
              totalRemaining: 0,
            },
          },
        ],
      },
    },
  );
});

test("a currency present on one side only reports the whole bucket", () => {
  const withEur = fakeSummary();
  withEur.byCurrency = {
    ...withEur.byCurrency,
    EUR: {
      reports: 1,
      totalDeposit: 5000,
      totalInflow: 5000,
      totalOutflow: 5000,
      totalRemaining: 0,
    },
  };
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), withEur),
    {
      byCurrencyChanged: { added: ["EUR"], removed: [], changed: [] },
    },
  );
  const withoutUsd = fakeSummary();
  withoutUsd.byCurrency = {};
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), withoutUsd),
    {
      byCurrencyChanged: { added: [], removed: ["USD"], changed: [] },
    },
  );
});

test("two money fields moving by the same amount are both reported (no netting)", () => {
  assert.deepEqual(
    diffSettlementReportsSummaries(
      fakeSummary(),
      fakeSummary({ totalDeposit: 21360, totalInflow: 21360 }),
    ),
    {
      totalDepositChanged: { from: 21260, to: 21360 },
      totalInflowChanged: { from: 21260, to: 21360 },
    },
  );
});

test("empty batch against empty batch diffs to {}; against a settled batch every field moves", () => {
  const empty = summarizeSettlementReports([]);
  assert.deepEqual(diffSettlementReportsSummaries(empty, empty), {});
  const settled = summarizeSettlementReports([
    fakeReport("s-1", { currency: "USD" }),
  ]);
  const diff = diffSettlementReportsSummaries(empty, settled);
  assert.deepEqual(diff.totalChanged, { from: 0, to: 1 });
  assert.deepEqual(diff.reportsChanged, { from: 0, to: 1 });
  assert.deepEqual(diff.outcomesChanged, {
    from: { released: 0, refunded: 0, expired: 0, split: 0, "partially-released": 0 },
    to: { released: 1, refunded: 0, expired: 0, split: 0, "partially-released": 0 },
  });
  assert.deepEqual(diff.totalDepositChanged, { from: 0, to: 10630 });
  assert.deepEqual(diff.totalInflowChanged, { from: 0, to: 10630 });
  assert.deepEqual(diff.totalOutflowChanged, { from: 0, to: 10630 });
  // Both summaries are balanced (vacuously true for the empty batch),
  // so no balanced entry appears even though everything else moved.
  assert.equal(diff.balancedChanged, undefined);
  assert.deepEqual(diff.partiesChanged?.changed.map((c) => c.role), [
    "sponsor",
    "creator",
    "platform",
  ]);
  assert.deepEqual(diff.byCurrencyChanged, {
    added: ["USD"],
    removed: [],
    changed: [],
  });
});

test("non-object inputs throw with the #1092-shaped message", () => {
  const good = fakeSummary();
  for (const bad of [null, undefined, "summary", 42, []]) {
    assert.throws(
      () => diffSettlementReportsSummaries(bad as never, good),
      (err: unknown) =>
        err instanceof Error && err.message === DIFF_MESSAGE,
    );
    assert.throws(
      () => diffSettlementReportsSummaries(good, bad as never),
      (err: unknown) =>
        err instanceof Error && err.message === DIFF_MESSAGE,
    );
  }
});

test("pure: inputs are untouched and every diff is a fresh object", () => {
  const a = fakeSummary();
  const b = fakeSummary({ totalDeposit: 31890 });
  const beforeA = JSON.stringify(a);
  const beforeB = JSON.stringify(b);
  const diff1 = diffSettlementReportsSummaries(a, b);
  const diff2 = diffSettlementReportsSummaries(a, b);
  assert.notEqual(diff1, diff2);
  assert.notEqual(diff1.totalDepositChanged, diff2.totalDepositChanged);
  assert.equal(JSON.stringify(a), beforeA);
  assert.equal(JSON.stringify(b), beforeB);
  // Mutating the diff's detached copies must not reach the inputs.
  const c = fakeSummary();
  const d = fakeSummary({
    outcomes: {
      released: 2,
      refunded: 0,
      expired: 0,
      split: 0,
      "partially-released": 0,
    },
  });
  const beforeC = JSON.stringify(c);
  const beforeD = JSON.stringify(d);
  const moved = diffSettlementReportsSummaries(c, d);
  if (moved.outcomesChanged !== undefined) {
    moved.outcomesChanged.from.released = 999;
    moved.outcomesChanged.to.released = 999;
  }
  assert.equal(JSON.stringify(c), beforeC);
  assert.equal(JSON.stringify(d), beforeD);
});

test("end to end: the same batch re-summarized after one payout changes diffs exactly the moved fields", () => {
  const batch = [fakeReport("s-1", { currency: "USD" }), fakeReport("s-2", { currency: "USD" })];
  const before = summarizeSettlementReports(batch);
  const rerun = summarizeSettlementReports(batch);
  assert.deepEqual(diffSettlementReportsSummaries(before, rerun), {});
  const changed = [
    fakeReport("s-1", { currency: "USD" }),
    fakeReport("s-2", { currency: "USD", amount: 20000 }),
  ];
  const after = summarizeSettlementReports(changed);
  const diff = diffSettlementReportsSummaries(before, after);
  assert.deepEqual(diff.totalDepositChanged, { from: 21260, to: 30630 });
  assert.deepEqual(diff.totalInflowChanged, { from: 21260, to: 30630 });
  assert.deepEqual(diff.totalOutflowChanged, { from: 21260, to: 30630 });
  assert.equal(diff.totalChanged, undefined);
  assert.equal(diff.reportsChanged, undefined);
  assert.equal(diff.outcomesChanged, undefined);
  assert.equal(diff.balancedChanged, undefined);
  // Only the sponsor row moves: the fixture's creator/platform rows are
  // fixed slices of the original deposit, so they stay put.
  assert.deepEqual(diff.partiesChanged?.changed.map((c) => c.role), [
    "sponsor",
  ]);
  assert.equal(diff.byCurrencyChanged?.changed.length, 1);
  assert.equal(diff.byCurrencyChanged?.changed[0]!.currency, "USD");
  assert.deepEqual(diff.byCurrencyChanged?.changed[0].to.totalDeposit, 30630);
});

// ---------------------------------------------------------------------------
// Backlog #1779: shape pins for the four diff subtypes
// (`SettlementReportsSummaryPartyDiff`, `...PartiesDiff`,
// `...CurrencyDiff`, `...CurrenciesDiff`) and their parent. The tests
// above pin the diff's verdicts field by field; these pin the shapes
// themselves — field sets, key order, list ordering, and the detached
// copies — so a refactor that renames, reorders, or aliases a nested
// object fails here instead of drifting silently.

function bucket(
  overrides: Partial<SettlementCurrencySummary> = {},
): SettlementCurrencySummary {
  return {
    reports: 1,
    totalDeposit: 1000,
    totalInflow: 1000,
    totalOutflow: 1000,
    totalRemaining: 0,
    ...overrides,
  };
}

test("#1779: parent diff carries moved fields only, in declaration order", () => {
  const after = fakeSummary({
    total: 3,
    reports: 3,
    errors: 1,
    outcomes: {
      released: 2,
      refunded: 1,
      expired: 0,
      split: 0,
      "partially-released": 0,
    },
    totalDeposit: 31890,
    totalInflow: 31890,
    totalOutflow: 31890,
    totalRemaining: 100,
    balanced: false,
  });
  after.parties[1] = { ...after.parties[1]!, inflow: 10100, net: 10100 };
  after.byCurrency = { USD: { ...after.byCurrency.USD!, totalInflow: 22000 } };
  const diff: SettlementReportsSummaryDiff = diffSettlementReportsSummaries(
    fakeSummary(),
    after,
  );
  assert.deepEqual(Object.keys(diff), [
    "totalChanged",
    "reportsChanged",
    "errorsChanged",
    "outcomesChanged",
    "totalDepositChanged",
    "totalInflowChanged",
    "totalOutflowChanged",
    "totalRemainingChanged",
    "partiesChanged",
    "byCurrencyChanged",
    "balancedChanged",
  ]);
  // Every { from, to } pair is exactly those two keys, in that order.
  for (const key of [
    "totalChanged",
    "reportsChanged",
    "errorsChanged",
    "outcomesChanged",
    "totalDepositChanged",
    "totalInflowChanged",
    "totalOutflowChanged",
    "totalRemainingChanged",
    "balancedChanged",
  ] as const) {
    assert.deepEqual(Object.keys(diff[key]!), ["from", "to"], key);
  }
  assert.deepEqual(Object.keys(diff.outcomesChanged!.from), [
    "released",
    "refunded",
    "expired",
    "split",
    "partially-released",
  ]);
});

test("#1779: party and currency subtype field sets and key order", () => {
  const after = fakeSummary();
  after.parties[2] = { ...after.parties[2]!, inflow: 600, net: 600 };
  after.byCurrency = {
    USD: { ...after.byCurrency.USD!, reports: 3 },
    EUR: bucket(),
  };
  const diff = diffSettlementReportsSummaries(fakeSummary(), after);

  const parties: SettlementReportsSummaryPartiesDiff = diff.partiesChanged!;
  assert.deepEqual(Object.keys(parties), ["added", "removed", "changed"]);
  assert.deepEqual(parties.added, []);
  assert.deepEqual(parties.removed, []);
  const party: SettlementReportsSummaryPartyDiff = parties.changed[0]!;
  assert.deepEqual(Object.keys(party), ["role", "from", "to"]);
  assert.equal(party.role, "platform");
  assert.deepEqual(Object.keys(party.from), [
    "party",
    "label",
    "inflow",
    "outflow",
    "net",
  ]);
  assert.deepEqual(Object.keys(party.to), Object.keys(party.from));

  const currencies: SettlementReportsSummaryCurrenciesDiff =
    diff.byCurrencyChanged!;
  assert.deepEqual(Object.keys(currencies), ["added", "removed", "changed"]);
  assert.deepEqual(currencies.added, ["EUR"]);
  assert.deepEqual(currencies.removed, []);
  const currency: SettlementReportsSummaryCurrencyDiff =
    currencies.changed[0]!;
  assert.deepEqual(Object.keys(currency), ["currency", "from", "to"]);
  assert.equal(currency.currency, "USD");
  assert.deepEqual(Object.keys(currency.from), [
    "reports",
    "totalDeposit",
    "totalInflow",
    "totalOutflow",
    "totalRemaining",
  ]);
  assert.deepEqual(Object.keys(currency.to), Object.keys(currency.from));
});

test("#1779: partiesChanged/byCurrencyChanged appear only when their dimension moved", () => {
  const partyOnly = fakeSummary();
  partyOnly.parties[0] = { ...partyOnly.parties[0]!, outflow: 1, net: -1 };
  const partyDiff = diffSettlementReportsSummaries(fakeSummary(), partyOnly);
  assert.notEqual(partyDiff.partiesChanged, undefined);
  assert.equal(partyDiff.byCurrencyChanged, undefined);

  const currencyOnly = fakeSummary();
  currencyOnly.byCurrency = {
    USD: { ...currencyOnly.byCurrency.USD!, totalRemaining: 5 },
  };
  const currencyDiff = diffSettlementReportsSummaries(
    fakeSummary(),
    currencyOnly,
  );
  assert.equal(currencyDiff.partiesChanged, undefined);
  assert.notEqual(currencyDiff.byCurrencyChanged, undefined);
  // Once present, all three lists are present even when two are empty.
  assert.deepEqual(Object.keys(currencyDiff.byCurrencyChanged!), [
    "added",
    "removed",
    "changed",
  ]);
});

test("#1779: a label-only party rename is a move", () => {
  const after = fakeSummary();
  after.parties[1] = { ...after.parties[1]!, label: "Creator (renamed)" };
  const diff = diffSettlementReportsSummaries(fakeSummary(), after);
  assert.deepEqual(
    diff.partiesChanged?.changed.map((c) => c.role),
    ["creator"],
  );
  const entry = diff.partiesChanged!.changed[0]!;
  assert.equal(entry.from.label, "Creator (payee)");
  assert.equal(entry.to.label, "Creator (renamed)");
  assert.equal(entry.from.inflow, entry.to.inflow);
  assert.equal(entry.from.net, entry.to.net);
});

test("#1779: party changed order follows a's party order, not b's", () => {
  const base = fakeSummary();
  const byRole = new Map(base.parties.map((p) => [p.party, p]));
  const a = fakeSummary({
    parties: [
      byRole.get("platform")!,
      byRole.get("creator")!,
      byRole.get("sponsor")!,
      byRole.get("referrer")!,
    ],
  });
  const moved = (p: PartyLedger): PartyLedger => ({
    ...p,
    inflow: p.inflow + 1,
    net: p.net + 1,
  });
  const b = fakeSummary({
    parties: [
      byRole.get("referrer")!,
      moved(byRole.get("sponsor")!),
      moved(byRole.get("creator")!),
      moved(byRole.get("platform")!),
    ],
  });
  const diff = diffSettlementReportsSummaries(a, b);
  assert.deepEqual(
    diff.partiesChanged?.changed.map((c) => c.role),
    ["platform", "creator", "sponsor"],
  );
  assert.deepEqual(diff.partiesChanged?.added, []);
  assert.deepEqual(diff.partiesChanged?.removed, []);
});

test("#1779: party one-cent move counts; sub-cent party money is rejected by the gate", () => {
  const oneCent = fakeSummary();
  oneCent.parties[1] = {
    ...oneCent.parties[1]!,
    inflow: 10098.51,
    net: 10098.51,
  };
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), oneCent).partiesChanged
      ?.changed.map((c) => c.role),
    ["creator"],
  );
  const subCent = fakeSummary();
  subCent.parties[1] = { ...subCent.parties[1]!, inflow: 10098.504 };
  assert.throws(
    () => diffSettlementReportsSummaries(fakeSummary(), subCent),
    (err: unknown) =>
      err instanceof Error &&
      err.message ===
        "invalid settlement reports summary diff: parties.creator.inflow must be a cent-exact number, got 10098.504",
  );
});

test("#1779: currency added/removed/changed ordering and whole-bucket reporting", () => {
  const a = fakeSummary({
    byCurrency: {
      USD: bucket({ reports: 2, totalDeposit: 21260 }),
      EUR: bucket(),
      GBP: bucket({ totalDeposit: 2000 }),
    },
  });
  const b = fakeSummary({
    byCurrency: {
      GBP: bucket({ totalDeposit: 2000, totalRemaining: 7 }),
      JPY: bucket({ totalDeposit: 3000 }),
      EUR: bucket({ reports: 2 }),
      CHF: bucket({ totalDeposit: 4000 }),
    },
  });
  const diff = diffSettlementReportsSummaries(a, b);
  // added follows b's key order, removed and changed follow a's.
  assert.deepEqual(diff.byCurrencyChanged?.added, ["JPY", "CHF"]);
  assert.deepEqual(diff.byCurrencyChanged?.removed, ["USD"]);
  assert.deepEqual(
    diff.byCurrencyChanged?.changed.map((c) => c.currency),
    ["EUR", "GBP"],
  );
  // One-sided buckets are reported whole: they never appear in changed.
  for (const entry of diff.byCurrencyChanged!.changed) {
    assert.ok(entry.currency !== "JPY" && entry.currency !== "CHF");
  }
});

test("#1779: bucket reports-only and one-cent moves count; sub-cent bucket money is rejected", () => {
  const reportsOnly = fakeSummary();
  reportsOnly.byCurrency = {
    USD: { ...reportsOnly.byCurrency.USD!, reports: 3 },
  };
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), reportsOnly)
      .byCurrencyChanged?.changed.map((c) => c.currency),
    ["USD"],
  );
  const oneCent = fakeSummary();
  oneCent.byCurrency = {
    USD: { ...oneCent.byCurrency.USD!, totalRemaining: 0.01 },
  };
  assert.deepEqual(
    diffSettlementReportsSummaries(fakeSummary(), oneCent).byCurrencyChanged
      ?.changed.map((c) => c.currency),
    ["USD"],
  );
  const subCent = fakeSummary();
  subCent.byCurrency = {
    USD: { ...subCent.byCurrency.USD!, totalInflow: 21260.004 },
  };
  assert.throws(
    () => diffSettlementReportsSummaries(fakeSummary(), subCent),
    (err: unknown) =>
      err instanceof Error &&
      err.message ===
        "invalid settlement reports summary diff: byCurrency.USD.totalInflow must be a cent-exact number, got 21260.004",
  );
});

test("#1779: 0.28 to 0.29 is a one-cent move (cent rounding, not truncation)", () => {
  // 0.29 * 100 is 28.999999999999998 in binary floating point: a
  // truncating cent conversion would read both sides as 28 cents and
  // miss the move. The diff rounds to whole cents, so it reports.
  const a = fakeSummary();
  a.byCurrency = { USD: { ...a.byCurrency.USD!, totalRemaining: 0.28 } };
  const b = fakeSummary();
  b.byCurrency = { USD: { ...b.byCurrency.USD!, totalRemaining: 0.29 } };
  const diff = diffSettlementReportsSummaries(a, b);
  assert.deepEqual(
    diff.byCurrencyChanged?.changed.map((c) => c.currency),
    ["USD"],
  );
  assert.equal(diff.byCurrencyChanged!.changed[0]!.from.totalRemaining, 0.28);
  assert.equal(diff.byCurrencyChanged!.changed[0]!.to.totalRemaining, 0.29);
});

test("#1779: nested party and currency copies are detached from both inputs", () => {
  const a = fakeSummary();
  const b = fakeSummary();
  b.parties[1] = { ...b.parties[1]!, outflow: 50, net: 10048.5 };
  b.byCurrency = {
    USD: { ...b.byCurrency.USD!, totalInflow: 22000 },
    EUR: bucket(),
  };
  const beforeA = JSON.stringify(a);
  const beforeB = JSON.stringify(b);
  const diff = diffSettlementReportsSummaries(a, b);

  const party = diff.partiesChanged!.changed[0]!;
  assert.notEqual(party.from, a.parties[1]);
  assert.notEqual(party.to, b.parties[1]);
  const currency = diff.byCurrencyChanged!.changed[0]!;
  assert.notEqual(currency.from, a.byCurrency.USD);
  assert.notEqual(currency.to, b.byCurrency.USD);
  assert.notEqual(diff.byCurrencyChanged!.added, a.byCurrency);

  party.from.inflow = 999;
  party.to.net = 999;
  currency.from.totalDeposit = 1;
  currency.to.totalInflow = 1;
  diff.byCurrencyChanged!.added.push("ZZZ");
  diff.partiesChanged!.removed.push("referrer");
  assert.equal(JSON.stringify(a), beforeA);
  assert.equal(JSON.stringify(b), beforeB);

  // A second diff of the same inputs is unaffected by the mutation.
  const again = diffSettlementReportsSummaries(a, b);
  assert.equal(again.partiesChanged!.changed[0]!.from.inflow, 10098.5);
  assert.deepEqual(again.byCurrencyChanged!.added, ["EUR"]);
});
