import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  Escrow,
  buildSettlementReport,
  calculateDeposit,
  parseSettlementReportCsv,
  renderReportCsv,
  type SettlementReport,
} from "../src/index.js";

/**
 * The plain report CSV is structural validation plus arithmetic
 * self-consistency only — a hand-edited CSV whose rows still add up
 * parses, so a finance file's figures can be silently restated. The
 * keyed form closes that gap for the bookkeeping hop: the plain rows
 * plus a `#mac:v1:<hex>` trailer line, an HMAC-SHA256 over the
 * domain-separated plain text, mirroring the keyed single-report
 * JSON (backlog #1646). The keyed `renderReportCsv` /
 * `parseSettlementReportCsv` overloads take `{ auditKey }`, the same
 * shape the keyed audit hash chain takes.
 */

const KEY = "audit-key-1677-do-not-print";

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

function releasedReport(id = "esc-10630"): SettlementReport {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE");
  return buildSettlementReport({
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
  });
}

function keyedText(report?: SettlementReport): string {
  return renderReportCsv(report ?? releasedReport(), { auditKey: KEY });
}

/** Sign plain CSV text by hand, independently of the library. */
function signByHand(plain: string, key: string = KEY): string {
  const mac = createHmac("sha256", key)
    .update(`settlement-report-csv:v1\n${plain}`, "utf8")
    .digest("hex");
  return `${plain}\n#mac:v1:${mac}`;
}

test("keyed round-trip returns the CSV-carried subset", () => {
  const report = releasedReport();
  const parsed = parseSettlementReportCsv(keyedText(report), {
    auditKey: KEY,
  });
  assert.deepEqual(parsed, parseSettlementReportCsv(renderReportCsv(report)));
  assert.equal(parsed.escrowId, "esc-10630");
  assert.equal(parsed.outcome, "released");
  assert.equal(parsed.balanced, true);
});

test("keyed text is the plain rows plus exactly one MAC trailer line", () => {
  const report = releasedReport();
  const plain = renderReportCsv(report);
  const keyed = keyedText(report);
  assert.equal(keyed.split("\n").length, plain.split("\n").length + 1);
  assert.ok(keyed.startsWith(`${plain}\n#mac:v1:`));
  assert.match(keyed.split("\n").at(-1) ?? "", /^#mac:v1:[0-9a-f]{64}$/);
});

test("trailer MAC matches an independent HMAC over the domain-separated plain text", () => {
  const report = releasedReport();
  assert.equal(keyedText(report), signByHand(renderReportCsv(report)));
});

test("keyed re-render of the parsed value is byte-identical", () => {
  const text = keyedText();
  const parsed = parseSettlementReportCsv(text, { auditKey: KEY });
  assert.equal(renderReportCsv(parsed, { auditKey: KEY }), text);
});

test("keyed render is deterministic across calls", () => {
  const report = releasedReport();
  assert.equal(keyedText(report), keyedText(report));
});

test("string key and Buffer key are interchangeable", () => {
  const report = releasedReport();
  const fromBuffer = renderReportCsv(report, {
    auditKey: Buffer.from(KEY, "utf8"),
  });
  assert.equal(fromBuffer, keyedText(report));
  assert.deepEqual(
    parseSettlementReportCsv(fromBuffer, { auditKey: KEY }),
    parseSettlementReportCsv(keyedText(report), {
      auditKey: Buffer.from(KEY, "utf8"),
    }),
  );
});

test("a tampered figure fails the MAC check", () => {
  const tampered = keyedText().replace("10098.50", "10099.50");
  assert.throws(
    () => parseSettlementReportCsv(tampered, { auditKey: KEY }),
    /cannot parse settlement report CSV: mac mismatch/,
  );
});

test("a tampered MAC fails the MAC check", () => {
  const text = keyedText();
  const flipped = text.replace(/#mac:v1:([0-9a-f])/, (_m, c: string) =>
    c === "0" ? "#mac:v1:1" : "#mac:v1:0",
  );
  assert.throws(
    () => parseSettlementReportCsv(flipped, { auditKey: KEY }),
    /mac mismatch/,
  );
});

test("the wrong key fails the MAC check", () => {
  assert.throws(
    () => parseSettlementReportCsv(keyedText(), { auditKey: "wrong-key" }),
    /mac mismatch/,
  );
});

test("keyed text parsed without a key is refused (no silent downgrade)", () => {
  assert.throws(
    () => parseSettlementReportCsv(keyedText()),
    /cannot parse settlement report CSV: expected 6 records/,
  );
});

test("plain text parsed with a key is refused (no silent downgrade)", () => {
  const plain = renderReportCsv(releasedReport());
  assert.throws(
    () => parseSettlementReportCsv(plain, { auditKey: KEY }),
    /keyed CSV must end with a #mac:v1:<hex> trailer line/,
  );
});

test("a correctly-signed but arithmetically wrong CSV still fails arithmetic", () => {
  const plain = renderReportCsv(releasedReport());
  // Break the TOTAL row, then sign the broken text with the real key:
  // the MAC passes, so the arithmetic check must be what refuses it.
  const broken = plain.replace(/TOTAL,([0-9.]+)/, "TOTAL,1.00");
  assert.notEqual(broken, plain);
  assert.throws(
    () => parseSettlementReportCsv(signByHand(broken), { auditKey: KEY }),
    /TOTAL row inflow 1 does not equal the sum over party rows/,
  );
});

test("a correctly-signed but structurally wrong CSV still fails structure", () => {
  const broken = "escrowId,outcome\nesc-1,released";
  assert.throws(
    () => parseSettlementReportCsv(signByHand(broken), { auditKey: KEY }),
    /expected 6 records/,
  );
});

test("an unsupported trailer version is refused by name", () => {
  const plain = renderReportCsv(releasedReport());
  const v2 = signByHand(plain).replace("#mac:v1:", "#mac:v2:");
  assert.throws(
    () => parseSettlementReportCsv(v2, { auditKey: KEY }),
    /unsupported mac trailer version "v2"/,
  );
});

test("a malformed trailer (short MAC) is refused", () => {
  const plain = renderReportCsv(releasedReport());
  assert.throws(
    () =>
      parseSettlementReportCsv(`${plain}\n#mac:v1:abcd`, { auditKey: KEY }),
    /keyed CSV must end with a #mac:v1:<hex> trailer line/,
  );
});

test("empty and mistyped keys are configuration errors on render", () => {
  const report = releasedReport();
  assert.throws(
    () => renderReportCsv(report, { auditKey: "" }),
    /cannot render settlement report as CSV: auditKey must not be empty/,
  );
  assert.throws(
    () => renderReportCsv(report, { auditKey: Buffer.alloc(0) }),
    /auditKey must not be empty/,
  );
  assert.throws(
    () =>
      renderReportCsv(report, {
        auditKey: 42 as unknown as string,
      }),
    /auditKey must be a non-empty string or Buffer, got number/,
  );
});

test("empty and mistyped keys are configuration errors on parse", () => {
  const text = keyedText();
  assert.throws(
    () => parseSettlementReportCsv(text, { auditKey: "" }),
    /cannot parse settlement report CSV: auditKey must not be empty/,
  );
  assert.throws(
    () =>
      parseSettlementReportCsv(text, {
        auditKey: null as unknown as string,
      }),
    /auditKey must be a non-empty string or Buffer, got object/,
  );
});

test("the key never appears in the rendered text", () => {
  assert.equal(keyedText().includes(KEY), false);
});

test("transport noise (BOM, CRLF, trailing blank lines) still verifies", () => {
  const text = keyedText();
  const noisy = `\uFEFF${text.replace(/\n/g, "\r\n")}\r\n\r\n`;
  assert.deepEqual(
    parseSettlementReportCsv(noisy, { auditKey: KEY }),
    parseSettlementReportCsv(text, { auditKey: KEY }),
  );
});

test("unkeyed render and parse are unchanged by the options parameter", () => {
  const report = releasedReport();
  const plain = renderReportCsv(report);
  assert.equal(renderReportCsv(report, {}), plain);
  assert.deepEqual(parseSettlementReportCsv(plain, {}), {
    ...parseSettlementReportCsv(plain),
  });
  assert.equal(plain.includes("#mac:"), false);
});

test("non-string input with a key is refused like the plain parser", () => {
  assert.throws(
    () =>
      parseSettlementReportCsv(42 as unknown as string, { auditKey: KEY }),
    /cannot parse settlement report CSV: input must be a CSV string/,
  );
});
