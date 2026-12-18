/**
 * Five-axis combined escrow querying (backlog #1809).
 *
 * `escrowsByFilters` composes the five single-axis lenses — state,
 * actor, event, settlementRef, overdue — as one AND intersection in
 * a single pass. The earlier suites pin each axis and several
 * two/three-axis intersections (#991, #1048, #1072); this suite pins
 * the capability as a whole, the way an operations patrol actually
 * uses it:
 *
 *  - all five axes together select exactly the escrows satisfying
 *    every condition, and sequential narrowing through the
 *    single-axis selectors (in either order) lands on the same set;
 *  - the settlementRef axis counts only a `RELEASE` entry carrying
 *    the ref: the same string riding a refund (`refundRef`) or an
 *    `ARBITRATE_SPLIT` entry does not match, even though both are
 *    real settlement evidence of a different shape;
 *  - `settlementRef` + `overdue: true` is empty by construction (a
 *    ref needs a RELEASE, a RELEASE is terminal, terminal escrows
 *    are never overdue) — the query reports that empty slice
 *    honestly instead of degrading to a single-axis answer;
 *  - the overdue boundary is inclusive (`now >= deadline`), pinned
 *    at the exact deadline instant and one millisecond before it;
 *  - results are the same live escrow objects in input order, so a
 *    patrol can act on a returned escrow directly; the returned
 *    array itself is a fresh copy, and the call is pure.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  createQuorum,
  dispatchArbitration,
  escrowsByActor,
  escrowsByEvent,
  escrowsByFilters,
  escrowsBySettlementRef,
  escrowsByState,
  expiredEscrows,
  isOverdue,
} from "../src/index.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");
const FUTURE = new Date("2027-01-01T00:00:00.000Z");
// Fixture audit timestamps: pinned strictly before NOW.
const T = [
  "2026-01-02T00:00:00.000Z",
  "2026-02-02T00:00:00.000Z",
  "2026-03-02T00:00:00.000Z",
  "2026-04-02T00:00:00.000Z",
];

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

function quorumWith(n: number) {
  const quorum = createQuorum({ threshold: 5, signers: SIGNERS });
  for (let i = 0; i < n; i++) quorum.approve(SIGNERS[i]!);
  return quorum;
}

function funded(id: string, actor: string, deadline: Date): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", "initial deposit", 1000, { actor, at: T[0]! });
  escrow.setDeadline(deadline);
  return escrow;
}

function disputed(id: string, actor: string, deadline: Date): Escrow {
  const escrow = funded(id, actor, deadline);
  escrow.dispatch("DISPUTE", "buyer claims non-delivery", undefined, {
    actor,
    at: T[1]!,
  });
  return escrow;
}

function released(
  id: string,
  actor: string,
  deadline: Date,
  settlementRef?: string,
): Escrow {
  const escrow = funded(id, actor, deadline);
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: T[1]! });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: T[2]! });
  escrow.dispatch("RELEASE", undefined, undefined, {
    at: T[3]!,
    ...(settlementRef !== undefined ? { settlementRef } : {}),
  });
  return escrow;
}

/** REFUNDED by arbitration, the refund carrying `refundRef` "wire-1". */
function refundedWithRefundRef(id: string, actor: string): Escrow {
  const escrow = disputed(id, actor, PAST);
  dispatchArbitration(escrow, quorumWith(5), "refund", undefined, {
    refundRef: "wire-1",
    at: T[2]!,
  });
  return escrow;
}

/** RELEASED by arbitration split, the split entry carrying ref "wire-1". */
function splitReleased(id: string, actor: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", "initial deposit", 10630, { actor, at: T[0]! });
  escrow.dispatch("DISPUTE", "buyer claims non-delivery", undefined, {
    actor,
    at: T[1]!,
  });
  escrow.setDeadline(PAST);
  dispatchArbitration(escrow, quorumWith(5), "split", undefined, {
    split: { creatorCents: 744100, sponsorCents: 318900 },
    settlementRef: "wire-1",
    at: T[2]!,
  });
  return escrow;
}

/**
 * One operations batch exercising every axis:
 *  ops-1 alice FUNDED overdue        ops-6 bob   RELEASED ref wire-1
 *  ops-2 alice FUNDED current        ops-7 alice RELEASED no ref
 *  ops-3 bob   FUNDED overdue        ops-8 alice REFUNDED refundRef wire-1
 *  ops-4 alice DISPUTED overdue      ops-9 alice split-RELEASED ref wire-1
 *  ops-5 alice RELEASED ref wire-1
 */
function makeBatch(): Escrow[] {
  return [
    funded("ops-1", "alice", PAST),
    funded("ops-2", "alice", FUTURE),
    funded("ops-3", "bob", PAST),
    disputed("ops-4", "alice", PAST),
    released("ops-5", "alice", PAST, "wire-1"),
    released("ops-6", "bob", PAST, "wire-1"),
    released("ops-7", "alice", PAST),
    refundedWithRefundRef("ops-8", "alice"),
    splitReleased("ops-9", "alice"),
  ];
}

function byId(escrows: Escrow[]): string[] {
  return escrows.map((e) => e.id);
}

describe("escrowsByFilters five-axis capability (backlog #1809)", () => {
  it("all five axes together select exactly the escrows satisfying every condition", () => {
    const batch = makeBatch();
    assert.deepEqual(
      byId(
        escrowsByFilters(
          batch,
          {
            state: "RELEASED",
            actor: "alice",
            event: "RELEASE",
            settlementRef: "wire-1",
            overdue: false,
          },
          NOW,
        ),
      ),
      ["ops-5"],
    );
    // Dropping one axis at a time widens the slice predictably:
    // without the actor axis bob's escrow settled under the same
    // wire joins; without the ref axis alice's ref-less release joins.
    assert.deepEqual(
      byId(
        escrowsByFilters(
          batch,
          {
            state: "RELEASED",
            event: "RELEASE",
            settlementRef: "wire-1",
            overdue: false,
          },
          NOW,
        ),
      ),
      ["ops-5", "ops-6"],
    );
    assert.deepEqual(
      byId(
        escrowsByFilters(
          batch,
          {
            state: "RELEASED",
            actor: "alice",
            event: "RELEASE",
            overdue: false,
          },
          NOW,
        ),
      ),
      ["ops-5", "ops-7"],
    );
  });

  it("settlementRef with overdue:true is empty by construction, not a degraded answer", () => {
    const batch = makeBatch();
    // A settlement ref exists only on a RELEASE entry, RELEASE is
    // terminal, and terminal escrows are never overdue — so the
    // intersection is empty even though both axes match escrows on
    // their own.
    assert.deepEqual(
      byId(escrowsByFilters(batch, { settlementRef: "wire-1" }, NOW)),
      ["ops-5", "ops-6"],
    );
    assert.deepEqual(
      byId(escrowsByFilters(batch, { overdue: true }, NOW)),
      ["ops-1", "ops-3", "ops-4"],
    );
    assert.deepEqual(
      escrowsByFilters(
        batch,
        { settlementRef: "wire-1", overdue: true },
        NOW,
      ),
      [],
    );
    assert.deepEqual(
      escrowsByFilters(
        batch,
        {
          state: "RELEASED",
          actor: "alice",
          event: "RELEASE",
          settlementRef: "wire-1",
          overdue: true,
        },
        NOW,
      ),
      [],
    );
  });

  it("sequential narrowing through the single-axis selectors lands on the same set, in either order", () => {
    const batch = makeBatch();
    const combined = escrowsByFilters(
      batch,
      { actor: "alice", event: "FUND", overdue: true },
      NOW,
    );
    const narrowedForward = expiredEscrows(
      escrowsByEvent(escrowsByActor(batch, "alice"), "FUND"),
      NOW,
    );
    const narrowedReverse = escrowsByActor(
      escrowsByEvent(expiredEscrows(batch, NOW), "FUND"),
      "alice",
    );
    assert.deepEqual(byId(combined), ["ops-1", "ops-4"]);
    assert.deepEqual(narrowedForward, combined);
    assert.deepEqual(narrowedReverse, combined);

    const combinedRef = escrowsByFilters(batch, {
      state: "RELEASED",
      actor: "alice",
      settlementRef: "wire-1",
    });
    const narrowedRef = escrowsBySettlementRef(
      escrowsByActor(escrowsByState(batch, "RELEASED"), "alice"),
      "wire-1",
    );
    assert.deepEqual(byId(combinedRef), ["ops-5"]);
    assert.deepEqual(narrowedRef, combinedRef);
  });

  it("each axis on its own agrees with its single-axis selector on the same batch", () => {
    const batch = makeBatch();
    assert.deepEqual(
      escrowsByFilters(batch, { state: "FUNDED" }),
      escrowsByState(batch, "FUNDED"),
    );
    assert.deepEqual(
      escrowsByFilters(batch, { actor: "alice" }),
      escrowsByActor(batch, "alice"),
    );
    assert.deepEqual(
      escrowsByFilters(batch, { event: "DISPUTE" }),
      escrowsByEvent(batch, "DISPUTE"),
    );
    assert.deepEqual(
      escrowsByFilters(batch, { settlementRef: "wire-1" }),
      escrowsBySettlementRef(batch, "wire-1"),
    );
    assert.deepEqual(
      escrowsByFilters(batch, { overdue: true }, NOW),
      expiredEscrows(batch, NOW),
    );
    assert.deepEqual(
      byId(escrowsByFilters(batch, { overdue: false }, NOW)),
      byId(batch.filter((e) => !isOverdue(e, NOW))),
    );
  });

  it("the settlementRef axis counts only a RELEASE entry carrying the ref", () => {
    const batch = makeBatch();
    const refunded = batch[7]!;
    const split = batch[8]!;
    // Both escrows really do carry the string "wire-1" in their
    // audit trail — on the refund side and on the split entry —
    // so their exclusion is the RELEASE-only rule, not a missing
    // reference.
    assert.equal(refunded.history.at(-1)!.event, "ARBITRATE_REFUND");
    assert.equal(refunded.history.at(-1)!.refundRef, "wire-1");
    assert.equal(split.history.at(-1)!.event, "ARBITRATE_SPLIT");
    assert.equal(split.history.at(-1)!.settlementRef, "wire-1");
    assert.equal(split.state, "RELEASED");

    assert.deepEqual(
      byId(escrowsByFilters(batch, { settlementRef: "wire-1" })),
      ["ops-5", "ops-6"],
    );
    // Matching is exact and case-sensitive, like the stored ref.
    assert.deepEqual(
      escrowsByFilters(batch, { settlementRef: "WIRE-1" }),
      [],
    );
    // A release without a ref never matches any ref axis.
    assert.deepEqual(
      byId(
        escrowsByFilters(batch, {
          state: "RELEASED",
          actor: "alice",
          settlementRef: "wire-2",
        }),
      ),
      [],
    );
  });

  it("the ops patrol query: one actor's overdue, still-unsettled escrows", () => {
    const batch = makeBatch();
    const patrol = escrowsByFilters(
      batch,
      { actor: "alice", overdue: true },
      NOW,
    );
    // ops-2 is alice's but current; ops-5/7/8/9 are alice's but
    // settled (terminal escrows are never overdue); ops-3 is
    // overdue but bob's.
    assert.deepEqual(byId(patrol), ["ops-1", "ops-4"]);
    // The results are the same live objects, so the patrol can act
    // on one directly — expiring it through the returned reference
    // moves the batch's escrow.
    assert.equal(patrol[0], batch[0]);
    patrol[0]!.dispatch("EXPIRE", undefined, undefined, {
      at: "2026-06-01T00:00:01.000Z",
    });
    assert.equal(batch[0]!.state, "EXPIRED");
    // And it drops out of the same query on the next patrol pass.
    assert.deepEqual(
      byId(escrowsByFilters(batch, { actor: "alice", overdue: true }, NOW)),
      ["ops-4"],
    );
  });

  it("the overdue boundary is inclusive: exactly at the deadline matches, 1ms before does not", () => {
    const atDeadline = funded("edge-1", "alice", NOW);
    const batch = [atDeadline];
    assert.deepEqual(
      byId(escrowsByFilters(batch, { overdue: true }, NOW)),
      ["edge-1"],
    );
    assert.deepEqual(
      escrowsByFilters(
        batch,
        { overdue: true },
        new Date(NOW.getTime() - 1),
      ),
      [],
    );
    assert.deepEqual(
      byId(
        escrowsByFilters(
          batch,
          { overdue: false },
          new Date(NOW.getTime() - 1),
        ),
      ),
      ["edge-1"],
    );
  });

  it("an empty filter returns a fresh array copy holding the same objects", () => {
    const batch = makeBatch();
    const result = escrowsByFilters(batch, {});
    assert.deepEqual(byId(result), byId(batch));
    assert.notEqual(result, batch);
    result.pop();
    result.push(batch[0]!);
    // Mutating the returned array never reaches the caller's batch.
    assert.equal(batch.length, 9);
    assert.deepEqual(byId(batch), [
      "ops-1", "ops-2", "ops-3", "ops-4", "ops-5",
      "ops-6", "ops-7", "ops-8", "ops-9",
    ]);
  });

  it("is pure under a five-axis query: states, histories, and batch order untouched", () => {
    const batch = makeBatch();
    const before = batch.map((e) => ({
      state: e.state,
      historyLength: e.history.length,
      snapshot: e.toJSON(),
    }));
    const result = escrowsByFilters(
      batch,
      {
        state: "RELEASED",
        actor: "alice",
        event: "RELEASE",
        settlementRef: "wire-1",
        overdue: false,
      },
      NOW,
    );
    assert.deepEqual(byId(result), ["ops-5"]);
    assert.equal(result[0], batch[4]);
    batch.forEach((escrow, i) => {
      assert.equal(escrow.state, before[i]!.state);
      assert.equal(escrow.history.length, before[i]!.historyLength);
      assert.deepEqual(escrow.toJSON(), before[i]!.snapshot);
    });
    assert.deepEqual(byId(batch), [
      "ops-1", "ops-2", "ops-3", "ops-4", "ops-5",
      "ops-6", "ops-7", "ops-8", "ops-9",
    ]);
  });
});
