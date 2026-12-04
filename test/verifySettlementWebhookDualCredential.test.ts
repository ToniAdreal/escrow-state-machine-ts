import test from "node:test";
import assert from "node:assert/strict";
import {
  createHmac,
  generateKeyPairSync,
  sign as cryptoSign,
} from "node:crypto";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementWebhook,
  calculateDeposit,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
} from "../src/index.js";
import type {
  SettlementReport,
  SettlementWebhookSigningKey,
} from "../src/index.js";

/**
 * Dual-credential settlement webhook verification (backlog #1579,
 * mirroring dataquest #1575): the opt-in HMAC → Ed25519 migration
 * shape — `{ secrets, publicKey }` or `{ secrets, keyResolver, keyId }`
 * — accepts either scheme in a single call.
 *
 * Rules under test:
 *  - both dual shapes verify an HMAC-signed notification (either
 *    rotation-list secret) and an Ed25519-signed notification (single
 *    key or resolver lookup) in one call
 *  - the signature's scheme prefix selects the single path attempted:
 *    a wrong-scheme credential can never rescue a signature — an
 *    `ed25519=` signature with the wrong public key fails even when
 *    the HMAC secrets are correct, and a `sha256=` signature with
 *    wrong secrets fails even when the Ed25519 key is correct; an
 *    unknown `keyId` only matters on the Ed25519 path
 *  - dual composes with secret rotation (old-secret HMAC signature
 *    still verifies) and with the freshness / `eventId` gates, which
 *    run once after whichever path matched — on both schemes
 *  - `verifySettlementWebhookStrict` passes dual credentials through
 *    unchanged, with its three gates on by default
 *  - the single-secret overload still cannot carry an Ed25519 shape,
 *    and every per-shape validation still throws inside a dual call
 *    (empty `secrets`, non-Ed25519 `publicKey`, non-function
 *    `keyResolver`, `keyId` without a resolver, `publicKey` +
 *    `keyResolver` together)
 *  - single-shape verification is unchanged: a public-key-only call
 *    rejects a `sha256=` signature and a secrets-only call rejects
 *    an `ed25519=` signature
 */

const SECRET = "whsec_test_dual_settlement_20261204";
const OLD_SECRET = "whsec_test_dual_settlement_old";
const FIXED_NOW = "2026-12-04T10:30:00.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW);
const KEY_ID = "ed-key-2026-12";

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function releasedReport(id = "esc-dual"): SettlementReport {
  const escrow = new Escrow(id);
  escrow.dispatch("FUND");
  escrow.dispatch("SUBMIT_MILESTONE");
  escrow.dispatch("VERIFY_PASS");
  escrow.dispatch("RELEASE");
  return buildSettlementReport({
    escrowId: escrow.id,
    history: escrow.history,
    finalState: escrow.state,
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
  });
}

function edKeyPair(keyId = KEY_ID): {
  signingKey: SettlementWebhookSigningKey;
  publicKey: import("node:crypto").KeyObject;
} {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { signingKey: { keyId, privateKey }, publicKey };
}

function hmacWebhook(id: string, secret: string) {
  return buildSettlementWebhook(releasedReport(id), {
    secret,
    now: FIXED_NOW,
  });
}

function edWebhook(
  id: string,
  signingKey: SettlementWebhookSigningKey,
) {
  return buildSettlementWebhook(releasedReport(id), {
    signingKey,
    now: FIXED_NOW,
  });
}

/** Test-side HMAC signer over raw body bytes (mirrors the library). */
function signHmac(bodyString: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(bodyString, "utf8").digest("hex")}`;
}

/** Test-side Ed25519 signer over raw body bytes (mirrors the library). */
function signEd(
  bodyString: string,
  privateKey: ReturnType<typeof edKeyPair>["signingKey"]["privateKey"],
): string {
  return `ed25519=${cryptoSign(null, Buffer.from(bodyString, "utf8"), privateKey).toString("base64")}`;
}

test("dual { secrets, publicKey }: HMAC-signed notification verifies", () => {
  const { publicKey } = edKeyPair();
  const { payload, signature } = hmacWebhook("esc-dual-hmac", SECRET);
  const raw = JSON.stringify(payload);
  assert.equal(
    verifySettlementWebhook(raw, signature, {
      secrets: [SECRET],
      publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(payload, signature, {
      secrets: [SECRET],
      publicKey,
    }),
    true,
    "object body shape also verifies",
  );
});

test("dual { secrets, publicKey }: Ed25519-signed notification verifies", () => {
  const { signingKey, publicKey } = edKeyPair();
  const { payload, signature } = edWebhook("esc-dual-ed", signingKey);
  const raw = JSON.stringify(payload);
  assert.equal(
    verifySettlementWebhook(raw, signature, {
      secrets: [SECRET],
      publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(payload, signature, {
      secrets: [SECRET],
      publicKey,
    }),
    true,
    "object body shape also verifies",
  );
});

test("dual { secrets, keyResolver, keyId }: HMAC-signed notification verifies", () => {
  const { publicKey } = edKeyPair();
  const { payload, signature } = hmacWebhook("esc-dual-res-hmac", SECRET);
  const raw = JSON.stringify(payload);
  assert.equal(
    verifySettlementWebhook(raw, signature, {
      secrets: [SECRET],
      keyResolver: () => publicKey,
      keyId: KEY_ID,
    }),
    true,
  );
});

test("dual { secrets, keyResolver, keyId }: Ed25519-signed notification verifies", () => {
  const { signingKey, publicKey } = edKeyPair();
  const { payload, signature } = edWebhook("esc-dual-res-ed", signingKey);
  const raw = JSON.stringify(payload);
  assert.equal(
    verifySettlementWebhook(raw, signature, {
      secrets: [SECRET],
      keyResolver: (id) => (id === KEY_ID ? publicKey : undefined),
      keyId: KEY_ID,
    }),
    true,
  );
});

test("dual: the signature prefix selects the single path — a wrong-scheme credential never rescues a signature", () => {
  const { signingKey, publicKey } = edKeyPair();
  const { publicKey: wrongKey } = edKeyPair("other-key");
  const hmac = hmacWebhook("esc-dual-x-hmac", SECRET);
  const ed = edWebhook("esc-dual-x-ed", signingKey);
  const dual = { secrets: [SECRET], publicKey };
  // A sha256= signature with wrong secrets fails even though the
  // Ed25519 key is correct — the HMAC path is the only one attempted.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, {
      secrets: ["whsec_wrong_secret"],
      publicKey,
    }),
    false,
  );
  // An ed25519= signature with the wrong public key fails even though
  // the HMAC secrets are correct — the Ed25519 path is the only one
  // attempted.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, {
      secrets: [SECRET],
      publicKey: wrongKey,
    }),
    false,
  );
  // The positive controls, same dual shapes: both verify.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, dual),
    true,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, dual),
    true,
  );
});

test("dual: an unknown keyId only matters on the Ed25519 path", () => {
  const { signingKey, publicKey } = edKeyPair();
  const hmac = hmacWebhook("esc-dual-unknown-hmac", SECRET);
  const ed = edWebhook("esc-dual-unknown-ed", signingKey);
  const unknownResolver = () => undefined;
  // HMAC path never consults the resolver: an unknown keyId is inert.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, {
      secrets: [SECRET],
      keyResolver: unknownResolver,
      keyId: "no-such-key",
    }),
    true,
  );
  // Ed25519 path fails closed on the same unknown keyId.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, {
      secrets: [SECRET],
      keyResolver: unknownResolver,
      keyId: "no-such-key",
    }),
    false,
  );
  // And the resolver that knows the key verifies the Ed25519 webhook.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, {
      secrets: [SECRET],
      keyResolver: (id) => (id === KEY_ID ? publicKey : undefined),
      keyId: KEY_ID,
    }),
    true,
  );
});

test("dual composes with secret rotation: old-secret HMAC signature still verifies", () => {
  const { publicKey } = edKeyPair();
  const { payload, signature } = hmacWebhook("esc-dual-rot", OLD_SECRET);
  assert.equal(
    verifySettlementWebhook(JSON.stringify(payload), signature, {
      secrets: [SECRET, OLD_SECRET],
      publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(payload), signature, {
      secrets: [SECRET],
      publicKey,
    }),
    false,
    "the old secret is not in the list, so the HMAC path fails",
  );
});

test("dual: freshness gates run once, after whichever path matched — on both schemes", () => {
  const { signingKey, publicKey } = edKeyPair();
  const hmac = hmacWebhook("esc-dual-fresh-hmac", SECRET);
  const ed = edWebhook("esc-dual-fresh-ed", signingKey);
  const dual = { secrets: [SECRET], publicKey };
  const fresh = { ...dual, maxAgeMs: 300_000, now: FIXED_NOW_MS };
  const stale = {
    ...dual,
    maxAgeMs: 300_000,
    now: FIXED_NOW_MS + 10 * 60_000,
  };
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, fresh),
    true,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, stale),
    false,
    "a 10-minute-old HMAC-signed payload fails the 5-minute window",
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, fresh),
    true,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, stale),
    false,
    "a 10-minute-old Ed25519-signed payload fails the same window",
  );
  // Future skew is the same single gate on both schemes.
  const future = {
    ...dual,
    maxFutureSkewMs: 60_000,
    now: FIXED_NOW_MS - 10 * 60_000,
  };
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, future),
    false,
    "a payload 10 minutes in the future fails the 60-second skew window",
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, future),
    false,
  );
});

test("dual: requireEventId gate runs once, after whichever path matched", () => {
  const { signingKey, publicKey } = edKeyPair();
  const dual = { secrets: [SECRET], publicKey, requireEventId: true };
  // Keyed payloads verify on both schemes.
  const hmac = hmacWebhook("esc-dual-evt-hmac", SECRET);
  const ed = edWebhook("esc-dual-evt-ed", signingKey);
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, dual),
    true,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, dual),
    true,
  );
  // Keyless payloads — hand-signed without eventId — fail on both.
  const base = buildSettlementWebhook(releasedReport("esc-dual-evt-less"), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  const { eventId: _dropped, ...keylessPayload } = base.payload;
  const keylessBody = JSON.stringify(keylessPayload);
  assert.equal(
    verifySettlementWebhook(keylessBody, signHmac(keylessBody, SECRET), dual),
    false,
    "HMAC-signed but keyless payload fails requireEventId",
  );
  assert.equal(
    verifySettlementWebhook(
      keylessBody,
      signEd(keylessBody, signingKey.privateKey),
      dual,
    ),
    false,
    "Ed25519-signed but keyless payload fails requireEventId",
  );
});

test("dual passes through verifySettlementWebhookStrict unchanged, gates on by default", () => {
  const { signingKey, publicKey } = edKeyPair();
  const hmac = hmacWebhook("esc-dual-strict-hmac", SECRET);
  const ed = edWebhook("esc-dual-strict-ed", signingKey);
  const dual = { secrets: [SECRET], publicKey, now: FIXED_NOW_MS };
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(hmac.payload), hmac.signature, dual),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(ed.payload), ed.signature, dual),
    true,
  );
  // Strict's 5-minute age window applies to the dual call too.
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(hmac.payload), hmac.signature, {
      ...dual,
      now: FIXED_NOW_MS + 10 * 60_000,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(ed.payload), ed.signature, {
      ...dual,
      now: FIXED_NOW_MS + 10 * 60_000,
    }),
    false,
  );
  // Strict's requireEventId default applies to the dual call too.
  const base = buildSettlementWebhook(releasedReport("esc-dual-strict-less"), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  const { eventId: _dropped, ...keylessPayload } = base.payload;
  const keylessBody = JSON.stringify(keylessPayload);
  assert.equal(
    verifySettlementWebhookStrict(
      keylessBody,
      signHmac(keylessBody, SECRET),
      dual,
    ),
    false,
  );
});

test("dual: illegal credential combinations still throw configuration errors", () => {
  const { signingKey, publicKey } = edKeyPair();
  const { publicKey: rsaKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const ed = edWebhook("esc-dual-throws", signingKey);
  const body = JSON.stringify(ed.payload);
  const resolver = () => publicKey;
  assert.throws(
    () =>
      verifySettlementWebhook(body, ed.signature, {
        secrets: [SECRET],
        publicKey,
        keyResolver: resolver,
      }),
    /cannot verify settlement webhook: pass either 'publicKey' or 'keyResolver', not both/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, ed.signature, {
        secrets: [SECRET],
        keyId: KEY_ID,
      } as never),
    /cannot verify settlement webhook: keyId requires keyResolver/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, ed.signature, {
        secrets: [],
        publicKey,
      }),
    /cannot verify settlement webhook: secrets must be a non-empty array/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, ed.signature, {
        secrets: [SECRET],
        publicKey: rsaKey as never,
      }),
    /cannot verify settlement webhook: publicKey must be an Ed25519 public key/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, ed.signature, {
        secrets: [SECRET],
        keyResolver: "not-a-function" as never,
        keyId: KEY_ID,
      }),
    /cannot verify settlement webhook: keyResolver must be a function/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, ed.signature, {
        secrets: "not-an-array" as never,
        publicKey,
      }),
    /cannot verify settlement webhook: secrets must be a non-empty array/,
  );
});

test("single-shape verification is unchanged by the dual shape", () => {
  const { signingKey, publicKey } = edKeyPair();
  const hmac = hmacWebhook("esc-dual-single-hmac", SECRET);
  const ed = edWebhook("esc-dual-single-ed", signingKey);
  // A public-key-only call rejects a sha256= signature.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, {
      publicKey,
    }),
    false,
  );
  // A secrets-only call rejects an ed25519= signature.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, {
      secrets: [SECRET],
    }),
    false,
  );
  // And each single shape still verifies its own scheme.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, {
      publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, {
      secrets: [SECRET],
    }),
    true,
  );
});

test("dual { secrets, keyResolver } without keyId: HMAC verifies, Ed25519 fails closed", () => {
  const { signingKey, publicKey } = edKeyPair();
  const hmac = hmacWebhook("esc-dual-nokeyid-hmac", SECRET);
  const ed = edWebhook("esc-dual-nokeyid-ed", signingKey);
  const dualNoKeyId = {
    secrets: [SECRET],
    keyResolver: () => publicKey,
  };
  assert.equal(
    verifySettlementWebhook(JSON.stringify(hmac.payload), hmac.signature, dualNoKeyId),
    true,
    "the HMAC path never consults the resolver, so a missing keyId is inert",
  );
  assert.equal(
    verifySettlementWebhook(JSON.stringify(ed.payload), ed.signature, dualNoKeyId),
    false,
    "the Ed25519 path has no keyId to look up",
  );
});

test("dual: a tampered body fails on both schemes", () => {
  const { signingKey, publicKey } = edKeyPair();
  const hmac = hmacWebhook("esc-dual-tamper-hmac", SECRET);
  const ed = edWebhook("esc-dual-tamper-ed", signingKey);
  const dual = { secrets: [SECRET], publicKey };
  const tamperedHmac = JSON.stringify({ ...hmac.payload, deposit: 10631 });
  const tamperedEd = JSON.stringify({ ...ed.payload, deposit: 10631 });
  assert.equal(
    verifySettlementWebhook(tamperedHmac, hmac.signature, dual),
    false,
  );
  assert.equal(
    verifySettlementWebhook(tamperedEd, ed.signature, dual),
    false,
  );
});
