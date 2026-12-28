#!/usr/bin/env node
/**
 * find の用途の変異試験。
 *   node scripts/test-mutations-find-words.mjs [M01 ...]
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const UNIT_TESTS = ["tests/find-words.test.ts", "tests/find-job-terms.test.ts"];
const TEST_TIMEOUT_MS = 120_000;

const MUTATIONS = [
  {
    id: "FW01",
    what: "説明を見ない",
    file: "src/lib/find/fit.ts",
    find: "  return DESCRIBES.get(useKey)!.test(listing.description.replace(/\"[^\"]*\"/g, \" \"));",
    replace: "  return true; /* MUTANT */",
  },
  {
    id: "FW02",
    what: "not_path を見ない",
    file: "src/lib/find/fit.ts",
    find: " || hasPhrase(tokens, topic.not_path)",
    replace: "",
  },
  {
    id: "FW03",
    what: "語が隣り合わなくても当てる",
    file: "src/lib/find/fit.ts",
    find: "need.every((word, j) => tokens[i + j] === word)",
    replace: "need.every((word) => tokens.includes(word))",
  },
  {
    id: "FW04",
    what: "要る用途が合わなくても残す",
    file: "src/lib/find/fit.ts",
    find: "if (uses.some((u) => u.required && !listingMatchesUse(listing, u.key)))",
    replace: "if (uses.some((u) => u.required && u.key === \"MUTANT\"))",
  },
  {
    id: "FW05",
    what: "2つ目の用途で順位を上げない",
    file: "src/lib/find/fit.ts",
    find: "uses.filter((u) => !u.required && listingMatchesUse(listing, u.key)).length",
    replace: "uses.filter((u) => u.key === \"MUTANT\").length",
  },
  {
    id: "FW06",
    what: "用途の候補を狭い枠で読む",
    file: "src/lib/find/pool.ts",
    find: "ctx?.payWithActive || ctx?.pathRegex",
    replace: "ctx?.payWithActive",
  },
  {
    id: "FW07",
    what: "用途を語の部分一致で読む",
    file: "src/lib/find/pool.ts",
    find: "return pathRegex ? { likes, pathRegex } : { likes };",
    replace: "return { likes }; /* MUTANT */",
  },
  {
    id: "FW08",
    what: "送る・買う仕事でも用途を残す",
    file: "src/lib/find/terms.ts",
    find: "return JOB_VERBS.has(verbOf(token)) && !consumed.has(i - 1);",
    replace: "return false; /* MUTANT */",
  },
  {
    id: "FW09",
    what: "主な用途を先頭にする",
    file: "src/lib/find/terms.ts",
    find: "named.at(-1);\n  return unique",
    replace: "named[0];\n  return unique",
  },
  {
    id: "FW10",
    what: "1語の読みを買う仕事にも当てる",
    file: "src/lib/find/terms.ts",
    find: "tokens.some((t) => JOB_VERBS.has(verbOf(t)) || NEGATIONS.has(t))",
    replace: "tokens.some((t) => NEGATIONS.has(t))",
  },
  {
    id: "FW11",
    what: "貼った URL の名前と合言葉を返す",
    file: "src/lib/find/find-handler.ts",
    find: "input = redactFindInput(q);",
    replace: "input = q;",
  },
  {
    id: "FW12",
    what: "0件の時に一覧を返さない",
    file: "src/lib/find/find-handler.ts",
    find: "        ...(readJob.terms.length === 0 ? { known_jobs: [...KNOWN_JOBS] } : {}),\n",
    replace: "",
  },
  {
    id: "FW17",
    what: "動作の ing 形を動作と読まない",
    file: "src/lib/find/terms.ts",
    find: "ACTION_FORMS.get(token) ?? token",
    replace: "token",
  },
  {
    id: "FW13",
    what: "打ち消しの語を見ない",
    file: "src/lib/find/terms.ts",
    find: "filter((s) => !isNegated(tokens, s) && !isReversed(tokens, s))",
    replace: "filter(() => true)",
  },
  {
    id: "FW14",
    what: "要る用途を上限の外に落とす",
    file: "src/lib/find/terms.ts",
    find: "!seenTerm.has(main) ? 1 : 0",
    replace: "!seenTerm.has(main) ? 0 : 0",
  },
  {
    id: "FW15",
    what: "未購入を判定の前の件数で返す",
    file: "src/lib/mcp/tools.ts",
    find: "untestedPool.slice(0, FIND_UNTESTED_MAX)",
    replace: "untestedPool",
  },
  {
    id: "FW16",
    what: "住所の合言葉を MCP の答えに写す",
    file: "src/lib/mcp/tools.ts",
    find: "const shown = redactFindInput(query);",
    replace: "const shown = query; void redactFindInput;",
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
      ["tsx", "--test", "--test-force-exit", "--test-concurrency=1", ...UNIT_TESTS],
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
    await writeFile(path, original.replaceAll(mut.find, mut.replace));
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