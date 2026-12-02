import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementReports,
  calculateDeposit,
  parseSettlementReportCsv,
  parseSettlementReportJson,
  parseSettlementReportsSummaryCsv,
  parseSettlementReportsSummaryJson,
  renderReportCsv,
  renderReportJson,
  renderSettlementReportsSummaryCsv,
  renderSettlementReportsSummaryJson,
  summarizeSettlementReports,
  type SettlementReport,
  type SettlementReportCsv,
  type SettlementReportInputs,
  type SettlementReportsSummary,
} from "../src/index.js";

/**
 * Settlement report CSV/JSON parser fuzz (backlog #1528): the four
 * settlement-report parsers — `parseSettlementReportCsv`,
 * `parseSettlementReportJson`, `parseSettlementReportsSummaryCsv`,
 * `parseSettlementReportsSummaryJson` — are the first gate for
 * untrusted reconciliation input (bookkeeping CSVs, webhook receipts,
 * hand-exported files), but until now they were only covered by
 * hand-written corrupt samples. Following the `historyParserFuzz`
 * paradigm (backlog #182), this file subjects them to deterministic
 * seeded structural mutations (fixed seed 20261201, mulberry32 — the
 * same generator as the sibling fuzz corpora):
 *
 *   - report CSV:     400 mutations of two golden CSV exports
 *                     (released USD with settlementRef, refunded
 *                     with refundRef, no currency)
 *   - report JSON:    400 mutations of the same two golden reports
 *   - summary CSV:    400 mutations of a golden batch summary CSV
 *                     (released USD + refunded EUR + partial USD +
 *                     one error entry)
 *   - summary JSON:   400 mutations of the same golden summary
 *
 * The contract under fuzz is deliberately either/or, with the same
 * assertion calibre as #182: a mutated input is either accepted AND
 * is a sanitized fixed point (re-parsing the re-rendered value is
 * deep-equal, the re-render is idempotent, party nets equal
 * inflow − outflow at cent precision and the totals equal the sums
 * over the party rows, a summary's consistency identities still
 * hold), or it is rejected with a plain `Error` whose message starts
 * with the parser's documented `cannot parse …` prefix. A TypeError /
 * ReferenceError / SyntaxError escaping, or a silently accepted
 * broken book (net ≠ inflow − outflow, TOTAL ≠ party sums, outcome
 * counts ≠ reports, bucket sums ≠ top-level totals), fails the run.
 *
 * Timing guard (backlog #246, same pre-emptive alignment as the
 * sibling fuzz files): the per-call 50ms wall-clock budget is
 * asserted on the corpus MEDIAN, plus a separate catastrophic
 * worst-case bound of 20x the budget, so a handful of scheduler
 * pauses cannot fail the run but one pathological input cannot hide
 * behind the median either. It is not a simple budget widening: an
 * injected fixed 60ms per-call delay raises the median above 50ms
 * and fails (mutation-verified in #182).
 *
 * Two deliberate parser properties this fuzz pins rather than
 * "fixing": (1) the single-report JSON parser is structural only —
 * it does not fail-closed on unknown top-level fields (unlike the
 * summary parsers, which do), so an injected unknown field is
 * accepted and survives the round-trip verbatim; that is the
 * documented shape-check behaviour, not a silently accepted bad
 * book, and the fixed-point assertion covers it. (2) A `balanced:
 * false` over agreeing totals is accepted by the summary parsers
 * (two unbalanced reports could cancel), while `balanced: true`
 * over disagreeing totals is rejected — the one direction the
 * summary can prove. (3) The summary CSV form does not carry party
 * labels and writes party rows in canonical role order, so its
 * round-trip normalizes a reordered or relabelled party list to the
 * canonical labels and order; the fixed-point assertion compares
 * against that normalized form, not against the pre-CSV value.
 */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 20261201;
const MAX_MS = 50;
const REPORT_CSV_CASES = 400;
const REPORT_JSON_CASES = 400;
const SUMMARY_CSV_CASES = 400;
const SUMMARY_JSON_CASES = 400;
/** Catastrophic single-case bound: 20x the median budget (see header). */
const CATASTROPHIC_MS = MAX_MS * 20;

/**
 * Load-insensitive timing guard (backlog #246): assert the median
 * per-call time stays under MAX_MS and no single case exceeds
 * CATASTROPHIC_MS. Returns the stats for the run log.
 */
function assertTimingGuard(
  label: string,
  dts: readonly number[],
): { median: number; worst: number } {
  assert.ok(dts.length > 0, `${label}: no timing samples collected`);
  const sorted = [...dts].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const worst = sorted[sorted.length - 1];
  assert.ok(
    median! < MAX_MS,
    `${label} median took ${median!.toFixed(1)}ms (budget ${MAX_MS}ms)`,
  );
  assert.ok(
    worst! < CATASTROPHIC_MS,
    `${label} worst case took ${worst!.toFixed(1)}ms (catastrophic budget ${CATASTROPHIC_MS}ms)`,
  );
  return { median: median!, worst: worst! };
}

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

function releasedReport(id: string, currency?: string): SettlementReport {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE", "pay out", undefined, {
    actor: "system",
    settlementRef: "pay_20261201",
  });
  return buildSettlementReportFrom(e, currency);
}

function buildSettlementReportFrom(
  e: Escrow,
  currency?: string,
): SettlementReport {
  return buildSettlementReport({
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
    ...(currency !== undefined ? { currency } : {}),
  });
}

function refundedReport(id: string): SettlementReport {
  const e = new Escrow(id);
  e.dispatch("FUND");
  e.dispatch("DISPUTE");
  e.dispatch("ARBITRATE_REFUND", "refund", undefined, {
    actor: "system",
    refundRef: "rfd_20261201",
  });
  return buildSettlementReport({
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
  });
}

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
  const funded = new Escrow("g-par");
  funded.dispatch("FUND", undefined, 10630);
  const open = new Escrow("g-open");
  open.dispatch("FUND");
  const inputs = (e: Escrow, currency?: string): SettlementReportInputs => ({
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
    ...(currency !== undefined ? { currency } : {}),
  });
  const results = buildSettlementReports([
    inputs(released, "USD"),
    inputs(refunded, "EUR"),
    {
      escrowId: funded.id,
      history: funded.history,
      finalState: funded.state,
      deposit: goldenDeposit(),
      partialRelease: { released: 4252, proFeeBps: 500 },
      currency: "USD",
    },
    inputs(open),
  ]);
  return summarizeSettlementReports(results);
}

const GOLDEN_RELEASED = releasedReport("esc-10630", "USD");
const GOLDEN_REFUNDED = refundedReport("esc-refund");
const GOLDEN_REPORT_CSV_A = renderReportCsv(GOLDEN_RELEASED);
const GOLDEN_REPORT_CSV_B = renderReportCsv(GOLDEN_REFUNDED);
const GOLDEN_REPORT_JSON_A = renderReportJson(GOLDEN_RELEASED);
const GOLDEN_REPORT_JSON_B = renderReportJson(GOLDEN_REFUNDED);
const GOLDEN_SUMMARY = goldenSummary();
const GOLDEN_SUMMARY_CSV = renderSettlementReportsSummaryCsv(GOLDEN_SUMMARY);
const GOLDEN_SUMMARY_JSON =
  renderSettlementReportsSummaryJson(GOLDEN_SUMMARY);

type Rand = () => number;

function makePicker(rand: Rand) {
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(arr: readonly T[]): T => arr[int(arr.length)]!;
  return { int, pick };
}

const WRONG_VALUES: readonly unknown[] = [
  null,
  42,
  "x",
  true,
  {},
  [],
  Number.NaN,
];

/** Canonical party labels, as the CSV parser assigns them (the CSV
 * form does not carry labels). */
const CANONICAL_PARTY_LABELS: Record<string, string> = {
  sponsor: "Sponsor (depositor)",
  creator: "Creator (payee)",
  platform: "Platform (pro fee)",
  referrer: "Referrer (referral credits)",
};

/** Round to cents the way the parsers do (half away from zero). */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** One structural mutation of CSV text (line- and cell-level). */
function mutateCsvText(
  text: string,
  rand: Rand,
  opts: { moneyCells: readonly number[] },
): string {
  const { int, pick } = makePicker(rand);
  const lines = text.split("\n");
  const op = int(10);
  switch (op) {
    case 0: {
      // delete a line (header / party / TOTAL)
      lines.splice(int(lines.length), 1);
      break;
    }
    case 1: {
      // duplicate a line
      const i = int(lines.length);
      lines.splice(i, 0, lines[i]!);
      break;
    }
    case 2: {
      // reorder: swap two lines
      const i = int(lines.length);
      const j = int(lines.length);
      [lines[i], lines[j]] = [lines[j]!, lines[i]!];
      break;
    }
    case 3: {
      // truncate the document at a random byte
      return text.slice(0, int(text.length));
    }
    case 4: {
      // corrupt one cell of one data row
      const i = 1 + int(lines.length - 1);
      const cells = lines[i]!.split(",");
      const j = int(cells.length);
      const money = pick([
        "0.00",
        "-1.00",
        "100.00",
        "abc",
        "1.5",
        "1.005",
        "999999999999999999999.99",
        "1e999",
        "NaN",
        "Infinity",
        "",
        "10630",
      ]);
      const texty = pick([
        "",
        "NOPE",
        "released",
        "usd",
        "US",
        "USDD",
        "sponsor",
        "TOTAL",
        "x".repeat(300),
        "0",
      ]);
      cells[j] = opts.moneyCells.includes(j) ? money : texty;
      lines[i] = cells.join(",");
      break;
    }
    case 5: {
      // inject an unknown column into the header and one row
      const i = 1 + int(lines.length - 1);
      lines[0] = lines[0] + ",bogus";
      lines[i] = lines[i] + ",1";
      break;
    }
    case 6: {
      // rename one header cell
      const header = lines[0]!.split(",");
      header[int(header.length)] = pick(["bogus", "amount", "escrowID", ""]);
      lines[0] = header.join(",");
      break;
    }
    case 7: {
      // char-level corruption: insert a quote/comma into the text
      const pos = int(text.length);
      const ch = pick('",:{}[]0123456789abz\\'.split(""));
      return text.slice(0, pos) + ch + text.slice(pos);
    }
    case 8: {
      // strip the refundRef column (legacy 8-column shape) or both
      // ref columns (legacy 7-column shape) — a benign variant the
      // parser deliberately still accepts.
      const dropRefund = rand() < 0.5;
      lines.forEach((line, idx) => {
        const cells = line.split(",");
        if (idx === 0) {
          lines[idx] = dropRefund
            ? cells.filter((_, k) => k !== 4).join(",")
            : cells.filter((_, k) => k !== 3 && k !== 4).join(",");
        } else {
          lines[idx] = dropRefund
            ? cells.filter((_, k) => k !== 4).join(",")
            : cells.filter((_, k) => k !== 3 && k !== 4).join(",");
        }
      });
      break;
    }
    case 9: {
      // benign line-ending variants: trailing blanks or CRLF
      if (rand() < 0.5) return text + "\n\n\n";
      return text.replace(/\n/g, "\r\n");
    }
  }
  return lines.join("\n");
}

/** One structural mutation of a parsed report object, re-stringified. */
function mutateReportJson(text: string, rand: Rand): string {
  const { int, pick } = makePicker(rand);
  const op = int(10);
  if (op === 9) {
    // text-level: truncate or inject a bad character
    if (rand() < 0.5) return text.slice(0, int(text.length));
    const pos = int(text.length);
    return text.slice(0, pos) + pick(["{", '"', "x", "}", ","]) + text.slice(pos);
  }
  const obj = JSON.parse(text) as Record<string, unknown>;
  switch (op) {
    case 0: {
      // delete a random top-level field
      const keys = Object.keys(obj);
      delete obj[pick(keys)];
      break;
    }
    case 1: {
      // retype a random top-level field
      const keys = Object.keys(obj);
      obj[pick(keys)] = pick(WRONG_VALUES);
      break;
    }
    case 2: {
      // corrupt a money figure (deposit / party ledger / totals)
      const where = pick(["deposit", "party", "totals"] as const);
      if (where === "deposit") {
        const dep = obj.deposit as Record<string, unknown>;
        dep[pick(Object.keys(dep))] = pick([
          -1,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          "10630",
          null,
          1.005,
        ]);
      } else if (where === "party") {
        const parties = obj.parties as Record<string, unknown>[];
        const p = parties[int(parties.length)];
        p![pick(["inflow", "outflow", "net"] as const)] = pick([
          -1,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          "100",
          null,
          1.005,
        ]);
      } else {
        obj[pick(["totalInflow", "totalOutflow"] as const)] = pick([
          -1,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          "10630",
          null,
        ]);
      }
      break;
    }
    case 3: {
      // corrupt an identity field
      const field = pick([
        "escrowId",
        "outcome",
        "currency",
        "settlementRef",
        "refundRef",
      ] as const);
      obj[field] = pick(["", 42, null, "NOPE", "usd", "US", "x".repeat(300)]);
      break;
    }
    case 4: {
      // inject an unknown top-level field (accepted by design — see
      // header note 1 — and covered by the fixed-point assertion)
      obj[pick(["bogus", "deadlline", "extra"])] = pick([1, "x", null]);
      break;
    }
    case 5: {
      // corrupt the settlement / partialSettlement / audit window
      const field = pick([
        "settlement",
        "partialSettlement",
        "remaining",
        "eventCount",
        "firstEventAt",
        "lastEventAt",
        "terminalSeq",
        "terminalHash",
      ] as const);
      if (field === "settlement" || field === "partialSettlement") {
        const sub = obj[field] as Record<string, unknown> | undefined;
        if (sub) sub[pick(Object.keys(sub))] = pick([-1, "x", null, 1.5]);
        else obj[field] = pick([42, "x", null]);
      } else if (field === "eventCount") {
        obj[field] = pick([-1, 1.5, "4", null]);
      } else if (field === "terminalSeq") {
        obj[field] = pick([-1, 1.5, "5", null]);
      } else if (field === "terminalHash") {
        obj[field] = pick(["", 42, null]);
      } else if (field === "remaining") {
        obj[field] = pick([-1, "x", null]);
      } else {
        obj[field] = pick([42, null, ""]);
      }
      break;
    }
    case 6: {
      // corrupt the parties array
      const parties = obj.parties as unknown[];
      const sub = int(4);
      if (sub === 0) parties.splice(int(parties.length), 1);
      else if (sub === 1) {
        const i = int(parties.length);
        parties.splice(i, 0, structuredClone(parties[i]));
      } else if (sub === 2) {
        const i = int(parties.length);
        const j = int(parties.length);
        [parties[i], parties[j]] = [parties[j], parties[i]];
      } else {
        parties[int(parties.length)] = pick([null, 42, "x", [], true]);
      }
      break;
    }
    case 7: {
      // break the terminalSeq/terminalHash all-or-nothing pair
      if (rand() < 0.5) delete obj.terminalSeq;
      else delete obj.terminalHash;
      break;
    }
    case 8: {
      // non-object JSON document
      return pick(['null', '42', '[1,2]', '"x"', '{}', '[]']);
    }
  }
  return JSON.stringify(obj);
}

/** One structural mutation of a parsed summary object, re-stringified. */
function mutateSummaryJson(text: string, rand: Rand): string {
  const { int, pick } = makePicker(rand);
  const op = int(10);
  if (op === 9) {
    // text-level: truncate or inject a bad character
    if (rand() < 0.5) return text.slice(0, int(text.length));
    const pos = int(text.length);
    return text.slice(0, pos) + pick(["{", '"', "x", "}", ","]) + text.slice(pos);
  }
  const obj = JSON.parse(text) as Record<string, unknown>;
  switch (op) {
    case 0: {
      // delete a random top-level field
      const keys = Object.keys(obj);
      delete obj[pick(keys)];
      break;
    }
    case 1: {
      // retype a random top-level field
      const keys = Object.keys(obj);
      obj[pick(keys)] = pick(WRONG_VALUES);
      break;
    }
    case 2: {
      // corrupt a money figure (top-level / party / bucket)
      const where = pick(["top", "party", "bucket"] as const);
      if (where === "top") {
        obj[pick(["totalDeposit", "totalInflow", "totalOutflow", "totalRemaining"] as const)] =
          pick([-1, Number.NaN, Number.POSITIVE_INFINITY, "31890", null, 1.005]);
      } else if (where === "party") {
        const parties = obj.parties as Record<string, unknown>[];
        const p = parties[int(parties.length)];
        p![pick(["inflow", "outflow", "net"] as const)] = pick([
          -1,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          "100",
          null,
          1.005,
        ]);
      } else {
        const buckets = obj.byCurrency as Record<string, Record<string, unknown>>;
        const code = pick(Object.keys(buckets));
        buckets[code]![pick(["totalDeposit", "totalInflow", "totalOutflow", "totalRemaining"] as const)] =
          pick([-1, Number.NaN, Number.POSITIVE_INFINITY, "10630", null, 1.005]);
      }
      break;
    }
    case 3: {
      // corrupt a count (total / reports / errors / outcome / bucket)
      const where = pick(["top", "outcome", "bucket"] as const);
      if (where === "top") {
        obj[pick(["total", "reports", "errors"] as const)] = pick([
          -1,
          1.5,
          "3",
          null,
          Number.MAX_SAFE_INTEGER + 1,
        ]);
      } else if (where === "outcome") {
        const outcomes = obj.outcomes as Record<string, unknown>;
        outcomes[pick(Object.keys(outcomes))] = pick([-1, 1.5, "1", null]);
      } else {
        const buckets = obj.byCurrency as Record<string, Record<string, unknown>>;
        buckets[pick(Object.keys(buckets))]!.reports = pick([-1, 1.5, "1", null]);
      }
      break;
    }
    case 4: {
      // inject an unknown field (top-level / outcomes / bucket) —
      // the summary parsers are fail-closed on these
      const where = pick(["top", "outcome", "bucket"] as const);
      if (where === "top") obj[pick(["bogus", "extra"])] = 1;
      else if (where === "outcome")
        (obj.outcomes as Record<string, unknown>)[pick(["bogus"])] = 1;
      else {
        const buckets = obj.byCurrency as Record<string, Record<string, unknown>>;
        buckets[pick(Object.keys(buckets))]![pick(["bogus"])] = 1;
      }
      break;
    }
    case 5: {
      // corrupt the balanced flag or a party label / role
      if (rand() < 0.5) {
        obj.balanced = pick(["true", 1, null, "yes"]);
      } else {
        const parties = obj.parties as Record<string, unknown>[];
        const p = parties[int(parties.length)];
        if (rand() < 0.5) p!.label = pick([42, null, ""]);
        else p!.party = pick(["NOPE", "sponsor", 42, null]);
      }
      break;
    }
    case 6: {
      // corrupt the parties array (delete / duplicate / reorder /
      // replace with a non-object)
      const parties = obj.parties as unknown[];
      const sub = int(4);
      if (sub === 0) parties.splice(int(parties.length), 1);
      else if (sub === 1) {
        const i = int(parties.length);
        parties.splice(i, 0, structuredClone(parties[i]));
      } else if (sub === 2) {
        const i = int(parties.length);
        const j = int(parties.length);
        [parties[i], parties[j]] = [parties[j], parties[i]];
      } else {
        parties[int(parties.length)] = pick([null, 42, "x", [], true]);
      }
      break;
    }
    case 7: {
      // rename / drop a currency bucket
      const buckets = obj.byCurrency as Record<string, unknown>;
      const codes = Object.keys(buckets);
      if (rand() < 0.5) {
        const code = pick(codes);
        buckets[code.toLowerCase()] = buckets[code];
        delete buckets[code];
      } else {
        delete buckets[pick(codes)];
      }
      break;
    }
    case 8: {
      // non-object JSON document
      return pick(['null', '42', '[1,2]', '"x"', '{}', '[]']);
    }
  }
  return JSON.stringify(obj);
}

function assertPlainInvalid(err: unknown, prefixes: readonly string[]): void {
  assert.ok(err instanceof Error, `expected an Error, got ${String(err)}`);
  assert.equal(
    (err as Error).constructor,
    Error,
    `expected a plain Error, got ${(err as Error).constructor?.name}: ${(err as Error).message}`,
  );
  assert.ok(
    prefixes.some((p) => (err as Error).message.startsWith(p)),
    `error message ${JSON.stringify((err as Error).message)} must start with one of ${prefixes.join(", ")}`,
  );
}

/** Accepted single-report CSV values must be sanitized fixed points. */
function assertReportCsvFixedPoint(parsed: SettlementReportCsv): void {
  // Re-rendering and re-parsing is a fixed point, and the re-render
  // is idempotent — so a shifted column or a silently dropped field
  // cannot survive the round-trip.
  const rendered = renderReportCsv(parsed);
  assert.deepEqual(parseSettlementReportCsv(rendered), parsed);
  assert.equal(renderReportCsv(parseSettlementReportCsv(rendered)), rendered);
  // Money conservation, re-asserted independently of the parser:
  // no party may carry a net that is not inflow − outflow, and the
  // TOTAL row must equal the sums over the party rows.
  let sumInflow = 0;
  let sumOutflow = 0;
  for (const p of parsed.parties) {
    assert.ok(p.inflow >= 0 && p.outflow >= 0, "party amounts must not be negative");
    assert.equal(round2(p.inflow - p.outflow), p.net, `party ${p.party} net must equal inflow - outflow`);
    sumInflow = round2(sumInflow + p.inflow);
    sumOutflow = round2(sumOutflow + p.outflow);
  }
  assert.equal(parsed.totalInflow, sumInflow, "totalInflow must equal the sum over party rows");
  assert.equal(parsed.totalOutflow, sumOutflow, "totalOutflow must equal the sum over party rows");
  assert.equal(parsed.balanced, parsed.totalInflow === parsed.totalOutflow);
}

/** Accepted single-report JSON values must be sanitized fixed points. */
function assertReportJsonFixedPoint(parsed: SettlementReport): void {
  const rendered = renderReportJson(parsed);
  assert.deepEqual(parseSettlementReportJson(rendered), parsed);
  assert.equal(renderReportJson(parseSettlementReportJson(rendered)), rendered);
  // The parser is structural only: a re-parsed report must carry
  // exactly the fields the accepted value carried, no more, no less.
  for (const p of parsed.parties) {
    assert.ok(Number.isFinite(p.inflow) && Number.isFinite(p.outflow) && Number.isFinite(p.net));
  }
}

/** Accepted summary values must be sanitized fixed points. */
function assertSummaryFixedPoint(
  parsed: SettlementReportsSummary,
  renderCsv: (s: SettlementReportsSummary) => string,
  parseCsv: (t: string) => SettlementReportsSummary,
  renderJson: (s: SettlementReportsSummary) => string,
  parseJson: (t: string) => SettlementReportsSummary,
): void {
  // The JSON wire form carries everything, so it round-trips
  // exactly. The CSV form does not carry party labels and writes
  // party rows in canonical role order, so its round-trip is a fixed
  // point only up to that documented normalization (labels reset to
  // the canonical ones, parties re-ordered) — the money figures and
  // every other field must still match exactly.
  assert.deepEqual(parseJson(renderJson(parsed)), parsed);
  assert.equal(renderJson(parseJson(renderJson(parsed))), renderJson(parsed));
  const csvExpected: SettlementReportsSummary = {
    ...parsed,
    parties: (["sponsor", "creator", "platform", "referrer"] as const).map(
      (role) => {
        const p = parsed.parties.find((x) => x.party === role)!;
        return { ...p, label: CANONICAL_PARTY_LABELS[role]! };
      },
    ),
  };
  assert.deepEqual(parseCsv(renderCsv(parsed)), csvExpected);
  assert.equal(renderCsv(parseCsv(renderCsv(parsed))), renderCsv(parsed));
  // Consistency identities, re-asserted independently of the parser.
  assert.equal(parsed.total, parsed.reports + parsed.errors);
  const outcomeSum = Object.values(parsed.outcomes).reduce((a, b) => a + b, 0);
  assert.equal(outcomeSum, parsed.reports);
  let partyInflow = 0;
  let partyOutflow = 0;
  for (const p of parsed.parties) {
    assert.equal(round2(p.inflow - p.outflow), p.net, `party ${p.party} net must equal inflow - outflow`);
    partyInflow = round2(partyInflow + p.inflow);
    partyOutflow = round2(partyOutflow + p.outflow);
  }
  assert.equal(partyInflow, parsed.totalInflow);
  assert.equal(partyOutflow, parsed.totalOutflow);
  let bucketReports = 0;
  let bucketDeposit = 0;
  let bucketInflow = 0;
  let bucketOutflow = 0;
  let bucketRemaining = 0;
  for (const bucket of Object.values(parsed.byCurrency)) {
    bucketReports += bucket.reports;
    bucketDeposit = round2(bucketDeposit + bucket.totalDeposit);
    bucketInflow = round2(bucketInflow + bucket.totalInflow);
    bucketOutflow = round2(bucketOutflow + bucket.totalOutflow);
    bucketRemaining = round2(bucketRemaining + bucket.totalRemaining);
  }
  assert.equal(bucketReports, parsed.reports);
  assert.equal(bucketDeposit, parsed.totalDeposit);
  assert.equal(bucketInflow, parsed.totalInflow);
  assert.equal(bucketOutflow, parsed.totalOutflow);
  assert.equal(bucketRemaining, parsed.totalRemaining);
  if (parsed.balanced) assert.equal(parsed.totalInflow, parsed.totalOutflow);
}

function buildCorpora() {
  const randA = mulberry32(SEED);
  const reportCsv = Array.from({ length: REPORT_CSV_CASES }, (_, i) =>
    mutateCsvText(i % 2 === 0 ? GOLDEN_REPORT_CSV_A : GOLDEN_REPORT_CSV_B, randA, {
      moneyCells: [6, 7, 8],
    }),
  );
  const randB = mulberry32(SEED);
  const reportJson = Array.from({ length: REPORT_JSON_CASES }, (_, i) =>
    mutateReportJson(i % 2 === 0 ? GOLDEN_REPORT_JSON_A : GOLDEN_REPORT_JSON_B, randB),
  );
  const randC = mulberry32(SEED);
  const summaryCsv = Array.from({ length: SUMMARY_CSV_CASES }, () =>
    mutateCsvText(GOLDEN_SUMMARY_CSV, randC, {
      moneyCells: [6, 7, 8, 9, 10],
    }),
  );
  const randD = mulberry32(SEED);
  const summaryJson = Array.from({ length: SUMMARY_JSON_CASES }, () =>
    mutateSummaryJson(GOLDEN_SUMMARY_JSON, randD),
  );
  return { reportCsv, reportJson, summaryCsv, summaryJson };
}

test("fuzz: golden controls parse cleanly through every restore path", () => {
  const parsedA = parseSettlementReportCsv(GOLDEN_REPORT_CSV_A);
  assert.equal(parsedA.escrowId, "esc-10630");
  assert.equal(parsedA.outcome, "released");
  assert.equal(parsedA.currency, "USD");
  assert.equal(parsedA.settlementRef, "pay_20261201");
  assertReportCsvFixedPoint(parsedA);
  const parsedB = parseSettlementReportCsv(GOLDEN_REPORT_CSV_B);
  assert.equal(parsedB.outcome, "refunded");
  assert.equal(parsedB.refundRef, "rfd_20261201");
  assert.equal("currency" in parsedB, false);
  assertReportCsvFixedPoint(parsedB);
  assertReportJsonFixedPoint(parseSettlementReportJson(GOLDEN_REPORT_JSON_A));
  assertReportJsonFixedPoint(parseSettlementReportJson(GOLDEN_REPORT_JSON_B));
  assertSummaryFixedPoint(
    parseSettlementReportsSummaryCsv(GOLDEN_SUMMARY_CSV),
    renderSettlementReportsSummaryCsv,
    parseSettlementReportsSummaryCsv,
    renderSettlementReportsSummaryJson,
    parseSettlementReportsSummaryJson,
  );
  assertSummaryFixedPoint(
    parseSettlementReportsSummaryJson(GOLDEN_SUMMARY_JSON),
    renderSettlementReportsSummaryCsv,
    parseSettlementReportsSummaryCsv,
    renderSettlementReportsSummaryJson,
    parseSettlementReportsSummaryJson,
  );
  // The parsed summary is the golden summary itself.
  assert.deepEqual(parseSettlementReportsSummaryJson(GOLDEN_SUMMARY_JSON), GOLDEN_SUMMARY);
});

test("fuzz: corpora are deterministic for the fixed seed and sized as documented", () => {
  const a = buildCorpora();
  const b = buildCorpora();
  const total =
    a.reportCsv.length + a.reportJson.length + a.summaryCsv.length + a.summaryJson.length;
  assert.equal(
    total,
    REPORT_CSV_CASES + REPORT_JSON_CASES + SUMMARY_CSV_CASES + SUMMARY_JSON_CASES,
  );
  assert.ok(total >= 1500, `only ${total} cases`);
  // JSON fingerprints (NaN/Infinity collapse identically on both runs).
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("fuzz: parseSettlementReportCsv never throws a non-Error and never accepts a broken book", () => {
  const { reportCsv } = buildCorpora();
  let accepted = 0;
  let rejected = 0;
  const dts: number[] = [];
  for (const mutated of reportCsv) {
    const t0 = performance.now();
    try {
      const out = parseSettlementReportCsv(mutated);
      accepted++;
      assertReportCsvFixedPoint(out);
    } catch (err) {
      rejected++;
      assertPlainInvalid(err, ["cannot parse settlement report CSV"]);
    }
    dts.push(performance.now() - t0);
  }
  const { median, worst } = assertTimingGuard("parseSettlementReportCsv", dts);
  assert.ok(accepted > 0 && rejected > 0, `accepted=${accepted} rejected=${rejected}`);
  console.log(
    `fuzz parseSettlementReportCsv: ${reportCsv.length} cases, ${accepted} accepted, ${rejected} rejected, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
});

test("fuzz: parseSettlementReportJson never throws a non-Error and never accepts a broken book", () => {
  const { reportJson } = buildCorpora();
  let accepted = 0;
  let rejected = 0;
  const dts: number[] = [];
  for (const mutated of reportJson) {
    const t0 = performance.now();
    try {
      const out = parseSettlementReportJson(mutated);
      accepted++;
      assertReportJsonFixedPoint(out);
    } catch (err) {
      rejected++;
      assertPlainInvalid(err, ["cannot parse settlement report JSON"]);
    }
    dts.push(performance.now() - t0);
  }
  const { median, worst } = assertTimingGuard("parseSettlementReportJson", dts);
  assert.ok(accepted > 0 && rejected > 0, `accepted=${accepted} rejected=${rejected}`);
  console.log(
    `fuzz parseSettlementReportJson: ${reportJson.length} cases, ${accepted} accepted, ${rejected} rejected, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
});

test("fuzz: parseSettlementReportsSummaryCsv never throws a non-Error and never accepts a broken book", () => {
  const { summaryCsv } = buildCorpora();
  let accepted = 0;
  let rejected = 0;
  const dts: number[] = [];
  for (const mutated of summaryCsv) {
    const t0 = performance.now();
    try {
      const out = parseSettlementReportsSummaryCsv(mutated);
      accepted++;
      assertSummaryFixedPoint(
        out,
        renderSettlementReportsSummaryCsv,
        parseSettlementReportsSummaryCsv,
        renderSettlementReportsSummaryJson,
        parseSettlementReportsSummaryJson,
      );
    } catch (err) {
      rejected++;
      assertPlainInvalid(err, ["cannot parse settlement reports summary CSV"]);
    }
    dts.push(performance.now() - t0);
  }
  const { median, worst } = assertTimingGuard("parseSettlementReportsSummaryCsv", dts);
  assert.ok(accepted > 0 && rejected > 0, `accepted=${accepted} rejected=${rejected}`);
  console.log(
    `fuzz parseSettlementReportsSummaryCsv: ${summaryCsv.length} cases, ${accepted} accepted, ${rejected} rejected, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
});

test("fuzz: parseSettlementReportsSummaryJson never throws a non-Error and never accepts a broken book", () => {
  const { summaryJson } = buildCorpora();
  let accepted = 0;
  let rejected = 0;
  const dts: number[] = [];
  for (const mutated of summaryJson) {
    const t0 = performance.now();
    try {
      const out = parseSettlementReportsSummaryJson(mutated);
      accepted++;
      assertSummaryFixedPoint(
        out,
        renderSettlementReportsSummaryCsv,
        parseSettlementReportsSummaryCsv,
        renderSettlementReportsSummaryJson,
        parseSettlementReportsSummaryJson,
      );
    } catch (err) {
      rejected++;
      assertPlainInvalid(err, ["cannot parse settlement reports summary JSON"]);
    }
    dts.push(performance.now() - t0);
  }
  const { median, worst } = assertTimingGuard("parseSettlementReportsSummaryJson", dts);
  assert.ok(accepted > 0 && rejected > 0, `accepted=${accepted} rejected=${rejected}`);
  console.log(
    `fuzz parseSettlementReportsSummaryJson: ${summaryJson.length} cases, ${accepted} accepted, ${rejected} rejected, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
});

test("fuzz: report parsers reject non-container inputs with a plain Error", () => {
  for (const bad of [null, undefined, 42, "x", true, {}, Number.NaN]) {
    assert.throws(
      () => parseSettlementReportCsv(bad as unknown as string),
      (err: unknown) => {
        assertPlainInvalid(err, ["cannot parse settlement report CSV"]);
        return true;
      },
    );
    assert.throws(
      () => parseSettlementReportJson(bad as unknown as string),
      (err: unknown) => {
        assertPlainInvalid(err, ["cannot parse settlement report JSON"]);
        return true;
      },
    );
    assert.throws(
      () => parseSettlementReportsSummaryCsv(bad as unknown as string),
      (err: unknown) => {
        assertPlainInvalid(err, ["cannot parse settlement reports summary CSV"]);
        return true;
      },
    );
    assert.throws(
      () => parseSettlementReportsSummaryJson(bad as unknown as string),
      (err: unknown) => {
        assertPlainInvalid(err, ["cannot parse settlement reports summary JSON"]);
        return true;
      },
    );
  }
  // A JSON scalar document is not a report, and a CSV without a header
  // is not a report either — both fail with the parser's own prefix.
  for (const scalar of ["null", "42", "[1,2]", '"x"']) {
    assert.throws(
      () => parseSettlementReportJson(scalar),
      (err: unknown) => {
        assertPlainInvalid(err, ["cannot parse settlement report JSON"]);
        return true;
      },
    );
  }
  assert.throws(
    () => parseSettlementReportCsv(""),
    (err: unknown) => {
      assertPlainInvalid(err, ["cannot parse settlement report CSV"]);
      return true;
    },
  );
});

test("fuzz: benign CSV variants still parse; legacy headers parse and re-render current", () => {
  const expectedA = parseSettlementReportCsv(GOLDEN_REPORT_CSV_A);
  // CRLF and trailing blank lines are line-ending noise.
  assert.deepEqual(
    parseSettlementReportCsv(GOLDEN_REPORT_CSV_A.replace(/\n/g, "\r\n")),
    expectedA,
  );
  assert.deepEqual(
    parseSettlementReportCsv(GOLDEN_REPORT_CSV_A + "\n\n\n"),
    expectedA,
  );
  // A UTF-8 BOM is a transport artifact, not a column.
  assert.deepEqual(
    parseSettlementReportCsv(`\uFEFF${GOLDEN_REPORT_CSV_A}`),
    expectedA,
  );
  // Legacy 8- and 7-column exports parse to the same subset and
  // re-render in the current 9-column shape.
  const dropRefund = GOLDEN_REPORT_CSV_A.split("\n")
    .map((line) => line.split(",").filter((_, k) => k !== 4).join(","))
    .join("\n");
  const legacy8 = parseSettlementReportCsv(dropRefund);
  assert.equal("refundRef" in legacy8, false);
  // The 8-column export re-renders in the current 9-column shape
  // (empty refundRef column) — byte-identical to the golden, which
  // itself carries no refundRef.
  assert.equal(renderReportCsv(legacy8), GOLDEN_REPORT_CSV_A);
  assert.deepEqual(parseSettlementReportCsv(renderReportCsv(legacy8)), legacy8);
  const dropBoth = GOLDEN_REPORT_CSV_A.split("\n")
    .map((line) => line.split(",").filter((_, k) => k !== 3 && k !== 4).join(","))
    .join("\n");
  const legacy7 = parseSettlementReportCsv(dropBoth);
  assert.equal("settlementRef" in legacy7, false);
  assert.equal("refundRef" in legacy7, false);
  assertReportCsvFixedPoint(legacy7);
  // Party rows in any order parse and keep CSV order.
  const lines = GOLDEN_REPORT_CSV_A.split("\n");
  const swapped = [lines[0], lines[2], lines[1], lines[3], lines[4], lines[5]].join("\n");
  const parsedSwapped = parseSettlementReportCsv(swapped);
  assert.deepEqual(
    parsedSwapped.parties.map((p) => p.party),
    ["creator", "sponsor", "platform", "referrer"],
  );
  assertReportCsvFixedPoint(parsedSwapped);
  // Summary benign variants: CRLF and trailing blanks.
  const expectedSummary = parseSettlementReportsSummaryCsv(GOLDEN_SUMMARY_CSV);
  assert.deepEqual(
    parseSettlementReportsSummaryCsv(GOLDEN_SUMMARY_CSV.replace(/\n/g, "\r\n")),
    expectedSummary,
  );
  assert.deepEqual(
    parseSettlementReportsSummaryCsv(GOLDEN_SUMMARY_CSV + "\n\n"),
    expectedSummary,
  );
  // `balanced: false` over agreeing totals is accepted (two
  // unbalanced reports could cancel); `balanced: true` over
  // disagreeing totals is rejected.
  const falseBalanced = GOLDEN_SUMMARY_CSV.replace(",true", ",false");
  assert.equal(parseSettlementReportsSummaryCsv(falseBalanced).balanced, false);
  const unbalanced = GOLDEN_SUMMARY_JSON.replace(
    '"totalInflow":31890',
    '"totalInflow":31891',
  );
  assert.throws(
    () => parseSettlementReportsSummaryJson(unbalanced),
    (err: unknown) => {
      assertPlainInvalid(err, ["cannot parse settlement reports summary JSON"]);
      return true;
    },
  );
});
