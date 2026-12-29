// 2026-12-30: the five answer pages are linked from the home footer and from /x402, and the record sitemap
// leaves out records with one delivered purchase. Rendered HTML is checked by hand against a running server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPostBySlug } from "@/lib/blog";
import { RECORD_SITEMAP_MIN_DELIVERIES } from "@/lib/sellers/board";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const ANSWERS = [
  "/x402/check-a-seller",
  "/blog/how-to-check-an-x402-api-before-paying",
  "/blog/x402-paid-but-no-response",
  "/blog/which-x402-apis-actually-work",
  "/errors/x402-keeps-returning-402-after-payment",
];

test("the home footer links each answer page once and keeps its 12 links", () => {
  const home = read("src/app/page.tsx");
  const list = home.slice(home.indexOf("const FOOT_LINKS"), home.indexOf("] as const;", home.indexOf("const FOOT_LINKS")));
  const hrefs = [...list.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 12);
  for (const path of ANSWERS) assert.equal(hrefs.filter((h) => h === path).length, 1, path);
  const footer = home.slice(home.indexOf("<footer"));
  assert.match(footer, /FOOT_LINKS\.map/, "the list is in the footer");
});

test("the links the answer pages replaced are still on the home page", () => {
  const home = read("src/app/page.tsx");
  for (const path of ["/connect", "/how-verdicts-work", "/integrity", "/wallets", "/updates"])
    assert.ok(home.includes(`<Link href="${path}"`), path);
});

test("/x402 links each answer page once", () => {
  const hub = read("src/app/x402/page.tsx");
  for (const path of ANSWERS) assert.equal(hub.split(`<Link href="${path}"`).length - 1, 1, path);
});

test("each answer page exists", () => {
  for (const path of ANSWERS) {
    const found = path.startsWith("/blog/") ? getPostBySlug(path.slice("/blog/".length)) : existsSync(`src/app${path}/page.tsx`);
    assert.ok(found, path);
  }
});

test("the record sitemap asks for two public delivered purchases and leaves the page's noindex rule alone", () => {
  assert.equal(RECORD_SITEMAP_MIN_DELIVERIES, 2);
  assert.match(read("src/app/sitemap-observatory.xml/route.ts"), /readEndpointsWithRepeatDeliveredL1\(db, RECORD_SITEMAP_MIN_DELIVERIES\)/);
  assert.doesNotMatch(read("src/app/observatory/e/[id]/page.tsx"), /RECORD_SITEMAP_MIN_DELIVERIES/);
});
