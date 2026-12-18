// 読み取り専用。seller_page_views_daily を UTC の週（月曜始まり）と host ごとに出す。
// 書き込みはしない。
//
//   DATABASE_URL=postgresql://localhost:5432/<db> npx tsx scripts/seller-page-views-weekly.ts
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";

export type SellerPageViewWeek = { week: string; host: string; count: number };

function rowsOf(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw as Record<string, unknown>[];
  const rows = (raw as { rows?: Record<string, unknown>[] }).rows;
  return rows ?? [];
}

function weekLabel(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
  return match ? match[1] : String(value);
}

/** 週の始まり（月曜）・host・件数。表が無いときは isMissingSchemaError を投げる。 */
export async function readSellerPageViewsByWeek(): Promise<SellerPageViewWeek[]> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not set");
  const raw = await db.execute(sql`
    SELECT (day - (extract(isodow FROM day)::int - 1))::date AS week,
           host,
           sum(count)::bigint AS count
    FROM seller_page_views_daily
    GROUP BY 1, 2
    ORDER BY 1, 2
  `);
  return rowsOf(raw).map((row) => ({
    week: weekLabel(row.week),
    host: String(row.host),
    count: Number(row.count),
  }));
}

async function main() {
  try {
    const rows = await readSellerPageViewsByWeek();
    console.log("week\thost\tcount");
    for (const row of rows) console.log(`${row.week}\t${row.host}\t${row.count}`);
    process.exit(0);
  } catch (error) {
    if (isMissingSchemaError(error)) {
      console.error("seller_page_views_daily is not applied");
      process.exit(1);
    }
    throw error;
  }
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("seller-page-views-weekly.ts")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
