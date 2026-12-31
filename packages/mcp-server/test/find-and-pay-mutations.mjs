import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
/**
 * Mutation checks for find_and_pay MCP tool layer (s3-mcp-d). Run via heavy_slot:
 * python3 .../heavy_slot.py run -- node --test-concurrency=1 test/find-and-pay-mutations.mjs
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(ROOT, "src/find-and-pay-tool.ts");
const TEST_FILES = [
  join(ROOT, "test/find-and-pay-tool.test.mjs"),
  join(ROOT, "test/find-and-pay-stdio.test.mjs"),
];
const TIMEOUT_MS = 120_000;
const OUT_DIR = testMkdtemp("fap-mut-out-");

const mutations = [
  {
    name: "buy_without_ledger_gate",
    apply: (s) =>
      s.replace(
        `  const ledger = deps.spendSetup.ledger as SpendLedger | undefined;
  if (ledger === undefined) {
    return refused(
      mode,
      maxUsd,
      ["spend_ledger_unreadable"],
      "Not paid. This tool does not sign a buy when the spend ledger is not available on this server.",
      "stop_or_ask_human",
    );
  }`,
        "  const ledger = deps.spendSetup.ledger as SpendLedger | undefined;",
      ),
    expectFail: /C buy with a spend directory but no ledger object/,
  },
  {
    name: "session_spend_dummy_container",
    apply: (s) =>
      s.replace(
        "const sessionSpend = mcpSessionSpendBridge(deps.env.VOUCH_SESSION_MAX_USD);",
        "const sessionSpend = { tryReserve: () => true, release: () => {} };",
      ),
    expectFail: /session micros: 19\.99|L session: safe_pay then find_and_pay/,
  },
  {
    name: "quote_mode_calls_buy_instead",
    apply: (s) =>
      s.replace(
        "const result = await quoteFindAndBuy(source, baseOpts).finally(",
        "const result = await (buyFindAndBuy!(source, { ...baseOpts, spendLedger: deps.spendSetup.ledger as import(\"@vet402/sdk\").SpendLedger }) as unknown as Promise<SdkQuoteResult>).finally(",
      ),
    expectFail: /#4 mode=quote signs 0|§10 D stdio quote/,
  },
  {
    name: "max_usd_not_clamped_by_env",
    apply: (s) => s.replace("const maxUsd = ceiling.effective;", "const maxUsd = input.maxUsd ?? ceiling.effective;"),
    expectFail: /#10 max_usd above env|§7 #10 stdio max_usd clamped/,
  },
  {
    name: "base_opts_allow_warn_true",
    apply: (s) =>
      s.replace(
        "checkTimeoutMs: READ_LIMIT_MS,\n  };",
        "checkTimeoutMs: READ_LIMIT_MS,\n    allowWarn: true,\n  };",
      ),
    expectFail: /WARN buyer: buy signs 0|stdio WARN seller buy/,
  },
];

function runTests(label) {
  const outPath = join(OUT_DIR, `${label}.txt`);
  let status = 0;
  const chunks = [];
  for (const testFile of TEST_FILES) {
    const out = spawnSync(
      process.execPath,
      ["--test", "--test-concurrency=1", "--test-force-exit", `--test-timeout=${TIMEOUT_MS}`, testFile],
      {
        cwd: ROOT,
        encoding: "utf8",
        timeout: TIMEOUT_MS + 30_000,
        env: {
          ...process.env,
          DATABASE_URL: undefined,
          VET402_PAYMENT_JOURNAL: "off",
        },
      },
    );
    chunks.push(out.stdout, out.stderr);
    if (out.status !== 0) status = out.status ?? 1;
  }
  const text = `${chunks.join("\n")}\nexit=${status}\n`;
  writeFileSync(outPath, text);
  return { status, text, outPath };
}

spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "ignore" });
const baseline = runTests("baseline");
if (baseline.status !== 0) {
  console.error(`baseline not green (${baseline.outPath})`);
  process.exit(1);
}

let failed = 0;
const original = readFileSync(TARGET, "utf8");
process.on("exit", () => writeFileSync(TARGET, original));
for (const m of mutations) {
  const mutated = m.apply(original);
  if (mutated === original) {
    console.log(`SKIP ${m.name} (pattern missed)`);
    failed += 1;
    continue;
  }
  writeFileSync(TARGET, mutated);
  let build = spawnSync("npm", ["run", "build"], { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
  if (build.status !== 0) {
    console.log(`SKIP ${m.name} (build failed)`);
    writeFileSync(TARGET, original);
    spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "ignore" });
    failed += 1;
    continue;
  }
  const run = runTests(m.name);
  writeFileSync(TARGET, original);
  build = spawnSync("npm", ["run", "build"], { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
  if (build.status !== 0) {
    console.error(`restore build failed after ${m.name}`);
    failed += 1;
  }
  const killed = m.expectFail.test(run.text) && run.status !== 0;
  const failLine = run.text
    .split("\n")
    .find((line) => line.includes("✖") || line.includes("fail"));
  console.log(`${killed ? "KILL" : "SURVIVED"} ${m.name}${failLine ? ` — ${failLine.trim()}` : ""}`);
  if (!killed) failed += 1;
}
writeFileSync(TARGET, original);
spawnSync("npm", ["run", "build"], { cwd: ROOT, stdio: "ignore" });
try {
  rmSync(OUT_DIR, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(failed > 0 ? 1 : 0);