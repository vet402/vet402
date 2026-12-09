// ============================================================
// 有料の優先測り直し × スイープ窓（2026-12-09 監査・高）。本物の候補 SQL と本物の runL1Batch を、偽の fetch で回す。ネットには出ない。
//   1. 2 日前に settled の購入がある掲載（通常 6 日の窓の内）でも、払われた申し込みの L1 は 1 回だけ買われ、申し込みは done になる。
//      同じ申し込み id でもう一度回しても（毎時の 2 回目）買わない。申し込み id を渡さない 1 件指定は従来どおり窓で外れる。
//   2. 優先測り直しの購入は盲検の標本に入らない（標本 100% でも主の財布・公開の User-Agent）。
//   3. 日次の予算が尽きた日と、停止スイッチが立っている間は買わない（申し込みは l0_done のまま）。
//   4. 公開の状態 JSON の数（readPriorityRetestClosedUnmet）は expired・refused の件数と最古の申し込み時刻だけを返す。
//      払いが確かめられた行（tx）と不明な行（unknown:・reserved:）を分けて数える（2026-12-09 監査 SRE#2）。
//   5. 優先の L0 は x402_l0_probes に書かれ、L1 の回はそれを最新の L0 として読む（2026-12-09 監査）。最新の L0 が fail の掲載でも、
//      申し込みの L0 が pass なら次の回で買う。申し込みの L0 が fail なら pending のまま・買わない。
//
// Run: TEST_DATABASE_URL=postgres://localhost/<local test db> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/priority-retest-window.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("priority retest window pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const TEST_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const TEST_ADDR = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
  const BLIND_PK = "0x2222222222222222222222222222222222222222222222222222222222222222";
  const BASE = "eip155:8453";
  const URL = "https://priority-window.example/api/q";
  const PAYTO = "0x4444444444444444444444444444444444444444";

  test("priority re-measure buys once inside the sweep window, never past budget or the kill switch", async (t) => {
    const { runL1Batch } = await import("@/lib/observatory/l1-runner");
    const { runPriorityRetest, insertPaidPriorityRetest, newPriorityRetestRequest, readPriorityRetestClosedUnmet } = await import(
      "@/lib/observatory/priority-retest"
    );
    const { setSpendingHalt } = await import("@/lib/observatory/kill-switch");
    const { VET402_L1_USER_AGENT } = await import("@/lib/observatory/blind-purchase");
    const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
    const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;

    const ENV = [
      "OBSERVATORY_L1_ENABLED",
      "OBSERVATORY_WALLET_PRIVATE_KEY",
      "OBSERVATORY_CELO_L1_ENABLED",
      "OBSERVATORY_ARC_L1_ENABLED",
      "OBSERVATORY_SOLANA_L1_ENABLED",
      "OBSERVATORY_TEMPO_L1_ENABLED",
      "OBSERVATORY_XRPL_L1_ENABLED",
      "OBSERVATORY_STELLAR_L1_ENABLED",
      "OBSERVATORY_L1_CENSUS",
      "L1_SELLER_DAILY_CAP_USD",
      "L1_DOMAIN_DAILY_CAP_USD",
      "L1_LANE_FLOOR_PER_RUN",
      "BLIND_PURCHASES_ENABLED",
      "HIDDEN_SAMPLE_SHARE",
      "HIDDEN_WALLET_ROTATION_DAYS",
      "OBSERVATORY_BLIND_WALLET_PRIVATE_KEY",
    ] as const;
    const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    t.after(async () => {
      for (const k of ENV) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      await setSpendingHalt({ enabled: false, reason: "test done", updatedBy: "test" });
    });
    for (const k of ENV) delete process.env[k];
    process.env.OBSERVATORY_L1_ENABLED = "true";
    process.env.OBSERVATORY_WALLET_PRIVATE_KEY = TEST_PK;
    // 盲検は標本 100% で開けておく: 優先測り直しの購入だけが標本から外れることを見る。
    process.env.BLIND_PURCHASES_ENABLED = "true";
    process.env.HIDDEN_SAMPLE_SHARE = "1";
    process.env.HIDDEN_WALLET_ROTATION_DAYS = "30";
    process.env.OBSERVATORY_BLIND_WALLET_PRIVATE_KEY = BLIND_PK;

    const accept = {
      scheme: "exact",
      network: BASE,
      amount: "1000",
      asset: BASE_USDC,
      payTo: PAYTO,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    };
    const challenge = () =>
      new Response(JSON.stringify({ x402Version: 2, accepts: [accept] }), { status: 402, headers: { "content-type": "application/json" } });

    type Paid = { ua: string | null; from: string };
    let txSeq = 0;
    const seller = () => {
      const paid: Paid[] = [];
      const fetchImpl = async (_url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const sig = headers.get("PAYMENT-SIGNATURE") ?? headers.get("X-PAYMENT");
        if (!sig) return challenge();
        const envelope = JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as { payload?: { authorization?: { from?: string } } };
        paid.push({ ua: headers.get("user-agent"), from: String(envelope.payload?.authorization?.from ?? "").toLowerCase() });
        txSeq += 1;
        return new Response(JSON.stringify({ data: "goods" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": Buffer.from(
              JSON.stringify({ success: true, transaction: `0x${txSeq.toString(16).padStart(64, "c")}`, network: BASE, payer: TEST_ADDR }),
            ).toString("base64"),
          },
        });
      };
      return { paid, fetchImpl };
    };
    const FUNDED = async () => 1_000_000_000n;
    const rows = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

    /** 掲載 1 件（L0 pass）と、2 日前に settled の購入 1 行。 */
    async function seed(): Promise<string> {
      await db.execute(
        sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, x402_payee_watchers, x402_l1_purchases, observed_purchases, runtime_flags`,
      );
      await db.execute(sql`TRUNCATE priority_retest_requests`);
      await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = 'paid:priority-retest'`);
      const items = [
        parseCatalogItem({
          resource: URL,
          accepts: [accept],
          extensions: { bazaar: { info: { input: { method: "GET" } } } },
          quality: { l30DaysTotalCalls: 100, l30DaysUniquePayers: 10 },
        }),
      ];
      await syncCatalog({ fetchResult: { items, totalCount: 1, fetchedCount: 1, complete: true }, today: "2026-12-09" });
      await runL0ProbeBatch({ limit: 10, concurrency: 1, fetchImpl: async () => challenge() });
      const ep = rows(await db.execute(sql`SELECT id FROM x402_endpoints WHERE resource_url = ${URL}`))[0];
      const id = String(ep!.id);
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
        VALUES (${id}::uuid, 'settled', ${BASE}, ${PAYTO}, ${TEST_ADDR}, '1000', now() - interval '2 days')`);
      return id;
    }

    /** 払われた申し込み 1 件（既定は L0 は済み。l0Done=false で pending のまま）。 */
    async function paidRequest(l0Done = true): Promise<string> {
      const reqId = randomUUID();
      const r = newPriorityRetestRequest({ url: URL, payTo: PAYTO }, new Date(), reqId);
      if (!r.ok) throw new Error(r.error);
      const inserted = await insertPaidPriorityRetest(db, r.row, {
        network: BASE,
        payer: "0x5555555555555555555555555555555555555555",
        amountAtomic: "5000000",
        tx: `0x${randomUUID().replace(/-/g, "").padEnd(64, "0")}`,
        isOwnWallet: false,
      });
      assert.equal(inserted, "inserted");
      if (l0Done) await db.execute(sql`UPDATE priority_retest_requests SET l0_done_at = now(), status = 'l0_done' WHERE id = ${reqId}::uuid`);
      return reqId;
    }

    const cronDeps = (endpointId: string, fetchImpl: ReturnType<typeof seller>["fetchImpl"]) => ({
      db,
      probe: async () => ({}) as never,
      resolveEndpointId: async () => endpointId,
      runBatch: (o: Parameters<typeof runL1Batch>[0]) => runL1Batch({ ...o, fetchImpl, getPayerUsdcBalance: FUNDED }),
    });
    const statusOf = async (reqId: string) =>
      String(rows(await db.execute(sql`SELECT status FROM priority_retest_requests WHERE id = ${reqId}::uuid`))[0]!.status);

    await t.test("2 days after a settled purchase: bought once, done, and the next hourly run does not buy again", async () => {
      const id = await seed();
      const reqId = await paidRequest();
      const s = seller();
      const first = await runPriorityRetest(cronDeps(id, s.fetchImpl) as never);
      assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 1, refused: 0, expired: 0, refundNeeded: [], late: [] });
      assert.equal(s.paid.length, 1, "one paid request");
      assert.equal(await statusOf(reqId), "done");
      const signed = rows(
        await db.execute(sql`
          SELECT payer, blind_until IS NOT NULL AS blind, raw_response_meta->>'priorityRetestId' AS req,
                 raw_response_meta->>'requestUserAgentKind' AS kind
          FROM x402_l1_purchases WHERE endpoint_id = ${id}::uuid AND auth_nonce IS NOT NULL`),
      );
      assert.equal(signed.length, 1);
      assert.deepEqual({ ...signed[0] }, { payer: TEST_ADDR, blind: false, req: reqId, kind: "vet402" });
      // 盲検の標本 100% でも、優先測り直しは主の財布と公開の User-Agent。
      assert.equal(s.paid[0]!.ua, VET402_L1_USER_AGENT);
      assert.equal(s.paid[0]!.from, TEST_ADDR);

      // 毎時の 2 回目: 申し込みは閉じている。runL1Batch を同じ申し込み id で直に呼んでも買わない（申し込み 1 件に 1 回）。
      const second = await runPriorityRetest(cronDeps(id, s.fetchImpl) as never);
      assert.deepEqual(second, { skipped: null, open: 0, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
      await runL1Batch({ onlyEndpointId: id, limit: 1, priorityRetestRequestId: reqId, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED });
      assert.equal(s.paid.length, 1, "the same request id is not bought twice");
      // 申し込み id の無い 1 件指定（デモ・長い待ち）は従来どおりスイープ窓で外れる。
      await runL1Batch({ onlyEndpointId: id, limit: 1, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED });
      assert.equal(s.paid.length, 1, "without a request id the sweep window still holds");
      assert.equal(rows(await db.execute(sql`SELECT 1 FROM x402_l1_purchases WHERE endpoint_id = ${id}::uuid AND auth_nonce IS NOT NULL`)).length, 1);
    });

    await t.test("the daily budget already spent: nothing bought, the request stays l0_done", async () => {
      const id = await seed();
      // 別の掲載（目録から外れた行）で、今日の予算 $25 を使い切った行。
      const other = randomUUID();
      await db.execute(sql`
        INSERT INTO x402_endpoints (id, resource_key, resource_url, canonical_url, method, status)
        VALUES (${other}::uuid, 'spent.example/x', 'https://spent.example/x', 'https://spent.example/x', 'GET', 'delisted')`);
      await db.execute(sql`
        INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, payer, spent_units, attempted_at)
        VALUES (${other}::uuid, 'settled', ${BASE}, '0x6666666666666666666666666666666666666666', ${TEST_ADDR}, '25000000', now())`);
      const reqId = await paidRequest();
      const s = seller();
      const out = await runPriorityRetest(cronDeps(id, s.fetchImpl) as never);
      assert.deepEqual(out, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
      assert.equal(s.paid.length, 0, "no paid request past the daily budget");
      assert.equal(await statusOf(reqId), "l0_done");
    });

    await t.test("the kill switch on: nothing bought, the request stays l0_done", async () => {
      const id = await seed();
      await setSpendingHalt({ enabled: true, reason: "test", updatedBy: "test" });
      try {
        const reqId = await paidRequest();
        const s = seller();
        const out = await runPriorityRetest(cronDeps(id, s.fetchImpl) as never);
        assert.equal(out.skipped === null && out.l1Bought, 0);
        assert.equal(s.paid.length, 0, "no paid request while halted");
        assert.equal(await statusOf(reqId), "l0_done");
      } finally {
        await setSpendingHalt({ enabled: false, reason: "resumed", updatedBy: "test" });
      }
    });

    await t.test("the priority L0 gates the buy without being stored (audit r6 proof): an older failed L0 does not block, a newer scheduled fail does", async () => {
      const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
      const id = await seed();
      // The listing broke: its newest L0 is fail, so the L1 run would not pick it.
      await db.execute(sql`INSERT INTO x402_l0_probes (endpoint_id, method, verdict, probed_at) VALUES (${id}::uuid, 'GET', 'fail', now())`);
      const reqId = await paidRequest(false);
      const s = seller();
      const deps = {
        db,
        probe: (target: Parameters<typeof probeEndpoint>[0]) => probeEndpoint(target, { fetchImpl: async () => challenge() }),
        resolveEndpointId: async () => id,
        runBatch: (o: Parameters<typeof runL1Batch>[0]) => runL1Batch({ ...o, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED }),
      };
      const first = await runPriorityRetest(deps as never);
      assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
      const newest = rows(await db.execute(sql`
        SELECT verdict, raw_response_meta->>'priorityRetestId' AS req FROM x402_l0_probes WHERE endpoint_id = ${id}::uuid ORDER BY probed_at DESC LIMIT 1`))[0]!;
      assert.deepEqual({ ...newest }, { verdict: "fail", req: null }, "the priority L0 is not written: the newest L0 row is still the scheduled fail");
      assert.equal(await statusOf(reqId), "l0_done");
      const second = await runPriorityRetest(deps as never);
      assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 1, refused: 0, expired: 0, refundNeeded: [], late: [] });
      assert.equal(s.paid.length, 1, "bought after the request's own passing L0");
      assert.equal(await statusOf(reqId), "done");

      // A priority L0 that fails: not stored (anyone can pay and the hourly time is public, so a competitor could
      // knock the seller over at that minute and write two fails), the request stays pending, nothing is bought.
      const id2 = await seed();
      const req2 = await paidRequest(false);
      const s2 = seller();
      const failDeps = {
        ...deps,
        resolveEndpointId: async () => id2,
        probe: (target: Parameters<typeof probeEndpoint>[0]) => probeEndpoint(target, { fetchImpl: async () => new Response("gone", { status: 404 }) }),
        runBatch: (o: Parameters<typeof runL1Batch>[0]) => runL1Batch({ ...o, fetchImpl: s2.fetchImpl, getPayerUsdcBalance: FUNDED }),
      };
      const failed = await runPriorityRetest(failDeps as never);
      assert.equal(failed.skipped === null && failed.l0NotPass, 1);
      assert.equal(await statusOf(req2), "pending");
      const stored2 = rows(await db.execute(sql`SELECT count(*)::int AS n FROM x402_l0_probes WHERE endpoint_id = ${id2}::uuid AND raw_response_meta->>'priorityRetestId' IS NOT NULL`))[0]!;
      assert.equal(stored2.n, 0, "a failing priority L0 writes no L0 row");
      const due2 = rows(await db.execute(sql`SELECT l0_due_at > now() + interval '50 minutes' AS later FROM priority_retest_requests WHERE id = ${req2}::uuid`))[0]!;
      assert.equal(due2.later, true, "a failing priority L0 moves to the back of the queue for an hour");
      await runPriorityRetest(failDeps as never);
      assert.equal(s2.paid.length, 0, "no purchase without a passing L0");
      assert.equal(await statusOf(req2), "pending");
    });

    await t.test("audit r6 proof: a scheduled L0 that fails after the priority L0 passed sends the request back to L0, nothing is bought", async () => {
      const { probeEndpoint } = await import("@/lib/observatory/l0-probe");
      const id = await seed();
      const reqId = await paidRequest(false);
      const s = seller();
      const deps = {
        db,
        probe: (target: Parameters<typeof probeEndpoint>[0]) => probeEndpoint(target, { fetchImpl: async () => challenge() }),
        resolveEndpointId: async () => id,
        runBatch: (o: Parameters<typeof runL1Batch>[0]) => runL1Batch({ ...o, fetchImpl: s.fetchImpl, getPayerUsdcBalance: FUNDED }),
      };
      await runPriorityRetest(deps as never);
      assert.equal(await statusOf(reqId), "l0_done");
      await db.execute(sql`INSERT INTO x402_l0_probes (endpoint_id, method, verdict, probed_at) VALUES (${id}::uuid, 'GET', 'fail', now() + interval '1 second')`);
      await runPriorityRetest(deps as never);
      assert.equal(s.paid.length, 0, "no purchase over a newer scheduled fail");
      assert.equal(await statusOf(reqId), "pending");
    });

    await t.test("audit r6 A2: priority L0 per run is capped, and listings that never pass rotate to the back", async () => {
      const id = await seed();
      const ids: string[] = [];
      for (let i = 0; i < 12; i++) {
        const rid = randomUUID();
        ids.push(rid);
        await db.execute(sql`
          INSERT INTO priority_retest_requests (id, url, method, host, network, pay_to, requested_at, l0_due_at, l1_due_at, payment_ref, status)
          VALUES (${rid}::uuid, ${`https://slow${i}.example/x`}, 'GET', ${`slow${i}.example`}, ${BASE}, ${PAYTO},
                  now() - interval '30 minutes', now() - make_interval(mins => ${30 - i}), now() + interval '23 hours', ${`0x${i}`}, 'pending')`);
      }
      let probed = 0;
      const deps = {
        db,
        probe: async () => { probed++; return { verdict: "fail", method: "GET" } as never; },
        resolveEndpointId: async () => id,
        runBatch: async () => ({}) as never,
      };
      const first = await runPriorityRetest(deps as never);
      assert.equal(first.skipped === null && first.l0Ran, 8);
      assert.equal(first.skipped === null && first.deferred, 4);
      const untouched = rows(await db.execute(sql`SELECT id FROM priority_retest_requests WHERE status = 'pending' AND l0_due_at < now() ORDER BY l0_due_at`)).map((r) => String(r.id));
      assert.deepEqual(untouched, ids.slice(8), "the 4 not measured keep their place; the 8 measured moved an hour back");
      await runPriorityRetest(deps as never);
      const stillOld = rows(await db.execute(sql`SELECT count(*)::int AS n FROM priority_retest_requests WHERE status = 'pending' AND l0_due_at < now()`))[0]!;
      assert.equal(stillOld.n, 0, "the next run measures the ones left out first");
      assert.equal(probed, 16);
      const stored = rows(await db.execute(sql`SELECT count(*)::int AS n FROM x402_l0_probes WHERE raw_response_meta->>'priorityRetestId' IS NOT NULL`))[0]!;
      assert.equal(stored.n, 0, "failing priority L0s are not stored");
    });

    await t.test("the public count: expired and refused only, with the oldest request time, no id or payer", async () => {
      await seed();
      const empty = await readPriorityRetestClosedUnmet(db);
      assert.equal(empty.status, "ok");
      assert.equal(empty.status === "ok" && empty.count, 0);
      assert.equal(empty.status === "ok" && empty.oldestRequestedAt, null);
      // 1 つの掲載に開いた申し込みは 1 つだけ（部分一意索引 priority_retest_requests_open_uq・2026-12-09）なので、1 件ずつ閉じてから次を入れる。
      const a = await paidRequest();
      await db.execute(sql`UPDATE priority_retest_requests SET status = 'expired', requested_at = '2026-12-01T00:00:00Z' WHERE id = ${a}::uuid`);
      const b = await paidRequest();
      await db.execute(sql`UPDATE priority_retest_requests SET status = 'refused', requested_at = '2026-12-03T00:00:00Z' WHERE id = ${b}::uuid`);
      const c = await paidRequest();
      await db.execute(sql`UPDATE priority_retest_requests SET status = 'done', requested_at = '2026-11-01T00:00:00Z' WHERE id = ${c}::uuid`);
      // 払いが不明なまま閉じた行: unknown:（settle の結果が分からない）と reserved:（予約のまま 15 分で refused）。
      const d = await paidRequest();
      await db.execute(sql`UPDATE priority_retest_requests SET status = 'expired', requested_at = '2026-11-20T00:00:00Z', payment_ref = 'unknown:0x5555555555555555555555555555555555555555:0x01' WHERE id = ${d}::uuid`);
      const e = await paidRequest();
      await db.execute(sql`UPDATE priority_retest_requests SET status = 'refused', requested_at = '2026-12-05T00:00:00Z', payment_ref = 'reserved:0x5555555555555555555555555555555555555555:0x02' WHERE id = ${e}::uuid`);
      const out = await readPriorityRetestClosedUnmet(db, new Date("2026-12-09T00:00:00Z"));
      assert.deepEqual(out, {
        status: "ok",
        count: 4,
        oldestRequestedAt: "2026-11-20T00:00:00.000Z",
        paymentConfirmed: { count: 2, oldestRequestedAt: "2026-12-01T00:00:00.000Z" },
        paymentUnconfirmed: { count: 2, oldestRequestedAt: "2026-11-20T00:00:00.000Z" },
        statuses: ["expired", "refused"],
        readAt: "2026-12-09T00:00:00.000Z",
      });
      const text = JSON.stringify(out);
      for (const id of [a, b, c, d, e]) assert.ok(!text.includes(id), "no request id");
      assert.ok(!/0x[0-9a-f]{40}/i.test(text), "no payer or tx");
    });
  });
}
