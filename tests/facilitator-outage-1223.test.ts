// 確認役（facilitator）が判定を返さなかった時の 502 が、次に何をすればよいかを言い、その案内が本当に通ること（2026-12-23）。
// 有料チェック（芯・旧経路）・有料 find・鍵なしの超過分・RWA の Base。売り手枠・Pro は facilitator-resource-1223、
// priority-retest は priority-retest.test.ts の A14。
// Run: env -u DATABASE_URL npx tsx --test tests/facilitator-outage-1223.test.ts
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as RWA_BASE_GET } from "@/app/api/v1/rwa/paid/base/facts/[address]/route";
import { buildKeylessDailyLimitResponse } from "@/lib/keyless-daily/limit-response";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { handlePaidCheck, type PaidCheckHandlerDeps } from "@/lib/paid-check/handler";
import { handlePaidFind } from "@/lib/paid-find/handler";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { freshAccount } from "./helpers/receive-payment-signers";
import { sellerPlanWorld } from "./helpers/receive-worlds";
import { standardPaymentSignature } from "./helpers/x402-standard-client";

const ENV = ["PROXY_HEADER_SOURCE", "PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "MPP_SECRET_KEY", "SOLANA_RPC_URL", "KEYLESS_DAILY_X402", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
});
afterEach(() => {
  mock.timers.reset();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

let ip = 0;
const get = (url: string, sig?: string) =>
  new NextRequest(url, { headers: { "x-forwarded-for": `203.0.113.${++ip}`, ...(sig ? { "PAYMENT-SIGNATURE": sig } : {}) } });

type Verify = NonNullable<PaidCheckHandlerDeps["verifyPayment"]>;
const noSettle = async () => assert.fail("no settle");
/** sig が無ければ 402。verify は確認役の代わり。 */
type Door = (sig: string | undefined, verify: Verify) => Promise<Response>;

const checkUrl = "https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fshop.example%2Fx";
const check = (paymentStore: PaidCheckHandlerDeps["paymentStore"]): Door => (sig, verifyPayment) =>
  handlePaidCheck(get(checkUrl, sig), { paymentStore, verifyPayment, settlePayment: noSettle });

const DOORS: [string, number, () => Door][] = [
  ["paid check", 60, () => check(createMemoryPaymentStore())],
  ["paid check without the payment core", 60, () => check(null)],
  ["paid find", 60, () => {
    const paymentStore = createMemoryPaymentStore();
    return (sig, verifyPayment) =>
      handlePaidFind(get("https://vet402.com/api/v1/paid/find?q=weather", sig), {
        paymentStore, verifyPayment, settlePayment: noSettle, handleFind: async () => assert.fail("no answer"), paymentResolver: null,
      });
  }],
  ["key-less overage", 36, () => {
    const paymentStore = createMemoryPaymentStore();
    const url = "https://vet402.com/api/v1/decision?url=https%3A%2F%2Fshop.example%2Fx";
    return async (sig, verifyPayment) =>
      sig
        ? handleKeylessDailyOveragePayment(get(url, sig), {}, "keyless:decision", async () => assert.fail("no answer"), {
            paymentStore, verifyPayment, settlePayment: noSettle, paymentResolver: null,
          })
        : buildKeylessDailyLimitResponse(get(url), {});
  }],
  ["RWA facts on Base", 60, () => {
    const address = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
    return async (sig, verify) => {
      const fx = mock.method(globalThis, "fetch", async (url: unknown) => {
        // 期限の切れた署名はチェーンも読む。ここではチェーンも答えない。
        if (!String(url).endsWith("/x402/verify")) throw new Error("no network");
        const v = await verify({} as never, "", fetch, {} as never);
        return Response.json(v);
      });
      try {
        return await RWA_BASE_GET(get(`https://vet402.com/api/v1/rwa/paid/base/facts/${address}`, sig), { params: Promise.resolve({ address }) });
      } finally {
        fx.mock.restore();
      }
    };
  }],
];

for (const [name, floor, open] of DOORS) {
  test(`${name}: the 502 says nothing was charged and gives a next step that works`, async () => {
    const start = Math.floor(Date.now() / 1000) * 1000;
    mock.timers.enable({ apis: ["Date"], now: start });
    const door = open();
    let asked = 0;
    const down: Verify = async () => {
      asked++;
      throw new Error("facilitator down");
    };
    const terms = await door(undefined, down);
    assert.equal(terms.status, 402);
    const sig = await standardPaymentSignature(terms.headers.get("PAYMENT-REQUIRED")!, freshAccount());

    const res = await door(sig, down);
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), {
      error: "facilitator_unavailable",
      charged: false,
      detail:
        "Nothing was charged. The payment service did not give an answer. " +
        `Send the same signature again while at least ${floor} seconds are left before its validBefore. With less time left, sign again and send the new signature at once.`,
    });
    // 標準のクライアントの署名は 120 秒。ちょうど floor 秒残る時は確かめに行き、1 秒足りなければ行かない。
    mock.timers.setTime(start + (120 - floor) * 1000);
    assert.equal((await door(sig, down)).status, 502);
    assert.equal(asked, 2);
    mock.timers.setTime(start + (121 - floor) * 1000);
    const late = await door(sig, down);
    assert.equal(late.status, 402);
    assert.equal(((await late.json()) as { error: string }).error, "valid_before_too_soon");
    assert.equal(asked, 2);
    const fresh = await standardPaymentSignature(terms.headers.get("PAYMENT-REQUIRED")!, freshAccount());
    assert.equal((await door(fresh, down)).status, 502);
    assert.equal(asked, 3, "a new signature is checked again");
  });
}

// 「署名し直して」と言う前に、同時の別の要求が同じ署名を送っていないかを見る。
test("paid check: when another request with the same signature got through, the outage does not say nothing was charged", async () => {
  const store = createMemoryPaymentStore();
  const TX = "0x" + "ab".repeat(32);
  const answer = async () => Response.json({ canonical_url: "https://shop.example/x", not_in_catalog: false, recommendation: "ALLOW" });
  const common = { paymentStore: store, handleCheck: answer as unknown as PaidCheckHandlerDeps["handleCheck"], recordOverage: async () => {}, ownWalletContext: null };
  const terms = await handlePaidCheck(get(checkUrl), common);
  const sig = await standardPaymentSignature(terms.headers.get("PAYMENT-REQUIRED")!, freshAccount());
  let settles = 0;
  const res = await handlePaidCheck(get(checkUrl, sig), {
    ...common,
    verifyPayment: async () => {
      const other = await handlePaidCheck(get(checkUrl, sig), {
        ...common,
        verifyPayment: async () => ({ isValid: true }),
        settlePayment: async () => {
          settles++;
          return { kind: "settled", result: { success: true, transaction: TX, network: "eip155:8453" } };
        },
      });
      assert.equal(other.status, 200);
      throw new Error("facilitator down");
    },
    settlePayment: noSettle,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "already_settled");
  assert.equal(settles, 1);
});

test("paid check: when the payment record cannot be read after the outage, charged is unknown", async () => {
  const store = createMemoryPaymentStore();
  let reads = 0;
  const flaky = Object.assign(Object.create(store) as typeof store, {
    get: async (k: Parameters<typeof store.get>[0]) => {
      if (++reads > 1) throw new Error("db down");
      return store.get(k);
    },
  });
  const terms = await handlePaidCheck(get(checkUrl), { paymentStore: store });
  const sig = await standardPaymentSignature(terms.headers.get("PAYMENT-REQUIRED")!, freshAccount());
  const res = await handlePaidCheck(get(checkUrl, sig), {
    paymentStore: flaky,
    verifyPayment: async () => {
      throw new Error("facilitator down");
    },
    settlePayment: noSettle,
  });
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { charged: unknown }).charged, "unknown");
});

test("seller plan: the signature closed by an outage gets a 402 that says to sign again", async () => {
  const w = await sellerPlanWorld();
  const terms = (await w.unsigned()).headers.get("PAYMENT-REQUIRED")!;
  const verify = w.deps.verifyPayment;
  w.deps.verifyPayment = async () => {
    throw new Error("facilitator down");
  };
  const sig = await standardPaymentSignature(terms, freshAccount());
  assert.equal((await w.pay(sig)).status, 502);
  w.deps.verifyPayment = verify;
  const again = await w.pay(sig);
  assert.equal(again.status, 402);
  const body = (await again.json()) as { error: string; charged: unknown; detail?: string };
  assert.equal(body.error, "facilitator_unavailable");
  assert.equal(body.charged, false);
  assert.match(body.detail ?? "", /This signature is closed\. Sign again/);
  assert.equal(w.settles.length, 0);
  assert.equal((await w.pay(await standardPaymentSignature(terms, freshAccount()))).status, 200);
});
