// ============================================================
// USDG（Robinhood Chain・Permit2）の 1 つの署名が払われたかを、チェーンだけで決める（2026-12-23・監査 高2）。
// 入口: createUsdgChainResolver、readRobinhoodWalletCode。
// 決め方: Permit2 の nonceBitmap で使用済みかを見る。使用済みなら、payer → payTo の USDG の Transfer のうち、
//         その取引の calldata に同じ nonce がある物を探す（2026-12-23 に本番の決済 0xeb26d1b5…3760 で形を確かめた）。
// 決められない時は pending。推測で settled にも failed にもしない。
// ============================================================
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import type { ChainAuthorization, ChainResolution, ChainResolver } from "@/lib/payments/core/resolve";
import { PRO_USDC_CONFIRM_SEC, PRO_USDC_MAX_WINDOW_SEC, PRO_USDC_RANGE_CLOCK_SLACK_SEC } from "@/lib/billing/pro-usdc-plan";
import { withDeadline } from "@/lib/util/deadline";
import { TOPICS } from "../../../packages/rwa/events";
import { hex, padAddress, rpcBatch, rpcCall, type JsonRpcCall } from "../../../packages/rwa/rpc";
import { PERMIT2, USDG } from "../../../packages/rwa/x402";

const PERMIT2_ABI = parseAbi(["function nonceBitmap(address owner, uint256 wordPos) view returns (uint256)"]);
const RPC_OPTIONS = { retries: 1, timeoutMs: 5_000 } as const;
/** 時刻からブロックを探す読みの上限。1 回ごとに区間は必ず狭まる。 */
const MAX_BLOCK_READS = 40;

export type UsdgRpc = (calls: JsonRpcCall[]) => Promise<unknown[]>;
type Block = { number: number; timestamp: number };

const defaultRpc: UsdgRpc = (calls) => rpcBatch(calls, RPC_OPTIONS);

/** 4663 の財布のコード。署名が合わない時に、契約の財布かどうかを見る。 */
export async function readRobinhoodWalletCode(address: Address): Promise<string | null> {
  return rpcCall<string | null>("eth_getCode", [address, "latest"], RPC_OPTIONS);
}

export function createUsdgChainResolver(rpc: UsdgRpc = defaultRpc, budgetMs = 15_000): ChainResolver {
  return {
    async resolve(a) {
      try {
        return await withDeadline(resolveUsdg(a, rpc), budgetMs, "usdg_chain_read");
      } catch {
        return { kind: "pending", reason: "chain_unreadable" };
      }
    },
  };
}

async function readBlock(rpc: UsdgRpc, at: number | "latest"): Promise<Block> {
  const [b] = (await rpc([{ method: "eth_getBlockByNumber", params: [at === "latest" ? at : hex(at), false] }])) as [
    { number: string; timestamp: string } | null,
  ];
  if (!b) throw new Error("block_missing");
  return { number: Number(b.number), timestamp: Number(b.timestamp) };
}

/** 時刻が ts 以下のいちばん新しいブロック。補間で寄せ、2 回に 1 回は半分に割るので、進みの速さが変わっても終わる。 */
async function lastBlockAt(rpc: UsdgRpc, ts: number, head: Block): Promise<number> {
  if (head.timestamp <= ts) return head.number;
  let lo: Block = { number: 0, timestamp: 0 };
  let hi = head;
  // 頭の近くの進みから見当をつける（1 秒あたりのブロック数）。
  const near = await readBlock(rpc, Math.max(1, head.number - 10_000));
  const rate = Math.max(1, (head.number - near.number) / Math.max(1, head.timestamp - near.timestamp));
  if (near.timestamp <= ts) lo = near;
  else hi = near;
  for (let i = 0; i < MAX_BLOCK_READS && hi.number - lo.number > 1; i++) {
    const guess = Math.round(hi.number - (hi.timestamp - ts) * rate);
    const middle = Math.floor((lo.number + hi.number) / 2);
    const pick = i % 2 === 0 ? guess : middle;
    const b = await readBlock(rpc, Math.min(hi.number - 1, Math.max(lo.number + 1, pick)));
    if (b.timestamp <= ts) lo = b;
    else hi = b;
  }
  if (hi.number - lo.number > 1) throw new Error("block_search_unfinished");
  return lo.number;
}

async function nonceUsed(rpc: UsdgRpc, a: ChainAuthorization, block: number): Promise<boolean> {
  const nonce = BigInt(a.nonce);
  const data = encodeFunctionData({ abi: PERMIT2_ABI, functionName: "nonceBitmap", args: [a.payer as Hex, nonce >> 8n] });
  const [word] = (await rpc([{ method: "eth_call", params: [{ to: PERMIT2, data }, hex(block)] }])) as [string];
  if (!/^0x[0-9a-fA-F]{64}$/.test(word)) throw new Error("nonce_bitmap_unreadable");
  return ((BigInt(word) >> (nonce & 255n)) & 1n) === 1n;
}

async function resolveUsdg(a: ChainAuthorization, rpc: UsdgRpc): Promise<ChainResolution> {
  const head = await readBlock(rpc, "latest");
  const closed = head.timestamp >= a.validBefore + PRO_USDC_CONFIRM_SEC;
  if (!(await nonceUsed(rpc, a, head.number))) return closed ? { kind: "failed", reason: "expired_unused" } : { kind: "open" };

  // 使われた時刻は (validAfter, deadline]。標準のクライアントは validAfter を過去に置くので、始まりは deadline の側から切る。
  const earliest = a.validBefore - PRO_USDC_MAX_WINDOW_SEC - PRO_USDC_RANGE_CLOCK_SLACK_SEC;
  const from = await lastBlockAt(rpc, Math.max(a.validAfter - 1, earliest, 0), head);
  const to = await lastBlockAt(rpc, a.validBefore + PRO_USDC_CONFIRM_SEC, head);
  const [logs] = (await rpc([
    {
      method: "eth_getLogs",
      params: [{ address: USDG, topics: [TOPICS.transfer, padAddress(a.payer), padAddress(a.payTo)], fromBlock: hex(from), toBlock: hex(to) }],
    },
  ])) as [{ data: string; transactionHash: string; removed?: boolean }[]];
  if (!Array.isArray(logs)) throw new Error("logs_unreadable");
  const nonceWord = BigInt(a.nonce).toString(16).padStart(64, "0");
  for (const log of logs) {
    if (log.removed || !/^0x[0-9a-fA-F]{64}$/.test(log.data) || BigInt(log.data) !== BigInt(a.valueAtomic)) continue;
    const [tx] = (await rpc([{ method: "eth_getTransactionByHash", params: [log.transactionHash] }])) as [{ input?: string } | null];
    if (!tx?.input) throw new Error("transaction_unreadable");
    if (tx.input.toLowerCase().includes(nonceWord)) return { kind: "settled", tx: log.transactionHash.toLowerCase() };
  }
  if (!closed) return { kind: "pending", reason: "used_transfer_not_found_yet" };
  // 始まりを切った時は、その前に使われていないと言えた時だけ failed にする。
  if (a.validAfter - 1 < earliest && (await nonceUsed(rpc, a, from))) return { kind: "pending", reason: "used_before_window" };
  return { kind: "failed", reason: "used_elsewhere" };
}
