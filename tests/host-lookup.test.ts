// host_lookup_daily の DB を使わない部分（src/lib/api/host-lookup.ts・2026-12-14）。
// host の切り出し・呼び手の種類・数える MCP の道具の名前・記録が例外を外へ出さないこと。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOST_LOOKUP_CALLER_KINDS,
  HOST_LOOKUP_MCP_TOOLS,
  hostLookupHostOf,
  mcpHostLookupCallerKind,
  recordCheckRouteHostLookup,
  recordMcpHostLookup,
  restHostLookupCallerKind,
} from "@/lib/api/host-lookup";
import { censusHostOfResourceKey } from "@/lib/observatory/census-host";
import { sellerHostOfResourceKey } from "@/lib/observatory/l1-priority";
import { TOOL_NAMES } from "@/lib/mcp/tools";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

const h = (o: Record<string, string>) => new Headers(o);

test("hostLookupHostOf: host だけを返す（パス・クエリ・ポート・userinfo は落とす）。URL でないものは null", () => {
  assert.equal(hostLookupHostOf("https://API.Example.com:8443/v1/x?q=secret#f"), "api.example.com");
  assert.equal(hostLookupHostOf("https://user:pw@api.example.com/x"), "api.example.com");
  assert.equal(hostLookupHostOf("https://例え.jp/x"), "xn--r8jz45g.jp");
  assert.equal(hostLookupHostOf("http://plain.example/x"), "plain.example");
  for (const bad of [null, undefined, "", "   ", "not a url", "ftp://x.example/a", "javascript:alert(1)", `https://${"a".repeat(5000)}.example/`]) {
    assert.equal(hostLookupHostOf(bad as string | null | undefined), null, String(bad).slice(0, 40));
  }
});

test("census の TS 版は 1 つ（l1-priority の sellerHostOfResourceKey は census-host に寄せた）", () => {
  for (const rk of ["Api.Example.com:4449/v1", "shop.example/route", "x.example.", "[::1]:8080/x"]) {
    assert.equal(sellerHostOfResourceKey(rk), censusHostOfResourceKey(rk));
  }
});

test("restHostLookupCallerKind: self-monitor → keyed → crawler・site・browser → other", () => {
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "vet402-claims-canary/1" }), true), "self-monitor");
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "kizuna-grant-figures/1" }), false), "self-monitor");
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "curl/8" }), true), "keyed");
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "Googlebot/2.1" }), false), "crawler");
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "Mozilla/5.0", "sec-fetch-site": "same-origin" }), false), "site");
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "Mozilla/5.0" }), false), "browser");
  assert.equal(restHostLookupCallerKind(h({ "user-agent": "vet402-sdk/1.2.3" }), false), "other");
  assert.equal(restHostLookupCallerKind(h({}), false), "other");
  for (const kind of ["self-monitor", "keyed", "crawler", "site", "browser", "other"]) {
    assert.ok((HOST_LOOKUP_CALLER_KINDS as readonly string[]).includes(kind));
  }
});

test("mcpHostLookupCallerKind: 自社の監視だけ self-monitor、それ以外（bot を名乗っても）は mcp", () => {
  assert.equal(mcpHostLookupCallerKind(h({ "user-agent": "kizuna-mcp-check/1" })), "self-monitor");
  assert.equal(mcpHostLookupCallerKind(h({ "user-agent": "grok-bot/1.0" })), "mcp");
  assert.equal(mcpHostLookupCallerKind(h({})), "mcp");
});

test("数える MCP の道具の名前は TOOL_NAMES にある（名前が変わったら落ちる）", () => {
  const names = Object.values(TOOL_NAMES) as string[];
  for (const n of HOST_LOOKUP_MCP_TOOLS) assert.ok(names.includes(n), n);
  assert.ok(!HOST_LOOKUP_MCP_TOOLS.includes(TOOL_NAMES.checkAfterPayment), "払いの照合の道具は数えない");
  assert.ok(!HOST_LOOKUP_MCP_TOOLS.includes(TOOL_NAMES.checkPayment));
});

test("記録は 200 の check・decision と、isError でない MCP の result だけを予定し、例外を外へ出さない", () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  try {
    const req = (path: string) => new Request(`http://localhost${path}?url=${encodeURIComponent("https://a.example/x")}`);
    recordCheckRouteHostLookup(req("/api/v1/check"), "rest:check", 200, false);
    recordCheckRouteHostLookup(req("/api/v1/decision"), "rest:decision", 200, true);
    recordCheckRouteHostLookup(req("/api/v1/check"), "rest:check", 402, false);
    recordCheckRouteHostLookup(req("/api/v1/check"), "rest:check", 429, false);
    recordCheckRouteHostLookup(req("/api/v1/check/presign"), "rest:presign", 200, false);
    assert.equal(tasks.length, 2);

    tasks.length = 0;
    const rpc = (name: string, url: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { url } } });
    const okBody = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [] } });
    const errBody = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [] } });
    const sse = `event: message\ndata: ${okBody}\n\n`;
    recordMcpHostLookup(h({}), rpc("check_x402_seller", "https://a.example/x"), "application/json", okBody);
    recordMcpHostLookup(h({}), rpc("check_x402_seller", "https://a.example/x"), "text/event-stream", sse);
    recordMcpHostLookup(h({}), rpc("check_x402_seller", "https://a.example/x"), "application/json", errBody);
    recordMcpHostLookup(h({}), rpc("find_x402_sellers", "https://a.example/x"), "application/json", okBody);
    recordMcpHostLookup(h({}), rpc("check_after_payment", "https://a.example/x"), "application/json", okBody);
    recordMcpHostLookup(h({}), rpc("check_x402_seller", 42), "application/json", okBody);
    recordMcpHostLookup(h({}), null, "application/json", okBody);
    recordMcpHostLookup(h({}), [rpc("check_x402_seller", "https://a.example/x")], "application/json", okBody);
    recordMcpHostLookup(h({}), rpc("check_x402_seller", "https://a.example/x"), "application/json", "not json");
    assert.equal(tasks.length, 2);

    // 壊れた入力でも投げない
    const evil = { get: () => { throw new Error("boom"); } } as unknown as Headers;
    assert.doesNotThrow(() => recordMcpHostLookup(evil, rpc("check_x402_seller", "https://a.example/x"), "application/json", okBody));
    assert.doesNotThrow(() => recordCheckRouteHostLookup(new Request("http://localhost/x"), "rest:check", 200, false));
  } finally {
    setAfterResponseSchedulerForTest(null);
  }
});

test("売り手の URL を取る 4 つの道具だけを数える。check_github_repo は GitHub の URL を取るので数えない（プライバシーポリシーの文と同じ）", () => {
  assert.deepEqual([...HOST_LOOKUP_MCP_TOOLS].sort(), ["check_my_x402_endpoint", "check_x402_seller", "get_purchase_receipts", "safe_pay_plan"]);
  const policy = readFileSync("src/app/legal/privacy/page.tsx", "utf8").replace(/\s+/g, " ");
  assert.ok(policy.includes("or an MCP tool that takes a seller URL) returns an answer"));
});
