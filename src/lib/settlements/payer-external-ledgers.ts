// ============================================================
// 払い手照合（payer-reconcile）で、x402_l1_purchases の他に「照らす台帳」を持つ払い手の一覧（2026-12-07）。
//
// なぜ: 12/06 に vet402-solana（日次ランナー・公開リポ vet402/vet402-delivery）の記録を本番 DB へ写した
// （delivery-ledger-ingest.ts）。写すのは目録に無い URL の購入だけなので、その払い手
// 9VaAPD1C… が照合の対象に入った run 20 から、写していない購入 199 件が「台帳に無い」と数えられた。
// 199 件は全部 vet402-solana の公開台帳にある（data/remeasure/solana-<日付>.json の rows[].tx）。
//
// 照らすのは data/remeasure だけ: 署名つき記録 data/records/<日付>/obs_*.json は remeasure の行から作られる
// （記録の source.dataset が remeasure-solana-<日付>）。11〜12 月の 9VaAPD1C… の記録 4183 件は全部そう。
// remeasure は 1 日 1 ファイルで、届かなかった購入（売り手の 400/500）の tx も持つ。
//
// どちらの台帳にも無い送金だけを未記録にする。台帳が読めないとき（404 以外の HTTP・形が違う・時間切れ）は
// その払い手を unavailable にする（未記録 0 で ok にしない）。404 は「その日は走っていない」で空として扱う。
//
// 2026-12-12: Robinhood（eip155:4663・0x9B59…）は vet402-delivery の data/evm/roots/robinhood.json を
// 別レーンの台帳にする。evm-lane-ingest が一部を x402_l1_purchases へ写すので照合の対象に入る。
// roots に無い送金だけを未記録にする。ファイルが読めなければ unavailable（空として未記録にしない）。
// ============================================================
import { timeoutSignal } from "@/lib/util/timeout-signal";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { EVM_LANE_ROOTS_KIND, ROBINHOOD_CAIP2 } from "@/lib/observatory/evm-lane-ingest";
import { VET402_ROBINHOOD_L1_PAYER } from "@/lib/kpi/own-payers";

export const VET402_DELIVERY_REMEASURE_LEDGER = "vet402_delivery_remeasure";
/** vet402-delivery の data/evm/roots/robinhood.json。本体の x402_l1_purchases の外のレーン。 */
export const VET402_DELIVERY_ROBINHOOD_LEDGER = "vet402_delivery_robinhood";
export const VET402_DELIVERY_ROBINHOOD_ROOTS_URL =
  "https://raw.githubusercontent.com/vet402/vet402-delivery/main/data/evm/roots/robinhood.json";
/** vet402-solana の data/remeasure/<chain>-<日付>.json の kind。 */
export const REMEASURE_FILE_KIND = "vet402-remeasure";
/** 公開リポ vet402/vet402-delivery の data/remeasure（ingest-delivery-ledger.ts が読むリポと同じ）。 */
export const VET402_DELIVERY_REMEASURE_BASE_URL =
  "https://raw.githubusercontent.com/vet402/vet402-delivery/main/data/remeasure";
export const EXTERNAL_LEDGER_FETCH_TIMEOUT_MS = 20_000;
/** 窓の前後に足す日数（ファイルの日付は JST の実行日。UTC の窓とずれても取りこぼさない）。 */
export const EXTERNAL_LEDGER_DAY_MARGIN = 1;

export type PayerExternalLedger = {
  network: string;
  payer: string;
  ledger: typeof VET402_DELIVERY_REMEASURE_LEDGER | typeof VET402_DELIVERY_ROBINHOOD_LEDGER;
  /** remeasure はファイル名の頭（solana-<日付>.json）。Robinhood は CAIP-2。 */
  chain: string;
  baseUrl: string;
};

export const PAYER_EXTERNAL_LEDGERS: readonly PayerExternalLedger[] = [
  {
    network: SOLANA_MAINNET_CAIP2,
    payer: "9VaAPD1CPE4i8pquaRwE7LvZXMmvGdgffD4Q8xJgaQRu",
    ledger: VET402_DELIVERY_REMEASURE_LEDGER,
    chain: "solana",
    baseUrl: VET402_DELIVERY_REMEASURE_BASE_URL,
  },
  // 2026-12-12: evm-lane-ingest が robinhood の購入を x402_l1_purchases へ写すので、
  // この財布は loadPayerNetworks に載る。写していないレーンの送金まで「本体に無い」と数えない。
  // 台帳（roots）にも本体にも無い送金だけを未記録にする。財布ごと照合から外さない。
  {
    network: ROBINHOOD_CAIP2,
    payer: VET402_ROBINHOOD_L1_PAYER,
    ledger: VET402_DELIVERY_ROBINHOOD_LEDGER,
    chain: ROBINHOOD_CAIP2,
    baseUrl: VET402_DELIVERY_ROBINHOOD_ROOTS_URL,
  },
];

function sameExternalPayer(network: string, listed: string, payer: string): boolean {
  const got = payer.trim();
  if (network.startsWith("eip155:")) return listed.toLowerCase() === got.toLowerCase();
  return listed === got;
}

export function externalLedgerFor(
  network: string,
  payer: string,
  ledgers: readonly PayerExternalLedger[] = PAYER_EXTERNAL_LEDGERS,
): PayerExternalLedger | null {
  return ledgers.find((l) => l.network === network && sameExternalPayer(network, l.payer, payer)) ?? null;
}

/** 窓 [from, to] を覆う UTC 日付（前後に EXTERNAL_LEDGER_DAY_MARGIN 日）。 */
export function externalLedgerDays(from: Date, to: Date): string[] {
  const day = 24 * 60 * 60_000;
  const start = Math.floor(from.getTime() / day) - EXTERNAL_LEDGER_DAY_MARGIN;
  const end = Math.floor(to.getTime() / day) + EXTERNAL_LEDGER_DAY_MARGIN;
  const out: string[] = [];
  for (let d = start; d <= end; d++) out.push(new Date(d * day).toISOString().slice(0, 10));
  return out;
}

/** remeasure の 1 日分から tx を取る。形が違えば理由の文字列。 */
export function remeasureDayTxs(
  body: unknown,
  ledger: PayerExternalLedger,
  date: string,
): { ok: true; txs: string[] } | { ok: false; detail: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, detail: `${date}: not an object` };
  const b = body as Record<string, unknown>;
  if (b.kind !== REMEASURE_FILE_KIND) return { ok: false, detail: `${date}: kind is ${JSON.stringify(b.kind)}` };
  if (b.chain !== ledger.chain) return { ok: false, detail: `${date}: chain is ${JSON.stringify(b.chain)}` };
  if (b.date !== date) return { ok: false, detail: `${date}: date is ${JSON.stringify(b.date)}` };
  if (b.payer !== ledger.payer) return { ok: false, detail: `${date}: payer is ${JSON.stringify(b.payer)}` };
  if (!Array.isArray(b.rows)) return { ok: false, detail: `${date}: rows missing` };
  const txs: string[] = [];
  for (const r of b.rows) {
    if (typeof r !== "object" || r === null) continue;
    const tx = (r as Record<string, unknown>).tx;
    if (typeof tx === "string" && tx.trim() !== "") txs.push(tx.trim());
  }
  return { ok: true, txs };
}

export type ExternalLedgerLoad =
  | {
      ok: true;
      ledger: string;
      txHashes: Set<string>;
      days: string[];
      missingDays: string[];
      /** Robinhood roots only: withheld leaves whose day is in the reconcile window (index-only rows). */
      possibleWithheldRows?: number;
    }
  | { ok: false; ledger: string; detail: string };

const MS_PER_UTC_DAY = 24 * 60 * 60_000;

function utcDayIndex(d: Date): number {
  return Math.floor(d.getTime() / MS_PER_UTC_DAY);
}

/** YYYY-MM-DD が窓 [from, to] の UTC 日に含まれるか。形が違えば null（差し引かない側）。 */
export function externalLedgerDayInWindow(day: string, window: { from: Date; to: Date }): boolean | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const t = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(t)) return null;
  const idx = utcDayIndex(new Date(t));
  return idx >= utcDayIndex(window.from) && idx <= utcDayIndex(window.to);
}

/** vet402-delivery robinhood roots: withheld 行（record が無い index のみ）を窓の日付で数える。 */
export function robinhoodPossibleWithheldInWindow(
  body: unknown,
  window: { from: Date; to: Date },
): { ok: true; count: number } | { ok: false; detail: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, detail: "not an object" };
  const b = body as Record<string, unknown>;
  if (b.kind !== EVM_LANE_ROOTS_KIND) return { ok: false, detail: `kind is ${JSON.stringify(b.kind)}` };
  if (b.lane !== "robinhood") return { ok: false, detail: `lane is ${JSON.stringify(b.lane)}` };
  if (b.chain !== ROBINHOOD_CAIP2) return { ok: false, detail: `chain is ${JSON.stringify(b.chain)}` };
  if (!Array.isArray(b.days)) return { ok: false, detail: "days missing" };
  let count = 0;
  const seen = new Set<string>();
  for (const dayEntry of b.days) {
    if (typeof dayEntry !== "object" || dayEntry === null) continue;
    const dayStr = (dayEntry as { day?: unknown }).day;
    if (typeof dayStr !== "string") continue;
    const inWindow = externalLedgerDayInWindow(dayStr, window);
    if (inWindow !== true) continue;
    const leaves = (dayEntry as { leaves?: unknown }).leaves;
    if (!Array.isArray(leaves)) continue;
    for (const leaf of leaves) {
      if (typeof leaf !== "object" || leaf === null) continue;
      if ((leaf as { withheld?: unknown }).withheld !== true) continue;
      const leafIndex = (leaf as { leafIndex?: unknown }).leafIndex;
      if (typeof leafIndex === "number" || typeof leafIndex === "string") {
        const key = `${dayStr}\0${String(leafIndex)}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      count++;
    }
  }
  return { ok: true, count };
}

export type ExternalLedgerFetch = (url: string, init: { signal: AbortSignal }) => Promise<{
  status: number;
  json: () => Promise<unknown>;
}>;

const defaultFetch: ExternalLedgerFetch = (url, init) =>
  fetch(url, { signal: init.signal, cache: "no-store", headers: { accept: "application/json" } });

/** robinhood roots の settlementTx（この払い手のものだけ・小文字）。形が違えば理由。 */
export function robinhoodRootsTxs(
  body: unknown,
  payer: string,
): { ok: true; txs: string[] } | { ok: false; detail: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, detail: "not an object" };
  const b = body as Record<string, unknown>;
  if (b.kind !== EVM_LANE_ROOTS_KIND) return { ok: false, detail: `kind is ${JSON.stringify(b.kind)}` };
  if (b.lane !== "robinhood") return { ok: false, detail: `lane is ${JSON.stringify(b.lane)}` };
  if (b.chain !== ROBINHOOD_CAIP2) return { ok: false, detail: `chain is ${JSON.stringify(b.chain)}` };
  if (!Array.isArray(b.days)) return { ok: false, detail: "days missing" };
  const want = payer.trim().toLowerCase();
  const txs: string[] = [];
  for (const day of b.days) {
    if (typeof day !== "object" || day === null) continue;
    const leaves = (day as { leaves?: unknown }).leaves;
    if (!Array.isArray(leaves)) continue;
    for (const leaf of leaves) {
      if (typeof leaf !== "object" || leaf === null) continue;
      const record = (leaf as { record?: unknown }).record;
      if (typeof record !== "object" || record === null) continue;
      const rec = record as Record<string, unknown>;
      if (typeof rec.payer !== "string" || rec.payer.trim().toLowerCase() !== want) continue;
      const tx = rec.settlementTx;
      if (typeof tx !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(tx)) continue;
      txs.push(tx.toLowerCase());
    }
  }
  return { ok: true, txs };
}

async function loadRobinhoodRootsTxHashes(
  ledger: PayerExternalLedger,
  window: { from: Date; to: Date },
  opts: { deadlineAt: number; fetchImpl?: ExternalLedgerFetch },
): Promise<ExternalLedgerLoad> {
  const doFetch = opts.fetchImpl ?? defaultFetch;
  const remaining = opts.deadlineAt - Date.now();
  if (remaining <= 0) return { ok: false, ledger: ledger.ledger, detail: "budget before robinhood roots" };
  try {
    const res = await doFetch(ledger.baseUrl, {
      signal: timeoutSignal(Math.min(remaining, EXTERNAL_LEDGER_FETCH_TIMEOUT_MS)),
    });
    if (res.status !== 200) return { ok: false, ledger: ledger.ledger, detail: `HTTP ${res.status}` };
    const body = await res.json();
    const parsed = robinhoodRootsTxs(body, ledger.payer);
    if (!parsed.ok) return { ok: false, ledger: ledger.ledger, detail: parsed.detail };
    const withheld = robinhoodPossibleWithheldInWindow(body, window);
    if (!withheld.ok) return { ok: false, ledger: ledger.ledger, detail: withheld.detail };
    return {
      ok: true,
      ledger: ledger.ledger,
      txHashes: new Set(parsed.txs),
      days: [],
      missingDays: [],
      possibleWithheldRows: withheld.count,
    };
  } catch (e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return { ok: false, ledger: ledger.ledger, detail: msg.slice(0, 200) };
  }
}

/** 窓を覆う remeasure の各日を読み、tx の集合を返す。1 日でも読めなければ ok: false。 */
export async function loadExternalLedgerTxHashes(
  ledger: PayerExternalLedger,
  window: { from: Date; to: Date },
  opts: { deadlineAt: number; fetchImpl?: ExternalLedgerFetch },
): Promise<ExternalLedgerLoad> {
  if (ledger.ledger === VET402_DELIVERY_ROBINHOOD_LEDGER) return loadRobinhoodRootsTxHashes(ledger, window, opts);
  const doFetch = opts.fetchImpl ?? defaultFetch;
  const days = externalLedgerDays(window.from, window.to);
  const txHashes = new Set<string>();
  const missingDays: string[] = [];
  for (const date of days) {
    const remaining = opts.deadlineAt - Date.now();
    if (remaining <= 0) return { ok: false, ledger: ledger.ledger, detail: `budget before ${date}` };
    const url = `${ledger.baseUrl}/${ledger.chain}-${date}.json`;
    let status: number;
    let body: unknown;
    try {
      const res = await doFetch(url, {
        signal: timeoutSignal(Math.min(remaining, EXTERNAL_LEDGER_FETCH_TIMEOUT_MS)),
      });
      status = res.status;
      if (status === 404) {
        missingDays.push(date);
        continue;
      }
      if (status !== 200) return { ok: false, ledger: ledger.ledger, detail: `${date}: HTTP ${status}` };
      body = await res.json();
    } catch (e) {
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      return { ok: false, ledger: ledger.ledger, detail: `${date}: ${msg.slice(0, 200)}` };
    }
    const parsed = remeasureDayTxs(body, ledger, date);
    if (!parsed.ok) return { ok: false, ledger: ledger.ledger, detail: parsed.detail };
    const solana = ledger.network.startsWith("solana:");
    for (const tx of parsed.txs) txHashes.add(solana ? tx : tx.toLowerCase());
  }
  return { ok: true, ledger: ledger.ledger, txHashes, days, missingDays };
}
