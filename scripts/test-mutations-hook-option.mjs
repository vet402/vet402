#!/usr/bin/env node
/**
 * hook-option 変異試験（6 つ）。before-payment の行の選び方を 1 か所ずつ壊し、試験が落ちることを確かめる。
 *
 *   node scripts/test-mutations-hook-option.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = "packages/sdk/src/before-payment.ts";
const TEST_FILE = "test/before-payment.test.mjs";
const SDK_ROOT = join(ROOT, "packages/sdk");
const RUN_TIMEOUT_MS = 300_000;

const MUTATIONS = [
  {
    id: "H01",
    what: "選んだ物を payTo だけで結ぶ",
    find: "accepts.filter((row) => rowMatchesSelected(row, selected))",
    replace: "accepts.filter((row) => /* MUTANT */ rowMatchesSelected(row, { payTo: selected.payTo }))",
  },
  {
    id: "H02",
    what: "network を比べない",
    find: 'if (typeof want.network === "string" && want.network.trim() !== "") {',
    replace: 'if (/* MUTANT */ false && typeof want.network === "string" && want.network.trim() !== "") {',
  },
  {
    id: "H03",
    what: "asset を比べない",
    find: 'if (typeof want.asset === "string" && (',
    replace: 'if (/* MUTANT */ false && typeof want.asset === "string" && (',
  },
  {
    id: "H04",
    what: "amount を比べない",
    find: "return amount === null || amountOf(row) === amount;",
    replace: "return /* MUTANT */ true || amount === null;",
  },
  {
    id: "H05",
    what: "行が無い時に selected_option_not_checked で止めず通す",
    find: 'return decided ? { abort: true',
    replace: 'return /* MUTANT */ false && decided ? { abort: true',
  },
  {
    id: "H06",
    what: "Solana の payTo も EVM と同じく大文字小文字を無視する",
    find: `function addressEqual(a: string, b: string): boolean {
  if (evmHex(a) && evmHex(b)) return sameAddress(a, b);
  return a === b;
}`,
    replace: `function addressEqual(a: string, b: string): boolean {
  if (evmHex(a) && evmHex(b)) return sameAddress(a, b);
  return /* MUTANT */ a.toLowerCase() === b.toLowerCase();
}`,
  },
  {
    id: "H07",
    what: "短い名前の network を正規形に直さない",
    find: "return normalizeAccept({ scheme: \"\", asset: \"\", amount: \"\", payTo: \"\", network })?.network ?? network;",
    replace: "return /* MUTANT */ network;",
  },
];

function run(cmd, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const pid = child.pid;
    let timedOut = false;
    let settled = false;
    const killTree = () => {
      if (pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    };
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(timedOut ? 124 : code ?? 1);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, RUN_TIMEOUT_MS);
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(1));
  });
}

async function main() {
  const orig = await readFile(join(ROOT, TARGET), "utf8");
  let failed = 0;

  const green = await run("npm", ["run", "build"], SDK_ROOT);
  const baseline = await run("node", ["--test", "--test-concurrency=2", TEST_FILE], SDK_ROOT);
  if (green !== 0 || baseline !== 0) {
    console.error("baseline not green: build", green, "test", baseline);
    process.exit(1);
  }

  for (const mut of MUTATIONS) {
    if (!orig.includes(mut.find)) {
      console.error(`SKIP ${mut.id}: find string missing`);
      failed += 1;
      continue;
    }
    const broken = orig.replace(mut.find, mut.replace);
    await writeFile(join(ROOT, TARGET), broken, "utf8");
    try {
      const buildCode = await run("npm", ["run", "build"], SDK_ROOT);
      const testCode =
        buildCode === 0 ? await run("node", ["--test", "--test-concurrency=2", TEST_FILE], SDK_ROOT) : 1;
      const survived = buildCode === 0 && testCode === 0;
      console.log(`${survived ? "SURVIVED" : "KILLED"} ${mut.id}: ${mut.what}`);
      if (survived) failed += 1;
    } finally {
      await writeFile(join(ROOT, TARGET), orig, "utf8");
    }
  }

  const after = await readFile(join(ROOT, TARGET), "utf8");
  if (after.includes("MUTANT")) {
    console.error("MUTANT marker left in source after restore");
    failed += 1;
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});