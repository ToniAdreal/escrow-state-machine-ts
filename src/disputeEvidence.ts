import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  Escrow,
  parseEscrowHistory,
  replay,
  verifyHistoryChain,
} from "./stateMachine.js";
import type {
  AuditKey,
  EscrowHistoryEntry,
  EscrowState,
} from "./stateMachine.js";
import {
  buildSettlementReport,
  parseSettlementReportJson,
  renderReportJson,
} from "./settlementReport.js";
import type {
  KeyedSettlementReportJson,
  PriorTrancheSettlement,
  SettlementReport,
  SettlementReportInputs,
} from "./settlementReport.js";
import type { FeeBreakdown } from "./feeCalculator.js";
import type { SettlementOutcome } from "./settlementReport.js";

/**
 * Dispute evidence bundles (backlog #1838).
 *
 * When a settlement is disputed, the three evidence faces this library
 * produces live in three places: the hash-chained audit history
 * (`verifyHistoryChain`), the settlement report (optionally MAC-sealed
 * by `renderReportJson`), and the webhook delivery receipts a sender
 * recorded for the settlement notification. `exportDisputeEvidence`
 * folds all three into one self-contained JSON package, and
 * `verifyDisputeEvidence` — plus the standalone
 * `scripts/verify-evidence.mjs` CLI built on it — lets a third party
 * re-check the package without trusting the exporter: every section
 * carries its own digest, the history chain is recomputed entry by
 * entry, the settlement figures are rebuilt from the history and
 * compared field by field, and every receipt must anchor to the same
 * terminal history entry the report summarizes.
 *
 * Honest limit: a bundle proves record integrity — that the history,
 * figures, and receipts in the package are mutually consistent and
 * unrewritten since export (in keyed mode, unrewritten by anyone
 * without the audit key). It does not prove off-chain facts: that a
 * referenced bank transfer really happened, or that a webhook
 * receiver acted on a delivery, stays outside the package.
 */

/** Delivery status a webhook receipt can carry in a bundle. */
export type DisputeWebhookReceiptStatus =
  | "delivered"
  | "pending"
  | "dead-lettered";

/**
 * Caller-supplied webhook delivery receipt for
 * {@link exportDisputeEvidence}. The exporter stamps the escrow id,
 * outcome, and terminal anchor from the settlement report onto each
 * receipt, so a receipt can never claim a different settlement than
 * the one the bundle summarizes.
 */
export interface DisputeWebhookReceiptInput {
  /**
   * The webhook `eventId` that was delivered. Defaults to the
   * deterministic id `buildSettlementWebhook` derives from the
   * report anchor (`settlement-<escrowId>-<terminalSeq>-<hash12>`);
   * pass it explicitly when the delivery used a custom id.
   */
  eventId?: string;
  /** Receiver endpoint the delivery was attempted against. */
  endpoint?: string;
  /** Final delivery status at export time. */
  status: DisputeWebhookReceiptStatus;
  /** Delivery attempts made (non-negative integer). */
  attempts: number;
  /** Last HTTP status observed, when the transport produced one. */
  httpStatus?: number;
  /** When the receipt was recorded (ISO-8601). */
  recordedAt?: string;
}

/** A webhook receipt as stored in a bundle, anchor fields stamped. */
export interface DisputeWebhookReceipt {
  eventId: string;
  escrowId: string;
  outcome: SettlementOutcome;
  terminalSeq: number;
  terminalHash: string;
  endpoint?: string;
  status: DisputeWebhookReceiptStatus;
  attempts: number;
  httpStatus?: number;
  recordedAt?: string;
}

/** Settlement inputs a bundle carries so a verifier can rebuild. */
export interface DisputeEvidenceSettlementInputs {
  deposit: FeeBreakdown;
  settlement?: SettlementReportInputs["settlement"];
  partialRelease?: SettlementReportInputs["partialRelease"];
  priorTrancheSettlements?: PriorTrancheSettlement[];
  currency?: string;
}

/** The settlement face of a bundle: rebuild inputs + report document. */
export interface DisputeEvidenceSettlement {
  inputs: DisputeEvidenceSettlementInputs;
  /** True when `reportDocument` is the keyed MAC envelope. */
  keyed: boolean;
  reportDocument: KeyedSettlementReportJson | SettlementReport;
}

/** Per-section digests plus the overall bundle digest. */
export interface DisputeEvidenceIntegrity {
  /** `hmac-sha256` in keyed mode, plain `sha256` otherwise. */
  algorithm: "sha256" | "hmac-sha256";
  sections: {
    header: string;
    history: string;
    settlement: string;
    receipts: string;
  };
  /** Digest over the four section digests and the algorithm tag. */
  digest: string;
  /** The audit-trail tip the bundle was exported at. */
  historyTip: { seq: number; hash: string };
  historyLength: number;
}

/** A self-contained dispute evidence package (plain JSON). */
export interface DisputeEvidenceBundle {
  v: 1;
  kind: "escrow-dispute-evidence";
  escrowId: string;
  finalState: EscrowState;
  exportedAt: string;
  exportedBy: string;
  exporterStatement: string;
  history: EscrowHistoryEntry[];
  settlement: DisputeEvidenceSettlement;
  webhookReceipts: DisputeWebhookReceipt[];
  integrity: DisputeEvidenceIntegrity;
}

/** Options for {@link exportDisputeEvidence}. Unknown keys throw. */
export interface ExportDisputeEvidenceOptions {
  /** Deposit breakdown the settlement report accounts for. */
  deposit: FeeBreakdown;
  /** Terminal settlement parameters (RELEASED branch). */
  settlement?: SettlementReportInputs["settlement"];
  /** Reported slice for a FUNDED escrow (partially-released). */
  partialRelease?: SettlementReportInputs["partialRelease"];
  /** Per-tranche parameters for terminal reports with tranches. */
  priorTrancheSettlements?: PriorTrancheSettlement[];
  /** ISO 4217 alpha-3 currency label, as on the report inputs. */
  currency?: string;
  /**
   * Audit key for a keyed history. When set, the report is sealed in
   * its keyed MAC envelope and every bundle digest is an HMAC under
   * the same key; the verifier must present the same key. Omit for
   * an unkeyed bundle (plain SHA-256 digests: tamper-evident against
   * accidental or unsophisticated edits, recomputable by a forger —
   * the settlement recomputation and history chain still bind the
   * figures to the trail).
   */
  auditKey?: AuditKey;
  /** Who exported the bundle (non-empty, at most 256 characters). */
  exportedBy: string;
  /** Export timestamp. Defaults to the real clock. */
  exportedAt?: Date | string;
  /**
   * Exporter's declaration recorded in the bundle. Defaults to the
   * integrity-only statement; a custom statement is carried verbatim
   * and covered by the header digest.
   */
  exporterStatement?: string;
  /** Webhook delivery receipts for this settlement. Default: none. */
  webhookReceipts?: DisputeWebhookReceiptInput[];
}

/** One named verification check inside a bundle verdict. */
export interface DisputeEvidenceCheck {
  id: string;
  ok: boolean;
  detail: string;
}

/** The full verdict of {@link verifyDisputeEvidence}. */
export interface DisputeEvidenceVerification {
  verdict: "PASS" | "FAIL";
  checks: DisputeEvidenceCheck[];
}

const DEFAULT_STATEMENT =
  "This bundle records the escrow audit history, settlement figures, and webhook delivery receipts as exported. Verification proves the records are mutually consistent and unrewritten since export; it does not prove off-chain facts such as bank transfers or receiver-side processing.";

const EXPORT_OPTION_FIELDS: ReadonlySet<string> = new Set([
  "deposit",
  "settlement",
  "partialRelease",
  "priorTrancheSettlements",
  "currency",
  "auditKey",
  "exportedBy",
  "exportedAt",
  "exporterStatement",
  "webhookReceipts",
]);

const RECEIPT_INPUT_FIELDS: ReadonlySet<string> = new Set([
  "eventId",
  "endpoint",
  "status",
  "attempts",
  "httpStatus",
  "recordedAt",
]);

const RECEIPT_STATUSES: ReadonlySet<string> = new Set([
  "delivered",
  "pending",
  "dead-lettered",
]);

const HEX64 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Canonical JSON: object keys sorted recursively, array order
 * preserved. Input is JSON-round-tripped first so explicit
 * `undefined` fields drop exactly as they do on the wire; a
 * non-finite number can never canonicalize and throws.
 */
function canonicalJson(value: unknown): string {
  const roundTripped: unknown = JSON.parse(JSON.stringify(value) ?? "null");
  const walk = (v: unknown): string => {
    if (v === null) return "null";
    if (typeof v === "number") {
      if (!Number.isFinite(v)) {
        throw new Error("cannot canonicalize a non-finite number");
      }
      return JSON.stringify(v);
    }
    if (typeof v === "string" || typeof v === "boolean") {
      return JSON.stringify(v);
    }
    if (Array.isArray(v)) return `[${v.map(walk).join(",")}]`;
    if (isRecord(v)) {
      const keys = Object.keys(v).sort();
      return `{${keys
        .map((k) => `${JSON.stringify(k)}:${walk(v[k])}`)
        .join(",")}}`;
    }
    throw new Error(`cannot canonicalize a non-JSON value of type ${typeof v}`);
  };
  return walk(roundTripped);
}

function sectionDigest(value: unknown, key: AuditKey | undefined): string {
  const canonical = canonicalJson(value);
  return key === undefined
    ? createHash("sha256").update(canonical, "utf8").digest("hex")
    : createHmac("sha256", key).update(canonical, "utf8").digest("hex");
}

function digestEqual(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || !HEX64.test(actual)) return false;
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(actual, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function headerSection(bundle: DisputeEvidenceBundle): unknown {
  return {
    v: bundle.v,
    kind: bundle.kind,
    escrowId: bundle.escrowId,
    finalState: bundle.finalState,
    exportedAt: bundle.exportedAt,
    exportedBy: bundle.exportedBy,
    exporterStatement: bundle.exporterStatement,
  };
}

function computeIntegrity(
  bundle: Omit<DisputeEvidenceBundle, "integrity">,
  key: AuditKey | undefined,
): DisputeEvidenceIntegrity {
  const algorithm = key === undefined ? "sha256" : "hmac-sha256";
  const sections = {
    header: sectionDigest(headerSection(bundle as DisputeEvidenceBundle), key),
    history: sectionDigest(bundle.history, key),
    settlement: sectionDigest(bundle.settlement, key),
    receipts: sectionDigest(bundle.webhookReceipts, key),
  };
  const digest = sectionDigest({ algorithm, sections }, key);
  const tip = bundle.history[bundle.history.length - 1]!;
  return {
    algorithm,
    sections,
    digest,
    historyTip: { seq: tip.seq, hash: tip.hash! },
    historyLength: bundle.history.length,
  };
}

function assertEvidenceKey(
  key: unknown,
  tag: string,
): asserts key is AuditKey {
  if (typeof key !== "string" && !Buffer.isBuffer(key)) {
    throw new Error(
      `${tag}: auditKey must be a non-empty string or Buffer, got ${typeof key}`,
    );
  }
  if (key.length === 0) {
    throw new Error(
      `${tag}: auditKey must not be empty (an empty key provides no MAC security)`,
    );
  }
}

function defaultReceiptEventId(report: SettlementReport): string {
  const eventId = `settlement-${report.escrowId}-${report.terminalSeq}-${report.terminalHash!.slice(0, 12)}`;
  if (eventId.length > 256) {
    throw new Error(
      `cannot export dispute evidence: derived webhook eventId for ${report.escrowId} is ${eventId.length} characters, over the 256-character limit — pass an explicit short receipt 'eventId'`,
    );
  }
  return eventId;
}

function validateReceiptInput(
  input: unknown,
  index: number,
): DisputeWebhookReceiptInput {
  const tag = `cannot export dispute evidence: webhookReceipts[${index}]`;
  if (!isRecord(input)) {
    throw new Error(`${tag} must be an object`);
  }
  for (const field of Object.keys(input)) {
    if (!RECEIPT_INPUT_FIELDS.has(field)) {
      throw new Error(`${tag}: unknown field ${JSON.stringify(field)}`);
    }
  }
  if (
    typeof input.status !== "string" ||
    !RECEIPT_STATUSES.has(input.status)
  ) {
    throw new Error(
      `${tag}: status must be one of "delivered", "pending", "dead-lettered"`,
    );
  }
  if (
    typeof input.attempts !== "number" ||
    !Number.isInteger(input.attempts) ||
    input.attempts < 0
  ) {
    throw new Error(`${tag}: attempts must be a non-negative integer`);
  }
  if (
    input.eventId !== undefined &&
    (typeof input.eventId !== "string" ||
      input.eventId.length === 0 ||
      input.eventId.length > 256)
  ) {
    throw new Error(
      `${tag}: eventId must be a non-empty string of at most 256 characters`,
    );
  }
  if (
    input.endpoint !== undefined &&
    (typeof input.endpoint !== "string" || input.endpoint.length === 0)
  ) {
    throw new Error(`${tag}: endpoint must be a non-empty string`);
  }
  if (input.httpStatus !== undefined) {
    if (
      typeof input.httpStatus !== "number" ||
      !Number.isInteger(input.httpStatus) ||
      input.httpStatus < 100 ||
      input.httpStatus > 599
    ) {
      throw new Error(`${tag}: httpStatus must be an integer in 100..599`);
    }
    const ok2xx = input.httpStatus >= 200 && input.httpStatus <= 299;
    if (input.status === "delivered" && !ok2xx) {
      throw new Error(
        `${tag}: a delivered receipt cannot carry non-2xx httpStatus ${input.httpStatus}`,
      );
    }
    if (input.status !== "delivered" && ok2xx) {
      throw new Error(
        `${tag}: a ${input.status} receipt cannot carry 2xx httpStatus ${input.httpStatus} (a 2xx response is a delivery)`,
      );
    }
  }
  if (
    input.recordedAt !== undefined &&
    (typeof input.recordedAt !== "string" ||
      Number.isNaN(Date.parse(input.recordedAt)))
  ) {
    throw new Error(`${tag}: recordedAt must be an ISO-8601 timestamp string`);
  }
  return input as unknown as DisputeWebhookReceiptInput;
}

/**
 * Export a dispute evidence bundle for an escrow: its hash-chained
 * history, the settlement report rebuilt from that history (sealed
 * in the keyed MAC envelope when `auditKey` is given), and the
 * caller's webhook delivery receipts, each section digested and the
 * whole package bound by an overall digest.
 *
 * The history must be non-empty and fully hash-chained (every live
 * `Escrow` history is), and the report must build cleanly from it —
 * a broken chain or an uncorroborated deposit throws from
 * `buildSettlementReport` before anything is exported, so a bundle
 * is never minted over evidence that already fails its own checks.
 * Pure: the escrow is only read.
 */
export function exportDisputeEvidence(
  escrow: Escrow,
  options: ExportDisputeEvidenceOptions,
): DisputeEvidenceBundle {
  if (!(escrow instanceof Escrow)) {
    throw new Error(
      `cannot export dispute evidence: escrow must be an Escrow instance, got ${escrow === null ? "null" : typeof escrow}`,
    );
  }
  if (!isRecord(options)) {
    throw new Error("cannot export dispute evidence: options must be an object");
  }
  for (const field of Object.keys(options)) {
    if (!EXPORT_OPTION_FIELDS.has(field)) {
      throw new Error(
        `cannot export dispute evidence: unknown option ${JSON.stringify(field)}`,
      );
    }
  }
  const key = options.auditKey;
  if (key !== undefined) assertEvidenceKey(key, "cannot export dispute evidence");
  if (
    typeof options.exportedBy !== "string" ||
    options.exportedBy.length === 0 ||
    options.exportedBy.length > 256
  ) {
    throw new Error(
      "cannot export dispute evidence: exportedBy must be a non-empty string of at most 256 characters",
    );
  }
  if (
    options.exporterStatement !== undefined &&
    (typeof options.exporterStatement !== "string" ||
      options.exporterStatement.length === 0)
  ) {
    throw new Error(
      "cannot export dispute evidence: exporterStatement must be a non-empty string",
    );
  }
  let exportedAt: string;
  if (options.exportedAt === undefined) {
    exportedAt = new Date().toISOString();
  } else if (options.exportedAt instanceof Date) {
    if (Number.isNaN(options.exportedAt.getTime())) {
      throw new Error(
        "cannot export dispute evidence: exportedAt must be a valid Date or ISO-8601 string",
      );
    }
    exportedAt = options.exportedAt.toISOString();
  } else if (
    typeof options.exportedAt === "string" &&
    !Number.isNaN(Date.parse(options.exportedAt))
  ) {
    exportedAt = new Date(options.exportedAt).toISOString();
  } else {
    throw new Error(
      "cannot export dispute evidence: exportedAt must be a valid Date or ISO-8601 string",
    );
  }

  const history: EscrowHistoryEntry[] = JSON.parse(
    JSON.stringify(escrow.history),
  ) as EscrowHistoryEntry[];
  if (history.length === 0) {
    throw new Error(
      `cannot export dispute evidence for ${escrow.id}: history is empty (nothing has been recorded to dispute)`,
    );
  }
  for (let i = 0; i < history.length; i++) {
    const entry = history[i]!;
    if (entry.hash === undefined || entry.prevHash === undefined) {
      throw new Error(
        `cannot export dispute evidence for ${escrow.id}: history[${i}] carries no hash-chain fields (dispute evidence requires a hash-chained history)`,
      );
    }
  }
  if (!verifyHistoryChain(history, key)) {
    throw new Error(
      `cannot export dispute evidence for ${escrow.id}: audit history hash chain is broken (an entry was tampered with, deleted, or reordered)`,
    );
  }

  const inputs: DisputeEvidenceSettlementInputs = {
    deposit: JSON.parse(JSON.stringify(options.deposit)) as FeeBreakdown,
    ...(options.settlement !== undefined
      ? { settlement: JSON.parse(JSON.stringify(options.settlement)) }
      : {}),
    ...(options.partialRelease !== undefined
      ? { partialRelease: JSON.parse(JSON.stringify(options.partialRelease)) }
      : {}),
    ...(options.priorTrancheSettlements !== undefined
      ? {
          priorTrancheSettlements: JSON.parse(
            JSON.stringify(options.priorTrancheSettlements),
          ),
        }
      : {}),
    ...(options.currency !== undefined ? { currency: options.currency } : {}),
  };
  const report = buildSettlementReport({
    escrowId: escrow.id,
    history,
    finalState: escrow.state,
    deposit: inputs.deposit,
    ...(inputs.settlement !== undefined ? { settlement: inputs.settlement } : {}),
    ...(inputs.partialRelease !== undefined
      ? { partialRelease: inputs.partialRelease }
      : {}),
    ...(inputs.priorTrancheSettlements !== undefined
      ? { priorTrancheSettlements: inputs.priorTrancheSettlements }
      : {}),
    ...(inputs.currency !== undefined ? { currency: inputs.currency } : {}),
    ...(key !== undefined ? { auditKey: key } : {}),
  });
  if (report.terminalSeq === undefined || report.terminalHash === undefined) {
    throw new Error(
      `cannot export dispute evidence for ${escrow.id}: settlement report carries no terminal anchor (a hash-chained history always anchors)`,
    );
  }
  const reportDocument = JSON.parse(
    renderReportJson(report, key !== undefined ? { auditKey: key } : undefined),
  ) as KeyedSettlementReportJson | SettlementReport;

  const receiptInputs = options.webhookReceipts ?? [];
  if (!Array.isArray(receiptInputs)) {
    throw new Error(
      "cannot export dispute evidence: webhookReceipts must be an array",
    );
  }
  const seenReceiptKeys = new Set<string>();
  const webhookReceipts: DisputeWebhookReceipt[] = receiptInputs.map(
    (raw, i) => {
      const input = validateReceiptInput(raw, i);
      const eventId = input.eventId ?? defaultReceiptEventId(report);
      const receiptKey = `${eventId}\n${input.endpoint ?? ""}`;
      if (seenReceiptKeys.has(receiptKey)) {
        throw new Error(
          `cannot export dispute evidence: webhookReceipts[${i}] duplicates eventId ${JSON.stringify(eventId)} for the same endpoint (one receipt per delivery pair)`,
        );
      }
      seenReceiptKeys.add(receiptKey);
      return {
        eventId,
        escrowId: escrow.id,
        outcome: report.outcome,
        terminalSeq: report.terminalSeq!,
        terminalHash: report.terminalHash!,
        ...(input.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
        status: input.status,
        attempts: input.attempts,
        ...(input.httpStatus !== undefined
          ? { httpStatus: input.httpStatus }
          : {}),
        ...(input.recordedAt !== undefined
          ? { recordedAt: input.recordedAt }
          : {}),
      };
    },
  );

  const core: Omit<DisputeEvidenceBundle, "integrity"> = {
    v: 1,
    kind: "escrow-dispute-evidence",
    escrowId: escrow.id,
    finalState: escrow.state,
    exportedAt,
    exportedBy: options.exportedBy,
    exporterStatement: options.exporterStatement ?? DEFAULT_STATEMENT,
    history,
    settlement: { inputs, keyed: key !== undefined, reportDocument },
    webhookReceipts,
  };
  return { ...core, integrity: computeIntegrity(core, key) };
}

/** Render a bundle as JSON text (the file the verifier CLI reads). */
export function renderDisputeEvidence(bundle: DisputeEvidenceBundle): string {
  assertBundleShape(bundle, "cannot render dispute evidence");
  return JSON.stringify(bundle);
}

/**
 * Parse a bundle back from JSON text. Structural validation only —
 * the digests and cross-checks are {@link verifyDisputeEvidence}'s
 * job, so a parsed bundle is not yet a trusted one.
 */
export function parseDisputeEvidence(text: string): DisputeEvidenceBundle {
  if (typeof text !== "string") {
    throw new Error("cannot parse dispute evidence: input must be a JSON string");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `cannot parse dispute evidence: invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  assertBundleShape(parsed, "cannot parse dispute evidence");
  return parsed;
}

const BUNDLE_FIELDS: ReadonlySet<string> = new Set([
  "v",
  "kind",
  "escrowId",
  "finalState",
  "exportedAt",
  "exportedBy",
  "exporterStatement",
  "history",
  "settlement",
  "webhookReceipts",
  "integrity",
]);

function assertBundleShape(
  value: unknown,
  tag: string,
): asserts value is DisputeEvidenceBundle {
  const fail = (reason: string): never => {
    throw new Error(`${tag}: ${reason}`);
  };
  if (!isRecord(value)) fail("bundle must be an object");
  const bundle = value as Record<string, unknown>;
  for (const field of BUNDLE_FIELDS) {
    if (!(field in bundle)) fail(`bundle is missing field ${JSON.stringify(field)}`);
  }
  for (const field of Object.keys(bundle)) {
    if (!BUNDLE_FIELDS.has(field)) {
      fail(`bundle has unknown field ${JSON.stringify(field)}`);
    }
  }
  if (bundle.v !== 1) fail(`unsupported bundle version ${JSON.stringify(bundle.v)}`);
  if (bundle.kind !== "escrow-dispute-evidence") {
    fail(`bundle kind must be "escrow-dispute-evidence"`);
  }
  if (typeof bundle.escrowId !== "string" || bundle.escrowId.length === 0) {
    fail("escrowId must be a non-empty string");
  }
  if (typeof bundle.finalState !== "string" || bundle.finalState.length === 0) {
    fail("finalState must be a non-empty string");
  }
  if (
    typeof bundle.exportedAt !== "string" ||
    Number.isNaN(Date.parse(bundle.exportedAt))
  ) {
    fail("exportedAt must be an ISO-8601 timestamp string");
  }
  if (typeof bundle.exportedBy !== "string" || bundle.exportedBy.length === 0) {
    fail("exportedBy must be a non-empty string");
  }
  if (
    typeof bundle.exporterStatement !== "string" ||
    bundle.exporterStatement.length === 0
  ) {
    fail("exporterStatement must be a non-empty string");
  }
  if (!Array.isArray(bundle.history) || bundle.history.length === 0) {
    fail("history must be a non-empty array");
  }
  if (!isRecord(bundle.settlement)) fail("settlement must be an object");
  const settlement = bundle.settlement as Record<string, unknown>;
  for (const field of ["inputs", "keyed", "reportDocument"]) {
    if (!(field in settlement)) fail(`settlement is missing field ${JSON.stringify(field)}`);
  }
  for (const field of Object.keys(settlement)) {
    if (!["inputs", "keyed", "reportDocument"].includes(field)) {
      fail(`settlement has unknown field ${JSON.stringify(field)}`);
    }
  }
  if (!isRecord(settlement.inputs)) fail("settlement.inputs must be an object");
  if (typeof settlement.keyed !== "boolean") fail("settlement.keyed must be a boolean");
  if (!Array.isArray(bundle.webhookReceipts)) {
    fail("webhookReceipts must be an array");
  }
  if (!isRecord(bundle.integrity)) fail("integrity must be an object");
  const integrity = bundle.integrity as Record<string, unknown>;
  for (const field of ["algorithm", "sections", "digest", "historyTip", "historyLength"]) {
    if (!(field in integrity)) fail(`integrity is missing field ${JSON.stringify(field)}`);
  }
  for (const field of Object.keys(integrity)) {
    if (!["algorithm", "sections", "digest", "historyTip", "historyLength"].includes(field)) {
      fail(`integrity has unknown field ${JSON.stringify(field)}`);
    }
  }
  if (integrity.algorithm !== "sha256" && integrity.algorithm !== "hmac-sha256") {
    fail(`integrity.algorithm must be "sha256" or "hmac-sha256"`);
  }
  if (!isRecord(integrity.sections)) fail("integrity.sections must be an object");
  for (const section of ["header", "history", "settlement", "receipts"]) {
    const digest = (integrity.sections as Record<string, unknown>)[section];
    if (typeof digest !== "string" || !HEX64.test(digest)) {
      fail(`integrity.sections.${section} must be a 64-character lowercase hex digest`);
    }
  }
  if (typeof integrity.digest !== "string" || !HEX64.test(integrity.digest)) {
    fail("integrity.digest must be a 64-character lowercase hex digest");
  }
  if (!isRecord(integrity.historyTip)) fail("integrity.historyTip must be an object");
  const tip = integrity.historyTip as Record<string, unknown>;
  if (
    typeof tip.seq !== "number" ||
    !Number.isInteger(tip.seq) ||
    tip.seq < 1 ||
    typeof tip.hash !== "string" ||
    !HEX64.test(tip.hash)
  ) {
    fail("integrity.historyTip must be { seq: positive integer, hash: 64-hex }");
  }
  if (
    typeof integrity.historyLength !== "number" ||
    !Number.isInteger(integrity.historyLength) ||
    integrity.historyLength < 1
  ) {
    fail("integrity.historyLength must be a positive integer");
  }
}

function firstDifferingField(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
): string | null {
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  for (const keyName of keys) {
    let expectedText: string;
    let actualText: string;
    try {
      expectedText = canonicalJson(expected[keyName] ?? null);
      actualText = canonicalJson(actual[keyName] ?? null);
    } catch {
      return keyName;
    }
    if (expectedText !== actualText) return keyName;
  }
  return null;
}

/**
 * Verify a dispute evidence bundle independently of its exporter.
 * Returns a per-check verdict instead of throwing on tampered
 * input: every check names the section (and, where applicable, the
 * history entry, report field, or receipt) that failed, so a
 * rejection points at the exact face that was rewritten. Only
 * caller configuration errors throw — an invalid `auditKey` value,
 * exactly as in `verifyHistoryChain`.
 *
 * Checks, in order: bundle shape; header digest; history chain
 * (structural parse plus per-entry hash recomputation, naming the
 * first broken entry); history digest; history state (replay ends
 * at `finalState`, tip and report anchor agree); settlement MAC
 * (keyed envelope under `auditKey`, plain form otherwise — the two
 * never accept each other); settlement recomputation (the report is
 * rebuilt from the bundled history and inputs and compared field by
 * field, so an arithmetic forgery fails even with recomputed
 * digests); settlement digest; receipt correspondence (every
 * receipt anchors to the report's terminal entry, statuses and
 * HTTP codes agree, no duplicate delivery pair); receipts digest;
 * and the overall bundle digest.
 */
export function verifyDisputeEvidence(
  bundle: unknown,
  opts?: { auditKey?: AuditKey },
): DisputeEvidenceVerification {
  if (opts !== undefined && !isRecord(opts)) {
    throw new Error("cannot verify dispute evidence: opts must be an object");
  }
  for (const field of Object.keys(opts ?? {})) {
    if (field !== "auditKey") {
      throw new Error(
        `cannot verify dispute evidence: unknown option ${JSON.stringify(field)}`,
      );
    }
  }
  const key = opts?.auditKey;
  if (key !== undefined) assertEvidenceKey(key, "cannot verify dispute evidence");

  const checks: DisputeEvidenceCheck[] = [];
  const add = (id: string, ok: boolean, detail: string): void => {
    checks.push({ id, ok, detail });
  };

  let shaped: DisputeEvidenceBundle;
  try {
    assertBundleShape(bundle, "invalid dispute evidence bundle");
    shaped = bundle;
    add("bundle.shape", true, "bundle carries exactly the v1 evidence fields");
  } catch (err) {
    add(
      "bundle.shape",
      false,
      err instanceof Error ? err.message : String(err),
    );
    return { verdict: "FAIL", checks };
  }

  const keyed = shaped.settlement.keyed;
  const algorithmMatches =
    shaped.integrity.algorithm === (keyed ? "hmac-sha256" : "sha256");
  const digestKey = keyed ? key : undefined;

  // Header digest.
  try {
    const expected = sectionDigest(headerSection(shaped), digestKey);
    add(
      "header.digest",
      algorithmMatches && digestEqual(expected, shaped.integrity.sections.header),
      algorithmMatches
        ? digestEqual(expected, shaped.integrity.sections.header)
          ? "header (exporter, timestamps, statement) matches its digest"
          : "header digest mismatch: exportedAt/exportedBy/exporterStatement or identity fields were rewritten"
        : `integrity.algorithm ${JSON.stringify(shaped.integrity.algorithm)} disagrees with settlement.keyed=${keyed}`,
    );
  } catch (err) {
    add("header.digest", false, err instanceof Error ? err.message : String(err));
  }

  // History chain: structural parse (names the first broken entry)
  // plus the boolean chain verdict over the parsed entries.
  let parsedHistory: EscrowHistoryEntry[] | null = null;
  try {
    parsedHistory = parseEscrowHistory(shaped.history, keyed ? key : undefined);
    const chainOk = verifyHistoryChain(parsedHistory, keyed ? key : undefined);
    const allChained = parsedHistory.every(
      (e) => e.hash !== undefined && e.prevHash !== undefined,
    );
    add(
      "history.chain",
      chainOk && allChained,
      chainOk && allChained
        ? `hash chain recomputes over all ${parsedHistory.length} entries`
        : "history is not fully hash-chained (hashless entries carry no tamper evidence)",
    );
  } catch (err) {
    add(
      "history.chain",
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  // History digest.
  try {
    const expected = sectionDigest(shaped.history, digestKey);
    add(
      "history.digest",
      digestEqual(expected, shaped.integrity.sections.history),
      digestEqual(expected, shaped.integrity.sections.history)
        ? "history section matches its digest"
        : "history digest mismatch: the audit history section was rewritten after export",
    );
  } catch (err) {
    add("history.digest", false, err instanceof Error ? err.message : String(err));
  }

  // History state: replay, tip, and length agree with the header.
  if (parsedHistory !== null) {
    try {
      const replayed = replay(parsedHistory, {
        ...(keyed && key !== undefined ? { auditKey: key } : {}),
      });
      const tip = parsedHistory[parsedHistory.length - 1]!;
      const tipOk =
        shaped.integrity.historyTip.seq === tip.seq &&
        shaped.integrity.historyTip.hash === tip.hash &&
        shaped.integrity.historyLength === parsedHistory.length;
      const stateOk = replayed === shaped.finalState;
      add(
        "history.state",
        stateOk && tipOk,
        stateOk && tipOk
          ? `replay ends at ${replayed}; tip seq ${tip.seq} matches the integrity anchor`
          : !stateOk
            ? `replay ends at ${replayed} but bundle finalState is ${shaped.finalState}`
            : `integrity historyTip/historyLength disagree with the history tip (seq ${tip.seq})`,
      );
    } catch (err) {
      add(
        "history.state",
        false,
        err instanceof Error ? err.message : String(err),
      );
    }
  } else {
    add("history.state", false, "not run: history failed to parse");
  }

  // Settlement MAC / plain-form parse.
  let bundledReport: SettlementReport | null = null;
  if (keyed && key === undefined) {
    add(
      "settlement.mac",
      false,
      "bundle is keyed (HMAC) but no auditKey was supplied to verify it",
    );
  } else if (!keyed && key !== undefined) {
    add(
      "settlement.mac",
      false,
      "bundle is unkeyed but an auditKey was supplied (keyed and unkeyed forms never accept each other)",
    );
  } else {
    try {
      bundledReport = parseSettlementReportJson(
        JSON.stringify(shaped.settlement.reportDocument),
        keyed ? { auditKey: key! } : undefined,
      );
      add(
        "settlement.mac",
        true,
        keyed
          ? "keyed report envelope MAC verifies under the audit key"
          : "plain report document parses (unkeyed bundle: integrity rests on recomputation and digests)",
      );
    } catch (err) {
      add(
        "settlement.mac",
        false,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // Settlement recomputation: rebuild from history + bundled inputs.
  if (parsedHistory !== null && bundledReport !== null) {
    try {
      const inputs = shaped.settlement.inputs;
      const rebuilt = buildSettlementReport({
        escrowId: shaped.escrowId,
        history: parsedHistory,
        finalState: shaped.finalState,
        deposit: inputs.deposit,
        ...(inputs.settlement !== undefined
          ? { settlement: inputs.settlement }
          : {}),
        ...(inputs.partialRelease !== undefined
          ? { partialRelease: inputs.partialRelease }
          : {}),
        ...(inputs.priorTrancheSettlements !== undefined
          ? { priorTrancheSettlements: inputs.priorTrancheSettlements }
          : {}),
        ...(inputs.currency !== undefined ? { currency: inputs.currency } : {}),
        ...(keyed && key !== undefined ? { auditKey: key } : {}),
      });
      const differing = firstDifferingField(
        rebuilt as unknown as Record<string, unknown>,
        bundledReport as unknown as Record<string, unknown>,
      );
      const anchorOk =
        bundledReport.terminalSeq === shaped.integrity.historyTip.seq &&
        bundledReport.terminalHash === shaped.integrity.historyTip.hash;
      add(
        "settlement.recompute",
        differing === null && anchorOk,
        differing === null && anchorOk
          ? "report rebuilt from the bundled history matches field for field; terminal anchor matches the history tip"
          : differing !== null
            ? `rebuilt report differs from the bundled report at field ${JSON.stringify(differing)} (settlement figures do not follow from the history)`
            : "report terminal anchor disagrees with the history tip",
      );
    } catch (err) {
      add(
        "settlement.recompute",
        false,
        err instanceof Error ? err.message : String(err),
      );
    }
  } else {
    add(
      "settlement.recompute",
      false,
      "not run: history or report document failed earlier checks",
    );
  }

  // Settlement digest.
  try {
    const expected = sectionDigest(shaped.settlement, digestKey);
    add(
      "settlement.digest",
      digestEqual(expected, shaped.integrity.sections.settlement),
      digestEqual(expected, shaped.integrity.sections.settlement)
        ? "settlement section matches its digest"
        : "settlement digest mismatch: report document or rebuild inputs were rewritten after export",
    );
  } catch (err) {
    add(
      "settlement.digest",
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  // Receipt correspondence.
  {
    const problems: string[] = [];
    const seen = new Set<string>();
    shaped.webhookReceipts.forEach((receipt, i) => {
      const tag = `webhookReceipts[${i}]`;
      if (!isRecord(receipt)) {
        problems.push(`${tag} must be an object`);
        return;
      }
      if (receipt.escrowId !== shaped.escrowId) {
        problems.push(
          `${tag}.escrowId ${JSON.stringify(receipt.escrowId)} does not match bundle escrowId ${JSON.stringify(shaped.escrowId)}`,
        );
      }
      if (bundledReport !== null) {
        if (receipt.outcome !== bundledReport.outcome) {
          problems.push(
            `${tag}.outcome ${JSON.stringify(receipt.outcome)} does not match report outcome ${JSON.stringify(bundledReport.outcome)}`,
          );
        }
        if (
          receipt.terminalSeq !== bundledReport.terminalSeq ||
          receipt.terminalHash !== bundledReport.terminalHash
        ) {
          problems.push(
            `${tag} anchor (seq ${receipt.terminalSeq}) does not match the report terminal anchor (seq ${bundledReport.terminalSeq})`,
          );
        }
      }
      if (
        typeof receipt.eventId !== "string" ||
        receipt.eventId.length === 0 ||
        receipt.eventId.length > 256
      ) {
        problems.push(`${tag}.eventId must be a non-empty string of at most 256 characters`);
      }
      if (
        typeof receipt.status !== "string" ||
        !RECEIPT_STATUSES.has(receipt.status)
      ) {
        problems.push(`${tag}.status ${JSON.stringify(receipt.status)} is not a known delivery status`);
      }
      if (
        typeof receipt.attempts !== "number" ||
        !Number.isInteger(receipt.attempts) ||
        receipt.attempts < 0
      ) {
        problems.push(`${tag}.attempts must be a non-negative integer`);
      }
      if (receipt.httpStatus !== undefined) {
        if (
          typeof receipt.httpStatus !== "number" ||
          !Number.isInteger(receipt.httpStatus) ||
          receipt.httpStatus < 100 ||
          receipt.httpStatus > 599
        ) {
          problems.push(`${tag}.httpStatus must be an integer in 100..599`);
        } else {
          const ok2xx = receipt.httpStatus >= 200 && receipt.httpStatus <= 299;
          if (receipt.status === "delivered" && !ok2xx) {
            problems.push(`${tag} claims delivered with non-2xx httpStatus ${receipt.httpStatus}`);
          }
          if (receipt.status !== "delivered" && ok2xx) {
            problems.push(`${tag} claims ${receipt.status} with 2xx httpStatus ${receipt.httpStatus}`);
          }
        }
      }
      const pairKey = `${String(receipt.eventId)}\n${String(receipt.endpoint ?? "")}`;
      if (seen.has(pairKey)) {
        problems.push(`${tag} duplicates an earlier receipt for the same (eventId, endpoint) pair`);
      }
      seen.add(pairKey);
    });
    add(
      "receipts.correspondence",
      problems.length === 0,
      problems.length === 0
        ? `all ${shaped.webhookReceipts.length} receipt(s) anchor to the report terminal entry with consistent statuses`
        : problems.join("; "),
    );
  }

  // Receipts digest.
  try {
    const expected = sectionDigest(shaped.webhookReceipts, digestKey);
    add(
      "receipts.digest",
      digestEqual(expected, shaped.integrity.sections.receipts),
      digestEqual(expected, shaped.integrity.sections.receipts)
        ? "receipts section matches its digest"
        : "receipts digest mismatch: webhook receipts were rewritten after export",
    );
  } catch (err) {
    add(
      "receipts.digest",
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  // Overall bundle digest over the section digests.
  try {
    const expected = sectionDigest(
      { algorithm: shaped.integrity.algorithm, sections: shaped.integrity.sections },
      digestKey,
    );
    add(
      "bundle.integrity",
      digestEqual(expected, shaped.integrity.digest),
      digestEqual(expected, shaped.integrity.digest)
        ? "overall digest binds the four section digests"
        : "overall digest mismatch: section digests or algorithm tag were rewritten",
    );
  } catch (err) {
    add(
      "bundle.integrity",
      false,
      err instanceof Error ? err.message : String(err),
    );
  }

  return {
    verdict: checks.every((c) => c.ok) ? "PASS" : "FAIL",
    checks,
  };
}
