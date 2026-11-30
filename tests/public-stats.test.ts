// ============================================================
// /stats と /api/v1/stats/public の数え方（2026-11-30・A-L6）。DB を使わない純関数の試験。
// 守るもの: 自社と自サイトを数えない・巡回は別の行・接続と道具の呼び出しを分ける・鍵ありは持ち主 3 人未満で件数を出さない・
// 読めなかった表は null（0 と混ぜない）・0 の項目も消さない・公開英語の決まり。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StatsView } from "../src/components/stats/StatsView";
import {
  buildPublicStats,
  clientGroup,
  countClientUsage,
  countKeyedUsage,
  isBotClient,
  parseNpmPoint,
  STATS_BOT_RULE,
  STATS_DESCRIPTION,
  STATS_NOTES,
  sumDaily,
  windowFrom,
  type StatsInputs,
} from "../src/lib/stats/public-stats";

const NOW = new Date("2026-11-30T09:00:00Z");

test("窓は今日を含めて 7 日と 30 日", () => {
  assert.equal(windowFrom(NOW, 7), "2026-11-24");
  assert.equal(windowFrom(NOW, 30), "2026-11-01");
});

test("自社の監視・観測所・自サイトは数えず、巡回は別の行、接続と道具の呼び出しは分ける", () => {
  const rows = [
    { day: "2026-11-29", client: "self-monitor", route: "rest:check", count: 100 },
    { day: "2026-11-29", client: "vet402-observatory-l1", route: "rest:check", count: 100 },
    { day: "2026-11-29", client: "kizuna-grant-figures/1", route: "rest:check", count: 100 },
    { day: "2026-11-29", client: "site", route: "rest:check", count: 100 },
    { day: "2026-11-29", client: "crawler", route: "mcp:initialize", count: 40 },
    { day: "2026-11-29", client: "crawler", route: "rest:check", count: 5 },
    { day: "2026-11-29", client: "other", route: "rest:check", count: 7 },
    { day: "2026-11-29", client: "other", route: "decision", count: 2 },
    { day: "2026-11-29", client: "other", route: "rest:decision", count: 1 },
    { day: "2026-11-29", client: "other", route: "resolve", count: 3 },
    { day: "2026-11-29", client: "cursor", route: "mcp:initialize", count: 6 },
    { day: "2026-11-29", client: "claude", route: "mcp:check_x402_seller", count: 4 },
    { day: "2026-11-29", client: "vet402-mcp/1.2.3", route: "mcp:check_x402_seller", count: 2 },
    { day: "2026-11-29", client: "grok-bot", route: "mcp:find_x402_sellers", count: 1 },
    { day: "2026-10-01", client: "other", route: "rest:check", count: 999 },
  ];
  const c = countClientUsage(rows, "2026-11-24", "2026-11-30");
  assert.deepEqual(c.keyless, { check_calls: 7, decision_calls: 3, other_calls: 3 });
  assert.equal(c.mcp.connections, 6);
  assert.equal(c.mcp.tool_calls, 7);
  assert.deepEqual(c.mcp.tool_calls_by_tool, { check_x402_seller: 6, find_x402_sellers: 1 });
  assert.deepEqual(c.mcp.tool_calls_by_client, { claude: 4, "vet402-mcp": 2, "grok-bot": 1 });
  assert.deepEqual(c.mcp.connections_by_client, { cursor: 6 });
  assert.deepEqual(c.bots, { calls: 45, mcp_connections: 40 });
});

test("巡回の判定: crawler と bot を含む名前。grok-bot は MCP の呼び手として数える", () => {
  assert.equal(isBotClient("crawler"), true);
  assert.equal(isBotClient("googlebot"), true);
  assert.equal(isBotClient("grok-bot"), false);
  assert.equal(isBotClient("claude"), false);
  assert.equal(clientGroup("vet402-sdk/0.10.2"), "vet402-sdk");
  assert.equal(clientGroup("other"), "other");
});

test("鍵ありは持ち主が 3 人未満なら件数を出さず、鍵の数と 2 日以上の鍵は出す", () => {
  const rows = [
    { day: "2026-11-28", api_key_id: "k1", owner: "u1", count: 5 },
    { day: "2026-11-29", api_key_id: "k1", owner: "u1", count: 5 },
    { day: "2026-11-29", api_key_id: "k2", owner: "u2", count: 1 },
  ];
  assert.deepEqual(countKeyedUsage(rows, "2026-11-24", "2026-11-30"), {
    calls: null,
    calls_withheld: true,
    keys_used: 2,
    keys_used_on_2_or_more_days: 1,
  });
  const three = [...rows, { day: "2026-11-30", api_key_id: "k3", owner: "u3", count: 2 }];
  assert.equal(countKeyedUsage(three, "2026-11-24", "2026-11-30").calls, 13);
  assert.deepEqual(countKeyedUsage([], "2026-11-24", "2026-11-30"), {
    calls: 0,
    calls_withheld: false,
    keys_used: 0,
    keys_used_on_2_or_more_days: 0,
  });
});

test("読めなかった表は null、読めて 0 件なら 0。両方の窓が出る", () => {
  const empty: StatsInputs = {
    clientRows: [],
    pageViewRows: [],
    keyedRows: [],
    keys: { issued: 0, active: 0 },
    paid: { subscriptions: 0, prepaid_purchases_30d: 0 },
    countingSince: { client_usage: null, page_views: null, keyed_usage: null },
    npm: { readAt: null, packages: [] },
  };
  const zero = buildPublicStats(empty, NOW);
  assert.deepEqual(zero.windows.map((w) => w.days), [7, 30]);
  assert.equal(zero.windows[0].page_views, 0);
  assert.equal(zero.windows[0].mcp?.tool_calls, 0);
  assert.equal(zero.paid?.subscriptions, 0);
  assert.equal(zero.as_of, "2026-11-30T09:00:00Z");

  const unread = buildPublicStats({ ...empty, clientRows: null, pageViewRows: null, keyedRows: null, keys: null, paid: null }, NOW);
  assert.equal(unread.windows[1].page_views, null);
  assert.equal(unread.windows[1].mcp, null);
  assert.equal(unread.windows[1].keyed, null);
  assert.equal(unread.keys, null);
  assert.equal(unread.paid, null);
  assert.equal(sumDaily([{ day: "2026-11-30", count: "3" }, { day: "2026-10-30", count: 9 }], "2026-11-24", "2026-11-30"), 3);
});

test("npm の応答は名前と形を確かめる", () => {
  assert.equal(parseNpmPoint({ downloads: 510, package: "vet402" }, "vet402"), 510);
  assert.equal(parseNpmPoint({ downloads: 510, package: "other" }, "vet402"), null);
  assert.equal(parseNpmPoint({ error: "not found" }, "vet402"), null);
  assert.equal(parseNpmPoint({ downloads: -1, package: "vet402" }, "vet402"), null);
});

test("公開英語: we・em-dash・セミコロンを使わない", () => {
  const page = ["src/app/stats/page.tsx", "src/components/stats/StatsView.tsx"].map((f) => readFileSync(join(process.cwd(), f), "utf8")).join("\n");
  // 頁の地の文（大文字で始まる JSX の文字列）と、文字列の定数。
  const visible = [...page.matchAll(/>\s*([A-Z][^<>{}]*)/g), ...page.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]).join(" ");
  assert.match(visible, /How much vet402 is used/);
  assert.match(visible, /Keys used on 2 or more days/);
  for (const text of [STATS_DESCRIPTION, STATS_BOT_RULE, ...STATS_NOTES, visible]) {
    assert.equal(text.includes("—"), false, `em-dash: ${text.slice(0, 60)}`);
    assert.equal(text.includes(";"), false, `semicolon: ${text.slice(0, 60)}`);
    assert.doesNotMatch(text, /\b(we|our|us)\b/i, text.slice(0, 60));
  }
});

test("頁の本文: 数字・出典・保留・読めなかった項目・npm の行が描かれる", () => {
  const body = buildPublicStats(
    {
      clientRows: [
        { day: "2026-11-29", client: "other", route: "rest:check", count: 7 },
        { day: "2026-11-29", client: "cursor", route: "mcp:initialize", count: 6 },
        { day: "2026-11-20", client: "claude", route: "mcp:check_x402_seller", count: 4 },
      ],
      pageViewRows: [{ day: "2026-11-29", count: 1234 }],
      keyedRows: [{ day: "2026-11-29", api_key_id: "k1", owner: "u1", count: 5 }],
      keys: { issued: 21, active: 19 },
      paid: { subscriptions: 0, prepaid_purchases_30d: 0 },
      countingSince: { client_usage: "2026-10-11", page_views: "2026-11-09", keyed_usage: "2026-10-26" },
      npm: { readAt: "2026-11-30T08:00:00Z", packages: [{ package: "vet402", last_week: 510, last_month: null }] },
    },
    NOW,
  );
  const html = renderToStaticMarkup(createElement(StatsView, { body }));
  assert.match(html, /<td>Page views<\/td><td>1,234<\/td><td>1,234<\/td>/);
  assert.match(html, /<td>MCP tool calls<\/td><td>0<\/td><td>4<\/td>/);
  assert.match(html, /<td>Keyed decision calls<\/td><td>withheld<\/td><td>withheld<\/td>/);
  assert.match(html, /API keys issued: 21\. Not revoked: 19\./);
  assert.match(html, /Paid subscriptions: 0\./);
  assert.match(html, /<code>vet402<\/code><\/td><td>510<\/td><td>not read<\/td>/);
  assert.match(html, /npm read at 2026-11-30T08:00:00Z/);
  assert.match(html, /Keyless calls and MCP: 2026-10-11/);
  assert.match(html, /<code>check_x402_seller<\/code>: 4/);
  const empty = renderToStaticMarkup(createElement(StatsView, { body: null }));
  assert.match(empty, /could not be read just now/);
});
