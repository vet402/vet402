#!/usr/bin/env node
/**
 * block-list 設計の変異 7 本。
 *
 *   TEST_DATABASE_URL=postgres://localhost/vouch_blk node scripts/test-mutations-block-list.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILES = ["tests/block-list.test.ts", "tests/block-list.pg.test.ts"];
const RUN_TIMEOUT_MS = 600_000;

const MUTATIONS = [
  {
    id: "BL01",
    what: "共有 check の外側の名簿適用を消す",
    file: "src/lib/api/check-seller-cache.ts",
    find: "return applyManualListToCheckSellerOutput(deps, input, neutral.out, neutral.listWallets, timing);",
    replace: "/* MUTANT */ return neutral.out;",
  },
  {
    id: "BL02",
    what: "鍵ありの名簿照会から全体ブロックを外す",
    file: "src/lib/db/customer-lists.ts",
    find: "scope = or(isNull(customerLists.apiKeyId), inArray(customerLists.apiKeyId, keyIds));",
    replace: "/* MUTANT */ scope = inArray(customerLists.apiKeyId, keyIds);",
    replaceAll: true,
  },
  {
    id: "BL03",
    what: "名簿が読めない時に中立の答えを返す",
    file: "src/lib/db/customer-lists.ts",
    find: 'throw new Error("manual_list_unavailable");',
    replace: "/* MUTANT */ return out;",
  },
  {
    id: "BL04",
    what: "payee 判定から売り手の受取先を外す",
    file: "src/lib/decision/manual-list-enforce.ts",
    find: "  const wallets = sellerWalletsForManualList(listContext.resource, result);\n  const payerWallet = ethereumWalletForManualList(listContext.payerWallet);",
    replace:
      "  /* MUTANT */ const wallets: string[] = [];\n  const payerWallet = ethereumWalletForManualList(listContext.payerWallet);",
  },
  {
    id: "BL05",
    what: "batch の1件のブロックを全件に広げる",
    file: "src/lib/api/check-batch-handler.ts",
    find: "if (!(await session.isSellerBlacklisted(deps.apiKeyId, listWallets))) return;",
    replace: "/* MUTANT */ if (!(await session.isSellerBlacklisted(deps.apiKeyId, allWallets))) return;",
  },
  {
    id: "BL06",
    what: "控えの listWallets から目録の受取先を外す",
    file: "src/lib/decision/manual-list-enforce.ts",
    find: "  addWallet(wallets, decision.catalog_pay_to ?? null);",
    replace: "  /* MUTANT catalog pay_to */",
  },
  {
    id: "BL07",
    what: "listWallets の無い古い控えを空として読む",
    file: "src/lib/api/check-seller-cache.ts",
    find: "return payload.listWallets !== undefined;",
    replace: "return /* MUTANT */ true;",
  },
];

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-force-exit", "--test-concurrency=2", ...TEST_FILES],
      {
        cwd: ROOT,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, RUN_TIMEOUT_MS);
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out });
    });
  });
}

async function applyMutation(mut) {
  const file = join(ROOT, mut.file);
  let text = await readFile(file, "utf8");
  const steps = mut.patches ?? [mut];
  for (const step of steps) {
    if (!text.includes(step.find)) throw new Error(`stale: ${mut.id}`);
    text = step.replaceAll ? text.replaceAll(step.find, step.replace) : text.replace(step.find, step.replace);
  }
  await writeFile(file, text);
}

async function revertMutation(mut, original) {
  await writeFile(join(ROOT, mut.file), original);
}

async function main() {
  if (!process.env.TEST_DATABASE_URL) {
    console.error("FAIL: TEST_DATABASE_URL required");
    process.exit(1);
  }
  const baseline = await runTests();
  if (baseline.code !== 0) {
    console.error("FAIL: baseline not green");
    console.error(baseline.out.slice(-4000));
    process.exit(1);
  }
  const originals = new Map();
  for (const file of new Set(MUTATIONS.map((m) => m.file))) {
    originals.set(file, await readFile(join(ROOT, file), "utf8"));
  }
  let failed = 0;
  for (const mut of MUTATIONS) {
    await applyMutation(mut);
    const result = await runTests();
    await revertMutation(mut, originals.get(mut.file));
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
  const after = await runTests();
  if (after.code !== 0) {
    console.error("FAIL: restore not green");
    process.exit(1);
  }
  if (failed) process.exit(1);
  console.log(`all ${MUTATIONS.length} mutations killed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});