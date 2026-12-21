import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  Escrow,
  calculateDeposit,
  exportDisputeEvidence,
  parseDisputeEvidence,
  renderDisputeEvidence,
  verifyDisputeEvidence,
} from "../src/index.js";
import type { DisputeEvidenceBundle } from "../src/index.js";

const execFileAsync = promisify(execFile);
const CLI = new URL("../../scripts/verify-evidence.mjs", import.meta.url).pathname;
const KEY = "dispute-evidence-test-key";
const EXPORTED_AT = "2026-12-21T00:00:00.000Z";

function goldenDeposit() {
  return calculateDeposit({
    creatorPool: 10000,
    baseFee: 600,
    complexityMultiplier: 1.0,
    loyaltyDiscount: 30,
    oracleFee: 60,
  });
}

function releasedEscrow(id: string, keyed = false): Escrow {
  const e = new Escrow(id, keyed ? { auditKey: KEY } : undefined);
  e.dispatch("FUND", "wire received", 10630);
  e.dispatch("SUBMIT_MILESTONE", "deliverable bundle");
  e.dispatch("VERIFY_PASS", "KPIs validated");
  e.dispatch("RELEASE", undefined, undefined, { settlementRef: "wire-8841" });
  return e;
}

function exportBundle(keyed = false): DisputeEvidenceBundle {
  const escrow = releasedEscrow(keyed ? "esc-evidence-keyed" : "esc-evidence", keyed);
  return exportDisputeEvidence(escrow, {
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
    ...(keyed ? { auditKey: KEY } : {}),
    exportedBy: "platform-ops",
    exportedAt: EXPORTED_AT,
    webhookReceipts: [
      {
        endpoint: "https://receiver.example/settlements",
        status: "delivered",
        attempts: 2,
        httpStatus: 200,
        recordedAt: "2026-12-21T00:01:00.000Z",
      },
      {
        endpoint: "https://audit.example/settlements",
        status: "dead-lettered",
        attempts: 5,
        httpStatus: 500,
      },
    ],
  });
}

function clone(bundle: DisputeEvidenceBundle): DisputeEvidenceBundle {
  return JSON.parse(JSON.stringify(bundle)) as DisputeEvidenceBundle;
}

function checkById(
  result: ReturnType<typeof verifyDisputeEvidence>,
  id: string,
) {
  const found = result.checks.find((c) => c.id === id);
  assert.ok(found, `check ${id} present`);
  return found;
}

/** Canonical JSON + SHA-256, as a forger recomputing unkeyed digests would. */
function canonical(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`)
    .join(",")}}`;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

test("unkeyed bundle verifies PASS on every check", () => {
  const bundle = exportBundle();
  const result = verifyDisputeEvidence(bundle);
  assert.equal(result.verdict, "PASS");
  assert.ok(result.checks.every((c) => c.ok));
  assert.deepEqual(
    result.checks.map((c) => c.id),
    [
      "bundle.shape",
      "header.digest",
      "history.chain",
      "history.digest",
      "history.state",
      "settlement.mac",
      "settlement.recompute",
      "settlement.digest",
      "receipts.correspondence",
      "receipts.digest",
      "bundle.integrity",
    ],
  );
  assert.equal(bundle.integrity.algorithm, "sha256");
  assert.equal(bundle.integrity.historyLength, 4);
  assert.equal(bundle.integrity.historyTip.seq, 4);
});

test("keyed bundle verifies PASS with the audit key and seals the report", () => {
  const bundle = exportBundle(true);
  assert.equal(bundle.settlement.keyed, true);
  assert.equal(bundle.integrity.algorithm, "hmac-sha256");
  const doc = bundle.settlement.reportDocument as { v: number; mac: string };
  assert.equal(doc.v, 1);
  assert.match(doc.mac, /^[0-9a-f]{64}$/);
  const result = verifyDisputeEvidence(bundle, { auditKey: KEY });
  assert.equal(result.verdict, "PASS");
  assert.ok(result.checks.every((c) => c.ok));
});

test("render/parse round-trips and still verifies", () => {
  const bundle = exportBundle(true);
  const parsed = parseDisputeEvidence(renderDisputeEvidence(bundle));
  assert.deepEqual(parsed, bundle);
  assert.equal(verifyDisputeEvidence(parsed, { auditKey: KEY }).verdict, "PASS");
});

test("export is deterministic under a fixed exportedAt and leaves the escrow untouched", () => {
  const escrow = releasedEscrow("esc-evidence-det");
  const before = JSON.stringify(escrow.history);
  const opts = {
    deposit: goldenDeposit(),
    settlement: { proFeeBps: 500 },
    exportedBy: "platform-ops",
    exportedAt: EXPORTED_AT,
  };
  const a = exportDisputeEvidence(escrow, opts);
  const b = exportDisputeEvidence(escrow, opts);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(escrow.history), before);
  assert.equal(escrow.state, "RELEASED");
  // The bundle is detached: rewriting it cannot reach the escrow.
  a.history[0]!.note = "rewritten";
  assert.equal(JSON.stringify(escrow.history), before);
});

test("receipts carry the report anchor and the derived default eventId", () => {
  const bundle = exportBundle();
  const report = bundle.settlement.reportDocument as {
    terminalSeq: number;
    terminalHash: string;
    outcome: string;
  };
  assert.equal(bundle.webhookReceipts.length, 2);
  for (const receipt of bundle.webhookReceipts) {
    assert.equal(receipt.escrowId, "esc-evidence");
    assert.equal(receipt.outcome, "released");
    assert.equal(receipt.terminalSeq, report.terminalSeq);
    assert.equal(receipt.terminalHash, report.terminalHash);
    assert.equal(
      receipt.eventId,
      `settlement-esc-evidence-${report.terminalSeq}-${report.terminalHash.slice(0, 12)}`,
    );
  }
});

test("tampering a history entry fails history.chain naming the entry, and history.digest", () => {
  const tampered = clone(exportBundle());
  tampered.history[1]!.note = "rewritten by an attacker";
  const result = verifyDisputeEvidence(tampered);
  assert.equal(result.verdict, "FAIL");
  const chain = checkById(result, "history.chain");
  assert.equal(chain.ok, false);
  assert.match(chain.detail, /history\[1\]/);
  assert.equal(checkById(result, "history.digest").ok, false);
});

test("tampering the settlement figures fails settlement.mac in keyed mode", () => {
  const tampered = clone(exportBundle(true));
  const doc = tampered.settlement.reportDocument as {
    report: { totalOutflow: number };
  };
  doc.report.totalOutflow = 1;
  const result = verifyDisputeEvidence(tampered, { auditKey: KEY });
  assert.equal(result.verdict, "FAIL");
  assert.equal(checkById(result, "settlement.mac").ok, false);
  assert.equal(checkById(result, "settlement.digest").ok, false);
});

test("an arithmetic forgery with recomputed digests still fails settlement.recompute", () => {
  // Unkeyed forgery: move 100 from the platform fee to the creator so
  // the party sums still balance, then recompute every SHA-256 digest
  // a forger can recompute. Only rebuilding the report from the
  // history can catch this.
  const forged = clone(exportBundle());
  const report = forged.settlement.reportDocument as {
    parties: Array<{ party: string; inflow: number; net: number }>;
    settlement: { proFee: number; net: number };
  };
  const creator = report.parties.find((p) => p.party === "creator")!;
  const platform = report.parties.find((p) => p.party === "platform")!;
  creator.inflow += 100;
  creator.net += 100;
  platform.inflow -= 100;
  platform.net -= 100;
  report.settlement.proFee -= 100;
  report.settlement.net += 100;
  forged.integrity.sections.settlement = sha256(forged.settlement);
  forged.integrity.digest = sha256({
    algorithm: forged.integrity.algorithm,
    sections: forged.integrity.sections,
  });
  const result = verifyDisputeEvidence(forged);
  assert.equal(result.verdict, "FAIL");
  assert.equal(checkById(result, "settlement.digest").ok, true);
  assert.equal(checkById(result, "bundle.integrity").ok, true);
  const recompute = checkById(result, "settlement.recompute");
  assert.equal(recompute.ok, false);
  assert.match(recompute.detail, /field "(parties|settlement)"/);
});

test("tampering a receipt's attempts fails receipts.digest", () => {
  const tampered = clone(exportBundle());
  tampered.webhookReceipts[0]!.attempts = 1;
  const result = verifyDisputeEvidence(tampered);
  assert.equal(result.verdict, "FAIL");
  assert.equal(checkById(result, "receipts.digest").ok, false);
});

test("tampering a receipt's anchor fails receipts.correspondence naming the receipt", () => {
  const tampered = clone(exportBundle());
  tampered.webhookReceipts[1]!.terminalHash = "0".repeat(64);
  const result = verifyDisputeEvidence(tampered);
  assert.equal(result.verdict, "FAIL");
  const correspondence = checkById(result, "receipts.correspondence");
  assert.equal(correspondence.ok, false);
  assert.match(correspondence.detail, /webhookReceipts\[1\]/);
});

test("tampering the exporter identity fails header.digest", () => {
  const tampered = clone(exportBundle());
  tampered.exportedBy = "someone-else";
  const result = verifyDisputeEvidence(tampered);
  assert.equal(result.verdict, "FAIL");
  assert.equal(checkById(result, "header.digest").ok, false);
});

test("keyed and unkeyed forms never accept each other", () => {
  const keyed = exportBundle(true);
  const noKey = verifyDisputeEvidence(keyed);
  assert.equal(noKey.verdict, "FAIL");
  assert.equal(checkById(noKey, "settlement.mac").ok, false);

  const wrongKey = verifyDisputeEvidence(keyed, { auditKey: "wrong-key" });
  assert.equal(wrongKey.verdict, "FAIL");
  assert.equal(checkById(wrongKey, "history.chain").ok, false);

  const unkeyedWithKey = verifyDisputeEvidence(exportBundle(), {
    auditKey: KEY,
  });
  assert.equal(unkeyedWithKey.verdict, "FAIL");
  assert.equal(checkById(unkeyedWithKey, "settlement.mac").ok, false);
});

test("a malformed bundle fails bundle.shape instead of throwing", () => {
  const result = verifyDisputeEvidence({ v: 2, kind: "nope" });
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.checks.length, 1);
  assert.equal(result.checks[0]!.id, "bundle.shape");
  assert.throws(
    () => parseDisputeEvidence("{not json"),
    /cannot parse dispute evidence: invalid JSON/,
  );
});

test("exporter guards fail closed", () => {
  const fresh = new Escrow("esc-evidence-fresh");
  assert.throws(
    () =>
      exportDisputeEvidence(fresh, {
        deposit: goldenDeposit(),
        exportedBy: "platform-ops",
      }),
    /history is empty/,
  );
  const escrow = releasedEscrow("esc-evidence-guards");
  assert.throws(
    () =>
      exportDisputeEvidence(escrow, {
        deposit: goldenDeposit(),
        settlement: { proFeeBps: 500 },
        exportedBy: "",
      }),
    /exportedBy must be a non-empty string/,
  );
  assert.throws(
    () =>
      exportDisputeEvidence(escrow, {
        deposit: goldenDeposit(),
        settlement: { proFeeBps: 500 },
        exportedBy: "platform-ops",
        webhookReceipts: [{ status: "delivered", attempts: 1, httpStatus: 500 }],
      }),
    /delivered receipt cannot carry non-2xx/,
  );
  assert.throws(
    () =>
      exportDisputeEvidence(escrow, {
        deposit: goldenDeposit(),
        settlement: { proFeeBps: 500 },
        exportedBy: "platform-ops",
        webhookReceipts: [
          { status: "delivered", attempts: 1, endpoint: "https://a.example" },
          { status: "delivered", attempts: 1, endpoint: "https://a.example" },
        ],
      }),
    /duplicates eventId/,
  );
  assert.throws(
    () =>
      exportDisputeEvidence(escrow, {
        deposit: goldenDeposit(),
        settlement: { proFeeBps: 500 },
        exportedBy: "platform-ops",
        // @ts-expect-error unknown option key is a compile error too
        auditkey: KEY,
      }),
    /unknown option "auditkey"/,
  );
});

test("verify-evidence CLI: PASS exits 0, tamper exits 1, missing file exits 2", async () => {
  const dir = await mkdtemp(join(tmpdir(), "escrow-evidence-"));
  const goodPath = join(dir, "bundle.json");
  await writeFile(goodPath, renderDisputeEvidence(exportBundle(true)));

  const pass = await execFileAsync("node", [CLI, goodPath], {
    env: { ...process.env, ESCROW_EVIDENCE_KEY: KEY },
  });
  assert.match(pass.stdout, /PASS history\.chain/);
  assert.match(pass.stdout, /PASS settlement\.recompute/);
  assert.match(pass.stdout, /VERDICT PASS/);

  const tampered = clone(exportBundle(true));
  tampered.history[0]!.amount = 1;
  const badPath = join(dir, "tampered.json");
  await writeFile(badPath, JSON.stringify(tampered));
  await assert.rejects(
    execFileAsync("node", [CLI, badPath], {
      env: { ...process.env, ESCROW_EVIDENCE_KEY: KEY },
    }),
    (err: unknown) => {
      const e = err as { code?: number; stdout?: string };
      assert.equal(e.code, 1);
      assert.match(e.stdout ?? "", /FAIL history\.chain/);
      assert.match(e.stdout ?? "", /VERDICT FAIL/);
      return true;
    },
  );

  await assert.rejects(
    execFileAsync("node", [CLI, join(dir, "missing.json")]),
    (err: unknown) => {
      assert.equal((err as { code?: number }).code, 2);
      return true;
    },
  );
});
