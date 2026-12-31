#!/usr/bin/env node
/**
 * role-decision mutation kills (one site at a time, foreground).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { run, RUN_TIMEOUT_MS } from "../test-mutations-runner.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const testFile = join(root, "test/role-decision.test.mjs");

const MUTATIONS = [
  {
    id: "extra-number-skip",
    file: "src/role-decision.ts",
    find: "      return false;",
    replace: "      return true;",
    tests: ["extra written number outside holes"],
    which: 0,
  },
  {
    id: "host-allow-skip",
    file: "src/role-decision.ts",
    find: '    if (!allowed.includes(hostRes.host)) {\n      pushUnique(reasons, "host_not_allowed");\n    }',
    replace: "    void allowed;",
    tests: ["host must be on role allow list"],
  },
  {
    id: "pointer-in-text",
    file: "src/role-decision.ts",
    find: '        if (!pointerAppearsExact(reason.text, p)) {\n          pushUnique(reasons, `pointer_not_in_text:reasons[${i}].${name}`);\n        }',
    replace: "        void p;",
    tests: ["pointer substring /price vs /price_atomic fails"],
  },
  {
    id: "project-public-fields",
    file: "src/role-decision.ts",
    find: '    pathname: input.pathname.split("?")[0].split("#")[0],',
    replace: '    pathname: input.pathname + "?k=secret",',
    tests: ["output omits text pay_to query"],
  },
  {
    id: "source-map-trust",
    file: "src/role-decision.ts",
    find: `    if (sha256Bytes(s.bytes) !== s.sha256) continue;
    if (map.has(s.sha256)) continue;`,
    replace: `    if (false) continue;
    if (false) continue;`,
    tests: ["honest source wins over same-sha256 lie bytes"],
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

function applyExtraNumberMutation(src) {
  const needle = `function validateNoExtraNumbers(
  text: string,
  names: readonly string[],
  pointers: readonly string[],
): boolean {
  for (const gap of gapTexts(text, names)) {
    if (extractSurfaceNumbers(stripExactPointers(gap, pointers)).length > 0) return false;
  }
  return true;
}`;
  const broken = needle.replace("return false;", "return true;");
  if (!src.includes(needle)) return null;
  return src.replace(needle, broken);
}

async function main() {
  const backups = new Map();
  const rows = [];
  for (const m of MUTATIONS) {
    const path = m.file;
    if (!backups.has(path)) backups.set(path, read(path));
    let next = read(path);
    if (m.id === "extra-number-skip") {
      const patched = applyExtraNumberMutation(next);
      if (patched === null) {
        rows.push({ id: m.id, kill: "STALE", detail: "validateNoExtraNumbers block missing" });
        continue;
      }
      next = patched;
    } else {
      if (!next.includes(m.find)) {
        rows.push({ id: m.id, kill: "STALE", detail: `find missing in ${path}` });
        continue;
      }
      next = next.replace(m.find, m.replace);
    }
    write(path, next);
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