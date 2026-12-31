// ============================================================
// 聞かれた URL の記録ではない「近い出品」を、別の物と明記して添える（2026-12-28）。
//   other_network  同じ URL と method の、別の網の出品（この URL の記録があるときだけ）
//   other_method   同じ URL の、別の method の出品
//   path_template  型つきの経路（/v1/tokens/:mint）が、聞かれた経路に当てはまる出品
//   same_host      同じホストの別の URL の出品
// 判定には使わない。読めないときは空にして、主の答えは落とさない。
// 判定の語は、経路の近い同じホストの掲載（close）と、経路の型（path_template）だけに載せる。打ち間違いなら次に引く先はそこなので、払う前に見られるようにする。
// ============================================================
import { sql } from "drizzle-orm";
import { usageChainOf } from "@/lib/api/decision-usage";
import { getDb } from "@/lib/db/client";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { canonicalUrl } from "@/lib/ids/canonical";
import { recordUrlOf } from "@/lib/mcp/text";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { publicChainLabel } from "@/lib/observatory/chains";
import { deliveredPredicate, heldReasonSql } from "@/lib/observatory/delivery";
import { isTemplateSegment } from "@/lib/observatory/path-template";
import { isClosePath, pathCloseness } from "@/lib/resolve/close-path";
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
  /** 経路の近い同じホストの掲載と、経路の型だけ。その掲載自身の判定。 */
  recommendation?: "ALLOW" | "WARN";
};

/** 添える候補の 1 出品。 */
export type RelatedCandidate = { observatory_id: string; url: string; method: string; network: string | null };
export type NearListingRow = RelatedCandidate & { resource_key: string };
/** 出品と、購入した網ごとの、最後に届いた時刻。failed_after は、その後に同じ網で払って届かなかった公開の購入があること。 */
export type LastDelivery = { observatory_id: string; network: string | null; last_delivered_at: string; failed_after?: boolean };

export type RelatedListingReaders = {
  nearListings?: (url: string) => Promise<NearListingRow[]>;
  /** 同じホストの、経路の始まりか終わりが同じ掲載。 */
  closeListings?: (url: string) => Promise<NearListingRow[]>;
  lastDeliveries?: (observatoryIds: readonly string[]) => Promise<LastDelivery[]>;
};

const METHOD_RE = /^[A-Z]{1,10}$/;
const EVM_NETWORK_RE = /^eip155:[1-9][0-9]{0,19}$/;
/** 問い合わせの部分にメールアドレスのある URL。近い出品としては写さない。 */
const EMAIL_IN_QUERY = /\?.*(?:@|%40)/i;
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

/** 答えに出してよい網の id。vet402 が名前を知る網か、番号だけの eip155。ほかは null（目録の値は売り手の文でありうる）。 */
function safeNetwork(network: string | null | undefined): string | null {
  const chain = usageChainOf(network);
  return chain !== "" && (publicChainLabel(chain) !== chain || EVM_NETWORK_RE.test(chain)) ? chain : null;
}

/** 網の名前。vet402 が知らない網の値（売り手の文でありうる）は null。 */
export function networkText(network: string | null): string | null {
  const chain = safeNetwork(network);
  return chain ? publicChainLabel(chain) : null;
}

function relationText(relation: RelatedRelation, method: string, network: string | null): string {
  if (relation === "other_network") return `the same URL on ${networkText(network) ?? "another network"}`;
  if (relation === "other_method") return `the same URL called with ${method}`;
  if (relation === "path_template") return `a path pattern, called with ${method}, that this URL fits`;
  return "another URL on the same host";
}

function deliveryText(lastDeliveredAt: string | null, network: string | null, relation: RelatedRelation, failedAfter: boolean): string {
  if (!lastDeliveredAt) return "vet402 shows no delivery for it.";
  const at = `${lastDeliveredAt.slice(0, 10)} ${lastDeliveredAt.slice(11, 16)} UTC`;
  const on = relation === "other_network" ? null : networkText(network);
  const after = failedAfter ? " vet402 paid it again after that, and no delivery is on record for that payment." : "";
  return `Its last delivery to vet402 was ${at}${on ? ` on ${on}` : ""}.${after}`;
}

const CLOSE_LEAD = "Did you mean this URL?";
/** 近い掲載の about の最後の 1 文。 */
export const RELATED_UNCHANGED = "It does not change the answer for the URL you asked about.";
export const isCloseListing = (row: Pick<RelatedListing, "about">): boolean => row.about.startsWith(CLOSE_LEAD);
/** 記録の無い URL の next に置く。売り手の URL は写さない。 */
export const CLOSE_PATH_NEXT = "Did you mean the first URL in related_listings? Its path is close to yours. It is a different listing, so open its check_url before you pay it.";

/** 記録の無い URL が、掲載の経路の型に当てはまる時。答えと next に置く（一覧の欄だけでは、記録が在ると気付かれない）。 */
export const isTemplateListing = (row: Pick<RelatedListing, "relation">): boolean => row.relation === "path_template";
export const TEMPLATE_ANSWER = "It lists a path pattern this URL fits, in related_listings.";
export const templateNext = (row: Pick<RelatedListing, "recommendation">): string => `The record of the pattern is in related_listings${row.recommendation ? ", with recommendation as the verdict on the pattern" : ""}. vet402 may have paid it with another value in the path, so it is no verdict on your URL. Open its check_url before you pay.`;

function toRelated(relation: RelatedRelation, row: RelatedCandidate, delivery: LastDelivery | null, closest = false): RelatedListing | null {
  const method = row.method.toUpperCase();
  if (!METHOD_RE.test(method)) return null;
  const url = canonicalUrl(row.url)?.url;
  if (!url || EMAIL_IN_QUERY.test(url)) return null;
  const network = safeNetwork(delivery?.network ?? row.network);
  const at = delivery?.last_delivered_at ?? null;
  // 出品の id で 1 つに決める。URL・method・網だけだと、同じ URL の別の出品（BLOCK や名簿の相手）の答えが返ることがある。
  const query = `url=${encodeURIComponent(url)}&method=${method}&endpoint=${row.observatory_id}`;
  const close = relation === "same_host" && closest;
  return {
    about: `${close ? `${CLOSE_LEAD} ` : ""}This is the record of a different listing: ${relationText(relation, method, network)}. ${deliveryText(at, network, relation, delivery?.failed_after === true)} ${RELATED_UNCHANGED}`,
    relation,
    url,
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
  return `vet402 lists this URL with ${row.method}. For that record, check it again with method=${row.method}: ${row.check_url}`;
}

const newestFirst = (a: LastDelivery, b: LastDelivery) => {
  if (a.last_delivered_at < b.last_delivered_at) return 1;
  if (a.last_delivered_at > b.last_delivered_at) return -1;
  return a.observatory_id.localeCompare(b.observatory_id);
};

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
    .sort((a, b) => b.score - a.score || a.row.observatory_id.localeCompare(b.row.observatory_id));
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

/** 文字の区切りが 1 つでも違う型を、件数の上限に入る前に落とす条件。1 行ごとの重さを抑えるため、違いやすい後ろの区切りから見る。最後は pathTemplateScore が決める。 */
function templateShape(requestKey: string) {
  const segs = requestKey.split("/");
  const part = (n: number) => sql`split_part(e.resource_key, '/', ${n}::int)`;
  const fits = segs
    .slice(1, TEMPLATE_DEPTH_MAX + 1)
    .map((seg, i) => sql`(${part(i + 2)} = ${seg} OR left(${part(i + 2)}, 1) IN (':', '{', '<', '*', '[', '%'))`)
    .reverse();
  return sql`((${sql.join(fits, sql` AND `)} AND ${part(segs.length + 1)} = '') OR right(e.resource_key, 1) IN ('*', '+', ']'))`;
}

export function nearListingsSql(url: string) {
  const parts = canonicalParts(url);
  if (!parts) return null;
  const key = normalizeResourceKey(parts.base);
  const ranges = templateRanges(key).map(
    ({ from, to }) => sql`(lower(e.resource_key) ~>=~ ${from} AND lower(e.resource_key) ~<~ ${to})`,
  );
  const where = ranges.length
    ? sql`(e.resource_key = ${key} OR (${templateShape(key)} AND (${sql.join(ranges, sql` OR `)})))`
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

/** 経路の近い順。同じ近さなら observatory_id の昇順。 */
export function byCloseness<T extends { url: string; observatory_id: string }>(asked: string, rows: readonly T[]): T[] {
  return rows
    .map((row) => ({ row, score: pathCloseness(asked, row.url) }))
    .sort((a, b) => b.score - a.score || a.row.observatory_id.localeCompare(b.row.observatory_id))
    .map((x) => x.row);
}

/** 1 つの読みで返す掲載の上限と、最後の区切りを探す時に見る行の上限（1 つのホストに 8 万件ある）。 */
const CLOSE_ROWS_MAX = 60;
const CLOSE_SCAN_MAX = 4000;

/**
 * 掲載の多いホストでは、新しい順の一覧に近い経路が入らない。親の経路が同じ物と、ホストの下で最後の区切りが同じ物を、索引の範囲で引く。
 */
export function closeListingsSql(url: string) {
  const parts = canonicalParts(url);
  if (!parts) return null;
  const segs = normalizeResourceKey(parts.base).toLowerCase().split("/");
  if (segs.length < 2) return null;
  const last = segs.at(-1)!;
  const range = (from: string, to: string) => sql`e.status = 'active' AND lower(e.resource_key) ~>=~ ${from} AND lower(e.resource_key) ~<~ ${to}`;
  const under = (prefix: string) => range(`${prefix}/`, `${prefix}0`);
  const COLUMNS = sql`e.id::text AS observatory_id, e.resource_key, coalesce(e.canonical_url, e.resource_url) AS url, coalesce(e.method, 'GET') AS method, e.network`;
  const read = (where: ReturnType<typeof sql>) => sql`(SELECT ${COLUMNS} FROM x402_endpoints e WHERE ${where} LIMIT ${CLOSE_ROWS_MAX})`;
  // 深い親から 3 つ。同じ親の下に掲載が多い時のために、最後の区切りの始まりが同じ物も引く。
  const parents = Array.from({ length: Math.min(segs.length - 1, 3) }, (_, i) => segs.slice(0, segs.length - 1 - i).join("/"));
  const start = `${parents[0]}/${last.slice(0, 3)}`;
  return sql.join(
    [
      ...parents.map((p) => read(under(p))),
      ...(last.length > 3 && !/[%\\]/.test(last) ? [read(range(start, `${start}\u{10FFFF}`))] : []),
      sql`(SELECT s.* FROM (SELECT ${COLUMNS} FROM x402_endpoints e WHERE ${under(segs[0]!)} LIMIT ${CLOSE_SCAN_MAX}) s
           WHERE right(lower(s.resource_key), ${last.length + 1}::int) = ${`/${last}`} LIMIT ${CLOSE_ROWS_MAX})`,
    ],
    sql` UNION `,
  );
}

export async function readCloseListings(url: string): Promise<NearListingRow[]> {
  const db = getDb();
  const query = db ? closeListingsSql(url) : null;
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
        WITH last AS (
          SELECT DISTINCT ON (pu.endpoint_id, pu.network) pu.endpoint_id, pu.network, pu.attempted_at
          FROM x402_l1_purchases pu
          WHERE pu.endpoint_id IN (${ids})
            AND ${sql.raw(deliveredPredicate("pu"))}
            AND ${sql.raw(publicPurchaseVisible("pu"))}
          ORDER BY pu.endpoint_id, pu.network, pu.attempted_at DESC, pu.id DESC
        )
        SELECT last.endpoint_id::text AS observatory_id, last.network,
               to_char(last.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_delivered_at,
               EXISTS (
                 SELECT 1 FROM x402_l1_purchases af
                 WHERE af.endpoint_id = last.endpoint_id AND af.network IS NOT DISTINCT FROM last.network
                   AND af.attempted_at > last.attempted_at AND af.status = 'settled'
                   AND (${sql.raw(heldReasonSql("af"))}) IS NULL
                   AND ${sql.raw(publicPurchaseVisible("af"))}
               ) AS failed_after
        FROM last`),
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
      .sort((a, b) => newestFirst(a.d, b.d) || a.row.observatory_id.localeCompare(b.row.observatory_id))
      .map((x) => x.row);
    // 経路の近い掲載は、届いた記録が無くても、ほかの同じホストの掲載より先に出す。
    const close = byCloseness(input.url, host.filter((h) => isClosePath(input.url, h.url)));
    const closeIds = new Set(close.map((h) => h.observatory_id));
    const others = (deliveredHost.length > 0 || near.length > 0 || close.length > 0 ? deliveredHost : host).filter((h) => !closeIds.has(h.observatory_id));
    return [...near, ...[...close, ...others].map((row) => ({ relation: "same_host" as const, row }))]
      .flatMap(({ relation, row }) => toRelated(relation, row, latest.get(row.observatory_id) ?? null, row === close[0]) ?? [])
      .slice(0, RELATED_LISTINGS_MAX);
  } catch (error) {
    logServerErrorSafe("check_related_no_record", error);
    return [];
  }
}

/**
 * 掲載はあるが vet402 が 1 度も買っていない URL に、同じホストで届いた事のある別の掲載を添える（2026-12-30）。経路の近い順。
 * 届いた記録の無い物は出さない（掲載の一覧を増やしても、払う前の助けにならない）。
 */
export async function relatedDeliveredOnHost(readers: RelatedListingReaders, url: string): Promise<RelatedListing[]> {
  const own = canonicalParts(url);
  if (!own) return [];
  try {
    const rows = (await (readers.closeListings ?? readCloseListings)(url)).filter((r) => {
      const p = canonicalParts(r.url);
      return p !== null && p.base !== own.base && p.base.split("/")[2] === own.base.split("/")[2];
    });
    const latest = new Map<string, LastDelivery>();
    for (const d of [...(rows.length ? await (readers.lastDeliveries ?? readLastDeliveries)(rows.map((r) => r.observatory_id)) : [])].sort(newestFirst)) {
      if (!latest.has(d.observatory_id)) latest.set(d.observatory_id, d);
    }
    return byCloseness(url, rows.filter((r) => latest.has(r.observatory_id)))
      .flatMap((r) => toRelated("same_host", r, latest.get(r.observatory_id)!) ?? [])
      .slice(0, RELATED_LISTINGS_MAX);
  } catch (error) {
    logServerErrorSafe("check_related_delivered_host", error);
    return [];
  }
}
