/**
 * Webhook verification hostile-input fuzz (backlog #1552):
 * `verifySettlementWebhook` / `verifySettlementWebhookStrict`
 * (`src/webhooks.ts`) are the receiver-side trust boundary — their JSDoc
 * promises hostile input can never turn verification into an unhandled
 * exception (secret-shape guard, #1323) — but until now that promise
 * was only pinned by hand-written hostile samples
 * (`test/verifyWebhookNonSerializableBody.test.ts`,
 * `test/webhookVerifyDedupe.test.ts`,
 * `test/verifySettlementWebhookStrictReplay.test.ts`); `grep -rn
 * "Math.random" test/verifySettlementWebhook*.test.ts test/webhook*.test.ts`
 * finds only the pinned jitter helper, no fuzz. This file subjects both
 * verifiers to deterministic seeded random triples (fixed seed
 * 20261204, mulberry32 — the same generator as the sibling fuzz
 * corpora): body × signature × secret-arg, plus `at`-offset and
 * `eventId` mutations that exercise the freshness / eventId gates.
 *
 * The contract under fuzz is either/or, with the same assertion
 * calibre as #1549: a triple is either accepted exactly when an
 * independent test-side oracle says it must be (the HMAC over the
 * body bytes matches under some candidate secret AND every
 * configured freshness / eventId gate passes), or rejected with
 * `false`; a malformed secret argument is either rejected with a
 * plain `Error` whose message starts with
 * `cannot verify settlement webhook` (strict downgrade guard:
 * `cannot verify settlement webhook (strict): …`), never a bare
 * `TypeError` / `ReferenceError` / `SyntaxError` / `RangeError`.
 * A `TypeError` escaping, or a `true` where the oracle says
 * `false` (a forgery, an expired / future / keyless payload under
 * strict), fails the run.
 *
 * Two real holes this fuzz found and pinned (both fixed in the same
 * round, `src/webhooks.ts` — see the comments at the fix sites):
 * (1) a body whose `JSON.stringify` yields `undefined`
 * (`undefined`, a `Symbol`, a function, or an object whose `toJSON`
 * returns `undefined`) reached `createHmac().update(undefined)` and
 * threw a bare `TypeError` instead of failing closed as `false`;
 * (2) a non-string signature was fed straight to `RegExp.exec`,
 * so a hostile object with a throwing `toString` escaped as an
 * unhandled exception instead of `false`. Both are now guarded
 * before any HMAC or regex work.
 *
 * Timing guard (backlog #246, same pre-emptive alignment as the
 * sibling fuzz files): the per-call 50ms wall-clock budget is
 * asserted on the corpus MEDIAN, plus a separate catastrophic
 * worst-case bound of 20x the budget, so a handful of scheduler
 * pauses cannot fail the run but one pathological input cannot hide
 * behind the median either.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
  Escrow,
  buildSettlementReport,
  buildSettlementWebhook,
  calculateDeposit,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
} from "../src/index.js";
import type {
  SettlementWebhookPayload,
  VerifyWebhookOptions,
} from "../src/index.js";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 20261204;
const MAX_MS = 50;
/** Catastrophic single-case bound: 20x the median budget (see header). */
const CATASTROPHIC_MS = MAX_MS * 20;
const CORPUS_A_CASES = 1200;
const CORPUS_B_CASES = 600;

const SECRET = "whsec_test_webhook_verify_fuzz_20261203";
const WRONG_SECRET = "whsec_test_webhook_verify_fuzz_wrong_20261203";
const NOW = Date.parse("2026-12-03T10:00:00.000Z");
const NOW_ISO = "2026-12-03T10:00:00.000Z";
const EVENT_ID = "evt-webhook-verify-fuzz";

/** `at` offsets (ms from NOW) the mutator draws from, incl. both strict boundaries. */
const AT_OFFSETS = [
  0, -60_000, -299_999, -300_000, -300_001, -600_000, -3_600_000,
  30_000, 59_999, 60_000, 60_001, 120_000,
];

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function goldenReport() {
  const e = new Escrow("esc-webhook-verify-fuzz");
  e.dispatch("FUND");
  e.dispatch("SUBMIT_MILESTONE");
  e.dispatch("VERIFY_PASS");
  e.dispatch("RELEASE");
  return buildSettlementReport({
    escrowId: e.id,
    history: e.history,
    finalState: e.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
  });
}

/** The golden webhook: fixed `at` and `eventId`, signed with SECRET. */
function goldenWebhook(): { payload: SettlementWebhookPayload; signature: string } {
  return buildSettlementWebhook(goldenReport(), {
    secret: SECRET,
    now: new Date(NOW),
    eventId: EVENT_ID,
  });
}

const GOLDEN = goldenWebhook();
const GOLDEN_STRING = JSON.stringify(GOLDEN.payload);

/** Test-side signer over raw bytes (string bodies) or canonical JSON (object bodies). */
function signBytes(bodyString: string, secret: string | Buffer): string {
  return (
    "sha256=" +
    createHmac("sha256", secret).update(bodyString, "utf8").digest("hex")
  );
}

/**
 * The bytes `verifySettlementWebhook` HMACs for a body, or
 * `undefined` when the body can never have produced a signature:
 * `JSON.stringify` returns `undefined` for `undefined` / function /
 * symbol bodies and for objects whose `toJSON` returns `undefined`,
 * and throws for BigInt / circular / throwing-`toJSON` bodies.
 */
function bodyBytes(body: unknown): string | undefined {
  if (typeof body === "string") return body;
  try {
    const serialized = JSON.stringify(body);
    return typeof serialized === "string" ? serialized : undefined;
  } catch {
    return undefined;
  }
}

/** Deep-clone a JSON value so mutations don't fight Object.freeze. */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type Rand = () => number;

function makePicker(rand: Rand) {
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(arr: readonly T[]): T => arr[int(arr.length)]!;
  return { int, pick };
}

/** Random printable/unicode soup, the raw-wire garbage body shape. */
function garbageString(rand: Rand): string {
  const { int, pick } = makePicker(rand);
  const alphabet =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789{}[]\":,._-+=/\\ \t\n\x00\x01\x7f\x80\xff\u00e9\u4e2d\ud83d\ude00";
  const len = int(300);
  let out = "";
  for (let i = 0; i < len; i++) out += alphabet[int(alphabet.length)]!;
  return pick(["", out, `{"event":${JSON.stringify(out)}}`, out + "sha256="]);
}

function randomHex(rand: Rand, len: number): string {
  const { int } = makePicker(rand);
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < len; i++) out += hex[int(16)]!;
  return out;
}

/** One body mutation of the golden payload object. */
function mutatePayloadObject(
  payload: SettlementWebhookPayload,
  rand: Rand,
): SettlementWebhookPayload {
  const { int, pick } = makePicker(rand);
  const p = clone(payload) as unknown as Record<string, unknown>;
  const op = int(14);
  switch (op) {
    case 0:
      break; // unmutated golden
    case 1:
      p.deposit = (p.deposit as number) + pick([1, -1, 100]);
      break;
    case 2:
      p.at = new Date(NOW + pick(AT_OFFSETS)).toISOString();
      break;
    case 3:
      delete p.eventId;
      break;
    case 4:
      p.eventId = "";
      break;
    case 5:
      p.eventId = 42;
      break;
    case 6:
      p.bogus = pick(["x", 1, null]);
      break;
    case 7:
      p.outcome = pick(["refunded", "expired", "partially-released"]);
      break;
    case 8:
      p.escrowId = "esc-webhook-verify-fuzz-other";
      break;
    case 9: {
      const parties = p.parties as Array<Record<string, unknown>>;
      parties[0]!.net = (parties[0]!.net as number) + 1;
      break;
    }
    case 10:
      p.at = "not-a-date";
      break;
    case 11:
      p.at = NOW;
      break;
    case 12:
      p.currency = "usd";
      break;
    default:
      p.releasePath = "DISPUTE → ARBITRATE_RELEASE";
      break;
  }
  return p as unknown as SettlementWebhookPayload;
}

/** One body mutation of the golden JSON string. */
function mutatePayloadString(bodyString: string, rand: Rand): string {
  const { int, pick } = makePicker(rand);
  const op = int(11);
  switch (op) {
    case 0:
      return bodyString; // unmutated golden
    case 1:
      return bodyString.slice(0, Math.max(0, bodyString.length - int(20) - 1));
    case 2: {
      const i = int(bodyString.length);
      const ch = bodyString[i]!;
      return (
        bodyString.slice(0, i) +
        (ch === "a" ? "b" : "a") +
        bodyString.slice(i + 1)
      );
    }
    case 3:
      return bodyString + pick(["garbage", " ", "\n", "}"]);
    case 4:
      return "{}";
    case 5:
      return "null";
    case 6:
      return "[1,2]";
    case 7:
      return "not json";
    case 8:
      return "";
    case 9:
      return ` ${bodyString} `;
    default:
      return bodyString.replace(
        `"eventId":"${EVENT_ID}"`,
        `"eventId":"${EVENT_ID}-other"`,
      );
  }
}

/** Non-string garbage bodies: everything `string | SettlementWebhookPayload` is not. */
function nonStringBody(rand: Rand): unknown {
  const { pick } = makePicker(rand);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  return pick([
    null,
    42,
    true,
    [],
    [1, 2],
    { a: 1n },
    circular,
    {
      toJSON() {
        throw new Error("hostile toJSON");
      },
    },
    {
      toJSON() {
        return undefined;
      },
    },
    undefined,
    Symbol("hostile"),
    () => 1,
    new String("{}"),
    { at: new Date(NOW) },
    { eventId: EVENT_ID },
  ]);
}

/** One random body, drawn from the four shapes the item names. */
function randomBody(rand: Rand): unknown {
  const { int } = makePicker(rand);
  const kind = int(20);
  if (kind < 5) return mutatePayloadObject(GOLDEN.payload, rand);
  if (kind < 10) return mutatePayloadString(GOLDEN_STRING, rand);
  if (kind < 14) return garbageString(rand);
  if (kind < 17) return nonStringBody(rand);
  // Object body with a weird `at` (number / null / unparseable / missing).
  const p = clone(GOLDEN.payload) as unknown as Record<string, unknown>;
  const { pick } = makePicker(rand);
  const at = pick([NOW, null, "not-a-date", undefined, "2026-12-03"]);
  if (at === undefined) delete p.at;
  else p.at = at;
  return p as unknown as SettlementWebhookPayload;
}

/** One random signature, drawn from the shapes the item names. */
function randomSignature(rand: Rand, body: unknown): unknown {
  const { int, pick } = makePicker(rand);
  const kind = int(20);
  const bytes = bodyBytes(body);
  if (kind < 5) return GOLDEN.signature;
  if (kind < 12) return bytes === undefined ? `sha256=${randomHex(rand, 64)}` : signBytes(bytes, SECRET);
  if (kind < 15) return bytes === undefined ? `sha256=${randomHex(rand, 64)}` : signBytes(bytes, WRONG_SECRET);
  if (kind < 17) return `sha256=${randomHex(rand, 64)}`;
  if (kind < 19) {
    return pick([
      `sha256=${randomHex(rand, 63)}`,
      `sha256=${randomHex(rand, 32)}`,
      `sha256=${randomHex(rand, 64).toUpperCase()}`,
      `sha256=${"g".repeat(64)}`,
      randomHex(rand, 64),
      `sha256=${randomHex(rand, 64)}extra`,
      "sha256=",
      "",
      `SHA256=${randomHex(rand, 64)}`,
    ]);
  }
  // Non-string signatures: the throwing-`toString` case is the second
  // hole this fuzz pins (fixed in the same round).
  const values: unknown[] = [
    42,
    null,
    undefined,
    true,
    {},
    ["sha256="],
    123n,
    {
      toString() {
        throw new Error("hostile toString");
      },
    },
  ];
  return pick(values);
}

interface SecretArgMeta {
  /** The third argument to pass to the verifier. */
  arg: unknown;
  /** True when the library must throw a `cannot verify …` config error. */
  malformed: boolean;
  /** Candidate secrets when not malformed. */
  secrets: (string | Buffer)[];
  /** Effective gates when not malformed (undefined = unset). */
  maxAgeMs: number | undefined;
  maxFutureSkewMs: number | undefined;
  requireEventId: boolean;
  now: number;
}

/** Malformed third arguments: every one must throw `cannot verify settlement webhook …`. */
function malformedSecretArg(rand: Rand): unknown {
  const { pick } = makePicker(rand);
  return pick([
    { secrets: [] },
    { secrets: [""] },
    { secrets: [123] },
    { secrets: [SECRET, ""] },
    { secrets: "whsec-not-an-array" },
    {},
    { secrets: [SECRET], maxAgeMs: -1 },
    { secrets: [SECRET], maxAgeMs: Number.NaN },
    { secrets: [SECRET], maxAgeMs: "300000" },
    { secrets: [SECRET], maxFutureSkewMs: Number.POSITIVE_INFINITY },
    { secrets: [SECRET], requireEventId: "yes" },
    { secrets: [SECRET], now: "2026-12-03T10:00:00.000Z" },
    { secrets: [SECRET], now: Number.NaN },
    { secrets: [SECRET], bogusOpt: 1 },
    { secrets: [SECRET], maxAge: 300_000 },
    null,
    42,
    { secrets: [SECRET], maxAgeMs: 0, maxFutureSkewMs: -5 },
  ]);
}

/** One random secret argument for `verifySettlementWebhook`. */
function randomVerifySecretArg(rand: Rand): SecretArgMeta {
  const { int, pick } = makePicker(rand);
  const kind = int(20);
  if (kind < 3) return { arg: SECRET, malformed: false, secrets: [SECRET], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  if (kind < 5) return { arg: Buffer.from(SECRET, "utf8"), malformed: false, secrets: [Buffer.from(SECRET, "utf8")], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  if (kind < 8) return { arg: { secrets: [SECRET] }, malformed: false, secrets: [SECRET], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  if (kind < 11) return { arg: { secrets: [WRONG_SECRET, SECRET] }, malformed: false, secrets: [WRONG_SECRET, SECRET], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  if (kind < 13) return { arg: { secrets: [WRONG_SECRET] }, malformed: false, secrets: [WRONG_SECRET], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  if (kind < 16) {
    const arg: VerifyWebhookOptions = { secrets: [SECRET], maxAgeMs: 300_000, maxFutureSkewMs: 60_000, requireEventId: true, now: NOW };
    return { arg, malformed: false, secrets: [SECRET], maxAgeMs: 300_000, maxFutureSkewMs: 60_000, requireEventId: true, now: NOW };
  }
  if (kind < 18) {
    const arg: VerifyWebhookOptions = { secrets: [SECRET], maxAgeMs: 60_000, now: NOW };
    return { arg, malformed: false, secrets: [SECRET], maxAgeMs: 60_000, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  }
  if (kind < 19) {
    const arg: VerifyWebhookOptions = { secrets: [SECRET], requireEventId: true, now: NOW };
    return { arg, malformed: false, secrets: [SECRET], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: true, now: NOW };
  }
  const arg = malformedSecretArg(rand);
  return { arg, malformed: true, secrets: [], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
}

/**
 * One random secret argument for `verifySettlementWebhookStrict`.
 * Always the options form with an injected `now`: the single-secret
 * form runs against the wall clock, which would make the oracle
 * non-deterministic for a payload built at fixed NOW.
 */
function randomStrictSecretArg(rand: Rand): SecretArgMeta & { downgrade: boolean } {
  const { int, pick } = makePicker(rand);
  const kind = int(20);
  const base = { now: NOW };
  if (kind < 5) return { arg: { secrets: [SECRET], ...base }, malformed: false, downgrade: false, secrets: [SECRET], maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS, maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, requireEventId: true, now: NOW };
  if (kind < 8) return { arg: { secrets: [WRONG_SECRET, SECRET], ...base }, malformed: false, downgrade: false, secrets: [WRONG_SECRET, SECRET], maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS, maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, requireEventId: true, now: NOW };
  if (kind < 10) return { arg: { secrets: [WRONG_SECRET], ...base }, malformed: false, downgrade: false, secrets: [WRONG_SECRET], maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS, maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, requireEventId: true, now: NOW };
  if (kind < 12) return { arg: { secrets: [SECRET], maxAgeMs: 3_600_000, ...base }, malformed: false, downgrade: false, secrets: [SECRET], maxAgeMs: 3_600_000, maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, requireEventId: true, now: NOW };
  if (kind < 14) return { arg: { secrets: [SECRET], maxFutureSkewMs: 0, ...base }, malformed: false, downgrade: false, secrets: [SECRET], maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS, maxFutureSkewMs: 0, requireEventId: true, now: NOW };
  if (kind < 16) return { arg: { secrets: [SECRET], requireEventId: false, ...base }, malformed: false, downgrade: false, secrets: [SECRET], maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS, maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, requireEventId: false, now: NOW };
  if (kind < 18) {
    // Downgrade guard: explicitly disabling a freshness window while
    // also switching the eventId gate off must throw (strict prefix).
    const arg = pick([
      { secrets: [SECRET], maxAgeMs: undefined, requireEventId: false, now: NOW },
      { secrets: [SECRET], maxFutureSkewMs: undefined, requireEventId: false, now: NOW },
    ]);
    return { arg, malformed: true, downgrade: true, secrets: [], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
  }
  const arg = malformedSecretArg(rand);
  return { arg, malformed: true, downgrade: false, secrets: [], maxAgeMs: undefined, maxFutureSkewMs: undefined, requireEventId: false, now: NOW };
}

/**
 * Independent oracle: the boolean the library must return for a
 * well-formed secret argument. The HMAC is recomputed here from the
 * body bytes (not by calling the library), then the configured gates
 * are applied with the documented inclusive boundaries.
 */
function expectedVerify(
  body: unknown,
  signature: unknown,
  meta: SecretArgMeta,
): boolean {
  const bytes = bodyBytes(body);
  if (bytes === undefined) return false;
  if (typeof signature !== "string") return false;
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature);
  if (!match) return false;
  const hex = match[1]!;
  let signatureMatches = false;
  for (const secret of meta.secrets) {
    const computed = createHmac("sha256", secret)
      .update(bytes, "utf8")
      .digest("hex");
    if (computed === hex) {
      signatureMatches = true;
      break;
    }
  }
  if (!signatureMatches) return false;
  // Gates run only after the signature matched, exactly like the library.
  let parsed: unknown = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
  }
  const record =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  if (meta.requireEventId) {
    const eventId = record?.eventId;
    if (typeof eventId !== "string" || eventId.length === 0) return false;
  }
  if (meta.maxAgeMs !== undefined || meta.maxFutureSkewMs !== undefined) {
    const at = record?.at;
    const atMs = typeof at === "string" ? Date.parse(at) : Number.NaN;
    if (Number.isNaN(atMs)) return false;
    if (meta.maxAgeMs !== undefined && meta.now - atMs > meta.maxAgeMs) return false;
    if (meta.maxFutureSkewMs !== undefined && atMs - meta.now > meta.maxFutureSkewMs) return false;
  }
  return true;
}

interface FuzzCase {
  body: unknown;
  signature: unknown;
  secretArg: unknown;
  /** "throw" when the secret argument is malformed, else the oracle boolean. */
  expected: boolean | "throw";
  /** True when the signature was computed over the current body bytes with a candidate secret. */
  resigned: boolean;
  strict: boolean;
}

function makeCase(rand: Rand, strict: boolean): FuzzCase {
  const body = randomBody(rand);
  const signature = randomSignature(rand, body);
  const meta = strict ? randomStrictSecretArg(rand) : randomVerifySecretArg(rand);
  const bytes = bodyBytes(body);
  const resigned =
    typeof signature === "string" &&
    bytes !== undefined &&
    meta.secrets.some((secret) => signBytes(bytes, secret) === signature);
  return {
    body,
    signature,
    secretArg: meta.arg,
    expected: meta.malformed ? "throw" : expectedVerify(body, signature, meta),
    resigned,
    strict,
  };
}

function buildCorpora(): { a: FuzzCase[]; b: FuzzCase[] } {
  const rand = mulberry32(SEED);
  const a: FuzzCase[] = [];
  for (let i = 0; i < CORPUS_A_CASES; i++) a.push(makeCase(rand, false));
  const b: FuzzCase[] = [];
  for (let i = 0; i < CORPUS_B_CASES; i++) b.push(makeCase(rand, true));
  return { a, b };
}

/** Config errors are plain Errors with the documented prefix — nothing else may escape. */
function assertConfigError(err: unknown): void {
  assert.ok(err instanceof Error, `expected an Error, got ${String(err)}`);
  assert.equal(
    (err as Error).constructor,
    Error,
    `expected a plain Error, got ${(err as Error).constructor.name}`,
  );
  assert.ok(
    (err as Error).message.startsWith("cannot verify settlement webhook"),
    `unexpected config error message: ${(err as Error).message}`,
  );
}

/**
 * Call either verifier with a runtime-unknown third argument. The
 * library's overloads only accept `string | Buffer` or
 * `VerifyWebhookOptions`; a single call site through a widened
 * function type keeps the fuzz driver from fighting overload
 * resolution on every triple.
 */
function callVerifier(
  body: unknown,
  signature: unknown,
  secretArg: unknown,
  strict: boolean,
): boolean {
  const fn = (strict
    ? verifySettlementWebhookStrict
    : verifySettlementWebhook) as (
    b: string | SettlementWebhookPayload,
    s: string,
    o: unknown,
  ) => boolean;
  return fn(
    body as string | SettlementWebhookPayload,
    signature as string,
    secretArg,
  );
}

/** A `String(...)` that can never throw: hostile `toString` / circular values stay inert. */
function safeRepr(value: unknown, max = 120): string {
  try {
    const s =
      typeof value === "string" ? value : JSON.stringify(value);
    return (s ?? `<${typeof value}>`).slice(0, max);
  } catch {
    return `<unrepresentable ${typeof value}>`;
  }
}

interface CorpusOutcome {
  accepted: number;
  rejected: number;
  threw: number;
  medianMs: number;
  worstMs: number;
  /** Triples where the signature genuinely matched but the gates refused. */
  gateRefusals: number;
}

function runCorpus(
  label: string,
  corpus: readonly FuzzCase[],
): CorpusOutcome {
  let accepted = 0;
  let rejected = 0;
  let threw = 0;
  let gateRefusals = 0;
  const dts: number[] = [];
  for (const c of corpus) {
    const t0 = performance.now();
    try {
      const actual = callVerifier(c.body, c.signature, c.secretArg, c.strict);
      assert.equal(
        typeof actual,
        "boolean",
        `${label}: verifier returned non-boolean ${typeof actual}`,
      );
      if (c.expected === "throw") {
        assert.fail(
          `${label}: expected a config error but got ${actual} for body=${safeRepr(
            bodyBytes(c.body),
            80,
          )} signature=${safeRepr(c.signature, 40)}`,
        );
      }
      assert.equal(
        actual,
        c.expected,
        `${label}: oracle mismatch (expected ${c.expected}, got ${actual}) ` +
          `body=${safeRepr(bodyBytes(c.body))} ` +
          `signature=${safeRepr(c.signature, 40)}`,
      );
      if (actual) accepted++;
      else {
        rejected++;
        if (c.resigned) gateRefusals++;
      }
    } catch (err) {
      if (c.expected === "throw") {
        threw++;
        assertConfigError(err);
      } else {
        assert.fail(
          `${label}: verifier threw ${err instanceof Error ? err.constructor.name + ": " + err.message : safeRepr(err)} ` +
            `for body=${safeRepr(bodyBytes(c.body))} ` +
            `signature=${safeRepr(c.signature, 40)}`,
        );
      }
    }
    dts.push(performance.now() - t0);
  }
  const sorted = [...dts].sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const worst = sorted[sorted.length - 1]!;
  assert.ok(
    median < MAX_MS,
    `${label} median took ${median.toFixed(1)}ms (budget ${MAX_MS}ms)`,
  );
  assert.ok(
    worst < CATASTROPHIC_MS,
    `${label} worst case took ${worst.toFixed(1)}ms (catastrophic budget ${CATASTROPHIC_MS}ms)`,
  );
  assert.ok(
    accepted > 0 && (rejected > 0 || threw > 0),
    `${label}: accepted=${accepted} rejected=${rejected} threw=${threw}`,
  );
  console.log(
    `fuzz ${label}: ${corpus.length} cases, ${accepted} accepted, ${rejected} rejected, ${threw} config errors, ${gateRefusals} gate refusals, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
  return { accepted, rejected, threw, medianMs: median, worstMs: worst, gateRefusals };
}

test("fuzz: golden controls — genuine verifies, forgeries fail, hostile bodies never throw", () => {
  assert.equal(STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS, 300_000);
  assert.equal(STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, 60_000);
  // Genuine golden triple verifies on both verifiers, string and object bodies.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN.signature, SECRET),
    true,
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN.payload, GOLDEN.signature, SECRET),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN.signature, {
      secrets: [SECRET],
      now: NOW,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(GOLDEN.payload, GOLDEN.signature, {
      secrets: [SECRET],
      now: NOW,
    }),
    true,
  );
  // Single-secret strict form runs against the wall clock: a payload
  // built at real-now verifies.
  const live = buildSettlementWebhook(goldenReport(), {
    secret: SECRET,
    now: new Date(),
    eventId: "evt-webhook-verify-fuzz-live",
  });
  assert.equal(
    verifySettlementWebhookStrict(
      JSON.stringify(live.payload),
      live.signature,
      SECRET,
    ),
    true,
  );
  // Forgeries fail on both verifiers.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, signBytes(GOLDEN_STRING, WRONG_SECRET), SECRET),
    false,
  );
  assert.equal(
    verifySettlementWebhook(
      GOLDEN_STRING,
      `sha256=${"00".repeat(32)}`,
      SECRET,
    ),
    false,
  );
  const tampered = GOLDEN_STRING.replace('"deposit":10630', '"deposit":10631');
  assert.notEqual(tampered, GOLDEN_STRING);
  assert.equal(
    verifySettlementWebhook(tampered, GOLDEN.signature, SECRET),
    false,
  );
  // Bodies whose JSON.stringify yields undefined fail closed as
  // `false` — before the #1552 fix these threw a bare TypeError out
  // of `createHmac().update(undefined)`.
  const badBodies: unknown[] = [
    undefined,
    Symbol("hostile"),
    () => 1,
    {
      toJSON() {
        return undefined;
      },
    },
  ];
  for (const bad of badBodies) {
    assert.equal(
      verifySettlementWebhook(
        bad as string | SettlementWebhookPayload,
        GOLDEN.signature,
        SECRET,
      ),
      false,
    );
    assert.equal(
      verifySettlementWebhookStrict(
        bad as string | SettlementWebhookPayload,
        GOLDEN.signature,
        SECRET,
      ),
      false,
    );
  }
  // A signature with a throwing `toString` fails closed as `false` —
  // before the #1552 fix the hostile error escaped via RegExp.exec.
  const hostileSignature = {
    toString() {
      throw new Error("hostile toString");
    },
  };
  assert.equal(
    verifySettlementWebhook(
      GOLDEN_STRING,
      hostileSignature as unknown as string,
      SECRET,
    ),
    false,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      GOLDEN_STRING,
      hostileSignature as unknown as string,
      SECRET,
    ),
    false,
  );
  // Non-string signatures never throw either.
  for (const badSig of [42, null, undefined, true, {}, 123n]) {
    assert.equal(
      verifySettlementWebhook(GOLDEN_STRING, badSig as unknown as string, SECRET),
      false,
    );
  }
  // A `null` body whose bytes were genuinely signed ("null") reaches
  // the gates — before the #1552 fix, `payloadHasEventId` /
  // `payloadFreshEnough` dereferenced `null.eventId` / `null.at` and
  // threw a bare TypeError instead of failing closed as `false`.
  const nullSignature = signBytes("null", SECRET);
  for (const opts of [
    { secrets: [SECRET], requireEventId: true, now: NOW },
    { secrets: [SECRET], maxAgeMs: 300_000, now: NOW },
    { secrets: [SECRET], maxFutureSkewMs: 60_000, now: NOW },
  ]) {
    assert.equal(
      verifySettlementWebhook(null as unknown as SettlementWebhookPayload, nullSignature, opts),
      false,
    );
    assert.equal(
      verifySettlementWebhookStrict(null as unknown as SettlementWebhookPayload, nullSignature, opts),
      false,
    );
  }
});

test("fuzz: corpus A (verifySettlementWebhook) matches the independent oracle on 1200 random triples", () => {
  const { a } = buildCorpora();
  const outcome = runCorpus("verifySettlementWebhook", a);
  // The re-signed share is emergent from the mixed generator (not
  // a fixed half, as in #1549): the bar only proves the HMAC-match
  // path — not just the regex — is exercised at scale.
  const resigned = a.filter((c) => c.resigned).length;
  assert.ok(
    resigned > a.length * 0.25,
    `only ${resigned}/${a.length} cases re-signed`,
  );
  assert.ok(outcome.gateRefusals > 0, "no gate refusal observed");
});

test("fuzz: corpus B (verifySettlementWebhookStrict) matches the independent oracle on 600 random triples", () => {
  const { b } = buildCorpora();
  const outcome = runCorpus("verifySettlementWebhookStrict", b);
  const resigned = b.filter((c) => c.resigned).length;
  assert.ok(
    resigned > b.length * 0.25,
    `only ${resigned}/${b.length} cases re-signed`,
  );
  // Strict must refuse a genuinely-signed payload whenever a gate
  // fails — expired, future, or keyless — so gate refusals must be
  // a substantial share of the re-signed cases.
  assert.ok(
    outcome.gateRefusals > 0,
    "no strict gate refusal observed",
  );
});

test("fuzz: strict never accepts an expired, future, or keyless genuinely-signed payload", () => {
  // Hand-built (not random) so each gate is hit in isolation.
  const fresh = (atMs: number, eventId?: string) => {
    const payload = clone(GOLDEN.payload) as unknown as Record<string, unknown>;
    payload.at = new Date(atMs).toISOString();
    if (eventId === undefined) delete payload.eventId;
    else payload.eventId = eventId;
    const bodyString = JSON.stringify(payload);
    return { bodyString, signature: signBytes(bodyString, SECRET) };
  };
  const opts = { secrets: [SECRET], now: NOW };
  // Expired: 6 minutes old, and 1ms past the 5-minute boundary.
  for (const atMs of [NOW - 360_000, NOW - 300_001]) {
    const { bodyString, signature } = fresh(atMs, EVENT_ID);
    assert.equal(verifySettlementWebhookStrict(bodyString, signature, opts), false);
  }
  // Future: 61 seconds ahead, and 1ms past the 60-second boundary.
  for (const atMs of [NOW + 61_000, NOW + 60_001]) {
    const { bodyString, signature } = fresh(atMs, EVENT_ID);
    assert.equal(verifySettlementWebhookStrict(bodyString, signature, opts), false);
  }
  // Keyless: missing, empty, and non-string eventId.
  for (const eventId of [undefined, "", 42]) {
    const { bodyString, signature } = fresh(NOW, eventId as unknown as string);
    assert.equal(verifySettlementWebhookStrict(bodyString, signature, opts), false);
  }
  // Boundaries still pass: exactly 5 minutes old, exactly 60 seconds ahead.
  for (const atMs of [NOW - 300_000, NOW + 60_000]) {
    const { bodyString, signature } = fresh(atMs, EVENT_ID);
    assert.equal(verifySettlementWebhookStrict(bodyString, signature, opts), true);
  }
});

test("fuzz: malformed secret arguments fail closed with a plain config Error", () => {
  const rand = mulberry32(SEED + 1);
  const cases: unknown[] = [];
  for (let i = 0; i < 40; i++) cases.push(malformedSecretArg(rand));
  for (const bad of cases) {
    assert.throws(
      () => callVerifier(GOLDEN_STRING, GOLDEN.signature, bad, false),
      (err: unknown) => {
        assertConfigError(err);
        return true;
      },
    );
    assert.throws(
      () => callVerifier(GOLDEN_STRING, GOLDEN.signature, bad, true),
      (err: unknown) => {
        assertConfigError(err);
        return true;
      },
    );
  }
  // The strict downgrade guard has its own prefix; both start with
  // the same `cannot verify settlement webhook` stem. Under plain
  // verify these two are NOT config errors — an explicitly-undefined
  // window is just "unset", so the golden triple verifies on its
  // signature alone — which is exactly why strict refuses them.
  const downgrades: unknown[] = [
    { secrets: [SECRET], maxAgeMs: undefined, requireEventId: false, now: NOW },
    { secrets: [SECRET], maxFutureSkewMs: undefined, requireEventId: false, now: NOW },
  ];
  for (const bad of downgrades) {
    assert.equal(
      callVerifier(GOLDEN_STRING, GOLDEN.signature, bad, false),
      true,
    );
    assert.throws(
      () => callVerifier(GOLDEN_STRING, GOLDEN.signature, bad, true),
      (err: unknown) => {
        assertConfigError(err);
        return true;
      },
    );
  }
  // The downgrade guard's message names the leg that was disabled.
  assert.throws(
    () =>
      verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN.signature, {
        secrets: [SECRET],
        maxAgeMs: undefined,
        requireEventId: false,
        now: NOW,
      } as unknown as VerifyWebhookOptions),
    /cannot verify settlement webhook \(strict\): maxAgeMs must not be explicitly disabled/,
  );
  assert.throws(
    () =>
      verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN.signature, {
        secrets: [SECRET],
        maxFutureSkewMs: undefined,
        requireEventId: false,
        now: NOW,
      } as unknown as VerifyWebhookOptions),
    /cannot verify settlement webhook \(strict\): maxFutureSkewMs must not be explicitly disabled/,
  );
});

test("fuzz: corpora are deterministic — two builds give identical outcomes", () => {
  const first = buildCorpora();
  const second = buildCorpora();
  const outcomes = (corpora: { a: FuzzCase[]; b: FuzzCase[] }) => {
    const out: Array<boolean | "throw"> = [];
    for (const c of [...corpora.a, ...corpora.b]) {
      try {
        const actual = callVerifier(c.body, c.signature, c.secretArg, c.strict);
        out.push(actual);
      } catch (err) {
        if (c.expected === "throw") {
          assertConfigError(err);
          out.push("throw");
        } else {
          assert.fail(
            `unexpected throw for a boolean-expected case: ${
              err instanceof Error ? err.constructor.name + ": " + err.message : safeRepr(err)
            } body=${safeRepr(bodyBytes(c.body))} signature=${safeRepr(c.signature, 40)}`,
          );
        }
      }
    }
    return out;
  };
  const aOut = outcomes(first);
  const bOut = outcomes(second);
  assert.equal(
    JSON.stringify(aOut),
    JSON.stringify(bOut),
    "same seed must give the same corpus outcomes",
  );
  assert.ok(aOut.length >= 1700, `only ${aOut.length} cases`);
  assert.ok(aOut.includes(true), "no accepting case in the corpus");
  assert.ok(aOut.includes(false), "no rejecting case in the corpus");
  assert.ok(aOut.includes("throw"), "no config-error case in the corpus");
});

test("fuzz: benign variants still verify", () => {
  // JSON round-trip (the persisted form) and Buffer secrets.
  const roundTripped = JSON.parse(GOLDEN_STRING) as SettlementWebhookPayload;
  assert.equal(
    verifySettlementWebhook(roundTripped, GOLDEN.signature, SECRET),
    true,
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN.signature, Buffer.from(SECRET, "utf8")),
    true,
  );
  // Secret rotation: the old secret alone fails, either order with the
  // real secret passes.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN.signature, {
      secrets: [WRONG_SECRET],
    }),
    false,
  );
  for (const secrets of [
    [SECRET, WRONG_SECRET],
    [WRONG_SECRET, SECRET],
  ]) {
    assert.equal(
      verifySettlementWebhook(GOLDEN_STRING, GOLDEN.signature, { secrets }),
      true,
    );
  }
  // A re-signed mutation of the golden body verifies under the
  // signature-only verifier (the mutation is MAC-covered, so it is
  // the writer's own payload, not a forgery).
  const mutated = clone(GOLDEN.payload);
  mutated.deposit = 10631;
  const mutatedString = JSON.stringify(mutated);
  assert.equal(
    verifySettlementWebhook(mutatedString, signBytes(mutatedString, SECRET), SECRET),
    true,
  );
  assert.equal(
    verifySettlementWebhook(mutatedString, GOLDEN.signature, SECRET),
    false,
  );
});
