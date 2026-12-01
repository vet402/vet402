import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { markdownResponse } from "@/lib/markdown/response";
import { SITE_URL } from "@/lib/site-url";
import { GET as getMethodologyMd } from "@/app/observatory/methodology.md/route";
import { GET as getGlossaryMd } from "@/app/x402/glossary.md/route";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

test("chain seller roster links each row to /sellers/{host}, not the redirecting /x402/sellers/{host}", () => {
  const page = code("src/app/x402/chains/[slug]/sellers/page.tsx");
  assert.doesNotMatch(page, /reputationSellerPath/);
  assert.match(page, /<Link href=\{sellerPath\(row\.host\)\}/);
  assert.match(page, /url: `\$\{SITE_URL\}\$\{sellerPath\(row\.host\)\}`/);
});

test("sitemap.xml runs its data-backed sections side by side and logs a failed read", () => {
  const src = code("src/app/sitemap.ts");
  const main = src.slice(src.indexOf("export default async function sitemap"));
  assert.match(main, /Promise\.all\(\[/);
  for (const fn of [
    "coreStaticSitemap()",
    "reputationSitemapEntries()",
    "sellerIndexSitemapEntries()",
    "chainSellerSitemapEntries()",
    // 2026-11-29: frozen monthly ledger pages, same side-by-side read and the same failure log.
    "frozenMonthSitemapEntries()",
  ]) {
    assert.ok(main.includes(fn), fn);
  }
  assert.doesNotMatch(main, /\.\.\.\(await /);
  assert.equal((src.match(/logServerErrorSafe\("sitemap\.xml /g) ?? []).length, 4);
});

test("observatory sitemap narrows to purchased endpoints before the row limit", () => {
  const reader = read("src/lib/observatory/reader.ts");
  const fn = reader.slice(reader.indexOf("export async function getSitemapEndpoints"));
  const body = fn.slice(0, fn.indexOf("\n}\n"));
  assert.match(body, /withL1Purchase/);
  assert.match(
    body,
    /EXISTS \(SELECT 1 FROM x402_l1_purchases pu WHERE pu\.endpoint_id = e\.id AND \$\{sql\.raw\(publicPurchaseVisible\("pu"\)\)\}\)/,
  );
  assert.ok(body.indexOf("${purchased}") < body.indexOf("LIMIT ${SITEMAP_ENDPOINT_LIMIT}"));
  const route = read("src/app/sitemap-observatory.xml/route.ts");
  assert.match(route, /getSitemapEndpoints\(\{ withL1Purchase: true \}\)/);
  // The delivered and undelivered filters stay in the route.
  assert.match(route, /delivered\.has\(e\.id\) && !undelivered\.has\(e\.id\)/);
});

test("Markdown mirrors name their HTML page as canonical", async () => {
  const res = markdownResponse("# x\n", 600, "/x402/glossary");
  assert.equal(res.headers.get("link"), `<${SITE_URL}/x402/glossary>; rel="canonical"`);
  assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(res.headers.get("cache-control"), "public, max-age=600");
  assert.equal(markdownResponse("# x\n").headers.get("link"), null);

  assert.equal((await getMethodologyMd()).headers.get("link"), `<${SITE_URL}/observatory/methodology>; rel="canonical"`);
  assert.equal((await getGlossaryMd()).headers.get("link"), `<${SITE_URL}/x402/glossary>; rel="canonical"`);

  const routes: Record<string, string> = {
    "src/app/erc-8004.md/route.ts": "/erc-8004",
    "src/app/integrity.md/route.ts": "/integrity",
    "src/app/observatory/methodology.md/route.ts": "/observatory/methodology",
    "src/app/x402/check-a-seller.md/route.ts": "/x402/check-a-seller",
    "src/app/x402/glossary.md/route.ts": "/x402/glossary",
    "src/app/x402/trust-score.md/route.ts": "/x402/trust-score",
    "src/app/x402/statistics.md/route.ts": "/x402/statistics",
    "src/app/x402/seller-reputation-api.md/route.ts": "/x402/seller-reputation-api",
  };
  for (const [file, path] of Object.entries(routes)) {
    assert.ok(read(file).includes(`"${path}")`), `${file} names ${path}`);
    const page = file.replace(/\.md\/route\.ts$/, "/page.tsx");
    assert.ok(read(page).length > 0, `${page} exists`);
  }
});
