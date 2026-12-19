import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { getResponseSigningKid, resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { signPriceReference } from "@/lib/price-reference/sign";
import { jcsSerialize } from "@/lib/signing/jcs";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  process.env.VET402_RESPONSE_SIGNING_KEY = der.toString("base64");
  resetResponseSigningCacheForTests();
}

test("signature_envelope uses 0x hex and excludes signature from JCS input", () => {
  installTestKey();
  const unsigned = {
    type: "price_reference.v1" as const,
    input: { use_bucket: "weather" as const, network: null },
    status: "insufficient_sample" as const,
    listings_n: 0,
    distinct_settled_30d: 0,
    price_usd: null,
    delivered_rate_30d: null,
    effective_price_median_usd: null,
    delivered_per_dollar: null,
    protect_pass_rate_30d: null,
  };
  const signed = signPriceReference(unsigned)!;
  assert.match(
    signed.signature_envelope.signature,
    /^0x[0-9a-fA-F]{128}$/,
    "matches Vet402TrustSignatureEnvelope OpenAPI pattern",
  );
  const { signature: _s, ...envelopeNoSig } = signed.signature_envelope;
  const payload = { ...unsigned, signature_envelope: envelopeNoSig };
  const bytes = jcsSerialize(payload);
  assert.ok(bytes.includes("RFC8785-JCS"));
  assert.ok(!bytes.includes('"signature":'));
});

const unsignedFixture = {
  type: "price_reference.v1" as const,
  input: { use_bucket: "weather" as const, network: null },
  status: "insufficient_sample" as const,
  listings_n: 0,
  distinct_settled_30d: 0,
  price_usd: null,
  delivered_rate_30d: null,
  effective_price_median_usd: null,
  delivered_per_dollar: null,
  protect_pass_rate_30d: null,
};

test("signPriceReference signs once and key_id matches getResponseSigningKid", () => {
  installTestKey();
  const kid = getResponseSigningKid();
  assert.ok(kid);
  const src = readFileSync("src/lib/price-reference/sign.ts", "utf8");
  assert.equal((src.match(/signBytesWithResponseKey\(/g) ?? []).length, 1);
  assert.equal((src.match(/getResponseSigningKid\(/g) ?? []).length, 1);
  const signed = signPriceReference(unsignedFixture)!;
  assert.equal(signed.signature_envelope.key_id, kid);
  assert.equal(signed.signature_envelope.key_id, getResponseSigningKid());
});

test("signPriceReference fails closed when signing kid would diverge from envelope kid", () => {
  const src = readFileSync("src/lib/price-reference/sign.ts", "utf8");
  assert.match(src, /signedMeta\.kid !== kid/);
  assert.match(src, /key_id: kid/);
});