// 承認払いの読み手が使う RPC（読むだけ）。Base は今までと同じ getPublicClient。
// Celo は CELO_RPC_URL が無ければ例外。celoRpcUrl() は公開の RPC に倒れるので、その前にここで止める。
import { getCeloPublicClient } from "@/lib/chain/celo";
import { getPublicClient } from "@/lib/chain/client";
import { defaultPayerUsdcBalance } from "@/lib/observatory/payer-funds";
import { APPROVAL_BASE, APPROVAL_CELO, type ApprovalChain } from "./networks";

export function approvalChainClient(chain: ApprovalChain): ReturnType<typeof getPublicClient> {
  if (chain.caip2 === APPROVAL_BASE.caip2) return getPublicClient(chain.chainId);
  if (chain.caip2 === APPROVAL_CELO.caip2) {
    if (!process.env.CELO_RPC_URL?.trim()) throw new Error("celo_rpc_unset: CELO_RPC_URL is required for payment approvals on Celo");
    return getCeloPublicClient("live");
  }
  throw new Error(`approval_chain_without_reader:${chain.caip2}`);
}

/**
 * RPC が本当に行の網の物かを確かめた client。CELO_RPC_URL が別の網を指していたら例外。
 * 別の網を読むと、Celo では委任のある財布を EOA と呼び、使用済みも読めない。Base は今までどおり聞かない。
 */
export async function approvalClientOnItsChain(chain: ApprovalChain): Promise<ReturnType<typeof getPublicClient>> {
  const client = approvalChainClient(chain);
  if (chain.caip2 !== APPROVAL_BASE.caip2 && (await client.getChainId()) !== chain.chainId) throw new Error("celo_rpc_wrong_chain");
  return client;
}

/** 承認の額を持っているかの残高読み。RPC の決まりは approvalChainClient と同じ。 */
export async function readApprovalUsdcBalance(owner: string, chain: ApprovalChain): Promise<bigint> {
  if (chain.caip2 === APPROVAL_BASE.caip2) return defaultPayerUsdcBalance({ chain: "base", owner });
  approvalChainClient(chain);
  return defaultPayerUsdcBalance({ chain: "celo", owner });
}
