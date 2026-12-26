// 公開面の運営者表記。登記前は会社を名乗らない。Legal Notice・Terms・Pricing の個人事業の行は既知の例外。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  OPERATOR_FORMER_NAME_EN,
  OPERATOR_IS_REGISTERED,
  OPERATOR_LEGAL_NAME_EN,
  OPERATOR_LEGAL_NAME_JA,
  operatorCiteLead,
  operatorCitePrefix,
  operatorJsonLdLegalName,
  operatorPublicNameEn,
  operatorPublicNameJa,
  operatorRunByLine,
} from "@/lib/operator";
import { citeAs, organizationJsonLd, publisherOrg } from "@/lib/seo";

const ROOT = process.cwd();

const COMPANY_MARKERS =
  /vet402 Inc|株式会社vet402|company established in Japan|a company established in Japan/i;

/** この文言以外に旧運営者・個人事業・設立準備中が出たら落ちる。行番号では固定しない。 */
const PINNED: { file: string; includes: string }[] = [
  {
    file: "src/app/legal/notice/page.tsx",
    includes: "developed and operated by KIZUNA Creation, a sole",
  },
  {
    file: "src/app/legal/notice/page.tsx",
    includes: "KIZUNA Creation (trade name of a sole proprietorship established in Japan)",
  },
  {
    file: "src/app/legal/notice/page.tsx",
    includes: "consumption-tax-exempt sole proprietorship",
  },
  {
    file: "src/app/legal/terms/page.tsx",
    includes: "consumption-tax-exempt sole proprietorship",
  },
  {
    file: "src/components/site/PricingPageDetails.tsx",
    includes: "operates as a consumption-tax-exempt sole",
  },
  {
    file: "src/components/site/PricingPageDetails.tsx",
    includes: "proprietorship in Japan",
  },
];

const STATIC_PUBLISHED_FILES = [
  "package.json",
  "README.md",
  "LICENSE",
  "LICENSE-DATA",
  "CLA.md",
  "docs/PENTEST_SCOPE.md",
  ".claude-plugin/plugin.json",
  "public/llms-full-prose.txt",
  "scripts/observatory-bundle.ts",
  "packages/vet402/package.json",
  "packages/sdk/package.json",
  "packages/middleware/package.json",
  "packages/mcp-server/package.json",
  "packages/langchain/package.json",
  "packages/ai-sdk/package.json",
  "packages/agentkit/package.json",
  "packages/langchain/LICENSE",
  "packages/ai-sdk/LICENSE",
  "packages/agentkit/LICENSE",
] as const;

/** 名指しの一覧に載せ忘れても落ちるよう、公開する場所は歩いて見る（2026-12-26 点検の中3）。 */
const PUBLISHED_TEXT = /\.(md|mdx|txt|json|jsonl|html|xml|svg|webmanifest|ya?ml|csv|py|toml|ts|tsx|js|mjs|cjs)$|(^|\/)LICENSE[^/]*$/;

function walkPublished(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "dist", "test", "tests", ".next"].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walkPublished(path, out);
    else if (PUBLISHED_TEXT.test(path)) out.push(path);
  }
}

const FORBIDDEN = /KIZUNA Creation|sole proprietorship|個人事業|設立準備中/;

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".ts") || name.endsWith(".tsx") || name.endsWith(".json")) out.push(path);
  }
}

function rel(path: string): string {
  return path.slice(ROOT.length + 1);
}

test("登記前の印は false、登記後の名前定数だけが会社名を持つ", () => {
  assert.equal(OPERATOR_IS_REGISTERED, false);
  assert.equal(OPERATOR_LEGAL_NAME_EN, "vet402 Inc");
  assert.equal(OPERATOR_LEGAL_NAME_JA, "株式会社vet402");
  assert.equal(OPERATOR_FORMER_NAME_EN, "KIZUNA Creation");
});

test("名前・引用・JSON-LD は印の両方で期待どおり切り替わる", () => {
  assert.equal(operatorPublicNameEn(false), "vet402");
  assert.equal(operatorPublicNameJa(false), "vet402");
  assert.equal(operatorRunByLine(false), "");
  assert.equal(operatorRunByLine(true), "vet402 is run by vet402 Inc. ");
  assert.equal(operatorCitePrefix(false), "");
  assert.equal(operatorCiteLead(false), "vet402");
  assert.equal(operatorJsonLdLegalName(false), undefined);

  assert.equal(operatorPublicNameEn(true), OPERATOR_LEGAL_NAME_EN);
  assert.equal(operatorPublicNameJa(true), OPERATOR_LEGAL_NAME_JA);
  assert.equal(operatorCitePrefix(true), "vet402 Inc.");
  assert.equal(operatorCiteLead(true), "vet402 Inc. vet402");
  assert.equal(operatorJsonLdLegalName(true), OPERATOR_LEGAL_NAME_JA);
});

test("citeAs と Organization JSON-LD は登記前に会社名を出さない", () => {
  const cite = citeAs("observatory", "https://vet402.com/api/v1/observatory/state");
  assert.match(cite, /^vet402 observatory\. Dataset/);
  assert.equal(cite.includes("vet402 Inc"), false);

  const org = organizationJsonLd("d");
  assert.equal("legalName" in org, false);
  assert.equal("legalName" in publisherOrg(), false);
});

test("既知の例外は今の文言のまま", () => {
  for (const pin of PINNED) {
    const text = readFileSync(join(ROOT, pin.file), "utf8");
    assert.ok(text.includes(pin.includes), `${pin.file} missing ${pin.includes}`);
  }
});

test("公開ページに旧運営者・個人事業・設立準備中が増えていない", () => {
  const files: string[] = [];
  walk(join(ROOT, "src/app"), files);
  walk(join(ROOT, "src/components"), files);
  const surprises: string[] = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      if (!FORBIDDEN.test(line)) return;
      const lineNo = index + 1;
      const fileRel = rel(file);
      const pinned = PINNED.some((pin) => pin.file === fileRel && line.includes(pin.includes));
      if (!pinned) surprises.push(`${fileRel}:${lineNo}: ${line.trim()}`);
    });
  }
  assert.deepEqual(surprises, []);
});

test("src に会社の名乗りが無い（operator.ts の登記後定数だけ例外）", () => {
  const files: string[] = [];
  walk(join(ROOT, "src"), files);
  const hits: string[] = [];
  for (const file of files) {
    const fileRel = rel(file);
    if (fileRel === "src/lib/operator.ts") continue;
    const text = readFileSync(file, "utf8");
    if (COMPANY_MARKERS.test(text)) hits.push(fileRel);
  }
  assert.deepEqual(hits, []);
});

test("配布物の静的ファイルに会社の名乗りが無い", () => {
  const hits: string[] = [];
  for (const file of STATIC_PUBLISHED_FILES) {
    const text = readFileSync(join(ROOT, file), "utf8");
    if (COMPANY_MARKERS.test(text)) hits.push(file);
  }
  assert.deepEqual(hits, []);
});

test("public・packages・scripts・.claude-plugin のどのファイルにも会社の名乗りが無い", () => {
  const files: string[] = [];
  for (const dir of ["public", "packages", "scripts", ".claude-plugin"]) walkPublished(join(ROOT, dir), files);
  const seen = new Set(files.map(rel));
  for (const f of ["public/llms.txt", "packages/sdk/README.md", "packages/sdk/package.json", "packages/langchain/LICENSE"]) {
    assert.ok(seen.has(f), `the walk must reach ${f}`);
  }
  const hits = files.filter((f) => COMPANY_MARKERS.test(readFileSync(f, "utf8"))).map(rel);
  assert.deepEqual(hits, []);
});

test("主要公開頁は vet402 を運営者として名乗り、会社名は載せない", () => {
  const pages: { file: string; includes: string; excludes: string }[] = [
    { file: "src/app/page.tsx", includes: "{operatorRunByLine()}Figures on this page", excludes: "vet402 Inc" },
    { file: "src/app/ja/page.tsx", includes: "運営者: {operatorPublicNameJa()}", excludes: "株式会社vet402" },
    { file: "src/app/about/page.tsx", includes: "published by {operatorPublicNameEn()}", excludes: "company established" },
    { file: "src/app/legal/privacy/page.tsx", includes: "operator named in the", excludes: "vet402 Inc" },
    { file: "src/app/security/page.tsx", includes: "{operatorPublicNameEn()}. There is no separate", excludes: "株式会社vet402" },
    { file: "src/app/legal/terms/page.tsx", includes: "operator named in the", excludes: "vet402 Inc." },
  ];
  for (const page of pages) {
    const text = readFileSync(join(ROOT, page.file), "utf8");
    assert.ok(text.includes(page.includes), `${page.file} missing ${page.includes}`);
    assert.equal(text.includes(page.excludes), false, `${page.file} still has ${page.excludes}`);
  }
});