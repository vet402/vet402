import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import sitemapLastmodByFile from "@/app/sitemap-lastmod.json";

const FILES = ["src/app/page.tsx", "src/app/x402/page.tsx", "src/app/x402/report/2026-11/page.tsx"] as const;

test("sitemap-lastmod.json matches git commit days for the pages the sitemap reads", () => {
  for (const file of FILES) {
    const day = execFileSync("git", ["log", "-1", "--format=%cs", "--", file], { encoding: "utf8" }).trim();
    assert.equal(sitemapLastmodByFile[file], day, file);
  }
  const src = readFileSync("src/app/sitemap.ts", "utf8");
  const files = [...src.matchAll(/pageLastMod\("([^"]+)"/g)].map((match) => match[1]!);
  const missing = files.filter((file) => !existsSync(file) || !sitemapLastmodByFile[file as keyof typeof sitemapLastmodByFile]);
  assert.deepEqual(missing, []);
});
