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
  sellerHostResourceKeyWhereIndexedPrefix,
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

test("新 WHERE に lower(resource_key) 前置がある（索引は効きにくい）", () => {
  const flat = flattenSql(sellerHostResourceKeyWhere(sql`e.resource_key`, "shop.example"));
  assert.match(flat, /lower\(e\.resource_key\)/);
  const legacy = flattenSql(sellerHostResourceKeyWhereCensusOnly(sql`e.resource_key`, "shop.example"));
  assert.doesNotMatch(legacy, /lower\(e\.resource_key\)/);
});

test("索引前置 WHERE は lower(resource_key) を使わない", () => {
  const flat = flattenSql(sellerHostResourceKeyWhereIndexedPrefix(sql`e.resource_key`, "shop.example"));
  assert.doesNotMatch(flat, /lower\(e\.resource_key\)/);
  assert.match(flat, /e\.resource_key LIKE/);
});