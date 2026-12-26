#!/usr/bin/env node
/**
 * ownchain-turn 変異試験（6 つ）。1 本ずつ前景で、壊したら専用試験が落ちることを確かめる。
 *
 *   node scripts/test-mutations-ownchain-turn.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = "src/lib/observatory/l1-runner.ts";
const ROUTE = "src/app/api/cron/l1-purchase/route.ts";

const UNIT_TESTS = ["tests/l1-ownchain-turn.test.ts"];
const DB_TESTS = ["tests/l1-ownchain-turn.pg.test.ts"];

const MUTATIONS = [
  {
    id: "O01",
    what: "専用回でも refresh を引く",
    file: RUNNER,
    find: "if (refreshLimits && !onlyOwnChain) {",
    replace: "if (refreshLimits) { /* MUTANT removed onlyOwnChain */",
  },
  {
    id: "O02",
    what: "L1_OWN_CHAIN_REBUY=off を専用回で無視する",
    file: RUNNER,
    find: "if ((onlyOwnChain || !onlyEndpointId) && ownChainLaneEnabled()) {",
    replace: "if ((onlyOwnChain || !onlyEndpointId) && (onlyOwnChain || ownChainLaneEnabled())) { /* MUTANT */",
  },
  {
    id: "O03",
    what: "知らない lane でも普段の回を走らせる",
    file: ROUTE,
    find: 'if (laneMode === "invalid") {',
    replace: 'if (false && laneMode === "invalid") { /* MUTANT */',
  },
  {
    id: "O04",
    what: "invalid lane でも lease を取る",
    file: ROUTE,
    find: `  if (laneMode === "invalid") {
    return NextResponse.json({ ok: false, error: "invalid_lane" }, { status: 400 });
  }

  // 2026-08-24 監査`,
    replace: `  // MUTANT: invalid_lane no longer returns early

  // 2026-08-24 監査`,
  },
  {
    id: "O05",
    what: "専用回でも主候補 SQL を打つ",
    file: RUNNER,
    find: "  if (!onlyOwnChain) {\n    const primaryStartedAt = now();",
    replace: "  if (true) { /* MUTANT always primary */\n    const primaryStartedAt = now();",
  },
  {
    id: "O06",
    what: "認可の前に lane を読む",
    file: ROUTE,
    find: `export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const laneMode = resolveL1PurchaseLane(request.nextUrl.searchParams);`,
    replace: `export async function GET(request: NextRequest) {
  const laneMode = resolveL1PurchaseLane(request.nextUrl.searchParams);
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }`,
  },
];

async function readSources(files) {
  const map = new Map();
  for (const f of files) {
    map.set(f, await readFile(join(ROOT, f), "utf8"));
  }
  return map;
}

function run(cmd, args, env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: "inherit" });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const touched = [...new Set(MUTATIONS.map((m) => m.file))];
  const originals = await readSources(touched);
  let failed = 0;
  for (const mut of MUTATIONS) {
    const orig = originals.get(mut.file);
    if (!orig?.includes(mut.find)) {
      console.error(`SKIP ${mut.id}: find string missing in ${mut.file}`);
      failed += 1;
      continue;
    }
    const broken = orig.replace(mut.find, mut.replace);
    await writeFile(join(ROOT, mut.file), broken, "utf8");
  try {
      const code1 = await run("npx", ["tsx", "--test", "--test-concurrency=2", ...UNIT_TESTS], {});
      const code2 = process.env.TEST_DATABASE_URL
        ? await run(
            "npx",
            ["tsx", "--test", "--test-force-exit", "--test-concurrency=2", ...DB_TESTS],
            {},
          )
        : 0;
      const survived = code1 === 0 && code2 === 0;
      console.log(`${survived ? "SURVIVED" : "KILLED"} ${mut.id}: ${mut.what}`);
      if (survived) failed += 1;
    } finally {
      await writeFile(join(ROOT, mut.file), orig, "utf8");
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});