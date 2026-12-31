#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { run, RUN_TIMEOUT_MS } from "../test-mutations-runner.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const testFile = join(root, "test/roles-config.test.mjs");

const MUTATIONS = [
  {
    id: "sum-cap-skip",
    file: "src/roles-config.ts",
    find: "    sum += r.maxPerDayAtomic;\n    if (sum > machineMaxPerDayAtomic) return null;",
    replace: "    sum += r.maxPerDayAtomic;",
    tests: ["machine cap sum within one atomic unit"],
  },
  {
    id: "stop-invalid-ok",
    file: "src/roles-config.ts",
    find: "  if (!state.stopFileReadable || !state.stopFileValid) return \"roles_stopped\";",
    replace: "  void state;",
    tests: ["stop file invalid means stopped"],
  },
  {
    id: "host-allow-skip",
    file: "src/roles-config.ts",
    find: '  if (!r.allowHosts.includes(hostNorm)) return "host_not_allowed";',
    replace: "  void hostNorm;",
    tests: ["host and daily caps"],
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

let failed = 0;
for (const m of MUTATIONS) {
  const orig = read(m.file);
  const next = orig.replace(m.find, m.replace);
  if (next === orig) {
    console.error(`mutation ${m.id}: pattern not found`);
    failed++;
    continue;
  }
  write(m.file, next);
  const build = await run("npm", ["run", "build"], { cwd: root, timeoutMs: 120_000 });
  if (build.code !== 0) {
    console.error(`mutation ${m.id}: build failed`);
    write(m.file, orig);
    failed++;
    continue;
  }
  let killed = true;
  for (const name of m.tests) {
    const { code, timedOut } = await runTests(name);
    if (timedOut) {
      console.error(`mutation ${m.id}: timeout`);
      killed = false;
      break;
    }
    if (code === 0) {
      console.error(`mutation ${m.id}: test still passed for ${name}`);
      killed = false;
    }
  }
  write(m.file, orig);
  console.log(`mutation ${m.id}: ${killed ? "killed" : "SURVIVED"}`);
  if (!killed) failed++;
}
process.exit(failed > 0 ? 1 : 0);