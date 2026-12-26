#!/usr/bin/env node
/**
 * server-batch 設計の変異 10 本。
 *   node scripts/test-mutations-server-batch.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILE = "tests/server-batch.test.ts";

const MUTATIONS = [
  {
    id: "S01",
    what: "印の catch を未測定に戻す",
    file: "src/app/api/badge/endpoint/[id]/route.ts",
    find: 'scheduleBadgeFetch(request.headers.get("referer"), "endpoint");\n    return unreadReceiptBadgeResponse();',
    replace: '/* MUTANT */ return svgResponse(renderReceiptBadgeSvg(endpointReceiptBadge({ attemptCount: 0, settledCount: 0 })), "public, max-age=60");',
  },
  {
    id: "S02",
    what: "no-store を外す",
    file: "src/lib/badge/receipt-badge.ts",
    find: 'export const RECEIPT_BADGE_UNREAD_CACHE_CONTROL = "no-store";',
    replace: 'export const RECEIPT_BADGE_UNREAD_CACHE_CONTROL = /* MUTANT */ "public, max-age=60";',
  },
  {
    id: "S03",
    what: "cronFailure が本文にエラーを入れる",
    file: "src/lib/cron/failure.ts",
    find: "return NextResponse.json({ ok: false, error: CRON_FAILURE_SYMBOL, job }, { status: 500 });",
    replace:
      "/* MUTANT */ return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error), job }, { status: 500 });",
  },
  {
    id: "S04",
    what: "1 本の cron を生エラーに戻す",
    file: "src/app/api/cron/purge-logs/route.ts",
    find: 'return cronFailure("purge-logs", error);',
    replace:
      '/* MUTANT */ return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });',
  },
  {
    id: "S05",
    what: "緊急停止の理由に例外の文を入れる",
    file: "src/lib/observatory/kill-switch.ts",
    find: 'reason: "halt_flag_unreadable",',
    replace: '/* MUTANT */ reason: `halt_flag_unreadable: ${probe.detail}`,',
  },
  {
    id: "S06",
    what: "側の読みの失敗を飲み込み、売り手の分母のまま配る",
    file: "src/app/api/badge/endpoint/[id]/route.ts",
    find: "const sides = db ? await readRecordSides(db, clean) : null;",
    replace: "/* MUTANT */ const sides = db ? await readRecordSides(db, clean).catch(() => null) : null;",
  },
  {
    id: "S07",
    what: "枠の置き場が落ちた時に印を返さない",
    file: "src/app/api/badge/endpoint/[id]/route.ts",
    find: "if (limited.unavailable) return unreadReceiptBadgeResponse();",
    replace: "/* MUTANT */",
  },
  {
    id: "S08",
    what: "緊急停止の読みの失敗をログに残さない",
    file: "src/lib/observatory/kill-switch.ts",
    find: 'logServerErrorSafe("observatory.halt_flag_read", error);',
    replace: "/* MUTANT halt log */",
  },
  {
    id: "S09",
    what: "支払い先の印: 読めない時を未確認の印に戻す",
    file: "src/app/api/badge/[address]/route.ts",
    find: "      return unreadReceiptBadgeResponse();",
    replace: "      signed = false; /* MUTANT */",
  },
  {
    id: "S10",
    what: "ホストの印: 読めない時を 404 に戻す",
    file: "src/app/api/badge/host/[host]/route.ts",
    find: '    logServerErrorSafe("badge_host", error);\n    return unreadReceiptBadgeResponse();',
    replace: "    return new NextResponse(null, { status: 404 }); /* MUTANT */",
  },
];

function runTest() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-force-exit", "--test-concurrency=2", TEST_FILE],
      { cwd: ROOT, env: { ...process.env, DATABASE_URL: "" }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

async function applyMutation(mut) {
  const file = join(ROOT, mut.file);
  const text = await readFile(file, "utf8");
  if (!text.includes(mut.find)) throw new Error(`stale: ${mut.id}`);
  await writeFile(file, text.replace(mut.find, mut.replace));
}

async function restore(mut) {
  const file = join(ROOT, mut.file);
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace(mut.replace, mut.find));
}

async function main() {
  const baseline = await runTest();
  if (baseline.code !== 0) {
    console.error("baseline failed:\n", baseline.out);
    process.exit(2);
  }
  for (const mut of MUTATIONS) {
    await applyMutation(mut);
    const r = await runTest();
    await restore(mut);
    console.log(`${mut.id} ${mut.what}: mutant exit ${r.code} (want non-zero)`);
    if (r.code === 0) process.exit(1);
  }
  console.log("all mutations killed tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});