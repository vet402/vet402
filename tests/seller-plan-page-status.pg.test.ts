// /sellers/plan?host= と売り手頁の段・買えるか・枠の期限が、402 と同じ読み取りから出ることを、使い捨て Postgres で確かめる（2026-12-16）。
// TEST_DATABASE_URL が要る。シェルには DATABASE_URL を置かない。このファイルの中だけで代入する。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";

import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { applySellerPlanPgMigrations } from "./helpers/seller-plan-pg-migrate";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";

const TEST_DB = process.env.TEST_DATABASE_URL;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = "0x1111111111111111111111111111111111111111";
const PAYER = "0x2222222222222222222222222222222222222222";
const SOURCE = "seller_plan_page_test";

const t0 = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");

if (!TEST_DB) {
  test("seller plan page status pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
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

  test("the page's tier is the 402's tier, a host the 402 refuses gets no pay steps, and an active grant shows its end", async () => {
    execFileSync(
      "psql",
      [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2026-12-12-seller-plan.sql")],
      { stdio: "pipe" },
    );
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgSellerPlanStore } = await import("@/lib/billing/seller-plan-pg");
    const { handleSellerPlan, handleSellerPlanProof, handleSellerPlanProofConfirm } = await import("@/lib/billing/seller-plan-core");
    const { SELLER_PLAN_PATH, sellerPlanWellKnownUrl } = await import("@/lib/billing/seller-plan-terms");
    const { facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { readSellerPlanHostStatus } = await import("@/lib/sellers/seller-plan-status");
    const { SellerPlanArticle } = await import("@/app/sellers/plan/page");
    const { SellerPlanLine } = await import("@/components/site/SellerPlanLine");

    const found = getDb();
    if (!found) throw new Error("db missing");
    const db = found;

    await db.execute(sql`DELETE FROM seller_plan_authorizations`);
    await db.execute(sql`DELETE FROM seller_plan_grants`);
    await db.execute(sql`DELETE FROM seller_plan_proofs`);
    await db.execute(sql`DELETE FROM seller_plan_challenges`);
    await db.execute(sql`DELETE FROM settlements WHERE purchase_id LIKE 'seller-plan-page:%'`);
    await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${SOURCE}`);

    let n = 0;
    async function endpoint(resourceKey: string, price = "10000"): Promise<string> {
      const r = (await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset)
        VALUES (${resourceKey}, ${`https://seller-plan-page.invalid/${resourceKey}`}, ${SOURCE},
                'GET', 'eip155:8453', '0x1234567890abcdef1234567890abcdef12345678', ${price}, ${USDC})
        RETURNING id::text AS id
      `)) as unknown as { rows?: { id: string }[] } | { id: string }[];
      const rows = Array.isArray(r) ? r : (r.rows ?? []);
      return rows[0].id;
    }
    async function settlement(endpointId: string, amount: string) {
      n += 1;
      const tx = `0x${(0xabc000 + n).toString(16).padStart(64, "0")}`;
      await db.execute(sql`
        INSERT INTO settlements (chain, tx_hash, purchase_id, asset, amount, payer, payee, block_time, attribution, endpoint_id, wash_flag, source)
        VALUES ('eip155:8453', ${tx}, ${`seller-plan-page:${tx}`}, ${USDC}, ${amount}, ${PAYER}, ${PAYEE},
                now() - interval '1 day', 'confirmed', ${endpointId}::uuid, 'none', 'chain_index')
      `);
    }

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const pay = facilitatorFor(chain, { mode: "settled", calls: [], request: 0 });
    let proofBody = "missing";
    let expectedUrl = "";
    const deps = {
      store: createPgSellerPlanStore(db),
      verifyPayment: pay.verifyPayment!,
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
    const post = (path: string) => new NextRequest(`https://vet402.com${path}`, { method: "POST" });
    async function prove(host: string) {
      const issued = await handleSellerPlanProof(post("/api/v1/billing/seller-plan/proof"), deps, { host });
      proofBody = ((await issued.json()) as { token: string }).token;
      expectedUrl = sellerPlanWellKnownUrl(host);
      const confirmed = await handleSellerPlanProofConfirm(post("/api/v1/billing/seller-plan/proof/confirm"), deps, { host });
      assert.equal(confirmed.status, 200, host);
    }
    async function priceOf402(host: string): Promise<{ status: number; tier?: string; amount?: string; bracket?: string; raw: string }> {
      const res = await handleSellerPlan(post(`${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`), deps);
      const raw = await res.text();
      const body = JSON.parse(raw) as { accepts?: { amount: string }[]; sellerPlan?: { tier: string; receivedBracket?: string } };
      const header = res.headers.get("PAYMENT-REQUIRED");
      return {
        status: res.status,
        tier: body.sellerPlan?.tier,
        amount: body.accepts?.[0]?.amount,
        bracket: body.sellerPlan?.receivedBracket,
        raw: raw + (header ? Buffer.from(header, "base64").toString("utf8") : ""),
      };
    }
    const page = async (host: string) => {
      const status = await readSellerPlanHostStatus(host);
      return { status, html: renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: host, status })) };
    };

    try {
      await endpoint("zero.page.example/pay");
      const mid = await endpoint("MID.page.example:9443/a");
      await settlement(mid, "600000000");
      const top = await endpoint("top.page.example/pay");
      await settlement(top, "5000000000");
      // 目録にはあるが、1 回の上限を超える listing だけの host（402 の関門 listed が断る）。
      await endpoint("dear.page.example/pay", "2000000");

      // 1) 段が 402 と一致する（証明の前でも後でも、頁の段は同じ読み取り）。
      for (const [host, tier, usd] of [
        ["zero.page.example", "29", "29"],
        ["mid.page.example", "99", "99"],
        ["top.page.example", "299", "299"],
      ] as const) {
        const before = await page(host);
        assert.equal(before.status?.buyable, "yes", host);
        assert.equal(before.status?.offer?.tier, tier, host);
        await prove(host);
        const quoted = await priceOf402(host);
        assert.equal(quoted.status, 402, host);
        assert.equal(quoted.tier, before.status?.offer?.tier, host);
        assert.equal(quoted.amount, before.status?.offer?.amountAtomic, host);
        // 公開の 402 は区分だけを載せ、その言葉は頁と同じ。正確な受取額（600000000 / 600.000000 など）は無い。
        assert.ok(quoted.bracket, host);
        assert.ok(t0(before.html).includes(`in the last 30 days: ${quoted.bracket}.`), `${host} page bracket = 402 bracket`);
        assert.doesNotMatch(quoted.raw, /receivedAtomic|receivedUsd|600000000|5000000000|600\.000000|5000\.000000/, host);
        const t = text(before.html);
        assert.match(t, new RegExp(`${host.replace(/\./g, "\\.")}: Seller plan: ${usd} USDC for 30 days`), host);
        assert.match(t, /Paid to this host in Base USDC in the last 30 days: /, host);
        assert.match(t, /Next: prove you run/, host);
        assert.match(before.html, /id="pay"/, host);
        assert.doesNotMatch(t, /tier \d+ at \d+ USDC/, host);
      }

      // 2) 買えない host: 402 も断り（404 host_not_listed）、頁は払う口を出さず理由の1行を出す。
      for (const [host, kind] of [
        ["dear.page.example", "not_buyable"],
        ["nowhere.page.example", "no_listing"],
      ] as const) {
        await prove(host);
        const quoted = await priceOf402(host);
        assert.equal(quoted.status, 404, host);
        const got = await page(host);
        assert.equal(got.status?.buyable, kind, host);
        const t = text(got.html);
        assert.match(t, new RegExp(`vet402 does not sell a seller plan for ${host.replace(/\./g, "\\.")}: `), host);
        assert.match(t, /Nothing can be paid for this host here\./, host);
        assert.doesNotMatch(got.html, /id="pay"/, host);
        assert.doesNotMatch(t, /\/api\/v1\/billing\/seller-plan\?host=/, host);
        assert.doesNotMatch(t, /Seller plan: \d+ USDC/, host);
      }

      // 3) 枠が有効なら期限。切れた枠は出さない。
      await db.execute(sql`
        INSERT INTO seller_plan_grants (host, period_end, payer, tier, amount_atomic)
        VALUES ('mid.page.example', '2099-01-15T12:00:00Z', ${PAYER}, '99', 99000000),
               ('top.page.example', now() - interval '1 day', ${PAYER}, '299', 299000000)
      `);
      const active = await page("mid.page.example");
      assert.equal(active.status?.activeUntil, "2099-01-15 12:00");
      assert.match(t0(active.html), /Seller plan active until 2099-01-15 12:00 UTC\. Ask for the next re-measure/);
      assert.match(active.html, /href="#free-remeasure"/);
      const line = renderToStaticMarkup(
        createElement(SellerPlanLine, { host: "mid.page.example", offer: active.status?.offer ?? null, activeUntil: active.status?.activeUntil }),
      );
      assert.match(t0(line), /plan active until 2099-01-15 12:00 UTC/);
      assert.match(line, /href="\/sellers\/plan\?host=mid\.page\.example#free-remeasure"/);
      const expired = await readSellerPlanHostStatus("top.page.example");
      assert.equal(expired?.activeUntil, null);
      assert.doesNotMatch(text(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "top.page.example", status: expired }))), /plan active until/);
    } finally {
      await db.execute(sql`DELETE FROM seller_plan_grants`);
      await db.execute(sql`DELETE FROM seller_plan_proofs`);
      await db.execute(sql`DELETE FROM seller_plan_challenges`);
      await db.execute(sql`DELETE FROM settlements WHERE purchase_id LIKE 'seller-plan-page:%'`);
      await db.execute(sql`DELETE FROM x402_endpoints WHERE source = ${SOURCE}`);
    }
  });
}
