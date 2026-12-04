/**
 * Ed25519 settlement-webhook verification hostile-input fuzz (backlog
 * #1578): `verifySettlementWebhook` / `verifySettlementWebhookStrict`
 * (`src/webhooks.ts`) are the receiver-side trust boundary for the
 * Ed25519 path (#1567) — their JSDoc promises a hostile input can
 * never turn verification into an unhandled exception — but until now
 * that promise was only pinned by hand-written hostile samples
 * (`test/settlementWebhookEd25519.test.ts`, 14 cases, no
 * randomization: `grep -ci ed25519 test/webhookVerifyFuzz.test.ts` =
 * 0). The HMAC fuzz (#1552) only covers the HMAC triple, while the
 * Ed25519 branch (`src/webhooks.ts` Ed25519 regex → `Buffer.from` →
 * 64-byte gate → try/catch `cryptoVerify`; `resolveEd25519PublicKey`)
 * has zero randomized coverage. Dataquest already ran the twin of
 * this item (#1556, `test/payoutWebhookVerifyEd25519Fuzz.test.ts`)
 * and dug out 2 real bugs; this file is the escrow twin, following
 * the same either/or contract and the same seeded generator.
 *
 * The contract under fuzz is either/or, with the same assertion
 * calibre as #1552: a triple is either accepted exactly when an
 * independent test-side oracle says it must be (the Ed25519
 * signature over the body bytes verifies under the resolved key, or
 * the HMAC over the body bytes matches under some candidate secret,
 * AND every configured freshness / `eventId` gate passes), or
 * rejected with `false`; a malformed credential argument is either
 * rejected with a plain `Error` whose message starts with
 * `cannot verify settlement webhook` (strict downgrade guard:
 * `cannot verify settlement webhook (strict): …`), never a bare
 * `TypeError` / `ReferenceError` / `SyntaxError` / `RangeError`.
 * A `TypeError` escaping, or a `true` where the oracle says
 * `false` (a forgery, an expired / future / keyless payload under
 * strict), fails the run.
 *
 * Two deliberate behaviours this fuzz pins rather than "fixing"
 * (both differ from the dataquest twin, because this repo's
 * `canonicalJson` is plain `JSON.stringify` over a fixed literal
 * key order, not a sorted-key canonicalization):
 * (1) a `null` body with a valid signature over `"null"` verifies
 * `true` under plain signature-only verification — the canonical
 * form of `null` is the string `"null"`, so the signature genuinely
 * matches; only the gates refuse it (no `eventId`, no `at`).
 * (2) non-canonical base64 trailing bits still verify: a 64-byte
 * Ed25519 signature's last base64 character carries 4 padding bits,
 * and `Buffer.from(..., "base64")` decodes a flipped padding bit to
 * the identical 64 bytes, so the signature genuinely matches — the
 * oracle decodes the same way, and the deterministic test below
 * pins the acceptance. This is `Buffer.from` leniency, not a
 * forgery: the verified bytes are unchanged.
 * (3) a key-order-reversed object body does NOT verify under the
 * golden signature: `JSON.stringify` preserves insertion order, so
 * the reordered object serializes to different bytes than the
 * golden payload — the deterministic test below pins the rejection,
 * and re-signing the reordered bytes verifies (the writer's own
 * payload, not a forgery).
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
import {
  createHmac,
  generateKeyPairSync,
  KeyObject,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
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
const CORPUS_A_CASES = 1000;
const CORPUS_B_CASES = 600;

const SECRET = "whsec_test_settlement_ed25519_fuzz";
const WRONG_SECRET = "whsec_test_settlement_ed25519_fuzz_wrong";
const NOW = Date.parse("2026-12-04T10:00:00.000Z");
const NOW_ISO = "2026-12-04T10:00:00.000Z";
const EVENT_ID = "evt-settlement-ed25519-fuzz";
const KEY_ID = "key-1";

/** `at` offsets (ms from NOW) the mutator draws from, incl. both strict boundaries. */
const AT_OFFSETS = [
  0, -60_000, -299_999, -300_000, -300_001, -600_000, -3_600_000,
  30_000, 59_999, 60_000, 60_001, 120_000,
];

/** The signing key, the wrong key, and a non-Ed25519 key for resolver abuse. */
const KEY1 = generateKeyPairSync("ed25519");
const KEY2 = generateKeyPairSync("ed25519");
const RSA = generateKeyPairSync("rsa", { modulusLength: 2048 });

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
  const e = new Escrow("esc-settlement-ed25519-fuzz");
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

/** The golden webhooks: the same released settlement, both schemes, fixed `at` and `eventId`. */
const GOLDEN_ED = buildSettlementWebhook(goldenReport(), {
  signingKey: { keyId: KEY_ID, privateKey: KEY1.privateKey },
  now: new Date(NOW),
  eventId: EVENT_ID,
});
const GOLDEN_HMAC = buildSettlementWebhook(goldenReport(), {
  secret: SECRET,
  now: new Date(NOW),
  eventId: EVENT_ID,
});
const GOLDEN_PAYLOAD = GOLDEN_ED.payload;
const GOLDEN_STRING = JSON.stringify(GOLDEN_PAYLOAD);
// The two builds sign the same canonical payload bytes.
assert.equal(JSON.stringify(GOLDEN_HMAC.payload), GOLDEN_STRING);

/** Test-side Ed25519 signer over raw bytes. */
function signEdBytes(bodyString: string, privateKey: KeyObject): string {
  return (
    "ed25519=" +
    cryptoSign(null, Buffer.from(bodyString, "utf8"), privateKey).toString("base64")
  );
}

/** Test-side HMAC signer over raw bytes. */
function signHmacBytes(bodyString: string, secret: string | Buffer): string {
  return (
    "sha256=" +
    createHmac("sha256", secret).update(bodyString, "utf8").digest("hex")
  );
}

/**
 * The bytes `verifySettlementWebhook` HMACs / Ed25519-verifies for a
 * body, or `undefined` when the body can never have produced a
 * signature: `JSON.stringify` returns `undefined` for `undefined` /
 * function / symbol bodies and for objects whose `toJSON` returns
 * `undefined`, and throws for BigInt / circular / throwing-`toJSON`
 * bodies. This is the library's own canonical form (`canonicalJson`
 * is plain `JSON.stringify` over a fixed literal key order), so the
 * oracle reuses the same primitive — the independent part is the
 * crypto recomputation and the gate logic below.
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
  return pick(["", out, `{"event":${JSON.stringify(out)}}`, out + "ed25519="]);
}

function randomHex(rand: Rand, len: number): string {
  const { int } = makePicker(rand);
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < len; i++) out += hex[int(16)]!;
  return out;
}

function randomBase64Bytes(rand: Rand, byteLen: number): string {
  const { int } = makePicker(rand);
  const bytes = Buffer.alloc(byteLen);
  for (let i = 0; i < byteLen; i++) bytes[i] = int(256);
  return bytes.toString("base64");
}

/** One body mutation of the golden payload object. */
function mutatePayloadObject(
  payload: SettlementWebhookPayload,
  rand: Rand,
): SettlementWebhookPayload {
  const { int, pick } = makePicker(rand);
  const p = clone(payload) as unknown as Record<string, unknown>;
  const op = int(15);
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
      p.escrowId = "esc-settlement-ed25519-fuzz-other";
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
    case 13:
      p.releasePath = "DISPUTE → ARBITRATE_RELEASE";
      break;
    default: {
      // Key order reversed: `JSON.stringify` preserves insertion
      // order, so the reordered object serializes to different
      // bytes and the golden signature must fail (see header note).
      const reordered: Record<string, unknown> = {};
      for (const key of Object.keys(p).reverse()) reordered[key] = p[key];
      return reordered as unknown as SettlementWebhookPayload;
    }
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
  // `null` is listed three times: it canonicalizes to `"null"`, so a
  // re-signed `"null"` body is the one shape that reaches the gates
  // with a non-object body — the `#1552` hole this fuzz re-pins on
  // the Ed25519 path.
  return pick([
    null,
    null,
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
  if (kind < 5) return mutatePayloadObject(GOLDEN_PAYLOAD, rand);
  if (kind < 10) return mutatePayloadString(GOLDEN_STRING, rand);
  if (kind < 14) return garbageString(rand);
  if (kind < 17) return nonStringBody(rand);
  // Object body with a weird `at` (number / null / unparseable / missing).
  const p = clone(GOLDEN_PAYLOAD) as unknown as Record<string, unknown>;
  const { pick } = makePicker(rand);
  const at = pick([NOW, null, "not-a-date", undefined, "2026-12-04"]);
  if (at === undefined) delete p.at;
  else p.at = at;
  return p as unknown as SettlementWebhookPayload;
}

/* ------------------------------------------------------------------ */
/* Credentials: the Ed25519 / HMAC shapes a receiver may verify with */
/* ------------------------------------------------------------------ */

/** The test-side key directory: key-1 signs, key-2 is a real but wrong key. */
function goodResolver(keyId: string): KeyObject | undefined {
  if (keyId === "key-1") return KEY1.publicKey;
  if (keyId === "key-2") return KEY2.publicKey;
  return undefined;
}
function throwingResolver(_keyId: string): KeyObject | undefined {
  throw new Error("directory down");
}
function privateKeyResolver(_keyId: string): KeyObject | undefined {
  return KEY1.privateKey;
}
function rsaKeyResolver(_keyId: string): KeyObject | undefined {
  return RSA.publicKey;
}
function stringResolver(_keyId: string): KeyObject | undefined {
  return "not-a-key" as never;
}
function undefinedResolver(_keyId: string): KeyObject | undefined {
  return undefined;
}

interface CredMeta {
  /** The third argument to pass to the verifier. */
  arg: unknown;
  /** True when the library must throw a `cannot verify settlement webhook …` config error. */
  malformed: boolean;
  /** HMAC candidate secrets when the credential is HMAC-shaped. */
  secrets: (string | Buffer)[];
  /** The Ed25519 public key the oracle must verify against, or undefined when none. */
  edKey: KeyObject | undefined;
  /** The private key a re-sign may use (KEY1 when edKey is KEY1's public key, KEY2 likewise). */
  resignPrivateKey: KeyObject | undefined;
  /** Effective gates, mirrored for the oracle (undefined = unset). */
  maxAgeMs: number | undefined;
  maxFutureSkewMs: number | undefined;
  requireEventId: boolean;
  now: number;
}

/** Malformed credential arguments: every one must throw `cannot verify settlement webhook …`. */
function malformedCred(rand: Rand): unknown {
  const { pick } = makePicker(rand);
  return pick([
    // { secrets, publicKey } used to throw here; since backlog #1579 it
    // is the legal dual-credential shape, so it left the malformed
    // pool (its coverage lives in
    // test/verifySettlementWebhookDualCredential.test.ts).
    { publicKey: KEY1.publicKey, keyResolver: goodResolver, keyId: "key-1" },
    { keyId: "key-1" },
    { keyResolver: goodResolver, keyId: "" },
    { keyResolver: "not-a-function", keyId: "key-1" },
    { keyResolver: goodResolver, keyId: 42 },
    { publicKey: RSA.publicKey },
    { publicKey: "not-a-key" },
    {},
    { secrets: [] },
    { secrets: [""] },
    { secrets: [123] },
    { secrets: "not-an-array" },
    { publicKey: KEY1.publicKey, bogusOpt: 1 },
    { publicKey: KEY1.publicKey, maxAgeMs: -1 },
    { publicKey: KEY1.publicKey, maxAgeMs: Number.NaN },
    { publicKey: KEY1.publicKey, maxAgeMs: "300000" },
    { publicKey: KEY1.publicKey, maxFutureSkewMs: Number.POSITIVE_INFINITY },
    { publicKey: KEY1.publicKey, requireEventId: "yes" },
    { publicKey: KEY1.publicKey, now: "not-a-date" },
    null,
    42,
  ]);
}

function edMeta(
  arg: VerifyWebhookOptions,
  edKey: KeyObject | undefined,
  gates: { maxAgeMs?: number; maxFutureSkewMs?: number; requireEventId?: boolean },
): CredMeta {
  return {
    arg,
    malformed: false,
    secrets: [],
    edKey,
    resignPrivateKey:
      edKey === KEY1.publicKey
        ? KEY1.privateKey
        : edKey === KEY2.publicKey
          ? KEY2.privateKey
          : undefined,
    maxAgeMs: gates.maxAgeMs,
    maxFutureSkewMs: gates.maxFutureSkewMs,
    requireEventId: gates.requireEventId ?? false,
    now: NOW,
  };
}

function hmacMeta(
  arg: unknown,
  secrets: (string | Buffer)[],
  gates: { maxAgeMs?: number; maxFutureSkewMs?: number; requireEventId?: boolean },
): CredMeta {
  return {
    arg,
    malformed: false,
    secrets,
    edKey: undefined,
    resignPrivateKey: undefined,
    maxAgeMs: gates.maxAgeMs,
    maxFutureSkewMs: gates.maxFutureSkewMs,
    requireEventId: gates.requireEventId ?? false,
    now: NOW,
  };
}

function malformedMeta(arg: unknown): CredMeta {
  return {
    arg,
    malformed: true,
    secrets: [],
    edKey: undefined,
    resignPrivateKey: undefined,
    maxAgeMs: undefined,
    maxFutureSkewMs: undefined,
    requireEventId: false,
    now: NOW,
  };
}

/** One random credential argument for `verifySettlementWebhook`. */
function randomCred(rand: Rand, strict: boolean): CredMeta {
  const { int, pick } = makePicker(rand);
  if (!strict) {
    const kind = int(26);
    if (kind < 3) return edMeta({ publicKey: KEY1.publicKey }, KEY1.publicKey, {});
    if (kind < 5) return edMeta({ publicKey: KEY2.publicKey }, KEY2.publicKey, {});
    if (kind < 8)
      return edMeta({ keyResolver: goodResolver, keyId: "key-1" }, KEY1.publicKey, {});
    if (kind === 8)
      return edMeta({ keyResolver: goodResolver, keyId: "key-2" }, KEY2.publicKey, {});
    if (kind === 9)
      return edMeta({ keyResolver: goodResolver, keyId: "key-99" }, undefined, {});
    if (kind === 10)
      return edMeta({ keyResolver: goodResolver }, undefined, {});
    if (kind === 11)
      return edMeta({ keyResolver: throwingResolver, keyId: "key-1" }, undefined, {});
    if (kind === 12)
      return edMeta({ keyResolver: privateKeyResolver, keyId: "key-1" }, undefined, {});
    if (kind === 13)
      return edMeta({ keyResolver: rsaKeyResolver, keyId: "key-1" }, undefined, {});
    if (kind === 14)
      return edMeta({ keyResolver: stringResolver, keyId: "key-1" }, undefined, {});
    if (kind === 15)
      return edMeta({ keyResolver: undefinedResolver, keyId: "key-1" }, undefined, {});
    if (kind < 18) return hmacMeta(SECRET, [SECRET], {});
    if (kind === 18) return hmacMeta(WRONG_SECRET, [WRONG_SECRET], {});
    if (kind === 19) return hmacMeta({ secrets: [SECRET] }, [SECRET], {});
    if (kind === 20)
      return hmacMeta({ secrets: [WRONG_SECRET, SECRET] }, [WRONG_SECRET, SECRET], {});
    if (kind === 21) return hmacMeta({ secrets: [WRONG_SECRET] }, [WRONG_SECRET], {});
    if (kind === 22)
      return edMeta(
        {
          publicKey: KEY1.publicKey,
          maxAgeMs: 300_000,
          maxFutureSkewMs: 60_000,
          requireEventId: true,
          now: NOW,
        },
        KEY1.publicKey,
        { maxAgeMs: 300_000, maxFutureSkewMs: 60_000, requireEventId: true },
      );
    if (kind === 23)
      return hmacMeta(
        { secrets: [SECRET], maxAgeMs: 300_000, maxFutureSkewMs: 60_000, requireEventId: true, now: NOW },
        [SECRET],
        { maxAgeMs: 300_000, maxFutureSkewMs: 60_000, requireEventId: true },
      );
    if (kind === 24)
      return edMeta(
        {
          keyResolver: goodResolver,
          keyId: "key-1",
          maxAgeMs: 300_000,
          maxFutureSkewMs: 60_000,
          requireEventId: true,
          now: NOW,
        },
        KEY1.publicKey,
        { maxAgeMs: 300_000, maxFutureSkewMs: 60_000, requireEventId: true },
      );
    return malformedMeta(malformedCred(rand));
  }
  // Strict: the three gates default on; only per-field overrides vary.
  // Always the options form with an injected `now`: the single-secret
  // form runs against the wall clock, which would make the oracle
  // non-deterministic for a payload built at fixed NOW.
  const kind = int(22);
  const strictGates = {
    maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
    maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
    requireEventId: true,
  };
  if (kind < 5)
    return edMeta({ publicKey: KEY1.publicKey, now: NOW }, KEY1.publicKey, strictGates);
  if (kind < 7)
    return edMeta({ keyResolver: goodResolver, keyId: "key-1", now: NOW }, KEY1.publicKey, strictGates);
  if (kind === 7)
    return edMeta({ keyResolver: goodResolver, keyId: "key-2", now: NOW }, KEY2.publicKey, strictGates);
  if (kind === 8)
    return edMeta({ publicKey: KEY2.publicKey, now: NOW }, KEY2.publicKey, strictGates);
  if (kind < 11)
    return hmacMeta({ secrets: [SECRET], now: NOW }, [SECRET], strictGates);
  if (kind === 11)
    return hmacMeta({ secrets: [WRONG_SECRET, SECRET], now: NOW }, [WRONG_SECRET, SECRET], strictGates);
  if (kind === 12)
    return hmacMeta({ secrets: [WRONG_SECRET], now: NOW }, [WRONG_SECRET], strictGates);
  if (kind === 13)
    return edMeta({ publicKey: KEY1.publicKey, maxAgeMs: 3_600_000, now: NOW }, KEY1.publicKey, {
      maxAgeMs: 3_600_000,
      maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
      requireEventId: true,
    });
  if (kind === 14)
    return edMeta({ publicKey: KEY1.publicKey, maxFutureSkewMs: 0, now: NOW }, KEY1.publicKey, {
      maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
      maxFutureSkewMs: 0,
      requireEventId: true,
    });
  if (kind === 15)
    return edMeta({ publicKey: KEY1.publicKey, requireEventId: false, now: NOW }, KEY1.publicKey, {
      maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
      maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
      requireEventId: false,
    });
  if (kind === 16)
    return edMeta({ keyResolver: throwingResolver, keyId: "key-1", now: NOW }, undefined, strictGates);
  if (kind === 17) {
    // Downgrade guard: explicitly disabling a freshness window while
    // also switching the eventId gate off must throw (strict prefix).
    const arg = pick([
      { publicKey: KEY1.publicKey, maxAgeMs: undefined, requireEventId: false, now: NOW },
      { publicKey: KEY1.publicKey, maxFutureSkewMs: undefined, requireEventId: false, now: NOW },
    ]);
    return malformedMeta(arg);
  }
  if (kind === 18)
    return edMeta({ keyResolver: goodResolver, keyId: "key-99", now: NOW }, undefined, strictGates);
  if (kind === 19)
    return hmacMeta({ secrets: [SECRET], maxAgeMs: 60_000, now: NOW }, [SECRET], {
      maxAgeMs: 60_000,
      maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
      requireEventId: true,
    });
  return malformedMeta(malformedCred(rand));
}

/* ------------------------------------------------------------------ */
/* Signatures                                                          */
/* ------------------------------------------------------------------ */

/** One random signature, drawn from the shapes the item names. */
function randomSignature(rand: Rand, body: unknown, cred: CredMeta): unknown {
  const { int, pick } = makePicker(rand);
  const kind = int(24);
  const bytes = bodyBytes(body);
  if (kind < 3) return GOLDEN_ED.signature;
  if (kind < 6) return GOLDEN_HMAC.signature;
  if (kind < 12) {
    // Re-sign the current body bytes under a credential the case carries.
    if (bytes === undefined) return `ed25519=${randomBase64Bytes(rand, 64)}`;
    if (cred.resignPrivateKey !== undefined) return signEdBytes(bytes, cred.resignPrivateKey);
    if (cred.secrets.length > 0) return signHmacBytes(bytes, cred.secrets[0]!);
    return `ed25519=${randomBase64Bytes(rand, 64)}`;
  }
  if (kind < 15) {
    // Re-sign under the WRONG credential: the other Ed25519 key, or the wrong secret.
    if (bytes === undefined) return `sha256=${randomHex(rand, 64)}`;
    if (cred.resignPrivateKey !== undefined) {
      const wrongKey =
        cred.resignPrivateKey === KEY1.privateKey ? KEY2.privateKey : KEY1.privateKey;
      return signEdBytes(bytes, wrongKey);
    }
    if (cred.secrets.length > 0) return signHmacBytes(bytes, WRONG_SECRET);
    return `sha256=${randomHex(rand, 64)}`;
  }
  if (kind < 18) {
    // Malformed Ed25519 shapes: truncated / flipped / broken base64,
    // 63- and 65-byte decodes, non-canonical trailing bits.
    return pick([
      `ed25519=${GOLDEN_ED.signature.slice("ed25519=".length, -6)}`,
      `ed25519=${randomBase64Bytes(rand, 63)}`,
      `ed25519=${randomBase64Bytes(rand, 65)}`,
      `ed25519=${GOLDEN_ED.signature.slice("ed25519=".length).replace(/.$/, "!")}`,
      `ed25519=${GOLDEN_ED.signature.slice("ed25519=".length)} `,
      `ed25519=${GOLDEN_ED.signature.slice("ed25519=".length).replace("==", "=")}`,
      `ed25519=${nonCanonicalTrailingBits(GOLDEN_ED.signature)}`,
      "ed25519=",
      "ed25519",
      `ED25519=${GOLDEN_ED.signature.slice("ed25519=".length)}`,
    ]);
  }
  if (kind < 21) {
    // Malformed HMAC shapes.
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
  // Non-string signatures: the Symbol and throwing-`toString` cases
  // are the hole #1552 pinned on the HMAC path; this fuzz pins the
  // same guard on the Ed25519 path (the library returns `false`
  // before any regex work).
  const values: unknown[] = [
    42,
    null,
    undefined,
    true,
    {},
    ["ed25519="],
    123n,
    Symbol("hostile"),
    {
      toString() {
        throw new Error("hostile toString");
      },
    },
    new String(GOLDEN_ED.signature),
  ];
  return pick(values);
}

/**
 * The golden Ed25519 signature with its last data character's low
 * padding bit flipped: a 64-byte signature's base64 ends with `==`,
 * so the character before the padding carries 4 zero padding bits —
 * flipping one still decodes to the identical 64 bytes, so the
 * signature genuinely matches (see the header note).
 */
function nonCanonicalTrailingBits(signature: string): string {
  const b64 = signature.slice("ed25519=".length);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const idx = b64.length - 3; // last data character, before "=="
  const v = alphabet.indexOf(b64[idx]!);
  return b64.slice(0, idx) + alphabet[v ^ 1]! + b64.slice(idx + 1);
}

/* ------------------------------------------------------------------ */
/* Oracle                                                              */
/* ------------------------------------------------------------------ */

/**
 * Independent oracle, signature half: the boolean the library's
 * signature check must return. Recomputes the HMAC / Ed25519 check
 * from the body bytes with node:crypto directly — never by calling
 * the library — and mirrors the documented dispatch: a non-string
 * signature matches nothing, an unknown prefix matches nothing, a
 * scheme/credential mismatch matches nothing, an Ed25519 decode
 * that is not exactly 64 bytes matches nothing.
 */
function oracleSignatureMatches(
  body: unknown,
  signature: unknown,
  meta: CredMeta,
): boolean {
  const bytes = bodyBytes(body);
  if (bytes === undefined) return false;
  if (typeof signature !== "string") return false;
  const hmacMatch = /^sha256=([0-9a-f]{64})$/.exec(signature);
  const edMatch = /^ed25519=([A-Za-z0-9+/]+={0,2})$/.exec(signature);
  if (hmacMatch === null && edMatch === null) return false;
  if (edMatch !== null) {
    if (meta.edKey === undefined) return false;
    const sigBytes = Buffer.from(edMatch[1]!, "base64");
    if (sigBytes.length !== 64) return false;
    try {
      return cryptoVerify(null, Buffer.from(bytes, "utf8"), meta.edKey, sigBytes);
    } catch {
      return false;
    }
  }
  if (meta.secrets.length === 0) return false;
  const hex = hmacMatch![1]!;
  return meta.secrets.some(
    (secret) =>
      createHmac("sha256", secret).update(bytes, "utf8").digest("hex") === hex,
  );
}

/**
 * Independent oracle, gates half: the freshness / `eventId` gates
 * run only after the signature matched, with the documented
 * inclusive boundaries. String bodies are JSON-parsed for the
 * fields; unparseable bodies fail the gates, never throw. A `null`
 * body has no `eventId` and no `at`, so every gate refuses it.
 */
function oracleGatesPass(body: unknown, meta: CredMeta): boolean {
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
  credArg: unknown;
  /** "throw" when the credential argument is malformed, else the oracle boolean. */
  expected: boolean | "throw";
  /** True when the signature genuinely matched (gates may still refuse). */
  sigMatched: boolean;
  /** True when the signature was computed over the current body bytes with a candidate credential. */
  resigned: boolean;
  strict: boolean;
}

function makeCase(rand: Rand, strict: boolean): FuzzCase {
  const body = randomBody(rand);
  const cred = randomCred(rand, strict);
  const signature = randomSignature(rand, body, cred);
  const bytes = bodyBytes(body);
  const sigMatched = cred.malformed
    ? false
    : oracleSignatureMatches(body, signature, cred);
  const resigned =
    typeof signature === "string" &&
    bytes !== undefined &&
    ((cred.resignPrivateKey !== undefined &&
      signEdBytes(bytes, cred.resignPrivateKey) === signature) ||
      cred.secrets.some((secret) => signHmacBytes(bytes, secret) === signature));
  return {
    body,
    signature,
    credArg: cred.arg,
    expected: cred.malformed
      ? "throw"
      : sigMatched && oracleGatesPass(body, cred),
    sigMatched,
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
  credArg: unknown,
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
    credArg,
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
      const actual = callVerifier(c.body, c.signature, c.credArg, c.strict);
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
        if (c.sigMatched) gateRefusals++;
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

test("fuzz: corpus A (verifySettlementWebhook) matches the independent oracle on 1000 random triples", () => {
  const { a } = buildCorpora();
  const outcome = runCorpus("verifySettlementWebhook", a);
  // The re-signed share is emergent from the mixed generator: the
  // bar only proves the signature-match path — not just the regex —
  // is exercised at scale.
  const resigned = a.filter((c) => c.resigned).length;
  assert.ok(
    resigned > a.length * 0.1,
    `only ${resigned}/${a.length} cases re-signed`,
  );
  assert.ok(outcome.gateRefusals > 0, "no gate refusal observed");
});

test("fuzz: corpus B (verifySettlementWebhookStrict) matches the independent oracle on 600 random triples", () => {
  const { b } = buildCorpora();
  const outcome = runCorpus("verifySettlementWebhookStrict", b);
  const resigned = b.filter((c) => c.resigned).length;
  assert.ok(
    resigned > b.length * 0.1,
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

test("fuzz: hostile signatures never throw — Symbol, throwing toString, String object, non-strings", () => {
  const body = GOLDEN_STRING;
  const hostile: unknown[] = [
    42,
    null,
    undefined,
    true,
    {},
    ["ed25519="],
    123n,
    Symbol("hostile"),
    {
      toString() {
        throw new Error("hostile toString");
      },
    },
    // A String object wrapping a genuinely valid signature: it is
    // still not a string, so it fails closed rather than coercing.
    new String(GOLDEN_ED.signature),
  ];
  for (const signature of hostile) {
    assert.equal(
      verifySettlementWebhook(body, signature as string, {
        publicKey: KEY1.publicKey,
      }),
      false,
      `non-string signature ${safeRepr(signature, 40)} must fail closed, never throw`,
    );
    assert.equal(
      verifySettlementWebhookStrict(body, signature as string, {
        publicKey: KEY1.publicKey,
        now: NOW,
      }),
      false,
    );
  }
});

test("fuzz: a null body signed as \"null\" never throws in the gates", () => {
  const hmacNull = signHmacBytes("null", SECRET);
  const edNull = signEdBytes("null", KEY1.privateKey);
  // Plain signature-only verification: the canonical form of `null`
  // is the string `"null"`, so the signature genuinely matches.
  assert.equal(verifySettlementWebhook(null as never, hmacNull, SECRET), true);
  assert.equal(
    verifySettlementWebhook(null as never, edNull, { publicKey: KEY1.publicKey }),
    true,
  );
  // The gates refuse it — a null body has no `eventId` and no `at` —
  // and must return `false`, never throw a bare TypeError.
  assert.equal(
    verifySettlementWebhook(null as never, hmacNull, {
      secrets: [SECRET],
      requireEventId: true,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(null as never, hmacNull, {
      secrets: [SECRET],
      maxAgeMs: 300_000,
      now: NOW,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(null as never, edNull, {
      publicKey: KEY1.publicKey,
      requireEventId: true,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhookStrict(null as never, hmacNull, {
      secrets: [SECRET],
      now: NOW,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhookStrict(null as never, edNull, {
      publicKey: KEY1.publicKey,
      now: NOW,
    }),
    false,
  );
  // The same signed `"null"` as a raw string body behaves identically
  // (the string path already null-guarded its gate reads).
  assert.equal(verifySettlementWebhook("null", hmacNull, SECRET), true);
  assert.equal(
    verifySettlementWebhookStrict("null", hmacNull, {
      secrets: [SECRET],
      now: NOW,
    }),
    false,
  );
});

test("fuzz: non-canonical base64 trailing bits still verify (identical decoded bytes)", () => {
  const nonCanonical = `ed25519=${nonCanonicalTrailingBits(GOLDEN_ED.signature)}`;
  assert.equal(
    Buffer.from(
      nonCanonicalTrailingBits(GOLDEN_ED.signature),
      "base64",
    ).equals(Buffer.from(GOLDEN_ED.signature.slice("ed25519=".length), "base64")),
    true,
    "flipping a padding bit must not change the decoded bytes",
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, nonCanonical, {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
  // A 63- or 65-byte decode is not a 64-byte signature and fails closed.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, `ed25519=${randomBase64Bytes(mulberry32(SEED + 1), 63)}`, {
      publicKey: KEY1.publicKey,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, `ed25519=${randomBase64Bytes(mulberry32(SEED + 2), 65)}`, {
      publicKey: KEY1.publicKey,
    }),
    false,
  );
});

test("fuzz: malformed credential options throw the pinned configuration error", () => {
  const body = GOLDEN_STRING;
  const cases: Array<[unknown, RegExp]> = [
    // { secrets, publicKey } used to throw here; since backlog #1579 it
    // is the legal dual-credential shape (see
    // test/verifySettlementWebhookDualCredential.test.ts), so the
    // malformed table starts with the still-illegal combinations.
    [
      { publicKey: KEY1.publicKey, keyResolver: goodResolver, keyId: "key-1" },
      /pass either 'publicKey' or 'keyResolver', not both/,
    ],
    [{ keyId: "key-1" }, /keyId requires keyResolver/],
    [{ keyResolver: goodResolver, keyId: "" }, /keyId must be a non-empty string/],
    [{ keyResolver: goodResolver, keyId: 42 }, /keyId must be a non-empty string/],
    [
      { keyResolver: "not-a-function", keyId: "key-1" },
      /keyResolver must be a function/,
    ],
    [{ publicKey: RSA.publicKey }, /publicKey must be an Ed25519 public key/],
    [{ publicKey: "not-a-key" }, /publicKey must be an Ed25519 public key/],
    [{}, /secrets must be a non-empty array/],
    [{ secrets: [] }, /secrets must be a non-empty array/],
    [{ secrets: [""] }, /secrets\[0\] must not be empty/],
    [{ secrets: [123] }, /secrets\[0\] must not be empty/],
    [{ secrets: "not-an-array" }, /secrets must be a non-empty array/],
    [{ publicKey: KEY1.publicKey, bogusOpt: 1 }, /unknown option "bogusOpt"/],
    [
      { publicKey: KEY1.publicKey, maxAgeMs: -1 },
      /maxAgeMs must be a finite non-negative number/,
    ],
    [
      { publicKey: KEY1.publicKey, maxAgeMs: Number.NaN },
      /maxAgeMs must be a finite non-negative number/,
    ],
    [
      { publicKey: KEY1.publicKey, maxAgeMs: "300000" },
      /maxAgeMs must be a finite non-negative number/,
    ],
    [
      { publicKey: KEY1.publicKey, maxFutureSkewMs: Number.POSITIVE_INFINITY },
      /maxFutureSkewMs must be a finite non-negative number/,
    ],
    [
      { publicKey: KEY1.publicKey, requireEventId: "yes" },
      /requireEventId must be a boolean/,
    ],
    [
      { publicKey: KEY1.publicKey, now: "not-a-date" },
      /now must be a finite epoch-millisecond number/,
    ],
    [null, /secrets must be a non-empty array/],
    [42, /secrets must be a non-empty array/],
  ];
  for (const [opts, pattern] of cases) {
    assert.throws(
      () =>
        verifySettlementWebhook(body, GOLDEN_ED.signature, opts as never),
      pattern,
    );
    assert.throws(
      () =>
        verifySettlementWebhookStrict(body, GOLDEN_ED.signature, opts as never),
      /cannot verify settlement webhook/,
    );
  }
  // Strict downgrade guard: disabling a freshness window while the
  // eventId gate is off throws with the strict prefix. Under plain
  // verify these two are NOT config errors — an explicitly-undefined
  // window is just "unset", so the golden triple verifies on its
  // signature alone — which is exactly why strict refuses them.
  const downgradeAge = {
    publicKey: KEY1.publicKey,
    maxAgeMs: undefined,
    requireEventId: false,
    now: NOW,
  } as unknown as VerifyWebhookOptions;
  assert.equal(
    verifySettlementWebhook(body, GOLDEN_ED.signature, downgradeAge),
    true,
  );
  assert.throws(
    () => verifySettlementWebhookStrict(body, GOLDEN_ED.signature, downgradeAge),
    /cannot verify settlement webhook \(strict\): maxAgeMs must not be explicitly disabled/,
  );
  const downgradeSkew = {
    publicKey: KEY1.publicKey,
    maxFutureSkewMs: undefined,
    requireEventId: false,
    now: NOW,
  } as unknown as VerifyWebhookOptions;
  assert.equal(
    verifySettlementWebhook(body, GOLDEN_ED.signature, downgradeSkew),
    true,
  );
  assert.throws(
    () => verifySettlementWebhookStrict(body, GOLDEN_ED.signature, downgradeSkew),
    /cannot verify settlement webhook \(strict\): maxFutureSkewMs must not be explicitly disabled/,
  );
});

test("fuzz: golden vectors verify under both verifiers; strict refuses stale, future, and keyless goldens", () => {
  // Both golden signatures verify under their own credential, plain and strict.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
      now: NOW,
    }),
    true,
  );
  assert.equal(verifySettlementWebhook(GOLDEN_STRING, GOLDEN_HMAC.signature, SECRET), true);
  assert.equal(
    verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN_HMAC.signature, {
      secrets: [SECRET],
      now: NOW,
    }),
    true,
  );
  // The keyResolver path verifies under strict too.
  assert.equal(
    verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN_ED.signature, {
      keyResolver: goodResolver,
      keyId: "key-1",
      now: NOW,
    }),
    true,
  );
  // Stale (10 minutes old) and far-future (10 minutes ahead) goldens
  // fail strict even though the signature is valid; plain still passes.
  const staleNow = NOW + 10 * 60_000;
  assert.equal(
    verifySettlementWebhookStrict(GOLDEN_STRING, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
      now: staleNow,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
  const futurePayload = { ...GOLDEN_PAYLOAD, at: new Date(NOW + 10 * 60_000).toISOString() };
  const futureSig = signEdBytes(JSON.stringify(futurePayload), KEY1.privateKey);
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(futurePayload), futureSig, {
      publicKey: KEY1.publicKey,
      now: NOW,
    }),
    false,
  );
  // Keyless golden (no eventId, re-signed) fails strict, passes plain.
  const { eventId: _dropped, ...keylessPayload } = GOLDEN_PAYLOAD;
  const keylessSig = signEdBytes(JSON.stringify(keylessPayload), KEY1.privateKey);
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(keylessPayload), keylessSig, {
      publicKey: KEY1.publicKey,
      now: NOW,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(keylessPayload), keylessSig, {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
});

test("fuzz: a key-order-reversed object body does not verify under the golden signature", () => {
  // `canonicalJson` is plain `JSON.stringify` over a fixed literal
  // key order, so a reordered object serializes to different bytes
  // than the golden payload — the golden signature must fail. (This
  // differs from the dataquest twin, whose sorted-key canonical
  // form makes a reordered object verify.)
  const reordered: Record<string, unknown> = {};
  for (const key of Object.keys(GOLDEN_PAYLOAD).reverse()) {
    reordered[key] = (GOLDEN_PAYLOAD as unknown as Record<string, unknown>)[key];
  }
  assert.notEqual(JSON.stringify(reordered), GOLDEN_STRING);
  assert.equal(
    verifySettlementWebhook(reordered as unknown as SettlementWebhookPayload, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
    }),
    false,
  );
  // Re-signing the reordered bytes verifies: it is the writer's own
  // payload, not a forgery.
  const reorderedString = JSON.stringify(reordered);
  assert.equal(
    verifySettlementWebhook(reorderedString, signEdBytes(reorderedString, KEY1.privateKey), {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
});

test("fuzz: corpora are deterministic — two builds give identical outcomes", () => {
  const first = buildCorpora();
  const second = buildCorpora();
  const outcomes = (corpora: { a: FuzzCase[]; b: FuzzCase[] }) => {
    const out: Array<boolean | "throw"> = [];
    for (const c of [...corpora.a, ...corpora.b]) {
      try {
        const actual = callVerifier(c.body, c.signature, c.credArg, c.strict);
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
  assert.ok(aOut.length === CORPUS_A_CASES + CORPUS_B_CASES, `only ${aOut.length} cases`);
  assert.ok(aOut.includes(true), "no accepting case in the corpus");
  assert.ok(aOut.includes(false), "no rejecting case in the corpus");
  assert.ok(aOut.includes("throw"), "no config-error case in the corpus");
});

test("fuzz: benign variants still verify", () => {
  // JSON round-trip (the persisted form) and Buffer secrets.
  const roundTripped = JSON.parse(GOLDEN_STRING) as SettlementWebhookPayload;
  assert.equal(
    verifySettlementWebhook(roundTripped, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN_HMAC.signature, Buffer.from(SECRET, "utf8")),
    true,
  );
  // keyResolver lookup for the golden keyId, and the wrong key failing.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN_ED.signature, {
      keyResolver: goodResolver,
      keyId: "key-1",
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN_ED.signature, {
      keyResolver: goodResolver,
      keyId: "key-2",
    }),
    false,
  );
  // Secret rotation: the old secret alone fails, either order with the
  // real secret passes.
  assert.equal(
    verifySettlementWebhook(GOLDEN_STRING, GOLDEN_HMAC.signature, {
      secrets: [WRONG_SECRET],
    }),
    false,
  );
  for (const secrets of [
    [SECRET, WRONG_SECRET],
    [WRONG_SECRET, SECRET],
  ]) {
    assert.equal(
      verifySettlementWebhook(GOLDEN_STRING, GOLDEN_HMAC.signature, { secrets }),
      true,
    );
  }
  // A re-signed mutation of the golden body verifies under the
  // signature-only verifier (the mutation is signature-covered, so it
  // is the writer's own payload, not a forgery).
  const mutated = clone(GOLDEN_PAYLOAD);
  mutated.deposit = 10631;
  const mutatedString = JSON.stringify(mutated);
  assert.equal(
    verifySettlementWebhook(mutatedString, signEdBytes(mutatedString, KEY1.privateKey), {
      publicKey: KEY1.publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(mutatedString, GOLDEN_ED.signature, {
      publicKey: KEY1.publicKey,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(mutatedString, signHmacBytes(mutatedString, SECRET), SECRET),
    true,
  );
});
