// TS 7 native tsc + TS 6 compiler API for eslint — lockfile, CI, and Vercel install path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const LOCK = readFileSync(join(ROOT, "package-lock.json"), "utf8");
const CI = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
const ROOT_PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const VERCEL = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));

test("lockfile lists @typescript/typescript-linux-x64 with a resolved tarball", () => {
  assert.match(LOCK, /"node_modules\/@typescript\/typescript-linux-x64":/);
  assert.match(
    LOCK,
    /"resolved": "https:\/\/registry\.npmjs\.org\/@typescript\/typescript-linux-x64\/-\/typescript-linux-x64-[\d.]+\.tgz"/,
  );
  assert.match(LOCK, /"@typescript\/typescript-linux-x64": "7\./);
});

test("lockfile wires @typescript/native optionalDependencies to linux-x64", () => {
  const block = LOCK.slice(LOCK.indexOf('"node_modules/@typescript/native"'));
  assert.match(block, /"optionalDependencies":/);
  assert.match(block, /"@typescript\/typescript-linux-x64": "7\./);
});

test("GitHub Actions ci runs npm ci and typecheck on ubuntu-latest", () => {
  assert.match(CI, /runs-on: ubuntu-latest/);
  assert.match(CI, /run: npm ci/);
  assert.match(CI, /run: npm run typecheck/);
  assert.match(CI, /run: npm run build/);
  assert.match(CI, /SKIP_CHAIN_READS: "1"/);
  assert.match(CI, /NPM_CONFIG_IGNORE_SCRIPTS: "true"/);
});

test("Vercel uses default install (no installCommand) and next build at the root", () => {
  assert.equal(VERCEL.installCommand, undefined);
  assert.equal(ROOT_PKG.scripts.build, "next build");
});

test("root devDependencies use official npm aliases for TS 7 CLI and TS 6 API", () => {
  const dev = ROOT_PKG.devDependencies;
  assert.equal(dev["@typescript/native"], "npm:typescript@^7");
  assert.equal(dev.typescript, "npm:@typescript/typescript6@^6.0.2");
});

test("toolchain doc describes the dual-compiler layout", () => {
  const doc = readFileSync(join(ROOT, "docs/dev/typescript-toolchain.md"), "utf8");
  assert.match(doc, /@typescript\/native/);
  assert.match(doc, /@typescript\/typescript6/);
  assert.match(doc, /typecheck/);
});

test("after install, native tsc responds on this platform", () => {
  const tsc = join(ROOT, "node_modules/.bin/tsc");
  assert.ok(existsSync(tsc), "node_modules/.bin/tsc must exist after npm ci");
  const version = execFileSync(tsc, ["--version"], { encoding: "utf8" }).trim();
  assert.match(version, /^Version 7\./);
});

test("on linux CI hosts, the linux-x64 native package is installed", () => {
  if (process.platform !== "linux") return;
  const pkg = join(ROOT, "node_modules/@typescript/typescript-linux-x64/package.json");
  assert.ok(existsSync(pkg), "linux runner must have @typescript/typescript-linux-x64 after npm ci");
});

test("@vet402/ai-sdk dist pairs runtime js with declarations (no d.ts-only entrypoints)", () => {
  const dist = join(ROOT, "packages/ai-sdk/dist");
  for (const stem of ["index", "pay-tool-core", "vet402PayTool"]) {
    assert.ok(existsSync(join(dist, `${stem}.js`)), `${stem}.js`);
    assert.ok(existsSync(join(dist, `${stem}.d.ts`)), `${stem}.d.ts`);
  }
});