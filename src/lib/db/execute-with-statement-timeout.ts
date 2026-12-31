import { sql, type SQL } from "drizzle-orm";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { getDb } from "@/lib/db/client";
import type * as schema from "@/lib/db/schema";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

/** One statement with a local statement_timeout (milliseconds). */
export async function executeWithLocalStatementTimeout(db: AppDb, timeoutMs: number, query: SQL) {
  const ms = Math.max(1, Math.floor(timeoutMs));
  const setCap = sql`SELECT set_config('statement_timeout', ${String(ms)}, true)`;
  if (typeof (db as { batch?: unknown }).batch === "function") {
    const neon = db as NeonHttpDatabase<typeof schema>;
    const [, result] = await neon.batch([neon.execute(setCap), neon.execute(query)]);
    return result;
  }
  return await (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) => {
    await tx.execute(setCap);
    return await tx.execute(query);
  });
}
