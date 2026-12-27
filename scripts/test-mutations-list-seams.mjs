#!/usr/bin/env node
/**
 * list-seams 変異（5件）。
 * TEST_DATABASE_URL=postgres://localhost/vouch_seams node scripts/test-mutations-list-seams.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILES = ["tests/list-seams.test.ts", "tests/list-seams.pg.test.ts"];
const RUN_TIMEOUT_MS = 300_000;

const MUTATIONS = [
  {
    id: "LS01",
    what: "protect eligibility から名簿適用を外す",
    file: "src/lib/protect/safe-pay-eligibility.ts",
    find: `  const seller = await applyManualListToCheckSellerOutput(
    planDeps,
    checkInput,
    neutral.seller,
    neutral.listWallets,
    undefined,
    checkSellerBundle,
    {
      siblingWallets: neutral.siblingWallets,
      alternativeListWallets: neutral.alternativeListWallets,
    },
  );`,
    replace: "  /* MUTANT */ const seller = neutral.seller;",
  },
  {
    id: "LS02",
    what: "agent trust が名簿命中後に operatorBlacklist で通し直さない",
    file: "src/lib/protect/agent-trust-profile.ts",
    find: `    if (neutral && (await session.isSellerBlacklisted(undefined, sellerWalletsForManualList(ep, neutral)))) {
      decision = await decideFn({
        role: "payer",
        observatoryId: ep.observatory_id,
        operatorBlacklist: true,
        skipScore: true,
        callerMaterial: null,
      });
    }`,
    replace: "    /* MUTANT skip blacklist redecide */",
  },
  {
    id: "LS03",
    what: "operator blacklist BLOCK を overall に載せない",
    file: "src/lib/protect/agent-trust-profile.ts",
    find: "    overall = worstVerdict(overall, adjusted.recommendation);",
    replace:
      '    /* MUTANT */ if (adjusted.recommendation !== "BLOCK") overall = worstVerdict(overall, adjusted.recommendation);',
  },
  {
    id: "LS04",
    what: "protect eligibility が名簿失敗を 503 にしない",
    file: "src/app/api/v1/safe-pay/protect-eligibility/route.ts",
    find: `    if (error instanceof Error && error.message === "manual_list_unavailable") {
      return Response.json(
        { code: "E_UNAVAILABLE", message: "This check cannot be answered right now. Try again in a minute." },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }`,
    replace: "    /* MUTANT swallow list failure */",
  },
  {
    id: "LS05",
    what: "agent trust が掲載ごとに ensurePolicies し、まとめ読みを外す",
    file: "src/lib/protect/agent-trust-profile.ts",
    find: `  if (walletsForBatch.size > 0) {
    await session.ensurePolicies(undefined, [...walletsForBatch]);
  }

  const listings: AgentTrustListing[] = [];
  let overall: Recommendation | "UNKNOWN" = "UNKNOWN";
  let deliveredSum = 0;
  let judgedSum = 0;
  let protectQualified = 0;
  let anyProtectSupportedListing = false;

  for (const { ep } of listingCandidates) {
    const neutral = neutralByObs.get(ep.observatory_id) ?? null;
    let decision = neutral;
    if (neutral && (await session.isSellerBlacklisted(undefined, sellerWalletsForManualList(ep, neutral)))) {`,
    replace: `  /* MUTANT no batch prefetch */

  const listings: AgentTrustListing[] = [];
  let overall: Recommendation | "UNKNOWN" = "UNKNOWN";
  let deliveredSum = 0;
  let judgedSum = 0;
  let protectQualified = 0;
  let anyProtectSupportedListing = false;

  for (const { ep } of listingCandidates) {
    const neutral = neutralByObs.get(ep.observatory_id) ?? null;
    let decision = neutral;
    if (neutral) {
      await session.ensurePolicies(undefined, sellerWalletsForManualList(ep, neutral));
    }
    if (neutral && (await session.isSellerBlacklisted(undefined, sellerWalletsForManualList(ep, neutral)))) {`,
  },
];

async function runTests() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "./node_modules/.bin/tsx",
      ["--test", "--test-concurrency=1", "--test-force-exit", ...TEST_FILES],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          DATABASE_URL: undefined,
          TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://localhost/vouch_seams",
        },
        stdio: "inherit",
      },
    );
    const t = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("timeout"));
    }, RUN_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(t);
      resolve(code ?? 1);
    });
    child.on("error", reject);
  });
}

async function applyMutation(m) {
  const path = join(ROOT, m.file);
  let text = await readFile(path, "utf8");
  if (!text.includes(m.find)) throw new Error(`find failed for ${m.id} in ${m.file}`);
  text = text.replace(m.find, m.replace);
  await writeFile(path, text);
}

async function revertMutation(m) {
  const path = join(ROOT, m.file);
  let text = await readFile(path, "utf8");
  if (!text.includes(m.replace)) throw new Error(`revert find failed for ${m.id}`);
  text = text.replace(m.replace, m.find);
  await writeFile(path, text);
}

async function main() {
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice("--only=".length);
  const list = only ? MUTATIONS.filter((m) => m.id === only) : MUTATIONS;
  for (const m of list) {
    console.log(`\n=== ${m.id}: ${m.what} ===`);
    await applyMutation(m);
    let code;
    try {
      code = await runTests();
    } finally {
      await revertMutation(m);
    }
    if (code === 0) {
      console.error(`${m.id}: tests still passed (mutation ineffective)`);
      process.exit(1);
    }
    console.log(`${m.id}: tests failed as expected (exit ${code})`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});