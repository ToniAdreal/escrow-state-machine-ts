import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  Escrow,
  approvalStatement,
  createQuorum,
  dispatchArbitration,
  restoreQuorum,
} from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

/** Escrow sitting in DISPUTED: CREATED → FUNDED → DISPUTED. */
function disputedEscrow(): Escrow {
  const escrow = new Escrow("esc-1");
  escrow.dispatch("FUND", undefined, 10630);
  escrow.dispatch("DISPUTE");
  assert.equal(escrow.state, "DISPUTED");
  return escrow;
}

interface KeyPair {
  publicKey: import("node:crypto").KeyObject;
  privateKey: import("node:crypto").KeyObject;
}

function ed25519Keys(): KeyPair {
  return generateKeyPairSync("ed25519");
}

/** Mutable clock: the test sets `clock.current` to move time explicitly. */
function mutableClock(startMs: number): { now: () => number; current: number } {
  const clock = { now: () => clock.current, current: startMs };
  return clock;
}

/**
 * Quorum with Ed25519 keys registered for `keyedSigners`, plus a
 * mutable clock when one is passed. `keys` signs the canonical
 * statement for a signer.
 */
function keyedQuorum(
  threshold: number,
  keyedSigners: string[],
  extra: Record<string, unknown> = {}
) {
  const keys = new Map<string, KeyPair>();
  const signerPublicKeys: Record<string, import("node:crypto").KeyObject> = {};
  for (const id of keyedSigners) {
    const pair = ed25519Keys();
    keys.set(id, pair);
    signerPublicKeys[id] = pair.publicKey;
  }
  const quorum = createQuorum({
    threshold,
    signers: SIGNERS,
    signerPublicKeys,
    ...extra,
  });
  return { quorum, keys };
}

/** Sign the canonical approval statement for `signerId` with `pair`. */
function signApproval(pair: KeyPair, signerId: string): Buffer {
  return sign(null, approvalStatement(signerId), pair.privateKey);
}

describe("dispatchArbitration requireVerifiedApprovals", () => {
  it("dispatches when every counted vote is verified", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(2, ["dao-1", "dao-2"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approveSigned("dao-2", signApproval(keys.get("dao-2")!, "dao-2"));

    const state = dispatchArbitration(escrow, quorum, "release", undefined, {
      requireVerifiedApprovals: true,
    });
    assert.equal(state, "RELEASED");
    const last = escrow.history[escrow.history.length - 1];
    assert.equal(last!.event, "ARBITRATE_RELEASE");
    assert.equal(last!.note, "quorum 2/2 [dao-1, dao-2]");
  });

  it("refuses when verified votes are short even though the plain count reaches the threshold", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(2, ["dao-1"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approve("dao-2"); // plain claim: counts for hasQuorum, not for the verified gate
    assert.equal(quorum.approvalCount(), 2);
    assert.equal(quorum.hasQuorum(), true);
    assert.equal(quorum.verifiedApprovalCount(), 1);
    const historyBefore = escrow.history.length;

    assert.throws(
      () =>
        dispatchArbitration(escrow, quorum, "release", undefined, {
          requireVerifiedApprovals: true,
        }),
      /arbitration requires quorum: 1\/2 verified approvals/
    );

    assert.equal(escrow.state, "DISPUTED");
    assert.equal(escrow.history.length, historyBefore);
  });

  it("dispatches when verified votes exactly reach the threshold among mixed votes", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(2, ["dao-1", "dao-3"]);
    quorum.approve("dao-2"); // plain claim first, in approval-time order
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approveSigned("dao-3", signApproval(keys.get("dao-3")!, "dao-3"));

    const state = dispatchArbitration(escrow, quorum, "refund", undefined, {
      requireVerifiedApprovals: true,
    });
    assert.equal(state, "REFUNDED");
    // The audit note names only the votes that counted toward the
    // verified gate — the plain claim is not listed.
    const last = escrow.history[escrow.history.length - 1];
    assert.equal(last!.note, "quorum 2/2 [dao-1, dao-3]");
    // The quorum's own read-only views are unchanged: they still
    // report the full count.
    assert.equal(quorum.approvalCount(), 3);
    assert.deepStrictEqual(quorum.approvals(), ["dao-2", "dao-1", "dao-3"]);
    assert.equal(quorum.verifiedApprovalCount(), 2);
    assert.deepStrictEqual(quorum.verifiedApprovals(), ["dao-1", "dao-3"]);
  });

  it("does not count an expired verified approval", () => {
    const clock = mutableClock(1_000);
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(2, ["dao-1", "dao-2"], {
      now: clock.now,
      maxApprovalAgeMs: 1_000,
    });
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approveSigned("dao-2", signApproval(keys.get("dao-2")!, "dao-2"));
    // Both verified votes are inside the window: the gate passes.
    assert.equal(quorum.verifiedApprovalCount(), 2);

    // Past the window both stop counting — same expiry semantics as
    // hasQuorum(), and the plain gate agrees.
    clock.current = 2_001;
    assert.equal(quorum.verifiedApprovalCount(), 0);
    assert.equal(quorum.approvalCount(), 0);
    assert.equal(quorum.hasQuorum(), false);

    assert.throws(
      () =>
        dispatchArbitration(escrow, quorum, "release", undefined, {
          requireVerifiedApprovals: true,
        }),
      /arbitration requires quorum: 0\/2 verified approvals/
    );
    assert.equal(escrow.state, "DISPUTED");

    // A fresh verified vote after expiry restores the count.
    clock.current = 3_000;
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approveSigned("dao-2", signApproval(keys.get("dao-2")!, "dao-2"));
    assert.equal(quorum.verifiedApprovalCount(), 2);
    assert.equal(
      dispatchArbitration(escrow, quorum, "release", undefined, {
        requireVerifiedApprovals: true,
      }),
      "RELEASED"
    );
  });

  it("counts a plain claim upgraded in place by approveSigned", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(1, ["dao-1"]);
    quorum.approve("dao-1");
    assert.equal(quorum.verifiedApprovalCount(), 0);

    // The signature only proves the earlier approval; the entry keeps
    // its timestamp and becomes verified.
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    assert.equal(quorum.verifiedApprovalCount(), 1);
    assert.deepStrictEqual(quorum.verifiedApprovals(), ["dao-1"]);

    assert.equal(
      dispatchArbitration(escrow, quorum, "release", undefined, {
        requireVerifiedApprovals: true,
      }),
      "RELEASED"
    );
  });

  it("does not count a revoked verified approval", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(2, ["dao-1", "dao-2"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approveSigned("dao-2", signApproval(keys.get("dao-2")!, "dao-2"));
    quorum.revoke("dao-2");
    assert.equal(quorum.verifiedApprovalCount(), 1);
    assert.deepStrictEqual(quorum.verifiedApprovals(), ["dao-1"]);

    assert.throws(
      () =>
        dispatchArbitration(escrow, quorum, "release", undefined, {
          requireVerifiedApprovals: true,
        }),
      /arbitration requires quorum: 1\/2 verified approvals/
    );
    assert.equal(escrow.state, "DISPUTED");
  });

  it("keeps the historical behavior when the option is omitted or false", () => {
    // Plain claims alone still release: the default gate counts
    // verified and unverified approvals identically.
    const escrow = disputedEscrow();
    const quorum = createQuorum({ threshold: 2, signers: SIGNERS });
    quorum.approve("dao-1");
    quorum.approve("dao-2");

    assert.equal(dispatchArbitration(escrow, quorum, "release"), "RELEASED");

    const escrow2 = disputedEscrow();
    const quorum2 = createQuorum({ threshold: 2, signers: SIGNERS });
    quorum2.approve("dao-1");
    quorum2.approve("dao-2");
    assert.equal(
      dispatchArbitration(escrow2, quorum2, "refund", undefined, {
        requireVerifiedApprovals: false,
      }),
      "REFUNDED"
    );
  });

  it("fails fast on a non-boolean option value", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(1, ["dao-1"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));

    for (const bad of ["yes", 1, 0, null, {}, []]) {
      assert.throws(
        () =>
          dispatchArbitration(escrow, quorum, "release", undefined, {
            requireVerifiedApprovals: bad as unknown as boolean,
          }),
        /invalid dispatchArbitration: requireVerifiedApprovals must be a boolean, got /
      );
      // Fail-fast means the escrow is untouched even though the
      // quorum is reached.
      assert.equal(escrow.state, "DISPUTED");
    }
    // The bad values are reported before the gate: a below-threshold
    // quorum with a bad value reports the value error, not quorum.
    const short = createQuorum({ threshold: 5, signers: SIGNERS });
    assert.throws(
      () =>
        dispatchArbitration(escrow, short, "release", undefined, {
          requireVerifiedApprovals: "yes" as unknown as boolean,
        }),
      /invalid dispatchArbitration: requireVerifiedApprovals must be a boolean, got string/
    );
  });

  it("fails closed on a duck-typed quorum without the verified views", () => {
    const escrow = disputedEscrow();
    const quorum = createQuorum({ threshold: 1, signers: SIGNERS });
    quorum.approve("dao-1");
    // Only the three methods the plain gate reads survive.
    const duckTyped = {
      threshold: quorum.threshold,
      hasQuorum: quorum.hasQuorum.bind(quorum),
      approvalCount: quorum.approvalCount.bind(quorum),
      approvals: quorum.approvals.bind(quorum),
    };

    assert.throws(
      () =>
        dispatchArbitration(
          escrow,
          duckTyped as unknown as ReturnType<typeof createQuorum>,
          "release",
          undefined,
          { requireVerifiedApprovals: true }
        ),
      /invalid dispatchArbitration: quorum must provide verifiedApprovalCount\(\) and verifiedApprovals\(\) when requireVerifiedApprovals is set/
    );
    assert.equal(escrow.state, "DISPUTED");

    // The same duck-typed quorum still dispatches under the plain gate.
    assert.equal(
      dispatchArbitration(
        escrow,
        duckTyped as unknown as ReturnType<typeof createQuorum>,
        "release"
      ),
      "RELEASED"
    );
  });

  it("does not consume the idempotency key on a verified-gate rejection", () => {
    const escrow = disputedEscrow();
    const { quorum, keys } = keyedQuorum(2, ["dao-1", "dao-2"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    quorum.approve("dao-2"); // plain claim: not enough verified votes

    assert.throws(
      () =>
        dispatchArbitration(escrow, quorum, "release", undefined, {
          requireVerifiedApprovals: true,
          idempotencyKey: "arb-retry-1",
        }),
      /arbitration requires quorum: 1\/2 verified approvals/
    );

    // Gather the missing verified vote and retry with the same key:
    // the key was never consumed, so the retry succeeds.
    quorum.approveSigned("dao-2", signApproval(keys.get("dao-2")!, "dao-2"));
    assert.equal(
      dispatchArbitration(escrow, quorum, "release", undefined, {
        requireVerifiedApprovals: true,
        idempotencyKey: "arb-retry-1",
      }),
      "RELEASED"
    );
  });

  it("forwards the remaining opts to the dispatch without the flag", () => {
    // The flag is stripped before forwarding: the dispatch rejects
    // unknown option keys, so a leaked flag would surface here as
    // `invalid dispatch options: unknown option "requireVerifiedApprovals"`.
    const escrow = new Escrow("esc-opts");
    escrow.dispatch("FUND", undefined, 10630, { at: "2026-03-01T09:00:00.000Z" });
    escrow.dispatch("DISPUTE", undefined, undefined, { at: "2026-03-02T09:00:00.000Z" });
    const { quorum, keys } = keyedQuorum(1, ["dao-1"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));

    dispatchArbitration(escrow, quorum, "refund", undefined, {
      requireVerifiedApprovals: true,
      actor: "dao-1",
      at: "2026-03-07T13:30:00.000Z",
      idempotencyKey: "arb-opts-1",
    });
    const last = escrow.history[escrow.history.length - 1];
    assert.equal(last!.event, "ARBITRATE_REFUND");
    assert.equal(last!.actor, "dao-1");
    assert.equal(last!.at, "2026-03-07T13:30:00.000Z");
    assert.equal(last!.note, "quorum 1/1 [dao-1]");
  });

  it("verified views read 0 after an unsigned restore until re-verification", () => {
    // The verified-only gate must not trust a plain restore: the
    // snapshot carries no signature to re-verify, so the flags drop.
    const { quorum, keys } = keyedQuorum(1, ["dao-1"]);
    quorum.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    assert.equal(quorum.verifiedApprovalCount(), 1);

    const restored = restoreQuorum(
      { threshold: 1, signers: SIGNERS, signerPublicKeys: { "dao-1": keys.get("dao-1")!.publicKey } },
      quorum.snapshot()
    );
    assert.equal(restored.approvalCount(), 1);
    assert.equal(restored.verifiedApprovalCount(), 0);
    assert.deepStrictEqual(restored.verifiedApprovals(), []);

    const escrow = disputedEscrow();
    assert.throws(
      () =>
        dispatchArbitration(escrow, restored, "release", undefined, {
          requireVerifiedApprovals: true,
        }),
      /arbitration requires quorum: 0\/1 verified approvals/
    );
    assert.equal(escrow.state, "DISPUTED");

    // Re-earning the flag restores the gate.
    restored.approveSigned("dao-1", signApproval(keys.get("dao-1")!, "dao-1"));
    assert.equal(restored.verifiedApprovalCount(), 1);
    assert.equal(
      dispatchArbitration(escrow, restored, "release", undefined, {
        requireVerifiedApprovals: true,
      }),
      "RELEASED"
    );
  });
});
