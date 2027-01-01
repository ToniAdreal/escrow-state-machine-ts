import assert from "node:assert/strict";
import test from "node:test";
import {
  checkConfirmationOfPayee,
  checkPayeeBatch,
  decidePayeePayout,
  normalizePayeeName,
  openPayeeCheckLedger,
  payeeNameMatchScore,
  verifyPayeeCheckAuditLog,
  PayeeCheckConflictError,
} from "../src/index.js";

const T0 = Date.parse("2027-01-01T00:00:00.000Z");

test("confirmation of payee: normalization folds case, accents, suffixes, middle initials", () => {
  assert.equal(normalizePayeeName("  José   García "), "jose garcia");
  assert.equal(normalizePayeeName("Acme Holdings Ltd"), "acme");
  assert.equal(normalizePayeeName("The Acme Group"), "acme");
  assert.equal(normalizePayeeName("John A. Smith"), "john smith");
  assert.equal(normalizePayeeName("O'Brien, Mary"), "obrien mary");
  assert.equal(normalizePayeeName("Smith & Co"), "smith");
});

test("confirmation of payee: exact normalized names match and proceed", () => {
  const result = checkConfirmationOfPayee({
    providedName: "ACME LIMITED",
    accountName: "Acme Ltd",
    expectedAccountType: "business",
    accountType: "business",
  });
  assert.equal(result.outcome, "match");
  assert.equal(result.score, 1);
  assert.equal(result.recommendedAction, "proceed");
  assert.equal(result.displayAccountName, null);
});

test("confirmation of payee: initial for first name is a close match that reveals the name on file", () => {
  const result = checkConfirmationOfPayee({
    providedName: "J Smith",
    accountName: "John Smith",
  });
  assert.equal(result.outcome, "close_match");
  assert.equal(result.score, 0.925);
  assert.equal(result.displayAccountName, "John Smith");
  assert.equal(result.recommendedAction, "warn_and_confirm");
});

test("confirmation of payee: diminutive and typo score as close, unrelated name does not", () => {
  assert.equal(
    checkConfirmationOfPayee({
      providedName: "Bob Jones",
      accountName: "Robert Jones",
    }).outcome,
    "close_match"
  );
  assert.equal(
    checkConfirmationOfPayee({
      providedName: "Jonh Smith",
      accountName: "John Smith",
    }).outcome,
    "close_match"
  );
  const noMatch = checkConfirmationOfPayee({
    providedName: "Alice Brown",
    accountName: "John Smith",
  });
  assert.equal(noMatch.outcome, "no_match");
  assert.equal(noMatch.displayAccountName, null);
  assert.equal(noMatch.recommendedAction, "do_not_proceed");
});

test("confirmation of payee: account-type mismatch answers no_match without scoring", () => {
  const result = checkConfirmationOfPayee({
    providedName: "John Smith",
    accountName: "John Smith",
    expectedAccountType: "business",
    accountType: "personal",
  });
  assert.equal(result.outcome, "no_match");
  assert.equal(result.score, null);
  assert.deepEqual(result.reasons, ["account_type_mismatch"]);
});

test("confirmation of payee: account-state outcomes short-circuit the name check", () => {
  for (const [status, outcome] of [
    ["not_found", "account_not_found"],
    ["closed", "account_closed"],
    ["switched", "account_switched"],
  ] as const) {
    const result = checkConfirmationOfPayee({
      providedName: "John Smith",
      accountName: "John Smith",
      accountStatus: status,
    });
    assert.equal(result.outcome, outcome);
    assert.equal(result.score, null);
    assert.equal(result.displayAccountName, null);
  }
});

test("confirmation of payee: thresholds are configurable and validated", () => {
  const relaxed = checkConfirmationOfPayee(
    { providedName: "J Smith", accountName: "John Smith" },
    { matchThreshold: 0.9, closeMatchThreshold: 0.5 }
  );
  assert.equal(relaxed.outcome, "match");
  assert.throws(
    () =>
      checkConfirmationOfPayee(
        { providedName: "J Smith", accountName: "John Smith" },
        { matchThreshold: 0.5, closeMatchThreshold: 0.5 }
      ),
    RangeError
  );
  assert.throws(
    () =>
      checkConfirmationOfPayee(
        { providedName: "J Smith", accountName: "John Smith" },
        { matchThreshold: 1.5 }
      ),
    TypeError
  );
});

test("confirmation of payee: score is symmetric and bounded", () => {
  const ab = payeeNameMatchScore("Katherine Lee", "Kate Lee");
  const ba = payeeNameMatchScore("Kate Lee", "Katherine Lee");
  assert.equal(ab, ba);
  assert.ok(ab > 0.7 && ab < 1);
  assert.equal(payeeNameMatchScore("John Smith", "John Smith"), 1);
  assert.ok(payeeNameMatchScore("John Smith", "Zebra Quinn") < 0.3);
});

test("payee payout decision: close match warns below high value, needs override at it", () => {
  const close = checkConfirmationOfPayee({
    providedName: "J Smith",
    accountName: "John Smith",
  });
  assert.equal(
    decidePayeePayout(close, { amountMinor: 99_999 }).decision,
    "allow_with_warning"
  );
  assert.equal(
    decidePayeePayout(close, { amountMinor: 100_000 }).decision,
    "require_override"
  );
  assert.equal(
    decidePayeePayout(close, {
      amountMinor: 100_000,
      override: { by: "ops-1", reason: "beneficiary confirmed by phone" },
    }).decision,
    "allow_with_override"
  );
});

test("payee payout decision: no_match needs a two-person override under the cap", () => {
  const noMatch = checkConfirmationOfPayee({
    providedName: "Alice Brown",
    accountName: "John Smith",
  });
  assert.equal(
    decidePayeePayout(noMatch, { amountMinor: 5_000 }).decision,
    "block"
  );
  assert.equal(
    decidePayeePayout(noMatch, {
      amountMinor: 5_000,
      override: { by: "ops-1", reason: "known trading name" },
    }).decision,
    "block"
  );
  assert.equal(
    decidePayeePayout(noMatch, {
      amountMinor: 5_000,
      override: {
        by: "ops-1",
        reason: "known trading name",
        secondApprover: "ops-1",
      },
    }).decision,
    "block"
  );
  assert.equal(
    decidePayeePayout(noMatch, {
      amountMinor: 5_000,
      override: {
        by: "ops-1",
        reason: "known trading name",
        secondApprover: "ops-2",
      },
    }).decision,
    "allow_with_override"
  );
  assert.equal(
    decidePayeePayout(noMatch, {
      amountMinor: 1_000_001,
      override: {
        by: "ops-1",
        reason: "known trading name",
        secondApprover: "ops-2",
      },
    }).decision,
    "block"
  );
});

test("payee payout decision: account-state outcomes block even with an override", () => {
  const closed = checkConfirmationOfPayee({
    providedName: "John Smith",
    accountName: "John Smith",
    accountStatus: "closed",
  });
  const decision = decidePayeePayout(closed, {
    amountMinor: 100,
    override: { by: "ops-1", reason: "please", secondApprover: "ops-2" },
  });
  assert.equal(decision.decision, "block");
  assert.deepEqual(decision.reasons, [
    "account_closed",
    "override_not_permitted",
  ]);
});

test("payee batch: counts outcomes and flags a clean batch", () => {
  const batch = checkPayeeBatch([
    { providedName: "John Smith", accountName: "John Smith" },
    { providedName: "J Smith", accountName: "John Smith" },
    { providedName: "Alice Brown", accountName: "John Smith" },
    {
      providedName: "John Smith",
      accountName: "John Smith",
      accountStatus: "not_found",
    },
  ]);
  assert.equal(batch.allMatch, false);
  assert.equal(batch.counts.match, 1);
  assert.equal(batch.counts.close_match, 1);
  assert.equal(batch.counts.no_match, 1);
  assert.equal(batch.counts.account_not_found, 1);
  assert.equal(
    checkPayeeBatch([
      { providedName: "John Smith", accountName: "john smith" },
    ]).allMatch,
    true
  );
});

test("payee ledger: idempotent recording, conflict on reuse, hash chain verifies", () => {
  const ledger = openPayeeCheckLedger();
  const input = {
    checkId: "chk-1",
    beneficiaryRef: "bene-42",
    checkedAtMs: T0,
    providedName: "J Smith",
    accountName: "John Smith",
  };
  const first = ledger.recordCheck(input);
  assert.equal(first.duplicate, false);
  assert.equal(first.entry.outcome, "close_match");
  assert.equal(first.entry.seq, 1);

  const replay = ledger.recordCheck({ ...input });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.entry, first.entry);
  assert.equal(ledger.history().length, 1);

  assert.throws(
    () => ledger.recordCheck({ ...input, providedName: "Alice Brown" }),
    PayeeCheckConflictError
  );

  ledger.recordCheck({
    checkId: "chk-2",
    checkedAtMs: T0 + 1000,
    providedName: "John Smith",
    accountName: "John Smith",
  });
  const history = ledger.history();
  assert.equal(history.length, 2);
  assert.equal(verifyPayeeCheckAuditLog(history), true);
  assert.equal(ledger.summary().match, 1);
  assert.equal(ledger.summary().close_match, 1);

  const tampered = [
    history[0] as (typeof history)[number],
    { ...(history[1] as (typeof history)[number]), outcome: "no_match" as const },
  ];
  assert.equal(verifyPayeeCheckAuditLog(tampered), false);
  assert.equal(verifyPayeeCheckAuditLog([history[1] as (typeof history)[number]]), false);
});

test("confirmation of payee: invalid input fails closed by name", () => {
  assert.throws(
    () => checkConfirmationOfPayee({ providedName: "", accountName: "John" }),
    TypeError
  );
  assert.throws(
    () =>
      checkConfirmationOfPayee({
        providedName: "John",
        accountName: "John",
        // @ts-expect-error unknown field is rejected at runtime
        sortCode: "00-00-00",
      }),
    /unknown field "sortCode"/
  );
  assert.throws(
    () =>
      decidePayeePayout(
        checkConfirmationOfPayee({
          providedName: "John Smith",
          accountName: "John Smith",
        }),
        { amountMinor: -1 }
      ),
    TypeError
  );
  const ledger = openPayeeCheckLedger();
  assert.throws(
    () =>
      ledger.recordCheck({
        checkId: "chk-x",
        checkedAtMs: -5,
        providedName: "John Smith",
        accountName: "John Smith",
      }),
    TypeError
  );
});
