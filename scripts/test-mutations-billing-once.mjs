#!/usr/bin/env node
/**
 * billing-once 変異試験（11 つ）。
 *   node scripts/test-mutations-billing-once.mjs [B01 ...]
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
const TEST_TIMEOUT_MS = 90_000;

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
    find: "  return {\n    plan,\n    stripeSubscriptionId: primary.id,\n    ...(alertTwo ? { alertTwoSubscriptions: true } : {}),\n  };",
    replace:
      "  return {\n    plan,\n    stripeSubscriptionId: primary.status === 'unpaid' ? null : primary.id,\n    ...(alertTwo ? { alertTwoSubscriptions: true } : {}),\n  }; /* MUTANT */",
  },
  {
    id: "B06",
    what: "USDC 期間中に free に落とす",
    file: GUARD,
    find: "    const plan: StoredPlan = usdcActive ? \"pro\" : \"free\";",
    replace: "    const plan: StoredPlan = \"free\"; /* MUTANT */",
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
  {
    id: "B09",
    what: "読む順を逆にする",
    file: GUARD,
    find: "    sessions = await listAllCheckoutSessions(params.reader, customerId);\n    subscriptions = await listAllSubscriptions(params.reader, customerId);",
    replace:
      "    subscriptions = await listAllSubscriptions(params.reader, customerId);\n    sessions = await listAllCheckoutSessions(params.reader, customerId); /* MUTANT */",
  },
  {
    id: "B10",
    what: "webhook が checkout で契約番号を先に書く",
    file: WEBHOOK,
    find: "        await setAccountStripeIds(accountId, { stripeCustomerId: customerId });",
    replace:
      "        await setAccountStripeIds(accountId, {\n          stripeCustomerId: customerId,\n          stripeSubscriptionId:\n            typeof session.subscription === \"string\" ? session.subscription : null,\n        }); /* MUTANT */",
  },
  {
    id: "B11",
    what: "昔の契約番号付き complete を支払い待ちとみなす",
    file: GUARD,
    find: "    (s) => s.mode === \"subscription\" && s.status === \"complete\" && !s.subscription,",
    replace:
      '    (s) => s.mode === "subscription" && s.status === "complete", /* MUTANT */',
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
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-concurrency=2", ...UNIT_TESTS.map((t) => join(ROOT, t))],
      {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: "" },
        stdio: "inherit",
      },
    );
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("test_timeout"));
    }, TEST_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  const only = process.argv.slice(2).map((s) => s.toUpperCase());
  const runList = only.length > 0 ? MUTATIONS.filter((m) => only.includes(m.id)) : MUTATIONS;
  if (runList.length === 0) {
    console.error("no mutations matched", only.join(","));
    process.exit(2);
  }

  const files = [...new Set(runList.map((m) => m.file))];
  const originals = await readSources(files);
  let failed = 0;
  for (const m of runList) {
    const base = originals.get(m.file);
    if (!base?.includes(m.find)) {
      console.error(`skip ${m.id}: anchor not found in ${m.file}`);
      failed++;
      continue;
    }
    await writeFile(join(ROOT, m.file), base.replace(m.find, m.replace));
    let code = 1;
    try {
      code = await runTests();
    } catch (e) {
      console.error(`${m.id}: ${e instanceof Error ? e.message : e}`);
      failed++;
    }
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