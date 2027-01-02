// ============================================================
// 2026-08-24 監査: 有料の試行が続けて決済に至らない出品は、しばらく買わない（予算の無駄撃ちを止める）。
// 1〜2 回では外さない（正直な売り手も一時的に落ちる）。永久には外さない（2027-01-02: 一番新しい試行から 30 日）。
// 本物の候補 SQL（l1TargetsSqlBuilders）と、/sellers の頁が読む同じ式を、同じ行に当てる。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("l1 griefing cooldown (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  // TRUNCATE より前に、接続先が本番（Neon）でないことを機械で確かめる（2026-09-04 監査 D・P2）。
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  // 新しい順の [status, 何日前]。窓（6 日・settled 3 件以上で 30 日）に掛からない形だけを置く。
  type Row = [status: string, daysAgo: number];
  const CASES: { name: string; rows: Row[]; picked: boolean }[] = [
    { name: "履歴が無い", rows: [], picked: true },
    { name: "失敗 1 件", rows: [["settle_failed", 8]], picked: true },
    { name: "失敗 2 件", rows: [["settle_failed", 8], ["settle_failed", 9]], picked: true },
    { name: "失敗 3 件", rows: [["settle_failed", 8], ["settle_claim_refuted", 9], ["request_error", 10]], picked: false },
    { name: "失敗 3 件の前に決済", rows: [["settle_failed", 8], ["settle_failed", 9], ["settle_failed", 10], ["settled", 11]], picked: false },
    { name: "3 件の中に決済", rows: [["settle_failed", 8], ["settled", 9], ["settle_failed", 10]], picked: true },
    // 未照合の決済の主張も「決済しようとした」の証拠。
    { name: "3 件の中に決済の主張", rows: [["settle_failed", 8], ["settle_claimed", 9], ["settle_failed", 10]], picked: true },
    { name: "一番新しい失敗が 29 日前", rows: [["settle_failed", 29], ["settle_failed", 40], ["settle_failed", 50]], picked: false },
    { name: "一番新しい失敗が 31 日前", rows: [["settle_failed", 31], ["settle_failed", 32], ["settle_failed", 33]], picked: true },
    { name: "31 日前に戻った後の 1 件がまた失敗", rows: [["settle_failed", 8], ["settle_failed", 39], ["settle_failed", 40], ["settle_failed", 41]], picked: false },
    // 支払いを伴わない行は冷却に数えない。
    { name: "間に 402 でない行", rows: [["no_402", 8], ["settle_failed", 31], ["settle_failed", 32], ["settle_failed", 33]], picked: true },
  ];

  test("冷却: 本物の候補 SQL と頁の式が、どの場合も同じ答えを出す", async () => {
    const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
    const { cooldownNewestSql } = await import("@/lib/observatory/l1-cooldown");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rowsOf = <T,>(raw: unknown): T[] => (Array.isArray(raw) ? raw : ((raw as { rows?: T[] }).rows ?? [])) as T[];
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, settlements, settlement_daily, decision_lookup_callers`);

    const idOf = new Map<string, string>();
    for (const [i, c] of CASES.entries()) {
      const key = `cool${i}.example/a`;
      const [ep] = rowsOf<{ id: string }>(await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, raw_accepts, status, source, first_seen_at)
        VALUES (${key}, ${`https://${key}`}, 'GET', 'eip155:8453', ${"0x" + String(i + 1).padStart(40, "a")}, '1000',
                ${JSON.stringify([{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x" + String(i + 1).padStart(40, "a"), amount: "1000" }])}::jsonb,
                'active', 'cdp_bazaar', now() - interval '90 days')
        RETURNING id::text AS id`));
      idOf.set(c.name, ep!.id);
      await db.execute(sql`INSERT INTO x402_l0_probes (endpoint_id, method, verdict, probed_at) VALUES (${ep!.id}, 'GET', 'pass', now() - interval '1 day')`);
      for (const [status, daysAgo] of c.rows) {
        await db.execute(sql`INSERT INTO x402_l1_purchases (endpoint_id, network, status, attempted_at)
          VALUES (${ep!.id}, 'eip155:8453', ${status}, now() - make_interval(days => ${daysAgo}::int))`);
      }
    }

    const ctx = { limit: 100, laneExclusions: [], firstPurchasesSelectable: true, censusFirstSelectable: true };
    // 主候補の 2 つの形（重い判定を遅らせる形と、1 文の形）。
    const lazy = l1TargetsSqlBuilders(ctx).targetsSql(false);
    const flat = l1TargetsSqlBuilders({ ...ctx, primaryLazyWalk: false }).targetsSql(false);
    for (const [form, query] of [["遅らせる形", lazy], ["1 文の形", flat]] as const) {
      const picked = new Set(rowsOf<{ id: string }>(await db.execute(query)).map((r) => String(r.id)));
      for (const c of CASES) assert.equal(picked.has(idOf.get(c.name)!), c.picked, `${form}: ${c.name}`);
    }
    for (const c of CASES) {
      for (const publicOnly of [false, true]) {
        const [r] = rowsOf<{ cooling: boolean }>(await db.execute(sql`SELECT ${cooldownNewestSql(sql`${idOf.get(c.name)!}::uuid`, { publicOnly })} IS NOT NULL AS cooling`));
        assert.equal(r!.cooling, !c.picked, `publicOnly ${publicOnly}: ${c.name}`);
      }
    }
  });
}
