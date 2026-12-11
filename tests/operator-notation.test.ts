// 公開ページの運営者表記。Legal Notice・Terms・Pricing の個人事業の行は既知の例外（登記後に Takeshi が確認するまで書き換えない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  OPERATOR_FORMER_NAME_EN,
  OPERATOR_LEGAL_NAME_EN,
  OPERATOR_LEGAL_NAME_JA,
} from "@/lib/operator";

const ROOT = process.cwd();

/** この行以外に旧運営者・個人事業・設立準備中が出たら落ちる。 */
const PINNED: { file: string; line: number; includes: string }[] = [
  {
    file: "src/app/legal/notice/page.tsx",
    line: 93,
    includes: "developed and operated by KIZUNA Creation, a sole",
  },
  {
    file: "src/app/legal/notice/page.tsx",
    line: 111,
    includes: "KIZUNA Creation (trade name of a sole proprietorship established in Japan)",
  },
  {
    file: "src/app/legal/notice/page.tsx",
    line: 153,
    includes: "consumption-tax-exempt sole proprietorship",
  },
  {
    file: "src/app/legal/terms/page.tsx",
    line: 683,
    includes: "consumption-tax-exempt sole proprietorship",
  },
  {
    file: "src/components/site/PricingPageDetails.tsx",
    line: 109,
    includes: "operates as a consumption-tax-exempt sole",
  },
  {
    file: "src/components/site/PricingPageDetails.tsx",
    line: 110,
    includes: "proprietorship in Japan",
  },
];

const FORBIDDEN = /KIZUNA Creation|sole proprietorship|個人事業|設立準備中/;

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
}

function rel(path: string): string {
  return path.slice(ROOT.length + 1);
}

test("運営者定数は現行の会社名と、履歴用の旧名だけ", () => {
  assert.equal(OPERATOR_LEGAL_NAME_EN, "vet402 Inc");
  assert.equal(OPERATOR_LEGAL_NAME_JA, "株式会社vet402");
  assert.equal(OPERATOR_FORMER_NAME_EN, "KIZUNA Creation");
});

test("既知の例外行は今の文言のまま", () => {
  for (const pin of PINNED) {
    const lines = readFileSync(join(ROOT, pin.file), "utf8").split("\n");
    const text = lines[pin.line - 1] ?? "";
    assert.ok(text.includes(pin.includes), `${pin.file}:${pin.line} missing ${pin.includes}`);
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
      const pinned = PINNED.some((pin) => pin.file === fileRel && pin.line === lineNo);
      if (!pinned) surprises.push(`${fileRel}:${lineNo}: ${line.trim()}`);
    });
  }
  assert.deepEqual(surprises, []);
});

test("現行の公開ページは株式会社vet402 か vet402 Inc. を名乗っている", () => {
  const pages: { file: string; includes: string }[] = [
    { file: "src/app/page.tsx", includes: "vet402 Inc." },
    { file: "src/app/ja/page.tsx", includes: "株式会社vet402" },
    { file: "src/app/about/page.tsx", includes: "株式会社vet402" },
    { file: "src/app/legal/privacy/page.tsx", includes: "株式会社vet402" },
    { file: "src/app/security/page.tsx", includes: "株式会社vet402" },
    { file: "src/app/legal/terms/page.tsx", includes: "vet402 Inc." },
  ];
  for (const page of pages) {
    const text = readFileSync(join(ROOT, page.file), "utf8");
    assert.ok(text.includes(page.includes), `${page.file} missing ${page.includes}`);
  }
});
