/**
 * Signed quorum snapshot envelope parser fuzz (backlog #1549):
 * `restoreSignedQuorumSnapshot(config, envelope, secret, opts?)`
 * (`src/quorum.ts:1914`) is the last untrusted-input parser in this
 * repo without a fuzz corpus — `ls test/ | grep -i fuzz` lists only
 * `historyParserFuzz`, `parseMinorUnitsFuzz`, and
 * `settlementReportParserFuzz`. It validates the envelope shape
 * (unknown fields, version, canonical-ISO `expiresAt`, 64-hex `mac`),
 * checks the HMAC before expiry and before any snapshot parsing,
 * and then runs the same strict snapshot validation as
 * `restoreQuorum`. The envelope crosses a trust boundary
 * (SECURITY.md: "When the snapshot crosses an untrusted boundary,
 * wrap it in the HMAC-signed envelope… a forged `verified` flag or
 * an invented approval fails closed at restore"), but until now it
 * was only covered by hand-written corrupt samples
 * (`test/quorumSignedSnapshot.test.ts`).
 *
 * Following the `settlementReportParserFuzz` paradigm, this file
 * subjects three golden envelopes to deterministic seeded structural
 * mutations (fixed seed 20261203, mulberry32 — the same generator
 * as the sibling fuzz corpora):
 *
 *   - corpus A: 1000 mutations of a no-expiry envelope over a
 *     seeded 3-of-5 quorum (dao-1 verified via `approveSigned`
 *     with evidence, dao-2 plain approve with evidence, dao-3
 *     plain approve)
 *   - corpus B: 400 mutations of the same quorum exported with
 *     `expiresAt: 2026-11-15T00:00:00.000Z`, restored with
 *     `now` at T0 (inside the window)
 *   - corpus C: 200 mutations of an empty-quorum envelope (no
 *     approvals), which pins the degenerate shape
 *
 * Half of each corpus is re-signed after mutation with the real
 * secret (via the same independent canonical-JSON re-implementation
 * the hand-written test uses), so the mutations reach the inner
 * snapshot validation instead of dying at the MAC check; the other
 * half keeps the stale MAC, so every tamper is caught by the MAC
 * first. Every mutated envelope goes through a JSON round-trip
 * before restore — the persisted form the restore is documented to
 * receive (`JSON.parse` of the stored envelope).
 *
 * The contract under fuzz is deliberately either/or, with the same
 * assertion calibre as #182/#1528: a mutated envelope is either
 * accepted AND is a sanitized fixed point (the restored quorum's
 * approval log is item-for-item the envelope snapshot's approvals —
 * no forged `verified` flag and no invented approval survives — the
 * counted/has-quorum/verified counts agree with the snapshot, the
 * restored snapshot equals the fed snapshot up to the documented
 * signer-order canonicalization to config order, and re-exporting
 * the restored quorum re-restores to the same snapshot), or it is
 * rejected with a plain `Error` whose message starts with one of
 * the restore's documented prefixes (`Quorum: invalid signed
 * snapshot envelope:`, `Quorum: signed snapshot MAC mismatch:`,
 * `Quorum: signed snapshot envelope expired at`, `invalid quorum
 * snapshot:`, or the secret/canonicalization configuration
 * prefixes). A TypeError / ReferenceError / SyntaxError /
 * RangeError escaping, or a silently accepted forged `verified`
 * flag or invented approval, fails the run.
 *
 * Timing guard (backlog #246, same pre-emptive alignment as the
 * sibling fuzz files): the per-call 50ms wall-clock budget is
 * asserted on the corpus MEDIAN, plus a separate catastrophic
 * worst-case bound of 20x the budget, so a handful of scheduler
 * pauses cannot fail the run but one pathological input cannot hide
 * behind the median either.
 *
 * Two deliberate restore properties this fuzz pins rather than
 * "fixing": (1) a MAC-valid envelope whose snapshot was re-signed
 * after mutation is trusted as written by the quorum itself — an
 * invented approval or a flipped `verified` flag in it restores
 * as-is, because the MAC proves the writer held the secret; only
 * a tamper WITHOUT the secret must fail. That is the design the
 * hand-written test pins ("tampering a verified flag fails with a
 * MAC mismatch"), and the fixed-point assertion covers the
 * re-signed side by demanding the restored state equal the fed
 * snapshot exactly. (2) Restoring canonicalizes the snapshot's
 * signer order to config order (`buildQuorum` keeps
 * `signerList = [...config.signers]`), so a re-signed
 * signer-reorder mutation restores with config-order signers and
 * the fixed-point comparison sorts both signer lists; the
 * re-export MAC equality is asserted only when the fed signers
 * were already in config order.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  approvalStatement,
  createQuorum,
  exportSignedQuorumSnapshot,
  restoreSignedQuorumSnapshot,
} from "../src/index.js";
import type {
  ApprovalLogEntry,
  Quorum,
  QuorumConfig,
  QuorumSignedSnapshotEnvelope,
  QuorumSnapshot,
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

const SEED = 20261203;
const MAX_MS = 50;
const CORPUS_A_CASES = 1000;
const CORPUS_B_CASES = 400;
const CORPUS_C_CASES = 200;
/** Catastrophic single-case bound: 20x the median budget (see header). */
const CATASTROPHIC_MS = MAX_MS * 20;

const SECRET = "quorum-snapshot-signing-secret-for-tests";
const WRONG_SECRET = "quorum-snapshot-signing-secret-that-is-wrong";
const T0 = Date.parse("2026-11-14T00:00:00.000Z");
const T0_ISO = "2026-11-14T00:00:00.000Z";
const EXPIRES_AT = "2026-11-15T00:00:00.000Z";
const SIGNERS = ["dao-1", "dao-2", "dao-3", "dao-4", "dao-5"];

/** Mutable clock so expiry tests can move time without rebuilding. */
function clock() {
  let nowMs = T0;
  return {
    now: () => nowMs,
    set: (ms: number) => {
      nowMs = ms;
    },
  };
}

/** ed25519 pairs generated with no export options are KeyObjects at runtime. */
type Ed25519KeyPair = { publicKey: KeyObject; privateKey: KeyObject };

function keyPairs() {
  const keys = new Map<string, Ed25519KeyPair>();
  for (const signerId of SIGNERS)
    keys.set(signerId, generateKeyPairSync("ed25519"));
  return keys;
}

function signApproval(pair: Ed25519KeyPair, signerId: string): Buffer {
  return sign(null, approvalStatement(signerId), pair.privateKey);
}

function publicKeys(
  keys: Map<string, Ed25519KeyPair>,
): Record<string, KeyObject> {
  return Object.fromEntries(
    [...keys.entries()].map(([id, pair]) => [id, pair.publicKey]),
  );
}

/**
 * Seeded quorum: threshold 3 of 5 — dao-1 verified via `approveSigned`
 * (with evidence), dao-2 plain `approve()` (with evidence), dao-3
 * plain `approve()` without evidence. dao-1/dao-2/dao-3 reach quorum.
 * Mirrors `test/quorumSignedSnapshot.test.ts`.
 */
function seededQuorum(): { quorum: Quorum; config: QuorumConfig } {
  const c = clock();
  const keys = keyPairs();
  const config: QuorumConfig = {
    threshold: 3,
    signers: SIGNERS,
    now: c.now,
    signerPublicKeys: publicKeys(keys),
  };
  const quorum = createQuorum(config);
  quorum.approveSigned(
    "dao-1",
    signApproval(keys.get("dao-1")!, "dao-1"),
    "gov-proposal-42",
  );
  quorum.approve("dao-2", "vote-record-7");
  quorum.approve("dao-3");
  return { quorum, config };
}

function emptyQuorum(): { quorum: Quorum; config: QuorumConfig } {
  const c = clock();
  const keys = keyPairs();
  const config: QuorumConfig = {
    threshold: 3,
    signers: SIGNERS,
    now: c.now,
    signerPublicKeys: publicKeys(keys),
  };
  return { quorum: createQuorum(config), config };
}

/** Deep-clone a JSON value so mutations don't fight Object.freeze. */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Independent canonical-JSON re-implementation (keys sorted
 * recursively, array order preserved) for re-signing mutated
 * snapshots — the same helper the hand-written test uses, so a
 * re-signed envelope passes the library's MAC check exactly when
 * the mutation is MAC-covered and must then face the snapshot
 * validation underneath.
 */
function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  throw new Error(`cannot canonicalize ${typeof value}`);
}

function macFor(snapshot: QuorumSnapshot, secret: string, expiresAt?: string): string {
  const input = expiresAt === undefined ? snapshot : { expiresAt, snapshot };
  return createHmac("sha256", secret)
    .update(canonicalJson(input), "utf8")
    .digest("hex");
}

type Rand = () => number;

function makePicker(rand: Rand) {
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(arr: readonly T[]): T => arr[int(arr.length)]!;
  return { int, pick };
}

const WRONG_VALUES: readonly unknown[] = [
  null,
  42,
  "x",
  true,
  {},
  [],
  Number.NaN,
];

/** One structural mutation of a golden envelope object. */
function mutateEnvelope(
  golden: QuorumSignedSnapshotEnvelope,
  rand: Rand,
): QuorumSignedSnapshotEnvelope {
  const { int, pick } = makePicker(rand);
  const env = clone(golden) as unknown as Record<string, unknown>;
  const snap = env.snapshot as Record<string, unknown>;
  const approvals = Array.isArray(snap?.approvals)
    ? (snap.approvals as unknown[])
    : [];
  const op = int(12);
  switch (op) {
    case 0: {
      // delete a top-level field
      delete env[pick(["v", "snapshot", "mac", "expiresAt"] as const)];
      break;
    }
    case 1: {
      // retype a top-level field
      const field = pick(["v", "mac", "expiresAt", "snapshot"] as const);
      if (field === "v") env.v = pick([2, "1", null, 0, 1.5, true]);
      else if (field === "mac")
        env.mac = pick([
          "0".repeat(63),
          "0".repeat(65),
          "A".repeat(64),
          "g".repeat(64),
          42,
          null,
          "",
          "abcd",
        ]);
      else if (field === "expiresAt")
        env.expiresAt = pick([
          "2026-11-15 00:00:00",
          "2026-11-15T00:00:00Z",
          "2026-11-15",
          42,
          null,
          "",
          "not-a-date",
        ]);
      else env.snapshot = pick([null, 42, "x", [], true]);
      break;
    }
    case 2: {
      // inject an unknown top-level field (including a smuggled secret)
      env[pick(["secret", "bogus", "extra", "signature"])] = pick([
        SECRET,
        1,
        "x",
        null,
      ]);
      break;
    }
    case 3: {
      // tamper a snapshot scalar: threshold / signers / window
      const where = pick(["threshold", "signers", "window", "v"] as const);
      if (where === "threshold")
        snap.threshold = pick([2, 4, 0, 1.5, "3", null, 6]);
      else if (where === "signers") {
        const signers = snap.signers as unknown[];
        const sub = int(4);
        if (sub === 0) signers.splice(int(signers.length), 1);
        else if (sub === 1) {
          const i = int(signers.length);
          signers.splice(i, 0, signers[i]);
        } else if (sub === 2) {
          const i = int(signers.length);
          const j = int(signers.length);
          [signers[i], signers[j]] = [signers[j], signers[i]];
        } else {
          signers[int(signers.length)] = pick(["dao-99", "", 42, null]);
        }
      } else if (where === "window") {
        snap.maxApprovalAgeMs = pick([60_000, -1, 0, "x", null, Number.NaN]);
      } else {
        snap.v = pick([2, "1", null, 0]);
      }
      break;
    }
    case 4: {
      // tamper one approval entry: forge verified, rename the
      // signer, move the timestamp, break the evidence, or add an
      // unknown field — the forged-verified and invented-approval
      // attacks the envelope exists to stop.
      if (approvals.length === 0) {
        // Degenerate golden: invent an approval from nothing.
        approvals.push({ signerId: "dao-1", at: T0_ISO });
        break;
      }
      const i = int(approvals.length);
      const entry = approvals[i] as Record<string, unknown>;
      const sub = int(8);
      if (sub === 0) {
        // Forge dao-2's unverified vote into a "verified" one (or
        // strip dao-1's flag the other way).
        if (entry.verified === true) delete entry.verified;
        else entry.verified = true;
      } else if (sub === 1) {
        entry.signerId = pick(["dao-5", "dao-99", "", 42, null]);
      } else if (sub === 2) {
        entry.at = pick([
          "2026-11-14 00:00:00",
          "2026-11-14T00:00:00Z",
          "2026-11-13T23:59:59.999Z",
          "2026-11-14T00:00:00.001Z",
          42,
          null,
          "",
        ]);
      } else if (sub === 3) {
        entry.evidence = pick(["", 42, null, "x".repeat(300), "x".repeat(40_000)]);
      } else if (sub === 4) {
        delete entry.evidence;
      } else if (sub === 5) {
        entry.verified = pick([false, "true", 1, null]);
      } else if (sub === 6) {
        entry[pick(["note", "bogus", "signature"])] = pick([1, "x", null]);
      } else {
        delete entry[pick(["signerId", "at"] as const)];
      }
      break;
    }
    case 5: {
      // reshape the approvals array: drop / duplicate / reorder /
      // replace an entry, or invent an approval for a signer that
      // never voted.
      if (approvals.length === 0) {
        approvals.push({ signerId: "dao-4", at: T0_ISO });
        break;
      }
      const sub = int(5);
      if (sub === 0) {
        approvals.splice(int(approvals.length), 1);
      } else if (sub === 1) {
        const i = int(approvals.length);
        approvals.splice(i, 0, clone(approvals[i]));
      } else if (sub === 2) {
        const i = int(approvals.length);
        const j = int(approvals.length);
        [approvals[i], approvals[j]] = [approvals[j], approvals[i]];
      } else if (sub === 3) {
        approvals[int(approvals.length)] = pick([
          null,
          42,
          "x",
          [],
          true,
          { signerId: "dao-99", at: T0_ISO },
        ]);
      } else {
        // Invented approval: a real signer, a canonical timestamp —
        // shape-valid, so it restores iff the MAC covers it.
        approvals.push({
          signerId: pick(["dao-4", "dao-5"]),
          at: pick([T0_ISO, "2026-11-14T00:00:01.000Z"]),
          ...(rand() < 0.5 ? { evidence: "late-vote-9" } : {}),
        });
      }
      break;
    }
    case 6: {
      // inject an unknown field inside the snapshot itself
      snap[pick(["bogus", "deadline", "extra"])] = pick([1, "x", null]);
      break;
    }
    case 7: {
      // move the expiry: extend it, pull it into the past, or add
      // one to an envelope that never expires.
      if (rand() < 0.5) {
        env.expiresAt = pick([
          "2027-11-15T00:00:00.000Z",
          "2026-11-13T00:00:00.000Z",
          "2026-11-14T00:00:00.000Z",
        ]);
      } else {
        delete env.expiresAt;
      }
      break;
    }
    case 8: {
      // truncate the mac or the snapshot's evidence string
      if (typeof env.mac === "string" && rand() < 0.5) {
        env.mac = (env.mac as string).slice(0, int(64));
      } else if (approvals.length > 0) {
        const i = int(approvals.length);
        const entry = approvals[i] as Record<string, unknown>;
        if (typeof entry.evidence === "string")
          entry.evidence = (entry.evidence as string).slice(
            0,
            int((entry.evidence as string).length),
          );
        else entry.evidence = "gov";
      } else {
        env.mac = (env.mac as string).slice(0, 32);
      }
      break;
    }
    case 9: {
      // retype the approvals container itself
      snap.approvals = pick([null, 42, "x", {}, true]);
      break;
    }
    case 10: {
      // corrupt the snapshot's `v` and `threshold` together, or
      // swap the whole snapshot for a same-shaped stranger
      if (rand() < 0.5) {
        snap.v = 2;
        snap.threshold = 1;
      } else {
        env.snapshot = {
          v: 1,
          threshold: 3,
          signers: ["dao-1", "dao-2"],
          approvals: [],
        };
      }
      break;
    }
    case 11: {
      // benign reshapes the restore must still accept: reorder the
      // signers (a set, not an order) or re-approve the same signer
      // at a later timestamp (a legitimate fresh entry).
      if (rand() < 0.5) {
        const signers = snap.signers as unknown[];
        const i = int(signers.length);
        const j = int(signers.length);
        [signers[i], signers[j]] = [signers[j], signers[i]];
      } else if (approvals.length > 0) {
        const i = int(approvals.length);
        const entry = approvals[i] as Record<string, unknown>;
        approvals.push({
          signerId: entry.signerId,
          at: "2026-11-14T00:00:01.000Z",
        });
      } else {
        approvals.push({ signerId: "dao-1", at: T0_ISO });
      }
      break;
    }
  }
  return env as unknown as QuorumSignedSnapshotEnvelope;
}

/**
 * Re-sign a mutated envelope with the real secret when the mutation
 * left a MAC-coverable shape, so the case reaches the inner snapshot
 * validation. Returns false when the mutation broke the shape
 * beyond re-signing (non-JSON value, non-object snapshot): the case
 * then keeps its stale MAC and must fail at the MAC check instead.
 */
function tryResign(
  env: QuorumSignedSnapshotEnvelope,
): boolean {
  const record = env as unknown as Record<string, unknown>;
  const snapshot = record.snapshot;
  if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot))
    return false;
  const expiresAt =
    typeof record.expiresAt === "string" ? record.expiresAt : undefined;
  try {
    record.mac = macFor(snapshot as QuorumSnapshot, SECRET, expiresAt);
    return true;
  } catch {
    return false;
  }
}

interface FuzzCase {
  envelope: unknown;
  resigned: boolean;
}

function buildCorpora(): {
  a: FuzzCase[];
  b: FuzzCase[];
  c: FuzzCase[];
} {
  const { quorum: q1, config: c1 } = seededQuorum();
  const goldenA = exportSignedQuorumSnapshot(q1, SECRET);
  const goldenB = exportSignedQuorumSnapshot(q1, SECRET, {
    expiresAt: EXPIRES_AT,
  });
  const { quorum: q3 } = emptyQuorum();
  const goldenC = exportSignedQuorumSnapshot(q3, SECRET);
  void c1;
  const build = (
    golden: QuorumSignedSnapshotEnvelope,
    n: number,
    rand: Rand,
  ): FuzzCase[] =>
    Array.from({ length: n }, (_, i) => {
      const resigned = i % 2 === 0;
      const mutated = mutateEnvelope(golden, rand);
      const didResign = resigned && tryResign(mutated);
      // The persisted form: JSON round-trip before restore.
      const envelope = JSON.parse(JSON.stringify(mutated)) as unknown;
      return { envelope, resigned: didResign };
    });
  return {
    a: build(goldenA, CORPUS_A_CASES, mulberry32(SEED)),
    b: build(goldenB, CORPUS_B_CASES, mulberry32(SEED)),
    c: build(goldenC, CORPUS_C_CASES, mulberry32(SEED)),
  };
}

const GOLDEN_A = (() => {
  const { quorum } = seededQuorum();
  return exportSignedQuorumSnapshot(quorum, SECRET);
})();
const GOLDEN_B = (() => {
  const { quorum } = seededQuorum();
  return exportSignedQuorumSnapshot(quorum, SECRET, { expiresAt: EXPIRES_AT });
})();
const GOLDEN_C = (() => {
  const { quorum } = emptyQuorum();
  return exportSignedQuorumSnapshot(quorum, SECRET);
})();

/** Rejection prefixes the restore is documented to throw. */
const REJECTION_PREFIXES: readonly string[] = [
  "Quorum: invalid signed snapshot envelope:",
  "Quorum: signed snapshot MAC mismatch:",
  "Quorum: signed snapshot envelope expired at ",
  "invalid quorum snapshot:",
  "Quorum: signed snapshot secret must not be empty",
  "Quorum: signed snapshot secret must be a non-empty string or Buffer, got ",
  "Quorum: cannot canonicalize ",
];

function assertPlainInvalid(err: unknown): void {
  assert.ok(err instanceof Error, `expected an Error, got ${String(err)}`);
  assert.equal(
    (err as Error).constructor,
    Error,
    `expected a plain Error, got ${(err as Error).constructor?.name}: ${(err as Error).message}`,
  );
  assert.ok(
    REJECTION_PREFIXES.some((p) => (err as Error).message.startsWith(p)),
    `error message ${JSON.stringify((err as Error).message)} must start with one of ${REJECTION_PREFIXES.join(" | ")}`,
  );
}

/**
 * Expected counting state for a snapshot under a config with no
 * expiry window: each signer's latest entry counts, in log order of
 * that latest entry.
 */
function expectedCounts(approvals: readonly ApprovalLogEntry[]): {
  counted: string[];
  verified: string[];
} {
  const latestIndex = new Map<string, number>();
  const latestVerified = new Map<string, boolean>();
  approvals.forEach((entry, i) => {
    latestIndex.set(entry.signerId, i);
    latestVerified.set(entry.signerId, entry.verified === true);
  });
  const counted = [...latestIndex.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([signerId]) => signerId);
  const verified = counted.filter((s) => latestVerified.get(s) === true);
  return { counted, verified };
}

/** Accepted envelopes must be sanitized fixed points. */
function assertEnvelopeFixedPoint(
  config: QuorumConfig,
  fed: QuorumSignedSnapshotEnvelope,
  restored: Quorum,
): void {
  const fedSnapshot = fed.snapshot as QuorumSnapshot;
  // The approval log is item-for-item the fed snapshot's approvals:
  // no forged `verified` flag and no invented approval survives.
  assert.deepEqual(restored.approvalLog(), fedSnapshot.approvals);
  // The restored snapshot equals the fed snapshot up to the
  // documented signer-order canonicalization (config order), and
  // the restored signers are exactly the config order.
  const restoredSnapshot = restored.snapshot();
  assert.deepEqual(restoredSnapshot.signers, config.signers);
  assert.deepEqual(
    { ...restoredSnapshot, signers: [...restoredSnapshot.signers].sort() },
    { ...fedSnapshot, signers: [...fedSnapshot.signers].sort() },
  );
  // Counting agrees with the snapshot: each signer's latest entry
  // counts, verified exactly where the snapshot says verified.
  const { counted, verified } = expectedCounts(fedSnapshot.approvals);
  assert.deepEqual(restored.approvals(), counted);
  assert.equal(restored.approvalCount(), counted.length);
  assert.equal(restored.hasQuorum(), counted.length >= fedSnapshot.threshold);
  assert.deepEqual(restored.verifiedApprovals(), verified);
  assert.equal(restored.verifiedApprovalCount(), verified.length);
  // Second-order fixed point: re-exporting the restored quorum and
  // restoring that envelope again yields the same snapshot.
  const reExported = exportSignedQuorumSnapshot(
    restored,
    SECRET,
    fed.expiresAt !== undefined ? { expiresAt: fed.expiresAt } : undefined,
  );
  if (
    JSON.stringify(fedSnapshot.signers) ===
    JSON.stringify(config.signers)
  ) {
    // No signer-order normalization happened, so the re-export
    // must reproduce the fed envelope's MAC exactly.
    assert.equal(reExported.mac, fed.mac);
  }
  const restoredAgain = restoreSignedQuorumSnapshot(
    config,
    reExported,
    SECRET,
    fed.expiresAt !== undefined ? { now: T0 } : undefined,
  );
  assert.deepEqual(restoredAgain.snapshot(), restoredSnapshot);
}

test("fuzz: golden controls restore cleanly through the signed path", () => {
  const { quorum: q1, config: c1 } = seededQuorum();
  const restoredA = restoreSignedQuorumSnapshot(c1, GOLDEN_A, SECRET);
  assertEnvelopeFixedPoint(c1, GOLDEN_A, restoredA);
  assert.deepEqual(restoredA.snapshot(), q1.snapshot());
  const restoredB = restoreSignedQuorumSnapshot(c1, GOLDEN_B, SECRET, {
    now: T0,
  });
  assertEnvelopeFixedPoint(c1, GOLDEN_B, restoredB);
  assert.deepEqual(restoredB.snapshot(), q1.snapshot());
  // Restoring exactly at expiresAt still succeeds.
  const atExpiry = restoreSignedQuorumSnapshot(c1, GOLDEN_B, SECRET, {
    now: Date.parse(EXPIRES_AT),
  });
  assert.deepEqual(atExpiry.snapshot(), q1.snapshot());
  const { quorum: q3, config: c3 } = emptyQuorum();
  const restoredC = restoreSignedQuorumSnapshot(c3, GOLDEN_C, SECRET);
  assertEnvelopeFixedPoint(c3, GOLDEN_C, restoredC);
  assert.deepEqual(restoredC.snapshot(), q3.snapshot());
  assert.equal(restoredC.hasQuorum(), false);
  assert.equal(restoredC.approvalCount(), 0);
});

test("fuzz: corpora are deterministic for the fixed seed and sized as documented", () => {
  const a = buildCorpora();
  const b = buildCorpora();
  const total = a.a.length + a.b.length + a.c.length;
  assert.equal(
    total,
    CORPUS_A_CASES + CORPUS_B_CASES + CORPUS_C_CASES,
  );
  assert.ok(total >= 1500, `only ${total} cases`);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  // Each corpus is half re-signed: the re-signed half must reach
  // the inner snapshot validation, the stale-MAC half the MAC check.
  for (const [label, corpus] of [
    ["A", a.a],
    ["B", a.b],
    ["C", a.c],
  ] as const) {
    const resigned = corpus.filter((c) => c.resigned).length;
    assert.ok(
      resigned > corpus.length * 0.3,
      `${label}: only ${resigned}/${corpus.length} cases re-signed`,
    );
  }
});

function runCorpus(
  label: string,
  corpus: readonly FuzzCase[],
  config: QuorumConfig,
  restoreOpts?: { now: number },
): void {
  let accepted = 0;
  let rejected = 0;
  let acceptedResigned = 0;
  let acceptedStaleMac = 0;
  const dts: number[] = [];
  for (const { envelope, resigned } of corpus) {
    const t0 = performance.now();
    try {
      const restored = restoreSignedQuorumSnapshot(
        config,
        envelope,
        SECRET,
        restoreOpts,
      );
      accepted++;
      if (resigned) acceptedResigned++;
      else acceptedStaleMac++;
      assertEnvelopeFixedPoint(
        config,
        envelope as QuorumSignedSnapshotEnvelope,
        restored,
      );
    } catch (err) {
      rejected++;
      assertPlainInvalid(err);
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
    accepted > 0 && rejected > 0,
    `${label}: accepted=${accepted} rejected=${rejected}`,
  );
  console.log(
    `fuzz ${label}: ${corpus.length} cases, ${accepted} accepted (${acceptedResigned} re-signed, ${acceptedStaleMac} stale-MAC), ${rejected} rejected, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
}

test("fuzz: corpus A (no-expiry envelope) never throws a non-Error and never accepts a forgery", () => {
  const { a } = buildCorpora();
  const { config } = seededQuorum();
  runCorpus("restoreSignedQuorumSnapshot/no-expiry", a, config);
});

test("fuzz: corpus B (expiring envelope) never throws a non-Error and never accepts a forgery", () => {
  const { b } = buildCorpora();
  const { config } = seededQuorum();
  runCorpus(
    "restoreSignedQuorumSnapshot/expiring",
    b,
    config,
    { now: T0 },
  );
});

test("fuzz: corpus C (empty-quorum envelope) never throws a non-Error and never accepts a forgery", () => {
  const { c } = buildCorpora();
  const { config } = emptyQuorum();
  runCorpus("restoreSignedQuorumSnapshot/empty-quorum", c, config);
});

test("fuzz: non-object envelopes and hostile secrets fail closed with a plain Error", () => {
  const { config } = seededQuorum();
  for (const bad of [null, undefined, 42, "x", true, {}, Number.NaN]) {
    assert.throws(
      () => restoreSignedQuorumSnapshot(config, bad, SECRET),
      (err: unknown) => {
        assertPlainInvalid(err);
        return true;
      },
    );
  }
  // An array is not an envelope, and a bare snapshot is not one
  // either — the unsigned path's shape is rejected here first.
  for (const bad of [[], [GOLDEN_A], clone(GOLDEN_A.snapshot)]) {
    assert.throws(
      () => restoreSignedQuorumSnapshot(config, bad, SECRET),
      (err: unknown) => {
        assertPlainInvalid(err);
        return true;
      },
    );
  }
  // A wrong secret fails as a MAC mismatch; an empty or mistyped
  // secret fails as a configuration error — both plain Errors.
  assert.throws(
    () => restoreSignedQuorumSnapshot(config, GOLDEN_A, WRONG_SECRET),
    /Quorum: signed snapshot MAC mismatch/,
  );
  assert.throws(
    () => restoreSignedQuorumSnapshot(config, GOLDEN_A, ""),
    /Quorum: signed snapshot secret must not be empty/,
  );
  assert.throws(
    () => restoreSignedQuorumSnapshot(config, GOLDEN_A, 42 as unknown as string),
    /Quorum: signed snapshot secret must be a non-empty string or Buffer, got number/,
  );
  // A Buffer secret verifies the same envelope as the string form.
  const restored = restoreSignedQuorumSnapshot(
    config,
    GOLDEN_A,
    Buffer.from(SECRET, "utf8"),
  );
  assert.equal(restored.hasQuorum(), true);
});

test("fuzz: an expired envelope is rejected and restore options are validated", () => {
  const { config } = seededQuorum();
  assert.throws(
    () =>
      restoreSignedQuorumSnapshot(config, GOLDEN_B, SECRET, {
        now: Date.parse(EXPIRES_AT) + 1,
      }),
    new RegExp(`Quorum: signed snapshot envelope expired at ${EXPIRES_AT}`),
  );
  // A tampered expiry reports a MAC mismatch, never an expiry.
  const tampered = clone(GOLDEN_B);
  tampered.expiresAt = "2027-11-15T00:00:00.000Z";
  assert.throws(
    () =>
      restoreSignedQuorumSnapshot(config, tampered, SECRET, {
        now: Date.parse("2026-11-16T00:00:00.000Z"),
      }),
    /Quorum: signed snapshot MAC mismatch/,
  );
  // Unknown restore options and a non-finite clock fail closed.
  assert.throws(
    () =>
      restoreSignedQuorumSnapshot(config, GOLDEN_A, SECRET, {
        clock: T0,
      } as unknown as { now: number }),
    /Quorum: invalid signed snapshot envelope: unknown option "clock"/,
  );
  assert.throws(
    () =>
      restoreSignedQuorumSnapshot(config, GOLDEN_B, SECRET, {
        now: Number.NaN,
      }),
    /Quorum: invalid signed snapshot envelope: restore option now must be a finite number/,
  );
});

test("fuzz: benign envelope variants still restore", () => {
  const { quorum, config } = seededQuorum();
  // JSON round-trip (the persisted form) and shuffled key order.
  const roundTripped = JSON.parse(
    JSON.stringify(GOLDEN_A),
  ) as QuorumSignedSnapshotEnvelope;
  const restored = restoreSignedQuorumSnapshot(config, roundTripped, SECRET);
  assert.deepEqual(restored.snapshot(), quorum.snapshot());
  const shuffled = {
    mac: GOLDEN_A.mac,
    snapshot: GOLDEN_A.snapshot,
    v: 1,
  } as QuorumSignedSnapshotEnvelope;
  assert.deepEqual(
    restoreSignedQuorumSnapshot(config, shuffled, SECRET).snapshot(),
    quorum.snapshot(),
  );
  // An envelope exported without expiresAt never expires, even far
  // in the future.
  const farFuture = restoreSignedQuorumSnapshot(config, GOLDEN_A, SECRET, {
    now: Date.parse("2031-01-01T00:00:00.000Z"),
  });
  assert.deepEqual(farFuture.snapshot(), quorum.snapshot());
});
