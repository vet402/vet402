// Unit tests must not read https://vet402.com. A string in an assertion is fine.
// A fetch of that host, or a spawn of a script that reads it, is not.
// scripts/reports/reproduce-solana-month.py is the case that turned CI red on HTTP 503.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();
const HOST = "https://vet402.com";

/** Files that may spawn a live read. Each hit must skip unless VET402_LIVE_TESTS=1. */
const LIVE_READ_ALLOWLIST: string[] = ["tests/solana-report-2026-11.test.ts"];

const SPAWN_NAMES = ["spawnSync", "execFileSync", "execSync"] as const;

type Hit = { start: number; text: string; why: string };

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      walk(path, out);
      continue;
    }
    if (/\.test\.(ts|tsx|js|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

function callSpans(src: string, name: string): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  const needle = `${name}(`;
  let from = 0;
  while (from < src.length) {
    const start = src.indexOf(needle, from);
    if (start === -1) break;
    let depth = 0;
    let end = start + name.length;
    for (; end < src.length; end++) {
      const ch = src[end];
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          end += 1;
          break;
        }
      }
    }
    out.push({ start, text: src.slice(start, end) });
    from = end;
  }
  return out;
}

function scriptBindings(src: string): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const match of src.matchAll(/(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=([\s\S]*?);/g)) {
    const path = match[2]!.match(/scripts\/[A-Za-z0-9_./-]+\.(?:py|mjs|js|ts|sh)/);
    if (path) bindings.set(match[1]!, path[0]);
  }
  return bindings;
}

function staysOffHost(span: string): boolean {
  if (span.includes("--from-dir") || span.includes("--file") || span.includes("--months-dir")) return true;
  const origins = [...span.matchAll(/--(?:origin|base|api)"\s*,\s*"([^"]+)"/g)].map((m) => m[1]!);
  return origins.length > 0 && origins.every((origin) => !origin.includes("vet402.com"));
}

function readsHost(path: string, seen = new Set<string>()): boolean {
  const full = resolve(path);
  if (seen.has(full) || !full.startsWith(ROOT + "/") || !existsSync(full) || statSync(full).isDirectory()) return false;
  seen.add(full);
  const text = readFileSync(full, "utf8");
  if (text.includes(HOST) && /urlopen\s*\(|\bfetch\s*\(|\bfetch\s*,/.test(text)) return true;
  const dir = dirname(full);
  for (const match of text.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
    const rel = match[1]!;
    for (const suffix of ["", ".ts", ".mjs", ".js", ".py"]) {
      if (readsHost(join(dir, rel + suffix), seen)) return true;
    }
  }
  return false;
}

function invokedScripts(span: string, bindings: Map<string, string>): string[] {
  const found = new Set<string>();
  for (const match of span.matchAll(/scripts\/[A-Za-z0-9_./-]+\.(?:py|mjs|js|ts|sh)/g)) found.add(match[0]);
  for (const [name, path] of bindings) {
    if (new RegExp(`\\b${name}\\b`).test(span)) found.add(path);
  }
  return [...found];
}

function hitsIn(src: string): Hit[] {
  const hits: Hit[] = [];
  const bindings = scriptBindings(src);
  for (const name of SPAWN_NAMES) {
    for (const span of callSpans(src, name)) {
      if (staysOffHost(span.text)) continue;
      if (span.text.includes(HOST)) {
        hits.push({ start: span.start, text: span.text, why: "spawn passes https://vet402.com" });
        continue;
      }
      for (const script of invokedScripts(span.text, bindings)) {
        if (readsHost(join(ROOT, script))) {
          hits.push({ start: span.start, text: span.text, why: `spawn of ${script} reads ${HOST}` });
          break;
        }
      }
    }
  }
  const direct = new RegExp(
    "(?:fetch|urlopen|axios|got|https\\.get|http\\.get)\\(\\s*[`'\"]" + HOST.replace(/\./g, "\\."),
    "g",
  );
  for (const match of src.matchAll(direct)) {
    hits.push({ start: match.index ?? 0, text: match[0], why: "direct read of https://vet402.com" });
  }
  return hits;
}

function gated(src: string, hit: Hit): boolean {
  const window = src.slice(Math.max(0, hit.start - 1200), hit.start);
  return window.includes("VET402_LIVE_TESTS") && window.includes("skip");
}

test("unit tests do not read https://vet402.com unless VET402_LIVE_TESTS=1", () => {
  const files = walk(join(ROOT, "tests"), []).map((path) => relative(ROOT, path));
  const problems: string[] = [];
  for (const file of files) {
    const src = readFileSync(join(ROOT, file), "utf8");
    const hits = hitsIn(src);
    if (LIVE_READ_ALLOWLIST.includes(file)) {
      if (hits.length === 0) problems.push(`${file} is on the allowlist but does not read ${HOST}`);
      for (const hit of hits) {
        if (!gated(src, hit)) problems.push(`${file}: ${hit.why} is not skipped unless VET402_LIVE_TESTS=1`);
      }
      continue;
    }
    for (const hit of hits) problems.push(`${file}: ${hit.why}`);
  }
  assert.deepEqual(problems, []);
});

test("the scanner flags a direct fetch and an unguarded reproduce spawn", () => {
  const spawnName = "spawnSync";
  const script = "scripts/reports/reproduce-solana-month.py";
  const fetched = hitsIn(`fetch("${HOST}/api/v1/reports/2026-11.csv")`);
  assert.equal(fetched.length, 1);
  assert.equal(hitsIn(`${spawnName}("python3", ["${script}", "2026-11"]);`).length, 1);
  assert.equal(hitsIn(`${spawnName}("python3", ["${script}", "2026-11", "--from-dir", "x"]);`).length, 0);
  assert.equal(hitsIn(`new Request("${HOST}/api/v1/check")`).length, 0);
});
