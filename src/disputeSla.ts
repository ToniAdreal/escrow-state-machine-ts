/**
 * Dispute SLAs with automatic escalation (backlog #1846).
 *
 * `dispatchArbitration` (src/arbitration.ts) wires a reached quorum to
 * an arbitration dispatch, but the dispute lifecycle itself had no
 * time dimension: evidence submission carried no deadline, a silent
 * party faced no consequence, and an arbitrator who never ruled left
 * the escrow frozen forever with nothing recording the stall. This
 * module is the caller-side SLA clock for an escrow already in
 * DISPUTED:
 *
 * - Opening the SLA starts a per-party evidence window. Each party
 *   (`"creator"` / `"sponsor"`) may submit one evidence reference
 *   before the evidence deadline. A submission is timely only while
 *   `at < evidenceDeadline`; at the deadline the window is closed
 *   (the same inclusive boundary `isOverdue` uses: `now >= deadline`
 *   is overdue).
 * - When both parties have submitted, the evidence phase closes
 *   immediately and the decision window starts at the second
 *   submission. When the evidence deadline is reached first
 *   (`tick(now)` with `now >= evidenceDeadline`), every party that
 *   never submitted is recorded `defaulted` and the decision window
 *   starts at the deadline — the arbitrator then rules on the
 *   evidence that exists, including one party's evidence alone, or
 *   on no evidence when both parties defaulted.
 * - `decide()` delivers the ruling through the existing arbitration
 *   dispatch surface (`dispatchArbitration`, quorum-gated), with the
 *   SLA basis (who submitted, who defaulted, which deadlines applied)
 *   recorded in the audit note alongside the quorum record.
 * - If the decision window also expires (`tick(now)` with
 *   `now >= decisionDeadline`), the dispute escalates by policy:
 *   `"manual-queue"` (the default) keeps the funds frozen, records
 *   the escalation by name, and leaves the escrow DISPUTED for a
 *   human queue — it never auto-releases. `"refund"` delivers the
 *   default ruling the policy names: an `ARBITRATE_REFUND` dispatch
 *   through the same escrow dispatch surface, with the SLA basis in
 *   the audit note. A timeout refund is a system default rule, not a
 *   voted ruling, so it does not wait for a quorum; that is stated
 *   here and in the README rather than hidden.
 * - Every SLA transition appends to the SLA's own append-only audit
 *   log: the deadline that applied, the logical time that triggered
 *   the transition, and the basis (why). The escrow's hash-chained
 *   history still records the terminal arbitration dispatch itself;
 *   the SLA log records the clock that led there.
 *
 * Honesty notes: the clock is a logical clock the caller advances
 * (`tick(now)` / an injectable `now()`), not a real timer — nothing
 * here runs in the background, and a caller that never ticks never
 * escalates. Evidence references are caller claims recorded
 * verbatim; this module does not fetch, verify, or judge evidence
 * content. The SLA object is in-memory orchestration state: it is
 * not part of the escrow snapshot, so a caller that persists
 * escrows across restarts must persist the SLA log (or rebuild the
 * clock from it) itself.
 */

import {
  Escrow,
  MAX_EVIDENCE_LENGTH,
  type EscrowState,
} from "./stateMachine.js";
import {
  dispatchArbitration,
  type ArbitrationDispatchOptions,
  type ArbitrationOutcome,
} from "./arbitration.js";
import type { Quorum } from "./quorum.js";

/** The two sides of a dispute that owe evidence. */
export type DisputeParty = "creator" | "sponsor";

/**
 * What a decision-window timeout does:
 *
 * - `"manual-queue"` (default): the escalation is recorded by name,
 *   the escrow stays DISPUTED with funds frozen, and a human queue
 *   owns the ruling from there (`decide()` still works afterwards).
 *   Nothing is auto-released.
 * - `"refund"`: the timeout delivers the policy's default ruling —
 *   an `ARBITRATE_REFUND` dispatch through the escrow dispatch
 *   surface, refunding the still-locked balance to the sponsor. A
 *   timeout refund is a system rule, not a voted ruling: it does
 *   not wait for a quorum (see the module docs).
 */
export type DisputeSlaTimeoutPolicy = "manual-queue" | "refund";

/** SLA phases, in lifecycle order. */
export type DisputeSlaPhase = "evidence" | "decision" | "escalated" | "decided";

/** Configuration for {@link openDisputeSla}. */
export interface DisputeSlaConfig {
  /**
   * Per-party evidence window in milliseconds from SLA open. Must be
   * a positive finite number. A submission is timely only while its
   * timestamp is strictly before `openedAt + evidenceWindowMs`.
   */
  evidenceWindowMs: number;
  /**
   * Decision window in milliseconds from evidence close (the second
   * submission, or the evidence deadline when the window times
   * out). Must be a positive finite number.
   */
  decisionWindowMs: number;
  /** Decision-timeout policy. Default `"manual-queue"`. */
  onDecisionTimeout?: DisputeSlaTimeoutPolicy;
  /**
   * Clock override (milliseconds since the epoch) read when a call
   * omits its explicit timestamp; defaults to `Date.now()`. Inject
   * a fixed clock for deterministic tests and replays.
   */
  now?: () => number;
  /**
   * Actor recorded on the timeout-refund dispatch (policy
   * `"refund"` only). Default `"dispute-sla"`. When the escrow
   * carries a role policy for `ARBITRATE_REFUND`, this actor must
   * be allowlisted or the timeout dispatch throws and the SLA
   * stays in the decision phase.
   */
  timeoutActor?: string;
}

/** One party's evidence position inside the SLA. */
export interface DisputePartyEvidence {
  /** The evidence reference the party submitted, when it submitted. */
  evidenceRef?: string;
  /** Canonical ISO timestamp of the submission, when it submitted. */
  submittedAt?: string;
  /** True once the evidence deadline passed without a submission. */
  defaulted: boolean;
}

/** Detached status snapshot returned by {@link DisputeSla.status}. */
export interface DisputeSlaStatus {
  phase: DisputeSlaPhase;
  /** Canonical ISO timestamp the SLA opened. */
  openedAt: string;
  /** Canonical ISO evidence deadline (`openedAt + evidenceWindowMs`). */
  evidenceDeadline: string;
  /**
   * Canonical ISO decision deadline; present once the evidence phase
   * has closed (both submitted, or the evidence deadline reached).
   */
  decisionDeadline?: string;
  /** Canonical ISO timestamp the evidence phase closed, when closed. */
  evidenceClosedAt?: string;
  creator: DisputePartyEvidence;
  sponsor: DisputePartyEvidence;
  /** The ruling outcome, once decided. */
  outcome?: ArbitrationOutcome;
  /** The timeout policy in force. */
  onDecisionTimeout: DisputeSlaTimeoutPolicy;
}

/** The kinds of SLA audit entries, in lifecycle order. */
export type DisputeSlaAuditKind =
  | "opened"
  | "evidence-submitted"
  | "party-defaulted"
  | "evidence-closed"
  | "escalated"
  | "decided";

/**
 * One append-only SLA audit entry. Every entry names the deadline
 * that applied (where one did), the logical time that triggered the
 * transition, and the basis — the recorded reason the transition
 * happened — so the log alone reconstructs why the dispute moved.
 */
export interface DisputeSlaAuditEntry {
  /** 1-based sequence number, strictly increasing. */
  seq: number;
  kind: DisputeSlaAuditKind;
  /** Canonical ISO logical time of the transition. */
  at: string;
  /** The deadline this transition answered to, when one applied. */
  deadline?: string;
  /** The party the entry concerns, for per-party entries. */
  party?: DisputeParty;
  /** The evidence reference, on `evidence-submitted` entries. */
  evidenceRef?: string;
  /** Why the transition happened, in recorded words. */
  basis: string;
}

const SLA_CONFIG_FIELDS = new Set([
  "evidenceWindowMs",
  "decisionWindowMs",
  "onDecisionTimeout",
  "now",
  "timeoutActor",
]);

/**
 * The single deadline-boundary predicate: a deadline is reached when
 * `now >= deadline` — exactly at the deadline counts as reached, the
 * same inclusive boundary `isOverdue` applies to escrow deadlines.
 * Every SLA trigger (evidence default, decision escalation) reads
 * through this one comparison.
 */
function deadlineReached(nowMs: number, deadlineMs: number): boolean {
  return nowMs >= deadlineMs;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function assertWindowMs(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `invalid dispute SLA config: ${name} must be a positive finite number of milliseconds, got ${String(value)}`
    );
  }
  return value;
}

/**
 * The SLA clock for one DISPUTED escrow. Build one with
 * {@link openDisputeSla}; drive it with `submitEvidence`, `tick`,
 * and `decide`. All timestamps are logical: each method takes an
 * explicit `at` (milliseconds since the epoch) or reads the
 * configured `now()` clock, and the logical clock never moves
 * backwards — a call stamped earlier than the last observed logical
 * time throws instead of rewriting the timeline.
 */
export class DisputeSla {
  private readonly _escrow: Escrow;
  private readonly _evidenceWindowMs: number;
  private readonly _decisionWindowMs: number;
  private readonly _policy: DisputeSlaTimeoutPolicy;
  private readonly _clock: () => number;
  private readonly _timeoutActor: string;
  private readonly _openedAtMs: number;
  private readonly _evidenceDeadlineMs: number;
  private _decisionDeadlineMs: number | undefined;
  private _evidenceClosedAtMs: number | undefined;
  private _phase: DisputeSlaPhase = "evidence";
  private _outcome: ArbitrationOutcome | undefined;
  private readonly _evidence = new Map<
    DisputeParty,
    { ref: string; atMs: number }
  >();
  private readonly _defaulted = new Set<DisputeParty>();
  private readonly _audit: DisputeSlaAuditEntry[] = [];
  private _lastObservedMs: number;

  constructor(escrow: Escrow, config: DisputeSlaConfig) {
    if (!(escrow instanceof Escrow)) {
      throw new Error(
        `invalid dispute SLA: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`
      );
    }
    if (escrow.state !== "DISPUTED") {
      throw new Error(
        `invalid dispute SLA: escrow ${JSON.stringify(escrow.id)} is ${escrow.state}, not DISPUTED — an SLA clock only opens on an open dispute`
      );
    }
    if (
      config === null ||
      typeof config !== "object" ||
      Array.isArray(config)
    ) {
      throw new Error("invalid dispute SLA config: config must be an object");
    }
    for (const key of Object.keys(config)) {
      if (!SLA_CONFIG_FIELDS.has(key)) {
        throw new Error(
          `invalid dispute SLA config: unknown option "${key}"`
        );
      }
    }
    this._evidenceWindowMs = assertWindowMs(
      "evidenceWindowMs",
      config.evidenceWindowMs
    );
    this._decisionWindowMs = assertWindowMs(
      "decisionWindowMs",
      config.decisionWindowMs
    );
    const policy = config.onDecisionTimeout ?? "manual-queue";
    if (policy !== "manual-queue" && policy !== "refund") {
      throw new Error(
        `invalid dispute SLA config: onDecisionTimeout must be "manual-queue" or "refund", got ${JSON.stringify(policy)}`
      );
    }
    this._policy = policy;
    if (config.now !== undefined && typeof config.now !== "function") {
      throw new Error(
        `invalid dispute SLA config: now must be a function, got ${typeof config.now}`
      );
    }
    this._clock = config.now ?? (() => Date.now());
    const actor = config.timeoutActor ?? "dispute-sla";
    if (typeof actor !== "string" || actor.length === 0) {
      throw new Error(
        `invalid dispute SLA config: timeoutActor must be a non-empty string, got ${JSON.stringify(actor)}`
      );
    }
    this._timeoutActor = actor;
    this._escrow = escrow;
    this._openedAtMs = this._readClock(undefined, "open");
    this._evidenceDeadlineMs = this._openedAtMs + this._evidenceWindowMs;
    this._lastObservedMs = this._openedAtMs;
    this._append("opened", this._openedAtMs, {
      deadline: iso(this._evidenceDeadlineMs),
      basis:
        `dispute SLA opened on escrow ${escrow.id}: both parties owe evidence by ` +
        `${iso(this._evidenceDeadlineMs)} (${this._evidenceWindowMs}ms window); ` +
        `decision window ${this._decisionWindowMs}ms from evidence close; ` +
        `decision-timeout policy ${this._policy}`,
    });
  }

  /** The escrow this SLA clocks. */
  get escrow(): Escrow {
    return this._escrow;
  }

  /** Current SLA phase. */
  get phase(): DisputeSlaPhase {
    return this._phase;
  }

  /**
   * Record one party's evidence reference. Timely only in the
   * evidence phase with a timestamp strictly before the evidence
   * deadline — a submission at or after the deadline is late and
   * throws (the party is, or is about to be recorded, defaulted;
   * call `tick` to record the default). One submission per party: a
   * second submission from the same party throws rather than
   * silently replacing the recorded reference. When the second
   * party submits, the evidence phase closes immediately and the
   * decision window starts at that submission.
   *
   * Returns the audit entries this call appended.
   */
  submitEvidence(
    party: DisputeParty,
    evidenceRef: string,
    atMs?: number
  ): DisputeSlaAuditEntry[] {
    if (party !== "creator" && party !== "sponsor") {
      throw new Error(
        `invalid dispute SLA evidence: party must be "creator" or "sponsor", got ${JSON.stringify(party)}`
      );
    }
    if (typeof evidenceRef !== "string" || evidenceRef.length === 0) {
      throw new Error(
        `invalid dispute SLA evidence: evidenceRef must be a non-empty string, got ${JSON.stringify(evidenceRef)}`
      );
    }
    if (evidenceRef.length > MAX_EVIDENCE_LENGTH) {
      throw new Error(
        `invalid dispute SLA evidence: evidenceRef must be at most ${MAX_EVIDENCE_LENGTH} characters, got ${evidenceRef.length}`
      );
    }
    const at = this._readClock(atMs, "submitEvidence");
    this._observe(at);
    this._syncExternalDecision(at);
    if (this._phase !== "evidence") {
      throw new Error(
        `dispute SLA evidence rejected: the evidence phase is closed (phase ${this._phase}) — evidence for ${party} arrived after the window`
      );
    }
    if (deadlineReached(at, this._evidenceDeadlineMs)) {
      throw new Error(
        `dispute SLA evidence rejected: ${party} evidence at ${iso(at)} is not before the evidence deadline ${iso(this._evidenceDeadlineMs)} — late evidence does not reopen the window`
      );
    }
    if (this._evidence.has(party)) {
      throw new Error(
        `dispute SLA evidence rejected: ${party} already submitted evidence (${JSON.stringify(this._evidence.get(party)!.ref)}) — one submission per party`
      );
    }
    this._evidence.set(party, { ref: evidenceRef, atMs: at });
    const appended: DisputeSlaAuditEntry[] = [
      this._append("evidence-submitted", at, {
        deadline: iso(this._evidenceDeadlineMs),
        party,
        evidenceRef,
        basis: `${party} submitted evidence ${JSON.stringify(evidenceRef)} before the evidence deadline`,
      }),
    ];
    if (this._evidence.size === 2) {
      appended.push(
        this._closeEvidence(at, "both parties submitted evidence")
      );
    }
    return appended;
  }

  /**
   * Advance the logical clock and apply every deadline it crosses:
   *
   * - In the evidence phase, reaching the evidence deadline records
   *   each non-submitting party `defaulted` and closes the evidence
   *   phase at the deadline (the decision window starts there, not
   *   at the tick time, so a late tick cannot stretch the decision
   *   window).
   * - In the decision phase, reaching the decision deadline
   *   escalates by policy: `"manual-queue"` records the escalation
   *   and leaves the escrow DISPUTED; `"refund"` dispatches the
   *   default `ARBITRATE_REFUND` ruling (see the module docs) and
   *   the SLA is decided.
   *
   * Ticking is idempotent: a deadline already applied never applies
   * twice, and a tick that crosses nothing appends nothing. A tick
   * stamped before the last observed logical time throws — the
   * timeline is append-only. If the escrow left DISPUTED outside
   * the SLA (a direct arbitration dispatch), the tick records that
   * external decision instead of escalating a settled dispute.
   *
   * Returns the audit entries this tick appended.
   */
  tick(atMs?: number): DisputeSlaAuditEntry[] {
    const at = this._readClock(atMs, "tick");
    this._observe(at);
    const external = this._syncExternalDecision(at);
    if (external !== undefined) return [external];
    const appended: DisputeSlaAuditEntry[] = [];
    if (
      this._phase === "evidence" &&
      deadlineReached(at, this._evidenceDeadlineMs)
    ) {
      for (const party of ["creator", "sponsor"] as const) {
        if (!this._evidence.has(party)) {
          this._defaulted.add(party);
          appended.push(
            this._append("party-defaulted", this._evidenceDeadlineMs, {
              deadline: iso(this._evidenceDeadlineMs),
              party,
              basis: `${party} submitted no evidence by the evidence deadline and is recorded defaulted; the ruling proceeds on the evidence that exists`,
            })
          );
        }
      }
      appended.push(
        this._closeEvidence(
          this._evidenceDeadlineMs,
          this._evidenceBasis()
        )
      );
    }
    if (
      this._phase === "decision" &&
      this._decisionDeadlineMs !== undefined &&
      deadlineReached(at, this._decisionDeadlineMs)
    ) {
      appended.push(this._escalate(at));
    }
    return appended;
  }

  /**
   * Deliver the arbitrator's ruling through the existing
   * arbitration dispatch surface (`dispatchArbitration`,
   * quorum-gated), with the SLA basis recorded in the audit note
   * ahead of the quorum record. Legal in the decision phase and
   * after a manual-queue escalation (the human queue ruling is the
   * escalation's resolution); illegal while evidence is still open
   * and after a decision. A below-threshold quorum or any dispatch
   * rejection propagates and leaves the SLA undecided, so the caller
   * can gather approvals and retry. `opts.at` is pinned to the SLA
   * logical time unless the caller overrides it.
   *
   * Returns the escrow's resulting state.
   */
  decide(
    quorum: Quorum,
    outcome: ArbitrationOutcome,
    note?: string,
    opts?: ArbitrationDispatchOptions & { atMs?: number }
  ): EscrowState {
    const { atMs, ...dispatchOpts } = opts ?? {};
    const at = this._readClock(atMs, "decide");
    this._observe(at);
    this._syncExternalDecision(at);
    if (this._phase === "evidence") {
      throw new Error(
        "dispute SLA decision rejected: the evidence phase is still open — a ruling waits for both submissions or the evidence deadline"
      );
    }
    if (this._phase === "decided") {
      throw new Error(
        `dispute SLA decision rejected: this dispute is already decided (${this._outcome})`
      );
    }
    const basis = this._evidenceBasis();
    const slaNote =
      `dispute SLA ruling: ${basis}; evidence deadline ${iso(this._evidenceDeadlineMs)}` +
      (this._decisionDeadlineMs !== undefined
        ? `, decision deadline ${iso(this._decisionDeadlineMs)}`
        : "") +
      (this._phase === "escalated"
        ? "; ruled by the manual queue after decision-timeout escalation"
        : "");
    const fullNote = note === undefined ? slaNote : `${note} [${slaNote}]`;
    const state = dispatchArbitration(this._escrow, quorum, outcome, fullNote, {
      ...dispatchOpts,
      at: dispatchOpts.at ?? iso(at),
    });
    this._phase = "decided";
    this._outcome = outcome;
    this._append("decided", at, {
      ...(this._decisionDeadlineMs !== undefined
        ? { deadline: iso(this._decisionDeadlineMs) }
        : {}),
      basis: `arbitration ruling "${outcome}" dispatched through dispatchArbitration; ${basis}`,
    });
    return state;
  }

  /** Detached status snapshot; mutating it cannot move the SLA. */
  status(): DisputeSlaStatus {
    const party = (p: DisputeParty): DisputePartyEvidence => {
      const submitted = this._evidence.get(p);
      return {
        ...(submitted !== undefined
          ? { evidenceRef: submitted.ref, submittedAt: iso(submitted.atMs) }
          : {}),
        defaulted: this._defaulted.has(p),
      };
    };
    return {
      phase: this._phase,
      openedAt: iso(this._openedAtMs),
      evidenceDeadline: iso(this._evidenceDeadlineMs),
      ...(this._decisionDeadlineMs !== undefined
        ? { decisionDeadline: iso(this._decisionDeadlineMs) }
        : {}),
      ...(this._evidenceClosedAtMs !== undefined
        ? { evidenceClosedAt: iso(this._evidenceClosedAtMs) }
        : {}),
      creator: party("creator"),
      sponsor: party("sponsor"),
      ...(this._outcome !== undefined ? { outcome: this._outcome } : {}),
      onDecisionTimeout: this._policy,
    };
  }

  /**
   * The append-only SLA audit log as frozen, detached copies — the
   * record of every deadline, trigger, and basis, in order.
   */
  auditLog(): readonly DisputeSlaAuditEntry[] {
    return Object.freeze(this._audit.map((e) => Object.freeze({ ...e })));
  }

  private _readClock(atMs: number | undefined, where: string): number {
    const at = atMs ?? this._clock();
    if (typeof at !== "number" || !Number.isFinite(at)) {
      throw new Error(
        `invalid dispute SLA time: ${where} timestamp must be a finite number of milliseconds, got ${String(at)}`
      );
    }
    return at;
  }

  private _observe(atMs: number): void {
    if (atMs < this._lastObservedMs) {
      throw new Error(
        `dispute SLA clock moved backwards: ${iso(atMs)} is before the last observed logical time ${iso(this._lastObservedMs)} — the SLA timeline is append-only`
      );
    }
    this._lastObservedMs = atMs;
  }

  /**
   * If the escrow left DISPUTED outside this SLA (a direct
   * arbitration dispatch), record that external decision and stop
   * clocking: escalating a settled dispute would be a false audit
   * trail. Returns the appended entry, or `undefined` when the
   * escrow is still DISPUTED (or the SLA already recorded a
   * decision).
   */
  private _syncExternalDecision(
    atMs: number
  ): DisputeSlaAuditEntry | undefined {
    if (this._phase === "decided" || this._escrow.state === "DISPUTED") {
      return undefined;
    }
    const terminal = this._escrow.history[this._escrow.history.length - 1];
    this._phase = "decided";
    return this._append("decided", atMs, {
      ...(this._decisionDeadlineMs !== undefined
        ? { deadline: iso(this._decisionDeadlineMs) }
        : {}),
      basis:
        `escrow left DISPUTED outside this SLA (now ${this._escrow.state}` +
        (terminal !== undefined
          ? ` via ${terminal.event} at seq ${terminal.seq}`
          : "") +
        `); the SLA clock stops without escalating a settled dispute`,
    });
  }

  private _closeEvidence(
    closedAtMs: number,
    basis: string
  ): DisputeSlaAuditEntry {
    this._evidenceClosedAtMs = closedAtMs;
    this._decisionDeadlineMs = closedAtMs + this._decisionWindowMs;
    this._phase = "decision";
    return this._append("evidence-closed", closedAtMs, {
      deadline: iso(this._decisionDeadlineMs),
      basis:
        `${basis}; evidence phase closed at ${iso(closedAtMs)}; ` +
        `decision due by ${iso(this._decisionDeadlineMs)} (${this._decisionWindowMs}ms window)`,
    });
  }

  private _escalate(atMs: number): DisputeSlaAuditEntry {
    const deadlineMs = this._decisionDeadlineMs!;
    // Timeout transitions are stamped at their deadline (they
    // occurred then; the tick records them), with the recording tick
    // named when it observed the deadline late.
    const recorded =
      atMs > deadlineMs ? ` (recorded by tick at ${iso(atMs)})` : "";
    if (this._policy === "refund") {
      // Dispatch first: a rejected dispatch (RBAC, a raced external
      // decision) must leave the SLA in the decision phase with no
      // escalation entry claiming a refund that never happened.
      this._escrow.dispatch(
        "ARBITRATE_REFUND",
        `dispute SLA decision-timeout default ruling: no ruling by the decision deadline ${iso(deadlineMs)}; policy "refund" refunds the still-locked balance to the sponsor (a system default rule, not a voted ruling — no quorum waited on); ${this._evidenceBasis()}`,
        undefined,
        { actor: this._timeoutActor, at: iso(deadlineMs) }
      );
      this._phase = "decided";
      this._outcome = "refund";
      return this._append("escalated", deadlineMs, {
        deadline: iso(deadlineMs),
        basis:
          `decision deadline ${iso(deadlineMs)} reached with no ruling${recorded}; ` +
          `policy "refund" dispatched ARBITRATE_REFUND through the escrow dispatch surface; ` +
          this._evidenceBasis(),
      });
    }
    this._phase = "escalated";
    return this._append("escalated", deadlineMs, {
      deadline: iso(deadlineMs),
      basis:
        `decision deadline ${iso(deadlineMs)} reached with no ruling${recorded}; ` +
        `policy "manual-queue" escalates to the human queue by name — funds stay frozen in DISPUTED, nothing is auto-released; ` +
        this._evidenceBasis(),
    });
  }

  /** The recorded evidence position, in audit words. */
  private _evidenceBasis(): string {
    const parts: string[] = [];
    for (const party of ["creator", "sponsor"] as const) {
      const submitted = this._evidence.get(party);
      if (submitted !== undefined) {
        // The basis travels into the escrow's audit note, which has
        // its own length ceiling: long references are shown
        // truncated (the full reference stays in the SLA audit log).
        const shown =
          submitted.ref.length > 64
            ? `${submitted.ref.slice(0, 64)}…(${submitted.ref.length} chars)`
            : submitted.ref;
        parts.push(
          `${party} evidence ${JSON.stringify(shown)} at ${iso(submitted.atMs)}`
        );
      } else if (this._defaulted.has(party)) {
        parts.push(`${party} defaulted (no evidence by the deadline)`);
      } else {
        parts.push(`${party} evidence outstanding`);
      }
    }
    return `evidence position: ${parts.join("; ")}`;
  }

  private _append(
    kind: DisputeSlaAuditKind,
    atMs: number,
    fields: {
      deadline?: string;
      party?: DisputeParty;
      evidenceRef?: string;
      basis: string;
    }
  ): DisputeSlaAuditEntry {
    const entry: DisputeSlaAuditEntry = {
      seq: this._audit.length + 1,
      kind,
      at: iso(atMs),
      ...(fields.deadline !== undefined
        ? { deadline: fields.deadline }
        : {}),
      ...(fields.party !== undefined ? { party: fields.party } : {}),
      ...(fields.evidenceRef !== undefined
        ? { evidenceRef: fields.evidenceRef }
        : {}),
      basis: fields.basis,
    };
    this._audit.push(entry);
    return Object.freeze({ ...entry });
  }
}

/**
 * Open a dispute SLA clock on an escrow in DISPUTED. The evidence
 * deadline is `now + evidenceWindowMs` (the configured clock, read
 * once at open); see {@link DisputeSla} for the lifecycle and the
 * honesty boundaries (logical clock, caller-claimed evidence
 * references, in-memory state).
 */
export function openDisputeSla(
  escrow: Escrow,
  config: DisputeSlaConfig
): DisputeSla {
  return new DisputeSla(escrow, config);
}
