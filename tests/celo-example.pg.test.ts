// Pick a Celo listing with a delivered purchase and ALLOW decision for first-call examples.
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/celo-example.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import {
  CELO_EXAMPLE_NETWORK,
  celoExampleDecisionUrl,
  getCeloPublicExampleForTests,
  pickCeloPublicExample,
} from "@/lib/docs/celo-example";
import { invalidateDecisionCache } from "@/lib/decision/decide";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("celo example (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const CELO = CELO_EXAMPLE_NETWORK;
  const BASE = "eip155:8453";
  const PAYTO = "0x000000000000000000000000000000000000c0c0";
  const USDC_CELO = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { decide } = await import("@/lib/decision/decide");
    const db = getDb()!;
    const rows = <T,>(raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];

    await db.execute(sql`
      TRUNCATE record_subscriptions, disputes, x402_l0_probes, x402_l1_purchases, x402_endpoints, x402_catalog_snapshots,
        x402_catalog_passes, x402_delisting_events, correction_log, job_leases
    `);

    const endpoint = async (input: {
      key: string;
      url: string;
      method?: string;
      network?: string;
      source?: string;
      payTo?: string;
      priceAmount?: string;
      priceAsset?: string;
    }) =>
      rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (
            resource_key, resource_url, method, network, pay_to, price_amount, price_asset, source, status,
            last_seen_at, first_seen_at
          ) VALUES (
            ${input.key}, ${input.url}, ${input.method ?? "POST"}, ${input.network ?? CELO},
            ${input.payTo ?? PAYTO}, ${input.priceAmount ?? "10000"}, ${input.priceAsset ?? USDC_CELO},
            ${input.source ?? "cdp_bazaar"}, 'active', now(), now() - interval '60 days'
          ) RETURNING id::text AS id`),
      )[0].id;

    const probe = async (id: string, verdict: "pass" | "fail", hoursAgo = 1) =>
      db.execute(sql`
        INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
        VALUES (${id}::uuid, now() - make_interval(hours => ${hoursAgo}), 'POST', ${verdict}, 402)`);

    const purchase = async (
      id: string,
      opts: {
        daysAgo?: number;
        payTo?: string;
        amount?: string;
        asset?: string;
        network?: string;
        httpStatus?: number;
        payloadNonEmpty?: boolean;
      } = {},
    ) =>
      db.execute(sql`
        INSERT INTO x402_l1_purchases (
          endpoint_id, attempted_at, status, network, asset, pay_to, amount_units, spent_units,
          http_status_paid, payload_non_empty, tx_hash, auth_nonce
        ) VALUES (
          ${id}::uuid, now() - make_interval(days => ${opts.daysAgo ?? 2}),
          'settled', ${opts.network ?? CELO}, ${opts.asset ?? USDC_CELO},
          ${opts.payTo ?? PAYTO}, ${opts.amount ?? "10000"}, '10000',
          ${opts.httpStatus ?? 200}, ${opts.payloadNonEmpty ?? true},
          ${"0x" + "a".repeat(64)}, ${"0x" + "b".repeat(64)}
        )`);

    const allowListing = async (key: string, url: string) => {
      const id = await endpoint({ key, url });
      await probe(id, "pass");
      await purchase(id);
      return id;
    };

    const decision = async (id: string) => {
      invalidateDecisionCache(id);
      const d = await decide({ role: "payer", observatoryId: id, operatorBlacklist: false, skipScore: true });
      assert.ok(d, "decide returned null");
      return d;
    };

    return { db, sql, rows, endpoint, probe, purchase, allowListing, decision };
  }

  test("pickCeloPublicExample returns the newest delivered ALLOW Celo listing twice the same way", async () => {
    const { allowListing, purchase } = await setup();
    const older = await allowListing("older", "https://celo-example-older.example/p");
    const newer = await allowListing("newer", "https://celo-example-newer.example/p");
    await purchase(older, { daysAgo: 5 });
    await purchase(newer, { daysAgo: 1 });
    const first = await pickCeloPublicExample();
    const second = await pickCeloPublicExample();
    assert.ok(first);
    assert.deepEqual(first, second);
    assert.equal(first!.observatoryId, newer);
    assert.notEqual(first!.observatoryId, older);
    assert.equal(first!.network, CELO);
    assert.match(celoExampleDecisionUrl("https://vet402.com", first!), /network=eip155/);
  });

  test("WARN, BLOCK, stale delivery, price drift and Base-only rows are not selected", async () => {
    const { endpoint, probe, purchase, allowListing, decision, db, sql } = await setup();
    const allowId = await allowListing("good", "https://celo-example-good.example/p");

    const blockId = await endpoint({ key: "block", url: "https://celo-example-block.example/p" });
    await probe(blockId, "pass");
    await purchase(blockId);
    await db.execute(sql`UPDATE x402_l0_probes SET verdict = 'fail' WHERE endpoint_id = ${blockId}::uuid`);
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
      VALUES (${blockId}::uuid, now(), 'POST', 'fail', 404)`);

    const staleId = await endpoint({ key: "stale", url: "https://celo-example-stale.example/p" });
    await probe(staleId, "pass");
    await purchase(staleId, { daysAgo: 40 });

    const driftId = await endpoint({ key: "drift", url: "https://celo-example-drift.example/p", priceAmount: "20000" });
    await probe(driftId, "pass");
    await purchase(driftId, { amount: "10000" });

    const baseId = await endpoint({ key: "base", url: "https://celo-example-base.example/p", network: BASE });
    await probe(baseId, "pass");
    await purchase(baseId, { network: BASE });

    const retestId = await endpoint({
      key: "retest",
      url: "https://celo-example-retest.example/p",
      source: "seller_retest_request",
    });
    await probe(retestId, "pass");
    await purchase(retestId);

    assert.equal((await decision(allowId)).recommendation, "ALLOW");
    assert.equal((await decision(blockId)).recommendation, "BLOCK");

    const picked = await pickCeloPublicExample();
    assert.ok(picked);
    assert.equal(picked!.observatoryId, allowId);
  });

  test("the example curl url, method and network yield a non-null recommendation from decide", async () => {
    const { allowListing, decision } = await setup();
    const id = await allowListing("curl", "https://celo-example-curl.example/q");
    const picked = await pickCeloPublicExample();
    assert.ok(picked);
    assert.equal(picked!.method, "POST");
    const d = await decision(picked!.observatoryId);
    assert.ok(d.recommendation);
    assert.equal(d.recommendation, "ALLOW");
    assert.equal(id, picked!.observatoryId);
  });

  test("getCeloPublicExampleForTests matches pickCeloPublicExample", async () => {
    await setup();
    await pickCeloPublicExample();
    const viaExport = await getCeloPublicExampleForTests();
    const direct = await pickCeloPublicExample();
    assert.deepEqual(viaExport, direct);
  });
}