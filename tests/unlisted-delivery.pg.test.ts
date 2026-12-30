// ============================================================
// network_unmatched の delivered_on_network（briefs/unlisted-delivery.design.md の表）。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/unlisted-delivery.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("unlisted delivery (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("delivered_on_network design table", { concurrency: 1 }, async (t) => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { resourceId, endpointHash, canonicalUrl } = await import("@/lib/ids/canonical");
    const { checkSeller } = await import("@/lib/mcp/tools");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { readDeliveredOnNetwork, explainDeliveredOnNetworkRead } = await import("@/lib/answer/delivered-on-network");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { NextRequest } = await import("next/server");
    const resourceDecisionRoute = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const { SOLANA_MAINNET_CAIP2 } = await import("@/lib/observatory/sol402-payer");
    const { CHAIN_PROFILES } = await import("../packages/sdk/src/chain-profile.js");

    const CELO = "eip155:42220";
    const BASE = CHAIN_PROFILES.base.network;
    const PAY = "0x20faaca5f980e29639a0fcc6dca6988e18ed333b";
    const db = getDb()!;
    let seq = 0;
    const deps = () => ({ ...mcpDeps(), captureUsageNetwork: () => {} });
    const freshIp = () => `10.88.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;

    const urlFor = (key: string) => `https://unlisted-${key}.example/api`;
    const ridFor = (key: string, method: string) => resourceId(method, canonicalUrl(urlFor(key))!.url);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

    const mkEndpoint = async (
      key: string,
      over: {
        method?: string;
        network?: string | null;
        status?: string;
        source?: string;
      } = {},
    ) => {
      seq++;
      const method = over.method ?? "POST";
      const url = urlFor(key);
      const canon = canonicalUrl(url)!;
      const parsed = new globalThis.URL(canon.url);
      const resourceKey = `${parsed.host}${parsed.pathname}`.toLowerCase();
      const rid = resourceId(method, canon.url);
      const netSlug = (over.network ?? BASE).replace(/[^a-z0-9]+/gi, "_");
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey,
          resourceUrl: url,
          canonicalUrl: canon.url,
          resourceId: rid,
          source: over.source ?? `unlisted_test_${key}_${method}_${netSlug}`,
          network: over.network === undefined ? BASE : over.network,
          method,
          payTo: PAY,
          status: over.status ?? "active",
          endpointHash: endpointHash(canon.url),
          firstSeenAt: new Date(Date.now() - 60 * 86_400_000),
          lastSeenAt: new Date(),
        })
        .returning();
      return { id: ep.id as string, rid, url, method };
    };

    const mkSettled = async (
      endpointId: string,
      over: {
        h?: number;
        d?: number;
        network?: string;
        httpStatusPaid?: number;
        payloadNonEmpty?: boolean;
        blindUntil?: Date | null;
        status?: "settled" | "settle_claimed" | "settle_failed";
        txHash?: string | null;
      } = {},
    ) => {
      seq++;
      const at = over.d !== undefined ? daysAgo(over.d) : hoursAgo(over.h ?? 4);
      await db.insert(schema.x402L1Purchases).values({
        endpointId,
        attemptedAt: at,
        status: over.status ?? "settled",
        httpStatusPaid: over.httpStatusPaid ?? 200,
        payloadNonEmpty: over.payloadNonEmpty ?? true,
        txHash: over.txHash === undefined ? `0x${seq.toString(16).padStart(64, "0")}` : over.txHash,
        network: over.network ?? CELO,
        payTo: PAY,
        asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
        amountUnits: "1000",
        blindUntil: over.blindUntil ?? null,
      });
      return `0x${seq.toString(16).padStart(64, "0")}`;
    };

    const askCelo = async (key: string, method = "POST") => {
      const url = urlFor(key);
      return checkSeller(deps(), { url, method, network: CELO });
    };

    const resetDb = async () => {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases CASCADE`);
      seq = 0;
    };

    await t.test("Base だけ・Base 下の Celo 届いた → 欄に入る", async () => {
      await resetDb();
      const base = await mkEndpoint("1", { network: BASE });
      const tx = await mkSettled(base.id, { network: CELO });
      const out = await askCelo("1");
      assert.equal(out.network_unmatched, true);
      assert.equal(out.recommendation, null);
      assert.ok(out.delivered_on_network && !("read_unavailable" in out.delivered_on_network));
      assert.equal(out.delivered_on_network.tx_hash, tx);
      assert.match(out.note ?? "", /content arrived on/);
      assert.equal(out.l1_purchases.length, 0);
    });

    await t.test("Celo 届いた 2 件 → 新しい方", async () => {
      await resetDb();
      const base = await mkEndpoint("2", { network: BASE });
      await mkSettled(base.id, { network: CELO, h: 20 });
      const newer = await mkSettled(base.id, { network: CELO, h: 2 });
      const out = await askCelo("2");
      assert.equal(
        out.delivered_on_network && !("read_unavailable" in out.delivered_on_network) ? out.delivered_on_network.tx_hash : null,
        newer,
      );
    });

    await t.test("Base の届いた購入だけ → null", async () => {
      await resetDb();
      const base = await mkEndpoint("3", { network: BASE });
      await mkSettled(base.id, { network: BASE });
      const out = await askCelo("3");
      assert.equal(out.delivered_on_network, null);
      assert.equal(out.note, null);
    });

    await t.test("Celo 失敗・空 2xx → null", async () => {
      await resetDb();
      const base = await mkEndpoint("4", { network: BASE });
      await mkSettled(base.id, { network: CELO, httpStatusPaid: 500 });
      await mkSettled(base.id, { network: CELO, httpStatusPaid: 200, payloadNonEmpty: false });
      const out = await askCelo("4");
      assert.equal(out.delivered_on_network, null);
    });

    await t.test("確認待ち（settle_claimed）と settle_failed は、答えが 200 で中身があっても null", async () => {
      await resetDb();
      const base = await mkEndpoint("4p", { network: BASE });
      await mkSettled(base.id, { network: CELO, status: "settle_claimed" });
      await mkSettled(base.id, { network: CELO, status: "settle_failed" });
      const out = await askCelo("4p");
      assert.equal(out.network_unmatched, true);
      assert.equal(out.delivered_on_network, null);
      assert.equal(out.note, null);
    });

    await t.test("取引番号の無い届いた購入（まとめて精算）は、記録が無いと答えず tx_hash null で返す", async () => {
      await resetDb();
      const base = await mkEndpoint("4t", { network: BASE });
      await mkSettled(base.id, { network: CELO, txHash: null });
      const got = (await askCelo("4t")).delivered_on_network;
      assert.ok(got && !("read_unavailable" in got));
      assert.equal(got.tx_hash, null);
      assert.equal(got.explorer_url, null);
      assert.equal(got.pay_to, PAY);
    });

    await t.test("盲検中 → null", async () => {
      await resetDb();
      const base = await mkEndpoint("5", { network: BASE });
      await mkSettled(base.id, { network: CELO, blindUntil: new Date(Date.now() + 86_400_000) });
      const out = await askCelo("5");
      assert.equal(out.delivered_on_network, null);
    });

    await t.test("答えの先頭の文は公開の購入だけで決まり、隠している購入は無い時と同じ", async () => {
      await resetDb();
      const front = async (key: string) => {
        const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(urlFor(key))}&method=POST&network=celo`), deps(), { completeUrl: true });
        const b = await res.json();
        return { summary: b.summary, next_action: b.next_action, note: b.note, delivered: b.delivered_on_network };
      };
      await mkEndpoint("5a", { network: BASE });
      const hidden = await mkEndpoint("5h", { network: BASE });
      await mkSettled(hidden.id, { network: CELO, blindUntil: new Date(Date.now() + 86_400_000) });
      const shown = await mkEndpoint("5s", { network: BASE });
      await mkSettled(shown.id, { network: CELO });
      assert.deepEqual(await front("5h"), await front("5a"));
      const seen = await front("5s");
      assert.match(seen.summary.answer, new RegExp(`No verdict for Celo yet\\. vet402 paid this URL there on \\d{4}-\\d{2}-\\d{2} and content came back, to payee ${PAY} for 0\\.001 USDC\\.$`));
      assert.equal(seen.next_action, seen.summary.next);
    });

    await t.test("GET だけ聞く・POST 掲載に Celo 購入 → null", async () => {
      await resetDb();
      const postEp = await mkEndpoint("6", { method: "POST", network: BASE });
      await mkSettled(postEp.id, { network: CELO });
      await mkEndpoint("6", { method: "GET", network: BASE });
      const out = await askCelo("6", "GET");
      assert.equal(out.delivered_on_network, null);
    });

    await t.test("30日より古い Celo 届いた → 返す", async () => {
      await resetDb();
      const base = await mkEndpoint("7", { network: BASE });
      const tx = await mkSettled(base.id, { network: CELO, d: 45 });
      const row = await readDeliveredOnNetwork(ridFor("7", "POST"), CELO);
      assert.ok(row && !("read_unavailable" in row));
      assert.equal(row.tx_hash, tx);
      const out = await askCelo("7");
      const d7 = out.delivered_on_network;
      assert.equal(d7 && !("read_unavailable" in d7) ? d7.tx_hash : null, tx);
    });

    await t.test("取り下げた Celo 掲載の下の購入 → 返す", async () => {
      await resetDb();
      const celo = await mkEndpoint("8", { network: CELO, status: "delisted" });
      await mkEndpoint("8", { network: BASE });
      const tx = await mkSettled(celo.id, { network: CELO });
      const out = await askCelo("8");
      const d8 = out.delivered_on_network;
      assert.equal(d8 && !("read_unavailable" in d8) ? d8.tx_hash : null, tx);
    });

    await t.test("Celo 掲載もある → network_unmatched ではない（欄なし）", async () => {
      await resetDb();
      await mkEndpoint("9", { network: CELO, source: "celo_discovery" });
      const base = await mkEndpoint("9", { network: BASE });
      await mkSettled(base.id, { network: CELO });
      const out = await checkSeller(deps(), { url: urlFor("9"), method: "POST", network: CELO });
      assert.equal(out.network_unmatched, undefined);
      assert.equal(out.delivered_on_network, undefined);
    });

    await t.test("network 名乗らない → 欄なし", async () => {
      await resetDb();
      const base = await mkEndpoint("a", { network: BASE });
      await mkSettled(base.id, { network: CELO });
      const out = await checkSeller(deps(), { url: urlFor("a"), method: "POST" });
      assert.equal(out.network_unmatched, undefined);
      assert.equal(out.delivered_on_network, undefined);
    });

    await t.test("Solana 届いた → 欄に入る", async () => {
      await resetDb();
      const base = await mkEndpoint("b", { network: BASE });
      const tx = await mkSettled(base.id, { network: SOLANA_MAINNET_CAIP2 });
      const out = await checkSeller(deps(), { url: urlFor("b"), method: "POST", network: SOLANA_MAINNET_CAIP2 });
      assert.equal(out.network_unmatched, true);
      const db = out.delivered_on_network;
      assert.equal(db && !("read_unavailable" in db) ? db.tx_hash : null, tx);
    });

    await t.test("check と decision で同じ欄", async () => {
      await resetDb();
      const base = await mkEndpoint("c", { network: BASE });
      await mkSettled(base.id, { network: CELO });
      const rid = ridFor("c", "POST");
      const checkOut = await askCelo("c");
      const decRes = await resourceDecisionRoute.GET(
        new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer&network=celo`, {
          headers: { "x-real-ip": freshIp() },
        }),
        { params: Promise.resolve({ resourceId: rid }) },
      );
      const decBody = (await decRes.json()) as {
        network_unmatched?: boolean;
        delivered_on_network?: unknown;
        recommendation?: unknown;
        reason_codes?: unknown;
      };
      assert.equal(decRes.status, 200);
      assert.equal(decBody.network_unmatched, true);
      assert.equal(decBody.recommendation, null);
      assert.deepEqual(decBody.reason_codes, []);
      assert.deepEqual(decBody.delivered_on_network, checkOut.delivered_on_network);
    });

    await t.test("鍵なし check 経路", async () => {
      await resetDb();
      const base = await mkEndpoint("d", { network: BASE });
      await mkSettled(base.id, { network: CELO });
      const res = await handleCheck(
        new NextRequest(
          `https://vet402.com/api/v1/check?${new URLSearchParams({ url: urlFor("d"), method: "POST", network: CELO })}`,
          { headers: { "x-real-ip": freshIp() } },
        ),
        deps(),
        { allowEndpointPin: true },
      );
      const body = (await res.json()) as { delivered_on_network?: { tx_hash?: string } | null };
      assert.equal(res.status, 200);
      const delivered = body.delivered_on_network;
      assert.ok(delivered && !("read_unavailable" in delivered) && delivered.tx_hash);
    });

    await t.test("EXPLAIN が掲載を resource_id の索引で引く", async () => {
      await resetDb();
      const base = await mkEndpoint("e", { network: BASE });
      await mkSettled(base.id, { network: CELO });
      const plan = await explainDeliveredOnNetworkRead(db, ridFor("e", "POST"), CELO);
      assert.match(plan, /Index (Only )?Scan using x402_endpoints_resource_id_idx|Bitmap Index Scan on x402_endpoints_resource_id_idx/);
    });
  });
}