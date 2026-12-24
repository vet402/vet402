// env -u DATABASE_URL npx tsx --test tests/protect-bridge-trust-contract.test.ts
// Reads a signed trust view the way the frozen bridge contract says: look the key up by keyId, take publicKey, and verify
// the JCS of the body without `signature`. Nothing here uses kid or x, because the reader on the other side does not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { GET as getKeys } from "@/app/.well-known/vet402-keys.json/route";
import { GET as getTrustKeys } from "@/app/.well-known/vet402-trust-keys.json/route";
import { signTrustScoreView } from "@/lib/protect/trust-sign";
import { jcsSerialize } from "@/lib/signing/jcs";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";

type Json = Record<string, unknown>;
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

function installKeys(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const previous = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
  process.env.VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK = JSON.stringify({ ...previous, kid: "0123456789abcdef", valid_until: "2026-12-01" });
  resetResponseSigningCacheForTests();
}

function view(): Json {
  const signed = signTrustScoreView({
    type: "vet402_trust.v1",
    origin: "seller.example",
    payTo: null,
    chain: "eip155:8453",
    verdict: "WARN",
    score: 72,
    evidence: { settled: 4, delivered: 3, notDelivered: 1, resultUnseen: 0, inconclusive4xx: 0 },
    asOf: "2026-12-25T00:00:00.000Z",
    ttlSeconds: 600,
  });
  assert.ok(signed);
  return JSON.parse(JSON.stringify(signed)) as Json;
}

function readByContract(body: Json, keySet: { keys: Json[] }): string {
  const key = keySet.keys.find((k) => k.keyId === body.keyId);
  if (!key || typeof key.publicKey !== "string" || !/^0x[0-9a-f]{64}$/.test(key.publicKey)) return "unknown keyId";
  const { signature, ...rest } = body;
  if (typeof signature !== "string" || !/^0x[0-9a-f]{128}$/.test(signature)) return "signature";
  const pub = createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(key.publicKey.slice(2), "hex")]), format: "der", type: "spki" });
  return verify(null, Buffer.from(jcsSerialize(rest), "utf8"), pub, Buffer.from(signature.slice(2), "hex")) ? "ok" : "signature";
}

test("a reader that follows the bridge contract accepts the signed trust view", async () => {
  installKeys();
  const keySet = (await (await getTrustKeys()).json()) as { keys: Json[] };
  assert.equal(readByContract(view(), keySet), "ok");
});

test("the signature covers every field, keyId included", async () => {
  installKeys();
  const keySet = (await (await getTrustKeys()).json()) as { keys: Json[] };
  const body = view();
  // The same key under another name: only the signature can tell that keyId was changed.
  const renamed = { keys: [...keySet.keys, { ...keySet.keys[0], keyId: "ffffffffffffffff" }] };
  assert.equal(readByContract({ ...body, keyId: "ffffffffffffffff" }, renamed), "signature");
  assert.equal(readByContract({ ...body, verdict: "ALLOW" }, keySet), "signature");
  assert.equal(readByContract({ ...body, origin: "other.example" }, keySet), "signature");
  assert.equal(readByContract({ ...body, ttlSeconds: 3600 }, keySet), "signature");
});

test("the trust key list keeps each JWK as published and adds keyId and publicKey", async () => {
  installKeys();
  const jwks = (await (await getKeys()).json()) as { keys: Json[] };
  const trust = (await (await getTrustKeys()).json()) as { keys: Json[] };
  assert.equal(jwks.keys.length, 2);
  assert.deepEqual(
    trust.keys,
    jwks.keys.map((k) => ({ ...k, keyId: k.kid, publicKey: `0x${Buffer.from(String(k.x), "base64url").toString("hex")}` })),
  );
  for (const k of jwks.keys) assert.deepEqual(["keyId" in k, "publicKey" in k], [false, false]);
});

test("without a signing key there is no view, and the key list still answers", async () => {
  delete process.env.VET402_RESPONSE_SIGNING_KEY;
  delete process.env.VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK;
  resetResponseSigningCacheForTests();
  assert.deepEqual(await (await getTrustKeys()).json(), { keys: [] });
  assert.equal(
    signTrustScoreView({
      type: "vet402_trust.v1", origin: "s.example", payTo: null, chain: "eip155:8453", verdict: "UNKNOWN", score: null,
      evidence: { settled: 0, delivered: 0, notDelivered: 0, resultUnseen: 0, inconclusive4xx: 0 }, asOf: "2026-12-25T00:00:00.000Z", ttlSeconds: 600,
    }),
    null,
  );
});
