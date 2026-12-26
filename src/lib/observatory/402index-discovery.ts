// ============================================================
// vet402 Observatory L0 — 402 Index discovery（2026-12-16）。
//
// 402 Index（https://402index.io/api/v1/services）の公開 API は Bazaar の items 形ではなく
// services + total を返し、pay_to は載らない。取り込みは seller-well-known と同じ 402 プローブで
// accepts を読む。API から読んだ URL は resource_keys の集計用に stub 行として items に入れ、
// pay_to が無い行は syncCatalog が upsert を飛ばすが snapshot には鍵だけ残す。
//
//   GET …/services?protocol=x402&limit=200&offset=N → x402_endpoints（source = 402index）
//
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が seller_well_known の後に呼ぶ。
// 1 回の実行で読むページ数と 402 プローブ数に上限を置く。途中で止まっても読めた分は upsert し、
// complete=false のあいだ delist は出さない（CDP と同じ規則）。
// ============================================================
import {
  isImportableResourceUrl,
  normalizeResourceKey,
  type CatalogFetchResult,
  type ParsedCatalogItem,
} from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { readExternalJson, EXTERNAL_CATALOG_PAGE_MAX_BYTES } from "@/lib/net/read-external-response";
import { createSafeFetchImpl, isPublicHostUrl } from "@/lib/net/safe-fetch";
import { catalogItemFrom402, probe402 } from "./seller-well-known";
import { INDEX402_DISCOVERY_SOURCE, INDEX402_DISCOVERY_URL } from "./listing-sources";

export { INDEX402_DISCOVERY_SOURCE, INDEX402_DISCOVERY_URL };

/** 402 Index API の limit 上限（実測 2026-12-16: 200 で応答、それ以上は未検証なので 200 で締める）。 */
export const INDEX402_PAGE_LIMIT = 200;
/** 1 回の同期で読むページの上限（aux の他の作業との兼ね合い）。 */
export const INDEX402_MAX_PAGES_PER_RUN = 3;
/** 1 回の同期で 402 を取りに行く出品の上限（全件プローブすると aux が足りない）。 */
export const INDEX402_MAX_PROBES_PER_RUN = 40;
export const INDEX402_PROBE_TIMEOUT_MS = 8_000;
export const INDEX402_FETCH_DEADLINE_MS = 25_000;
/** 観測の外向き GET/POST と同じ上限（priority-retest・MCP と揃える）。 */
export const INDEX402_MAX_RESOURCE_URL_CHARS = 2048;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type Index402ServiceRow = {
  url: string;
  http_method: string | null;
  protocol: string | null;
  price_usd: number | null;
  payment_network: string | null;
};

/** API の 1 行を読む。url が https で無ければ null。 */
export function parseIndex402Service(raw: unknown): Index402ServiceRow | null {
  const rec = asRecord(raw);
  const url = typeof rec?.url === "string" ? rec.url.trim() : "";
  if (
    !isImportableResourceUrl(url) ||
    !url.toLowerCase().startsWith("https://") ||
    url.length > INDEX402_MAX_RESOURCE_URL_CHARS ||
    !isPublicHostUrl(url)
  ) {
    return null;
  }
  if (rec?.protocol !== "x402") return null;
  const method = typeof rec.http_method === "string" ? rec.http_method.toUpperCase() : null;
  const priceUsd = typeof rec.price_usd === "number" && Number.isFinite(rec.price_usd) ? rec.price_usd : null;
  const paymentNetwork = typeof rec.payment_network === "string" ? rec.payment_network : null;
  return { url, http_method: method, protocol: "x402", price_usd: priceUsd, payment_network: paymentNetwork };
}

const DECLARED_METHODS = new Set(["GET", "POST", "HEAD", "DELETE"]);

function stubCatalogItem(row: Index402ServiceRow): ParsedCatalogItem {
  const rawMethod = row.http_method;
  const method = rawMethod && DECLARED_METHODS.has(rawMethod) ? rawMethod : null;
  return {
    resourceKey: normalizeResourceKey(row.url),
    resourceUrl: row.url,
    method,
    network: null,
    payTo: null,
    priceAmount: null,
    priceAsset: null,
    description: null,
    declaredSchema: null,
    declaredInput: null,
    qualityCalls30d: null,
    qualityPayers30d: null,
    qualityLastCalledAt: null,
    bazaarCurated: null,
    rawAccepts: null,
  };
}

/** プローブ優先度: Base 宣言・$0.25 以下の price_usd ヒントを先に（プローブ予算の節約）。 */
export function index402ProbeOrder(services: readonly Index402ServiceRow[]): Index402ServiceRow[] {
  const score = (s: Index402ServiceRow) => {
    let v = 0;
    if (s.payment_network?.toLowerCase() === "base") v += 4;
    if (s.price_usd !== null && s.price_usd > 0 && s.price_usd <= 0.25) v += 2;
    if (s.price_usd !== null && s.price_usd > 0.25) v -= 4;
    return v;
  };
  return [...services].sort((a, b) => score(b) - score(a) || a.url.localeCompare(b.url));
}

function pageUrl(base: string, limit: number, offset: number): string {
  const u = new URL(base);
  u.searchParams.set("protocol", "x402");
  u.searchParams.set("limit", String(limit));
  u.searchParams.set("offset", String(offset));
  return u.toString();
}

async function timedFetch(fetchImpl: FetchImpl, url: string, init?: RequestInit): Promise<Response> {
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(INDEX402_PROBE_TIMEOUT_MS) });
}

/** 本番配線用の fetch（ページ上限・プローブ上限・締切あり）。 */
export async function fetch402IndexDiscovery(
  options: {
    fetchImpl?: FetchImpl;
    baseUrl?: string;
    maxPages?: number;
    maxProbes?: number;
    deadlineMs?: number;
    now?: () => number;
  } = {},
): Promise<CatalogFetchResult> {
  const pageFetch: FetchImpl = options.fetchImpl ?? createSafeFetchImpl();
  /** 本番だけ SSRF 関門（L0 と同じ createSafeFetchImpl）。試験は fetchImpl を差し替えてプローブだけ叩く。 */
  const probeFetch: FetchImpl = options.fetchImpl ?? createSafeFetchImpl();
  const baseUrl = options.baseUrl ?? INDEX402_DISCOVERY_URL;
  const maxPages = options.maxPages ?? INDEX402_MAX_PAGES_PER_RUN;
  const maxProbes = options.maxProbes ?? INDEX402_MAX_PROBES_PER_RUN;
  const deadlineMs = options.deadlineMs ?? INDEX402_FETCH_DEADLINE_MS;
  const now = options.now ?? (() => Date.now());
  const started = now();

  const services: Index402ServiceRow[] = [];
  let totalCount = 0;
  let fetchedCount = 0;
  let lastPageError: string | undefined;
  let stoppedBecause: CatalogFetchResult["stoppedBecause"];

  for (let page = 0; page < maxPages; page++) {
    if (now() - started >= deadlineMs) {
      stoppedBecause = "deadline";
      break;
    }
    const offset = page * INDEX402_PAGE_LIMIT;
  const url = pageUrl(baseUrl, INDEX402_PAGE_LIMIT, offset);
    let body: unknown;
    try {
      const res = await timedFetch(pageFetch, url);
      if (!res.ok) {
        lastPageError = String(res.status);
        stoppedBecause = "page_failed";
        break;
      }
      const parsed = await readExternalJson(res, EXTERNAL_CATALOG_PAGE_MAX_BYTES);
      if (!parsed.ok) {
        lastPageError = parsed.reason === "too_large" ? "body_too_large" : "unreadable_body";
        stoppedBecause = "page_failed";
        break;
      }
      body = parsed.value;
    } catch {
      lastPageError = "network_or_timeout";
      stoppedBecause = "page_failed";
      break;
    }
    const rec = asRecord(body);
    const list = rec?.services;
    const total = typeof rec?.total === "number" && Number.isFinite(rec.total) ? rec.total : 0;
    if (totalCount === 0 && total > 0) totalCount = total;
    if (!Array.isArray(list) || list.length === 0) {
      if (page === 0 && total === 0) totalCount = 0;
      break;
    }
    for (const raw of list) {
      const row = parseIndex402Service(raw);
      if (row) services.push(row);
    }
    fetchedCount += list.length;
    if (list.length < INDEX402_PAGE_LIMIT) break;
    if (totalCount > 0 && offset + list.length >= totalCount) break;
  }

  const byKey = new Map<string, ParsedCatalogItem>();
  for (const row of services) byKey.set(normalizeResourceKey(row.url), stubCatalogItem(row));

  let probeAttempts = 0;
  let lastProbeError: string | undefined;
  for (const row of index402ProbeOrder(services)) {
    if (probeAttempts >= maxProbes) break;
    if (now() - started >= deadlineMs) {
      stoppedBecause = stoppedBecause ?? "deadline";
      break;
    }
    const key = normalizeResourceKey(row.url);
    const existing = byKey.get(key);
    if (existing?.payTo) continue;
    probeAttempts++;
    try {
      const body = await probe402(async (u, init) => timedFetch(probeFetch, u, init), row.url);
      if (!body) {
        lastProbeError = "not_402";
        continue;
      }
      const parsed = catalogItemFrom402(row.url, body);
      if (parsed?.resourceKey && parsed.payTo) {
        byKey.set(key, parsed);
      }
    } catch {
      lastProbeError = "network_or_timeout";
    }
  }

  const items = [...byKey.values()];
  const pagesComplete =
    totalCount > 0 && fetchedCount >= totalCount && stoppedBecause !== "page_failed" && stoppedBecause !== "deadline";
  const complete = pagesComplete;
  const failureError = stoppedBecause ? lastPageError : totalCount === 0 && services.length > 0 ? "no_total" : undefined;
  const logError = failureError ?? lastProbeError;
  return {
    items,
    totalCount,
    fetchedCount,
    complete,
    ...(complete ? {} : { stoppedBecause: stoppedBecause ?? (totalCount === 0 ? "page_shape" : "page_failed"), lastPageError: logError }),
  };
}

/** 本番配線: 402 Index の目録 → x402_endpoints（source = 402index）。 */
export async function sync402IndexDiscovery(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<SyncSummary> {
  const fetchResult = options.fetchResult ?? (await fetch402IndexDiscovery());
  return syncCatalog({ fetchResult, today: options.today, source: INDEX402_DISCOVERY_SOURCE });
}