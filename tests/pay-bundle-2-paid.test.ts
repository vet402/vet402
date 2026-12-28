// 2026-12-28 支払いの口の答えと後片付け（まとめ 2）: 1 回ごとに払う口（有料チェック・有料の検索・RWA・鍵なしの超過分）。
// facilitator は fetch の偽物で、偽のチェーンの上で動く。外には出ない。
// Run: env -u DATABASE_URL npx tsx --test tests/pay-bundle-2-paid.test.ts
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as RWA_BASE_GET } from "../src/app/api/v1/rwa/paid/base/facts/[address]/route";
import { GET as RWA_USDG_GET } from "../src/app/api/v1/rwa/paid/facts/[address]/route";
import { __resetFactsCacheForTest, cachedFactsWith } from "../packages/rwa/cache";
import { handlePaidCheck, runWithResolveApiKeyAttemptOverrideForPaidCheckTest } from "@/lib/paid-check/handler";
import { createPaidCheckChainResolver } from "@/lib/paid-check/chain-resolver";
import { sweepPaidCheckOpenRows } from "@/lib/paid-check/open-sweep";
import { handleKeylessCheckRoute, setResolveApiKeyAttemptOverrideForTest } from "@/lib/api/keyless-check-route";
import { ledgerRouteOf, setRoutePaymentForTest } from "@/lib/paid-check/route-store";
import { handlePaidFind } from "@/lib/paid-find/handler";
import { PAID_FIND_PRICE_ATOMIC } from "@/lib/paid-find/bazaar";
import type { ApiKeyAttempt } from "@/lib/keyless-daily/gate";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { NewAuthorization } from "@/lib/payments/core/store";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { nextStepFor, setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { FakeBaseChain } from "./helpers/pro-usdc-fakes";
import { CDP_TEST_SECRET, freshAccount, newNonce, nowSec, signBasePayment, signUsdgPayment } from "./helpers/receive-payment-signers";

const WALLET = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const PAY_TO = paymentRequirements().payTo;
const SELLER = "https://shop.example/x";
const saved: Record<string, string | undefined> = {};
const ENV: Record<string, string> = {
  CDP_API_KEY_ID: "test-key-id",
  CDP_API_KEY_SECRET: CDP_TEST_SECRET,
  PROXY_HEADER_SOURCE: "generic",
  PAID_CHECK_BASE_PAYTO: PAY_TO,
  RWA_USDG_LANE: "open",
  KEYLESS_DAILY_X402: "1",
};
let realFetch: typeof fetch;
let w: { store: MemoryPaymentStore; base: FakeBaseChain; resolver: ChainResolver; settles: number; timeout: boolean; used: Set<string>; built: number };
let ip = "";
let caller = 0;

type P = { authorization?: { from: string; to: string; value: string; nonce: string; validAfter: string; validBefore: string }; permit2Authorization?: { from: string; nonce: string } };
const reply = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
async function facilitator(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
  if (!/\/(verify|settle)$/.test(path)) throw new Error(`no network in this test: ${path}`);
  const p = (JSON.parse(String(init?.body)) as { paymentPayload: { payload: P } }).paymentPayload.payload;
  const id = p.authorization?.nonce ?? p.permit2Authorization!.nonce;
  if (path.endsWith("/verify")) return w.used.has(id) ? reply({ isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used" }) : reply({ isValid: true });
  w.settles++;
  w.used.add(id);
  let tx = `0x${"ab".repeat(32)}`;
  if (p.authorization) {
    const r = w.base.use({ ...p.authorization, validAfter: Number(p.authorization.validAfter), validBefore: Number(p.authorization.validBefore) });
    if (r.ok) tx = r.tx;
  }
  return w.timeout ? reply({ error: "upstream timeout" }, 504) : reply({ success: true, transaction: tx, payer: (p.authorization ?? p.permit2Authorization!).from });
}

before(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  realFetch = globalThis.fetch;
  globalThis.fetch = facilitator as typeof fetch;
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  globalThis.fetch = realFetch;
  setRoutePaymentForTest(null);
  setPayerCodeReaderForTest(null);
});
beforeEach(async () => {
  mock.timers.reset();
  const base = new FakeBaseChain(nowSec);
  const store = createMemoryPaymentStore();
  w = { store, base, resolver: createPaidCheckChainResolver(base), settles: 0, timeout: false, used: new Set(), built: 0 };
  ip = `203.0.113.${++caller}`;
  setRoutePaymentForTest({ store, resolver: w.resolver });
  setPayerCodeReaderForTest(async () => undefined);
  __resetFactsCacheForTest();
  await cachedFactsWith(WALLET, async () => ({ address: WALLET.toLowerCase(), chain_id: 4663, r1_status: "partial" }) as never);
});

type Opts = { bearer?: boolean; nowMs?: () => number; store?: MemoryPaymentStore };
type Lane = { name: string; bodyMark: boolean; sign(account?: ReturnType<typeof freshAccount>): Promise<string>; call(sig: string | null, o?: Opts): Promise<Response> };
const headersOf = (sig: string | null, o: Opts) => ({
  "x-real-ip": ip,
  ...(sig ? { "PAYMENT-SIGNATURE": sig } : {}),
  ...(o.bearer ? { authorization: "Bearer vouch_live_not_a_key" } : {}),
});
const LANES: Lane[] = [
  {
    name: "paid/check",
    bodyMark: true,
    sign: async (account) => b64json(await signBasePayment({ amount: "2000", payTo: PAY_TO, account })),
    call: (sig, o = {}) =>
      handlePaidCheck(
        new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, { headers: headersOf(sig, o) }),
        { paymentStore: o.store ?? w.store, paymentResolver: w.resolver, handleCheck: async () => (w.built++, reply({ recommendation: "ALLOW", canonical_url: SELLER })) },
        { nowMs: o.nowMs },
      ),
  },
  {
    name: "paid/find",
    bodyMark: true,
    sign: async (account) => b64json(await signBasePayment({ amount: PAID_FIND_PRICE_ATOMIC, payTo: PAY_TO, account })),
    call: (sig, o = {}) =>
      handlePaidFind(
        new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", { headers: headersOf(sig, o) }),
        { paymentStore: o.store ?? w.store, paymentResolver: w.resolver, handleFind: async () => (w.built++, reply({ alternatives: [{ url: SELLER }] })) },
        { nowMs: o.nowMs },
      ),
  },
  {
    name: "RWA in USDC on Base",
    bodyMark: false,
    sign: async (account) => b64json(await signBasePayment({ amount: paymentRequirements().amount, payTo: PAY_TO, account })),
    call: (sig, o = {}) =>
      RWA_BASE_GET(new NextRequest(`https://vet402.com/api/v1/rwa/paid/base/facts/${WALLET}?chain=4663`, { headers: headersOf(sig, o) }), { params: Promise.resolve({ address: WALLET }) }) as Promise<Response>,
  },
  {
    name: "RWA in USDG on Robinhood Chain",
    bodyMark: false,
    sign: async (account) => b64json(await signUsdgPayment({ account })),
    call: (sig, o = {}) =>
      RWA_USDG_GET(new NextRequest(`https://vet402.com/api/v1/rwa/paid/facts/${WALLET}?chain=4663`, { headers: headersOf(sig, o) }), { params: Promise.resolve({ address: WALLET }) }) as Promise<Response>,
  },
];
const as = <T,>(kind: "rejected" | "limited", run: () => Promise<T>): Promise<T> =>
  runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
    async (): Promise<ApiKeyAttempt> =>
      kind === "rejected" ? { kind: "rejected", error: reply({ error: "invalid_api_key" }, 401) } : { kind: "unavailable", storeUnread: false },
    run,
  );
const bodyOf = async (res: Response) => (await res.clone().json()) as Record<string, unknown>;

async function refusedForKey(res: Response, status = 401, error = "invalid_api_key", charged: false | "unknown" = false) {
  const body = await bodyOf(res);
  assert.equal(res.status, status, JSON.stringify(body));
  assert.equal(body.error, error);
  assert.equal(body.charged, charged);
  if (charged) assert.doesNotMatch(String(body.message), /Nothing was charged/);
  assert.ok(typeof body.message === "string" && body.message.length > 20);
  assert.match(String(body.documentation), /^https:\/\/vet402\.com\//);
  assert.equal(body.accepts, undefined);
  for (const h of ["PAYMENT-REQUIRED", "WWW-Authenticate"]) assert.equal(res.headers.get(h), null, h);
}

for (const lane of LANES) {
  test(`${lane.name}: a key that is not valid is refused before the terms and before the payment; without a key the payment works`, async () => {
    await as("rejected", async () => {
      await refusedForKey(await lane.call(null, { bearer: true }));
      await refusedForKey(await lane.call(await lane.sign(freshAccount()), { bearer: true }));
    });
    assert.equal(w.settles, 0);
    assert.equal(w.store.ledger.size, 0);
    // 答えを作らず、支払いの行も残さない。
    assert.deepEqual([w.built, w.store.rows.size], [0, 0]);
    // 鍵なしは今までどおり。
    const terms = await lane.call(null);
    assert.equal(terms.status, 402);
    assert.ok(terms.headers.get("PAYMENT-REQUIRED"));
    const paid = await lane.call(await lane.sign(freshAccount()));
    assert.equal(paid.status, 200, JSON.stringify(await bodyOf(paid)));
    assert.equal(paid.headers.get("x-vet402-key"), null);
    assert.equal((await bodyOf(paid)).api_key, undefined);
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: too many wrong keys from one address is a 429 before the payment`, async () => {
    await as("limited", async () => {
      const res = await lane.call(await lane.sign(freshAccount()), { bearer: true });
      await refusedForKey(res, 429, "rate_limited");
      assert.ok(Number(res.headers.get("Retry-After")) > 0);
    });
    assert.equal(w.settles, 0);
  });

  test(`${lane.name}: a payment made before returns its answer with a key that is not valid, and says that the key was not used`, async () => {
    const sig = await lane.sign(freshAccount());
    assert.equal((await lane.call(sig)).status, 200);
    const again = await as("rejected", () => lane.call(sig, { bearer: true }));
    const body = await bodyOf(again);
    assert.equal(again.status, 200, JSON.stringify(body));
    assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(again.headers.get("x-vet402-key"), "invalid");
    if (lane.bodyMark) assert.deepEqual([(body.api_key as { status: string }).status, (body.api_key as { used: boolean }).used], ["invalid", false]);
    else assert.equal(body.api_key, undefined, "the body is what X-Facts-Hash covers");
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: the key check fails; a payment made before still returns its answer`, async () => {
    const sig = await lane.sign(freshAccount());
    assert.equal((await lane.call(sig)).status, 200);
    const again = await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
      async () => {
        throw new Error("db down");
      },
      () => lane.call(sig, { bearer: true }),
    );
    assert.equal(again.status, 200, JSON.stringify(await bodyOf(again)));
    assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: a payment recorded and not sent is not sent with a key that is not valid, and works without the key`, async () => {
    const sig = await lane.sign(freshAccount());
    const claim = w.store.claim.bind(w.store);
    w.store.claim = async () => {
      throw new Error("db down");
    };
    assert.equal((await lane.call(sig)).status, 503);
    w.store.claim = claim;
    assert.equal(w.settles, 0);
    // 行はもうある。この要求は送らないが、同じ署名の別の要求が送ったかは言い切れない。
    await as("rejected", async () => refusedForKey(await lane.call(sig, { bearer: true }), 401, "invalid_api_key", "unknown"));
    assert.equal(w.settles, 0);
    assert.equal((await lane.call(sig)).status, 200);
    assert.equal(w.settles, 1);
  });
}

for (const lane of LANES) {
  test(`${lane.name}: the same payment is settled by another request while the key is read; the answer is the result, not "nothing was charged"`, async () => {
    const sig = await lane.sign(freshAccount());
    const res = await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(
      async (): Promise<ApiKeyAttempt> => {
        const other = await runWithResolveApiKeyAttemptOverrideForPaidCheckTest(null, () => lane.call(sig));
        assert.equal(other.headers.get("X-Payment-Status"), "settled");
        return { kind: "rejected", error: reply({ error: "invalid_api_key" }, 401) };
      },
      () => lane.call(sig, { bearer: true }),
    );
    assert.equal(res.status, 200, JSON.stringify(await bodyOf(res)));
    assert.deepEqual([res.headers.get("X-Payment-Status"), res.headers.get("x-vet402-key"), w.settles], ["already_settled", "invalid", 1]);
  });
}

test("an answer without a payment does not call itself the result of a payment", async () => {
  await as("rejected", async () => {
    let res = await LANES[0]!.call(null, { bearer: true });
    for (let i = 0; i < 70 && res.status !== 429; i++) res = await LANES[0]!.call(null, { bearer: true });
    assert.equal(res.status, 429);
    assert.doesNotMatch(JSON.stringify(await bodyOf(res)), /result of the payment/);
  });
});

test("GET /api/v1/check past the free calls: the paid answer says that the key was not valid, as the free answer does", async () => {
  const pay = async (bearer: boolean) =>
    handleKeylessCheckRoute(
      new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(SELLER)}`, { headers: headersOf(await LANES[0]!.sign(freshAccount()), { bearer }) }),
      "rest:check",
      async () => reply({ recommendation: "ALLOW", canonical_url: SELLER }),
    );
  setResolveApiKeyAttemptOverrideForTest(async () => ({ kind: "rejected", error: reply({ error: "invalid_api_key" }, 401) }));
  try {
    const res = await pay(true);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(res.headers.get("X-Payment-Status"), "settled");
    assert.equal(res.headers.get("x-vet402-key"), "invalid");
    assert.equal((await pay(false)).headers.get("x-vet402-key"), null);
  } finally {
    setResolveApiKeyAttemptOverrideForTest(null);
  }
});

for (const lane of LANES.slice(0, 2)) {
  test(`${lane.name}: a payment that landed and has no row yet returns its answer with a key that is not valid`, async () => {
    const sig = await lane.sign(freshAccount());
    const a = (JSON.parse(Buffer.from(sig, "base64").toString("utf8")) as { payload: P }).payload.authorization!;
    w.base.use({ ...a, validAfter: Number(a.validAfter), validBefore: Number(a.validBefore) });
    w.used.add(a.nonce);
    const res = await as("rejected", () => lane.call(sig, { bearer: true }));
    assert.equal(res.status, 200, JSON.stringify(await bodyOf(res)));
    assert.equal(res.headers.get("x-vet402-key"), "invalid");
    assert.equal(w.settles, 0);
  });

  for (const [code, reason] of [[undefined, "signature_does_not_match_from"], ["0x6080604052", "contract_wallet_not_supported"]] as const) {
    test(`${lane.name}: ${reason} comes with the next step, and the signed terms stay the same`, async () => {
      setPayerCodeReaderForTest(async () => code);
      const payment = JSON.parse(Buffer.from(await lane.sign(freshAccount()), "base64").toString("utf8")) as { payload: P };
      payment.payload.authorization!.from = freshAccount().address;
      const res = await lane.call(b64json(payment));
      const body = await bodyOf(res);
      assert.equal(res.status, 402);
      assert.equal(body.error, reason);
      assert.equal(body.detail, nextStepFor(reason));
      assert.equal(body.charged, false);
      const terms = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8")) as Record<string, unknown>;
      assert.equal(terms.detail, undefined);
    });
  }

  test(`${lane.name}: out of time before the payment is sent says charged false when no row exists`, async () => {
    let t = 0;
    const slow = await lane.call(await lane.sign(freshAccount()), { nowMs: () => (t += 50_000) });
    const body = await bodyOf(slow);
    assert.equal(body.error, "too_slow_retry", JSON.stringify(body));
    assert.equal(body.charged, false);
    assert.equal(w.settles, 0);
  });

  test(`${lane.name}: out of time while another request may have sent the same payment does not say charged false`, async () => {
    const sig = await lane.sign(freshAccount());
    const claim = w.store.claim.bind(w.store);
    w.store.claim = async () => {
      throw new Error("db down");
    };
    await lane.call(sig);
    w.store.claim = claim;
    // 開いた行がある再送。読んだ後に、同じ署名の別の要求が送ったかもしれない。
    let t = 0;
    const late = await bodyOf(await lane.call(sig, { nowMs: () => (t += 50_000) }));
    assert.equal(late.error, "too_slow_retry", JSON.stringify(late));
    assert.equal(late.charged, "unknown");
    // 新しい署名でも、行を読み直せなければ言い切らない。
    const get = w.store.get.bind(w.store);
    let reads = 0;
    w.store.get = async (k) => {
      if (++reads > 1) throw new Error("db down");
      return get(k);
    };
    t = 0;
    const unread = await bodyOf(await lane.call(await lane.sign(freshAccount()), { nowMs: () => (t += 50_000) }));
    assert.equal(unread.charged, "unknown", JSON.stringify(unread));
  });
}

const openRow = (over: Partial<NewAuthorization> = {}): NewAuthorization => ({
  network: "eip155:8453", payer: freshAccount().address.toLowerCase(), nonce: newNonce(), authHash: "h", payTo: PAY_TO.toLowerCase(),
  asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", valueAtomic: "2000", validAfter: 0, validBefore: nowSec() + 600, product: "paid_check",
  bindingKind: "target", bindingValue: "GET https://vet402.com/api/v1/paid/check?url=x", facilitator: "cdp", ...over,
});
const ledgerFor = async (row: { bindingValue: string; payer: string }) => ({ rail: "x402" as const, payer: row.payer, route: ledgerRouteOf(row.bindingValue), isOwnWallet: false });

test("the five-minute sweep also settles an open paid/find row that landed on chain, under its own ledger route", async () => {
  const account = freshAccount();
  const signed = await signBasePayment({ amount: PAID_FIND_PRICE_ATOMIC, payTo: PAY_TO, account });
  const a = (signed.payload as { authorization: NonNullable<P["authorization"]> }).authorization;
  await w.store.insertReceived(openRow({ payer: a.from.toLowerCase(), nonce: a.nonce, valueAtomic: a.value, validBefore: Number(a.validBefore), product: "paid_find", bindingValue: "GET https://vet402.com/api/v1/paid/find?q=weather" }));
  w.base.use({ ...a, validAfter: Number(a.validAfter), validBefore: Number(a.validBefore) });
  const out = await sweepPaidCheckOpenRows({ store: w.store, resolver: w.resolver, ledgerFor });
  assert.deepEqual([out.examined, out.settled], [1, 1]);
  assert.deepEqual([...w.store.ledger.values()].map((l) => l.route), ["paid:find"]);
  assert.equal(w.settles, 0);
});

test("the five-minute sweep goes round: rows that stay open do not keep the later ones from being read", async () => {
  const rows = Array.from({ length: 7 }, () => openRow());
  for (const r of rows) await w.store.insertReceived(r);
  const seen: string[] = [];
  const resolver: ChainResolver = {
    resolve: async (r) => {
      seen.push(r.nonce);
      if (seen.length === 2) throw new Error("rpc down");
      return { kind: "open" };
    },
  };
  let t = nowSec() * 1000;
  for (let i = 0; i < 4; i++) {
    t += 300_000;
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: t });
    await sweepPaidCheckOpenRows({ store: w.store, resolver, ledgerFor, maxRows: 2 });
  }
  assert.equal(new Set(seen).size, 7, "each open row is read once before any row is read twice");
});
