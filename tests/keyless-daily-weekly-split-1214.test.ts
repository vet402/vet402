// 2026-12-14: 週の口の keyless_daily_limit を口ごとに分け、呼び手の分布と上限の食い違いを並べる（純粋関数の部分）。
// DB を通す確かめは tests/keyless-daily-scope-1214.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildKeylessDailyLimitCheck,
  splitKeylessDailyLimitRows,
} from "@/lib/api/client-usage-weekly";
import { dailyLimitUsageRoute, mcpDailyLimitUsageRoute } from "@/lib/keyless-daily/limit-route";
import { KEYLESS_DAILY_LIMIT_REACHED_CLIENT, isKeylessLimitCounterClient, FIXED_CLIENTS } from "@/lib/api/client-usage";

test("splitKeylessDailyLimitRows: HTTP の口の合計は今の keyless_daily_limit_calls、MCP は別の合計", () => {
  const out = splitKeylessDailyLimitRows([
    { route: "rest:decision", n: "3" },
    { route: "decision", n: 2 },
    { route: "rest:check", n: 5 },
    { route: "mcp:check_x402_seller", n: 4 },
    { route: "mcp:other_tool", n: 1 },
    { route: "resolve", n: 0 },
  ]);
  assert.equal(out.http, 10);
  assert.equal(out.mcp, 5);
  assert.deepEqual(out.byRoute, {
    "rest:decision": 3,
    decision: 2,
    "rest:check": 5,
    "mcp:check_x402_seller": 4,
    "mcp:other_tool": 1,
  });
  assert.deepEqual(splitKeylessDailyLimitRows([]), { byRoute: {}, http: 0, mcp: 0 });
});

test("buildKeylessDailyLimitCheck: 0 と取れない（null）を分け、分布の超えが使い切りを上回ったら possible_gap", () => {
  const ok = buildKeylessDailyLimitCheck({ capOn: true, overLimit: 0, usedUp: 0, usedUpFrom: "2026-12-14" });
  assert.equal(ok.status, "ok");
  assert.equal(ok.caller_days_over_limit_incl_uncapped, 0);
  assert.equal(ok.caller_days_used_up, 0);
  assert.equal(ok.possible_gap, false);
  assert.equal(ok.limit, 1100);

  const hole = buildKeylessDailyLimitCheck({ capOn: true, overLimit: 3, usedUp: 1, usedUpFrom: "2026-12-14" });
  assert.equal(hole.possible_gap, true, "a caller-day over the limit that never used the cap up is worth a look");
  // 監査 N7: 分布は上限の外の check_x402_seller も数える。欄の名前と説明でそれが分かり、possible_gap を穴の証明と言わない。
  assert.ok(!("mismatch" in hole) && !("caller_days_over_limit" in hole), "old names that read as proof are gone");
  assert.match(hole.note, /check_x402_seller, which is outside both caps/);
  assert.match(hole.note, /not proof of a gap/);

  const normal = buildKeylessDailyLimitCheck({ capOn: true, overLimit: 1, usedUp: 4, usedUpFrom: "2026-12-14" });
  assert.equal(normal.possible_gap, false, "the cap counts more routes than the distribution, so more used-up days is normal");

  const unread = buildKeylessDailyLimitCheck({ capOn: true, overLimit: null, usedUp: 2, usedUpFrom: "2026-12-14" });
  assert.equal(unread.status, "not_comparable");
  assert.equal(unread.caller_days_over_limit_incl_uncapped, null);
  assert.equal(unread.possible_gap, null);

  const notYet = buildKeylessDailyLimitCheck({ capOn: true, overLimit: 0, usedUp: null, usedUpFrom: null });
  assert.equal(notYet.caller_days_used_up, null, "before the first recorded day it is not 0");
  assert.equal(notYet.possible_gap, null);

  const off = buildKeylessDailyLimitCheck({ capOn: false, overLimit: 5, usedUp: 7, usedUpFrom: "2026-12-14" });
  assert.equal(off.status, "cap_off");
  assert.equal(off.caller_days_used_up, null);
  assert.equal(off.possible_gap, null);
});

test("口の名前: 台帳の既存の 2 行は今の口のまま、MCP は道具ごと（呼び手の選んだ名前は mcp:other_tool）", () => {
  assert.equal(dailyLimitUsageRoute("overage:decision"), "rest:decision");
  assert.equal(dailyLimitUsageRoute("overage:resource-decision"), "decision");
  assert.equal(mcpDailyLimitUsageRoute("check_x402_seller"), "mcp:check_x402_seller");
  assert.equal(mcpDailyLimitUsageRoute("find_x402_sellers"), "mcp:find_x402_sellers");
  assert.equal(mcpDailyLimitUsageRoute("initialize"), "mcp:other_tool");
  assert.equal(mcpDailyLimitUsageRoute("anything; DROP TABLE"), "mcp:other_tool");
});

test("keyless_daily_limit_reached は呼び出しの公開の数に混ざらず、決まった名前で、プライバシーポリシーに載る", () => {
  assert.equal(isKeylessLimitCounterClient(KEYLESS_DAILY_LIMIT_REACHED_CLIENT), true);
  assert.ok(FIXED_CLIENTS.includes(KEYLESS_DAILY_LIMIT_REACHED_CLIENT));
  const privacy = readFileSync("src/app/legal/privacy/page.tsx", "utf8");
  assert.match(privacy, /<code>keyless_daily_limit_reached<\/code>/);
  const funnel = readFileSync("docs/metrics/site-funnel.sql", "utf8");
  assert.match(funnel, /'keyless_daily_limit_reached'\)/);
});

test("週の口の新しい欄は openapi と /docs の両方に書いてある", () => {
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  const docs = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  for (const field of ["keyless_daily_limit_by_route", "keyless_daily_limit_mcp_calls", "keyless_daily_limit_check", "caller_days_over_limit_incl_uncapped", "caller_days_used_up", "possible_gap", "caller_max_by_day", "days_with_caller_over_limit_incl_uncapped"]) {
    assert.ok(openapi.includes(field), `openapi: ${field}`);
    assert.ok(docs.includes(field), `docs: ${field}`);
  }
});
