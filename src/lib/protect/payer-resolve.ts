import { decodeEventLog, keccak256, toHex } from "viem";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { payerKeyFromAddress } from "@/lib/protect/payer-hash";

export type ProtectRpc = {
  getTransactionReceipt: (hash: `0x${string}`) => Promise<{ logs: { topics: readonly `0x${string}`[]; data: `0x${string}` }[] } | null>;
  getLogs: (args: {
    topics: [`0x${string}`, `0x${string}`];
    fromBlock: bigint;
    toBlock: bigint;
  }) => Promise<{ topics: readonly `0x${string}`[]; data: `0x${string}` }[]>;
};

const PAYMENT_AUTHORIZED = keccak256(toHex("PaymentAuthorized(bytes32,(address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256),uint256,address)"));

const LOG_CHUNK_BLOCKS = 50_000n;
const WINDOW_SEC = 7 * 24 * 60 * 60;
const RPC_TIMEOUT_MS = 2000;
const RPC_MAX_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function withBackoff<T>(fn: () => Promise<T>): Promise<T | null> {
  for (let i = 0; i < RPC_MAX_RETRIES; i++) {
    try {
      return await fn();
    } catch {
      await sleep(2 ** i * 250);
    }
  }
  return null;
}

function payerFromAuthorizedLog(log: { topics: readonly `0x${string}`[]; data: `0x${string}` }): string | null {
  try {
    const decoded = decodeEventLog({
      abi: [
        {
          type: "event",
          name: "PaymentAuthorized",
          inputs: [
            { name: "paymentInfoHash", type: "bytes32", indexed: true },
            {
              name: "paymentInfo",
              type: "tuple",
              indexed: false,
              components: [
                { name: "operator", type: "address" },
                { name: "payer", type: "address" },
                { name: "receiver", type: "address" },
                { name: "token", type: "address" },
                { name: "maxAmount", type: "uint120" },
                { name: "preApprovalExpiry", type: "uint48" },
                { name: "authorizationExpiry", type: "uint48" },
                { name: "refundExpiry", type: "uint48" },
                { name: "minFeeBps", type: "uint16" },
                { name: "maxFeeBps", type: "uint16" },
                { name: "feeReceiver", type: "address" },
                { name: "salt", type: "uint256" },
              ],
            },
            { name: "amount", type: "uint256", indexed: false },
            { name: "collector", type: "address", indexed: false },
          ],
        },
      ],
      data: log.data,
      topics: log.topics as [`0x${string}`, ...`0x${string}`[]],
    });
    const info = decoded.args.paymentInfo as { payer: string };
    return info.payer ?? null;
  } catch {
    return null;
  }
}

async function payerFromTx(
  rpc: ProtectRpc,
  txHash: string | null | undefined,
): Promise<string | null> {
  if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
  const receipt = await withBackoff(() =>
    Promise.race([
      rpc.getTransactionReceipt(txHash as `0x${string}`),
      sleep(RPC_TIMEOUT_MS).then(() => {
        throw new Error("timeout");
      }),
    ]),
  );
  if (!receipt?.logs?.length) return null;
  for (const log of receipt.logs) {
    if (log.topics[0]?.toLowerCase() !== PAYMENT_AUTHORIZED.toLowerCase()) continue;
    const payer = payerFromAuthorizedLog(log);
    if (payer) return payer;
  }
  return null;
}

async function payerFromLogs(
  rpc: ProtectRpc,
  paymentInfoHash: string,
  decidedAt: string,
  blockTimeSec: number,
  latestBlock: bigint,
): Promise<string | null> {
  const decidedSec = Math.floor(Date.parse(decidedAt) / 1000);
  if (!Number.isFinite(decidedSec)) return null;
  const fromSec = decidedSec - WINDOW_SEC;
  const toSec = decidedSec + WINDOW_SEC;
  const fromBlock = latestBlock > 0n ? latestBlock - BigInt(Math.floor((Date.now() / 1000 - fromSec) / blockTimeSec)) : 0n;
  const toBlock = latestBlock;
  const topic1 = paymentInfoHash.toLowerCase() as `0x${string}`;
  let cursor = fromBlock > 0n ? fromBlock : 0n;
  while (cursor <= toBlock) {
    const end = cursor + LOG_CHUNK_BLOCKS > toBlock ? toBlock : cursor + LOG_CHUNK_BLOCKS;
    const logs = await withBackoff(() =>
      Promise.race([
        rpc.getLogs({ topics: [PAYMENT_AUTHORIZED, topic1], fromBlock: cursor, toBlock: end }),
        sleep(RPC_TIMEOUT_MS).then(() => {
          throw new Error("timeout");
        }),
      ]),
    );
    if (logs?.length === 1) {
      const payer = payerFromAuthorizedLog(logs[0]!);
      if (payer) return payer;
    }
    if (logs && logs.length > 1) return null;
    cursor = end + 1n;
  }
  return null;
}

export type PayerResolveBatch = {
  rows: readonly ProtectOutcomeRow[];
  batchByHash: ReadonlyMap<string, ProtectOutcomeRow>;
};

export async function resolvePayerForRow(
  row: ProtectOutcomeRow,
  batch: PayerResolveBatch,
  rpc: ProtectRpc,
  chain: string,
  pools: ReadonlySet<string>,
  latestBlock: bigint,
  blockTimeSec = 2,
): Promise<{ payerKey: string | null; resolution: "tier1_tx" | "tier2_batch_tx" | "tier3_logs" | "unresolved" }> {
  const tx =
    row.verdict === "pass" ? row.captureTxHash : row.voidTxHash;
  let payer = await payerFromTx(rpc, tx);
  if (payer) {
    const payerKey = payerKeyFromAddress(chain, payer, pools);
    if (payerKey) return { payerKey, resolution: "tier1_tx" };
    return { payerKey: null, resolution: "unresolved" };
  }
  const batchRow = batch.batchByHash.get(row.paymentInfoHash.toLowerCase());
  if (batchRow) {
    const btx = batchRow.verdict === "pass" ? batchRow.captureTxHash : batchRow.voidTxHash;
    payer = await payerFromTx(rpc, btx);
    if (payer) {
      const payerKey = payerKeyFromAddress(chain, payer, pools);
      if (payerKey) return { payerKey, resolution: "tier2_batch_tx" };
      return { payerKey: null, resolution: "unresolved" };
    }
  }
  payer = await payerFromLogs(rpc, row.paymentInfoHash, row.decidedAt, blockTimeSec, latestBlock);
  if (payer) {
    const payerKey = payerKeyFromAddress(chain, payer, pools);
    if (payerKey) return { payerKey, resolution: "tier3_logs" };
    return { payerKey: null, resolution: "unresolved" };
  }
  return { payerKey: null, resolution: "unresolved" };
}

export function buildBatchIndex(rows: readonly ProtectOutcomeRow[]): PayerResolveBatch {
  const batchByHash = new Map<string, ProtectOutcomeRow>();
  for (const r of rows) {
    if (r.itemIndex === null) batchByHash.set(r.paymentInfoHash.toLowerCase(), r);
  }
  return { rows, batchByHash };
}

export function unitKeysNeedingPayer(rows: readonly ProtectOutcomeRow[]): string[] {
  return rows.map((r) => normalizedUnitKey(r.paymentInfoHash, r.itemIndex));
}