/**
 * `EscrowExportSignedSnapshotOptions` /
 * `EscrowRestoreSignedSnapshotOptions` shape pins (backlog
 * #1785): the options of `Escrow.exportSignedSnapshot(secret,
 * opts?)` and `Escrow.restoreSignedSnapshot(envelope, secret,
 * opts?)` (alias `fromSignedSnapshot`), mirroring the dataquest
 * twin pinned in backlog #1774.
 *
 * The two option types look symmetric but validate very
 * differently, and the pins below keep the asymmetry honest:
 *  - export options are a closed three-key set (`expiresAt` /
 *    `maxAgeMs` / `now`): unknown keys fail closed by name
 *    (backlog #1284) before any field is read — even an unknown
 *    key carrying `undefined` — the two expiry spellings are
 *    mutually exclusive, `now` without `maxAgeMs` is a
 *    configuration error, `now` must be a finite millisecond
 *    number, `expiresAt` must already be canonical ISO-8601 UTC,
 *    and `maxAgeMs` must be a positive finite number (a
 *    fractional value resolves through `Date` truncation, and
 *    an already-past expiry exports fine — only restore judges
 *    expiry)
 *  - the fixed export validation order: envelope secret, then
 *    the options-object shape, then the unknown-key scan, then
 *    the mutual-exclusion check, then `now`-without-`maxAgeMs`,
 *    then the `now` finiteness check, then the `expiresAt` /
 *    `maxAgeMs` value checks — so a typo is always reported as
 *    itself and a bad clock beats a bad `maxAgeMs`
 *  - restore options extend `EscrowOptions` and add a
 *    millisecond `now` clock: the clock is read only when the
 *    envelope carries `expiresAt`, expiry is inclusive
 *    (`now > Date.parse(expiresAt)` throws, restoring at
 *    exactly `expiresAt` succeeds), `null` / `undefined` /
 *    omitted fall back to `Date.now()`, and a non-finite or
 *    non-number `now` on an expiring envelope is a named
 *    configuration error while the same value on a
 *    non-expiring envelope is never read
 *  - the fixed restore validation order: envelope secret,
 *    envelope shape (unknown field, version, `expiresAt`
 *    canonical form, `mac` shape, snapshot object), MAC, then
 *    the `now` finiteness check and expiry, then snapshot
 *    parsing, then the `auditKey` assertion inside the chain
 *    check, then the constructor's option handling — so a
 *    tampered envelope fails as a MAC mismatch before any
 *    clock complaint, an expired envelope throws before a
 *    malformed snapshot or a bad option is looked at, a
 *    structurally malformed snapshot beats a bad `auditKey`,
 *    and a bad `auditKey` beats an unknown option key
 *  - `now` is stripped before `fromJSON`, so it is never an
 *    unknown constructor option; every other inherited field
 *    is live on this path (unlike the dataquest twin, where
 *    most inherited fields are inert): an explicit
 *    non-`undefined` value overrides the snapshot's
 *    `maxDeposit` / `maxVisitsByState` / gates / `rolePolicy` /
 *    `deadline`, an explicit `undefined` does not, and
 *    `idempotencyKeys` / `idempotencyKeyFingerprints` union
 *    with the snapshot's instead of replacing them
 *  - unknown restore keys fail closed through the
 *    constructor's whitelist (`invalid escrow options:
 *    unknown option "…"`), with one measured asymmetry: an
 *    unknown key carrying `undefined` is filtered out by
 *    `fromJSON`'s merge before the constructor sees it, so it
 *    restores silently — the export scan has no such filter
 *  - `auditKey` is handed through to `fromJSON`: a keyed chain
 *    restores only under its own key (string and same-bytes
 *    `Buffer` interchangeable, the `Buffer` copied at
 *    construction so later caller mutation cannot change what
 *    the restored escrow signs with), the key is re-attached
 *    so the next dispatch extends the keyed chain, and the
 *    envelope secret stays independent of it in both
 *    directions
 *  - a failed export or restore consumes nothing: the escrow,
 *    the envelope, and the caller's options object are all
 *    untouched, and the same envelope restores once the
 *    options are fixed
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Escrow, isOverdue, verifyHistoryChain } from "../src/index.js";
import type {
  EscrowExportSignedSnapshotOptions,
  EscrowOptions,
  EscrowRestoreSignedSnapshotOptions,
  EscrowSignedSnapshotEnvelope,
} from "../src/index.js";

const SECRET = "1785-envelope-secret-for-tests";
const AUDIT_KEY = "1785-audit-key-for-tests";
const WRONG_SECRET = "1785-envelope-secret-wrong";

/** Fixed export clock and the expiry it resolves to (ms). */
const T0 = 1_700_000_000_000;
const EXPIRES_MS = T0 + 60_000;
const EXPIRES_AT = new Date(EXPIRES_MS).toISOString();
const FAR_FUTURE = "2999-01-01T00:00:00.000Z";
const EXPIRED_RE = new RegExp(
  `Escrow: signed snapshot envelope expired at ${EXPIRES_AT.replaceAll(".", "\\.")}$`,
);
const RESTORE_NOW_RE =
  /Escrow: invalid signed snapshot envelope: restore option now must be a finite number of milliseconds since the epoch$/;
const CHAIN_BROKEN_RE =
  /invalid snapshot: history\[0\]: history hash chain is broken \(an entry was tampered with, deleted, or reordered\) at entry seq 1/;

/** A FUNDED escrow with one fingerprinted FUND entry (seq 1). */
function seeded(
  opts: EscrowOptions = {},
  id = "escrow-signed-opts-1",
): Escrow {
  const escrow = new Escrow(id, opts);
  escrow.dispatch("FUND", "sponsor deposit", 100, {
    at: "2026-11-09T00:00:00.000Z",
    idempotencyKey: "dep-1",
    ...(opts.requireActor === true ? { actor: "sponsor" } : {}),
  });
  return escrow;
}

/** Drive a fresh escrow to VERIFIED. */
function verified(
  opts: EscrowOptions = {},
  id = "escrow-signed-opts-verified",
): Escrow {
  const escrow = seeded(opts, id);
  escrow.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    at: "2026-11-09T01:00:00.000Z",
  });
  escrow.dispatch("VERIFY_PASS", "oracle ok", undefined, {
    at: "2026-11-09T02:00:00.000Z",
    evidence: "chainlink-req-0xabc",
  });
  return escrow;
}

/** Drive a fresh escrow to DISPUTED (the arbitration fork). */
function disputed(
  opts: EscrowOptions = {},
  id = "escrow-signed-opts-disputed",
): Escrow {
  const escrow = seeded(opts, id);
  escrow.dispatch("DISPUTE", "dispute opened", undefined, {
    at: "2026-11-09T01:00:00.000Z",
  });
  return escrow;
}

function plainEnvelope(
  opts: EscrowOptions = {},
  id?: string,
): EscrowSignedSnapshotEnvelope {
  return seeded(opts, id).exportSignedSnapshot(SECRET);
}

function expiringEnvelope(
  opts: EscrowOptions = {},
  id?: string,
): EscrowSignedSnapshotEnvelope {
  return seeded(opts, id).exportSignedSnapshot(SECRET, {
    expiresAt: EXPIRES_AT,
  });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Independent canonical-JSON re-implementation for the MAC-valid
 * but malformed envelope below (keys sorted recursively, array
 * order preserved) — the MAC is recomputed in the test, not
 * trusted from the implementation under test.
 */
function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  )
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
  throw new Error(`test canonicalizer: non-JSON value ${typeof value}`);
}

// ---- export: the closed three-key set ----

test("export key set: the three legal keys work, envelope key sets are exact", () => {
  const escrow = seeded();
  const byExpiresAt: EscrowExportSignedSnapshotOptions = {
    expiresAt: EXPIRES_AT,
  };
  const envA = escrow.exportSignedSnapshot(SECRET, byExpiresAt);
  assert.equal(envA.expiresAt, EXPIRES_AT);
  assert.deepEqual(Object.keys(envA).sort(), [
    "expiresAt",
    "mac",
    "snapshot",
    "v",
  ]);
  const byMaxAge: EscrowExportSignedSnapshotOptions = {
    maxAgeMs: 60_000,
    now: T0,
  };
  const envB = escrow.exportSignedSnapshot(SECRET, byMaxAge);
  assert.equal(envB.expiresAt, EXPIRES_AT);
  // Both spellings resolve to the same expiry, and the expiry is
  // inside the MAC, so the two envelopes are identical.
  assert.equal(envB.mac, envA.mac);
  const plain = escrow.exportSignedSnapshot(SECRET);
  assert.deepEqual(Object.keys(plain).sort(), ["mac", "snapshot", "v"]);
  assert.equal("expiresAt" in plain, false);
});

test("export key set: unknown keys fail closed by name, first unknown wins", () => {
  const escrow = seeded();
  for (const bad of ["expiry", "expireAt", "maxAge", "ExpiresAt", "NOW"]) {
    assert.throws(
      () =>
        escrow.exportSignedSnapshot(SECRET, {
          [bad]: 1,
        } as unknown as EscrowExportSignedSnapshotOptions),
      new RegExp(
        `Escrow: exportSignedSnapshot: unknown option "${bad}"$`,
      ),
      bad,
    );
  }
  // The scan reports the first unknown key in key order.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot(SECRET, {
        zzz: 1,
        aaa: 2,
      } as unknown as EscrowExportSignedSnapshotOptions),
    /unknown option "zzz"$/,
  );
  // An unknown key carrying `undefined` still throws: the scan
  // reads key names, not values.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot(SECRET, {
        expiry: undefined,
      } as unknown as EscrowExportSignedSnapshotOptions),
    /unknown option "expiry"$/,
  );
});

test("export order: secret, object shape, unknown scan, mutex, now rules, values", () => {
  const escrow = seeded();
  // The envelope secret is validated before the options.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot("", {
        bogus: 1,
      } as unknown as EscrowExportSignedSnapshotOptions),
    /Escrow: signed snapshot secret must not be empty$/,
  );
  // The unknown-key scan beats the mutual-exclusion check.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot(SECRET, {
        bogus: 1,
        expiresAt: EXPIRES_AT,
        maxAgeMs: 5,
      } as unknown as EscrowExportSignedSnapshotOptions),
    /unknown option "bogus"$/,
  );
  // Mutual exclusion beats the `now` finiteness check.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot(SECRET, {
        expiresAt: EXPIRES_AT,
        maxAgeMs: 5,
        now: Number.NaN,
      }),
    /Escrow: exportSignedSnapshot options must not combine expiresAt and maxAgeMs$/,
  );
  // `now` without `maxAgeMs` beats the `expiresAt` value check.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot(SECRET, {
        expiresAt: "tomorrow",
        now: T0,
      }),
    /Escrow: exportSignedSnapshot option now is only used with maxAgeMs$/,
  );
  // The `now` finiteness check beats the `maxAgeMs` value check.
  assert.throws(
    () =>
      escrow.exportSignedSnapshot(SECRET, {
        maxAgeMs: -5,
        now: Number.NaN,
      }),
    /Escrow: exportSignedSnapshot option now must be a finite number of milliseconds since the epoch$/,
  );
});

test("export opts shape: omitted, empty, and all-undefined mean no expiry", () => {
  const escrow = seeded();
  assert.equal(
    "expiresAt" in escrow.exportSignedSnapshot(SECRET, undefined),
    false,
  );
  assert.equal("expiresAt" in escrow.exportSignedSnapshot(SECRET, {}), false);
  const allUndefined = escrow.exportSignedSnapshot(SECRET, {
    expiresAt: undefined,
    maxAgeMs: undefined,
    now: undefined,
  } as unknown as EscrowExportSignedSnapshotOptions);
  assert.equal("expiresAt" in allUndefined, false);
  // An explicit `undefined` spelling counts as absent, so the
  // other spelling is usable beside it.
  const resolved = escrow.exportSignedSnapshot(SECRET, {
    expiresAt: undefined,
    maxAgeMs: 60_000,
    now: T0,
  } as unknown as EscrowExportSignedSnapshotOptions);
  assert.equal(resolved.expiresAt, EXPIRES_AT);
  // Non-object options are a named configuration error.
  for (const opts of [null, [], "x", 42, true] as unknown[]) {
    assert.throws(
      () =>
        escrow.exportSignedSnapshot(
          SECRET,
          opts as EscrowExportSignedSnapshotOptions,
        ),
      /Escrow: exportSignedSnapshot options must be an object$/,
    );
  }
});

test("export opts shape: frozen options work, nothing is mutated, MAC is deterministic", () => {
  const escrow = seeded();
  const before = JSON.stringify(escrow.toJSON());
  const opts = Object.freeze({ maxAgeMs: 60_000, now: T0 });
  const a = escrow.exportSignedSnapshot(SECRET, opts);
  const b = escrow.exportSignedSnapshot(SECRET, opts);
  assert.equal(a.mac, b.mac);
  assert.deepEqual({ ...opts }, { maxAgeMs: 60_000, now: T0 });
  assert.equal(JSON.stringify(escrow.toJSON()), before);
  // A failed export leaves the escrow exportable.
  assert.throws(
    () => escrow.exportSignedSnapshot(SECRET, { maxAgeMs: 0 }),
    /maxAgeMs must be a positive finite number$/,
  );
  assert.equal(
    escrow.exportSignedSnapshot(SECRET, { maxAgeMs: 60_000, now: T0 }).mac,
    a.mac,
  );
});

// ---- export: expiresAt / maxAgeMs / now values ----

test("export expiresAt: canonical form required, past expiries export fine", () => {
  const escrow = seeded();
  const badValues: unknown[] = [
    "tomorrow",
    "2026-11-12T00:00:00Z",
    "2026-11-12T00:00:00.000+00:00",
    "2026-13-01T00:00:00.000Z",
    "",
    123,
    null,
    true,
    new Date(T0),
    {},
  ];
  for (const expiresAt of badValues) {
    assert.throws(
      () =>
        escrow.exportSignedSnapshot(SECRET, {
          expiresAt: expiresAt as string,
        }),
      /Escrow: exportSignedSnapshot option expiresAt must be a canonical ISO-8601 UTC timestamp string$/,
    );
  }
  // Export never judges whether the expiry is in the future;
  // only restore does.
  const past = escrow.exportSignedSnapshot(SECRET, {
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(past.expiresAt, "2020-01-01T00:00:00.000Z");
  assert.throws(
    () => Escrow.restoreSignedSnapshot(past, SECRET),
    /signed snapshot envelope expired at 2020-01-01T00:00:00\.000Z$/,
  );
});

test("export maxAgeMs: positive finite required, fractional values truncate through Date", () => {
  const escrow = seeded();
  for (const maxAgeMs of [
    0,
    -0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "60000",
    null,
    true,
    10n,
    {},
  ] as unknown[]) {
    assert.throws(
      () =>
        escrow.exportSignedSnapshot(SECRET, {
          maxAgeMs: maxAgeMs as number,
          now: T0,
        }),
      /Escrow: exportSignedSnapshot option maxAgeMs must be a positive finite number$/,
    );
  }
  // `new Date(now + maxAgeMs)` truncates fractional milliseconds,
  // so a sub-millisecond budget lands exactly on `now`.
  const subMs = escrow.exportSignedSnapshot(SECRET, {
    maxAgeMs: 0.5,
    now: T0,
  });
  assert.equal(subMs.expiresAt, new Date(T0).toISOString());
  assert.equal(
    Escrow.restoreSignedSnapshot(subMs, SECRET, { now: T0 }).state,
    "FUNDED",
  );
  assert.throws(
    () => Escrow.restoreSignedSnapshot(subMs, SECRET, { now: T0 + 1 }),
    /signed snapshot envelope expired at/,
  );
  const fractional = escrow.exportSignedSnapshot(SECRET, {
    maxAgeMs: 60_000.9,
    now: T0,
  });
  assert.equal(fractional.expiresAt, EXPIRES_AT);
  // A huge budget resolves to an expanded-year timestamp that
  // still restores (the canonical form round-trips).
  const huge = escrow.exportSignedSnapshot(SECRET, {
    maxAgeMs: 1e15,
    now: T0,
  });
  assert.equal(huge.expiresAt, "+033712-08-11T00:00:00.000Z");
  assert.equal(
    Escrow.restoreSignedSnapshot(huge, SECRET, { now: T0 }).state,
    "FUNDED",
  );
});

test("export now: finite millisecond number, only with maxAgeMs", () => {
  const escrow = seeded();
  for (const now of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    String(T0),
    true,
    10n,
    new Date(T0),
    () => T0,
    {},
    [],
  ] as unknown[]) {
    assert.throws(
      () =>
        escrow.exportSignedSnapshot(SECRET, {
          maxAgeMs: 60_000,
          now: now as number,
        }),
      /Escrow: exportSignedSnapshot option now must be a finite number of milliseconds since the epoch$/,
    );
  }
  // Zero and negative readings are ordinary instants.
  assert.equal(
    escrow.exportSignedSnapshot(SECRET, { maxAgeMs: 60_000, now: 0 })
      .expiresAt,
    new Date(60_000).toISOString(),
  );
  assert.equal(
    escrow.exportSignedSnapshot(SECRET, { maxAgeMs: 60_000, now: -1e12 })
      .expiresAt,
    new Date(-1e12 + 60_000).toISOString(),
  );
  // Without `now`, the real clock is read: the resolved expiry
  // brackets the export call.
  const before = Date.now();
  const envelope = escrow.exportSignedSnapshot(SECRET, { maxAgeMs: 60_000 });
  const after = Date.now();
  const resolved = Date.parse(envelope.expiresAt!);
  assert.ok(resolved >= before + 60_000 && resolved <= after + 60_000);
});

// ---- restore: the now clock ----

test("restore now: exactly expiresAt succeeds, any amount past throws (both spellings)", () => {
  const envelope = expiringEnvelope();
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, { now: EXPIRES_MS - 1 })
      .state,
    "FUNDED",
  );
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, { now: EXPIRES_MS })
      .state,
    "FUNDED",
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS + 1,
      }),
    EXPIRED_RE,
  );
  // Fractional readings compare as-is.
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, {
      now: EXPIRES_MS - 0.5,
    }).state,
    "FUNDED",
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS + 0.5,
      }),
    EXPIRED_RE,
  );
  // The alias shares the same clock and boundary.
  assert.equal(
    Escrow.fromSignedSnapshot(envelope, SECRET, { now: EXPIRES_MS }).state,
    "FUNDED",
  );
  assert.throws(
    () =>
      Escrow.fromSignedSnapshot(envelope, SECRET, { now: EXPIRES_MS + 1 }),
    EXPIRED_RE,
  );
});

test("restore now: omitted, null, and undefined fall back to the real clock", () => {
  const envelope = expiringEnvelope();
  // EXPIRES_AT is in 2023, so the real clock reads it as expired
  // however the fallback is spelled.
  assert.throws(
    () => Escrow.restoreSignedSnapshot(envelope, SECRET),
    EXPIRED_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: undefined,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    EXPIRED_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: null as unknown as number,
      }),
    EXPIRED_RE,
  );
  const farFuture = seeded().exportSignedSnapshot(SECRET, {
    expiresAt: FAR_FUTURE,
  });
  assert.equal(
    Escrow.restoreSignedSnapshot(farFuture, SECRET, {
      now: null as unknown as number,
    }).state,
    "FUNDED",
  );
  // Zero and negative finite readings are ordinary instants
  // before the boundary, not errors.
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, { now: 0 }).state,
    "FUNDED",
  );
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, { now: -1e15 }).state,
    "FUNDED",
  );
});

test("restore now: non-finite or non-number readings on an expiring envelope are named errors", () => {
  const envelope = expiringEnvelope();
  for (const now of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    String(EXPIRES_MS),
    true,
    10n,
    new Date(EXPIRES_MS),
    // A clock *function* is the dedupe/outbox restore shape; on
    // this path it is just a non-number.
    () => EXPIRES_MS,
    {},
    [],
  ] as unknown[]) {
    assert.throws(
      () =>
        Escrow.restoreSignedSnapshot(envelope, SECRET, {
          now: now as number,
        }),
      RESTORE_NOW_RE,
    );
  }
});

test("restore now: on a non-expiring envelope the clock is never read", () => {
  const envelope = plainEnvelope();
  for (const now of [
    Number.NaN,
    "not-a-clock",
    () => 1,
    null,
    5n,
  ] as unknown[]) {
    assert.equal(
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: now as number,
      }).state,
      "FUNDED",
    );
  }
  // The rest of the options still apply alongside the unread
  // clock.
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    now: Number.NaN,
    requireActor: true,
  });
  assert.equal(restored.toJSON().requireActor, true);
});

// ---- restore: validation order ----

test("restore order: secret, envelope shape, MAC, clock, expiry, snapshot, options", () => {
  const envelope = expiringEnvelope();
  // The envelope secret is validated before anything about the
  // clock.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, "", { now: Number.NaN }),
    /Escrow: signed snapshot secret must not be empty$/,
  );
  // Envelope shape is judged field by field: unknown field,
  // then version, then expiresAt form, then mac form, then the
  // snapshot object.
  const unknownAndBadVersion = clone(envelope) as unknown as Record<
    string,
    unknown
  >;
  unknownAndBadVersion.extra = 1;
  unknownAndBadVersion.v = 2;
  assert.throws(
    () => Escrow.restoreSignedSnapshot(unknownAndBadVersion, SECRET),
    /invalid signed snapshot envelope: unknown field "extra"$/,
  );
  const badVersion = clone(envelope) as unknown as Record<string, unknown>;
  badVersion.v = 2;
  badVersion.expiresAt = "bad";
  assert.throws(
    () => Escrow.restoreSignedSnapshot(badVersion, SECRET),
    /invalid signed snapshot envelope: unsupported envelope version 2 \(expected 1\)$/,
  );
  const badExpires = clone(envelope);
  badExpires.expiresAt = "bad";
  badExpires.mac = "zz";
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(badExpires, SECRET, { now: Number.NaN }),
    /invalid signed snapshot envelope: expiresAt must be a canonical ISO-8601 UTC timestamp string$/,
  );
  const badMac = clone(envelope) as unknown as Record<string, unknown>;
  badMac.mac = "zz";
  badMac.snapshot = "nope";
  assert.throws(
    () => Escrow.restoreSignedSnapshot(badMac, SECRET),
    /invalid signed snapshot envelope: mac must be a 64-character lowercase hex HMAC-SHA256 digest$/,
  );
  // A tampered snapshot fails as a MAC mismatch — never as an
  // expiry and never as a clock complaint.
  const tampered = clone(envelope);
  tampered.snapshot.state = "RELEASED";
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(tampered, SECRET, {
        now: EXPIRES_MS + 1,
      }),
    /signed snapshot MAC mismatch/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(tampered, SECRET, { now: Number.NaN }),
    /signed snapshot MAC mismatch/,
  );
  // Past the MAC, the clock is judged before any option value.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS + 1,
        requireActor: "yes" as unknown as boolean,
      }),
    EXPIRED_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: Number.NaN,
        requireActor: "yes" as unknown as boolean,
      }),
    RESTORE_NOW_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS + 1,
        bogus: 1,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    EXPIRED_RE,
  );
});

test("restore order: expiry before snapshot parsing, snapshot structure before auditKey, auditKey before unknown keys", () => {
  const badSnapshot = {
    v: 1,
    id: "escrow-signed-opts-bad",
    state: "NOPE",
    history: [],
  };
  const mac = createHmac("sha256", SECRET)
    .update(
      canonicalJson({ expiresAt: EXPIRES_AT, snapshot: badSnapshot }),
      "utf8",
    )
    .digest("hex");
  const envelope = { v: 1, snapshot: badSnapshot, expiresAt: EXPIRES_AT, mac };
  // Expired: the expiry error wins; the malformed snapshot and
  // the unknown option are never reached.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS + 1,
        bogus: 1,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    EXPIRED_RE,
  );
  // At the boundary, snapshot structure is judged before the
  // auditKey assertion and before the unknown-key scan.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, { now: EXPIRES_MS }),
    /invalid snapshot: unknown state NOPE$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS,
        auditKey: 42 as unknown as string,
      }),
    /invalid snapshot: unknown state NOPE$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS,
        bogus: 1,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    /invalid snapshot: unknown state NOPE$/,
  );
  // On a structurally sound snapshot, the auditKey assertion
  // (inside the chain check) beats the constructor's
  // unknown-key scan, and the unknown-key scan beats the
  // constructor's field-value checks.
  const good = plainEnvelope();
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(good, SECRET, {
        bogus: 1,
        auditKey: 42,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    /invalid audit key: auditKey must be a non-empty string or Buffer, got number$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(good, SECRET, {
        bogus: 1,
        requireActor: "yes",
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    /invalid escrow options: unknown option "bogus"$/,
  );
});

// ---- restore: options object shape and unknown keys ----

test("restore opts shape: omitted, empty, and null restore plainly; frozen works", () => {
  const envelope = plainEnvelope();
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, undefined).state,
    "FUNDED",
  );
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, {}).state,
    "FUNDED",
  );
  assert.equal(
    Escrow.restoreSignedSnapshot(
      envelope,
      SECRET,
      null as unknown as EscrowRestoreSignedSnapshotOptions,
    ).state,
    "FUNDED",
  );
  assert.equal(
    Escrow.restoreSignedSnapshot(
      envelope,
      SECRET,
      Object.freeze({ now: T0 }),
    ).state,
    "FUNDED",
  );
});

test("restore opts shape: non-object values follow the rest-spread, as measured", () => {
  // `restoreSignedSnapshot` strips `now` with a rest spread, so
  // a runtime non-object spreads to an options object: numbers,
  // booleans, and arrays spread to `{}` and restore plainly,
  // while a string spreads its indices and the constructor
  // rejects the resulting `"0"` key. On an expired envelope the
  // expiry (judged against the real clock) still wins.
  const envelope = plainEnvelope();
  for (const opts of [42, true, []] as unknown[]) {
    assert.equal(
      Escrow.restoreSignedSnapshot(
        envelope,
        SECRET,
        opts as EscrowRestoreSignedSnapshotOptions,
      ).state,
      "FUNDED",
    );
  }
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(
        envelope,
        SECRET,
        "x" as unknown as EscrowRestoreSignedSnapshotOptions,
      ),
    /invalid escrow options: unknown option "0"$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(
        expiringEnvelope(),
        SECRET,
        "x" as unknown as EscrowRestoreSignedSnapshotOptions,
      ),
    EXPIRED_RE,
  );
});

test("restore opts shape: neither the caller's options nor the envelope is mutated", () => {
  const envelope = expiringEnvelope();
  const envelopeBefore = JSON.stringify(envelope);
  const opts: EscrowRestoreSignedSnapshotOptions = {
    now: EXPIRES_MS,
    requireActor: true,
  };
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, opts);
  assert.equal(restored.state, "FUNDED");
  // `now` is stripped into a fresh object, never deleted from
  // the caller's.
  assert.deepEqual(Object.keys(opts).sort(), ["now", "requireActor"]);
  assert.equal(opts.now, EXPIRES_MS);
  assert.equal(opts.requireActor, true);
  assert.equal(JSON.stringify(envelope), envelopeBefore);
  // The restored escrow is a fresh instance; the source is
  // untouched by its dispatches.
  const source = seeded({}, "escrow-signed-opts-fresh");
  const fresh = Escrow.restoreSignedSnapshot(
    source.exportSignedSnapshot(SECRET),
    SECRET,
  );
  fresh.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    at: "2026-11-09T01:00:00.000Z",
  });
  assert.equal(fresh.state, "MILESTONE_SUBMITTED");
  assert.equal(source.state, "FUNDED");
  assert.equal(source.history.length, 1);
});

test("restore unknown keys fail closed, except an undefined-valued key (export asymmetry)", () => {
  const envelope = plainEnvelope();
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        bogus: 1,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    /invalid escrow options: unknown option "bogus"$/,
  );
  // A typo'd clock is an unknown key, not a silent fallback.
  const farFuture = seeded().exportSignedSnapshot(SECRET, {
    expiresAt: FAR_FUTURE,
  });
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(farFuture, SECRET, {
        noww: T0,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    /invalid escrow options: unknown option "noww"$/,
  );
  // `fromJSON` filters `undefined`-valued entries before the
  // constructor's scan, so an undefined-valued unknown key
  // restores silently — the exact opposite of the export scan,
  // which throws on the same shape (pinned above).
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, {
      bogus: undefined,
      noww: undefined,
    } as unknown as EscrowRestoreSignedSnapshotOptions).state,
    "FUNDED",
  );
});

test("restore key set: now plus all eleven EscrowOptions keys are accepted", () => {
  const envelope = plainEnvelope();
  const opts: EscrowRestoreSignedSnapshotOptions = {
    now: T0,
    requireVerifyEvidence: false,
    maxDeposit: 1000,
    maxVisitsByState: { FUNDED: 5 },
    requireActor: false,
    requireSettlementRef: false,
    requireRefundRef: false,
    idempotencyKeys: [],
    idempotencyKeyFingerprints: {},
  };
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, opts);
  assert.equal(restored.state, "FUNDED");
  assert.equal(restored.toJSON().maxDeposit, 1000);
  // The remaining three keys are accepted too (as explicit
  // `undefined` omissions here).
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, {
      auditKey: undefined,
      rolePolicy: undefined,
      deadline: undefined,
    } as unknown as EscrowRestoreSignedSnapshotOptions).state,
    "FUNDED",
  );
  // `now` alone is accepted too: it is stripped, never handed
  // to the constructor as an unknown key.
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET, { now: T0 }).state,
    "FUNDED",
  );
});

// ---- restore: auditKey passthrough ----

test("auditKey: a keyed chain restores only under its own key, and the key is re-attached", () => {
  const envelope = plainEnvelope(
    { auditKey: AUDIT_KEY },
    "escrow-signed-opts-keyed",
  );
  assert.throws(
    () => Escrow.restoreSignedSnapshot(envelope, SECRET),
    CHAIN_BROKEN_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        auditKey: "wrong-audit-key",
      }),
    CHAIN_BROKEN_RE,
  );
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    auditKey: AUDIT_KEY,
  });
  assert.equal(restored.state, "FUNDED");
  assert.equal(verifyHistoryChain(restored.history, AUDIT_KEY), true);
  assert.equal(verifyHistoryChain(restored.history), false);
  // Re-attached, not just checked: the next dispatch extends
  // the keyed chain.
  restored.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    at: "2026-11-09T01:00:00.000Z",
  });
  assert.equal(verifyHistoryChain(restored.history, AUDIT_KEY), true);
  assert.equal(verifyHistoryChain(restored.history), false);
  // The reverse direction is fail-closed too.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(plainEnvelope(), SECRET, {
        auditKey: AUDIT_KEY,
      }),
    CHAIN_BROKEN_RE,
  );
  // An explicit `undefined` is an omission, not a key.
  assert.equal(
    Escrow.restoreSignedSnapshot(plainEnvelope(), SECRET, {
      auditKey: undefined,
    } as unknown as EscrowRestoreSignedSnapshotOptions).state,
    "FUNDED",
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        auditKey: undefined,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    CHAIN_BROKEN_RE,
  );
});

test("auditKey: Buffer and string forms are equivalent, and the Buffer is copied", () => {
  // Seeded with a Buffer key, restored with the same bytes as a
  // string.
  const bufferSeeded = seeded(
    { auditKey: Buffer.from(AUDIT_KEY, "utf8") },
    "escrow-signed-opts-keyed-buf",
  ).exportSignedSnapshot(SECRET);
  const fromString = Escrow.restoreSignedSnapshot(bufferSeeded, SECRET, {
    auditKey: AUDIT_KEY,
  });
  assert.equal(verifyHistoryChain(fromString.history, AUDIT_KEY), true);
  // Restored with a Buffer: mutating the caller's buffer after
  // the restore cannot change what the restored escrow signs
  // with (the constructor copies it).
  const envelope = plainEnvelope(
    { auditKey: AUDIT_KEY },
    "escrow-signed-opts-keyed-buf2",
  );
  const buf = Buffer.from(AUDIT_KEY, "utf8");
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    auditKey: buf,
  });
  buf.fill(0);
  restored.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    at: "2026-11-09T01:00:00.000Z",
  });
  assert.equal(verifyHistoryChain(restored.history, AUDIT_KEY), true);
});

test("auditKey: invalid key values are named errors", () => {
  const envelope = plainEnvelope(
    { auditKey: AUDIT_KEY },
    "escrow-signed-opts-keyed-bad",
  );
  const cases: Array<[unknown, RegExp]> = [
    [
      42,
      /invalid audit key: auditKey must be a non-empty string or Buffer, got number$/,
    ],
    [
      true,
      /invalid audit key: auditKey must be a non-empty string or Buffer, got boolean$/,
    ],
    [
      null,
      /invalid audit key: auditKey must be a non-empty string or Buffer, got object$/,
    ],
    [
      {},
      /invalid audit key: auditKey must be a non-empty string or Buffer, got object$/,
    ],
    [
      "",
      /invalid audit key: auditKey must not be empty \(an empty key provides no MAC security\)$/,
    ],
    [
      Buffer.alloc(0),
      /invalid audit key: auditKey must not be empty \(an empty key provides no MAC security\)$/,
    ],
  ];
  for (const [auditKey, re] of cases) {
    assert.throws(
      () =>
        Escrow.restoreSignedSnapshot(envelope, SECRET, {
          auditKey: auditKey as string,
        }),
      re,
    );
  }
  // The assertion runs on unkeyed snapshots too: a mistyped key
  // is a configuration error, not a chain verdict.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(plainEnvelope(), SECRET, {
        auditKey: 42 as unknown as string,
      }),
    /invalid audit key: auditKey must be a non-empty string or Buffer, got number$/,
  );
});

test("auditKey: the envelope secret and the audit key are independent in both directions", () => {
  const envelope = plainEnvelope(
    { auditKey: AUDIT_KEY },
    "escrow-signed-opts-keyed-indep",
  );
  // The audit key does not open the envelope.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, AUDIT_KEY, {
        auditKey: AUDIT_KEY,
      }),
    /signed snapshot MAC mismatch/,
  );
  // The envelope secret does not verify the chain.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        auditKey: SECRET,
      }),
    CHAIN_BROKEN_RE,
  );
});

// ---- restore: EscrowOptions overrides ----

test("overrides: maxDeposit replaces the snapshot cap, undefined does not", () => {
  const envelope = plainEnvelope(
    { maxDeposit: 20000 },
    "escrow-signed-opts-cap",
  );
  assert.equal(
    Escrow.restoreSignedSnapshot(envelope, SECRET).toJSON().maxDeposit,
    20000,
  );
  const capped = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    maxDeposit: 150,
  });
  assert.equal(capped.toJSON().maxDeposit, 150);
  // 100 is already locked: 60 more exceeds the overridden cap,
  // exactly 50 reaches it.
  assert.throws(
    () => capped.dispatch("FUND", "top-up", 60),
    /deposit cap exceeded: locked 100 \+ new funding 60 would exceed maxDeposit 150$/,
  );
  assert.equal(capped.history.length, 1);
  capped.dispatch("FUND", "top-up", 50);
  assert.equal(capped.history.length, 2);
  const untouched = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    maxDeposit: undefined,
  } as unknown as EscrowRestoreSignedSnapshotOptions);
  assert.equal(untouched.toJSON().maxDeposit, 20000);
  // A cap supplied only at restore installs on a capless
  // snapshot.
  const installed = Escrow.restoreSignedSnapshot(
    plainEnvelope({}, "escrow-signed-opts-cap2"),
    SECRET,
    { maxDeposit: 100 },
  );
  assert.throws(
    () => installed.dispatch("FUND", "top-up", 1),
    /deposit cap exceeded: locked 100 \+ new funding 1 would exceed maxDeposit 100$/,
  );
  // Invalid caps are named errors.
  for (const maxDeposit of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        Escrow.restoreSignedSnapshot(envelope, SECRET, { maxDeposit }),
      /maxDeposit must be a finite non-negative number$/,
    );
  }
});

test("overrides: the four gates turn on and off, undefined does not override", () => {
  // requireActor: on at restore, off at restore, undefined.
  const gated = plainEnvelope(
    { requireActor: true },
    "escrow-signed-opts-actor",
  );
  const byDefault = Escrow.restoreSignedSnapshot(gated, SECRET);
  assert.throws(
    () => byDefault.dispatch("SUBMIT_MILESTONE", "creator delivers"),
    /actor required: dispatch must carry a non-empty actor when requireActor is enabled$/,
  );
  const turnedOff = Escrow.restoreSignedSnapshot(gated, SECRET, {
    requireActor: false,
  });
  assert.equal("requireActor" in turnedOff.toJSON(), false);
  turnedOff.dispatch("SUBMIT_MILESTONE", "creator delivers");
  assert.equal(turnedOff.state, "MILESTONE_SUBMITTED");
  const untouched = Escrow.restoreSignedSnapshot(gated, SECRET, {
    requireActor: undefined,
  } as unknown as EscrowRestoreSignedSnapshotOptions);
  assert.equal(untouched.toJSON().requireActor, true);
  const turnedOn = Escrow.restoreSignedSnapshot(
    plainEnvelope({}, "escrow-signed-opts-actor2"),
    SECRET,
    { requireActor: true },
  );
  assert.throws(
    () => turnedOn.dispatch("SUBMIT_MILESTONE", "creator delivers"),
    /actor required:/,
  );
  // requireVerifyEvidence: the snapshot gate blocks an
  // evidence-free VERIFY_PASS until the restore turns it off.
  const evidenceEnv = seeded(
    { requireVerifyEvidence: true },
    "escrow-signed-opts-evidence",
  );
  evidenceEnv.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    at: "2026-11-09T01:00:00.000Z",
  });
  const evidenceEnvelope = evidenceEnv.exportSignedSnapshot(SECRET);
  const evidenceDefault = Escrow.restoreSignedSnapshot(
    evidenceEnvelope,
    SECRET,
  );
  assert.throws(
    () => evidenceDefault.dispatch("VERIFY_PASS", "oracle ok"),
    /verify evidence required: dispatch\("VERIFY_PASS"\) requires a non-empty evidence reference when requireVerifyEvidence is enabled$/,
  );
  const evidenceOff = Escrow.restoreSignedSnapshot(
    evidenceEnvelope,
    SECRET,
    { requireVerifyEvidence: false },
  );
  evidenceOff.dispatch("VERIFY_PASS", "oracle ok");
  assert.equal(evidenceOff.state, "VERIFIED");
  // requireSettlementRef: installed at restore, observable at
  // release time.
  const refGated = Escrow.restoreSignedSnapshot(
    verified({}, "escrow-signed-opts-setref").exportSignedSnapshot(SECRET),
    SECRET,
    { requireSettlementRef: true },
  );
  assert.throws(
    () => refGated.dispatch("RELEASE", "release"),
    /settlement reference required: RELEASE must carry a non-empty settlementRef when requireSettlementRef is enabled$/,
  );
  refGated.dispatch("RELEASE", "release", undefined, {
    settlementRef: "tx-1785",
  });
  assert.equal(refGated.state, "RELEASED");
  // requireRefundRef: the refund-side mirror.
  const refundGated = Escrow.restoreSignedSnapshot(
    disputed({}, "escrow-signed-opts-refref").exportSignedSnapshot(SECRET),
    SECRET,
    { requireRefundRef: true },
  );
  assert.throws(
    () => refundGated.dispatch("ARBITRATE_REFUND", "refund"),
    /refund reference required: ARBITRATE_REFUND must carry a non-empty refundRef when requireRefundRef is enabled$/,
  );
  refundGated.dispatch("ARBITRATE_REFUND", "refund", undefined, {
    refundRef: "rf-1785",
  });
  assert.equal(refundGated.state, "REFUNDED");
});

test("overrides: non-boolean gate values are named errors with each gate's own wording", () => {
  const envelope = plainEnvelope();
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        requireActor: "yes" as unknown as boolean,
      }),
    /invalid option: requireActor must be a boolean, got yes$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        requireActor: null as unknown as boolean,
      }),
    /invalid option: requireActor must be a boolean, got null$/,
  );
  // requireVerifyEvidence reports the value's type instead of
  // the value (constructor-side wording).
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        requireVerifyEvidence: 1 as unknown as boolean,
      }),
    /invalid escrow options: requireVerifyEvidence must be a boolean, got number$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        requireSettlementRef: null as unknown as boolean,
      }),
    /invalid option: requireSettlementRef must be a boolean, got null$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        requireRefundRef: "x" as unknown as boolean,
      }),
    /invalid option: requireRefundRef must be a boolean, got x$/,
  );
});

test("overrides: rolePolicy replaces wholesale, an empty policy clears, undefined keeps", () => {
  const envelope = plainEnvelope(
    { rolePolicy: { SUBMIT_MILESTONE: ["creator"] } },
    "escrow-signed-opts-policy",
  );
  const byDefault = Escrow.restoreSignedSnapshot(envelope, SECRET);
  assert.throws(
    () =>
      byDefault.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
        actor: "mallory",
      }),
    /actor not authorized for SUBMIT_MILESTONE: "mallory" is not in \[creator\]$/,
  );
  const cleared = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    rolePolicy: {},
  });
  cleared.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    actor: "mallory",
  });
  assert.equal(cleared.state, "MILESTONE_SUBMITTED");
  const replaced = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    rolePolicy: { SUBMIT_MILESTONE: ["other"] },
  });
  assert.throws(
    () =>
      replaced.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
        actor: "creator",
      }),
    /actor not authorized for SUBMIT_MILESTONE: "creator" is not in \[other\]$/,
  );
  replaced.dispatch("SUBMIT_MILESTONE", "creator delivers", undefined, {
    actor: "other",
  });
  assert.equal(replaced.state, "MILESTONE_SUBMITTED");
  const untouched = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    rolePolicy: undefined,
  } as unknown as EscrowRestoreSignedSnapshotOptions);
  assert.deepEqual(untouched.toJSON().rolePolicy, {
    SUBMIT_MILESTONE: ["creator"],
  });
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        rolePolicy: { NOPE: ["a"] } as never,
      }),
    /invalid option: rolePolicy has unknown event NOPE$/,
  );
});

test("overrides: deadline and maxVisitsByState replace the snapshot values", () => {
  const envelope = plainEnvelope(
    { deadline: "2027-01-01T00:00:00.000Z" },
    "escrow-signed-opts-deadline",
  );
  const moved = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    deadline: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(moved.toJSON().deadline, "2026-01-01T00:00:00.000Z");
  // The moved deadline is live: the escrow reads overdue
  // against it, the snapshot's own deadline does not.
  assert.equal(
    isOverdue(moved, new Date("2026-06-01T00:00:00.000Z")),
    true,
  );
  const byDefault = Escrow.restoreSignedSnapshot(envelope, SECRET);
  assert.equal(
    isOverdue(byDefault, new Date("2026-06-01T00:00:00.000Z")),
    false,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        deadline: "tomorrow",
      }),
    /invalid deadline: tomorrow$/,
  );
  // A visit budget installed at restore binds immediately: the
  // restored escrow has already visited FUNDED once, so a
  // budget of 1 blocks the top-up self-loop.
  const budgeted = Escrow.restoreSignedSnapshot(
    plainEnvelope({}, "escrow-signed-opts-visits"),
    SECRET,
    { maxVisitsByState: { FUNDED: 1 } },
  );
  assert.deepEqual(budgeted.toJSON().maxVisitsByState, { FUNDED: 1 });
  assert.throws(
    () => budgeted.dispatch("FUND", "top-up", 10),
    /state visit budget exhausted: FUNDED already visited 1 of 1 times$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        maxVisitsByState: { FUNDED: 0 },
      }),
    /invalid option: maxVisitsByState\[FUNDED\] must be a positive integer, got 0$/,
  );
});

test("overrides: idempotency keys and fingerprints union with the snapshot's", () => {
  const envelope = plainEnvelope({}, "escrow-signed-opts-idem");
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    idempotencyKeys: ["seed-9"],
  });
  // Union, not replacement: the snapshot key and the seed are
  // both consumed after the restore.
  assert.deepEqual(restored.toJSON().idempotencyKeys, ["dep-1", "seed-9"]);
  assert.equal(
    restored.dispatch("SUBMIT_MILESTONE", "replay", undefined, {
      idempotencyKey: "seed-9",
    }),
    "FUNDED",
  );
  assert.equal(restored.history.length, 1);
  // The snapshot key keeps its fingerprint binding: the same
  // dispatch replays as a no-op, a different event conflicts.
  assert.equal(
    restored.dispatch("FUND", "sponsor deposit", 100, {
      idempotencyKey: "dep-1",
    }),
    "FUNDED",
  );
  assert.equal(restored.history.length, 1);
  assert.throws(
    () =>
      restored.dispatch("SUBMIT_MILESTONE", "replay", undefined, {
        idempotencyKey: "dep-1",
      }),
    /dispatch conflict: idempotency key "dep-1" was already used for FUND, got SUBMIT_MILESTONE/,
  );
  // A fingerprint naming a key neither side consumed is
  // rejected fail-closed.
  const fingerprint = plainEnvelope({}, "escrow-signed-opts-idem2");
  const depFingerprint =
    fingerprint.snapshot.idempotencyKeyFingerprints!["dep-1"]!;
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(fingerprint, SECRET, {
        idempotencyKeyFingerprints: { nope: depFingerprint },
      }),
    /invalid option: idempotencyKeyFingerprints key "nope" has no matching idempotencyKeys entry$/,
  );
});

// ---- retryability and composition ----

test("failed restores consume nothing: the same envelope restores once options are fixed", () => {
  const source = seeded({ auditKey: AUDIT_KEY }, "escrow-signed-opts-retry");
  const envelope = source.exportSignedSnapshot(SECRET, {
    expiresAt: EXPIRES_AT,
  });
  const envelopeBefore = JSON.stringify(envelope);
  const sourceBefore = JSON.stringify(source.toJSON());
  // One failure of each kind: expiry, MAC, clock, unknown key,
  // audit key, gate value.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS + 1,
        auditKey: AUDIT_KEY,
      }),
    EXPIRED_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, WRONG_SECRET, {
        now: EXPIRES_MS,
        auditKey: AUDIT_KEY,
      }),
    /signed snapshot MAC mismatch/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: Number.NaN,
        auditKey: AUDIT_KEY,
      }),
    RESTORE_NOW_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS,
        auditKey: AUDIT_KEY,
        bogus: 1,
      } as unknown as EscrowRestoreSignedSnapshotOptions),
    /invalid escrow options: unknown option "bogus"$/,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS,
        auditKey: "wrong-audit-key",
      }),
    CHAIN_BROKEN_RE,
  );
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        now: EXPIRES_MS,
        auditKey: AUDIT_KEY,
        requireActor: "yes" as unknown as boolean,
      }),
    /invalid option: requireActor must be a boolean, got yes$/,
  );
  // Nothing was consumed or mutated, and the corrected restore
  // succeeds.
  assert.equal(JSON.stringify(envelope), envelopeBefore);
  assert.equal(JSON.stringify(source.toJSON()), sourceBefore);
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, {
    now: EXPIRES_MS,
    auditKey: AUDIT_KEY,
  });
  assert.equal(restored.state, "FUNDED");
  assert.equal(verifyHistoryChain(restored.history, AUDIT_KEY), true);
});

test("combined: now, auditKey, a gate, and a cap compose in one restore", () => {
  const envelope = seeded(
    { auditKey: AUDIT_KEY },
    "escrow-signed-opts-combined",
  ).exportSignedSnapshot(SECRET, { expiresAt: EXPIRES_AT });
  const opts: EscrowRestoreSignedSnapshotOptions = {
    now: EXPIRES_MS,
    auditKey: AUDIT_KEY,
    requireActor: true,
    maxDeposit: 500,
  };
  const restored = Escrow.restoreSignedSnapshot(envelope, SECRET, opts);
  assert.equal(restored.state, "FUNDED");
  assert.equal(restored.toJSON().requireActor, true);
  assert.equal(restored.toJSON().maxDeposit, 500);
  assert.equal(verifyHistoryChain(restored.history, AUDIT_KEY), true);
  assert.throws(
    () => restored.dispatch("SUBMIT_MILESTONE", "creator delivers"),
    /actor required:/,
  );
  // One millisecond later the same options fail at the clock,
  // before the keyed chain is ever re-verified.
  assert.throws(
    () =>
      Escrow.restoreSignedSnapshot(envelope, SECRET, {
        ...opts,
        now: EXPIRES_MS + 1,
        auditKey: "wrong-audit-key",
      }),
    EXPIRED_RE,
  );
});
