// ============================================================
// D2 S2: 出品の組の特定（設計書 §2.3）。DB 読みは loadCandidatesForResourceIds 1 本。
// lookup・resolve・check の入口はここを通す（preferGetResourceHit などの二重実装は廃止）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { canonicalUrl, resourceId as toResourceId, SHA256_HEX_RE } from "@/lib/ids/canonical";
import { pickPrimaryListing, type EndpointPickKey, type PrimaryPickOpts } from "./pick";

export type IdentifyCandidate = EndpointPickKey & {
  observatory_id: string;
  resource_id: string | null;
  canonical_url: string;
  method: string;
  network: string | null;
  status: string;
  matched_how: "exact" | "alias";
};

const CANDIDATE_SELECT = sql`
  SELECT e.id::text AS observatory_id, e.resource_id, coalesce(e.canonical_url, e.resource_url) AS canonical_url,
         coalesce(e.method, 'GET') AS method, e.network, e.status,
         to_char(e.first_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS first_seen_key,
         c.how AS matched_how
  FROM x402_endpoints e
  JOIN (
    SELECT a.resource_id AS id, 'alias' AS how FROM x402_resource_aliases a WHERE a.alias_id IN (SELECT id FROM ids)
    UNION ALL
    SELECT id, 'exact' AS how FROM ids
  ) c ON e.resource_id = c.id`;

export async function loadCandidatesForResourceIds(ids: readonly string[]): Promise<IdentifyCandidate[]> {
  const db = getDb();
  if (!db) return [];
  const valid = [...new Set(ids.filter((id) => SHA256_HEX_RE.test(id)))];
  if (valid.length === 0) return [];
  const values = sql.join(valid.map((id) => sql`(${id})`), sql`, `);
  const rows = await timedDbExecute(() =>
    db.execute(sql`WITH ids(id) AS (VALUES ${values}) ${CANDIDATE_SELECT} ORDER BY e.status = 'active' DESC, e.first_seen_at ASC NULLS LAST, e.id ASC`),
  );
  const list = (Array.isArray(rows) ? rows : (rows as { rows: IdentifyCandidate[] }).rows) as IdentifyCandidate[];
  return list.map((r) => ({ ...r, matched_how: r.matched_how === "alias" ? "alias" : "exact" }));
}

/** method 無しの問い: GET の組を先に、GET が無ければ POST（§2.3.3）。同じ method の中は主の選び（§8・PICK）。 */
export function pickPrimaryForUrlMethods(
  rows: readonly IdentifyCandidate[],
  url: string,
  method: string | null,
  pickOpts: PrimaryPickOpts = {},
): IdentifyCandidate | null {
  const methods = method ? [method.toUpperCase()] : ["GET", "POST"];
  const canon = canonicalUrl(url)?.url;
  for (const m of methods) {
    const wantId = toResourceId(m, url);
    const pool = rows.filter((r) => {
      if (r.method.toUpperCase() !== m) return false;
      if (r.resource_id === wantId) return true;
      if (canon && canonicalUrl(r.canonical_url)?.url === canon) return true;
      return false;
    });
    const pick = pickPrimaryListing(pool, pickOpts);
    if (pick) return pick;
  }
  return null;
}

export async function identifyUrlRow(
  url: string,
  method: string | null,
  pickOpts: PrimaryPickOpts = {},
): Promise<IdentifyCandidate | null> {
  const ids = method ? [toResourceId(method, url)] : [toResourceId("GET", url), toResourceId("POST", url)];
  const rows = await loadCandidatesForResourceIds(ids);
  return pickPrimaryForUrlMethods(rows, url, method, pickOpts);
}

/** 出品の id で引いた行が、問いの URL（と method）の出品か（D2 §2.3.7・M2）。 */
export function pinnedListingMatches(
  ref: { method: string; resource_id: string | null; canonical_url: string; observatory_id?: string },
  url: string,
  method: string | undefined,
): boolean {
  const listingMethod = ref.method.toUpperCase();
  if (method && listingMethod !== method.toUpperCase()) return false;
  const asked = canonicalUrl(url)?.url;
  if (!asked) return false;
  if (ref.resource_id && ref.resource_id === toResourceId(listingMethod, url)) return true;
  return canonicalUrl(ref.canonical_url)?.url === asked;
}

/** 同じ resource_id の兄弟の中で主を 1 行（resource_id 問い・§8・PICK）。 */
export function pickPrimaryAmongSiblings<R extends EndpointPickKey & { resource_id: string | null; network: string | null }>(
  rows: readonly R[],
  pickOpts: PrimaryPickOpts = {},
): R | null {
  const siblings = rows.filter((r) => r.resource_id && SHA256_HEX_RE.test(r.resource_id));
  return pickPrimaryListing(siblings, pickOpts);
}