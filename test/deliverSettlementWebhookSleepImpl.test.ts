import test from "node:test";
import assert from "node:assert/strict";
import {
  Escrow,
  buildSettlementReport,
  buildSettlementWebhook,
  calculateDeposit,
  deliverSettlementWebhook,
  deliverSettlementWebhookToMany,
  verifySettlementWebhook,
} from "../src/index.js";
import type {
  SettlementReport,
  SettlementWebhook,
  SettlementWebhookFetchImpl,
} from "../src/index.js";

const SECRET = "whsec_test_settlement_delivery_sleepimpl_20261208";
const FIXED_NOW = "2026-12-08T13:30:00.000Z";
const URL = "https://ledger.example.com/hooks/escrow";
const URL_A = "https://a.example.com/hooks/escrow";
const URL_B = "https://b.example.com/hooks/escrow";

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function goldenReport(): SettlementReport {
  const escrow = new Escrow("esc-delivery-sleepimpl");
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

function goldenWebhook(): SettlementWebhook {
  return buildSettlementWebhook(goldenReport(), {
    secret: SECRET,
    now: FIXED_NOW,
  });
}

interface RecordedCall {
  url: string;
  init: RequestInit;
}

/** Fake fetch that replays scripted statuses and records every call. */
function scriptedFetch(
  script: number[],
  calls: RecordedCall[],
  headersFor?: (status: number) => Record<string, string>,
): SettlementWebhookFetchImpl {
  let index = 0;
  return async (url, init) => {
    calls.push({ url, init });
    const status = script[Math.min(index, script.length - 1)]!;
    index += 1;
    return new Response(status === 200 ? "{}" : "boom", {
      status,
      headers: headersFor?.(status) ?? { "content-type": "application/json" },
    });
  };
}

test("recording sleepImpl observes the capped exponential backoff sequence", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  const sleeps: Array<{ ms: number; signal: AbortSignal | undefined }> = [];
  const result = await deliverSettlementWebhook(URL, webhook, {
    fetchImpl: scriptedFetch([500, 500, 200], calls),
    sleepImpl: async (ms, signal) => {
      sleeps.push({ ms, signal });
    },
    retries: 2,
    backoffMs: 100,
    jitterMs: 0,
  });
  assert.deepEqual(result, { status: 200, attempts: 3 });
  assert.equal(calls.length, 3);
  // 100, then 100 * 2 — the deterministic exponential schedule, and
  // nothing really waited: the recording sleep resolves immediately.
  assert.deepEqual(
    sleeps.map((s) => s.ms),
    [100, 200],
  );
  // No signal was passed, so the injected sleep receives undefined.
  assert.ok(sleeps.every((s) => s.signal === undefined));
  for (const call of calls) {
    assert.equal(call.url, URL);
    assert.equal(String(new Headers(call.init.headers).get("x-signature")), webhook.signature);
  }
  assert.equal(
    verifySettlementWebhook(
      String(calls[2]!.init.body ?? ""),
      webhook.signature,
      SECRET,
    ),
    true,
  );
});

test("no-op sleepImpl retries with zero real waiting even on a huge backoff", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  const started = Date.now();
  const result = await deliverSettlementWebhook(URL, webhook, {
    fetchImpl: scriptedFetch([500, 500, 200], calls),
    sleepImpl: async () => {},
    retries: 2,
    // A real sleep would wait 60s + 120s; the injected no-op must
    // make the whole delivery return in well under a second.
    backoffMs: 60_000,
    jitterMs: 0,
  });
  const elapsedMs = Date.now() - started;
  assert.deepEqual(result, { status: 200, attempts: 3 });
  assert.equal(calls.length, 3);
  assert.ok(elapsedMs < 10_000, `delivery took ${elapsedMs}ms with a no-op sleep`);
});

test("non-function sleepImpl is a configuration error before any request", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  await assert.rejects(
    () =>
      deliverSettlementWebhook(URL, webhook, {
        fetchImpl: scriptedFetch([200], calls),
        sleepImpl: "not-a-function" as unknown as (
          ms: number,
        ) => Promise<void>,
      }),
    new Error(
      "cannot deliver settlement webhook: sleepImpl must be a function, got not-a-function",
    ),
  );
  assert.equal(calls.length, 0);
});

test("default sleep is unchanged: no sleepImpl still retries on backoffMs 0", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  const result = await deliverSettlementWebhook(URL, webhook, {
    fetchImpl: scriptedFetch([500, 200], calls),
    retries: 1,
    backoffMs: 0,
  });
  assert.deepEqual(result, { status: 200, attempts: 2 });
  assert.equal(calls.length, 2);
});

test("pre-aborted signal with an injected sleep still aborts with zero attempts", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  const sleeps: number[] = [];
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      deliverSettlementWebhook(URL, webhook, {
        fetchImpl: scriptedFetch([500, 200], calls),
        sleepImpl: async (ms) => {
          sleeps.push(ms);
        },
        signal: controller.signal,
        retries: 1,
        backoffMs: 100,
      }),
    new Error("webhook delivery aborted"),
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(sleeps, []);
});

test("injected sleep receives the delivery signal and its abort ends the delivery", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  const controller = new AbortController();
  const seenSignals: Array<AbortSignal | undefined> = [];
  await assert.rejects(
    () =>
      deliverSettlementWebhook(URL, webhook, {
        fetchImpl: scriptedFetch([500, 200], calls),
        sleepImpl: async (_ms, signal) => {
          seenSignals.push(signal);
          // The delivery handed us its own signal: abort it mid-wait
          // and reject exactly like the default sleep does.
          controller.abort();
          throw new Error("webhook delivery aborted");
        },
        signal: controller.signal,
        retries: 1,
        backoffMs: 100,
      }),
    new Error("webhook delivery aborted"),
  );
  // One failed attempt, then the aborted sleep — never a retry.
  assert.equal(calls.length, 1);
  assert.deepEqual(seenSignals, [controller.signal]);
});

test("recording sleepImpl observes a 429 Retry-After hint clamped by maxRetryDelayMs", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  const sleeps: number[] = [];
  const result = await deliverSettlementWebhook(URL, webhook, {
    fetchImpl: scriptedFetch([429, 200], calls, (status) =>
      status === 429
        ? { "retry-after": "30" }
        : { "content-type": "application/json" },
    ),
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
    retries: 1,
    backoffMs: 100,
    maxRetryDelayMs: 5_000,
  });
  assert.deepEqual(result, { status: 200, attempts: 2 });
  assert.equal(calls.length, 2);
  // Parsed hint 30,000 ms, clamped to 5,000 — the exponential
  // backoff (100 ms) never ran, and nothing really waited.
  assert.deepEqual(sleeps, [5_000]);
});

test("fan-out call-level sleepImpl flows through to every endpoint", async () => {
  const report = goldenReport();
  const callsA: RecordedCall[] = [];
  const callsB: RecordedCall[] = [];
  const sleeps: number[] = [];
  const fetchImpl: SettlementWebhookFetchImpl = async (url, init) => {
    (url === URL_A ? callsA : callsB).push({ url, init });
    const calls = url === URL_A ? callsA : callsB;
    const status = calls.length === 1 ? 500 : 200;
    return new Response(status === 200 ? "{}" : "boom", { status });
  };
  const result = await deliverSettlementWebhookToMany(
    report,
    [
      { url: URL_A, secret: SECRET },
      { url: URL_B, secret: SECRET },
    ],
    {
      fetchImpl,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      retries: 1,
      backoffMs: 100,
      jitterMs: 0,
      now: FIXED_NOW,
      eventId: "evt_sleepimpl_fanout_001",
    },
  );
  assert.equal(result.delivered, 2);
  assert.equal(result.failed, 0);
  assert.deepEqual(
    result.results.map((r) => r.attempts),
    [2, 2],
  );
  // One 100 ms wait per endpoint, both recorded by the shared sleep.
  assert.deepEqual(sleeps, [100, 100]);
});

test("per-endpoint sleepImpl override affects only its own endpoint", async () => {
  const report = goldenReport();
  const callsByUrl = new Map<string, RecordedCall[]>();
  const callLevelSleeps: number[] = [];
  const endpointASleeps: number[] = [];
  const fetchImpl: SettlementWebhookFetchImpl = async (url, init) => {
    const calls = callsByUrl.get(url) ?? [];
    calls.push({ url, init });
    callsByUrl.set(url, calls);
    const status = calls.length === 1 ? 500 : 200;
    return new Response(status === 200 ? "{}" : "boom", { status });
  };
  const result = await deliverSettlementWebhookToMany(
    report,
    [
      {
        url: URL_A,
        secret: SECRET,
        sleepImpl: async (ms) => {
          endpointASleeps.push(ms);
        },
      },
      { url: URL_B, secret: SECRET },
    ],
    {
      fetchImpl,
      sleepImpl: async (ms) => {
        callLevelSleeps.push(ms);
      },
      retries: 1,
      backoffMs: 100,
      jitterMs: 0,
      now: FIXED_NOW,
      eventId: "evt_sleepimpl_override_001",
    },
  );
  assert.equal(result.delivered, 2);
  assert.equal(result.failed, 0);
  // Endpoint A recorded its own wait; endpoint B used the call-level
  // sleep, and neither sleep saw the other's wait.
  assert.deepEqual(endpointASleeps, [100]);
  assert.deepEqual(callLevelSleeps, [100]);
});

test("per-endpoint non-function sleepImpl fails only its own endpoint", async () => {
  const report = goldenReport();
  const fetchImpl: SettlementWebhookFetchImpl = async () =>
    new Response("{}", { status: 200 });
  const result = await deliverSettlementWebhookToMany(
    report,
    [
      {
        url: URL_A,
        secret: SECRET,
        sleepImpl: "not-a-function" as unknown as (
          ms: number,
        ) => Promise<void>,
      },
      { url: URL_B, secret: SECRET },
    ],
    {
      fetchImpl,
      now: FIXED_NOW,
      eventId: "evt_sleepimpl_bad_endpoint_001",
    },
  );
  assert.equal(result.delivered, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.results[0]!.ok, false);
  assert.equal(result.results[0]!.attempts, 0);
  assert.equal(
    result.results[0]!.error,
    "cannot deliver settlement webhook: sleepImpl must be a function, got not-a-function",
  );
  assert.equal(result.results[1]!.ok, true);
  assert.equal(result.results[1]!.attempts, 1);
});

test("call-level non-function sleepImpl in fan-out throws before any request", async () => {
  const report = goldenReport();
  const calls: RecordedCall[] = [];
  const fetchImpl: SettlementWebhookFetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response("{}", { status: 200 });
  };
  await assert.rejects(
    () =>
      deliverSettlementWebhookToMany(
        report,
        [{ url: URL_A, secret: SECRET }],
        {
          fetchImpl,
          sleepImpl: 42 as unknown as (ms: number) => Promise<void>,
          now: FIXED_NOW,
          eventId: "evt_sleepimpl_bad_call_001",
        },
      ),
    new Error(
      "cannot deliver settlement webhook: sleepImpl must be a function, got 42",
    ),
  );
  assert.equal(calls.length, 0);
});

test("unknown option key still fails closed when sleepImpl is present", async () => {
  const webhook = goldenWebhook();
  const calls: RecordedCall[] = [];
  await assert.rejects(
    () =>
      deliverSettlementWebhook(URL, webhook, {
        fetchImpl: scriptedFetch([200], calls),
        sleepImpl: async () => {},
        sleepImplTypo: 1,
      } as unknown as Parameters<typeof deliverSettlementWebhook>[2]),
    new Error(
      'cannot deliver settlement webhook: unknown option "sleepImplTypo"',
    ),
  );
  assert.equal(calls.length, 0);
});
