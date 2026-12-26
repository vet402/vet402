#!/usr/bin/env node
/**
 * reconcile-open 変異試験。
 *   node scripts/test-mutations-reconcile-open.mjs [M01 ...]
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RECONCILE = "src/lib/settlements/payer-reconcile.ts";
const EXPLAINED = "src/lib/settlements/payer-reconcile-explained.ts";
const RUNS = "src/lib/settlements/payer-reconcile-runs.ts";
const NETWORK = "src/lib/settlements/payer-reconcile-network.ts";

const UNIT_TESTS = [
  "tests/payer-reconcile-open.test.ts",
  "tests/payer-external-ledgers.test.ts",
];
const TEST_TIMEOUT_MS = 180_000;

const MUTATIONS = [
  {
    id: "M01",
    what: "過去の分を足さない",
    file: RECONCILE,
    find: "          history: historyLoad.items,",
    replace: "          history: [], /* MUTANT */",
  },
  {
    id: "M02",
    what: "説明済みを宛先で見る",
    file: RECONCILE,
    find: "    if (input.reviewed && isReviewedTx(input.reviewed, input.network, t.txHash)) {",
    replace: "    if (input.reviewed && isReviewedTx(input.reviewed, input.network, t.to)) { /* MUTANT dest */",
  },
  {
    id: "M03",
    what: "窓の中で外の台帳が読めないのを成功0件にする",
    file: RECONCILE,
    find: `  if (external && !external.ok) {
    return {
      status: "unavailable",
      network,
      payer,
      reason: "external_ledger_unavailable",
      detail: redactOutgoingDetail(\`\${external.ledger}: \${external.detail}\`),
      windowFrom: windowFromStr,
      windowTo: bookmarkEnd.toISOString(),
    };
  }`,
    replace: `  /* MUTANT skip external_ledger_unavailable */`,
  },
  {
    id: "M04",
    what: "過去の回が読めない時に0件・ok:true",
    file: RECONCILE,
    find: `  if (!getDb()) return { ok: false, reason: "history_unreadable" };`,
    replace: `  if (!getDb()) return { ok: true, items: [] }; /* MUTANT */`,
  },
  {
    id: "M05",
    what: "今回と過去を二重に数える",
    file: RECONCILE,
    find: `    const key = openUnrecordedKey(item.network, item.payer, item.tx);
    const existing = map.get(key);
    if (!existing || item.firstSeenAt < existing.firstSeenAt) map.set(key, item);`,
    replace: `    const key = openUnrecordedKey(item.network, item.payer, item.tx);
    map.set(\`\${key}\\0\${item.firstSeenAt}\`, item); /* MUTANT no merge */`,
  },
  {
    id: "M06",
    what: "Solana の大小を無視",
    file: NETWORK,
    find: `  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return trimmed;`,
    replace: `  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return trimmed.toLowerCase(); /* MUTANT */`,
  },
  {
    id: "M07",
    what: "残りがあっても印を進めない",
    file: RECONCILE,
    find: `  if (incremental && bookmarkEnd.getTime() > new Date(windowFromStr).getTime()) {
    ctx.checkpointEnds.push({ network, payer, windowEnd: bookmarkEnd });
  }`,
    replace: `  /* MUTANT skip bookmark */`,
  },
  {
    id: "M08",
    what: "未記録があっても ok:true",
    file: RECONCILE,
    find: `  if (totalUnrecorded !== 0) return false;`,
    replace: `  /* MUTANT skip unrecorded gate */`,
  },
  {
    id: "M09",
    what: "壊れた説明済み一覧を空の合格にする",
    file: EXPLAINED,
    find: `  if (unreadable) {
    return { ok: false, unreadable: true, reason: REVIEWED_LIST_UNREADABLE, txKeys: keys };
  }`,
    replace: `  if (unreadable) {
    return { ok: true, unreadable: false, txKeys: keys }; /* MUTANT */
  }`,
  },
  {
    id: "M10",
    what: "説明済み tx を未記録一覧に載せる",
    file: RECONCILE,
    find: `    if (input.reviewed && isReviewedTx(input.reviewed, input.network, t.txHash)) {
      explained++;
      continue;
    }`,
    replace: `    if (input.reviewed && isReviewedTx(input.reviewed, input.network, t.txHash)) {
      explained++;
      unrecordedTxs.push(alertTxHash(input.network, t.txHash)); /* MUTANT leak */
      continue;
    }`,
  },
  {
    id: "M11",
    what: "履歴失敗の理由に余分な文字を付ける",
    file: RECONCILE,
    find: `    ...(!historyLoad.ok ? { historyLoadFailed: true, historyLoadReason: historyLoad.reason } : {}),`,
    replace: `    ...(!historyLoad.ok ? { historyLoadFailed: true, historyLoadReason: \`\${historyLoad.reason}:leaked\` } : {}), /* MUTANT */`,
  },
  {
    id: "M12",
    what: "Solana の trim を外す",
    file: NETWORK,
    find: `  const trimmed = txHash.trim();
  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return trimmed;`,
    replace: `  const trimmed = txHash.trim();
  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return txHash; /* MUTANT no trim */`,
  },
  {
    id: "M13",
    what: "Stellar を小文字に折らない",
    file: NETWORK,
    find: `  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return trimmed;
  return trimmed.toLowerCase();`,
    replace: `  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:") || caip.startsWith("stellar:")) return trimmed; /* MUTANT */
  return trimmed.toLowerCase();`,
  },
  {
    id: "M14",
    what: "同じ鍵は遅い firstSeenAt を残す",
    file: RECONCILE,
    find: `    if (!existing || item.firstSeenAt < existing.firstSeenAt) map.set(key, item);`,
    replace: `    if (!existing || item.firstSeenAt > existing.firstSeenAt) map.set(key, item); /* MUTANT last wins */`,
  },
  {
    id: "M15",
    what: "窓の外・外の台帳で照合しない",
    file: RECONCILE,
    find: `    const external =
      Number.isFinite(extFrom) && Number.isFinite(extTo)
        ? await ensureExternal(network, payer, new Date(extFrom), new Date(extTo))
        : await ensureExternal(network, payer, new Date(0), new Date(input.deadlineAt));`,
    replace: `    const external = null; /* MUTANT skip external for open */`,
  },
  {
    id: "M16",
    what: "環境変数が無い日を誤って失敗させる",
    file: EXPLAINED,
    find: `  if (raw === undefined || raw.trim() === "") {
    return { ok: true, unreadable: false, txKeys: new Set() };
  }`,
    replace: `  if (raw === undefined || raw.trim() === "") {
    return { ok: false, unreadable: true, reason: REVIEWED_LIST_UNREADABLE, txKeys: new Set() }; /* MUTANT */
  }`,
  },
];

/** @type {{ path: string, original: string } | null} */
let inFlight = null;

async function restoreInFlight() {
  if (!inFlight) return;
  await writeFile(inFlight.path, inFlight.original);
  inFlight = null;
}

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      [
        "tsx",
        "--test",
        "--test-force-exit",
        "--test-concurrency=2",
        ...UNIT_TESTS,
      ],
      {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: "" },
        stdio: "inherit",
      },
    );
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, TEST_TIMEOUT_MS);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? (signal ? 1 : 0), signal });
    });
  });
}

async function main() {
  const onStop = async () => {
    await restoreInFlight();
    process.exit(130);
  };
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);

  const only = process.argv.slice(2);
  const selected = only.length ? MUTATIONS.filter((m) => only.includes(m.id)) : MUTATIONS;
  if (!selected.length) {
    console.error("No mutations matched", only);
    process.exit(2);
  }

  const baseline = await runTests();
  if (baseline.code !== 0) {
    console.error("Baseline tests must pass before mutations");
    process.exit(baseline.code || 1);
  }

  let failed = 0;
  for (const mut of selected) {
    const path = join(ROOT, mut.file);
    const original = await readFile(path, "utf8");
    if (!original.includes(mut.find)) {
      console.error(`${mut.id}: find string missing in ${mut.file}`);
      failed++;
      continue;
    }
    inFlight = { path, original };
    await writeFile(path, original.replace(mut.find, mut.replace));
    const result = await runTests();
    await restoreInFlight();
    if (result.code === 0) {
      console.error(`${mut.id} SURVIVED (${mut.what})`);
      failed++;
    } else {
      console.log(`${mut.id} killed (${mut.what})`);
    }
  }

  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => {
  await restoreInFlight();
  console.error(err);
  process.exit(1);
});