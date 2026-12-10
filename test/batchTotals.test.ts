/**
 * Batch total readers (backlog #1627): `totalDeposited(escrows)` /
 * `totalReleased(escrows)`.
 *
 * `totalDeposited` sums `depositAmountFromHistory` over each escrow's
 * audit history (initial FUND plus top-ups); an unfunded escrow
 * contributes 0. `totalReleased` sums the per-escrow released total —
 * PARTIAL_RELEASE tranches plus the terminal leg: a RELEASED escrow
 * counts its full deposit, a split counts its tranches plus the
 * creator's share, and a REFUNDED / EXPIRED escrow counts only the
 * tranches already paid out before the remainder was returned to the
 * sponsor. Both fail fast on a non-array batch, a non-`Escrow`
 * entry, a duplicate escrow id, and on a sum that overflows the
 * finite range — and both are pure.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  createQuorum,
  depositAmountFromHistory,
  dispatchArbitration,
  releasedAmountFromHistory,
  settlementPosition,
  totalDeposited,
  totalLocked,
  totalReleased,
  verifyHistoryChain,
  type EscrowHistoryEntry,
} from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

const T1 = "2026-03-01T10:00:00.000Z";
const T2 = "2026-03-01T11:00:00.000Z";
const T3 = "2026-03-01T12:00:00.000Z";
const T4 = "2026-03-01T13:00:00.000Z";
const T5 = "2026-03-01T14:00:00.000Z";
const PAST = "2026-01-01T00:00:00.000Z";

/** Escrow funded with the golden 10630.00, still in progress. */
function fundedEscrow(id = "esc-1", amount = 10630): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, amount, { at: T1 });
  assert.equal(escrow.state, "FUNDED");
  return escrow;
}

/** Escrow sitting in DISPUTED: CREATED → FUNDED(10630) → DISPUTED. */
function disputedEscrow(id = "esc-1", amount = 10630): Escrow {
  const escrow = fundedEscrow(id, amount);
  escrow.dispatch("DISPUTE", undefined, undefined, { at: T2 });
  assert.equal(escrow.state, "DISPUTED");
  return escrow;
}

/** Quorum with the first `n` signers approved (5/9 rule). */
function quorumWith(n: number) {
  const quorum = createQuorum({ threshold: 5, signers: SIGNERS });
  for (let i = 0; i < n; i++) quorum.approve(SIGNERS[i]!);
  return quorum;
}

/** 70/30 split of the golden 10630.00 locked balance, in cents. */
const SPLIT_70_30 = { creatorCents: 744100, sponsorCents: 318900 };

/** Escrow driven all the way to RELEASED via a plain release. */
function releasedEscrow(id = "esc-1", amount = 10630): Escrow {
  const escrow = fundedEscrow(id, amount);
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: T2 });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: T3 });
  escrow.dispatch("RELEASE", undefined, undefined, { at: T4 });
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** RELEASED escrow with a 1000 tranche paid out before the release. */
function releasedWithTranche(id = "esc-1"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("PARTIAL_RELEASE", undefined, 1000, { at: T2 });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: T3 });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: T4 });
  escrow.dispatch("RELEASE", undefined, undefined, { at: T5 });
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** REFUNDED escrow with a 1000 tranche paid out before the refund. */
function refundedWithTranche(id = "esc-1"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("PARTIAL_RELEASE", undefined, 1000, { at: T2 });
  escrow.dispatch("DISPUTE", undefined, undefined, { at: T3 });
  dispatchArbitration(escrow, quorumWith(5), "refund");
  assert.equal(escrow.state, "REFUNDED");
  return escrow;
}

/** EXPIRED escrow with a 500 tranche paid out before expiry. */
function expiredWithTranche(id = "esc-1"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("PARTIAL_RELEASE", undefined, 500, { at: T2 });
  escrow.setDeadline(PAST);
  escrow.dispatch("EXPIRE", undefined, undefined, { at: T3 });
  assert.equal(escrow.state, "EXPIRED");
  return escrow;
}

/** RELEASED via a 70/30 arbitrated split of the golden 10630.00. */
function splitEscrow(id = "esc-1"): Escrow {
  const escrow = disputedEscrow(id);
  dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
    split: SPLIT_70_30,
  });
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** Split after a 1000 tranche: 70/30 of the remaining 9630. */
function splitWithTranche(id = "esc-1"): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("PARTIAL_RELEASE", undefined, 1000, { at: T2 });
  escrow.dispatch("DISPUTE", undefined, undefined, { at: T3 });
  dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
    split: { creatorCents: 674100, sponsorCents: 288900 },
  });
  assert.equal(escrow.state, "RELEASED");
  return escrow;
}

/** Plain-JSON history with the hash chain stripped (legacy form). */
function legacyHistory(escrow: Escrow): EscrowHistoryEntry[] {
  const history = JSON.parse(
    JSON.stringify(escrow.history),
  ) as EscrowHistoryEntry[];
  return history.map(({ prevHash: _p, hash: _h, ...rest }) => rest);
}

/** Rehydrate a legacy (hashless) history, optionally mutated first. */
function fromLegacyHistory(
  id: string,
  mutate: (history: EscrowHistoryEntry[]) => void,
  seed: Escrow = fundedEscrow(id),
): Escrow {
  const history = legacyHistory(seed);
  mutate(history);
  return Escrow.fromHistory(id, history);
}

describe("totalDeposited (backlog #1627)", () => {
  it("sums a mixed batch: funded + top-up + unfunded", () => {
    const a = fundedEscrow("a");
    a.dispatch("FUND", undefined, 500, { at: T2 });
    const b = fundedEscrow("b", 250.5);
    const c = new Escrow("c");
    assert.equal(totalDeposited([a, b, c]), 10630 + 500 + 250.5);
  });

  it("empty batch returns 0", () => {
    assert.equal(totalDeposited([]), 0);
  });

  it("unfunded-only batch returns 0", () => {
    assert.equal(totalDeposited([new Escrow("a"), new Escrow("b")]), 0);
  });

  it("every state counts at its deposited total, terminal included", () => {
    const batch = [
      releasedEscrow("rel"),
      refundedWithTranche("ref"),
      expiredWithTranche("exp"),
      splitEscrow("spl"),
      fundedEscrow("fun"),
    ];
    assert.equal(totalDeposited(batch), 5 * 10630);
  });

  it("non-array batch throws a named error", () => {
    assert.throws(
      () => totalDeposited("nope" as unknown as readonly Escrow[]),
      /invalid totalDeposited: escrows must be an array, got string/,
    );
    assert.throws(
      () => totalDeposited(null as unknown as readonly Escrow[]),
      /invalid totalDeposited: escrows must be an array, got null/,
    );
  });

  it("non-Escrow entry throws a named error with its index", () => {
    const fake = { id: "fake", history: [] };
    assert.throws(
      () =>
        totalDeposited([
          fundedEscrow("a"),
          fake as unknown as Escrow,
        ]),
      /invalid totalDeposited: escrows\[1\] must be an Escrow, got object/,
    );
  });

  it("duplicate escrow id throws before any figure is summed", () => {
    assert.throws(
      () => totalDeposited([fundedEscrow("dup"), fundedEscrow("dup")]),
      /invalid totalDeposited: duplicate escrow "dup" in batch/,
    );
    // Two distinct instances with the same id are duplicates too.
    const first = fundedEscrow("same");
    const second = fundedEscrow("same");
    assert.notEqual(first, second);
    assert.throws(
      () => totalDeposited([first, second]),
      /invalid totalDeposited: duplicate escrow "same" in batch/,
    );
  });

  it("FUND recorded without an amount throws, not silently zero", () => {
    const escrow = new Escrow("no-amount");
    escrow.dispatch("FUND", undefined, undefined, { at: T1 });
    assert.equal(escrow.state, "FUNDED");
    assert.throws(
      () => totalDeposited([escrow]),
      /settlement requires a FUND amount for no-amount/,
    );
  });

  it("legacy giant rehydrated via fromHistory overflows (single path)", () => {
    const giant = fromLegacyHistory("giant", (history) => {
      history[0]!.amount = 1e308;
    });
    assert.throws(
      () => totalDeposited([giant]),
      /total deposited computation overflowed: inputs too large/,
    );
  });

  it("cumulative batch overflow: two individually finite giants", () => {
    // Each 1e306 survives its own cent rounding (1e306 * 100 is still
    // finite), but their sum does not: 2e306 * 100 overflows to
    // Infinity, so the overflow is cumulative, not single-item.
    const first = fromLegacyHistory("big-1", (history) => {
      history[0]!.amount = 1e306;
    });
    const second = fromLegacyHistory("big-2", (history) => {
      history[0]!.amount = 1e306;
    });
    assert.throws(
      () => totalDeposited([first, second]),
      /total deposited computation overflowed: inputs too large/,
    );
  });

  it("cross-check: total equals the sum of depositAmountFromHistory", () => {
    const batch = [
      fundedEscrow("a"),
      fundedEscrow("b", 42.1),
      releasedEscrow("c"),
      new Escrow("d"),
    ];
    const expected = batch.reduce(
      (sum, e) =>
        sum +
        (e.history.some((entry) => entry.event === "FUND")
          ? depositAmountFromHistory(e.history, e.id)
          : 0),
      0,
    );
    assert.equal(totalDeposited(batch), expected);
  });

  it("is pure: no escrow is mutated and the hash chain still verifies", () => {
    const batch = [fundedEscrow("a"), releasedEscrow("b"), splitEscrow("c")];
    const before = batch.map((e) => JSON.stringify(e.history));
    assert.equal(totalDeposited(batch), 3 * 10630);
    assert.deepEqual(
      batch.map((e) => JSON.stringify(e.history)),
      before,
    );
    for (const escrow of batch) {
      assert.equal(verifyHistoryChain(escrow.history), true);
    }
  });

  it("cent-exact accumulation: 0.1 + 0.2 totals 0.3, not float dust", () => {
    const a = fundedEscrow("a", 0.1);
    const b = fundedEscrow("b", 0.2);
    assert.equal(totalDeposited([a, b]), 0.3);
  });
});

describe("totalReleased (backlog #1627)", () => {
  it("sums a mixed terminal batch with the terminal-leg rule", () => {
    const batch = [
      releasedEscrow("rel"), // full deposit released
      refundedWithTranche("ref"), // tranches only: 1000
      expiredWithTranche("exp"), // tranches only: 500
      fundedEscrow("fun"), // no tranches: 0
    ];
    assert.equal(totalReleased(batch), 10630 + 1000 + 500 + 0);
  });

  it("RELEASED counts its full deposit, not tranches plus deposit", () => {
    // A 1000 tranche plus the remainder released at the terminal leg
    // is exactly the deposit — never tranches + deposit.
    assert.equal(totalReleased([releasedWithTranche("a")]), 10630);
    assert.equal(
      releasedAmountFromHistory(releasedWithTranche("b").history, "b"),
      1000,
    );
  });

  it("ARBITRATE_RELEASE counts its full deposit too", () => {
    const escrow = disputedEscrow("a");
    dispatchArbitration(escrow, quorumWith(5), "release");
    assert.equal(escrow.state, "RELEASED");
    assert.equal(totalReleased([escrow]), 10630);
  });

  it("split counts tranches plus the creator share only", () => {
    assert.equal(totalReleased([splitEscrow("a")]), 7441);
    assert.equal(totalReleased([splitWithTranche("b")]), 1000 + 6741);
  });

  it("REFUNDED / EXPIRED with no tranche contribute 0", () => {
    const refunded = disputedEscrow("ref");
    dispatchArbitration(refunded, quorumWith(5), "refund");
    const expired = fundedEscrow("exp");
    expired.setDeadline(PAST);
    expired.dispatch("EXPIRE", undefined, undefined, { at: T2 });
    assert.equal(totalReleased([refunded, expired]), 0);
  });

  it("non-terminal escrow counts only its tranches", () => {
    const escrow = fundedEscrow("a");
    escrow.dispatch("PARTIAL_RELEASE", undefined, 2000, { at: T2 });
    assert.equal(escrow.state, "FUNDED");
    assert.equal(totalReleased([escrow]), 2000);
  });

  it("empty batch returns 0; unfunded escrow contributes 0", () => {
    assert.equal(totalReleased([]), 0);
    assert.equal(totalReleased([new Escrow("a")]), 0);
  });

  it("non-array batch throws a named error", () => {
    assert.throws(
      () => totalReleased("nope" as unknown as readonly Escrow[]),
      /invalid totalReleased: escrows must be an array, got string/,
    );
  });

  it("non-Escrow entry throws a named error with its index", () => {
    assert.throws(
      () =>
        totalReleased([
          fundedEscrow("a"),
          { id: "fake", history: [] } as unknown as Escrow,
        ]),
      /invalid totalReleased: escrows\[1\] must be an Escrow, got object/,
    );
  });

  it("duplicate escrow id throws before any figure is summed", () => {
    assert.throws(
      () => totalReleased([releasedEscrow("dup"), releasedEscrow("dup")]),
      /invalid totalReleased: duplicate escrow "dup" in batch/,
    );
  });

  it("split entry without splitCents fails closed", () => {
    const broken = fromLegacyHistory(
      "no-split",
      (history) => {
        delete history[history.length - 1]!.splitCents;
      },
      splitEscrow("no-split"),
    );
    assert.equal(broken.state, "RELEASED");
    assert.throws(
      () => totalReleased([broken]),
      /cannot compute released total for no-split: ARBITRATE_SPLIT entry has no splitCents/,
    );
  });

  it("split shares that do not sum to the locked balance fail closed", () => {
    const broken = fromLegacyHistory(
      "bad-split",
      (history) => {
        // One cent short of the locked 1,063,000.
        history[history.length - 1]!.splitCents = {
          creatorCents: 744100,
          sponsorCents: 318899,
        };
      },
      splitEscrow("bad-split"),
    );
    assert.throws(
      () => totalReleased([broken]),
      /split amounts must equal the locked balance: creator 744100 \+ sponsor 318899 = 1062999 cents but 1063000 cents are still locked/,
    );
  });

  it("PARTIAL_RELEASE recorded without an amount throws", () => {
    const broken = fromLegacyHistory(
      "no-tranche-amount",
      (history) => {
        delete history[history.length - 1]!.amount;
      },
      (() => {
        const e = fundedEscrow("no-tranche-amount");
        e.dispatch("PARTIAL_RELEASE", undefined, 1000, { at: T2 });
        return e;
      })(),
    );
    assert.throws(
      () => totalReleased([broken]),
      /settlement requires a PARTIAL_RELEASE amount for no-tranche-amount/,
    );
  });

  it("legacy giant tranche rehydrated via fromHistory overflows", () => {
    const giant = fromLegacyHistory(
      "giant-release",
      (history) => {
        history[0]!.amount = 1e308;
        history[1]!.amount = 1e308;
      },
      (() => {
        const e = fundedEscrow("giant-release");
        e.dispatch("PARTIAL_RELEASE", undefined, 1000, { at: T2 });
        return e;
      })(),
    );
    assert.throws(
      () => totalReleased([giant]),
      /total released computation overflowed: inputs too large/,
    );
  });

  it("cumulative released overflow: two individually finite giants", () => {
    // Same shape as the deposited cumulative case: each 1e306 tranche
    // survives its own cent rounding, their sum does not.
    const make = (id: string) =>
      fromLegacyHistory(
        id,
        (history) => {
          history[0]!.amount = 1e306;
          history[1]!.amount = 1e306;
        },
        (() => {
          const e = fundedEscrow(id);
          e.dispatch("PARTIAL_RELEASE", undefined, 1000, { at: T2 });
          return e;
        })(),
      );
    assert.throws(
      () => totalReleased([make("big-1"), make("big-2")]),
      /total released computation overflowed: inputs too large/,
    );
  });

  it("cross-check: total equals per-escrow tranches plus terminal legs", () => {
    const batch = [
      releasedEscrow("a"),
      releasedWithTranche("b"),
      splitWithTranche("c"),
      refundedWithTranche("d"),
      expiredWithTranche("e"),
      fundedEscrow("f"),
    ];
    // Independent recomputation from the exported history readers:
    // tranches per escrow, plus the full-deposit leg for plain /
    // arbitrated releases and the creator share for splits.
    const expected =
      10630 + // a: full deposit
      10630 + // b: full deposit (tranche + remainder)
      (1000 + 6741) + // c: tranche + creator share
      1000 + // d: tranche only (refund)
      500 + // e: tranche only (expiry)
      0; // f: no tranche
    assert.equal(totalReleased(batch), expected);
    assert.equal(
      totalReleased(batch),
      batch.reduce(
        (sum, e) => sum + releasedAmountFromHistory(e.history, e.id),
        0,
      ) +
        10630 + // a terminal remainder
        (10630 - 1000) + // b terminal remainder
        6741, // c creator share
    );
  });

  it("is pure: no escrow is mutated and the hash chain still verifies", () => {
    const batch = [releasedEscrow("a"), splitEscrow("b")];
    const before = batch.map((e) => JSON.stringify(e.history));
    assert.equal(totalReleased(batch), 10630 + 7441);
    assert.deepEqual(
      batch.map((e) => JSON.stringify(e.history)),
      before,
    );
    for (const escrow of batch) {
      assert.equal(verifyHistoryChain(escrow.history), true);
    }
  });
});

describe("totalLocked (backlog #1659)", () => {
  /** FUNDED escrow with a PARTIAL_RELEASE tranche paid out. */
  function partiallyReleased(id = "esc-1", tranche = 4000): Escrow {
    const escrow = fundedEscrow(id);
    escrow.dispatch("PARTIAL_RELEASE", undefined, tranche, { at: T2 });
    return escrow;
  }

  it("empty batch returns 0", () => {
    assert.equal(totalLocked([]), 0);
  });

  it("unfunded escrows contribute 0, not an error", () => {
    assert.equal(totalLocked([new Escrow("a"), new Escrow("b")]), 0);
    assert.equal(totalLocked([fundedEscrow("c", 250.5), new Escrow("d")]), 250.5);
  });

  it("sums a mixed batch by hand: funded + partial, terminal states 0", () => {
    const batch = [
      fundedEscrow("fun"),
      partiallyReleased("part"),
      releasedEscrow("rel"),
      refundedWithTranche("ref"),
      expiredWithTranche("exp"),
      splitEscrow("spl"),
    ];
    assert.equal(totalLocked(batch), 10630 + 6630);
  });

  it("top-ups count toward the still-locked balance", () => {
    const escrow = fundedEscrow("top");
    escrow.dispatch("FUND", undefined, 500, { at: T2 });
    escrow.dispatch("PARTIAL_RELEASE", undefined, 130, { at: T3 });
    assert.equal(totalLocked([escrow]), 10630 + 500 - 130);
  });

  it("a disputed escrow still holds its full deposit", () => {
    assert.equal(totalLocked([disputedEscrow("dis")]), 10630);
  });

  it("non-array batch throws a named error", () => {
    assert.throws(
      () => totalLocked("nope" as never),
      /invalid totalLocked: escrows must be an array/,
    );
    assert.throws(
      () => totalLocked(null as never),
      /invalid totalLocked: escrows must be an array/,
    );
  });

  it("non-Escrow entry throws a named error with its index", () => {
    assert.throws(
      () => totalLocked([fundedEscrow("ok"), { id: "fake" } as never]),
      /invalid totalLocked: escrows\[1\] must be an Escrow, got object/,
    );
  });

  it("duplicate escrow id throws before any figure is summed", () => {
    const escrow = fundedEscrow("dup");
    assert.throws(
      () => totalLocked([escrow, escrow]),
      /invalid totalLocked: duplicate escrow "dup" in batch/,
    );
    assert.throws(
      () => totalLocked([fundedEscrow("same"), fundedEscrow("same")]),
      /invalid totalLocked: duplicate escrow "same" in batch/,
    );
  });

  it("FUND recorded without an amount throws, not silently zero", () => {
    const escrow = new Escrow("no-amount");
    escrow.dispatch("FUND", undefined, undefined, { at: T1 });
    assert.equal(escrow.state, "FUNDED");
    assert.throws(
      () => totalLocked([escrow]),
      /settlement requires a FUND amount for no-amount/,
    );
  });

  it("legacy giant rehydrated via fromHistory overflows (single path)", () => {
    const giant = fromLegacyHistory("giant", (history) => {
      history[0]!.amount = 1e308;
    });
    assert.throws(
      () => totalLocked([giant]),
      /total locked computation overflowed: inputs too large/,
    );
  });

  it("cumulative batch overflow: two individually finite giants", () => {
    const make = (id: string) =>
      fromLegacyHistory(id, (history) => {
        history[0]!.amount = 1e306;
      });
    assert.throws(
      () => totalLocked([make("big-1"), make("big-2")]),
      /total locked computation overflowed: inputs too large/,
    );
  });

  it("identity: total equals the sum of settlementPosition(e).locked", () => {
    const batch = [
      fundedEscrow("a"),
      partiallyReleased("b", 1000),
      releasedEscrow("c"),
      refundedWithTranche("d"),
      expiredWithTranche("e"),
      splitWithTranche("f"),
    ];
    assert.equal(
      totalLocked(batch),
      batch.reduce((sum, e) => sum + settlementPosition(e).locked, 0),
    );
  });

  it("is pure: no escrow is mutated and the hash chain still verifies", () => {
    const batch = [partiallyReleased("a"), releasedEscrow("b")];
    const before = batch.map((e) => JSON.stringify(e.history));
    const states = batch.map((e) => e.state);
    assert.equal(totalLocked(batch), 6630);
    assert.deepEqual(batch.map((e) => JSON.stringify(e.history)), before);
    assert.deepEqual(batch.map((e) => e.state), states);
    for (const escrow of batch) {
      assert.equal(verifyHistoryChain(escrow.history), true);
    }
  });

  it("cent-exact accumulation: 0.1 + 0.2 totals 0.3, not float dust", () => {
    assert.equal(totalLocked([fundedEscrow("a", 0.1), fundedEscrow("b", 0.2)]), 0.3);
  });
});
