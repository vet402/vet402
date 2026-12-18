import type { ProtectOutcomeRow } from "@/lib/protect/evidence";

export function mapRow(r: Record<string, unknown>): ProtectOutcomeRow {
  return {
    idempotencyKey: String(r.idempotency_key ?? ""),
    paymentInfoHash: String(r.payment_info_hash),
    itemIndex: r.item_index === null || r.item_index === undefined ? null : Number(r.item_index),
    lane: String(r.lane),
    amount: String(r.amount),
    verdict: String(r.verdict) as "pass" | "fail",
    reasonCodes: Array.isArray(r.reason_codes) ? (r.reason_codes as string[]) : [],
    captureTxHash: r.capture_tx_hash ? String(r.capture_tx_hash) : null,
    voidTxHash: r.void_tx_hash ? String(r.void_tx_hash) : null,
    decidedAt: new Date(String(r.decided_at)).toISOString(),
    affiliated: Boolean(r.affiliated),
    origin: String(r.origin),
    receiver: String(r.receiver),
    chain: String(r.chain),
  };
}