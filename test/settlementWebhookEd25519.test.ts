import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementWebhook,
  buildSettlementWebhooks,
  calculateDeposit,
  deliverSettlementWebhook,
  deliverSettlementWebhookToMany,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
} from "../src/index.js";
import type {
  SettlementReport,
  SettlementWebhook,
  SettlementWebhookFetchImpl,
  SettlementWebhookSigningKey,
} from "../src/index.js";

const SECRET = "whsec_test_ed25519_settlement_20261204";
const FIXED_NOW = "2026-12-04T10:30:00.000Z";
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

function releasedReport(id = "esc-ed25519"): SettlementReport {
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

function edWebhook(
  signingKey: SettlementWebhookSigningKey,
  id = "esc-ed25519",
): SettlementWebhook {
  return buildSettlementWebhook(releasedReport(id), {
    signingKey,
    now: FIXED_NOW,
  });
}

test("Ed25519 round-trip: build signs ed25519=<base64> with keyId, verify with publicKey passes", () => {
  const { signingKey, publicKey } = edKeyPair();
  const webhook = edWebhook(signingKey);
  assert.match(webhook.signature, /^ed25519=[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(webhook.keyId, KEY_ID);
  // 64-byte raw signature -> 88 base64 chars.
  assert.equal(
    Buffer.from(webhook.signature.slice("ed25519=".length), "base64").length,
    64,
  );
  const body = JSON.stringify(webhook.payload);
  assert.equal(verifySettlementWebhook(body, webhook.signature, { publicKey }), true);
  // Object body overload verifies the same webhook.
  assert.equal(
    verifySettlementWebhook(webhook.payload, webhook.signature, { publicKey }),
    true,
  );
  // The HMAC path is untouched: a secret-built webhook carries no keyId.
  const hmac = buildSettlementWebhook(releasedReport(), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  assert.match(hmac.signature, /^sha256=[0-9a-f]{64}$/);
  assert.equal(hmac.keyId, undefined);
});

test("build mutual exclusion: secret + signingKey throws, neither throws", () => {
  const { signingKey } = edKeyPair();
  const report = releasedReport();
  assert.throws(
    () =>
      buildSettlementWebhook(report, {
        secret: SECRET,
        signingKey,
        now: FIXED_NOW,
      }),
    /cannot build settlement webhook: pass either 'secret' or 'signingKey', not both/,
  );
  assert.throws(
    () => buildSettlementWebhook(report, { now: FIXED_NOW } as never),
    /cannot build settlement webhook: signing secret must be a string or Buffer/,
  );
});

test("build signingKey shape guards: public key, RSA key, empty keyId, non-KeyObject, non-object all throw", () => {
  const { signingKey, publicKey } = edKeyPair();
  const report = releasedReport();
  assert.throws(
    () =>
      buildSettlementWebhook(report, {
        signingKey: { keyId: KEY_ID, privateKey: publicKey },
        now: FIXED_NOW,
      }),
    /cannot build settlement webhook: signingKey.privateKey must be an Ed25519 private key/,
  );
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.throws(
    () =>
      buildSettlementWebhook(report, {
        signingKey: { keyId: KEY_ID, privateKey: rsa.privateKey },
        now: FIXED_NOW,
      }),
    /cannot build settlement webhook: signingKey.privateKey must be an Ed25519 private key/,
  );
  assert.throws(
    () =>
      buildSettlementWebhook(report, {
        signingKey: { keyId: "", privateKey: signingKey.privateKey },
        now: FIXED_NOW,
      }),
    /cannot build settlement webhook: signingKey.keyId must be a non-empty string/,
  );
  assert.throws(
    () =>
      buildSettlementWebhook(report, {
        signingKey: { keyId: KEY_ID, privateKey: "not-a-key" as never },
        now: FIXED_NOW,
      }),
    /cannot build settlement webhook: signingKey.privateKey must be a KeyObject/,
  );
  assert.throws(
    () =>
      buildSettlementWebhook(report, {
        signingKey: "not-an-object" as never,
        now: FIXED_NOW,
      }),
    /cannot build settlement webhook: signingKey must be an object/,
  );
});

test("build unknown option key still fails closed with signingKey present", () => {
  const { signingKey } = edKeyPair();
  assert.throws(
    () =>
      buildSettlementWebhook(releasedReport(), {
        signingKey,
        signingKeyTypo: signingKey,
        now: FIXED_NOW,
      } as never),
    /cannot build settlement webhook: unknown option "signingKeyTypo"/,
  );
});

test("verify: wrong public key rejects, tampered body/signature reject, malformed ed25519= fails closed", () => {
  const { signingKey, publicKey } = edKeyPair();
  const other = edKeyPair("ed-key-other");
  const webhook = edWebhook(signingKey);
  const body = JSON.stringify(webhook.payload);
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      publicKey: other.publicKey,
    }),
    false,
  );
  const tampered = JSON.stringify({ ...webhook.payload, deposit: 10631 });
  assert.equal(
    verifySettlementWebhook(tampered, webhook.signature, { publicKey }),
    false,
  );
  // Flip one base64 character in the signature (keeps the shape valid).
  const badSig =
    "ed25519=" +
    (webhook.signature.charAt(8) === "A" ? "B" : "A") +
    webhook.signature.slice(9);
  assert.notEqual(badSig, webhook.signature);
  assert.equal(
    verifySettlementWebhook(body, badSig, { publicKey }),
    false,
  );
  // Malformed signatures fail closed as false, never throw.
  for (const malformed of [
    "ed25519=!!!",
    "ed25519=AA==", // decodes to 1 byte, not 64
    "ed25519=",
    "sha256=zzzz",
    "md5=abcd",
  ]) {
    assert.equal(
      verifySettlementWebhook(body, malformed, { publicKey }),
      false,
    );
  }
});

test("verify: scheme/credential mismatch fails closed both ways", () => {
  const { signingKey, publicKey } = edKeyPair();
  const ed = edWebhook(signingKey);
  const hmac = buildSettlementWebhook(releasedReport(), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  const edBody = JSON.stringify(ed.payload);
  const hmacBody = JSON.stringify(hmac.payload);
  // An ed25519= signature with only an HMAC secret: no key to check.
  assert.equal(
    verifySettlementWebhook(edBody, ed.signature, SECRET),
    false,
  );
  assert.equal(
    verifySettlementWebhook(edBody, ed.signature, { secrets: [SECRET] }),
    false,
  );
  // A sha256= signature with only a public key: no secret to check.
  assert.equal(
    verifySettlementWebhook(hmacBody, hmac.signature, { publicKey }),
    false,
  );
});

test("verify via keyResolver: round-trip, resolver receives the keyId, unknown id fails closed", () => {
  const { signingKey, publicKey } = edKeyPair();
  const webhook = edWebhook(signingKey);
  const body = JSON.stringify(webhook.payload);
  const seen: string[] = [];
  const resolver = (keyId: string) => {
    seen.push(keyId);
    return keyId === KEY_ID ? publicKey : undefined;
  };
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      keyResolver: resolver,
      keyId: KEY_ID,
    }),
    true,
  );
  assert.deepEqual(seen, [KEY_ID]);
  // Unknown id: the resolver returns undefined -> false, never throws.
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      keyResolver: resolver,
      keyId: "ed-key-nope",
    }),
    false,
  );
  // Resolver returns a key for the wrong id -> the signature does not match.
  const other = edKeyPair("ed-key-other");
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      keyResolver: () => other.publicKey,
      keyId: KEY_ID,
    }),
    false,
  );
  // No keyId at all for a resolver: nothing to look up -> false.
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      keyResolver: resolver,
    }),
    false,
  );
});

test("verify: keyResolver returning a bad key or throwing fails closed, never throws", () => {
  const { signingKey, publicKey } = edKeyPair();
  const webhook = edWebhook(signingKey);
  const body = JSON.stringify(webhook.payload);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      keyResolver: () => rsa.publicKey as never,
      keyId: KEY_ID,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      keyResolver: () => {
        throw new Error("directory down");
      },
      keyId: KEY_ID,
    }),
    false,
  );
  // A publicKey (not a resolver return) is caller configuration, so it throws.
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey: rsa.publicKey as never,
      }),
    /cannot verify settlement webhook: publicKey must be an Ed25519 public key/,
  );
  assert.equal(publicKey.asymmetricKeyType, "ed25519");
});

test("verify credential exclusivity: publicKey+keyResolver, publicKey+secrets, keyId without resolver, bad keyId, non-function resolver all throw", () => {
  const { signingKey, publicKey } = edKeyPair();
  const webhook = edWebhook(signingKey);
  const body = JSON.stringify(webhook.payload);
  const resolver = () => publicKey;
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey,
        keyResolver: resolver,
      }),
    /cannot verify settlement webhook: pass either 'publicKey' or 'keyResolver', not both/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey,
        secrets: [SECRET],
      }),
    /cannot verify settlement webhook: pass either a secret \('secret' or 'secrets'\) or a public key \('publicKey' or 'keyResolver'\), not both/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        keyId: KEY_ID,
      } as never),
    /cannot verify settlement webhook: keyId requires keyResolver/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        keyResolver: resolver,
        keyId: "",
      }),
    /cannot verify settlement webhook: keyId must be a non-empty string/,
  );
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        keyResolver: "not-a-function" as never,
        keyId: KEY_ID,
      }),
    /cannot verify settlement webhook: keyResolver must be a function/,
  );
  // Unknown option key still fails closed on the Ed25519 path.
  assert.throws(
    () =>
      verifySettlementWebhook(body, webhook.signature, {
        publicKey,
        maxAge: 1000,
      } as never),
    /cannot verify settlement webhook: unknown option "maxAge"/,
  );
});

test("verify: freshness and eventId gates still run after an Ed25519 signature match", () => {
  const { signingKey, publicKey } = edKeyPair();
  const webhook = edWebhook(signingKey);
  const body = JSON.stringify(webhook.payload);
  const atMs = Date.parse(FIXED_NOW);
  // Fresh: inside a 5-minute window.
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      publicKey,
      maxAgeMs: 300_000,
      now: atMs + 60_000,
    }),
    true,
  );
  // Stale: past the window.
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      publicKey,
      maxAgeMs: 300_000,
      now: atMs + 300_001,
    }),
    false,
  );
  // The strict wrapper passes Ed25519 credentials through unchanged.
  assert.equal(
    verifySettlementWebhookStrict(body, webhook.signature, {
      publicKey,
      now: atMs + 60_000,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(body, webhook.signature, {
      publicKey,
      now: atMs + 300_001,
    }),
    false,
  );
});

test("batch build: signingKey signs every webhook in the batch; both/neither at call level throws", () => {
  const { signingKey, publicKey } = edKeyPair();
  const report = releasedReport();
  const results = buildSettlementWebhooks(
    [{ escrowId: report.escrowId, report }],
    { signingKey, now: FIXED_NOW },
  );
  assert.equal(results.length, 1);
  const entry = results[0]!;
  assert.equal(entry.error, undefined);
  assert.match(entry.webhook!.signature, /^ed25519=/);
  assert.equal(entry.webhook!.keyId, KEY_ID);
  assert.equal(
    verifySettlementWebhook(
      JSON.stringify(entry.webhook!.payload),
      entry.webhook!.signature,
      { publicKey },
    ),
    true,
  );
  assert.throws(
    () =>
      buildSettlementWebhooks([{ escrowId: report.escrowId, report }], {
        secret: SECRET,
        signingKey,
      }),
    /cannot build settlement webhooks: pass either 'secret' or 'signingKey', not both/,
  );
  assert.throws(
    () =>
      buildSettlementWebhooks([{ escrowId: report.escrowId, report }], {}),
    /cannot build settlement webhooks: signing secret must be a string or Buffer/,
  );
});

test("delivery forwards X-Key-Id on the Ed25519 path and omits it on the HMAC path", async () => {
  const seen: Array<Record<string, string | string[] | undefined>> = [];
  const fetchImpl: SettlementWebhookFetchImpl = async (_url, init) => {
    seen.push({ ...(init.headers as Record<string, string>) });
    return new Response("ok", { status: 200 });
  };
  const { signingKey } = edKeyPair();
  const ed = edWebhook(signingKey);
  const delivered = await deliverSettlementWebhook(
    "http://127.0.0.1/webhook",
    ed,
    { fetchImpl, allowInsecureHttp: true, retries: 0 },
  );
  assert.deepEqual(delivered, { status: 200, attempts: 1 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!["X-Key-Id"], KEY_ID);
  assert.match(seen[0]!["X-Signature"] as string, /^ed25519=/);
  assert.equal(seen[0]!["X-Event-Id"], ed.payload.eventId);

  const hmac = buildSettlementWebhook(releasedReport(), {
    secret: SECRET,
    now: FIXED_NOW,
  });
  await deliverSettlementWebhook("http://127.0.0.1/webhook", hmac, {
    fetchImpl,
    allowInsecureHttp: true,
    retries: 0,
  });
  assert.equal(seen.length, 2);
  assert.equal(seen[1]!["X-Key-Id"], undefined);
  assert.match(seen[1]!["X-Signature"] as string, /^sha256=/);
});

test("fan-out per endpoint: one HMAC endpoint and one Ed25519 endpoint each get their own scheme and key id", async () => {
  const seen: Array<{
    url: string;
    headers: Record<string, string>;
    body: string;
  }> = [];
  const fetchImpl: SettlementWebhookFetchImpl = async (url, init) => {
    seen.push({
      url,
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body as string,
    });
    return new Response("ok", { status: 200 });
  };
  const { signingKey, publicKey } = edKeyPair();
  const report = releasedReport();
  const result = await deliverSettlementWebhookToMany(
    report,
    [
      { url: "http://127.0.0.1/hmac", secret: SECRET },
      { url: "http://127.0.0.1/ed", signingKey },
    ],
    {
      fetchImpl,
      allowInsecureHttp: true,
      retries: 0,
      now: FIXED_NOW,
      eventId: "evt-fanout-ed25519-001",
    },
  );
  assert.deepEqual(
    result.results.map((r) => r.ok),
    [true, true],
  );
  assert.equal(result.delivered, 2);
  assert.equal(seen.length, 2);
  const hmacCall = seen.find((c) => c.url === "http://127.0.0.1/hmac")!;
  const edCall = seen.find((c) => c.url === "http://127.0.0.1/ed")!;
  assert.match(hmacCall.headers["X-Signature"]!, /^sha256=/);
  assert.equal(hmacCall.headers["X-Key-Id"], undefined);
  assert.match(edCall.headers["X-Signature"]!, /^ed25519=/);
  assert.equal(edCall.headers["X-Key-Id"], KEY_ID);
  // Both copies share the one logical event and verify under their own credential.
  assert.equal(hmacCall.headers["X-Event-Id"], "evt-fanout-ed25519-001");
  assert.equal(edCall.headers["X-Event-Id"], "evt-fanout-ed25519-001");
  assert.equal(
    verifySettlementWebhook(edCall.body, edCall.headers["X-Signature"]!, {
      publicKey,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(hmacCall.body, hmacCall.headers["X-Signature"]!, SECRET),
    true,
  );
  // The two bodies are byte-identical: one logical event, two signatures.
  assert.equal(edCall.body, hmacCall.body);
});

test("fan-out: an endpoint with neither credential, or both, fails only itself", async () => {
  const fetchImpl: SettlementWebhookFetchImpl = async () =>
    new Response("ok", { status: 200 });
  const { signingKey } = edKeyPair();
  const report = releasedReport();
  const result = await deliverSettlementWebhookToMany(
    report,
    [
      { url: "http://127.0.0.1/good", secret: SECRET },
      { url: "http://127.0.0.1/none" },
      {
        url: "http://127.0.0.1/both",
        secret: SECRET,
        signingKey,
      },
    ],
    {
      fetchImpl,
      allowInsecureHttp: true,
      retries: 0,
      now: FIXED_NOW,
      eventId: "evt-fanout-ed25519-002",
    },
  );
  assert.equal(result.delivered, 1);
  assert.equal(result.failed, 2);
  assert.equal(result.results[0]!.ok, true);
  assert.equal(result.results[1]!.ok, false);
  assert.equal(result.results[1]!.attempts, 0);
  assert.match(
    result.results[1]!.error!,
    /signing secret must be a string or Buffer/,
  );
  assert.equal(result.results[2]!.ok, false);
  assert.equal(result.results[2]!.attempts, 0);
  assert.match(
    result.results[2]!.error!,
    /pass either 'secret' or 'signingKey', not both/,
  );
});
