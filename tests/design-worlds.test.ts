/**
 * D1 (2026-11-29): public site default is monochrome Inter; methodology document
 * pages alone keep the IETF RFC paper world via `.rfc-doc`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { readFileSync } from "node:fs";

const RFC_DOC_FILES = new Set([
  "src/app/integrity/page.tsx",
  "src/app/accuracy/page.tsx",
  "src/app/corrections/page.tsx",
  "src/app/observatory/methodology/page.tsx",
  "src/app/legal/terms/page.tsx",
  "src/app/legal/privacy/page.tsx",
  "src/app/legal/notice/page.tsx",
]);

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function isGreyRgb(r: number, g: number, b: number): boolean {
  return r === g && g === b;
}

function extractAtThemeBlock(css: string): string {
  const start = css.indexOf("@theme {");
  assert.ok(start >= 0, "@theme block missing");
  let depth = 0;
  let i = start;
  for (; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        return css.slice(start, i + 1);
      }
    }
  }
  throw new Error("unclosed @theme");
}


/** rg を使わずに src 以下を歩く（CI に rg が無くても動くように）。 */
function walk(dir: string, exts: RegExp, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, exts, acc);
    else if (exts.test(name)) acc.push(p);
  }
  return acc;
}

test(".rfc-doc appears only on methodology document pages", () => {
  const hits = walk("src/app", /\.tsx$/).filter((p) => readFileSync(p, "utf8").includes("rfc-doc"));
  assert.deepEqual(new Set(hits), RFC_DOC_FILES);
});

test("default @theme colour tokens are greyscale (R = G = B)", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const theme = extractAtThemeBlock(css);
  const colorLines = [...theme.matchAll(/--color-[a-z-]+:\s*([^;]+);/g)];
  assert.ok(colorLines.length > 0);
  for (const m of colorLines) {
    const raw = m[1]!.trim();
    if (raw === "#ffffff") continue;
    const rgb = parseHexRgb(raw);
    assert.ok(rgb, `${m[0]} must be #rrggbb for this test`);
    const [r, g, b] = rgb;
    assert.ok(isGreyRgb(r, g, b), `${m[0]} is not greyscale`);
  }
});

test("--font-sans default is Inter", () => {
  const theme = extractAtThemeBlock(readFileSync("src/app/globals.css", "utf8"));
  assert.match(theme, /--font-sans:\s*var\(--font-inter\)/);
});

test(".rfc-doc block restores navy paper tokens", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const m = /\.rfc-doc\s*\{([^}]+)\}/.exec(css);
  assert.ok(m, ".rfc-doc block");
  assert.match(m[1]!, /--color-brand-deep:\s*#233456/);
  assert.match(m[1]!, /--font-sans:\s*var\(--font-fragment\)/);
});

const TAILWIND_CHROMA =
  /(text|bg|border|ring|fill|stroke)-(red|green|emerald|amber|orange|yellow|cyan|sky|blue|indigo|violet|purple|pink|rose|lime|teal)-[0-9]/;

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function isGreyHex(hex: string): boolean {
  const rgb = parseHexRgb(hex);
  if (!rgb) return true;
  const [r, g, b] = rgb;
  return r === g && g === b;
}

function listPublicSurfaceFiles(): string[] {
  return [...walk("src/app", /\.(tsx|ts|css)$/), ...walk("src/components", /\.(tsx|ts|css)$/)]
    .filter((p) => !p.includes("/dashboard/") && !p.includes("src/components/dashboard/"))
    .filter((p) => p !== "src/app/globals.css");
}

test("public src/app and src/components avoid non-grey #rrggbb (dashboard and globals.css excepted)", () => {
  const allow: { file: string; reason: string }[] = [];
  const allowed = new Set(allow.map((a) => a.file));
  const bad: string[] = [];
  for (const rel of listPublicSurfaceFiles()) {
    if (allowed.has(rel)) continue;
    const body = stripComments(readFileSync(rel, "utf8"));
    for (const m of body.matchAll(/#([0-9a-fA-F]{6})\b/g)) {
      const full = `#${m[1]!.toLowerCase()}`;
      if (!isGreyHex(full)) bad.push(`${rel}: ${full}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("public src/app and src/components avoid Tailwind chroma utility classes (dashboard excepted)", () => {
  const bad: string[] = [];
  for (const rel of listPublicSurfaceFiles()) {
    const body = stripComments(readFileSync(rel, "utf8"));
    if (TAILWIND_CHROMA.test(body)) bad.push(rel);
  }
  assert.deepEqual(bad, []);
});

test("/decisions caps the register table on first paint", () => {
  const page = readFileSync("src/app/decisions/page.tsx", "utf8");
  const fold = readFileSync("src/lib/public-page-fold.ts", "utf8");
  const initialRows = Number(fold.match(/DECISIONS_TABLE_INITIAL_ROWS\s*=\s*(\d+)/)?.[1]);
  assert.ok(Number.isFinite(initialRows) && initialRows > 0 && initialRows <= 40, "initial rows must be ≤ 40 for 390px fold");
  assert.match(page, /DECISIONS_TABLE_INITIAL_ROWS/);
  assert.match(page, /slice\(0,\s*DECISIONS_TABLE_INITIAL_ROWS\)/);
  assert.match(page, /<details[\s\S]*more rows/);
});

test("/observatory/state folds catalog sources before the title", () => {
  const page = readFileSync("src/app/observatory/state/page.tsx", "utf8");
  const sources = page.indexOf("Sources and read times");
  const h1 = page.indexOf('<h1 className="doc-title');
  assert.ok(sources >= 0 && h1 >= 0 && sources < h1);
  assert.match(page, /<details[\s\S]*Sources and read times/);
});

test("/observatory/state folds long section tables behind details", () => {
  const page = readFileSync("src/app/observatory/state/page.tsx", "utf8");
  assert.match(page, /OBSERVATORY_STATE_L1_TABLE_INITIAL_ROWS/);
  assert.match(page, /<details[\s\S]*By chain table/);
  assert.match(page, /<details[\s\S]*Listing-change event counts/);
  assert.match(page, /<details[\s\S]*More L1 measurements/);
  assert.match(page, /<details[\s\S]*L1 purchases by chain/);
  assert.match(page, /<details[\s\S]*L0 probe time series/);
});