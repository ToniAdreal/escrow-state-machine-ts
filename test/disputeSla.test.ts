import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  calculateDeposit,
  createQuorum,
  dispatchArbitration,
  openDisputeSla,
} from "../src/index.js";
import type { DisputeSla } from "../src/index.js";

const SIGNERS = [
  "dao-1", "dao-2", "dao-3", "dao-4", "dao-5",
  "dao-6", "dao-7", "dao-8", "dao-9",
];

/** Fixed logical timeline: SLA opens at T0. */
const T0 = Date.parse("2026-12-21T00:00:00.000Z");
const EVIDENCE_MS = 60_000;
const DECISION_MS = 30_000;
const EVIDENCE_DEADLINE = T0 + EVIDENCE_MS;
const iso = (ms: number) => new Date(ms).toISOString();

/** Escrow in DISPUTED, audit timestamps pinned just before T0. */
function disputedEscrow(id = "esc-sla"): Escrow {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND", undefined, 10630, { at: iso(T0 - 2000) });
  escrow.dispatch("DISPUTE", undefined, undefined, { at: iso(T0 - 1000) });
  assert.equal(escrow.state, "DISPUTED");
  return escrow;
}

function quorumWith(n: number) {
  const quorum = createQuorum({ threshold: 5, signers: SIGNERS });
  for (let i = 0; i < n; i++) quorum.approve(SIGNERS[i]!);
  return quorum;
}

function openSla(
  escrow: Escrow,
  extra: Partial<Parameters<typeof openDisputeSla>[1]> = {}
): DisputeSla {
  return openDisputeSla(escrow, {
    evidenceWindowMs: EVIDENCE_MS,
    decisionWindowMs: DECISION_MS,
    now: () => T0,
    ...extra,
  });
}

describe("dispute SLA (backlog #1846)", () => {
  it("opens on a DISPUTED escrow and records the evidence deadline", () => {
    const sla = openSla(disputedEscrow());
    const status = sla.status();
    assert.equal(status.phase, "evidence");
    assert.equal(status.openedAt, iso(T0));
    assert.equal(status.evidenceDeadline, iso(EVIDENCE_DEADLINE));
    assert.equal(status.decisionDeadline, undefined);
    assert.equal(status.onDecisionTimeout, "manual-queue");
    assert.deepEqual(status.creator, { defaulted: false });
    assert.deepEqual(status.sponsor, { defaulted: false });

    const log = sla.auditLog();
    assert.equal(log.length, 1);
    assert.equal(log[0]!.kind, "opened");
    assert.equal(log[0]!.deadline, iso(EVIDENCE_DEADLINE));
    assert.match(log[0]!.basis, /both parties owe evidence/);
  });

  it("refuses to open on a non-DISPUTED escrow and validates config fail-closed", () => {
    const funded = new Escrow("esc-funded");
    funded.dispatch("FUND", undefined, 100, { at: iso(T0 - 1000) });
    assert.throws(() => openSla(funded), /not DISPUTED/);
    assert.throws(
      () => openDisputeSla(disputedEscrow(), {
        evidenceWindowMs: 0,
        decisionWindowMs: DECISION_MS,
        now: () => T0,
      }),
      /evidenceWindowMs must be a positive finite number/
    );
    assert.throws(
      () => openDisputeSla(disputedEscrow(), {
        evidenceWindowMs: EVIDENCE_MS,
        decisionWindowMs: Number.NaN,
        now: () => T0,
      }),
      /decisionWindowMs must be a positive finite number/
    );
    assert.throws(
      () => openDisputeSla(disputedEscrow(), {
        evidenceWindowMs: EVIDENCE_MS,
        decisionWindowMs: DECISION_MS,
        onDecisionTimeout: "release" as never,
        now: () => T0,
      }),
      /onDecisionTimeout must be "manual-queue" or "refund"/
    );
    assert.throws(
      () => openDisputeSla(disputedEscrow(), {
        evidenceWindowMs: EVIDENCE_MS,
        decisionWindowMs: DECISION_MS,
        evidenceWindow: 5,
        now: () => T0,
      } as never),
      /unknown option "evidenceWindow"/
    );
  });

  it("exactly at the evidence deadline triggers defaults; 1ms before does not", () => {
    const sla = openSla(disputedEscrow());
    sla.submitEvidence("creator", "creator-bundle", T0 + 10_000);

    assert.deepEqual(sla.tick(EVIDENCE_DEADLINE - 1), []);
    assert.equal(sla.phase, "evidence");
    assert.equal(sla.status().sponsor.defaulted, false);

    const appended = sla.tick(EVIDENCE_DEADLINE);
    assert.deepEqual(
      appended.map((e) => e.kind),
      ["party-defaulted", "evidence-closed"]
    );
    assert.equal(appended[0]!.party, "sponsor");
    assert.equal(appended[0]!.at, iso(EVIDENCE_DEADLINE));
    assert.equal(appended[0]!.deadline, iso(EVIDENCE_DEADLINE));
    assert.match(appended[0]!.basis, /recorded defaulted/);

    const status = sla.status();
    assert.equal(status.phase, "decision");
    assert.equal(status.sponsor.defaulted, true);
    assert.equal(status.creator.evidenceRef, "creator-bundle");
    assert.equal(status.evidenceClosedAt, iso(EVIDENCE_DEADLINE));
    assert.equal(
      status.decisionDeadline,
      iso(EVIDENCE_DEADLINE + DECISION_MS)
    );

    // Idempotent: the same deadline never applies twice.
    assert.deepEqual(sla.tick(EVIDENCE_DEADLINE), []);
    assert.equal(
      sla.auditLog().filter((e) => e.kind === "party-defaulted").length,
      1
    );
  });

  it("single-party silence defaults and the ruling proceeds on one party's evidence", () => {
    const escrow = disputedEscrow();
    const sla = openSla(escrow);
    sla.submitEvidence("creator", "delivery-proof", T0 + 5_000);
    sla.tick(EVIDENCE_DEADLINE);

    const state = sla.decide(quorumWith(5), "release", undefined, {
      atMs: EVIDENCE_DEADLINE + 1_000,
    });
    assert.equal(state, "RELEASED");
    assert.equal(sla.phase, "decided");
    assert.equal(sla.status().outcome, "release");

    const last = escrow.history[escrow.history.length - 1]!;
    assert.equal(last.event, "ARBITRATE_RELEASE");
    assert.match(last.note!, /dispute SLA ruling/);
    assert.match(last.note!, /creator evidence "delivery-proof"/);
    assert.match(last.note!, /sponsor defaulted/);
    assert.match(last.note!, /quorum 5\/5/);

    const decided = sla.auditLog().at(-1)!;
    assert.equal(decided.kind, "decided");
    assert.match(decided.basis, /arbitration ruling "release"/);
  });

  it("both parties submitting closes evidence early and starts the decision window then", () => {
    const sla = openSla(disputedEscrow());
    sla.submitEvidence("creator", "c-ev", T0 + 10_000);
    const appended = sla.submitEvidence("sponsor", "s-ev", T0 + 20_000);
    assert.deepEqual(
      appended.map((e) => e.kind),
      ["evidence-submitted", "evidence-closed"]
    );
    assert.match(appended[1]!.basis, /both parties submitted evidence/);

    const status = sla.status();
    assert.equal(status.phase, "decision");
    assert.equal(status.evidenceClosedAt, iso(T0 + 20_000));
    assert.equal(status.decisionDeadline, iso(T0 + 20_000 + DECISION_MS));

    // A ruling well before the original evidence deadline is legal.
    const state = sla.decide(quorumWith(5), "refund", undefined, {
      atMs: T0 + 25_000,
    });
    assert.equal(state, "REFUNDED");
  });

  it("both parties silent: both default, decision timeout escalates to the manual queue without releasing", () => {
    const escrow = disputedEscrow();
    const sla = openSla(escrow);
    const historyBefore = escrow.history.length;

    sla.tick(EVIDENCE_DEADLINE);
    assert.equal(sla.status().creator.defaulted, true);
    assert.equal(sla.status().sponsor.defaulted, true);

    const decisionDeadline = EVIDENCE_DEADLINE + DECISION_MS;
    assert.deepEqual(sla.tick(decisionDeadline - 1), []);
    const appended = sla.tick(decisionDeadline);
    assert.deepEqual(appended.map((e) => e.kind), ["escalated"]);
    assert.equal(appended[0]!.at, iso(decisionDeadline));
    assert.match(appended[0]!.basis, /manual-queue/);
    assert.match(appended[0]!.basis, /nothing is auto-released/);

    // Funds stay frozen: no dispatch happened.
    assert.equal(sla.phase, "escalated");
    assert.equal(escrow.state, "DISPUTED");
    assert.equal(escrow.history.length, historyBefore);

    // The human queue can still rule afterwards.
    const state = sla.decide(quorumWith(5), "refund", undefined, {
      atMs: decisionDeadline + 5_000,
    });
    assert.equal(state, "REFUNDED");
    const last = escrow.history[escrow.history.length - 1]!;
    assert.match(last.note!, /ruled by the manual queue/);
  });

  it("decision timeout under the refund policy dispatches the default refund ruling", () => {
    const escrow = disputedEscrow();
    const sla = openSla(escrow, { onDecisionTimeout: "refund" });
    sla.submitEvidence("sponsor", "s-ev", T0 + 1_000);
    sla.tick(EVIDENCE_DEADLINE);

    const decisionDeadline = EVIDENCE_DEADLINE + DECISION_MS;
    // One late tick crosses the decision deadline.
    const appended = sla.tick(decisionDeadline + 10_000);
    assert.deepEqual(appended.map((e) => e.kind), ["escalated"]);
    assert.equal(appended[0]!.at, iso(decisionDeadline));
    assert.match(appended[0]!.basis, /recorded by tick at/);

    assert.equal(sla.phase, "decided");
    assert.equal(sla.status().outcome, "refund");
    assert.equal(escrow.state, "REFUNDED");
    const last = escrow.history[escrow.history.length - 1]!;
    assert.equal(last.event, "ARBITRATE_REFUND");
    assert.equal(last.actor, "dispute-sla");
    assert.equal(last.at, iso(decisionDeadline));
    assert.match(last.note!, /decision-timeout default ruling/);
    assert.match(last.note!, /not a voted ruling/);

    const report = buildSettlementReport({
      escrowId: escrow.id,
      history: escrow.history,
      finalState: escrow.state,
      deposit: calculateDeposit({
        creatorPool: 10000,
        baseFee: 600,
        complexityMultiplier: 1.0,
        loyaltyDiscount: 30,
        oracleFee: 60,
      }),
      settlement: { proFeeBps: 500 },
    });
    assert.equal(report.outcome, "refunded");
    assert.ok(report.balanced);
  });

  it("a single late tick applies evidence defaults and decision escalation in order", () => {
    const sla = openSla(disputedEscrow());
    const appended = sla.tick(EVIDENCE_DEADLINE + DECISION_MS);
    assert.deepEqual(
      appended.map((e) => e.kind),
      ["party-defaulted", "party-defaulted", "evidence-closed", "escalated"]
    );
    assert.equal(sla.phase, "escalated");
  });

  it("rejects late, duplicate, and malformed evidence submissions", () => {
    const sla = openSla(disputedEscrow());
    sla.submitEvidence("creator", "c-ev", T0 + 1_000);
    assert.throws(
      () => sla.submitEvidence("creator", "c-ev-2", T0 + 2_000),
      /one submission per party/
    );
    assert.throws(
      () => sla.submitEvidence("judge" as never, "x", T0 + 2_000),
      /party must be "creator" or "sponsor"/
    );
    assert.throws(
      () => sla.submitEvidence("sponsor", "", T0 + 2_000),
      /evidenceRef must be a non-empty string/
    );
    // Exactly at the deadline is already late.
    assert.throws(
      () => sla.submitEvidence("sponsor", "too-late", EVIDENCE_DEADLINE),
      /late evidence does not reopen the window/
    );
    sla.tick(EVIDENCE_DEADLINE);
    assert.throws(
      () => sla.submitEvidence("sponsor", "s-ev", EVIDENCE_DEADLINE + 1),
      /evidence phase is closed/
    );
  });

  it("decide is gated on the evidence phase and on quorum, and cannot run twice", () => {
    const escrow = disputedEscrow();
    const sla = openSla(escrow);
    assert.throws(
      () => sla.decide(quorumWith(5), "release", undefined, { atMs: T0 + 1 }),
      /evidence phase is still open/
    );
    sla.tick(EVIDENCE_DEADLINE);
    assert.throws(
      () =>
        sla.decide(quorumWith(4), "release", undefined, {
          atMs: EVIDENCE_DEADLINE + 1,
        }),
      /arbitration requires quorum: 4\/5 approvals/
    );
    assert.equal(sla.phase, "decision");
    assert.equal(escrow.state, "DISPUTED");

    sla.decide(quorumWith(5), "release", undefined, {
      atMs: EVIDENCE_DEADLINE + 2,
    });
    assert.throws(
      () =>
        sla.decide(quorumWith(5), "refund", undefined, {
          atMs: EVIDENCE_DEADLINE + 3,
        }),
      /already decided/
    );
  });

  it("the logical clock never moves backwards", () => {
    const sla = openSla(disputedEscrow());
    sla.tick(T0 + 10_000);
    assert.throws(() => sla.tick(T0 + 9_999), /clock moved backwards/);
    assert.throws(
      () => sla.submitEvidence("creator", "c-ev", T0 + 5_000),
      /clock moved backwards/
    );
  });

  it("an external arbitration decision stops the SLA clock without escalating", () => {
    const escrow = disputedEscrow();
    const sla = openSla(escrow);
    dispatchArbitration(escrow, quorumWith(5), "release", undefined, {
      at: iso(T0 + 1_000),
    });
    assert.equal(escrow.state, "RELEASED");

    const appended = sla.tick(EVIDENCE_DEADLINE + DECISION_MS + 1_000);
    assert.deepEqual(appended.map((e) => e.kind), ["decided"]);
    assert.match(appended[0]!.basis, /left DISPUTED outside this SLA/);
    assert.match(appended[0]!.basis, /ARBITRATE_RELEASE/);
    assert.equal(sla.phase, "decided");
    assert.deepEqual(sla.tick(EVIDENCE_DEADLINE + DECISION_MS + 2_000), []);
  });

  it("audit log is complete, ordered, and detached", () => {
    const sla = openSla(disputedEscrow());
    sla.submitEvidence("creator", "c-ev", T0 + 10_000);
    sla.tick(EVIDENCE_DEADLINE);
    sla.decide(quorumWith(5), "release", undefined, {
      atMs: EVIDENCE_DEADLINE + 1_000,
    });

    const log = sla.auditLog();
    assert.deepEqual(
      log.map((e) => e.kind),
      ["opened", "evidence-submitted", "party-defaulted", "evidence-closed", "decided"]
    );
    assert.deepEqual(log.map((e) => e.seq), [1, 2, 3, 4, 5]);
    for (const entry of log) {
      assert.equal(typeof entry.at, "string");
      assert.ok(entry.basis.length > 0);
    }
    assert.equal(log[1]!.evidenceRef, "c-ev");
    assert.equal(log[2]!.party, "sponsor");
    assert.equal(
      log[3]!.deadline,
      iso(EVIDENCE_DEADLINE + DECISION_MS)
    );

    // Frozen, detached copies: mutating a returned entry is refused
    // and cannot rewrite the log.
    assert.ok(Object.isFrozen(log));
    assert.ok(Object.isFrozen(log[0]));
    assert.equal(sla.auditLog()[0]!.basis, log[0]!.basis);
    assert.notEqual(sla.auditLog()[0], log[0]);
  });

  it("status returns detached snapshots", () => {
    const sla = openSla(disputedEscrow());
    const first = sla.status();
    (first as { phase: string }).phase = "decided";
    first.creator.defaulted = true;
    const second = sla.status();
    assert.equal(second.phase, "evidence");
    assert.equal(second.creator.defaulted, false);
  });

  it("split rulings flow through decide with the SLA basis recorded", () => {
    const escrow = disputedEscrow();
    const sla = openSla(escrow);
    sla.submitEvidence("creator", "c-ev", T0 + 1_000);
    sla.submitEvidence("sponsor", "s-ev", T0 + 2_000);
    const state = sla.decide(quorumWith(5), "split", undefined, {
      atMs: T0 + 3_000,
      split: { creatorCents: 600_000, sponsorCents: 463_000 },
    });
    assert.equal(state, "RELEASED");
    const last = escrow.history[escrow.history.length - 1]!;
    assert.equal(last.event, "ARBITRATE_SPLIT");
    assert.deepEqual(last.splitCents, {
      creatorCents: 600_000,
      sponsorCents: 463_000,
    });
    assert.match(last.note!, /both parties submitted evidence|creator evidence/);
  });
});
