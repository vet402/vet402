// ============================================================
// after-pay: 払った先が掲載と違う時だけ、その掲載の URL が今出す 402 を 1 回読み、値段と受取先を返す（2026-12-28）。払わない・署名しない。
// 入口: readAsksNow。読む先は呼び手の URL でなく、掲載の行の URL（呼ぶ側の check.ts が、掲載中の行だけを渡す）。
// 守り: https だけ・内側の住所は拒む・転送は追わない（safeFetch）・本文 64KB・5 秒・同じ掲載は 60 秒の控え・ホストごとの上限（diagnose と同じ桶）。
// 売り手の文は返さない。402 の 4 つの値だけを、形と資産の表で確かめて返す。
// ============================================================
import { offerAmountOf } from "@/lib/answer-summary/amount";
import { canonicalNetwork, payToOk } from "@/lib/diagnose/assets";
import { DIAGNOSE_BODY_CAP_BYTES, DIAGNOSE_UA } from "@/lib/diagnose/diagnose";
import { sellerHostRateLimit, type SellerHostLimit } from "@/lib/diagnose/host-limit";
import { decodeHeader, parseChallengeText, type ParsedAccept } from "@/lib/diagnose/parse";
import type { AddressResolver } from "@/lib/net/public-address";
import { readBodyCapped } from "@/lib/net/read-capped";
import { safeFetch, type SafeFetchOptions } from "@/lib/net/safe-fetch";

/** 掲載の URL が今出している 402 の条件。額は資産の最小単位。 */
export type AsksNow = { read_at: string; network: string; pay_to: string; asset: string; amount: string };

/** network・asset は、払われた網と資産。同じ物の提示を先に選ぶ。 */
export type AsksNowQuery = { url: string; method: string; network: string; asset: string | null };

export type AsksNowDeps = {
  fetchImpl?: SafeFetchOptions["fetchImpl"];
  resolve?: AddressResolver;
  hostLimit?: SellerHostLimit;
  timeoutMs?: number;
  now?: () => number;
};

export const ASKS_NOW_TIMEOUT_MS = 5_000;
const KEEP_MS = 60_000;
const KEEP_MAX = 200;
const AMOUNT_DIGITS_MAX = 30;

type Offers = { at: string; offers: ParsedAccept[] };
const kept = new Map<string, { until: number; read: Promise<Offers> }>();

export function __resetAsksNowForTests(): void {
  kept.clear();
}

/** 表にある網と資産（本番の網だけ）で、受取先と額の形が正しい提示だけ。額が決まらない払い方（upto など）は値段と言えないので外す。 */
function readable(a: ParsedAccept): boolean {
  return a.scheme === "exact" && payToOk(a.network, a.payTo) && a.amount.length <= AMOUNT_DIGITS_MAX && offerAmountOf(canonicalNetwork(a.network), a.asset, a.amount) !== null;
}

function offersIn(text: string | null): ParsedAccept[] {
  const parsed = text ? parseChallengeText(text) : null;
  return parsed?.versionOk ? parsed.accepts.filter(readable) : [];
}

async function readOffers(q: AsksNowQuery, deps: AsksNowDeps, now: () => number): Promise<Offers> {
  const url = new URL(q.url);
  const gate = await (deps.hostLimit ?? sellerHostRateLimit)(url.hostname);
  if (!gate.allowed) throw new Error("seller_host_limit");
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // 名前引きは signal で止まらないので、待つ側でも切る。
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(new Error("asks_now_timeout"));
    }, deps.timeoutMs ?? ASKS_NOW_TIMEOUT_MS);
  });
  const read = async (): Promise<Offers> => {
    const post = q.method === "POST";
    const res = await safeFetch(
      q.url,
      {
        method: post ? "POST" : "GET",
        headers: { accept: "application/json", "user-agent": DIAGNOSE_UA, ...(post ? { "content-type": "application/json" } : {}) },
        body: post ? "{}" : undefined,
        signal: stop.signal,
      },
      { fetchImpl: deps.fetchImpl, resolve: deps.resolve, httpsOnly: true, maxRedirects: 0 },
    );
    const at = new Date(now()).toISOString();
    if (res.status !== 402) {
      await res.body?.cancel().catch(() => undefined);
      return { at, offers: [] };
    }
    const fromHeader = offersIn(decodeHeader(res.headers.get("payment-required") ?? ""));
    if (fromHeader.length > 0) {
      await res.body?.cancel().catch(() => undefined);
      return { at, offers: fromHeader };
    }
    return { at, offers: offersIn(await readBodyCapped(res, DIAGNOSE_BODY_CAP_BYTES)) };
  };
  try {
    return await Promise.race([read(), late]);
  } finally {
    clearTimeout(timer);
    // 時間切れでない時も、読み残した接続を閉じる。
    stop.abort();
  }
}

const same = (network: string, a: string, b: string): boolean => (network.startsWith("eip155:") ? a.toLowerCase() === b.toLowerCase() : a === b);

/** 読めた条件。402 が返らない・読める提示が無い時は null。上限・時間切れ・転送・内側の住所は投げる（読めなかった）。 */
export async function readAsksNow(q: AsksNowQuery, deps: AsksNowDeps = {}): Promise<AsksNow | null> {
  const now = deps.now ?? Date.now;
  const key = `${q.method} ${q.url}`;
  let hit = kept.get(key);
  if (!hit || hit.until <= now()) {
    hit = { until: now() + KEEP_MS, read: readOffers(q, deps, now) };
    // 失敗も控える。落ちている売り手へ、答えのたびに行かない。
    hit.read.catch(() => undefined);
    kept.delete(key);
    kept.set(key, hit);
    if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!);
  }
  const { at, offers } = await hit.read;
  const paid = canonicalNetwork(q.network);
  const onPaid = offers.filter((o) => canonicalNetwork(o.network) === paid);
  const pick = onPaid.find((o) => q.asset !== null && same(paid, o.asset, q.asset)) ?? onPaid[0] ?? offers[0];
  if (!pick) return null;
  const network = canonicalNetwork(pick.network);
  return { read_at: at, network, pay_to: pick.payTo, asset: pick.asset, amount: pick.amount };
}
