import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  convertFxPayout,
  createFxQuote,
  DuplicatePayoutBatchError,
  openPayoutBatchLedger,
  payoutFromFxConversion,
  verifyBatchFile,
} from "../src/index.js";
import type { BatchablePayout } from "../src/index.js";

const T0 = Date.parse("2026-12-29T08:00:00.000Z");

function payout(
  payoutId: string,
  amountMinorUnits: number,
  overrides: Partial<BatchablePayout> = {}
): BatchablePayout {
  return {
    payoutId,
    beneficiaryRef: `ben-${payoutId}`,
    amountMinorUnits,
    currency: "USD",
    status: "released",
    ...overrides,
  };
}

test("worked example: control totals, deterministic order, checksum", () => {
  const ledger = openPayoutBatchLedger();
  const batch = ledger.assembleBatch({
    batchId: "batch-2026-12-29-a",
    currency: "USD",
    atMs: T0,
    payouts: [payout("pay-3", 2_500), payout("pay-1", 10_000), payout("pay-2", 7_500)],
  });
  assert.deepEqual(batch.controlTotals, { itemCount: 3, totalMinorUnits: 20_000 });
  // Detail order is payout-id order, not input order.
  assert.deepEqual(
    batch.payouts.map((p) => p.payoutId),
    ["pay-1", "pay-2", "pay-3"]
  );
  const file = ledger.renderBatchFile("batch-2026-12-29-a");
  const lines = file.content.trimEnd().split("\n");
  assert.equal(lines.length, 5); // header + 3 details + trailer
  assert.equal(lines[0], "HDR|batch-2026-12-29-a|USD|2026-12-29T08:00:00.000Z|3|20000");
  assert.equal(lines[1], "DTL|1|pay-1|ben-pay-1|10000|USD");
  assert.equal(lines[3], "DTL|3|pay-3|ben-pay-3|2500|USD");
  // Checksum recomputes independently over header + details.
  const expected = createHash("sha256")
    .update(lines.slice(0, 4).join("\n"), "utf8")
    .digest("hex");
  assert.equal(file.checksumSha256, expected);
  assert.equal(lines[4], `TRL|batch-2026-12-29-a|3|20000|${expected}`);
  const verified = verifyBatchFile(file.content);
  assert.deepEqual(verified.controlTotals, { itemCount: 3, totalMinorUnits: 20_000 });
  assert.deepEqual(verified.payoutIds, ["pay-1", "pay-2", "pay-3"]);
  assert.equal(verified.checksumSha256, expected);
});

test("duplicate guard: re-selecting a batched payout fails closed, named", () => {
  const ledger = openPayoutBatchLedger();
  ledger.assembleBatch({
    batchId: "b1",
    currency: "USD",
    atMs: T0,
    payouts: [payout("pay-1", 10_000)],
  });
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "b2",
        currency: "USD",
        atMs: T0,
        payouts: [payout("pay-1", 10_000)],
      }),
    (err: unknown) => {
      assert.ok(err instanceof DuplicatePayoutBatchError);
      assert.equal(err.code, "DUPLICATE_PAYOUT_BATCH");
      assert.equal(err.payoutId, "pay-1");
      assert.equal(err.existingBatchId, "b1");
      assert.equal(err.existingStatus, "batched");
      return true;
    }
  );
  // A refused batch leaves the ledger untouched: b2 never existed.
  assert.throws(() => ledger.renderBatchFile("b2"), /unknown batch "b2"/);
  // Accepted payouts stay guarded forever.
  ledger.reconcileBankReturns("b1", [{ payoutId: "pay-1", outcome: "accepted" }], {
    atMs: T0 + 1,
  });
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "b3",
        currency: "USD",
        atMs: T0,
        payouts: [payout("pay-1", 10_000)],
      }),
    /DUPLICATE_PAYOUT_BATCH.*already accepted in batch "b1"/
  );
});

test("assembly guards: currency, status, limits, duplicates in one batch", () => {
  const ledger = openPayoutBatchLedger({ maxBatchItems: 2, maxBatchTotalMinorUnits: 15_000 });
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "g1",
        currency: "USD",
        payouts: [payout("pay-1", 100, { currency: "EUR" })],
      }),
    /payout "pay-1" is EUR but the batch is USD; mixed-currency batches are refused/
  );
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "g2",
        currency: "USD",
        payouts: [payout("pay-1", 100, { status: "held" as never })],
      }),
    /only released payouts may enter a batch file/
  );
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "g3",
        currency: "USD",
        payouts: [payout("pay-1", 100), payout("pay-2", 100), payout("pay-3", 100)],
      }),
    /over the limit of 2/
  );
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "g4",
        currency: "USD",
        payouts: [payout("pay-1", 10_000), payout("pay-2", 10_000)],
      }),
    /total 20000 exceeds the limit of 15000/
  );
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "g5",
        currency: "USD",
        payouts: [payout("pay-1", 100), payout("pay-1", 200)],
      }),
    /appears twice in batch "g5"/
  );
  assert.throws(
    () => ledger.assembleBatch({ batchId: "g6", currency: "USD", payouts: [] }),
    /payouts must be a non-empty array/
  );
});

test("beneficiary minimization: ref shape and unknown fields refused", () => {
  const ledger = openPayoutBatchLedger();
  for (const bad of ["ben|pay", "ben pay", "", "x".repeat(65)]) {
    assert.throws(
      () =>
        ledger.assembleBatch({
          batchId: `m-${bad.length}`,
          currency: "USD",
          payouts: [payout("pay-1", 100, { beneficiaryRef: bad })],
        }),
      /beneficiaryRef for payout "pay-1" must be an opaque reference/
    );
  }
  assert.throws(
    () =>
      ledger.assembleBatch({
        batchId: "m9",
        currency: "USD",
        payouts: [{ ...payout("pay-1", 100), iban: "DE89" } as never],
      }),
    /unknown option "iban"/
  );
});

test("bank returns: accepted terminal, returned mapped, pending listed", () => {
  const ledger = openPayoutBatchLedger();
  ledger.assembleBatch({
    batchId: "b1",
    currency: "USD",
    atMs: T0,
    payouts: [payout("pay-1", 10_000), payout("pay-2", 7_500), payout("pay-3", 2_500)],
  });
  const result = ledger.reconcileBankReturns(
    "b1",
    [
      { payoutId: "pay-1", outcome: "accepted" },
      { payoutId: "pay-2", outcome: "returned", returnCode: "AC04" },
    ],
    { atMs: T0 + 60_000 }
  );
  assert.deepEqual(result.acceptedPayoutIds, ["pay-1"]);
  assert.deepEqual(result.returnedPayoutIds, ["pay-2"]);
  assert.deepEqual(result.pendingPayoutIds, ["pay-3"]);
  const returned = ledger.payoutStatus("pay-2");
  assert.equal(returned?.status, "returned");
  assert.equal(returned?.returnCode, "AC04");
  assert.equal(returned?.returnReason, "account closed");
  // A settled outcome cannot be overwritten by a second answer.
  assert.throws(
    () =>
      ledger.reconcileBankReturns("b1", [{ payoutId: "pay-1", outcome: "accepted" }]),
    /already accepted; a bank answer cannot overwrite/
  );
});

test("bank return guards: unknown code, wrong batch, code on accepted", () => {
  const ledger = openPayoutBatchLedger();
  ledger.assembleBatch({
    batchId: "b1",
    currency: "USD",
    atMs: T0,
    payouts: [payout("pay-1", 10_000), payout("pay-2", 7_500)],
  });
  assert.throws(
    () =>
      ledger.reconcileBankReturns("b1", [
        { payoutId: "pay-1", outcome: "returned", returnCode: "ZZ99" },
      ]),
    /unknown return code "ZZ99"/
  );
  assert.throws(
    () =>
      ledger.reconcileBankReturns("b1", [
        { payoutId: "pay-9", outcome: "accepted" },
      ]),
    /payout "pay-9" is not in batch "b1"/
  );
  assert.throws(
    () =>
      ledger.reconcileBankReturns("b1", [
        { payoutId: "pay-1", outcome: "accepted", returnCode: "R01" },
      ]),
    /must not carry a returnCode/
  );
  assert.throws(
    () =>
      ledger.reconcileBankReturns("b1", [{ payoutId: "pay-1", outcome: "returned" }]),
    /unknown return code undefined/
  );
  // Nothing reconciled by the refused files.
  assert.equal(ledger.payoutStatus("pay-1")?.status, "batched");
  assert.equal(ledger.payoutStatus("pay-2")?.status, "batched");
});

test("returned payout re-batches into a new batch with a trail", () => {
  const ledger = openPayoutBatchLedger();
  ledger.assembleBatch({
    batchId: "b1",
    currency: "USD",
    atMs: T0,
    payouts: [payout("pay-1", 10_000)],
  });
  ledger.reconcileBankReturns(
    "b1",
    [{ payoutId: "pay-1", outcome: "returned", returnCode: "R03" }],
    { atMs: T0 + 1 }
  );
  const rebased = ledger.assembleBatch({
    batchId: "b2",
    currency: "USD",
    atMs: T0 + 2,
    payouts: [payout("pay-1", 10_000)],
  });
  assert.equal(rebased.payouts[0]?.status, "batched");
  assert.equal(ledger.payoutStatus("pay-1")?.batchId, "b2");
  assert.deepEqual(
    ledger.payoutHistory("pay-1").map((h) => h.kind),
    ["batched", "returned", "rebatched"]
  );
  const rebatchEntry = ledger.payoutHistory("pay-1")[2];
  assert.equal(rebatchEntry?.previousBatchId, "b1");
  assert.equal(ledger.payoutHistory("pay-1")[1]?.returnReason, "no account / unable to locate account");
});

test("verifyBatchFile catches tampered amounts and forged trailers", () => {
  const ledger = openPayoutBatchLedger();
  ledger.assembleBatch({
    batchId: "b1",
    currency: "USD",
    atMs: T0,
    payouts: [payout("pay-1", 10_000), payout("pay-2", 7_500)],
  });
  const { content } = ledger.renderBatchFile("b1");
  // Amount edited, totals left stale: control total mismatch.
  assert.throws(
    () => verifyBatchFile(content.replace("|10000|", "|90000|")),
    /control total mismatch/
  );
  // Amount and totals edited consistently: checksum still catches it.
  const forged = content
    .replace("|10000|", "|90000|")
    .replaceAll("|17500", "|97500")
    .replaceAll("17500|", "97500|");
  assert.throws(() => verifyBatchFile(forged), /checksum mismatch/);
  // Dropped detail line: count mismatch.
  const dropped = content
    .split("\n")
    .filter((line) => !line.includes("pay-2"))
    .join("\n");
  assert.throws(() => verifyBatchFile(dropped), /control total mismatch|sequence/);
  assert.throws(() => verifyBatchFile(""), /non-empty string/);
  assert.throws(() => verifyBatchFile("HDR|b1\n"), /needs a header/);
});

test("FX composition: batch amount is the converted net, target currency", () => {
  const quote = createFxQuote({
    quoteId: "fx-usd-jpy-1",
    fromCurrency: "USD",
    toCurrency: "JPY",
    rateNumerator: 14985,
    rateDenominator: 100,
    spreadBps: 50,
    expiresAtMs: T0 + 60_000,
  });
  const conversion = convertFxPayout(quote, 10_000, { atMs: T0 });
  const batchable = payoutFromFxConversion(conversion, {
    payoutId: "pay-fx-1",
    beneficiaryRef: "ben-tokyo",
    escrowId: "esc-1",
  });
  assert.equal(batchable.amountMinorUnits, conversion.netMinorUnits); // 14910, not gross 14985
  assert.equal(batchable.currency, "JPY");
  const ledger = openPayoutBatchLedger();
  const batch = ledger.assembleBatch({
    batchId: "b-jpy",
    currency: "JPY",
    atMs: T0,
    payouts: [batchable],
  });
  assert.deepEqual(batch.controlTotals, { itemCount: 1, totalMinorUnits: 14_910 });
  // The same payout cannot enter a USD batch (currency pinned to target).
  const other = openPayoutBatchLedger();
  assert.throws(
    () =>
      other.assembleBatch({ batchId: "b-usd", currency: "USD", payouts: [batchable] }),
    /is JPY but the batch is USD/
  );
});
