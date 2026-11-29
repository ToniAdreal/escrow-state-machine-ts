import test from "node:test";
import assert from "node:assert/strict";
import { parseRetryAfter } from "../src/index.js";

/**
 * `parseRetryAfter` is an exported helper, so a caller may arm `setTimeout`
 * directly on its return value. Node stores timer delays in a 32-bit signed
 * integer: anything above 2^31 - 1 ms (~24.8 days) warns and fires after
 * ~1ms instead of the requested wait, turning a server-prescribed long
 * backoff into a retry storm. The internal delivery path was already safe
 * (`retryDelayMs` clamps to `maxRetryDelayMs`, sleeps go through
 * `clampTimerMs`), but the exported value itself was unbounded — the
 * dataquest mirror of this function (backlog #1471) had the same gap.
 * The return is therefore clamped to `MAX_NODE_TIMER_MS` (2^31 - 1) on
 * both branches: an over-ceiling delay-seconds hint and a far-future
 * HTTP-date both wait the ceiling. Values at or below the ceiling pass
 * through unchanged, so ordinary hints keep their exact schedule.
 */

const MAX_NODE_TIMER_MS = 2 ** 31 - 1;
const FIXED_NOW = Date.parse("2026-11-21T12:00:00.000Z");

test("parseRetryAfter: a huge delay-seconds hint clamps to the Node timer ceiling", () => {
  assert.equal(
    parseRetryAfter("999999999999999999999", FIXED_NOW),
    MAX_NODE_TIMER_MS,
  );
});

test("parseRetryAfter: delay-seconds at the ceiling boundary passes through, one millisecond over clamps", () => {
  // 2147483.647 s * 1000 is exactly the ceiling; one millisecond more
  // (2147483.648 s) is clamped back to it.
  assert.equal(parseRetryAfter("2147483.647", FIXED_NOW), MAX_NODE_TIMER_MS);
  assert.equal(parseRetryAfter("2147483.648", FIXED_NOW), MAX_NODE_TIMER_MS);
});

test("parseRetryAfter: a far-future HTTP-date clamps to the Node timer ceiling", () => {
  const thirtyDaysOut = new Date(
    FIXED_NOW + 30 * 24 * 60 * 60 * 1000,
  ).toUTCString();
  assert.equal(parseRetryAfter(thirtyDaysOut, FIXED_NOW), MAX_NODE_TIMER_MS);
});

test("parseRetryAfter: ordinary values are unchanged by the clamp", () => {
  assert.equal(parseRetryAfter("2", FIXED_NOW), 2000);
  const nearFuture = new Date(FIXED_NOW + 5000).toUTCString();
  assert.equal(parseRetryAfter(nearFuture, FIXED_NOW), 5000);
  const past = new Date(FIXED_NOW - 1000).toUTCString();
  assert.equal(parseRetryAfter(past, FIXED_NOW), 0);
  assert.equal(parseRetryAfter("-5", FIXED_NOW), undefined);
  assert.equal(parseRetryAfter("banana", FIXED_NOW), undefined);
  assert.equal(parseRetryAfter(null, FIXED_NOW), undefined);
  assert.equal(parseRetryAfter(undefined, FIXED_NOW), undefined);
});
