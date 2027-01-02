import { profileForCaip2 } from "../chain-profile.js";
import { ERC20_TRANSFER_TOPIC, readTransferLogs } from "../pay-or-refuse.js";
import { decodePaymentRequired } from "../safe-pay-delivery.js";
import { AUTHORIZATION_USED_TOPIC, recordIsWellFormed, type RpcCaller, type SafePayJournalRecord } from "../safe-pay-journal.js";
import { verifySafePayReceipt, ZERO_BYTES32, type SafePayReceipt } from "../safe-pay-receipt.js";
import { normalizeAccept, sameAddress } from "../terms-match.js";
import type { PurchaseParts, SheetTransfer } from "./sheet.js";

export type GatherNote =
  | "offer_time_from_journal"
  /** No RPC was passed in, or the receipt names no transaction. */
  | "payment_not_looked_up"
  /** The chain has no successful transaction of this payment under that id. */
  | "payment_not_found"
  /** The chain could not be read, so nothing is known about the payment. */
  | "payment_not_read"
  | "refund_not_read"
  /** A transfer back names no purchase. It was matched by token, shop and payer only. */
  | "refund_matched_by_address"
  | "more_than_one_transfer_back";
export type GatherResult = { ok: true; parts: PurchaseParts; notes: GatherNote[] } | { ok: false; problems: string[] };
export type GatherInput = {
  receipt: SafePayReceipt;
  /** The journal record of the same payment. It has the nonce and the time before signing. */
  journal: SafePayJournalRecord;
  lookForRefund: boolean;
};
export type GatherDeps = {
  /** JSON-RPC of the chain of the payment. It is only read. */
  rpc: RpcCaller | null;
  nowMs: () => number;
  /** Pass one that reads the chain when the payer is a contract wallet. */
  verifyReceipt?: (receipt: SafePayReceipt) => Promise<{ valid: boolean }>;
};

class Unreadable extends Error {}
function hex(v: unknown): bigint {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) throw new Unreadable();
  return BigInt(v);
}
function num(v: unknown): number {
  const n = Number(hex(v));
  if (!Number.isSafeInteger(n)) throw new Unreadable();
  return n;
}
const quantity = (n: number): string => `0x${n.toString(16)}`;
const topic = (address: string): string => `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;

type Log = { address: string; topics: string[]; data: unknown; index: number; tx: string; block: number };
function readLog(v: unknown): Log {
  const log = v as Record<string, unknown> | null;
  const { address, topics, transactionHash } = log ?? {};
  if (typeof address !== "string" || typeof transactionHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || !Array.isArray(topics) || !topics.every((t) => typeof t === "string")) throw new Unreadable();
  return { address, topics: topics.map((t: string) => t.toLowerCase()), data: log?.data, index: num(log?.logIndex), tx: transactionHash.toLowerCase(), block: num(log?.blockNumber) };
}

/**
 * Reads what `purchaseSheet` needs for one payment of `safePay`: the buyer's signed receipt, the journal record and the chain.
 * It signs nothing and changes nothing. "Not there" and "could not be read" are never the same answer.
 * The human approval and the delivery proof are left null.
 */
export async function gatherPurchase(input: GatherInput, deps: GatherDeps): Promise<GatherResult> {
  try {
    return await gather(structuredClone(input), deps);
  } catch {
    return { ok: false, problems: ["input"] };
  }
}

async function gather({ receipt, journal, lookForRefund }: GatherInput, deps: GatherDeps): Promise<GatherResult> {
  const no = (problem: string): GatherResult => ({ ok: false, problems: [problem] });
  if (!(await (deps.verifyReceipt ?? verifySafePayReceipt)(structuredClone(receipt))).valid) return no("receipt_not_valid");
  const m = receipt.message;
  const signedAt = Date.parse(journal.recordedAt);
  const same = recordIsWellFormed(journal) && journal.network === m.network && journal.resource === m.resource && journal.amount === m.amount
    && sameAddress(journal.asset, m.asset) && sameAddress(journal.payTo, m.payTo) && sameAddress(journal.payer, m.payer) && Number.isSafeInteger(signedAt);
  if (!same) return no("journal_differs");
  const chain = profileForCaip2(m.network);
  if (chain === null) return no("network_not_supported");
  const accepts = decodePaymentRequired(receipt.evidence.paymentRequired)?.accepts;
  const offered = (Array.isArray(accepts) ? accepts : []).map((raw) => normalizeAccept(raw))
    .some((a) => a !== null && a.network === chain.network && sameAddress(a.asset, m.asset) && sameAddress(a.payTo, m.payTo) && a.amount === m.amount);
  if (!offered) return no("offer_not_in_402");

  const notes: GatherNote[] = ["offer_time_from_journal"];
  const { resource: url, method, network, asset, payTo } = m;
  // The receipt names whole seconds, so the time before signing is cut to whole seconds too.
  const at_ms = Math.floor(signedAt / 1000) * 1000;
  const parts: PurchaseParts = {
    offer: { url, method, network, asset, pay_to: payTo, amount: m.amount, at_ms },
    decision: m.verdict === "" ? null : { url, method, network, verdict: m.verdict, as_of_ms: at_ms, signature: "not_checked" },
    approval: null,
    payment: null,
    // The receipt does not say how long the body was. Zero bytes for a hash mean that no body was read.
    answer: m.responseStatus === 0 ? null : { status: m.responseStatus, sha256: m.bodySha256 === ZERO_BYTES32 ? null : m.bodySha256.slice(2), bytes: null, at_ms: m.issuedAt * 1000 },
    delivery_proof: null,
    refund: null,
  };
  const done = (): GatherResult => ({ ok: true, parts, notes });
  const { rpc } = deps;
  if (rpc === null || m.txHash === "") {
    notes.push("payment_not_looked_up");
    return done();
  }

  const isMove = (log: Log, from: string, to: string): boolean =>
    sameAddress(log.address, asset) && log.topics[0] === ERC20_TRANSFER_TOPIC && log.topics[1] === topic(from) && log.topics[2] === topic(to);
  const transfer = async (log: Log, from: string, to: string): Promise<SheetTransfer> => {
    const block = (await rpc("eth_getBlockByNumber", [quantity(log.block), false])) as { timestamp?: unknown } | null;
    let final = false;
    try {
      const last = (await rpc("eth_getBlockByNumber", ["finalized", false])) as { number?: unknown } | null;
      final = log.block <= num(last?.number);
    } catch {
      // Not known to be final.
    }
    return { network, tx: log.tx, asset, from, to, amount: String(hex(log.data)), at_ms: num(block?.timestamp) * 1000, final };
  };

  let paid: Log | undefined;
  try {
    if (num(await rpc("eth_chainId", [])) !== chain.chainId) throw new Unreadable();
    const got = (await rpc("eth_getTransactionReceipt", [m.txHash])) as { status?: unknown; logs?: unknown } | null;
    const status = got === null ? 0 : num(got.status);
    if (status > 1) throw new Unreadable();
    if (got !== null && status === 1) {
      if (!Array.isArray(got.logs)) throw new Unreadable();
      const logs = got.logs.map(readLog).sort((a, b) => a.index - b.index);
      if (logs.some((l) => l.tx !== m.txHash.toLowerCase())) throw new Unreadable();
      const used = logs.find((l) => sameAddress(l.address, asset) && l.topics[0] === AUTHORIZATION_USED_TOPIC && l.topics[1] === topic(m.payer) && l.topics[2] === journal.nonce.toLowerCase());
      // One transaction can hold several payments of one payer. The token reports an authorization and then its own transfer,
      // so the first transfer after this authorization is the only one that can be this payment.
      const sent = used && logs.find((l) => l.index > used.index && sameAddress(l.address, asset) && l.topics[0] === ERC20_TRANSFER_TOPIC && l.topics[1] === topic(m.payer));
      if (sent && isMove(sent, m.payer, payTo)) paid = sent;
    }
    if (paid) parts.payment = await transfer(paid, m.payer, payTo);
    else notes.push("payment_not_found");
  } catch {
    notes.push("payment_not_read");
  }
  if (!lookForRefund || !paid || parts.payment === null) return done();

  try {
    const from = paid;
    const head = num(await rpc("eth_blockNumber", []));
    if (head < from.block) throw new Unreadable(); // This node is behind the payment.
    const read = await readTransferLogs(async (a, b) => {
      const rows = await rpc("eth_getLogs", [{ address: asset, fromBlock: quantity(Number(a)), toBlock: quantity(Number(b)), topics: [ERC20_TRANSFER_TOPIC, topic(payTo), topic(m.payer)] }]);
      if (!Array.isArray(rows)) throw new Unreadable();
      return rows;
    }, BigInt(from.block), BigInt(head), deps.nowMs);
    if (!read.ok) throw new Unreadable();
    const back = read.logs.map(readLog)
      .filter((l) => isMove(l, payTo, m.payer) && (l.block > from.block || (l.block === from.block && l.index > from.index)) && hex(l.data) > 0n)
      .sort((a, b) => a.block - b.block || a.index - b.index);
    parts.refund = back.length === 0 ? "none" : await transfer(back[0], payTo, m.payer);
    if (back.length > 0) notes.push("refund_matched_by_address");
    if (back.length > 1) notes.push("more_than_one_transfer_back");
  } catch {
    notes.push("refund_not_read");
  }
  return done();
}
