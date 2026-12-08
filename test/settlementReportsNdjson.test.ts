import test from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReports,
  calculateDeposit,
  createQuorum,
  dispatchArbitration,
  settlementReportsFromNdjson,
  settlementReportsToNdjson,
  type SettlementReportInputs,
  type SettlementReportResult,
} from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];
const SPLIT_70_30 = { creatorCents: 744100, sponsorCents: 318900 };

function deposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function released(id: string) {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE");
  return e;
}

function refunded(id: string) {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_FAIL");
  e.dispatch("ARBITRATE_REFUND");
  return e;
}

function expired(id: string) {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("EXPIRE");
  return e;
}

function split(id: string) {
  const e = new Escrow(id);
  // Amount pinned: the split sum check reads the still-locked balance
  // from the trail, so this FUND must carry the golden 10630.
  e.dispatch("FUND", undefined, 10630);
  e.dispatch("DISPUTE");
  const quorum = createQuorum({ threshold: 5, signers: SIGNERS });
  for (let i = 0; i < 5; i++) quorum.approve(SIGNERS[i]!);
  dispatchArbitration(e, quorum, "split", undefined, { split: SPLIT_70_30 });
  return e;
}

function inputsFor(
  e: Escrow,
  extra: Partial<SettlementReportInputs> = {},
): SettlementReportInputs {
  return {
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: deposit(),
    settlement: { proFeeBps: 500 },
    ...extra,
  };
}

/** Mixed batch: all five outcomes plus one per-entry failure. */
function mixedResults(): SettlementReportResult[] {
  const rel = released("n-rel");
  const ref = refunded("n-ref");
  const exp = expired("n-exp");
  const spl = split("n-split");
  const part = new Escrow("n-part");
  part.dispatch("FUND");
  const open = new Escrow("n-open");
  open.dispatch("FUND");
  return buildSettlementReports([
    inputsFor(rel),
    inputsFor(ref),
    inputsFor(exp),
    inputsFor(spl),
    inputsFor(part, { partialRelease: { released: 1000, proFeeBps: 500 } }),
    inputsFor(open),
  ]);
}

test("mixed batch round-trips: all five outcomes plus the error entry, order preserved", () => {
  const results = mixedResults();
  assert.deepEqual(
    results.map((r) => r.report?.outcome ?? "error"),
    ["released", "refunded", "expired", "split", "partially-released", "error"],
  );
  const text = settlementReportsToNdjson(results);
  const back = settlementReportsFromNdjson(text);
  assert.deepEqual(back, results);
  assert.equal(back[5]!.report, undefined);
  assert.match(back[5]!.error ?? "", /no settlement has happened yet/);
  // The split and partial shapes survive the hop, not just the outcome.
  assert.equal(back[3]!.report?.splitSettlement?.gross, 10630);
  assert.equal(back[4]!.report?.remaining, 9630);
});

test("export is byte-stable: export -> import -> export yields the identical string", () => {
  // One batch, built once: rebuilding re-stamps event timestamps and
  // hash-chain tips, so two fresh batches are never byte-identical.
  const results = mixedResults();
  const text = settlementReportsToNdjson(results);
  assert.equal(settlementReportsToNdjson(settlementReportsFromNdjson(text)), text);
  assert.equal(settlementReportsToNdjson(results), text);
  assert.ok(text.endsWith("\n"));
  assert.equal(text.split("\n").filter((l) => l !== "").length, 6);
});

test("each line is canonical JSON: keys sorted, not caller insertion order", () => {
  const results = mixedResults();
  // Reverse insertion order on the envelope: report before escrowId.
  const reversed = results.map((r) =>
    r.report !== undefined
      ? { report: r.report, escrowId: r.escrowId }
      : { error: r.error, escrowId: r.escrowId },
  );
  const text = settlementReportsToNdjson(
    reversed as SettlementReportResult[],
  );
  const lines = text.split("\n").filter((l) => l !== "");
  for (const line of lines) {
    const keys = Object.keys(JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(keys, [...keys].sort());
  }
  // Sorting beats insertion order on both envelope shapes: the report
  // entry was built `{ report, escrowId }` yet serializes escrowId
  // first, and the error entry was built `{ error, escrowId }` yet
  // serializes error first ("error" < "escrowId").
  assert.ok(lines[0]!.startsWith('{"escrowId":'));
  assert.ok(lines[5]!.startsWith('{"error":'));
});

test("bad JSON line throws with its 1-based physical line number (blank lines counted)", () => {
  const [first] = settlementReportsToNdjson(mixedResults()).split("\n");
  const text = `${first}\n\n{not json\n`;
  assert.throws(
    () => settlementReportsFromNdjson(text),
    /invalid ndjson: line 3: not valid JSON/,
  );
});

test("bad-shape line throws with its 1-based physical line number", () => {
  const lines = settlementReportsToNdjson(mixedResults()).split("\n");
  const parsed = JSON.parse(lines[1]!) as Record<string, unknown>;
  (parsed.report as Record<string, unknown>).outcome = "bogus";
  lines[1] = JSON.stringify(parsed);
  assert.throws(
    () => settlementReportsFromNdjson(lines.join("\n")),
    /invalid ndjson: line 2: outcome must be "released"/,
  );
});

test("CRLF input is accepted and blank lines are skipped", () => {
  const text = settlementReportsToNdjson(mixedResults());
  const crlf = text.replaceAll("\n", "\r\n");
  assert.deepEqual(
    settlementReportsFromNdjson(crlf).map((r) => r.escrowId),
    ["n-rel", "n-ref", "n-exp", "n-split", "n-part", "n-open"],
  );
  assert.deepEqual(
    settlementReportsFromNdjson(`\n${text}\n`).map((r) => r.escrowId),
    ["n-rel", "n-ref", "n-exp", "n-split", "n-part", "n-open"],
  );
});

test("empty, whitespace-only, and non-string input throw", () => {
  assert.throws(() => settlementReportsFromNdjson(""), /invalid ndjson: input is empty/);
  assert.throws(() => settlementReportsFromNdjson("  \n\r\n "), /invalid ndjson: input is empty/);
  assert.throws(
    () => settlementReportsFromNdjson(42 as unknown as string),
    /invalid ndjson: input must be a string/,
  );
});

test("tampered party inflow is rejected: totals no longer recompute", () => {
  const lines = settlementReportsToNdjson(mixedResults()).split("\n");
  const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
  const report = parsed.report as Record<string, unknown>;
  const parties = report.parties as Record<string, unknown>[];
  parties[0]!.inflow = (parties[0]!.inflow as number) + 0.01;
  lines[0] = JSON.stringify(parsed);
  assert.throws(
    () => settlementReportsFromNdjson(lines.join("\n")),
    /invalid ndjson: line 1: .* does not match/,
  );
});

test("tampered party net is rejected: net no longer equals inflow - outflow", () => {
  const lines = settlementReportsToNdjson(mixedResults()).split("\n");
  const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
  const report = parsed.report as Record<string, unknown>;
  const parties = report.parties as Record<string, unknown>[];
  parties[1]!.net = (parties[1]!.net as number) + 0.01;
  lines[0] = JSON.stringify(parsed);
  assert.throws(
    () => settlementReportsFromNdjson(lines.join("\n")),
    /invalid ndjson: line 1: party "creator" net .* does not match inflow .* - outflow/,
  );
});

test("tampered amount retyped to a string is rejected as a shape error", () => {
  const lines = settlementReportsToNdjson(mixedResults()).split("\n");
  const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
  (parsed.report as Record<string, unknown>).totalInflow = "10630";
  lines[0] = JSON.stringify(parsed);
  assert.throws(
    () => settlementReportsFromNdjson(lines.join("\n")),
    /invalid ndjson: line 1: totalInflow must be a finite number/,
  );
});

test("export rejects a report that fails the shape check", () => {
  const good = mixedResults()[0]!;
  const broken = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
  delete (broken.report as Record<string, unknown>).totalInflow;
  assert.throws(
    () => settlementReportsToNdjson([broken as unknown as SettlementReportResult]),
    /cannot render settlement reports as NDJSON: totalInflow must be a finite number/,
  );
});

test("export rejects a report whose ledgers do not add up", () => {
  const good = mixedResults()[0]!;
  const broken = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
  const parties = (broken.report as Record<string, unknown>).parties as Record<
    string,
    unknown
  >[];
  parties[1]!.net = (parties[1]!.net as number) + 0.01;
  assert.throws(
    () =>
      settlementReportsToNdjson([broken as unknown as SettlementReportResult]),
    /cannot render settlement reports as NDJSON: party "creator" net .* does not match/,
  );
});

test("export rejects a malformed envelope: unknown field, both report+error, empty error, empty id", () => {
  const good = mixedResults()[0]!;
  const withExtra = { ...good, smuggled: true };
  assert.throws(
    () => settlementReportsToNdjson([withExtra as unknown as SettlementReportResult]),
    /cannot render settlement reports as NDJSON: unknown field "smuggled"/,
  );
  assert.throws(
    () =>
      settlementReportsToNdjson([
        { escrowId: "n-x", report: good.report, error: "boom" } as unknown as SettlementReportResult,
      ]),
    /cannot render settlement reports as NDJSON: result must carry exactly one of report or error/,
  );
  assert.throws(
    () => settlementReportsToNdjson([{ escrowId: "n-x", error: "" }]),
    /cannot render settlement reports as NDJSON: error must be a non-empty string/,
  );
  assert.throws(
    () => settlementReportsToNdjson([{ escrowId: "", error: "boom" }]),
    /cannot render settlement reports as NDJSON: escrowId must be a non-empty string/,
  );
});

test("import rejects a malformed envelope with its line number", () => {
  const text = settlementReportsToNdjson(mixedResults());
  const smuggled = `${text}{"escrowId":"n-x","error":"boom","secret":"never"}\n`;
  assert.throws(
    () => settlementReportsFromNdjson(smuggled),
    /invalid ndjson: line 7: unknown field "secret"/,
  );
  const both = `${text}{"escrowId":"n-x","report":null,"error":"boom"}\n`;
  assert.throws(
    () => settlementReportsFromNdjson(both),
    /invalid ndjson: line 7: result must carry exactly one of report or error/,
  );
});

test("empty batch exports to the empty string", () => {
  assert.equal(settlementReportsToNdjson([]), "");
});

test("import rejects a duplicate escrowId, naming the repeated line", () => {
  const lines = settlementReportsToNdjson(mixedResults()).split("\n");
  const dup = `${lines.slice(0, 6).join("\n")}\n${lines[0]}\n`;
  assert.throws(
    () => settlementReportsFromNdjson(dup),
    /invalid ndjson: line 7: duplicate escrowId "n-rel"/,
  );
});

test("import returns independent copies: mutating one parse leaves the next untouched", () => {
  const text = settlementReportsToNdjson(mixedResults());
  const first = settlementReportsFromNdjson(text);
  const second = settlementReportsFromNdjson(text);
  first[0]!.report!.totalInflow = 1;
  assert.notEqual(second[0]!.report!.totalInflow, 1);
  assert.equal(second[0]!.report!.totalInflow, 10630);
});

test("error entry round-trips with its message verbatim", () => {
  const results = mixedResults();
  const text = settlementReportsToNdjson(results);
  const back = settlementReportsFromNdjson(text);
  assert.equal(back[5]!.error, results[5]!.error);
  const errorLine = text.split("\n").find((l) => l.includes('"n-open"'))!;
  assert.deepEqual(JSON.parse(errorLine), {
    error: results[5]!.error,
    escrowId: "n-open",
  });
});
