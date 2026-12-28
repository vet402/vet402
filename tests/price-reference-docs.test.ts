/**
 * Public price-reference docs must match the signed implementation:
 * untagged listings are not inferred, and protect_pass_rate_30d stays null in v1.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const DOCS = [
  "docs/operations/price-reference-capability-tags.md",
  "src/app/docs/api/page.tsx",
] as const;

const NO_JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

function priceReferenceSection(rel: (typeof DOCS)[number], body: string): string {
  if (rel.endsWith("page.tsx")) {
    const start = body.indexOf('id="capability-tags"');
    assert.ok(start >= 0, "docs/api page must have capability-tags section");
    const end = body.indexOf("</section>", start);
    assert.ok(end > start);
    return body.slice(start, end);
  }
  return body;
}

test("public price-reference docs say untagged listings are not inferred", () => {
  for (const rel of DOCS) {
    const body = priceReferenceSection(rel, readFileSync(join(ROOT, rel), "utf8"));
    assert.doesNotMatch(body, NO_JAPANESE, `${rel} public copy must stay English-only`);
    assert.match(body, /not inferred|does not infer/i, `${rel} must say untagged listings are not inferred`);
    assert.doesNotMatch(body, /URL inference|infers a bucket|from URL inference/i, `${rel} still describes URL inference`);
  }
});

test("public price-reference docs say Protect rate is null in the first release", () => {
  for (const rel of DOCS) {
    const body = priceReferenceSection(rel, readFileSync(join(ROOT, rel), "utf8"));
    assert.doesNotMatch(body, NO_JAPANESE, `${rel} public copy must stay English-only`);
    assert.match(body, /protect_pass_rate_30d.*null|null.*protect_pass_rate_30d/is, `${rel} must say protect_pass_rate_30d is null in v1`);
  }
});

test("public price-reference docs say the surface is behind PRICE_REFERENCE_ENABLED default off", () => {
  const files = [
    "src/lib/docs/api-endpoints-data.tsx",
    "src/app/docs/api/page.tsx",
    ".env.example",
  ];
  for (const rel of files) {
    const body = readFileSync(join(ROOT, rel), "utf8");
    assert.match(body, /PRICE_REFERENCE_ENABLED/, `${rel} must name PRICE_REFERENCE_ENABLED`);
    assert.match(body, /default off/i, `${rel} must say default off`);
  }
  // 2026-12-28 F42: openapi は環境変数の名前を出さず、止まっている印と既定だけを書く。
  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const block = openapi.slice(openapi.indexOf("  /api/v1/price-reference:"), openapi.indexOf("  /api/v1/price-reference/bulk:"));
  assert.match(block, /x-vet402-status: "off"/);
  assert.match(block, /Off by default\. While it is off the path answers 404 like an unknown API route\./);
});

test("OpenAPI and API list name the USD-readable listing floor from the implementation", async () => {
  const {
    PRICE_REFERENCE_MIN_LISTINGS_N,
    PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D,
    PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS,
  } = await import("@/lib/price-reference/aggregate");
  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const start = openapi.indexOf("  /api/v1/price-reference:");
  const end = openapi.indexOf("  /api/v1/price-reference/bulk:");
  assert.ok(start >= 0 && end > start, "price-reference OpenAPI block");
  const block = openapi.slice(start, end);
  assert.match(block, new RegExp(`listings_n is below ${PRICE_REFERENCE_MIN_LISTINGS_N}`));
  assert.match(block, new RegExp(`distinct_settled_30d is below ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D}`));
  assert.match(
    block,
    new RegExp(`at least ${PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS} listing[s]? .*USD-readable`, "i"),
  );

  const { apiDocEndpoints } = await import("@/lib/docs/api-endpoints-data");
  const card = apiDocEndpoints().find((e) => e.path.startsWith("/api/v1/price-reference?"));
  assert.ok(card, "price-reference API list card");
  const note = String(card!.note);
  assert.match(note, new RegExp(`listings_n is below ${PRICE_REFERENCE_MIN_LISTINGS_N}`));
  assert.match(note, new RegExp(`distinct_settled_30d is below ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D}`));
  assert.match(
    note,
    new RegExp(`at least ${PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS} listing[s]? .*USD-readable`, "i"),
  );
});

function usdSettledEndpointFloorInCopy(text: string): number {
  const match = text.match(/USD-settled endpoints(?:\s+\w+){0,6}\s+(\d+)/i);
  assert.ok(match, "copy must name the USD-settled endpoint floor as a number");
  return Number(match![1]);
}

test("OpenAPI and API list name the delivery-judgeable purchase floor from the USD-settled endpoint constant", async () => {
  const { PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D } = await import("@/lib/price-reference/aggregate");
  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const start = openapi.indexOf("  /api/v1/price-reference:");
  const end = openapi.indexOf("  /api/v1/price-reference/bulk:");
  assert.ok(start >= 0 && end > start, "price-reference OpenAPI block");
  const block = openapi.slice(start, end);
  assert.match(
    block,
    new RegExp(`at least ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D} settled USD purchases.*payload_non_empty`, "is"),
  );

  const { apiDocEndpoints } = await import("@/lib/docs/api-endpoints-data");
  const card = apiDocEndpoints().find((e) => e.path.startsWith("/api/v1/price-reference?"));
  assert.ok(card, "price-reference API list card");
  assert.match(
    String(card!.note),
    new RegExp(`at least ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D} settled USD purchases.*payload_non_empty`, "is"),
  );
});

test("OpenAPI and API list name the USD-settled endpoint floor from the implementation constant", async () => {
  const { PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D } = await import("@/lib/price-reference/aggregate");
  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const start = openapi.indexOf("  /api/v1/price-reference:");
  const end = openapi.indexOf("  /api/v1/price-reference/bulk:");
  assert.ok(start >= 0 && end > start, "price-reference OpenAPI block");
  const block = openapi.slice(start, end);
  assert.equal(
    usdSettledEndpointFloorInCopy(block),
    PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D,
    "OpenAPI USD-settled endpoint floor must equal PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D",
  );

  const { apiDocEndpoints } = await import("@/lib/docs/api-endpoints-data");
  const card = apiDocEndpoints().find((e) => e.path.startsWith("/api/v1/price-reference?"));
  assert.ok(card, "price-reference API list card");
  assert.equal(
    usdSettledEndpointFloorInCopy(String(card!.note)),
    PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D,
    "API list USD-settled endpoint floor must equal PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D",
  );
});

test("capability-tag DDL steps work before merge and before the flag is on", () => {
  const body = readFileSync(join(ROOT, "docs/operations/price-reference-capability-tags.md"), "utf8");
  assert.match(body, /scripts\/sql\/2026-12-19-price-reference-capability-tags\.sql/);
  assert.match(body, /PRICE_REFERENCE_ENABLED/);
  assert.match(body, /before .*PRICE_REFERENCE_ENABLED|PRICE_REFERENCE_ENABLED.*before/i);
  assert.doesNotMatch(body, /origin\/main && cd \/tmp\/vet402-cap-tags/);
});
