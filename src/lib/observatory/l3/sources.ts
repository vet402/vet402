import { BASE_BLOCK_TIME_SCHEDULE, firstBlockAtOrAfter } from "@/lib/chain/block-clock";
import { L3_FETCH_TIMEOUT_MS } from "./types";
import type { L3FetchFn, L3SourceReading } from "./types";

export const BASE_RPC_URL = "https://mainnet.base.org";

export const KRAKEN_PAIR: Record<string, string> = {
  BTC: "XBTUSD",
  ETH: "ETHUSD",
  SOL: "SOLUSD",
  USDC: "USDCUSD",
  USDT: "USDTUSD",
};

async function fetchJson(url: string, fetchFn: L3FetchFn): Promise<unknown> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), L3_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { signal: ac.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function fetchText(url: string, fetchFn: L3FetchFn): Promise<string | null> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), L3_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { signal: ac.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function minuteBucket(iso: string): { start: number; end: number } {
  const ms = Date.parse(iso);
  const start = Math.floor(ms / 60_000) * 60_000;
  return { start: Math.floor(start / 1000), end: Math.floor(start / 1000) + 60 };
}

function isoOfUnix(sec: number): string {
  return new Date(sec * 1000).toISOString();
}

export async function coinbaseClose(
  symbol: string,
  attemptedAt: string,
  fetchFn: L3FetchFn,
): Promise<L3SourceReading | null> {
  const { start, end } = minuteBucket(attemptedAt);
  const url = `https://api.exchange.coinbase.com/products/${symbol}-USD/candles?granularity=60&start=${start}&end=${end}`;
  const data = await fetchJson(url, fetchFn);
  if (!Array.isArray(data) || data.length === 0) return null;
  // Coinbase の足は [time(秒), low, high, open, close, volume]、新しい順。応答時刻を含む分の足だけを使う。
  const row = (data as unknown[]).find((r) => Array.isArray(r) && Number(r[0]) === start) as unknown[] | undefined;
  if (!row) return null;
  const close = Number(row[4]);
  if (!Number.isFinite(close) || close <= 0) return null;
  return { name: "coinbase", url, value: close, at: isoOfUnix(start) };
}

export async function krakenClose(
  symbol: string,
  attemptedAt: string,
  fetchFn: L3FetchFn,
): Promise<L3SourceReading | null> {
  const pair = KRAKEN_PAIR[symbol];
  if (!pair) return null;
  const { start } = minuteBucket(attemptedAt);
  const url = `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1&since=${start - 60}`;
  const data = (await fetchJson(url, fetchFn)) as { result?: Record<string, unknown[]>; error?: string[] } | null;
  if (!data?.result) return null;
  const key = Object.keys(data.result).find((k) => k !== "last");
  if (!key) return null;
  const rows = data.result[key];
  if (!Array.isArray(rows) || rows.length === 0) return null;
  // Kraken の OHLC は [time(秒), open, high, low, close, vwap, volume, count]、値は文字列。応答時刻を含む分の足だけを使う。
  const best = rows.find((r) => Array.isArray(r) && Number((r as unknown[])[0]) === start) as unknown[] | undefined;
  if (!best) return null;
  const close = Number(best[4]);
  if (!Number.isFinite(close) || close <= 0) return null;
  const t = start;
  return { name: "kraken", url, value: close, at: isoOfUnix(t) };
}

export function medianOf(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

function parseEcbRates(xml: string): Map<string, Map<string, number>> {
  const byDate = new Map<string, Map<string, number>>();
  const cubes = xml.split("<Cube time=");
  for (const chunk of cubes.slice(1)) {
    const dateM = /^["']([^"']+)["']/.exec(chunk);
    if (!dateM) continue;
    const date = dateM[1]!;
    const rates = new Map<string, number>();
    const re = /currency=["']([^"']+)["']\s+rate=["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(chunk))) {
      rates.set(m[1]!.toUpperCase(), Number(m[2]));
    }
    rates.set("EUR", 1);
    byDate.set(date, rates);
  }
  return byDate;
}

function ecbDateFor(iso: string, byDate: Map<string, Map<string, number>>): string | null {
  const d = iso.slice(0, 10);
  if (byDate.has(d)) return d;
  const sorted = [...byDate.keys()].sort();
  let prev: string | null = null;
  for (const day of sorted) {
    if (day > d) break;
    prev = day;
  }
  return prev;
}

function ecbCrossRate(
  base: string,
  quote: string,
  rates: Map<string, number>,
): number | null {
  const b = rates.get(base.toUpperCase());
  const q = rates.get(quote.toUpperCase());
  if (b === undefined || q === undefined) return null;
  // ECB の表は「1 EUR = rate 単位の通貨」。base 1 単位の quote 建ての値は rate(quote) / rate(base)（EUR/USD なら USD の rate）。
  if (b === 0) return null;
  return q / b;
}

export async function ecbFxRate(
  base: string,
  quote: string,
  attemptedAt: string,
  fetchFn: L3FetchFn,
): Promise<L3SourceReading | null> {
  const url = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";
  const xml = await fetchText(url, fetchFn);
  if (!xml) return null;
  const byDate = parseEcbRates(xml);
  const day = ecbDateFor(attemptedAt, byDate);
  if (!day) return null;
  const rates = byDate.get(day);
  if (!rates) return null;
  const value = ecbCrossRate(base, quote, rates);
  if (value === null || !Number.isFinite(value)) return null;
  return { name: "ecb", url, value, at: `${day}T00:00:00.000Z` };
}

export async function rpcCall(fetchFn: L3FetchFn, method: string, params: unknown[]): Promise<unknown> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), L3_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(BASE_RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: ac.signal,
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { result?: unknown; error?: unknown };
    if (j.error) return null;
    return j.result;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * 応答時刻のブロック番号。Base のブロック間隔は途中で変わった（2 秒 → 0.2 秒）ので、リポの正典の
 * BASE_BLOCK_TIME_SCHEDULE（src/lib/chain/block-clock.ts）から引く。読んだブロックの時刻は呼び手が時刻ずれの関門に通す。
 */
export function blockNumberAt(iso: string): number {
  return Number(firstBlockAtOrAfter(BASE_BLOCK_TIME_SCHEDULE, Math.floor(Date.parse(iso) / 1000)));
}

type RpcBlock = { baseFeePerGas?: string; timestamp?: string; number?: string };

async function blockAt(fetchFn: L3FetchFn, n: number): Promise<{ n: number; ts: number; baseFeePerGas?: string } | null> {
  const block = (await rpcCall(fetchFn, "eth_getBlockByNumber", [`0x${n.toString(16)}`, false])) as RpcBlock | null;
  if (!block?.timestamp) return null;
  const ts = Number.parseInt(block.timestamp, 16);
  if (!Number.isFinite(ts)) return null;
  return { n, ts, baseFeePerGas: block.baseFeePerGas };
}

function gweiFromWeiHex(hex: string | undefined): number | null {
  if (!hex) return null;
  const wei = BigInt(hex);
  const gwei = Number(wei) / 1e9;
  return Number.isFinite(gwei) ? gwei : null;
}

export async function baseGasMedianGwei(
  attemptedAt: string,
  fetchFn: L3FetchFn,
): Promise<{ median: number; sources: L3SourceReading[] } | null> {
  const t = Date.parse(attemptedAt);
  const sources: L3SourceReading[] = [];
  // 応答の 30 秒前・応答時・30 秒後のブロック。
  for (const offsetMs of [-30_000, 0, 30_000]) {
    const block = await blockAt(fetchFn, blockNumberAt(new Date(t + offsetMs).toISOString()));
    if (!block) return null;
    const gwei = gweiFromWeiHex(block.baseFeePerGas);
    if (gwei === null) return null;
    sources.push({ name: "base_rpc", url: BASE_RPC_URL, value: gwei, at: isoOfUnix(block.ts) });
  }
  const med = medianOf(sources.map((s) => s.value));
  if (med === null) return null;
  return { median: med, sources };
}

/** 応答時刻のブロックの残高。ブロックの時刻を読んで保存し、時刻ずれの関門は呼び手（check.ts）が見る。 */
export async function baseBalanceAtBlock(
  address: string,
  attemptedAt: string,
  fetchFn: L3FetchFn,
): Promise<L3SourceReading | null> {
  const block = await blockAt(fetchFn, blockNumberAt(attemptedAt));
  if (!block) return null;
  const result = await rpcCall(fetchFn, "eth_getBalance", [address, `0x${block.n.toString(16)}`]);
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]+$/.test(result)) return null;
  const eth = Number(BigInt(result)) / 1e18;
  if (!Number.isFinite(eth)) return null;
  return { name: "base_rpc_balance", url: BASE_RPC_URL, value: eth, at: isoOfUnix(block.ts) };
}

export function skewSeconds(aIso: string, bIso: string): number {
  return Math.abs(Date.parse(aIso) - Date.parse(bIso)) / 1000;
}