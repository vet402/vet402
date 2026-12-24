import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { API_ENDPOINT_TOC } from "@/lib/docs/api-endpoints-toc";
import {
  CAPABILITY_PHASES,
  SITE_CAPABILITIES,
  capabilitiesForPhase,
} from "@/lib/site/capabilities";

const BANNED = /\b(spend ledger|find_and_pay|Protect)\b/i;
const ENTRY_CHAR_MAX = 160;

const HOME_SOURCE = [
  readFileSync("src/app/page.tsx", "utf8"),
  readFileSync("src/components/site/home/FindDelivered.tsx", "utf8"),
].join("\n");

const DOC_ANCHOR_SOURCES: Record<string, string> = {
  "/docs/api": [
    readFileSync("src/app/docs/api/page.tsx", "utf8"),
    readFileSync("src/components/docs/ApiEndpointsSection.tsx", "utf8"),
    JSON.stringify(apiDocEndpoints()),
    JSON.stringify(API_ENDPOINT_TOC),
  ].join("\n"),
  "/docs/mcp": readFileSync("src/app/docs/mcp/page.tsx", "utf8"),
  "/docs/safe-pay": readFileSync("src/app/docs/safe-pay/page.tsx", "utf8"),
  "/docs/receipts": readFileSync("src/app/docs/receipts/page.tsx", "utf8"),
  "/docs/after-payment": readFileSync("src/app/docs/after-payment/page.tsx", "utf8"),
};

function anchorExists(pathOnly: string, hash: string): boolean {
  if (pathOnly === "/") {
    return new RegExp(`\\bid="${hash.slice(1)}"`).test(HOME_SOURCE);
  }
  const src = DOC_ANCHOR_SOURCES[pathOnly];
  if (!src) return false;
  const id = hash.slice(1);
  if (new RegExp(`\\bid="${id}"`).test(src)) return true;
  if (pathOnly === "/docs/api") {
    return API_ENDPOINT_TOC.some((e) => e.id === id);
  }
  return false;
}

test("each phase has 4 to 6 live capabilities", () => {
  for (const phase of CAPABILITY_PHASES) {
    const n = capabilitiesForPhase(phase.id).length;
    assert.ok(n >= 4 && n <= 6, `${phase.id}: ${n}`);
  }
});

test("capability copy avoids banned words and internal links resolve", () => {
  for (const row of SITE_CAPABILITIES) {
    const text = `${row.name} ${row.sentence}`;
    assert.equal(BANNED.test(text), false, row.name);
    assert.match(text, /^(?!.*\b(we|our|us)\b).*$/i);
    assert.doesNotMatch(text, /—|;/);
    assert.doesNotMatch(text, /, not /i);
    assert.ok(row.sentence.length <= ENTRY_CHAR_MAX, `${row.name} sentence ${row.sentence.length}`);
    assert.ok(!row.href.startsWith("/api/"), row.href);
    if (!row.href.startsWith("/")) continue;
    const [pathOnly, hash = ""] = row.href.split("#");
    const route = pathOnly.split("?")[0]!;
    if (route === "/") {
      assert.ok(hash.length > 0, row.href);
      assert.ok(anchorExists("/", `#${hash}`), row.href);
      continue;
    }
    const page = `src/app${route}/page.tsx`;
    assert.ok(existsSync(page), row.href);
    if (hash) assert.ok(anchorExists(route, `#${hash}`), row.href);
  }
});

test("home renders capabilities from the shared array", () => {
  const page = readFileSync("src/app/page.tsx", "utf8");
  assert.match(page, /HomeCapabilities/);
  assert.match(page, /HomeUpdatesTeaser/);
  const css = readFileSync("src/app/home.module.css", "utf8");
  assert.match(css, /\.capGrid/);
  assert.match(css, /@container receipt/);
  assert.match(css, /@media \(max-width: 360px\)/);
  assert.match(css, /@container receipt \(max-width: 26rem\) \{[\s\S]*?\.stampValue \{\s*grid-column: 2;/);
  assert.match(css, /@media \(max-width: 860px\) \{\s*\.capGrid \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  const hrefs = SITE_CAPABILITIES.map((c) => c.href);
  assert.ok(hrefs.includes("/#lp-check") && hrefs.includes("/#lp-find"));
  assert.match(page, /id="lp-check"/);
  assert.match(readFileSync("src/components/site/home/FindDelivered.tsx", "utf8"), /id="lp-find"/);
});
