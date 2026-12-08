/**
 * Settlement webhook notification payload + HMAC-SHA256 signing.
 *
 * An off-chain escrow still needs to push its settlement result out to the
 * real world (accounting / bookkeeping systems listening on webhooks). This
 * module is a small, dependency-free transport helper: it derives a compact
 * notification payload from a {@link SettlementReport} and signs it with
 * HMAC-SHA256, using the same `sha256=<hex>` header convention GitHub
 * webhooks use — or, opt-in (backlog #1567), with an Ed25519 private key
 * (`ed25519=<base64>`, with the key's `keyId` sent as the `X-Key-Id`
 * header), for receivers that verify against a published public key
 * instead of a shared secret.
 *
 * Scope honesty (what this is NOT):
 * - Delivery is available via {@link deliverSettlementWebhook}: HTTP POST of
 *   the signed payload with the `X-Signature` header plus an `X-Event-Id`
 *   header and an `Idempotency-Key` header, both carrying the payload's
 *   `eventId`, a per-attempt timeout,
 *   and exponential-backoff retries on 5xx, 429, and network errors (a 429
 *   `Retry-After` hint is honored; other 4xx are not retried). Multi-endpoint
 *   fan-out is available via {@link deliverSettlementWebhookToMany}.
 * - Secret distribution is the caller's responsibility. Whoever holds the
 *   secret can forge signatures; store it like any other API credential.
 *   The same holds for the opt-in Ed25519 path (backlog #1567): the
 *   sender keeps the private key and publishes the public key (or its
 *   `keyId` → public-key mapping) to its receivers out of band. A
 *   public key is not a secret — it can be shared freely — but a
 *   receiver that resolves keys from an untrusted directory can be
 *   pointed at an attacker's key, so the mapping itself must come
 *   from a source the receiver trusts.
 * - `verifySettlementWebhook` should run over the raw request body bytes.
 *   Re-stringifying a parsed object round-trips byte-identically *if* key
 *   order is preserved, but raw bytes are the transport-safe path.
 */

import {
  createHmac,
  KeyObject,
  randomUUID,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from "node:crypto";
import type {
  PartyRole,
  SettlementOutcome,
  SettlementReport,
  SettlementReportResult,
} from "./settlementReport.js";

/**
 * Maximum length (in UTF-16 code units, i.e. `String.length`) of a
 * settlement webhook `eventId`. The default `eventId` is derived
 * deterministically from the report's settlement-evidence anchor
 * (`terminalSeq` + `terminalHash`, see {@link defaultEventId}) when
 * the report carries one, and a UUID (36 characters) only when it
 * does not, so 256 leaves orders of magnitude of headroom over any
 * honest identifier while bounding what a caller can write verbatim
 * into the signed payload, the receiver-side dedupe key, and the
 * sender-side outbox ledger (and hence into every snapshot that
 * serializes those records). The cap is enforced at the same points
 * an `eventId` can enter the system — the build
 * (`buildSettlementWebhook` / `buildSettlementWebhooks`), the dedupe
 * (`SettlementEventDedupe.checkAndRecord` and snapshot restore), and
 * the outbox (`SettlementWebhookOutbox.recordAttempt` and snapshot
 * restore) — so an oversized id can neither be signed nor smuggled
 * in through a rehydrated snapshot. It is rejected outright, never
 * silently truncated: truncation would change the deduplication key,
 * letting two distinct events collapse into one (or one event's
 * retries split into two), and a truncated id would no longer match
 * the `eventId` the sender originally issued.
 */
export const MAX_EVENT_ID_LENGTH = 256;

/** Compact machine-readable settlement notification. */
export interface SettlementWebhookPayload {
  event: "escrow.settled";
  /**
   * Unique delivery ID for this notification. Receivers MUST deduplicate on
   * `eventId`: `deliverSettlementWebhook` retries with exponential backoff,
   * so a successful retry re-POSTs a byte-different `at` but the same
   * logical event, and retries always reuse the original `eventId`. Two
   * independent settlements always get different `eventId`s. Since backlog
   * #1430 the default `eventId` is derived deterministically from the
   * report's settlement-evidence anchor (`terminalSeq` + `terminalHash`),
   * so rebuilding the same settlement re-issues the same `eventId` and a
   * receiver deduplicating on it correctly drops the rebuild instead of
   * booking the settlement twice; a report without an anchor (hand-built,
   * or built from a legacy hashless history) still gets a fresh UUID.
   */
  eventId: string;
  escrowId: string;
  /**
   * Settlement outcome, copied verbatim from the report — including
   * `"partially-released"` for a FUNDED escrow reported on one released
   * slice (the payload then carries the slice's party ledgers and the
   * still-locked remainder on the sponsor's row, exactly as the report
   * does; receivers that settle on the amount that actually left escrow
   * should read the report's `partialSettlement.released`, not the
   * payload's totals).
   */
  outcome: SettlementOutcome;
  /**
   * How a `released` settlement was reached, copied verbatim from
   * `SettlementReport.releasePath` (e.g. `"VERIFY_PASS → RELEASE"` for the
   * normal path, `"DISPUTE → ARBITRATE_RELEASE"` for an arbitration
   * release). Present only when the outcome is `released` and the report
   * carries a path; `refunded`/`expired` payloads omit the key entirely
   * (never `releasePath: undefined` on the wire). Receivers can route on
   * it — e.g. send arbitration settlements to manual review — without
   * re-querying the settlement report. Covered by the signature like
   * every other field, so tampering with it fails verification.
   */
  releasePath?: string;
  /** Locked deposit total (same `deposit.deposit` the report accounts for). */
  deposit: number;
  /**
   * ISO 4217 alpha-3 currency code copied verbatim from
   * `SettlementReport.currency`, when the report carries one. Present
   * only then: currency-less reports keep the legacy payload shape
   * exactly. It sits after `deposit` in the canonical key order and is
   * covered by the signature, so changing it (or stripping it) fails
   * verification. A label only — no conversion is performed anywhere.
   */
  currency?: string;
  parties: Array<{ party: PartyRole; inflow: number; outflow: number; net: number }>;
  /** ISO-8601 timestamp of when the payload was built. */
  at: string;
}

/**
 * A signed settlement webhook: payload + signature.
 *
 * The signature carries its scheme as a prefix: `sha256=<hex>` for
 * the default HMAC-SHA256 path, `ed25519=<base64>` for the opt-in
 * Ed25519 public-key path (backlog #1567). `keyId` is present only on
 * the Ed25519 path: it names the signing key (the same value
 * `deliverSettlementWebhook` sends as the `X-Key-Id` header), so the
 * receiver can resolve the right public key before verifying.
 */
export interface SettlementWebhook {
  payload: SettlementWebhookPayload;
  /**
   * `sha256=<hex>` (HMAC) or `ed25519=<base64>` (Ed25519) — the same
   * shape as the `X-Hub-Signature-256` header on the HMAC path.
   */
  signature: string;
  /**
   * Signing-key identifier, Ed25519 path only. Omitted on the HMAC
   * path (a shared secret has no key to name). A receiver that
   * verifies through a `keyId` → key resolver reads this value from
   * the `X-Key-Id` header instead — the header and this field always
   * carry the same value for one webhook.
   */
  keyId?: string;
}

/**
 * Opt-in Ed25519 signing key for {@link buildSettlementWebhook}
 * (backlog #1567): the public-key alternative to the shared HMAC
 * secret. The sender signs with the private key and publishes the
 * public key (or its `keyId` → public-key mapping) to its receivers
 * out of band — key distribution is the caller's responsibility,
 * exactly as HMAC secret distribution is (see the module docs).
 * A receiver verifies with `VerifyWebhookOptions.publicKey`
 * (single key) or `keyResolver` (per-`keyId` lookup).
 */
export interface SettlementWebhookSigningKey {
  /**
   * Key identifier, sent as the `X-Key-Id` header on delivery and
   * returned on the built webhook. Must be a non-empty string.
   */
  keyId: string;
  /** Ed25519 private key (`KeyObject`, `type: "private"`). */
  privateKey: KeyObject;
}

/**
 * Options for {@link buildSettlementWebhook}.
 *
 * Unknown option keys fail closed (#1272, see
 * `BUILD_WEBHOOK_OPTION_FIELDS`): a typo'd `secrett` throws
 * `cannot build settlement webhook: unknown option "secrett"` before
 * the secret is read — previously the misspelled secret fell through
 * to `assertSecret` and surfaced as a bare `TypeError` on
 * `undefined.length` — and a typo'd `eventId` never silently falls
 * back to a random UUID.
 */
export interface BuildWebhookOptions {
  /**
   * HMAC secret; must not be empty (empty string / zero-length buffer throws).
   * Exactly one of `secret` and `signingKey` must be present (backlog
   * #1567): passing both, or neither, is a configuration error.
   */
  secret?: string | Buffer;
  /**
   * Opt-in Ed25519 signing key (backlog #1567). When present, the
   * webhook is signed with `crypto.sign(null, body, privateKey)` and
   * the signature is `ed25519=<base64>` (raw 64-byte signature,
   * base64-encoded), the built webhook carries the key's `keyId`,
   * and `secret` must be absent — the two signing paths are mutually
   * exclusive. When absent, the HMAC-SHA256 path is used exactly as
   * before (the `secret` is then required). The private key is never
   * copied into the payload or the webhook: only the `keyId` travels,
   * and the public key reaches receivers out of band.
   */
  signingKey?: SettlementWebhookSigningKey;
  /**
   * Payload `at` timestamp. Defaults to the real clock; inject a fixed
   * value in tests to make signatures deterministic.
   */
  now?: Date | string;
  /**
   * Payload `eventId`. Defaults to a deterministic id derived from the
   * report's settlement-evidence anchor — `settlement-<escrowId>-
   * <terminalSeq>-<first 12 hex of terminalHash>` (see
   * {@link defaultEventId}) — so rebuilding the same settlement
   * re-issues the same `eventId`; a report without an anchor falls
   * back to `crypto.randomUUID()`. Inject a fixed value in tests to
   * make signatures deterministic, or to override the derived id.
   * Must be a non-empty string when provided, and no longer than
   * {@link MAX_EVENT_ID_LENGTH} characters.
   */
  eventId?: string;
}

/**
 * Options for secret-rotation-aware webhook verification.
 *
 * During a secret rotation window the receiver must accept signatures made
 * with either the old or the new secret; pass both as `secrets`. The first
 * candidate whose HMAC matches wins, so the array order is only a
 * performance preference (put the newest secret first), never a security
 * one — any match authenticates, and all-mismatch fails closed.
 *
 * Unknown option keys fail closed (#1262, see
 * `VERIFY_WEBHOOK_OPTION_FIELDS`): a typo'd `maxAge` would otherwise be
 * silently dropped, leaving the caller believing a freshness window was
 * on while verification ran signature-only. An unknown key throws
 * `cannot verify settlement webhook: unknown option "<key>"` after the
 * `secrets` non-empty check and before any other field is read or the
 * signature is compared. The string/Buffer single-secret overload has no
 * keys to scan and is unaffected.
 */
export interface VerifyWebhookOptions {
  /**
   * Candidate HMAC secrets; must be a non-empty array of non-empty secrets.
   * Required unless an Ed25519 credential is given instead (`publicKey`
   * or `keyResolver`, backlog #1567): an options form carrying neither a
   * secret list nor a public-key credential throws the same
   * `secrets must be a non-empty array` configuration error as before.
   *
   * Dual credentials (backlog #1579): `secrets` composes with one
   * Ed25519 shape — `{ secrets, publicKey }` or
   * `{ secrets, keyResolver, keyId }` — for an HMAC → Ed25519
   * migration window, so a receiver can accept either scheme in a
   * single call. The single-secret overload (a bare string/Buffer
   * third argument) does not compose: it carries no option in which
   * an Ed25519 shape could ride.
   */
  secrets?: (string | Buffer)[];
  /**
   * Maximum age of the payload in milliseconds, measured from `payload.at`
   * to `now`. When set, a payload whose signature verifies but whose `at`
   * timestamp is older than this window returns `false` (fail-closed): this
   * rejects replays of legitimately-signed old notifications (a signed
   * payload from a year ago would otherwise verify forever — a signature
   * has no expiry on its own). Leave unset (the default) for
   * signature-only verification (the pre-freshness-check behavior).
   * Must be a finite non-negative number; illegal values throw a caller
   * configuration error. Note the boundary is inclusive: an age exactly
   * equal to `maxAgeMs` still passes (`now - at > maxAgeMs` fails).
   * Future timestamps are not bounded by this field (a negative age
   * always passes); bound them separately with `maxFutureSkewMs`.
   */
  maxAgeMs?: number;
  /**
   * Maximum clock skew into the future tolerated for the payload, in
   * milliseconds, measured from `now` to `payload.at`. When set, a payload
   * whose signature verifies but whose `at` lies further in the future
   * than this window returns `false` (fail-closed): a legitimately-signed
   * payload issued far into the future would otherwise gain a
   * near-unbounded replay window under a `maxAgeMs`-only check, and a
   * sender clock set wrong (or fast) would leave the receiver with no
   * defense. Leave unset (the default) for the legacy behavior, in which
   * future timestamps pass however far ahead they lie. Must be a finite
   * non-negative number; illegal values throw a caller configuration
   * error, with the same style as `maxAgeMs`. The boundary is inclusive:
   * a future skew exactly equal to `maxFutureSkewMs` still passes
   * (`at - now > maxFutureSkewMs` fails). Together, `maxAgeMs` and
   * `maxFutureSkewMs` form a two-sided freshness window; neither replaces
   * deduplication on `eventId`.
   */
  maxFutureSkewMs?: number;
  /**
   * Require the payload to carry a non-empty `eventId` (opt-in). When
   * `true`, a payload whose signature verifies but whose `eventId` is
   * missing, not a string, or an empty string returns `false`
   * (fail-closed): a receiver that deduplicates on `eventId`
   * (`SettlementEventDedupe`) has no key to deduplicate on otherwise,
   * and a signed-but-keyless notification would silently defeat replay
   * detection. A string body that does not parse as JSON fails the
   * same way, never throws. The check runs only after the signature
   * matches, so a forged signature still fails on the signature
   * comparison and never reaches this gate. Defaults to `false`
   * (legacy behavior: a keyless payload verifies on its signature
   * alone).
   */
  requireEventId?: boolean;
  /**
   * "Now" for the freshness check, as epoch milliseconds. Defaults to
   * `Date.now()`; inject a fixed value in tests for determinism.
   */
  now?: number;
  /**
   * Opt-in Ed25519 public key for the public-key verification path
   * (backlog #1567): a single `KeyObject` holding an Ed25519 *public*
   * key, used when the signature is `ed25519=<base64>`. Mutually
   * exclusive with `keyResolver` (a single key needs no lookup), but
   * composable with `secrets` as the dual-credential migration shape
   * `{ secrets, publicKey }` (backlog #1579). A non-KeyObject value,
   * or a key that is not an Ed25519 public key, is a caller
   * configuration error and throws. The key is never logged or
   * serialized anywhere.
   */
  publicKey?: KeyObject;
  /**
   * Opt-in per-`keyId` public-key resolver for the Ed25519 path
   * (backlog #1567): called with the `keyId` from the `X-Key-Id`
   * header (passed as `opts.keyId`) and must return the Ed25519
   * public key for that id, or `undefined` when the id is unknown —
   * an unknown id fails closed as `false`, never throws. The
   * resolver's return value is validated the same way as
   * `publicKey` (a non-KeyObject or non-Ed25519-public return fails
   * closed as `false`, because the resolver is untrusted input, not
   * caller configuration — unlike `publicKey` itself, which throws).
   * Mutually exclusive with `publicKey`, but composable with
   * `secrets` as the dual-credential migration shape
   * `{ secrets, keyResolver, keyId }` (backlog #1579). A non-function
   * value is a caller configuration error and throws.
   */
  keyResolver?: (keyId: string) => KeyObject | undefined;
  /**
   * The `keyId` the sender published for this webhook (the value of
   * its `X-Key-Id` header, or the built webhook's `keyId` field).
   * Only meaningful with `keyResolver`: the resolver is called with
   * this id. Present without a resolver it is a caller configuration
   * error and throws (there is nothing to look it up in) — except
   * when combined with `publicKey` and `expectedKeyId` (backlog
   * #1619): then it is the observed header value the binding below
   * is checked against, and the single key needs no lookup.
   * Present but not a non-empty string it throws the same way. Absent with
   * a resolver, verification fails closed as `false` — a webhook
   * that arrived without a key id has nothing to look up. With
   * `publicKey` there is exactly one key, so no id is needed
   * unless the caller also pins `expectedKeyId`.
   */
  keyId?: string;
  /**
   * Opt-in expected signing-key id for the Ed25519 path (backlog
   * #1619, mirroring dataquest #1618): pin the one `keyId` this
   * receiver accepts. After the signature matches, the webhook's
   * `keyId` (the `X-Key-Id` header value, passed as `opts.keyId`)
   * must equal this value, or verification returns `false` — a
   * signature that verifies under a different registered key (key
   * confusion: the resolver happily returns another key the sender
   * also holds) is still rejected. A missing `keyId` with this
   * option set fails closed the same way: a webhook that arrived
   * without an id cannot be shown to be the pinned key. Only the
   * Ed25519 path is bound — an HMAC signature has no key id to
   * bind, so `expectedKeyId` leaves the HMAC path untouched (a
   * `sha256=` signature still verifies on its secret alone). With
   * the `publicKey` single-key shape the caller passes the observed
   * header value as `keyId` alongside this option; with
   * `keyResolver` the id is already there, since the resolver is
   * called with it. Must be a non-empty string when present, else
   * a caller configuration error throws.
   * `verifySettlementWebhookStrict` passes it through unchanged.
   */
  expectedKeyId?: string;
}

function assertSecret(secret: unknown): void {
  if (typeof secret !== "string" && !Buffer.isBuffer(secret)) {
    throw new Error(
      "cannot build settlement webhook: signing secret must be a string or Buffer",
    );
  }
  if (secret.length === 0) {
    throw new Error(
      "cannot build settlement webhook: signing secret must not be empty",
    );
  }
}

/**
 * Shared Ed25519 public-key shape predicate (backlog #1567, mirrors
 * dataquest `settlementWebhook.ts` #1547): a `KeyObject` holding an
 * Ed25519 *public* key. Used by the verify path for both the
 * caller-supplied `publicKey` (which throws on a bad shape — caller
 * configuration) and the resolver's return value (which fails closed
 * as `false` — untrusted input).
 */
function isEd25519PublicKey(key: unknown): key is KeyObject {
  return (
    key instanceof KeyObject &&
    key.type === "public" &&
    key.asymmetricKeyType === "ed25519"
  );
}

/**
 * Shape guard for the caller-supplied `publicKey` option
 * (backlog #1567): a non-KeyObject value, a private key, or an
 * RSA/EC key is a caller bug and throws a configuration error
 * naming the option, before any verification work — the mirror of
 * `assertSigningKey` on the build side.
 */
function assertEd25519PublicKey(key: unknown, caller: string): void {
  if (!isEd25519PublicKey(key)) {
    throw new Error(
      `${caller}: publicKey must be an Ed25519 public key (KeyObject)`,
    );
  }
}

/**
 * Resolve the Ed25519 public key for one verification (backlog
 * #1567): the caller-supplied `publicKey` directly, or the
 * `keyResolver` called with the `keyId` from the `X-Key-Id` header.
 * Returns `undefined` — fail-closed, never throws — when there is
 * nothing to look up (no `keyId` for a resolver), the id is unknown
 * (the resolver returns `undefined`), or the resolver returns a
 * value that is not an Ed25519 public key: the resolver is untrusted
 * input, so its bad return is a verification failure, not a caller
 * configuration error. A resolver that itself throws is treated the
 * same way — verification fails, the exception never escapes, so a
 * hostile or buggy resolver cannot turn verification into an
 * unhandled exception (the same fail-closed rule as a malformed
 * signature).
 */
function resolveEd25519PublicKey(
  publicKey: KeyObject | undefined,
  keyResolver: ((keyId: string) => KeyObject | undefined) | undefined,
  keyId: string | undefined,
): KeyObject | undefined {
  if (publicKey !== undefined) return publicKey;
  if (keyResolver === undefined || keyId === undefined) return undefined;
  let resolved: KeyObject | undefined;
  try {
    resolved = keyResolver(keyId);
  } catch {
    return undefined;
  }
  return isEd25519PublicKey(resolved) ? resolved : undefined;
}

/**
 * Shape guard for the opt-in Ed25519 signing key (backlog #1567,
 * mirroring the `quorum.ts` `signerPublicKeys` validation caliber):
 * the key must be an object with a non-empty string `keyId` and a
 * `KeyObject` holding an Ed25519 *private* key — anything else (a
 * public key, an RSA/EC key, a non-KeyObject value) is a caller bug
 * and throws a configuration error naming the field, before any
 * signing work. Without this guard a public key dies inside
 * `crypto.sign` as a bare `TypeError`, and an RSA key would sign
 * with the wrong algorithm while the `ed25519=` prefix claims
 * otherwise.
 */
function assertSigningKey(
  signingKey: unknown,
): asserts signingKey is SettlementWebhookSigningKey {
  if (
    signingKey === null ||
    typeof signingKey !== "object" ||
    Array.isArray(signingKey)
  ) {
    throw new Error(
      "cannot build settlement webhook: signingKey must be an object",
    );
  }
  const key = signingKey as Partial<SettlementWebhookSigningKey>;
  if (typeof key.keyId !== "string" || key.keyId.length === 0) {
    throw new Error(
      "cannot build settlement webhook: signingKey.keyId must be a non-empty string",
    );
  }
  if (!(key.privateKey instanceof KeyObject)) {
    throw new Error(
      "cannot build settlement webhook: signingKey.privateKey must be a KeyObject",
    );
  }
  if (
    key.privateKey.type !== "private" ||
    key.privateKey.asymmetricKeyType !== "ed25519"
  ) {
    throw new Error(
      "cannot build settlement webhook: signingKey.privateKey must be an Ed25519 private key",
    );
  }
}

/**
 * Sign one canonical webhook body on exactly one path (backlog
 * #1567): the Ed25519 path returns `ed25519=<base64>` plus the key's
 * `keyId`; the HMAC path returns `sha256=<hex>`. Callers enforce the
 * mutual exclusion before calling — a `signingKey` wins over a
 * `secret` here only because the callers never pass both.
 */
function signWebhookBody(
  body: string,
  secret: string | Buffer | undefined,
  signingKey: SettlementWebhookSigningKey | undefined,
): { signature: string; keyId?: string } {
  if (signingKey !== undefined) {
    // Ed25519 path: the signature is the raw 64-byte Ed25519
    // signature, base64-encoded, over exactly the same canonical
    // bytes the HMAC path signs — so a receiver can verify either
    // scheme over the same body, and the payload itself is
    // scheme-independent. `crypto.sign` with a validated Ed25519
    // private key cannot throw on these inputs.
    return {
      signature:
        "ed25519=" +
        cryptoSign(
          null,
          Buffer.from(body, "utf8"),
          signingKey.privateKey,
        ).toString("base64"),
      keyId: signingKey.keyId,
    };
  }
  return { signature: sign(body, secret as string | Buffer) };
}

/** Allowlist of `BuildWebhookOptions` keys (#1272). */
const BUILD_WEBHOOK_OPTION_FIELDS = new Set([
  "secret",
  "signingKey",
  "now",
  "eventId",
]);
/** Allowlist of `SignedSnapshotExportOptions` keys (#1284). */
const SIGNED_SNAPSHOT_EXPORT_OPTION_FIELDS = new Set([
  "expiresAt",
  "maxAgeMs",
  "now",
]);
/** Allowlist of `BuildSettlementWebhooksOptions` keys (#1272). */
const BUILD_SETTLEMENT_WEBHOOKS_OPTION_FIELDS = new Set([
  "secret",
  "signingKey",
  "now",
  "eventIdFactory",
]);

/**
 * Shared unknown-option scan for the build and delivery entry points
 * (#1272, #1275): a typo'd key is a caller bug and must be reported as
 * itself, never silently dropped. A non-object options value (a missing
 * options argument, a string, …) has no keys to scan and falls through
 * to the caller's own validation, which reports the missing value as a
 * configuration error instead of a bare `TypeError`.
 */
function assertNoUnknownOptions(
  options: unknown,
  fields: ReadonlySet<string>,
  caller: string,
): void {
  if (options === null || typeof options !== "object") return;
  for (const key of Object.keys(options)) {
    if (!fields.has(key)) {
      throw new Error(`${caller}: unknown option "${key}"`);
    }
  }
}

function canonicalJson(payload: SettlementWebhookPayload): string {
  // The payload object is constructed below with a fixed literal key order,
  // so JSON.stringify is deterministic. Receivers must verify over the raw
  // body bytes (the `string` overload); the object overload exists only as a
  // convenience for tests and in-process checks.
  return JSON.stringify(payload);
}

function sign(body: string, secret: string | Buffer): string {
  return "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

/**
 * Validate the shape of a report before any webhook is signed from it
 * (backlog #1329). A hand-built report is untrusted input: until now
 * `buildPayload` dereferenced `report.currency`, `report.deposit.deposit`,
 * `report.parties.map(...)`, and `report.outcome` with no shape checks, so
 * a malformed report either crashed the signer with a bare `TypeError`
 * (`null`, `{}`, a non-array `parties`) or — worse — was signed anyway
 * with a missing deposit, a `null` deposit, or a meaningless outcome,
 * producing a webhook whose signature verifies but whose figures are
 * nonsense. Every failure here is a `cannot build settlement webhook: …`
 * configuration error, never a bare `TypeError`, and nothing is signed.
 * The outcome set is the full `SettlementOutcome` union: a
 * `"partially-released"` report is a real report `buildSettlementReport`
 * can mint and the payload documents verbatim (see
 * `SettlementWebhookPayload.outcome`), so it is accepted here — the
 * backlog item's three-value list omits it, and rejecting it would break
 * the library's own partial-release webhook flow.
 */
function assertSettlementReportShape(report: SettlementReport): void {
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    throw new Error(
      "cannot build settlement webhook: report must be an object",
    );
  }
  // Mirror the report builder's identity rule (#1091): a non-empty
  // string. Checked first so every message below can safely interpolate
  // `escrowId`.
  if (typeof report.escrowId !== "string" || report.escrowId.length === 0) {
    throw new Error(
      "cannot build settlement webhook: escrowId must be a non-empty string",
    );
  }
  const escrowId = report.escrowId;
  const validOutcomes: readonly string[] = [
    "released",
    "refunded",
    "expired",
    "split",
    "partially-released",
  ];
  if (
    typeof report.outcome !== "string" ||
    !validOutcomes.includes(report.outcome)
  ) {
    const shown =
      typeof report.outcome === "string"
        ? JSON.stringify(report.outcome)
        : String(report.outcome);
    throw new Error(
      `cannot build settlement webhook: invalid settlement outcome for ${escrowId}: ${shown} must be one of "released", "refunded", "expired", "split", "partially-released"`,
    );
  }
  if (
    report.deposit === null ||
    typeof report.deposit !== "object" ||
    Array.isArray(report.deposit)
  ) {
    throw new Error(
      `cannot build settlement webhook: 'deposit' must be an object for ${escrowId}`,
    );
  }
  if (
    typeof report.deposit.deposit !== "number" ||
    !Number.isFinite(report.deposit.deposit) ||
    report.deposit.deposit < 0
  ) {
    throw new Error(
      `cannot build settlement webhook: 'deposit.deposit' must be a finite non-negative number for ${escrowId}, got ${String(report.deposit.deposit)}`,
    );
  }
  if (!Array.isArray(report.parties)) {
    throw new Error(
      `cannot build settlement webhook: 'parties' must be an array for ${escrowId}`,
    );
  }
  for (let i = 0; i < report.parties.length; i++) {
    const party = report.parties[i];
    if (party === null || typeof party !== "object" || Array.isArray(party)) {
      throw new Error(
        `cannot build settlement webhook: parties[${i}] must be an object for ${escrowId}`,
      );
    }
    for (const field of ["inflow", "outflow", "net"] as const) {
      const value = party[field];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(
          `cannot build settlement webhook: parties[${i}].${field} must be a finite number for ${escrowId}, got ${String(value)}`,
        );
      }
    }
  }
  // Settlement-evidence anchor (backlog #1430): the pair is
  // all-or-nothing — a report carrying exactly one half names an audit
  // tip it cannot identify, so it is malformed here exactly as in
  // `assertReportShape` (settlementReport.ts). This runs before any
  // signing, so a half-anchor can neither ship nor silently fall back
  // to a random UUID (which would re-open the double-booking hole).
  if (
    (report.terminalSeq === undefined) !== (report.terminalHash === undefined)
  ) {
    throw new Error(
      `cannot build settlement webhook: 'terminalSeq' and 'terminalHash' must appear together when present for ${escrowId}`,
    );
  }
  if (
    report.terminalSeq !== undefined &&
    (typeof report.terminalSeq !== "number" ||
      !Number.isSafeInteger(report.terminalSeq) ||
      report.terminalSeq < 0)
  ) {
    throw new Error(
      `cannot build settlement webhook: 'terminalSeq' must be a non-negative integer when present for ${escrowId}`,
    );
  }
  if (
    report.terminalHash !== undefined &&
    (typeof report.terminalHash !== "string" || report.terminalHash.length === 0)
  ) {
    throw new Error(
      `cannot build settlement webhook: 'terminalHash' must be a non-empty string when present for ${escrowId}`,
    );
  }
}

/**
 * Default `eventId` for a report (backlog #1430): when the report
 * carries its settlement-evidence anchor (`terminalSeq` +
 * `terminalHash`, stamped by `buildSettlementReport` from the audit
 * chain tip), the id is derived deterministically from it —
 * `settlement-<escrowId>-<terminalSeq>-<first 12 hex of terminalHash>`
 * — so rebuilding the same settlement re-issues the same `eventId`
 * and a receiver deduplicating on `eventId` correctly drops the
 * rebuild instead of booking the settlement twice. A report without
 * an anchor (hand-built, or built from a legacy hashless history)
 * keeps the previous behavior: a fresh `crypto.randomUUID()`.
 *
 * The derived id is still bounded by {@link MAX_EVENT_ID_LENGTH}: an
 * escrowId so long the derived id would overflow it throws instead
 * of silently falling back to a UUID (which would re-open the
 * double-booking hole for exactly those escrows) — pass an explicit
 * short `eventId` for such a report. A half-anchor never reaches
 * here: `assertSettlementReportShape` rejects it first.
 */
function defaultEventId(report: SettlementReport): string {
  if (report.terminalSeq === undefined || report.terminalHash === undefined) {
    return randomUUID();
  }
  const eventId = `settlement-${report.escrowId}-${report.terminalSeq}-${report.terminalHash.slice(0, 12)}`;
  if (eventId.length > MAX_EVENT_ID_LENGTH) {
    throw new Error(
      `cannot build settlement webhook: derived eventId for ${report.escrowId} is ${eventId.length} characters, over the ${MAX_EVENT_ID_LENGTH}-character limit — pass an explicit short 'eventId'`,
    );
  }
  return eventId;
}

/**
 * Build the (unsigned) payload body for a report. Shared by
 * {@link buildSettlementWebhook} and the fan-out delivery, which builds
 * the body exactly once and signs that same body per endpoint.
 * Validation messages match `buildSettlementWebhook`'s historical ones.
 */
function buildPayload(
  report: SettlementReport,
  options: { now?: Date | string; eventId?: string },
): SettlementWebhookPayload {
  // Shape first (#1329): the `now`/`eventId`/currency checks below all
  // read `report.escrowId` into their messages, so a malformed report
  // must fail here rather than surfacing as a bare TypeError there.
  assertSettlementReportShape(report);
  const when = options.now === undefined ? new Date() : new Date(options.now);
  if (Number.isNaN(when.getTime())) {
    throw new Error(
      `cannot build settlement webhook: invalid 'now' timestamp for ${report.escrowId}`,
    );
  }
  const at = when.toISOString();

  if (options.eventId !== undefined && (typeof options.eventId !== "string" || options.eventId.length === 0)) {
    throw new Error(
      `cannot build settlement webhook: 'eventId' must be a non-empty string for ${report.escrowId}`,
    );
  }
  if (
    options.eventId !== undefined &&
    options.eventId.length > MAX_EVENT_ID_LENGTH
  ) {
    throw new Error(
      `cannot build settlement webhook: 'eventId' must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${options.eventId.length} for ${report.escrowId}`,
    );
  }
  const eventId = options.eventId ?? defaultEventId(report);

  // Same currency rule as the report builder (mirrored here so a
  // hand-built report carrying a mistyped code can never be signed and
  // shipped): three uppercase letters, or the key absent. Reports built
  // by buildSettlementReport already passed this check, so this only
  // fires for caller-assembled reports.
  if (
    report.currency !== undefined &&
    (typeof report.currency !== "string" || !/^[A-Z]{3}$/.test(report.currency))
  ) {
    const shown =
      typeof report.currency === "string"
        ? JSON.stringify(report.currency)
        : String(report.currency);
    throw new Error(
      `cannot build settlement webhook: invalid settlement currency for ${report.escrowId}: ${shown} must be a 3-letter uppercase ISO 4217 code (e.g. "USD")`,
    );
  }

  const payload: SettlementWebhookPayload = {
    event: "escrow.settled",
    eventId,
    escrowId: report.escrowId,
    outcome: report.outcome,
    // Fixed canonical key order: `releasePath` sits between `outcome` and
    // `deposit`, and the key is written only for a released report that
    // carries a path — refunded/expired payloads keep their legacy shape.
    ...(report.outcome === "released" && report.releasePath
      ? { releasePath: report.releasePath }
      : {}),
    deposit: report.deposit.deposit,
    // Same omission rule as releasePath: a currency-less report keeps
    // the legacy payload shape, so pinned field-set tests for legacy
    // payloads stay exact.
    ...(report.currency !== undefined ? { currency: report.currency } : {}),
    parties: report.parties.map((p) => ({
      party: p.party,
      inflow: p.inflow,
      outflow: p.outflow,
      net: p.net,
    })),
    at,
  };
  return payload;
}

/**
 * Build the signed settlement webhook for a settled escrow.
 *
 * Two signing paths, mutually exclusive (backlog #1567): the default
 * HMAC-SHA256 path signs with `options.secret` and produces
 * `sha256=<hex>`; the opt-in Ed25519 path signs with
 * `options.signingKey` and produces `ed25519=<base64>` plus the key's
 * `keyId` on the returned webhook. Passing both a secret and a
 * `signingKey` throws a configuration error, and passing neither
 * throws too (there is nothing to sign with).
 *
 * Every figure in the payload is derived from the report (which itself is
 * derived from the append-only audit history): nothing is invented here.
 * The default `eventId` is likewise derived, not random: when the report
 * carries its settlement-evidence anchor (`terminalSeq` +
 * `terminalHash`), the id is
 * `settlement-<escrowId>-<terminalSeq>-<first 12 hex of terminalHash>`
 * (backlog #1430), so rebuilding the same settlement re-issues the same
 * `eventId` and a receiver deduplicating on it drops the rebuild; a
 * report without an anchor falls back to `crypto.randomUUID()`, and an
 * explicit `eventId` always overrides. Throws when the secret is empty,
 * `now` is not a valid timestamp, or an injected `eventId` is not a
 * non-empty string no longer than {@link MAX_EVENT_ID_LENGTH}
 * characters. A missing or non-string/Buffer secret throws a
 * configuration error, never a bare `TypeError`, and an unknown option
 * key throws
 * `cannot build settlement webhook: unknown option "<key>"` before the
 * secret is read (#1272). A malformed report — not an object, a missing
 * or empty `escrowId`, an outcome outside the `SettlementOutcome` union,
 * a missing/non-object `deposit` or a non-finite/negative
 * `deposit.deposit`, a non-array `parties`, or a party entry that is not
 * an object or carries a non-finite `inflow`/`outflow`/`net` — likewise
 * throws a `cannot build settlement webhook: …` configuration error
 * before anything is signed (#1329), so a hand-built report can neither
 * crash the signer with a bare `TypeError` nor ship a signed webhook
 * whose figures are nonsense.
 */
export function buildSettlementWebhook(
  report: SettlementReport,
  options: BuildWebhookOptions,
): SettlementWebhook {
  // Unknown option keys fail closed (#1272, see
  // BUILD_WEBHOOK_OPTION_FIELDS), checked before the secret is read: a
  // typo'd `secrett` would otherwise fall through to assertSecret and
  // surface as a bare TypeError on `undefined.length`, and a typo'd
  // `eventId` would silently fall back to a random UUID.
  assertNoUnknownOptions(
    options,
    BUILD_WEBHOOK_OPTION_FIELDS,
    "cannot build settlement webhook",
  );
  // Signing-path selection (backlog #1567): exactly one of the HMAC
  // secret and the Ed25519 signing key must be present. A caller
  // that passes both has not chosen a path, and a caller that passes
  // neither has nothing to sign with — both are configuration errors
  // reported before any signing work, mirroring the verify side's
  // secret/secrets mutual-exclusion rule.
  const secret = options?.secret;
  const signingKey = options?.signingKey;
  if (signingKey !== undefined) {
    if (secret !== undefined) {
      throw new Error(
        "cannot build settlement webhook: pass either 'secret' or 'signingKey', not both",
      );
    }
    assertSigningKey(signingKey);
  } else {
    assertSecret(secret);
  }
  const payload = buildPayload(report, options);
  const signed = signWebhookBody(canonicalJson(payload), secret, signingKey);
  return { payload, signature: signed.signature, ...(signed.keyId !== undefined ? { keyId: signed.keyId } : {}) };
}

/** Options for {@link buildSettlementWebhooks}.
 *
 * Unknown option keys fail closed (#1272, see
 * `BUILD_SETTLEMENT_WEBHOOKS_OPTION_FIELDS`): a typo'd
 * `eventIdFactor` throws
 * `cannot build settlement webhooks: unknown option "eventIdFactor"`
 * before any report is attempted — previously it silently fell back
 * to the default `randomUUID` factory, so per-report `eventId`s were
 * no longer the deterministic values the caller injected.
 */
export interface BuildSettlementWebhooksOptions {
  /**
   * HMAC secret shared by every webhook in the batch; must not be empty.
   * Exactly one of `secret` and `signingKey` must be present (backlog
   * #1567): passing both, or neither, is a call-level configuration
   * error that throws for the whole batch.
   */
  secret?: string | Buffer;
  /**
   * Per-batch pass-through of
   * {@link BuildWebhookOptions.signingKey} (backlog #1567): when
   * present, every webhook in the batch is Ed25519-signed under this
   * one key (the `secret` must then be absent), and each built
   * webhook carries the same `keyId`. When absent, the batch uses the
   * HMAC path exactly as before.
   */
  signingKey?: SettlementWebhookSigningKey;
  /**
   * Payload `at` timestamp shared by every webhook in the batch.
   * Resolved once per call (defaults to the real clock at call time,
   * passed through to each single build) so a batch is a coherent
   * snapshot point, not N builds with drifting timestamps. An invalid
   * value is a call-level configuration error and throws for the whole
   * batch, exactly as an empty secret does.
   */
  now?: Date | string;
  /**
   * Generation strategy for per-report `eventId`s: called once per
   * report, in input order, and its return value becomes that report's
   * `eventId`. Defaults to `crypto.randomUUID()` per report. This is
   * deliberately a factory, not a fixed string like the single build's
   * `eventId`: every settlement in the batch is a DISTINCT event, so a
   * batch must never reuse one `eventId` across reports, or receivers
   * deduplicating on `eventId` would drop all but the first settlement
   * as apparent duplicates. The batch default stays per-report random
   * even though the single build's default is deterministic (backlog
   * #1430): the factory supplies each id, so the single-build
   * derivation never runs here, and two builds of the same batch mint
   * fresh ids per entry — rebuild a single report with
   * {@link buildSettlementWebhook} when the caller needs the same
   * `eventId` re-issued. A factory that returns a non-string or
   * empty value — or one longer than {@link MAX_EVENT_ID_LENGTH}
   * characters — fails only that report (the single-build validation
   * runs per report); a non-function value is a call-level
   * configuration error and throws. A factory that returns an `eventId`
   * already issued earlier in the same batch is caught here, not by
   * the receiver: that later report fails as `{ escrowId, error }`
   * with a `duplicate eventId` message, is never signed, and does not
   * block later reports (see the `eventId` semantics paragraph on
   * {@link buildSettlementWebhooks}).
   */
  eventIdFactory?: () => string;
}

/**
 * Per-escrow outcome of {@link buildSettlementWebhooks}: exactly one of
 * `webhook` / `error` is set (the {@link SettlementReportResult} shape).
 */
export type BuildSettlementWebhooksResult =
  | { escrowId: string; webhook: SettlementWebhook; error?: undefined }
  | { escrowId: string; webhook?: undefined; error: string };

/**
 * Batch settlement webhook building: build one signed webhook per
 * report from the {@link SettlementReportResult} list that
 * `buildSettlementReports` returns — pipe its output straight in, no
 * hand-written loop and no pre-filtering of the success entries:
 *
 * ```ts
 * const results = buildSettlementReports(inputsList);
 * const webhooks = buildSettlementWebhooks(results, { secret });
 * ```
 *
 * This exists because a hand-written loop over
 * {@link buildSettlementWebhook} has the same trap the other batch
 * wrappers fixed: the single-report function throws on the first bad
 * report, aborting the whole batch and leaving the caller to
 * re-implement per-item isolation. Here each entry is attempted
 * independently: an entry that already carries an `error` from
 * `buildSettlementReports` (no report was produced) is forwarded as
 * `{ escrowId, error }` with its original message, a structurally
 * broken report fails as `{ escrowId, error }` with the caught error's
 * message, and neither blocks later entries. The result has one entry
 * per input, in input order, each carrying that entry's `escrowId`.
 *
 * Call-level configuration errors DO throw before any report is
 * attempted — those are caller bugs, not per-report outcomes: a
 * non-array input, a missing/empty secret, an invalid shared `now`,
 * a non-function `eventIdFactory`, or an unknown option key (#1272).
 *
 * `eventId` semantics: one DISTINCT `eventId` per report (see
 * {@link BuildSettlementWebhooksOptions.eventIdFactory}); the shared
 * elements are the generation strategy, the secret, and the `now`
 * timestamp, never the value. Each built webhook verifies under the
 * batch secret exactly as a single build does. Note the single build's
 * deterministic default (backlog #1430) does not apply here: the
 * batch mints each id through the factory (default
 * `crypto.randomUUID()` per report), so rebuilding the same batch
 * re-issues fresh ids — a receiver deduplicating on `eventId` treats
 * a rebuilt batch as new settlements, while a single report rebuilt
 * with {@link buildSettlementWebhook} re-issues its derived id and
 * is correctly dropped as a duplicate.
 *
 * Duplicate detection: the batch keeps the set of `eventId`s it has
 * already issued (successfully signed) in this call. When the factory
 * returns an `eventId` already in that set, that report is NOT signed
 * and instead fails as `{ escrowId, error }` with
 * `duplicate eventId "<id>" in batch: eventIds must be unique within
 * a batch`, and later reports are still attempted — the per-item
 * isolation above applies to duplicates too. Only issued ids are
 * recorded: a report whose build fails (a non-string/empty/overlong factory
 * value, a structurally broken report) never claims its `eventId`, so
 * a later report may legitimately reuse that value. Forwarded error
 * entries from `buildSettlementReports` never call the factory, so
 * they consume no `eventId` and cannot mask a later duplicate.
 *
 * One exception to per-item isolation: a repeated `escrowId` aborts
 * the whole batch, exactly like {@link buildSettlementReports}
 * (backlog #993). Two entries for the same escrow would produce two
 * signed webhooks with different `eventId`s for one settlement, and a
 * receiver deduplicating on `eventId` could not tell they are the
 * same settlement — so the batch fails closed before building
 * anything, throwing an error naming the duplicate id(s) and
 * producing no webhooks at all. This is a caller bug (a mistyped
 * batch list), not a per-report failure, so it is a throw, not a
 * per-entry error. The single-report {@link buildSettlementWebhook}
 * is unaffected: calling it twice for the same escrow is legitimate.
 *
 * Pure: building never mutates any report, and this wrapper adds no
 * mutation of its own — the input list and its entries are only read.
 *
 * Honest limit: this builds signed payloads only. It is a signing
 * primitive, not delivery — nothing is POSTed, queued, or retried
 * here; use {@link deliverSettlementWebhook} per built webhook for
 * that.
 */
export function buildSettlementWebhooks(
  results: readonly SettlementReportResult[],
  options: BuildSettlementWebhooksOptions,
): BuildSettlementWebhooksResult[] {
  // Unknown option keys fail closed (#1272, see
  // BUILD_SETTLEMENT_WEBHOOKS_OPTION_FIELDS), checked first among the
  // call-level validations: a typo'd `eventIdFactor` would otherwise
  // silently fall back to the default randomUUID factory, and a
  // typo'd `secert` would surface as the secret-type error instead of
  // being reported as itself. No webhook is signed before this scan.
  assertNoUnknownOptions(
    options,
    BUILD_SETTLEMENT_WEBHOOKS_OPTION_FIELDS,
    "cannot build settlement webhooks",
  );
  if (!Array.isArray(results)) {
    throw new Error(
      "cannot build settlement webhooks: results must be an array",
    );
  }
  // Call-level configuration, validated once up front: an empty or
  // missing secret would fail every report identically, so it throws
  // for the whole batch instead of being recorded per report. The
  // Ed25519 path (backlog #1567) follows the single build's
  // mutual-exclusion rule: a signing key and a secret together throw
  // for the whole batch, and a signing key is validated once here
  // rather than per report.
  const signingKey = options.signingKey;
  if (signingKey !== undefined) {
    if (options.secret !== undefined) {
      throw new Error(
        "cannot build settlement webhooks: pass either 'secret' or 'signingKey', not both",
      );
    }
    assertSigningKey(signingKey);
  } else {
    if (
      !options ||
      (typeof options.secret !== "string" && !Buffer.isBuffer(options.secret))
    ) {
      throw new Error(
        "cannot build settlement webhooks: signing secret must be a string or Buffer",
      );
    }
    assertSecret(options.secret);
  }
  if (
    options.eventIdFactory !== undefined &&
    typeof options.eventIdFactory !== "function"
  ) {
    throw new Error(
      "cannot build settlement webhooks: 'eventIdFactory' must be a function",
    );
  }
  if (
    options.now !== undefined &&
    Number.isNaN(new Date(options.now).getTime())
  ) {
    throw new Error(
      "cannot build settlement webhooks: invalid 'now' timestamp",
    );
  }
  // Duplicate escrowIds fail the whole batch before anything is built
  // (the buildSettlementReports guard, backlog #993): two entries for
  // one escrow would sign two webhooks with different eventIds for the
  // same settlement, and a receiver deduplicating on eventId could not
  // tell they are the same settlement. Only string ids are scanned — a
  // malformed entry with no string id keeps its per-entry failure
  // below, exactly as before.
  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];
  for (const entry of results) {
    const id =
      entry !== null &&
      typeof entry === "object" &&
      typeof entry.escrowId === "string"
        ? entry.escrowId
        : undefined;
    if (id === undefined) continue;
    if (seenIds.has(id)) {
      if (!duplicateIds.includes(id)) {
        duplicateIds.push(id);
      }
    } else {
      seenIds.add(id);
    }
  }
  if (duplicateIds.length > 0) {
    const quoted = duplicateIds.map((id) => `"${id}"`).join(", ");
    throw new Error(
      `buildSettlementWebhooks: duplicate escrowId ${quoted} in batch: escrowIds must be unique within a batch (a repeated escrow would produce two signed settlement webhooks with different eventIds, and a receiver deduplicating on eventId could not tell they are the same settlement)`,
    );
  }
  const eventIdFactory = options.eventIdFactory ?? randomUUID;
  // eventIds already issued (successfully signed) in this batch only:
  // a failed build never claims its id, so a later report may reuse it.
  const issuedEventIds = new Set<string>();
  return results.map((entry) => {
    const escrowId =
      entry !== null &&
      typeof entry === "object" &&
      typeof entry.escrowId === "string"
        ? entry.escrowId
        : "unknown";
    // An entry buildSettlementReports already failed carries no report:
    // forward its error untouched instead of inventing a new one.
    if (!entry || typeof entry !== "object" || !entry.report) {
      const message =
        entry && typeof entry.error === "string" && entry.error.length > 0
          ? entry.error
          : "cannot build settlement webhook: missing settlement report";
      return { escrowId, error: message };
    }
    try {
      const eventId = eventIdFactory();
      // A factory bug (counter reset, fixed value) must not ship two
      // signed webhooks under one eventId: the receiver's dedupe would
      // drop the second settlement as an apparent duplicate while the
      // sender believes it delivered. The duplicate is never signed,
      // and later entries are still attempted.
      if (issuedEventIds.has(eventId)) {
        return {
          escrowId,
          error: `duplicate eventId "${eventId}" in batch: eventIds must be unique within a batch`,
        };
      }
      const webhook = buildSettlementWebhook(entry.report, {
        ...(options.secret !== undefined ? { secret: options.secret } : {}),
        ...(options.now !== undefined ? { now: options.now } : {}),
        ...(signingKey !== undefined ? { signingKey } : {}),
        eventId,
      });
      issuedEventIds.add(eventId);
      return { escrowId, webhook };
    } catch (err) {
      return {
        escrowId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

/**
 * Verify a settlement webhook signature. Returns `true` only when the
 * signature matches the body under the credential the caller
 * supplied: HMAC-SHA256 (`sha256=<hex>`) under the secret, or
 * Ed25519 (`ed25519=<base64>`, backlog #1567) under `opts.publicKey`
 * or the key `opts.keyResolver` returns for `opts.keyId`. The
 * signature's prefix selects the path — a scheme/credential mismatch
 * (an `ed25519=` signature with only an HMAC secret, or a `sha256=`
 * signature with only a public key) fails closed as `false` — and
 * an unknown `keyId` fails closed the same way, never throwing. In a
 * dual-credential call (below) the prefix still selects the single
 * path attempted: a `sha256=` signature is tried only against the
 * HMAC candidates and an `ed25519=` signature only against the
 * Ed25519 key, so the other credential can never rescue a
 * wrong-scheme signature.
 * The freshness and `eventId` gates below run only after the
 * signature matches, on either path.
 *
 * Prefer passing the raw body `string`; a parsed object is re-stringified
 * (fine in-process, but raw bytes are the safe transport path).
 * Malformed signatures return `false` rather than throwing, so a hostile
 * input can never turn verification into an unhandled exception. The same
 * holds for an object body that cannot be serialized (a `BigInt` value,
 * a circular reference, a throwing `toJSON`): it returns `false` instead
 * of throwing — such a body could never have produced a matching
 * signature. Each candidate is compared in constant time
 * (`timingSafeEqual`).
 *
 * Note: `eventId` is not validated separately — it is part of the signed
 * body, so any tampering with it breaks the signature check above.
 *
 * This entry point is signature-only by default: the freshness and
 * `eventId` gates below are opt-in, so a legitimately-signed old or
 * keyless payload verifies. New receivers should prefer
 * {@link verifySettlementWebhookStrict}, which switches all three gates on
 * with safe defaults (5-minute age window, 60-second future-skew
 * window, `eventId` required) unless the caller explicitly overrides
 * a field.
 *
 * Rotation: pass `{ secrets: [newSecret, oldSecret] }` instead of a single
 * secret during the rotation window — any candidate that matches returns
 * `true`; all-mismatch returns `false` (fail-closed). An empty `secrets`
 * array (or an empty secret inside it) is a caller configuration error and
 * throws, never silently passes. The same holds for the shape: `secrets`
 * must be an array and every entry a non-empty string/Buffer — a
 * wrong-typed entry, a non-array/missing `secrets`, or a non-string/Buffer
 * third argument all throw `cannot verify settlement webhook: …`, never a
 * bare TypeError (#1323, mirrors dataquest `verifyPayoutWebhook`).
 *
 * Dual credentials for an HMAC → Ed25519 migration (backlog #1579,
 * mirroring dataquest #1575): pass `{ secrets, publicKey }` or
 * `{ secrets, keyResolver, keyId }` to accept either scheme in a single
 * call while senders migrate from the shared secret to Ed25519 signing.
 * The signature's scheme prefix selects the path (above), so exactly one
 * credential is attempted per call and the freshness / `eventId` gates
 * still run once, after whichever path matched — a dual call is two
 * alternative credentials for one signature, not two signatures that
 * must both pass, and never a double signature. The single-secret
 * overload (a bare string/Buffer third argument) does not compose with
 * an Ed25519 shape: it carries no option in which one could ride, so
 * the migration shape is always the rotation list. All per-shape
 * validation still applies inside a dual call (empty `secrets`, a
 * non-Ed25519 `publicKey`, a non-function `keyResolver`, a `keyId`
 * without a resolver, and `publicKey` + `keyResolver` together all
 * throw exactly as in a single-shape call).
 * `verifySettlementWebhookStrict` passes dual credentials through
 * unchanged, with its three gates on by default.
 *
 * Key-id pinning (opt-in, backlog #1619, mirroring dataquest
 * #1618): pass `{ expectedKeyId: "key-1" }` to pin the one signing
 * key this receiver accepts on the Ed25519 path. After the
 * signature matches, the webhook's `keyId` (the `X-Key-Id` header
 * value, passed as `opts.keyId`) must equal it, or verification
 * returns `false` — a signature that verifies under a different
 * registered key is still rejected, and a missing `keyId` fails
 * closed the same way. With the `publicKey` single-key shape the
 * caller passes the observed header value as `keyId` alongside
 * the pin; with `keyResolver` the id is already there. The HMAC
 * path has no key id to bind and is unaffected, and
 * `verifySettlementWebhookStrict` passes the pin through unchanged.
 *
 * Freshness (opt-in replay bound): pass `{ secrets, maxAgeMs, now? }`.
 * The signature is checked FIRST; only when it matches does the `at`
 * timestamp get checked against `now` — a forged signature still fails on
 * the signature comparison, and never reaches the freshness gate. An
 * unparseable `at` (or an unparseable string body) fails closed as
 * `false`, not an exception. Future timestamps are not bounded by
 * `maxAgeMs` (a negative age always passes); it only rejects old
 * payloads. Pass `maxFutureSkewMs` alongside (or instead) to bound that
 * future direction too: after the signature matches, a payload with
 * `at - now > maxFutureSkewMs` returns `false`, with the same inclusive
 * boundary, so the two fields together form a two-sided window. When
 * `maxFutureSkewMs` is unset, far-future timestamps still pass exactly
 * as before. Freshness is defense-in-depth only: receivers MUST still
 * deduplicate on `eventId`.
 *
 * Event-id presence (opt-in): pass `{ secrets, requireEventId: true }`.
 * The signature is checked FIRST; only when it matches is the payload's
 * `eventId` read (a string body is JSON-parsed for it) — a missing,
 * non-string, or empty `eventId` then returns `false`, and an
 * unparseable string body fails the same way, never throws. A forged
 * signature still fails on the signature comparison, and never reaches
 * this gate. Without the option, a signed-but-keyless payload verifies
 * on its signature alone (legacy behavior), leaving a receiver that
 * deduplicates on `eventId` with no key — which is exactly the gap
 * this option closes.
 *
 * Unknown option keys fail closed (#1262): checked after the `secrets`
 * non-empty validation and before any other field is read or the
 * signature is compared, so a typo is reported as itself, not as a
 * missing-field default.
 */
/** Allowlist of `VerifyWebhookOptions` keys (#1262). */
const VERIFY_WEBHOOK_OPTION_FIELDS = new Set([
  "secrets",
  "maxAgeMs",
  "maxFutureSkewMs",
  "requireEventId",
  "now",
  "publicKey",
  "keyResolver",
  "keyId",
  "expectedKeyId",
]);
export function verifySettlementWebhook(
  body: string | SettlementWebhookPayload,
  signature: string,
  secret: string | Buffer,
): boolean;
export function verifySettlementWebhook(
  body: string | SettlementWebhookPayload,
  signature: string,
  options: VerifyWebhookOptions,
): boolean;
export function verifySettlementWebhook(
  body: string | SettlementWebhookPayload,
  signature: string,
  secretOrOptions: string | Buffer | VerifyWebhookOptions,
): boolean {
  // Secrets shape guard (#1323, mirrors dataquest `verifyPayoutWebhook`):
  // the options form must carry a non-empty array, and every entry must
  // be a non-empty string/Buffer. A numeric/object/null entry used to
  // slip past the length check and surface later as a bare TypeError
  // from `createHmac`, and a non-array/missing `secrets` (or a numeric
  // third argument) threw a bare TypeError from `.length`/`.secrets` —
  // all from a function whose JSDoc promises hostile input can never
  // turn verification into an unhandled exception. Every shape problem
  // is a caller configuration error with the `cannot verify …` prefix.
  // The Ed25519 path (backlog #1567, dual-credential shape added by
  // #1579) is the one exception: an options form carrying `publicKey`
  // or `keyResolver` is a public-key verification, validated by its
  // own shape guards below — alone, or composed with a `secrets` list
  // as the dual-credential migration shape — but a form carrying
  // neither credential still throws the same `secrets must be a
  // non-empty array` error as before, so the historical fail-closed
  // behavior is unchanged.
  const isOptionsForm =
    secretOrOptions !== null &&
    typeof secretOrOptions === "object" &&
    !Buffer.isBuffer(secretOrOptions);
  const opts = isOptionsForm
    ? (secretOrOptions as VerifyWebhookOptions)
    : undefined;
  const hasPublicKey = opts?.publicKey !== undefined;
  const hasKeyResolver = opts?.keyResolver !== undefined;
  const hasKeyId = opts?.keyId !== undefined;
  // Key-id binding (backlog #1619, mirrors dataquest #1618): a
  // pinned expectation must name a real id, exactly like `keyId`
  // itself — an empty or non-string value is a caller bug,
  // reported up front before any verification.
  const hasExpectedKeyId = opts?.expectedKeyId !== undefined;
  if (
    hasExpectedKeyId &&
    (typeof opts?.expectedKeyId !== "string" || opts.expectedKeyId.length === 0)
  ) {
    throw new Error(
      "cannot verify settlement webhook: expectedKeyId must be a non-empty string",
    );
  }
  // A `keyId` with no resolver to look it up in is meaningless —
  // except when combined with `publicKey` and `expectedKeyId`
  // (backlog #1619): then it is the observed header value the
  // binding is checked against, and the single key needs no lookup.
  // Without either a resolver or that binding there is nothing to
  // do with it, so it still throws rather than being silently
  // ignored. Reported before any credential is read (backlog
  // #1567, mirrors dataquest #1547).
  if (hasKeyId && !hasKeyResolver && !(hasPublicKey && hasExpectedKeyId)) {
    throw new Error(
      "cannot verify settlement webhook: keyId requires keyResolver (or publicKey with expectedKeyId)",
    );
  }
  if (
    hasKeyId &&
    (typeof opts?.keyId !== "string" || opts.keyId.length === 0)
  ) {
    throw new Error(
      "cannot verify settlement webhook: keyId must be a non-empty string",
    );
  }

  let secrets: (string | Buffer)[] | undefined;
  if (
    typeof secretOrOptions === "string" ||
    Buffer.isBuffer(secretOrOptions)
  ) {
    secrets = [secretOrOptions];
  } else if (isOptionsForm && (hasPublicKey || hasKeyResolver)) {
    // Credential-shape exclusivity (backlog #1567, dual-credential
    // migration shape added by #1579, mirroring dataquest #1575): one
    // verification path per call, except the two dual shapes — a
    // rotation list (`secrets`) composed with one Ed25519 shape
    // (`publicKey`, or `keyResolver` + `keyId`) — which let a receiver
    // migrating HMAC → Ed25519 accept either scheme in a single call.
    // The single-secret overload (a bare string/Buffer third argument)
    // carries no option in which an Ed25519 shape could ride, so it
    // does not compose. `publicKey` and `keyResolver` are the same
    // choice made twice, so they exclude each other too. A dual
    // `secrets` list is validated by the shared block below, exactly
    // as in a secrets-only call (non-array throws here so a bare
    // TypeError from `.forEach` can never escape).
    if (opts?.secrets !== undefined) {
      if (!Array.isArray(opts.secrets)) {
        throw new Error(
          "cannot verify settlement webhook: secrets must be a non-empty array",
        );
      }
      secrets = opts.secrets;
    }
    if (hasPublicKey && hasKeyResolver) {
      throw new Error(
        "cannot verify settlement webhook: pass either 'publicKey' or 'keyResolver', not both",
      );
    }
    if (hasPublicKey) {
      assertEd25519PublicKey(
        opts.publicKey,
        "cannot verify settlement webhook",
      );
    }
    if (hasKeyResolver && typeof opts.keyResolver !== "function") {
      throw new Error(
        "cannot verify settlement webhook: keyResolver must be a function",
      );
    }
  } else if (
    secretOrOptions !== null &&
    typeof secretOrOptions === "object" &&
    Array.isArray(secretOrOptions.secrets)
  ) {
    secrets = secretOrOptions.secrets;
  } else {
    throw new Error(
      "cannot verify settlement webhook: secrets must be a non-empty array",
    );
  }
  if (secrets !== undefined) {
    if (secrets.length === 0) {
      throw new Error(
        "cannot verify settlement webhook: secrets must be a non-empty array",
      );
    }
    secrets.forEach((secret, i) => {
      if (
        (typeof secret !== "string" && !Buffer.isBuffer(secret)) ||
        secret.length === 0
      ) {
        throw new Error(
          `cannot verify settlement webhook: secrets[${i}] must not be empty`,
        );
      }
    });
  }

  // Unknown option keys fail closed (#1262, see
  // VERIFY_WEBHOOK_OPTION_FIELDS), checked after the `secrets`
  // non-empty validation and before any other field is read or the
  // signature is compared: a typo'd `maxAge` would otherwise silently
  // drop the freshness window the caller thought it had, and a year-old
  // legitimately-signed notification would verify on its signature
  // alone. Only the options form is scanned; the string/Buffer
  // single-secret overload has no keys to scan.
  if (isOptionsForm) {
    for (const key of Object.keys(secretOrOptions)) {
      if (!VERIFY_WEBHOOK_OPTION_FIELDS.has(key)) {
        throw new Error(
          `cannot verify settlement webhook: unknown option "${key}"`,
        );
      }
    }
  }

  const maxAgeMs = isOptionsForm
    ? (secretOrOptions as VerifyWebhookOptions).maxAgeMs
    : undefined;
  if (
    maxAgeMs !== undefined &&
    (typeof maxAgeMs !== "number" || !Number.isFinite(maxAgeMs) || maxAgeMs < 0)
  ) {
    throw new Error(
      `cannot verify settlement webhook: maxAgeMs must be a finite non-negative number, got ${String(
        maxAgeMs,
      )}`,
    );
  }  const maxFutureSkewMs = isOptionsForm
    ? (secretOrOptions as VerifyWebhookOptions).maxFutureSkewMs
    : undefined;
  if (
    maxFutureSkewMs !== undefined &&
    (typeof maxFutureSkewMs !== "number" ||
      !Number.isFinite(maxFutureSkewMs) ||
      maxFutureSkewMs < 0)
  ) {
    throw new Error(
      `cannot verify settlement webhook: maxFutureSkewMs must be a finite non-negative number, got ${String(
        maxFutureSkewMs,
      )}`,
    );
  }
  const requireEventId = isOptionsForm
    ? ((secretOrOptions as VerifyWebhookOptions).requireEventId ?? false)
    : false;
  if (typeof requireEventId !== "boolean") {
    throw new Error(
      `cannot verify settlement webhook: requireEventId must be a boolean, got ${String(
        requireEventId,
      )}`,
    );
  }
  const now = isOptionsForm
    ? ((secretOrOptions as VerifyWebhookOptions).now ?? Date.now())
    : Date.now();
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new Error(
      `cannot verify settlement webhook: now must be a finite epoch-millisecond number, got ${String(
        now,
      )}`,
    );
  }

  // A non-string signature can never match `sha256=<64 hex>`: fail
  // closed without coercing it — `RegExp.exec` would call `toString()`
  // on the value, so a hostile object with a throwing `toString`
  // would escape as an unhandled exception instead of `false`
  // (backlog #1552 fuzz probe: `{ toString() { throw … } }` threw).
  if (typeof signature !== "string") return false;
  // The signature carries its scheme as a prefix (backlog #1567):
  // `sha256=<hex>` is the HMAC path, `ed25519=<base64>` the
  // Ed25519 path. Anything else is malformed and fails closed as
  // `false` before the body is even serialized — a hostile input
  // can never turn verification into an unhandled exception.
  const hmacMatch = /^sha256=([0-9a-f]{64})$/.exec(signature);
  const edMatch = /^ed25519=([A-Za-z0-9+/]+={0,2})$/.exec(signature);
  if (hmacMatch === null && edMatch === null) return false;
  // An object body that cannot be serialized (BigInt values, circular
  // references, a throwing toJSON) can never have produced a matching
  // signature: fail closed as `false`, never throw. `JSON.stringify`
  // throws `TypeError` for BigInt/circular inputs and rethrows whatever
  // a hostile `toJSON` throws, so the catch must be untyped. String
  // bodies bypass serialization entirely and are unaffected.
  let bodyString: string;
  if (typeof body === "string") {
    bodyString = body;
  } else {
    let serialized: unknown;
    try {
      serialized = canonicalJson(body);
    } catch {
      return false;
    }
    // `JSON.stringify` returns `undefined` — not a string — for an
    // `undefined`/function/symbol body, or an object whose `toJSON`
    // returns `undefined`: such a body can never have produced a
    // matching signature, and feeding `undefined` to `createHmac`
    // would throw a bare `TypeError` instead of failing closed
    // (backlog #1552 fuzz probe: `undefined`, `Symbol`, function and
    // `toJSON() → undefined` bodies all threw).
    if (typeof serialized !== "string") return false;
    bodyString = serialized;
  }
  let signatureMatches = false;
  // In a dual-credential call (backlog #1579) both an HMAC list and an
  // Ed25519 key are present, but the prefix above already selected the
  // one path to attempt — no second attempt is made, so the gates
  // below still run exactly once, after whichever path matched.
  if (edMatch !== null) {
    // Ed25519 path (backlog #1567): resolve the public key — the
    // caller-supplied key, or the resolver looked up by the `keyId`
    // from the `X-Key-Id` header. An unresolvable key (unknown id,
    // missing id, bad resolver return) fails closed as `false`,
    // exactly like a malformed signature. The base64 must decode to
    // a 64-byte Ed25519 signature: a shorter/longer decode fails
    // closed instead of throwing inside `crypto.verify`.
    const publicKey = resolveEd25519PublicKey(
      hasPublicKey ? opts?.publicKey : undefined,
      hasKeyResolver ? opts?.keyResolver : undefined,
      hasKeyId ? opts?.keyId : undefined,
    );
    if (publicKey !== undefined) {
      const signatureBytes = Buffer.from(edMatch[1]!, "base64");
      if (signatureBytes.length === 64) {
        try {
          signatureMatches = cryptoVerify(
            null,
            Buffer.from(bodyString, "utf8"),
            publicKey,
            signatureBytes,
          );
        } catch {
          signatureMatches = false;
        }
      }
    }
  } else if (hmacMatch !== null && secrets !== undefined) {
    // HMAC path: unchanged. When the caller verified with a public
    // key only, there is no HMAC secret to compare against, so an
    // `sha256=` signature fails closed here (a scheme/credential
    // mismatch is a verification failure, never an exception).
    // The capture group is guaranteed by the regex above, but fail
    // closed if it is ever absent rather than feeding undefined to
    // Buffer.from.
    const hex = hmacMatch[1];
    if (hex === undefined) return false;
    const actual = Buffer.from(hex, "hex");
    for (const secret of secrets) {
      const expected = Buffer.from(
        createHmac("sha256", secret).update(bodyString, "utf8").digest(),
      );
      // timingSafeEqual throws on length mismatch; a forged 64-hex string that
      // decodes short (never, given the regex) or long is simply a failure.
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        signatureMatches = true;
        break;
      }
    }
  }
  if (!signatureMatches) return false;
  // Key-id binding (backlog #1619, mirrors dataquest #1618): only
  // after the signature matched, and only on the Ed25519 path — an
  // HMAC signature has no key id to bind, so `expectedKeyId`
  // leaves the HMAC path untouched. A webhook whose `keyId`
  // differs from the pinned expectation (or that arrived without
  // one) is rejected even though its signature verifies under
  // another registered key: without this pin, a sender holding two
  // registered keys could have either one accepted, and the
  // receiver could not tell which key actually signed. The check
  // compares the observed header value (`opts.keyId`), not the key
  // the resolver returned — the resolver already ran on that same id.
  if (
    opts?.expectedKeyId !== undefined &&
    edMatch !== null &&
    opts?.keyId !== opts.expectedKeyId
  ) {
    return false;
  }
  // The eventId gate is orthogonal to secret rotation and freshness and
  // runs only after the signature matched: forgeries fail above, never here.
  if (requireEventId && !payloadHasEventId(body)) return false;
  // Freshness is orthogonal to secret rotation and runs only after the
  // signature matched: forgeries fail above, never here.
  if (maxAgeMs === undefined && maxFutureSkewMs === undefined) return true;
  return payloadFreshEnough(body, maxAgeMs, maxFutureSkewMs, now);
}

/**
 * Default `maxAgeMs` (5 minutes) for {@link verifySettlementWebhookStrict}.
 * A legitimately-signed payload older than this is rejected unless the
 * caller explicitly overrides the window.
 */
export const STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS = 300_000;

/**
 * Default `maxFutureSkewMs` (60 seconds) for
 * {@link verifySettlementWebhookStrict}. A legitimately-signed payload whose
 * `at` lies further in the future than this is rejected unless the
 * caller explicitly overrides the window.
 */
export const STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS = 60_000;

/**
 * Strict settlement webhook verification (backlog #1432): the recommended
 * receiver path. It is {@link verifySettlementWebhook} with all three
 * opt-in gates switched on by default, in one call:
 *
 * - `maxAgeMs` defaults to {@link STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS}
 *   (5 minutes): a legitimately-signed payload older than that returns
 *   `false`, so a captured webhook cannot be replayed indefinitely.
 * - `maxFutureSkewMs` defaults to
 *   {@link STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS} (60 seconds): a
 *   legitimately-signed payload issued further in the future returns
 *   `false`, so a fast sender clock cannot open a near-unbounded
 *   replay window.
 * - `requireEventId` defaults to `true`: a signed payload without a
 *   usable `eventId` returns `false`, so the receiver always has a key
 *   to deduplicate on (`SettlementEventDedupe`).
 *
 * Every default is overridable per field: pass an explicit `maxAgeMs`
 * (e.g. one hour accepts a 10-minute-old payload), `maxFutureSkewMs`,
 * or `requireEventId: false` and that value is used instead. An
 * explicit `undefined` for a window field means "use the strict
 * default", exactly like omitting it — except for two combinations,
 * which are caller configuration errors that throw: explicitly
 * passing `maxAgeMs: undefined` — or `maxFutureSkewMs: undefined` —
 * together with `requireEventId: false` would strip two of the three
 * gates at once, so strict refuses to be quietly downgraded back
 * toward signature-only verification (`cannot verify settlement
 * webhook (strict): maxAgeMs must not be explicitly disabled while
 * requireEventId is false …`, and the same sentence with
 * `maxFutureSkewMs` for the future-skew leg). The single-secret
 * form has no options to downgrade and always runs with the three
 * defaults.
 *
 * Nothing else changes: the signature is still checked first (a
 * forgery never reaches the gates), unknown option keys and illegal
 * values still throw the same `verifySettlementWebhook` configuration
 * errors, secret rotation via `{ secrets }` still composes, and the
 * legacy `verifySettlementWebhook()` defaults are untouched — receivers
 * that already rely on signature-only verification keep verifying
 * exactly as before. Ed25519 credentials (`publicKey` /
 * `keyResolver` / `keyId`, backlog #1567) pass through the options
 * spread unchanged, so strict verification works over either signing
 * path; dual credentials (`{ secrets, publicKey }` /
 * `{ secrets, keyResolver, keyId }`, backlog #1579) pass through the
 * same way, with the three gates on by default. The single-secret
 * form stays HMAC-only. The `expectedKeyId` pin (backlog #1619)
 * passes through unchanged, with the same binding semantics as
 * the non-strict call. Strict is
 * defense-in-depth only: receivers MUST
 * still deduplicate on `eventId` after a successful verify. Mirrors
 * the dataquest `verifyPayoutWebhookStrict` (#1427) with this module's
 * overload shape: a single secret or an options object, and `now` as
 * epoch milliseconds.
 */
export function verifySettlementWebhookStrict(
  body: string | SettlementWebhookPayload,
  signature: string,
  secretOrOptions: string | Buffer | VerifyWebhookOptions,
): boolean {
  // Single-secret form: the three strict defaults, no options to
  // downgrade. A malformed third argument (null, a number, …) is not
  // a string/Buffer and not an object, so it falls through to
  // `verifySettlementWebhook`, which rejects it with its own
  // configuration error — strict never invents one.
  if (typeof secretOrOptions === "string" || Buffer.isBuffer(secretOrOptions)) {
    return verifySettlementWebhook(body, signature, {
      secrets: [secretOrOptions],
      maxAgeMs: STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
      maxFutureSkewMs: STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
      requireEventId: true,
    });
  }
  if (secretOrOptions !== null && typeof secretOrOptions === "object") {
    // Downgrade guard: explicitly disabling either freshness window
    // while also switching the eventId gate off strips two of the
    // three strict gates at once. Refuse it as a configuration error
    // rather than silently verifying a payload strict was asked to
    // bound. The age leg is checked first, so disabling both windows
    // reports the age leg.
    if (
      "maxAgeMs" in secretOrOptions &&
      secretOrOptions.maxAgeMs === undefined &&
      secretOrOptions.requireEventId === false
    ) {
      throw new Error(
        "cannot verify settlement webhook (strict): maxAgeMs must not be explicitly disabled while requireEventId is false; strict verification cannot be downgraded to signature-only",
      );
    }
    if (
      "maxFutureSkewMs" in secretOrOptions &&
      secretOrOptions.maxFutureSkewMs === undefined &&
      secretOrOptions.requireEventId === false
    ) {
      throw new Error(
        "cannot verify settlement webhook (strict): maxFutureSkewMs must not be explicitly disabled while requireEventId is false; strict verification cannot be downgraded to signature-only",
      );
    }
    return verifySettlementWebhook(body, signature, {
      ...secretOrOptions,
      maxAgeMs:
        secretOrOptions.maxAgeMs ?? STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
      maxFutureSkewMs:
        secretOrOptions.maxFutureSkewMs ??
        STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
      requireEventId: secretOrOptions.requireEventId ?? true,
    });
  }
  return verifySettlementWebhook(body, signature, secretOrOptions);
}

/**
 * Fail-closed `eventId` presence gate for the opt-in `requireEventId`
 * check.
 *
 * String bodies are JSON-parsed to read `eventId`; unparseable bodies,
 * a missing key, a non-string value, or an empty string all return
 * `false` (never throw). The signature is already verified by the
 * caller, so this only answers "is there a usable dedupe key".
 */
function payloadHasEventId(
  body: string | SettlementWebhookPayload,
): boolean {
  let eventId: unknown;
  if (typeof body === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return false;
    }
    // A JSON string's `.eventId` is undefined; `typeof` below rejects
    // it before anything else. Same for null/numbers.
    eventId = (parsed as { eventId?: unknown } | null)?.eventId;
  } else {
    // A `null` body is not a string, so it reaches this branch: read
    // through `?.` instead of dereferencing it — `null.eventId` threw
    // a bare TypeError once a re-signed `"null"` body reached this
    // gate (backlog #1552 fuzz probe).
    eventId = (body as { eventId?: unknown } | null)?.eventId;
  }
  return typeof eventId === "string" && eventId.length > 0;
}

/**
 * Fail-closed freshness gate over `payload.at`.
 *
 * String bodies are JSON-parsed to read `at`; unparseable bodies, missing
 * `at`, or non-parseable timestamps all return `false` (never throw)
 * whenever either window bound is configured.
 * Each boundary is inclusive: `now - at <= maxAgeMs` passes when
 * `maxAgeMs` is set, and `at - now <= maxFutureSkewMs` passes when
 * `maxFutureSkewMs` is set. An unset bound never rejects: with no
 * `maxFutureSkewMs`, a future `at` (negative age) always passes, and
 * with no `maxAgeMs`, an old `at` always passes.
 */
function payloadFreshEnough(
  body: string | SettlementWebhookPayload,
  maxAgeMs: number | undefined,
  maxFutureSkewMs: number | undefined,
  now: number,
): boolean {
  let at: unknown;
  if (typeof body === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return false;
    }
    // A JSON string's `.at` is String#at (a function); `typeof` below
    // rejects it before Date.parse ever sees it. Same for null/numbers.
    at = (parsed as { at?: unknown } | null)?.at;
  } else {
    // Same `null`-body guard as `payloadHasEventId` (#1552 fuzz
    // probe): `null.at` threw a bare TypeError once a re-signed
    // `"null"` body reached this gate.
    at = (body as { at?: unknown } | null)?.at;
  }
  const atMs = typeof at === "string" ? Date.parse(at) : Number.NaN;
  if (Number.isNaN(atMs)) return false;
  if (maxAgeMs !== undefined && now - atMs > maxAgeMs) return false;
  if (maxFutureSkewMs !== undefined && atMs - now > maxFutureSkewMs) {
    return false;
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Receiver-side eventId deduplication                                 */
/* ------------------------------------------------------------------ */

/** Options for {@link SettlementEventDedupe}. All fields optional.
 *
 * Unknown keys fail closed (#1265): the constructor throws
 * `SettlementEventDedupe: unknown option "<key>"` instead of silently
 * dropping a typo'd key and falling back to the default — a `ttl` the
 * caller believed was 60 seconds would otherwise leave the 1-hour
 * default in place and silently widen the replay window, and a
 * `maxEntry` the caller believed capped the store at 100 would leave
 * the 10_000-entry default. */
export interface SettlementEventDedupeOptions {
  /**
   * Milliseconds a recorded `eventId` stays deduplicated. An id seen
   * again while `now - firstSeenAt < ttlMs` is a duplicate; at exactly
   * `ttlMs` the record has expired and the id counts as unseen again
   * (the same boundary rule as the sibling rfc9421 `ReplayCache`).
   * Defaults to 3_600_000 (1 hour). Must be a finite number > 0.
   * Pick a TTL at least as long as the longest window in which the
   * sender (or a fan-out retry) can re-deliver the same event — the
   * delivery layer's retry horizon, not the freshness window.
   */
  ttlMs?: number;
  /**
   * Maximum number of `eventId`s tracked. When a new id needs room,
   * expired entries are reclaimed first, then the least recently seen
   * entry is evicted (LRU). Defaults to 10_000 (aligned with the
   * sibling `ReplayCache`). Must be a positive integer.
   */
  maxEntries?: number;
  /**
   * Clock source (milliseconds since the epoch). Defaults to
   * `Date.now`. Inject a fake clock for deterministic tests.
   *
   * Every read of the clock is checked: a clock that returns a
   * non-finite number (`NaN`, `Infinity`, or a non-number) throws a
   * configuration `Error` instead of silently disabling
   * deduplication — a `NaN` reading makes every
   * `t - prev < ttlMs` comparison false, so a recorded `eventId`
   * would be treated as expired and re-admitted.
   */
  now?: () => number;
}

/**
 * Observability snapshot of a {@link SettlementEventDedupe}.
 *
 * - `size`: live (unexpired) entries tracked, computed against the
 *   dedupe's injected clock — same reading as the `size` getter.
 * - `hits`: `checkAndRecord` calls where the id was already seen
 *   within the TTL (i.e. duplicates).
 * - `misses`: `checkAndRecord` calls where the id was unseen and got
 *   recorded (including an id whose previous record had expired —
 *   expiry means "unseen").
 * - `evictions`: entries dropped while making room for a new entry —
 *   both expired-entry reclamation and LRU eviction count. The
 *   delete+re-record of an expired id inside `checkAndRecord` is part
 *   of the miss path and is *not* an eviction.
 *
 * Counters reset to zero on `clear()`.
 */
export interface SettlementEventDedupeStats {
  size: number;
  hits: number;
  misses: number;
  evictions: number;
}

/**
 * Serializable snapshot of a {@link SettlementEventDedupe}, produced by
 * `exportSnapshot()` and consumed by `SettlementEventDedupe.restore()`.
 *
 * - `v`: snapshot format version. Only `1` exists; `restore` rejects
 *   any other value (including a missing `v`) instead of guessing.
 * - `entries`: `[eventId, seenAtMs]` pairs in LRU order (least
 *   recently seen first). `seenAtMs` is a millisecond timestamp in the
 *   same unit as `SettlementEventDedupeOptions.now` — the original
 *   first-seen time, *not* the export time, so a restored id keeps
 *   counting down its original TTL instead of getting a fresh window.
 *   Only entries still live at export time are included.
 *
 * The observability counters (`hits`/`misses`/`evictions`) are *not*
 * part of the snapshot: a restored dedupe starts them at zero.
 *
 * The snapshot is plain JSON data (`JSON.stringify` it to persist
 * it), but it is not a shared store: two processes restoring the same
 * snapshot afterwards diverge, and ids recorded by one are invisible
 * to the other. Multi-instance deployments still need shared storage.
 */
export interface SettlementEventDedupeSnapshot {
  v: 1;
  entries: Array<[eventId: string, seenAtMs: number]>;
}

/**
 * Integrity-protected form of a {@link SettlementEventDedupeSnapshot},
 * produced by `SettlementEventDedupe.exportSignedSnapshot(secret)` and
 * consumed by `SettlementEventDedupe.restoreSignedSnapshot(envelope,
 * secret, opts?)` (see those methods for the exact contract). Same
 * envelope shape as the sibling rfc9421 `ReplayCache` signed snapshot
 * (`ReplayCacheSignedSnapshotEnvelope`).
 *
 * - `v`: envelope format version. Only `1` exists; restore rejects
 *   any other value (including a missing `v`) instead of guessing.
 * - `snapshot`: the wrapped {@link SettlementEventDedupeSnapshot},
 *   exactly as `exportSnapshot()` produces it (live ids only, with
 *   their original first-seen timestamps).
 * - `mac`: lowercase hex HMAC-SHA256 over the canonical JSON of
 *   `snapshot` (object keys sorted recursively, array order
 *   preserved) under the caller's secret — or, when `expiresAt`
 *   is present, over the canonical JSON of
 *   `{ expiresAt, snapshot }`, so the expiry timestamp is inside
 *   the MAC coverage and cannot be extended without the secret.
 * - `expiresAt`: optional canonical ISO-8601 UTC timestamp. When
 *   present the envelope restores only while `now <= expiresAt`
 *   (`now > expiresAt` is expired, checked after the MAC so a
 *   tampered `expiresAt` fails as a MAC mismatch first); absent
 *   means the envelope never expires, exactly as before this
 *   field existed — envelopes exported without it verify
 *   unchanged.
 *
 * The envelope carries no secret: the secret is caller configuration,
 * never persisted in the envelope, and the same secret must be
 * supplied at restore time. An envelope with any other field is
 * rejected, so a caller cannot smuggle extra data (including a
 * secret) past restore. The MAC is integrity protection only — it
 * proves the snapshot was not rewritten by anyone without the
 * secret — not confidentiality: the eventIds inside are not secrets
 * (they are wire-visible values from signed webhooks), and the
 * envelope itself is plain JSON. A caller that needs the snapshot
 * kept private must encrypt it separately; this envelope does not.
 */
export interface SettlementEventDedupeSignedSnapshotEnvelope {
  v: 1;
  snapshot: SettlementEventDedupeSnapshot;
  expiresAt?: string;
  mac: string;
}

/**
 * Canonical JSON for snapshot MACing: object keys sorted
 * recursively (so a JSON round-trip that reorders keys still
 * verifies), array order preserved (reordering entries would change
 * which id wins a duplicate, so it must change the MAC), and
 * primitives via `JSON.stringify`. A non-JSON value (notably
 * `undefined`, which `JSON.stringify` would silently drop) throws
 * instead of being silently normalized — a MAC computed over a
 * silently altered document would be worse than no MAC.
 * Same semantics as the sibling rfc9421 `ReplayCache` signed
 * snapshot's canonical form. (Named distinctly from the
 * payload-shaped `canonicalJson` above, which only handles
 * `SettlementWebhookPayload`.)
 */
function canonicalJsonForSnapshot(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(
        "SettlementEventDedupe: cannot canonicalize a non-finite number for snapshot signing",
      );
    return JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJsonForSnapshot(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJsonForSnapshot(record[key])}`)
      .join(",")}}`;
  }
  throw new Error(
    `SettlementEventDedupe: cannot canonicalize a non-JSON value of type ${typeof value} for snapshot signing`,
  );
}

/**
 * Canonical ISO-8601 UTC timestamp check: a string that
 * `Date.parse` accepts and that round-trips through
 * `new Date(ms).toISOString()` unchanged. Same rule as the
 * `stateMachine` module's `isCanonicalIso` — a loose date string
 * must never become an envelope expiry, because an ambiguous
 * expiry is a silently wrong one.
 */
function isCanonicalIsoTimestamp(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const ms = Date.parse(s);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === s;
}

/**
 * Options for `exportSignedSnapshot(secret, opts?)` on
 * `SettlementEventDedupe` and `SettlementWebhookOutbox` (backlog
 * #1103): an optional expiry for the envelope. Exactly one of
 * `expiresAt` / `maxAgeMs` may be set; `now` is only used with
 * `maxAgeMs`. The resolved timestamp is written into the envelope
 * and covered by its MAC, so it cannot be extended without the
 * secret. An envelope exported with neither option never expires.
 * Unknown option keys fail closed (backlog #1284): a typo'd
 * `expiry` is reported as itself instead of silently producing a
 * never-expiring envelope.
 */
export interface SignedSnapshotExportOptions {
  /**
   * Absolute expiry for the envelope, a canonical ISO-8601 UTC
   * timestamp string (`new Date(ms).toISOString()` form — exactly
   * what `Date.parse` round-trips). Mutually exclusive with
   * `maxAgeMs`.
   */
  expiresAt?: string;
  /**
   * Relative expiry in milliseconds from `now` (below): the
   * envelope's `expiresAt` is set to
   * `new Date(now + maxAgeMs).toISOString()`. Mutually exclusive
   * with `expiresAt`. Must be a positive finite number.
   */
  maxAgeMs?: number;
  /**
   * Clock override (milliseconds since the epoch) used only with
   * `maxAgeMs` to compute `expiresAt`; defaults to `Date.now()`.
   * Inject a fixed time for deterministic tests. Supplying it
   * without `maxAgeMs` is a configuration error — there is nothing
   * for it to compute.
   */
  now?: number;
}

/**
 * Resolve the `expiresAt` for a signed snapshot export from
 * `SignedSnapshotExportOptions`: `expiresAt` must already be a
 * canonical ISO-8601 UTC string, `maxAgeMs` must be a positive
 * finite number and is resolved against `now` (default
 * `Date.now()`), the two are mutually exclusive, and `now`
 * without `maxAgeMs` is a configuration error. Returns
 * `undefined` when the caller set neither (no expiry). `label`
 * is the owning class name, used to prefix the error messages.
 *
 * Unknown option keys fail closed (backlog #1284): a typo'd
 * `expiry` used to be silently dropped, so the caller believed
 * the envelope expired in 2099 while it actually never expired.
 * The scan runs before any field is read, so a typo is reported
 * as itself.
 */
function resolveSignedSnapshotExpiresAt(
  opts: SignedSnapshotExportOptions | undefined,
  label: string,
): string | undefined {
  if (opts === undefined) return undefined;
  if (typeof opts !== "object" || opts === null || Array.isArray(opts))
    throw new Error(
      `${label}: exportSignedSnapshot options must be an object`,
    );
  for (const key of Object.keys(opts)) {
    if (!SIGNED_SNAPSHOT_EXPORT_OPTION_FIELDS.has(key)) {
      throw new Error(
        `${label}: exportSignedSnapshot: unknown option "${key}"`,
      );
    }
  }
  const { expiresAt, maxAgeMs, now } = opts;
  if (expiresAt !== undefined && maxAgeMs !== undefined)
    throw new Error(
      `${label}: exportSignedSnapshot options must not combine expiresAt and maxAgeMs`,
    );
  if (now !== undefined && maxAgeMs === undefined)
    throw new Error(
      `${label}: exportSignedSnapshot option now is only used with maxAgeMs`,
    );
  if (
    now !== undefined &&
    (typeof now !== "number" || !Number.isFinite(now))
  )
    throw new Error(
      `${label}: exportSignedSnapshot option now must be a finite number of milliseconds since the epoch`,
    );
  if (expiresAt !== undefined) {
    if (!isCanonicalIsoTimestamp(expiresAt))
      throw new Error(
        `${label}: exportSignedSnapshot option expiresAt must be a canonical ISO-8601 UTC timestamp string`,
      );
    return expiresAt;
  }
  if (maxAgeMs !== undefined) {
    if (
      typeof maxAgeMs !== "number" ||
      !Number.isFinite(maxAgeMs) ||
      maxAgeMs <= 0
    )
      throw new Error(
        `${label}: exportSignedSnapshot option maxAgeMs must be a positive finite number`,
      );
    return new Date((now ?? Date.now()) + maxAgeMs).toISOString();
  }
  return undefined;
}

/**
 * Read and validate an envelope's `expiresAt` field (backlog
 * #1103): absent means no expiry; present must be a canonical
 * ISO-8601 UTC timestamp string, anything else fails the envelope
 * before the MAC is even computed. `label` is only used by the
 * callers' own error text — this helper reports through `fail`.
 */
function signedSnapshotExpiresAt(
  record: Record<string, unknown>,
  fail: (detail: string) => never,
): string | undefined {
  const raw: unknown = record.expiresAt;
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !isCanonicalIsoTimestamp(raw))
    fail("expiresAt must be a canonical ISO-8601 UTC timestamp string");
  return raw;
}

/**
 * Resolve the clock (milliseconds since the epoch) for a signed
 * snapshot expiry check from a restore options object's `now`
 * clock function (default `Date.now`). Mirrors the constructor's
 * `now must be a function` validation so a bad clock fails with a
 * configuration error, not a `TypeError`, before any snapshot
 * parsing.
 */
function signedSnapshotRestoreNow(
  nowOpt: (() => number) | undefined,
  label: string,
): number {
  if (nowOpt === undefined) return Date.now();
  if (typeof nowOpt !== "function")
    throw new Error(
      `${label}: invalid signed snapshot envelope: restore option now must be a function`,
    );
  const now = nowOpt();
  if (typeof now !== "number" || !Number.isFinite(now))
    throw new Error(
      `${label}: invalid signed snapshot envelope: restore option now must return a finite number of milliseconds since the epoch`,
    );
  return now;
}

/**
 * Fail-closed expiry check for a signed snapshot envelope
 * (backlog #1103), run after the MAC verifies and before any
 * snapshot parsing: an envelope is expired only when
 * `now > Date.parse(expiresAt)` — restoring at exactly
 * `expiresAt` still succeeds, the same inclusive boundary the
 * settlement webhook freshness window uses
 * (`now - at > maxAgeMs` fails).
 */
function assertSignedSnapshotNotExpired(
  expiresAt: string | undefined,
  now: number,
  label: string,
): void {
  if (expiresAt !== undefined && now > Date.parse(expiresAt))
    throw new Error(
      `${label}: signed snapshot envelope expired at ${expiresAt}`,
    );
}

/**
 * Validate a signed-snapshot secret and return its bytes. A secret
 * is a non-empty string (UTF-8) or a non-empty `Buffer` — the same
 * input shapes as the sibling `ReplayCache` helper, and deliberately
 * without a length floor: this MAC is integrity protection for a
 * list of already wire-visible eventIds, and the backlog contract
 * for this helper rejects only an empty secret, so a shorter caller
 * secret is the caller's risk to take (use a long random secret;
 * the envelope never records how long it was). An empty or
 * wrongly typed secret is a caller-configuration error, thrown
 * before any store state is touched.
 */
function signedSnapshotSecretBytes(secret: unknown): Buffer {
  if (typeof secret === "string") {
    if (secret.length === 0)
      throw new Error(
        "SettlementEventDedupe: signed snapshot secret must not be empty",
      );
    return Buffer.from(secret, "utf8");
  }
  if (Buffer.isBuffer(secret)) {
    if (secret.length === 0)
      throw new Error(
        "SettlementEventDedupe: signed snapshot secret must not be empty",
      );
    return secret;
  }
  throw new Error(
    `SettlementEventDedupe: signed snapshot secret must be a non-empty string or Buffer, got ${typeof secret}`,
  );
}

/**
 * HMAC-SHA256 (hex) over the canonical JSON of a snapshot — or,
 * when `expiresAt` is present, over the canonical JSON of
 * `{ expiresAt, snapshot }`, so the expiry timestamp is inside the
 * MAC coverage and cannot be extended without the secret. Envelopes
 * without `expiresAt` MAC exactly as before, so envelopes exported
 * before this field existed still verify.
 */
function computeSnapshotMac(
  snapshot: SettlementEventDedupeSnapshot,
  secretBytes: Buffer,
  expiresAt?: string,
): string {
  const macInput =
    expiresAt === undefined ? snapshot : { expiresAt, snapshot };
  return createHmac("sha256", secretBytes)
    .update(canonicalJsonForSnapshot(macInput), "utf8")
    .digest("hex");
}

/**
 * Receiver-side deduplication store for settlement webhook `eventId`s.
 *
 * `verifySettlementWebhook`'s freshness window is only defense-in-depth:
 * its docs require receivers to deduplicate on `eventId`, because a
 * retried (or fanned-out) delivery re-POSTs the same logical event
 * with the same `eventId`. This class is that deduplication step, so
 * receivers no longer hand-roll a `Map` with ad-hoc TTL/capacity/clock
 * choices. It follows the same paradigm as the sibling
 * rfc9421-signing-demo `ReplayCache` (TTL + LRU, injectable clock,
 * `hits`/`misses`/`evictions` observability).
 *
 * Usage — after the signature (and any freshness window) verifies:
 *
 * ```ts
 * const dedupe = new SettlementEventDedupe();
 * if (dedupe.checkAndRecord(payload.eventId)) {
 *   // duplicate delivery: acknowledge it, do not process the settlement twice
 * }
 * ```
 *
 * Honest scope: this is a single-process, in-memory store. Two
 * receiver processes each keep their own store and cannot see each
 * other's records. A single process *can* carry its recorded ids
 * across its own restart: `exportSnapshot()` before shutdown and
 * `SettlementEventDedupe.restore()` at startup (see
 * {@link SettlementEventDedupeSnapshot}) — but that covers only the
 * process that saved the snapshot, never a fleet. The unsigned
 * snapshot is trusted configuration: prefer
 * `exportSignedSnapshot(secret)` /
 * `restoreSignedSnapshot(envelope, secret)` (see
 * {@link SettlementEventDedupeSignedSnapshotEnvelope}) whenever the
 * persisted file can be rewritten by anyone without the secret —
 * a rewritten unsigned snapshot silently reopens the
 * double-settlement window or discards legitimate settlements.
 * A deployment with
 * multiple receiver processes must deduplicate over shared storage
 * (a database unique constraint, Redis, …) instead. Within one
 * process the store is exact: an id is a duplicate if and only if
 * it was recorded within the TTL and has not since been evicted.
 */
/**
 * Shared shape guard for the webhook-infra constructors (backlog
 * #1361): an options argument must be an object — `null`, an array, a
 * number, a string, … is a caller bug and must be reported as itself,
 * never as the bare `TypeError` the first field read would otherwise
 * throw (`Cannot convert undefined or null to object` from the
 * unknown-option scan's `Object.keys(opts)`), and never as a silently
 * accepted default (a number or array carries no option keys, so it
 * used to construct with every default in place). Mirrors the
 * dataquest `PayoutEventDedupe` / `PayoutWebhookOutbox` guard
 * (`assertOptionsObject`, #1330) verbatim, including the array
 * rejection. The guard runs before any field is read; an omitted
 * options argument never reaches it (the default parameter turns it
 * into `{}`), and `undefined` passed explicitly takes the same
 * default path. `restore()` / `restoreSignedSnapshot()` inherit it
 * through the constructor.
 */
function assertWebhookOptionsObject(opts: unknown, caller: string): void {
  if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
    throw new Error(`${caller}: opts must be an object`);
  }
}

/** Allowlist of `SettlementEventDedupeOptions` keys (#1265). */
const SETTLEMENT_EVENT_DEDUPE_OPTION_FIELDS = new Set([
  "ttlMs",
  "maxEntries",
  "now",
]);
export class SettlementEventDedupe {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly clock: () => number;
  /** eventId -> first-seen-at (ms). Insertion order = LRU order. */
  private readonly seenAt = new Map<string, number>();
  /**
   * Monotonic clock floor (backlog #1464): the latest time this
   * store has ever observed from its injected clock, or
   * `Number.NEGATIVE_INFINITY` before any clock read. A first
   * sighting is never recorded earlier than this floor — when the
   * clock jumps backwards (NTP correction, a VM restore), an id
   * recorded during the rewind is stamped at the floor instead of
   * the rewound reading, so the rewind cannot silently shorten
   * its nominal TTL. The floor only ever moves forward; it is
   * advanced by every injected-clock read (`resolveNow` without
   * an explicit `now`), seeded from a restored snapshot's entries
   * (`restore`), and deliberately *not* reset by `clear()` — a
   * cleared store has still observed the later time. An explicit
   * `now` passed to `has()` is a one-off probe and never moves
   * the floor, so probing stays read-only.
   */
  private highestSeenAt = Number.NEGATIVE_INFINITY;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(opts: SettlementEventDedupeOptions = {}) {
    // A null/non-object options value is a caller bug (#1361): fail
    // closed before any field is read, never as `Cannot convert
    // undefined or null to object` from `Object.keys(opts)` below.
    // `restore()` / `restoreSignedSnapshot()` inherit this guard
    // through this constructor.
    assertWebhookOptionsObject(opts, "SettlementEventDedupe");
    // Unknown option keys fail closed (#1265, see
    // SETTLEMENT_EVENT_DEDUPE_OPTION_FIELDS), checked before any
    // field is read: a typo'd `ttl` would otherwise silently fall
    // back to the 1-hour default and widen the replay window the
    // caller thought it had narrowed, and a typo'd `maxEntry` would
    // silently keep the 10_000-entry cap. The snapshot path already
    // rejects unknown fields; the constructor was the only gap.
    for (const key of Object.keys(opts)) {
      if (!SETTLEMENT_EVENT_DEDUPE_OPTION_FIELDS.has(key)) {
        throw new Error(
          `SettlementEventDedupe: unknown option "${key}"`,
        );
      }
    }
    const ttlMs = opts.ttlMs ?? 3_600_000;
    const maxEntries = opts.maxEntries ?? 10_000;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error(
        "SettlementEventDedupe: ttlMs must be a positive finite number",
      );
    }
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error(
        "SettlementEventDedupe: maxEntries must be a positive integer",
      );
    }
    if (opts.now !== undefined && typeof opts.now !== "function") {
      throw new Error("SettlementEventDedupe: now must be a function");
    }
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.clock = opts.now ?? Date.now;
  }

  /**
   * Resolve the "now" for one clock read, fail-closed (backlog
   * #1289, same contract as the sibling rfc9421 `ReplayCache`
   * `resolveNow`): an explicit `now` wins over the injected clock,
   * and either value must be a finite number of milliseconds since
   * the epoch. A non-finite reading throws a configuration `Error`
   * before any store state is read or written, so a bad clock can
   * never silently reopen the deduplication window — `NaN` would
   * make `t - prev < ttlMs` false for every recorded id, and an
   * `Infinity` reading would make every id look live forever.
   * `prune(t)` only ever receives a value resolved here. Every
   * injected-clock read also advances the monotonic floor
   * (`highestSeenAt`, backlog #1464): the store never forgets the
   * latest time it has observed, so a later clock rewind cannot
   * backdate a new record. An explicit `now` is a one-off probe
   * value and never moves the floor.
   */
  private resolveNow(now?: number): number {
    if (now !== undefined) {
      if (typeof now !== "number" || !Number.isFinite(now)) {
        throw new Error(
          `SettlementEventDedupe: now must be a finite number of milliseconds since the epoch, got ${String(now)}`,
        );
      }
      return now;
    }
    const t = this.clock();
    if (typeof t !== "number" || !Number.isFinite(t)) {
      throw new Error(
        `SettlementEventDedupe: clock must return a finite number of milliseconds since the epoch, got ${String(t)}`,
      );
    }
    if (t > this.highestSeenAt) this.highestSeenAt = t;
    return t;
  }

  /**
   * Atomically check-and-record an `eventId`: returns `true` when the
   * id was already recorded within the TTL — i.e. this delivery is a
   * duplicate/replay, the same "true = is a replay" contract as the
   * rfc9421 `NonceStore.check` — otherwise records the id and returns
   * `false` (first sighting; process the event).
   *
   * Expired entries are treated as unseen and re-recorded with a fresh
   * timestamp. On a duplicate hit the entry's LRU recency is refreshed
   * but its original first-seen timestamp is kept, so repeated
   * duplicates cannot extend the deduplication window.
   *
   * An empty or non-string `eventId` is a caller bug and throws —
   * silently accepting it would disable deduplication for exactly the
   * malformed deliveries that need it most. An `eventId` longer than
   * {@link MAX_EVENT_ID_LENGTH} characters throws the same way: a
   * dedupe key must stay bounded, and a caller that needs a longer
   * reference should store it out-of-band and deduplicate on a short
   * id instead.
   *
   * A first sighting is recorded at the monotonic floor
   * (`highestSeenAt`, backlog #1464), never earlier than the latest
   * time this store has observed: when the injected clock jumps
   * backwards (NTP correction, a VM restore), an id recorded during
   * the rewind is stamped at the floor instead of the rewound
   * reading, so the rewind cannot silently shorten its nominal TTL
   * — the entry still expires exactly `ttlMs` after the floor, not
   * after the rewound reading. The duplicate direction needs no
   * clamp: a negative `t - prev` still counts as a duplicate, so a
   * rewound clock can never re-admit an id it has already seen.
   */
  checkAndRecord(eventId: string): boolean {
    if (typeof eventId !== "string" || eventId.length === 0) {
      throw new Error(
        "SettlementEventDedupe: eventId must be a non-empty string",
      );
    }
    if (eventId.length > MAX_EVENT_ID_LENGTH) {
      throw new Error(
        `SettlementEventDedupe: eventId must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${eventId.length}`,
      );
    }
    const t = this.resolveNow();
    const prev = this.seenAt.get(eventId);
    if (prev !== undefined) {
      if (t - prev < this.ttlMs) {
        // Refresh LRU recency (delete + re-insert moves it to the
        // tail) while keeping the original first-seen timestamp.
        this.seenAt.delete(eventId);
        this.seenAt.set(eventId, prev);
        this.hits++;
        return true; // duplicate
      }
      // Expired: drop and fall through to re-record with a fresh
      // timestamp. This is the miss path (an expired record means
      // "unseen"), not an eviction.
      this.seenAt.delete(eventId);
    }
    this.prune(t);
    // Clamp the recorded timestamp to the monotonic floor (#1464):
    // `resolveNow` already advanced the floor to `t` when `t` is
    // the latest time seen, so this is a no-op on a healthy clock
    // and only bites after a rewind, where it stamps the record at
    // the latest observed time instead of the rewound reading.
    this.seenAt.set(eventId, Math.max(t, this.highestSeenAt));
    this.misses++;
    return false;
  }

  /**
   * Read-only probe: returns `true` when the `eventId` was already
   * recorded within the TTL, `false` otherwise — without recording
   * anything.
   *
   * Unlike `checkAndRecord`, this never mutates the store: an unseen
   * id is not recorded (a later `checkAndRecord` still sees it as
   * first-seen), a seen id's LRU recency is not refreshed, expired
   * entries are treated as unseen without triggering reclamation (an
   * expired entry is left in place for the next recording call to
   * reclaim, exactly as the sibling rfc9421 `ReplayCache.has()`
   * leaves it), and the observability counters (`hits`/`misses`/
   * `evictions`) are untouched. Use it for the check-before-verify
   * flow — e.g. logging or metrics on whether an `eventId` was seen
   * before spending the signature verification — where the probe
   * itself must not turn an unverified delivery into a recorded id
   * (a forged delivery probed through `checkAndRecord` would make
   * the later genuine delivery look like a duplicate).
   *
   * Accepts an explicit `now` (milliseconds since the epoch) like
   * the injected clock; defaults to the dedupe's clock. The TTL
   * boundary matches `checkAndRecord`: an id seen exactly `ttlMs`
   * ago counts as expired. An empty, non-string, or overlong
   * (longer than {@link MAX_EVENT_ID_LENGTH}) `eventId` throws a
   * configuration `Error`, the same caliber as `checkAndRecord`.
   * A non-finite explicit `now` — or a non-finite injected-clock
   * reading — throws the same way instead of reporting the id as
   * unseen: with `NaN`, `t - prev < ttlMs` is false for every
   * recorded id, so the probe would silently lie.
   */
  has(eventId: string, now?: number): boolean {
    if (typeof eventId !== "string" || eventId.length === 0) {
      throw new Error(
        "SettlementEventDedupe: eventId must be a non-empty string",
      );
    }
    if (eventId.length > MAX_EVENT_ID_LENGTH) {
      throw new Error(
        `SettlementEventDedupe: eventId must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${eventId.length}`,
      );
    }
    const t = this.resolveNow(now);
    const prev = this.seenAt.get(eventId);
    if (prev === undefined) return false;
    return t - prev < this.ttlMs;
  }

  /**
   * Number of live (unexpired) entries tracked, computed against the
   * dedupe's injected clock. A non-finite clock reading throws
   * instead of reporting 0 — with `NaN` every entry would look
   * expired, so a count of 0 would be a lie.
   */
  get size(): number {
    const t = this.resolveNow();
    let n = 0;
    for (const at of this.seenAt.values()) if (t - at < this.ttlMs) n++;
    return n;
  }

  /**
   * Drop all tracked ids and reset the observability counters. The
   * monotonic clock floor (`highestSeenAt`, backlog #1464) is
   * deliberately kept: the process has still observed the later
   * time, so a cleared store still refuses to backdate a new record
   * before it — clearing forgets ids, not the clock's history.
   */
  clear(): void {
    this.seenAt.clear();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  /**
   * Point-in-time observability snapshot (see
   * {@link SettlementEventDedupeStats}). The returned object is a fresh
   * copy — mutating it does not affect the store.
   */
  stats(): SettlementEventDedupeStats {
    return {
      size: this.size,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  /**
   * Export the live recorded ids as a detached, JSON-serializable
   * {@link SettlementEventDedupeSnapshot}: persist it before a restart
   * and pass it to `SettlementEventDedupe.restore()` at startup so the
   * restart does not reopen the deduplication window for ids seen
   * inside their TTL — exactly when a deploy or scale-out would
   * otherwise let a settlement event be recorded twice.
   *
   * Entries already expired against this dedupe's clock are excluded.
   * The returned object (including every entry pair) is a fresh copy —
   * mutating it does not affect this store. A non-finite clock
   * reading throws instead of exporting an empty snapshot — with
   * `NaN` every entry would look expired, so an empty export would
   * silently discard live ids.
   */
  exportSnapshot(): SettlementEventDedupeSnapshot {
    const t = this.resolveNow();
    const entries: Array<[string, number]> = [];
    for (const [eventId, at] of this.seenAt) {
      if (t - at < this.ttlMs) entries.push([eventId, at]);
    }
    return { v: 1, entries };
  }

  /**
   * Export the current snapshot wrapped in an HMAC-signed envelope
   * (see {@link SettlementEventDedupeSignedSnapshotEnvelope}):
   * `{ v: 1, snapshot, mac }` where `mac` is HMAC-SHA256 over the
   * canonical JSON of the snapshot under `secret`. Persist the
   * envelope (plain JSON) before a restart and restore it with
   * {@link SettlementEventDedupe.restoreSignedSnapshot} — a process
   * that restarts keeps rejecting eventIds seen inside their TTL,
   * and anyone who rewrites the persisted entries without the
   * secret is caught at restore instead of silently reopening the
   * double-settlement window (deleting a consumed id) or silently
   * discarding a legitimate settlement (injecting a forged id).
   *
   * The secret is never written into the envelope, and the envelope
   * is integrity protection only, not encryption: the eventIds
   * inside are wire-visible values, so the envelope itself needs no
   * secrecy, but the secret must be kept where the snapshot writer
   * keeps its other signing-side secrets. An empty secret is a
   * caller-configuration error. The unsigned `exportSnapshot()`
   * path is unchanged: this envelope is opt-in, and a caller that
   * never signs keeps the old trusted-configuration semantics.
   *
   * `opts` optionally bounds the envelope's life
   * (see {@link SignedSnapshotExportOptions}): `expiresAt` (an
   * absolute canonical ISO-8601 UTC timestamp) or `maxAgeMs`
   * (relative to `opts.now`, default `Date.now()`). The timestamp
   * is written into the envelope and covered by the MAC, so it
   * cannot be extended without the secret; an envelope exported
   * with neither option never expires, exactly as before.
   */
  exportSignedSnapshot(
    secret: string | Buffer,
    opts?: SignedSnapshotExportOptions,
  ): SettlementEventDedupeSignedSnapshotEnvelope {
    const secretBytes = signedSnapshotSecretBytes(secret);
    const snapshot = this.exportSnapshot();
    const expiresAt = resolveSignedSnapshotExpiresAt(
      opts,
      "SettlementEventDedupe",
    );
    const mac = computeSnapshotMac(snapshot, secretBytes, expiresAt);
    return expiresAt === undefined
      ? { v: 1, snapshot, mac }
      : { v: 1, snapshot, expiresAt, mac };
  }

  /**
   * Rebuild a dedupe from a snapshot produced by `exportSnapshot()`
   * (typically after a `JSON.parse` of the persisted form). `opts`
   * configures the *new* dedupe (`ttlMs`/`maxEntries`/`now`) and is
   * validated exactly like the constructor's.
   *
   * The input is untrusted data and is validated strictly: a
   * non-object snapshot, an unknown top-level field, a `v` other than
   * `1`, a non-array `entries`, or a malformed entry (not an
   * `[eventId, seenAtMs]` pair, an empty/non-string/overlong `eventId`, a
   * non-finite or negative `seenAtMs`) throws — a corrupt snapshot
   * fails loudly at startup rather than silently disabling
   * deduplication.
   *
   * Entries already expired against the new dedupe's clock are
   * dropped. If the surviving entries exceed `maxEntries`, the oldest
   * by `seenAtMs` are evicted first until the store fits (ties break
   * by snapshot order, least recently seen first). Duplicate ids
   * collapse to their last occurrence. TTLs keep counting from each
   * entry's original `seenAtMs` — restoring never extends an id's
   * deduplication window. Observability counters start at zero: the
   * load-time drops above are not counted as `evictions`.
   *
   * This covers a single process across its own restart only; see
   * {@link SettlementEventDedupeSnapshot} for the multi-instance limit.
   */
  static restore(
    snapshot: unknown,
    opts: SettlementEventDedupeOptions = {},
  ): SettlementEventDedupe {
    const fail = (detail: string): never => {
      throw new Error(`SettlementEventDedupe: invalid snapshot: ${detail}`);
    };
    if (
      typeof snapshot !== "object" ||
      snapshot === null ||
      Array.isArray(snapshot)
    )
      fail("expected an object of the form { v: 1, entries: [...] }");
    const record = snapshot as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== "v" && key !== "entries") fail(`unknown field "${key}"`);
    }
    if (record.v !== 1)
      fail(
        `unsupported snapshot version ${JSON.stringify(record.v) ?? String(record.v)} (expected 1)`,
      );
    const rawEntries: unknown = record.entries;
    if (!Array.isArray(rawEntries)) fail("entries must be an array");
    const entriesList = rawEntries as unknown[];
    const parsed: Array<[string, number]> = [];
    for (let i = 0; i < entriesList.length; i++) {
      const entry: unknown = entriesList[i];
      if (!Array.isArray(entry) || entry.length !== 2)
        fail(`entries[${i}] must be a [eventId, seenAtMs] pair`);
      const pair = entry as unknown[];
      const eventId: unknown = pair[0];
      const seenAtMs: unknown = pair[1];
      if (typeof eventId !== "string" || eventId === "")
        fail(`entries[${i}]: eventId must be a non-empty string`);
      if (
        typeof eventId === "string" &&
        eventId.length > MAX_EVENT_ID_LENGTH
      )
        fail(
          `entries[${i}]: eventId must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${eventId.length}`,
        );
      if (
        typeof seenAtMs !== "number" ||
        !Number.isFinite(seenAtMs) ||
        seenAtMs < 0
      )
        fail(
          `entries[${i}]: seenAtMs must be a finite non-negative number (milliseconds)`,
        );
      parsed.push([eventId as string, seenAtMs as number]);
    }

    const dedupe = new SettlementEventDedupe(opts);
    const t = dedupe.resolveNow();
    // Drop entries whose TTL already ran out against the new clock, and
    // collapse duplicate ids to their last occurrence (position and
    // timestamp), mirroring the recency refresh in `checkAndRecord`.
    const live = new Map<string, number>();
    for (const [eventId, at] of parsed) {
      if (t - at >= dedupe.ttlMs) continue;
      live.delete(eventId);
      live.set(eventId, at);
    }
    let kept = [...live.entries()];
    if (kept.length > dedupe.maxEntries) {
      const excess = kept.length - dedupe.maxEntries;
      const drop = new Set(
        kept
          .map((entry, i) => ({ at: entry[1], i }))
          .sort((a, b) => a.at - b.at || a.i - b.i)
          .slice(0, excess)
          .map(({ i }) => i),
      );
      kept = kept.filter((_, i) => !drop.has(i));
    }
    for (const [eventId, at] of kept) dedupe.seenAt.set(eventId, at);
    // Seed the monotonic clock floor from the restored entries
    // (#1464): a restart onto a rewound clock must not backdate
    // new records before the latest time already recorded in the
    // snapshot — the floor is the max of the restore-time clock
    // reading (already applied by `resolveNow` above) and every
    // kept entry's timestamp.
    for (const [, at] of kept) {
      if (at > dedupe.highestSeenAt) dedupe.highestSeenAt = at;
    }
    return dedupe;
  }

  /** Alias of {@link SettlementEventDedupe.restore} (snapshot naming). */
  static fromSnapshot(
    snapshot: unknown,
    opts: SettlementEventDedupeOptions = {},
  ): SettlementEventDedupe {
    return SettlementEventDedupe.restore(snapshot, opts);
  }

  /**
   * Rebuild a dedupe from a signed envelope produced by
   * {@link SettlementEventDedupe.exportSignedSnapshot} (typically
   * after a `JSON.parse` of the persisted form). `opts` configures
   * the *new* dedupe (`ttlMs`/`maxEntries`/`now`) and is validated
   * exactly like the constructor's. The returned dedupe is a fresh
   * object — nothing is installed into any existing dedupe, so a
   * failed restore leaves the caller's dedupes untouched (and their
   * `stats()` counters unmoved: a failed restore counts nothing).
   *
   * Restore is fail-closed in the same order as the unsigned path,
   * with authenticity checked first: an envelope with an unknown
   * field (including a smuggled `secret`), a version other than
   * `1`, a malformed `mac`, or a MAC that does not match the
   * snapshot under `secret` throws a descriptive configuration
   * `Error` and no dedupe is produced — a tampered entry, a tampered
   * `seenAtMs`, or a wrong secret all fail here, before any snapshot
   * parsing, so a tampered envelope can never partially install. A
   * MAC-valid envelope whose snapshot is itself malformed then
   * fails through the same strict snapshot validation as
   * {@link SettlementEventDedupe.restore}, again with no dedupe
   * produced. The MAC comparison is constant-time over equal-length
   * hex digests; a wrong-length `mac` is rejected as malformed
   * before comparison.
   *
   * When the envelope carries `expiresAt`, restore additionally
   * checks it after the MAC — so a tampered timestamp fails as a
   * MAC mismatch first, never as an expiry — and before any
   * snapshot parsing: the envelope is expired only when
   * `now > Date.parse(expiresAt)`, so restoring at exactly
   * `expiresAt` still succeeds, and an expired envelope throws a
   * descriptive `Error` with no dedupe produced. The clock is the
   * restore options' `now` (`opts.now`, default `Date.now`), the
   * same clock the restored dedupe's entries expire against. An
   * envelope without `expiresAt` never expires.
   *
   * On success the semantics are exactly
   * {@link SettlementEventDedupe.restore}'s: expired entries are
   * dropped, over-capacity snapshots keep the newest entries, TTLs
   * keep counting from each entry's original `seenAtMs`, and the
   * observability counters start at zero.
   *
   * The unsigned `restore()` and this signed restore do not accept
   * each other's input: an unsigned snapshot has no `mac` (and an
   * `entries` field where the envelope expects `snapshot`), and a
   * signed envelope has fields the unsigned path rejects — so a
   * caller cannot silently downgrade a signed restore to the
   * trusted-configuration path.
   */
  static restoreSignedSnapshot(
    envelope: unknown,
    secret: string | Buffer,
    opts: SettlementEventDedupeOptions = {},
  ): SettlementEventDedupe {
    const secretBytes = signedSnapshotSecretBytes(secret);
    const fail = (detail: string): never => {
      throw new Error(
        `SettlementEventDedupe: invalid signed snapshot envelope: ${detail}`,
      );
    };
    if (
      typeof envelope !== "object" ||
      envelope === null ||
      Array.isArray(envelope)
    )
      fail("expected an object of the form { v: 1, snapshot, mac }");
    const record = envelope as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (
        key !== "v" &&
        key !== "snapshot" &&
        key !== "mac" &&
        key !== "expiresAt"
      )
        fail(`unknown field "${key}"`);
    }
    if (record.v !== 1)
      fail(
        `unsupported envelope version ${JSON.stringify(record.v) ?? String(record.v)} (expected 1)`,
      );
    const expiresAt = signedSnapshotExpiresAt(record, fail);
    const mac = record.mac;
    if (typeof mac !== "string" || !/^[0-9a-f]{64}$/.test(mac))
      throw new Error(
        "SettlementEventDedupe: invalid signed snapshot envelope: mac must be a 64-character lowercase hex HMAC-SHA256 digest",
      );
    const snapshot = record.snapshot;
    if (
      typeof snapshot !== "object" ||
      snapshot === null ||
      Array.isArray(snapshot)
    )
      fail('"snapshot" must be an object');
    const expectedMac = computeSnapshotMac(
      snapshot as SettlementEventDedupeSnapshot,
      secretBytes,
      expiresAt,
    );
    const macBytes = Buffer.from(mac, "hex");
    const expectedBytes = Buffer.from(expectedMac, "hex");
    if (
      macBytes.length !== expectedBytes.length ||
      !timingSafeEqual(macBytes, expectedBytes)
    )
      throw new Error(
        "SettlementEventDedupe: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong",
      );
    // MAC verified — now the expiry check, then the same strict
    // structural validation as restore().
    assertSignedSnapshotNotExpired(
      expiresAt,
      signedSnapshotRestoreNow(opts.now, "SettlementEventDedupe"),
      "SettlementEventDedupe",
    );
    return SettlementEventDedupe.restore(snapshot, opts);
  }

  /** Alias of {@link SettlementEventDedupe.restoreSignedSnapshot} (snapshot naming). */
  static fromSignedSnapshot(
    envelope: unknown,
    secret: string | Buffer,
    opts: SettlementEventDedupeOptions = {},
  ): SettlementEventDedupe {
    return SettlementEventDedupe.restoreSignedSnapshot(envelope, secret, opts);
  }

  /**
   * Make room for one new entry: reclaim expired entries first, then
   * evict the least recently seen ones. Map iteration order is
   * insertion order, so the head is always the oldest entry. Every
   * entry dropped here counts as an eviction for observability.
   */
  private prune(t: number): void {
    if (this.seenAt.size < this.maxEntries) return;
    for (const [eventId, at] of this.seenAt) {
      if (t - at >= this.ttlMs) {
        this.seenAt.delete(eventId);
        this.evictions++;
      }
      if (this.seenAt.size < this.maxEntries) return;
    }
    while (this.seenAt.size >= this.maxEntries) {
      const oldest = this.seenAt.keys().next();
      if (oldest.done) break;
      this.seenAt.delete(oldest.value);
      this.evictions++;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Sender-side delivery-failure ledger (outbox + dead letter)          */
/* ------------------------------------------------------------------ */

/** Options for {@link SettlementWebhookOutbox}. All fields optional. */
export interface SettlementWebhookOutboxOptions {
  /**
   * Consecutive failures after which a `(endpoint, eventId)` pair is
   * considered exhausted and moves from `pending()` to `deadLetter()`.
   * Defaults to 3. Must be a positive integer (>= 1).
   */
  maxAttempts?: number;
  /**
   * Maximum number of `(endpoint, eventId)` pairs the outbox tracks.
   * Defaults to 10_000, mirroring {@link SettlementEventDedupe}'s
   * `maxEntries`. Must be a positive integer (>= 1). When a new pair
   * would push the ledger past the cap, `recordAttempt()` evicts
   * dead-lettered pairs first (oldest `lastAt` first) and only then
   * the oldest pending pair, so a burst of fresh failures never
   * silently discards a pair that still has retries left while a
   * dead letter is available to drop; `restore()` instead trims an
   * over-capacity snapshot to the newest `maxEntries` pairs by
   * `lastAt`, mirroring `SettlementEventDedupe.restore`.
   */
  maxEntries?: number;
  /**
   * Clock source (milliseconds since the epoch). Defaults to
   * `Date.now`. Inject a fake clock for deterministic tests; it is
   * also the default timestamp for attempts recorded without an
   * explicit `at`.
   */
  now?: () => number;
}

/**
 * Maximum length, in characters, of the `lastError` text a
 * {@link SettlementWebhookOutbox} keeps per `(endpoint, eventId)`
 * pair. `recordAttempt()` truncates a longer `error` to exactly this
 * many characters (see {@link truncateOutboxError}) before storing
 * it, so one oversized failure — a full HTML error page, a long
 * stack trace — cannot bloat the failure ledger or the snapshot
 * (signed or unsigned) exported from it.
 *
 * Why 1024: `lastError` is a diagnostic hint for the human who reads
 * the dead letter, not the failure itself — the first kilobyte of an
 * error message carries the cause in practice, and a 1024-character
 * ceiling keeps a 1,000-pair ledger under ~1 MB of error text even
 * if every pair failed with a maximal message. Callers that need the
 * full error body should log it where the delivery happened, before
 * handing the short form to the outbox. This mirrors the audit
 * log's {@link MAX_NOTE_LENGTH} precedent (a hard cap on
 * caller-supplied text at the point it enters the record), at a
 * smaller value because an error hint needs less room than a note.
 */
export const MAX_OUTBOX_ERROR_LENGTH = 1024;

/** Marker appended to a truncated outbox error (12 characters). */
const OUTBOX_ERROR_TRUNCATION_MARKER = "…[truncated]";

/**
 * Truncate an outbox error to {@link MAX_OUTBOX_ERROR_LENGTH}
 * characters. Errors at or under the cap pass through byte-for-byte
 * (the returned string is the input string); longer ones keep their
 * first `MAX_OUTBOX_ERROR_LENGTH - marker.length` characters and end
 * with `…[truncated]`, so a truncated value is always recognizable
 * as truncated and its total length is exactly the cap.
 *
 * A non-string input throws a named error instead of a bare
 * `TypeError` — the outbox records delivery failures reported by
 * untrusted callers, so a `null` or numeric error must fail loudly
 * at this boundary rather than crash inside `.length`/`.slice`.
 */
export function truncateOutboxError(error: string): string {
  if (typeof error !== "string") {
    throw new Error(
      `truncateOutboxError: error must be a string, got ${error === null ? "null" : typeof error}`,
    );
  }
  if (error.length <= MAX_OUTBOX_ERROR_LENGTH) return error;
  return (
    error.slice(
      0,
      MAX_OUTBOX_ERROR_LENGTH - OUTBOX_ERROR_TRUNCATION_MARKER.length,
    ) + OUTBOX_ERROR_TRUNCATION_MARKER
  );
}

/**
 * One delivery attempt recorded in a {@link SettlementWebhookOutbox}.
 * This is the input shape for `recordAttempt()` — it describes a
 * single outcome, not the accumulated record (see
 * {@link SettlementWebhookOutboxEntry}).
 */
export interface SettlementWebhookOutboxAttempt {
  /** Destination URL the attempt was made against. */
  endpoint: string;
  /** `eventId` of the settlement event the attempt carried. */
  eventId: string;
  /** Whether the attempt succeeded (2xx). */
  ok: boolean;
  /**
   * HTTP status of the attempt, when known. A network failure has no
   * status — pass `error` instead. Informational only; the outbox
   * never retries on its own.
   */
  status?: number;
  /**
   * Human-readable failure reason (error message, status text).
   * `recordAttempt()` stores at most
   * {@link MAX_OUTBOX_ERROR_LENGTH} characters of it (see
   * {@link truncateOutboxError}); pass the full text here and let
   * the outbox cap it, or log the full body where the delivery
   * happened and pass the short form.
   */
  error?: string;
  /**
   * Attempt time in milliseconds since the epoch. Defaults to the
   * outbox clock (`now`). Inject it for deterministic tests or to
   * record an attempt that happened earlier.
   */
  at?: number | undefined;
}

/**
 * One accumulated failure record in a {@link SettlementWebhookOutbox},
 * as returned by `pending()` and `deadLetter()`.
 *
 * - `attempts`: consecutive failures recorded for this
 *   `(endpoint, eventId)` pair since the last success. A pair is
 *   pending while `attempts < maxAttempts` and dead-lettered once
 *   `attempts >= maxAttempts`. `0` occurs only for a pair
 *   redriven from the dead letter (see `redrive()`) that has not
 *   failed again yet in its new round — it is pending, carries no
 *   `lastError`, and its next failure counts from 1.
 * - `lastError`: the `error` of the most recent failed attempt, when
 *   the caller supplied one, truncated to
 *   {@link MAX_OUTBOX_ERROR_LENGTH} characters at record time (see
 *   {@link truncateOutboxError}) — a truncated value ends with
 *   `…[truncated]` and is exactly the cap long.
 * - `lastAt`: timestamp (ms since the epoch) of the most recent
 *   failed attempt.
 */
export interface SettlementWebhookOutboxEntry {
  endpoint: string;
  eventId: string;
  attempts: number;
  lastError?: string;
  lastAt: number;
}

/**
 * Serializable snapshot of a {@link SettlementWebhookOutbox}, produced
 * by `exportSnapshot()` and consumed by
 * `SettlementWebhookOutbox.restore()`.
 *
 * - `v`: snapshot format version. Only `1` exists; `restore` rejects
 *   any other value (including a missing `v`) instead of guessing.
 * - `entries`: one object per tracked `(endpoint, eventId)` pair, in
 *   first-recorded order. `attempts` is the consecutive-failure count
 *   (`0` only for a pair redriven from the dead letter that has not
 *   failed again yet — `restore()` accepts it, see below);
 *   whether an entry reads as pending or dead-lettered after restore
 *   is derived from `attempts` against the *restoring* outbox's
 *   `maxAttempts`, so a snapshot restored under a different
 *   `maxAttempts` re-derives the boundary honestly. `lastError` is
 *   omitted when the last recorded failure carried none.
 *
 * The snapshot is plain JSON data (`JSON.stringify` it to persist
 * it). It is an unsigned, trusted-configuration snapshot in the same
 * posture as `SettlementEventDedupe.exportSnapshot()`: a process that
 * restarts from its own snapshot keeps the failure counts it had, but
 * anyone able to rewrite the persisted file can silently clear a
 * dead letter (or invent failures) without detection. Persist it
 * where the webhook configuration itself is trusted, and do not treat
 * the snapshot as evidence about a third party.
 */
export interface SettlementWebhookOutboxSnapshot {
  v: 1;
  entries: SettlementWebhookOutboxEntry[];
}

/**
 * Point-in-time observability snapshot of a
 * {@link SettlementWebhookOutbox}, produced by `stats()`.
 *
 * - `size`: tracked `(endpoint, eventId)` pairs — the same number as
 *   the `size` getter (pending + dead-lettered).
 * - `pending`: pairs that have failed but not yet exhausted their
 *   retries (`attempts < maxAttempts`) — the same population as
 *   `pending()`, counted without materializing the list.
 * - `deadLettered`: pairs that have exhausted their retries
 *   (`attempts >= maxAttempts`) — the same population as
 *   `deadLetter()`.
 * - `totalAttempts`: the sum of `attempts` over every tracked pair,
 *   dead-lettered pairs included — a pair that failed three times
 *   contributes 3, not 1. It is a cumulative failure count, not a
 *   delivery count: successes clear pairs (see `acknowledge()`), so
 *   a pair's attempts stop counting once it is delivered.
 *
 * The returned object is a fresh copy — mutating it does not affect
 * the ledger — and `stats()` itself is a pure read: it neither
 * records nor drops anything.
 */
export interface SettlementWebhookOutboxStats {
  size: number;
  pending: number;
  deadLettered: number;
  totalAttempts: number;
}

/**
 * Integrity-protected form of a {@link SettlementWebhookOutboxSnapshot},
 * produced by `SettlementWebhookOutbox.exportSignedSnapshot(secret)` and
 * consumed by `SettlementWebhookOutbox.restoreSignedSnapshot(envelope,
 * secret, opts?)` (see those methods for the exact contract). Same
 * envelope shape as the sibling `SettlementEventDedupe` signed snapshot
 * (`SettlementEventDedupeSignedSnapshotEnvelope`, backlog #1010) and
 * the rfc9421 `ReplayCache` signed snapshot.
 *
 * - `v`: envelope format version. Only `1` exists; restore rejects
 *   any other value (including a missing `v`) instead of guessing.
 * - `snapshot`: the wrapped {@link SettlementWebhookOutboxSnapshot},
 *   exactly as `exportSnapshot()` produces it.
 * - `mac`: lowercase hex HMAC-SHA256 over the canonical JSON of
 *   `snapshot` (object keys sorted recursively, array order
 *   preserved) under the caller's secret — or, when `expiresAt`
 *   is present, over the canonical JSON of
 *   `{ expiresAt, snapshot }`, so the expiry timestamp is inside
 *   the MAC coverage and cannot be extended without the secret.
 * - `expiresAt`: optional canonical ISO-8601 UTC timestamp. When
 *   present the envelope restores only while `now <= expiresAt`
 *   (`now > expiresAt` is expired, checked after the MAC so a
 *   tampered `expiresAt` fails as a MAC mismatch first); absent
 *   means the envelope never expires, exactly as before this
 *   field existed — envelopes exported without it verify
 *   unchanged.
 *
 * Why this exists: the unsigned snapshot is trusted configuration —
 * anyone able to rewrite the persisted file can silently clear a
 * dead letter (a failed delivery is then retried forever, or a
 * dead-lettered pair is resurrected as pending) or inflate an
 * `attempts` count (a pair that still deserves retries is pushed
 * into the dead letter and never retried). The envelope MAC covers
 * the whole snapshot, so any such rewrite fails closed at restore.
 *
 * The envelope carries no secret: the secret is caller configuration,
 * never persisted in the envelope, and the same secret must be
 * supplied at restore time. An envelope with any other field is
 * rejected, so a caller cannot smuggle extra data (including a
 * secret) past restore. The MAC is integrity protection only — it
 * proves the snapshot was not rewritten by anyone without the
 * secret — not confidentiality: the endpoints and eventIds inside
 * are wire-visible values, and the envelope itself is plain JSON. A
 * caller that needs the snapshot kept private must encrypt it
 * separately; this envelope does not.
 */
export interface SettlementWebhookOutboxSignedSnapshotEnvelope {
  v: 1;
  snapshot: SettlementWebhookOutboxSnapshot;
  expiresAt?: string;
  mac: string;
}

/**
 * Validate a signed-snapshot secret for the outbox and return its
 * bytes. A secret is a non-empty string (UTF-8) or a non-empty
 * `Buffer` — the same input shapes as the sibling
 * `SettlementEventDedupe` helper, and deliberately without a length
 * floor: this MAC is integrity protection for a persisted failure
 * ledger, and the backlog contract for this helper rejects only an
 * empty secret, so a shorter caller secret is the caller's risk to
 * take (use a long random secret; the envelope never records how
 * long it was). An empty or wrongly typed secret is a
 * caller-configuration error, thrown before any outbox state is
 * touched.
 */
function outboxSignedSnapshotSecretBytes(secret: unknown): Buffer {
  if (typeof secret === "string") {
    if (secret.length === 0)
      throw new Error(
        "SettlementWebhookOutbox: signed snapshot secret must not be empty",
      );
    return Buffer.from(secret, "utf8");
  }
  if (Buffer.isBuffer(secret)) {
    if (secret.length === 0)
      throw new Error(
        "SettlementWebhookOutbox: signed snapshot secret must not be empty",
      );
    return secret;
  }
  throw new Error(
    `SettlementWebhookOutbox: signed snapshot secret must be a non-empty string or Buffer, got ${typeof secret}`,
  );
}

/**
 * HMAC-SHA256 (hex) over the canonical JSON of an outbox snapshot,
 * using the shared {@link canonicalJsonForSnapshot} form (object keys
 * sorted recursively, array order preserved) — the same canonical
 * form as the sibling `SettlementEventDedupe` envelope, so the two
 * envelopes are verified by the same rule — or, when `expiresAt`
 * is present, over the canonical JSON of `{ expiresAt, snapshot }`,
 * so the expiry timestamp is inside the MAC coverage. Envelopes
 * without `expiresAt` MAC exactly as before, so envelopes exported
 * before this field existed still verify.
 */
function computeOutboxSnapshotMac(
  snapshot: SettlementWebhookOutboxSnapshot,
  secretBytes: Buffer,
  expiresAt?: string,
): string {
  const macInput =
    expiresAt === undefined ? snapshot : { expiresAt, snapshot };
  return createHmac("sha256", secretBytes)
    .update(canonicalJsonForSnapshot(macInput), "utf8")
    .digest("hex");
}

/**
 * In-memory ledger of failed settlement-webhook deliveries, keyed by
 * `(endpoint, eventId)`. `deliverSettlementWebhook` /
 * `deliverSettlementWebhookToMany` only return the outcome of one call
 * — they keep no memory — so a caller whose endpoint fails repeatedly
 * had no ready answer to "which (endpoint, eventId) pairs are still
 * undelivered, and which have exhausted their retries". This class is
 * that answer: record each attempt, ask `pending()` what still needs a
 * retry and `deadLetter()` what needs a human.
 *
 * The outbox records; it never retries on its own. The opt-in
 * {@link retrySettlementWebhookOutbox} runner re-delivers the pending
 * pairs in-process (bounded rounds, exponential backoff, dead letters
 * never retried) for callers that want the loop without hand-writing
 * it; a hand-written loop stays possible too (the caller then owns
 * the backoff policy, the abort signal, and the decision to stop).
 * Either way there is no durable queue and no cross-process retry
 * here, exactly as the README Limitations section says. It is also
 * process-local: a process that dies loses the ledger unless it
 * exported a snapshot first (see
 * {@link SettlementWebhookOutboxSnapshot} for the trusted-configuration
 * caveat), and two processes never see each other's records. The
 * unsigned snapshot is trusted configuration: prefer
 * `exportSignedSnapshot(secret)` /
 * `restoreSignedSnapshot(envelope, secret)` (see
 * {@link SettlementWebhookOutboxSignedSnapshotEnvelope}) whenever the
 * persisted file can be rewritten by anyone without the secret —
 * a rewritten unsigned snapshot silently clears a dead letter or
 * invents failures. A deployment with
 * multiple processes must keep its failure ledger in shared storage
 * (a database outbox table, a queue, …) instead. Within one
 * process the ledger is exact: a pair is pending or dead-lettered
 * exactly as its consecutive-failure count says.
 *
 * Counting rules, mirroring the sibling `SettlementEventDedupe`
 * posture (fail fast on caller bugs, deterministic under an injected
 * clock):
 * - a failed attempt increments the pair's consecutive-failure count
 *   (capped at `maxAttempts` — a dead-lettered pair stays at the cap
 *   while later failures still refresh `lastError`/`lastAt`, so the
 *   record keeps describing the latest failure instead of growing
 *   without bound); the refreshed `lastError` is truncated to
 *   {@link MAX_OUTBOX_ERROR_LENGTH} characters at record time, so
 *   the ledger itself stays bounded too;
 * - the ledger holds at most `maxEntries` pairs (default 10_000):
 *   recording a failure for a new pair evicts dead-lettered pairs
 *   first (oldest `lastAt` first) and only then the oldest pending
 *   pair, so a burst of fresh failures never pushes the ledger past
 *   the cap; restoring an over-capacity snapshot keeps the newest
 *   pairs by `lastAt` instead;
 * - a successful attempt (`ok: true`, or `acknowledge()`) removes the
 *   pair entirely, so a later failure starts counting from 1 again;
 * - `pending()` lists pairs with `attempts < maxAttempts`,
 *   `deadLetter()` lists pairs with `attempts >= maxAttempts`; a pair
 *   is in exactly one of the two lists.
 */
/** Allowlist of `SettlementWebhookOutboxOptions` keys (#1284). */
const SETTLEMENT_WEBHOOK_OUTBOX_OPTION_FIELDS = new Set([
  "maxAttempts",
  "maxEntries",
  "now",
]);
export class SettlementWebhookOutbox {
  private readonly maxAttempts: number;
  private readonly maxEntries: number;
  private readonly clock: () => number;
  /**
   * endpoint -> eventId -> accumulated record. Nested maps (not a
   * joined string key) so no endpoint or eventId text can collide
   * with a separator.
   */
  private readonly records = new Map<
    string,
    Map<string, SettlementWebhookOutboxEntry>
  >();

  constructor(opts: SettlementWebhookOutboxOptions = {}) {
    // A null/non-object options value is a caller bug (#1361): fail
    // closed before any field is read, never as `Cannot convert
    // undefined or null to object` from `Object.keys(opts)` below.
    // `restore()` / `restoreSignedSnapshot()` inherit this guard
    // through this constructor.
    assertWebhookOptionsObject(opts, "SettlementWebhookOutbox");
    // Unknown option keys fail closed (#1284, see
    // SETTLEMENT_WEBHOOK_OUTBOX_OPTION_FIELDS), checked before any
    // field is read: a typo'd `maxAttempt` would otherwise silently
    // fall back to the 3-attempt default, and a typo'd `now` clock
    // on `restoreSignedSnapshot` would silently fall back to
    // `Date.now()` for the envelope-expiry check — the same gap
    // #1265 closed for `SettlementEventDedupe` and #1281 closed for
    // the quorum restore options.
    for (const key of Object.keys(opts)) {
      if (!SETTLEMENT_WEBHOOK_OUTBOX_OPTION_FIELDS.has(key)) {
        throw new Error(
          `SettlementWebhookOutbox: unknown option "${key}"`,
        );
      }
    }
    const maxAttempts = opts.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error(
        "SettlementWebhookOutbox: maxAttempts must be a positive integer",
      );
    }
    const maxEntries = opts.maxEntries ?? 10_000;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error(
        "SettlementWebhookOutbox: maxEntries must be a positive integer",
      );
    }
    if (opts.now !== undefined && typeof opts.now !== "function") {
      throw new Error("SettlementWebhookOutbox: now must be a function");
    }
    this.maxAttempts = maxAttempts;
    this.maxEntries = maxEntries;
    this.clock = opts.now ?? Date.now;
  }

  /**
   * Record one delivery attempt. A failed attempt increments the
   * pair's consecutive-failure count (capped at `maxAttempts`) and
   * refreshes `lastError`/`lastAt`; a successful attempt removes the
   * pair, exactly like `acknowledge()`. Recording a failure for a
   * pair the ledger does not track yet makes room first when the
   * ledger is at `maxEntries` (see `evictForInsert`): dead-lettered
   * pairs go first, oldest `lastAt` first, and only then the oldest
   * pending pair — re-failing a pair already tracked never evicts
   * anything, because the ledger does not grow. A supplied `error`
   * longer than {@link MAX_OUTBOX_ERROR_LENGTH} characters is
   * truncated at record time (see {@link truncateOutboxError}), so
   * the stored `lastError` — and any snapshot exported from it —
   * stays bounded.
   *
   * Caller bugs fail fast: a null/non-object `attempt`, an
   * empty/non-string `endpoint` or `eventId`, an `eventId` longer than
   * {@link MAX_EVENT_ID_LENGTH} characters, a non-boolean `ok`, a
   * non-finite `status`/`at`, or a non-string `error` throws before
   * anything is recorded — silently accepting a malformed attempt
   * would corrupt the ledger for exactly the deliveries that need it
   * most.
   */
  recordAttempt(attempt: SettlementWebhookOutboxAttempt): void {
    // A null/non-object attempt is a caller bug (backlog #1392):
    // fail closed before destructuring, never as `Cannot destructure
    // property 'endpoint' of 'attempt' as it is null`. A string still
    // flows into the field checks below, which reject it as a
    // non-empty `endpoint` — the pre-existing behaviour for that
    // input — and an array is rejected outright, matching the
    // `assertFeeInputs` "arrays are not objects" rule.
    if (
      attempt === null ||
      attempt === undefined ||
      Array.isArray(attempt) ||
      typeof attempt === "number" ||
      typeof attempt === "boolean"
    ) {
      throw new Error(
        `SettlementWebhookOutbox: attempt must be an object, got ${
          attempt === null
            ? "null"
            : Array.isArray(attempt)
              ? "array"
              : typeof attempt
        }`,
      );
    }
    const { endpoint, eventId, ok } = attempt;
    if (typeof endpoint !== "string" || endpoint.length === 0) {
      throw new Error(
        "SettlementWebhookOutbox: endpoint must be a non-empty string",
      );
    }
    if (typeof eventId !== "string" || eventId.length === 0) {
      throw new Error(
        "SettlementWebhookOutbox: eventId must be a non-empty string",
      );
    }
    if (eventId.length > MAX_EVENT_ID_LENGTH) {
      throw new Error(
        `SettlementWebhookOutbox: eventId must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${eventId.length}`,
      );
    }
    if (typeof ok !== "boolean") {
      throw new Error("SettlementWebhookOutbox: ok must be a boolean");
    }
    if (
      attempt.status !== undefined &&
      (!Number.isFinite(attempt.status) ||
        !Number.isInteger(attempt.status))
    ) {
      throw new Error(
        "SettlementWebhookOutbox: status must be a finite integer",
      );
    }
    if (attempt.error !== undefined && typeof attempt.error !== "string") {
      throw new Error("SettlementWebhookOutbox: error must be a string");
    }
    const at = attempt.at ?? this.clock();
    if (!Number.isFinite(at)) {
      throw new Error(
        "SettlementWebhookOutbox: at must be a finite number (milliseconds)",
      );
    }
    if (ok) {
      this.records.get(endpoint)?.delete(eventId);
      if (this.records.get(endpoint)?.size === 0) {
        this.records.delete(endpoint);
      }
      return;
    }
    // Look the pair up before fetching the bucket: eviction below
    // may drop the endpoint's last pair and with it the bucket
    // itself, so the bucket reference must be taken after eviction,
    // not before.
    const prev = this.records.get(endpoint)?.get(eventId);
    // A re-recorded pair only refreshes its own record, so the ledger
    // cannot grow past the cap by re-failing a pair it already tracks.
    // A genuinely new pair makes room first (see `evictForInsert`).
    if (prev === undefined) this.evictForInsert();
    let byEvent = this.records.get(endpoint);
    if (byEvent === undefined) {
      byEvent = new Map<string, SettlementWebhookOutboxEntry>();
      this.records.set(endpoint, byEvent);
    }
    const entry: SettlementWebhookOutboxEntry = {
      endpoint,
      eventId,
      attempts: Math.min((prev?.attempts ?? 0) + 1, this.maxAttempts),
      lastAt: at,
    };
    if (attempt.error !== undefined)
      entry.lastError = truncateOutboxError(attempt.error);
    byEvent.set(eventId, entry);
  }

  /**
   * Drop one tracked `(endpoint, eventId)` pair (and its endpoint
   * bucket when it empties). Shared by eviction and the public
   * removal paths so the nested-map shape stays consistent.
   */
  private removePair(endpoint: string, eventId: string): void {
    const byEvent = this.records.get(endpoint);
    if (byEvent === undefined) return;
    byEvent.delete(eventId);
    if (byEvent.size === 0) this.records.delete(endpoint);
  }

  /**
   * Make room for one new pair before `recordAttempt()` inserts it.
   * Eviction prefers dead-lettered pairs — they have exhausted their
   * retries, so dropping one loses the least actionable record —
   * oldest `lastAt` first within that class; only when no
   * dead-lettered pair remains is the oldest pending pair evicted.
   * Ties in `lastAt` keep insertion order (the first-recorded of the
   * tied pairs goes first), because `Map` iteration is insertion
   * order and a candidate only replaces the current victim when it
   * is strictly better. The loop runs until the ledger is under the
   * cap, so a single insert can never leave `size` above
   * `maxEntries`; it is a no-op while the ledger still fits.
   */
  private evictForInsert(): void {
    while (this.size >= this.maxEntries) {
      let victim: SettlementWebhookOutboxEntry | undefined;
      for (const byEvent of this.records.values()) {
        for (const entry of byEvent.values()) {
          if (victim === undefined) {
            victim = entry;
            continue;
          }
          const entryDead = entry.attempts >= this.maxAttempts;
          const victimDead = victim.attempts >= this.maxAttempts;
          if (entryDead && !victimDead) victim = entry;
          else if (
            entryDead === victimDead &&
            entry.lastAt < victim.lastAt
          )
            victim = entry;
        }
      }
      if (victim === undefined) break;
      this.removePair(victim.endpoint, victim.eventId);
    }
  }

  /**
   * Mark a `(endpoint, eventId)` pair delivered: drop its failure
   * record, so a later failure starts counting from 1 again.
   * Acknowledging an untracked pair is a no-op (there is nothing to
   * clear), never an error — a success for a pair the outbox never
   * saw fail is not a caller bug.
   */
  acknowledge(endpoint: string, eventId: string): void {
    if (typeof endpoint !== "string" || endpoint.length === 0) {
      throw new Error(
        "SettlementWebhookOutbox: endpoint must be a non-empty string",
      );
    }
    if (typeof eventId !== "string" || eventId.length === 0) {
      throw new Error(
        "SettlementWebhookOutbox: eventId must be a non-empty string",
      );
    }
    const byEvent = this.records.get(endpoint);
    if (byEvent === undefined) return;
    byEvent.delete(eventId);
    if (byEvent.size === 0) this.records.delete(endpoint);
  }

  /**
   * Pairs that have failed but not yet exhausted their retries
   * (`attempts < maxAttempts`), in first-recorded order. Each entry
   * is a fresh copy — mutating it does not affect the ledger.
   */
  pending(): SettlementWebhookOutboxEntry[] {
    const out: SettlementWebhookOutboxEntry[] = [];
    for (const byEvent of this.records.values()) {
      for (const entry of byEvent.values()) {
        if (entry.attempts < this.maxAttempts) out.push({ ...entry });
      }
    }
    return out;
  }

  /**
   * Pairs that have exhausted their retries
   * (`attempts >= maxAttempts`), in first-recorded order — the ones
   * that need a human (fix the endpoint, re-issue the event, or
   * accept the loss). Each entry is a fresh copy — mutating it does
   * not affect the ledger.
   */
  deadLetter(): SettlementWebhookOutboxEntry[] {
    const out: SettlementWebhookOutboxEntry[] = [];
    for (const byEvent of this.records.values()) {
      for (const entry of byEvent.values()) {
        if (entry.attempts >= this.maxAttempts) out.push({ ...entry });
      }
    }
    return out;
  }

  /**
   * Move a dead-lettered `(endpoint, eventId)` pair back to pending
   * for a fresh delivery round — the recovery path after the
   * downstream endpoint is fixed. Only a dead-lettered pair can be
   * redriven: redriving a pending pair throws (it still has retries
   * left — wait for them, or let the retry runner spend them) and
   * redriving an untracked pair throws (there is nothing to
   * redrive). The redriven pair keeps its first-recorded position,
   * its `attempts` reset to 0 and its `lastAt` stamped with
   * `opts.now` (default the outbox clock), and it carries no
   * `lastError` — the old error belonged to the exhausted round, and
   * a fresh round has not failed yet. A later failure counts from 1
   * again, exactly like a pair cleared by `acknowledge()`; a success
   * clears it the same way.
   *
   * This is deliberately a manual, per-pair operation, not an
   * automatic retry: the outbox never retries on its own, and a
   * redriven pair re-enters `pending()` (and the
   * `retrySettlementWebhookOutbox` runner's next pass) only because
   * a human decided the endpoint is healthy again. Redrive is
   * distinct from `restore()`: restore replays a persisted ledger
   * with its failure counts intact, redrive starts a new round and
   * discards the old count — so a redriven pair exports with
   * `attempts: 0`, which `restore()` accepts (see
   * {@link SettlementWebhookOutboxSnapshot}).
   *
   * Caller bugs fail fast before anything changes: an empty or
   * non-string `endpoint`/`eventId`, or a non-finite `opts.now`.
   */
  redrive(
    endpoint: string,
    eventId: string,
    opts?: { now?: number },
  ): void {
    if (typeof endpoint !== "string" || endpoint.length === 0) {
      throw new Error(
        "SettlementWebhookOutbox: endpoint must be a non-empty string",
      );
    }
    if (typeof eventId !== "string" || eventId.length === 0) {
      throw new Error(
        "SettlementWebhookOutbox: eventId must be a non-empty string",
      );
    }
    const now = opts?.now ?? this.clock();
    if (typeof now !== "number" || !Number.isFinite(now)) {
      throw new Error(
        "SettlementWebhookOutbox: redrive now must be a finite number (milliseconds)",
      );
    }
    const byEvent = this.records.get(endpoint);
    if (byEvent === undefined) {
      throw new Error(
        "SettlementWebhookOutbox: cannot redrive an untracked pair",
      );
    }
    const entry = byEvent.get(eventId);
    if (entry === undefined) {
      throw new Error(
        "SettlementWebhookOutbox: cannot redrive an untracked pair",
      );
    }
    if (entry.attempts < this.maxAttempts) {
      throw new Error(
        "SettlementWebhookOutbox: cannot redrive a pending pair (only dead-lettered pairs can be redriven)",
      );
    }
    // Map.set on an existing key keeps its first-recorded position,
    // so the redriven pair does not jump the queue.
    byEvent.set(eventId, { endpoint, eventId, attempts: 0, lastAt: now });
  }

  /** Number of tracked `(endpoint, eventId)` pairs (pending + dead-lettered). */
  get size(): number {
    let n = 0;
    for (const byEvent of this.records.values()) n += byEvent.size;
    return n;
  }

  /** Drop every tracked pair. */
  clear(): void {
    this.records.clear();
  }

  /**
   * Point-in-time observability snapshot (see
   * {@link SettlementWebhookOutboxStats}): how many pairs are
   * tracked, how many are still pending vs dead-lettered, and how
   * many failed attempts they carry in total. Pure read — it
   * materializes no lists and changes nothing in the ledger, so a
   * caller that only needs the counts never pays for `pending()` /
   * `deadLetter()` copies. `size` is the same number as the `size`
   * getter.
   */
  stats(): SettlementWebhookOutboxStats {
    let pending = 0;
    let deadLettered = 0;
    let totalAttempts = 0;
    for (const byEvent of this.records.values()) {
      for (const entry of byEvent.values()) {
        if (entry.attempts >= this.maxAttempts) deadLettered++;
        else pending++;
        totalAttempts += entry.attempts;
      }
    }
    return {
      size: pending + deadLettered,
      pending,
      deadLettered,
      totalAttempts,
    };
  }

  /**
   * Export the tracked pairs as a detached, JSON-serializable
   * {@link SettlementWebhookOutboxSnapshot}: persist it before a
   * restart and pass it to `SettlementWebhookOutbox.restore()` at
   * startup so the restart does not forget which deliveries were
   * already failing. The returned object (including every entry) is
   * a fresh copy — mutating it does not affect the ledger.
   */
  exportSnapshot(): SettlementWebhookOutboxSnapshot {
    const entries: SettlementWebhookOutboxEntry[] = [];
    for (const byEvent of this.records.values()) {
      for (const entry of byEvent.values()) entries.push({ ...entry });
    }
    return { v: 1, entries };
  }

  /**
   * Export the current snapshot wrapped in an HMAC-signed envelope
   * (see {@link SettlementWebhookOutboxSignedSnapshotEnvelope}):
   * `{ v: 1, snapshot, mac }` where `mac` is HMAC-SHA256 over the
   * canonical JSON of the snapshot under `secret`. Persist the
   * envelope (plain JSON) before a restart and restore it with
   * {@link SettlementWebhookOutbox.restoreSignedSnapshot} — a process
   * that restarts keeps its pending counts and dead letters, and
   * anyone who rewrites the persisted entries without the secret
   * is caught at restore instead of silently clearing a dead letter
   * (or inventing failures).
   *
   * The secret is never written into the envelope, and the envelope
   * is integrity protection only, not encryption: the endpoints and
   * eventIds inside are wire-visible values, so the envelope itself
   * needs no secrecy, but the secret must be kept where the snapshot
   * writer keeps its other signing-side secrets. An empty secret is a
   * caller-configuration error. The unsigned `exportSnapshot()`
   * path is unchanged: this envelope is opt-in, and a caller that
   * never signs keeps the old trusted-configuration semantics.
   *
   * `opts` optionally bounds the envelope's life
   * (see {@link SignedSnapshotExportOptions}): `expiresAt` (an
   * absolute canonical ISO-8601 UTC timestamp) or `maxAgeMs`
   * (relative to `opts.now`, default `Date.now()`). The timestamp
   * is written into the envelope and covered by the MAC, so it
   * cannot be extended without the secret; an envelope exported
   * with neither option never expires, exactly as before.
   */
  exportSignedSnapshot(
    secret: string | Buffer,
    opts?: SignedSnapshotExportOptions,
  ): SettlementWebhookOutboxSignedSnapshotEnvelope {
    const secretBytes = outboxSignedSnapshotSecretBytes(secret);
    const snapshot = this.exportSnapshot();
    const expiresAt = resolveSignedSnapshotExpiresAt(
      opts,
      "SettlementWebhookOutbox",
    );
    const mac = computeOutboxSnapshotMac(snapshot, secretBytes, expiresAt);
    return expiresAt === undefined
      ? {
          v: 1,
          snapshot,
          mac,
        }
      : {
          v: 1,
          snapshot,
          expiresAt,
          mac,
        };
  }

  /**
   * Rebuild an outbox from a snapshot produced by `exportSnapshot()`
   * (typically after a `JSON.parse` of the persisted form). `opts`
   * configures the *new* outbox (`maxAttempts`/`maxEntries`/`now`)
   * and is validated exactly like the constructor's.
   *
   * The input is untrusted data and is validated strictly: a
   * non-object snapshot, an unknown top-level field, a `v` other than
   * `1`, a non-array `entries`, or a malformed entry (not an object
   * with exactly `endpoint`/`eventId`/`attempts`/`lastAt` plus an
   * optional `lastError`, an empty/non-string `endpoint`, an
   * empty/non-string/overlong `eventId`, a negative or non-integer
   * `attempts`, a non-string `lastError`, a non-finite `lastAt`)
   * throws — a corrupt snapshot fails loudly at startup rather than
   * silently clearing a dead letter. Duplicate `(endpoint, eventId)`
   * pairs collapse to their last occurrence. (`attempts: 0` is valid:
   * it is the shape a redriven pair exports before it fails again —
   * see `redrive()` — so a persisted ledger never loses a pair that
   * was moved back to pending.)
   *
   * An over-capacity snapshot is trimmed to the newest `maxEntries`
   * pairs by `lastAt` (ties break by snapshot order, earliest first),
   * mirroring `SettlementEventDedupe.restore` — a persisted snapshot
   * can never resurrect a ledger past the cap.
   *
   * Whether a restored entry reads as pending or dead-lettered is
   * derived from its `attempts` against the new outbox's
   * `maxAttempts` (see {@link SettlementWebhookOutboxSnapshot}).
   * This covers a single process across its own restart only; see
   * {@link SettlementWebhookOutboxSnapshot} for the multi-instance
   * and trust limits.
   */
  static restore(
    snapshot: unknown,
    opts: SettlementWebhookOutboxOptions = {},
  ): SettlementWebhookOutbox {
    const fail = (detail: string): never => {
      throw new Error(`SettlementWebhookOutbox: invalid snapshot: ${detail}`);
    };
    if (
      typeof snapshot !== "object" ||
      snapshot === null ||
      Array.isArray(snapshot)
    )
      fail("expected an object of the form { v: 1, entries: [...] }");
    const record = snapshot as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key !== "v" && key !== "entries") fail(`unknown field "${key}"`);
    }
    if (record.v !== 1)
      fail(
        `unsupported snapshot version ${JSON.stringify(record.v) ?? String(record.v)} (expected 1)`,
      );
    const rawEntries: unknown = record.entries;
    if (!Array.isArray(rawEntries)) fail("entries must be an array");
    const entriesList = rawEntries as unknown[];
    const parsed: SettlementWebhookOutboxEntry[] = [];
    for (let i = 0; i < entriesList.length; i++) {
      const entry: unknown = entriesList[i];
      if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        fail(`entries[${i}] must be an object`);
      const rec = entry as Record<string, unknown>;
      for (const key of Object.keys(rec)) {
        if (
          key !== "endpoint" &&
          key !== "eventId" &&
          key !== "attempts" &&
          key !== "lastError" &&
          key !== "lastAt"
        )
          fail(`entries[${i}]: unknown field "${key}"`);
      }
      const endpoint: unknown = rec.endpoint;
      const eventId: unknown = rec.eventId;
      const attempts: unknown = rec.attempts;
      const lastError: unknown = rec.lastError;
      const lastAt: unknown = rec.lastAt;
      if (typeof endpoint !== "string" || endpoint === "")
        fail(`entries[${i}]: endpoint must be a non-empty string`);
      if (typeof eventId !== "string" || eventId === "")
        fail(`entries[${i}]: eventId must be a non-empty string`);
      if (
        typeof eventId === "string" &&
        eventId.length > MAX_EVENT_ID_LENGTH
      )
        fail(
          `entries[${i}]: eventId must be at most ${MAX_EVENT_ID_LENGTH} characters, got ${eventId.length}`,
        );
      if (
        typeof attempts !== "number" ||
        !Number.isInteger(attempts) ||
        attempts < 0
      )
        fail(
          `entries[${i}]: attempts must be a non-negative integer`,
        );
      if (lastError !== undefined && typeof lastError !== "string")
        fail(`entries[${i}]: lastError must be a string`);
      if (typeof lastAt !== "number" || !Number.isFinite(lastAt))
        fail(`entries[${i}]: lastAt must be a finite number (milliseconds)`);
      const parsedEntry: SettlementWebhookOutboxEntry = {
        endpoint: endpoint as string,
        eventId: eventId as string,
        attempts: attempts as number,
        lastAt: lastAt as number,
      };
      if (typeof lastError === "string") parsedEntry.lastError = lastError;
      parsed.push(parsedEntry);
    }

    const outbox = new SettlementWebhookOutbox(opts);
    for (const entry of parsed) {
      let byEvent = outbox.records.get(entry.endpoint);
      if (byEvent === undefined) {
        byEvent = new Map<string, SettlementWebhookOutboxEntry>();
        outbox.records.set(entry.endpoint, byEvent);
      }
      // Duplicate pairs collapse to their last occurrence (position
      // and record), mirroring the recency rule in
      // `SettlementEventDedupe.restore`.
      byEvent.delete(entry.eventId);
      byEvent.set(entry.eventId, { ...entry });
    }
    // Trim an over-capacity snapshot to the newest pairs by `lastAt`
    // (ties break by snapshot order, earliest first), mirroring
    // `SettlementEventDedupe.restore`. `restoreSignedSnapshot` funnels
    // through here, so signed restores trim the same way.
    if (outbox.size > outbox.maxEntries) {
      const excess = outbox.size - outbox.maxEntries;
      const all: SettlementWebhookOutboxEntry[] = [];
      for (const byEvent of outbox.records.values()) {
        for (const entry of byEvent.values()) all.push(entry);
      }
      const drop = new Set(
        all
          .map((entry, i) => ({ lastAt: entry.lastAt, i }))
          .sort((a, b) => a.lastAt - b.lastAt || a.i - b.i)
          .slice(0, excess)
          .map(({ i }) => i),
      );
      for (let i = 0; i < all.length; i++) {
        const entry = all[i];
        if (entry === undefined) continue;
        if (drop.has(i)) outbox.removePair(entry.endpoint, entry.eventId);
      }
    }
    return outbox;
  }

  /** Alias of {@link SettlementWebhookOutbox.restore} (snapshot naming). */
  static fromSnapshot(
    snapshot: unknown,
    opts: SettlementWebhookOutboxOptions = {},
  ): SettlementWebhookOutbox {
    return SettlementWebhookOutbox.restore(snapshot, opts);
  }

  /**
   * Rebuild an outbox from a signed envelope produced by
   * {@link SettlementWebhookOutbox.exportSignedSnapshot} (typically
   * after a `JSON.parse` of the persisted form). `opts` configures
   * the *new* outbox (`maxAttempts`/`now`) and is validated exactly
   * like the constructor's. The returned outbox is a fresh object —
   * nothing is installed into any existing outbox, so a failed
   * restore leaves the caller's outboxes untouched.
   *
   * Restore is fail-closed in the same order as the unsigned path,
   * with authenticity checked first: an envelope with an unknown
   * field (including a smuggled `secret`), a version other than
   * `1`, a malformed `mac`, or a MAC that does not match the
   * snapshot under `secret` throws a descriptive configuration
   * `Error` and no outbox is produced — a tampered `attempts`
   * count, a tampered `lastError`/`lastAt`, a tampered
   * `(endpoint, eventId)` key, or a wrong secret all fail here,
   * before any snapshot parsing, so a tampered envelope can never
   * partially install. A MAC-valid envelope whose snapshot is
   * itself malformed then fails through the same strict snapshot
   * validation as {@link SettlementWebhookOutbox.restore}, again
   * with no outbox produced. The MAC comparison is constant-time
   * over equal-length hex digests; a wrong-length `mac` is rejected
   * as malformed before comparison.
   *
   * When the envelope carries `expiresAt`, restore additionally
   * checks it after the MAC — so a tampered timestamp fails as a
   * MAC mismatch first, never as an expiry — and before any
   * snapshot parsing: the envelope is expired only when
   * `now > Date.parse(expiresAt)`, so restoring at exactly
   * `expiresAt` still succeeds, and an expired envelope throws a
   * descriptive `Error` with no outbox produced. The clock is the
   * restore options' `now` (`opts.now`, default `Date.now`), the
   * same clock the restored outbox's attempts are stamped against.
   * An envelope without `expiresAt` never expires.
   *
   * On success the semantics are exactly
   * {@link SettlementWebhookOutbox.restore}'s: duplicate pairs
   * collapse to their last occurrence, an over-capacity snapshot is
   * trimmed to the newest `maxEntries` pairs by `lastAt`, and whether
   * a restored entry reads as pending or dead-lettered is derived
   * from its `attempts` against the new outbox's `maxAttempts`.
   *
   * The unsigned `restore()` and this signed restore do not accept
   * each other's input: an unsigned snapshot has no `mac` (and an
   * `entries` field where the envelope expects `snapshot`), and a
   * signed envelope has fields the unsigned path rejects — so a
   * caller cannot silently downgrade a signed restore to the
   * trusted-configuration path.
   */
  static restoreSignedSnapshot(
    envelope: unknown,
    secret: string | Buffer,
    opts: SettlementWebhookOutboxOptions = {},
  ): SettlementWebhookOutbox {
    const secretBytes = outboxSignedSnapshotSecretBytes(secret);
    const fail = (detail: string): never => {
      throw new Error(
        `SettlementWebhookOutbox: invalid signed snapshot envelope: ${detail}`,
      );
    };
    if (
      typeof envelope !== "object" ||
      envelope === null ||
      Array.isArray(envelope)
    )
      fail("expected an object of the form { v: 1, snapshot, mac }");
    const record = envelope as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (
        key !== "v" &&
        key !== "snapshot" &&
        key !== "mac" &&
        key !== "expiresAt"
      )
        fail(`unknown field "${key}"`);
    }
    if (record.v !== 1)
      fail(
        `unsupported envelope version ${JSON.stringify(record.v) ?? String(record.v)} (expected 1)`,
      );
    const expiresAt = signedSnapshotExpiresAt(record, fail);
    const mac = record.mac;
    if (typeof mac !== "string" || !/^[0-9a-f]{64}$/.test(mac))
      throw new Error(
        "SettlementWebhookOutbox: invalid signed snapshot envelope: mac must be a 64-character lowercase hex HMAC-SHA256 digest",
      );
    const snapshot = record.snapshot;
    if (
      typeof snapshot !== "object" ||
      snapshot === null ||
      Array.isArray(snapshot)
    )
      fail('"snapshot" must be an object');
    const expectedMac = computeOutboxSnapshotMac(
      snapshot as SettlementWebhookOutboxSnapshot,
      secretBytes,
      expiresAt,
    );
    const macBytes = Buffer.from(mac, "hex");
    const expectedBytes = Buffer.from(expectedMac, "hex");
    if (
      macBytes.length !== expectedBytes.length ||
      !timingSafeEqual(macBytes, expectedBytes)
    )
      throw new Error(
        "SettlementWebhookOutbox: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong",
      );
    // MAC verified — now the expiry check, then the same strict
    // structural validation as restore().
    assertSignedSnapshotNotExpired(
      expiresAt,
      signedSnapshotRestoreNow(opts.now, "SettlementWebhookOutbox"),
      "SettlementWebhookOutbox",
    );
    return SettlementWebhookOutbox.restore(snapshot, opts);
  }

  /** Alias of {@link SettlementWebhookOutbox.restoreSignedSnapshot} (snapshot naming). */
  static fromSignedSnapshot(
    envelope: unknown,
    secret: string | Buffer,
    opts: SettlementWebhookOutboxOptions = {},
  ): SettlementWebhookOutbox {
    return SettlementWebhookOutbox.restoreSignedSnapshot(envelope, secret, opts);
  }
}

/* ------------------------------------------------------------------ */
/* Outbox retry runner                                                 */
/* ------------------------------------------------------------------ */

/**
 * One re-delivery attempt by {@link retrySettlementWebhookOutbox}:
 * re-send the settlement event for `(endpoint, eventId)` and report
 * whether the receiver accepted it (`true` = 2xx). The runner does
 * not build or sign the payload — wrap {@link deliverSettlementWebhook}
 * (or any transport that returns a boolean) so the runner stays
 * transport-agnostic and testable with a stub. A resolution to a
 * non-boolean is recorded as a failed attempt for that pair (with a
 * named error) and the run continues with the remaining pairs — it
 * never throws out of the runner (backlog #1420).
 */
export type SettlementWebhookOutboxDeliverOne = (
  endpoint: string,
  eventId: string,
) => Promise<boolean>;

/** Options for {@link retrySettlementWebhookOutbox}. All fields optional. */
export interface SettlementWebhookOutboxRetryOptions {
  /**
   * How many rounds over the pending list to run. Default 1: one pass
   * over whatever is pending when the call starts. Each round
   * re-reads `outbox.pending()`, so pairs acknowledged or
   * dead-lettered in an earlier round are not revisited. Must be a
   * positive integer.
   */
  maxRounds?: number;
  /**
   * Base backoff between rounds in milliseconds. The wait before
   * round `r` (1-based, i.e. the second round waits `backoffMs`, the
   * third `backoffMs * 2`) is `backoffMs * 2^(r-1)` — the same
   * exponential schedule as {@link deliverSettlementWebhook}'s
   * per-attempt backoff. Default 1000. May be 0 in tests. The default
   * sleep caps the armed wait at the Node `setTimeout` ceiling
   * (2^31 - 1 ms, ~24.8 days); an injected `sleepImpl` is the caller's
   * own timer and is not capped by this module.
   */
  backoffMs?: number;
  /**
   * Opt-in jitter, in milliseconds, added on top of each between-rounds
   * backoff (`backoffMs * 2^(r-1) + Math.random() * jitterMs`).
   * Default `0` — the delay schedule is exactly the deterministic
   * backoff sequence. `Math.random` is only de-synchronizing retry
   * schedules, never generating secret material.
   */
  jitterMs?: number;
  /**
   * Maximum number of re-deliveries in flight at once within a round.
   * Default 1 (serial): one pair at a time, in `pending()` order.
   * Set it higher for a bounded pool — a new pair starts only when
   * one settles — the same pool semantics as
   * `DeliverSettlementWebhookToManyOptions.maxConcurrency`, so a
   * 50-pair backlog never opens 50 simultaneous connections. Must be
   * a positive integer when present. Results are reported per pair
   * through the outbox either way; the summary counts do not depend
   * on the concurrency.
   */
  maxConcurrency?: number;
  /**
   * Optional external abort signal. Checked at round boundaries: an
   * abort stops the run before the next round starts (and aborts the
   * between-rounds sleep), and the summary reports `aborted: true`
   * with whatever the earlier rounds already did — acknowledged
   * pairs stay acknowledged, recorded failures stay recorded. A
   * round already in flight runs to its end; the signal does not
   * cancel an in-flight `deliverOne` call itself — a `deliverOne`
   * that wraps `deliverSettlementWebhook` should be passed the same
   * signal so the delivery aborts too.
   */
  signal?: AbortSignal;
  /**
   * Sleep implementation for the between-rounds backoff. Defaults to
   * an abortable `setTimeout` sleep (the same helper
   * {@link deliverSettlementWebhook} uses). Inject a stub in tests
   * to record the delay sequence without waiting, or a custom clock
   * in production. The implementation receives the runner's
   * `signal` and must honor it: a sleep that rejects while the
   * signal is aborted ends the run as `aborted: true`; a sleep that
   * rejects while the signal is NOT aborted is a bug in the sleep
   * implementation and propagates.
   */
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * Clock source (milliseconds since the epoch) for the `at` stamped
   * on the attempts the runner records. Defaults to `Date.now`.
   * Inject a fake clock for deterministic tests. This is the
   * runner's clock only — the outbox keeps the clock it was built
   * with for attempts recorded without an explicit `at`. A reading
   * that is not a finite number throws a configuration error at
   * the round boundary, before any pair in that round is delivered
   * (backlog #1332); a dry run never reads the clock.
   */
  now?: () => number;
  /**
   * Dry-run rehearsal: when `true`, the runner takes one pass over
   * `outbox.pending()` and reports what it would retry — one
   * `{ endpoint, eventId, wouldRetry: true }` entry per pending
   * pair, in `pending()` order, on the summary's `wouldRetry`
   * field — without calling `deliverOne`, recording anything,
   * acknowledging anything, or sleeping. `maxRounds`/`backoffMs`
   * are still validated but unused: with no state change every
   * round would see the same pending list, so a dry run is always
   * a single pass. An already-aborted `signal` reports
   * `aborted: true` with an empty `wouldRetry` list: the abort
   * stops the run before any pair is selected, so nothing would
   * have been retried. Default `false`. Must be a boolean when
   * present.
   */
  dryRun?: boolean;
}

/**
 * One pair a dry run of {@link retrySettlementWebhookOutbox} would
 * have retried. `wouldRetry` answers only "in the pending
 * selection", never "would succeed": the runner never calls
 * `deliverOne` in a dry run, so a pair whose delivery would fail is
 * still listed — exactly like the `wouldAct` results of
 * `actOnStaleEscrows`' dry run.
 */
export interface SettlementWebhookOutboxRetryDryRunEntry {
  /** The endpoint the pair would have been re-delivered to. */
  endpoint: string;
  /** The event the pair would have been re-delivered for. */
  eventId: string;
  /** Always `true`: this pair is in the set the dry run selected. */
  wouldRetry: true;
}

/**
 * Aggregate outcome of {@link retrySettlementWebhookOutbox}. Counts
 * are exact: `attempted` is the number of `deliverOne` calls made,
 * `acknowledged` the number of pairs cleared by a successful
 * re-delivery, and `stillPending`/`deadLettered` are the outbox's
 * own `pending()`/`deadLetter()` lengths when the run ended — so
 * `attempted` always equals the number of re-delivery attempts, and
 * `acknowledged + stillPending + deadLettered` is the number of
 * pairs the run started with, minus any pair that was already
 * dead-lettered (those were never attempted). On a dry run
 * (`opts.dryRun: true`) `attempted` and `acknowledged` are 0 and
 * `wouldRetry` lists the pairs that would have been retried.
 */
export interface SettlementWebhookOutboxRetrySummary {
  /** Number of `deliverOne` calls made. */
  attempted: number;
  /** Number of pairs cleared by a successful re-delivery. */
  acknowledged: number;
  /** Pairs still pending when the run ended (`outbox.pending().length`). */
  stillPending: number;
  /** Pairs dead-lettered when the run ended (`outbox.deadLetter().length`). */
  deadLettered: number;
  /** `true` only when the run stopped early because `signal` aborted. */
  aborted: boolean;
  /**
   * Dry-run only: the pairs a dry run would have retried, in
   * `pending()` order — one `{ endpoint, eventId, wouldRetry: true }`
   * entry per pair pending when the call started. Absent on live
   * runs (a live summary never carries it, so `attempted` stays the
   * exact count of `deliverOne` calls made). An aborted dry run
   * reports an empty list: the abort stops the run before any pair
   * is selected. Each entry is a fresh object — mutating it does
   * not affect the ledger.
   */
  wouldRetry?: SettlementWebhookOutboxRetryDryRunEntry[];
}

/**
 * Re-deliver a {@link SettlementWebhookOutbox}'s pending pairs — the
 * opt-in retry loop for the failure ledger, so callers do not have to
 * hand-write the same loop (and hand-write its two easiest mistakes:
 * retrying a dead letter, and forgetting to clear a pair after a
 * success).
 *
 * Semantics, mirroring the outbox's own counting rules:
 * - Each round works on a fresh `outbox.pending()` snapshot: pairs
 *   already dead-lettered are never re-delivered, and a pair that
 *   dead-letters mid-run (its `recordAttempt` hits `maxAttempts`)
 *   is not revisited by a later round.
 * - A successful re-delivery (`deliverOne` resolves `true`) calls
 *   `outbox.acknowledge(endpoint, eventId)`, clearing the pair so a
 *   later failure counts from 1 again.
 * - A failed re-delivery (`false`, a `deliverOne` that throws, or
 *   a `deliverOne` that resolves to a non-boolean) calls
 *   `outbox.recordAttempt({ endpoint, eventId, ok: false,
 *   error?, at })`, pushing the pair one step toward the dead
 *   letter; a thrown error is recorded with its message, and a
 *   non-boolean resolution with a named `deliverOne must resolve
 *   to a boolean, got …` error — neither crashes the run
 *   (backlog #1420, mirroring dataquest #1407). A misshapen
 *   return from one transport must not abort the whole round and
 *   starve the remaining pairs.
 * - Between rounds the runner sleeps the exponential backoff
 *   (`backoffMs * 2^(r-1)`, plus opt-in `jitterMs`); with the
 *   default `maxRounds: 1` there is no sleep at all.
 * - `signal` aborts at round boundaries (see
 *   {@link SettlementWebhookOutboxRetryOptions.signal}): already-made
 *   attempts keep their results, and the summary reports
 *   `aborted: true`.
 * - The runner clock is resolved once per round, before any pair
 *   in that round is delivered: a non-finite reading throws a
 *   configuration error and the run fails there, with earlier
 *   rounds' attempts kept in the ledger (backlog #1332). A dry
 *   run never reads the clock.
 * - Dry run (`opts.dryRun: true`): the safe rehearsal port — one
 *   pass over `outbox.pending()` is reported as `wouldRetry`
 *   entries on the summary, and nothing is delivered, recorded,
 *   acknowledged, or slept. A dry run never changes the ledger,
 *   so rehearsing and then running the live retry still delivers
 *   every pair.
 *
 * Honest limits: the runner is in-process only — it retries the
 * pairs this process's outbox holds, and a process that dies loses
 * the ledger unless it exported a snapshot first (see the outbox's
 * snapshot methods). It introduces no durable queue: the runner
 * never persists anything, and `maxRounds` bounds the loop so a
 * run cannot spin forever on a permanently-down endpoint. A
 * deployment that needs retries across restarts or processes must
 * build them over shared storage (a database outbox table, a
 * queue, …) instead.
 */

/**
 * Resolve one reading of the retry runner's clock, fail-closed
 * (backlog #1332, same contract as
 * {@link SettlementEventDedupe}'s `resolveNow`): the reading must
 * be a finite number of milliseconds since the epoch. A bad clock
 * throws a configuration `Error` here — at the round boundary,
 * before any pair in that round is delivered — instead of
 * surfacing mid-round as `recordAttempt`'s "at must be a finite
 * number", which escapes the per-pair worker, rejects the
 * runner's `Promise.all`, and kills the whole multi-pair run
 * with no summary. The resolved value is the `at` stamped on
 * every attempt the round records, so a clock that goes bad
 * mid-round cannot corrupt this round's ledger: the failure
 * surfaces at the next round's boundary, with earlier rounds'
 * results kept.
 */
function resolveRunnerNow(clock: () => number): number {
  const t = clock();
  if (typeof t !== "number" || !Number.isFinite(t)) {
    throw new Error(
      `retrySettlementWebhookOutbox: now must return a finite number of milliseconds since the epoch, got ${String(t)}`,
    );
  }
  return t;
}

export async function retrySettlementWebhookOutbox(
  outbox: SettlementWebhookOutbox,
  deliverOne: SettlementWebhookOutboxDeliverOne,
  opts: SettlementWebhookOutboxRetryOptions = {},
): Promise<SettlementWebhookOutboxRetrySummary> {
  if (!(outbox instanceof SettlementWebhookOutbox)) {
    throw new Error(
      "retrySettlementWebhookOutbox: outbox must be a SettlementWebhookOutbox",
    );
  }
  if (typeof deliverOne !== "function") {
    throw new Error(
      "retrySettlementWebhookOutbox: deliverOne must be a function",
    );
  }
  const maxRounds = opts.maxRounds ?? 1;
  if (!Number.isInteger(maxRounds) || maxRounds < 1) {
    throw new Error(
      `retrySettlementWebhookOutbox: maxRounds must be a positive integer, got ${String(
        opts.maxRounds,
      )}`,
    );
  }
  const backoffMs = opts.backoffMs ?? 1000;
  if (!Number.isFinite(backoffMs) || backoffMs < 0) {
    throw new Error(
      `retrySettlementWebhookOutbox: backoffMs must be a non-negative number, got ${String(
        opts.backoffMs,
      )}`,
    );
  }
  const jitterMs = opts.jitterMs ?? 0;
  if (!Number.isFinite(jitterMs) || jitterMs < 0) {
    throw new Error(
      `retrySettlementWebhookOutbox: jitterMs must be a non-negative number, got ${String(
        opts.jitterMs,
      )}`,
    );
  }
  const maxConcurrency = opts.maxConcurrency ?? 1;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new Error(
      `retrySettlementWebhookOutbox: maxConcurrency must be a positive integer, got ${String(
        opts.maxConcurrency,
      )}`,
    );
  }
  if (opts.signal !== undefined && !(opts.signal instanceof AbortSignal)) {
    throw new Error(
      `retrySettlementWebhookOutbox: signal must be an AbortSignal, got ${String(
        opts.signal,
      )}`,
    );
  }
  if (opts.sleepImpl !== undefined && typeof opts.sleepImpl !== "function") {
    throw new Error(
      "retrySettlementWebhookOutbox: sleepImpl must be a function",
    );
  }
  if (opts.now !== undefined && typeof opts.now !== "function") {
    throw new Error(
      "retrySettlementWebhookOutbox: now must be a function",
    );
  }
  if (opts.dryRun !== undefined && typeof opts.dryRun !== "boolean") {
    throw new Error(
      `retrySettlementWebhookOutbox: dryRun must be a boolean, got ${String(
        opts.dryRun,
      )}`,
    );
  }
  const signal = opts.signal;
  const clock = opts.now ?? Date.now;
  const sleep = opts.sleepImpl ?? sleepAbortable;

  if (opts.dryRun === true) {
    // Rehearsal only: report what one pass over the current pending
    // list would retry. No deliverOne call, no ledger write, no
    // sleep — and no rounds, since with no state change every round
    // would see the same list. An already-aborted signal stops the
    // run before any pair is selected, so nothing would be retried.
    if (signal?.aborted) {
      return {
        attempted: 0,
        acknowledged: 0,
        stillPending: outbox.pending().length,
        deadLettered: outbox.deadLetter().length,
        aborted: true,
        wouldRetry: [],
      };
    }
    return {
      attempted: 0,
      acknowledged: 0,
      stillPending: outbox.pending().length,
      deadLettered: outbox.deadLetter().length,
      aborted: false,
      wouldRetry: outbox.pending().map((entry) => ({
        endpoint: entry.endpoint,
        eventId: entry.eventId,
        wouldRetry: true as const,
      })),
    };
  }

  let attempted = 0;
  let acknowledged = 0;
  let aborted = false;

  for (let round = 0; round < maxRounds; round++) {
    // Round boundary: an abort stops the run before the next round
    // starts; whatever earlier rounds did stays recorded.
    if (signal?.aborted) {
      aborted = true;
      break;
    }
    const entries = outbox.pending();
    if (entries.length === 0) break;
    // One clock reading per round, resolved before any pair in
    // this round is delivered (backlog #1332): a non-finite
    // reading fails the run here as a configuration error, and
    // the resolved value stamps every attempt this round
    // records. A clock that goes bad mid-run therefore fails at
    // the next round's boundary, with earlier rounds' results
    // kept in the ledger.
    const roundNow = resolveRunnerNow(clock);
    // Bounded pool over this round's snapshot (default serial): a
    // worker takes the next entry only when one settles, and the
    // single-worker loop assigns indices without awaiting between
    // read and increment, so no two workers take one entry. The
    // snapshot is per round — a pair acknowledged or dead-lettered
    // here is not revisited by a later round.
    let next = 0;
    const runWorker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= entries.length) return;
        const entry = entries[index];
        // Unreachable after the length check above, but `continue`
        // (not `return`) so a missing entry could never starve the
        // remaining entries by ending this worker early.
        if (entry === undefined) continue;
        let ok: boolean;
        try {
          ok = await deliverOne(entry.endpoint, entry.eventId);
        } catch (err) {
          // A throwing deliverOne is a failed attempt, not a runner
          // crash: record it with the error message and keep going.
          attempted += 1;
          outbox.recordAttempt({
            endpoint: entry.endpoint,
            eventId: entry.eventId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            at: roundNow,
          });
          continue;
        }
        // A `deliverOne` that resolves to a non-boolean is a failed
        // attempt for this pair only, not a runner crash (backlog
        // #1420, mirroring dataquest #1407): record it with a named
        // error and keep going, so one misshapen transport return
        // cannot abort the whole round and starve the remaining
        // pairs.
        attempted += 1;
        if (typeof ok !== "boolean") {
          outbox.recordAttempt({
            endpoint: entry.endpoint,
            eventId: entry.eventId,
            ok: false,
            error: `retrySettlementWebhookOutbox: deliverOne must resolve to a boolean, got ${typeof ok}`,
            at: roundNow,
          });
          continue;
        }
        if (ok) {
          outbox.acknowledge(entry.endpoint, entry.eventId);
          acknowledged += 1;
        } else {
          outbox.recordAttempt({
            endpoint: entry.endpoint,
            eventId: entry.eventId,
            ok: false,
            at: roundNow,
          });
        }
      }
    };
    const workerCount = Math.min(maxConcurrency, entries.length);
    await Promise.all(
      Array.from({ length: workerCount }, () => runWorker()),
    );
    if (round + 1 < maxRounds) {
      // Between-rounds backoff. A sleep that rejects while the
      // signal is aborted ends the run at this boundary; any other
      // sleep failure is a bug in the sleep implementation and
      // propagates instead of being masked as an abort.
      try {
        await sleep(jitteredBackoffMs(round, backoffMs, jitterMs), signal);
      } catch (err) {
        if (signal?.aborted) {
          aborted = true;
          break;
        }
        throw err;
      }
    }
  }

  return {
    attempted,
    acknowledged,
    stillPending: outbox.pending().length,
    deadLettered: outbox.deadLetter().length,
    aborted,
  };
}

/* ------------------------------------------------------------------ */
/* Delivery                                                            */
/* ------------------------------------------------------------------ */

/**
 * Minimal `fetch` shape {@link deliverSettlementWebhook} depends on. The
 * global `fetch` satisfies it; inject a stub in tests so delivery can be
 * exercised with no network at all, or a custom transport (proxy, mTLS,
 * record/replay) in production. The dataquest sibling
 * (`PayoutWebhookFetchImpl`) uses the same signature.
 */
export type SettlementWebhookFetchImpl = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

/**
 * Options for {@link deliverSettlementWebhook}. All fields optional.
 * Unknown keys fail closed (#1275): an option name the function does
 * not know throws `cannot deliver settlement webhook: unknown option
 * "<key>"` before any request is made, so a typo'd `timeouMs` is
 * reported as itself instead of silently running with the default
 * 10s timeout.
 */
export interface DeliverWebhookOptions {
  /**
   * Retries after the initial attempt. Default 3 (up to 4 total attempts).
   * Must be a non-negative integer; `0` disables retries.
   */
  retries?: number;
  /**
   * Base backoff between retries in milliseconds. Retry n (1-based) waits
   * `backoffMs * 2^(n-1)`. Default 1000. May be 0 in tests. The armed
   * sleep is capped at the Node `setTimeout` ceiling (2^31 - 1 ms,
   * ~24.8 days): an exponential schedule that grows past it waits the
   * ceiling instead of misfiring after 1ms — a long retry stays a long
   * retry, never an immediate one.
   */
  backoffMs?: number;
  /**
   * Per-attempt request timeout in milliseconds. Default 10000. The
   * armed timer is capped at the Node `setTimeout` ceiling (2^31 - 1 ms):
   * a larger value still reports itself in the timeout error text, but
   * the timer that enforces it never exceeds the ceiling.
   */
  timeoutMs?: number;
  /**
   * Cap, in milliseconds, on the `Retry-After` wait honored on a 429.
   * A faulty or malicious server can answer `Retry-After: 31536000`; without
   * a cap the delivery promise would sleep for a year before the next
   * attempt. The
   * hint is clamped with `Math.min` before sleeping; default 60000.
   * Must be a finite non-negative number (`0` disables any Retry-After
   * wait, retrying immediately). Only the 429 hint is clamped by this
   * cap — the exponential backoff used when the hint is absent/unparsable
   * is unaffected by it. (Every wait is still bounded by the Node
   * `setTimeout` ceiling; see `sleepAbortable`.)
   */
  maxRetryDelayMs?: number;
  /**
   * Opt-in jitter, in milliseconds, added on top of the exponential
   * backoff between retries. Default `0` — the delay schedule is
   * exactly the deterministic backoff sequence and behavior is
   * unchanged. When greater than `0`, each backoff wait becomes
   * `backoffMs * 2^(n-1) + Math.random() * jitterMs` (n is the 1-based
   * retry number), spreading retries that failed together (a
   * thundering herd after the receiver restarts) across the
   * `[backoff, backoff + jitterMs]` window. `Math.random` is used
   * only for de-synchronization — never for secrets or signatures —
   * so a non-cryptographic RNG is fine. A 429 `Retry-After` hint is
   * the receiver's own prescribed time and is always waited exactly,
   * with no jitter added. Must be a finite non-negative number.
   */
  jitterMs?: number;
  /**
   * Optional external abort signal. Wired into both the in-flight request
   * and the backoff sleep between retries: aborting the signal ends the
   * whole delivery (no further attempts) and the returned promise rejects
   * with `webhook delivery aborted`. The per-attempt `timeoutMs` still
   * applies independently. Any non-`AbortSignal` value is a config error.
   */
  signal?: AbortSignal;
  /**
   * Explicit opt-in for plaintext `http://` delivery. Defaults to
   * `false`: an `http:` endpoint URL is refused before any request is
   * made, because the settlement payload (full amount breakdown) and the
   * `X-Signature` header are trivially copyable — and replayable — over
   * plaintext. Pass `true` for local development loopback servers or
   * other endpoints you know are safe. `https:` URLs are never gated by
   * this flag. Honest limit: the refusal only blocks plaintext; it does
   * not validate certificates or pin TLS.
   */
  allowInsecureHttp?: boolean;
  /**
   * Fetch implementation. Defaults to the global `fetch`. Inject a stub
   * in tests to exercise delivery with no network at all, or a custom
   * transport (proxy, mTLS, record/replay) in production. The timeout
   * and external `signal` are still enforced by the caller: the
   * implementation receives the per-attempt `AbortSignal` in `init`
   * and is expected to honor it, exactly like the global `fetch` —
   * an implementation that ignores its signal cannot be force-stopped
   * by a timeout or an abort either. A non-function value is a
   * configuration error thrown before any request is made.
   */
  fetchImpl?: SettlementWebhookFetchImpl;
  /**
   * Sleep implementation for the backoff wait between retries.
   * Defaults to an abortable `setTimeout` sleep (see
   * `sleepAbortable`). Inject a stub in tests to record the exact
   * delay schedule without really waiting, or a custom clock in
   * production. The implementation receives the delivery's `signal`
   * and must honor it: a sleep that rejects while the signal is
   * aborted ends the delivery with `webhook delivery aborted`; a
   * sleep that rejects while the signal is NOT aborted is a bug in
   * the sleep implementation and propagates. An injected sleep is
   * the caller's own timer and is not capped by this module — the
   * Node `setTimeout` ceiling applies only to the default sleep.
   * Shape note: this takes `(ms, signal?)`, the same shape the
   * outbox retry runner (`retrySettlementWebhookOutbox`) uses; the
   * dataquest sibling (`DeliverPayoutWebhookOptions.sleepImpl`)
   * takes `(ms)` only, with no signal, because its delivery
   * reports outcomes instead of throwing on abort.
   */
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Result of a successful {@link deliverSettlementWebhook} call. */
export interface WebhookDeliveryResult {
  /** HTTP status of the attempt that succeeded (2xx). */
  status: number;
  /** Total HTTP attempts made, including the initial one. */
  attempts: number;
}

/**
 * Parse a `Retry-After` header value into a wait in milliseconds.
 * Accepts delay-seconds (a non-negative number) or an HTTP-date.
 * Returns `undefined` when the value is absent or unparsable, in which case
 * the caller falls back to exponential backoff. A past HTTP-date yields 0
 * (retry immediately) rather than a negative sleep.
 * `nowMs` must be a finite epoch-millisecond number: a non-finite clock
 * (NaN, Infinity, or a non-number) throws instead of letting the HTTP-date
 * branch return NaN, which `retryDelayMs` would pass through to
 * `setTimeout(NaN)` — silently collapsing a server-prescribed 429 backoff
 * into an immediate retry. The check runs before any parsing, so the
 * delay-seconds path and an absent value fail closed on a broken clock too.
 * `value` must be a string when present: `null`/`undefined` still return
 * `undefined` (no hint), but a non-string (a number, boolean, object, or
 * symbol handed in by a caller that parsed the header itself) throws
 * `parseRetryAfter: value must be a string, got …` instead of dying as a
 * bare `TypeError` from `value.trim()` — a garbage *string* ("banana")
 * still returns `undefined` and falls back to exponential backoff, because
 * an unparsable value is tolerated but a wrong-typed value is a caller bug.
 * The returned delay is clamped to the Node `setTimeout` ceiling
 * (`MAX_NODE_TIMER_MS`, 2^31 - 1 ms, about 24.8 days) via
 * {@link clampTimerMs}: a server hint beyond the ceiling waits the ceiling
 * instead of misfiring after ~1ms, so the exported value is always a delay
 * a direct caller can arm with `setTimeout` as-is. Values at or below the
 * ceiling pass through unchanged.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
    throw new Error(
      `parseRetryAfter: nowMs must be a finite epoch-millisecond number, got ${String(nowMs)}`,
    );
  }
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new Error(
      `parseRetryAfter: value must be a string, got ${value === null ? "null" : typeof value}`,
    );
  }
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0)
      return clampTimerMs(seconds * 1000);
    return undefined;
  }
  // "-5" is neither a legal delay-seconds value nor a date; Date.parse
  // would happily read it as a year, so reject signed numbers explicitly.
  if (/^[+-]/.test(trimmed)) return undefined;
  const when = Date.parse(trimmed);
  if (Number.isNaN(when)) return undefined;
  // Same ceiling as the delay-seconds branch: a far-future HTTP-date is
  // the same misfire hazard (the dataquest mirror, backlog #1471, clamps
  // both branches for the same reason).
  return clampTimerMs(Math.max(0, when - nowMs));
}

/**
 * Exponential backoff with opt-in jitter for retry `attemptIndex`
 * (0-based): `backoffMs * 2^attemptIndex`, plus a uniform
 * `Math.random() * jitterMs` spread when `jitterMs > 0`. The default
 * `jitterMs` of `0` keeps the deterministic pure-exponential schedule;
 * the jitter is never applied to a 429 `Retry-After` hint, which is
 * computed by {@link retryDelayMs} separately. The value returned here
 * is a requested wait, not the armed one: `sleepAbortable` caps it at
 * the Node `setTimeout` ceiling (2^31 - 1 ms) before arming the timer.
 */
function jitteredBackoffMs(
  attemptIndex: number,
  backoffMs: number,
  jitterMs: number,
): number {
  const backoff = backoffMs * 2 ** attemptIndex;
  if (jitterMs <= 0) return backoff;
  // Math.random is only de-synchronizing retry schedules (spreading a
  // thundering herd), never generating secret material — a
  // non-cryptographic RNG is fine here.
  return backoff + Math.random() * jitterMs;
}

/**
 * Wait before the next retry: a 429 `Retry-After` hint wins over backoff,
 * clamped to `maxRetryDelayMs` so a runaway hint can never stall delivery
 * longer than the caller allows. The hint is the receiver's own
 * prescribed time and is waited exactly — no jitter is added on top.
 */
function retryDelayMs(
  response: Response,
  attempt: number,
  backoffMs: number,
  maxRetryDelayMs: number,
  jitterMs: number,
): number {
  if (response.status === 429) {
    const hinted = parseRetryAfter(response.headers.get("retry-after"));
    if (hinted !== undefined) return Math.min(hinted, maxRetryDelayMs);
  }
  return jitteredBackoffMs(attempt, backoffMs, jitterMs);
}

/**
 * Largest delay `setTimeout` can actually arm: Node stores timer delays
 * in a 32-bit signed integer, so anything above `2^31 - 1` ms (~24.8 days)
 * triggers a `TimeoutOverflowWarning` and fires after 1ms instead of the
 * requested wait (verified on this machine: `setTimeout(3e9)` warns and
 * fires after ~1ms). A backoff computed as `backoffMs * 2^attempt` grows
 * past the ceiling from ordinary-looking options (`backoffMs: 60_000`
 * with `retries: 17` reaches 3,932,160,000ms), and a caller-supplied
 * `timeoutMs`/`overallDeadlineMs` above the ceiling would likewise
 * misfire as a 1ms timeout. Every timer this module arms is therefore
 * clamped to this ceiling at the `setTimeout` call site: the wait still
 * happens (a long retry stays a long retry, never an immediate one),
 * only capped at the longest delay the platform can honor. Error
 * messages keep reporting the configured value; only the armed timer
 * is capped.
 */
const MAX_NODE_TIMER_MS = 2 ** 31 - 1;

/**
 * Clamp a caller-supplied wait to the longest delay `setTimeout` can
 * arm. Values at or below the ceiling pass through unchanged, so small
 * backoffs and timeouts keep their exact schedule.
 */
function clampTimerMs(ms: number): number {
  return Math.min(ms, MAX_NODE_TIMER_MS);
}

/**
 * Sleep between retries, interruptible by an external abort signal.
 * Rejects with `webhook delivery aborted` if the signal is already aborted
 * or aborts while the sleep is pending (the pending timer is cleared, so no
 * further attempt fires). Without a signal this is a plain sleep. The
 * armed timer is clamped to the Node `setTimeout` ceiling
 * (`MAX_NODE_TIMER_MS`): an exponential backoff that grows past it waits
 * the ceiling instead of misfiring after 1ms.
 */
function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("webhook delivery aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("webhook delivery aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, clampTimerMs(ms));
    // The timer deliberately stays ref'd: an awaited delivery must keep
    // the process alive until the backoff settles. With an unref'd timer
    // the event loop can drain mid-backoff (stubbed fetch, no live
    // sockets) and the delivery promise then never settles.
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** An error thrown by delivery, annotated with its real attempt count. */
type DeliveryError = Error & { attempts?: number; status?: number };

/**
 * Annotate a delivery error with the number of HTTP attempts actually
 * made (and the last HTTP status, when a response caused the failure).
 * The public single-endpoint API throws plain errors with unchanged
 * messages; the annotation exists so the fan-out wrapper can report
 * truthful per-endpoint `attempts`/`status` without re-implementing —
 * or parsing — the delivery loop.
 */
function withDeliveryOutcome(
  err: Error,
  attempts: number,
  status?: number,
): DeliveryError {
  const annotated = err as DeliveryError;
  annotated.attempts = attempts;
  if (status !== undefined) annotated.status = status;
  return annotated;
}

/** Allowlist of `DeliverWebhookOptions` keys (#1275). */
const DELIVER_WEBHOOK_OPTION_FIELDS = new Set([
  "retries",
  "backoffMs",
  "timeoutMs",
  "maxRetryDelayMs",
  "jitterMs",
  "signal",
  "allowInsecureHttp",
  "fetchImpl",
  "sleepImpl",
]);
/** Allowlist of `DeliverSettlementWebhookToManyOptions` keys (#1275): the single-delivery keys plus the fan-out keys. */
const DELIVER_TO_MANY_OPTION_FIELDS = new Set([
  ...DELIVER_WEBHOOK_OPTION_FIELDS,
  "now",
  "eventId",
  "maxEndpoints",
  "maxConcurrency",
  "overallDeadlineMs",
]);
/** Allowlist of `SettlementWebhookEndpoint` keys (#1275). */
const SETTLEMENT_WEBHOOK_ENDPOINT_FIELDS = new Set([
  "url",
  "secret",
  "signingKey",
  "retries",
  "backoffMs",
  "timeoutMs",
  "maxRetryDelayMs",
  "jitterMs",
  "signal",
  "allowInsecureHttp",
  "fetchImpl",
  "sleepImpl",
]);

function assertDeliverSignalType(signal: unknown): void {
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new Error(
      `cannot deliver settlement webhook: signal must be an AbortSignal, got ${String(
        signal,
      )}`,
    );
  }
}

function assertDeliverAllowInsecureHttpType(value: unknown): void {
  if (value !== undefined && typeof value !== "boolean") {
    throw new Error(
      `cannot deliver settlement webhook: allowInsecureHttp must be a boolean, got ${String(
        value,
      )}`,
    );
  }
}

function assertDeliverFetchImplType(value: unknown): void {
  if (value !== undefined && typeof value !== "function") {
    throw new Error(
      `cannot deliver settlement webhook: fetchImpl must be a function, got ${String(
        value,
      )}`,
    );
  }
}

function assertDeliverSleepImplType(value: unknown): void {
  if (value !== undefined && typeof value !== "function") {
    throw new Error(
      `cannot deliver settlement webhook: sleepImpl must be a function, got ${String(
        value,
      )}`,
    );
  }
}

/**
 * Validate the numeric delivery options (after defaults are applied).
 * Shared by {@link deliverSettlementWebhook} and the fan-out wrapper,
 * which validates the call-level options once, up front.
 */
function assertDeliverOptionValues(
  options: DeliverWebhookOptions,
  resolved: {
    retries: number;
    backoffMs: number;
    timeoutMs: number;
    maxRetryDelayMs: number;
    jitterMs: number;
  },
): void {
  if (!Number.isInteger(resolved.retries) || resolved.retries < 0) {
    throw new Error(
      `cannot deliver settlement webhook: retries must be a non-negative integer, got ${String(
        options.retries,
      )}`,
    );
  }
  if (!Number.isFinite(resolved.backoffMs) || resolved.backoffMs < 0) {
    throw new Error(
      `cannot deliver settlement webhook: backoffMs must be a non-negative number, got ${String(
        options.backoffMs,
      )}`,
    );
  }
  if (!Number.isFinite(resolved.timeoutMs) || resolved.timeoutMs <= 0) {
    throw new Error(
      `cannot deliver settlement webhook: timeoutMs must be a positive number, got ${String(
        options.timeoutMs,
      )}`,
    );
  }
  if (!Number.isFinite(resolved.maxRetryDelayMs) || resolved.maxRetryDelayMs < 0) {
    throw new Error(
      `cannot deliver settlement webhook: maxRetryDelayMs must be a non-negative number, got ${String(
        options.maxRetryDelayMs,
      )}`,
    );
  }
  if (!Number.isFinite(resolved.jitterMs) || resolved.jitterMs < 0) {
    throw new Error(
      `cannot deliver settlement webhook: jitterMs must be a non-negative number, got ${String(
        options.jitterMs,
      )}`,
    );
  }
}

/**
 * POST the signed webhook to `url` as JSON with the `X-Signature` header.
 *
 * Every attempt also carries an `X-Event-Id` header whose value is exactly
 * the payload's `eventId` — the same value on every retry, since retries
 * re-send the identical webhook. The header exists so a gateway or
 * receiver that deduplicates on a header can do so without parsing the
 * body first (and still can when body parsing fails). It is a transport
 * hint only: it is NOT covered by the signature, which covers the body
 * alone, so a receiver must still verify the signature and then trust
 * the body's `eventId`, never the header, as the deduplication key.
 *
 * Every attempt also carries an `Idempotency-Key` header with exactly the
 * same value — the payload's `eventId`, identical on every retry and on
 * every fan-out endpoint (fan-out shares one logical event). There is no
 * opt-out: the header is always sent. It exists for receivers that
 * deduplicate on the standard payment-gateway `Idempotency-Key` header
 * rather than on a vendor-specific header; like `X-Event-Id`, it is a
 * transport hint only, NOT covered by the signature, so a receiver must
 * verify the signature and then trust the body's `eventId`, never the
 * header, as the deduplication key.
 *
 * An Ed25519-signed webhook (backlog #1567) additionally carries an
 * `X-Key-Id: <keyId>` header, so the receiver can resolve the signing
 * key before verifying; HMAC webhooks omit it. Like `X-Event-Id`, it
 * is a transport-layer hint, not covered by the signature: a receiver
 * must verify the signature over the raw body and treat a header
 * value that disagrees with the verified body as untrusted.
 *
 * The request body is byte-identical to what `buildSettlementWebhook`
 * signed, so the receiver can verify it over the raw bytes.
 *
 * Retry policy:
 * - 2xx → success, returned as `{ status, attempts }`.
 * - 429 and 5xx / network errors (including timeouts) → retried with
 *   exponential backoff, up to `retries` additional attempts. A 429
 *   `Retry-After` response header (delay seconds or an HTTP-date) takes
 *   precedence over the computed backoff; an absent or unparsable value
 *   falls back to `backoffMs * 2^(n-1)`. The honored hint is clamped to
 *   `maxRetryDelayMs` (default 60s), so a faulty or hostile server cannot
 *   stall delivery beyond the cap. Opt-in `jitterMs` spreads each
 *   backoff wait by up to that many extra milliseconds
 *   (`backoffMs * 2^(n-1) + Math.random() * jitterMs`, default 0 for the
 *   exact deterministic schedule); it is never added to a `Retry-After`
 *   hint, which is waited exactly. Every wait is additionally capped at
 *   the Node `setTimeout` ceiling (2^31 - 1 ms, ~24.8 days), so an
 *   exponential schedule that grows past it waits the ceiling instead
 *   of misfiring after 1ms.
 * - Other 3xx/4xx (400, 404, …) → the request itself is at fault; throws
 *   immediately, no retry. Redirects are never followed (`redirect:
 *   "manual"`): a 3xx response is returned as-is and lands in this branch,
 *   so the signed payload is never re-posted to a redirect target URL —
 *   the caller must fix the endpoint.
 *
 * When every attempt fails, throws
 * `webhook delivery to <url> failed after <n> attempts: <last cause>`.
 * A per-attempt timeout surfaces as `webhook delivery timed out after
 * <timeoutMs>ms`. An external `signal` aborts the in-flight request and any
 * pending backoff sleep alike — no further attempts are made, and the
 * promise rejects with `webhook delivery aborted` (an abort is a caller
 * request to stop, never retried). Invalid options throw a
 * `cannot deliver settlement webhook: …` config error before any request
 * is made.
 *
 * Transport security: `http:` endpoint URLs are refused by default
 * (`allowInsecureHttp` must be explicitly `true` to opt out) — the
 * signed settlement payload plus the `X-Signature` header are replayable
 * over plaintext, so delivery over the clear is a real replay threat.
 * The refusal only blocks plaintext transport; it does not validate
 * certificates or pin TLS.
 *
 * Transport injection: `fetchImpl` replaces the global `fetch` for every
 * attempt (same `(url: string, init)` shape). Inject a stub in tests or
 * a custom transport in production; the per-attempt timeout and the
 * external `signal` are still wired into `init.signal`, so the
 * implementation must honor it like the global `fetch` does.
 *
 * Sleep injection: `sleepImpl` replaces the default abortable
 * `setTimeout` sleep for the backoff wait between retries. Inject a
 * recording sleep in tests to assert the exact delay schedule — the
 * exponential backoff sequence, or a 429 `Retry-After` hint clamped
 * by `maxRetryDelayMs` — without really waiting; the delivery makes
 * the same attempts in the same order either way. The injected sleep
 * receives the delivery's `signal` and must honor it like the
 * default does. It is the caller's own timer: the Node `setTimeout`
 * ceiling that caps the default sleep's armed wait does not apply
 * to it.
 *
 * Unknown option keys fail closed (#1275): the options object is
 * scanned against the nine known keys before any other validation or
 * request is made, and an unknown key throws
 * `cannot deliver settlement webhook: unknown option "<key>"` — checked
 * before the signal/type/numeric validations, so a typo is always
 * reported as itself, never masked by a value error on a known key.
 */
export async function deliverSettlementWebhook(
  url: string,
  webhook: SettlementWebhook,
  options: DeliverWebhookOptions = {},
): Promise<WebhookDeliveryResult> {
  // Unknown option keys fail closed (#1275, see
  // DELIVER_WEBHOOK_OPTION_FIELDS), checked before any other
  // validation or request is made: a typo'd `timeouMs` would otherwise
  // silently run with the default 10s timeout, and a typo'd `retry`
  // would silently run with the default 3 retries.
  assertNoUnknownOptions(
    options,
    DELIVER_WEBHOOK_OPTION_FIELDS,
    "cannot deliver settlement webhook",
  );
  const retries = options.retries ?? 3;
  const backoffMs = options.backoffMs ?? 1000;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;
  const jitterMs = options.jitterMs ?? 0;
  const signal = options.signal;
  const fetchImpl: SettlementWebhookFetchImpl =
    options.fetchImpl ?? ((u, init) => fetch(u, init));
  const sleep = options.sleepImpl ?? sleepAbortable;

  assertDeliverSignalType(signal);
  assertDeliverAllowInsecureHttpType(options.allowInsecureHttp);
  assertDeliverFetchImplType(options.fetchImpl);
  assertDeliverSleepImplType(options.sleepImpl);
  if (signal?.aborted) {
    // Pre-aborted: the caller asked to stop before we started. Zero HTTP
    // attempts, a clear error, no retry.
    throw new Error("webhook delivery aborted");
  }
  assertDeliverOptionValues(options, {
    retries,
    backoffMs,
    timeoutMs,
    maxRetryDelayMs,
    jitterMs,
  });

  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error(
      `cannot deliver settlement webhook: invalid url ${JSON.stringify(url)}`,
    );
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(
      `cannot deliver settlement webhook: unsupported protocol ${JSON.stringify(
        target.protocol,
      )} (http/https only)`,
    );
  }
  if (target.protocol === "http:" && options.allowInsecureHttp !== true) {
    // Plaintext transport: the signed settlement payload (full amount
    // breakdown) plus the X-Signature header are copyable — and
    // replayable — in the clear, exactly the gap #84 (redirect leak)
    // left on the transport layer. Refuse before any request is made;
    // the caller opts out explicitly for loopback/dev servers. https:
    // endpoints are never gated by this flag.
    throw new Error(
      "cannot deliver settlement webhook: refusing to POST over plaintext http (pass allowInsecureHttp: true to opt out)",
    );
  }

  const body = canonicalJson(webhook.payload);

  let attempts = 0;
  let lastError: Error | null = null;
  let lastStatus: number | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    attempts = attempt + 1;
    let response: Response;
    try {
      response = await postOnce(
        target,
        webhook.signature,
        webhook.payload.eventId,
        body,
        timeoutMs,
        fetchImpl,
        signal,
        webhook.keyId,
      );
    } catch (err) {
      if (signal?.aborted) {
        // The caller asked to stop: propagate the abort immediately,
        // never treat it as a retryable network failure.
        throw withDeliveryOutcome(new Error("webhook delivery aborted"), attempts);
      }
      lastError = err instanceof Error ? err : new Error(String(err));
      lastStatus = undefined;
      if (attempt < retries) {
        await sleep(
          jitteredBackoffMs(attempt, backoffMs, jitterMs),
          signal,
        );
        continue;
      }
      break;
    }
    if (response.ok) {
      return { status: response.status, attempts };
    }
    if (
      response.status === 429 ||
      (response.status >= 500 && response.status <= 599)
    ) {
      lastError = new Error(`server responded with status ${response.status}`);
      lastStatus = response.status;
      if (attempt < retries) {
        await sleep(
          retryDelayMs(response, attempt, backoffMs, maxRetryDelayMs, jitterMs),
          signal,
        );
        continue;
      }
      break;
    }
    // Other 3xx/4xx (400, 404, …): the request itself is at fault; retrying
    // the identical request changes nothing.
    throw withDeliveryOutcome(
      new Error(
        `webhook delivery to ${url} failed with status ${response.status} (not retried)`,
      ),
      attempts,
      response.status,
    );
  }
  throw withDeliveryOutcome(
    new Error(
      `webhook delivery to ${url} failed after ${attempts} attempt${
        attempts === 1 ? "" : "s"
      }: ${lastError?.message ?? "unknown error"}`,
    ),
    attempts,
    lastStatus,
  );
}

/* ------------------------------------------------------------------ */
/* Multi-endpoint fan-out delivery                                     */
/* ------------------------------------------------------------------ */

/**
 * One fan-out destination for {@link deliverSettlementWebhookToMany}.
 * Each endpoint has its OWN signing secret: the shared payload body is
 * signed independently per endpoint, so one endpoint's secret can never
 * verify another endpoint's delivery. The delivery-option fields
 * override the call-level options for this endpoint only (retry budgets
 * are therefore counted per endpoint).
 */
/**
 * One destination for {@link deliverSettlementWebhookToMany}: its own
 * URL and signing secret, plus per-endpoint overrides of the call-level
 * delivery options. Unknown keys fail closed (#1275): a typo'd override
 * is reported as that endpoint's failed result (0 attempts, no
 * request), never silently dropped.
 */
export interface SettlementWebhookEndpoint {
  /** Destination URL (http/https), validated per endpoint. */
  url: string;
  /**
   * This endpoint's signing secret (non-empty string or Buffer).
   * Exactly one of `secret` and `signingKey` must be present
   * (backlog #1567): an endpoint with neither fails as its own
   * per-endpoint result, and one with both fails the same way.
   */
  secret?: string | Buffer;
  /**
   * This endpoint's Ed25519 signing key (backlog #1567): when
   * present, this endpoint's copy is Ed25519-signed under this key
   * (the `secret` must then be absent) and its delivery carries the
   * key's `keyId` as the `X-Key-Id` header. When absent, the
   * endpoint uses the HMAC path exactly as before.
   */
  signingKey?: SettlementWebhookSigningKey;
  /** Per-endpoint override of the call-level `retries`. */
  retries?: number;
  /** Per-endpoint override of the call-level `backoffMs`. */
  backoffMs?: number;
  /** Per-endpoint override of the call-level `timeoutMs`. */
  timeoutMs?: number;
  /** Per-endpoint override of the call-level `maxRetryDelayMs`. */
  maxRetryDelayMs?: number;
  /** Per-endpoint override of the call-level `jitterMs`. */
  jitterMs?: number;
  /** Per-endpoint override of the call-level `signal`. */
  signal?: AbortSignal;
  /** Per-endpoint override of the call-level `allowInsecureHttp`. */
  allowInsecureHttp?: boolean;
  /**
   * Per-endpoint fetch override; defaults to the call-level `fetchImpl`
   * (which itself defaults to the global `fetch`). Lets one endpoint
   * ride a different transport (its own proxy or mTLS client) while the
   * rest share the call-level one.
   */
  fetchImpl?: SettlementWebhookFetchImpl;
  /**
   * Per-endpoint sleep override; defaults to the call-level
   * `sleepImpl` (which itself defaults to the abortable
   * `setTimeout` sleep). Lets one endpoint's retry waits run on
   * its own clock — a recording sleep for that endpoint alone —
   * while the rest share the call-level one.
   */
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Options for {@link deliverSettlementWebhookToMany}. Unknown keys fail
 * closed (#1275): an unknown call-level key throws
 * `cannot deliver settlement webhook to many endpoints: unknown option
 * "<key>"` before any request is made.
 */
export interface DeliverSettlementWebhookToManyOptions
  extends DeliverWebhookOptions {
  /**
   * Payload `at` timestamp shared by every endpoint's copy of the
   * event. Resolved ONCE per call (defaults to the real clock) so all
   * endpoints receive the same logical event, not one event per
   * endpoint with drifting timestamps.
   */
  now?: Date | string;
  /**
   * Payload `eventId` shared by every endpoint (see the eventId
   * semantics on {@link deliverSettlementWebhookToMany}). Defaults to
   * one freshly generated UUID per call; inject a fixed value in tests
   * for determinism. Must be a non-empty string.
   */
  eventId?: string;
  /**
   * Maximum number of endpoints in one call. When set and
   * `endpoints.length` exceeds it, the call throws a caller
   * configuration error before any request is made (zero fetch calls)
   * — an unbounded fan-out is how one settlement event turns into an
   * endpoint explosion. Must be a positive integer when present.
   */
  maxEndpoints?: number;
  /**
   * Maximum number of endpoint deliveries in flight at once. When
   * set, the fan-out runs as a bounded pool: a new endpoint starts
   * only when a running one settles, so a 50-endpoint fan-out never
   * opens 50 simultaneous connections. When unset, every endpoint
   * starts at once (the historical behaviour, unchanged). Must be a
   * positive integer when present. The per-endpoint result shape is
   * identical either way (`results[i]` still corresponds to
   * `endpoints[i]`), and `overallDeadlineMs` keeps its meaning: the
   * deadline still aborts every in-flight delivery, and an endpoint
   * that has not started when the deadline fires is reported as a
   * deadline failure with 0 attempts and no request made.
   */
  maxConcurrency?: number;
  /**
   * Overall wall-clock budget for the whole fan-out, in milliseconds.
   * When set, a timer aborts every in-flight endpoint delivery once
   * the budget expires (composed with each endpoint's own signal, so
   * a per-endpoint signal override cannot bypass the deadline); an
   * endpoint stopped this way reports
   * `{ ok: false, error: "settlement webhook delivery timed out: overall deadline of <ms>ms exceeded" }`
   * instead of the plain abort text, and the aggregate result carries
   * `deadlineExceeded: true`. Endpoints that already completed keep
   * their results, and `delivered`/`failed` count exactly what
   * happened. Must be a positive number when present. The armed timer
   * is capped at the Node `setTimeout` ceiling (2^31 - 1 ms): a larger
   * budget still reports itself in the deadline error text, but the
   * timer that enforces it never exceeds the ceiling. Honest limit:
   * the deadline aborts via the fetch signal, exactly like an
   * external abort — a fetch implementation that ignores its signal
   * cannot be force-stopped by the deadline either.
   */
  overallDeadlineMs?: number;
}

/** Per-endpoint outcome of {@link deliverSettlementWebhookToMany}. */
export interface SettlementWebhookEndpointResult {
  /** The endpoint's URL, exactly as supplied (the endpoint identifier). */
  url: string;
  /** True when this endpoint returned a 2xx within its retry budget. */
  ok: boolean;
  /**
   * Total HTTP attempts actually made for this endpoint, including the
   * initial one. `0` when the endpoint failed before any request (an
   * empty secret, an invalid URL, an invalid per-endpoint override).
   */
  attempts: number;
  /** HTTP status of the successful — or last failed — response, when one was received. */
  status?: number;
  /** Failure summary (the single-endpoint delivery error's message), when `ok` is false. */
  error?: string;
}

/**
 * Aggregate outcome of {@link deliverSettlementWebhookToMany}.
 * `results[i]` always corresponds to `endpoints[i]` (input order is
 * preserved even though deliveries run concurrently), and
 * `delivered + failed` always equals `results.length`.
 */
export interface DeliverSettlementWebhookToManyResult {
  /** Per-endpoint results, in the same order as the input endpoints. */
  results: SettlementWebhookEndpointResult[];
  /** How many endpoints reported `ok: true`. */
  delivered: number;
  /** How many endpoints reported `ok: false`. */
  failed: number;
  /**
   * `true` only when an `overallDeadlineMs` budget was set and its
   * timer fired before every endpoint had settled. `false` in every
   * other case, including a call with no deadline at all.
   */
  deadlineExceeded: boolean;
}

/**
 * Combine several abort signals into one that fires when ANY input
 * fires, with a `dispose()` that detaches the forwarding listeners.
 * With zero or one live input the input signal is returned as-is
 * (dispose is then a no-op), so the no-deadline path is untouched.
 * An already-aborted input aborts the combined signal immediately.
 */
function combineAbortSignals(
  signals: Array<AbortSignal | undefined>,
): { signal: AbortSignal | undefined; dispose: () => void } {
  const live = signals.filter((s): s is AbortSignal => s !== undefined);
  if (live.length <= 1) {
    return { signal: live[0], dispose: () => {} };
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  for (const s of live) s.addEventListener("abort", onAbort, { once: true });
  if (live.some((s) => s.aborted)) controller.abort();
  return {
    signal: controller.signal,
    dispose: () => {
      for (const s of live) s.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * The endpoint identifier for a fan-out result: the endpoint's URL
 * exactly as supplied, or "" when the entry is not an object with a
 * string url. A malformed entry is reported as its endpoint's failed
 * result (see `deliverOne` below), never thrown, so the identifier
 * must be computable without assuming the entry's shape.
 */
function fanoutEndpointUrl(endpoint: unknown): string {
  return endpoint !== null &&
    typeof endpoint === "object" &&
    typeof (endpoint as { url?: unknown }).url === "string"
    ? (endpoint as { url: string }).url
    : "";
}

/**
 * Fan one settled escrow's settlement webhook out to many endpoints at
 * once — the shape where a single settlement must notify accounting,
 * notifications, and reconciliation systems simultaneously, each
 * holding its own secret.
 *
 * Semantics (aligned with the dataquest payout fan-out):
 * - The payload body is built ONCE from the report (one shared
 *   `eventId`, one shared `at`): this is a single logical settlement
 *   event fanned out, not N distinct events. Each endpoint's copy is
 *   signed independently with that endpoint's own secret, and delivered
 *   via {@link deliverSettlementWebhook} — the same retry / backoff /
 *   `Retry-After` logic, never a second implementation — with the
 *   endpoint's option overrides applied over the call-level options.
 *   Retry budgets are therefore per endpoint: one endpoint burning its
 *   retries never consumes another's.
 * - Deliveries run concurrently. One endpoint's failure — retries
 *   exhausted, network error, even a per-endpoint configuration problem
 *   such as an invalid URL or an empty secret — is reported as that
 *   endpoint's `{ ok: false, attempts, error }` result and never blocks
 *   or fails the other endpoints. `maxConcurrency` (when set) bounds
 *   that concurrency: at most that many deliveries are in flight at
 *   once, and the next endpoint starts only when one settles.
 *   Unset, every endpoint starts at once.
 * - Call-level configuration errors DO throw before any request is
 *   made: a missing/empty/non-array `endpoints`, invalid global
 *   delivery options, or an invalid shared `now`/`eventId` are caller
 *   bugs, not per-endpoint outcomes. An unknown call-level option key
 *   is one of these: it throws
 *   `cannot deliver settlement webhook to many endpoints: unknown
 *   option "<key>"`, checked before the numeric/type validation of
 *   the known keys (#1275).
 * - A typo'd per-endpoint option key is a per-endpoint configuration
 *   failure, not a call-level throw: it is reported as that
 *   endpoint's `{ ok: false, attempts: 0, error }` result (the error
 *   names the unknown key), the endpoint makes no request, and the
 *   other endpoints still deliver (#1275). This matches the
 *   established rule that a bad per-endpoint override fails only its
 *   own endpoint — `deliverOne` reads its overrides field by field,
 *   so without the scan a typo'd `retry` would silently fall back to
 *   the call-level retries.
 * - `maxEndpoints` caps the fan-out size: more endpoints than the cap
 *   throws before any request, and an invalid cap (non-integer, <= 0,
 *   non-finite, non-number) throws the same way.
 * - `maxConcurrency` caps the in-flight concurrency: an invalid cap
 *   (non-integer, <= 0, non-finite, non-number) throws before any
 *   request, the same way as `maxEndpoints`. A deadline that fires
 *   while endpoints are still queued reports those endpoints as
 *   deadline failures with 0 attempts and no request made.
 * - `overallDeadlineMs` caps the whole call's wall-clock time: when
 *   the budget expires, every still-in-flight endpoint is aborted
 *   through a deadline signal composed with that endpoint's own
 *   signal (a per-endpoint signal override does NOT exempt an
 *   endpoint from the deadline). A deadline-stopped endpoint reports
 *   the deadline timeout error, not the plain abort text; endpoints
 *   that already finished keep their results, and the aggregate
 *   result reports `deadlineExceeded: true`.
 *
 * Honest limit: there is no durable queue and no cross-process retry.
 * If the process dies mid-fan-out, some endpoints may have received the
 * event and others not; the caller reconciles by re-delivering and
 * letting receivers deduplicate on the shared `eventId`.
 */
export async function deliverSettlementWebhookToMany(
  report: SettlementReport,
  endpoints: SettlementWebhookEndpoint[],
  opts: DeliverSettlementWebhookToManyOptions = {},
): Promise<DeliverSettlementWebhookToManyResult> {
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    throw new Error(
      "cannot deliver settlement webhook to many endpoints: endpoints must be a non-empty array",
    );
  }
  // Call-level delivery options are caller configuration: validate them
  // once, up front, with the same rules as a single delivery.
  // (Per-endpoint overrides are validated per endpoint, inside the
  // fan-out, so a bad override fails only its own endpoint.)
  // Unknown call-level keys fail closed (#1275, see
  // DELIVER_TO_MANY_OPTION_FIELDS), checked before the signal/type/
  // numeric validations: a typo'd `maxEndpoint` would otherwise
  // silently drop the fan-out size cap, and a typo'd
  // `overallDeadline` would silently drop the wall-clock budget.
  assertNoUnknownOptions(
    opts,
    DELIVER_TO_MANY_OPTION_FIELDS,
    "cannot deliver settlement webhook to many endpoints",
  );
  assertDeliverSignalType(opts.signal);
  assertDeliverAllowInsecureHttpType(opts.allowInsecureHttp);
  assertDeliverFetchImplType(opts.fetchImpl);
  assertDeliverSleepImplType(opts.sleepImpl);
  assertDeliverOptionValues(opts, {
    retries: opts.retries ?? 3,
    backoffMs: opts.backoffMs ?? 1000,
    timeoutMs: opts.timeoutMs ?? 10_000,
    maxRetryDelayMs: opts.maxRetryDelayMs ?? 60_000,
    jitterMs: opts.jitterMs ?? 0,
  });
  // Fan-out limits are call-level configuration too: validate them
  // before any request, with the same "cannot deliver settlement
  // webhook to many endpoints: …" prefix as the endpoints check above.
  if (
    opts.maxEndpoints !== undefined &&
    (!Number.isInteger(opts.maxEndpoints) || opts.maxEndpoints < 1)
  ) {
    throw new Error(
      `cannot deliver settlement webhook to many endpoints: maxEndpoints must be a positive integer, got ${String(
        opts.maxEndpoints,
      )}`,
    );
  }
  if (
    opts.maxEndpoints !== undefined &&
    endpoints.length > opts.maxEndpoints
  ) {
    throw new Error(
      `cannot deliver settlement webhook to many endpoints: ${endpoints.length} endpoints exceed maxEndpoints ${opts.maxEndpoints}`,
    );
  }
  if (
    opts.maxConcurrency !== undefined &&
    (!Number.isInteger(opts.maxConcurrency) || opts.maxConcurrency < 1)
  ) {
    throw new Error(
      `cannot deliver settlement webhook to many endpoints: maxConcurrency must be a positive integer, got ${String(
        opts.maxConcurrency,
      )}`,
    );
  }
  if (
    opts.overallDeadlineMs !== undefined &&
    (!Number.isFinite(opts.overallDeadlineMs) || opts.overallDeadlineMs <= 0)
  ) {
    throw new Error(
      `cannot deliver settlement webhook to many endpoints: overallDeadlineMs must be a positive number, got ${String(
        opts.overallDeadlineMs,
      )}`,
    );
  }
  // One logical event: build the shared payload body exactly once. A
  // bad shared `now`/`eventId` throws here, before any request.
  const payload = buildPayload(report, {
    ...(opts.now !== undefined ? { now: opts.now } : {}),
    ...(opts.eventId !== undefined ? { eventId: opts.eventId } : {}),
  });
  const body = canonicalJson(payload);

  // Overall deadline: one timer for the whole call. It flips
  // `deadlineExceeded` and aborts the shared deadline controller; the
  // per-endpoint delivery below composes that controller's signal
  // with the endpoint's own signal, so no endpoint can outrun it.
  // The timer stays ref'd (never unref'd): a hanging fetch is the one
  // case where the timer is the only handle that can settle the call,
  // and it is always cleared below once every delivery has settled.
  let deadlineExceeded = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let deadlineSignal: AbortSignal | undefined;
  if (opts.overallDeadlineMs !== undefined) {
    const deadlineController = new AbortController();
    deadlineSignal = deadlineController.signal;
    // Clamped to the Node `setTimeout` ceiling: an above-ceiling
    // deadline (e.g. 3e9) would otherwise warn and fire after 1ms,
    // aborting every endpoint before any of them could answer.
    deadlineTimer = setTimeout(() => {
      deadlineExceeded = true;
      deadlineController.abort();
    }, clampTimerMs(opts.overallDeadlineMs));
  }

  // One endpoint's delivery, in input position `index`. Every failure
  // mode is a per-endpoint result, never a throw: only the call-level
  // validation above throws.
  const deadlineError = `settlement webhook delivery timed out: overall deadline of ${opts.overallDeadlineMs}ms exceeded`;
  const deliverOne = async (
    endpoint: SettlementWebhookEndpoint,
    index: number,
  ): Promise<SettlementWebhookEndpointResult> => {
    const url = fanoutEndpointUrl(endpoint);
    try {
      if (
        endpoint === null ||
        typeof endpoint !== "object" ||
        typeof endpoint.url !== "string"
      ) {
        throw new Error(
          `cannot deliver settlement webhook to many endpoints: endpoints[${index}] must be an object with a string url and a secret`,
        );
      }
      // Unknown per-endpoint keys fail closed (#1275, see
      // SETTLEMENT_WEBHOOK_ENDPOINT_FIELDS), checked right after the
      // shape check and before the secret is read: `deliverOne` builds
      // its single-delivery options field by field below, so a typo'd
      // `retry` would otherwise be silently dropped and the endpoint
      // would run with the call-level retries. The throw is caught by
      // the per-endpoint handler below and reported as this endpoint's
      // failed result (0 attempts, no request), never thrown.
      assertNoUnknownOptions(
        endpoint,
        SETTLEMENT_WEBHOOK_ENDPOINT_FIELDS,
        `cannot deliver settlement webhook to many endpoints: endpoints[${index}]`,
      );
      // Per-endpoint signing-path selection (backlog #1567): exactly
      // one of the endpoint's HMAC secret and its Ed25519 signing key
      // must be present. A bad credential is a per-endpoint failure
      // (thrown here, caught by the handler below), never a
      // call-level throw — one endpoint's bad key must not block the
      // others.
      const endpointSigningKey = endpoint.signingKey;
      if (endpointSigningKey !== undefined) {
        if (endpoint.secret !== undefined) {
          throw new Error(
            `cannot deliver settlement webhook to many endpoints: endpoints[${index}] pass either 'secret' or 'signingKey', not both`,
          );
        }
        assertSigningKey(endpointSigningKey);
      } else {
        assertSecret(endpoint.secret);
      }
      const signed = signWebhookBody(body, endpoint.secret, endpointSigningKey);
      const webhook: SettlementWebhook = {
        payload,
        signature: signed.signature,
        ...(signed.keyId !== undefined ? { keyId: signed.keyId } : {}),
      };
      // Compose the deadline with the endpoint's own signal (or the
      // call-level one): a per-endpoint signal override does not
      // exempt the endpoint from the overall deadline.
      const { signal, dispose } = combineAbortSignals([
        endpoint.signal ?? opts.signal,
        deadlineSignal,
      ]);
      try {
        // Per-endpoint overrides fall back to the call-level options;
        // either side may be unset, so each field is spread in only
        // when defined — DeliverWebhookOptions no longer accepts an
        // explicit undefined (exactOptionalPropertyTypes).
        const retries = endpoint.retries ?? opts.retries;
        const backoffMs = endpoint.backoffMs ?? opts.backoffMs;
        const timeoutMs = endpoint.timeoutMs ?? opts.timeoutMs;
        const maxRetryDelayMs = endpoint.maxRetryDelayMs ?? opts.maxRetryDelayMs;
        const jitterMs = endpoint.jitterMs ?? opts.jitterMs;
        const allowInsecureHttp =
          endpoint.allowInsecureHttp ?? opts.allowInsecureHttp;
        const fetchImpl = endpoint.fetchImpl ?? opts.fetchImpl;
        const sleepImpl = endpoint.sleepImpl ?? opts.sleepImpl;
        const result = await deliverSettlementWebhook(endpoint.url, webhook, {
          ...(retries !== undefined ? { retries } : {}),
          ...(backoffMs !== undefined ? { backoffMs } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(maxRetryDelayMs !== undefined ? { maxRetryDelayMs } : {}),
          ...(jitterMs !== undefined ? { jitterMs } : {}),
          ...(signal !== undefined ? { signal } : {}),
          ...(allowInsecureHttp !== undefined ? { allowInsecureHttp } : {}),
          ...(fetchImpl !== undefined ? { fetchImpl } : {}),
          ...(sleepImpl !== undefined ? { sleepImpl } : {}),
        });
        return { url, ok: true, attempts: result.attempts, status: result.status };
      } finally {
        dispose();
      }
    } catch (err) {
      // Per-endpoint failures (invalid URL, empty secret, invalid
      // per-endpoint override, exhausted retries, aborts) fail only
      // this endpoint. Attempts/status ride on the delivery errors
      // themselves (see withDeliveryOutcome); pre-flight failures
      // made zero requests.
      const annotated = err as Partial<DeliveryError>;
      const rawError = err instanceof Error ? err.message : String(err);
      // Only a deadline-stopped abort is rewritten: an abort that
      // landed while the deadline signal was live. An endpoint
      // aborted on its own signal before the deadline fired keeps
      // the plain abort text, and non-abort failures keep theirs.
      const error =
        deadlineSignal?.aborted && rawError === "webhook delivery aborted"
          ? deadlineError
          : rawError;
      return {
        url,
        ok: false,
        attempts:
          typeof annotated.attempts === "number" ? annotated.attempts : 0,
        ...(typeof annotated.status === "number"
          ? { status: annotated.status }
          : {}),
        error,
      };
    }
  };

  // Unbounded (the historical path): every endpoint starts at once.
  // Bounded (`maxConcurrency` set): a pool of at most that many
  // workers, each taking the next endpoint only when one settles.
  // `results[i]` still corresponds to `endpoints[i]` either way, and
  // the single-worker loop below assigns indices without awaiting
  // between read and increment, so no two workers take one endpoint.
  const results: SettlementWebhookEndpointResult[] = new Array(
    endpoints.length,
  );
  if (opts.maxConcurrency === undefined) {
    const settled = await Promise.all(
      endpoints.map((endpoint, index) => deliverOne(endpoint, index)),
    );
    for (let i = 0; i < settled.length; i++) {
      const result = settled[i];
      if (result !== undefined) results[i] = result;
    }
  } else {
    const workerCount = Math.min(opts.maxConcurrency, endpoints.length);
    let next = 0;
    const runWorker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= endpoints.length) return;
        const endpoint = endpoints[index];
        // Unreachable after the length check above, but `continue`
        // (not `return`) so a missing endpoint could never starve the
        // remaining endpoints by ending this worker early.
        if (endpoint === undefined) continue;
        if (deadlineSignal?.aborted) {
          // The deadline fired before this endpoint started: report
          // the deadline failure without making a request.
          results[index] = {
            url: fanoutEndpointUrl(endpoint),
            ok: false,
            attempts: 0,
            error: deadlineError,
          };
          continue;
        }
        results[index] = await deliverOne(endpoint, index);
      }
    };
    await Promise.all(
      Array.from({ length: workerCount }, () => runWorker()),
    );
  }
  if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
  const delivered = results.filter((r) => r.ok).length;
  return {
    results,
    delivered,
    failed: results.length - delivered,
    deadlineExceeded,
  };
}

/**
 * One POST attempt with a per-attempt timeout. Network errors propagate.
 * An external `signal`, when provided, aborts the same request controller
 * as the timeout: an abort triggered by the caller surfaces as
 * `webhook delivery aborted`, distinct from the timeout error. The
 * `fetchImpl` receives the attempt's `AbortSignal` in `init.signal` and
 * is expected to honor it, exactly like the global `fetch` — an
 * implementation that ignores its signal cannot be force-stopped by a
 * timeout or an abort either.
 */
async function postOnce(
  target: URL,
  signature: string,
  eventId: string,
  body: string,
  timeoutMs: number,
  fetchImpl: SettlementWebhookFetchImpl,
  externalSignal?: AbortSignal,
  // Ed25519 key id (backlog #1567): sent as the `X-Key-Id` header
  // when the webhook was Ed25519-signed, so the receiver can resolve
  // the right public key before verifying. Absent on the HMAC path
  // (a shared secret has no key to name) — the header is then omitted
  // entirely, never sent empty. Like `X-Event-Id`, it is a
  // transport-layer hint, not covered by the signature: a receiver
  // must verify the signature over the raw body and treat a header
  // value that disagrees with the verified body as untrusted.
  keyId?: string,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  // Clamped to the Node `setTimeout` ceiling: an above-ceiling
  // `timeoutMs` (e.g. 3e9) would otherwise warn and fire after 1ms,
  // misreporting a healthy request as timed out.
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, clampTimerMs(timeoutMs));
  // No unref(): the timeout timer can be the only handle that settles
  // an awaited attempt (e.g. a fetch that only settles via this abort),
  // and unref'ing it lets the event loop drain first. The timer is
  // always cleared in the finally below, so it never outlives the
  // attempt.
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, {
        once: true,
      });
    }
  }
  try {
    return await fetchImpl(target.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Signature": signature,
        "X-Event-Id": eventId,
        "Idempotency-Key": eventId,
        // Key identifier for the Ed25519 path only (backlog #1567):
        // the receiver resolves this id to a public key before
        // verifying. Omitted on the HMAC path.
        ...(keyId !== undefined ? { "X-Key-Id": keyId } : {}),
      },
      body,
      signal: controller.signal,
      // Never follow redirects. The WHATWG default ("follow") would silently
      // re-POST the signed payload to the redirect target URL (a third party
      // for a hijacked or misconfigured endpoint), and the retry loop below
      // could then report the *target's* 2xx as a successful delivery. With
      // "manual" the 3xx response itself is returned and falls into the
      // not-retried branch: the caller sees the redirect and fixes the URL.
      redirect: "manual",
    });
  } catch (err) {
    if (timedOut) {
      throw new Error(`webhook delivery timed out after ${timeoutMs}ms`);
    }
    if (externalSignal?.aborted) {
      throw new Error("webhook delivery aborted");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}
