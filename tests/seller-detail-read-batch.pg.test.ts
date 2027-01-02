// 売り手の頁の読み（readSellerDetail）: まとめても値は同じで、HTTP の回数は上限以内。1 本が失敗したら、今までどおり全体が失敗する。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { withReadBatching } from "@/lib/db/read-batch";
import { readSellerDetail } from "@/lib/sellers/reader";
import { WORLDS, seedWorld } from "./parity-worlds";
import { neonHttpLocal } from "./helpers/neon-http-local";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const o = { skip: TEST_DB ? false : "TEST_DATABASE_URL not set" };
/** 出品の一覧、そのあとの 3 本、失敗した日。 */
const MAX_REQUESTS = 3;

if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);
const local = TEST_DB ? neonHttpLocal(TEST_DB) : null!;
const { db, pg, calls, control } = local ?? {};
after(async () => {
  __setDbForTests(null);
  await local?.close();
});

const stable = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/"(fetchedAt|readAt)":"[^"]*"/g, '"$1":"-"'));

async function hosts(world: (typeof WORLDS)[number]) {
  await pg`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases CASCADE`;
  __setDbForTests(db);
  await seedWorld(world, new Date());
  return (await pg`SELECT DISTINCT split_part(resource_key, '/', 1) AS host FROM x402_endpoints`).map((r) => r.host as string);
}

async function read(host: string, scope: <T>(fn: () => Promise<T>) => Promise<T>) {
  calls.length = 0;
  const value = await scope(() => readSellerDetail(db as never, host));
  return { value, requests: calls.length, reads: calls.reduce((a, b) => a + b, 0) };
}

test("the seller's record is the same with and without shared requests", o, async () => {
  let compared = 0;
  for (const world of WORLDS) {
    for (const host of await hosts(world)) {
      const before = await read(host, (fn) => fn());
      const shared = await read(host, withReadBatching);
      assert.deepEqual(stable(shared.value), stable(before.value), `${world.id} ${host}`);
      if (!before.value) continue;
      compared++;
      assert.equal(before.requests, before.reads);
      assert.ok(shared.requests <= MAX_REQUESTS && shared.requests < before.requests, `${world.id}: ${before.requests} -> ${shared.requests}`);
    }
  }
  assert.ok(compared >= 5, `${compared} sellers were compared`);
});

test("one failed read fails the whole record, as before", o, async () => {
  const [host] = await hosts(WORLDS[0]!);
  assert.ok((await read(host!, withReadBatching)).value);
  for (const part of ["row_number() OVER", "DISTINCT ON (pu.endpoint_id)"]) {
    let hits = 0;
    control.refuse = (q) => q.includes(part) && ++hits > 0;
    try {
      await assert.rejects(read(host!, withReadBatching), part);
      assert.ok(hits > 0, part);
    } finally {
      control.refuse = null;
    }
  }
});
