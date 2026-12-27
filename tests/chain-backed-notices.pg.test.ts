// 受取先の変化（L0 の測定 → 掲載の更新 → 判定と知らせ）、報告の読み方、見張りの一巡、止めた鍵の知らせを、本物の Postgres で通す。
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { decisionRulesTextAt } from "@/lib/decision/rules-text";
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
    const buy = (payTo: string, n: number, network = NET) =>
      db.insert(schema.x402L1Purchases).values({
        endpointId: ep!.id, method: "GET", network, status: "settled", amountUnits: "1000", asset: USDC, payTo,
        payer: `0x${"9".repeat(40)}`, txHash: `0x${String(n).padStart(64, "0")}`, httpStatusPaid: 200, payloadNonEmpty: true,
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

    // The home page samples are read in bulk. A sample is shown when the decision itself gives the same answer.
    const { readHomeVerdictSamples } = await import("@/lib/observatory/home-verdict-samples");
    const { decide } = await import("@/lib/decision/decide");
    const own = await decide({ role: "payer", observatoryId: ep!.id, operatorBlacklist: false, callerMaterial: null, skipScore: true });
    assert.equal(own!.recommendation, "WARN");
    assert.ok(own!.reason_codes.includes("payto_changed_unverified"));
    assert.equal((await readHomeVerdictSamples(async () => "ALLOW"))?.rows[0]?.recommendation, "ALLOW");
    assert.deepEqual((await readHomeVerdictSamples())?.rows ?? [], []);

    await buy(B, 2);
    assert.equal((await loadSellerFacts(ep!.id))!.paytoChange!.unverified, false);

    await measure(B, "2000");
    assert.deepEqual((await events()).map((e) => e.eventType).sort(), ["payto_changed", "price_changed"]);

    // 25 delivered payTos, the listed one oldest: the row limit of the answer does not turn it into a change.
    const other = (n: number) => `0x${String(n).padStart(40, "0")}`;
    for (let i = 0; i < 25; i++) await buy(other(i + 1), 10 + i);
    await db.update(schema.x402Endpoints).set({ payTo: A }).where(eq(schema.x402Endpoints.id, ep!.id));
    await db.execute(sql`DELETE FROM x402_l0_probes`);
    assert.equal((await loadSellerFacts(ep!.id))!.paytoChange!.unverified, false);

    // Newer deliveries on another network leave the comparison on this network in place.
    for (let i = 0; i < 25; i++) await buy(other(i + 101), 1_000 + i, "eip155:137");
    await db.update(schema.x402Endpoints).set({ payTo: `0x${"c".repeat(40)}` }).where(eq(schema.x402Endpoints.id, ep!.id));
    assert.equal((await loadSellerFacts(ep!.id))!.paytoChange!.unverified, true);
  });

  test("the order of a seller's accepts is not a change", async () => {
    const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
    const accept = (payTo: string, amount: string, asset = USDC) => ({
      scheme: "exact", network: "base", maxAmountRequired: amount, asset, payTo, resource: "https://p.example/api",
    });
    const matchedOf = async (accepts: unknown[], payTo: string | null) => {
      const r = await probeEndpoint(
        { resourceUrl: "https://p.example/api", method: "GET", priceAmount: "1000", priceAsset: USDC, payTo, network: NET } as never,
        {
          fetchImpl: (async () =>
            new Response(JSON.stringify({ x402Version: 1, accepts }), {
              status: 402, headers: { "content-type": "application/json" },
            })) as never,
        },
      );
      assert.equal(r.verdict, "pass", JSON.stringify(r));
      return (r.rawResponseMeta as { matched?: { payTo?: string; amount?: string } }).matched;
    };
    const cheap = accept(A, "500");
    const listed = accept(A, "1000");
    assert.deepEqual(await matchedOf([cheap, listed], A), await matchedOf([listed, cheap], A));
    assert.equal((await matchedOf([cheap, listed], A))?.payTo, A);
    // Two payTos fit a listing that names none: neither is recorded, in either order.
    assert.equal(await matchedOf([accept(A, "1000"), accept(B, "1000")], null), null);
    assert.equal(await matchedOf([accept(B, "1000"), accept(A, "1000")], null), null);
    assert.equal((await matchedOf([listed, listed], null))?.payTo, A);
  });

  test("events compare the price in one asset only", async () => {
    const { db, schema } = await load();
    const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events CASCADE`);
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({ source: "circle_discovery", resourceKey: "p.example/api", resourceUrl: "https://p.example/api", method: "GET", network: NET, payTo: A })
      .returning();
    const pass = (asset: string, amount: string) =>
      insertProbeWithTransition(db, {
        endpointId: ep!.id, method: "GET", verdict: "pass",
        rawResponseMeta: { matched: { scheme: "exact", network: NET, asset, amount, payTo: A } },
      });
    await pass(USDC, "1000");
    await pass(B, "500");
    assert.deepEqual((await db.select().from(schema.x402DelistingEvents)).filter((e) => e.eventType !== "verdict_changed"), []);
  });

  test("the outcome history keeps the chain-observed row and one row per reporter, however many reports are on file", async () => {
    const { db, schema } = await load();
    const { getOutcomesForWallet } = await import("@/lib/db/outcome-writer");
    await db.execute(sql`TRUNCATE verdict_outcomes, trust_events, x402_payments CASCADE`);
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
    // The rug pull, then one row for the one type the other reports name.
    assert.deepEqual(rows.map((r) => r.outcomeType), ["rug_pull_outflow", "confirmed_fraud"]);

    // A reporter that paid this wallet, among 250 other reporters.
    const payer = id(8000);
    await db.insert(schema.x402Payments).values({
      wallet: B, amount: "1000", txHash: `0x${"7".repeat(64)}`, apiKeyId: payer, payee: A,
      token: USDC, onchainAmount: "1000", amountVerified: true, ownershipVerified: true,
    } as never);
    await db.insert(schema.verdictOutcomes).values([
      { trustEventId: id(2), outcomeType: "confirmed_fraud", relatedWallet: A, windowMinutes: 60, source: `partner:${payer}`, apiKeyId: payer, detectedAt: new Date("2026-01-02T00:00:00Z") },
      ...Array.from({ length: 250 }, (_, i) => ({
        trustEventId: id(1000 + i), outcomeType: "chargeback_dispute", relatedWallet: A, windowMinutes: 60,
        source: `partner:${id(7000 + i)}`, apiKeyId: id(7000 + i), detectedAt: new Date(),
      })),
    ]);
    const kept = await getOutcomesForWallet(A);
    assert.ok(kept.some((r) => r.apiKeyId === payer && r.outcomeType === "confirmed_fraud"));
    assert.ok(kept.some((r) => r.outcomeType === "chargeback_dispute"));
    const { getNegativeReporterCorroboration } = await import("@/lib/db/outcome-writer");
    const { applyOutcomeAdjustment } = await import("@/lib/scoring/outcome-adjustment");
    const trust = await getNegativeReporterCorroboration(A, kept.flatMap((r) => (r.apiKeyId ? [r.apiKeyId] : [])));
    assert.deepEqual([...trust.verifiedCounterparties], [payer]);
    assert.equal(applyOutcomeAdjustment(82, kept as never, trust).score, 15);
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

    // Every readable row is read within a few passes.
    await db.execute(sql`UPDATE watchlist_entries SET last_checked_at = NULL WHERE target <= ${`0x${String(60).padStart(40, "0")}`}`);
    const readable = new Set<string>();
    for (let pass = 0; pass < 12; pass++) {
      let at = 0;
      await scanWatchlist(undefined, {
        now: () => at,
        budgetMs: 200,
        score: (async (row: { target: string; lastCheckedAt: Date | null }) => {
          at += 5;
          if (row.lastCheckedAt === null) {
            await new Promise((r) => setTimeout(r, 5));
            throw new Error("unreadable");
          }
          readable.add(row.target);
          return { trustScore: 80, recommendation: "ALLOW" };
        }) as never,
      });
    }
    assert.ok(readable.size >= 60, `read ${readable.size}`);

    const unreadable = async () => ({ trustScore: 0, recommendation: "BLOCK", blockReason: "chain_reads_unavailable" });
    const failed = await scanWatchlist(3, { score: unreadable });
    assert.deepEqual([failed.changed, failed.errors], [0, 3]);
    const blocked = await db.select().from(schema.watchlistEntries).where(eq(schema.watchlistEntries.lastRecommendation, "BLOCK"));
    assert.equal(blocked.length, 0);
  });

  test("a watch pass ends after the webhooks it sends", async () => {
    const { db, schema } = await load();
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { scanWatchlist } = await import("@/lib/watchlist");
    const { setWebhookDeliveryForTests, generateWebhookSecret } = await import("@/lib/webhooks");
    await db.execute(sql`TRUNCATE api_keys, watchlist_entries, webhooks CASCADE`);
    const key = await createApiKey({ plan: "pro", name: "slow hook" });
    await db.insert(schema.webhooks).values({
      apiKeyId: key.id, url: "https://hooks.example.com/x", secret: generateWebhookSecret(), events: ["watch.verdict_changed"], active: true,
    } as never);
    await db.insert(schema.watchlistEntries).values({ apiKeyId: key.id, targetType: "wallet", target: A, lastScore: 80, lastRecommendation: "ALLOW" } as never);
    let delivered = 0;
    setWebhookDeliveryForTests({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      post: async () => {
        await new Promise((r) => setTimeout(r, 60));
        delivered += 1;
        return true;
      },
    } as never);
    try {
      const r = await scanWatchlist(undefined, { score: async () => ({ trustScore: 10, recommendation: "BLOCK" }) });
      assert.equal(r.changed, 1);
      assert.equal(delivered, 1);

      // A name that never resolves ends at the delivery timeout.
      setWebhookDeliveryForTests({ resolve: () => new Promise(() => {}) } as never);
      const { dispatchWebhookEvent, DELIVERY_TIMEOUT_MS } = await import("@/lib/webhooks");
      const started = Date.now();
      assert.equal((await dispatchWebhookEvent(key.id, "watch.verdict_changed", {}))[0]!.ok, false);
      assert.ok(Date.now() - started < 2 * DELIVERY_TIMEOUT_MS);
    } finally {
      setWebhookDeliveryForTests(null);
    }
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
      calls = 0;
      assert.equal(await mailWithRetry(async () => (calls++, { sent: false, error: "resend_http_422" }), message), false);
      assert.equal(calls, 1);
      calls = 0;
      assert.equal(await mailWithRetry(async () => (++calls === 1 ? { sent: false, error: "resend_http_409" } : { sent: true, id: "1" }), message), true);
      assert.equal(calls, 2);
      assert.equal(await mailWithRetry(async () => ({ skipped: "mail_unset" }), message), true);
    } finally {
      setNotifySleepForTests(null);
    }
  });

  test("seller change mails go to live keys, each with one stable idempotency key", async () => {
    const { db, schema } = await load();
    const { createApiKey, revokeApiKey } = await import("@/lib/db/api-keys");
    const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
    const { notifyAllowlistChanges } = await import("@/lib/observatory/allowlist-notify");
    await db.execute(sql`TRUNCATE api_keys, accounts, watchlist_entries, webhooks, x402_endpoints, x402_l0_probes, x402_delisting_events, indexer_checkpoints CASCADE`);
    await notifyAllowlistChanges({ dispatch: async () => {} });
    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({ source: "circle_discovery", resourceKey: "p.example/api", resourceUrl: "https://p.example/api", method: "GET", network: NET, payTo: A })
      .returning();
    const keyFor = async (name: string) => {
      const [account] = await db.insert(schema.accounts).values({ email: `${name}@example.com`, plan: "pro" } as never).returning();
      const key = await createApiKey({ plan: "pro", name, userId: account!.id });
      await db.insert(schema.watchlistEntries).values({ apiKeyId: key.id, targetType: "seller", target: "p.example" } as never);
      return key;
    };
    const live = await keyFor("live");
    const gone = await keyFor("gone");
    await revokeApiKey(gone.id);
    for (let i = 0; i < 2; i++) await insertProbeWithTransition(db, { endpointId: ep!.id, method: "GET", verdict: "fail" });
    const mails: { to: string; idempotencyKey?: string }[] = [];
    const hooks: string[] = [];
    await notifyAllowlistChanges({
      sendMail: (async (m: { to: string; idempotencyKey?: string }) => (mails.push(m), { sent: true, id: "1" })) as never,
      dispatch: async (id) => void hooks.push(id),
    });
    const [event] = await db.select().from(schema.x402DelistingEvents);
    assert.deepEqual(mails.map((m) => [m.to, m.idempotencyKey]), [["live@example.com", `evt_${event!.id}/${live.id}`]]);
    assert.deepEqual(hooks, [live.id]);
  });

  test("key mails stop at the daily number per account, and the idempotency key reaches the mail service", async () => {
    const { db, schema } = await load();
    const { scheduleKeyIssuanceMailForUser, KEY_ISSUANCE_MAILS_PER_DAY } = await import("@/lib/onboarding/key-issuance-mail");
    const { sendMail } = await import("@/lib/mail/send");
    const after = await import("@/lib/util/after-response");
    const [account] = await db.insert(schema.accounts).values({ email: "mails@example.com", plan: "free" } as never).returning();
    const realFetch = globalThis.fetch;
    const saved = [process.env.RESEND_API_KEY, process.env.MAIL_FROM];
    process.env.RESEND_API_KEY = "test";
    process.env.MAIL_FROM = "vet402 <test@example.com>";
    const sent: Headers[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ id: "1" }), { status: 200 });
    }) as typeof fetch;
    const tasks: (() => Promise<unknown>)[] = [];
    after.setAfterResponseSchedulerForTest((task) => void tasks.push(task as () => Promise<unknown>));
    try {
      for (let i = 0; i < KEY_ISSUANCE_MAILS_PER_DAY + 3; i++) scheduleKeyIssuanceMailForUser({ userId: account!.id, apiKey: "vouch_live_test" });
      for (const task of tasks) await task();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(sent.length, KEY_ISSUANCE_MAILS_PER_DAY);
      await sendMail({ to: "a@example.com", subject: "s", text: "t", idempotencyKey: "evt_1/k" });
      assert.equal(sent.at(-1)!.get("idempotency-key"), "evt_1/k");
      assert.equal(sent[0]!.get("idempotency-key"), null);
    } finally {
      after.setAfterResponseSchedulerForTest(null);
      globalThis.fetch = realFetch;
      for (const [i, name] of ["RESEND_API_KEY", "MAIL_FROM"].entries()) {
        if (saved[i] === undefined) delete process.env[name];
        else process.env[name] = saved[i];
      }
    }
  });

  test("a reordered 402 gives no event and a real change gives one", async () => {
    const { db, schema } = await load();
    const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
    const { insertProbeWithTransition } = await import("@/lib/observatory/probe-transition");
    const accept = (payTo: string, amount: string) => ({
      scheme: "exact", network: "base", maxAmountRequired: amount, asset: USDC, payTo, resource: "https://p.example/api",
    });
    const events = async (payTo: string | null, first: unknown[], second: unknown[]) => {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_delisting_events CASCADE`);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({ source: "circle_discovery", resourceKey: "p.example/api", resourceUrl: "https://p.example/api", method: "GET", network: NET, payTo, priceAmount: "1000", priceAsset: USDC })
        .returning();
      for (const accepts of [first, second]) {
        const r = await probeEndpoint(
          { resourceUrl: "https://p.example/api", method: "GET", priceAmount: "1000", priceAsset: USDC, payTo, network: NET } as never,
          { fetchImpl: (async () => new Response(JSON.stringify({ x402Version: 1, accepts }), { status: 402, headers: { "content-type": "application/json" } })) as never },
        );
        assert.equal(r.verdict, "pass");
        await insertProbeWithTransition(db, { endpointId: ep!.id, method: "GET", verdict: r.verdict, rawResponseMeta: r.rawResponseMeta } as never);
      }
      return (await db.select().from(schema.x402DelistingEvents)).map((e) => e.eventType).filter((t) => t !== "verdict_changed");
    };
    assert.deepEqual(await events(A, [accept(A, "500"), accept(A, "700")], [accept(A, "700"), accept(A, "500")]), []);
    assert.deepEqual(await events(null, [accept(A, "500"), accept(B, "500")], [accept(B, "500"), accept(A, "500")]), []);
    assert.deepEqual(await events(A, [accept(A, "700")], [accept(A, "500"), accept(A, "700")]), []);
    assert.deepEqual(await events(A, [accept(A, "500"), accept(A, "700")], [accept(A, "700")]), []);
    assert.deepEqual(await events(A, [accept(A, "500")], [accept(A, "700")]), ["price_changed"]);
    assert.deepEqual(await events(null, [accept(A, "500")], [accept(B, "500")]), ["payto_changed"]);
  });

  test("a webhook request ends at the delivery timeout while bytes still arrive", async () => {
    const { db, schema } = await load();
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { dispatchWebhookEvent, generateWebhookSecret, setWebhookDeliveryForTests, DELIVERY_TIMEOUT_MS } = await import("@/lib/webhooks");
    await db.execute(sql`TRUNCATE api_keys, webhooks CASCADE`);
    const key = await createApiKey({ plan: "pro", name: "drip" });
    await db.insert(schema.webhooks).values({
      apiKeyId: key.id, url: "https://hooks.example.com/x", secret: generateWebhookSecret(), events: ["watch.verdict_changed"], active: true,
    } as never);
    let open = 0;
    const server = http.createServer((_req, res) => {
      res.writeProcessing();
      const drip = setInterval(() => res.writeProcessing(), 200);
      res.on("close", () => clearInterval(drip));
    });
    server.on("connection", (s) => (open++, s.on("close", () => open--)));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const real = https.request;
    (https as { request: unknown }).request = (o: object, cb: never) => http.request({ ...o, protocol: "http:", host: "127.0.0.1", port, agent: false } as never, cb);
    setWebhookDeliveryForTests({ resolve: async () => [{ address: "93.184.216.34", family: 4 }] } as never);
    try {
      const started = performance.now();
      const answer = await Promise.race([
        dispatchWebhookEvent(key.id, "watch.verdict_changed", {}),
        new Promise<null>((r) => setTimeout(() => r(null), 2 * DELIVERY_TIMEOUT_MS)),
      ]);
      assert.equal(answer?.[0]?.ok, false);
      assert.ok(performance.now() - started < 1.5 * DELIVERY_TIMEOUT_MS);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(open, 0);
    } finally {
      (https as { request: unknown }).request = real;
      setWebhookDeliveryForTests(null);
      server.closeAllConnections();
      server.close();
    }
  });

  test("a store without the payments table still reads the outcome history", async () => {
    const { db, schema } = await load();
    const { getOutcomesForWallet } = await import("@/lib/db/outcome-writer");
    await db.execute(sql`TRUNCATE verdict_outcomes CASCADE`);
    await db.insert(schema.verdictOutcomes).values({
      trustEventId: "00000000-0000-4000-8000-000000000001", outcomeType: "rug_pull_outflow", relatedWallet: A, windowMinutes: 60, source: "auto",
    });
    await db.execute(sql`ALTER TABLE x402_payments RENAME TO x402_payments_away`);
    try {
      assert.deepEqual((await getOutcomesForWallet(A)).map((r) => r.outcomeType), ["rug_pull_outflow"]);
    } finally {
      await db.execute(sql`ALTER TABLE x402_payments_away RENAME TO x402_payments`);
    }
  });

  test("the home samples ask the decision a bounded number of times", async () => {
    const { db } = await load();
    const { readHomeVerdictSamples } = await import("@/lib/observatory/home-verdict-samples");
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases CASCADE`);
    await db.execute(sql.raw(`INSERT INTO x402_endpoints(source,resource_key,resource_url,method,network,pay_to,price_amount,price_asset,status) SELECT 'circle_discovery','p'||g||'.example/api','https://p'||g||'.example/api','GET','${NET}','${A}','1000','${USDC}','active' FROM generate_series(1,40) g`));
    await db.execute(sql.raw(`INSERT INTO x402_l0_probes(endpoint_id,method,verdict) SELECT id,'GET','pass' FROM x402_endpoints`));
    await db.execute(sql.raw(`INSERT INTO x402_l1_purchases(endpoint_id,network,status,amount_units,asset,pay_to,payer,tx_hash,http_status_paid,payload_non_empty,settlement_verified_at,attempted_at) SELECT id,'${NET}','settled','1000','${USDC}','${A}','${A}','0x'||lpad(to_hex(row_number() over()),64,'0'),200,true,now(),now()-interval '1 hour' FROM x402_endpoints`));
    let asked = 0;
    assert.equal(await readHomeVerdictSamples(async () => (asked++, "BLOCK")), null);
    assert.equal(asked, 24);
    let first = true;
    const once = async () => {
      if (first) {
        first = false;
        throw new Error("unreadable");
      }
      return "ALLOW" as const;
    };
    assert.deepEqual((await readHomeVerdictSamples(once))?.rows.map((r) => r.recommendation), ["ALLOW"]);
  });

  test("the listed pay_to sentence is in the text of rules 2026-12-27.2 and not in 2026-12-27.1", () => {
    const sentence = "Since rules 2026-12-27.2, when this listing's pay_to differs";
    assert.ok(!decisionRulesTextAt(new Date("2026-12-27T18:29:59.000Z")).includes(sentence));
    assert.ok(decisionRulesTextAt(new Date("2026-12-27T18:30:00.000Z")).includes(sentence));
  });
}
