#!/usr/bin/env node
/**
 * billing-once 変異試験（8 つ）。
 *   node scripts/test-mutations-billing-once.mjs
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = "src/lib/billing/subscription-guard.ts";
const CORE = "src/lib/billing/pro-usdc-core.ts";
const SWEEP = "src/lib/billing/pro-open-sweep.ts";
const WEBHOOK = "src/app/api/billing/webhook/route.ts";

const UNIT_TESTS = ["tests/billing-once.test.ts"];

const MUTATIONS = [
  {
    id: "B01",
    what: "作った後の読み直しを外す",
    file: GUARD,
    find: "  if (openAfter.length <= 1 && openAfter[0]?.id === created.id) {",
    replace: "  if (true) { /* MUTANT skip dedupe */",
  },
  {
    id: "B02",
    what: "生きた契約の確認を外す",
    file: GUARD,
    find: "  const living = subscriptions.filter((s) => subscriptionIsLiving(s.status));",
    replace: "  const living = []; /* MUTANT */",
  },
  {
    id: "B03",
    what: "USDC settle 前の expire を外す",
    file: CORE,
    find: "  if (c.deps.expireStripeCheckouts && account.stripeCustomerId) {",
    replace: "  if (false && c.deps.expireStripeCheckouts && account.stripeCustomerId) { /* MUTANT */",
  },
  {
    id: "B04",
    what: "Stripe が読めない時に USDC を進める",
    file: CORE,
    find: '  if (outcome.blocked && outcome.kind === "unreadable") {',
    replace: '  if (false && outcome.blocked && outcome.kind === "unreadable") { /* MUTANT */',
  },
  {
    id: "B05",
    what: "unpaid で契約番号を消す",
    file: GUARD,
    find: "  return {\n    plan,\n    stripeSubscriptionId: clearId ? null : incomingId,\n  };",
    replace:
      "  return {\n    plan,\n    stripeSubscriptionId: (clearId || input.subscription.status === 'unpaid') ? null : incomingId,\n  }; /* MUTANT */",
  },
  {
    id: "B06",
    what: "別契約の deleted でプランを下げる",
    file: GUARD,
    find: "  if (storedId && storedId !== incomingId && clearId) {",
    replace: "  if (false && storedId && storedId !== incomingId && clearId) { /* MUTANT */",
  },
  {
    id: "B07",
    what: "customer idempotency key を外す",
    file: GUARD,
    find: "    { idempotencyKey: customerIdempotencyKey(params.accountId, params.email) },",
    replace: "    {}, /* MUTANT no idempotency */",
  },
  {
    id: "B08",
    what: "見回りのずらしを外す",
    file: SWEEP,
    find: "  const offset = allRows.length > room ? rawOffset : 0;",
    replace: "  const offset = 0; /* MUTANT */",
  },
];

async function readSources(files) {
  const map = new Map();
  for (const f of files) {
    map.set(f, await readFile(join(ROOT, f), "utf8"));
  }
  return map;
}

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-concurrency=2", ...UNIT_TESTS.map((t) => join(ROOT, t))],
      {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: "" },
        stdio: "inherit",
      },
    );
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const files = [...new Set(MUTATIONS.map((m) => m.file))];
  const originals = await readSources(files);
  let failed = 0;
  for (const m of MUTATIONS) {
    const base = originals.get(m.file);
    if (!base?.includes(m.find)) {
      console.error(`skip ${m.id}: anchor not found in ${m.file}`);
      failed++;
      continue;
    }
    await writeFile(join(ROOT, m.file), base.replace(m.find, m.replace));
    const code = await runTests();
  await writeFile(join(ROOT, m.file), base);
    if (code === 0) {
      console.error(`FAIL ${m.id}: tests still passed (${m.what})`);
      failed++;
    } else {
      console.log(`OK ${m.id}: tests failed as expected (${m.what})`);
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});