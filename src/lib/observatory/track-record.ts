// ============================================================
// vet402 が支払いを送った時、中身は返ったか。直前の支払いの結果ごとに数える（2026-12-28・/track-record）。
//
// 同じ URL（resource_id = method + 正規化した URL）・同じ支払いチェーンで、vet402 が署名した支払いを送った試みを
// 時刻順に並べ、直前の結果ごとに次の結果を数える。頁・.md・GET /api/v1/track-record は readTrackRecord の 1 つの戻り値から描く。
//
// 結果（settled の行は公開面と同じ関数で分ける）:
//   delivered      deliveredPredicate（state の l1.delivered）
//   result_unseen  settledResultUnseenPredicate（202・応答なし）
//   held           inconclusiveSettledPredicate（支払い後の 4xx）
//   not_delivered  settled の残り
//   unconfirmed    settled でないが、2xx と本文が返った（delivered_no_receipt など）。中身は返ったので「返った」に入れ、件数を別に出す
//   unsettled      settled でない残り
// 母集団は state の L1 と同じ（publicPurchaseVisible・notDeliveryLedgerPurchaseSql）。自社の資金切れの行
// （notPayerUnfundedPredicate）は列に入れない。どの status が「送った」かの根拠は docs/handoffs/changes/2026-12-28-track-record.md。
//
// 直前の支払いは窓の外まで遡って引く（窓の中だけで lag を取ると、窓の前に払った URL が「初めて」に化ける）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { GATEWAY_NOT_CHARGED_EXPIRED } from "@/lib/observatory/arc-gateway-words";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { publicChainLabel } from "@/lib/observatory/chains";
import {
  ACCEPTED_NOT_DONE_HTTP,
  DELIVERED_HTTP_MAX,
  DELIVERED_HTTP_MIN,
  deliveredPredicate,
  inconclusiveSettledPredicate,
  notPayerUnfundedPredicate,
  settledResultUnseenPredicate,
} from "@/lib/observatory/delivery";
import { deliveryShareNoteMarkdown } from "@/lib/observatory/delivery-share-note";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { censusHostSql } from "@/lib/observatory/retest-sellers-sql";
import {
  TRACK_RECORD_API_PATH,
  TRACK_RECORD_CHANGES_NOTE,
  TRACK_RECORD_LIMITS,
  TRACK_RECORD_MIN_COUNT,
  TRACK_RECORD_PATH,
  TRACK_RECORD_SCOPE,
  TRACK_RECORD_TITLE,
  TRACK_RECORD_UNREAD,
} from "@/lib/observatory/track-record-copy";
import { citeAs, DATA_LICENSE_URL } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";

export const TRACK_RECORD_WINDOW_DAYS = 60;

/** 署名した支払いを売り手へ送り、もう待つものが無い status。 */
export const TRACK_RECORD_SENT_STATUSES = [
  "settled",
  "settle_failed",
  "delivered_no_receipt",
  "settle_claimed_unverifiable",
  "settle_claim_refuted",
  GATEWAY_NOT_CHARGED_EXPIRED,
] as const;
/** 結果がまだ決まっていない status（チェーンの読み直し待ち・実行中）。残りの status は、支払いを送る前に止まった試み。 */
export const TRACK_RECORD_WAITING_STATUSES = ["settle_claimed", "in_flight"] as const;

export type TrackRecordOutcome = "delivered" | "not_delivered";

export type TrackRecordVote = {
  /** 1 票ずつ持つ URL（または売り手のホスト）の数。 */
  count: number;
  /** それぞれの率の単純平均（%・小数 1 桁）。count が TRACK_RECORD_MIN_COUNT 未満なら null。 */
  meanContentCameBackPct: number | null;
};

export type TrackRecordGroup = {
  paymentsSent: number;
  contentCameBack: number;
  /** contentCameBack のうち、vet402 が支払いをチェーンで確かめられていない件数。 */
  contentCameBackPaymentNotConfirmed: number;
  noSettledPaymentFound: number;
  settledNotDelivered: number;
  settledNotJudged: { http4xx: number; resultNotSeen: number };
  /** contentCameBack / paymentsSent（%・小数 1 桁）。paymentsSent が TRACK_RECORD_MIN_COUNT 未満なら null。 */
  contentCameBackPct: number | null;
  /** 直前の支払いからの日数の中央値。直前が無ければ null。 */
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
  /** 届かなかった側の購入の HTTP。 */
  failedHttpStatus: number | null;
  /** 届かなかった側の代金が vet402 の支払元へ戻った送金の tx（索引で見つかった時だけ）。 */
  refundTx: string | null;
  recordUrl: string;
  previousRecordUrl: string;
};

/** 窓の中で、表に入れなかった試みの件数。 */
export type TrackRecordLeftOut = { stoppedBeforePayment: number; waitingForResult: number; vet402WalletUnfunded: number };

export type TrackRecord = {
  /** 1 文で引用できる答え（頁の 1 行目と同じ文字列）。 */
  answer: string;
  /** answer の直後に置く範囲の文。 */
  scope: string;
  retrievedAt: string;
  windowDays: number;
  since: string;
  afterContentCameBack: TrackRecordGroup;
  afterNoContent: TrackRecordGroup;
  noPreviousPayment: TrackRecordGroup;
  leftOut: TrackRecordLeftOut;
  /** 届いた → 届かなかった、届かなかった → 届いた（どちらも settled で判定できた組だけ）。全件・新しい順。 */
  misses: { deliveredThenNot: TrackRecordMiss[]; notDeliveredThenDelivered: TrackRecordMiss[] };
  limits: readonly string[];
};

type Db = NonNullable<ReturnType<typeof getDb>>;
type GroupKey = "after_content" | "after_no_content" | "none";

type RawGroup = {
  grp: GroupKey;
  payments: number;
  came_back: number;
  unconfirmed: number;
  unsettled: number;
  not_delivered: number;
  held: number;
  result_unseen: number;
  median_days: number | null;
  urls: number;
  url_pct: number | null;
  hosts: number;
  host_pct: number | null;
};

type RawMiss = {
  endpoint_id: string;
  prev_endpoint_id: string;
  url: string;
  network: string | null;
  prev_at: string;
  prev_outcome: TrackRecordOutcome;
  at: string;
  outcome: TrackRecordOutcome;
  failed_http: number | null;
  refund_tx: string | null;
};

type RawLeftOut = { stopped: number; waiting: number; unfunded: number };

export type TrackRecordRaw = { groups: RawGroup[]; misses: RawMiss[]; left_out: RawLeftOut };

const inList = (xs: readonly string[]) => sql.raw(xs.map((x) => `'${x}'`).join(", "));

/** 読み取り 1 本。件数・外れの一覧・入れなかった件数を同じ snapshot から返す。 */
export function trackRecordSql(since: string): SQL {
  const pu = "pu";
  const cameBackUnsettled = sql.raw(
    `pu.http_status_paid BETWEEN ${DELIVERED_HTTP_MIN} AND ${DELIVERED_HTTP_MAX} AND pu.http_status_paid <> ${ACCEPTED_NOT_DONE_HTTP} AND pu.payload_non_empty IS DISTINCT FROM false`,
  );
  return sql`
    WITH attempts AS (
      SELECT pu.id, pu.endpoint_id, pu.network, pu.attempted_at, pu.http_status_paid AS http, pu.payer, e.resource_url,
             coalesce(e.resource_id, pu.endpoint_id::text) AS url_key,
             ${censusHostSql(sql`e.resource_key`)} AS host,
             CASE WHEN pu.status IN (${inList(TRACK_RECORD_WAITING_STATUSES)}) THEN 'waiting'
                  WHEN pu.status NOT IN (${inList(TRACK_RECORD_SENT_STATUSES)}) THEN 'stopped'
                  WHEN NOT ${sql.raw(notPayerUnfundedPredicate(pu))} THEN 'unfunded'
                  ELSE 'sent' END AS kind,
             CASE WHEN ${sql.raw(deliveredPredicate(pu))} THEN 'delivered'
                  WHEN ${sql.raw(settledResultUnseenPredicate(pu))} THEN 'result_unseen'
                  WHEN ${sql.raw(inconclusiveSettledPredicate(pu))} THEN 'held'
                  WHEN pu.status = 'settled' THEN 'not_delivered'
                  WHEN ${cameBackUnsettled} THEN 'unconfirmed'
                  ELSE 'unsettled' END AS outcome,
             CASE WHEN pu.status = 'settled' THEN lower(pu.raw_response_meta->>'bodyHead') END AS body_head
      FROM x402_l1_purchases pu
      INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE ${sql.raw(publicPurchaseVisible(pu))}
        AND ${sql.raw(notDeliveryLedgerPurchaseSql(pu))}
    ),
    sent AS (
      SELECT a.*, (outcome IN ('delivered', 'unconfirmed')) AS ok,
             CASE WHEN outcome = 'not_delivered' THEN (
               SELECT min(t.tx_hash) FROM x402_payer_refund_transfers t
               WHERE t.chain = a.network AND lower(t.to_address) = lower(a.payer) AND t.block_time >= a.attempted_at
                 AND strpos(a.body_head, lower(t.tx_hash)) > 0) END AS refund_tx
      FROM attempts a WHERE kind = 'sent'
    ),
    steps AS (
      SELECT s.*, lag(ok) OVER line AS prev_ok, lag(outcome) OVER line AS prev_outcome, lag(attempted_at) OVER line AS prev_at,
             lag(endpoint_id) OVER line AS prev_endpoint_id, lag(http) OVER line AS prev_http, lag(refund_tx) OVER line AS prev_refund_tx
      FROM sent s
      WINDOW line AS (PARTITION BY url_key, network ORDER BY attempted_at, id)
    ),
    win AS (
      SELECT steps.*,
             CASE WHEN prev_ok IS NULL THEN 'none' WHEN prev_ok THEN 'after_content' ELSE 'after_no_content' END AS grp
      FROM steps WHERE attempted_at >= ${since}::timestamptz
    ),
    totals AS (
      SELECT grp, count(*)::int AS payments,
             count(*) FILTER (WHERE ok)::int AS came_back,
             count(*) FILTER (WHERE outcome = 'unconfirmed')::int AS unconfirmed,
             count(*) FILTER (WHERE outcome = 'unsettled')::int AS unsettled,
             count(*) FILTER (WHERE outcome = 'not_delivered')::int AS not_delivered,
             count(*) FILTER (WHERE outcome = 'held')::int AS held,
             count(*) FILTER (WHERE outcome = 'result_unseen')::int AS result_unseen,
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
                'endpoint_id', endpoint_id, 'prev_endpoint_id', prev_endpoint_id, 'url', resource_url, 'network', network,
                'prev_at', prev_at, 'prev_outcome', prev_outcome, 'at', attempted_at, 'outcome', outcome,
                'failed_http', CASE WHEN ok THEN prev_http ELSE http END,
                'refund_tx', CASE WHEN ok THEN prev_refund_tx ELSE refund_tx END
              ) ORDER BY attempted_at DESC, id), '[]'::jsonb)
         FROM win WHERE (prev_outcome, outcome) IN (('delivered', 'not_delivered'), ('not_delivered', 'delivered'))) AS misses,
      (SELECT jsonb_build_object(
                'stopped', count(*) FILTER (WHERE kind = 'stopped'),
                'waiting', count(*) FILTER (WHERE kind = 'waiting'),
                'unfunded', count(*) FILTER (WHERE kind = 'unfunded'))
         FROM attempts WHERE attempted_at >= ${since}::timestamptz) AS left_out`;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const round1 = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(Number(n) * 10) / 10);
/** 率（小数 1 桁）。外れが 1 件でもあれば 100.0 に丸め上げず 99.9 で止める。数が足りなければ null。 */
const share1 = (pct: number | null | undefined, count: number) => {
  const v = round1(pct);
  if (v === null || count < TRACK_RECORD_MIN_COUNT) return null;
  return v >= 100 && Number(pct) < 100 - 1e-9 ? 99.9 : v;
};
export const pctText = (n: number | null) => (n === null ? "too few to rate" : `${n.toFixed(1)}%`);
/** 秒までの UTC（ISO8601）。 */
const isoSec = (v: string) => new Date(v).toISOString().replace(/\.\d{3}Z$/, "Z");

function groupOf(g: RawGroup | undefined): TrackRecordGroup {
  const n = (v: number | undefined) => Number(v ?? 0);
  const paymentsSent = n(g?.payments);
  const contentCameBack = n(g?.came_back);
  return {
    paymentsSent,
    contentCameBack,
    contentCameBackPaymentNotConfirmed: n(g?.unconfirmed),
    noSettledPaymentFound: n(g?.unsettled),
    settledNotDelivered: n(g?.not_delivered),
    settledNotJudged: { http4xx: n(g?.held), resultNotSeen: n(g?.result_unseen) },
    contentCameBackPct: share1(paymentsSent === 0 ? null : (contentCameBack / paymentsSent) * 100, paymentsSent),
    medianDaysSincePrevious: round1(g?.median_days),
    onePerUrl: { count: n(g?.urls), meanContentCameBackPct: share1(g?.url_pct, n(g?.urls)) },
    onePerSellerHost: { count: n(g?.hosts), meanContentCameBackPct: share1(g?.host_pct, n(g?.hosts)) },
  };
}

const timesText = (g: TrackRecordGroup) =>
  `${fmt(g.contentCameBack)} of ${fmt(g.paymentsSent)} times${g.contentCameBackPct === null ? "" : ` (${pctText(g.contentCameBackPct)})`}`;

function answerOf(after: TrackRecordGroup, none: TrackRecordGroup, since: string, retrievedAt: string): string {
  const range = `From ${since.slice(0, 10)} to ${retrievedAt.slice(0, 10)} UTC`;
  if (after.paymentsSent === 0) {
    return `${range}, vet402 sent no payment to an x402 URL where its previous payment had brought the content back, so there is nothing to compare.`;
  }
  return (
    `${range}, when vet402 sent a payment to an x402 URL, the content came back ${timesText(after)} where its previous payment there had brought the content back, ` +
    `and ${timesText(none)} where no earlier vet402 payment is counted at the same URL, method and chain.`
  );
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
    failedHttpStatus: m.failed_http,
    refundTx: m.refund_tx,
    recordUrl: `${SITE_URL}/observatory/e/${m.endpoint_id}`,
    previousRecordUrl: `${SITE_URL}/observatory/e/${m.prev_endpoint_id}`,
  }));
  const afterContentCameBack = by("after_content");
  const noPreviousPayment = by("none");
  return {
    answer: answerOf(afterContentCameBack, noPreviousPayment, since, retrievedAt),
    scope: TRACK_RECORD_SCOPE,
    retrievedAt,
    windowDays: TRACK_RECORD_WINDOW_DAYS,
    since,
    afterContentCameBack,
    afterNoContent: by("after_no_content"),
    noPreviousPayment,
    leftOut: {
      stoppedBeforePayment: Number(raw.left_out.stopped),
      waitingForResult: Number(raw.left_out.waiting),
      vet402WalletUnfunded: Number(raw.left_out.unfunded),
    },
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
    | { groups: unknown; misses: unknown; left_out: unknown }
    | undefined;
  if (!row) throw new Error("track_record: no row");
  return buildTrackRecord({ groups: parsed(row.groups), misses: parsed(row.misses), left_out: parsed(row.left_out) }, since, retrievedAt);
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
  "Previous payment",
  "Next payments sent",
  "Content came back",
  "Share where content came back",
  "No settled payment found",
  "Settled and not delivered",
  "Settled and not judged",
  "Median days between",
] as const;

export const TRACK_RECORD_VOTE_HEAD = ["Previous payment", "URLs", "Mean share per URL", "Seller hosts", "Mean share per host"] as const;

function namedGroups(r: TrackRecord): [string, TrackRecordGroup][] {
  return [
    ["Content came back", r.afterContentCameBack],
    ["No content reached vet402", r.afterNoContent],
    ["None at this URL, method and chain", r.noPreviousPayment],
  ];
}

export function trackRecordRows(r: TrackRecord): string[][] {
  return namedGroups(r).map(([name, g]) => [
    name,
    fmt(g.paymentsSent),
    fmt(g.contentCameBack),
    pctText(g.contentCameBackPct),
    fmt(g.noSettledPaymentFound),
    fmt(g.settledNotDelivered),
    fmt(g.settledNotJudged.http4xx + g.settledNotJudged.resultNotSeen),
    g.medianDaysSincePrevious === null ? "n/a" : g.medianDaysSincePrevious.toFixed(1),
  ]);
}

export function trackRecordVoteRows(r: TrackRecord): string[][] {
  return namedGroups(r).map(([name, g]) => [
    name,
    fmt(g.onePerUrl.count),
    pctText(g.onePerUrl.meanContentCameBackPct),
    fmt(g.onePerSellerHost.count),
    pctText(g.onePerSellerHost.meanContentCameBackPct),
  ]);
}

/** 表 1 の下に置く、内訳と入れなかった件数の文（頁と .md が同じ文字列）。 */
export function trackRecordCountNotes(r: TrackRecord): string[] {
  const groups = namedGroups(r).map(([, g]) => g);
  const sum = (f: (g: TrackRecordGroup) => number) => fmt(groups.reduce((n, g) => n + f(g), 0));
  return [
    `Content came back includes ${sum((g) => g.contentCameBackPaymentNotConfirmed)} answers with content where vet402 could not confirm the payment on chain. The seller may not have taken it.`,
    `Settled and not judged is ${sum((g) => g.settledNotJudged.http4xx)} HTTP 4xx answers after payment and ${sum((g) => g.settledNotJudged.resultNotSeen)} results vet402 did not see.`,
    `Left out of the table in this window: ${fmt(r.leftOut.stoppedBeforePayment)} attempts that ended before vet402 sent a payment, ${fmt(r.leftOut.waitingForResult)} waiting for a result, and ${fmt(r.leftOut.vet402WalletUnfunded)} sent while vet402's own wallet had run out of funds.`,
  ];
}

export const trackRecordMissSections = (r: TrackRecord): { title: string; rows: TrackRecordMiss[] }[] => [
  { title: "Previous delivered, next not delivered", rows: r.misses.deliveredThenNot },
  { title: "Previous not delivered, next delivered", rows: r.misses.notDeliveredThenDelivered },
];

/** 片側の結果の文。届かなかった側だけ HTTP と返金を添える。 */
export const missResultText = (m: TrackRecordMiss, o: TrackRecordOutcome) =>
  o === "delivered"
    ? "delivered"
    : `not delivered (HTTP ${m.failedHttpStatus ?? "unknown"}${m.refundTx ? ", payment refunded on chain" : ""})`;

/** 前後の購入が別の掲載に付いている時だけ、前の記録も並べる。 */
export const missRecordLinks = (m: TrackRecordMiss): { label: string; url: string }[] =>
  m.previousRecordUrl === m.recordUrl
    ? [{ label: "Record", url: m.recordUrl }]
    : [
        { label: "Record", url: m.recordUrl },
        { label: "Previous record", url: m.previousRecordUrl },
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
    r.scope,
    "",
    `Read at ${r.retrievedAt}. Window: ${r.windowDays} days.`,
    "",
    "## 1. The next payment, by the result of the previous one",
    "",
    ...mdTable(TRACK_RECORD_TABLE_HEAD, trackRecordRows(r)),
    "",
    ...trackRecordCountNotes(r).map((n) => `- ${n}`),
    "",
    "## 2. One vote per URL and per seller host",
    "",
    ...mdTable(TRACK_RECORD_VOTE_HEAD, trackRecordVoteRows(r)),
    "",
    "## 3. Where the result changed",
    "",
    TRACK_RECORD_CHANGES_NOTE,
  ];
  for (const s of trackRecordMissSections(r)) {
    lines.push("", `### ${s.title} (${fmt(s.rows.length)})`, "");
    if (s.rows.length === 0) lines.push("None in this window.");
    else
      lines.push(
        ...mdTable(
          ["Next purchase", "URL", "Chain", "Previous purchase", "Record"],
          s.rows.map((m) => [
            `${m.nextAt} ${missResultText(m, m.nextOutcome)}`,
            `\`${mdSafeUrl(m.url)}\``,
            missChain(m),
            `${m.previousAt} ${missResultText(m, m.previousOutcome)}`,
            missRecordLinks(m).map((l) => l.url).join(" "),
          ]),
        ),
      );
  }
  lines.push("", "## 4. How vet402 counts", "", ...r.limits.map((l) => `- ${l}`), "", deliveryShareNoteMarkdown(TRACK_RECORD_PATH));
  lines.push("", trackRecordCite(r), "", `Source: ${SITE_URL}${TRACK_RECORD_API_PATH} (${DATA_LICENSE_URL}).`, ...tail);
  return lines.join("\n");
}
