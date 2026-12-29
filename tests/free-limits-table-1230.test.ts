// 鍵なしの枠の表と /connect.md（2026-12-30・10 巡目 280・284・285・270）。数字は実装の定数から作り、配る文と照合する。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

process.env.KEYLESS_DAILY_X402 = "1";

import { freeLimitsTable } from "@/lib/api/keyless-limits";
import { keylessAfterPayPerMinute, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { KEYLESS_DAILY_CHECK_LIMIT, KEYLESS_DAILY_MCP_LIMIT } from "@/lib/keyless-daily/config";
import { MCP_DEFAULT_PER_MIN, MCP_FIND_PER_MIN } from "@/lib/mcp/public-limits";
import { renderConnectMarkdown } from "@/lib/connect/connect-markdown";
import { CONNECT_CHOICES, CONNECT_KEYLESS_CHECK_CURL, CONNECT_KEYLESS_SDK, CONNECT_MCP } from "@/lib/connect/snippets";
import { PAY_FUNCTION } from "@/lib/docs/safe-pay-page-text";
import { KNOWN_JOBS } from "@/lib/find/topics";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { shortUrlRefusalText } from "@/lib/short-url/refusal";

const rowOf = (table: string, head: string): string[] => {
  const row = table.split("\n").find((l) => l.startsWith(`| ${head}`));
  assert.ok(row, head);
  return row.split("|").slice(2, -1).map((c) => c.trim());
};

test("表の 1 行ずつが、口の実装の定数と同じ", () => {
  const t = freeLimitsTable();
  const day = KEYLESS_DAILY_CHECK_LIMIT.toLocaleString("en-US");
  assert.deepEqual(rowOf(t, "GET /api/v1/check and"), [day, String(keylessResolvePerMinute())]);
  assert.deepEqual(rowOf(t, "GET /api/v1/find"), ["no per-day count", String(keylessResolvePerMinute())]);
  assert.deepEqual(rowOf(t, "POST /api/v1/check/presign"), ["no per-day count", String(keylessResolvePerMinute())]);
  assert.deepEqual(rowOf(t, "POST /api/v1/after-pay"), ["no per-day count", String(keylessAfterPayPerMinute())]);
  assert.deepEqual(rowOf(t, "MCP check_x402_seller"), ["no per-day count", String(MCP_DEFAULT_PER_MIN)]);
  const other = rowOf(t, "Other MCP tools");
  assert.equal(other[0], String(KEYLESS_DAILY_MCP_LIMIT));
  assert.ok(other[1]!.startsWith(`${MCP_DEFAULT_PER_MIN},`) && other[1]!.includes(`find_x402_sellers ${MCP_FIND_PER_MIN}`));
});

test("llms.txt と /connect.md は同じ表を載せる", () => {
  assert.ok(readFileSync("public/llms.txt", "utf8").includes(freeLimitsTable()));
  assert.ok(renderConnectMarkdown().includes(freeLimitsTable()));
});

test("/connect.md は頁の見本を全部、文字で持つ", async () => {
  const { GET } = await import("@/app/connect.md/route");
  const res = GET();
  assert.match(res.headers.get("content-type") ?? "", /^text\/markdown/);
  const md = await res.text();
  const codes = [CONNECT_KEYLESS_CHECK_CURL, CONNECT_KEYLESS_SDK, CONNECT_MCP.code, ...CONNECT_CHOICES.flatMap((c) => c.stacks.map((s) => s.code))];
  assert.ok(codes.length > 4);
  for (const code of codes) assert.ok(md.includes(code), code.slice(0, 60));
  for (const link of ["/docs/sdk.md", "/docs/api.md", "/docs/mcp.md"]) assert.ok(md.includes(`https://vet402.com${link}`), link);
});

test("safePay の見本は、名指しした URL のほかに払わない設定で始まる", () => {
  assert.match(PAY_FUNCTION, /\n\s+fallback: "off",/);
  assert.doesNotMatch(PAY_FUNCTION, /\n\s+fallback: "same-use"/);
});

test("/find だけを開くと、vet402 が知っている用途の名が全部読め、入口の頁がそこを指す", () => {
  const text = shortUrlRefusalText("find_words");
  for (const job of KNOWN_JOBS) assert.ok(text.includes(job), job);
  assert.match(renderEntryMarkdown(), /Jobs: \/find\n/);
});
