// 網の書かれていない取引の網を、vet402 の索引（settlements）から 1 回の読みで引く。RPC は使わない。
// 2026-12-28 の実測: 索引の (tx_hash) で 1.4ms。直近 2 日の行に、2 つの網にまたがる hash は 0 件。
// 索引に入るまでに網により 1〜5 時間かかるので、払った直後は見つからないことがある。その時は網の候補を返す。
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { settlementPayerPublic } from "@/lib/observatory/blind";
import { txHashSpellings } from "@/lib/resolve/lookup";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/** 1 つに決まった時だけ CAIP-2。無い・2 つ以上・読めない時は null（どれも「網を書いて」と答える）。 */
export async function networkOfIndexedTx(transaction: string): Promise<string | null> {
  const db = getDb();
  if (!db) return null;
  try {
    const rows = rowsOf<{ chain: string }>(
      await timedDbExecute(() =>
        db.execute(sql`
          SELECT DISTINCT chain FROM settlements
          WHERE tx_hash IN (${txHashSpellings(transaction)}) AND ${sql.raw(settlementPayerPublic("payer_id"))}
          LIMIT 2`),
      ),
    );
    return rows.length === 1 ? rows[0]!.chain : null;
  } catch (error) {
    logServerErrorSafe("short_tx_network", error);
    return null;
  }
}
