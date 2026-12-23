// 2026-12-23 独立点検 低3: DB はあるのに支払いの記録の表を読めない時、メモリの置き場で支払いを受けない。
// 受けると、行が残らないまま settle し、同じ署名の再送が 2 回目の扱いになる。
// Run: env -u DATABASE_URL npx tsx --test tests/route-store-unreadable-1223.test.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { CDP_TEST_SECRET, signBasePayment } from "./helpers/receive-payment-signers";

const PAY_TO = paymentRequirements().payTo;
const ENV = {
  // つながらない宛先。この試験は DB を使わない。
  DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
  TEST_DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
  CDP_API_KEY_ID: "test-key-id",
  CDP_API_KEY_SECRET: CDP_TEST_SECRET,
  KEYLESS_DAILY_X402: "1",
  PAID_CHECK_BASE_PAYTO: PAY_TO,
};
const saved: Record<string, string | undefined> = {};
before(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("when the payment table cannot be read, a paid call is 503, nothing is verified or settled, and nobody is told to pay again", async () => {
  let sent = 0;
  const header = b64json(await signBasePayment({ amount: "2000", payTo: PAY_TO }));
  const res = await handleKeylessDailyOveragePayment(
    new NextRequest("https://vet402.com/api/v1/decision?url=https%3A%2F%2Fshop.example%2Fx", { headers: { "PAYMENT-SIGNATURE": header } }),
    {},
    "overage:decision",
    async () => Response.json({ recommendation: "ALLOW" }),
    {
      verifyPayment: async () => (sent++, { isValid: true }),
      settlePayment: async () => (sent++, { kind: "settled", result: { success: true, transaction: `0x${"aa".repeat(32)}` } }) as never,
    },
  );
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, 503, JSON.stringify(body));
  assert.equal(body.error, "temporarily_unavailable");
  assert.equal(body.charged, "unknown");
  assert.equal(body.accepts, undefined);
  assert.equal(body.recommendation, undefined);
  assert.equal(sent, 0);
});
