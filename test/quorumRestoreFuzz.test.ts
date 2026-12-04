/**
 * Unsigned quorum snapshot restore fuzz (backlog #1571): the other
 * half of #1549. `restoreSignedQuorumSnapshot` got its fuzz corpus
 * in `test/quorumSignedSnapshotFuzz.test.ts`, but the plain
 * `restoreQuorum(config, snapshot: unknown)` (`src/quorum.ts:1304`)
 * — which shares the strict snapshot shape bar and the config-match
 * checks, but has no MAC and no expiry — was still only covered by
 * hand-written corrupt samples (`test/quorumSnapshot.test.ts`).
 * Dataquest already closed its twin gap (#1550, corpus D: 200
 * mutations straight at `restoreQuorum`); escrow is the unaligned
 * half, and the plain restore eats equally attacker-controlled
 * input (a snapshot on disk, or one passed across processes).
 *
 * Following the `quorumSnapshotFuzz` corpus-D paradigm (and the
 * sibling fuzz files), this file subjects two golden snapshots to
 * deterministic seeded structural mutations (fixed seed 20261203,
 * mulberry32 — the same generator and the same seed as the signed
 * fuzz twin):
 *
 *   - corpus A: 500 mutations of a seeded 3-of-5 quorum snapshot
 *     (dao-1 verified via `approveSigned` with evidence, dao-2
 *     plain `approve` with evidence, dao-3 plain `approve`)
 *   - corpus B: 300 mutations of an empty-quorum snapshot (no
 *     approvals), which pins the degenerate shape
 *
 * Every mutated snapshot goes through a JSON round-trip before
 * restore — the persisted form the restore is documented to
 * receive (`JSON.parse` of the stored snapshot).
 *
 * The contract under fuzz is deliberately either/or, with the same
 * assertion calibre as #1549/#1550: a mutated snapshot is either
 * accepted AND is a sanitized fixed point, or it is rejected with
 * a plain `Error` whose message starts with `invalid quorum
 * snapshot:`. A TypeError / ReferenceError / SyntaxError /
 * RangeError escaping, or a silently accepted forged `verified`
 * flag or invented approval, fails the run.
 *
 * Escrow's unsigned fixed point differs from the signed twin's in
 * exactly one documented place (backlog #1419): the unsigned
 * restore DROPS every `verified: true` flag — the snapshot
 * carries no signature, so a flag in it, whether written by
 * `snapshot()` or hand-written by anyone with a text editor, is
 * dropped and every restored approval enters as an unverified
 * claim. The count is unchanged (verified and unverified approvals
 * count identically), only the flag is dropped, and a restored
 * entry can re-earn it: `approveSigned()` on a still-counted
 * signer upgrades the entry in place, keeping its original
 * timestamp. So the accepted-side assertions compare against the
 * fed snapshot with `verified` stripped from every entry:
 * the restored approval log is item-for-item the stripped fed
 * approvals, `verifiedApprovals()` is always empty, the restored
 * snapshot equals the stripped fed snapshot up to the documented
 * signer-order canonicalization to config order, the counted /
 * has-quorum counts agree with the stripped snapshot, and
 * restoring the restored snapshot again yields the same snapshot.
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
import { performance } from "node:perf_hooks";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  approvalStatement,
  createQuorum,
  restoreQuorum,
} from "../src/index.js";
import type {
  ApprovalLogEntry,
  Quorum,
  QuorumConfig,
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
const CORPUS_A_CASES = 500;
const CORPUS_B_CASES = 300;
/** Catastrophic single-case bound: 20x the median budget (see header). */
const CATASTROPHIC_MS = MAX_MS * 20;

const T0 = Date.parse("2026-11-14T00:00:00.000Z");
const T0_ISO = "2026-11-14T00:00:00.000Z";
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
 * Mirrors `test/quorumSignedSnapshotFuzz.test.ts`.
 */
function seededQuorum(): {
  quorum: Quorum;
  config: QuorumConfig;
  keys: Map<string, Ed25519KeyPair>;
} {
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
  return { quorum, config, keys };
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

type Rand = () => number;

function makePicker(rand: Rand) {
  const int = (n: number): number => Math.floor(rand() * n);
  const pick = <T>(arr: readonly T[]): T => arr[int(arr.length)]!;
  return { int, pick };
}

/**
 * One structural mutation of a golden unsigned snapshot — the
 * envelope-level ops that touch a snapshot in the signed fuzz,
 * minus the envelope fields (`v` / `mac` / `expiresAt` on the
 * envelope cannot occur here) and minus the MAC half: every case
 * goes straight to `restoreQuorum`'s shape bar.
 */
function mutateSnapshot(
  golden: QuorumSnapshot,
  rand: Rand,
): QuorumSnapshot {
  const { int, pick } = makePicker(rand);
  const snap = clone(golden) as unknown as Record<string, unknown>;
  const approvals = Array.isArray(snap?.approvals)
    ? (snap.approvals as unknown[])
    : [];
  const op = int(9);
  switch (op) {
    case 0: {
      // delete a snapshot field
      delete snap[pick(["v", "threshold", "signers", "approvals", "maxApprovalAgeMs"] as const)];
      break;
    }
    case 1: {
      // retype a snapshot field
      const field = pick(["v", "threshold", "signers", "approvals", "maxApprovalAgeMs"] as const);
      if (field === "v") snap.v = pick([2, "1", null, 0, 1.5, true]);
      else if (field === "threshold")
        snap.threshold = pick([2, 4, 0, 1.5, "3", null, 6]);
      else if (field === "signers")
        snap.signers = pick([null, 42, "x", {}, true, ["dao-1"]]);
      else if (field === "approvals")
        snap.approvals = pick([null, 42, "x", {}, true]);
      else snap.maxApprovalAgeMs = pick([60_000, -1, 0, "x", null, Number.NaN]);
      break;
    }
    case 2: {
      // inject an unknown field inside the snapshot (including a
      // smuggled envelope field)
      snap[pick(["bogus", "deadline", "extra", "mac"])] = pick([1, "x", null]);
      break;
    }
    case 3: {
      // tamper a snapshot scalar: threshold / signers / window / v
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
      // unknown field — the forged-verified attack the unsigned
      // restore exists to neutralize by dropping the flag.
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
        // strip dao-1's flag the other way) — either way the
        // restore must drop it, never trust it.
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
        // shape-valid, so it restores as-is (unverified, like every
        // other unsigned entry) and the fixed point demands the
        // restored state equal the fed snapshot exactly.
        approvals.push({
          signerId: pick(["dao-4", "dao-5"]),
          at: pick([T0_ISO, "2026-11-14T00:00:01.000Z"]),
          ...(rand() < 0.5 ? { evidence: "late-vote-9" } : {}),
        });
      }
      break;
    }
    case 6: {
      // retype the approvals container itself
      snap.approvals = pick([null, 42, "x", {}, true]);
      break;
    }
    case 7: {
      // corrupt the snapshot's `v` and `threshold` together, or
      // swap the whole snapshot for a same-shaped stranger
      if (rand() < 0.5) {
        snap.v = 2;
        snap.threshold = 1;
      } else {
        return {
          v: 1,
          threshold: 3,
          signers: ["dao-1", "dao-2"],
          approvals: [],
        } as QuorumSnapshot;
      }
    }
    case 8: {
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
  return snap as unknown as QuorumSnapshot;
}

function buildCorpora(): {
  a: QuorumSnapshot[];
  b: QuorumSnapshot[];
} {
  const { quorum: q1 } = seededQuorum();
  const goldenA = q1.snapshot();
  const { quorum: q3 } = emptyQuorum();
  const goldenB = q3.snapshot();
  const build = (
    golden: QuorumSnapshot,
    n: number,
    rand: Rand,
  ): QuorumSnapshot[] =>
    Array.from({ length: n }, () => {
      const mutated = mutateSnapshot(golden, rand);
      // The persisted form: JSON round-trip before restore.
      return JSON.parse(JSON.stringify(mutated)) as QuorumSnapshot;
    });
  return {
    a: build(goldenA, CORPUS_A_CASES, mulberry32(SEED)),
    b: build(goldenB, CORPUS_B_CASES, mulberry32(SEED)),
  };
}

const GOLDEN_A = (() => {
  const { quorum } = seededQuorum();
  return quorum.snapshot();
})();
const GOLDEN_B = (() => {
  const { quorum } = emptyQuorum();
  return quorum.snapshot();
})();

/** The unsigned restore only ever throws the snapshot-shape prefix. */
const UNSIGNED_REJECTION_PREFIXES: readonly string[] = [
  "invalid quorum snapshot:",
];

function assertPlainInvalid(err: unknown): void {
  assert.ok(err instanceof Error, `expected an Error, got ${String(err)}`);
  assert.equal(
    (err as Error).constructor,
    Error,
    `expected a plain Error, got ${(err as Error).constructor?.name}: ${(err as Error).message}`,
  );
  assert.ok(
    UNSIGNED_REJECTION_PREFIXES.some((p) =>
      (err as Error).message.startsWith(p),
    ),
    `error message ${JSON.stringify((err as Error).message)} must start with one of ${UNSIGNED_REJECTION_PREFIXES.join(" | ")}`,
  );
}

/**
 * The unsigned restore's view of a fed snapshot: every `verified`
 * flag stripped (backlog #1419) — the shape the restored quorum
 * must match item for item.
 */
function stripVerified(snapshot: QuorumSnapshot): QuorumSnapshot {
  return {
    ...snapshot,
    approvals: snapshot.approvals.map(
      ({ verified: _dropped, ...rest }) => rest as ApprovalLogEntry,
    ),
  };
}

/**
 * Expected counting state for a snapshot under a config with no
 * expiry window: each signer's latest entry counts, in log order of
 * that latest entry. Verified is always empty on the unsigned path
 * — the flags never survive the restore.
 */
function expectedCounts(approvals: readonly ApprovalLogEntry[]): {
  counted: string[];
} {
  const latestIndex = new Map<string, number>();
  approvals.forEach((entry, i) => {
    latestIndex.set(entry.signerId, i);
  });
  const counted = [...latestIndex.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([signerId]) => signerId);
  return { counted };
}

/** Accepted snapshots must be sanitized fixed points (flags dropped). */
function assertUnsignedFixedPoint(
  config: QuorumConfig,
  fedSnapshot: QuorumSnapshot,
  restored: Quorum,
): void {
  const expected = stripVerified(fedSnapshot);
  // The approval log is item-for-item the fed snapshot's approvals
  // with `verified` stripped: no forged flag survives, and no
  // invented approval is added or dropped.
  assert.deepEqual(restored.approvalLog(), expected.approvals);
  // No restored approval is ever verified on this path.
  assert.deepEqual(restored.verifiedApprovals(), []);
  assert.equal(restored.verifiedApprovalCount(), 0);
  // The restored snapshot equals the stripped fed snapshot up to
  // the documented signer-order canonicalization (config order),
  // and the restored signers are exactly the config order.
  const restoredSnapshot = restored.snapshot();
  assert.deepEqual(restoredSnapshot.signers, config.signers);
  assert.deepEqual(
    { ...restoredSnapshot, signers: [...restoredSnapshot.signers].sort() },
    { ...expected, signers: [...expected.signers].sort() },
  );
  // Counting agrees with the stripped snapshot: each signer's
  // latest entry counts; the count is unchanged by dropping flags.
  const { counted } = expectedCounts(expected.approvals);
  assert.deepEqual(restored.approvals(), counted);
  assert.equal(restored.approvalCount(), counted.length);
  assert.equal(restored.hasQuorum(), counted.length >= expected.threshold);
  // Second-order fixed point: restoring the restored snapshot
  // again yields the same snapshot (idempotent — the flags are
  // already gone, so nothing more can be stripped).
  assert.deepEqual(
    restoreQuorum(config, restored.snapshot()).snapshot(),
    restoredSnapshot,
  );
}

function runUnsignedCorpus(
  label: string,
  corpus: readonly QuorumSnapshot[],
  config: QuorumConfig,
): void {
  let accepted = 0;
  let rejected = 0;
  const dts: number[] = [];
  for (const snapshot of corpus) {
    const t0 = performance.now();
    try {
      const restored = restoreQuorum(config, snapshot);
      accepted++;
      assertUnsignedFixedPoint(config, snapshot, restored);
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
    `fuzz ${label}: ${corpus.length} cases, ${accepted} accepted, ${rejected} rejected, median ${median.toFixed(2)}ms, worst ${worst.toFixed(1)}ms`,
  );
}

test("fuzz: golden controls restore cleanly through the unsigned path, flags dropped", () => {
  const { quorum: q1, config: c1 } = seededQuorum();
  const restoredA = restoreQuorum(c1, GOLDEN_A);
  assertUnsignedFixedPoint(c1, GOLDEN_A, restoredA);
  // Same approvals and same count as the golden quorum — only the
  // verified flag is gone.
  assert.deepEqual(restoredA.snapshot(), stripVerified(q1.snapshot()));
  assert.equal(restoredA.approvalCount(), 3);
  assert.equal(restoredA.hasQuorum(), true);
  assert.equal(restoredA.verifiedApprovalCount(), 0);
  assert.deepEqual(restoredA.verifiedApprovals(), []);
  const { quorum: q3, config: c3 } = emptyQuorum();
  const restoredB = restoreQuorum(c3, GOLDEN_B);
  assertUnsignedFixedPoint(c3, GOLDEN_B, restoredB);
  assert.deepEqual(restoredB.snapshot(), q3.snapshot());
  assert.equal(restoredB.hasQuorum(), false);
  assert.equal(restoredB.approvalCount(), 0);
});

test("fuzz: corpora are deterministic for the fixed seed and sized as documented", () => {
  const a = buildCorpora();
  const b = buildCorpora();
  const total = a.a.length + a.b.length;
  assert.equal(total, CORPUS_A_CASES + CORPUS_B_CASES);
  assert.ok(total >= 800, `only ${total} cases`);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("fuzz: corpus A (seeded 3-of-5 snapshot) never throws a non-Error and never accepts a forgery", () => {
  const { a } = buildCorpora();
  const { config } = seededQuorum();
  runUnsignedCorpus("restoreQuorum/seeded-snapshot", a, config);
});

test("fuzz: corpus B (empty-quorum snapshot) never throws a non-Error and never accepts a forgery", () => {
  const { b } = buildCorpora();
  const { config } = emptyQuorum();
  runUnsignedCorpus("restoreQuorum/empty-snapshot", b, config);
});

test("fuzz: non-object snapshots, truncated JSON, and signed envelopes fail closed with a plain Error", () => {
  const { config } = seededQuorum();
  for (const bad of [null, undefined, 42, "x", true, [], Number.NaN, {}]) {
    assert.throws(
      () => restoreQuorum(config, bad),
      (err: unknown) => {
        assertPlainInvalid(err);
        return true;
      },
    );
  }
  // A signed envelope is not a snapshot: its `snapshot` / `mac`
  // fields are unknown here, so it fails at the shape bar first.
  assert.throws(
    () =>
      restoreQuorum(config, {
        v: 1,
        snapshot: GOLDEN_A,
        mac: "0".repeat(64),
      }),
    (err: unknown) => {
      assertPlainInvalid(err);
      return true;
    },
  );
  // A truncated JSON document fed straight to the restore (the
  // persisted form cut short) is not an object and fails with the
  // snapshot prefix — it never reaches any parser as a string.
  const goldenJson = JSON.stringify(GOLDEN_A);
  for (const cut of [0, 1, 10, Math.floor(goldenJson.length / 2), goldenJson.length - 1]) {
    const truncated = goldenJson.slice(0, cut);
    assert.throws(
      () => restoreQuorum(config, truncated),
      (err: unknown) => {
        assertPlainInvalid(err);
        return true;
      },
    );
    // And the same truncation at the JSON.parse boundary is a
    // SyntaxError from the parser, not from the library.
    assert.throws(() => JSON.parse(truncated), SyntaxError);
  }
});

test("fuzz: unsigned restore drops verified flags and lets them be re-earned in place", () => {
  const { config, keys } = seededQuorum();
  const restored = restoreQuorum(config, GOLDEN_A);
  assert.equal(restored.verifiedApprovalCount(), 0);
  // dao-1's entry is still counted, at its original timestamp, and
  // re-signing it upgrades the entry in place (backlog #1419).
  restored.approveSigned(
    "dao-1",
    signApproval(keys.get("dao-1")!, "dao-1"),
  );
  assert.deepEqual(restored.verifiedApprovals(), ["dao-1"]);
  assert.equal(restored.verifiedApprovalCount(), 1);
  assert.equal(restored.approvalLog()[0]?.at, T0_ISO);
  assert.equal(restored.approvalLog()[0]?.verified, true);
  assert.equal(restored.approvalCount(), 3);
  // The re-earned flag now survives a fresh snapshot round-trip
  // through the unsigned restore only as a dropped flag again —
  // the unsigned path never trusts a flag it did not verify.
  const reRestored = restoreQuorum(config, restored.snapshot());
  assert.equal(reRestored.verifiedApprovalCount(), 0);
  assert.equal(reRestored.approvalCount(), 3);
});

test("fuzz: benign snapshot variants still restore", () => {
  const { quorum, config } = seededQuorum();
  // JSON round-trip (the persisted form) and shuffled key order.
  const roundTripped = JSON.parse(
    JSON.stringify(GOLDEN_A),
  ) as QuorumSnapshot;
  const restored = restoreQuorum(config, roundTripped);
  assert.deepEqual(restored.snapshot(), stripVerified(quorum.snapshot()));
  const shuffled = {
    approvals: GOLDEN_A.approvals,
    signers: GOLDEN_A.signers,
    threshold: GOLDEN_A.threshold,
    v: 1,
  } as QuorumSnapshot;
  assert.deepEqual(
    restoreQuorum(config, shuffled).snapshot(),
    stripVerified(quorum.snapshot()),
  );
  // A signer reorder (a set, not an order) restores with config
  // order and the same approvals.
  const reordered = clone(GOLDEN_A);
  reordered.signers = [...SIGNERS].reverse();
  const restoredReordered = restoreQuorum(config, reordered);
  assert.deepEqual(restoredReordered.snapshot().signers, SIGNERS);
  assert.deepEqual(
    restoredReordered.approvalLog(),
    stripVerified(GOLDEN_A).approvals,
  );
  // A legitimate re-approval at a later timestamp appends a fresh
  // entry and still counts the signer once.
  const reApproved = clone(GOLDEN_A);
  reApproved.approvals.push({
    signerId: "dao-3",
    at: "2026-11-14T00:00:01.000Z",
  });
  const restoredReApproved = restoreQuorum(config, reApproved);
  assert.equal(restoredReApproved.approvalCount(), 3);
  assert.deepEqual(restoredReApproved.approvals(), ["dao-1", "dao-2", "dao-3"]);
  assert.equal(restoredReApproved.approvalLog().length, 4);
});
