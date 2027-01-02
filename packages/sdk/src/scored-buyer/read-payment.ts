import { profileForCaip2 } from "../chain-profile.js";
import { readTransferLogs } from "../pay-or-refuse.js";
import { hex, num, quantity, readLog, settledTransfer, topic, Unreadable } from "../purchase-sheet/payment-log.js";
import { AUTHORIZATION_STATE_SELECTOR, AUTHORIZATION_USED_TOPIC, recordIsWellFormed, type RpcCaller, type SafePayJournalRecord } from "../safe-pay-journal.js";
import type { ReadPayment } from "./pay-forecast.js";

/** Clocks of the buyer and of the chain may differ by this much. */
const SLACK_SEC = 600;
const MAX_CALLS = 200;
const MAX_MS = 60_000;

/**
 * Reads what became of the authorization in one journal record. Everything is read at one final block, which is named
 * by its number. Null means not known: a used authorization whose transfer is not found is never told as unpaid.
 */
export function paymentReader({ rpc, nowMs }: { rpc: RpcCaller; nowMs: () => number }): ReadPayment {
  return async (record) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), MAX_MS);
    });
    try {
      let calls = 0;
      const counted: RpcCaller = async (method, params) => {
        calls += 1;
        if (calls > MAX_CALLS) throw new Unreadable();
        return rpc(method, params);
      };
      return await Promise.race([read(record, counted, nowMs), late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

async function read(record: SafePayJournalRecord, rpc: RpcCaller, nowMs: () => number): ReturnType<ReadPayment> {
  const chain = profileForCaip2(record.network);
  const { asset, payer, nonce } = record;
  const signedSec = Math.floor(Date.parse(record.recordedAt) / 1000);
  const endSec = Number(record.validBefore);
  const whole = recordIsWellFormed(record) && /^0x[0-9a-fA-F]{40}$/.test(record.payTo) && typeof record.amount === "string" && /^[0-9]+$/.test(record.amount);
  if (!whole || chain === null || !Number.isSafeInteger(signedSec) || !Number.isSafeInteger(endSec)) return null;
  if (num(await rpc("eth_chainId", [])) !== chain.chainId) return null;

  const block = async (tag: string): Promise<{ number: number; sec: number }> => {
    const b = (await rpc("eth_getBlockByNumber", [tag, false])) as { number?: unknown; timestamp?: unknown } | null;
    return { number: num(b?.number), sec: num(b?.timestamp) };
  };
  const final = await block("finalized");
  const state = await rpc("eth_call", [{ to: asset, data: `${AUTHORIZATION_STATE_SELECTOR}${topic(payer).slice(2)}${nonce.slice(2).toLowerCase()}` }, quantity(final.number)]);
  if (typeof state !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(state)) return null;
  if (hex(state) === 0n) return { found: false, final_block_sec: final.sec };

  const settled = async (tx: string): ReturnType<ReadPayment> => {
    const sent = settledTransfer(await rpc("eth_getTransactionReceipt", [tx]), tx, record);
    if (sent === undefined || sent.block > final.number || !/^0x0{24}[0-9a-f]{40}$/.test(sent.topics[2] ?? "")) return null;
    return { found: true, to: `0x${sent.topics[2]!.slice(26)}`, amount: String(hex(sent.data)) };
  };
  if (typeof record.txHash === "string") {
    const named = await settled(record.txHash);
    if (named !== null) return named;
  }

  /** The first block at or after `sec`, or the final block. */
  const firstAt = async (sec: number): Promise<number> => {
    let lo = 0;
    let hi = final.number;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const at = await block(quantity(mid));
      if (at.number !== mid) throw new Unreadable();
      if (at.sec < sec) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const from = await firstAt(signedSec - SLACK_SEC);
  const to = await firstAt(endSec + SLACK_SEC);
  const logs = await readTransferLogs(async (a, b) => {
    const rows = await rpc("eth_getLogs", [{ address: asset, fromBlock: quantity(Number(a)), toBlock: quantity(Number(b)), topics: [AUTHORIZATION_USED_TOPIC, topic(payer), nonce.toLowerCase()] }]);
    if (!Array.isArray(rows)) throw new Unreadable();
    return rows;
  }, BigInt(from), BigInt(to), nowMs);
  // The token takes an authorization once, so two of them are an answer that cannot be trusted.
  const txs = logs.ok ? new Set(logs.logs.map((l) => readLog(l).tx)) : new Set<string>();
  return txs.size === 1 ? settled([...txs][0]!) : null;
}
