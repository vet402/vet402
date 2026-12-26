// batch-network: GET /api/v1/check?network= と POST /api/v1/check/batch の出品選択の一致（設計の表）。
// Run: dropdb --if-exists vouch_bnet; createdb -T vouch_test vouch_bnet
// TEST_DATABASE_URL=postgres://localhost/vouch_bnet npx tsx --test --test-force-exit --test-concurrency=1 tests/batch-network.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { handleCheck } from "@/lib/api/check-handler";
import {
  handleCheckBatch,
  pickCheckBatchAnswerFields,
} from "@/lib/api/check-batch-handler";
import { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } from "@/lib/api/check-seller-cache";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { CHAIN_PROFILES } from "../packages/sdk/src/chain-profile.js";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = CHAIN_PROFILES.base.network;
const BATCH_KEY_ID = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const PAY = "0x0000000000000000000000000000000000000abc";
const SOL_PAY = "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg";

const PAIR = "https://batch-network-pair.example/x";
const SOLO_BASE = "https://batch-network-solo-base.example/x";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function stripVolatile(body: Record<string, unknown>): Record<string, unknown> {
  const out = { ...body };
  delete out.receipt;
  delete out.as_of;
  return out;
}

function batchAnswerFields(item: Record<string, unknown>) {
  return pickCheckBatchAnswerFields(item);
}

if (!TEST_DB) {
  test("batch-network pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  async function seedPairAndSolo() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId } = await import("@/lib/ids/canonical");
    const { invalidateDecisionCache } = await import("@/lib/decision/decide");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, api_usage RESTART IDENTITY CASCADE`);
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${BATCH_KEY_ID}::uuid OR user_id = ${OWNER}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${OWNER}::uuid`);
    await db.insert(schema.accounts).values({ id: OWNER, email: "batch-network@example.com", plan: "pro" });
    await db.insert(schema.apiKeys).values({
      id: BATCH_KEY_ID,
      userId: OWNER,
      keyHash: "batch-network-hash",
      plan: "pro",
      ownerRelation: "external",
    });
    const pairId = resourceId("GET", PAIR);
    const row = (n: number, url: string, network: string) => ({
      id: id(n),
      resourceKey: `GET ${url}`,
      resourceUrl: url,
      method: "GET",
      network,
      payTo: network === SOLANA_MAINNET_CAIP2 ? SOL_PAY : PAY,
      payeeId: network === SOLANA_MAINNET_CAIP2 ? `${network}:${SOL_PAY}` : `eip155:8453:${PAY}`,
      priceAmount: "1000",
      status: "active" as const,
      canonicalUrl: url,
      resourceId: pairId,
    });
    await db.insert(schema.x402Endpoints).values([
      row(1, PAIR, BASE),
      row(2, `${PAIR}?chain=solana`, SOLANA_MAINNET_CAIP2),
      {
        ...row(3, SOLO_BASE, BASE),
        resourceId: resourceId("GET", SOLO_BASE),
      },
    ]);
    invalidateDecisionCache();
  }

  async function deps() {
    const { mcpDeps } = await import("@/lib/mcp/deps");
    return { ...mcpDeps(), captureUsageNetwork: () => {} };
  }

  function passthroughCache() {
    return ((fn: () => Promise<unknown>) => async () => fn()) as NonNullable<
      Parameters<typeof __setCheckSellerCacheForTests>[0]
    >;
  }

  async function getCheck(url: string, network?: string) {
    const qs = new URLSearchParams({ url, method: "GET" });
    if (network !== undefined) qs.set("network", network);
    const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?${qs}`), await deps());
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async function postBatch(items: unknown[]) {
    const res = await handleCheckBatch(
      new Request("https://vet402.com/api/v1/check/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      }),
      { apiKeyId: BATCH_KEY_ID, plan: "pro" } as never,
      await deps(),
    );
    return { status: res.status, body: (await res.json()) as { items: Record<string, unknown>[] } };
  }

  function compareItemToGet(
    batchItem: Record<string, unknown>,
    getBody: Record<string, unknown>,
    label: string,
  ) {
    const batch = batchAnswerFields(batchItem) as Record<string, unknown>;
    const get = batchAnswerFields(stripVolatile(getBody)) as Record<string, unknown>;
    delete batch.as_of;
    delete get.as_of;
    assert.deepEqual(batch, get, label);
  }

  test("design table: network と GET の答えが揃う", { concurrency: 1 }, async (t) => {
    await seedPairAndSolo();
    __resetCheckSellerLatencyHelpersForTests();
    __setCheckSellerCacheForTests(passthroughCache());

  await t.test("network なしは Base の出品", async () => {
      const get = await getCheck(PAIR);
      assert.equal(get.status, 200);
      const batch = await postBatch([{ url: PAIR }]);
      compareItemToGet(batch.body.items[0]!, get.body, "no network");
    });

    await t.test("network=celo は Celo 名乗り（無ければ network_unmatched）", async () => {
      const get = await getCheck(PAIR, "eip155:42220");
      assert.equal(get.status, 200);
      const batch = await postBatch([{ url: PAIR, network: "eip155:42220" }]);
      compareItemToGet(batch.body.items[0]!, get.body, "celo caip");
      assert.equal(get.body.network_unmatched, true);
    });

    await t.test("network=celo 短い名前は同じ答え", async () => {
      const get = await getCheck(PAIR, "celo");
      const batch = await postBatch([{ url: PAIR, network: "celo" }]);
      compareItemToGet(batch.body.items[0]!, get.body, "celo slug");
    });

    await t.test("payment_requirements.network=base", async () => {
      const get = await getCheck(PAIR, "base");
      const batch = await postBatch([
        {
          url: PAIR,
          payment_requirements: {
            scheme: "exact",
            network: "base",
            amount: "1000",
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            payTo: PAY,
          },
        },
      ]);
      compareItemToGet(batch.body.items[0]!, get.body, "pr network base");
    });

    await t.test("要素 network と payment_requirements が食い違うとき payment_requirements を採る", async () => {
      const get = await getCheck(PAIR, "base");
      const batch = await postBatch([
        {
          url: PAIR,
          network: "celo",
          payment_requirements: {
            scheme: "exact",
            network: "base",
            amount: "1000",
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            payTo: PAY,
          },
        },
      ]);
      compareItemToGet(batch.body.items[0]!, get.body, "pr wins");
    });

    await t.test("Base だけの URL で network=celo → unmatched・枠戻し", async () => {
      const get = await getCheck(SOLO_BASE, "eip155:42220");
      assert.equal(get.body.network_unmatched, true);
      assert.equal(get.body.recommendation, null);
      const batch = await postBatch([{ url: SOLO_BASE, network: "eip155:42220" }]);
      compareItemToGet(batch.body.items[0]!, get.body, "solo unmatched");
    });

    await t.test("network=foo は invalid_network", async () => {
      const batch = await postBatch([{ url: PAIR, network: "foo" }]);
      assert.equal(batch.body.items[0]?.error, "invalid_network");
    });

    await t.test("同じ URL で Base と Celo を1要求に → 別の判定", async () => {
      const getBase = await getCheck(PAIR, "base");
      const getCelo = await getCheck(PAIR, "celo");
      const batch = await postBatch([
        { url: PAIR, network: "base" },
        { url: PAIR, network: "celo" },
      ]);
      compareItemToGet(batch.body.items[0]!, getBase.body, "mixed base");
      compareItemToGet(batch.body.items[1]!, getCelo.body, "mixed celo");
      assert.notEqual(batch.body.items[0]?.recommendation, batch.body.items[1]?.recommendation);
    });

    await t.test("Solana CAIP-2 と短い名前は同じ出品", async () => {
      const getCaip = await getCheck(PAIR, SOLANA_MAINNET_CAIP2);
      const getSlug = await getCheck(PAIR, "solana");
      const batch = await postBatch([
        { url: PAIR, network: SOLANA_MAINNET_CAIP2 },
        { url: PAIR, network: "solana" },
      ]);
      compareItemToGet(batch.body.items[0]!, getCaip.body, "sol caip");
      compareItemToGet(batch.body.items[1]!, getSlug.body, "sol slug");
    });

    __setCheckSellerCacheForTests(null);
  });
}