// ============================================================
// vet402 が選んだ Celo の4件（2026-12-30）を、購入の実行（runL1Batch）に通す。外への通信は無い。
//
// 402 は 2026-12-30 に未払いで読んだ実物（tests/fixtures/celo-four-402-2026-12-30.json）。
// 守ること:
//  1. 4件が1回の実行で全部選ばれ、Celo の USDC で、表の額・宛先・URL・本文のとおりに1回だけ払う。
//  2. 本番と同じく宣言のクエリの許可リストに Celo があっても、宣言の例（days=2 など）は送らない。
//  3. Open Rails は、同じ出品の 2026-11-12 の購入があっても新しい id で買う。
//  4. 額か宛先が 402 で変わった時、Celo の旗が無い時は、署名しない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/celo-four-retest.pg.test.ts
// ============================================================
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { verifyTypedData } from "viem";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type * as L1Runner from "@/lib/observatory/l1-runner";
import type * as SellerRetest from "@/lib/observatory/seller-retest";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import type * as Drizzle from "drizzle-orm";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("celo four retest (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  // anvil の公開の試験鍵。
  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
  const PAYER = privateKeyToAccount(TEST_PK).address;
  const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
  const INDEX_SQL = path.join(__dirname, "..", "scripts", "sql", "2026-10-30-seller-retest-request-id-unique.sql");
  type Doc = { x402Version: number; accepts: Record<string, unknown>[] };
  const DOCS = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "celo-four-402-2026-12-30.json"), "utf8")) as Record<string, Doc>;
  const IDS = Object.keys(DOCS);

  let db!: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>;
  let sql!: typeof Drizzle.sql;
  let l1!: typeof L1Runner;
  let sr!: typeof SellerRetest;
  let schema!: typeof import("@/lib/db/schema");
  let rows: SellerRetestRequest[] = [];

  const ENV: Record<string, string | undefined> = {
    OBSERVATORY_L1_ENABLED: "true",
    OBSERVATORY_WALLET_PRIVATE_KEY: TEST_PK,
    OBSERVATORY_SELLER_RETEST_ENABLED: "true",
    OBSERVATORY_SELLER_RETEST_TEST_LIST: undefined,
    OBSERVATORY_L1_CENSUS: undefined,
    OBSERVATORY_CELO_L1_ENABLED: "true",
    CELO_RPC_URL: "https://celo-rpc.invalid",
    OBSERVATORY_L1_DECLARED_QUERY_NETWORKS: "eip155:8453,base,eip155:42220",
  };
  const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  const setEnv = (env: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  type Hex = `0x${string}`;
  type Envelope = {
    network?: string;
    accepted?: { network: string; asset: string };
    resource?: { url: string };
    payload: { signature: Hex; authorization: { from: Hex; to: Hex; value: string; validAfter: string; validBefore: string; nonce: Hex } };
  };
  type Paid = { id: string; url: string; method: string; body: string | null; headerName: string; envelope: Envelope };
  const wall = (change: (id: string, accept: Record<string, unknown>) => Record<string, unknown> = (_id, a) => a) => {
    const paid: Paid[] = [];
    const unpaid: { url: string; method: string; body: string | null }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const req = rows.find((r) => r.url === url);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : null;
      const headers = new Headers(init?.headers);
      const headerName = headers.has("X-PAYMENT") ? "X-PAYMENT" : "PAYMENT-SIGNATURE";
      const sig = headers.get(headerName);
      if (!req) return new Response("unexpected url", { status: 404 });
      if (!sig) {
        unpaid.push({ url, method, body });
        const src = DOCS[req.id]!;
        const doc = JSON.stringify({ ...src, accepts: src.accepts.map((a) => change(req.id, a)) });
        return src.x402Version === 1
          ? new Response(doc, { status: 402, headers: { "content-type": "application/json" } })
          : new Response(JSON.stringify({ error: "Payment required" }), {
              status: 402,
              headers: { "content-type": "application/json", "PAYMENT-REQUIRED": Buffer.from(doc).toString("base64") },
            });
      }
      paid.push({ id: req.id, url, method, body, headerName, envelope: JSON.parse(Buffer.from(sig, "base64").toString("utf8")) });
      const receipt = { success: true, transaction: `0x${createHash("sha256").update(url).digest("hex")}`, network: "eip155:42220", payer: PAYER };
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          [headerName === "X-PAYMENT" ? "X-PAYMENT-RESPONSE" : "PAYMENT-RESPONSE"]: Buffer.from(JSON.stringify(receipt)).toString("base64"),
        },
      });
    };
    return { paid, unpaid, fetchImpl };
  };

  const run = (fetchImpl: (u: string, i?: RequestInit) => Promise<Response>) =>
    l1.runL1Batch({
      getPayerUsdcBalance: async () => 1_000_000_000n,
      fetchImpl,
      limit: 0,
      batchBudgetMs: 900_000,
      timeoutMs: 5_000,
      sellerRetestCatalog: rows,
    });

  const ledger = async () =>
    db
      .select()
      .from(schema.x402L1Purchases)
      .where(sql`auth_nonce IS NOT NULL AND raw_response_meta->>'sellerRequestId' LIKE '%-2026-12-30-celo-%'`);

  before(async () => {
    l1 = await import("@/lib/observatory/l1-runner");
    sr = await import("@/lib/observatory/seller-retest");
    schema = await import("@/lib/db/schema");
    ({ sql } = await import("drizzle-orm"));
    const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
    // 期限だけ先へ延ばした写し（期限の日を過ぎても、この試験が日付で落ちないように）。
    rows = IDS.map((id) => ({ ...SELLER_RETEST_REQUESTS.find((r) => r.id === id)!, expiresOn: "2099-12-31" }));
    const { getDb } = await import("@/lib/db/client");
    db = getDb()!;
    await db.execute(sql.raw(readFileSync(INDEX_SQL, "utf8")));
  });
  after(() => setEnv(saved));
  beforeEach(async () => {
    setEnv(ENV);
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases RESTART IDENTITY`,
    );
  });

  test("the four rows are bought in one run, in Celo USDC, as written in the list, and once", async () => {
    // Open Rails の前の購入（別の id・同じ出品）。
    const rails = rows.find((r) => r.id === "open-rails-2026-12-30-celo-block")!;
    await db.insert(schema.x402L1Purchases).values({
      endpointId: await sr.ensureSellerRetestEndpoint(db, rails, PAYER),
      status: "settled",
      payer: PAYER,
      network: "eip155:42220",
      httpStatusPaid: 200,
      authNonce: "open-rails-1112-nonce",
      spentUnits: "500",
      attemptedAt: new Date(Date.now() - 48 * 86_400_000),
      rawResponseMeta: { selection: "seller_request", sellerRequestId: "open-rails-2026-11-12-celo-block" },
    });

    const w = wall();
    const s = await run(w.fetchImpl);
    assert.deepEqual(s.sellerRequestSkips, [], JSON.stringify(s));
    assert.equal(s.attempted, 4);
    assert.deepEqual(w.paid.map((p) => p.id), IDS);
    assert.equal(s.spentUnitsTotal, "111500");

    for (const p of w.paid) {
      const req = rows.find((r) => r.id === p.id)!;
      assert.equal(p.url, req.url, p.id);
      assert.equal(p.method, req.method, p.id);
      assert.equal(p.body, req.body ?? null, p.id);
      const v1 = p.id.startsWith("vigia-");
      assert.equal(p.headerName, v1 ? "X-PAYMENT" : "PAYMENT-SIGNATURE", p.id);
      if (v1) assert.equal(p.envelope.network, "celo");
      else {
        assert.equal(p.envelope.accepted?.network, "eip155:42220", p.id);
        assert.equal(p.envelope.accepted?.asset, CELO_USDC, p.id);
        assert.equal(p.envelope.resource?.url, p.url, p.id);
      }
      const auth = p.envelope.payload.authorization;
      assert.equal(auth.to.toLowerCase(), req.payTo.toLowerCase(), p.id);
      assert.equal(String(auth.value), req.amountUnits, p.id);
      const signed = await verifyTypedData({
        address: PAYER,
        domain: { name: "USDC", version: "2", chainId: 42220, verifyingContract: CELO_USDC },
        types: {
          TransferWithAuthorization: [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        message: { ...auth, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore) },
        signature: p.envelope.payload.signature,
      });
      assert.equal(signed, true, p.id);
    }
    for (const u of w.unpaid) assert.ok(!u.url.includes("days="), u.url);

    const bought = await ledger();
    assert.equal(bought.length, 4);
    for (const b of bought) {
      assert.equal(b.network, "eip155:42220");
      assert.equal(b.httpStatusPaid, 200);
    }

    const again = wall();
    assert.equal((await run(again.fetchImpl)).attempted, 0);
    assert.equal(again.paid.length, 0);
    assert.equal(again.unpaid.length, 0);
  });

  for (const [name, change] of [
    ["one unit more", (a: Record<string, unknown>) => ("amount" in a ? { ...a, amount: String(BigInt(a.amount as string) + 1n) } : { ...a, maxAmountRequired: String(BigInt(a.maxAmountRequired as string) + 1n) })],
    ["another payTo", (a: Record<string, unknown>) => ({ ...a, payTo: "0x1111111111111111111111111111111111111111" })],
    ["no Celo USDC", (a: Record<string, unknown>) => (a.asset === CELO_USDC ? { ...a, asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" } : a)],
  ] as const) {
    test(`nothing is signed when the 402 shows ${name}`, async () => {
      const w = wall((_id, a) => change(a));
      const s = await run(w.fetchImpl);
      assert.equal(w.unpaid.length, 4);
      assert.equal(w.paid.length, 0);
      assert.equal(s.spentUnitsTotal, "0");
      assert.equal(s.sellerRequestSkips.length, 4);
      assert.equal((await ledger()).length, 0);
    });
  }

  test("nothing is signed while the Celo lane is off", async () => {
    delete process.env.OBSERVATORY_CELO_L1_ENABLED;
    const w = wall();
    const s = await run(w.fetchImpl);
    assert.equal(w.paid.length, 0);
    assert.equal(s.spentUnitsTotal, "0");
    assert.equal((await ledger()).length, 0);
  });
}
