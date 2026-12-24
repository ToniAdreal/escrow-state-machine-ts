import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  calculateDeposit,
  openPayoutDestinationGuard,
  verifyPayoutDestinationAuditLog,
} from "../src/index.js";
import type { PayoutDestinationGuard } from "../src/index.js";

const T0 = Date.parse("2026-12-24T00:00:00.000Z");
const COOLDOWN = 72 * 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const DEST_A = "0x1111111111111111111111111111111111111111";
const DEST_B = "0x2222222222222222222222222222222222222222";
const DEST_C = "0x3333333333333333333333333333333333333333";

/** Escrow in VERIFIED, ready to RELEASE, timestamps pinned before T0. */
function verifiedEscrow(id = "esc-payout"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630, { at: iso(T0 - 3000) });
  escrow.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: iso(T0 - 2000) });
  escrow.dispatch("VERIFY_PASS", undefined, undefined, { at: iso(T0 - 1000) });
  assert.equal(escrow.state, "VERIFIED");
  return escrow;
}

function fundedEscrow(id = "esc-payout-funded"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630, { at: iso(T0 - 1000) });
  return escrow;
}

function openGuard(
  escrow: Escrow,
  extra: Partial<Parameters<typeof openPayoutDestinationGuard>[1]> = {}
): PayoutDestinationGuard {
  return openPayoutDestinationGuard(escrow, {
    cooldownMs: COOLDOWN,
    now: () => T0,
    ...extra,
  });
}

describe("payout destination cooldown (backlog #1881)", () => {
  it("first registration is exempt by default and release proceeds", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    const entry = guard.registerDestination(DEST_A, { actor: "creator", atMs: T0 });
    assert.equal(entry.kind, "registered");
    assert.equal(entry.cooldownUntil, undefined);
    const status = guard.status(T0);
    assert.equal(status.destination, DEST_A);
    assert.equal(status.cooldownActive, false);
    assert.equal(status.remainingMs, 0);
    assert.equal(status.changeCount, 0);
    assert.equal(
      guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 1000) }),
      "RELEASED"
    );
  });

  it("a change freezes RELEASE with named rejection and remaining time", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { atMs: T0 });
    const changed = guard.registerDestination(DEST_B, { actor: "creator", atMs: T0 + 10_000 });
    assert.equal(changed.kind, "changed");
    assert.equal(changed.previousDestination, DEST_A);
    assert.equal(changed.cooldownUntil, iso(T0 + 10_000 + COOLDOWN));

    const historyBefore = escrow.history.length;
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 10_000 + 3600_000) }),
      (err: Error) => {
        assert.match(err.message, /payout destination cooldown: RELEASE blocked until/);
        assert.match(err.message, new RegExp(`${COOLDOWN - 3600_000}ms remaining`));
        return true;
      }
    );
    // Blocked attempt leaves the escrow untouched and is audited.
    assert.equal(escrow.state, "VERIFIED");
    assert.equal(escrow.history.length, historyBefore);
    const log = guard.auditLog();
    assert.deepEqual(log.map((e) => e.kind), ["registered", "changed", "release-blocked"]);
    assert.equal(log[2]!.event, "RELEASE");
    assert.equal(log[2]!.remainingMs, COOLDOWN - 3600_000);
  });

  it("exact boundary: one ms before cooldown end blocks, at the end releases", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { atMs: T0 });
    guard.registerDestination(DEST_B, { atMs: T0 });
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + COOLDOWN - 1) }),
      /1ms remaining/
    );
    assert.equal(
      guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + COOLDOWN) }),
      "RELEASED"
    );
    assert.equal(guard.status(T0 + COOLDOWN).cooldownActive, false);
    assert.equal(guard.status(T0 + COOLDOWN).remainingMs, 0);
  });

  it("unchanged re-registration neither starts nor extends a cooldown", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { atMs: T0 });
    const again = guard.registerDestination(DEST_A, { atMs: T0 + 5000 });
    assert.equal(again.kind, "unchanged");
    assert.equal(guard.status(T0 + 5000).cooldownActive, false);
    // Inside a real cooldown, re-registering the new destination
    // must not push the end out.
    guard.registerDestination(DEST_B, { atMs: T0 + 10_000 });
    guard.registerDestination(DEST_B, { atMs: T0 + 20_000 });
    assert.equal(guard.status(T0 + 20_000).cooldownUntil, iso(T0 + 10_000 + COOLDOWN));
    assert.equal(guard.status(T0 + 20_000).changeCount, 1);
  });

  it("a second change inside the cooldown re-arms from the newest change", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { atMs: T0 });
    guard.registerDestination(DEST_B, { atMs: T0 });
    guard.registerDestination(DEST_C, { atMs: T0 + COOLDOWN - 1000 });
    assert.equal(
      guard.status(T0 + COOLDOWN).cooldownUntil,
      iso(T0 + COOLDOWN - 1000 + COOLDOWN)
    );
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + COOLDOWN) }),
      /payout destination cooldown/
    );
    assert.equal(guard.status(T0 + COOLDOWN).changeCount, 2);
  });

  it("first registration cools down when firstRegistrationExempt is false", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow, { firstRegistrationExempt: false });
    const entry = guard.registerDestination(DEST_A, { atMs: T0 });
    assert.equal(entry.cooldownUntil, iso(T0 + COOLDOWN));
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 1) }),
      /payout destination cooldown/
    );
    assert.equal(
      guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + COOLDOWN) }),
      "RELEASED"
    );
  });

  it("release without any destination is blocked by name; advisory mode passes", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0) }),
      /payout destination required: RELEASE blocked/
    );
    assert.equal(escrow.state, "VERIFIED");
    assert.equal(guard.auditLog()[0]!.kind, "release-blocked");

    const advisory = openGuard(verifiedEscrow("esc-advisory"), {
      requireDestination: false,
    });
    assert.equal(
      advisory.dispatch("RELEASE", undefined, undefined, { at: iso(T0) }),
      "RELEASED"
    );
  });

  it("PARTIAL_RELEASE and arbitration creator-leg events respect the cooldown; refunds do not", () => {
    const funded = fundedEscrow();
    const guard = openGuard(funded);
    guard.registerDestination(DEST_A, { atMs: T0 });
    guard.registerDestination(DEST_B, { atMs: T0 });
    assert.throws(
      () => guard.dispatch("PARTIAL_RELEASE", undefined, 100, { at: iso(T0 + 1000) }),
      /PARTIAL_RELEASE blocked/
    );

    const disputed = fundedEscrow("esc-disputed");
    disputed.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 - 500) });
    const dGuard = openGuard(disputed);
    dGuard.registerDestination(DEST_A, { atMs: T0 });
    dGuard.registerDestination(DEST_B, { atMs: T0 });
    assert.throws(
      () => dGuard.dispatch("ARBITRATE_RELEASE", undefined, undefined, { at: iso(T0 + 1000) }),
      /ARBITRATE_RELEASE blocked/
    );
    assert.throws(
      () =>
        dGuard.dispatch("ARBITRATE_SPLIT", undefined, undefined, {
          at: iso(T0 + 2000),
          split: { creatorCents: 500000, sponsorCents: 563000 },
        }),
      /ARBITRATE_SPLIT blocked/
    );
    // Refund returns money to the sponsor: never frozen by a change.
    assert.equal(
      dGuard.dispatch("ARBITRATE_REFUND", undefined, undefined, { at: iso(T0 + 3000) }),
      "REFUNDED"
    );
  });

  it("non-release events pass through during a cooldown", () => {
    const escrow = fundedEscrow();
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { atMs: T0 });
    guard.registerDestination(DEST_B, { atMs: T0 });
    assert.equal(
      guard.dispatch("SUBMIT_MILESTONE", undefined, undefined, { at: iso(T0 + 1000) }),
      "MILESTONE_SUBMITTED"
    );
    assert.equal(
      guard.dispatch("VERIFY_PASS", undefined, undefined, { at: iso(T0 + 2000) }),
      "VERIFIED"
    );
  });

  it("status remainingMs recomputes from the read time", () => {
    const guard = openGuard(verifiedEscrow());
    guard.registerDestination(DEST_A, { atMs: T0 });
    guard.registerDestination(DEST_B, { atMs: T0 + 60_000 });
    assert.equal(guard.status(T0 + 60_000).remainingMs, COOLDOWN);
    assert.equal(guard.status(T0 + 60_000 + 1234).remainingMs, COOLDOWN - 1234);
    assert.equal(guard.status(T0 + 60_000 + COOLDOWN).remainingMs, 0);
    assert.equal(guard.status(T0 + 60_000).lastChangedAt, iso(T0 + 60_000));
    assert.equal(guard.status(T0 + 60_000).registeredAt, iso(T0));
  });

  it("audit log is hash-chained and tampering breaks verification", () => {
    const guard = openGuard(verifiedEscrow());
    guard.registerDestination(DEST_A, { actor: "creator", atMs: T0 });
    guard.registerDestination(DEST_B, { actor: "attacker", atMs: T0 + 1000 });
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 2000) }),
      /cooldown/
    );
    const log = guard.auditLog();
    assert.equal(verifyPayoutDestinationAuditLog(log), true);
    assert.equal(log[0]!.prevHash, "genesis");
    assert.equal(log[1]!.prevHash, log[0]!.hash);
    const tampered = log.map((e, i) =>
      i === 1 ? { ...e, destination: DEST_A } : e
    );
    assert.equal(verifyPayoutDestinationAuditLog(tampered), false);
    const dropped = [log[0]!, log[2]!];
    assert.equal(verifyPayoutDestinationAuditLog(dropped), false);
    assert.equal(verifyPayoutDestinationAuditLog([]), true);
  });

  it("settlement report carries the payout-destination status", () => {
    const escrow = verifiedEscrow();
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { atMs: T0 });
    guard.registerDestination(DEST_B, { atMs: T0 });
    guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + COOLDOWN) });
    const deposit = calculateDeposit({
      creatorPool: 10000,
      baseFee: 600,
      complexityMultiplier: 1.0,
      loyaltyDiscount: 30,
      oracleFee: 60,
    });
    const report = guard.settlementReport(deposit, {
      currency: "USD",
      settlement: { proFeeBps: 500 },
      atMs: T0 + COOLDOWN,
    });
    assert.equal(report.escrowId, escrow.id);
    assert.equal(report.currency, "USD");
    assert.equal(report.payoutDestination.destination, DEST_B);
    assert.equal(report.payoutDestination.changeCount, 1);
    assert.equal(report.payoutDestination.cooldownActive, false);
    assert.equal(report.payoutDestination.cooldownUntil, iso(T0 + COOLDOWN));
  });

  it("config and destination inputs fail closed", () => {
    const escrow = verifiedEscrow();
    assert.throws(
      () => openPayoutDestinationGuard(escrow, { cooldownMs: 0 }),
      /cooldownMs must be a positive finite/
    );
    assert.throws(
      () =>
        openPayoutDestinationGuard(escrow, {
          cooldownMs: COOLDOWN,
          bogus: 1,
        } as never),
      /unknown option "bogus"/
    );
    assert.throws(
      () => openPayoutDestinationGuard({} as never, { cooldownMs: COOLDOWN }),
      /escrow must be an Escrow/
    );
    const guard = openGuard(escrow);
    assert.throws(() => guard.registerDestination(""), /non-empty string/);
    assert.throws(() => guard.registerDestination("   "), /non-empty string/);
    assert.throws(
      () => guard.registerDestination("x".repeat(257)),
      /at most 256 characters/
    );
    assert.throws(
      () => guard.registerDestination("bad\u0001dest"),
      /control characters/
    );
    assert.throws(
      () => guard.registerDestination(DEST_A, { bogus: 1 } as never),
      /unknown option "bogus"/
    );
  });

  it("logical clock never moves backwards; status reads do not advance it", () => {
    const guard = openGuard(verifiedEscrow());
    guard.registerDestination(DEST_A, { atMs: T0 + 10_000 });
    // A future status read must not poison later registrations.
    guard.status(T0 + COOLDOWN * 2);
    guard.registerDestination(DEST_B, { atMs: T0 + 20_000 });
    assert.throws(
      () => guard.registerDestination(DEST_C, { atMs: T0 + 15_000 }),
      /clock moved backwards/
    );
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0) }),
      /clock moved backwards/
    );
  });

  it("worked example: change-and-withdraw attack is frozen, then releases to the new destination", () => {
    const escrow = verifiedEscrow("esc-attack");
    const guard = openGuard(escrow);
    guard.registerDestination(DEST_A, { actor: "creator", atMs: T0 });
    // Attacker with a stolen session swaps the destination and
    // immediately tries to withdraw.
    guard.registerDestination(DEST_B, { actor: "creator", atMs: T0 + 3600_000 });
    assert.throws(
      () => guard.dispatch("RELEASE", undefined, undefined, { at: iso(T0 + 3600_000 + 60_000) }),
      /payout destination cooldown/
    );
    // The freeze gives the real owner the window to react; after
    // it lapses the release goes to the destination on record.
    assert.equal(
      guard.dispatch("RELEASE", undefined, undefined, {
        at: iso(T0 + 3600_000 + COOLDOWN),
      }),
      "RELEASED"
    );
    assert.deepEqual(
      guard.auditLog().map((e) => e.kind),
      ["registered", "changed", "release-blocked"]
    );
    assert.equal(verifyPayoutDestinationAuditLog(guard.auditLog()), true);
  });
});
