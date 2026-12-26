// 2026-12-23 監査 高2: 1 回ごとに払う 3 つの口（鍵なしの超過分・RWA の Base・RWA の USDG）で、正しく払った人が
// 二重に取られず、同じ署名の再送で必ず答えを受け取り、払っていない人には中身が出ない。
// facilitator は fetch の偽物で、偽のチェーンの上で実行する。外には出ない。
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import type { PrivateKeyAccount } from "viem/accounts";
import { GET as RWA_BASE_GET } from "../src/app/api/v1/rwa/paid/base/facts/[address]/route";
import { GET as RWA_USDG_GET } from "../src/app/api/v1/rwa/paid/facts/[address]/route";
import { __resetFactsCacheForTest, cachedFactsWith } from "../packages/rwa/cache";
import { paymentRequirements as usdgTerms } from "../packages/rwa/x402";
import { createPaidCheckChainResolver } from "@/lib/paid-check/chain-resolver";
import { ledgerRouteOf, setRoutePaymentForTest } from "@/lib/paid-check/route-store";
import { createUsdgChainResolver } from "@/lib/paid-check/usdg-chain-resolver";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import type { ChainResolver } from "@/lib/payments/core/resolve";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { FakeUsdgChain } from "./helpers/fake-usdg-chain";
import { FakeBaseChain } from "./helpers/pro-usdc-fakes";
import { CDP_TEST_SECRET, freshAccount, newNonce, nowSec, signBasePayment, signUsdgPayment } from "./helpers/receive-payment-signers";

const WALLET = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const OTHER_WALLET = "0x2222222222222222222222222222222222222222";
const PAY_TO = paymentRequirements().payTo;
/** settle の返し方。executed は「偽のチェーンで動いた」。 */
type Mode =
  | "settled"
  | "executed_then_timeout"
  | "executed_then_failed"
  | "failed_after_broadcast_not_executed"
  | "insufficient"
  | "slow_settled";

const saved: Record<string, string | undefined> = {};
const ENV = {
  CDP_API_KEY_ID: "test-key-id",
  CDP_API_KEY_SECRET: CDP_TEST_SECRET,
  KEYLESS_DAILY_X402: "1",
  PROXY_HEADER_SOURCE: "generic",
  PAID_CHECK_BASE_PAYTO: PAY_TO,
};
let realFetch: typeof fetch;

type World = {
  store: MemoryPaymentStore;
  settles: number;
  verifies: number;
  mode: Mode;
  /** verify が「使用済み」と言う時の語。 */
  usedReason: string;
  base: FakeBaseChain;
  usdg: FakeUsdgChain;
  resolver: ChainResolver;
};
let w: World;
/** 未知の署名をチェーンで読む回数は IP ごとに毎分 10 回まで。試験ごとに別の呼び手にする。 */
let ip = "";
let caller = 0;

function newWorld(): World {
  const base = new FakeBaseChain(nowSec);
  const usdg = new FakeUsdgChain(nowSec);
  const onBase = createPaidCheckChainResolver(base);
  const onUsdg = createUsdgChainResolver(usdg.rpc);
  return {
    store: createMemoryPaymentStore(),
    settles: 0,
    verifies: 0,
    mode: "settled",
    usedReason: "invalid_exact_evm_nonce_already_used",
    base,
    usdg,
    resolver: { resolve: (a) => (a.network === "eip155:4663" ? onUsdg : onBase).resolve(a) },
  };
}

type Payload = {
  authorization?: { from: string; to: string; value: string; nonce: string; validAfter: string; validBefore: string };
  permit2Authorization?: { from: string; nonce: string; deadline: string; permitted: { amount: string }; witness: { to: string } };
};

function consumed(p: Payload): boolean {
  return p.authorization
    ? w.base.consumed(p.authorization.from, p.authorization.nonce)
    : w.usdg.consumed(p.permit2Authorization!.from, BigInt(p.permit2Authorization!.nonce));
}

function execute(p: Payload): string | null {
  if (consumed(p)) return null;
  if (p.authorization) {
    const a = p.authorization;
    const r = w.base.use({ ...a, validAfter: Number(a.validAfter), validBefore: Number(a.validBefore) });
    return r.ok ? r.tx : null;
  }
  const a = p.permit2Authorization!;
  if (nowSec() > Number(a.deadline)) return null;
  const tx = `0x${randomBytes(32).toString("hex")}`;
  w.usdg.use({ payer: a.from, nonce: BigInt(a.nonce), to: a.witness.to, value: BigInt(a.permitted.amount), tx });
  return tx;
}

const reply = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

async function facilitator(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
  if (!/\/(verify|settle)$/.test(path)) throw new Error(`no network in this test: ${path}`);
  const payload = (JSON.parse(String(init?.body)) as { paymentPayload: { payload: Payload } }).paymentPayload.payload;
  if (path.endsWith("/verify")) {
    w.verifies++;
    return consumed(payload) ? reply({ isValid: false, invalidReason: w.usedReason }) : reply({ isValid: true });
  }
  w.settles++;
  const fail = (errorReason: string) => reply({ success: false, errorReason, transaction: "" });
  const from = (payload.authorization ?? payload.permit2Authorization!).from;
  switch (w.mode) {
    case "insufficient":
      return fail(payload.authorization ? "insufficient_funds" : "permit2_insufficient_balance");
    case "failed_after_broadcast_not_executed":
      return fail("invalid_exact_evm_transaction_failed");
    case "executed_then_failed":
      execute(payload);
      return fail("invalid_exact_evm_transaction_failed");
    case "executed_then_timeout":
      execute(payload);
      return reply({ error: "upstream timeout" }, 504);
    case "slow_settled":
      await new Promise((r) => setTimeout(r, 40));
  }
  const tx = execute(payload);
  return tx ? reply({ success: true, transaction: tx, payer: from }) : fail("invalid_exact_evm_nonce_already_used");
}

type SignInput = { account?: PrivateKeyAccount; nonce?: `0x${string}`; until?: number };
type Lane = {
  name: string;
  ledgerRoute: string;
  minValidity: number;
  sign(input?: SignInput): Promise<string>;
  /** other: 別の問い（別の URL・別の財布）。 */
  pay(header: string, other?: boolean): Promise<Response>;
  /** 答えを作れない状態にする。数え方は 3 つの口で同じ芯なので、偽物で作れる口だけに持たせる。 */
  breakAnswer?(on: boolean): void;
  /** 答えの中身が入っているか。 */
  hasContent(body: Record<string, unknown>): boolean;
};

const rwa = (get: typeof RWA_BASE_GET, path: string) => (header: string, other?: boolean) => {
  const address = other ? OTHER_WALLET : WALLET;
  return get(new NextRequest(`https://vet402.com${path}/${address}?chain=4663`, { headers: { "PAYMENT-SIGNATURE": header, "x-real-ip": ip } }), {
    params: Promise.resolve({ address }),
  }) as Promise<Response>;
};
const signBase = (amount: string) => async (i: SignInput = {}) =>
  b64json(await signBasePayment({ amount, payTo: PAY_TO, account: i.account, nonce: i.nonce, validBefore: i.until }));

let overageDown = false;

const LANES: Lane[] = [
  {
    name: "keyless overage",
    ledgerRoute: "overage:decision",
    minValidity: 36,
    sign: signBase("2000"),
    pay(header, other) {
      const target = encodeURIComponent(other ? "https://other.example/x" : "https://shop.example/x");
      return handleKeylessDailyOveragePayment(
        new NextRequest(`https://vet402.com/api/v1/decision?url=${target}`, { headers: { "PAYMENT-SIGNATURE": header, "x-real-ip": ip } }),
        {},
        "overage:decision",
        async () => (overageDown ? reply({ error: "temporarily_unavailable" }, 503) : reply({ recommendation: "ALLOW", canonical_url: target })),
        { paymentStore: w.store, paymentResolver: w.resolver, sleep: (ms) => new Promise((r) => setTimeout(r, ms / 50)) },
      );
    },
    breakAnswer: (on) => void (overageDown = on),
    hasContent: (b) => b.recommendation !== undefined,
  },
  {
    name: "RWA in USDC on Base",
    ledgerRoute: "rwa:paid:base",
    minValidity: 60,
    sign: signBase("10000"),
    pay: rwa(RWA_BASE_GET, "/api/v1/rwa/paid/base/facts"),
    hasContent: (b) => b.r1_status !== undefined,
  },
  {
    name: "RWA in USDG on Robinhood Chain",
    ledgerRoute: "rwa:paid:usdg",
    minValidity: 60,
    sign: async (i = {}) =>
      b64json(await signUsdgPayment({ account: i.account, nonce: i.nonce ? BigInt(i.nonce) : undefined, deadline: i.until })),
    pay: rwa(RWA_USDG_GET as typeof RWA_BASE_GET, "/api/v1/rwa/paid/facts"),
    hasContent: (b) => b.r1_status !== undefined,
  },
];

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
  process.env.RWA_USDG_LANE = "open";
  mock.timers.reset();
  w = newWorld();
  ip = `198.51.100.${++caller}`;
  setRoutePaymentForTest({ store: w.store, resolver: w.resolver });
  setPayerCodeReaderForTest(async () => undefined);
  await fillFacts();
});
async function fillFacts() {
  __resetFactsCacheForTest();
  for (const a of [WALLET, OTHER_WALLET]) {
    await cachedFactsWith(a, async () => ({ address: a.toLowerCase(), chain_id: 4663, r1_status: "partial" }) as never);
  }
}
/** サーバーの時計を進める。 */
async function later(seconds: number) {
  const now = Date.now() + seconds * 1000;
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now });
  await fillFacts();
}

async function read(lane: Lane, res: Response) {
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body, content: lane.hasContent(body), header: res.headers.get("X-Payment-Status"), at: JSON.stringify(body).slice(0, 300) };
}
/** 払った人に、もう一度払えと読める答えを返していない。 */
function notAskedToPayAgain(r: Awaited<ReturnType<typeof read>>) {
  assert.notEqual(r.status, 402, r.at);
  assert.equal(r.body.accepts, undefined, r.at);
  assert.notEqual(r.body.charged, false, r.at);
}

for (const lane of LANES) {
  test(`${lane.name}: the answer was lost; the same signature gets it again, also after the deadline, and is settled once`, async () => {
    const header = await lane.sign();
    const first = await read(lane, await lane.pay(header));
    assert.equal(first.status, 200, first.at);
    assert.equal(first.header, "settled");
    for (const wait of [0, 70, 600]) {
      await later(wait);
      const again = await read(lane, await lane.pay(header));
      notAskedToPayAgain(again);
      assert.equal(again.status, 200, again.at);
      assert.equal(again.content, true);
      assert.equal(again.header, "already_settled");
    }
    assert.equal(w.settles, 1);
    assert.deepEqual([...w.store.ledger.values()].map((l) => l.route), [lane.ledgerRoute]);
  });

  test(`${lane.name}: settle timed out after the money moved; the answer comes at once and on every resend`, async () => {
    w.mode = "executed_then_timeout";
    const header = await lane.sign();
    const first = await read(lane, await lane.pay(header));
    assert.equal(first.content, true, first.at);
    assert.equal(first.header, "unknown");
    await later(70);
    const again = await read(lane, await lane.pay(header));
    assert.equal(again.content, true, again.at);
    assert.equal(again.header, "already_settled");
    assert.equal(w.settles, 1);
    assert.equal(w.store.ledger.size, 1);
  });

  test(`${lane.name}: settle said failed after the money moved; the chain is read and the answer is given`, async () => {
    w.mode = "executed_then_failed";
    const r = await read(lane, await lane.pay(await lane.sign()));
    notAskedToPayAgain(r);
    assert.equal(r.content, true, r.at);
    assert.equal(w.store.ledger.size, 1);
  });

  test(`${lane.name}: settle said failed and the chain cannot be read; 202 without new terms, then the resend gives the answer`, async () => {
    w.mode = "executed_then_failed";
    w.base.faults.add("latestBlock");
    w.usdg.down = true;
    const header = await lane.sign();
    for (let i = 0; i < 2; i++) {
      const r = await read(lane, await lane.pay(header));
      notAskedToPayAgain(r);
      assert.equal(r.status, 202, r.at);
      assert.equal(r.body.charged, "unknown");
      assert.equal(r.content, false);
    }
    w.base.faults.clear();
    w.usdg.down = false;
    const found = await read(lane, await lane.pay(header));
    assert.equal(found.content, true, found.at);
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: settle said failed and no money moved; no content is given away, and after the deadline the terms come back`, async () => {
    w.mode = "failed_after_broadcast_not_executed";
    const header = await lane.sign();
    const first = await read(lane, await lane.pay(header));
    assert.equal(first.status, 202, first.at);
    assert.equal(first.content, false);
    await later(300);
    const closed = await read(lane, await lane.pay(header));
    assert.equal(closed.status, 402, closed.at);
    assert.equal(closed.body.error, "expired_unused");
    assert.equal(w.settles, 1);
    assert.equal(w.store.ledger.size, 0);
  });

  for (const word of ["invalid_exact_evm_nonce_already_used", "invalid_exact_evm_transaction_simulation_failed"]) {
    test(`${lane.name}: a paid signature with no row here (${word}) is looked up on chain, never answered with new terms`, async () => {
      w.usedReason = word;
      const header = await lane.sign();
      execute((JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: Payload }).payload);
      w.base.faults.add("latestBlock");
      w.usdg.down = true;
      const unread = await read(lane, await lane.pay(header));
      notAskedToPayAgain(unread);
      assert.equal(unread.status, 202, unread.at);
      w.base.faults.clear();
      w.usdg.down = false;
      const found = await read(lane, await lane.pay(header));
      assert.equal(found.content, true, found.at);
      assert.equal(w.settles, 0);
      assert.equal(w.store.ledger.size, 1);
    });
  }

  test(`${lane.name}: two requests with one signature at the same time settle once, and both get the answer`, async () => {
    w.mode = "slow_settled";
    const header = await lane.sign();
    const both = await Promise.all([lane.pay(header), lane.pay(header)]);
    for (const res of both) {
      const r = await read(lane, res);
      assert.equal(r.status, 200, r.at);
      assert.equal(r.content, true);
    }
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: a resend gives the answer for 24 hours after validBefore, then no answer and no new terms`, async () => {
    const until = nowSec() + 120;
    const header = await lane.sign({ until });
    assert.equal((await lane.pay(header)).status, 200);
    await later(120 + 86_400 - 60);
    const last = await read(lane, await lane.pay(header));
    assert.equal(last.status, 200, last.at);
    assert.equal(last.content, true);
    await later(120);
    const over = await read(lane, await lane.pay(header));
    assert.equal(over.status, 410, over.at);
    assert.equal(over.body.error, "resend_window_over");
    assert.equal(over.body.already_paid, true);
    assert.equal(over.body.accepts, undefined);
    assert.equal(over.content, false);
    assert.match(String(over.body.message), /support@vet402\.com/);
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: one caller gets 10 resends; a stranger using up theirs does not use up the payer's; a failed answer is not counted`, async () => {
    const header = await lane.sign();
    const payer = ip;
    assert.equal((await lane.pay(header)).status, 200);
    ip = `203.0.113.${++caller}`; // 公開の取引からヘッダを組み直した他人
    for (let i = 0; i < 10; i++) assert.equal((await lane.pay(header)).status, 200);
    for (let i = 0; i < 3; i++) {
      const stopped = await read(lane, await lane.pay(header));
      assert.equal(stopped.status, 429, stopped.at);
      assert.equal(stopped.body.error, "resend_limit_reached");
      // 同じ IP の他人が使い切った時にも、払って受け取れていない人の行き先を言う（独立点検 2 回目 低4）。
      assert.match(String(stopped.body.message), /no answer reached you, send the transaction hash to support@vet402\.com/);
      assert.equal(stopped.body.accepts, undefined);
      assert.equal(stopped.content, false);
    }
    ip = payer;
    if (lane.breakAnswer) {
      lane.breakAnswer(true);
      for (let i = 0; i < 12; i++) {
        const failed = await read(lane, await lane.pay(header));
        assert.equal(failed.status, 503, failed.at);
        notAskedToPayAgain(failed);
      }
      lane.breakAnswer(false);
    }
    for (let i = 0; i < 10; i++) assert.equal((await read(lane, await lane.pay(header))).content, true);
    assert.equal((await lane.pay(header)).status, 429);
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: only the paid question, and only the holder of the signature, get the answer`, async () => {
    const account = freshAccount();
    const nonce = newNonce();
    const until = nowSec() + 120;
    const header = await lane.sign({ account, nonce, until });
    assert.equal((await lane.pay(header)).status, 200);
    // 同じ署名を別の問いに使う。
    const other = await read(lane, await lane.pay(header, true));
    assert.equal(other.status, 409, other.at);
    assert.equal(other.content, false);
    // 公開の取引から from と nonce を写し、別の鍵で署名する。
    const forged = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { payload: { signature: string } };
    const stranger = JSON.parse(Buffer.from(await lane.sign({ nonce, until, account: freshAccount() }), "base64").toString("utf8")) as {
      payload: { signature: string };
    };
    forged.payload.signature = stranger.payload.signature;
    const copied = await read(lane, await lane.pay(b64json(forged)));
    assert.equal(copied.status, 402, copied.at);
    assert.equal(copied.body.error, "signature_does_not_match_from");
    assert.equal(copied.content, false);
    // 同じ財布・同じ nonce で中身の違う署名。
    const twin = await read(lane, await lane.pay(await lane.sign({ account, nonce, until: until + 5 })));
    assert.equal(twin.status, 409, twin.at);
    assert.equal(twin.content, false);
    assert.equal(w.settles, 1);
  });

  test(`${lane.name}: refused before the broadcast is a plain 402 with the next step`, async () => {
    w.mode = "insufficient";
    const res = await lane.pay(await lane.sign());
    const r = await read(lane, res);
    assert.equal(r.status, 402, r.at);
    assert.equal(r.body.charged, false);
    assert.match(String(r.body.detail), /Add funds/);
    assert.equal(r.content, false);
  });

  test(`${lane.name}: a signature with too little time left is refused with what to do; enough time is accepted`, async () => {
    const short = await read(lane, await lane.pay(await lane.sign({ until: nowSec() + lane.minValidity - 3 })));
    assert.equal(short.status, 402, short.at);
    assert.match(String(short.body.detail), /Sign again/);
    assert.match(String(short.body.detail), /clock/);
    assert.equal(w.settles, 0);
    const enough = await read(lane, await lane.pay(await lane.sign({ until: nowSec() + lane.minValidity + 3 })));
    assert.equal(enough.status, 200, enough.at);
  });

  test(`${lane.name}: a contract wallet is told so, and the 402 says it before anyone signs`, async () => {
    setPayerCodeReaderForTest(async () => "0x6080604052");
    const payment = JSON.parse(Buffer.from(await lane.sign(), "base64").toString("utf8")) as { payload: { signature: string } };
    const other = JSON.parse(Buffer.from(await lane.sign({ account: freshAccount() }), "base64").toString("utf8")) as typeof payment;
    payment.payload.signature = other.payload.signature;
    const res = await lane.pay(b64json(payment));
    const r = await read(lane, res);
    assert.equal(r.status, 402);
    assert.equal(r.body.error, "contract_wallet_not_supported");
    assert.match(String(r.body.detail), /EOA/);
    const terms = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8")) as { resource: { description: string } };
    assert.match(terms.resource.description, /Contract wallets are not accepted/);
  });

  test(`${lane.name}: an address in capital hex pays like the same address in lower case`, async () => {
    const payment = JSON.parse(Buffer.from(await lane.sign(), "base64").toString("utf8")) as { payload: Payload };
    const a = payment.payload.authorization ?? payment.payload.permit2Authorization!;
    a.from = `0x${a.from.slice(2).toUpperCase()}`;
    const r = await read(lane, await lane.pay(b64json(payment)));
    assert.equal(r.status, 200, r.at);
  });

  test(`${lane.name}: when the payment record cannot be read, nothing is sent and nobody is told to sign again`, async () => {
    const broken = { ...w.store, get: async () => Promise.reject(new Error("db down")) } as MemoryPaymentStore;
    setRoutePaymentForTest({ store: broken, resolver: w.resolver });
    w.store = broken;
    const r = await read(lane, await lane.pay(await lane.sign()));
    assert.equal(r.status, 503, r.at);
    notAskedToPayAgain(r);
    assert.equal(w.settles, 0);
  });
}

test("the ledger route the cron works out from a row is the one the route writes", () => {
  const at = (path: string) => ledgerRouteOf(`GET https://vet402.com${path}`);
  assert.equal(at("/api/v1/decision?q=sha256:ab"), "overage:decision");
  assert.equal(at("/api/v1/check?q=sha256:ab"), "overage:check");
  assert.equal(at("/api/v1/resources/abc/decision?q=sha256:ab"), "overage:resource-decision");
  assert.equal(at(`/api/v1/rwa/paid/facts/${WALLET}`), "rwa:paid:usdg");
  assert.equal(at(`/api/v1/rwa/paid/base/facts/${WALLET}`), "rwa:paid:base");
  assert.equal(at("/api/v1/paid/check?url=x"), "paid:check");
});

test("USDG on chain: settled, unused, canceled, late logs and an unreadable node are told apart", async () => {
  const account = freshAccount();
  const start = nowSec();
  const row = (nonce: bigint, over: Partial<{ validAfter: number; validBefore: number }> = {}) => ({
    network: "eip155:4663",
    payer: account.address.toLowerCase(),
    nonce: `0x${nonce.toString(16).padStart(64, "0")}`,
    payTo: usdgTerms().payTo.toLowerCase(),
    valueAtomic: "10000",
    validAfter: 0,
    validBefore: start + 120,
    ...over,
  });
  const use = (nonce: bigint, over: Partial<{ to: string; value: bigint; tx: string | null }> = {}) =>
    w.usdg.use({ payer: account.address, nonce, to: usdgTerms().payTo, value: 10_000n, tx: `0x${randomBytes(32).toString("hex")}`, ...over });
  const resolve = (a: ReturnType<typeof row>) => createUsdgChainResolver(w.usdg.rpc).resolve(a);
  const [paid, canceled, elsewhere, unused, short] = [newNonce(), newNonce(), newNonce(), newNonce(), newNonce()].map(BigInt) as [bigint, bigint, bigint, bigint, bigint];
  await later(5);
  use(paid);
  use(canceled, { tx: null });
  use(elsewhere, { to: OTHER_WALLET });
  use(short, { value: 9_999n });
  await later(5);
  assert.equal((await resolve(row(paid))).kind, "settled");
  assert.equal((await resolve(row(unused))).kind, "open");
  // 別の nonce の送金を、この nonce の支払いと取り違えない。期限の前は「まだ分からない」。
  assert.equal((await resolve(row(canceled))).kind, "pending");
  // 宛先も nonce も合っていて、額だけ足りない送金は、支払いと数えない。
  assert.equal((await resolve(row(short))).kind, "pending");
  w.usdg.logsMissing = true;
  assert.equal((await resolve(row(paid))).kind, "pending");
  w.usdg.logsMissing = false;
  await later(300);
  assert.equal((await resolve(row(paid))).kind, "settled");
  assert.deepEqual(await resolve(row(canceled)), { kind: "failed", reason: "used_elsewhere" });
  assert.deepEqual(await resolve(row(elsewhere)), { kind: "failed", reason: "used_elsewhere" });
  assert.deepEqual(await resolve(row(short)), { kind: "failed", reason: "used_elsewhere" });
  assert.deepEqual(await resolve(row(unused)), { kind: "failed", reason: "expired_unused" });
  w.usdg.down = true;
  assert.equal((await resolve(row(paid))).kind, "pending");
});
