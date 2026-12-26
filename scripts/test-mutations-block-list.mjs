#!/usr/bin/env node
/**
 * block-list 設計の変異。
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
    find: `    return applyManualListToCheckSellerOutput(
      deps,
      input,
      neutral.out,
      neutral.listWallets,
      timing,
      checkSellerBundle,
      {
        siblingWallets: neutral.siblingWallets,
        alternativeListWallets: neutral.alternativeListWallets,
      },
    );`,
    replace: "    /* MUTANT */ return neutral.out;",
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
    what: "問い合わせが投げた時に中立を返す",
    file: "src/lib/db/customer-lists.ts",
    find: `  } catch {
    throw new Error("manual_list_unavailable");
  }

  const byWallet`,
    replace: `  } catch {
    /* MUTANT */ return out;
  }

  const byWallet`,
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
    find: "return (\n    payload.listWallets !== undefined &&\n    payload.siblingWallets !== undefined &&\n    payload.alternativeListWallets !== undefined\n  );",
    replace: "return /* MUTANT */ true;",
  },
  {
    id: "BL08",
    what: "鍵なしの全体ブロック枝を無効にする",
    file: "src/lib/db/customer-lists.ts",
    find: "  } else {\n    scope = isNull(customerLists.apiKeyId);\n  }",
    replace: "  } else {\n    /* MUTANT */ scope = sql`false`;\n  }",
    replaceAll: true,
  },
  {
    id: "BL09",
    what: "兄弟出品への名簿パッチを外す",
    file: "src/lib/api/check-seller-manual-list.ts",
    find: "  let result = await patchSameResourceListings(deps, out, siblingWallets, session);",
    replace: "  /* MUTANT */ let result = out;",
  },
  {
    id: "BL10",
    what: "代替候補の名簿フィルタを外す",
    file: "src/lib/api/check-seller-manual-list.ts",
    find: "  const alts = await filterListedAlternatives(deps, result.alternatives ?? [], walletsByKey, session);",
    replace: "  /* MUTANT */ const alts = result.alternatives ?? [];",
  },
  {
    id: "BL11",
    what: "decision route の代替フィルタを外す",
    file: "src/app/api/v1/resources/[resourceId]/decision/route.ts",
    find: "        alternatives = await filterListedAlternatives(manualListDeps, alternatives, walletsByKey, manualListSession);",
    replace: "        /* MUTANT alternatives filter */",
  },
  {
    id: "BL12",
    what: "presign の extraManualListWallets を空にする",
    file: "src/lib/api/presign-handler.ts",
    find: "extraManualListWallets: extraWallets,",
    replace: "extraManualListWallets: /* MUTANT */ [],",
  },
  {
    id: "BL13",
    what: "batch を件ごとの ensurePolicies に戻す",
    file: "src/lib/api/check-batch-handler.ts",
    find: "    await session.ensurePolicies(deps.apiKeyId, allWallets);",
    replace:
      "    /* MUTANT */ for (const w of allWallets) {\n      await session.ensurePolicies(deps.apiKeyId, [w]);\n    }",
  },
  {
    id: "BL14",
    what: "keyless route が名簿の引き手に鍵の照合を渡さない",
    file: "src/lib/api/keyless-check-route.ts",
    find: "keyless ? undefined : async () =>",
    replace: "/* MUTANT */ keyless || !keyless ? undefined : async () =>",
  },
  {
    id: "BL15",
    what: "0x でない代替を候補から落とす",
    file: "src/lib/api/check-seller-manual-list.ts",
    find: `    if (!wallet) {
      kept.push(alt);
      continue;
    }`,
    replace: `    if (!wallet) {
      /* MUTANT */ continue;
    }`,
  },
  {
    id: "BL16",
    what: "代替の鍵を URL だけにする",
    file: "src/lib/alternatives/pick.ts",
    find: `export function alternativeListKey(resourceUrl: string, network: string | null): string {
  return \`\${resourceUrl}\\0\${network ?? ""}\`;
}`,
    replace: `export function alternativeListKey(resourceUrl: string, network: string | null): string {
  /* MUTANT */ return resourceUrl;
}`,
  },
  {
    id: "BL17",
    what: "network_unmatched で兄弟の受取先を載せない",
    file: "src/lib/mcp/tools.ts",
    find: `        [],
        sameResourcePack.siblingWallets,
        [],
      );`,
    replace: `        [],
        /* MUTANT */ [],
        [],
      );`,
  },
  {
    id: "BL18",
    what: "通し直し後の代替に名簿を当てない",
    file: "src/lib/api/check-seller-manual-list.ts",
    find: `      siblingWallets = blocked.siblingWallets;
      alternativeListWallets = blocked.alternativeListWallets;`,
    replace: `      /* MUTANT */ void blocked.siblingWallets; void blocked.alternativeListWallets;`,
  },
  {
    id: "BL19",
    what: "payTo を公開の代替行に載せる",
    file: "src/lib/alternatives/rank.ts",
    find: `export function toVerdictAlternative(row: VerdictAlternativesIndexRow): VerdictAlternative {
  return {
    host: row.host,
    resourceUrl: row.resourceUrl,
    network: row.network,
    deliveredCount: row.deliveredCount,
    lastDeliveredAt: row.lastDeliveredAt,
    inputShapeHash: row.inputShapeHash ?? null,
  };
}`,
    replace: `export function toVerdictAlternative(row: VerdictAlternativesIndexRow): VerdictAlternative {
  return {
    host: row.host,
    resourceUrl: row.resourceUrl,
    network: row.network,
    deliveredCount: row.deliveredCount,
    lastDeliveredAt: row.lastDeliveredAt,
    inputShapeHash: row.inputShapeHash ?? null,
    /* MUTANT */ payTo: row.payTo,
  } as VerdictAlternative;
}`,
  },
  {
    id: "BL20",
    what: "名簿の読みを2回に割る",
    file: "src/lib/api/check-seller-manual-list.ts",
    find: "await session.ensurePolicies(deps.apiKeyId, warmupWallets);",
    replace:
      "/* MUTANT */ await session.ensurePolicies(deps.apiKeyId, warmupWallets.slice(0, Math.max(1, Math.ceil(warmupWallets.length / 2)))); await session.ensurePolicies(deps.apiKeyId, warmupWallets.slice(Math.max(1, Math.ceil(warmupWallets.length / 2))));",
    replaceAll: true,
  },
  {
    id: "BL21",
    what: "どの名簿にも無いことにして鍵を待たない",
    file: "src/lib/db/customer-lists.ts",
    find: "    return rows.length > 0;",
    replace: "    /* MUTANT */ return rows.length < 0;",
  },
  {
    id: "BL22",
    what: "名簿に無い受取先でも鍵の照合を待つ",
    file: "src/lib/decision/manual-list-enforce.ts",
    find: "      if (!(await anyManualListRow(pending))) {",
    replace: "      /* MUTANT */ await this.loadCallerKeyId();\n      if (!(await anyManualListRow(pending))) {",
  },
  {
    id: "BL23",
    what: "鍵の表が読めない時に、鍵なしとして答える",
    file: "src/lib/keyless-daily/gate.ts",
    find: "if (attempt.kind === \"unavailable\" && attempt.storeUnread) throw new Error(\"manual_list_unavailable\");",
    replace: "/* MUTANT */",
  },
  {
    id: "BL24",
    what: "違う鍵の送りすぎ（429）を、鍵の表が読めないことにする",
    file: "src/lib/keyless-daily/gate.ts",
    find: "storeUnread: status !== 429",
    replace: "/* MUTANT */ storeUnread: true",
  },
  {
    id: "BL25",
    what: "MCP が、鍵の表を読めなかったことを名簿に伝えない",
    file: "src/app/api/mcp/route.ts",
    find: "      keyStoreUnread = callerKey.storeUnread;",
    replace: "      /* MUTANT */ keyStoreUnread = false;",
  },
  {
    id: "BL26",
    what: "名簿の有無の問い合わせが落ちた時に、無いことにする",
    file: "src/lib/db/customer-lists.ts",
    find: "    return rows.length > 0;\n  } catch {\n    throw new Error(\"manual_list_unavailable\");",
    replace: "    return rows.length > 0;\n  } catch {\n    /* MUTANT */ return false;",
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