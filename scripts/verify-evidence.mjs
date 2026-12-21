#!/usr/bin/env node
/**
 * Independent verifier for escrow dispute evidence bundles
 * (backlog #1838).
 *
 * Usage:
 *   node scripts/verify-evidence.mjs <bundle.json> [--key-env VAR]
 *
 * Reads a bundle produced by `exportDisputeEvidence` /
 * `renderDisputeEvidence`, recomputes the history hash chain,
 * verifies the settlement report MAC (keyed bundles), rebuilds the
 * settlement figures from the bundled history, and checks every
 * webhook receipt against the report's terminal anchor. Prints one
 * line per check plus a final verdict.
 *
 * Exit codes: 0 = verdict PASS, 1 = verdict FAIL (the bundle was
 * read but did not verify), 2 = usage or I/O error (no verdict).
 *
 * Keyed bundles need the audit key. It is read from an environment
 * variable — `ESCROW_EVIDENCE_KEY` by default, or the variable named
 * by `--key-env` — never from argv, so the secret does not land in
 * shell history or process listings. Unkeyed bundles verify without
 * one; supplying a key for an unkeyed bundle fails closed.
 *
 * Requires a prior `npm run build` (imports the built library from
 * ../dist). The verification itself is offline and read-only.
 */
import { readFile } from "node:fs/promises";
import { parseDisputeEvidence, verifyDisputeEvidence } from "../dist/src/index.js";

function usageError(message) {
  console.error(`verify-evidence: ${message}`);
  console.error("usage: node scripts/verify-evidence.mjs <bundle.json> [--key-env VAR]");
  process.exit(2);
}

const args = process.argv.slice(2);
let bundlePath = null;
let keyEnv = "ESCROW_EVIDENCE_KEY";
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--key-env") {
    const next = args[i + 1];
    if (next === undefined || next.length === 0) {
      usageError("--key-env needs an environment variable name");
    }
    keyEnv = next;
    i++;
  } else if (arg === "--help" || arg === "-h") {
    console.log("usage: node scripts/verify-evidence.mjs <bundle.json> [--key-env VAR]");
    console.log("exit 0 = PASS, 1 = FAIL, 2 = usage/IO error. Keyed bundles read the audit key from $ESCROW_EVIDENCE_KEY (or --key-env VAR).");
    process.exit(0);
  } else if (arg.startsWith("--")) {
    usageError(`unknown option ${JSON.stringify(arg)}`);
  } else if (bundlePath === null) {
    bundlePath = arg;
  } else {
    usageError(`unexpected extra argument ${JSON.stringify(arg)}`);
  }
}
if (bundlePath === null) usageError("missing <bundle.json> path");

let text;
try {
  text = await readFile(bundlePath, "utf8");
} catch (err) {
  console.error(`verify-evidence: cannot read ${bundlePath}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

let bundle;
try {
  bundle = parseDisputeEvidence(text);
} catch (err) {
  console.log(`FAIL bundle.shape ${err instanceof Error ? err.message : String(err)}`);
  console.log("VERDICT FAIL");
  process.exit(1);
}

const key = process.env[keyEnv];
let result;
try {
  result = verifyDisputeEvidence(bundle, key === undefined ? undefined : { auditKey: key });
} catch (err) {
  console.error(`verify-evidence: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

for (const check of result.checks) {
  console.log(`${check.ok ? "PASS" : "FAIL"} ${check.id} ${check.detail}`);
}
console.log(`VERDICT ${result.verdict}`);
process.exit(result.verdict === "PASS" ? 0 : 1);
