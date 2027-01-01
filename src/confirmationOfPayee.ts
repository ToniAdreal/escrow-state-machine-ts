/**
 * Confirmation of Payee beneficiary check (backlog #1964).
 *
 * Before escrow funds are released to a bank account, the payer
 * should know the name they typed is the name on the account.
 * That is the Confirmation of Payee (CoP) control the UK runs
 * on Faster Payments and the EU now mandates as Verification
 * of Payee for instant credit transfers: it is the main
 * defence against authorised-push-payment fraud and plain
 * mistyped account details, and until now this library could
 * batch a payout to a beneficiary it had never name-checked.
 * This module is that check, in three layers:
 *
 * - `checkConfirmationOfPayee(input)` compares the
 *   payer-provided name against the name on the account the
 *   caller's bank lookup returned. Names are normalized
 *   first (Unicode diacritics folded, punctuation dropped,
 *   legal-form suffixes like Ltd/Inc/GmbH stripped, middle
 *   initials ignored), then scored token by token: exact
 *   tokens, initials ("J Smith" for "John Smith"), common
 *   diminutives ("Bob" for "Robert"), prefixes, and
 *   Damerau-Levenshtein typo tolerance. The outcome is the
 *   CoP vocabulary: `match`, `close_match`, `no_match`, plus
 *   the account-state answers `account_not_found`,
 *   `account_closed`, and `account_switched`. A personal /
 *   business account-type mismatch answers `no_match`
 *   without scoring the name, as CoP does. The name on file
 *   is revealed for display only on `close_match` — that is
 *   the one outcome where showing it helps the payer decide;
 *   on `no_match` revealing it would hand a fraudster the
 *   correct name to retry with.
 * - `decidePayeePayout(check, options)` turns a check into a
 *   release decision, amount-tiered: a match proceeds, a
 *   close match proceeds with a warning below the high-value
 *   threshold and needs a recorded override at or above it,
 *   a no-match is blocked unless overridden by two different
 *   people (maker-checker) under an override cap, and the
 *   account-state outcomes block unconditionally — no
 *   override fixes a closed or nonexistent account.
 * - `openPayeeCheckLedger()` records checks idempotently by
 *   `checkId` (replaying the same check returns the original
 *   entry flagged `duplicate`; reusing the id for a
 *   different check fails closed with
 *   `PayeeCheckConflictError`) in a SHA-256 hash-chained
 *   audit log, so the pre-release name check that justified
 *   a payout is tamper-evident evidence, and
 *   `checkPayeeBatch` screens a whole payout batch up front
 *   with per-outcome counts.
 *
 * Honesty notes: this module scores names the caller already
 * obtained; it does not query a bank, a CoP directory, or any
 * account-name service, and a `match` means "these two name
 * strings agree", not "this account belongs to your intended
 * beneficiary" — a fraudster's own account matches their own
 * name perfectly. The diminutive table is a small built-in
 * English list, not a locale-complete nickname database, and
 * transliteration (CJK, Cyrillic, Arabic scripts) is out of
 * scope: names in those scripts normalize to themselves and
 * only exact or near-exact strings score. State is
 * in-memory; persist the ledger entries across restarts or
 * the idempotency guard has nothing to check against.
 */

import { createHash } from "node:crypto";

/** Longest accepted payee name string. */
export const MAX_PAYEE_NAME_LENGTH = 140;
/** Longest accepted check identifier / beneficiary reference. */
export const MAX_PAYEE_CHECK_ID_LENGTH = 128;

/** Account holder kind, as the payer declares and the bank holds. */
export type PayeeAccountType = "personal" | "business";

/** Account state reported by the caller's bank lookup. */
export type PayeeAccountStatus =
  | "open"
  | "not_found"
  | "closed"
  | "switched";

/** Confirmation of Payee outcome vocabulary. */
export type PayeeCheckOutcome =
  | "match"
  | "close_match"
  | "no_match"
  | "account_not_found"
  | "account_closed"
  | "account_switched";

/** What the payer-facing flow should do with an outcome. */
export type PayeeRecommendedAction =
  | "proceed"
  | "warn_and_confirm"
  | "do_not_proceed";

/** Release decision from {@link decidePayeePayout}. */
export type PayeePayoutDecisionKind =
  | "allow"
  | "allow_with_warning"
  | "allow_with_override"
  | "require_override"
  | "block";

/** Scoring thresholds for {@link checkConfirmationOfPayee}. */
export interface PayeeCheckConfig {
  /**
   * Minimum score (0, 1] for a `match`. Default 0.95, so an
   * initial-for-first-name ("J Smith" vs "John Smith", 0.925)
   * is a close match, not a match.
   */
  matchThreshold?: number;
  /**
   * Minimum score (0, 1] for a `close_match`; below it the
   * outcome is `no_match`. Default 0.7. Must be below
   * `matchThreshold`.
   */
  closeMatchThreshold?: number;
}

/** One Confirmation of Payee check. */
export interface PayeeCheckInput {
  /** Name the payer entered for the beneficiary. */
  providedName: string;
  /** Name on the account, from the caller's bank lookup. */
  accountName: string;
  /** Account type the payer declared, if the flow asks. */
  expectedAccountType?: PayeeAccountType;
  /** Account type the bank holds, if the lookup returned it. */
  accountType?: PayeeAccountType;
  /** Account state from the lookup. Default `"open"`. */
  accountStatus?: PayeeAccountStatus;
}

/** Result of {@link checkConfirmationOfPayee}. */
export interface PayeeCheckResult {
  outcome: PayeeCheckOutcome;
  /**
   * Name-agreement score in [0, 1], or `null` when no name
   * comparison was made (account-state outcomes and
   * account-type mismatch).
   */
  score: number | null;
  /** Normalized payer-provided name the score was computed on. */
  normalizedProvidedName: string;
  /**
   * Name on file to show the payer: the verbatim account name
   * on `close_match`, `null` on every other outcome.
   */
  displayAccountName: string | null;
  recommendedAction: PayeeRecommendedAction;
  /** Machine-readable reason codes, e.g. `"name_close"`. */
  reasons: readonly string[];
}

/** Override evidence for {@link decidePayeePayout}. */
export interface PayeeOverride {
  /** Who is overriding (maker). */
  by: string;
  /** Why, recorded verbatim; must be non-empty. */
  reason: string;
  /**
   * Second approver (checker). Required for a `no_match`
   * override and must differ from `by`.
   */
  secondApprover?: string;
}

/** Options for {@link decidePayeePayout}. */
export interface PayeePayoutDecisionOptions {
  /** Payout amount in integer minor units. */
  amountMinor: number;
  /**
   * At or above this amount a `close_match` needs an
   * override. Default 100_000 minor units.
   */
  highValueThresholdMinor?: number;
  /**
   * Largest amount a two-person override may release on a
   * `no_match`. Default 1_000_000 minor units.
   */
  overrideCapMinor?: number;
  /** Override evidence, when a human has reviewed the check. */
  override?: PayeeOverride;
}

/** Decision from {@link decidePayeePayout}. */
export interface PayeePayoutDecision {
  decision: PayeePayoutDecisionKind;
  outcome: PayeeCheckOutcome;
  amountMinor: number;
  /** Machine-readable reason codes naming the rule that fired. */
  reasons: readonly string[];
}

/** A check recorded in the ledger: input plus identity and time. */
export interface PayeeCheckRecordInput extends PayeeCheckInput {
  /** Idempotency key for this check. */
  checkId: string;
  /** Opaque beneficiary reference the payout will pay. */
  beneficiaryRef?: string;
  /** Caller-supplied check time (ms since epoch). */
  checkedAtMs: number;
}

/** One hash-chained ledger entry. */
export interface PayeeCheckLedgerEntry {
  seq: number;
  checkId: string;
  beneficiaryRef: string | null;
  checkedAtMs: number;
  outcome: PayeeCheckOutcome;
  score: number | null;
  normalizedProvidedName: string;
  /** SHA-256 of the previous entry; genesis is 64 zeros. */
  prevHash: string;
  /** SHA-256 over this entry's fields and `prevHash`. */
  hash: string;
}

/** Return of `recordCheck`: the entry and whether it replayed. */
export interface PayeeCheckReceipt {
  entry: PayeeCheckLedgerEntry;
  duplicate: boolean;
}

/** Per-outcome counts over a batch or a ledger. */
export type PayeeOutcomeCounts = Record<PayeeCheckOutcome, number>;

/** Result of {@link checkPayeeBatch}. */
export interface PayeeBatchCheckResult {
  results: readonly PayeeCheckResult[];
  counts: PayeeOutcomeCounts;
  /** True when every check is a plain `match`. */
  allMatch: boolean;
}

/** Thrown when a `checkId` is reused for a different check. */
export class PayeeCheckConflictError extends Error {
  readonly code = "PAYEE_CHECK_CONFLICT";
  constructor(checkId: string) {
    super(
      `payee check id "${checkId}" was already recorded for a different check`
    );
    this.name = "PayeeCheckConflictError";
  }
}

const LEGAL_SUFFIXES: ReadonlySet<string> = new Set([
  "ltd", "limited", "inc", "incorporated", "llc", "llp", "lp",
  "plc", "gmbh", "ag", "sa", "sas", "sarl", "bv", "nv", "oy",
  "ab", "as", "kk", "gk", "pty", "pte", "sdn", "bhd", "co",
  "company", "corp", "corporation", "group", "holdings", "and",
]);

/**
 * Small English diminutive table: canonical given name to its
 * common short forms. Deliberately short and documented as
 * such; it is a scoring aid, not an identity claim.
 */
const DIMINUTIVES: Readonly<Record<string, readonly string[]>> = {
  robert: ["bob", "rob", "bert", "bobby", "robbie"],
  william: ["bill", "will", "billy", "willie", "liam"],
  richard: ["rick", "dick", "rich", "ricky"],
  james: ["jim", "jamie", "jimmy"],
  john: ["jack", "johnny", "jon"],
  michael: ["mike", "mick", "mickey"],
  david: ["dave", "davey"],
  thomas: ["tom", "tommy"],
  charles: ["chuck", "charlie", "chas"],
  joseph: ["joe", "joey"],
  daniel: ["dan", "danny"],
  matthew: ["matt"],
  nicholas: ["nick", "nicky"],
  andrew: ["andy", "drew"],
  edward: ["ed", "eddie", "ted", "ned"],
  henry: ["harry", "hank"],
  margaret: ["peggy", "meg", "maggie", "marge"],
  elizabeth: ["liz", "beth", "betty", "eliza", "lizzie"],
  katherine: ["kate", "katie", "kathy", "kat", "catherine"],
  jennifer: ["jen", "jenny"],
  patricia: ["pat", "patty", "tricia"],
  susan: ["sue", "suzy"],
  jessica: ["jess", "jessie"],
  rebecca: ["becky", "becca"],
  victoria: ["vicky", "tori"],
  alexander: ["alex", "al"],
  benjamin: ["ben", "benny"],
  samuel: ["sam", "sammy"],
  christopher: ["chris", "topher"],
  anthony: ["tony", "ant"],
  frederick: ["fred", "freddie"],
  albert: ["al", "bert"],
  eleanor: ["ellie", "nora"],
  penelope: ["penny"],
};

const NICKNAME_TO_CANONICAL: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [canonical, shorts] of Object.entries(DIMINUTIVES)) {
    for (const short of shorts) {
      if (!map.has(short)) map.set(short, canonical);
    }
  }
  return map;
})();

function assertPlainObject(
  value: unknown,
  label: string
): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object`);
  }
}

function rejectUnknownFields(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${label} has unknown field "${key}"`);
    }
  }
}

function assertName(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  if (value.length > MAX_PAYEE_NAME_LENGTH) {
    throw new TypeError(
      `${label} must be at most ${MAX_PAYEE_NAME_LENGTH} characters`
    );
  }
}

function assertThreshold(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    value > 1
  ) {
    throw new TypeError(`${label} must be a number in (0, 1]`);
  }
  return value;
}

function resolveThresholds(config: PayeeCheckConfig): {
  matchThreshold: number;
  closeMatchThreshold: number;
} {
  assertPlainObject(config, "config");
  rejectUnknownFields(
    config,
    ["matchThreshold", "closeMatchThreshold"],
    "config"
  );
  const matchThreshold = assertThreshold(
    config.matchThreshold ?? 0.95,
    "matchThreshold"
  );
  const closeMatchThreshold = assertThreshold(
    config.closeMatchThreshold ?? 0.7,
    "closeMatchThreshold"
  );
  if (closeMatchThreshold >= matchThreshold) {
    throw new RangeError(
      "closeMatchThreshold must be below matchThreshold"
    );
  }
  return { matchThreshold, closeMatchThreshold };
}

/**
 * Normalize a payee name for comparison: fold diacritics,
 * lowercase, drop punctuation, strip a leading "the", strip
 * trailing legal-form suffixes (repeatedly, so "Acme Holdings
 * Ltd" and "Acme" agree), and drop middle initials when the
 * name has three or more tokens ("John A Smith" compares as
 * "john smith"). Exported so callers can show exactly what
 * was compared.
 */
export function normalizePayeeName(name: string): string {
  assertName(name, "name");
  const folded = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  let tokens = folded.length === 0 ? [] : folded.split(" ");
  if (tokens[0] === "the") tokens = tokens.slice(1);
  while (
    tokens.length > 1 &&
    LEGAL_SUFFIXES.has(tokens[tokens.length - 1] as string)
  ) {
    tokens = tokens.slice(0, -1);
  }
  if (tokens.length >= 3) {
    tokens = tokens.filter(
      (token, index) =>
        token.length > 1 || index === 0 || index === tokens.length - 1
    );
  }
  return tokens.join(" ");
}

/** Damerau-Levenshtein distance (adjacent transposition = 1). */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dist: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        (dist[i - 1] as number[])[j] as number + 1,
        (dist[i] as number[])[j - 1] as number + 1,
        (dist[i - 1] as number[])[j - 1] as number + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        best = Math.min(
          best,
          ((dist[i - 2] as number[])[j - 2] as number) + 1
        );
      }
      (dist[i] as number[])[j] = best;
    }
  }
  return (dist[a.length] as number[])[b.length] as number;
}

function tokenScore(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 1 && b.startsWith(a)) return 0.85;
  if (b.length === 1 && a.startsWith(b)) return 0.85;
  const canonicalA = NICKNAME_TO_CANONICAL.get(a) ?? a;
  const canonicalB = NICKNAME_TO_CANONICAL.get(b) ?? b;
  if (canonicalA === canonicalB) return 0.88;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 3 && longer.startsWith(shorter)) return 0.8;
  const ratio = 1 - editDistance(a, b) / Math.max(a.length, b.length);
  return ratio >= 0.7 ? ratio : 0;
}

function directionalScore(
  from: readonly string[],
  to: readonly string[]
): number {
  let total = 0;
  for (const token of from) {
    let best = 0;
    for (const candidate of to) {
      best = Math.max(best, tokenScore(token, candidate));
    }
    total += best;
  }
  return total / from.length;
}

/**
 * Score agreement between two payee names in [0, 1]: both
 * names are normalized, then token scores are averaged in
 * both directions (a precision/recall pair) and combined as
 * their harmonic mean, so a missing or extra token costs
 * score on one side. Identical normalized names score 1;
 * unrelated names score near 0.
 */
export function payeeNameMatchScore(
  providedName: string,
  accountName: string
): number {
  const provided = normalizePayeeName(providedName);
  const account = normalizePayeeName(accountName);
  if (provided.length === 0 || account.length === 0) return 0;
  if (provided === account) return 1;
  const providedTokens = provided.split(" ");
  const accountTokens = account.split(" ");
  const precision = directionalScore(providedTokens, accountTokens);
  const recall = directionalScore(accountTokens, providedTokens);
  if (precision === 0 || recall === 0) return 0;
  return (2 * precision * recall) / (precision + recall);
}

const ACCOUNT_STATE_OUTCOMES: Readonly<
  Record<Exclude<PayeeAccountStatus, "open">, PayeeCheckOutcome>
> = {
  not_found: "account_not_found",
  closed: "account_closed",
  switched: "account_switched",
};

/**
 * Run one Confirmation of Payee check. Account-state answers
 * and account-type mismatch short-circuit before any name
 * scoring, mirroring CoP: the name on a closed account, or
 * behind the wrong account type, is never compared or
 * revealed.
 */
export function checkConfirmationOfPayee(
  input: PayeeCheckInput,
  config: PayeeCheckConfig = {}
): PayeeCheckResult {
  assertPlainObject(input, "input");
  rejectUnknownFields(
    input,
    [
      "providedName",
      "accountName",
      "expectedAccountType",
      "accountType",
      "accountStatus",
    ],
    "input"
  );
  assertName(input.providedName, "providedName");
  assertName(input.accountName, "accountName");
  for (const [label, value] of [
    ["expectedAccountType", input.expectedAccountType],
    ["accountType", input.accountType],
  ] as const) {
    if (
      value !== undefined &&
      value !== "personal" &&
      value !== "business"
    ) {
      throw new TypeError(`${label} must be "personal" or "business"`);
    }
  }
  const accountStatus = input.accountStatus ?? "open";
  if (
    accountStatus !== "open" &&
    accountStatus !== "not_found" &&
    accountStatus !== "closed" &&
    accountStatus !== "switched"
  ) {
    throw new TypeError(
      'accountStatus must be "open", "not_found", "closed", or "switched"'
    );
  }
  const { matchThreshold, closeMatchThreshold } =
    resolveThresholds(config);
  const normalizedProvidedName = normalizePayeeName(input.providedName);

  if (accountStatus !== "open") {
    return Object.freeze({
      outcome: ACCOUNT_STATE_OUTCOMES[accountStatus],
      score: null,
      normalizedProvidedName,
      displayAccountName: null,
      recommendedAction: "do_not_proceed",
      reasons: Object.freeze([`account_${accountStatus}`]),
    });
  }
  if (
    input.expectedAccountType !== undefined &&
    input.accountType !== undefined &&
    input.expectedAccountType !== input.accountType
  ) {
    return Object.freeze({
      outcome: "no_match",
      score: null,
      normalizedProvidedName,
      displayAccountName: null,
      recommendedAction: "do_not_proceed",
      reasons: Object.freeze(["account_type_mismatch"]),
    });
  }

  const score = payeeNameMatchScore(input.providedName, input.accountName);
  if (score >= matchThreshold) {
    return Object.freeze({
      outcome: "match",
      score,
      normalizedProvidedName,
      displayAccountName: null,
      recommendedAction: "proceed",
      reasons: Object.freeze(["name_match"]),
    });
  }
  if (score >= closeMatchThreshold) {
    return Object.freeze({
      outcome: "close_match",
      score,
      normalizedProvidedName,
      displayAccountName: input.accountName,
      recommendedAction: "warn_and_confirm",
      reasons: Object.freeze(["name_close"]),
    });
  }
  return Object.freeze({
    outcome: "no_match",
    score,
    normalizedProvidedName,
    displayAccountName: null,
    recommendedAction: "do_not_proceed",
    reasons: Object.freeze(["name_no_match"]),
  });
}

function assertMinorUnits(value: unknown, label: string): asserts value is number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new TypeError(`${label} must be a non-negative safe integer`);
  }
}

function validateOverride(override: PayeeOverride): void {
  assertPlainObject(override, "override");
  rejectUnknownFields(override, ["by", "reason", "secondApprover"], "override");
  if (typeof override.by !== "string" || override.by.trim().length === 0) {
    throw new TypeError("override.by must be a non-empty string");
  }
  if (
    typeof override.reason !== "string" ||
    override.reason.trim().length === 0
  ) {
    throw new TypeError("override.reason must be a non-empty string");
  }
  if (
    override.secondApprover !== undefined &&
    (typeof override.secondApprover !== "string" ||
      override.secondApprover.trim().length === 0)
  ) {
    throw new TypeError(
      "override.secondApprover must be a non-empty string"
    );
  }
}

/**
 * Turn a check result into an amount-tiered release decision.
 * The tiers are the standard CoP operating policy: warn on a
 * close match, escalate it at high value, and never let a
 * single person override a no-match or any amount above the
 * override cap.
 */
export function decidePayeePayout(
  check: PayeeCheckResult,
  options: PayeePayoutDecisionOptions
): PayeePayoutDecision {
  assertPlainObject(check, "check");
  assertPlainObject(options, "options");
  rejectUnknownFields(
    options,
    ["amountMinor", "highValueThresholdMinor", "overrideCapMinor", "override"],
    "options"
  );
  assertMinorUnits(options.amountMinor, "amountMinor");
  const highValueThresholdMinor = options.highValueThresholdMinor ?? 100_000;
  const overrideCapMinor = options.overrideCapMinor ?? 1_000_000;
  assertMinorUnits(highValueThresholdMinor, "highValueThresholdMinor");
  assertMinorUnits(overrideCapMinor, "overrideCapMinor");
  if (options.override !== undefined) validateOverride(options.override);

  const decide = (
    decision: PayeePayoutDecisionKind,
    reasons: string[]
  ): PayeePayoutDecision =>
    Object.freeze({
      decision,
      outcome: check.outcome,
      amountMinor: options.amountMinor,
      reasons: Object.freeze(reasons),
    });

  switch (check.outcome) {
    case "match":
      return decide("allow", ["name_match"]);
    case "close_match": {
      if (options.amountMinor < highValueThresholdMinor) {
        return decide("allow_with_warning", [
          "name_close",
          "below_high_value_threshold",
        ]);
      }
      if (options.override !== undefined) {
        return decide("allow_with_override", [
          "name_close",
          "high_value_override_recorded",
        ]);
      }
      return decide("require_override", [
        "name_close",
        "high_value_requires_override",
      ]);
    }
    case "no_match": {
      if (options.amountMinor > overrideCapMinor) {
        return decide("block", ["name_no_match", "above_override_cap"]);
      }
      const override = options.override;
      if (override === undefined) {
        return decide("block", ["name_no_match", "override_required"]);
      }
      if (override.secondApprover === undefined) {
        return decide("block", [
          "name_no_match",
          "second_approver_required",
        ]);
      }
      if (override.secondApprover === override.by) {
        return decide("block", [
          "name_no_match",
          "second_approver_must_differ",
        ]);
      }
      return decide("allow_with_override", [
        "name_no_match",
        "two_person_override_recorded",
      ]);
    }
    default:
      return decide("block", [`${check.outcome}`, "override_not_permitted"]);
  }
}

function emptyCounts(): PayeeOutcomeCounts {
  return {
    match: 0,
    close_match: 0,
    no_match: 0,
    account_not_found: 0,
    account_closed: 0,
    account_switched: 0,
  };
}

/**
 * Screen a whole payout batch before release: run every
 * check under one config and count outcomes, so a batch with
 * any non-match is held for review instead of discovering
 * name problems item by item at the bank.
 */
export function checkPayeeBatch(
  inputs: readonly PayeeCheckInput[],
  config: PayeeCheckConfig = {}
): PayeeBatchCheckResult {
  if (!Array.isArray(inputs)) {
    throw new TypeError("inputs must be an array");
  }
  resolveThresholds(config);
  const results = inputs.map((input) =>
    checkConfirmationOfPayee(input, config)
  );
  const counts = emptyCounts();
  for (const result of results) counts[result.outcome] += 1;
  return Object.freeze({
    results: Object.freeze(results),
    counts,
    allMatch: results.every((result) => result.outcome === "match"),
  });
}

const GENESIS_HASH = "0".repeat(64);

function entryHash(
  entry: Omit<PayeeCheckLedgerEntry, "hash">
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        entry.seq,
        entry.checkId,
        entry.beneficiaryRef,
        entry.checkedAtMs,
        entry.outcome,
        entry.score,
        entry.normalizedProvidedName,
        entry.prevHash,
      ])
    )
    .digest("hex");
}

/**
 * Verify a ledger audit log: sequence numbers are contiguous
 * from 1, each `prevHash` links to the previous entry's
 * `hash`, and every hash recomputes. Returns false on any
 * tampering, reordering, or truncation of the middle.
 */
export function verifyPayeeCheckAuditLog(
  entries: readonly PayeeCheckLedgerEntry[]
): boolean {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as PayeeCheckLedgerEntry;
    if (entry.seq !== i + 1 || entry.prevHash !== prevHash) return false;
    if (entryHash(entry) !== entry.hash) return false;
    prevHash = entry.hash;
  }
  return true;
}

/** Idempotent, hash-chained record of payee checks. */
export class PayeeCheckLedger {
  readonly #config: PayeeCheckConfig;
  readonly #entries: PayeeCheckLedgerEntry[] = [];
  readonly #byId = new Map<
    string,
    { fingerprint: string; entry: PayeeCheckLedgerEntry }
  >();

  constructor(config: PayeeCheckConfig = {}) {
    resolveThresholds(config);
    this.#config = config;
  }

  /**
   * Record one check. Replaying the identical check under
   * the same `checkId` returns the original entry flagged
   * `duplicate` and appends nothing; reusing the id for a
   * different check throws `PayeeCheckConflictError`.
   */
  recordCheck(input: PayeeCheckRecordInput): PayeeCheckReceipt {
    assertPlainObject(input, "input");
    rejectUnknownFields(
      input,
      [
        "checkId",
        "beneficiaryRef",
        "checkedAtMs",
        "providedName",
        "accountName",
        "expectedAccountType",
        "accountType",
        "accountStatus",
      ],
      "input"
    );
    if (
      typeof input.checkId !== "string" ||
      input.checkId.trim().length === 0 ||
      input.checkId.length > MAX_PAYEE_CHECK_ID_LENGTH
    ) {
      throw new TypeError(
        `checkId must be a non-empty string of at most ${MAX_PAYEE_CHECK_ID_LENGTH} characters`
      );
    }
    if (
      input.beneficiaryRef !== undefined &&
      (typeof input.beneficiaryRef !== "string" ||
        input.beneficiaryRef.trim().length === 0 ||
        input.beneficiaryRef.length > MAX_PAYEE_CHECK_ID_LENGTH)
    ) {
      throw new TypeError(
        `beneficiaryRef must be a non-empty string of at most ${MAX_PAYEE_CHECK_ID_LENGTH} characters`
      );
    }
    if (
      typeof input.checkedAtMs !== "number" ||
      !Number.isSafeInteger(input.checkedAtMs) ||
      input.checkedAtMs < 0
    ) {
      throw new TypeError(
        "checkedAtMs must be a non-negative safe integer (ms)"
      );
    }
    const { checkId, beneficiaryRef, checkedAtMs, ...checkInput } = input;
    const result = checkConfirmationOfPayee(checkInput, this.#config);
    const fingerprint = JSON.stringify([
      beneficiaryRef ?? null,
      checkedAtMs,
      checkInput.providedName,
      checkInput.accountName,
      checkInput.expectedAccountType ?? null,
      checkInput.accountType ?? null,
      checkInput.accountStatus ?? "open",
    ]);
    const existing = this.#byId.get(checkId);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        throw new PayeeCheckConflictError(checkId);
      }
      return Object.freeze({ entry: existing.entry, duplicate: true });
    }
    const prevHash =
      this.#entries.length === 0
        ? GENESIS_HASH
        : (this.#entries[this.#entries.length - 1] as PayeeCheckLedgerEntry)
            .hash;
    const partial: Omit<PayeeCheckLedgerEntry, "hash"> = {
      seq: this.#entries.length + 1,
      checkId,
      beneficiaryRef: beneficiaryRef ?? null,
      checkedAtMs,
      outcome: result.outcome,
      score: result.score,
      normalizedProvidedName: result.normalizedProvidedName,
      prevHash,
    };
    const entry: PayeeCheckLedgerEntry = Object.freeze({
      ...partial,
      hash: entryHash(partial),
    });
    this.#entries.push(entry);
    this.#byId.set(checkId, { fingerprint, entry });
    return Object.freeze({ entry, duplicate: false });
  }

  /** All entries in order, frozen. */
  history(): readonly PayeeCheckLedgerEntry[] {
    return Object.freeze([...this.#entries]);
  }

  /** Per-outcome counts over every recorded check. */
  summary(): PayeeOutcomeCounts {
    const counts = emptyCounts();
    for (const entry of this.#entries) counts[entry.outcome] += 1;
    return counts;
  }
}

/** Open a {@link PayeeCheckLedger} under one scoring config. */
export function openPayeeCheckLedger(
  config: PayeeCheckConfig = {}
): PayeeCheckLedger {
  return new PayeeCheckLedger(config);
}
