// ============================================================
// 聞かれた URL の記録ではない「近い出品」を、別の物と明記して添える（2026-12-28）。
//   other_network  同じ URL と method の、別の網の出品（この URL の記録があるときだけ）
//   other_method   同じ URL の、別の method の出品
//   path_template  型つきの経路（/v1/tokens/:mint）が、聞かれた経路に当てはまる出品
//   same_host      同じホストの別の URL の出品
// 判定には使わない。判定の語も載せない（この URL の判定と読み違えないように）。読めないときは空にして、主の答えは落とさない。
// ============================================================
import { sql } from "drizzle-orm";
import { usageChainOf } from "@/lib/api/decision-usage";
import { getDb } from "@/lib/db/client";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { recordUrlOf } from "@/lib/mcp/text";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { publicChainLabel } from "@/lib/observatory/chains";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { isTemplateSegment } from "@/lib/observatory/path-template";
import { canonicalParts, queryPairsContained } from "@/lib/resolve/lookup";
import { SITE_URL } from "@/lib/site-url";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const RELATED_LISTINGS_MAX = 3;

export type RelatedRelation = "other_network" | "other_method" | "path_template" | "same_host";

export type RelatedListing = {
  about: string;
  relation: RelatedRelation;
  url: string;
  method: string;
  network: string | null;
  last_delivered_at: string | null;
  record_url: string;
  check_url: string;
};

/** 添える候補の 1 出品。 */
export type RelatedCandidate = { observatory_id: string; url: string; method: string; network: string | null };
export type NearListingRow = RelatedCandidate & { resource_key: string };
/** 出品と、購入した網ごとの、最後に届いた時刻。 */
export type LastDelivery = { observatory_id: string; network: string | null; last_delivered_at: string };

export type RelatedListingReaders = {
  nearListings?: (url: string) => Promise<NearListingRow[]>;
  lastDeliveries?: (observatoryIds: readonly string[]) => Promise<LastDelivery[]>;
};

const METHOD_RE = /^[A-Z]{1,10}$/;
const NETWORK_ID_RE = /^[a-z0-9-]{3,8}:[A-Za-z0-9_-]{1,64}$/;
/** 残りの経路を全部受ける区切り: `*`、`:rest*`、`:rest+`、`[...rest]`。 */
const REST_SEGMENT = /^(?:\*|:.*[*+]|\[+\.\.\..*)$/;
/** 型つきの経路を索引で引く深さの上限（区切りの数）。 */
const TEMPLATE_DEPTH_MAX = 8;
/** 型の区切りの始まり（小文字）と、その次の文字列（範囲の終わり）。 */
const TEMPLATE_STARTS: readonly (readonly [string, string])[] = [
  [":", ";"],
  ["{", "|"],
  ["%7b", "%7c"],
  ["<", "="],
  ["%3c", "%3d"],
  ["[", "\\"],
  ["*", "+"],
];

/** 決まった名前の網だけ名前で言う。知らない値は網の id の形の物だけ出す（目録の値は売り手の文でありうる）。 */
function networkText(network: string | null): string | null {
  if (!network) return null;
  const label = publicChainLabel(network);
  return label !== network || NETWORK_ID_RE.test(network) ? label : null;
}

function relationText(relation: RelatedRelation, method: string, network: string | null): string {
  if (relation === "other_network") return `the same URL on ${networkText(network) ?? "another network"}`;
  if (relation === "other_method") return `the same URL called with ${method}`;
  if (relation === "path_template") return "a path pattern that this URL fits";
  return "another URL on the same host";
}

function deliveryText(lastDeliveredAt: string | null, network: string | null, relation: RelatedRelation): string {
  if (!lastDeliveredAt) return "vet402 has no delivery on record for it.";
  const at = `${lastDeliveredAt.slice(0, 10)} ${lastDeliveredAt.slice(11, 16)} UTC`;
  const on = relation === "other_network" ? null : networkText(network);
  return `Its last delivery to vet402 was ${at}${on ? ` on ${on}` : ""}.`;
}

function toRelated(relation: RelatedRelation, row: RelatedCandidate, delivery: LastDelivery | null): RelatedListing | null {
  const method = row.method.toUpperCase();
  if (!METHOD_RE.test(method)) return null;
  const network = usageChainOf(delivery?.network ?? row.network) || (row.network ?? null);
  const at = delivery?.last_delivered_at ?? null;
  // 出品の網（購入の網ではない）を付ける。付けないと、同じ URL の別の出品の答えが返ることがある。
  const listed = usageChainOf(row.network);
  const query = `url=${encodeURIComponent(row.url)}&method=${method}${listed ? `&network=${encodeURIComponent(listed)}` : ""}`;
  return {
    about: `This is the record of a different listing: ${relationText(relation, method, network)}. ${deliveryText(at, network, relation)} It does not change the answer for the URL you asked about.`,
    relation,
    url: row.url,
    method,
    network,
    last_delivered_at: at,
    record_url: recordUrlOf(row.observatory_id),
    check_url: `${SITE_URL}/api/v1/check?${query}`,
  };
}

/** 同じ URL の別の method の出品がある時の、次の一手。無ければ null。判定はここでは言わない。 */
export function otherMethodNextStep(rows: readonly RelatedListing[] | undefined): string | null {
  const row = rows?.find((r) => r.relation === "other_method");
  if (!row) return null;
  return `vet402 lists this URL with ${row.method}. For that record, check it again with method=${row.method}: ${SITE_URL}/api/v1/check?url=${encodeURIComponent(row.url)}&method=${row.method}`;
}

const newestFirst = (a: { last_delivered_at: string }, b: { last_delivered_at: string }) =>
  a.last_delivered_at < b.last_delivered_at ? 1 : a.last_delivered_at > b.last_delivered_at ? -1 : 0;

/** 型つきの経路に、聞かれた経路が当てはまるか。文字の区切りは完全一致。当たれば一致した文字の区切りの数、外れは -1。 */
export function pathTemplateScore(templateKey: string, requestKey: string): number {
  const t = templateKey.split("/");
  const r = requestKey.split("/");
  let literals = 0;
  let templated = false;
  for (let i = 0; i < t.length; i++) {
    const seg = t[i]!;
    if (i > 0 && REST_SEGMENT.test(seg) && i === t.length - 1) return r.length > i ? literals : -1;
    if (i >= r.length) return -1;
    if (i > 0 && isTemplateSegment(seg)) {
      if (r[i] === "") return -1;
      templated = true;
    } else if (seg === r[i]) literals++;
    else return -1;
  }
  return templated && t.length === r.length ? literals : -1;
}

/** 記録の無い URL に近い出品を、近い順に並べる（純関数）。 */
export function rankNearListings(
  url: string,
  method: string | undefined,
  near: readonly NearListingRow[],
): { relation: "other_method" | "path_template"; row: NearListingRow }[] {
  const req = canonicalParts(url);
  if (!req) return [];
  const key = normalizeResourceKey(req.base);
  const asked = method ? [method.toUpperCase()] : ["GET", "POST"];
  const sameUrl = near.filter((row) => {
    if (asked.includes(row.method.toUpperCase())) return false;
    const listing = canonicalParts(row.url);
    return listing !== null && listing.base === req.base && queryPairsContained(listing.pairs, req.pairs);
  });
  const templates = near
    .filter((row) => row.resource_key !== key && (!method || row.method.toUpperCase() === asked[0]))
    .map((row) => ({ row, score: pathTemplateScore(row.resource_key, key) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score);
  return [
    ...sameUrl.map((row) => ({ relation: "other_method" as const, row })),
    ...templates.map(({ row }) => ({ relation: "path_template" as const, row })),
  ];
}

/** 型つきの経路の候補を索引の範囲で引く条件（lower(resource_key) の text_pattern_ops）。同じホストの全部は読まない。 */
function templateRanges(requestKey: string): { from: string; to: string }[] {
  const segs = requestKey.toLowerCase().split("/");
  const out: { from: string; to: string }[] = [];
  for (let depth = 1; depth < Math.min(segs.length, TEMPLATE_DEPTH_MAX + 1); depth++) {
    const prefix = `${segs.slice(0, depth).join("/")}/`;
    for (const [from, to] of TEMPLATE_STARTS) out.push({ from: prefix + from, to: prefix + to });
  }
  return out;
}

export function nearListingsSql(url: string) {
  const parts = canonicalParts(url);
  if (!parts) return null;
  const key = normalizeResourceKey(parts.base);
  const ranges = templateRanges(key).map(
    ({ from, to }) => sql`(lower(e.resource_key) ~>=~ ${from} AND lower(e.resource_key) ~<~ ${to})`,
  );
  const depth = key.split("/").length;
  const where = ranges.length
    ? sql`(e.resource_key = ${key} OR ((${sql.join(ranges, sql` OR `)}) AND (array_length(string_to_array(e.resource_key, '/'), 1) = ${depth}::int OR e.resource_key ~ '[*+\\]]$')))`
    : sql`e.resource_key = ${key}`;
  return sql`
    SELECT e.id::text AS observatory_id, e.resource_key, coalesce(e.canonical_url, e.resource_url) AS url,
           coalesce(e.method, 'GET') AS method, e.network
    FROM x402_endpoints e
    WHERE e.status = 'active' AND ${where}
    ORDER BY (e.resource_key = ${key}) DESC, e.first_seen_at, e.id
    LIMIT 200`;
}

export async function readNearListings(url: string): Promise<NearListingRow[]> {
  const db = getDb();
  const query = db ? nearListingsSql(url) : null;
  if (!db || !query) return [];
  return rowsOf<NearListingRow>(await timedDbExecute(() => db.execute(query)));
}

/** 届いた・公開してよい購入だけ。出品と網の組ごとに最新の 1 件。 */
export async function readLastDeliveries(observatoryIds: readonly string[]): Promise<LastDelivery[]> {
  const db = getDb();
  if (!db || observatoryIds.length === 0) return [];
  const ids = sql.join(observatoryIds.map((id) => sql`${id}::uuid`), sql`, `);
  return rowsOf<LastDelivery>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT DISTINCT ON (pu.endpoint_id, pu.network) pu.endpoint_id::text AS observatory_id, pu.network,
               to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_delivered_at
        FROM x402_l1_purchases pu
        WHERE pu.endpoint_id IN (${ids})
          AND ${sql.raw(deliveredPredicate("pu"))}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
        ORDER BY pu.endpoint_id, pu.network, pu.attempted_at DESC`),
    ),
  );
}

/** 同じ URL と method の、別の網の出品のうち、その網で届いた物だけ。主の出品の網が分からなければ空。 */
export async function relatedOtherNetworks(
  readers: RelatedListingReaders,
  siblings: readonly RelatedCandidate[],
  ownNetwork: string | undefined,
): Promise<RelatedListing[]> {
  const own = usageChainOf(ownNetwork);
  if (!own) return [];
  const others = new Map(
    siblings.filter((s) => usageChainOf(s.network) !== "" && usageChainOf(s.network) !== own).map((s) => [s.observatory_id, s]),
  );
  if (others.size === 0) return [];
  try {
    const rows = await (readers.lastDeliveries ?? readLastDeliveries)([...others.keys()]);
    const seen = new Set<string>();
    const out: RelatedListing[] = [];
    for (const d of [...rows].sort(newestFirst)) {
      const listing = others.get(d.observatory_id);
      const chain = usageChainOf(d.network);
      // 出品の網で届いた購入だけ。網ごとに最新の 1 件。
      if (!listing || chain !== usageChainOf(listing.network) || seen.has(chain)) continue;
      const row = toRelated("other_network", listing, d);
      if (!row) continue;
      seen.add(chain);
      out.push(row);
    }
    return out.slice(0, RELATED_LISTINGS_MAX);
  } catch (error) {
    logServerErrorSafe("check_related_other_network", error);
    return [];
  }
}

/** 記録の無い URL に近い出品。同じホストの物は、届いた記録があるか、ほかに近い物が無いときだけ添える。 */
export async function relatedForNoRecord(
  readers: RelatedListingReaders,
  input: { url: string; method?: string },
  sameHost: readonly RelatedCandidate[],
): Promise<RelatedListing[]> {
  try {
    const near = rankNearListings(input.url, input.method, await (readers.nearListings ?? readNearListings)(input.url)).slice(0, 20);
    const nearIds = new Set(near.map((n) => n.row.observatory_id));
    const host = sameHost.filter((h) => !nearIds.has(h.observatory_id));
    const ids = [...nearIds, ...host.map((h) => h.observatory_id)];
    if (ids.length === 0) return [];
    const latest = new Map<string, LastDelivery>();
    for (const d of [...(await (readers.lastDeliveries ?? readLastDeliveries)(ids))].sort(newestFirst)) {
      if (!latest.has(d.observatory_id)) latest.set(d.observatory_id, d);
    }
    const deliveredHost = host
      .flatMap((row) => (latest.has(row.observatory_id) ? [{ row, d: latest.get(row.observatory_id)! }] : []))
      .sort((a, b) => newestFirst(a.d, b.d))
      .map((x) => x.row);
    const hostRows = deliveredHost.length > 0 || near.length > 0 ? deliveredHost : host;
    return [...near, ...hostRows.map((row) => ({ relation: "same_host" as const, row }))]
      .flatMap(({ relation, row }) => toRelated(relation, row, latest.get(row.observatory_id) ?? null) ?? [])
      .slice(0, RELATED_LISTINGS_MAX);
  } catch (error) {
    logServerErrorSafe("check_related_no_record", error);
    return [];
  }
}
