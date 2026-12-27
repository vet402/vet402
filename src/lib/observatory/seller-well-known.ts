// ============================================================
// vet402 Observatory L0 — 売り手が自分で出す /.well-known/x402 の取り込み（2026-12-10）。
//
// facilitator の掲示板に載らない売り手でも、自分のホストの /.well-known/x402 に有料の URL を並べている
// ことがある。2026-12-10 実測: agents.aigora.org（Celo のエージェント市場）は 6 件を並べ、各 URL は
// POST で 402 を返し、PAYMENT-REQUIRED に accepts と extensions.bazaar（method）を持つ。
//
//   sellerWellKnownPublicUrl(host)（aemb.pro は /.well-known/x402.json、ほかは /.well-known/x402） → resources[] → 各 URL の 402 → x402_endpoints（source = seller_well_known）
//
// 読むホストは SELLER_WELL_KNOWN_HOSTS に手で足す。同期の前に、別の出どころに載っている active 行が
// あれば新規の二重出品は入れない（自分の seller_well_known 行が既にあるキーは更新する）。
// ホストの完全さは1つの真偽値。manifest が 200、resources が空でない配列、捨てた項目が 0、
// 要求数と時間の上限に当たらず、全項目が 402 の回だけ、そのホストの manifest から消えた行を閉じる。
// 1つでも欠ければ、そのホストの既存 active 行は全部残す。402 の取り込みと更新は、完全でないホストでも行う。
// 別ホストの不完全さは、完全なホストの閉じ方に影響しない。
// method の宣言が無い項目は、GET が 402 でなければ（500 台でも）空の JSON の POST を試す。GET が例外や時間切れのときは POST を試さない。
// 40時間前の cdp_bazaar が残るキーは行が2本になる。これは仕様で、L1 は 36時間見えていない cdp_bazaar を買わないので買いは1回。
// ============================================================
import { timeoutSignal } from "@/lib/util/timeout-signal";
import {
  parseCatalogItem,
  CATALOG_SOURCE,
  type CatalogFetchResult,
  type ParsedCatalogItem,
} from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { SELLER_WELL_KNOWN_SOURCE, SELLER_WELL_KNOWN_HOSTS, sellerWellKnownPublicUrl } from "./listing-sources";
import { CDP_BAZAAR_L1_FRESH_HOURS } from "./l1-runner";
import { SELLER_RETEST_REQUEST_SOURCE } from "./seller-retest-requests";
import { safeFetch } from "@/lib/net/safe-fetch";
import {
  cancelResponseBody,
  readExternalJson,
  EXTERNAL_SELLER_402_MAX_BYTES,
  EXTERNAL_WELL_KNOWN_MANIFEST_MAX_BYTES,
} from "@/lib/net/read-external-response";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export { SELLER_WELL_KNOWN_SOURCE, SELLER_WELL_KNOWN_HOSTS };

export const SELLER_WELL_KNOWN_MAX_RESOURCES_PER_HOST = 50;
export const SELLER_WELL_KNOWN_HOST_DEADLINE_MS = 60_000;
const TIMEOUT_MS = 8_000;

const DUPLICATE_EXCLUDED_SOURCES = [SELLER_WELL_KNOWN_SOURCE, SELLER_RETEST_REQUEST_SOURCE] as const;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export type WellKnownResourceEntry = {
  url: string;
  method: string | null;
};

export type WellKnownRejectReason =
  | "userinfo"
  | "port"
  | "fragment"
  | "scheme"
  | "host"
  | "unparseable"
  | "method"
  | "method_rejected";

export type SellerWellKnownFetchResult = CatalogFetchResult & {
  incompleteHosts: string[];
  /** ホストごとに1つ。偽なら、そのホストの既存 active 行は全部残す。 */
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
  if (typeof nested === "string") return nested;
  const url = rec?.url;
  return typeof url === "string" ? url : null;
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

function canonicalHttpsUrl(host: string, raw: string): string {
  const u = new URL(raw);
  if (u.hostname.toLowerCase() !== host.toLowerCase()) return u.toString();
  return u.toString();
}

function explicitDeclaredMethod(raw: unknown): string | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const top = typeof rec.method === "string" ? rec.method.toUpperCase() : null;
  if (top) return top;
  const bazaar = asRecord(asRecord(rec.extensions)?.bazaar);
  const input = asRecord(asRecord(bazaar?.info)?.input);
  const fromBazaar = typeof input?.method === "string" ? input.method.toUpperCase() : null;
  return fromBazaar;
}

/** 未払いは GET と POST だけ。それ以外が宣言されていれば捨てる対象と同じ。 */
function declaredMethod(raw: unknown): "GET" | "POST" | null {
  const m = explicitDeclaredMethod(raw);
  if (m === "GET" || m === "POST") return m;
  return null;
}

function unsupportedDeclaredMethod(raw: unknown): boolean {
  const m = explicitDeclaredMethod(raw);
  return m !== null && m !== "GET" && m !== "POST";
}

function bump(counts: Partial<Record<WellKnownRejectReason, number>>, reason: WellKnownRejectReason): void {
  counts[reason] = (counts[reason] ?? 0) + 1;
}

/** /.well-known/x402 の resources を検査し、正規化した https URL だけ返す。 */
export function wellKnownResourceEntries(
  host: string,
  body: unknown,
  rejectedByReason: Partial<Record<WellKnownRejectReason, number>> = {},
  limits?: { truncated: boolean },
): WellKnownResourceEntry[] {
  const list = asRecord(body)?.resources;
  if (!Array.isArray(list)) return [];
  const out: WellKnownResourceEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (unsupportedDeclaredMethod(raw)) {
      bump(rejectedByReason, "method");
      continue;
    }
    const url = rawResourceUrl(raw);
    if (!url || url === "") {
      bump(rejectedByReason, "unparseable");
      continue;
    }
    const reason = rejectReason(host, url);
    if (reason) {
      bump(rejectedByReason, reason);
      continue;
    }
    const canonical = canonicalHttpsUrl(host, url);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push({ url: canonical, method: declaredMethod(raw) });
    if (out.length >= SELLER_WELL_KNOWN_MAX_RESOURCES_PER_HOST) {
      if (limits && i < list.length - 1) limits.truncated = true;
      break;
    }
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
    if (body) {
      await cancelResponseBody(res);
    }
  }
  if (!body) {
    const parsed = await readExternalJson(res, EXTERNAL_SELLER_402_MAX_BYTES);
    body = parsed.ok ? asRecord(parsed.value) : null;
  }
  if (!body || !Array.isArray(body.accepts) || body.accepts.length === 0) return null;
  return body;
}

/** 402 の resource URL が探した URL と同じホストか（ポート含む。既定 443/80 は URL の規則で消える）。http/https は別扱い。 */
export function resourceUrlSameHostAsProbed(probedUrl: string, resourceUrl: string): boolean {
  try {
    const a = new URL(probedUrl);
    const b = new URL(resourceUrl);
    return a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase();
  } catch {
    return false;
  }
}

export type HttpMethod402Class =
  | { kind: "absent" }
  | { kind: "declared"; method: "GET" | "POST" }
  | { kind: "rejected" };

/** 402 本文の method 宣言。GET/POST の完全一致だけ採る。無効な宣言は rejected（absent ではない）。 */
export function classifyHttpMethodIn402(body: Record<string, unknown>): HttpMethod402Class {
  const bazaar = asRecord(asRecord(body.extensions)?.bazaar);
  const input = asRecord(asRecord(bazaar?.info)?.input);
  const bazaarRaw = input?.method;

  let bazaarMethod: "GET" | "POST" | "invalid" | null = null;
  if (bazaarRaw !== undefined && bazaarRaw !== null) {
    if (typeof bazaarRaw !== "string") bazaarMethod = "invalid";
    else {
      const u = bazaarRaw.trim().toUpperCase();
      bazaarMethod = u === "GET" || u === "POST" ? u : "invalid";
    }
  }

  const toolRec = asRecord(body.tool);
  const toolRaw = toolRec?.method;
  let toolMethod: "GET" | "POST" | "invalid" | null = null;
  if (toolRaw !== undefined && toolRaw !== null) {
    if (typeof toolRaw !== "string") toolMethod = "invalid";
    else {
      const trimmed = toolRaw.trim();
      if (trimmed === "" || trimmed.length > 64) toolMethod = "invalid";
      else {
        const first = trimmed.split(/\s+/)[0]?.toUpperCase() ?? "";
        toolMethod = first === "GET" || first === "POST" ? first : "invalid";
      }
    }
  }

  if (bazaarMethod === "invalid" || toolMethod === "invalid") return { kind: "rejected" };
  if (bazaarMethod && toolMethod && bazaarMethod !== toolMethod) return { kind: "rejected" };
  if (bazaarMethod) return { kind: "declared", method: bazaarMethod };
  if (toolMethod) return { kind: "declared", method: toolMethod };
  return { kind: "absent" };
}

/** 402 の本文 → parseCatalogItem が読む形（resource は文字列）。無効な method 宣言のとき null。 */
export function catalogItemFrom402(
  url: string,
  body: Record<string, unknown>,
  probedMethod?: "GET" | "POST" | null,
): ParsedCatalogItem | null {
  const methodClass = classifyHttpMethodIn402(body);
  if (methodClass.kind === "rejected") return null;
  let resourceUrl = typeof body.resource === "string" ? body.resource : (asRecord(body.resource)?.url as string | undefined) ?? url;
  if (resourceUrl !== url && !resourceUrlSameHostAsProbed(url, resourceUrl)) resourceUrl = url;
  const item = parseCatalogItem({ ...body, resource: resourceUrl, x402Version: body.x402Version ?? 2 });
  const fromBody = methodClass.kind === "declared" ? methodClass.method : null;
  if (fromBody && (probedMethod === null || probedMethod === undefined || probedMethod !== fromBody || !item.method || item.method !== fromBody)) {
    return { ...item, method: fromBody };
  }
  return item;
}

type HostBudget = { requests: number; maxRequests: number; deadlineAt: number };

async function timed(fetchImpl: FetchImpl, url: string, budget: HostBudget, init?: RequestInit): Promise<Response> {
  if (budget.requests >= budget.maxRequests) throw new Error("request_cap");
  const remain = budget.deadlineAt - Date.now();
  if (remain <= 0) throw new Error("host_deadline");
  budget.requests += 1;
  const ms = Math.min(TIMEOUT_MS, remain);
  const pending = fetchImpl(url, { ...init, signal: timeoutSignal(ms) });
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
    pending.catch(() => {});
  }
}

type ProbeOutcome =
  | { kind: "paid"; body: Record<string, unknown>; probedMethod: "GET" | "POST" }
  | { kind: "skip" }
  | { kind: "fail" };

/** 402 本文の宣言（bazaar の method または tool.method の先頭語）。無効・不一致は null（absent と同じ戻り）。 */
export function httpMethodDeclaredIn402(body: Record<string, unknown>): "GET" | "POST" | null {
  const c = classifyHttpMethodIn402(body);
  return c.kind === "declared" ? c.method : null;
}

async function probeOne(
  fetchImpl: FetchImpl,
  url: string,
  budget: HostBudget,
  method: string,
  init?: RequestInit,
): Promise<ProbeOutcome> {
  const res = await timed(fetchImpl, url, budget, { method, ...init });
  if (res.status === 402) {
    const body = await paymentRequiredOf(res);
    if (body) return { kind: "paid", body, probedMethod: method === "POST" ? "POST" : "GET" };
  }
  if (res.status >= 500) return { kind: "fail" };
  return { kind: "skip" };
}

/** method が分かる行は未払いを 1 回。宣言が無い行は GET のあと、402 でなければ（500 台でも）POST。GET が例外や時間切れのときは POST しない。 */
export async function probe402(fetchImpl: FetchImpl, url: string, budget?: HostBudget, method?: string | null): Promise<Record<string, unknown> | null> {
  const outcome = await probe402Outcome(fetchImpl, url, budget, method);
  return outcome.kind === "paid" ? outcome.body : null;
}

export async function probe402Outcome(
  fetchImpl: FetchImpl,
  url: string,
  budget?: HostBudget,
  method?: string | null,
): Promise<ProbeOutcome> {
  const hostBudget = budget ?? { requests: 0, maxRequests: 4, deadlineAt: Date.now() + TIMEOUT_MS * 2 };
  const post = { headers: { "content-type": "application/json" }, body: "{}" };
  if (method === "GET") {
    return probeOne(fetchImpl, url, hostBudget, "GET");
  }
  if (method === "POST") {
    return probeOne(fetchImpl, url, hostBudget, "POST", post);
  }
  const get = await probeOne(fetchImpl, url, hostBudget, "GET");
  if (get.kind === "paid") return get;
  return probeOne(fetchImpl, url, hostBudget, "POST", post);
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
  if (hosts.length === 0) {
    return {
      items: [],
      totalCount: 0,
      fetchedCount: 0,
      complete: false,
      incompleteHosts: [],
      hostComplete: {},
      rejectedByReason: {},
      stoppedBecause: "page_failed",
      lastPageError: "no_hosts",
    };
  }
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
    let manifestRead = false;
    let entries: WellKnownResourceEntry[] = [];
    try {
      const res = await timed(fetchImpl, sellerWellKnownPublicUrl(host), budget);
      if (!res.ok) {
        lastPageError = String(res.status);
        hostOk = false;
        totalCount += 1;
      } else {
        const parsed = await readExternalJson(res, EXTERNAL_WELL_KNOWN_MANIFEST_MAX_BYTES);
        const body = parsed.ok ? parsed.value : null;
        // 読めなかった manifest は「resources が空」と同じく未完了。理由だけを分けて残す。
        if (!parsed.ok) lastPageError = parsed.reason === "too_large" ? "body_too_large" : "unreadable_body";
        const resourcesRaw = asRecord(body)?.resources;
        const resourcesNonEmpty = Array.isArray(resourcesRaw) && resourcesRaw.length > 0;
        const rejectedBefore = { ...rejectedByReason };
        const limits = { truncated: false };
        entries = wellKnownResourceEntries(host, body, rejectedByReason, limits);
        const rejectedNow = (Object.keys(rejectedByReason) as WellKnownRejectReason[]).some(
          (k) => (rejectedByReason[k] ?? 0) > (rejectedBefore[k] ?? 0),
        );
        if (rejectedNow) {
          logServerErrorSafe(
            "observatory.seller-well-known.rejected",
            new Error(
              `host=${host} userinfo=${rejectedByReason.userinfo ?? 0} port=${rejectedByReason.port ?? 0} fragment=${rejectedByReason.fragment ?? 0} scheme=${rejectedByReason.scheme ?? 0} host_mismatch=${rejectedByReason.host ?? 0} unparseable=${rejectedByReason.unparseable ?? 0} method=${rejectedByReason.method ?? 0}`,
            ),
          );
        }
        manifestRead = true;
        if (!resourcesNonEmpty || rejectedNow || limits.truncated) hostOk = false;
      }
    } catch (error) {
      entries = [];
      manifestRead = false;
      lastPageError = error instanceof Error && error.message === "request_cap" ? "request_cap" : "network_or_timeout";
      hostOk = false;
      totalCount += 1;
    }

    if (manifestRead) {
      totalCount += entries.length;
      for (const entry of entries) {
        try {
          const outcome = await probe402Outcome(fetchImpl, entry.url, budget, entry.method);
          if (outcome.kind === "paid") {
            const item = catalogItemFrom402(entry.url, outcome.body, outcome.probedMethod);
            if (!item) {
              bump(rejectedByReason, "method_rejected");
              hostOk = false;
              continue;
            }
            fetchedCount += 1;
            if (item.resourceKey && !items.some((i) => i.resourceKey === item.resourceKey)) items.push(item);
          } else {
            hostOk = false;
            if (outcome.kind === "fail") lastPageError = "probe_failed";
          }
        } catch (error) {
          hostOk = false;
          const msg = error instanceof Error ? error.message : "";
          if (msg === "request_cap" || msg === "host_deadline") {
            lastPageError = msg === "request_cap" ? "request_cap" : "network_or_timeout";
            break;
          }
          lastPageError = "network_or_timeout";
        }
      }
    }

    hostComplete[host] = hostOk;
    if (!hostOk) incompleteHosts.push(host);
  }

  const complete = hosts.length > 0 && incompleteHosts.length === 0;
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

function countsAsDuplicateListing(row: { source: string; lastSeenAt: Date | null }): boolean {
  if (row.source === CATALOG_SOURCE) {
    if (!row.lastSeenAt) return false;
    const freshMs = CDP_BAZAAR_L1_FRESH_HOURS * 60 * 60 * 1000;
    return row.lastSeenAt.getTime() > Date.now() - freshMs;
  }
  return true;
}

/** 別の出どころに載っている active 行がある新規キーは取り込まない（自分の行は更新する）。 */
export async function filterNewDuplicateListings(items: readonly ParsedCatalogItem[]): Promise<ParsedCatalogItem[]> {
  const db = getDb();
  if (!db || items.length === 0) return [...items];
  const keys = [...new Set(items.map((i) => i.resourceKey))];
  const rows = await db
    .select({
      resourceKey: x402Endpoints.resourceKey,
      source: x402Endpoints.source,
      lastSeenAt: x402Endpoints.lastSeenAt,
    })
    .from(x402Endpoints)
    .where(and(eq(x402Endpoints.status, "active"), inArray(x402Endpoints.resourceKey, keys)));

  const ownWellKnown = new Set(
    rows.filter((r) => r.source === SELLER_WELL_KNOWN_SOURCE).map((r) => r.resourceKey),
  );
  const blocked = new Set<string>();
  for (const row of rows) {
    if ((DUPLICATE_EXCLUDED_SOURCES as readonly string[]).includes(row.source)) continue;
    if (!countsAsDuplicateListing(row)) continue;
    blocked.add(row.resourceKey);
  }

  return items.filter((item) => ownWellKnown.has(item.resourceKey) || !blocked.has(item.resourceKey));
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
  const filteredItems = await filterNewDuplicateListings(fetched.items);
  const anyHostComplete = split ? Object.values(split.hostComplete).some(Boolean) : fetched.complete;
  const fetchResult: CatalogFetchResult = {
    items: filteredItems,
    totalCount: fetched.totalCount,
    fetchedCount: fetched.fetchedCount,
    complete: incompleteHosts.length === 0 ? fetched.complete : anyHostComplete,
    retainKeys,
    ...(fetched.complete ? {} : { stoppedBecause: fetched.stoppedBecause, lastPageError: fetched.lastPageError }),
  };
  return syncCatalog({ fetchResult, today: options.today, source: SELLER_WELL_KNOWN_SOURCE });
}