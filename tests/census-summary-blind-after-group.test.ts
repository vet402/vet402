// ============================================================
// 2026-12-24: GET /api/v1/census/summary が約 30 秒で 504 になった原因の再発止め。
//
// getCensusSummary の union / oldestPerChain が settlements の行ごとに盲検の財布の
// NOT EXISTS を当てていた。getSettlementWindowData と同様、先に畳んでから当てる。
// ここでは SQL の形だけを固定する（DB に繋がない）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";

async function renderCensusSqls(): Promise<string[]> {
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const { __setDbForTests } = await import("@/lib/db/client");
  const { getCensusSummary } = await import("@/lib/settlements/census");
  const dialect = new PgDialect();
  const seen: string[] = [];
  __setDbForTests({
    execute: async (query: Parameters<typeof dialect.sqlToQuery>[0]) => {
      seen.push(dialect.sqlToQuery(query).sql);
      if (seen.length === 1) {
        return {
          rows: [
            {
              raw: 0,
              real: 0,
              self_deal: 0,
              circular: 0,
              test: 0,
              measurement: 0,
              confirmed: 0,
              probable: 0,
              unmatched: 0,
              payers_raw: 0,
              payers_real: 0,
              payees_real: 0,
              endpoints_real: 0,
              src_l1: 0,
              src_api: 0,
              src_chain: 0,
            },
          ],
        };
      }
      return { rows: [{ today: "2026-12-24", chain: "eip155:8453", oldest: "2026-12-01" }] };
    },
  });
  try {
    await getCensusSummary(null, "7d");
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

test("census union: settlements を読む副問い合わせの中で、行ごとに盲検の財布を引かない", async () => {
  const sqls = await renderCensusSqls();
  const unionSql = sqls.find((s) => s.includes("payers_raw")) ?? sqls[0];
  assert.ok(unionSql, "union の問い合わせが無い");
  const rowScan = innermostParenAround(unionSql, "FROM settlements");
  assert.ok(
    !rowScan.includes("x402_l1_purchases"),
    "settlements の行を読む所に盲検の NOT EXISTS がある（行数×盲検の財布の数だけ回る）",
  );
});

test("census union: 盲検の財布は (payer_id, payee_id, endpoint_id, wash_flag, source, attribution) で畳んだ行に当てる", async () => {
  const sqls = await renderCensusSqls();
  const unionSql = sqls.find((s) => s.includes("payers_raw")) ?? sqls[0];
  const groupNeedle = "GROUP BY payer_id, payee_id, endpoint_id, wash_flag, source, attribution";
  const groupAt = unionSql.indexOf(groupNeedle);
  const groupSansEndpoint = unionSql.indexOf("GROUP BY payer_id, payee_id, wash_flag, source, attribution");
  assert.ok(groupSansEndpoint < 0, "endpoint_id が畳みから抜けている");
  const blindAt = unionSql.indexOf("x402_l1_purchases");
  assert.ok(groupAt >= 0, "畳んでいない");
  assert.ok(blindAt > groupAt, "盲検の判定が畳む前にある");
});

test("census oldestPerChain: settlements を payer ごとに畳んでから盲検を外す", async () => {
  const sqls = await renderCensusSqls();
  const oldestSql = sqls.find((s) => s.includes("oldest")) ?? sqls[sqls.length - 1];
  const settScan = innermostParenAround(oldestSql, "FROM settlements");
  assert.ok(
    !settScan.includes("x402_l1_purchases"),
    "settlements の行を読む所に盲検の NOT EXISTS がある",
  );
  assert.ok(oldestSql.includes("GROUP BY chain, payer_id"), "(chain, payer_id) で畳んでいない");
  const groupChainPayer = oldestSql.indexOf("GROUP BY chain, payer_id");
  const blindAt = oldestSql.indexOf("x402_l1_purchases");
  assert.ok(blindAt > groupChainPayer, "盲検の判定が (chain, payer_id) の畳み前にある");
});
test("census: 件数と最古の日の両方が、日次の表（settlement_daily）も足す", async () => {
  const sqls = await renderCensusSqls();
  const unionSql = sqls.find((s) => s.includes("payers_raw"));
  const oldestSql = sqls.find((s) => s.includes("AS oldest"));
  assert.ok(unionSql?.includes("FROM settlement_daily"), "件数が日次を足していない");
  assert.ok(oldestSql?.includes("FROM settlement_daily"), "最古の日が日次を見ていない");
});
