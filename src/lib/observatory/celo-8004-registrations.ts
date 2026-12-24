// ============================================================
// vet402 Observatory L0 — ERC-8004 登録から手で確かめた Celo x402 売り手（2026-12-24）。
//
// facilitator の掲示板や /.well-known に載らない売り手のうち、登録と未払い 402 で
// Celo（eip155:42220）の受け口がある URL だけをコードに持つ。登録をその場で読む仕組みは作らない。
// 同期時に各 URL を未払いで 1 回ずつ叩き、402 から payTo・額・network を読む。
//
//   手書きの一覧 → 402 プローブ → x402_endpoints（source = celo_8004_registration）
//
// 自動の L1 と自動の測り直しの候補からは外す（seller-retest-requests.ts）。
// 買うのは seller-retest-requests.ts に人が書いた依頼だけ。
// cron は足さない。/api/cron/catalog-sync-aux が Rail402 の後に呼ぶ。
// ============================================================
import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { x402Endpoints } from "@/lib/db/schema";
import { safeFetch } from "@/lib/net/safe-fetch";
import { type CatalogFetchResult, type ParsedCatalogItem, isImportableResourceUrl, normalizeResourceKey } from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { canonicalNetworkId, isMainnet } from "./chains";
import {
  CELO_8004_REGISTRATION_PUBLIC_URL,
  CELO_8004_REGISTRATION_SOURCE,
} from "./listing-sources";
import { DELIVERY_LEDGER_ENDPOINT_SOURCE } from "./delivery-ledger-source";
import { EVM_LANE_ENDPOINT_SOURCE } from "./evm-lane-ingest";
import { KEETA_LANE_ENDPOINT_SOURCE } from "./keeta-lane-ingest";
import { SELLER_RETEST_REQUEST_SOURCE } from "./seller-retest-requests";
import {
  catalogItemFrom402,
  classifyHttpMethodIn402,
  httpMethodDeclaredIn402,
  paymentRequiredOf,
  probe402Outcome,
} from "./seller-well-known";

export { CELO_8004_REGISTRATION_SOURCE, CELO_8004_REGISTRATION_PUBLIC_URL };

const CELO_CAIP2 = "eip155:42220";
const TIMEOUT_MS = 20_000;

export type Celo8004RegistrationRow = {
  /** ERC-8004 登録番号（目次用。同期では読まない）。 */
  registrationId: number;
  url: string;
  /** 手で確かめた HTTP method。null の行は well-known と同じ GET→POST の規則で 1 回だけ試す。 */
  method: "GET" | "POST" | null;
};

/**
 * 手で確かめた一覧（2026-12-24）。登録をその場で読まない。
 * comprabtc の execute・hashproof の issueCredential は入れない。既に別の出どころにある URL も入れない。
 */
export const CELO_8004_REGISTRATIONS: readonly Celo8004RegistrationRow[] = [
  { registrationId: 9339, url: "https://ajo-ai-tan.vercel.app/api/invoke", method: "POST" },
  { registrationId: 9759, url: "https://a-identity.xyz/api/celo/tools/risk_check", method: "POST" },
  { registrationId: 9973, url: "https://anon.sterntalerapp.xyz/v1/index/report", method: "GET" },
  { registrationId: 9978, url: "https://vigia-celo.netlify.app/api/check", method: "GET" },
  { registrationId: 9992, url: "https://naira-rate-api.onrender.com/v1/rates", method: "GET" },
  { registrationId: 10034, url: "https://contest-radar-celo.vercel.app/api/scan", method: "GET" },
  { registrationId: 10044, url: "https://usemeet.website/x402/rates", method: "GET" },
  { registrationId: 10134, url: "https://hexbox-scout.hexboxtools.workers.dev/v1/brief/full", method: "GET" },
  { registrationId: 10154, url: "https://upswing-brlrail.upswing-labs.workers.dev/v1/x402/fx-quote", method: "GET" },
  { registrationId: 10214, url: "https://penny-celo-fx.netlify.app/api/quote", method: "GET" },
  { registrationId: 10286, url: "https://lapak-agent.pages.dev/caption-pack", method: "POST" },
];

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function acceptsCeloMainnet(body: Record<string, unknown>): boolean {
  const accepts = Array.isArray(body.accepts) ? body.accepts : [];
  return accepts.some((a) => {
    const rec = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>) : null;
    const net = typeof rec?.network === "string" ? canonicalNetworkId(rec.network) : "";
    return net === CELO_CAIP2 && isMainnet(net);
  });
}

/**
 * v1 の 402 を目録の読み取り（parseCatalogItem）が読む形にそろえる。
 * v1 は額を maxAmountRequired、network を "celo" と書く（Meet・Vigía の実物・2026-12-24）。parseCatalogItem は amount しか読まない。
 */
function withCanonicalAccepts(body: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.accepts)) return body;
  return {
    ...body,
    accepts: body.accepts.map((a) => {
      if (!a || typeof a !== "object" || Array.isArray(a)) return a;
      const rec = a as Record<string, unknown>;
      return {
        ...rec,
        ...(typeof rec.network === "string" ? { network: canonicalNetworkId(rec.network) } : {}),
        ...(rec.amount === undefined && typeof rec.maxAmountRequired === "string" ? { amount: rec.maxAmountRequired } : {}),
      };
    }),
  };
}

function itemFrom402Probe(url: string, body: Record<string, unknown>, probedMethod: "GET" | "POST"): ParsedCatalogItem | null {
  if (classifyHttpMethodIn402(body).kind === "rejected") return null;
  if (!acceptsCeloMainnet(body)) return null;
  const item = catalogItemFrom402(url, withCanonicalAccepts(body), probedMethod);
  if (!item) return null;
  const declared = httpMethodDeclaredIn402(body);
  const method = declared ?? item.method ?? probedMethod;
  if (method !== "GET" && method !== "POST") return null;
  if (!isImportableResourceUrl(url) || !url.toLowerCase().startsWith("https://")) return null;
  const network = canonicalNetworkId(item.network ?? "");
  if (!item.payTo || !item.priceAmount || !network || network !== CELO_CAIP2) return null;
  return {
    ...item,
    resourceKey: normalizeResourceKey(url),
    resourceUrl: url,
    method,
    network,
  };
}

export async function fetchCelo8004Registrations(
  options: {
    fetchImpl?: FetchImpl;
    rows?: readonly Celo8004RegistrationRow[];
  } = {},
): Promise<CatalogFetchResult & { skippedByReason: Partial<Record<string, number>> }> {
  const fetchImpl: FetchImpl =
    options.fetchImpl ?? ((u, i) => safeFetch(u, i, { httpsOnly: true, crossOriginBody: "refuse" }));
  const rows = options.rows ?? CELO_8004_REGISTRATIONS;
  const items: ParsedCatalogItem[] = [];
  const skippedByReason: Partial<Record<string, number>> = {};
  const bump = (k: string) => {
    skippedByReason[k] = (skippedByReason[k] ?? 0) + 1;
  };
  let fetchedCount = 0;
  let hostOk = true;

  for (const row of rows) {
    if (!isImportableResourceUrl(row.url) || !row.url.toLowerCase().startsWith("https://")) {
      bump("url_rejected");
      hostOk = false;
      continue;
    }
    try {
      const outcome = await probe402Outcome(fetchImpl, row.url, {
        requests: 0,
        maxRequests: 4,
        deadlineAt: Date.now() + TIMEOUT_MS,
      }, row.method);
      if (outcome.kind !== "paid") {
        bump(outcome.kind === "fail" ? "probe_failed" : "not_402");
        hostOk = false;
        continue;
      }
      if (classifyHttpMethodIn402(outcome.body).kind === "rejected") {
        bump("method_rejected");
        continue;
      }
      const item = itemFrom402Probe(row.url, outcome.body, outcome.probedMethod);
      if (!item) {
        bump("no_celo_accept");
        hostOk = false;
        continue;
      }
      fetchedCount += 1;
      if (!items.some((i) => i.resourceKey === item.resourceKey)) items.push(item);
    } catch {
      bump("network_or_timeout");
      hostOk = false;
    }
  }

  const totalCount = rows.length;
  const complete = rows.length > 0 && hostOk && fetchedCount === totalCount;
  return {
    items,
    totalCount,
    fetchedCount,
    complete,
    skippedByReason,
    ...(complete ? {} : { stoppedBecause: "page_failed" as const, lastPageError: "incomplete_probes" }),
  };
}

/** 別の出どころに載っているキーは新規に入れない（status 問わず。自分の celo 行だけ更新する）。 */
export async function filterCelo8004AlreadyListed(items: readonly ParsedCatalogItem[]): Promise<ParsedCatalogItem[]> {
  const db = getDb();
  if (!db || items.length === 0) return [...items];
  const keys = [...new Set(items.map((i) => i.resourceKey))];
  const rows = await db
    .select({ resourceKey: x402Endpoints.resourceKey, source: x402Endpoints.source })
    .from(x402Endpoints)
    .where(inArray(x402Endpoints.resourceKey, keys));
  const own = new Set(rows.filter((r) => r.source === CELO_8004_REGISTRATION_SOURCE).map((r) => r.resourceKey));
  const overlapIgnored = new Set<string>([
    SELLER_RETEST_REQUEST_SOURCE,
    EVM_LANE_ENDPOINT_SOURCE,
    KEETA_LANE_ENDPOINT_SOURCE,
    DELIVERY_LEDGER_ENDPOINT_SOURCE,
  ]);
  const blocked = new Set(
    rows
      .filter((r) => r.source !== CELO_8004_REGISTRATION_SOURCE && !overlapIgnored.has(r.source))
      .map((r) => r.resourceKey),
  );
  return items.filter((item) => own.has(item.resourceKey) || !blocked.has(item.resourceKey));
}

export async function syncCelo8004Registrations(
  options: {
    fetchResult?: CatalogFetchResult;
    today?: string;
    fetchImpl?: FetchImpl;
    rows?: readonly Celo8004RegistrationRow[];
  } = {},
): Promise<SyncSummary> {
  const fetched = options.fetchResult ?? (await fetchCelo8004Registrations({ fetchImpl: options.fetchImpl, rows: options.rows }));
  const filteredItems = await filterCelo8004AlreadyListed(fetched.items);
  return syncCatalog({ fetchResult: { ...fetched, items: filteredItems }, today: options.today, source: CELO_8004_REGISTRATION_SOURCE });
}

/** 単体試験用: 402 本文だけから載せる method を読む。 */
export { httpMethodDeclaredIn402, paymentRequiredOf };