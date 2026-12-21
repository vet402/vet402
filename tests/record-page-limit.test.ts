// /observatory/e/* の IP ごとの上限（2026-12-22 費用）と、host の受取の読み方・頁の生存確認の間隔。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  RECORD_PAGE_RL_LIMIT,
  RECORD_PAGE_RL_WINDOW_MS,
  isRecordPagePath,
  recordPageRateLimitResponse,
} from "@/lib/observatory/record-page-limit";

const PATH = "/observatory/e/00000000-0000-4000-8000-000000000001";
const req = (ip: string, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${PATH}`, { headers: { "x-real-ip": ip, ...headers } });

test("record pages answer 429 with Retry-After after 300 requests in one hour from one IP", async (t) => {
  // Trust x-real-ip for this test only (without it every caller is one "unknown" bucket).
  const before = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "generic";
  t.after(() => {
    if (before === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = before;
  });
  assert.equal(RECORD_PAGE_RL_LIMIT, 300);
  assert.equal(RECORD_PAGE_RL_WINDOW_MS, 3_600_000);
  for (let i = 0; i < RECORD_PAGE_RL_LIMIT; i++) assert.equal(await recordPageRateLimitResponse(req("203.0.113.71")), null);
  const blocked = await recordPageRateLimitResponse(req("203.0.113.71"));
  assert.equal(blocked?.status, 429);
  assert.ok(Number(blocked?.headers.get("retry-after")) > 0);
  const html = await blocked!.text();
  assert.ok(html.includes("record pages more than 300 times in the last hour"));
  assert.ok(html.includes(`href="${PATH}"`));
  assert.equal(await recordPageRateLimitResponse(req("203.0.113.72")), null, "another IP still passes");
  assert.equal(
    await recordPageRateLimitResponse(req("203.0.113.71", { "next-router-prefetch": "1" })),
    null,
    "prefetches use their own bucket",
  );
});

test("only record pages are counted, and the proxy applies the limit", () => {
  assert.equal(isRecordPagePath(PATH), true);
  assert.equal(isRecordPagePath("/observatory"), false);
  assert.equal(isRecordPagePath("/api/v1/observatory/endpoints"), false);
  assert.match(readFileSync("src/proxy.ts", "utf8"), /isRecordPagePath\(request\.nextUrl\.pathname\)/);
});

test("the status strip polls every five minutes and not from a hidden tab", () => {
  const src = readFileSync("src/components/site/StatusBanner.tsx", "utf8");
  assert.match(src, /CACHE_TTL_MS = 5 \* 60_000/);
  assert.match(src, /if \(bypassCache && document\.visibilityState === "hidden"\) return;/);
});

test("the host receipt starts from the host's listings, not from every settlement", () => {
  const src = readFileSync("src/lib/sellers/seller-plan-offer.ts", "utf8");
  assert.match(src, /WITH host_endpoints AS MATERIALIZED/);
  assert.match(src, /s\.endpoint_id = h\.id/);
});
