// ============================================================
// 規則 2026-12-09.1（202 の結果）の DB 試験。
//   - 取りに行く処理を本物の DB で回す: `{"status":"done"}` だけの答えは届いたに数えず、中身のある答えは数え、
//     結果の本文に当てた L2 を行の l2_schema と raw_response_meta.l2 に書く
//   - 発効より後の fetchedAt で hasContent の無い delivered（古い取りに行き方で書いた行）は数えない。発効より前の行は変えない
//   - オーナー決定 12/09: 追いかけて final の failed・gone と確かめた印（request_meta.asyncFinal）は、盲検でない・final・
//     発効より後の行だけに付く。追いかけられなかった行・途中で止まった行・盲検の行には付かない
// Run: TEST_DATABASE_URL=postgres://localhost/fb_x npx tsx --test --test-concurrency=1 --test-force-exit tests/async-result-1209.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("async result 2026-12-09.1 pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const HOST = "jobs-1209.example-seller.com";
  const DECLARED = { properties: { output: { properties: { example: { type: "object", required: ["answer"], properties: { answer: { type: "string" } } } } } } };

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases, runtime_flags`);
    const [e] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: `${HOST}/v1/tool`,
        resourceUrl: `https://${HOST}/v1/tool`,
        network: "eip155:8453",
        method: "GET",
        payTo: `0x${"1".repeat(40)}`,
        status: "active",
        declaredSchema: DECLARED,
      })
      .returning();
    let seq = 0;
    const buy202 = async (o: { meta: Record<string, unknown>; blindUntil?: Date | null; minutesAgo?: number }) => {
      const [row] = await db
        .insert(schema.x402L1Purchases)
        .values({
          endpointId: e!.id,
          status: "settled",
          httpStatusPaid: 202,
          payloadNonEmpty: true,
          l2Schema: "not_checked",
          txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
          attemptedAt: new Date(Date.now() - (o.minutesAgo ?? 60) * 60_000),
          network: "eip155:8453",
          spentUnits: "1000",
          amountUnits: "1000",
          payer: `0x${"b".repeat(40)}`,
          rawResponseMeta: o.meta,
          ...(o.blindUntil !== undefined ? { blindUntil: o.blindUntil } : {}),
        })
        .returning();
      return row!.id;
    };
    return { db, sql, endpointId: e!.id, buy202 };
  }

  const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];

  test("取りに行く処理: 完了の語だけの答えは届いたに数えず、中身のある答えは数え、結果の本文の L2 を行に書く", async () => {
    const { db, sql, buy202 } = await setup();
    await db.execute(sql`INSERT INTO runtime_flags (name, enabled, reason) VALUES ('l1_async_result_follow', true, 'test')`);
    const empty = await buy202({ meta: { bodyHead: '{"status":"queued","poll_url":"/jobs/empty"}' } });
    const full = await buy202({ meta: { bodyHead: '{"status":"queued","poll_url":"/jobs/full"}' } });
    const { runAsyncResultFollow } = await import("@/lib/observatory/async-result-follow");
    const s = await runAsyncResultFollow({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async (url) =>
        new Response(url.endsWith("/jobs/empty") ? '{"status":"done"}' : '{"status":"done","other":1}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(s.fetched, 2);
    const { asyncResultDeliveredPredicate } = await import("@/lib/observatory/delivery");
    const got = rowsOf(
      await db.execute(sql`
        SELECT id::text AS id, l2_schema, raw_response_meta->'l2' AS l2, raw_response_meta->'asyncResult' AS ar,
               (${sql.raw(asyncResultDeliveredPredicate())}) AS delivered
        FROM x402_l1_purchases`),
    );
    const byId = new Map(got.map((r) => [r.id, r]));
    const e = byId.get(empty)!;
    assert.equal(e.delivered, false, "{\"status\":\"done\"} だけは届いていない");
    assert.equal((e.ar as Record<string, unknown>).outcome, "unknown");
    assert.equal((e.ar as Record<string, unknown>).hasContent, false);
    assert.equal(e.l2_schema, "not_checked", "届いていない行の L2 は書かない");
    const f = byId.get(full)!;
    assert.equal(f.delivered, true);
    assert.equal(f.l2_schema, "mismatch", "結果の本文に宣言の answer が無い");
    assert.deepEqual((f.l2 as Record<string, unknown>).missing, ["answer"]);
  });

  test("数え方: 発効より後の fetchedAt で hasContent の無い delivered は数えない。発効より前の行は今までどおり数える", async () => {
    const { db, sql, buy202 } = await setup();
    const { ASYNC_RESULT_CONTENT_RULES_ROW } = await import("@/lib/decision/rules-version");
    const eff = Date.parse(ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc);
    const meta = (at: number, extra: Record<string, unknown> = {}) => ({
      asyncResult: { fetchedAt: new Date(at).toISOString(), outcome: "delivered", delivered: true, final: true, ...extra },
    });
    const before = await buy202({ meta: meta(eff - 60_000) });
    const afterNoFlag = await buy202({ meta: meta(eff + 60_000) });
    const afterFlag = await buy202({ meta: meta(eff + 60_000, { hasContent: true }) });
    const afterFalse = await buy202({ meta: meta(eff + 60_000, { hasContent: false }) });
    const { asyncResultDeliveredPredicate } = await import("@/lib/observatory/delivery");
    const got = new Map(
      rowsOf(await db.execute(sql`SELECT id::text AS id, (${sql.raw(asyncResultDeliveredPredicate())}) AS d FROM x402_l1_purchases`)).map((r) => [r.id, r.d]),
    );
    assert.equal(got.get(before), true);
    assert.equal(got.get(afterNoFlag), false);
    assert.equal(got.get(afterFlag), true);
    assert.equal(got.get(afterFalse), false);
  });

  test("決定 12/09: final の failed・gone の印は、盲検でない・final・発効より後の行だけ。追いかけられなかった・途中で止まった・盲検は付かない", async () => {
    const { buy202, db, endpointId } = await setup();
    const { ASYNC_RESULT_CONTENT_RULES_ROW } = await import("@/lib/decision/rules-version");
    const eff = Date.parse(ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc);
    const at = new Date(Math.max(eff + 60_000, Date.now() - 30 * 60_000)).toISOString();
    const ar = (o: Record<string, unknown>) => ({ asyncResult: { fetchedAt: at, delivered: false, hasContent: false, attempts: 1, ...o } });
    const ids = {
      failed: await buy202({ meta: ar({ outcome: "failed", final: true }), minutesAgo: 70 }),
      gone: await buy202({ meta: ar({ outcome: "gone", final: true }), minutesAgo: 69 }),
      // 追いかけられなかった: 印が無い・行き先が規則に合わず GET していない
      notFollowed: await buy202({ meta: { bodyHead: '{"status":"queued"}' }, minutesAgo: 68 }),
      refused: await buy202({ meta: ar({ outcome: "refused", final: true }), minutesAgo: 67 }),
      // 途中で止まった: final でない、または回数切れで final の答えが失敗でない
      midway: await buy202({ meta: ar({ outcome: "failed", final: false }), minutesAgo: 66 }),
      exhausted: await buy202({ meta: ar({ outcome: "unreachable", final: true, attempts: 6 }), minutesAgo: 65 }),
      pendingFinal: await buy202({ meta: ar({ outcome: "pending", final: true, attempts: 6 }), minutesAgo: 64 }),
      // 盲検（期間が終わって公開になった行も数えない）
      blind: await buy202({ meta: ar({ outcome: "failed", final: true }), blindUntil: new Date(Date.now() - 60_000), minutesAgo: 63 }),
      // 発効より前に取りに行った行
      beforeEff: await buy202({ meta: { asyncResult: { fetchedAt: new Date(eff - 60_000).toISOString(), outcome: "gone", final: true, delivered: false } }, minutesAgo: 62 }),
    };
    const { fetchL1WindowPurchaseRows } = await import("@/lib/decision/l1-window-purchases");
    const rows = await fetchL1WindowPurchaseRows(db, endpointId);
    const { sql } = await import("drizzle-orm");
    const idByTx = new Map(rowsOf(await db.execute(sql`SELECT id::text AS id, tx_hash FROM x402_l1_purchases`)).map((r) => [r.tx_hash, r.id]));
    const finalOf = new Map(rows.map((r) => [idByTx.get(r.tx_hash), (r.request_meta as Record<string, unknown> | null)?.asyncFinal ?? null]));
    assert.equal(finalOf.get(ids.failed), "failed");
    assert.equal(finalOf.get(ids.gone), "gone");
    for (const k of ["notFollowed", "refused", "midway", "exhausted", "pendingFinal", "blind", "beforeEff"] as const) {
      assert.ok(finalOf.has(ids[k]), `前提: ${k} の行は窓の読みに入る`);
      assert.equal(finalOf.get(ids[k]), null, `${k} には印が付かない`);
    }
    // /sellers の読み手（reader.ts の META_MIN）も同じ印
    const { readSellerFailureDays } = await import("@/lib/sellers/reader");
    await readSellerFailureDays(db, [endpointId]);
  });
}
