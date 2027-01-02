/**
 * Payout cut-off and business-day value dating (backlog #1984).
 *
 * Payout batches, FX conversion, tax withholding, and
 * confirmation of payee already exist in this library, but none
 * of them answered the seller's first question after a release:
 * "when does the money actually land?" In production that answer
 * is a daily cut-off plus a business-day calendar. A release
 * instructed after the cut-off, on a weekend, or on a bank
 * holiday does not settle that day, however instant the release
 * event felt. This module makes the promise explicit:
 *
 * - `computePayoutValueDate(releasedAtMs, calendar)` is the pure
 *   rule. The calendar is caller-supplied: a fixed UTC offset
 *   declaration, a local cut-off time (default "16:00"), weekend
 *   weekdays (default Saturday/Sunday), a holiday list, and an
 *   optional settlement lag in business days. Malformed dates,
 *   duplicate holidays, and impossible calendars fail closed.
 * - The boundary is pinned: a release at or before the cut-off
 *   on a business day values that same business day (exact
 *   equality makes the cut); one millisecond after rolls to the
 *   next business day. Releases on non-business days roll
 *   forward over weekends, holiday stretches, and year ends,
 *   with every skipped day counted and the roll reasons named
 *   (`AFTER_CUT_OFF`, `WEEKEND`, `HOLIDAY`).
 * - `PayoutValueDateLedger.schedulePayout(input)` records the
 *   promised value date at release time, idempotently by
 *   `eventId`, in a SHA-256 hash-chained audit log. If the
 *   release arrives after a funding deadline, the auto-refund
 *   path takes precedence and no value date is promised at all
 *   (`FUNDING_DEADLINE_PASSED_AUTO_REFUND`) — a payout promise
 *   must never outrank a refund the funder is already owed.
 * - `settlementReport(asOfMs)` lists every scheduled payout with
 *   its value-date column, totals grouped by value date, and
 *   names payouts whose value date has passed without a
 *   `confirmArrival` as `VALUE_DATE_OVERDUE`, so a missed
 *   settlement is a named operational fact, not a support ticket
 *   waiting to happen. `buildPayoutValueDateWebhookEvent`
 *   renders an entry (roll reasons included) for the seller
 *   notification a platform would send at release time.
 *
 * Honesty notes: the holiday calendar and cut-off are sample
 * caller-supplied policy, not any bank's real clearing calendar;
 * the fixed UTC offset does not model daylight-saving changes,
 * so callers in DST zones must supply the offset in force. This
 * module moves no money and guarantees no arrival — it computes
 * and records the value date the caller promises, and flags when
 * that promise is overdue. State is in-memory; persist the audit
 * entries across restarts.
 */

import { createHash } from "node:crypto";

/** Longest accepted payout event / escrow identifier. */
export const MAX_PAYOUT_VALUE_DATE_ID_LENGTH = 128;
/** Default local cut-off: releases at or before it value same-day. */
export const DEFAULT_PAYOUT_CUT_OFF_LOCAL = "16:00";
/** Default weekend weekdays (0 = Sunday .. 6 = Saturday). */
export const DEFAULT_PAYOUT_WEEKEND_DAYS: readonly number[] = [0, 6];

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CUT_OFF_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Why a payout's value date is not its release date. */
export type PayoutRollReason = "AFTER_CUT_OFF" | "WEEKEND" | "HOLIDAY";

/** Lifecycle of one scheduled payout. */
export type PayoutValueDateStatus =
  | "scheduled"
  | "arrived"
  | "auto_refund_precedes_payout";

/** Caller-supplied business-day calendar and cut-off policy. */
export interface PayoutCutoffCalendar {
  /**
   * Fixed offset from UTC in minutes for the clearing zone
   * (e.g. 480 for UTC+08:00, -300 for UTC-05:00). Default 0.
   * Does not model daylight saving; supply the offset in force.
   */
  utcOffsetMinutes?: number;
  /** Local cut-off "HH:MM". Default "16:00". At or before makes it. */
  cutOffLocal?: string;
  /** Weekend weekdays, 0 = Sunday .. 6 = Saturday. Default [0, 6]. */
  weekendDays?: readonly number[];
  /** Holiday dates "YYYY-MM-DD" in the clearing zone. Default []. */
  holidays?: readonly string[];
  /**
   * Extra business days between processing and value (T+n).
   * Default 0: value date is the processing business day.
   */
  settlementLagBusinessDays?: number;
}

/** Result of the pure value-date rule. */
export interface PayoutValueDateResult {
  /** Local calendar date of the release, "YYYY-MM-DD". */
  releaseLocalDate: string;
  /** Business day the instruction is processed, "YYYY-MM-DD". */
  processingDate: string;
  /** Promised value date (processing + lag), "YYYY-MM-DD". */
  valueDate: string;
  /** True when the value date is after the release local date. */
  rolled: boolean;
  /** Calendar days skipped between release and processing. */
  skippedCalendarDays: number;
  /** Named reasons the instruction did not process on release day. */
  reasons: readonly PayoutRollReason[];
}

/** One release to schedule a value date for. */
export interface SchedulePayoutInput {
  /** Idempotency key for this payout. */
  eventId: string;
  /** Escrow the release belongs to, for the audit trail. */
  escrowId?: string;
  /** Payout amount in integer minor units; must be positive. */
  amountMinor: number;
  /** Release instruction time (ms since epoch). */
  releasedAtMs: number;
  /**
   * Funding deadline of the campaign, when one applies. A release
   * after it gets no value-date promise: auto-refund precedes.
   */
  fundingDeadlineAtMs?: number;
}

/** One hash-chained audit entry. */
export interface PayoutValueDateAuditEntry {
  seq: number;
  eventId: string;
  escrowId: string | null;
  amountMinor: number;
  releasedAtMs: number;
  status: PayoutValueDateStatus;
  /** Promised value date, or null when auto-refund precedes. */
  valueDate: string | null;
  processingDate: string | null;
  reasons: readonly string[];
  arrivedAtMs: number | null;
  prevHash: string;
  hash: string;
}

/** Return of scheduling one payout. */
export interface SchedulePayoutReceipt {
  entry: PayoutValueDateAuditEntry;
  duplicate: boolean;
  status: PayoutValueDateStatus;
  valueDate: string | null;
  processingDate: string | null;
  rolled: boolean;
  reasons: readonly string[];
}

/** One row of the settlement report, value date included. */
export interface PayoutValueDateReportRow {
  eventId: string;
  escrowId: string | null;
  amountMinor: number;
  valueDate: string | null;
  status: PayoutValueDateStatus | "overdue";
  /** Named flags, e.g. VALUE_DATE_OVERDUE. */
  flags: readonly string[];
}

/** Settlement-facing value-date totals. */
export interface PayoutValueDateSettlementReport {
  rows: readonly PayoutValueDateReportRow[];
  /** Amount totals keyed by promised value date. */
  totalsByValueDate: Readonly<Record<string, number>>;
  scheduledMinor: number;
  arrivedMinor: number;
  /** Amount past its value date with no arrival confirmed. */
  overdueMinor: number;
  overdueCount: number;
  autoRefundPrecedesMinor: number;
  entryCount: number;
}

/** Webhook payload announcing a promised value date. */
export interface PayoutValueDateWebhookEvent {
  id: string;
  type: "escrow.payout.value_date_promised" | "escrow.payout.auto_refund_precedes";
  createdAtMs: number;
  data: {
    eventId: string;
    escrowId: string | null;
    amountMinor: number;
    valueDate: string | null;
    processingDate: string | null;
    reasons: readonly string[];
  };
}

/** Thrown when an `eventId` is reused for a different payout. */
export class PayoutValueDateConflictError extends Error {
  readonly code = "PAYOUT_VALUE_DATE_CONFLICT";
  constructor(eventId: string) {
    super(
      `payout event id "${eventId}" was already recorded for a different payout`
    );
    this.name = "PayoutValueDateConflictError";
  }
}

interface ResolvedCalendar {
  utcOffsetMinutes: number;
  cutOffMinutesOfDay: number;
  weekendDays: ReadonlySet<number>;
  holidays: ReadonlySet<string>;
  settlementLagBusinessDays: number;
}

function assertPlainObject(value: unknown, label: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function rejectUnknownFields(
  obj: object,
  allowed: readonly string[],
  label: string
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${label} has unknown field "${key}"`);
    }
  }
}

function assertId(value: unknown, label: string): asserts value is string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > MAX_PAYOUT_VALUE_DATE_ID_LENGTH
  ) {
    throw new TypeError(
      `${label} must be a non-empty string of at most ${MAX_PAYOUT_VALUE_DATE_ID_LENGTH} characters`
    );
  }
}

function assertMs(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a non-negative safe integer (ms)`);
  }
}

/** Days since epoch for a UTC calendar date, validating it exists. */
function epochDayOf(year: number, month: number, day: number): number {
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    throw new RangeError(
      `invalid calendar date ${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    );
  }
  return Math.floor(ms / DAY_MS);
}

function parseHoliday(value: unknown): string {
  if (typeof value !== "string") {
    throw new TypeError("holidays entries must be \"YYYY-MM-DD\" strings");
  }
  const m = DATE_RE.exec(value);
  if (!m) {
    throw new TypeError(`holiday "${value}" must be formatted YYYY-MM-DD`);
  }
  epochDayOf(Number(m[1]), Number(m[2]), Number(m[3]));
  return value;
}

function resolveCalendar(
  calendar: PayoutCutoffCalendar
): ResolvedCalendar {
  assertPlainObject(calendar, "calendar");
  rejectUnknownFields(
    calendar,
    [
      "utcOffsetMinutes",
      "cutOffLocal",
      "weekendDays",
      "holidays",
      "settlementLagBusinessDays",
    ],
    "calendar"
  );
  const utcOffsetMinutes: number = calendar.utcOffsetMinutes ?? 0;
  if (
    typeof utcOffsetMinutes !== "number" ||
    !Number.isSafeInteger(utcOffsetMinutes) ||
    utcOffsetMinutes < -720 ||
    utcOffsetMinutes > 840
  ) {
    throw new RangeError(
      "utcOffsetMinutes must be an integer in [-720, 840]"
    );
  }
  const cutOffLocal = calendar.cutOffLocal ?? DEFAULT_PAYOUT_CUT_OFF_LOCAL;
  const cutMatch =
    typeof cutOffLocal === "string" ? CUT_OFF_RE.exec(cutOffLocal) : null;
  if (!cutMatch) {
    throw new TypeError('cutOffLocal must be "HH:MM" in 24-hour time');
  }
  const cutOffMinutesOfDay =
    Number(cutMatch[1]) * 60 + Number(cutMatch[2]);

  const weekendInput = calendar.weekendDays ?? DEFAULT_PAYOUT_WEEKEND_DAYS;
  if (!Array.isArray(weekendInput)) {
    throw new TypeError("weekendDays must be an array of weekdays 0-6");
  }
  const weekendDays = new Set<number>();
  for (const day of weekendInput) {
    if (!Number.isSafeInteger(day) || day < 0 || day > 6) {
      throw new RangeError("weekendDays entries must be integers in [0, 6]");
    }
    if (weekendDays.has(day)) {
      throw new RangeError(`weekendDays repeats weekday ${day}`);
    }
    weekendDays.add(day);
  }
  if (weekendDays.size >= 7) {
    throw new RangeError(
      "weekendDays cannot cover every weekday; no business day would exist"
    );
  }

  const holidayInput = calendar.holidays ?? [];
  if (!Array.isArray(holidayInput)) {
    throw new TypeError("holidays must be an array of YYYY-MM-DD strings");
  }
  const holidays = new Set<string>();
  for (const raw of holidayInput) {
    const holiday = parseHoliday(raw);
    if (holidays.has(holiday)) {
      throw new RangeError(`holidays repeats ${holiday}`);
    }
    holidays.add(holiday);
  }

  const settlementLagBusinessDays: number =
    calendar.settlementLagBusinessDays ?? 0;
  if (
    typeof settlementLagBusinessDays !== "number" ||
    !Number.isSafeInteger(settlementLagBusinessDays) ||
    settlementLagBusinessDays < 0 ||
    settlementLagBusinessDays > 30
  ) {
    throw new RangeError(
      "settlementLagBusinessDays must be an integer in [0, 30]"
    );
  }
  return {
    utcOffsetMinutes,
    cutOffMinutesOfDay,
    weekendDays,
    holidays,
    settlementLagBusinessDays,
  };
}

function formatEpochDay(epochDay: number): string {
  const d = new Date(epochDay * DAY_MS);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function weekdayOfEpochDay(epochDay: number): number {
  return new Date(epochDay * DAY_MS).getUTCDay();
}

function isBusinessEpochDay(
  epochDay: number,
  cal: ResolvedCalendar
): boolean {
  return (
    !cal.weekendDays.has(weekdayOfEpochDay(epochDay)) &&
    !cal.holidays.has(formatEpochDay(epochDay))
  );
}

/**
 * Is `date` ("YYYY-MM-DD") a business day under `calendar`?
 * Malformed dates fail closed with a throw, never a guess.
 */
export function isPayoutBusinessDay(
  date: string,
  calendar: PayoutCutoffCalendar = {}
): boolean {
  const cal = resolveCalendar(calendar);
  const parsed = parseHoliday(date);
  const m = DATE_RE.exec(parsed) as RegExpExecArray;
  return isBusinessEpochDay(
    epochDayOf(Number(m[1]), Number(m[2]), Number(m[3])),
    cal
  );
}

function computeWithCalendar(
  releasedAtMs: number,
  cal: ResolvedCalendar
): PayoutValueDateResult {
  assertMs(releasedAtMs, "releasedAtMs");
  const localMs = releasedAtMs + cal.utcOffsetMinutes * 60_000;
  const releaseEpochDay = Math.floor(localMs / DAY_MS);
  const msOfDay = localMs - releaseEpochDay * DAY_MS;
  const reasons: PayoutRollReason[] = [];

  let processingEpochDay = releaseEpochDay;
  if (!isBusinessEpochDay(releaseEpochDay, cal)) {
    if (cal.holidays.has(formatEpochDay(releaseEpochDay))) {
      reasons.push("HOLIDAY");
    }
    if (cal.weekendDays.has(weekdayOfEpochDay(releaseEpochDay))) {
      reasons.push("WEEKEND");
    }
    processingEpochDay += 1;
  } else if (msOfDay > cal.cutOffMinutesOfDay * 60_000) {
    // Exact equality with the cut-off makes the cut; strictly
    // after it rolls. One millisecond decides, by design.
    reasons.push("AFTER_CUT_OFF");
    processingEpochDay += 1;
  }
  while (!isBusinessEpochDay(processingEpochDay, cal)) {
    processingEpochDay += 1;
  }

  let valueEpochDay = processingEpochDay;
  for (let i = 0; i < cal.settlementLagBusinessDays; i += 1) {
    valueEpochDay += 1;
    while (!isBusinessEpochDay(valueEpochDay, cal)) {
      valueEpochDay += 1;
    }
  }

  return {
    releaseLocalDate: formatEpochDay(releaseEpochDay),
    processingDate: formatEpochDay(processingEpochDay),
    valueDate: formatEpochDay(valueEpochDay),
    rolled: valueEpochDay > releaseEpochDay,
    skippedCalendarDays: processingEpochDay - releaseEpochDay,
    reasons,
  };
}

/**
 * Pure value-date rule: when does a release instructed at
 * `releasedAtMs` promise to land, under `calendar`?
 */
export function computePayoutValueDate(
  releasedAtMs: number,
  calendar: PayoutCutoffCalendar = {}
): PayoutValueDateResult {
  return computeWithCalendar(releasedAtMs, resolveCalendar(calendar));
}

function entryHash(
  entry: Omit<PayoutValueDateAuditEntry, "hash">
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        entry.seq,
        entry.eventId,
        entry.escrowId,
        entry.amountMinor,
        entry.releasedAtMs,
        entry.status,
        entry.valueDate,
        entry.processingDate,
        entry.reasons,
        entry.arrivedAtMs,
        entry.prevHash,
      ])
    )
    .digest("hex");
}

/**
 * Verify a hash-chained payout value-date audit log end to end.
 * Arrival confirmations are recorded outside the chain (they do
 * not rewrite the promise), so `arrivedAtMs` is excluded here by
 * verifying against the scheduled form of each entry.
 */
export function verifyPayoutValueDateAuditLog(
  entries: readonly PayoutValueDateAuditEntry[]
): boolean {
  let prevHash = "0".repeat(64);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] as PayoutValueDateAuditEntry;
    if (entry.seq !== i || entry.prevHash !== prevHash) return false;
    const { hash, ...rest } = entry;
    const scheduledForm = {
      ...rest,
      arrivedAtMs: null,
      status:
        entry.arrivedAtMs !== null
          ? ("scheduled" as PayoutValueDateStatus)
          : entry.status,
    };
    if (entryHash(scheduledForm) !== hash) return false;
    prevHash = hash;
  }
  return true;
}

/** Render one audit entry as the seller-facing webhook payload. */
export function buildPayoutValueDateWebhookEvent(
  entry: PayoutValueDateAuditEntry
): PayoutValueDateWebhookEvent {
  return {
    id: `payout-value-date:${entry.hash.slice(0, 32)}`,
    type:
      entry.status === "auto_refund_precedes_payout"
        ? "escrow.payout.auto_refund_precedes"
        : "escrow.payout.value_date_promised",
    createdAtMs: entry.releasedAtMs,
    data: {
      eventId: entry.eventId,
      escrowId: entry.escrowId,
      amountMinor: entry.amountMinor,
      valueDate: entry.valueDate,
      processingDate: entry.processingDate,
      reasons: entry.reasons,
    },
  };
}

/**
 * Ledger of promised payout value dates under one calendar.
 * Scheduling is idempotent by `eventId`; arrival is confirmed
 * explicitly so overdue promises can be named in the report.
 */
export class PayoutValueDateLedger {
  readonly #calendar: ResolvedCalendar;
  readonly #entries: PayoutValueDateAuditEntry[] = [];
  readonly #byEventId = new Map<string, PayoutValueDateAuditEntry>();

  constructor(calendar: PayoutCutoffCalendar = {}) {
    this.#calendar = resolveCalendar(calendar);
  }

  /** Audit entries in order (defensive copy). */
  get entries(): readonly PayoutValueDateAuditEntry[] {
    return this.#entries.map((e) => ({ ...e, reasons: [...e.reasons] }));
  }

  /** Pure value-date preview under this ledger's calendar. */
  previewValueDate(releasedAtMs: number): PayoutValueDateResult {
    return computeWithCalendar(releasedAtMs, this.#calendar);
  }

  /**
   * Record the value-date promise for one release. A release
   * after its funding deadline promises nothing: auto-refund
   * precedes payout, named in the receipt reasons.
   */
  schedulePayout(input: SchedulePayoutInput): SchedulePayoutReceipt {
    assertPlainObject(input, "input");
    rejectUnknownFields(
      input,
      ["eventId", "escrowId", "amountMinor", "releasedAtMs", "fundingDeadlineAtMs"],
      "input"
    );
    assertId(input.eventId, "eventId");
    if (input.escrowId !== undefined) assertId(input.escrowId, "escrowId");
    if (
      typeof input.amountMinor !== "number" ||
      !Number.isSafeInteger(input.amountMinor) ||
      input.amountMinor <= 0
    ) {
      throw new TypeError("amountMinor must be a positive safe integer");
    }
    assertMs(input.releasedAtMs, "releasedAtMs");
    if (input.fundingDeadlineAtMs !== undefined) {
      assertMs(input.fundingDeadlineAtMs, "fundingDeadlineAtMs");
    }

    const existing = this.#byEventId.get(input.eventId);
    if (existing) {
      if (
        existing.amountMinor !== input.amountMinor ||
        existing.releasedAtMs !== input.releasedAtMs ||
        existing.escrowId !== (input.escrowId ?? null)
      ) {
        throw new PayoutValueDateConflictError(input.eventId);
      }
      return {
        entry: { ...existing, reasons: [...existing.reasons] },
        duplicate: true,
        status: existing.status,
        valueDate: existing.valueDate,
        processingDate: existing.processingDate,
        rolled:
          existing.valueDate !== null &&
          existing.valueDate >
            formatEpochDay(
              Math.floor(
                (existing.releasedAtMs +
                  this.#calendar.utcOffsetMinutes * 60_000) /
                  DAY_MS
              )
            ),
        reasons: [...existing.reasons],
      };
    }

    const autoRefundPrecedes =
      input.fundingDeadlineAtMs !== undefined &&
      input.releasedAtMs > input.fundingDeadlineAtMs;
    const computed = autoRefundPrecedes
      ? null
      : computeWithCalendar(input.releasedAtMs, this.#calendar);
    const reasons: string[] = autoRefundPrecedes
      ? ["FUNDING_DEADLINE_PASSED_AUTO_REFUND"]
      : [...(computed as PayoutValueDateResult).reasons];

    const prevHash =
      this.#entries.length === 0
        ? "0".repeat(64)
        : (this.#entries[this.#entries.length - 1] as PayoutValueDateAuditEntry)
            .hash;
    const base: Omit<PayoutValueDateAuditEntry, "hash"> = {
      seq: this.#entries.length,
      eventId: input.eventId,
      escrowId: input.escrowId ?? null,
      amountMinor: input.amountMinor,
      releasedAtMs: input.releasedAtMs,
      status: autoRefundPrecedes
        ? "auto_refund_precedes_payout"
        : "scheduled",
      valueDate: computed?.valueDate ?? null,
      processingDate: computed?.processingDate ?? null,
      reasons,
      arrivedAtMs: null,
      prevHash,
    };
    const entry: PayoutValueDateAuditEntry = {
      ...base,
      hash: entryHash(base),
    };
    this.#entries.push(entry);
    this.#byEventId.set(entry.eventId, entry);
    return {
      entry: { ...entry, reasons: [...entry.reasons] },
      duplicate: false,
      status: entry.status,
      valueDate: entry.valueDate,
      processingDate: entry.processingDate,
      rolled: computed?.rolled ?? false,
      reasons: [...reasons],
    };
  }

  /**
   * Confirm a scheduled payout actually arrived. Idempotent for
   * the same arrival time; a different one is a conflict.
   */
  confirmArrival(eventId: string, arrivedAtMs: number): PayoutValueDateAuditEntry {
    assertId(eventId, "eventId");
    assertMs(arrivedAtMs, "arrivedAtMs");
    const entry = this.#byEventId.get(eventId);
    if (!entry) {
      throw new RangeError(`unknown payout event id "${eventId}"`);
    }
    if (entry.status === "auto_refund_precedes_payout") {
      throw new RangeError(
        `payout "${eventId}" was superseded by auto-refund and cannot arrive`
      );
    }
    if (entry.arrivedAtMs !== null) {
      if (entry.arrivedAtMs !== arrivedAtMs) {
        throw new PayoutValueDateConflictError(eventId);
      }
      return { ...entry, reasons: [...entry.reasons] };
    }
    if (arrivedAtMs < entry.releasedAtMs) {
      throw new RangeError("arrivedAtMs cannot precede the release");
    }
    entry.arrivedAtMs = arrivedAtMs;
    entry.status = "arrived";
    return { ...entry, reasons: [...entry.reasons] };
  }

  /**
   * Settlement report as of `asOfMs`: every payout with its
   * value-date column, totals by value date, and overdue
   * promises named `VALUE_DATE_OVERDUE`. A payout is overdue
   * once the local calendar date is strictly after its value
   * date with no arrival confirmed.
   */
  settlementReport(asOfMs: number): PayoutValueDateSettlementReport {
    assertMs(asOfMs, "asOfMs");
    const asOfLocalDate = formatEpochDay(
      Math.floor(
        (asOfMs + this.#calendar.utcOffsetMinutes * 60_000) / DAY_MS
      )
    );
    const rows: PayoutValueDateReportRow[] = [];
    const totalsByValueDate: Record<string, number> = {};
    let scheduledMinor = 0;
    let arrivedMinor = 0;
    let overdueMinor = 0;
    let overdueCount = 0;
    let autoRefundPrecedesMinor = 0;
    for (const entry of this.#entries) {
      const overdue =
        entry.status === "scheduled" &&
        entry.valueDate !== null &&
        asOfLocalDate > entry.valueDate;
      if (entry.valueDate !== null) {
        totalsByValueDate[entry.valueDate] =
          (totalsByValueDate[entry.valueDate] ?? 0) + entry.amountMinor;
      }
      if (entry.status === "arrived") arrivedMinor += entry.amountMinor;
      else if (entry.status === "auto_refund_precedes_payout") {
        autoRefundPrecedesMinor += entry.amountMinor;
      } else if (overdue) {
        overdueMinor += entry.amountMinor;
        overdueCount += 1;
      } else {
        scheduledMinor += entry.amountMinor;
      }
      rows.push({
        eventId: entry.eventId,
        escrowId: entry.escrowId,
        amountMinor: entry.amountMinor,
        valueDate: entry.valueDate,
        status: overdue ? "overdue" : entry.status,
        flags: overdue ? ["VALUE_DATE_OVERDUE"] : [],
      });
    }
    return {
      rows,
      totalsByValueDate,
      scheduledMinor,
      arrivedMinor,
      overdueMinor,
      overdueCount,
      autoRefundPrecedesMinor,
      entryCount: this.#entries.length,
    };
  }
}

/** Open a payout value-date ledger under `calendar`. */
export function openPayoutValueDateLedger(
  calendar: PayoutCutoffCalendar = {}
): PayoutValueDateLedger {
  return new PayoutValueDateLedger(calendar);
}
