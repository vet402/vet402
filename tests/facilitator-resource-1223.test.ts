// 2026-12-23 本番の障害: 402 の説明が 500 字を超え、公式クライアントがそのまま返した resource を CDP に渡したため、
// 売り手枠と Pro が全部 502 になった。ここでは CDP の振る舞い（本番の実測: 500 字まで判定・501 字から判定なし）を偽の fetch で再現し、
// 本物の verifyPayment / settlePayment を通す。
// Run: env -u DATABASE_URL npx tsx --test tests/facilitator-resource-1223.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { mergePayload, settlePayment, verifyPayment } from "@/lib/x402/cdp-facilitator";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { settlePayment as dexterSettle, verifyPayment as dexterVerify, type PaymentPayload } from "../packages/rwa/x402";
import { paymentRequired } from "@/lib/x402/base-usdc";
import { paidCheckDiscovery } from "@/lib/paid-check/bazaar";
import { paidFindDiscovery } from "@/lib/paid-find/bazaar";
import { handlePaidFind } from "@/lib/paid-find/handler";
import { priorityRetestX402Body } from "@/lib/observatory/priority-retest-intake";
import { FACILITATOR_UNAVAILABLE_SIGN_AGAIN_DETAIL } from "@/lib/x402/next-step";
import { NextRequest } from "next/server";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { overageResource } from "@/lib/keyless-daily/x402-response";
import { sellerPlanResourceUrl } from "@/lib/billing/seller-plan-terms";
import { freshAccount } from "./helpers/receive-payment-signers";
import { keylessWorld, proWorld, read, sellerPlanWorld, type ReceiveWorld } from "./helpers/receive-worlds";
import { standardPaymentSignature } from "./helpers/x402-standard-client";

const DESCRIPTION_MAX = 500;
const PAY_ADDR = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const saved = { id: process.env.CDP_API_KEY_ID, secret: process.env.CDP_API_KEY_SECRET };
process.env.CDP_API_KEY_ID = "test";
process.env.CDP_API_KEY_SECRET = privateKey.export({ type: "sec1", format: "pem" }).toString();
setPayerCodeReaderForTest(async () => undefined);
after(() => {
  setPayerCodeReaderForTest(null);
  for (const [k, v] of [["CDP_API_KEY_ID", saved.id], ["CDP_API_KEY_SECRET", saved.secret]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

type Sent = { path: string; description: string; url?: string };
function fakeCdp(sent: Sent[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const { paymentPayload } = JSON.parse(String(init.body));
    const description = String(paymentPayload.resource?.description ?? "");
    const path = String(url).split("/").pop()!;
    sent.push({ path, description, url: paymentPayload.resource?.url });
    if (description.length > DESCRIPTION_MAX) return Response.json({ errorType: "invalid_request" }, { status: 400 });
    return path === "verify"
      ? Response.json({ isValid: true })
      : Response.json({ success: false, errorReason: "insufficient_funds", transaction: "" });
  }) as unknown as typeof fetch;
}

/** 本物の verify / settle。通信だけを偽の CDP に替える。 */
function through(sent: Sent[]) {
  const cdp = fakeCdp(sent);
  return {
    verifyPayment: ((p, u, _f, r, m) => verifyPayment(p, u, cdp, r, m)) as typeof verifyPayment,
    settlePayment: ((p, u, _f, r, m) => settlePayment(p, u, cdp, r, m)) as typeof settlePayment,
  };
}

const DOORS: [string, (sent: Sent[]) => Promise<ReceiveWorld>][] = [
  ["seller plan", async (sent) => {
    const w = await sellerPlanWorld();
    Object.assign(w.deps, through(sent));
    return w;
  }],
  ["Pro", (sent) => proWorld("settled", through(sent))],
  ["key-less Pro", (sent) => keylessWorld("settled", through(sent))],
];

const withDescription = (header: string, n: number) => {
  const p = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  p.resource = { ...p.resource, description: "x".repeat(n) };
  return Buffer.from(JSON.stringify(p)).toString("base64");
};

for (const [name, make] of DOORS) {
  test(`${name}: the 402 description fits the facilitator's limit`, async () => {
    const w = await make([]);
    const terms = JSON.parse(Buffer.from((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
    assert.ok(terms.resource.description.length <= DESCRIPTION_MAX, `${terms.resource.description.length}`);
  });

  for (const n of [null, 501, 5000]) {
    test(`${name}: a buyer that echoes ${n === null ? "the 402's own resource" : `a ${n}-character description`} gets the facilitator's answer, not 502`, async () => {
      const sent: Sent[] = [];
      const w = await make(sent);
      const header = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, freshAccount());
      const res = await w.pay(n === null ? header : withDescription(header, n));
      const body = await read(res);
      assert.equal(res.status, 402, JSON.stringify(body));
      assert.equal(body.error, "insufficient_funds");
      assert.equal(body.charged, false);
      assert.deepEqual(sent.map((s) => s.path), ["verify", "settle"]);
      for (const s of sent) assert.ok(s.description.length <= DESCRIPTION_MAX && !s.description.startsWith("xxx"));
    });
  }

  test(`${name}: when the facilitator gives no verdict, the 502 says what is known about the charge and what to do next`, async () => {
    const down = (async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch;
    const w = name === "Pro"
      ? await proWorld("settled", { verifyPayment: ((p, u, _f, r, m) => verifyPayment(p, u, down, r, m)) as typeof verifyPayment })
      : name === "seller plan" ? await sellerPlanWorld() : await keylessWorld("settled", { verifyPayment: ((p, u, _f, r, m) => verifyPayment(p, u, down, r, m)) as typeof verifyPayment });
    if ("deps" in w && name === "seller plan") {
      Object.assign(w.deps as object, { verifyPayment: ((p, u, _f, r, m) => verifyPayment(p, u, down, r, m)) as typeof verifyPayment });
    }
    const header = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, freshAccount());
    const res = await w.pay(header);
    const body = await read(res);
    assert.equal(res.status, 502);
  // 売り手枠は行を閉じてから答えるので「課金していない」と言える。Pro の2つの口は、同じ署名のもう1本が
  // 後から送ることがあるので「不明」と言い、同じ署名でもう一度聞かせる（2026-12-26 二重課金の直し）。
    const closes = name === "seller plan";
    assert.equal(body.charged, closes ? false : "unknown");
    if (closes) {
      assert.match(body.detail ?? "", /^Nothing was charged\./);
      assert.match(body.detail ?? "", /This signature is closed\. Sign again/);
      assert.doesNotMatch(body.detail ?? "", /same signature/i);
    } else {
      assert.doesNotMatch(body.detail ?? "", /Nothing was charged/i);
      assert.match(body.detail ?? "", /^Do not pay again\. Send the same PAYMENT-SIGNATURE to read the result/);
    }
  // 案内どおりにすると本当に通るか。同じ署名をもう一度送ると、確かめに行く口は 502、行を閉じた口（売り手枠）は 402。
    const resent = await w.pay(header);
    assert.equal(resent.status, closes ? 402 : 502);
    if (closes) {
      const fresh = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, freshAccount());
      assert.equal((await w.pay(fresh)).status, 502, "a new signature reaches the payment service again");
    }
  });
}

test("every other paid route's own 402 description fits too", () => {
  const url = "https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fshop.example%2F";
  const all = [
    paymentRequired(url).resource.description,
    (paidCheckDiscovery(url).resource as { description: string }).description,
    (paidFindDiscovery(url).resource as { description: string }).description,
    priorityRetestX402Body(url, "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986").resource.description,
  ];
  for (const d of all) assert.ok(d.length <= DESCRIPTION_MAX, `${d.length}: ${d.slice(0, 60)}`);
});

// 買い手の書いた resource は URL も説明も渡さない（2026-12-23）。URL には調べた財布のアドレスが入る。
test("mergePayload drops payer extensions and keeps only vet402 bazaar", () => {
  const payer = {
    x402Version: 2,
    accepted: {},
    payload: {},
    extensions: { bazaar: { evil: true }, note: "x".repeat(100) },
  } as never;
  const url = "https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fshop.example";
  const discovery = paidCheckDiscovery(url);
  const discovered = mergePayload(payer, url, { discovery });
  assert.deepEqual(Object.keys((discovered.extensions ?? {}) as object), ["bazaar"]);
  const off = mergePayload(payer, url, { bazaar: false });
  assert.equal(off.extensions, undefined);
});

test("Dexter (USDG): neither the payer's URL nor the payer's description is forwarded", async () => {
  for (const url of ["https://vet402.com/api/v1/rwa/paid/facts/0xE9B08727131E34010b34006c660D4c1B436EC25f", "https://elsewhere.example/x?q=1", "", undefined]) {
    const sent: Sent[] = [];
    const payment = { x402Version: 2, payload: {}, resource: { url, description: "x".repeat(5000) } } as unknown as PaymentPayload;
    await dexterVerify(payment, fakeCdp(sent));
    await dexterSettle(payment, fakeCdp(sent));
    assert.deepEqual(sent, ["verify", "settle"].map((path) => ({ path, description: "vet402 RWA facts", url: "https://vet402.com/api/v1/rwa/paid/facts" })));
  }
});

test("Dexter (USDG): only resource changes, and a payload without one is sent as it came", async () => {
  const bodies: Record<string, unknown>[] = [];
  const capture = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)).paymentPayload);
    return Response.json({ isValid: true });
  }) as unknown as typeof fetch;
  const plain = { x402Version: 2, accepted: { amount: "10000" }, payload: { signature: "0x12", permit2Authorization: { nonce: "7" } } };
  await dexterVerify(plain as unknown as PaymentPayload, capture);
  await dexterVerify({ ...plain, resource: { url: "https://elsewhere.example/" } } as unknown as PaymentPayload, capture);
  assert.deepEqual(bodies[0], plain);
  const { resource: _ours, ...rest } = bodies[1]!;
  void _ours;
  assert.deepEqual(rest, plain);
});

test("privacy policy: what CDP and Dexter receive matches what the code sends", () => {
  const text = readFileSync("src/app/legal/privacy/page.tsx", "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, " ").replace(/<\/?code>/g, "").replace(/\{" "\}/g, " ").replace(/\s+/g, " ");
  assert.doesNotMatch(text, /passed as the paying client sent it/);
  assert.match(text, /vet402 writes that URL itself and does not pass on the URL or the description the client sent\./);
  assert.match(text, /a fixed vet402 URL in place of the one the client sent/);
  assert.match(text, /There are three cases where the URL says more\. .* wallet address you looked up\. .* names the seller host\. .* path holds that id, which identifies the listing being checked\./);
  assert.match(text, /Coinbase Developer Platform\W.{0,400}payment nonce, the time limits, the amount/);
  const decision = `https://vet402.com/api/v1/resources/${"ab".repeat(32)}/decision`;
  assert.equal(overageResource(`${decision}?url=secret`).url, decision, "the id stays in the path, the query is dropped");
  assert.match(sellerPlanResourceUrl("shop.example"), /shop\.example/);
  // 文の根拠: 既定の経路（RWA の Base）も、買い手の resource でなく呼び手が渡す vet402 の URL を送る。
  const mine = "https://vet402.com/api/v1/rwa/paid/base/facts/0xE9B08727131E34010b34006c660D4c1B436EC25f";
  const payer = { x402Version: 2, accepted: {}, payload: {}, resource: { url: "https://elsewhere.example/?q=1", description: "mine" } } as never;
  for (const merge of [{}, { bazaar: false }, { discovery: paidCheckDiscovery(`${mine}?url=secret`) }]) {
    const merged = mergePayload(payer, mine, merge).resource as { url: string; description?: string };
    assert.equal(merged.url, mine);
    assert.notEqual(merged.description, "mine");
  }
});

test("paid find forwards vet402 discovery URL to the facilitator, not the payer echo", async () => {
  const savedPay = process.env.PAID_CHECK_BASE_PAYTO;
  process.env.PAID_CHECK_BASE_PAYTO = PAY_ADDR;
  const sent: Sent[] = [];
  const cdp = through(sent);
  const url = "https://vet402.com/api/v1/paid/find?q=weather";
  const terms = await handlePaidFind(new NextRequest(url), {
    paymentStore: createMemoryPaymentStore(),
    handleFind: async () => Response.json({ hits: [] }),
  });
  assert.equal(terms.status, 402);
  const header = await standardPaymentSignature(terms.headers.get("PAYMENT-REQUIRED")!, freshAccount());
  await handlePaidFind(new NextRequest(url, { headers: { "PAYMENT-SIGNATURE": header } }), {
    paymentStore: createMemoryPaymentStore(),
    handleFind: async () => Response.json({ hits: [] }),
    ...cdp,
    settlePayment: async () => ({ kind: "failed", result: { success: false, errorReason: "insufficient_funds", transaction: "" } }) as never,
  });
  const expected = (paidFindDiscovery(url).resource as { url: string }).url;
  for (const s of sent) assert.equal(s.url, expected, JSON.stringify(sent));
  if (savedPay === undefined) delete process.env.PAID_CHECK_BASE_PAYTO;
  else process.env.PAID_CHECK_BASE_PAYTO = savedPay;
});

test("priority retest 402 uses a vet402 URL that fits the facilitator limit", () => {
  const body = priorityRetestX402Body("https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fshop.example", PAY_ADDR);
  assert.ok(body.resource.description.length <= DESCRIPTION_MAX);
  assert.match(body.resource.url, /^https:\/\/vet402\.com\//);
});

test("seller plan: facilitator outage 402 detail matches the sign-again copy", async () => {
  const w = await sellerPlanWorld();
  const terms = (await w.unsigned()).headers.get("PAYMENT-REQUIRED")!;
  w.deps.verifyPayment = async () => {
    throw new Error("facilitator down");
  };
  const sig = await standardPaymentSignature(terms, freshAccount());
  await w.pay(sig);
  const again = await w.pay(sig);
  assert.equal(again.status, 402);
  const body = (await read(again)) as { detail?: string };
  assert.equal(body.detail, FACILITATOR_UNAVAILABLE_SIGN_AGAIN_DETAIL);
});
