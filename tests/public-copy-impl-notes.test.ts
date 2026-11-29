// ============================================================
// 公開面に作り手向けの実装メモ（デザイン比較・TODO 等）が混ざらないことを
// TypeScript の構文木で散文だけ拾い、禁止語で止める。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = process.cwd();

const VISIBLE_JSX_ATTRS = new Set(["alt", "title", "aria-label", "placeholder", "label", "description"]);

const SKIP_STRING_PROP_KEYS = new Set([
  "className",
  "href",
  "src",
  "rel",
  "type",
  "name",
  "id",
  "role",
  "as",
  "fill",
  "stroke",
  "strokeWidth",
  "viewBox",
  "xmlns",
  "d",
  "key",
  "target",
  "method",
  "encType",
  "autoComplete",
  "inputMode",
  "pattern",
  "sizes",
  "color",
  "variant",
  "size",
  "width",
  "height",
  "x",
  "y",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fontFamily",
  "fontSize",
  "textAnchor",
  "dominantBaseline",
]);

const SKIP_CALL_CALLEES = new Set(["cn", "clsx", "cva", "twMerge"]);

const FORBIDDEN: { term: string; pattern: RegExp }[] = [
  { term: "RFC paper", pattern: /\bRFC paper\b/i },
  { term: "navy", pattern: /\bnavy\b/i },
  { term: "monochrome", pattern: /\bmonochrome\b/i },
  { term: "chrome", pattern: /\bchrome\b/i },
  { term: "TODO", pattern: /\bTODO\b/i },
  { term: "FIXME", pattern: /\bFIXME\b/i },
  { term: "XXX", pattern: /\bXXX\b/i },
  { term: "lorem ipsum", pattern: /\blorem ipsum\b/i },
  { term: "placeholder", pattern: /\bplaceholder\b/i },
];

/** 部分一致で許可する散文。試験ファイル内に理由とセットで置く。 */
export const ALLOWLIST: { substring: string; reason: string }[] = [
  {
    substring: "cannot show a placeholder was a",
    reason: "/observatory/methodology — valid-input explanation, not a draft marker",
  },
  {
    substring: "402 was a placeholder waiting for a use case",
    reason: "blog what-is-x402 — historical HTTP 402 wording",
  },
  {
    substring: "A request built from a placeholder can fail",
    reason: "fix-modes example_input — published explanation of example-domain requests",
  },
  {
    substring: "default, placeholder, or low-entropy value in production",
    reason: "production-env guard message — names placeholder values in config errors",
  },
];

export type ImplNoteHit = { file: string; line: number; term: string; text: string };

export type VisibleSnippet = { line: number; text: string };

function normalizeText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function propKeyText(name: ts.PropertyName, sf: ts.SourceFile): string {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name)) return name.text;
  return name.getText(sf).replace(/^["']|["']$/g, "");
}

function jsxAttrName(attr: ts.JsxAttribute, sf: ts.SourceFile): string {
  return attr.name.getText(sf);
}

function isPathOrUrlLike(text: string): boolean {
  const t = text.trim();
  if (t.startsWith("/") || t.startsWith("./") || t.startsWith("../")) return true;
  if (t.startsWith(".") && !t.startsWith("..")) return true;
  if (/:\/\//.test(t)) return true;
  return false;
}

function isProseLike(text: string): boolean {
  const normalized = normalizeText(text);
  if (!/[a-zA-Z]/.test(normalized)) return false;
  const words = normalized.split(" ").filter(Boolean);
  return words.length >= 4;
}

function isMetadataProperty(prop: ts.PropertyAssignment, sf: ts.SourceFile): boolean {
  const key = propKeyText(prop.name, sf);
  if (key !== "title" && key !== "description") return false;

  let cur: ts.Node | undefined = prop.parent;
  while (cur) {
    if (ts.isObjectLiteralExpression(cur)) {
      const parent = cur.parent;
      if (ts.isCallExpression(parent)) {
        const expr = parent.expression;
        if (ts.isIdentifier(expr) && expr.text === "pageMetadata") return true;
      }
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && parent.name.text === "metadata") {
        return true;
      }
      if (ts.isExportAssignment(parent) || ts.isReturnStatement(parent)) {
        return true;
      }
    }
    cur = cur.parent;
  }
  return false;
}

function isVisibleJsxString(node: ts.Node, sf: ts.SourceFile): boolean {
  const parent = node.parent;
  if (ts.isJsxAttribute(parent)) {
    return VISIBLE_JSX_ATTRS.has(jsxAttrName(parent, sf));
  }
  if (ts.isJsxExpression(parent)) {
    const grand = parent.parent;
    return ts.isJsxElement(grand) || ts.isJsxFragment(grand);
  }
  if (ts.isPropertyAssignment(parent)) {
    return isMetadataProperty(parent, sf);
  }
  return false;
}

function isModuleSpecifier(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) && parent.moduleSpecifier === node) return true;
  if (ts.isExportDeclaration(parent) && parent.moduleSpecifier === node) return true;
  if (ts.isCallExpression(parent)) {
    if (parent.expression.kind === ts.SyntaxKind.ImportKeyword) return true;
    if (ts.isIdentifier(parent.expression) && parent.expression.text === "require") {
      return parent.arguments[0] === node;
    }
  }
  return false;
}

function isSkippedPropValue(node: ts.Node, sf: ts.SourceFile): boolean {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent)) {
    const key = propKeyText(parent.name, sf);
    if (SKIP_STRING_PROP_KEYS.has(key)) return true;
  }
  if (ts.isJsxAttribute(parent) && !VISIBLE_JSX_ATTRS.has(jsxAttrName(parent, sf))) return true;
  if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && SKIP_CALL_CALLEES.has(parent.expression.text)) {
    return parent.arguments.includes(node as ts.Expression);
  }
  return false;
}

function stringFromLiteralLike(node: ts.Node, sf: ts.SourceFile): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      text += span.literal.text;
    }
    return text;
  }
  return "";
}

function pushSnippetsFromLiteral(node: ts.Node, sf: ts.SourceFile, push: (text: string, pos: number) => void) {
  const value = stringFromLiteralLike(node, sf);
  if (!value || isPathOrUrlLike(value)) return;
  const normalized = normalizeText(value);
  if (normalized) push(normalized, node.getStart(sf));
}

function pushProseFromLiteral(node: ts.Node, sf: ts.SourceFile, push: (text: string, pos: number) => void) {
  if (isModuleSpecifier(node) || isSkippedPropValue(node, sf)) return;
  const value = stringFromLiteralLike(node, sf);
  if (!value || isPathOrUrlLike(value) || !isProseLike(value)) return;
  push(normalizeText(value), node.getStart(sf));
}

function isStringLikeNode(node: ts.Node): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node)
  );
}

function extractProseSnippets(source: string, file: string): VisibleSnippet[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: VisibleSnippet[] = [];

  const push = (text: string, pos: number) => {
    if (!text) return;
    out.push({ line: lineOf(sf, pos), text });
  };

  const visit = (node: ts.Node) => {
    if (isStringLikeNode(node)) {
      pushProseFromLiteral(node, sf, push);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

function extractTsxSnippets(source: string, file: string): VisibleSnippet[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: VisibleSnippet[] = [];

  const push = (text: string, pos: number) => {
    const normalized = normalizeText(text);
    if (!normalized) return;
    out.push({ line: lineOf(sf, pos), text: normalized });
  };

  const visitStringLike = (node: ts.Node, opts: { proseOnly?: boolean }) => {
    if (opts.proseOnly) {
      pushProseFromLiteral(node, sf, push);
      return;
    }
    if (!isVisibleJsxString(node, sf)) return;
    pushSnippetsFromLiteral(node, sf, push);
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      push(node.getText(sf), node.getStart(sf));
    } else if (isStringLikeNode(node)) {
      const parent = node.parent;
      let handled = false;

      if (ts.isConditionalExpression(parent) && (parent.whenTrue === node || parent.whenFalse === node)) {
        pushSnippetsFromLiteral(node, sf, push);
        handled = true;
      } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === node) {
        pushSnippetsFromLiteral(node, sf, push);
        handled = true;
      } else if (ts.isArrayLiteralExpression(parent) && parent.elements.includes(node as ts.Expression)) {
        pushSnippetsFromLiteral(node, sf, push);
        handled = true;
      }

      if (!handled) {
        if (isVisibleJsxString(node, sf)) {
          visitStringLike(node, {});
        } else if (ts.isPropertyAssignment(parent) && isMetadataProperty(parent, sf)) {
          pushSnippetsFromLiteral(node, sf, push);
        } else {
          pushProseFromLiteral(node, sf, push);
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

function stripMdxForProse(source: string): string {
  const withoutHtmlComments = source.replace(/<!--[\s\S]*?-->/g, "");
  const lines = withoutHtmlComments.split("\n");
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) kept.push(line);
  }
  return kept.join("\n");
}

function extractMdxBodyLines(source: string, file: string): VisibleSnippet[] {
  const stripped = stripMdxForProse(source);
  const lines = stripped.split("\n");
  const out: VisibleSnippet[] = [];
  let inFrontmatter = false;
  let frontmatterDone = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!frontmatterDone && trimmed === "---") {
      if (!inFrontmatter) {
        inFrontmatter = true;
        continue;
      }
      inFrontmatter = false;
      frontmatterDone = true;
      continue;
    }
    if (inFrontmatter) continue;
    if (!trimmed) continue;
    if (trimmed.startsWith("import ") || trimmed.startsWith("export ")) continue;
    out.push({ line: i + 1, text: normalizeText(trimmed) });
  }
  return out;
}

export function isAllowlistedAt(
  text: string,
  matchIndex: number,
  matchEnd: number,
  allowlist: { substring: string }[] = ALLOWLIST,
): boolean {
  for (const entry of allowlist) {
    let searchFrom = 0;
    while (searchFrom <= text.length) {
      const idx = text.indexOf(entry.substring, searchFrom);
      if (idx === -1) break;
      const subEnd = idx + entry.substring.length;
      if (matchIndex >= idx && matchIndex < subEnd) return true;
      if (matchEnd > idx && matchEnd <= subEnd) return true;
      searchFrom = idx + 1;
    }
  }
  return false;
}

export function findImplNotesInSnippets(
  snippets: VisibleSnippet[],
  file: string,
  allowlist = ALLOWLIST,
): ImplNoteHit[] {
  const hits: ImplNoteHit[] = [];
  for (const { line, text } of snippets) {
    for (const { term, pattern } of FORBIDDEN) {
      const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const matchIndex = m.index;
        const matchEnd = matchIndex + m[0].length;
        if (isAllowlistedAt(text, matchIndex, matchEnd, allowlist)) continue;
        hits.push({ file, line, term, text });
      }
    }
  }
  return hits;
}

export function scanSource(source: string, file: string, allowlist = ALLOWLIST): ImplNoteHit[] {
  const isMd = /\.mdx?$/i.test(file);
  let snippets: VisibleSnippet[];
  if (isMd) {
    snippets = extractMdxBodyLines(source, file);
  } else if (/\.tsx$/i.test(file)) {
    snippets = extractTsxSnippets(source, file);
  } else if (/\.ts$/i.test(file)) {
    snippets = extractProseSnippets(source, file);
  } else {
    snippets = [];
  }
  return findImplNotesInSnippets(snippets, file, allowlist);
}

function walkFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, acc);
    else if (/\.(tsx?|mdx?)$/i.test(ent.name)) acc.push(p);
  }
  return acc;
}

function collectScanFiles(): string[] {
  const seen = new Set<string>();
  for (const dir of [
    join(ROOT, "src/app"),
    join(ROOT, "src/components"),
    join(ROOT, "content"),
    join(ROOT, "src/lib"),
  ]) {
    for (const abs of walkFiles(dir)) seen.add(abs);
  }
  return [...seen].sort();
}

export function collectPublicSnippets(): { file: string; snippets: VisibleSnippet[] }[] {
  const rows: { file: string; snippets: VisibleSnippet[] }[] = [];
  for (const abs of collectScanFiles()) {
    const rel = relative(ROOT, abs);
    const src = readFileSync(abs, "utf8");
    const isMd = /\.mdx?$/i.test(rel);
    let snippets: VisibleSnippet[];
    if (isMd) snippets = extractMdxBodyLines(src, rel);
    else if (/\.tsx$/i.test(rel)) snippets = extractTsxSnippets(src, rel);
    else if (/\.ts$/i.test(rel)) snippets = extractProseSnippets(src, rel);
    else snippets = [];
    rows.push({ file: rel, snippets });
  }
  return rows;
}

function scanRepoRoots(): ImplNoteHit[] {
  const all: ImplNoteHit[] = [];
  for (const { file, snippets } of collectPublicSnippets()) {
    all.push(...findImplNotesInSnippets(snippets, file));
  }
  return all;
}

function formatHits(hits: ImplNoteHit[]): string {
  return hits.map((h) => `${h.file}:${h.line}: [${h.term}] ${h.text}`).join("\n");
}

test("public surfaces have no implementation-note wording", () => {
  const hits = scanRepoRoots();
  assert.equal(hits.length, 0, hits.length ? formatHits(hits) : undefined);
});

test("every allowlist entry appears at least once in scanned public copy", () => {
  const corpus = collectPublicSnippets().flatMap((row) => row.snippets.map((s) => s.text));
  for (const entry of ALLOWLIST) {
    assert.ok(
      corpus.some((text) => text.includes(entry.substring)),
      `allowlist entry never matched scanned copy: ${JSON.stringify(entry.substring)}`,
    );
  }
});

test("detector catches forbidden terms in in-memory TSX", () => {
  const sample = [
    `export default function Demo() {`,
    `  return (`,
    `    <p>Ship this with a FIXME before launch.</p>`,
    `  );`,
    `}`,
  ].join("\n");
  const hits = scanSource(sample, "memory.tsx");
  assert.ok(hits.some((h) => h.term === "FIXME"), formatHits(hits));
});

test("detector catches prose object titles in in-memory TS copy", () => {
  const sample = `export const SECTION = { title: "TODO tidy navy header" };`;
  const hits = scanSource(sample, "memory.ts");
  assert.ok(hits.some((h) => h.term === "TODO"), formatHits(hits));
  assert.ok(hits.some((h) => h.term === "navy"), formatHits(hits));
});

test("detector catches strings inside JSX ternary branches", () => {
  const sample = [
    `export default function Demo({ ok }: { ok: boolean }) {`,
    `  return <p>{ok ? "All good" : "FIXME later"}</p>;`,
    `}`,
  ].join("\n");
  const hits = scanSource(sample, "memory.tsx");
  assert.ok(hits.some((h) => h.term === "FIXME"), formatHits(hits));
});

test("allowlist permits chrome inside Google Chrome but not TODO in the same sentence", () => {
  const text = "Install Google Chrome TODO before running the check.";
  const snippets: VisibleSnippet[] = [{ line: 1, text }];
  const allowlist = [...ALLOWLIST, { substring: "Google Chrome", reason: "in-memory browser name" }];
  const hits = findImplNotesInSnippets(snippets, "memory.ts", allowlist);
  assert.ok(!hits.some((h) => h.term === "chrome"), formatHits(hits));
  assert.ok(hits.some((h) => h.term === "TODO"), formatHits(hits));
});

test("mdx prose skips fenced code and HTML comments", () => {
  const sample = [
    "---",
    "title: Draft",
    "---",
    "",
    "<!-- TODO navy in comment -->",
    "Plain sentence in the article.",
    "",
    "```ts",
    'const t = "FIXME in code fence";',
    "```",
    "",
    'Another paragraph with a TODO in plain sight.',
  ].join("\n");
  const hits = scanSource(sample, "memory.mdx");
  assert.ok(!hits.some((h) => h.text.includes("code fence")), formatHits(hits));
  assert.ok(!hits.some((h) => h.term === "navy"), formatHits(hits));
  assert.ok(hits.some((h) => h.term === "TODO" && h.text.includes("plain sight")), formatHits(hits));
});