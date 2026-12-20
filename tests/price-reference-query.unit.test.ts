import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { loadSignedPriceReference } from "@/lib/price-reference/handle";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  process.env.VET402_RESPONSE_SIGNING_KEY = der.toString("base64");
  resetResponseSigningCacheForTests();
}

test("high1: tag read failure returns temporarily_unavailable (no signed 200)", async () => {
  installTestKey();
  const db = {
    select() {
      return {
        from() {
          const fail = async () => {
            throw Object.assign(new Error("permission denied for table"), { code: "42501" });
          };
          return { innerJoin: () => ({ where: fail }), where: fail };
        },
      };
    },
  };
  const result = await loadSignedPriceReference(db as never, { use_bucket: "weather", network: null });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "temporarily_unavailable");
});

test("medium2: missing capability tag table (42P01) returns temporarily_unavailable (no signed 200)", async () => {
  installTestKey();
  const db = {
    select() {
      return {
        from() {
          const fail = async () => {
            throw Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), {
              code: "42P01",
            });
          };
          return { innerJoin: () => ({ where: fail }), where: fail };
        },
      };
    },
  };
  const result = await loadSignedPriceReference(db as never, { use_bucket: "weather", network: null });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "temporarily_unavailable");
});