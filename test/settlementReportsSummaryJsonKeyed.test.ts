import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  Escrow,
  buildSettlementReports,
  calculateDeposit,
  parseSettlementReportsSummaryJson,
  renderSettlementReportsSummaryJson,
  summarizeSettlementReports,
  type SettlementReportInputs,
  type SettlementReportResult,
  type SettlementReportsSummary,
} from "../src/index.js";

/**
 * The plain summary JSON is structural validation only — a hand-built
 * document with internally consistent fields passes. The keyed form
 * closes that gap for the API/storage hop: the same summary wrapped
 * in an HMAC-SHA256 envelope `{ v: 1, summary, mac }`, mirroring
 * dataquest's keyed task-settlements summary (backlog #1622) and the
 * sibling signed-snapshot envelopes in this repo. The keyed
 * `renderSettlementReportsSummaryJson` / `parseSettlementReportsSummaryJson`
 * overloads take `{ auditKey }`, the same shape the keyed audit hash
 * chain takes.
 */

const KEY = "audit-key-1634-do-not-print";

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

function funded(id: string) {
  const e = new Escrow(id);
  e.dispatch("FUND", undefined, 10630);
  return e;
}

function inputsFor(e: Escrow, currency?: string): SettlementReportInputs {
  return {
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
    ...(currency !== undefined ? { currency } : {}),
  };
}

function partialInputs(
  e: Escrow,
  releasedAmount: number,
  currency?: string,
): SettlementReportInputs {
  return {
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
    partialRelease: { released: releasedAmount, proFeeBps: 500 },
    ...(currency !== undefined ? { currency } : {}),
  };
}

/**
 * The golden batch: one released USD, one refunded EUR, one partial
 * USD slice of 4252 (proFee 212.60, net 4039.40, 6378 still locked),
 * and one still-open escrow that fails to report (the error entry).
 * Same batch as `test/settlementReportsSummaryCsvJson.test.ts`.
 */
function goldenResults(): SettlementReportResult[] {
  const open = new Escrow("g-open");
  open.dispatch("FUND");
  return buildSettlementReports([
    inputsFor(released("g-rel"), "USD"),
    inputsFor(refunded("g-ref"), "EUR"),
    partialInputs(funded("g-par"), 4252, "USD"),
    inputsFor(open),
  ]);
}

function goldenSummary(): SettlementReportsSummary {
  return summarizeSettlementReports(goldenResults());
}

const GOLDEN_JSON =
  '{"total":4,"reports":3,"errors":1,"outcomes":{"released":1,"refunded":1,"expired":0,"split":0,"partially-released":1},"totalDeposit":31890,"totalInflow":31890,"totalOutflow":31890,"totalRemaining":6378,"parties":[{"party":"sponsor","label":"Sponsor (depositor)","inflow":17008,"outflow":31890,"net":-14882},{"party":"creator","label":"Creator (payee)","inflow":14137.9,"outflow":0,"net":14137.9},{"party":"platform","label":"Platform (pro fee)","inflow":744.1,"outflow":0,"net":744.1},{"party":"referrer","label":"Referrer (referral credits)","inflow":0,"outflow":0,"net":0}],"byCurrency":{"EUR":{"reports":1,"totalDeposit":10630,"totalInflow":10630,"totalOutflow":10630,"totalRemaining":0},"USD":{"reports":2,"totalDeposit":21260,"totalInflow":21260,"totalOutflow":21260,"totalRemaining":6378}},"balanced":true}';

/**
 * Independent canonical-JSON reimplementation (keys sorted
 * recursively) for the one test that must re-MAC a hand-built
 * envelope: it proves the MAC input is the sorted-keys canonical
 * form, not the library's own canonicalizer restated.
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

function keyedText(summary?: SettlementReportsSummary): string {
  return renderSettlementReportsSummaryJson(summary ?? goldenSummary(), {
    auditKey: KEY,
  });
}

function keyedDoc(text?: string): {
  v: unknown;
  summary: Record<string, unknown>;
  mac: string;
} {
  return JSON.parse(text ?? keyedText()) as {
    v: unknown;
    summary: Record<string, unknown>;
    mac: string;
  };
}

test("keyed round-trip returns the golden summary", () => {
  const parsed = parseSettlementReportsSummaryJson(keyedText(), {
    auditKey: KEY,
  });
  assert.deepEqual(parsed, goldenSummary());
});

test("keyed re-render is byte-identical", () => {
  const text = keyedText();
  const parsed = parseSettlementReportsSummaryJson(text, { auditKey: KEY });
  assert.equal(
    renderSettlementReportsSummaryJson(parsed, { auditKey: KEY }),
    text,
  );
});

test("keyed envelope shape: exactly v/summary/mac, v 1, 64 lowercase hex mac", () => {
  const doc = keyedDoc();
  assert.deepEqual(Object.keys(doc).sort(), ["mac", "summary", "v"]);
  assert.equal(doc.v, 1);
  assert.match(doc.mac, /^[0-9a-f]{64}$/);
  assert.deepEqual(doc.summary, JSON.parse(GOLDEN_JSON));
});

test("keyed render is deterministic", () => {
  assert.equal(keyedText(), keyedText());
});

test("string and Buffer keys holding the same bytes produce the same MAC", () => {
  const fromString = renderSettlementReportsSummaryJson(goldenSummary(), {
    auditKey: KEY,
  });
  const fromBuffer = renderSettlementReportsSummaryJson(goldenSummary(), {
    auditKey: Buffer.from(KEY, "utf8"),
  });
  assert.equal(fromString, fromBuffer);
  assert.deepEqual(
    parseSettlementReportsSummaryJson(fromBuffer, {
      auditKey: Buffer.from(KEY, "utf8"),
    }),
    goldenSummary(),
  );
});

test("the key is never written into the rendered text", () => {
  assert.equal(keyedText().includes(KEY), false);
});

test("wrong key rejects with mac mismatch", () => {
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(keyedText(), {
        auditKey: "a-different-key",
      }),
    /cannot parse settlement reports summary JSON: mac mismatch/,
  );
});

test("keyed document parsed without a key is rejected", () => {
  assert.throws(
    () => parseSettlementReportsSummaryJson(keyedText()),
    /cannot parse settlement reports summary JSON: /,
  );
});

test("plain document parsed with a key is rejected (no silent downgrade)", () => {
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(GOLDEN_JSON, { auditKey: KEY }),
    /cannot parse settlement reports summary JSON: keyed summary envelope is missing field "v"/,
  );
});

test("tampered summary rejects with mac mismatch", () => {
  const doc = keyedDoc();
  doc.summary = { ...doc.summary, totalDeposit: 31891 };
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(JSON.stringify(doc), {
        auditKey: KEY,
      }),
    /cannot parse settlement reports summary JSON: mac mismatch/,
  );
});

test("tampered mac rejects with mac mismatch", () => {
  const doc = keyedDoc();
  const flipped = doc.mac[0] === "a" ? "b" : "a";
  doc.mac = flipped + doc.mac.slice(1);
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(JSON.stringify(doc), {
        auditKey: KEY,
      }),
    /cannot parse settlement reports summary JSON: mac mismatch/,
  );
});

test("version gate: v 2 and v \"1\" are both rejected", () => {
  const doc = keyedDoc();
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(
        JSON.stringify({ ...doc, v: 2 }),
        { auditKey: KEY },
      ),
    /cannot parse settlement reports summary JSON: unsupported keyed summary version 2/,
  );
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(
        JSON.stringify({ ...doc, v: "1" }),
        { auditKey: KEY },
      ),
    /cannot parse settlement reports summary JSON: unsupported keyed summary version "1"/,
  );
});

test("unknown envelope field is rejected, including a smuggled key", () => {
  const doc = keyedDoc();
  assert.throws(
    () =>
      parseSettlementReportsSummaryJson(
        JSON.stringify({ ...doc, auditKey: KEY }),
        { auditKey: KEY },
      ),
    /cannot parse settlement reports summary JSON: keyed summary envelope has unknown field "auditKey"/,
  );
});

test("empty or mistyped key is a configuration error on both sides", () => {
  assert.throws(
    () =>
      renderSettlementReportsSummaryJson(goldenSummary(), { auditKey: "" }),
    /cannot render settlement reports summary as JSON: auditKey must not be empty/,
  );
  assert.throws(
    () =>
      renderSettlementReportsSummaryJson(goldenSummary(), {
        auditKey: 123 as unknown as string,
      }),
    /cannot render settlement reports summary as JSON: auditKey must be a non-empty string or Buffer, got number/,
  );
  assert.throws(
    () =>
      renderSettlementReportsSummaryJson(goldenSummary(), {
        auditKey: null as unknown as string,
      }),
    /cannot render settlement reports summary as JSON: auditKey must be a non-empty string or Buffer, got object/,
  );
  assert.throws(
    () => parseSettlementReportsSummaryJson(keyedText(), { auditKey: "" }),
    /cannot parse settlement reports summary JSON: auditKey must not be empty/,
  );
});

test("unkeyed form is unchanged: plain render equals the golden bytes", () => {
  assert.equal(renderSettlementReportsSummaryJson(goldenSummary()), GOLDEN_JSON);
  assert.deepEqual(
    parseSettlementReportsSummaryJson(GOLDEN_JSON),
    goldenSummary(),
  );
});

test("non-finite figure (1e999) reports as mac mismatch, not a canonicalization leak", () => {
  const text = keyedText().replace('"totalDeposit":31890', '"totalDeposit":1e999');
  assert.ok(text.includes("1e999"));
  assert.throws(
    () => parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
    /cannot parse settlement reports summary JSON: mac mismatch/,
  );
});

test("correctly-signed but malformed summary reports a shape error, never a silent accept", () => {
  const doc = keyedDoc();
  const mutated = {
    ...doc.summary,
    outcomes: {
      ...(doc.summary.outcomes as Record<string, unknown>),
      released: 2,
    },
  };
  const mac = createHmac("sha256", KEY)
    .update(canonicalJson(mutated), "utf8")
    .digest("hex");
  const text = JSON.stringify({ v: 1, summary: mutated, mac });
  assert.throws(
    () => parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /cannot parse settlement reports summary JSON: /);
      assert.doesNotMatch(err.message, /mac mismatch/);
      return true;
    },
  );
});

test("key order does not matter: reordered envelope and summary still verify", () => {
  const doc = keyedDoc();
  const shuffledSummary: Record<string, unknown> = {};
  for (const k of Object.keys(doc.summary).reverse()) {
    shuffledSummary[k] = doc.summary[k];
  }
  const text = JSON.stringify({
    mac: doc.mac,
    summary: shuffledSummary,
    v: doc.v,
  });
  assert.deepEqual(
    parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
    goldenSummary(),
  );
});
