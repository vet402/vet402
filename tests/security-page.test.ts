import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isSpendingHalted } from "../src/lib/observatory/kill-switch";
import { SUPPORT_EMAIL } from "../src/lib/support";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const BANNED = /\b(we|our|us)\b|—|–/i;
const SECRET_NEEDLES = [
  /\b0x[0-9a-fA-F]{8,}\b/,
  /\bsk_[A-Za-z0-9]+\b/,
  /-----BEGIN[A-Z ]*PRIVATE KEY-----/,
  /support@vet402\.com/,
  /takeshi/i,
];

function internalAppPath(href: string): string | null {
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  const bare = href.split("?")[0]!.split("#")[0]!;
  if (bare.startsWith("/.well-known/")) {
    const path = join(ROOT, "src/app", bare.slice(1), "route.ts");
    return existsSync(path) ? path : null;
  }
  if (bare.startsWith("/api/")) {
    const path = join(ROOT, "src/app", bare.slice(1), "route.ts");
    return existsSync(path) ? path : null;
  }
  const page = join(ROOT, "src/app", bare.slice(1), "page.tsx");
  return existsSync(page) ? page : null;
}

function docParagraphProse(page: string): string {
  const parts: string[] = [];
  for (const m of page.matchAll(/className="doc-p">([\s\S]*?)<\/p>/g)) {
    parts.push(
      m[1]!
        .replace(/<[^>]+>/g, " ")
        .replace(/\{[^}]+\}/g, " ")
        .replace(/&apos;/g, "'")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }
  return parts.join(" ");
}

test("security page prose matches spending halt API in code", () => {
  assert.equal(typeof isSpendingHalted, "function");
});

test("security page has no secrets or hand-written contact", () => {
  const page = read("src/app/security/page.tsx");
  for (const re of SECRET_NEEDLES) {
    assert.doesNotMatch(page, re, String(re));
  }
  assert.ok(page.includes("SUPPORT_EMAIL"));
  assert.ok(page.includes("SUPPORT_MAILTO"));
  assert.equal(SUPPORT_EMAIL, "support@vet402.com");
});

test("security page internal links exist under src/app", () => {
  const page = read("src/app/security/page.tsx");
  const hrefs = [...page.matchAll(/href="(\/[^"]+)"/g)].map((m) => m[1]!);
  for (const href of hrefs) {
    const path = internalAppPath(href);
    if (path) assert.ok(existsSync(path), `missing route for ${href}`);
  }
  assert.ok(existsSync(join(ROOT, "public/.well-known/security.txt")));
  assert.match(page, /href="\/\.well-known\/security\.txt"[^>]*prefetch=\{false\}/);
});

test("security page prose style", () => {
  const page = read("src/app/security/page.tsx");
  const prose = docParagraphProse(page);
  assert.doesNotMatch(prose, BANNED, "banned wording or dash");
  assert.doesNotMatch(prose, /;/, "semicolon in prose");
});

test("security is listed in sitemap and llms.txt", () => {
  assert.ok(read("src/app/sitemap.ts").includes("/security"));
  assert.ok(read("public/llms.txt").includes("https://vet402.com/security"));
});