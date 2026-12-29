/**
 * Bank payout batch files with control totals (backlog #1934).
 *
 * Released escrow payouts do not reach a bank one at a time;
 * payment operations group them into a batch file, and the
 * bank answers per item. This module is that layer:
 *
 * - `PayoutBatchLedger.assembleBatch` groups released payouts
 *   into one batch. A payout already in a live batch (or
 *   already accepted by the bank) can never be selected
 *   again: re-selection fails closed with
 *   `DuplicatePayoutBatchError` (`code:
 *   "DUPLICATE_PAYOUT_BATCH"`) naming the payout and the
 *   batch that already holds it — the duplicate-payment
 *   guard. Batch size and total limits, single-currency
 *   batches, and released-only selection are all fail-closed
 *   and named.
 * - `renderBatchFile` renders a deterministic delimited file:
 *   one header line, one detail line per payout in payout-id
 *   order, and one trailer line carrying the control totals
 *   (item count and total minor units) plus a SHA-256
 *   checksum over the header and detail lines.
 *   `verifyBatchFile` re-parses a rendered file and recomputes
 *   every control total and the checksum, so a tampered
 *   amount, a dropped line, or a forged trailer is a named
 *   refusal, never a silent pass.
 * - `reconcileBankReturns` writes the bank's per-item answer
 *   back: `accepted` is terminal, `returned` carries a return
 *   reason code mapped to a named reason (unknown codes fail
 *   closed). A returned payout may be re-batched, but only
 *   into a new batch, and its history keeps the return and
 *   re-batch trail.
 * - Composition order is pinned: split first, convert each
 *   leg (#1924), then batch the converted net.
 *   `payoutFromFxConversion` builds a batchable payout whose
 *   amount is the conversion's `netMinorUnits` in the target
 *   currency — gross and spread never enter a batch file.
 *
 * Beneficiary information is minimized by construction: a
 * payout carries only an opaque `beneficiaryRef` (short,
 * restricted charset). Account numbers, IBANs, and names are
 * not accepted fields — the bank-side mapping from ref to
 * account stays outside this engine and outside the file.
 *
 * Honesty notes: the file format is a generic delimited
 * sample defined here, not NACHA, SEPA pain.001, or any
 * bank's proprietary specification, and the return codes are
 * a small illustrative subset, not a complete bank code
 * table. This module does not transmit files to a bank, hold
 * bank credentials, or move money; the caller owns delivery,
 * bank enrollment, and confirming the real format and codes
 * with their bank. The ledger is in-memory state: persist
 * batch and payout history across restarts, or a restart
 * forgets which payouts were already batched and the
 * duplicate guard has nothing to check against.
 */

import { createHash } from "node:crypto";
import type { FxConversion } from "./fxPayout.js";

/** Longest accepted batch / payout identifier. */
export const MAX_PAYOUT_BATCH_ID_LENGTH = 128;
/** Longest accepted opaque beneficiary reference. */
export const MAX_BENEFICIARY_REF_LENGTH = 64;
/** Default per-batch item cap when config does not set one. */
export const DEFAULT_MAX_BATCH_ITEMS = 10_000;

/**
 * Illustrative bank return reason codes mapped to named
 * reasons. A subset for reconciliation shape, not a complete
 * bank code table; unknown codes fail closed.
 */
export const BANK_RETURN_REASONS: Readonly<Record<string, string>> =
  Object.freeze({
    R01: "insufficient funds",
    R03: "no account / unable to locate account",
    R04: "invalid account number",
    R08: "payment stopped",
    AC04: "account closed",
    AC06: "account blocked",
    MD01: "no mandate",
    MS02: "refused by beneficiary",
  });

/** Lifecycle of one payout inside the batch ledger. */
export type BatchedPayoutStatus =
  | "batched"
  | "accepted"
  | "returned";

/** One released payout offered for batching. */
export interface BatchablePayout {
  payoutId: string;
  /** Opaque beneficiary reference; never an account number. */
  beneficiaryRef: string;
  /** Amount in integer minor units of `currency`. */
  amountMinorUnits: number;
  currency: string;
  /** Only released payouts may enter a batch file. */
  status: "released";
  /** Optional escrow this payout came from, echoed for ops. */
  escrowId?: string;
}

/** Input for {@link PayoutBatchLedger.assembleBatch}. */
export interface AssembleBatchInput {
  batchId: string;
  currency: string;
  payouts: BatchablePayout[];
  /** Assembly time, epoch ms; defaults to `Date.now()`. */
  atMs?: number;
}

/** Ledger configuration. */
export interface PayoutBatchConfig {
  maxBatchItems?: number;
  maxBatchTotalMinorUnits?: number;
}

/** One payout as held by a batch, with its bank outcome. */
export interface BatchedPayout {
  payoutId: string;
  beneficiaryRef: string;
  amountMinorUnits: number;
  currency: string;
  escrowId?: string;
  status: BatchedPayoutStatus;
  batchId: string;
  returnCode?: string;
  returnReason?: string;
}

/** Control totals recomputed from the detail lines. */
export interface BatchControlTotals {
  itemCount: number;
  totalMinorUnits: number;
}

/** A batch and its control totals. */
export interface PayoutBatch {
  batchId: string;
  currency: string;
  createdAtMs: number;
  payouts: BatchedPayout[];
  controlTotals: BatchControlTotals;
}

/** A rendered batch file plus its verification data. */
export interface RenderedBatchFile {
  batchId: string;
  currency: string;
  content: string;
  controlTotals: BatchControlTotals;
  /** SHA-256 over header + detail lines, carried in trailer. */
  checksumSha256: string;
}

/** Result of {@link verifyBatchFile}. */
export interface VerifiedBatchFile {
  batchId: string;
  currency: string;
  controlTotals: BatchControlTotals;
  checksumSha256: string;
  payoutIds: string[];
}

/** One bank answer for one payout. */
export interface BankReturnEntry {
  payoutId: string;
  outcome: "accepted" | "returned";
  /** Required for `returned`, forbidden for `accepted`. */
  returnCode?: string;
}

/** Outcome of reconciling a set of bank answers. */
export interface BankReturnReconciliation {
  batchId: string;
  acceptedPayoutIds: string[];
  returnedPayoutIds: string[];
  /** Payouts in the batch the bank has not answered yet. */
  pendingPayoutIds: string[];
}

/** One entry in a payout's batch history trail. */
export interface PayoutBatchHistoryEntry {
  kind: "batched" | "accepted" | "returned" | "rebatched";
  batchId: string;
  atMs: number;
  returnCode?: string;
  returnReason?: string;
  /** For `rebatched`: the batch the payout returned from. */
  previousBatchId?: string;
}

/**
 * Thrown when a payout that is already batched or already
 * accepted is selected for another batch. This is the
 * duplicate-payment guard: fail closed, named, before any
 * file is rendered.
 */
export class DuplicatePayoutBatchError extends Error {
  readonly code = "DUPLICATE_PAYOUT_BATCH" as const;
  readonly payoutId: string;
  readonly existingBatchId: string;
  readonly existingStatus: BatchedPayoutStatus;
  constructor(
    payoutId: string,
    existingBatchId: string,
    existingStatus: BatchedPayoutStatus
  ) {
    super(
      `DUPLICATE_PAYOUT_BATCH: payout "${payoutId}" is already ${existingStatus} in batch "${existingBatchId}" and cannot be batched again`
    );
    this.name = "DuplicatePayoutBatchError";
    this.payoutId = payoutId;
    this.existingBatchId = existingBatchId;
    this.existingStatus = existingStatus;
  }
}

const CONFIG_FIELDS = new Set(["maxBatchItems", "maxBatchTotalMinorUnits"]);
const ASSEMBLE_FIELDS = new Set(["batchId", "currency", "payouts", "atMs"]);
const PAYOUT_FIELDS = new Set([
  "payoutId",
  "beneficiaryRef",
  "amountMinorUnits",
  "currency",
  "status",
  "escrowId",
]);
const RETURN_FIELDS = new Set(["payoutId", "outcome", "returnCode"]);
const FX_PAYOUT_FIELDS = new Set(["payoutId", "beneficiaryRef", "escrowId"]);
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function fail(where: string, message: string): never {
  throw new Error(`invalid payout batch ${where}: ${message}`);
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

function assertId(value: unknown, field: string, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(where, `${field} must be a non-empty string, got ${JSON.stringify(value)}`);
  }
  if ((value as string).length > MAX_PAYOUT_BATCH_ID_LENGTH) {
    fail(where, `${field} must be at most ${MAX_PAYOUT_BATCH_ID_LENGTH} characters`);
  }
  if (!REF_PATTERN.test(value as string)) {
    fail(
      where,
      `${field} must match ${REF_PATTERN.source} (no delimiters or whitespace), got ${JSON.stringify(value)}`
    );
  }
  return value as string;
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

function assertAtMs(value: unknown, where: string): number {
  const atMs = value === undefined ? Date.now() : value;
  if (typeof atMs !== "number" || !Number.isSafeInteger(atMs)) {
    fail(where, `atMs must be an integer epoch ms, got ${String(atMs)}`);
  }
  return atMs as number;
}

function validatePayout(raw: unknown, batchCurrency: string): BatchablePayout {
  const record = assertPlainObject(raw, "payout", PAYOUT_FIELDS);
  const payoutId = assertId(record.payoutId, "payoutId", "payout");
  const beneficiaryRef = record.beneficiaryRef;
  if (
    typeof beneficiaryRef !== "string" ||
    beneficiaryRef.length === 0 ||
    beneficiaryRef.length > MAX_BENEFICIARY_REF_LENGTH ||
    !REF_PATTERN.test(beneficiaryRef)
  ) {
    fail(
      "payout",
      `beneficiaryRef for payout "${payoutId}" must be an opaque reference of at most ${MAX_BENEFICIARY_REF_LENGTH} characters matching ${REF_PATTERN.source}; account numbers and names do not belong in a batch file`
    );
  }
  const amount = record.amountMinorUnits;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) {
    fail(
      "payout",
      `amountMinorUnits for payout "${payoutId}" must be a positive safe integer, got ${String(amount)}`
    );
  }
  const currency = assertCurrency(record.currency, "currency", "payout");
  if (currency !== batchCurrency) {
    fail(
      "payout",
      `payout "${payoutId}" is ${currency} but the batch is ${batchCurrency}; mixed-currency batches are refused`
    );
  }
  if (record.status !== "released") {
    fail(
      "payout",
      `payout "${payoutId}" has status ${JSON.stringify(record.status)}; only released payouts may enter a batch file`
    );
  }
  const payout: BatchablePayout = {
    payoutId,
    beneficiaryRef: beneficiaryRef as string,
    amountMinorUnits: amount as number,
    currency,
    status: "released",
  };
  if (record.escrowId !== undefined) {
    payout.escrowId = assertId(record.escrowId, "escrowId", "payout");
  }
  return payout;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function controlTotalsOf(payouts: readonly BatchedPayout[]): BatchControlTotals {
  let total = 0;
  for (const payout of payouts) {
    total += payout.amountMinorUnits;
    if (!Number.isSafeInteger(total)) {
      fail("control totals", "batch total exceeds Number.MAX_SAFE_INTEGER");
    }
  }
  return { itemCount: payouts.length, totalMinorUnits: total };
}

/**
 * In-memory ledger of payout batches. One ledger owns the
 * duplicate guard: a payout id known here as batched or
 * accepted can never enter another batch.
 */
export class PayoutBatchLedger {
  readonly #maxBatchItems: number;
  readonly #maxBatchTotalMinorUnits: number | undefined;
  readonly #batches = new Map<string, PayoutBatch>();
  readonly #payouts = new Map<string, BatchedPayout>();
  readonly #history = new Map<string, PayoutBatchHistoryEntry[]>();

  constructor(config: PayoutBatchConfig = {}) {
    const record = assertPlainObject(config, "config", CONFIG_FIELDS);
    const maxItems =
      record.maxBatchItems === undefined
        ? DEFAULT_MAX_BATCH_ITEMS
        : record.maxBatchItems;
    if (
      typeof maxItems !== "number" ||
      !Number.isSafeInteger(maxItems) ||
      maxItems <= 0
    ) {
      fail("config", `maxBatchItems must be a positive safe integer, got ${String(maxItems)}`);
    }
    this.#maxBatchItems = maxItems as number;
    if (record.maxBatchTotalMinorUnits !== undefined) {
      const maxTotal = record.maxBatchTotalMinorUnits;
      if (
        typeof maxTotal !== "number" ||
        !Number.isSafeInteger(maxTotal) ||
        maxTotal <= 0
      ) {
        fail(
          "config",
          `maxBatchTotalMinorUnits must be a positive safe integer, got ${String(maxTotal)}`
        );
      }
      this.#maxBatchTotalMinorUnits = maxTotal as number;
    }
  }

  /**
   * Group released payouts into a new batch. Every guard is
   * checked before anything is recorded, so a refused batch
   * leaves the ledger untouched.
   */
  assembleBatch(input: AssembleBatchInput): PayoutBatch {
    const record = assertPlainObject(input, "assemble", ASSEMBLE_FIELDS);
    const batchId = assertId(record.batchId, "batchId", "assemble");
    if (this.#batches.has(batchId)) {
      fail("assemble", `batch "${batchId}" already exists; batches are immutable, use a new batchId`);
    }
    const currency = assertCurrency(record.currency, "currency", "assemble");
    const atMs = assertAtMs(record.atMs, "assemble");
    if (!Array.isArray(record.payouts) || record.payouts.length === 0) {
      fail("assemble", "payouts must be a non-empty array");
    }
    if (record.payouts.length > this.#maxBatchItems) {
      fail(
        "assemble",
        `batch "${batchId}" has ${record.payouts.length} payouts, over the limit of ${this.#maxBatchItems}`
      );
    }
    const validated = record.payouts.map((raw) => validatePayout(raw, currency));
    const seen = new Set<string>();
    for (const payout of validated) {
      if (seen.has(payout.payoutId)) {
        fail(
          "assemble",
          `payout "${payout.payoutId}" appears twice in batch "${batchId}"`
        );
      }
      seen.add(payout.payoutId);
      const existing = this.#payouts.get(payout.payoutId);
      if (existing !== undefined && existing.status !== "returned") {
        throw new DuplicatePayoutBatchError(
          payout.payoutId,
          existing.batchId,
          existing.status
        );
      }
    }
    // Deterministic detail order: payout id, ascending.
    const sorted = [...validated].sort((a, b) =>
      a.payoutId < b.payoutId ? -1 : a.payoutId > b.payoutId ? 1 : 0
    );
    const batched: BatchedPayout[] = sorted.map((payout) => {
      const entry: BatchedPayout = {
        payoutId: payout.payoutId,
        beneficiaryRef: payout.beneficiaryRef,
        amountMinorUnits: payout.amountMinorUnits,
        currency: payout.currency,
        status: "batched",
        batchId,
      };
      if (payout.escrowId !== undefined) entry.escrowId = payout.escrowId;
      return entry;
    });
    const totals = controlTotalsOf(batched);
    if (
      this.#maxBatchTotalMinorUnits !== undefined &&
      totals.totalMinorUnits > this.#maxBatchTotalMinorUnits
    ) {
      fail(
        "assemble",
        `batch "${batchId}" total ${totals.totalMinorUnits} exceeds the limit of ${this.#maxBatchTotalMinorUnits} minor units`
      );
    }
    const batch: PayoutBatch = {
      batchId,
      currency,
      createdAtMs: atMs,
      payouts: batched,
      controlTotals: totals,
    };
    this.#batches.set(batchId, batch);
    for (const entry of batched) {
      const previous = this.#payouts.get(entry.payoutId);
      this.#payouts.set(entry.payoutId, entry);
      const trail = this.#history.get(entry.payoutId) ?? [];
      if (previous !== undefined && previous.status === "returned") {
        trail.push({
          kind: "rebatched",
          batchId,
          atMs,
          previousBatchId: previous.batchId,
        });
      } else {
        trail.push({ kind: "batched", batchId, atMs });
      }
      this.#history.set(entry.payoutId, trail);
    }
    return batch;
  }

  /** Render a batch as the delimited batch file. */
  renderBatchFile(batchId: string): RenderedBatchFile {
    const batch = this.#requireBatch(batchId);
    const totals = controlTotalsOf(batch.payouts);
    const header = [
      "HDR",
      batch.batchId,
      batch.currency,
      new Date(batch.createdAtMs).toISOString(),
      String(totals.itemCount),
      String(totals.totalMinorUnits),
    ].join("|");
    const details = batch.payouts.map((payout, index) =>
      [
        "DTL",
        String(index + 1),
        payout.payoutId,
        payout.beneficiaryRef,
        String(payout.amountMinorUnits),
        payout.currency,
      ].join("|")
    );
    const checksumSha256 = sha256([header, ...details].join("\n"));
    const trailer = [
      "TRL",
      batch.batchId,
      String(totals.itemCount),
      String(totals.totalMinorUnits),
      checksumSha256,
    ].join("|");
    return {
      batchId: batch.batchId,
      currency: batch.currency,
      content: [header, ...details, trailer].join("\n") + "\n",
      controlTotals: totals,
      checksumSha256,
    };
  }

  /**
   * Write bank answers back onto a batch. All entries are
   * validated before any status changes, so a bad return file
   * reconciles nothing rather than half the batch.
   */
  reconcileBankReturns(
    batchId: string,
    returns: BankReturnEntry[],
    options: { atMs?: number } = {}
  ): BankReturnReconciliation {
    const batch = this.#requireBatch(batchId);
    const atMs = assertAtMs(
      assertPlainObject(options, "reconcile options", new Set(["atMs"])).atMs,
      "reconcile"
    );
    if (!Array.isArray(returns) || returns.length === 0) {
      fail("reconcile", "returns must be a non-empty array");
    }
    const byId = new Map(batch.payouts.map((p) => [p.payoutId, p]));
    const seen = new Set<string>();
    const planned: { payout: BatchedPayout; entry: BankReturnEntry }[] = [];
    for (const raw of returns) {
      const record = assertPlainObject(raw, "return", RETURN_FIELDS);
      const payoutId = assertId(record.payoutId, "payoutId", "return");
      if (seen.has(payoutId)) {
        fail("reconcile", `payout "${payoutId}" is answered twice in one return file`);
      }
      seen.add(payoutId);
      const payout = byId.get(payoutId);
      if (payout === undefined) {
        fail(
          "reconcile",
          `payout "${payoutId}" is not in batch "${batchId}"; bank answers reconcile only against their own batch`
        );
      }
      if (payout.status !== "batched") {
        fail(
          "reconcile",
          `payout "${payoutId}" is already ${payout.status}; a bank answer cannot overwrite a settled outcome`
        );
      }
      if (record.outcome === "accepted") {
        if (record.returnCode !== undefined) {
          fail("reconcile", `accepted payout "${payoutId}" must not carry a returnCode`);
        }
      } else if (record.outcome === "returned") {
        const code = record.returnCode;
        if (typeof code !== "string" || BANK_RETURN_REASONS[code] === undefined) {
          fail(
            "reconcile",
            `returned payout "${payoutId}" carries unknown return code ${JSON.stringify(code)}; known codes: ${Object.keys(BANK_RETURN_REASONS).join(", ")}`
          );
        }
      } else {
        fail(
          "reconcile",
          `outcome for payout "${payoutId}" must be "accepted" or "returned", got ${JSON.stringify(record.outcome)}`
        );
      }
      planned.push({ payout, entry: raw as BankReturnEntry });
    }
    const acceptedPayoutIds: string[] = [];
    const returnedPayoutIds: string[] = [];
    for (const { payout, entry } of planned) {
      const trail = this.#history.get(payout.payoutId) ?? [];
      if (entry.outcome === "accepted") {
        payout.status = "accepted";
        acceptedPayoutIds.push(payout.payoutId);
        trail.push({ kind: "accepted", batchId, atMs });
      } else {
        const returnCode = entry.returnCode as string;
        const returnReason = BANK_RETURN_REASONS[returnCode] as string;
        payout.status = "returned";
        payout.returnCode = returnCode;
        payout.returnReason = returnReason;
        returnedPayoutIds.push(payout.payoutId);
        trail.push({
          kind: "returned",
          batchId,
          atMs,
          returnCode,
          returnReason,
        });
      }
      this.#history.set(payout.payoutId, trail);
    }
    return {
      batchId,
      acceptedPayoutIds,
      returnedPayoutIds,
      pendingPayoutIds: batch.payouts
        .filter((p) => p.status === "batched")
        .map((p) => p.payoutId),
    };
  }

  /** Current ledger view of one payout, if known. */
  payoutStatus(payoutId: string): BatchedPayout | undefined {
    return this.#payouts.get(payoutId);
  }

  /** Batch history trail for one payout, oldest first. */
  payoutHistory(payoutId: string): PayoutBatchHistoryEntry[] {
    return [...(this.#history.get(payoutId) ?? [])];
  }

  #requireBatch(batchId: string): PayoutBatch {
    const id = assertId(batchId, "batchId", "lookup");
    const batch = this.#batches.get(id);
    if (batch === undefined) fail("lookup", `unknown batch "${id}"`);
    return batch as PayoutBatch;
  }
}

/** Open a payout batch ledger. */
export function openPayoutBatchLedger(
  config: PayoutBatchConfig = {}
): PayoutBatchLedger {
  return new PayoutBatchLedger(config);
}

/**
 * Build a batchable payout from an FX conversion. Composition
 * order pinned: the batch amount is the converted net in the
 * target currency, never gross.
 */
export function payoutFromFxConversion(
  conversion: FxConversion,
  options: { payoutId: string; beneficiaryRef: string; escrowId?: string }
): BatchablePayout {
  const record = assertPlainObject(options, "fx payout", FX_PAYOUT_FIELDS);
  if (
    conversion === null ||
    typeof conversion !== "object" ||
    !Number.isSafeInteger(conversion.netMinorUnits) ||
    conversion.netMinorUnits <= 0
  ) {
    fail(
      "fx payout",
      `conversion netMinorUnits must be a positive safe integer, got ${String(conversion?.netMinorUnits)}`
    );
  }
  const payout: BatchablePayout = {
    payoutId: assertId(record.payoutId, "payoutId", "fx payout"),
    beneficiaryRef: record.beneficiaryRef as string,
    amountMinorUnits: conversion.netMinorUnits,
    currency: assertCurrency(conversion.toCurrency, "toCurrency", "fx payout"),
    status: "released",
  };
  if (record.escrowId !== undefined) {
    payout.escrowId = assertId(record.escrowId, "escrowId", "fx payout");
  }
  // Reuse the payout guards (beneficiaryRef shape included).
  return validatePayout(payout, payout.currency);
}

/**
 * Re-parse a rendered batch file and recompute its control
 * totals and checksum. Any mismatch is a named refusal.
 */
export function verifyBatchFile(content: string): VerifiedBatchFile {
  if (typeof content !== "string" || content.length === 0) {
    fail("verify", "content must be a non-empty string");
  }
  const lines = content.endsWith("\n")
    ? content.slice(0, -1).split("\n")
    : content.split("\n");
  if (lines.length < 3) {
    fail("verify", "a batch file needs a header, at least one detail, and a trailer");
  }
  const header = (lines[0] as string).split("|");
  const trailer = (lines[lines.length - 1] as string).split("|");
  const detailLines = lines.slice(1, -1);
  if (header.length !== 6 || header[0] !== "HDR") {
    fail("verify", `malformed header line: ${JSON.stringify(lines[0])}`);
  }
  if (trailer.length !== 5 || trailer[0] !== "TRL") {
    fail("verify", `malformed trailer line: ${JSON.stringify(lines[lines.length - 1])}`);
  }
  const batchId = header[1] as string;
  const currency = assertCurrency(header[2], "currency", "verify");
  if (trailer[1] !== batchId) {
    fail("verify", `trailer batch "${trailer[1]}" does not match header batch "${batchId}"`);
  }
  const payoutIds: string[] = [];
  let total = 0;
  detailLines.forEach((line, index) => {
    const fields = line.split("|");
    if (fields.length !== 6 || fields[0] !== "DTL") {
      fail("verify", `malformed detail line ${index + 1}: ${JSON.stringify(line)}`);
    }
    if (fields[1] !== String(index + 1)) {
      fail("verify", `detail line ${index + 1} carries sequence ${JSON.stringify(fields[1])}`);
    }
    if (fields[5] !== currency) {
      fail(
        "verify",
        `detail line ${index + 1} is ${fields[5]} but the batch is ${currency}`
      );
    }
    const amount = Number(fields[4]);
    if (!Number.isSafeInteger(amount) || amount <= 0 || String(amount) !== fields[4]) {
      fail("verify", `detail line ${index + 1} amount ${JSON.stringify(fields[4])} is not a positive integer`);
    }
    total += amount;
    payoutIds.push(fields[2] as string);
  });
  const totals: BatchControlTotals = {
    itemCount: detailLines.length,
    totalMinorUnits: total,
  };
  const declared: [string, string, number][] = [
    ["header itemCount", header[4] as string, totals.itemCount],
    ["header totalMinorUnits", header[5] as string, totals.totalMinorUnits],
    ["trailer itemCount", trailer[2] as string, totals.itemCount],
    ["trailer totalMinorUnits", trailer[3] as string, totals.totalMinorUnits],
  ];
  for (const [label, raw, recomputed] of declared) {
    if (raw !== String(recomputed)) {
      fail(
        "verify",
        `control total mismatch: ${label} declares ${raw} but detail lines recompute to ${recomputed}`
      );
    }
  }
  const checksumSha256 = sha256(lines.slice(0, -1).join("\n"));
  if (trailer[4] !== checksumSha256) {
    fail(
      "verify",
      `checksum mismatch: trailer declares ${trailer[4]} but header + detail lines recompute to ${checksumSha256}`
    );
  }
  return { batchId, currency, controlTotals: totals, checksumSha256, payoutIds };
}
