// ============================================================
// vet402 Observatory L0 — Usebuy gateway catalog（2026-12-19）。
//
// gateway.usebuy.ai は公開の /v1/catalog（capabilities[]・available フラグ）で
// 提供中の有料 URL を示す。Celo facilitator の掲示板や 402 Index は更新が遅れ、
// 売り手が止めた口（404）が別の source の active 行として残り得る。
//
//   GET https://gateway.usebuy.ai/v1/catalog → x402_endpoints（source = usebuy_catalog）
//
// 完全な取得のあと、gateway.usebuy.ai 上で売り手の一覧に無い active 行は
// operator を除き閉じる（同じ URL・method の重複 source を resolve で拾わないため）。
// /v1/catalog は 1 レスポンス＝全量の前提。payment+capabilities が揃い 1 件以上パースできたときだけ
// complete とし、失敗・空・形欠けは syncCatalog と reconcile の両方で delist しない（MPP と同型）。
// cron は足さない。/api/cron/catalog-sync-aux（01:30 UTC）が 402 Index の後に呼ぶ。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  isImportableResourceUrl,
  normalizeResourceKey,
  type CatalogFetchResult,
  type ParsedCatalogItem,
} from "./catalog-source";
import { syncCatalog, type SyncSummary } from "./catalog-sync";
import { readExternalJson, EXTERNAL_CATALOG_PAGE_MAX_BYTES } from "@/lib/net/read-external-response";
import { isMainnet } from "./chains";
import { x402DelistingEvents } from "@/lib/db/schema";
import { recordVerdictChangeOnCatalogStatus } from "./probe-transition";
import { OPERATOR_SOURCE } from "./operator-listings";
import { safeFetch } from "@/lib/net/safe-fetch";
import { USEBUY_CATALOG_PUBLIC_URL, USEBUY_CATALOG_SOURCE } from "./listing-sources";

export { USEBUY_CATALOG_SOURCE, USEBUY_CATALOG_PUBLIC_URL };

export const USEBUY_GATEWAY_HOST = "gateway.usebuy.ai";

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

const TIMEOUT_MS = 20_000;
const AMOUNT = /^[1-9][0-9]{0,29}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type Db = NonNullable<ReturnType<typeof getDb>>;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

type UsebuyPaymentBlock = {
  payTo?: string;
  chainId?: number;
  network?: string;
  scheme?: string;
  tokens?: { asset?: string; symbol?: string }[];
};

function paymentNetworkCaip(block: UsebuyPaymentBlock): string | null {
  if (block.chainId === 42220) return "eip155:42220";
  if (block.chainId === 8453) return "eip155:8453";
  const net = typeof block.network === "string" ? block.network.toLowerCase() : "";
  if (net === "celo") return "eip155:42220";
  if (net === "base") return "eip155:8453";
  return null;
}

type UsebuyCapability = {
  id?: string;
  available?: boolean;
  method?: string;
  url?: string;
  title?: string | null;
  description?: string | null;
  price?: { atomic?: string; usd?: string };
  /** 量や時間で値段が変わる口。price が無く、選べる値段だけが並ぶ。 */
  priceOptions?: { atomic?: string }[] | null;
};

/** 出品の値段。price が無い口は、選べる値段のうち一番安い物（何も選ばない時の 402 が名乗る額）。 */
function capabilityAmount(cap: UsebuyCapability): string | null {
  const single = typeof cap.price?.atomic === "string" ? cap.price.atomic : "";
  if (AMOUNT.test(single)) return single;
  if (!Array.isArray(cap.priceOptions)) return null;
  const amounts = cap.priceOptions
    .map((option) => (typeof option?.atomic === "string" ? option.atomic : ""))
    .filter((atomic) => AMOUNT.test(atomic));
  if (amounts.length === 0) return null;
  return amounts.reduce((low, atomic) => (BigInt(atomic) < BigInt(low) ? atomic : low));
}

function parseCapability(cap: UsebuyCapability, payment: UsebuyPaymentBlock): ParsedCatalogItem | null {
  if (cap.available !== true) return null;
  const resourceUrl = typeof cap.url === "string" ? cap.url.trim() : "";
  if (!isImportableResourceUrl(resourceUrl) || !resourceUrl.toLowerCase().startsWith("https://")) return null;
  let host: string;
  try {
    host = new URL(resourceUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host !== USEBUY_GATEWAY_HOST) return null;
  const rawMethod = typeof cap.method === "string" ? cap.method.toUpperCase() : "";
  if (rawMethod !== "GET" && rawMethod !== "POST") return null;
  const network = paymentNetworkCaip(payment);
  if (!network || !isMainnet(network)) return null;
  const payTo = typeof payment.payTo === "string" ? payment.payTo.toLowerCase() : "";
  if (!EVM_ADDRESS.test(payTo)) return null;
  const asset = payment.tokens?.find((t) => typeof t?.asset === "string" && EVM_ADDRESS.test(t.asset))?.asset;
  if (!asset || !EVM_ADDRESS.test(asset)) return null;
  const amount = capabilityAmount(cap);
  if (!amount) return null;
  const scheme = typeof payment.scheme === "string" && payment.scheme !== "" ? payment.scheme : "exact";
  const accept = {
    scheme,
    network,
    amount,
    asset,
    payTo,
    maxTimeoutSeconds: 300,
    extra: { name: "USDC", version: "2" },
  };
  const description =
    typeof cap.description === "string" && cap.description.trim() !== ""
      ? cap.description.trim().slice(0, 4000)
      : typeof cap.title === "string"
        ? cap.title.trim().slice(0, 4000)
        : null;
  return {
    resourceKey: normalizeResourceKey(resourceUrl),
    resourceUrl,
    method: rawMethod,
    network,
    payTo,
    priceAmount: amount,
    priceAsset: asset,
    description,
    declaredSchema: null,
    declaredInput: null,
    qualityCalls30d: null,
    qualityPayers30d: null,
    qualityLastCalledAt: null,
    bazaarCurated: null,
    rawAccepts: [accept],
  };
}

/** 公開 catalog JSON から upsert 用の行を作る（available=true・gateway ホストのみ）。 */
export function parseUsebuyCatalogCapabilities(body: unknown): ParsedCatalogItem[] {
  const root = asRecord(body);
  const payment = asRecord(root?.payment) as UsebuyPaymentBlock | null;
  if (!payment) return [];
  const caps = root?.capabilities;
  if (!Array.isArray(caps)) return [];
  const seen = new Set<string>();
  const out: ParsedCatalogItem[] = [];
  for (const raw of caps) {
    const item = asRecord(raw) ? parseCapability(raw as UsebuyCapability, payment) : null;
    if (!item) continue;
    if (seen.has(item.resourceKey)) continue;
    seen.add(item.resourceKey);
    out.push(item);
  }
  return out.sort((a, b) => a.resourceKey.localeCompare(b.resourceKey));
}

/**
 * 売り手が available と書いた gateway の URL 全部の鍵。値段などが読めずに取り込めない口も入る。
 * 閉じる判断はこの集合で行う（読めない口を「売り手が載せていない」と扱わない。2026-12-26）。
 */
export function usebuyAvailableKeys(body: unknown): string[] {
  const caps = asRecord(body)?.capabilities;
  if (!Array.isArray(caps)) return [];
  const keys = new Set<string>();
  for (const raw of caps) {
    const cap = asRecord(raw);
    if (cap?.available !== true || typeof cap.url !== "string") continue;
    const url = cap.url.trim();
    if (!isImportableResourceUrl(url)) continue;
    if (new URL(url).hostname.toLowerCase() !== USEBUY_GATEWAY_HOST) continue;
    keys.add(normalizeResourceKey(url));
  }
  return [...keys].sort();
}

/** payment と capabilities[] が揃っているか。欠けた 200 は「完全な一覧」と見なさない。 */
export function usebuyCatalogDocumentIsWellFormed(body: unknown): boolean {
  const root = asRecord(body);
  if (!root) return false;
  if (!asRecord(root.payment)) return false;
  return Array.isArray(root.capabilities);
}

/** パース済み本文から CatalogFetchResult を作る（fetch のモック・単体テスト用）。 */
export function finishUsebuyCatalogFetch(body: unknown): CatalogFetchResult {
  if (!usebuyCatalogDocumentIsWellFormed(body)) {
    return {
      items: [],
      totalCount: 0,
      fetchedCount: 0,
      complete: false,
      stoppedBecause: "page_shape",
    };
  }
  const items = parseUsebuyCatalogCapabilities(body);
  const n = items.length;
  // MPP directory と同じ: 0 件は delist 判定に使わない（空応答・厳しすぎるパースの両方）。
  if (n === 0) {
    return { items, totalCount: 0, fetchedCount: 0, complete: false, stoppedBecause: "page_shape" };
  }
  return { items, totalCount: n, fetchedCount: n, complete: true, retainKeys: usebuyAvailableKeys(body) };
}

export async function fetchUsebuyCatalog(
  options: { fetchImpl?: FetchImpl; catalogUrl?: string } = {},
): Promise<CatalogFetchResult> {
  const fetchImpl: FetchImpl =
    options.fetchImpl ?? ((u, i) => safeFetch(u, i, { httpsOnly: true, crossOriginBody: "refuse" }));
  const url = options.catalogUrl ?? USEBUY_CATALOG_PUBLIC_URL;
  let body: unknown;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      return {
        items: [],
        totalCount: 0,
        fetchedCount: 0,
        complete: false,
        stoppedBecause: "page_failed",
        lastPageError: String(res.status),
      };
    }
    const parsed = await readExternalJson(res, EXTERNAL_CATALOG_PAGE_MAX_BYTES);
    if (!parsed.ok) {
      return {
        items: [],
        totalCount: 0,
        fetchedCount: 0,
        complete: false,
        stoppedBecause: "page_failed",
        lastPageError: parsed.reason === "too_large" ? "body_too_large" : "unreadable_body",
      };
    }
    body = parsed.value;
  } catch {
    return {
      items: [],
      totalCount: 0,
      fetchedCount: 0,
      complete: false,
      stoppedBecause: "page_failed",
      lastPageError: "network_or_timeout",
    };
  }
  return finishUsebuyCatalogFetch(body);
}

export type UsebuySyncSummary = SyncSummary & { ghostDelisted: number };

/**
 * 売り手の完全な一覧に無い gateway.usebuy.ai の active 行を閉じる（operator は別管理）。
 * syncCatalog の delist 規則と同じく event と verdict 遷移を記録する。
 */
export async function reconcileGatewayUsebuyGhostListings(
  db: Db,
  listedKeys: ReadonlySet<string>,
  today: string,
): Promise<number> {
  if (listedKeys.size === 0) return 0;
  const keyList = [...listedKeys];
  const flippedRaw = await db.execute(sql`
    UPDATE x402_endpoints
    SET status = 'delisted', delisted_at = now()
    WHERE status = 'active'
      AND source <> ${OPERATOR_SOURCE}
      AND resource_key LIKE ${`${USEBUY_GATEWAY_HOST}/%`}
      AND NOT (resource_key IN (SELECT jsonb_array_elements_text(${JSON.stringify(keyList)}::jsonb)))
    RETURNING id, resource_key, source
  `);
  const flipped = (Array.isArray(flippedRaw) ? flippedRaw : ((flippedRaw as { rows?: unknown[] }).rows ?? [])) as {
    id: string;
    resource_key: string;
    source: string;
  }[];
  if (flipped.length === 0) return 0;
  const eventRows = flipped.map((row) => ({
    endpointId: row.id,
    eventType: "delisted" as const,
    detectedOn: today,
    prevValue: { status: "active", reconcile: "usebuy_gateway_catalog" },
    newValue: { status: "delisted" },
  }));
  await db.insert(x402DelistingEvents).values(
    eventRows.map((row) => ({
      endpointId: row.endpointId,
      eventType: row.eventType,
      detectedOn: row.detectedOn,
      prevValue: row.prevValue,
      newValue: row.newValue,
    })),
  );
  for (const row of flipped) {
    await recordVerdictChangeOnCatalogStatus(db, row.id, "active", "delisted", today);
  }
  return flipped.length;
}

/** 本番配線: Usebuy gateway catalog → x402_endpoints と幽霊行の reconcile。 */
export async function syncUsebuyCatalog(
  options: { fetchResult?: CatalogFetchResult; today?: string } = {},
): Promise<UsebuySyncSummary> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  const today = options.today ?? todayUtc();
  const fetchResult = options.fetchResult ?? (await fetchUsebuyCatalog());
  const summary = await syncCatalog({ fetchResult, today, source: USEBUY_CATALOG_SOURCE });
  let ghostDelisted = 0;
  if (fetchResult.complete) {
    const keys = new Set([...fetchResult.items.map((i) => i.resourceKey), ...(fetchResult.retainKeys ?? [])]);
    ghostDelisted = await reconcileGatewayUsebuyGhostListings(db, keys, today);
  }
  return { ...summary, ghostDelisted };
}