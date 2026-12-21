// /observatory/e/* の IP ごとの上限（2026-12-22 費用）と、host の受取の読み方・頁の生存確認の間隔。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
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
});

test("only record pages are counted, and the proxy applies the limit", () => {
  assert.equal(isRecordPagePath(PATH), true);
  assert.equal(isRecordPagePath("/observatory"), false);
  assert.equal(isRecordPagePath("/api/v1/observatory/endpoints"), false);
  assert.match(readFileSync("src/proxy.ts", "utf8"), /isRecordPagePath\(request\.nextUrl\.pathname\)/);
});

// Next drops the prefetch headers before the proxy runs, so a prefetch counts like a click. A list of 40 links
// would use up the hour by scrolling. Every link to a record page turns prefetch off instead.
test("every Link to a record page has prefetch off", () => {
  const files = execSync("grep -rl 'observatory/e/' src --include='*.tsx' --include='*.ts'", { encoding: "utf8" }).trim().split("\n");
  // Helpers that build a record page URL (for example disputeHref) count as record links too.
  const helpers = new Set<string>();
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/function (\w+)\([^)]*\)[^{]*\{[\s\S]{0,400}?\breturn `\/observatory\/e\//g)) helpers.add(m[1]);
  }
  const target = new RegExp(`\\/observatory\\/e\\/|\\b(${[...helpers].join("|") || "\\$none"})\\(`);
  const missing: string[] = [];
  let seen = 0;
  for (const f of files.filter((x) => x.endsWith(".tsx"))) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/<(Link|TrackedLink)\b[\s\S]*?>/g)) {
      const hrefAt = m[0].indexOf("href=");
      if (hrefAt < 0 || !target.test(m[0].slice(hrefAt, hrefAt + 160))) continue;
      seen += 1;
      if (!/prefetch=\{false\}/.test(m[0])) missing.push(`${f}: ${m[0].slice(0, 90)}`);
    }
  }
  assert.ok(helpers.has("disputeHref"), "the helper search found disputeHref");
  assert.ok(seen >= 15, `the search found the record links (${seen})`);
  assert.deepEqual(missing, []);
});

test("the status strip polls every five minutes and not from a hidden tab", () => {
  const src = readFileSync("src/components/site/StatusBanner.tsx", "utf8");
  assert.match(src, /CACHE_TTL_MS = 5 \* 60_000/);
  assert.match(src, /if \(bypassCache && document\.visibilityState === "hidden"\) return;/);
  assert.match(src, /if \(document\.visibilityState !== "hidden"\) load\(false\);/);
});

test("the host receipt starts from the host's listings, not from every settlement", () => {
  const src = readFileSync("src/lib/sellers/seller-plan-offer.ts", "utf8");
  assert.match(src, /WITH host_endpoints AS MATERIALIZED/);
  assert.match(src, /s\.endpoint_id = h\.id/);
});
