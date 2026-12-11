// ============================================================
// Next の本番ビルド（Turbopack）は、指定に拡張子が付いていると resolveExtensions を足さない。
// tsc の moduleResolution bundler は「.js の隣の .ts」に読み替えるので、typecheck は通り
// next build だけが Module not found になる。src から辿れる packages/sdk/src の相対 import を見る。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = process.cwd();
const SDK = join(ROOT, "packages", "sdk", "src") + sep;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

function specs(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) out.push(m[1]);
  for (const m of src.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g)) out.push(m[1]);
  for (const m of src.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}

function local(spec: string): boolean {
  return spec.startsWith(".") || spec.startsWith("@/");
}

function literalPath(fromFile: string, spec: string): string {
  if (spec.startsWith("@/")) return join(ROOT, "src", spec.slice(2));
  return resolve(dirname(fromFile), spec);
}

/** 拡張子なしの指定を、Turbopack の既定（.ts を .js より前）で実ファイルへ。 */
function resolveBare(literal: string): string | null {
  for (const cand of [`${literal}.ts`, `${literal}.tsx`, join(literal, "index.ts"), join(literal, "index.tsx")]) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

/** .js が無く、同じ幹の .ts/.tsx がある。tsc は通り、Turbopack は落ちる形。 */
function tsStandInForJs(literalJs: string): string | null {
  if (existsSync(literalJs)) return null;
  const stem = literalJs.slice(0, -".js".length);
  for (const ext of [".ts", ".tsx"]) {
    const p = stem + ext;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

function underSdk(p: string): boolean {
  return resolve(p).startsWith(SDK);
}

test("src から辿る packages/sdk/src は、実在しない .js を指さない", () => {
  const bad: string[] = [];
  const reached = new Set<string>();
  const seen = new Set<string>();

  function visit(file: string): void {
    if (seen.has(file)) return;
    seen.add(file);
    if (underSdk(file)) reached.add(file);
    for (const spec of specs(file)) {
      if (!local(spec)) continue;
      const literal = literalPath(file, spec);
      const standIn = spec.endsWith(".js") ? tsStandInForJs(literal) : null;
      const touchesSdk = underSdk(file) || underSdk(literal) || (standIn !== null && underSdk(standIn));
      if (standIn && touchesSdk) {
        bad.push(`${relative(ROOT, file)} → ${spec}（実体は ${relative(ROOT, standIn)}）`);
      }
      const next = spec.endsWith(".js")
        ? existsSync(literal)
          ? literal
          : standIn
        : spec.endsWith(".ts") || spec.endsWith(".tsx")
          ? existsSync(literal)
            ? literal
            : null
          : resolveBare(literal);
      if (next && underSdk(next)) visit(next);
    }
  }

  for (const file of walk(join(ROOT, "src"))) visit(file);

  assert.deepEqual(bad, []);
  assert.ok(
    reached.has(join(ROOT, "packages/sdk/src/chain-profile.ts")),
    "pick から chain-profile.ts に届くこと",
  );
  assert.deepEqual(specs(join(ROOT, "packages/sdk/src/chain-profile.ts")), []);
});
