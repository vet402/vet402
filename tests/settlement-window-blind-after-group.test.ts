// ============================================================
// 2026-12-08: GET /api/v1/check の初回が 20〜30 秒（504）になった原因の再発止め。
//
// loadSellerFacts → getSettlementWindowData の 1 本が、30 日の settlements の行ごとに盲検の財布の
// NOT EXISTS（lower() と LIKE）を当てていた。本番で 120 万行の売り手は 18.5 秒、260 万行の売り手は 30 秒超。
// 盲検の判定は payer_id だけで決まるので、(payer_id, wash_flag) で畳んだ後の行にだけ当てる。
// ここでは SQL の形だけを固定する（DB に繋がない）。答えが同じことは tests/demand-shape.pg.test.ts が実 Postgres で見る。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";

async function renderWindowSql(): Promise<string[]> {
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const { __setDbForTests } = await import("@/lib/db/client");
  const { getSettlementWindowData } = await import("@/lib/settlements/census");
  const dialect = new PgDialect();
  const seen: string[] = [];
  __setDbForTests({
    execute: async (query: Parameters<typeof dialect.sqlToQuery>[0]) => {
      seen.push(dialect.sqlToQuery(query).sql);
      return { rows: [{ raw: 0, real: 0, test: 0, measurement: 0, payers: 0, demand_payers: [] }] };
    },
  });
  try {
    await getSettlementWindowData({ endpointId: "00000000-0000-4000-8000-00000000c001" }, 30);
  } finally {
    __setDbForTests(null);
  }
  return seen;
}

/** text の中で、needle を含む最も内側の ( ... ) を返す。 */
function innermostParenAround(text: string, needle: string): string {
  const at = text.indexOf(needle);
  assert.ok(at >= 0, `${needle} が SQL に無い`);
  let depth = 0;
  let open = -1;
  for (let i = at; i >= 0; i--) {
    if (text[i] === ")") depth++;
    else if (text[i] === "(") {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  assert.ok(open >= 0, `${needle} を囲む括弧が無い`);
  depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") {
      depth--;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  throw new Error("括弧が閉じていない");
}

test("settlement の 30 日窓: settlements を読む副問い合わせの中で、行ごとに盲検の財布を引かない", async () => {
  const sqls = await renderWindowSql();
  assert.ok(sqls.length >= 1, "問い合わせが 1 本も出ていない");
  for (const text of sqls) {
    const rowScan = innermostParenAround(text, "FROM settlements");
    assert.ok(
      !rowScan.includes("x402_l1_purchases"),
      "settlements の行を読む所に盲検の NOT EXISTS がある（行数×盲検の財布の数だけ回る）",
    );
  }
});

test("settlement の 30 日窓: 盲検の財布は (payer_id, wash_flag) で畳んだ行に当てる", async () => {
  const sqls = await renderWindowSql();
  for (const text of sqls) {
    const groupAt = text.indexOf("GROUP BY payer_id, wash_flag");
    const blindAt = text.indexOf("x402_l1_purchases");
    assert.ok(groupAt >= 0, "(payer_id, wash_flag) で畳んでいない");
    assert.ok(blindAt > groupAt, "盲検の判定が畳む前にある");
  }
});
