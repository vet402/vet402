// /sellers/plan user-facing copy stays English. Comments and test-only strings are out of scope.
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/seller-plan-page-english.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;

/** Files whose strings can appear on the public /sellers/plan page. */
const SELLER_PLAN_PUBLIC_COPY_FILES = [
  "src/app/sellers/plan/page.tsx",
  "src/components/sellers/SellerPlanBrowserPay.tsx",
  "src/lib/billing/seller-plan-browser.ts",
  "src/components/site/ReservationForm.tsx",
  "src/lib/sellers/seller-plan-labels.ts",
] as const;

function scriptKind(file: string): ts.ScriptKind {
  return file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) && parent.moduleSpecifier === node) return true;
  if (ts.isExportDeclaration(parent) && parent.moduleSpecifier === node) return true;
  if (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  return false;
}

function userFacingStrings(file: string, source: string): { line: number; text: string }[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));
  const out: { line: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
      !isModuleSpecifier(node)
    ) {
      out.push({
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        text: node.text,
      });
    }
    if (ts.isJsxText(node)) {
      const text = node.getText(sf);
      if (text.trim()) {
        out.push({
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          text,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

test("Japanese detector matches a user-facing Japanese sentence and ignores comments", () => {
  assert.equal(JAPANESE.test("状態を確かめられませんでした。少し待ってからもう一度"), true);
  const sample = `
    // 状態を確かめられませんでした。少し待ってからもう一度
    /** 払う口を出さない理由の1行。 */
    export const MESSAGE = "vet402 could not confirm the seller plan status.";
  `;
  const hits = userFacingStrings("sample.ts", sample).filter((s) => JAPANESE.test(s.text));
  assert.deepEqual(hits, []);
});

test("/sellers/plan public copy files have no Japanese in user-facing strings", () => {
  const hits: string[] = [];
  for (const file of SELLER_PLAN_PUBLIC_COPY_FILES) {
    const source = readFileSync(file, "utf8");
    for (const snippet of userFacingStrings(file, source)) {
      if (JAPANESE.test(snippet.text)) {
        hits.push(`${file}:${snippet.line}: ${snippet.text.trim()}`);
      }
    }
  }
  assert.deepEqual(hits, []);
});
