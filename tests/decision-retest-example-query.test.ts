// ============================================================
// 売り手の測り直しで、出品が宣言した例のクエリ付き URL の購入を、元の出品の判定へ届ける条件
// （2026-12-21）。旗 DECISION_RETEST_EXAMPLE_QUERY は既定 off。off の判定は変えない。
// 宣言の見本値は declared_input.queryParams に保存されているときだけ比べる。
//
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/decision-retest-example-query.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("flag DECISION_RETEST_EXAMPLE_QUERY is off unless the value is true", async () => {
  const { retestExampleQueryEnabled } = await import("@/lib/decision/retest-example-query");
  assert.equal(retestExampleQueryEnabled({}), false);
  assert.equal(retestExampleQueryEnabled({ DECISION_RETEST_EXAMPLE_QUERY: "" }), false);
  assert.equal(retestExampleQueryEnabled({ DECISION_RETEST_EXAMPLE_QUERY: "1" }), false);
  assert.equal(retestExampleQueryEnabled({ DECISION_RETEST_EXAMPLE_QUERY: "TRUE" }), true);
  assert.equal(retestExampleQueryEnabled({ DECISION_RETEST_EXAMPLE_QUERY: "true" }), true);
});

test("example query match requires stored queryParams with the same names and values", async () => {
  const { retestExampleQueryMatches } = await import("@/lib/decision/retest-example-query");
  const listing = {
    canonicalUrl: "https://stake.example/report",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x52Ab53912D37759B2ad364f22dD06B16714b6C06",
    declaredInput: { query: "declared", body: "empty", queryParams: { symbol: "ETH" } },
  };
  const retest = {
    source: "seller_retest_request",
    canonicalUrl: "https://stake.example/report?symbol=ETH",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x52ab53912d37759b2ad364f22dd06b16714b6c06",
  };
  assert.equal(retestExampleQueryMatches(listing, retest), true);
  assert.equal(
    retestExampleQueryMatches(listing, { ...retest, canonicalUrl: "https://stake.example/report?symbol=BTC" }),
    false,
    "値が違う",
  );
  assert.equal(
    retestExampleQueryMatches({ ...listing, declaredInput: { query: "declared", body: "empty" } }, retest),
    false,
    "宣言の値比べられない",
  );
  assert.equal(
    retestExampleQueryMatches(listing, { ...retest, payTo: "0x" + "b".repeat(40) }),
    false,
    "pay_to が違う",
  );
  assert.equal(
    retestExampleQueryMatches(listing, { ...retest, canonicalUrl: "https://other.example/report?symbol=ETH" }),
    false,
    "host が違う",
  );
});

test("listing query must be contained in the retest URL, and extra names must be the declared example", async () => {
  const { retestExampleQueryMatches } = await import("@/lib/decision/retest-example-query");
  const listing = {
    canonicalUrl: "https://ex.example/q?chain=eth",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x" + "a".repeat(40),
    declaredInput: { query: "declared", body: "empty", queryParams: { address: "0xabc" } },
  };
  const base = {
    source: "seller_retest_request",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x" + "a".repeat(40),
  };
  assert.equal(
    retestExampleQueryMatches(listing, { ...base, canonicalUrl: "https://ex.example/q?chain=eth&address=0xabc" }),
    true,
  );
  assert.equal(
    retestExampleQueryMatches(listing, { ...base, canonicalUrl: "https://ex.example/q?address=0xabc" }),
    false,
    "出品のクエリが依頼に無い",
  );
});

test("catalog move keeps prior query/body but drops queryParams when the new snapshot declares empty", async () => {
  const { declaredInputForCatalogMove } = await import("@/lib/decision/retest-example-query");
  const prior = { query: "declared", body: "empty", queryParams: { symbol: "ETH" } };
  const incoming = { query: "empty", body: "empty" };
  assert.deepEqual(declaredInputForCatalogMove(incoming, prior), { query: "declared", body: "empty" });
  assert.deepEqual(
    declaredInputForCatalogMove({ query: "declared", body: "empty", queryParams: { x: "1" } } as never, prior),
    { query: "declared", body: "empty", queryParams: { x: "1" } },
  );
});

test("example query match is case-insensitive on method", async () => {
  const { retestExampleQueryMatches } = await import("@/lib/decision/retest-example-query");
  const listing = {
    canonicalUrl: "https://stake.example/report",
    method: "get",
    network: "eip155:8453",
    payTo: "0x" + "a".repeat(40),
    declaredInput: { query: "declared", body: "empty", queryParams: { symbol: "ETH" } },
  };
  const retest = {
    source: "seller_retest_request",
    canonicalUrl: "https://stake.example/report?symbol=ETH",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x" + "a".repeat(40),
  };
  assert.equal(retestExampleQueryMatches(listing, retest), true);
});

test("public copy names the flag and does not claim the new path while it is off", () => {
  const methodology = readFileSync(join(process.cwd(), "src/app/observatory/methodology/page.tsx"), "utf8");
  const llms = readFileSync(join(process.cwd(), "public/llms.txt"), "utf8");
  assert.match(methodology, /DECISION_RETEST_EXAMPLE_QUERY/);
  assert.match(methodology, /while that flag is off/i);
  assert.match(llms, /DECISION_RETEST_EXAMPLE_QUERY/);
  const added = [methodology, llms]
    .join("\n")
    .split("\n")
    .filter((line) => line.includes("DECISION_RETEST_EXAMPLE_QUERY") || /example query/i.test(line))
    .join("\n");
  assert.equal(added.includes("—"), false, "new public copy must not use an em dash");
  assert.equal(added.includes(";"), false, "new public copy must not use a semicolon");
  assert.equal(/\bour\b|\bwe\b|\bus\b/i.test(added), false, "new public copy must not use we/our/us");
});
