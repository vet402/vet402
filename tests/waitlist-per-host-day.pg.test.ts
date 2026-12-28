// 申し込みは host ごと・UTC の日ごとに 1 行残る（2026-12-29）。TEST_DATABASE_URL が要る。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const EMAIL = "keeps@waitlist-day.test";

if (!TEST_DB) {
  test("waitlist per host and day pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("a second host, a second day and a second kind are kept; the same host on the same day is one row", async () => {
    const migrate = () =>
      execFileSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-q", "-f", "scripts/sql/2026-12-29-waitlist-per-host-day.sql"]);
    migrate();
    migrate(); // 2 回流しても同じ
    const priorProxy = process.env.PROXY_HEADER_SOURCE;
    process.env.PROXY_HEADER_SOURCE = "generic";
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { POST } = await import("@/app/api/v1/waitlist/route");
    const db = getDb()!;
    let n = 0;
    const ask = async (body: Record<string, unknown>) => {
      n += 1;
      const res = await POST(
        new NextRequest("http://localhost/api/v1/waitlist", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${n}` },
          body: JSON.stringify({ email: EMAIL, ...body }),
        }),
      );
      assert.equal(res.status, 201);
      return res.json();
    };
    const rows = async () => {
      const raw = (await db.execute(
        sql`SELECT interest, split_part(coalesce(note, ''), chr(10), 1) AS head FROM waitlist_entries WHERE email = ${EMAIL} ORDER BY created_at, head`,
      )) as unknown as { rows?: { interest: string; head: string }[] };
      return (raw.rows ?? (raw as unknown as { interest: string; head: string }[])).map((r) => `${r.interest} ${r.head}`);
    };
    const wipe = () => db.execute(sql`DELETE FROM waitlist_entries WHERE email = ${EMAIL}`);
    await wipe();
    try {
      const first = await ask({ interest: "seller_retest", host: "one.example.com", note: "a" });
      const again = await ask({ interest: "seller_retest", host: "one.example.com", note: "b" });
      assert.deepEqual(again, first, "the answer does not tell whether a row was already there");
      assert.deepEqual(await rows(), ["seller_retest host=one.example.com"]);

      await ask({ interest: "seller_retest", host: "two.example.com" });
      await ask({ interest: "seller_watch", host: "one.example.com" });
      assert.equal((await rows()).length, 3);

      // 前の日に送った人が、今日また頼める。
      await db.execute(sql`UPDATE waitlist_entries SET created_at = created_at - interval '1 day' WHERE email = ${EMAIL}`);
      await ask({ interest: "seller_retest", host: "one.example.com" });
      assert.equal((await rows()).filter((r) => r === "seller_retest host=one.example.com").length, 2);

      // host の無い申し込みは、その日の 1 行にまとまる（自由文の違いでは増やさない）。
      await ask({ interest: "risk_data", note: "x" });
      await ask({ interest: "risk_data", note: "y" });
      assert.equal((await rows()).filter((r) => r.startsWith("risk_data")).length, 1);
    } finally {
      await wipe();
      if (priorProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
      else process.env.PROXY_HEADER_SOURCE = priorProxy;
    }
  });
}
