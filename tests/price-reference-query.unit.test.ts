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
  const forecast = {
    id: "ep-forecast",
    resourceUrl: "https://vendor.example/v1/weather/forecast",
    description: null,
    network: "eip155:8453",
  };
  let selectPass = 0;
  const db = {
    select() {
      return {
        from() {
          return {
            where: async () => {
              selectPass += 1;
              if (selectPass === 1) return [forecast];
              throw Object.assign(new Error("permission denied for table"), { code: "42501" });
            },
          };
        },
      };
    },
  };
  const result = await loadSignedPriceReference(db as never, { use_bucket: "weather", network: null });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "temporarily_unavailable");
});