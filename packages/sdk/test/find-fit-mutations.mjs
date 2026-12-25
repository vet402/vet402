#!/usr/bin/env node
/**
 * find-fit SDK mutation kills (one site at a time).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { run, RUN_TIMEOUT_MS } from "../test-mutations-runner.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const testFile = join(root, "test/find-fit.test.mjs");

const MUTATIONS = [
  {
    id: "call-check",
    file: "src/find-buy-candidates.ts",
    find: '  if (parsed.call !== "plain_get") return { status: "unavailable" };',
    replace: "  void parsed.call;",
    tests: ["find-fit #16 200 without call"],
  },
  {
    id: "max-usd-param",
    file: "src/find-buy-candidates.ts",
    find: '  params.set("max_usd", microsToMaxUsdDecimal(capMicros));',
    replace: '  params.set("max_usd", "9.99");',
    tests: ["find-fit find sends plain_get"],
  },
  {
    id: "quote-base-usdc",
    file: "src/find-and-buy.ts",
    find: "  return accept.network === BASE_PROFILE.network && accept.asset.toLowerCase() === BASE_PROFILE.asset.toLowerCase();",
    replace: "  return false;",
    tests: ["find-fit #14 quote skips non-Base USDC"],
  },
  {
    id: "third-candidate-cap",
    file: "src/find-buy-candidates.ts",
    find: "export const MAX_FIND_BUY_CANDIDATES = 3;",
    replace: "export const MAX_FIND_BUY_CANDIDATES = 2;",
    tests: ["find-fit #15 third candidate pays"],
  },
];

async function runTests(nameFilter) {
  const args = ["--test", `--test-name-pattern=${nameFilter}`, testFile];
  const { code, out, timedOut } = await run(process.execPath, args, { cwd: root, timeoutMs: RUN_TIMEOUT_MS });
  return { code, out, timedOut };
}

function read(path) {
  return readFileSync(join(root, path), "utf8");
}

function write(path, text) {
  writeFileSync(join(root, path), text, "utf8");
}

async function main() {
  const backups = new Map();
  const rows = [];
  for (const m of MUTATIONS) {
    const path = m.file;
    if (!backups.has(path)) backups.set(path, read(path));
    const src = read(path);
    if (!src.includes(m.find)) {
      rows.push({ id: m.id, kill: "STALE", detail: `find missing in ${path}` });
      continue;
    }
    write(path, src.replace(m.find, m.replace));
    await run("npm", ["run", "build"], { cwd: root, timeoutMs: 120_000 });
    let killed = true;
    for (const t of m.tests) {
      const r = await runTests(t);
      if (r.timedOut || r.code === 124) {
        rows.push({ id: m.id, kill: "TIMEOUT", detail: t });
        killed = false;
        break;
      }
      if (r.code === 0) {
        killed = false;
      }
    }
    rows.push({ id: m.id, kill: killed ? "KILL" : "SURVIVED", detail: m.tests.join(", ") });
    write(path, backups.get(path));
  }
  await run("npm", ["run", "build"], { cwd: root, timeoutMs: 120_000 });
  console.log("| mutation | result | tests |");
  console.log("|---|---|---|");
  for (const row of rows) {
    console.log(`| ${row.id} | ${row.kill} | ${row.detail} |`);
  }
  if (rows.some((r) => r.kill === "SURVIVED" || r.kill === "STALE")) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});