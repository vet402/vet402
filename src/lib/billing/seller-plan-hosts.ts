// ============================================================
// 期限の中にある売り手枠の host。測り直しの並びだけが読む。
// 入口: activeSellerPlanHosts。呼び手: l1-runner。
// 注意: 表が無いときは空。頁からは import しない。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";

type Exec = { execute(q: SQL): Promise<unknown> };

export async function activeSellerPlanHosts(db: Exec | null, now: Date = new Date()): Promise<Set<string>> {
  if (!db) return new Set();
  try {
    const rows = rowsOf<{ host: string }>(
      await db.execute(sql`
        SELECT host FROM seller_plan_grants
        WHERE period_end > ${now.toISOString()}::timestamptz
      `),
    );
    return new Set(rows.map((row) => row.host.toLowerCase()));
  } catch (error) {
    if (isMissingSchemaError(error)) return new Set();
    throw error;
  }
}
