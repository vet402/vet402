// ============================================================
// 売り手の測り直しで、出品が宣言した例のクエリを付けた URL の購入を、元の出品の判定へ数えるか
// （2026-12-21）。旗 DECISION_RETEST_EXAMPLE_QUERY は既定 off。
// 比べるのは declared_input.queryParams に保存された見本の名前と値だけ。保存が無い・一致しないときは数えない。
// ============================================================
import { canonicalUrl } from "@/lib/ids/canonical";
import { declaredRequestUrlFromDoc } from "@/lib/observatory/declared-input-rules";

export const DECISION_RETEST_EXAMPLE_QUERY_FLAG = "DECISION_RETEST_EXAMPLE_QUERY";
export const SELLER_RETEST_REQUEST_SOURCE = "seller_retest_request";

export function retestExampleQueryEnabled(env: NodeJS.Dict<string> = process.env): boolean {
  return env[DECISION_RETEST_EXAMPLE_QUERY_FLAG]?.trim().toLowerCase() === "true";
}

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 保存された宣言の見本。比べられないときは null。 */
export function storedDeclaredQueryParams(declaredInput: unknown): Record<string, unknown> | null {
  const qp = rec(rec(declaredInput)?.queryParams);
  if (!qp || Object.keys(qp).length === 0) return null;
  return qp;
}

export type RetestExampleListing = {
  canonicalUrl: string;
  method: string | null;
  network: string | null;
  payTo: string | null;
  declaredInput: unknown;
};

export type RetestExampleCandidate = {
  source: string;
  canonicalUrl: string;
  method: string | null;
  network: string | null;
  payTo: string | null;
};

function samePayTo(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (/^0x/i.test(a) || /^0x/i.test(b)) return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function schemeHostPath(raw: string): { scheme: string; host: string; path: string } | null {
  const c = canonicalUrl(raw);
  if (!c) return null;
  try {
    const u = new URL(c.url);
    return { scheme: u.protocol, host: u.host, path: u.pathname };
  } catch {
    return null;
  }
}

function listingQueryContained(listingUrl: string, retestUrl: string): boolean {
  const listing = canonicalUrl(listingUrl);
  const retest = canonicalUrl(retestUrl);
  if (!listing || !retest) return false;
  let listed: URL;
  let requested: URL;
  try {
    listed = new URL(listing.url);
    requested = new URL(retest.url);
  } catch {
    return false;
  }
  for (const [name, value] of listed.searchParams) {
    if (requested.searchParams.get(name) !== value) return false;
  }
  return true;
}

/**
 * 依頼の行が、出品の宣言した例のクエリ付き URL か。
 * a source・method・network・pay_to・scheme/host/path
 * b 出品のクエリは依頼に全部含まれる
 * c 足し分が保存された宣言の名前と値に一致する
 */
export function retestExampleQueryMatches(listing: RetestExampleListing, retest: RetestExampleCandidate): boolean {
  if (retest.source !== SELLER_RETEST_REQUEST_SOURCE) return false;
  if ((listing.method ?? "GET").toUpperCase() !== (retest.method ?? "GET").toUpperCase()) return false;
  if (!listing.network || listing.network !== retest.network) return false;
  if (!samePayTo(listing.payTo, retest.payTo)) return false;
  const a = schemeHostPath(listing.canonicalUrl);
  const b = schemeHostPath(retest.canonicalUrl);
  if (!a || !b) return false;
  if (a.scheme !== b.scheme || a.host !== b.host || a.path !== b.path) return false;
  if (!listingQueryContained(listing.canonicalUrl, retest.canonicalUrl)) return false;
  const stored = storedDeclaredQueryParams(listing.declaredInput);
  if (!stored) return false;
  const expected = declaredRequestUrlFromDoc({
    resourceUrl: listing.canonicalUrl,
    document: { extensions: { bazaar: { info: { input: { queryParams: stored } } } } },
  });
  if (expected.source !== "declared") return false;
  const want = canonicalUrl(expected.url);
  const got = canonicalUrl(retest.canonicalUrl);
  return Boolean(want && got && want.url === got.url);
}

/**
 * 持ち主の移動: 目録に宣言が無い（query/body が empty）ときは query/body だけ prior を残し、
 * 撤回された queryParams は載せない。
 */
export function declaredInputForCatalogMove(
  incoming: { query?: string; body?: string } | null | undefined,
  prior: unknown,
): unknown {
  const query = incoming?.query;
  const body = incoming?.body;
  if (incoming && (query !== "empty" || body !== "empty")) return incoming;
  if (!prior || typeof prior !== "object" || Array.isArray(prior)) return incoming ?? null;
  const p = prior as { query?: unknown; body?: unknown };
  return {
    query: typeof p.query === "string" ? p.query : "empty",
    body: typeof p.body === "string" ? p.body : "empty",
  };
}

/** カタログへ書く declared_input。要約の 2 語に、比べられる見本があるときだけ queryParams を足す。 */
export function declaredInputWithStoredQueryParams(
  summary: { query: string; body: string } | null | undefined,
  queryParams: Record<string, unknown> | null,
): unknown {
  if (!summary) return null;
  if (!queryParams) return summary;
  return { ...summary, queryParams };
}

/** DB の retest_example_candidates を配列に読む。壊れている・型が違うときは空（判定は続行）。 */
export function coerceRetestExampleCandidates(raw: unknown): { candidates: unknown[]; rejected: boolean } {
  if (raw === null || raw === undefined) return { candidates: [], rejected: false };
  if (Array.isArray(raw)) return { candidates: raw, rejected: false };
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return { candidates: parsed, rejected: false };
      return { candidates: [], rejected: true };
    } catch {
      return { candidates: [], rejected: true };
    }
  }
  return { candidates: [], rejected: true };
}
