// 2026-12-13: 鍵なしの日の上限（402／429・MCP）に当たった呼び手が、7 日以内に鍵を作ったか（keyless_limit_ref_key）と、
// 同じ UTC 日に 1 回払ったか（keyless_limit_paid_same_day）を、IP を残さず client_usage_daily の件数だけで数える。
// - 上限の本文の get_key_url に ?ref=<署名つき token>。鍵（API_KEY_PEPPER）が無いときは今と同じ URL。決済の経路の 402 は今のまま。
// - 正しい ref で鍵を作ると 1。改ざん・8 日前・2 回目・空は 0。鍵の作成そのものは今どおり成功。
// - 上限に当たった呼び手の同じ日の settle は 1（同じ日の 2 回目は 0）。当たっていない呼び手は 0。決済の応答は変えない。
// - 新しい 2 つの client は公開の数のどこにも出ず、既存の値も変えない。
// Run: env -u DATABASE_URL -u POSTGRES_URL npx tsx --test tests/keyless-limit-ref-1213.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import { handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { keylessDailyMcpLimitResult } from "@/lib/keyless-daily/gate";
import { buildKeylessDailyLimitResponse } from "@/lib/keyless-daily/limit-response";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { issueLimitRef, verifyLimitRef, signupLimitRefParam, LIMIT_REF_MAX_AGE_SEC, USED_WINDOW_MS } from "@/lib/keyless-daily/limit-ref";
import { SIGNUP_URL } from "@/lib/api/next-step";
import { runSignup } from "@/lib/dashboard/signup-core";
import {
  clientUsageOverflowLabel,
  KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT,
  KEYLESS_LIMIT_REF_KEY_CLIENT,
} from "@/lib/api/client-usage";
import { countClientUsage } from "@/lib/stats/public-stats";
import { addPublicClientUsageRow, emptyPublicUsageDay, isExternalUsageRow, weeklyExternalFromRows } from "@/lib/api/client-usage-public-aggregate";
import { readPublicClientUsage } from "@/lib/api/client-usage-public";
import { buildWeeklyClients, isWeeklyExcludedClient, WEEKLY_EXCLUDED_CLIENTS } from "@/lib/api/client-usage-weekly";
import { BASE_CHAIN_ID, USDC, X402_NETWORK, type BasePaymentPayload } from "@/lib/x402/base-usdc";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const CALLER_IP = "203.0.113.77";
const NEW_CLIENTS = [KEYLESS_LIMIT_REF_KEY_CLIENT, KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT];
const ENV_KEYS = [
  "KEYLESS_DAILY_X402",
  "X402_OVERAGE_PRICE_ATOMIC",
  "PAID_CHECK_BASE_PAYTO",
  "PAID_CHECK_SOLANA_RECIPIENT",
  "MPP_SECRET_KEY",
  "SOLANA_RPC_URL",
  "PROXY_HEADER_SOURCE",
  "DATABASE_URL",
  "API_KEY_PEPPER",
  "CDP_API_KEY_ID",
  "CDP_API_KEY_SECRET",
  "BETA_INVITE_CODE",
] as const;

let envSnap: Record<string, string | undefined>;
let tasks: Array<() => Promise<void>>;
let seen: string[];

beforeEach(() => {
  envSnap = {};
  for (const k of ENV_KEYS) envSnap[k] = process.env[k];
  delete process.env.DATABASE_URL;
  delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
  delete process.env.MPP_SECRET_KEY;
  delete process.env.BETA_INVITE_CODE;
  delete process.env.X402_OVERAGE_PRICE_ATOMIC;
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_BASE_PAYTO = PAY_TO;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.API_KEY_PEPPER = "test-pepper-limit-ref-1213";
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "test-key-secret";
  tasks = [];
  seen = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
});

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
  for (const k of ENV_KEYS) {
    if (envSnap[k] === undefined) delete process.env[k];
    else process.env[k] = envSnap[k];
  }
});

async function drain(): Promise<void> {
  while (tasks.length) await tasks.shift()!();
}

/** client_usage_daily への書き込み（network・keyed・paid の表は除く）。 */
function usageWrites(): string[] {
  return seen.filter(
    (s) =>
      s.includes("INSERT INTO client_usage_daily") &&
      !s.includes("client_usage_daily_network") &&
      !s.includes("client_usage_keyed_daily") &&
      !s.includes("client_usage_paid_daily"),
  );
}

/**
 * 偽の DB。ip_rate_limits の桶は bucket_key ごとに数える（1 回限りの判定に使う）。
 * keyless_daily_usage の count は state.dailyCount（上限 = 1,000）。UPDATE は count が上限ちょうどのときだけ 1,001 にする。
 */
function fakeDb(state: { dailyCount: number | null } = { dailyCount: null }) {
  const buckets = new Map<string, number>();
  const db = {
    buckets,
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      seen.push(text);
      if (text.includes("keyless_week_salts") && text.includes("SELECT")) return { rows: [{ salt: "ab".repeat(32) }] };
      if (text.includes("UPDATE keyless_daily_usage")) {
        if (state.dailyCount === 1000) {
          state.dailyCount = 1001;
          return { rows: [{ count: 1001 }] };
        }
        return { rows: [] };
      }
      if (text.includes("INSERT INTO keyless_daily_usage")) return { rows: [] }; // 上限を超えた
      if (text.includes("FROM accounts")) return { rows: [] };
      if (text.includes("WITH acc AS")) {
        return {
          rows: [{ account_id: "00000000-0000-4000-8000-000000000001", email: "a@example.com", account_plan: "free", key_id: "key-1", key_plan: "free" }],
        };
      }
      return { rows: [] };
    },
    insert: () => ({
      values: (v: { bucketKey?: string }) =>
        Object.assign(Promise.resolve(), {
          onConflictDoUpdate: () => ({
            returning: async () => {
              const key = String(v.bucketKey);
              const count = (buckets.get(key) ?? 0) + 1;
              buckets.set(key, count);
              return [{ count, resetAt: new Date(Date.now() + 86_400_000) }];
            },
          }),
        }),
    }),
    delete: () => ({ where: async () => undefined }),
  };
  return db;
}

function decisionRequest(path = "/api/v1/decision?url=https://example.com/x", headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`https://vet402.com${path}`, { headers: { "x-real-ip": CALLER_IP, ...headers } });
}

const okAnswer = async () =>
  new Response(JSON.stringify({ recommendation: "allow" }), { status: 200, headers: { "content-type": "application/json" } });

const REF_URL_RE = /^https:\/\/[^?]+\/signup\?ref=1([rdm])\.\d+\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}$/;

// ---------- 1. get_key_url に ref が付く ----------

test("1: 上限の 402 は get_key_url に ref（出どころ r）が付き、PAYMENT-REQUIRED の中身も同じ本文", async () => {
  __setDbForTests(fakeDb() as never);
  const res = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", okAnswer);
  assert.equal(res.status, 402);
  const body = await res.json();
  const m = REF_URL_RE.exec(body.get_key_url);
  assert.ok(m, body.get_key_url);
  assert.equal(m[1], "r");
  assert.ok(body.get_key_url.startsWith(`${SIGNUP_URL}?ref=`));
  assert.ok(verifyLimitRef(body.get_key_url.split("?ref=")[1]));
  const header = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
  assert.equal(header.get_key_url, body.get_key_url);
  assert.equal(body.accepts[0].payTo, PAY_TO);
  assert.equal(body.accepts[0].amount, "2000");
  // token に IP は入らない
  assert.equal(body.get_key_url.includes(CALLER_IP), false);
});

test("1: resources/{id}/decision の上限は出どころ d", async () => {
  const res = await buildKeylessDailyLimitResponse(decisionRequest("/api/v1/resources/abc/decision"), {}, "d");
  const body = await res.json();
  assert.equal(REF_URL_RE.exec(body.get_key_url)?.[1], "d");
});

test("1: レールが無い上限の 429 も get_key_url に ref が付く", async () => {
  delete process.env.PAID_CHECK_BASE_PAYTO;
  __setDbForTests(fakeDb() as never);
  const res = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", okAnswer);
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.error, "keyless_daily_limit");
  assert.equal(REF_URL_RE.exec(body.get_key_url)?.[1], "r");
});

test("1: MCP の上限の結果も get_key_url に ref（出どころ m）", () => {
  const result = keylessDailyMcpLimitResult();
  const fields = JSON.parse(result.content[0].text);
  assert.equal(result.isError, true);
  assert.equal(REF_URL_RE.exec(fields.get_key_url)?.[1], "m");
});

test("1: 秘密が無いときは 402・429・MCP とも今と同じ SIGNUP_URL", async () => {
  delete process.env.API_KEY_PEPPER;
  __setDbForTests(fakeDb() as never);
  const r402 = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", okAnswer);
  assert.equal(r402.status, 402);
  assert.equal((await r402.json()).get_key_url, SIGNUP_URL);
  delete process.env.PAID_CHECK_BASE_PAYTO;
  const r429 = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", okAnswer);
  assert.equal(r429.status, 429);
  assert.equal((await r429.json()).get_key_url, SIGNUP_URL);
  assert.equal(JSON.parse(keylessDailyMcpLimitResult().content[0].text).get_key_url, SIGNUP_URL);
});

test("5: 決済の経路の 402（支払いが通らない時）は秘密があっても今と同じ SIGNUP_URL", async () => {
  const res = await handleKeylessDailyOveragePayment(
    decisionRequest("/api/v1/decision?url=https://example.com/x", { "PAYMENT-SIGNATURE": "not-base64-json" }),
    {},
    "overage:decision",
    okAnswer,
  );
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.get_key_url, SIGNUP_URL);
  assert.equal(body.charged, false);
});

// ---------- 2・3. 鍵の作成で数える ----------

let signupSeq = 0;
async function signupWith(ref: unknown) {
  // 登録の IP 枠（1 時間 5 回）に当たらないよう、呼ぶたびに別の IP にする。
  signupSeq += 1;
  const res = await runSignup({ email: "a@example.com", ref }, `198.51.100.${signupSeq}`);
  await drain();
  return res;
}

test("2: 正しい ref で鍵を作ると keyless_limit_ref_key が 1 増える（route は出どころの口）", async () => {
  __setDbForTests(fakeDb() as never);
  const ref = issueLimitRef("r")!;
  const res = await signupWith(ref);
  assert.equal(res.ok, true);
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"keyless_limit_ref_key"/);
  assert.match(writes[0], /"rest:decision"/);
  assert.equal(writes[0].includes(CALLER_IP), false);
  assert.equal(writes[0].includes(ref), false);
});

test("2: JS の道（POST /api/signup）でも body の ref で 1 増える", async () => {
  __setDbForTests(fakeDb() as never);
  const { POST } = await import("@/app/api/signup/route");
  const ref = issueLimitRef("d")!;
  const res = await POST(
    new NextRequest("https://vet402.com/api/signup", {
      method: "POST",
      headers: { origin: "https://vet402.com", host: "vet402.com", "content-type": "application/json", "x-real-ip": CALLER_IP },
      body: JSON.stringify({ email: "a@example.com", ref }),
    }),
  );
  assert.equal(res.status, 201);
  await drain();
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"keyless_limit_ref_key"/);
  assert.match(writes[0], /"decision"/);
});

test("3: 同じ token の 2 回目は数えない。鍵の作成は 2 回とも成功", async () => {
  __setDbForTests(fakeDb() as never);
  const ref = issueLimitRef("r")!;
  assert.equal((await signupWith(ref)).ok, true);
  assert.equal((await signupWith(ref)).ok, true);
  assert.equal(usageWrites().length, 1);
});

test("3: 改ざん・8 日前・空・形の違う ref は数えない。鍵の作成は成功", async () => {
  __setDbForTests(fakeDb() as never);
  const good = issueLimitRef("r")!;
  const last = good.at(-1) === "A" ? "B" : "A";
  const tampered = good.slice(0, -1) + last;
  const otherSource = good.replace(/^1r/, "1d");
  const old = issueLimitRef("r", new Date(Date.now() - 8 * 86_400_000))!;
  for (const ref of [tampered, otherSource, old, "", "   ", "x".repeat(500), 12345, null, undefined]) {
    const res = await signupWith(ref);
    assert.equal(res.ok, true, String(ref));
  }
  assert.equal(usageWrites().length, 0);
  // 7 日ちょうどの手前は数える（期限の境目）
  const edge = issueLimitRef("r", new Date(Date.now() - (LIMIT_REF_MAX_AGE_SEC - 60) * 1000))!;
  await signupWith(edge);
  assert.equal(usageWrites().length, 1);
});

test("3: 別の秘密で署名した token は数えない", async () => {
  const foreign = issueLimitRef("r")!;
  process.env.API_KEY_PEPPER = "another-pepper";
  assert.equal(verifyLimitRef(foreign), null);
});

test("3: 数える処理が落ちても鍵の作成は成功（予定に入れるのが投げても）", async () => {
  __setDbForTests(fakeDb() as never);
  setAfterResponseSchedulerForTest(() => {
    throw new Error("schedule failed");
  });
  const res = await runSignup({ email: "a@example.com", ref: issueLimitRef("r") }, CALLER_IP);
  assert.equal(res.ok, true);
});

test("2: ログイン後の鍵の作成（POST /api/dashboard/keys）と Server Action も ref を渡している", () => {
  const route = readFileSync("src/app/api/dashboard/keys/route.ts", "utf8");
  assert.match(route, /recordLimitRefKeyCreated\(\(body as \{ ref\?: unknown \} \| null\)\?\.ref\)/);
  // 作成の後（createApiKey の後）で呼ぶ
  assert.ok(route.indexOf("recordLimitRefKeyCreated(") > route.indexOf("await createApiKey("));
  const action = readFileSync("src/app/signup/actions.ts", "utf8");
  assert.match(action, /formData\.get\("ref"\)/);
  assert.match(action, /ref: refRaw \|\| undefined/);
  const client = readFileSync("src/app/signup/SignupPageClient.tsx", "utf8");
  assert.match(client, /<input type="hidden" name="ref" value=\{limitRef\} \/>/);
});

// ---------- 4・5. 同じ日の 1 回払い ----------

const PAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;

async function x402Header(): Promise<string> {
  const account = privateKeyToAccount(PAYER_KEY);
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: PAY_TO,
    value: "2000",
    validAfter: String(now - 10),
    validBefore: String(now + 600),
    nonce: `0x${"cd".repeat(32)}`,
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: BASE_CHAIN_ID, verifyingContract: USDC },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
  });
  const payload: BasePaymentPayload = {
    x402Version: 2,
    resource: { url: "https://vet402.com/api/v1/decision", mimeType: "application/json" },
    accepted: {
      scheme: "exact",
      network: "eip155:8453",
      amount: "2000",
      asset: USDC,
      payTo: PAY_TO,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    },
    payload: { signature, authorization },
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

async function payOnce(ledgerRoute = "overage:decision") {
  const header = await x402Header();
  const settled = { success: true, transaction: `0x${"ef".repeat(32)}`, network: X402_NETWORK, payer: PAY_TO };
  return handleKeylessDailyOveragePayment(
    decisionRequest("/api/v1/decision?url=https://example.com/x", { "PAYMENT-SIGNATURE": header }),
    { "RateLimit-Limit": "60" },
    ledgerRoute,
    okAnswer,
    {
      verifyPayment: async () => ({ isValid: true }),
      settlePayment: async () => ({ kind: "settled", result: settled }) as never,
      recordOverage: async () => {},
      paymentStore: createMemoryPaymentStore(),
      paymentResolver: null,
    },
  );
}

async function snapshot(res: Response) {
  const headers = [...res.headers.entries()].sort(([a], [b]) => a.localeCompare(b));
  return { status: res.status, body: await res.text(), headers };
}

test("4: 上限に当たった呼び手が同じ日に払うと keyless_limit_paid_same_day が 1 増え、同じ日の 2 回目は増えない", async () => {
  const state = { dailyCount: 1000 as number | null };
  __setDbForTests(fakeDb(state) as never);
  const first = await payOnce();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("X-Payment-Status"), "settled");
  assert.equal(usageWrites().length, 0, "応答の前には書かない");
  await drain();
  let writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"keyless_limit_paid_same_day"/);
  assert.match(writes[0], /"rest:decision"/);
  assert.equal(writes[0].includes(CALLER_IP), false);
  const marks = seen.filter((s) => s.includes("UPDATE keyless_daily_usage"));
  assert.equal(marks.length, 1);
  assert.equal(marks[0].includes(CALLER_IP), false, "ip_hash だけで照らし、IP は SQL に出ない");

  const second = await payOnce();
  assert.equal(second.status, 200);
  await drain();
  writes = usageWrites();
  assert.equal(writes.length, 1, "同じ呼び手の同じ日の 2 回目は数えない");
});

test("4: 上限に当たっていない呼び手（無料枠が残る・その日の行が無い）は増えない", async () => {
  for (const dailyCount of [37, null]) {
    seen = [];
    __setDbForTests(fakeDb({ dailyCount }) as never);
    const res = await payOnce();
    assert.equal(res.status, 200);
    await drain();
    assert.equal(usageWrites().length, 0, String(dailyCount));
  }
});

test("4: resources/{id}/decision の支払いは route decision で数える", async () => {
  __setDbForTests(fakeDb({ dailyCount: 1000 }) as never);
  await payOnce("overage:resource-decision");
  await drain();
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"decision"/);
  assert.doesNotMatch(writes[0], /"rest:decision"/);
});

test("5: 決済の応答（status・本文・ヘッダ）は、上限に当たった呼び手でも当たっていない呼び手でも同じ", async () => {
  __setDbForTests(fakeDb({ dailyCount: 1000 }) as never);
  const limited = await snapshot(await payOnce());
  await drain();
  __setDbForTests(fakeDb({ dailyCount: 3 }) as never);
  const notLimited = await snapshot(await payOnce());
  await drain();
  assert.deepEqual(limited, notLimited);
  assert.equal(limited.status, 200);
});

test("5: 数える処理の予定入れが投げても、DB が落ちても決済の応答は 200 のまま", async () => {
  __setDbForTests(fakeDb({ dailyCount: 1000 }) as never);
  setAfterResponseSchedulerForTest(() => {
    throw new Error("schedule failed");
  });
  const a = await payOnce();
  assert.equal(a.status, 200);
  assert.equal(a.headers.get("X-Payment-Status"), "settled");

  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const broken = fakeDb({ dailyCount: 1000 });
  const execute = broken.execute;
  broken.execute = async (q: unknown) => {
    if (JSON.stringify(q).includes("UPDATE keyless_daily_usage")) throw new Error("db down");
    return execute(q);
  };
  __setDbForTests(broken as never);
  const b = await payOnce();
  assert.equal(b.status, 200);
  await drain(); // 例外は外へ出ない
  assert.equal(usageWrites().length, 0);
});

test("5: settle が失敗・unknown のときは数えない", async () => {
  __setDbForTests(fakeDb({ dailyCount: 1000 }) as never);
  const header = await x402Header();
  for (const outcome of [
    { kind: "failed", result: { success: false, errorReason: "insufficient_funds" } },
    { kind: "unknown", detail: "timeout" },
  ]) {
    await handleKeylessDailyOveragePayment(
      decisionRequest("/api/v1/decision?url=https://example.com/x", { "PAYMENT-SIGNATURE": header }),
      {},
      "overage:decision",
      okAnswer,
      {
        verifyPayment: async () => ({ isValid: true }),
        settlePayment: async () => outcome as never,
        recordOverage: async () => {},
        paymentStore: createMemoryPaymentStore(),
        paymentResolver: null,
      },
    );
  }
  await drain();
  assert.equal(usageWrites().length, 0);
});

// ---------- 6. 公開の数に出ない ----------

const BASE_ROWS = [
  { day: "2026-12-07", client: "other", route: "rest:decision", count: 5 },
  { day: "2026-12-08", client: "browser", route: "rest:check", count: 3 },
  { day: "2026-12-08", client: "cursor", route: "mcp:find_x402_sellers", count: 2 },
  { day: "2026-12-08", client: "vet402-sdk/1.2.3", route: "decision", count: 4 },
  { day: "2026-12-09", client: "keyless_daily_limit", route: "rest:decision", count: 9 },
];
const NEW_ROWS = [
  { day: "2026-12-08", client: KEYLESS_LIMIT_REF_KEY_CLIENT, route: "rest:decision", count: 2 },
  { day: "2026-12-08", client: KEYLESS_LIMIT_REF_KEY_CLIENT, route: "mcp:initialize", count: 1 },
  { day: "2026-12-10", client: KEYLESS_LIMIT_PAID_SAME_DAY_CLIENT, route: "decision", count: 3 },
];

test("6: 新しい client は決まった名前（種類の上限で other に寄らない）", () => {
  for (const c of NEW_CLIENTS) assert.equal(clientUsageOverflowLabel(c), c);
});

test("6: /stats・日次・週の外からの数・/usage/weekly の行に出ず、既存の値は変わらない", () => {
  for (const c of NEW_CLIENTS) {
    assert.equal(isWeeklyExcludedClient(c), true, c);
    assert.equal(isExternalUsageRow(c, "rest:decision"), false, c);
    assert.equal(isExternalUsageRow(c, "mcp:initialize"), false, c);
    assert.deepEqual(addPublicClientUsageRow(emptyPublicUsageDay("2026-12-08"), c, "rest:decision", 7), emptyPublicUsageDay("2026-12-08"));
  }
  const withNew = [...BASE_ROWS, ...NEW_ROWS];
  assert.deepEqual(countClientUsage(withNew as never, "2026-12-01", "2026-12-31"), countClientUsage(BASE_ROWS as never, "2026-12-01", "2026-12-31"));
  assert.deepEqual(weeklyExternalFromRows(withNew, "2026-12-01"), weeklyExternalFromRows(BASE_ROWS, "2026-12-01"));
  const asCountRows = (rows: typeof BASE_ROWS) => rows.map((r) => ({ client: r.client, n: r.count }));
  const weeklyWith = buildWeeklyClients({ keyless: asCountRows(withNew), keyed: [], newKeys: [], paid: [] });
  const weeklyBase = buildWeeklyClients({ keyless: asCountRows(BASE_ROWS), keyed: [], newKeys: [], paid: [] });
  assert.deepEqual(weeklyWith, weeklyBase);
  assert.equal(JSON.stringify(weeklyWith).includes("keyless_limit_"), false);
  // excluded_clients の配列（公開の欄）は変えない
  assert.deepEqual([...WEEKLY_EXCLUDED_CLIENTS], ["self-monitor", "crawler", "site", "rate_limited"]);
});

test("6: client-usage-public（byDay・weeklyExternal）は新しい行があっても同じ", async () => {
  const read = async (rows: typeof BASE_ROWS) => {
    __setDbForTests({
      execute: async (q: unknown) => {
        const text = JSON.stringify(q);
        if (text.includes("FROM client_usage_daily")) return { rows };
        return { rows: [] };
      },
    } as never);
    const now = new Date("2026-12-13T12:00:00Z");
    const out = await readPublicClientUsage(now);
    return { byDay: out.byDay, weeklyExternal: out.weeklyExternal };
  };
  const base = await read(BASE_ROWS);
  const withNew = await read([...BASE_ROWS, ...NEW_ROWS]);
  assert.deepEqual(withNew, base);
  assert.equal(JSON.stringify(withNew).includes("keyless_limit_"), false);
  // 新しい行だけの日（12-10）は byDay に作らない
  assert.equal(base.byDay.some((d) => d.day === "2026-12-10"), false);
});

test("6: client_usage_daily を読む所は全部、新しい client を除いている（読み手の一覧）", () => {
  // git grep -n client_usage_daily で見つけた読み手。新しい読み手が増えたらここに足す。
  const readers: Array<[string, RegExp]> = [
    ["src/lib/stats/public-stats.ts", /isKeylessLimitCounterClient\(client\)/],
    ["src/lib/api/client-usage-public.ts", /isKeylessLimitCounterClient\(client\)/],
    ["src/lib/api/client-usage-public-aggregate.ts", /isKeylessLimitCounterClient\(client\)/],
    ["src/lib/api/client-usage-weekly.ts", /isKeylessLimitCounterClient\(client\)/],
    ["docs/metrics/site-funnel.sql", /'keyless_limit_ref_key', 'keyless_limit_paid_same_day'/],
  ];
  for (const [file, re] of readers) assert.match(readFileSync(file, "utf8"), re, file);
});

test("2: /signup の頁は ?ref= を（token の形のときだけ）フォームの隠し欄へ渡す", () => {
  const ref = issueLimitRef("r")!;
  assert.equal(signupLimitRefParam(ref), ref);
  for (const bad of ["<script>", "a b", "x".repeat(200), ["a", "b"], "", undefined]) {
    assert.equal(signupLimitRefParam(bad), undefined, String(bad));
  }
  // 頁（サーバ）が searchParams の ref をこの関数に通してクライアントへ渡す（CSS を読むため頁そのものは import できない）
  const page = readFileSync("src/app/signup/page.tsx", "utf8");
  assert.match(page, /const limitRef = signupLimitRefParam\(\(await searchParams\)\?\.ref\);/);
  assert.match(page, /limitRef=\{limitRef\}/);
});

test("プライバシーポリシーの約束: 使用済みの乱数は8日だけ置き、期限の7日より長い", () => {
  assert.equal(USED_WINDOW_MS, 8 * 86_400_000);
  assert.ok(USED_WINDOW_MS > LIMIT_REF_MAX_AGE_SEC * 1000);
});
