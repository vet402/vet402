import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import { SITE_UPDATES } from "@/lib/site/updates";

const BANNED = /\b(spend ledger|find_and_pay|Protect)\b/i;

function isInternalPath(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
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
    assert.equal(BANNED.test(row.title), false, row.title);
    assert.equal(BANNED.test(row.body), false, row.body);
    if (!isInternalPath(row.href)) continue;
    const pathOnly = row.href.split("?")[0]!.split("#")[0]!;
    if (pathOnly === "/api/v1/observatory/export.csv") continue;
    const appPath =
      pathOnly === "/"
        ? "src/app/page.tsx"
        : `src/app${pathOnly}/page.tsx`;
    const alt = `src/app${pathOnly}/page.ts`;
    assert.ok(existsSync(appPath) || existsSync(alt), `missing page for ${row.href}`);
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
});