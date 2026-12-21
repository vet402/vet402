// ============================================================
// vet402 Observatory L0 — 売り手が自分で出す /.well-known/x402 の取り込み（2026-12-10）。
//
// facilitator の掲示板に載らない売り手でも、自分のホストの /.well-known/x402 に有料の URL を並べている
// ことがある。2026-12-10 実測: agents.aigora.org（Celo のエージェント市場）は 6 件を並べ、各 URL は
// POST で 402 を返し、PAYMENT-REQUIRED に accepts と extensions.bazaar（method）を持つ。
// Celo facilitator の掲示板（celo_discovery）には載っていない。
//
//   https://<host>/.well-known/x402 → resources[] → 各 URL の 402 → x402_endpoints（source = seller_well_known）
//
// 読むホストは SELLER_WELL_KNOWN_HOSTS に手で足す（売り手からの申し出か、こちらで見つけたもの）。
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が Celo の後に呼ぶ。
// 1 つでも読めなかったら complete=false にして delist を出さない（CDP と同じ規則）。
// ============================================================
import { parseCatalogItem, type CatalogFetchResult, type ParsedCatalogItem } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { SELLER_WELL_KNOWN_SOURCE, SELLER_WELL_KNOWN_HOSTS } from "./listing-sources";
import { safeFetch } from "@/lib/net/safe-fetch";

export { SELLER_WELL_KNOWN_SOURCE, SELLER_WELL_KNOWN_HOSTS };

export const SELLER_WELL_KNOWN_MAX_RESOURCES_PER_HOST = 50;
const TIMEOUT_MS = 8_000;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type WellKnownResourceEntry = { url: string; /** accepts 付きの manifest オブジェクト。402 実測が要らない。 */ inline?: Record<string, unknown> };

function stripWellKnownResourceUrlParts(u: URL): void {
  u.username = "";
  u.password = "";
  u.hash = "";
  if (u.port) u.port = "";
}

function resourceUrlOnHost(host: string, raw: unknown): string | null {
  const hostLc = host.toLowerCase();
  const accept = (url: string): string | null => {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" || u.hostname.toLowerCase() !== hostLc) return null;
      stripWellKnownResourceUrlParts(u);
      return u.toString();
    } catch {
      return null;
    }
  };
  if (typeof raw === "string") {
    return accept(raw);
  }
  const rec = asRecord(raw);
  const resource = rec?.resource;
  const url =
    typeof resource === "string"
      ? resource
      : typeof asRecord(resource)?.url === "string"
        ? (asRecord(resource)!.url as string)
        : null;
  if (!url) return null;
  return accept(url);
}

/** /.well-known/x402 の resources を、そのホストの https URL だけに絞って返す（文字列 URL と accepts 付きオブジェクトの両方）。 */
export function wellKnownResourceEntries(host: string, body: unknown): WellKnownResourceEntry[] {
  const list = asRecord(body)?.resources;
  if (!Array.isArray(list)) return [];
  const out: WellKnownResourceEntry[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const url = resourceUrlOnHost(host, raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const rec = asRecord(raw);
    const inline =
      rec && Array.isArray(rec.accepts) && rec.accepts.length > 0 ? rec : undefined;
    out.push({ url, ...(inline ? { inline } : {}) });
    if (out.length >= SELLER_WELL_KNOWN_MAX_RESOURCES_PER_HOST) break;
  }
  return out;
}

/** /.well-known/x402 の resources を URL 文字列だけにした一覧（後方互換）。 */
export function wellKnownResources(host: string, body: unknown): string[] {
  return wellKnownResourceEntries(host, body).map((e) => e.url);
}

/** 402 の答え（v2 の PAYMENT-REQUIRED か本文）を目録の 1 件の形にする。402 でなければ null。 */
export async function paymentRequiredOf(res: Response): Promise<Record<string, unknown> | null> {
  if (res.status !== 402) return null;
  const header = res.headers.get("payment-required");
  let body: Record<string, unknown> | null = null;
  if (header) {
    try {
      body = asRecord(JSON.parse(Buffer.from(header, "base64").toString("utf8")));
    } catch {
      body = null;
    }
  }
  if (!body) {
    try {
      body = asRecord(await res.json());
    } catch {
      body = null;
    }
  }
  if (!body || !Array.isArray(body.accepts) || body.accepts.length === 0) return null;
  return body;
}

/** 402 の本文 → parseCatalogItem が読む形（resource は文字列）。 */
export function catalogItemFrom402(url: string, body: Record<string, unknown>): ParsedCatalogItem {
  const resourceUrl = typeof body.resource === "string" ? body.resource : (asRecord(body.resource)?.url as string | undefined) ?? url;
  return parseCatalogItem({ ...body, resource: resourceUrl, x402Version: body.x402Version ?? 2 });
}

async function timed(fetchImpl: FetchImpl, url: string, init?: RequestInit): Promise<Response> {
  // 2026-12-12 監査 F-04: リダイレクトは safeFetch が各段で公開アドレスかを確かめて追う。
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

/** 1 つの URL の 402 を取る。GET が 402 でなければ空の JSON の POST を試す（POST の売り手は GET に説明を返すことがある）。 */
export async function probe402(fetchImpl: FetchImpl, url: string): Promise<Record<string, unknown> | null> {
  const get = await timed(fetchImpl, url, { method: "GET" });
  const fromGet = await paymentRequiredOf(get);
  if (fromGet) return fromGet;
  const post = await timed(fetchImpl, url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  return paymentRequiredOf(post);
}

export async function fetchSellerWellKnown(
  options: { fetchImpl?: FetchImpl; hosts?: readonly string[] } = {},
): Promise<CatalogFetchResult> {
  const fetchImpl: FetchImpl = options.fetchImpl ?? ((u, i) => safeFetch(u, i, { httpsOnly: true, crossOriginBody: "refuse" }));
  const hosts = options.hosts ?? SELLER_WELL_KNOWN_HOSTS;
  const items: ParsedCatalogItem[] = [];
  let totalCount = 0;
  let fetchedCount = 0;
  let lastPageError: string | undefined;
  for (const host of hosts) {
    try {
      const res = await timed(fetchImpl, `https://${host}/.well-known/x402`);
      if (!res.ok) {
        lastPageError = String(res.status);
        totalCount += 1;
        continue;
      }
      const entries = wellKnownResourceEntries(host, await res.json());
      totalCount += entries.length;
      for (const entry of entries) {
        try {
          let body: Record<string, unknown> | null =
            entry.inline && Array.isArray(entry.inline.accepts) && entry.inline.accepts.length > 0
              ? { ...entry.inline, resource: entry.inline.resource ?? entry.url }
              : null;
          if (!body) body = await probe402(fetchImpl, entry.url);
          if (!body) {
            lastPageError = "not_402";
            continue;
          }
          const item = catalogItemFrom402(entry.url, { ...body, resource: entry.url });
          fetchedCount += 1;
          if (item.resourceKey && !items.some((i) => i.resourceKey === item.resourceKey)) items.push(item);
        } catch {
          lastPageError = "network_or_timeout";
        }
      }
      continue;
    } catch {
      lastPageError = "network_or_timeout";
      totalCount += 1;
      continue;
    }
  }
  const complete = fetchedCount >= totalCount;
  return { items, totalCount, fetchedCount, complete, ...(complete ? {} : { stoppedBecause: "page_failed" as const, lastPageError }) };
}

/** 本番配線: 売り手の /.well-known/x402 → x402_endpoints（source = seller_well_known）。 */
export async function syncSellerWellKnown(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<SyncSummary> {
  const fetchResult = options.fetchResult ?? (await fetchSellerWellKnown());
  return syncCatalog({ fetchResult, today: options.today, source: SELLER_WELL_KNOWN_SOURCE });
}
