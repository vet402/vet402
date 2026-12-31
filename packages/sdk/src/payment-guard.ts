/**
 * One request, one live payment (0.13.0).
 *
 * A signed payment can settle after the call that signed it has given up: the connection was cut, the seller
 * answered 500 after settling, or the answer carried no receipt. Signing again for the same request would pay
 * twice. So every signature is remembered against its request, and the next call for that request signs only
 * when the earlier payment is known to be unable to settle.
 *
 * What it covers:
 * - Always: calls in this process, for 24 hours, through a record in memory.
 * - With `paymentJournal` (for example {@link createFilePaymentJournal}): calls in other processes too, because the record is written before the wallet signs.
 *   Two processes that start at the same moment can both read an empty journal, so the journal needs one writer
 *   at a time per job.
 * - With a spend ledger: a row whose result is unclear holds the request in every process that shares the ledger, and
 *   a call that stops before it signs reads the row to say what happened to the money.
 * - Solana payments are remembered in memory and on the spend ledger, not in the journal.
 *
 * A payment counts as answered only when the whole body arrived (`paid-answer.ts`). After an answer that was cut,
 * late, too large or empty the request stays held, and `allowRepeatPayment` is the way to buy it again.
 *
 * "The same request" is the wallet, chain, method, URL and body, or `idempotencyKey` when the caller gives one.
 *
 * The same request on another chain is the same purchase. So a call also holds and reads the keys that the request has
 * on the other mainnets ({@link siblingRequestKeys}):
 * - the ledger row carries them in `jobKeys`, and the row in memory is kept under all of them,
 * - the record is written under the call's own key, then the other keys are read again, and only then the wallet is asked,
 * - a payment on a chain besides Base is also written under the Base key after the signature and before it is sent,
 * - a payment that was answered leaves a delivery mark, so a call that was already running sees it.
 * No signing happens here.
 */
import { CHAIN_PROFILES, isMainnetBesidesBase, profileForCaip2, type ChainProfile, type KnownChainName } from "./chain-profile.js";
import { inclusiveLogChunks } from "./inclusive-log-chunks.js";
import {
  AUTHORIZATION_USED_TOPIC,
  checkJournalRecord,
  conditionalWrites,
  DELIVERED_KEY_PREFIX,
  HOLD_UNNAMED_MS,
  recordIsWellFormed,
  REQUEST_KEY_PREFIX,
  rpcCaller,
  type SafePayJournal,
  type SafePayJournalRecord,
} from "./safe-pay-journal.js";
import { sellerBodyBytes, type SellerRequest, type SellerRequestBody } from "./seller-request.js";
import {
  SpendLedgerRefusal,
  type FinishPaymentInput,
  type ReservePaymentRuleContext,
  type SpendLedger,
  type SpendLedgerCallStart,
  type SpendLedgerEvmFacts,
  type SpendLedgerRow,
  type SpendLedgerRowState,
  type SpendLedgerSvmFacts,
} from "./spend-ledger.js";
import { SOLANA_MAINNET_NETWORK } from "./terms-match.js";
import {
  BALANCE_CHECK_MS, BALANCE_UNCHECKED, balanceShortfall, isGenesisOf, readUsdcBalance, type BalanceSource, type PayerBalance,
} from "./wallet-balance.js";
import { waitBeforeReadingPaymentStores } from "./answer-ack-clearing.js";

export { SpendLedgerRefusal };

/**
 * "paid": the money moved. "may_have_paid": a signed payment exists and may have settled or may still settle.
 * "not_paid": nothing was signed, or what was signed can no longer settle and did not.
 */
export type PaymentState = "paid" | "may_have_paid" | "not_paid";

/** Public JSON-RPC endpoints of the chain operator, read only after a payment whose result is unclear. */
export const DEFAULT_PAYMENT_RPC_URLS: Record<keyof typeof CHAIN_PROFILES, string> = {
  base: "https://mainnet.base.org",
  "base-sepolia": "https://sepolia.base.org",
  celo: "https://forno.celo.org",
};

/** A JSON-RPC URL per chain, for the chains a call reads besides its own. A chain that is left out is read at its public RPC. */
export type PaymentRpcUrls = Partial<Record<KnownChainName, string>>;

/** The RPC of the chain a call pays on. `rpcUrl` names it, and `null` reads nothing. */
export function callRpcUrl(name: KnownChainName, rpcUrl: string | null | undefined, rpcUrls: PaymentRpcUrls | undefined): string | null {
  return rpcUrl === undefined ? rpcUrls?.[name] ?? DEFAULT_PAYMENT_RPC_URLS[name] : rpcUrl;
}

/** The RPC of a chain the call does not pay on. The `rpcUrl` of the call is for another chain, so it is never read here. */
export function otherRpcUrl(name: KnownChainName, rpcUrl: string | null | undefined, rpcUrls: PaymentRpcUrls | undefined): string | null {
  return rpcUrl === null ? null : callRpcUrl(name, undefined, rpcUrls);
}

export function assertRpcUrls(rpcUrls: unknown): void {
  if (rpcUrls === undefined) return;
  const fail = (): never => {
    throw new Error("invalid_rpc_urls: pass an object with an http(s) JSON-RPC URL per chain name");
  };
  if (rpcUrls === null || typeof rpcUrls !== "object") fail();
  for (const [name, value] of Object.entries(rpcUrls as Record<string, unknown>)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(CHAIN_PROFILES, name) || typeof value !== "string" || !/^https?:$/.test(URL.canParse(value) ? new URL(value).protocol : "")) fail();
  }
}

const RPC_TIMEOUT_MS = 5_000;
const KEEP_MS = HOLD_UNNAMED_MS;
/** How long the chain is read after a lost answer. A settlement made while the answer was in flight shows up within a few blocks. */
export const DEFAULT_CHAIN_CHECK_MS = 4_000;
const CHAIN_CHECK_STEP_MS = 1_500;

export type SvmLive = {
  resource: string;
  /** CAIP-2 name of the chain it was signed for. The RPC must be on that chain before "not found" means anything. */
  network: string;
  memo: string;
  /** The exact message that was signed, base64. A transaction on chain is this payment only when its message is the same bytes. */
  messageB64: string;
  /** The last block height the blockhash is good for, and the slot it was read at. Null when the RPC left them out. */
  lastValidBlockHeight: number | null;
  signedSlot: number | null;
  payer: string;
  rpcUrl: string;
  signedAtMs: number;
};

/** The payment a wallet was asked to sign. One of the two is set. Nothing here is a signature. */
export type AskedPayment = { evm: SafePayJournalRecord; svm: null } | { evm: null; svm: SvmLive };

type LiveRow = {
  inFlight: boolean;
  atMs: number;
  record: SafePayJournalRecord | null;
  svm: SvmLive | null;
  /** A delivered Solana payment that waits for {@link acknowledgeLiveByNonce}. Solana rows have no journal record to carry this. */
  svmAnswerPending: boolean;
  settled: boolean;
  ledgerRowId: string | null;
  /** The ledger row of this payment as it was last written, so a later chain read can correct it. */
  ledgerRow: { ledger: SpendLedger; id: string; state: SpendLedgerRowState; updatedAt: number } | null;
  ledgerNotices: string[];
};

/** Facts written to the spend ledger at signing time (no rail-specific authorization yet). */
export type SpendLedgerGuardFacts = {
  nowMs: number;
  amountMicros: string;
  network: string;
  testnet: boolean;
  payer: string;
  payTo: string;
  asset: string;
  host: string;
  resourceId: string;
  requestKey: string;
  named: boolean;
  jobKeys: string[];
  tool: string | null;
  intent: ReservePaymentRuleContext;
  findBuy?: { jobKey: string; quoteIssuedAtMs?: number };
  callStart?: SpendLedgerCallStart;
  repeatOfRowId?: string;
};

const live = new Map<string, LiveRow>();

/** A journal is a namespace for names: the same `idempotencyKey` in two journals is two jobs. */
const journalIds = new WeakMap<object, number>();
let nextJournalId = 1;
function memoryKey(ctx: Pick<GuardContext, "key" | "journal" | "scope">): string {
  const owner = ctx.scope ?? ctx.journal;
  if (owner === null) return ctx.key;
  let id = journalIds.get(owner);
  if (id === undefined) {
    id = nextJournalId;
    nextJournalId += 1;
    journalIds.set(owner, id);
  }
  return `${id}:${ctx.key}`;
}

export type PaymentCheck =
  | { kind: "used"; txHash: string | null }
  | { kind: "expired_unused" }
  | { kind: "unexpired_unused" }
  | { kind: "unverified"; reason: string };

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type PaymentRequest = {
  idempotencyKey?: string;
  network: string;
  payer: string;
  resource: string;
  request: SellerRequest;
};

export async function paymentRequestKey(input: PaymentRequest): Promise<string> {
  if (input.idempotencyKey !== undefined) return input.idempotencyKey;
  const url = new URL(input.resource);
  url.hash = "";
  const head = [input.network, input.payer.startsWith("0x") ? input.payer.toLowerCase() : input.payer, input.request.method, url.href].join("\n");
  const body = await sha256Hex(sellerBodyBytes(input.request));
  return `${REQUEST_KEY_PREFIX}${await sha256Hex(new TextEncoder().encode(`${head}\n${body}`))}`;
}

/** The key of one request on the spend ledger. A name is one job per wallet and chain. */
export async function spendLedgerRequestKey(key: string, named: boolean, network: string, payer: string): Promise<string> {
  const hash = (text: string): Promise<string> => sha256Hex(new TextEncoder().encode(text));
  if (named) return hash(`named\n${network}\n${payer.startsWith("0x") ? payer.toLowerCase() : payer}\n${key}`);
  if (key.startsWith(REQUEST_KEY_PREFIX)) return key.slice(REQUEST_KEY_PREFIX.length).toLowerCase();
  if (/^[0-9a-f]{64}$/i.test(key)) return key.toLowerCase();
  return hash(key);
}

/** The keys one request has on another chain. */
export type SiblingRequest = {
  profile: ChainProfile;
  /** In the journal and in memory. A name is the same on every chain. */
  key: string;
  /** On the spend ledger: what goes into `jobKeys`. */
  ledgerKey: string;
  /** Of the delivery mark in the journal. */
  markKey: string;
};

const markKeyOf = (ledgerKey: string): string => `${DELIVERED_KEY_PREFIX}${ledgerKey}`;

/**
 * The same request on every other mainnet this package knows. Everything that asks "was this already paid" goes through
 * here, so two chains can never disagree about what "the same request" is. A testnet has no siblings, and neither has a
 * Solana wallet, because another address pays there.
 */
export async function siblingRequestKeys(input: PaymentRequest): Promise<SiblingRequest[]> {
  if (!input.payer.startsWith("0x") || profileForCaip2(input.network)?.testnet !== false) return [];
  const others = Object.values(CHAIN_PROFILES).filter((p) => !p.testnet && p.network !== input.network);
  return Promise.all(others.map(async (profile) => {
    const key = await paymentRequestKey({ ...input, network: profile.network });
    const ledgerKey = await spendLedgerRequestKey(key, input.idempotencyKey !== undefined, profile.network, input.payer);
    return { profile, key, ledgerKey, markKey: markKeyOf(ledgerKey) };
  }));
}

/** What one call holds and has seen of its request on the other chains. A function passes it to the one it calls. */
export type CrossChain = {
  siblings: SiblingRequest[];
  /** Where a delivery of this call is marked, on its own chain. Two when `safePay` pays another URL than it was asked for. */
  ownMarks: string[];
  /** The marks of the other chains, and of its own when the journal has conditional writes, as this call first saw them. */
  marks: ReadonlyMap<string, SafePayJournalRecord | null>;
  /** A mark could not be read, so a delivery during this call could not be seen. */
  unreadable: boolean;
  /** When the outermost call started. A mark written after it is a delivery during this call. */
  startedAtMs: number;
  /** The journal that holds the record of this payment. `safePay` writes a named one itself, and then `GuardContext.journal` is null. */
  keptIn: SafePayJournal | null;
};

/** What an outer call of this package gives the one it calls. It is not an option for callers, so no public type names it. */
export function handDown(crossChain: CrossChain | undefined): object {
  return crossChain === undefined ? {} : { crossChain };
}
export function handedDown(options: object): CrossChain | undefined {
  return (options as { crossChain?: CrossChain }).crossChain;
}

/** Never throws for a journal that cannot be read. `also` is what a calling function already knows. */
export async function crossChainOf(
  request: PaymentRequest,
  args: { journal: SafePayJournal | null; startedAtMs: number; keptIn?: SafePayJournal | null; also?: CrossChain },
): Promise<CrossChain> {
  const siblings = [...(args.also?.siblings ?? [])];
  for (const s of await siblingRequestKeys(request)) if (!siblings.some((x) => x.ledgerKey === s.ledgerKey)) siblings.push(s);
  const named = request.idempotencyKey !== undefined;
  const ownMark = markKeyOf(await spendLedgerRequestKey(await paymentRequestKey(request), named, request.network, request.payer));
  const marks = new Map(args.also?.marks ?? []);
  let unreadable = args.also?.unreadable ?? false;
  // A named job keeps its record after the delivery, under one key for every chain, so it needs no mark.
  const read = siblings.map((s) => s.markKey);
  if (siblings.length > 0 && conditionalWrites(args.journal) !== null) read.push(ownMark);
  for (const markKey of args.journal === null || named ? [] : read) {
    if (marks.has(markKey)) continue;
    try {
      marks.set(markKey, await readMark(args.journal!, markKey));
    } catch {
      unreadable = true;
    }
  }
  return {
    siblings, marks, unreadable,
    ownMarks: siblings.length === 0 ? [] : [...new Set([...(args.also?.ownMarks ?? []), ownMark])],
    startedAtMs: args.also?.startedAtMs ?? args.startedAtMs,
    keptIn: args.also?.keptIn ?? args.keptIn ?? args.journal,
  };
}

async function readMark(journal: SafePayJournal, key: string): Promise<SafePayJournalRecord | null> {
  const stored: unknown = await journal.get(key);
  if (stored === null || stored === undefined) return null;
  if (!recordIsWellFormed(stored)) throw new Error("payment_journal_damaged");
  return stored;
}

const PUBLIC_LOG_SPAN = 2_000n;

export type SettlementSeen =
  | { kind: "used"; txHash: `0x${string}` }
  | { kind: "unused" }
  | { kind: "unavailable"; reason: "logs_rejected" | "logs_timeout" | "logs_failed" };

function classifyLogError(err: unknown): "logs_rejected" | "logs_timeout" | "logs_failed" {
  const message = err instanceof Error ? err.message : String(err);
  if (/timeout|timed out/i.test(message)) return "logs_timeout";
  if (/range|limit|too many|exceed|10_000|10000|2_000|2000/i.test(message)) return "logs_rejected";
  return "logs_failed";
}

export async function findSettlementTx(
  client: {
    getBlockNumber(): Promise<bigint>;
    getLogs(q: { fromBlock: bigint; toBlock: bigint; address: string; topics: string[] }): Promise<
      { transactionHash: `0x${string}`; topics?: unknown[] }[]
    >;
  },
  profile: { blockSeconds: number; logBlocks: number },
  filter: {
    address: string;
    topics: string[];
    nonceMatches(log: { transactionHash: `0x${string}`; topics?: unknown[] }): boolean;
  },
  nowSec: number,
  earliestSec: number | null,
  clock: { nowMs?: () => number; budgetMs?: number } = {},
): Promise<SettlementSeen> {
  const nowMs = clock.nowMs ?? Date.now;
  const budgetMs = clock.budgetMs ?? 8_000;
  const started = nowMs();
  const remain = () => budgetMs - (nowMs() - started);
  const guard = async <T>(p: Promise<T>): Promise<T> => {
    const ms = remain();
    if (ms <= 0) throw new Error("timeout");
    void p.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    });
    try {
      return await Promise.race([p, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const head = await guard(client.getBlockNumber());
    const cap = BigInt(profile.logBlocks);
    let fromBlock = head + 1n - cap;
    if (fromBlock < 0n) fromBlock = 0n;
    if (earliestSec != null && profile.blockSeconds > 0) {
      const skewSec = 100;
      const ageSec = Math.max(0, nowSec - earliestSec) + skewSec;
      const ageBlocks = BigInt(Math.ceil(ageSec / profile.blockSeconds)) + 150n;
      const narrowed = head + 1n - ageBlocks;
      if (narrowed > fromBlock) fromBlock = narrowed;
    }
    const ranges = inclusiveLogChunks(fromBlock, head, PUBLIC_LOG_SPAN).reverse();
    for (const range of ranges) {
      if (remain() <= 0) return { kind: "unavailable", reason: "logs_timeout" };
      let logs: { transactionHash: `0x${string}`; topics?: unknown[] }[];
      try {
        logs = await guard(
          client.getLogs({ ...range, address: filter.address, topics: filter.topics }),
        );
      } catch (err) {
        return { kind: "unavailable", reason: classifyLogError(err) };
      }
      const hit = logs.find((log) => filter.nonceMatches(log));
      if (hit) return { kind: "used", txHash: hit.transactionHash };
    }
    return { kind: "unused" };
  } catch (err) {
    return { kind: "unavailable", reason: classifyLogError(err) };
  }
}

async function findSettlementTxViaRpc(
  rpc: ReturnType<typeof rpcCaller>,
  record: SafePayJournalRecord,
  profile: ChainProfile,
): Promise<string | null> {
  try {
    const payerTopic = `0x${record.payer.slice(2).toLowerCase().padStart(64, "0")}`;
    const topics = [AUTHORIZATION_USED_TOPIC, payerTopic, record.nonce.toLowerCase()];
    const earliestSec = Math.floor(Date.parse(record.recordedAt) / 1000);
    const nowSec = Math.floor(Date.now() / 1000);
    const client = {
      getBlockNumber: async () => BigInt(String(await rpc("eth_blockNumber", []))),
      getLogs: async (q: { fromBlock: bigint; toBlock: bigint; address: string; topics: string[] }) => {
        const raw = await rpc("eth_getLogs", [{
          address: q.address,
          fromBlock: `0x${q.fromBlock.toString(16)}`,
          toBlock: `0x${q.toBlock.toString(16)}`,
          topics: q.topics,
        }]);
        if (!Array.isArray(raw)) throw new Error("getLogs did not return an array");
        return raw as { transactionHash: `0x${string}`; topics?: unknown[] }[];
      },
    };
    const topicEq = (logTopics: unknown[] | undefined): boolean => {
      if (!Array.isArray(logTopics) || logTopics.length < topics.length) return false;
      return topics.every((want, i) => String(logTopics[i]).toLowerCase() === want.toLowerCase());
    };
    const seen = await findSettlementTx(
      client,
      profile,
      {
        address: record.asset,
        topics,
        nonceMatches: (log) =>
          /^0x[0-9a-fA-F]{64}$/.test(log.transactionHash) && topicEq(log.topics),
      },
      nowSec,
      earliestSec,
    );
    if (seen.kind === "used") return seen.txHash;
    return null;
  } catch {
    return null;
  }
}

/** Reads whether one EIP-3009 authorization was used. Sends nothing but reads. */
export async function checkEvmPayment(args: {
  record: SafePayJournalRecord;
  profile: ChainProfile;
  rpcUrl: string | null;
  fetch: typeof fetch;
  /** Keep reading this long while the authorization is unused. Set when the answer was lost, so the settlement may be only seconds old. */
  waitMs?: number;
}): Promise<PaymentCheck> {
  const rpc = args.rpcUrl === null ? null : rpcCaller(args.fetch, args.rpcUrl, RPC_TIMEOUT_MS);
  let check: PaymentCheck = await checkJournalRecord(args.record, { network: args.profile.name, rpc });
  let left = args.waitMs ?? 0;
  while (check.kind === "unexpired_unused" && left > 0) {
    const step = Math.min(CHAIN_CHECK_STEP_MS, left);
    await new Promise((r) => setTimeout(r, step));
    left -= step;
    check = await checkJournalRecord(args.record, { network: args.profile.name, rpc });
  }
  if (check.kind === "used" && check.txHash === null && rpc !== null) {
    return { kind: "used", txHash: await findSettlementTxViaRpc(rpc, args.record, args.profile) };
  }
  return check;
}

const SVM_HISTORY_LIMIT = 1_000;
const SVM_HISTORY_PAGES = 10;
/** The longest that one Solana payment is looked up, all its reads together. */
const SVM_CHECK_TOTAL_MS = 20_000;
/** Transactions opened to compare their bytes. More look-alikes than this leaves the answer open. */
const SVM_MAX_OPENED = 20;

/** The message bytes of a serialized Solana transaction: what is left after the signature count and the signatures. */
function svmMessageB64(transactionB64: string): string | null {
  const bytes = Uint8Array.from(atob(transactionB64), (c) => c.charCodeAt(0));
  let count = 0;
  let at = 0;
  for (let shift = 0; shift <= 14; shift += 7) {
    const b = bytes[at];
    if (b === undefined) return null;
    at += 1;
    count |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
  }
  const from = at + count * 64;
  if (count === 0 || from >= bytes.length) return null;
  let binary = "";
  for (const b of bytes.subarray(from)) binary += String.fromCharCode(b);
  return btoa(binary);
}

/**
 * Reads whether a signed Solana transaction landed.
 *
 * Anyone can put a transaction that names the payer and copies the memo on chain, because the seller has seen the
 * memo. So two things decide, and neither can be made by someone else:
 * - Paid: a successful transaction whose message is byte for byte the one that was signed.
 * - Not paid: the finalized chain is past the last block the blockhash was good for, and the payer's history, read
 *   from a node at least that far along, holds no such transaction. The history must reach back past the signature:
 *   nodes drop old records, and one that dropped them answers with an empty list. So the same answer must show an
 *   older transaction of the payer, because a second request can be served by another node. A long history is read in
 *   pages, each one starting where the page before it ended. After it, the RPC must name the chain of the payment and
 *   still hold the block it was signed at.
 * A failed transaction says nothing. Anything unreadable, and a lookup that takes longer than `totalMs`, is
 * unverified, which holds the next payment.
 */
export async function checkSvmPayment(row: SvmLive, fetchFn: typeof fetch, totalMs: number = SVM_CHECK_TOTAL_MS): Promise<PaymentCheck> {
  const unread = { kind: "unverified", reason: "journal_rpc_unreadable" } as const;
  const endsAt = performance.now() + totalMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<PaymentCheck>((resolve) => {
    timer = setTimeout(() => resolve(unread), totalMs);
  });
  const read = readSvmPayment(row, (method, params) => {
    const left = Math.ceil(endsAt - performance.now());
    if (left <= 0) throw new Error("rpc_out_of_time");
    return rpcCaller(fetchFn, row.rpcUrl, Math.min(RPC_TIMEOUT_MS, left))(method, params);
  }).catch(() => unread);
  try {
    return await Promise.race([read, outOfTime]);
  } finally {
    clearTimeout(timer);
  }
}

type SvmHistoryRow = { memo?: unknown; err?: unknown; signature?: unknown; slot?: unknown };

/** The reads of {@link checkSvmPayment}. Throws when one of them fails. */
async function readSvmPayment(row: SvmLive, rpc: ReturnType<typeof rpcCaller>): Promise<PaymentCheck> {
  const unread = { kind: "unverified", reason: "journal_rpc_unreadable" } as const;
  // The height comes first, so a transaction that landed before it is in the history read after it.
  const epoch = (await rpc("getEpochInfo", [{ commitment: "finalized" }])) as { absoluteSlot?: unknown; blockHeight?: unknown } | null;
  const height = epoch?.blockHeight;
  const slot = epoch?.absoluteSlot;
  if (!Number.isSafeInteger(height) || !Number.isSafeInteger(slot)) return unread;
  const mine = (r: SvmHistoryRow): boolean => typeof r.memo === "string" && r.memo.includes(row.memo);
  const beforeSigning = (r: SvmHistoryRow): boolean =>
    typeof r.slot === "number" && row.signedSlot !== null && r.slot < row.signedSlot;
  // Newest first. A busy wallet needs more than one page to reach back past the signature.
  const rows: SvmHistoryRow[] = [];
  for (let page = 0; page < SVM_HISTORY_PAGES; page += 1) {
    const before = rows.at(-1)?.signature;
    if (page > 0 && typeof before !== "string") return unread;
    const next = (await rpc("getSignaturesForAddress", [
      row.payer,
      { limit: SVM_HISTORY_LIMIT, commitment: "confirmed", minContextSlot: slot, ...(page === 0 ? {} : { before }) },
    ])) as SvmHistoryRow[] | null;
    if (!Array.isArray(next)) return unread;
    rows.push(...next);
    const last = next.at(-1);
    if (next.length < SVM_HISTORY_LIMIT || (last !== undefined && beforeSigning(last))) break;
  }
  // A row with no memo field can still be this payment, because some nodes leave memos out.
  const candidates = rows
    .filter((r) => r?.err == null && !beforeSigning(r) && (mine(r) || typeof r.memo !== "string"))
    .sort((a, b) => Number(mine(b)) - Number(mine(a)));
  let open = candidates.length > SVM_MAX_OPENED;
  for (const r of candidates.slice(0, SVM_MAX_OPENED)) {
    const signature = typeof r.signature === "string" ? r.signature : null;
    const tx = signature === null ? null : ((await rpc("getTransaction", [
      signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 0 },
    ])) as { transaction?: unknown } | null);
    const raw = Array.isArray(tx?.transaction) ? (tx.transaction as unknown[])[0] : null;
    const message = typeof raw === "string" ? svmMessageB64(raw) : null;
    if (message === null) open = true;
    else if (message === row.messageB64) return { kind: "used", txHash: signature };
  }
  if (open || row.lastValidBlockHeight === null) return unread;
  if ((height as number) <= row.lastValidBlockHeight) return { kind: "unexpired_unused" };
  const oldest = rows.at(-1);
  if (oldest === undefined || !beforeSigning(oldest)) return unread;
  // Read after the history: a node only ever forgets more, so what it holds now it also held then.
  const genesis = await rpc("getGenesisHash", []);
  const first = await rpc("getFirstAvailableBlock", []);
  if (!isGenesisOf(genesis, row.network) || row.signedSlot === null) return unread;
  return Number.isSafeInteger(first) && (first as number) <= row.signedSlot ? { kind: "expired_unused" } : unread;
}

/**
 * Reads the chain for a signed Solana transaction that was written down, for example in a receipt. Unverified when the
 * record does not say when the transaction stops being valid and the chain does not hold it.
 */
export async function checkSvmTransaction(args: {
  memo: string;
  transactionB64: string;
  lastValidBlockHeight: number | null;
  signedSlot: number | null;
  payer: string;
  rpcUrl: string;
  /** Default: Solana mainnet. */
  network?: string;
  fetch: typeof fetch;
}): Promise<PaymentCheck> {
  let messageB64: string | null;
  try {
    messageB64 = svmMessageB64(args.transactionB64);
  } catch {
    messageB64 = null;
  }
  if (messageB64 === null) return { kind: "unverified", reason: "journal_record_invalid" };
  const { memo, lastValidBlockHeight, signedSlot, payer, rpcUrl } = args;
  const network = args.network ?? SOLANA_MAINNET_NETWORK;
  return checkSvmPayment({ resource: "", network, memo, messageB64, lastValidBlockHeight, signedSlot, payer, rpcUrl, signedAtMs: 0 }, args.fetch);
}

export type EarlierPayment =
  | { ok: true; clearedExpired: boolean }
  | {
      ok: false;
      reason: "previous_payment_pending" | "previous_payment_settled";
      /** "in_progress", or the word of the chain read. */
      detail: string;
      record: SafePayJournalRecord | null;
      /** Set when the spend ledger told: what a paying function adds to its reason codes. */
      ledgerCodes?: string[];
    };

/**
 * An earlier payment that went through is open in one of two ways. The seller gave no complete answer: no extra code.
 * The seller answered and the answer did not reach the caller: this code, on every path that stops for that payment.
 */
export const ANSWER_NOT_DELIVERED = "answer_not_delivered";

export function answerNotDeliveredCodes(record: { answerPending?: boolean } | null | undefined): (typeof ANSWER_NOT_DELIVERED)[] {
  return record?.answerPending === true ? [ANSWER_NOT_DELIVERED] : [];
}

export function settledDetail(record: { answerPending?: boolean } | null): string {
  return ["journal_authorization_used", ...answerNotDeliveredCodes(record)].join(":");
}

export type GuardContext = {
  key: string;
  profile: ChainProfile;
  rpcUrl: string | null;
  /** The Solana RPC of this call. A Solana row on the ledger is read there and nowhere else. */
  svmRpcUrl?: string | null;
  fetch: typeof fetch;
  journal: SafePayJournal | null;
  /** The journal a caller above this one keeps for the same key, when it writes the record itself (safePay). */
  scope: object | null;
  /** The caller named the job, so a payment that was made and answered still counts. */
  named: boolean;
  allowRepeatPayment: boolean;
  /** When true, `complete` keeps the request held until {@link acknowledgePayment} clears `answerPending`. */
  holdUntilAcknowledged?: boolean;
  spendLedger: SpendLedger | null;
  ledgerFacts: SpendLedgerGuardFacts | null;
  /** Read the balance of the wallet right before it is asked to sign, and refuse a payment that it cannot cover. */
  checkBalance?: boolean;
  /** The RPCs of the other chains. */
  rpcUrls?: PaymentRpcUrls;
  /** Left out: the request is looked at on the chain of the call only. A payment besides Base needs it. */
  crossChain?: CrossChain;
};

/** The context of a call that stopped early, with what its key on the spend ledger is made of. */
export type EarlyStopContext = GuardContext & { network: string; payer: string };

const ledgerKeyOf = (ctx: EarlyStopContext): Promise<string> => spendLedgerRequestKey(ctx.key, ctx.named, ctx.network, ctx.payer);

function isJournalRecord(v: unknown): v is SafePayJournalRecord {
  return recordIsWellFormed(v);
}

/** The wallet was asked and did not sign, so no payment exists behind this record. */
export function isUnsigned(stored: unknown): boolean {
  return isJournalRecord(stored) && stored.state === "unsigned";
}

/** Another payment for the same request was found after the ledger let this one in. The wallet was not asked. */
export class EarlierPaymentRefusal extends SpendLedgerRefusal {
  readonly record: SafePayJournalRecord | null;

  constructor(record: SafePayJournalRecord | null) {
    super(record?.state === "paid" ? "previous_payment_settled" : "previous_payment_pending");
    this.name = "EarlierPaymentRefusal";
    this.record = record;
  }
}

/** Whether a record says that money of another payment may move or has moved. */
function speaksFor(stored: unknown, allowRepeatPayment: boolean, known: (nonce: string) => boolean): boolean {
  if (stored === null || stored === undefined || isUnsigned(stored)) return false;
  if (!isJournalRecord(stored)) return true;
  if (known(stored.nonce)) return false;
  return !(allowRepeatPayment && stored.state === "paid" && stored.delivered === true);
}

/**
 * For a named job, whose key is the same on every chain: right before its record is written. Throws for a payment on
 * another chain that this call has not looked at.
 */
export function assertNamedKeyFree(stored: unknown, profile: ChainProfile, allowRepeatPayment: boolean, known: (nonce: string) => boolean): void {
  if (!isJournalRecord(stored) || stored.network === profile.network) return;
  if (speaksFor(stored, allowRepeatPayment, known)) throw new EarlierPaymentRefusal(stored);
}

/** For a named job, right after its record was written: false when a payment on another chain wrote over it. */
export function namedKeyIsMine(stored: unknown, record: SafePayJournalRecord, profile: ChainProfile): boolean {
  if (isJournalRecord(stored) && stored.nonce === record.nonce) return true;
  return !isMainnetBesidesBase(profile) && !(isJournalRecord(stored) && stored.network !== record.network);
}

/** Throws unless this payment would be on the spend ledger and in a journal on disk. Both are what the other chains read. */
async function assertRecordsKept(ctx: GuardContext): Promise<void> {
  if (ctx.spendLedger === null || ctx.ledgerFacts === null || ctx.ledgerFacts.callStart === undefined) {
    throw new SpendLedgerRefusal("spend_ledger_unreadable");
  }
  const cross = ctx.crossChain;
  if (cross === undefined || cross.siblings.length === 0) throw new Error("payment_keys_missing: the request was not looked up on the other chains");
  if ((await cross.keptIn?.durable?.()) !== true) {
    throw new Error(`payment_journal_not_durable: a payment on ${ctx.profile.name} needs a paymentJournal that is kept on disk. Nothing was signed.`);
  }
}

/** A job that ended up paying another URL (safePay's alternative) is still the same job. */
const aliases = new Map<string, string>();

export function linkRequest(ctx: Pick<GuardContext, "key" | "journal" | "scope">, paidKey: string): void {
  const from = memoryKey(ctx);
  const to = memoryKey({ ...ctx, key: paidKey });
  if (from !== to && live.has(to)) aliases.set(from, to);
}

/** Drops what this process remembers, once the caller's own journal has settled the question. An in-flight payment stays. */
export function forgetPayment(ctx: Pick<GuardContext, "key" | "journal" | "scope">): void {
  const row = live.get(memoryKey(ctx));
  if (row?.inFlight === false) dropRow(row);
}

/** One payment is remembered under the key of every chain, so it is forgotten under all of them. */
function dropRow(row: LiveRow): void {
  for (const [key, kept] of live) if (kept === row) live.delete(key);
}

/** The contexts of one request: its own key, then its key on each other chain. */
function placesOf(ctx: GuardContext): GuardContext[] {
  const keys = new Set([ctx.key, ...(ctx.crossChain?.siblings ?? []).map((s) => s.key)]);
  return [...keys].map((key) => (key === ctx.key ? ctx : { ...ctx, key }));
}

/** The chain an earlier record is read on: the chain of the record. */
export function railOf(ctx: Pick<GuardContext, "profile" | "rpcUrl" | "rpcUrls">, network: string): { profile: ChainProfile; rpcUrl: string | null } {
  const profile = profileForCaip2(network);
  if (profile === null || profile === ctx.profile || profile.testnet || ctx.profile.testnet) return { profile: ctx.profile, rpcUrl: ctx.rpcUrl };
  return { profile, rpcUrl: otherRpcUrl(profile.name, ctx.rpcUrl, ctx.rpcUrls) };
}

/** What one look at the earlier payments has settled so far. */
type Looked = { rows: Set<LiveRow>; nonces: Set<string> };

/**
 * Looks at one earlier payment. Never signs, never reserves. With `peek` a payment that the caller chose to repeat stays
 * remembered: a call that is refused later must leave it as it was.
 */
export async function readEarlierPayment(
  ctx: GuardContext,
  peek = false,
  looked: Looked = { rows: new Set(), nonces: new Set() },
): Promise<EarlierPayment> {
  await waitBeforeReadingPaymentStores();
  let clearedExpired = false;
  for (const place of placesOf(ctx)) {
    const found = await readRow(place, rememberedAt(place), peek, looked);
    if (!found.ok) return found;
    clearedExpired ||= found.clearedExpired;
  }
  return deliveredDuringCall(ctx) ?? { ok: true, clearedExpired };
}

/** The key a request is remembered under: its own, or the one of the URL that was paid in its place. */
function rememberedAt(ctx: GuardContext): string {
  const own = memoryKey(ctx);
  const alias = aliases.get(own);
  if (alias === undefined || live.has(own)) return own;
  if (live.has(alias)) return alias;
  aliases.delete(own);
  return own;
}

/** What this process delivered in the last millisecond it delivered in. A call that starts in the same one comes after it. */
let lastDelivered = { atMs: Number.NaN, nonces: new Set<string>() };

/** A delivery that is newer than the start of this call. One that was there before does not hold a new purchase. */
function deliveredDuringCall(ctx: GuardContext): EarlierPayment | null {
  const cross = ctx.crossChain;
  if (cross === undefined || ctx.named || ctx.allowRepeatPayment) return null;
  if (cross.unreadable) return { ok: false, reason: "previous_payment_pending", detail: "journal_unreadable", record: null };
  for (const mark of cross.marks.values()) {
    const at = mark === null ? Number.NaN : Date.parse(mark.recordedAt);
    // A time that is still to come is from a clock that was set back. The second read of the marks compares payments, not times.
    if (at === cross.startedAtMs && lastDelivered.nonces.has(mark!.nonce)) continue;
    if (at >= cross.startedAtMs && at <= Date.now()) return { ok: false, reason: "previous_payment_settled", detail: settledDetail(mark), record: mark };
  }
  return null;
}

async function readRow(ctx: GuardContext, memory: string, peek: boolean, looked: Looked): Promise<EarlierPayment> {
  const pass = (record: SafePayJournalRecord | null, clearedExpired = false): EarlierPayment => {
    if (record !== null) looked.nonces.add(record.nonce);
    return { ok: true, clearedExpired };
  };
  const row = live.get(memory);
  if (row !== undefined && looked.rows.has(row)) return { ok: true, clearedExpired: false };
  if (row !== undefined && Date.now() - row.atMs > KEEP_MS && !row.inFlight) dropRow(row);
  else if (row !== undefined) {
    if (row.inFlight) return { ok: false, reason: "previous_payment_pending", detail: "in_progress", record: row.record };
    if (row.settled) {
      if (!ctx.allowRepeatPayment) {
        return { ok: false, reason: "previous_payment_settled", detail: settledDetail(row.record), record: row.record };
      }
      if (!peek) dropRow(row);
      looked.rows.add(row);
      return pass(row.record);
    }
    const check =
      row.svm !== null ? await checkSvmPayment(row.svm, ctx.fetch)
      : row.record !== null ? await checkEvmPayment({ record: row.record, ...railOf(ctx, row.record.network), fetch: ctx.fetch })
      : ({ kind: "unverified", reason: "journal_record_invalid" } as const);
    if (live.get(memory) !== row) return readRow(ctx, memory, peek, looked);
    if (check.kind === "used") {
      row.settled = true;
      if (row.record !== null && check.txHash !== null) row.record = { ...row.record, txHash: check.txHash };
    }
    const seen = judge(check, row.record, ctx, row.svm !== null ? row.svm.signedAtMs + 180_000 : null);
    if (seen.ok && !(peek && !seen.clearedExpired)) dropRow(row);
    const outcome = ledgerOutcomeOf(check);
    if (outcome !== null) await correctLedgerRow(row, outcome);
    if (seen.ok) {
      looked.rows.add(row);
      return pass(row.record, seen.clearedExpired);
    }
    return seen;
  }
  if (ctx.journal === null) return { ok: true, clearedExpired: false };
  let stored: unknown;
  try {
    stored = await ctx.journal.get(ctx.key);
  } catch {
    // A journal that cannot be read may hold a live payment.
    return { ok: false, reason: "previous_payment_pending", detail: "journal_unreadable", record: null };
  }
  if (stored === null || stored === undefined || isUnsigned(stored)) return { ok: true, clearedExpired: false };
  const record = isJournalRecord(stored) ? stored : null;
  // The same payment under a second key.
  if (record !== null && looked.nonces.has(record.nonce)) return { ok: true, clearedExpired: false };
  // A request the caller did not name is held as long as this process would hold it.
  if (record !== null && !ctx.named && Date.now() - Date.parse(record.recordedAt) > KEEP_MS && Number(record.validBefore) * 1000 < Date.now()) {
    return pass(record);
  }
  if (
    record !== null &&
    record.state === "paid" &&
    record.delivered === true &&
    record.answerPending !== true &&
    !ctx.named
  ) {
    return pass(record);
  }
  if (record !== null && record.state === "paid" && record.delivered === true && record.answerPending === true && !ctx.allowRepeatPayment) {
    return { ok: false, reason: "previous_payment_settled", detail: settledDetail(record), record };
  }
  const check: PaymentCheck =
    record === null ? { kind: "unverified", reason: "journal_record_invalid" }
    : await checkEvmPayment({ record, ...railOf(ctx, record.network), fetch: ctx.fetch });
  const seen = judge(check, record, ctx, null);
  return seen.ok ? pass(record, seen.clearedExpired) : seen;
}

function judge(check: PaymentCheck, record: SafePayJournalRecord | null, ctx: GuardContext, svmDeadMs: number | null): EarlierPayment {
  if (check.kind === "expired_unused") return { ok: true, clearedExpired: true };
  if (check.kind === "used") {
    if (ctx.allowRepeatPayment) return { ok: true, clearedExpired: false };
    const seen = record === null || check.txHash === null ? record : { ...record, txHash: check.txHash };
    return { ok: false, reason: "previous_payment_settled", detail: settledDetail(seen), record: seen };
  }
  if (check.kind === "unexpired_unused") return { ok: false, reason: "previous_payment_pending", detail: "journal_authorization_unexpired", record };
  // The chain could not be read. Past validBefore the earlier payment cannot settle any more, so the only open
  // question is whether it already did, and the caller may answer it with allowRepeatPayment.
  const deadMs = svmDeadMs ?? (record === null ? null : Number(record.validBefore) * 1000 + 60_000);
  if (ctx.allowRepeatPayment && deadMs !== null && Date.now() > deadMs) return { ok: true, clearedExpired: false };
  return { ok: false, reason: "previous_payment_pending", detail: check.reason, record };
}

export type PaymentClaim = {
  /** Writes the record. Called before the wallet signs. Throws when the journal cannot be written. */
  signingEvm(record: Omit<SafePayJournalRecord, "idempotencyKey" | "recordedAt" | "state" | "txHash" | "delivered">): Promise<void>;
  /** Reserves on the spend ledger, then records Solana facts. Called immediately before the wallet signs. */
  signingSvm(info: Omit<SvmLive, "signedAtMs">, pays: { tokenAccount: string; asset: string; amount: string }): Promise<void>;
  signedSvm(info: Omit<SvmLive, "signedAtMs">): void;
  /** Besides Base: writes the record under the Base key too. Called after the signature and before it is sent. Never throws. */
  signedEvm(): Promise<void>;
  /** Nothing was signed: take back the claim and the record, and leave what was known before this call. */
  release(): Promise<void>;
  /** Solana: signed but the bytes sent to the seller did not match. Does not block the next call. */
  releaseUnsent(): Promise<void>;
  /** The seller answered and the money moved, so a later call is a new purchase. */
  complete(txHash: string | null): Promise<void>;
  /** The payment may still settle, or settled without an answer. Later calls for this request are held. */
  hold(outcome: { settled: boolean; txHash: string | null }): Promise<void>;
  /** The signed payment can never settle. */
  dead(): Promise<void>;
  record(): SafePayJournalRecord | null;
  /** Spend-ledger finish failures and notices (append-only for this claim). */
  ledgerNotices(): readonly string[];
};

/** What a chain read says about a ledger row. Null when it settles nothing. */
function ledgerOutcomeOf(check: PaymentCheck): FinishPaymentInput["outcome"] | null {
  if (check.kind === "expired_unused") return "released";
  if (check.kind === "used") return { kind: "settled", delivered: false };
  return null;
}

/**
 * Writes what the chain showed to the ledger row of a payment this process remembers. A row that changed since is left
 * as it is, and a write that fails is left to the next reservation, which reads the chain itself.
 */
async function correctLedgerRow(liveRow: LiveRow, outcome: FinishPaymentInput["outcome"]): Promise<void> {
  const kept = liveRow.ledgerRow;
  if (kept === null || (kept.state !== "reserved" && kept.state !== "unknown")) return;
  liveRow.ledgerRow = null;
  try {
    await kept.ledger.finishPaymentIfUnchanged({
      nowMs: Date.now(), rowId: kept.id, expectedState: kept.state, expectedUpdatedAt: kept.updatedAt, outcome,
    });
  } catch {
    // The row stays as it was.
  }
}

async function finishLedgerRow(
  ctx: GuardContext,
  liveRow: LiveRow,
  outcome: FinishPaymentInput["outcome"],
): Promise<void> {
  const rowId = liveRow.ledgerRowId;
  if (rowId === null || ctx.spendLedger === null) return;
  const nowMs = Date.now();
  const result = await ctx.spendLedger.finishPayment({ nowMs, rowId, outcome });
  if (!result.ok) {
    liveRow.ledgerNotices.push(result.refusal.code);
    return;
  }
  liveRow.ledgerRowId = null;
  if (liveRow.ledgerRow !== null) {
    const state = typeof outcome === "string" ? outcome : outcome.kind === "settled" ? "settled" : "unknown";
    liveRow.ledgerRow = { ...liveRow.ledgerRow, state, updatedAt: nowMs };
  }
}

/** What reading one ledger row on its chain needs from a call. */
type LedgerRowReader = Pick<GuardContext, "profile" | "rpcUrl" | "rpcUrls" | "svmRpcUrl" | "fetch" | "spendLedger"> & {
  ledgerFacts: Pick<SpendLedgerGuardFacts, "network"> | null;
};

function reconcileProfileAndRpc(
  ctx: LedgerRowReader,
  pending: SpendLedgerRow,
): { profile: ChainProfile; rpcUrl: string | null } | null {
  // The row decides which chain is read, not the call. The check compares the RPC's genesis hash with the row's network.
  if (pending.svm !== null) return { profile: ctx.profile, rpcUrl: ctx.svmRpcUrl ?? null };
  const callNetwork = ctx.ledgerFacts?.network ?? ctx.profile.network;
  if (pending.network === callNetwork) {
    return { profile: ctx.profile, rpcUrl: ctx.rpcUrl };
  }
  const rowProfile = profileForCaip2(pending.network);
  if (rowProfile !== null) {
    return { profile: rowProfile, rpcUrl: otherRpcUrl(rowProfile.name, ctx.rpcUrl, ctx.rpcUrls) };
  }
  return null;
}

/** EVM facts from a spend-ledger row, for `previousPayment` and chain checks. No signature fields. */
export function journalRecordFromSpendLedgerRow(
  row: SpendLedgerRow,
  profile: ChainProfile,
): SafePayJournalRecord | null {
  if (row.evm === null) return null;
  const state: SafePayJournalRecord["state"] =
    row.state === "settled" ? (row.delivered === true ? "paid" : "failed") : "signing";
  return {
    idempotencyKey: row.requestKey,
    resource: "",
    network: row.network,
    chainId: profile.chainId,
    payer: row.payer,
    payTo: row.payTo,
    asset: row.asset,
    amount: row.amountMicros,
    nonce: row.evm.nonce,
    validAfter: row.evm.validAfter,
    validBefore: row.evm.validBefore,
    recordedAt: new Date(row.at).toISOString(),
    state,
    txHash: row.txHash,
    ...(row.delivered === null || row.delivered === undefined ? {} : { delivered: row.delivered }),
    ...(row.answerPending === true ? { answerPending: true } : {}),
    ...(row.answerSavedPath === undefined ? {} : { answerSavedPath: row.answerSavedPath }),
  };
}

/** Reads the chain for one ledger row. Null when this call has no way to read that chain. */
async function checkLedgerRow(ctx: LedgerRowReader, row: SpendLedgerRow): Promise<PaymentCheck | null> {
  const rail = reconcileProfileAndRpc(ctx, row);
  if (rail === null) return null;
  const base = journalRecordFromSpendLedgerRow(row, rail.profile);
  if (base !== null) {
    const record = { ...base, state: "signing" as const, txHash: null };
    return checkEvmPayment({ record, profile: rail.profile, rpcUrl: rail.rpcUrl, fetch: ctx.fetch });
  }
  if (row.svm === null || rail.rpcUrl === null) return null;
  return checkSvmPayment(
    {
      resource: "",
      network: row.network,
      memo: row.svm.memo,
      messageB64: row.svm.messageB64,
      lastValidBlockHeight: row.svm.lastValidBlockHeight,
      signedSlot: row.svm.signedSlot,
      payer: row.payer,
      rpcUrl: rail.rpcUrl,
      signedAtMs: row.at,
    },
    ctx.fetch,
  );
}

async function chainOutcomeForPendingRow(
  ctx: LedgerRowReader,
  pending: SpendLedgerRow,
): Promise<FinishPaymentInput["outcome"] | null> {
  const check = await checkLedgerRow(ctx, pending);
  return check === null ? null : ledgerOutcomeOf(check);
}

async function tryReconcileLedgerPending(ctx: LedgerRowReader, pending: SpendLedgerRow): Promise<boolean> {
  if (ctx.spendLedger === null) return false;
  const outcome = await chainOutcomeForPendingRow(ctx, pending);
  if (outcome === null) return false;
  const nowMs = Date.now();
  const result = await ctx.spendLedger.finishPaymentIfUnchanged({
    nowMs,
    rowId: pending.id,
    expectedState: pending.state,
    expectedUpdatedAt: pending.updatedAt,
    outcome,
  });
  return result.ok;
}

/**
 * Reads the chain once for a ledger row whose result is unclear, and writes what it shows to that row. For a caller that
 * stops at the ledger before a payment starts. True when the row was corrected. Signs nothing.
 */
export async function reconcileSpendLedgerRow(args: {
  ledger: SpendLedger;
  row: SpendLedgerRow;
  profile: ChainProfile;
  rpcUrl: string | null;
  rpcUrls?: PaymentRpcUrls;
  fetch: typeof fetch;
}): Promise<boolean> {
  if (args.row.state !== "reserved" && args.row.state !== "unknown") return false;
  return tryReconcileLedgerPending(
    { profile: args.profile, rpcUrl: args.rpcUrl, rpcUrls: args.rpcUrls, fetch: args.fetch, spendLedger: args.ledger, ledgerFacts: null },
    args.row,
  );
}

const SPEND_LEDGER_INFRA_FAILURES = new Set<string>([
  "spend_ledger_unreadable",
  "spend_ledger_unwritable",
  "spend_ledger_busy",
]);

function ledgerInfraBlocksSigning(refusal: SpendLedgerRefusal): boolean {
  if (!SPEND_LEDGER_INFRA_FAILURES.has(refusal.code)) return true;
  return refusal.rulesActive !== false;
}

async function reserveOnSpendLedger(
  ctx: GuardContext,
  liveRow: LiveRow,
  railFacts: { evm: SpendLedgerEvmFacts | null; svm: SpendLedgerSvmFacts | null },
  payerBalance: PayerBalance | null,
): Promise<string | null> {
  const facts = ctx.ledgerFacts;
  const ledger = ctx.spendLedger;
  if (facts === null || ledger === null) {
    throw new SpendLedgerRefusal("spend_ledger_unreadable");
  }
  const input = {
    nowMs: facts.nowMs,
    amountMicros: facts.amountMicros,
    network: facts.network,
    testnet: facts.testnet,
    payer: facts.payer,
    payTo: facts.payTo,
    asset: facts.asset,
    host: facts.host,
    resourceId: facts.resourceId,
    requestKey: facts.requestKey,
    named: facts.named,
    jobKeys: facts.jobKeys,
    evm: railFacts.evm,
    svm: railFacts.svm,
    tool: facts.tool,
    intent: facts.intent,
    allowRepeatPayment: ctx.allowRepeatPayment,
    ...(facts.findBuy === undefined ? {} : { findBuy: facts.findBuy }),
    ...(facts.callStart === undefined ? {} : { callStart: facts.callStart }),
    ...(facts.repeatOfRowId === undefined ? {} : { repeatOfRowId: facts.repeatOfRowId }),
    ...(payerBalance === null ? {} : { payerBalance }),
  };
  const reconcileExpired = (row: SpendLedgerRow) => chainOutcomeForPendingRow(ctx, row);
  for (let attempt = 0; attempt < 2; attempt++) {
    const reserved = await ledger.reservePayment(input, { reconcileExpiredPending: reconcileExpired });
    if (reserved.ok) {
      liveRow.ledgerRow = { ledger, id: reserved.rowId, state: "reserved", updatedAt: facts.nowMs };
      return reserved.rowId;
    }
    if (
      reserved.refusal.code === "previous_payment_pending" &&
      reserved.refusal.pendingRow !== undefined &&
      attempt === 0 &&
      (await tryReconcileLedgerPending(ctx, reserved.refusal.pendingRow))
    ) {
      continue;
    }
    // Only on Base a payment may go on without its row. The other chains find a payment through the ledger.
    if (!isMainnetBesidesBase(ctx.profile) && !ledgerInfraBlocksSigning(reserved.refusal)) {
      liveRow.ledgerNotices.push(reserved.refusal.code);
      return null;
    }
    throw reserved.refusal;
  }
  throw new SpendLedgerRefusal("previous_payment_pending");
}

/** Null when the caller did not ask for the check, or the balance could not be read. The payment then goes on, and the result says so. */
async function readPayerBalance(ctx: GuardContext, row: LiveRow, source: BalanceSource, rpcUrl: string | null): Promise<PayerBalance | null> {
  if (ctx.checkBalance !== true) return null;
  const readAtMs = Date.now();
  const micros = rpcUrl === null ? null : await readUsdcBalance(source, rpcUrl, ctx.fetch, BALANCE_CHECK_MS);
  if (micros !== null) return { micros, readAtMs };
  row.ledgerNotices.push(BALANCE_UNCHECKED);
  return null;
}

/** For a payment that no spend ledger compared with the balance. The shared ledger refuses before it adds a row. */
function refuseShortBalance(pays: { network: string; asset: string; payer: string; amount: string }, balance: PayerBalance | null): void {
  if (balance === null) return;
  const { network, asset, payer, amount } = pays;
  const shortfall = balanceShortfall({ network, asset, address: payer, amountMicros: BigInt(amount) }, balance.micros, 0n);
  if (shortfall !== null) throw new SpendLedgerRefusal("payer_insufficient_balance", { shortfall });
}

/** Checks the earlier payment and takes the request in one step, so two calls cannot both sign. */
export async function claimPayment(ctx: GuardContext): Promise<{ earlier: EarlierPayment; claim: PaymentClaim | null }> {
  const places = placesOf(ctx);
  const keys = places.map(memoryKey);
  const before = new Map<string, LiveRow>();
  for (const key of keys) {
    const at = live.has(key) ? key : aliases.get(key) ?? key;
    const kept = live.get(at);
    if (kept !== undefined) before.set(at, kept);
  }
  const looked: Looked = { rows: new Set(), nonces: new Set() };
  const earlier = await readEarlierPayment(ctx, false, looked);
  if (!earlier.ok) return { earlier, claim: null };
  // No await between this check and the sets below: one row takes the request on every chain at once.
  if (keys.some((key) => live.has(key))) return claimPayment(ctx);
  const row: LiveRow = {
    inFlight: true,
    atMs: Date.now(),
    record: null,
    svm: null,
    svmAnswerPending: false,
    settled: false,
    ledgerRowId: null,
    ledgerRow: null,
    ledgerNotices: [],
  };
  for (const key of keys) live.set(key, row);
  for (const [k, r] of live) if (!r.inFlight && Date.now() - r.atMs > KEEP_MS) live.delete(k);

  const memoryRelease = (): void => {
    dropRow(row);
    for (const [key, kept] of before) if (!live.has(key)) live.set(key, kept);
  };

  /** Not on Base: the order of its writes stays as it was. */
  const besidesBase = isMainnetBesidesBase(ctx.profile);
  const siblings = ctx.crossChain?.siblings ?? [];
  /** The journal of an unnamed request. Copies and marks are only for those: a name is one key on every chain. */
  const shared = ctx.named || siblings.length === 0 ? null : ctx.journal;
  /** Conditional writes for the record of an unnamed request. A name has one writer at a time, as the README asks. */
  const once = ctx.named ? null : conditionalWrites(ctx.journal);
  let hadLedgerRow = false;
  const copied: string[] = [];

  const reread = async <T>(read: () => T | Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (err) {
      throw new Error(`payment_journal_unreadable: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** The last look before the wallet: this call's record is written, so of two calls at least one sees the other here. */
  const confirmAlone = async (journal: SafePayJournal, record: SafePayJournalRecord): Promise<void> => {
    if (siblings.length === 0) return;
    if (ctx.named) {
      const stored: unknown = await reread(() => journal.get(ctx.key));
      if (namedKeyIsMine(stored, record, ctx.profile)) return;
      throw new EarlierPaymentRefusal(isJournalRecord(stored) ? stored : null);
    }
    const known = (nonce: string): boolean => nonce === record.nonce || looked.nonces.has(nonce);
    for (const place of places) {
      if (place.key === ctx.key) continue;
      const stored: unknown = await reread(() => journal.get(place.key));
      if (speaksFor(stored, ctx.allowRepeatPayment, known)) throw new EarlierPaymentRefusal(isJournalRecord(stored) ? stored : null);
    }
    const marks = siblings.map((s) => s.markKey);
    if (once !== null) marks.push(...(ctx.crossChain?.ownMarks ?? []));
    for (const markKey of marks) {
      const mark = await reread(() => readMark(journal, markKey));
      const first = ctx.crossChain?.marks.get(markKey) ?? null;
      if (mark !== null && mark.nonce !== first?.nonce && !ctx.allowRepeatPayment) throw new EarlierPaymentRefusal(mark);
    }
  };

  /** Changes this call's record, and leaves the one of another call as it is. */
  const writeOwn = async (journal: SafePayJournal, record: SafePayJournalRecord): Promise<void> => {
    if (once === null) await journal.put(ctx.key, record);
    else await once.swap(ctx.key, record, row.record!.nonce);
  };

  /** Takes back the record of a payment that was not signed. */
  const restoreRecord = async (): Promise<void> => {
    // A failed write leaves the "signing" record, which holds the next call until it expires. That errs on the safe side.
    if (row.record === null || ctx.journal === null) return;
    try {
      if (ctx.named && siblings.length > 0 && !namedKeyIsMine(await ctx.journal.get(ctx.key), row.record, ctx.profile)) return;
      await writeOwn(ctx.journal, replaced ?? { ...row.record, state: "unsigned" });
    } catch {
      // See above.
    }
  };

  /** False when a mark could not be written. The record of the payment then stays in its place. */
  const markDelivered = async (txHash: string | null): Promise<boolean> => {
    // A call without a ledger does not see the row there. With conditional writes the mark tells it.
    if (shared === null || row.record === null || (!besidesBase && hadLedgerRow && once === null)) return true;
    // A note that stays after the purchase, so it does not say which URL was bought. The value is still a URL,
    // because a journal of the caller's own may list the mark next to the payments.
    const { answerPending: _, ...paid } = row.record;
    const at = new Date();
    if (at.getTime() !== lastDelivered.atMs) lastDelivered = { atMs: at.getTime(), nonces: new Set() };
    lastDelivered.nonces.add(paid.nonce);
    try {
      for (const key of ctx.crossChain?.ownMarks ?? []) {
        await shared.put(key, {
          ...paid, resource: "about:blank", idempotencyKey: key, recordedAt: at.toISOString(), state: "paid", delivered: true, txHash: txHash ?? paid.txHash,
        });
      }
      return true;
    } catch {
      return false;
    }
  };

  const removeCopies = async (): Promise<void> => {
    for (const key of copied) {
      try {
        if (once !== null) {
          await once.swap(key, { ...row.record!, idempotencyKey: key, state: "unsigned" }, row.record!.nonce);
          continue;
        }
        const stored: unknown = await shared!.get(key);
        if (isJournalRecord(stored) && stored.nonce === row.record?.nonce) await shared!.put(key, { ...stored, state: "unsigned" });
      } catch {
        // The copy is read on its own chain, and lets go there.
      }
    }
  };

  const save = async (patch: Partial<SafePayJournalRecord>): Promise<void> => {
    if (row.record === null) return;
    row.record = { ...row.record, ...patch };
    // After the signature the record in memory still guards this process, so a failed update does not hide the result.
    try {
      if (ctx.journal !== null) await writeOwn(ctx.journal, row.record);
    } catch {
      // Memory holds it.
    }
  };
  /** The record this claim replaced: an earlier purchase the caller chose to repeat, or one that expired unused. */
  let replaced: SafePayJournalRecord | null = null;
  const claim: PaymentClaim = {
    signingEvm: async (input) => {
      const { chainId, asset, payer } = input;
      if (besidesBase) await assertRecordsKept(ctx);
      const balance = await readPayerBalance(ctx, row, { chainId, asset, address: payer }, ctx.rpcUrl);
      if (ctx.spendLedger !== null && ctx.ledgerFacts !== null) {
        const evm: SpendLedgerEvmFacts = {
          nonce: input.nonce,
          validAfter: input.validAfter,
          validBefore: input.validBefore,
        };
        row.ledgerRowId = await reserveOnSpendLedger(ctx, row, { evm, svm: null }, balance);
        hadLedgerRow = row.ledgerRowId !== null;
      }
      refuseShortBalance(input, balance);
      const record: SafePayJournalRecord = {
        ...input, idempotencyKey: ctx.key, recordedAt: new Date().toISOString(), state: "signing", txHash: null,
      };
      if (ctx.journal !== null) {
        try {
          const stored: unknown = await ctx.journal.get(ctx.key);
          if (ctx.named && siblings.length > 0) assertNamedKeyFree(stored, ctx.profile, ctx.allowRepeatPayment, (n) => looked.nonces.has(n));
          replaced = isJournalRecord(stored) ? stored : null;
          if (once === null) await ctx.journal.put(ctx.key, record);
          else {
            const known = (nonce: string): boolean => looked.nonces.has(nonce);
            if (speaksFor(stored, ctx.allowRepeatPayment, known)) throw new EarlierPaymentRefusal(replaced);
            if ((await once.create(ctx.key, record, replaced?.nonce ?? null)) !== true) {
              const other: unknown = await Promise.resolve(ctx.journal.get(ctx.key)).catch(() => null);
              throw new EarlierPaymentRefusal(isJournalRecord(other) ? other : null);
            }
          }
        } catch (err) {
          if (err instanceof EarlierPaymentRefusal) throw err;
          if (row.ledgerRowId !== null) await finishLedgerRow(ctx, row, "released");
          throw new Error(`payment_journal_unwritable: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      row.record = record;
      if (ctx.journal !== null) await confirmAlone(ctx.journal, record);
    },
    signedEvm: async () => {
      if (!besidesBase || shared === null || row.record === null) return;
      for (const place of places) {
        if (place.key === ctx.key) continue;
        try {
          await shared.put(place.key, { ...row.record, idempotencyKey: place.key });
          copied.push(place.key);
        } catch {
          // The ledger row and the record under this call's own key hold the request.
        }
      }
    },
    signingSvm: async (info, pays) => {
      const balance = await readPayerBalance(ctx, row, { solanaNetwork: info.network, tokenAccount: pays.tokenAccount }, info.rpcUrl);
      if (ctx.spendLedger !== null && ctx.ledgerFacts !== null) {
        const svm: SpendLedgerSvmFacts = {
          memo: info.memo,
          messageB64: info.messageB64,
          lastValidBlockHeight: info.lastValidBlockHeight,
          signedSlot: info.signedSlot,
        };
        row.ledgerRowId = await reserveOnSpendLedger(ctx, row, { evm: null, svm }, balance);
      }
      refuseShortBalance({ ...pays, network: info.network, payer: info.payer }, balance);
    },
    signedSvm: (info) => {
      row.svm = { ...info, signedAtMs: Date.now() };
    },
    release: async () => {
      if (!besidesBase) {
        memoryRelease();
        await finishLedgerRow(ctx, row, "released");
        await restoreRecord();
        return;
      }
      // The ledger row lets the next call in, and that call writes under the same key. So the record goes first.
      try {
        await restoreRecord();
        await finishLedgerRow(ctx, row, "released");
      } finally {
        memoryRelease();
      }
    },
    releaseUnsent: async () => {
      memoryRelease();
      await finishLedgerRow(ctx, row, { kind: "hold_unknown", sent: false });
      if (row.record !== null && ctx.journal !== null) {
        try {
          await writeOwn(ctx.journal, replaced ?? { ...row.record, state: "unsigned" });
        } catch {
          // See above.
        }
      }
    },
    complete: async (txHash) => {
      const holdAck = ctx.holdUntilAcknowledged === true;
      const saveRecord = (): Promise<void> => save({
        state: "paid",
        delivered: true,
        ...(holdAck ? { answerPending: true } : { answerPending: false }),
        ...(txHash === null ? {} : { txHash }),
      });
      const closeRow = (): Promise<void> => finishLedgerRow(
        ctx,
        row,
        holdAck ? { kind: "settled", delivered: true, answerPending: true } : { kind: "settled", delivered: true },
      );
      // The mark comes first, so a call on another chain sees the record or the mark at every moment.
      const marked = await markDelivered(txHash);
      if (besidesBase) {
        await closeRow();
        await removeCopies();
        if (marked) await saveRecord();
      } else {
        if (marked) await saveRecord();
        await closeRow();
      }
      row.inFlight = false;
      row.settled = true;
      // A named job stays remembered after the answer is delivered, so only an unnamed one waits to be cleared.
      row.svmAnswerPending = holdAck && !ctx.named && row.svm !== null;
      if (!holdAck && !ctx.named) dropRow(row);
    },
    hold: async ({ settled, txHash }) => {
      row.inFlight = false;
      row.settled = settled;
      await save({ state: "failed", ...(txHash === null ? {} : { txHash }) });
      await finishLedgerRow(
        ctx,
        row,
        settled ? { kind: "settled", delivered: false } : "unknown",
      );
    },
    dead: async () => {
      await save({ state: "failed" });
      await finishLedgerRow(ctx, row, "released");
      dropRow(row);
    },
    record: () => row.record,
    ledgerNotices: () => row.ledgerNotices,
  };
  return { earlier, claim };
}

/** What is known about earlier payments, for a call that signed nothing. */
export type EarlierPaymentReport = {
  paymentState: PaymentState;
  /** The record of the earlier payment. Null when there is none, and for a Solana payment. */
  previousPayment: SafePayJournalRecord | null;
  /** True when the record of earlier payments could not be read, so it is not known whether there is one. */
  unreadable: boolean;
  /** Which record could not be read. */
  unreadableReason?: UnreadableRecord;
  /** The reason codes of the paying functions for it. Set when the spend ledger is what told. */
  reasonCodes?: string[];
};

type UnreadableRecord = "journal_unreadable" | "spend_ledger_unreadable";

const NO_EARLIER: EarlierPaymentReport = { paymentState: "not_paid", previousPayment: null, unreadable: false };
const UNREAD_EARLIER: EarlierPaymentReport = {
  paymentState: "may_have_paid", previousPayment: null, unreadable: true, unreadableReason: "journal_unreadable",
};

/**
 * The state of the money for a call that stopped before it signed. Every such call ends here, because the reason for
 * the stop (the seller is down, the verdict changed, a limit is used up) says nothing about an earlier payment for the
 * same request. "not_paid" comes back only when the records were read and hold none. Never throws, never signs.
 */
async function reportOf(reads: () => Promise<(() => Promise<EarlierPayment>)[]>): Promise<EarlierPaymentReport> {
  let found = NO_EARLIER;
  try {
    for (const read of await reads()) {
      const earlier = await read();
      if (earlier.ok) continue;
      const codes = earlier.ledgerCodes === undefined ? {} : { reasonCodes: earlier.ledgerCodes };
      if (earlier.reason === "previous_payment_settled") return { paymentState: "paid", previousPayment: earlier.record, unreadable: false, ...codes };
      if (found === NO_EARLIER) {
        const unread = earlier.detail === "journal_unreadable" || earlier.detail === "spend_ledger_unreadable" ? earlier.detail : null;
        found = {
          paymentState: "may_have_paid", previousPayment: earlier.record, unreadable: unread !== null,
          ...(unread === null ? {} : { unreadableReason: unread }),
          ...codes,
        };
      }
    }
    return found;
  } catch {
    return UNREAD_EARLIER;
  }
}

const UNREAD_LEDGER = {
  ok: false, reason: "previous_payment_pending", detail: "spend_ledger_unreadable", record: null, ledgerCodes: ["spend_ledger_unreadable"],
} satisfies EarlierPayment;

/** Open rows of one request that one call reads on the chain. */
const MAX_LEDGER_ROWS_READ = 5;

/**
 * What the spend ledger knows about earlier payments, for a call that stopped before it reserved. It reads the ledger,
 * and the chain once for each open row that matches, and it writes nothing: the next reservation corrects the rows.
 * A ledger that cannot be read, or has no {@link SpendLedger.listOpenPayments}, leaves the question open.
 */
async function readLedgerPayments(
  ctx: LedgerRowReader,
  matches: (row: SpendLedgerRow) => boolean | Promise<boolean>,
): Promise<EarlierPayment> {
  if (ctx.spendLedger === null) return { ok: true, clearedExpired: false };
  let rows: SpendLedgerRow[];
  try {
    const listed = await ctx.spendLedger.listOpenPayments?.();
    if (listed?.ok !== true) return UNREAD_LEDGER;
    rows = [];
    for (const row of listed.rows) if (await matches(row)) rows.push(row);
  } catch {
    return UNREAD_LEDGER;
  }
  // Side by side, so several open rows take as long as one.
  const checks = await Promise.all(rows.map((row, i) =>
    row.state === "settled" || i >= MAX_LEDGER_ROWS_READ ? null : checkLedgerRow(ctx, row)));
  let pending: EarlierPayment | null = null;
  for (const [i, row] of rows.entries()) {
    const profile = profileForCaip2(row.network) ?? ctx.profile;
    const record = journalRecordFromSpendLedgerRow(row, profile);
    const settled = (txHash: string | null): EarlierPayment => ({
      ok: false, reason: "previous_payment_settled", detail: settledDetail(row), ledgerCodes: ["previous_payment_settled", settledDetail(row)],
      record: record === null || txHash === null ? record : { ...record, txHash },
    });
    if (row.state === "settled") return settled(null);
    const check = checks[i] ?? null;
    if (check?.kind === "used") return settled(check.txHash);
    if (check?.kind !== "expired_unused") {
      const detail = check?.kind === "unexpired_unused" ? "journal_authorization_unexpired" : check?.reason ?? "journal_rpc_unreadable";
      pending ??= { ok: false, reason: "previous_payment_pending", detail, record, ledgerCodes: ["previous_payment_pending", detail] };
    }
  }
  return pending ?? { ok: true, clearedExpired: rows.length > 0 };
}

const rowHasKey = (keys: ReadonlySet<string>) => (row: SpendLedgerRow): boolean =>
  keys.has(row.requestKey) || row.jobKeys.some((k) => keys.has(k));

/** False only when the ledger was read and holds no open payment at all. Then there is nothing to look up. */
async function ledgerMayHoldPayment(ledger: SpendLedger | null): Promise<boolean> {
  if (ledger === null) return false;
  try {
    const listed = await ledger.listOpenPayments?.();
    return listed?.ok !== true || listed.rows.length > 0;
  } catch {
    return true;
  }
}

/** What the spend ledger knows about a job that is not one request, for example a find-and-buy job. Never throws. */
export function reportLedgerJob(args: {
  ledger: SpendLedger;
  jobKeys: readonly string[];
  rpcUrl: string | null | undefined;
  rpcUrls?: PaymentRpcUrls;
  fetch: typeof fetch;
}): Promise<EarlierPaymentReport> {
  const profile = CHAIN_PROFILES.base;
  return reportOf(async () => [() => readLedgerPayments(
    {
      profile, rpcUrl: callRpcUrl(profile.name, args.rpcUrl, args.rpcUrls), rpcUrls: args.rpcUrls,
      fetch: args.fetch, spendLedger: args.ledger, ledgerFacts: null,
    },
    rowHasKey(new Set(args.jobKeys)),
  )]);
}

/**
 * {@link reportOf} for the functions of this package. A result that carries a signature of this call is left alone.
 * The wallet's address is read only when there is something to look up. `explain` adds reasons to the result.
 * `jobKeys` are the other keys the payment would have had on the spend ledger.
 */
export async function reportEarlierPayment<
  T extends { signed: boolean; paymentState?: PaymentState; previousPayment?: SafePayJournalRecord | null },
>(
  result: T,
  kept: { journal: SafePayJournal | null; spendLedger: SpendLedger | null; jobKeys: readonly string[] },
  context: () => Promise<EarlyStopContext>,
  explain: (result: T, reasons: string[]) => T,
): Promise<T> {
  if (result.signed || result.paymentState !== "not_paid") return result;
  if (live.size === 0 && kept.journal === null && !(await ledgerMayHoldPayment(kept.spendLedger))) return result;
  const report = await reportOf(async () => {
    const ctx = { ...(await context()), allowRepeatPayment: false };
    return [() => readEarlierPayment(ctx), async () => readLedgerPayments(ctx, rowHasKey(new Set([
      await ledgerKeyOf(ctx), ...(ctx.crossChain?.siblings ?? []).map((s) => s.ledgerKey), ...kept.jobKeys,
    ])))];
  });
  if (report.paymentState === "not_paid") return result;
  const told = { ...result, paymentState: report.paymentState, previousPayment: report.previousPayment };
  const reasons = report.reasonCodes ?? (report.unreadableReason === undefined ? [] : [report.unreadableReason]);
  return reasons.length === 0 ? told : explain(told, reasons);
}

export type EarlierPaymentQuery = {
  /** The request, as it was or would be given to the paying function. A function matches URLs instead, whatever the method, body and wallet. */
  url: string | ((url: string) => boolean);
  method?: string;
  body?: SellerRequestBody | null;
  /** The paying wallet's address. Null when it is not known: every payment for `url` is then looked at. */
  payer: string | null;
  /** Default: every chain this package knows. A payment for the same request on another mainnet is reported too. */
  network?: ChainProfile["name"];
  idempotencyKey?: string;
  paymentJournal?: SafePayJournal;
  /** Where the caller keeps its own record for the same key, when it is not `paymentJournal`. */
  journalScope?: object;
  /**
   * The spend ledger of the paying function. It names a request by a hash of its method, URL and body, so a `url` that
   * is a function cannot be compared with it: open payments there are then reported as `spend_ledger_unreadable`. With
   * `payer: null` a string `url` is looked up for every wallet on the ledger.
   */
  spendLedger?: SpendLedger;
  /** Other keys of the payment on the spend ledger, for example from `findBuyJobKeySha256`. */
  jobKeys?: readonly string[];
  /** The RPC of `network` (default Base). `null` reads no chain. */
  rpcUrl?: string | null;
  /** The RPCs of the other chains. Default: their public RPC. */
  rpcUrls?: PaymentRpcUrls;
  /** The Solana RPC. A Solana payment on the spend ledger is read there and nowhere else. */
  svmRpcUrl?: string | null;
  fetch?: typeof fetch;
};

/**
 * For a tool that stops a request before it calls a paying function: what happened to earlier payments for it.
 * Say what this returns instead of "not paid". Never throws, never signs.
 */
export function findEarlierPayment(query: EarlierPaymentQuery): Promise<EarlierPaymentReport> {
  const journal = query.paymentJournal ?? null;
  const base = (profile: ChainProfile) => ({
    profile,
    rpcUrl: (profile.name === (query.network ?? "base") ? callRpcUrl : otherRpcUrl)(profile.name, query.rpcUrl, query.rpcUrls),
    rpcUrls: query.rpcUrls,
    fetch: query.fetch ?? globalThis.fetch,
    scope: query.journalScope ?? null,
    named: query.idempotencyKey !== undefined,
    allowRepeatPayment: false,
    svmRpcUrl: query.svmRpcUrl ?? null,
    spendLedger: query.spendLedger ?? null,
    ledgerFacts: null,
  });
  const jobKeys = query.jobKeys ?? [];
  return reportOf(async () => {
    const { url, payer } = query;
    const keyOf = (network: string, wallet: string, resource: string): Promise<string> =>
      paymentRequestKey({
        ...(query.idempotencyKey === undefined ? {} : { idempotencyKey: query.idempotencyKey }),
        network, payer: wallet, resource,
        request: { method: (query.method ?? "GET").toUpperCase(), body: query.body ?? null },
      });
    if (typeof url === "string" && payer !== null) {
      const of = async (network: string, profile: ChainProfile, kept: SafePayJournal | null): Promise<EarlyStopContext> => ({
        ...base(profile), network, payer,
        journal: kept,
        key: await keyOf(network, payer, url),
      });
      const all = Object.values(CHAIN_PROFILES);
      const asked = query.network === undefined ? null : CHAIN_PROFILES[query.network];
      const profiles = asked === null ? all : [asked, ...(asked.testnet ? [] : all.filter((p) => p !== asked && !p.testnet))];
      const contexts = payer.startsWith("0x")
        ? await Promise.all(profiles.map((p) => of(p.network, p, journal)))
        : [await of(SOLANA_MAINNET_NETWORK, CHAIN_PROFILES.base, null)];
      const keys = new Set([...(await Promise.all(contexts.map(ledgerKeyOf))), ...jobKeys]);
      const looked: Looked = { rows: new Set(), nonces: new Set() };
      return [...contexts.map((ctx) => () => readEarlierPayment(ctx, false, looked)), () => readLedgerPayments(contexts[0]!, rowHasKey(keys))];
    }
    const looked: Looked = { rows: new Set(), nonces: new Set() };
    const same = typeof url === "function" ? url : sameUrl(url);
    // A journal that cannot list its records cannot answer this question.
    if (journal !== null && typeof journal.list !== "function") throw new Error("journal_cannot_list");
    const stored = journal === null ? [] : await journal.list!();
    const profileOf = (network: string) => Object.values(CHAIN_PROFILES).find((p) => p.network === network) ?? CHAIN_PROFILES.base;
    const inMemory = [...live].filter(([, r], i, rows) => rows.findIndex(([, x]) => x === r) === i).filter(([, r]) => {
      const resource = r.record?.resource ?? r.svm?.resource;
      return resource !== undefined && same(resource);
    });
    return [
      ...inMemory.map(([key, r]) => () => readRow({ ...base(profileOf(r.record?.network ?? "")), journal: null, key }, key, false, looked)),
      ...stored.filter((r) => same(r.resource)).map((r) => () =>
        readRow({ ...base(profileOf(r.network)), journal, key: r.idempotencyKey, named: false }, NO_MEMORY, false, looked)),
      ...(typeof url === "string"
        ? [() => readLedgerPayments(base(CHAIN_PROFILES.base), async (row) => rowHasKey(new Set([
            await spendLedgerRequestKey(await keyOf(row.network, row.payer, url), query.idempotencyKey !== undefined, row.network, row.payer),
            ...jobKeys,
          ]))(row))]
        : [async () => ((await ledgerMayHoldPayment(query.spendLedger ?? null)) ? UNREAD_LEDGER : { ok: true as const, clearedExpired: false })]),
    ];
  });
}

/** Not the key of any row in memory, so only the journal is read. */
const NO_MEMORY = "";

/** Clears in-process memory for a payment whose answer was acknowledged (by authorization nonce, or by memo on Solana). */
export function acknowledgeLiveByNonce(nonce: string): boolean {
  let cleared = false;
  for (const [key, row] of live) {
    const evm = row.record?.answerPending === true && row.record.nonce === nonce;
    const svm = row.svmAnswerPending && row.svm?.memo === nonce;
    if (!evm && !svm) continue;
    live.delete(key);
    cleared = true;
  }
  return cleared;
}

function sameUrl(wanted: string): (url: string) => boolean {
  const plain = (raw: string): string => {
    const u = new URL(raw);
    u.hash = "";
    return u.href;
  };
  const want = plain(wanted);
  return (url) => plain(url) === want;
}

/** For tests: forget every payment this process remembers. */
export function resetPaymentGuardForTests(): void {
  live.clear();
  aliases.clear();
  lastDelivered = { atMs: Number.NaN, nonces: new Set() };
}
