// 手元の Postgres を Neon の HTTP の受け口に見せる（neonConfig.fetchFunction に渡す）。
// Neon と同じ形で返す: 値は全部文字列か null の配列、型は dataTypeID、まとめた 1 回は読み取り専用の 1 トランザクション、
// SQL の誤りは status 400 と message・code。
import { neon, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import postgres from "postgres";
import * as schema from "@/lib/db/schema";
import { batchingNeonClient } from "@/lib/db/read-batch";

type Payload = { query: string; params?: unknown[] };

const asIs = (oid: number) => ({ to: oid, from: [oid], serialize: (v: unknown) => String(v), parse: (v: string) => v });

export function neonHttpLocal(url: string) {
  const pg = postgres(url, {
    max: 4,
    onnotice: () => {},
    fetch_types: false,
    // Neon は引数を文字列で送る。postgres-js に形を変えさせない。
    types: Object.fromEntries([16, 114, 1082, 1114, 1184, 3802].map((oid) => [`t${oid}`, asIs(oid)])) as never,
  });
  /** 1 回の HTTP ごとの文の数。 */
  const calls: number[] = [];
  /** 1 回の HTTP ごとの文と、読み取り専用のまとめだったか。 */
  const sent: { queries: string[]; readOnly: boolean }[] = [];
  const control: { delayBatchMs: number; failBatch: boolean; refuse: ((query: string) => boolean) | null; code: string } = { delayBatchMs: 0, failBatch: false, refuse: null, code: "XX000" };
  const one = async (sql: postgres.Sql, { query, params }: Payload) => {
    if (control.refuse?.(query)) throw Object.assign(new Error("refused by the test"), { code: control.code });
    const rows = await sql.unsafe(query, (params ?? []) as never[]).raw();
    return {
      command: rows.command ?? "SELECT",
      rowCount: rows.count ?? rows.length,
      fields: (rows.columns ?? []).map((c) => ({ name: c.name, dataTypeID: c.type })),
      rows: (rows as unknown as (Buffer | null)[][]).map((r) => r.map((v) => (v === null ? null : v.toString()))),
    };
  };
  const fetchFunction = async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    const body = JSON.parse(init.body) as Payload & { queries?: Payload[] };
    calls.push(body.queries?.length ?? 1);
    sent.push({ queries: (body.queries ?? [body]).map((q) => q.query), readOnly: init.headers["Neon-Batch-Read-Only"] === "true" });
    try {
      if (!body.queries) return Response.json(await one(pg, body));
      if (control.delayBatchMs) await new Promise((r) => setTimeout(r, control.delayBatchMs));
      if (control.failBatch) return new Response("upstream", { status: 502 });
      const results = await pg.begin(init.headers["Neon-Batch-Read-Only"] === "true" ? "read only" : "", async (tx) => {
        const out = [];
        for (const q of body.queries!) out.push(await one(tx as unknown as postgres.Sql, q));
        return out;
      });
      return Response.json({ results });
    } catch (e) {
      const { message, code } = e as { message: string; code?: string };
      return Response.json({ message, code }, { status: 400 });
    }
  };
  const fetchBefore = neonConfig.fetchFunction;
  neonConfig.fetchFunction = fetchFunction;
  const client = () => batchingNeonClient(neon("postgresql://u:p@ep-local-test.us-east-2.aws.neon.tech/db"));
  const db = drizzle(client(), { schema });
  const close = async () => {
    neonConfig.fetchFunction = fetchBefore;
    await pg.end({ timeout: 5 });
  };
  return { db, client, pg, calls, sent, control, close };
}
