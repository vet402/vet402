// ============================================================
// AUTHORIZATION_USED_EVENT、AUTHORIZATION_CANCELED_EVENT、AUTHORIZATION_USED_TOPIC、AUTHORIZATION_CANCELED_TOPIC、TRANSFER_TOPIC、PRO_BLOCK_SEARCH_MAX_READS、ProAuthorizationLog、ProReceiptLog、ほか 10 個 を export する。
// 入口: AUTHORIZATION_USED_EVENT、AUTHORIZATION_CANCELED_EVENT、AUTHORIZATION_USED_TOPIC、AUTHORIZATION_CANCELED_TOPIC、TRANSFER_TOPIC、PRO_BLOCK_SEARCH_MAX_READS、ProAuthorizationLog、ProReceiptLog、ProReceipt、ProChainReader、ProResolveInput、ProFailReason、ほか 6 個。
// ============================================================
import { keccak256, numberToHex, parseAbi, parseAbiItem, toBytes, type Hex, type Log } from "viem";
import { BASE_CHAIN_ID, USDC } from "@/lib/x402/base-usdc";
import { getLogScanClient } from "@/lib/chain/client";
import { getLogsChunked } from "@/lib/chain/chunked-logs";
import { withDeadline } from "@/lib/util/deadline";
import { PRO_USDC_CONFIRM_SEC, PRO_USDC_MAX_WINDOW_SEC, PRO_USDC_RANGE_CLOCK_SLACK_SEC } from "./pro-usdc-plan";

/**
 * Decides on chain whether one Pro USDC authorization paid, without the facilitator.
 *
 * The range. USDC (FiatTokenV2_2) runs transferWithAuthorization only while
 * validAfter < block.timestamp < validBefore, and the handler accepts only windows of at
 * most PRO_USDC_MAX_WINDOW_SEC (3600 s). Every possible use of the authorization, by anyone,
 * is therefore inside [the last block at or before validAfter, the first block at or after
 * validBefore + PRO_USDC_CONFIRM_SEC]. The standard x402 client signs validAfter "0"; the handlers
 * accept validBefore at most PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC (3600 s) after "now", so the start
 * is cut to validBefore − PRO_USDC_MAX_WINDOW_SEC − PRO_USDC_RANGE_CLOCK_SLACK_SEC (120 s for a server
 * clock ahead of the chain), and a nonce already consumed at a cut start stays
 * pending (not failed). Both ends come from the signed terms stored in the row
 * and from block timestamps. Nothing depends on an RPC answer captured at reservation time.
 * Base makes a block every 0.2 s since 2026-11-05 18:00 UTC, so the range is about 18,300 blocks.
 *
 * The state. authorizationState(payer, nonce) turns true once, when the nonce is used or
 * canceled, and never back. Every read is pinned to a block number. A node that does not
 * have the block should answer with an error. Some nodes instead answer with the latest
 * state for every past block. That true is not proof the nonce was already used.
 *
 * The answers.
 *  settled: a receipt with AuthorizationUsed(payer, nonce) and the 49 USDC Transfer payer → payTo.
 *  failed:  proven not paid, by one of
 *           - expired_unused: the chain is PRO_USDC_CONFIRM_SEC past validBefore and the state at the
 *             last block of the range is false (unused up to there, and USDC refuses it from then on);
 *           - canceled: AuthorizationCanceled(payer, nonce);
 *           - consumed_before_window: the state is already true at the first block, where a use is
 *             impossible (only a cancel consumes a nonce before validAfter);
 *           - consumed_without_payment: the receipt that used the nonce moved no 49 USDC to payTo
 *             (another authorization with the same nonce was run).
 *  pending: anything else, including every RPC failure and the deadline. Nothing is granted or
 *           failed on a guess. A failed row stays failed: the machine has no path back to settled.
 *
 * Finding the transaction. The log scan (eth_getLogs on the log-scan RPC) comes first. When it
 * cannot be read or finds nothing although the state says the nonce was consumed, the block that
 * consumed it is found by halving the range on the pinned state, and that one block's receipts are
 * read (eth_getBlockReceipts). That path needs no eth_getLogs.
 */

export const AUTHORIZATION_USED_EVENT = parseAbiItem(
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
);
export const AUTHORIZATION_CANCELED_EVENT = parseAbiItem(
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
);
export const AUTHORIZATION_USED_TOPIC = keccak256(toBytes("AuthorizationUsed(address,bytes32)"));
export const AUTHORIZATION_CANCELED_TOPIC = keccak256(toBytes("AuthorizationCanceled(address,bytes32)"));
export const TRANSFER_TOPIC = keccak256(toBytes("Transfer(address,address,uint256)"));
const AUTHORIZATION_STATE_ABI = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
]);

/** Base blocks per second since 2026-11-05 18:00 UTC. Only the first guess of a search; every answer is read on chain. */
const BLOCKS_PER_SECOND_GUESS = 5;
/** A block search stops once it is this close (seconds of block time) to its target. */
const BLOCK_SEARCH_TOLERANCE_SEC = 10n;
/** Most getBlock reads for one block search (a range end). */
export const PRO_BLOCK_SEARCH_MAX_READS = 12;

export type ProAuthorizationLog = { kind: "used" | "canceled"; tx: Hex; blockNumber: bigint };

export type ProReceiptLog = { address: string; topics: readonly (Hex | null)[] | readonly Hex[]; data: Hex };
export type ProReceipt = {
  transactionHash: Hex;
  status: "success" | "reverted";
  logs: readonly ProReceiptLog[];
};

/** Every chain read the decision makes. One RPC client serves all of them in production. */
export type ProChainReader = {
  latestBlock(): Promise<{ number: bigint; timestamp: bigint }>;
  blockTimestamp(blockNumber: bigint): Promise<bigint>;
  authorizationStateAt(payer: Hex, nonce: Hex, blockNumber: bigint): Promise<boolean>;
  authorizationLogs(input: {
    payer: Hex;
    nonce: Hex;
    fromBlock: bigint;
    toBlock: bigint;
    deadlineMs: number;
  }): Promise<ProAuthorizationLog[]>;
  transactionReceipt(tx: Hex): Promise<ProReceipt | null>;
  blockReceipts(blockNumber: bigint): Promise<ProReceipt[]>;
};

export type ProResolveInput = {
  payer: Hex;
  nonce: Hex;
  payTo: string;
  amountAtomic: string;
  validAfterSec: number;
  validBeforeSec: number;
};

export type ProFailReason = "expired_unused" | "canceled" | "consumed_before_window" | "consumed_without_payment";

export type ProResolution =
  | { kind: "settled"; tx: string }
  | { kind: "failed"; reason: ProFailReason }
  | { kind: "pending"; reason: string };

type LogClient = ReturnType<typeof getLogScanClient>;

function pad32(address: string): string {
  return `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
}

function sameHex(a: unknown, b: string): boolean {
  return typeof a === "string" && a.toLowerCase() === b.toLowerCase();
}

function isAuthorizationLog(log: ProReceiptLog, topic0: string, payer: string, nonce: string): boolean {
  return (
    sameHex(log.address, USDC) &&
    sameHex(log.topics[0], topic0) &&
    sameHex(log.topics[1], pad32(payer)) &&
    sameHex(log.topics[2], nonce)
  );
}

function toReceipt(raw: unknown): ProReceipt | null {
  const r = raw as { transactionHash?: unknown; status?: unknown; logs?: unknown } | null;
  if (!r || typeof r.transactionHash !== "string" || !Array.isArray(r.logs)) return null;
  const status =
    r.status === "success" || r.status === "0x1"
      ? "success"
      : r.status === "reverted" || r.status === "0x0"
        ? "reverted"
        : null;
  if (!status) return null;
  const logs: ProReceiptLog[] = [];
  for (const item of r.logs as { address?: unknown; topics?: unknown; data?: unknown }[]) {
    if (typeof item?.address !== "string" || !Array.isArray(item.topics) || typeof item.data !== "string") return null;
    logs.push({ address: item.address, topics: item.topics as Hex[], data: item.data as Hex });
  }
  return { transactionHash: r.transactionHash.toLowerCase() as Hex, status, logs };
}

/**
 * The reader on the log-scan RPC (getLogScanClient: the public Base RPC refuses eth_getLogs).
 * Logs go through viem's event + args, which is what becomes the eth_getLogs topics filter
 * (viem drops a raw `topics` field, and the RPC then returns every USDC log in the range).
 * Each returned log is checked again here, so a provider that ignores the filter still cannot
 * make an unrelated log count.
 */
export function viemProChainReader(
  client: Pick<LogClient, "getBlock" | "getLogs" | "readContract" | "getTransactionReceipt" | "request">,
): ProChainReader {
  const logsOf = async (
    kind: "used" | "canceled",
    input: { payer: Hex; nonce: Hex; fromBlock: bigint; toBlock: bigint; deadlineMs: number },
  ): Promise<ProAuthorizationLog[]> => {
    const event = kind === "used" ? AUTHORIZATION_USED_EVENT : AUTHORIZATION_CANCELED_EVENT;
    const topic0 = kind === "used" ? AUTHORIZATION_USED_TOPIC : AUTHORIZATION_CANCELED_TOPIC;
    const logs = (await getLogsChunked(
      client as unknown as Parameters<typeof getLogsChunked>[0],
      {
        address: USDC as Hex,
        event,
        args: { authorizer: input.payer, nonce: input.nonce },
        fromBlock: input.fromBlock,
        toBlock: input.toBlock,
      } as Parameters<typeof getLogsChunked>[1],
      undefined,
      undefined,
      { deadlineMs: Math.max(1, input.deadlineMs), delayMs: 0 },
    )) as Log[];
    const out: ProAuthorizationLog[] = [];
    for (const log of logs) {
      if (!isAuthorizationLog(log as ProReceiptLog, topic0, input.payer, input.nonce)) continue;
      if (log.blockNumber == null || log.blockNumber < input.fromBlock || log.blockNumber > input.toBlock) continue;
      if (!log.transactionHash) continue;
      out.push({ kind, tx: log.transactionHash.toLowerCase() as Hex, blockNumber: log.blockNumber });
    }
    return out;
  };
  return {
    async latestBlock() {
      const block = await client.getBlock({ blockTag: "latest" });
      if (block.number == null) throw new Error("latest_block_without_number");
      return { number: block.number, timestamp: block.timestamp };
    },
    async blockTimestamp(blockNumber) {
      // The Base timetable is the search's first guess only. A test can pin old
      // samples, not that the schedule still matches the chain, so this reads the block.
      const block = await client.getBlock({ blockNumber });
      return block.timestamp;
    },
    async authorizationStateAt(payer, nonce, blockNumber) {
      const value = await client.readContract({
        address: USDC as Hex,
        abi: AUTHORIZATION_STATE_ABI,
        functionName: "authorizationState",
        args: [payer, nonce],
        blockNumber,
      });
      if (typeof value !== "boolean") throw new Error("authorization_state_not_boolean");
      return value;
    },
    async authorizationLogs(input) {
      const used = await logsOf("used", input);
      const canceled = await logsOf("canceled", input);
      return [...used, ...canceled];
    },
    async transactionReceipt(tx) {
      try {
        const receipt = await client.getTransactionReceipt({ hash: tx });
        return toReceipt(receipt);
      } catch (error) {
        if ((error as { name?: string })?.name === "TransactionReceiptNotFoundError") return null;
        throw error;
      }
    },
    async blockReceipts(blockNumber) {
      const request = client.request as unknown as (args: { method: string; params: unknown[] }) => Promise<unknown>;
      const raw = await request({ method: "eth_getBlockReceipts", params: [numberToHex(blockNumber)] });
      if (!Array.isArray(raw)) throw new Error("block_receipts_not_array");
      return raw.map((item) => {
        const receipt = toReceipt(item);
        if (!receipt) throw new Error("block_receipt_malformed");
        return receipt;
      });
    },
  };
}

export function defaultProChainReader(): ProChainReader {
  return viemProChainReader(getLogScanClient(BASE_CHAIN_ID));
}

/**
 * What one receipt says about the authorization. USDC emits AuthorizationUsed and then, as the
 * very next log, the Transfer of that same authorization (FiatTokenV2 _transferWithAuthorization;
 * on Base, 12 of 12 AuthorizationUsed logs read on 2026-12-10 were followed by their Transfer).
 * Only that next log counts, so another authorization or a plain transfer in the same
 * transaction cannot stand in for this one.
 * paid: the next log moves the price from payer to payTo.
 * not_paid: the nonce was used and its transfer is not the price to payTo.
 * unclear: the receipt does not show the use of this nonce with its transfer (wrong or partial receipt).
 */
export function judgeReceipt(receipt: ProReceipt, input: ProResolveInput): "paid" | "not_paid" | "unclear" {
  if (receipt.status !== "success") return "unclear";
  const at = receipt.logs.findIndex((log) => isAuthorizationLog(log, AUTHORIZATION_USED_TOPIC, input.payer, input.nonce));
  if (at < 0) return "unclear";
  let price: bigint;
  try {
    price = BigInt(input.amountAtomic);
  } catch {
    return "unclear";
  }
  const next = receipt.logs[at + 1];
  if (!next || !sameHex(next.address, USDC) || !sameHex(next.topics[0], TRANSFER_TOPIC)) return "unclear";
  if (!sameHex(next.topics[1], pad32(input.payer))) return "unclear";
  let value: bigint;
  try {
    value = BigInt(next.data);
  } catch {
    return "unclear";
  }
  return sameHex(next.topics[2], pad32(input.payTo)) && value === price ? "paid" : "not_paid";
}

class StopResolve extends Error {
  constructor(readonly step: string) {
    super(step);
  }
}

/**
 * Finds a block by its timestamp without walking the chain from genesis.
 * side "start": a block whose timestamp is at or before t (no block before it can be after t).
 * side "end":   a block whose timestamp is at or after t (no block after it can be before t).
 * Starts from the head and the measured block rate, then narrows between the closest reads on
 * both sides, halving whenever a guess did not halve the bracket. Returns the best block found
 * within maxReads, or null when none was found (for "end", also before the chain reaches t).
 */
export async function findBlockByTime(
  readTimestamp: (blockNumber: bigint) => Promise<bigint>,
  t: bigint,
  head: { number: bigint; timestamp: bigint },
  side: "start" | "end",
  maxReads = PRO_BLOCK_SEARCH_MAX_READS,
): Promise<bigint | null> {
  const tol = BLOCK_SEARCH_TOLERANCE_SEC;
  if (side === "start" && t >= head.timestamp) return head.number;
  if (side === "end") {
    if (t > head.timestamp) return null;
    if (head.timestamp - t <= tol) return head.number;
  }
  // Aim inside the accepted band so one good guess ends the search.
  const aim = side === "start" ? t - tol / 2n : t + tol / 2n;
  let hi = { n: head.number, ts: head.timestamp }; // timestamp above aim
  let lo: { n: bigint; ts: bigint } | null = null; // timestamp at or below aim
  let best: bigint | null = side === "end" ? head.number : null;
  let bisectNext = false;
  for (let read = 0; read < maxReads; read++) {
    let guess: bigint;
    const spanBefore = lo ? hi.n - lo.n : null;
    if (!lo) {
      // Nothing at or below aim yet: step back from hi by the guessed rate, doubling on each miss.
      const back = BigInt(Math.ceil(Number(hi.ts - aim) * BLOCKS_PER_SECOND_GUESS)) << BigInt(read);
      guess = hi.n > back ? hi.n - back : 0n;
    } else {
      const span = hi.n - lo.n;
      if (span <= 1n) break;
      guess = bisectNext || hi.ts === lo.ts ? lo.n + span / 2n : lo.n + (span * (aim - lo.ts)) / (hi.ts - lo.ts);
      if (guess <= lo.n) guess = lo.n + 1n;
      if (guess >= hi.n) guess = hi.n - 1n;
    }
    const ts = await readTimestamp(guess);
    if (side === "start" && ts <= t) {
      if (best === null || guess > best) best = guess;
      if (t - ts <= tol) return guess;
    }
    if (side === "end" && ts >= t) {
      if (best === null || guess < best) best = guess;
      if (ts - t <= tol) return guess;
    }
    if (ts <= aim) {
      if (!lo || guess > lo.n) lo = { n: guess, ts };
    } else if (guess < hi.n) {
      hi = { n: guess, ts };
    }
    if (lo && spanBefore !== null) bisectNext = (hi.n - lo.n) * 2n > spanBefore;
    if (side === "start" && guess === 0n && ts > aim) return best;
  }
  return best;
}

/**
 * True when some block before the window reads false, so the true at the window
 * start is a historical consumption and not the latest state echoed for every block.
 * An unreadable probe is not proof.
 */
async function earlierBlockWasUnused(
  attempt: <T>(name: string, run: () => Promise<T>, capMs?: number) => Promise<T | null>,
  chain: ProChainReader,
  payer: Hex,
  nonce: Hex,
  fromBlock: bigint,
): Promise<boolean> {
  if (fromBlock <= 0n) return false;
  let step = 1n;
  for (let reads = 0; reads < 8 && step < fromBlock; reads++) {
    const probe = fromBlock - step;
    const earlier = await attempt("authorization_state_before_window", () =>
      chain.authorizationStateAt(payer, nonce, probe),
    );
    if (earlier === null) return false;
    if (earlier === false) return true;
    const next = step * 10n;
    step = next > step ? next : fromBlock;
  }
  return false;
}

/**
 * Decides one stored authorization from the chain alone, inside budgetMs. The range is the signed
 * window located by block timestamps: from a block at or before max(validAfter, validBefore −
 * PRO_USDC_MAX_WINDOW_SEC − PRO_USDC_RANGE_CLOCK_SLACK_SEC) to a block at or after
 * validBefore + PRO_USDC_CONFIRM_SEC (or the head while the window is still open). Every read is
 * pinned to a block number. settled: its AuthorizationUsed is followed by the Transfer of the
 * price to payTo. failed: unused after the window, canceled, consumed before the window, or used
 * by another authorization with this nonce. pending: anything that did not decide it.
 */
export async function resolveProUsdcAuthorization(
  input: ProResolveInput,
  options: { chain?: ProChainReader; budgetMs: number },
): Promise<ProResolution> {
  const chain = options.chain ?? defaultProChainReader();
  const startedAt = Date.now();
  const left = () => options.budgetMs - (Date.now() - startedAt);
  const step = async <T>(name: string, run: () => Promise<T>, capMs = Number.POSITIVE_INFINITY): Promise<T> => {
    const budget = Math.min(left(), capMs);
    if (budget <= 0) throw new StopResolve(`deadline:${name}`);
    try {
      return await withDeadline(run(), budget, `pro_usdc_${name}`);
    } catch (error) {
      const kind = (error as { name?: string })?.name ?? "error";
      throw new StopResolve(`${name}:${kind}`);
    }
  };
  /** Like step, but a failed read is an answer (null) instead of the end of the decision. */
  const attempt = async <T>(name: string, run: () => Promise<T>, capMs?: number): Promise<T | null> => {
    try {
      return await step(name, run, capMs);
    } catch (error) {
      if (error instanceof StopResolve && !error.step.startsWith("deadline:")) return null;
      throw error;
    }
  };
  try {
    if (!/^0x[0-9a-f]{40}$/.test(input.payer) || !/^0x[0-9a-f]{64}$/.test(input.nonce)) {
      return { kind: "pending", reason: "identity_not_normalized" };
    }
    const validBefore = BigInt(input.validBeforeSec);
    // The standard x402 client signs validAfter "0". The handlers accept validBefore at most
    // PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC after "now" (server clock), so the range starts no earlier than
    // validBefore − PRO_USDC_MAX_WINDOW_SEC − PRO_USDC_RANGE_CLOCK_SLACK_SEC (the slack covers a server
    // clock ahead of the chain).
    // When this cut is in effect, a use before the range start is not impossible, so a true state at
    // the start is not proof of consumed_before_window (see below).
    const signedAfter = BigInt(input.validAfterSec);
    const floor = validBefore - BigInt(PRO_USDC_MAX_WINDOW_SEC) - BigInt(PRO_USDC_RANGE_CLOCK_SLACK_SEC);
    const rangeCut = signedAfter < floor;
    const validAfter = rangeCut ? floor : signedAfter;
    const head = await step("latest_block", () => chain.latestBlock());
    if (head.timestamp <= validAfter) return { kind: "pending", reason: "not_valid_yet_on_chain" };
    const readTimestamp = (blockNumber: bigint) => step("block_timestamp", () => chain.blockTimestamp(blockNumber));
    const fromBlock = await findBlockByTime(readTimestamp, validAfter, head, "start");
    if (fromBlock === null) return { kind: "pending", reason: "range_start_not_found" };
    const confirmAt = validBefore + BigInt(PRO_USDC_CONFIRM_SEC);
    const expired = head.timestamp >= confirmAt;
    const toBlock = expired ? await findBlockByTime(readTimestamp, confirmAt, head, "end") : head.number;
    if (toBlock === null || toBlock < fromBlock) return { kind: "pending", reason: "range_end_not_found" };

    const stateAtEnd = await step("authorization_state", () =>
      chain.authorizationStateAt(input.payer, input.nonce, toBlock),
    );
    // Unused so far and still inside its window: anyone may still run it.
    if (!stateAtEnd && !expired) return { kind: "pending", reason: "open" };
    // The range can be long (a window past the 402 limits, read from its nonce's issue). The logs get at most
    // half of what is left, so the state search below still has time to decide without them.
    const logsBudget = Math.floor(left() / 2);
    const logs = await attempt(
      "authorization_logs",
      () => chain.authorizationLogs({ payer: input.payer, nonce: input.nonce, fromBlock, toBlock, deadlineMs: logsBudget }),
      logsBudget,
    );
    const inRange = (logs ?? []).filter((log) => log.blockNumber >= fromBlock && log.blockNumber <= toBlock);
    const used = inRange.filter((log) => log.kind === "used");

    if (!stateAtEnd) {
      // A node that answers false for a block where the nonce was used is not believed.
      if (used.length > 0) return { kind: "pending", reason: "state_and_logs_disagree" };
      // False at the last block of the range: unused at every block up to it. USDC refuses
      // the authorization after validBefore, so it can never be used. The logs, when they
      // could be read, agree (no AuthorizationUsed in the range).
      return { kind: "failed", reason: "expired_unused" };
    }

    // The nonce was consumed at or before toBlock: used or canceled.
    for (const log of used) {
      const receipt = await attempt("receipt", () => chain.transactionReceipt(log.tx));
      if (!receipt) continue;
      const verdict = judgeReceipt(receipt, input);
      if (verdict === "paid") return { kind: "settled", tx: log.tx.toLowerCase() };
      if (verdict === "not_paid") return { kind: "failed", reason: "consumed_without_payment" };
    }
    if (used.length === 0 && inRange.some((log) => log.kind === "canceled")) {
      return { kind: "failed", reason: "canceled" };
    }

    // The logs did not decide it. Find the consuming block from the pinned state.
    const stateAtStart = await step("authorization_state_at_start", () =>
      chain.authorizationStateAt(input.payer, input.nonce, fromBlock),
    );
    if (stateAtStart) {
      // The range start was cut above the signed validAfter: the nonce may have been used before it.
      if (rangeCut) return { kind: "pending", reason: "consumed_before_range_start" };
      // K5: failed only with proof. Logs that threw are not proof, and a true at
      // every earlier block is what a non-archive node returns for the latest state.
      if (logs !== null && (await earlierBlockWasUnused(attempt, chain, input.payer, input.nonce, fromBlock))) {
        return { kind: "failed", reason: "consumed_before_window" };
      }
      return {
        kind: "pending",
        reason: logs === null ? "authorization_logs_unreadable" : "authorization_state_not_historical",
      };
    }
    let lo = fromBlock; // state false
    let hi = toBlock; // state true
    while (hi - lo > 1n) {
      const mid = lo + (hi - lo) / 2n;
      const consumed = await step("authorization_state_search", () =>
        chain.authorizationStateAt(input.payer, input.nonce, mid),
      );
      if (consumed) hi = mid;
      else lo = mid;
    }
    const receipts = await step("block_receipts", () => chain.blockReceipts(hi));
    for (const receipt of receipts) {
      const verdict = judgeReceipt(receipt, input);
      if (verdict === "paid") return { kind: "settled", tx: receipt.transactionHash.toLowerCase() };
      if (verdict === "not_paid") return { kind: "failed", reason: "consumed_without_payment" };
    }
    const canceled = receipts.some(
      (receipt) =>
        receipt.status === "success" &&
        receipt.logs.some((log) => isAuthorizationLog(log, AUTHORIZATION_CANCELED_TOPIC, input.payer, input.nonce)),
    );
    if (canceled) return { kind: "failed", reason: "canceled" };
    return { kind: "pending", reason: "consuming_transaction_not_found" };
  } catch (error) {
    if (error instanceof StopResolve) return { kind: "pending", reason: error.step };
    throw error;
  }
}
