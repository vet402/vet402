import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AfterPayReadUnfinished } from "@/lib/after-pay/check";
import { AFTER_PAY_BUDGET_MS, paidAt, productionAfterPayAnswerDeps } from "@/lib/after-pay/deps";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

after(() => { __setDbForTests(null); setAfterResponseSchedulerForTest(null); });

test("route は上限つきの読み手を使い、上限は maxDuration より 2 秒以上短い", () => {
  const src = readFileSync("src/app/api/v1/after-pay/route.ts", "utf8");
  assert.match(src, /handleAfterPay\(request, productionAfterPayAnswerDeps\)/);
  __setDbForTests({ execute: async () => [] });
  assert.equal(productionAfterPayAnswerDeps()!.budgetMs, AFTER_PAY_BUDGET_MS);
  assert.ok(AFTER_PAY_BUDGET_MS + 2_000 <= Number(/maxDuration = (\d+)/.exec(src)![1]) * 1_000);
});

test("配達記録の枠が埋まっている時は「読み終わらなかった」になり、読みは裏で最後まで待たれる", async () => {
  __setDbForTests({ execute: async () => [] });
  let kept = 0;
  setAfterResponseSchedulerForTest(() => { kept += 1; });
  const q = { url: "https://s.example/a", method: "GET", network: "eip155:8453", endpointId: null };
  await assert.rejects(productionAfterPayAnswerDeps()!.delivery(q), AfterPayReadUnfinished);
  assert.equal(kept, 1);
});

test("ブロックの時刻は秒から ISO にする", async () => {
  const client = (() => ({ getBlock: async () => ({ timestamp: 1_766_707_702n }) })) as never;
  const got = await paidAt({ network: "eip155:8453", block: "9" } as never, client);
  assert.deepEqual(got, { state: "read", value: "2025-12-26T00:08:22.000Z" });
});
