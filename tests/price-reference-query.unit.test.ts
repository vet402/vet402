import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { resetResponseSigningCacheForTests } from "@/lib/signing/response-signature";
import { loadBucketAggregate } from "@/lib/price-reference/query";

function installTestKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  process.env.VET402_RESPONSE_SIGNING_KEY = der.toString("base64");
  resetResponseSigningCacheForTests();
}

test("high1: loadBucketAggregate omits inference-only listings when capability tag read fails", async () => {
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
  const body = await loadBucketAggregate(db as never, { use_bucket: "weather", network: null }, new Date("2026-12-19T00:00:00.000Z"));
  assert.ok(body);
  assert.equal(body!.listings_n, 0);
  assert.equal(body!.status, "insufficient_sample");
  assert.equal(body!.price_usd, null);
});