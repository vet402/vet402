// sellerHostResourceKeyWhere の前置パターンは census ホストと同じ規則（ポート付き resource_key 含む）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  sellerHostOf,
  sellerHostOfResourceKey,
  sellerHostResourceKeyMatches,
  sellerHostResourceKeyMatchesCensusOnly,
  sellerHostResourceKeyWhere,
  sellerHostResourceKeyWhereCensusOnly,
} from "@/lib/sellers/host";

const dialect = new PgDialect();

function flattenSql(q: ReturnType<typeof sql>): string {
  return dialect.sqlToQuery(q).sql.replace(/\s+/g, " ").trim();
}

test("census ホスト: ポート付き resource_key の先頭セグメントからポートを落とす", () => {
  assert.equal(sellerHostOfResourceKey("api.verigrace.com:4449/v1"), "api.verigrace.com");
  assert.equal(sellerHostOfResourceKey("shop.example/route"), "shop.example");
  assert.equal(sellerHostOf("Shop.Example:4449"), "shop.example");
  assert.equal(sellerHostOfResourceKey("sub.shop.example/x"), "sub.shop.example");
});

test("resource_key 前置: 小文字ホスト・ポート・パス", () => {
  const keys = [
    "portrefund.example/a",
    "portrefund.example:4449/a",
    "portrefund.example:4449",
    "portrefund.example",
  ];
  for (const k of keys) {
    assert.ok(sellerHostResourceKeyMatches(k, "portrefund.example"), k);
  }
});

test("カタログ正規化後は census のみとも新方式とも一致（取りこぼしなし）", () => {
  const keys = [
    "api.example.com/v1",
    "API.Example.COM/v1",
    "shop.example:8443/route",
    "www.shop.example/x",
  ];
  for (const k of keys) {
    const host = sellerHostOfResourceKey(k);
    assert.ok(sellerHostResourceKeyMatchesCensusOnly(k, host), `${k} census`);
    assert.ok(sellerHostResourceKeyMatches(k, host), `${k} new`);
    assert.equal(
      sellerHostResourceKeyMatchesCensusOnly(k, host),
      sellerHostResourceKeyMatches(k, host),
      k,
    );
  }
});

test("大文字ホスト segment: census は一致するが case-sensitive 前置だけだと外れる行がありうる", () => {
  const key = "Shop.Example/v1";
  const host = "shop.example";
  assert.ok(sellerHostResourceKeyMatchesCensusOnly(key, host));
  assert.ok(sellerHostResourceKeyMatches(key, host), "lower(resource_key) 前置で拾う");
  const flat = flattenSql(sellerHostResourceKeyWhere(sql`e.resource_key`, host));
  assert.match(flat, /lower\(e\.resource_key\)/);
});

test("sellerHostResourceKeyWhere は lower(resource_key) 前置と census 一致の両方を含む", () => {
  const flat = flattenSql(sellerHostResourceKeyWhere(sql`e.resource_key`, "shop.example"));
  assert.match(flat, /lower\(e\.resource_key\)/);
  const legacy = flattenSql(sellerHostResourceKeyWhereCensusOnly(sql`e.resource_key`, "shop.example"));
  assert.doesNotMatch(legacy, /lower\(e\.resource_key\)/);
});
// ---- 2026-12-22 費用の第2段 P1: ホストで絞る読みは全部 pattern 索引の前置を持つ ----
// 本物の文（pg-proxy で記録）に lower(resource_key) の前置 LIKE が入ることを、置き換えた関数ごとに確かめる。
// 前と後で選ばれる行が同じことは tests/seller-host-index-parity.pg.test.ts が Postgres で確かめる。
import { readFileSync } from "node:fs";
import { recordingDb, type ProxyRunner } from "./helpers/recording-db";
import { sellerHostEqIndexed } from "@/lib/sellers/host";

const HOST = "shop.example";
const PREFIX_RE = /lower\((?:e\.resource_key|"x402_endpoints"\."resource_key")\) LIKE \$\d+ OR lower\((?:e\.resource_key|"x402_endpoints"\."resource_key")\) LIKE \$\d+\)/;
const BARE_HOST_EQ_RE = /lower\(regexp_replace\(split_part\([^)]*resource_key[^)]*, '\/', 1\), ':\[0-9\]\+\$', ''\)\) = \$\d+(?:::text)?/g;

/** 文の中のホスト一致（census の式 = $n）が、どれも前置 LIKE の直後にあること。 */
function hostFiltersAreIndexed(q: string): { filters: number; indexed: number } {
  const flat = q.replace(/\s+/g, " ");
  const filters = [...flat.matchAll(BARE_HOST_EQ_RE)];
  let indexed = 0;
  for (const m of filters) {
    const before = flat.slice(Math.max(0, (m.index ?? 0) - 400), m.index ?? 0);
    if (PREFIX_RE.test(before) && /\) AND $/.test(before)) indexed += 1;
  }
  return { filters: filters.length, indexed };
}

test("sellerHostEqIndexed: 右辺は呼び手の host のまま（小文字にしない）・LIKE の記号は逃がす", () => {
  const q = dialect.sqlToQuery(sellerHostEqIndexed(sql`e.resource_key`, "a_b%.Example"));
  assert.deepEqual(q.params, ["a_b%.Example", "a\\_b\\%.Example/%", "a\\_b\\%.Example:%", "a_b%.Example"]);
  assert.match(q.sql.replace(/\s+/g, " "), PREFIX_RE);
});

test("P1: ホストで絞る読みの文は全部 pattern 索引の前置を持つ（置き換えた 13 か所）", async () => {
  const reader = await import("@/lib/sellers/reader");
  const { readHostCalledVsDelivered } = await import("@/lib/sellers/called-vs-delivered");
  const { readHostExtras } = await import("@/lib/mcp/reads");
  const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");
  const { readSellerErc8004Binding } = await import("@/lib/sellers/erc8004-binding");
  const { __setDbForTests } = await import("@/lib/db/client");

  // 出品の読み（nb_last_attempt を持つ文）だけ 1 行返し、readSellerDetail を readWithdrawnRoutes まで進める。
  const runner: ProxyRunner = async (q) =>
    /nb_last_attempt/.test(q)
      ? {
          rows: [
            {
              endpoint_id: "00000000-0000-4000-8000-000000000001",
              resource_key: `${HOST}/a`,
              resource_url: `https://${HOST}/a`,
              method: "GET",
              price_amount: "1000",
              resource_id: null,
            },
          ],
        }
      : { rows: [] };
  const { db, log } = recordingDb(runner);
  const anyDb = db as never;
  const cases: Array<[string, () => Promise<unknown>, number]> = [
    ["readSellerExportForHost", () => reader.readSellerExportForHost(anyDb, HOST), 2],
    ["readSellerDetail（出品の読み＋readWithdrawnRoutes）", () => reader.readSellerDetail(anyDb, HOST), 2],
    ["readSellerDetailListingsSlice", () => reader.readSellerDetailListingsSlice(anyDb, HOST, 0, 10, new Date().toISOString()), 1],
    ["readSellerOtherChains", () => reader.readSellerOtherChains(anyDb, HOST), 1],
    ["readHostBadgeStats", () => reader.readHostBadgeStats(anyDb, HOST), 1],
    ["readHostCalledVsDelivered", () => readHostCalledVsDelivered(anyDb, HOST), 2],
    ["readHostExtras", () => readHostExtras(anyDb, HOST), 2],
    ["listObservatoryChanges", () => listObservatoryChanges({ host: HOST }), 1],
    ["readSellerErc8004Binding", () => readSellerErc8004Binding(HOST), 1],
  ];
  __setDbForTests(db);
  try {
    for (const [name, run, expected] of cases) {
      const from = log.length;
      await run();
      const stmts = log.slice(from).map((r) => r.sql);
      let filters = 0;
      let indexed = 0;
      for (const s of stmts) {
        const c = hostFiltersAreIndexed(s);
        filters += c.filters;
        indexed += c.indexed;
      }
      assert.equal(filters, expected, `${name}: ホスト一致の数`);
      assert.equal(indexed, filters, `${name}: 前置 LIKE の無いホスト一致がある`);
    }
  } finally {
    __setDbForTests(null);
  }
});

test("P1: 置き換えたファイルに `ホストの式 = host` の素の絞り込みが戻っていない", () => {
  const files = [
    "src/lib/sellers/reader.ts",
    "src/lib/sellers/called-vs-delivered.ts",
    "src/lib/mcp/reads.ts",
    "src/lib/observatory/changes-feed.ts",
    "src/lib/sellers/erc8004-binding.ts",
  ];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /\$\{HOST(?:_SQL)?\} = \$\{host\}/, f);
    assert.doesNotMatch(src, /sellerHostSql\([^)]*\)\}? = \$\{host/, f);
    assert.doesNotMatch(src, /\{\{host_filter\}\}/, f);
  }
});
