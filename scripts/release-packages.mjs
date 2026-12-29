#!/usr/bin/env node
// ============================================================
// Vouch — publish the SDK, the MCP server, the middleware and the vet402 package to npm.
//
// WHY THIS SCRIPT EXISTS. The two packages were finished and never published:
// both carried `"private": true`, so `npm publish` refused, and the obvious
// fix (delete that line) does not work either — the `@vouch` scope is owned by
// someone else on npm, as are `vouch`, `vouch-sdk` and `agent-trust-sdk`.
// The repo now uses `@vouchscore`, which was verified free.
//
// The publish itself is a human action (it needs an npm login this process
// must never handle, and it is irreversible for 72 hours), so this script does
// everything up to that point and then asks. It:
//   1. refuses to run on a dirty tree — a published tarball must correspond to
//      a commit somebody can check out;
//   2. builds each package from source;
//   3. runs each package's tests;
//   4. shows `npm publish --dry-run` for each, i.e. the exact file list;
//   5. asks for a typed confirmation before publishing anything.
//
// Usage:
//   npm login          # once, in this terminal
//   npm run release:packages
//   npm run release:packages -- --dry-run   # stop after step 4
// ============================================================
import { execFileSync, execSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { readFileSync } from "node:fs";
import { stdin, stdout } from "node:process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// @vet402/mcp-server depends on vet402, and `vet402 setup` starts a fixed version of @vet402/mcp-server. So vet402 goes out
// first under the tag `next`, and gets the tag `latest` at the end, when npm has both.
const PACKAGES = ["packages/sdk", "packages/middleware", "packages/vet402", "packages/mcp-server"];
const DRY_RUN_ONLY = process.argv.includes("--dry-run");

const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit", env: process.env });

const capture = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", env: process.env });

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

// ---- 1. clean tree ---------------------------------------------------------
const dirty = execSync("git status --porcelain", { cwd: ROOT, encoding: "utf8" }).trim();
if (dirty) {
  fail(
    "the working tree has uncommitted changes. Commit or stash first — a published\n" +
      "  version has to match a commit, or nobody can tell what they installed.\n\n" +
      dirty,
  );
}

// ---- 2. who are we publishing as? -----------------------------------------
let whoami = "";
try {
  whoami = capture("npm", ["whoami"], ROOT).trim();
} catch {
  fail("not logged in to npm. Run `npm login` in this terminal first.");
}

// 2026-11-08: vet402 (one package for both sides) is published under its own unscoped name, which
// the owner claimed on npm. Every other package stays under the scope.
const UNSCOPED_OK = new Set(["vet402"]);

const LINKED_DEP_RE = /^(file:|link:|workspace:)/;

function assertPublishableDeps(pkgPath, pkg) {
  for (const section of ["dependencies", "peerDependencies"]) {
    const block = pkg[section];
    if (!block || typeof block !== "object") continue;
    for (const [name, spec] of Object.entries(block)) {
      if (typeof spec === "string" && LINKED_DEP_RE.test(spec.trim())) {
        fail(`${pkgPath} ${section}["${name}"] uses a linked spec (${spec}) — use a published semver before release`);
      }
    }
  }
}

const manifests = PACKAGES.map((dir) => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, dir, "package.json"), "utf8"));
  assertPublishableDeps(dir, pkg);
  if (pkg.private) fail(`${dir} still has "private": true`);
  if (!pkg.name.startsWith("@") && !UNSCOPED_OK.has(pkg.name)) fail(`${dir} has an unscoped name (${pkg.name})`);
  if (pkg.publishConfig?.access !== "public") {
    fail(`${dir} is missing publishConfig.access = "public" (a scoped package defaults to private)`);
  }
  return { dir, pkg };
});

/** The next package can depend on this one, and npm shows a new version after a delay. */
async function untilOnNpm(spec) {
  for (let i = 0; i < 60; i++) {
    try {
      if (capture("npm", ["view", spec, "version", "--prefer-online"], ROOT).trim() !== "") return;
    } catch {
      // Not there yet.
    }
    await new Promise((done) => setTimeout(done, 5_000));
  }
  fail(`${spec} was published and npm does not show it after 5 minutes. Check it, then publish the rest by hand in the same order.`);
}

const scope = manifests[0].pkg.name.split("/")[0];
console.log(`\nnpm user : ${whoami}`);
console.log(`scope    : ${scope}`);
for (const { pkg } of manifests) console.log(`package  : ${pkg.name}@${pkg.version}`);

// ---- 3. build + test -------------------------------------------------------
for (const { dir } of manifests) {
  console.log(`\n── building ${dir} ──`);
  run("npm", ["install", "--no-audit", "--no-fund"], path.join(ROOT, dir));
  run("npm", ["run", "build"], path.join(ROOT, dir));
}

console.log("\n── SDK tests ──");
run("npm", ["test"], path.join(ROOT, "packages/sdk"));

console.log("\n── middleware tests ──");
run("npm", ["test"], path.join(ROOT, "packages/middleware"));

// 2026-08-22: mcp-server は公開 npm バイナリなのにテストが無く、
// ここでも回されていなかった。テストを入れたので出荷前の関門に加える。
console.log("\n── mcp-server tests ──");
run("npm", ["test"], path.join(ROOT, "packages/mcp-server"));

// 2026-11-08: vet402 re-exports @vet402/sdk and @vet402/middleware from npm. When either is bumped in the
// same release, publish it first and run `npm install` in packages/vet402 again before this step.
console.log("\n── vet402 tests ──");
run("npm", ["test"], path.join(ROOT, "packages/vet402"));

// ---- 4. dry run ------------------------------------------------------------
for (const { dir } of manifests) {
  console.log(`\n── npm publish --dry-run: ${dir} ──`);
  // Without scripts: packages/vet402/scripts/check-release.mjs looks at npm, where the first packages are not yet.
  run("npm", ["publish", "--dry-run", "--ignore-scripts", "--access", "public"], path.join(ROOT, dir));
}

if (DRY_RUN_ONLY) {
  console.log("\n--dry-run given: stopping before publish.\n");
  process.exit(0);
}

// ---- 5. confirm ------------------------------------------------------------
console.log(
  "\nAbout to publish the packages above to the public npm registry.\n" +
    "This is irreversible: a published version can be deprecated but not replaced,\n" +
    "and unpublishing is only allowed within 72 hours.\n",
);
const rl = createInterface({ input: stdin, output: stdout });
const answer = (await rl.question(`Type "publish" to continue: `)).trim();
rl.close();

if (answer !== "publish") {
  console.log("\nAborted. Nothing was published.\n");
  process.exit(0);
}

for (const { dir, pkg } of manifests) {
  console.log(`\n── publishing ${pkg.name}@${pkg.version} ──`);
  // The release needs prepublishOnly (check-release.mjs) and prepack (npm-shrinkwrap.json). The .npmrc at the root turns
  // scripts off, and `npm run` hands that down.
  run("npm", ["publish", "--ignore-scripts=false", "--access", "public", ...(pkg.name === "vet402" ? ["--tag", "next"] : [])], path.join(ROOT, dir));
  await untilOnNpm(`${pkg.name}@${pkg.version}`);
}

const vet402 = manifests.find(({ pkg }) => pkg.name === "vet402");
run("node", ["scripts/check-release.mjs", "--latest"], path.join(ROOT, vet402.dir));
run("npm", ["dist-tag", "add", `vet402@${vet402.pkg.version}`, "latest"], ROOT);

console.log(
  `\n✓ published.\n\n  npm view ${manifests[0].pkg.name}\n  npx vet402\n\n` +
    "Next: the ecosystem lists (awesome-agentic-commerce, awesome-x402,\n" +
    "awesome-x402-servers, awesome-erc8004) — those PRs are outbound and need\n" +
    "approval before they are opened.\n",
);
