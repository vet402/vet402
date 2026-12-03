// decide-cli.ts が相対で値 import するファイルは、Dockerfile.rules の COPY に無いと
// rules-image の実行時に "Cannot find module" で落ちる（2026-12-02 の公開失敗）。
// tsx（esbuild）は `import type` と `import { type X }` を消すので、型だけの相対 import は辿らない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ENTRY = "scripts/decide-cli.ts";
const DOCKERFILE = "Dockerfile.rules";

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function skipString(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === "`" && ch === "$" && source[i + 1] === "{") {
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "/") {
          i += 2;
          while (i < source.length && source[i] !== "\n") i++;
          continue;
        }
        if (source[i] === "/" && source[i + 1] === "*") {
          i += 2;
          while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
          i += 2;
          continue;
        }
        if (source[i] === "'" || source[i] === '"' || source[i] === "`") {
          i = skipString(source, i);
          continue;
        }
        if (source[i] === "{") depth++;
        else if (source[i] === "}") depth--;
        i++;
      }
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return source.length;
}

function skipComment(source: string, start: number): number {
  if (source[start] === "/" && source[start + 1] === "/") {
    let i = start + 2;
    while (i < source.length && source[i] !== "\n") i++;
    return i;
  }
  if (source[start] === "/" && source[start + 1] === "*") {
    let i = start + 2;
    while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
    return Math.min(source.length, i + 2);
  }
  return start;
}

function statementEnd(source: string, start: number): number {
  let i = start;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  while (i < source.length) {
    const comment = skipComment(source, i);
    if (comment !== i) {
      i = comment;
      continue;
    }
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      continue;
    }
    if (ch === "{") brace++;
    else if (ch === "}") brace--;
    else if (ch === "(") paren++;
    else if (ch === ")") paren--;
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket--;
    else if (ch === ";" && brace === 0 && paren === 0 && bracket === 0) return i + 1;
    i++;
  }
  return source.length;
}

function clauseIsTypeOnly(clause: string): boolean {
  const trimmed = clause.trim();
  if (/^type\b/.test(trimmed)) return true;
  const brace = trimmed.match(/\{([\s\S]*)\}/);
  const outside = trimmed.replace(/\{[\s\S]*\}/, "").replace(/,/g, " ").trim();
  if (outside) return false;
  if (!brace) return false;
  const parts = brace[1].split(",").map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => /^type\b/.test(part));
}

/** この文が実行時に読み込む相対パス。型だけの import は返さない。 */
function relativeSpecsInStatement(stmt: string): string[] {
  const from = stmt.match(/\bfrom\s*(['"])([^'"]+)\1/);
  if (from) {
    const spec = from[2];
    if (!spec.startsWith(".")) return [];
    const head = stmt.slice(0, from.index).replace(/^\s*(import|export)\s+/, "");
    if (clauseIsTypeOnly(head)) return [];
    return [spec];
  }
  const side = stmt.match(/^\s*import\s*(['"])([^'"]+)\1/);
  if (side && side[2].startsWith(".")) return [side[2]];
  return [];
}

function relativeValueSpecifiers(source: string): string[] {
  const specs: string[] = [];
  let i = 0;
  while (i < source.length) {
    const comment = skipComment(source, i);
    if (comment !== i) {
      i = comment;
      continue;
    }
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i = skipString(source, i);
      continue;
    }
    const atWord = !isIdentChar(source[i - 1]);
    if (atWord && source.startsWith("import", i) && source[i + 6] === "(") {
      const dyn = source.slice(i).match(/^import\s*\(\s*(['"])([^'"]+)\1\s*\)/);
      if (dyn && dyn[2].startsWith(".")) specs.push(dyn[2]);
    }
    if (atWord && source.startsWith("require", i) && source[i + 7] === "(") {
      const req = source.slice(i).match(/^require\s*\(\s*(['"])([^'"]+)\1\s*\)/);
      if (req && req[2].startsWith(".")) specs.push(req[2]);
    }
    const keyword = source.startsWith("import", i) ? "import" : source.startsWith("export", i) ? "export" : null;
    if (keyword && atWord && atStatementStart(source, i)) {
      const end = statementEnd(source, i);
      specs.push(...relativeSpecsInStatement(source.slice(i, end)));
      i = end;
      continue;
    }
    i++;
  }
  return specs;
}

function atStatementStart(source: string, index: number): boolean {
  let j = index;
  while (j > 0) {
    const prev = source[j - 1];
    if (prev === " " || prev === "\t" || prev === "\r") {
      j--;
      continue;
    }
    return prev === "\n" || prev === ";";
  }
  return true;
}

function resolveRelative(fromFile: string, spec: string): string {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  throw new Error(`relative import ${spec} from ${fromFile} did not resolve`);
}

/** decide-cli.ts 自身と、そこから値の相対 import を再帰で辿ったファイル。 */
function rulesImageSources(entry = ENTRY): string[] {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    for (const spec of relativeValueSpecifiers(readFileSync(file, "utf8"))) {
      stack.push(resolveRelative(file, spec));
    }
  }
  return [...seen].sort();
}

function tokenizeCopyArgs(rest: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i++;
    if (i >= rest.length) break;
    if (rest[i] === "#") break;
    if (rest[i] === '"' || rest[i] === "'") {
      const quote = rest[i];
      i++;
      let value = "";
      while (i < rest.length && rest[i] !== quote) {
        value += rest[i];
        i++;
      }
      i++;
      args.push(value);
      continue;
    }
    let value = "";
    while (i < rest.length && !/\s/.test(rest[i])) {
      value += rest[i];
      i++;
    }
    args.push(value);
  }
  return args;
}

function copySources(dockerfile: string): string[] {
  const text = dockerfile.replace(/\\\r?\n/g, " ");
  const sources: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!/^COPY(\s|$)/.test(trimmed)) continue;
    let rest = trimmed.slice(4).trim();
    while (rest.startsWith("--")) {
      const flag = rest.match(/^--[\w-]+(?:=(?:"[^"]*"|'[^']*'|\S+))?/);
      if (!flag) break;
      rest = rest.slice(flag[0].length).trim();
    }
    const args = tokenizeCopyArgs(rest);
    if (args.length < 2) continue;
    sources.push(...args.slice(0, -1).map((arg) => arg.replace(/^\.\//, "")));
  }
  return sources;
}

function sourceCovers(source: string, file: string): boolean {
  if (source === file) return true;
  if (source.includes("*")) {
    const pattern = source.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*");
    return new RegExp(`^${pattern}$`).test(file);
  }
  if (existsSync(source) && statSync(source).isDirectory()) {
    const prefix = source.endsWith("/") ? source : `${source}/`;
    return file.startsWith(prefix);
  }
  return false;
}

function missingFromCopy(files: readonly string[], dockerfile: string): string[] {
  const sources = copySources(dockerfile);
  return files.filter((file) => !sources.some((source) => sourceCovers(source, file)));
}

test("Dockerfile.rules COPY includes every value import reachable from decide-cli.ts", () => {
  const files = rulesImageSources();
  assert.ok(files.includes("scripts/decide-cli.ts"));
  assert.ok(files.includes("src/lib/decision/rules.ts"));
  assert.ok(files.includes("src/lib/decision/rules-version.ts"));
  assert.deepEqual(missingFromCopy(files, readFileSync(DOCKERFILE, "utf8")), []);
});
