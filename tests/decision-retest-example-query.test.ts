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

test("pickRetestExampleCatalogDeclaredSchema は宣言が食い違う候補を捨てる", async () => {
  const { pickRetestExampleCatalogDeclaredSchema, SELLER_RETEST_REQUEST_SOURCE } = await import(
    "@/lib/decision/retest-example-query"
  );
  const base = {
    canonicalUrl: "https://ex.example/q",
    method: "GET",
    network: "eip155:8453",
    payTo: "0xabc",
    declaredInput: { queryParams: { tickers: "NVDA" } },
  };
  const retest = {
    source: SELLER_RETEST_REQUEST_SOURCE,
    canonicalUrl: "https://ex.example/q?tickers=NVDA",
    method: "GET",
    network: "eip155:8453",
    payTo: "0xabc",
  };
  const a = { ...base, declaredSchema: { properties: { output: { properties: { example: { required: ["a"], properties: { a: {} } } } } } } };
  const b = { ...base, declaredSchema: { properties: { output: { properties: { example: { required: ["b"], properties: { b: {} } } } } } } };
  assert.equal(pickRetestExampleCatalogDeclaredSchema([a, b], retest), null);
  assert.ok(pickRetestExampleCatalogDeclaredSchema([a], retest));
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

type DeclaredInputMove = { query: "declared" | "empty" | "refused"; body: "declared" | "empty" } | null | undefined;

/** origin/main の declaredInputForMove。declaredQueryParams が null のとき結果はこれと一致する。 */
function originMainDeclaredInputForMove(incoming: DeclaredInputMove, prior: unknown): unknown {
  if (incoming && (incoming.query !== "empty" || incoming.body !== "empty")) return incoming;
  return prior ?? null;
}

test("declaredInputForMove in catalog-sync matches origin/main byte for byte", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/catalog-sync.ts"), "utf8");
  const origin = [
    "function declaredInputForMove(incoming: ParsedCatalogItem[\"declaredInput\"], prior: unknown): unknown {",
    "  if (incoming && (incoming.query !== \"empty\" || incoming.body !== \"empty\")) return incoming;",
    "  return prior ?? null;",
    "}",
  ].join("\n");
  assert.equal(src.includes(origin), true, "declaredInputForMove must match origin/main");
  assert.equal(src.includes("declaredInputForCatalogMove"), false);
});

test("catalog move with declaredQueryParams null matches origin/main declaredInputForMove for every prior/incoming pair", async () => {
  const { stripQueryParams, withQueryParams, declaredInputForMove } = await import("@/lib/observatory/catalog-sync");
  const priors: unknown[] = [
    null,
    undefined,
    { query: "declared", body: "empty" },
    { query: "declared", body: "empty", extra: "keep" },
    "declared-as-string",
    ["declared", "as-array"],
  ];
  const incomings: DeclaredInputMove[] = [
    null,
    undefined,
    { query: "empty", body: "empty" },
    { query: "declared", body: "empty" },
    { query: "empty", body: "declared" },
  ];
  for (const prior of priors) {
    for (const incoming of incomings) {
      const got = withQueryParams(declaredInputForMove(incoming, stripQueryParams(prior)), null);
      const want = originMainDeclaredInputForMove(incoming, prior);
      assert.deepEqual(got, want, `prior=${JSON.stringify(prior)} incoming=${JSON.stringify(incoming)}`);
    }
  }
});

test("catalog move drops only queryParams when prior stored them and the new snapshot declares empty", async () => {
  const { stripQueryParams, withQueryParams, declaredInputForMove } = await import("@/lib/observatory/catalog-sync");
  const prior = { query: "declared", body: "empty", queryParams: { symbol: "ETH" } };
  const incoming: DeclaredInputMove = { query: "empty", body: "empty" };
  const got = withQueryParams(declaredInputForMove(incoming, stripQueryParams(prior)), null);
  assert.deepEqual(got, { query: "declared", body: "empty" });
  assert.equal("queryParams" in (got as object), false);
});

test("stripQueryParams copies only when queryParams is present, otherwise returns the same value", async () => {
  const { stripQueryParams } = await import("@/lib/observatory/catalog-sync");
  assert.equal(stripQueryParams(null), null);
  assert.equal(stripQueryParams(undefined), undefined);
  const plain = { query: "declared", body: "empty" };
  assert.equal(stripQueryParams(plain), plain);
  const withQp = { query: "declared", body: "empty", queryParams: { symbol: "ETH" } };
  const stripped = stripQueryParams(withQp);
  assert.deepEqual(stripped, { query: "declared", body: "empty" });
  assert.notEqual(stripped, withQp);
  assert.equal(stripQueryParams("x"), "x");
});

test("withQueryParams returns the base when queryParams is null or the base is null or not an object", async () => {
  const { withQueryParams } = await import("@/lib/observatory/catalog-sync");
  const base = { query: "declared", body: "empty" };
  assert.equal(withQueryParams(base, null), base);
  assert.equal(withQueryParams(null, { symbol: "ETH" }), null);
  assert.equal(withQueryParams("x", { symbol: "ETH" }), "x");
  assert.deepEqual(withQueryParams(base, { symbol: "ETH" }), {
    query: "declared",
    body: "empty",
    queryParams: { symbol: "ETH" },
  });
});

test("catalog-sync update and insert sites write declared_input in the specified order", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/catalog-sync.ts"), "utf8");
  const updatePrior =
    "declaredInput: withQueryParams(declaredInputForMove(item.declaredInput, stripQueryParams(prior?.declaredInput)), item.declaredQueryParams ?? null)";
  const updateRow =
    "declaredInput: withQueryParams(declaredInputForMove(item.declaredInput, stripQueryParams(row.declaredInput)), item.declaredQueryParams ?? null)";
  const insert = "declaredInput: withQueryParams(item.declaredInput ?? null, item.declaredQueryParams ?? null)";
  assert.equal(src.includes(updatePrior), true, "syncCatalog transfer update");
  assert.equal(src.includes(updateRow), true, "cursor transfer update");
  assert.equal(src.split(insert).length - 1, 2, "both insert sites");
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

test("coerceRetestExampleCandidates treats broken or non-array JSON as no candidates", async () => {
  const { coerceRetestExampleCandidates } = await import("@/lib/decision/retest-example-query");
  assert.deepEqual(coerceRetestExampleCandidates(null), { candidates: [], rejected: false });
  assert.deepEqual(coerceRetestExampleCandidates([{ id: "a" }]), { candidates: [{ id: "a" }], rejected: false });
  assert.deepEqual(coerceRetestExampleCandidates('{"not":"array"}'), { candidates: [], rejected: true });
  assert.deepEqual(coerceRetestExampleCandidates("{"), { candidates: [], rejected: true });
  assert.deepEqual(coerceRetestExampleCandidates(42), { candidates: [], rejected: true });
});

test("lonestaroracle 402 examples: listing, stored queryParams, and retest URL align", async () => {
  const { retestExampleQueryMatches, SELLER_RETEST_REQUEST_SOURCE } = await import("@/lib/decision/retest-example-query");
  const { canonicalUrl } = await import("@/lib/ids/canonical");
  const { declaredQueryParamsForStore, declaredRequestUrlFromDoc } = await import("@/lib/observatory/declared-input-rules");
  const PAY_LISTING = "0x52ab53912d37759b2ad364f22dd06b16714b6c06";
  const PAY_RETEST = "0x52Ab53912D37759B2ad364F22dD06B16714b6C06";
  const NET = "eip155:8453";

  const cases = [
    {
      host: "stake",
      path: "/report",
      queryParams: { symbol: "ETH" },
      retest: "https://stake.lonestaroracle.xyz/report?symbol=ETH",
    },
    {
      host: "aero",
      path: "/pool",
      queryParams: { address: "0xcDAC0d6c6C59727a65F871236188350531885C43" },
      retest: "https://aero.lonestaroracle.xyz/pool?address=0xcDAC0d6c6C59727a65F871236188350531885C43",
    },
    {
      host: "contract",
      path: "/verify",
      queryParams: {
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        chain: "eth",
      },
      retest:
        "https://contract.lonestaroracle.xyz/verify?address=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&chain=eth",
    },
    {
      host: "conflict",
      path: "/conflict",
      queryParams: { country: "Sudan" },
      retest: "https://conflict.lonestaroracle.xyz/conflict?country=Sudan",
    },
    {
      host: "portfolio",
      path: "/analyze",
      queryParams: { tickers: "AAPL,MSFT,NVDA,SPY", weights: "0.4,0.3,0.2,0.1" },
      retest:
        "https://portfolio.lonestaroracle.xyz/analyze?tickers=AAPL,MSFT,NVDA,SPY&weights=0.4,0.3,0.2,0.1",
    },
    {
      host: "bundle",
      path: "/scan",
      queryParams: { address: "0x66Bdf3fab6C83275F23253c90443365279380ba3" },
      retest: "https://bundle.lonestaroracle.xyz/scan?address=0x66Bdf3fab6C83275F23253c90443365279380ba3",
    },
  ] as const;

  for (const c of cases) {
    const listingUrl = `https://${c.host}.lonestaroracle.xyz${c.path}`;
    const doc = { extensions: { bazaar: { info: { input: { queryParams: c.queryParams } } } } };
    const stored = declaredQueryParamsForStore({ resourceUrl: listingUrl, document: doc });
    assert.ok(stored, `${c.host}: queryParams should store`);
    const built = declaredRequestUrlFromDoc({ resourceUrl: listingUrl, document: doc });
    assert.equal(built.source, "declared", `${c.host}: 402 declares query`);
    const want = canonicalUrl(c.retest);
    const gotBuilt = canonicalUrl(built.url);
    assert.ok(want && gotBuilt && want.url === gotBuilt.url, `${c.host}: request URL from 402`);
    const listing = {
      canonicalUrl: listingUrl,
      method: "GET",
      network: NET,
      payTo: PAY_LISTING,
      declaredInput: { query: "declared", body: "empty", queryParams: stored },
    };
    assert.equal(
      retestExampleQueryMatches(listing, {
        source: SELLER_RETEST_REQUEST_SOURCE,
        canonicalUrl: c.retest,
        method: "GET",
        network: NET,
        payTo: PAY_RETEST,
      }),
      true,
      `${c.host}: retest row matches listing example`,
    );
  }
});

test("example query candidates SQL orders and caps before json_agg", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/decision/seller-facts.ts"), "utf8");
  const marker = ") AS retest_example_candidates`";
  const end = src.indexOf(marker);
  assert.ok(end > 0, "retest_example_candidates subquery");
  const start = src.lastIndexOf("SELECT json_agg(cand.obj)", end);
  assert.ok(start > 0 && start < end, "candidate json_agg");
  const chunk = src.slice(start, end + marker.length);
  assert.match(chunk, /resource_id IS DISTINCT FROM x402_endpoints\.resource_id/);
  const orderIdx = chunk.indexOf("ORDER BY s.first_seen_at DESC NULLS LAST, s.id DESC");
  const limitIdx = chunk.indexOf("LIMIT ${RETEST_EXAMPLE_CANDIDATE_LIMIT + 1}", orderIdx);
  assert.ok(orderIdx > 0 && limitIdx > orderIdx, "ORDER BY then LIMIT+1 in candidate subquery");
  assert.equal(chunk.includes("LIMIT ${PURCHASE_SIBLING_LIMIT}"), false, "candidate cap is not PURCHASE_SIBLING_LIMIT");
});

test("retest example candidate cap is 500 and overflow discards every candidate", async () => {
  const { RETEST_EXAMPLE_CANDIDATE_LIMIT, takeRetestExampleCandidates } = await import("@/lib/decision/retest-example-query");
  assert.equal(RETEST_EXAMPLE_CANDIDATE_LIMIT, 500);
  const under = Array.from({ length: 500 }, (_, i) => ({ id: String(i) }));
  assert.equal(takeRetestExampleCandidates(under).length, 500);
  const over = Array.from({ length: 501 }, (_, i) => ({ id: String(i) }));
  assert.deepEqual(takeRetestExampleCandidates(over), [], "501 candidates must discard all, not keep a prefix");
  const src = readFileSync(join(process.cwd(), "src/lib/decision/seller-facts.ts"), "utf8");
  assert.match(src, /const PURCHASE_SIBLING_LIMIT = 50;/);
  const retestSrc = readFileSync(join(process.cwd(), "src/lib/decision/retest-example-query.ts"), "utf8");
  assert.match(retestSrc, /export const RETEST_EXAMPLE_CANDIDATE_LIMIT = 500;/);
});

test("public copy says the default and does not claim the new path while it is off", () => {
  const methodology = readFileSync(join(process.cwd(), "src/app/observatory/methodology/page.tsx"), "utf8");
  const llms = readFileSync(join(process.cwd(), "public/llms.txt"), "utf8");
  assert.match(methodology, /DECISION_RETEST_EXAMPLE_QUERY/);
  assert.match(methodology, /while that flag is off/i);
  // 2026-12-28 F42: AI 向けの文には環境変数の名前を出さず、既定の動きだけを書く。
  assert.doesNotMatch(llms, /DECISION_RETEST_EXAMPLE_QUERY/);
  assert.match(llms, /By default a seller retest purchase on a URL with an added query does not change the catalog listing decision\./);
  const added = [methodology, llms]
    .join("\n")
    .split("\n")
    .filter((line) => line.includes("DECISION_RETEST_EXAMPLE_QUERY") || /example query|retest purchase on a URL/i.test(line))
    .join("\n");
  assert.equal(added.includes("—"), false, "new public copy must not use an em dash");
  assert.equal(added.includes(";"), false, "new public copy must not use a semicolon");
  assert.equal(/\bour\b|\bwe\b|\bus\b/i.test(added), false, "new public copy must not use we/our/us");
});
