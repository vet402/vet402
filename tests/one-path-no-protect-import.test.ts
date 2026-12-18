// ============================================================
// 一本の道 D1(a)（vet402 と vet402 Protect の合意 v0.6・2026-12-13）:
// vet402.com のアプリ（src/）は、npm の `vet402` と Protect の部品（@vet402/private-pay・
// @vet402/private-seller・@vet402/private-core）を実行時に import しない。
// Protect のコードが vet402.com の実行時に入らないこと（Protect の naming.md:5）を固定する。
//
// コード例の文字列（`import { check } from "vet402"` を含むテンプレート文字列）は import ではないので、
// 正規表現ではなく TypeScript の構文木で import・export…from・import()・require() だけを読む。
// `import type` と `export type` は実行時に消えるので数えない。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = process.cwd();
const FORBIDDEN = [/^vet402(\/.*)?$/, /^@vet402\/private-(pay|seller|core)(\/.*)?$/];

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|cts|js|mjs|jsx)$/.test(e)) out.push(p);
  }
  return out;
}

export function runtimeSpecifiers(fileName: string, text: string): string[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly && ts.isStringLiteral(n.moduleSpecifier)) {
      specs.push(n.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(n) && !n.isTypeOnly && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      specs.push(n.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(n) && !n.isTypeOnly && ts.isExternalModuleReference(n.moduleReference)) {
      const e = n.moduleReference.expression;
      if (ts.isStringLiteral(e)) specs.push(e.text);
    } else if (ts.isCallExpression(n) && n.arguments.length > 0 && ts.isStringLiteralLike(n.arguments[0])) {
      const isDynamicImport = n.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(n.expression) && n.expression.text === "require";
      if (isDynamicImport || isRequire) specs.push((n.arguments[0] as ts.StringLiteralLike).text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return specs;
}

const isForbidden = (spec: string) => FORBIDDEN.some((re) => re.test(spec));

test("D1(a): src/ のどのファイルも vet402 と Protect の部品を実行時に import しない", () => {
  const hits: string[] = [];
  for (const f of walk(join(ROOT, "src"))) {
    for (const spec of runtimeSpecifiers(f, readFileSync(f, "utf8"))) {
      if (isForbidden(spec)) hits.push(`${relative(ROOT, f)} → ${spec}`);
    }
  }
  assert.deepEqual(hits, []);
});

test("D1(a) の検出器: 実行時の import は拾い、コード例の文字列と type だけの import は拾わない", () => {
  const caught = (text: string) => runtimeSpecifiers("x.ts", text).filter(isForbidden);
  // 落ちるべき例（拾う）
  assert.deepEqual(caught(`import { pay } from "vet402";`), ["vet402"]);
  assert.deepEqual(caught(`import { gate } from "vet402/seller";`), ["vet402/seller"]);
  assert.deepEqual(caught(`export * from "@vet402/private-pay";`), ["@vet402/private-pay"]);
  assert.deepEqual(caught(`const m = await import("@vet402/private-seller");`), ["@vet402/private-seller"]);
  assert.deepEqual(caught(`const c = require("@vet402/private-core");`), ["@vet402/private-core"]);
  assert.deepEqual(caught(`import "vet402";`), ["vet402"]);
  // 通るべき例（拾わない）
  assert.deepEqual(caught("export const DEV_CODE = `import { check } from \"vet402\"`;"), []);
  assert.deepEqual(caught(`const s = 'import { pay } from "@vet402/private-pay"';`), []);
  assert.deepEqual(caught(`import type { X } from "@vet402/private-core";`), []);
  assert.deepEqual(caught(`export type { Y } from "vet402";`), []);
  assert.deepEqual(caught(`import { check } from "@vet402/sdk";`), []);
  assert.deepEqual(caught(`import { gate } from "@vet402/middleware";`), []);
  assert.deepEqual(caught(`import x from "vet402-something";`), []);
});
