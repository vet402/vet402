// 鍵なし decision の日の枠を超えた応答を、client_usage_daily の client "keyless_daily_limit" に 1 回数える。
// レールがあれば HTTP 402、無ければ HTTP 429。本文の error はどちらも keyless_daily_limit。status では落とさない。
// 402/429 の本文・決済ヘッダは変えない。枠内と、/check の分あたり 429 は数えない（分あたりは rate_limited だけ）。
// 数える処理が落ちても 402 は返す。IP・ip_hash・UA の生の値は書かない。
//
// Run: env -u DATABASE_URL -u POSTGRES_URL npx tsx --test tests/keyless-daily-limit-count.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import { handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { keylessDailyHttpGate } from "@/lib/keyless-daily/gate";
import { setPaymentCoreStoreModeForTest } from "@/lib/paid-check/route-store";
import { buildKeylessDailyLimitResponse } from "@/lib/keyless-daily/limit-response";
import { countClientUsage } from "@/lib/stats/public-stats";
import { addPublicClientUsageRow, emptyPublicUsageDay, isExternalUsageRow } from "@/lib/api/client-usage-public-aggregate";
import { readPublicClientUsage } from "@/lib/api/client-usage-public";
import { loadWeeklyClientUsage, parseWeeklyUsageQuery, WEEKLY_EXCLUDED_CLIENTS } from "@/lib/api/client-usage-weekly";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const CALLER_IP = "203.0.113.241";
const CALLER_UA = "NotARealBrowser/1.2.3";
const ENV_KEYS = ["KEYLESS_DAILY_X402", "X402_OVERAGE_PRICE_ATOMIC", "PAID_CHECK_BASE_PAYTO", "PROXY_HEADER_SOURCE", "DATABASE_URL"] as const;

let envSnap: Record<string, string | undefined>;
let tasks: Array<() => Promise<void>>;
let seen: string[];

function sqlText(q: unknown): string {
  return JSON.stringify(q);
}

function usageWrites(): string[] {
  return seen.filter((s) => s.includes("client_usage_daily") && !s.includes("client_usage_keyed_daily") && !s.includes("client_usage_paid_daily") && !s.includes("client_usage_daily_network"));
}

function rateLimitDb(execute: (q: unknown) => Promise<{ rows: unknown[] }>) {
  return {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [{ count: 1, resetAt: new Date(Date.now() + 60_000) }],
        }),
      }),
    }),
    execute,
  };
}

function exceededDb(opts: { failUsageWrite?: boolean } = {}) {
  return rateLimitDb(async (q) => {
    const text = sqlText(q);
    seen.push(text);
    if (text.includes("keyless_week_salts") && text.includes("SELECT")) return { rows: [{ salt: "ab".repeat(32) }] };
    if (text.includes("keyless_daily_usage")) return { rows: [] };
    if (opts.failUsageWrite && text.includes("client_usage_daily")) throw new Error("usage write failed");
    return { rows: [] };
  });
}

beforeEach(() => {
  envSnap = {};
  for (const k of ENV_KEYS) envSnap[k] = process.env[k];
  delete process.env.DATABASE_URL;
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.X402_OVERAGE_PRICE_ATOMIC = "3000";
  process.env.PAID_CHECK_BASE_PAYTO = PAY_TO;
  process.env.PROXY_HEADER_SOURCE = "generic";
  tasks = [];
  seen = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
});

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  setPaymentCoreStoreModeForTest(null);
  __setDbForTests(null);
  for (const k of ENV_KEYS) {
    if (envSnap[k] === undefined) delete process.env[k];
    else process.env[k] = envSnap[k];
  }
});

function decisionRequest(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", {
    headers: { "x-real-ip": CALLER_IP, "user-agent": CALLER_UA, ...headers },
  });
}

async function drain(): Promise<void> {
  while (tasks.length) await tasks.shift()!();
}

test("decision の日の枠の 402 は keyless_daily_limit を 1 件足し、本文と PAYMENT-REQUIRED は決済の 402 のまま", async () => {
  __setDbForTests(exceededDb() as never);
  const req = decisionRequest();
  const res = await handleKeylessCheckRoute(req, "rest:decision", async () => new Response("{}", { status: 200 }));
  assert.equal(res.status, 402);
  const body = await res.json();
  const built = await buildKeylessDailyLimitResponse(req, {});
  assert.deepEqual(body, await built.json());
  assert.equal(body.error, "keyless_daily_limit");
  assert.equal(body.limit, 1000);
  assert.equal(body.accepts[0].amount, "3000");
  assert.equal(body.accepts[0].payTo, PAY_TO);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), built.headers.get("PAYMENT-REQUIRED"));
  assert.equal(tasks.length, 1);
  await drain();
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"keyless_daily_limit"/);
  assert.match(writes[0], /"rest:decision"/);
  assert.doesNotMatch(writes[0], /rate_limited/);
  assert.doesNotMatch(writes[0], /ip_hash|user-agent|user_agent/i);
  assert.equal(writes[0].includes(CALLER_IP), false);
  assert.equal(writes[0].includes(CALLER_UA), false);
});

test("resources decision の日の枠の 402 は route decision で 1 件だけ数える", async () => {
  __setDbForTests(exceededDb() as never);
  const req = new NextRequest("https://vet402.com/api/v1/resources/ab/decision", {
    headers: { "x-real-ip": CALLER_IP, "user-agent": CALLER_UA },
  });
  const res = await keylessDailyHttpGate(req, {}, "overage:resource-decision", async () => new Response("{}", { status: 200 }));
  assert.ok(res);
  assert.equal(res!.status, 402);
  assert.equal(tasks.length, 1);
  await drain();
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"keyless_daily_limit"/);
  assert.match(writes[0], /"decision"/);
  assert.doesNotMatch(writes[0], /"rest:decision"/);
});

test("数える書き込みが落ちても日の枠の 402 の本文は返す", async () => {
  __setDbForTests(exceededDb({ failUsageWrite: true }) as never);
  const res = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", async () => new Response("{}", { status: 200 }));
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.error, "keyless_daily_limit");
  assert.equal(body.accepts[0].amount, "3000");
  assert.equal(body.accepts[0].payTo, PAY_TO);
  assert.equal(tasks.length, 1);
  await assert.doesNotReject(drain());
});

test("数える予約そのものが落ちても日の枠の 402 は返す", async () => {
  __setDbForTests(exceededDb() as never);
  setAfterResponseSchedulerForTest(() => {
    throw new Error("schedule failed");
  });
  const res = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", async () => new Response("{}", { status: 200 }));
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.error, "keyless_daily_limit");
  assert.equal(body.limit, 1000);
});

test("レールが無い日の枠の 429 は keyless_daily_limit を 1 件だけ数え、本文は 429 のまま", async () => {
  delete process.env.PAID_CHECK_BASE_PAYTO;
  __setDbForTests(exceededDb() as never);
  const req = decisionRequest();
  const res = await handleKeylessCheckRoute(req, "rest:decision", async () => new Response("{}", { status: 200 }));
  assert.equal(res.status, 429);
  const body = await res.json();
  const built = await buildKeylessDailyLimitResponse(req, {});
  assert.deepEqual(body, await built.json());
  assert.equal(body.error, "keyless_daily_limit");
  assert.equal(body.accepts, undefined);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  assert.equal(tasks.length, 1);
  await drain();
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"keyless_daily_limit"/);
  assert.match(writes[0], /"rest:decision"/);
  assert.doesNotMatch(writes[0], /rate_limited/);
  assert.equal(writes[0].includes(CALLER_IP), false);
  assert.equal(writes[0].includes(CALLER_UA), false);
});

test("枠内の decision は keyless_daily_limit を数えない", async () => {
  __setDbForTests(
    rateLimitDb(async (q) => {
      const text = sqlText(q);
      seen.push(text);
      if (text.includes("keyless_week_salts") && text.includes("SELECT")) return { rows: [{ salt: "ab".repeat(32) }] };
      if (text.includes("keyless_daily_usage")) return { rows: [{ count: 1 }] };
      return { rows: [] };
    }) as never,
  );
  const res = await handleKeylessCheckRoute(decisionRequest(), "rest:decision", async () => new Response("{}", { status: 200 }));
  assert.equal(res.status, 200);
  assert.ok(seen.some((s) => s.includes("keyless_daily_usage")));
  await drain();
  assert.equal(usageWrites().some((s) => s.includes("keyless_daily_limit")), false);
});

test("壊れた支払いヘッダの 402 は日の枠の件数に足さない", async () => {
  __setDbForTests(exceededDb() as never);
  // This fake database has no payment tables. Production has them, and without them the answer is 503 before the header is read.
  setPaymentCoreStoreModeForTest("postgres");
  const req = decisionRequest({ "payment-signature": "not-a-payment" });
  const res = await keylessDailyHttpGate(req, {}, "overage:decision", async () => new Response("{}", { status: 200 }));
  assert.ok(res);
  assert.equal(res!.status, 402);
  const body = await res!.json();
  assert.equal(body.error, "payment_header_not_base64_json");
  assert.equal(body.accepts[0].payTo, PAY_TO);
  await drain();
  assert.equal(usageWrites().length, 0);
});

test("/check の分あたり 429 は rate_limited だけで、keyless_daily_limit は増えない", async () => {
  __setDbForTests({
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [{ count: 9999, resetAt: new Date(Date.now() + 60_000) }],
        }),
      }),
    }),
    execute: async (q: unknown) => {
      seen.push(sqlText(q));
      return { rows: [] };
    },
  } as never);
  const req = new NextRequest("https://vet402.com/api/v1/check?url=https://example.com/x", {
    headers: { "x-real-ip": CALLER_IP, "user-agent": CALLER_UA },
  });
  const res = await handleKeylessCheckRoute(req, "rest:check", async () => new Response("{}", { status: 200 }));
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.error, "rate_limited");
  assert.equal(tasks.length, 1);
  await drain();
  const writes = usageWrites();
  assert.equal(writes.length, 1);
  assert.match(writes[0], /"rate_limited"/);
  assert.match(writes[0], /"rest:check"/);
  assert.doesNotMatch(writes[0], /keyless_daily_limit/);
  assert.equal(writes[0].includes(CALLER_IP), false);
  assert.equal(writes[0].includes(CALLER_UA), false);
});

test("週の口は日の枠の 402 を別欄にし、鍵なし 200 の件数は変えない", async () => {
  __setDbForTests({
    execute: async (q: unknown) => {
      const text = sqlText(q);
      if (text.includes("to_regclass")) {
        if (text.includes("x402_overage_payments") && !text.includes("client_usage_keyed_daily")) {
          return { rows: [{ name: "x402_overage_payments", present: null }] };
        }
        return {
          rows: [
            { name: "client_usage_keyed_daily", present: "client_usage_keyed_daily" },
            { name: "api_key_entry", present: "api_key_entry" },
            { name: "client_usage_paid_daily", present: "client_usage_paid_daily" },
          ],
        };
      }
      if (text.includes("client_usage_paid_daily") || text.includes("client_usage_keyed_daily") || text.includes("api_key_entry")) {
        return { rows: [] };
      }
      // 2026-12-14: 日の上限の行は口ごとに別の問い合わせで読む（keyless_daily_limit_by_route）。
      if (text.includes("client_usage_daily") && text.includes("GROUP BY route")) {
        return { rows: [{ route: "rest:decision", n: 8 }, { route: "decision", n: 4 }] };
      }
      if (text.includes("client_usage_daily") && text.includes("min(day)")) {
        return { rows: [{ first_day: null }] };
      }
      if (text.includes("client_usage_daily")) {
        return {
          rows: [
            { client: "other", n: 5 },
            { client: "keyless_daily_limit", n: 8 },
            { client: "keyless_daily_limit", n: 4 },
          ],
        };
      }
      return { rows: [] };
    },
  } as never);
  const query = parseWeeklyUsageQuery("2026-11-30", new Date("2026-12-09T00:00:00Z"));
  assert.equal(query.ok, true);
  if (!query.ok) return;
  const weekly = await loadWeeklyClientUsage(query, new Date("2026-12-09T00:00:00Z"));
  assert.equal(weekly.keyless_daily_limit_calls, 12);
  assert.deepEqual(weekly.keyless_daily_limit_by_route, { "rest:decision": 8, decision: 4 });
  assert.equal(weekly.keyless_daily_limit_mcp_calls, 0);
  assert.equal(weekly.keyless_daily_limit_check.caller_days_used_up, null, "no recorded day yet is null, not 0");
  assert.equal(weekly.totals.keyless_calls, 5);
  assert.equal(weekly.clients.some((c) => c.client === "keyless_daily_limit"), false);
  assert.deepEqual(weekly.excluded_clients, [...WEEKLY_EXCLUDED_CLIENTS]);
  assert.equal(weekly.clients.find((c) => c.client === "other")?.keyless_calls, 5);
});

test("公開の 200 集計は keyless_daily_limit の行を decision に足さない", () => {
  const rows = [
    { day: "2026-11-29", client: "other", route: "decision", count: 2 },
    { day: "2026-11-29", client: "other", route: "rest:decision", count: 1 },
    { day: "2026-11-29", client: "keyless_daily_limit", route: "decision", count: 40 },
    { day: "2026-11-29", client: "keyless_daily_limit", route: "rest:decision", count: 9 },
    { day: "2026-11-29", client: "rate_limited", route: "rest:check", count: 3 },
  ];
  const counted = countClientUsage(rows, "2026-11-24", "2026-11-30");
  assert.equal(counted.keyless.decision_calls, 3);
  assert.equal(counted.keyless.check_calls, 3);
  const slot = [rows[2], rows[3]].reduce(
    (acc, r) => addPublicClientUsageRow(acc, r.client, r.route, r.count),
    emptyPublicUsageDay("2026-11-29"),
  );
  assert.equal(slot.decision, 0);
  assert.equal(slot.otherRoutes, 0);
  assert.equal(isExternalUsageRow("keyless_daily_limit", "decision"), false);
  assert.equal(isExternalUsageRow("other", "decision"), true);
});

test("公開の byDay は keyless_daily_limit だけの日を作らず、他の行がある日の値は変えない", async () => {
  const rows = [
    { day: "2026-12-11", client: "keyless_daily_limit", route: "decision", count: 7 },
    { day: "2026-12-11", client: "keyless_daily_limit", route: "rest:decision", count: 2 },
    { day: "2026-12-10", client: "self-monitor", route: "decision", count: 4 },
    { day: "2026-11-29", client: "other", route: "decision", count: 2 },
    { day: "2026-11-29", client: "other", route: "rest:decision", count: 1 },
    { day: "2026-11-29", client: "keyless_daily_limit", route: "decision", count: 40 },
    { day: "2026-11-29", client: "keyless_daily_limit", route: "rest:decision", count: 9 },
    { day: "2026-11-29", client: "rate_limited", route: "rest:check", count: 3 },
  ];
  __setDbForTests({
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      if (text.includes("client_usage_daily")) return { rows };
      return { rows: [] };
    },
  });
  const usage = await readPublicClientUsage(new Date("2026-12-11T12:00:00.000Z"));
  assert.deepEqual(usage.byDay, [
    {
      day: "2026-11-29",
      decision: 2,
      check: 3,
      resolve: 0,
      mcp: 0,
      mcpHandshakes: 0,
      sdk: 0,
      otherRoutes: 1,
    },
  ]);
  assert.deepEqual(usage.weeklyExternal, [{ weekStart: "2026-11-23", externalCalls: 6 }]);
});

test("site-funnel の keyless_external_calls は keyless_daily_limit を足さない", () => {
  const sql = readFileSync("docs/metrics/site-funnel.sql", "utf8");
  // 2026-12-13: 日の上限からの鍵の作成・同じ日の支払い（呼び出しではない行）も足さない。
  assert.match(
    sql,
    /c\.client NOT IN \('self-monitor', 'crawler', 'site', 'keyless_daily_limit', 'keyless_limit_ref_key', 'keyless_limit_paid_same_day', 'keyless_daily_limit_reached'\)/,
  );
});

test("週の口の keyless_daily_limit_calls は UTC 週の合計と書く", () => {
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  const docs = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  // 2026-12-14: 上限は decision だけでなく /check にも掛かるので「decision cap」と言わない（同じ数・同じ強さで突き合わせる）。
  const sentence = "past the free key-less cap, summed across that UTC week";
  assert.equal(openapi.split(sentence).length - 1, 2);
  assert.equal(docs.split(sentence).length - 1, 1);
  assert.equal(openapi.includes("for one UTC day"), false);
  assert.equal(docs.includes("for one UTC day"), false);
  assert.match(openapi, /left out of keyless_calls/);
  assert.match(docs, /left out of keyless_calls/);
});
