// ============================================================
// 2026-12-22 費用の第2段 P2: 記録頁（/observatory/e/[id]）の重複した読みを畳んでも、答えが前と同じで、文の数が減る。
//
//   (a) 購入 20 件の文に取り消しの時刻を列で載せ、loadRevokedAtByPurchaseId の 1 本をやめる
//   (b) 同じ文に件数（countPaidAttempts と同じ数）を載せ、件数の 1 本をやめる
//   (c) 本体で読んだ出品の行と分類（readRecordSides）を判定カードの読みへ渡し、同じ 2 本をやめる
//
// 前と後の比較:
//   - 本体: 前の読み（購入 20 件の文＋loadRevokedAtByPurchaseId＋countPaidAttempts）をこの試験の中に書き、後の答えと deepEqual
//   - カード: prefetch 無し（前の読み方）と有りで readRecordPageCheck の答えが deepEqual。endpointHit は getEndpointWithNetwork と deepEqual
// 数: pg-proxy の記録で文を数える。fixture は 3 種（購入なし・購入あり＋取り消しあり・兄弟の出品あり）。
//
// Run（専用の手元 DB。終わったら dropdb）:
//   createdb -h localhost vt_cost2_1222 && npx drizzle-kit push --dialect=postgresql --schema=./src/lib/db/schema.ts --url=postgres://localhost/vt_cost2_1222 --force
//   env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vt_cost2_1222 npx tsx --test --test-concurrency=1 --test-force-exit tests/record-page-reads-p2.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type { World } from "./parity-worlds";

const TEST_DB = process.env.TEST_DATABASE_URL;

const BASE = "eip155:8453";
const PAY = "0x" + "c".repeat(40);

/** 兄弟の出品: 同じ URL・method・network・pay_to で source だけ違う 2 つ（seller-facts が兄弟の配達を読む組）。 */
const SIBLING_WORLD: World = {
  id: "W90",
  title: "P2 兄弟の出品",
  listings: [
    { key: "main", url: "https://p2sib.parity.test/v1/data", method: "GET", source: "cdp_bazaar", network: BASE, payTo: PAY, status: "active", firstSeenDaysAgo: 30, lastSeenDaysAgo: 1, probes: [{ daysAgo: 0.2, verdict: "pass", http: 402 }, { daysAgo: 1.2, verdict: "pass", http: 402 }], purchases: [{ daysAgo: 3, kind: "paid500" }] },
    { key: "sib", url: "https://p2sib.parity.test/v1/data", method: "GET", source: "payai_discovery", network: BASE, payTo: PAY, status: "active", firstSeenDaysAgo: 20, lastSeenDaysAgo: 0.5, probes: [{ daysAgo: 0.3, verdict: "pass", http: 402 }], purchases: [{ daysAgo: 2, kind: "delivered" }] },
  ],
  queries: [],
};

const VOLATILE = new Set(["fetchedAt", "readAt", "checked_at", "checkedAt", "generated_at", "lastProbedAgeDays", "as_of"]);
function stripVolatile(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripVolatile);
  if (v instanceof Map) return [...v.entries()].map(([k, x]) => [k, stripVolatile(x)]);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (!VOLATILE.has(k)) out[k] = stripVolatile(x);
    return out;
  }
  return v;
}

if (!TEST_DB) {
  test("record page reads P2 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";

  test("P2: 記録頁の本体とカードの答えは前と同じで、文は 4 本（兄弟ありは 3 本）少ない", async () => {
    const { getDb, __setDbForTests } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { and, desc, eq, inArray, sql } = await import("drizzle-orm");
    const postgres = (await import("postgres")).default;
    const { recordingDb, postgresRunner } = await import("./helpers/recording-db");
    const { WORLDS, seedWorld } = await import("./parity-worlds");
    const { readRecordPageData } = await import("@/lib/observatory/record-page-cached-reads");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
    const { decisionCache } = await import("@/lib/decision/cache");
    const { getEndpointWithNetwork } = await import("@/lib/resolve/lookup");
    const { countPaidAttempts, withSettledTier } = await import("@/lib/observatory/reader");
    const { attachPurchaseStageFields, loadRevokedAtByPurchaseId } = await import("@/lib/observatory/purchase-stage");
    const { PAID_ATTEMPT_STATUSES } = await import("@/lib/observatory/l1-public-aggregate");
    const { publicPurchaseVisible } = await import("@/lib/observatory/blind");
    const db = getDb()!;
    const client = postgres(TEST_DB, { max: 2, onnotice: () => {} });
    (await import("drizzle-orm/postgres-js")).drizzle(client);
    __setCheckSellerCacheForTests(((fn: unknown) => fn) as never);

    /** 2026-12-22 以前の getEndpointDetail の購入 20 件と件数の読み（3 本）。 */
    async function oldPurchasesAndTotals(d: typeof db, id: string, declaredSchema: unknown) {
      const p = schema.x402L1Purchases;
      const raw = await d
        .select({
          id: p.id,
          attemptedAt: p.attemptedAt,
          status: p.status,
          amountUnits: p.amountUnits,
          asset: p.asset,
          txHash: p.txHash,
          network: p.network,
          httpStatusPaid: p.httpStatusPaid,
          latencyMs: p.latencyMs,
          l2Schema: p.l2Schema,
          authNonce: p.authNonce,
          settlementVerified: p.settlementVerified,
          payloadNonEmpty: p.payloadNonEmpty,
          lateSettlement: sql<unknown>`${p.rawResponseMeta}->'lateSettlement'`,
          circleGateway: sql<unknown>`${p.rawResponseMeta}->'circleGateway'`,
          l2Detail: sql<unknown>`CASE WHEN jsonb_typeof(${p.rawResponseMeta}) = 'object' THEN ${p.rawResponseMeta}->'l2' END`,
          l2BodyHead: sql<string | null>`CASE WHEN ${p.l2Schema} = 'mismatch' AND jsonb_typeof(${p.rawResponseMeta}) = 'object' THEN left(${p.rawResponseMeta}->>'bodyHead', 500) END`,
          l2ContentType: sql<string | null>`CASE WHEN jsonb_typeof(${p.rawResponseMeta}) = 'object' THEN left(${p.rawResponseMeta}->>'contentType', 60) END`,
        })
        .from(p)
        .where(and(eq(p.endpointId, id), inArray(p.status, [...PAID_ATTEMPT_STATUSES]), sql`${sql.raw(publicPurchaseVisible("x402_l1_purchases"))}`))
        .orderBy(desc(p.attemptedAt))
        .limit(20);
      const revoked = await loadRevokedAtByPurchaseId(d, raw.map((r) => r.id));
      const purchases = attachPurchaseStageFields(
        withSettledTier(
          raw.map(({ id: _id, payloadNonEmpty: _p, ...row }) => row),
          declaredSchema as never,
        ).map((x, i) => ({ ...x, id: raw[i]!.id, payloadNonEmpty: raw[i]!.payloadNonEmpty, authNonce: raw[i]!.authNonce })),
        revoked,
      );
      return { purchases, l1: await countPaidAttempts(d, id) };
    }

    try {
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases`);
      const now = new Date();
      const w7 = await seedWorld(WORLDS.find((w) => w.id === "W7")!, now);
      const w1 = await seedWorld(WORLDS.find((w) => w.id === "W1")!, now);
      const sib = await seedWorld(SIBLING_WORLD, now);

      // 取り消し: W7 の 500 の行を settled → settle_claim_refuted にし、訂正の記録を残す。
      const [refuted] = await db
        .select({ id: schema.x402L1Purchases.id })
        .from(schema.x402L1Purchases)
        .where(and(eq(schema.x402L1Purchases.endpointId, w7.delivered_then_paid500!), eq(schema.x402L1Purchases.httpStatusPaid, 500)));
      await db.update(schema.x402L1Purchases).set({ status: "settle_claim_refuted" }).where(eq(schema.x402L1Purchases.id, refuted!.id));
      await db.insert(schema.correctionLog).values({
        subjectType: "purchase",
        subjectId: refuted!.id,
        level: "l1",
        before: { status: "settled" },
        after: { status: "settle_claim_refuted" },
        reason: "p2 test",
      });
      // 払っていない試行（PAID_ATTEMPT_STATUSES の外）を、払った行より新しく入れる。購入 20 件・件数のどちらにも入らないこと
      // （2026-12-22 点検の指摘: 件数の式の status の絞り込みを確かめる）。払った試行の settle_failed も 1 件足す。
      const nonPaid = ["no_402", "no_eligible_accept", "budget_denied", "halted", "request_error", "in_flight", "over_cap"];
      const extra = [...nonPaid, "settle_failed"].map((status, i) => ({
        endpointId: w7.delivered_then_paid500!,
        status,
        attemptedAt: new Date(now.getTime() - (0.1 + i * 0.01) * 86_400_000),
        network: BASE,
        payTo: "0x" + "b".repeat(40),
        amountUnits: "10000",
        httpStatusPaid: status === "settle_failed" ? 402 : null,
      }));
      await db.insert(schema.x402L1Purchases).values(extra as never);

      const cases: Array<{ name: string; id: string; bodySaved: number; cardSaved: number; revoked: boolean }> = [
        { name: "購入なし（W1 base）", id: w1.base!, bodySaved: 1, cardSaved: 2, revoked: false },
        { name: "購入あり・取り消しあり（W7）", id: w7.delivered_then_paid500!, bodySaved: 2, cardSaved: 2, revoked: true },
        // 兄弟の購入も読むので分類は本体と別の集合。渡すのは出品の行だけ（−1）。
        { name: "兄弟の出品あり", id: sib.main!, bodySaved: 2, cardSaved: 1, revoked: false },
      ];

      for (const c of cases) {
        // ---- 本体 ----
        const rec = recordingDb(postgresRunner(client));
        __setDbForTests(rec.db);
        const data = await readRecordPageData(c.id);
        const bodyStatements = rec.log.length;
        __setDbForTests(null);
        assert.ok(data, c.name);
        const old = await oldPurchasesAndTotals(db, c.id, (await db.select().from(schema.x402Endpoints).where(eq(schema.x402Endpoints.id, c.id)))[0]!.declaredSchema);
        assert.deepEqual(data.detail.purchases, old.purchases, `${c.name}: 購入の行`);
        assert.deepEqual(data.detail.l1, old.l1, `${c.name}: 件数`);
        assert.equal(data.detail.purchases.some((p) => p.revokedAt !== null), c.revoked, `${c.name}: 取り消しの行`);
        if (c.revoked) {
          // W7: 払った試行は delivered・取り消し・settle_failed の 3 件だけ（払っていない 7 件は入らない）。
          assert.equal(data.detail.l1.attempts, 3, `${c.name}: 件数に払っていない試行が入っていない`);
          assert.equal(data.detail.purchases.length, 3, `${c.name}: 購入の行に払っていない試行が入っていない`);
        }
        assert.deepEqual(data.cardPrefetch.endpointHit, await getEndpointWithNetwork(c.id), `${c.name}: 出品の行`);
        assert.ok(!rec.log.some((q) => /FROM correction_log\s+WHERE subject_type/.test(q.sql)), `${c.name}: 取り消しの別の 1 本が無い`);
        // 前は 8 本（出品・probe・event・購入 20 件・取り消し・件数・分類・ホストの窓）。購入 0 件のときは取り消しの 1 本が無く 7 本。
        // 後はどちらも 6 本。
        assert.equal(bodyStatements, 6, `${c.name}: 本体の文の数（前は ${6 + c.bodySaved} 本）`);

        // ---- カード（前 = prefetch 無し、後 = 有り）----
        // 先に 1 回流して、プロセス内で覚える読み（返金の payTo など）を両方の回で同じ状態にする。
        await readRecordPageCheck(data.detail.endpoint.resourceUrl, {
          timeoutMs: 60_000,
          observatoryId: c.id,
          method: data.detail.endpoint.method ?? undefined,
        });
        decisionCache.clear();
        const before = recordingDb(postgresRunner(client));
        __setDbForTests(before.db);
        const cardOld = await readRecordPageCheck(data.detail.endpoint.resourceUrl, {
          timeoutMs: 60_000,
          observatoryId: c.id,
          method: data.detail.endpoint.method ?? undefined,
        });
        decisionCache.clear();
        const after = recordingDb(postgresRunner(client));
        __setDbForTests(after.db);
        const cardNew = await readRecordPageCheck(data.detail.endpoint.resourceUrl, {
          timeoutMs: 60_000,
          observatoryId: c.id,
          method: data.detail.endpoint.method ?? undefined,
          prefetch: data.cardPrefetch,
        });
        __setDbForTests(null);
        assert.ok(cardOld, `${c.name}: カードの答えがある`);
        assert.deepEqual(stripVolatile(cardNew), stripVolatile(cardOld), `${c.name}: カードの答え`);
        assert.equal(after.log.length, before.log.length - c.cardSaved, `${c.name}: カードの文の数（前 ${before.log.length}）`);
      }
    } finally {
      __setDbForTests(null);
      __setCheckSellerCacheForTests(null);
      await client.unsafe(`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, correction_log, x402_resource_aliases`);
      await client.end();
    }
  });
}
