#!/usr/bin/env node
/**
 * audit-inputs 変異 11 つ（設計 r2 #18 + r3）。
 *
 *   TEST_DATABASE_URL=postgres://localhost/vouch_inputs node scripts/test-mutations-audit-inputs.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const TEST_FILES = [
  "tests/audit-inputs-guards.test.ts",
  "tests/audit-inputs-external-reads.test.ts",
  "tests/audit-inputs-monitor-scripts.test.ts",
  "tests/audit-inputs-notify.pg.test.ts",
  "tests/audit-inputs-recover-deadline.pg.test.ts",
  "tests/l1-runner-characterization.test.ts",
];

const MUTATIONS = [
  {
    id: "AI01",
    what: "上限を外す",
    file: "src/lib/net/read-external-response.ts",
    find: 'if (read.bytes > maxBytes) return { ok: false, reason: "too_large", maxBytes };',
    replace: "/* MUTANT */",
  },
  {
    id: "AI02",
    what: "cancel を外す",
    file: "src/lib/net/read-external-response.ts",
    find: "  try {\n    await body.cancel();",
    replace: "  try {\n    /* MUTANT */ if (false) await body.cancel();",
  },
  {
    id: "AI03",
    what: "リダイレクトの検査を外す",
    file: "src/lib/net/safe-fetch.ts",
    find: "if (!isPublicHostUrl(href)) {",
    replace: "if (false && !isPublicHostUrl(href)) {",
  },
  {
    id: "AI04",
    what: "ホストの比較を外す",
    file: "src/lib/observatory/seller-well-known.ts",
    find: "return a.protocol === b.protocol && a.host.toLowerCase() === b.host.toLowerCase();",
    replace: "return true; /* MUTANT */",
  },
  {
    id: "AI05",
    what: "伏せを外す",
    file: "src/lib/find/find-handler.ts",
    find: "seller_description: redactSellerInstructions(sanitizeSellerText(s.description)),",
    replace: "seller_description: sanitizeSellerText(s.description), /* MUTANT */",
  },
  {
    id: "AI06",
    what: "lease を外す",
    file: "src/lib/cron/lease-fail-closed.ts",
    find: "if (rows.length === 0) return { acquired: false, reason: \"held\" };",
    replace: "if (rows.length === 0) return { acquired: true, release: async () => {} }; /* MUTANT */",
  },
  {
    id: "AI07",
    what: "種類の比較を外す",
    file: "scripts/uptime-cron.sh",
    find: "  elif [[ \"$current_kind\" == public ]]; then",
    replace: "  elif false; then /* MUTANT */",
  },
  {
    id: "AI08",
    what: "FAILED_CHECKS を無視する",
    file: "scripts/uptime-cron.sh",
    find: "  if [[ -n \"$checks\" && \"$checks\" == \"monitor-health\" ]]; then\n    current_kind=monitor",
    replace: "  if false; then /* MUTANT */\n    current_kind=monitor",
  },
  {
    id: "AI09",
    what: "402index の !ok を空ページにする",
    file: "src/lib/observatory/402index-discovery.ts",
    find: `      if (!parsed.ok) {
        lastPageError = parsed.reason === "too_large" ? "body_too_large" : "unreadable_body";
        stoppedBecause = "page_failed";
        break;
      }
      body = parsed.value;`,
    replace: "      body = parsed.ok ? parsed.value : undefined; /* MUTANT */",
  },
  {
    id: "AI10",
    what: "Base の締切を外す",
    file: "src/lib/settlements/recover-late.ts",
    find: "      typeof options.deadlineAt === \"number\" ? Math.max(0, options.deadlineAt - Date.now()) : Infinity;",
    replace: "      Infinity; /* MUTANT deadline ignored */",
  },
  {
    id: "AI11",
    what: "裏の検査が断られた時を、裏の遅れと同じ名前にする",
    file: "scripts/smoke-production.sh",
    find: '      smoke_fail "monitor-probe" "monitor-health rejected',
    replace: '      smoke_fail "monitor-health" "monitor-health rejected',
  },
];

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-force-exit", "--test-concurrency=1", "--test-timeout=120000", ...TEST_FILES],
      { cwd: ROOT, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] },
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

async function main() {
  if (!process.env.TEST_DATABASE_URL) {
    console.error("FAIL: TEST_DATABASE_URL required");
    process.exit(1);
  }
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const baseline = await runTests();
  if (baseline.code !== 0) {
    console.error("FAIL: baseline not green\n", baseline.out.slice(-4000));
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
    await writeFile(join(ROOT, mut.file), originals.get(mut.file));
    if (result.code === 0) {
      console.log(`${mut.id} SURVIVED ${mut.what}`);
      failed = 1;
    } else {
      console.log(`${mut.id} KILLED ${mut.what}`);
    }
  }
  const after = await runTests();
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