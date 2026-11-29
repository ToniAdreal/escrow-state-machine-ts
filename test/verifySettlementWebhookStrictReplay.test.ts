import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  SettlementEventDedupe,
  buildSettlementReport,
  buildSettlementWebhook,
  calculateDeposit,
  Escrow,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
} from "../src/index.js";

/**
 * End-to-end replay rejection through `verifySettlementWebhookStrict`
 * (backlog #1467, the escrow-side peer of the dataquest
 * `verifyPayoutWebhookStrict` replay item #1456).
 *
 * The unit tests in `verifySettlementWebhookStrict.test.ts` already pin
 * the age gate in isolation (a payload built 10 minutes old is
 * rejected, the 5-minute boundary is inclusive). This file proves the
 * entry point's actual purpose as a replay defence, replaying one
 * captured delivery instead of building a stale one:
 *  - the same legitimately-signed bytes verify on first delivery
 *    (string and object bodies)
 *  - the identical bytes replayed past the 5-minute window are
 *    rejected — while the signature itself still verifies, so only
 *    the strict age gate rejects them — and exactly at 5 minutes
 *    they are still accepted
 *  - a replay with the `eventId` swapped is rejected: the signature
 *    no longer matches the body, so the forgery fails before any gate
 *  - a replay *inside* the window still verifies under strict: the
 *    strict entry point bounds the window, it does not deduplicate.
 *    In-window replay is `SettlementEventDedupe`'s job — the last
 *    test drives both layers together, so a replay 4 minutes after
 *    first delivery passes strict but is caught by the dedupe.
 */

const SECRET = "whsec_test_strict_replay_20261129";
const NOW = Date.parse("2026-11-29T10:00:00.000Z");
const FIVE_MINUTES = 300_000;

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function releasedReport(id: string) {
  const e = new Escrow(id);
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

/** Sign an arbitrary body with the test secret (test-side signer). */
function signBody(body: unknown, secret: string = SECRET): string {
  const bodyString = typeof body === "string" ? body : JSON.stringify(body);
  return (
    "sha256=" +
    createHmac("sha256", secret).update(bodyString, "utf8").digest("hex")
  );
}

/** A built payload carrying a fixed `eventId`, signed over its bytes. */
function keyedBody(
  builtAtMs: number,
  secret: string = SECRET,
  eventId = "evt-strict-replay",
) {
  return buildSettlementWebhook(
    releasedReport(`esc-strict-replay-${builtAtMs}-${eventId}`),
    { secret, now: new Date(builtAtMs), eventId },
  );
}

test("strict: a fresh legitimately-signed webhook verifies on first delivery", () => {
  const { payload, signature } = keyedBody(NOW);
  const bodyString = JSON.stringify(payload);
  assert.equal(
    verifySettlementWebhookStrict(bodyString, signature, {
      secrets: [SECRET],
      now: NOW,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(payload, signature, {
      secrets: [SECRET],
      now: NOW,
    }),
    true,
  );
});

test("strict: the identical signed bytes replayed past the 5-minute window are rejected", () => {
  const { payload, signature } = keyedBody(NOW);
  const bodyString = JSON.stringify(payload);
  const opts = (now: number) => ({ secrets: [SECRET], now });

  // First delivery at the issue time verifies.
  assert.equal(
    verifySettlementWebhookStrict(bodyString, signature, opts(NOW)),
    true,
  );
  // The same bytes, replayed 1ms past the window, are rejected.
  assert.equal(
    verifySettlementWebhookStrict(
      bodyString,
      signature,
      opts(NOW + FIVE_MINUTES + 1),
    ),
    false,
  );
  // The signature itself is still valid at the replay time — only the
  // strict age gate rejects the replay, not a bad signature.
  assert.equal(
    verifySettlementWebhook(bodyString, signature, {
      secrets: [SECRET],
      now: NOW + FIVE_MINUTES + 1,
    }),
    true,
  );
  // Exactly at the 5-minute boundary the replay is still accepted:
  // the boundary is inclusive, matching the unit tests.
  assert.equal(
    verifySettlementWebhookStrict(
      bodyString,
      signature,
      opts(NOW + FIVE_MINUTES),
    ),
    true,
  );
});

test("strict: a replay with the eventId swapped is rejected (signature mismatch)", () => {
  const { payload, signature } = keyedBody(NOW);
  // An attacker who captured the delivery swaps in a fresh eventId so
  // the receiver's dedupe has never seen it — but without the secret
  // the signature no longer matches the altered body.
  const tampered = { ...payload, eventId: "evt-strict-replay-fresh" };
  const tamperedString = JSON.stringify(tampered);
  assert.equal(
    verifySettlementWebhookStrict(tamperedString, signature, {
      secrets: [SECRET],
      now: NOW,
    }),
    false,
  );
  // It fails on the signature comparison itself, not on a gate: the
  // legacy signature-only verifier rejects it too.
  assert.equal(
    verifySettlementWebhook(tamperedString, signature, SECRET),
    false,
  );
  // Re-signing the tampered body with the real secret restores a
  // passing verify — the rejection above is the signature, not the
  // eventId value.
  assert.equal(
    verifySettlementWebhookStrict(tamperedString, signBody(tamperedString), {
      secrets: [SECRET],
      now: NOW,
    }),
    true,
  );
});

test("strict: an in-window replay still verifies — catching it is SettlementEventDedupe's job", () => {
  // Strict bounds the replay window; it does not deduplicate. A
  // replay 4 minutes after first delivery is inside the 5-minute
  // window, so strict alone accepts it — the receiver must feed the
  // eventId into SettlementEventDedupe after a successful verify.
  // This test drives both layers together on one clock.
  let clock = NOW;
  const dedupe = new SettlementEventDedupe({
    ttlMs: 3_600_000,
    now: () => clock,
  });
  const { payload, signature } = keyedBody(NOW);
  const bodyString = JSON.stringify(payload);
  const strictOpts = () => ({ secrets: [SECRET], now: clock });

  // First delivery: strict verifies, dedupe records a first sighting.
  assert.equal(
    verifySettlementWebhookStrict(bodyString, signature, strictOpts()),
    true,
  );
  assert.equal(dedupe.checkAndRecord(payload.eventId), false);

  // Replay 4 minutes later: strict still verifies (inside the
  // window), but the dedupe now reports a duplicate.
  clock = NOW + 4 * 60_000;
  assert.equal(
    verifySettlementWebhookStrict(bodyString, signature, strictOpts()),
    true,
  );
  assert.equal(dedupe.checkAndRecord(payload.eventId), true);

  // And past the window, strict rejects the replay on its own — the
  // dedupe is the second layer, not the only one.
  clock = NOW + FIVE_MINUTES + 1;
  assert.equal(
    verifySettlementWebhookStrict(bodyString, signature, strictOpts()),
    false,
  );
});
