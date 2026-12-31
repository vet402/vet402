// ============================================================
// 売り手からの申し立ての「判定の後」の数（2026-12-06・公開頁 /x402/seller-disputes と売り手頁の節）。
//
// 各件について、今の active 掲載（host が hostSuffix に当たる物・他の公開集計と同じ operatorExclusionPredicate で
// vet402 自身の payTo を外す）の最新の L0 を 1 行だけ読み、次を数える:
//   - listings: 掲載の数
//   - failing: 最新の L0 の fail_reason が申し立ての理由コード
//   - passing: 最新の L0 の verdict が pass
//   - reprobed: 最新の L0 が effectiveFrom 以後（判定が効いてから測り直した）
//   - reprobedPassing / reprobedFailing: そのうち pass / 理由コードで fail
// SQL の形は bazaar-price-drift.ts（LEFT JOIN LATERAL で最新の 1 行）に合わせた。書き込みはしない。
// 出す物と出さない物は seller-disputes.ts の冒頭。このファイルも支払いのモジュールを import しない
// （tests/sellers-no-payment-imports.test.ts）。
// ============================================================
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { operatorExclusionPredicate } from "./operator-sql";
import { PUBLIC_READ_REVALIDATE } from "./public-read-revalidate";
import { disputesForHost, SELLER_DISPUTES, type SellerDispute } from "./seller-disputes";

export type DisputeNow = {
  listings: number;
  failing: number;
  passing: number;
  reprobed: number;
  reprobedPassing: number;
  reprobedFailing: number;
  /** 数えた掲載の最新 L0 の中で一番新しい時刻（ISO8601 UTC・無ければ null）。 */
  latestProbeAt: string | null;
};

export type PublicDispute = SellerDispute & { now: DisputeNow | null };

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  return ((raw as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
}

function isoOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** 1 件の今の数。host の接尾辞は LIKE を使わずに比べる（接尾辞の _ や % を文字のまま扱う）。 */
export async function readDisputeNow(
  db: Exec,
  d: Pick<SellerDispute, "hostSuffix" | "failReason" | "effectiveFrom" | "resourceUrls">,
): Promise<DisputeNow> {
  const suffix = d.hostSuffix.trim().toLowerCase().replace(/^\./, "");
  const since = sql`${new Date(d.effectiveFrom).toISOString()}::timestamptz`;
  // 掲載を名指しした申し立ては、その URL だけを数える（host の条件も外さない）。
  const urls = d.resourceUrls ?? [];
  const onlyUrls = urls.length > 0 ? sql`AND e.resource_url IN (${sql.join(urls.map((u) => sql`${u}`), sql`, `)})` : sql``;
  const raw = await db.execute(sql`
    WITH listed AS (
      SELECT e.id, lower(substring(e.resource_url from '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#]+)')) AS host
      FROM x402_endpoints e
      WHERE e.status = 'active' AND ${operatorExclusionPredicate("e")} ${onlyUrls}
    )
    SELECT count(*)::int AS listings,
           count(*) FILTER (WHERE p.fail_reason = ${d.failReason})::int AS failing,
           count(*) FILTER (WHERE p.verdict = 'pass')::int AS passing,
           count(*) FILTER (WHERE p.probed_at >= ${since})::int AS reprobed,
           count(*) FILTER (WHERE p.probed_at >= ${since} AND p.verdict = 'pass')::int AS reprobed_passing,
           count(*) FILTER (WHERE p.probed_at >= ${since} AND p.fail_reason = ${d.failReason})::int AS reprobed_failing,
           max(p.probed_at) AS latest_probe_at
    FROM listed l
    LEFT JOIN LATERAL (
      SELECT probed_at, verdict, fail_reason
      FROM x402_l0_probes p
      WHERE p.endpoint_id = l.id
      ORDER BY p.probed_at DESC, p.id DESC
      LIMIT 1
    ) p ON true
    WHERE l.host = ${suffix} OR right(l.host, ${suffix.length + 1}) = ${`.${suffix}`}
  `);
  const r = rowsOf(raw)[0] ?? {};
  const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
  return {
    listings: n(r.listings),
    failing: n(r.failing),
    passing: n(r.passing),
    reprobed: n(r.reprobed),
    reprobedPassing: n(r.reprobed_passing),
    reprobedFailing: n(r.reprobed_failing),
    latestProbeAt: isoOf(r.latest_probe_at),
  };
}

/** 渡した件の今の数（DB が無ければ now は null）。 */
export async function readDisputes(db: Exec | null, list: readonly SellerDispute[] = SELLER_DISPUTES): Promise<PublicDispute[]> {
  const sorted = [...list].sort((a, b) => b.receivedOn.localeCompare(a.receivedOn) || a.id.localeCompare(b.id));
  const out: PublicDispute[] = [];
  for (const d of sorted) out.push({ ...d, now: db ? await readDisputeNow(db, d) : null });
  return out;
}

/** 一覧の JSON の本体（頁と .json が同じ物を出す）。 */
export type SellerDisputesRead = { readAt: string; disputes: PublicDispute[] };

export async function readSellerDisputesFromEnv(): Promise<SellerDisputesRead | null> {
  const db = getDb();
  if (!db) return null;
  const readAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  return { readAt, disputes: await readDisputes(db) };
}

export const getSellerDisputesCached: () => Promise<SellerDisputesRead | null> = unstable_cache(
  async () => readSellerDisputesFromEnv(),
  ["observatory:seller-disputes:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

/** 申し立ての無い host は DB を読まない（キャッシュも作らない）。 */
const hostCached = unstable_cache(
  async (host: string) => {
    const db = getDb();
    const readAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    return { readAt, disputes: await readDisputes(db, disputesForHost(host)) };
  },
  ["sellers:disputes:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

export async function getSellerDisputesForHostCached(host: string): Promise<SellerDisputesRead | null> {
  if (disputesForHost(host).length === 0) return null;
  return hostCached(host.trim().toLowerCase());
}

// ---- 公開の文（数字は読んだ値から作る） ----

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function utcMinute(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function listingsWord(n: number): string {
  return n === 1 ? "listing" : "listings";
}

/** 数えた母集団の言い方（掲載を名指しした申し立ては URL）。 */
function scopeWord(d: Pick<SellerDispute, "resourceUrls">): string {
  const n = d.resourceUrls?.length ?? 0;
  if (n === 0) return "this host";
  return n === 1 ? "the disputed URL" : "the disputed URLs";
}

/** 名指しした掲載の path（表示用）。読めない URL はそのまま。 */
export function disputePaths(d: Pick<SellerDispute, "resourceUrls">): string[] {
  return (d.resourceUrls ?? []).map((u) => {
    try {
      return new URL(u).pathname;
    } catch {
      return u;
    }
  });
}

/** 受付の 1 文。 */
export function disputeReceiptSentence(d: Pick<SellerDispute, "receivedOn" | "failReason" | "atReceipt">): string {
  return `On ${d.receivedOn} the seller asked about ${d.failReason} on ${fmt(d.atReceipt.listings)} ${listingsWord(d.atReceipt.listings)}, ${fmt(d.atReceipt.failing)} failing.`;
}

/** 判定の後の文。now が無い（DB を読めなかった）ときは数を書かない。 */
export function disputeSinceSentence(d: PublicDispute, readAt: string | null): string {
  if (!d.now || !readAt) return "The checks could not be read for this rendering, so no counts after the decision are shown.";
  const n = d.now;
  const since = `Since the decision took effect at ${utcMinute(d.effectiveFrom)}`;
  const reprobed =
    n.reprobed === 0
      ? `${since}, these listings are waiting for their next check.`
      : `${since}, vet402 checked ${fmt(n.reprobed)} of them again. ${fmt(n.reprobedPassing)} now pass and ${fmt(n.reprobedFailing)} still fail on ${d.failReason}.`;
  return (
    `${reprobed} As of ${utcMinute(readAt)}, ${fmt(n.listings)} active ${listingsWord(n.listings)} match ${scopeWord(d)}: ` +
    `${fmt(n.passing)} pass and ${fmt(n.failing)} fail on ${d.failReason} by their latest check.`
  );
}
