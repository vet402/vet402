import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSignedPriceReference } from "@/lib/price-reference/handle";

test("medium5: loadSignedPriceReference maps loadBucketAggregate failures to temporarily_unavailable", async () => {
  const brokenDb = {
    select() {
      return {
        from() {
          const fail = async () => {
            throw new Error("connection reset");
          };
          return { innerJoin: () => ({ where: fail }), where: fail };
        },
      };
    },
  };
  const result = await loadSignedPriceReference(brokenDb as never, {
    use_bucket: "weather",
    network: null,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "temporarily_unavailable");
});