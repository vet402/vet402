// 誤りの答えの本文のうち、error・message・documentation の 3 つがそろっていない物を数える（ソースの構文木を読む）。
// 数えるのは、(1) route.ts にある error 付きのオブジェクト、(2) src/lib で `….json(` / `signedJson(` に渡す error 付きのオブジェクト。
// errorBody({ … }) に渡した物は、型が message を求め、documentation を足すので、そろっている。
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

const nameOf = (p: ts.ObjectLiteralElementLike): string | null =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;

function calleeName(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  const e = node.expression;
  return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null;
}

export function incompleteErrorLiterals(source: string, inRoute: boolean): number {
  const file = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  let count = 0;
  const visit = (node: ts.Node, inJson: boolean): void => {
    const callee = calleeName(node);
    const json = inJson || callee === "json" || callee === "signedJson";
    if (ts.isObjectLiteralExpression(node)) {
      const names = node.properties.map(nameOf);
      const error = node.properties.find((p) => nameOf(p) === "error");
      const literal = !!error && ts.isPropertyAssignment(error) && !ts.isCallExpression(error.initializer) && /["'`]/.test(error.initializer.getText());
      if (error && (json || (inRoute && literal)) && calleeName(node.parent) !== "errorBody") {
        if (!names.includes("message") || !names.includes("documentation")) count++;
      }
    }
    ts.forEachChild(node, (c) => visit(c, json));
  };
  visit(file, false);
  return count;
}

/** ファイル → そろっていない数（0 は載せない）。 */
export function scanErrorLiterals(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const root of ["src/app", "src/lib"]) {
    for (const rel of (readdirSync(root, { recursive: true }) as string[]).sort()) {
      const inRoute = root === "src/app";
      if (inRoute ? !/(^|\/)route\.tsx?$/.test(rel) : !/\.ts$/.test(rel)) continue;
      const n = incompleteErrorLiterals(readFileSync(`${root}/${rel}`, "utf8"), inRoute);
      if (n > 0) out[`${root}/${rel}`] = n;
    }
  }
  return out;
}
