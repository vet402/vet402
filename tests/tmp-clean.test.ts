// mkdtemp を使う試験ファイルは、終了時に消す仕組み（追跡ヘルパーか rmSync/rm）を通す。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

/** mkdtemp 試験で消し方を共通化できない物だけ（空のまま） */
const EXCEPTIONS = new Set<string>([]);

const EXCLUDE = [
  /^tests\/_vet402-tmp\.ts$/,
  /^tests\/tmp-clean\.test\.ts$/,
  /\/mkdtemp-track\.mjs$/,
  /\/mkdtemp-track-child\.mjs$/,
];

const CLEANUP_SIGNAL = [
  /from\s+["'][^"']*mkdtemp-track(?:-child)?\.mjs["']/,
  /from\s+["'][^"']*_vet402-tmp["']/,
  /\bvet402TmpDir\s*\(/,
  /\btrackedMkdtempSync\s*\(/,
  /\btestMkdtemp\s*\(/,
  /\btrackMkdtemp\s*\(/,
  /\btrackMkdtempChild\s*\(/,
  /\brmSync\s*\([^)]*recursive/,
  /\b__tmpRm\s*\([^)]*recursive/,
  /\b__tmp\s*\(\s*mkdtemp/,
  /\btmpDirs\.push/,
  /\b__tmpDirs\.push/,
  /\bt\.after\s*\(\s*\(\)\s*=>\s*[^)]*rmSync/,
  /\bafter\s*\(\s*\(\)\s*=>\s*[^)]*rmSync/,
  /cleanup:\s*\(\)\s*=>\s*rmSync/,
];

function listMkdtempTestFiles(): string[] {
  const out = execFileSync("git", ["grep", "-l", "mkdtemp", "--", "tests", "packages"], { encoding: "utf8" }).trim();
  if (!out) return [];
  return out
    .split("\n")
    .filter((f) => /^(tests\/|packages\/[^/]+\/test\/)/.test(f))
    .filter((f) => !f.includes("/src/") && !f.includes("/dist/"))
    .filter((f) => !EXCLUDE.some((re) => re.test(f)));
}

test("mkdtemp を使う試験は終了時に消す（例外一覧は空）", () => {
  assert.equal(EXCEPTIONS.size, 0);
  const missing: string[] = [];
  for (const file of listMkdtempTestFiles()) {
    if (EXCEPTIONS.has(file)) continue;
    const src = readFileSync(file, "utf8");
    if (!/\bmkdtemp(Sync)?\s*\(/.test(src)) continue;
    if (!CLEANUP_SIGNAL.some((re) => re.test(src))) missing.push(file);
  }
  assert.deepEqual(missing, [], `add cleanup or mkdtemp-track:\n${missing.join("\n")}`);
});