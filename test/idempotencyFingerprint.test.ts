/**
 * Backlog #1508 — dispatch idempotency keys are bound to the dispatch
 * they first executed, not just to the key string (the escrow mirror
 * of dataquest #1424).
 *
 * Previously `_seenIdempotencyKeys` was a bare `Set<string>`: a key
 * consumed by a PARTIAL_RELEASE of $100 would silently no-op a later
 * PARTIAL_RELEASE of $200 replayed under the same key, and the caller
 * would believe the $200 release had happened. Now each consumed key
 * carries a fingerprint (event + actor + amount + settlementRef +
 * refundRef + splitCents + evidence; `at`, `expectedSeq`, and `note`
 * are deliberately excluded — a legitimate retry may carry a fresh
 * timestamp or seq, and a note is annotation, not payment identity):
 *  - same key + same fingerprint: still a full no-op (no append, no
 *    listener, no transition validation)
 *  - same key + different fingerprint: `dispatch conflict:
 *    idempotency key "<key>" was already used for <event>, got <event>`
 *    — a loud rejection, no mutation, no key re-consumed
 *  - the fingerprint survives `toJSON()`/`fromJSON()` in the
 *    `idempotencyKeyFingerprints` record (the bare `idempotencyKeys`
 *    list stays for backward compatibility), and `fromHistory()` can
 *    re-attach it via `EscrowOptions.idempotencyKeyFingerprints`
 *  - legacy bare keys (seeded, or restored from a pre-fingerprint
 *    snapshot) keep the old any-event no-op — the binding is recorded
 *    where the dispatch happened, never invented afterwards
 *  - `diffEscrowSnapshots` reports a binding change as
 *    `idempotencyKeyFingerprintsChanged`, even when the key set is
 *    identical
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Escrow, diffEscrowSnapshots } from "../src/index.js";
import type { EscrowSnapshot } from "../src/index.js";

const T1 = "2026-03-10T09:00:00.000Z";
const T2 = "2026-03-10T09:05:00.000Z";

/** Escrow funded with the golden deposit, one entry, no key consumed. */
function fundedEscrow(id: string): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", "sponsor deposit", 10630, { at: T1 });
  return escrow;
}

/** Escrow driven to VERIFIED, ready for a RELEASE. */
function verifiedEscrow(id: string): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("SUBMIT_MILESTONE", "creator delivers KPI bundle", undefined, {
    at: "2026-03-10T10:00:00.000Z",
  });
  escrow.dispatch("VERIFY_PASS", "oracle attestation ok", undefined, {
    at: "2026-03-10T11:00:00.000Z",
    evidence: "chainlink-req-123",
  });
  return escrow;
}

/** Escrow driven to DISPUTED, ready for an arbitration outcome. */
function disputedEscrow(id: string): Escrow {
  const escrow = fundedEscrow(id);
  escrow.dispatch("DISPUTE", "sponsor contests the milestone", undefined, {
    at: "2026-03-10T10:00:00.000Z",
  });
  return escrow;
}

describe("dispatch idempotency-key fingerprints (backlog #1508)", () => {
  it("same key, same PARTIAL_RELEASE payload is still a no-op", () => {
    const escrow = fundedEscrow("fp-1");
    const seen: string[] = [];
    escrow.subscribe((event) => {
      seen.push(event);
    });
    assert.equal(
      escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        at: T2,
        idempotencyKey: "rel-1",
      }),
      "FUNDED",
    );
    const returned = escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      at: T2,
      idempotencyKey: "rel-1",
    });
    assert.equal(returned, "FUNDED");
    assert.equal(escrow.history.length, 2);
    assert.deepEqual(seen, ["PARTIAL_RELEASE"]);
  });

  it("same key, different event throws a dispatch conflict and changes nothing", () => {
    const escrow = fundedEscrow("fp-2");
    const seen: string[] = [];
    escrow.subscribe((event) => {
      seen.push(event);
    });
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      at: T2,
      idempotencyKey: "k",
    });
    assert.throws(
      () =>
        escrow.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for PARTIAL_RELEASE, got SUBMIT_MILESTONE/,
    );
    assert.equal(escrow.state, "FUNDED");
    assert.equal(escrow.history.length, 2);
    assert.deepEqual(seen, ["PARTIAL_RELEASE"]);
    // The conflict consumed nothing: the original replay still no-ops,
    // and a fresh key still executes.
    assert.equal(
      escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    escrow.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
      idempotencyKey: "k2",
    });
    assert.equal(escrow.state, "MILESTONE_SUBMITTED");
    assert.equal(escrow.history.length, 3);
  });

  it("same key, PARTIAL_RELEASE $100 then $200 throws (the $200 is not silently swallowed)", () => {
    const escrow = fundedEscrow("fp-3");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      at: T2,
      idempotencyKey: "rel-1",
    });
    // The exact retry is still a no-op.
    assert.equal(
      escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        idempotencyKey: "rel-1",
      }),
      "FUNDED",
    );
    assert.equal(escrow.history.length, 2);
    // A different amount under the same key is a different release.
    assert.throws(
      () =>
        escrow.dispatch("PARTIAL_RELEASE", "second tranche", 200, {
          idempotencyKey: "rel-1",
        }),
      /dispatch conflict: idempotency key "rel-1" was already used for PARTIAL_RELEASE, got PARTIAL_RELEASE/,
    );
    assert.equal(escrow.history.length, 2);
    assert.equal(escrow.state, "FUNDED");
  });

  it("same key, same event, different actor throws", () => {
    const escrow = fundedEscrow("fp-4");
    escrow.dispatch("FUND", "top-up", 500, {
      actor: "sponsor",
      idempotencyKey: "k",
    });
    assert.throws(
      () =>
        escrow.dispatch("FUND", "top-up", 500, {
          actor: "treasurer",
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for FUND, got FUND/,
    );
    assert.equal(escrow.history.length, 2);
  });

  it("same key, same event, different settlementRef throws", () => {
    const escrow = verifiedEscrow("fp-5");
    escrow.dispatch("RELEASE", "pay out", undefined, {
      settlementRef: "wire-1",
      idempotencyKey: "rel",
    });
    assert.equal(escrow.state, "RELEASED");
    // The exact retry is still a no-op.
    assert.equal(
      escrow.dispatch("RELEASE", "pay out", undefined, {
        settlementRef: "wire-1",
        idempotencyKey: "rel",
      }),
      "RELEASED",
    );
    // Same event, different reference: a different transfer.
    assert.throws(
      () =>
        escrow.dispatch("RELEASE", "pay out", undefined, {
          settlementRef: "wire-2",
          idempotencyKey: "rel",
        }),
      /dispatch conflict: idempotency key "rel" was already used for RELEASE, got RELEASE/,
    );
    // Adding a reference the first call omitted is a different dispatch too.
    const escrow2 = verifiedEscrow("fp-5b");
    escrow2.dispatch("RELEASE", "pay out", undefined, {
      idempotencyKey: "rel",
    });
    assert.throws(
      () =>
        escrow2.dispatch("RELEASE", "pay out", undefined, {
          settlementRef: "wire-1",
          idempotencyKey: "rel",
        }),
      /dispatch conflict: idempotency key "rel" was already used for RELEASE, got RELEASE/,
    );
    assert.equal(escrow.history.length, 4);
  });

  it("same key, same event, different refundRef throws", () => {
    const escrow = disputedEscrow("fp-6");
    escrow.dispatch("ARBITRATE_REFUND", "refund to sponsor", undefined, {
      refundRef: "refund-1",
      idempotencyKey: "rf",
    });
    assert.equal(escrow.state, "REFUNDED");
    assert.throws(
      () =>
        escrow.dispatch("ARBITRATE_REFUND", "refund to sponsor", undefined, {
          refundRef: "refund-2",
          idempotencyKey: "rf",
        }),
      /dispatch conflict: idempotency key "rf" was already used for ARBITRATE_REFUND, got ARBITRATE_REFUND/,
    );
    assert.equal(escrow.history.length, 3);
  });

  it("same key, same event, different splitCents throws", () => {
    const escrow = disputedEscrow("fp-7");
    escrow.dispatch("ARBITRATE_SPLIT", "split 70/30", undefined, {
      split: { creatorCents: 744100, sponsorCents: 318900 },
      idempotencyKey: "sp",
    });
    assert.equal(escrow.state, "RELEASED");
    // The exact retry is still a no-op.
    assert.equal(
      escrow.dispatch("ARBITRATE_SPLIT", "split 70/30", undefined, {
        split: { creatorCents: 744100, sponsorCents: 318900 },
        idempotencyKey: "sp",
      }),
      "RELEASED",
    );
    // A different division under the same key is a different ruling,
    // even though both splits sum to the same locked balance.
    assert.throws(
      () =>
        escrow.dispatch("ARBITRATE_SPLIT", "split 60/40", undefined, {
          split: { creatorCents: 637800, sponsorCents: 425200 },
          idempotencyKey: "sp",
        }),
      /dispatch conflict: idempotency key "sp" was already used for ARBITRATE_SPLIT, got ARBITRATE_SPLIT/,
    );
    assert.equal(escrow.history.length, 3);
  });

  it("same key, same event, different evidence throws", () => {
    const escrow = fundedEscrow("fp-8");
    escrow.dispatch("SUBMIT_MILESTONE", "creator delivers KPI bundle", undefined, {
      at: "2026-03-10T10:00:00.000Z",
    });
    escrow.dispatch("VERIFY_PASS", "oracle attestation ok", undefined, {
      evidence: "chainlink-req-1",
      idempotencyKey: "v",
    });
    assert.throws(
      () =>
        escrow.dispatch("VERIFY_PASS", "oracle attestation ok", undefined, {
          evidence: "chainlink-req-2",
          idempotencyKey: "v",
        }),
      /dispatch conflict: idempotency key "v" was already used for VERIFY_PASS, got VERIFY_PASS/,
    );
    assert.equal(escrow.history.length, 3);
  });

  it("same key, same dispatch, different note still no-ops (note is excluded from the fingerprint)", () => {
    const escrow = fundedEscrow("fp-9");
    escrow.dispatch("PARTIAL_RELEASE", "first attempt", 100, {
      at: T2,
      idempotencyKey: "k",
    });
    // A retry may carry a different annotation: that is not payment
    // identity, so the replay still dedupes.
    const returned = escrow.dispatch("PARTIAL_RELEASE", "redelivery after timeout", 100, {
      at: T2,
      idempotencyKey: "k",
    });
    assert.equal(returned, "FUNDED");
    assert.equal(escrow.history.length, 2);
    assert.equal(escrow.history[1]!.note, "first attempt");
  });

  it("same key, same dispatch, different at still no-ops (at is excluded from the fingerprint)", () => {
    const escrow = fundedEscrow("fp-10");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      at: T1,
      idempotencyKey: "k",
    });
    // A retry may carry a fresh timestamp: that is not payment
    // identity, so the replay still dedupes.
    const returned = escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      at: T2,
      idempotencyKey: "k",
    });
    assert.equal(returned, "FUNDED");
    assert.equal(escrow.history.length, 2);
    assert.equal(escrow.history[1]!.at, T1);
  });

  it("amounts compare by recorded cents, not by raw sub-cent input", () => {
    const escrow = fundedEscrow("fp-11");
    escrow.dispatch("FUND", "sub-cent top-up", 100.015, {
      idempotencyKey: "k",
    });
    assert.equal(escrow.history[1]!.amount, 100.02);
    // A different raw input that records the same cent value is the
    // same dispatch.
    assert.equal(
      escrow.dispatch("FUND", "sub-cent top-up", 100.024, {
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    assert.equal(escrow.history.length, 2);
    // A raw input that records a different cent value is not.
    assert.throws(
      () =>
        escrow.dispatch("FUND", "sub-cent top-up", 100.014, {
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for FUND, got FUND/,
    );
    assert.equal(escrow.history.length, 2);
  });

  it("the conflict is checked before transition and RBAC, so it reports itself, not them", () => {
    const escrow = new Escrow("fp-12", {
      rolePolicy: { SUBMIT_MILESTONE: ["creator"] },
    });
    escrow.dispatch("FUND", "sponsor deposit", 10630, {
      actor: "sponsor",
      idempotencyKey: "k",
    });
    escrow.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
      actor: "creator",
      idempotencyKey: "k2",
    });
    // SUBMIT_MILESTONE under the old key: actor "sponsor" is not in
    // the SUBMIT_MILESTONE allowlist, so RBAC would reject — but the
    // key conflict reports first, before RBAC is consulted.
    assert.throws(
      () =>
        escrow.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
          actor: "sponsor",
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for FUND, got SUBMIT_MILESTONE/,
    );
    // And a replay of the stale original event reports the conflict,
    // not the invalid transition it would otherwise be.
    assert.throws(
      () =>
        escrow.dispatch("FUND", "sponsor deposit", 10630, {
          actor: "sponsor",
          idempotencyKey: "k2",
        }),
      /dispatch conflict: idempotency key "k2" was already used for SUBMIT_MILESTONE, got FUND/,
    );
    assert.equal(escrow.history.length, 2);
  });

  it("a failed dispatch consumes no key, so the corrected retry records its own fingerprint", () => {
    const escrow = new Escrow("fp-13");
    assert.throws(
      () =>
        escrow.dispatch("SUBMIT_MILESTONE", "bad", undefined, {
          idempotencyKey: "k",
        }),
      /invalid transition/,
    );
    // The corrected dispatch under the same key executes — and binds
    // the key to FUND, not to the failed SUBMIT_MILESTONE.
    escrow.dispatch("FUND", "sponsor deposit", 10630, {
      idempotencyKey: "k",
    });
    assert.throws(
      () =>
        escrow.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for FUND, got SUBMIT_MILESTONE/,
    );
    assert.equal(
      escrow.dispatch("FUND", "sponsor deposit", 10630, {
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    assert.equal(escrow.history.length, 1);
  });

  it("snapshot round-trip preserves the binding; a legacy snapshot restores bare keys", () => {
    const escrow = fundedEscrow("fp-14");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      actor: "treasurer",
      at: T2,
      idempotencyKey: "k",
    });
    const snap = escrow.toJSON();
    assert.deepEqual(snap.idempotencyKeys, ["k"]);
    assert.deepEqual(snap.idempotencyKeyFingerprints, {
      k: { event: "PARTIAL_RELEASE", actor: "treasurer", amount: 100 },
    });
    const restored = Escrow.fromJSON(snap);
    assert.equal(
      restored.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        actor: "treasurer",
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    assert.throws(
      () =>
        restored.dispatch("PARTIAL_RELEASE", "second tranche", 200, {
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for PARTIAL_RELEASE, got PARTIAL_RELEASE/,
    );
    assert.equal(restored.history.length, 2);
    // A snapshot from before fingerprints existed carries no record:
    // its keys restore as legacy bare keys and dedupe any event.
    const legacy = escrow.toJSON();
    delete legacy.idempotencyKeyFingerprints;
    const legacyRestored = Escrow.fromJSON(legacy);
    assert.equal(
      legacyRestored.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    assert.equal(legacyRestored.history.length, 2);
  });

  it("snapshot fingerprint validation is fail-closed", () => {
    const escrow = fundedEscrow("fp-15");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      idempotencyKey: "k",
    });
    const base = escrow.toJSON();
    // Unknown event in a fingerprint.
    assert.throws(
      () =>
        Escrow.fromJSON({
          ...base,
          idempotencyKeyFingerprints: { k: { event: "NOPE" } },
        }),
      /invalid snapshot: idempotencyKeyFingerprints\["k"\] has unknown event NOPE/,
    );
    // Fingerprint for a key the escrow never consumed.
    assert.throws(
      () =>
        Escrow.fromJSON({
          ...base,
          idempotencyKeyFingerprints: { ghost: { event: "FUND" } },
        }),
      /invalid snapshot: idempotencyKeyFingerprints key "ghost" has no matching idempotencyKeys entry/,
    );
    // Non-record fingerprints value.
    for (const bad of ["k", 42, ["k"]] as unknown[]) {
      assert.throws(
        () =>
          Escrow.fromJSON({
            ...base,
            idempotencyKeyFingerprints: bad,
          }),
        /invalid snapshot: idempotencyKeyFingerprints must be an object mapping idempotency keys to fingerprints/,
      );
    }
    // Unknown field inside a fingerprint.
    assert.throws(
      () =>
        Escrow.fromJSON({
          ...base,
          idempotencyKeyFingerprints: {
            k: { event: "PARTIAL_RELEASE", at: "2026-03-10T09:00:00.000Z" },
          },
        }),
      /invalid snapshot: idempotencyKeyFingerprints\["k"\] has unknown field "at"/,
    );
    // Bad payload field inside a fingerprint.
    assert.throws(
      () =>
        Escrow.fromJSON({
          ...base,
          idempotencyKeyFingerprints: {
            k: { event: "PARTIAL_RELEASE", amount: -1 },
          },
        }),
      /invalid snapshot: idempotencyKeyFingerprints\["k"\] amount must be a non-negative finite number/,
    );
    // Bad split inside a fingerprint.
    assert.throws(
      () =>
        Escrow.fromJSON({
          ...base,
          idempotencyKeyFingerprints: {
            k: {
              event: "ARBITRATE_SPLIT",
              splitCents: { creatorCents: -1, sponsorCents: 0 },
            },
          },
        }),
      /invalid snapshot: idempotencyKeyFingerprints\["k"\] splitCents creatorCents must be a non-negative safe integer number of cents/,
    );
    // A snapshot with fingerprints but no key list cannot name a key.
    assert.throws(
      () =>
        Escrow.fromJSON({
          ...base,
          idempotencyKeys: undefined,
          idempotencyKeyFingerprints: { k: { event: "FUND" } },
        }),
      /invalid snapshot: idempotencyKeyFingerprints key "k" has no matching idempotencyKeys entry/,
    );
  });

  it("fromHistory re-attaches bare keys as legacy, and fingerprints when given", () => {
    const escrow = fundedEscrow("fp-16");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      actor: "treasurer",
      at: T2,
      idempotencyKey: "k",
    });
    // Bare re-attachment: the legacy any-event no-op is preserved.
    const legacy = Escrow.fromHistory(escrow.id, escrow.history, {
      idempotencyKeys: ["k"],
    });
    assert.equal(
      legacy.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    assert.equal(legacy.history.length, 2);
    // Fingerprinted re-attachment: the binding is restored.
    const bound = Escrow.fromHistory(escrow.id, escrow.history, {
      idempotencyKeys: ["k"],
      idempotencyKeyFingerprints: {
        k: { event: "PARTIAL_RELEASE", actor: "treasurer", amount: 100 },
      },
    });
    assert.equal(
      bound.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        actor: "treasurer",
        idempotencyKey: "k",
      }),
      "FUNDED",
    );
    assert.throws(
      () =>
        bound.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
          idempotencyKey: "k",
        }),
      /dispatch conflict: idempotency key "k" was already used for PARTIAL_RELEASE, got SUBMIT_MILESTONE/,
    );
    // A fingerprint for a key that was not seeded is a construction error.
    assert.throws(
      () =>
        Escrow.fromHistory(escrow.id, escrow.history, {
          idempotencyKeys: ["k"],
          idempotencyKeyFingerprints: {
            ghost: { event: "FUND" },
          },
        }),
      /invalid option: idempotencyKeyFingerprints key "ghost" has no matching idempotencyKeys entry/,
    );
    assert.throws(
      () =>
        new Escrow("fp-16b", {
          idempotencyKeys: ["k"],
          idempotencyKeyFingerprints: {
            k: { event: "NOPE" as never },
          },
        }),
      /invalid option: idempotencyKeyFingerprints\["k"\] has unknown event NOPE/,
    );
  });

  it("constructor-seeded keys are legacy bare keys and dedupe any event", () => {
    const escrow = new Escrow("fp-17", { idempotencyKeys: ["seed-1"] });
    // The seed was never consumed by a dispatch, so no binding exists:
    // the key dedupes whatever event it is replayed under.
    assert.equal(
      escrow.dispatch("FUND", "first", 1000, { idempotencyKey: "seed-1" }),
      "CREATED",
    );
    assert.equal(escrow.history.length, 0);
    // An escrow seeded with a fingerprint binds that key instead: the
    // seeded binding is { event: "FUND" } with no amount, so only an
    // amount-free FUND replay matches it (a FUND carrying money is a
    // different dispatch from the recorded one).
    const bound = new Escrow("fp-17b", {
      idempotencyKeys: ["seed-1"],
      idempotencyKeyFingerprints: { "seed-1": { event: "FUND" } },
    });
    assert.equal(
      bound.dispatch("FUND", "first", undefined, {
        idempotencyKey: "seed-1",
      }),
      "CREATED",
    );
    assert.throws(
      () =>
        bound.dispatch("FUND", "first", 1000, { idempotencyKey: "seed-1" }),
      /dispatch conflict: idempotency key "seed-1" was already used for FUND, got FUND/,
    );
    assert.throws(
      () =>
        bound.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
          idempotencyKey: "seed-1",
        }),
      /dispatch conflict: idempotency key "seed-1" was already used for FUND, got SUBMIT_MILESTONE/,
    );
  });

  it("diffEscrowSnapshots reports a fingerprint change even when the key set is identical", () => {
    const escrow = fundedEscrow("fp-18");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      actor: "treasurer",
      at: T2,
      idempotencyKey: "k",
    });
    const a = escrow.toJSON();
    const restored = Escrow.fromJSON(a);
    // Same key set, same binding: no change.
    assert.deepEqual(diffEscrowSnapshots(a, restored.toJSON()), {});
    // Same key set, binding dropped (a legacy restore): the binding moved.
    const legacy = restored.toJSON();
    delete legacy.idempotencyKeyFingerprints;
    assert.deepEqual(diffEscrowSnapshots(a, legacy), {
      idempotencyKeyFingerprintsChanged: true,
    });
    // Same key set, binding changed (a different actor recorded): also
    // a change, even though the key list is byte-identical.
    const rebound = restored.toJSON();
    rebound.idempotencyKeyFingerprints = {
      k: { event: "PARTIAL_RELEASE", actor: "sponsor", amount: 100 },
    };
    assert.deepEqual(diffEscrowSnapshots(a, rebound), {
      idempotencyKeyFingerprintsChanged: true,
    });
    // A key consumed between snapshots still reports the key-set flag
    // alongside the new binding flag.
    const before = escrow.toJSON();
    escrow.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
      at: "2026-03-11T09:00:00.000Z",
      idempotencyKey: "k2",
    });
    const diff = diffEscrowSnapshots(before, escrow.toJSON());
    assert.equal(diff.idempotencyKeysChanged, true);
    assert.equal(diff.idempotencyKeyFingerprintsChanged, true);
  });

  it("fromJSON unions opts fingerprints with the snapshot record; opts wins a same-key clash", () => {
    const escrow = fundedEscrow("fp-19");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      actor: "treasurer",
      at: T2,
      idempotencyKey: "snap-key",
    });
    const snapshot = escrow.toJSON();
    // An opts fingerprint for a snapshot-only key is accepted without
    // re-listing the key: fromJSON validates it against the union.
    const rebound = Escrow.fromJSON(snapshot, {
      idempotencyKeyFingerprints: {
        "snap-key": { event: "PARTIAL_RELEASE", actor: "sponsor", amount: 100 },
      },
    });
    assert.throws(
      () =>
        rebound.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
          actor: "treasurer",
          idempotencyKey: "snap-key",
        }),
      /dispatch conflict: idempotency key "snap-key" was already used for PARTIAL_RELEASE, got PARTIAL_RELEASE/,
    );
    assert.equal(
      rebound.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        actor: "sponsor",
        idempotencyKey: "snap-key",
      }),
      "FUNDED",
    );
    // A wholly new opts key + fingerprint joins the snapshot's record.
    const extended = Escrow.fromJSON(snapshot, {
      idempotencyKeys: ["opts-key"],
      idempotencyKeyFingerprints: {
        "opts-key": { event: "SUBMIT_MILESTONE" },
      },
    });
    assert.equal(
      extended.dispatch("SUBMIT_MILESTONE", "milestone", undefined, {
        idempotencyKey: "opts-key",
      }),
      "FUNDED",
    );
    assert.throws(
      () =>
        extended.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
          idempotencyKey: "opts-key",
        }),
      /dispatch conflict: idempotency key "opts-key" was already used for SUBMIT_MILESTONE, got PARTIAL_RELEASE/,
    );
    // And the snapshot's own binding still holds for its key.
    assert.equal(
      extended.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
        actor: "treasurer",
        idempotencyKey: "snap-key",
      }),
      "FUNDED",
    );
    // A fingerprint for a key in neither source is still rejected.
    assert.throws(
      () =>
        Escrow.fromJSON(snapshot, {
          idempotencyKeyFingerprints: {
            ghost: { event: "FUND" },
          },
        }),
      /invalid option: idempotencyKeyFingerprints key "ghost" has no matching idempotencyKeys entry/,
    );
  });

  it("a stale expectedSeq still reports its conflict before the idempotency dedupe", () => {
    const escrow = fundedEscrow("fp-20");
    escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
      idempotencyKey: "k",
    });
    // Same key, same dispatch, but a stale seq: the seq conflict wins,
    // exactly as before fingerprints existed.
    assert.throws(
      () =>
        escrow.dispatch("PARTIAL_RELEASE", "first tranche", 100, {
          idempotencyKey: "k",
          expectedSeq: 0,
        }),
      /dispatch conflict: expected seq 0 but escrow is at seq 2/,
    );
    assert.equal(escrow.history.length, 2);
  });
});
