// ============================================================
// CDP Bazaar の掲載価格と、実際の 402 の価格のずれ（2026-12-06・公開頁 /x402/bazaar-price-drift）。
//
// 母集団: x402_endpoints の source = 'cdp_bazaar'・status = 'active'・price_amount あり（vet402 自身の payTo と依頼レーンの
// 写しは外す。他の公開集計と同じ operatorExclusionPredicate）。各掲載の最新の L0（x402_l0_probes）を 1 行だけ読む。
//
// **L0 の fail_reason（price_mismatch）には頼らない。** 価格の判定規則は別の作業で変わりうる（例: 「掲載以下は一致」）。
// この頁は raw_response_meta.declared（掲載の額・資産・網）と offered（402 の accepts の先頭 4 件）を直接比べて、
// 同じ・高い・安い・資産か網が違う、を数える。規則が変わっても、額を比べた数字の意味は変わらない。
//
// 限界（頁にも書く）: l0-probe.ts は declared / offered を「価格か受取先・網が食い違ったとき」だけ残す。両方を残さずに
// 通った 402 は「その時の規則で掲載の額と一致した」としか読めないので、matches に数える。規則が「掲載以下は一致」に
// 変わり、安い 402 を額を残さずに通すようになると、その分は matches に入る（安いの件数が減る）。それを避けるには
// l0-probe.ts が一致の時も declared / offered を残す必要がある（この頁の担当外・価格の判定は触らない）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { toCaip2 } from "./chains";
import { operatorExclusionPredicate } from "./operator-sql";

export type DriftClass =
  | "matches"
  | "higher"
  | "lower"
  | "asset_or_network"
  | "no_402"
  | "unreadable_402"
  | "amount_not_stored"
  | "not_read";

/** 頁の表の順。not_read は「測れた掲載」に入れない。 */
export const MEASURED_CLASSES: readonly Exclude<DriftClass, "not_read">[] = [
  "matches",
  "higher",
  "lower",
  "asset_or_network",
  "no_402",
  "unreadable_402",
  "amount_not_stored",
];

export const DRIFT_CLASS_LABEL: Readonly<Record<DriftClass, string>> = {
  matches: "Same price as the listing",
  higher: "Live 402 asks more than the listing",
  lower: "Live 402 asks less than the listing",
  asset_or_network: "Live 402 names another asset or network",
  no_402: "No 402 (the server answered with another status)",
  unreadable_402: "402 without readable payment terms",
  amount_not_stored: "Price differed, amounts not stored (older probe)",
  not_read: "Not read (timeout, DNS, TLS or rate limit)",
};

export type ProbePriceFacts = {
  /** null = 最新の L0 が無い（まだ測っていない）。 */
  probed: boolean;
  httpStatus: number | null;
  has402Challenge: boolean | null;
  acceptsValid: boolean | null;
  priceConsistent: boolean | null;
  declared: unknown;
  offered: unknown;
};

type Terms = { amount: string | null; asset: string | null; network: string | null };

function termsOf(v: unknown): Terms | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const str = (x: unknown): string | null => (typeof x === "string" && x !== "" ? x : typeof x === "number" ? String(x) : null);
  return { amount: str(o.amount), asset: str(o.asset), network: str(o.network) };
}

const DIGITS = /^[0-9]{1,40}$/;

/**
 * 掲載（declared）と 402（offered）を額で比べる。L0 の判定語は使わない。
 *   - offered のうち資産（大小無視）と網（CAIP-2 に寄せる）が掲載と同じ物だけを比べる。無ければ asset_or_network。
 *   - そのどれかの額が掲載と同じなら matches。無ければ一番安い額が掲載より高いか安いか。
 *   - 額が整数の文字列でなければ比べられないので amount_not_stored。
 */
export function comparePriceTerms(declaredRaw: unknown, offeredRaw: unknown): Exclude<DriftClass, "no_402" | "unreadable_402" | "not_read"> {
  const declared = termsOf(declaredRaw);
  const offered = Array.isArray(offeredRaw) ? offeredRaw.map(termsOf).filter((t): t is Terms => t !== null) : [];
  if (!declared || offered.length === 0) return "amount_not_stored";
  const wantAsset = declared.asset?.toLowerCase() ?? null;
  const wantNet = declared.network ? (toCaip2(declared.network) ?? declared.network) : null;
  const same = offered.filter(
    (o) =>
      (wantAsset === null || o.asset?.toLowerCase() === wantAsset) &&
      (wantNet === null || (o.network ? (toCaip2(o.network) ?? o.network) : null) === wantNet),
  );
  if (same.length === 0) return "asset_or_network";
  if (declared.amount === null) return "matches";
  if (!DIGITS.test(declared.amount)) return "amount_not_stored";
  const want = BigInt(declared.amount);
  const amounts = same.map((o) => o.amount).filter((a): a is string => a !== null && DIGITS.test(a)).map((a) => BigInt(a));
  if (amounts.length === 0) return "amount_not_stored";
  if (amounts.some((a) => a === want)) return "matches";
  const min = amounts.reduce((m, a) => (a < m ? a : m));
  return min > want ? "higher" : "lower";
}

/** 1 掲載の最新の L0 を 1 つの区分に落とす。 */
export function classifyProbe(p: ProbePriceFacts): DriftClass | null {
  if (!p.probed) return null;
  if (p.httpStatus === null || p.httpStatus === 429) return "not_read";
  if (p.httpStatus !== 402) return "no_402";
  if (p.declared != null && p.offered != null) return comparePriceTerms(p.declared, p.offered);
  if (p.has402Challenge !== true || p.acceptsValid !== true) return "unreadable_402";
  if (p.priceConsistent === false) return "amount_not_stored";
  return "matches";
}

export type DriftCounts = Record<DriftClass, number> & { measured: number };

export function emptyCounts(): DriftCounts {
  return {
    matches: 0,
    higher: 0,
    lower: 0,
    asset_or_network: 0,
    no_402: 0,
    unreadable_402: 0,
    amount_not_stored: 0,
    not_read: 0,
    measured: 0,
  };
}

function addTo(c: DriftCounts, cls: DriftClass, n: number): void {
  c[cls] += n;
  if (cls !== "not_read") c.measured += n;
}

export type PayToDrift = {
  payTo: string;
  /** その payTo の掲載で一番多いホスト（表示用）。 */
  host: string | null;
  measured: number;
  higher: number;
  lower: number;
  assetOrNetwork: number;
};

export type WeekDrift = { weekStart: string } & DriftCounts;

export type BazaarPriceDrift = {
  /** 母集団（掲載数・測る前も含む）。 */
  listed: number;
  /** 最新の L0 がまだ無い掲載。 */
  notProbed: number;
  current: DriftCounts;
  topPayTos: PayToDrift[];
  weekly: WeekDrift[];
  /** 最新の L0 の中で一番新しい時刻（ISO8601 UTC・無ければ null）。 */
  latestProbeAt: string | null;
};

export type DriftGroupRow = ProbePriceFacts & { payTo: string | null; host: string | null; n: number };

export const TOP_PAYTO_LIMIT = 10;

/** SQL の束ね行から数字を組む（DB 無しで試験できるように分けた）。 */
export function summarizeDrift(rows: readonly DriftGroupRow[]): Omit<BazaarPriceDrift, "weekly" | "latestProbeAt"> {
  const current = emptyCounts();
  let listed = 0;
  let notProbed = 0;
  const byPayTo = new Map<string, PayToDrift & { hosts: Map<string, number> }>();
  for (const r of rows) {
    listed += r.n;
    const cls = classifyProbe(r);
    if (cls === null) {
      notProbed += r.n;
      continue;
    }
    addTo(current, cls, r.n);
    if (cls === "not_read" || !r.payTo) continue;
    const key = r.payTo.toLowerCase();
    let agg = byPayTo.get(key);
    if (!agg) {
      agg = { payTo: r.payTo, host: null, measured: 0, higher: 0, lower: 0, assetOrNetwork: 0, hosts: new Map() };
      byPayTo.set(key, agg);
    }
    agg.measured += r.n;
    if (cls === "higher") agg.higher += r.n;
    if (cls === "lower") agg.lower += r.n;
    if (cls === "asset_or_network") agg.assetOrNetwork += r.n;
    if (r.host) agg.hosts.set(r.host, (agg.hosts.get(r.host) ?? 0) + r.n);
  }
  const topPayTos = [...byPayTo.values()]
    .filter((a) => a.higher + a.lower + a.assetOrNetwork > 0)
    .map(({ hosts, ...a }) => ({
      ...a,
      host: [...hosts.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? null,
    }))
    .sort(
      (x, y) =>
        y.higher + y.lower + y.assetOrNetwork - (x.higher + x.lower + x.assetOrNetwork) ||
        y.measured - x.measured ||
        x.payTo.localeCompare(y.payTo),
    )
    .slice(0, TOP_PAYTO_LIMIT);
  return { listed, notProbed, current, topPayTos };
}

export const DRIFT_WEEKS = 8;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  return ((raw as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const bool = (v: unknown): boolean | null => (v === null || v === undefined ? null : Boolean(v));

function factsOf(r: Record<string, unknown>): ProbePriceFacts {
  return {
    probed: r.probed === true,
    httpStatus: num(r.http_status),
    has402Challenge: bool(r.has_402_challenge),
    acceptsValid: bool(r.accepts_valid),
    priceConsistent: bool(r.price_consistent),
    declared: r.declared ?? null,
    offered: r.offered ?? null,
  };
}

function isoOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

/**
 * 今の数字と、直近 DRIFT_WEEKS 週（UTC の月曜始まり）の数字を読む。週の数字は「今の掲載」それぞれについて、その週の中の
 * 最後の L0 を 1 行読む（掲載の出入りは過去に遡らない）。書き込みはしない。
 */
export async function readBazaarPriceDrift(db: Exec): Promise<BazaarPriceDrift> {
  const listed = sql`
    SELECT e.id, e.pay_to, lower(substring(e.resource_url from '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#]+)')) AS host
    FROM x402_endpoints e
    WHERE e.source = 'cdp_bazaar' AND e.status = 'active' AND e.price_amount IS NOT NULL
      AND ${operatorExclusionPredicate("e")}
  `;
  const currentRaw = await db.execute(sql`
    WITH listed AS (${listed})
    SELECT l.pay_to, l.host,
           (p.probed_at IS NOT NULL) AS probed,
           p.http_status, p.has_402_challenge, p.accepts_valid, p.price_consistent,
           p.raw_response_meta->'declared' AS declared,
           p.raw_response_meta->'offered' AS offered,
           max(p.probed_at) AS latest_probe_at,
           count(*)::int AS n
    FROM listed l
    LEFT JOIN LATERAL (
      SELECT probed_at, http_status, has_402_challenge, accepts_valid, price_consistent, raw_response_meta
      FROM x402_l0_probes p
      WHERE p.endpoint_id = l.id
      ORDER BY p.probed_at DESC, p.id DESC
      LIMIT 1
    ) p ON true
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9
  `);
  const groups = rowsOf(currentRaw);
  const summary = summarizeDrift(
    groups.map((r) => ({
      ...factsOf(r),
      payTo: typeof r.pay_to === "string" ? r.pay_to : null,
      host: typeof r.host === "string" ? r.host : null,
      n: Number(r.n),
    })),
  );
  let latestProbeAt: string | null = null;
  for (const r of groups) {
    const at = isoOf(r.latest_probe_at);
    if (at && (latestProbeAt === null || at > latestProbeAt)) latestProbeAt = at;
  }

  const weeklyRaw = await db.execute(sql`
    WITH listed AS (${listed}),
    weeks AS (
      SELECT generate_series(
        (date_trunc('week', now() AT TIME ZONE 'UTC') - make_interval(weeks => ${DRIFT_WEEKS - 1}::int)) AT TIME ZONE 'UTC',
        date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
        interval '1 week'
      ) AS ws
    )
    SELECT w.ws AS week_start,
           true AS probed,
           p.http_status, p.has_402_challenge, p.accepts_valid, p.price_consistent,
           p.raw_response_meta->'declared' AS declared,
           p.raw_response_meta->'offered' AS offered,
           count(*)::int AS n
    FROM weeks w
    CROSS JOIN listed l
    JOIN LATERAL (
      SELECT http_status, has_402_challenge, accepts_valid, price_consistent, raw_response_meta
      FROM x402_l0_probes p
      WHERE p.endpoint_id = l.id AND p.probed_at >= w.ws AND p.probed_at < w.ws + interval '1 week'
      ORDER BY p.probed_at DESC, p.id DESC
      LIMIT 1
    ) p ON true
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
  `);
  const byWeek = new Map<string, DriftCounts>();
  for (const r of rowsOf(weeklyRaw)) {
    const week = isoOf(r.week_start)?.slice(0, 10);
    if (!week) continue;
    const cls = classifyProbe(factsOf(r));
    if (cls === null) continue;
    let c = byWeek.get(week);
    if (!c) {
      c = emptyCounts();
      byWeek.set(week, c);
    }
    addTo(c, cls, Number(r.n));
  }
  const weekly = [...byWeek.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([weekStart, c]) => ({ weekStart, ...c }));

  return { ...summary, weekly, latestProbeAt };
}

/** DB が無い（試験・ビルド）ときは null。 */
export async function readBazaarPriceDriftFromEnv(): Promise<BazaarPriceDrift | null> {
  const db = getDb();
  if (!db) return null;
  return readBazaarPriceDrift(db);
}

/** 頁の先頭の 1 文（数字は読んだ値から作る。固定の値を書かない）。 */
export function driftHeadlineSentence(d: BazaarPriceDrift, readAt: string): string {
  const c = d.current;
  const when = `${readAt.slice(0, 10)} ${readAt.slice(11, 16)} UTC`;
  if (c.measured === 0) {
    return `As of ${when}, vet402 had no readable unpaid check of an active CDP Bazaar listing with a price.`;
  }
  return (
    `As of ${when}, vet402 read the live 402 of ${c.measured.toLocaleString("en-US")} active CDP Bazaar listings with a price. ` +
    `${c.matches.toLocaleString("en-US")} asked the listed price, ${c.higher.toLocaleString("en-US")} asked more, ` +
    `${c.lower.toLocaleString("en-US")} asked less, and ${c.asset_or_network.toLocaleString("en-US")} named another asset or network.`
  );
}
