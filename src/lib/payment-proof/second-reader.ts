// ============================================================
// 最初の読み手が「そのレシートは無い」と答えた時だけ聞く、2 番目の読み手。
// 入口: secondReceiptReaderFor、readReceiptAgain。呼び手: payment-proof/chain.ts（公開の答えの読み）。
// 注意: 台帳の照合（settlement-verify.ts）は使わない。settled の条件は、設定された RPC だけで決まる。
// ============================================================
import { createPublicClient, http } from "viem";
import { ARC_CHAIN_ID, ARC_PUBLIC_RPC_URL } from "@/lib/chain/arc";
import { CELO_CHAIN_ID } from "@/lib/chain/celo";
import { receiptMissing, type EvmVerifyClient } from "@/lib/observatory/settlement-verify-types";

/**
 * 網ごとの 2 番目の読み手。実測 2026-12-30（自社の購入の取引を 1 件 5 回ずつ、eth_getTransactionReceipt）:
 *   Celo  forno.celo.org は 12/01〜12/09 の 3 件で 15 回中 7 回だけ返し、celo-rpc.publicnode.com は 15 回中 15 回返した。
 *         forno は 12/29 以降の 2 件では 10 回中 10 回、同じ古い取引のブロック本体は 12 回中 12 回返した。
 *   Arc   rpc.mainnet.arc.io が 15 回中 1 回だけ null。arc-rpc.publicnode.com は古い取引をほとんど持たないので、公式にもう一度聞く。
 * Base・Arbitrum・Avalanche・BNB・Tempo・Robinhood は同じ測り方で欠けが 0 回だったので載せない。
 */
const SECOND_RECEIPT_RPC: ReadonlyMap<number, string> = new Map([
  [CELO_CHAIN_ID, "https://celo-rpc.publicnode.com"],
  [ARC_CHAIN_ID, ARC_PUBLIC_RPC_URL],
]);

/** 答え全体の上限（8 秒）の中で終わるように短くする。 */
const SECOND_READ_TIMEOUT_MS = 2_500;

export function secondReceiptReaderFor(chainId: number): EvmVerifyClient | null {
  const url = SECOND_RECEIPT_RPC.get(chainId);
  return url ? createPublicClient({ transport: http(url, { timeout: SECOND_READ_TIMEOUT_MS, retryCount: 0 }) }) as unknown as EvmVerifyClient : null;
}

type Receipt = Awaited<ReturnType<EvmVerifyClient["getTransactionReceipt"]>>;

/**
 * 最初の読み手（first）が null と答えた取引を、second に聞く。
 *   missing     second も「無い」と答えた
 *   unreadable  second が答えない・別の網・別の取引を返した・レシートのブロックが first の同じ高さのブロックと一致しない・
 *               そのブロックの取引の一覧にこの取引が無い
 *   receipt     first の持つブロックの一覧にこの取引があり、second がそのレシートを返した。レシートの中身（状態・送金の記録）は second の答え
 */
export async function readReceiptAgain(
  chainId: number,
  tx: string,
  first: EvmVerifyClient,
  second: EvmVerifyClient,
): Promise<{ kind: "missing" } | { kind: "unreadable" } | { kind: "receipt"; receipt: Receipt }> {
  const receiptRead = second.getTransactionReceipt({ hash: tx as `0x${string}` }).then(
    (receipt) => ({ receipt, missing: false }),
    (error: unknown) => ({ receipt: null, missing: receiptMissing(error) }),
  );
  try {
    if (Number(await second.getChainId()) !== chainId) return { kind: "unreadable" };
    const { receipt, missing } = await receiptRead;
    if (missing) return { kind: "missing" };
    if (!receipt || receipt.transactionHash?.toLowerCase() !== tx.toLowerCase()) return { kind: "unreadable" };
    const block = await first.getBlock({ blockNumber: receipt.blockNumber });
    if (!block.hash || block.hash.toLowerCase() !== receipt.blockHash?.toLowerCase()) return { kind: "unreadable" };
    if (!block.transactions.some((t) => (typeof t === "string" ? t : (t as { hash: string }).hash).toLowerCase() === tx.toLowerCase())) return { kind: "unreadable" };
    return { kind: "receipt", receipt };
  } catch {
    return { kind: "unreadable" };
  }
}
