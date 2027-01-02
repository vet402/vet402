import { ERC20_TRANSFER_TOPIC } from "../pay-or-refuse.js";
import { AUTHORIZATION_USED_TOPIC } from "../safe-pay-journal.js";
import { sameAddress } from "../terms-match.js";

/** A chain answer that cannot be read. Never the same as "there is no payment". */
export class Unreadable extends Error {}

export function hex(v: unknown): bigint {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) throw new Unreadable();
  return BigInt(v);
}
export function num(v: unknown): number {
  const n = Number(hex(v));
  if (!Number.isSafeInteger(n)) throw new Unreadable();
  return n;
}
export const quantity = (n: number): string => `0x${n.toString(16)}`;
export const topic = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;

export type Log = { address: string; topics: string[]; data: unknown; index: number; tx: string; block: number };
export function readLog(v: unknown): Log {
  const log = v as Record<string, unknown> | null;
  const { address, topics, transactionHash } = log ?? {};
  if (typeof address !== "string" || typeof transactionHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || !Array.isArray(topics) || !topics.every((t) => typeof t === "string")) throw new Unreadable();
  return { address, topics: topics.map((t: string) => t.toLowerCase()), data: log?.data, index: num(log?.logIndex), tx: transactionHash.toLowerCase(), block: num(log?.blockNumber) };
}

/**
 * The token transfer that settled one authorization, from the receipt of transaction `tx`. Undefined when that
 * transaction is not there, failed, or did not use the authorization. Throws `Unreadable` when it cannot be told.
 */
export function settledTransfer(receipt: unknown, tx: string, by: { asset: string; payer: string; nonce: string }): Log | undefined {
  const got = receipt as { status?: unknown; logs?: unknown } | null;
  const status = got === null ? 0 : num(got.status);
  if (status > 1) throw new Unreadable();
  if (got === null || status === 0) return undefined;
  if (!Array.isArray(got.logs)) throw new Unreadable();
  const logs = got.logs.map(readLog).sort((a, b) => a.index - b.index);
  if (logs.some((l) => l.tx !== tx.toLowerCase())) throw new Unreadable();
  const used = logs.find((l) => sameAddress(l.address, by.asset) && l.topics[0] === AUTHORIZATION_USED_TOPIC && l.topics[1] === topic(by.payer) && l.topics[2] === by.nonce.toLowerCase());
  // One transaction can hold several payments of one payer. The token reports an authorization and then its own transfer,
  // so the first transfer after this authorization is the only one that can be this payment.
  return used && logs.find((l) => l.index > used.index && sameAddress(l.address, by.asset) && l.topics[0] === ERC20_TRANSFER_TOPIC && l.topics[1] === topic(by.payer));
}
