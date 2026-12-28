// 無料の鍵の月の枠: Pro の欄の値・80% の判定・ref つきの Pro の入口（2026-12-16）。DB なし。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { quotaExceededNextStep } from "@/lib/api/next-step";
import {
  __resetQuotaNoticeMemoForTest,
  quota80Notice,
  claimQuota100Notice,
  claimQuota80Notice,
  crossesQuotaNoticeThreshold,
  proOffer,
  quotaExceededProFields,
  quotaNoticeThreshold,
  type ClaimDeps,
} from "@/lib/api/quota-notice";
import { FakeBaseChain, MemoryProStore, facilitatorFor, headerFor, signAuthorization } from "./helpers/pro-usdc-fakes";

test("Pro fields come from the Pro payment constants", () => {
  for (const ref of ["quota80", "quota100"] as const) {
    const p = proOffer(ref);
    assert.ok(p.pay_url.endsWith(`${PRO_USDC_PATH}?ref=${ref}`));
    assert.equal(p.method, "POST");
    assert.equal(p.price_atomic, PRO_USDC_PRICE_ATOMIC);
    assert.equal(p.price_usdc, "49");
    assert.equal(p.network, PRO_USDC_NETWORK);
    assert.equal(p.network, "eip155:8453");
    assert.equal(p.period_days, PRO_USDC_PERIOD_DAYS);
    assert.equal(p.period_days, 30);
    assert.equal(p.monthly_limit, BILLING_PLANS.pro.monthlyLimit);
    assert.equal(p.monthly_limit, 50_000);
  }
});

test("only the free plan gets the Pro fields on the monthly 429; the message is unchanged", () => {
  assert.equal(quotaExceededProFields("free").pro?.ref, "quota100");
  assert.deepEqual(quotaExceededProFields("pro"), {});
  assert.deepEqual(quotaExceededProFields("scale"), {});
  // 既存の文は変えない（next-step.test.ts と同じ語）。
  assert.match(quotaExceededNextStep(3_000, "free").message, /^Monthly quota of 3,000 lookups used\./);
});

test("80% of 3,000 is crossed at the 2,400th call only", () => {
  assert.equal(quotaNoticeThreshold(BILLING_PLANS.free.monthlyLimit), 2_400);
  assert.equal(crossesQuotaNoticeThreshold(2_399, 1, 3_000), false);
  assert.equal(crossesQuotaNoticeThreshold(2_400, 1, 3_000), true);
  assert.equal(crossesQuotaNoticeThreshold(2_401, 1, 3_000), false);
  assert.equal(crossesQuotaNoticeThreshold(2_405, 10, 3_000), true);
});

function deps(rel: string | null, marks = new Set<string>()): ClaimDeps {
  return {
    loadKey: async () => ({ userId: "u1", ownerRelation: rel }),
    markOnce: async (level, accountId, period) => {
      const key = `${level}/${accountId}/${period}`;
      if (marks.has(key)) return false;
      marks.add(key);
      return true;
    },
    releaseMark: async (level, accountId, period) => {
      marks.delete(`${level}/${accountId}/${period}`);
    },
    prepaidRemaining: async () => 0,
    period: () => "2026-12",
  };
}

test("claim: once per month, not for self, not for paid plans, not for prepaid, fails closed", async () => {
  const base = { apiKeyId: "k1", plan: "free", usage: 2_400, limit: 3_000, units: 1, source: "monthly" };
  const marks = new Set<string>();
  assert.equal((await claimQuota80Notice(base, deps("external", marks)))?.level, "quota80");
  assert.equal(await claimQuota80Notice(base, deps("external", marks)), null);
  assert.equal(await claimQuota80Notice({ ...base, apiKeyId: "k-self" }, deps("self")), null);
  assert.equal(await claimQuota80Notice({ ...base, apiKeyId: "k-pro", plan: "pro", limit: 50_000, usage: 40_000 }, deps(null)), null);
  assert.equal(await claimQuota80Notice({ ...base, apiKeyId: "k-prepaid", source: "prepaid" }, deps(null)), null);
  const broken: ClaimDeps = { ...deps(null), markOnce: async () => Promise.reject(new Error("db down")) };
  assert.equal(await claimQuota80Notice({ ...base, apiKeyId: "k-broken" }, broken), null);
  // 印の取れなかった失敗は記憶しない（次の回で取り直せる）
  assert.equal((await claimQuota80Notice({ ...base, apiKeyId: "k-broken" }, deps(null)))?.level, "quota80");
});

test("memo: once decided, a key is not read again in the same month", async () => {
  __resetQuotaNoticeMemoForTest();
  let reads = 0;
  const d = deps("external");
  const counted: ClaimDeps = { ...d, loadKey: async (id) => (reads++, d.loadKey(id)) };
  const at = { apiKeyId: "k-memo", plan: "free", usage: 3_000, limit: 3_000, units: 1 };
  assert.equal(await claimQuota100Notice(at, counted), true);
  assert.equal(await claimQuota100Notice(at, counted), false);
  assert.equal(await claimQuota100Notice(at, counted), false);
  assert.equal(reads, 1);
});

test("claim 100%: first monthly 429 of a free key once; separate from 80%; not for self or paid", async () => {
  __resetQuotaNoticeMemoForTest();
  const marks = new Set<string>();
  const at = { apiKeyId: "k2", plan: "free", usage: 3_000, limit: 3_000, units: 1 };
  assert.equal(await claimQuota80Notice({ ...at, usage: 2_400, source: "monthly" }, deps("external", marks)) !== null, true);
  assert.equal(await claimQuota100Notice(at, deps("external", marks)), true);
  assert.equal(await claimQuota100Notice(at, deps("external", marks)), false);
  assert.equal(await claimQuota100Notice({ ...at, apiKeyId: "k2-self" }, deps("self")), false);
  assert.equal(await claimQuota100Notice({ ...at, apiKeyId: "k2-pro", plan: "pro" }, deps(null)), false);
  // 枠を数えられなかった 429（usage 0）は数えない
  assert.equal(await claimQuota100Notice({ ...at, apiKeyId: "k2-zero", usage: 0 }, deps(null)), false);
});

// ---- Pro の入口（ref つきの URL）が既存の Pro の試験と同じスタブで 200 を返す ----
const T0 = Date.parse("2026-12-10T00:00:00.000Z");
const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const KEY = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

for (const ref of ["quota80", "quota100"] as const) {
  test(`Pro entry with ?ref=${ref} settles to 200 on the stub payment`, async () => {
    const clock = { ms: T0 };
    const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
    const store = new MemoryProStore(async () => {}, () => clock.ms);
    store.addAccount(ACCOUNT);
    const d: ProUsdcDeps = {
      authenticate: (async () => ({ ok: true, ctx: { apiKeyId: KEY, ownerId: ACCOUNT, plan: "free" } })) as never,
      nowMs: () => clock.ms,
      ...store.deps(chain),
      ...facilitatorFor(chain, { mode: "settled", calls: [], request: 0 }),
      cdpConfigured: () => true,
    };
    const url = new URL(proOffer(ref).pay_url);
    const signed = await signAuthorization({
      nonce: `0x${(ref === "quota80" ? "21" : "22").repeat(32)}`,
      validAfter: T0 / 1000 - 600,
      validBefore: T0 / 1000 + 600,
    });
    const res = await handleProUsdc(
      new NextRequest(`https://vet402.com${url.pathname}${url.search}`, {
        method: "POST",
        headers: { authorization: "Bearer k", "PAYMENT-SIGNATURE": headerFor(signed) },
      }),
      d,
    );
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.plan, "pro");
  });
}

test("80% message states the real usage and is true for prepaid accounts", () => {
  const plain = quota80Notice(2_405, 3_000, 0).message;
  assert.match(plain, /^This account has reached 80% of its monthly quota \(2,405 of 3,000 calls used\)\./);
  assert.match(plain, /At 3,000, calls return 429 until the month resets\./);
  const prepaid = quota80Notice(2_400, 3_000, 120).message;
  assert.match(prepaid, /draw on the 120 prepaid lookups left, then return 429/);
  assert.doesNotMatch(prepaid, /calls return 429 until/);
  const unknown = quota80Notice(2_400, 3_000, null).message;
  assert.doesNotMatch(unknown, /429/);
  assert.match(unknown, /Pro is 49 USDC on Base for 30 days, 50,000 calls/);
});

test("80% message says the free daily decision calls go on when the daily pool is open", () => {
  const prev = process.env.KEYLESS_DAILY_X402;
  process.env.KEYLESS_DAILY_X402 = "1";
  try {
    const free = /On the Free plan, the first 1,000 decision calls per account each UTC day stay free\. Pro is 49 USDC/;
    const plain = quota80Notice(2_400, 3_000, 0).message;
    assert.match(plain, /At 3,000, calls that spend units return 429 until the month resets\. On the Free plan/);
    assert.match(plain, free);
    const prepaid = quota80Notice(2_400, 3_000, 120).message;
    assert.match(prepaid, /At 3,000, calls that spend units draw on the 120 prepaid lookups left, then return 429 until the month resets\. On the Free plan/);
    assert.match(prepaid, free);
    const unknown = quota80Notice(2_400, 3_000, null).message;
    assert.doesNotMatch(unknown, /429/);
    assert.match(unknown, free);
  } finally {
    if (prev === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = prev;
  }
});
