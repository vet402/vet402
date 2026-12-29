// MCP の日の上限の答え（2026-12-30）: 今できる REST の口・枠が戻る時刻・成功と同じ形。上限の数は変えない。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import { KEYLESS_DAILY_MCP_LIMIT } from "@/lib/keyless-daily/config";
import { keylessDailyLimitFields } from "@/lib/keyless-daily/limit-body";
import { keylessDailyMcpLimitResult } from "@/lib/keyless-daily/gate";
import { SERVER_INSTRUCTIONS } from "@/lib/mcp/text";

process.env.PROXY_HEADER_SOURCE = "generic";
delete process.env.DATABASE_URL;

/** 日の枠の行が 1 つも返らない＝もう使い切った IP。 */
function spent() {
  process.env.KEYLESS_DAILY_X402 = "1";
  __setDbForTests({
    execute: async (q: unknown) => ({ rows: JSON.stringify(q).includes("keyless_week_salts") ? [{ salt: "c".repeat(64) }] : [] }),
    select: () => ({ from: () => ({ where: () => ({ then: (r: (v: unknown[]) => void) => r([]) }) }) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
  } as never);
}
afterEach(() => {
  __setDbForTests(null);
  delete process.env.KEYLESS_DAILY_X402;
});
const ip = { "x-real-ip": "203.0.113.230" };
async function mcp(accept: string) {
  const { POST } = await import("@/app/api/mcp/route");
  return POST(new NextRequest("https://vet402.com/api/mcp", { method: "POST", headers: { ...ip, "content-type": "application/json", accept }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "find_x402_sellers", arguments: { query: "weather" } } }) }));
}
type Fields = { error: string; limit: number; message: string; resets_at: string; no_daily_limit: { use: string; call: string }[]; get_key_url: string };

test("the MCP limit names full URLs that still answer, and when the count starts again", () => {
  const f = JSON.parse(keylessDailyMcpLimitResult(new Date("2026-12-31T23:59:59.000Z")).content[0]!.text) as Fields;
  assert.deepEqual([f.error, f.limit, f.resets_at], ["keyless_daily_limit", KEYLESS_DAILY_MCP_LIMIT, "2027-01-01T00:00:00.000Z"]);
  assert.equal(keylessDailyMcpLimitResult(new Date("2026-12-31T00:00:00.000Z")).content[0]!.text.includes('"resets_at":"2027-01-01T00:00:00.000Z"'), true);
  assert.deepEqual(f.no_daily_limit.map((r) => r.call), ["GET https://vet402.com/api/v1/find?q=weather", "POST https://vet402.com/api/v1/check/presign", "POST https://vet402.com/api/v1/after-pay", "check_x402_seller"]);
  assert.ok(f.message.indexOf("no_daily_limit") < f.message.indexOf("get_key_url"), "今できる事を先に言う");
  // HTTP の 402・429 の本文は、支払いヘッダと照合されるので変えない。
  assert.deepEqual(Object.keys(keylessDailyLimitFields(false)), ["error", "limit", "message", "get_key_url", "pro_keyless_url"]);
});

test("each REST route it names is outside the daily count, seen on the real route with the count used up", async () => {
  spent();
  const { GET: check } = await import("@/app/api/v1/check/route");
  const capped = await check(new NextRequest("https://vet402.com/api/v1/check?url=https://a.example/x", { headers: ip }));
  assert.ok([402, 429].includes(capped.status) || (await capped.clone().text()).includes("get_key_url"), "この場面では check の日の枠が尽きている");
  const { GET: find } = await import("@/app/api/v1/find/route");
  const { POST: presign } = await import("@/app/api/v1/check/presign/route");
  const { POST: afterPay } = await import("@/app/api/v1/after-pay/route");
  const post = (path: string) => new NextRequest(`https://vet402.com${path}`, { method: "POST", headers: { ...ip, "content-type": "application/json" }, body: "{}" });
  for (const [name, res] of [["find", await find(new NextRequest("https://vet402.com/api/v1/find", { headers: ip }))], ["presign", await presign(post("/api/v1/check/presign"))], ["after-pay", await afterPay(post("/api/v1/after-pay"))]] as const) {
    assert.ok(![402, 429].includes(res.status), `${name} ${res.status}`);
    assert.doesNotMatch(await res.text(), /keyless_daily_limit/, name);
  }
});

test("the limit comes back in the same form as a success: an event when the caller takes both, JSON when it takes JSON", async () => {
  spent();
  const sse = await mcp("application/json, text/event-stream");
  assert.deepEqual([sse.status, sse.headers.get("content-type")], [200, "text/event-stream"]);
  const text = await sse.text();
  assert.match(text, /^event: message\ndata: \{.*\}\n\n$/);
  const message = JSON.parse(text.split("\ndata: ")[1]!) as { id: number; result: { isError: boolean } };
  assert.deepEqual([message.id, message.result.isError], [7, true]);
  const json = await mcp("application/json");
  assert.match(json.headers.get("content-type")!, /^application\/json/);
  assert.deepEqual(((await json.json()) as { id: number }).id, 7);
});

test("the server instructions say the number", () => {
  assert.ok(SERVER_INSTRUCTIONS.includes(`count toward the free calls of the IP, ${KEYLESS_DAILY_MCP_LIMIT} each UTC day`));
  assert.match(SERVER_INSTRUCTIONS, /https:\/\/vet402\.com\/api\/v1\/find, \/api\/v1\/check\/presign and \/api\/v1\/after-pay have no per-day count/);
});
