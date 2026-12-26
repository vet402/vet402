#!/usr/bin/env node
/**
 * network_unmatched の delivered_on_network 関門（設計の変異 5 つ）。
 *
 *   TEST_DATABASE_URL=postgres://localhost/<test db> node scripts/test-mutations-unlisted-delivery.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = "src/lib/answer/delivered-on-network.ts";
const TEST_FILE = "tests/unlisted-delivery.pg.test.ts";

const MUTATIONS = [
  {
    id: "U01",
    what: "盲検を外す",
    find: "AND ${sql.raw(publicPurchaseVisible(\"pu\"))}",
    replace: "/* MUTANT */",
  },
  {
    id: "U02",
    what: "network 条件を外す",
    find: "AND pu.network = ${chain}",
    replace: "/* MUTANT */",
  },
  {
    id: "U03",
    what: "届いたを確認待ちにも広げる",
    find: "AND ${sql.raw(deliveredPredicate(\"pu\"))}",
    replace: "AND /* MUTANT */ pu.status IN ('settled', 'settle_claimed') AND pu.payload_non_empty",
  },
  {
    id: "U04",
    what: "resource_id 条件を外す",
    find: "WHERE e.resource_id = ${resourceId}",
    replace: "WHERE /* MUTANT */ true",
  },
  {
    id: "U06",
    what: "取引番号の無い届いた購入を、記録が無いと答える",
    find: "if (!payTo || !observatoryId || !deliveredDate) return { read_unavailable: true };",
    replace: "/* MUTANT */ if (!payTo || !txHash || !observatoryId || !deliveredDate) return null;",
  },
  {
    id: "U07",
    what: "鍵つきの decision の recommendation を WARN にする",
    file: "src/app/api/v1/resources/[resourceId]/decision/route.ts",
    find: "recommendation: null,\n          network_unmatched: true,",
    replace: "recommendation: /* MUTANT */ \"WARN\",\n          network_unmatched: true,",
  },
  {
    id: "U05",
    what: "recommendation を WARN にする",
    file: "src/lib/mcp/tools.ts",
    find: "recommendation: null,\n              network_unmatched: true,",
    replace: "recommendation: /* MUTANT */ \"WARN\",\n              network_unmatched: true,",
  },
];

function runTest() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-force-exit", "--test-concurrency=2", TEST_FILE],
      { cwd: ROOT, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

async function applyMutation(mut) {
  const file = join(ROOT, mut.file ?? TARGET);
  const text = await readFile(file, "utf8");
  if (!text.includes(mut.find)) throw new Error(`stale: ${mut.id}`);
  await writeFile(file, text.replace(mut.find, mut.replace));
}

async function revertMutation(mut, original) {
  const file = join(ROOT, mut.file ?? TARGET);
  await writeFile(file, original);
}

async function main() {
  if (!process.env.TEST_DATABASE_URL) {
    console.error("FAIL: TEST_DATABASE_URL required");
    process.exit(1);
  }
  const baseline = await runTest();
  if (baseline.code !== 0) {
    console.error("FAIL: baseline not green");
    process.exit(1);
  }
  const originals = new Map();
  for (const file of new Set(MUTATIONS.map((m) => m.file ?? TARGET))) {
    originals.set(file, await readFile(join(ROOT, file), "utf8"));
  }
  let failed = 0;
  for (const mut of MUTATIONS) {
    const file = mut.file ?? TARGET;
    await applyMutation(mut);
    const result = await runTest();
    await revertMutation(mut, originals.get(file));
    if (result.code === 0) {
      console.log(`${mut.id} SURVIVED ${mut.what}`);
      failed = 1;
    } else {
      console.log(`${mut.id} KILLED ${mut.what}`);
    }
  }
  for (const [file, text] of originals) {
    await writeFile(join(ROOT, file), text);
  }
  const after = await runTest();
  if (after.code !== 0) {
    console.error("FAIL: restore not green");
    process.exit(1);
  }
  process.exit(failed);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});