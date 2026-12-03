import test from "node:test";
import assert from "node:assert/strict";
import { formatMinorUnits, parseMinorUnits } from "../src/index.js";

/**
 * Minor-units text functions fail loudly outside the safe range
 * (backlog #1564).
 *
 * `parseMinorUnits` used to run `BigInt` over an unbounded digit string
 * and echo the whole input into the error message (a 200,000-digit
 * input came back with a ~200,000-character message), and
 * `formatMinorUnits` accepted non-safe integers and printed float dust
 * (`1e23` rendered as `"999999999999999900000.92"`, a string
 * `parseMinorUnits` then refused — the round-trip only ever held inside
 * the safe range). The guards below pin the fixed behavior: a digit cap
 * before any parsing work, truncated error echoes, and a safe-integer
 * gate on the formatter.
 */

const HUGE_DIGITS = "9".repeat(200000);
const HUGE_LETTERS = "x".repeat(200000);

/** Catch the error a call throws, failing the test if it returns. */
function captureError(fn: () => unknown): Error {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof Error, `expected an Error, got ${String(err)}`);
    return err;
  }
  assert.fail("expected the call to throw");
}

test("parseMinorUnits rejects a 200,000-digit input fast with a short fixed message", () => {
  const t0 = performance.now();
  const err = captureError(() => parseMinorUnits(HUGE_DIGITS));
  const elapsed = performance.now() - t0;
  assert.match(err.message, /invalid minor units amount: too many digits/);
  assert.ok(
    err.message.length < 200,
    `cap message was ${err.message.length} chars, expected a short fixed message`,
  );
  assert.equal(
    err.message.includes("9".repeat(100)),
    false,
    "the cap message must never echo the input",
  );
  assert.ok(
    elapsed < 50,
    `rejection took ${elapsed.toFixed(1)}ms, budget 50ms`,
  );
});

test("parseMinorUnits rejects a 200,000-digit input with a fraction the same way", () => {
  const t0 = performance.now();
  const err = captureError(() => parseMinorUnits(`${HUGE_DIGITS}.5`));
  const elapsed = performance.now() - t0;
  assert.match(err.message, /invalid minor units amount: too many digits/);
  assert.ok(err.message.length < 200, `cap message was ${err.message.length} chars`);
  assert.ok(elapsed < 50, `rejection took ${elapsed.toFixed(1)}ms, budget 50ms`);
});

test("parseMinorUnits rejects a 200,000-letter input fast with a short message", () => {
  // Zero digits, so the digit cap passes and the strict grammar rejects
  // it — the message must still be short: the old code echoed the whole
  // input here too.
  const t0 = performance.now();
  const err = captureError(() => parseMinorUnits(HUGE_LETTERS));
  const elapsed = performance.now() - t0;
  assert.match(err.message, /invalid minor units amount/);
  assert.ok(
    err.message.length < 300,
    `grammar message was ${err.message.length} chars, expected a truncated preview`,
  );
  assert.equal(
    err.message.includes("x".repeat(100)),
    false,
    "the grammar message must never echo the whole input",
  );
  assert.ok(elapsed < 50, `rejection took ${elapsed.toFixed(1)}ms, budget 50ms`);
});

test("parseMinorUnits rejects a 200,000-digit input with a trailing letter the same way", () => {
  const err = captureError(() => parseMinorUnits(`${HUGE_DIGITS}x`));
  assert.match(err.message, /invalid minor units amount: too many digits/);
  assert.ok(err.message.length < 200, `cap message was ${err.message.length} chars`);
});

test("the digit-cap message is fixed: two different huge inputs give the same message", () => {
  const a = captureError(() => parseMinorUnits("9".repeat(200000))).message;
  const b = captureError(() => parseMinorUnits("8".repeat(200000))).message;
  assert.equal(a, b);
  assert.equal(a, "invalid minor units amount: too many digits (at most 19 digits)");
});

test("parseMinorUnits rejects 17- to 19-digit inputs at the overflow gate", () => {
  // Every 17+-digit whole part already exceeds the safe integer range,
  // so these pass the digit cap and fail at the BigInt overflow check.
  for (const digits of ["9".repeat(17), "9".repeat(18), "9".repeat(19)]) {
    const err = captureError(() => parseMinorUnits(digits));
    assert.match(err.message, /too large to represent in minor units/);
    assert.ok(err.message.length < 200, `overflow message was ${err.message.length} chars`);
  }
  // Same shape with a fraction and a minus sign.
  assert.match(
    captureError(() => parseMinorUnits(`-${"9".repeat(17)}.99`)).message,
    /too large to represent in minor units/,
  );
});

test("parseMinorUnits still accepts the 16-digit safe-range boundary", () => {
  // 90071992547409.91 is exactly Number.MAX_SAFE_INTEGER in minor units.
  assert.equal(parseMinorUnits("90071992547409.91"), Number.MAX_SAFE_INTEGER);
  assert.equal(parseMinorUnits("-90071992547409.91"), -Number.MAX_SAFE_INTEGER);
  // One cent past it still overflows loudly.
  assert.match(
    captureError(() => parseMinorUnits("90071992547409.92")).message,
    /too large to represent in minor units/,
  );
});

test("formatMinorUnits throws on 1e23 instead of printing float dust", () => {
  const err = captureError(() => formatMinorUnits(1e23));
  assert.match(err.message, /minor units must be a safe integer/);
  // The old output was "999999999999999900000.92" — a string
  // parseMinorUnits then refused, so the round-trip was already broken.
  assert.equal(err.message, "minor units must be a safe integer, got 1e+23");
});

test("formatMinorUnits throws one past the safe-integer boundary, both signs", () => {
  assert.match(
    captureError(() => formatMinorUnits(Number.MAX_SAFE_INTEGER + 1)).message,
    /minor units must be a safe integer/,
  );
  assert.match(
    captureError(() => formatMinorUnits(-(Number.MAX_SAFE_INTEGER + 1))).message,
    /minor units must be a safe integer/,
  );
});

test("formatMinorUnits still rejects fractional input with the old message", () => {
  assert.equal(
    captureError(() => formatMinorUnits(1.5)).message,
    "minor units must be an integer, got 1.5",
  );
  assert.equal(
    captureError(() => formatMinorUnits(Number.NaN)).message,
    "minor units must be an integer, got NaN",
  );
});

test("golden vectors are unchanged: MAX_SAFE_INTEGER formats exactly, -0 stays 0", () => {
  assert.equal(formatMinorUnits(Number.MAX_SAFE_INTEGER), "90071992547409.91");
  assert.equal(formatMinorUnits(-Number.MAX_SAFE_INTEGER), "-90071992547409.91");
  assert.equal(formatMinorUnits(0), "0.00");
  assert.equal(formatMinorUnits(-0), "0.00");
  assert.equal(parseMinorUnits("-0.00"), 0);
  assert.ok(!Object.is(parseMinorUnits("-0.00"), -0));
  for (const n of [0, 1, -1, 10098, -10098, 1063000, Number.MAX_SAFE_INTEGER]) {
    assert.equal(parseMinorUnits(formatMinorUnits(n)), n, `round-trip for ${n}`);
  }
});
