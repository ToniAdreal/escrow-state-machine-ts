import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  Escrow,
  buildSettlementReports,
  calculateDeposit,
  parseSettlementReportsSummaryCsv,
  renderSettlementReportsSummaryCsv,
  summarizeSettlementReports,
  type SettlementReportInputs,
  type SettlementReportsSummary,
} from "../src/index.js";

/**
 * The plain summary CSV is structural validation plus arithmetic
 * self-consistency only — a hand-edited table whose rows still add
 * up parses, so a reconciliation file's batch totals can be silently
 * restated. The keyed form closes that gap for the bookkeeping hop:
 * the plain rows plus a `#mac:v1:<hex>` trailer line, an HMAC-SHA256
 * over the domain-separated plain text, mirroring the keyed
 * single-report CSV (backlog #1677) and the keyed summary JSON. The
 * keyed `renderSettlementReportsSummaryCsv` /
 * `parseSettlementReportsSummaryCsv` overloads take `{ auditKey }`,
 * the same shape the keyed audit hash chain takes.
 */

const KEY = "audit-key-1680-do-not-print";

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

/**
 * The golden batch, same fixture as the summary CSV/JSON tests: one
 * released USD, one refunded EUR, one partial USD slice of 4252
 * (6378 still locked), and one still-open escrow that fails to
 * report (the error entry). Totals: 4 entries, 3 reports, 1 error,
 * deposit/inflow/outflow 31890, remaining 6378, balanced.
 */
function goldenSummary(): SettlementReportsSummary {
  const released = new Escrow("g-rel");
  released.dispatch("FUND");
  released.dispatch("SUBMIT_MILESTONE");
  released.dispatch("VERIFY_PASS");
  released.dispatch("RELEASE");
  const refunded = new Escrow("g-ref");
  refunded.dispatch("FUND");
  refunded.dispatch("SUBMIT_MILESTONE");
  refunded.dispatch("VERIFY_FAIL");
  refunded.dispatch("ARBITRATE_REFUND");
  const partial = new Escrow("g-par");
  partial.dispatch("FUND", undefined, 10630);
  const open = new Escrow("g-open");
  open.dispatch("FUND");
  return summarizeSettlementReports(
    buildSettlementReports([
      inputsFor(released, "USD"),
      inputsFor(refunded, "EUR"),
      {
        escrowId: partial.id,
        history: partial.history,
        finalState: partial.state,
        deposit: goldenDeposit(),
        partialRelease: { released: 4252, proFeeBps: 500 },
        currency: "USD",
      },
      inputsFor(open),
    ]),
  );
}

function keyedText(summary?: SettlementReportsSummary): string {
  return renderSettlementReportsSummaryCsv(summary ?? goldenSummary(), {
    auditKey: KEY,
  });
}

/** Sign plain summary CSV text by hand, independently of the library. */
function signByHand(
  plain: string,
  key: string = KEY,
  tag = "settlement-reports-summary-csv:v1",
): string {
  const mac = createHmac("sha256", key)
    .update(`${tag}\n${plain}`, "utf8")
    .digest("hex");
  return `${plain}\n#mac:v1:${mac}`;
}

test("keyed round-trip returns the whole summary", () => {
  const summary = goldenSummary();
  const parsed = parseSettlementReportsSummaryCsv(keyedText(summary), {
    auditKey: KEY,
  });
  assert.deepEqual(
    parsed,
    parseSettlementReportsSummaryCsv(
      renderSettlementReportsSummaryCsv(summary),
    ),
  );
  assert.equal(parsed.total, 4);
  assert.equal(parsed.reports, 3);
  assert.equal(parsed.errors, 1);
  assert.equal(parsed.totalRemaining, 6378);
  assert.deepEqual(Object.keys(parsed.byCurrency).sort(), ["EUR", "USD"]);
  assert.equal(parsed.balanced, true);
});

test("keyed text is the plain rows plus exactly one MAC trailer line", () => {
  const summary = goldenSummary();
  const plain = renderSettlementReportsSummaryCsv(summary);
  const keyed = keyedText(summary);
  assert.equal(keyed.split("\n").length, plain.split("\n").length + 1);
  assert.ok(keyed.startsWith(`${plain}\n#mac:v1:`));
  assert.match(keyed.split("\n").at(-1) ?? "", /^#mac:v1:[0-9a-f]{64}$/);
});

test("trailer MAC matches an independent HMAC over the domain-separated plain text", () => {
  const summary = goldenSummary();
  assert.equal(
    keyedText(summary),
    signByHand(renderSettlementReportsSummaryCsv(summary)),
  );
});

test("a trailer minted under the single-report CSV tag does not verify", () => {
  const plain = renderSettlementReportsSummaryCsv(goldenSummary());
  const crossSigned = signByHand(plain, KEY, "settlement-report-csv:v1");
  assert.throws(
    () => parseSettlementReportsSummaryCsv(crossSigned, { auditKey: KEY }),
    /cannot parse settlement reports summary CSV: mac mismatch/,
  );
});

test("keyed re-render of the parsed value is byte-identical", () => {
  const text = keyedText();
  const parsed = parseSettlementReportsSummaryCsv(text, { auditKey: KEY });
  assert.equal(
    renderSettlementReportsSummaryCsv(parsed, { auditKey: KEY }),
    text,
  );
});

test("keyed render is deterministic across calls", () => {
  const summary = goldenSummary();
  assert.equal(keyedText(summary), keyedText(summary));
});

test("string key and Buffer key are interchangeable", () => {
  const summary = goldenSummary();
  const fromBuffer = renderSettlementReportsSummaryCsv(summary, {
    auditKey: Buffer.from(KEY, "utf8"),
  });
  assert.equal(fromBuffer, keyedText(summary));
  assert.deepEqual(
    parseSettlementReportsSummaryCsv(fromBuffer, { auditKey: KEY }),
    parseSettlementReportsSummaryCsv(keyedText(summary), {
      auditKey: Buffer.from(KEY, "utf8"),
    }),
  );
});

test("a tampered total fails the MAC check", () => {
  const tampered = keyedText().replace("6378.00", "6379.00");
  assert.throws(
    () => parseSettlementReportsSummaryCsv(tampered, { auditKey: KEY }),
    /cannot parse settlement reports summary CSV: mac mismatch/,
  );
});

test("a tampered MAC fails the MAC check", () => {
  const flipped = keyedText().replace(
    /#mac:v1:([0-9a-f])/,
    (_m, c: string) => (c === "0" ? "#mac:v1:1" : "#mac:v1:0"),
  );
  assert.throws(
    () => parseSettlementReportsSummaryCsv(flipped, { auditKey: KEY }),
    /mac mismatch/,
  );
});

test("the wrong key fails the MAC check", () => {
  assert.throws(
    () =>
      parseSettlementReportsSummaryCsv(keyedText(), {
        auditKey: "wrong-key",
      }),
    /mac mismatch/,
  );
});

test("a plain document parsed with a key fails the trailer check", () => {
  const plain = renderSettlementReportsSummaryCsv(goldenSummary());
  assert.throws(
    () => parseSettlementReportsSummaryCsv(plain, { auditKey: KEY }),
    /keyed CSV must end with a #mac:v1:<hex> trailer line/,
  );
});

test("a keyed document parsed without a key fails closed", () => {
  assert.throws(
    () => parseSettlementReportsSummaryCsv(keyedText()),
    /cannot parse settlement reports summary CSV: record \d+ must have 12 columns, got 1/,
  );
});

test("a correctly-signed but arithmetically wrong table still fails arithmetic", () => {
  const plain = renderSettlementReportsSummaryCsv(goldenSummary()).replace(
    "6378.00",
    "6379.00",
  );
  assert.throws(
    () => parseSettlementReportsSummaryCsv(signByHand(plain), { auditKey: KEY }),
    (err: unknown) =>
      err instanceof Error &&
      err.message.startsWith("cannot parse settlement reports summary CSV:") &&
      !err.message.includes("mac mismatch"),
  );
});

test("a correctly-signed but structurally wrong table still fails structure", () => {
  const plain = renderSettlementReportsSummaryCsv(goldenSummary()).replace(
    "section,key,count",
    "section,key,tally",
  );
  assert.throws(
    () => parseSettlementReportsSummaryCsv(signByHand(plain), { auditKey: KEY }),
    /header must be exactly/,
  );
});

test("an unsupported trailer version is named", () => {
  const text = keyedText().replace("#mac:v1:", "#mac:v2:");
  assert.throws(
    () => parseSettlementReportsSummaryCsv(text, { auditKey: KEY }),
    /unsupported mac trailer version "v2"/,
  );
});

test("a malformed trailer fails the trailer check", () => {
  const plain = renderSettlementReportsSummaryCsv(goldenSummary());
  assert.throws(
    () =>
      parseSettlementReportsSummaryCsv(`${plain}\n#mac:v1:abc123`, {
        auditKey: KEY,
      }),
    /keyed CSV must end with a #mac:v1:<hex> trailer line/,
  );
});

test("an empty key is a configuration error on both sides", () => {
  const summary = goldenSummary();
  assert.throws(
    () => renderSettlementReportsSummaryCsv(summary, { auditKey: "" }),
    /cannot render settlement reports summary as CSV: auditKey must not be empty/,
  );
  assert.throws(
    () =>
      renderSettlementReportsSummaryCsv(summary, {
        auditKey: Buffer.alloc(0),
      }),
    /auditKey must not be empty/,
  );
  assert.throws(
    () => parseSettlementReportsSummaryCsv(keyedText(), { auditKey: "" }),
    /cannot parse settlement reports summary CSV: auditKey must not be empty/,
  );
});

test("a mistyped key is a configuration error on both sides", () => {
  const summary = goldenSummary();
  assert.throws(
    () =>
      renderSettlementReportsSummaryCsv(summary, {
        auditKey: 42 as unknown as string,
      }),
    /auditKey must be a non-empty string or Buffer, got number/,
  );
  assert.throws(
    () =>
      parseSettlementReportsSummaryCsv(keyedText(), {
        auditKey: 42 as unknown as string,
      }),
    /auditKey must be a non-empty string or Buffer, got number/,
  );
});

test("the key never appears in the rendered text", () => {
  assert.ok(!keyedText().includes(KEY));
});

test("transport noise (BOM, CRLF, trailing blank lines) still verifies", () => {
  const noisy = `\uFEFF${keyedText().replaceAll("\n", "\r\n")}\r\n\r\n`;
  assert.deepEqual(
    parseSettlementReportsSummaryCsv(noisy, { auditKey: KEY }),
    parseSettlementReportsSummaryCsv(keyedText(), { auditKey: KEY }),
  );
});

test("an empty summary round-trips keyed", () => {
  const empty = summarizeSettlementReports([]);
  const text = renderSettlementReportsSummaryCsv(empty, { auditKey: KEY });
  assert.deepEqual(
    parseSettlementReportsSummaryCsv(text, { auditKey: KEY }),
    parseSettlementReportsSummaryCsv(
      renderSettlementReportsSummaryCsv(empty),
    ),
  );
});

test("unkeyed behavior is unchanged", () => {
  const summary = goldenSummary();
  const plain = renderSettlementReportsSummaryCsv(summary);
  assert.ok(!plain.includes("#mac:"));
  assert.deepEqual(
    parseSettlementReportsSummaryCsv(plain, {}),
    parseSettlementReportsSummaryCsv(plain),
  );
  assert.equal(
    renderSettlementReportsSummaryCsv(summary, {}),
    plain,
  );
});

test("non-string input is refused in keyed mode", () => {
  assert.throws(
    () =>
      parseSettlementReportsSummaryCsv(42 as unknown as string, {
        auditKey: KEY,
      }),
    /cannot parse settlement reports summary CSV: input must be a CSV string/,
  );
});
