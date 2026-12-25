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
  setCeloPublicExampleTestHooks,
} from "@/lib/docs/celo-example";
import { invalidateDecisionCache } from "@/lib/decision/decide";
import { checkSeller } from "@/lib/mcp/tools";
import { mcpDeps } from "@/lib/mcp/deps";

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
    const { resourceId, endpointHash } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    const rows = <T,>(raw: unknown) =>
      [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];

    await db.execute(sql`
      TRUNCATE record_subscriptions, disputes, x402_l0_probes, x402_l1_purchases, x402_endpoints, x402_catalog_snapshots,
        x402_catalog_passes, x402_delisting_events, correction_log, job_leases
    `);

    let purchaseSeq = 0;

    const endpoint = async (input: {
      key: string;
      url: string;
      method?: string;
      network?: string;
      source?: string;
      payTo?: string;
      priceAmount?: string;
      priceAsset?: string;
      firstSeenAgoDays?: number;
    }) => {
      const method = input.method ?? "POST";
      const rid = resourceId(method, input.url);
      return rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (
            resource_key, resource_url, method, network, pay_to, price_amount, price_asset, source, status,
            canonical_url, resource_id, endpoint_hash, last_seen_at, first_seen_at
          ) VALUES (
            ${input.key}, ${input.url}, ${method}, ${input.network ?? CELO},
            ${input.payTo ?? PAYTO}, ${input.priceAmount ?? "10000"}, ${input.priceAsset ?? USDC_CELO},
            ${input.source ?? "cdp_bazaar"}, 'active', ${input.url}, ${rid}, ${endpointHash(input.url)}, now(),
            now() - make_interval(days => ${input.firstSeenAgoDays ?? 60})
          ) RETURNING id::text AS id`),
      )[0].id;
    };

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
    ) => {
      purchaseSeq += 1;
      const seqHex = purchaseSeq.toString(16).padStart(64, "0");
      const nonceHex = (purchaseSeq + 10_000).toString(16).padStart(64, "0");
      return db.execute(sql`
        INSERT INTO x402_l1_purchases (
          endpoint_id, attempted_at, status, network, asset, pay_to, amount_units, spent_units,
          http_status_paid, payload_non_empty, tx_hash, auth_nonce
        ) VALUES (
          ${id}::uuid, now() - make_interval(days => ${opts.daysAgo ?? 2}),
          'settled', ${opts.network ?? CELO}, ${opts.asset ?? USDC_CELO},
          ${opts.payTo ?? PAYTO}, ${opts.amount ?? "10000"}, '10000',
          ${opts.httpStatus ?? 200}, ${opts.payloadNonEmpty ?? true},
          ${"0x" + seqHex}, ${"0x" + nonceHex}
        )`);
    };

    const allowListing = async (key: string, url: string, opts: { firstSeenAgoDays?: number } = {}) => {
      const id = await endpoint({ key, url, ...opts });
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

    const decisionUrl = async (example: { url: string; method: string }) => {
      const out = await checkSeller(mcpDeps(), {
        url: example.url,
        method: example.method,
        network: CELO,
      });
      return out;
    };

    return { db, sql, rows, endpoint, probe, purchase, allowListing, decision, decisionUrl };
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
    const q = new URL(celoExampleDecisionUrl("https://vet402.com", first!)).searchParams;
    assert.deepEqual([q.get("url"), q.get("method"), q.get("network")], [first!.url, first!.method, CELO]);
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

    // payTo だけが購入と違う出品（ほかは全部そろっている）
    const payToId = await endpoint({
      key: "payto",
      url: "https://celo-example-payto.example/p",
      payTo: "0x000000000000000000000000000000000000d0d0",
    });
    await probe(payToId, "pass");
    await purchase(payToId, { daysAgo: 0 });

    assert.equal((await decision(allowId)).recommendation, "ALLOW");
    assert.equal((await decision(blockId)).recommendation, "BLOCK");

    const picked = await pickCeloPublicExample();
    assert.ok(picked);
    assert.equal(picked!.observatoryId, allowId);
  });

  test("a candidate that answers WARN or no verdict is skipped even when its rows qualify", async () => {
    const { allowListing, purchase } = await setup();
    const allowId = await allowListing("good", "https://celo-example-good.example/p");
    const warnId = await allowListing("warn", "https://celo-example-warn.example/p");
    const nullId = await allowListing("null", "https://celo-example-null.example/p");
    await purchase(warnId, { daysAgo: 0 });
    await purchase(nullId, { daysAgo: 1 });
    const asked: string[] = [];
    setCeloPublicExampleTestHooks({
      checkSeller: async (deps, input) => {
        asked.push(input.url);
        const out = await checkSeller(deps, input);
        if (input.url.includes("-warn.")) return { ...out, recommendation: "WARN" };
        if (input.url.includes("-null.")) return { ...out, recommendation: null };
        return out;
      },
    });
    try {
      const picked = await pickCeloPublicExample();
      assert.equal(picked?.observatoryId, allowId);
      assert.equal(asked.length, 3, "the two newer candidates were asked first");
    } finally {
      setCeloPublicExampleTestHooks(null);
    }
  });

  test("the example curl url, method and network yield ALLOW from the same path as GET /api/v1/decision", async () => {
    const { allowListing, decisionUrl } = await setup();
    const id = await allowListing("curl", "https://celo-example-curl.example/q");
    const picked = await pickCeloPublicExample();
    assert.ok(picked);
    assert.equal(picked!.method, "POST");
    const d = await decisionUrl(picked!);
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

  test("id ALLOW alone is not enough when the public url path resolves to a different listing", async () => {
    const { allowListing, endpoint, probe, purchase, decision, db, sql } = await setup();
    const shared = "https://celo-example-shared.example/same-path";
    const primary = await allowListing("primary", shared, { firstSeenAgoDays: 90 });
    const newer = await endpoint({ key: "newer", url: shared, firstSeenAgoDays: 1 });
    await probe(newer, "pass");
    await purchase(newer, { daysAgo: 1 });
    assert.equal((await decision(primary)).recommendation, "ALLOW");
    assert.equal((await decision(newer)).recommendation, "ALLOW");
    const picked = await pickCeloPublicExample();
    assert.ok(picked);
    assert.equal(picked!.observatoryId, primary);
    assert.notEqual(picked!.observatoryId, newer);
  });

  test("a delisted listing is not picked even when decide by id is ALLOW", async () => {
    const { allowListing, decision, db, sql } = await setup();
    const good = await allowListing("good-delisted", "https://celo-example-delisted-good.example/p");
    const delisted = await allowListing("delisted", "https://celo-example-delisted-bad.example/p");
    await db.execute(sql`
      UPDATE x402_endpoints SET status = 'delisted', delisted_at = now() WHERE id = ${delisted}::uuid`);
    assert.equal((await decision(delisted)).recommendation, "ALLOW");
    const picked = await pickCeloPublicExample();
    assert.ok(picked);
    assert.equal(picked!.observatoryId, good);
  });

  test("a two-second deadline returns null and the next call can succeed", async () => {
    const { allowListing } = await setup();
    await allowListing("slow", "https://celo-example-slow.example/p");
    setCeloPublicExampleTestHooks({
      checkSeller: async (deps, input) => {
        await new Promise((r) => setTimeout(r, 2_500));
        return checkSeller(deps, input);
      },
    });
    try {
      const t0 = Date.now();
      const first = await pickCeloPublicExample();
      const elapsed = Date.now() - t0;
      assert.equal(first, null);
      assert.ok(elapsed < 2_500, `expected timeout near 2s, got ${elapsed}ms`);
      setCeloPublicExampleTestHooks(null);
      const second = await pickCeloPublicExample();
      assert.ok(second);
      assert.match(second!.url, /celo-example-slow/);
    } finally {
      setCeloPublicExampleTestHooks(null);
    }
  });
}