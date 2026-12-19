import { strict as assert } from "node:assert";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  parseSettlementReportJson,
  parseSettlementReportsSummaryJson,
  renderSettlementReportsSummaryJson,
  summarizeSettlementReports,
} from "../src/index.js";
import type {
  KeyedSettlementReportsSummaryJson,
  SettlementCurrencySummary,
  SettlementReportsSummary,
} from "../src/index.js";

/**
 * Behaviour pins for the tamper-evident settlement report summary
 * envelope (`KeyedSettlementReportsSummaryJson`, backlog #1818)
 * beyond the round-trip suite in
 * `settlementReportsSummaryJsonKeyed.test.ts`: the exact canonical
 * bytes the MAC covers (nested outcomes, party ledgers, and currency
 * buckets included), forgery shapes an attacker would actually try
 * (per-field edits at every nesting level, an arithmetic-consistent
 * party-to-party money move, a re-MAC under a guessed key, an
 * array-order swap), transport reorderings that must keep verifying,
 * and the fail-closed edges where the format gate, the MAC, or the
 * shape check — never a silent accept — ends the parse. This is the
 * escrow-side twin of dataquest's `keyedTaskSettlementsSummary`
 * suite (backlog #1816).
 */

const KEY = "settlement-audit-key";
const GUESSED = "attacker-guessed-key";

/** The golden batch's currency buckets, typed for strict indexing. */
const EUR_BUCKET: SettlementCurrencySummary = {
  reports: 1,
  totalDeposit: 10630,
  totalInflow: 10630,
  totalOutflow: 10630,
  totalRemaining: 0,
};
const USD_BUCKET: SettlementCurrencySummary = {
  reports: 2,
  totalDeposit: 21260,
  totalInflow: 21260,
  totalOutflow: 21260,
  totalRemaining: 6378,
};

/** The golden batch summary the renderer suites pin. */
const SUMMARY: SettlementReportsSummary = {
  total: 4,
  reports: 3,
  errors: 1,
  outcomes: {
    released: 1,
    refunded: 1,
    expired: 0,
    split: 0,
    "partially-released": 1,
  },
  totalDeposit: 31890,
  totalInflow: 31890,
  totalOutflow: 31890,
  totalRemaining: 6378,
  parties: [
    {
      party: "sponsor",
      label: "Sponsor (depositor)",
      inflow: 17008,
      outflow: 31890,
      net: -14882,
    },
    {
      party: "creator",
      label: "Creator (payee)",
      inflow: 14137.9,
      outflow: 0,
      net: 14137.9,
    },
    {
      party: "platform",
      label: "Platform (pro fee)",
      inflow: 744.1,
      outflow: 0,
      net: 744.1,
    },
    {
      party: "referrer",
      label: "Referrer (referral credits)",
      inflow: 0,
      outflow: 0,
      net: 0,
    },
  ],
  byCurrency: {
    EUR: EUR_BUCKET,
    USD: USD_BUCKET,
  },
  balanced: true,
};

/**
 * The canonical JSON of `SUMMARY` written out literally: keys sorted
 * recursively (outcomes, party ledgers, and currency buckets
 * included), array order preserved, no whitespace. The MAC golden
 * below is computed over exactly these bytes, so an insertion-order
 * canonicalizer cannot pass it.
 */
const CANONICAL_SUMMARY =
  '{"balanced":true,"byCurrency":{"EUR":{"reports":1,"totalDeposit":10630,"totalInflow":10630,"totalOutflow":10630,"totalRemaining":0},"USD":{"reports":2,"totalDeposit":21260,"totalInflow":21260,"totalOutflow":21260,"totalRemaining":6378}},"errors":1,"outcomes":{"expired":0,"partially-released":1,"refunded":1,"released":1,"split":0},"parties":[{"inflow":17008,"label":"Sponsor (depositor)","net":-14882,"outflow":31890,"party":"sponsor"},{"inflow":14137.9,"label":"Creator (payee)","net":14137.9,"outflow":0,"party":"creator"},{"inflow":744.1,"label":"Platform (pro fee)","net":744.1,"outflow":0,"party":"platform"},{"inflow":0,"label":"Referrer (referral credits)","net":0,"outflow":0,"party":"referrer"}],"reports":3,"total":4,"totalDeposit":31890,"totalInflow":31890,"totalOutflow":31890,"totalRemaining":6378}';

/** Canonical JSON (keys sorted recursively), for building attacker envelopes. */
function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  throw new Error(`cannot canonicalize ${typeof value}`);
}

function macOver(summary: unknown, key: string | Buffer): string {
  return createHmac("sha256", key)
    .update(canonicalJson(summary), "utf8")
    .digest("hex");
}

function envelopeText(summary: unknown, mac: string, v: unknown = 1): string {
  return JSON.stringify({ v, summary, mac });
}

function keyedEnvelope(): KeyedSettlementReportsSummaryJson {
  return JSON.parse(
    renderSettlementReportsSummaryJson(SUMMARY, { auditKey: KEY }),
  ) as KeyedSettlementReportsSummaryJson;
}

describe("tamper-evident settlement report summaries (keyed summary envelope)", () => {
  it("MACs exactly the canonical JSON bytes (sorted keys at every level, no whitespace)", () => {
    const expected = createHmac("sha256", KEY)
      .update(CANONICAL_SUMMARY, "utf8")
      .digest("hex");
    const envelope = keyedEnvelope();
    assert.equal(envelope.mac, expected);
    assert.match(envelope.mac, /^[0-9a-f]{64}$/);
  });

  it("renders byte-identically whatever key order the caller's object uses", () => {
    // Reverse keys at every nesting level: top level, outcomes,
    // each party ledger, and the currency buckets (bucket order and
    // field order both flipped). The renderer rebuilds the summary
    // in canonical field order before MACing, so the bytes — and
    // the MAC — are identical.
    const reversed = {
      balanced: SUMMARY.balanced,
      byCurrency: Object.fromEntries(
        Object.entries(SUMMARY.byCurrency)
          .reverse()
          .map(([code, bucket]) => [
            code,
            Object.fromEntries(Object.entries(bucket).reverse()),
          ]),
      ),
      parties: SUMMARY.parties.map((party) =>
        Object.fromEntries(Object.entries(party).reverse()),
      ),
      totalRemaining: SUMMARY.totalRemaining,
      totalOutflow: SUMMARY.totalOutflow,
      totalInflow: SUMMARY.totalInflow,
      totalDeposit: SUMMARY.totalDeposit,
      outcomes: Object.fromEntries(
        Object.entries(SUMMARY.outcomes).reverse(),
      ),
      errors: SUMMARY.errors,
      reports: SUMMARY.reports,
      total: SUMMARY.total,
    } as unknown as SettlementReportsSummary;
    assert.equal(
      renderSettlementReportsSummaryJson(reversed, { auditKey: KEY }),
      renderSettlementReportsSummaryJson(SUMMARY, { auditKey: KEY }),
    );
  });

  it("rejects a tamper of every top-level summary field", () => {
    const envelope = keyedEnvelope();
    const tampers: Record<string, unknown> = {
      total: SUMMARY.total + 1,
      reports: SUMMARY.reports + 1,
      errors: SUMMARY.errors + 1,
      totalDeposit: SUMMARY.totalDeposit + 1,
      totalInflow: SUMMARY.totalInflow + 1,
      totalOutflow: SUMMARY.totalOutflow + 1,
      totalRemaining: SUMMARY.totalRemaining + 1,
      balanced: false,
    };
    for (const [field, value] of Object.entries(tampers)) {
      const forged = {
        ...envelope,
        summary: { ...envelope.summary, [field]: value },
      };
      assert.throws(
        () =>
          parseSettlementReportsSummaryJson(JSON.stringify(forged), {
            auditKey: KEY,
          }),
        /cannot parse settlement reports summary JSON: mac mismatch/,
        `tampering ${field} must fail the MAC`,
      );
    }
  });

  it("rejects a tamper inside outcomes, a party ledger, and a currency bucket", () => {
    const envelope = keyedEnvelope();
    const nestedTampers: SettlementReportsSummary[] = [
      {
        ...SUMMARY,
        outcomes: { ...SUMMARY.outcomes, released: SUMMARY.outcomes.released + 1 },
      },
      {
        ...SUMMARY,
        parties: SUMMARY.parties.map((party) =>
          party.party === "creator"
            ? { ...party, inflow: party.inflow + 1 }
            : party,
        ),
      },
      {
        ...SUMMARY,
        parties: SUMMARY.parties.map((party) =>
          party.party === "platform"
            ? { ...party, label: "Platform (skimmed fee)" }
            : party,
        ),
      },
      {
        ...SUMMARY,
        byCurrency: {
          ...SUMMARY.byCurrency,
          USD: {
            ...USD_BUCKET,
            totalRemaining: USD_BUCKET.totalRemaining + 1,
          },
        },
      },
    ];
    for (const forgedSummary of nestedTampers) {
      assert.throws(
        () =>
          parseSettlementReportsSummaryJson(
            envelopeText(forgedSummary, envelope.mac),
            { auditKey: KEY },
          ),
        /cannot parse settlement reports summary JSON: mac mismatch/,
      );
    }
  });

  it("rejects an arithmetic-consistent forgery (money moved between parties, sums intact)", () => {
    // The edit a bookkeeper-forger would make: move 100 from the
    // platform's fee to the creator, nets adjusted, so every party
    // sum still equals the totals and the shape check still passes.
    // Only the MAC can catch it, and it does.
    const envelope = keyedEnvelope();
    const forged: SettlementReportsSummary = {
      ...SUMMARY,
      parties: SUMMARY.parties.map((party) => {
        if (party.party === "creator") {
          return { ...party, inflow: party.inflow + 100, net: party.net + 100 };
        }
        if (party.party === "platform") {
          return { ...party, inflow: party.inflow - 100, net: party.net - 100 };
        }
        return party;
      }),
    };
    assert.throws(
      () =>
        parseSettlementReportsSummaryJson(
          envelopeText(forged, envelope.mac),
          { auditKey: KEY },
        ),
      /cannot parse settlement reports summary JSON: mac mismatch/,
    );
  });

  it("rejects a forgery re-MACed under a guessed key", () => {
    const forged: SettlementReportsSummary = {
      ...SUMMARY,
      totalRemaining: SUMMARY.totalRemaining - 500,
      byCurrency: {
        ...SUMMARY.byCurrency,
        USD: {
          ...USD_BUCKET,
          totalRemaining: USD_BUCKET.totalRemaining - 500,
        },
      },
    };
    const text = envelopeText(forged, macOver(forged, GUESSED));
    assert.throws(
      () => parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
      /cannot parse settlement reports summary JSON: mac mismatch/,
    );
  });

  it("rejects a parties array-order swap (array order is MAC-covered)", () => {
    // Canonicalization sorts object keys but preserves array order,
    // so reordering the party ledgers changes the MAC input even
    // though every figure is untouched. The MAC is checked before
    // the shape gate, so this reports as a mismatch, not a
    // role-order shape error.
    const envelope = keyedEnvelope();
    const swapped = [...SUMMARY.parties].reverse();
    assert.throws(
      () =>
        parseSettlementReportsSummaryJson(
          envelopeText({ ...SUMMARY, parties: swapped }, envelope.mac),
          { auditKey: KEY },
        ),
      /cannot parse settlement reports summary JSON: mac mismatch/,
    );
  });

  it("verifies pretty-printed and envelope-key-reordered documents", () => {
    const envelope = keyedEnvelope();
    const pretty = JSON.stringify(envelope, null, 2);
    assert.deepEqual(
      parseSettlementReportsSummaryJson(pretty, { auditKey: KEY }),
      SUMMARY,
    );
    // Envelope key order is transport spelling: the MAC covers the
    // summary's canonical form, not the envelope's byte layout.
    const reordered = `{"mac":${JSON.stringify(envelope.mac)},"v":1,"summary":${JSON.stringify(envelope.summary)}}`;
    assert.deepEqual(
      parseSettlementReportsSummaryJson(reordered, { auditKey: KEY }),
      SUMMARY,
    );
  });

  it("verifies when a JSON round-trip reorders nested keys (outcomes, parties, buckets)", () => {
    // The canonical form sorts keys at every level, so the MAC
    // survives any nested key order a storage hop produces. An
    // insertion-order canonicalizer breaks exactly here.
    const envelope = keyedEnvelope();
    const shuffled = {
      ...envelope.summary,
      outcomes: Object.fromEntries(
        Object.entries(envelope.summary.outcomes).reverse(),
      ),
      parties: envelope.summary.parties.map((party) =>
        Object.fromEntries(Object.entries(party).reverse()),
      ),
      byCurrency: Object.fromEntries(
        Object.entries(envelope.summary.byCurrency)
          .reverse()
          .map(([code, bucket]) => [
            code,
            Object.fromEntries(Object.entries(bucket).reverse()),
          ]),
      ),
    };
    const roundTripped = JSON.stringify({ ...envelope, summary: shuffled });
    assert.notEqual(
      roundTripped,
      renderSettlementReportsSummaryJson(SUMMARY, { auditKey: KEY }),
    );
    assert.deepEqual(
      parseSettlementReportsSummaryJson(roundTripped, { auditKey: KEY }),
      SUMMARY,
    );
  });

  it("accepts any numeric spelling of version 1 and rejects version 0", () => {
    const text = renderSettlementReportsSummaryJson(SUMMARY, {
      auditKey: KEY,
    });
    const scientific = text.replace('"v":1', '"v":1e0');
    assert.notEqual(scientific, text);
    assert.deepEqual(
      parseSettlementReportsSummaryJson(scientific, { auditKey: KEY }),
      SUMMARY,
    );
    const envelope = keyedEnvelope();
    assert.throws(
      () =>
        parseSettlementReportsSummaryJson(
          envelopeText(envelope.summary, envelope.mac, 0),
          { auditKey: KEY },
        ),
      /cannot parse settlement reports summary JSON: unsupported keyed summary version 0/,
    );
  });

  it("rejects MACs that are overlong, truncated, uppercase, non-hex, empty, or not strings at the format gate", () => {
    const envelope = keyedEnvelope();
    const badMacs: unknown[] = [
      `${envelope.mac}0`,
      envelope.mac.slice(0, 63),
      envelope.mac.toUpperCase(),
      "g".repeat(64),
      "",
      42,
      null,
    ];
    for (const mac of badMacs) {
      assert.throws(
        () =>
          parseSettlementReportsSummaryJson(
            envelopeText(envelope.summary, mac as string),
            { auditKey: KEY },
          ),
        /cannot parse settlement reports summary JSON: keyed summary envelope mac must be a 64-character lowercase hex string/,
        `mac ${JSON.stringify(mac)} must fail the format gate`,
      );
    }
  });

  it("rejects a truncated-then-padded MAC as a mismatch, never a throw", () => {
    // 64 hex characters again, so the format gate passes and the
    // constant-time comparison decides: a mismatch verdict, not a
    // length exception leaking out of timingSafeEqual.
    const envelope = keyedEnvelope();
    envelope.mac = envelope.mac.slice(0, 32).repeat(2);
    assert.throws(
      () =>
        parseSettlementReportsSummaryJson(JSON.stringify(envelope), {
          auditKey: KEY,
        }),
      /cannot parse settlement reports summary JSON: mac mismatch/,
    );
  });

  it("reports a shape error when a valid MAC covers a null summary", () => {
    // The MAC is honestly computed over the canonical form of null,
    // so the MAC gate passes and the shape gate is what rejects —
    // the parse-side order is envelope, then MAC, then shape.
    const text = envelopeText(null, macOver(null, KEY));
    assert.throws(
      () => parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
      /cannot parse settlement reports summary JSON: summary must be a SettlementReportsSummary object/,
    );
  });

  it("reports a shape error when a valid MAC covers a nested-object figure", () => {
    const nested = { ...SUMMARY, totalDeposit: { cents: 3189000 } };
    const text = envelopeText(nested, macOver(nested, KEY));
    assert.throws(
      () => parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
      /cannot parse settlement reports summary JSON: totalDeposit must be a finite number/,
    );
  });

  it("fails closed on a non-finite nested figure instead of MACing a silent null", () => {
    // JSON text can carry 1e999, which JSON.parse reads as Infinity.
    // Canonicalization refuses it outright, and the parse reports a
    // MAC mismatch: no MAC is ever computed over the "null"
    // JSON.stringify would have substituted.
    const text = renderSettlementReportsSummaryJson(SUMMARY, {
      auditKey: KEY,
    });
    const poisoned = text.replace('"inflow":14137.9', '"inflow":1e999');
    assert.notEqual(poisoned, text);
    assert.throws(
      () => parseSettlementReportsSummaryJson(poisoned, { auditKey: KEY }),
      /cannot parse settlement reports summary JSON: mac mismatch/,
    );
  });

  it("refuses to render a non-finite or undefined figure in keyed mode (shape before MAC)", () => {
    assert.throws(
      () =>
        renderSettlementReportsSummaryJson(
          { ...SUMMARY, totalDeposit: Number.POSITIVE_INFINITY },
          { auditKey: KEY },
        ),
      /cannot render settlement reports summary as JSON: totalDeposit must be a finite number, got Infinity/,
    );
    const broken = {
      ...SUMMARY,
      totalRemaining: undefined,
    } as unknown as SettlementReportsSummary;
    assert.throws(
      () => renderSettlementReportsSummaryJson(broken, { auditKey: KEY }),
      /cannot render settlement reports summary as JSON: totalRemaining must be a finite number/,
    );
  });

  it("rejects an empty Buffer key as a configuration error on both sides", () => {
    assert.throws(
      () =>
        renderSettlementReportsSummaryJson(SUMMARY, {
          auditKey: Buffer.alloc(0),
        }),
      /cannot render settlement reports summary as JSON: auditKey must not be empty/,
    );
    const text = renderSettlementReportsSummaryJson(SUMMARY, {
      auditKey: KEY,
    });
    assert.throws(
      () =>
        parseSettlementReportsSummaryJson(text, {
          auditKey: Buffer.alloc(0),
        }),
      /cannot parse settlement reports summary JSON: auditKey must not be empty/,
    );
  });

  it("treats an explicit undefined key as the plain form at runtime", () => {
    // The type layer rejects an explicit undefined under
    // exactOptionalPropertyTypes; a JavaScript caller can still pass
    // one, and the runtime reads it as an omission.
    const explicitUndefined = { auditKey: undefined } as unknown as {
      auditKey: string;
    };
    assert.equal(
      renderSettlementReportsSummaryJson(SUMMARY, explicitUndefined),
      renderSettlementReportsSummaryJson(SUMMARY),
    );
    assert.deepEqual(
      parseSettlementReportsSummaryJson(
        renderSettlementReportsSummaryJson(SUMMARY),
        explicitUndefined,
      ),
      SUMMARY,
    );
  });

  it("keeps the key and its encodings out of the rendered text", () => {
    const text = renderSettlementReportsSummaryJson(SUMMARY, {
      auditKey: KEY,
    });
    assert.equal(text.includes(KEY), false);
    assert.equal(
      text.includes(Buffer.from(KEY, "utf8").toString("hex")),
      false,
    );
    assert.equal(
      text.includes(Buffer.from(KEY, "utf8").toString("base64")),
      false,
    );
    const envelope = keyedEnvelope();
    assert.deepEqual(Object.keys(envelope), ["v", "summary", "mac"]);
    assert.deepEqual(Object.keys(envelope.summary), [
      "total",
      "reports",
      "errors",
      "outcomes",
      "totalDeposit",
      "totalInflow",
      "totalOutflow",
      "totalRemaining",
      "parties",
      "byCurrency",
      "balanced",
    ]);
  });

  it("renders a snapshot and parses fresh copies (no shared object graph)", () => {
    const mutable: SettlementReportsSummary = {
      ...SUMMARY,
      parties: SUMMARY.parties.map((party) => ({ ...party })),
      byCurrency: {
        USD: { ...USD_BUCKET },
        EUR: { ...EUR_BUCKET },
      },
    };
    const text = renderSettlementReportsSummaryJson(mutable, {
      auditKey: KEY,
    });
    mutable.parties[1]!.inflow = 1;
    mutable.byCurrency.USD!.totalRemaining = 1;
    const first = parseSettlementReportsSummaryJson(text, {
      auditKey: KEY,
    });
    assert.deepEqual(first, SUMMARY);
    first.parties[1]!.inflow = 2;
    first.byCurrency.USD!.totalRemaining = 2;
    assert.deepEqual(
      parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
      SUMMARY,
    );
  });

  it("round-trips the all-zero summary and still catches its tamper", () => {
    const zero = summarizeSettlementReports([]);
    const text = renderSettlementReportsSummaryJson(zero, {
      auditKey: KEY,
    });
    assert.deepEqual(
      parseSettlementReportsSummaryJson(text, { auditKey: KEY }),
      zero,
    );
    const envelope = JSON.parse(
      text,
    ) as KeyedSettlementReportsSummaryJson;
    envelope.summary = {
      ...envelope.summary,
      total: 1,
      reports: 1,
      outcomes: { ...envelope.summary.outcomes, released: 1 },
      totalDeposit: 100,
      totalInflow: 100,
      totalOutflow: 100,
    };
    assert.throws(
      () =>
        parseSettlementReportsSummaryJson(JSON.stringify(envelope), {
          auditKey: KEY,
        }),
      /cannot parse settlement reports summary JSON: mac mismatch/,
    );
  });

  it("is a different layer from the per-report MAC: the report parser refuses a summary envelope", () => {
    // The batch audit chain MACs individual reports; this envelope
    // MACs the summary document itself. The two keyed forms share
    // the `{ v, <payload>, mac }` silhouette but never accept each
    // other's documents, even under the same key.
    const text = renderSettlementReportsSummaryJson(SUMMARY, {
      auditKey: KEY,
    });
    assert.throws(
      () => parseSettlementReportJson(text, { auditKey: KEY }),
      /cannot parse settlement report JSON: /,
    );
  });
});
