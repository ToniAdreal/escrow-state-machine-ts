import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  runDemo,
  DEMO_AGING_DISPUTED_DISPUTE_AT,
  DEMO_AGING_DISPUTED_FUND_AT,
  DEMO_AGING_DISPUTED_ID,
  DEMO_AGING_FRESH_FUND_AT,
  DEMO_AGING_FRESH_ID,
  DEMO_AGING_MID_FUND_AT,
  DEMO_AGING_MID_ID,
  DEMO_AGING_UNFUNDED_ID,
  DEMO_APPROVAL_LOG_CHECK_AT,
  DEMO_APPROVAL_LOG_ENTRIES,
  DEMO_APPROVAL_LOG_FIRST_AT,
  DEMO_APPROVAL_LOG_SECOND_AT,
  DEMO_APPROVAL_LOG_WINDOW_MS,
  DEMO_ARBITRATION_AT,
  DEMO_ARB_SPLIT_AT,
  DEMO_ARB_SPLIT_CREATOR_CENTS,
  DEMO_ARB_SPLIT_CREATOR_NET_CENTS,
  DEMO_ARB_SPLIT_ESCROW_ID,
  DEMO_ARB_SPLIT_FUND_AT,
  DEMO_ARB_SPLIT_GROSS_CENTS,
  DEMO_ARB_SPLIT_PRO_FEE_CENTS,
  DEMO_ARB_SPLIT_QUORUM_NOW_MS,
  DEMO_ARB_SPLIT_SPONSOR_CENTS,
  DEMO_ARB_SPLIT_SUBMIT_AT,
  DEMO_ARB_SPLIT_VERIFY_FAIL_AT,
  DEMO_AUDIT_KEY,
  DEMO_AUDIT_KEY_ESCROW_ID,
  DEMO_AUDIT_KEY_FUND_AT,
  DEMO_AUDIT_KEY_RELEASE_AT,
  DEMO_AUDIT_KEY_SUBMIT_AT,
  DEMO_AUDIT_KEY_SUBMIT_NOTE,
  DEMO_AUDIT_KEY_TAMPERED_NOTE,
  DEMO_AUDIT_KEY_VERIFY_AT,
  DEMO_AUDIT_KEY_VERIFY_EVIDENCE,
  DEMO_AUDIT_WRONG_KEY,
  DEMO_KEYED_BATCH_FUND_AT,
  DEMO_KEYED_BATCH_RELEASE_AT,
  DEMO_KEYED_BATCH_SUBMIT_AT,
  DEMO_KEYED_BATCH_UNKEYED_ESCROW_ID,
  DEMO_KEYED_BATCH_VERIFY_AT,
  DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID,
  DEMO_DEDUPE_CLEAR_EVENT_ID,
  DEMO_DEDUPE_CLEAR_START_MS,
  DEMO_DEDUPE_HAS_EVENT_ID,
  DEMO_DEPOSIT_CAP_ESCROW_ID,
  DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT,
  DEMO_DEPOSIT_CAP_LOCKED_TOTAL,
  DEMO_DEPOSIT_CAP_MAX,
  DEMO_DEPOSIT_CAP_OVERFUND_AMOUNT,
  DEMO_DEPOSIT_CAP_OVERFUND_ERROR,
  DEMO_DEPOSIT_CAP_TOPUP_AMOUNT,
  DEMO_DEDUPE_CAPACITY_EVENT_IDS,
  DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR,
  DEMO_DEDUPE_CAPACITY_MAX_ENTRIES,
  DEMO_DEDUPE_CAPACITY_START_MS,
  DEMO_DEDUPE_SIGNED_EVENT_IDS,
  DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR,
  DEMO_DEDUPE_SIGNED_SECRET,
  DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID,
  DEMO_DEDUPE_SNAPSHOT_ENTRIES,
  DEMO_DEDUPE_SNAPSHOT_EVENT_IDS,
  DEMO_DEDUPE_SNAPSHOT_START_MS,
  DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR,
  DEMO_DEDUPE_SNAPSHOT_UNSEEN_EVENT_ID,
  DEMO_DEDUPE_TTL_MS,
  DEMO_DISPUTE_APPROVAL_LOG_ENTRIES,
  DEMO_BATCH_WEBHOOK_AT,
  DEMO_BATCH_WEBHOOK_EVENT_IDS,
  DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID,
  DEMO_CLEAR_DEADLINE_CHECK_AT,
  DEMO_CLEAR_DEADLINE_DEADLINE,
  DEMO_CLEAR_DEADLINE_ESCROW_ID,
  DEMO_CLEAR_DEADLINE_FUND_AT,
  DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID,
  DEMO_CLEAR_DEADLINE_NO_DEADLINE_FUND_AT,
  DEMO_DEADLINE_STALE_DEADLINE,
  DEMO_DEADLINE_STALE_ESCROW_ID,
  DEMO_DEADLINE_STALE_FUND_AT,
  DEMO_DISPUTE_ESCROW_ID,
  DEMO_ESCROW_ID,
  DEMO_EXPECTED_SEQ_ESCROW_ID,
  DEMO_EXPECTED_SEQ_FUND_AT,
  DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR,
  DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR,
  DEMO_EXPECTED_SEQ_STALE_ERROR,
  DEMO_EXPECTED_SEQ_SUBMIT_AT,
  DEMO_EXPECTED_SEQ_VERIFY_AT,
  DEMO_EXPECTED_SEQ_VERIFY_EVIDENCE,
  DEMO_EXPIRABLE_DEADLINE,
  DEMO_EXPIRABLE_ESCROW_ID,
  DEMO_EXPIRABLE_FUND_AT,
  DEMO_FANOUT_AT,
  DEMO_FANOUT_ENDPOINTS,
  DEMO_FANOUT_EVENT_ID,
  DEMO_FANOUT_LIMIT_AT,
  DEMO_FANOUT_LIMIT_CAP,
  DEMO_FANOUT_LIMIT_CAP_ERROR,
  DEMO_FANOUT_LIMIT_DEADLINE_ERROR,
  DEMO_FANOUT_LIMIT_DEADLINE_MS,
  DEMO_FANOUT_LIMIT_EVENT_ID,
  DEMO_FANOUT_LIMIT_FAST_A_PATH,
  DEMO_FANOUT_LIMIT_FAST_B_PATH,
  DEMO_FANOUT_LIMIT_HANG_PATH,
  DEMO_FANOUT_LIMIT_TIMEOUT_MS,
  DEMO_FEE_CENTS_ADJUSTED_BASE_FEE,
  DEMO_FEE_CENTS_CAP_ESCROW_ID,
  DEMO_FEE_CENTS_CAP_MAX,
  DEMO_FEE_CENTS_CAP_OVERFUND_ERROR,
  DEMO_FEE_CENTS_DEPOSIT,
  DEMO_FEE_CENTS_INPUTS,
  DEMO_FEE_FRACTIONAL_ADJUSTED_BASE_FEE,
  DEMO_FEE_FRACTIONAL_CENTS_ADJUSTED_BASE_FEE,
  DEMO_FEE_FRACTIONAL_CENTS_DEPOSIT,
  DEMO_FEE_FRACTIONAL_CENTS_INPUTS,
  DEMO_FEE_FRACTIONAL_DEPOSIT,
  DEMO_FEE_FRACTIONAL_INPUTS,
  DEMO_FEE_GOLDEN_ADJUSTED_BASE_FEE,
  DEMO_FEE_GOLDEN_DEPOSIT,
  DEMO_FILTER_ANONYMOUS_FUND_AT,
  DEMO_FILTER_ANONYMOUS_ID,
  DEMO_FILTER_BOTH_FUND_AT,
  DEMO_FILTER_BOTH_ID,
  DEMO_FILTER_BOTH_SUBMIT_AT,
  DEMO_FILTER_SPONSOR_FUND_AT,
  DEMO_FILTER_SPONSOR_ID,
  DEMO_FILTER_TWICE_FUND_AT,
  DEMO_FILTER_TWICE_ID,
  DEMO_FILTER_TWICE_SUBMIT_AT,
  DEMO_FRESH_ESCROW_ID,
  DEMO_FRESH_FUND_AT,
  DEMO_MONEY_GUARD_ERROR,
  DEMO_MONEY_GUARD_ILLEGAL_AMOUNTS,
  DEMO_MONEY_GUARD_LEGAL_AMOUNTS,
  DEMO_ONERROR_ESCROW_ID,
  DEMO_ONERROR_EXPECTED_REPORTS,
  DEMO_ONERROR_FUND_AT,
  DEMO_ONERROR_INVALID_ERROR,
  DEMO_ONERROR_LISTENER_ERROR,
  DEMO_ONERROR_PROBE_ESCROW_ID,
  DEMO_ONERROR_SUBMIT_AT,
  DEMO_ONERROR_VERIFY_AT,
  DEMO_ONERROR_VERIFY_EVIDENCE,
  DEMO_OVERDUE_CHECK_AFTER_AT,
  DEMO_OVERDUE_CHECK_AT_DEADLINE,
  DEMO_OVERDUE_CHECK_BEFORE_AT,
  DEMO_OVERDUE_CHECK_DEADLINE,
  DEMO_OVERDUE_CHECK_ESCROW_ID,
  DEMO_OVERDUE_ONLY_DEADLINE,
  DEMO_OVERDUE_ONLY_ESCROW_ID,
  DEMO_OVERDUE_ONLY_SUBMIT_AT,
  DEMO_PARSED_HISTORY_TAMPER_ERROR,
  DEMO_PARSED_HISTORY_TAMPERED_NOTE,
  DEMO_PARSED_HISTORY_TAMPERED_SEQ,
  DEMO_PARTIAL_RELEASE_REPORT_FUND_AT,
  DEMO_PARTIAL_RELEASE_REPORT_ID,
  DEMO_PARTIAL_RELEASES_GUARD_FUND_AT,
  DEMO_PARTIAL_RELEASES_GUARD_ID,
  DEMO_PATROL_EXACT_ESCROW_ID,
  DEMO_PATROL_EXACT_FUND_AT,
  DEMO_PATROL_NO_HISTORY_ESCROW_ID,
  DEMO_PATROL_STALE_CONFIG_ERROR,
  DEMO_PATROL_STALE_ESCROW_ID,
  DEMO_PATROL_STALE_FUND_AT,
  DEMO_PATROL_TERMINAL_ESCROW_ID,
  DEMO_PATROL_TERMINAL_RELEASE_AT,
  DEMO_PATROL_UNMAPPED_ESCROW_ID,
  DEMO_PATROL_UNMAPPED_VERIFY_AT,
  DEMO_PENDING_ESCROW_ID,
  DEMO_PRO_FEE_BPS,
  DEMO_REPORT_DIFF_PRO_FEE_BPS,
  DEMO_QUORUM_APPROVAL_ATS,
  DEMO_QUORUM_EVIDENCE_FIRST_AT,
  DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE,
  DEMO_QUORUM_EVIDENCE_LOG_BEFORE,
  DEMO_QUORUM_EVIDENCE_REF,
  DEMO_QUORUM_EVIDENCE_SECOND_AT,
  DEMO_QUORUM_SIGNERS,
  DEMO_QUORUM_DIFF_APPROVAL_ATS,
  DEMO_QUORUM_DIFF_MAX_AGE_AFTER_MS,
  DEMO_QUORUM_DIFF_MAX_AGE_BEFORE_MS,
  DEMO_QUORUM_DIFF_SIGNERS_AFTER,
  DEMO_QUORUM_DIFF_SIGNERS_BEFORE,
  DEMO_QUORUM_DIFF_THRESHOLD_AFTER,
  DEMO_QUORUM_DIFF_THRESHOLD_BEFORE,
  DEMO_QUORUM_SIGNED_EXPIRED_ERROR,
  DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS,
  DEMO_QUORUM_SIGNED_EXPIRES_AT,
  DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR,
  DEMO_QUORUM_SIGNED_NO_KEY_ERROR,
  DEMO_QUORUM_SIGNED_SECRET,
  DEMO_QUORUM_SIGNED_WRONG_KEY_ERROR,
  DEMO_QUORUM_SIGNED_WRONG_SECRET,
  DEMO_QUORUM_THRESHOLD,
  DEMO_REVOKE_FIRST_AT,
  DEMO_REVOKE_LOG_AFTER_REVOKE,
  DEMO_REVOKE_LOG_FINAL,
  DEMO_REVOKE_NOT_APPROVED_ERROR,
  DEMO_ABORT_BACKOFF_MS,
  DEMO_ABORT_BACKOFF_URL,
  DEMO_ABORT_ERROR,
  DEMO_ABORT_PRE_URL,
  DEMO_REVOKE_REAPPROVE_AT,
  DEMO_REVOKE_SECOND_AT,
  DEMO_REVOKE_UNKNOWN_ERROR,
  DEMO_REVOKE_UNKNOWN_SIGNER,
  DEMO_REBUILT_DEADLINE,
  DEMO_REFUND_ARBITRATION_AT,
  DEMO_REFUND_ESCROW_ID,
  DEMO_REFUND_FUND_AT,
  DEMO_REFUND_QUORUM_NOW_MS,
  DEMO_REFUND_REF_GATE_DEFAULT_ESCROW_ID,
  DEMO_REFUND_REF_GATE_DISPUTE_AT,
  DEMO_REFUND_REF_GATE_ERROR,
  DEMO_REFUND_REF_GATE_ESCROW_ID,
  DEMO_REFUND_REF_GATE_FUND_AT,
  DEMO_REFUND_REF_GATE_REF,
  DEMO_REFUND_REF_GATE_REFUND_AT,
  DEMO_REFUND_SUBMIT_AT,
  DEMO_REFUND_VERIFY_FAIL_AT,
  DEMO_RECONCILE_EXPIRE_AT,
  DEMO_RECONCILE_FUND_AT,
  DEMO_RECONCILE_LEDGER_MISMATCH_AMOUNT,
  DEMO_RECONCILE_LEDGER_ONLY_AMOUNT,
  DEMO_RECONCILE_LEDGER_ONLY_ID,
  DEMO_RECONCILE_MATCHED_ID,
  DEMO_RECONCILE_MISMATCH_ID,
  DEMO_RECONCILE_RELEASE_AT,
  DEMO_RECONCILE_REPORT_ONLY_ID,
  DEMO_RECONCILE_SUBMIT_AT,
  DEMO_RECONCILE_VERIFY_PASS_AT,
  DEMO_REMAINING_VISITS_ESCROW_ID,
  DEMO_REMAINING_VISITS_FIRST_RELEASE_AT,
  DEMO_REMAINING_VISITS_FIRST_SUBMIT_AT,
  DEMO_REMAINING_VISITS_FUND_AT,
  DEMO_REMAINING_VISITS_SECOND_RELEASE_AT,
  DEMO_REMAINING_VISITS_SECOND_SUBMIT_AT,
  DEMO_SETTLEMENT_REF_GATE_DEFAULT_ESCROW_ID,
  DEMO_SETTLEMENT_REF_GATE_ERROR,
  DEMO_SETTLEMENT_REF_GATE_ESCROW_ID,
  DEMO_SETTLEMENT_REF_GATE_FUND_AT,
  DEMO_SETTLEMENT_REF_GATE_REF,
  DEMO_SETTLEMENT_REF_GATE_RELEASE_AT,
  DEMO_SETTLEMENT_REF_GATE_SUBMIT_AT,
  DEMO_SETTLEMENT_REF_GATE_VERIFY_AT,
  DEMO_SETTLEMENT_REF_GATE_VERIFY_EVIDENCE,
  DEMO_SETTLEMENT_REF_NO_MATCH,
  DEMO_SETTLEMENT_REF_OTHER,
  DEMO_SETTLEMENT_REF_OTHER_FUND_AT,
  DEMO_SETTLEMENT_REF_OTHER_ID,
  DEMO_SETTLEMENT_REF_OTHER_RELEASE_AT,
  DEMO_SETTLEMENT_REF_OTHER_SUBMIT_AT,
  DEMO_SETTLEMENT_REF_OTHER_VERIFY_PASS_AT,
  DEMO_SETTLEMENT_REF_SHARED_FUND_AT,
  DEMO_SETTLEMENT_REF_SHARED_ID,
  DEMO_SETTLEMENT_REF_SHARED_RELEASE_AT,
  DEMO_SETTLEMENT_REF_SHARED_SUBMIT_AT,
  DEMO_SETTLEMENT_REF_SHARED_VERIFY_PASS_AT,
  DEMO_UNRECONCILED_ARB_ID,
  DEMO_UNRECONCILED_REF_ID,
  DEMO_UNRECONCILED_REF_SETTLEMENT_REF,
  DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS,
  DEMO_VERIFIED_ARBITRATION_ATTEMPT_AT,
  DEMO_VERIFIED_ARBITRATION_ESCROW_ID,
  DEMO_VERIFIED_ARBITRATION_FUND_AT,
  DEMO_VERIFIED_ARBITRATION_NOTE,
  DEMO_VERIFIED_ARBITRATION_REJECTION,
  DEMO_VERIFIED_ARBITRATION_RELEASE_AT,
  DEMO_VERIFIED_ARBITRATION_SUBMIT_AT,
  DEMO_VERIFIED_ARBITRATION_VERIFY_FAIL_AT,
  DEMO_SNAPSHOT_DIFF_FUND_AT,
  DEMO_SNAPSHOT_DIFF_ID,
  DEMO_SNAPSHOT_DIFF_OTHER_ID,
  DEMO_SNAPSHOT_DIFF_SUBMIT_AT,
  DEMO_SUMMARY_DIFF_FUND_AT,
  DEMO_SUMMARY_DIFF_ID,
  DEMO_SUMMARY_DIFF_RELEASE_AT,
  DEMO_SUMMARY_DIFF_SUBMIT_AT,
  DEMO_SUMMARY_DIFF_VERIFY_PASS_AT,
  DEMO_OUTBOX_DEAD_LAST_ERROR,
  DEMO_OUTBOX_ENDPOINT,
  DEMO_OUTBOX_ERROR_MARKER,
  DEMO_OUTBOX_LONG_ERROR,
  DEMO_OUTBOX_MAX_ATTEMPTS,
  DEMO_OUTBOX_NOW,
  DEMO_OUTBOX_RECOVERED_AT,
  DEMO_OUTBOX_RECOVERED_EVENT_ID,
  DEMO_OUTBOX_REDRIVE_NOW,
  DEMO_OUTBOX_REDRIVE_PENDING_ERROR,
  DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID,
  DEMO_OUTBOX_RETRY_EVENT_ID,
  DEMO_OUTBOX_RETRY_NOW,
  DEMO_OUTBOX_SHORT_ERROR,
  DEMO_OUTBOX_TRUNCATION_EVENT_ID,
  DEMO_LIMITS_ACTOR_ERROR,
  DEMO_LIMITS_AT_LIMIT_ACTOR,
  DEMO_LIMITS_AT_LIMIT_ESCROW_ID,
  DEMO_LIMITS_AT_LIMIT_EVENT_ID,
  DEMO_LIMITS_AT_LIMIT_EVIDENCE,
  DEMO_LIMITS_AT_LIMIT_IDEMPOTENCY_KEY,
  DEMO_LIMITS_AT_LIMIT_NOTE,
  DEMO_LIMITS_AT_LIMIT_SETTLEMENT_REF,
  DEMO_LIMITS_ESCROW_ID,
  DEMO_LIMITS_ESCROW_ID_ERROR,
  DEMO_LIMITS_EVENT_ID_ERROR,
  DEMO_LIMITS_EVIDENCE_ERROR,
  DEMO_LIMITS_FUND_AMOUNT,
  DEMO_LIMITS_FUND_AT,
  DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR,
  DEMO_LIMITS_NOTE_ERROR,
  DEMO_LIMITS_OVERLONG_ACTOR,
  DEMO_LIMITS_OVERLONG_ESCROW_ID,
  DEMO_LIMITS_OVERLONG_EVENT_ID,
  DEMO_LIMITS_OVERLONG_EVIDENCE,
  DEMO_LIMITS_OVERLONG_IDEMPOTENCY_KEY,
  DEMO_LIMITS_OVERLONG_NOTE,
  DEMO_LIMITS_OVERLONG_SETTLEMENT_REF,
  DEMO_LIMITS_QUORUM_AT,
  DEMO_LIMITS_REF_ESCROW_ID,
  DEMO_LIMITS_SETTLEMENT_REF_ERROR,
  DEMO_LOCKED_BALANCE_ESCROW_ID,
  DEMO_RETRY_AFTER_DELIVERY_HINT,
  DEMO_RETRY_AFTER_DELIVERY_HINT_MS,
  DEMO_RETRY_AFTER_DELIVERY_SCRIPTED_STATUSES,
  DEMO_RETRY_AFTER_DELIVERY_URL,
  DEMO_RECORDED_SLEEP_BACKOFF_MS,
  DEMO_RECORDED_SLEEP_DELIVERY_URL,
  DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS,
  DEMO_RECORDED_SLEEP_RETRY_AFTER,
  DEMO_RECORDED_SLEEP_RETRY_AFTER_MS,
  DEMO_RECORDED_SLEEP_SCRIPTED_STATUSES,
  DEMO_RETRY_AFTER_NOW_MS,
  DEMO_ROLE_POLICY,
  DEMO_ROLE_POLICY_ARBITRATE_AT,
  DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID,
  DEMO_ROLE_POLICY_DISPUTE_AT,
  DEMO_ROLE_POLICY_ESCROW_ID,
  DEMO_ROLE_POLICY_FUND_AMOUNT,
  DEMO_ROLE_POLICY_FUND_AT,
  DEMO_ROLE_POLICY_SUBMIT_AT,
  DEMO_ROLE_POLICY_VERIFY_AT,
  DEMO_SETTLEMENT_POSITION_FUND_AMOUNT,
  DEMO_SETTLEMENT_POSITION_FUND_AT,
  DEMO_SETTLEMENT_POSITION_FUNDED_ID,
  DEMO_SETTLEMENT_POSITION_PARTIAL_AMOUNT,
  DEMO_SETTLEMENT_POSITION_PARTIAL_AT,
  DEMO_SETTLEMENT_POSITION_PARTIAL_ID,
  DEMO_SETTLEMENT_POSITION_RELEASE_AT,
  DEMO_SETTLEMENT_POSITION_RELEASED_ID,
  DEMO_REPORTS_NDJSON_AUDIT_KEY,
  DEMO_REPORTS_NDJSON_PARTIAL_RELEASED,
  DEMO_REPORTS_NDJSON_TAMPERED_ERROR,
  DEMO_ARBITRATION_SPLIT_INPUTS,
  DEMO_MINOR_UNIT_CONVERSION_VECTORS,
  DEMO_PARTIAL_RELEASES_CENTS_INPUTS,
  DEMO_BATCH_TOTALS_INPUTS,
  DEMO_UNSPECIFIED_CURRENCY_INPUTS,
  DEMO_SINGLE_DELIVERY_SCRIPTED_STATUSES,
  DEMO_SINGLE_DELIVERY_URL,
  DEMO_EVENT_ID_HEADER_FANOUT_AT,
  DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID,
  DEMO_EVENT_ID_HEADER_FANOUT_PATHS,
  DEMO_EVENT_ID_HEADER_RETRY_PATH,
  DEMO_EVENT_ID_HEADER_RETRY_STATUSES,
  DEMO_IDEMPOTENCY_HEADER_RETRY_PATH,
  DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES,
  DEMO_JITTER_BACKOFF_MS,
  DEMO_JITTER_EXACT_PATH,
  DEMO_JITTER_MS,
  DEMO_JITTER_PATH,
  DEMO_JITTER_RETRIES,
  DEMO_JITTER_SCRIPTED_STATUSES,
  DEMO_JITTER_TIMEOUT_MS,
  DEMO_SCHED_DUE_NOW_DEADLINE,
  DEMO_SCHED_DUE_NOW_FUND_AT,
  DEMO_SCHED_DUE_NOW_ID,
  DEMO_SCHED_EARLIEST_DEADLINE,
  DEMO_SCHED_EARLIEST_FUND_AT,
  DEMO_SCHED_EARLIEST_ID,
  DEMO_SCHED_LATER_DEADLINE,
  DEMO_SCHED_LATER_FUND_AT,
  DEMO_SCHED_LATER_ID,
  DEMO_SCHED_NO_DEADLINE_FUND_AT,
  DEMO_SCHED_NO_DEADLINE_ID,
  DEMO_SCHED_OVERDUE_DEADLINE,
  DEMO_SCHED_OVERDUE_FUND_AT,
  DEMO_SCHED_OVERDUE_ID,
  DEMO_SCHED_TERMINAL_DEADLINE,
  DEMO_SCHED_TERMINAL_FUND_AT,
  DEMO_SCHED_TERMINAL_ID,
  DEMO_SCHED_TERMINAL_RELEASE_AT,
  DEMO_SCHED_TERMINAL_SUBMIT_AT,
  DEMO_SCHED_TERMINAL_VERIFY_AT,
  DEMO_SCHED_TIE_DEADLINE,
  DEMO_SCHED_TIE_FUND_AT,
  DEMO_SCHED_TIE_ID,
  DEMO_SNAPSHOT_SERIALIZED_BYTES,
  DEMO_STALE_DAY_MS,
  DEMO_STALE_DEADLINE,
  DEMO_STALE_ESCROW_ID,
  DEMO_STALE_FUND_AT,
  DEMO_STALE_MAX_AGE_MS,
  DEMO_STALE_NOW,
  DEMO_STATE_AT_AFTER_RELEASE,
  DEMO_STATE_AT_BEFORE_FUND,
  DEMO_STATE_AT_ESCROW_ID,
  DEMO_STATE_AT_FUND_AT,
  DEMO_STATE_AT_INVALID_TIME,
  DEMO_STATE_AT_INVALID_TIME_ERROR,
  DEMO_STATE_AT_MID_MILESTONE,
  DEMO_STATE_AT_PARTIAL_RELEASE_AMOUNT,
  DEMO_STATE_AT_PARTIAL_RELEASE_AT,
  DEMO_STATE_AT_SUBMIT_AT,
  DEMO_SUBSCRIBE_ESCROW_ID,
  DEMO_SUBSCRIBE_FUND_AT,
  DEMO_SUBSCRIBE_SUBMIT_AT,
  DEMO_SUBSCRIBE_VERIFY_AT,
  DEMO_SUBSCRIBE_VERIFY_EVIDENCE,
  DEMO_TIMEOUT_DELIVERY_ERROR,
  DEMO_TIMEOUT_GENEROUS_MS,
  DEMO_TIMEOUT_INVALID_ERROR,
  DEMO_TIMEOUT_MS,
  DEMO_TIMEOUT_OK_URL,
  DEMO_TIMEOUT_TIMED_OUT_ERROR,
  DEMO_TIMEOUT_URL,
  DEMO_TOPUP_DEPOSIT,
  DEMO_TOPUP_ESCROW_ID,
  DEMO_TOPUP_NET,
  DEMO_TOPUP_PRO_FEE,
  DEMO_TRANSITION_TABLE_EDGE_COUNT,
  DEMO_TRANSITION_TABLE_JSON_BYTES,
  DEMO_UNEXPIRABLE_DEADLINE,
  DEMO_UNEXPIRABLE_DISPUTE_AT,
  DEMO_UNEXPIRABLE_ESCROW_ID,
  DEMO_VERIFY_EVIDENCE_DEFAULT_ESCROW_ID,
  DEMO_VERIFY_EVIDENCE_ERROR,
  DEMO_VERIFY_EVIDENCE_ESCROW_ID,
  DEMO_VERIFY_EVIDENCE_FUND_AT,
  DEMO_VERIFY_EVIDENCE_REF,
  DEMO_VERIFY_EVIDENCE_SUBMIT_AT,
  DEMO_VERIFY_EVIDENCE_VERIFY_AT,
  DEMO_VISIT_BUDGET_CAP,
  DEMO_VISIT_BUDGET_DEFAULT_ESCROW_ID,
  DEMO_VISIT_BUDGET_DEFAULT_HISTORY_LENGTH,
  DEMO_VISIT_BUDGET_DEFAULT_LOCKED_TOTAL,
  DEMO_VISIT_BUDGET_DEFAULT_VISITS,
  DEMO_VISIT_BUDGET_ERROR,
  DEMO_VISIT_BUDGET_ESCROW_ID,
  DEMO_VISIT_BUDGET_FUND_AMOUNT,
  DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS,
  DEMO_VISIT_BUDGET_TRANCHE,
  DEMO_WEBHOOK_AT,
  DEMO_WEBHOOK_ED25519_EVENT_ID,
  DEMO_WEBHOOK_ED25519_KEY_ID,
  DEMO_WEBHOOK_ED25519_NOW,
  DEMO_WEBHOOK_ED25519_SEED,
  DEMO_WEBHOOK_EVENT_ID,
  DEMO_WEBHOOK_FRESHNESS_BOUNDARY_NOW_MS,
  DEMO_WEBHOOK_FRESHNESS_EXPIRED_NOW_MS,
  DEMO_WEBHOOK_FRESHNESS_FUTURE_NOW_MS,
  DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS,
  DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS,
  DEMO_WEBHOOK_FRESHNESS_WITHIN_NOW_MS,
  DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR,
  DEMO_WARN_BEYOND_DEADLINE,
  DEMO_WARN_BEYOND_FUND_AT,
  DEMO_WARN_BEYOND_ID,
  DEMO_WARN_DUE_NOW_DEADLINE,
  DEMO_WARN_DUE_NOW_FUND_AT,
  DEMO_WARN_DUE_NOW_ID,
  DEMO_WARN_EDGE_DEADLINE,
  DEMO_WARN_EDGE_FUND_AT,
  DEMO_WARN_EDGE_ID,
  DEMO_WARN_IN_WINDOW_DEADLINE,
  DEMO_WARN_IN_WINDOW_FUND_AT,
  DEMO_WARN_IN_WINDOW_ID,
  DEMO_WARN_NO_DEADLINE_FUND_AT,
  DEMO_WARN_NO_DEADLINE_ID,
  DEMO_WARN_OVERDUE_DEADLINE,
  DEMO_WARN_OVERDUE_FUND_AT,
  DEMO_WARN_OVERDUE_ID,
  DEMO_WARN_TERMINAL_DEADLINE,
  DEMO_WARN_TERMINAL_FUND_AT,
  DEMO_WARN_TERMINAL_ID,
  DEMO_WARN_TERMINAL_RELEASE_AT,
  DEMO_WARN_TERMINAL_SUBMIT_AT,
  DEMO_WARN_TERMINAL_VERIFY_AT,
  DEMO_WARN_WINDOW_MS,
  DEMO_WEBHOOK_ROTATION_NEW_SECRET,
  DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET,
  DEMO_WEBHOOK_SECRET,
  DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
  DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS,
  DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS,
  DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS,
  DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS,
  DEMO_WEBHOOK_STRICT_STALE_NOW_MS,
  DEMO_WEBHOOK_STRICT_WITHIN_FUTURE_SKEW_NOW_MS,
} from "../src/demo.js";
import {
  Escrow,
  GENESIS_PREV_HASH,
  MAX_OUTBOX_ERROR_LENGTH,
  STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
  SettlementEventDedupe,
  allowedEvents,
  approvalStatement,
  assertNonNegativeMoney,
  buildSettlementReport,
  buildSettlementWebhook,
  createQuorum,
  deliverSettlementWebhook,
  deliverSettlementWebhookToMany,
  depositAmountFromHistory,
  diffSettlementReportsSummaries,
  dispatchArbitration,
  historyFromNdjson,
  historyToNdjson,
  isOverdue,
  lockedBalanceFromHistory,
  parseEscrowHistory,
  parseRetryAfter,
  parseSettlementReportCsv,
  parseSettlementReportJson,
  parseSettlementReportsSummaryCsv,
  parseSettlementReportsSummaryJson,
  releasedAmountFromHistory,
  renderReportCsv,
  renderReportJson,
  renderSettlementReportsSummary,
  renderSettlementReportsSummaryCsv,
  renderSettlementReportsSummaryJson,
  restoreQuorum,
  restoreSignedQuorumSnapshot,
  settleArbitrationSplitCents,
  settlePartialReleaseCents,
  settlePartialReleases,
  settleRefundCents,
  settleRelease,
  settleReleaseCents,
  stateAtFromHistory,
  stateDiagram,
  transitionTable,
  UNSPECIFIED_SETTLEMENT_CURRENCY,
  transitionTableJson,
  verifyHistoryChain,
  verifySettlementWebhook,
  verifySettlementWebhookStrict,
} from "../src/index.js";
import { readmeDiagramInSync } from "../src/diagram.js";

const repoRoot = path.dirname(
  path.dirname(path.dirname(fileURLToPath(import.meta.url))),
); // dist/test/*.test.js -> repo root

test("demo runs the full CREATED -> RELEASED chain in-process without throwing", async () => {
  const { escrow, report } = await runDemo();

  assert.equal(escrow.id, DEMO_ESCROW_ID);
  assert.equal(escrow.state, "RELEASED");
  assert.equal(escrow.isTerminal, true);
  // FUND -> SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE (4 dispatches)
  assert.equal(escrow.history.length, 4);
  assert.deepEqual(
    escrow.history.map((h) => [h.event, h.from, h.to]),
    [
      ["FUND", "CREATED", "FUNDED"],
      ["SUBMIT_MILESTONE", "FUNDED", "MILESTONE_SUBMITTED"],
      ["VERIFY_PASS", "MILESTONE_SUBMITTED", "VERIFIED"],
      ["RELEASE", "VERIFIED", "RELEASED"],
    ],
  );
  assert.equal(report.outcome, "released");
});

test("demo settlement numbers are self-consistent with the golden deposit", async () => {
  const { report } = await runDemo();

  // Golden vector: deposit 10,630; 5% pro fee -> platform 531.50,
  // creator 10,098.50, referrer 0, sponsor -10,630.
  assert.equal(report.deposit.deposit, 10630);
  assert.ok(report.balanced);
  assert.equal(report.totalInflow, 10630);
  assert.equal(report.totalOutflow, 10630);
  // Conservation: deposit in = money out, so every party's net sums to 0.
  const netSum = report.parties.reduce((sum, p) => sum + p.net, 0);
  assert.equal(Math.round(netSum * 100) / 100, 0);
  const byParty = Object.fromEntries(report.parties.map((p) => [p.party, p.net]));
  assert.deepEqual(byParty, {
    sponsor: -10630,
    creator: 10098.5,
    platform: 531.5,
    referrer: 0,
  });
});

test("demo verifies the main history's hash chain and detects a tampered FUND amount on a detached copy", async () => {
  const { escrow, historyChainVerified, tamperedChainVerified, tamperedFundAmount } =
    await runDemo();

  // The intact chain passes, both as reported by the demo and on an
  // independent re-verification of the escrow's own history.
  assert.equal(historyChainVerified, true);
  assert.equal(verifyHistoryChain(escrow.history), true);
  // The tampered copy is the golden FUND amount altered by exactly 1,
  // and its stored hash no longer recomputes — verdict false.
  assert.equal(tamperedFundAmount, 10631);
  assert.equal(tamperedChainVerified, false);
  // Independent cross-check: rebuilding the tamper by hand from the
  // demo's history yields the same false verdict, while the escrow's
  // own FUND amount is untouched at the golden 10630.
  const handTampered = escrow.history.map((entry) => ({ ...entry }));
  const fund = handTampered.find((entry) => entry.event === "FUND");
  assert.ok(fund !== undefined && fund.amount !== undefined);
  fund.amount += 1;
  assert.equal(fund.amount, tamperedFundAmount);
  assert.equal(verifyHistoryChain(handTampered), false);
  assert.equal(
    escrow.history.find((entry) => entry.event === "FUND")?.amount,
    10630,
  );
});

test("demo lines print the audit hash chain section between the settlement report and the webhook", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(text, /Audit hash chain \(verifyHistoryChain on the main escrow history\):/);
  assert.ok(
    text.includes(
      "  intact history: verifyHistoryChain: true (4 entries, genesis-linked, every hash recomputes)",
    ),
  );
  assert.ok(
    text.includes(
      "  tampered copy: FUND amount 10630 -> 10631 — verifyHistoryChain: false (tamper detected: the stored hash no longer recomputes)",
    ),
  );
  assert.ok(
    text.includes(
      "  original history after the tamper check: verifyHistoryChain: true (detached copy — the escrow's own history is untouched)",
    ),
  );
  // Position: the chain verdicts describe the history whose settlement
  // report was just printed, and precede the webhook built from it.
  const reportAt = text.indexOf("Settlement report:");
  const chainAt = text.indexOf("Audit hash chain (verifyHistoryChain");
  const webhookAt = text.indexOf("Settlement webhook (signed");
  assert.ok(reportAt < chainAt && chainAt < webhookAt);
});

test("demo lines print the settlement report as CSV between the text report and the audit hash chain", async () => {
  const { reportCsv, lines } = await runDemo();
  const text = lines.join("\n");

  // The CSV is the same released report, not a second report: header,
  // one row per party in fixed order, and a TOTAL row summing them.
  assert.equal(
    reportCsv,
    [
      "escrowId,outcome,currency,settlementRef,refundRef,role,inflow,outflow,net",
      "DEMO-ESC-001,released,,,,sponsor,0.00,10630.00,-10630.00",
      "DEMO-ESC-001,released,,,,creator,10098.50,0.00,10098.50",
      "DEMO-ESC-001,released,,,,platform,531.50,0.00,531.50",
      "DEMO-ESC-001,released,,,,referrer,0.00,0.00,0.00",
      "DEMO-ESC-001,released,,,,TOTAL,10630.00,10630.00,0.00",
    ].join("\n"),
  );
  assert.match(
    text,
    /Settlement report as CSV \(renderReportCsv — the same released report, for bookkeeping imports\):/,
  );
  assert.ok(text.includes("  DEMO-ESC-001,released,,,,creator,10098.50,0.00,10098.50"));
  assert.ok(text.includes("  DEMO-ESC-001,released,,,,TOTAL,10630.00,10630.00,0.00"));
  assert.ok(
    text.includes(
      "  TOTAL row check: inflow 10630.00 = report totalInflow 10630.00, outflow 10630.00 = report totalOutflow 10630.00, net 0.00 = party nets sum 0.00",
    ),
  );
  // Position: the CSV follows the prose report and precedes the hash
  // chain that verifies the history the report was derived from.
  const reportAt = text.indexOf("Settlement report:");
  const csvAt = text.indexOf("Settlement report as CSV (renderReportCsv");
  const chainAt = text.indexOf("Audit hash chain (verifyHistoryChain");
  assert.ok(reportAt < csvAt && csvAt < chainAt);
});

test("demo settlement CSV section is deterministic: two runs print the identical CSV", async () => {
  const a = await runDemo();
  const b = await runDemo();

  assert.equal(a.reportCsv, b.reportCsv);
  assert.deepEqual(
    a.lines.slice(
      a.lines.indexOf(
        "Settlement report as CSV (renderReportCsv — the same released report, for bookkeeping imports):",
      ),
      a.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
    b.lines.slice(
      b.lines.indexOf(
        "Settlement report as CSV (renderReportCsv — the same released report, for bookkeeping imports):",
      ),
      b.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
  );
});

test("demo lines print the settlement report as JSON between the CSV section and the audit hash chain", async () => {
  const { report, reportJson, lines } = await runDemo();
  const text = lines.join("\n");

  // The JSON is the same released report, not a second report: exactly
  // JSON.stringify of the report, with amounts as numbers — the CSV's
  // two-decimal strings ("10098.50") must not appear as JSON values.
  assert.equal(reportJson, JSON.stringify(report));
  const parsed = JSON.parse(reportJson) as {
    escrowId: string;
    outcome: string;
    deposit: { deposit: number };
    parties: Array<{ party: string; net: number }>;
    totalInflow: number;
  };
  assert.equal(parsed.escrowId, "DEMO-ESC-001");
  assert.equal(parsed.outcome, "released");
  assert.equal(typeof parsed.deposit.deposit, "number");
  assert.equal(parsed.deposit.deposit, 10630);
  assert.equal(parsed.parties[1]!.party, "creator");
  assert.equal(parsed.parties[1]!.net, 10098.5);
  assert.equal(typeof parsed.parties[1]!.net, "number");
  assert.equal(parsed.totalInflow, 10630);
  assert.match(
    text,
    /Settlement report as JSON \(renderReportJson — the same released report, for APIs and storage\):/,
  );
  assert.ok(text.includes('  {"escrowId":"DEMO-ESC-001"'));
  assert.ok(text.includes('"net":10098.5'));
  assert.ok(
    text.includes(
      "  amounts are JSON numbers, not CSV strings: deposit 10630, totalInflow 10630",
    ),
  );
  assert.ok(
    text.includes(
      '  illegal report rejected: totalInflow Infinity -> "cannot render settlement report as JSON: totalInflow must be a finite number"',
    ),
  );
  // Position: the JSON follows the CSV and precedes the hash chain
  // that verifies the history the report was derived from.
  const csvAt = text.indexOf("Settlement report as CSV (renderReportCsv");
  const jsonAt = text.indexOf("Settlement report as JSON (renderReportJson");
  const chainAt = text.indexOf("Audit hash chain (verifyHistoryChain");
  assert.ok(csvAt < jsonAt && jsonAt < chainAt);
});

test("demo settlement JSON section is deterministic: two runs print the identical JSON", async () => {
  const a = await runDemo();
  const b = await runDemo();

  assert.equal(a.reportJson, b.reportJson);
  assert.deepEqual(
    a.lines.slice(
      a.lines.indexOf(
        "Settlement report as JSON (renderReportJson — the same released report, for APIs and storage):",
      ),
      a.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
    b.lines.slice(
      b.lines.indexOf(
        "Settlement report as JSON (renderReportJson — the same released report, for APIs and storage):",
      ),
      b.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
  );
});

test("demo imports the settlement report JSON back between the JSON section and the audit hash chain", async () => {
  const { report, reportJson, reportJsonImported, reportJsonDamagedError, lines } =
    await runDemo();
  const text = lines.join("\n");

  // The import is the inverse of the export above: the same released
  // report, not a second report — deep-equal and re-rendering
  // byte-identically, as an independent object graph.
  assert.deepEqual(reportJsonImported, report);
  assert.equal(renderReportJson(reportJsonImported), reportJson);
  assert.notEqual(reportJsonImported, report);
  assert.notEqual(reportJsonImported.parties[1], report.parties[1]);
  reportJsonImported.parties[1]!.inflow = -1;
  assert.equal(report.parties[1]!.inflow, 10098.5);
  // The damaged copy (parties field missing) is rejected verbatim.
  assert.equal(
    reportJsonDamagedError,
    "cannot parse settlement report JSON: parties must be a non-empty array",
  );
  // An independent re-parse of the same text agrees with the demo.
  assert.deepEqual(parseSettlementReportJson(reportJson), report);
  assert.match(
    text,
    /Settlement report as JSON, imported back \(parseSettlementReportJson — the same released report, read back from storage\):/,
  );
  assert.ok(
    text.includes(
      "  round-trip: parseSettlementReportJson(reportJson) deep-equals the report and re-renders byte-identically (escrowId DEMO-ESC-001, outcome released)",
    ),
  );
  assert.ok(
    text.includes(
      '  damaged JSON rejected: parties field missing -> "cannot parse settlement report JSON: parties must be a non-empty array" (the import fails fast instead of returning a party-less report)',
    ),
  );
  // Position: the import follows the JSON export and precedes the
  // hash chain that verifies the history the report was derived from.
  const jsonAt = text.indexOf("Settlement report as JSON (renderReportJson");
  const importedAt = text.indexOf("Settlement report as JSON, imported back");
  const chainAt = text.indexOf("Audit hash chain (verifyHistoryChain");
  assert.ok(jsonAt < importedAt && importedAt < chainAt);
});

test("demo settlement JSON import section is deterministic: two runs print the identical import lines", async () => {
  const a = await runDemo();
  const b = await runDemo();

  assert.deepEqual(a.reportJsonImported, b.reportJsonImported);
  assert.equal(a.reportJsonDamagedError, b.reportJsonDamagedError);
  assert.deepEqual(
    a.lines.slice(
      a.lines.indexOf(
        "Settlement report as JSON, imported back (parseSettlementReportJson",
      ),
      a.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
    b.lines.slice(
      b.lines.indexOf(
        "Settlement report as JSON, imported back (parseSettlementReportJson",
      ),
      b.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
  );
});

test("demo imports the settlement report CSV back between the JSON import section and the audit hash chain", async () => {
  const { report, reportCsv, reportCsvImported, reportCsvDamagedError, lines } =
    await runDemo();
  const text = lines.join("\n");

  // The import is the inverse of the CSV export above: the same
  // released report's carried fields, not a second report — party
  // ledgers field for field, TOTAL totals, balanced, and a
  // byte-identical re-render, as an independent object graph.
  assert.equal(reportCsvImported.escrowId, report.escrowId);
  assert.equal(reportCsvImported.outcome, report.outcome);
  assert.deepEqual(
    reportCsvImported.parties.map((p) => [p.party, p.inflow, p.outflow, p.net]),
    report.parties.map((p) => [p.party, p.inflow, p.outflow, p.net]),
  );
  assert.equal(reportCsvImported.totalInflow, report.totalInflow);
  assert.equal(reportCsvImported.totalOutflow, report.totalOutflow);
  assert.equal(reportCsvImported.balanced, true);
  assert.equal(renderReportCsv(reportCsvImported), reportCsv);
  assert.notEqual(reportCsvImported, report);
  assert.notEqual(reportCsvImported.parties[1], report.parties[1]);
  reportCsvImported.parties[1]!.inflow = -1;
  assert.equal(report.parties[1]!.inflow, 10098.5);
  // The damaged copy (TOTAL inflow 1 higher than the party-row sum)
  // is rejected verbatim.
  assert.equal(
    reportCsvDamagedError,
    "cannot parse settlement report CSV: TOTAL row inflow 10631 does not equal the sum over party rows 10630",
  );
  // An independent re-parse of the same text agrees with the demo.
  assert.deepEqual(parseSettlementReportCsv(reportCsv), {
    escrowId: report.escrowId,
    outcome: report.outcome,
    parties: report.parties.map((p) => ({
      party: p.party,
      label: p.label,
      inflow: p.inflow,
      outflow: p.outflow,
      net: p.net,
    })),
    totalInflow: report.totalInflow,
    totalOutflow: report.totalOutflow,
    balanced: true,
  });
  assert.match(
    text,
    /Settlement report as CSV, imported back \(parseSettlementReportCsv — the same released report, read back from a bookkeeping import\):/,
  );
  assert.ok(
    text.includes(
      "  round-trip: parseSettlementReportCsv(reportCsv) recovers the CSV-carried subset and re-renders byte-identically (escrowId DEMO-ESC-001, outcome released, 4 party rows, TOTAL 10630.00/10630.00, balanced true)",
    ),
  );
  assert.ok(
    text.includes(
      '  damaged CSV rejected: TOTAL inflow 10631.00 against party-row sum 10630.00 -> "cannot parse settlement report CSV: TOTAL row inflow 10631 does not equal the sum over party rows 10630"',
    ),
  );
  // Position: the CSV import follows the JSON import and precedes the
  // hash chain that verifies the history the report was derived from.
  const importedAt = text.indexOf("Settlement report as JSON, imported back");
  const csvImportedAt = text.indexOf("Settlement report as CSV, imported back");
  const chainAt = text.indexOf("Audit hash chain (verifyHistoryChain");
  assert.ok(importedAt < csvImportedAt && csvImportedAt < chainAt);
});

test("demo settlement CSV import section is deterministic: two runs print the identical import lines", async () => {
  const a = await runDemo();
  const b = await runDemo();

  assert.deepEqual(a.reportCsvImported, b.reportCsvImported);
  assert.equal(a.reportCsvDamagedError, b.reportCsvDamagedError);
  assert.deepEqual(
    a.lines.slice(
      a.lines.indexOf(
        "Settlement report as CSV, imported back (parseSettlementReportCsv",
      ),
      a.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
    b.lines.slice(
      b.lines.indexOf(
        "Settlement report as CSV, imported back (parseSettlementReportCsv",
      ),
      b.lines.indexOf("Audit hash chain (verifyHistoryChain on the main escrow history):"),
    ),
  );
});

test("demo builds a settlement webhook from the report and self-verifies it", async () => {
  const { webhook, webhookVerified } = await runDemo();

  // Payload field set / values mirror the webhooks test fixture shape:
  // fixed eventId + fixed `at`, released outcome with its release path.
  assert.deepEqual(Object.keys(webhook.payload), [
    "event",
    "eventId",
    "escrowId",
    "outcome",
    "releasePath",
    "deposit",
    "parties",
    "at",
  ]);
  assert.equal(webhook.payload.event, "escrow.settled");
  assert.equal(webhook.payload.eventId, DEMO_WEBHOOK_EVENT_ID);
  assert.equal(webhook.payload.escrowId, DEMO_ESCROW_ID);
  assert.equal(webhook.payload.outcome, "released");
  assert.equal(webhook.payload.releasePath, "VERIFY_PASS → RELEASE");
  assert.equal(webhook.payload.deposit, 10630);
  assert.equal(webhook.payload.at, DEMO_WEBHOOK_AT);
  assert.deepEqual(
    webhook.payload.parties.map((p) => [p.party, p.net]),
    [
      ["sponsor", -10630],
      ["creator", 10098.5],
      ["platform", 531.5],
      ["referrer", 0],
    ],
  );
  assert.match(webhook.signature, /^sha256=[0-9a-f]{64}$/);
  // The demo's own receiver-side check passes, and an independent
  // re-verification over the raw body bytes agrees.
  assert.equal(webhookVerified, true);
  assert.ok(
    verifySettlementWebhook(
      JSON.stringify(webhook.payload),
      webhook.signature,
      DEMO_WEBHOOK_SECRET,
    ),
  );
  // Tampering with a signed field (deposit) breaks verification.
  const tampered = { ...webhook.payload, deposit: 1 };
  assert.equal(
    verifySettlementWebhook(
      JSON.stringify(tampered),
      webhook.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    false,
  );
});

test("demo lines print the webhook build + verify section", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Settlement webhook \(signed escrow\.settled notification\):/,
  );
  assert.ok(text.includes(`  eventId:      ${DEMO_WEBHOOK_EVENT_ID}`));
  assert.ok(text.includes("  outcome:      released"));
  assert.ok(text.includes("  releasePath:  VERIFY_PASS → RELEASE"));
  assert.ok(text.includes("  deposit:      10630"));
  assert.ok(text.includes(`  at:           ${DEMO_WEBHOOK_AT}`));
  assert.match(text, / {2}signature: {4}sha256=[0-9a-f]{64}/);
  assert.ok(text.includes("  verifySettlementWebhook: ok"));
});

test("demo signs the same settlement with Ed25519: publicKey and keyResolver verify, tampered body and unknown keyId fail closed (structured)", async () => {
  const {
    report,
    webhook,
    ed25519Webhook,
    ed25519WebhookVerified,
    ed25519WebhookKeyResolverVerified,
    ed25519WebhookTamperedVerified,
    ed25519WebhookWrongKeyIdVerified,
    lines,
  } = await runDemo();
  const { payload, signature, keyId } = ed25519Webhook;

  // Payload fields derive from the same released report as the HMAC
  // webhook — only `at` / `eventId` differ (the segment's own pinned
  // literals), so the payload — and the signature over it — is
  // identical on every run.
  assert.equal(keyId, DEMO_WEBHOOK_ED25519_KEY_ID);
  assert.equal(payload.event, "escrow.settled");
  assert.equal(payload.eventId, DEMO_WEBHOOK_ED25519_EVENT_ID);
  assert.equal(payload.escrowId, DEMO_ESCROW_ID);
  assert.equal(payload.outcome, "released");
  assert.equal(payload.deposit, 10630);
  assert.equal(payload.at, DEMO_WEBHOOK_ED25519_NOW);
  assert.deepEqual(
    payload.parties.map((p) => [p.party, p.net]),
    webhook.payload.parties.map((p) => [p.party, p.net]),
  );
  assert.match(signature, /^ed25519=[A-Za-z0-9+/]{86}==$/);
  // The demo's own receiver-side checks: the public key verifies,
  // the resolver path verifies, the one-byte-tampered copy does not,
  // and an unknown keyId fails closed through the resolver.
  assert.equal(ed25519WebhookVerified, true);
  assert.equal(ed25519WebhookKeyResolverVerified, true);
  assert.equal(ed25519WebhookTamperedVerified, false);
  assert.equal(ed25519WebhookWrongKeyIdVerified, false);
  // An independent re-derivation of the demo key pair from the
  // published seed agrees, and the printed signature prefix is
  // the live signature's first 16 base64 characters — the demo
  // segment is not self-certifying.
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(DEMO_WEBHOOK_ED25519_SEED, "utf8"),
    ]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(privateKey);
  const body = JSON.stringify(payload);
  assert.equal(verifySettlementWebhook(body, signature, { publicKey }), true);
  assert.equal(
    verifySettlementWebhook(body, signature, {
      keyResolver: (id) =>
        id === DEMO_WEBHOOK_ED25519_KEY_ID ? publicKey : undefined,
      keyId: DEMO_WEBHOOK_ED25519_KEY_ID,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(
      JSON.stringify({ ...payload, deposit: 10631 }),
      signature,
      { publicKey },
    ),
    false,
  );
  assert.equal(
    verifySettlementWebhook(body, signature, {
      keyResolver: (id) =>
        id === DEMO_WEBHOOK_ED25519_KEY_ID ? publicKey : undefined,
      keyId: "demo-unknown-key-999",
    }),
    false,
  );
  // The same report rebuilt by hand over the identical payload
  // carries a byte-identical body and the same signature — the
  // Ed25519 segment is the same settlement, signed the other way.
  const twin = buildSettlementWebhook(report, {
    signingKey: { keyId: DEMO_WEBHOOK_ED25519_KEY_ID, privateKey },
    now: DEMO_WEBHOOK_ED25519_NOW,
    eventId: DEMO_WEBHOOK_ED25519_EVENT_ID,
  });
  assert.equal(JSON.stringify(twin.payload), body);
  assert.equal(twin.signature, signature);
  // The segment is printed after the HMAC webhook section and
  // before the freshness section, with the printed lines verbatim
  // (the keyId travels as the X-Key-Id header; only the signature
  // prefix is printed, marked with an ellipsis).
  const text = lines.join("\n");
  const segAt = text.indexOf(
    "Settlement webhook, Ed25519 public-key path (signed escrow.settled notification):",
  );
  assert.ok(
    segAt > text.indexOf("Settlement webhook (signed escrow.settled notification):"),
    "Ed25519 segment must follow the HMAC webhook section",
  );
  assert.ok(
    text.indexOf("Webhook freshness window (verifySettlementWebhook") > segAt,
    "freshness section must follow the Ed25519 segment",
  );
  assert.match(
    text,
    /keyId:       demo-ed25519-key-001 \(sent as the X-Key-Id header\)/,
  );
  assert.ok(text.includes(`signature:   ${signature.slice(0, 24)}…`));
  assert.match(text, /verifySettlementWebhook with publicKey: ok/);
  assert.match(text, /verifySettlementWebhook via keyResolver \(demo keyId\): ok/);
  assert.match(
    text,
    /tampered payload \(deposit 10630 -> 10631, one byte of the signed body\): verifySettlementWebhook: false/,
  );
  assert.match(
    text,
    /unknown keyId via keyResolver: verifySettlementWebhook: false \(fail-closed\)/,
  );
});

test("demo Ed25519 webhook segment is deterministic: two runs print byte-identical segment lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Settlement webhook, Ed25519 public-key path (signed escrow.settled notification):",
      ) - 1,
      ls.indexOf(
        "Webhook freshness window (verifySettlementWebhook maxAgeMs / maxFutureSkewMs on the main webhook, injected now):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  // Blank line + header + 6 printed lines; the key pair is
  // derived from the fixed demo seed, so the signature prefix is
  // a fixed literal too — no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 8);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.ed25519Webhook.signature, b.ed25519Webhook.signature);
  assert.deepEqual(
    [
      a.ed25519WebhookVerified,
      a.ed25519WebhookKeyResolverVerified,
      a.ed25519WebhookTamperedVerified,
      a.ed25519WebhookWrongKeyIdVerified,
    ],
    [
      b.ed25519WebhookVerified,
      b.ed25519WebhookKeyResolverVerified,
      b.ed25519WebhookTamperedVerified,
      b.ed25519WebhookWrongKeyIdVerified,
    ],
  );
});

test("demo shows the webhook freshness window: inside and at the boundary pass, expired and future-skewed fail", async () => {
  const {
    webhook,
    webhookFreshnessMaxAgeMs,
    webhookFreshnessWithinWindow,
    webhookFreshnessBoundary,
    webhookFreshnessExpired,
    webhookFreshnessMaxFutureSkewMs,
    webhookFreshnessFutureSkewExceeded,
  } = await runDemo();

  // Hand-pinned fixture shape: a 1-hour age window and a 5-minute
  // future-skew bound, every injected instant derived from the
  // webhook's pinned `at`.
  assert.equal(DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS, 3_600_000);
  assert.equal(DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS, 300_000);
  assert.equal(webhookFreshnessMaxAgeMs, DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS);
  assert.equal(
    webhookFreshnessMaxFutureSkewMs,
    DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS,
  );
  const atMs = Date.parse(DEMO_WEBHOOK_AT);
  assert.equal(DEMO_WEBHOOK_FRESHNESS_WITHIN_NOW_MS, atMs + 1_800_000);
  assert.equal(DEMO_WEBHOOK_FRESHNESS_BOUNDARY_NOW_MS, atMs + 3_600_000);
  assert.equal(DEMO_WEBHOOK_FRESHNESS_EXPIRED_NOW_MS, atMs + 7_200_000);
  assert.equal(DEMO_WEBHOOK_FRESHNESS_FUTURE_NOW_MS, atMs - 600_000);

  // The four verdicts: inside passes, the inclusive boundary
  // passes, past the window the still-valid signature is refused,
  // and a sender clock ahead beyond the skew bound is refused.
  assert.equal(webhookFreshnessWithinWindow, true);
  assert.equal(webhookFreshnessBoundary, true);
  assert.equal(webhookFreshnessExpired, false);
  assert.equal(webhookFreshnessFutureSkewExceeded, false);

  // Independent re-verification agrees, and without the opt-in the
  // expired call's signature still verifies on its own — the
  // window, not the signature, is what refused it.
  const body = JSON.stringify(webhook.payload);
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      secrets: [DEMO_WEBHOOK_SECRET],
      maxAgeMs: DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS,
      now: DEMO_WEBHOOK_FRESHNESS_WITHIN_NOW_MS,
    }),
    true,
  );
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, {
      secrets: [DEMO_WEBHOOK_SECRET],
      maxAgeMs: DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS,
      now: DEMO_WEBHOOK_FRESHNESS_EXPIRED_NOW_MS,
    }),
    false,
  );
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, DEMO_WEBHOOK_SECRET),
    true,
  );
});

test("demo lines print the webhook freshness window section", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Webhook freshness window \(verifySettlementWebhook maxAgeMs \/ maxFutureSkewMs on the main webhook, injected now\):/,
  );
  assert.ok(
    text.includes(
      `  payload at ${DEMO_WEBHOOK_AT}, maxAgeMs ${DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS} ms: now at +1800000 ms — verifySettlementWebhook: true (signature valid and inside the window)`,
    ),
  );
  assert.ok(
    text.includes(
      `  boundary: now at exactly +${DEMO_WEBHOOK_FRESHNESS_MAX_AGE_MS} ms = maxAgeMs — verifySettlementWebhook: true (inclusive boundary — only a larger age fails)`,
    ),
  );
  assert.ok(
    text.includes(
      "  expired: now at +7200000 ms — verifySettlementWebhook: false (signature still valid, but the replay window has closed — fail-closed)",
    ),
  );
  assert.ok(
    text.includes(
      `  sender clock ahead: payload at is 600000 ms ahead of now, maxFutureSkewMs ${DEMO_WEBHOOK_FRESHNESS_MAX_FUTURE_SKEW_MS} ms — verifySettlementWebhook: false (future skew beyond the bound)`,
    ),
  );
  // The freshness section sits between the webhook section and the
  // receiver dedupe section — it bounds the same notification.
  const webhookAt = text.indexOf("Settlement webhook (signed");
  const freshnessAt = text.indexOf("Webhook freshness window (verifySettlementWebhook");
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  assert.ok(webhookAt < freshnessAt && freshnessAt < dedupeAt);
});

test("demo shows webhook secret rotation: old and new secrets verify, unrelated fails closed, empty secrets throws", async () => {
  const {
    report,
    webhook,
    webhookRotationOldVerified,
    webhookRotationNewVerified,
    webhookRotationUnrelatedVerified,
    webhookRotationEmptySecretsError,
  } = await runDemo();

  // Hand-pinned fixture shape: the demo secret plays the old
  // secret, the rotation constants are distinct placeholder
  // secrets, and the empty-set error is the pinned config error
  // from src/webhooks.ts.
  assert.notEqual(DEMO_WEBHOOK_ROTATION_NEW_SECRET, DEMO_WEBHOOK_SECRET);
  assert.notEqual(
    DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET,
    DEMO_WEBHOOK_ROTATION_NEW_SECRET,
  );
  assert.notEqual(DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET, DEMO_WEBHOOK_SECRET);
  assert.equal(
    DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR,
    "cannot verify settlement webhook: secrets must be a non-empty array",
  );

  // The four shapes: old-signed passes, new-signed passes,
  // unrelated-signed fails closed, empty set throws.
  assert.equal(webhookRotationOldVerified, true);
  assert.equal(webhookRotationNewVerified, true);
  assert.equal(webhookRotationUnrelatedVerified, false);
  assert.equal(
    webhookRotationEmptySecretsError,
    DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR,
  );

  // Independent re-verification: twins rebuilt by hand over the
  // identical payload (same fixed now / eventId) carry
  // byte-identical bodies and different signatures, and the
  // verdicts agree under the same candidate set.
  const body = JSON.stringify(webhook.payload);
  const rotationOpts = {
    secrets: [DEMO_WEBHOOK_ROTATION_NEW_SECRET, DEMO_WEBHOOK_SECRET],
  };
  const newTwin = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_ROTATION_NEW_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_WEBHOOK_EVENT_ID,
  });
  assert.equal(JSON.stringify(newTwin.payload), body);
  assert.notEqual(newTwin.signature, webhook.signature);
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, rotationOpts),
    true,
  );
  assert.equal(
    verifySettlementWebhook(body, newTwin.signature, rotationOpts),
    true,
  );
  const unrelatedTwin = buildSettlementWebhook(report, {
    secret: DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET,
    now: DEMO_WEBHOOK_AT,
    eventId: DEMO_WEBHOOK_EVENT_ID,
  });
  assert.equal(JSON.stringify(unrelatedTwin.payload), body);
  assert.equal(
    verifySettlementWebhook(body, unrelatedTwin.signature, rotationOpts),
    false,
  );
  assert.throws(
    () => verifySettlementWebhook(body, webhook.signature, { secrets: [] }),
    new RegExp(
      DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      ),
    ),
  );
});

test("demo lines print the webhook secret rotation section", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Webhook secret rotation \(verifySettlementWebhook \{ secrets: \[new, old\] \} on the main webhook\):/,
  );
  assert.ok(
    text.includes(
      "  signed with the old secret (the main webhook): verifySettlementWebhook { secrets: [new, old] }: true (the old secret still verifies inside the rotation window)",
    ),
  );
  assert.ok(
    text.includes(
      "  signed with the new secret (identical payload, same fixed at / eventId): verifySettlementWebhook { secrets: [new, old] }: true (the rotated-in secret verifies too)",
    ),
  );
  assert.ok(
    text.includes(
      "  signed with an unrelated secret: verifySettlementWebhook { secrets: [new, old] }: false (no candidate matches — fail-closed, returns false without throwing)",
    ),
  );
  assert.ok(
    text.includes(
      `  empty candidate set: verifySettlementWebhook { secrets: [] } throws "${DEMO_WEBHOOK_ROTATION_EMPTY_SECRETS_ERROR}" (a caller configuration error, never a silent pass)`,
    ),
  );
  // The rotation section sits between the freshness section and
  // the receiver dedupe section — it re-verifies the same
  // notification under the receiver's candidate set.
  const freshnessAt = text.indexOf("Webhook freshness window (verifySettlementWebhook");
  const rotationAt = text.indexOf("Webhook secret rotation (verifySettlementWebhook");
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  assert.ok(freshnessAt < rotationAt && rotationAt < dedupeAt);
});

test("demo shows webhook requireEventId gate: keyed passes, keyless refused under the gate and still verifies legacy", async () => {
  const {
    webhook,
    webhookKeyedRequireEventId,
    webhookKeylessRequireEventId,
    webhookKeylessLegacy,
    lines,
  } = await runDemo();

  // The three verdicts: the keyed main webhook passes the gate,
  // the keyless twin is refused under it, and the same twin still
  // verifies with the option off (legacy signature-only behavior).
  assert.equal(webhookKeyedRequireEventId, true);
  assert.equal(webhookKeylessRequireEventId, false);
  assert.equal(webhookKeylessLegacy, true);

  // Independent re-verification: rebuild the keyless twin by hand
  // (strip eventId, re-sign over the keyless bytes) and check the
  // same three verdicts without trusting the demo's locals.
  const body = JSON.stringify(webhook.payload);
  const gateOpts = {
    secrets: [DEMO_WEBHOOK_SECRET],
    requireEventId: true,
  };
  assert.equal(
    verifySettlementWebhook(body, webhook.signature, gateOpts),
    true,
  );
  const { eventId: _testDroppedEventId, ...keylessPayload } =
    webhook.payload;
  const keylessBody = JSON.stringify(keylessPayload);
  assert.notEqual(keylessBody, body);
  assert.ok(!keylessBody.includes(DEMO_WEBHOOK_EVENT_ID));
  const keylessSignature =
    "sha256=" +
    createHmac("sha256", DEMO_WEBHOOK_SECRET)
      .update(keylessBody, "utf8")
      .digest("hex");
  assert.equal(
    verifySettlementWebhook(keylessBody, keylessSignature, gateOpts),
    false,
  );
  assert.equal(
    verifySettlementWebhook(
      keylessBody,
      keylessSignature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );

  // Printed lines, verbatim, in order between rotation and dedupe.
  const text = lines.join("\n");
  assert.match(
    text,
    /Webhook eventId gate \(verifySettlementWebhook requireEventId on the main webhook\):/,
  );
  assert.ok(
    text.includes(
      `  with eventId (${DEMO_WEBHOOK_EVENT_ID}), requireEventId: true — verifySettlementWebhook: true (the dedupe key is present, so the gate passes)`,
    ),
  );
  assert.ok(
    text.includes(
      "  without eventId (same payload, eventId stripped, re-signed), requireEventId: true — verifySettlementWebhook: false (signature valid, but no key to deduplicate on — fail-closed)",
    ),
  );
  assert.ok(
    text.includes(
      "  without eventId, requireEventId off (legacy) — verifySettlementWebhook: true (verifies on its signature alone — the old behavior the gate closes)",
    ),
  );
  const rotationAt = text.indexOf("Webhook secret rotation (verifySettlementWebhook");
  const gateAt = text.indexOf("Webhook eventId gate (verifySettlementWebhook");
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  assert.ok(rotationAt < gateAt && gateAt < dedupeAt);
});

test("demo shows strict webhook verification: fresh passes, 10-minute-old and keyless refused", async () => {
  const {
    webhook,
    webhookStrictFresh,
    webhookStrictStale,
    webhookStrictKeyless,
    webhookStrictMaxAgeBoundary,
    webhookStrictMaxAgeExpired,
    webhookStrictMaxAgeSignatureOnly,
    webhookStrictMaxFutureSkewMs,
    webhookStrictWithinFutureSkew,
    webhookStrictAtFutureSkewBoundary,
    webhookStrictPastFutureSkewBoundary,
    webhookStrictFutureSkewSignatureOnly,
    lines,
  } = await runDemo();

  // The three verdicts: the fresh main webhook passes under the
  // strict defaults, the identical signed body 10 minutes after
  // `at` is refused, and the keyless twin is refused at the fresh
  // instant.
  assert.equal(webhookStrictFresh, true);
  assert.equal(webhookStrictStale, false);
  assert.equal(webhookStrictKeyless, false);
  // The max-age boundary readings (backlog #1701): exactly at the
  // strict default window edge it still verifies (inclusive), 1 ms
  // past it is refused, and the signature alone still verifies at
  // the expired instant.
  assert.equal(webhookStrictMaxAgeBoundary, true);
  assert.equal(webhookStrictMaxAgeExpired, false);
  assert.equal(webhookStrictMaxAgeSignatureOnly, true);
  assert.equal(
    DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS,
    Date.parse(DEMO_WEBHOOK_AT) + STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  );
  assert.equal(
    DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS,
    DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS + 1,
  );
  // The future-skew boundary readings (backlog #1713): the named
  // default constant is 60000, the payload 30 seconds ahead
  // verifies, exactly at the boundary it still verifies
  // (inclusive), 1 ms past it is refused, and the signature alone
  // still verifies at the past-boundary instant.
  assert.equal(STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS, 60_000);
  assert.equal(webhookStrictMaxFutureSkewMs, 60_000);
  assert.equal(webhookStrictWithinFutureSkew, true);
  assert.equal(webhookStrictAtFutureSkewBoundary, true);
  assert.equal(webhookStrictPastFutureSkewBoundary, false);
  assert.equal(webhookStrictFutureSkewSignatureOnly, true);
  assert.equal(
    DEMO_WEBHOOK_STRICT_WITHIN_FUTURE_SKEW_NOW_MS,
    Date.parse(DEMO_WEBHOOK_AT) - 30_000,
  );
  assert.equal(
    DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS,
    Date.parse(DEMO_WEBHOOK_AT) -
      STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS,
  );
  assert.equal(
    DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS,
    DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS - 1,
  );

  // The injected instants sit on either side of the strict default
  // window: 1 minute after `at` is inside the 5-minute maxAgeMs,
  // 10 minutes after `at` is past it.
  assert.equal(DEMO_WEBHOOK_STRICT_FRESH_NOW_MS, Date.parse(DEMO_WEBHOOK_AT) + 60_000);
  assert.equal(DEMO_WEBHOOK_STRICT_STALE_NOW_MS, Date.parse(DEMO_WEBHOOK_AT) + 600_000);
  assert.ok(
    DEMO_WEBHOOK_STRICT_FRESH_NOW_MS - Date.parse(DEMO_WEBHOOK_AT) <
      STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  );
  assert.ok(
    DEMO_WEBHOOK_STRICT_STALE_NOW_MS - Date.parse(DEMO_WEBHOOK_AT) >
      STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS,
  );

  // Independent re-verification under the strict defaults, without
  // trusting the demo's locals: same signed body fresh passes, 10
  // minutes old is refused, and the keyless twin is refused at the
  // fresh instant. The stale refusal is the age gate, not the
  // signature: the same body still verifies signature-only at the
  // stale instant.
  const body = JSON.stringify(webhook.payload);
  const strictOpts = (now: number) => ({
    secrets: [DEMO_WEBHOOK_SECRET],
    now,
  });
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_FRESH_NOW_MS),
    ),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_STALE_NOW_MS),
    ),
    false,
  );
  assert.equal(
    verifySettlementWebhook(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_STALE_NOW_MS),
    ),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_MAX_AGE_BOUNDARY_NOW_MS),
    ),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS),
    ),
    false,
  );
  assert.equal(
    verifySettlementWebhook(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_MAX_AGE_EXPIRED_NOW_MS),
    ),
    true,
  );
  // Future-side twin, independently re-driven at 30 seconds /
  // exactly 60 seconds / 1 ms past / 61 seconds ahead: the first
  // two verify, the last two are refused, and the past-boundary
  // refusal is the skew gate, not the signature.
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_WITHIN_FUTURE_SKEW_NOW_MS),
    ),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_FUTURE_SKEW_BOUNDARY_NOW_MS),
    ),
    true,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS),
    ),
    false,
  );
  assert.equal(
    verifySettlementWebhookStrict(
      body,
      webhook.signature,
      strictOpts(Date.parse(DEMO_WEBHOOK_AT) - 61_000),
    ),
    false,
  );
  assert.equal(
    verifySettlementWebhook(
      body,
      webhook.signature,
      strictOpts(DEMO_WEBHOOK_STRICT_PAST_FUTURE_SKEW_BOUNDARY_NOW_MS),
    ),
    true,
  );
  const { eventId: _testDroppedEventId, ...keylessPayload } =
    webhook.payload;
  const keylessBody = JSON.stringify(keylessPayload);
  assert.notEqual(keylessBody, body);
  assert.ok(!keylessBody.includes(DEMO_WEBHOOK_EVENT_ID));
  const keylessSignature =
    "sha256=" +
    createHmac("sha256", DEMO_WEBHOOK_SECRET)
      .update(keylessBody, "utf8")
      .digest("hex");
  assert.equal(
    verifySettlementWebhookStrict(
      keylessBody,
      keylessSignature,
      strictOpts(DEMO_WEBHOOK_STRICT_FRESH_NOW_MS),
    ),
    false,
  );

  // Printed lines, verbatim, in order between the eventId gate and
  // the receiver dedupe section.
  const text = lines.join("\n");
  assert.match(
    text,
    /Strict webhook verification \(verifySettlementWebhookStrict on the main webhook, all three gates on by default\):/,
  );
  assert.ok(
    text.includes(
      `  fresh (now 1 minute after at ${DEMO_WEBHOOK_AT}) — verifySettlementWebhookStrict: true (signature valid, inside the 5-minute window, eventId present)`,
    ),
  );
  assert.ok(
    text.includes(
      "  10 minutes old (now at +600000 ms, past the 5-minute maxAgeMs) — verifySettlementWebhookStrict: false (signature still valid, but the replay window has closed — fail-closed)",
    ),
  );
  assert.ok(
    text.includes(
      "  without eventId at the fresh instant — verifySettlementWebhookStrict: false (signature valid, but no key to deduplicate on — fail-closed)",
    ),
  );
  assert.ok(
    text.includes(
      "  exactly at the max-age boundary (now at +300000 ms = STRICT_SETTLEMENT_WEBHOOK_MAX_AGE_MS) — verifySettlementWebhookStrict: true (the age gate is inclusive — exactly 5 minutes old still passes)",
    ),
  );
  assert.ok(
    text.includes(
      "  1 ms past the max-age boundary (now at +300001 ms) — verifySettlementWebhookStrict: false (the replay window has closed — fail-closed)",
    ),
  );
  assert.ok(
    text.includes(
      "  signature-only at that expired instant — verifySettlementWebhook: true (the signature itself is still valid; only the strict age gate refuses it)",
    ),
  );
  assert.ok(
    text.includes(
      "  payload 30 seconds ahead (now at -30000 ms, inside the 60-second maxFutureSkewMs) — verifySettlementWebhookStrict: true (a sender clock 30 seconds fast still passes)",
    ),
  );
  assert.ok(
    text.includes(
      "  exactly at the future-skew boundary (now at -60000 ms = STRICT_SETTLEMENT_WEBHOOK_MAX_FUTURE_SKEW_MS) — verifySettlementWebhookStrict: true (the skew gate is inclusive — exactly 60 seconds ahead still passes)",
    ),
  );
  assert.ok(
    text.includes(
      "  1 ms past the future-skew boundary (now at -60001 ms) — verifySettlementWebhookStrict: false (the future-side window has closed — fail-closed)",
    ),
  );
  assert.ok(
    text.includes(
      "  signature-only at that past-boundary instant — verifySettlementWebhook: true (the signature itself is still valid; only the strict future-skew gate refuses it)",
    ),
  );
  const gateAt = text.indexOf("Webhook eventId gate (verifySettlementWebhook");
  const strictAt = text.indexOf(
    "Strict webhook verification (verifySettlementWebhookStrict",
  );
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  assert.ok(gateAt < strictAt && strictAt < dedupeAt);
});

test("demo strict webhook segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Strict webhook verification (verifySettlementWebhookStrict on the main webhook, all three gates on by default):",
      ),
      ls.indexOf(
        "Receiver dedupe (SettlementEventDedupe on the webhook eventId):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + 10 verdict lines; every value is derived from the
  // fixed webhook and the injected fixed instants alone, so no
  // normalization is needed.
  assert.equal(segA.length, 11);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    [
      a.webhookStrictFresh,
      a.webhookStrictStale,
      a.webhookStrictKeyless,
      a.webhookStrictMaxAgeBoundary,
      a.webhookStrictMaxAgeExpired,
      a.webhookStrictMaxAgeSignatureOnly,
      a.webhookStrictMaxFutureSkewMs,
      a.webhookStrictWithinFutureSkew,
      a.webhookStrictAtFutureSkewBoundary,
      a.webhookStrictPastFutureSkewBoundary,
      a.webhookStrictFutureSkewSignatureOnly,
    ],
    [
      b.webhookStrictFresh,
      b.webhookStrictStale,
      b.webhookStrictKeyless,
      b.webhookStrictMaxAgeBoundary,
      b.webhookStrictMaxAgeExpired,
      b.webhookStrictMaxAgeSignatureOnly,
      b.webhookStrictMaxFutureSkewMs,
      b.webhookStrictWithinFutureSkew,
      b.webhookStrictAtFutureSkewBoundary,
      b.webhookStrictPastFutureSkewBoundary,
      b.webhookStrictFutureSkewSignatureOnly,
    ],
  );
});

test("demo receiver dedupe counts the main webhook eventId new, duplicate, then new after the TTL", async () => {
  const { webhookDedupe } = await runDemo();

  // Three deliveries of evt_demo_settlement_001 on the fixed clock:
  // first sighting is a miss (book it), the immediate redelivery is
  // the one hit (skip it), and after the clock advances by exactly
  // the TTL the expired id is a miss again and re-recorded — so the
  // store ends with one live entry, hits 1, misses 2, no evictions.
  assert.deepEqual(webhookDedupe.stats(), {
    size: 1,
    hits: 1,
    misses: 2,
    evictions: 0,
  });
  assert.equal(DEMO_DEDUPE_TTL_MS, 3_600_000);
});

test("demo lines print the receiver dedupe section", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Receiver dedupe \(SettlementEventDedupe on the webhook eventId\):/,
  );
  assert.ok(
    text.includes(
      `  delivery 1: eventId ${DEMO_WEBHOOK_EVENT_ID} — checkAndRecord: false (new event, book the settlement)`,
    ),
  );
  assert.ok(
    text.includes(
      `  delivery 2: eventId ${DEMO_WEBHOOK_EVENT_ID} — checkAndRecord: true (duplicate, skip — no second booking)`,
    ),
  );
  assert.ok(
    text.includes(
      `  delivery 3 (fixed clock +${DEMO_DEDUPE_TTL_MS} ms = TTL): eventId ${DEMO_WEBHOOK_EVENT_ID} — checkAndRecord: false (new event again, TTL expired)`,
    ),
  );
  assert.ok(text.includes("  dedupe stats: size 1, hits 1, misses 2, evictions 0"));
  // The dedupe section sits between the webhook section and the
  // dispute branch — it is the receiver half of the webhook story.
  const webhookAt = text.indexOf("Settlement webhook (signed");
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  const disputeAt = text.indexOf("Dispute branch (DISPUTE");
  assert.ok(webhookAt < dedupeAt && dedupeAt < disputeAt);
});

test("demo chains strict verify into receiver dedupe: fresh books, replay is dropped, forgery never records", async () => {
  const {
    webhook,
    chainedReceiverDedupe,
    chainedReceiverStrictFresh,
    chainedReceiverFirst,
    chainedReceiverReplayStrict,
    chainedReceiverReplayDuplicate,
    chainedReceiverForgedStrict,
    chainedReceiverForgedSeen,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written from the documented
  // `verifySettlementWebhookStrict` and `SettlementEventDedupe`
  // semantics in src/webhooks.ts, never derived by calling them,
  // and cross-checked against test/webhookVerifyFuzz.test.ts and
  // test/settlementEventDedupe.test.ts, which pin the same shapes
  // directly on the library.
  assert.equal(
    DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID,
    "evt_demo_settlement_forged_001",
  );
  assert.equal(chainedReceiverStrictFresh, true);
  assert.equal(chainedReceiverFirst, false);
  assert.equal(chainedReceiverReplayStrict, true);
  assert.equal(chainedReceiverReplayDuplicate, true);
  assert.equal(chainedReceiverForgedStrict, false);
  assert.equal(chainedReceiverForgedSeen, false);
  assert.deepEqual(chainedReceiverDedupe.stats(), {
    size: 1,
    hits: 1,
    misses: 1,
    evictions: 0,
  });
  assert.equal(chainedReceiverDedupe.has(DEMO_WEBHOOK_EVENT_ID), true);

  // Independent re-verification: rebuild the three deliveries by
  // hand from the demo's own webhook, without trusting its locals.
  const body = JSON.stringify(webhook.payload);
  const strictOpts = {
    secrets: [DEMO_WEBHOOK_SECRET],
    now: DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
  };
  assert.equal(
    verifySettlementWebhookStrict(body, webhook.signature, strictOpts),
    true,
  );
  const forgedPayload = {
    ...webhook.payload,
    eventId: DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID,
  };
  const forgedBody = JSON.stringify(forgedPayload);
  const forgedSignature =
    "sha256=" +
    createHmac("sha256", DEMO_WEBHOOK_ROTATION_UNRELATED_SECRET)
      .update(forgedBody, "utf8")
      .digest("hex");
  assert.equal(
    verifySettlementWebhookStrict(forgedBody, forgedSignature, strictOpts),
    false,
  );
  // The same forged body signed with the REAL secret verifies —
  // the refusal came from the signature, not the payload shape.
  const honestlySignedForgedBody =
    "sha256=" +
    createHmac("sha256", DEMO_WEBHOOK_SECRET)
      .update(forgedBody, "utf8")
      .digest("hex");
  assert.equal(
    verifySettlementWebhookStrict(
      forgedBody,
      honestlySignedForgedBody,
      strictOpts,
    ),
    true,
  );
  // And a fresh dedupe replays the chain's verdicts on its own.
  const replayDedupe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_WEBHOOK_STRICT_FRESH_NOW_MS,
  });
  assert.equal(
    replayDedupe.checkAndRecord(DEMO_WEBHOOK_EVENT_ID),
    false,
  );
  assert.equal(replayDedupe.checkAndRecord(DEMO_WEBHOOK_EVENT_ID), true);
  assert.equal(
    replayDedupe.has(DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID),
    false,
  );

  // Printed lines, verbatim, in order between the receiver dedupe
  // section and the read-only probe section.
  assert.match(
    text,
    /Chained receiver decision \(strict verify feeds receiver dedupe on the main webhook\):/,
  );
  assert.ok(
    text.includes(
      `  delivery 1: eventId ${DEMO_WEBHOOK_EVENT_ID} — verifySettlementWebhookStrict: true (fresh, signature valid, inside the 5-minute window) + checkAndRecord: false (new event — book the settlement)`,
    ),
  );
  assert.ok(
    text.includes(
      `  delivery 2 (replay, same instant): eventId ${DEMO_WEBHOOK_EVENT_ID} — verifySettlementWebhookStrict: true (still fresh and valid — only the dedupe catches the replay) + checkAndRecord: true (duplicate — skip, no second booking)`,
    ),
  );
  assert.ok(
    text.includes(
      `  delivery 3 (forged twin, eventId ${DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID}, signed with an unrelated secret): verifySettlementWebhookStrict: false (signature fails — never reaches the dedupe); has(${DEMO_CHAINED_RECEIVER_FORGED_EVENT_ID}): false (the forgery was never recorded)`,
    ),
  );
  assert.ok(
    text.includes("  dedupe stats: size 1, hits 1, misses 1, evictions 0"),
  );
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  const chainedAt = text.indexOf(
    "Chained receiver decision (strict verify feeds receiver dedupe",
  );
  const probeAt = text.indexOf("Dedupe read-only probe (SettlementEventDedupe.has");
  assert.ok(dedupeAt < chainedAt && chainedAt < probeAt);
});

test("demo chained receiver decision segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Chained receiver decision (strict verify feeds receiver dedupe on the main webhook):",
      ),
      ls.indexOf(
        "Dedupe read-only probe (SettlementEventDedupe.has on a fixed clock):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + 4 decision lines; every value is derived from the
  // fixed webhook, the injected fresh instant, and the fixed
  // dedupe clock alone, so no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    [
      a.chainedReceiverStrictFresh,
      a.chainedReceiverFirst,
      a.chainedReceiverReplayStrict,
      a.chainedReceiverReplayDuplicate,
      a.chainedReceiverForgedStrict,
      a.chainedReceiverForgedSeen,
    ],
    [
      b.chainedReceiverStrictFresh,
      b.chainedReceiverFirst,
      b.chainedReceiverReplayStrict,
      b.chainedReceiverReplayDuplicate,
      b.chainedReceiverForgedStrict,
      b.chainedReceiverForgedSeen,
    ],
  );
});

test("demo dedupe has probe asks without recording: unseen, then seen with stats untouched, then expired without renewal or revival", async () => {
  const {
    dedupeHasUnseen,
    dedupeHasFirstRecord,
    dedupeHasStatsAfterRecord,
    dedupeHasSeen,
    dedupeHasSeenAgain,
    dedupeHasStatsAfterProbes,
    dedupeHasExpired,
    dedupeHasRerecord,
    dedupeHasStatsFinal,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written from the documented `has()`
  // semantics in src/webhooks.ts (the probe never mutates), never
  // derived by calling `has` itself, and cross-checked against
  // test/settlementEventDedupeHas.test.ts, which pins the same
  // shapes directly on the store.
  assert.equal(DEMO_DEDUPE_HAS_EVENT_ID, "evt_demo_dedupe_has_001");
  assert.equal(dedupeHasUnseen, false);
  assert.equal(dedupeHasFirstRecord, false);
  assert.deepEqual(dedupeHasStatsAfterRecord, {
    size: 1,
    hits: 0,
    misses: 1,
    evictions: 0,
  });
  assert.equal(dedupeHasSeen, true);
  assert.equal(dedupeHasSeenAgain, true);
  // Both probes left the counters exactly where the recording put
  // them — a probe neither records, nor refreshes, nor counts.
  assert.deepEqual(dedupeHasStatsAfterProbes, {
    size: 1,
    hits: 0,
    misses: 1,
    evictions: 0,
  });
  // The clock advanced by exactly the TTL from the record time, so
  // the id expired despite the two probes in between (no renewal),
  // and the re-record after the expired probe still counts as new
  // (no revival).
  assert.equal(dedupeHasExpired, false);
  assert.equal(dedupeHasRerecord, false);
  assert.deepEqual(dedupeHasStatsFinal, {
    size: 1,
    hits: 0,
    misses: 2,
    evictions: 0,
  });
  // Every printed line verbatim, in order — the segment sits
  // between the receiver-dedupe segment and the Retry-After
  // segment, the check-before-verify half of the same webhook
  // retry story.
  assert.match(
    text,
    /Dedupe read-only probe \(SettlementEventDedupe\.has on a fixed clock\):/,
  );
  assert.ok(
    text.includes(
      `  has(${DEMO_DEDUPE_HAS_EVENT_ID}) before any record: false (unseen — the probe recorded nothing)`,
    ),
  );
  assert.ok(
    text.includes(
      `  checkAndRecord(${DEMO_DEDUPE_HAS_EVENT_ID}): false (first sighting, recorded)`,
    ),
  );
  assert.ok(
    text.includes(
      `  has(${DEMO_DEDUPE_HAS_EVENT_ID}): true (seen — and again: true); stats size 1, hits 0, misses 1, evictions 0 — unchanged by the probes`,
    ),
  );
  assert.ok(
    text.includes(
      `  fixed clock +${DEMO_DEDUPE_TTL_MS} ms = TTL: has(${DEMO_DEDUPE_HAS_EVENT_ID}): false (expired — the probes did not renew the record); checkAndRecord: false (new again — the expired probe did not revive it)`,
    ),
  );
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  const probeAt = text.indexOf("Dedupe read-only probe (SettlementEventDedupe.has");
  const retryAt = text.indexOf("Retry-After parsing (parseRetryAfter");
  assert.ok(dedupeAt < probeAt && probeAt < retryAt);
});

test("demo dedupe signed snapshot seals the ids across a restart: tamper refused, restore keeps the window closed", async () => {
  const {
    dedupeSignedSnapshotSource,
    dedupeSignedSnapshotFirst,
    dedupeSignedSnapshotDuplicate,
    dedupeSignedSnapshot,
    dedupeSignedSnapshotTamperedError,
    dedupeSignedSnapshotRestored,
    dedupeSignedSnapshotStatsAfterRestore,
    dedupeSignedSnapshotHasSeen,
    dedupeSignedSnapshotHasUnseen,
    dedupeSignedSnapshotStatsAfterHas,
    dedupeSignedSnapshotRestoredSeen,
    dedupeSignedSnapshotRestoredUnseen,
    lines,
  } = await runDemo();
  const text = lines.join("\n");
  const startMs = Date.parse(DEMO_WEBHOOK_AT);

  // Hand-pinned expectations — written from the signed snapshot
  // docs in src/webhooks.ts (the envelope is integrity protection
  // only, counters restart at zero, a tampered entry fails the
  // MAC before any snapshot parsing), never derived by calling
  // the signed snapshot pair itself, and cross-checked against
  // test/settlementEventDedupeSignedSnapshot.test.ts, which pins
  // the same shapes directly on the store.
  assert.deepEqual(DEMO_DEDUPE_SIGNED_EVENT_IDS, [
    "evt_demo_dedupe_signed_001",
    "evt_demo_dedupe_signed_002",
  ]);
  assert.equal(
    DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID,
    "evt_demo_dedupe_signed_003",
  );
  assert.equal(
    DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR,
    "SettlementEventDedupe: signed snapshot MAC mismatch: the snapshot was tampered with or the secret is wrong",
  );
  assert.deepEqual(dedupeSignedSnapshotFirst, [false, false]);
  assert.deepEqual(dedupeSignedSnapshotDuplicate, [true, true]);
  assert.equal(dedupeSignedSnapshot.v, 1);
  assert.match(dedupeSignedSnapshot.mac, /^[0-9a-f]{64}$/);
  assert.deepEqual(dedupeSignedSnapshot.snapshot, {
    v: 1,
    entries: [
      [DEMO_DEDUPE_SIGNED_EVENT_IDS[0], startMs],
      [DEMO_DEDUPE_SIGNED_EVENT_IDS[1], startMs],
    ],
  });
  // The envelope carries no secret: only the version, the
  // snapshot, and the MAC travel with it.
  assert.deepEqual(Object.keys(dedupeSignedSnapshot).sort(), [
    "mac",
    "snapshot",
    "v",
  ]);
  assert.equal(
    JSON.stringify(dedupeSignedSnapshot).includes(
      DEMO_DEDUPE_SIGNED_SECRET,
    ),
    false,
  );
  assert.equal(
    dedupeSignedSnapshotTamperedError,
    DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR,
  );
  // The restored store counts from zero, but the recorded ids
  // travelled with the envelope.
  assert.deepEqual(dedupeSignedSnapshotStatsAfterRestore, {
    size: 2,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.deepEqual(dedupeSignedSnapshotHasSeen, [true, true]);
  assert.equal(dedupeSignedSnapshotHasUnseen, false);
  // Both probes left the counters exactly where the restore put
  // them — a probe neither records, nor refreshes, nor counts.
  assert.deepEqual(dedupeSignedSnapshotStatsAfterHas, {
    size: 2,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.deepEqual(dedupeSignedSnapshotRestoredSeen, [true, true]);
  assert.equal(dedupeSignedSnapshotRestoredUnseen, false);
  assert.equal(dedupeSignedSnapshotRestored.size, 3);
  // Independent cross-check: the source dedupe is untouched by
  // the export and the restore — both ids still read as
  // duplicates there too, so the envelope is a copy, not a move.
  assert.equal(dedupeSignedSnapshotSource.size, 2);
  assert.equal(
    dedupeSignedSnapshotSource.checkAndRecord(
      DEMO_DEDUPE_SIGNED_EVENT_IDS[0],
    ),
    true,
  );
  assert.equal(
    dedupeSignedSnapshotSource.checkAndRecord(
      DEMO_DEDUPE_SIGNED_EVENT_IDS[1],
    ),
    true,
  );
  // Every printed line verbatim, in order — the segment sits
  // between the read-only-probe segment and the Retry-After
  // segment, the sealed half of the same receiver-dedupe story.
  // Only the first 16 hex chars of the MAC are printed, never
  // the secret, never the full MAC, never the full entries.
  assert.match(
    text,
    /Dedupe signed snapshot \(SettlementEventDedupe exportSignedSnapshot \/ restoreSignedSnapshot across a restart\):/,
  );
  assert.ok(
    text.includes(
      `  source dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms): eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[0]} — checkAndRecord: false (new event), again: true (duplicate); eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[1]} — checkAndRecord: false (new event), again: true (duplicate)`,
    ),
  );
  assert.ok(
    text.includes(
      `  exportSignedSnapshot(): v 1, mac ${dedupeSignedSnapshot.mac.slice(0, 16)}… (64 lowercase hex chars, HMAC-SHA256 over the canonical snapshot under the demo secret — the secret is never printed or persisted), 2 entries`,
    ),
  );
  assert.ok(
    text.includes(
      `  tampered envelope rejected: one byte changed in the first entry's seenAtMs (${startMs} -> ${startMs + 1}) throws "${DEMO_DEDUPE_SIGNED_MAC_MISMATCH_ERROR}" — a rewritten entry fails before any snapshot parsing`,
    ),
  );
  assert.ok(
    text.includes(
      "  after JSON round-trip + SettlementEventDedupe.restoreSignedSnapshot(): stats size 2, hits 0, misses 0, evictions 0 — counters restart at zero, the recorded ids do not",
    ),
  );
  assert.ok(
    text.includes(
      `  restored dedupe: has(${DEMO_DEDUPE_SIGNED_EVENT_IDS[0]}): true, has(${DEMO_DEDUPE_SIGNED_EVENT_IDS[1]}): true, has(${DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID}): false — probes record nothing, stats still size 2, hits 0, misses 0, evictions 0`,
    ),
  );
  assert.ok(
    text.includes(
      `  restored dedupe: eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[0]} — checkAndRecord: true (duplicate — the signed restore did not reopen the dedupe window); eventId ${DEMO_DEDUPE_SIGNED_EVENT_IDS[1]} — checkAndRecord: true (duplicate); eventId ${DEMO_DEDUPE_SIGNED_UNSEEN_EVENT_ID} — checkAndRecord: false (new event, recorded)`,
    ),
  );
  const probeAt = text.indexOf("Dedupe read-only probe (SettlementEventDedupe.has");
  const signedAt = text.indexOf("Dedupe signed snapshot (SettlementEventDedupe exportSignedSnapshot");
  const retryAt = text.indexOf("Retry-After parsing (parseRetryAfter");
  assert.ok(probeAt < signedAt && signedAt < retryAt);
});

test("demo shows Retry-After parsing: both hint forms normalize to milliseconds on a fixed clock", async () => {
  const { retryAfterParsed, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the documented
  // semantics (delay-seconds -> seconds * 1000; an HTTP-date ->
  // max(0, date - now); signed numbers, garbage, and absent values
  // -> undefined), never derived by calling parseRetryAfter itself.
  // The fixed now is the webhook's `at` (second-aligned, so the two
  // HTTP-date strings land exactly); the same corpus shapes are
  // pinned independently by the bench fixture and by
  // test/webhookDelivery.test.ts.
  assert.equal(DEMO_RETRY_AFTER_NOW_MS, Date.parse(DEMO_WEBHOOK_AT));
  const EXPECTED: Array<{ value: string | null; parsed: number | undefined }> = [
    { value: "2", parsed: 2000 },
    { value: " 30 ", parsed: 30_000 },
    { value: "Fri, 06 Mar 2026 08:17:05 GMT", parsed: 5000 },
    { value: "Fri, 06 Mar 2026 08:16:59 GMT", parsed: 0 },
    { value: "-5", parsed: undefined },
    { value: "banana", parsed: undefined },
    // Over-ceiling hints clamp to the Node timer ceiling (2^31 - 1
    // ms), on both branches — the huge delay-seconds value and the
    // 30-day-out HTTP-date both wait the ceiling (backlog #1476).
    { value: "999999999999999999999", parsed: 2147483647 },
    { value: "Sun, 05 Apr 2026 08:17:00 GMT", parsed: 2147483647 },
    { value: null, parsed: undefined },
  ];
  assert.deepEqual(retryAfterParsed, EXPECTED);
  // Independent cross-check: re-parsing each corpus value against
  // the same fixed now reproduces the demo's structured results.
  for (const { value, parsed } of EXPECTED) {
    assert.equal(parseRetryAfter(value, DEMO_RETRY_AFTER_NOW_MS), parsed);
  }
  // Every printed line verbatim, in corpus order, between the
  // receiver-dedupe segment and the dispute branch — the sender
  // half of the same webhook retry story — closing with the rule
  // that ties the parsed hint back to the delivery retry context.
  assert.ok(
    text.includes("Retry-After parsing (parseRetryAfter on a fixed clock):"),
  );
  assert.ok(
    text.includes(
      `  fixed now: ${DEMO_WEBHOOK_AT} — every value below is parsed against this injected instant, never the wall clock`,
    ),
  );
  for (const { value, parsed } of EXPECTED) {
    const shown = value === null ? "null" : `"${value}"`;
    assert.ok(
      text.includes(
        `  parseRetryAfter(${shown}) -> ${parsed === undefined ? "undefined" : parsed}`,
      ),
      `missing Retry-After line for ${shown}`,
    );
  }
  assert.ok(
    text.includes(
      "  sender rule: on a 429 the parsed hint, clamped by maxRetryDelayMs, sets the wait before the next attempt; undefined — absent or unparsable — falls back to exponential backoff",
    ),
  );
  assert.ok(
    text.includes(
      "  sender rule: a hint past the Node timer ceiling (2^31 - 1 ms, ~24.8 days) waits the ceiling instead of misfiring after ~1ms — an over-large hint never becomes an immediate retry",
    ),
  );
  const dedupeAt = text.indexOf("Receiver dedupe (SettlementEventDedupe");
  const retryAt = text.indexOf("Retry-After parsing (parseRetryAfter");
  const disputeAt = text.indexOf("Dispute branch (DISPUTE");
  assert.ok(dedupeAt < retryAt && retryAt < disputeAt);
});

test("demo Retry-After segment is deterministic: two runs print byte-identical parsing lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf("Retry-After parsing (parseRetryAfter on a fixed clock):"),
      ls.indexOf("Dispute branch (DISPUTE -> quorum arbitration -> refund):") - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + fixed-now line + 9 corpus lines + two sender-rule
  // lines; every value is derived from the fixed corpus and the
  // injected fixed now alone, so no normalization is needed.
  assert.equal(segA.length, 13);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.retryAfterParsed, b.retryAfterParsed);
});

test("demo dispute branch reaches DISPUTED, is refused below quorum, then refunds at quorum", async () => {
  const { disputeEscrow, disputeQuorum, arbitrationRejection } = await runDemo();

  assert.equal(disputeEscrow.id, DEMO_DISPUTE_ESCROW_ID);
  assert.equal(disputeEscrow.state, "REFUNDED");
  assert.equal(disputeEscrow.isTerminal, true);
  // FUND -> SUBMIT_MILESTONE -> VERIFY_FAIL -> ARBITRATE_REFUND: exactly
  // 4 entries — the refused below-threshold attempt left no trace.
  assert.equal(disputeEscrow.history.length, 4);
  assert.deepEqual(
    disputeEscrow.history.map((h) => [h.event, h.from, h.to]),
    [
      ["FUND", "CREATED", "FUNDED"],
      ["SUBMIT_MILESTONE", "FUNDED", "MILESTONE_SUBMITTED"],
      ["VERIFY_FAIL", "MILESTONE_SUBMITTED", "DISPUTED"],
      ["ARBITRATE_REFUND", "DISPUTED", "REFUNDED"],
    ],
  );
  assert.equal(
    arbitrationRejection,
    `arbitration requires quorum: 1/${DEMO_QUORUM_THRESHOLD} approvals`,
  );
  // The arbitration entry carries the forwarded fixed actor + timestamp
  // and the auto-recorded quorum tally.
  const last = disputeEscrow.history[disputeEscrow.history.length - 1];
  assert.equal(last!.actor, DEMO_QUORUM_SIGNERS[1]);
  assert.equal(last!.at, DEMO_ARBITRATION_AT);
  assert.equal(
    last!.note,
    `Dispute upheld — refund the sponsor [quorum ${DEMO_QUORUM_THRESHOLD}/${DEMO_QUORUM_THRESHOLD} [${DEMO_QUORUM_SIGNERS[0]}, ${DEMO_QUORUM_SIGNERS[1]}]]`,
  );
  // Quorum: 2-of-3 reached, approval log on the fixed injected clock.
  assert.equal(disputeQuorum.threshold, DEMO_QUORUM_THRESHOLD);
  assert.equal(disputeQuorum.signerCount, DEMO_QUORUM_SIGNERS.length);
  assert.equal(disputeQuorum.approvalCount(), 2);
  assert.equal(disputeQuorum.hasQuorum(), true);
  assert.deepEqual(disputeQuorum.approvalLog(), [
    { signerId: DEMO_QUORUM_SIGNERS[0], at: DEMO_QUORUM_APPROVAL_ATS[0] },
    { signerId: DEMO_QUORUM_SIGNERS[1], at: DEMO_QUORUM_APPROVAL_ATS[1] },
  ]);
});

test("demo quorum restore preserves the mid-collection count across a JSON round-trip", async () => {
  const {
    disputeQuorum,
    quorumSnapshot,
    quorumRestoredApprovalCount,
    quorumRestoredHasQuorum,
  } = await runDemo();

  // The snapshot was taken after exactly one approval (arb-1 at the
  // first fixed approval timestamp), under the demo config.
  assert.equal(quorumSnapshot.v, 1);
  assert.equal(quorumSnapshot.threshold, DEMO_QUORUM_THRESHOLD);
  assert.deepEqual(quorumSnapshot.signers, [...DEMO_QUORUM_SIGNERS]);
  assert.deepEqual(quorumSnapshot.approvals, [
    { signerId: DEMO_QUORUM_SIGNERS[0], at: DEMO_QUORUM_APPROVAL_ATS[0] },
  ]);
  // The restore reproduced the pre-snapshot counting state exactly:
  // one approval, still below threshold.
  assert.equal(quorumRestoredApprovalCount, 1);
  assert.equal(quorumRestoredHasQuorum, false);
  // Independent cross-check: restoring the same snapshot again (fresh
  // JSON round-trip; a config without the injected clock — counting
  // without an expiry window never consults it) yields the same
  // state, and collection continues seamlessly to threshold.
  const independentlyRestored = restoreQuorum(
    { threshold: DEMO_QUORUM_THRESHOLD, signers: [...DEMO_QUORUM_SIGNERS] },
    JSON.parse(JSON.stringify(quorumSnapshot)),
  );
  assert.equal(independentlyRestored.approvalCount(), 1);
  assert.equal(independentlyRestored.hasQuorum(), false);
  assert.deepEqual(independentlyRestored.approvals(), [
    DEMO_QUORUM_SIGNERS[0],
  ]);
  independentlyRestored.approve(DEMO_QUORUM_SIGNERS[1]);
  assert.equal(independentlyRestored.approvalCount(), 2);
  assert.equal(independentlyRestored.hasQuorum(), true);
  // And the demo's own restored quorum is the one that finished the
  // arbitration: both fixed-timestamp approvals are in its log.
  assert.equal(disputeQuorum.approvalCount(), 2);
  assert.deepEqual(disputeQuorum.approvalLog(), [
    { signerId: DEMO_QUORUM_SIGNERS[0], at: DEMO_QUORUM_APPROVAL_ATS[0] },
    { signerId: DEMO_QUORUM_SIGNERS[1], at: DEMO_QUORUM_APPROVAL_ATS[1] },
  ]);
});

test("demo lines print the quorum snapshot restore segment between the first vote and the refused attempt", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.ok(
    text.includes(
      `  quorum snapshot: 1 approval(s) persisted via JSON round-trip (v1, threshold ${DEMO_QUORUM_THRESHOLD}, signers ${DEMO_QUORUM_SIGNERS.join(", ")})`,
    ),
  );
  assert.ok(
    text.includes(
      `  quorum restored: approvalCount 1/${DEMO_QUORUM_THRESHOLD} — hasQuorum: false (matches pre-snapshot 1/${DEMO_QUORUM_THRESHOLD} — hasQuorum: false)`,
    ),
  );
  // Position: after the first approval, before the below-threshold
  // refusal and the second approval (which lands on the restored
  // quorum).
  const firstVoteAt = text.indexOf(`  approve ${DEMO_QUORUM_SIGNERS[0]}`);
  const snapshotAt = text.indexOf("  quorum snapshot:");
  const restoredAt = text.indexOf("  quorum restored:");
  const refusalAt = text.indexOf('  dispatchArbitration("refund") rejected:');
  const secondVoteAt = text.indexOf(`  approve ${DEMO_QUORUM_SIGNERS[1]}`);
  assert.ok(
    firstVoteAt < snapshotAt &&
      snapshotAt < restoredAt &&
      restoredAt < refusalAt &&
      refusalAt < secondVoteAt,
  );
});

test("demo dispute quorum remaining approvals step down 2 -> 1 -> 0, collected + remaining = threshold", async () => {
  const {
    lines,
    quorumRemainingBeforeFirstVote,
    quorumRemainingAfterFirstVote,
    quorumRemainingAtThreshold,
  } = await runDemo();

  assert.equal(quorumRemainingBeforeFirstVote, 2);
  assert.equal(quorumRemainingAfterFirstVote, 1);
  assert.equal(quorumRemainingAtThreshold, 0);
  // Cross-check: collected + remaining = threshold at each moment
  // (0+2, 1+1, 2+0 against the demo's 2-of-3 threshold).
  assert.equal(0 + quorumRemainingBeforeFirstVote, DEMO_QUORUM_THRESHOLD);
  assert.equal(1 + quorumRemainingAfterFirstVote, DEMO_QUORUM_THRESHOLD);
  assert.equal(2 + quorumRemainingAtThreshold, DEMO_QUORUM_THRESHOLD);

  const text = lines.join("\n");
  const beforeLine = `  remaining approvals before first vote: 2 (collected 0 + remaining 2 = threshold ${DEMO_QUORUM_THRESHOLD})`;
  const afterLine = `  remaining approvals after first vote: 1 (collected 1 + remaining 1 = threshold ${DEMO_QUORUM_THRESHOLD})`;
  const atThresholdLine = `  remaining approvals at threshold: 0 (collected 2 + remaining 0 = threshold ${DEMO_QUORUM_THRESHOLD})`;
  assert.ok(text.includes(beforeLine));
  assert.ok(text.includes(afterLine));
  assert.ok(text.includes(atThresholdLine));
  // Position: before the first vote, between the first vote and the
  // snapshot restore, and right after the second vote that reaches
  // the threshold (before the refund dispatch).
  const firstVoteAt = text.indexOf(`  approve ${DEMO_QUORUM_SIGNERS[0]}`);
  const snapshotAt = text.indexOf("  quorum snapshot:");
  const secondVoteAt = text.indexOf(`  approve ${DEMO_QUORUM_SIGNERS[1]}`);
  const refundAt = text.indexOf("ARBITRATE_REFUND", secondVoteAt);
  assert.ok(
    text.indexOf(beforeLine) < firstVoteAt &&
      firstVoteAt < text.indexOf(afterLine) &&
      text.indexOf(afterLine) < snapshotAt &&
      secondVoteAt < text.indexOf(atThresholdLine) &&
      text.indexOf(atThresholdLine) < refundAt,
  );
  // Determinism: a second run prints the same three lines.
  const again = await runDemo();
  assert.deepEqual(
    [
      again.quorumRemainingBeforeFirstVote,
      again.quorumRemainingAfterFirstVote,
      again.quorumRemainingAtThreshold,
    ],
    [2, 1, 0],
  );
  const textAgain = again.lines.join("\n");
  assert.ok(textAgain.includes(beforeLine));
  assert.ok(textAgain.includes(afterLine));
  assert.ok(textAgain.includes(atThresholdLine));
});

test("demo signed quorum snapshot rejects a one-byte tamper, restores the original, and rejects expired and wrong-secret envelopes", async () => {
  const {
    quorumSignedEnvelope,
    quorumSignedTamperError,
    quorumSignedRestoredApprovalCount,
    quorumSignedRestoredHasQuorum,
    quorumSignedRestoredApprovals,
    quorumSignedExpiredError,
    quorumSignedWrongSecretError,
  } = await runDemo();

  // The sealed envelope: v1, no expiry, a 64-hex MAC, the two fixed
  // approvals at the fixed timestamps — and no secret inside it.
  assert.equal(quorumSignedEnvelope.v, 1);
  assert.equal(quorumSignedEnvelope.expiresAt, undefined);
  assert.match(quorumSignedEnvelope.mac, /^[0-9a-f]{64}$/);
  assert.equal(
    quorumSignedEnvelope.snapshot.threshold,
    DEMO_QUORUM_THRESHOLD,
  );
  assert.deepEqual(quorumSignedEnvelope.snapshot.signers, [
    ...DEMO_QUORUM_SIGNERS,
  ]);
  assert.deepEqual(quorumSignedEnvelope.snapshot.approvals, [
    { signerId: DEMO_QUORUM_SIGNERS[0], at: DEMO_QUORUM_APPROVAL_ATS[0] },
    { signerId: DEMO_QUORUM_SIGNERS[1], at: DEMO_QUORUM_APPROVAL_ATS[1] },
  ]);
  assert.equal(
    JSON.stringify(quorumSignedEnvelope).includes(DEMO_QUORUM_SIGNED_SECRET),
    false,
  );
  // One byte changed inside the snapshot fails the MAC before any
  // snapshot parsing.
  assert.equal(
    quorumSignedTamperError,
    DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR,
  );
  // The untampered envelope restores at the identical count.
  assert.equal(quorumSignedRestoredApprovalCount, 2);
  assert.equal(quorumSignedRestoredHasQuorum, true);
  assert.deepEqual(quorumSignedRestoredApprovals, [
    DEMO_QUORUM_SIGNERS[0],
    DEMO_QUORUM_SIGNERS[1],
  ]);
  // Expired and wrong-secret restores fail with their pinned errors.
  assert.equal(quorumSignedExpiredError, DEMO_QUORUM_SIGNED_EXPIRED_ERROR);
  assert.equal(
    quorumSignedWrongSecretError,
    DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR,
  );
  // Independent cross-check: restoring the same envelope again (fresh
  // JSON round-trip; a config without the injected clock — counting
  // without an expiry window never consults it) yields the same state.
  const independentlyRestored = restoreSignedQuorumSnapshot(
    { threshold: DEMO_QUORUM_THRESHOLD, signers: [...DEMO_QUORUM_SIGNERS] },
    JSON.parse(JSON.stringify(quorumSignedEnvelope)),
    DEMO_QUORUM_SIGNED_SECRET,
  );
  assert.equal(independentlyRestored.approvalCount(), 2);
  assert.equal(independentlyRestored.hasQuorum(), true);
  assert.deepEqual(independentlyRestored.approvals(), [
    DEMO_QUORUM_SIGNERS[0],
    DEMO_QUORUM_SIGNERS[1],
  ]);
  // And the same envelope under the wrong secret fails here too.
  assert.throws(
    () =>
      restoreSignedQuorumSnapshot(
        {
          threshold: DEMO_QUORUM_THRESHOLD,
          signers: [...DEMO_QUORUM_SIGNERS],
        },
        JSON.parse(JSON.stringify(quorumSignedEnvelope)),
        DEMO_QUORUM_SIGNED_WRONG_SECRET,
      ),
    /Quorum: signed snapshot MAC mismatch/,
  );
});

test("demo lines print the signed quorum snapshot segment after the dispute refund report", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.ok(
    text.includes(
      "Signed quorum snapshot (HMAC envelope — a rewritten snapshot fails at restore):",
    ),
  );
  assert.ok(
    text.includes(
      `  quorum: ${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length} arbitrators (${DEMO_QUORUM_SIGNERS.join(", ")}) — ${DEMO_QUORUM_SIGNERS[0]} and ${DEMO_QUORUM_SIGNERS[1]} approved at ${DEMO_QUORUM_APPROVAL_ATS[0]} / ${DEMO_QUORUM_APPROVAL_ATS[1]}, quorum 2/${DEMO_QUORUM_THRESHOLD} — hasQuorum: true`,
    ),
  );
  assert.match(
    text,
    /  exportSignedQuorumSnapshot\(\): v 1, mac [0-9a-f]{16}… \(64 lowercase hex chars, HMAC-SHA256 over the canonical snapshot under the demo secret — the secret is never printed or persisted\)/,
  );
  assert.ok(
    text.includes(
      `  tampered envelope rejected: one byte changed in the first approval's timestamp (${DEMO_QUORUM_APPROVAL_ATS[0]} -> 2026-03-07T12:00:00.001Z) throws "${DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR}" — a rewritten vote fails before any snapshot parsing`,
    ),
  );
  assert.ok(
    text.includes(
      `  original envelope restores: approvalCount 2/${DEMO_QUORUM_THRESHOLD} — hasQuorum: true, approvals [${DEMO_QUORUM_SIGNERS[0]}, ${DEMO_QUORUM_SIGNERS[1]}] identical to the sealed snapshot`,
    ),
  );
  assert.ok(
    text.includes(
      `  expired envelope rejected: sealed with expiresAt ${DEMO_QUORUM_SIGNED_EXPIRES_AT}, restore at ${new Date(DEMO_QUORUM_SIGNED_EXPIRED_NOW_MS).toISOString()} throws "${DEMO_QUORUM_SIGNED_EXPIRED_ERROR}"`,
    ),
  );
  assert.ok(
    text.includes(
      `  wrong secret rejected: restore under a different secret throws "${DEMO_QUORUM_SIGNED_MAC_MISMATCH_ERROR}" — a wrong key reads exactly like tampering`,
    ),
  );
  // Position: after the dispute refund report, before the batch section.
  const refundReportAt = text.indexOf("Settlement report (dispute refund):");
  const signedAt = text.indexOf("Signed quorum snapshot (HMAC envelope");
  const batchAt = text.indexOf(
    "Batch settlement reports (batch -> per-item isolation -> summary):",
  );
  assert.ok(refundReportAt < signedAt && signedAt < batchAt);
  // The secret is never printed anywhere in the output.
  assert.equal(text.includes(DEMO_QUORUM_SIGNED_SECRET), false);
});

test("demo signed quorum snapshot segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Signed quorum snapshot (HMAC envelope — a rewritten snapshot fails at restore):",
      ),
      // Ends at the signed-approvals segment (#1193), which now follows
      // this one — the blank line before it is the -1.
      ls.indexOf(
        "Signed quorum approvals (approveSigned — a vote counts only after its Ed25519 signature verifies):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + quorum line + export line + tamper line + restore line +
  // expired line + wrong-secret line; every value is hand-pinned from
  // the fixed quorum and secret, so no normalization is needed.
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.quorumSignedEnvelope,
    b.quorumSignedEnvelope,
  );
});

test("demo signed quorum approvals verify each vote, refuse a wrong-key signature, and refuse an unregistered signer", async () => {
  const {
    quorumSignedApprovalCount,
    quorumSignedApprovalHasQuorum,
    quorumSignedApprovalLog,
    quorumSignedApprovalWrongKeyError,
    quorumSignedApprovalNoKeyError,
  } = await runDemo();

  // Both signature-verified votes counted, at threshold.
  assert.equal(quorumSignedApprovalCount, 2);
  assert.equal(quorumSignedApprovalHasQuorum, true);
  // The log marks both votes verified, at the fixed approval timestamps.
  assert.deepEqual(quorumSignedApprovalLog, [
    {
      signerId: DEMO_QUORUM_SIGNERS[0],
      at: DEMO_QUORUM_APPROVAL_ATS[0],
      verified: true,
    },
    {
      signerId: DEMO_QUORUM_SIGNERS[1],
      at: DEMO_QUORUM_APPROVAL_ATS[1],
      verified: true,
    },
  ]);
  // A signature made with the wrong key is refused with the pinned
  // error and records nothing; a signer with no registered key is
  // refused before any verification is attempted.
  assert.equal(
    quorumSignedApprovalWrongKeyError,
    DEMO_QUORUM_SIGNED_WRONG_KEY_ERROR,
  );
  assert.equal(
    quorumSignedApprovalNoKeyError,
    DEMO_QUORUM_SIGNED_NO_KEY_ERROR,
  );
  // Independent cross-check: the same three calls against a fresh
  // quorum built directly from the library, with its own key pairs —
  // the pinned errors are the library's own words, not the demo's.
  const keyPair = generateKeyPairSync("ed25519");
  const wrongKeyPair = generateKeyPairSync("ed25519");
  const quorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => Date.parse(DEMO_QUORUM_APPROVAL_ATS[0]),
    signerPublicKeys: {
      [DEMO_QUORUM_SIGNERS[0]]: keyPair.publicKey,
    },
  });
  quorum.approveSigned(
    DEMO_QUORUM_SIGNERS[0],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[0]),
      keyPair.privateKey,
    ),
  );
  assert.equal(quorum.approvalCount(), 1);
  assert.deepEqual(quorum.approvalLog(), [
    {
      signerId: DEMO_QUORUM_SIGNERS[0],
      at: DEMO_QUORUM_APPROVAL_ATS[0],
      verified: true,
    },
  ]);
  assert.throws(
    () =>
      quorum.approveSigned(
        DEMO_QUORUM_SIGNERS[0],
        sign(
          null,
          approvalStatement(DEMO_QUORUM_SIGNERS[0]),
          wrongKeyPair.privateKey,
        ),
      ),
    /quorum signature verification failed for signer "arb-1"/,
  );
  assert.equal(quorum.approvalCount(), 1);
  assert.equal(quorum.approvalLog().length, 1);
  assert.throws(
    () =>
      quorum.approveSigned(
        DEMO_QUORUM_SIGNERS[1],
        sign(
          null,
          approvalStatement(DEMO_QUORUM_SIGNERS[1]),
          wrongKeyPair.privateKey,
        ),
      ),
    /quorum approveSigned: no public key registered for signer "arb-2"/,
  );
  assert.equal(quorum.approvalCount(), 1);
  assert.equal(quorum.approvalLog().length, 1);
});

test("demo lines print the signed quorum approvals segment after the signed quorum snapshot segment", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.ok(
    text.includes(
      "Signed quorum approvals (approveSigned — a vote counts only after its Ed25519 signature verifies):",
    ),
  );
  assert.ok(
    text.includes(
      `  quorum: ${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length} arbitrators (${DEMO_QUORUM_SIGNERS.join(", ")}) — ${DEMO_QUORUM_SIGNERS[0]} and ${DEMO_QUORUM_SIGNERS[1]} registered Ed25519 public keys, ${DEMO_QUORUM_SIGNERS[2]} has none`,
    ),
  );
  assert.ok(
    text.includes(
      `  approveSigned ${DEMO_QUORUM_SIGNERS[0]} quorum 1/${DEMO_QUORUM_THRESHOLD} — hasQuorum: false, log verified: [true]`,
    ),
  );
  assert.ok(
    text.includes(
      `  approveSigned ${DEMO_QUORUM_SIGNERS[1]} (wrong key) rejected: ${DEMO_QUORUM_SIGNED_WRONG_KEY_ERROR} — no vote recorded (quorum still 1/${DEMO_QUORUM_THRESHOLD}, log still 1 entry)`,
    ),
  );
  assert.ok(
    text.includes(
      `  approveSigned ${DEMO_QUORUM_SIGNERS[2]} (no key) rejected: ${DEMO_QUORUM_SIGNED_NO_KEY_ERROR}`,
    ),
  );
  assert.ok(
    text.includes(
      `  approveSigned ${DEMO_QUORUM_SIGNERS[1]} quorum 2/${DEMO_QUORUM_THRESHOLD} — hasQuorum: true, log verified: [true, true]`,
    ),
  );
  // Position: after the signed quorum snapshot segment, before the
  // time-travel segment.
  const signedSnapshotAt = text.indexOf(
    "Signed quorum snapshot (HMAC envelope",
  );
  const signedApprovalsAt = text.indexOf(
    "Signed quorum approvals (approveSigned",
  );
  const stateAtAt = text.indexOf("Time travel (Escrow.stateAt");
  assert.ok(
    signedSnapshotAt < signedApprovalsAt && signedApprovalsAt < stateAtAt,
  );
});

test("demo signed quorum approvals segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Signed quorum approvals (approveSigned — a vote counts only after its Ed25519 signature verifies):",
      ),
      ls.indexOf(
        "Verified-only arbitration (requireVerifiedApprovals — only Ed25519-verified votes count toward the quorum):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + quorum line + valid-vote line + wrong-key line + no-key
  // line + second-vote line; the key pairs are fresh on every run but
  // never printed, so no normalization is needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.quorumSignedApprovalLog,
    b.quorumSignedApprovalLog,
  );
});

test("demo verified-only arbitration refuses a plain-claim quorum, then releases after an in-place upgrade", async () => {
  const {
    verifiedArbitrationEscrow,
    verifiedArbitrationRejection,
    verifiedArbitrationVerifiedCountBefore,
    verifiedArbitrationVerifiedCountAfter,
    verifiedArbitrationPlainCount,
    verifiedArbitrationHistoryBeforeAttempt,
    verifiedArbitrationHistoryAfterAttempt,
    verifiedArbitrationLog,
    verifiedArbitrationReleaseNote,
  } = await runDemo();

  // The plain count had already reached threshold, but only one of
  // the two votes was signature-verified, so the verified-only gate
  // refused with the pinned error — and the refusal left the escrow
  // untouched: same state, same 3-entry history.
  assert.equal(
    verifiedArbitrationRejection,
    DEMO_VERIFIED_ARBITRATION_REJECTION,
  );
  assert.equal(verifiedArbitrationVerifiedCountBefore, 1);
  assert.equal(verifiedArbitrationPlainCount, 2);
  assert.equal(verifiedArbitrationHistoryBeforeAttempt, 3);
  assert.equal(verifiedArbitrationHistoryAfterAttempt, 3);
  // After the in-place upgrade both votes are verified, the same
  // call releases the escrow, and the audit note records only the
  // verified signers — the plain claim never appears in it.
  assert.equal(verifiedArbitrationVerifiedCountAfter, 2);
  assert.deepEqual(verifiedArbitrationLog, [
    {
      signerId: DEMO_QUORUM_SIGNERS[0],
      at: DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[0],
      verified: true,
    },
    {
      signerId: DEMO_QUORUM_SIGNERS[1],
      at: DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[1],
      verified: true,
    },
  ]);
  assert.equal(verifiedArbitrationEscrow.state, "RELEASED");
  assert.equal(verifiedArbitrationEscrow.history.length, 4);
  assert.equal(
    verifiedArbitrationEscrow.history[3]!.event,
    "ARBITRATE_RELEASE",
  );
  assert.equal(
    verifiedArbitrationReleaseNote,
    `${DEMO_VERIFIED_ARBITRATION_NOTE} [quorum 2/2 [${DEMO_QUORUM_SIGNERS[0]}, ${DEMO_QUORUM_SIGNERS[1]}]]`,
  );
  // Independent cross-check: the same mixed quorum against a fresh
  // DISPUTED escrow built directly from the library — the pinned
  // error is the library's own words, not the demo's, and the
  // upgrade-then-release path is the library's own behavior.
  const keyPairs = {
    [DEMO_QUORUM_SIGNERS[0]]: generateKeyPairSync("ed25519"),
    [DEMO_QUORUM_SIGNERS[1]]: generateKeyPairSync("ed25519"),
  };
  let tick = 0;
  const quorum = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[
          Math.min(
            tick++,
            DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS.length - 1,
          )
        ]!,
      ),
    signerPublicKeys: {
      [DEMO_QUORUM_SIGNERS[0]]: keyPairs[DEMO_QUORUM_SIGNERS[0]].publicKey,
      [DEMO_QUORUM_SIGNERS[1]]: keyPairs[DEMO_QUORUM_SIGNERS[1]].publicKey,
    },
  });
  const escrow = new Escrow(DEMO_VERIFIED_ARBITRATION_ESCROW_ID);
  escrow.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_VERIFIED_ARBITRATION_FUND_AT,
  });
  escrow.dispatch("SUBMIT_MILESTONE", "Deliverable URLs + IPFS metadata hash", undefined, {
    actor: "creator",
    at: DEMO_VERIFIED_ARBITRATION_SUBMIT_AT,
  });
  escrow.dispatch(
    "VERIFY_FAIL",
    "KPIs missed — verification failed, dispute opened",
    undefined,
    { actor: "oracle", at: DEMO_VERIFIED_ARBITRATION_VERIFY_FAIL_AT },
  );
  quorum.approveSigned(
    DEMO_QUORUM_SIGNERS[0],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[0]),
      keyPairs[DEMO_QUORUM_SIGNERS[0]].privateKey,
    ),
  );
  quorum.approve(DEMO_QUORUM_SIGNERS[1]);
  assert.equal(quorum.verifiedApprovalCount(), 1);
  assert.equal(quorum.approvalCount(), 2);
  assert.equal(quorum.hasQuorum(), true);
  assert.throws(
    () =>
      dispatchArbitration(
        escrow,
        quorum,
        "release",
        DEMO_VERIFIED_ARBITRATION_NOTE,
        {
          actor: DEMO_QUORUM_SIGNERS[0],
          at: DEMO_VERIFIED_ARBITRATION_ATTEMPT_AT,
          requireVerifiedApprovals: true,
        },
      ),
    /arbitration requires quorum: 1\/2 verified approvals/,
  );
  assert.equal(escrow.state, "DISPUTED");
  assert.equal(escrow.history.length, 3);
  quorum.approveSigned(
    DEMO_QUORUM_SIGNERS[1],
    sign(
      null,
      approvalStatement(DEMO_QUORUM_SIGNERS[1]),
      keyPairs[DEMO_QUORUM_SIGNERS[1]].privateKey,
    ),
  );
  assert.equal(quorum.verifiedApprovalCount(), 2);
  assert.deepEqual(quorum.approvalLog(), [
    {
      signerId: DEMO_QUORUM_SIGNERS[0],
      at: DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[0],
      verified: true,
    },
    {
      signerId: DEMO_QUORUM_SIGNERS[1],
      at: DEMO_VERIFIED_ARBITRATION_APPROVAL_ATS[1],
      verified: true,
    },
  ]);
  assert.equal(
    dispatchArbitration(
      escrow,
      quorum,
      "release",
      DEMO_VERIFIED_ARBITRATION_NOTE,
      {
        actor: DEMO_QUORUM_SIGNERS[0],
        at: DEMO_VERIFIED_ARBITRATION_RELEASE_AT,
        requireVerifiedApprovals: true,
      },
    ),
    "RELEASED",
  );
  assert.equal(escrow.history.length, 4);
});

test("demo lines print the verified-only arbitration segment after the signed quorum approvals segment", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.ok(
    text.includes(
      "Verified-only arbitration (requireVerifiedApprovals — only Ed25519-verified votes count toward the quorum):",
    ),
  );
  assert.ok(
    text.includes(
      `  Escrow ${DEMO_VERIFIED_ARBITRATION_ESCROW_ID}: DISPUTED (funded 10630, milestone failed verification)`,
    ),
  );
  assert.ok(
    text.includes(
      `  approveSigned ${DEMO_QUORUM_SIGNERS[0]} quorum 1/${DEMO_QUORUM_THRESHOLD} — verified 1/${DEMO_QUORUM_THRESHOLD}, hasQuorum: false`,
    ),
  );
  assert.ok(
    text.includes(
      `  approve ${DEMO_QUORUM_SIGNERS[1]} (unverified claim) quorum 2/${DEMO_QUORUM_THRESHOLD} — verified 1/${DEMO_QUORUM_THRESHOLD}, hasQuorum: true`,
    ),
  );
  assert.ok(
    text.includes(
      `  dispatchArbitration("release", requireVerifiedApprovals: true) rejected: ${DEMO_VERIFIED_ARBITRATION_REJECTION} — escrow unchanged at DISPUTED (history 3 -> 3 entries)`,
    ),
  );
  assert.ok(
    text.includes(
      `  approveSigned ${DEMO_QUORUM_SIGNERS[1]} (in-place upgrade) quorum 2/${DEMO_QUORUM_THRESHOLD} — verified 2/${DEMO_QUORUM_THRESHOLD}, hasQuorum: true`,
    ),
  );
  assert.ok(
    text.includes(
      `  dispatchArbitration("release", requireVerifiedApprovals: true) released: ${"ARBITRATE_RELEASE".padEnd(18)} ${"DISPUTED".padEnd(19)} -> RELEASED  (${DEMO_QUORUM_SIGNERS[0]}) — note "${DEMO_VERIFIED_ARBITRATION_NOTE} [quorum 2/2 [${DEMO_QUORUM_SIGNERS[0]}, ${DEMO_QUORUM_SIGNERS[1]}]]"`,
    ),
  );
  // Position: after the signed quorum approvals segment, before the
  // time-travel segment.
  const signedApprovalsAt = text.indexOf(
    "Signed quorum approvals (approveSigned",
  );
  const verifiedArbitrationAt = text.indexOf(
    "Verified-only arbitration (requireVerifiedApprovals",
  );
  const stateAtAt = text.indexOf("Time travel (Escrow.stateAt");
  assert.ok(
    signedApprovalsAt < verifiedArbitrationAt &&
      verifiedArbitrationAt < stateAtAt,
  );
});

test("demo verified-only arbitration segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Verified-only arbitration (requireVerifiedApprovals — only Ed25519-verified votes count toward the quorum):",
      ),
      ls.indexOf(
        "Time travel (Escrow.stateAt — the state an escrow was in at a moment, read off the append-only audit history):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + escrow line + verified-vote line + plain-claim line +
  // refused-attempt line + upgrade line + release line; the key pairs
  // are fresh on every run but never printed, so no normalization is
  // needed.
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.verifiedArbitrationEscrow.history,
    b.verifiedArbitrationEscrow.history,
  );
  assert.deepEqual(
    a.verifiedArbitrationLog,
    b.verifiedArbitrationLog,
  );
});

test("demo stateAt answers the five fixed moments and refuses an unparseable time", async () => {
  const {
    stateAtEscrow,
    stateAtBeforeFund,
    stateAtAtFund,
    stateAtMidMilestone,
    stateAtAtPartialRelease,
    stateAtAfterRelease,
    stateAtFromHistoryMidMilestone,
    stateAtInvalidTimeError,
  } = await runDemo();

  // The segment's escrow: FUND -> SUBMIT_MILESTONE -> PARTIAL_RELEASE,
  // ending FUNDED with 3 history entries — the release re-opens it.
  assert.equal(stateAtEscrow.id, DEMO_STATE_AT_ESCROW_ID);
  assert.equal(stateAtEscrow.state, "FUNDED");
  assert.equal(stateAtEscrow.history.length, 3);
  assert.deepEqual(
    stateAtEscrow.history.map((entry) => entry.event),
    ["FUND", "SUBMIT_MILESTONE", "PARTIAL_RELEASE"],
  );
  assert.equal(stateAtEscrow.history[2]!.amount, 1000);
  // Before the first entry the escrow had not moved yet.
  assert.equal(stateAtBeforeFund, "CREATED");
  // Exactly on the FUND entry: the boundary is inclusive.
  assert.equal(stateAtAtFund, "FUNDED");
  // Between SUBMIT_MILESTONE and PARTIAL_RELEASE.
  assert.equal(stateAtMidMilestone, "MILESTONE_SUBMITTED");
  // Exactly on the PARTIAL_RELEASE entry, and after the last entry.
  assert.equal(stateAtAtPartialRelease, "FUNDED");
  assert.equal(stateAtAfterRelease, "FUNDED");
  // The module-level query over the raw log agrees.
  assert.equal(stateAtFromHistoryMidMilestone, "MILESTONE_SUBMITTED");
  // An unparseable time fails fast with the pinned error.
  assert.equal(
    stateAtInvalidTimeError,
    DEMO_STATE_AT_INVALID_TIME_ERROR,
  );
  // Independent cross-checks: the same instants queried directly on
  // the returned escrow, including a Date object input, and the
  // module-level form over a JSON round-tripped copy of the history.
  assert.equal(
    stateAtEscrow.stateAt(new Date(DEMO_STATE_AT_MID_MILESTONE)),
    "MILESTONE_SUBMITTED",
  );
  assert.equal(
    stateAtFromHistory(
      JSON.parse(JSON.stringify(stateAtEscrow.history)),
      DEMO_STATE_AT_BEFORE_FUND,
    ),
    "CREATED",
  );
  assert.throws(
    () => stateAtEscrow.stateAt(DEMO_STATE_AT_INVALID_TIME),
    /invalid stateAt time: expected a valid Date or ISO-8601 string, got not-a-date/,
  );
});

test("demo lines print the stateAt segment after the signed quorum snapshot segment", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.ok(
    text.includes(
      "Time travel (Escrow.stateAt — the state an escrow was in at a moment, read off the append-only audit history):",
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_STATE_AT_ESCROW_ID}: FUND ${DEMO_STATE_AT_FUND_AT} -> SUBMIT_MILESTONE ${DEMO_STATE_AT_SUBMIT_AT} -> PARTIAL_RELEASE ${DEMO_STATE_AT_PARTIAL_RELEASE_AMOUNT} at ${DEMO_STATE_AT_PARTIAL_RELEASE_AT} (final state FUNDED, 3 history entries)`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAt(${DEMO_STATE_AT_BEFORE_FUND}) = CREATED — before the first entry, the escrow had not moved yet`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAt(${DEMO_STATE_AT_FUND_AT}) = FUNDED — exactly on the FUND entry: the boundary is inclusive, the entry's effect is already visible`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAt(${DEMO_STATE_AT_MID_MILESTONE}) = MILESTONE_SUBMITTED — between SUBMIT_MILESTONE and PARTIAL_RELEASE`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAt(${DEMO_STATE_AT_PARTIAL_RELEASE_AT}) = FUNDED — exactly on the PARTIAL_RELEASE entry: back to FUNDED, the release re-opens the escrow`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAt(${DEMO_STATE_AT_AFTER_RELEASE}) = FUNDED — after the last entry, the current state`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAtFromHistory(history, ${DEMO_STATE_AT_MID_MILESTONE}) = MILESTONE_SUBMITTED — the same query over the raw log, no Escrow instance needed`,
    ),
  );
  assert.ok(
    text.includes(
      `  stateAt("${DEMO_STATE_AT_INVALID_TIME}") throws "${DEMO_STATE_AT_INVALID_TIME_ERROR}" — an unparseable time fails fast instead of guessing a state`,
    ),
  );
  // Position: after the signed quorum snapshot segment, before the
  // batch section.
  const signedAt = text.indexOf("Signed quorum snapshot (HMAC envelope");
  const stateAtAt = text.indexOf("Time travel (Escrow.stateAt");
  const batchAt = text.indexOf(
    "Batch settlement reports (batch -> per-item isolation -> summary):",
  );
  assert.ok(signedAt < stateAtAt && stateAtAt < batchAt);
});

test("demo stateAt segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Time travel (Escrow.stateAt — the state an escrow was in at a moment, read off the append-only audit history):",
      ),
      ls.indexOf(
        "Batch settlement reports (batch -> per-item isolation -> summary):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + chain line + five stateAt lines + the module-level line
  // + the invalid-time line; every value is hand-pinned from the
  // fixed escrow and timestamps, so no normalization is needed.
  assert.equal(segA.length, 9);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.stateAtEscrow.history,
    b.stateAtEscrow.history,
  );
});

test("demo dispute refund report returns the full deposit to the sponsor", async () => {
  const { disputeReport } = await runDemo();

  assert.equal(disputeReport.escrowId, DEMO_DISPUTE_ESCROW_ID);
  assert.equal(disputeReport.outcome, "refunded");
  assert.ok(disputeReport.balanced);
  assert.equal(disputeReport.totalInflow, 10630);
  assert.equal(disputeReport.totalOutflow, 10630);
  const byParty = Object.fromEntries(
    disputeReport.parties.map((p) => [p.party, p.net]),
  );
  assert.deepEqual(byParty, { sponsor: 0, creator: 0, platform: 0, referrer: 0 });
});

test("demo lines print the dispute / quorum / refund branch", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(text, /Dispute branch \(DISPUTE -> quorum arbitration -> refund\):/);
  assert.ok(text.includes(`Escrow ${DEMO_DISPUTE_ESCROW_ID}: CREATED`));
  assert.ok(text.includes("same M-of-N rule"));
  assert.match(text, /VERIFY_FAIL +MILESTONE_SUBMITTED +-> DISPUTED/);
  assert.ok(
    text.includes(
      `  approve ${DEMO_QUORUM_SIGNERS[0]}        quorum 1/${DEMO_QUORUM_THRESHOLD} — hasQuorum: false`,
    ),
  );
  assert.ok(
    text.includes(
      '  dispatchArbitration("refund") rejected: arbitration requires quorum: 1/2 approvals — escrow unchanged at DISPUTED (history 3 -> 3 entries)',
    ),
  );
  assert.ok(
    text.includes(
      `  approve ${DEMO_QUORUM_SIGNERS[1]}        quorum 2/${DEMO_QUORUM_THRESHOLD} — hasQuorum: true`,
    ),
  );
  assert.match(text, /ARBITRATE_REFUND +DISPUTED +-> REFUNDED/);
  assert.match(text, /Final state: REFUNDED \(terminal: true\)/);
  assert.match(text, /Settlement report \(dispute refund\):/);
  assert.ok(text.includes(`Outcome: refunded`));
});

test("demo rebuilds the same settlement webhook with the same deterministic eventId and signature, and the receiver dedupe drops the rebuild", async () => {
  const {
    report,
    disputeReport,
    webhookDeterministicFirst,
    webhookDeterministicSecond,
    webhookDeterministicOther,
    webhookDeterministicExplicit,
    webhookDeterministicDedupeFirst,
    webhookDeterministicDedupeSecond,
  } = await runDemo();

  // The derived default is pinned from the reports' own anchors —
  // `settlement-<escrowId>-<terminalSeq>-<first 12 hex of
  // terminalHash>` — never hard-coded, so a change to the anchor
  // stamping surfaces here.
  assert.equal(
    webhookDeterministicFirst.payload.eventId,
    `settlement-${report.escrowId}-${report.terminalSeq}-${report.terminalHash?.slice(0, 12)}`,
  );
  assert.equal(
    webhookDeterministicOther.payload.eventId,
    `settlement-${disputeReport.escrowId}-${disputeReport.terminalSeq}-${disputeReport.terminalHash?.slice(0, 12)}`,
  );
  // Same settlement, rebuilt under identical options: same id, same
  // signature — a redelivery, not a second settlement.
  assert.equal(
    webhookDeterministicSecond.payload.eventId,
    webhookDeterministicFirst.payload.eventId,
  );
  assert.equal(
    webhookDeterministicSecond.signature,
    webhookDeterministicFirst.signature,
  );
  // A different settlement derives a different id, and an explicit
  // eventId still overrides the derived default.
  assert.notEqual(
    webhookDeterministicOther.payload.eventId,
    webhookDeterministicFirst.payload.eventId,
  );
  assert.equal(
    webhookDeterministicExplicit.payload.eventId,
    DEMO_WEBHOOK_EVENT_ID,
  );
  // The receiver dedupe books the first build and drops the rebuild.
  assert.equal(webhookDeterministicDedupeFirst, false);
  assert.equal(webhookDeterministicDedupeSecond, true);
  // Independent re-verification of the derived-id webhook agrees.
  assert.ok(
    verifySettlementWebhook(
      JSON.stringify(webhookDeterministicFirst.payload),
      webhookDeterministicFirst.signature,
      DEMO_WEBHOOK_SECRET,
    ),
  );

  // Lines: the section prints between the dispute refund report and
  // the signed quorum snapshot segment, and two runs print it
  // byte-identically.
  const a = await runDemo();
  const b = await runDemo();
  const sectionStart =
    "Settlement webhook deterministic eventId (same settlement rebuilt, no eventId option):";
  const sectionEnd =
    "Signed quorum snapshot (HMAC envelope — a rewritten snapshot fails at restore):";
  for (const run of [a, b]) {
    const text = run.lines.join("\n");
    assert.match(
      text,
      /Settlement webhook deterministic eventId \(same settlement rebuilt, no eventId option\):/,
    );
    assert.ok(
      text.includes(
        `  first build:  eventId ${webhookDeterministicFirst.payload.eventId} (signature ${webhookDeterministicFirst.signature})`,
      ),
    );
    assert.ok(
      text.includes(
        `  second build: eventId ${webhookDeterministicSecond.payload.eventId} — identical eventId and signature (a rebuild re-issues the notification, it is not a new settlement)`,
      ),
    );
    assert.ok(
      text.includes(
        `  other escrow: eventId ${webhookDeterministicOther.payload.eventId} (a different settlement derives a different id)`,
      ),
    );
    assert.ok(
      text.includes(
        `  explicit eventId: ${DEMO_WEBHOOK_EVENT_ID} (an explicit eventId still overrides the derived default)`,
      ),
    );
    assert.ok(
      text.includes(
        "  receiver dedupe: first delivery new (false), rebuild duplicate (true) — the rebuild is dropped, not booked twice",
      ),
    );
    // Position: after the dispute refund report, before the signed
    // quorum snapshot segment.
    const disputeAt = text.indexOf("Settlement report (dispute refund):");
    const sectionAt = text.indexOf(sectionStart);
    const quorumAt = text.indexOf(sectionEnd);
    assert.ok(disputeAt !== -1 && sectionAt > disputeAt);
    assert.ok(quorumAt !== -1 && sectionAt < quorumAt);
  }
  assert.deepEqual(
    a.lines.slice(
      a.lines.indexOf(sectionStart),
      a.lines.indexOf(sectionEnd),
    ),
    b.lines.slice(
      b.lines.indexOf(sectionStart),
      b.lines.indexOf(sectionEnd),
    ),
  );
});

test("demo batch section isolates the still-FUNDED escrow's error and still reports the escrow after it", async () => {
  const { pendingEscrow, batchResults } = await runDemo();

  assert.equal(pendingEscrow.id, DEMO_PENDING_ESCROW_ID);
  assert.equal(pendingEscrow.state, "FUNDED");
  assert.equal(pendingEscrow.isTerminal, false);
  // Batch order is released -> pending (error) -> refunded: the error
  // sits in the middle, and the entry after it still produced a report.
  assert.equal(batchResults.length, 3);
  assert.deepEqual(
    batchResults.map((r) => r.escrowId),
    [DEMO_ESCROW_ID, DEMO_PENDING_ESCROW_ID, DEMO_DISPUTE_ESCROW_ID],
  );
  assert.equal(batchResults[0]!.report?.outcome, "released");
  assert.equal(batchResults[0]!.error, undefined);
  assert.equal(batchResults[1]!.report, undefined);
  assert.equal(
    batchResults[1]!.error,
    `cannot build settlement report for ${DEMO_PENDING_ESCROW_ID}: escrow is in FUNDED, no settlement has happened yet`,
  );
  assert.equal(batchResults[2]!.report?.outcome, "refunded");
  assert.equal(batchResults[2]!.error, undefined);
});

test("demo batch summary aggregates only the successful reports (hand-computed totals)", async () => {
  const { batchSummary } = await runDemo();

  // Golden deposit 10,630 on both terminal escrows; the FUNDED error
  // entry is counted but contributes nothing to any money figure.
  assert.equal(batchSummary.total, 3);
  assert.equal(batchSummary.reports, 2);
  assert.equal(batchSummary.errors, 1);
  assert.deepEqual(batchSummary.outcomes, {
    released: 1,
    refunded: 1,
    expired: 0,
    split: 0,
    "partially-released": 0,
  });
  assert.equal(batchSummary.totalDeposit, 21260);
  assert.equal(batchSummary.totalInflow, 21260);
  assert.equal(batchSummary.totalOutflow, 21260);
  // Both successful reports are fully settled (full release + full
  // refund), so neither carries a `remaining` and the still-locked
  // remainder is 0 — not deposit minus outflow, which would also read
  // 0 here but is the wrong read on a partially-released batch.
  assert.equal(batchSummary.totalRemaining, 0);
  assert.equal(batchSummary.balanced, true);
  // Sponsor: -10,630 on the release, 0 net on the refund (in = out).
  // Creator 10,098.50 and platform 531.50 come from the release only.
  const byParty = Object.fromEntries(
    batchSummary.parties.map((p) => [p.party, p.net]),
  );
  assert.deepEqual(byParty, {
    sponsor: -10630,
    creator: 10098.5,
    platform: 531.5,
    referrer: 0,
  });
});

test("demo lines print the batch reports + summary section", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Batch settlement reports \(batch -> per-item isolation -> summary\):/,
  );
  assert.ok(
    text.includes(
      `  ${DEMO_ESCROW_ID}: report — outcome released, deposit 10630, balanced true`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_PENDING_ESCROW_ID}: error — cannot build settlement report for ${DEMO_PENDING_ESCROW_ID}: escrow is in FUNDED, no settlement has happened yet`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_DISPUTE_ESCROW_ID}: report — outcome refunded, deposit 10630, balanced true`,
    ),
  );
  assert.ok(
    text.includes(
      "  summary: 3 escrows — 2 reports, 1 error (released 1, refunded 1, expired 0)",
    ),
  );
  assert.ok(
    text.includes(
      "  summary totals: deposit 21260, inflow 21260, outflow 21260, remaining 0 — balanced ✓",
    ),
  );
  assert.ok(
    text.includes(
      "  summary parties: sponsor net -10630, creator net 10098.5, platform net 531.5, referrer net 0",
    ),
  );
});

test("demo batch summary exports round-trip through CSV/JSON and diffs against a re-settled batch", async () => {
  const {
    batchSummary,
    batchSummaryText,
    batchSummaryCsv,
    batchSummaryCsvImported,
    batchSummaryJson,
    batchSummaryJsonImported,
    summaryDiffEscrow,
    batchSummaryAfter,
    batchSummaryDiff,
    batchSummaryCsvDamagedError,
    lines,
  } = await runDemo();

  // The text form is the human-readable summary: same counts and
  // totals as the object, with the two-decimal money spellings.
  assert.ok(batchSummaryText.includes("Settlement reports summary"));
  assert.ok(batchSummaryText.includes("Reports: 2 (errors: 1)"));
  assert.ok(batchSummaryText.includes("Released: 1"));
  assert.ok(batchSummaryText.includes("Refunded: 1"));
  assert.ok(batchSummaryText.includes("Total deposit: 21260.00"));
  assert.ok(batchSummaryText.includes("Balanced: true"));
  // Independent re-derivation: the text form re-rendered from the
  // summary object through the library equals the demo's copy.
  assert.equal(renderSettlementReportsSummary(batchSummary), batchSummaryText);

  // CSV: the pinned header, then the import reads it back to the
  // same summary and re-renders byte-identically (independent
  // re-derivation through the library, not the demo's own copy).
  assert.equal(
    batchSummaryCsv.split("\n")[0],
    "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced",
  );
  assert.deepEqual(batchSummaryCsvImported, batchSummary);
  assert.equal(
    renderSettlementReportsSummaryCsv(batchSummaryCsvImported),
    batchSummaryCsv,
  );
  // JSON: the same round-trip, with amounts as numbers.
  assert.deepEqual(batchSummaryJsonImported, batchSummary);
  assert.equal(
    renderSettlementReportsSummaryJson(batchSummaryJsonImported),
    batchSummaryJson,
  );
  assert.equal(
    (JSON.parse(batchSummaryJson) as { totalDeposit: unknown }).totalDeposit,
    21260,
  );

  // The fourth escrow settled after the batch: released on the golden
  // deposit at the standard fee, on the pinned fixed clock.
  assert.equal(summaryDiffEscrow.id, DEMO_SUMMARY_DIFF_ID);
  assert.equal(summaryDiffEscrow.state, "RELEASED");
  assert.deepEqual(
    summaryDiffEscrow.history.map((entry) => entry.at),
    [
      DEMO_SUMMARY_DIFF_FUND_AT,
      DEMO_SUMMARY_DIFF_SUBMIT_AT,
      DEMO_SUMMARY_DIFF_VERIFY_PASS_AT,
      DEMO_SUMMARY_DIFF_RELEASE_AT,
    ],
  );
  assert.equal(batchSummaryAfter.total, 4);
  assert.equal(batchSummaryAfter.reports, 3);
  assert.equal(batchSummaryAfter.errors, 1);
  assert.deepEqual(batchSummaryAfter.outcomes, {
    released: 2,
    refunded: 1,
    expired: 0,
    split: 0,
    "partially-released": 0,
  });
  assert.equal(batchSummaryAfter.totalDeposit, 31890);
  assert.equal(batchSummaryAfter.totalRemaining, 0);
  assert.equal(batchSummaryAfter.balanced, true);

  // The diff moves in both dimensions — status and money — and the
  // unchanged fields stay out. The diff recomputed from the two
  // summaries through the library equals the demo's own.
  assert.deepEqual(
    batchSummaryDiff,
    diffSettlementReportsSummaries(batchSummary, batchSummaryAfter),
  );
  assert.deepEqual(Object.keys(batchSummaryDiff).sort(), [
    "byCurrencyChanged",
    "outcomesChanged",
    "partiesChanged",
    "reportsChanged",
    "totalChanged",
    "totalDepositChanged",
    "totalInflowChanged",
    "totalOutflowChanged",
  ]);
  assert.deepEqual(batchSummaryDiff.totalChanged, { from: 3, to: 4 });
  assert.deepEqual(batchSummaryDiff.reportsChanged, { from: 2, to: 3 });
  assert.equal(batchSummaryDiff.outcomesChanged?.to.released, 2);
  assert.deepEqual(batchSummaryDiff.totalDepositChanged, {
    from: 21260,
    to: 31890,
  });
  assert.deepEqual(
    batchSummaryDiff.partiesChanged?.changed.map((entry) => entry.role),
    ["sponsor", "creator", "platform"],
  );
  assert.deepEqual(
    batchSummaryDiff.byCurrencyChanged?.changed.map(
      (entry) => entry.currency,
    ),
    ["UNSPECIFIED"],
  );
  assert.deepEqual(
    diffSettlementReportsSummaries(batchSummary, batchSummary),
    {},
  );

  // The tampered header is refused verbatim.
  assert.equal(
    batchSummaryCsvDamagedError,
    'cannot parse settlement reports summary CSV: header must be exactly "section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced"',
  );

  // Printed lines: the section header, the text title, the CSV header,
  // both round-trip lines, the diff line, and the damaged-CSV line —
  // and the section sits between the batch summary and the
  // unreconciled segment.
  const text = lines.join("\n");
  assert.match(
    text,
    /Batch settlement summary as text, CSV and JSON \(export -> import -> diff\):/,
  );
  assert.ok(
    text.includes("Settlement reports summary\nReports: 2 (errors: 1)"),
  );
  assert.ok(
    text.includes(
      "  section,key,count,total,reports,errors,totalDeposit,totalInflow,totalOutflow,totalRemaining,net,balanced",
    ),
  );
  assert.ok(
    text.includes(
      "  CSV round-trip: parseSettlementReportsSummaryCsv(csv) deep-equals the summary and re-renders byte-identically",
    ),
  );
  assert.ok(
    text.includes(
      "  JSON round-trip: parseSettlementReportsSummaryJson(json) deep-equals the summary and re-renders byte-identically",
    ),
  );
  assert.ok(
    text.includes(
      `  summary diff (one more escrow settled — ${DEMO_SUMMARY_DIFF_ID} released at 500 bps): total 3 -> 4, reports 2 -> 3, released 1 -> 2, deposit 21260 -> 31890, inflow/outflow 21260 -> 31890`,
    ),
  );
  assert.ok(
    text.includes(
      '  damaged CSV rejected: header tampered (section -> sectio) -> "cannot parse settlement reports summary CSV: header must be exactly',
    ),
  );
  const summaryAt = text.indexOf(
    "Batch settlement reports (batch -> per-item isolation -> summary):",
  );
  const exportAt = text.indexOf(
    "Batch settlement summary as text, CSV and JSON (export -> import -> diff):",
  );
  const unreconciledAt = text.indexOf(
    "Unreconciled settlements (unreconciledSettlements over the day-end batch):",
  );
  assert.ok(summaryAt < exportAt && exportAt < unreconciledAt);

  // Determinism: a second run prints the same section byte for byte.
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Batch settlement summary as text, CSV and JSON (export -> import -> diff):",
      ),
      ls.indexOf(
        "Unreconciled settlements (unreconciledSettlements over the day-end batch):",
      ) - 1,
    );
  const second = await runDemo();
  assert.deepEqual(segment(second.lines), segment(lines));
  assert.deepEqual(second.batchSummaryDiff, batchSummaryDiff);
});

test("demo unreconciled settlements flags the releases missing payment evidence", async () => {
  const {
    escrow,
    pendingEscrow,
    disputeEscrow,
    unreconciledRefEscrow,
    unreconciledArbEscrow,
    unreconciledSettlementIds,
  } = await runDemo();

  // In batch order: the main escrow (RELEASED, no ref) first, then
  // the arbitration release — the with-ref release, the still-FUNDED
  // escrow, and the refunded escrow are excluded.
  assert.deepEqual(unreconciledSettlementIds, [
    DEMO_ESCROW_ID,
    DEMO_UNRECONCILED_ARB_ID,
  ]);
  assert.equal(escrow.id, DEMO_ESCROW_ID);
  assert.equal(escrow.state, "RELEASED");
  // The with-ref control: RELEASED, and its RELEASE entry carries
  // the pinned ref verbatim — that is why it is reconciled.
  assert.equal(unreconciledRefEscrow.id, DEMO_UNRECONCILED_REF_ID);
  assert.equal(unreconciledRefEscrow.state, "RELEASED");
  assert.equal(
    unreconciledRefEscrow.history.find((entry) => entry.event === "RELEASE")
      ?.settlementRef,
    DEMO_UNRECONCILED_REF_SETTLEMENT_REF,
  );
  // The arbitration release: RELEASED via ARBITRATE_RELEASE — no
  // RELEASE entry at all, so no ref could ever be attached.
  assert.equal(unreconciledArbEscrow.id, DEMO_UNRECONCILED_ARB_ID);
  assert.equal(unreconciledArbEscrow.state, "RELEASED");
  assert.equal(
    unreconciledArbEscrow.history[unreconciledArbEscrow.history.length - 1]
      ?.event,
    "ARBITRATE_RELEASE",
  );
  assert.equal(
    unreconciledArbEscrow.history.some(
      (entry) => entry.event === "RELEASE",
    ),
    false,
  );
  // The excluded cases are what they claim to be: still FUNDED and
  // REFUNDED, never released.
  assert.equal(pendingEscrow.state, "FUNDED");
  assert.equal(disputeEscrow.state, "REFUNDED");
});

test("demo lines print the unreconciled settlements section after the batch summary", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Unreconciled settlements \(unreconciledSettlements over the day-end batch\):/,
  );
  assert.ok(
    text.includes(
      `  ${DEMO_ESCROW_ID}: released without settlementRef — the RELEASE entry names no external transfer`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_UNRECONCILED_ARB_ID}: released by arbitration (ARBITRATE_RELEASE) — no RELEASE entry, so no ref is possible`,
    ),
  );
  assert.ok(
    text.includes(
      `  reconciled (excluded): ${DEMO_UNRECONCILED_REF_ID} released with settlementRef ${DEMO_UNRECONCILED_REF_SETTLEMENT_REF}; ${DEMO_PENDING_ESCROW_ID} still FUNDED; ${DEMO_DISPUTE_ESCROW_ID} refunded, never released`,
    ),
  );
  assert.ok(
    text.includes(
      `  unreconciled: 2 of 5 escrows — finance chases ${DEMO_ESCROW_ID}, ${DEMO_UNRECONCILED_ARB_ID}`,
    ),
  );
  // Position: after the batch summary, before the single-report diff.
  const summaryAt = text.indexOf(
    "Batch settlement reports (batch -> per-item isolation -> summary):",
  );
  const unreconciledAt = text.indexOf(
    "Unreconciled settlements (unreconciledSettlements over the day-end batch):",
  );
  const diffAt = text.indexOf(
    "Single-report diff (same escrow, re-settled at a higher fee rate):",
  );
  assert.ok(summaryAt < unreconciledAt && unreconciledAt < diffAt);
});

test("demo unreconciled settlements segment is deterministic: two runs print byte-identical lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Unreconciled settlements (unreconciledSettlements over the day-end batch):",
      ),
      ls.indexOf(
        "Single-report diff (same escrow, re-settled at a higher fee rate):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the two unreconciled lines + the excluded line + the
  // chase line; every value is hand-pinned from the fixed batch, so
  // no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.unreconciledSettlementIds,
    b.unreconciledSettlementIds,
  );
});

test("compiled demo script prints the unreconciled settlements section", async () => {
  const out = execFileSync("node", [path.join(repoRoot, "dist", "src", "demo.js")], {
    encoding: "utf8",
  });

  assert.match(
    out,
    /Unreconciled settlements \(unreconciledSettlements over the day-end batch\):/,
  );
  assert.ok(
    out.includes(
      `  unreconciled: 2 of 5 escrows — finance chases ${DEMO_ESCROW_ID}, ${DEMO_UNRECONCILED_ARB_ID}`,
    ),
  );
});

test("demo single-report diff compares the same escrow re-settled at a higher fee rate (hand-computed diff)", async () => {
  const { escrow, report, reportAtHigherFee, reportDiff } = await runDemo();

  // The re-settlement shares the escrow's identity and history: only
  // the fee rate moved (500 -> 600 bps), so the deposit and the
  // totals never move.
  assert.equal(reportAtHigherFee.escrowId, escrow.id);
  assert.equal(reportAtHigherFee.outcome, "released");
  assert.equal(reportAtHigherFee.settlement?.proFee, 637.8);
  assert.equal(reportAtHigherFee.settlement?.net, 9992.2);
  assert.equal(reportAtHigherFee.deposit.deposit, 10630);
  assert.equal(reportAtHigherFee.totalInflow, 10630);
  assert.equal(reportAtHigherFee.totalOutflow, 10630);
  assert.equal(reportAtHigherFee.eventCount, 4);
  assert.equal(report.settlement?.proFee, 531.5);
  // Exactly two diff keys: the fee moves from creator to platform.
  assert.deepEqual(Object.keys(reportDiff).sort(), [
    "partiesChanged",
    "settlementChanged",
  ]);
  assert.deepEqual(reportDiff.settlementChanged, {
    from: { gross: 10630, proFee: 531.5, referralCredits: 0, net: 10098.5 },
    to: { gross: 10630, proFee: 637.8, referralCredits: 0, net: 9992.2 },
  });
  assert.deepEqual(reportDiff.partiesChanged?.added, []);
  assert.deepEqual(reportDiff.partiesChanged?.removed, []);
  assert.deepEqual(
    reportDiff.partiesChanged?.changed.map((entry) => entry.role),
    ["creator", "platform"],
  );
  assert.deepEqual(
    reportDiff.partiesChanged?.changed.map((entry) => [
      entry.from.net,
      entry.to.net,
    ]),
    [
      [10098.5, 9992.2],
      [531.5, 637.8],
    ],
  );
  // Unchanged fields are absent from the diff — the point of the
  // segment: currency and outcome never moved, neither did the totals.
  assert.equal(reportDiff.currencyChanged, undefined);
  assert.equal(reportDiff.outcomeChanged, undefined);
  assert.equal(reportDiff.depositChanged, undefined);
  assert.equal(reportDiff.totalInflowChanged, undefined);
  assert.equal(reportDiff.totalOutflowChanged, undefined);
  assert.equal(reportDiff.balancedChanged, undefined);
  assert.equal(reportDiff.eventCountChanged, undefined);
});

test("demo lines print the single-report diff section after the batch summary", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Single-report diff \(same escrow, re-settled at a higher fee rate\):/,
  );
  assert.ok(
    text.includes(
      `  ${DEMO_ESCROW_ID}: ${DEMO_PRO_FEE_BPS} bps -> ${DEMO_REPORT_DIFF_PRO_FEE_BPS} bps — proFee 531.5 -> 637.8, net 10098.5 -> 9992.2 (gross 10630 unchanged)`,
    ),
  );
  assert.ok(
    text.includes(
      "  changed parties: creator net 10098.5 -> 9992.2, platform net 531.5 -> 637.8 (sponsor/referrer untouched, nothing added or removed)",
    ),
  );
  assert.ok(
    text.includes(
      "  unchanged (absent from the diff): outcome released, currency, totals inflow/outflow 10630, balanced true, eventCount 4",
    ),
  );
  assert.ok(
    text.includes(
      "  identical reports diff to {} — re-running the same settlement reports no change",
    ),
  );
  // Position: after the batch summary, before the batch webhooks.
  const summaryAt = text.indexOf(
    "Batch settlement reports (batch -> per-item isolation -> summary):",
  );
  const diffAt = text.indexOf(
    "Single-report diff (same escrow, re-settled at a higher fee rate):",
  );
  const webhooksAt = text.indexOf(
    "Batch settlement webhooks (batch reports -> per-item signed webhooks):",
  );
  assert.ok(summaryAt < diffAt && diffAt < webhooksAt);
});

test("demo single-report diff segment is deterministic: two runs print byte-identical diff lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Single-report diff (same escrow, re-settled at a higher fee rate):",
      ),
      ls.indexOf(
        "Batch settlement webhooks (batch reports -> per-item signed webhooks):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + 4 fixed lines; every value is hand-pinned from the
  // fixed fee vector, so no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.reportDiff, b.reportDiff);
});

test("demo batch webhooks sign each successful report with a distinct factory eventId and isolate the error entry", async () => {
  const { batchResults, batchWebhooks, batchWebhooksVerified } = await runDemo();

  // Same order as the batch reports: released -> error -> refunded.
  // The batch results go straight into buildSettlementWebhooks.
  assert.equal(batchWebhooks.length, 3);
  assert.deepEqual(
    batchWebhooks.map((entry) => entry.escrowId),
    batchResults.map((result) => result.escrowId),
  );
  // Successful items: factory eventIds in sequence, shared fixed `at`,
  // outcomes mirroring their reports.
  assert.equal(batchWebhooks[0]!.error, undefined);
  assert.equal(
    batchWebhooks[0]!.webhook?.payload.eventId,
    DEMO_BATCH_WEBHOOK_EVENT_IDS[0],
  );
  assert.equal(batchWebhooks[0]!.webhook?.payload.outcome, "released");
  assert.equal(batchWebhooks[0]!.webhook?.payload.at, DEMO_BATCH_WEBHOOK_AT);
  assert.equal(batchWebhooks[2]!.error, undefined);
  assert.equal(
    batchWebhooks[2]!.webhook?.payload.eventId,
    DEMO_BATCH_WEBHOOK_EVENT_IDS[1],
  );
  assert.equal(batchWebhooks[2]!.webhook?.payload.outcome, "refunded");
  assert.equal(batchWebhooks[2]!.webhook?.payload.at, DEMO_BATCH_WEBHOOK_AT);
  // Distinct ids: a receiver deduplicating on eventId keeps both.
  assert.notEqual(
    batchWebhooks[0]!.webhook?.payload.eventId,
    batchWebhooks[2]!.webhook?.payload.eventId,
  );
  // The failed item is forwarded untouched — same message the batch
  // report stage produced — and consumed no factory eventId (the
  // refunded webhook after it holds the second id, asserted above).
  assert.equal(batchWebhooks[1]!.webhook, undefined);
  assert.equal(batchWebhooks[1]!.error, batchResults[1]!.error);
  // The demo's own re-verification passes, and an independent
  // re-verification of each built webhook agrees (raw body + object).
  assert.equal(batchWebhooksVerified, true);
  for (const entry of batchWebhooks) {
    if (!entry.webhook) continue;
    assert.match(entry.webhook.signature, /^sha256=[0-9a-f]{64}$/);
    assert.ok(
      verifySettlementWebhook(
        JSON.stringify(entry.webhook.payload),
        entry.webhook.signature,
        DEMO_WEBHOOK_SECRET,
      ),
    );
    assert.ok(
      verifySettlementWebhook(
        entry.webhook.payload,
        entry.webhook.signature,
        DEMO_WEBHOOK_SECRET,
      ),
    );
    assert.equal(
      verifySettlementWebhook(
        entry.webhook.payload,
        entry.webhook.signature,
        "wrong-secret",
      ),
      false,
    );
  }
});

test("demo lines print the batch webhooks section with per-item isolation and re-verification", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Batch settlement webhooks \(batch reports -> per-item signed webhooks\):/,
  );
  assert.ok(
    text.includes(
      `  ${DEMO_ESCROW_ID}: webhook — eventId ${DEMO_BATCH_WEBHOOK_EVENT_IDS[0]}, outcome released, at ${DEMO_BATCH_WEBHOOK_AT}, verifySettlementWebhook: ok`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_PENDING_ESCROW_ID}: error — cannot build settlement report for ${DEMO_PENDING_ESCROW_ID}: escrow is in FUNDED, no settlement has happened yet`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_DISPUTE_ESCROW_ID}: webhook — eventId ${DEMO_BATCH_WEBHOOK_EVENT_IDS[1]}, outcome refunded, at ${DEMO_BATCH_WEBHOOK_AT}, verifySettlementWebhook: ok`,
    ),
  );
  assert.ok(
    text.includes(
      `  batch webhooks: 2 webhooks, 1 error — eventIds distinct (${DEMO_BATCH_WEBHOOK_EVENT_IDS.join(", ")}), factory-generated per report, never reused`,
    ),
  );
});

test("demo fan-out delivers the main report to every fixed endpoint with a shared body and per-endpoint signatures", async () => {
  const { fanoutResult, fanoutCalls } = await runDemo();

  // Hand-pinned aggregate: 3 fixed endpoints, each answering 200 on
  // its first attempt through the fake fetch — delivered 3,
  // failed 0, results in endpoint order. Expectations are written
  // from src/webhooks.ts's documented fan-out semantics and
  // cross-checked against test/webhookFanout.test.ts, never
  // derived by calling the fan-out here a second time.
  assert.equal(DEMO_FANOUT_ENDPOINTS.length, 3);
  assert.deepEqual(
    fanoutResult.results,
    DEMO_FANOUT_ENDPOINTS.map((endpoint) => ({
      url: endpoint.url,
      ok: true,
      attempts: 1,
      status: 200,
    })),
  );
  assert.equal(fanoutResult.delivered, 3);
  assert.equal(fanoutResult.failed, 0);
  assert.equal(fanoutResult.delivered + fanoutResult.failed, 3);
  // One logical event: every captured call carries byte-identical
  // body bytes naming the shared fixed eventId / at and the main
  // escrow, while the signatures are pairwise distinct — signed
  // independently per endpoint.
  assert.equal(fanoutCalls.length, 3);
  assert.ok(fanoutCalls.every((call) => call.body === fanoutCalls[0]!.body));
  const sharedPayload = JSON.parse(fanoutCalls[0]!.body);
  assert.equal(sharedPayload.eventId, DEMO_FANOUT_EVENT_ID);
  assert.equal(sharedPayload.at, DEMO_FANOUT_AT);
  assert.equal(sharedPayload.escrowId, DEMO_ESCROW_ID);
  assert.equal(new Set(fanoutCalls.map((call) => call.signature)).size, 3);
  // Each signature verifies under its own endpoint's secret only.
  for (const [i, endpoint] of DEMO_FANOUT_ENDPOINTS.entries()) {
    const call = fanoutCalls.find((c) => c.url === endpoint.url);
    assert.ok(call, `missing fan-out call for ${endpoint.url}`);
    assert.ok(verifySettlementWebhook(call.body, call.signature, endpoint.secret!));
    for (const [j, other] of DEMO_FANOUT_ENDPOINTS.entries()) {
      if (j === i) continue;
      assert.equal(
        verifySettlementWebhook(call.body, call.signature, other.secret!),
        false,
      );
    }
  }
});

test("demo lines print the fan-out delivery section after the batch webhooks and before the watchdog screening", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Settlement webhook fan-out \(deliverSettlementWebhookToMany via fake fetch, zero network\):/,
  );
  assert.ok(
    text.includes(
      `  one logical event: eventId ${DEMO_FANOUT_EVENT_ID}, at ${DEMO_FANOUT_AT} — the payload body is built once and shared by every endpoint, signed per endpoint with its own secret`,
    ),
  );
  for (const endpoint of DEMO_FANOUT_ENDPOINTS) {
    assert.ok(
      text.includes(`  ${endpoint.url}: ok true — attempts 1, status 200`),
      `missing fan-out line for ${endpoint.url}`,
    );
  }
  assert.ok(
    text.includes(
      "  fan-out: 3 endpoints, 3 delivered, 0 failed — every endpoint received byte-identical body bytes, each signature verifies under its own endpoint's secret only",
    ),
  );
  const fanoutAt = text.indexOf("Settlement webhook fan-out (deliverSettlementWebhookToMany");
  assert.ok(
    fanoutAt >
      text.indexOf("Batch settlement webhooks (batch reports -> per-item signed webhooks):"),
    "fan-out segment must follow the batch webhooks segment",
  );
  assert.ok(
    text.indexOf("Watchdog screening (stale dwell axis") > fanoutAt,
    "fan-out segment must precede the watchdog screening segment",
  );
});

test("demo watchdog screening selects disjoint stale/expired subsets and expires only the stale escrow", async () => {
  const { watchdogEscrows, staleSelected, expiredSelected, staleActionResults } =
    await runDemo();

  // Screening batch in fixture order: stale-only, expired-only, neither.
  assert.deepEqual(
    watchdogEscrows.map((e) => e.id),
    [DEMO_STALE_ESCROW_ID, DEMO_OVERDUE_ONLY_ESCROW_ID, DEMO_FRESH_ESCROW_ID],
  );
  // The two axes pick different escrows out of the same batch — the
  // dwell axis takes the long-FUNDED escrow (its deadline is still
  // ahead), the deadline axis takes the just-submitted escrow (its
  // dwell is only 1 day), and the fresh escrow is in neither subset.
  assert.deepEqual(
    staleSelected.map((e) => e.id),
    [DEMO_STALE_ESCROW_ID],
  );
  assert.deepEqual(
    expiredSelected.map((e) => e.id),
    [DEMO_OVERDUE_ONLY_ESCROW_ID],
  );
  assert.equal(staleSelected[0], watchdogEscrows[0]);
  assert.equal(expiredSelected[0], watchdogEscrows[1]);
  // Hand-computed dwell on the fixed now (last history entry's `at`):
  // 17 days in FUNDED, 1 day in MILESTONE_SUBMITTED, 1 day in FUNDED,
  // against the pinned 7-day budget for both screened states.
  assert.equal(DEMO_STALE_MAX_AGE_MS, 7 * DEMO_STALE_DAY_MS);
  const nowMs = Date.parse(DEMO_STALE_NOW);
  const dwellDays = watchdogEscrows.map((e) => {
    const last = e.history[e.history.length - 1];
    // For the stale escrow the last entry is the watchdog's own
    // EXPIRE (asserted below), so dwell is read off the FUND entry —
    // the entry that entered FUNDED — for that one.
    const entered =
      e.id === DEMO_STALE_ESCROW_ID ? e.history[0] : last;
    return (nowMs - Date.parse(entered!.at)) / DEMO_STALE_DAY_MS;
  });
  assert.deepEqual(dwellDays, [17, 1, 1]);
  assert.equal(watchdogEscrows[0]!.history[0]!.at, DEMO_STALE_FUND_AT);
  assert.equal(
    watchdogEscrows[1]!.history[watchdogEscrows[1]!.history.length - 1]!.at,
    DEMO_OVERDUE_ONLY_SUBMIT_AT,
  );
  assert.equal(
    watchdogEscrows[2]!.history[watchdogEscrows[2]!.history.length - 1]!.at,
    DEMO_FRESH_FUND_AT,
  );
  // Deadlines are the fixtures that make the deadline axis diverge.
  assert.equal(watchdogEscrows[0]!.getDeadline(), DEMO_STALE_DEADLINE);
  assert.equal(watchdogEscrows[1]!.getDeadline(), DEMO_OVERDUE_ONLY_DEADLINE);
  // The executor attempted exactly the stale selection and expired it;
  // the other two escrows are untouched (states + history lengths).
  assert.equal(staleActionResults.length, 1);
  assert.equal(staleActionResults[0]!.escrow, watchdogEscrows[0]);
  assert.equal(staleActionResults[0]!.acted, true);
  assert.equal(staleActionResults[0]!.error, undefined);
  assert.deepEqual(
    watchdogEscrows.map((e) => e.state),
    ["EXPIRED", "MILESTONE_SUBMITTED", "FUNDED"],
  );
  assert.deepEqual(
    watchdogEscrows.map((e) => e.history.length),
    [2, 2, 1],
  );
  // The EXPIRE entry is pinned to the fixed now with the watchdog
  // actor — a wall-clock stamp here would break determinism.
  const expireEntry =
    watchdogEscrows[0]!.history[watchdogEscrows[0]!.history.length - 1];
  assert.equal(expireEntry!.event, "EXPIRE");
  assert.equal(expireEntry!.from, "FUNDED");
  assert.equal(expireEntry!.to, "EXPIRED");
  assert.equal(expireEntry!.at, DEMO_STALE_NOW);
  assert.equal(expireEntry!.actor, "watchdog");
});

test("demo lines print the watchdog screening section after the batch webhooks", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Watchdog screening \(stale dwell axis vs expired deadline axis\):/,
  );
  assert.ok(
    text.includes(
      `  fixed now: ${DEMO_STALE_NOW} — stale budgets: FUNDED 7 days, MILESTONE_SUBMITTED 7 days (dwell from the last history entry, strictly past the budget)`,
    ),
  );
  // Per-escrow lines are full literals: fixture timestamps, dwell,
  // and both verdicts are pinned, not recomputed from the demo.
  assert.ok(
    text.includes(
      "  DEMO-ESC-004: state FUNDED, entered 2026-02-20T09:00:00.000Z, dwell 17 days, deadline 2026-04-01T09:00:00.000Z — stale: true, expired: false",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-005: state MILESTONE_SUBMITTED, entered 2026-03-08T09:00:00.000Z, dwell 1 day, deadline 2026-03-08T12:00:00.000Z — stale: false, expired: true",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-006: state FUNDED, entered 2026-03-08T09:00:00.000Z, dwell 1 day, deadline 2026-04-01T09:00:00.000Z — stale: false, expired: false",
    ),
  );
  assert.ok(
    text.includes(
      "  stale vs expired on the same batch: stale [DEMO-ESC-004], expired [DEMO-ESC-005] — different axes, different subsets (dwell in the current state vs absolute deadline)",
    ),
  );
  assert.ok(
    text.includes(
      "  actOnStaleEscrows (action: dispatch EXPIRE at the fixed now): 1 attempted",
    ),
  );
  assert.ok(text.includes("  DEMO-ESC-004: acted true — now EXPIRED"));
  assert.ok(
    text.includes(
      "  non-stale escrows untouched: DEMO-ESC-005 still MILESTONE_SUBMITTED, DEMO-ESC-006 still FUNDED",
    ),
  );
  // Position: the screening closes the demo, after the batch webhooks.
  const webhooksAt = text.indexOf(
    "Batch settlement webhooks (batch reports",
  );
  const watchdogAt = text.indexOf("Watchdog screening (stale dwell axis");
  assert.ok(webhooksAt < watchdogAt);
});

test("demo stale patrol selects only the long-stuck FUNDED escrow and notifies it without dispatching", async () => {
  const {
    patrolEscrows,
    patrolStaleSelected,
    patrolStaleActionResults,
    patrolStaleNotifiedIds,
    patrolStaleConfigError,
  } = await runDemo();

  // Patrol batch in fixture order: stale, exactly-at-budget,
  // terminal, no-history, unmapped-state.
  assert.deepEqual(
    patrolEscrows.map((e) => e.id),
    [
      DEMO_PATROL_STALE_ESCROW_ID,
      DEMO_PATROL_EXACT_ESCROW_ID,
      DEMO_PATROL_TERMINAL_ESCROW_ID,
      DEMO_PATROL_NO_HISTORY_ESCROW_ID,
      DEMO_PATROL_UNMAPPED_ESCROW_ID,
    ],
  );
  assert.deepEqual(
    patrolEscrows.map((e) => e.state),
    ["FUNDED", "FUNDED", "RELEASED", "CREATED", "VERIFIED"],
  );
  assert.deepEqual(
    patrolEscrows.map((e) => e.history.length),
    [1, 1, 4, 0, 3],
  );
  assert.equal(patrolEscrows[0]!.history[0]!.at, DEMO_PATROL_STALE_FUND_AT);
  assert.equal(patrolEscrows[1]!.history[0]!.at, DEMO_PATROL_EXACT_FUND_AT);
  // Exactly at the 7-day budget is not stale (strictly past only):
  // the exact escrow's dwell equals the budget to the millisecond.
  assert.equal(
    Date.parse(DEMO_STALE_NOW) - Date.parse(DEMO_PATROL_EXACT_FUND_AT),
    DEMO_STALE_MAX_AGE_MS,
  );
  assert.equal(
    patrolEscrows[2]!.history[patrolEscrows[2]!.history.length - 1]!.at,
    DEMO_PATROL_TERMINAL_RELEASE_AT,
  );
  assert.equal(
    patrolEscrows[4]!.history[patrolEscrows[4]!.history.length - 1]!.at,
    DEMO_PATROL_UNMAPPED_VERIFY_AT,
  );
  // Only the stale escrow is selected, by identity.
  assert.deepEqual(
    patrolStaleSelected.map((e) => e.id),
    [DEMO_PATROL_STALE_ESCROW_ID],
  );
  assert.equal(patrolStaleSelected[0], patrolEscrows[0]);
  // The notify-only executor attempted exactly the selection, acted,
  // recorded the id, and dispatched nothing (states/history above
  // are the post-run values).
  assert.equal(patrolStaleActionResults.length, 1);
  assert.equal(patrolStaleActionResults[0]!.escrow, patrolEscrows[0]);
  assert.equal(patrolStaleActionResults[0]!.acted, true);
  assert.equal(patrolStaleActionResults[0]!.error, undefined);
  assert.deepEqual(patrolStaleNotifiedIds, [DEMO_PATROL_STALE_ESCROW_ID]);
  // Unknown state names in the budget map fail fast with the exact
  // pinned configuration error.
  assert.equal(patrolStaleConfigError, DEMO_PATROL_STALE_CONFIG_ERROR);
  assert.equal(
    patrolStaleConfigError,
    'invalid maxAgeByState: unknown state "BOGUS"',
  );
});

test("demo lines print the stale patrol section after the deadline watchdog", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Stale patrol \(staleEscrows \/ maxAgeByState screening, notify-only action\):/,
  );
  assert.ok(
    text.includes(
      `  fixed now: ${DEMO_STALE_NOW} — patrol budgets: CREATED 7 days, FUNDED 7 days, RELEASED 7 days (VERIFIED has no budget; dwell from the last history entry, strictly past the budget)`,
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-020: state FUNDED, entered 2026-02-20T09:00:00.000Z, dwell 17 days — stale: true",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-021: state FUNDED, entered 2026-03-02T09:00:00.000Z, dwell 7 days — stale: false",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-022: state RELEASED, entered 2026-02-15T09:00:00.000Z, dwell 22 days — stale: false",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-023: state CREATED, no history (no measurable dwell) — stale: false",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-024: state VERIFIED, entered 2026-02-15T09:00:00.000Z, dwell 22 days — stale: false",
    ),
  );
  assert.ok(
    text.includes(
      "  staleEscrows selection: [DEMO-ESC-020] — exactly-at-budget (DEMO-ESC-021), terminal (DEMO-ESC-022), no-history (DEMO-ESC-023) and unmapped-state (DEMO-ESC-024) escrows are not selected",
    ),
  );
  assert.ok(
    text.includes(
      "  actOnStaleEscrows (action: notify the parties, dispatch nothing): 1 attempted",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-020: acted true — notified, escrow unchanged at FUNDED",
    ),
  );
  assert.ok(
    text.includes(
      `  invalid patrol configuration fails fast: staleEscrows with an unknown state name throws ${DEMO_PATROL_STALE_CONFIG_ERROR} before any escrow is read`,
    ),
  );
  const deadlineAt = text.indexOf("Deadline watchdog (expiredEscrows");
  const patrolAt = text.indexOf("Stale patrol (staleEscrows");
  assert.ok(deadlineAt < patrolAt);
});

test("demo deadline watchdog expires the expirable escrow, isolates the DISPUTED one, and never attempts the stale-only one", async () => {
  const {
    deadlineEscrows,
    deadlineExpiredSelected,
    deadlineStaleSelected,
    deadlineExpireResults,
  } = await runDemo();

  // Deadline batch in fixture order: unexpirable, expirable, stale-only.
  assert.deepEqual(
    deadlineEscrows.map((e) => e.id),
    [
      DEMO_UNEXPIRABLE_ESCROW_ID,
      DEMO_EXPIRABLE_ESCROW_ID,
      DEMO_DEADLINE_STALE_ESCROW_ID,
    ],
  );
  // The deadline axis selects the two past-deadline escrows in batch
  // order; the stale axis on the same batch selects only the third —
  // disjoint subsets, captured before the executor ran.
  assert.deepEqual(
    deadlineExpiredSelected.map((e) => e.id),
    [DEMO_UNEXPIRABLE_ESCROW_ID, DEMO_EXPIRABLE_ESCROW_ID],
  );
  assert.deepEqual(
    deadlineStaleSelected.map((e) => e.id),
    [DEMO_DEADLINE_STALE_ESCROW_ID],
  );
  assert.equal(deadlineExpiredSelected[0], deadlineEscrows[0]);
  assert.equal(deadlineExpiredSelected[1], deadlineEscrows[1]);
  assert.equal(deadlineStaleSelected[0], deadlineEscrows[2]);
  // Fixture deadlines and entry timestamps are the pinned constants.
  assert.equal(deadlineEscrows[0]!.getDeadline(), DEMO_UNEXPIRABLE_DEADLINE);
  assert.equal(deadlineEscrows[1]!.getDeadline(), DEMO_EXPIRABLE_DEADLINE);
  assert.equal(
    deadlineEscrows[2]!.getDeadline(),
    DEMO_DEADLINE_STALE_DEADLINE,
  );
  assert.equal(
    deadlineEscrows[0]!.history[deadlineEscrows[0]!.history.length - 1]!.at,
    DEMO_UNEXPIRABLE_DISPUTE_AT,
  );
  assert.equal(deadlineEscrows[1]!.history[0]!.at, DEMO_EXPIRABLE_FUND_AT);
  assert.equal(deadlineEscrows[2]!.history[0]!.at, DEMO_DEADLINE_STALE_FUND_AT);
  // The executor attempted exactly the expired selection, in order:
  // the DISPUTED escrow first — classified unexpirable, escrow
  // untouched — and its classification did not block the FUNDED
  // escrow after it.
  assert.equal(deadlineExpireResults.length, 2);
  assert.equal(deadlineExpireResults[0]!.escrow, deadlineEscrows[0]);
  assert.equal(deadlineExpireResults[0]!.expired, false);
  assert.equal(deadlineExpireResults[0]!.unexpirable, true);
  assert.equal("error" in deadlineExpireResults[0]!, false);
  assert.equal(deadlineExpireResults[1]!.escrow, deadlineEscrows[1]);
  assert.equal(deadlineExpireResults[1]!.expired, true);
  assert.equal(deadlineExpireResults[1]!.error, undefined);
  assert.deepEqual(
    deadlineEscrows.map((e) => e.state),
    ["DISPUTED", "EXPIRED", "FUNDED"],
  );
  // History lengths: the failed attempt appended nothing (2 entries
  // stay 2), the successful expiry appended exactly the EXPIRE entry
  // (1 -> 2), and the never-attempted escrow is untouched (1).
  // The EXPIRE entry's `at` IS asserted: the executor pins the fixed
  // screening `now` (DEMO_STALE_NOW), so it is deterministic.
  assert.deepEqual(
    deadlineEscrows.map((e) => e.history.length),
    [2, 2, 1],
  );
  const expireEntry =
    deadlineEscrows[1]!.history[deadlineEscrows[1]!.history.length - 1];
  assert.equal(expireEntry!.event, "EXPIRE");
  assert.equal(expireEntry!.from, "FUNDED");
  assert.equal(expireEntry!.to, "EXPIRED");
  assert.equal(expireEntry!.at, DEMO_STALE_NOW);
});

test("demo lines print the deadline watchdog section after the stale screening", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Deadline watchdog \(expiredEscrows screening -> expireOverdueEscrows execution\):/,
  );
  assert.ok(
    text.includes(
      `  fixed now: ${DEMO_STALE_NOW} — screening and execution on the deadline axis; the stale budgets above (FUNDED 7 days, MILESTONE_SUBMITTED 7 days) are reused for the comparison line`,
    ),
  );
  // Per-escrow lines are full literals: fixture timestamps, dwell,
  // and both verdicts are pinned, not recomputed from the demo.
  assert.ok(
    text.includes(
      "  DEMO-ESC-007: state DISPUTED, entered 2026-03-07T09:00:00.000Z, dwell 2 days, deadline 2026-03-08T09:00:00.000Z — expired: true, stale: false",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-008: state FUNDED, entered 2026-03-08T09:00:00.000Z, dwell 1 day, deadline 2026-03-08T12:00:00.000Z — expired: true, stale: false",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-009: state FUNDED, entered 2026-02-20T09:00:00.000Z, dwell 17 days, deadline 2026-04-01T09:00:00.000Z — expired: false, stale: true",
    ),
  );
  assert.ok(
    text.includes(
      "  expiredEscrows selection: [DEMO-ESC-007, DEMO-ESC-008] — the stale-only escrow DEMO-ESC-009 is not selected (its deadline is still ahead)",
    ),
  );
  assert.ok(text.includes("  expireOverdueEscrows: 2 attempted"));
  assert.ok(
    text.includes(
      "  DEMO-ESC-007: expired false — unexpirable: DISPUTED has no EXPIRE edge (escrow unchanged at DISPUTED)",
    ),
  );
  assert.ok(text.includes("  DEMO-ESC-008: expired true — now EXPIRED"));
  assert.ok(
    text.includes(
      "  deadline vs stale on the same batch: expired [DEMO-ESC-007, DEMO-ESC-008], stale [DEMO-ESC-009] — different axes, different subsets (absolute deadline vs dwell in the current state)",
    ),
  );
  assert.ok(
    text.includes("  non-expired escrows untouched: DEMO-ESC-009 still FUNDED"),
  );
  // Position: the deadline watchdog closes the demo, after the
  // stale screening section.
  const screeningAt = text.indexOf("Watchdog screening (stale dwell axis");
  const deadlineAt = text.indexOf("Deadline watchdog (expiredEscrows");
  assert.ok(screeningAt < deadlineAt);
});

test("demo deadline watchdog cites the EXPIRE audit entry per result (backlog #615)", async () => {
  const { deadlineEscrows, deadlineExpireResults, deadlineExpireEntryRefs, lines } =
    await runDemo();
  const text = lines.join("\n");

  // One citation per attempted escrow, in batch order: the
  // unexpirable DISPUTED attempt cites no entry (nothing was
  // dispatched for it); the successful FUNDED expiry cites its
  // EXPIRE entry field for field — seq/from/to/at pinned, never
  // recomputed from the executor itself.
  assert.equal(deadlineExpireEntryRefs.length, 2);
  assert.equal(
    deadlineExpireEntryRefs[0]!.escrowId,
    DEMO_UNEXPIRABLE_ESCROW_ID,
  );
  assert.equal(deadlineExpireEntryRefs[0]!.entry, undefined);
  assert.equal(
    deadlineExpireEntryRefs[1]!.escrowId,
    DEMO_EXPIRABLE_ESCROW_ID,
  );
  const entry = deadlineExpireEntryRefs[1]!.entry;
  assert.equal(entry?.seq, 2);
  assert.equal(entry?.event, "EXPIRE");
  assert.equal(entry?.from, "FUNDED");
  assert.equal(entry?.to, "EXPIRED");
  assert.equal(entry?.at, DEMO_STALE_NOW);
  // The citation IS the escrow history's last entry — the whole
  // point of #615 is that a reader need not re-read the history.
  const last = deadlineEscrows[1]!.history[deadlineEscrows[1]!.history.length - 1];
  assert.deepEqual(entry, last);
  assert.equal(deadlineExpireResults[1]!.entry, entry);
  assert.equal(deadlineExpireResults[0]!.entry, undefined);
  // Printed lines: the header plus one citation line per result,
  // placed after the per-result outcome lines and before the
  // deadline-vs-stale summary line.
  assert.ok(
    text.includes(
      "  expireOverdueEscrows audit entries (result.entry — the EXPIRE audit record, cited without re-reading escrow.history):",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-007: no entry — no EXPIRE entry was appended",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-008: entry seq 2 EXPIRE FUNDED -> EXPIRED at 2026-03-09T09:00:00.000Z — matches escrow history last entry",
    ),
  );
  const headerAt = text.indexOf("expireOverdueEscrows audit entries");
  assert.ok(
    headerAt > text.indexOf("  DEMO-ESC-008: expired true — now EXPIRED"),
    "entry citations must follow the outcome lines",
  );
  assert.ok(
    headerAt <
      text.indexOf("  deadline vs stale on the same batch:"),
    "entry citations must precede the summary line",
  );
});

test("demo deadline watchdog entry citations are deterministic: two runs print byte-identical citation lines", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "  expireOverdueEscrows audit entries (result.entry — the EXPIRE audit record, cited without re-reading escrow.history):",
    );
    return ls.slice(start, start + 3);
  };
  const a = await runDemo();
  const b = await runDemo();
  // Header + one citation line per attempted escrow; every value is
  // pinned to the fixed screening `now`, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 3);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.deadlineExpireEntryRefs, b.deadlineExpireEntryRefs);
});

test("demo watchdog dry-run rehearsal predicts both live selections and leaves zero residue (backlog #1494)", async () => {
  const {
    watchdogEscrows,
    staleSelected,
    staleActionResults,
    staleActionDryRunResults,
    staleDryRunUnchanged,
    deadlineEscrows,
    deadlineExpiredSelected,
    deadlineExpireResults,
    deadlineExpireDryRunResults,
    deadlineDryRunUnchanged,
    watchdogDryRunMatchesLive,
  } = await runDemo();

  // Stale axis: the rehearsal ran over the same batch BEFORE the live
  // action — one result, for the same escrow object as the stale
  // selection, wouldAct true, acted false, no error, no entry.
  assert.equal(staleActionDryRunResults.length, 1);
  assert.equal(staleActionDryRunResults[0]!.escrow, watchdogEscrows[0]);
  assert.equal(staleActionDryRunResults[0]!.escrow, staleSelected[0]);
  assert.equal(staleActionDryRunResults[0]!.wouldAct, true);
  assert.equal(staleActionDryRunResults[0]!.acted, false);
  assert.equal(staleActionDryRunResults[0]!.error, undefined);
  assert.equal(staleActionDryRunResults[0]!.entry, undefined);
  assert.equal(staleDryRunUnchanged, true);
  // Deadline axis: same batch, same order as the expired selection —
  // the DISPUTED escrow as unexpirable, the FUNDED escrow as
  // would-expire, both expired false with no entry.
  assert.equal(deadlineExpireDryRunResults.length, 2);
  assert.equal(deadlineExpireDryRunResults[0]!.escrow, deadlineEscrows[0]);
  assert.equal(deadlineExpireDryRunResults[0]!.escrow, deadlineExpiredSelected[0]);
  assert.equal(deadlineExpireDryRunResults[0]!.wouldExpire, false);
  assert.equal(deadlineExpireDryRunResults[0]!.unexpirable, true);
  assert.equal(deadlineExpireDryRunResults[0]!.expired, false);
  assert.equal(deadlineExpireDryRunResults[0]!.entry, undefined);
  assert.equal(deadlineExpireDryRunResults[1]!.escrow, deadlineEscrows[1]);
  assert.equal(deadlineExpireDryRunResults[1]!.escrow, deadlineExpiredSelected[1]);
  assert.equal(deadlineExpireDryRunResults[1]!.wouldExpire, true);
  assert.equal(deadlineExpireDryRunResults[1]!.expired, false);
  assert.equal(deadlineExpireDryRunResults[1]!.entry, undefined);
  assert.equal(deadlineDryRunUnchanged, true);
  // The rehearsal predicted exactly what the live runs attempted, on
  // both axes — the same escrow objects, in the same order.
  assert.equal(watchdogDryRunMatchesLive, true);
  assert.deepEqual(
    staleActionDryRunResults.map((r) => r.escrow.id),
    staleActionResults.map((r) => r.escrow.id),
  );
  assert.deepEqual(
    deadlineExpireDryRunResults.map((r) => r.escrow.id),
    deadlineExpireResults.map((r) => r.escrow.id),
  );
  // Zero residue, read off the escrows themselves rather than the
  // flags: the live runs are the only thing that moved anything —
  // the stale escrow EXPIRED with exactly one appended EXPIRE entry
  // (history 1 -> 2), the deadline FUNDED escrow likewise (1 -> 2),
  // and every other escrow in both batches is untouched (the
  // overdue-only escrow keeps its FUND + SUBMIT entries, 2).
  assert.deepEqual(
    watchdogEscrows.map((e) => e.history.length),
    [2, 2, 1],
  );
  assert.deepEqual(
    deadlineEscrows.map((e) => e.history.length),
    [2, 2, 1],
  );
});

test("demo lines print the watchdog dry-run rehearsal section after the deadline watchdog and before the stale patrol (backlog #1494)", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Watchdog dry-run rehearsal \(rehearse first, zero side effects, then execute\):/,
  );
  assert.ok(
    text.includes(
      "  stale axis: actOnStaleEscrows dry run over the same batch — would act [DEMO-ESC-004], 1 rehearsed, 0 acted, 0 errors, 0 entries appended",
    ),
  );
  assert.ok(
    text.includes(
      "  deadline axis: expireOverdueEscrows dry run over the same batch — would expire [DEMO-ESC-008], 1 would expire, 1 unexpirable (DEMO-ESC-007, DISPUTED has no EXPIRE edge), 0 expired, 0 entries appended",
    ),
  );
  assert.ok(
    text.includes(
      "  rehearsal left zero residue: all 6 escrows kept their state and history length through both dry runs",
    ),
  );
  assert.ok(
    text.includes(
      "  rehearsal matched the live run: dry-run selections [DEMO-ESC-004] / [DEMO-ESC-007, DEMO-ESC-008] equal the live attempted sets on both axes — rehearse, then execute",
    ),
  );
  // Position: the rehearsal segment closes the watchdog pair — after
  // the deadline watchdog's summary line, before the stale patrol.
  const deadlineAt = text.indexOf("Deadline watchdog (expiredEscrows");
  const rehearsalAt = text.indexOf("Watchdog dry-run rehearsal");
  const patrolAt = text.indexOf("Stale patrol (staleEscrows");
  assert.ok(deadlineAt < rehearsalAt);
  assert.ok(rehearsalAt < patrolAt);
  assert.ok(
    text.indexOf("  non-expired escrows untouched: DEMO-ESC-009 still FUNDED") <
      rehearsalAt,
    "rehearsal segment must follow the deadline watchdog's closing line",
  );
});

test("demo watchdog dry-run rehearsal lines are deterministic: two runs print byte-identical rehearsal lines (backlog #1494)", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Watchdog dry-run rehearsal (rehearse first, zero side effects, then execute):",
    );
    return ls.slice(start, start + 5);
  };
  const a = await runDemo();
  const b = await runDemo();
  // Header + one line per axis + zero-residue line + match line; every
  // value is pinned to the fixed screening `now`, so no normalization
  // is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.staleActionDryRunResults.map((r) => r.escrow.id),
    b.staleActionDryRunResults.map((r) => r.escrow.id),
  );
  assert.deepEqual(
    a.deadlineExpireDryRunResults.map((r) => r.escrow.id),
    b.deadlineExpireDryRunResults.map((r) => r.escrow.id),
  );
  assert.equal(a.staleDryRunUnchanged, b.staleDryRunUnchanged);
  assert.equal(a.deadlineDryRunUnchanged, b.deadlineDryRunUnchanged);
  assert.equal(a.watchdogDryRunMatchesLive, b.watchdogDryRunMatchesLive);
});

test("demo stuck-escrow screening selects only the DISPUTED escrow, matches the executor's unexpirable list, and leaves it untouched (backlog #1500)", async () => {
  const {
    deadlineEscrows,
    deadlineExpiredSelected,
    deadlineExpireResults,
    deadlineStuckSelected,
    deadlineStuckUnchanged,
  } = await runDemo();

  // Screened AFTER the executor ran, over the same deadline batch:
  // the DISPUTED escrow is still overdue with no EXPIRE edge, the
  // FUNDED one is now EXPIRED (terminal), the stale-only one was
  // never overdue.
  assert.deepEqual(
    deadlineStuckSelected.map((e) => e.id),
    [DEMO_UNEXPIRABLE_ESCROW_ID],
  );
  assert.equal(deadlineStuckSelected[0], deadlineEscrows[0]);
  // The selector's set equals the executor's own classification —
  // two independent derivations of the same unexpirable set.
  assert.deepEqual(
    deadlineExpireResults
      .filter((result) => result.unexpirable === true)
      .map((result) => result.escrow.id),
    deadlineStuckSelected.map((e) => e.id),
  );
  // Stuck + expirable partitions the pre-execution overdue set.
  const expirable = deadlineExpiredSelected.filter(
    (escrow) => !deadlineStuckSelected.includes(escrow),
  );
  assert.deepEqual(
    expirable.map((e) => e.id),
    [DEMO_EXPIRABLE_ESCROW_ID],
  );
  assert.equal(
    deadlineStuckSelected.length + expirable.length,
    deadlineExpiredSelected.length,
  );
  // The stuck escrow is untouched by the whole watchdog pair: still
  // DISPUTED, history still FUND + DISPUTE (2 entries — setDeadline
  // appends none), and the flag says so.
  assert.equal(deadlineStuckUnchanged, true);
  assert.equal(deadlineEscrows[0]!.state, "DISPUTED");
  assert.equal(deadlineEscrows[0]!.history.length, 2);
  assert.equal(deadlineEscrows[0]!.history[0]!.event, "FUND");
  assert.equal(deadlineEscrows[0]!.history[1]!.event, "DISPUTE");
  // The other two batch members, for contrast: the expirable one
  // expired (FUND + EXPIRE), the stale-only one was never attempted
  // and is still FUNDED with its single FUND entry.
  assert.equal(deadlineEscrows[1]!.state, "EXPIRED");
  assert.equal(deadlineEscrows[1]!.history.length, 2);
  assert.equal(deadlineEscrows[2]!.state, "FUNDED");
  assert.equal(deadlineEscrows[2]!.history.length, 1);
});

test("demo lines print the stuck-escrow screening section after the watchdog dry-run rehearsal and before the stale patrol (backlog #1500)", async () => {
  const { lines } = await runDemo();
  const text = lines.join("\n");

  assert.match(
    text,
    /Stuck-escrow screening \(stuckEscrows routes the unexpirable overdue set to arbitration\):/,
  );
  assert.ok(
    text.includes(
      `  screened at: ${DEMO_STALE_NOW} — the same fixed screening now, over the same deadline batch AFTER the executor ran`,
    ),
  );
  assert.ok(
    text.includes(
      `  stuckEscrows([DEMO-ESC-007, DEMO-ESC-008, DEMO-ESC-009], ${DEMO_STALE_NOW}): [DEMO-ESC-007] (1 stuck) — only the DISPUTED escrow: overdue, and DISPUTED has no EXPIRE edge`,
    ),
  );
  assert.ok(
    text.includes(
      "  executor unexpirable list: [DEMO-ESC-007] — the same set, derived independently by expireOverdueEscrows' classification",
    ),
  );
  assert.ok(
    text.includes(
      "  partition: stuck [DEMO-ESC-007] + expirable [DEMO-ESC-008] == overdue [DEMO-ESC-007, DEMO-ESC-008]: true (no overlap, no omission — every overdue escrow is in exactly one side)",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-007: still DISPUTED, history 2 entries — the executor never dispatched for it, so nothing was appended",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-008: now EXPIRED (terminal) — no longer overdue, so the next screening drops it",
    ),
  );
  assert.ok(
    text.includes(
      `  DEMO-ESC-009: never overdue (deadline ${DEMO_DEADLINE_STALE_DEADLINE} still ahead) — selected by neither, untouched in FUNDED`,
    ),
  );
  assert.ok(
    text.includes(
      "  routing: stuck [DEMO-ESC-007] -> an arbitrator (a human decision, not another expiry attempt); the expirable side already expired, so the next screening round sees only the stuck escrow",
    ),
  );
  // Position: the stuck screening closes the watchdog pair — after
  // the dry-run rehearsal's closing line, before the stale patrol.
  const rehearsalAt = text.indexOf("Watchdog dry-run rehearsal");
  const stuckAt = text.indexOf("Stuck-escrow screening");
  const patrolAt = text.indexOf("Stale patrol (staleEscrows");
  assert.ok(rehearsalAt < stuckAt);
  assert.ok(stuckAt < patrolAt);
});

test("demo stuck-escrow screening lines are deterministic: two runs print byte-identical stuck lines (backlog #1500)", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Stuck-escrow screening (stuckEscrows routes the unexpirable overdue set to arbitration):",
    );
    return ls.slice(start, start + 10);
  };
  const a = await runDemo();
  const b = await runDemo();
  // Header + screened-at + selection + unexpirable list + partition
  // + one line per batch escrow + routing line; every value is
  // pinned to the fixed screening `now`, so no normalization is
  // needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 10);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.deadlineStuckSelected.map((e) => e.id),
    b.deadlineStuckSelected.map((e) => e.id),
  );
  assert.equal(a.deadlineStuckUnchanged, b.deadlineStuckUnchanged);
});

test("demo shows the allowed-events listing: every state's events match the hand-pinned table, cross-checked against the transition table", async () => {
  const { allowedEventsByState, mainEscrowAllowedEvents, escrow, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from TRANSITIONS in
  // src/stateMachine.ts, in declaration order, never derived by
  // calling allowedEvents itself. Terminal states (RELEASED /
  // REFUNDED / EXPIRED) expect the empty list. The same lists are
  // pinned by bench's allowedEvents fixture.
  const EXPECTED: Array<{ state: string; events: string[] }> = [
    { state: "CREATED", events: ["FUND", "EXPIRE"] },
    {
      state: "FUNDED",
      events: ["FUND", "PARTIAL_RELEASE", "PARTIAL_REFUND", "SUBMIT_MILESTONE", "DISPUTE", "EXPIRE"],
    },
    {
      state: "MILESTONE_SUBMITTED",
      events: ["VERIFY_PASS", "VERIFY_FAIL", "PARTIAL_RELEASE", "DISPUTE", "EXPIRE"],
    },
    { state: "VERIFIED", events: ["RELEASE", "DISPUTE", "EXPIRE"] },
    {
      state: "DISPUTED",
      events: ["ARBITRATE_RELEASE", "ARBITRATE_REFUND", "ARBITRATE_SPLIT"],
    },
    { state: "RELEASED", events: [] },
    { state: "REFUNDED", events: [] },
    { state: "EXPIRED", events: [] },
  ];
  assert.deepEqual(allowedEventsByState, EXPECTED);
  // Cross-check against the transition table itself (the source of
  // the committed snapshot in test/__snapshots__): grouping its
  // edges by `from` must reproduce the same per-state lists — the
  // demo segment is not self-certifying.
  const fromTable = new Map<string, string[]>();
  for (const { from, event } of transitionTable()) {
    const list = fromTable.get(from) ?? [];
    list.push(event);
    fromTable.set(from, list);
  }
  for (const { state, events } of EXPECTED) {
    assert.deepEqual(events, fromTable.get(state) ?? [], `state ${state}`);
    assert.deepEqual(allowedEvents(state as never), events, `state ${state}`);
  }
  // The main escrow is RELEASED, so its own allowed set is the
  // empty list — the boundary the segment calls out on its own line.
  assert.equal(escrow.state, "RELEASED");
  assert.deepEqual(mainEscrowAllowedEvents, []);
  // The segment follows the deadline watchdog and precedes the
  // closing deposit-provenance segment; it prints every state line
  // verbatim, including its main-escrow line.
  const allowedAt = text.indexOf(
    "Allowed events by state (allowedEvents over all 8 states):",
  );
  assert.ok(
    allowedAt >
      text.indexOf(
        "Deadline watchdog (expiredEscrows screening -> expireOverdueEscrows execution):",
      ),
    "allowed-events segment must follow the deadline watchdog",
  );
  assert.ok(
    allowedAt <
      text.indexOf(
        "Deposit provenance (depositAmountFromHistory on the main escrow history):",
      ),
    "allowed-events segment must precede the deposit-provenance segment",
  );
  for (const { state, events } of EXPECTED) {
    const line =
      events.length > 0
        ? `  ${state.padEnd(20)} -> ${events.join(", ")}`
        : `  ${state.padEnd(20)} -> (none — terminal)`;
    assert.ok(text.includes(line), `missing listing line for ${state}`);
  }
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID} (RELEASED): allowedEvents -> (none) — a terminal escrow offers no further events, so an escrow-list UI renders no actions for it`,
    ),
  );
});

test("demo allowed-events segment is deterministic: two runs print byte-identical listing lines", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Allowed events by state (allowedEvents over all 8 states):",
    );
    return ls.slice(start, start + 10);
  };
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + 8 state lines + the main-escrow line; every value is
  // derived from the transition table alone, so no normalization
  // is needed.
  assert.equal(segA.length, 10);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.allowedEventsByState, b.allowedEventsByState);
  assert.deepEqual(a.mainEscrowAllowedEvents, b.mainEscrowAllowedEvents);
});

test("demo shows deposit provenance: traced amount matches the hand-pinned golden deposit and a no-FUND copy fails explicitly", async () => {
  const { escrow, report, tracedDepositAmount, noFundDepositError, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the main
  // escrow's fixed steps (one FUND entry, amount 10630) and from
  // settlementReport.ts's documented error wording, never derived
  // by calling depositAmountFromHistory itself.
  assert.equal(tracedDepositAmount, 10630);
  assert.equal(
    noFundDepositError,
    `settlement requires a FUND amount for ${DEMO_ESCROW_ID}: no FUND event in the audit history`,
  );
  // Cross-checks: an independent call on the escrow's own history
  // traces the same amount, it equals the settlement report's
  // deposit, and an independently built no-FUND copy throws the
  // same explicit error.
  assert.equal(depositAmountFromHistory(escrow.history, escrow.id), 10630);
  assert.equal(tracedDepositAmount, report.deposit.deposit);
  const handNoFund = escrow.history.filter((entry) => entry.event !== "FUND");
  assert.equal(handNoFund.length, 3);
  assert.throws(
    () => depositAmountFromHistory(handNoFund, escrow.id),
    (err: unknown) =>
      err instanceof Error && err.message === noFundDepositError,
  );
  // The escrow's own history is untouched by the copy: still 4
  // entries, its FUND amount still the golden 10630.
  assert.equal(escrow.history.length, 4);
  assert.equal(
    escrow.history.find((entry) => entry.event === "FUND")?.amount,
    10630,
  );
  // The segment follows the allowed-events listing, prints both
  // lines verbatim, and precedes the closing settlement-split
  // segment.
  const provenanceAt = text.indexOf(
    "Deposit provenance (depositAmountFromHistory on the main escrow history):",
  );
  assert.ok(
    provenanceAt >
      text.indexOf("Allowed events by state (allowedEvents over all 8 states):"),
    "deposit-provenance segment must follow the allowed-events listing",
  );
  assert.ok(
    provenanceAt <
      text.indexOf("Settlement split (settleRelease on the main escrow deposit):"),
    "deposit-provenance segment must precede the settlement-split segment",
  );
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID}: depositAmountFromHistory -> 10630 (the sum of every FUND amount in the audit trail — matches the settlement report deposit 10630)`,
    ),
  );
  assert.ok(
    text.includes(
      `  no-FUND copy (3 entries, every FUND entry removed): depositAmountFromHistory FAILED — settlement requires a FUND amount for ${DEMO_ESCROW_ID}: no FUND event in the audit history (a history with no FUND event cannot corroborate a deposit, so settlement refuses rather than guessing)`,
    ),
  );
});

test("demo deposit-provenance segment is deterministic: two runs print byte-identical provenance lines", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Deposit provenance (depositAmountFromHistory on the main escrow history):",
    );
    return ls.slice(start, start + 3);
  };
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the traced-amount line + the FAILED line; every value
  // is derived from the fixed main history alone, so no
  // normalization is needed.
  assert.equal(segA.length, 3);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.tracedDepositAmount, b.tracedDepositAmount);
  assert.equal(a.noFundDepositError, b.noFundDepositError);
});

test("demo shows locked balance: 6378 while FUNDED, 0 after RELEASE, naive subtraction overstates", async () => {
  const {
    lockedBalanceEscrow,
    lockedBalanceAfterPartialRelease,
    lockedBalanceAfterRelease,
    lockedBalanceNaiveAfterRelease,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the segment's
  // fixed steps (FUND 10630, one PARTIAL_RELEASE tranche of 4252,
  // then SUBMIT_MILESTONE / VERIFY_PASS / RELEASE) and from
  // settlementReport.ts's documented terminal-zeroing rule, never
  // derived by calling lockedBalanceFromHistory itself.
  assert.equal(lockedBalanceAfterPartialRelease, 6378);
  assert.equal(lockedBalanceAfterRelease, 0);
  assert.equal(lockedBalanceNaiveAfterRelease, 6378);
  // The escrow itself: terminal RELEASED, 5-entry history, the
  // tranche and the terminal event both on the trail.
  assert.equal(lockedBalanceEscrow.id, DEMO_LOCKED_BALANCE_ESCROW_ID);
  assert.equal(lockedBalanceEscrow.state, "RELEASED");
  assert.equal(lockedBalanceEscrow.history.length, 5);
  assert.equal(
    lockedBalanceEscrow.history.find(
      (entry) => entry.event === "PARTIAL_RELEASE",
    )?.amount,
    4252,
  );
  assert.equal(lockedBalanceEscrow.history[4]!.event, "RELEASE");
  // Independent cross-checks: fresh library calls on the escrow's
  // own history read the same balances, and the naive subtraction
  // agrees mid-settlement but overstates after the terminal event.
  assert.equal(
    lockedBalanceFromHistory(
      lockedBalanceEscrow.history,
      lockedBalanceEscrow.id,
    ),
    0,
  );
  assert.equal(
    depositAmountFromHistory(
      lockedBalanceEscrow.history,
      lockedBalanceEscrow.id,
    ) -
      releasedAmountFromHistory(
        lockedBalanceEscrow.history,
        lockedBalanceEscrow.id,
      ),
    6378,
  );
  // The segment follows the deposit-provenance segment and precedes
  // the closing settlement-split segment, printing both lines
  // verbatim.
  const lockedAt = text.indexOf(
    "Locked balance (lockedBalanceFromHistory — the still-locked remainder straight from the audit history):",
  );
  assert.ok(
    lockedAt >
      text.indexOf(
        "Deposit provenance (depositAmountFromHistory on the main escrow history):",
      ),
    "locked-balance segment must follow the deposit-provenance segment",
  );
  assert.ok(
    lockedAt <
      text.indexOf(
        "Settlement split (settleRelease on the main escrow deposit):",
      ),
    "locked-balance segment must precede the settlement-split segment",
  );
  assert.ok(
    text.includes(
      "  Escrow DEMO-ESC-047: funded 10630, PARTIAL_RELEASE 4252 -> lockedBalanceFromHistory 6378 (deposit 10630 - released 4252, still FUNDED)",
    ),
  );
  assert.ok(
    text.includes(
      "  after RELEASE: lockedBalanceFromHistory -> 0 (the terminal leg moves the whole remainder out — a plain deposit - released still reads 6378, overstating the balance, which is why the reader exists)",
    ),
  );
});

test("demo locked-balance segment is deterministic: two runs print byte-identical locked-balance lines", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Locked balance (lockedBalanceFromHistory — the still-locked remainder straight from the audit history):",
    );
    return ls.slice(start, start + 3);
  };
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the mid-settlement line + the after-RELEASE line; every
  // value is derived from the fixed segment history alone, so no
  // normalization is needed.
  assert.equal(segA.length, 3);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(
    a.lockedBalanceAfterPartialRelease,
    b.lockedBalanceAfterPartialRelease,
  );
  assert.equal(a.lockedBalanceAfterRelease, b.lockedBalanceAfterRelease);
  assert.equal(
    a.lockedBalanceNaiveAfterRelease,
    b.lockedBalanceNaiveAfterRelease,
  );
});

test("demo shows settlement split: settleRelease on the golden deposit conserves every part and matches the report", async () => {
  const { report, releaseSettlement, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from settlement.ts's
  // documented arithmetic (proFee = round2(gross * bps / 10000);
  // net = round2(gross - proFee - referralCredits)) on the main
  // escrow's fixed inputs, never derived by calling settleRelease
  // itself. The same arithmetic is pinned at another scale by
  // economics.test.ts (1,000 at 500 bps -> proFee 50 / net 950) and
  // this same golden input is pinned by the bench fixture.
  assert.equal(DEMO_PRO_FEE_BPS, 500);
  assert.deepEqual(releaseSettlement, {
    gross: 10630,
    proFee: 531.5,
    referralCredits: 0,
    net: 10098.5,
  });
  // Conservation: every part of the deposit is accounted for — the
  // split parts sum back to the gross, which is the deposit itself.
  assert.equal(
    releaseSettlement.net +
      releaseSettlement.proFee +
      releaseSettlement.referralCredits,
    10630,
  );
  assert.equal(releaseSettlement.gross, report.deposit.deposit);
  // Independent cross-checks: a fresh call on the pinned inputs
  // reproduces the demo's split, the settlement embedded in the
  // main report is exactly this split, and its party rows carry
  // the same figures (creator = net, platform = proFee,
  // referrer = referralCredits).
  assert.deepEqual(
    settleRelease({ gross: 10630, proFeeBps: DEMO_PRO_FEE_BPS }),
    releaseSettlement,
  );
  assert.deepEqual(report.settlement, releaseSettlement);
  const byParty = Object.fromEntries(report.parties.map((p) => [p.party, p.net]));
  assert.equal(byParty.creator, releaseSettlement.net);
  assert.equal(byParty.platform, releaseSettlement.proFee);
  assert.equal(byParty.referrer, releaseSettlement.referralCredits);
  // The segment follows the deposit-provenance segment and precedes
  // the closing NDJSON round-trip segment, printing all three lines
  // verbatim.
  const splitAt = text.indexOf(
    "Settlement split (settleRelease on the main escrow deposit):",
  );
  assert.ok(
    splitAt >
      text.indexOf(
        "Deposit provenance (depositAmountFromHistory on the main escrow history):",
      ),
    "settlement-split segment must follow the deposit-provenance segment",
  );
  assert.ok(
    splitAt <
      text.indexOf(
        "Audit history NDJSON round-trip (historyToNdjson / historyFromNdjson on the main escrow history):",
      ),
    "settlement-split segment must precede the NDJSON round-trip segment",
  );
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID}: settleRelease(gross 10630, proFeeBps 500, referralCredits 0) -> net 10098.5, proFee 531.5`,
    ),
  );
  assert.ok(
    text.includes(
      "  conservation: net 10098.5 + proFee 531.5 + referralCredits 0 = 10630 — equals gross 10630, the main escrow deposit (every part of the deposit is accounted for)",
    ),
  );
  assert.ok(
    text.includes(
      "  cross-check: the settlement report above is this same split — creator net 10098.5 (= net), platform net 531.5 (= proFee), referrer net 0 (= referralCredits)",
    ),
  );
});

test("demo settlement-split segment is deterministic: two runs print byte-identical split lines", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Settlement split (settleRelease on the main escrow deposit):",
    );
    return ls.slice(start, start + 4);
  };
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the split line + the conservation line + the
  // cross-check line; every value is derived from the fixed golden
  // deposit and fee rate alone, so no normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.releaseSettlement, b.releaseSettlement);
});

test("demo shows integer-cents settlement: golden release, refund, and partial release in cents agree with the dollar paths and pin the dust cent", async () => {
  const {
    releaseSettlement,
    releaseSettlementCents,
    dustReleaseCents,
    dustReleaseDollars,
    refundSettlementCents,
    partialReleaseCentsFirst,
    partialReleaseCentsSecond,
    centsOverReleaseError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from settlement.ts's
  // documented arithmetic (fee = round(grossCents * bps / 10000)
  // half-up in BigInt; net = gross - fee - credits), never derived
  // by calling the cents helpers themselves. The same vectors are
  // pinned at another scale by test/settleReleaseCents.test.ts
  // (golden 1,063,000, the 115-at-5000-bps half-up edge, refund
  // passthrough) and test/partialReleaseFeeDivergence.test.ts
  // (two-tranche sums against the single-release split).
  assert.equal(DEMO_PRO_FEE_BPS, 500);
  assert.deepEqual(releaseSettlementCents, {
    grossCents: 1063000,
    proFeeCents: 53150,
    referralCreditsCents: 0,
    netCents: 1009850,
  });
  // The cents split is the dollar split ×100 exactly, on the
  // golden input — the two paths agree to the cent.
  assert.equal(
    releaseSettlementCents.proFeeCents,
    releaseSettlement.proFee * 100,
  );
  assert.equal(
    releaseSettlementCents.netCents,
    releaseSettlement.net * 100,
  );
  assert.equal(
    releaseSettlementCents.netCents +
      releaseSettlementCents.proFeeCents +
      releaseSettlementCents.referralCreditsCents,
    1063000,
  );
  // Float dust, pinned rather than hidden: the cents fee is 58,
  // the dollar fee is 0.57 — exactly one cent apart, because
  // 1.15 * 5000 / 10000 * 100 is 57.49999999999999 in binary float.
  assert.deepEqual(dustReleaseCents, {
    grossCents: 115,
    proFeeCents: 58,
    referralCreditsCents: 0,
    netCents: 57,
  });
  assert.deepEqual(dustReleaseDollars, {
    gross: 1.15,
    proFee: 0.57,
    referralCredits: 0,
    net: 0.58,
  });
  assert.equal(
    Math.round(dustReleaseDollars.proFee * 100),
    dustReleaseCents.proFeeCents - 1,
  );
  // Independent cross-checks: fresh calls on the pinned inputs
  // reproduce the demo's cents values.
  assert.deepEqual(
    settleReleaseCents({ grossCents: 1063000, proFeeBps: DEMO_PRO_FEE_BPS }),
    releaseSettlementCents,
  );
  assert.deepEqual(
    settleReleaseCents({ grossCents: 115, proFeeBps: 5000 }),
    dustReleaseCents,
  );
  assert.deepEqual(refundSettlementCents, {
    depositCents: 1063000,
    sponsorCents: 1063000,
    creatorCents: 0,
    platformCents: 0,
    referrerCents: 0,
    totalOutflowCents: 1063000,
    balanced: true,
  });
  assert.deepEqual(
    settleRefundCents({ depositCents: 1063000 }),
    refundSettlementCents,
  );
  assert.deepEqual(partialReleaseCentsFirst, {
    releasedCents: 425200,
    proFeeCents: 21260,
    referralCreditsCents: 0,
    netCents: 403940,
    remainingCents: 637800,
  });
  assert.deepEqual(partialReleaseCentsSecond, {
    releasedCents: 637800,
    proFeeCents: 31890,
    referralCreditsCents: 0,
    netCents: 605910,
    remainingCents: 0,
  });
  assert.deepEqual(
    settlePartialReleaseCents({
      grossCents: 1063000,
      releasedCents: 425200,
      proFeeBps: DEMO_PRO_FEE_BPS,
    }),
    partialReleaseCentsFirst,
  );
  // The two tranche fees and nets sum back to the single-release
  // cents split — splitting a release never double-charges the fee.
  assert.equal(
    partialReleaseCentsFirst.proFeeCents +
      partialReleaseCentsSecond.proFeeCents,
    releaseSettlementCents.proFeeCents,
  );
  assert.equal(
    partialReleaseCentsFirst.netCents + partialReleaseCentsSecond.netCents,
    releaseSettlementCents.netCents,
  );
  assert.equal(
    centsOverReleaseError,
    "releasedCents must not exceed grossCents",
  );
  // The segment follows the dollar settlement-split segment and
  // precedes the arbitrated-split segment, printing all nine lines
  // verbatim.
  const centsAt = text.indexOf(
    "Integer cents (settleReleaseCents / settleRefundCents / settlePartialReleaseCents — the money-safe path for callers holding cents):",
  );
  assert.ok(
    centsAt >
      text.indexOf(
        "Settlement split (settleRelease on the main escrow deposit):",
      ),
    "integer-cents segment must follow the dollar settlement-split segment",
  );
  assert.ok(
    centsAt <
      text.indexOf(
        "Arbitrated split (a disputed escrow split 70/30 by 2-of-3 quorum — the third arbitration outcome):",
      ),
    "integer-cents segment must precede the arbitrated-split segment",
  );
  assert.ok(
    text.includes(
      "  golden release: settleReleaseCents(grossCents 1063000, proFeeBps 500, referralCreditsCents 0) -> netCents 1009850, proFeeCents 53150",
    ),
  );
  assert.ok(
    text.includes(
      "  cross-check: proFeeCents 53150 == dollar proFee 531.5 × 100 and netCents 1009850 == dollar net 10098.5 × 100 — the two paths agree to the cent on the golden input",
    ),
  );
  assert.ok(
    text.includes(
      "  float dust: 115 cents at 5000 bps -> fee 58 cents (exact half-up BigInt); the dollar twin settleRelease(gross 1.15, proFeeBps 5000) -> proFee 0.57, net 0.58 — 1.15 * 5000 / 10000 * 100 is 57.49999999999999, so Math.round takes 57 and the dollar path lands a cent low",
    ),
  );
  assert.ok(
    text.includes(
      "  refund: settleRefundCents(depositCents 1063000) -> sponsorCents 1063000, balanced true (a refund charges no fee, same as the dollar path)",
    ),
  );
  assert.ok(
    text.includes(
      "  partial release: first tranche releasedCents 425200 of grossCents 1063000 (40%) — proFeeCents 21260, netCents 403940, remainingCents 637800",
    ),
  );
  assert.ok(
    text.includes(
      "  second tranche: releasedCents 637800 of remaining 637800 — proFeeCents 31890, netCents 605910, remainingCents 0",
    ),
  );
  assert.ok(
    text.includes(
      "  total: proFeeCents 53150, netCents 1009850 — identical to one settleReleaseCents(grossCents 1063000): splitting a release never double-charges the fee",
    ),
  );
  assert.ok(
    text.includes(
      '  over-release refused: settlePartialReleaseCents(grossCents 1063000, releasedCents 1063001, …) -> "releasedCents must not exceed grossCents" (a refused tranche settles nothing)',
    ),
  );
});

test("demo integer-cents settlement segment is deterministic: two runs print byte-identical cents lines", async () => {
  const segment = (ls: string[]) => {
    const start = ls.indexOf(
      "Integer cents (settleReleaseCents / settleRefundCents / settlePartialReleaseCents — the money-safe path for callers holding cents):",
    );
    return ls.slice(start, start + 9);
  };
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the golden line + the cross-check line + the dust
  // line + the refund line + the two tranche lines + the total
  // line + the over-release line; every value is derived from the
  // fixed golden deposit and fee rate alone, so no normalization
  // is needed.
  assert.equal(segA.length, 9);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.releaseSettlementCents, b.releaseSettlementCents);
  assert.deepEqual(a.dustReleaseCents, b.dustReleaseCents);
  assert.deepEqual(a.refundSettlementCents, b.refundSettlementCents);
  assert.deepEqual(a.partialReleaseCentsFirst, b.partialReleaseCentsFirst);
  assert.deepEqual(a.partialReleaseCentsSecond, b.partialReleaseCentsSecond);
  assert.equal(a.centsOverReleaseError, b.centsOverReleaseError);
});

test("compiled demo script prints the integer-cents settlement section", async () => {
  const out = execFileSync("node", [path.join(repoRoot, "dist", "src", "demo.js")], {
    encoding: "utf8",
  });

  assert.match(
    out,
    /Integer cents \(settleReleaseCents \/ settleRefundCents \/ settlePartialReleaseCents — the money-safe path for callers holding cents\):/,
  );
  assert.ok(
    out.includes(
      "  golden release: settleReleaseCents(grossCents 1063000, proFeeBps 500, referralCreditsCents 0) -> netCents 1009850, proFeeCents 53150",
    ),
  );
});

test("demo shows arbitrated split: disputed escrow split 70/30 by quorum, settled in cents with conservation", async () => {
  const {
    arbitrationSplitEscrow,
    arbitrationSplitSettlement,
    arbitrationSplitReport,
    depositBreakdown,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from settlement.ts's
  // documented arithmetic (the creator leg settles exactly like a
  // single partial release of the same amount, fee on the creator
  // share only, half-up BigInt rounding; the sponsor leg is the
  // release's `remaining`) and stateMachine.ts's split rule (the two
  // shares sum exactly to the still-locked balance in cents), never
  // derived by calling settleArbitrationSplitCents itself. The same
  // split is pinned at another scale by test/arbitrationSplit.test.ts
  // (golden 70/30 vectors) and by the bench fixture.
  assert.equal(DEMO_ARB_SPLIT_ESCROW_ID, "DEMO-ESC-045");
  assert.equal(DEMO_ARB_SPLIT_GROSS_CENTS, 1063000);
  assert.equal(DEMO_ARB_SPLIT_CREATOR_CENTS, 744100);
  assert.equal(DEMO_ARB_SPLIT_SPONSOR_CENTS, 318900);
  assert.equal(DEMO_ARB_SPLIT_PRO_FEE_CENTS, 37205);
  assert.equal(DEMO_ARB_SPLIT_CREATOR_NET_CENTS, 706895);
  assert.equal(
    DEMO_ARB_SPLIT_QUORUM_NOW_MS,
    Date.parse("2026-03-21T12:00:00.000Z"),
  );
  assert.deepEqual(arbitrationSplitSettlement, {
    grossCents: 1063000,
    creatorCents: 744100,
    sponsorCents: 318900,
    proFeeCents: 37205,
    referralCreditsCents: 0,
    creatorNetCents: 706895,
    totalOutflowCents: 1063000,
    balanced: true,
  });
  // Conservation: every cent of the deposit is accounted for — the
  // creator net + fee + credits + sponsor refund sum back to the
  // gross, which is the golden deposit in cents.
  assert.equal(
    arbitrationSplitSettlement.creatorNetCents +
      arbitrationSplitSettlement.proFeeCents +
      arbitrationSplitSettlement.referralCreditsCents +
      arbitrationSplitSettlement.sponsorCents,
    1063000,
  );
  // The escrow itself: FUND -> SUBMIT_MILESTONE -> VERIFY_FAIL ->
  // ARBITRATE_SPLIT, RELEASED with 4 audit entries, the split
  // recorded verbatim on the terminal entry at the pinned times.
  assert.equal(arbitrationSplitEscrow.id, DEMO_ARB_SPLIT_ESCROW_ID);
  assert.equal(arbitrationSplitEscrow.state, "RELEASED");
  assert.equal(arbitrationSplitEscrow.history.length, 4);
  assert.deepEqual(
    arbitrationSplitEscrow.history.map((e) => e.event),
    ["FUND", "SUBMIT_MILESTONE", "VERIFY_FAIL", "ARBITRATE_SPLIT"],
  );
  assert.deepEqual(
    arbitrationSplitEscrow.history.map((e) => e.at),
    [
      DEMO_ARB_SPLIT_FUND_AT,
      DEMO_ARB_SPLIT_SUBMIT_AT,
      DEMO_ARB_SPLIT_VERIFY_FAIL_AT,
      DEMO_ARB_SPLIT_AT,
    ],
  );
  assert.deepEqual(
    arbitrationSplitEscrow.history[arbitrationSplitEscrow.history.length - 1]!
      .splitCents,
    { creatorCents: 744100, sponsorCents: 318900 },
  );
  // Independent cross-checks: a fresh call on the pinned inputs
  // reproduces the demo's split, and the settlement report reports
  // the split-terminal history with outcome "split" — never restated
  // as a full release.
  assert.deepEqual(
    settleArbitrationSplitCents({
      grossCents: 1063000,
      creatorCents: 744100,
      proFeeBps: DEMO_PRO_FEE_BPS,
    }),
    arbitrationSplitSettlement,
  );
  assert.equal(arbitrationSplitReport.outcome, "split");
  assert.deepEqual(arbitrationSplitReport.splitSettlement, {
    gross: 10630,
    creator: 7441,
    sponsor: 3189,
    proFee: 372.05,
    referralCredits: 0,
    creatorNet: 7068.95,
    totalOutflow: 10630,
    balanced: true,
  });
  assert.equal(arbitrationSplitReport.balanced, true);
  assert.equal(arbitrationSplitReport.totalInflow, 10630);
  assert.equal(arbitrationSplitReport.totalOutflow, 10630);
  assert.deepEqual(
    buildSettlementReport({
      escrowId: arbitrationSplitEscrow.id,
      history: arbitrationSplitEscrow.history,
      finalState: arbitrationSplitEscrow.state,
      deposit: depositBreakdown,
      settlement: { proFeeBps: DEMO_PRO_FEE_BPS },
    }),
    arbitrationSplitReport,
  );
  // The party rows assembled from the split result satisfy the same
  // conservation the report enforces: nets sum to zero — the
  // sponsor's net is the creator share out (-744100), not the whole
  // gross, because the sponsor is refunded its 318900 share.
  assert.equal(-744100 + 706895 + 37205 + 0, 0);
  // The segment follows the settlement-split segment and precedes
  // the staged top-up segment, printing all six detail lines
  // verbatim.
  const header =
    "Arbitrated split (a disputed escrow split 70/30 by 2-of-3 quorum — the third arbitration outcome):";
  const splitAt = text.indexOf(header);
  assert.ok(splitAt !== -1, "arbitrated-split segment must be printed");
  assert.ok(
    splitAt >
      text.indexOf(
        "Settlement split (settleRelease on the main escrow deposit):",
      ),
    "arbitrated-split segment must follow the settlement-split segment",
  );
  assert.ok(
    splitAt <
      text.indexOf(
        "Staged top-up (a separate escrow, funded in two instalments — the main chain untouched):",
      ),
    "arbitrated-split segment must precede the staged top-up segment",
  );
  assert.ok(
    text.includes(
      `  escrow ${DEMO_ARB_SPLIT_ESCROW_ID}: FUND 10630 -> SUBMIT_MILESTONE -> VERIFY_FAIL (DISPUTED) -> ARBITRATE_SPLIT by quorum 2/2 — final state RELEASED (4 audit entries)`,
    ),
  );
  assert.ok(
    text.includes(
      "  split recorded on the audit entry: creator 744100 cents / sponsor 318900 cents — the two shares sum to the locked 1063000 cents, nothing stays locked",
    ),
  );
  assert.ok(
    text.includes(
      "  settleArbitrationSplitCents(grossCents 1063000, creatorCents 744100, proFeeBps 500) -> creatorNetCents 706895, proFeeCents 37205, sponsorCents 318900",
    ),
  );
  assert.ok(
    text.includes(
      "  conservation: creatorNetCents 706895 + proFeeCents 37205 + referralCreditsCents 0 + sponsorCents 318900 = 1063000 — equals grossCents 1063000 (every cent of the deposit is accounted for)",
    ),
  );
  assert.ok(
    text.includes(
      "  party rows (same conservation the settlement report enforces): sponsor -744100 / creator 706895 / platform 37205 / referrer 0 — inflows 1063000, outflows 1063000, nets sum to 0, balanced true",
    ),
  );
  assert.ok(
    text.includes(
      `  settlement report: buildSettlementReport reports the split-terminal escrow — outcome "split", split gross 10630 / creator 7441 / sponsor 3189, proFee 372.05, creator net 7068.95 — balanced true (the split result above, in dollars, is the settlement record)`,
    ),
  );
});

test("demo arbitrated-split segment is deterministic: two runs print byte-identical segment lines", async () => {
  const header =
    "Arbitrated split (a disputed escrow split 70/30 by 2-of-3 quorum — the third arbitration outcome):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(header) + 7);
  const a = await runDemo();
  const b = await runDemo();
  // Header + the six detail lines; every printed value is derived
  // from the pinned fixtures alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.arbitrationSplitSettlement,
    b.arbitrationSplitSettlement,
  );
  assert.deepEqual(a.arbitrationSplitReport, b.arbitrationSplitReport);
});

test("compiled demo script prints the arbitrated-split section", async () => {
  const out = execFileSync("node", [path.join(repoRoot, "dist", "src", "demo.js")], {
    encoding: "utf8",
  });

  assert.match(
    out,
    /Arbitrated split \(a disputed escrow split 70\/30 by 2-of-3 quorum — the third arbitration outcome\):/,
  );
  assert.ok(
    out.includes(
      "  conservation: creatorNetCents 706895 + proFeeCents 37205 + referralCreditsCents 0 + sponsorCents 318900 = 1063000 — equals grossCents 1063000 (every cent of the deposit is accounted for)",
    ),
  );
});

test("demo shows history NDJSON round-trip: exported lines read back verbatim with a continuous seq chain", async () => {
  const {
    escrow,
    historyNdjson,
    historyNdjsonLineCount,
    historyNdjsonFirstLine,
    historyNdjsonRoundTripped,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the main
  // escrow's fixed steps (4 dispatches: FUND / SUBMIT_MILESTONE /
  // VERIFY_PASS / RELEASE), never derived by calling the NDJSON
  // functions themselves. The same export/import behaviour is
  // pinned independently by test/ndjson.test.ts.
  assert.equal(historyNdjsonLineCount, 4);
  assert.ok(historyNdjson.endsWith("\n"));
  assert.equal(historyNdjsonFirstLine, JSON.stringify(escrow.history[0]));
  const firstEntry = JSON.parse(historyNdjsonFirstLine) as {
    seq: number;
    event: string;
    from: string;
    to: string;
  };
  assert.deepEqual(
    [firstEntry.seq, firstEntry.event, firstEntry.from, firstEntry.to],
    [1, "FUND", "CREATED", "FUNDED"],
  );
  // Round-trip: same count, seq 1 -> 4 continuous, from/to chain
  // continuous, final entry lands in the escrow's RELEASED state,
  // and every entry matches the original history verbatim.
  assert.equal(historyNdjsonRoundTripped.length, 4);
  assert.deepEqual(
    historyNdjsonRoundTripped.map((e) => e.seq),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    historyNdjsonRoundTripped.map((e) => e.event),
    ["FUND", "SUBMIT_MILESTONE", "VERIFY_PASS", "RELEASE"],
  );
  for (const [i, entry] of historyNdjsonRoundTripped.entries()) {
    if (i > 0) assert.equal(entry.from, historyNdjsonRoundTripped[i - 1]!.to);
  }
  assert.equal(
    historyNdjsonRoundTripped[historyNdjsonRoundTripped.length - 1]!.to,
    "RELEASED",
  );
  assert.deepEqual(historyNdjsonRoundTripped, [...escrow.history]);
  // Independent cross-checks: fresh export/import calls reproduce
  // the demo's text and entries, and re-exporting the round-tripped
  // entries is byte-identical to the original export.
  assert.equal(historyToNdjson(escrow.history), historyNdjson);
  assert.deepEqual(historyFromNdjson(historyNdjson), historyNdjsonRoundTripped);
  assert.equal(historyToNdjson(historyNdjsonRoundTripped), historyNdjson);
  // The segment follows the settlement-split segment and prints
  // its lines verbatim; the overdue-judgement segment follows it
  // and the state-diagram and standalone-parsing segments follow
  // after that (their own tests pin the closing position).
  const ndjsonAt = text.indexOf(
    "Audit history NDJSON round-trip (historyToNdjson / historyFromNdjson on the main escrow history):",
  );
  assert.ok(
    ndjsonAt >
      text.indexOf("Settlement split (settleRelease on the main escrow deposit):"),
    "NDJSON round-trip segment must follow the settlement-split segment",
  );
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID}: historyToNdjson -> 4 lines (one JSON entry per line, seq order, every line terminated)`,
    ),
  );
  assert.ok(text.includes(`  first line: ${historyNdjsonFirstLine}`));
  assert.ok(
    text.includes(
      "  historyFromNdjson -> 4 entries — round-trip identical: seq chain 1 -> 4 continuous, final entry lands in RELEASED, every entry matches the original history verbatim",
    ),
  );
  const reexportAt = lines.indexOf(
    "  re-export: historyToNdjson(round-tripped entries) reproduces the NDJSON text byte-for-byte",
  );
  assert.ok(reexportAt > 0, "NDJSON re-export line must be printed");
  assert.ok(
    reexportAt <
      lines.indexOf(
        "Overdue judgement (isOverdue on a funded escrow at three fixed instants):",
      ),
    "overdue-judgement segment must follow the NDJSON segment",
  );
});

test("demo history NDJSON segment is deterministic: two runs print byte-identical NDJSON lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Audit history NDJSON round-trip (historyToNdjson / historyFromNdjson on the main escrow history):",
      ),
      ls.indexOf(
        "Overdue judgement (isOverdue on a funded escrow at three fixed instants):",
      ),
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the export line + the first-line line + the round-trip
  // line + the re-export line + the blank separator before the
  // next segment; every value is derived from the fixed main
  // history alone, so no normalization is needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.historyNdjson, b.historyNdjson);
  assert.deepEqual(a.historyNdjsonRoundTripped, b.historyNdjsonRoundTripped);
});

test("demo shows overdue judgement: isOverdue false before, true at and after the deadline", async () => {
  const { overdueCheckEscrow, overdueChecks, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from
  // src/stateMachine.ts (`now >= deadline` for a non-terminal
  // escrow with a deadline), never derived by calling isOverdue
  // to produce them. test/deadline.test.ts pins the same boundary
  // independently: now exactly at the deadline counts as overdue.
  assert.deepEqual(overdueChecks, [
    { at: DEMO_OVERDUE_CHECK_BEFORE_AT, overdue: false },
    { at: DEMO_OVERDUE_CHECK_AT_DEADLINE, overdue: true },
    { at: DEMO_OVERDUE_CHECK_AFTER_AT, overdue: true },
  ]);
  assert.equal(overdueCheckEscrow.id, DEMO_OVERDUE_CHECK_ESCROW_ID);
  assert.equal(overdueCheckEscrow.state, "FUNDED");
  assert.equal(overdueCheckEscrow.getDeadline(), DEMO_OVERDUE_CHECK_DEADLINE);
  assert.equal(overdueCheckEscrow.history.length, 1);
  // Independent cross-checks: fresh isOverdue calls on the demo's
  // escrow reproduce the three verdicts at the same instants.
  for (const { at, overdue } of overdueChecks) {
    assert.equal(isOverdue(overdueCheckEscrow, new Date(at)), overdue);
  }
  // The segment follows the NDJSON segment and prints its lines
  // verbatim; the state-diagram segment follows it, then the
  // standalone-parsing segment, and the event-sourced rebuild
  // segment now closes the demo after those (their own tests
  // pin the closing position).
  const overdueAt = text.indexOf(
    "Overdue judgement (isOverdue on a funded escrow at three fixed instants):",
  );
  assert.ok(
    overdueAt >
      text.indexOf(
        "Audit history NDJSON round-trip (historyToNdjson / historyFromNdjson on the main escrow history):",
      ),
    "overdue-judgement segment must follow the NDJSON segment",
  );
  assert.ok(
    text.includes(
      `  escrow ${DEMO_OVERDUE_CHECK_ESCROW_ID}: state FUNDED, deadline ${DEMO_OVERDUE_CHECK_DEADLINE} — isOverdue is advisory only (it reads the escrow, dispatches nothing)`,
    ),
  );
  assert.ok(
    text.includes(
      `  before deadline (${DEMO_OVERDUE_CHECK_BEFORE_AT}): isOverdue -> false`,
    ),
  );
  assert.ok(
    text.includes(
      `  at deadline (${DEMO_OVERDUE_CHECK_AT_DEADLINE}): isOverdue -> true (boundary: now >= deadline counts as overdue)`,
    ),
  );
  assert.ok(
    text.includes(
      `  after deadline (${DEMO_OVERDUE_CHECK_AFTER_AT}): isOverdue -> true`,
    ),
  );
  const unchangedAt = lines.indexOf(
    "  escrow unchanged after the three judgements: still FUNDED (1 history entry) — a watchdog dispatches EXPIRE explicitly",
  );
  assert.ok(unchangedAt > 0, "overdue unchanged line must be printed");
  assert.ok(
    lines.indexOf(
      "State diagram generation (stateDiagram from the transition table):",
    ) > unchangedAt,
    "state-diagram segment must follow the overdue-judgement segment",
  );
});

test("demo overdue-judgement segment is deterministic: two runs print byte-identical judgement lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Overdue judgement (isOverdue on a funded escrow at three fixed instants):",
      ),
      ls.indexOf(
        "State diagram generation (stateDiagram from the transition table):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the escrow line + the three judgement lines + the
  // unchanged line; every value is derived from the fixed
  // deadline and fixed instants alone, so no normalization is
  // needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.overdueChecks, b.overdueChecks);
});

test("demo is deterministic: two runs produce identical lines", async () => {
  assert.deepEqual((await runDemo()).lines, (await runDemo()).lines);
});

test("compiled demo script exits 0 and prints the chain, history, report, and webhook", async () => {
  const out = execFileSync("node", [path.join(repoRoot, "dist", "src", "demo.js")], {
    encoding: "utf8",
  });

  assert.match(out, /Escrow DEMO-ESC-001: CREATED/);
  for (const [event, from, to] of [
    ["FUND", "CREATED", "FUNDED"],
    ["SUBMIT_MILESTONE", "FUNDED", "MILESTONE_SUBMITTED"],
    ["VERIFY_PASS", "MILESTONE_SUBMITTED", "VERIFIED"],
    ["RELEASE", "VERIFIED", "RELEASED"],
  ] as const) {
    assert.ok(
      out.includes(event) && out.includes(from) && out.includes(to),
      `missing chain step ${event}: ${from} -> ${to}`,
    );
  }
  assert.match(out, /Final state: RELEASED \(terminal: true\)/);
  // Audit trails: 4 numbered history entries for the main escrow plus
  // 4 for the dispute escrow (FUND/SUBMIT/VERIFY_FAIL/ARBITRATE_REFUND)
  const seqRows = out.match(/^\s+\d+  /gm) ?? [];
  assert.equal(seqRows.length, 8);
  // Dispute branch tail: below-quorum refusal, then REFUNDED refund
  assert.match(out, /Dispute branch \(DISPUTE -> quorum arbitration -> refund\):/);
  assert.match(out, /Escrow DEMO-ESC-002: CREATED/);
  assert.match(
    out,
    /dispatchArbitration\("refund"\) rejected: arbitration requires quorum: 1\/2 approvals/,
  );
  assert.match(out, /Final state: REFUNDED \(terminal: true\)/);
  assert.match(out, /Settlement report \(dispute refund\):/);
  // Settlement report tail: balanced totals on the golden deposit
  assert.match(out, /Totals: inflow \$10,630\.00 = outflow \$10,630\.00 — balanced ✓/);
  // Settlement webhook tail: signed notification built + verified
  assert.match(
    out,
    /Settlement webhook \(signed escrow\.settled notification\):/,
  );
  assert.ok(out.includes(`  eventId:      ${DEMO_WEBHOOK_EVENT_ID}`));
  assert.match(out, / {2}signature: {4}sha256=[0-9a-f]{64}/);
  assert.match(out, /verifySettlementWebhook: ok/);
  // Retry-After tail of the webhook story: the sender-side parsing
  // segment prints both hint forms normalized against the fixed now.
  assert.match(out, /Retry-After parsing \(parseRetryAfter on a fixed clock\):/);
  assert.ok(out.includes('  parseRetryAfter(" 30 ") -> 30000'));
  assert.ok(
    out.includes('  parseRetryAfter("Fri, 06 Mar 2026 08:17:05 GMT") -> 5000'),
  );
  assert.ok(out.includes("  parseRetryAfter(null) -> undefined"));
  // Batch tail: per-item isolation (error in the middle) + summary
  assert.match(out, /Batch settlement reports \(batch -> per-item isolation -> summary\):/);
  assert.match(
    out,
    /DEMO-ESC-003: error — cannot build settlement report for DEMO-ESC-003: escrow is in FUNDED/,
  );
  assert.match(
    out,
    /summary totals: deposit 21260, inflow 21260, outflow 21260, remaining 0 — balanced ✓/,
  );
  // Single-report diff tail: same escrow re-settled at 600 bps — the
  // fee moves from creator to platform, everything else stays out
  // of the diff, and identical reports diff to {}.
  assert.match(
    out,
    /Single-report diff \(same escrow, re-settled at a higher fee rate\):/,
  );
  assert.ok(
    out.includes(
      "  DEMO-ESC-001: 500 bps -> 600 bps — proFee 531.5 -> 637.8, net 10098.5 -> 9992.2 (gross 10630 unchanged)",
    ),
  );
  assert.ok(
    out.includes(
      "  identical reports diff to {} — re-running the same settlement reports no change",
    ),
  );
  // Batch webhook tail: per-item signed webhooks over the batch
  // reports — distinct factory eventIds, the error forwarded in the
  // middle, and a receiver-side re-verification per built webhook.
  assert.match(
    out,
    /Batch settlement webhooks \(batch reports -> per-item signed webhooks\):/,
  );
  assert.ok(
    out.includes(
      `DEMO-ESC-001: webhook — eventId ${DEMO_BATCH_WEBHOOK_EVENT_IDS[0]}, outcome released, at ${DEMO_BATCH_WEBHOOK_AT}, verifySettlementWebhook: ok`,
    ),
  );
  assert.match(
    out,
    /DEMO-ESC-003: error — cannot build settlement report for DEMO-ESC-003: escrow is in FUNDED/,
  );
  assert.ok(
    out.includes(
      `DEMO-ESC-002: webhook — eventId ${DEMO_BATCH_WEBHOOK_EVENT_IDS[1]}, outcome refunded, at ${DEMO_BATCH_WEBHOOK_AT}, verifySettlementWebhook: ok`,
    ),
  );
  assert.match(out, /batch webhooks: 2 webhooks, 1 error — eventIds distinct/);
  // Fan-out tail: the main report is delivered to the three fixed
  // endpoints through the fake fetch — all delivered, none failed.
  assert.match(
    out,
    /Settlement webhook fan-out \(deliverSettlementWebhookToMany via fake fetch, zero network\):/,
  );
  assert.ok(
    out.includes(
      `  ${DEMO_FANOUT_ENDPOINTS[0]!.url}: ok true — attempts 1, status 200`,
    ),
  );
  assert.ok(
    out.includes(
      `  fan-out: 3 endpoints, 3 delivered, 0 failed — every endpoint received byte-identical body bytes, each signature verifies under its own endpoint's secret only`,
    ),
  );
  // Watchdog tail: the closing screening prints both axes' subsets
  // over the same batch and the stale disposition result. (The
  // seq-row count above stays 8: the watchdog section prints no
  // numbered history rows.)
  assert.match(out, /Watchdog screening \(stale dwell axis vs expired deadline axis\):/);
  assert.ok(
    out.includes(
      "  DEMO-ESC-004: state FUNDED, entered 2026-02-20T09:00:00.000Z, dwell 17 days, deadline 2026-04-01T09:00:00.000Z — stale: true, expired: false",
    ),
  );
  assert.ok(
    out.includes(
      "  stale vs expired on the same batch: stale [DEMO-ESC-004], expired [DEMO-ESC-005] — different axes, different subsets (dwell in the current state vs absolute deadline)",
    ),
  );
  assert.ok(out.includes("  DEMO-ESC-004: acted true — now EXPIRED"));
  // Deadline watchdog tail: the closing section screens three more
  // escrows by deadline and executes the selection — the DISPUTED
  // escrow's unexpirable classification printed before the FUNDED
  // escrow's successful expiry, and the stale-only escrow never
  // attempted. (The seq-row count above stays 8: this section prints
  // no numbered history rows either.)
  assert.match(
    out,
    /Deadline watchdog \(expiredEscrows screening -> expireOverdueEscrows execution\):/,
  );
  assert.ok(
    out.includes(
      "  expiredEscrows selection: [DEMO-ESC-007, DEMO-ESC-008] — the stale-only escrow DEMO-ESC-009 is not selected (its deadline is still ahead)",
    ),
  );
  assert.ok(
    out.includes(
      "  DEMO-ESC-007: expired false — unexpirable: DISPUTED has no EXPIRE edge (escrow unchanged at DISPUTED)",
    ),
  );
  assert.ok(out.includes("  DEMO-ESC-008: expired true — now EXPIRED"));
  assert.ok(
    out.includes(
      "  deadline vs stale on the same batch: expired [DEMO-ESC-007, DEMO-ESC-008], stale [DEMO-ESC-009] — different axes, different subsets (absolute deadline vs dwell in the current state)",
    ),
  );
  // Allowed-events tail: the listing prints every state in
  // transition-table order, the terminal states as (none — terminal),
  // and the main escrow's own empty set on its own line.
  assert.match(out, /Allowed events by state \(allowedEvents over all 8 states\):/);
  assert.ok(out.includes("  CREATED              -> FUND, EXPIRE"));
  assert.ok(
    out.includes(
      "  MILESTONE_SUBMITTED  -> VERIFY_PASS, VERIFY_FAIL, PARTIAL_RELEASE, DISPUTE, EXPIRE",
    ),
  );
  assert.ok(out.includes("  RELEASED             -> (none — terminal)"));
  assert.ok(
    out.includes(
      `main escrow ${DEMO_ESCROW_ID} (RELEASED): allowedEvents -> (none) — a terminal escrow offers no further events, so an escrow-list UI renders no actions for it`,
    ),
  );
  // Deposit-provenance tail: that segment traces the golden
  // deposit out of the main history alone and shows the no-FUND
  // copy's explicit failure.
  assert.match(
    out,
    /Deposit provenance \(depositAmountFromHistory on the main escrow history\):/,
  );
  assert.ok(
    out.includes(
      `  main escrow ${DEMO_ESCROW_ID}: depositAmountFromHistory -> 10630 (the sum of every FUND amount in the audit trail — matches the settlement report deposit 10630)`,
    ),
  );
  assert.ok(
    out.includes(
      `no-FUND copy (3 entries, every FUND entry removed): depositAmountFromHistory FAILED — settlement requires a FUND amount for ${DEMO_ESCROW_ID}: no FUND event in the audit history (a history with no FUND event cannot corroborate a deposit, so settlement refuses rather than guessing)`,
    ),
  );
  // Settlement-split tail: that segment splits the golden
  // deposit with settleRelease in isolation and prints the
  // conservation sum back to the gross and the report cross-check.
  assert.match(
    out,
    /Settlement split \(settleRelease on the main escrow deposit\):/,
  );
  assert.ok(
    out.includes(
      `  main escrow ${DEMO_ESCROW_ID}: settleRelease(gross 10630, proFeeBps 500, referralCredits 0) -> net 10098.5, proFee 531.5`,
    ),
  );
  assert.ok(
    out.includes(
      "  conservation: net 10098.5 + proFee 531.5 + referralCredits 0 = 10630 — equals gross 10630, the main escrow deposit (every part of the deposit is accounted for)",
    ),
  );
  assert.ok(
    out.includes(
      "cross-check: the settlement report above is this same split — creator net 10098.5 (= net), platform net 531.5 (= proFee), referrer net 0 (= referralCredits)",
    ),
  );
  // NDJSON round-trip tail: that segment exports the main
  // history as NDJSON and reads it back verbatim.
  assert.match(
    out,
    /Audit history NDJSON round-trip \(historyToNdjson \/ historyFromNdjson on the main escrow history\):/,
  );
  assert.ok(
    out.includes(
      `  main escrow ${DEMO_ESCROW_ID}: historyToNdjson -> 4 lines (one JSON entry per line, seq order, every line terminated)`,
    ),
  );
  assert.ok(
    out.includes(
      "  historyFromNdjson -> 4 entries — round-trip identical: seq chain 1 -> 4 continuous, final entry lands in RELEASED, every entry matches the original history verbatim",
    ),
  );
  assert.ok(
    out.includes(
      "  re-export: historyToNdjson(round-tripped entries) reproduces the NDJSON text byte-for-byte",
    ),
  );
  // Overdue-judgement tail: the closing segment judges a funded
  // escrow at three fixed instants — before (false), exactly at
  // the deadline (true), after (true) — and ends on the
  // escrow-unchanged line.
  assert.match(
    out,
    /Overdue judgement \(isOverdue on a funded escrow at three fixed instants\):/,
  );
  assert.ok(
    out.includes(
      `  before deadline (${DEMO_OVERDUE_CHECK_BEFORE_AT}): isOverdue -> false`,
    ),
  );
  assert.ok(
    out.includes(
      `  at deadline (${DEMO_OVERDUE_CHECK_AT_DEADLINE}): isOverdue -> true (boundary: now >= deadline counts as overdue)`,
    ),
  );
  assert.ok(
    out.includes(
      `  after deadline (${DEMO_OVERDUE_CHECK_AFTER_AT}): isOverdue -> true`,
    ),
  );
  assert.ok(
    out.includes(
      "escrow unchanged after the three judgements: still FUNDED (1 history entry) — a watchdog dispatches EXPIRE explicitly",
    ),
  );
  // State-diagram tail: that segment renders the
  // transition table as the README's Mermaid block and prints
  // its summary, ending on the closing-fence line.
  assert.match(
    out,
    /State diagram generation \(stateDiagram from the transition table\):/,
  );
  assert.ok(
    out.includes(
      "  stateDiagram(): 26 lines, 19 edges (generated from transitionTable() — the Mermaid block the README embeds verbatim)",
    ),
  );
  assert.ok(out.includes("  initial transition (line 3): [*] --> CREATED"));
  assert.ok(
    out.includes("  first edge (line 4): CREATED --> FUNDED : FUND"),
  );
  assert.ok(
    out.includes(
      "  last edge (line 22): DISPUTED --> RELEASED : ARBITRATE_SPLIT",
    ),
  );
  assert.ok(out.includes("  last line: ```"));
  // README diagram sync check tail: the segment after the
  // state-diagram segment reports the readmeDiagramInSync()
  // verdict — true, with the checked file and the CLI
  // equivalent printed.
  assert.match(
    out,
    /README diagram sync check \(readmeDiagramInSync on this repo's README\):/,
  );
  assert.ok(
    out.includes(
      "  readmeDiagramInSync(): true (README.md embeds the exact stateDiagram() block generated above — no diagram drift)",
    ),
  );
  assert.ok(
    out.includes(
      "  CLI equivalent: node dist/src/diagram.js --check (exit 0 in sync, exit 1 on drift — the same check test/diagram.test.ts runs)",
    ),
  );
  // Standalone history-parsing tail: the closing segment parses
  // the main history back on its own — the intact parse lands in
  // RELEASED and the tampered copy is rejected with the explicit
  // hash-chain error. The event-sourced rebuild tail follows,
  // and the snapshot round-trip tail then closes the demo.
  assert.match(
    out,
    /Standalone history parsing \(parseEscrowHistory on the main escrow history\):/,
  );
  assert.ok(
    out.includes(
      `  main escrow ${DEMO_ESCROW_ID}: history serialized to JSON, parsed standalone (no Escrow instance) -> 4 entries, final entry lands in RELEASED (seq 4 RELEASE VERIFIED -> RELEASED)`,
    ),
  );
  assert.ok(
    out.includes(
      `  tampered copy: entry seq ${DEMO_PARSED_HISTORY_TAMPERED_SEQ} (SUBMIT_MILESTONE) note rewritten — parseEscrowHistory FAILED — ${DEMO_PARSED_HISTORY_TAMPER_ERROR}`,
    ),
  );
  assert.ok(
    out.includes(
      "  original history after the tamper check: parseEscrowHistory still returns 4 entries (detached copy — the escrow's own history is untouched)",
    ),
  );
  // Event-sourced rebuild tail: that segment rebuilds the
  // main escrow from its history alone — deadline NOT
  // restored, the bare-history trade-off.
  assert.match(
    out,
    /Event-sourced rebuild \(Escrow\.fromHistory on the main escrow history\):/,
  );
  assert.ok(
    out.includes(
      `  main escrow ${DEMO_ESCROW_ID}: Escrow.fromHistory(id, history) -> rebuilt escrow in state RELEASED with 4 history entries (history alone — no snapshot envelope)`,
    ),
  );
  assert.ok(
    out.includes(
      `  deadline NOT restored: main escrow deadline is ${DEMO_REBUILT_DEADLINE}, rebuilt escrow deadline is undefined — a bare history carries no deadline (nor the consumed idempotency keys); use fromJSON when those must survive`,
    ),
  );
  assert.ok(
    out.includes(
      `  original escrow after the rebuild: still RELEASED with its deadline ${DEMO_REBUILT_DEADLINE} intact (the rebuild reads the history and dispatches nothing)`,
    ),
  );
  // Snapshot round-trip tail: that segment exports
  // the main escrow with toJSON and restores it with
  // fromJSON — the deadline IS restored, the envelope
  // contrast.
  assert.match(
    out,
    /Snapshot round-trip \(Escrow\.toJSON \/ Escrow\.fromJSON on the main escrow\):/,
  );
  assert.ok(
    out.includes(
      `  main escrow ${DEMO_ESCROW_ID}: toJSON() -> snapshot v 1 (id + state + 4 history entries + deadline) serialized to ${DEMO_SNAPSHOT_SERIALIZED_BYTES} bytes — the persistence envelope a document store keeps`,
    ),
  );
  assert.ok(
    out.includes(
      `  Escrow.fromJSON(parsed snapshot) -> restored escrow in state RELEASED with 4 history entries — state and every entry identical to the original verbatim`,
    ),
  );
  assert.ok(
    out.includes(
      `  deadline restored: main escrow deadline is ${DEMO_REBUILT_DEADLINE}, restored escrow deadline is ${DEMO_REBUILT_DEADLINE} — the envelope carries the deadline (and the consumed idempotency keys) that a bare history cannot`,
    ),
  );
  assert.ok(
    out.includes(
      `  original escrow after the round-trip: still RELEASED with its deadline ${DEMO_REBUILT_DEADLINE} intact (the round-trip reads the escrow and dispatches nothing)`,
    ),
  );
  // Machine-readable transition-table segment: it
  // serializes the same transition table as canonical
  // JSON — the form a caller feeds to static validation
  // or code generation.
  assert.match(
    out,
    /Machine-readable transition table \(transitionTableJson from the transition table\):/,
  );
  assert.ok(
    out.includes(
      "  transitionTableJson(): 1580 bytes, 19 edges (canonical JSON — the machine-readable form of the same table stateDiagram() renders for humans, byte-identical to the committed transition-table snapshot)",
    ),
  );
  assert.ok(
    out.includes(
      "  parsed back: 19 edges, every (from, event, to) triple matches transitionTable() edge for edge",
    ),
  );
  assert.ok(out.includes("  first edge: CREATED --FUND--> FUNDED"));
  assert.ok(out.includes("  last edge: DISPUTED --ARBITRATE_SPLIT--> RELEASED"));
  // Money-guard tail: the segment runs the shared amount
  // boundary check over its fixed legal corpus and its
  // illegal pair.
  assert.match(
    out,
    /Money guard \(assertNonNegativeMoney on the shared amount boundary\):/,
  );
  assert.ok(
    out.includes(
      "  accepted: 0, 0.01, 10630, 1000000.25 — every legal amount passes without throwing (zero, a cent, the golden deposit, a large amount with cents)",
    ),
  );
  assert.ok(
    out.includes(
      '  rejected: -1 -> "amount must be a finite non-negative number"',
    ),
  );
  assert.ok(
    out.includes(
      '  rejected: NaN -> "amount must be a finite non-negative number"',
    ),
  );
  // Subscription tail: that segment fans two fixed
  // dispatches out to a collecting listener, unsubscribes
  // it, and prints the zero-new-notifications line after
  // one further dispatch.
  assert.match(
    out,
    /Subscription notifications \(Escrow\.subscribe on a branch escrow\):/,
  );
  assert.ok(
    out.includes("  notification 1: FUND CREATED -> FUNDED (entry seq 1)"),
  );
  assert.ok(
    out.includes(
      "  notification 2: SUBMIT_MILESTONE FUNDED -> MILESTONE_SUBMITTED (entry seq 2)",
    ),
  );
  assert.ok(
    out.includes(
      "  listener received after unsubscribe: 2 notification(s) (unchanged — VERIFY_PASS produced no new notification)",
    ),
  );
  // Deadline-clearing tail: that segment clears a fixed
  // past deadline (overdue true -> false, deadline read
  // back undefined) and shows the no-deadline clear as a
  // no-op.
  assert.match(out, /Deadline clearing \(clearDeadline on funded escrows\):/);
  assert.ok(
    out.includes(
      `  escrow ${DEMO_CLEAR_DEADLINE_ESCROW_ID}: state FUNDED, deadline ${DEMO_CLEAR_DEADLINE_DEADLINE} — at ${DEMO_CLEAR_DEADLINE_CHECK_AT} isOverdue -> true (past the deadline, non-terminal)`,
    ),
  );
  assert.ok(
    out.includes(
      `  after clearDeadline(): getDeadline() -> undefined, isOverdue at ${DEMO_CLEAR_DEADLINE_CHECK_AT} -> false (deadline removed — clearing dispatches nothing, escrow still FUNDED)`,
    ),
  );
  assert.ok(
    out.includes(
      `  escrow ${DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID} (no deadline set): clearDeadline() is a no-op — getDeadline() -> undefined, isOverdue at ${DEMO_CLEAR_DEADLINE_CHECK_AT} -> false, state still FUNDED (1 history entry)`,
    ),
  );
  // Approval-log tail: that segment prints the
  // dispute quorum's full audit trail in record order and
  // the expiry contrast (count drops, trail retained);
  // the single-target delivery segment then closes the demo.
  assert.match(out, /Quorum approval log \(approvalLog audit trail\):/);
  assert.ok(
    out.includes(
      `  approval 1: ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[0]!.signerId} at ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[0]!.at}`,
    ),
  );
  assert.ok(
    out.includes(
      `  approval 2: ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[1]!.signerId} at ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[1]!.at}`,
    ),
  );
  assert.ok(
    out.includes(
      `  at ${DEMO_APPROVAL_LOG_CHECK_AT} the first vote is 60001 ms old — past the window: approvalCount 1, hasQuorum: false`,
    ),
  );
  assert.ok(
    out.includes(
      "  approvalLog() after expiry: 2 entries retained (arb-1, arb-2) — expiry never deletes the audit trail; only revoke() removes a signer's entries",
    ),
  );
  // Single-target delivery tail: that segment delivers
  // the main webhook alone through a scripted fake fetch —
  // 500 then 200, success after exactly one retry, the
  // captured signature verified over the wire body.
  assert.match(
    out,
    /Single-target webhook delivery \(deliverSettlementWebhook via scripted fake fetch, zero network\):/,
  );
  assert.ok(
    out.includes(
      `  endpoint: ${DEMO_SINGLE_DELIVERY_URL} — the main escrow's signed webhook (eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered alone, the single-endpoint entry point under the fan-out wrapper`,
    ),
  );
  assert.ok(
    out.includes(
      "  attempt 1: scripted 500 (retryable 5xx) — attempt 2: scripted 200; result: status 200, attempts 2 (succeeded after exactly one retry, backoffMs 0 — no real waiting)",
    ),
  );
  assert.ok(
    out.includes(
      "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received verifies over the captured body: verifySettlementWebhook: ok",
    ),
  );
  // 429 Retry-After delivery tail: that segment runs
  // the rate-limit retry path end to end — scripted 429
  // with the pinned hint, parsed then clamped to a zero
  // wait by maxRetryDelayMs 0, scripted 200 on the retry.
  assert.match(
    out,
    /429 Retry-After webhook delivery \(deliverSettlementWebhook via scripted fake fetch, zero network\):/,
  );
  assert.ok(
    out.includes(
      `  attempt 1: scripted 429 with Retry-After: ${DEMO_RETRY_AFTER_DELIVERY_HINT} (parseRetryAfter -> ${DEMO_RETRY_AFTER_DELIVERY_HINT_MS} ms) — attempt 2: scripted 200; result: status 200, attempts 2`,
    ),
  );
  assert.ok(
    out.includes(
      "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ok",
    ),
  );
  // Dedupe snapshot tail: that segment persists a
  // fresh dedupe across a simulated restart — two ids new
  // then duplicate, snapshot exported (version + count
  // only), restored counters at zero with both ids still
  // duplicates, and the v:2 copy rejected.
  assert.match(
    out,
    /Dedupe snapshot persistence \(SettlementEventDedupe exportSnapshot \/ restore across a restart\):/,
  );
  assert.ok(
    out.includes(
      `  exportSnapshot(): v 1, ${DEMO_DEDUPE_SNAPSHOT_ENTRIES.length} entries — only the version and entry count are printed, never the full entries (persist the JSON before shutdown)`,
    ),
  );
  assert.ok(
    out.includes(
      "  after JSON round-trip + SettlementEventDedupe.restore(): stats size 2, hits 0, misses 0, evictions 0 — counters restart at zero, the recorded ids do not",
    ),
  );
  assert.ok(
    out.includes(
      `  tampered snapshot rejected: a detached copy with v changed to 2 throws "${DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR}" — a corrupt snapshot fails loudly at startup instead of silently disabling deduplication`,
    ),
  );
  // Dedupe clear segment: the segment after the snapshot
  // segment resets a fresh dedupe with clear() — one id
  // new then duplicate with pinned stats, size and stats
  // all zero after the clear, the same id new again.
  assert.match(
    out,
    /Dedupe clear reset \(SettlementEventDedupe\.clear\(\) — explicit window reset\):/,
  );
  assert.ok(
    out.includes(
      "  clear(): size 0 — stats size 0, hits 0, misses 0, evictions 0 (every recorded id dropped, every counter reset to zero)",
    ),
  );
  assert.ok(
    out.includes(
      `  same eventId after clear — checkAndRecord: false (new event again, recorded — the reset reopened the window on purpose); stats after re-record: size 1, hits 0, misses 1, evictions 0 (counting restarts from zero)`,
    ),
  );
  // Dedupe capacity segment: the segment after the clear
  // segment shows the capacity bound — maxEntries 3, the
  // fourth distinct id evicts the oldest by LRU, the
  // evicted id counts as new again, and maxEntries 0 is
  // rejected at construction.
  assert.match(
    out,
    /Dedupe capacity eviction \(SettlementEventDedupe maxEntries — bounded memory at the receiver\):/,
  );
  assert.ok(
    out.includes(
      `  eventId ${DEMO_DEDUPE_CAPACITY_EVENT_IDS[3]} — checkAndRecord: false (new event; capacity exceeded, oldest entry ${DEMO_DEDUPE_CAPACITY_EVENT_IDS[0]} evicted by LRU); stats: size 3, hits 1, misses 4, evictions 1`,
    ),
  );
  assert.ok(
    out.includes(
      `  invalid capacity rejected: new SettlementEventDedupe({ maxEntries: 0 }) throws "${DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR}"`,
    ),
  );
  // Subscribe onError tail: that segment routes a
  // throwing listener's errors to onError — 3 reports with
  // dispatch contexts, a throwing onError swallowed on the
  // probe escrow, and a non-function onError rejected.
  assert.match(
    out,
    /Subscribe onError error routing \(Escrow\.subscribe\(listener, \{ onError \}\) on a branch escrow\):/,
  );
  assert.ok(
    out.includes(
      `  onError received: 3 report(s) — first: "${DEMO_ONERROR_LISTENER_ERROR}" on FUND CREATED -> FUNDED (the error travels with its dispatch context)`,
    ),
  );
  assert.ok(
    out.includes(
      "  all contexts: FUND CREATED -> FUNDED; SUBMIT_MILESTONE FUNDED -> MILESTONE_SUBMITTED; VERIFY_PASS MILESTONE_SUBMITTED -> VERIFIED",
    ),
  );
  assert.ok(
    out.includes(
      `  non-function onError rejected at subscribe time: "${DEMO_ONERROR_INVALID_ERROR}" — nothing was registered (listenerCount still 1)`,
    ),
  );
  // Quorum revoke tail: the segment revokes one
  // vote (count drops below threshold), re-approves it
  // (threshold restored, re-voter last), and rejects an
  // unknown signer and a never-approved signer.
  assert.match(out, /Quorum revoke \(Quorum\.revoke\(\) — a signer changes their vote\):/);
  assert.ok(
    out.includes(
      `  revoke ${DEMO_QUORUM_SIGNERS[0]}: approvalCount 1, hasQuorum: false — approvals now [${DEMO_QUORUM_SIGNERS[1]}], approvalLog keeps 1 entry (revoke removes the signer's entries; expiry never does)`,
    ),
  );
  // AbortSignal tail: that segment aborts one
  // delivery before it starts and another during its
  // backoff sleep.
  assert.match(out, /Webhook delivery abort \(deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network\):/);
  assert.ok(
    out.includes(
      "  an abort is a caller request to stop, never a retryable failure: neither shape retries, sleeps it off, or reports success",
    ),
  );
  // expectedSeq tail: that segment drives a branch
  // escrow through the optimistic-concurrency guard —
  // matching pins advance, a stale pin is refused,
  // invalid pins are refused, and an unguarded dispatch
  // is unchanged.
  assert.match(out, /Optimistic concurrency \(dispatch expectedSeq guard on a branch escrow\):/);
  assert.ok(
    out.includes(
      `  escrow ${DEMO_EXPECTED_SEQ_ESCROW_ID}: FUND with expectedSeq 0 (the empty history): -> FUNDED, seq 0 -> 1 (a matching guard advances exactly one entry)`,
    ),
  );
  assert.ok(
    out.includes(
      `  VERIFY_PASS retried with stale expectedSeq 1 (a second writer still holding the seq-1 snapshot): throws "${DEMO_EXPECTED_SEQ_STALE_ERROR}" — state stays MILESTONE_SUBMITTED, history stays 2 entries (nothing appended, nothing overwritten)`,
    ),
  );
  assert.ok(
    out.includes(
      "  VERIFY_PASS without expectedSeq: -> VERIFIED, seq 2 -> 3 (omitting the guard preserves the pre-guard behavior)",
    ),
  );
  // verifyEvidence tail: that segment drives two
  // branch escrows through the evidence gate — an
  // evidence-free VERIFY_PASS is refused on the strict
  // escrow, the same dispatch with evidence passes,
  // and a default escrow is unchanged.
  assert.match(out, /Verify evidence gate \(EscrowOptions\.requireVerifyEvidence on branch escrows\):/);
  assert.ok(
    out.includes(
      `  VERIFY_PASS without evidence: throws "${DEMO_VERIFY_EVIDENCE_ERROR}" — state stays MILESTONE_SUBMITTED, history stays 2 entries (nothing appended)`,
    ),
  );
  assert.ok(
    out.includes(
      `  VERIFY_PASS with evidence "${DEMO_VERIFY_EVIDENCE_REF}": -> VERIFIED, evidence recorded verbatim on the audit entry (the library records the caller's reference; it does not verify the oracle or proof itself)`,
    ),
  );
  // auditKey tail: that segment drives a keyed
  // branch escrow through the HMAC audit chain — the
  // correct key verifies, a wrong key and no key fail
  // closed, and a rewritten middle entry fails even
  // for the key holder.
  assert.match(out, /Keyed audit chain \(verifyHistoryChain with EscrowOptions\.auditKey on a branch escrow\):/);
  assert.ok(
    out.includes(
      `  verifyHistoryChain(history, auditKey): true (the correct key recomputes every HMAC link)`,
    ),
  );
  assert.ok(
    out.includes(
      `  verifyHistoryChain(history, wrong key): false (a wrong key recomputes nothing — fail-closed)`,
    ),
  );
  assert.ok(
    out.includes(
      `  tampered copy: SUBMIT_MILESTONE note rewritten to "${DEMO_AUDIT_KEY_TAMPERED_NOTE}" — verifyHistoryChain(tampered, auditKey): false (tamper detected even for the key holder: the stored HMAC no longer recomputes)`,
    ),
  );
  // timeout tail: the segment delivers the signed
  // webhook against a hanging fake fetch — the pinned
  // short timeout fails the delivery after one attempt,
  // an illegal timeoutMs throws before any fetch, and a
  // generous timeout succeeds unchanged.
  assert.match(out, /Webhook delivery timeout \(deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network\):/);
  assert.ok(
    out.includes(
      `  timed out: endpoint ${DEMO_TIMEOUT_URL} never answers (the hanging fake fetch only rejects on abort), timeoutMs ${DEMO_TIMEOUT_MS} ms, retries 0 — delivery fails "${DEMO_TIMEOUT_DELIVERY_ERROR}": fake fetch called 1 time(s), exactly 1 attempt`,
    ),
  );
  assert.ok(
    out.includes(
      `  illegal timeoutMs 0: delivery throws "${DEMO_TIMEOUT_INVALID_ERROR}" before any request: fake fetch called 0 time(s)`,
    ),
  );
  // Idempotency-Key tail: the segment delivers the
  // signed webhook over a loopback server with the
  // same key on both attempts; the demo no longer ends
  // here - the fan-out limit segment (backlog #649)
  // follows it, and the delivery-jitter segment
  // (backlog #679) closes the demo after that one.
  assert.match(
    out,
    /Settlement webhook Idempotency-Key header \(deliverSettlementWebhook retry over a loopback server\):/,
  );
  assert.ok(
    out.includes(
      `  retry wire check: 2 captured POSTs — the Idempotency-Key header on attempt 1 and on the retry are both ${DEMO_WEBHOOK_EVENT_ID}, identical to each other and to the body eventId on both attempts`,
    ),
  );
  assert.ok(
    out.includes(
      "  aggregate: 1 delivered, 1 failed, deadlineExceeded true - the cap and the deadline are caller-side guards: the cap fails the call before any request, the deadline stops only the in-flight endpoints",
    ),
  );
  // Delivery-jitter tail: the segment delivers
  // the same webhook on a 500/500/200 script twice -
  // jittered waits inside their windows, exact waits on
  // the pure schedule. It no longer closes the demo:
  // the scheduler next-deadline segment (backlog #846)
  // follows it.
  assert.match(
    out,
    /Settlement webhook delivery jitter \(deliverSettlementWebhook jitterMs retry backoff over a loopback server\):/,
  );
  assert.ok(
    out.includes(
      `  jittered: ${DEMO_JITTER_PATH} answered 500, 500, 200 under backoffMs 10, jitterMs 50, retries 2 - result: status 200, attempts 3; the 2 backoff waits fell inside [10, 60] and [20, 70] (only the intervals are printed, never the random draws, so the output stays byte-identical across runs)`,
    ),
  );
  assert.ok(
    out.includes(
      `  exact: ${DEMO_JITTER_EXACT_PATH} answered 500, 500, 200 under backoffMs 10, jitterMs 0 - result: status 200, attempts 3; the 2 backoff waits were exactly [10, 20], the pure exponential schedule`,
    ),
  );
  assert.ok(
    out.includes(
      `  unchanged: 3 captured POSTs on each path carried byte-identical bodies and the X-Signature verifies over the wire body under the demo secret (jittered true, exact true) - jitter only spreads the waits, it never changes the signed payload or the eventId ${DEMO_WEBHOOK_EVENT_ID}`,
    ),
  );
  // Scheduler next-deadline segment, followed by the
  // refund-settlement segment and then the reconciliation
  // closing segment: the scheduler screens the mixed
  // seven-escrow batch, prints one verdict line per member,
  // and ends on its purity line; the demo itself ends on
  // the reconciliation segment's summary line.
  assert.match(
    out,
    /Scheduler next deadline \(nextEscrowDeadline over a mixed batch\):/,
  );
  assert.ok(
    out.includes(
      `  fixed now: ${DEMO_STALE_NOW} — only non-terminal escrows with a deadline strictly in the future qualify; ties keep input order`,
    ),
  );
  assert.ok(
    out.includes(
      `  ${DEMO_SCHED_EARLIEST_ID}: FUNDED, deadline ${DEMO_SCHED_EARLIEST_DEADLINE} — earliest upcoming, the scheduler wakes for this one`,
    ),
  );
  assert.ok(
    out.includes(
      `  ${DEMO_SCHED_TERMINAL_ID}: RELEASED (terminal), deadline ${DEMO_SCHED_TERMINAL_DEADLINE} — future and earlier than the winner, yet excluded: a settled escrow's deadline schedules nothing`,
    ),
  );
  assert.ok(
    out.includes(
      `  next: ${DEMO_SCHED_EARLIEST_ID} at ${DEMO_SCHED_EARLIEST_DEADLINE} — arm one timer for this deadline; when it fires, re-screen with expiredEscrows and expire via expireOverdueEscrows, so a deadline that moved (or an escrow that settled) between arming and firing cannot expire something that should no longer expire`,
    ),
  );
  assert.ok(
    out.includes(
      `  pure: the call dispatched nothing — all seven escrows keep their state and history length`,
    ),
  );
  // Refund-settlement tail: the segment walks a further
  // escrow to REFUNDED and settles it with settleRefund —
  // sponsor whole, others 0, balanced.
  assert.ok(
    out.includes(
      `  totalOutflow: 10630 — balanced: true (outflow equals the deposit exactly)`,
    ),
  );
  // Reconciliation tail: the segment pairs three settlement
  // reports against an external ledger into all four groups.
  assert.match(
    out,
    /Settlement reconciliation \(reconcileSettlements against an external ledger\):/,
  );
  assert.ok(
    out.includes(
      `  ${DEMO_RECONCILE_MISMATCH_ID}: amount mismatch — report 10630 vs ledger 10000`,
    ),
  );
  assert.ok(
    out.includes(
      "  groups: matched 1, report-only 1, ledger-only 1, amount mismatch 1 — matched outflow 10630",
    ),
  );
  // Snapshot-comparison tail: the segment diffs two snapshots of
  // one escrow and ends on the cross-escrow rejection line —
  // followed now by the webhook-outbox segment, the redrive
  // segment, the retry segment, the caller-string-length-limits
  // segment, and the event-level RBAC segment that closes the
  // demo.
  assert.match(
    out,
    /Snapshot comparison \(diffEscrowSnapshots between two snapshots of one escrow\):/,
  );
  assert.ok(
    out.includes(
      `  ${DEMO_SNAPSHOT_DIFF_ID}: FUNDED -> MILESTONE_SUBMITTED — stateChanged, history appended seq 2..2 (SUBMIT_MILESTONE)`,
    ),
  );
  assert.ok(
    out.includes(
      `  cross-escrow diff rejected: snapshot diff failed: cannot diff snapshots of different escrows ("DEMO-ESC-033" vs "DEMO-ESC-034")`,
    ),
  );
  // Webhook-outbox tail: the segment records three scripted
  // 500s into the outbox (pending, then dead-letter) and clears
  // the recovered pair with its 200; it is followed by the
  // error-truncation segment, then the redrive segment, which
  // drains the dead letter, and then by the
  // caller-string-length-limits segment and the
  // event-level RBAC segment that now closes the demo.
  assert.match(
    out,
    /Webhook outbox \(SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter\):/,
  );
  assert.ok(
    out.includes(
      `  ${DEMO_OUTBOX_ENDPOINT} — event ${DEMO_WEBHOOK_EVENT_ID}: 3 scripted 500s, no retries (retries 0, backoffMs 0), each recorded in the outbox`,
    ),
  );
  assert.ok(
    out.includes(
      "  after 2 failures: pending 1 (attempts 2), dead letter 0 — still retryable",
    ),
  );
  assert.ok(
    out.includes(
      "  after 3 failures: pending 0, dead letter 1 (attempts 3, capped at maxAttempts 3) — needs a human",
    ),
  );
  assert.ok(
    out.includes(
      `  recovered event ${DEMO_OUTBOX_RECOVERED_EVENT_ID}: 1 failure (pending, attempts 1), then 200 — the success cleared the pair; ledger ends pending 0, dead letter 1`,
    ),
  );
  // Redrive tail: the dead-lettered pair comes back to pending at
  // the fixed later clock, a second redrive while pending is
  // rejected, and one 200 after the fix drains the dead letter.
  assert.match(
    out,
    /Webhook outbox redrive \(SettlementWebhookOutbox\.redrive: the dead letter comes back to pending\):/,
  );
  assert.ok(
    out.includes(
      `  ${DEMO_OUTBOX_ENDPOINT} — event ${DEMO_WEBHOOK_EVENT_ID}: dead-lettered at attempts 3, redriven at ${DEMO_OUTBOX_REDRIVE_NOW} — back to pending, attempts reset to 0, lastAt stamped with the redrive time`,
    ),
  );
  assert.ok(
    out.includes(
      `  redriving the pending pair again rejected: ${DEMO_OUTBOX_REDRIVE_PENDING_ERROR}`,
    ),
  );
  assert.ok(
    out.includes(
      "  redelivery after the fix: 200 on the first attempt — the success cleared the pair; ledger ends pending 0, dead letter 0",
    ),
  );
  // Caller-string-length-limits tail: the segment refuses
  // one-over-the-cap values for all seven caller-supplied
  // strings and accepts the exact at-cap values; it is
  // followed by the event-level RBAC segment that now closes
  // the demo, and the demo ends on the no-policy line.
  assert.match(
    out,
    /Caller string length limits \(caller-supplied identifiers are capped, never truncated\):/,
  );
  assert.ok(
    out.includes(
      `  actor: 257 chars rejected — "${DEMO_LIMITS_ACTOR_ERROR}" — state/history unchanged; 256 chars accepted`,
    ),
  );
  assert.ok(
    out.includes(
      `  eventId: 257 chars rejected — "${DEMO_LIMITS_EVENT_ID_ERROR}" — no webhook built; 256 chars accepted and verifies`,
    ),
  );
  assert.ok(
    out.includes(
      `  escrow id: 257 chars rejected — "${DEMO_LIMITS_ESCROW_ID_ERROR}" — nothing constructed; 256 chars accepted`,
    ),
  );
  assert.ok(
    out.includes(
      `  quorum evidence: 32769 chars rejected — "${DEMO_LIMITS_EVIDENCE_ERROR}" — approval log unchanged; 32768 chars accepted (approvalCount 1)`,
    ),
  );
  assert.ok(
    out.includes(
      `  idempotencyKey: 257 chars rejected — "${DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR}" — key not consumed, history unchanged; 256 chars accepted and a replay with the same key is a no-op`,
    ),
  );
  assert.ok(
    out.includes(
      `  note: 32769 chars rejected — "${DEMO_LIMITS_NOTE_ERROR}" — state/history unchanged; 32768 chars accepted on the FUND entry`,
    ),
  );
  assert.ok(
    out.includes(
      `  settlementRef: 257 chars rejected — "${DEMO_LIMITS_SETTLEMENT_REF_ERROR}" — escrow stayed VERIFIED; 256 chars accepted and recorded on the RELEASE entry`,
    ),
  );
  // Event-level RBAC tail: the closing segment gates FUND /
  // DISPUTE / arbitration to the listed actors and drives a
  // policy-free escrow the same route with no actor at all.
  assert.match(
    out,
    /Event-level RBAC \(rolePolicy gates covered events to the listed actors\):/,
  );
  assert.ok(
    out.includes(
      `  policy escrow ${DEMO_ROLE_POLICY_ESCROW_ID} (constructed with rolePolicy { FUND: [sponsor], DISPUTE: [moderator], ARBITRATE_RELEASE: [arbiter], ARBITRATE_REFUND: [arbiter] }): FUND by sponsor at ${DEMO_ROLE_POLICY_FUND_AT} -> FUNDED; SUBMIT_MILESTONE and VERIFY_PASS with no actor -> VERIFIED (events the policy does not cover are unrestricted — no actor needed; the allowlist is an authorization check on the actor name, not identity authentication — a real deployment authenticates its actors itself)`,
    ),
  );
  assert.ok(
    out.includes(
      `  covered event, wrong or missing actor (${DEMO_ROLE_POLICY_ESCROW_ID}): FUND by creator -> rejected: "actor not authorized for FUND: "creator" is not in [sponsor]"; FUND with no actor -> rejected: "actor not authorized for FUND: policy requires an actor in [sponsor]"; state after both rejections: CREATED, history entries: 0 (a rejected dispatch appends nothing — the check runs before the audit entry is written)`,
    ),
  );
  assert.ok(
    out.includes(
      `  DISPUTE by creator -> rejected: "actor not authorized for DISPUTE: "creator" is not in [moderator]"; DISPUTE with no actor -> rejected: "actor not authorized for DISPUTE: policy requires an actor in [moderator]"; state after both rejections: VERIFIED, history entries: 3`,
    ),
  );
  assert.ok(
    out.includes(
      `  ARBITRATE_RELEASE by moderator -> rejected: "actor not authorized for ARBITRATE_RELEASE: "moderator" is not in [arbiter]"; ARBITRATE_RELEASE with no actor -> rejected: "actor not authorized for ARBITRATE_RELEASE: policy requires an actor in [arbiter]"; state after both rejections: DISPUTED, history entries: 4; ARBITRATE_RELEASE by arbiter -> RELEASED`,
    ),
  );
  assert.ok(
    out.includes(
      `  no policy, no check (${DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID}): an escrow constructed without rolePolicy is driven FUND -> SUBMIT_MILESTONE -> VERIFY_PASS -> DISPUTE -> ARBITRATE_RELEASE with no actor at all -> RELEASED, history entries: 5 (omitting the policy preserves the exact pre-policy behavior — no event requires an actor anywhere)`,
    ),
  );
  // Settlement-position tail: the closing segment prints the
  // funded / released / locked triple for funded-only,
  // partially-released, and released escrows, including the
  // terminal non-additivity.
  assert.match(
    out,
    /Settlement position \(settlementPosition: the funded \/ released \/ refunded \/ locked figures for one escrow\):/,
  );
  assert.ok(
    out.includes(
      `  funded (${DEMO_SETTLEMENT_POSITION_FUNDED_ID}): FUND ${DEMO_SETTLEMENT_POSITION_FUND_AMOUNT} at ${DEMO_SETTLEMENT_POSITION_FUND_AT} -> FUNDED, settlementPosition -> { funded: 10630, released: 0, refunded: 0, locked: 10630 } (nothing released yet, so funded = released + refunded + locked)`,
    ),
  );
  assert.ok(
    out.includes(
      `  partially released (${DEMO_SETTLEMENT_POSITION_PARTIAL_ID}): FUND ${DEMO_SETTLEMENT_POSITION_FUND_AMOUNT}, then PARTIAL_RELEASE ${DEMO_SETTLEMENT_POSITION_PARTIAL_AMOUNT} at ${DEMO_SETTLEMENT_POSITION_PARTIAL_AT} -> still FUNDED, settlementPosition -> { funded: 10630, released: 4000, refunded: 0, locked: 6630 } (before any terminal event the figures add up)`,
    ),
  );
  assert.ok(
    out.includes(
      `  released (${DEMO_SETTLEMENT_POSITION_RELEASED_ID}): FUND ${DEMO_SETTLEMENT_POSITION_FUND_AMOUNT} -> SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE at ${DEMO_SETTLEMENT_POSITION_RELEASE_AT} -> RELEASED, settlementPosition -> { funded: 10630, released: 0, refunded: 0, locked: 0 } (the terminal leg is not a tranche, so after settlement the figures do not add up — read locked, not funded - released)`,
    ),
  );
  // NDJSON transport tail: the closing segment ships the
  // released / partially-released / error batch plain and keyed
  // and refuses a flipped MAC character.
  assert.match(
    out,
    /Settlement reports NDJSON transport \(settlementReportsToNdjson \/ settlementReportsFromNdjson: ship the day-end batch, plain and keyed\):/,
  );
  assert.ok(
    out.includes(
      `  batch: ${DEMO_ESCROW_ID} released, ${DEMO_PARTIAL_RELEASE_REPORT_ID} partially-released (tranche 4252, remaining 6378), ${DEMO_PENDING_ESCROW_ID} error — 3 entries, the failure rides along instead of aborting the batch`,
    ),
  );
  assert.ok(
    out.includes(
      `  tampered: one flipped MAC character on line 1 -> rejected: "${DEMO_REPORTS_NDJSON_TAMPERED_ERROR}" (a signed import cannot silently accept an edited line)`,
    ),
  );
  // Minor-unit + settlement-completeness tail: the closing
  // segment round-trips the fixed vectors and prints the
  // isSettlementComplete truth table.
  assert.match(
    out,
    /Minor-unit conversion \+ settlement completeness \(toMinorUnits \/ fromMinorUnits \/ isSettlementComplete\):/,
  );
  assert.ok(
    out.includes(
      "  float sum 0.1 + 0.2: amount 0.30000000000000004 -> toMinorUnits(0.30000000000000004) = 30; fromMinorUnits(30) = 0.3 (binary-float dust does not become a 31st cent; round-trip cent-exact)",
    ),
  );
  assert.ok(
    out.includes(
      `  isSettlementComplete(${DEMO_PENDING_ESCROW_ID} FUNDED) = false; with { exact: true } = false (still funded, nothing settled yet)`,
    ),
  );
  // Arbitration-split + staged partial-releases tail: the closing
  // segment divides the golden deposit in dollars and settles
  // three staged tranches in cents until the balance clears.
  assert.match(
    out,
    /Arbitration split \+ staged partial releases \(settleArbitrationSplit \/ settlePartialReleasesCents\):/,
  );
  assert.ok(
    out.includes(
      "  arbitration split: settleArbitrationSplit(gross 10630, creator 7441, proFeeBps 500) -> creatorNet 7068.95, proFee 372.05, sponsor 3189, referralCredits 0, totalOutflow 10630, balanced true (fee on the creator share only; creatorNet + proFee + sponsor conserves the gross to the cent, agreeing with the cents split above at exactly x100)",
    ),
  );
  assert.ok(
    out.includes(
      "  tranche 3: releasedCents 318900, proFeeCents 15945, netCents 302955, cumulativeReleasedCents 1063000, remainingCents 0 (final tranche clears the locked balance; cumulative never exceeds the gross)",
    ),
  );
  // Batch-totals tail: the closing segment reads a mixed
  // funded/released/refunded/partial batch through the three
  // batch total readers.
  assert.match(
    out,
    /Batch totals \(totalDeposited \/ totalLocked \/ totalReleased\):/,
  );
  assert.ok(
    out.includes(
      "  batch of 4: totalDeposited 4600, totalLocked 1250, totalReleased 2850, returned 500 (conservation: deposited 4600 = locked 1250 + released 2850 + returned 500; terminal escrows hold 0 locked, and the refunded escrow counts only its pre-refund tranche as released)",
    ),
  );
  // Unspecified-currency tail: the closing segment shows the
  // currency-less report landing in the UNSPECIFIED bucket beside
  // an explicit-USD report.
  assert.match(
    out,
    /Unspecified settlement currency \(UNSPECIFIED_SETTLEMENT_CURRENCY\):/,
  );
  assert.ok(
    out.includes(
      '  DEMO-CURRENCY-UNSPECIFIED: report currency absent (no currency key) -> summary bucket "UNSPECIFIED" (UNSPECIFIED_SETTLEMENT_CURRENCY = "UNSPECIFIED"; a missing label is not folded into any real currency\'s bucket)',
    ),
  );
  assert.ok(
    out
      .trimEnd()
      .endsWith(
        "  batch buckets: [UNSPECIFIED, USD], 1 report each, totalDeposit 10630 per bucket (a mixed batch is read bucket by bucket, never as single-currency money)",
      ),
  );
});

test("demo shows the state diagram generation segment in-process: the generated block matches the hand-written diagram line by line", async () => {
  const { stateDiagramText, stateDiagramEdgeCount, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-written expectations — the full 25-line Mermaid block
  // written out here line by line from TRANSITIONS in
  // src/stateMachine.ts, never derived by calling stateDiagram
  // itself. test/diagram.test.ts and the bench stateDiagram
  // fixture pin the same shape independently.
  const EXPECTED_LINES = [
    "```mermaid",
    "stateDiagram-v2",
    "    [*] --> CREATED",
    "    CREATED --> FUNDED : FUND",
    "    CREATED --> EXPIRED : EXPIRE",
    "    FUNDED --> FUNDED : FUND",
    "    FUNDED --> FUNDED : PARTIAL_RELEASE",
    "    FUNDED --> FUNDED : PARTIAL_REFUND",
    "    FUNDED --> MILESTONE_SUBMITTED : SUBMIT_MILESTONE",
    "    FUNDED --> DISPUTED : DISPUTE",
    "    FUNDED --> EXPIRED : EXPIRE",
    "    MILESTONE_SUBMITTED --> VERIFIED : VERIFY_PASS",
    "    MILESTONE_SUBMITTED --> DISPUTED : VERIFY_FAIL",
    "    MILESTONE_SUBMITTED --> FUNDED : PARTIAL_RELEASE",
    "    MILESTONE_SUBMITTED --> DISPUTED : DISPUTE",
    "    MILESTONE_SUBMITTED --> EXPIRED : EXPIRE",
    "    VERIFIED --> RELEASED : RELEASE",
    "    VERIFIED --> DISPUTED : DISPUTE",
    "    VERIFIED --> EXPIRED : EXPIRE",
    "    DISPUTED --> RELEASED : ARBITRATE_RELEASE",
    "    DISPUTED --> REFUNDED : ARBITRATE_REFUND",
    "    DISPUTED --> RELEASED : ARBITRATE_SPLIT",
    "    RELEASED --> [*]",
    "    REFUNDED --> [*]",
    "    EXPIRED --> [*]",
    "```",
  ];
  assert.deepEqual(stateDiagramText.split("\n"), EXPECTED_LINES);
  // The shape the backlog pins: first line is the mermaid fence,
  // the block carries the stateDiagram-v2 header, and the edge
  // count equals the transition table's edge count.
  assert.equal(stateDiagramText.split("\n")[0], "```mermaid");
  assert.ok(stateDiagramText.includes("stateDiagram-v2"));
  assert.equal(stateDiagramEdgeCount, 19);
  assert.equal(stateDiagramEdgeCount, transitionTable().length);
  // Cross-check against the library generator itself — the demo
  // segment is not self-certifying.
  assert.equal(stateDiagramText, stateDiagram());
  // The segment follows the overdue-judgement segment and
  // prints its summary lines verbatim; the standalone
  // history-parsing segment follows it and the event-sourced
  // rebuild segment now closes the demo after that (their own
  // tests pin the closing position).
  const diagramAt = text.indexOf(
    "State diagram generation (stateDiagram from the transition table):",
  );
  assert.ok(
    diagramAt >
      text.indexOf(
        "Overdue judgement (isOverdue on a funded escrow at three fixed instants):",
      ),
    "state-diagram segment must follow the overdue-judgement segment",
  );
  for (const line of [
    "  stateDiagram(): 26 lines, 19 edges (generated from transitionTable() — the Mermaid block the README embeds verbatim)",
    "  first line: ```mermaid",
    "  second line: stateDiagram-v2",
    "  initial transition (line 3): [*] --> CREATED",
    "  first edge (line 4): CREATED --> FUNDED : FUND",
    "  last edge (line 22): DISPUTED --> RELEASED : ARBITRATE_SPLIT",
    "  terminal lines (lines 23-25): RELEASED --> [*], REFUNDED --> [*], EXPIRED --> [*]",
  ]) {
    assert.ok(text.includes(line), `missing diagram line: ${line}`);
  }
  assert.ok(text.includes("  last line: ```"));
  assert.ok(
    lines.indexOf(
      "Standalone history parsing (parseEscrowHistory on the main escrow history):",
    ) >
      lines.indexOf(
        "State diagram generation (stateDiagram from the transition table):",
      ),
    "standalone history-parsing segment must follow the state-diagram segment",
  );
});

test("demo state diagram generation segment is deterministic: two runs print byte-identical diagram lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "State diagram generation (stateDiagram from the transition table):",
      ),
      ls.indexOf(
        "README diagram sync check (readmeDiagramInSync on this repo's README):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + total / first / second / initial / first-edge /
  // last-edge / terminal / last lines; every value is derived
  // from the transition table alone, so no normalization is
  // needed.
  assert.equal(segA.length, 9);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.stateDiagramText, b.stateDiagramText);
  assert.equal(a.stateDiagramEdgeCount, b.stateDiagramEdgeCount);
});

test("demo shows README diagram sync check: readmeDiagramInSync reports true for this repo's README", async () => {
  const result = await runDemo();
  const text = result.lines.join("\n");

  // Hand-pinned expectation — written out here from the state
  // test/diagram.test.ts pins independently (the README embeds
  // the exact generated diagram; the CLI --check form of the
  // same function requires the in-sync outcome), never derived
  // by calling readmeDiagramInSync to produce it.
  assert.equal(result.readmeDiagramInSync, true);
  // Independent cross-check: calling the library function
  // directly reproduces the same verdict — the demo segment
  // is not self-certifying.
  assert.equal(readmeDiagramInSync(), true);
  // The segment follows the state-diagram segment and precedes
  // the standalone history-parsing segment; it prints its
  // lines verbatim, and its CLI-equivalent line is the
  // segment's last line.
  const syncAt = text.indexOf(
    "README diagram sync check (readmeDiagramInSync on this repo's README):",
  );
  assert.ok(
    syncAt >
      text.indexOf(
        "State diagram generation (stateDiagram from the transition table):",
      ),
    "README sync segment must follow the state-diagram segment",
  );
  assert.equal(
    result.lines.indexOf(
      "Standalone history parsing (parseEscrowHistory on the main escrow history):",
    ),
    result.lines.indexOf(
      "  CLI equivalent: node dist/src/diagram.js --check (exit 0 in sync, exit 1 on drift — the same check test/diagram.test.ts runs)",
    ) + 2,
  );
  for (const line of [
    "  readmeDiagramInSync(): true (README.md embeds the exact stateDiagram() block generated above — no diagram drift)",
    "  checked file: README.md (this repo only — the sole file read by the check; no network, no wall clock)",
    "  if drifted: run `npm run diagram`, paste the generated block into README.md, and re-run — the demo fails here until the README matches the code again",
    "  CLI equivalent: node dist/src/diagram.js --check (exit 0 in sync, exit 1 on drift — the same check test/diagram.test.ts runs)",
  ]) {
    assert.ok(text.includes(line), `missing README sync line: ${line}`);
  }
});

test("demo README diagram sync check segment is deterministic: two runs print byte-identical sync lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "README diagram sync check (readmeDiagramInSync on this repo's README):",
      ),
      ls.indexOf(
        "Standalone history parsing (parseEscrowHistory on the main escrow history):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + verdict / checked-file / if-drifted / CLI lines;
  // the verdict is read from this repo's committed README
  // alone, so no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.readmeDiagramInSync, b.readmeDiagramInSync);
});

test("demo shows standalone history parsing: serialized history parses back verbatim and a tampered middle entry is rejected", async () => {
  const { escrow, parsedHistoryEntries, parsedHistoryTamperError, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the main
  // escrow's fixed steps (4 dispatches: FUND / SUBMIT_MILESTONE /
  // VERIFY_PASS / RELEASE), never derived by calling
  // parseEscrowHistory to produce them. The same parser is
  // pinned independently by test/historyParserFuzz.test.ts.
  assert.equal(parsedHistoryEntries.length, 4);
  assert.deepEqual(
    parsedHistoryEntries.map((e) => e.seq),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    parsedHistoryEntries.map((e) => e.event),
    ["FUND", "SUBMIT_MILESTONE", "VERIFY_PASS", "RELEASE"],
  );
  assert.equal(parsedHistoryEntries.at(-1)?.to, "RELEASED");
  assert.deepEqual(parsedHistoryEntries, [...escrow.history]);
  // The tamper target is the middle entry, seq 2, and the error
  // is the parser's exact hash-chain-broken message.
  assert.equal(DEMO_PARSED_HISTORY_TAMPERED_SEQ, 2);
  assert.equal(parsedHistoryTamperError, DEMO_PARSED_HISTORY_TAMPER_ERROR);
  assert.equal(
    DEMO_PARSED_HISTORY_TAMPER_ERROR,
    "invalid snapshot: history[1]: history hash chain is broken (an entry was tampered with, deleted, or reordered) at entry seq 2",
  );
  // Independent cross-checks: a fresh standalone parse of the
  // serialized history reproduces the demo's entries, the same
  // tamper (rewritten note on seq 2) throws the same error, and
  // the escrow's own history keeps its original note.
  assert.deepEqual(
    parseEscrowHistory(JSON.parse(JSON.stringify(escrow.history))),
    parsedHistoryEntries,
  );
  const tampered = (
    JSON.parse(JSON.stringify(escrow.history)) as Array<
      Record<string, unknown>
    >
  ).map((entry) => ({ ...entry }));
  tampered[DEMO_PARSED_HISTORY_TAMPERED_SEQ - 1] = {
    ...tampered[DEMO_PARSED_HISTORY_TAMPERED_SEQ - 1],
    note: DEMO_PARSED_HISTORY_TAMPERED_NOTE,
  };
  assert.throws(() => parseEscrowHistory(tampered), {
    message: DEMO_PARSED_HISTORY_TAMPER_ERROR,
  });
  assert.notEqual(
    escrow.history[DEMO_PARSED_HISTORY_TAMPERED_SEQ - 1]!.note,
    DEMO_PARSED_HISTORY_TAMPERED_NOTE,
  );
  // The segment follows the state-diagram segment and prints
  // its lines verbatim; the event-sourced rebuild segment now
  // closes the demo after it (its own tests pin the closing
  // position).
  const parseAt = text.indexOf(
    "Standalone history parsing (parseEscrowHistory on the main escrow history):",
  );
  assert.ok(
    parseAt >
      text.indexOf(
        "State diagram generation (stateDiagram from the transition table):",
      ),
    "standalone history-parsing segment must follow the state-diagram segment",
  );
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID}: history serialized to JSON, parsed standalone (no Escrow instance) -> 4 entries, final entry lands in RELEASED (seq 4 RELEASE VERIFIED -> RELEASED)`,
    ),
  );
  assert.ok(
    text.includes(
      "  parsed entries match the original history verbatim: every entry identical (seq chain 1 -> 4 continuous, hash chain re-verified)",
    ),
  );
  assert.ok(
    text.includes(
      `  tampered copy: entry seq ${DEMO_PARSED_HISTORY_TAMPERED_SEQ} (SUBMIT_MILESTONE) note rewritten — parseEscrowHistory FAILED — ${DEMO_PARSED_HISTORY_TAMPER_ERROR}`,
    ),
  );
  assert.ok(
    text.includes(
      "  original history after the tamper check: parseEscrowHistory still returns 4 entries (detached copy — the escrow's own history is untouched)",
    ),
  );
  assert.ok(
    lines.indexOf(
      "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
    ) >
      lines.indexOf(
        "Standalone history parsing (parseEscrowHistory on the main escrow history):",
      ),
    "event-sourced rebuild segment must follow the standalone history-parsing segment",
  );
});

test("demo standalone history parsing segment is deterministic: two runs print byte-identical parsing lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Standalone history parsing (parseEscrowHistory on the main escrow history):",
      ),
      ls.indexOf(
        "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the parse line + the verbatim line + the tamper
  // line + the untouched line; every value is derived from the
  // fixed main history alone, so no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.parsedHistoryEntries, b.parsedHistoryEntries);
  assert.equal(a.parsedHistoryTamperError, b.parsedHistoryTamperError);
});

test("demo shows the event-sourced rebuild: Escrow.fromHistory rebuilds the main escrow from its history alone and the deadline is not restored", async () => {
  const { escrow, historyRebuiltEscrow, historyRebuiltDeadline, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the main
  // escrow's fixed steps (4 dispatches landing in RELEASED) and
  // the fromHistory doc comment in src/stateMachine.ts (a bare
  // history restores neither the advisory deadline nor the
  // consumed idempotency-key set), never derived by calling
  // Escrow.fromHistory to produce them. test/fromHistory.test.ts
  // pins the same semantics independently, including the
  // honest-limits deadline case.
  assert.equal(DEMO_REBUILT_DEADLINE, "2026-04-01T09:00:00.000Z");
  assert.equal(historyRebuiltEscrow.id, DEMO_ESCROW_ID);
  assert.equal(historyRebuiltEscrow.state, "RELEASED");
  assert.equal(historyRebuiltEscrow.state, escrow.state);
  assert.equal(historyRebuiltEscrow.history.length, 4);
  assert.deepEqual(historyRebuiltEscrow.history, [...escrow.history]);
  assert.deepEqual(
    historyRebuiltEscrow.history.map((e) => e.event),
    ["FUND", "SUBMIT_MILESTONE", "VERIFY_PASS", "RELEASE"],
  );
  // The trade-off: the main escrow carries the fixed deadline
  // at rebuild time, the rebuilt escrow has none.
  assert.equal(escrow.getDeadline(), DEMO_REBUILT_DEADLINE);
  assert.equal(historyRebuiltDeadline, undefined);
  assert.equal(historyRebuiltEscrow.getDeadline(), undefined);
  // Independent cross-check: a fresh fromHistory rebuild of the
  // same history reproduces the demo's rebuilt escrow, and the
  // original escrow is untouched by the rebuild.
  const fresh = Escrow.fromHistory(escrow.id, escrow.history);
  assert.equal(fresh.state, historyRebuiltEscrow.state);
  assert.deepEqual(fresh.history, historyRebuiltEscrow.history);
  assert.equal(fresh.getDeadline(), undefined);
  assert.equal(escrow.state, "RELEASED");
  assert.equal(escrow.history.length, 4);
  // The segment follows the standalone history-parsing
  // segment and prints its lines verbatim; the snapshot
  // round-trip segment now closes the demo after it (its
  // own tests pin the closing position).
  const rebuildAt = text.indexOf(
    "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
  );
  assert.ok(
    rebuildAt >
      text.indexOf(
        "Standalone history parsing (parseEscrowHistory on the main escrow history):",
      ),
    "event-sourced rebuild segment must follow the standalone history-parsing segment",
  );
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID}: Escrow.fromHistory(id, history) -> rebuilt escrow in state RELEASED with 4 history entries (history alone — no snapshot envelope)`,
    ),
  );
  assert.ok(
    text.includes(
      "  rebuilt history matches the original verbatim: every entry identical (seq chain 1 -> 4 continuous, hash chain re-verified on rebuild)",
    ),
  );
  assert.ok(
    text.includes(
      `  deadline NOT restored: main escrow deadline is ${DEMO_REBUILT_DEADLINE}, rebuilt escrow deadline is undefined — a bare history carries no deadline (nor the consumed idempotency keys); use fromJSON when those must survive`,
    ),
  );
  assert.ok(
    text.includes(
      `  original escrow after the rebuild: still RELEASED with its deadline ${DEMO_REBUILT_DEADLINE} intact (the rebuild reads the history and dispatches nothing)`,
    ),
  );
  assert.ok(
    lines.indexOf(
      "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
    ) >
      lines.indexOf(
        "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
      ),
    "snapshot round-trip segment must follow the event-sourced rebuild segment",
  );
});

test("demo event-sourced rebuild segment is deterministic: two runs print byte-identical rebuild lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
      ),
      ls.indexOf(
        "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the rebuild line + the verbatim line + the
  // deadline line + the original-escrow line; every value is
  // derived from the fixed main history and the fixed deadline
  // alone, so no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.historyRebuiltEscrow.history, b.historyRebuiltEscrow.history);
  assert.equal(a.historyRebuiltDeadline, b.historyRebuiltDeadline);
});

test("demo shows the snapshot round-trip: Escrow.toJSON/fromJSON restores state, history, and deadline verbatim", async () => {
  const {
    escrow,
    escrowSnapshot,
    snapshotJsonBytes,
    snapshotRestoredEscrow,
    snapshotRestoredDeadline,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the main
  // escrow's fixed steps (4 dispatches landing in RELEASED,
  // the fixed deadline attached by the rebuild segment) and
  // the toJSON/fromJSON doc comments in src/stateMachine.ts
  // (the envelope is v + id + state + history, plus deadline
  // when set; idempotency keys and the RBAC policy are
  // written only when non-empty), never derived by calling
  // Escrow.toJSON to produce them. test/serialization.test.ts
  // and test/deadline.test.ts pin the same round-trip
  // independently.
  assert.equal(DEMO_SNAPSHOT_SERIALIZED_BYTES, 1344);
  assert.equal(escrowSnapshot.v, 1);
  assert.equal(escrowSnapshot.id, DEMO_ESCROW_ID);
  assert.equal(escrowSnapshot.state, "RELEASED");
  assert.equal(escrowSnapshot.history.length, 4);
  assert.deepEqual(escrowSnapshot.history, [...escrow.history]);
  assert.equal(escrowSnapshot.deadline, DEMO_REBUILT_DEADLINE);
  assert.equal(escrowSnapshot.idempotencyKeys, undefined);
  assert.equal(escrowSnapshot.rolePolicy, undefined);
  assert.equal(snapshotJsonBytes, DEMO_SNAPSHOT_SERIALIZED_BYTES);
  assert.equal(
    snapshotJsonBytes,
    Buffer.byteLength(JSON.stringify(escrowSnapshot), "utf8"),
  );
  assert.equal(snapshotRestoredEscrow.id, DEMO_ESCROW_ID);
  assert.equal(snapshotRestoredEscrow.state, "RELEASED");
  assert.equal(snapshotRestoredEscrow.state, escrow.state);
  assert.equal(snapshotRestoredEscrow.history.length, 4);
  assert.deepEqual(snapshotRestoredEscrow.history, [...escrow.history]);
  assert.deepEqual(
    snapshotRestoredEscrow.history.map((e) => e.event),
    ["FUND", "SUBMIT_MILESTONE", "VERIFY_PASS", "RELEASE"],
  );
  // The contrast with the fromHistory rebuild: the snapshot
  // envelope DOES carry the deadline, so it is restored.
  assert.equal(escrow.getDeadline(), DEMO_REBUILT_DEADLINE);
  assert.equal(snapshotRestoredDeadline, DEMO_REBUILT_DEADLINE);
  assert.equal(snapshotRestoredEscrow.getDeadline(), DEMO_REBUILT_DEADLINE);
  // Independent cross-check: a fresh fromJSON restore of the
  // same serialized snapshot reproduces the demo's restored
  // escrow, and the original escrow is untouched.
  const fresh = Escrow.fromJSON(
    JSON.parse(JSON.stringify(escrowSnapshot)) as unknown,
  );
  assert.equal(fresh.state, snapshotRestoredEscrow.state);
  assert.deepEqual(fresh.history, snapshotRestoredEscrow.history);
  assert.equal(fresh.getDeadline(), DEMO_REBUILT_DEADLINE);
  assert.equal(escrow.state, "RELEASED");
  assert.equal(escrow.history.length, 4);
  // The segment follows the event-sourced rebuild segment and
  // prints its lines verbatim; the machine-readable
  // transition-table segment now closes the demo after it
  // (its own tests pin the closing position).
  const snapshotAt = text.indexOf(
    "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
  );
  assert.ok(
    snapshotAt >
      text.indexOf(
        "Event-sourced rebuild (Escrow.fromHistory on the main escrow history):",
      ),
    "snapshot round-trip segment must follow the event-sourced rebuild segment",
  );
  assert.ok(
    text.includes(
      `  main escrow ${DEMO_ESCROW_ID}: toJSON() -> snapshot v 1 (id + state + 4 history entries + deadline) serialized to ${DEMO_SNAPSHOT_SERIALIZED_BYTES} bytes — the persistence envelope a document store keeps`,
    ),
  );
  assert.ok(
    text.includes(
      "  Escrow.fromJSON(parsed snapshot) -> restored escrow in state RELEASED with 4 history entries — state and every entry identical to the original verbatim",
    ),
  );
  assert.ok(
    text.includes(
      `  deadline restored: main escrow deadline is ${DEMO_REBUILT_DEADLINE}, restored escrow deadline is ${DEMO_REBUILT_DEADLINE} — the envelope carries the deadline (and the consumed idempotency keys) that a bare history cannot`,
    ),
  );
  assert.ok(
    text.includes(
      `  original escrow after the round-trip: still RELEASED with its deadline ${DEMO_REBUILT_DEADLINE} intact (the round-trip reads the escrow and dispatches nothing)`,
    ),
  );
  assert.ok(
    lines.indexOf(
      "Machine-readable transition table (transitionTableJson from the transition table):",
    ) >
      lines.indexOf(
        "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
      ),
    "machine-readable transition-table segment must follow the snapshot round-trip segment",
  );
  assert.ok(
    lines.indexOf(
      "Money guard (assertNonNegativeMoney on the shared amount boundary):",
    ) >
      lines.indexOf(
        "Machine-readable transition table (transitionTableJson from the transition table):",
      ),
    "money-guard segment must follow the machine-readable transition-table segment",
  );
});

test("demo snapshot round-trip segment is deterministic: two runs print byte-identical snapshot lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
      ),
      ls.indexOf(
        "Machine-readable transition table (transitionTableJson from the transition table):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the snapshot line + the restored line + the
  // deadline line + the original-escrow line; every value is
  // derived from the fixed main history and the fixed deadline
  // alone, so no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.snapshotRestoredEscrow.history, b.snapshotRestoredEscrow.history);
  assert.equal(a.snapshotJsonBytes, b.snapshotJsonBytes);
  assert.equal(a.snapshotRestoredDeadline, b.snapshotRestoredDeadline);
});

test("demo shows the machine-readable transition table: transitionTableJson parses back to the transition table edge for edge", async () => {
  const {
    transitionTableJsonText,
    transitionTableJsonBytes,
    transitionTableEdges,
    transitionTableEdgeCount,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from
  // TRANSITIONS in src/stateMachine.ts and the committed
  // snapshot test/__snapshots__/transitionTable.snapshot.json,
  // never derived by calling transitionTableJson to produce
  // them. test/transitionSnapshot.test.ts and the diagram
  // tests pin the same table independently: 19 edges, the
  // first CREATED --FUND--> FUNDED, the last
  // DISPUTED --ARBITRATE_SPLIT--> RELEASED.
  assert.equal(DEMO_TRANSITION_TABLE_EDGE_COUNT, 19);
  assert.equal(DEMO_TRANSITION_TABLE_JSON_BYTES, 1580);
  assert.equal(transitionTableEdgeCount, DEMO_TRANSITION_TABLE_EDGE_COUNT);
  assert.equal(transitionTableJsonBytes, DEMO_TRANSITION_TABLE_JSON_BYTES);
  assert.equal(
    transitionTableJsonBytes,
    Buffer.byteLength(transitionTableJsonText, "utf8"),
  );
  assert.ok(transitionTableJsonText.endsWith("]\n"));
  assert.ok(!transitionTableJsonText.endsWith("]\n\n"));
  assert.deepEqual(transitionTableEdges[0], {
    from: "CREATED",
    event: "FUND",
    to: "FUNDED",
  });
  assert.deepEqual(transitionTableEdges.at(-1), {
    from: "DISPUTED",
    event: "ARBITRATE_SPLIT",
    to: "RELEASED",
  });
  for (const edge of transitionTableEdges) {
    assert.deepEqual(Object.keys(edge), ["from", "event", "to"]);
  }
  // The parsed-back edge set equals the transition table's
  // edge set triple for triple, and the full lists match
  // edge for edge in order.
  const triple = (e: { from: string; event: string; to: string }) =>
    `${e.from}:${e.event}:${e.to}`;
  assert.deepEqual(
    new Set(transitionTableEdges.map(triple)),
    new Set(transitionTable().map(triple)),
  );
  assert.deepEqual(transitionTableEdges, transitionTable());
  assert.equal(transitionTableEdgeCount, transitionTable().length);
  // Cross-check against the library export itself — the demo
  // segment is not self-certifying.
  assert.equal(transitionTableJsonText, transitionTableJson());
  // The segment follows the snapshot round-trip segment
  // and precedes the closing money-guard segment; it
  // prints its lines verbatim.
  const tableAt = text.indexOf(
    "Machine-readable transition table (transitionTableJson from the transition table):",
  );
  assert.ok(
    tableAt >
      text.indexOf(
        "Snapshot round-trip (Escrow.toJSON / Escrow.fromJSON on the main escrow):",
      ),
    "machine-readable transition-table segment must follow the snapshot round-trip segment",
  );
  assert.ok(
    text.indexOf(
      "Money guard (assertNonNegativeMoney on the shared amount boundary):",
    ) > tableAt,
    "money-guard segment must follow the machine-readable transition-table segment",
  );
  for (const line of [
    "  transitionTableJson(): 1580 bytes, 19 edges (canonical JSON — the machine-readable form of the same table stateDiagram() renders for humans, byte-identical to the committed transition-table snapshot)",
    "  parsed back: 19 edges, every (from, event, to) triple matches transitionTable() edge for edge",
    "  first edge: CREATED --FUND--> FUNDED",
    "  last edge: DISPUTED --ARBITRATE_SPLIT--> RELEASED",
  ]) {
    assert.ok(text.includes(line), `missing transition-table line: ${line}`);
  }
});

test("demo machine-readable transition table segment is deterministic: two runs print byte-identical table lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Machine-readable transition table (transitionTableJson from the transition table):",
      ),
      ls.indexOf(
        "Money guard (assertNonNegativeMoney on the shared amount boundary):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the byte/edge line + the parsed-back line + the
  // first-edge line + the last-edge line; every value is
  // derived from the transition table alone, so no
  // normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.transitionTableJsonText, b.transitionTableJsonText);
  assert.equal(a.transitionTableJsonBytes, b.transitionTableJsonBytes);
  assert.deepEqual(a.transitionTableEdges, b.transitionTableEdges);
  assert.equal(a.transitionTableEdgeCount, b.transitionTableEdgeCount);
});

test("demo shows the money guard: assertNonNegativeMoney accepts the legal corpus and rejects the illegal pair with the pinned error", async () => {
  const { moneyGuardLegalAmounts, moneyGuardRejections, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented semantics in src/stateMachine.ts, never
  // derived by calling the guard to produce them.
  // test/inputValidation.test.ts and the bench
  // assertNonNegativeMoney fixture pin the same corpora
  // and the same error message independently.
  assert.equal(
    DEMO_MONEY_GUARD_ERROR,
    "amount must be a finite non-negative number",
  );
  assert.deepEqual(DEMO_MONEY_GUARD_LEGAL_AMOUNTS, [0, 0.01, 10630, 1000000.25]);
  assert.deepEqual(moneyGuardLegalAmounts, [0, 0.01, 10630, 1000000.25]);
  assert.equal(DEMO_MONEY_GUARD_ILLEGAL_AMOUNTS.length, 2);
  assert.equal(DEMO_MONEY_GUARD_ILLEGAL_AMOUNTS[0], -1);
  assert.ok(Number.isNaN(DEMO_MONEY_GUARD_ILLEGAL_AMOUNTS[1]));
  assert.equal(moneyGuardRejections.length, 2);
  assert.equal(moneyGuardRejections[0]!.value, -1);
  assert.ok(Number.isNaN(moneyGuardRejections[1]!.value));
  for (const rejection of moneyGuardRejections) {
    assert.equal(
      rejection.message,
      "amount must be a finite non-negative number",
    );
  }
  // Cross-check against the library export itself — the
  // demo segment is not self-certifying: the legal corpus
  // passes the real guard and each illegal value throws
  // the exact pinned message from it.
  for (const value of moneyGuardLegalAmounts) {
    assertNonNegativeMoney("amount", value);
  }
  for (const rejection of moneyGuardRejections) {
    assert.throws(
      () => assertNonNegativeMoney("amount", rejection.value),
      (err: unknown) =>
        err instanceof Error &&
        err.message === "amount must be a finite non-negative number",
    );
  }
  // The segment follows the machine-readable
  // transition-table segment and precedes the closing
  // subscription segment; it prints its lines verbatim.
  const guardAt = text.indexOf(
    "Money guard (assertNonNegativeMoney on the shared amount boundary):",
  );
  assert.ok(
    guardAt >
      text.indexOf(
        "Machine-readable transition table (transitionTableJson from the transition table):",
      ),
    "money-guard segment must follow the machine-readable transition-table segment",
  );
  assert.ok(
    guardAt <
      text.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ),
    "money-guard segment must precede the subscription segment",
  );
  for (const line of [
    "  accepted: 0, 0.01, 10630, 1000000.25 — every legal amount passes without throwing (zero, a cent, the golden deposit, a large amount with cents)",
    '  rejected: -1 -> "amount must be a finite non-negative number"',
    '  rejected: NaN -> "amount must be a finite non-negative number"',
  ]) {
    assert.ok(text.includes(line), `missing money-guard line: ${line}`);
  }
});

test("demo money guard segment is deterministic: two runs print byte-identical guard lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Money guard (assertNonNegativeMoney on the shared amount boundary):",
      ),
      ls.indexOf("Deposit cap (maxDeposit risk control):") - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the accepted line + the two rejected lines;
  // every value is derived from the fixed corpora alone,
  // so no normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.moneyGuardLegalAmounts, b.moneyGuardLegalAmounts);
  assert.equal(a.moneyGuardRejections.length, b.moneyGuardRejections.length);
  for (let i = 0; i < a.moneyGuardRejections.length; i++) {
    assert.ok(
      Object.is(a.moneyGuardRejections[i]!.value, b.moneyGuardRejections[i]!.value),
    );
    assert.equal(
      a.moneyGuardRejections[i]!.message,
      b.moneyGuardRejections[i]!.message,
    );
  }
});

test("demo shows the deposit cap: an over-cap FUND is rejected with the pinned error and zero history residue, a boundary top-up lands exactly on the cap", async () => {
  const {
    depositCapEscrow,
    depositCapLockedTotal,
    depositCapOverfundError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented deposit-cap semantics in src/stateMachine.ts
  // (`round2(funded + amount) > round2(cap)` throws), never
  // derived by constructing the capped escrow to produce them.
  // test/maxDeposit.test.ts pins the same semantics independently
  // (cent-precision, zero residue, boundary allowed).
  assert.equal(DEMO_DEPOSIT_CAP_ESCROW_ID, "demo-cap");
  assert.equal(DEMO_DEPOSIT_CAP_MAX, 10000);
  assert.equal(DEMO_DEPOSIT_CAP_FIRST_FUND_AMOUNT, 9000);
  assert.equal(DEMO_DEPOSIT_CAP_OVERFUND_AMOUNT, 2000);
  assert.equal(DEMO_DEPOSIT_CAP_TOPUP_AMOUNT, 1000);
  assert.equal(DEMO_DEPOSIT_CAP_LOCKED_TOTAL, 10000);
  assert.equal(
    DEMO_DEPOSIT_CAP_OVERFUND_ERROR,
    "deposit cap exceeded: locked 9000 + new funding 2000 would exceed maxDeposit 10000",
  );

  // The demo asserts the same things internally (a guard that
  // silently passed an over-cap FUND would fail the demo itself);
  // the DemoResult fields echo the segment's outcome.
  assert.equal(depositCapEscrow.id, DEMO_DEPOSIT_CAP_ESCROW_ID);
  assert.equal(depositCapEscrow.state, "FUNDED");
  assert.equal(depositCapEscrow.history.length, 2);
  assert.equal(depositCapLockedTotal, DEMO_DEPOSIT_CAP_LOCKED_TOTAL);
  assert.equal(depositCapOverfundError, DEMO_DEPOSIT_CAP_OVERFUND_ERROR);
  // Zero residue: the rejected over-cap attempt is the second FUND
  // in the segment, but history holds only the two accepted ones —
  // a FUND whose amount carries no money beyond the cap leaves no
  // audit entry.
  const fundEntries = depositCapEscrow.history.filter(
    (entry) => entry.event === "FUND",
  );
  assert.equal(fundEntries.length, 2);
  assert.equal(fundEntries[0]!.amount, 9000);
  assert.equal(fundEntries[1]!.amount, 1000);

  // The segment follows the money-guard segment (a different risk
  // control: boundary shape check vs per-instance cap) and precedes
  // the subscription segment; it prints its lines verbatim.
  const capAt = text.indexOf("Deposit cap (maxDeposit risk control):");
  assert.ok(
    capAt >
      text.indexOf(
        "Money guard (assertNonNegativeMoney on the shared amount boundary):",
      ),
    "deposit-cap segment must follow the money-guard segment",
  );
  assert.ok(
    capAt <
      text.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ),
    "deposit-cap segment must precede the subscription segment",
  );
  for (const line of [
    "  cap: 10000 — FUND 9000 accepted (locked 9000)",
    '  rejected: FUND 2000 -> "deposit cap exceeded: locked 9000 + new funding 2000 would exceed maxDeposit 10000" — history unchanged, locked still 9000',
    "  accepted: FUND 1000 -> locked 10000 (exactly on cap passes, cent-precision comparison)",
  ]) {
    assert.ok(text.includes(line), `missing deposit-cap line: ${line}`);
  }
});

test("demo deposit cap segment is deterministic: two runs print byte-identical cap lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf("Deposit cap (maxDeposit risk control):"),
      ls.indexOf(
        "State visit budget (maxVisitsByState caps re-entries into a state — the budget counts total visits, not re-entries):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + accepted line + rejected line + boundary line; every
  // value is derived from the fixed fixtures alone (timestamps
  // injected), so no normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.depositCapLockedTotal, b.depositCapLockedTotal);
  assert.equal(a.depositCapOverfundError, b.depositCapOverfundError);
  assert.equal(a.depositCapEscrow.state, b.depositCapEscrow.state);
  assert.equal(
    a.depositCapEscrow.history.length,
    b.depositCapEscrow.history.length,
  );
});

test("demo shows the state visit budget: a FUNDED budget of 2 spends one visit on FUND and one on the first milestone round, the second round's PARTIAL_RELEASE is rejected with the pinned error and zero residue, and an unbudgeted control passes all three rounds", async () => {
  const a = await runDemo();
  const b = await runDemo();
  const {
    visitBudgetEscrow,
    visitBudgetCap,
    visitBudgetVisits,
    visitBudgetLockedAfterReject,
    visitBudgetError,
    visitBudgetStateAfterReject,
    visitBudgetHistoryLengthAfterReject,
    visitBudgetDefaultEscrow,
    visitBudgetDefaultVisits,
    visitBudgetDefaultLockedTotal,
    visitBudgetDefaultHistoryLength,
    lines,
  } = a;
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the documented
  // visit-budget semantics in src/stateMachine.ts (the budget counts
  // total visits: the initial state's visit plus one per history
  // entry landing there), never derived by constructing the budgeted
  // escrow to produce them. test/stateVisitBudget.test.ts pins the
  // same semantics independently (initial visit counts, second
  // re-entry blocked, zero residue).
  assert.equal(DEMO_VISIT_BUDGET_ESCROW_ID, "demo-visit-budget");
  assert.equal(DEMO_VISIT_BUDGET_CAP, 2);
  assert.equal(DEMO_VISIT_BUDGET_FUND_AMOUNT, 10000);
  assert.equal(DEMO_VISIT_BUDGET_TRANCHE, 100);
  assert.equal(
    DEMO_VISIT_BUDGET_ERROR,
    "state visit budget exhausted: FUNDED already visited 2 of 2 times",
  );
  assert.equal(DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS, 9900);
  assert.equal(
    DEMO_VISIT_BUDGET_DEFAULT_ESCROW_ID,
    "demo-visit-budget-default",
  );
  assert.equal(DEMO_VISIT_BUDGET_DEFAULT_VISITS, 4);
  assert.equal(DEMO_VISIT_BUDGET_DEFAULT_LOCKED_TOTAL, 9700);
  assert.equal(DEMO_VISIT_BUDGET_DEFAULT_HISTORY_LENGTH, 7);

  // The demo asserts the same things internally (a guard that
  // silently passed a third FUNDED entry would fail the demo
  // itself); the DemoResult fields echo the segment's outcome.
  assert.equal(visitBudgetEscrow.id, DEMO_VISIT_BUDGET_ESCROW_ID);
  assert.equal(visitBudgetCap, DEMO_VISIT_BUDGET_CAP);
  assert.equal(visitBudgetVisits, 2);
  assert.equal(
    visitBudgetLockedAfterReject,
    DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS,
  );
  assert.equal(visitBudgetError, DEMO_VISIT_BUDGET_ERROR);
  assert.equal(visitBudgetStateAfterReject, "MILESTONE_SUBMITTED");
  assert.equal(visitBudgetHistoryLengthAfterReject, 4);
  // Zero residue: the refused PARTIAL_RELEASE is the fifth dispatch
  // in the segment, but history holds only the four accepted ones.
  const releaseEntries = visitBudgetEscrow.history.filter(
    (entry) => entry.event === "PARTIAL_RELEASE",
  );
  assert.equal(releaseEntries.length, 1);
  assert.equal(releaseEntries[0]!.amount, 100);
  assert.equal(
    visitBudgetDefaultEscrow.id,
    DEMO_VISIT_BUDGET_DEFAULT_ESCROW_ID,
  );
  assert.equal(visitBudgetDefaultEscrow.state, "FUNDED");
  assert.equal(visitBudgetDefaultVisits, DEMO_VISIT_BUDGET_DEFAULT_VISITS);
  assert.equal(
    visitBudgetDefaultLockedTotal,
    DEMO_VISIT_BUDGET_DEFAULT_LOCKED_TOTAL,
  );
  assert.equal(
    visitBudgetDefaultHistoryLength,
    DEMO_VISIT_BUDGET_DEFAULT_HISTORY_LENGTH,
  );

  // The segment follows the deposit-cap segment (the sister risk
  // control: locked-total cap vs per-state visit cap) and precedes
  // the subscription segment; it prints its lines verbatim.
  const budgetAt = text.indexOf(
    "State visit budget (maxVisitsByState caps re-entries into a state — the budget counts total visits, not re-entries):",
  );
  assert.ok(
    budgetAt > text.indexOf("Deposit cap (maxDeposit risk control):"),
    "visit-budget segment must follow the deposit-cap segment",
  );
  assert.ok(
    budgetAt <
      text.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ),
    "visit-budget segment must precede the subscription segment",
  );
  for (const line of [
    "Escrow demo-visit-budget: CREATED",
    "  FUND               CREATED             -> FUNDED  (sponsor)",
    "  SUBMIT_MILESTONE   FUNDED              -> MILESTONE_SUBMITTED  (creator)",
    "  PARTIAL_RELEASE    MILESTONE_SUBMITTED -> FUNDED  (sponsor)",
    "  FUNDED visits: 2 of 2 used (demo sets maxVisitsByState: { FUNDED: 2 }; the first FUND spent 1, this milestone round spent the second)",
    "  SUBMIT_MILESTONE   FUNDED              -> MILESTONE_SUBMITTED  (creator)",
    '  second round PARTIAL_RELEASE -> rejected: "state visit budget exhausted: FUNDED already visited 2 of 2 times"; state after rejection: MILESTONE_SUBMITTED, history entries: 4, locked: 9900 (nothing was appended — the gate is fail-fast, checked before the audit entry is written)',
    "Escrow demo-visit-budget-default: CREATED",
    "  default escrow demo-visit-budget-default (no maxVisitsByState — the library default is unlimited): 3 milestone rounds all pass, state FUNDED, FUNDED visits: 4, history entries: 7, locked: 9700",
  ]) {
    assert.ok(text.includes(line), `missing visit-budget line: ${line}`);
  }

  // Determinism: two runs print byte-identical visit-budget lines
  // and report identical DemoResult fields — every value is derived
  // from the fixed fixtures alone (timestamps injected), so no
  // normalization is needed.
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "State visit budget (maxVisitsByState caps re-entries into a state — the budget counts total visits, not re-entries):",
      ),
      ls.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ) - 1,
    );
  assert.deepEqual(segment(a.lines), segment(b.lines));
  assert.equal(b.visitBudgetCap, a.visitBudgetCap);
  assert.equal(b.visitBudgetVisits, a.visitBudgetVisits);
  assert.equal(
    b.visitBudgetLockedAfterReject,
    a.visitBudgetLockedAfterReject,
  );
  assert.equal(b.visitBudgetError, a.visitBudgetError);
  assert.equal(
    b.visitBudgetStateAfterReject,
    a.visitBudgetStateAfterReject,
  );
  assert.equal(
    b.visitBudgetHistoryLengthAfterReject,
    a.visitBudgetHistoryLengthAfterReject,
  );
  assert.equal(b.visitBudgetDefaultVisits, a.visitBudgetDefaultVisits);
  assert.equal(
    b.visitBudgetDefaultLockedTotal,
    a.visitBudgetDefaultLockedTotal,
  );
  assert.equal(
    b.visitBudgetDefaultHistoryLength,
    a.visitBudgetDefaultHistoryLength,
  );
});

test("demo shows the remaining visit budget: remainingVisits(state) reads 2 -> 1 -> 0 across the first FUND and first milestone round with used + remaining = budget at each step, unbudgeted states read Infinity, and the second round's PARTIAL_RELEASE is refused at exactly 0", async () => {
  const a = await runDemo();
  const b = await runDemo();
  const {
    remainingVisitsEscrow,
    remainingVisitsInitialFunded,
    remainingVisitsAfterFund,
    remainingVisitsAfterFirstRound,
    remainingVisitsAfterReject,
    remainingVisitsUnbudgetedCreated,
    remainingVisitsUnbudgetedMilestoneSubmitted,
    remainingVisitsDefaultFunded,
    remainingVisitsError,
    remainingVisitsStateAfterReject,
    remainingVisitsHistoryLengthAfterReject,
    remainingVisitsLockedAfterReject,
    lines,
  } = a;
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the documented
  // remainingVisits(state) semantics in src/stateMachine.ts
  // (remaining = budget - visits, floored at 0; unbudgeted states
  // read Infinity), never derived by calling remainingVisits to
  // produce them. test/remainingVisits.test.ts pins the same
  // semantics independently.
  assert.equal(DEMO_REMAINING_VISITS_ESCROW_ID, "demo-remaining-visits");
  assert.equal(DEMO_VISIT_BUDGET_CAP, 2);
  assert.equal(DEMO_VISIT_BUDGET_FUND_AMOUNT, 10000);
  assert.equal(DEMO_VISIT_BUDGET_TRANCHE, 100);
  assert.equal(
    DEMO_VISIT_BUDGET_ERROR,
    "state visit budget exhausted: FUNDED already visited 2 of 2 times",
  );
  assert.equal(DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS, 9900);

  // The demo asserts the same things internally (a remaining value
  // that drifted from its visit count would fail the demo itself);
  // the DemoResult fields echo the section's outcome.
  assert.equal(remainingVisitsEscrow.id, DEMO_REMAINING_VISITS_ESCROW_ID);
  assert.equal(remainingVisitsInitialFunded, 2);
  assert.equal(remainingVisitsAfterFund, 1);
  assert.equal(remainingVisitsAfterFirstRound, 0);
  assert.equal(remainingVisitsAfterReject, 0);
  assert.equal(remainingVisitsUnbudgetedCreated, Infinity);
  assert.equal(remainingVisitsUnbudgetedMilestoneSubmitted, Infinity);
  assert.equal(remainingVisitsDefaultFunded, Infinity);
  assert.equal(remainingVisitsError, DEMO_VISIT_BUDGET_ERROR);
  assert.equal(remainingVisitsStateAfterReject, "MILESTONE_SUBMITTED");
  assert.equal(remainingVisitsHistoryLengthAfterReject, 4);
  assert.equal(
    remainingVisitsLockedAfterReject,
    DEMO_VISIT_BUDGET_LOCKED_AFTER_ROUNDS,
  );
  // Used + remaining = budget at the final checkpoint: the readings
  // can never drift from the budget-exhausted error.
  assert.equal(
    remainingVisitsEscrow.visitCount("FUNDED") + remainingVisitsAfterReject,
    DEMO_VISIT_BUDGET_CAP,
  );

  // The section follows the visit-budget segment (the read side of
  // the budget it just spent) and precedes the subscription
  // segment; it prints its lines verbatim.
  const remainingAt = text.indexOf(
    "Remaining visit budget (remainingVisits(state) — the read side of the visit budget, before dispatching instead of after the refusal):",
  );
  assert.ok(
    remainingAt >
      text.indexOf(
        "State visit budget (maxVisitsByState caps re-entries into a state — the budget counts total visits, not re-entries):",
      ),
    "remaining-visits segment must follow the visit-budget segment",
  );
  assert.ok(
    remainingAt <
      text.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ),
    "remaining-visits segment must precede the subscription segment",
  );
  for (const line of [
    "Escrow demo-remaining-visits: CREATED",
    "  remaining at construction: FUNDED 2 (used 0 + remaining 2 = budget 2), CREATED Infinity, MILESTONE_SUBMITTED Infinity (no budget configured — unlimited is not uncounted)",
    "  FUND               CREATED             -> FUNDED  (sponsor)",
    "  remaining after FUND: FUNDED 1 (used 1 + remaining 1 = budget 2)",
    "  SUBMIT_MILESTONE   FUNDED              -> MILESTONE_SUBMITTED  (creator)",
    "  PARTIAL_RELEASE    MILESTONE_SUBMITTED -> FUNDED  (sponsor)",
    "  remaining after first milestone round: FUNDED 0 (used 2 + remaining 0 = budget 2 — the budget is spent)",
    "  SUBMIT_MILESTONE   FUNDED              -> MILESTONE_SUBMITTED  (creator)",
    '  second round PARTIAL_RELEASE -> rejected: "state visit budget exhausted: FUNDED already visited 2 of 2 times"; remaining FUNDED after rejection: 0 (state MILESTONE_SUBMITTED, history entries: 4, locked: 9900 — the refusal appends nothing, so the reading is unchanged)',
    "  default escrow demo-visit-budget-default (no maxVisitsByState): FUNDED remaining Infinity after 4 visits — unlimited is not uncounted",
  ]) {
    assert.ok(text.includes(line), `missing remaining-visits line: ${line}`);
  }

  // Determinism: two runs print byte-identical remaining-visits
  // lines and report identical DemoResult fields — every value is
  // derived from the fixed fixtures alone (timestamps injected),
  // so no normalization is needed.
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Remaining visit budget (remainingVisits(state) — the read side of the visit budget, before dispatching instead of after the refusal):",
      ),
      ls.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ) - 1,
    );
  assert.deepEqual(segment(a.lines), segment(b.lines));
  assert.equal(b.remainingVisitsInitialFunded, a.remainingVisitsInitialFunded);
  assert.equal(b.remainingVisitsAfterFund, a.remainingVisitsAfterFund);
  assert.equal(
    b.remainingVisitsAfterFirstRound,
    a.remainingVisitsAfterFirstRound,
  );
  assert.equal(b.remainingVisitsAfterReject, a.remainingVisitsAfterReject);
  assert.equal(
    b.remainingVisitsUnbudgetedCreated,
    a.remainingVisitsUnbudgetedCreated,
  );
  assert.equal(
    b.remainingVisitsUnbudgetedMilestoneSubmitted,
    a.remainingVisitsUnbudgetedMilestoneSubmitted,
  );
  assert.equal(b.remainingVisitsDefaultFunded, a.remainingVisitsDefaultFunded);
  assert.equal(b.remainingVisitsError, a.remainingVisitsError);
  assert.equal(
    b.remainingVisitsStateAfterReject,
    a.remainingVisitsStateAfterReject,
  );
  assert.equal(
    b.remainingVisitsHistoryLengthAfterReject,
    a.remainingVisitsHistoryLengthAfterReject,
  );
  assert.equal(
    b.remainingVisitsLockedAfterReject,
    a.remainingVisitsLockedAfterReject,
  );
});

test("demo shows subscription notifications: listener receives the first two dispatches matching history, then nothing after idempotent unsubscribe", async () => {
  const {
    subscribeEscrow,
    subscribeNotifications,
    subscribeMatchesHistory,
    subscribeCountAfterUnsubscribe,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented subscribe() semantics in src/stateMachine.ts,
  // never derived by calling subscribe() to produce them.
  // test/subscribe.test.ts pins the same semantics
  // independently (order, entry identity, idempotent
  // unsubscribe).
  assert.equal(subscribeEscrow.id, DEMO_SUBSCRIBE_ESCROW_ID);
  assert.deepEqual(subscribeNotifications, [
    { event: "FUND", from: "CREATED", to: "FUNDED", seq: 1 },
    {
      event: "SUBMIT_MILESTONE",
      from: "FUNDED",
      to: "MILESTONE_SUBMITTED",
      seq: 2,
    },
  ]);
  assert.equal(subscribeMatchesHistory, true);
  // Each notification equals the audit entry with the same seq.
  for (const n of subscribeNotifications) {
    const entry = subscribeEscrow.history[n.seq - 1];
    assert.equal(entry!.event, n.event);
    assert.equal(entry!.from, n.from);
    assert.equal(entry!.to, n.to);
  }
  // The post-unsubscribe dispatch landed (VERIFIED, 3 entries,
  // fixed timestamps + evidence) but produced no notification.
  assert.equal(subscribeCountAfterUnsubscribe, 2);
  assert.equal(subscribeEscrow.listenerCount, 0);
  assert.equal(subscribeEscrow.state, "VERIFIED");
  assert.equal(subscribeEscrow.history.length, 3);
  assert.deepEqual(
    subscribeEscrow.history.map((h) => h.at),
    [
      DEMO_SUBSCRIBE_FUND_AT,
      DEMO_SUBSCRIBE_SUBMIT_AT,
      DEMO_SUBSCRIBE_VERIFY_AT,
    ],
  );
  assert.equal(
    subscribeEscrow.history[2]!.evidence,
    DEMO_SUBSCRIBE_VERIFY_EVIDENCE,
  );
  // Independent cross-check: a fresh escrow with a fresh
  // listener reproduces the same fan-out shape — the demo
  // segment is not self-certifying.
  const probe = new Escrow("sub-demo-probe");
  const probeSeen: string[] = [];
  const probeUnsub = probe.subscribe((event, from, to, entry) => {
    probeSeen.push(`${event}:${from}->${to}:${entry.seq}`);
  });
  probe.dispatch("FUND", undefined, 100, { at: DEMO_SUBSCRIBE_FUND_AT });
  probeUnsub();
  probeUnsub();
  probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, {
    at: DEMO_SUBSCRIBE_SUBMIT_AT,
  });
  assert.deepEqual(probeSeen, ["FUND:CREATED->FUNDED:1"]);
  assert.equal(probe.listenerCount, 0);
  // The segment follows the money-guard segment and
  // precedes the closing deadline-clearing segment; it
  // prints its lines verbatim.
  const subscribeAt = text.indexOf(
    "Subscription notifications (Escrow.subscribe on a branch escrow):",
  );
  assert.ok(
    subscribeAt >
      text.indexOf(
        "Money guard (assertNonNegativeMoney on the shared amount boundary):",
      ),
    "subscription segment must follow the money-guard segment",
  );
  assert.ok(
    subscribeAt <
      text.indexOf("Deadline clearing (clearDeadline on funded escrows):"),
    "subscription segment must precede the deadline-clearing segment",
  );
  for (const line of [
    `  escrow ${DEMO_SUBSCRIBE_ESCROW_ID}: subscribed 1 collecting listener (notified after each audit append, in subscription order)`,
    "  notification 1: FUND CREATED -> FUNDED (entry seq 1)",
    "  notification 2: SUBMIT_MILESTONE FUNDED -> MILESTONE_SUBMITTED (entry seq 2)",
    "  notifications match history: true (each (event, from, to) equals the history entry with the same seq)",
    "  unsubscribed: listenerCount 0 (second unsubscribe call is a no-op — idempotent)",
    "  listener received after unsubscribe: 2 notification(s) (unchanged — VERIFY_PASS produced no new notification)",
  ]) {
    assert.ok(text.includes(line), `missing subscription line: ${line}`);
  }
  assert.match(
    text,
    / {2}VERIFY_PASS +MILESTONE_SUBMITTED +-> VERIFIED +\(oracle\)/,
  );
});

test("demo subscription segment is deterministic: two runs print byte-identical notification lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ),
      ls.indexOf("Deadline clearing (clearDeadline on funded escrows):") - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + escrow line + 2 notification lines + match line +
  // unsubscribed line + VERIFY_PASS line + after-unsubscribe
  // line; every value is derived from the fixed fixtures
  // alone, so no normalization is needed.
  assert.equal(segA.length, 8);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.subscribeNotifications, b.subscribeNotifications);
  assert.equal(a.subscribeMatchesHistory, b.subscribeMatchesHistory);
  assert.equal(
    a.subscribeCountAfterUnsubscribe,
    b.subscribeCountAfterUnsubscribe,
  );
});

test("demo shows deadline clearing: clearDeadline removes the deadline and turns the overdue judgement false, and is a no-op without one", async () => {
  const {
    deadlineClearEscrow,
    deadlineClearDeadlineBefore,
    deadlineClearOverdueBefore,
    deadlineClearDeadlineAfter,
    deadlineClearOverdueAfter,
    deadlineClearNoDeadlineEscrow,
    deadlineClearNoDeadlineOverdue,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented deadline semantics in src/stateMachine.ts,
  // never derived by calling clearDeadline() to produce
  // them. test/deadline.test.ts pins the same semantics
  // independently (clear removes, no-op when none, and
  // isOverdue false with no deadline).
  assert.equal(deadlineClearEscrow.id, DEMO_CLEAR_DEADLINE_ESCROW_ID);
  assert.equal(deadlineClearDeadlineBefore, DEMO_CLEAR_DEADLINE_DEADLINE);
  assert.equal(deadlineClearOverdueBefore, true);
  assert.equal(deadlineClearDeadlineAfter, undefined);
  assert.equal(deadlineClearOverdueAfter, false);
  assert.equal(deadlineClearEscrow.getDeadline(), undefined);
  assert.equal(deadlineClearEscrow.state, "FUNDED");
  assert.equal(deadlineClearEscrow.history.length, 1);
  assert.equal(
    deadlineClearEscrow.history[0]!.at,
    DEMO_CLEAR_DEADLINE_FUND_AT,
  );
  assert.equal(
    deadlineClearNoDeadlineEscrow.id,
    DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID,
  );
  assert.equal(deadlineClearNoDeadlineEscrow.getDeadline(), undefined);
  assert.equal(deadlineClearNoDeadlineOverdue, false);
  assert.equal(deadlineClearNoDeadlineEscrow.state, "FUNDED");
  assert.equal(deadlineClearNoDeadlineEscrow.history.length, 1);
  assert.equal(
    deadlineClearNoDeadlineEscrow.history[0]!.at,
    DEMO_CLEAR_DEADLINE_NO_DEADLINE_FUND_AT,
  );
  // Independent cross-checks: fresh escrows reproduce the
  // same clear shape — the demo segment is not
  // self-certifying.
  const probe = new Escrow("clear-demo-probe");
  probe.dispatch("FUND", undefined, 100, {
    at: DEMO_CLEAR_DEADLINE_FUND_AT,
  });
  probe.setDeadline(DEMO_CLEAR_DEADLINE_DEADLINE);
  assert.equal(
    isOverdue(probe, new Date(DEMO_CLEAR_DEADLINE_CHECK_AT)),
    true,
  );
  probe.clearDeadline();
  assert.equal(probe.getDeadline(), undefined);
  assert.equal(
    isOverdue(probe, new Date(DEMO_CLEAR_DEADLINE_CHECK_AT)),
    false,
  );
  const probeNoDeadline = new Escrow("clear-demo-probe-none");
  probeNoDeadline.dispatch("FUND", undefined, 100, {
    at: DEMO_CLEAR_DEADLINE_NO_DEADLINE_FUND_AT,
  });
  probeNoDeadline.clearDeadline();
  assert.equal(probeNoDeadline.getDeadline(), undefined);
  assert.equal(probeNoDeadline.state, "FUNDED");
  // The segment follows the subscription segment and
  // precedes the closing approval-log segment; it prints
  // its lines verbatim.
  const clearAt = text.indexOf(
    "Deadline clearing (clearDeadline on funded escrows):",
  );
  assert.ok(
    clearAt >
      text.indexOf(
        "Subscription notifications (Escrow.subscribe on a branch escrow):",
      ),
    "deadline-clearing segment must follow the subscription segment",
  );
  assert.ok(
    clearAt < text.indexOf("Quorum approval log (approvalLog audit trail):"),
    "deadline-clearing segment must precede the approval-log segment",
  );
  for (const line of [
    `  escrow ${DEMO_CLEAR_DEADLINE_ESCROW_ID}: state FUNDED, deadline ${DEMO_CLEAR_DEADLINE_DEADLINE} — at ${DEMO_CLEAR_DEADLINE_CHECK_AT} isOverdue -> true (past the deadline, non-terminal)`,
    `  after clearDeadline(): getDeadline() -> undefined, isOverdue at ${DEMO_CLEAR_DEADLINE_CHECK_AT} -> false (deadline removed — clearing dispatches nothing, escrow still FUNDED)`,
    `  escrow ${DEMO_CLEAR_DEADLINE_NO_DEADLINE_ESCROW_ID} (no deadline set): clearDeadline() is a no-op — getDeadline() -> undefined, isOverdue at ${DEMO_CLEAR_DEADLINE_CHECK_AT} -> false, state still FUNDED (1 history entry)`,
  ]) {
    assert.ok(text.includes(line), `missing deadline-clearing line: ${line}`);
  }
});

test("demo deadline-clearing segment is deterministic: two runs print byte-identical clearing lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf("Deadline clearing (clearDeadline on funded escrows):"),
      ls.indexOf("Quorum approval log (approvalLog audit trail):") - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the escrow line + the after-clear line + the
  // no-op line; every value is derived from the fixed
  // fixtures alone, so no normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.deadlineClearDeadlineBefore, b.deadlineClearDeadlineBefore);
  assert.equal(a.deadlineClearOverdueBefore, b.deadlineClearOverdueBefore);
  assert.equal(a.deadlineClearDeadlineAfter, b.deadlineClearDeadlineAfter);
  assert.equal(a.deadlineClearOverdueAfter, b.deadlineClearOverdueAfter);
  assert.equal(
    a.deadlineClearNoDeadlineOverdue,
    b.deadlineClearNoDeadlineOverdue,
  );
});

test("demo shows the quorum approval log: full trail in record order, and expired entries retained after the count drops", async () => {
  const {
    disputeQuorum,
    approvalLogEntries,
    approvalLogExpiryQuorum,
    approvalLogExpiryCountBefore,
    approvalLogExpiryHasQuorumBefore,
    approvalLogExpiryCountAfter,
    approvalLogExpiryHasQuorumAfter,
    approvalLogExpiryLogAfter,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented approvalLog() semantics in src/quorum.ts,
  // never derived by calling approvalLog() to produce
  // them. test/approvalLog.test.ts and
  // test/quorumExpiry.test.ts pin the same semantics
  // independently (record order with canonical ISO
  // timestamps, expiry counts out but never deletes,
  // only revoke removes entries). The dispute trail's
  // timestamps are the demo's fixed approval sequence:
  // arb-1 before the restart, arb-2 on the restored
  // quorum, neither re-stamped.
  assert.deepEqual(approvalLogEntries, DEMO_DISPUTE_APPROVAL_LOG_ENTRIES);
  assert.deepEqual(
    approvalLogEntries.map((e) => e.at),
    [...DEMO_QUORUM_APPROVAL_ATS],
  );
  assert.deepEqual(disputeQuorum.approvalLog(), approvalLogEntries);
  assert.equal(approvalLogExpiryCountBefore, 2);
  assert.equal(approvalLogExpiryHasQuorumBefore, true);
  assert.equal(approvalLogExpiryCountAfter, 1);
  assert.equal(approvalLogExpiryHasQuorumAfter, false);
  assert.deepEqual(approvalLogExpiryQuorum.approvals(), [
    DEMO_QUORUM_SIGNERS[1],
  ]);
  assert.deepEqual(approvalLogExpiryLogAfter, DEMO_APPROVAL_LOG_ENTRIES);
  assert.equal(approvalLogExpiryQuorum.threshold, DEMO_QUORUM_THRESHOLD);
  // Independent cross-checks: fresh quorums reproduce
  // both shapes — the demo segment is not
  // self-certifying.
  let probeTick = 0;
  const probeDispute = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () =>
      Date.parse(
        DEMO_QUORUM_APPROVAL_ATS[
          Math.min(probeTick++, DEMO_QUORUM_APPROVAL_ATS.length - 1)
        ]!,
      ),
  });
  probeDispute.approve(DEMO_QUORUM_SIGNERS[0]);
  probeDispute.approve(DEMO_QUORUM_SIGNERS[1]);
  assert.deepEqual(
    probeDispute.approvalLog(),
    DEMO_DISPUTE_APPROVAL_LOG_ENTRIES,
  );
  let probeNow = Date.parse(DEMO_APPROVAL_LOG_FIRST_AT);
  const probeExpiry = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => probeNow,
    maxApprovalAgeMs: DEMO_APPROVAL_LOG_WINDOW_MS,
  });
  probeExpiry.approve(DEMO_QUORUM_SIGNERS[0]);
  probeNow = Date.parse(DEMO_APPROVAL_LOG_SECOND_AT);
  probeExpiry.approve(DEMO_QUORUM_SIGNERS[1]);
  assert.equal(probeExpiry.approvalCount(), 2);
  assert.equal(probeExpiry.hasQuorum(), true);
  probeNow = Date.parse(DEMO_APPROVAL_LOG_CHECK_AT);
  assert.equal(probeExpiry.approvalCount(), 1);
  assert.equal(probeExpiry.hasQuorum(), false);
  assert.deepEqual(probeExpiry.approvalLog(), DEMO_APPROVAL_LOG_ENTRIES);
  // The segment follows the deadline-clearing segment and
  // precedes the quorum approval-evidence segment;
  // it prints its lines verbatim, and its retained-entries
  // line is the segment's last line.
  const logAt = text.indexOf("Quorum approval log (approvalLog audit trail):");
  assert.ok(
    logAt >
      text.indexOf("Deadline clearing (clearDeadline on funded escrows):"),
    "approval-log segment must follow the deadline-clearing segment",
  );
  for (const line of [
    `  dispute quorum (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}): approvalLog() — the full audit trail in record order, one line per vote`,
    `  approval 1: ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[0]!.signerId} at ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[0]!.at}`,
    `  approval 2: ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[1]!.signerId} at ${DEMO_DISPUTE_APPROVAL_LOG_ENTRIES[1]!.at}`,
    `  trail survives the restart: the pre-restart vote (${DEMO_QUORUM_SIGNERS[0]}) kept its original timestamp ${DEMO_QUORUM_APPROVAL_ATS[0]} through the snapshot round-trip`,
    `  expiring quorum (maxApprovalAgeMs ${DEMO_APPROVAL_LOG_WINDOW_MS}): approvals at ${DEMO_APPROVAL_LOG_FIRST_AT} and ${DEMO_APPROVAL_LOG_SECOND_AT} — approvalCount 2, hasQuorum: true`,
    `  at ${DEMO_APPROVAL_LOG_CHECK_AT} the first vote is 60001 ms old — past the window: approvalCount 1, hasQuorum: false`,
    "  approvalLog() after expiry: 2 entries retained (arb-1, arb-2) — expiry never deletes the audit trail; only revoke() removes a signer's entries",
  ]) {
    assert.ok(text.includes(line), `missing approval-log line: ${line}`);
  }
  const logSegment = lines.slice(
    lines.indexOf("Quorum approval log (approvalLog audit trail):"),
    lines.indexOf(
      "Quorum approval evidence (approve() evidence references):",
    ) - 1,
  );
  assert.equal(
    logSegment[logSegment.length - 1],
    "  approvalLog() after expiry: 2 entries retained (arb-1, arb-2) — expiry never deletes the audit trail; only revoke() removes a signer's entries",
  );
});

test("demo quorum approval-log segment is deterministic: two runs print byte-identical approval-log lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf("Quorum approval log (approvalLog audit trail):"),
      ls.indexOf(
        "Quorum approval evidence (approve() evidence references):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the dispute-quorum line + 2 approval lines +
  // the restart line + the expiring-quorum line + the
  // past-window line + the retained-entries line; every
  // value is derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 8);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.approvalLogEntries, b.approvalLogEntries);
  assert.deepEqual(a.approvalLogExpiryLogAfter, b.approvalLogExpiryLogAfter);
  assert.equal(a.approvalLogExpiryCountBefore, b.approvalLogExpiryCountBefore);
  assert.equal(a.approvalLogExpiryCountAfter, b.approvalLogExpiryCountAfter);
  assert.equal(
    a.approvalLogExpiryHasQuorumBefore,
    b.approvalLogExpiryHasQuorumBefore,
  );
  assert.equal(
    a.approvalLogExpiryHasQuorumAfter,
    b.approvalLogExpiryHasQuorumAfter,
  );
});

test("demo shows quorum approval evidence: one vote with a proposal reference, one without, evidence surviving a snapshot restore and leaving with a revoke", async () => {
  const {
    quorumEvidenceQuorum,
    quorumEvidenceLogBefore,
    quorumEvidenceCountBefore,
    quorumEvidenceHasQuorumBefore,
    quorumEvidenceLogAfterRestore,
    quorumEvidenceLogAfterRevoke,
    quorumEvidenceCountAfterRevoke,
    quorumEvidenceHasQuorumAfterRevoke,
    quorumEvidenceApprovalsAfterRevoke,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  assert.equal(quorumEvidenceCountBefore, 2);
  assert.equal(quorumEvidenceHasQuorumBefore, true);
  assert.deepEqual(
    quorumEvidenceLogBefore,
    DEMO_QUORUM_EVIDENCE_LOG_BEFORE,
  );
  assert.equal(
    quorumEvidenceLogBefore[0]!.evidence,
    DEMO_QUORUM_EVIDENCE_REF,
  );
  assert.equal("evidence" in quorumEvidenceLogBefore[1]!, false);
  assert.deepEqual(
    quorumEvidenceLogAfterRestore,
    DEMO_QUORUM_EVIDENCE_LOG_BEFORE,
  );
  assert.equal(quorumEvidenceCountAfterRevoke, 1);
  assert.equal(quorumEvidenceHasQuorumAfterRevoke, false);
  assert.deepEqual(quorumEvidenceApprovalsAfterRevoke, [
    DEMO_QUORUM_SIGNERS[1],
  ]);
  assert.deepEqual(
    quorumEvidenceLogAfterRevoke,
    DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE,
  );
  assert.equal(quorumEvidenceQuorum.threshold, DEMO_QUORUM_THRESHOLD);
  assert.deepEqual(
    quorumEvidenceQuorum.approvalLog(),
    DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE,
  );
  // Independent cross-check: a fresh quorum reproduces the
  // shape — the demo segment is not self-certifying.
  let probeNow = Date.parse(DEMO_QUORUM_EVIDENCE_FIRST_AT);
  const probe = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => probeNow,
  });
  probe.approve(DEMO_QUORUM_SIGNERS[0], DEMO_QUORUM_EVIDENCE_REF);
  probeNow = Date.parse(DEMO_QUORUM_EVIDENCE_SECOND_AT);
  probe.approve(DEMO_QUORUM_SIGNERS[1]);
  const probeRestored = restoreQuorum(
    {
      threshold: DEMO_QUORUM_THRESHOLD,
      signers: [...DEMO_QUORUM_SIGNERS],
      now: () => probeNow,
    },
    JSON.parse(JSON.stringify(probe.snapshot())),
  );
  assert.deepEqual(
    probeRestored.approvalLog(),
    DEMO_QUORUM_EVIDENCE_LOG_BEFORE,
  );
  probeRestored.revoke(DEMO_QUORUM_SIGNERS[0]);
  assert.equal(probeRestored.approvalCount(), 1);
  assert.equal(probeRestored.hasQuorum(), false);
  assert.deepEqual(
    probeRestored.approvalLog(),
    DEMO_QUORUM_EVIDENCE_LOG_AFTER_REVOKE,
  );
  // The segment follows the approval-log segment and
  // precedes the single-target delivery segment; it prints
  // its lines verbatim, and its revoke line is the
  // segment's last line.
  const evidenceAt = text.indexOf(
    "Quorum approval evidence (approve() evidence references):",
  );
  assert.ok(
    evidenceAt >
      text.indexOf("Quorum approval log (approvalLog audit trail):"),
    "approval-evidence segment must follow the approval-log segment",
  );
  assert.ok(
    evidenceAt <
      text.indexOf(
        "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
    "approval-evidence segment must precede the single-target delivery segment",
  );
  for (const line of [
    `  quorum (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}): ${DEMO_QUORUM_SIGNERS[0]} approves at ${DEMO_QUORUM_EVIDENCE_FIRST_AT} with evidence "${DEMO_QUORUM_EVIDENCE_REF}", ${DEMO_QUORUM_SIGNERS[1]} approves at ${DEMO_QUORUM_EVIDENCE_SECOND_AT} without evidence — approvalCount 2, hasQuorum: true`,
    `  approval 1: ${DEMO_QUORUM_SIGNERS[0]} at ${DEMO_QUORUM_EVIDENCE_FIRST_AT} — evidence: ${DEMO_QUORUM_EVIDENCE_REF}`,
    `  approval 2: ${DEMO_QUORUM_SIGNERS[1]} at ${DEMO_QUORUM_EVIDENCE_SECOND_AT} — evidence: none`,
    `  snapshot() -> JSON -> restoreQuorum(): the restored trail is identical — ${DEMO_QUORUM_SIGNERS[0]}'s evidence "${DEMO_QUORUM_EVIDENCE_REF}" survived the restart with its original timestamp ${DEMO_QUORUM_EVIDENCE_FIRST_AT} (evidence is a caller assertion: the quorum records it, it does not verify it)`,
    `  revoke ${DEMO_QUORUM_SIGNERS[0]} on the restored quorum: approvalCount 1, hasQuorum: false — approvals now [${DEMO_QUORUM_SIGNERS[1]}], approvalLog keeps 1 entry (revoke removes the signer's entries together with their evidence)`,
  ]) {
    assert.ok(text.includes(line), `missing approval-evidence line: ${line}`);
  }
  const evidenceSegment = lines.slice(
    lines.indexOf(
      "Quorum approval evidence (approve() evidence references):",
    ),
    lines.indexOf(
      "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
    ) - 1,
  );
  assert.equal(
    evidenceSegment[evidenceSegment.length - 1],
    `  revoke ${DEMO_QUORUM_SIGNERS[0]} on the restored quorum: approvalCount 1, hasQuorum: false — approvals now [${DEMO_QUORUM_SIGNERS[1]}], approvalLog keeps 1 entry (revoke removes the signer's entries together with their evidence)`,
  );
});

test("demo quorum approval-evidence segment is deterministic: two runs print byte-identical evidence lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Quorum approval evidence (approve() evidence references):",
      ),
      ls.indexOf(
        "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the quorum line + 2 approval lines +
  // the restore line + the revoke line; every value is
  // derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.quorumEvidenceLogBefore, b.quorumEvidenceLogBefore);
  assert.deepEqual(
    a.quorumEvidenceLogAfterRestore,
    b.quorumEvidenceLogAfterRestore,
  );
  assert.deepEqual(
    a.quorumEvidenceLogAfterRevoke,
    b.quorumEvidenceLogAfterRevoke,
  );
  assert.equal(
    a.quorumEvidenceCountBefore,
    b.quorumEvidenceCountBefore,
  );
  assert.equal(
    a.quorumEvidenceCountAfterRevoke,
    b.quorumEvidenceCountAfterRevoke,
  );
  assert.equal(
    a.quorumEvidenceHasQuorumBefore,
    b.quorumEvidenceHasQuorumBefore,
  );
  assert.equal(
    a.quorumEvidenceHasQuorumAfterRevoke,
    b.quorumEvidenceHasQuorumAfterRevoke,
  );
});

test("demo shows single-target delivery: deliverSettlementWebhook retries a scripted 500 and succeeds, the captured signature verifying over the wire body", async () => {
  const {
    webhook,
    singleDeliveryResult,
    singleDeliveryCalls,
    singleDeliverySignatureVerified,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented deliverSettlementWebhook() semantics in
  // src/webhooks.ts, never derived by calling the delivery
  // to produce them. test/webhookDelivery.test.ts pins the
  // same semantics independently (a 500-then-200 endpoint
  // succeeds on the next attempt; every attempt carries the
  // same signature over the same body; the receiver verifies
  // over the raw bytes).
  assert.deepEqual(DEMO_SINGLE_DELIVERY_SCRIPTED_STATUSES, [500, 200]);
  assert.deepEqual(singleDeliveryResult, { status: 200, attempts: 2 });
  assert.equal(singleDeliveryCalls.length, 2);
  for (const call of singleDeliveryCalls) {
    assert.equal(call.url, DEMO_SINGLE_DELIVERY_URL);
    assert.equal(call.method, "POST");
    assert.equal(call.body, JSON.stringify(webhook.payload));
    assert.equal(call.signature, webhook.signature);
  }
  assert.equal(singleDeliverySignatureVerified, true);
  assert.equal(
    verifySettlementWebhook(
      singleDeliveryCalls[1]!.body,
      singleDeliveryCalls[1]!.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );
  // Independent cross-check: a fresh scripted fetch through
  // the library entry point reproduces the same shape — the
  // demo segment is not self-certifying. The probe restores
  // the global fetch in the finally, exactly like the demo.
  const probeCalls: Array<{ body: string; signature: string }> = [];
  const probeFetch: typeof fetch = async (_input, init) => {
    probeCalls.push({
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status = probeCalls.length === 1 ? 500 : 200;
    return new Response(status === 200 ? "{}" : "boom", { status });
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = probeFetch;
  let probeResult;
  try {
    probeResult = await deliverSettlementWebhook(
      DEMO_SINGLE_DELIVERY_URL,
      webhook,
      { backoffMs: 0 },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(probeResult, { status: 200, attempts: 2 });
  assert.equal(probeCalls.length, 2);
  assert.equal(probeCalls[0]!.body, probeCalls[1]!.body);
  assert.equal(
    verifySettlementWebhook(
      probeCalls[1]!.body,
      probeCalls[1]!.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );
  // Global fetch restored by both the probe and the demo:
  // no later code can observe either fake.
  assert.equal(globalThis.fetch, originalFetch);
  // The segment follows the approval-log segment and
  // precedes the X-Event-Id header segment, which in
  // turn precedes the 429 Retry-After delivery segment;
  // it prints its lines verbatim, and its wire-check line is
  // the segment's last line.
  const deliveryAt = text.indexOf(
    "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
  );
  assert.ok(
    deliveryAt > text.indexOf("Quorum approval log (approvalLog audit trail):"),
    "single-target delivery segment must follow the approval-log segment",
  );
  for (const line of [
    `  endpoint: ${DEMO_SINGLE_DELIVERY_URL} — the main escrow's signed webhook (eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered alone, the single-endpoint entry point under the fan-out wrapper`,
    "  attempt 1: scripted 500 (retryable 5xx) — attempt 2: scripted 200; result: status 200, attempts 2 (succeeded after exactly one retry, backoffMs 0 — no real waiting)",
    "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received verifies over the captured body: verifySettlementWebhook: ok",
  ]) {
    assert.ok(text.includes(line), `missing single-delivery line: ${line}`);
  }
  const deliverySegment = lines.slice(
    lines.indexOf(
      "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
    ),
    lines.indexOf(
      "Settlement webhook X-Event-Id header (deliverSettlementWebhook retry + fan-out over a loopback server):",
    ) - 1,
  );
  assert.equal(
    deliverySegment[deliverySegment.length - 1],
    "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received verifies over the captured body: verifySettlementWebhook: ok",
  );
});

test("demo single-target delivery segment is deterministic: two runs print byte-identical delivery lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
      ls.indexOf(
        "Settlement webhook X-Event-Id header (deliverSettlementWebhook retry + fan-out over a loopback server):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the endpoint line + the attempt line + the
  // wire-check line; every value is derived from the fixed
  // fixtures and the scripted statuses alone, so no
  // normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.singleDeliveryResult, b.singleDeliveryResult);
  assert.deepEqual(a.singleDeliveryCalls, b.singleDeliveryCalls);
  assert.equal(
    a.singleDeliverySignatureVerified,
    b.singleDeliverySignatureVerified,
  );
});

test("demo shows X-Event-Id header: deliverSettlementWebhook retries over a loopback server with the same header on both attempts, and the fan-out carries the shared eventId per endpoint", async () => {
  const {
    webhook,
    report,
    eventIdHeaderRetryResult,
    eventIdHeaderRetryCalls,
    eventIdHeaderFanoutResult,
    eventIdHeaderFanoutCalls,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented deliverSettlementWebhook() semantics in
  // src/webhooks.ts (every attempt carries `X-Event-Id`
  // exactly equal to the payload's `eventId`, identical
  // on every retry; a fan-out builds one shared payload
  // body, so every endpoint's header equals the one
  // shared eventId), never derived by calling the
  // delivery to produce them. test/webhookEventIdHeader.test.ts
  // pins the same semantics independently (a 500-then-200
  // loopback endpoint succeeds on the retry with the
  // same header on both attempts; fan-out endpoints
  // share one eventId).
  assert.deepEqual(DEMO_EVENT_ID_HEADER_RETRY_STATUSES, [500, 200]);
  assert.deepEqual(eventIdHeaderRetryResult, { status: 200, attempts: 2 });
  assert.equal(eventIdHeaderRetryCalls.length, 2);
  for (const [i, call] of eventIdHeaderRetryCalls.entries()) {
    assert.equal(call.path, DEMO_EVENT_ID_HEADER_RETRY_PATH);
    assert.equal(call.status, DEMO_EVENT_ID_HEADER_RETRY_STATUSES[i]);
    assert.equal(call.eventIdHeader, DEMO_WEBHOOK_EVENT_ID);
    assert.equal(call.bodyEventId, DEMO_WEBHOOK_EVENT_ID);
    assert.equal(call.body, JSON.stringify(webhook.payload));
  }
  assert.equal(eventIdHeaderFanoutResult.results.length, 2);
  assert.equal(eventIdHeaderFanoutResult.delivered, 2);
  assert.equal(eventIdHeaderFanoutResult.failed, 0);
  for (const result of eventIdHeaderFanoutResult.results) {
    assert.equal(result.ok, true);
    assert.equal(result.attempts, 1);
    assert.equal(result.status, 200);
  }
  assert.equal(eventIdHeaderFanoutCalls.length, 2);
  for (const [i, call] of eventIdHeaderFanoutCalls.entries()) {
    assert.equal(call.path, DEMO_EVENT_ID_HEADER_FANOUT_PATHS[i]);
    assert.equal(call.eventIdHeader, DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID);
    assert.equal(call.bodyEventId, DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID);
  }
  assert.equal(
    eventIdHeaderFanoutCalls[0]!.body,
    eventIdHeaderFanoutCalls[1]!.body,
  );
  // Independent cross-check: a fresh loopback server
  // through the library entry points reproduces the same
  // shape — the demo segment is not self-certifying.
  // The probe server answers 500 then 200 on the retry
  // path and 200 on both fan-out paths, and is closed
  // in the finally, exactly like the demo.
  const probeRetryCalls: Array<{ eventIdHeader: string; body: string }> = [];
  const probeFanoutCalls: Array<{ path: string; eventIdHeader: string }> = [];
  const probeServer = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      const eventIdHeader = String(req.headers["x-event-id"] ?? "");
      if (req.url === "/probe-retry") {
        probeRetryCalls.push({ eventIdHeader, body });
        const status = probeRetryCalls.length === 1 ? 500 : 200;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(status === 200 ? "{}" : "boom");
        return;
      }
      probeFanoutCalls.push({ path: req.url ?? "", eventIdHeader });
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    })();
  });
  await new Promise<void>((resolve, reject) => {
    probeServer.once("error", reject);
    probeServer.listen(0, "127.0.0.1", () => resolve());
  });
  const probeAddress = probeServer.address();
  assert.ok(
    probeAddress !== null && typeof probeAddress !== "string",
    "probe server must bind to a TCP port",
  );
  const probeBase = `http://127.0.0.1:${probeAddress.port}`;
  try {
    const probeRetryResult = await deliverSettlementWebhook(
      `${probeBase}/probe-retry`,
      webhook,
      { backoffMs: 0, allowInsecureHttp: true },
    );
    assert.deepEqual(probeRetryResult, { status: 200, attempts: 2 });
    assert.equal(probeRetryCalls.length, 2);
    for (const call of probeRetryCalls) {
      assert.equal(call.eventIdHeader, DEMO_WEBHOOK_EVENT_ID);
      assert.equal(call.body, JSON.stringify(webhook.payload));
    }
    const probeFanoutResult = await deliverSettlementWebhookToMany(
      report,
      [
        { url: `${probeBase}/probe-a`, secret: "probe-secret-a" },
        { url: `${probeBase}/probe-b`, secret: "probe-secret-b" },
      ],
      {
        now: DEMO_EVENT_ID_HEADER_FANOUT_AT,
        eventId: DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID,
        backoffMs: 0,
        allowInsecureHttp: true,
      },
    );
    assert.equal(probeFanoutResult.delivered, 2);
    assert.equal(probeFanoutResult.failed, 0);
    assert.equal(probeFanoutCalls.length, 2);
    for (const call of probeFanoutCalls) {
      assert.equal(call.eventIdHeader, DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID);
    }
  } finally {
    probeServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      probeServer.close(() => resolve());
    });
  }
  // The segment follows the single-target delivery
  // segment and precedes the 429 Retry-After delivery
  // segment; it prints its lines verbatim, and its
  // note line is the segment's last line.
  const headerAt = text.indexOf(
    "Settlement webhook X-Event-Id header (deliverSettlementWebhook retry + fan-out over a loopback server):",
  );
  assert.ok(
    headerAt >
      text.indexOf(
        "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
    "X-Event-Id header segment must follow the single-target delivery segment",
  );
  assert.ok(
    headerAt <
      text.indexOf(
        "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
    "X-Event-Id header segment must precede the 429 Retry-After delivery segment",
  );
  for (const line of [
    `  retry: the main escrow's signed webhook (body eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered to ${DEMO_EVENT_ID_HEADER_RETRY_PATH} — attempt 1 answered 500, attempt 2 answered 200; result: status 200, attempts 2 (succeeded after exactly one retry, backoffMs 0 — no real waiting)`,
    `  retry wire check: 2 captured POSTs — the X-Event-Id header on attempt 1 and on the retry are both ${DEMO_WEBHOOK_EVENT_ID}, identical to each other and to the body eventId on both attempts`,
    `  fan-out: the same report fanned out as one logical event (eventId ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID}, at ${DEMO_EVENT_ID_HEADER_FANOUT_AT}) — one shared body eventId, not one per endpoint:`,
    `  ${DEMO_EVENT_ID_HEADER_FANOUT_PATHS[0]}: X-Event-Id ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID} = body eventId ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID}`,
    `  ${DEMO_EVENT_ID_HEADER_FANOUT_PATHS[1]}: X-Event-Id ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID} = body eventId ${DEMO_EVENT_ID_HEADER_FANOUT_EVENT_ID}`,
    "  note: the header is a transport hint only — it is NOT covered by the signature, so a receiver verifies the signature first and then trusts the body's eventId, never the header, as the deduplication key",
  ]) {
    assert.ok(text.includes(line), `missing X-Event-Id header line: ${line}`);
  }
  const headerSegment = lines.slice(
    lines.indexOf(
      "Settlement webhook X-Event-Id header (deliverSettlementWebhook retry + fan-out over a loopback server):",
    ),
    lines.indexOf(
      "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
    ) - 1,
  );
  assert.equal(
    headerSegment[headerSegment.length - 1],
    "  note: the header is a transport hint only — it is NOT covered by the signature, so a receiver verifies the signature first and then trusts the body's eventId, never the header, as the deduplication key",
  );
});

test("demo X-Event-Id header segment is deterministic: two runs print byte-identical header lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Settlement webhook X-Event-Id header (deliverSettlementWebhook retry + fan-out over a loopback server):",
      ),
      ls.indexOf(
        "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the retry line + the retry wire-check line
  // + the fan-out line + two per-endpoint comparison
  // lines + the note line; the loopback port is never
  // printed, so no normalization is needed.
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.eventIdHeaderRetryResult,
    b.eventIdHeaderRetryResult,
  );
  assert.deepEqual(a.eventIdHeaderRetryCalls, b.eventIdHeaderRetryCalls);
  // The fan-out result's per-endpoint URLs carry the
  // run's ephemeral loopback port, so only the
  // port-independent shape is compared across runs.
  const fanoutShape = (r: typeof a.eventIdHeaderFanoutResult) => ({
    delivered: r.delivered,
    failed: r.failed,
    results: r.results.map(({ ok, attempts, status }) => ({
      ok,
      attempts,
      status,
    })),
  });
  assert.deepEqual(
    fanoutShape(a.eventIdHeaderFanoutResult),
    fanoutShape(b.eventIdHeaderFanoutResult),
  );
  assert.deepEqual(
    a.eventIdHeaderFanoutCalls,
    b.eventIdHeaderFanoutCalls,
  );
});

test("demo shows 429 Retry-After delivery: deliverSettlementWebhook parses the pinned hint, clamps the wait to zero, and retries to success", async () => {
  const {
    webhook,
    retryAfterDeliveryResult,
    retryAfterDeliveryHintMs,
    retryAfterDeliveryCalls,
    retryAfterDeliverySignatureVerified,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented deliverSettlementWebhook() semantics in
  // src/webhooks.ts, never derived by calling the delivery
  // to produce them. test/maxRetryDelay.test.ts pins the
  // maxRetryDelayMs clamp independently and
  // test/webhookDelivery.test.ts pins the same
  // 429-then-200 retry shape (the hint honored over
  // backoff, the same signature and body on every
  // attempt, the receiver verifying over the raw bytes).
  assert.deepEqual(DEMO_RETRY_AFTER_DELIVERY_SCRIPTED_STATUSES, [429, 200]);
  assert.equal(DEMO_RETRY_AFTER_DELIVERY_HINT, "120");
  assert.equal(DEMO_RETRY_AFTER_DELIVERY_HINT_MS, 120_000);
  assert.deepEqual(retryAfterDeliveryResult, { status: 200, attempts: 2 });
  assert.equal(retryAfterDeliveryHintMs, 120_000);
  // Independent cross-check: parsing the pinned hint
  // directly reproduces the same milliseconds — the demo
  // segment is not self-certifying.
  assert.equal(parseRetryAfter(DEMO_RETRY_AFTER_DELIVERY_HINT), 120_000);
  assert.equal(retryAfterDeliveryCalls.length, 2);
  for (const call of retryAfterDeliveryCalls) {
    assert.equal(call.url, DEMO_RETRY_AFTER_DELIVERY_URL);
    assert.equal(call.method, "POST");
    assert.equal(call.body, JSON.stringify(webhook.payload));
    assert.equal(call.signature, webhook.signature);
  }
  assert.equal(retryAfterDeliverySignatureVerified, true);
  assert.equal(
    verifySettlementWebhook(
      retryAfterDeliveryCalls[1]!.body,
      retryAfterDeliveryCalls[1]!.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );
  // Independent cross-check: a fresh scripted fetch
  // through the library entry point reproduces the same
  // shape — a 429 carrying the pinned hint, clamped to a
  // zero wait, retried once to a 200. The probe restores
  // the global fetch in the finally, exactly like the
  // demo.
  const probeCalls: Array<{ body: string; signature: string }> = [];
  const probeFetch: typeof fetch = async (_input, init) => {
    probeCalls.push({
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status = probeCalls.length === 1 ? 429 : 200;
    return new Response(status === 200 ? "{}" : "rate limited", {
      status,
      headers:
        status === 429
          ? { "retry-after": DEMO_RETRY_AFTER_DELIVERY_HINT }
          : { "content-type": "application/json" },
    });
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = probeFetch;
  let probeResult;
  try {
    probeResult = await deliverSettlementWebhook(
      DEMO_RETRY_AFTER_DELIVERY_URL,
      webhook,
      { maxRetryDelayMs: 0 },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(probeResult, { status: 200, attempts: 2 });
  assert.equal(probeCalls.length, 2);
  assert.equal(probeCalls[0]!.body, probeCalls[1]!.body);
  assert.equal(
    verifySettlementWebhook(
      probeCalls[1]!.body,
      probeCalls[1]!.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );
  // Global fetch restored by both the probe and the demo:
  // no later code can observe either fake.
  assert.equal(globalThis.fetch, originalFetch);
  // The segment follows the single-target delivery
  // segment and precedes the recorded-sleep delivery
  // segment; it prints its lines verbatim, and its
  // wire-check line is the segment's last line.
  const retryAt = text.indexOf(
    "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
  );
  assert.ok(
    retryAt >
      text.indexOf(
        "Single-target webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
    "429 Retry-After delivery segment must follow the single-target delivery segment",
  );
  for (const line of [
    `  endpoint: ${DEMO_RETRY_AFTER_DELIVERY_URL} — the main escrow's signed webhook (eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered alone against a rate-limiting endpoint, the first demo delivery to run the 429 retry path end to end`,
    `  attempt 1: scripted 429 with Retry-After: ${DEMO_RETRY_AFTER_DELIVERY_HINT} (parseRetryAfter -> ${DEMO_RETRY_AFTER_DELIVERY_HINT_MS} ms) — attempt 2: scripted 200; result: status 200, attempts 2`,
    `  wait: retryDelayMs parses the hint and maxRetryDelayMs 0 clamps the parsed ${DEMO_RETRY_AFTER_DELIVERY_HINT_MS} ms to 0 — the hint is parsed and applied, and the retry fires with zero real waiting`,
    "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ok",
  ]) {
    assert.ok(text.includes(line), `missing 429 Retry-After line: ${line}`);
  }
  const retrySegment = lines.slice(
    lines.indexOf(
      "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
    ),
    lines.indexOf(
      "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
    ) - 1,
  );
  assert.equal(
    retrySegment[retrySegment.length - 1],
    "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ok",
  );
});

test("demo 429 Retry-After delivery segment is deterministic: two runs print byte-identical delivery lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
      ls.indexOf(
        "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the endpoint line + the attempt line + the
  // wait line + the wire-check line; every value is
  // derived from the fixed fixtures and the scripted
  // statuses alone (the wait is clamped to zero, so no
  // real time enters), and no normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.retryAfterDeliveryResult, b.retryAfterDeliveryResult);
  assert.equal(a.retryAfterDeliveryHintMs, b.retryAfterDeliveryHintMs);
  assert.deepEqual(a.retryAfterDeliveryCalls, b.retryAfterDeliveryCalls);
  assert.equal(
    a.retryAfterDeliverySignatureVerified,
    b.retryAfterDeliverySignatureVerified,
  );
});

test("demo shows recorded-sleep delivery: deliverSettlementWebhook with an injected sleepImpl observes the clamped Retry-After wait and retries to success", async () => {
  const {
    webhook,
    recordedSleepDeliveryResult,
    recordedSleepDeliverySleeps,
    recordedSleepDeliveryCalls,
    recordedSleepDeliverySignatureVerified,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented deliverSettlementWebhook() semantics in
  // src/webhooks.ts, never derived by calling the delivery
  // to produce them. test/deliverSettlementWebhookSleepImpl
  // .test.ts pins the same clamp through a recording sleep
  // independently (a 429 with Retry-After: 30, clamped to
  // maxRetryDelayMs 5000, records exactly [5000]).
  assert.deepEqual(DEMO_RECORDED_SLEEP_SCRIPTED_STATUSES, [429, 200]);
  assert.equal(DEMO_RECORDED_SLEEP_RETRY_AFTER, "30");
  assert.equal(DEMO_RECORDED_SLEEP_RETRY_AFTER_MS, 30_000);
  assert.equal(DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS, 5_000);
  assert.equal(DEMO_RECORDED_SLEEP_BACKOFF_MS, 100);
  assert.deepEqual(recordedSleepDeliveryResult, { status: 200, attempts: 2 });
  assert.deepEqual(recordedSleepDeliverySleeps, [5_000]);
  // Independent cross-check: parsing the pinned hint
  // directly reproduces the same milliseconds — the demo
  // segment is not self-certifying.
  assert.equal(parseRetryAfter(DEMO_RECORDED_SLEEP_RETRY_AFTER), 30_000);
  assert.equal(recordedSleepDeliveryCalls.length, 2);
  for (const call of recordedSleepDeliveryCalls) {
    assert.equal(call.url, DEMO_RECORDED_SLEEP_DELIVERY_URL);
    assert.equal(call.method, "POST");
    assert.equal(call.body, JSON.stringify(webhook.payload));
    assert.equal(call.signature, webhook.signature);
  }
  assert.equal(recordedSleepDeliverySignatureVerified, true);
  assert.equal(
    verifySettlementWebhook(
      recordedSleepDeliveryCalls[1]!.body,
      recordedSleepDeliveryCalls[1]!.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );
  // Independent cross-check: a fresh scripted fetch
  // through the library entry point reproduces the same
  // shape — a 429 carrying the pinned hint, the recording
  // sleep receiving exactly the clamped wait, retried once
  // to a 200. The probe restores the global fetch in the
  // finally, exactly like the demo.
  const probeCalls: Array<{ body: string; signature: string }> = [];
  const probeSleeps: number[] = [];
  const probeFetch: typeof fetch = async (_input, init) => {
    probeCalls.push({
      body: String(init?.body ?? ""),
      signature: String(
        new Headers(init?.headers).get("x-signature") ?? "",
      ),
    });
    const status = probeCalls.length === 1 ? 429 : 200;
    return new Response(status === 200 ? "{}" : "rate limited", {
      status,
      headers:
        status === 429
          ? { "retry-after": DEMO_RECORDED_SLEEP_RETRY_AFTER }
          : { "content-type": "application/json" },
    });
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = probeFetch;
  let probeResult;
  try {
    probeResult = await deliverSettlementWebhook(
      DEMO_RECORDED_SLEEP_DELIVERY_URL,
      webhook,
      {
        sleepImpl: async (ms: number) => {
          probeSleeps.push(ms);
        },
        backoffMs: DEMO_RECORDED_SLEEP_BACKOFF_MS,
        maxRetryDelayMs: DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS,
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(probeResult, { status: 200, attempts: 2 });
  assert.deepEqual(probeSleeps, [5_000]);
  assert.equal(probeCalls.length, 2);
  assert.equal(probeCalls[0]!.body, probeCalls[1]!.body);
  assert.equal(
    verifySettlementWebhook(
      probeCalls[1]!.body,
      probeCalls[1]!.signature,
      DEMO_WEBHOOK_SECRET,
    ),
    true,
  );
  // Global fetch restored by both the probe and the demo:
  // no later code can observe either fake.
  assert.equal(globalThis.fetch, originalFetch);
  // The segment follows the 429 Retry-After delivery
  // segment and precedes the closing dedupe-snapshot
  // segment; it prints its lines verbatim, and its
  // wire-check line is the segment's last line.
  const recordedAt = text.indexOf(
    "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
  );
  assert.ok(
    recordedAt >
      text.indexOf(
        "429 Retry-After webhook delivery (deliverSettlementWebhook via scripted fake fetch, zero network):",
      ),
    "recorded-sleep delivery segment must follow the 429 Retry-After delivery segment",
  );
  for (const line of [
    `  endpoint: ${DEMO_RECORDED_SLEEP_DELIVERY_URL} — the main escrow's signed webhook (eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered alone against a rate-limiting endpoint, with a recording sleepImpl instead of the default setTimeout sleep`,
    `  attempt 1: scripted 429 with Retry-After: ${DEMO_RECORDED_SLEEP_RETRY_AFTER} (parsed hint ${DEMO_RECORDED_SLEEP_RETRY_AFTER_MS} ms, clamped to maxRetryDelayMs ${DEMO_RECORDED_SLEEP_MAX_RETRY_DELAY_MS}) -> recorded sleep: [5000] ms (the recording sleepImpl received exactly the clamped hint — exponential backoff, here backoffMs ${DEMO_RECORDED_SLEEP_BACKOFF_MS}, never ran, and nothing really waited)`,
    "  delivery: status 200, attempts 2 (the retry after the recorded wait succeeded)",
    "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ok",
  ]) {
    assert.ok(text.includes(line), `missing recorded-sleep line: ${line}`);
  }
  const recordedSegment = lines.slice(
    lines.indexOf(
      "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
    ),
    lines.indexOf(
      "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
    ) - 1,
  );
  assert.equal(
    recordedSegment[recordedSegment.length - 1],
    "  wire check: 2 captured POSTs, bodies byte-identical across attempts and equal to the signed payload body; the X-Signature the endpoint received on the re-delivery verifies over the captured body: verifySettlementWebhook: ok",
  );
});

test("demo recorded-sleep delivery segment is deterministic: two runs print byte-identical delivery lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
      ),
      ls.indexOf(
        "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the endpoint line + the attempt line + the
  // delivery line + the wire-check line; every value is
  // derived from the fixed fixtures and the scripted
  // statuses alone (the recording sleep resolves
  // immediately, so no real time enters), and no
  // normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.recordedSleepDeliveryResult,
    b.recordedSleepDeliveryResult,
  );
  assert.deepEqual(
    a.recordedSleepDeliverySleeps,
    b.recordedSleepDeliverySleeps,
  );
  assert.deepEqual(a.recordedSleepDeliveryCalls, b.recordedSleepDeliveryCalls);
  assert.equal(
    a.recordedSleepDeliverySignatureVerified,
    b.recordedSleepDeliverySignatureVerified,
  );
});

test("demo shows dedupe snapshot persistence: recorded ids survive a JSON round-trip restore, counters restart at zero, and a v:2 copy is rejected", async () => {
  const {
    dedupeSnapshotSource,
    dedupeSnapshotFirst,
    dedupeSnapshotDuplicate,
    dedupeSnapshot,
    dedupeSnapshotRestored,
    dedupeSnapshotStatsAfterRestore,
    dedupeSnapshotRestoredSeen,
    dedupeSnapshotRestoredUnseen,
    dedupeSnapshotTamperedError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented exportSnapshot() / restore() semantics in
  // src/webhooks.ts, never derived by calling the snapshot
  // pair to produce them. test/settlementEventDedupeSnapshot
  // .test.ts pins the same shapes independently (exported
  // entries verbatim, ids still duplicate after restore,
  // counters zeroed, the v:2 rejection message).
  assert.equal(DEMO_DEDUPE_SNAPSHOT_START_MS, Date.parse(DEMO_WEBHOOK_AT));
  assert.deepEqual(dedupeSnapshotFirst, [false, false]);
  assert.deepEqual(dedupeSnapshotDuplicate, [true, true]);
  assert.deepEqual(dedupeSnapshot, {
    v: 1,
    entries: DEMO_DEDUPE_SNAPSHOT_ENTRIES.map(([id, at]) => [id, at]),
  });
  assert.equal(dedupeSnapshotSource.size, 2);
  assert.deepEqual(dedupeSnapshotStatsAfterRestore, {
    size: 2,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.deepEqual(dedupeSnapshotRestoredSeen, [true, true]);
  assert.equal(dedupeSnapshotRestoredUnseen, false);
  assert.equal(dedupeSnapshotRestored.size, 3);
  assert.equal(
    dedupeSnapshotTamperedError,
    DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR,
  );
  assert.equal(
    DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR,
    "SettlementEventDedupe: invalid snapshot: unsupported snapshot version 2 (expected 1)",
  );
  // The tamper ran on a detached copy: the exported
  // snapshot object itself is untouched.
  assert.equal(dedupeSnapshot.v, 1);
  // Independent cross-check: a fresh dedupe through the
  // library entry points reproduces the same shape — the
  // demo segment is not self-certifying.
  const probe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_DEDUPE_SNAPSHOT_START_MS,
  });
  for (const eventId of DEMO_DEDUPE_SNAPSHOT_EVENT_IDS) {
    assert.equal(probe.checkAndRecord(eventId), false);
    assert.equal(probe.checkAndRecord(eventId), true);
  }
  const probeSnapshot = probe.exportSnapshot();
  assert.deepEqual(probeSnapshot, dedupeSnapshot);
  const probeRestored = SettlementEventDedupe.restore(
    JSON.parse(JSON.stringify(probeSnapshot)) as unknown,
    { ttlMs: DEMO_DEDUPE_TTL_MS, now: () => DEMO_DEDUPE_SNAPSHOT_START_MS },
  );
  assert.deepEqual(probeRestored.stats(), dedupeSnapshotStatsAfterRestore);
  for (const eventId of DEMO_DEDUPE_SNAPSHOT_EVENT_IDS) {
    assert.equal(probeRestored.checkAndRecord(eventId), true);
  }
  assert.equal(
    probeRestored.checkAndRecord(DEMO_DEDUPE_SNAPSHOT_UNSEEN_EVENT_ID),
    false,
  );
  assert.throws(
    () =>
      SettlementEventDedupe.restore(
        { ...probeSnapshot, v: 2 },
        { ttlMs: DEMO_DEDUPE_TTL_MS, now: () => DEMO_DEDUPE_SNAPSHOT_START_MS },
      ),
    new RegExp(
      DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      ),
    ),
  );
  // The segment follows the recorded-sleep delivery
  // segment and precedes the dedupe-clear segment; it
  // prints its lines verbatim (only the snapshot version
  // and entry count — never a full entry line), and its
  // tampered-snapshot line is the segment's last line.
  const snapshotAt = text.indexOf(
    "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
  );
  assert.ok(
    snapshotAt >
      text.indexOf(
        "Recorded-sleep webhook delivery (deliverSettlementWebhook with an injected sleepImpl — the retry wait is observed, not waited):",
      ),
    "dedupe snapshot segment must follow the recorded-sleep delivery segment",
  );
  for (const line of [
    `  source dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms): eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[0]} — checkAndRecord: false (new event), again: true (duplicate); eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[1]} — checkAndRecord: false (new event), again: true (duplicate)`,
    `  exportSnapshot(): v 1, ${DEMO_DEDUPE_SNAPSHOT_ENTRIES.length} entries — only the version and entry count are printed, never the full entries (persist the JSON before shutdown)`,
    "  after JSON round-trip + SettlementEventDedupe.restore(): stats size 2, hits 0, misses 0, evictions 0 — counters restart at zero, the recorded ids do not",
    `  restored dedupe: eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[0]} — checkAndRecord: true (duplicate — the restart did not reopen the dedupe window); eventId ${DEMO_DEDUPE_SNAPSHOT_EVENT_IDS[1]} — checkAndRecord: true (duplicate); eventId ${DEMO_DEDUPE_SNAPSHOT_UNSEEN_EVENT_ID} — checkAndRecord: false (new event, recorded)`,
    `  tampered snapshot rejected: a detached copy with v changed to 2 throws "${DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR}" — a corrupt snapshot fails loudly at startup instead of silently disabling deduplication`,
  ]) {
    assert.ok(text.includes(line), `missing dedupe snapshot line: ${line}`);
  }
  const snapshotSegment = lines.slice(
    lines.indexOf(
      "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
    ),
    lines.indexOf(
      "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
    ) - 1,
  );
  assert.equal(
    snapshotSegment[snapshotSegment.length - 1],
    `  tampered snapshot rejected: a detached copy with v changed to 2 throws "${DEMO_DEDUPE_SNAPSHOT_TAMPERED_ERROR}" — a corrupt snapshot fails loudly at startup instead of silently disabling deduplication`,
  );
});

test("demo dedupe snapshot persistence segment is deterministic: two runs print byte-identical snapshot lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
      ),
      ls.indexOf(
        "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the source line + the export line + the
  // restore-stats line + the restored-checks line + the
  // tampered line; every value is derived from the fixed
  // fixtures alone, so no normalization is needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.dedupeSnapshot, b.dedupeSnapshot);
  assert.deepEqual(a.dedupeSnapshotFirst, b.dedupeSnapshotFirst);
  assert.deepEqual(a.dedupeSnapshotDuplicate, b.dedupeSnapshotDuplicate);
  assert.deepEqual(
    a.dedupeSnapshotStatsAfterRestore,
    b.dedupeSnapshotStatsAfterRestore,
  );
  assert.deepEqual(a.dedupeSnapshotRestoredSeen, b.dedupeSnapshotRestoredSeen);
  assert.equal(a.dedupeSnapshotRestoredUnseen, b.dedupeSnapshotRestoredUnseen);
  assert.equal(a.dedupeSnapshotTamperedError, b.dedupeSnapshotTamperedError);
});

test("demo shows dedupe clear reset: clear drops the recorded id and zeroes the counters, and the same id counts as new again", async () => {
  const {
    dedupeClearDedupe,
    dedupeClearFirst,
    dedupeClearDuplicate,
    dedupeClearStatsBefore,
    dedupeClearStatsAfterClear,
    dedupeClearSizeAfterClear,
    dedupeClearRerecord,
    dedupeClearStatsAfterRerecord,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented clear() semantics in src/webhooks.ts (drop
  // all tracked ids, reset the observability counters to
  // zero), never derived by calling clear() to produce
  // them. test/settlementEventDedupe.test.ts pins the same
  // shape independently (record, duplicate, clear to size
  // 0 with zeroed stats, the same id new again).
  assert.equal(DEMO_DEDUPE_CLEAR_START_MS, Date.parse(DEMO_WEBHOOK_AT));
  assert.equal(dedupeClearFirst, false);
  assert.equal(dedupeClearDuplicate, true);
  assert.deepEqual(dedupeClearStatsBefore, {
    size: 1,
    hits: 1,
    misses: 1,
    evictions: 0,
  });
  assert.equal(dedupeClearSizeAfterClear, 0);
  assert.deepEqual(dedupeClearStatsAfterClear, {
    size: 0,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  assert.equal(dedupeClearRerecord, false);
  assert.deepEqual(dedupeClearStatsAfterRerecord, {
    size: 1,
    hits: 0,
    misses: 1,
    evictions: 0,
  });
  assert.equal(dedupeClearDedupe.size, 1);
  // Independent cross-check: a fresh dedupe through the
  // library entry points reproduces the same shape — the
  // demo segment is not self-certifying.
  const probe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    now: () => DEMO_DEDUPE_CLEAR_START_MS,
  });
  assert.equal(probe.checkAndRecord(DEMO_DEDUPE_CLEAR_EVENT_ID), false);
  assert.equal(probe.checkAndRecord(DEMO_DEDUPE_CLEAR_EVENT_ID), true);
  assert.deepEqual(probe.stats(), dedupeClearStatsBefore);
  probe.clear();
  assert.equal(probe.size, 0);
  assert.deepEqual(probe.stats(), dedupeClearStatsAfterClear);
  assert.equal(probe.checkAndRecord(DEMO_DEDUPE_CLEAR_EVENT_ID), false);
  assert.deepEqual(probe.stats(), dedupeClearStatsAfterRerecord);
  // The segment follows the dedupe snapshot segment and
  // precedes the closing onError segment; it prints its
  // lines verbatim, and its re-record line is the
  // segment's last line.
  const clearAt = text.indexOf(
    "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
  );
  assert.ok(
    clearAt >
      text.indexOf(
        "Dedupe snapshot persistence (SettlementEventDedupe exportSnapshot / restore across a restart):",
      ),
    "dedupe clear segment must follow the dedupe snapshot segment",
  );
  for (const line of [
    `  dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms): eventId ${DEMO_DEDUPE_CLEAR_EVENT_ID} — checkAndRecord: false (new event), again: true (duplicate); stats before clear: size 1, hits 1, misses 1, evictions 0`,
    "  clear(): size 0 — stats size 0, hits 0, misses 0, evictions 0 (every recorded id dropped, every counter reset to zero)",
    `  same eventId after clear — checkAndRecord: false (new event again, recorded — the reset reopened the window on purpose); stats after re-record: size 1, hits 0, misses 1, evictions 0 (counting restarts from zero)`,
  ]) {
    assert.ok(text.includes(line), `missing dedupe clear line: ${line}`);
  }
  const clearSegment = lines.slice(
    lines.indexOf(
      "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
    ),
    lines.indexOf(
      "Dedupe capacity eviction (SettlementEventDedupe maxEntries — bounded memory at the receiver):",
    ) - 1,
  );
  assert.equal(
    clearSegment[clearSegment.length - 1],
    `  same eventId after clear — checkAndRecord: false (new event again, recorded — the reset reopened the window on purpose); stats after re-record: size 1, hits 0, misses 1, evictions 0 (counting restarts from zero)`,
  );
});

test("demo dedupe clear segment is deterministic: two runs print byte-identical clear lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
      ),
      ls.indexOf(
        "Dedupe capacity eviction (SettlementEventDedupe maxEntries — bounded memory at the receiver):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the dedupe line + the clear line + the
  // re-record line; every value is derived from the fixed
  // fixtures alone, so no normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.dedupeClearFirst, b.dedupeClearFirst);
  assert.equal(a.dedupeClearDuplicate, b.dedupeClearDuplicate);
  assert.deepEqual(a.dedupeClearStatsBefore, b.dedupeClearStatsBefore);
  assert.deepEqual(a.dedupeClearStatsAfterClear, b.dedupeClearStatsAfterClear);
  assert.equal(a.dedupeClearSizeAfterClear, b.dedupeClearSizeAfterClear);
  assert.equal(a.dedupeClearRerecord, b.dedupeClearRerecord);
  assert.deepEqual(
    a.dedupeClearStatsAfterRerecord,
    b.dedupeClearStatsAfterRerecord,
  );
});

test("demo shows dedupe capacity eviction: maxEntries 3 evicts the oldest id by LRU, and the evicted id counts as a new event when seen again", async () => {
  const {
    dedupeCapacityDedupe,
    dedupeCapacityVerdicts,
    dedupeCapacityStatsAfterEviction,
    dedupeCapacityEvictedRerecord,
    dedupeCapacityStatsFinal,
    dedupeCapacityInvalidMaxEntriesError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented checkAndRecord / prune semantics in
  // src/webhooks.ts (a full store evicts the
  // least-recently-seen id, evictions counted in
  // stats().evictions; non-positive maxEntries rejected
  // at construction), never derived by calling the dedupe
  // to produce them. test/settlementEventDedupe.test.ts
  // pins the same shape independently (full store, oldest
  // evicted, evicted id new again, invalid maxEntries
  // rejected).
  assert.equal(DEMO_DEDUPE_CAPACITY_MAX_ENTRIES, 3);
  assert.equal(DEMO_DEDUPE_CAPACITY_START_MS, Date.parse(DEMO_WEBHOOK_AT));
  assert.deepEqual(dedupeCapacityVerdicts, [
    false,
    true,
    false,
    false,
    false,
    false,
  ]);
  assert.deepEqual(dedupeCapacityStatsAfterEviction, {
    size: 3,
    hits: 1,
    misses: 4,
    evictions: 1,
  });
  assert.equal(dedupeCapacityEvictedRerecord, false);
  assert.deepEqual(dedupeCapacityStatsFinal, {
    size: 3,
    hits: 1,
    misses: 5,
    evictions: 2,
  });
  assert.equal(dedupeCapacityDedupe.size, 3);
  assert.equal(
    dedupeCapacityInvalidMaxEntriesError,
    DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR,
  );
  // Independent cross-check: a fresh maxEntries-3 dedupe
  // through the library entry points reproduces the same
  // shape — the demo segment is not self-certifying.
  const [c1, c2, c3, c4] = DEMO_DEDUPE_CAPACITY_EVENT_IDS;
  const probe = new SettlementEventDedupe({
    ttlMs: DEMO_DEDUPE_TTL_MS,
    maxEntries: DEMO_DEDUPE_CAPACITY_MAX_ENTRIES,
    now: () => DEMO_DEDUPE_CAPACITY_START_MS,
  });
  assert.equal(probe.checkAndRecord(c1), false);
  assert.equal(probe.checkAndRecord(c1), true);
  assert.equal(probe.checkAndRecord(c2), false);
  assert.equal(probe.checkAndRecord(c3), false);
  assert.equal(probe.checkAndRecord(c4), false);
  assert.deepEqual(probe.stats(), dedupeCapacityStatsAfterEviction);
  assert.equal(probe.checkAndRecord(c1), false);
  assert.deepEqual(probe.stats(), dedupeCapacityStatsFinal);
  assert.throws(
    () => new SettlementEventDedupe({ maxEntries: 0 }),
    new RegExp(
      DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      ),
    ),
  );
  // The segment follows the dedupe clear segment and
  // precedes the closing onError segment; it prints its
  // lines verbatim, and its rejection line is the
  // segment's last line.
  const capacityAt = text.indexOf(
    "Dedupe capacity eviction (SettlementEventDedupe maxEntries — bounded memory at the receiver):",
  );
  assert.ok(
    capacityAt >
      text.indexOf(
        "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
      ),
    "dedupe capacity segment must follow the dedupe clear segment",
  );
  for (const line of [
    `  dedupe (fixed clock ${DEMO_WEBHOOK_AT}, TTL ${DEMO_DEDUPE_TTL_MS} ms, maxEntries 3): eventId ${c1} — checkAndRecord: false (new event), again: true (duplicate); eventIds ${c2}, ${c3} — checkAndRecord: false, false (new events; the store is now full at 3)`,
    `  eventId ${c4} — checkAndRecord: false (new event; capacity exceeded, oldest entry ${c1} evicted by LRU); stats: size 3, hits 1, misses 4, evictions 1`,
    `  evicted eventId ${c1} seen again — checkAndRecord: false (new event again — the eviction reopened its dedupe window, the next oldest entry ${c2} evicted in turn); stats: size 3, hits 1, misses 5, evictions 2 (bounded memory, visible in the counters)`,
    `  invalid capacity rejected: new SettlementEventDedupe({ maxEntries: 0 }) throws "${DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR}"`,
  ]) {
    assert.ok(text.includes(line), `missing dedupe capacity line: ${line}`);
  }
  const capacitySegment = lines.slice(
    lines.indexOf(
      "Dedupe capacity eviction (SettlementEventDedupe maxEntries — bounded memory at the receiver):",
    ),
    lines.indexOf(
      "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
    ) - 1,
  );
  assert.equal(
    capacitySegment[capacitySegment.length - 1],
    `  invalid capacity rejected: new SettlementEventDedupe({ maxEntries: 0 }) throws "${DEMO_DEDUPE_CAPACITY_INVALID_MAX_ENTRIES_ERROR}"`,
  );
});

test("demo dedupe capacity segment is deterministic: two runs print byte-identical capacity lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Dedupe capacity eviction (SettlementEventDedupe maxEntries — bounded memory at the receiver):",
      ),
      ls.indexOf(
        "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the record line + the eviction line + the
  // re-record line + the rejection line; every value is
  // derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.dedupeCapacityVerdicts, b.dedupeCapacityVerdicts);
  assert.deepEqual(
    a.dedupeCapacityStatsAfterEviction,
    b.dedupeCapacityStatsAfterEviction,
  );
  assert.equal(a.dedupeCapacityEvictedRerecord, b.dedupeCapacityEvictedRerecord);
  assert.deepEqual(a.dedupeCapacityStatsFinal, b.dedupeCapacityStatsFinal);
  assert.equal(
    a.dedupeCapacityInvalidMaxEntriesError,
    b.dedupeCapacityInvalidMaxEntriesError,
  );
});

test("demo shows subscribe onError routing: a throwing listener's errors reach onError with dispatch context, a throwing onError is swallowed, and a non-function onError is rejected", async () => {
  const {
    onErrorEscrow,
    onErrorReports,
    onErrorProbeEscrow,
    onErrorProbeState,
    onErrorInvalidError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from the
  // documented subscribe() semantics in src/stateMachine.ts,
  // never derived by calling subscribe() to produce them.
  // test/subscribe.test.ts pins the same shapes
  // independently (the caught error reaches onError with
  // context {event: "FUND", from: "CREATED", to: "FUNDED"},
  // a throwing onError still lets dispatch complete, and
  // onError: "x" throws /invalid subscribe: onError/).
  assert.equal(onErrorEscrow.id, DEMO_ONERROR_ESCROW_ID);
  assert.equal(onErrorEscrow.state, "VERIFIED");
  assert.equal(onErrorEscrow.history.length, 3);
  assert.deepEqual(
    onErrorReports,
    DEMO_ONERROR_EXPECTED_REPORTS.map((r) => ({ ...r })),
  );
  assert.deepEqual(DEMO_ONERROR_EXPECTED_REPORTS, [
    {
      message: DEMO_ONERROR_LISTENER_ERROR,
      event: "FUND",
      from: "CREATED",
      to: "FUNDED",
    },
    {
      message: DEMO_ONERROR_LISTENER_ERROR,
      event: "SUBMIT_MILESTONE",
      from: "FUNDED",
      to: "MILESTONE_SUBMITTED",
    },
    {
      message: DEMO_ONERROR_LISTENER_ERROR,
      event: "VERIFY_PASS",
      from: "MILESTONE_SUBMITTED",
      to: "VERIFIED",
    },
  ]);
  // Every report's context equals the audit entry with the
  // same position: the routing never mislabels a dispatch.
  for (const [i, report] of onErrorReports.entries()) {
    const entry = onErrorEscrow.history[i];
    assert.equal(report.event, entry!.event);
    assert.equal(report.from, entry!.from);
    assert.equal(report.to, entry!.to);
  }
  assert.equal(onErrorProbeEscrow.id, DEMO_ONERROR_PROBE_ESCROW_ID);
  assert.equal(onErrorProbeState, "FUNDED");
  assert.equal(onErrorProbeEscrow.state, "FUNDED");
  assert.equal(onErrorProbeEscrow.history.length, 1);
  assert.equal(onErrorInvalidError, DEMO_ONERROR_INVALID_ERROR);
  assert.equal(
    DEMO_ONERROR_INVALID_ERROR,
    "invalid subscribe: onError must be a function, got string",
  );
  assert.equal(onErrorEscrow.listenerCount, 1);
  // Independent cross-check: a fresh escrow through the
  // library entry points reproduces the same shape — the
  // demo segment is not self-certifying.
  const probe = new Escrow("demo-onerror-probe");
  const probeReports: Array<{
    message: string;
    event: string;
    from: string;
    to: string;
  }> = [];
  const boom = new Error(DEMO_ONERROR_LISTENER_ERROR);
  probe.subscribe(
    () => {
      throw boom;
    },
    {
      onError: (err, ctx) => {
        assert.equal(err, boom);
        probeReports.push({
          message: err instanceof Error ? err.message : String(err),
          event: ctx.event,
          from: ctx.from,
          to: ctx.to,
        });
      },
    },
  );
  probe.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_ONERROR_FUND_AT,
  });
  probe.dispatch(
    "SUBMIT_MILESTONE",
    "Deliverable URLs + IPFS metadata hash",
    undefined,
    { actor: "creator", at: DEMO_ONERROR_SUBMIT_AT },
  );
  probe.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, {
    actor: "oracle",
    at: DEMO_ONERROR_VERIFY_AT,
    evidence: DEMO_ONERROR_VERIFY_EVIDENCE,
  });
  assert.deepEqual(probeReports, onErrorReports);
  assert.equal(probe.state, "VERIFIED");
  assert.throws(
    () => probe.subscribe(() => {}, { onError: "x" as never }),
    new RegExp(
      DEMO_ONERROR_INVALID_ERROR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    ),
  );
  assert.equal(probe.listenerCount, 1);
  // The segment follows the dedupe clear segment and
  // precedes the closing quorum revoke segment; it prints
  // its lines verbatim, and its rejection line is the
  // segment's last line.
  const onErrorAt = text.indexOf(
    "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
  );
  assert.ok(
    onErrorAt >
      text.indexOf(
        "Dedupe clear reset (SettlementEventDedupe.clear() — explicit window reset):",
      ),
    "onError segment must follow the dedupe clear segment",
  );
  for (const line of [
    `  escrow ${DEMO_ONERROR_ESCROW_ID}: 1 throwing listener + 1 collecting onError — 3 fixed dispatches (FUND, SUBMIT_MILESTONE, VERIFY_PASS) all succeeded: state VERIFIED, 3 history entries (a throwing listener never breaks dispatch or the audit trail)`,
    `  onError received: 3 report(s) — first: "${DEMO_ONERROR_LISTENER_ERROR}" on FUND CREATED -> FUNDED (the error travels with its dispatch context)`,
    "  all contexts: FUND CREATED -> FUNDED; SUBMIT_MILESTONE FUNDED -> MILESTONE_SUBMITTED; VERIFY_PASS MILESTONE_SUBMITTED -> VERIFIED",
    `  probe escrow ${DEMO_ONERROR_PROBE_ESCROW_ID}: an onError that itself throws is swallowed too — dispatch FUND still returned FUNDED (1 history entry)`,
    `  non-function onError rejected at subscribe time: "${DEMO_ONERROR_INVALID_ERROR}" — nothing was registered (listenerCount still 1)`,
  ]) {
    assert.ok(text.includes(line), `missing onError line: ${line}`);
  }
  const onErrorSegment = lines.slice(
    lines.indexOf(
      "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
    ),
    lines.indexOf(
      "Quorum revoke (Quorum.revoke() — a signer changes their vote):",
    ) - 1,
  );
  assert.equal(
    onErrorSegment[onErrorSegment.length - 1],
    `  non-function onError rejected at subscribe time: "${DEMO_ONERROR_INVALID_ERROR}" — nothing was registered (listenerCount still 1)`,
  );
});

test("demo subscribe onError segment is deterministic: two runs print byte-identical routing lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
      ),
      ls.indexOf(
        "Quorum revoke (Quorum.revoke() — a signer changes their vote):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the escrow line + the received line + the
  // all-contexts line + the probe line + the rejection
  // line; every value is derived from the fixed fixtures
  // alone, so no normalization is needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.onErrorReports, b.onErrorReports);
  assert.equal(a.onErrorProbeState, b.onErrorProbeState);
  assert.equal(a.onErrorInvalidError, b.onErrorInvalidError);
});

test("demo shows quorum revoke: a revoked vote drops below threshold and a re-approval restores it with the re-voter last", async () => {
  const {
    quorumRevokeQuorum,
    quorumRevokeCountBefore,
    quorumRevokeHasQuorumBefore,
    quorumRevokeCountAfterRevoke,
    quorumRevokeHasQuorumAfterRevoke,
    quorumRevokeApprovalsAfterRevoke,
    quorumRevokeCountAfterReapprove,
    quorumRevokeHasQuorumAfterReapprove,
    quorumRevokeApprovalsAfterReapprove,
    quorumRevokeLogFinal,
    quorumRevokeUnknownError,
    quorumRevokeNotApprovedError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");
  // Hand-pinned expectations — written from the documented
  // revoke() semantics in src/quorum.ts and cross-checked
  // against test/revoke.test.ts, never derived by calling
  // the demo segment itself.
  assert.equal(quorumRevokeCountBefore, 2);
  assert.equal(quorumRevokeHasQuorumBefore, true);
  assert.equal(quorumRevokeCountAfterRevoke, 1);
  assert.equal(quorumRevokeHasQuorumAfterRevoke, false);
  assert.deepEqual(quorumRevokeApprovalsAfterRevoke, [DEMO_QUORUM_SIGNERS[1]]);
  assert.deepEqual(DEMO_REVOKE_LOG_AFTER_REVOKE, [
    { signerId: "arb-2", at: "2026-03-17T09:01:00.000Z" },
  ]);
  assert.equal(quorumRevokeCountAfterReapprove, 2);
  assert.equal(quorumRevokeHasQuorumAfterReapprove, true);
  assert.deepEqual(quorumRevokeApprovalsAfterReapprove, [
    DEMO_QUORUM_SIGNERS[1],
    DEMO_QUORUM_SIGNERS[0],
  ]);
  assert.deepEqual(quorumRevokeLogFinal, DEMO_REVOKE_LOG_FINAL);
  assert.deepEqual(DEMO_REVOKE_LOG_FINAL, [
    { signerId: "arb-2", at: "2026-03-17T09:01:00.000Z" },
    { signerId: "arb-1", at: "2026-03-17T09:02:00.000Z" },
  ]);
  assert.equal(quorumRevokeUnknownError, DEMO_REVOKE_UNKNOWN_ERROR);
  assert.equal(DEMO_REVOKE_UNKNOWN_ERROR, 'unknown quorum signer: "mallory"');
  assert.equal(quorumRevokeNotApprovedError, DEMO_REVOKE_NOT_APPROVED_ERROR);
  assert.equal(
    DEMO_REVOKE_NOT_APPROVED_ERROR,
    'cannot revoke: signer "arb-3" has not approved',
  );
  assert.equal(quorumRevokeQuorum.approvalCount(), 2);
  assert.equal(quorumRevokeQuorum.hasQuorum(), true);
  assert.deepEqual(quorumRevokeQuorum.approvals(), [
    DEMO_QUORUM_SIGNERS[1],
    DEMO_QUORUM_SIGNERS[0],
  ]);
  // Independent cross-check: a fresh quorum through the
  // library entry points reproduces the same cycle — the
  // demo segment is not self-certifying.
  let probeNowMs = Date.parse(DEMO_REVOKE_FIRST_AT);
  const probe = createQuorum({
    threshold: DEMO_QUORUM_THRESHOLD,
    signers: [...DEMO_QUORUM_SIGNERS],
    now: () => probeNowMs,
  });
  probe.approve(DEMO_QUORUM_SIGNERS[0]);
  probeNowMs = Date.parse(DEMO_REVOKE_SECOND_AT);
  probe.approve(DEMO_QUORUM_SIGNERS[1]);
  assert.equal(probe.approvalCount(), quorumRevokeCountBefore);
  probe.revoke(DEMO_QUORUM_SIGNERS[0]);
  assert.equal(probe.approvalCount(), quorumRevokeCountAfterRevoke);
  assert.equal(probe.hasQuorum(), false);
  assert.deepEqual(probe.approvalLog(), DEMO_REVOKE_LOG_AFTER_REVOKE);
  probeNowMs = Date.parse(DEMO_REVOKE_REAPPROVE_AT);
  probe.approve(DEMO_QUORUM_SIGNERS[0]);
  assert.deepEqual(probe.approvals(), quorumRevokeApprovalsAfterReapprove);
  assert.deepEqual(probe.approvalLog(), quorumRevokeLogFinal);
  assert.throws(
    () => probe.revoke(DEMO_REVOKE_UNKNOWN_SIGNER),
    new Error(DEMO_REVOKE_UNKNOWN_ERROR),
  );
  assert.throws(
    () => probe.revoke(DEMO_QUORUM_SIGNERS[2]),
    new Error(DEMO_REVOKE_NOT_APPROVED_ERROR),
  );
  assert.equal(probe.approvalCount(), 2);
  // The segment follows the onError segment and prints
  // its lines verbatim; the AbortSignal segment follows
  // it (and the expectedSeq, verifyEvidence,
  // auditKey, and timeout segments close the demo
  // after that).
  const revokeAt = text.indexOf(
    "Quorum revoke (Quorum.revoke() — a signer changes their vote):",
  );
  assert.ok(
    revokeAt >
      text.indexOf(
        "Subscribe onError error routing (Escrow.subscribe(listener, { onError }) on a branch escrow):",
      ),
    "quorum revoke segment must follow the onError segment",
  );
  for (const line of [
    `  quorum (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}): approvals at ${DEMO_REVOKE_FIRST_AT} (${DEMO_QUORUM_SIGNERS[0]}) and ${DEMO_REVOKE_SECOND_AT} (${DEMO_QUORUM_SIGNERS[1]}) — approvalCount 2, hasQuorum: true`,
    `  revoke ${DEMO_QUORUM_SIGNERS[0]}: approvalCount 1, hasQuorum: false — approvals now [${DEMO_QUORUM_SIGNERS[1]}], approvalLog keeps 1 entry (revoke removes the signer's entries; expiry never does)`,
    `  re-approve ${DEMO_QUORUM_SIGNERS[0]} at ${DEMO_REVOKE_REAPPROVE_AT}: approvalCount 2, hasQuorum: true — approvals [${DEMO_QUORUM_SIGNERS[1]}, ${DEMO_QUORUM_SIGNERS[0]}] (the re-voter sorts last, by latest approval)`,
    `  revoke unknown signer "${DEMO_REVOKE_UNKNOWN_SIGNER}" rejected: "${DEMO_REVOKE_UNKNOWN_ERROR}"`,
    `  revoke ${DEMO_QUORUM_SIGNERS[2]} (never approved) rejected: "${DEMO_REVOKE_NOT_APPROVED_ERROR}" — both failed revokes leave the quorum untouched (approvalCount still 2, hasQuorum: true)`,
  ]) {
    assert.ok(text.includes(line), `missing quorum revoke line: ${line}`);
  }
  const abortAt = text.indexOf(
    "Webhook delivery abort (deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network):",
  );
  assert.ok(abortAt > revokeAt, "abort segment must follow the quorum revoke segment");
});

test("demo quorum revoke segment is deterministic: two runs print byte-identical revoke lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Quorum revoke (Quorum.revoke() — a signer changes their vote):",
      ),
      ls.indexOf(
        "Webhook delivery abort (deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the reached line + the revoke line + the
  // re-approve line + the two rejection lines; every value
  // is derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.quorumRevokeCountBefore, b.quorumRevokeCountBefore);
  assert.equal(a.quorumRevokeCountAfterRevoke, b.quorumRevokeCountAfterRevoke);
  assert.deepEqual(
    a.quorumRevokeApprovalsAfterReapprove,
    b.quorumRevokeApprovalsAfterReapprove,
  );
  assert.deepEqual(a.quorumRevokeLogFinal, b.quorumRevokeLogFinal);
  assert.equal(a.quorumRevokeUnknownError, b.quorumRevokeUnknownError);
  assert.equal(
    a.quorumRevokeNotApprovedError,
    b.quorumRevokeNotApprovedError,
  );
});

test("demo shows webhook delivery abort: a pre-aborted signal fetches zero times and an abort during backoff stops the retry", async () => {
  const {
    webhook,
    abortPreAbortedError,
    abortPreAbortedFetchCalls,
    abortDuringBackoffError,
    abortDuringBackoffFetchCalls,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written from the documented
  // deliverSettlementWebhook abort semantics in
  // src/webhooks.ts, never derived by calling the delivery
  // itself. test/webhookAbortSignal.test.ts pins the same
  // two shapes against the library directly.
  assert.equal(abortPreAbortedError, DEMO_ABORT_ERROR);
  assert.equal(abortPreAbortedFetchCalls, 0);
  assert.equal(abortDuringBackoffError, DEMO_ABORT_ERROR);
  assert.equal(abortDuringBackoffFetchCalls, 1);
  // Independent library-side probe: a pre-aborted signal
  // against a counting fetch rejects with the pinned error
  // and never fetches (the demo's own signed webhook is
  // the payload).
  let probeCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    probeCalls += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      deliverSettlementWebhook(DEMO_ABORT_PRE_URL, webhook, {
        signal: controller.signal,
      }),
      new Error(DEMO_ABORT_ERROR),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(probeCalls, 0);
  // The segment follows the quorum revoke segment and
  // prints its lines verbatim; the expectedSeq segment
  // follows it (and the verifyEvidence segment closes
  // the demo after that).
  const abortAt = text.indexOf(
    "Webhook delivery abort (deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network):",
  );
  assert.ok(
    abortAt >
      text.indexOf(
        "Quorum revoke (Quorum.revoke() — a signer changes their vote):",
      ),
    "abort segment must follow the quorum revoke segment",
  );
  for (const line of [
    `  pre-aborted signal: endpoint ${DEMO_ABORT_PRE_URL} — delivery throws "${DEMO_ABORT_ERROR}" before any request: fake fetch called 0 time(s), zero attempts made`,
    `  abort during backoff: endpoint ${DEMO_ABORT_BACKOFF_URL} — attempt 1 answered scripted 500, the caller aborts during the pinned ${DEMO_ABORT_BACKOFF_MS} ms backoff sleep: delivery rejects "${DEMO_ABORT_ERROR}", fake fetch called 1 time(s) — no retry fires and the wait never elapses`,
    "  an abort is a caller request to stop, never a retryable failure: neither shape retries, sleeps it off, or reports success",
  ]) {
    assert.ok(text.includes(line), `missing abort line: ${line}`);
  }
  const expectedSeqAt = text.indexOf(
    "Optimistic concurrency (dispatch expectedSeq guard on a branch escrow):",
  );
  assert.ok(
    expectedSeqAt > abortAt,
    "expectedSeq segment must follow the abort segment",
  );
  const verifyEvidenceAt = text.indexOf(
    "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
  );
  assert.ok(
    verifyEvidenceAt > expectedSeqAt,
    "verifyEvidence segment must follow the expectedSeq segment",
  );
});

test("demo webhook abort segment is deterministic: two runs print byte-identical abort lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Webhook delivery abort (deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network):",
      ),
      ls.indexOf(
        "Optimistic concurrency (dispatch expectedSeq guard on a branch escrow):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the pre-aborted line + the backoff line + the
  // summary line; every value is derived from the fixed
  // fixtures alone, so no normalization is needed.
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.abortPreAbortedError, b.abortPreAbortedError);
  assert.equal(a.abortPreAbortedFetchCalls, b.abortPreAbortedFetchCalls);
  assert.equal(a.abortDuringBackoffError, b.abortDuringBackoffError);
  assert.equal(a.abortDuringBackoffFetchCalls, b.abortDuringBackoffFetchCalls);
});

test("demo shows dispatch expectedSeq optimistic concurrency: matching pins advance one entry each, a stale pin conflicts without touching the escrow, invalid pins throw, and an unguarded dispatch is unchanged", async () => {
  const {
    expectedSeqEscrow,
    expectedSeqFundState,
    expectedSeqSeqAfterFund,
    expectedSeqSubmitState,
    expectedSeqSeqAfterSubmit,
    expectedSeqStaleError,
    expectedSeqStateAfterStale,
    expectedSeqHistoryLengthAfterStale,
    expectedSeqInvalidNegativeError,
    expectedSeqInvalidFractionError,
    expectedSeqUnguardedState,
    expectedSeqFinalHistoryLength,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the pinned errors are the
  // exact strings src/stateMachine.ts throws for a seq-1
  // pin at seq 2 and for the two invalid pin shapes.
  assert.equal(
    DEMO_EXPECTED_SEQ_STALE_ERROR,
    "dispatch conflict: expected seq 1 but escrow is at seq 2",
  );
  assert.equal(
    DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR,
    "invalid dispatch options: expectedSeq must be a non-negative integer, got -1",
  );
  assert.equal(
    DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR,
    "invalid dispatch options: expectedSeq must be a non-negative integer, got 1.5",
  );

  // The four shapes: matching pins advance exactly one
  // entry each, the stale pin conflicts and changes
  // nothing, both invalid pins throw their pinned
  // validation errors, and the unguarded dispatch keeps
  // the pre-guard behavior.
  assert.equal(expectedSeqFundState, "FUNDED");
  assert.equal(expectedSeqSeqAfterFund, 1);
  assert.equal(expectedSeqSubmitState, "MILESTONE_SUBMITTED");
  assert.equal(expectedSeqSeqAfterSubmit, 2);
  assert.equal(expectedSeqStaleError, DEMO_EXPECTED_SEQ_STALE_ERROR);
  assert.equal(expectedSeqStateAfterStale, "MILESTONE_SUBMITTED");
  assert.equal(expectedSeqHistoryLengthAfterStale, 2);
  assert.equal(
    expectedSeqInvalidNegativeError,
    DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR,
  );
  assert.equal(
    expectedSeqInvalidFractionError,
    DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR,
  );
  assert.equal(expectedSeqUnguardedState, "VERIFIED");
  assert.equal(expectedSeqFinalHistoryLength, 3);
  assert.equal(expectedSeqEscrow.id, DEMO_EXPECTED_SEQ_ESCROW_ID);
  assert.equal(expectedSeqEscrow.state, "VERIFIED");
  assert.deepEqual(
    expectedSeqEscrow.history.map((e) => [e.seq, e.event, e.at]),
    [
      [1, "FUND", DEMO_EXPECTED_SEQ_FUND_AT],
      [2, "SUBMIT_MILESTONE", DEMO_EXPECTED_SEQ_SUBMIT_AT],
      [3, "VERIFY_PASS", DEMO_EXPECTED_SEQ_VERIFY_AT],
    ],
  );
  assert.equal(
    expectedSeqEscrow.history[2]!.evidence,
    DEMO_EXPECTED_SEQ_VERIFY_EVIDENCE,
  );

  // Independent re-verification: a fresh escrow driven
  // by hand through the same shapes agrees — a matching
  // pin advances, the stale pin throws the pinned
  // conflict, both invalid pins throw, and the
  // unguarded dispatch still lands.
  const probe = new Escrow("probe-expected-seq-demo");
  assert.equal(
    probe.dispatch("FUND", undefined, 100, { expectedSeq: 0 }),
    "FUNDED",
  );
  assert.throws(
    () => probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, { expectedSeq: 0 }),
    new Error("dispatch conflict: expected seq 0 but escrow is at seq 1"),
  );
  assert.equal(probe.state, "FUNDED");
  assert.equal(probe.history.length, 1);
  assert.throws(
    () => probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, { expectedSeq: -1 }),
    new Error(DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR),
  );
  assert.throws(
    () => probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, { expectedSeq: 1.5 }),
    new Error(DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR),
  );
  assert.equal(
    probe.dispatch("SUBMIT_MILESTONE", undefined, undefined, { expectedSeq: 1 }),
    "MILESTONE_SUBMITTED",
  );
  assert.equal(probe.dispatch("VERIFY_PASS"), "VERIFIED");
  assert.equal(probe.history.length, 3);

  // The segment follows the abort segment and prints
  // its lines verbatim; the verifyEvidence, auditKey,
  // and timeout segments follow it.
  const abortAt = text.indexOf(
    "Webhook delivery abort (deliverSettlementWebhook with an AbortSignal, scripted fake fetch, zero network):",
  );
  const expectedSeqAt = text.indexOf(
    "Optimistic concurrency (dispatch expectedSeq guard on a branch escrow):",
  );
  assert.ok(
    expectedSeqAt > abortAt,
    "expectedSeq segment must follow the abort segment",
  );
  for (const line of [
    `  escrow ${DEMO_EXPECTED_SEQ_ESCROW_ID}: FUND with expectedSeq 0 (the empty history): -> FUNDED, seq 0 -> 1 (a matching guard advances exactly one entry)`,
    `  SUBMIT_MILESTONE with expectedSeq 1: -> MILESTONE_SUBMITTED, seq 1 -> 2 (the fresh pin matches again)`,
    `  VERIFY_PASS retried with stale expectedSeq 1 (a second writer still holding the seq-1 snapshot): throws "${DEMO_EXPECTED_SEQ_STALE_ERROR}" — state stays MILESTONE_SUBMITTED, history stays 2 entries (nothing appended, nothing overwritten)`,
    `  VERIFY_PASS with expectedSeq -1: throws "${DEMO_EXPECTED_SEQ_INVALID_NEGATIVE_ERROR}" (a caller configuration error, checked before the transition)`,
    `  VERIFY_PASS with expectedSeq 1.5: throws "${DEMO_EXPECTED_SEQ_INVALID_FRACTION_ERROR}" (a non-integer pin is rejected the same way)`,
    `  VERIFY_PASS without expectedSeq: -> VERIFIED, seq 2 -> 3 (omitting the guard preserves the pre-guard behavior)`,
  ]) {
    assert.ok(text.includes(line), `missing expectedSeq line: ${line}`);
  }
  const verifyEvidenceAt = text.indexOf(
    "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
  );
  assert.ok(
    verifyEvidenceAt > expectedSeqAt,
    "verifyEvidence segment must follow the expectedSeq segment",
  );
});

test("demo expectedSeq segment is deterministic: two runs print byte-identical expectedSeq lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Optimistic concurrency (dispatch expectedSeq guard on a branch escrow):",
      ),
      ls.indexOf(
        "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the two matching-pin lines + the stale
  // line + the two invalid-pin lines + the unguarded
  // line; every value is derived from the fixed
  // fixtures alone, so no normalization is needed.
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.expectedSeqStaleError, b.expectedSeqStaleError);
  assert.equal(
    a.expectedSeqInvalidNegativeError,
    b.expectedSeqInvalidNegativeError,
  );
  assert.equal(
    a.expectedSeqInvalidFractionError,
    b.expectedSeqInvalidFractionError,
  );
  assert.equal(a.expectedSeqFinalHistoryLength, b.expectedSeqFinalHistoryLength);
});

test("demo shows requireVerifyEvidence gate: an evidence-free VERIFY_PASS is refused without touching the strict escrow, the same dispatch with evidence passes and records it, and a default escrow is unchanged", async () => {
  const {
    verifyEvidenceEscrow,
    verifyEvidenceError,
    verifyEvidenceStateAfterReject,
    verifyEvidenceHistoryLengthAfterReject,
    verifyEvidenceVerifiedState,
    verifyEvidenceRecordedEvidence,
    verifyEvidenceDefaultEscrow,
    verifyEvidenceDefaultState,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the pinned error is the
  // exact string src/stateMachine.ts throws when the
  // gate is on and no evidence reference is given.
  assert.equal(
    DEMO_VERIFY_EVIDENCE_ERROR,
    'verify evidence required: dispatch("VERIFY_PASS") requires a non-empty evidence reference when requireVerifyEvidence is enabled',
  );

  // The three shapes: the evidence-free dispatch is
  // refused and changes nothing, the same dispatch
  // with evidence succeeds and records the reference
  // verbatim, and the default escrow (flag off) keeps
  // the pre-gate behavior.
  assert.equal(verifyEvidenceError, DEMO_VERIFY_EVIDENCE_ERROR);
  assert.equal(verifyEvidenceStateAfterReject, "MILESTONE_SUBMITTED");
  assert.equal(verifyEvidenceHistoryLengthAfterReject, 2);
  assert.equal(verifyEvidenceVerifiedState, "VERIFIED");
  assert.equal(verifyEvidenceRecordedEvidence, DEMO_VERIFY_EVIDENCE_REF);
  assert.equal(verifyEvidenceEscrow.id, DEMO_VERIFY_EVIDENCE_ESCROW_ID);
  assert.equal(verifyEvidenceEscrow.state, "VERIFIED");
  assert.deepEqual(
    verifyEvidenceEscrow.history.map((e) => [e.seq, e.event, e.at]),
    [
      [1, "FUND", DEMO_VERIFY_EVIDENCE_FUND_AT],
      [2, "SUBMIT_MILESTONE", DEMO_VERIFY_EVIDENCE_SUBMIT_AT],
      [3, "VERIFY_PASS", DEMO_VERIFY_EVIDENCE_VERIFY_AT],
    ],
  );
  assert.equal(
    verifyEvidenceEscrow.history[2]!.evidence,
    DEMO_VERIFY_EVIDENCE_REF,
  );
  assert.equal(verifyEvidenceDefaultState, "VERIFIED");
  assert.equal(
    verifyEvidenceDefaultEscrow.id,
    DEMO_VERIFY_EVIDENCE_DEFAULT_ESCROW_ID,
  );
  assert.equal(verifyEvidenceDefaultEscrow.state, "VERIFIED");
  assert.equal(verifyEvidenceDefaultEscrow.history.length, 3);
  assert.ok(
    !("evidence" in verifyEvidenceDefaultEscrow.history[2]!),
    "default escrow VERIFY_PASS entry must carry no evidence field",
  );

  // Independent re-verification: fresh escrows driven
  // by hand through the same shapes agree — the strict
  // escrow refuses without evidence (state and history
  // untouched), accepts with evidence, and a default
  // escrow accepts without evidence.
  const probeStrict = new Escrow("probe-verify-evidence-demo", {
    requireVerifyEvidence: true,
  });
  probeStrict.dispatch("FUND", undefined, 100);
  probeStrict.dispatch("SUBMIT_MILESTONE");
  assert.throws(
    () => probeStrict.dispatch("VERIFY_PASS"),
    new Error(DEMO_VERIFY_EVIDENCE_ERROR),
  );
  assert.equal(probeStrict.state, "MILESTONE_SUBMITTED");
  assert.equal(probeStrict.history.length, 2);
  assert.equal(
    probeStrict.dispatch("VERIFY_PASS", undefined, undefined, {
      evidence: "probe-evidence-ref",
    }),
    "VERIFIED",
  );
  assert.equal(probeStrict.history[2]!.evidence, "probe-evidence-ref");
  const probeDefault = new Escrow("probe-verify-evidence-default-demo");
  probeDefault.dispatch("FUND", undefined, 100);
  probeDefault.dispatch("SUBMIT_MILESTONE");
  assert.equal(probeDefault.dispatch("VERIFY_PASS"), "VERIFIED");
  assert.ok(!("evidence" in probeDefault.history[2]!));

  // The segment follows the expectedSeq segment and
  // prints its lines verbatim; the auditKey and
  // timeout segments follow it.
  const expectedSeqAt = text.indexOf(
    "Optimistic concurrency (dispatch expectedSeq guard on a branch escrow):",
  );
  const verifyEvidenceAt = text.indexOf(
    "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
  );
  assert.ok(
    verifyEvidenceAt > expectedSeqAt,
    "verifyEvidence segment must follow the expectedSeq segment",
  );
  for (const line of [
    `  escrow ${DEMO_VERIFY_EVIDENCE_ESCROW_ID} (requireVerifyEvidence: true): FUND 10630 -> FUNDED, SUBMIT_MILESTONE -> MILESTONE_SUBMITTED on fixed timestamps (the gate is armed)`,
    `  VERIFY_PASS without evidence: throws "${DEMO_VERIFY_EVIDENCE_ERROR}" — state stays MILESTONE_SUBMITTED, history stays 2 entries (nothing appended)`,
    `  VERIFY_PASS with evidence "${DEMO_VERIFY_EVIDENCE_REF}": -> VERIFIED, evidence recorded verbatim on the audit entry (the library records the caller's reference; it does not verify the oracle or proof itself)`,
    `  escrow ${DEMO_VERIFY_EVIDENCE_DEFAULT_ESCROW_ID} (default, flag off): VERIFY_PASS without evidence -> VERIFIED (omitting the flag preserves the pre-gate behavior)`,
  ]) {
    assert.ok(text.includes(line), `missing verifyEvidence line: ${line}`);
  }
  const auditKeyAt = text.indexOf(
    "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
  );
  assert.ok(
    auditKeyAt > verifyEvidenceAt,
    "auditKey segment must follow the verifyEvidence segment",
  );
});

test("demo verifyEvidence segment is deterministic: two runs print byte-identical verifyEvidence lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
      ),
      ls.indexOf(
        "Settlement and refund reference gates (EscrowOptions.requireSettlementRef / requireRefundRef on branch escrows):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the armed line + the refusal line + the
  // evidence line + the default line; every value is
  // derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.verifyEvidenceError, b.verifyEvidenceError);
  assert.equal(
    a.verifyEvidenceRecordedEvidence,
    b.verifyEvidenceRecordedEvidence,
  );
  assert.equal(
    a.verifyEvidenceHistoryLengthAfterReject,
    b.verifyEvidenceHistoryLengthAfterReject,
  );
});

test("demo shows requireSettlementRef / requireRefundRef gates: a reference-free RELEASE / ARBITRATE_REFUND is refused without touching the strict escrow, a snapshot restore keeps the gate, the same dispatch with a reference passes and records it, and a default escrow is unchanged", async () => {
  const {
    settlementRefGateEscrow,
    settlementRefGateError,
    settlementRefGateStateAfterReject,
    settlementRefGateHistoryLengthAfterReject,
    settlementRefGateReleasedState,
    settlementRefGateRecordedRef,
    settlementRefGateRestoredEscrow,
    settlementRefGateRestoredError,
    settlementRefGateRestoredReleasedState,
    settlementRefGateRestoredRecordedRef,
    settlementRefGateDefaultEscrow,
    settlementRefGateDefaultState,
    refundRefGateEscrow,
    refundRefGateError,
    refundRefGateStateAfterReject,
    refundRefGateHistoryLengthAfterReject,
    refundRefGateRefundedState,
    refundRefGateRecordedRef,
    refundRefGateRestoredEscrow,
    refundRefGateRestoredError,
    refundRefGateRestoredRefundedState,
    refundRefGateRestoredRecordedRef,
    refundRefGateDefaultEscrow,
    refundRefGateDefaultState,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the pinned errors are
  // the exact strings src/stateMachine.ts throws when
  // each gate is on and no reference is given.
  assert.equal(
    DEMO_SETTLEMENT_REF_GATE_ERROR,
    "settlement reference required: RELEASE must carry a non-empty settlementRef when requireSettlementRef is enabled",
  );
  assert.equal(
    DEMO_REFUND_REF_GATE_ERROR,
    "refund reference required: ARBITRATE_REFUND must carry a non-empty refundRef when requireRefundRef is enabled",
  );

  // Settlement side: the reference-free RELEASE is
  // refused and changes nothing, a snapshot restore
  // keeps refusing it and then releases with the
  // reference, the original releases with the same
  // reference, and the default escrow (flag off) keeps
  // the pre-gate behavior.
  assert.equal(settlementRefGateError, DEMO_SETTLEMENT_REF_GATE_ERROR);
  assert.equal(settlementRefGateStateAfterReject, "VERIFIED");
  assert.equal(settlementRefGateHistoryLengthAfterReject, 3);
  assert.equal(settlementRefGateReleasedState, "RELEASED");
  assert.equal(settlementRefGateRecordedRef, DEMO_SETTLEMENT_REF_GATE_REF);
  assert.equal(settlementRefGateEscrow.id, DEMO_SETTLEMENT_REF_GATE_ESCROW_ID);
  assert.equal(settlementRefGateEscrow.state, "RELEASED");
  assert.deepEqual(
    settlementRefGateEscrow.history.map((e) => [e.seq, e.event, e.at]),
    [
      [1, "FUND", DEMO_SETTLEMENT_REF_GATE_FUND_AT],
      [2, "SUBMIT_MILESTONE", DEMO_SETTLEMENT_REF_GATE_SUBMIT_AT],
      [3, "VERIFY_PASS", DEMO_SETTLEMENT_REF_GATE_VERIFY_AT],
      [4, "RELEASE", DEMO_SETTLEMENT_REF_GATE_RELEASE_AT],
    ],
  );
  assert.equal(
    settlementRefGateEscrow.history[3]!.settlementRef,
    DEMO_SETTLEMENT_REF_GATE_REF,
  );
  assert.equal(
    settlementRefGateRestoredError,
    DEMO_SETTLEMENT_REF_GATE_ERROR,
  );
  assert.equal(settlementRefGateRestoredReleasedState, "RELEASED");
  assert.equal(
    settlementRefGateRestoredRecordedRef,
    DEMO_SETTLEMENT_REF_GATE_REF,
  );
  assert.equal(
    settlementRefGateRestoredEscrow.id,
    DEMO_SETTLEMENT_REF_GATE_ESCROW_ID,
  );
  assert.equal(settlementRefGateRestoredEscrow.state, "RELEASED");
  assert.equal(settlementRefGateRestoredEscrow.history.length, 4);
  assert.equal(
    settlementRefGateRestoredEscrow.history[3]!.settlementRef,
    DEMO_SETTLEMENT_REF_GATE_REF,
  );
  assert.equal(
    settlementRefGateRestoredEscrow.toJSON().requireSettlementRef,
    true,
  );
  assert.equal(settlementRefGateDefaultState, "RELEASED");
  assert.equal(
    settlementRefGateDefaultEscrow.id,
    DEMO_SETTLEMENT_REF_GATE_DEFAULT_ESCROW_ID,
  );
  assert.equal(settlementRefGateDefaultEscrow.state, "RELEASED");
  assert.equal(settlementRefGateDefaultEscrow.history.length, 4);
  assert.ok(
    !("settlementRef" in settlementRefGateDefaultEscrow.history[3]!),
    "default escrow RELEASE entry must carry no settlementRef field",
  );

  // Refund side: the same four shapes for
  // ARBITRATE_REFUND under the refund gate.
  assert.equal(refundRefGateError, DEMO_REFUND_REF_GATE_ERROR);
  assert.equal(refundRefGateStateAfterReject, "DISPUTED");
  assert.equal(refundRefGateHistoryLengthAfterReject, 2);
  assert.equal(refundRefGateRefundedState, "REFUNDED");
  assert.equal(refundRefGateRecordedRef, DEMO_REFUND_REF_GATE_REF);
  assert.equal(refundRefGateEscrow.id, DEMO_REFUND_REF_GATE_ESCROW_ID);
  assert.equal(refundRefGateEscrow.state, "REFUNDED");
  assert.deepEqual(
    refundRefGateEscrow.history.map((e) => [e.seq, e.event, e.at]),
    [
      [1, "FUND", DEMO_REFUND_REF_GATE_FUND_AT],
      [2, "DISPUTE", DEMO_REFUND_REF_GATE_DISPUTE_AT],
      [3, "ARBITRATE_REFUND", DEMO_REFUND_REF_GATE_REFUND_AT],
    ],
  );
  assert.equal(
    refundRefGateEscrow.history[2]!.refundRef,
    DEMO_REFUND_REF_GATE_REF,
  );
  assert.equal(refundRefGateRestoredError, DEMO_REFUND_REF_GATE_ERROR);
  assert.equal(refundRefGateRestoredRefundedState, "REFUNDED");
  assert.equal(
    refundRefGateRestoredRecordedRef,
    DEMO_REFUND_REF_GATE_REF,
  );
  assert.equal(
    refundRefGateRestoredEscrow.id,
    DEMO_REFUND_REF_GATE_ESCROW_ID,
  );
  assert.equal(refundRefGateRestoredEscrow.state, "REFUNDED");
  assert.equal(refundRefGateRestoredEscrow.history.length, 3);
  assert.equal(
    refundRefGateRestoredEscrow.history[2]!.refundRef,
    DEMO_REFUND_REF_GATE_REF,
  );
  assert.equal(
    refundRefGateRestoredEscrow.toJSON().requireRefundRef,
    true,
  );
  assert.equal(refundRefGateDefaultState, "REFUNDED");
  assert.equal(
    refundRefGateDefaultEscrow.id,
    DEMO_REFUND_REF_GATE_DEFAULT_ESCROW_ID,
  );
  assert.equal(refundRefGateDefaultEscrow.state, "REFUNDED");
  assert.equal(refundRefGateDefaultEscrow.history.length, 3);
  assert.ok(
    !("refundRef" in refundRefGateDefaultEscrow.history[2]!),
    "default escrow ARBITRATE_REFUND entry must carry no refundRef field",
  );

  // Independent re-verification: fresh escrows driven
  // by hand through the same shapes agree — each strict
  // escrow refuses without its reference (state and
  // history untouched), accepts with it, a snapshot
  // restore keeps the gate, and a default escrow accepts
  // without a reference.
  const probeSettlement = new Escrow("probe-settlement-ref-demo", {
    requireSettlementRef: true,
  });
  probeSettlement.dispatch("FUND", undefined, 100);
  probeSettlement.dispatch("SUBMIT_MILESTONE");
  probeSettlement.dispatch("VERIFY_PASS", undefined, undefined, {
    evidence: "probe-evidence-ref",
  });
  assert.throws(
    () => probeSettlement.dispatch("RELEASE"),
    new Error(DEMO_SETTLEMENT_REF_GATE_ERROR),
  );
  assert.equal(probeSettlement.state, "VERIFIED");
  assert.equal(probeSettlement.history.length, 3);
  const probeSettlementRestored = Escrow.fromJSON(
    JSON.parse(JSON.stringify(probeSettlement.toJSON())),
  );
  assert.throws(
    () => probeSettlementRestored.dispatch("RELEASE"),
    new Error(DEMO_SETTLEMENT_REF_GATE_ERROR),
  );
  assert.equal(
    probeSettlementRestored.dispatch("RELEASE", undefined, undefined, {
      settlementRef: "probe-settlement-ref",
    }),
    "RELEASED",
  );
  assert.equal(
    probeSettlementRestored.history[3]!.settlementRef,
    "probe-settlement-ref",
  );
  assert.equal(
    probeSettlement.dispatch("RELEASE", undefined, undefined, {
      settlementRef: "probe-settlement-ref",
    }),
    "RELEASED",
  );
  assert.equal(probeSettlement.history[3]!.settlementRef, "probe-settlement-ref");
  const probeSettlementDefault = new Escrow("probe-settlement-default-demo");
  probeSettlementDefault.dispatch("FUND", undefined, 100);
  probeSettlementDefault.dispatch("SUBMIT_MILESTONE");
  probeSettlementDefault.dispatch("VERIFY_PASS");
  assert.equal(probeSettlementDefault.dispatch("RELEASE"), "RELEASED");
  assert.ok(!("settlementRef" in probeSettlementDefault.history[3]!));
  const probeRefund = new Escrow("probe-refund-ref-demo", {
    requireRefundRef: true,
  });
  probeRefund.dispatch("FUND", undefined, 100);
  probeRefund.dispatch("DISPUTE");
  assert.throws(
    () => probeRefund.dispatch("ARBITRATE_REFUND"),
    new Error(DEMO_REFUND_REF_GATE_ERROR),
  );
  assert.equal(probeRefund.state, "DISPUTED");
  assert.equal(probeRefund.history.length, 2);
  const probeRefundRestored = Escrow.fromJSON(
    JSON.parse(JSON.stringify(probeRefund.toJSON())),
  );
  assert.throws(
    () => probeRefundRestored.dispatch("ARBITRATE_REFUND"),
    new Error(DEMO_REFUND_REF_GATE_ERROR),
  );
  assert.equal(
    probeRefundRestored.dispatch("ARBITRATE_REFUND", undefined, undefined, {
      refundRef: "probe-refund-ref",
    }),
    "REFUNDED",
  );
  assert.equal(
    probeRefundRestored.history[2]!.refundRef,
    "probe-refund-ref",
  );
  assert.equal(
    probeRefund.dispatch("ARBITRATE_REFUND", undefined, undefined, {
      refundRef: "probe-refund-ref",
    }),
    "REFUNDED",
  );
  assert.equal(probeRefund.history[2]!.refundRef, "probe-refund-ref");
  const probeRefundDefault = new Escrow("probe-refund-default-demo");
  probeRefundDefault.dispatch("FUND", undefined, 100);
  probeRefundDefault.dispatch("DISPUTE");
  assert.equal(probeRefundDefault.dispatch("ARBITRATE_REFUND"), "REFUNDED");
  assert.ok(!("refundRef" in probeRefundDefault.history[2]!));

  // The segment follows the verifyEvidence segment and
  // prints its lines verbatim; the auditKey segment
  // follows it.
  const verifyEvidenceAt = text.indexOf(
    "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
  );
  const refGateAt = text.indexOf(
    "Settlement and refund reference gates (EscrowOptions.requireSettlementRef / requireRefundRef on branch escrows):",
  );
  assert.ok(
    refGateAt > verifyEvidenceAt,
    "settlement/refund reference gates segment must follow the verifyEvidence segment",
  );
  for (const line of [
    `  escrow ${DEMO_SETTLEMENT_REF_GATE_ESCROW_ID} (requireSettlementRef: true): FUND 10630 -> FUNDED, SUBMIT_MILESTONE -> MILESTONE_SUBMITTED, VERIFY_PASS -> VERIFIED on fixed timestamps (the settlement gate is armed)`,
    `  RELEASE without settlementRef: throws "${DEMO_SETTLEMENT_REF_GATE_ERROR}" — state stays VERIFIED, history stays 3 entries (nothing appended)`,
    `  RELEASE with settlementRef "${DEMO_SETTLEMENT_REF_GATE_REF}": -> RELEASED, reference recorded verbatim on the audit entry (the reference names the external transfer; the library does not verify the transfer happened)`,
    `  snapshot round-trip: Escrow.fromJSON(toJSON()) still refuses a reference-free RELEASE with the same error, then releases with "${DEMO_SETTLEMENT_REF_GATE_REF}" -> RELEASED (the gate survives the snapshot)`,
    `  escrow ${DEMO_SETTLEMENT_REF_GATE_DEFAULT_ESCROW_ID} (default, flag off): RELEASE without settlementRef -> RELEASED (omitting the flag preserves the pre-gate behavior)`,
    `  escrow ${DEMO_REFUND_REF_GATE_ESCROW_ID} (requireRefundRef: true): FUND 10630 -> FUNDED, DISPUTE -> DISPUTED on fixed timestamps (the refund gate is armed)`,
    `  ARBITRATE_REFUND without refundRef: throws "${DEMO_REFUND_REF_GATE_ERROR}" — state stays DISPUTED, history stays 2 entries (nothing appended)`,
    `  ARBITRATE_REFUND with refundRef "${DEMO_REFUND_REF_GATE_REF}": -> REFUNDED, reference recorded verbatim on the audit entry (the reference names the external refund; the library does not verify the refund happened)`,
    `  snapshot round-trip: Escrow.fromJSON(toJSON()) still refuses a reference-free ARBITRATE_REFUND with the same error, then refunds with "${DEMO_REFUND_REF_GATE_REF}" -> REFUNDED (the gate survives the snapshot)`,
    `  escrow ${DEMO_REFUND_REF_GATE_DEFAULT_ESCROW_ID} (default, flag off): ARBITRATE_REFUND without refundRef -> REFUNDED (omitting the flag preserves the pre-gate behavior)`,
  ]) {
    assert.ok(text.includes(line), `missing settlement/refund ref gate line: ${line}`);
  }
  const auditKeyAt = text.indexOf(
    "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
  );
  assert.ok(
    auditKeyAt > refGateAt,
    "auditKey segment must follow the settlement/refund reference gates segment",
  );
});

test("demo settlement/refund reference gates segment is deterministic: two runs print byte-identical reference-gate lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Settlement and refund reference gates (EscrowOptions.requireSettlementRef / requireRefundRef on branch escrows):",
      ),
      ls.indexOf(
        "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the five settlement lines + the five
  // refund lines; every value is derived from the
  // fixed fixtures alone, so no normalization is
  // needed.
  assert.equal(segA.length, 11);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.settlementRefGateError, b.settlementRefGateError);
  assert.equal(a.settlementRefGateRecordedRef, b.settlementRefGateRecordedRef);
  assert.equal(
    a.settlementRefGateHistoryLengthAfterReject,
    b.settlementRefGateHistoryLengthAfterReject,
  );
  assert.equal(a.refundRefGateError, b.refundRefGateError);
  assert.equal(a.refundRefGateRecordedRef, b.refundRefGateRecordedRef);
  assert.equal(
    a.refundRefGateHistoryLengthAfterReject,
    b.refundRefGateHistoryLengthAfterReject,
  );
});

test("demo shows verifyHistoryChain auditKey keyed chain: the correct key verifies, a wrong key and no key fail closed, and a rewritten middle entry fails even for the key holder", async () => {
  const {
    auditKeyEscrow,
    auditKeyChainVerified,
    auditKeyWrongKeyVerified,
    auditKeyNoKeyVerified,
    auditKeyTamperedVerified,
    auditKeyTamperedNote,
    auditKeyHistoryLength,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the pinned keys are the
  // exact placeholder strings the demo constructs its
  // keyed escrow with, and the tampered note is the
  // pinned rewrite of the SUBMIT_MILESTONE note.
  assert.equal(DEMO_AUDIT_KEY, "demo-audit-key-019-not-a-real-secret");
  assert.equal(DEMO_AUDIT_WRONG_KEY, "demo-audit-key-wrong-not-a-real-secret");
  assert.equal(
    DEMO_AUDIT_KEY_TAMPERED_NOTE,
    "Deliverable URLs + IPFS metadata hash (rewritten)",
  );

  // The four shapes: the correct key verifies, a wrong
  // key and no key both fail closed, and a rewritten
  // middle entry fails even under the correct key.
  assert.equal(auditKeyChainVerified, true);
  assert.equal(auditKeyWrongKeyVerified, false);
  assert.equal(auditKeyNoKeyVerified, false);
  assert.equal(auditKeyTamperedVerified, false);
  assert.equal(auditKeyTamperedNote, DEMO_AUDIT_KEY_TAMPERED_NOTE);
  assert.equal(auditKeyHistoryLength, 4);
  assert.equal(auditKeyEscrow.id, DEMO_AUDIT_KEY_ESCROW_ID);
  assert.equal(auditKeyEscrow.state, "RELEASED");
  assert.deepEqual(
    auditKeyEscrow.history.map((e) => [e.seq, e.event, e.at]),
    [
      [1, "FUND", DEMO_AUDIT_KEY_FUND_AT],
      [2, "SUBMIT_MILESTONE", DEMO_AUDIT_KEY_SUBMIT_AT],
      [3, "VERIFY_PASS", DEMO_AUDIT_KEY_VERIFY_AT],
      [4, "RELEASE", DEMO_AUDIT_KEY_RELEASE_AT],
    ],
  );
  assert.equal(auditKeyEscrow.history[0]!.prevHash, GENESIS_PREV_HASH);
  for (let i = 1; i < auditKeyEscrow.history.length; i++) {
    assert.equal(
      auditKeyEscrow.history[i]!.prevHash,
      auditKeyEscrow.history[i - 1]!.hash,
    );
  }
  for (const entry of auditKeyEscrow.history) {
    assert.match(entry.hash ?? "", /^[0-9a-f]{64}$/);
  }
  assert.equal(
    auditKeyEscrow.history[2]!.evidence,
    DEMO_AUDIT_KEY_VERIFY_EVIDENCE,
  );
  // The escrow's own history still verifies after the
  // tamper check — the tamper copy was detached.
  assert.equal(verifyHistoryChain(auditKeyEscrow.history, DEMO_AUDIT_KEY), true);

  // Independent re-verification: a fresh keyed escrow
  // driven by hand through the same shapes agrees —
  // the correct key verifies, a wrong key and no key
  // fail closed, a tampered copy fails under the
  // correct key, and an unkeyed escrow over identical
  // content produces different hashes and rejects the
  // key (fail-closed in the other direction too).
  const probe = new Escrow("probe-audit-key-demo", {
    auditKey: DEMO_AUDIT_KEY,
  });
  probe.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_AUDIT_KEY_FUND_AT,
  });
  probe.dispatch("SUBMIT_MILESTONE", DEMO_AUDIT_KEY_SUBMIT_NOTE, undefined, {
    actor: "creator",
    at: DEMO_AUDIT_KEY_SUBMIT_AT,
  });
  probe.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, {
    actor: "oracle",
    at: DEMO_AUDIT_KEY_VERIFY_AT,
    evidence: DEMO_AUDIT_KEY_VERIFY_EVIDENCE,
  });
  probe.dispatch("RELEASE", "Verification passed — release funds", undefined, {
    actor: "system",
    at: DEMO_AUDIT_KEY_RELEASE_AT,
  });
  assert.deepEqual(
    probe.history.map((e) => e.hash),
    auditKeyEscrow.history.map((e) => e.hash),
  );
  assert.equal(verifyHistoryChain(probe.history, DEMO_AUDIT_KEY), true);
  assert.equal(verifyHistoryChain(probe.history, DEMO_AUDIT_WRONG_KEY), false);
  assert.equal(verifyHistoryChain(probe.history), false);
  const probeTampered = probe.history.map((e) => ({ ...e }));
  probeTampered[1] = { ...probeTampered[1]!, note: DEMO_AUDIT_KEY_TAMPERED_NOTE };
  assert.equal(verifyHistoryChain(probeTampered, DEMO_AUDIT_KEY), false);
  assert.equal(verifyHistoryChain(probe.history, DEMO_AUDIT_KEY), true);
  const probePlain = new Escrow("probe-audit-key-demo");
  probePlain.dispatch("FUND", "Deposit locked (wire received)", 10630, {
    actor: "sponsor",
    at: DEMO_AUDIT_KEY_FUND_AT,
  });
  probePlain.dispatch("SUBMIT_MILESTONE", DEMO_AUDIT_KEY_SUBMIT_NOTE, undefined, {
    actor: "creator",
    at: DEMO_AUDIT_KEY_SUBMIT_AT,
  });
  probePlain.dispatch("VERIFY_PASS", "KPIs validated by oracle", undefined, {
    actor: "oracle",
    at: DEMO_AUDIT_KEY_VERIFY_AT,
    evidence: DEMO_AUDIT_KEY_VERIFY_EVIDENCE,
  });
  probePlain.dispatch("RELEASE", "Verification passed — release funds", undefined, {
    actor: "system",
    at: DEMO_AUDIT_KEY_RELEASE_AT,
  });
  assert.notEqual(probePlain.history[0]!.hash, probe.history[0]!.hash);
  assert.equal(verifyHistoryChain(probePlain.history), true);
  assert.equal(verifyHistoryChain(probePlain.history, DEMO_AUDIT_KEY), false);

  // The segment follows the verifyEvidence segment
  // and prints its lines verbatim; the keyed-batch
  // segment follows it, and the timeout segment
  // follows that.
  const verifyEvidenceAt = text.indexOf(
    "Verify evidence gate (EscrowOptions.requireVerifyEvidence on branch escrows):",
  );
  const auditKeyAt = text.indexOf(
    "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
  );
  assert.ok(
    auditKeyAt > verifyEvidenceAt,
    "auditKey segment must follow the verifyEvidence segment",
  );
  for (const line of [
    `  escrow ${DEMO_AUDIT_KEY_ESCROW_ID} (auditKey set): FUND 10630 -> FUNDED, SUBMIT_MILESTONE -> MILESTONE_SUBMITTED, VERIFY_PASS -> VERIFIED, RELEASE -> RELEASED on fixed timestamps (4 entries, every hash an HMAC-SHA256 link under the pinned key)`,
    `  verifyHistoryChain(history, auditKey): true (the correct key recomputes every HMAC link)`,
    `  verifyHistoryChain(history, wrong key): false (a wrong key recomputes nothing — fail-closed)`,
    `  verifyHistoryChain(history) without a key: false (a keyed chain never verifies keylessly — the two modes fail closed against each other)`,
    `  tampered copy: SUBMIT_MILESTONE note rewritten to "${DEMO_AUDIT_KEY_TAMPERED_NOTE}" — verifyHistoryChain(tampered, auditKey): false (tamper detected even for the key holder: the stored HMAC no longer recomputes)`,
    `  original history after the tamper check: verifyHistoryChain: true (detached copy — the escrow's own history is untouched; the demo key is a printed placeholder, not a real secret)`,
  ]) {
    assert.ok(text.includes(line), `missing auditKey line: ${line}`);
  }
  const timeoutAt = text.indexOf(
    "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
  );
  assert.ok(
    timeoutAt > auditKeyAt,
    "timeout segment must follow the auditKey segment",
  );
});

test("demo auditKey segment is deterministic: two runs print byte-identical auditKey lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
      ),
      ls.indexOf(
        "Batch settlement reports over keyed audit chains (buildSettlementReports with per-escrow auditKey):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the lifecycle line + the correct-key line
  // + the wrong-key line + the no-key line + the
  // tamper line + the recheck line; every value is
  // derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.auditKeyChainVerified, b.auditKeyChainVerified);
  assert.equal(a.auditKeyWrongKeyVerified, b.auditKeyWrongKeyVerified);
  assert.equal(a.auditKeyNoKeyVerified, b.auditKeyNoKeyVerified);
  assert.equal(a.auditKeyTamperedVerified, b.auditKeyTamperedVerified);
  assert.equal(a.auditKeyTamperedNote, b.auditKeyTamperedNote);
  assert.equal(a.auditKeyHistoryLength, b.auditKeyHistoryLength);
});

test("demo shows batch settlement reports over keyed audit chains: the correct-key and unkeyed escrows report, the wrong-key escrow is an isolated error, and the summary sums only the successful reports", async () => {
  const { keyedBatchResults, keyedBatchSummary, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the two new branch
  // escrows walk the same lifecycle as DEMO-ESC-019
  // the next day, and the wrong-key error text is the
  // exact string src/settlementReport.ts produces
  // when verifyHistoryChain fails closed.
  assert.equal(DEMO_KEYED_BATCH_UNKEYED_ESCROW_ID, "DEMO-ESC-026");
  assert.equal(DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID, "DEMO-ESC-027");
  assert.equal(DEMO_KEYED_BATCH_FUND_AT, "2026-03-21T09:00:00.000Z");
  assert.equal(DEMO_KEYED_BATCH_SUBMIT_AT, "2026-03-21T10:00:00.000Z");
  assert.equal(DEMO_KEYED_BATCH_VERIFY_AT, "2026-03-21T11:00:00.000Z");
  assert.equal(DEMO_KEYED_BATCH_RELEASE_AT, "2026-03-21T11:01:00.000Z");

  assert.equal(keyedBatchResults.length, 3);
  assert.equal(keyedBatchResults[0]?.escrowId, DEMO_AUDIT_KEY_ESCROW_ID);
  assert.equal(keyedBatchResults[0]?.report?.outcome, "released");
  assert.equal(keyedBatchResults[0]?.report?.deposit.deposit, 10630);
  assert.equal(keyedBatchResults[0]?.report?.balanced, true);
  assert.equal(keyedBatchResults[1]?.escrowId, DEMO_KEYED_BATCH_UNKEYED_ESCROW_ID);
  assert.equal(keyedBatchResults[1]?.report?.outcome, "released");
  assert.equal(keyedBatchResults[1]?.report?.deposit.deposit, 10630);
  assert.equal(keyedBatchResults[1]?.report?.balanced, true);
  assert.equal(keyedBatchResults[2]?.escrowId, DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID);
  assert.equal(keyedBatchResults[2]?.report, undefined);
  assert.equal(
    keyedBatchResults[2]?.error,
    `cannot build settlement report for ${DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID}: audit history hash chain is broken or mixes chained and hashless entries (an entry was tampered with, deleted, or reordered)`,
  );
  assert.equal(keyedBatchSummary.total, 3);
  assert.equal(keyedBatchSummary.reports, 2);
  assert.equal(keyedBatchSummary.errors, 1);
  assert.deepEqual(keyedBatchSummary.outcomes, {
    released: 2,
    refunded: 0,
    expired: 0,
    split: 0,
    "partially-released": 0,
  });
  assert.equal(keyedBatchSummary.totalDeposit, 21260);
  assert.equal(keyedBatchSummary.totalInflow, 21260);
  assert.equal(keyedBatchSummary.totalOutflow, 21260);
  // Both reports are fully released, so the still-locked remainder is 0.
  assert.equal(keyedBatchSummary.totalRemaining, 0);
  assert.equal(keyedBatchSummary.balanced, true);
  assert.deepEqual(
    keyedBatchSummary.parties.map((p) => [p.party, p.net]),
    [
      ["sponsor", -21260],
      ["creator", 20197],
      ["platform", 1063],
      ["referrer", 0],
    ],
  );

  // The segment follows the auditKey segment and
  // prints its lines verbatim; the timeout segment
  // follows it.
  const auditKeyAt = text.indexOf(
    "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
  );
  const keyedBatchAt = text.indexOf(
    "Batch settlement reports over keyed audit chains (buildSettlementReports with per-escrow auditKey):",
  );
  assert.ok(
    keyedBatchAt > auditKeyAt,
    "keyed-batch segment must follow the auditKey segment",
  );
  for (const line of [
    `  ${DEMO_AUDIT_KEY_ESCROW_ID} (keyed, correct key): report — outcome released, deposit 10630, balanced true`,
    `  ${DEMO_KEYED_BATCH_UNKEYED_ESCROW_ID} (unkeyed, no key): report — outcome released, deposit 10630, balanced true`,
    `  ${DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID} (keyed, wrong key): error — cannot build settlement report for ${DEMO_KEYED_BATCH_WRONG_KEY_ESCROW_ID}: audit history hash chain is broken or mixes chained and hashless entries (an entry was tampered with, deleted, or reordered)`,
    `  summary: 3 escrows — 2 reports, 1 error (released 2, refunded 0, expired 0)`,
    `  summary totals: deposit 21260, inflow 21260, outflow 21260, remaining 0 — balanced ✓ (the error entry contributes nothing to any total)`,
    `  summary parties: sponsor net -21260, creator net 20197, platform net 1063, referrer net 0`,
  ]) {
    assert.ok(text.includes(line), `missing keyed-batch line: ${line}`);
  }
  const timeoutAt = text.indexOf(
    "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
  );
  assert.ok(
    timeoutAt > keyedBatchAt,
    "timeout segment must follow the keyed-batch segment",
  );
});

test("demo keyed-batch segment is deterministic: two runs print byte-identical keyed-batch lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Batch settlement reports over keyed audit chains (buildSettlementReports with per-escrow auditKey):",
      ),
      ls.indexOf(
        "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the correct-key line + the unkeyed line
  // + the wrong-key error line + the summary line +
  // the totals line + the parties line; every value is
  // derived from the fixed fixtures alone, so no
  // normalization is needed.
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.keyedBatchResults, b.keyedBatchResults);
  assert.deepEqual(a.keyedBatchSummary, b.keyedBatchSummary);
});

test("demo shows deliverSettlementWebhook timeoutMs: a hanging endpoint times out after one attempt, timeoutMs 0 throws before any fetch, and a generous timeout succeeds unchanged", async () => {
  const {
    webhook,
    timeoutDeliveryError,
    timeoutDeliveryFetchCalls,
    timeoutInvalidError,
    timeoutInvalidFetchCalls,
    timeoutOkResult,
    timeoutOkFetchCalls,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the pinned timeout values
  // and error texts are the exact strings src/webhooks.ts
  // produces — written out here, never derived by calling
  // the delivery itself. test/webhookDelivery.test.ts pins
  // the same timeout and configuration shapes.
  assert.equal(DEMO_TIMEOUT_MS, 50);
  assert.equal(DEMO_TIMEOUT_GENEROUS_MS, 5000);
  assert.equal(DEMO_TIMEOUT_TIMED_OUT_ERROR, "webhook delivery timed out after 50ms");
  assert.equal(DEMO_TIMEOUT_DELIVERY_ERROR, `webhook delivery to ${DEMO_TIMEOUT_URL} failed after 1 attempt: ${DEMO_TIMEOUT_TIMED_OUT_ERROR}`);
  assert.equal(DEMO_TIMEOUT_INVALID_ERROR, "cannot deliver settlement webhook: timeoutMs must be a positive number, got 0");

  // The three shapes: timed-out failure after exactly 1
  // fetch, illegal value throws with zero fetches, and a
  // generous timeout resolves the unchanged success shape.
  assert.equal(timeoutDeliveryError, DEMO_TIMEOUT_DELIVERY_ERROR);
  assert.equal(timeoutDeliveryFetchCalls, 1);
  assert.equal(timeoutInvalidError, DEMO_TIMEOUT_INVALID_ERROR);
  assert.equal(timeoutInvalidFetchCalls, 0);
  assert.deepEqual(timeoutOkResult, { status: 200, attempts: 1 });
  assert.equal(timeoutOkFetchCalls, 1);

  // Independent re-verification: the same three shapes
  // driven by hand against the demo's own webhook agree.
  // No elapsed-time assertion anywhere — the timeout wait
  // is the object under test, pinned short.
  const originalFetch = globalThis.fetch;
  let probeTimeoutCalls = 0;
  const probeHangingFetch: typeof fetch = async (_input, init) => {
    probeTimeoutCalls += 1;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === null || signal === undefined) {
        reject(new Error("probe hanging fetch received no request signal"));
        return;
      }
      if (signal.aborted) {
        reject(new Error("probe hanging fetch aborted"));
        return;
      }
      signal.addEventListener("abort", () => reject(new Error("probe hanging fetch aborted")), { once: true });
    });
  };
  globalThis.fetch = probeHangingFetch;
  try {
    await assert.rejects(
      () => deliverSettlementWebhook(DEMO_TIMEOUT_URL, webhook, { timeoutMs: DEMO_TIMEOUT_MS, retries: 0 }),
      new Error(DEMO_TIMEOUT_DELIVERY_ERROR),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(probeTimeoutCalls, 1);
  let probeInvalidCalls = 0;
  globalThis.fetch = async () => {
    probeInvalidCalls += 1;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await assert.rejects(
      () => deliverSettlementWebhook(DEMO_TIMEOUT_URL, webhook, { timeoutMs: 0, retries: 0 }),
      new Error(DEMO_TIMEOUT_INVALID_ERROR),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(probeInvalidCalls, 0);
  let probeOkCalls = 0;
  globalThis.fetch = async () => {
    probeOkCalls += 1;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    assert.deepEqual(
      await deliverSettlementWebhook(DEMO_TIMEOUT_OK_URL, webhook, { timeoutMs: DEMO_TIMEOUT_GENEROUS_MS, retries: 0 }),
      { status: 200, attempts: 1 },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(probeOkCalls, 1);

  // The segment precedes the Idempotency-Key segment: it
  // follows the auditKey segment, prints its lines
  // verbatim, and its per-attempt-bound rule line is
  // followed by the Idempotency-Key header.
  const auditKeyAt = text.indexOf(
    "Keyed audit chain (verifyHistoryChain with EscrowOptions.auditKey on a branch escrow):",
  );
  const timeoutAt = text.indexOf(
    "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
  );
  assert.ok(timeoutAt > auditKeyAt, "timeout segment must follow the auditKey segment");
  for (const line of [
    `  timed out: endpoint ${DEMO_TIMEOUT_URL} never answers (the hanging fake fetch only rejects on abort), timeoutMs ${DEMO_TIMEOUT_MS} ms, retries 0 — delivery fails "${DEMO_TIMEOUT_DELIVERY_ERROR}": fake fetch called 1 time(s), exactly 1 attempt`,
    `  illegal timeoutMs 0: delivery throws "${DEMO_TIMEOUT_INVALID_ERROR}" before any request: fake fetch called 0 time(s)`,
    `  generous timeout: endpoint ${DEMO_TIMEOUT_OK_URL} answers 200 immediately, timeoutMs ${DEMO_TIMEOUT_GENEROUS_MS} ms — result: status 200, attempts 1 (the success shape is unchanged under a generous timeout), fake fetch called 1 time(s)`,
    "  a timeout is a per-attempt bound, handled by the retry policy like any network error: the pinned short wait above is the object under test itself — no elapsed time is asserted or printed",
  ]) {
    assert.ok(text.includes(line), `missing timeout line: ${line}`);
  }
  assert.ok(
    text.indexOf(
      "Settlement webhook Idempotency-Key header (deliverSettlementWebhook retry over a loopback server):",
    ) > timeoutAt,
    "Idempotency-Key header segment must follow the timeout segment",
  );
});

test("demo timeout segment is deterministic: two runs print byte-identical timeout lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
      ),
      ls.indexOf(
        "Settlement webhook Idempotency-Key header (deliverSettlementWebhook retry over a loopback server):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the timed-out line + the illegal line + the
  // generous line + the rule line; every printed value is
  // derived from the fixed fixtures alone and no duration
  // is printed, so no normalization is needed — the real
  // pinned timeout wait leaves no trace in the output.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.timeoutDeliveryError, b.timeoutDeliveryError);
  assert.equal(a.timeoutDeliveryFetchCalls, b.timeoutDeliveryFetchCalls);
  assert.equal(a.timeoutInvalidError, b.timeoutInvalidError);
  assert.equal(a.timeoutInvalidFetchCalls, b.timeoutInvalidFetchCalls);
  assert.deepEqual(a.timeoutOkResult, b.timeoutOkResult);
  assert.equal(a.timeoutOkFetchCalls, b.timeoutOkFetchCalls);
});

test("demo shows Idempotency-Key header: deliverSettlementWebhook retries over a loopback server with the same key on both attempts, and X-Event-Id coexists on the same wire", async () => {
  const {
    webhook,
    idempotencyHeaderRetryResult,
    idempotencyHeaderRetryCalls,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from
  // the documented deliverSettlementWebhook() semantics
  // in src/webhooks.ts (every attempt carries
  // `Idempotency-Key` exactly equal to the payload's
  // `eventId`, identical on every retry; the same
  // attempts also carry `X-Event-Id` equal to that
  // same eventId), never derived by calling the
  // delivery to produce them.
  // test/webhookIdempotencyKeyHeader.test.ts pins the
  // same semantics independently (a 500-then-200
  // loopback endpoint succeeds on the retry with the
  // same header on both attempts; re-delivery of the
  // same webhook reuses the same key).
  assert.deepEqual(DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES, [500, 200]);
  assert.deepEqual(idempotencyHeaderRetryResult, { status: 200, attempts: 2 });
  assert.equal(idempotencyHeaderRetryCalls.length, 2);
  for (const [i, call] of idempotencyHeaderRetryCalls.entries()) {
    assert.equal(call.path, DEMO_IDEMPOTENCY_HEADER_RETRY_PATH);
    assert.equal(call.status, DEMO_IDEMPOTENCY_HEADER_RETRY_STATUSES[i]);
    assert.equal(call.idempotencyKeyHeader, DEMO_WEBHOOK_EVENT_ID);
    assert.equal(call.eventIdHeader, DEMO_WEBHOOK_EVENT_ID);
    assert.equal(call.bodyEventId, DEMO_WEBHOOK_EVENT_ID);
    assert.equal(call.body, JSON.stringify(webhook.payload));
  }
  // Independent cross-check: a fresh loopback server
  // through the library entry point reproduces the same
  // shape — the demo segment is not self-certifying.
  const probeCalls: Array<{
    idempotencyKeyHeader: string;
    eventIdHeader: string;
    body: string;
  }> = [];
  const probeServer = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks).toString("utf8");
      probeCalls.push({
        idempotencyKeyHeader: String(req.headers["idempotency-key"] ?? ""),
        eventIdHeader: String(req.headers["x-event-id"] ?? ""),
        body,
      });
      const status = probeCalls.length === 1 ? 500 : 200;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(status === 200 ? "{}" : "boom");
    })();
  });
  await new Promise<void>((resolve, reject) => {
    probeServer.once("error", reject);
    probeServer.listen(0, "127.0.0.1", () => resolve());
  });
  const probeAddress = probeServer.address();
  assert.ok(
    probeAddress !== null && typeof probeAddress !== "string",
    "probe server must bind to a TCP port",
  );
  const probeBase = `http://127.0.0.1:${probeAddress.port}`;
  try {
    const probeResult = await deliverSettlementWebhook(
      `${probeBase}/probe-idempotency-retry`,
      webhook,
      { backoffMs: 0, allowInsecureHttp: true },
    );
    assert.deepEqual(probeResult, { status: 200, attempts: 2 });
    assert.equal(probeCalls.length, 2);
    for (const call of probeCalls) {
      assert.equal(call.idempotencyKeyHeader, DEMO_WEBHOOK_EVENT_ID);
      assert.equal(call.eventIdHeader, DEMO_WEBHOOK_EVENT_ID);
      assert.equal(call.body, JSON.stringify(webhook.payload));
    }
  } finally {
    probeServer.closeAllConnections();
    await new Promise<void>((resolve) => {
      probeServer.close(() => resolve());
    });
  }
  // The segment no longer closes the demo: the fan-out
  // limit segment (backlog #649) closes it after this
  // one. It still follows the timeout segment and prints
  // its lines verbatim, and its note line is still
  // present above.
  const timeoutAt = text.indexOf(
    "Webhook delivery timeout (deliverSettlementWebhook timeoutMs via hanging fake fetch, zero network):",
  );
  const headerAt = text.indexOf(
    "Settlement webhook Idempotency-Key header (deliverSettlementWebhook retry over a loopback server):",
  );
  assert.ok(
    headerAt > timeoutAt,
    "Idempotency-Key header segment must follow the timeout segment",
  );
  for (const line of [
    `  retry: the main escrow's signed webhook (body eventId ${DEMO_WEBHOOK_EVENT_ID}) delivered to ${DEMO_IDEMPOTENCY_HEADER_RETRY_PATH} — attempt 1 answered 500, attempt 2 answered 200; result: status 200, attempts 2 (succeeded after exactly one retry, backoffMs 0 — no real waiting)`,
    `  retry wire check: 2 captured POSTs — the Idempotency-Key header on attempt 1 and on the retry are both ${DEMO_WEBHOOK_EVENT_ID}, identical to each other and to the body eventId on both attempts`,
    `  coexistence: the same 2 captured POSTs also carry X-Event-Id ${DEMO_WEBHOOK_EVENT_ID} = body eventId ${DEMO_WEBHOOK_EVENT_ID} — the standard idempotency header and the vendor header travel on one wire, both keyed to the one logical event, so a receiver deduplicating on either header sees the same key`,
    "  note: the header is a transport hint only — it is NOT covered by the signature, so a receiver verifies the signature first and then trusts the body's eventId, never the header, as the deduplication key",
  ]) {
    assert.ok(text.includes(line), `missing Idempotency-Key header line: ${line}`);
  }
  const fanoutLimitAt = text.indexOf(
    "Settlement webhook fan-out limits (deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs over a loopback server):",
  );
  assert.ok(
    fanoutLimitAt > headerAt,
    "fan-out limit segment must follow the Idempotency-Key header segment",
  );
});

test("demo Idempotency-Key header segment is deterministic: two runs print byte-identical header lines", async () => {
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(
        "Settlement webhook Idempotency-Key header (deliverSettlementWebhook retry over a loopback server):",
      ),
      ls.indexOf(
        "Settlement webhook fan-out limits (deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs over a loopback server):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  // Header + the retry line + the retry wire-check
  // line + the coexistence line + the note line; the
  // loopback port is never printed, so no
  // normalization is needed.
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.idempotencyHeaderRetryResult,
    b.idempotencyHeaderRetryResult,
  );
  assert.deepEqual(
    a.idempotencyHeaderRetryCalls,
    b.idempotencyHeaderRetryCalls,
  );
});

test("demo shows the adjustedBaseFee fee-breakdown segment with pinned expectations", async () => {
  const {
    lines,
    depositBreakdown,
    fractionalFeeInputs,
    fractionalDepositBreakdown,
  } = await runDemo();
  const text = lines.join("\n");

  // The segment header names the intermediate the deposit preview
  // line inlines as a bare product.
  assert.ok(
    text.includes(
      "Fee breakdown (calculateDeposit adjustedBaseFee — the intermediate the preview line inlines as a bare product):",
    ),
  );
  assert.ok(
    text.includes(
      "  golden 1.0x: inputs { pool 10000, base 600, mult 1, loyalty 30, oracle 60 } -> adjustedBaseFee = round2(600 × 1) = 600; deposit = round2(10000 + 600 − 30 + 60) = 10630 (equals the components sum, exactly)",
    ),
  );
  assert.ok(
    text.includes(
      "  fractional 1.25x: inputs { pool 10000, base 599.99, mult 1.25, loyalty 30, oracle 60 } -> raw 599.99 × 1.25 = 749.9875, round2 -> adjustedBaseFee = 749.99; deposit = round2(10000 + 749.99 − 30 + 60) = 10779.99 (equals the components sum, exactly)",
    ),
  );

  // DemoResult fields mirror the pinned fixtures, independently of
  // the printed lines: the hand-pinned expectations the demo
  // itself asserts against before printing.
  assert.deepEqual(
    depositBreakdown.adjustedBaseFee,
    DEMO_FEE_GOLDEN_ADJUSTED_BASE_FEE,
  );
  assert.deepEqual(depositBreakdown.deposit, DEMO_FEE_GOLDEN_DEPOSIT);
  assert.deepEqual(fractionalFeeInputs, DEMO_FEE_FRACTIONAL_INPUTS);
  assert.deepEqual(
    fractionalDepositBreakdown.adjustedBaseFee,
    DEMO_FEE_FRACTIONAL_ADJUSTED_BASE_FEE,
  );
  assert.deepEqual(
    fractionalDepositBreakdown.deposit,
    DEMO_FEE_FRACTIONAL_DEPOSIT,
  );

  // Position: the breakdown elaborates the deposit preview, and the
  // audit trail's dispatch steps only start afterwards.
  const previewAt = text.indexOf("Deposit preview:");
  const breakdownAt = text.indexOf(
    "Fee breakdown (calculateDeposit adjustedBaseFee",
  );
  const dispatchAt = text.indexOf("FUND");
  assert.ok(previewAt !== -1 && breakdownAt !== -1 && dispatchAt !== -1);
  assert.ok(previewAt < breakdownAt && breakdownAt < dispatchAt);
});

test("demo shows the integer-cents fee segment with cross-checked totals and a refused over-cap FUND", async () => {
  const {
    lines,
    depositBreakdown,
    centsDepositBreakdown,
    fractionalCentsFeeInputs,
    fractionalCentsDepositBreakdown,
    centsCapEscrow,
    centsCapOverfundError,
  } = await runDemo();
  const text = lines.join("\n");

  // The cents sub-section names the money-safe path for callers
  // holding integer cents.
  assert.ok(
    text.includes(
      "Integer cents (calculateDepositCents — the money-safe path for callers holding cents):",
    ),
  );
  assert.ok(
    text.includes(
      "  golden 1.0x: inputs { pool 1000000¢, base 60000¢, mult 1, loyalty 3000¢, oracle 6000¢ } -> adjustedBaseFeeCents = round(60000 × 1) = 60000; depositCents = 1000000 + 60000 − 3000 + 6000 = 1063000 (== golden deposit 10630 × 100, exactly)",
    ),
  );
  assert.ok(
    text.includes(
      "  fractional 1.25x: inputs { pool 1000000¢, base 59999¢, mult 1.25, loyalty 3000¢, oracle 6000¢ } -> raw 59999 × 1.25 = 74998.75, round -> adjustedBaseFeeCents = 74999; depositCents = 1000000 + 74999 − 3000 + 6000 = 1077999 (== fractional deposit 10779.99 × 100, exactly)",
    ),
  );
  assert.ok(
    text.includes(
      `  cap check: the cents deposit 1063000¢ formats as $10630.00 and does not fit the ${DEMO_FEE_CENTS_CAP_MAX} cap — FUND 10630 on a fresh maxDeposit-${DEMO_FEE_CENTS_CAP_MAX} escrow -> "deposit cap exceeded: locked 0 + new funding 10630 would exceed maxDeposit 10000" (history unchanged, still CREATED)`,
    ),
  );

  // DemoResult fields mirror the pinned fixtures, independently of
  // the printed lines: the cents totals agree with the dollar totals
  // ×100, exactly — the cross-check the demo itself asserts before
  // printing.
  assert.deepEqual(
    centsDepositBreakdown.adjustedBaseFeeCents,
    DEMO_FEE_CENTS_ADJUSTED_BASE_FEE,
  );
  assert.deepEqual(
    centsDepositBreakdown.depositCents,
    DEMO_FEE_CENTS_DEPOSIT,
  );
  // The breakdown carries the pinned inputs through unchanged.
  const { adjustedBaseFeeCents, depositCents, ...centsInputs } =
    centsDepositBreakdown;
  assert.deepEqual(centsInputs, DEMO_FEE_CENTS_INPUTS);
  assert.equal(
    centsDepositBreakdown.depositCents,
    depositBreakdown.deposit * 100,
  );
  assert.deepEqual(fractionalCentsFeeInputs, DEMO_FEE_FRACTIONAL_CENTS_INPUTS);
  assert.deepEqual(
    fractionalCentsDepositBreakdown.adjustedBaseFeeCents,
    DEMO_FEE_FRACTIONAL_CENTS_ADJUSTED_BASE_FEE,
  );
  assert.deepEqual(
    fractionalCentsDepositBreakdown.depositCents,
    DEMO_FEE_FRACTIONAL_CENTS_DEPOSIT,
  );

  // The refused cents-derived FUND left the branch escrow untouched:
  // still CREATED, no audit residue, pinned error verbatim.
  assert.equal(centsCapEscrow.id, DEMO_FEE_CENTS_CAP_ESCROW_ID);
  assert.equal(centsCapEscrow.state, "CREATED");
  assert.equal(centsCapEscrow.history.length, 0);
  assert.equal(centsCapOverfundError, DEMO_FEE_CENTS_CAP_OVERFUND_ERROR);

  // Position: the cents lines elaborate the fee breakdown, and the
  // audit trail's dispatch steps only start afterwards.
  const breakdownAt = text.indexOf(
    "Fee breakdown (calculateDeposit adjustedBaseFee",
  );
  const centsAt = text.indexOf("Integer cents (calculateDepositCents");
  const dispatchAt = text.indexOf("FUND");
  assert.ok(breakdownAt !== -1 && centsAt !== -1 && dispatchAt !== -1);
  assert.ok(breakdownAt < centsAt && centsAt < dispatchAt);
});

test("demo shows the amount-strings segment: parseMinorUnits vectors, golden-deposit cross-check, and verbatim rejections", async () => {
  const {
    lines,
    centsDepositBreakdown,
    parseMinorUnitsCases,
    parseMinorUnitsGoldenDeposit,
    parseMinorUnitsRejected,
  } = await runDemo();
  const text = lines.join("\n");

  // The segment header names the strict path for callers holding
  // amounts as text, not integer cents.
  assert.ok(
    text.includes(
      "Amount strings (parseMinorUnits — the strict decimal-to-cents path for callers holding text):",
    ),
  );
  assert.ok(text.includes('  parseMinorUnits("106.30") = 10630'));
  assert.ok(text.includes('  parseMinorUnits("0.05") = 5'));
  assert.ok(text.includes('  parseMinorUnits("106") = 10600'));
  assert.ok(
    text.includes(
      `  golden deposit as text: parseMinorUnits("10630.00") = 1063000 (the same 1063000¢ the integer-cents segment computed — the string and the cents paths agree)`,
    ),
  );
  assert.ok(
    text.includes(
      '  parseMinorUnits("10.005") rejected: invalid minor units amount: "10.005" is not a strict decimal amount (optional minus, at most 2 decimal places, no thousands separator, no scientific notation) (more than 2 decimal places is a caller error, not a rounded amount)',
    ),
  );
  assert.ok(
    text.includes(
      '  parseMinorUnits("abc") rejected: invalid minor units amount: "abc" is not a strict decimal amount (optional minus, at most 2 decimal places, no thousands separator, no scientific notation) (not a strict decimal amount at all)',
    ),
  );

  // DemoResult fields mirror the printed vectors, independently of
  // the printed lines: the golden deposit parsed from its string
  // agrees with the integer-cents segment's total.
  assert.deepEqual(parseMinorUnitsCases, [
    { input: "106.30", minor: 10630 },
    { input: "0.05", minor: 5 },
    { input: "106", minor: 10600 },
  ]);
  assert.equal(
    parseMinorUnitsGoldenDeposit,
    centsDepositBreakdown.depositCents,
  );
  assert.deepEqual(parseMinorUnitsRejected, [
    {
      input: "10.005",
      error:
        'invalid minor units amount: "10.005" is not a strict decimal amount (optional minus, at most 2 decimal places, no thousands separator, no scientific notation)',
    },
    {
      input: "abc",
      error:
        'invalid minor units amount: "abc" is not a strict decimal amount (optional minus, at most 2 decimal places, no thousands separator, no scientific notation)',
    },
  ]);

  // Position: the amount-strings lines elaborate the fee breakdown,
  // and the audit trail's dispatch steps only start afterwards.
  // ("FUND" alone would match the cap-check line above, so the
  // marker is the first dispatch step's printed line.)
  const breakdownAt = text.indexOf(
    "Fee breakdown (calculateDeposit adjustedBaseFee",
  );
  const parseAt = text.indexOf("Amount strings (parseMinorUnits");
  const dispatchAt = text.indexOf("  FUND               CREATED");
  assert.ok(breakdownAt !== -1 && parseAt !== -1 && dispatchAt !== -1);
  assert.ok(breakdownAt < parseAt && parseAt < dispatchAt);
});

test("demo fee-breakdown segment is deterministic: two runs print byte-identical segment lines", async () => {
  const header =
    "Fee breakdown (calculateDeposit adjustedBaseFee — the intermediate the preview line inlines as a bare product):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(header) + 7);
  const a = await runDemo();
  const b = await runDemo();
  // Header + the golden line + the fractional line + the integer-cents
  // sub-header + the two cents lines + the cap-check line; every
  // printed value is derived from the pinned fixtures alone, so no
  // normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.depositBreakdown, b.depositBreakdown);
  assert.deepEqual(a.fractionalDepositBreakdown, b.fractionalDepositBreakdown);
  assert.deepEqual(a.centsDepositBreakdown, b.centsDepositBreakdown);
  assert.deepEqual(
    a.fractionalCentsDepositBreakdown,
    b.fractionalCentsDepositBreakdown,
  );
  assert.equal(a.centsCapOverfundError, b.centsCapOverfundError);
});

test("demo shows staged top-up: two FUND instalments settle to a 12630 deposit with conserved party nets", async () => {
  const {
    topupEscrow,
    topupTracedDeposit,
    topupSettlement,
    topupReport,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned expectations — written out here from
  // src/stateMachine.ts's FUNDED self-loop, src/settlementReport.ts's
  // FUND-total corroboration, and src/settlement.ts's settleRelease
  // arithmetic on the pinned inputs, never derived by calling the
  // functions themselves. Independent cross-checks below re-derive
  // them the caller-visible way.
  assert.equal(DEMO_TOPUP_ESCROW_ID, "DEMO-ESC-025");
  assert.equal(DEMO_TOPUP_DEPOSIT, 12630);
  assert.equal(DEMO_TOPUP_PRO_FEE, 631.5);
  assert.equal(DEMO_TOPUP_NET, 11998.5);
  assert.equal(topupEscrow.id, DEMO_TOPUP_ESCROW_ID);
  assert.equal(topupEscrow.state, "RELEASED");
  assert.equal(topupEscrow.history.length, 5);
  const [fundOne, fundTwo] = topupEscrow.history;
  assert.deepEqual(
    [fundOne!.event, fundOne!.from, fundOne!.to, fundOne!.amount],
    ["FUND", "CREATED", "FUNDED", 10630],
  );
  assert.deepEqual(
    [fundTwo!.event, fundTwo!.from, fundTwo!.to, fundTwo!.amount],
    ["FUND", "FUNDED", "FUNDED", 2000],
  );
  assert.equal(topupTracedDeposit, 12630);
  assert.deepEqual(topupSettlement, {
    gross: 12630,
    proFee: 631.5,
    referralCredits: 0,
    net: 11998.5,
  });
  // Conservation on the pure split and on the released report.
  assert.equal(
    topupSettlement.net + topupSettlement.proFee + topupSettlement.referralCredits,
    12630,
  );
  assert.equal(topupReport.outcome, "released");
  assert.equal(topupReport.balanced, true);
  assert.equal(topupReport.totalInflow, 12630);
  assert.equal(topupReport.totalOutflow, 12630);
  assert.deepEqual(topupReport.settlement, topupSettlement);
  const byParty = Object.fromEntries(
    topupReport.parties.map((p) => [p.party, p.net]),
  );
  assert.equal(byParty.sponsor, -12630);
  assert.equal(byParty.creator, 11998.5);
  assert.equal(byParty.platform, 631.5);
  assert.equal(byParty.referrer, 0);
  assert.equal(byParty.sponsor + byParty.creator + byParty.platform + byParty.referrer, 0);
  // Independent cross-checks: the caller-visible APIs reproduce the
  // demo's numbers on the same fixtures.
  assert.equal(depositAmountFromHistory(topupEscrow.history), 12630);
  assert.deepEqual(
    settleRelease({ gross: 12630, proFeeBps: DEMO_PRO_FEE_BPS }),
    topupSettlement,
  );
  // The segment follows the settlement-split segment and precedes
  // the closing NDJSON round-trip segment, printing all six
  // detail lines verbatim — and the main chain's own numbers are
  // untouched by the new escrow.
  const header =
    "Staged top-up (a separate escrow, funded in two instalments — the main chain untouched):";
  const topupAt = text.indexOf(header);
  assert.ok(topupAt !== -1, "staged top-up segment must be printed");
  assert.ok(
    topupAt >
      text.indexOf(
        "Settlement split (settleRelease on the main escrow deposit):",
      ),
    "staged top-up segment must follow the settlement-split segment",
  );
  assert.ok(
    topupAt <
      text.indexOf(
        "Audit history NDJSON round-trip (historyToNdjson / historyFromNdjson on the main escrow history):",
      ),
    "staged top-up segment must precede the NDJSON round-trip segment",
  );
  assert.ok(
    text.includes(
      `  escrow ${DEMO_TOPUP_ESCROW_ID}: FUND 10630 (seq 1, CREATED -> FUNDED) + FUND 2000 (seq 2, FUNDED -> FUNDED, the top-up self-loop) — two FUND audit entries in one trail`,
    ),
  );
  assert.ok(
    text.includes(
      "  depositAmountFromHistory -> 12630 (the sum of every FUND amount; the report corroborates against the caller's deposit 12630 at cent precision)",
    ),
  );
  assert.ok(
    text.includes(
      `  then SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE: final state RELEASED (5 audit entries)`,
    ),
  );
  assert.ok(
    text.includes(
      "  settleRelease(gross 12630, proFeeBps 500, referralCredits 0) -> net 11998.5, proFee 631.5",
    ),
  );
  assert.ok(
    text.includes(
      "  conservation: net 11998.5 + proFee 631.5 + referralCredits 0 = 12630 — equals gross 12630 (every part of the staged deposit is accounted for)",
    ),
  );
  assert.ok(
    text.includes(
      "  released report party nets: sponsor -12630 / creator 11998.5 / platform 631.5 / referrer 0 — inflows 12630, outflows 12630, balanced true",
    ),
  );
});

test("demo staged top-up segment is deterministic: two runs print byte-identical segment lines", async () => {
  const header =
    "Staged top-up (a separate escrow, funded in two instalments — the main chain untouched):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(header) + 7);
  const a = await runDemo();
  const b = await runDemo();
  // Header + the six detail lines; every printed value is derived
  // from the pinned fixtures alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.topupTracedDeposit, b.topupTracedDeposit);
  assert.deepEqual(a.topupSettlement, b.topupSettlement);
  assert.deepEqual(a.topupReport, b.topupReport);
});

test("demo shows fan-out limits: over-cap throws before any request, deadline keeps the fast result and reports the hanging endpoint", async () => {
  const {
    fanoutLimitCapError,
    fanoutLimitDeadlineResult,
    fanoutLimitCalls,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: the cap is 2 against 3
  // endpoints, the deadline is 100 ms against a 10,000 ms
  // per-attempt timeout, so the deadline - not the timeout -
  // is what stops the hanging delivery.
  assert.equal(DEMO_FANOUT_LIMIT_CAP, 2);
  assert.equal(DEMO_FANOUT_LIMIT_DEADLINE_MS, 1000);
  assert.equal(DEMO_FANOUT_LIMIT_TIMEOUT_MS, 10_000);
  assert.equal(DEMO_FANOUT_LIMIT_AT, "2026-03-08T12:00:00.000Z");
  assert.equal(DEMO_FANOUT_LIMIT_EVENT_ID, "evt_demo_fanout_limit_001");

  // The cap: the pinned error, and the loopback counts prove
  // it fetched nothing - the cap call's three paths (fast A,
  // fast B, hanging) appear in the deadline call only as fast
  // A once and hanging once, never as a second fast request.
  assert.equal(fanoutLimitCapError, DEMO_FANOUT_LIMIT_CAP_ERROR);
  assert.equal(
    fanoutLimitCalls.filter(
      (call) => call.path === DEMO_FANOUT_LIMIT_FAST_A_PATH,
    ).length,
    1,
  );
  assert.equal(
    fanoutLimitCalls.filter(
      (call) => call.path === DEMO_FANOUT_LIMIT_FAST_B_PATH,
    ).length,
    0,
  );
  assert.equal(
    fanoutLimitCalls.filter(
      (call) => call.path === DEMO_FANOUT_LIMIT_HANG_PATH,
    ).length,
    1,
  );

  // The deadline: the fast endpoint keeps its success, the
  // hanging endpoint reports the pinned deadline error after
  // exactly one attempt, and the aggregate carries
  // deadlineExceeded. URLs carry an ephemeral port, so only
  // their path suffixes are pinned.
  assert.equal(fanoutLimitDeadlineResult.results.length, 2);
  assert.equal(fanoutLimitDeadlineResult.delivered, 1);
  assert.equal(fanoutLimitDeadlineResult.failed, 1);
  assert.equal(fanoutLimitDeadlineResult.deadlineExceeded, true);
  assert.ok(
    fanoutLimitDeadlineResult.results[0]!.url.endsWith(
      DEMO_FANOUT_LIMIT_FAST_A_PATH,
    ),
  );
  assert.equal(fanoutLimitDeadlineResult.results[0]!.ok, true);
  assert.equal(fanoutLimitDeadlineResult.results[0]!.attempts, 1);
  assert.equal(fanoutLimitDeadlineResult.results[0]!.status, 200);
  assert.ok(
    fanoutLimitDeadlineResult.results[1]!.url.endsWith(
      DEMO_FANOUT_LIMIT_HANG_PATH,
    ),
  );
  assert.equal(fanoutLimitDeadlineResult.results[1]!.ok, false);
  assert.equal(fanoutLimitDeadlineResult.results[1]!.attempts, 1);
  assert.equal(
    fanoutLimitDeadlineResult.results[1]!.error,
    DEMO_FANOUT_LIMIT_DEADLINE_ERROR,
  );

  // The printed section follows the Idempotency-Key
  // section, and carries both pinned errors. It no longer
  // closes the demo: the delivery-jitter segment (backlog
  // #679) closes it after this one.
  const text = lines.join("\n");
  const header =
    "Settlement webhook fan-out limits (deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs over a loopback server):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Settlement webhook Idempotency-Key header (deliverSettlementWebhook retry over a loopback server):",
      ),
    "fan-out limit segment must follow the Idempotency-Key segment",
  );
  assert.ok(
    text.indexOf(
      "Settlement webhook delivery jitter (deliverSettlementWebhook jitterMs retry backoff over a loopback server):",
    ) > text.indexOf(header),
    "delivery-jitter segment must follow the fan-out limit segment",
  );
  assert.ok(
    text.includes(
      `  over-cap: 3 endpoints under maxEndpoints ${DEMO_FANOUT_LIMIT_CAP} - throws "${DEMO_FANOUT_LIMIT_CAP_ERROR}" before any request: loopback server recorded 0 request(s)`,
    ),
  );
  assert.ok(
    text.includes(
      `  hanging: ${DEMO_FANOUT_LIMIT_HANG_PATH} never answered - result: ok false, attempts 1, error "${DEMO_FANOUT_LIMIT_DEADLINE_ERROR}" (the deadline error, not the per-attempt timeout text and not the plain abort text)`,
    ),
  );
  assert.ok(
    text.includes(
      "  aggregate: 1 delivered, 1 failed, deadlineExceeded true - the cap and the deadline are caller-side guards: the cap fails the call before any request, the deadline stops only the in-flight endpoints",
    ),
  );
});

test("demo fan-out limit segment is deterministic: two runs print byte-identical limit lines", async () => {
  const header =
    "Settlement webhook fan-out limits (deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs over a loopback server):";
  // The limit section no longer closes the demo: the
  // delivery-jitter segment (backlog #679) follows it, so
  // the section runs from its header to the blank line
  // before the jitter header.
  const segment = (ls: string[]) =>
    ls.slice(
      ls.indexOf(header),
      ls.indexOf(
        "Settlement webhook delivery jitter (deliverSettlementWebhook jitterMs retry backoff over a loopback server):",
      ) - 1,
    );
  const a = await runDemo();
  const b = await runDemo();
  // Header + over-cap + deadline + fast + hanging +
  // aggregate; every printed value is derived from the pinned
  // fixtures alone (ports are never printed), so no
  // normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.fanoutLimitCapError, b.fanoutLimitCapError);
  assert.equal(
    a.fanoutLimitDeadlineResult.delivered,
    b.fanoutLimitDeadlineResult.delivered,
  );
  assert.equal(
    a.fanoutLimitDeadlineResult.failed,
    b.fanoutLimitDeadlineResult.failed,
  );
  assert.equal(
    a.fanoutLimitDeadlineResult.deadlineExceeded,
    b.fanoutLimitDeadlineResult.deadlineExceeded,
  );
  // Loopback arrival order between the concurrent fast and
  // hanging requests is not pinned, so compare the recorded
  // paths as a sorted set, not in arrival order.
  assert.deepEqual(
    a.fanoutLimitCalls.map((call) => call.path).sort(),
    b.fanoutLimitCalls.map((call) => call.path).sort(),
  );
});

test("demo shows delivery jitter: jittered waits fall inside the spread windows, jitterMs 0 keeps the exact schedule, bodies and signatures unchanged", async () => {
  const {
    jitterResult,
    jitterSleeps,
    jitterCalls,
    jitterBodyVerifies,
    jitterExactResult,
    jitterExactSleeps,
    jitterExactCalls,
    jitterExactBodyVerifies,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: backoffMs 10, jitterMs 50,
  // retries 2, per-attempt timeout 10,000 ms, and the
  // 500/500/200 script on both paths.
  assert.equal(DEMO_JITTER_BACKOFF_MS, 10);
  assert.equal(DEMO_JITTER_MS, 50);
  assert.equal(DEMO_JITTER_RETRIES, 2);
  assert.equal(DEMO_JITTER_TIMEOUT_MS, 10_000);
  assert.deepEqual(DEMO_JITTER_SCRIPTED_STATUSES, [500, 500, 200]);

  // Both deliveries succeed on the third attempt.
  assert.deepEqual(jitterResult, { status: 200, attempts: 3 });
  assert.deepEqual(jitterExactResult, { status: 200, attempts: 3 });
  assert.equal(jitterCalls, 3);
  assert.equal(jitterExactCalls, 3);

  // The jittered waits are random draws, so only their
  // intervals are pinned: [backoff, backoff + jitter]
  // and [2 * backoff, 2 * backoff + jitter].
  assert.equal(jitterSleeps.length, 2);
  assert.ok(
    jitterSleeps[0]! >= 10 && jitterSleeps[0]! <= 60,
    `first jittered wait ${jitterSleeps[0]} must fall inside [10, 60]`,
  );
  assert.ok(
    jitterSleeps[1]! >= 20 && jitterSleeps[1]! <= 70,
    `second jittered wait ${jitterSleeps[1]} must fall inside [20, 70]`,
  );

  // The exact control is deterministic: the pure
  // exponential schedule, no spread at all.
  assert.deepEqual(jitterExactSleeps, [10, 20]);

  // Jitter spreads waits only: both paths' wire bodies
  // still verify under the demo secret (the demo itself
  // already asserted byte-identical bodies; the boolean
  // here is the receiver-side half of that proof).
  assert.equal(jitterBodyVerifies, true);
  assert.equal(jitterExactBodyVerifies, true);

  // The printed section follows the fan-out limit
  // section; the scheduler next-deadline segment
  // (backlog #846) follows it, so it is no longer the
  // demo's last section — and it prints only intervals,
  // never the random draws, for the jittered waits.
  const text = lines.join("\n");
  const header =
    "Settlement webhook delivery jitter (deliverSettlementWebhook jitterMs retry backoff over a loopback server):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Settlement webhook fan-out limits (deliverSettlementWebhookToMany maxEndpoints / overallDeadlineMs over a loopback server):",
      ),
    "delivery-jitter segment must follow the fan-out limit segment",
  );
  assert.ok(
    text.includes(
      `  jittered: ${DEMO_JITTER_PATH} answered 500, 500, 200 under backoffMs 10, jitterMs 50, retries 2 - result: status 200, attempts 3; the 2 backoff waits fell inside [10, 60] and [20, 70] (only the intervals are printed, never the random draws, so the output stays byte-identical across runs)`,
    ),
  );
  assert.ok(
    text.includes(
      `  exact: ${DEMO_JITTER_EXACT_PATH} answered 500, 500, 200 under backoffMs 10, jitterMs 0 - result: status 200, attempts 3; the 2 backoff waits were exactly [10, 20], the pure exponential schedule`,
    ),
  );
  assert.ok(
    text.includes(
      `  unchanged: 3 captured POSTs on each path carried byte-identical bodies and the X-Signature verifies over the wire body under the demo secret (jittered true, exact true) - jitter only spreads the waits, it never changes the signed payload or the eventId ${DEMO_WEBHOOK_EVENT_ID}`,
    ),
  );
});

test("demo delivery-jitter segment is deterministic: two runs print byte-identical jitter lines", async () => {
  const header =
    "Settlement webhook delivery jitter (deliverSettlementWebhook jitterMs retry backoff over a loopback server):";
  const schedulerHeader =
    "Scheduler next deadline (nextEscrowDeadline over a mixed batch):";
  // The jitter section no longer closes the demo: the
  // scheduler segment (backlog #846) follows it, so the
  // section runs from its header to the blank line
  // before the scheduler header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(schedulerHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Header + jittered + exact + unchanged; the random
  // draws are never printed, only their intervals, so
  // no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 4);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.jitterResult, b.jitterResult);
  assert.deepEqual(a.jitterExactResult, b.jitterExactResult);
  assert.deepEqual(a.jitterExactSleeps, b.jitterExactSleeps);
  assert.equal(a.jitterCalls, b.jitterCalls);
  assert.equal(a.jitterExactCalls, b.jitterExactCalls);
  assert.equal(a.jitterBodyVerifies, b.jitterBodyVerifies);
  assert.equal(a.jitterExactBodyVerifies, b.jitterExactBodyVerifies);
  // The jittered draws themselves are random: each run's
  // waits must fall inside the windows, but the two runs
  // need not agree on them.
  for (const sleeps of [a.jitterSleeps, b.jitterSleeps]) {
    assert.equal(sleeps.length, 2);
    assert.ok(sleeps[0]! >= 10 && sleeps[0]! <= 60);
    assert.ok(sleeps[1]! >= 20 && sleeps[1]! <= 70);
  }
});

test("demo shows scheduler next deadline: earliest upcoming wins, tie keeps input order, terminal/overdue/deadline-less/due-now excluded, no-candidate batch returns undefined", async () => {
  const {
    schedulerEscrowIds,
    schedulerWinnerId,
    schedulerWinnerDeadline,
    schedulerNoCandidate,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: fixed now 2026-03-09T09:00,
  // winner DEMO-SCHED-01 at 2026-03-12T09:00, tie on the
  // same deadline, terminal escrow earlier than the winner
  // yet excluded, due-now escrow exactly at `now`.
  assert.equal(DEMO_STALE_NOW, "2026-03-09T09:00:00.000Z");
  assert.equal(DEMO_SCHED_EARLIEST_ID, "DEMO-SCHED-01");
  assert.equal(DEMO_SCHED_EARLIEST_DEADLINE, "2026-03-12T09:00:00.000Z");
  assert.equal(DEMO_SCHED_TIE_DEADLINE, DEMO_SCHED_EARLIEST_DEADLINE);
  assert.equal(DEMO_SCHED_TERMINAL_DEADLINE, "2026-03-10T09:00:00.000Z");
  assert.equal(DEMO_SCHED_DUE_NOW_DEADLINE, DEMO_STALE_NOW);

  assert.deepEqual(schedulerEscrowIds, [
    DEMO_SCHED_EARLIEST_ID,
    DEMO_SCHED_TIE_ID,
    DEMO_SCHED_LATER_ID,
    DEMO_SCHED_OVERDUE_ID,
    DEMO_SCHED_NO_DEADLINE_ID,
    DEMO_SCHED_TERMINAL_ID,
    DEMO_SCHED_DUE_NOW_ID,
  ]);
  assert.equal(schedulerWinnerId, DEMO_SCHED_EARLIEST_ID);
  assert.equal(schedulerWinnerDeadline, DEMO_SCHED_EARLIEST_DEADLINE);
  assert.equal(schedulerNoCandidate, true);

  // The printed section is the demo's last section,
  // after the delivery-jitter section.
  const text = lines.join("\n");
  const header =
    "Scheduler next deadline (nextEscrowDeadline over a mixed batch):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Settlement webhook delivery jitter (deliverSettlementWebhook jitterMs retry backoff over a loopback server):",
      ),
    "scheduler segment must follow the delivery-jitter segment",
  );
  assert.ok(
    text.includes(
      `  fixed now: ${DEMO_STALE_NOW} — only non-terminal escrows with a deadline strictly in the future qualify; ties keep input order`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_EARLIEST_ID}: FUNDED, deadline ${DEMO_SCHED_EARLIEST_DEADLINE} — earliest upcoming, the scheduler wakes for this one`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_TIE_ID}: FUNDED, deadline ${DEMO_SCHED_TIE_DEADLINE} — same deadline as the winner, input order keeps the first`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_LATER_ID}: FUNDED, deadline ${DEMO_SCHED_LATER_DEADLINE} — upcoming but later, not earliest`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_OVERDUE_ID}: FUNDED, deadline ${DEMO_SCHED_OVERDUE_DEADLINE} — already past, belongs to expiredEscrows, not scheduled`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_NO_DEADLINE_ID}: FUNDED, no deadline — nothing to schedule`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_TERMINAL_ID}: RELEASED (terminal), deadline ${DEMO_SCHED_TERMINAL_DEADLINE} — future and earlier than the winner, yet excluded: a settled escrow's deadline schedules nothing`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SCHED_DUE_NOW_ID}: FUNDED, deadline ${DEMO_SCHED_DUE_NOW_DEADLINE} — due exactly now, not upcoming`,
    ),
  );
  assert.ok(
    text.includes(
      `  next: ${DEMO_SCHED_EARLIEST_ID} at ${DEMO_SCHED_EARLIEST_DEADLINE} — arm one timer for this deadline; when it fires, re-screen with expiredEscrows and expire via expireOverdueEscrows, so a deadline that moved (or an escrow that settled) between arming and firing cannot expire something that should no longer expire`,
    ),
  );
  assert.ok(
    text.includes(
      `  no candidate: the batch of only the four excluded escrows returns undefined — the scheduler arms nothing`,
    ),
  );
  assert.ok(
    text.includes(
      `  pure: the call dispatched nothing — all seven escrows keep their state and history length`,
    ),
  );
});

test("demo scheduler next-deadline segment is deterministic: two runs print byte-identical scheduler lines", async () => {
  const header =
    "Scheduler next deadline (nextEscrowDeadline over a mixed batch):";
  const warningHeader =
    "Deadline warning (escrowsApproachingDeadline over a mixed batch):";
  // The scheduler section runs from its header to the
  // deadline-warning header that now follows it (backlog
  // #887 inserts the warning segment between the scheduler
  // and refund-settlement segments).
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(warningHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Header + fixed-now + 7 member verdicts + next +
  // no-candidate + purity; every printed value is derived
  // from the pinned fixtures alone, so no normalization
  // is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 12);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.schedulerEscrowIds, b.schedulerEscrowIds);
  assert.equal(a.schedulerWinnerId, b.schedulerWinnerId);
  assert.equal(a.schedulerWinnerDeadline, b.schedulerWinnerDeadline);
  assert.equal(a.schedulerNoCandidate, b.schedulerNoCandidate);
});

test("demo shows deadline warning: 7-day window selects in-window and window-edge escrows, excludes terminal/overdue/deadline-less/due-now/beyond-window, zero window returns empty", async () => {
  const {
    warningEscrowIds,
    warningSelectedIds,
    warningWindowMs,
    warningZeroWindowEmpty,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: fixed now 2026-03-09T09:00,
  // 7-day window ending 2026-03-16T09:00 inclusive.
  assert.equal(DEMO_STALE_NOW, "2026-03-09T09:00:00.000Z");
  assert.equal(DEMO_WARN_WINDOW_MS, 7 * 24 * 3600_000);
  assert.equal(DEMO_WARN_IN_WINDOW_ID, "DEMO-WARN-01");
  assert.equal(DEMO_WARN_IN_WINDOW_DEADLINE, "2026-03-12T09:00:00.000Z");
  assert.equal(DEMO_WARN_EDGE_DEADLINE, "2026-03-16T09:00:00.000Z");
  assert.equal(DEMO_WARN_TERMINAL_DEADLINE, "2026-03-10T09:00:00.000Z");
  assert.equal(DEMO_WARN_DUE_NOW_DEADLINE, DEMO_STALE_NOW);

  assert.deepEqual(warningEscrowIds, [
    DEMO_WARN_IN_WINDOW_ID,
    DEMO_WARN_EDGE_ID,
    DEMO_WARN_BEYOND_ID,
    DEMO_WARN_TERMINAL_ID,
    DEMO_WARN_OVERDUE_ID,
    DEMO_WARN_NO_DEADLINE_ID,
    DEMO_WARN_DUE_NOW_ID,
  ]);
  assert.deepEqual(warningSelectedIds, [
    DEMO_WARN_IN_WINDOW_ID,
    DEMO_WARN_EDGE_ID,
  ]);
  assert.equal(warningWindowMs, DEMO_WARN_WINDOW_MS);
  assert.equal(warningZeroWindowEmpty, true);

  const text = lines.join("\n");
  const header =
    "Deadline warning (escrowsApproachingDeadline over a mixed batch):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Scheduler next deadline (nextEscrowDeadline over a mixed batch):",
      ),
    "deadline-warning segment must follow the scheduler segment",
  );
  assert.ok(
    text.indexOf(
      "Refund settlement (settleRefund on a refunded escrow):",
    ) > text.indexOf(header),
    "refund-settlement segment must follow the deadline-warning segment",
  );
  assert.ok(
    text.includes(
      `  fixed now: ${DEMO_STALE_NOW} — 7-day window (now, now + 7 days]: the lower bound is exclusive, the upper bound inclusive`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_IN_WINDOW_ID}: FUNDED, deadline ${DEMO_WARN_IN_WINDOW_DEADLINE} — inside the window, warn the parties now`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_EDGE_ID}: FUNDED, deadline ${DEMO_WARN_EDGE_DEADLINE} — exactly at now + 7 days, the inclusive upper bound, still warned`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_BEYOND_ID}: FUNDED, deadline ${DEMO_WARN_BEYOND_DEADLINE} — upcoming but beyond the window, not warned yet`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_TERMINAL_ID}: RELEASED (terminal), deadline ${DEMO_WARN_TERMINAL_DEADLINE} — inside the window, yet excluded: a settled escrow needs no warning`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_OVERDUE_ID}: FUNDED, deadline ${DEMO_WARN_OVERDUE_DEADLINE} — already past, belongs to expiredEscrows, not warned twice`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_NO_DEADLINE_ID}: FUNDED, no deadline — nothing to warn about`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_WARN_DUE_NOW_ID}: FUNDED, deadline ${DEMO_WARN_DUE_NOW_DEADLINE} — due exactly now, the exclusive lower bound, not approaching`,
    ),
  );
  assert.ok(
    text.includes(
      `  selected: ${DEMO_WARN_IN_WINDOW_ID} at ${DEMO_WARN_IN_WINDOW_DEADLINE}, ${DEMO_WARN_EDGE_ID} at ${DEMO_WARN_EDGE_DEADLINE} — nudge the parties for these two before their deadlines pass; when one passes, re-screen with expiredEscrows and expire via expireOverdueEscrows`,
    ),
  );
  assert.ok(
    text.includes(
      `  zero window: escrowsApproachingDeadline(batch, 0, now) returns [] — with no window, even an in-window deadline is not approaching`,
    ),
  );
  assert.ok(
    text.includes(
      `  pure: the call dispatched nothing — all seven escrows keep their state and history length`,
    ),
  );
});

test("demo deadline-warning segment is deterministic: two runs print byte-identical warning lines", async () => {
  const header =
    "Deadline warning (escrowsApproachingDeadline over a mixed batch):";
  const filterHeader =
    "Batch filters (escrowsByState / escrowsByActor / escrowsByEvent over a mixed batch):";
  // The warning section runs from its header to the
  // batch-filter header that now follows it (backlog #903
  // inserts the filter segment between the warning and
  // refund-settlement segments).
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(filterHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Header + fixed-now + 7 member verdicts + selected +
  // zero-window + purity; every printed value is derived
  // from the pinned fixtures alone, so no normalization
  // is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 12);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.warningEscrowIds, b.warningEscrowIds);
  assert.deepEqual(a.warningSelectedIds, b.warningSelectedIds);
  assert.equal(a.warningWindowMs, b.warningWindowMs);
  assert.equal(a.warningZeroWindowEmpty, b.warningZeroWindowEmpty);
});

test("demo shows batch filters: escrowsByActor slices by audit history, escrowsByEvent by event history, and escrowsByState by current state, orthogonally, with no actor attribution for anonymous work", async () => {
  const {
    filterEscrows,
    filterSponsorSelectedIds,
    filterCreatorSelectedIds,
    filterFundedSelectedIds,
    filterSubmittedSelectedIds,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: four escrows on fixed-literal
  // timestamps — sponsor-only FUNDED, both-actors
  // MILESTONE_SUBMITTED, anonymous FUNDED, twice-sponsor
  // MILESTONE_SUBMITTED.
  assert.equal(DEMO_FILTER_SPONSOR_ID, "DEMO-FILTER-01");
  assert.equal(DEMO_FILTER_SPONSOR_FUND_AT, "2026-03-08T09:00:00.000Z");
  assert.equal(DEMO_FILTER_BOTH_ID, "DEMO-FILTER-02");
  assert.equal(DEMO_FILTER_BOTH_SUBMIT_AT, "2026-03-08T10:00:00.000Z");
  assert.equal(DEMO_FILTER_ANONYMOUS_ID, "DEMO-FILTER-03");
  assert.equal(DEMO_FILTER_TWICE_ID, "DEMO-FILTER-04");
  assert.equal(DEMO_FILTER_TWICE_SUBMIT_AT, "2026-03-08T10:00:00.000Z");

  assert.deepEqual(
    filterEscrows.map((e) => e.id),
    [
      DEMO_FILTER_SPONSOR_ID,
      DEMO_FILTER_BOTH_ID,
      DEMO_FILTER_ANONYMOUS_ID,
      DEMO_FILTER_TWICE_ID,
    ],
  );
  assert.deepEqual(
    filterEscrows.map((e) => e.state),
    ["FUNDED", "MILESTONE_SUBMITTED", "FUNDED", "MILESTONE_SUBMITTED"],
  );
  assert.deepEqual(
    filterEscrows.map((e) => e.history.length),
    [1, 2, 1, 2],
  );
  assert.deepEqual(
    filterEscrows.map((e) =>
      [...new Set(e.history.map((h) => h.actor ?? "anonymous"))].join(", "),
    ),
    ["sponsor", "creator, sponsor", "anonymous", "sponsor"],
  );
  assert.deepEqual(filterSponsorSelectedIds, [
    DEMO_FILTER_SPONSOR_ID,
    DEMO_FILTER_BOTH_ID,
    DEMO_FILTER_TWICE_ID,
  ]);
  assert.deepEqual(filterCreatorSelectedIds, [DEMO_FILTER_BOTH_ID]);
  assert.deepEqual(filterFundedSelectedIds, [
    DEMO_FILTER_SPONSOR_ID,
    DEMO_FILTER_ANONYMOUS_ID,
  ]);
  assert.deepEqual(filterSubmittedSelectedIds, [
    DEMO_FILTER_BOTH_ID,
    DEMO_FILTER_TWICE_ID,
  ]);

  const text = lines.join("\n");
  const header =
    "Batch filters (escrowsByState / escrowsByActor / escrowsByEvent over a mixed batch):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Deadline warning (escrowsApproachingDeadline over a mixed batch):",
      ),
    "batch-filter segment must follow the deadline-warning segment",
  );
  assert.ok(
    text.indexOf("Refund settlement (settleRefund on a refunded escrow):") >
      text.indexOf(header),
    "refund-settlement segment must follow the batch-filter segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_FILTER_SPONSOR_ID}: FUNDED, actors sponsor — sponsor-touched, in the FUNDED slice`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_FILTER_BOTH_ID}: MILESTONE_SUBMITTED, actors creator, sponsor — touched by both actors, in neither actor's slice twice, outside the FUNDED slice`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_FILTER_ANONYMOUS_ID}: FUNDED, actors anonymous — in the FUNDED slice, but in no actor's slice: anonymous work is never attributed to anyone`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_FILTER_TWICE_ID}: MILESTONE_SUBMITTED, actors sponsor — two sponsor entries, yet it matches the sponsor filter exactly once`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsByActor(batch, "sponsor"): ${DEMO_FILTER_SPONSOR_ID}, ${DEMO_FILTER_BOTH_ID}, ${DEMO_FILTER_TWICE_ID} (3 escrows)`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsByActor(batch, "creator"): ${DEMO_FILTER_BOTH_ID} (1 escrow)`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsByEvent(batch, "SUBMIT_MILESTONE"): ${DEMO_FILTER_BOTH_ID}, ${DEMO_FILTER_TWICE_ID} (2 escrows) — the event lens reads history, not state: both submitters are MILESTONE_SUBMITTED now, but a RELEASED escrow that once submitted would still match`,
    ),
  );
  assert.ok(
    text.includes(
      `  contrast: escrowsByState(batch, "FUNDED"): ${DEMO_FILTER_SPONSOR_ID}, ${DEMO_FILTER_ANONYMOUS_ID} (2 escrows) — the three slices are orthogonal: DEMO-FILTER-03 is FUNDED but anonymous so no actor filter claims it, DEMO-FILTER-02 and DEMO-FILTER-04 are MILESTONE_SUBMITTED yet sponsor-touched, and DEMO-FILTER-04 matches once despite two sponsor entries`,
    ),
  );
  assert.ok(
    text.includes(
      `  pure: the calls dispatched nothing — all four escrows keep their state and history length`,
    ),
  );
});

test("demo batch-filter segment is deterministic: two runs print byte-identical filter lines", async () => {
  const header =
    "Batch filters (escrowsByState / escrowsByActor / escrowsByEvent over a mixed batch):";
  const refundHeader =
    "Combined filter + settlement aging (escrowsByFilters / settlementAging over a mixed batch):";
  // The filter section runs from its header to the
  // combined-filter header that follows it (backlog #1003
  // inserts the aging segment between the filter and
  // refund-settlement segments).
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(refundHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Header + 4 member verdicts + sponsor + creator + event +
  // contrast + purity; every printed value is derived
  // from the pinned fixtures alone, so no normalization
  // is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 10);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.filterEscrows.map((e) => e.id), [
    DEMO_FILTER_SPONSOR_ID,
    DEMO_FILTER_BOTH_ID,
    DEMO_FILTER_ANONYMOUS_ID,
    DEMO_FILTER_TWICE_ID,
  ]);
  assert.deepEqual(a.filterSponsorSelectedIds, b.filterSponsorSelectedIds);
  assert.deepEqual(a.filterCreatorSelectedIds, b.filterCreatorSelectedIds);
  assert.deepEqual(a.filterFundedSelectedIds, b.filterFundedSelectedIds);
  assert.deepEqual(
    a.filterSubmittedSelectedIds,
    b.filterSubmittedSelectedIds,
  );
});

test("demo shows combined filter + settlement aging: escrowsByFilters intersects state/actor/event in one pass and settlementAging buckets the same batch by locked-funds age", async () => {
  const {
    agingEscrows,
    agingCombinedSelectedIds,
    agingResult,
    agingOldestId,
    agingOldestAgeDays,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: disputed sponsor escrow funded
  // 2026-02-01 (36 days at the fixed now), mid-age sponsor
  // escrow funded 2026-02-25 (12 days), fresh creator escrow
  // funded 2026-03-05 (4 days), never-funded escrow — all
  // judged at the fixed DEMO_STALE_NOW, 2026-03-09T09:00.
  assert.equal(DEMO_AGING_DISPUTED_ID, "DEMO-AGING-01");
  assert.equal(DEMO_AGING_DISPUTED_FUND_AT, "2026-02-01T09:00:00.000Z");
  assert.equal(
    DEMO_AGING_DISPUTED_DISPUTE_AT,
    "2026-02-20T09:00:00.000Z",
  );
  assert.equal(DEMO_AGING_MID_ID, "DEMO-AGING-02");
  assert.equal(DEMO_AGING_MID_FUND_AT, "2026-02-25T09:00:00.000Z");
  assert.equal(DEMO_AGING_FRESH_ID, "DEMO-AGING-03");
  assert.equal(DEMO_AGING_FRESH_FUND_AT, "2026-03-05T09:00:00.000Z");
  assert.equal(DEMO_AGING_UNFUNDED_ID, "DEMO-AGING-04");
  assert.equal(DEMO_STALE_NOW, "2026-03-09T09:00:00.000Z");

  assert.deepEqual(
    agingEscrows.map((e) => e.id),
    [
      DEMO_AGING_DISPUTED_ID,
      DEMO_AGING_MID_ID,
      DEMO_AGING_FRESH_ID,
      DEMO_AGING_UNFUNDED_ID,
    ],
  );
  assert.deepEqual(
    agingEscrows.map((e) => e.state),
    ["DISPUTED", "FUNDED", "FUNDED", "CREATED"],
  );
  assert.deepEqual(
    agingEscrows.map((e) => e.history.length),
    [2, 1, 1, 0],
  );
  assert.deepEqual(agingCombinedSelectedIds, [DEMO_AGING_DISPUTED_ID]);
  assert.deepEqual(agingResult, {
    under7Days: [{ id: DEMO_AGING_FRESH_ID, ageDays: 4 }],
    days7To30: [{ id: DEMO_AGING_MID_ID, ageDays: 12 }],
    over30Days: [{ id: DEMO_AGING_DISPUTED_ID, ageDays: 36 }],
    unknown: [{ id: DEMO_AGING_UNFUNDED_ID }],
  });
  assert.equal(agingOldestId, DEMO_AGING_DISPUTED_ID);
  assert.equal(agingOldestAgeDays, 36);

  const text = lines.join("\n");
  const header =
    "Combined filter + settlement aging (escrowsByFilters / settlementAging over a mixed batch):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Batch filters (escrowsByState / escrowsByActor / escrowsByEvent over a mixed batch):",
      ),
    "combined-filter segment must follow the batch-filter segment",
  );
  assert.ok(
    text.indexOf("Refund settlement (settleRefund on a refunded escrow):") >
      text.indexOf(header),
    "refund-settlement segment must follow the combined-filter segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_AGING_DISPUTED_ID}: DISPUTED, funded ${DEMO_AGING_DISPUTED_FUND_AT}, disputed by sponsor — the only escrow that is DISPUTED, sponsor-touched, and ever disputed`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_AGING_MID_ID}: FUNDED, funded ${DEMO_AGING_MID_FUND_AT} — sponsor-touched but never disputed, so the combined filter skips it on the state and event axes`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_AGING_FRESH_ID}: FUNDED, funded ${DEMO_AGING_FRESH_FUND_AT} — creator-funded, 4 days old, so the combined filter skips it on the actor axis too`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_AGING_UNFUNDED_ID}: CREATED, never funded — no funding timestamp, so aging reports it unknown instead of silently dropping it`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsByFilters(batch, { state: "DISPUTED", actor: "sponsor", event: "DISPUTE" }): ${DEMO_AGING_DISPUTED_ID} (1 escrow) — the three axes intersect in one pass; "FUNDED and ever disputed" would be empty by construction, since DISPUTE moves an escrow out of FUNDED`,
    ),
  );
  assert.ok(
    text.includes(
      `  settlementAging(batch, ${DEMO_STALE_NOW}): under 7 days: ${DEMO_AGING_FRESH_ID} (4 days); 7–30 days: ${DEMO_AGING_MID_ID} (12 days); over 30 days: ${DEMO_AGING_DISPUTED_ID} (36 days); unknown: ${DEMO_AGING_UNFUNDED_ID}`,
    ),
  );
  assert.ok(
    text.includes(
      `  oldest unsettled funds: ${DEMO_AGING_DISPUTED_ID} at 36 days — chase the over-30-day bucket first`,
    ),
  );
  assert.ok(
    text.includes(
      `  pure: the calls dispatched nothing — all four escrows keep their state and history length`,
    ),
  );
});

test("demo shows settlement-reference filter: escrowsBySettlementRef slices the day-end batch by transfer, escrowsByFilters agrees on the settlementRef axis, and an unknown ref reads empty", async () => {
  const {
    settlementRefEscrows,
    settlementRefSharedSelectedIds,
    settlementRefOtherSelectedIds,
    settlementRefFiltersSelectedIds,
    settlementRefNoMatchEmpty,
    lines,
  } = await runDemo();

  // Hand-pinned fixture shape: the day-end batch (main released
  // without a ref, pending still FUNDED, dispute REFUNDED, DEMO-ESC-037
  // released with wire-2026-03-09-001, DEMO-ESC-038 released by
  // arbitration) plus two escrows driven here — DEMO-SETTLEMENT-REF-02
  // sharing DEMO-ESC-037's ref, DEMO-SETTLEMENT-REF-03 on its own ref.
  assert.equal(DEMO_SETTLEMENT_REF_SHARED_ID, "DEMO-SETTLEMENT-REF-02");
  assert.equal(
    DEMO_SETTLEMENT_REF_SHARED_FUND_AT,
    "2026-03-08T09:00:00.000Z",
  );
  assert.equal(
    DEMO_SETTLEMENT_REF_SHARED_SUBMIT_AT,
    "2026-03-08T10:00:00.000Z",
  );
  assert.equal(
    DEMO_SETTLEMENT_REF_SHARED_VERIFY_PASS_AT,
    "2026-03-08T11:00:00.000Z",
  );
  assert.equal(
    DEMO_SETTLEMENT_REF_SHARED_RELEASE_AT,
    "2026-03-08T12:00:00.000Z",
  );
  assert.equal(DEMO_SETTLEMENT_REF_OTHER_ID, "DEMO-SETTLEMENT-REF-03");
  assert.equal(DEMO_SETTLEMENT_REF_OTHER, "wire-2026-03-10-002");
  assert.equal(
    DEMO_SETTLEMENT_REF_OTHER_FUND_AT,
    "2026-03-08T09:00:00.000Z",
  );
  assert.equal(
    DEMO_SETTLEMENT_REF_OTHER_SUBMIT_AT,
    "2026-03-08T10:00:00.000Z",
  );
  assert.equal(
    DEMO_SETTLEMENT_REF_OTHER_VERIFY_PASS_AT,
    "2026-03-08T11:00:00.000Z",
  );
  assert.equal(
    DEMO_SETTLEMENT_REF_OTHER_RELEASE_AT,
    "2026-03-08T12:00:00.000Z",
  );
  assert.equal(DEMO_SETTLEMENT_REF_NO_MATCH, "wire-2026-03-11-999");

  assert.deepEqual(
    settlementRefEscrows.map((e) => e.id),
    [
      DEMO_ESCROW_ID,
      DEMO_PENDING_ESCROW_ID,
      DEMO_DISPUTE_ESCROW_ID,
      DEMO_UNRECONCILED_REF_ID,
      DEMO_UNRECONCILED_ARB_ID,
      DEMO_SETTLEMENT_REF_SHARED_ID,
      DEMO_SETTLEMENT_REF_OTHER_ID,
    ],
  );
  assert.deepEqual(
    settlementRefEscrows.map((e) => e.state),
    [
      "RELEASED",
      "FUNDED",
      "REFUNDED",
      "RELEASED",
      "RELEASED",
      "RELEASED",
      "RELEASED",
    ],
  );
  assert.deepEqual(
    settlementRefEscrows.map((e) => e.history.length),
    [4, 1, 4, 4, 4, 4, 4],
  );
  assert.deepEqual(settlementRefSharedSelectedIds, [
    DEMO_UNRECONCILED_REF_ID,
    DEMO_SETTLEMENT_REF_SHARED_ID,
  ]);
  assert.deepEqual(settlementRefOtherSelectedIds, [
    DEMO_SETTLEMENT_REF_OTHER_ID,
  ]);
  assert.deepEqual(
    settlementRefFiltersSelectedIds,
    settlementRefSharedSelectedIds,
  );
  assert.equal(settlementRefNoMatchEmpty, true);

  const text = lines.join("\n");
  const header =
    "Settlement-reference filter (escrowsBySettlementRef over the day-end batch):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Combined filter + settlement aging (escrowsByFilters / settlementAging over a mixed batch):",
      ),
    "settlement-reference-filter segment must follow the combined-filter segment",
  );
  assert.ok(
    text.indexOf("Refund settlement (settleRefund on a refunded escrow):") >
      text.indexOf(header),
    "refund-settlement segment must follow the settlement-reference-filter segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_UNRECONCILED_REF_ID}: RELEASED with settlementRef ${DEMO_UNRECONCILED_REF_SETTLEMENT_REF} — the first escrow settled under this transfer`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SETTLEMENT_REF_SHARED_ID}: RELEASED with the same settlementRef ${DEMO_UNRECONCILED_REF_SETTLEMENT_REF} — one transfer can settle several escrows`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SETTLEMENT_REF_OTHER_ID}: RELEASED with settlementRef ${DEMO_SETTLEMENT_REF_OTHER} — a different transfer, a different slice`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsBySettlementRef(batch, "${DEMO_UNRECONCILED_REF_SETTLEMENT_REF}"): ${DEMO_UNRECONCILED_REF_ID}, ${DEMO_SETTLEMENT_REF_SHARED_ID} (2 escrows) — the shared ref selects both escrows in input order`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsBySettlementRef(batch, "${DEMO_SETTLEMENT_REF_OTHER}"): ${DEMO_SETTLEMENT_REF_OTHER_ID} (1 escrow)`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrowsByFilters(batch, { settlementRef: "${DEMO_UNRECONCILED_REF_SETTLEMENT_REF}" }): ${DEMO_UNRECONCILED_REF_ID}, ${DEMO_SETTLEMENT_REF_SHARED_ID} — the combined filter's settlementRef axis agrees with the single-axis selector`,
    ),
  );
  assert.ok(
    text.includes(
      `  no match: escrowsBySettlementRef(batch, "${DEMO_SETTLEMENT_REF_NO_MATCH}") returns [] — an unknown ref is an empty list, not an error`,
    ),
  );
  assert.ok(
    text.includes(
      `  never matches: ${DEMO_ESCROW_ID} released without a ref and ${DEMO_UNRECONCILED_ARB_ID} released by arbitration (ARBITRATE_RELEASE) — no RELEASE entry, no ref, so neither slice claims them`,
    ),
  );
  assert.ok(
    text.includes(
      `  pure: the calls dispatched nothing — all seven escrows keep their state and history length`,
    ),
  );
});

test("demo settlement-reference-filter segment is deterministic: two runs print byte-identical settlement-ref lines", async () => {
  const header =
    "Settlement-reference filter (escrowsBySettlementRef over the day-end batch):";
  const refundHeader =
    "Refund settlement (settleRefund on a refunded escrow):";
  // The settlement-ref section runs from its header to the
  // refund-settlement header that follows it (backlog #1233
  // inserts the section between the combined-filter and
  // refund-settlement segments).
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(refundHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Header + 3 member verdicts + shared + other + filters +
  // no-match + never-matches + purity; every printed value is
  // derived from the pinned fixtures alone, so no normalization
  // is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 10);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.settlementRefEscrows.map((e) => e.id),
    b.settlementRefEscrows.map((e) => e.id),
  );
  assert.deepEqual(
    a.settlementRefSharedSelectedIds,
    b.settlementRefSharedSelectedIds,
  );
  assert.deepEqual(
    a.settlementRefOtherSelectedIds,
    b.settlementRefOtherSelectedIds,
  );
  assert.deepEqual(
    a.settlementRefFiltersSelectedIds,
    b.settlementRefFiltersSelectedIds,
  );
  assert.equal(a.settlementRefNoMatchEmpty, b.settlementRefNoMatchEmpty);
});

test("demo combined-filter + settlement-aging segment is deterministic: two runs print byte-identical aging lines", async () => {
  const header =
    "Combined filter + settlement aging (escrowsByFilters / settlementAging over a mixed batch):";
  const refundHeader =
    "Settlement-reference filter (escrowsBySettlementRef over the day-end batch):";
  // The aging section runs from its header to the
  // settlement-reference-filter header that follows it (backlog
  // #1233 inserts the settlement-ref segment between the aging
  // and refund-settlement segments).
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header), ls.indexOf(refundHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Header + 4 member verdicts + combined + aging + oldest +
  // purity; every printed value is derived from the pinned
  // fixtures alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 9);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(
    a.agingEscrows.map((e) => e.id),
    b.agingEscrows.map((e) => e.id),
  );
  assert.deepEqual(
    a.agingCombinedSelectedIds,
    b.agingCombinedSelectedIds,
  );
  assert.deepEqual(a.agingResult, b.agingResult);
  assert.equal(a.agingOldestId, b.agingOldestId);
  assert.equal(a.agingOldestAgeDays, b.agingOldestAgeDays);
});

test("demo shows refund settlement: settleRefund on a REFUNDED escrow returns the full deposit to the sponsor and balances", async () => {
  const { refundEscrow, refundSettlement, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: DEMO-ESC-028 funded with the
  // golden deposit, walked to REFUNDED via quorum arbitration,
  // settled with settleRefund — no fee on a refund.
  assert.equal(DEMO_REFUND_ESCROW_ID, "DEMO-ESC-028");
  assert.equal(DEMO_REFUND_FUND_AT, "2026-03-10T09:00:00.000Z");
  assert.equal(DEMO_REFUND_SUBMIT_AT, "2026-03-10T10:00:00.000Z");
  assert.equal(DEMO_REFUND_VERIFY_FAIL_AT, "2026-03-11T09:00:00.000Z");
  assert.equal(DEMO_REFUND_ARBITRATION_AT, "2026-03-11T10:00:00.000Z");
  assert.equal(
    DEMO_REFUND_QUORUM_NOW_MS,
    Date.parse("2026-03-11T09:30:00.000Z"),
  );

  assert.equal(refundEscrow.id, DEMO_REFUND_ESCROW_ID);
  assert.equal(refundEscrow.state, "REFUNDED");
  assert.equal(refundEscrow.isTerminal, true);
  assert.deepEqual(refundEscrow.history.map((h) => h.event), [
    "FUND",
    "SUBMIT_MILESTONE",
    "VERIFY_FAIL",
    "ARBITRATE_REFUND",
  ]);
  assert.deepEqual(refundSettlement, {
    deposit: 10630,
    sponsor: 10630,
    creator: 0,
    platform: 0,
    referrer: 0,
    totalOutflow: 10630,
    balanced: true,
  });

  // The printed section follows the scheduler segment and is
  // itself followed by the reconciliation segment.
  const header = "Refund settlement (settleRefund on a refunded escrow):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Scheduler next deadline (nextEscrowDeadline over a mixed batch):",
      ),
    "refund-settlement segment must follow the scheduler segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_REFUND_ESCROW_ID}: DISPUTED -> REFUNDED via quorum arbitration (${DEMO_QUORUM_THRESHOLD}-of-${DEMO_QUORUM_SIGNERS.length}) — the REFUNDED path the dispute branch settles only through its report`,
    ),
  );
  assert.ok(
    text.includes(
      `  deposit: 10630 — settleRefund returns it in full, no fee deducted (the 5% pro fee is a release-time charge)`,
    ),
  );
  assert.ok(
    text.includes(`  sponsor: +10630 / creator: 0 / platform: 0 / referrer: 0`),
  );
  assert.ok(
    text.includes(
      `  totalOutflow: 10630 — balanced: true (outflow equals the deposit exactly)`,
    ),
  );
});

test("demo refund-settlement segment is deterministic: two runs print byte-identical refund lines", async () => {
  const header = "Refund settlement (settleRefund on a refunded escrow):";
  const partialReleaseHeader =
    "Partial release (settlePartialRelease on the golden deposit, in two tranches):";
  // The refund section runs from the blank line before its header
  // to the blank line before the partial-release header that now
  // follows it.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(partialReleaseHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + path + deposit + parties + balanced;
  // every printed value derives from the pinned fixtures
  // alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.refundSettlement, b.refundSettlement);
  assert.equal(a.refundEscrow.state, b.refundEscrow.state);
});

test("demo shows partial release: settlePartialRelease splits the golden deposit into two tranches whose fees and nets sum to the single-release split", async () => {
  const { partialReleaseGross, partialReleaseFirst, partialReleaseSecond, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: gross 10630 released as 4252 (40%)
  // then the remaining 6378, each tranche charged the 5% pro fee
  // on its own released amount only.
  assert.equal(partialReleaseGross, 10630);
  assert.deepEqual(partialReleaseFirst, {
    released: 4252,
    proFee: 212.6,
    referralCredits: 0,
    net: 4039.4,
    remaining: 6378,
  });
  assert.deepEqual(partialReleaseSecond, {
    released: 6378,
    proFee: 318.9,
    referralCredits: 0,
    net: 6059.1,
    remaining: 0,
  });

  // The two tranches together cost exactly what one full release
  // costs — splitting never double-charges the fee — cross-checked
  // against the library, never hand-typed into the demo.
  const whole = settleRelease({
    gross: partialReleaseGross,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  assert.equal(
    partialReleaseFirst.proFee + partialReleaseSecond.proFee,
    whole.proFee,
  );
  assert.equal(
    partialReleaseFirst.net + partialReleaseSecond.net,
    whole.net,
  );

  // The printed section follows the refund-settlement segment and
  // is itself followed by the reconciliation segment.
  const header =
    "Partial release (settlePartialRelease on the golden deposit, in two tranches):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Refund settlement (settleRefund on a refunded escrow):",
      ),
    "partial-release segment must follow the refund-settlement segment",
  );
  assert.ok(
    text.indexOf(
      "Settlement reconciliation (reconcileSettlements against an external ledger):",
    ) > text.indexOf(header),
    "reconciliation segment must follow the partial-release segment",
  );
  assert.ok(
    text.includes(
      "  first tranche: released 4252 of gross 10630 (40%) — proFee 212.6, net 4039.4, remaining 6378",
    ),
  );
  assert.ok(
    text.includes(
      "  second tranche: released 6378 of remaining 6378 — proFee 318.9, net 6059.1, remaining 0",
    ),
  );
  assert.ok(
    text.includes(
      "  total: proFee 531.5, net 10098.5 — identical to one settleRelease(gross 10630): splitting a release never double-charges the fee",
    ),
  );
});

test("demo partial-release segment is deterministic: two runs print byte-identical partial-release lines", async () => {
  const header =
    "Partial release (settlePartialRelease on the golden deposit, in two tranches):";
  const batchHeader =
    "Cumulative partial release (settlePartialReleases on the golden deposit, in one batch):";
  // The partial-release section runs from the blank line before its
  // header to the blank line before the cumulative batch header
  // that now follows it.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(batchHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + first tranche + second tranche + total;
  // every printed value derives from the pinned fixtures alone,
  // so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.partialReleaseFirst, b.partialReleaseFirst);
  assert.deepEqual(a.partialReleaseSecond, b.partialReleaseSecond);
});

test("demo shows cumulative partial release: settlePartialReleases settles the golden deposit in one batch and refuses an over-paying batch", async () => {
  const {
    partialReleaseFirst,
    partialReleaseSecond,
    partialReleasesBatch,
    partialReleasesGuardEscrow,
    partialReleasesGuardError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: the same golden deposit settled as
  // one batch [4252, 6378], each tranche identical to the matching
  // single-helper call — the batch path cannot drift from it.
  assert.deepEqual(partialReleasesBatch, {
    gross: 10630,
    releases: [
      {
        released: 4252,
        proFee: 212.6,
        referralCredits: 0,
        net: 4039.4,
        remaining: 6378,
      },
      {
        released: 6378,
        proFee: 318.9,
        referralCredits: 0,
        net: 6059.1,
        remaining: 0,
      },
    ],
    totalReleased: 10630,
    totalProFee: 531.5,
    totalReferralCredits: 0,
    totalNet: 10098.5,
    remaining: 0,
  });
  assert.deepEqual(partialReleasesBatch.releases[0], partialReleaseFirst);
  assert.deepEqual(partialReleasesBatch.releases[1], partialReleaseSecond);

  // The totals sum back to the single-release split, cross-checked
  // against the library, never hand-typed into the demo.
  const whole = settleRelease({
    gross: partialReleasesBatch.gross,
    proFeeBps: DEMO_PRO_FEE_BPS,
  });
  assert.equal(partialReleasesBatch.totalProFee, whole.proFee);
  assert.equal(partialReleasesBatch.totalNet, whole.net);

  // Guard half: 600 + 600 against a gross of 1000 is refused as a
  // whole with the cumulative figures in the error — and the
  // escrow the batch was attempted against stays untouched.
  assert.equal(DEMO_PARTIAL_RELEASES_GUARD_ID, "DEMO-ESC-036");
  assert.equal(
    DEMO_PARTIAL_RELEASES_GUARD_FUND_AT,
    "2026-03-17T09:00:00.000Z",
  );
  assert.equal(
    partialReleasesGuardError,
    "cumulative released 1200 exceeds gross 1000 (release 2 of 2: 600 would bring the total to 1200)",
  );
  assert.equal(partialReleasesGuardEscrow.id, DEMO_PARTIAL_RELEASES_GUARD_ID);
  assert.equal(partialReleasesGuardEscrow.state, "FUNDED");
  assert.deepEqual(
    partialReleasesGuardEscrow.history.map((h) => h.event),
    ["FUND"],
  );
  // The same over-paying batch refused by the library directly —
  // the demo's printed error is the library's own message, not a
  // hand-typed string.
  assert.throws(
    () =>
      settlePartialReleases({
        gross: 1000,
        releases: [600, 600],
        proFeeBps: DEMO_PRO_FEE_BPS,
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.message === partialReleasesGuardError,
  );

  // The printed section follows the single-helper partial-release
  // segment and is itself followed by the partial-release report.
  const header =
    "Cumulative partial release (settlePartialReleases on the golden deposit, in one batch):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Partial release (settlePartialRelease on the golden deposit, in two tranches):",
      ),
    "cumulative batch segment must follow the partial-release segment",
  );
  assert.ok(
    text.indexOf(
      "Partial-release settlement report (buildSettlementReport with partialRelease on a funded escrow):",
    ) > text.indexOf(header),
    "partial-release report must follow the cumulative batch segment",
  );
  assert.ok(
    text.includes(
      "  batch: releases [4252, 6378] of gross 10630 — proFee 212.6 + 318.9 = 531.5, net 4039.4 + 6059.1 = 10098.5, remaining 0",
    ),
  );
  assert.ok(
    text.includes(
      "  identical to the two settlePartialRelease tranches above — the batch path cannot drift from the single path",
    ),
  );
  assert.ok(
    text.includes(
      "  guard: releases [600, 600] against gross 1000 refused as a whole — cumulative released 1200 exceeds gross 1000 (release 2 of 2: 600 would bring the total to 1200)",
    ),
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-036 stays FUNDED with only its FUND entry — a refused batch settles nothing",
    ),
  );
});

test("demo cumulative partial-release segment is deterministic: two runs print byte-identical batch lines", async () => {
  const header =
    "Cumulative partial release (settlePartialReleases on the golden deposit, in one batch):";
  const reportHeader =
    "Partial-release settlement report (buildSettlementReport with partialRelease on a funded escrow):";
  // The batch section runs from the blank line before its header
  // to the blank line before the partial-release report header
  // that now follows it.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(reportHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + batch + identical + guard + untouched;
  // every printed value derives from the pinned fixtures alone,
  // so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.partialReleasesBatch, b.partialReleasesBatch);
  assert.equal(a.partialReleasesGuardError, b.partialReleasesGuardError);
  assert.equal(
    a.partialReleasesGuardEscrow.state,
    b.partialReleasesGuardEscrow.state,
  );
});

test("demo shows partial-release settlement report: buildSettlementReport on a funded escrow reports the first tranche with the remainder still locked", async () => {
  const {
    partialReleaseFirst,
    partialReleaseReportEscrow,
    partialReleaseReport,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: DEMO-ESC-035 funded on the golden
  // deposit and left FUNDED, reported on the same first 4,252
  // tranche the partial-release segment settles.
  assert.equal(DEMO_PARTIAL_RELEASE_REPORT_ID, "DEMO-ESC-035");
  assert.equal(
    DEMO_PARTIAL_RELEASE_REPORT_FUND_AT,
    "2026-03-16T09:00:00.000Z",
  );

  assert.equal(partialReleaseReportEscrow.id, DEMO_PARTIAL_RELEASE_REPORT_ID);
  assert.equal(partialReleaseReportEscrow.state, "FUNDED");
  assert.deepEqual(
    partialReleaseReportEscrow.history.map((h) => h.event),
    ["FUND"],
  );

  assert.equal(partialReleaseReport.outcome, "partially-released");
  assert.equal(partialReleaseReport.remaining, 6378);
  // The report's slice is the pure function's first tranche,
  // byte for byte — the report can never drift from it.
  assert.deepEqual(partialReleaseReport.partialSettlement, {
    released: 4252,
    proFee: 212.6,
    referralCredits: 0,
    net: 4039.4,
    remaining: 6378,
  });
  assert.deepEqual(partialReleaseReport.partialSettlement, partialReleaseFirst);
  // Ledger over the full deposit, so the report still balances:
  // the sponsor's outflow is the whole locked deposit, the
  // sponsor's inflow is the amount still held, and the released
  // slice flows out to creator / platform exactly as a full
  // release would split it.
  assert.deepEqual(
    partialReleaseReport.parties.map((p) => [
      p.party,
      p.inflow,
      p.outflow,
      p.net,
    ]),
    [
      ["sponsor", 6378, 10630, -4252],
      ["creator", 4039.4, 0, 4039.4],
      ["platform", 212.6, 0, 212.6],
      ["referrer", 0, 0, 0],
    ],
  );
  assert.equal(partialReleaseReport.totalInflow, 10630);
  assert.equal(partialReleaseReport.totalOutflow, 10630);
  assert.equal(partialReleaseReport.balanced, true);

  // The printed section follows the partial-release segment and
  // is itself followed by the reconciliation segment.
  const header =
    "Partial-release settlement report (buildSettlementReport with partialRelease on a funded escrow):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Partial release (settlePartialRelease on the golden deposit, in two tranches):",
      ),
    "partial-release report segment must follow the partial-release segment",
  );
  assert.ok(
    text.indexOf(
      "Settlement reconciliation (reconcileSettlements against an external ledger):",
    ) > text.indexOf(header),
    "reconciliation segment must follow the partial-release report segment",
  );
  assert.ok(
    text.includes(
      "  DEMO-ESC-035: outcome partially-released — the first 4252 tranche of the golden deposit 10630, escrow stays FUNDED",
    ),
  );
  assert.ok(
    text.includes(
      "  slice: released 4252 — proFee 212.6, net 4039.4, remaining 6378",
    ),
  );
  assert.ok(
    text.includes(
      "  sponsor: inflow 6378 (still locked) / outflow 10630 (the whole deposit left the sponsor)",
    ),
  );
  assert.ok(
    text.includes(
      "  creator: inflow 4039.4 / outflow 0 — platform: inflow 212.6 / outflow 0 — referrer: inflow 0 / outflow 0",
    ),
  );
  assert.ok(
    text.includes(
      "  totalInflow: 10630 — totalOutflow: 10630 — balanced: true (the report balances over the full deposit)",
    ),
  );
});

test("demo partial-release settlement-report segment is deterministic: two runs print byte-identical report lines", async () => {
  const header =
    "Partial-release settlement report (buildSettlementReport with partialRelease on a funded escrow):";
  const reconcileHeader =
    "Settlement reconciliation (reconcileSettlements against an external ledger):";
  // The report section runs from the blank line before its header
  // to the blank line before the reconciliation header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(reconcileHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + outcome + slice + sponsor + parties +
  // totals; every printed value derives from the pinned fixtures
  // alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.partialReleaseReport, b.partialReleaseReport);
  assert.equal(a.partialReleaseReportEscrow.state, b.partialReleaseReportEscrow.state);
});

test("demo shows settlement reconciliation: reconcileSettlements pairs three reports against an external ledger into all four groups", async () => {
  const { reconcileResult, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: DEMO-ESC-029 released on the golden
  // deposit and agreeing with its ledger row; DEMO-ESC-030 expired
  // on a small 1,100 deposit with no ledger row; DEMO-ESC-031
  // released on the golden deposit but disagreeing with its ledger
  // row; DEMO-ESC-032 on the ledger only.
  assert.equal(DEMO_RECONCILE_MATCHED_ID, "DEMO-ESC-029");
  assert.equal(DEMO_RECONCILE_REPORT_ONLY_ID, "DEMO-ESC-030");
  assert.equal(DEMO_RECONCILE_MISMATCH_ID, "DEMO-ESC-031");
  assert.equal(DEMO_RECONCILE_LEDGER_ONLY_ID, "DEMO-ESC-032");
  assert.equal(DEMO_RECONCILE_FUND_AT, "2026-03-12T09:00:00.000Z");
  assert.equal(DEMO_RECONCILE_SUBMIT_AT, "2026-03-12T10:00:00.000Z");
  assert.equal(DEMO_RECONCILE_VERIFY_PASS_AT, "2026-03-13T09:00:00.000Z");
  assert.equal(DEMO_RECONCILE_RELEASE_AT, "2026-03-13T10:00:00.000Z");
  assert.equal(DEMO_RECONCILE_EXPIRE_AT, "2026-03-13T09:00:00.000Z");
  assert.equal(DEMO_RECONCILE_LEDGER_MISMATCH_AMOUNT, 10000);
  assert.equal(DEMO_RECONCILE_LEDGER_ONLY_AMOUNT, 500);

  assert.deepEqual(
    reconcileResult.matched.map((r) => r.escrowId),
    [DEMO_RECONCILE_MATCHED_ID],
  );
  assert.equal(reconcileResult.matched[0]!.totalOutflow, 10630);
  assert.deepEqual(
    reconcileResult.reportOnly.map((r) => r.escrowId),
    [DEMO_RECONCILE_REPORT_ONLY_ID],
  );
  assert.equal(reconcileResult.reportOnly[0]!.totalOutflow, 1100);
  assert.equal(reconcileResult.reportOnly[0]!.outcome, "expired");
  assert.deepEqual(
    reconcileResult.ledgerOnly.map((r) => r.escrowId),
    [DEMO_RECONCILE_LEDGER_ONLY_ID],
  );
  assert.equal(reconcileResult.ledgerOnly[0]!.amount, 500);
  assert.equal(reconcileResult.amountMismatch.length, 1);
  assert.equal(
    reconcileResult.amountMismatch[0]!.report.escrowId,
    DEMO_RECONCILE_MISMATCH_ID,
  );
  assert.equal(reconcileResult.amountMismatch[0]!.reportAmount, 10630);
  assert.equal(reconcileResult.amountMismatch[0]!.ledgerAmount, 10000);

  // The printed section follows the refund-settlement segment and
  // is itself followed by the snapshot-comparison segment.
  const header =
    "Settlement reconciliation (reconcileSettlements against an external ledger):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Refund settlement (settleRefund on a refunded escrow):",
      ),
    "reconciliation segment must follow the refund-settlement segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_RECONCILE_MATCHED_ID}: matched — report outflow 10630, ledger 10630`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_RECONCILE_REPORT_ONLY_ID}: report-only — settled 1100, no ledger row carries it`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_RECONCILE_MISMATCH_ID}: amount mismatch — report 10630 vs ledger 10000`,
    ),
  );
  assert.ok(
    text.includes(
      `  ${DEMO_RECONCILE_LEDGER_ONLY_ID}: ledger-only — ledger paid 500, no report accounts for it`,
    ),
  );
  assert.ok(
    text.includes(
      "  groups: matched 1, report-only 1, ledger-only 1, amount mismatch 1 — matched outflow 10630",
    ),
  );
});

test("demo settlement-reconciliation segment is deterministic: two runs print byte-identical reconciliation lines", async () => {
  const header =
    "Settlement reconciliation (reconcileSettlements against an external ledger):";
  const snapshotHeader =
    "Snapshot comparison (diffEscrowSnapshots between two snapshots of one escrow):";
  // The reconciliation section runs from the blank line before its
  // header to the blank line before the snapshot-comparison header
  // that now closes the demo.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(snapshotHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + four group lines + summary; every printed
  // value derives from the pinned fixtures alone, so no
  // normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.reconcileResult, b.reconcileResult);
});

test("demo shows snapshot comparison: diffEscrowSnapshots reports the state change and appended entry, {} for identical snapshots, and a pinned cross-escrow rejection", async () => {
  const {
    snapshotDiffEscrow,
    snapshotDiff,
    snapshotDiffIdentical,
    snapshotDiffCrossIdError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixture shape: DEMO-ESC-033 funded, then advanced
  // one step to MILESTONE_SUBMITTED between its two snapshots;
  // DEMO-ESC-034 is the different escrow for the negative example.
  assert.equal(DEMO_SNAPSHOT_DIFF_ID, "DEMO-ESC-033");
  assert.equal(DEMO_SNAPSHOT_DIFF_OTHER_ID, "DEMO-ESC-034");
  assert.equal(DEMO_SNAPSHOT_DIFF_FUND_AT, "2026-03-14T09:00:00.000Z");
  assert.equal(DEMO_SNAPSHOT_DIFF_SUBMIT_AT, "2026-03-14T10:00:00.000Z");

  assert.equal(snapshotDiffEscrow.id, DEMO_SNAPSHOT_DIFF_ID);
  assert.equal(snapshotDiffEscrow.state, "MILESTONE_SUBMITTED");
  assert.deepEqual(snapshotDiffEscrow.history.map((h) => h.event), [
    "FUND",
    "SUBMIT_MILESTONE",
  ]);
  assert.deepEqual(snapshotDiff.stateChanged, {
    from: "FUNDED",
    to: "MILESTONE_SUBMITTED",
  });
  assert.equal(snapshotDiff.deadlineChanged, undefined);
  assert.equal(snapshotDiff.rolePolicyChanged, undefined);
  assert.equal(snapshotDiff.historyAppended?.fromSeq, 2);
  assert.equal(snapshotDiff.historyAppended?.toSeq, 2);
  assert.equal(snapshotDiff.historyAppended?.entries.length, 1);
  assert.equal(snapshotDiff.historyAppended?.entries[0]!.event, "SUBMIT_MILESTONE");
  assert.deepEqual(snapshotDiffIdentical, {});
  assert.equal(
    snapshotDiffCrossIdError,
    `snapshot diff failed: cannot diff snapshots of different escrows ("DEMO-ESC-033" vs "DEMO-ESC-034")`,
  );

  // The printed section follows the settlement-reconciliation
  // segment and precedes the webhook-outbox segment.
  const header =
    "Snapshot comparison (diffEscrowSnapshots between two snapshots of one escrow):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Settlement reconciliation (reconcileSettlements against an external ledger):",
      ),
    "snapshot-comparison segment must follow the reconciliation segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_SNAPSHOT_DIFF_ID}: FUNDED -> MILESTONE_SUBMITTED — stateChanged, history appended seq 2..2 (SUBMIT_MILESTONE)`,
    ),
  );
  assert.ok(
    text.includes(`  identical snapshots: {} — no change key reported`),
  );
  assert.ok(
    text.includes(
      `  cross-escrow diff rejected: snapshot diff failed: cannot diff snapshots of different escrows ("DEMO-ESC-033" vs "DEMO-ESC-034")`,
    ),
  );
});

test("demo snapshot-comparison segment is deterministic: two runs print byte-identical snapshot lines", async () => {
  const header =
    "Snapshot comparison (diffEscrowSnapshots between two snapshots of one escrow):";
  const quorumDiffHeader =
    "Quorum snapshot comparison (diffQuorumSnapshots between two snapshots of one quorum):";
  // The snapshot section is followed by the quorum-snapshot-
  // comparison section, so it runs from the blank line before its
  // header to the blank line before the quorum header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(quorumDiffHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + change line + identical line + rejection
  // line; every printed value derives from the pinned fixtures
  // alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.snapshotDiff, b.snapshotDiff);
  assert.deepEqual(a.snapshotDiffIdentical, b.snapshotDiffIdentical);
  assert.equal(a.snapshotDiffCrossIdError, b.snapshotDiffCrossIdError);
});

test("demo shows quorum snapshot comparison: diffQuorumSnapshots reports the charter drift with approvals unchanged, and { approvalsChanged: false } for identical snapshots", async () => {
  const { quorumSnapshotDiff, quorumSnapshotDiffIdentical, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures: 3-of-5 with a 1-hour window vs 4-of-5
  // with arb-6 added and a 2-hour window; the same two votes at
  // the same fixed timestamps in both snapshots.
  assert.deepEqual(DEMO_QUORUM_DIFF_SIGNERS_BEFORE, [
    "arb-1",
    "arb-2",
    "arb-3",
    "arb-4",
    "arb-5",
  ]);
  assert.deepEqual(DEMO_QUORUM_DIFF_SIGNERS_AFTER, [
    "arb-1",
    "arb-2",
    "arb-3",
    "arb-4",
    "arb-5",
    "arb-6",
  ]);
  assert.equal(DEMO_QUORUM_DIFF_THRESHOLD_BEFORE, 3);
  assert.equal(DEMO_QUORUM_DIFF_THRESHOLD_AFTER, 4);
  assert.equal(DEMO_QUORUM_DIFF_MAX_AGE_BEFORE_MS, 3_600_000);
  assert.equal(DEMO_QUORUM_DIFF_MAX_AGE_AFTER_MS, 7_200_000);
  assert.deepEqual(DEMO_QUORUM_DIFF_APPROVAL_ATS, [
    "2026-03-14T09:00:00.000Z",
    "2026-03-14T09:05:00.000Z",
  ]);

  // Exactly the three charter keys, and no approval key: the
  // charter moved, no vote did.
  assert.deepEqual(quorumSnapshotDiff.thresholdChanged, {
    from: 3,
    to: 4,
  });
  assert.deepEqual(quorumSnapshotDiff.signersChanged, {
    from: ["arb-1", "arb-2", "arb-3", "arb-4", "arb-5"],
    to: ["arb-1", "arb-2", "arb-3", "arb-4", "arb-5", "arb-6"],
  });
  assert.deepEqual(quorumSnapshotDiff.maxApprovalAgeMsChanged, {
    from: 3_600_000,
    to: 7_200_000,
  });
  assert.equal(quorumSnapshotDiff.approvalsChanged, false);
  assert.equal(quorumSnapshotDiff.approvalsAdded, undefined);
  assert.equal(quorumSnapshotDiff.approvalsRemoved, undefined);
  assert.equal(quorumSnapshotDiff.approvalsModified, undefined);
  // The identical pair reports the always-present master switch,
  // not the empty object diffEscrowSnapshots returns.
  assert.deepEqual(quorumSnapshotDiffIdentical, {
    approvalsChanged: false,
  });

  // The printed section follows the escrow snapshot-comparison
  // segment and precedes the webhook-outbox segment.
  const header =
    "Quorum snapshot comparison (diffQuorumSnapshots between two snapshots of one quorum):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Snapshot comparison (diffEscrowSnapshots between two snapshots of one escrow):",
      ),
    "quorum-snapshot-comparison segment must follow the snapshot-comparison segment",
  );
  assert.ok(
    text.indexOf(header) <
      text.indexOf(
        "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):",
      ),
    "quorum-snapshot-comparison segment must precede the webhook-outbox segment",
  );
  assert.ok(
    text.includes(
      "  3-of-5 -> 4-of-6: thresholdChanged 3 -> 4, signersChanged arb-1, arb-2, arb-3, arb-4, arb-5 -> arb-1, arb-2, arb-3, arb-4, arb-5, arb-6 (arb-6 added), maxApprovalAgeMsChanged 3600000 -> 7200000",
    ),
  );
  assert.ok(
    text.includes(
      "  approvals unchanged: approvalsChanged: false — no vote moved, only the charter did",
    ),
  );
  assert.ok(
    text.includes(
      "  identical snapshots: { approvalsChanged: false } — the master switch is always present",
    ),
  );
});

test("demo shows webhook outbox: three 500s dead-letter the pair, one failure then 200 clears the recovered pair", async () => {
  const {
    webhook,
    outbox,
    outboxPendingAfterTwo,
    outboxDeadAfterTwo,
    outboxPendingAfterThree,
    outboxDeadAfterThree,
    outboxRecoveredWebhook,
    outboxRecoveredDelivery,
    outboxDeadFetchCalls,
    outboxRecoveredFetchCalls,
    outboxPendingFinal,
    outboxDeadFinal,
    outboxPendingAfterRedrive,
    outboxDeadAfterRedrive,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures: the dead-letter pair is the main
  // webhook's eventId to the fan-out billing endpoint, recorded
  // on the fixed outbox clock; the recovered event is its own
  // fixed eventId built over the same report.
  assert.equal(DEMO_OUTBOX_ENDPOINT, "https://billing.example.com/hooks/settlement");
  assert.equal(DEMO_OUTBOX_MAX_ATTEMPTS, 3);
  assert.equal(DEMO_OUTBOX_NOW, "2026-03-08T13:00:00.000Z");
  assert.equal(DEMO_OUTBOX_RECOVERED_EVENT_ID, "evt_demo_outbox_002");
  assert.equal(DEMO_OUTBOX_RECOVERED_AT, "2026-03-08T13:00:00.000Z");
  assert.equal(
    DEMO_OUTBOX_DEAD_LAST_ERROR,
    "webhook delivery to https://billing.example.com/hooks/settlement failed after 1 attempt: server responded with status 500",
  );

  // After two failures the pair is still retryable: pending 1 at
  // attempts 2, dead letter empty.
  assert.deepEqual(outboxPendingAfterTwo, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_WEBHOOK_EVENT_ID,
      attempts: 2,
      lastError: DEMO_OUTBOX_DEAD_LAST_ERROR,
      lastAt: Date.parse(DEMO_OUTBOX_NOW),
    },
  ]);
  assert.deepEqual(outboxDeadAfterTwo, []);

  // After the third failure the pair leaves pending and
  // dead-letters at the cap, keeping the exact delivery error.
  assert.deepEqual(outboxPendingAfterThree, []);
  assert.deepEqual(outboxDeadAfterThree, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_WEBHOOK_EVENT_ID,
      attempts: 3,
      lastError: DEMO_OUTBOX_DEAD_LAST_ERROR,
      lastAt: Date.parse(DEMO_OUTBOX_NOW),
    },
  ]);

  // The recovered event is its own webhook over the same report:
  // same escrow, same demo secret, its own fixed eventId and `at`.
  assert.equal(outboxRecoveredWebhook.payload.eventId, DEMO_OUTBOX_RECOVERED_EVENT_ID);
  assert.equal(outboxRecoveredWebhook.payload.escrowId, webhook.payload.escrowId);
  assert.equal(outboxRecoveredWebhook.payload.at, DEMO_OUTBOX_RECOVERED_AT);
  assert.notEqual(
    outboxRecoveredWebhook.signature,
    webhook.signature,
  );
  // Its second call delivered 200 on the first attempt, and the
  // success record cleared only its own pair.
  assert.deepEqual(outboxRecoveredDelivery, { status: 200, attempts: 1 });
  assert.equal(outboxDeadFetchCalls, 3);
  assert.equal(outboxRecoveredFetchCalls, 2);
  assert.deepEqual(outboxPendingFinal, []);
  assert.deepEqual(outboxDeadFinal, outboxDeadAfterThree);
  // The exposed ledger is the live one the segment used — but the
  // redrive segment that follows drains the dead letter, so the
  // live ledger matches the post-redrive finals, not these.
  assert.deepEqual(outbox.pending(), outboxPendingAfterRedrive);
  assert.deepEqual(outbox.deadLetter(), outboxDeadAfterRedrive);

  // The printed section follows the snapshot-comparison segment
  // and precedes the error-truncation segment that now follows it.
  const header =
    "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Snapshot comparison (diffEscrowSnapshots between two snapshots of one escrow):",
      ),
    "webhook-outbox segment must follow the snapshot-comparison segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_OUTBOX_ENDPOINT} — event ${DEMO_WEBHOOK_EVENT_ID}: 3 scripted 500s, no retries (retries 0, backoffMs 0), each recorded in the outbox`,
    ),
  );
  assert.ok(
    text.includes(
      "  after 2 failures: pending 1 (attempts 2), dead letter 0 — still retryable",
    ),
  );
  assert.ok(
    text.includes(
      "  after 3 failures: pending 0, dead letter 1 (attempts 3, capped at maxAttempts 3) — needs a human",
    ),
  );
  assert.ok(
    text.includes(
      `  recovered event ${DEMO_OUTBOX_RECOVERED_EVENT_ID}: 1 failure (pending, attempts 1), then 200 — the success cleared the pair; ledger ends pending 0, dead letter 1`,
    ),
  );
});

test("demo shows webhook outbox error truncation: 1500-char failure capped at 1024 with marker, short error verbatim", async () => {
  const { outboxErrorTruncation, lines } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures: a fixed 1500-char error (one repeated
  // character, so the truncated prefix is exact), a short error
  // that must pass through verbatim, and the marker the library
  // appends to a truncated value.
  assert.equal(DEMO_OUTBOX_LONG_ERROR, "E".repeat(1500));
  assert.equal(DEMO_OUTBOX_SHORT_ERROR, "server responded with status 500");
  assert.equal(DEMO_OUTBOX_ERROR_MARKER, "…[truncated]");
  assert.equal(MAX_OUTBOX_ERROR_LENGTH, 1024);
  assert.equal(DEMO_OUTBOX_TRUNCATION_EVENT_ID, "evt_demo_outbox_005");

  // The long error is truncated to exactly the cap: its first
  // 1012 chars kept, the 12-char marker appended.
  assert.equal(
    outboxErrorTruncation.truncatedLongError.length,
    MAX_OUTBOX_ERROR_LENGTH,
  );
  assert.equal(
    outboxErrorTruncation.truncatedLongError,
    "E".repeat(MAX_OUTBOX_ERROR_LENGTH - DEMO_OUTBOX_ERROR_MARKER.length) +
      DEMO_OUTBOX_ERROR_MARKER,
  );
  assert.ok(
    outboxErrorTruncation.truncatedLongError.endsWith(
      DEMO_OUTBOX_ERROR_MARKER,
    ),
  );

  // The short error passes through byte-for-byte, with no marker.
  assert.equal(outboxErrorTruncation.shortErrorKept, DEMO_OUTBOX_SHORT_ERROR);

  // The same long error recorded in a fresh outbox lands in the
  // ledger already truncated — the cap is applied at record time.
  assert.deepEqual(outboxErrorTruncation.ledgerPending, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_OUTBOX_TRUNCATION_EVENT_ID,
      attempts: 1,
      lastError: outboxErrorTruncation.truncatedLongError,
      lastAt: Date.parse(DEMO_OUTBOX_NOW),
    },
  ]);

  // The printed section follows the outbox segment and precedes
  // the redrive segment.
  const header =
    "Webhook outbox error truncation (truncateOutboxError: the failure ledger caps long errors at 1024 chars):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):",
      ),
    "outbox error-truncation segment must follow the webhook-outbox segment",
  );
  assert.ok(
    text.indexOf(header) <
      text.indexOf(
        "Webhook outbox redrive (SettlementWebhookOutbox.redrive: the dead letter comes back to pending):",
      ),
    "outbox error-truncation segment must precede the redrive segment",
  );
  assert.ok(
    text.includes(
      `  long error: 1500 chars -> truncated to 1024 chars, ends with "…[truncated]"`,
    ),
  );
  assert.ok(
    text.includes(
      `  short error: "server responded with status 500" kept verbatim (32 chars, no marker)`,
    ),
  );
  assert.ok(
    text.includes(
      "  the same long error recorded in a fresh outbox: ledger lastError is the truncated form (1024 chars)",
    ),
  );

  // Determinism: a second run prints the truncation section
  // byte-identically and reports the same structured result.
  const again = await runDemo();
  assert.deepEqual(again.outboxErrorTruncation, outboxErrorTruncation);
  const slice = (joined: string): string => {
    const start = joined.indexOf(header);
    const end = joined.indexOf(
      "Webhook outbox redrive (SettlementWebhookOutbox.redrive: the dead letter comes back to pending):",
    );
    return joined.slice(start, end);
  };
  assert.equal(slice(again.lines.join("\n")), slice(text));
});

test("demo shows webhook outbox redrive: dead-lettered pair returns to pending, then a 200 clears it", async () => {
  const {
    outbox,
    outboxRedriveDeadBefore,
    outboxRedrivePendingAfter,
    outboxRedriveDeadAfter,
    outboxRedrivePendingError,
    outboxRedriveDelivery,
    outboxRedriveFetchCalls,
    outboxPendingAfterRedrive,
    outboxDeadAfterRedrive,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures: the redrive happens at a fixed later
  // clock than the outbox's 13:00 clock, and redriving a pending
  // pair throws the exact error from `SettlementWebhookOutbox`.
  assert.equal(DEMO_OUTBOX_REDRIVE_NOW, "2026-03-08T13:30:00.000Z");
  assert.equal(
    DEMO_OUTBOX_REDRIVE_PENDING_ERROR,
    "SettlementWebhookOutbox: cannot redrive a pending pair (only dead-lettered pairs can be redriven)",
  );

  // Before the redrive the pair is still dead-lettered at the cap.
  assert.deepEqual(outboxRedriveDeadBefore, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_WEBHOOK_EVENT_ID,
      attempts: DEMO_OUTBOX_MAX_ATTEMPTS,
      lastError: DEMO_OUTBOX_DEAD_LAST_ERROR,
      lastAt: Date.parse(DEMO_OUTBOX_NOW),
    },
  ]);

  // After the redrive the same pair is pending again: attempts
  // reset to 0, `lastAt` stamped with the redrive time, and the
  // old error dropped — the dead letter is empty.
  assert.deepEqual(outboxRedrivePendingAfter, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_WEBHOOK_EVENT_ID,
      attempts: 0,
      lastAt: Date.parse(DEMO_OUTBOX_REDRIVE_NOW),
    },
  ]);
  assert.deepEqual(outboxRedriveDeadAfter, []);

  // Redriving the just-redriven (now pending) pair is rejected.
  assert.equal(
    outboxRedrivePendingError,
    DEMO_OUTBOX_REDRIVE_PENDING_ERROR,
  );

  // One scripted 200 after the fix clears the pair: the ledger
  // ends pending 0, dead letter 0.
  assert.deepEqual(outboxRedriveDelivery, { status: 200, attempts: 1 });
  assert.equal(outboxRedriveFetchCalls, 1);
  assert.deepEqual(outboxPendingAfterRedrive, []);
  assert.deepEqual(outboxDeadAfterRedrive, []);
  // The exposed ledger is the live one the segment used.
  assert.deepEqual(outbox.pending(), outboxPendingAfterRedrive);
  assert.deepEqual(outbox.deadLetter(), outboxDeadAfterRedrive);

  // The printed section follows the outbox segment and precedes
  // the caller-string-length-limits segment that precedes the
  // event-level RBAC segment closing the demo.
  const header =
    "Webhook outbox redrive (SettlementWebhookOutbox.redrive: the dead letter comes back to pending):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):",
      ),
    "webhook-outbox-redrive segment must follow the webhook-outbox segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_OUTBOX_ENDPOINT} — event ${DEMO_WEBHOOK_EVENT_ID}: dead-lettered at attempts 3, redriven at ${DEMO_OUTBOX_REDRIVE_NOW} — back to pending, attempts reset to 0, lastAt stamped with the redrive time`,
    ),
  );
  assert.ok(
    text.includes(
      `  redriving the pending pair again rejected: ${DEMO_OUTBOX_REDRIVE_PENDING_ERROR}`,
    ),
  );
  assert.ok(
    text.includes(
      "  redelivery after the fix: 200 on the first attempt — the success cleared the pair; ledger ends pending 0, dead letter 0",
    ),
  );
});

test("demo shows webhook outbox retry: runner re-delivers the pending pair (500 then 200) and a dry run rehearses without touching the ledger", async () => {
  const a = await runDemo();
  const b = await runDemo();
  const {
    outboxRetryOutbox,
    outboxRetrySummary,
    outboxRetryDeliverCalls,
    outboxRetryPendingAfterLive,
    outboxRetryDeadAfterLive,
    outboxRetryDryRunSummary,
    outboxRetryDryRunPendingAfter,
    lines,
  } = a;
  const text = lines.join("\n");

  // Hand-pinned fixtures: the retry pair is its own fixed eventId
  // on the billing endpoint, on a fixed later clock than the
  // redrive's 13:30; the dry-run pair is a second fixed eventId.
  assert.equal(DEMO_OUTBOX_RETRY_EVENT_ID, "evt_demo_outbox_003");
  assert.equal(DEMO_OUTBOX_RETRY_NOW, "2026-03-08T14:00:00.000Z");
  assert.equal(DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID, "evt_demo_outbox_004");

  // The live run re-delivered the one pending pair twice: the
  // first re-delivery failed (500, recorded, attempts 2) and the
  // second succeeded (200, acknowledged) — attempted 2,
  // acknowledged 1, still pending 0, dead letter 0, never
  // aborted, and no wouldRetry on a live summary.
  assert.deepEqual(outboxRetrySummary, {
    attempted: 2,
    acknowledged: 1,
    stillPending: 0,
    deadLettered: 0,
    aborted: false,
  });
  assert.deepEqual(outboxRetryDeliverCalls, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_OUTBOX_RETRY_EVENT_ID,
      ok: false,
    },
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_OUTBOX_RETRY_EVENT_ID,
      ok: true,
    },
  ]);
  assert.deepEqual(outboxRetryPendingAfterLive, []);
  assert.deepEqual(outboxRetryDeadAfterLive, []);

  // The dry run rehearsed a second pending pair and changed
  // nothing: attempted 0, acknowledged 0, still pending 1, dead
  // letter 0, wouldRetry listing exactly that pair — and the
  // ledger still holds it at attempts 1 with the pinned error.
  assert.deepEqual(outboxRetryDryRunSummary, {
    attempted: 0,
    acknowledged: 0,
    stillPending: 1,
    deadLettered: 0,
    aborted: false,
    wouldRetry: [
      {
        endpoint: DEMO_OUTBOX_ENDPOINT,
        eventId: DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID,
        wouldRetry: true,
      },
    ],
  });
  assert.deepEqual(outboxRetryDryRunPendingAfter, [
    {
      endpoint: DEMO_OUTBOX_ENDPOINT,
      eventId: DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID,
      attempts: 1,
      lastError: DEMO_OUTBOX_DEAD_LAST_ERROR,
      lastAt: Date.parse(DEMO_OUTBOX_RETRY_NOW),
    },
  ]);
  // The dry run never called the stub again, and the exposed
  // ledger is the live one the segment used.
  assert.equal(outboxRetryDeliverCalls.length, 2);
  assert.deepEqual(
    outboxRetryOutbox.pending(),
    outboxRetryDryRunPendingAfter,
  );
  assert.deepEqual(outboxRetryOutbox.deadLetter(), []);

  // The printed section follows the redrive segment and precedes
  // the caller-string-length-limits segment that precedes the
  // event-level RBAC segment closing the demo.
  const header =
    "Webhook outbox retry (retrySettlementWebhookOutbox: the opt-in retry loop over the pending ledger):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Webhook outbox redrive (SettlementWebhookOutbox.redrive: the dead letter comes back to pending):",
      ),
    "webhook-outbox-retry segment must follow the webhook-outbox-redrive segment",
  );
  assert.ok(
    text.indexOf(header) <
      text.indexOf(
        "Caller string length limits (caller-supplied identifiers are capped, never truncated):",
      ),
    "webhook-outbox-retry segment must precede the caller-string-length-limits segment",
  );
  assert.ok(
    text.includes(
      `  ${DEMO_OUTBOX_ENDPOINT} — event ${DEMO_OUTBOX_RETRY_EVENT_ID}: 1 recorded failure (pending, attempts 1), then the retry runner with maxRounds 2, backoffMs 0, jitterMs 0`,
    ),
  );
  assert.ok(
    text.includes(
      "  round 1: re-delivery 500 — recorded, attempts 2; round 2: re-delivery 200 — acknowledged; summary attempted 2, acknowledged 1, still pending 0, dead letter 0",
    ),
  );
  assert.ok(
    text.includes(
      `  dry run rehearsal on event ${DEMO_OUTBOX_RETRY_DRYRUN_EVENT_ID}: 1 pending pair, wouldRetry 1 — attempted 0, acknowledged 0, ledger unchanged (pending 1, attempts 1)`,
    ),
  );

  // Determinism: two runs print byte-identical retry lines and
  // report identical DemoResult fields — every value derives from
  // the fixed fixtures alone, so no normalization is needed.
  const retryHeader =
    "Webhook outbox retry (retrySettlementWebhookOutbox: the opt-in retry loop over the pending ledger):";
  const limitsHeader =
    "Caller string length limits (caller-supplied identifiers are capped, never truncated):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(retryHeader) - 1, ls.indexOf(limitsHeader) - 1);
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(b.outboxRetrySummary, a.outboxRetrySummary);
  assert.deepEqual(b.outboxRetryDeliverCalls, a.outboxRetryDeliverCalls);
  assert.deepEqual(b.outboxRetryDryRunSummary, a.outboxRetryDryRunSummary);
  assert.deepEqual(
    b.outboxRetryDryRunPendingAfter,
    a.outboxRetryDryRunPendingAfter,
  );
});

test("demo webhook-outbox segment is deterministic: two runs print byte-identical outbox lines", async () => {
  const header =
    "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):";
  const truncationHeader =
    "Webhook outbox error truncation (truncateOutboxError: the failure ledger caps long errors at 1024 chars):";
  // The outbox section is followed by the error-truncation
  // section, so it runs from the blank line before its header to
  // the blank line before the truncation header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(truncationHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + endpoint line + after-2 line + after-3 line
  // + recovered line; every printed value derives from the pinned
  // fixtures alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.outboxPendingAfterTwo, b.outboxPendingAfterTwo);
  assert.deepEqual(a.outboxDeadAfterTwo, b.outboxDeadAfterTwo);
  assert.deepEqual(a.outboxPendingAfterThree, b.outboxPendingAfterThree);
  assert.deepEqual(a.outboxDeadAfterThree, b.outboxDeadAfterThree);
  assert.deepEqual(a.outboxRecoveredDelivery, b.outboxRecoveredDelivery);
  assert.deepEqual(a.outboxPendingFinal, b.outboxPendingFinal);
  assert.deepEqual(a.outboxDeadFinal, b.outboxDeadFinal);
});

test("demo webhook-outbox-redrive segment is deterministic: two runs print byte-identical redrive lines", async () => {
  const header =
    "Webhook outbox redrive (SettlementWebhookOutbox.redrive: the dead letter comes back to pending):";
  const retryHeader =
    "Webhook outbox retry (retrySettlementWebhookOutbox: the opt-in retry loop over the pending ledger):";
  // The redrive section is followed by the retry section, so it
  // runs from the blank line before its header to the blank line
  // before the retry header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(retryHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + redriven line + pending-rejection line +
  // redelivery line; every printed value derives from the pinned
  // fixtures alone, so no normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.outboxRedriveDeadBefore, b.outboxRedriveDeadBefore);
  assert.deepEqual(
    a.outboxRedrivePendingAfter,
    b.outboxRedrivePendingAfter,
  );
  assert.deepEqual(a.outboxRedriveDeadAfter, b.outboxRedriveDeadAfter);
  assert.equal(a.outboxRedrivePendingError, b.outboxRedrivePendingError);
  assert.deepEqual(a.outboxRedriveDelivery, b.outboxRedriveDelivery);
  assert.equal(a.outboxRedriveFetchCalls, b.outboxRedriveFetchCalls);
  assert.deepEqual(
    a.outboxPendingAfterRedrive,
    b.outboxPendingAfterRedrive,
  );
  assert.deepEqual(a.outboxDeadAfterRedrive, b.outboxDeadAfterRedrive);
});

test("demo shows caller string length limits: seven caps refuse one-over and accept exactly-at-cap", async () => {
  const {
    limitsEscrow,
    limitsActorError,
    limitsEventIdError,
    limitsEscrowIdError,
    limitsEvidenceError,
    limitsIdempotencyKeyError,
    limitsAtLimitWebhookVerified,
    limitsQuorumApprovalCount,
    limitsNoteError,
    limitsRefEscrow,
    limitsSettlementRefError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures: two branch escrows, one fixed FUND
  // instant, one fixed quorum clock.
  assert.equal(DEMO_LIMITS_ESCROW_ID, "demo-limits");
  assert.equal(DEMO_LIMITS_FUND_AT, "2026-03-10T10:00:00.000Z");
  assert.equal(DEMO_LIMITS_FUND_AMOUNT, 100);
  assert.equal(DEMO_LIMITS_QUORUM_AT, "2026-03-10T10:00:00.000Z");
  assert.equal(DEMO_LIMITS_OVERLONG_ACTOR.length, 257);
  assert.equal(DEMO_LIMITS_AT_LIMIT_ACTOR.length, 256);
  assert.equal(DEMO_LIMITS_OVERLONG_EVENT_ID.length, 257);
  assert.equal(DEMO_LIMITS_AT_LIMIT_EVENT_ID.length, 256);
  assert.equal(DEMO_LIMITS_OVERLONG_ESCROW_ID.length, 257);
  assert.equal(DEMO_LIMITS_AT_LIMIT_ESCROW_ID.length, 256);
  assert.equal(DEMO_LIMITS_OVERLONG_EVIDENCE.length, 32769);
  assert.equal(DEMO_LIMITS_AT_LIMIT_EVIDENCE.length, 32768);
  assert.equal(DEMO_LIMITS_OVERLONG_IDEMPOTENCY_KEY.length, 257);
  assert.equal(DEMO_LIMITS_AT_LIMIT_IDEMPOTENCY_KEY.length, 256);
  assert.equal(DEMO_LIMITS_OVERLONG_NOTE.length, 32769);
  assert.equal(DEMO_LIMITS_AT_LIMIT_NOTE.length, 32768);
  assert.equal(DEMO_LIMITS_OVERLONG_SETTLEMENT_REF.length, 257);
  assert.equal(DEMO_LIMITS_AT_LIMIT_SETTLEMENT_REF.length, 256);
  assert.equal(DEMO_LIMITS_REF_ESCROW_ID, "demo-limits-ref");

  // The seven rejections, pinned verbatim against the guard
  // wording (and against the guard unit tests, which pin the
  // same strings from the library side).
  assert.equal(limitsActorError, DEMO_LIMITS_ACTOR_ERROR);
  assert.equal(
    limitsActorError,
    "invalid dispatch options: actor must be at most 256 characters, got 257",
  );
  assert.equal(limitsEventIdError, DEMO_LIMITS_EVENT_ID_ERROR);
  assert.equal(
    limitsEventIdError,
    "cannot build settlement webhook: 'eventId' must be at most 256 characters, got 257 for DEMO-ESC-001",
  );
  assert.equal(limitsEscrowIdError, DEMO_LIMITS_ESCROW_ID_ERROR);
  assert.equal(
    limitsEscrowIdError,
    "invalid escrow: id must be at most 256 characters, got 257",
  );
  assert.equal(limitsEvidenceError, DEMO_LIMITS_EVIDENCE_ERROR);
  assert.equal(
    limitsEvidenceError,
    "quorum approval evidence must be at most 32768 characters, got 32769",
  );
  assert.equal(limitsIdempotencyKeyError, DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR);
  assert.equal(
    limitsIdempotencyKeyError,
    "invalid dispatch options: idempotencyKey must be at most 256 characters, got 257",
  );
  assert.equal(limitsNoteError, DEMO_LIMITS_NOTE_ERROR);
  assert.equal(
    limitsNoteError,
    "invalid dispatch: note must be at most 32768 characters, got 32769",
  );
  assert.equal(limitsSettlementRefError, DEMO_LIMITS_SETTLEMENT_REF_ERROR);
  assert.equal(
    limitsSettlementRefError,
    "invalid dispatch: settlementRef must be at most 256 characters, got 257",
  );

  // The branch escrow: one successful FUND (at-cap actor + at-cap
  // key) and a no-op replay of that same FUND — FUNDED with exactly
  // 1 history entry, so every over-cap attempt left zero residue.
  assert.equal(limitsEscrow.id, DEMO_LIMITS_ESCROW_ID);
  assert.equal(limitsEscrow.state, "FUNDED");
  assert.equal(limitsEscrow.history.length, 1);
  assert.equal(limitsEscrow.history[0]?.event, "FUND");
  assert.equal(limitsEscrow.history[0]?.actor, DEMO_LIMITS_AT_LIMIT_ACTOR);
  assert.equal(limitsEscrow.history[0]?.at, DEMO_LIMITS_FUND_AT);
  assert.equal(limitsEscrow.history[0]?.note, DEMO_LIMITS_AT_LIMIT_NOTE);

  // The settlement-ref branch escrow: the overlong-ref RELEASE
  // left it VERIFIED, then the at-cap ref released it verbatim.
  assert.equal(limitsRefEscrow.id, DEMO_LIMITS_REF_ESCROW_ID);
  assert.equal(limitsRefEscrow.state, "RELEASED");
  assert.equal(limitsRefEscrow.history.length, 4);
  assert.equal(limitsRefEscrow.history[3]?.event, "RELEASE");
  assert.equal(
    limitsRefEscrow.history[3]?.settlementRef,
    DEMO_LIMITS_AT_LIMIT_SETTLEMENT_REF,
  );

  // The at-cap eventId builds a webhook that still verifies, and
  // the at-cap evidence was recorded once.
  assert.equal(limitsAtLimitWebhookVerified, true);
  assert.equal(limitsQuorumApprovalCount, 1);

  // The printed section follows the webhook-outbox segment
  // and precedes the event-level RBAC segment that now closes
  // the demo.
  const header =
    "Caller string length limits (caller-supplied identifiers are capped, never truncated):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Webhook outbox (SettlementWebhookOutbox: failed deliveries stay pending, then dead-letter):",
      ),
    "caller-string-length-limits segment must follow the webhook-outbox segment",
  );
  assert.ok(
    text.indexOf(header) <
      text.indexOf(
        "Event-level RBAC (rolePolicy gates covered events to the listed actors):",
      ),
    "caller-string-length-limits segment must precede the event-level RBAC segment",
  );
  assert.ok(
    text.includes(
      `  actor: 257 chars rejected — "${DEMO_LIMITS_ACTOR_ERROR}" — state/history unchanged; 256 chars accepted`,
    ),
  );
  assert.ok(
    text.includes(
      `  eventId: 257 chars rejected — "${DEMO_LIMITS_EVENT_ID_ERROR}" — no webhook built; 256 chars accepted and verifies`,
    ),
  );
  assert.ok(
    text.includes(
      `  escrow id: 257 chars rejected — "${DEMO_LIMITS_ESCROW_ID_ERROR}" — nothing constructed; 256 chars accepted`,
    ),
  );
  assert.ok(
    text.includes(
      `  quorum evidence: 32769 chars rejected — "${DEMO_LIMITS_EVIDENCE_ERROR}" — approval log unchanged; 32768 chars accepted (approvalCount 1)`,
    ),
  );
  assert.ok(
    text.includes(
      `  idempotencyKey: 257 chars rejected — "${DEMO_LIMITS_IDEMPOTENCY_KEY_ERROR}" — key not consumed, history unchanged; 256 chars accepted and a replay with the same key is a no-op`,
    ),
  );
  assert.ok(
    text.includes(
      `  note: 32769 chars rejected — "${DEMO_LIMITS_NOTE_ERROR}" — state/history unchanged; 32768 chars accepted on the FUND entry`,
    ),
  );
  assert.ok(
    text.includes(
      `  settlementRef: 257 chars rejected — "${DEMO_LIMITS_SETTLEMENT_REF_ERROR}" — escrow stayed VERIFIED; 256 chars accepted and recorded on the RELEASE entry`,
    ),
  );
});

test("demo caller-string-length-limits segment is deterministic: two runs print byte-identical limits lines", async () => {
  const header =
    "Caller string length limits (caller-supplied identifiers are capped, never truncated):";
  const rolePolicyHeader =
    "Event-level RBAC (rolePolicy gates covered events to the listed actors):";
  // The limits section is followed by the event-level RBAC
  // section, so it runs from the blank line before its header
  // to the blank line before the RBAC header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(rolePolicyHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + actor + eventId + escrow-id + evidence +
  // idempotencyKey + note + settlementRef lines; every printed
  // value derives from the pinned fixtures alone, so no
  // normalization is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 9);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.limitsEscrow.history, b.limitsEscrow.history);
  assert.equal(a.limitsActorError, b.limitsActorError);
  assert.equal(a.limitsEventIdError, b.limitsEventIdError);
  assert.equal(a.limitsEscrowIdError, b.limitsEscrowIdError);
  assert.equal(a.limitsEvidenceError, b.limitsEvidenceError);
  assert.equal(a.limitsIdempotencyKeyError, b.limitsIdempotencyKeyError);
  assert.equal(
    a.limitsAtLimitWebhookVerified,
    b.limitsAtLimitWebhookVerified,
  );
  assert.equal(a.limitsQuorumApprovalCount, b.limitsQuorumApprovalCount);
  assert.equal(a.limitsNoteError, b.limitsNoteError);
  assert.deepEqual(a.limitsRefEscrow.history, b.limitsRefEscrow.history);
  assert.equal(a.limitsSettlementRefError, b.limitsSettlementRefError);
});

test("demo shows the event-level RBAC segment in-process: allowlisted actors advance, wrong or missing actors are rejected without a trace, uncovered events and policy-free escrows are unrestricted", async () => {
  const {
    rolePolicyEscrow,
    rolePolicy,
    rolePolicyFundUnauthorizedError,
    rolePolicyFundMissingActorError,
    rolePolicyStateAfterFundRejects,
    rolePolicyHistoryLengthAfterFundRejects,
    rolePolicyDisputeUnauthorizedError,
    rolePolicyDisputeMissingActorError,
    rolePolicyStateAfterDisputeRejects,
    rolePolicyHistoryLengthAfterDisputeRejects,
    rolePolicyArbitrateUnauthorizedError,
    rolePolicyArbitrateMissingActorError,
    rolePolicyStateAfterArbitrateRejects,
    rolePolicyHistoryLengthAfterArbitrateRejects,
    rolePolicyDefaultEscrow,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-written expectations — written out here from the
  // EscrowOptions docs in src/stateMachine.ts and
  // test/rbac.test.ts, never derived from the gate itself.
  assert.deepEqual(DEMO_ROLE_POLICY, {
    FUND: ["sponsor"],
    DISPUTE: ["moderator"],
    ARBITRATE_RELEASE: ["arbiter"],
    ARBITRATE_REFUND: ["arbiter"],
  });
  assert.deepEqual(rolePolicy, DEMO_ROLE_POLICY);
  assert.equal(rolePolicyEscrow.id, DEMO_ROLE_POLICY_ESCROW_ID);
  assert.equal(rolePolicyEscrow.state, "RELEASED");
  assert.equal(rolePolicyEscrow.history.length, 5);
  assert.equal(
    rolePolicyFundUnauthorizedError,
    'actor not authorized for FUND: "creator" is not in [sponsor]',
  );
  assert.equal(
    rolePolicyFundMissingActorError,
    "actor not authorized for FUND: policy requires an actor in [sponsor]",
  );
  assert.equal(rolePolicyStateAfterFundRejects, "CREATED");
  assert.equal(rolePolicyHistoryLengthAfterFundRejects, 0);
  assert.equal(
    rolePolicyDisputeUnauthorizedError,
    'actor not authorized for DISPUTE: "creator" is not in [moderator]',
  );
  assert.equal(
    rolePolicyDisputeMissingActorError,
    "actor not authorized for DISPUTE: policy requires an actor in [moderator]",
  );
  assert.equal(rolePolicyStateAfterDisputeRejects, "VERIFIED");
  assert.equal(rolePolicyHistoryLengthAfterDisputeRejects, 3);
  assert.equal(
    rolePolicyArbitrateUnauthorizedError,
    'actor not authorized for ARBITRATE_RELEASE: "moderator" is not in [arbiter]',
  );
  assert.equal(
    rolePolicyArbitrateMissingActorError,
    "actor not authorized for ARBITRATE_RELEASE: policy requires an actor in [arbiter]",
  );
  assert.equal(rolePolicyStateAfterArbitrateRejects, "DISPUTED");
  assert.equal(rolePolicyHistoryLengthAfterArbitrateRejects, 4);
  assert.equal(rolePolicyEscrow.history[0]?.event, "FUND");
  assert.equal(rolePolicyEscrow.history[0]?.actor, "sponsor");
  assert.equal(rolePolicyEscrow.history[0]?.at, DEMO_ROLE_POLICY_FUND_AT);
  assert.equal(rolePolicyEscrow.history[1]?.event, "SUBMIT_MILESTONE");
  assert.equal(rolePolicyEscrow.history[1]?.actor, undefined);
  assert.equal(rolePolicyEscrow.history[2]?.event, "VERIFY_PASS");
  assert.equal(rolePolicyEscrow.history[2]?.actor, undefined);
  assert.equal(rolePolicyEscrow.history[3]?.event, "DISPUTE");
  assert.equal(rolePolicyEscrow.history[3]?.actor, "moderator");
  assert.equal(rolePolicyEscrow.history[4]?.event, "ARBITRATE_RELEASE");
  assert.equal(rolePolicyEscrow.history[4]?.actor, "arbiter");
  assert.equal(rolePolicyEscrow.history[4]?.at, DEMO_ROLE_POLICY_ARBITRATE_AT);
  assert.equal(rolePolicyDefaultEscrow.id, DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID);
  assert.equal(rolePolicyDefaultEscrow.state, "RELEASED");
  assert.equal(rolePolicyDefaultEscrow.history.length, 5);
  assert.equal(
    rolePolicyDefaultEscrow.history[4]?.event,
    "ARBITRATE_RELEASE",
  );
  assert.equal(rolePolicyDefaultEscrow.history[4]?.actor, undefined);
  // Independent checks built in the test — the demo segment
  // is not self-certifying: fresh escrows driven here under
  // the same policy and fixed timestamps reproduce every
  // verdict on their own (the script from the RBAC tests).
  const independent = new Escrow("test-rbac-demo", {
    rolePolicy: DEMO_ROLE_POLICY,
  });
  assert.throws(
    () =>
      independent.dispatch(
        "FUND",
        "Deposit locked (wire received)",
        DEMO_ROLE_POLICY_FUND_AMOUNT,
        { actor: "creator", at: DEMO_ROLE_POLICY_FUND_AT },
      ),
    /actor not authorized for FUND: "creator" is not in \[sponsor\]/,
  );
  assert.throws(
    () =>
      independent.dispatch(
        "FUND",
        "Deposit locked (wire received)",
        DEMO_ROLE_POLICY_FUND_AMOUNT,
        { at: DEMO_ROLE_POLICY_FUND_AT },
      ),
    /actor not authorized for FUND: policy requires an actor in \[sponsor\]/,
  );
  assert.equal(independent.state, "CREATED");
  assert.equal(independent.history.length, 0);
  independent.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_ROLE_POLICY_FUND_AMOUNT,
    { actor: "sponsor", at: DEMO_ROLE_POLICY_FUND_AT },
  );
  independent.dispatch("SUBMIT_MILESTONE", "Milestone 1 delivered", undefined, {
    at: DEMO_ROLE_POLICY_SUBMIT_AT,
  });
  independent.dispatch("VERIFY_PASS", "Milestone 1 verified", undefined, {
    at: DEMO_ROLE_POLICY_VERIFY_AT,
  });
  assert.equal(independent.state, "VERIFIED");
  assert.throws(
    () =>
      independent.dispatch("DISPUTE", "Delivery disputed", undefined, {
        actor: "creator",
        at: DEMO_ROLE_POLICY_DISPUTE_AT,
      }),
    /actor not authorized for DISPUTE: "creator" is not in \[moderator\]/,
  );
  assert.throws(
    () =>
      independent.dispatch("DISPUTE", "Delivery disputed", undefined, {
        at: DEMO_ROLE_POLICY_DISPUTE_AT,
      }),
    /actor not authorized for DISPUTE: policy requires an actor in \[moderator\]/,
  );
  assert.equal(independent.history.length, 3);
  independent.dispatch("DISPUTE", "Delivery disputed", undefined, {
    actor: "moderator",
    at: DEMO_ROLE_POLICY_DISPUTE_AT,
  });
  assert.throws(
    () =>
      independent.dispatch(
        "ARBITRATE_RELEASE",
        "Arbitration: release to creator",
        undefined,
        { actor: "moderator", at: DEMO_ROLE_POLICY_ARBITRATE_AT },
      ),
    /actor not authorized for ARBITRATE_RELEASE: "moderator" is not in \[arbiter\]/,
  );
  assert.throws(
    () =>
      independent.dispatch(
        "ARBITRATE_RELEASE",
        "Arbitration: release to creator",
        undefined,
        { at: DEMO_ROLE_POLICY_ARBITRATE_AT },
      ),
    /actor not authorized for ARBITRATE_RELEASE: policy requires an actor in \[arbiter\]/,
  );
  assert.equal(independent.history.length, 4);
  independent.dispatch(
    "ARBITRATE_RELEASE",
    "Arbitration: release to creator",
    undefined,
    { actor: "arbiter", at: DEMO_ROLE_POLICY_ARBITRATE_AT },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(independent.history)),
    JSON.parse(JSON.stringify(rolePolicyEscrow.history)),
  );
  const independentDefault = new Escrow("test-rbac-demo-default");
  independentDefault.dispatch(
    "FUND",
    "Deposit locked (wire received)",
    DEMO_ROLE_POLICY_FUND_AMOUNT,
    { at: DEMO_ROLE_POLICY_FUND_AT },
  );
  independentDefault.dispatch("SUBMIT_MILESTONE", "Milestone 1 delivered", undefined, {
    at: DEMO_ROLE_POLICY_SUBMIT_AT,
  });
  independentDefault.dispatch("VERIFY_PASS", "Milestone 1 verified", undefined, {
    at: DEMO_ROLE_POLICY_VERIFY_AT,
  });
  independentDefault.dispatch("DISPUTE", "Delivery disputed", undefined, {
    at: DEMO_ROLE_POLICY_DISPUTE_AT,
  });
  independentDefault.dispatch(
    "ARBITRATE_RELEASE",
    "Arbitration: release to creator",
    undefined,
    { at: DEMO_ROLE_POLICY_ARBITRATE_AT },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(independentDefault.history)),
    JSON.parse(JSON.stringify(rolePolicyDefaultEscrow.history)),
  );

  // The printed section is the demo's closing section, after the
  // caller-string-length-limits segment.
  const header =
    "Event-level RBAC (rolePolicy gates covered events to the listed actors):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Caller string length limits (caller-supplied identifiers are capped, never truncated):",
      ),
    "event-level RBAC segment must follow the caller-string-length-limits segment",
  );
  assert.ok(
    text.includes(
      `  policy escrow ${DEMO_ROLE_POLICY_ESCROW_ID} (constructed with rolePolicy { FUND: [sponsor], DISPUTE: [moderator], ARBITRATE_RELEASE: [arbiter], ARBITRATE_REFUND: [arbiter] }): FUND by sponsor at ${DEMO_ROLE_POLICY_FUND_AT} -> FUNDED; SUBMIT_MILESTONE and VERIFY_PASS with no actor -> VERIFIED (events the policy does not cover are unrestricted — no actor needed; the allowlist is an authorization check on the actor name, not identity authentication — a real deployment authenticates its actors itself)`,
    ),
  );
  assert.ok(
    text.includes(
      `  covered event, wrong or missing actor (${DEMO_ROLE_POLICY_ESCROW_ID}): FUND by creator -> rejected: "${rolePolicyFundUnauthorizedError}"; FUND with no actor -> rejected: "${rolePolicyFundMissingActorError}"; state after both rejections: ${rolePolicyStateAfterFundRejects}, history entries: ${rolePolicyHistoryLengthAfterFundRejects} (a rejected dispatch appends nothing — the check runs before the audit entry is written)`,
    ),
  );
  assert.ok(
    text.includes(
      `  DISPUTE by creator -> rejected: "${rolePolicyDisputeUnauthorizedError}"; DISPUTE with no actor -> rejected: "${rolePolicyDisputeMissingActorError}"; state after both rejections: ${rolePolicyStateAfterDisputeRejects}, history entries: ${rolePolicyHistoryLengthAfterDisputeRejects}`,
    ),
  );
  assert.ok(
    text.includes(
      `  ARBITRATE_RELEASE by moderator -> rejected: "${rolePolicyArbitrateUnauthorizedError}"; ARBITRATE_RELEASE with no actor -> rejected: "${rolePolicyArbitrateMissingActorError}"; state after both rejections: ${rolePolicyStateAfterArbitrateRejects}, history entries: ${rolePolicyHistoryLengthAfterArbitrateRejects}; ARBITRATE_RELEASE by arbiter -> RELEASED`,
    ),
  );
  assert.ok(
    text.includes(
      `  no policy, no check (${DEMO_ROLE_POLICY_DEFAULT_ESCROW_ID}): an escrow constructed without rolePolicy is driven FUND -> SUBMIT_MILESTONE -> VERIFY_PASS -> DISPUTE -> ARBITRATE_RELEASE with no actor at all -> RELEASED, history entries: 5 (omitting the policy preserves the exact pre-policy behavior — no event requires an actor anywhere)`,
    ),
  );
});

test("demo event-level RBAC segment is deterministic: two runs print byte-identical rolePolicy lines", async () => {
  const header =
    "Event-level RBAC (rolePolicy gates covered events to the listed actors):";
  const positionHeader =
    "Settlement position (settlementPosition: the funded / released / refunded / locked figures for one escrow):";
  // The RBAC section is followed by the settlement-position
  // section, so it runs from the blank line before its header
  // to the blank line before that header.
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(positionHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  // Blank + header + policy-escrow + FUND-rejects + DISPUTE-rejects
  // + arbitration-rejects + no-policy lines; every printed value
  // derives from the pinned fixtures alone, so no normalization
  // is needed.
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.rolePolicyEscrow.history, b.rolePolicyEscrow.history);
  assert.equal(
    a.rolePolicyFundUnauthorizedError,
    b.rolePolicyFundUnauthorizedError,
  );
  assert.equal(
    a.rolePolicyFundMissingActorError,
    b.rolePolicyFundMissingActorError,
  );
  assert.equal(
    a.rolePolicyDisputeUnauthorizedError,
    b.rolePolicyDisputeUnauthorizedError,
  );
  assert.equal(
    a.rolePolicyDisputeMissingActorError,
    b.rolePolicyDisputeMissingActorError,
  );
  assert.equal(
    a.rolePolicyArbitrateUnauthorizedError,
    b.rolePolicyArbitrateUnauthorizedError,
  );
  assert.equal(
    a.rolePolicyArbitrateMissingActorError,
    b.rolePolicyArbitrateMissingActorError,
  );
  assert.deepEqual(
    a.rolePolicyDefaultEscrow.history,
    b.rolePolicyDefaultEscrow.history,
  );
});

test("demo shows the settlement-position segment in-process: funded, partially-released, and released triples", async () => {
  const {
    settlementPositionFundedEscrow,
    settlementPositionPartialEscrow,
    settlementPositionReleasedEscrow,
    settlementPositionFunded,
    settlementPositionPartial,
    settlementPositionReleased,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures and triples, mirroring the bench
  // settlementPosition fixture (#1644).
  assert.equal(DEMO_SETTLEMENT_POSITION_FUND_AMOUNT, 10630);
  assert.equal(DEMO_SETTLEMENT_POSITION_PARTIAL_AMOUNT, 4000);
  assert.equal(settlementPositionFundedEscrow.id, DEMO_SETTLEMENT_POSITION_FUNDED_ID);
  assert.equal(settlementPositionFundedEscrow.state, "FUNDED");
  assert.equal(settlementPositionFundedEscrow.history.length, 1);
  assert.deepEqual(settlementPositionFunded, {
    funded: 10630,
    released: 0,
    refunded: 0,
    locked: 10630,
  });
  assert.equal(settlementPositionPartialEscrow.id, DEMO_SETTLEMENT_POSITION_PARTIAL_ID);
  assert.equal(settlementPositionPartialEscrow.state, "FUNDED");
  assert.equal(settlementPositionPartialEscrow.history.length, 2);
  assert.deepEqual(settlementPositionPartial, {
    funded: 10630,
    released: 4000,
    refunded: 0,
    locked: 6630,
  });
  assert.equal(
    settlementPositionPartial.funded,
    settlementPositionPartial.released + settlementPositionPartial.locked,
  );
  assert.equal(settlementPositionReleasedEscrow.id, DEMO_SETTLEMENT_POSITION_RELEASED_ID);
  assert.equal(settlementPositionReleasedEscrow.state, "RELEASED");
  assert.equal(settlementPositionReleasedEscrow.history.length, 4);
  // Terminal non-additivity: locked 0 and released 0 after the
  // terminal leg, which is not a tranche.
  assert.deepEqual(settlementPositionReleased, {
    funded: 10630,
    released: 0,
    refunded: 0,
    locked: 0,
  });

  const header =
    "Settlement position (settlementPosition: the funded / released / refunded / locked figures for one escrow):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Event-level RBAC (rolePolicy gates covered events to the listed actors):",
      ),
    "settlement-position segment must follow the event-level RBAC segment",
  );
  assert.ok(
    text.includes(
      `  funded (${DEMO_SETTLEMENT_POSITION_FUNDED_ID}): FUND 10630 at ${DEMO_SETTLEMENT_POSITION_FUND_AT} -> FUNDED, settlementPosition -> { funded: 10630, released: 0, refunded: 0, locked: 10630 } (nothing released yet, so funded = released + refunded + locked)`,
    ),
  );
  assert.ok(
    text.includes(
      `  partially released (${DEMO_SETTLEMENT_POSITION_PARTIAL_ID}): FUND 10630, then PARTIAL_RELEASE 4000 at ${DEMO_SETTLEMENT_POSITION_PARTIAL_AT} -> still FUNDED, settlementPosition -> { funded: 10630, released: 4000, refunded: 0, locked: 6630 } (before any terminal event the figures add up)`,
    ),
  );
  assert.ok(
    text.includes(
      `  released (${DEMO_SETTLEMENT_POSITION_RELEASED_ID}): FUND 10630 -> SUBMIT_MILESTONE -> VERIFY_PASS -> RELEASE at ${DEMO_SETTLEMENT_POSITION_RELEASE_AT} -> RELEASED, settlementPosition -> { funded: 10630, released: 0, refunded: 0, locked: 0 } (the terminal leg is not a tranche, so after settlement the figures do not add up — read locked, not funded - released)`,
    ),
  );
});

test("demo settlement-position segment is deterministic: two runs print byte-identical lines", async () => {
  const header =
    "Settlement position (settlementPosition: the funded / released / refunded / locked figures for one escrow):";
  const ndjsonHeader =
    "Settlement reports NDJSON transport (settlementReportsToNdjson / settlementReportsFromNdjson: ship the day-end batch, plain and keyed):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(ndjsonHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.settlementPositionFunded, b.settlementPositionFunded);
  assert.deepEqual(a.settlementPositionPartial, b.settlementPositionPartial);
  assert.deepEqual(a.settlementPositionReleased, b.settlementPositionReleased);
  assert.deepEqual(
    a.settlementPositionReleasedEscrow.history,
    b.settlementPositionReleasedEscrow.history,
  );
});

test("demo shows the settlement-reports NDJSON transport segment in-process: plain and keyed round-trips, tampered MAC refused", async () => {
  const {
    reportsNdjsonResults,
    reportsNdjsonText,
    reportsNdjsonImported,
    reportsNdjsonKeyedText,
    reportsNdjsonKeyedImported,
    reportsNdjsonTamperedError,
    lines,
  } = await runDemo();
  const text = lines.join("\n");

  // Hand-pinned batch: released / partially-released / error.
  assert.equal(DEMO_REPORTS_NDJSON_PARTIAL_RELEASED, 4252);
  assert.equal(reportsNdjsonResults.length, 3);
  assert.equal(reportsNdjsonResults[0]?.escrowId, DEMO_ESCROW_ID);
  assert.equal(reportsNdjsonResults[0]?.report?.outcome, "released");
  assert.equal(
    reportsNdjsonResults[1]?.escrowId,
    DEMO_PARTIAL_RELEASE_REPORT_ID,
  );
  assert.equal(
    reportsNdjsonResults[1]?.report?.outcome,
    "partially-released",
  );
  assert.equal(reportsNdjsonResults[1]?.report?.remaining, 6378);
  assert.equal(reportsNdjsonResults[2]?.escrowId, DEMO_PENDING_ESCROW_ID);
  assert.equal(
    reportsNdjsonResults[2]?.error,
    `cannot build settlement report for ${DEMO_PENDING_ESCROW_ID}: escrow is in FUNDED, no settlement has happened yet`,
  );

  // Plain form: 3 canonical lines, import deep-equals the batch.
  assert.equal(reportsNdjsonText.trimEnd().split("\n").length, 3);
  assert.ok(reportsNdjsonText.endsWith("\n"));
  assert.deepEqual(reportsNdjsonImported, reportsNdjsonResults);

  // Keyed form: v 1 + 64-hex MAC per line, key never in the text,
  // import deep-equals the batch, one flipped MAC char refused.
  const keyedLines = reportsNdjsonKeyedText
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(keyedLines.length, 3);
  for (const line of keyedLines) {
    assert.equal(line.v, 1);
    assert.match(line.mac as string, /^[0-9a-f]{64}$/);
  }
  assert.ok(!reportsNdjsonKeyedText.includes(DEMO_REPORTS_NDJSON_AUDIT_KEY));
  assert.deepEqual(reportsNdjsonKeyedImported, reportsNdjsonResults);
  assert.equal(
    reportsNdjsonTamperedError,
    DEMO_REPORTS_NDJSON_TAMPERED_ERROR,
  );
  assert.equal(
    reportsNdjsonTamperedError,
    "invalid ndjson: line 1: mac mismatch",
  );

  const header =
    "Settlement reports NDJSON transport (settlementReportsToNdjson / settlementReportsFromNdjson: ship the day-end batch, plain and keyed):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Settlement position (settlementPosition: the funded / released / refunded / locked figures for one escrow):",
      ),
    "NDJSON transport segment must follow the settlement-position segment",
  );
  assert.ok(
    text.includes(
      `  batch: ${DEMO_ESCROW_ID} released, ${DEMO_PARTIAL_RELEASE_REPORT_ID} partially-released (tranche 4252, remaining 6378), ${DEMO_PENDING_ESCROW_ID} error — 3 entries, the failure rides along instead of aborting the batch`,
    ),
  );
  assert.ok(
    text.includes(
      "  plain: settlementReportsToNdjson -> 3 lines, one canonical JSON object per line; settlementReportsFromNdjson imports it back deep-equal and re-export is byte-identical",
    ),
  );
  assert.ok(
    text.includes(
      "  keyed: settlementReportsToNdjson with { auditKey } -> 3 lines, each { v: 1, escrowId, report|error, mac } with a 64-hex HMAC-SHA256 MAC and the key itself never in the text; keyed import deep-equals the batch and re-export is byte-identical",
    ),
  );
  assert.ok(
    text.includes(
      `  tampered: one flipped MAC character on line 1 -> rejected: "${DEMO_REPORTS_NDJSON_TAMPERED_ERROR}" (a signed import cannot silently accept an edited line)`,
    ),
  );
});

test("demo settlement-reports NDJSON transport segment is deterministic: two runs print byte-identical lines", async () => {
  const header =
    "Settlement reports NDJSON transport (settlementReportsToNdjson / settlementReportsFromNdjson: ship the day-end batch, plain and keyed):";
  const minorHeader =
    "Minor-unit conversion + settlement completeness (toMinorUnits / fromMinorUnits / isSettlementComplete):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(minorHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  assert.equal(segA.length, 6);
  assert.deepEqual(segA, segment(b.lines));
  assert.equal(a.reportsNdjsonText, b.reportsNdjsonText);
  assert.equal(a.reportsNdjsonKeyedText, b.reportsNdjsonKeyedText);
  assert.deepEqual(a.reportsNdjsonResults, b.reportsNdjsonResults);
  assert.equal(a.reportsNdjsonTamperedError, b.reportsNdjsonTamperedError);
});

test("demo shows the minor-unit conversion + settlement-completeness segment in-process: cent-exact round-trips, truth table", async () => {
  const { minorUnitConversions, settlementCompleteReadings, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned vectors: whole / cents / negative / float sum.
  assert.deepEqual(DEMO_MINOR_UNIT_CONVERSION_VECTORS, [
    {
      label: "whole amount (golden deposit)",
      amount: 10630,
      minorUnits: 1063000,
      roundTripped: 10630,
    },
    {
      label: "cents amount",
      amount: 19.99,
      minorUnits: 1999,
      roundTripped: 19.99,
    },
    {
      label: "negative amount",
      amount: -19.99,
      minorUnits: -1999,
      roundTripped: -19.99,
    },
    {
      label: "float sum 0.1 + 0.2",
      amount: 0.1 + 0.2,
      minorUnits: 30,
      roundTripped: 0.3,
    },
  ]);
  assert.deepEqual(minorUnitConversions, DEMO_MINOR_UNIT_CONVERSION_VECTORS);
  assert.equal(minorUnitConversions[3]?.amount, 0.30000000000000004);

  // Hand-pinned truth table: RELEASED / REFUNDED complete,
  // FUNDED incomplete, exact agreeing on all three.
  assert.deepEqual(settlementCompleteReadings, [
    {
      escrowId: DEMO_ESCROW_ID,
      state: "RELEASED",
      complete: true,
      exactComplete: true,
    },
    {
      escrowId: DEMO_REFUND_ESCROW_ID,
      state: "REFUNDED",
      complete: true,
      exactComplete: true,
    },
    {
      escrowId: DEMO_PENDING_ESCROW_ID,
      state: "FUNDED",
      complete: false,
      exactComplete: false,
    },
  ]);

  const header =
    "Minor-unit conversion + settlement completeness (toMinorUnits / fromMinorUnits / isSettlementComplete):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Settlement reports NDJSON transport (settlementReportsToNdjson / settlementReportsFromNdjson: ship the day-end batch, plain and keyed):",
      ),
    "minor-unit segment must follow the NDJSON transport segment",
  );
  assert.ok(
    text.includes(
      "  whole amount (golden deposit): toMinorUnits(10630) = 1063000; fromMinorUnits(1063000) = 10630 (round-trip cent-exact)",
    ),
  );
  assert.ok(
    text.includes(
      "  cents amount: toMinorUnits(19.99) = 1999; fromMinorUnits(1999) = 19.99 (round-trip cent-exact)",
    ),
  );
  assert.ok(
    text.includes(
      "  negative amount: toMinorUnits(-19.99) = -1999; fromMinorUnits(-1999) = -19.99 (sign-symmetric mirror of the cents amount, round-trip cent-exact)",
    ),
  );
  assert.ok(
    text.includes(
      "  float sum 0.1 + 0.2: amount 0.30000000000000004 -> toMinorUnits(0.30000000000000004) = 30; fromMinorUnits(30) = 0.3 (binary-float dust does not become a 31st cent; round-trip cent-exact)",
    ),
  );
  assert.ok(
    text.includes(
      `  isSettlementComplete(${DEMO_ESCROW_ID} RELEASED) = true; with { exact: true } = true (terminal, nothing locked, deposit conserved to the cent)`,
    ),
  );
  assert.ok(
    text.includes(
      `  isSettlementComplete(${DEMO_REFUND_ESCROW_ID} REFUNDED) = true; with { exact: true } = true (a full refund is a completed settlement too)`,
    ),
  );
  assert.ok(
    text.includes(
      `  isSettlementComplete(${DEMO_PENDING_ESCROW_ID} FUNDED) = false; with { exact: true } = false (still funded, nothing settled yet)`,
    ),
  );
});

test("demo minor-unit conversion + settlement-completeness segment is deterministic: two runs print byte-identical lines", async () => {
  const header =
    "Minor-unit conversion + settlement completeness (toMinorUnits / fromMinorUnits / isSettlementComplete):";
  const splitHeader =
    "Arbitration split + staged partial releases (settleArbitrationSplit / settlePartialReleasesCents):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(splitHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  assert.equal(segA.length, 9);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.minorUnitConversions, b.minorUnitConversions);
  assert.deepEqual(a.settlementCompleteReadings, b.settlementCompleteReadings);
});

test("demo shows the arbitration-split + staged partial-releases segment in-process: party figures conserve, tranches clear the balance", async () => {
  const { arbitrationSplitDollarSettlement, partialReleasesCentsBatch, lines } =
    await runDemo();
  const text = lines.join("\n");

  // Hand-pinned fixtures: golden 70/30 split in dollars, three
  // staged tranches in cents against the same deposit.
  assert.deepEqual(DEMO_ARBITRATION_SPLIT_INPUTS, {
    gross: 10630,
    creator: 7441,
    proFeeBps: 500,
  });
  assert.deepEqual(DEMO_PARTIAL_RELEASES_CENTS_INPUTS, {
    grossCents: 1063000,
    releasesCents: [425200, 318900, 318900],
    proFeeBps: 500,
  });
  assert.deepEqual(arbitrationSplitDollarSettlement, {
    gross: 10630,
    creator: 7441,
    sponsor: 3189,
    proFee: 372.05,
    referralCredits: 0,
    creatorNet: 7068.95,
    totalOutflow: 10630,
    balanced: true,
  });
  assert.deepEqual(partialReleasesCentsBatch, {
    grossCents: 1063000,
    releases: [
      {
        releasedCents: 425200,
        proFeeCents: 21260,
        referralCreditsCents: 0,
        netCents: 403940,
        remainingCents: 637800,
      },
      {
        releasedCents: 318900,
        proFeeCents: 15945,
        referralCreditsCents: 0,
        netCents: 302955,
        remainingCents: 318900,
      },
      {
        releasedCents: 318900,
        proFeeCents: 15945,
        referralCreditsCents: 0,
        netCents: 302955,
        remainingCents: 0,
      },
    ],
    totalReleasedCents: 1063000,
    totalProFeeCents: 53150,
    totalReferralCreditsCents: 0,
    totalNetCents: 1009850,
    remainingCents: 0,
  });

  const header =
    "Arbitration split + staged partial releases (settleArbitrationSplit / settlePartialReleasesCents):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Minor-unit conversion + settlement completeness (toMinorUnits / fromMinorUnits / isSettlementComplete):",
      ),
    "split segment must follow the minor-unit segment",
  );
  assert.ok(
    text.includes(
      "  arbitration split: settleArbitrationSplit(gross 10630, creator 7441, proFeeBps 500) -> creatorNet 7068.95, proFee 372.05, sponsor 3189, referralCredits 0, totalOutflow 10630, balanced true (fee on the creator share only; creatorNet + proFee + sponsor conserves the gross to the cent, agreeing with the cents split above at exactly x100)",
    ),
  );
  assert.ok(
    text.includes(
      "  staged releases: settlePartialReleasesCents(grossCents 1063000, releasesCents [425200, 318900, 318900], proFeeBps 500) -> 3 tranches, totalReleasedCents 1063000, totalProFeeCents 53150, totalNetCents 1009850, remainingCents 0",
    ),
  );
  assert.ok(
    text.includes(
      "  tranche 1: releasedCents 425200, proFeeCents 21260, netCents 403940, cumulativeReleasedCents 425200, remainingCents 637800",
    ),
  );
  assert.ok(
    text.includes(
      "  tranche 2: releasedCents 318900, proFeeCents 15945, netCents 302955, cumulativeReleasedCents 744100, remainingCents 318900",
    ),
  );
  assert.ok(
    text.includes(
      "  tranche 3: releasedCents 318900, proFeeCents 15945, netCents 302955, cumulativeReleasedCents 1063000, remainingCents 0 (final tranche clears the locked balance; cumulative never exceeds the gross)",
    ),
  );
});

test("demo arbitration-split + staged partial-releases segment is deterministic: two runs print byte-identical lines", async () => {
  const header =
    "Arbitration split + staged partial releases (settleArbitrationSplit / settlePartialReleasesCents):";
  const batchHeader =
    "Batch totals (totalDeposited / totalLocked / totalReleased):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(batchHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.arbitrationSplitDollarSettlement, b.arbitrationSplitDollarSettlement);
  assert.deepEqual(a.partialReleasesCentsBatch, b.partialReleasesCentsBatch);
});

test("demo shows the batch-totals segment in-process: mixed batch conserves deposited = locked + released + returned", async () => {
  const { batchTotals, lines } = await runDemo();
  const text = lines.join("\n");

  assert.deepEqual(DEMO_BATCH_TOTALS_INPUTS, [
    { id: "DEMO-BATCH-FUNDED", deposit: 1000, tranche: 0 },
    { id: "DEMO-BATCH-RELEASED", deposit: 2500, tranche: 0 },
    { id: "DEMO-BATCH-REFUNDED", deposit: 700, tranche: 200 },
    { id: "DEMO-BATCH-PARTIAL", deposit: 400, tranche: 150 },
  ]);
  assert.deepEqual(batchTotals, {
    escrows: [
      {
        escrowId: "DEMO-BATCH-FUNDED",
        state: "FUNDED",
        deposited: 1000,
        locked: 1000,
        released: 0,
        returned: 0,
      },
      {
        escrowId: "DEMO-BATCH-RELEASED",
        state: "RELEASED",
        deposited: 2500,
        locked: 0,
        released: 2500,
        returned: 0,
      },
      {
        escrowId: "DEMO-BATCH-REFUNDED",
        state: "REFUNDED",
        deposited: 700,
        locked: 0,
        released: 200,
        returned: 500,
      },
      {
        escrowId: "DEMO-BATCH-PARTIAL",
        state: "FUNDED",
        deposited: 400,
        locked: 250,
        released: 150,
        returned: 0,
      },
    ],
    totalDeposited: 4600,
    totalLocked: 1250,
    totalReleased: 2850,
    totalReturned: 500,
  });
  assert.equal(
    batchTotals.totalDeposited,
    batchTotals.totalLocked +
      batchTotals.totalReleased +
      batchTotals.totalReturned,
  );

  const header = "Batch totals (totalDeposited / totalLocked / totalReleased):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Arbitration split + staged partial releases (settleArbitrationSplit / settlePartialReleasesCents):",
      ),
    "batch-totals segment must follow the split segment",
  );
  assert.ok(
    text.includes(
      "  DEMO-BATCH-REFUNDED (REFUNDED): deposited 700, locked 0, released 200, returned 500",
    ),
  );
  assert.ok(
    text.includes(
      "  batch of 4: totalDeposited 4600, totalLocked 1250, totalReleased 2850, returned 500 (conservation: deposited 4600 = locked 1250 + released 2850 + returned 500; terminal escrows hold 0 locked, and the refunded escrow counts only its pre-refund tranche as released)",
    ),
  );
});

test("demo batch-totals segment is deterministic: two runs print byte-identical lines", async () => {
  const header = "Batch totals (totalDeposited / totalLocked / totalReleased):";
  const nextHeader =
    "Unspecified settlement currency (UNSPECIFIED_SETTLEMENT_CURRENCY):";
  const segment = (ls: string[]) =>
    ls.slice(ls.indexOf(header) - 1, ls.indexOf(nextHeader) - 1);
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  assert.equal(segA.length, 7);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.batchTotals, b.batchTotals);
});

test("demo shows the unspecified-currency segment in-process: currency-less report buckets under UNSPECIFIED beside explicit USD", async () => {
  const { unspecifiedCurrency, lines } = await runDemo();
  const text = lines.join("\n");

  assert.deepEqual(DEMO_UNSPECIFIED_CURRENCY_INPUTS, {
    unspecifiedId: "DEMO-CURRENCY-UNSPECIFIED",
    explicitId: "DEMO-CURRENCY-USD",
    explicitCurrency: "USD",
  });
  assert.equal(UNSPECIFIED_SETTLEMENT_CURRENCY, "UNSPECIFIED");
  assert.deepEqual(unspecifiedCurrency, {
    constant: "UNSPECIFIED",
    unspecifiedEscrowId: "DEMO-CURRENCY-UNSPECIFIED",
    unspecifiedReportCurrency: null,
    unspecifiedBucketReports: 1,
    unspecifiedBucketTotalDeposit: 10630,
    explicitEscrowId: "DEMO-CURRENCY-USD",
    explicitReportCurrency: "USD",
    explicitBucketReports: 1,
    explicitBucketTotalDeposit: 10630,
    bucketKeys: ["UNSPECIFIED", "USD"],
  });

  const header =
    "Unspecified settlement currency (UNSPECIFIED_SETTLEMENT_CURRENCY):";
  assert.ok(
    text.indexOf(header) >
      text.indexOf(
        "Batch totals (totalDeposited / totalLocked / totalReleased):",
      ),
    "unspecified-currency segment must follow the batch-totals segment",
  );
  assert.ok(
    text.includes(
      '  DEMO-CURRENCY-USD: report currency "USD" -> summary bucket "USD" (explicit code carried verbatim)',
    ),
  );
  assert.ok(
    text
      .trimEnd()
      .endsWith(
        "  batch buckets: [UNSPECIFIED, USD], 1 report each, totalDeposit 10630 per bucket (a mixed batch is read bucket by bucket, never as single-currency money)",
      ),
  );
});

test("demo unspecified-currency segment is deterministic: two runs print byte-identical lines", async () => {
  const header =
    "Unspecified settlement currency (UNSPECIFIED_SETTLEMENT_CURRENCY):";
  const segment = (ls: string[]) => ls.slice(ls.indexOf(header) - 1);
  const a = await runDemo();
  const b = await runDemo();
  const segA = segment(a.lines);
  assert.equal(segA.length, 5);
  assert.deepEqual(segA, segment(b.lines));
  assert.deepEqual(a.unspecifiedCurrency, b.unspecifiedCurrency);
});
