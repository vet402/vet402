// required payment-identifier with length bounds and no pattern must skip before sign.
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_sffixmin_1220 \
//   env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=1 tests/l1-payment-identifier-length-skip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 payment-identifier length skip (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("required identifier length and unconstrained paths", { timeout: 90_000 }, async () => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { __setDbForTests, getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;
    const { privateKeyToAccount } = await import("viem/accounts");

    const privateKey = `0x${createHash("sha256").update("sffix-r27-identifier-length").digest("hex")}` as `0x${string}`;
    privateKeyToAccount(privateKey);
    const payTo = `0x${"1".repeat(40)}`;
    const resourceUrl = "https://seller1.example/api";

    const savedEnv = new Map<string, string | undefined>();
    const touchEnv = (key: string, value: string | undefined) => {
      if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    for (const key of [
      "OBSERVATORY_SOLANA_L1_ENABLED",
      "OBSERVATORY_SOLANA_SECRET_KEY",
      "OBSERVATORY_XRPL_L1_ENABLED",
      "OBSERVATORY_XRPL_SEED",
      "XRPL_RPC_URL",
      "OBSERVATORY_STELLAR_L1_ENABLED",
      "STELLAR_PAYER_SECRET",
      "STELLAR_HORIZON_URL",
      "STELLAR_RPC_URL",
      "OBSERVATORY_HEDERA_L1_ENABLED",
      "OBSERVATORY_ARC_L1_ENABLED",
      "OBSERVATORY_ARC_GATEWAY_L1_ENABLED",
      "ARC_RPC_URL",
      "OBSERVATORY_TEMPO_L1_ENABLED",
      "OBSERVATORY_CELO_L1_ENABLED",
      "OBSERVATORY_BNB_L1_ENABLED",
      "BNB_RPC_URL",
      "OBSERVATORY_ARBITRUM_L1_ENABLED",
      "ARBITRUM_RPC_URL",
      "OBSERVATORY_AVALANCHE_L1_ENABLED",
      "AVALANCHE_RPC_URL",
      "OBSERVATORY_L1_CENSUS",
      "L1_AGG_SCHEDULER",
      "L1_REFRESH_MAX_PER_DAY",
      "L1_REFRESH_MAX_USD_PER_DAY",
      "BLIND_PURCHASES_ENABLED",
      "OBSERVATORY_SELLER_RETEST_TEST_LIST",
      "L1_LANE_FLOOR_PER_RUN",
    ]) {
      touchEnv(key, undefined);
    }
    touchEnv("OBSERVATORY_L1_ENABLED", "true");
    touchEnv("OBSERVATORY_WALLET_PRIVATE_KEY", privateKey);
    touchEnv("OBSERVATORY_SELLER_RETEST_ENABLED", "false");

    const client = postgres(TEST_DB, { max: 1, onnotice: () => {} });
    const db = drizzle(client, { schema });
    __setDbForTests(db);
    const opened = getDb();
    if (!opened) throw new Error("TEST_DATABASE_URL did not open a database");

    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      throw new Error(`outbound fetch refused: ${target}`);
    };

    const challengeDoc = (idSchema: Record<string, unknown> | null) => {
      const paymentIdentifierExt: Record<string, unknown> = { info: { required: true } };
      if (idSchema) paymentIdentifierExt.schema = { properties: { id: idSchema } };
      return JSON.stringify({
        x402Version: 2,
        resource: { url: resourceUrl },
        accepts: [
          {
            scheme: "exact",
            network: "eip155:8453",
            amount: "3000",
            asset: BASE_USDC,
            payTo,
            maxTimeoutSeconds: 300,
            extra: { name: "USD Coin", version: "2" },
          },
        ],
        extensions: { "payment-identifier": paymentIdentifierExt },
      });
    };
    const isPaid = (init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      return headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
    };
    const receipt = () =>
      new Response('{"data":"goods"}', {
        status: 200,
        headers: {
          "content-type": "application/json",
          "PAYMENT-RESPONSE": Buffer.from(
            JSON.stringify({ success: true, transaction: `0x${"11".repeat(32)}`, network: "eip155:8453" }),
          ).toString("base64"),
        },
      });

    const seed = async (idSchema: Record<string, unknown> | null) => {
      await opened.execute(sql`
        TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events,
          x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily
        RESTART IDENTITY CASCADE
      `);
      const item = parseCatalogItem({
        resource: resourceUrl,
        accepts: [{ amount: "3000", asset: BASE_USDC, network: "eip155:8453", payTo }],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
        quality: { l30DaysTotalCalls: 900, l30DaysUniquePayers: 90 },
      });
      if (!item) throw new Error("catalog item parse failed");
      await syncCatalog({
        fetchResult: { items: [item], totalCount: 1, fetchedCount: 1, complete: true },
        today: "2026-08-14",
      });
      await runL0ProbeBatch({
        limit: 20,
        concurrency: 1,
        fetchImpl: async () =>
          new Response(challengeDoc(idSchema), { status: 402, headers: { "content-type": "application/json" } }),
      });
    };

    const runOnce = async (idSchema: Record<string, unknown> | null) => {
      const calls: { paid: boolean; headerValue: string | null }[] = [];
      const summary = await runL1Batch({
        getPayerUsdcBalance: async () => 1_000_000_000n,
        timeoutMs: 30_000,
        limit: 1,
        fetchImpl: async (_url, init) => {
          const headers = new Headers(init?.headers);
          const paid = isPaid(init);
          calls.push({
            paid,
            headerValue: paid ? (headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT")) : null,
          });
          if (!paid) {
            return new Response(challengeDoc(idSchema), {
              status: 402,
              headers: { "content-type": "application/json" },
            });
          }
          return receipt();
        },
      });
      const rows = await opened.select().from(schema.x402L1Purchases);
      return { calls, summary, rows };
    };

    try {
      await seed({ type: "string", pattern: "^x[a-f]{1,2}$" });
      const patternSkip = await runOnce({ type: "string", pattern: "^x[a-f]{1,2}$" });
      assert.equal(patternSkip.calls.filter((call) => call.paid).length, 0, "pattern skip must not send a payment");
      assert.equal(patternSkip.rows.length, 1);
      const patternRow = patternSkip.rows[0]!;
      const patternMeta = patternRow.rawResponseMeta as Record<string, unknown>;
      assert.equal(patternRow.status, "request_error");
      assert.equal(patternRow.spentUnits, "0");
      assert.equal(patternRow.authNonce, null);
      assert.equal(patternMeta.phase, "pre_sign");
      assert.equal(patternMeta.reason, "payment_identifier_unbuildable");

      await seed({ type: "string", minLength: 129 });
      const lengthSkip = await runOnce({ type: "string", minLength: 129 });
      assert.equal(lengthSkip.calls.filter((call) => call.paid).length, 0, "minLength 129 must not send a payment");
      assert.equal(lengthSkip.summary.attempted, 0);
      assert.equal(lengthSkip.rows.length, 1);
      const lengthRow = lengthSkip.rows[0]!;
      const lengthMeta = lengthRow.rawResponseMeta as Record<string, unknown>;
      assert.equal(lengthRow.status, patternRow.status);
      assert.equal(lengthRow.spentUnits, patternRow.spentUnits);
      assert.equal(lengthRow.authNonce, patternRow.authNonce);
      assert.equal(lengthMeta.phase, patternMeta.phase);
      assert.equal(lengthMeta.reason, patternMeta.reason);
      assert.equal(typeof lengthMeta.error, typeof patternMeta.error);

      await seed(null);
      const unconstrained = await runOnce(null);
      const paidCall = unconstrained.calls.find((call) => call.paid);
      assert.ok(paidCall?.headerValue, "unconstrained required identifier must send a payment");
      const paidBody = JSON.parse(Buffer.from(paidCall!.headerValue!, "base64").toString("utf8")) as {
        extensions?: { "payment-identifier"?: { info?: { id?: string } } };
      };
      const sentId = paidBody.extensions?.["payment-identifier"]?.info?.id;
      assert.equal(typeof sentId, "string");
      assert.match(sentId!, /^pay_[0-9a-f]{64}$/);
    } finally {
      globalThis.fetch = previousFetch;
      __setDbForTests(null);
      await client.end({ timeout: 5 });
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
}
