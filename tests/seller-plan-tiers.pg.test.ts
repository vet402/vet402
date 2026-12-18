// 売り手枠の3段。受取は使い捨て Postgres の settlements で数える。facilitator は偽物。
// TEST_DATABASE_URL が要る。シェルには DATABASE_URL を置かない。このファイルの中だけで代入する。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { Hex } from "viem";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";

const TEST_DB = process.env.TEST_DATABASE_URL;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_LOWER = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ZERO = "0x0000000000000000000000000000000000000000";
const PAYEE = "0x1111111111111111111111111111111111111111";
const PAYER = "0x2222222222222222222222222222222222222222";

if (!TEST_DB) {
  test("seller plan tiers pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let releaseLock: (() => Promise<void>) | null = null;
  before(async () => {
    releaseLock = await holdPgFileLock(TEST_DB, SELLER_PLAN_PG_LOCK);
  });
  after(async () => {
    await releaseLock?.();
  });

  test("402 follows the 30-day Base USDC receipt, and a lower price does not settle", async () => {
    execFileSync(
      "psql",
      [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-12-seller-plan.sql")],
      { stdio: "pipe" },
    );
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, SELLER_PLAN_ROUTE, sellerPlanWellKnownUrl } = await import("@/lib/billing/seller-plan-terms");
    const { signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { paymentRequirements } = await import("@/lib/x402/base-usdc");
    const { PRO_USDC_PAY_TO } = await import("@/lib/billing/pro-usdc-plan");
    const { sellerPlanBracketLabel } = await import("@/lib/sellers/seller-plan-labels");
    const { sellerPlanTierForReceipt } = await import("@/lib/billing/seller-plan-tiers");

    const found = getDb();
    if (!found) throw new Error("db missing");
    const db = found;
    const rows = <T,>(raw: unknown): T[] => (Array.isArray(raw) ? raw : ((raw as { rows?: T[] }).rows ?? [])) as T[];

    // 前の回・他のファイルの行を消してから始める（鍵を持っている間だけ）。
    await db.execute(sql`DELETE FROM seller_plan_authorizations`);
    await db.execute(sql`DELETE FROM seller_plan_grants`);
    await db.execute(sql`DELETE FROM seller_plan_proofs`);
    await db.execute(sql`DELETE FROM seller_plan_challenges`);
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = 'seller:plan-30d'`);
    await db.execute(sql`DELETE FROM settlements WHERE purchase_id LIKE 'seller-plan-tier:%'`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_tier_test'`);

    let n = 0;
    async function endpoint(resourceKey: string): Promise<string> {
      const inserted = rows<{ id: string }>(
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
          VALUES (${resourceKey}, ${`https://seller-plan-tier.invalid/${resourceKey}`}, 'seller_plan_tier_test',
                  'GET', 'eip155:8453', '0x1234567890abcdef1234567890abcdef12345678', '10000', ${USDC})
          RETURNING id::text AS id
        `),
      );
      return inserted[0].id;
    }
    async function settlement(input: {
      endpointId: string;
      amount: string;
      attribution?: string;
      payee?: string | null;
      wash?: string;
      chain?: string;
      asset?: string | null;
      daysAgo?: number;
    }) {
      n += 1;
      const tx = `0x${n.toString(16).padStart(64, "0")}`;
      await db.execute(sql`
        INSERT INTO settlements (
          chain, tx_hash, purchase_id, asset, amount, payer, payee, block_time, attribution, endpoint_id, wash_flag, source
        ) VALUES (
          ${input.chain ?? "eip155:8453"},
          ${tx},
          ${`seller-plan-tier:${tx}`},
          ${input.asset === undefined ? USDC : input.asset},
          ${input.amount},
          ${PAYER},
          ${input.payee === undefined ? PAYEE : input.payee},
          now() - (${input.daysAgo ?? 1}::int * interval '1 day'),
          ${input.attribution ?? "confirmed"},
          ${input.endpointId}::uuid,
          ${input.wash ?? "none"},
          'chain_index'
        )
      `);
    }

    // 受取 0 でも目録にある host（監査 中6: 目録に無い host は 402 を出さない）。
    await endpoint("zero.example/pay");
    const low = await endpoint("low.example/pay");
    await settlement({ endpointId: low, amount: "499990000" });
    const mid = await endpoint("MID.example:9443/a");
    await settlement({ endpointId: mid, amount: "500000000" });
    const high = await endpoint("high.example/pay");
    await settlement({ endpointId: high, amount: "4000000000" });
    await settlement({ endpointId: high, amount: "999990000" });
    const top = await endpoint("top.example/pay");
    await settlement({ endpointId: top, amount: "5000000000" });
    const noise = await endpoint("noise.example/pay");
    await settlement({ endpointId: noise, amount: "1000000" });
    await settlement({ endpointId: noise, amount: "5000000000", attribution: "probable" });
    await settlement({ endpointId: noise, amount: "5000000000", payee: ZERO });
    await settlement({ endpointId: noise, amount: "5000000000", payee: null });
    await settlement({ endpointId: noise, amount: "5000000000", daysAgo: 31 });
    await settlement({ endpointId: noise, amount: "5000000000", wash: "test" });
    await settlement({ endpointId: noise, amount: "5000000000", chain: "eip155:1" });
    await settlement({ endpointId: noise, amount: "5000000000", asset: "0x0000000000000000000000000000000000000001" });
    await settlement({ endpointId: noise, amount: "5000000000", asset: USDC_LOWER });

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const settles: { key: string; request: number }[] = [];
    const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
    const verify = pay.verifyPayment;
    if (!verify) throw new Error("verify missing");
    let verifies = 0;
    let proofBody = "missing";
    let expectedUrl = "";
    const deps = {
      store: createPgSellerPlanStore(db),
      verifyPayment: async (...args: Parameters<typeof verify>) => {
        verifies += 1;
        return verify(...args);
      },
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: null,
      nowMs: () => Date.now(),
      rateLimit: async (_key: string, limit: number) => ({ allowed: true, limit, remaining: limit, resetAt: 0 }),
      fetchImpl: async (url: string) => {
        assert.equal(url, expectedUrl);
        return new Response(proofBody);
      },
    };
    const post = (path: string, headers: Record<string, string> = {}) =>
      new NextRequest(`https://vet402.com${path}`, { method: "POST", headers });

    async function prove(host: string) {
      const issued = await handleSellerPlanProof(post("/api/v1/billing/seller-plan/proof"), deps, { host });
      assert.equal(issued.status, 200, host);
      proofBody = ((await issued.json()) as { token: string }).token;
      expectedUrl = sellerPlanWellKnownUrl(host);
      const confirmed = await handleSellerPlanProofConfirm(post("/api/v1/billing/seller-plan/proof/confirm"), deps, { host });
      assert.equal(confirmed.status, 200, host);
    }
    async function headerForAmount(nonce: Hex, amount: string) {
      const signed = await signAuthorization({
        nonce,
        validAfter: Math.floor(Date.now() / 1000) - 60,
        validBefore: Math.floor(Date.now() / 1000) + 600,
        value: amount,
        to: PRO_USDC_PAY_TO,
      });
      signed.payload.accepted = paymentRequirements({ amount, payTo: PRO_USDC_PAY_TO });
      return headerFor(signed);
    }
    async function quote(host: string) {
      const res = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`), deps);
      const body = (await res.json()) as {
        accepts: { amount: string }[];
        sellerPlan: { tier: string; amountAtomic: string; receivedBracket: string; receivedAtomic?: string; receivedUsd?: string; windowEnd: string };
      };
      assert.equal(res.status, 402, `${host} ${JSON.stringify(body)}`);
      const raw = res.headers.get("PAYMENT-REQUIRED");
      assert.ok(raw, host);
      const header = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as typeof body;
      assert.equal(header.accepts[0].amount, body.accepts[0].amount, host);
      assert.equal(header.sellerPlan.receivedBracket, body.sellerPlan.receivedBracket, host);
      // 2026-12-16: 公開の応答に正確な受取額は無い（本文にもヘッダにも）。
      assert.equal(body.sellerPlan.receivedAtomic, undefined, host);
      assert.equal(body.sellerPlan.receivedUsd, undefined, host);
      assert.equal(header.sellerPlan.receivedAtomic, undefined, host);
      assert.equal(header.sellerPlan.receivedUsd, undefined, host);
      assert.equal(body.accepts[0].amount, body.sellerPlan.amountAtomic, host);
      const end = Date.parse(body.sellerPlan.windowEnd);
      assert.ok(Math.abs(Date.now() - end) < 120_000, `${host} window ${body.sellerPlan.windowEnd}`);
      return body.sellerPlan;
    }

    try {
      const expectQuote = async (host: string, tier: string, price: string, received: string, usd: string) => {
        await prove(host);
        const got = await quote(host);
        assert.equal(got.tier, tier, host);
        assert.equal(got.amountAtomic, price, host);
        // 正確な額は公開しない。区分は額から決まる段の区分（頁と同じ sellerPlanBracketLabel）。
        assert.equal(got.receivedBracket, sellerPlanBracketLabel(sellerPlanTierForReceipt(received).tier), host);
        assert.ok(!JSON.stringify(got).includes(usd), `${host} leaks ${usd}`);
      };

      await expectQuote("zero.example", "29", "29000000", "0", "0.000000");
      await expectQuote("low.example", "29", "29000000", "499990000", "499.990000");
      await expectQuote("mid.example", "99", "99000000", "500000000", "500.000000");
      await expectQuote("high.example", "99", "99000000", "4999990000", "4999.990000");
      await expectQuote("top.example", "299", "299000000", "5000000000", "5000.000000");
      await expectQuote("noise.example", "29", "29000000", "1000000", "1.000000");

      const verifiesBefore = verifies;
      const settlesBefore = settles.length;
      const underpaid = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=top.example`, {
          "PAYMENT-SIGNATURE": await headerForAmount(`0x${"91".repeat(32)}`, "99000000"),
        }),
        deps,
      );
      const underBody = (await underpaid.json()) as { charged: boolean; accepts: { amount: string }[]; sellerPlan: { tier: string } };
      assert.equal(underpaid.status, 402, JSON.stringify(underBody));
      assert.equal(underBody.charged, false);
      assert.equal(underBody.accepts[0].amount, "299000000");
      assert.equal(underBody.sellerPlan.tier, "299");
      assert.equal(verifies, verifiesBefore);
      assert.equal(settles.length, settlesBefore);
      const topGrant = rows<{ n: string }>(
        await db.execute(sql`SELECT count(*)::text AS n FROM seller_plan_grants WHERE host = 'top.example'`),
      )[0];
      assert.equal(topGrant?.n, "0");

      // 目録にある host だけが買える（監査 中6）。受取はまだ 0。
      const holdEndpoint = await endpoint("hold.example/pay");
      await prove("hold.example");
      const beforePay = await quote("hold.example");
      assert.equal(beforePay.amountAtomic, "29000000");
      const holdHeader = await headerForAmount(`0x${"81".repeat(32)}`, "29000000");
      const paid = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=hold.example`, { "PAYMENT-SIGNATURE": holdHeader }),
        deps,
      );
      const paidBody = (await paid.json()) as { period_end: string };
      assert.equal(paid.status, 200, JSON.stringify(paidBody));
      const grant = async () =>
        rows<{ tier: string; amount_atomic: string; period_end: string }>(
          await db.execute(sql`
            SELECT tier,
                   trim(to_char(amount_atomic, 'FM999999999999999999')) AS amount_atomic,
                   to_char(period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS period_end
            FROM seller_plan_grants WHERE host = 'hold.example'
          `),
        )[0];
      const firstGrant = await grant();
      assert.equal(firstGrant?.tier, "29");
      assert.equal(firstGrant?.amount_atomic, "29000000");
      const ledger = rows<{ amount_atomic: string }>(
        await db.execute(sql`
          SELECT p.amount_atomic
          FROM x402_overage_payments p
          JOIN seller_plan_authorizations a
            ON p.payment_key = a.network || ':' || a.payer || ':' || a.nonce
          WHERE a.host = 'hold.example' AND p.route = ${SELLER_PLAN_ROUTE}
        `),
      );
      assert.deepEqual(ledger.map((row) => row.amount_atomic), ["29000000"]);

      await settlement({ endpointId: holdEndpoint, amount: "5000000000" });
      const replay = await handleSellerPlan(
        post(`${SELLER_PLAN_PATH}?host=hold.example`, { "PAYMENT-SIGNATURE": holdHeader }),
        deps,
      );
      const replayBody = (await replay.json()) as { period_end: string; extended: boolean };
      assert.equal(replay.status, 200, JSON.stringify(replayBody));
      assert.equal(replayBody.extended, false);
      assert.equal(replayBody.period_end, paidBody.period_end);
      const kept = await grant();
      assert.equal(kept?.tier, "29");
      assert.equal(kept?.amount_atomic, "29000000");
      assert.equal(kept?.period_end, firstGrant?.period_end);
      assert.equal(settles.length, settlesBefore + 1);

      const after = await quote("hold.example");
      assert.equal(after.tier, "299");
      assert.equal(after.amountAtomic, "299000000");
      assert.equal(after.receivedBracket, "$5,000 or more");
      const still = await grant();
      assert.equal(still?.amount_atomic, "29000000");
      assert.equal(still?.period_end, firstGrant?.period_end);
    } finally {
      await db.execute(sql`DELETE FROM settlements WHERE purchase_id LIKE 'seller-plan-tier:%'`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = 'seller_plan_tier_test'`);
    }
  });
}
