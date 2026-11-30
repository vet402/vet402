// 出品の「自動アクセス禁止」印の読み出し（Integrity 1.3 PR1 — 購入側は PR2 で使う）。
import { eq } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { x402Endpoints } from "@/lib/db/schema";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

/** 列が無い DB では false（migration 前の本番）。 */
export async function isAutomatedAccessProhibited(db: Pick<AppDb, "select">, endpointId: string): Promise<boolean> {
  try {
    const rows = await db
      .select({ v: x402Endpoints.automatedAccessProhibited })
      .from(x402Endpoints)
      .where(eq(x402Endpoints.id, endpointId))
      .limit(1);
    return rows[0]?.v === true;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}