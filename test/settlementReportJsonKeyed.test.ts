import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  Escrow,
  buildSettlementReport,
  calculateDeposit,
  parseSettlementReportJson,
  renderReportJson,
  type KeyedSettlementReportJson,
  type SettlementReport,
} from "../src/index.js";

/**
 * The plain report JSON is structural validation only — a hand-built
 * document with internally consistent fields passes. The keyed form
 * closes that gap for the API/storage hop: the same report wrapped in
 * an HMAC-SHA256 envelope `{ v: 1, report, mac }`, mirroring the
 * keyed summary JSON (backlog #1634) and the sibling signed-snapshot
 * envelopes. The keyed `renderReportJson` / `parseSettlementReportJson`
 * overloads take `{ auditKey }`, the same shape the keyed audit hash
 * chain takes.
 */

const KEY = "audit-key-1646-do-not-print";

function goldenDeposit() {
  // Portfolio golden vector: pool $10,000, base $600 × 1.0, loyalty −$30,
  // oracle +$60 → deposit $10,630.
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function releaseEscrow(id = "esc-10630") {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE");
  return e;
}

function releasedReport(id = "esc-10630"): SettlementReport {
  const escrow = releaseEscrow(id);
  return buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
  });
}

/**
 * Independent canonical-JSON reimplementation (keys sorted
 * recursively) for the tests that must re-MAC a hand-built envelope:
 * it proves the MAC input is the sorted-keys canonical form, not the
 * library's own canonicalizer restated.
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

function keyedText(report?: SettlementReport): string {
  return renderReportJson(report ?? releasedReport(), { auditKey: KEY });
}

function keyedDoc(text?: string): KeyedSettlementReportJson {
  return JSON.parse(text ?? keyedText()) as KeyedSettlementReportJson;
}

test("keyed round-trip returns the golden report", () => {
  const report = releasedReport();
  const parsed = parseSettlementReportJson(keyedText(report), {
    auditKey: KEY,
  });
  assert.deepEqual(parsed, report);
  assert.equal(parsed.escrowId, "esc-10630");
  assert.equal(parsed.outcome, "released");
  assert.equal(parsed.releasePath, "VERIFY_PASS → RELEASE");
  assert.equal(parsed.balanced, true);
  assert.equal(parsed.deposit.deposit, 10630);
});

test("keyed re-render is byte-identical", () => {
  const text = keyedText();
  const parsed = parseSettlementReportJson(text, { auditKey: KEY });
  assert.equal(renderReportJson(parsed, { auditKey: KEY }), text);
});

test("keyed render is deterministic across calls", () => {
  const report = releasedReport();
  assert.equal(
    renderReportJson(report, { auditKey: KEY }),
    renderReportJson(report, { auditKey: KEY }),
  );
});

test("string key and Buffer key are interchangeable", () => {
  const report = releasedReport();
  const fromString = renderReportJson(report, { auditKey: KEY });
  const fromBuffer = renderReportJson(report, {
    auditKey: Buffer.from(KEY, "utf8"),
  });
  assert.equal(fromString, fromBuffer);
  assert.deepEqual(
    parseSettlementReportJson(fromString, {
      auditKey: Buffer.from(KEY, "utf8"),
    }),
    report,
  );
  assert.deepEqual(
    parseSettlementReportJson(fromBuffer, { auditKey: KEY }),
    report,
  );
});

test("envelope mac matches an independently computed HMAC over canonical JSON", () => {
  const doc = keyedDoc();
  const mac = createHmac("sha256", KEY)
    .update(canonicalJson(doc.report), "utf8")
    .digest("hex");
  assert.equal(doc.mac, mac);
  assert.match(doc.mac, /^[0-9a-f]{64}$/);
  assert.equal(doc.v, 1);
});

test("the key is never written into the rendered text", () => {
  const text = keyedText();
  assert.ok(!text.includes(KEY));
  assert.ok(!text.includes("auditKey"));
});

test("wrong key rejects with a mac mismatch", () => {
  assert.throws(
    () =>
      parseSettlementReportJson(keyedText(), { auditKey: "wrong-key" }),
    /cannot parse settlement report JSON: mac mismatch/,
  );
});

test("keyed document parsed without a key rejects", () => {
  assert.throws(
    () => parseSettlementReportJson(keyedText()),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /cannot parse settlement report JSON: /);
      assert.doesNotMatch(err.message, /mac mismatch/);
      return true;
    },
  );
});

test("plain document parsed with a key rejects", () => {
  const plain = renderReportJson(releasedReport());
  assert.throws(
    () => parseSettlementReportJson(plain, { auditKey: KEY }),
    /cannot parse settlement report JSON: keyed report envelope is missing field "v"/,
  );
});

test("tampered report amount rejects with a mac mismatch", () => {
  const doc = keyedDoc();
  const mutated = {
    ...doc.report,
    deposit: { ...doc.report.deposit, deposit: 10631 },
  };
  const text = JSON.stringify({ v: 1, report: mutated, mac: doc.mac });
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    /cannot parse settlement report JSON: mac mismatch/,
  );
});

test("tampered party ledger figure rejects with a mac mismatch", () => {
  const doc = keyedDoc();
  const mutated = {
    ...doc.report,
    parties: doc.report.parties.map((party) =>
      party.party === "creator" ? { ...party, net: 10098.51 } : party,
    ),
  };
  const text = JSON.stringify({ v: 1, report: mutated, mac: doc.mac });
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    /cannot parse settlement report JSON: mac mismatch/,
  );
});

test("tampered mac rejects with a mac mismatch", () => {
  const doc = keyedDoc();
  const flipped = doc.mac.startsWith("0")
    ? `1${doc.mac.slice(1)}`
    : `0${doc.mac.slice(1)}`;
  const text = JSON.stringify({ v: 1, report: doc.report, mac: flipped });
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    /cannot parse settlement report JSON: mac mismatch/,
  );
});

test("version gate rejects v 2 and v \"1\"", () => {
  const doc = keyedDoc();
  for (const v of [2, "1"]) {
    const text = JSON.stringify({ v, report: doc.report, mac: doc.mac });
    assert.throws(
      () => parseSettlementReportJson(text, { auditKey: KEY }),
      /cannot parse settlement report JSON: unsupported keyed report version/,
    );
  }
});

test("unknown envelope field rejects, including a smuggled key", () => {
  const doc = keyedDoc();
  const text = JSON.stringify({
    v: 1,
    report: doc.report,
    mac: doc.mac,
    auditKey: KEY,
  });
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    /cannot parse settlement report JSON: keyed report envelope has unknown field "auditKey"/,
  );
});

test("missing mac field rejects", () => {
  const doc = keyedDoc();
  const text = JSON.stringify({ v: 1, report: doc.report });
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    /cannot parse settlement report JSON: keyed report envelope is missing field "mac"/,
  );
});

test("mac of the wrong shape rejects before any comparison", () => {
  const doc = keyedDoc();
  for (const mac of [doc.mac.toUpperCase(), doc.mac.slice(0, 63), ""]) {
    const text = JSON.stringify({ v: 1, report: doc.report, mac });
    assert.throws(
      () => parseSettlementReportJson(text, { auditKey: KEY }),
      /cannot parse settlement report JSON: keyed report envelope mac must be a 64-character lowercase hex string/,
    );
  }
});

test("non-object envelope rejects", () => {
  assert.throws(
    () => parseSettlementReportJson("[1, 2, 3]", { auditKey: KEY }),
    /cannot parse settlement report JSON: keyed report envelope must be an object/,
  );
});

test("key order does not matter: reordered envelope and report still verify", () => {
  const doc = keyedDoc();
  const shuffledReport: Record<string, unknown> = {};
  for (const k of Object.keys(doc.report).reverse()) {
    shuffledReport[k] = (doc.report as unknown as Record<string, unknown>)[k];
  }
  const text = JSON.stringify({
    mac: doc.mac,
    report: shuffledReport,
    v: 1,
  });
  assert.deepEqual(
    parseSettlementReportJson(text, { auditKey: KEY }),
    doc.report,
  );
});

test("empty or mistyped key is a configuration error on both sides", () => {
  const report = releasedReport();
  assert.throws(
    () => renderReportJson(report, { auditKey: "" }),
    /cannot render settlement report JSON: auditKey must not be empty/,
  );
  assert.throws(
    () =>
      renderReportJson(report, {
        auditKey: 42 as unknown as string,
      }),
    /cannot render settlement report JSON: auditKey must be a non-empty string or Buffer, got number/,
  );
  assert.throws(
    () => parseSettlementReportJson(keyedText(), { auditKey: "" }),
    /cannot parse settlement report JSON: auditKey must not be empty/,
  );
  assert.throws(
    () =>
      parseSettlementReportJson(keyedText(), {
        auditKey: 42 as unknown as string,
      }),
    /cannot parse settlement report JSON: auditKey must be a non-empty string or Buffer, got number/,
  );
});

test("unkeyed form is unchanged: plain bytes carry no envelope", () => {
  const report = releasedReport();
  const plain = renderReportJson(report);
  assert.ok(!plain.includes('"mac"'));
  assert.deepEqual(parseSettlementReportJson(plain), report);
  assert.equal(renderReportJson(parseSettlementReportJson(plain)), plain);
});

test("non-finite figure (1e999) reports as mac mismatch, not a canonicalization leak", () => {
  const text = keyedText().replace('"deposit":10630', '"deposit":1e999');
  assert.ok(text.includes("1e999"));
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    /cannot parse settlement report JSON: mac mismatch/,
  );
});

test("correctly-signed but malformed report reports a shape error, never a silent accept", () => {
  const doc = keyedDoc();
  const mutated = { ...doc.report, balanced: "yes" };
  const mac = createHmac("sha256", KEY)
    .update(canonicalJson(mutated), "utf8")
    .digest("hex");
  const text = JSON.stringify({ v: 1, report: mutated, mac });
  assert.throws(
    () => parseSettlementReportJson(text, { auditKey: KEY }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /cannot parse settlement report JSON: /);
      assert.doesNotMatch(err.message, /mac mismatch/);
      return true;
    },
  );
});

test("second keyed parse yields an independent copy", () => {
  const text = keyedText();
  const first = parseSettlementReportJson(text, { auditKey: KEY });
  first.deposit.deposit = 1;
  const second = parseSettlementReportJson(text, { auditKey: KEY });
  assert.equal(second.deposit.deposit, 10630);
});

test("explicit-undefined optional field round-trips in keyed mode", () => {
  const report = { ...releasedReport(), releasePath: undefined };
  const text = renderReportJson(report, { auditKey: KEY });
  const parsed = parseSettlementReportJson(text, { auditKey: KEY });
  assert.equal(parsed.releasePath, undefined);
  assert.equal("releasePath" in parsed, false);
  assert.equal(renderReportJson(parsed, { auditKey: KEY }), text);
});
