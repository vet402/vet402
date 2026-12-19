// T-802 段0。runL1Batch の戻り値と、DB へ書く呼び出しの列を固定する。
// 本番のコードは変えない。fetchImpl は偽の応答だけを返し、署名材料と残高は注入口で渡す。
// db は runL1Batch の options に無いので、既存の __setDbForTests でローカルの Postgres を包み、書く SQL だけを記録する。
// 実行ごとに変わる id・時刻・署名は印に置き、2 回の JSON を比べる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import {
  BUDGET_ZERO_SELLER_RETEST_CATALOG_ENTRY,
  BUDGET_ZERO_SELLER_RETEST_SCENE_NOW_MS,
  budgetZeroSellerRetestPayTo,
  budgetZeroSellerRetestRunOptions,
} from "./helpers/l1-budget-zero-seller-retest-scene";

const TEST_DB = process.env.TEST_DATABASE_URL;
const FIXTURE_DIR = path.join(__dirname, "fixtures", "l1-characterization");
const FIXED_NOW = BUDGET_ZERO_SELLER_RETEST_SCENE_NOW_MS;
const BASE_TX = `0x${"11".repeat(32)}`;
const XRPL_TX = "a".repeat(64);
const STELLAR_TX = "ab".repeat(32);
const SCENE_NAMES = [
  "Base で支払いが成功する",
  "402 でない",
  "支払い後が空の 2xx",
  "5xx",
  "timeout",
  "日次の上限に達している",
  "売り手の再試験をスキップする",
  "XRPL と Stellar のレーンを優先する",
] as const;

type SceneName = (typeof SCENE_NAMES)[number];
type WriteCall = { sql: string; params: readonly unknown[] };
type Summary = {
  attempted: number;
  settled: number;
  settleFailed: number;
  deliveredNoReceipt: number;
  skipped: number;
  budgetDenied: number;
  stoppedForDeadline: boolean;
  sellerRequestSkips: { id: string; reason: string }[];
  sellerRequestCandidates: number;
  laneFloor: Partial<Record<string, number>>;
  attemptsByNetwork: Record<string, number>;
};

const REDACT_KEYS = new Set([
  "signature",
  "nonce",
  "authNonce",
  "auth_nonce",
  "validAfter",
  "validBefore",
  "latencyMs",
  "latency_ms",
  "signedTxBlob",
  "paymentPayload",
  "payment_payload",
  "challenge402",
  "challenge_402",
  "setupMs",
  "primaryFetchMs",
  "attemptedAt",
  "attempted_at",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "settlementVerifiedAt",
  "blindUntil",
  "blindSalt",
]);

if (!TEST_DB) {
  test("l1-runner characterization (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("runL1Batch characterization snapshots stay the same twice", { timeout: 180_000 }, async () => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { RLUSD_CURRENCY_HEX, RLUSD_ISSUER } = await import("@/lib/observatory/xrpl-constants");
    const { STELLAR_PUBNET_CAIP2, STELLAR_USDC_SAC } = await import("@/lib/observatory/stellar402-payer");
    const { __setDbForTests, getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;
    const { privateKeyToAccount } = await import("viem/accounts");
    const { Wallet } = await import("xrpl");
    const { Keypair } = await import("@stellar/stellar-sdk");

    const privateKey = `0x${createHash("sha256").update("audit1212-p8-b-characterization").digest("hex")}` as `0x${string}`;
    privateKeyToAccount(privateKey);
    const payToFor = (n: number) => `0x${String(n).repeat(40).slice(0, 40)}`;
    const opened = getDb();
    if (!opened) throw new Error("TEST_DATABASE_URL did not open a database");
    const db = opened;

    const rowsOf = (raw: unknown): Record<string, unknown>[] => {
      if (Array.isArray(raw)) return raw as Record<string, unknown>[];
      const rows = (raw as { rows?: unknown[] }).rows;
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    };

    const baseChallenge = (payTo: string, amount = "3000") =>
      JSON.stringify({
        x402Version: 2,
        accepts: [
          {
            scheme: "exact",
            network: "eip155:8453",
            amount,
            asset: BASE_USDC,
            payTo,
            maxTimeoutSeconds: 300,
            extra: { name: "USD Coin", version: "2" },
          },
        ],
      });

    const isPaid = (init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      return headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
    };

    const receipt = (transaction: string, network: string, body = "{\"data\":\"goods\"}") =>
      new Response(body, {
        status: 200,
        headers: {
          "content-type": "application/json",
          "PAYMENT-RESPONSE": Buffer.from(JSON.stringify({ success: true, transaction, network })).toString("base64"),
        },
      });

    const mk = (n: number, calls: number) =>
      parseCatalogItem({
        resource: `https://seller${n}.example/api`,
        accepts: [{ amount: "3000", asset: BASE_USDC, network: "eip155:8453", payTo: payToFor(n) }],
        extensions: { bazaar: { info: { input: { method: "GET" } } } },
        quality: { l30DaysTotalCalls: calls, l30DaysUniquePayers: Math.ceil(calls / 10) },
      });

    async function resetLedger(): Promise<void> {
      await db.execute(sql`
        TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events,
          x402_payee_watchers, x402_l1_purchases, observed_purchases, x402_l1_spend_pool_daily
        RESTART IDENTITY CASCADE
      `);
    }

    async function seedCatalog(
      items: ReturnType<typeof parseCatalogItem>[],
      challengeFor: (url: string) => string,
    ): Promise<void> {
      await resetLedger();
      await syncCatalog({
        fetchResult: { items, totalCount: items.length, fetchedCount: items.length, complete: true },
        today: "2026-08-14",
      });
      await runL0ProbeBatch({
        limit: 20,
        concurrency: 1,
        fetchImpl: async (url: string) =>
          new Response(challengeFor(url), { status: 402, headers: { "content-type": "application/json" } }),
      });
    }

    const savedEnv = new Map<string, string | undefined>();
    const touchEnv = (key: string, value: string | undefined) => {
      if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    const laneOff = () => {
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
    };

    async function capture(run: () => Promise<Summary>, secrets: readonly string[]): Promise<string> {
      const writes: WriteCall[] = [];
      const client = postgres(TEST_DB!, {
        max: 1,
        onnotice: () => {},
        debug(_connection, query, parameters) {
          if (!/\b(insert|update|delete)\b/i.test(query)) return;
          const params: unknown[] = [];
          for (const parameter of parameters) params.push(parameter);
          writes.push({ sql: query, params });
        },
      });
      const previousFetch = globalThis.fetch;
      globalThis.fetch = async (input) => {
        const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        throw new Error(`outbound fetch refused: ${target}`);
      };
      __setDbForTests(drizzle(client, { schema }));
      try {
        const summary = await run();
        const text = `${JSON.stringify(canonicalize({ summary, writes: stabilizeWrites(writes) }), null, 2)}\n`;
        for (const secret of secrets) {
          if (secret.length > 0 && text.includes(secret)) throw new Error("snapshot contains a secret value");
        }
        return text;
      } finally {
        globalThis.fetch = previousFetch;
        __setDbForTests(null);
        await client.end({ timeout: 5 });
      }
    }

    const common = {
      now: () => FIXED_NOW,
      getPayerUsdcBalance: async () => 1_000_000_000n,
      timeoutMs: 1_000,
    };

    async function scene(name: SceneName): Promise<string> {
      laneOff();
      const calls: { url: string; paid: boolean }[] = [];
      const note = (url: string, init?: RequestInit) => {
        calls.push({ url, paid: isPaid(init) });
      };

      if (name === "Base で支払いが成功する") {
        await seedCatalog([mk(1, 900)], (url) => baseChallenge(payToFor(Number(/seller(\d)/.exec(url)?.[1] ?? "1"))));
        return capture(async () => {
          const summary = await runL1Batch({
            ...common,
            limit: 1,
            fetchImpl: async (url, init) => {
              note(url, init);
              if (!isPaid(init)) {
                return new Response(baseChallenge(payToFor(1)), { status: 402, headers: { "content-type": "application/json" } });
              }
              return receipt(BASE_TX, "eip155:8453");
            },
          });
          assert.equal(summary.attempted, 1, name);
          assert.equal(summary.settled, 1, name);
          assert.equal(summary.attemptsByNetwork["eip155:8453"], 1, name);
          assert.equal(calls.filter((call) => call.paid).length, 1, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      if (name === "402 でない") {
        await seedCatalog([mk(1, 900)], () => baseChallenge(payToFor(1)));
        return capture(async () => {
          const summary = await runL1Batch({
            ...common,
            limit: 1,
            fetchImpl: async (url, init) => {
              note(url, init);
              return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
            },
          });
          assert.equal(summary.attempted, 0, name);
          assert.equal(summary.settled, 0, name);
          assert.equal(calls.length, 1, name);
          assert.equal(calls[0]?.paid, false, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      if (name === "支払い後が空の 2xx") {
        await seedCatalog([mk(1, 900)], () => baseChallenge(payToFor(1)));
        return capture(async () => {
          const summary = await runL1Batch({
            ...common,
            limit: 1,
            fetchImpl: async (url, init) => {
              note(url, init);
              if (!isPaid(init)) {
                return new Response(baseChallenge(payToFor(1)), { status: 402, headers: { "content-type": "application/json" } });
              }
              return new Response("", { status: 200 });
            },
          });
          assert.equal(summary.attempted, 1, name);
          assert.equal(summary.deliveredNoReceipt, 1, name);
          assert.equal(summary.settled, 0, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      if (name === "5xx") {
        await seedCatalog([mk(1, 900)], () => baseChallenge(payToFor(1)));
        return capture(async () => {
          const summary = await runL1Batch({
            ...common,
            limit: 1,
            fetchImpl: async (url, init) => {
              note(url, init);
              if (!isPaid(init)) {
                return new Response(baseChallenge(payToFor(1)), { status: 402, headers: { "content-type": "application/json" } });
              }
              return new Response("unavailable", { status: 500, headers: { "content-type": "text/plain" } });
            },
          });
          assert.equal(summary.attempted, 1, name);
          assert.equal(summary.settleFailed, 1, name);
          assert.equal(summary.settled, 0, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      if (name === "timeout") {
        await seedCatalog([mk(1, 900)], () => baseChallenge(payToFor(1)));
        return capture(async () => {
          const summary = await runL1Batch({
            ...common,
            limit: 1,
            timeoutMs: 40,
            fetchImpl: (_url, init) =>
              new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                const abort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
                if (!signal) {
                  reject(new Error("missing abort signal"));
                  return;
                }
                if (signal.aborted) {
                  abort();
                  return;
                }
                signal.addEventListener("abort", abort, { once: true });
              }),
          });
          assert.equal(summary.attempted, 0, name);
          assert.equal(summary.skipped >= 1, true, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      if (name === "日次の上限に達している") {
        await seedCatalog([mk(1, 900), mk(2, 100)], (url) => baseChallenge(payToFor(Number(/seller(\d)/.exec(url)?.[1] ?? "1"))));
        const found = rowsOf(
          await db.execute(sql`SELECT id::text AS id FROM x402_endpoints WHERE resource_url = 'https://seller1.example/api' LIMIT 1`),
        );
        const endpointId = found[0]?.id;
        if (typeof endpointId !== "string") throw new Error("daily cap seed missed seller1");
        await db.insert(schema.x402L1Purchases).values({
          endpointId,
          status: "settle_claimed",
          spentUnits: "25000000",
          amountUnits: "25000000",
          network: "eip155:8453",
          payTo: payToFor(1),
        });
        return capture(async () => {
          const summary = await runL1Batch({
            ...common,
            limit: 2,
            fetchImpl: async (url, init) => {
              note(url, init);
              const n = Number(/seller(\d)/.exec(url)?.[1] ?? "2");
              return new Response(baseChallenge(payToFor(n)), { status: 402, headers: { "content-type": "application/json" } });
            },
          });
          assert.equal(summary.settled, 0, name);
          assert.equal(summary.budgetDenied >= 1, true, name);
          assert.equal(calls.every((call) => call.paid === false), true, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      if (name === "売り手の再試験をスキップする") {
        await resetLedger();
        touchEnv("OBSERVATORY_SELLER_RETEST_ENABLED", "true");
        const sellerPayTo = budgetZeroSellerRetestPayTo(payToFor);
        const sellerSceneOpts = budgetZeroSellerRetestRunOptions({
          now: common.now,
          getPayerUsdcBalance: common.getPayerUsdcBalance,
          payTo: sellerPayTo,
          fetchImpl: async (url, init) => {
            note(url, init);
            return new Response("", { status: 500 });
          },
        });
        assert.deepEqual(sellerSceneOpts.sellerRetestCatalog, [
          { ...BUDGET_ZERO_SELLER_RETEST_CATALOG_ENTRY, payTo: sellerPayTo },
        ]);
        assert.equal(sellerSceneOpts.batchBudgetMs, 0);
        assert.equal(sellerSceneOpts.timeoutMs, 30_000);
        return capture(async () => {
          const summary = await runL1Batch(sellerSceneOpts);
          assert.equal(calls.length, 0, name);
          assert.equal(summary.sellerRequestCandidates, 0, name);
          assert.deepEqual(summary.sellerRequestSkips, [], name);
          assert.equal(summary.stoppedForDeadline, true, name);
          assert.equal(summary.attempted, 0, name);
          return summary;
        }, [privateKey, privateKey.slice(2)]);
      }

      assert.equal(name, "XRPL と Stellar のレーンを優先する");
      const xrplPayer = Wallet.fromEntropy(new Uint8Array(16).fill(9));
      const xrplPayTo = Wallet.fromEntropy(new Uint8Array(16).fill(70)).classicAddress;
      const stellarPayer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
      const stellarPayTo = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8)).publicKey();
      touchEnv("OBSERVATORY_XRPL_L1_ENABLED", "true");
      touchEnv("OBSERVATORY_XRPL_SEED", xrplPayer.seed!);
      touchEnv("XRPL_RPC_URL", "https://xrpl.invalid:51234/");
      touchEnv("OBSERVATORY_STELLAR_L1_ENABLED", "true");
      touchEnv("STELLAR_PAYER_SECRET", stellarPayer.secret());
      touchEnv("STELLAR_HORIZON_URL", "http://127.0.0.1:9");
      touchEnv("STELLAR_RPC_URL", "http://127.0.0.1:9");
      touchEnv("L1_LANE_FLOOR_PER_RUN", "1");
      const xrplAccept = {
        scheme: "exact",
        network: "xrpl:0",
        asset: RLUSD_CURRENCY_HEX,
        extra: { issuer: RLUSD_ISSUER, invoiceId: "INV3", sourceTag: 804681468 },
        payTo: xrplPayTo,
        amount: "0.01",
        maxTimeoutSeconds: 300,
      };
      const stellarAccept = {
        scheme: "exact",
        network: STELLAR_PUBNET_CAIP2,
        amount: "100000",
        asset: STELLAR_USDC_SAC,
        payTo: stellarPayTo,
        maxTimeoutSeconds: 60,
        extra: { areFeesSponsored: true },
      };
      const baseAccept = (n: number) => ({
        scheme: "exact",
        network: "eip155:8453",
        amount: "10000",
        asset: BASE_USDC,
        payTo: payToFor(n),
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
      });
      const challengeForLane = (url: string) => {
        if (url.includes("xrpldual")) return JSON.stringify({ x402Version: 2, accepts: [baseAccept(3), xrplAccept] });
        if (url.includes("stellardual")) return JSON.stringify({ x402Version: 2, accepts: [baseAccept(8), stellarAccept] });
        return baseChallenge(payToFor(1), "10000");
      };
      await seedCatalog(
        [
          parseCatalogItem({
            resource: "https://xrpldual.example/api",
            accepts: [baseAccept(3), xrplAccept],
            extensions: { bazaar: { info: { input: { method: "GET" } } } },
            quality: { l30DaysTotalCalls: 1, l30DaysUniquePayers: 1 },
          }),
          parseCatalogItem({
            resource: "https://stellardual.example/api",
            accepts: [baseAccept(8), stellarAccept],
            extensions: { bazaar: { info: { input: { method: "GET" } } } },
            quality: { l30DaysTotalCalls: 1, l30DaysUniquePayers: 1 },
          }),
        ],
        challengeForLane,
      );
      const secrets = [privateKey, privateKey.slice(2), xrplPayer.seed ?? "", stellarPayer.secret()];
      return capture(async () => {
        const summary = await runL1Batch({
          ...common,
          limit: 2,
          getXrplSigningInputs: async () => ({ sequence: 7, validatedLedgerIndex: 99_000_000, feeDrops: "12" }),
          createStellarPayment: async () => ({ transaction: "AAAA-characterization" }),
          fetchImpl: async (url, init) => {
            note(url, init);
            if (!isPaid(init)) {
              return new Response(challengeForLane(url), { status: 402, headers: { "content-type": "application/json" } });
            }
            const raw = new Headers(init?.headers).get("PAYMENT-SIGNATURE") ?? new Headers(init?.headers).get("X-PAYMENT") ?? "";
            const envelope = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { accepted?: { network?: string } };
            const network = envelope.accepted?.network ?? "";
            const transaction = network === "xrpl:0" ? XRPL_TX : network === STELLAR_PUBNET_CAIP2 ? STELLAR_TX : BASE_TX;
            return receipt(transaction, network);
          },
        });
        assert.equal(summary.laneFloor.xrpl, 1, name);
        assert.equal(summary.laneFloor.stellar, 1, name);
        assert.equal(summary.attemptsByNetwork["xrpl:0"], 1, name);
        assert.equal(summary.attemptsByNetwork[STELLAR_PUBNET_CAIP2], 1, name);
        assert.equal(calls.filter((call) => call.paid).length, 2, name);
        return summary;
      }, secrets);
    }

    try {
      for (const name of SCENE_NAMES) {
        const first = await scene(name);
        const second = await scene(name);
        assert.equal(second, first, `${name} ${firstDifference(first, second)}`);
        const file = path.join(FIXTURE_DIR, `${name}.json`);
        if (process.env.L1_CHARACTERIZATION_REFRESH === "1") {
          writeFileSync(file, first);
        } else {
          assert.equal(readFileSync(file, "utf8"), first, name);
        }
      }
    } finally {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
}

function stabilizeWrites(writes: readonly WriteCall[]): WriteCall[] {
  return writes.map((write) => {
    const params = write.params.map((param) => param);
    for (const match of write.sql.matchAll(/latency_ms"?\s*=\s*\$(\d+)/gi)) {
      const index = Number(match[1]) - 1;
      if (index >= 0 && index < params.length && typeof params[index] === "number") params[index] = "«ms»";
    }
    return { sql: write.sql, params };
  });
}

function firstDifference(left: string, right: string): string {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return `at ${index} (${left.length} vs ${right.length}): ${JSON.stringify(left.slice(index, index + 80))} <> ${JSON.stringify(right.slice(index, index + 80))}`;
}

function canonicalize(root: unknown): unknown {
  const uuids = new Map<string, string>();
  let uuidCount = 0;
  const uuidToken = (raw: string): string => {
    const key = raw.toLowerCase();
    const existing = uuids.get(key);
    if (existing) return existing;
    uuidCount += 1;
    const token = `«uuid:${uuidCount}»`;
    uuids.set(key, token);
    return token;
  };
  const visit = (value: unknown): unknown => {
    if (value === null || value === undefined) return value ?? null;
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return "«time»";
    if (typeof Buffer !== "undefined" && Buffer.isBuffer(value)) return `«bytes:${value.length}»`;
    if (value instanceof Uint8Array) return `«bytes:${value.byteLength}»`;
    if (Array.isArray(value)) return value.map((item) => visit(item));
    if (typeof value === "object") {
      const source = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(source).sort()) {
        if (source[key] === undefined) continue;
        if (key === "laneFetchMs" && source[key] && typeof source[key] === "object") {
          const lanes = source[key] as Record<string, unknown>;
          out[key] = Object.fromEntries(Object.keys(lanes).sort().map((lane) => [lane, "«ms»"]));
          continue;
        }
        out[key] = REDACT_KEYS.has(key) ? "«redacted»" : visit(source[key]);
      }
      return out;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "«num»";
      if (value > 1_000_000_000_000) return "«ms»";
      if (Number.isInteger(value) && value >= 1_700_000_000 && value <= 1_900_000_000) return "«sec»";
      return value;
    }
    if (typeof value === "string") return visitString(value);
    return value;
  };
  const visitString = (input: string): string => {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input)) return uuidToken(input);
    if (/^0x[0-9a-fA-F]{64,}$/.test(input)) return "«hex»";
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(input)) return "«time»";
    const embedded = input.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      (match) => uuidToken(match),
    );
    const parsed = parseJsonContainer(embedded);
    if (parsed !== null) return JSON.stringify(visit(parsed));
    return embedded;
  };
  return visit(root);
}

function parseJsonContainer(input: string): unknown | null {
  if (input.length < 2 || (input[0] !== "{" && input[0] !== "[")) return null;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return null;
  }
}
