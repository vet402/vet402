// ============================================================
// 払い手から出た USDC 送金が、公開台帳（x402_l1_purchases.tx_hash）に全部あるか毎日見る。
// 2026-11-26: Stellar で 14/428 本が未記録のまま外部監査で先に見つかった件の再発防止。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { getIndexerCheckpointWithCursor, setIndexerCheckpoint } from "@/lib/db/owner-index";
import { ARC_CAIP2 } from "@/lib/chain/arc";
import { ARBITRUM_CAIP2 } from "@/lib/chain/arbitrum";
import { AVALANCHE_CAIP2 } from "@/lib/chain/avalanche";
import { BNB_CAIP2 } from "@/lib/chain/bnb";
import { toCaip2 } from "@/lib/observatory/chains";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { redactForLog } from "@/lib/observatory/redact";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { payeeId } from "@/lib/ids/canonical";
import { loadOwnWalletContext, exclusionReasonForPayerTransfer, type OwnWalletContext } from "./own-wallets";
import {
  PAYER_OUTGOING_UNAVAILABLE,
  formatPayerOutgoingFailure,
  makeChainPayerOutgoingReader,
  payerOutgoingNotConfiguredReason,
  type PayerOutgoingReader,
} from "./payer-outgoing-readers";
import { payerReconcilePurchaseNetwork } from "./payer-reconcile-network";
import { STELLAR_PUBNET_CAIP2 } from "@/lib/observatory/stellar402-payer";
import {
  insertPayerReconcileRun,
  type HistoricalUnrecordedTx,
  listHistoricalUnrecordedTxsFromRuns,
} from "./payer-reconcile-runs";
import {
  REVIEWED_LIST_UNREADABLE,
  isReviewedTx,
  loadPayerReconcileReviewedTxs,
  type PayerReconcileReviewedLoad,
} from "./payer-reconcile-explained";
import { rowsOf } from "./upsert";
import type { ChainTransfer } from "./recover-late";
import {
  externalLedgerFor,
  loadExternalLedgerTxHashes,
  type ExternalLedgerDayCache,
  type ExternalLedgerLoad,
} from "./payer-external-ledgers";

export const PAYER_RECONCILE_WINDOW_HOURS = 48;
export const PAYER_RECONCILE_END_BUFFER_MINUTES = 35;
export const PAYER_RECONCILE_WINDOW_END_FALLBACK_HOURS = 24;
export const PAYER_RECONCILE_MAX_INCREMENTAL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const PAYER_RECONCILE_MAX_BOOKMARK_LAG_MS = 36 * 60 * 60 * 1000;
export const PAYER_RECONCILE_NOT_CONFIGURED_LOOKBACK_HOURS = 48;
export const RECOVER_LATE_LAST_SUCCESS_SCOPE = "recover-late:last_success";
export const LOG_TAG_PAYER_RECONCILE_UNRECORDED = "observatory.payer-reconcile.unrecorded";
export const LOG_TAG_PAYER_RECONCILE_UNAVAILABLE = "observatory.payer-reconcile.unavailable";

/** Base・Arc・BNB・Arbitrum・Avalanche は前回読めた終わりからの増分窓にする（1 回の読みは最大 24 時間）。 */
export const PAYER_RECONCILE_INCREMENTAL_NETWORKS = new Set<string>([
  "eip155:8453",
  ARC_CAIP2,
  BNB_CAIP2,
  ARBITRUM_CAIP2,
  AVALANCHE_CAIP2,
]);

/**
 * 前回読めた終わりを印に持ちつつ、毎回 48 時間の窓も読み直すチェーン（2026-12-23・Solana）。
 * 印が窓の始端より遅れていれば印から読む。印が無いと、読めない日が続いた間（12/17〜12/20）は窓が先へ進み、
 * 二度と照合されない。重なりを残すので、従来の「同じ送金を 2 回見る」は変わらない。
 */
export const PAYER_RECONCILE_OVERLAP_NETWORKS = new Set<string>([SOLANA_MAINNET_CAIP2]);

/**
 * 印がまだ無い Solana の払い手の読み始め。run 32（12/18）の窓の終わり＝最後に本当に読めた所。
 * run 33〜36 は 9VaA… が読めず、34CM… は「ok・0 件」だったが全部の署名を読み飛ばした偽の 0 件。
 * 1 回読めれば印ができ、この表は使われない。
 */
const SOLANA_LAST_REAL_READ_END = "2026-12-17T14:30:51.279Z";
const PAYER_RECONCILE_FIRST_READ_FROM: Readonly<Record<string, string>> = {
  [`${SOLANA_MAINNET_CAIP2}:9VaAPD1CPE4i8pquaRwE7LvZXMmvGdgffD4Q8xJgaQRu`]: SOLANA_LAST_REAL_READ_END,
  [`${SOLANA_MAINNET_CAIP2}:34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z`]: SOLANA_LAST_REAL_READ_END,
};

function hasReadBookmark(network: string): boolean {
  return PAYER_RECONCILE_INCREMENTAL_NETWORKS.has(network) || PAYER_RECONCILE_OVERLAP_NETWORKS.has(network);
}

/**
 * 読み始めの時刻。bookmark は前回読めた終わり（無ければ null）。印が無い時は resumeFrom（過去の実行記録から引いた、
 * まだ読めていない所の始まり）から読む。どちらも無い新しい払い手だけが既定の窓。
 */
export function payerReconcileReadFrom(
  network: string,
  payer: string,
  bookmark: Date | null,
  defaultFrom: Date,
  resumeFrom: Date | null = null,
): Date {
  if (PAYER_RECONCILE_INCREMENTAL_NETWORKS.has(network)) return bookmark ?? resumeFrom ?? defaultFrom;
  if (!PAYER_RECONCILE_OVERLAP_NETWORKS.has(network)) return defaultFrom;
  const seed = PAYER_RECONCILE_FIRST_READ_FROM[`${network}:${normalizePayerForKey(network, payer)}`];
  const from = bookmark ?? (seed ? new Date(seed) : resumeFrom);
  return from && from < defaultFrom ? from : defaultFrom;
}

/** 印は前にしか動かさない（重なりの途中で止まった回が、前の回の印を戻さない）。 */
export function bookmarkAdvances(current: Date | null, end: Date): boolean {
  return current === null || end.getTime() > current.getTime();
}

export type PayerReconcileChainOk = {
  status: "ok";
  network: string;
  payer: string;
  read: number;
  matched: number;
  /** x402_l1_purchases には無いが、払い手ごとの別の台帳（payer-external-ledgers.ts）にあった送金。 */
  matchedExternal?: number;
  /** 照らした別の台帳の名前（無い払い手では出さない）。 */
  externalLedger?: string;
  unrecorded: number;
  unrecordedTxs: string[];
  explained?: number;
  excluded: number;
  excludedByReason: Record<string, number>;
  windowFrom: string;
  windowTo: string;
  /** 増分チェーンのみ。照合窓の終わりと読み終えた印の差（ミリ秒）。 */
  bookmarkLagMs?: number;
};

export type PayerReconcileChainUnavailable = {
  status: "unavailable";
  network: string;
  payer: string;
  reason: string;
  detail?: string;
} & Partial<
  Pick<
    PayerReconcileChainOk,
    | "read"
    | "matched"
    | "matchedExternal"
    | "externalLedger"
    | "unrecorded"
    | "unrecordedTxs"
    | "excluded"
    | "excludedByReason"
    | "windowFrom"
    | "windowTo"
    | "bookmarkLagMs"
  >
>;

export type PayerReconcileChainNotConfigured = {
  status: "not_configured";
  network: string;
  payer: string;
  reason: string;
  /** 直近 48 時間の購入行数（未設定チェーンの監視用）。 */
  recentPurchases: number;
};

export type PayerReconcileChainResult =
  | PayerReconcileChainOk
  | PayerReconcileChainUnavailable
  | PayerReconcileChainNotConfigured;

export type OpenUnrecordedItem = {
  network: string;
  payer: string;
  tx: string;
  firstSeenAt: string;
};

export type PayerReconcileHistoryLoad =
  | { ok: true; items: HistoricalUnrecordedTx[] }
  | { ok: false; reason: string };

export type PayerReconcileResult = {
  at: string;
  windowFrom: string;
  windowTo: string;
  chains: PayerReconcileChainResult[];
  ok: boolean;
  totalUnrecorded: number;
  totalNotConfigured: number;
  anyUnavailable: boolean;
  openUnrecorded: OpenUnrecordedItem[];
  reviewedListUnreadable?: boolean;
  reviewedListReason?: typeof REVIEWED_LIST_UNREADABLE;
  historyLoadFailed?: boolean;
  historyLoadReason?: string;
};

export function payerReconcileWindowScope(network: string, payer: string): string {
  const caip = toCaip2(network) ?? network;
  const payerKey = normalizePayerForKey(caip, payer);
  return `payer-reconcile:window:${caip}:${payerKey}`;
}

export function payerReconcileWindowEnd(now: Date, lastRecoverLateSuccess: Date | null): Date {
  if (!lastRecoverLateSuccess) {
    return new Date(now.getTime() - PAYER_RECONCILE_WINDOW_END_FALLBACK_HOURS * 60 * 60_000);
  }
  const fromNow = new Date(now.getTime() - PAYER_RECONCILE_END_BUFFER_MINUTES * 60_000);
  const fromRecover = new Date(
    lastRecoverLateSuccess.getTime() - PAYER_RECONCILE_END_BUFFER_MINUTES * 60_000,
  );
  return fromNow < fromRecover ? fromNow : fromRecover;
}

export function payerReconcileWindow(
  now = new Date(),
  lastRecoverLateSuccess: Date | null = null,
): { from: Date; to: Date } {
  const to = payerReconcileWindowEnd(now, lastRecoverLateSuccess);
  const from = new Date(to.getTime() - PAYER_RECONCILE_WINDOW_HOURS * 60 * 60_000);
  return { from, to };
}

export function normalizePayerForKey(network: string, payer: string): string {
  const caip = toCaip2(network) ?? network;
  if (caip.startsWith("eip155:")) return payer.toLowerCase();
  return payer;
}

export function txHashOnLedger(network: string, txHash: string, ledger: ReadonlySet<string>): boolean {
  const caip = toCaip2(network) ?? network;
  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return ledger.has(txHash);
  return ledger.has(txHash.trim().toLowerCase());
}

export function alertTxHash(network: string, txHash: string): string {
  const caip = toCaip2(network) ?? network;
  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return txHash;
  return txHash.trim().toLowerCase();
}

function uniqueByTx(network: string, transfers: ChainTransfer[]): ChainTransfer[] {
  const map = new Map<string, ChainTransfer>();
  for (const t of transfers) {
    const key = alertTxHash(network, t.txHash);
    if (!map.has(key)) map.set(key, t);
  }
  return [...map.values()];
}

export function reconcilePayerTransfers(input: {
  network: string;
  payer: string;
  transfers: ChainTransfer[];
  purchaseTxHashes: ReadonlySet<string>;
  /** 払い手ごとの別の台帳の tx。どちらの台帳にも無い送金だけを未記録にする。 */
  externalTxHashes?: ReadonlySet<string>;
  reviewed?: PayerReconcileReviewedLoad;
  ownWallets: OwnWalletContext;
}): Omit<
  PayerReconcileChainOk,
  "status" | "network" | "payer" | "windowFrom" | "windowTo" | "bookmarkLagMs" | "externalLedger"
> {
  const unique = uniqueByTx(input.network, input.transfers);
  let matched = 0;
  let matchedExternal = 0;
  let unrecorded = 0;
  let explained = 0;
  let excluded = 0;
  const excludedByReason: Record<string, number> = {};
  const unrecordedTxs: string[] = [];
  for (const t of unique) {
    const reason = exclusionReasonForPayerTransfer(
      { network: input.network, payer: input.payer, from: t.from, to: t.to },
      input.ownWallets,
    );
    if (reason) {
      excluded++;
      excludedByReason[reason] = (excludedByReason[reason] ?? 0) + 1;
      continue;
    }
    if (input.reviewed && isReviewedTx(input.reviewed, input.network, t.txHash)) {
      explained++;
      continue;
    }
    if (txHashOnLedger(input.network, t.txHash, input.purchaseTxHashes)) {
      matched++;
      continue;
    }
    if (input.externalTxHashes && txHashOnLedger(input.network, t.txHash, input.externalTxHashes)) {
      matchedExternal++;
      continue;
    }
    unrecorded++;
    unrecordedTxs.push(alertTxHash(input.network, t.txHash));
  }
  unrecordedTxs.sort();
  return {
    read: unique.length,
    matched,
    ...(input.externalTxHashes ? { matchedExternal } : {}),
    unrecorded,
    unrecordedTxs,
    ...(explained > 0 ? { explained } : {}),
    excluded,
    excludedByReason,
  };
}

export async function loadPayerNetworks(): Promise<{ network: string; payer: string }[]> {
  const db = getDb();
  if (!db) throw new Error("loadPayerNetworks: DATABASE_URL is not configured");
  const rows = rowsOf<{ network: string; payer: string }>(
    await db.execute(sql`
      SELECT DISTINCT network, payer FROM x402_l1_purchases
      WHERE payer IS NOT NULL AND network IS NOT NULL
    `),
  );
  const out: { network: string; payer: string }[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const caip = payerReconcilePurchaseNetwork(r.network);
    if (!caip) continue;
    const payer = normalizePayerForKey(caip, r.payer);
    const key = `${caip}\0${payer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ network: caip, payer: r.payer.trim() });
  }
  out.sort((a, b) => a.network.localeCompare(b.network) || a.payer.localeCompare(b.payer));
  return out;
}

async function loadPurchaseTxHashes(network: string): Promise<Set<string>> {
  const db = getDb();
  if (!db) throw new Error("loadPurchaseTxHashes: DATABASE_URL is not configured");
  const caip = toCaip2(network) ?? network;
  const aliases =
    caip === "eip155:8453"
      ? ["eip155:8453", "base"]
      : caip === "eip155:5042"
        ? ["eip155:5042", "arc"]
        : [caip];
  const rows = rowsOf<{ tx_hash: string }>(
    await db.execute(sql`
      SELECT DISTINCT tx_hash FROM x402_l1_purchases
      WHERE tx_hash IS NOT NULL AND trim(tx_hash) <> '' AND network IN (${sql.join(
        aliases.map((a) => sql`${a}`),
        sql`, `,
      )})
    `),
  );
  const out = new Set<string>();
  const solana = caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:");
  for (const r of rows) {
    out.add(solana ? r.tx_hash : r.tx_hash.trim().toLowerCase());
  }
  return out;
}

function networkAliases(network: string): string[] {
  const caip = toCaip2(network) ?? network;
  if (caip === "eip155:8453") return ["eip155:8453", "base"];
  if (caip === "eip155:5042") return ["eip155:5042", "arc"];
  if (caip === STELLAR_PUBNET_CAIP2) return ["stellar:pubnet", "stellar"];
  return [caip];
}

export async function countRecentPurchases(network: string, since: Date): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const aliases = networkAliases(network);
  const rows = rowsOf<{ count: string }>(
    await db.execute(sql`
      SELECT COUNT(*)::text AS count FROM x402_l1_purchases
      WHERE network IN (${sql.join(aliases.map((a) => sql`${a}`), sql`, `)})
        AND attempted_at >= ${since.toISOString()}::timestamptz
    `),
  );
  const n = Number(rows[0]?.count ?? "0");
  return Number.isFinite(n) ? n : 0;
}

export async function loadRecoverLateLastSuccessAt(): Promise<Date | null> {
  if (!getDb()) return null;
  const cp = await getIndexerCheckpointWithCursor(RECOVER_LATE_LAST_SUCCESS_SCOPE);
  if (!cp?.lastCursor) return null;
  const parsed = Date.parse(cp.lastCursor);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

function capIncrementalReadEnd(from: Date, windowTo: Date): Date {
  const maxEnd = new Date(from.getTime() + PAYER_RECONCILE_MAX_INCREMENTAL_WINDOW_MS);
  return maxEnd < windowTo ? maxEnd : windowTo;
}

async function loadReadBookmark(network: string, payer: string): Promise<Date | null> {
  const cp = await getIndexerCheckpointWithCursor(payerReconcileWindowScope(network, payer));
  if (!cp?.lastCursor) return null;
  const parsed = Date.parse(cp.lastCursor);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

/**
 * 印の無い払い手の続きの始まり。最後に ok だった回の窓の終わり。一度も ok が無ければ、最初に読めなかった回の窓の始まり
 * （失敗が続く間も既定の窓は毎日先へ進むので、これが無いと最初の失敗からの分が二度と照合されない）。
 */
async function loadResumeFromRuns(network: string, payer: string): Promise<Date | null> {
  const db = getDb();
  if (!db) return null;
  const key = normalizePayerForKey(network, payer);
  const evm = network.startsWith("eip155:");
  const rows = rowsOf<{ last_ok: string | Date | null; first_unread: string | Date | null }>(
    await db.execute(sql`
      SELECT max((c->>'windowTo')::timestamptz) FILTER (WHERE c->>'status' = 'ok') AS last_ok,
             min(r.window_to - make_interval(hours => ${PAYER_RECONCILE_WINDOW_HOURS})) FILTER (WHERE c->>'status' = 'unavailable') AS first_unread
      FROM payer_reconcile_runs r, jsonb_array_elements(r.chains_json) c
      WHERE c->>'network' = ${network}
        AND ${evm ? sql`lower(c->>'payer')` : sql`c->>'payer'`} = ${key}
    `),
  );
  const at = rows[0]?.last_ok ?? rows[0]?.first_unread;
  if (!at) return null;
  const parsed = new Date(at);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export type ReadBookmarkIo = {
  loadBookmark: (network: string, payer: string) => Promise<Date | null>;
  loadResumeFrom: (network: string, payer: string) => Promise<Date | null>;
  setBookmark: (network: string, payer: string, end: Date) => Promise<void>;
};

/** 読み終えた印の読み書き。DB は io で差し替えられる。 */
export function makeReadBookmarkStore(io: ReadBookmarkIo) {
  return {
    async loadWindowFrom(network: string, payer: string, defaultFrom: Date): Promise<Date> {
      if (!hasReadBookmark(network)) return defaultFrom;
      const bookmark = await io.loadBookmark(network, payer);
      const resumeFrom = bookmark ? null : await io.loadResumeFrom(network, payer);
      return payerReconcileReadFrom(network, payer, bookmark, defaultFrom, resumeFrom);
    },
    async saveWindowEnd(network: string, payer: string, windowEnd: Date): Promise<void> {
      if (!hasReadBookmark(network)) return;
      if (!bookmarkAdvances(await io.loadBookmark(network, payer), windowEnd)) return;
      await io.setBookmark(network, payer, windowEnd);
    },
  };
}

const dbBookmarkStore = makeReadBookmarkStore({
  loadBookmark: loadReadBookmark,
  loadResumeFrom: loadResumeFromRuns,
  setBookmark: (network, payer, end) =>
    setIndexerCheckpoint(payerReconcileWindowScope(network, payer), 0n, undefined, end.toISOString()),
});

async function loadIncrementalWindowFrom(network: string, payer: string, defaultFrom: Date): Promise<Date> {
  return getDb() ? dbBookmarkStore.loadWindowFrom(network, payer, defaultFrom) : defaultFrom;
}

async function saveIncrementalWindowEnd(network: string, payer: string, windowEnd: Date): Promise<void> {
  if (getDb()) await dbBookmarkStore.saveWindowEnd(network, payer, windowEnd);
}

function unavailableReason(network: string, budget: boolean, readFailed: boolean, detail?: string): string {
  if (budget) return "budget";
  if (detail?.startsWith("node_behind_window:")) return "node_behind_window";
  if (readFailed) return "read_failed";
  return PAYER_OUTGOING_UNAVAILABLE[network] ?? "no payer-outgoing reader for this network";
}

function redactOutgoingDetail(detail: string | undefined): string | undefined {
  return detail ? redactForLog(detail) : undefined;
}

function nodeBehindWindowDetail(readThrough: Date, wantedTo: Date): string {
  return `unread_from=${readThrough.toISOString()} unread_to=${wantedTo.toISOString()}`;
}

function chainUnrecorded(c: PayerReconcileChainResult): number {
  if (c.status !== "ok" && c.status !== "unavailable") return 0;
  return typeof c.unrecorded === "number" ? c.unrecorded : 0;
}

const LEDGER_RESERVE_MAX_MS = 30_000;

/** 読みの後（外の台帳・照合）に残す時間。残り時間の 2 割、最大 30 秒。 */
function ledgerReserveMs(remainingMs: number): number {
  return Math.max(0, Math.min(LEDGER_RESERVE_MAX_MS, remainingMs * 0.2));
}

async function readOutgoingWithBudget(
  readOutgoing: PayerOutgoingReader,
  q: Parameters<PayerOutgoingReader>[0],
  deadlineAt: number,
): Promise<{
  transfers: ChainTransfer[] | null;
  budget: boolean;
  detail?: string;
  readThroughMs?: number;
  stoppedBy?: { reason: "budget" | "read_failed"; detail: string };
}> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return { transfers: null, budget: true };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budgetPromise = new Promise<"budget">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("budget");
    }, remaining);
  });
  try {
    const raced = await Promise.race([
      readOutgoing({ ...q, timeoutMs: remaining, signal: controller.signal }),
      budgetPromise,
    ]);
    if (raced === "budget") return { transfers: null, budget: true };
    if (!raced.ok) return { transfers: null, budget: false, detail: raced.detail };
    return { transfers: raced.transfers, budget: false, readThroughMs: raced.readThroughMs, stoppedBy: raced.stoppedBy };
  } catch (e) {
    if (controller.signal.aborted) return { transfers: null, budget: true };
    return { transfers: null, budget: false, detail: formatPayerOutgoingFailure(e) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function reconcileOneNetworkPayer(
  ctx: {
    network: string;
    payer: string;
    defaultWindow: { from: Date; to: Date };
    deadlineAt: number;
    readOutgoing: PayerOutgoingReader;
    ownWallets: OwnWalletContext;
    loadTxHashes: (network: string) => Promise<Set<string>>;
    loadWindowFrom: (network: string, payer: string, defaultFrom: Date) => Promise<Date>;
    countRecent: (network: string, since: Date) => Promise<number>;
    loadExternalLedger: LoadExternalLedger;
    purchaseLookbackSince: Date;
    txCache: Map<string, Set<string>>;
    checkpointEnds: { network: string; payer: string; windowEnd: Date }[];
    reviewed: PayerReconcileReviewedLoad;
  },
): Promise<PayerReconcileChainResult> {
  const { network, payer, defaultWindow, deadlineAt, readOutgoing, ownWallets } = ctx;
  const presetReason = PAYER_OUTGOING_UNAVAILABLE[network];
  if (presetReason) {
    return { status: "unavailable", network, payer, reason: presetReason };
  }

  const notConfigured = payerOutgoingNotConfiguredReason(network);
  if (notConfigured) {
    const recentPurchases = await ctx.countRecent(network, ctx.purchaseLookbackSince);
    return {
      status: "not_configured",
      network,
      payer,
      reason: notConfigured,
      recentPurchases,
    };
  }

  const windowTo = defaultWindow.to;
  const defaultFrom = defaultWindow.from;
  const incremental = hasReadBookmark(network);
  let cursorFrom = await ctx.loadWindowFrom(network, payer, defaultFrom);
  const windowFromStr = cursorFrom.toISOString();
  const transfers: ChainTransfer[] = [];
  let bookmarkEnd = cursorFrom;
  let nodeBehindDetail: string | undefined;
  // 区切りの途中で止まった理由。読めた区切りは照合して印を進め、チェーン全体は読めなかったと返す。
  let stopped: { reason: string; detail?: string } | undefined;

  // 読みは締切より手前で止め、外の台帳を読んで照合する時間を残す。残さないと、締切まで読んだ回は台帳が必ず
  // 時間切れになり、読めた分も捨てて同じ所から読み直し続ける。
  const readDeadlineAt = deadlineAt - ledgerReserveMs(deadlineAt - Date.now());

  if (incremental) {
    while (cursorFrom.getTime() < windowTo.getTime()) {
      if (Date.now() >= readDeadlineAt) {
        stopped = { reason: "budget" };
        break;
      }
      const readTo = capIncrementalReadEnd(cursorFrom, windowTo);
      const { transfers: chunk, budget, detail, readThroughMs, stoppedBy } = await readOutgoingWithBudget(
        readOutgoing,
        { network, payer, from: cursorFrom, to: readTo, timeoutMs: Math.max(1, readDeadlineAt - Date.now()) },
        readDeadlineAt,
      );
      if (chunk === null) {
        stopped = {
          reason: unavailableReason(network, budget, !budget, detail),
          ...(detail ? { detail: redactOutgoingDetail(detail) } : {}),
        };
        break;
      }
      transfers.push(...chunk);
      const throughMs = readThroughMs ?? readTo.getTime();
      bookmarkEnd = new Date(throughMs);
      if (stoppedBy) {
        stopped = {
          reason: stoppedBy.reason,
          detail: redactOutgoingDetail(`${nodeBehindWindowDetail(bookmarkEnd, readTo)} ${stoppedBy.detail}`),
        };
        break;
      }
      if (throughMs < readTo.getTime()) {
        nodeBehindDetail = nodeBehindWindowDetail(bookmarkEnd, readTo);
        break;
      }
      if (readTo.getTime() >= windowTo.getTime()) break;
      cursorFrom = readTo;
    }
  } else {
    const { transfers: chunk, budget, detail, readThroughMs } = await readOutgoingWithBudget(
      readOutgoing,
      { network, payer, from: cursorFrom, to: windowTo, timeoutMs: Math.max(1, deadlineAt - Date.now()) },
      deadlineAt,
    );
    if (chunk === null) {
      return {
        status: "unavailable",
        network,
        payer,
        reason: unavailableReason(network, budget, !budget, detail),
        ...(detail ? { detail: redactOutgoingDetail(detail) } : {}),
      };
    }
    transfers.push(...chunk);
    const throughMs = readThroughMs ?? windowTo.getTime();
    bookmarkEnd = new Date(throughMs);
    if (throughMs < windowTo.getTime()) {
      nodeBehindDetail = nodeBehindWindowDetail(bookmarkEnd, windowTo);
    }
  }

  if (stopped && bookmarkEnd.getTime() <= new Date(windowFromStr).getTime()) {
    return { status: "unavailable", network, payer, ...stopped };
  }

  let hashes = ctx.txCache.get(network);
  if (!hashes) {
    hashes = await ctx.loadTxHashes(network);
    ctx.txCache.set(network, hashes);
  }

  const external = await ctx.loadExternalLedger(
    network,
    payer,
    { from: new Date(windowFromStr), to: bookmarkEnd },
    deadlineAt,
  );
  if (external && !external.ok) {
    return {
      status: "unavailable",
      network,
      payer,
      reason: "external_ledger_unavailable",
      detail: redactOutgoingDetail(`${external.ledger}: ${external.detail}`),
      windowFrom: windowFromStr,
      windowTo: bookmarkEnd.toISOString(),
    };
  }

  const body = {
    ...reconcilePayerTransfers({
      network,
      payer,
      transfers,
      purchaseTxHashes: hashes,
      ...(external ? { externalTxHashes: external.txHashes } : {}),
      reviewed: ctx.reviewed,
      ownWallets,
    }),
    ...(external ? { externalLedger: external.ledger } : {}),
  };

  const bookmarkLagMs = incremental ? Math.max(0, windowTo.getTime() - bookmarkEnd.getTime()) : undefined;

  if (incremental && bookmarkEnd.getTime() > new Date(windowFromStr).getTime()) {
    ctx.checkpointEnds.push({ network, payer, windowEnd: bookmarkEnd });
  }

  if (nodeBehindDetail) {
    stopped = { reason: "node_behind_window", detail: redactOutgoingDetail(nodeBehindDetail) };
  }
  if (stopped) {
    return {
      status: "unavailable",
      network,
      payer,
      ...stopped,
      windowFrom: windowFromStr,
      windowTo: bookmarkEnd.toISOString(),
      ...(bookmarkLagMs !== undefined ? { bookmarkLagMs } : {}),
      ...body,
    };
  }

  return {
    status: "ok",
    network,
    payer,
    windowFrom: windowFromStr,
    windowTo: bookmarkEnd.toISOString(),
    ...(bookmarkLagMs !== undefined ? { bookmarkLagMs } : {}),
    ...body,
  };
}

/** 払い手に別の台帳が無ければ null。あれば読んだ結果（読めなければ ok: false）。 */
export type LoadExternalLedger = (
  network: string,
  payer: string,
  window: { from: Date; to: Date },
  deadlineAt: number,
) => Promise<ExternalLedgerLoad | null>;

export const loadPayerExternalLedger: LoadExternalLedger = async (network, payer, window, deadlineAt) => {
  const ledger = externalLedgerFor(network, payer);
  if (!ledger) return null;
  return loadExternalLedgerTxHashes(ledger, window, { deadlineAt });
};

function groupNetworksByChain(networks: { network: string; payer: string }[]): { network: string; payer: string }[][] {
  const byNetwork = new Map<string, { network: string; payer: string }[]>();
  for (const row of networks) {
    const list = byNetwork.get(row.network);
    if (list) list.push(row);
    else byNetwork.set(row.network, [row]);
  }
  return [...byNetwork.values()];
}

export function openUnrecordedKey(network: string, payer: string, tx: string): string {
  const caip = toCaip2(network) ?? network;
  return `${caip}\0${normalizePayerForKey(caip, payer)}\0${alertTxHash(caip, tx)}`;
}

type OpenCandidate = OpenUnrecordedItem & { windowFrom: string; windowTo: string };

function currentWindowCandidates(
  at: string,
  chains: readonly PayerReconcileChainResult[],
): OpenCandidate[] {
  const out: OpenCandidate[] = [];
  for (const c of chains) {
    if (c.status !== "ok" && c.status !== "unavailable") continue;
    if (!c.unrecordedTxs?.length) continue;
    const windowFrom = c.windowFrom ?? "";
    const windowTo = c.windowTo ?? "";
    for (const tx of c.unrecordedTxs) {
      out.push({ network: c.network, payer: c.payer, tx, firstSeenAt: at, windowFrom, windowTo });
    }
  }
  return out;
}

function mergeOpenCandidates(
  history: readonly HistoricalUnrecordedTx[],
  current: readonly OpenCandidate[],
): Map<string, OpenCandidate> {
  const map = new Map<string, OpenCandidate>();
  for (const h of history) {
    const key = openUnrecordedKey(h.network, h.payer, h.tx);
    if (!map.has(key)) {
      map.set(key, {
        network: h.network,
        payer: h.payer,
        tx: h.tx,
        firstSeenAt: h.firstSeenAt,
        windowFrom: h.windowFrom,
        windowTo: h.windowTo,
      });
    }
  }
  for (const c of current) {
    const key = openUnrecordedKey(c.network, c.payer, c.tx);
    if (!map.has(key)) map.set(key, c);
  }
  return map;
}

export async function resolveOpenUnrecorded(input: {
  at: string;
  chains: readonly PayerReconcileChainResult[];
  history: readonly HistoricalUnrecordedTx[];
  reviewed: PayerReconcileReviewedLoad;
  loadTxHashes: (network: string) => Promise<Set<string>>;
  txCache: Map<string, Set<string>>;
  loadExternalLedger: LoadExternalLedger;
  deadlineAt: number;
  dayCache?: ExternalLedgerDayCache;
}): Promise<OpenUnrecordedItem[]> {
  const merged = mergeOpenCandidates(input.history, currentWindowCandidates(input.at, input.chains));
  const externalFailed = new Set<string>();
  const externalHashesByPayer = new Map<string, Set<string>>();

  const ensureExternal = async (network: string, payer: string, from: Date, to: Date): Promise<Set<string> | null> => {
    const payerKey = `${network}\0${normalizePayerForKey(network, payer)}`;
    if (externalFailed.has(payerKey)) return null;
    if (externalHashesByPayer.has(payerKey)) return externalHashesByPayer.get(payerKey)!;
    const load = await input.loadExternalLedger(network, payer, { from, to }, input.deadlineAt);
    if (!load) {
      externalHashesByPayer.set(payerKey, new Set());
      return externalHashesByPayer.get(payerKey)!;
    }
    if (!load.ok) {
      externalFailed.add(payerKey);
      return null;
    }
    externalHashesByPayer.set(payerKey, load.txHashes);
    return load.txHashes;
  };

  const open: OpenUnrecordedItem[] = [];
  const byPayer = new Map<string, OpenCandidate[]>();
  for (const c of merged.values()) {
    const key = `${c.network}\0${normalizePayerForKey(c.network, c.payer)}`;
    const list = byPayer.get(key);
    if (list) list.push(c);
    else byPayer.set(key, [c]);
  }

  for (const [payerKey, items] of byPayer) {
    const [network] = payerKey.split("\0");
    const payer = items[0]!.payer;
    let hashes = input.txCache.get(network);
    if (!hashes) {
      hashes = await input.loadTxHashes(network);
      input.txCache.set(network, hashes);
    }
    let extFrom = Date.parse(items[0]!.windowFrom);
    let extTo = Date.parse(items[0]!.windowTo);
    for (const it of items) {
      extFrom = Math.min(extFrom, Date.parse(it.windowFrom));
      extTo = Math.max(extTo, Date.parse(it.windowTo));
    }
    const external =
      Number.isFinite(extFrom) && Number.isFinite(extTo)
        ? await ensureExternal(network, payer, new Date(extFrom), new Date(extTo))
        : await ensureExternal(network, payer, new Date(0), new Date(input.deadlineAt));

    for (const c of items) {
      if (isReviewedTx(input.reviewed, c.network, c.tx)) continue;
      if (txHashOnLedger(c.network, c.tx, hashes)) continue;
      if (external === null) {
        open.push({ network: c.network, payer: c.payer, tx: c.tx, firstSeenAt: c.firstSeenAt });
        continue;
      }
      if (txHashOnLedger(c.network, c.tx, external)) continue;
      open.push({ network: c.network, payer: c.payer, tx: c.tx, firstSeenAt: c.firstSeenAt });
    }
  }

  open.sort(
    (a, b) => a.network.localeCompare(b.network) || a.payer.localeCompare(b.payer) || a.tx.localeCompare(b.tx),
  );
  return open;
}

async function defaultLoadHistory(): Promise<PayerReconcileHistoryLoad> {
  if (!getDb()) return { ok: true, items: [] };
  try {
    return { ok: true, items: await listHistoricalUnrecordedTxsFromRuns() };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: msg.slice(0, 200) };
  }
}

/** 照合の回全体が ok か。読めた範囲が 36 時間を超えて遅れているチェーンがあれば、status が ok でも ok にしない。 */
export function payerReconcileOk(
  chains: readonly PayerReconcileChainResult[],
  totalUnrecorded: number,
  opts?: { reviewedListUnreadable?: boolean; historyLoadFailed?: boolean },
): boolean {
  if (opts?.reviewedListUnreadable || opts?.historyLoadFailed) return false;
  if (totalUnrecorded !== 0) return false;
  return chains.every((c) => {
    if (c.status === "not_configured") return !(c.recentPurchases > 0);
    if (c.status !== "ok") return false;
    return !(typeof c.bookmarkLagMs === "number" && c.bookmarkLagMs > PAYER_RECONCILE_MAX_BOOKMARK_LAG_MS);
  });
}

export async function runPayerReconcile(options: {
  now?: Date;
  readOutgoing?: PayerOutgoingReader;
  deadlineAt?: number;
  ownWallets?: OwnWalletContext;
  loadNetworks?: () => Promise<{ network: string; payer: string }[]>;
  loadTxHashes?: (network: string) => Promise<Set<string>>;
  loadRecoverLateLastSuccess?: () => Promise<Date | null>;
  countRecentPurchases?: (network: string, since: Date) => Promise<number>;
  loadExternalLedger?: LoadExternalLedger;
  loadHistory?: () => Promise<PayerReconcileHistoryLoad>;
  loadReviewed?: () => PayerReconcileReviewedLoad;
  onUnrecorded?: (detail: string) => void;
  onUnavailable?: (detail: string) => void;
  persistRun?: (result: PayerReconcileResult) => Promise<void>;
  loadWindowFrom?: (network: string, payer: string, defaultFrom: Date) => Promise<Date>;
  saveWindowEnd?: (network: string, payer: string, windowEnd: Date) => Promise<void>;
} = {}): Promise<PayerReconcileResult> {
  const now = options.now ?? new Date();
  const loadRecoverLateLastSuccess = options.loadRecoverLateLastSuccess ?? loadRecoverLateLastSuccessAt;
  const lastRecoverSuccess = await loadRecoverLateLastSuccess();
  const defaultWindow = payerReconcileWindow(now, lastRecoverSuccess);
  const readOutgoing = options.readOutgoing ?? makeChainPayerOutgoingReader();
  const ownWallets = options.ownWallets ?? (await loadOwnWalletContext());
  const loadNetworks = options.loadNetworks ?? loadPayerNetworks;
  const loadTxHashes = options.loadTxHashes ?? loadPurchaseTxHashes;
  const countRecent = options.countRecentPurchases ?? countRecentPurchases;
  const dayCache: ExternalLedgerDayCache = new Map();
  const loadExternalLedger =
    options.loadExternalLedger ??
    (async (network, payer, window, deadlineAt) => {
      const ledger = externalLedgerFor(network, payer);
      if (!ledger) return null;
      return loadExternalLedgerTxHashes(ledger, window, { deadlineAt, dayCache });
    });
  const loadHistory = options.loadHistory ?? defaultLoadHistory;
  const reviewed = options.loadReviewed?.() ?? loadPayerReconcileReviewedTxs();
  const loadWindowFrom = options.loadWindowFrom ?? loadIncrementalWindowFrom;
  const saveWindowEnd = options.saveWindowEnd ?? saveIncrementalWindowEnd;
  const persistRun = options.persistRun ?? (getDb() ? insertPayerReconcileRun : async () => {});
  const deadlineAt = options.deadlineAt ?? Date.now() + 280_000;
  const purchaseLookbackSince = new Date(
    now.getTime() - PAYER_RECONCILE_NOT_CONFIGURED_LOOKBACK_HOURS * 60 * 60_000,
  );

  const networks = await loadNetworks();
  const txCache = new Map<string, Set<string>>();
  const checkpointEnds: { network: string; payer: string; windowEnd: Date }[] = [];

  const reconcileCtx = {
    defaultWindow,
    deadlineAt,
    readOutgoing,
    ownWallets,
    loadTxHashes,
    loadWindowFrom,
    countRecent,
    loadExternalLedger,
    purchaseLookbackSince,
    txCache,
    checkpointEnds,
    reviewed,
  };

  const chains: PayerReconcileChainResult[] = (
    await Promise.all(
      groupNetworksByChain(networks).map(async (group) => {
        const out: PayerReconcileChainResult[] = [];
        for (const [i, { network, payer }] of group.entries()) {
          // 残り時間を、まだ読んでいない払い手で割る。先の払い手が使い切ると、後の払い手が毎回 1 本も進まない。
          const share = (deadlineAt - Date.now()) / (group.length - i);
          out.push(await reconcileOneNetworkPayer({ ...reconcileCtx, deadlineAt: Date.now() + share, network, payer }));
        }
        return out;
      }),
    )
  ).flat();

  const historyLoad = await loadHistory();
  const openUnrecorded =
    historyLoad.ok === true
      ? await resolveOpenUnrecorded({
          at: now.toISOString(),
          chains,
          history: historyLoad.items,
          reviewed,
          loadTxHashes,
          txCache,
          loadExternalLedger,
          deadlineAt,
          dayCache,
        })
      : await resolveOpenUnrecorded({
          at: now.toISOString(),
          chains,
          history: [],
          reviewed,
          loadTxHashes,
          txCache,
          loadExternalLedger,
          deadlineAt,
          dayCache,
        });
  const totalUnrecorded = openUnrecorded.length;
  const windowOnlyUnrecorded = chains.reduce((n, c) => n + chainUnrecorded(c), 0);
  const carryoverUnrecorded = Math.max(0, totalUnrecorded - windowOnlyUnrecorded);
  const totalNotConfigured = chains.filter((c) => c.status === "not_configured").length;
  const anyUnavailable = chains.some((c) => c.status === "unavailable");
  const reviewedListUnreadable = reviewed.ok === false && reviewed.unreadable;
  if (totalUnrecorded > 0 || carryoverUnrecorded > 0) {
    const detail = chains
      .filter((c) => chainUnrecorded(c) > 0)
      .map(
        (c) =>
          `${c.network} payer=${payeeId(c.network, c.payer) ?? c.payer}: ${chainUnrecorded(c)} unrecorded in window${carryoverUnrecorded > 0 ? ` (${carryoverUnrecorded} open carryover)` : ""} (${(c.status === "ok" || c.status === "unavailable") && c.unrecordedTxs ? c.unrecordedTxs.join(", ") : ""})`,
      )
      .join("; ");
    const withCarryoverOnly =
      detail === "" && carryoverUnrecorded > 0
        ? `${carryoverUnrecorded} open carryover unrecorded payer transfer(s)`
        : detail;
    if (withCarryoverOnly) {
      if (options.onUnrecorded) options.onUnrecorded(withCarryoverOnly);
      else logServerErrorSafe(LOG_TAG_PAYER_RECONCILE_UNRECORDED, new Error(withCarryoverOnly));
    }
  }

  if (anyUnavailable) {
    const detail = chains
      .filter((c): c is PayerReconcileChainUnavailable => c.status === "unavailable")
      .map((c) => `${c.network} payer=${c.payer}: ${c.reason}${c.detail ? ` (${redactForLog(c.detail)})` : ""}`)
      .join("; ");
    if (options.onUnavailable) options.onUnavailable(detail);
    else logServerErrorSafe(LOG_TAG_PAYER_RECONCILE_UNAVAILABLE, new Error(detail));
  }

  chains.sort((a, b) => a.network.localeCompare(b.network) || a.payer.localeCompare(b.payer));

  const globalFrom = chains.reduce(
    (min, c) => {
      const f = c.status === "ok" ? c.windowFrom : defaultWindow.from.toISOString();
      return f < min ? f : min;
    },
    defaultWindow.from.toISOString(),
  );

  const result: PayerReconcileResult = {
    at: now.toISOString(),
    windowFrom: globalFrom,
    windowTo: defaultWindow.to.toISOString(),
    chains,
    ok: payerReconcileOk(chains, totalUnrecorded, {
      reviewedListUnreadable,
      historyLoadFailed: !historyLoad.ok,
    }),
    totalUnrecorded,
    totalNotConfigured,
    anyUnavailable,
    openUnrecorded,
    ...(reviewedListUnreadable
      ? { reviewedListUnreadable: true, reviewedListReason: REVIEWED_LIST_UNREADABLE }
      : {}),
    ...(!historyLoad.ok ? { historyLoadFailed: true, historyLoadReason: historyLoad.reason } : {}),
  };

  try {
    await persistRun(result);
    for (const end of checkpointEnds) {
      await saveWindowEnd(end.network, end.payer, end.windowEnd);
    }
  } catch (e) {
    logServerErrorSafe("payer-reconcile.persist", e);
  }

  return result;
}