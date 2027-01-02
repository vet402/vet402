// GET /api/v1/check: 読み取りをまとめても答えは同じで、HTTP の回数は減る。書き込みは 1 文ずつのまま。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/v1/check/route";
import { handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { __setDbForTests } from "@/lib/db/client";
import { decisionCache } from "@/lib/decision/cache";
import { WORLDS, seedWorld } from "./parity-worlds";
import { neonHttpLocal } from "./helpers/neon-http-local";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const o = { skip: TEST_DB ? false : "TEST_DATABASE_URL not set" };
if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);
const local = TEST_DB ? neonHttpLocal(TEST_DB) : null!;
const { db, pg, calls, sent } = local ?? {};
after(async () => {
  __setDbForTests(null);
  __setCheckSellerCacheForTests(null);
  await local?.close();
});

let asked = 0;
const stable = (text: string) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "-");

async function ask(url: string, method: string, go: (r: NextRequest) => Promise<Response>, headers: Record<string, string> = {}) {
  const ip = `198.51.100.${++asked}`; // 1 分の上限を IP ごとに数えるので、毎回ちがう IP で聞く。
  decisionCache.clear();
  calls.length = 0;
  sent.length = 0;
  const q = new URLSearchParams({ url, method });
  const res = await go(new NextRequest(`https://vet402.com/api/v1/check?${q}`, { headers: { "user-agent": "test", "x-forwarded-for": ip, "x-real-ip": ip, ...headers } }));
  const body = await res.text();
  await new Promise((r) => setTimeout(r, 50));
  return { status: res.status, body: stable(body), requests: calls.length, sent: [...sent] };
}

test("every kind of listing gets the same answer from the route with fewer requests", o, async () => {
  const seen = new Set<string>();
  for (const world of WORLDS) {
    await pg`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases CASCADE`;
    __setDbForTests(db);
    __setCheckSellerCacheForTests((fn) => fn as never);
    const ids = await seedWorld(world, new Date());
    for (const id of Object.values(ids)) {
      const [row] = await pg`SELECT resource_url, coalesce(method, 'GET') AS method FROM x402_endpoints WHERE id = ${id as string}`;
      const before = await ask(row!.resource_url, row!.method, (r) => handleKeylessCheckRoute(r, "rest:check"));
      const shared = await ask(row!.resource_url, row!.method, GET as never);
      assert.equal(before.status, 200, before.body.slice(0, 300));
      assert.equal(shared.body, before.body, `${world.id} ${id}`);
      assert.ok(shared.requests < before.requests, `${world.id}: ${before.requests} -> ${shared.requests}`);
      for (const { queries, readOnly } of shared.sent) if (queries.length > 1) assert.ok(readOnly && queries.every((text) => !/\b(insert|update|delete)\b/i.test(text)));
      seen.add((JSON.parse(before.body) as { recommendation: string }).recommendation);
      if (process.env.SHOW) console.log(world.id, before.requests, "->", shared.requests);
    }
  }
  for (const verdict of ["ALLOW", "WARN", "BLOCK"]) assert.ok(seen.has(verdict), `no ${verdict} listing was compared`);
});

test("a request that carries a payment sends every statement alone", o, async () => {
  const [row] = await pg`SELECT resource_url, coalesce(method, 'GET') AS method FROM x402_endpoints LIMIT 1`;
  for (const name of ["PAYMENT-SIGNATURE", "X-PAYMENT"]) {
    const { sent: requests } = await ask(row!.resource_url, row!.method, GET as never, { [name]: "not-a-payment" });
    assert.ok(requests.length > 0);
    assert.ok(requests.every(({ queries }) => queries.length === 1), name);
  }
  assert.ok((await ask(row!.resource_url, row!.method, GET as never)).sent.some(({ queries }) => queries.length > 1));
});
