#!/usr/bin/env node
/**
 * pay-window 変異試験（5 本）。tests/pay-window.test.ts が落ちることを確かめる。
 *
 *   python3 /Users/takeshi/Takeshi_Automation/scripts/heavy_slot.py run -- node scripts/test-mutations-pay-window.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAYER = "src/lib/observatory/x402-payer.ts";
const XRPL = "src/lib/observatory/xrpl402-payer.ts";
const TEST = "tests/pay-window.test.ts";
const HISTORY = "src/lib/observatory/payer-balance-history.ts";
const SOURCES = [PAYER, XRPL, HISTORY];
const TSX = join(ROOT, "node_modules/.bin/tsx");
const TEST_TIMEOUT_MS = 120_000;

const MUTATIONS = [
  {
    id: "PW01",
    what: "上限を 600 秒に戻す（300 の頭打ちを外す）",
    rule: "売り手 100000 は validBefore が今+300",
    file: PAYER,
    find: "export const MAX_AUTHORIZATION_WINDOW_SECONDS = 300;",
    replace: "export const MAX_AUTHORIZATION_WINDOW_SECONDS = 600; /* MUTANT */",
  },
  {
    id: "PW02",
    what: "未指定のとき DEFAULT の代わりに MAX を使う",
    rule: "値が無いとき 120",
    file: PAYER,
    find: `  const requested = Number.isInteger(maxTimeoutSeconds)
    ? (maxTimeoutSeconds as number)
    : DEFAULT_AUTHORIZATION_WINDOW_SECONDS;`,
    replace: `  const requested = Number.isInteger(maxTimeoutSeconds)
    ? (maxTimeoutSeconds as number)
    : MAX_AUTHORIZATION_WINDOW_SECONDS; /* MUTANT */`,
  },
  {
    id: "PW03",
    what: "下限 60 秒を外す（30 がそのまま窓になる）",
    rule: "売り手 30 は 60",
    file: PAYER,
    find: "  return Math.floor(Math.min(Math.max(requested, MIN_AUTHORIZATION_WINDOW_SECONDS), MAX_AUTHORIZATION_WINDOW_SECONDS));",
    replace:
      "  return Math.floor(Math.min(requested, MAX_AUTHORIZATION_WINDOW_SECONDS)); /* MUTANT */",
  },
  {
    id: "PW04",
    what: "XRPL の ledger 計算だけ 120 秒頭打ちのままにする",
    rule: "XRPL 300 は 300 秒ぶんの ledger",
    file: XRPL,
    find: "  const window = authorizationWindowSeconds(maxTimeoutSeconds);",
    replace:
      "  const window = Math.min(authorizationWindowSeconds(maxTimeoutSeconds), 120); /* MUTANT cap 120 */",
  },
  {
    id: "PW05",
    what: "残高が戻るのを待つ長さを 120 秒に縮める",
    rule: "200 秒後に残高が戻ったら short と言わない",
    file: HISTORY,
    find: "const SHORT_AFTER_MS = 600_000;",
    replace: "const SHORT_AFTER_MS = 120_000; /* MUTANT */",
  },
];

function run(cmd, args, env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: ROOT,
      env: { ...process.env, ...env, DATABASE_URL: "", TEST_DATABASE_URL: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, TEST_TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      const failMatch = out.match(/# fail (\d+)/);
      const fail = failMatch ? Number(failMatch[1]) : code === 0 ? 0 : 1;
      const failed = [...out.matchAll(/✖[^\n]*/g)].map((m) => m[0]);
      resolve({ code: code ?? 1, fail, failed, out });
    });
  });
}

async function unitTests() {
  return run(TSX, ["--test", "--test-concurrency=2", TEST], {});
}

async function countMutantMarkers() {
  let n = 0;
  for (const f of SOURCES) n += (await readFile(join(ROOT, f), "utf8")).split("MUTANT").length - 1;
  return n;
}

const t0 = Date.now();
if ((await countMutantMarkers()) !== 0) {
  console.error("src に MUTANT が残っている。git diff src を確認。");
  process.exit(2);
}

const baseline = await unitTests();
if (baseline.code !== 0) {
  console.error("baseline が緑でない — mutate しない");
  console.error(baseline.out);
  process.exit(2);
}
console.log("baseline: green\n");

const rows = [];
for (const m of MUTATIONS) {
  const path = join(ROOT, m.file);
  const original = await readFile(path, "utf8");
  const n = original.split(m.find).length - 1;
  if (n !== 1) {
    rows.push({ ...m, verdict: "STALE", fail: "-", note: `anchor count ${n}` });
    continue;
  }
  await writeFile(path, original.replace(m.find, m.replace));
  let result;
  try {
    result = await unitTests();
  } finally {
    await writeFile(path, original);
  }
  rows.push({
    ...m,
    verdict: result.code !== 0 ? "KILLED" : "SURVIVED",
    fail: result.fail,
    failed: result.failed,
  });
}

if ((await countMutantMarkers()) !== 0) {
  console.error("復元後に MUTANT が残っている");
  process.exit(2);
}

for (const r of rows) {
  console.log(`${r.id} ${r.verdict} fail=${r.fail} — ${r.what}`);
  if (r.verdict === "KILLED" && r.failed?.length) console.log(`  ${r.failed[0]}`);
}
const survived = rows.filter((r) => r.verdict === "SURVIVED" || r.verdict === "STALE").length;
console.log(`\n${rows.length - survived} KILLED / ${survived} SURVIVED+STALE (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
process.exit(survived ? 1 : 0);