// 受取先の変化（L0 の測定 → 掲載の更新 → 判定と知らせ）、報告の読み方、見張りの一巡、止めた鍵の知らせを、本物の Postgres で通す。
import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const NET = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const A = `0x${"a".repeat(40)}`;
const B = `0x${"b".repeat(40)}`;

if (!TEST_DB) {
  test("chain-backed notices (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "chain-backed-notices-test-pepper";
  process.env.PAID_CHANGE_NOTIFY = "1";

  const load = async () => {
    const { getDb } = await import("@/lib/db/client");
    return { db: getDb()!, schema: await import("@/lib/db/schema") };
  };

  const wall = (payTo: string, amount: string) =>
    (async () =>
      new Response(
        JSON.stringify({
          x402Version: 1,
          accepts: [{ scheme: "exact", network: "base", maxAmountRequired: amount, asset: USDC, payTo, resource: "https://p.example/api" }],
        }),
        { status: 402, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

  test("a listing whose payTo moves: WARN until a delivery to the new payTo, and one payto_changed event", async () => {
    const { db, schema } = await load();
    const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
    const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
    const { loadSellerFacts } = await import("@/lib/decision/seller-facts");
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events CASCADE`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery", resourceKey: "p.example/api", resourceUrl: "https://p.example/api", method: "GET",
        network: NET, payTo: A, priceAmount: "1000", priceAsset: USDC, status: "active",
      })
      .returning();
    const measure = async (payTo: string, amount = "1000") => {
      const r = await probeEndpoint(
        { resourceUrl: "https://p.example/api", method: "GET", priceAmount: amount, priceAsset: USDC, payTo, network: NET } as never,
        { fetchImpl: wall(payTo, amount) as never },
      );
      assert.equal(r.verdict, "pass", JSON.stringify(r));
      assert.equal((r.rawResponseMeta as { matched?: { payTo?: string } }).matched?.payTo, payTo);
      await insertProbeWithTransition(db, { endpointId: ep!.id, method: "GET", verdict: r.verdict, rawResponseMeta: r.rawResponseMeta });
    };
    const buy = (payTo: string, n: number) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId: ep!.id, method: "GET", network: NET, status: "settled", amountUnits: "1000", asset: USDC, payTo,
        payer: `0x${"9".repeat(40)}`, txHash: `0x${String(n).repeat(64).slice(0, 64)}`, httpStatusPaid: 200, payloadNonEmpty: true,
        settlementVerifiedAt: new Date(), attemptedAt: new Date(Date.now() - 60_000 + n),
      } as never);

    await measure(A);
    await buy(A, 1);
    assert.equal((await loadSellerFacts(ep!.id))!.paytoChange!.unverified, false);

    await db.update(schema.x402Endpoints).set({ payTo: B }).where(eq(schema.x402Endpoints.id, ep!.id));
    await measure(B);
    const moved = (await loadSellerFacts(ep!.id))!.paytoChange!;
    assert.deepEqual([moved.unverified, moved.previousPayTo, moved.currentPayTo], [true, A, B]);
    await measure(B);
    const events = async () =>
      (await db.select().from(schema.x402DelistingEvents).where(eq(schema.x402DelistingEvents.endpointId, ep!.id))).filter(
        (e) => e.eventType === "payto_changed" || e.eventType === "price_changed",
      );
    assert.deepEqual((await events()).map((e) => e.eventType), ["payto_changed"]);

    await buy(B, 2);
    assert.equal((await loadSellerFacts(ep!.id))!.paytoChange!.unverified, false);

    await measure(B, "2000");
    assert.deepEqual((await events()).map((e) => e.eventType).sort(), ["payto_changed", "price_changed"]);
  });

  test("the outcome history keeps the chain-observed row and one row per reporter, however many reports are on file", async () => {
    const { db, schema } = await load();
    const { getOutcomesForWallet } = await import("@/lib/db/outcome-writer");
    await db.execute(sql`TRUNCATE verdict_outcomes, trust_events CASCADE`);
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await db.insert(schema.verdictOutcomes).values([
      { trustEventId: id(1), outcomeType: "rug_pull_outflow", relatedWallet: A, windowMinutes: 60, source: "auto", detectedAt: new Date("2026-01-01T00:00:00Z") },
      ...Array.from({ length: 500 }, (_, i) => ({
        trustEventId: id(100 + i), outcomeType: "confirmed_fraud", relatedWallet: A, windowMinutes: 60,
        source: `partner:${id(9000 + (i % 3))}`, apiKeyId: id(9000 + (i % 3)), detectedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, i)),
      })),
    ]);
    const rows = await getOutcomesForWallet(A);
    assert.equal(rows[0]!.source, "auto");
    assert.equal(rows.length, 4);
  });

  test("a watch pass reads every entry of a live key, oldest check first, and reports what is left", async () => {
    const { db, schema } = await load();
    const { createApiKey, revokeApiKey } = await import("@/lib/db/api-keys");
    const { scanWatchlist } = await import("@/lib/watchlist");
    await db.execute(sql`TRUNCATE api_keys, watchlist_entries, webhooks CASCADE`);
    const live = await createApiKey({ plan: "scale", name: "live" });
    const gone = await createApiKey({ plan: "scale", name: "gone" });
    const entry = (apiKeyId: string, n: number, lastCheckedAt: Date | null) => ({
      apiKeyId, targetType: "wallet", target: `0x${String(n).padStart(40, "0")}`, lastCheckedAt, lastScore: 80, lastRecommendation: "ALLOW",
    });
    await db.insert(schema.watchlistEntries).values([
      ...Array.from({ length: 150 }, (_, i) => entry(live.id, i + 1, new Date(Date.UTC(2026, 11, 1) + i * 1000))),
      entry(live.id, 900, null),
      entry(gone.id, 901, null),
    ] as never);
    await revokeApiKey(gone.id);
    const seen: string[] = [];
    const ok = async (row: { target: string }) => (seen.push(row.target), { trustScore: 80, recommendation: "ALLOW" });
    const all = await scanWatchlist(undefined, { score: ok as never });
    assert.deepEqual(all, { scanned: 151, changed: 0, errors: 0, remaining: 0 });
    assert.match(seen[0]!, /900$/);
    assert.ok(!seen.some((t) => t.endsWith("901")));

    let clock = 0;
    const cut = await scanWatchlist(undefined, { score: ok as never, now: () => (clock += 10), budgetMs: 100 });
    assert.ok(cut.scanned > 0 && cut.remaining > 0);
    assert.equal(cut.scanned + cut.remaining, 151);

    const unreadable = async () => ({ trustScore: 0, recommendation: "BLOCK", blockReason: "chain_reads_unavailable" });
    const failed = await scanWatchlist(3, { score: unreadable });
    assert.deepEqual([failed.changed, failed.errors], [0, 3]);
    const blocked = await db.select().from(schema.watchlistEntries).where(eq(schema.watchlistEntries.lastRecommendation, "BLOCK"));
    assert.equal(blocked.length, 0);
  });

  test("webhooks go out for a live key and stop when the key is revoked", async () => {
    const { db, schema } = await load();
    const { createApiKey, revokeApiKey } = await import("@/lib/db/api-keys");
    const { dispatchWebhookEvent } = await import("@/lib/webhooks");
    await db.execute(sql`TRUNCATE api_keys, webhooks CASCADE`);
    const key = await createApiKey({ plan: "pro", name: "hook" });
    await db.insert(schema.webhooks).values({
      apiKeyId: key.id, url: "https://127.0.0.1/hook", secret: "whsec_test", events: ["watch.verdict_changed"], active: true,
    } as never);
    const send = () => dispatchWebhookEvent(key.id, "watch.verdict_changed", {}, { countFailure: false });
    assert.equal((await send()).length, 1);
    await revokeApiKey(key.id);
    assert.equal((await send()).length, 0);
  });

  test("a change mail is sent again after a failed attempt, and a run of failures is reported", async () => {
    const { mailWithRetry, setNotifySleepForTests } = await import("@/lib/observatory/allowlist-notify");
    setNotifySleepForTests(async () => {});
    try {
      const message = { to: "watcher@example.com", subject: "s", text: "t" };
      let calls = 0;
      assert.equal(await mailWithRetry(async () => (++calls === 1 ? { sent: false, error: "x" } : { sent: true, id: "1" }), message), true);
      assert.equal(calls, 2);
      calls = 0;
      assert.equal(await mailWithRetry(async () => (calls++, { sent: false, error: "x" }), message), false);
      assert.ok(calls > 1);
      assert.equal(await mailWithRetry(async () => ({ skipped: "mail_unset" }), message), true);
    } finally {
      setNotifySleepForTests(null);
    }
  });
}
