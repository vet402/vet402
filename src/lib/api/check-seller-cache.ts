// ============================================================
// GET /api/v1/check（と decision 別名）の checkSeller 読み取りを最大 60 秒使い回す。
// 鍵は canonicalUrl（正規化 URL）と method と、出品の id（記録ページのカード・?endpoint=。無ければ空）を別要素。
// 回数制限は keyless-check-route で先にかける。
// unstable_cache の期限後も古い値が返ることがあるので cacheReadAt で打ち切り、超えたらその場で読み直す。
// 読み直しに失敗したら古い値は返さず 503。失敗（throw）は unstable_cache に載せない。
// as_of は checkSeller が返した値のまま返す（キャッシュヒットでも「今」を付けない）。
// 鍵は api_key などを除いた URL なので、呼び手の生の URL を含む diagnose_url は保存せず、要求ごとに作る。
// 保存する本文は正規化した URL で読む（呼び手の長い URL が他の呼び手の一覧を削らない）。
// spending_halted: true は読み取り失敗でも出る安全側の値なので再利用しない（復旧後に停止中と答え続けない）。
// 期限の CHECK_SELLER_PREFETCH_LEAD_SECONDS 秒前から裏で読み直し（鮮度の決まりはそのまま——まだ fresh な応答を返す間だけ走る）。
// ============================================================
import { unstable_cache } from "next/cache";
import { SHARED_LISTING_OTHERS_MESSAGE, SHARED_LISTING_OTHERS_NOTE } from "@/lib/decision/per-listing-settlement-public";
import { diagnoseUrlFor } from "@/lib/api/diagnose-url";
import { canonicalUrl } from "@/lib/ids/canonical";
import { classifyQuery } from "@/lib/resolve/classify";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { withWatchHint } from "@/lib/api/check-seller-watch-hint";
import { CheckEndpointMismatchError, checkSellerBundle, type CheckSellerDeps } from "@/lib/mcp/tools";
import {
  applyManualListToCheckSellerOutput,
  type AlternativeListWallet,
  type SiblingListWallet,
} from "@/lib/api/check-seller-manual-list";
import { ethereumWalletForManualList } from "@/lib/decision/manual-list-enforce";
import { isNoDataCacheError } from "@/lib/observatory/state-reads";
import { keepAliveUntilSettled } from "@/lib/util/after-response";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { CheckSellerCachePath, CheckSellerCacheTiming as CheckSellerCacheTimingFull } from "@/lib/api/check-seller-miss-timing";

export const CHECK_SELLER_CACHE_SECONDS = 60;
/** fresh な間、期限の何秒前から裏読みを始めるか（60 秒 TTL のうち後半で裏読みし、期限直前の表読みを避ける）。 */
export const CHECK_SELLER_PREFETCH_LEAD_SECONDS = 20;

/** unstable_cache のキー要素。https 以外・壊れた URL は null。 */
export function checkSellerCacheKeyParts(
  url: string,
  method?: string,
  network?: string,
): readonly [string, string, string] | null {
  const c = canonicalUrl(url);
  if (!c) return null;
  const m = method ? method.toUpperCase() : "";
  const n = network ?? "";
  return [c.url, m, n] as const;
}

/** 試験用: 正規化した URL と method の組（連結鍵は使わない）。 */
export function checkSellerCacheKey(url: string, method?: string, network?: string): string | null {
  const parts = checkSellerCacheKeyParts(url, method, network);
  if (!parts) return null;
  return `${parts[0]}\0${parts[1]}\0${parts[2]}`;
}

/** 出品の id の鍵要素（小文字の uuid）。id の無い読みは空。 */
function pinKeyOf(observatoryId: string | undefined): string {
  return observatoryId ? observatoryId.toLowerCase() : "";
}

function storeKey(urlKey: string, methodKey: string, networkKey: string, pinKey = ""): string {
  const base = `${urlKey}\0${methodKey}\0${networkKey}`;
  return pinKey ? `${base}\0${pinKey}` : base;
}

type CheckReadInput = { url: string; method?: string; observatoryId?: string; network?: string };

/** 鍵の要素から、読み直しに渡す入力を作る（正規化した URL で読む）。 */
function keyedInput(urlKey: string, methodKey: string, networkKey: string, pinKey: string): CheckReadInput {
  return {
    url: urlKey,
    method: methodKey || undefined,
    ...(networkKey ? { network: networkKey } : {}),
    ...(pinKey ? { observatoryId: pinKey } : {}),
  };
}

export type CheckSellerCachedPayload = {
  out: CheckSellerOutput;
  /** この読み取りを始めた時刻（ISO8601 UTC）。再利用しない本文は空文字。応答には出さない。 */
  cacheReadAt: string;
  /** client_usage_daily_network 用。endpoint から分かった network（CAIP-2）。 */
  usageNetwork?: string;
  /** 名簿照合用の受取先（小文字 0x）。応答には出さない。 */
  listWallets?: readonly string[];
  /** same_resource_listings の兄弟出品の受取先。応答には出さない。 */
  siblingWallets?: readonly SiblingListWallet[];
  /** alternatives の受取先。応答には出さない。 */
  alternativeListWallets?: readonly AlternativeListWallet[];
  /** 同じ payTo と価格の別 URL がある掲載。要約の文のために返す時に印へ戻す。応答には出さない。 */
  sharedListing?: boolean;
};

export function isCheckSellerCachedReadFresh(
  cacheReadAt: string,
  nowMs: number = Date.now(),
): boolean {
  const readMs = Date.parse(cacheReadAt);
  if (!Number.isFinite(readMs)) return false;
  return nowMs - readMs <= CHECK_SELLER_CACHE_SECONDS * 1000;
}

export function stripCheckSellerCachedPayload(payload: CheckSellerCachedPayload): CheckSellerOutput {
  return payload.out;
}

/** JSON 経由で Date などを壊さない（unstable_cache のシリアライズと同じ形に固定する）。 */
export function checkSellerFreezeForCache(out: CheckSellerOutput): CheckSellerOutput {
  return JSON.parse(JSON.stringify(out)) as CheckSellerOutput;
}

/** 保存する形。呼び手ごとの値を落とす。 */
function checkSellerForStore(out: CheckSellerOutput): CheckSellerOutput {
  return out.not_in_catalog ? { ...out, diagnose_url: "" } : out;
}

function ensureWatchHint(out: CheckSellerOutput): CheckSellerOutput {
  return withWatchHint(out);
}

/** 返す形。呼び手ごとの値をこの要求の URL から作る。 */
function checkSellerForCaller(out: CheckSellerOutput, url: string, sharedListing: boolean | undefined): CheckSellerOutput {
  // この欄が無い頃に保存した本文にも、空で付ける。
  const stored = {
    ...out,
    related_listings: out.related_listings ?? [],
    ...(sharedListing ? { [SHARED_LISTING_OTHERS_NOTE]: SHARED_LISTING_OTHERS_MESSAGE } : {}),
  };
  const base = out.not_in_catalog ? { ...stored, diagnose_url: diagnoseUrlFor(url) } : stored;
  return ensureWatchHint(base);
}

function payloadFromFresh(
  fresh: Awaited<ReturnType<typeof readCheckSellerFresh>>,
  cacheReadAt: string,
): CheckSellerCachedPayload {
  return {
    out: checkSellerForStore(fresh.out),
    cacheReadAt: fresh.out.spending_halted === true ? "" : cacheReadAt,
    usageNetwork: fresh.usageNetwork,
    listWallets: fresh.listWallets,
    siblingWallets: fresh.siblingWallets,
    alternativeListWallets: fresh.alternativeListWallets,
    ...(fresh.sharedListing ? { sharedListing: true } : {}),
  };
}

type NeutralCheck = {
  out: CheckSellerOutput;
  listWallets: readonly string[];
  siblingWallets: readonly SiblingListWallet[];
  alternativeListWallets: readonly AlternativeListWallet[];
};

function neutralFromFreshRead(
  deps: CheckSellerDeps,
  fresh: Awaited<ReturnType<typeof readCheckSellerFresh>>,
  callerUrl: string,
): NeutralCheck {
  if (fresh.usageNetwork) deps.captureUsageNetwork?.(fresh.usageNetwork);
  return {
    out: checkSellerForCaller(checkSellerForStore(fresh.out), callerUrl, fresh.sharedListing),
    listWallets: fresh.listWallets ?? [],
    siblingWallets: fresh.siblingWallets ?? [],
    alternativeListWallets: fresh.alternativeListWallets ?? [],
  };
}

/** listWallets を載せない古い控え・裏読みは使わない（読み直す）。 */
function payloadHasListWallets(payload: CheckSellerCachedPayload): boolean {
  return (
    payload.listWallets !== undefined &&
    payload.siblingWallets !== undefined &&
    payload.alternativeListWallets !== undefined
  );
}

/** 試験用: listWallets の無い古い控えを識別する。 */
export function __payloadHasListWalletsForTests(payload: CheckSellerCachedPayload): boolean {
  return payloadHasListWallets(payload);
}

function listWalletsFromCachedSeller(out: CheckSellerOutput): string[] {
  const wallets: string[] = [];
  for (const row of out.pay_to_flags ?? []) {
    const w = ethereumWalletForManualList(row?.pay_to ?? null);
    if (w) wallets.push(w);
  }
  return wallets;
}

function neutralFromPayload(
  deps: CheckSellerDeps,
  payload: CheckSellerCachedPayload,
  callerUrl: string,
): NeutralCheck {
  if (payload.usageNetwork) deps.captureUsageNetwork?.(payload.usageNetwork);
  return {
    out: checkSellerForCaller(stripCheckSellerCachedPayload(payload), callerUrl, payload.sharedListing),
    listWallets: payload.listWallets ?? [],
    siblingWallets: payload.siblingWallets ?? [],
    alternativeListWallets: payload.alternativeListWallets ?? [],
  };
}

const prefetchedByStoreKey = new Map<string, CheckSellerCachedPayload>();
const prefetchInflight = new Map<string, Promise<void>>();
/** 裏読みの本読み（checkSeller ＋ 載せる）だけが終わる約束。unstable_cache の温め直しは含めない（表は温めを待たない）。 */
const prefetchReady = new Map<string, Promise<void>>();
/** 同じ鍵の読み直し。startedAt はその読みを始めた時刻（合流した側もこの時刻で 60 秒を数える）。 */
const freshInflight = new Map<
  string,
  {
    read: Promise<{
      out: CheckSellerOutput;
      usageNetwork?: string;
      listWallets: readonly string[];
      siblingWallets: readonly SiblingListWallet[];
      alternativeListWallets: readonly AlternativeListWallet[];
      sharedListing: boolean;
    }>;
    startedAt: string;
  }
>();

/** 裏読みの持ち数の上限。超えたら古い順に捨てる（URL ごとに増え続けない）。 */
const PREFETCH_MAX_ENTRIES = 256;

function rememberPrefetched(storeK: string, payload: CheckSellerCachedPayload): void {
  prefetchedByStoreKey.delete(storeK);
  while (prefetchedByStoreKey.size >= PREFETCH_MAX_ENTRIES) {
    const oldest = prefetchedByStoreKey.keys().next().value;
    if (oldest === undefined) break;
    prefetchedByStoreKey.delete(oldest);
  }
  prefetchedByStoreKey.set(storeK, payload);
}

/** テスト用: 裏読み・同時リフレッシュの状態を消す。 */
export function __resetCheckSellerLatencyHelpersForTests(): void {
  prefetchedByStoreKey.clear();
  prefetchInflight.clear();
  prefetchReady.clear();
  freshInflight.clear();
}

/** 試験用: 裏読みが載せた payload を注入する。 */
export function prefetchedByStoreKeyForTests(key: string, payload: CheckSellerCachedPayload): void {
  prefetchedByStoreKey.set(key, payload);
}

/** 試験用: 裏読みが走り途中のときに表が待つ経路を再現する。 */
export function prefetchInflightForTests(storeK: string, work: Promise<void>): void {
  prefetchInflight.set(storeK, work);
}

type CacheFn = typeof unstable_cache;

export type { CheckSellerCachePath, CheckSellerMissTimingMs } from "@/lib/api/check-seller-miss-timing";
export type CheckSellerCacheTiming = CheckSellerCacheTimingFull;

export type GetCheckSellerCached = (
  deps: CheckSellerDeps,
  input: { url: string; method?: string; observatoryId?: string; network?: string },
  timing?: CheckSellerCacheTiming,
) => Promise<CheckSellerOutput>;

async function readCheckSellerFresh(
  deps: CheckSellerDeps,
  input: CheckReadInput,
  timing?: CheckSellerCacheTiming,
): Promise<{
  out: CheckSellerOutput;
  usageNetwork?: string;
  listWallets: readonly string[];
  siblingWallets: readonly SiblingListWallet[];
  alternativeListWallets: readonly AlternativeListWallet[];
  sharedListing: boolean;
}> {
  let usageNetwork: string | undefined;
  const wrapped: CheckSellerDeps = {
    ...deps,
    captureUsageNetwork: (network) => {
      usageNetwork = network;
    },
  };
  const bundle = await checkSellerBundle(wrapped, input, timing);
  const out = checkSellerFreezeForCache(bundle.seller);
  return {
    out,
    usageNetwork,
    listWallets: bundle.listWallets,
    siblingWallets: bundle.siblingWallets,
    alternativeListWallets: bundle.alternativeListWallets,
    sharedListing: SHARED_LISTING_OTHERS_NOTE in bundle.seller,
  };
}

type CoalescedFresh = {
  fresh: Awaited<ReturnType<typeof readCheckSellerFresh>>;
  /** 他の呼び手（または unstable_cache の裏再検証）が載せた同時読みに合流した。 */
  joined: boolean;
  /** 実際に読みを始めた時刻（ISO8601 UTC）。合流した時は先に始めた読みの時刻。 */
  startedAt: string;
};

async function coalescedFreshRead(
  deps: CheckSellerDeps,
  input: CheckReadInput,
  inflightKey: string,
  timing?: CheckSellerCacheTiming,
): Promise<CoalescedFresh> {
  const pending = freshInflight.get(inflightKey);
  if (pending) return { fresh: await pending.read, joined: true, startedAt: pending.startedAt };
  type Fresh = Awaited<ReturnType<typeof readCheckSellerFresh>>;
  let release!: (value: Fresh) => void;
  let fail!: (error: unknown) => void;
  const slot = new Promise<Fresh>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  // 読み始めの時刻で数える。合流した側に後の時刻を付けると、読み始めから 60 秒を超えた値が fresh に見える（2026-11-28 点検）。
  const startedAt = new Date().toISOString();
  freshInflight.set(inflightKey, { read: slot, startedAt });
  void readCheckSellerFresh(deps, input, timing).then(
    (value) => {
      freshInflight.delete(inflightKey);
      release(value);
    },
    (error) => {
      freshInflight.delete(inflightKey);
      fail(error);
    },
  );
  return { fresh: await slot, joined: false, startedAt };
}

/** 同じ鍵の読み直しを1本にまとめ、diagnose_url はこの要求の URL から作り直す（他の呼び手の URL を返さない）。 */
async function coalescedForCaller(
  deps: CheckSellerDeps,
  callerUrl: string,
  keyInput: CheckReadInput,
  storeK: string,
  timing?: CheckSellerCacheTiming,
  cachePath: CheckSellerCachePath = "fresh",
): Promise<NeutralCheck> {
  const joined = freshInflight.has(storeK);
  const { fresh, joined: merged } = await coalescedFreshRead(deps, keyInput, storeK, joined ? undefined : timing);
  markPath(timing, merged || joined ? "coalesced" : cachePath);
  return neutralFromFreshRead(deps, fresh, callerUrl);
}

function scheduleCheckSellerPrefetch(
  deps: CheckSellerDeps,
  storeK: string,
  keyInput: CheckReadInput,
  cacheReadAt: string,
  warmUnstableCache: () => Promise<CheckSellerCachedPayload>,
): void {
  const readMs = Date.parse(cacheReadAt);
  if (!Number.isFinite(readMs)) return;
  const leadMs = CHECK_SELLER_PREFETCH_LEAD_SECONDS * 1000;
  if (Date.now() - readMs < CHECK_SELLER_CACHE_SECONDS * 1000 - leadMs) return;
  if (prefetchInflight.has(storeK)) return;
  const ready = (async () => {
    try {
      const { fresh, startedAt } = await coalescedFreshRead(deps, keyInput, storeK, undefined);
      const payload = payloadFromFresh(fresh, startedAt);
      if (isCheckSellerCachedReadFresh(payload.cacheReadAt)) {
        rememberPrefetched(storeK, payload);
      }
    } catch {
      // 裏読みの失敗は呼び手に出さない。期限後はその場で読み直す。
    } finally {
      prefetchReady.delete(storeK);
    }
  })();
  const work = (async () => {
    try {
      await ready;
      await warmUnstableCache().catch(() => undefined);
    } finally {
      prefetchInflight.delete(storeK);
    }
  })();
  prefetchReady.set(storeK, ready);
  prefetchInflight.set(storeK, work);
  keepAliveUntilSettled(work);
}

function markPath(timing: CheckSellerCacheTiming | undefined, path: CheckSellerCachePath): void {
  if (timing) timing.path = path;
}

function takeFreshPrefetched(
  deps: CheckSellerDeps,
  storeK: string,
  callerUrl: string,
  timing: CheckSellerCacheTiming | undefined,
): NeutralCheck | null {
  const prefetched = prefetchedByStoreKey.get(storeK);
  if (prefetched) prefetchedByStoreKey.delete(storeK);
  if (
    prefetched &&
    isCheckSellerCachedReadFresh(prefetched.cacheReadAt) &&
    payloadHasListWallets(prefetched)
  ) {
    markPath(timing, "prefetch");
    return neutralFromPayload(deps, prefetched, callerUrl);
  }
  return null;
}

/**
 * 載っている裏読みが fresh ならそれを返す。裏読みが走り途中なら、本読みの終わりを1回だけ待って見直す。
 * 待つのは本読みだけ（unstable_cache の温めは待たない）。裏読みの失敗は表に出さず null（その場で読み直す）。
 * 待った後も鮮度は見直すので、期限切れの値は返さない。
 */
async function deliverPrefetchOrWait(
  deps: CheckSellerDeps,
  storeK: string,
  callerUrl: string,
  timing: CheckSellerCacheTiming | undefined,
): Promise<NeutralCheck | null> {
  const now = takeFreshPrefetched(deps, storeK, callerUrl, timing);
  if (now) return now;
  const pending = prefetchReady.get(storeK) ?? prefetchInflight.get(storeK);
  if (!pending) return null;
  await pending.catch(() => undefined);
  return takeFreshPrefetched(deps, storeK, callerUrl, timing);
}

/** keyRoot: 本文の形が違う読み（記録ページのカード）は別の名前を渡し、API の本文と同じ鍵に載せない。 */
export function makeGetCheckSellerCached(cache: CacheFn, keyRoot = "check-seller:v6"): GetCheckSellerCached {
  return async (deps, input, timing) => {
    const neutral = await (async (): Promise<NeutralCheck> => {
    const parts = checkSellerCacheKeyParts(input.url, input.method, input.network);
    // 正規化で伸びて照会の上限を超える URL は、正規化した形では引けないのでキャッシュを通さない。
    if (parts === null || classifyQuery(parts[0]).kind !== "url") {
      markPath(timing, "direct");
      const fresh = await readCheckSellerFresh(deps, input, timing);
      return neutralFromFreshRead(deps, fresh, input.url);
    }

    const [urlKey, methodKey, networkKey] = parts;
    // 出品の id で引く読み（記録ページのカード・?endpoint=）も同じ 60 秒の鍵に載せる。id は鍵の要素に入れ、URL だけの読みと混ぜない。
    const pinKey = pinKeyOf(input.observatoryId);
    const baseK = storeKey(urlKey, methodKey, networkKey, pinKey);
    const storeK = keyRoot === "check-seller:v6" ? baseK : `${keyRoot}\0${baseK}`;
    const keyInput = keyedInput(urlKey, methodKey, networkKey, pinKey);
    const read = cache(
      async (): Promise<CheckSellerCachedPayload> => {
        // 読み始めの時刻で数える（合流した時は先に始めた読みの時刻）。読み終わりや合流した時刻で数えると、その分だけ 60 秒を超える。
        // unstable_cache の裏再検証と表の読み直しを同じ freshInflight に載せ、二重読みを防ぐ（2026-11-28 依頼 Z）。
        const joined = freshInflight.has(storeK);
        const { fresh, startedAt } = await coalescedFreshRead(deps, keyInput, storeK, joined ? undefined : timing);
        return payloadFromFresh(fresh, startedAt);
      },
      // v6（2026-12-27）: payload に siblingWallets と alternativeListWallets。v4: same_resource_listings。v3: alternatives。
      [keyRoot, urlKey, methodKey, networkKey, pinKey],
      { revalidate: CHECK_SELLER_CACHE_SECONDS, tags: ["check-seller"] },
    );

    try {
      const cached = await read();
      if (isCheckSellerCachedReadFresh(cached.cacheReadAt)) {
        markPath(timing, "fresh");
        scheduleCheckSellerPrefetch(deps, storeK, keyInput, cached.cacheReadAt, read);
        if (payloadHasListWallets(cached)) {
          return neutralFromPayload(deps, cached, input.url);
        }
        const sellerOut = checkSellerForCaller(stripCheckSellerCachedPayload(cached), input.url, cached.sharedListing);
        if (cached.usageNetwork) deps.captureUsageNetwork?.(cached.usageNetwork);
        return {
          out: sellerOut,
          listWallets: listWalletsFromCachedSeller(sellerOut),
          siblingWallets: [],
          alternativeListWallets: [],
        };
      }

      const prefetched = await deliverPrefetchOrWait(deps, storeK, input.url, timing);
      if (prefetched) return prefetched;

      return coalescedForCaller(deps, input.url, keyInput, storeK, timing, "fresh");
    } catch (error) {
      if (isNoDataCacheError(error)) {
        return coalescedForCaller(deps, input.url, keyInput, storeK, timing, "direct");
      }
      // 呼び手の入力の誤り（その id の出品が無い・別の URL の出品）。サーバの失敗として記録しない。
      if (error instanceof CheckEndpointMismatchError) throw error;
      logServerErrorSafe("check_seller_cache", error);
      throw error;
    }
    })();
    if (timing) timing.listWallets = neutral.listWallets;
    if (deps.omitManualListOnCheck) return neutral.out;
    return applyManualListToCheckSellerOutput(
      deps,
      input,
      neutral.out,
      neutral.listWallets,
      timing,
      checkSellerBundle,
      {
        siblingWallets: neutral.siblingWallets,
        alternativeListWallets: neutral.alternativeListWallets,
      },
    );
  };
}

let getCheckSellerCached = makeGetCheckSellerCached(unstable_cache);

const CARD_KEY_ROOT = "check-seller-card:v1";
/** 記録ページのカード用（代替の候補と他の出品を読まない本文）。60 秒・停止中は再利用しない・同時の読みは 1 本、は API と同じ。 */
let getRecordCardCheckCached = makeGetCheckSellerCached(unstable_cache, CARD_KEY_ROOT);

/** テストの差し替え口。null で本番の unstable_cache に戻す。 */
export function __setCheckSellerCacheForTests(cache: CacheFn | null): void {
  getCheckSellerCached = makeGetCheckSellerCached(cache ?? unstable_cache);
  getRecordCardCheckCached = makeGetCheckSellerCached(cache ?? unstable_cache, CARD_KEY_ROOT);
}

export { getCheckSellerCached, getRecordCardCheckCached };
