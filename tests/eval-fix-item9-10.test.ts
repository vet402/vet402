// EVAL_FIX 項目 9–10（UI 見本・/ja・hreflang）
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { homeLedgerOf } from "@/components/site/HomeLedger";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { HOME_PASTE_PLACEHOLDER } from "@/lib/site/paste-example-url";
import { sampleRow } from "@/lib/observatory/home-verdict-samples";

const read = (p: string) => readFileSync(p, "utf8");

test("item 9: home shows verdict samples and shorter paste placeholder", () => {
  const page = read("src/app/page.tsx");
  assert.match(page, /getHomeVerdictSamplesCached/);
  assert.match(page, /<HomeSamples rows=\{verdictSamples/);
  const samples = read("src/components/site/home/HomeSamples.tsx");
  assert.match(samples, /verdictWhy\(row\)/);
  assert.match(samples, /row\.recommendation === "BLOCK"/);
  const tryJob = read("src/components/site/home/HomeTryJob.tsx");
  assert.match(tryJob, /placeholder="web search"/);
  assert.match(HOME_PASTE_PLACEHOLDER, /^https:\/\/[^/]+\/.+/);
  assert.notEqual(HOME_PASTE_PLACEHOLDER, "https://llm.gedx402.com/v1/chat");
  assert.match(read("src/components/site/home/PasteCheck.tsx"), /HOME_PASTE_PLACEHOLDER/);
  assert.match(read("src/components/site/PricingSection.tsx"), /sm:grid-cols-3/);
  assert.doesNotMatch(read("src/components/docs/ApiEndpointsSection.tsx"), /text-\[0\.6875rem\]/);
});

test("item 9: BLOCK sample row omits hostname from the visible label", () => {
  const row = sampleRow("BLOCK", "https://api.example.com/v1/secret", "GET", 0, 3, "l0_fail");
  assert.ok(row);
  assert.match(row.subjectLabel, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(row.subjectLabel, /example\.com/);
  assert.match(row.href, /^\/api\/v1\/resources\/[a-f0-9]{64}\/decision/);
  assert.doesNotMatch(row.href, /example\.com/);
  // An URL with no canonical form yields no BLOCK row rather than a slice of the URL text.
  assert.equal(sampleRow("BLOCK", "not a url api.example.com", "GET", 0, 3, "l0_fail"), null);
});

test("item 10: /ja page and hreflang on / and /ja", () => {
  const ja = read("src/app/ja/page.tsx");
  assert.match(ja, /運営者: \{operatorPublicNameJa\(\)\}/);
  assert.match(ja, /SUPPORT_EMAIL/);
  assert.match(ja, /lang="ja"/);
  assert.match(ja, /決済/);
  assert.match(ja, /languages:\s*\{/);
  const home = read("src/app/page.tsx");
  assert.match(home, /ja: `\$\{SITE_URL\}\/ja`/);
  assert.match(read("src/lib/seo.ts"), /languages\?: Record<string, string>/);
});

test("item 10: /ja counts match observatory state route when stats load", async () => {
  const stats = await getObservatoryStatsCached().catch(() => null);
  if (!stats) {
    assert.ok(true, "no DB: skip live count check");
    return;
  }
  const ledger = homeLedgerOf(stats);
  assert.ok(ledger);
  const { GET } = await import("@/app/api/v1/observatory/state/route");
  const res = await GET(new NextRequest("http://localhost/api/v1/observatory/state"));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.l1.settled, ledger.settled);
  assert.equal(body.l1.delivered, ledger.delivered);
  assert.equal(body.l1.inconclusiveSettled, stats.l1.inconclusiveSettled);
});

test("item 10: sitemap source lists /ja", () => {
  assert.match(read("src/app/sitemap.ts"), new RegExp(`\\$\\{SITE_URL\\}/ja`));
});
test("trial feedback 2026-12-07 item 5: samples say paid and counted, not a bare 0/0", () => {
  const row = sampleRow("WARN", "https://facebody.example.com/merge-image-face", "GET", 0, 2, "l0_pass", 0);
  assert.ok(row);
  assert.equal(row.attempts, 2);
  assert.equal(row.counted, 0);
  assert.match(read("src/components/site/home/HomeSamples.tsx"), /verdictWhy\(row\)/);
  const view = read("src/components/site/home/HomeSamples.tsx");
  assert.match(view, /verdictWhy\(row\)/);
  assert.doesNotMatch(view, /\{row\.delivered\}\s*\/\s*\{row\.attempts\}/);
  assert.doesNotMatch(view, /\$\{row\.delivered\}\s*\/\s*\$\{row\.attempts\}/);
  assert.doesNotMatch(view, />\s*\{row\.delivered\}\/\{row\.attempts\}\s*</);
  const lib = read("src/lib/observatory/home-verdict-samples.ts");
  assert.match(lib, /l1CountsOf\(purchases, endpoint\)/);
  assert.match(lib, /l1NotCountedOf\(\{ purchases, \.\.\.endpoint \}\)\.total/);
});
