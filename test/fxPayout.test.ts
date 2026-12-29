import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateSplitPayout,
  buildFxPayoutReport,
  convertFxPayout,
  convertSplitPayoutFx,
  createFxQuote,
  currencyExponent,
  fxWebhookPayload,
  FxQuoteExpiredError,
} from "../src/index.js";

const T0 = Date.parse("2026-12-29T08:00:00.000Z");

function jpyQuote(spreadBps = 50) {
  return createFxQuote({
    quoteId: "fx-usd-jpy-1",
    fromCurrency: "USD",
    toCurrency: "JPY",
    rateNumerator: 14985,
    rateDenominator: 100,
    spreadBps,
    expiresAtMs: T0 + 60_000,
  });
}

test("currency exponents follow ISO 4217 zero/two/three decimals", () => {
  assert.equal(currencyExponent("JPY"), 0);
  assert.equal(currencyExponent("KRW"), 0);
  assert.equal(currencyExponent("USD"), 2);
  assert.equal(currencyExponent("EUR"), 2);
  assert.equal(currencyExponent("KWD"), 3);
  assert.equal(currencyExponent("BHD"), 3);
  assert.throws(() => currencyExponent("XXX"), /no built-in exponent for "XXX"/);
  assert.throws(() => currencyExponent("usd"), /uppercase ISO 4217/);
});

test("USD->JPY worked example: gross, spread, net reconcile", () => {
  // $100.00 at 149.85 JPY/USD = 14,985 JPY gross (0 decimals).
  // 50 bps spread: net = roundHalfUp(14985 * 9950 / 10000) = 14910.
  const c = convertFxPayout(jpyQuote(), 10_000, { atMs: T0 });
  assert.equal(c.grossMinorUnits, 14_985);
  assert.equal(c.netMinorUnits, 14_910);
  assert.equal(c.spreadMinorUnits, 75);
  assert.equal(c.grossMinorUnits, c.spreadMinorUnits + c.netMinorUnits);
  assert.equal(c.reconciled, true);
  assert.equal(c.fromExponent, 2);
  assert.equal(c.toExponent, 0);
});

test("USD->KWD keeps three-decimal minor units exact", () => {
  // $100.00 at 0.31 KWD/USD = 31.000 KWD = 31,000 fils.
  const quote = createFxQuote({
    quoteId: "fx-usd-kwd-1",
    fromCurrency: "USD",
    toCurrency: "KWD",
    rateNumerator: 31,
    rateDenominator: 100,
    spreadBps: 0,
    expiresAtMs: T0 + 60_000,
  });
  const c = convertFxPayout(quote, 10_000, { atMs: T0 });
  assert.equal(c.toExponent, 3);
  assert.equal(c.grossMinorUnits, 31_000);
  assert.equal(c.spreadMinorUnits, 0);
  assert.equal(c.netMinorUnits, 31_000);
});

test("half-up rounding: exact .5 rounds up, below .5 rounds down", () => {
  const quote = createFxQuote({
    quoteId: "fx-half",
    fromCurrency: "USD",
    toCurrency: "EUR",
    rateNumerator: 1,
    rateDenominator: 2,
    spreadBps: 0,
    expiresAtMs: T0 + 60_000,
  });
  // 1 cent * 0.5 = 0.5 euro-cent -> 1 (half-up, not truncation).
  assert.equal(convertFxPayout(quote, 1, { atMs: T0 }).grossMinorUnits, 1);
  // 3 cents * 0.5 = 1.5 -> 2.
  assert.equal(convertFxPayout(quote, 3, { atMs: T0 }).grossMinorUnits, 2);
  const third = createFxQuote({
    quoteId: "fx-third",
    fromCurrency: "USD",
    toCurrency: "EUR",
    rateNumerator: 1,
    rateDenominator: 3,
    spreadBps: 0,
    expiresAtMs: T0 + 60_000,
  });
  // 1 cent / 3 = 0.333 -> 0.
  assert.equal(convertFxPayout(third, 1, { atMs: T0 }).grossMinorUnits, 0);
  // 2 cents / 3 = 0.667 -> 1.
  assert.equal(convertFxPayout(third, 2, { atMs: T0 }).grossMinorUnits, 1);
});

test("spread recomputes exactly from gross and spreadBps", () => {
  for (const spreadBps of [0, 1, 25, 50, 199, 10_000]) {
    const c = convertFxPayout(jpyQuote(spreadBps), 123_456, { atMs: T0 });
    const expectedNet = Number(
      (BigInt(c.grossMinorUnits) * BigInt(10_000 - spreadBps) * 2n + 10_000n) /
        20_000n
    );
    assert.equal(c.netMinorUnits, expectedNet, `spreadBps ${spreadBps}`);
    assert.equal(c.spreadMinorUnits, c.grossMinorUnits - c.netMinorUnits);
  }
});

test("expired quote fails closed, including exactly at expiry", () => {
  const quote = jpyQuote();
  // One ms before expiry still converts.
  assert.ok(convertFxPayout(quote, 100, { atMs: T0 + 59_999 }).netMinorUnits > 0);
  for (const atMs of [T0 + 60_000, T0 + 60_001]) {
    assert.throws(
      () => convertFxPayout(quote, 100, { atMs }),
      (err: unknown) => {
        assert.ok(err instanceof FxQuoteExpiredError);
        assert.equal((err as FxQuoteExpiredError).code, "FX_QUOTE_EXPIRED");
        assert.equal((err as FxQuoteExpiredError).quoteId, "fx-usd-jpy-1");
        return true;
      }
    );
  }
});

test("quote validation rejects bad pairs, rates, and unknown fields", () => {
  const base = {
    quoteId: "q1",
    fromCurrency: "USD",
    toCurrency: "JPY",
    rateNumerator: 150,
    rateDenominator: 1,
    spreadBps: 10,
    expiresAtMs: T0 + 1000,
  };
  assert.throws(
    () => createFxQuote({ ...base, toCurrency: "USD" }),
    /must differ/
  );
  assert.throws(() => createFxQuote({ ...base, rateNumerator: 0 }), /rateNumerator/);
  assert.throws(() => createFxQuote({ ...base, rateDenominator: -1 }), /rateDenominator/);
  assert.throws(() => createFxQuote({ ...base, spreadBps: 10_001 }), /spreadBps/);
  assert.throws(
    () => createFxQuote({ ...base, toCurrency: "XXX" }),
    /no built-in exponent/
  );
  assert.throws(
    // @ts-expect-error unknown field is rejected at runtime
    () => createFxQuote({ ...base, venue: "x" }),
    /unknown option "venue"/
  );
  // Unlisted currency works with an explicit exponent override.
  const custom = createFxQuote({ ...base, toCurrency: "XXX", toExponent: 2 });
  assert.equal(custom.toExponent, 2);
  assert.throws(
    () => createFxQuote({ ...base, toCurrency: "XXX", toExponent: 4 }),
    /toExponent/
  );
});

test("conversion rejects negative source and forged quotes", () => {
  assert.throws(
    () => convertFxPayout(jpyQuote(), -1, { atMs: T0 }),
    /sourceMinorUnits/
  );
  const forged = { ...jpyQuote(), spreadBps: 99_999 };
  assert.throws(() => convertFxPayout(forged, 100, { atMs: T0 }), /spreadBps/);
});

test("overflow past safe integer is a named error, not a float", () => {
  const quote = createFxQuote({
    quoteId: "fx-big",
    fromCurrency: "USD",
    toCurrency: "JPY",
    rateNumerator: 1_000_000,
    rateDenominator: 1,
    spreadBps: 0,
    expiresAtMs: T0 + 60_000,
  });
  assert.throws(
    () => convertFxPayout(quote, Number.MAX_SAFE_INTEGER, { atMs: T0 }),
    /overflow/
  );
});

test("split first, then convert each beneficiary leg", () => {
  const allocation = allocateSplitPayout(10_000, [
    { beneficiaryId: "creator", kind: "percent", basisPoints: 6000 },
    { beneficiaryId: "referrer", kind: "percent", basisPoints: 4000 },
  ]);
  const eurQuote = createFxQuote({
    quoteId: "fx-usd-eur-1",
    fromCurrency: "USD",
    toCurrency: "EUR",
    rateNumerator: 92,
    rateDenominator: 100,
    spreadBps: 25,
    expiresAtMs: T0 + 60_000,
  });
  const result = convertSplitPayoutFx(
    allocation,
    { creator: jpyQuote(), referrer: eurQuote },
    { atMs: T0 }
  );
  assert.equal(result.sourceTotalMinorUnits, 10_000);
  assert.equal(result.lines.length, 2);
  const creator = result.lines.find((l) => l.beneficiaryId === "creator");
  const referrer = result.lines.find((l) => l.beneficiaryId === "referrer");
  assert.equal(creator?.sourceMinorUnits, 6000);
  // $60.00 * 149.85 = 8,991 JPY gross; net at 50bps = 8946.
  assert.equal(creator?.conversion.grossMinorUnits, 8_991);
  assert.equal(creator?.conversion.netMinorUnits, 8_946);
  assert.equal(referrer?.sourceMinorUnits, 4000);
  // $40.00 * 0.92 = 36.80 EUR = 3680 cents gross; net 25bps -> 3671.
  assert.equal(referrer?.conversion.grossMinorUnits, 3_680);
  assert.equal(referrer?.conversion.netMinorUnits, 3_671);
  // Totals group per currency, never summed across currencies.
  assert.deepEqual(
    result.totalsByCurrency.map((t) => t.currency).sort(),
    ["EUR", "JPY"]
  );
  for (const totals of result.totalsByCurrency) {
    assert.equal(totals.reconciled, true);
    assert.equal(
      totals.grossMinorUnits,
      totals.spreadMinorUnits + totals.netMinorUnits
    );
  }
  // Missing quote fails closed, naming the beneficiary.
  assert.throws(
    () => convertSplitPayoutFx(allocation, { creator: jpyQuote() }, { atMs: T0 }),
    /missing FX quote for beneficiary "referrer"/
  );
});

test("report aggregates per pair and webhook carries quote + lines", () => {
  const a = convertFxPayout(jpyQuote(), 10_000, { atMs: T0 });
  const b = convertFxPayout(jpyQuote(), 5_000, { atMs: T0 });
  const report = buildFxPayoutReport([a, b]);
  assert.equal(report.conversionCount, 2);
  assert.deepEqual(report.quoteIds, ["fx-usd-jpy-1"]);
  assert.equal(report.pairs.length, 1);
  assert.equal(report.pairs[0]?.sourceMinorUnits, 15_000);
  assert.equal(
    report.pairs[0]?.grossMinorUnits,
    (report.pairs[0]?.spreadMinorUnits ?? 0) +
      (report.pairs[0]?.netMinorUnits ?? 0)
  );
  assert.equal(report.reconciled, true);
  assert.throws(
    () => buildFxPayoutReport([{ ...a, netMinorUnits: a.netMinorUnits + 1 }]),
    /does not reconcile/
  );
  const payload = fxWebhookPayload(a, "ESC-1");
  assert.equal(payload.event, "escrow.fx_payout_conversion");
  assert.equal(payload.quoteId, "fx-usd-jpy-1");
  assert.equal(payload.rateNumerator, 14985);
  assert.equal(payload.grossMinorUnits, 14_985);
  assert.equal(payload.netMinorUnits, 14_910);
  assert.equal(payload.at, new Date(T0).toISOString());
});
