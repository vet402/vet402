// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1b-off-no-db.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { adjustRecommendationWithProtect } from "@/lib/protect/request-evidence";
import { protectRankingBlendEnabled } from "@/lib/protect/config";

afterEach(() => {
  __setDbForTests(null);
  delete process.env.PROTECT_RANKING_BLEND_ENABLED;
});

test("blend off: adjustRecommendationWithProtect does not touch the database", async () => {
  process.env.PROTECT_RANKING_BLEND_ENABLED = "false";
  assert.equal(protectRankingBlendEnabled(), false);
  let executeCalls = 0;
  __setDbForTests({
    execute() {
      executeCalls += 1;
      throw new Error("protect must not query when blend is off");
    },
  } as never);
  const out = await adjustRecommendationWithProtect({
    canonicalUrl: "https://seller.example/a",
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    vet402Delivered30d: 5,
    vet402PaidAttempts30d: 5,
    vet402ResultUnseen30d: 0,
  });
  assert.equal(executeCalls, 0);
  assert.equal(out.recommendation, "ALLOW");
  assert.equal(out.protect_evidence, null);
});