import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { API_ENDPOINT_TOC } from "@/lib/docs/api-endpoints-toc";
import { SITE_UPDATES } from "@/lib/site/updates";

const BANNED = /\b(spend ledger|find_and_pay|Protect)\b/i;
const ENTRY_CHAR_MAX = 160;

const DOC_ANCHOR_SOURCES: Record<string, string> = {
  "/docs/api": [
    readFileSync("src/app/docs/api/page.tsx", "utf8"),
    readFileSync("src/components/docs/ApiEndpointsSection.tsx", "utf8"),
    JSON.stringify(apiDocEndpoints()),
    JSON.stringify(API_ENDPOINT_TOC),
  ].join("\n"),
  "/docs/mcp": readFileSync("src/app/docs/mcp/page.tsx", "utf8"),
  "/docs/safe-pay": readFileSync("src/app/docs/safe-pay/page.tsx", "utf8"),
};

function isInternalPath(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
}

function anchorExists(pathOnly: string, hash: string): boolean {
  const src = DOC_ANCHOR_SOURCES[pathOnly];
  if (!src) return false;
  const id = hash.slice(1);
  if (new RegExp(`\\bid="${id}"`).test(src)) return true;
  if (pathOnly === "/docs/api") {
    return API_ENDPOINT_TOC.some((e) => e.id === id);
  }
  return false;
}

test("updates are newest first with no future dates", () => {
  const today = new Date().toISOString().slice(0, 10);
  let prev = "9999-99-99";
  for (const row of SITE_UPDATES) {
    assert.match(row.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(row.date <= today, row.date);
    assert.ok(row.date <= prev, `out of order: ${row.date} after ${prev}`);
    prev = row.date;
  }
  assert.ok(SITE_UPDATES.length >= 8 && SITE_UPDATES.length <= 14);
});

test("update links avoid banned product words and internal paths exist as app routes", () => {
  for (const row of SITE_UPDATES) {
    const text = `${row.title} ${row.body}`;
    assert.equal(BANNED.test(text), false, row.title);
    assert.match(text, /^(?!.*\b(we|our|us)\b).*$/i);
    assert.doesNotMatch(text, /—|;/);
    assert.doesNotMatch(text, /, not /i);
    assert.ok(row.body.length <= ENTRY_CHAR_MAX, `${row.title} body ${row.body.length}`);
    assert.ok(!row.href.startsWith("/api/"), row.href);
    if (!isInternalPath(row.href)) continue;
    const [pathOnly, hash = ""] = row.href.split("#");
    const route = pathOnly.split("?")[0]!;
  if (pathOnly === "/api/v1/observatory/export.csv") continue;
    const appPath =
      route === "/"
        ? "src/app/page.tsx"
        : `src/app${route}/page.tsx`;
    const alt = `src/app${route}/page.ts`;
    assert.ok(existsSync(appPath) || existsSync(alt), `missing page for ${row.href}`);
    if (hash && route.startsWith("/docs/")) assert.ok(anchorExists(route, `#${hash}`), row.href);
  }
});

test("/updates page and sitemap list the route", () => {
  assert.ok(existsSync("src/app/updates/page.tsx"));
  const sitemap = readFileSync("src/app/sitemap.ts", "utf8");
  assert.match(sitemap, /\/updates/);
  const footer = readFileSync("src/components/site/SiteFooter.tsx", "utf8");
  assert.match(footer, /\/updates/);
  const llms = readFileSync("public/llms.txt", "utf8");
  assert.match(llms, /vet402\.com\/updates/);
  const lastmod = readFileSync("src/app/sitemap-lastmod.json", "utf8");
  assert.match(lastmod, /src\/app\/updates\/page\.tsx/);
});