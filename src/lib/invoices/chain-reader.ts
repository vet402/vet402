// ============================================================
// 請求の支払い 1 件をチェーンだけで読む。Base と Base Sepolia の USDC だけ。
// 入口: createInvoiceChainReader（見回りと支払いの口が使う）、readInvoicePayment（決め方。試験はこれを回す）、judgeInvoiceReceipt。
// ============================================================
import { createPublicClient, http, parseAbi, type Hex, type Log } from "viem";
import { baseSepolia } from "viem/chains";
import {
  AUTHORIZATION_CANCELED_EVENT,
  AUTHORIZATION_CANCELED_TOPIC,
  AUTHORIZATION_USED_EVENT,
  AUTHORIZATION_USED_TOPIC,
  TRANSFER_TOPIC,
  findBlockByTime,
} from "@/lib/billing/pro-usdc-confirm";
import { getLogsChunked } from "@/lib/chain/chunked-logs";
import { getLogScanClient } from "@/lib/chain/client";
import { withDeadline } from "@/lib/util/deadline";
import { INVOICE_CHAINS } from "./chains";
import type { ChainPaymentView, ChainTransferView, InvoiceChainReader } from "./types";
import { INVOICE_MAX_TIMEOUT_SECONDS } from "./validate";

/** これより浅いブロックでは何も決めない。 */
export const INVOICE_CONFIRMATIONS = 12n;

/** サーバーの時計がチェーンより進んでいる分。 */
export const INVOICE_RANGE_CLOCK_SLACK_SEC = 120;

export type InvoiceAuthLog = { kind: "used" | "canceled"; tx: string; blockNumber: bigint };
export type InvoiceReceiptLog = { address: string; topics: readonly unknown[]; data: string };
export type InvoiceReceipt = { success: boolean; blockNumber: bigint; logs: readonly InvoiceReceiptLog[] };

/** チェーンの読み取り。読めない時は throw する（「無かった」と答えない）。 */
export type InvoiceChainRpc = {
  chainId(): Promise<number>;
  headNumber(): Promise<bigint>;
  block(n: bigint): Promise<{ hash: string; timestamp: bigint }>;
  authorizationState(payer: Hex, nonce: Hex, atBlock: bigint): Promise<boolean>;
  /** 範囲の全部を読めた時だけ返す。 */
  authorizationLogs(q: {
    payer: Hex;
    nonce: Hex;
    fromBlock: bigint;
    toBlock: bigint;
    deadlineMs: number;
  }): Promise<InvoiceAuthLog[]>;
  receipt(tx: Hex): Promise<InvoiceReceipt>;
};

const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const topicOf = (address: string) => `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;

function isAuthLog(log: InvoiceReceiptLog, usdc: string, topic0: string, payer: string, nonce: string): boolean {
  return (
    same(log.address, usdc) &&
    same(log.topics[0], topic0) &&
    same(log.topics[1], topicOf(payer)) &&
    same(log.topics[2], nonce)
  );
}

/**
 * この署名が動かした Transfer。USDC は AuthorizationUsed の直後のログにその署名の Transfer を出す
 * （FiatTokenV2 の _transferWithAuthorization。judgeReceipt と同じ読み方）。同じ取引の別の Transfer は、別の署名の物なので数えない。
 * 対が読めない受領は null。
 */
export function judgeInvoiceReceipt(
  receipt: InvoiceReceipt,
  q: { tx: string; usdc: string; payer: string; nonce: string },
): Extract<ChainTransferView, { kind: "matched" }> | null {
  if (!receipt.success) return null;
  const at = receipt.logs.findIndex((l) => isAuthLog(l, q.usdc, AUTHORIZATION_USED_TOPIC, q.payer, q.nonce));
  const next = at < 0 ? undefined : receipt.logs[at + 1];
  if (!next || !same(next.address, q.usdc) || !same(next.topics[0], TRANSFER_TOPIC)) return null;
  if (!same(next.topics[1], topicOf(q.payer))) return null;
  const to = next.topics[2];
  if (typeof to !== "string" || !/^0x[0-9a-f]{64}$/i.test(to) || !/^0x[0-9a-f]{64}$/i.test(next.data)) return null;
  return {
    kind: "matched",
    tx: q.tx,
    from: q.payer,
    to: `0x${to.slice(-40).toLowerCase()}`,
    amountAtomic: BigInt(next.data).toString(),
    asset: q.usdc,
  };
}

/**
 * 1 つのブロックを決め、そこで全部を読む。
 * - 署名の期限を過ぎたブロックが十分深ければ、期限の直後のブロック。この署名が動けるのは期限より前だけなので、答えはそこで決まる。
 * - まだなら、先端から 12 後ろのブロック。
 * 読めない・食い違う・対が見つからない時は null（請求も認可も動かさない）。
 */
export async function readInvoicePayment(
  q: Parameters<InvoiceChainReader>[0],
  rpc: InvoiceChainRpc,
  budgetMs: number,
): Promise<ChainPaymentView | null> {
  const chain = INVOICE_CHAINS[q.network];
  if (!chain || !same(q.asset, chain.usdc)) return null;
  if (!/^0x[0-9a-f]{40}$/i.test(q.payer) || !/^0x[0-9a-f]{64}$/i.test(q.nonce)) return null;
  const payer = q.payer as Hex;
  const nonce = q.nonce as Hex;
  const startedAt = Date.now();
  const left = () => budgetMs - (Date.now() - startedAt);
  const step = <T>(name: string, run: () => Promise<T>): Promise<T> => {
    if (left() <= 0) throw new Error(`deadline:${name}`);
    return withDeadline(run(), left(), `invoice_chain_${name}`);
  };
  const timestampOf = async (n: bigint) => (await step("block", () => rpc.block(n))).timestamp;

  try {
    if ((await step("chain_id", () => rpc.chainId())) !== chain.chainId) return null;
    const head = await step("head", () => rpc.headNumber());
    if (head < INVOICE_CONFIRMATIONS) return null;
    const deepNumber = head - INVOICE_CONFIRMATIONS;
    const deep = { number: deepNumber, timestamp: await timestampOf(deepNumber) };
    const validBefore = BigInt(q.validBefore);
    const over = deep.timestamp >= validBefore;
    const at = over ? await findBlockByTime(timestampOf, validBefore, deep, "end") : deep.number;
    if (at === null || at > deep.number) return null;
    const pinned = await step("pinned_block", () => rpc.block(at));
    if (over && pinned.timestamp < validBefore) return null;
    const block = { hash: pinned.hash, timestamp: Number(pinned.timestamp), confirmations: Number(head - at) };

    const nonceUsed = await step("authorization_state", () => rpc.authorizationState(payer, nonce, at));
    const unused: ChainPaymentView = { block, nonceUsed: false, nonceTx: null, transfer: { kind: "unknown" } };
    // 期限の前で、まだ使われていない。これから使われうる。
    if (!nonceUsed && !over) return unused;

    // 受け付けるのは期限まで INVOICE_MAX_TIMEOUT_SECONDS 以内の署名だけで、その時は未使用。使われたならこの範囲の中。
    const floor = validBefore - BigInt(INVOICE_MAX_TIMEOUT_SECONDS + INVOICE_RANGE_CLOCK_SLACK_SEC);
    const fromBlock = await findBlockByTime(timestampOf, floor, { number: at, timestamp: pinned.timestamp }, "start");
    if (fromBlock === null) return null;
    const logs = (
      await step("authorization_logs", () =>
        rpc.authorizationLogs({ payer, nonce, fromBlock, toBlock: at, deadlineMs: Math.max(1, left()) }),
      )
    ).filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= at);

    // 「使われていない」は、状態とログの両方が言う時だけ。
    if (!nonceUsed) return logs.length === 0 ? unused : null;

    const usedIn = new Map(logs.filter((l) => l.kind === "used").map((l) => [l.tx.toLowerCase(), l]));
    if (usedIn.size === 0) {
      const canceled = logs.find((l) => l.kind === "canceled");
      if (!canceled) return null;
      const tx = canceled.tx.toLowerCase();
      return { block, nonceUsed: true, nonceTx: tx, transfer: { kind: "canceled", tx } };
    }
    if (usedIn.size > 1) return null;
    const [[tx, log]] = [...usedIn];
    const receipt = await step("receipt", () => rpc.receipt(tx as Hex));
    if (receipt.blockNumber !== log.blockNumber) return null;
    const transfer = judgeInvoiceReceipt(receipt, { tx, usdc: chain.usdc, payer, nonce });
    return transfer && { block, nonceUsed: true, nonceTx: tx, transfer };
  } catch {
    return null;
  }
}

const AUTHORIZATION_STATE_ABI = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
]);

type Client = Pick<
  ReturnType<typeof getLogScanClient>,
  "getChainId" | "getBlockNumber" | "getBlock" | "getLogs" | "readContract" | "getTransactionReceipt"
>;

/** ログは event と args で絞る（viem は生の topics を捨てる）。返った物も、もう一度 1 本ずつ確かめる。 */
export function viemInvoiceRpc(client: Client, usdc: string): InvoiceChainRpc {
  const logsOf = async (
    kind: InvoiceAuthLog["kind"],
    q: Parameters<InvoiceChainRpc["authorizationLogs"]>[0],
  ): Promise<InvoiceAuthLog[]> => {
    const topic0 = kind === "used" ? AUTHORIZATION_USED_TOPIC : AUTHORIZATION_CANCELED_TOPIC;
    const logs = (await getLogsChunked(
      client as unknown as Parameters<typeof getLogsChunked>[0],
      {
        address: usdc as Hex,
        event: kind === "used" ? AUTHORIZATION_USED_EVENT : AUTHORIZATION_CANCELED_EVENT,
        args: { authorizer: q.payer, nonce: q.nonce },
        fromBlock: q.fromBlock,
        toBlock: q.toBlock,
      } as Parameters<typeof getLogsChunked>[1],
      undefined,
      undefined,
      { deadlineMs: q.deadlineMs, delayMs: 0 },
    )) as Log[];
    return logs.flatMap((l) =>
      isAuthLog(l, usdc, topic0, q.payer, q.nonce) && l.blockNumber != null && l.transactionHash
        ? [{ kind, tx: l.transactionHash.toLowerCase(), blockNumber: l.blockNumber }]
        : [],
    );
  };
  return {
    chainId: () => client.getChainId(),
    headNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    async block(n) {
      const b = await client.getBlock({ blockNumber: n });
      if (!b.hash) throw new Error("block_without_hash");
      return { hash: b.hash, timestamp: b.timestamp };
    },
    async authorizationState(payer, nonce, atBlock) {
      const v = await client.readContract({
        address: usdc as Hex,
        abi: AUTHORIZATION_STATE_ABI,
        functionName: "authorizationState",
        args: [payer, nonce],
        blockNumber: atBlock,
      });
      if (typeof v !== "boolean") throw new Error("authorization_state_not_boolean");
      return v;
    },
    async authorizationLogs(q) {
      const [used, canceled] = await Promise.all([logsOf("used", q), logsOf("canceled", q)]);
      return [...used, ...canceled];
    },
    async receipt(tx) {
      const r = await client.getTransactionReceipt({ hash: tx });
      return { success: r.status === "success", blockNumber: r.blockNumber, logs: r.logs };
    },
  };
}

function rpcFor(network: string): InvoiceChainRpc | null {
  const chain = INVOICE_CHAINS[network];
  if (!chain) return null;
  const client =
    chain.chainId === 8453
      ? getLogScanClient(chain.chainId)
      : (createPublicClient({ chain: baseSepolia, transport: http(undefined, { timeout: 5_000, retryCount: 1 }) }) as unknown as Client);
  return viemInvoiceRpc(client, chain.usdc);
}

/** 1 件の読み取りに使う時間の上限。 */
export const INVOICE_CHAIN_BUDGET_MS = 12_000;

export function createInvoiceChainReader(
  pick: (network: string) => InvoiceChainRpc | null = rpcFor,
  budgetMs = INVOICE_CHAIN_BUDGET_MS,
): InvoiceChainReader {
  return async (q) => {
    const rpc = pick(q.network);
    return rpc && readInvoicePayment(q, rpc, budgetMs);
  };
}
