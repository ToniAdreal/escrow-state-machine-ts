import test from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  lockedBalanceFromHistory,
  settlePartialRelease,
} from "../src/index.js";

/**
 * Still-locked remainder reader (backlog #1511): `deposit - released`
 * while the escrow is open, 0 once a terminal settlement event has
 * landed. Golden deposit $10,630, golden tranche $4,252 → $6,378
 * still locked (the same figures `test/partialRelease.test.ts`
 * pins for the tranche itself).
 */

function fundedEscrow(id = "esc-locked", deposit = 10630): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, deposit);
  return escrow;
}

function disputedEscrow(id = "esc-locked-split"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("DISPUTE");
  return escrow;
}

test("lockedBalanceFromHistory reads the still-locked remainder mid-settlement", () => {
  const escrow = fundedEscrow();
  escrow.dispatch("PARTIAL_RELEASE", "milestone 1", 4252);
  assert.equal(lockedBalanceFromHistory(escrow.history, escrow.id), 6378);
});

test("lockedBalanceFromHistory is 0 once the tranches release the whole deposit", () => {
  const escrow = fundedEscrow();
  escrow.dispatch("PARTIAL_RELEASE", "milestone 1", 4252);
  // Releasing exactly the remaining balance is legal: it still
  // records PARTIAL_RELEASE, it is not rewritten as a full RELEASE.
  escrow.dispatch("PARTIAL_RELEASE", "milestone 2", 6378);
  assert.equal(lockedBalanceFromHistory(escrow.history, escrow.id), 0);
});

test("lockedBalanceFromHistory is 0 after a terminal RELEASE even with tranches outstanding", () => {
  const escrow = fundedEscrow();
  escrow.dispatch("PARTIAL_RELEASE", "milestone 1", 4252);
  escrow.dispatch("SUBMIT_MILESTONE");
  escrow.dispatch("VERIFY_PASS");
  escrow.dispatch("RELEASE");
  // Plain deposit - released would answer 6,378 here; the terminal
  // leg moved the remainder out, so nothing is still locked.
  assert.equal(lockedBalanceFromHistory(escrow.history, escrow.id), 0);
});

test("lockedBalanceFromHistory is 0 after an arbitrated split", () => {
  const escrow = disputedEscrow();
  escrow.dispatch("ARBITRATE_SPLIT", undefined, undefined, {
    split: { creatorCents: 744100, sponsorCents: 318900 },
  });
  assert.equal(escrow.state, "RELEASED");
  assert.equal(lockedBalanceFromHistory(escrow.history, escrow.id), 0);
});

test("lockedBalanceFromHistory is 0 after expiry", () => {
  const escrow = fundedEscrow();
  escrow.dispatch("EXPIRE");
  assert.equal(escrow.state, "EXPIRED");
  assert.equal(lockedBalanceFromHistory(escrow.history, escrow.id), 0);
});

test("lockedBalanceFromHistory throws when there is no FUND amount", () => {
  assert.throws(
    () => lockedBalanceFromHistory([], "esc-ghost"),
    /settlement requires a FUND amount/,
  );
  // The same delegation covers a FUND recorded without an amount:
  // the reader throws the deposit reader's wording, it never
  // answers 0 for an uncorroborated deposit.
  const escrow = new Escrow("esc-noamt");
  escrow.dispatch("FUND");
  assert.throws(
    () => lockedBalanceFromHistory(escrow.history, escrow.id),
    /settlement requires a FUND amount/,
  );
});

test("lockedBalanceFromHistory validates an explicit escrowId label", () => {
  const escrow = fundedEscrow();
  assert.throws(
    () => lockedBalanceFromHistory(escrow.history, ""),
    /cannot read settlement amount: escrowId must be a non-empty string/,
  );
});

test("lockedBalanceFromHistory agrees with settlePartialRelease's remaining", () => {
  const escrow = fundedEscrow();
  escrow.dispatch("PARTIAL_RELEASE", "milestone 1", 4252);
  const { remaining } = settlePartialRelease({
    gross: 10630,
    released: 4252,
    proFeeBps: 500,
  });
  assert.equal(remaining, 6378);
  assert.equal(
    lockedBalanceFromHistory(escrow.history, escrow.id),
    remaining,
  );
});
