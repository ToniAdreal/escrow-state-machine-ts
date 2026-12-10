/**
 * `settlementReportsFromNdjson` — envelope `escrowId` / report
 * `escrowId` cross-check (backlog #1652).
 *
 * The import used to validate each side on its own: a line whose
 * envelope said ESC-A and whose report said ESC-B imported
 * without complaint, and a caller filing by the envelope `escrowId`
 * would silently attribute ESC-B's figures to ESC-A. The import
 * now rejects such a line at the boundary (the dataquest mirror
 * landed as backlog #1651).
 *
 * Rules under test:
 *  - a mismatched line throws naming its 1-based physical line
 *    number and both ids (`envelope escrowId "A" does not match
 *    report escrowId "B"`)
 *  - the mismatch is caught even when the report's figures are
 *    otherwise consistent — the ledger-arithmetic recomputation
 *    alone would have passed it
 *  - a matching envelope/report pair imports, and a library-built
 *    batch (envelope and report ids equal by construction) still
 *    round-trips byte-identically
 *  - a failure entry (`{ escrowId, error }`, no report) is
 *    unaffected — there is nothing to cross-check
 *  - blank lines and CRLF keep the physical line number in the
 *    rejection
 *  - the envelope check still runs first: a non-string or empty
 *    envelope `escrowId` reports the envelope error, not the
 *    cross-check; a shape-invalid report reports the shape error
 *    before the cross-check is reached
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementReports,
  calculateDeposit,
  settlementReportsFromNdjson,
  settlementReportsToNdjson,
  type SettlementReportInputs,
  type SettlementReportResult,
} from "../src/index.js";

function deposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

/** FUND → SUBMIT_MILESTONE → VERIFY_PASS → RELEASE. */
function released(id: string) {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE");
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

/** One NDJSON line whose envelope names `envelopeId` and whose report is the released report of `reportId`. */
function mismatchedLine(envelopeId: string, reportId: string): string {
  return JSON.stringify({
    escrowId: envelopeId,
    report: buildSettlementReport(inputsFor(released(reportId))),
  });
}

/** One NDJSON line whose envelope and report agree on `id`. */
function matchedLine(id: string): string {
  return JSON.stringify({
    escrowId: id,
    report: buildSettlementReport(inputsFor(released(id))),
  });
}

test("mismatch rejected: line number and both ids named", () => {
  const text = [matchedLine("exact"), mismatchedLine("other", "exact")].join(
    "\n",
  );
  assert.throws(
    () => settlementReportsFromNdjson(text + "\n"),
    /invalid ndjson: line 2: envelope escrowId "other" does not match report escrowId "exact"/,
  );
});

test("mismatch on the first line reports line 1", () => {
  assert.throws(
    () => settlementReportsFromNdjson(mismatchedLine("A", "B") + "\n"),
    /invalid ndjson: line 1: envelope escrowId "A" does not match report escrowId "B"/,
  );
});

test("mismatch caught even when the figures add up", () => {
  // The released report is balanced (inflow == outflow == the
  // golden 10630 deposit): shape and arithmetic both pass, so only
  // the cross-check can reject this line.
  const report = buildSettlementReport(inputsFor(released("exact")));
  assert.equal(report.balanced, true);
  assert.equal(report.totalInflow, 10630);
  assert.equal(report.totalOutflow, 10630);
  assert.throws(
    () =>
      settlementReportsFromNdjson(
        JSON.stringify({ escrowId: "renamed", report }) + "\n",
      ),
    /envelope escrowId "renamed" does not match report escrowId "exact"/,
  );
});

test("matching envelope and report import", () => {
  // Build the report once: a second build of the same escrow would
  // re-stamp the audit window, so the expected value must be the
  // same object the line was serialized from.
  const report = buildSettlementReport(inputsFor(released("exact")));
  const parsed = settlementReportsFromNdjson(
    JSON.stringify({ escrowId: "exact", report }) + "\n",
  );
  assert.deepEqual(parsed, [{ escrowId: "exact", report }]);
});

test("failure entries are unaffected: no report, nothing to cross-check", () => {
  const open = new Escrow("failed");
  open.dispatch("FUND");
  const batch = buildSettlementReports([
    inputsFor(released("exact")),
    inputsFor(open),
  ]);
  assert.equal(batch[1]!.report, undefined);
  const text = settlementReportsToNdjson(batch);
  assert.deepEqual(settlementReportsFromNdjson(text), batch);
});

test("export round-trip unaffected: library-built batch stays byte-identical", () => {
  const batch: SettlementReportResult[] = [
    {
      escrowId: "exact",
      report: buildSettlementReport(inputsFor(released("exact"))),
    },
    {
      escrowId: "other",
      report: buildSettlementReport(inputsFor(released("other"))),
    },
  ];
  const text = settlementReportsToNdjson(batch);
  const reparsed = settlementReportsFromNdjson(text);
  assert.deepEqual(reparsed, batch);
  assert.equal(settlementReportsToNdjson(reparsed), text);
});

test("blank lines: mismatch after two leading blanks reports line 4", () => {
  const lines = ["", "", matchedLine("exact"), mismatchedLine("other", "exact")];
  assert.throws(
    () => settlementReportsFromNdjson(lines.join("\n") + "\n"),
    /invalid ndjson: line 4: envelope escrowId "other" does not match report escrowId "exact"/,
  );
});

test("CRLF input: mismatch reports the physical line", () => {
  const text = [matchedLine("exact"), mismatchedLine("other", "exact")].join(
    "\r\n",
  );
  assert.throws(
    () => settlementReportsFromNdjson(text + "\r\n"),
    /invalid ndjson: line 2: envelope escrowId "other" does not match report escrowId "exact"/,
  );
});

test("envelope check still runs first: non-string envelope escrowId", () => {
  const line = JSON.stringify({
    escrowId: 42,
    report: buildSettlementReport(inputsFor(released("exact"))),
  });
  assert.throws(
    () => settlementReportsFromNdjson(line + "\n"),
    /invalid ndjson: line 1: escrowId must be a non-empty string/,
  );
});

test("shape error wins over the cross-check", () => {
  const report = buildSettlementReport(inputsFor(released("exact")));
  const tampered = { ...report, totalInflow: "10630" };
  const line = JSON.stringify({ escrowId: "other", report: tampered });
  assert.throws(
    () => settlementReportsFromNdjson(line + "\n"),
    /invalid ndjson: line 1: totalInflow must be a finite number/,
  );
  assert.doesNotMatch(
    (() => {
      try {
        settlementReportsFromNdjson(line + "\n");
        return "";
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    })(),
    /does not match report escrowId/,
  );
});
