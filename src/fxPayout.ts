/**
 * Multi-currency payout FX conversion (backlog #1924).
 *
 * A marketplace escrow settles in one currency but often pays
 * out in another. This module is that conversion layer:
 *
 * - An `FxQuote` is a caller-injected, expiring quote: currency
 *   pair, a fixed-point mid rate as an exact rational
 *   (`rateNumerator / rateDenominator`, e.g. USD->JPY 149.85 is
 *   14985/100), a `spreadBps` margin, and `expiresAtMs`.
 *   Converting at or after expiry fails closed with
 *   `FxQuoteExpiredError` (`code: "FX_QUOTE_EXPIRED"`) — a stale
 *   quote never settles at the old price.
 * - `convertFxPayout(quote, sourceMinorUnits, { atMs })` works
 *   in integer minor units on both sides, scaling by each
 *   currency's ISO 4217 exponent (JPY/KRW 0, most currencies 2,
 *   KWD/BHD/OMR 3) and rounding half-up in BigInt arithmetic,
 *   so large amounts stay exact and overflow past
 *   `Number.MAX_SAFE_INTEGER` is a named error, never a silent
 *   float. It returns three reconciling lines in target minor
 *   units: `grossMinorUnits` (mid-rate conversion),
 *   `spreadMinorUnits` (the margin), and `netMinorUnits`
 *   (what the beneficiary receives), with
 *   `gross === spread + net` always. Net is pinned as
 *   `roundHalfUp(gross * (10000 - spreadBps) / 10000)`, so the
 *   spread line recomputes exactly from gross + spreadBps.
 * - Composition order with split payouts is pinned: split
 *   first, then convert each beneficiary leg.
 *   `convertSplitPayoutFx(allocation, quotesByBeneficiary)`
 *   takes a `SplitPayoutAllocation` and one quote per
 *   beneficiary (a missing quote fails closed, named), and
 *   totals per target currency — different currencies are
 *   never summed together.
 * - `buildFxPayoutReport(conversions)` aggregates conversions
 *   per currency pair for settlement reporting, and
 *   `fxWebhookPayload(conversion, escrowId)` renders one
 *   conversion (quote id, rate, spread, three lines) as a
 *   plain payload object.
 *
 * Honesty notes: the rate is a caller-injected quote, not a
 * market data feed — this module does not fetch, verify, or
 * guarantee any exchange rate, does not execute a currency
 * trade or move money, and does not handle FX regulation,
 * capital controls, or tax on FX gains. Currency exponents
 * cover a built-in ISO 4217 subset; an unlisted currency needs
 * an explicit exponent override on the quote, and the caller
 * owns confirming it. Quotes are plain values: persisting,
 * deduplicating, or single-use enforcement of a quote id is
 * the caller's job.
 */

import type { SplitPayoutAllocation } from "./splitPayout.js";

/** Longest accepted quote id string. */
export const MAX_FX_QUOTE_ID_LENGTH = 128;

/**
 * ISO 4217 minor-unit exponents for the built-in currency
 * subset. Unlisted currencies need an explicit exponent
 * override on the quote.
 */
export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> =
  Object.freeze({
    // Zero-decimal currencies.
    JPY: 0,
    KRW: 0,
    VND: 0,
    CLP: 0,
    ISK: 0,
    // Three-decimal currencies.
    KWD: 3,
    BHD: 3,
    OMR: 3,
    JOD: 3,
    TND: 3,
    // Common two-decimal currencies.
    USD: 2,
    EUR: 2,
    GBP: 2,
    CNY: 2,
    HKD: 2,
    SGD: 2,
    AUD: 2,
    CAD: 2,
    CHF: 2,
    NZD: 2,
    INR: 2,
    BRL: 2,
    MXN: 2,
    ZAR: 2,
    AED: 2,
    THB: 2,
    MYR: 2,
    IDR: 2,
    PHP: 2,
    PLN: 2,
    SEK: 2,
    NOK: 2,
    DKK: 2,
    TRY: 2,
    ILS: 2,
  });

/** Input for {@link createFxQuote}. */
export interface FxQuoteInput {
  /** Caller-asserted quote identifier, echoed on every line. */
  quoteId: string;
  /** Source currency, ISO 4217 alpha code (e.g. "USD"). */
  fromCurrency: string;
  /** Target currency, ISO 4217 alpha code (e.g. "JPY"). */
  toCurrency: string;
  /**
   * Mid rate as an exact rational: one major unit of
   * `fromCurrency` buys `rateNumerator / rateDenominator`
   * major units of `toCurrency` (USD->JPY 149.85 = 14985/100).
   */
  rateNumerator: number;
  rateDenominator: number;
  /** Margin taken off the mid rate, basis points 0..10000. */
  spreadBps: number;
  /** Quote expiry, epoch ms. Converting at/after it fails. */
  expiresAtMs: number;
  /** Exponent override for an unlisted source currency, 0..3. */
  fromExponent?: number;
  /** Exponent override for an unlisted target currency, 0..3. */
  toExponent?: number;
}

/** A validated, frozen FX quote. */
export interface FxQuote {
  quoteId: string;
  fromCurrency: string;
  toCurrency: string;
  rateNumerator: number;
  rateDenominator: number;
  spreadBps: number;
  expiresAtMs: number;
  /** Resolved ISO 4217 exponent of the source currency. */
  fromExponent: number;
  /** Resolved ISO 4217 exponent of the target currency. */
  toExponent: number;
}

/** Options for {@link convertFxPayout}. */
export interface FxConversionOptions {
  /** Conversion time, epoch ms; defaults to `Date.now()`. */
  atMs?: number;
}

/**
 * One conversion. All target amounts are integer minor units
 * of `toCurrency`; `gross === spread + net` always.
 */
export interface FxConversion {
  quoteId: string;
  fromCurrency: string;
  toCurrency: string;
  rateNumerator: number;
  rateDenominator: number;
  spreadBps: number;
  fromExponent: number;
  toExponent: number;
  /** Amount converted, integer minor units of `fromCurrency`. */
  sourceMinorUnits: number;
  /** Mid-rate conversion, target minor units, half-up. */
  grossMinorUnits: number;
  /** Margin retained, target minor units: gross - net. */
  spreadMinorUnits: number;
  /** Beneficiary receives, target minor units. */
  netMinorUnits: number;
  /** Conversion time, epoch ms. */
  atMs: number;
  /** Quote expiry the conversion was checked against. */
  expiresAtMs: number;
  /** True when gross === spread + net (always, by construction). */
  reconciled: true;
}

/** One beneficiary leg of a split-then-convert payout. */
export interface FxSplitLine {
  beneficiaryId: string;
  /** Source leg from the split allocation, integer cents. */
  sourceMinorUnits: number;
  conversion: FxConversion;
}

/** Per-target-currency totals; currencies never sum together. */
export interface FxCurrencyTotals {
  currency: string;
  lineCount: number;
  grossMinorUnits: number;
  spreadMinorUnits: number;
  netMinorUnits: number;
  reconciled: boolean;
}

/** Result of {@link convertSplitPayoutFx}. */
export interface FxSplitPayout {
  /** Source total allocated by the split, integer cents. */
  sourceTotalMinorUnits: number;
  lines: FxSplitLine[];
  /** Totals grouped by target currency, first-seen order. */
  totalsByCurrency: FxCurrencyTotals[];
}

/** Per-pair aggregate for settlement reporting. */
export interface FxPairTotals {
  fromCurrency: string;
  toCurrency: string;
  conversionCount: number;
  sourceMinorUnits: number;
  grossMinorUnits: number;
  spreadMinorUnits: number;
  netMinorUnits: number;
  reconciled: boolean;
}

/** Settlement-report aggregate over a set of conversions. */
export interface FxPayoutReport {
  conversionCount: number;
  /** Quote ids included, in input order, deduplicated. */
  quoteIds: string[];
  pairs: FxPairTotals[];
  /** True when every pair reconciles gross === spread + net. */
  reconciled: boolean;
}

/** Plain webhook payload for one conversion. Unsigned. */
export interface FxWebhookPayload {
  event: "escrow.fx_payout_conversion";
  escrowId: string;
  quoteId: string;
  fromCurrency: string;
  toCurrency: string;
  rateNumerator: number;
  rateDenominator: number;
  spreadBps: number;
  sourceMinorUnits: number;
  grossMinorUnits: number;
  spreadMinorUnits: number;
  netMinorUnits: number;
  at: string;
  quoteExpiresAt: string;
}

/**
 * Thrown when a conversion is attempted at or after the
 * quote's expiry. Fail-closed: a stale quote never settles.
 */
export class FxQuoteExpiredError extends Error {
  readonly code = "FX_QUOTE_EXPIRED" as const;
  readonly quoteId: string;
  readonly expiresAtMs: number;
  readonly atMs: number;
  constructor(quoteId: string, expiresAtMs: number, atMs: number) {
    super(
      `FX_QUOTE_EXPIRED: quote "${quoteId}" expired at ${new Date(
        expiresAtMs
      ).toISOString()}, conversion attempted at ${new Date(atMs).toISOString()}`
    );
    this.name = "FxQuoteExpiredError";
    this.quoteId = quoteId;
    this.expiresAtMs = expiresAtMs;
    this.atMs = atMs;
  }
}

const QUOTE_FIELDS = new Set([
  "quoteId",
  "fromCurrency",
  "toCurrency",
  "rateNumerator",
  "rateDenominator",
  "spreadBps",
  "expiresAtMs",
  "fromExponent",
  "toExponent",
]);
const CONVERT_FIELDS = new Set(["atMs"]);

function fail(where: string, message: string): never {
  throw new Error(`invalid fx payout ${where}: ${message}`);
}

function assertPlainObject(
  value: unknown,
  where: string,
  fields: ReadonlySet<string>
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(where, "input must be an object");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!fields.has(key)) fail(where, `unknown option "${key}"`);
  }
  return record;
}

function assertCurrency(value: unknown, field: string, where: string): string {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) {
    fail(
      where,
      `${field} must be an uppercase ISO 4217 alpha code, got ${JSON.stringify(value)}`
    );
  }
  return value as string;
}

function assertPositiveInt(value: unknown, field: string, where: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(where, `${field} must be a positive safe integer, got ${String(value)}`);
  }
  return value as number;
}

function assertExponent(value: unknown, field: string, where: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 3
  ) {
    fail(where, `${field} must be an integer between 0 and 3, got ${String(value)}`);
  }
  return value as number;
}

/**
 * ISO 4217 minor-unit exponent for a built-in currency.
 * Throws, named, for a currency outside the built-in subset —
 * pass an explicit exponent override on the quote instead.
 */
export function currencyExponent(currency: string): number {
  const code = assertCurrency(currency, "currency", "currencyExponent");
  const exponent = CURRENCY_EXPONENTS[code];
  if (exponent === undefined) {
    fail(
      "currencyExponent",
      `no built-in exponent for "${code}"; pass an explicit exponent override`
    );
  }
  return exponent;
}

/** Validate and freeze an FX quote. */
export function createFxQuote(input: FxQuoteInput): FxQuote {
  const record = assertPlainObject(input, "quote", QUOTE_FIELDS);
  const quoteId = record.quoteId;
  if (typeof quoteId !== "string" || quoteId.length === 0) {
    fail("quote", `quoteId must be a non-empty string, got ${JSON.stringify(quoteId)}`);
  }
  if ((quoteId as string).length > MAX_FX_QUOTE_ID_LENGTH) {
    fail("quote", `quoteId must be at most ${MAX_FX_QUOTE_ID_LENGTH} characters`);
  }
  const fromCurrency = assertCurrency(record.fromCurrency, "fromCurrency", "quote");
  const toCurrency = assertCurrency(record.toCurrency, "toCurrency", "quote");
  if (fromCurrency === toCurrency) {
    fail("quote", `fromCurrency and toCurrency must differ, both are "${fromCurrency}"`);
  }
  const rateNumerator = assertPositiveInt(record.rateNumerator, "rateNumerator", "quote");
  const rateDenominator = assertPositiveInt(
    record.rateDenominator,
    "rateDenominator",
    "quote"
  );
  const spreadBps = record.spreadBps;
  if (
    typeof spreadBps !== "number" ||
    !Number.isSafeInteger(spreadBps) ||
    spreadBps < 0 ||
    spreadBps > 10_000
  ) {
    fail("quote", `spreadBps must be an integer between 0 and 10000, got ${String(spreadBps)}`);
  }
  const expiresAtMs = record.expiresAtMs;
  if (typeof expiresAtMs !== "number" || !Number.isSafeInteger(expiresAtMs)) {
    fail("quote", `expiresAtMs must be an integer epoch ms, got ${String(expiresAtMs)}`);
  }
  const fromExponent =
    record.fromExponent === undefined
      ? currencyExponent(fromCurrency)
      : assertExponent(record.fromExponent, "fromExponent", "quote");
  const toExponent =
    record.toExponent === undefined
      ? currencyExponent(toCurrency)
      : assertExponent(record.toExponent, "toExponent", "quote");
  return Object.freeze({
    quoteId: quoteId as string,
    fromCurrency,
    toCurrency,
    rateNumerator,
    rateDenominator,
    spreadBps: spreadBps as number,
    expiresAtMs: expiresAtMs as number,
    fromExponent,
    toExponent,
  });
}

/** Half-up division for non-negative BigInts: round(num/den). */
function divideHalfUp(num: bigint, den: bigint): bigint {
  const quotient = num / den;
  const remainder = num % den;
  return remainder * 2n >= den ? quotient + 1n : quotient;
}

function toSafeNumber(value: bigint, field: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    fail(
      "conversion",
      `${field} overflow: ${value.toString()} exceeds Number.MAX_SAFE_INTEGER`
    );
  }
  return Number(value);
}

/**
 * Convert one payout leg under a quote. Fails closed with
 * `FxQuoteExpiredError` at or after `quote.expiresAtMs`.
 * The quote is re-validated, so a hand-forged object cannot
 * smuggle an unchecked rate or exponent past the guards.
 */
export function convertFxPayout(
  quote: FxQuote,
  sourceMinorUnits: number,
  options: FxConversionOptions = {}
): FxConversion {
  const q = createFxQuote(quote);
  if (
    typeof sourceMinorUnits !== "number" ||
    !Number.isSafeInteger(sourceMinorUnits) ||
    sourceMinorUnits < 0
  ) {
    fail(
      "conversion",
      `sourceMinorUnits must be a non-negative safe integer, got ${String(sourceMinorUnits)}`
    );
  }
  const opts = assertPlainObject(options, "conversion options", CONVERT_FIELDS);
  const atMs = opts.atMs === undefined ? Date.now() : opts.atMs;
  if (typeof atMs !== "number" || !Number.isSafeInteger(atMs)) {
    fail("conversion", `atMs must be an integer epoch ms, got ${String(atMs)}`);
  }
  if ((atMs as number) >= q.expiresAtMs) {
    throw new FxQuoteExpiredError(q.quoteId, q.expiresAtMs, atMs as number);
  }
  // gross = source * rate * 10^toExp / 10^fromExp, half-up.
  const gross = divideHalfUp(
    BigInt(sourceMinorUnits) *
      BigInt(q.rateNumerator) *
      10n ** BigInt(q.toExponent),
    BigInt(q.rateDenominator) * 10n ** BigInt(q.fromExponent)
  );
  // net = roundHalfUp(gross * (10000 - spreadBps) / 10000).
  const net = divideHalfUp(gross * BigInt(10_000 - q.spreadBps), 10_000n);
  const spread = gross - net;
  return {
    quoteId: q.quoteId,
    fromCurrency: q.fromCurrency,
    toCurrency: q.toCurrency,
    rateNumerator: q.rateNumerator,
    rateDenominator: q.rateDenominator,
    spreadBps: q.spreadBps,
    fromExponent: q.fromExponent,
    toExponent: q.toExponent,
    sourceMinorUnits,
    grossMinorUnits: toSafeNumber(gross, "grossMinorUnits"),
    spreadMinorUnits: toSafeNumber(spread, "spreadMinorUnits"),
    netMinorUnits: toSafeNumber(net, "netMinorUnits"),
    atMs: atMs as number,
    expiresAtMs: q.expiresAtMs,
    reconciled: true,
  };
}

/**
 * Split first, then convert each beneficiary leg under that
 * beneficiary's quote (composition order pinned). A missing
 * quote fails closed, naming the beneficiary; totals group
 * by target currency and never sum across currencies.
 */
export function convertSplitPayoutFx(
  allocation: SplitPayoutAllocation,
  quotesByBeneficiary: Readonly<Record<string, FxQuote>>,
  options: FxConversionOptions = {}
): FxSplitPayout {
  if (
    allocation === null ||
    typeof allocation !== "object" ||
    !Array.isArray(allocation.lines)
  ) {
    fail("split conversion", "allocation must be a SplitPayoutAllocation");
  }
  if (
    quotesByBeneficiary === null ||
    typeof quotesByBeneficiary !== "object" ||
    Array.isArray(quotesByBeneficiary)
  ) {
    fail("split conversion", "quotesByBeneficiary must be an object");
  }
  const lines: FxSplitLine[] = allocation.lines.map((line) => {
    const quote = quotesByBeneficiary[line.beneficiaryId];
    if (quote === undefined) {
      fail(
        "split conversion",
        `missing FX quote for beneficiary "${line.beneficiaryId}"`
      );
    }
    return {
      beneficiaryId: line.beneficiaryId,
      sourceMinorUnits: line.amountCents,
      conversion: convertFxPayout(quote as FxQuote, line.amountCents, options),
    };
  });
  const totals = new Map<string, FxCurrencyTotals>();
  for (const line of lines) {
    const c = line.conversion;
    let entry = totals.get(c.toCurrency);
    if (entry === undefined) {
      entry = {
        currency: c.toCurrency,
        lineCount: 0,
        grossMinorUnits: 0,
        spreadMinorUnits: 0,
        netMinorUnits: 0,
        reconciled: true,
      };
      totals.set(c.toCurrency, entry);
    }
    entry.lineCount += 1;
    entry.grossMinorUnits += c.grossMinorUnits;
    entry.spreadMinorUnits += c.spreadMinorUnits;
    entry.netMinorUnits += c.netMinorUnits;
    entry.reconciled =
      entry.grossMinorUnits ===
      entry.spreadMinorUnits + entry.netMinorUnits;
  }
  return {
    sourceTotalMinorUnits: allocation.totalAllocatedCents,
    lines,
    totalsByCurrency: [...totals.values()],
  };
}

/**
 * Aggregate conversions per currency pair for a settlement
 * report. Each conversion is re-checked for the three-line
 * identity before it is counted.
 */
export function buildFxPayoutReport(
  conversions: readonly FxConversion[]
): FxPayoutReport {
  if (!Array.isArray(conversions)) {
    fail("report", "conversions must be an array");
  }
  const pairs = new Map<string, FxPairTotals>();
  const quoteIds: string[] = [];
  for (const c of conversions) {
    if (
      c === null ||
      typeof c !== "object" ||
      c.grossMinorUnits !== c.spreadMinorUnits + c.netMinorUnits
    ) {
      fail(
        "report",
        `conversion for quote "${String((c as FxConversion)?.quoteId)}" does not reconcile gross === spread + net`
      );
    }
    if (!quoteIds.includes(c.quoteId)) quoteIds.push(c.quoteId);
    const key = `${c.fromCurrency}->${c.toCurrency}`;
    let entry = pairs.get(key);
    if (entry === undefined) {
      entry = {
        fromCurrency: c.fromCurrency,
        toCurrency: c.toCurrency,
        conversionCount: 0,
        sourceMinorUnits: 0,
        grossMinorUnits: 0,
        spreadMinorUnits: 0,
        netMinorUnits: 0,
        reconciled: true,
      };
      pairs.set(key, entry);
    }
    entry.conversionCount += 1;
    entry.sourceMinorUnits += c.sourceMinorUnits;
    entry.grossMinorUnits += c.grossMinorUnits;
    entry.spreadMinorUnits += c.spreadMinorUnits;
    entry.netMinorUnits += c.netMinorUnits;
    entry.reconciled =
      entry.grossMinorUnits ===
      entry.spreadMinorUnits + entry.netMinorUnits;
  }
  const pairList = [...pairs.values()];
  return {
    conversionCount: conversions.length,
    quoteIds,
    pairs: pairList,
    reconciled: pairList.every((p) => p.reconciled),
  };
}

/** Render one conversion as a plain webhook payload object. */
export function fxWebhookPayload(
  conversion: FxConversion,
  escrowId: string
): FxWebhookPayload {
  if (typeof escrowId !== "string" || escrowId.length === 0) {
    fail("webhook payload", "escrowId must be a non-empty string");
  }
  return {
    event: "escrow.fx_payout_conversion",
    escrowId,
    quoteId: conversion.quoteId,
    fromCurrency: conversion.fromCurrency,
    toCurrency: conversion.toCurrency,
    rateNumerator: conversion.rateNumerator,
    rateDenominator: conversion.rateDenominator,
    spreadBps: conversion.spreadBps,
    sourceMinorUnits: conversion.sourceMinorUnits,
    grossMinorUnits: conversion.grossMinorUnits,
    spreadMinorUnits: conversion.spreadMinorUnits,
    netMinorUnits: conversion.netMinorUnits,
    at: new Date(conversion.atMs).toISOString(),
    quoteExpiresAt: new Date(conversion.expiresAtMs).toISOString(),
  };
}
