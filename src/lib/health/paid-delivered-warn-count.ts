// ============================================================
// 直近 30 日に払って届き L2 が conform なのに WARN の掲載数（理由コード別・読むだけ）。
// monitor-health（runDeepHealthChecks）が毎日 1 行で載せる。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { decide } from "@/lib/decision/decide";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { rowsOf } from "@/lib/settlements/upsert";

const ALLOW_NEUTRAL = new Set([
  "l0_pass",
  "l1_delivered",
  "l2_conform",
  "l2_conform_no_required_keys",
  "l2_undeclared",
]);

function primaryWarnReason(codes: readonly string[]): string {
  for (const c of codes) {
    if (!ALLOW_NEUTRAL.has(c)) return c;
  }
  return "other";
}

export type PaidDeliveredL2ConformWarnCounts = {
  total: number;
  byReason: Record<string, number>;
  scanned: number;
  budgetExceeded: boolean;
};

/**
 * SQL で「30 日以内に配達が 1 件以上」の掲載 id を拾い、decide で WARN かつ facts.l2.status = conform を数える。
 * 予算と件数上限で打ち切る（monitor-health 用）。
 */
export async function readPaidDeliveredL2ConformWarnCounts(opts?: {
  budgetMs?: number;
  limit?: number;
}): Promise<PaidDeliveredL2ConformWarnCounts> {
  const db = getDb();
  if (!db) return { total: 0, byReason: {}, scanned: 0, budgetExceeded: false };
  const limit = opts?.limit ?? 200;
  const deadline = Date.now() + (opts?.budgetMs ?? 20_000);
  const deliveredSql = deliveredPredicate("pu");
  const ids = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT e.id::text AS id
      FROM x402_endpoints e
      WHERE EXISTS (
        SELECT 1 FROM x402_l1_purchases pu
        WHERE pu.endpoint_id = e.id
          AND pu.attempted_at > now() - interval '30 days'
          AND ${sql.raw(deliveredSql)}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      )
      ORDER BY (
        SELECT max(pu.attempted_at) FROM x402_l1_purchases pu
        WHERE pu.endpoint_id = e.id
          AND pu.attempted_at > now() - interval '30 days'
          AND ${sql.raw(deliveredSql)}
          AND ${sql.raw(publicPurchaseVisible("pu"))}
      ) DESC NULLS LAST
      LIMIT ${limit}
    `),
  ).map((r) => r.id);

  const byReason: Record<string, number> = {};
  let total = 0;
  let scanned = 0;
  let budgetExceeded = false;
  for (const id of ids) {
    if (Date.now() > deadline) {
      budgetExceeded = true;
      break;
    }
    scanned += 1;
    const decision = await decide({
      observatoryId: id,
      role: "payer",
      operatorBlacklist: false,
      skipScore: true,
      callerMaterial: null,
    });
    if (!decision || decision.role !== "payer") continue;
    const f = decision.facts;
    if (!("l2" in f)) continue;
    if (f.l2.status !== "conform" || f.l1.n_delivered < 1 || decision.recommendation !== "WARN") continue;
    total += 1;
    const key = primaryWarnReason(decision.reason_codes);
    byReason[key] = (byReason[key] ?? 0) + 1;
  }
  return { total, byReason, scanned, budgetExceeded };
}

/** monitor-health の checks 用 1 行（total と理由別件数）。 */
export function formatPaidDeliveredL2ConformWarnCheck(c: PaidDeliveredL2ConformWarnCounts): string {
  const parts = Object.entries(c.byReason)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k}=${n}`);
  const tail = c.budgetExceeded ? ",budget_exceeded" : "";
  return `total=${c.total},scanned=${c.scanned}${parts.length > 0 ? `,${parts.join(",")}` : ""}${tail}`;
}