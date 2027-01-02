// 記録頁（/observatory/e/[id]）: 読み取りをまとめても頁に渡る値は同じで、HTTP の回数は上限以内。
// 出品の行の後の読みは、1 本ずつ失敗しても扱いが前と同じ（投げる・null・unavailable）。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { __setDbForTests } from "@/lib/db/client";
import { withReadBatching } from "@/lib/db/read-batch";
import { decisionCache } from "@/lib/decision/cache";
import { readBlockFixes } from "@/lib/observatory/block-fix-read";
import { readRecordPageData, type RecordPageData } from "@/lib/observatory/record-page-cached-reads";
import { SELLER_RETEST_REQUESTS } from "@/lib/observatory/seller-retest-requests";
import { readRecordPageCheck } from "@/lib/verdict/record-page-check";
import { WORLDS, seedWorld } from "./parity-worlds";
import { neonHttpLocal } from "./helpers/neon-http-local";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const o = { skip: TEST_DB ? false : "TEST_DATABASE_URL not set" };
/** 記録頁 1 枚の HTTP の上限。増えたら、同時に出せる読みが直列になっていないかを見る。 */
const MAX_REQUESTS = 12;

if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);
const local = TEST_DB ? neonHttpLocal(TEST_DB) : null!;
const { db, pg, calls, sent, control } = local ?? {};
after(async () => {
  __setDbForTests(null);
  __setCheckSellerCacheForTests(null);
  await local?.close();
});

async function seeded(id: string) {
  await pg`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases CASCADE`;
  __setDbForTests(db);
  __setCheckSellerCacheForTests((fn) => fn as never);
  return seedWorld(WORLDS.find((w) => w.id === id)!, new Date());
}

/** 頁と同じ並び（src/app/observatory/e/[id]/page.tsx）。 */
async function page(id: string, scope: <T>(fn: () => Promise<T>) => Promise<T>) {
  decisionCache.clear();
  calls.length = 0;
  const data = await scope(() => readRecordPageData(id));
  assert.ok(data);
  const { endpoint } = data.detail;
  const check = await scope(() => readRecordPageCheck(endpoint.resourceUrl, { timeoutMs: 60_000, observatoryId: id, method: endpoint.method ?? undefined, prefetch: data.cardPrefetch }));
  const fixes = await scope(() => readBlockFixes(check, id, Date.now() + 60_000, data.detail.probes[0]?.reasonDetail ?? null));
  return { value: { data, check, fixes }, requests: calls.length, reads: calls.reduce((a, b) => a + b, 0) };
}

/** 読んだ時刻そのものと、その時刻から数えた値は 2 回の読みで違う。 */
const stable = (v: unknown) =>
  JSON.parse(
    JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x] : x)).replace(/"(checked_at|as_of|asOf|fetchedAt|computed_at|generated_at)":"[^"]*"/g, '"$1":"-"'),
  );

test("every kind of listing gives the same page with and without shared requests", o, async () => {
  const seen = new Set<unknown>();
  for (const world of WORLDS) {
    const ids = await seeded(world.id);
    for (const id of Object.values(ids)) {
      const before = await page(id, (fn) => fn());
      const shared = await page(id, withReadBatching);
      assert.deepEqual(stable(shared.value), stable(before.value), `${world.id} ${id}`);
      assert.ok(before.value.check, `${world.id}: the card was read`);
      assert.equal(before.requests, before.reads);
      assert.ok(shared.requests <= MAX_REQUESTS, `${world.id}: ${shared.requests} requests`);
      assert.ok(shared.requests < before.requests);
      seen.add((before.value.check as { recommendation?: unknown }).recommendation);
      if (process.env.SHOW) console.log(world.id, (before.value.check as { recommendation?: unknown }).recommendation, before.requests, "->", shared.requests);
    }
  }
  for (const verdict of ["ALLOW", "WARN", "BLOCK"]) assert.ok(seen.has(verdict), `no ${verdict} listing was compared`);
});

const PROBES = (q: string) => q.includes('from "x402_l0_probes"');
const SIDES = (q: string) => q.includes("AS row_id") || q.includes("pu.endpoint_id::text AS endpoint_id");
const HOST_WINDOW = (q: string) => q.includes("AS attempts") && q.includes("FILTER (WHERE pu.status = 'settled')");

test("everything after the listing row starts in one request", o, async () => {
  const id = Object.values(await seeded("W3"))[0]!;
  sent.length = 0;
  assert.ok(await withReadBatching(() => readRecordPageData(id)));
  assert.equal(sent[0]!.queries.length, 1);
  for (const part of [PROBES, SIDES, HOST_WINDOW, (q: string) => q.includes('from "x402_delisting_events"'), (q: string) => q.includes('from "x402_l1_purchases"')]) assert.ok(sent[1]!.queries.some(part), String(part));
  assert.equal(await readRecordPageData("00000000-0000-4000-8000-000000000000"), null);
});

test("when the labels of a shop's own requests cannot be read, the page says so", o, async () => {
  const id = Object.values(await seeded("W3"))[0]!;
  const { url } = SELLER_RETEST_REQUESTS.find((r) => r.requestedBy !== "vet402")!;
  await pg`UPDATE x402_endpoints SET resource_key = ${url.replace("https://", "")}, resource_url = ${url} WHERE id = ${id}`;
  const LABELS = (q: string) => q.includes("->>'sellerRequestId' AS seller_request_id") && q.includes("pu.tx_hash");
  sent.length = 0;
  assert.equal((await withReadBatching(() => readRecordPageData(id)))!.retestLabels.state, "ok");
  assert.ok(sent[1]!.queries.some(LABELS));
  try {
    control.refuse = LABELS;
    const d = await withReadBatching(() => readRecordPageData(id));
    assert.equal(d!.retestLabels.state, "unavailable");
    assert.ok(d!.sides && d!.hostL1AllTime);
  } finally {
    control.refuse = null;
  }
});

test("a failed read after the listing row is handled as before", o, async () => {
  const id = Object.values(await seeded("W3"))[0]!;
  const cases: [string, (q: string) => boolean, (d: Awaited<ReturnType<typeof readRecordPageData>>) => void][] = [
    ["sides", SIDES, (d) => assert.equal(d!.sides, null)],
    ["host window", HOST_WINDOW, (d) => assert.equal(d!.hostL1AllTime, null)],
  ];
  const throwing: [string, (q: string) => boolean][] = [
    ["probes", PROBES],
    ["events", (q) => q.includes('from "x402_delisting_events"')],
    ["purchases", (q) => q.includes('from "x402_l1_purchases"')],
  ];
  const whole = await withReadBatching(() => readRecordPageData(id));
  assert.ok(whole?.sides && whole.hostL1AllTime);
  try {
    for (const [name, refuse, check] of cases) {
      let hits = 0;
      control.refuse = (q) => refuse(q) && ++hits > 0;
      const d = await withReadBatching(() => readRecordPageData(id));
      assert.ok(hits > 0, `${name} was refused`);
      check(d);
      const rest = (v: RecordPageData) => stable([v.detail, v.host, v.retestLabels]);
      assert.deepEqual(rest(d!), rest(whole), name);
    }
    for (const [name, refuse] of throwing) {
      let hits = 0;
      control.refuse = (q) => refuse(q) && ++hits > 0;
      await assert.rejects(withReadBatching(() => readRecordPageData(id)), name);
      assert.ok(hits > 0, `${name} was refused`);
    }
    // 購入の表がまだ無い時だけ、購入 0 件として出す。
    Object.assign(control, { refuse: throwing[2]![1], code: "42P01" });
    const d = await withReadBatching(() => readRecordPageData(id));
    assert.deepEqual(d!.detail.purchases, []);
    assert.deepEqual(stable(d!.detail.probes), stable(whole.detail.probes));
  } finally {
    Object.assign(control, { refuse: null, code: "XX000" });
  }
});
