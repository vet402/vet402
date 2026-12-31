// 同じ使い捨て DB を触る pg の試験ファイルを、並行に回しても 1 本ずつ通す（2026-12-14 監査 低9）。
// セッションの advisory lock を専用の 1 接続で持ち、試験の終わりに離す。getDb() の接続とは別。
import postgres from "postgres";

/** 売り手枠の表（seller_plan_*）を触る試験が共有する鍵。 */
export const SELLER_PLAN_PG_LOCK = 4_021_214;
/** protect_terms_snapshot（1 行だけの表）を触る試験が共有する鍵。 */
export const PROTECT_TERMS_PG_LOCK = 4_021_401;

export async function holdPgFileLock(url: string, key: number): Promise<() => Promise<void>> {
  const client = postgres(url, { max: 1, idle_timeout: 0, onnotice: () => {} });
  await client`SELECT pg_advisory_lock(${key})`;
  return async () => {
    try {
      await client`SELECT pg_advisory_unlock(${key})`;
    } finally {
      await client.end({ timeout: 5 });
    }
  };
}
