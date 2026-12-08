import test from "node:test";
import assert from "node:assert/strict";
import {
  formatMinorUnits,
  fromMinorUnits,
  settleRelease,
  settleReleaseCents,
  toMinorUnits,
} from "../src/index.js";

/**
 * Guarded major-unit ↔ minor-unit conversion (backlog #1628).
 *
 * `src/feeCalculator.ts` already had the string side of the
 * minor-units pair (`formatMinorUnits` / `parseMinorUnits`), but a
 * caller holding a float dollar amount and wanting the `*Cents`
 * family (`settleReleaseCents` and friends) had to hand-write
 * `Math.round(amount * 100)` — the exact step that reads the binary
 * double and loses a cent on `1.005` (`100` instead of `101`) and
 * `37.785` (`3778` instead of `3779`). `toMinorUnits` /
 * `fromMinorUnits` close that gap with the dataquest sibling's
 * integer-path converter (same guards, same error messages, same
 * decimal-exact rounding).
 */

test("toMinorUnits converts whole-dollar and cent amounts exactly", () => {
  assert.equal(toMinorUnits(106.3), 10630);
  assert.equal(toMinorUnits(10630), 1063000);
  assert.equal(toMinorUnits(0.01), 1);
  assert.equal(toMinorUnits(0.99), 99);
  assert.equal(toMinorUnits(1), 100);
  assert.equal(toMinorUnits(0), 0);
});

test("toMinorUnits rounds to the nearest cent", () => {
  assert.equal(toMinorUnits(0.33), 33);
  assert.equal(toMinorUnits(0.335), 34);
  assert.equal(toMinorUnits(0.334), 33);
  assert.equal(toMinorUnits(19.99), 1999);
});

test("toMinorUnits is decimal-exact where Math.round(amount * 100) loses a cent", () => {
  // The float products read the binary double: 1.005 * 100 is
  // 100.49999999999999 and 37.785 * 100 is 3778.4999999999995, so
  // Math.round gives 100 and 3778. The integer path reads the
  // shortest decimal instead, so both land on the exact cent.
  assert.equal(toMinorUnits(1.005), 101);
  assert.equal(toMinorUnits(37.785), 3779);
  assert.equal(Math.round(1.005 * 100), 100);
  assert.equal(Math.round(37.785 * 100), 3778);
});

test("toMinorUnits rounds ties half away from zero, sign-symmetrically", () => {
  assert.equal(toMinorUnits(10.005), 1001);
  assert.equal(toMinorUnits(-10.005), -1001);
  assert.equal(toMinorUnits(0.005), 1);
  assert.equal(toMinorUnits(-0.005), -1);
  assert.equal(toMinorUnits(-1.005), -101);
  for (const x of [10.005, 1.005, 37.785, 106.3, 0.335]) {
    assert.equal(toMinorUnits(-x), -toMinorUnits(x));
  }
});

test("toMinorUnits converts negative amounts and never returns -0", () => {
  assert.equal(toMinorUnits(-106.3), -10630);
  assert.equal(toMinorUnits(-0.01), -1);
  assert.equal(toMinorUnits(-0), 0);
  assert.equal(Object.is(toMinorUnits(-0), 0), true);
});

test("toMinorUnits rejects non-finite amounts with the overflow message", () => {
  assert.throws(
    () => toMinorUnits(NaN),
    /minor units conversion overflowed: amount must be a finite number, got NaN/,
  );
  assert.throws(
    () => toMinorUnits(Infinity),
    /minor units conversion overflowed: amount must be a finite number, got Infinity/,
  );
  assert.throws(
    () => toMinorUnits(-Infinity),
    /minor units conversion overflowed: amount must be a finite number, got -Infinity/,
  );
});

test("toMinorUnits rejects amounts whose minor-unit count overflows the double range", () => {
  assert.throws(
    () => toMinorUnits(1e308),
    /minor units conversion overflowed: 1e\+308 is too large to represent in minor units/,
  );
  assert.throws(
    () => toMinorUnits(-1e308),
    /minor units conversion overflowed: -1e\+308 is too large to represent in minor units/,
  );
});

test("toMinorUnits rejects a minor-unit count past Number.MAX_SAFE_INTEGER", () => {
  // 90071992547409.92 -> 9007199254740992 cents, one past the safe
  // ceiling; the nearest double below it collapses to one decimal
  // place and still converts exactly.
  assert.throws(
    () => toMinorUnits(90071992547409.92),
    /minor units conversion overflowed: 90071992547409\.92 exceeds Number\.MAX_SAFE_INTEGER in minor units/,
  );
  assert.equal(toMinorUnits(90071992547409.91), 9007199254740990);
});

test("fromMinorUnits converts integer cents back to major units", () => {
  assert.equal(fromMinorUnits(10630), 106.3);
  assert.equal(fromMinorUnits(1063000), 10630);
  assert.equal(fromMinorUnits(1), 0.01);
  assert.equal(fromMinorUnits(99), 0.99);
  assert.equal(fromMinorUnits(0), 0);
});

test("fromMinorUnits converts negative cents back", () => {
  assert.equal(fromMinorUnits(-10630), -106.3);
  assert.equal(fromMinorUnits(-1), -0.01);
});

test("fromMinorUnits rejects fractional minor units", () => {
  assert.throws(
    () => fromMinorUnits(1.5),
    /minor units must be an integer, got 1\.5/,
  );
  assert.throws(
    () => fromMinorUnits(0.01),
    /minor units must be an integer, got 0\.01/,
  );
  assert.throws(
    () => fromMinorUnits(NaN),
    /minor units must be an integer, got NaN/,
  );
});

test("toMinorUnits and fromMinorUnits round-trip", () => {
  for (const x of [0, 0.01, 0.33, 19.99, 106.3, 10630, -45.67, -0.01]) {
    assert.equal(fromMinorUnits(toMinorUnits(x)), x);
  }
});

test("toMinorUnits agrees with formatMinorUnits on the same count", () => {
  assert.equal(formatMinorUnits(toMinorUnits(100.98)), "100.98");
  assert.equal(formatMinorUnits(toMinorUnits(-100.98)), "-100.98");
  assert.equal(formatMinorUnits(toMinorUnits(0)), "0.00");
});

test("settleReleaseCents(toMinorUnits(x)) settles the golden deposit end to end", () => {
  // The portfolio golden vector: deposit $10,630 at 5% pro fee.
  const grossCents = toMinorUnits(10630);
  assert.equal(grossCents, 1063000);
  const settled = settleReleaseCents({ grossCents, proFeeBps: 500 });
  assert.deepEqual(settled, {
    grossCents: 1063000,
    proFeeCents: 53150,
    referralCreditsCents: 0,
    netCents: 1009850,
  });
  // The cents path agrees with the dollar path to the cent, and the
  // net formats exactly for the statement.
  const dollar = settleRelease({ gross: 10630, proFeeBps: 500 });
  assert.equal(fromMinorUnits(settled.netCents), dollar.net);
  assert.equal(formatMinorUnits(settled.netCents), "10098.50");
});

test("settleReleaseCents(toMinorUnits(x)) settles a sub-thousand amount end to end", () => {
  const grossCents = toMinorUnits(106.3);
  assert.equal(grossCents, 10630);
  const settled = settleReleaseCents({ grossCents, proFeeBps: 500 });
  assert.deepEqual(settled, {
    grossCents: 10630,
    proFeeCents: 532,
    referralCreditsCents: 0,
    netCents: 10098,
  });
  assert.equal(formatMinorUnits(settled.netCents), "100.98");
});
