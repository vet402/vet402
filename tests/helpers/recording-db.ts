// ============================================================
// 文を数え・記録する DB（2026-12-22 費用の第2段）。
//
// drizzle の pg-proxy で本物の drizzle の db を作り、出ていく SQL を 1 文ずつ log に残してから runner に渡す。
// db.execute(sql`…`) も db.select()… も同じ口を通るので、1 回の読みで何本の文が出るかを数えられる。
//   - emptyRunner: DB なし（npm test 用）。全部の文に 0 行を返す。
//   - postgresRunner: 手元の Postgres に流す（*.pg.test.ts 用）。rewrite で文を書き換えてから流せる（前と後の比較）。
// ============================================================
import { drizzle } from "drizzle-orm/pg-proxy";
import type { Sql } from "postgres";
import * as schema from "@/lib/db/schema";

export type RecordedQuery = { sql: string; params: unknown[]; method: string };
export type ProxyRunner = (sql: string, params: unknown[], method: string) => Promise<{ rows: unknown[] }>;

export function recordingDb(runner: ProxyRunner) {
  const log: RecordedQuery[] = [];
  const db = drizzle(
    async (sqlText, params, method) => {
      log.push({ sql: sqlText, params, method });
      return runner(sqlText, params, method);
    },
    { schema },
  );
  return { db, log };
}

export const emptyRunner: ProxyRunner = async () => ({ rows: [] });

/** postgres-js の client に流す。select（method all）は値の配列、execute は行のオブジェクトで返す（pg-proxy の約束）。 */
export function postgresRunner(client: Sql, rewrite?: (sql: string) => string): ProxyRunner {
  return async (sqlText, params, method) => {
    const text = rewrite ? rewrite(sqlText) : sqlText;
    const p = params as never[];
    if (method === "all" || method === "values") return { rows: await client.unsafe(text, p).values() };
    return { rows: [...(await client.unsafe(text, p))] };
  };
}
