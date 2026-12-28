// ============================================================
// 失敗の辞典の件数: vet402 の購入の記録で、支払いつきの要求への答えにその文があった回数（直近 60 日）。
// 入口: X402_ERROR_WINDOW_DAYS、readX402ErrorCounts、getX402ErrorCountsCached。文にするのは count-sentence.ts。
//
// 数え方:
//   - 本文は先頭 500 文字だけ保存している（l1-runner.ts の bodyHead）。ヘッダは保存していないので数えられない。
//   - bodyHead は支払いつきの要求への答えにだけ在る。phase は古い settled の行に無いので、絞り込みに使わない。
//   - 伏せる決まりの購入は publicPurchaseVisible で外し、vet402 自身の payTo は operatorExclusionPredicate で外す。
//   - 文は語の切れ目で当てる（別のもっと長いエラー名を数えない）。needles に正規表現の記号を入れない。
//   - 掲載が多くても受取先が 1 つのことがあるので、受取先の数を一緒に返す。
//   - 売り手の名は読まない・出さない。購入の件数・掲載の数・受取先の数・鎖で着金を確かめた数だけ。
// 読めない時は null。頁は数を書かずに「読めなかった」と書く。
// ============================================================
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { ACCEPTED_NOT_DONE_HTTP, DELIVERED_HTTP_MAX, DELIVERED_HTTP_MIN } from "@/lib/observatory/delivery";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { X402_ERRORS, type X402Error } from "./catalog";

export const X402_ERROR_WINDOW_DAYS = 60;

export type X402ErrorSeen = { payments: number; listings: number; payees: number; settled: number };
export type X402ErrorCounts = { from: string; readAt: string; bySlug: Record<string, X402ErrorSeen> };

type Exec = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  return ((raw as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

export async function readX402ErrorCounts(
  db: Exec,
  now: Date = new Date(),
  errors: readonly X402Error[] = X402_ERRORS,
): Promise<X402ErrorCounts> {
  const from = new Date(now.getTime() - X402_ERROR_WINDOW_DAYS * 86_400_000);
  const needles = errors.flatMap((e) => (e.count.kind === "body" ? e.count.needles.map((n) => ({ slug: e.slug, needle: n })) : []));
  const values = sql.join(
    needles.map((n) => sql`(${n.slug}::text, ${n.needle}::text)`),
    sql`, `,
  );
  const raw = await db.execute(sql`
    WITH paid AS (
      SELECT pu.id, pu.endpoint_id, pu.status, pu.http_status_paid,
             (pu.settlement_verified IS TRUE) AS on_chain,
             CASE WHEN pu.pay_to LIKE '0x%' THEN lower(pu.pay_to) ELSE pu.pay_to END AS payee,
             coalesce(pu.raw_response_meta->>'bodyHead', '') AS body
      FROM x402_l1_purchases pu
      WHERE pu.attempted_at > ${iso(from)}::timestamptz
        AND pu.attempted_at <= ${iso(now)}::timestamptz
        AND ${operatorExclusionPredicate("pu")}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
    ),
    needle(slug, needle) AS (VALUES ${values}),
    hit AS (
      SELECT DISTINCT n.slug, p.id, p.endpoint_id, p.payee, p.on_chain
      FROM paid p JOIN needle n ON strpos(p.body, n.needle) > 0
        AND p.body ~ ('(^|[^A-Za-z0-9_])' || n.needle || '($|[^A-Za-z0-9_])')
      UNION ALL
      SELECT 'settled_not_2xx', p.id, p.endpoint_id, p.payee, p.on_chain
      FROM paid p
      WHERE p.status = 'settled' AND p.on_chain AND p.http_status_paid IS NOT NULL
        AND (p.http_status_paid NOT BETWEEN ${DELIVERED_HTTP_MIN} AND ${DELIVERED_HTTP_MAX}
             OR p.http_status_paid = ${ACCEPTED_NOT_DONE_HTTP})
      UNION ALL
      SELECT 'settled_input_error', p.id, p.endpoint_id, p.payee, p.on_chain
      FROM paid p
      WHERE p.status = 'settled' AND p.on_chain AND p.http_status_paid IN (400, 422)
    )
    SELECT slug, count(*)::int AS payments, count(DISTINCT endpoint_id)::int AS listings,
           count(DISTINCT payee)::int AS payees,
           count(*) FILTER (WHERE on_chain)::int AS settled
    FROM hit GROUP BY slug
  `);
  const found = new Map(rowsOf(raw).map((r) => [String(r.slug), r]));
  const bySlug: Record<string, X402ErrorSeen> = {};
  for (const e of errors) {
    if (e.count.kind === "buyer_side") continue;
    const r = found.get(e.count.kind === "body" ? e.slug : e.count.kind);
    bySlug[e.slug] = { payments: Number(r?.payments ?? 0), listings: Number(r?.listings ?? 0), payees: Number(r?.payees ?? 0), settled: Number(r?.settled ?? 0) };
  }
  return { from: iso(from), readAt: iso(now), bySlug };
}

export const getX402ErrorCountsCached: () => Promise<X402ErrorCounts | null> = unstable_cache(
  async () => {
    const db = getDb();
    return db ? readX402ErrorCounts(db) : null;
  },
  ["x402-errors:counts:v2"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);
