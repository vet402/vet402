#!/usr/bin/env node
/**
 * billing-config-check 変異試験（8 本）。
 *   node scripts/test-mutations-billing-config-check.mjs [M01 ...]
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = "src/lib/billing/config-check.ts";
const ROUTE = "src/app/api/cron/billing-config-check/route.ts";

const UNIT_TESTS = ["tests/billing-config-check.test.ts"];
const TEST_TIMEOUT_MS = 120_000;

const MUTATIONS = [
  {
    id: "M01",
    what: "金額を見ない",
    file: CONFIG,
    find: "  if (price.unit_amount !== expectedUsd * 100) {\n    return { item, status: \"mismatch\", reason: \"amount\" };\n  }",
    replace: "  /* MUTANT skip amount */",
  },
  {
    id: "M02",
    what: "通貨を見ない",
    file: CONFIG,
    find: "  if (price.currency !== \"usd\") {\n    return { item, status: \"mismatch\", reason: \"currency\" };\n  }",
    replace: "  /* MUTANT skip currency */",
  },
  {
    id: "M03",
    what: "周期を見ない",
    file: CONFIG,
    find: "  if (!recurring || recurring.interval !== \"month\" || (recurring.interval_count ?? 1) !== 1) {\n    return { item, status: \"mismatch\", reason: \"interval\" };\n  }",
    replace: "  /* MUTANT skip interval */",
  },
  {
    id: "M04",
    what: "active を見ない",
    file: CONFIG,
    find: "function validateSubscriptionPrice(\n  item: string,\n  plan: PaidPlan,\n  price: Stripe.Price,\n): BillingConfigCheckItem {\n  const expectedUsd = BILLING_PLANS[plan].monthlyUsd;\n  if (!price.active) {\n    return { item, status: \"mismatch\", reason: \"inactive\" };\n  }",
    replace:
      "function validateSubscriptionPrice(\n  item: string,\n  plan: PaidPlan,\n  price: Stripe.Price,\n): BillingConfigCheckItem {\n  const expectedUsd = BILLING_PLANS[plan].monthlyUsd;\n  /* MUTANT skip active */",
  },
  {
    id: "M05",
    what: "無効な Webhook を合格",
    file: CONFIG,
    find: "    if (endpoint.status === \"disabled\") {\n      return { item, status: \"mismatch\", reason: \"disabled\" };\n    }",
    replace: "    /* MUTANT allow disabled */",
  },
  {
    id: "M06",
    what: "読めない時を合格",
    file: CONFIG,
    find: "  } catch {\n    return { item, status: \"unread\" };\n  }\n}\n\nasync function checkPrepaidPrice(",
    replace:
      "  } catch {\n    return { item, status: \"ok\" }; /* MUTANT */\n  }\n}\n\nasync function checkPrepaidPrice(",
  },
  {
    id: "M07",
    what: "認証の前に Stripe を呼ぶ",
    file: ROUTE,
    find: "export async function GET(request: NextRequest) {\n  if (!authorizeCron(request)) {",
    replace:
      "export async function GET(request: NextRequest) {\n  await runBillingConfigCheck(); /* MUTANT */\n  if (!authorizeCron(request)) {",
  },
  {
    id: "M08",
    what: "答えに id を出す",
    file: CONFIG,
    find: "  if (!price.livemode) {\n    return { item, status: \"mismatch\", reason: \"test_mode\" };\n  }\n  return { item, status: \"ok\" };\n}\n\nfunction validatePrepaidPrice(",
    replace:
      "  if (!price.livemode) {\n    return { item, status: \"mismatch\", reason: \"test_mode\" };\n  }\n  return { item, status: \"ok\", priceId: price.id }; /* MUTANT */\n}\n\nfunction validatePrepaidPrice(",
  },
];

function runTests() {
  return new Promise((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", "--test", "--test-force-exit", "--test-concurrency=2", ...UNIT_TESTS],
      {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: undefined },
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
    await writeFile(path, original.replace(mut.find, mut.replace));
    const result = await runTests();
    await writeFile(path, original);
    if (result.code === 0) {
      console.error(`${mut.id} SURVIVED (${mut.what})`);
      failed++;
    } else {
      console.log(`${mut.id} killed (${mut.what})`);
    }
  }

  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});