// ============================================================
// 承認払いが扱う網の表（2026-12-30・Celo を足した）。画面・署名の検証・チェーンの読み手が、全部ここから引く。
//
// chainId・USDC・EIP-712 の名前と版は、vet402 自身の支払いの正典（x402-payer.ts の EVM_PAY_CHAINS）の行をそのまま使う。
// 行（payment_approval_requests）の network から引き、表に無い網は null。null を Base と読み替えない。
// 旗（config.ts）は「新しい承認を開くか」だけを決める。この表は旗を見ない: 旗を切っても、開いた行は最後まで動く。
// このファイルは画面（ApproveWallet.tsx）も読む。env と RPC はここに置かない。
// ============================================================
import { BASE_CHAIN, CELO_CHAIN, type EvmPayChain } from "@/lib/observatory/x402-payer";

export type ApprovalChain = Pick<EvmPayChain, "caip2" | "chainId" | "usdc" | "eip712Name" | "eip712Version"> & {
  /** 人と AI に見せる名前。 */
  label: string;
  /** 断る時の符号（この網の払える accept が 402 に無い）。 */
  noAcceptCode: string;
};

const pinned = ({ caip2, chainId, usdc, eip712Name, eip712Version }: EvmPayChain) => ({ caip2, chainId, usdc, eip712Name, eip712Version });

export const APPROVAL_BASE: ApprovalChain = { ...pinned(BASE_CHAIN), label: "Base", noAcceptCode: "no_base_accept" };
export const APPROVAL_CELO: ApprovalChain = { ...pinned(CELO_CHAIN), label: "Celo", noAcceptCode: "no_celo_accept" };

const APPROVAL_CHAINS: readonly ApprovalChain[] = [APPROVAL_BASE, APPROVAL_CELO];

/** CAIP-2 の完全一致だけ。 */
export function approvalChainFor(network: string): ApprovalChain | null {
  return APPROVAL_CHAINS.find((c) => c.caip2 === network) ?? null;
}

/** 行の網と資産が、表の1行と両方合う時だけ返す。 */
export function approvalChainForAsset(row: { network: string; asset: string }): ApprovalChain | null {
  const chain = approvalChainFor(row.network);
  return chain && row.asset.toLowerCase() === chain.usdc.toLowerCase() ? chain : null;
}
