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

const ROOT = process.cwd();
const SIGNATURE_PATTERN = "^0x[0-9a-fA-F]{128}$";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  resetResponseSigningCacheForTests();
}

function publicSchema(): {
  properties: {
    input: { properties: { use_bucket: { type?: string; enum?: string[] } } };
    signature_envelope: { properties: { signature: { type?: string; pattern?: string } } };
  };
} {
  return JSON.parse(readFileSync(join(ROOT, "public/schemas/price_reference.v1.json"), "utf8"));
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
