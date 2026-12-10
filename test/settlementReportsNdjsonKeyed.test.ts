import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  Escrow,
  buildSettlementReports,
  calculateDeposit,
  settlementReportsFromNdjson,
  settlementReportsToNdjson,
  type SettlementReportResult,
} from "../src/index.js";

/**
 * The plain NDJSON batch transport is structural validation plus
 * ledger-arithmetic recomputation only — a hand-built batch whose
 * ledgers add up imports unauthenticated. The keyed form closes that
 * gap per line: `{ v: 1, escrowId, report|error, mac }`, the MAC an
 * HMAC-SHA256 over the canonical JSON of the line without `mac`,
 * mirroring the keyed single-report JSON (backlog #1646) and the
 * keyed summary JSON. Both directions take `{ auditKey }`, the same
 * shape the keyed audit hash chain takes.
 */

const KEY = "audit-key-1656-do-not-print";

function deposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

/** One released report plus one per-entry failure. */
function batch(): SettlementReportResult[] {
  const rel = new Escrow("k-rel");
  rel.dispatch("FUND");
  rel.dispatch("SUBMIT_MILESTONE");
  rel.dispatch("VERIFY_PASS");
  rel.dispatch("RELEASE");
  const open = new Escrow("k-open");
  open.dispatch("FUND");
  const inputs = (e: Escrow) => ({
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: deposit(),
    settlement: { proFeeBps: 500 },
  });
  return buildSettlementReports([inputs(rel), inputs(open)]);
}

/**
 * Independent canonical-JSON reimplementation (keys sorted
 * recursively) for the tests that re-MAC a hand-built line: it proves
 * the MAC input is the sorted-keys canonical form, not the library's
 * own canonicalizer restated.
 */
function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite");
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
      .join(",")}}`;
  }
  throw new Error("non-JSON");
}

function keyedText(results = batch()): string {
  return settlementReportsToNdjson(results, { auditKey: KEY });
}

function linesOf(text: string): Record<string, unknown>[] {
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function textOf(lines: Record<string, unknown>[]): string {
  return lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
}

/** Re-MAC a mutated line with the real key, as a key holder could. */
function resign(line: Record<string, unknown>): Record<string, unknown> {
  const { mac: _mac, ...unsigned } = line;
  return {
    ...unsigned,
    mac: createHmac("sha256", KEY)
      .update(canonicalJson(unsigned), "utf8")
      .digest("hex"),
  };
}

test("keyed round-trip returns the batch, error entry included", () => {
  const results = batch();
  const text = keyedText(results);
  const lines = linesOf(text);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.equal(line.v, 1);
    assert.match(line.mac as string, /^[0-9a-f]{64}$/);
  }
  assert.ok(lines[0]!.report !== undefined);
  assert.ok(lines[1]!.error !== undefined);
  const back = settlementReportsFromNdjson(text, { auditKey: KEY });
  assert.deepEqual(back, results);
});

test("keyed export is byte-stable across export -> import -> export", () => {
  const text = keyedText();
  const back = settlementReportsFromNdjson(text, { auditKey: KEY });
  assert.equal(settlementReportsToNdjson(back, { auditKey: KEY }), text);
});

test("line MAC is HMAC-SHA256 over the canonical line without mac", () => {
  const [line] = linesOf(keyedText());
  const { mac, ...unsigned } = line!;
  const expected = createHmac("sha256", KEY)
    .update(canonicalJson(unsigned), "utf8")
    .digest("hex");
  assert.equal(mac, expected);
});

test("wrong key rejects with mac mismatch naming the line", () => {
  assert.throws(
    () => settlementReportsFromNdjson(keyedText(), { auditKey: "wrong-key" }),
    /invalid ndjson: line 1: mac mismatch/,
  );
});

test("the two forms never accept each other", () => {
  const plain = settlementReportsToNdjson(batch());
  assert.throws(
    () => settlementReportsFromNdjson(plain, { auditKey: KEY }),
    /invalid ndjson: line 1: keyed line is missing field "v"/,
  );
  assert.throws(
    () => settlementReportsFromNdjson(keyedText()),
    /invalid ndjson: line 1: unknown field "(mac|v)"/,
  );
});

test("tampered amount, error, and escrowId each reject as mac mismatch", () => {
  const amount = linesOf(keyedText());
  (amount[0]!.report as Record<string, unknown>).totalInflow = 1;
  assert.throws(
    () => settlementReportsFromNdjson(textOf(amount), { auditKey: KEY }),
    /line 1: mac mismatch/,
  );
  const error = linesOf(keyedText());
  error[1]!.error = "forged failure";
  assert.throws(
    () => settlementReportsFromNdjson(textOf(error), { auditKey: KEY }),
    /line 2: mac mismatch/,
  );
  const id = linesOf(keyedText());
  id[0]!.escrowId = "k-other";
  assert.throws(
    () => settlementReportsFromNdjson(textOf(id), { auditKey: KEY }),
    /line 1: mac mismatch/,
  );
});

test("tampered version and mac reject before any result parsing", () => {
  const v2 = linesOf(keyedText());
  v2[0]!.v = 2;
  assert.throws(
    () => settlementReportsFromNdjson(textOf(v2), { auditKey: KEY }),
    /line 1: unsupported keyed line version 2/,
  );
  const vStr = linesOf(keyedText());
  vStr[0]!.v = "1";
  assert.throws(
    () => settlementReportsFromNdjson(textOf(vStr), { auditKey: KEY }),
    /unsupported keyed line version "1"/,
  );
  const flipped = linesOf(keyedText());
  const mac = flipped[0]!.mac as string;
  flipped[0]!.mac = (mac[0] === "0" ? "1" : "0") + mac.slice(1);
  assert.throws(
    () => settlementReportsFromNdjson(textOf(flipped), { auditKey: KEY }),
    /line 1: mac mismatch/,
  );
  const noMac = linesOf(keyedText());
  delete noMac[0]!.mac;
  assert.throws(
    () => settlementReportsFromNdjson(textOf(noMac), { auditKey: KEY }),
    /keyed line is missing field "mac"/,
  );
  const badMac = linesOf(keyedText());
  badMac[0]!.mac = "not-hex";
  assert.throws(
    () => settlementReportsFromNdjson(textOf(badMac), { auditKey: KEY }),
    /mac must be a 64-character lowercase hex string/,
  );
});

test("an extra line field, including a smuggled key, rejects", () => {
  const lines = linesOf(keyedText());
  lines[0]!.auditKey = KEY;
  assert.throws(
    () => settlementReportsFromNdjson(textOf(lines), { auditKey: KEY }),
    /line 1: unknown field "auditKey"/,
  );
});

test("the key never appears in the exported text", () => {
  assert.ok(!keyedText().includes(KEY));
});

test("string and Buffer keys are interchangeable", () => {
  const asBuffer = Buffer.from(KEY, "utf8");
  const text = settlementReportsToNdjson(batch(), { auditKey: asBuffer });
  assert.deepEqual(settlementReportsFromNdjson(text, { auditKey: KEY }).length, 2);
  assert.deepEqual(
    settlementReportsFromNdjson(keyedText(), { auditKey: asBuffer }).length,
    2,
  );
});

test("empty batch exports empty keyed; empty document still throws keyed", () => {
  assert.equal(settlementReportsToNdjson([], { auditKey: KEY }), "");
  assert.throws(
    () => settlementReportsFromNdjson("", { auditKey: KEY }),
    /invalid ndjson: input is empty/,
  );
  assert.throws(
    () => settlementReportsFromNdjson("  \n", { auditKey: KEY }),
    /invalid ndjson: input is empty/,
  );
});

test("empty or mistyped key is a configuration error on both sides", () => {
  assert.throws(
    () => settlementReportsToNdjson(batch(), { auditKey: "" }),
    /cannot render settlement reports as NDJSON: auditKey must not be empty/,
  );
  assert.throws(
    () =>
      settlementReportsToNdjson(batch(), {
        auditKey: 42 as unknown as string,
      }),
    /auditKey must be a non-empty string or Buffer/,
  );
  assert.throws(
    () => settlementReportsFromNdjson(keyedText(), { auditKey: "" }),
    /invalid ndjson: auditKey must not be empty/,
  );
});

test("unkeyed behavior is unchanged: no v/mac fields, plain round-trip", () => {
  const results = batch();
  const plain = settlementReportsToNdjson(results);
  for (const line of linesOf(plain)) {
    assert.ok(!("v" in line));
    assert.ok(!("mac" in line));
  }
  assert.deepEqual(settlementReportsFromNdjson(plain), results);
  // An options object without a key is the plain form too.
  assert.equal(settlementReportsToNdjson(results, {}), plain);
});

test("correctly-signed but arithmetic-broken report still rejects", () => {
  const lines = linesOf(keyedText());
  (lines[0]!.report as Record<string, unknown>).totalInflow = 1;
  lines[0] = resign(lines[0]!);
  assert.throws(
    () => settlementReportsFromNdjson(textOf(lines), { auditKey: KEY }),
    /line 1: totalInflow 1 does not match/,
  );
});

test("correctly-signed envelope/report escrowId mismatch still rejects", () => {
  const lines = linesOf(keyedText());
  lines[0]!.escrowId = "k-other";
  lines[0] = resign(lines[0]!);
  assert.throws(
    () => settlementReportsFromNdjson(textOf(lines), { auditKey: KEY }),
    /line 1: envelope escrowId "k-other" does not match report escrowId "k-rel"/,
  );
});

test("duplicate escrowId still rejects in keyed mode", () => {
  const [first] = linesOf(keyedText());
  assert.throws(
    () =>
      settlementReportsFromNdjson(textOf([first!, first!]), {
        auditKey: KEY,
      }),
    /line 2: duplicate escrowId "k-rel"/,
  );
});

test("a non-finite figure (1e999) reports as mac mismatch, not a leak", () => {
  const text = keyedText().replace('"totalInflow":10630', '"totalInflow":1e999');
  assert.ok(text.includes("1e999"));
  assert.throws(
    () => settlementReportsFromNdjson(text, { auditKey: KEY }),
    /line 1: mac mismatch/,
  );
});

test("keyed import returns independent copies", () => {
  const text = keyedText();
  const a = settlementReportsFromNdjson(text, { auditKey: KEY });
  const b = settlementReportsFromNdjson(text, { auditKey: KEY });
  assert.deepEqual(a, b);
  assert.notEqual(a[0]!.report, b[0]!.report);
});
