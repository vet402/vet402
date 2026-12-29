#!/usr/bin/env node
/**
 * paid-check-list 設計の変異（4本）。
 *
 *   env -u DATABASE_URL timeout 600 node scripts/test-mutations-paid-check-list.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_CMD = ["npx", "tsx", "--test", "--test-concurrency=1", "tests/paid-check-list.test.ts"];
const RUN_TIMEOUT_MS = 600_000;

const MUTATIONS = [
  {
    id: "PCL01",
    what: "deps を片方の経路だけに渡す（名簿なし mcpDeps のみ）",
    file: "src/lib/paid-check/handler.ts",
    find: "  return { ...mcpDeps(), manualListSession };",
    replace: "  /* MUTANT */ return mcpDeps();",
  },
  {
    id: "PCL02",
    what: "名簿が読めない時に 503 を返さない",
    file: "src/lib/paid-check/base-core.ts",
    find: "  if (listBlock) return listBlock;",
    replace: "  /* MUTANT */ if (false) return listBlock;",
    replaceAll: true,
  },
  {
    id: "PCL03",
    what: "拒んだ鍵を 401 にする",
    file: "src/lib/paid-check/handler.ts",
    find: `  const check = deps.handleCheck ?? handleCheck;
  const checkDeps: CheckSellerDeps = await paidCheckCheckDeps(request, deps.checkSellerDeps); // mcpDeps() spread in paidCheckCheckDeps
`,
    replace: `  const check = deps.handleCheck ?? handleCheck;
  const attemptProbe = await resolveApiKeyAttempt(request);
  if (attemptProbe.kind === "rejected") {
    return NextResponse.json({ error: "invalid_api_key" }, { status: 401, headers: exposeHeaders({}) });
  }
  const checkDeps: CheckSellerDeps = await paidCheckCheckDeps(request, deps.checkSellerDeps); // mcpDeps() spread in paidCheckCheckDeps
`,
  },
  {
    id: "PCL04",
    what: "再送時に sellerDeps を外して名簿を当てない",
    file: "src/lib/paid-check/base-core.ts",
    find: "  const sellerDeps = c.deps.sellerDeps ?? mcpDeps();",
    replace: "  /* MUTANT */ const sellerDeps = mcpDeps();",
  },
];

async function read(p) {
  return readFile(join(ROOT, p), "utf8");
}

async function runTests(expectFail) {
  return new Promise((resolve, reject) => {
    const child = spawn(TEST_CMD[0], TEST_CMD.slice(1), {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: undefined },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("timeout"));
    }, RUN_TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, ok: expectFail ? code !== 0 : code === 0 });
    });
  });
}

async function apply(m) {
  const path = join(ROOT, m.file);
  let text = await read(m.file);
  if (!text.includes(m.find)) throw new Error(`${m.id}: find missing`);
  text = m.replaceAll ? text.split(m.find).join(m.replace) : text.replace(m.find, m.replace);
  await writeFile(path, text);
}

async function revert(m, original) {
  await writeFile(join(ROOT, m.file), original);
}

async function main() {
  const backups = new Map();
  for (const m of MUTATIONS) {
    backups.set(m.file, await read(m.file));
  }
  const baseline = await runTests(false);
  if (!baseline.ok) {
    console.error("baseline failed:\n", baseline.out);
    process.exit(1);
  }
  console.log("baseline ok");
  for (const m of MUTATIONS) {
    await apply(m);
    try {
      const r = await runTests(true);
      console.log(`${m.id} ${m.what}: mutant exit ${r.code} ${r.ok ? "ok" : "FAIL"}`);
      if (!r.ok) process.exitCode = 1;
    } finally {
      await revert(m, backups.get(m.file));
    }
    if (process.exitCode) process.exit(process.exitCode);
  }
  console.log("all mutations killed tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});