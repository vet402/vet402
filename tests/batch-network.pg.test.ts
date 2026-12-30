// batch-network: GET /api/v1/check?network= と POST /api/v1/check/batch の出品選択の一致（設計の表）。
// Run: dropdb --if-exists vouch_bnet; createdb -T vouch_test vouch_bnet
// TEST_DATABASE_URL=postgres://localhost/vouch_bnet npx tsx --test --test-force-exit --test-concurrency=1 tests/batch-network.pg.test.ts
import { after, test } from "node:test";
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
import { currentUsagePeriod } from "@/lib/api/rate-limit";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = CHAIN_PROFILES.base.network;
const CELO = "eip155:42220";
const BATCH_KEY_ID = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const PAY = "0x0000000000000000000000000000000000000abc";
const CELO_PAY = "0x0000000000000000000000000000000000000ce1";
const SOL_PAY = "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg";

const PAIR = "https://batch-network-pair.example/x";
const SOLO_BASE = "https://batch-network-solo-base.example/x";

const payToOf = (network: string) => (network === SOLANA_MAINNET_CAIP2 ? SOL_PAY : network === CELO ? CELO_PAY : PAY);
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

  // CI は全部の DB 試験を1つの DB で続けて走らせる。行を残さない。
  after(async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, api_usage RESTART IDENTITY CASCADE`);
    await db.execute(sql`DELETE FROM api_keys WHERE id = ${BATCH_KEY_ID}::uuid OR user_id = ${OWNER}::uuid`);
    await db.execute(sql`DELETE FROM accounts WHERE id = ${OWNER}::uuid`);
  });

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
      payTo: payToOf(network),
      payeeId: `${network}:${payToOf(network)}`,
      priceAmount: "1000",
      status: "active" as const,
      canonicalUrl: url,
      resourceId: pairId,
    });
    await db.insert(schema.x402Endpoints).values([
      row(1, PAIR, BASE),
      row(2, `${PAIR}?chain=solana`, SOLANA_MAINNET_CAIP2),
      row(4, `${PAIR}?chain=celo`, CELO),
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
      // route と同じく、鍵を deps にも載せる（名簿はここの鍵で引く）。
      { ...(await deps()), apiKeyId: BATCH_KEY_ID },
    );
    return { status: res.status, body: (await res.json()) as { items: Record<string, unknown>[] }, headers: res.headers };
  }

  async function apiUsageTotal(): Promise<number> {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const period = currentUsagePeriod();
    const raw = await db.execute(
      sql`SELECT coalesce(sum(count), 0)::int AS n FROM api_usage WHERE api_key_id = ${BATCH_KEY_ID}::uuid AND period = ${period}`,
    );
    const row = [
      ...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { n: number }[]),
    ][0];
    return row?.n ?? 0;
  }

  function compareItemToGet(
    batchItem: Record<string, unknown>,
    getBody: Record<string, unknown>,
    label: string,
    /** 402 の条件を全部送った要素。その時だけ listing_recommendation（記録の判定）が付く。 */
    sentOffer = false,
  ) {
    const batch = batchAnswerFields(batchItem) as Record<string, unknown>;
    const get = batchAnswerFields(stripVolatile(getBody)) as Record<string, unknown>;
    delete batch.as_of;
    delete get.as_of;
    if (sentOffer) {
      assert.ok(typeof get.recommendation === "string", label);
      assert.equal(batch.listing_recommendation, get.recommendation, label);
      delete batch.listing_recommendation;
    } else {
      assert.equal("listing_recommendation" in batchItem, false, `${label}: 条件を送らない要素には付かない`);
    }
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

    await t.test("network=celo は Celo 出品を読む", async () => {
      const get = await getCheck(PAIR, CELO);
      assert.equal(get.status, 200);
      assert.notEqual(get.body.network_unmatched, true);
      const batch = await postBatch([{ url: PAIR, network: CELO }]);
      compareItemToGet(batch.body.items[0]!, get.body, "celo caip");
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
      compareItemToGet(batch.body.items[0]!, get.body, "pr network base", true);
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
      compareItemToGet(batch.body.items[0]!, get.body, "pr wins", true);
    });

    await t.test("Base だけの URL で network=celo → unmatched・枠戻し", async () => {
      const get = await getCheck(SOLO_BASE, CELO);
      assert.equal(get.body.network_unmatched, true);
      assert.equal(get.body.recommendation, null);
      const before = await apiUsageTotal();
      const batch = await postBatch([
        { url: SOLO_BASE, network: CELO },
        { url: PAIR, network: "base" },
      ]);
      compareItemToGet(batch.body.items[0]!, get.body, "solo unmatched");
      compareItemToGet(
        batch.body.items[1]!,
        (await getCheck(PAIR, "base")).body,
        "solo batch paired verdict",
      );
      const after = await apiUsageTotal();
      assert.equal(after - before, 1, "network_unmatched の要素は api_usage に残さず、判定のある1件だけ課金");
    });

    await t.test("invalid_network は枠を取らず、読めた要素だけ api_usage に残る", async () => {
      const before = await apiUsageTotal();
      const batch = await postBatch([{ url: PAIR, network: "foo" }, { url: PAIR }]);
      assert.equal(batch.body.items[0]?.error, "invalid_network");
      assert.equal(batch.body.items[1]?.recommendation, "WARN");
      const after = await apiUsageTotal();
      assert.equal(after - before, 1, "invalid_network は課金対象外");
    });

    await t.test("network=foo は invalid_network", async () => {
      const batch = await postBatch([{ url: PAIR, network: "foo" }]);
      assert.equal(batch.body.items[0]?.error, "invalid_network");
    });

    await t.test("Base・Celo・Solana の3出品で network ごとに答えが違う", async () => {
      const getBase = await getCheck(PAIR, "base");
      const getCelo = await getCheck(PAIR, "celo");
      const getSol = await getCheck(PAIR, "solana");
      const batch = await postBatch([
        { url: PAIR, network: "base" },
        { url: PAIR, network: "celo" },
        { url: PAIR, network: "solana" },
      ]);
      compareItemToGet(batch.body.items[0]!, getBase.body, "triple base");
      compareItemToGet(batch.body.items[1]!, getCelo.body, "triple celo");
      compareItemToGet(batch.body.items[2]!, getSol.body, "triple sol");
      const urls = batch.body.items.map((i) => i.record_url);
      assert.equal(new Set(urls).size, 3, "出品ごとに別 record_url");
      const noNet = await postBatch([{ url: PAIR }]);
      compareItemToGet(noNet.body.items[0]!, getBase.body, "omit network stays base");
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

    await t.test("名簿の財布は、選んだチェーンの出品でだけ当たり、その出品の答えのまま BLOCK になる", async () => {
      const { getDb } = await import("@/lib/db/client");
      const schema = await import("@/lib/db/schema");
      const { sql } = await import("drizzle-orm");
      const celoRecord = (await getCheck(PAIR, "celo")).body.record_url;
      const baseRecord = (await getCheck(PAIR, "base")).body.record_url;
      assert.notEqual(celoRecord, baseRecord);
      await getDb()!.insert(schema.customerLists).values({ apiKeyId: BATCH_KEY_ID, wallet: CELO_PAY, listType: "blacklist" });
      try {
        const batch = await postBatch([
          { url: PAIR, network: "celo" },
          { url: PAIR, network: "base" },
        ]);
        const [celo, base] = batch.body.items;
        assert.equal(celo!.recommendation, "BLOCK");
        assert.ok((celo!.reason_codes as string[]).includes("operator_blacklist"));
        assert.equal(celo!.record_url, celoRecord, "通し直しも Celo の出品を読む");
        assert.notEqual(base!.recommendation, "BLOCK");
        assert.equal(base!.record_url, baseRecord);
      } finally {
        await getDb()!.execute(sql`DELETE FROM customer_lists WHERE api_key_id = ${BATCH_KEY_ID}::uuid`);
      }
    });

    __setCheckSellerCacheForTests(null);
  });
}