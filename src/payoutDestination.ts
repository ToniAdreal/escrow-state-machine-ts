/**
 * Payout-destination change cooldown (backlog #1881).
 *
 * The escrow state machine records where funds go only implicitly:
 * a RELEASE pays "the creator", and nothing in this library named
 * the destination the money lands at — so a destination could be
 * changed and immediately withdrawn to, which is exactly the
 * account-takeover payout-redirection pattern payment systems defend
 * against with a cooling-off window. This module is that control:
 *
 * - `registerDestination(destination)` records the payout
 *   destination (an opaque caller string: a wallet address, a bank
 *   account reference, a payout-account id). The first registration
 *   is exempt from the cooldown by default — initial setup is not a
 *   change — and `firstRegistrationExempt: false` makes even the
 *   first registration cool down.
 * - Registering a *different* destination is a change: it starts a
 *   cooldown of `cooldownMs`, and every release-class dispatch
 *   through the guard (`RELEASE`, `PARTIAL_RELEASE`,
 *   `ARBITRATE_RELEASE`, `ARBITRATE_SPLIT` — the events that pay
 *   the creator leg) is rejected by name while the cooldown is
 *   active, with the remaining milliseconds in the error. The
 *   boundary is exact: a release at `changedAt + cooldownMs` is
 *   allowed, one millisecond earlier is not. Refunds are never
 *   blocked — refunded money returns to the sponsor, not to the
 *   (possibly attacker-chosen) destination.
 * - Re-registering the *same* destination is a no-op that neither
 *   starts nor extends a cooldown, so a duplicate registration
 *   cannot grief a legitimate payout into a fresh freeze.
 * - Every registration, change, and blocked release attempt
 *   appends to the guard's own SHA-256 hash-chained audit log
 *   (`auditLog()` / `verifyPayoutDestinationAuditLog`), so the
 *   change history is tamper-evident the same way the escrow
 *   history is. A blocked attempt is recorded too: repeated
 *   attempts inside a cooldown are themselves a fraud signal.
 * - `status()` exposes the cooldown state, and
 *   `settlementReport(deposit)` returns the standard settlement
 *   report with the payout-destination status attached, so the
 *   destination and its cooldown travel with the settlement record.
 *
 * Honesty notes: this is a single-process state-machine control,
 * not an on-chain timelock and not identity verification — it does
 * not prove who requested a change (the recorded actor is a caller
 * assertion, like `DispatchOptions.actor`), and it only binds
 * dispatches routed through the guard: a caller holding the raw
 * `Escrow` can still dispatch RELEASE directly, so production use
 * must route releases through the guard (or not hand out the raw
 * escrow). The destination string is stored verbatim in status,
 * audit, and report output — pass a destination identifier, never a
 * secret. The guard is in-memory orchestration state, not part of
 * the escrow snapshot; a caller persisting escrows across restarts
 * must persist the audit log (or rebuild the guard from it) itself,
 * or a restart silently drops an active cooldown.
 */

import { createHash } from "node:crypto";
import {
  Escrow,
  MAX_ACTOR_LENGTH,
  type AuditKey,
  type DispatchOptions,
  type EscrowEvent,
  type EscrowState,
} from "./stateMachine.js";
import {
  buildSettlementReport,
  type PriorTrancheSettlement,
  type SettlementReport,
} from "./settlementReport.js";
import type { FeeBreakdown } from "./feeCalculator.js";

/** Longest accepted payout-destination string. */
export const MAX_PAYOUT_DESTINATION_LENGTH = 256;

/**
 * Events that pay the creator leg and therefore respect the
 * cooldown. `ARBITRATE_SPLIT` is included because its creator leg
 * is a release; `ARBITRATE_REFUND` and `EXPIRE` return funds to
 * the sponsor and are never blocked by a destination change.
 */
export const PAYOUT_RELEASE_EVENTS: readonly EscrowEvent[] = Object.freeze([
  "RELEASE",
  "PARTIAL_RELEASE",
  "ARBITRATE_RELEASE",
  "ARBITRATE_SPLIT",
]);

const RELEASE_EVENT_SET: ReadonlySet<EscrowEvent> = new Set(
  PAYOUT_RELEASE_EVENTS
);

/** Configuration for {@link openPayoutDestinationGuard}. */
export interface PayoutDestinationConfig {
  /**
   * Cooldown window in milliseconds after a destination change
   * during which release-class dispatches are rejected. Must be a
   * positive finite number. A release exactly at
   * `changedAt + cooldownMs` is allowed.
   */
  cooldownMs: number;
  /**
   * Whether the first registration is exempt from the cooldown.
   * Default `true` (initial setup is not a change). Set `false`
   * when the destination is first registered under suspicion and
   * even it must cool down before any release.
   */
  firstRegistrationExempt?: boolean;
  /**
   * Whether a release-class dispatch is rejected when no
   * destination has been registered at all. Default `true`: money
   * must have a named destination before it moves. Set `false`
   * for advisory use where the destination lives elsewhere and
   * only changes are cooled down.
   */
  requireDestination?: boolean;
  /**
   * Clock override (milliseconds since the epoch) read when a call
   * omits its explicit timestamp; defaults to `Date.now()`. Inject
   * a fixed clock for deterministic tests and replays.
   */
  now?: () => number;
}

/** Options for {@link PayoutDestinationGuard.registerDestination}. */
export interface RegisterDestinationOptions {
  /** Caller-asserted actor recorded on the audit entry. */
  actor?: string;
  /** Logical timestamp (epoch ms); defaults to the guard clock. */
  atMs?: number;
}

/** Detached cooldown status returned by {@link PayoutDestinationGuard.status}. */
export interface PayoutDestinationStatus {
  /** The registered destination, when one is registered. */
  destination?: string;
  /** Canonical ISO time of the first registration, when registered. */
  registeredAt?: string;
  /** Canonical ISO time of the most recent change, when changed. */
  lastChangedAt?: string;
  /** Number of destination changes (first registration excluded). */
  changeCount: number;
  /** Configured cooldown window in milliseconds. */
  cooldownMs: number;
  /** Whether the first registration was exempt (config echo). */
  firstRegistrationExempt: boolean;
  /**
   * Canonical ISO time the active cooldown ends. Present only
   * while a cooldown window is (or was most recently) armed and
   * has not been superseded; read `cooldownActive` for liveness.
   */
  cooldownUntil?: string;
  /** True while `now < cooldownUntil` at the status read time. */
  cooldownActive: boolean;
  /** Milliseconds left in the cooldown at read time (0 when inactive). */
  remainingMs: number;
}

/** The kinds of payout-destination audit entries. */
export type PayoutDestinationAuditKind =
  | "registered"
  | "changed"
  | "unchanged"
  | "release-blocked";

/**
 * One append-only, hash-chained audit entry. `hash` is the SHA-256
 * of the canonical entry content chained over `prevHash`, so any
 * edit to a persisted log breaks {@link verifyPayoutDestinationAuditLog}
 * at the first tampered entry.
 */
export interface PayoutDestinationAuditEntry {
  /** 1-based sequence number, strictly increasing. */
  seq: number;
  kind: PayoutDestinationAuditKind;
  /** Canonical ISO logical time of the entry. */
  at: string;
  /** Destination after this entry (absent only before registration). */
  destination?: string;
  /** Destination before this entry, on `changed` entries. */
  previousDestination?: string;
  /** Caller-asserted actor, when supplied. */
  actor?: string;
  /** Cooldown end armed by this entry, on registration/change. */
  cooldownUntil?: string;
  /** Blocked event, on `release-blocked` entries. */
  event?: EscrowEvent;
  /** Milliseconds of cooldown left, on `release-blocked` entries. */
  remainingMs?: number;
  /** Why the entry happened, in recorded words. */
  basis: string;
  /** Hash of the previous entry (`"genesis"` for the first). */
  prevHash: string;
  /** SHA-256 hash of this entry chained over `prevHash`. */
  hash: string;
}

/** A settlement report with the payout-destination status attached. */
export type PayoutSettlementReport = SettlementReport & {
  payoutDestination: PayoutDestinationStatus;
};

/** Options for {@link PayoutDestinationGuard.settlementReport}. */
export interface PayoutSettlementReportOptions {
  /** ISO 4217 alpha-3 currency label, passed to the report builder. */
  currency?: string;
  /** Settlement parameters for a released escrow (report builder). */
  settlement?: { proFeeBps: number; referralCredits?: number };
  /** Partial-release parameters (report builder). */
  partialRelease?: {
    released: number;
    proFeeBps: number;
    referralCredits?: number;
  };
  /** Prior tranche settlements (report builder). */
  priorTrancheSettlements?: PriorTrancheSettlement[];
  /** Audit key for the report builder's keyed paths. */
  auditKey?: AuditKey;
  /** Logical read time for the attached status (epoch ms). */
  atMs?: number;
}

const CONFIG_FIELDS = new Set([
  "cooldownMs",
  "firstRegistrationExempt",
  "requireDestination",
  "now",
]);

const REGISTER_FIELDS = new Set(["actor", "atMs"]);

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function entryHash(entry: Omit<PayoutDestinationAuditEntry, "hash">): string {
  const canonical = JSON.stringify([
    entry.seq,
    entry.kind,
    entry.at,
    entry.destination ?? null,
    entry.previousDestination ?? null,
    entry.actor ?? null,
    entry.cooldownUntil ?? null,
    entry.event ?? null,
    entry.remainingMs ?? null,
    entry.basis,
    entry.prevHash,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Verify a payout-destination audit log's hash chain: sequence
 * numbers run 1..n, each `prevHash` names the previous entry's
 * `hash`, and every `hash` recomputes from the entry content.
 * Returns `false` on any break (including a malformed entry)
 * rather than throwing, mirroring `verifyHistoryChain`.
 */
export function verifyPayoutDestinationAuditLog(
  entries: readonly PayoutDestinationAuditEntry[]
): boolean {
  if (!Array.isArray(entries)) return false;
  let prevHash = "genesis";
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry === null || typeof entry !== "object") return false;
    if (entry.seq !== i + 1) return false;
    if (entry.prevHash !== prevHash) return false;
    const { hash, ...rest } = entry;
    if (typeof hash !== "string" || entryHash(rest) !== hash) return false;
    prevHash = hash;
  }
  return true;
}

/**
 * The payout-destination cooldown guard for one escrow. Build one
 * with {@link openPayoutDestinationGuard}; register the destination
 * with `registerDestination` and route dispatches through
 * `dispatch` so release-class events respect the cooldown. All
 * timestamps are logical: each method takes an explicit `atMs` (or
 * the dispatch `at` option) or reads the configured `now()` clock,
 * and the logical clock never moves backwards.
 */
export class PayoutDestinationGuard {
  private readonly _escrow: Escrow;
  private readonly _cooldownMs: number;
  private readonly _firstExempt: boolean;
  private readonly _requireDestination: boolean;
  private readonly _clock: () => number;
  private _destination: string | undefined;
  private _registeredAtMs: number | undefined;
  private _lastChangedAtMs: number | undefined;
  private _cooldownUntilMs: number | undefined;
  private _changeCount = 0;
  private readonly _audit: PayoutDestinationAuditEntry[] = [];
  private _lastObservedMs: number | undefined;

  constructor(escrow: Escrow, config: PayoutDestinationConfig) {
    if (!(escrow instanceof Escrow)) {
      throw new Error(
        `invalid payout destination guard: escrow must be an Escrow, got ${escrow === null ? "null" : typeof escrow}`
      );
    }
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("invalid payout destination config: config must be an object");
    }
    for (const key of Object.keys(config)) {
      if (!CONFIG_FIELDS.has(key)) {
        throw new Error(`invalid payout destination config: unknown option "${key}"`);
      }
    }
    if (
      typeof config.cooldownMs !== "number" ||
      !Number.isFinite(config.cooldownMs) ||
      config.cooldownMs <= 0
    ) {
      throw new Error(
        `invalid payout destination config: cooldownMs must be a positive finite number of milliseconds, got ${String(config.cooldownMs)}`
      );
    }
    for (const field of ["firstRegistrationExempt", "requireDestination"] as const) {
      if (config[field] !== undefined && typeof config[field] !== "boolean") {
        throw new Error(
          `invalid payout destination config: ${field} must be a boolean, got ${typeof config[field]}`
        );
      }
    }
    if (config.now !== undefined && typeof config.now !== "function") {
      throw new Error(
        `invalid payout destination config: now must be a function, got ${typeof config.now}`
      );
    }
    this._escrow = escrow;
    this._cooldownMs = config.cooldownMs;
    this._firstExempt = config.firstRegistrationExempt ?? true;
    this._requireDestination = config.requireDestination ?? true;
    this._clock = config.now ?? (() => Date.now());
  }

  /** The escrow this guard protects. */
  get escrow(): Escrow {
    return this._escrow;
  }

  /**
   * Register (or change) the payout destination. The first
   * registration arms a cooldown only when
   * `firstRegistrationExempt` is `false`; a change to a different
   * destination always arms a fresh `cooldownMs` window from the
   * change time (a change inside an active cooldown re-arms it —
   * the newest destination is the one that must cool down).
   * Re-registering the same destination is a recorded no-op that
   * neither starts nor extends a cooldown. Returns the audit
   * entry appended.
   */
  registerDestination(
    destination: string,
    opts?: RegisterDestinationOptions
  ): PayoutDestinationAuditEntry {
    if (typeof destination !== "string" || destination.trim().length === 0) {
      throw new Error(
        `invalid payout destination: destination must be a non-empty string, got ${JSON.stringify(destination)}`
      );
    }
    const value = destination.trim();
    if (value.length > MAX_PAYOUT_DESTINATION_LENGTH) {
      throw new Error(
        `invalid payout destination: destination must be at most ${MAX_PAYOUT_DESTINATION_LENGTH} characters, got ${value.length}`
      );
    }
    if (/[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error(
        "invalid payout destination: destination must not contain control characters"
      );
    }
    if (opts !== undefined) {
      if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
        throw new Error("invalid payout destination options: options must be an object");
      }
      for (const key of Object.keys(opts)) {
        if (!REGISTER_FIELDS.has(key)) {
          throw new Error(`invalid payout destination options: unknown option "${key}"`);
        }
      }
    }
    const actor = opts?.actor;
    if (actor !== undefined) {
      if (typeof actor !== "string" || actor.length === 0) {
        throw new Error(
          `invalid payout destination options: actor must be a non-empty string, got ${JSON.stringify(actor)}`
        );
      }
      if (actor.length > MAX_ACTOR_LENGTH) {
        throw new Error(
          `invalid payout destination options: actor must be at most ${MAX_ACTOR_LENGTH} characters, got ${actor.length}`
        );
      }
    }
    const at = this._readClock(opts?.atMs, "registerDestination");
    this._observe(at);

    if (this._destination === undefined) {
      this._destination = value;
      this._registeredAtMs = at;
      this._cooldownUntilMs = this._firstExempt
        ? undefined
        : at + this._cooldownMs;
      return this._append("registered", at, {
        destination: value,
        actor,
        cooldownUntilMs: this._cooldownUntilMs,
        basis: this._firstExempt
          ? `payout destination registered for escrow ${this._escrow.id} (first registration, exempt from cooldown)`
          : `payout destination registered for escrow ${this._escrow.id} (first registration, cooldown armed until ${iso(this._cooldownUntilMs!)})`,
      });
    }
    if (value === this._destination) {
      return this._append("unchanged", at, {
        destination: value,
        actor,
        basis:
          "payout destination re-registered unchanged; no cooldown started or extended",
      });
    }
    const previous = this._destination;
    this._destination = value;
    this._lastChangedAtMs = at;
    this._changeCount += 1;
    this._cooldownUntilMs = at + this._cooldownMs;
    return this._append("changed", at, {
      destination: value,
      previousDestination: previous,
      actor,
      cooldownUntilMs: this._cooldownUntilMs,
      basis:
        `payout destination changed for escrow ${this._escrow.id}; ` +
        `release-class dispatches frozen until ${iso(this._cooldownUntilMs)} ` +
        `(${this._cooldownMs}ms cooldown)`,
    });
  }

  /**
   * Dispatch an escrow event through the cooldown gate. Mirrors
   * `Escrow.dispatch(event, note, amount, opts)`; the logical time
   * is `opts.at` when supplied, else the guard clock, and is
   * stamped onto the dispatch so the escrow history and the guard
   * agree on when the release happened. A release-class event
   * inside an active cooldown (or with no destination registered
   * when `requireDestination` holds) throws a named rejection,
   * records a `release-blocked` audit entry, and leaves the escrow
   * untouched — no state change, no history append, no idempotency
   * key consumed. Non-release events pass straight through.
   */
  dispatch(
    event: EscrowEvent,
    note?: string,
    amount?: number,
    opts?: DispatchOptions
  ): EscrowState {
    const at = this._dispatchTimeMs(opts);
    this._observe(at);
    if (RELEASE_EVENT_SET.has(event)) {
      if (this._destination === undefined && this._requireDestination) {
        this._append("release-blocked", at, {
          event,
          actor: opts?.actor,
          basis: `${event} blocked: no payout destination registered for escrow ${this._escrow.id}`,
        });
        throw new Error(
          `payout destination required: ${event} blocked for escrow ${this._escrow.id} — no payout destination is registered`
        );
      }
      if (this._cooldownUntilMs !== undefined && at < this._cooldownUntilMs) {
        const remainingMs = this._cooldownUntilMs - at;
        this._append("release-blocked", at, {
          destination: this._destination,
          event,
          actor: opts?.actor,
          remainingMs,
          basis:
            `${event} blocked by payout-destination cooldown until ` +
            `${iso(this._cooldownUntilMs)} (${remainingMs}ms remaining)`,
        });
        throw new Error(
          `payout destination cooldown: ${event} blocked until ${iso(this._cooldownUntilMs)} ` +
            `(${remainingMs}ms remaining) — the payout destination changed at ` +
            `${iso(this._lastChangedAtMs ?? this._registeredAtMs!)} and releases stay frozen for ${this._cooldownMs}ms`
        );
      }
    }
    return this._escrow.dispatch(event, note, amount, {
      ...opts,
      at: opts?.at ?? iso(at),
    });
  }

  /**
   * Cooldown status at `atMs` (default: the guard clock). Reading
   * status does not advance the logical clock, so a status read
   * stamped in the future cannot block a later registration.
   */
  status(atMs?: number): PayoutDestinationStatus {
    const at = this._readClock(atMs, "status");
    const active =
      this._cooldownUntilMs !== undefined && at < this._cooldownUntilMs;
    return {
      ...(this._destination !== undefined
        ? { destination: this._destination }
        : {}),
      ...(this._registeredAtMs !== undefined
        ? { registeredAt: iso(this._registeredAtMs) }
        : {}),
      ...(this._lastChangedAtMs !== undefined
        ? { lastChangedAt: iso(this._lastChangedAtMs) }
        : {}),
      changeCount: this._changeCount,
      cooldownMs: this._cooldownMs,
      firstRegistrationExempt: this._firstExempt,
      ...(this._cooldownUntilMs !== undefined
        ? { cooldownUntil: iso(this._cooldownUntilMs) }
        : {}),
      cooldownActive: active,
      remainingMs: active ? this._cooldownUntilMs! - at : 0,
    };
  }

  /** Detached copies of the hash-chained audit log, in order. */
  auditLog(): PayoutDestinationAuditEntry[] {
    return this._audit.map((entry) => Object.freeze({ ...entry }));
  }

  /**
   * The standard settlement report for this escrow with the
   * payout-destination status attached as `payoutDestination`, so
   * the destination, change count, and cooldown state travel with
   * the settlement record instead of living in a side channel.
   */
  settlementReport(
    deposit: FeeBreakdown,
    opts?: PayoutSettlementReportOptions
  ): PayoutSettlementReport {
    const report = buildSettlementReport({
      escrowId: this._escrow.id,
      history: this._escrow.history,
      finalState: this._escrow.state,
      deposit,
      ...(opts?.currency !== undefined ? { currency: opts.currency } : {}),
      ...(opts?.settlement !== undefined
        ? { settlement: opts.settlement }
        : {}),
      ...(opts?.partialRelease !== undefined
        ? { partialRelease: opts.partialRelease }
        : {}),
      ...(opts?.priorTrancheSettlements !== undefined
        ? { priorTrancheSettlements: opts.priorTrancheSettlements }
        : {}),
      ...(opts?.auditKey !== undefined ? { auditKey: opts.auditKey } : {}),
    });
    return { ...report, payoutDestination: this.status(opts?.atMs) };
  }

  private _dispatchTimeMs(opts?: DispatchOptions): number {
    if (opts?.at !== undefined) {
      const ms =
        opts.at instanceof Date ? opts.at.getTime() : Date.parse(opts.at);
      if (!Number.isFinite(ms)) {
        throw new Error(
          `invalid payout destination dispatch: at must be a valid timestamp, got ${JSON.stringify(opts.at)}`
        );
      }
      return ms;
    }
    return this._readClock(undefined, "dispatch");
  }

  private _readClock(atMs: number | undefined, where: string): number {
    const at = atMs ?? this._clock();
    if (typeof at !== "number" || !Number.isFinite(at)) {
      throw new Error(
        `invalid payout destination ${where}: timestamp must be a finite number of epoch milliseconds, got ${String(at)}`
      );
    }
    return at;
  }

  private _observe(at: number): void {
    if (this._lastObservedMs !== undefined && at < this._lastObservedMs) {
      throw new Error(
        `payout destination clock moved backwards: ${iso(at)} is before the last observed ${iso(this._lastObservedMs)}`
      );
    }
    this._lastObservedMs = at;
  }

  private _append(
    kind: PayoutDestinationAuditKind,
    atMs: number,
    fields: {
      destination?: string | undefined;
      previousDestination?: string | undefined;
      actor?: string | undefined;
      cooldownUntilMs?: number | undefined;
      event?: EscrowEvent | undefined;
      remainingMs?: number | undefined;
      basis: string;
    }
  ): PayoutDestinationAuditEntry {
    const prevHash =
      this._audit.length === 0
        ? "genesis"
        : this._audit[this._audit.length - 1]!.hash;
    const rest: Omit<PayoutDestinationAuditEntry, "hash"> = {
      seq: this._audit.length + 1,
      kind,
      at: iso(atMs),
      ...(fields.destination !== undefined
        ? { destination: fields.destination }
        : {}),
      ...(fields.previousDestination !== undefined
        ? { previousDestination: fields.previousDestination }
        : {}),
      ...(fields.actor !== undefined ? { actor: fields.actor } : {}),
      ...(fields.cooldownUntilMs !== undefined
        ? { cooldownUntil: iso(fields.cooldownUntilMs) }
        : {}),
      ...(fields.event !== undefined ? { event: fields.event } : {}),
      ...(fields.remainingMs !== undefined
        ? { remainingMs: fields.remainingMs }
        : {}),
      basis: fields.basis,
      prevHash,
    };
    const entry: PayoutDestinationAuditEntry = {
      ...rest,
      hash: entryHash(rest),
    };
    this._audit.push(entry);
    return Object.freeze({ ...entry });
  }
}

/**
 * Open a payout-destination cooldown guard on an escrow; see
 * {@link PayoutDestinationGuard} for the lifecycle and the honesty
 * boundaries (single-process control, caller-asserted actor,
 * in-memory state).
 */
export function openPayoutDestinationGuard(
  escrow: Escrow,
  config: PayoutDestinationConfig
): PayoutDestinationGuard {
  return new PayoutDestinationGuard(escrow, config);
}
