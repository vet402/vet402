// ============================================================
// L1 決済照合の結果の型と、レシートが無い例外の判定。
// 入口: SettlementVerifyResult、EvmVerifyClient、receiptMissing。呼び手: observatory/settlement-verify.ts、settlement-verify-tempo.ts。
// 注意: 各チェーンの照合器を import しない（settlement-verify と tempo の循環を切るため）。
// ============================================================
import { TransactionReceiptNotFoundError } from "viem";

import { getPublicClient } from "@/lib/chain/client";

/**
 * 照合が使う EVM RPC の面（テストでは偽物を注入する）。
 * Solana 側（settlement-verify-solana.ts の SolanaVerifyRpc）と同じ役割。
 */
export type EvmVerifyClient = Pick<
  ReturnType<typeof getPublicClient>,
  "getChainId" | "getBlockNumber" | "getTransactionReceipt" | "getBlock"
>;

export type SettlementVerifyResult =
  | { ok: true; blockTimestamp: Date | null; confirmations: bigint; blockNumber: bigint }
  | {
      ok: false;
      reason:
        | "malformed_tx"
        | "chain_not_yet_verifiable"
        | "rpc_unavailable"
        | "wrong_chain"
        | "tx_not_found"
        | "tx_reverted"
        | "insufficient_confirmations"
        | "no_matching_transfer"
        // 2026-09-04 監査 P1-1。どちらも「その tx はこの購入のものではない」で、
        // 売り手についての恒久の所見（TRANSIENT_REASONS に入れない）。
        //   nonce_not_used  我々が署名した EIP-3009 nonce が、その tx で
        //                   我々の authorizer によって消費されていない。
        //   tx_hash_reused  同じ tx を別の購入行が既に決済レシートに使っている。
        | "nonce_not_used"
        | "tx_hash_reused"
        // Solana 経路（settlement-verify-solana.ts）。EVM の
        // insufficient_confirmations / no_matching_transfer に相当する語彙を、
        // Solana の読み方（finalized・残高差分）に合わせて分けたもの。
        | "not_final"
        | "amount_mismatch"
        | "payee_mismatch"
        | "payer_mismatch";
      detail?: string;
    };

/**
 * RPC が「そのレシートは無い」と答えた例外か（viem の TransactionReceiptNotFoundError）。それ以外（タイムアウト・429・
 * 接続の失敗・JSON-RPC のエラー）は「読めなかった」であって「無い」ではない。Tempo の照合器も同じ判定を使う。
 */
export function receiptMissing(error: unknown): boolean {
  if (error instanceof TransactionReceiptNotFoundError) return true;
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "TransactionReceiptNotFoundError";
}
