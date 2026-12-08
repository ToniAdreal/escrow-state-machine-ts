import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementWebhook,
  calculateDeposit,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
} from "../src/index.js";
import type { SettlementWebhookSigningKey } from "../src/index.js";

/**
 * Ed25519 `expectedKeyId` binding on `verifySettlementWebhook`
 * (backlog #1619, mirroring dataquest #1618): the receiver-side pin
 * against key confusion — without it, any key the resolver returns
 * verifies, so a sender holding two registered keys could have
 * either one accepted and the receiver could not tell which key
 * actually signed.
 *
 * Rules under test:
 *  - after the signature matches on the Ed25519 path, the webhook's
 *    `keyId` (the `X-Key-Id` header value, passed as `opts.keyId`)
 *    must equal `opts.expectedKeyId`, or verification returns
 *    `false`; a missing `keyId` with the option set fails closed
 *    the same way
 *  - with the `publicKey` single-key shape the caller passes the
 *    observed header value as `keyId` alongside the expectation;
 *    with `keyResolver` the id is already there
 *  - the HMAC path is unaffected: a `sha256=` signature has no key
 *    id to bind and still verifies on its secret alone
 *  - `verifySettlementWebhookStrict` passes the option through
 *    unchanged, with the same semantics
 *  - an empty or non-string `expectedKeyId` is a caller
 *    configuration error that throws, and a `keyId` with
 *    `publicKey` but no `expectedKeyId` still throws (there is
 *    nothing to check it against)
 */

const SECRET = "whsec_test_expected_keyid_20261208";
const FIXED_NOW = "2026-12-04T10:30:00.000Z";
const FIXED_NOW_MS = new Date(FIXED_NOW).getTime();

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

/** Drive an escrow to RELEASED and build its settlement report. */
function releasedReport(id: string) {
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

/** One Ed25519 key pair, generated fresh per test file run. */
function ed25519Pair() {
  return generateKeyPairSync("ed25519");
}

/** Build one Ed25519-signed webhook for `id` under `keyId`. */
function buildEd25519(
  id: string,
  keyId: string,
  privateKey: ReturnType<typeof ed25519Pair>["privateKey"],
) {
  return buildSettlementWebhook(releasedReport(id), {
    signingKey: { keyId, privateKey } satisfies SettlementWebhookSigningKey,
    now: FIXED_NOW,
  });
}

test("keyResolver: matching expectedKeyId verifies", () => {
  const { publicKey, privateKey } = ed25519Pair();
  const webhook = buildEd25519("esc-exp-1", "key-1", privateKey);
  assert.equal(webhook.keyId, "key-1");
  assert.equal(
    verifySettlementWebhook(JSON.stringify(webhook.payload), webhook.signature, {
      keyResolver: (id: string) => (id === "key-1" ? publicKey : undefined),
      keyId: "key-1",
      expectedKeyId: "key-1",
    }),
    true,
  );
});

test("keyResolver: a valid signature under a different registered key is rejected", () => {
  const first = ed25519Pair();
  const second = ed25519Pair();
  // The sender signs with key-2; the resolver knows key-2, so the
  // signature itself verifies — only the binding rejects it.
  const webhook = buildEd25519("esc-exp-2", "key-2", second.privateKey);
  const resolver = (id: string) =>
    id === "key-1" ? first.publicKey : id === "key-2" ? second.publicKey : undefined;
  assert.equal(
    verifySettlementWebhook(JSON.stringify(webhook.payload), webhook.signature, {
      keyResolver: resolver,
      keyId: "key-2",
      expectedKeyId: "key-1",
    }),
    false,
  );
  // Without the pin, the same webhook verifies: the binding is
  // opt-in, and the rejection above is the binding, not the crypto.
  assert.equal(
    verifySettlementWebhook(JSON.stringify(webhook.payload), webhook.signature, {
      keyResolver: resolver,
      keyId: "key-2",
    }),
    true,
  );
});

test("publicKey + keyId + expectedKeyId: matching id verifies, other id rejects", () => {
  const { publicKey, privateKey } = ed25519Pair();
  const webhook = buildEd25519("esc-exp-3", "key-1", privateKey);
  const body = JSON.stringify(webhook.payload);
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      publicKey,
      keyId: "key-1",
      expectedKeyId: "key-1",
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      publicKey,
      keyId: "key-2",
      expectedKeyId: "key-1",
    }),
    false,
  );
});

test("publicKey: missing keyId with expectedKeyId set fails closed", () => {
  const { publicKey, privateKey } = ed25519Pair();
  const webhook = buildEd25519("esc-exp-4", "key-1", privateKey);
  assert.equal(
    verifySettlementWebhook(JSON.stringify(webhook.payload), webhook.signature, {
      publicKey,
      expectedKeyId: "key-1",
    }),
    false,
  );
});

test("HMAC path is unaffected by expectedKeyId", () => {
  const webhook = buildSettlementWebhook(releasedReport("esc-exp-5"), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  assert.match(webhook.signature, /^sha256=[0-9a-f]{64}$/);
  const body = JSON.stringify(webhook.payload);
  // No key id exists on the HMAC path, yet the option does not
  // block the signature: it simply has nothing to bind.
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      secrets: [SECRET],
      expectedKeyId: "key-1",
    }),
    true,
  );
  // A forged HMAC signature still fails, pin or no pin.
  const lastChar = webhook.signature.slice(-1);
  const flipped = webhook.signature.slice(0, -1) + (lastChar === "0" ? "1" : "0");
  assert.equal(
    verifySettlementWebhook(body, flipped, {
      secrets: [SECRET],
      expectedKeyId: "key-1",
    }),
    false,
  );
});

test("Strict variant: same binding semantics on both shapes", () => {
  const { publicKey, privateKey } = ed25519Pair();
  const other = ed25519Pair();
  const resolver = (id: string) =>
    id === "key-1" ? publicKey : id === "key-2" ? other.publicKey : undefined;
  const pinned = buildEd25519("esc-exp-6", "key-1", privateKey);
  const confused = buildEd25519("esc-exp-7", "key-2", other.privateKey);
  const opts = { now: FIXED_NOW_MS };
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(pinned.payload), pinned.signature, {
      ...opts,
      keyResolver: resolver,
      keyId: "key-1",
      expectedKeyId: "key-1",
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(confused.payload), confused.signature, {
      ...opts,
      keyResolver: resolver,
      keyId: "key-2",
      expectedKeyId: "key-1",
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(pinned.payload), pinned.signature, {
      ...opts,
      publicKey,
      keyId: "key-1",
      expectedKeyId: "key-1",
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(JSON.stringify(pinned.payload), pinned.signature, {
      ...opts,
      publicKey,
      expectedKeyId: "key-1",
    }),
    false,
  );
});

test("dual credentials: Ed25519 leg is bound, HMAC leg is not", () => {
  const { publicKey, privateKey } = ed25519Pair();
  const edWebhook = buildEd25519("esc-exp-8", "key-1", privateKey);
  const hmacWebhook = buildSettlementWebhook(releasedReport("esc-exp-9"), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  const edBody = JSON.stringify(edWebhook.payload);
  const hmacBody = JSON.stringify(hmacWebhook.payload);
  const dual = {
    secrets: [SECRET],
    publicKey,
  };
  assert.equal(
    verifySettlementWebhook(edBody, edWebhook.signature, {
      ...dual,
      keyId: "key-1",
      expectedKeyId: "key-1",
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(edBody, edWebhook.signature, {
      ...dual,
      keyId: "key-2",
      expectedKeyId: "key-1",
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(hmacBody, hmacWebhook.signature, {
      ...dual,
      expectedKeyId: "key-1",
    }),
    true,
  );
});

test("configuration errors: bad expectedKeyId throws, keyId without a use throws", () => {
  const { publicKey, privateKey } = ed25519Pair();
  const webhook = buildEd25519("esc-exp-10", "key-1", privateKey);
  const body = JSON.stringify(webhook.payload);
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey,
        keyId: "key-1",
        expectedKeyId: "",
      }),
    /expectedKeyId must be a non-empty string/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey,
        keyId: "key-1",
        // @ts-expect-error deliberate wrong-type probe
        expectedKeyId: 42,
      }),
    /expectedKeyId must be a non-empty string/,
  );
  // A keyId passed with publicKey but no expectedKeyId has nothing
  // to check against: still a configuration error, never silently
  // ignored.
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey,
        keyId: "key-1",
      }),
    /keyId requires keyResolver/,
  );
  // A keyId with neither a resolver nor a publicKey binding still
  // throws exactly as before.
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        keyId: "key-1",
      }),
    /keyId requires keyResolver/,
  );
});
