import test from "node:test";
import assert from "node:assert/strict";
import {
  settlePartialRelease,
  settlePartialReleases,
  settleArbitrationSplitCents,
} from "../src/index.js";

// Overflow contract for the partial-release paths (backlog #1566): the
// overflow guard in `settleRelease` is reached through delegation, and
// the `remaining` guard in `settlePartialRelease` covers the other
// overflow site, so a huge partial release must fail with the same
// canonical overflow error as a huge single release — never return an
// `Infinity`/`NaN` net or remaining, and never be mislabelled as a
// negative payout or a cumulative over-pay.

test("gross 1e308 released in full with proFeeBps 0 overflows and throws instead of returning an infinite net", () => {
  assert.throws(
    () =>
      settlePartialRelease({ gross: 1e308, released: 1e308, proFeeBps: 0 }),
    /settlement computation overflowed: inputs too large/,
  );
});

test("gross 1e308 released in full with proFeeBps 500 throws the overflow error, not the misleading net-negative error", () => {
  assert.throws(
    () =>
      settlePartialRelease({ gross: 1e308, released: 1e308, proFeeBps: 500 }),
    /settlement computation overflowed: inputs too large/,
  );
});

test("gross 1e308 released in full with proFeeBps 10000 throws the overflow error, not the misleading net-negative error", () => {
  assert.throws(
    () =>
      settlePartialRelease({
        gross: 1e308,
        released: 1e308,
        proFeeBps: 10000,
      }),
    /settlement computation overflowed: inputs too large/,
  );
});

test("a 1e306 release out of a 1e308 gross overflows only in `remaining`, and that guard throws the overflow error", () => {
  // The release itself settles finite at 0 bps (fee 0, net round2(1e306)
  // stays finite), so the only overflow site is `round2(gross - released)`
  // = Infinity. This test pins the `remaining` guard specifically:
  // neutralizing it would return `{ remaining: Infinity }` instead of
  // throwing. (At 500 bps the fee intermediate `1e306 * 500` already
  // overflows inside `settleRelease`, so the release-side guard would
  // fire first and this test would not isolate the `remaining` guard.)
  assert.throws(
    () =>
      settlePartialRelease({ gross: 1e308, released: 1e306, proFeeBps: 0 }),
    /settlement computation overflowed: inputs too large/,
  );
});

test("a batch with a 1e308 tranche throws the overflow error and leaves no partial result", () => {
  let result: unknown;
  let thrown: unknown;
  try {
    result = settlePartialReleases({
      gross: 1e308,
      releases: [1e308],
      proFeeBps: 0,
    });
  } catch (err) {
    thrown = err;
  }
  assert.equal(result, undefined);
  assert.ok(thrown instanceof Error);
  assert.equal(
    thrown.message,
    "settlement computation overflowed: inputs too large",
  );
});

test("a batch with a 1e306 tranche out of a 1e308 gross throws the overflow error, not a non-finite gross error", () => {
  // The still-locked balance is re-rounded per tranche before delegation,
  // and that rounding itself overflows to Infinity on a 1e308 gross; the
  // batch must surface the canonical overflow error, not report its own
  // finite input as a non-finite gross.
  assert.throws(
    () =>
      settlePartialReleases({
        gross: 1e308,
        releases: [1e306],
        proFeeBps: 0,
      }),
    /settlement computation overflowed: inputs too large/,
  );
});

test("a finite over-pay still takes the cumulative route, not the overflow route", () => {
  // Guards the batch fix: the new finite checks must not swallow the
  // ordinary cumulative guard for finite inputs.
  assert.throws(
    () =>
      settlePartialReleases({
        gross: 1000,
        releases: [600, 600],
        proFeeBps: 500,
      }),
    /cumulative released 1200 exceeds gross 1000/,
  );
});

test("a 1e308-scale arbitration split in cents is rejected by the safe-integer gate, before any arithmetic", () => {
  // The cents path takes only safe integers, so 1e308 can never reach
  // the fee math: it fails closed at the input gate with the
  // safe-integer error, not the dollar overflow error. Pinning the
  // exact message keeps a future refactor from silently widening the
  // gate and letting a non-integer gross into the BigInt fee path.
  assert.throws(
    () =>
      settleArbitrationSplitCents({
        grossCents: 1e308,
        creatorCents: 1e308,
        proFeeBps: 500,
      }),
    /grossCents must be a finite non-negative integer number of cents/,
  );
});

test("an arbitration split at Number.MAX_SAFE_INTEGER settles exactly and stays balanced", () => {
  // The cents path has no overflow hole at its maximum scale: the fee
  // is exact BigInt arithmetic and every sum is bounded by the gross.
  const r = settleArbitrationSplitCents({
    grossCents: Number.MAX_SAFE_INTEGER,
    creatorCents: Number.MAX_SAFE_INTEGER,
    proFeeBps: 500,
  });
  assert.equal(r.proFeeCents, 450359962737050);
  assert.equal(r.creatorNetCents, 8556839292003941);
  assert.equal(r.sponsorCents, 0);
  assert.equal(r.totalOutflowCents, Number.MAX_SAFE_INTEGER);
  assert.equal(r.balanced, true);
});

test("golden vector is unchanged: gross 10630 released in full at 500bps splits to proFee 531.5 and net 10098.5", () => {
  const r = settlePartialRelease({
    gross: 10630,
    released: 10630,
    proFeeBps: 500,
  });
  assert.equal(r.proFee, 531.5);
  assert.equal(r.net, 10098.5);
  assert.equal(r.released, 10630);
  assert.equal(r.remaining, 0);
  assert.equal(r.referralCredits, 0);
});

test("a 1e15-scale gross is large but finite and still settles in full", () => {
  const r = settlePartialRelease({
    gross: 1e15,
    released: 1e15,
    proFeeBps: 500,
  });
  assert.equal(r.proFee, 50000000000000);
  assert.equal(r.net, 950000000000000);
  assert.equal(r.remaining, 0);
  assert.ok(Number.isFinite(r.net));
});

test("a finite negative net on the partial path still takes the negative route, not the overflow route", () => {
  // Keeps the two guards distinct on the partial path as well: finite
  // negative net -> "would be negative"; non-finite result -> "overflowed".
  assert.throws(
    () =>
      settlePartialRelease({
        gross: 1000,
        released: 1000,
        proFeeBps: 500,
        referralCredits: 1000,
      }),
    /net payout would be negative/,
  );
});
