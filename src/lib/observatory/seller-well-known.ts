// ============================================================
// vet402 Observatory L0 — 売り手が自分で出す /.well-known/x402 の取り込み（2026-12-10）。
//
// facilitator の掲示板に載らない売り手でも、自分のホストの /.well-known/x402 に有料の URL を並べている
// ことがある。2026-12-10 実測: agents.aigora.org（Celo のエージェント市場）は 6 件を並べ、各 URL は
// POST で 402 を返し、PAYMENT-REQUIRED に accepts と extensions.bazaar（method）を持つ。
// Celo facilitator の掲示板（celo_discovery）には載っていない。
// 2026-12-21: apix402data.com は resources の各行に accepts を持つ。未払いを 1 回送り、402 なら実物、
// 402 以外なら申告を採る。
//
//   https://<host>/.well-known/x402 → resources[] → 各 URL の 402 → x402_endpoints（source = seller_well_known）
//
// 読むホストは SELLER_WELL_KNOWN_HOSTS に手で足す（売り手からの申し出か、こちらで見つけたもの）。
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が Celo の後に呼ぶ。
// ホストごとに完全さを見る。失敗したホストの既存行は閉じない。
// ============================================================
import { parseCatalogItem, type CatalogFetchResult, type ParsedCatalogItem } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { SELLER_WELL_KNOWN_SOURCE, SELLER_WELL_KNOWN_HOSTS } from "./listing-sources";
import { safeFetch } from "@/lib/net/safe-fetch";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export { SELLER_WELL_KNOWN_SOURCE, SELLER_WELL_KNOWN_HOSTS };

export const SELLER_WELL_KNOWN_MAX_RESOURCES_PER_HOST = 50;
export const SELLER_WELL_KNOWN_HOST_DEADLINE_MS = 60_000;
const TIMEOUT_MS = 8_000;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type WellKnownResourceEntry = {
  url: string;
  method: string | null;
  inline?: Record<string, unknown>;
};

export type WellKnownRejectReason = "userinfo" | "port" | "fragment" | "scheme" | "host" | "unparseable";

export type SellerWellKnownFetchResult = CatalogFetchResult & {
  incompleteHosts: string[];
  hostComplete: Record<string, boolean>;
  rejectedByReason: Partial<Record<WellKnownRejectReason, number>>;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function rawResourceUrl(raw: unknown): string | null {
  if (typeof raw === "string") return raw;
  const rec = asRecord(raw);
  const resource = rec?.resource;
  if (typeof resource === "string") return resource;
  const nested = asRecord(resource)?.url;
  return typeof nested === "string" ? nested : null;
}

function authorityOf(raw: string): string | null {
  const scheme = raw.indexOf("://");
  if (scheme < 0) return null;
  const rest = raw.slice(scheme + 3);
  return rest.split(/[/?#]/)[0] ?? null;
}

function explicitPortInRaw(raw: string): boolean {
  const authority = authorityOf(raw);
  if (!authority) return false;
  const hostport = authority.includes("@") ? authority.slice(authority.lastIndexOf("@") + 1) : authority;
  if (hostport.startsWith("[")) return /\]:\d+$/.test(hostport);
  return /:\d+$/.test(hostport);
}

function rejectReason(host: string, raw: string): WellKnownRejectReason | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "unparseable";
  }
  if (u.username !== "" || u.password !== "" || (authorityOf(raw) ?? "").includes("@")) return "userinfo";
  if (explicitPortInRaw(raw)) return "port";
  if (raw.includes("#") || u.hash !== "") return "fragment";
  if (u.protocol !== "https:") return "scheme";
  if (u.hostname.toLowerCase() !== host.toLowerCase()) return "host";
  return null;
}

function declaredMethod(raw: unknown): string | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const top = typeof rec.method === "string" ? rec.method.toUpperCase() : null;
  if (top === "GET" || top === "POST" || top === "HEAD" || top === "DELETE") return top;
  const bazaar = asRecord(asRecord(rec.extensions)?.bazaar);
  const input = asRecord(asRecord(bazaar?.info)?.input);
  const fromBazaar = typeof input?.method === "string" ? input.method.toUpperCase() : null;
  if (fromBazaar === "GET" || fromBazaar === "POST" || fromBazaar === "HEAD" || fromBazaar === "DELETE") return fromBazaar;
  return null;
}

function bump(counts: Partial<Record<WellKnownRejectReason, number>>, reason: WellKnownRejectReason): void {
  counts[reason] = (counts[reason] ?? 0) + 1;
}

/** /.well-known/x402 の resources を、書き換えずに検査して返す。不正な 1 件は捨てて理由を数える。 */
export function wellKnownResourceEntries(
  host: string,
  body: unknown,
  rejectedByReason: Partial<Record<WellKnownRejectReason, number>> = {},
): WellKnownResourceEntry[] {
  const list = asRecord(body)?.resources;
  if (!Array.isArray(list)) return [];
  const out: WellKnownResourceEntry[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const url = rawResourceUrl(raw);
    if (!url) {
      bump(rejectedByReason, "unparseable");
      continue;
    }
    const reason = rejectReason(host, url);
    if (reason) {
      bump(rejectedByReason, reason);
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    const rec = asRecord(raw);
    const inline = rec && Array.isArray(rec.accepts) && rec.accepts.length > 0 ? rec : undefined;
    out.push({ url, method: declaredMethod(raw), ...(inline ? { inline } : {}) });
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

type HostBudget = { requests: number; maxRequests: number; deadlineAt: number };

async function timed(fetchImpl: FetchImpl, url: string, budget: HostBudget, init?: RequestInit): Promise<Response> {
  if (budget.requests >= budget.maxRequests) throw new Error("request_cap");
  const remain = budget.deadlineAt - Date.now();
  if (remain <= 0) throw new Error("host_deadline");
  budget.requests += 1;
  const ms = Math.min(TIMEOUT_MS, remain);
  // 2026-12-12 監査 F-04: リダイレクトは safeFetch が各段で公開アドレスかを確かめて追う。
  const pending = fetchImpl(url, { ...init, signal: AbortSignal.timeout(ms) });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<Response>((_, reject) => {
        timer = setTimeout(() => reject(new Error("host_deadline")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** method が分かる行は未払いを 1 回。分からない行は GET のあと、402 でなければ POST（Aigora の既存の取り方）。 */
export async function probe402(fetchImpl: FetchImpl, url: string, budget?: HostBudget, method?: string | null): Promise<Record<string, unknown> | null> {
  const hostBudget = budget ?? { requests: 0, maxRequests: 4, deadlineAt: Date.now() + TIMEOUT_MS * 2 };
  if (method === "GET" || method === "HEAD" || method === "DELETE") {
    return paymentRequiredOf(await timed(fetchImpl, url, hostBudget, { method }));
  }
  if (method === "POST") {
    return paymentRequiredOf(
      await timed(fetchImpl, url, hostBudget, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
    );
  }
  const get = await timed(fetchImpl, url, hostBudget, { method: "GET" });
  const fromGet = await paymentRequiredOf(get);
  if (fromGet) return fromGet;
  const post = await timed(fetchImpl, url, hostBudget, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  return paymentRequiredOf(post);
}

function itemFromBody(url: string, body: Record<string, unknown>, declared: boolean): ParsedCatalogItem {
  const item = catalogItemFrom402(url, { ...body, resource: url });
  return declared ? { ...item, acceptsDeclared: true } : item;
}

function isSellerWellKnownFetchResult(
  result: SellerWellKnownFetchResult | CatalogFetchResult,
): result is SellerWellKnownFetchResult {
  return Array.isArray((result as SellerWellKnownFetchResult).incompleteHosts)
    && typeof (result as SellerWellKnownFetchResult).hostComplete === "object"
    && (result as SellerWellKnownFetchResult).hostComplete !== null;
}

function hostOfResourceKey(resourceKey: string): string {
  const slash = resourceKey.indexOf("/");
  const hostport = slash >= 0 ? resourceKey.slice(0, slash) : resourceKey;
  const colon = hostport.indexOf(":");
  return (colon >= 0 ? hostport.slice(0, colon) : hostport).toLowerCase();
}

export async function fetchSellerWellKnown(
  options: {
    fetchImpl?: FetchImpl;
    hosts?: readonly string[];
    hostDeadlineMs?: number;
    maxRequestsPerHost?: number;
  } = {},
): Promise<SellerWellKnownFetchResult> {
  const fetchImpl: FetchImpl = options.fetchImpl ?? ((u, i) => safeFetch(u, i, { httpsOnly: true, crossOriginBody: "refuse" }));
  const hosts = options.hosts ?? SELLER_WELL_KNOWN_HOSTS;
  const hostDeadlineMs = options.hostDeadlineMs ?? SELLER_WELL_KNOWN_HOST_DEADLINE_MS;
  const maxRequestsPerHost = options.maxRequestsPerHost ?? 1 + SELLER_WELL_KNOWN_MAX_RESOURCES_PER_HOST * 2;
  const items: ParsedCatalogItem[] = [];
  const incompleteHosts: string[] = [];
  const hostComplete: Record<string, boolean> = {};
  const rejectedByReason: Partial<Record<WellKnownRejectReason, number>> = {};
  let totalCount = 0;
  let fetchedCount = 0;
  let lastPageError: string | undefined;

  for (const host of hosts) {
    const budget: HostBudget = { requests: 0, maxRequests: maxRequestsPerHost, deadlineAt: Date.now() + hostDeadlineMs };
    let hostOk = true;
    let entries: WellKnownResourceEntry[] = [];
    try {
      const res = await timed(fetchImpl, `https://${host}/.well-known/x402`, budget);
      if (!res.ok) {
        lastPageError = String(res.status);
        hostOk = false;
        totalCount += 1;
      } else {
        const rejectedBefore = { ...rejectedByReason };
        entries = wellKnownResourceEntries(host, await res.json(), rejectedByReason);
        const rejectedNow = (Object.keys(rejectedByReason) as WellKnownRejectReason[]).some(
          (k) => (rejectedByReason[k] ?? 0) > (rejectedBefore[k] ?? 0),
        );
        if (rejectedNow) {
          logServerErrorSafe(
            "observatory.seller-well-known.rejected",
            new Error(
              `host=${host} userinfo=${rejectedByReason.userinfo ?? 0} port=${rejectedByReason.port ?? 0} fragment=${rejectedByReason.fragment ?? 0} scheme=${rejectedByReason.scheme ?? 0} host_mismatch=${rejectedByReason.host ?? 0} unparseable=${rejectedByReason.unparseable ?? 0}`,
            ),
          );
        }
      }
    } catch (error) {
      lastPageError = error instanceof Error && error.message === "request_cap" ? "request_cap" : "network_or_timeout";
      hostOk = false;
      totalCount += 1;
    }

    if (hostOk) {
      totalCount += entries.length;
      for (const entry of entries) {
        try {
          const live = await probe402(fetchImpl, entry.url, budget, entry.method);
          if (live) {
            const item = itemFromBody(entry.url, live, false);
            fetchedCount += 1;
            if (item.resourceKey && !items.some((i) => i.resourceKey === item.resourceKey)) items.push(item);
            continue;
          }
          if (entry.inline) {
            const item = itemFromBody(entry.url, { ...entry.inline, resource: entry.url }, true);
            fetchedCount += 1;
            if (item.resourceKey && !items.some((i) => i.resourceKey === item.resourceKey)) items.push(item);
            continue;
          }
          lastPageError = "not_402";
          hostOk = false;
        } catch (error) {
          lastPageError = error instanceof Error && (error.message === "request_cap" || error.message === "host_deadline")
            ? error.message
            : "network_or_timeout";
          hostOk = false;
        }
      }
    }

    hostComplete[host] = hostOk;
    if (!hostOk) incompleteHosts.push(host);
  }

  const complete = incompleteHosts.length === 0 && fetchedCount >= totalCount;
  return {
    items,
    totalCount,
    fetchedCount,
    complete,
    incompleteHosts,
    hostComplete,
    rejectedByReason,
    ...(complete ? {} : { stoppedBecause: "page_failed" as const, lastPageError }),
  };
}

async function retainKeysForHosts(hosts: readonly string[]): Promise<string[]> {
  if (hosts.length === 0) return [];
  const db = getDb();
  if (!db) return [];
  const rows = await db
    .select({ resourceKey: x402Endpoints.resourceKey })
    .from(x402Endpoints)
    .where(and(eq(x402Endpoints.source, SELLER_WELL_KNOWN_SOURCE), eq(x402Endpoints.status, "active")));
  const wanted = new Set(hosts.map((h) => h.toLowerCase()));
  return rows.map((r) => r.resourceKey).filter((key) => wanted.has(hostOfResourceKey(key)));
}

/** 本番配線: 売り手の /.well-known/x402 → x402_endpoints（source = seller_well_known）。 */
export async function syncSellerWellKnown(
  options: {
    fetchResult?: SellerWellKnownFetchResult | CatalogFetchResult;
    today?: string;
    hosts?: readonly string[];
    fetchImpl?: FetchImpl;
    hostDeadlineMs?: number;
    maxRequestsPerHost?: number;
  } = {},
): Promise<SyncSummary> {
  const fetched =
    options.fetchResult ??
    (await fetchSellerWellKnown({
      hosts: options.hosts,
      fetchImpl: options.fetchImpl,
      hostDeadlineMs: options.hostDeadlineMs,
      maxRequestsPerHost: options.maxRequestsPerHost,
    }));
  const split = isSellerWellKnownFetchResult(fetched) ? fetched : null;
  const incompleteHosts = split ? split.incompleteHosts : fetched.complete ? [] : [...(options.hosts ?? SELLER_WELL_KNOWN_HOSTS)];
  const retainKeys = await retainKeysForHosts(incompleteHosts);
  const anyHostComplete = split ? Object.values(split.hostComplete).some(Boolean) : fetched.complete;
  const fetchResult: CatalogFetchResult = {
    items: fetched.items,
    totalCount: fetched.totalCount,
    fetchedCount: fetched.fetchedCount,
    complete: incompleteHosts.length === 0 ? fetched.complete : anyHostComplete,
    retainKeys,
    ...(fetched.complete ? {} : { stoppedBecause: fetched.stoppedBecause, lastPageError: fetched.lastPageError }),
  };
  return syncCatalog({ fetchResult, today: options.today, source: SELLER_WELL_KNOWN_SOURCE });
}
