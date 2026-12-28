// 記録の頁の文字だけの版（/observatory/e/<id>.md）を、proxy から route まで本物の表で通す（2026-12-28）。
// Run: createdb -T vouch_test vouch_aientry && TEST_DATABASE_URL=postgres://localhost/vouch_aientry npx tsx --test --test-force-exit tests/ai-entry-record.pg.test.ts
import "./helpers/css-module-stub";
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("record as text (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("名指しの .md は、頁と同じ判定・件数・購入を 2,000 トークンまでの文字で返す", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { WORLDS, seedWorld } = await import("./parity-worlds");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { readRecordPageData } = await import("@/lib/observatory/record-page-cached-reads");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const { proxy } = await import("@/proxy");
    const route = await import("@/app/md/observatory/e/[id]/route");
    const db = getDb()!;
    __setCheckSellerCacheForTests(((fn: unknown) => fn) as never);
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases`);
    const ids = [...Object.values(await seedWorld(WORLDS.find((w) => w.id === "W7")!, new Date())), ...Object.values(await seedWorld(WORLDS.find((w) => w.id === "W1")!, new Date()))] as string[];
    const read = async (id: string) => {
      const to = (await proxy(new NextRequest(`https://vet402.com/observatory/e/${id}.md`, { headers: { "x-real-ip": "203.0.113.9" } }))).headers.get("x-middleware-rewrite");
      assert.equal(to, `https://vet402.com/md/observatory/e/${id}`);
      return route.GET(new Request(to!), { params: Promise.resolve({ id }) });
    };
    assert.ok(ids.length >= 2);
    for (const id of ids) {
      const data = (await readRecordPageData(id))!;
      const check = await readRecordPageCheck(data.detail.endpoint.resourceUrl, { observatoryId: id, method: data.detail.endpoint.method ?? undefined });
      const res = await read(id);
      const md = await res.text();
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type")!, /^text\/markdown/);
      assert.equal(res.headers.get("x-robots-tag"), "noindex");
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.ok(md.length / 3.3 <= 2000, `${md.length / 3.3}`);
      assert.ok(md.includes(`\n${check!.recommendation ?? "NO VERDICT"}. `) || md.includes("\nNO RECORD. "), md);
      assert.ok(md.includes(`endpoint=${id}`), md);
      const { l1, purchases } = data.detail;
      if (l1.attempts > 0) assert.ok(md.includes(`${l1.settled} settled on chain of ${l1.attempts} paid attempts, and ${l1.delivered} of them delivered`), md);
      assert.equal((md.match(/^- \d{4}-\d\d-\d\d \d\d:\d\d UTC \|/gm) ?? []).length, Math.min(8, purchases.length));
      for (const p of purchases.slice(0, 8)) if (p.txHash) assert.ok(md.includes(p.txHash));
      if (process.env.SHOW_MD) console.log(md);
    }
    assert.equal((await read("00000000-0000-4000-8000-00000000dead")).status, 404);
    assert.equal((await read("no-such")).status, 404);
  });

  test("上限を超えると、文字の 429", async () => {
    const { recordPageRateLimitResponse, RECORD_PAGE_RL_LIMIT } = await import("@/lib/observatory/record-page-limit");
    // 回数は表に残るので、回すたびに別の住所を使う。
    const ip = `2001:db8:${Date.now().toString(16).slice(-8).replace(/(.{4})/, "$1:")}::1`;
    const req = () => new Request("https://vet402.com/observatory/e/x.md", { headers: { "x-real-ip": ip } });
    for (let i = 0; i < RECORD_PAGE_RL_LIMIT; i++) assert.equal(await recordPageRateLimitResponse(req(), true), null);
    const res = (await recordPageRateLimitResponse(req(), true))!;
    assert.equal(res.status, 429);
    assert.match(res.headers.get("content-type")!, /^text\/plain/);
    assert.match(await res.text(), /^NOT CHECKED\. .* Try again in \d+ seconds\.\n$/);
  });
}
