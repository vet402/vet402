// 売り手依頼列: POST で依頼に本文が無く、生きている 402 が本文を宣言しないときは署名前に見送る（post_body_not_declared）。
//
// Run (unit + PG when TEST_DATABASE_URL is set):
//   env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/l1-seller-request-post-body-not-declared.test.ts
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { selectPaidRequestBody, declaredRequestBodyFromDoc } from "@/lib/observatory/declared-input-rules";
import { sellerRequestUnpaidOf } from "@/lib/observatory/seller-retest";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const L1_RUNNER_FILE = path.join(__dirname, "..", "src", "lib", "observatory", "l1-runner.ts");
const INDEX_SQL_FILE = path.join(__dirname, "..", "scripts", "sql", "2026-10-30-seller-retest-request-id-unique.sql");

const POST_NO_BODY_ID = "test-seller-post-no-body";
const POST_NO_BODY_URL = "https://mock-seller-retest.example/route/post-no-body";

test("前提: 依頼に body のない POST は unpaid に body が載らず、402 未宣言なら paid 本文は empty", () => {
  const req: SellerRetestRequest = {
    id: POST_NO_BODY_ID,
    requestedOn: "2026-10-30",
    sellerDomain: "mock-post-no-body.example",
    url: POST_NO_BODY_URL,
    method: "POST",
    network: "eip155:8453",
    payTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    expiresOn: "2027-01-01",
    amountUnits: "5000",
  };
  const unpaid = sellerRequestUnpaidOf(req, "0xf39Fd6e51aad88F6F4ce6bBFCB3678f9CF0C731");
  assert.equal("body" in unpaid && unpaid.body !== undefined, false);
  const paid = selectPaidRequestBody({
    sellerRequestBody: null,
    declared: declaredRequestBodyFromDoc({ x402Version: 2, accepts: [] }),
    operatorExample: null,
  });
  assert.deepEqual(paid, { body: "{}", source: "empty" });
  // 変更前（post_body_not_declared 関門追加前）は seller_request 列だけこの empty のまま
  // reserveSpend / signX402Payment まで進んだ（Arc Gateway 以外に gateway_post_body_unknown は無い）。
});

test("source: seller_request POST 本文未宣言は署名前に post_body_not_declared で見送る", () => {
  const text = readFileSync(L1_RUNNER_FILE, "utf8");
  assert.match(
    text,
    /candidate\.sellerRequest[\s\S]*method === "POST"[\s\S]*!candidate\.sellerRequestUnpaid\?\.body[\s\S]*paidRequestBody\?\.source !== "declared"[\s\S]*skipReason: "post_body_not_declared"/,
  );
});

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l1 seller request post body not declared (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST = "1";

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const PAYER = "0xf39Fd6e51aad88F6F4ce6bBFCB3678f9CF0C731".toLowerCase();

  type Db = NonNullable<ReturnType<typeof import("@/lib/db/client").getDb>>;
  let db!: Db;
  let sql!: typeof import("drizzle-orm").sql;
  let schema!: typeof import("@/lib/db/schema");
  let l1!: typeof import("@/lib/observatory/l1-runner");
  let sr!: typeof import("@/lib/observatory/seller-retest");
  let srq!: typeof import("@/lib/observatory/seller-retest-requests");
  let catalog!: readonly SellerRetestRequest[];
  let BASE_USDC = "";

  const POST_NO_BODY: SellerRetestRequest = {
    id: POST_NO_BODY_ID,
    requestedOn: "2026-10-30",
    sellerDomain: "mock-post-no-body.example",
    url: POST_NO_BODY_URL,
    method: "POST",
    network: "eip155:8453",
    payTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    expiresOn: "2027-01-01",
    amountUnits: "5000",
  };

  const rowsOf = (raw: unknown): Record<string, unknown>[] =>
    (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

  const state = new Map<string, { bodyDeclJson?: string }>();

  const challengeDoc = (payTo: string, bodyDeclJson?: string) => {
    const core = {
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "5000",
          asset: BASE_USDC,
          payTo,
          maxTimeoutSeconds: 300,
          extra: { name: "USD Coin", version: "2" },
        },
      ],
    };
    if (bodyDeclJson === undefined) return JSON.stringify(core);
    return JSON.stringify(core).replace(
      '"accepts":',
      `"extensions":{"bazaar":{"info":{"input":{"body":${bodyDeclJson}}}}},"accepts":`,
    );
  };

  const payToForUrl = (url: string): string => {
    if (url.includes("post-no-body")) return POST_NO_BODY.payTo;
    if (url.includes("/post-2")) return catalog.find((r) => r.id === "test-seller-retest-2")!.payTo;
    if (url.includes("/route/1")) return catalog.find((r) => r.id === "test-seller-retest-1")!.payTo;
    return catalog[0]!.payTo;
  };

  const txForUrl = (url: string) => `0xabc${createHash("sha256").update(url).digest("hex").slice(0, 58)}`;

  const fetchImpl = async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const paid = headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT");
    const payTo = payToForUrl(url);
    if (!paid) {
      const st = state.get(url) ?? {};
      return new Response(challengeDoc(payTo, st.bodyDeclJson), {
        status: 402,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "PAYMENT-RESPONSE": Buffer.from(
          JSON.stringify({ success: true, transaction: txForUrl(url), network: "eip155:8453", payer: PAYER }),
        ).toString("base64"),
      },
    });
  };

  const sellerCatalog = () => {
    const base = catalog.filter((r) => r.id !== "test-seller-retest-expired");
    return base.some((r) => r.id === POST_NO_BODY_ID) ? base : [...base, POST_NO_BODY];
  };

  const purchaseRowsForRequest = async (requestId: string) =>
    Number(
      rowsOf(
        await db.execute(sql`
          SELECT count(*)::int AS n FROM x402_l1_purchases
          WHERE raw_response_meta->>'sellerRequestId' = ${requestId}
        `),
      )[0]?.n ?? 0,
    );

  const seedOnlyPending = async (pendingIds: readonly string[]) => {
    await db.execute(sql`TRUNCATE x402_l1_purchases RESTART IDENTITY`);
    for (const req of sellerCatalog()) {
      if (pendingIds.includes(req.id)) continue;
      const endpointId = await sr.ensureSellerRetestEndpoint(db, req, PAYER);
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        status: "settle_failed",
        payer: PAYER,
        authNonce: `done-${req.id}`,
        spentUnits: "5000",
        rawResponseMeta: { selection: "seller_request", sellerRequestId: req.id },
      });
    }
  };

  const runSeller = (extra: Parameters<typeof l1.runL1Batch>[0] = {}) =>
    l1.runL1Batch({
      getPayerUsdcBalance: async () => 1_000_000_000n,
      fetchImpl,
      limit: 0,
      batchBudgetMs: 900_000,
      timeoutMs: 5_000,
      sellerRetestCatalog: sellerCatalog(),
      ...extra,
    });

  before(async () => {
    const dbMod = await import("@/lib/db/client");
    db = dbMod.getDb()!;
    ({ sql } = await import("drizzle-orm"));
    schema = await import("@/lib/db/schema");
    l1 = await import("@/lib/observatory/l1-runner");
    sr = await import("@/lib/observatory/seller-retest");
    srq = await import("@/lib/observatory/seller-retest-requests");
    catalog = srq.sellerRetestRequestCatalog();
    const payerMod = await import("@/lib/observatory/x402-payer");
    BASE_USDC = payerMod.BASE_USDC;
    await db.execute(sql.raw(readFileSync(INDEX_SQL_FILE, "utf8")));
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    process.env.OBSERVATORY_SELLER_RETEST_ENABLED = "true";
    process.env.OBSERVATORY_L1_CENSUS = "false";
    process.env.L1_LANE_FLOOR_PER_RUN = "0";
  });

  after(() => {
    delete process.env.OBSERVATORY_SELLER_RETEST_TEST_LIST;
  });

  beforeEach(async () => {
    state.clear();
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_l1_purchases RESTART IDENTITY`,
    );
  });

  test("(a) POST・依頼に body 無し・402 に本文宣言無し: 署名しない・spent 0・post_body_not_declared", async () => {
    await seedOnlyPending([POST_NO_BODY_ID]);
    const rowsBefore = Number(rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_l1_purchases`))[0]?.n ?? 0);
    const url = srq.resolveSellerRetestUrl(POST_NO_BODY.url, PAYER);
    state.set(url, {});
    let signCalls = 0;
    const summary = await runSeller({
      fetchImpl: async (u, init) => {
        const headers = new Headers(init?.headers);
        if (headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT")) signCalls++;
        return fetchImpl(u, init);
      },
    });
    assert.equal(signCalls, 0);
    assert.equal(summary.attempted, 0);
    assert.equal(summary.spentUnitsTotal, "0");
    assert.ok(summary.sellerRequestSkips.some((s) => s.id === POST_NO_BODY_ID && s.reason === "post_body_not_declared"));
    assert.equal(await purchaseRowsForRequest(POST_NO_BODY_ID), 0);
    // seedOnlyPending が他の依頼を済みにするために入れた行だけが残り、新しい行は1つも書かれない。
    const rowsAfter = Number(rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_l1_purchases`))[0]?.n ?? 0);
    assert.equal(rowsAfter, rowsBefore);
  });

  test("(b) POST・依頼に body 無し・402 に bazaar input.body: 本文つきで買う", async () => {
    await seedOnlyPending([POST_NO_BODY_ID]);
    const url = srq.resolveSellerRetestUrl(POST_NO_BODY.url, PAYER);
    const declaredJson = '{"task":"weekly-retest"}';
    state.set(url, { bodyDeclJson: declaredJson });
    const paidBodies: string[] = [];
    const summary = await runSeller({
      fetchImpl: async (u, init) => {
        const headers = new Headers(init?.headers);
        if (u === url && (headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT"))) {
          paidBodies.push(String(init?.body));
        }
        return fetchImpl(u, init);
      },
    });
    assert.equal(summary.attempted, 1, JSON.stringify(summary.sellerRequestSkips));
    assert.deepEqual(paidBodies, [declaredJson]);
    assert.ok(!summary.sellerRequestSkips.some((s) => s.reason === "post_body_not_declared"));
  });

  test("(c) POST・依頼に body あり: 従来どおり依頼の本文で買う", async () => {
    const req = catalog.find((r) => r.id === "test-seller-retest-2")!;
    assert.ok(req.body);
    await seedOnlyPending([req.id]);
    const url = srq.resolveSellerRetestUrl(req.url, PAYER);
    state.set(url, {});
    const paidBodies: string[] = [];
    const summary = await runSeller({
      fetchImpl: async (u, init) => {
        const headers = new Headers(init?.headers);
        if (u === url && (headers.has("PAYMENT-SIGNATURE") || headers.has("X-PAYMENT"))) {
          paidBodies.push(String(init?.body));
        }
        return fetchImpl(u, init);
      },
    });
    assert.equal(summary.attempted, 1, JSON.stringify(summary.sellerRequestSkips));
    assert.deepEqual(paidBodies, [req.body]);
    assert.ok(!summary.sellerRequestSkips.some((s) => s.reason === "post_body_not_declared"));
  });

  test("(d) GET 依頼: 従来どおり買う（post_body_not_declared にならない）", async () => {
    const req = catalog.find((r) => r.id === "test-seller-retest-1")!;
    assert.equal(req.method, "GET");
    await seedOnlyPending([req.id]);
    const url = srq.resolveSellerRetestUrl(req.url, PAYER);
    state.set(url, {});
    const summary = await runSeller();
    assert.equal(summary.attempted, 1, JSON.stringify(summary.sellerRequestSkips));
    assert.ok(!summary.sellerRequestSkips.some((s) => s.reason === "post_body_not_declared"));
  });
}