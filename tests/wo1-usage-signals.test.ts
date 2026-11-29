// WO-1（2026-11-29）: 公開の利用シグナル。MCP の数え漏れ・週の呼び手・上位1の占有率・自分の呼び出しの除外。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addPublicClientUsageRow,
  callerWeek,
  emptyPublicUsageDay,
  top1ShareOf,
} from "@/lib/api/client-usage-public-aggregate";
import { isCountableCaller, scheduleKeylessCallerRecord } from "@/lib/api/keyless-callers";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

function sum(rows: { client: string; route: string; count: number }[]) {
  return rows.reduce((slot, r) => addPublicClientUsageRow(slot, r.client, r.route, r.count), emptyPublicUsageDay("2026-11-28"));
}

test("MCP tool calls count under mcp whatever the client calls itself", () => {
  const slot = sum([
    { client: "other", route: "mcp:check_x402_seller", count: 3 },
    { client: "cursor", route: "mcp:find_x402_sellers", count: 2 },
    { client: "claude", route: "mcp:check_my_x402_endpoint", count: 1 },
    { client: "vet402-mcp/1.0.2", route: "mcp:check_x402_seller", count: 4 },
  ]);
  assert.equal(slot.mcp, 10);
  assert.equal(slot.otherRoutes, 0, "MCP tool calls no longer hide in otherRoutes");
});

test("MCP handshakes are counted apart from tool calls", () => {
  const slot = sum([
    { client: "other", route: "mcp:initialize", count: 100 },
    { client: "vet402-mcp/1.0.2", route: "mcp:initialize", count: 5 },
    { client: "other", route: "mcp:check_x402_seller", count: 1 },
  ]);
  assert.equal(slot.mcpHandshakes, 105);
  assert.equal(slot.mcp, 1);
});

test("vet402's own monitors stay out of every count", () => {
  const slot = sum([
    { client: "self-monitor", route: "mcp:check_x402_seller", count: 9 },
    { client: "self-monitor", route: "decision", count: 9 },
    { client: "vet402-observatory-l1", route: "rest:check", count: 9 },
    { client: "kizuna-watch", route: "mcp:initialize", count: 9 },
  ]);
  assert.deepEqual(slot, emptyPublicUsageDay("2026-11-28"));
});

test("top1Share is the busiest caller's share, rounded to 3 places, and null without counts", () => {
  assert.equal(top1ShareOf(3, 1), 0.333);
  assert.equal(top1ShareOf(100, 100), 1);
  assert.equal(top1ShareOf(null, null), null);
  assert.equal(top1ShareOf(0, 0), null);
  assert.equal(top1ShareOf(5, 6), null, "a top caller above the total is a broken read, not a share");
});

test("callerWeek adds keyless and keyed callers and keeps inProgress only while counting", () => {
  assert.deepEqual(callerWeek({ weekStart: "2026-11-23", keylessCallers: 91, keyedCallers: 2, totalCalls: 200, top1Calls: 50 }), {
    weekStart: "2026-11-23",
    keylessCallers: 91,
    keyedCallers: 2,
    callers: 93,
    top1Share: 0.25,
  });
  assert.equal(callerWeek({ weekStart: "2026-11-30", keylessCallers: 1, keyedCallers: 0, inProgress: true }).inProgress, true);
});

function headers(ua: string, extra: Record<string, string> = {}) {
  return new Headers({ "user-agent": ua, "x-forwarded-for": "203.0.113.7", ...extra });
}

test("own monitors, crawlers and the own site are not counted as callers", () => {
  assert.equal(isCountableCaller(headers("vet402-observatory-l1/1.0")), false);
  assert.equal(isCountableCaller(headers("kizuna-watch/1.0")), false);
  assert.equal(isCountableCaller(headers("Googlebot/2.1 (+http://www.google.com/bot.html)")), false);
  assert.equal(isCountableCaller(headers("vet402-sdk/0.10.4")), true);
  assert.equal(isCountableCaller(headers("curl/8.4.0")), true);
});

test("scheduleKeylessCallerRecord schedules nothing for vet402's own monitor", () => {
  const pending: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => pending.push(task));
  try {
    scheduleKeylessCallerRecord(headers("vet402-observatory-l1/1.0"));
    assert.equal(pending.length, 0);
    scheduleKeylessCallerRecord(headers("curl/8.4.0"));
    assert.equal(pending.length, 1);
  } finally {
    setAfterResponseSchedulerForTest(null);
  }
});

test("the WO-1 SQL only adds columns", () => {
  const sql = readFileSync("scripts/sql/2026-11-30-keyless-caller-calls.sql", "utf8");
  const statements = sql.split("\n").filter((l) => /^\s*(ALTER|CREATE|DROP|DELETE|UPDATE|TRUNCATE)/i.test(l));
  assert.equal(statements.length, 3);
  for (const s of statements) assert.match(s, /^ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS /);
});

test("the decision route and MCP tool calls feed the weekly caller count", () => {
  const decision = readFileSync("src/app/api/v1/resources/[resourceId]/decision/route.ts", "utf8");
  assert.match(decision, /recordClientUsage\(request\.headers, "decision"[^\n]*\n[^\n]*\n\s*scheduleKeylessCallerRecord\(request\.headers\)/);
  const mcp = readFileSync("src/app/api/mcp/route.ts", "utf8");
  assert.match(mcp, /if \(isKeylessRequest\(request\.headers\)\) scheduleKeylessCallerRecord\(request\.headers\)/);
});
