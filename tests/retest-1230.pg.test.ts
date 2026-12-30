// ============================================================
// 売り手の申し込み2件（2026-12-29・計13本・Base）を、購入の実行（runL1Batch）に通す。外への通信は無い。
//
// 402 は 2026-12-30 に未払いで1本1回読んだ実物（tests/fixtures/retest-1230-402-2026-12-30.json）。
// 守ること:
//  1. 1回の実行は10件まで。2回で13本を全部買い、3回目は何も買わない（要求も送らない）。
//  2. 払う額は 402 の額。上限までの値動きなら買い、上限を1単位でも超えたら署名しない。全部が上限の額でも合計は 0.07 USDC 以下。
//  3. x402-bazaar-rank は、402 が宣言した見本のクエリを付けて払う。払う前に同じ要求で 402 を読み直し、そこで額か宛先が変われば署名しない。
//  4. Hurdlerz は URL だけを送る（見本の matrix は足さない）。必須の宣言があっても見送りにならない。
//  5. 宛先か資産が違えば署名しない。支払いの後に売り手が失敗しても、2回目は買わない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/retest-1230.pg.test.ts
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
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import type * as Drizzle from "drizzle-orm";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("retest 1230 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  // anvil の公開の試験鍵。
  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
  const PAYER = privateKeyToAccount(TEST_PK).address;
  const BASE = "eip155:8453";
  const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const OTHER = "0x1111111111111111111111111111111111111111";
  const INDEX_SQL = path.join(__dirname, "..", "scripts", "sql", "2026-10-30-seller-retest-request-id-unique.sql");
  type Accept = { network: string; amount: string; asset: string; payTo: string };
  type Doc = { x402Version: number; accepts: Accept[]; extensions: { bazaar: { info: { input: { queryParams: Record<string, unknown> } } } } };
  const DOCS = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "retest-1230-402-2026-12-30.json"), "utf8")) as Record<string, Doc>;
  const IDS = Object.keys(DOCS);
  const HURDLERZ = "hurdlerz-2026-12-29-route";
  const baseAccept = (id: string) => DOCS[id]!.accepts.find((a) => a.network === BASE)!;
  // 払う要求の URL（依頼の URL に、402 が宣言した見本を足したもの）。Hurdlerz は依頼の URL のまま。
  const paidUrlOf = (req: SellerRetestRequest) => {
    if (req.id === HURDLERZ) return req.url;
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(DOCS[req.id]!.extensions.bazaar.info.input.queryParams)) q.append(k, String(v));
    return `${req.url}?${q}`;
  };

  let db!: NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>;
  let sql!: typeof Drizzle.sql;
  let l1!: typeof L1Runner;
  let schema!: typeof import("@/lib/db/schema");
  let rows: SellerRetestRequest[] = [];

  const ENV: Record<string, string | undefined> = {
    OBSERVATORY_L1_ENABLED: "true",
    OBSERVATORY_WALLET_PRIVATE_KEY: TEST_PK,
    OBSERVATORY_SELLER_RETEST_ENABLED: "true",
    OBSERVATORY_SELLER_RETEST_TEST_LIST: undefined,
    OBSERVATORY_L1_CENSUS: undefined,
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
    accepted: { network: string; asset: string };
    resource?: { url: string };
    payload: { signature: Hex; authorization: { from: Hex; to: Hex; value: string; validAfter: string; validBefore: string; nonce: Hex } };
  };
  type Paid = { id: string; url: string; method: string; body: string | null; envelope: Envelope };
  /** change の second は、払う要求と同じ URL（クエリつき）で読み直した 402 のとき true。 */
  const wall = (change: (a: Accept, id: string, second: boolean) => Accept = (a) => a, paidStatus = 200) => {
    const paid: Paid[] = [];
    const unpaid: { id: string; url: string }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const req = rows.find((r) => r.url === url.split("?")[0]);
      if (!req) return new Response("unexpected url", { status: 404 });
      const sig = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
      if (!sig) {
        unpaid.push({ id: req.id, url });
        const src = DOCS[req.id]!;
        const doc = { ...src, accepts: src.accepts.map((a) => (a.network === BASE ? change(a, req.id, url.includes("?")) : a)) };
        return new Response(JSON.stringify({ error: "Payment required" }), {
          status: 402,
          headers: { "content-type": "application/json", "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(doc)).toString("base64") },
        });
      }
      const body = typeof init?.body === "string" ? init.body : null;
      paid.push({ id: req.id, url, method: init?.method ?? "GET", body, envelope: JSON.parse(Buffer.from(sig, "base64").toString("utf8")) });
      if (paidStatus !== 200) return new Response(JSON.stringify({ error: "failed" }), { status: paidStatus });
      const receipt = { success: true, transaction: `0x${createHash("sha256").update(url).digest("hex")}`, network: BASE, payer: PAYER };
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json", "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(receipt)).toString("base64") },
      });
    };
    return { paid, unpaid, fetchImpl };
  };

  const run = (fetchImpl: (u: string, i?: RequestInit) => Promise<Response>, catalog: readonly SellerRetestRequest[] = rows) =>
    l1.runL1Batch({
      getPayerUsdcBalance: async () => 1_000_000_000n,
      fetchImpl,
      limit: 0,
      batchBudgetMs: 900_000,
      timeoutMs: 5_000,
      sellerRetestCatalog: catalog,
    });
  /** 13本は1回の上限（10件）を超えるので、2回に分けて全部を通す。 */
  const runTwice = async (fetchImpl: (u: string, i?: RequestInit) => Promise<Response>) => [await run(fetchImpl), await run(fetchImpl)];

  const signedRows = async () =>
    db.select().from(schema.x402L1Purchases).where(sql`auth_nonce IS NOT NULL AND raw_response_meta->>'sellerRequestId' LIKE '%-2026-12-29-%'`);
  const totalSigned = (paid: Paid[]) => paid.reduce((n, p) => n + BigInt(p.envelope.payload.authorization.value), 0n);

  before(async () => {
    l1 = await import("@/lib/observatory/l1-runner");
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

  test("the thirteen rows are bought in two runs, at the 402 amount, with the declared example, and once", async () => {
    const w = wall();
    const first = await run(w.fetchImpl);
    assert.equal(first.attempted, 10, JSON.stringify(first));
    assert.deepEqual(first.sellerRequestSkips, IDS.slice(10).map((id) => ({ id, reason: "run_limit" })));
    const second = await run(w.fetchImpl);
    assert.equal(second.attempted, 3, JSON.stringify(second));
    assert.deepEqual(second.sellerRequestSkips, []);
    assert.deepEqual(w.paid.map((p) => p.id), IDS);

    for (const p of w.paid) {
      const req = rows.find((r) => r.id === p.id)!;
      const accept = baseAccept(p.id);
      assert.equal(p.url, paidUrlOf(req), p.id);
      assert.equal(p.method, "GET", p.id);
      assert.equal(p.body, null, p.id);
      // 無払いの要求は、依頼の URL と、違うときだけ払う要求と同じ URL の1本ずつ。
      const reads = w.unpaid.filter((u) => u.id === p.id).map((u) => u.url);
      assert.deepEqual(reads, p.id === HURDLERZ ? [req.url] : [req.url, p.url], p.id);
      assert.equal(p.envelope.accepted.network, BASE, p.id);
      assert.equal(p.envelope.accepted.asset, BASE_USDC, p.id);
      const auth = p.envelope.payload.authorization;
      assert.equal(auth.to.toLowerCase(), req.payTo.toLowerCase(), p.id);
      assert.equal(String(auth.value), accept.amount, p.id);
      assert.ok(BigInt(auth.value) <= BigInt(req.amountUnits!), p.id);
      const signed = await verifyTypedData({
        address: PAYER,
        domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE_USDC },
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
    const spent = IDS.reduce((n, id) => n + BigInt(baseAccept(id).amount), 0n);
    assert.equal(totalSigned(w.paid), spent);
    assert.equal(BigInt(first.spentUnitsTotal) + BigInt(second.spentUnitsTotal), spent);
    assert.equal((await signedRows()).length, 13);

    const again = wall();
    assert.equal((await run(again.fetchImpl)).attempted, 0);
    assert.equal(again.unpaid.length + again.paid.length, 0);
  });

  test("a price that moved up to the row's limit is paid as asked, and the whole set stays within 0.07 USDC", async () => {
    const w = wall((a, id) => ({ ...a, amount: rows.find((r) => r.id === id)!.amountUnits! }));
    await runTwice(w.fetchImpl);
    assert.equal(w.paid.length, 13);
    for (const p of w.paid) assert.equal(String(p.envelope.payload.authorization.value), rows.find((r) => r.id === p.id)!.amountUnits, p.id);
    assert.ok(totalSigned(w.paid) <= 70_000n, String(totalSigned(w.paid)));
  });

  for (const [name, change] of [
    ["one unit above the row's limit", (a: Accept, id: string) => ({ ...a, amount: String(BigInt(rows.find((r) => r.id === id)!.amountUnits!) + 1n) })],
    ["another payTo", (a: Accept) => ({ ...a, payTo: OTHER })],
    ["another asset", (a: Accept) => ({ ...a, asset: OTHER })],
  ] as const) {
    test(`nothing is signed when the 402 shows ${name}`, async () => {
      const w = wall(change);
      const [first, second] = await runTwice(w.fetchImpl);
      assert.deepEqual(w.unpaid.map((u) => u.id), IDS);
      assert.equal(w.paid.length, 0);
      assert.equal(first!.spentUnitsTotal, "0");
      assert.equal(second!.spentUnitsTotal, "0");
      assert.equal((await signedRows()).length, 0);
    });
  }

  for (const [name, change] of [
    ["an amount above the row's limit", (a: Accept, id: string) => ({ ...a, amount: String(BigInt(rows.find((r) => r.id === id)!.amountUnits!) + 1n) })],
    ["another payTo", (a: Accept) => ({ ...a, payTo: OTHER })],
  ] as const) {
    test(`nothing is signed when the 402 on the request to be paid shows ${name}`, async () => {
      const w = wall((a, id, second) => (second ? change(a, id) : a));
      await runTwice(w.fetchImpl);
      // Hurdlerz は読み直しが無いので、最初に読んだ 402 のまま買う。残り12本は読み直しで止まる。
      assert.deepEqual(w.paid.map((p) => p.id), [HURDLERZ]);
      assert.equal(w.unpaid.length, 1 + 12 * 2);
      assert.equal((await signedRows()).length, 1);
    });
  }

  test("a purchase the seller failed after payment is not tried again", async () => {
    const w = wall(undefined, 500);
    await runTwice(w.fetchImpl);
    assert.equal(w.paid.length, 13);
    // 翌日以降の実行でも買わない（その日の試行の印でなく、署名した記録で止まる）。
    await db.execute(sql`UPDATE x402_l1_purchases SET attempted_at = attempted_at - interval '40 days'`);
    const again = wall();
    assert.equal((await run(again.fetchImpl)).attempted, 0);
    assert.equal(again.unpaid.length + again.paid.length, 0);
  });
}
