// ============================================================
// 前の購入の結果は、次の購入の結果をどれだけ当てたか（2026-12-28・/track-record）。
//
// 同じ URL（resource_id = method + 正規化した URL）・同じ支払いチェーンで、settled の購入を時刻順に並べ、
// 直前の結果ごとに次の結果を数える。頁・.md・GET /api/v1/track-record は readTrackRecord の 1 つの戻り値から描く。
//
// 定義は公開面と同じ関数だけで作る（ここに HTTP の範囲を書かない）:
//   delivered      deliveredPredicate（state の l1.delivered）
//   result_unseen  settledResultUnseenPredicate（202・応答なし）
//   held           inconclusiveSettledPredicate（支払い後の 4xx）
//   not_delivered  settled の残り
// 母集団は state の L1 と同じ（publicPurchaseVisible・notDeliveryLedgerPurchaseSql）。
//
// 直前の購入は窓の外まで遡って引く（窓の中だけで lag を取ると、窓の前に買った URL が「初めて」に化ける）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { publicChainLabel } from "@/lib/observatory/chains";
import { deliveredPredicate, inconclusiveSettledPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { censusHostSql } from "@/lib/observatory/retest-sellers-sql";
import {
  TRACK_RECORD_API_PATH,
  TRACK_RECORD_LIMITS,
  TRACK_RECORD_PATH,
  TRACK_RECORD_TITLE,
  TRACK_RECORD_UNREAD,
} from "@/lib/observatory/track-record-copy";
import { citeAs, DATA_LICENSE_URL } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";
import { pct1 } from "@/lib/util/pct";

export const TRACK_RECORD_WINDOW_DAYS = 60;

export const TRACK_RECORD_OUTCOMES = ["delivered", "held", "result_unseen", "not_delivered"] as const;
export type TrackRecordOutcome = (typeof TRACK_RECORD_OUTCOMES)[number];

export const TRACK_RECORD_OUTCOME_LABEL: Record<TrackRecordOutcome, string> = {
  delivered: "delivered",
  held: "HTTP 4xx after payment",
  result_unseen: "result not seen by vet402",
  not_delivered: "not delivered",
};

export type TrackRecordVote = {
  /** 1 票ずつ持つ URL（または売り手のホスト）の数。 */
  count: number;
  /** それぞれの率の単純平均（%・小数 1 桁）。0 件は null。 */
  meanDeliveredPct: number | null;
};

export type TrackRecordGroup = {
  purchases: number;
  delivered: number;
  /** delivered / purchases（%・小数 1 桁）。0 件は null。 */
  deliveredPct: number | null;
  withoutDelivery: { http4xx: number; resultNotSeen: number; notDelivered: number };
  /** 直前の購入からの日数の中央値。初めての購入は null。 */
  medianDaysSincePrevious: number | null;
  onePerUrl: TrackRecordVote;
  onePerSellerHost: TrackRecordVote;
};

export type TrackRecordMiss = {
  url: string;
  network: string | null;
  previousAt: string;
  previousOutcome: TrackRecordOutcome;
  nextAt: string;
  nextOutcome: TrackRecordOutcome;
  recordUrl: string;
};

export type TrackRecord = {
  /** 1 文で引用できる答え（頁の 1 行目と同じ文字列）。 */
  answer: string;
  retrievedAt: string;
  windowDays: number;
  since: string;
  afterDelivered: TrackRecordGroup;
  afterNotDelivered: TrackRecordGroup;
  firstPurchase: TrackRecordGroup;
  /** 直前が届いたのに次が届かなかった購入、直前が届かなかったのに次が届いた購入。全件・新しい順。 */
  misses: { deliveredThenNot: TrackRecordMiss[]; notDeliveredThenDelivered: TrackRecordMiss[] };
  limits: readonly string[];
};

type Db = NonNullable<ReturnType<typeof getDb>>;
type GroupKey = "after_delivered" | "after_not_delivered" | "first";

type RawGroup = {
  grp: GroupKey;
  purchases: number;
  delivered: number;
  held: number;
  result_unseen: number;
  not_delivered: number;
  median_days: number | null;
  urls: number;
  url_pct: number | null;
  hosts: number;
  host_pct: number | null;
};

type RawMiss = {
  endpoint_id: string;
  url: string;
  network: string | null;
  prev_at: string;
  prev_outcome: TrackRecordOutcome;
  at: string;
  outcome: TrackRecordOutcome;
};

export type TrackRecordRaw = { groups: RawGroup[]; misses: RawMiss[] };

/** 読み取り 1 本。件数と外れの一覧を同じ snapshot から返す。 */
export function trackRecordSql(since: string): SQL {
  const pu = "pu";
  return sql`
    WITH settled AS (
      SELECT pu.id, pu.endpoint_id, pu.network, pu.attempted_at, e.resource_url,
             coalesce(e.resource_id, pu.endpoint_id::text) AS url_key,
             ${censusHostSql(sql`e.resource_key`)} AS host,
             CASE WHEN ${sql.raw(deliveredPredicate(pu))} THEN 'delivered'
                  WHEN ${sql.raw(settledResultUnseenPredicate(pu))} THEN 'result_unseen'
                  WHEN ${sql.raw(inconclusiveSettledPredicate(pu))} THEN 'held'
                  ELSE 'not_delivered' END AS outcome
      FROM x402_l1_purchases pu
      INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.status = 'settled'
        AND ${sql.raw(publicPurchaseVisible(pu))}
        AND ${sql.raw(notDeliveryLedgerPurchaseSql(pu))}
    ),
    steps AS (
      SELECT s.*, lag(outcome) OVER line AS prev_outcome, lag(attempted_at) OVER line AS prev_at
      FROM settled s
      WINDOW line AS (PARTITION BY url_key, network ORDER BY attempted_at, id)
    ),
    win AS (
      SELECT steps.*, (outcome = 'delivered') AS ok,
             CASE WHEN prev_outcome IS NULL THEN 'first'
                  WHEN prev_outcome = 'delivered' THEN 'after_delivered'
                  ELSE 'after_not_delivered' END AS grp
      FROM steps WHERE attempted_at >= ${since}::timestamptz
    ),
    totals AS (
      SELECT grp, count(*)::int AS purchases,
             count(*) FILTER (WHERE ok)::int AS delivered,
             count(*) FILTER (WHERE outcome = 'held')::int AS held,
             count(*) FILTER (WHERE outcome = 'result_unseen')::int AS result_unseen,
             count(*) FILTER (WHERE outcome = 'not_delivered')::int AS not_delivered,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM attempted_at - prev_at) / 86400.0) AS median_days
      FROM win GROUP BY grp
    ),
    by_url AS (
      SELECT grp, count(*)::int AS urls, avg(r)::float8 * 100 AS url_pct
      FROM (SELECT grp, avg(ok::int) AS r FROM win GROUP BY grp, url_key) u GROUP BY grp
    ),
    by_host AS (
      SELECT grp, count(*)::int AS hosts, avg(r)::float8 * 100 AS host_pct
      FROM (SELECT grp, avg(ok::int) AS r FROM win GROUP BY grp, host) h GROUP BY grp
    )
    SELECT
      (SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb)
         FROM (SELECT * FROM totals JOIN by_url USING (grp) JOIN by_host USING (grp)) g) AS groups,
      (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'endpoint_id', endpoint_id, 'url', resource_url, 'network', network,
                'prev_at', prev_at, 'prev_outcome', prev_outcome, 'at', attempted_at, 'outcome', outcome
              ) ORDER BY attempted_at DESC, id), '[]'::jsonb)
         FROM win WHERE grp <> 'first' AND ok <> (prev_outcome = 'delivered')) AS misses`;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const round1 = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(Number(n) * 10) / 10);
export const pctText = (n: number | null) => (n === null ? "no purchases" : `${n.toFixed(1)}%`);
/** 秒までの UTC（ISO8601）。 */
const isoSec = (v: string) => new Date(v).toISOString().replace(/\.\d{3}Z$/, "Z");

function groupOf(g: RawGroup | undefined): TrackRecordGroup {
  const purchases = Number(g?.purchases ?? 0);
  const delivered = Number(g?.delivered ?? 0);
  return {
    purchases,
    delivered,
    deliveredPct: pct1(delivered, purchases),
    withoutDelivery: {
      http4xx: Number(g?.held ?? 0),
      resultNotSeen: Number(g?.result_unseen ?? 0),
      notDelivered: Number(g?.not_delivered ?? 0),
    },
    medianDaysSincePrevious: round1(g?.median_days),
    onePerUrl: { count: Number(g?.urls ?? 0), meanDeliveredPct: round1(g?.url_pct) },
    onePerSellerHost: { count: Number(g?.hosts ?? 0), meanDeliveredPct: round1(g?.host_pct) },
  };
}

function answerOf(g: TrackRecordGroup, since: string, retrievedAt: string): string {
  const range = `from ${since.slice(0, 10)} to ${retrievedAt.slice(0, 10)} UTC`;
  if (g.purchases === 0) {
    return `vet402 made no repeat purchase after a delivered one at the same URL ${range}, so there is no rate to show.`;
  }
  return `When vet402's previous purchase at a URL was delivered, its next purchase there was delivered ${pctText(g.deliveredPct)} of the time: ${fmt(g.delivered)} of ${fmt(g.purchases)} purchases ${range}.`;
}

/** SQL の戻り値から公開の形を組む（純関数）。 */
export function buildTrackRecord(raw: TrackRecordRaw, since: string, retrievedAt: string): TrackRecord {
  const by = (k: GroupKey) => groupOf(raw.groups.find((g) => g.grp === k));
  const misses = raw.misses.map<TrackRecordMiss>((m) => ({
    url: m.url,
    network: m.network,
    previousAt: isoSec(m.prev_at),
    previousOutcome: m.prev_outcome,
    nextAt: isoSec(m.at),
    nextOutcome: m.outcome,
    recordUrl: `${SITE_URL}/observatory/e/${m.endpoint_id}`,
  }));
  const afterDelivered = by("after_delivered");
  return {
    answer: answerOf(afterDelivered, since, retrievedAt),
    retrievedAt,
    windowDays: TRACK_RECORD_WINDOW_DAYS,
    since,
    afterDelivered,
    afterNotDelivered: by("after_not_delivered"),
    firstPurchase: by("first"),
    misses: {
      deliveredThenNot: misses.filter((m) => m.previousOutcome === "delivered"),
      notDeliveredThenDelivered: misses.filter((m) => m.previousOutcome !== "delivered"),
    },
    limits: TRACK_RECORD_LIMITS,
  };
}

const parsed = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;

/** DB が無い・読めない時は投げる（0 件と混ぜない・キャッシュにも残さない）。 */
export async function readTrackRecord(db: Db | null = getDb()): Promise<TrackRecord> {
  if (!db) throw new Error("track_record: database not configured");
  const now = Date.now();
  const retrievedAt = isoSec(new Date(now).toISOString());
  const since = isoSec(new Date(now - TRACK_RECORD_WINDOW_DAYS * 86_400_000).toISOString());
  const res = await db.execute(trackRecordSql(since));
  const row = (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []))[0] as
    | { groups: unknown; misses: unknown }
    | undefined;
  if (!row) throw new Error("track_record: no row");
  return buildTrackRecord({ groups: parsed(row.groups), misses: parsed(row.misses) }, since, retrievedAt);
}

/** 写しが maxAgeMs より古ければ捨てて読み直す。 */
export async function freshTrackRecord(
  cached: () => Promise<TrackRecord>,
  read: () => Promise<TrackRecord>,
  maxAgeMs: number,
  now: number = Date.now(),
): Promise<TrackRecord> {
  const copy = await cached();
  return now - Date.parse(copy.retrievedAt) <= maxAgeMs ? copy : read();
}

// ---- 頁と .md が共有する表の中身（どちらも同じ文字列を出す） ----

export const TRACK_RECORD_TABLE_HEAD = [
  "Previous purchase",
  "Next purchases",
  "Delivered",
  "Rate",
  "HTTP 4xx",
  "Result not seen",
  "Not delivered",
  "Median days between",
] as const;

export const TRACK_RECORD_VOTE_HEAD = ["Previous purchase", "URLs", "Mean rate per URL", "Seller hosts", "Mean rate per host"] as const;

function namedGroups(r: TrackRecord): [string, TrackRecordGroup][] {
  return [
    ["Delivered", r.afterDelivered],
    ["Without a delivery", r.afterNotDelivered],
    ["None (first purchase)", r.firstPurchase],
  ];
}

export function trackRecordRows(r: TrackRecord): string[][] {
  return namedGroups(r).map(([name, g]) => [
    name,
    fmt(g.purchases),
    fmt(g.delivered),
    pctText(g.deliveredPct),
    fmt(g.withoutDelivery.http4xx),
    fmt(g.withoutDelivery.resultNotSeen),
    fmt(g.withoutDelivery.notDelivered),
    g.medianDaysSincePrevious === null ? "n/a" : g.medianDaysSincePrevious.toFixed(1),
  ]);
}

export function trackRecordVoteRows(r: TrackRecord): string[][] {
  return namedGroups(r).map(([name, g]) => [
    name,
    fmt(g.onePerUrl.count),
    pctText(g.onePerUrl.meanDeliveredPct),
    fmt(g.onePerSellerHost.count),
    pctText(g.onePerSellerHost.meanDeliveredPct),
  ]);
}

export const trackRecordMissSections = (r: TrackRecord): { title: string; rows: TrackRecordMiss[] }[] => [
  { title: "Previous delivered, next without a delivery", rows: r.misses.deliveredThenNot },
  { title: "Previous without a delivery, next delivered", rows: r.misses.notDeliveredThenDelivered },
];

export const missChain = (m: TrackRecordMiss) => (m.network === null ? "unknown" : publicChainLabel(m.network));

export const trackRecordCite = (r: TrackRecord) => citeAs("track record", `${SITE_URL}${TRACK_RECORD_API_PATH}`, r.retrievedAt);

export function trackRecordApiBody(r: TrackRecord) {
  return {
    ...r,
    humanReadable: `${SITE_URL}${TRACK_RECORD_PATH}`,
    license: "CC-BY-4.0",
    licenseUrl: DATA_LICENSE_URL,
    cite: trackRecordCite(r),
  };
}

/** 売り手が決めた URL を Markdown の表のコードの中に置く。枠を閉じられる記号と空白は percent-encode する。 */
export const mdSafeUrl = (u: string) => u.replace(/[\s|`<>]/g, (c) => encodeURIComponent(c));

const mdTable = (head: readonly string[], rows: string[][]) => [
  `| ${head.join(" | ")} |`,
  `| ${head.map(() => "---").join(" | ")} |`,
  ...rows.map((r) => `| ${r.join(" | ")} |`),
];

export function renderTrackRecordMarkdown(r: TrackRecord | null): string {
  const tail = ["", `Canonical HTML: ${SITE_URL}${TRACK_RECORD_PATH}`];
  if (!r) return [`# ${TRACK_RECORD_TITLE}`, "", TRACK_RECORD_UNREAD, ...tail].join("\n");
  const lines = [
    `# ${TRACK_RECORD_TITLE}`,
    "",
    r.answer,
    "",
    `Read at ${r.retrievedAt}. Window: ${r.windowDays} days.`,
    "",
    "## 1. The next purchase, by the result of the previous one",
    "",
    ...mdTable(TRACK_RECORD_TABLE_HEAD, trackRecordRows(r)),
    "",
    "## 2. One vote per URL and per seller",
    "",
    ...mdTable(TRACK_RECORD_VOTE_HEAD, trackRecordVoteRows(r)),
    "",
    "## 3. Where the previous result was a wrong guide",
  ];
  for (const s of trackRecordMissSections(r)) {
    lines.push("", `### ${s.title} (${fmt(s.rows.length)})`, "");
    if (s.rows.length === 0) lines.push("None in this window.");
    else
      lines.push(
        ...mdTable(
          ["Next purchase", "URL", "Chain", "Previous purchase", "Record"],
          s.rows.map((m) => [
            `${m.nextAt} ${TRACK_RECORD_OUTCOME_LABEL[m.nextOutcome]}`,
            `\`${mdSafeUrl(m.url)}\``,
            missChain(m),
            `${m.previousAt} ${TRACK_RECORD_OUTCOME_LABEL[m.previousOutcome]}`,
            m.recordUrl,
          ]),
        ),
      );
  }
  lines.push("", "## 4. How vet402 counts", "", ...r.limits.map((l) => `- ${l}`));
  lines.push("", trackRecordCite(r), "", `Source: ${SITE_URL}${TRACK_RECORD_API_PATH} (${DATA_LICENSE_URL}).`, ...tail);
  return lines.join("\n");
}
