// ============================================================
// CDP_PRE_BROADCAST_REASONS、CdpSettleSignal、classifyCdpSettle、logSafeReason を export する。
// 入口: CDP_PRE_BROADCAST_REASONS、CdpSettleSignal、classifyCdpSettle、logSafeReason。
// ============================================================
import type { SettleOutcome, SettleResult } from "@/lib/x402/cdp-facilitator";

/**
 * D1 K4（2026-12-10）: CDP の settle の結果を、芯の信号に読み直す。src/lib/x402/cdp-facilitator.ts は変えず、外で包む。
 *
 * success:false・tx なしのうち、放送の前に落ちたと言い切れるのは、facilitator が settle の前に verify をやり直して落とす
 * 種類の語だけ（設計書 §2.4・§7。B3' はこの「今の答えと同じ語＝verify で落ちる語」だけで入れ、広げない）。
 * それ以外の語は、参照実装（@x402/evm の settle）が放送後の例外でも success:false・transaction:"" を返すので、
 * お金が動いたかもしれない。charged:false と言わず、結果不明（pending）として扱う。
 *
 * 入れない語の例: invalid_exact_evm_nonce_already_used（使用済み＝誰かが提出した）、*_transaction_failed、
 * *_transaction_simulation_failed、invalid_transaction_state、invalid_exact_evm_transfer_event_mismatch、例外の文。
 */
export const CDP_PRE_BROADCAST_REASONS: ReadonlySet<string> = new Set([
  "insufficient_funds",
  "invalid_scheme",
  "invalid_network",
  "invalid_exact_evm_scheme",
  "invalid_exact_evm_network_mismatch",
  "invalid_exact_evm_payload",
  "invalid_exact_evm_payload_signature",
  "invalid_exact_evm_signature",
  "invalid_exact_evm_failed_to_verify_signature",
  "invalid_exact_evm_failed_to_parse_signature",
  "invalid_exact_evm_non_canonical_signature",
  "invalid_exact_evm_missing_eip712_domain",
  "invalid_exact_evm_token_name_mismatch",
  "invalid_exact_evm_token_version_mismatch",
  "invalid_exact_evm_eip3009_not_supported",
  "invalid_exact_evm_recipient_mismatch",
  "invalid_exact_evm_payload_recipient_mismatch",
  "invalid_exact_evm_authorization_value",
  "invalid_exact_evm_payload_authorization_value",
  "invalid_exact_evm_payload_authorization_value_mismatch",
  "invalid_exact_evm_payload_authorization_valid_before",
  "invalid_exact_evm_payload_authorization_valid_after",
  "invalid_exact_evm_insufficient_balance",
]);

export type CdpSettleSignal =
  | { kind: "success"; result: SettleResult; bazaarStatus?: string }
  | { kind: "rejected_pre_record"; reason: string }
  | { kind: "unknown"; detail: string; reason: string | null };

export function classifyCdpSettle(outcome: SettleOutcome): CdpSettleSignal {
  if (outcome.kind === "settled") return { kind: "success", result: outcome.result, bazaarStatus: outcome.bazaarStatus };
  if (outcome.kind === "failed") {
    const reason = outcome.result.errorReason ?? "settlement_failed";
    if (CDP_PRE_BROADCAST_REASONS.has(reason)) return { kind: "rejected_pre_record", reason };
    return { kind: "unknown", detail: "success_false_reason_not_pre_broadcast", reason: logSafeReason(reason) };
  }
  return { kind: "unknown", detail: outcome.detail, reason: null };
}

/** ログに出してよい形の語（[a-z0-9_] 64 字まで）。それ以外（例外の文など）は "other"。 */
export function logSafeReason(reason: string | undefined | null): string {
  return reason && /^[a-z0-9_]{1,64}$/.test(reason) ? reason : "other";
}
