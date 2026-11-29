// U6: preview verdict card pages stay off production and keep monochrome verdict marks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { previewCheckApiOriginFromEnv } from "@/lib/verdict/preview-api-origin";

const read = (p: string) => readFileSync(p, "utf8");

const PREVIEW_PAGES = [
  "src/app/sellers/[host]/card/page.tsx",
  "src/app/preview/check/page.tsx",
] as const;

test("preview pages call notFound when VERCEL_ENV is production", () => {
  for (const path of PREVIEW_PAGES) {
    const src = read(path);
    assert.match(src, /previewRouteBlockedInProduction\(\)/, `${path} must use preview gate`);
    assert.match(src, /if \(previewRouteBlockedInProduction\(\)\) notFound\(\)/, `${path} must notFound in production`);
  }
});

test("preview pages set robots noindex via pageMetadata", () => {
  for (const path of PREVIEW_PAGES) {
    const src = read(path);
    assert.match(src, /noindex:\s*true/, `${path} must pass noindex`);
  }
});

test("sitemap sources do not list preview paths", () => {
  const sitemap = read("src/app/sitemap.ts");
  assert.doesNotMatch(sitemap, /\/preview\//);
  assert.doesNotMatch(sitemap, /\/sellers\/\[host\]\/card/);
});

test("VerdictCard uses shape marks and text labels for ALLOW WARN BLOCK", () => {
  const view = read("src/components/site/verdict/VerdictCardView.tsx");
  const mark = read("src/components/site/VerdictShapeMark.tsx");
  assert.match(view, /VerdictShapeMark/);
  assert.match(mark, /ALLOW/);
  assert.match(mark, /WARN/);
  assert.match(mark, /BLOCK/);
  assert.match(mark, /border-dashed/, "WARN uses dashed frame");
  assert.match(mark, /rotate-45/, "BLOCK uses cross lines");
});

test("VET402_PREVIEW_API_ORIGIN is ignored in production and unless https", () => {
  const same = "http://localhost:3000";
  assert.equal(
    previewCheckApiOriginFromEnv("production", "https://vet402.com", same),
    same,
    "production must not use preview origin",
  );
  assert.equal(
    previewCheckApiOriginFromEnv("preview", "http://vet402.com", same),
    same,
    "http origin must be ignored",
  );
  assert.equal(
    previewCheckApiOriginFromEnv("preview", "not-a-url", same),
    same,
    "unparseable origin must be ignored",
  );
  assert.equal(
    previewCheckApiOriginFromEnv("preview", "https://vet402.com", same),
    "https://vet402.com",
  );
  assert.equal(previewCheckApiOriginFromEnv(undefined, "https://vet402.com", same), "https://vet402.com");
});

test("VerdictCard renders copy snippets before reason codes", () => {
  const view = read("src/components/site/verdict/VerdictCardView.tsx");
  const copyAt = view.indexOf("VerdictCardCopyPanel");
  const reasonsAt = view.indexOf("data.reasonCodes.map");
  assert.ok(copyAt > 0 && reasonsAt > 0, "expected copy panel and reason list in view");
  assert.ok(copyAt < reasonsAt, "copy panel must appear before reason codes in source order");
});

test("verdict preview copy avoids guarantee language", () => {
  const files = [
    "src/components/site/verdict/VerdictCardView.tsx",
    "src/app/preview/check/page.tsx",
    "src/app/sellers/[host]/card/page.tsx",
  ];
  const banned = /\b(certified|guaranteed|safe)\b/i;
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, banned, `${f} must not use banned assurance words`);
  }
  assert.match(read("src/components/site/verdict/VerdictCardView.tsx"), /measurement, not a guarantee/i);
});