/**
 * Public price_reference.v1 schema and OpenAPI must match the server vocabulary
 * and the 0x + 128 hex signature that signPriceReference emits.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { CAPABILITY_TAGS } from "@/lib/discovery/capability-tags";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { signPriceReference } from "@/lib/price-reference/sign";
import { microToUsd6 } from "@/lib/price-reference/ledger-usd";

const ROOT = process.cwd();
const SIGNATURE_PATTERN = "^0x[0-9a-fA-F]{128}$";
const NETWORK_PATTERN = "^[a-z0-9-]+:[a-zA-Z0-9-]+$";
const PRICE_PATTERN = "^[0-9]+\\.[0-9]{6}$";
const KEY_ID_PATTERN = "^[a-zA-Z0-9._-]{4,64}$";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

function publicSchema(): {
  properties: {
    input: { properties: { use_bucket: { type?: string; enum?: string[] }; network: { pattern?: string } } };
    price_usd: {
      oneOf: Array<{
        type?: string;
        properties?: { p25?: { pattern?: string }; median?: { pattern?: string }; p75?: { pattern?: string } };
      }>;
    };
    effective_price_median_usd: { pattern?: string };
    signature_envelope: { properties: { signature: { type?: string; pattern?: string }; key_id: { pattern?: string } } };
  };
} {
  return JSON.parse(readFileSync(join(ROOT, "public/schemas/price_reference.v1.json"), "utf8"));
}

function priceUsdObjectSchema(schema: ReturnType<typeof publicSchema>) {
  const objectBranch = schema.properties.price_usd.oneOf.find((branch) => branch.type === "object");
  assert.ok(objectBranch?.properties, "public schema price_usd object branch");
  return objectBranch!.properties!;
}

function serverNetworkPatternSource(): string {
  const src = readFileSync(join(ROOT, "src/lib/price-reference/handle.ts"), "utf8");
  const match = src.match(/const NETWORK_PATTERN = \/(\^[^/]+\$)\//);
  assert.ok(match, "handle.ts NETWORK_PATTERN");
  return match![1]!;
}

function openApiPriceReferenceUseBucketEnum(): string[] {
  const spec = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const start = spec.indexOf("    PriceReferenceV1:");
  assert.ok(start >= 0, "docs/openapi.yaml is missing PriceReferenceV1");
  const rest = spec.slice(start);
  const next = rest.search(/\n    [A-Z][A-Za-z0-9]+:/);
  const block = next >= 0 ? rest.slice(0, next) : rest;
  const inline = block.match(/use_bucket:\s*\{[^}]*enum:\s*\[([^\]]+)\]/);
  if (inline) {
    return inline[1]!.split(",").map((s) => s.trim()).filter(Boolean);
  }
  const listed = block.match(/use_bucket:[\s\S]*?enum:\n((?:\s+-\s+\S+\n)+)/);
  assert.ok(listed, "PriceReferenceV1.input.use_bucket has no enum");
  return listed[1]!
    .split("\n")
    .map((line) => line.replace(/^\s+-\s+/, "").trim())
    .filter(Boolean);
}

test("public price_reference.v1 use_bucket enum matches CAPABILITY_TAGS", () => {
  const schema = publicSchema();
  assert.deepEqual(schema.properties.input.properties.use_bucket.enum, [...CAPABILITY_TAGS]);
});

test("public price_reference.v1 signature pattern is 0x plus 128 hex digits", () => {
  const schema = publicSchema();
  assert.equal(schema.properties.signature_envelope.properties.signature.pattern, SIGNATURE_PATTERN);
});

test("OpenAPI PriceReferenceV1.input.use_bucket enum matches CAPABILITY_TAGS", () => {
  assert.deepEqual(openApiPriceReferenceUseBucketEnum(), [...CAPABILITY_TAGS]);
});

test("signed price_reference.v1 signature matches the public schema pattern", () => {
  installTestKey();
  const signed = signPriceReference({
    type: "price_reference.v1",
    input: { use_bucket: "weather", network: null },
    status: "insufficient_sample",
    listings_n: 0,
    distinct_settled_30d: 0,
    price_usd: null,
    delivered_rate_30d: null,
    effective_price_median_usd: null,
    delivered_per_dollar: null,
    protect_pass_rate_30d: null,
  });
  assert.ok(signed);
  const pattern = publicSchema().properties.signature_envelope.properties.signature.pattern;
  assert.ok(pattern, "public schema signature has no pattern");
  assert.match(signed!.signature_envelope.signature, new RegExp(pattern));
});

test("public price_reference.v1 network, price, and key_id patterns match spec 4.2", () => {
  const schema = publicSchema();
  assert.equal(schema.properties.input.properties.network.pattern, NETWORK_PATTERN);
  const priceProps = priceUsdObjectSchema(schema);
  assert.equal(priceProps.p25?.pattern, PRICE_PATTERN);
  assert.equal(priceProps.median?.pattern, PRICE_PATTERN);
  assert.equal(priceProps.p75?.pattern, PRICE_PATTERN);
  assert.equal(schema.properties.effective_price_median_usd.pattern, PRICE_PATTERN);
  assert.equal(schema.properties.signature_envelope.properties.key_id.pattern, KEY_ID_PATTERN);
});

test("public price_reference.v1 patterns match the server network rule and emitted values", () => {
  const schema = publicSchema();
  assert.equal(serverNetworkPatternSource(), schema.properties.input.properties.network.pattern);
  assert.equal(serverNetworkPatternSource(), NETWORK_PATTERN);

  const pricePattern = schema.properties.effective_price_median_usd.pattern;
  assert.ok(pricePattern, "public schema effective_price_median_usd has no pattern");
  const priceRe = new RegExp(pricePattern);
  assert.match(microToUsd6(0n), priceRe);
  assert.match(microToUsd6(1_000_000n), priceRe);
  assert.match(microToUsd6(3_333_333n), priceRe);
  const priceProps = priceUsdObjectSchema(schema);
  assert.equal(priceProps.median?.pattern, pricePattern);

  installTestKey();
  const signed = signPriceReference({
    type: "price_reference.v1",
    input: { use_bucket: "weather", network: "eip155:8453" },
    status: "ok",
    listings_n: 4,
    distinct_settled_30d: 10,
    price_usd: { p25: "1.000000", median: "2.500000", p75: "4.000000" },
    delivered_rate_30d: 0.75,
    effective_price_median_usd: "3.333333",
    delivered_per_dollar: 0.3,
    protect_pass_rate_30d: null,
  });
  assert.ok(signed);
  const networkPattern = schema.properties.input.properties.network.pattern;
  assert.ok(networkPattern, "public schema network has no pattern");
  assert.match(signed!.input.network!, new RegExp(networkPattern));
  assert.match(signed!.price_usd!.p25, new RegExp(priceProps.p25!.pattern!));
  assert.match(signed!.price_usd!.median, new RegExp(priceProps.median!.pattern!));
  assert.match(signed!.price_usd!.p75, new RegExp(priceProps.p75!.pattern!));
  assert.match(signed!.effective_price_median_usd!, priceRe);
  const keyIdPattern = schema.properties.signature_envelope.properties.key_id.pattern;
  assert.ok(keyIdPattern, "public schema key_id has no pattern");
  assert.match(signed!.signature_envelope.key_id, new RegExp(keyIdPattern));
});
