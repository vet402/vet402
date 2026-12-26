// 2026-10-26 SEO 点検の直しを、戻すと赤になる形で固定する。
import { apiDocsPageText } from "./lib/api-docs-source";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { PUBLIC_READ_ALLOWS } from "@/app/robots";
import { FAQS } from "@/components/site/faq-data";
import { SUPPORTED_CHAINS } from "@/components/site/supported-chains-data";
import {
  CHAINS_HUB,
  CHECK_SELLER,
  LLM_QUESTIONS,
  STABLECOIN_PAYMENTS,
  WHAT_IS_X402_LEAD,
  WHAT_IS_X402_SEO,
  measuredChainsSentence,
} from "@/components/site/x402-answers";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { DOCS_API_OG_DESCRIPTION } from "@/lib/og/docs-copy";
import {
  OBSERVATORY_OG_DESCRIPTION,
  OBSERVATORY_STATE_OG_DESCRIPTION,
} from "@/lib/og/observatory-copy";
import { HOME_OG_DESCRIPTION, homeBodyForSettledCount } from "@/lib/og/home-copy";
import { OG_IMAGE_ALT, pageMetadata, webApiJsonLd } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const OG_PAGE_DESCRIPTION: Record<string, string> = {
  HOME_OG_DESCRIPTION,
  OBSERVATORY_OG_DESCRIPTION,
  OBSERVATORY_STATE_OG_DESCRIPTION,
};

function quotedDescription(file: string): string {
  if (file === "src/app/page.tsx") return HOME_OG_DESCRIPTION;
  const start = read(file).indexOf("export const metadata");
  assert.ok(start >= 0, file);
  const slice = read(file).slice(start, start + 900);
  const matched = slice.match(/description:\s*\n?\s*"([^"]*)"/);
  if (matched) return matched[1];
  const ident = slice.match(/description:\s*([A-Z][A-Z0-9_]*)/);
  assert.ok(ident, `${file} description`);
  const resolved = OG_PAGE_DESCRIPTION[ident[1]];
  assert.ok(resolved, `${file} unknown description ${ident[1]}`);
  return resolved;
}

test("開けた 6 本の読み取りは応答に X-Robots-Tag: noindex を付ける", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedProxy = process.env.PROXY_HEADER_SOURCE;
  const savedApp = process.env.APP_ENV;
  delete process.env.DATABASE_URL;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.APP_ENV = "test";
  try {
    const [{ GET: state }, { GET: history }, { GET: l1 }, { GET: l0 }, { GET: accuracy }, { GET: census }, { GET: delivery }, { GET: deliveryFeed }] =
      await Promise.all([
        import("@/app/api/v1/observatory/state/route"),
        import("@/app/api/v1/observatory/history/route"),
        import("@/app/api/v1/observatory/export.csv/route"),
        import("@/app/api/v1/observatory/l0/export.csv/route"),
        import("@/app/api/v1/accuracy/route"),
        import("@/app/api/v1/census/summary/route"),
        import("@/app/api/v1/observatory/delivery.csv/route"),
        import("@/app/api/v1/observatory/delivery-feed/route"),
      ]);
    const call = (path: string, ip: string, get: (req: NextRequest) => Promise<Response> | Response) =>
      Promise.resolve(get(new NextRequest(`http://localhost${path}`, { headers: { "x-real-ip": ip } })));
    const cases: Array<[string, (req: NextRequest) => Promise<Response> | Response]> = [
      ["/api/v1/observatory/state", state],
      ["/api/v1/observatory/history", history],
      ["/api/v1/observatory/export.csv", l1],
      ["/api/v1/observatory/l0/export.csv", l0],
      ["/api/v1/accuracy", accuracy],
      ["/api/v1/census/summary", census],
      ["/api/v1/observatory/delivery.csv", delivery],
      ["/api/v1/observatory/delivery-feed", deliveryFeed],
    ];
    for (const [i, [path, get]] of cases.entries()) {
      const res = await call(path, `198.51.100.${10 + i}`, get);
      assert.equal(res.headers.get("x-robots-tag"), "noindex", `${path} ${res.status}`);
    }
    const badDays = await call("/api/v1/observatory/history?days=30.0", "198.51.100.20", history);
    assert.equal(badDays.status, 400);
    assert.equal(badDays.headers.get("x-robots-tag"), "noindex");
    const badWindow = await call("/api/v1/census/summary?window=1d", "198.51.100.21", census);
    assert.equal(badWindow.status, 400);
    assert.equal(badWindow.headers.get("x-robots-tag"), "noindex");
    for (const path of PUBLIC_READ_ALLOWS) assert.ok(cases.some(([p]) => p === path), path);
  } finally {
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    if (savedProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = savedProxy;
    if (savedApp === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = savedApp;
  }
});

test("history の days は DB を読む前に正規化し、無指定は 30 のまま", async () => {
  const savedDb = process.env.DATABASE_URL;
  const savedProxy = process.env.PROXY_HEADER_SOURCE;
  const savedApp = process.env.APP_ENV;
  delete process.env.DATABASE_URL;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.APP_ENV = "test";
  try {
    const { GET } = await import("@/app/api/v1/observatory/history/route");
    const call = (search: string, ip: string) =>
      GET(new NextRequest(`http://localhost/api/v1/observatory/history${search}`, { headers: { "x-real-ip": ip } }));
    const padded = await call("?days=030", "198.51.100.30");
    assert.equal(padded.status, 308);
    assert.match(padded.headers.get("location") ?? "", /\?days=30$/);
    const wide = await call("?days=999999999", "198.51.100.31");
    assert.equal(wide.status, 308);
    assert.match(wide.headers.get("location") ?? "", /\?days=366$/);
    const zero = await call("?days=0", "198.51.100.32");
    assert.equal(zero.status, 308);
    assert.match(zero.headers.get("location") ?? "", /\?days=1$/);
    const missing = await call("", "198.51.100.33");
    assert.notEqual(missing.status, 308);
    assert.equal(missing.headers.get("x-robots-tag"), "noindex");
    const canonical = await call("?days=30", "198.51.100.34");
    assert.notEqual(canonical.status, 308);
    assert.notEqual(canonical.status, 400);
    const route = read("src/app/api/v1/observatory/history/route.ts");
    const canonicalAt = route.indexOf("daysParam !== String(days)");
    const readAt = route.indexOf("getDailyMetricsHistory(days)");
    assert.ok(canonicalAt > 0 && readAt > canonicalAt);
  } finally {
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    if (savedProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = savedProxy;
    if (savedApp === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = savedApp;
  }
});

test("公開の meta description は 160 字以内で、トップは USDC だけとは読まない", () => {
  // 2026-11-29: the /docs/api snippet leads with what a caller can do. The keyless rates stay on the page.
  const api = DOCS_API_OG_DESCRIPTION;
  const siteDescription = read("src/app/layout.tsx").match(/const SITE_DESCRIPTION =\s*"([^"]*)"/);
  assert.ok(siteDescription, "layout SITE_DESCRIPTION");
  const pages: Array<[string, string]> = [
    ["layout", siteDescription[1]],
    ["home", quotedDescription("src/app/page.tsx")],
    ["observatory", quotedDescription("src/app/observatory/page.tsx")],
    ["state", quotedDescription("src/app/observatory/state/page.tsx")],
    ["api", api],
    ["what-is", WHAT_IS_X402_SEO],
    ["stablecoin", STABLECOIN_PAYMENTS.description],
    ["check", CHECK_SELLER.description],
    ["chains", CHAINS_HUB.description],
    ...GUIDE_CHAINS.map((c): [string, string] => [c.slug, c.description]),
    ...LLM_QUESTIONS.map((q): [string, string] => [q.path, q.description]),
  ];
  for (const [name, text] of pages) {
    assert.ok(text.length <= 160, `${name} is ${text.length}: ${text}`);
  }
  const home = quotedDescription("src/app/page.tsx");
  assert.equal(home.includes("pays in USDC"), false);
  assert.match(homeBodyForSettledCount(17_000), /17,000\+/);
  assert.equal(home.includes("17,000"), false);
  assert.equal(/\b(we|our|us)\b/i.test(home), false);
  assert.equal(read("src/app/layout.tsx").includes("pays in USDC"), false);
});

test("impact は 2 つ目の Dataset を出さず、state の Dataset を isBasedOn する", () => {
  const src = read("src/app/impact/page.tsx");
  assert.equal(src.includes("datasetJsonLd"), false);
  assert.equal(src.includes("impact figures"), false);
  assert.match(src, /isBasedOn: `\$\{SITE_URL\}\/observatory\/state`/);
  assert.match(src, /citeAs\("observatory"/);
});

test("WebAPI の url は /docs/api、仕様は /openapi.yaml", () => {
  const node = webApiJsonLd({ name: "vet402 API", description: "d" });
  assert.equal(node.url, `${SITE_URL}/docs/api`);
  assert.equal(node.documentation, `${SITE_URL}/openapi.yaml`);
  assert.equal(String(node.url).endsWith("/api/v1"), false);
});

test("チェーン頁の見出しと CAIP-2 はレーンの事実から作る", () => {
  const bySlug = Object.fromEntries(GUIDE_CHAINS.map((c) => [c.slug, c]));
  assert.equal(bySlug.base.headline, "x402 payments on Base (USDC)");
  assert.equal(bySlug.base.caip2, "eip155:8453");
  assert.match(bySlug.base.tie, /EIP-3009/);
  assert.equal(bySlug.solana.headline, "x402 payments on Solana (USDC)");
  assert.match(bySlug.solana.tie, /memo/);
  assert.equal(bySlug.tempo.headline, "Agent payments on Tempo over MPP (USDC.e)");
  assert.equal(bySlug.tempo.caip2, "eip155:4217");
  assert.match(bySlug.tempo.tie, /TIP-20/);
  assert.match(bySlug.tempo.lead[0], /Machine Payments Protocol/);
  assert.equal(bySlug.tempo.headline.includes(", not"), false);
  assert.equal(bySlug.xrpl.headline, "x402 payments on XRPL (RLUSD)");
  assert.match(bySlug.xrpl.tie, /hash of the signed blob/);
  assert.match(bySlug["arbitrum-one"].tie, /EIP-3009/);
  assert.equal(bySlug["arbitrum-one"].caip2, "eip155:42161");
  assert.equal(bySlug["bnb-chain"].headline, "x402 payments on BNB Chain (USD1)");
  assert.equal(bySlug["bnb-chain"].caip2, "eip155:56");
  assert.equal(bySlug["avalanche-c-chain"].headline, "x402 payments on Avalanche C-Chain (USDC)");
  assert.equal(bySlug["avalanche-c-chain"].caip2, "eip155:43114");
  assert.match(bySlug["avalanche-c-chain"].tie, /EIP-3009/);
  assert.equal(bySlug.stellar.caip2, "stellar:pubnet");
  assert.match(bySlug.stellar.tie, /payer, the payee, the amount, and the asset/);
  const lanes = SUPPORTED_CHAINS.filter((row) => row.kind === "lane").map((row) => row.chain);
  assert.deepEqual(
    lanes.filter((chain) => ["stellar:pubnet", "Arbitrum", "BSC"].includes(chain)),
    ["stellar:pubnet", "Arbitrum", "BSC"],
  );
});

test("Which chains の先頭の文は SUPPORTED_CHAINS から作り、Tempo は MPP と書く", () => {
  const lead = measuredChainsSentence();
  assert.equal(CHAINS_HUB.lead[0], lead);
  assert.equal(CHAINS_HUB.question.startsWith("Which chains"), true);
  assert.match(lead, /Tempo \(USDC\.e over MPP, the Machine Payments Protocol\)/);
  assert.match(lead, /Arbitrum One \(USDC over x402\)/);
  assert.match(lead, /BNB Chain \(USD1 over x402\)/);
  assert.match(lead, /Stellar \(USDC over x402\)/);
  assert.match(lead, /Avalanche C-Chain \(USDC over x402\)/);
  assert.ok(read("public/llms-full-prose.txt").includes(lead));
  assert.equal(CHAINS_HUB.h1, "x402 settlements by chain");
});

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

test("x402 payments for AI agents はトップの頁だけが使う", () => {
  const phrase = "x402 payments for AI agents";
  const allowed = new Set(["src/app/page.tsx"]);
  const hits = sourceFiles(join(ROOT, "src"))
    .filter((path) => readFileSync(path, "utf8").includes(phrase))
    .map((path) => path.slice(ROOT.length + 1));
  assert.deepEqual(hits.sort(), [...allowed].sort());
  const home = pageMetadata({
    title: "vet402: verify x402 payments for AI agents",
    description: quotedDescription("src/app/page.tsx"),
    path: "/",
  });
  assert.deepEqual(home.title, { absolute: "vet402: verify x402 payments for AI agents" });
});

// 2026-11-02: layout.tsx を外した。/rwa と Tokyo の凍結は 2026-10-23 に解除済みで、この固定はそのあとに残ったもの。
// SITE_DESCRIPTION が "verifies fulfillment" のままになっていた（公開面の文言監査 H4）。
// 2026-11-09: 共有画像が差し替わったので、ethonline の og alt もその画像の文（OG_IMAGE_ALT）。
// 2026-11-26: /rwa と /ethonline は metadata と JSON-LD だけ直した（SEO 実体・欠落 5 頁）。本文は凍結のまま。
// tokyo は凍結のまま。
function frozenPageWithoutSeoSurface(src: string): string {
  let s = src;
  s = s.replace(/<script[\s\S]*?type="application\/ld\+json"[\s\S]*?(?:<\/script>|\/>)\s*/g, "");
  s = s.replace(/\s*const nonce = \(await headers\(\)\)\.get\("x-nonce"\) \?\? undefined;\n/, "");
  s = s.replace(/\s*const breadcrumb = breadcrumbJsonLd\(\[[\s\S]*?\]\);\n/, "");
  s = s.replace(/\s*const webPage = webPageJsonLd\(\{[\s\S]*?\}\);\n/, "");
  s = s.replace(/^import \{ headers \} from "next\/headers";\n/m, "");
  s = s.replace(/^import \{ breadcrumbJsonLd, pageMetadata, webPageJsonLd \} from "@\/lib\/seo";\n/m, "");
  s = s.replace(/^import \{ safeJsonLd \} from "@\/lib\/util\/json-ld";\n/m, "");
  s = s.replace(/^import type \{ Metadata \} from "next";\n/m, "");
  s = s.replace(/^import \{ pageMetadata \} from "@\/lib\/seo";\n/m, "");
  s = s.replace(/const (ETHONLINE_DESCRIPTION|RWA_DESCRIPTION) =[\s\S]*?;\n\n/, "");
  s = s.replace(/export const metadata: Metadata = [\s\S]*?;\n/, "export const metadata: Metadata = {};\n");
  s = s.replace(/export default async function/, "export default function");
  s = s.replace(/if \(target\.kind === "go"\) redirect\(target\.path\);\n  return/, 'if (target.kind === "go") redirect(target.path);\n\n  return');
  s = s.replace(/\n{3,}/g, "\n\n");
  return s;
}

const RWA_USDG_LANE_EDIT: ReadonlyArray<readonly [string, string]> = [
  [
    "import { EXAMPLE_WALLETS } from \"../../../packages/rwa/examples\";\n",
    "import { EXAMPLE_WALLETS } from \"../../../packages/rwa/examples\";\nimport { rwaUsdgLaneOpen } from \"@/lib/rwa-usdg-lane\";\n",
  ],
  [
    [
      "          <code>/api/v1/rwa/facts/&lt;address&gt;</code>, or paid over x402 at{\" \"}",
      "          <code>/api/v1/rwa/paid/facts/&lt;address&gt;</code> for 0.01 USDG on Robinhood Chain, charged only when the",
      "          record is returned. First settlement, a test I paid myself:{\" \"}",
      "          <a className=\"underline\" href={`${EXPLORER}/tx/${PAID_TX}`} rel=\"noreferrer\" target=\"_blank\">",
      "            {PAID_TX.slice(0, 10)}…",
      "          </a>",
      "          .",
    ].join("\n"),
    [
      "          <code>/api/v1/rwa/facts/&lt;address&gt;</code>",
      "          {rwaUsdgLaneOpen() ? (",
      "            <>",
      "              , or paid over x402 at{\" \"}",
      "              <code>/api/v1/rwa/paid/facts/&lt;address&gt;</code> for 0.01 USDG on Robinhood Chain, charged only when the",
      "              record is returned. First settlement, a test I paid myself:{\" \"}",
      "              <a className=\"underline\" href={`${EXPLORER}/tx/${PAID_TX}`} rel=\"noreferrer\" target=\"_blank\">",
      "                {PAID_TX.slice(0, 10)}…",
      "              </a>",
      "              .",
      "            </>",
      "          ) : (",
      "            <>",
      "              . The USDG lane on Robinhood Chain is closed for now. The same record is sold in USDC on Base at{\" \"}",
      "              <code>/api/v1/rwa/paid/base/facts/&lt;address&gt;?chain=4663</code>, charged only when the record is",
      "              returned.",
      "            </>",
      "          )}",
    ].join("\n"),
  ],
];

test("凍結面のファイルは origin/main と同じで、ethonline の og alt は共有画像の文", () => {
  const diff = execFileSync(
    "git",
    // judge-panel.tsx だけ外す（2026-11-02 監査 L2）: GET /api/tokyo/state が書かなくなり、90 秒後の戻しを画面が呼ぶ。見た目は同じ。
    ["diff", "origin/main", "--", "src/app/tokyo", ":(exclude)src/app/tokyo/judge-panel.tsx", "AI_USAGE.md", "contracts"],
    { encoding: "utf8" },
  );
  assert.equal(diff, "");
  for (const rel of ["src/app/rwa/page.tsx", "src/app/ethonline/page.tsx"]) {
    const atRef = `origin/main:${rel}`;
    let baseline = frozenPageWithoutSeoSurface(execFileSync("git", ["show", atRef], { encoding: "utf8" }));
    // 2026-12-26: USDG の口の開閉で、/rwa の払い方の1文だけが変わる。ほかの行は今も1文字も変えられない。
    if (rel === "src/app/rwa/page.tsx") for (const [before, after] of RWA_USDG_LANE_EDIT) baseline = baseline.replace(before, () => after);
    const current = frozenPageWithoutSeoSurface(read(rel));
    assert.equal(current, baseline, `${rel} body unchanged aside from SEO metadata and JSON-LD`);
  }
  const eth = pageMetadata({ title: "payOrRefuse — ETHOnline 2026", description: "d", path: "/ethonline" });
  const images = (eth.openGraph as { images: Array<{ alt?: string }> }).images;
  assert.equal(images[0].alt, OG_IMAGE_ALT);
  const faq = pageMetadata({ title: "T", description: "D", path: "/faq" });
  const faqAlt = (faq.openGraph as { images: Array<{ alt?: string }> }).images[0].alt;
  assert.equal(faqAlt, OG_IMAGE_ALT);
  assert.equal(/\b(we|our|us)\b/i.test(faqAlt ?? ""), false);
  assert.equal(/[;—–]/.test(faqAlt ?? ""), false);
  assert.equal(read("src/app/tokyo/page.tsx").includes("pageMetadata"), false, "src/app/tokyo/page.tsx");
  assert.ok(read("src/app/rwa/page.tsx").includes("pageMetadata"), "rwa uses pageMetadata");
  assert.ok(read("src/app/ethonline/page.tsx").includes("webPageJsonLd"), "ethonline JSON-LD");
});

test("FAQ の導入は短い x402 の定義を使い、Q1 は承認済みの答えのまま", () => {
  assert.equal(FAQS[0].question, "What is x402?");
  assert.match(FAQS[0].answer, /^x402 is a machine-payment protocol built on the HTTP 402 "Payment Required" status code\./);
  const faq = read("src/app/faq/page.tsx");
  assert.match(faq, /WHAT_IS_X402_LEAD\[0\]/);
  assert.match(faq, /WHAT_IS_X402_LEAD\[1\]/);
  assert.equal(faq.includes("x402 payments for AI agents"), false);
});

// 2026-12-09: dateModified は版の行と同じ定数（METHODOLOGY_LAST_CHANGED）から出す。日付の直書きに戻さない。
test("方法論の TechArticle dateModified は METHODOLOGY_LAST_CHANGED", () => {
  const src = read("src/app/observatory/methodology/page.tsx");
  assert.match(src, /dateModified: METHODOLOGY_LAST_CHANGED,/);
  assert.equal(/dateModified: "\d{4}-\d{2}-\d{2}"/.test(src), false);
  assert.match(read("src/lib/observatory/methodology-document-version.ts"), /METHODOLOGY_LAST_CHANGED = "2026-12-09"/);
});

test("noindex の /sellers は WebPage の JSON-LD を出さない", () => {
  const src = read("src/app/sellers/page.tsx");
  assert.equal(src.includes("webPageJsonLd"), false);
  assert.match(src, /breadcrumbJsonLd/);
  assert.match(src, /noindex:\s*true/);
});

test("/x402 はピラーページで、/x402/chains へはリダイレクトしない", () => {
  const cfg = read("next.config.ts");
  assert.equal(
    cfg.includes('source: "/x402", destination: "/x402/chains"'),
    false,
    "removed redirect: /x402 is the pillar page",
  );
  assert.ok(read("src/app/x402/page.tsx").includes('path: "/x402"'));
});

test("CC BY 4.0 の範囲は l0 export と sellers export と /impact の数字を含む", () => {
  const needles = ["/api/v1/observatory/l0/export.csv", "/api/v1/sellers/export.csv", "/impact"];
  for (const file of ["LICENSE-DATA", "src/app/observatory/methodology/page.tsx", "public/llms-full-prose.txt"]) {
    const src = read(file);
    for (const needle of needles) assert.ok(src.includes(needle), `${file} ${needle}`);
  }
  const licence = read("public/llms-full-prose.txt").match(/That licence covers [^.]+/)?.[0] ?? "";
  assert.equal(licence.includes("/api/v1/accuracy"), false);
  assert.equal(licence.includes("census"), false);
  for (const f of ["public/llms.txt", "public/llms-full-prose.txt"]) {
    assert.equal(read(f).includes("Three endpoints"), false, f);
  }
});

test("observatory の説明は L0 の生存確認に agent payments の文を足さない", () => {
  const src = read("src/app/observatory/page.tsx");
  assert.equal(src.includes("The same measurements cover x402 agent payments."), false);
});

test("鍵なしの回数は定数から作り、旗で止まることを書く", () => {
  for (const file of ["src/app/docs/api/page.tsx", "src/app/x402/check-a-seller/page.tsx"]) {
    const src = file === "src/app/docs/api/page.tsx" ? apiDocsPageText() : read(file);
    assert.equal(src.includes("10 / 60"), false, file);
    assert.match(src, /keylessDecisionPerMinute\(\)/);
    assert.match(src, /KEYLESS_READ_STOP/);
  }
  const check = read("src/app/x402/check-a-seller/page.tsx");
  assert.match(check, /On XRPL, verified_terms is null/);
});
