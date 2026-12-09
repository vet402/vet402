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
    assert.equal(f.l2_schema, "not_checked", "結果の本文に宣言の answer が無い（取りに行った結果だけで BLOCK にしない・監査 4 回目）");
    assert.deepEqual((f.l2 as Record<string, unknown>).missing, ["answer"]);
  });

  test("数え方: 発効より後の fetchedAt で hasContent=false の delivered は数えない。印の鍵が無い行（配備前の古いコード）と発効より前の行は今までどおり数える（監査 6 回目）", async () => {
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
    assert.equal(got.get(afterNoFlag), true, "鍵の無い行は古いコードの行。2026-12-08.2 で読む（売り手の落ち度なしに届いたから外さない）");
    assert.equal(got.get(afterFlag), true);
    assert.equal(got.get(afterFalse), false);
  });

  const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  /** vet402 に落ち度が無いと示せる 202 の行（売り手の側の候補になりうる）を、時刻を指定して入れる。 */
  async function buyAt(db: Awaited<ReturnType<typeof setup>>["db"], endpointId: string, o: { attemptedAt: Date; meta: Record<string, unknown>; blindUntil?: Date | null; tx: string }) {
    const schema = await import("@/lib/db/schema");
    const [row] = await db
      .insert(schema.x402L1Purchases)
      .values({
        endpointId,
        status: "settled",
        httpStatusPaid: 202,
        payloadNonEmpty: true,
        l2Schema: "not_checked",
        txHash: o.tx,
        attemptedAt: o.attemptedAt,
        network: "eip155:8453",
        spentUnits: "1000",
        amountUnits: "1000",
        payTo: `0x${"1".repeat(40)}`,
        asset: BASE_USDC,
        payer: `0x${"b".repeat(40)}`,
        rawResponseMeta: { requestBody: "none", requestQuery: "empty", ...o.meta },
        ...(o.blindUntil !== undefined ? { blindUntil: o.blindUntil } : {}),
      })
      .returning();
    return row!.id;
  }

  /**
   * 3 つの読み手（fetchL1WindowPurchaseRows・/sellers の reader.ts・一括の読みの feed join）と述語そのものが、行ごとに付ける印。
   * 値は `asyncFinal@asyncFinalAt`（印なしは null）。窓の外の行は窓の読み手に出ない（undefined）。
   */
  async function marksByReader(db: Awaited<ReturnType<typeof setup>>["db"], endpointId: string) {
    const { sql } = await import("drizzle-orm");
    const { fetchL1WindowPurchaseRows, l1WindowPurchasesFeedJoinSql } = await import("@/lib/decision/l1-window-purchases");
    const { sellerRowColumnsSql, toRowFacts } = await import("@/lib/sellers/reader");
    const { asyncMetaFinalFailureSql } = await import("@/lib/observatory/delivery");
    const idByTx = new Map(rowsOf(await db.execute(sql`SELECT id::text AS id, tx_hash FROM x402_l1_purchases`)).map((r) => [String(r.tx_hash), String(r.id)]));
    const markOf = (m: unknown): string | null => {
      const o = m && typeof m === "object" ? (m as Record<string, unknown>) : null;
      if (!o || (o.asyncFinal === undefined && o.asyncFinalAt === undefined)) return null;
      return `${String(o.asyncFinal)}@${String(o.asyncFinalAt)}`;
    };
    const window = new Map<string, string | null>();
    for (const r of await fetchL1WindowPurchaseRows(db, endpointId)) window.set(idByTx.get(String(r.tx_hash))!, markOf(r.request_meta));
    const feedReq = new Map<string, string | null>();
    const feedMin = new Map<string, string | null>();
    for (const r of rowsOf(await db.execute(l1WindowPurchasesFeedJoinSql(sql`SELECT id FROM x402_endpoints`)))) {
      const id = idByTx.get(String(r.tx_hash))!;
      feedReq.set(id, markOf(r.request_meta));
      feedMin.set(id, markOf(r.meta_min));
    }
    const sellers = new Map<string, string | null>();
    const raw = await db.execute(sql`SELECT ${sellerRowColumnsSql}, pu.id::text AS row_id FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id`);
    for (const r of rowsOf(raw)) sellers.set(String(r.row_id), markOf(toRowFacts(r).meta));
    const pred = new Map<string, boolean>();
    for (const r of rowsOf(await db.execute(sql`SELECT id::text AS id, (${sql.raw(asyncMetaFinalFailureSql())}) AS m FROM x402_l1_purchases`))) pred.set(String(r.id), r.m === true);
    return { window, feedReq, feedMin, sellers, pred };
  }

  test("監査 2 回目: 印は failed か、pending を見た後に別の時刻で 404 が 2 回続いた gone で、発効以後に買った・盲検でない行だけ。3 つの読み手が同じ印を付ける", async () => {
    const { db, endpointId } = await setup();
    const { ASYNC_RESULT_CONTENT_RULES_ROW } = await import("@/lib/decision/rules-version");
    const eff = Date.parse(ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc);
    const H = 3_600_000;
    // 発効以後で、30 日の窓の中の時刻（今が発効の直後でも発効より前にならない）
    const recent = (k: number) => new Date(Math.max(eff + k * 60_000, Date.now() - 3 * H + k * 60_000));
    let seq = 100;
    const tx = () => `0x${(++seq).toString(16).padStart(64, "0")}`;
    const ar = (fetched: Date, o: Record<string, unknown>) => ({
      asyncResult: { fetchedAt: fetched.toISOString(), firstFetchedAt: fetched.toISOString(), delivered: false, hasContent: false, attempts: 3, final: true, ...(o.outcome === "failed" ? { failedRule: 2 } : {}), ...o },
    });
    /** pending を見た後に、6 時間あけて 404 が 2 回（数える形）。 */
    const confirmedGone = (bought: Date) => {
      const second = new Date(bought.getTime() + 2 * 24 * H);
      return ar(second, { outcome: "gone", sawPending: true, goneStreak: 2, goneFirstAt: new Date(second.getTime() - 6 * H).toISOString() });
    };
    const failedAt = (bought: Date) => ar(new Date(bought.getTime() + 2 * 24 * H), { outcome: "failed", sawPending: true, goneStreak: 0, goneFirstAt: null });
    const b = Array.from({ length: 20 }, (_, i) => recent(i + 1));
    const ids = {
      // 数える
      failed: await buyAt(db, endpointId, { attemptedAt: b[0]!, meta: failedAt(b[0]!), tx: tx() }),
      goneConfirmed: await buyAt(db, endpointId, { attemptedAt: b[1]!, meta: confirmedGone(b[1]!), tx: tx() }),
      // 数えない: pending を見ずに 404 が 1 回 / 2 回
      gone1NoPending: await buyAt(db, endpointId, { attemptedAt: b[2]!, meta: ar(b[2]!, { outcome: "gone", sawPending: false, goneStreak: 1, goneFirstAt: b[2]!.toISOString() }), tx: tx() }),
      gone2NoPending: await buyAt(db, endpointId, {
        attemptedAt: b[3]!,
        meta: ar(new Date(b[3]!.getTime() + 6 * H), { outcome: "gone", sawPending: false, goneStreak: 2, goneFirstAt: b[3]!.toISOString() }),
        tx: tx(),
      }),
      // 数えない: pending の後の 404 が 1 回だけ（回数切れで final）・同じ時刻の 2 回
      gone1AfterPending: await buyAt(db, endpointId, { attemptedAt: b[4]!, meta: ar(b[4]!, { outcome: "gone", sawPending: true, goneStreak: 1, goneFirstAt: b[4]!.toISOString(), attempts: 6 }), tx: tx() }),
      goneSameInstant: await buyAt(db, endpointId, { attemptedAt: b[5]!, meta: ar(b[5]!, { outcome: "gone", sawPending: true, goneStreak: 2, goneFirstAt: b[5]!.toISOString() }), tx: tx() }),
      // 数えない: 前の取りに行き方（2026-12-08.2）が書いた、材料の無い gone
      legacyGone: await buyAt(db, endpointId, { attemptedAt: b[6]!, meta: { asyncResult: { fetchedAt: b[6]!.toISOString(), outcome: "gone", final: true, delivered: false } }, tx: tx() }),
      // 数えない: 取りに行ったのが遅い（買ってから 5 日後の最初の GET が 404・pending を見ていない）
      lateFetch: await buyAt(db, endpointId, {
        attemptedAt: b[7]!,
        meta: ar(new Date(b[7]!.getTime() + 5 * 24 * H), { outcome: "gone", sawPending: false, goneStreak: 1, goneFirstAt: new Date(b[7]!.getTime() + 5 * 24 * H).toISOString(), attempts: 1 }),
        tx: tx(),
      }),
      // 数えない: 盲検（期間が終わった行も）
      blindFailed: await buyAt(db, endpointId, { attemptedAt: b[8]!, meta: failedAt(b[8]!), blindUntil: new Date(Date.now() - 60_000), tx: tx() }),
      blindGone: await buyAt(db, endpointId, { attemptedAt: b[9]!, meta: confirmedGone(b[9]!), blindUntil: new Date(Date.now() - 60_000), tx: tx() }),
      // 数えない: 追いかけられなかった・途中で止まった
      notFollowed: await buyAt(db, endpointId, { attemptedAt: b[10]!, meta: { bodyHead: '{"status":"queued"}' }, tx: tx() }),
      refused: await buyAt(db, endpointId, { attemptedAt: b[11]!, meta: ar(b[11]!, { outcome: "refused" }), tx: tx() }),
      // 数えない: 配備の前に古い分類で付いた failed（failedRule が無い・監査 5 回目）
      legacyFailed: await buyAt(db, endpointId, { attemptedAt: b[19]!, meta: ar(new Date(b[19]!.getTime() + 2 * 24 * H), { outcome: "failed", sawPending: true, failedRule: null }), tx: tx() }),
      midway: await buyAt(db, endpointId, { attemptedAt: b[12]!, meta: ar(b[12]!, { outcome: "failed", final: false }), tx: tx() }),
      exhausted: await buyAt(db, endpointId, { attemptedAt: b[13]!, meta: ar(b[13]!, { outcome: "unreachable", attempts: 6 }), tx: tx() }),
      pendingFinal: await buyAt(db, endpointId, { attemptedAt: b[14]!, meta: ar(b[14]!, { outcome: "pending", attempts: 6, sawPending: true }), tx: tx() }),
      // 数えない: 発効より前に買った行（取りに行ったのは発効の後でも）。窓の外に出たら窓の読み手には出ない
      boughtBeforeFailed: await buyAt(db, endpointId, { attemptedAt: new Date(eff - 60_000), meta: ar(new Date(Math.max(eff + H, Date.now())), { outcome: "failed" }), tx: tx() }),
      boughtBeforeGone: await buyAt(db, endpointId, { attemptedAt: new Date(eff - 2 * H), meta: confirmedGone(new Date(eff + H)), tx: tx() }),
    };
    const got = await marksByReader(db, endpointId);
    const expectMark = (id: string, outcome: string) => {
      const row = got.sellers.get(id);
      assert.ok(row && row.startsWith(`${outcome}@`), `${outcome}: ${row}`);
    };
    expectMark(ids.failed, "failed");
    // 証明の監査（2026-12-09）: gone は数えない。pending の後に 404 が 2 回でも印なし。
    const notCounted = [
      "goneConfirmed", "gone1NoPending", "gone2NoPending", "gone1AfterPending", "goneSameInstant", "legacyGone", "lateFetch", "blindFailed", "blindGone",
      "notFollowed", "refused", "legacyFailed", "midway", "exhausted", "pendingFinal", "boughtBeforeFailed", "boughtBeforeGone",
    ] as const;
    for (const k of notCounted) {
      assert.equal(got.pred.get(ids[k]), false, `${k}: 述語が数えない`);
      assert.equal(got.sellers.get(ids[k]), null, `${k}: /sellers の読み手に印が無い`);
    }
    // 3 つの読み手（feed join は request_meta と meta_min の 2 か所）と述語が、全部の行で同じ印を付ける
    for (const id of Object.values(ids)) {
      const s = got.sellers.get(id);
      assert.equal(got.pred.get(id), s !== null, `述語と /sellers の読み手: ${id}`);
      if (got.window.has(id) || got.feedReq.has(id)) {
        assert.equal(got.window.get(id), s, `fetchL1WindowPurchaseRows と /sellers の読み手: ${id}`);
        assert.equal(got.feedReq.get(id), s, `feed join（request_meta）と /sellers の読み手: ${id}`);
        assert.equal(got.feedMin.get(id), s, `feed join（meta_min）と /sellers の読み手: ${id}`);
      }
    }
    // 前提: 窓の中の行は 3 つの読み手の全部に出る（照合が空回りしない）
    for (const k of ["failed", "goneConfirmed", "gone1NoPending", "lateFetch", "blindFailed"] as const) {
      assert.ok(got.window.has(ids[k]) && got.feedReq.has(ids[k]), `前提: ${k} は窓の読み手に出る`);
    }
    // 印の時刻は vet402 が final を確かめた fetchedAt（買った日ではない）
    const fetchedOf = (id: string) => got.sellers.get(id)!.split("@")[1]!;
    assert.notEqual(fetchedOf(ids.failed).slice(0, 10), b[0]!.toISOString().slice(0, 10));

    // readSellerFailureDays の戻り値: 印のある 2 行の、確かめた日（fetchedAt の UTC 日）だけ
    const { readSellerFailureDays } = await import("@/lib/sellers/reader");
    const days = await readSellerFailureDays(db, [endpointId]);
    assert.deepEqual(
      [...(days.get(endpointId) ?? [])].sort(),
      [fetchedOf(ids.failed).slice(0, 10)],
    );
  });

  test("監査 2 回目: 本物の取りに行きで、pending の後に別の時刻で 404 が 2 回続いた行だけ印が付く。pending を見ない 404 は 1 回で final・印なし", async () => {
    const { db, sql, buy202 } = await setup();
    await db.execute(sql`INSERT INTO runtime_flags (name, enabled, reason) VALUES ('l1_async_result_follow', true, 'test')`);
    const watched = await buy202({ meta: { requestBody: "none", requestQuery: "empty", bodyHead: '{"status":"queued","poll_url":"/jobs/watched"}' } });
    const cold = await buy202({ meta: { requestBody: "none", requestQuery: "empty", bodyHead: '{"status":"queued","poll_url":"/jobs/cold"}' } });
    const { runAsyncResultFollow } = await import("@/lib/observatory/async-result-follow");
    const { asyncMetaFinalFailureSql } = await import("@/lib/observatory/delivery");
    const t0 = Date.now();
    let round = 0;
    const answer = (url: string) => {
      if (url.endsWith("/jobs/cold")) return new Response('{"error":"not found"}', { status: 404, headers: { "content-type": "application/json" } });
      if (round === 0) return new Response('{"status":"processing"}', { status: 202, headers: { "content-type": "application/json" } });
      return new Response('{"error":"not found"}', { status: 404, headers: { "content-type": "application/json" } });
    };
    const state = async () =>
      new Map(
        rowsOf(
          await db.execute(sql`SELECT id::text AS id, raw_response_meta->'asyncResult' AS ar, (${sql.raw(asyncMetaFinalFailureSql())}) AS m FROM x402_l1_purchases`),
        ).map((r) => [String(r.id), { ar: r.ar as Record<string, unknown>, m: r.m === true }]),
      );
    for (round = 0; round < 4; round++) {
      const at = new Date(t0 + round * 7 * 3_600_000);
      await runAsyncResultFollow({ resolve: async () => [{ address: "93.184.216.34", family: 4 }], fetchImpl: async (url) => answer(url), now: () => at });
      const st = await state();
      if (round === 0) {
        assert.equal(st.get(cold)!.ar.final, true, "pending を見ない 404 は 1 回で final");
        assert.equal(st.get(cold)!.m, false, "pending を見ない 404 は数えない");
        assert.equal(st.get(watched)!.ar.outcome, "pending");
      }
      if (round === 1) {
        assert.equal(st.get(watched)!.ar.final, false, "pending の後の 1 回目の 404 では止めない");
        assert.equal(st.get(watched)!.m, false);
      }
      if (round === 2) {
        assert.equal(st.get(watched)!.ar.final, true);
        assert.equal(st.get(watched)!.m, false, "証明の監査（2026-12-09）: pending の後に 404 が 2 回でも数えない");
      }
    }
    const st = await state();
    assert.equal(st.get(watched)!.ar.attempts, 3, "final の後は取りに行かない");
    assert.equal(st.get(cold)!.ar.attempts, 1);
    assert.equal(st.get(cold)!.m, false);
  });

  test("監査 2 回目 R8: 盲検の期間（blind_until が未来）の行は取りに行かない。期間が過ぎた行は取りに行く（ブラウザの UA）", async () => {
    const { db, sql, buy202 } = await setup();
    await db.execute(sql`INSERT INTO runtime_flags (name, enabled, reason) VALUES ('l1_async_result_follow', true, 'test')`);
    const future = await buy202({ meta: { bodyHead: '{"status":"queued","poll_url":"/jobs/future"}' }, blindUntil: new Date(Date.now() + 24 * 3_600_000) });
    const past = await buy202({ meta: { bodyHead: '{"status":"queued","poll_url":"/jobs/past"}' }, blindUntil: new Date(Date.now() - 60_000) });
    const { runAsyncResultFollow, ASYNC_FOLLOW_BLIND_UA } = await import("@/lib/observatory/async-result-follow");
    const seen: { url: string; ua: string | null }[] = [];
    const s = await runAsyncResultFollow({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async (url, init) => {
        seen.push({ url, ua: new Headers(init?.headers).get("user-agent") });
        return new Response('{"status":"processing"}', { status: 202, headers: { "content-type": "application/json" } });
      },
    });
    assert.equal(s.candidates, 1, "盲検の期間の行は候補に入らない");
    assert.deepEqual(seen.map((x) => x.url.replace(/^https:\/\/[^/]+/, "")), ["/jobs/past"]);
    assert.equal(seen[0]!.ua, ASYNC_FOLLOW_BLIND_UA);
    const got = new Map(rowsOf(await db.execute(sql`SELECT id::text AS id, raw_response_meta->'asyncResult' AS ar FROM x402_l1_purchases`)).map((r) => [String(r.id), r.ar]));
    assert.equal(got.get(future) ?? null, null, "盲検の期間の行には何も書かない");
    assert.equal((got.get(past) as Record<string, unknown>).outcome, "pending");
  });
}
