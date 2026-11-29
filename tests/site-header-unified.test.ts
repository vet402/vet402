import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SITE_HEADER_NAV_ITEMS } from "@/components/site/SiteHeader";

const read = (p: string) => readFileSync(p, "utf8");

function allSrcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) out.push(...allSrcFiles(path));
    else if (/\.(tsx?|css)$/.test(name.name)) out.push(path);
  }
  return out;
}

test("SITE_HEADER_NAV_ITEMS is fixed order: Check, Records, Docs, Pricing, Dashboard, Get API key", () => {
  assert.deepEqual(
    SITE_HEADER_NAV_ITEMS.map((i) => ({ label: i.label, href: i.href })),
    [
      { label: "Check", href: "/#lp-paste-url" },
      { label: "Records", href: "/observatory" },
      { label: "Docs", href: "/docs/api" },
      { label: "Pricing", href: "/pricing" },
      { label: "Dashboard", href: "/dashboard/login" },
      { label: "Get API key", href: "/signup" },
    ],
  );
});

test("src has no Free key (extra scores) copy", () => {
  const hits: string[] = [];
  for (const file of allSrcFiles("src")) {
    const text = read(file);
    if (text.includes("Free key (extra scores)")) hits.push(file);
  }
  assert.deepEqual(hits, []);
});

test("home page does not embed its own Main navigation bar", () => {
  const page = read("src/app/page.tsx");
  assert.doesNotMatch(page, /<nav aria-label="Main navigation"/);
});