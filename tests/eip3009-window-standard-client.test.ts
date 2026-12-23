// EIP-3009 の窓を「今」から測る（2026-12-14 特命A）。
// 標準の x402 v2 クライアント（@x402/evm の ExactEvmScheme）は validAfter "0"、validBefore = 今 + maxTimeoutSeconds で署名する。
// 窓の長さを validBefore − validAfter で測ると 3600 を超え、標準のクライアントの払いが全部断られていた。
//  ① チェーン照合の範囲の始まりは max(validAfter, validBefore − PRO_USDC_MAX_WINDOW_SEC − PRO_USDC_RANGE_CLOCK_SLACK_SEC)
//  ② Pro・鍵なし Pro の窓は validBefore − max(validAfter, 今)
//  ③ paid/check・paid/find（payment core）も validBefore ≤ 今 + 3600
// 署名は本物のクライアントが作る（tests/helpers/x402-standard-client.ts）。facilitator は偽物（チェーンも偽物）。
//
// Run: env -u DATABASE_URL npx tsx --test tests/eip3009-window-standard-client.test.ts
//      2.27 で: X402_STANDARD_CLIENT_DIR=~/vet402-solana/node_modules/@x402 env -u DATABASE_URL npx tsx --test tests/eip3009-window-standard-client.test.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type LocalAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { b64json, paymentRequirements } from "@/lib/x402/base-usdc";
import { proUsdcClientCapNote, proUsdcClientCapSetting, proUsdcClientCapSnippet } from "@/lib/billing/pro-usdc-copy";
import { freeSellerWatchUpgradeBody } from "@/lib/billing/seller-watch-upgrade";
import { x402WellKnownDocument } from "@/lib/x402/well-known";
import { ProUsdcOffer } from "@/components/site/ProUsdcOffer";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { GET as llmsFullGET } from "@/app/llms-full.txt/route";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { handleProKeyless, type ProKeylessDeps } from "@/lib/billing/pro-keyless-core";
import type { KeylessDirectory } from "@/lib/billing/pro-keyless-directory";
import { PRO_KEYLESS_PATH } from "@/lib/billing/pro-keyless-plan";
import {
  PRO_USDC_CONFIRM_SEC,
  PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC,
  PRO_USDC_MAX_WINDOW_SEC,
  PRO_USDC_RANGE_CLOCK_SLACK_SEC,
  PRO_USDC_PATH,
  PRO_USDC_PAY_TO,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
import { resolveProUsdcAuthorization } from "@/lib/billing/pro-usdc-confirm";
import { handlePaidCheck, type PaidCheckHandlerDeps } from "@/lib/paid-check/handler";
import { handlePaidFind, type PaidFindHandlerDeps } from "@/lib/paid-find/handler";
import { createMemoryPaymentStore, type MemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { createProUsdcChainResolver } from "@/lib/billing/pro-usdc-chain-resolver";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import { hashApiKey } from "@/lib/db/api-keys";
import {
  FakeBaseChain,
  MemoryProStore,
  OTHER_RECEIVER,
  facilitatorFor,
  type SettleCall,
  type SettleMode,
} from "./helpers/pro-usdc-fakes";
import { STANDARD_CLIENT_EVM_VERSION, authorizationIn, standardPaymentSignature } from "./helpers/x402-standard-client";

const ROOT = join(__dirname, "..");
const BASE_PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const KEY_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
const ENV = ["PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "PAID_CHECK_PRICE_ATOMIC", "MPP_SECRET_KEY", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"];
let savedEnv: Record<string, string | undefined> = {};

before(() => {
  savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  setAfterResponseSchedulerForTest(() => {});
  console.log(`# standard client: @x402/evm ${STANDARD_CLIENT_EVM_VERSION}`);
});
after(() => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  setAfterResponseSchedulerForTest(null);
});

const nowSec = () => Math.floor(Date.now() / 1000);

const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** The standard client's header, re-signed with other validAfter / validBefore (everything else as the client made it). */
async function resigned(header: string, account: LocalAccount, times: { validAfter: number; validBefore: number }): Promise<string> {
  const p = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as {
    accepted: { asset: string; extra: { name: string; version: string } };
    payload: { signature: Hex; authorization: { from: Hex; to: Hex; value: string; validAfter: string; validBefore: string; nonce: Hex } };
  };
  const a = { ...p.payload.authorization, validAfter: String(times.validAfter), validBefore: String(times.validBefore) };
  const signature = await account.signTypedData({
    domain: { name: p.accepted.extra.name, version: p.accepted.extra.version, chainId: 8453, verifyingContract: p.accepted.asset as Hex },
    types: TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: a.from,
      to: a.to,
      value: BigInt(a.value),
      validAfter: BigInt(a.validAfter),
      validBefore: BigInt(a.validBefore),
      nonce: a.nonce,
    },
  });
  return b64json({ ...p, payload: { signature, authorization: a } });
}

function acceptsOf(res: Response): { maxTimeoutSeconds: number; network: string }[] {
  const raw = res.headers.get("PAYMENT-REQUIRED");
  assert.ok(raw, "402 without PAYMENT-REQUIRED");
  return (JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as { accepts: { maxTimeoutSeconds: number; network: string }[] }).accepts;
}

// ------------------------------------------------------------
// The four payment doors on the core: Pro, key-less Pro, paid/check, paid/find.
// ------------------------------------------------------------

type Door = {
  name: string;
  /** Fresh world: the unsigned 402, and pay(header) → the response. settles counts facilitator settles. */
  make(mode?: SettleMode): {
    unsigned(): Promise<Response>;
    pay(header: string): Promise<Response>;
    settles: SettleCall[];
    chain: FakeBaseChain;
    granted(): boolean;
  };
};

class MemDir implements KeylessDirectory {
  readonly wallets = new Map<string, string>();
  readonly keys = new Map<string, { id: string; hash: string; revoked: boolean }[]>();
  constructor(private readonly payments: MemoryPaymentStore) {}
  async ensure(payerAddress: string) {
    const found = this.wallets.get(payerAddress);
    if (found) return { accountId: found };
    const accountId = randomUUID();
    this.wallets.set(payerAddress, accountId);
    return { accountId };
  }
  async accountIdForPayer(payerAddress: string) {
    return this.wallets.get(payerAddress) ?? null;
  }
  async hasPaid(accountId: string) {
    const acc = this.payments.accounts.get(accountId);
    return acc?.proUntil != null && acc.proUntil > 0;
  }
  async issueFirstKey(accountId: string) {
    if ((this.keys.get(accountId) ?? []).length > 0) return null;
    const key = `vouch_live_${"ab".repeat(24)}`;
    const row = { id: randomUUID(), hash: hashApiKey(key), revoked: false };
    this.keys.set(accountId, [row]);
    return { id: row.id, key };
  }
  async activeKeyId(accountId: string) {
    return this.keys.get(accountId)?.find((k) => !k.revoked)?.id ?? null;
  }
  async rotateActiveKey() {
    return null;
  }
  async claimRecovery() {
    return true;
  }
}

const VERDICT = { canonical_url: "https://api.example.org/x", not_in_catalog: false, recommendation: "ALLOW" };
const FIND = {
  basis: "q",
  input: "weather",
  query_terms: ["weather"],
  alternatives: [
    {
      url: "https://other.example/weather",
      seller_description: "Weather",
      text_source: "seller",
      price_usd: 0.01,
      network: "eip155:8453",
      delivered_30d: 8,
      paid_attempts_30d: 10,
      result_unseen_30d: 0,
      delivered_rate_pct: 80,
      last_paid_test_at: "2026-12-01T00:00:00.000Z",
      record_url: "https://vet402.com/observatory/e/abc",
    },
  ],
  rule: "rule",
  method_url: "https://vet402.com/observatory/methodology#find-ranking",
  window_days: 30,
  rate_formula: "ratio-pct1-v2",
  rules_version: "2026-12-08.1",
  as_of: "2026-12-12T00:00:00.000Z",
  license: "CC-BY-4.0",
};

const DOORS: Door[] = [
  {
    name: "Pro (POST /api/v1/billing/pro/usdc)",
    make(mode = "settled") {
      const chain = new FakeBaseChain(nowSec);
      const store = new MemoryProStore(async () => {}, () => Date.now());
      store.addAccount(ACCOUNT);
      const settles: SettleCall[] = [];
      const deps: ProUsdcDeps = {
        authenticate: async () => ({ ok: true, ctx: { apiKeyId: KEY_ID, ownerId: ACCOUNT, plan: "free" } }) as never,
        nowMs: () => Date.now(),
        ...store.deps(chain),
        ...facilitatorFor(chain, { mode, calls: settles, request: 0 }),
        cdpConfigured: () => true,
      };
      const r = (h: Record<string, string>) => new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, { method: "POST", headers: { authorization: "Bearer k", ...h } });
      return {
        unsigned: () => handleProUsdc(r({}), deps),
        pay: (header) => handleProUsdc(r({ "PAYMENT-SIGNATURE": header }), deps),
        settles,
        chain,
        granted: () => (store.payment.accounts.get(ACCOUNT)?.proUntil ?? 0) > Date.now(),
      };
    },
  },
  {
    name: "key-less Pro (POST /api/v1/billing/pro/keyless)",
    make(mode = "settled") {
      const chain = new FakeBaseChain(nowSec);
      const payments = createMemoryPaymentStore({ now: () => Date.now() });
      const directory = new MemDir(payments);
      const settles: SettleCall[] = [];
      const f = facilitatorFor(chain, { mode, calls: settles, request: 0 });
      const deps: ProKeylessDeps = {
        store: payments,
        directory,
        nowMs: () => Date.now(),
        verifyPayment: f.verifyPayment,
        settlePayment: f.settlePayment,
        cdpConfigured: () => true,
        isOwnWallet: async () => false,
        resolver: createProUsdcChainResolver(chain),
      };
      const r = (h: Record<string, string>) => new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, { method: "POST", headers: h });
      return {
        unsigned: () => handleProKeyless(r({}), deps),
        pay: (header) => handleProKeyless(r({ "PAYMENT-SIGNATURE": header }), deps),
        settles,
        chain,
        granted: () => [...payments.accounts.values()].some((a) => (a.proUntil ?? 0) > Date.now()),
      };
    },
  },
  {
    name: "paid/check (GET /api/v1/paid/check)",
    make(mode = "settled") {
      const chain = new FakeBaseChain(nowSec);
      const store = createMemoryPaymentStore({ now: () => Date.now() });
      const settles: SettleCall[] = [];
      const f = facilitatorFor(chain, { mode, calls: settles, request: 0 });
      const deps: PaidCheckHandlerDeps = {
        handleCheck: async () => new Response(JSON.stringify(VERDICT), { status: 200, headers: { "content-type": "application/json" } }),
        verifyPayment: f.verifyPayment as PaidCheckHandlerDeps["verifyPayment"],
        settlePayment: f.settlePayment as PaidCheckHandlerDeps["settlePayment"],
        ownWalletContext: null,
        paymentStore: store,
        paymentResolver: createProUsdcChainResolver(chain),
      };
      const r = (h: Record<string, string>) =>
        new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(VERDICT.canonical_url)}`, { headers: h });
      return {
        unsigned: () => handlePaidCheck(r({}), deps),
        pay: (header) => handlePaidCheck(r({ "PAYMENT-SIGNATURE": header }), deps),
        settles,
        chain,
        granted: () => settles.length > 0,
      };
    },
  },
  {
    name: "paid/find (GET /api/v1/paid/find)",
    make(mode = "settled") {
      const chain = new FakeBaseChain(nowSec);
      const store = createMemoryPaymentStore({ now: () => Date.now() });
      const settles: SettleCall[] = [];
      const f = facilitatorFor(chain, { mode, calls: settles, request: 0 });
      const deps: PaidFindHandlerDeps = {
        handleFind: async () => new Response(JSON.stringify(FIND), { status: 200, headers: { "content-type": "application/json" } }),
        verifyPayment: f.verifyPayment as PaidFindHandlerDeps["verifyPayment"],
        settlePayment: f.settlePayment as PaidFindHandlerDeps["settlePayment"],
        paymentStore: store,
        paymentResolver: createProUsdcChainResolver(chain),
      };
      const r = (h: Record<string, string>) => new NextRequest(`https://vet402.com/api/v1/paid/find?q=weather`, { headers: h });
      return {
        unsigned: () => handlePaidFind(r({}), deps),
        pay: (header) => handlePaidFind(r({ "PAYMENT-SIGNATURE": header }), deps),
        settles,
        chain,
        granted: () => settles.length > 0,
      };
    },
  },
];

for (const door of DOORS) {
  test(`${door.name}: every 402 accept has maxTimeoutSeconds ≤ ${PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC}`, async () => {
    const w = door.make();
    const res = await w.unsigned();
    assert.equal(res.status, 402);
    const evm = acceptsOf(res).filter((a) => a.network.startsWith("eip155:"));
    assert.ok(evm.length > 0);
    for (const a of evm) assert.ok(a.maxTimeoutSeconds > 0 && a.maxTimeoutSeconds <= PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC, JSON.stringify(a));
  });

  test(`${door.name}: the standard x402 client's payment (validAfter "0") passes and settles once`, async () => {
    const w = door.make();
    const res402 = await w.unsigned();
    const account = privateKeyToAccount(generatePrivateKey());
    const header = await standardPaymentSignature(res402.headers.get("PAYMENT-REQUIRED")!, account);
    const a = authorizationIn(header);
    const maxTimeout = acceptsOf(res402).find((x) => x.network === "eip155:8453")!.maxTimeoutSeconds;
    assert.equal(a.validAfter, "0");
    assert.ok(Math.abs(Number(a.validBefore) - (nowSec() + maxTimeout)) <= 2, `validBefore ${a.validBefore}`);
    const res = await w.pay(header);
    const body = await res.text();
    assert.equal(res.status, 200, body);
    assert.equal(w.settles.length, 1);
    assert.ok(w.granted());
  });

  test(`${door.name}: validBefore beyond now + ${PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC} is refused and never settled`, async () => {
    const w = door.make();
    const account = privateKeyToAccount(generatePrivateKey());
    const std = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, account);
    for (const times of [
      { validAfter: 0, validBefore: nowSec() + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC + 60 },
      { validAfter: nowSec() - 600, validBefore: nowSec() + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC + 60 },
    ]) {
      const res = await w.pay(await resigned(std, account, times));
      const body = await res.text();
      assert.equal(res.status, 402, body);
      assert.match(body, /valid_before_too_late|authorization_window_too_long/);
    }
    assert.equal(w.settles.length, 0);
  });

  test(`${door.name}: validAfter in the future is refused as before (not_valid_yet)`, async () => {
    const w = door.make();
    const account = privateKeyToAccount(generatePrivateKey());
    const std = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, account);
    const res = await w.pay(await resigned(std, account, { validAfter: nowSec() + 120, validBefore: nowSec() + 600 }));
    const body = await res.text();
    assert.equal(res.status, 402, body);
    assert.match(body, /not_valid_yet/);
    assert.equal(w.settles.length, 0);
  });

  test(`${door.name}: validBefore past or too close is refused as before (valid_before_too_soon)`, async () => {
    const w = door.make();
    const account = privateKeyToAccount(generatePrivateKey());
    const std = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, account);
    for (const validBefore of [nowSec() - 10, nowSec() + 30]) {
      const res = await w.pay(await resigned(std, account, { validAfter: 0, validBefore }));
      const body = await res.text();
      assert.equal(res.status, 402, body);
      assert.match(body, /valid_before_too_soon/);
    }
    assert.equal(w.settles.length, 0);
  });

  test(`${door.name}: the old reference shape (validAfter now−600, validBefore now+120) still passes`, async () => {
    const w = door.make();
    const account = privateKeyToAccount(generatePrivateKey());
    const std = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, account);
    const res = await w.pay(await resigned(std, account, { validAfter: nowSec() - 600, validBefore: nowSec() + 120 }));
    assert.equal(res.status, 200, await res.text());
    assert.equal(w.settles.length, 1);
  });

  test(`${door.name}: standard client, settle answer lost after it ran → the resend is decided on chain (not pending forever)`, async () => {
    const w = door.make("unknown_executed");
    const account = privateKeyToAccount(generatePrivateKey());
    const header = await standardPaymentSignature((await w.unsigned()).headers.get("PAYMENT-REQUIRED")!, account);
    const first = await w.pay(header);
    assert.notEqual(first.status, 402, await first.clone().text());
    const a = authorizationIn(header);
    assert.ok(w.chain.consumed(a.from, a.nonce), "the facilitator ran it");
    const second = await w.pay(header);
    const body = await second.text();
    assert.equal(second.status, 200, body);
    assert.ok(!/range_start_not_found/.test(body));
    assert.notEqual(second.headers.get("X-Payment-Status"), "unknown", `still unknown: ${body}`);
    assert.ok(w.granted());
    console.log(`# ${door.name} resend: X-Payment-Status=${second.headers.get("X-Payment-Status")}`);
  });
}

// ------------------------------------------------------------
// ① The chain resolver with validAfter 0: the range starts at validBefore − PRO_USDC_MAX_WINDOW_SEC − PRO_USDC_RANGE_CLOCK_SLACK_SEC,
// and a nonce used before that start is never settled (never granted).
// ------------------------------------------------------------

function chainAt(startSec: number) {
  const clock = { sec: startSec };
  const chain = new FakeBaseChain(() => clock.sec);
  return { clock, chain };
}

function input(account: LocalAccount, nonce: Hex, validAfter: number, validBefore: number, to: string = PRO_USDC_PAY_TO) {
  return {
    auth: { from: account.address, to, value: PRO_USDC_PRICE_ATOMIC, nonce, validAfter, validBefore },
    resolve: {
      payer: account.address.toLowerCase() as Hex,
      nonce,
      payTo: PRO_USDC_PAY_TO,
      amountAtomic: PRO_USDC_PRICE_ATOMIC,
      validAfterSec: validAfter,
      validBeforeSec: validBefore,
    },
  };
}

test("resolver: validAfter 0 used inside the window paying payTo → settled (open and after expiry)", async () => {
  const t0 = nowSec();
  const { clock, chain } = chainAt(t0);
  const account = privateKeyToAccount(generatePrivateKey());
  const x = input(account, `0x${"a1".repeat(32)}`, 0, t0 + 120);
  clock.sec = t0 + 5;
  const used = chain.use(x.auth);
  assert.ok(used.ok);
  clock.sec = t0 + 30;
  const open = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
  assert.equal(open.kind, "settled", JSON.stringify(open));
  clock.sec = t0 + 120 + PRO_USDC_CONFIRM_SEC + 5;
  const later = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
  assert.equal(later.kind, "settled", JSON.stringify(later));
});

// The server accepts validBefore ≤ now + 3600 on its own clock. If that clock runs ahead of the chain,
// a signature at exactly the limit can run in a block stamped before validBefore − 3600.
for (const behindSec of [1, 60, PRO_USDC_RANGE_CLOCK_SLACK_SEC - 15]) {
  test(`resolver: validBefore = server now + ${PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC}, used in a block at server now − ${behindSec} → settled`, async () => {
    const serverNow = nowSec();
    const { clock, chain } = chainAt(serverNow - behindSec);
    const account = privateKeyToAccount(generatePrivateKey());
    const x = input(account, `0x${"b1".repeat(32)}`, 0, serverNow + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC);
    const used = chain.use(x.auth);
    assert.ok(used.ok);
    for (const at of [serverNow + 30, serverNow + PRO_USDC_MAX_VALID_BEFORE_AHEAD_SEC + PRO_USDC_CONFIRM_SEC + 5]) {
      clock.sec = at;
      const r = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
      assert.equal(r.kind, "settled", `at +${at - serverNow}s: ${JSON.stringify(r)}`);
    }
  });
}

test("resolver: validAfter 0, unused, expired → failed expired_unused", async () => {
  const t0 = nowSec();
  const { clock, chain } = chainAt(t0);
  const account = privateKeyToAccount(generatePrivateKey());
  const x = input(account, `0x${"a2".repeat(32)}`, 0, t0 + 120);
  clock.sec = t0 + 120 + PRO_USDC_CONFIRM_SEC + 5;
  const r = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
  assert.deepEqual(r, { kind: "failed", reason: "expired_unused" });
});

for (const to of [PRO_USDC_PAY_TO, OTHER_RECEIVER]) {
  test(`resolver: a nonce used before validBefore − ${PRO_USDC_MAX_WINDOW_SEC} (to ${to === PRO_USDC_PAY_TO ? "payTo" : "another receiver"}) is never settled`, async () => {
    const t0 = nowSec();
    const { clock, chain } = chainAt(t0);
    const account = privateKeyToAccount(generatePrivateKey());
    // A long-lived signature: validAfter 0, validBefore 2 h ahead. It runs now, before the cut range start (t0 + 3600).
    const x = input(account, `0x${"a3".repeat(32)}`, 0, t0 + 7200, to);
    const used = chain.use(x.auth);
    assert.ok(used.ok);
    for (const at of [t0 + 3700, t0 + 7200 + PRO_USDC_CONFIRM_SEC + 5]) {
      clock.sec = at;
      const r = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
      assert.notEqual(r.kind, "settled", JSON.stringify(r));
      assert.deepEqual(r, { kind: "pending", reason: "consumed_before_range_start" });
    }
    for (const kind of ["logsMissing", "echoLatestState"] as const) {
      chain[kind] = true;
      const r = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
      assert.notEqual(r.kind, "settled", `${kind}: ${JSON.stringify(r)}`);
      chain[kind] = false;
    }
  });
}

test("resolver: a cancel before the cut range start is not settled", async () => {
  const t0 = nowSec();
  const { clock, chain } = chainAt(t0);
  const account = privateKeyToAccount(generatePrivateKey());
  const x = input(account, `0x${"a4".repeat(32)}`, 0, t0 + 7200);
  assert.ok(chain.cancel(account.address, x.auth.nonce).ok);
  clock.sec = t0 + 7200 + PRO_USDC_CONFIRM_SEC + 5;
  const r = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
  assert.notEqual(r.kind, "settled", JSON.stringify(r));
});

test("resolver: a signed validAfter inside the cut keeps its old proofs (consumed_before_window)", async () => {
  const t0 = nowSec();
  const { clock, chain } = chainAt(t0);
  const account = privateKeyToAccount(generatePrivateKey());
  // validAfter t0 + 600, validBefore t0 + 1200: the window is short, so the start is the signed validAfter (no cut).
  const x = input(account, `0x${"a5".repeat(32)}`, t0 + 600, t0 + 1200);
  assert.ok(chain.cancel(account.address, x.auth.nonce).ok);
  clock.sec = t0 + 1200 + PRO_USDC_CONFIRM_SEC + 5;
  const r = await resolveProUsdcAuthorization(x.resolve, { chain, budgetMs: 5000 });
  assert.deepEqual(r, { kind: "failed", reason: "consumed_before_window" });
});

// ------------------------------------------------------------
// Buyer-side cap (2026-12-14): the x402Client refuses 49 USDC at its default $1 cap. The public line names the
// setting, and the setting it names lets the real client pay Pro.
// ------------------------------------------------------------

const CAP_NOTE_FIXED =
  'The x402Client in @x402/core (used by @x402/fetch) refuses to sign a payment above $1 by default, so a buyer paying 49 USDC for Pro raises that cap in the client config: spendControls: { maxAmountPerPayment: "$49" }.';

test("client cap: the public line is the fixed text, built from the Pro price", () => {
  assert.equal(proUsdcClientCapNote(), CAP_NOTE_FIXED);
  assert.equal(proUsdcClientCapSetting(), 'spendControls: { maxAmountPerPayment: "$49" }');
  assert.ok(proUsdcClientCapSnippet().includes(proUsdcClientCapSetting()));
  assert.doesNotMatch(CAP_NOTE_FIXED, /\b(we|our|us)\b/i);
});

for (const door of DOORS.slice(0, 2)) {
  test(`client cap, ${door.name}: the client's default cap refuses to sign; the named setting signs and the payment settles`, async () => {
    const w = door.make();
    const required = (await w.unsigned()).headers.get("PAYMENT-REQUIRED")!;
    const account = privateKeyToAccount(generatePrivateKey());
    await assert.rejects(standardPaymentSignature(required, account, "default"), /maxAmountPerPayment/);
    await assert.rejects(standardPaymentSignature(required, account, { maxAmountPerPayment: "$48" }), /maxAmountPerPayment/);
    const header = await standardPaymentSignature(required, account, { maxAmountPerPayment: "$49" });
    const res = await w.pay(header);
    assert.equal(res.status, 200, await res.text());
    assert.equal(w.settles.length, 1);
  });

  test(`client cap, ${door.name}: the 402 body and PAYMENT-REQUIRED carry the line in resource.description; accepts unchanged`, async () => {
    const w = door.make();
    const res = await w.unsigned();
    const body = (await res.json()) as { resource: { description: string }; accepts: unknown[] };
    const header = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8")) as typeof body;
    assert.ok(body.resource.description.endsWith(` ${CAP_NOTE_FIXED}`), body.resource.description);
    assert.equal(header.resource.description, body.resource.description);
    // 2026-12-23 高4: 人が署名する口の期限は 900 秒（以前は 120 秒）。
    assert.deepEqual(body.accepts, [paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC, payTo: PRO_USDC_PAY_TO, maxTimeoutSeconds: 900 })]);
  });
}

test("client cap: the line is on /pricing, llms.txt, llms-full.txt, /docs/api and openapi (both Pro routes)", async () => {
  const html = renderToStaticMarkup(ProUsdcOffer());
  assert.ok(html.includes('data-testid="pro-usdc-client-cap"'));
  assert.ok(html.replace(/&quot;/g, '"').includes(CAP_NOTE_FIXED));
  assert.ok(readFileSync(join(ROOT, "public/llms.txt"), "utf8").includes(`- ${CAP_NOTE_FIXED}\n`));
  const full = await (
    await llmsFullGET(new Request("https://vet402.com/llms-full.txt") as import("next/server").NextRequest)
  ).text();
  assert.ok(full.includes(`- ${CAP_NOTE_FIXED}\n`));
  for (const path of ["/api/v1/billing/pro/usdc", "/api/v1/billing/pro/keyless"]) {
    const card = apiDocEndpoints().find((e) => e.method === "POST" && e.path === path);
    assert.ok(card && typeof card.note === "string" && card.note.endsWith(` ${CAP_NOTE_FIXED}`), path);
  }
  const openapi = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  const flat = (t: string) => t.replace(/\s+/g, " ");
  for (const [start, end] of [
    ["  /api/v1/billing/pro/usdc:", "  /api/v1/billing/pro/keyless:"],
    ["  /api/v1/billing/pro/keyless:", "  /api/v1/billing/pro/keyless/recover:"],
  ]) {
    const block = openapi.slice(openapi.indexOf(start), openapi.indexOf(end));
    assert.ok(block.length > 0, start);
    assert.ok(flat(block).includes(flat(CAP_NOTE_FIXED.replace(proUsdcClientCapSetting(), `\`${proUsdcClientCapSetting()}\``))), start);
    for (const line of proUsdcClientCapSnippet().split("\n").filter(Boolean)) assert.ok(block.includes(line), `${start}: ${line}`);
  }
});

test("client cap: the line is in /.well-known/x402 instructions and the free seller-watch upgrade detail", () => {
  assert.ok(x402WellKnownDocument().instructions.endsWith(` ${CAP_NOTE_FIXED}`));
  assert.ok(freeSellerWatchUpgradeBody().detail.endsWith(` ${CAP_NOTE_FIXED}`));
});
