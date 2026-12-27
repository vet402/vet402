#!/usr/bin/env node
/**
 * quote-key design mutations Q1–Q3 (one at a time, foreground).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sdkRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const mcpRoot = join(sdkRoot, "..", "mcp-server");
const TIMEOUT_MS = 120_000;
const PATTERN = "quote-key";

const TESTS = [
  join(sdkRoot, "test/vet402-resource-check.test.mjs"),
  join(sdkRoot, "test/find-and-buy.test.mjs"),
  join(mcpRoot, "test/find-and-pay-tool.test.mjs"),
];

const MUTATIONS = [
  {
    id: "Q1",
    file: join(sdkRoot, "src/find-and-buy.ts"),
    find: `  const check = await checkVet402Resource(url, {
    fetch: fetchFn,
    apiBase,
    method: "GET",
    ...(apiKey === undefined ? {} : { apiKey }),
  });`,
    replace: `  const check = await checkVet402Resource(url, {
    fetch: fetchFn,
    apiBase,
    method: "GET",
  });`,
  },
  {
    id: "Q2",
    file: join(sdkRoot, "src/find-and-buy.ts"),
    find: `  if (check.reasonCode === "keyless_daily_limit" || check.reasonCode === "rate_limited") {
    return check.reasonCode;
  }`,
    replace: "",
  },
  {
    id: "Q3",
    file: join(sdkRoot, "src/find-and-buy.ts"),
    find: `  const jobKey = await findBuyJobKeySha256(payer, source);
  const fetchFn = options.fetch ?? globalThis.fetch;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\\/$/, "");
  const quoteApiKey =`,
    replace: `  const jobKey = await findBuyJobKeySha256(payer, source);
  const baseFetchFn = options.fetch ?? globalThis.fetch;
  const quoteApiKeyEarly =
    options.apiKey !== undefined && typeof options.apiKey === "string" && options.apiKey.trim() !== ""
      ? options.apiKey.trim()
      : undefined;
  const fetchFn = quoteApiKeyEarly
    ? (async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("authorization", \`Bearer \${quoteApiKeyEarly}\`);
        return baseFetchFn(input, { ...init, headers });
      })
    : baseFetchFn;
  const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\\/$/, "");
  const quoteApiKey =`,
  },
];

function runBuild(cwd) {
  return spawnSync("npm", ["run", "build"], { cwd, encoding: "utf8", timeout: TIMEOUT_MS }).status ?? 1;
}

function runNamedTests(testFile) {
  const cwd = testFile.includes("/mcp-server/") ? mcpRoot : sdkRoot;
  return (
    spawnSync(
      process.execPath,
      [
        "--test",
        "--test-concurrency=1",
        `--test-name-pattern=${PATTERN}`,
        `--test-timeout=${TIMEOUT_MS}`,
        testFile,
      ],
      {
        cwd,
        encoding: "utf8",
        timeout: TIMEOUT_MS + 15_000,
        env: { ...process.env, DATABASE_URL: undefined, VET402_PAYMENT_JOURNAL: "off" },
      },
    ).status ?? 1
  );
}

function allQuoteKeyTestsPass() {
  return TESTS.every((f) => runNamedTests(f) === 0);
}

function main() {
  if (runBuild(sdkRoot) !== 0 || runBuild(mcpRoot) !== 0) {
    console.error("baseline build failed");
    process.exit(1);
  }
  if (!allQuoteKeyTestsPass()) {
    console.error("baseline quote-key tests not green");
    process.exit(1);
  }

  const backups = new Map();
  let failed = 0;
  for (const m of MUTATIONS) {
    const src = readFileSync(m.file, "utf8");
    if (!backups.has(m.file)) backups.set(m.file, src);
    if (!src.includes(m.find)) {
      console.log(`STALE ${m.id}`);
      failed += 1;
      continue;
    }
    writeFileSync(m.file, src.replace(m.find, m.replace));
    runBuild(sdkRoot);
    runBuild(mcpRoot);
    const green = allQuoteKeyTestsPass();
    console.log(`${m.id}: ${green ? "SURVIVED" : "KILL"}`);
    if (green) failed += 1;
    writeFileSync(m.file, backups.get(m.file));
    runBuild(sdkRoot);
    runBuild(mcpRoot);
  }
  process.exit(failed > 0 ? 1 : 0);
}

main();