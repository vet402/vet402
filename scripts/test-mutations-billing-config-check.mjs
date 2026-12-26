#!/usr/bin/env node
/**
 * billing-config-check 変異試験。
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
    what: "active を見ない（サブスク）",
    file: CONFIG,
    find: "function validateSubscriptionPrice(\n  item: string,\n  plan: PaidPlan,\n  price: Stripe.Price,\n): BillingConfigCheckItem {\n  const expectedUsd = BILLING_PLANS[plan].monthlyUsd;\n  if (!price.active) {\n    return { item, status: \"mismatch\", reason: \"inactive\" };\n  }",
    replace:
      "function validateSubscriptionPrice(\n  item: string,\n  plan: PaidPlan,\n  price: Stripe.Price,\n): BillingConfigCheckItem {\n  const expectedUsd = BILLING_PLANS[plan].monthlyUsd;\n  /* MUTANT skip active */",
  },
  {
    id: "M05",
    what: "無効な Webhook を合格",
    file: CONFIG,
    find: "    if (active.length === 0) {\n      return { item, status: \"mismatch\", reason: \"disabled\" };\n    }",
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
  {
    id: "M09",
    what: "前払いの金額だけ見ない",
    file: CONFIG,
    find: "  if (price.unit_amount !== expectedUsd * 100) {\n    return { item, status: \"mismatch\", reason: \"amount\" };\n  }\n  if (price.recurring) {",
    replace: "  /* MUTANT prepaid skip amount */\n  if (price.recurring) {",
  },
  {
    id: "M10",
    what: "前払いの active だけ見ない",
    file: CONFIG,
    find: "function validatePrepaidPrice(\n  item: string,\n  pack: keyof typeof PREPAID_PACKS,\n  price: Stripe.Price,\n): BillingConfigCheckItem {\n  const expectedUsd = PREPAID_PACKS[pack].usd;\n  if (!price.active) {\n    return { item, status: \"mismatch\", reason: \"inactive\" };\n  }",
    replace:
      "function validatePrepaidPrice(\n  item: string,\n  pack: keyof typeof PREPAID_PACKS,\n  price: Stripe.Price,\n): BillingConfigCheckItem {\n  const expectedUsd = PREPAID_PACKS[pack].usd;\n  /* MUTANT prepaid skip active */",
  },
  {
    id: "M11",
    what: "前払いの通貨だけ見ない",
    file: CONFIG,
    find: "  if (price.currency !== \"usd\") {\n    return { item, status: \"mismatch\", reason: \"currency\" };\n  }\n  if (price.unit_amount !== expectedUsd * 100) {\n    return { item, status: \"mismatch\", reason: \"amount\" };\n  }\n  if (price.recurring) {",
    replace:
      "  /* MUTANT prepaid skip currency */\n  if (price.unit_amount !== expectedUsd * 100) {\n    return { item, status: \"mismatch\", reason: \"amount\" };\n  }\n  if (price.recurring) {",
  },
  {
    id: "M12",
    what: "前払いの livemode だけ見ない",
    file: CONFIG,
    find: "  if (price.recurring) {\n    return { item, status: \"mismatch\", reason: \"recurring\" };\n  }\n  if (!price.livemode) {\n    return { item, status: \"mismatch\", reason: \"test_mode\" };\n  }\n  return { item, status: \"ok\" };\n}",
    replace:
      "  if (price.recurring) {\n    return { item, status: \"mismatch\", reason: \"recurring\" };\n  }\n  /* MUTANT prepaid skip livemode */\n  return { item, status: \"ok\" };\n}",
  },
  {
    id: "M13",
    what: "interval_count だけ見ない",
    file: CONFIG,
    find: "  if (!recurring || recurring.interval !== \"month\" || (recurring.interval_count ?? 1) !== 1) {",
    replace: "  if (!recurring || recurring.interval !== \"month\") { /* MUTANT skip interval_count */",
  },
  {
    id: "M26",
    what: "サブスクの周期無し（1回払い）を合格",
    file: CONFIG,
    find: "  if (!recurring || recurring.interval !== \"month\" || (recurring.interval_count ?? 1) !== 1) {",
    replace: "  if (recurring && (recurring.interval !== \"month\" || (recurring.interval_count ?? 1) !== 1)) { /* MUTANT */",
  },
  {
    id: "M14",
    what: "前払いの recurring 無しだけ見ない",
    file: CONFIG,
    find: "  if (price.recurring) {\n    return { item, status: \"mismatch\", reason: \"recurring\" };\n  }",
    replace: "  /* MUTANT prepaid skip recurring */",
  },
  {
    id: "M15",
    what: "rk だけ外す",
    file: CONFIG,
    find: "  if (/^(sk|rk)_live_/.test(key)) {",
    replace: "  if (/^sk_live_/.test(key)) { /* MUTANT rk live */",
  },
  {
    id: "M16",
    what: "ワイルドカード * を見ない",
    file: CONFIG,
    find: "    if (enabled.has(\"*\")) {\n      return { item, status: \"ok\" };\n    }",
    replace: "    /* MUTANT skip star */",
  },
  {
    id: "M17",
    what: "余分な出来事を不合格にする",
    file: CONFIG,
    find: "    const missingEvent = required.find((eventType) => !enabled.has(eventType));\n    if (missingEvent) {\n      return { item, status: \"mismatch\", reason: \"events_missing\" };\n    }\n    return { item, status: \"ok\" };",
    replace:
      "    const missingEvent = required.find((eventType) => !enabled.has(eventType));\n    if (missingEvent) {\n      return { item, status: \"mismatch\", reason: \"events_missing\" };\n    }\n    if (enabled.size !== required.length) {\n      return { item, status: \"mismatch\", reason: \"events_missing\" }; /* MUTANT extra events */\n    }\n    return { item, status: \"ok\" };",
  },
  {
    id: "M18",
    what: "URL 無しを ok",
    file: CONFIG,
    find: "  if (!targetUrl) {\n    return { item, status: \"not_configured\" };\n  }",
    replace: "  if (!targetUrl) {\n    return { item, status: \"ok\" }; /* MUTANT */\n  }",
  },
  {
    id: "M19",
    what: "サブスクの Stripe 無しを ok",
    file: CONFIG,
    find: "  const stripe = await stripeClientOrNull();\n  if (!stripe) {\n    return { item, status: \"unread\" };\n  }\n  try {\n    const price = await retrievePrice(stripe, priceId);\n    return validateSubscriptionPrice(item, plan, price);",
    replace:
      "  const stripe = await stripeClientOrNull();\n  if (!stripe) {\n    return { item, status: \"ok\" }; /* MUTANT */\n  }\n  try {\n    const price = await retrievePrice(stripe, priceId);\n    return validateSubscriptionPrice(item, plan, price);",
  },
  {
    id: "M20",
    what: "前払いの Stripe 無しを ok",
    file: CONFIG,
    find: "  const stripe = await stripeClientOrNull();\n  if (!stripe) {\n    return { item, status: \"unread\" };\n  }\n  try {\n    const price = await retrievePrice(stripe, priceId);\n    return validatePrepaidPrice(item, pack, price);",
    replace:
      "  const stripe = await stripeClientOrNull();\n  if (!stripe) {\n    return { item, status: \"ok\" }; /* MUTANT */\n  }\n  try {\n    const price = await retrievePrice(stripe, priceId);\n    return validatePrepaidPrice(item, pack, price);",
  },
  {
    id: "M21",
    what: "Webhook の Stripe 無しを ok",
    file: CONFIG,
    find: "  const stripe = await stripeClientOrNull();\n  if (!stripe) {\n    return { item, status: \"unread\" };\n  }\n  try {\n    const endpoints = await listAllWebhookEndpoints(stripe);",
    replace:
      "  const stripe = await stripeClientOrNull();\n  if (!stripe) {\n    return { item, status: \"ok\" }; /* MUTANT */\n  }\n  try {\n    const endpoints = await listAllWebhookEndpoints(stripe);",
  },
  {
    id: "M22",
    what: "サブスク期待額の直書き",
    file: CONFIG,
    find: "  const expectedUsd = BILLING_PLANS[plan].monthlyUsd;",
    replace: "  const expectedUsd = plan === \"pro\" ? 49 : 199; /* MUTANT */",
  },
  {
    id: "M23",
    what: "前払い期待額の直書き",
    file: CONFIG,
    find: "  const expectedUsd = PREPAID_PACKS[pack].usd;",
    replace: "  const expectedUsd = pack === \"pack5\" ? 5 : 20; /* MUTANT */",
  },
  {
    id: "M24",
    what: "リストのカーソルを渡さない",
    file: CONFIG,
    find: "        ...(startingAfter ? { starting_after: startingAfter } : {}),",
    replace: "        /* MUTANT no cursor */",
  },
  {
    id: "M25",
    what: "Webhook 一覧のページ上限を外す",
    file: CONFIG,
    find: "const WEBHOOK_LIST_MAX_PAGES = 20;\n\nasync function listAllWebhookEndpoints(stripe: Stripe): Promise<Stripe.WebhookEndpoint[]> {\n  const out: Stripe.WebhookEndpoint[] = [];\n  let startingAfter: string | undefined;\n  for (let pageNum = 1; pageNum <= WEBHOOK_LIST_MAX_PAGES; pageNum++) {\n    const page = await withStripeTimeout(\n      stripe.webhookEndpoints.list({\n        limit: 100,\n        ...(startingAfter ? { starting_after: startingAfter } : {}),\n      }),\n    );\n    out.push(...page.data);\n    if (!page.has_more || page.data.length === 0) break;\n    if (pageNum === WEBHOOK_LIST_MAX_PAGES) {\n      throw new Error(\"webhook_list_page_limit\");\n    }\n    startingAfter = page.data[page.data.length - 1]!.id;\n  }\n  return out;\n}",
    replace:
      "async function listAllWebhookEndpoints(stripe: Stripe): Promise<Stripe.WebhookEndpoint[]> {\n  const out: Stripe.WebhookEndpoint[] = [];\n  let startingAfter: string | undefined;\n  for (;;) {\n    const page = await withStripeTimeout(\n      stripe.webhookEndpoints.list({\n        limit: 100,\n        ...(startingAfter ? { starting_after: startingAfter } : {}),\n      }),\n    );\n    out.push(...page.data);\n    if (!page.has_more || page.data.length === 0) break;\n    startingAfter = page.data[page.data.length - 1]!.id;\n  }\n  return out;\n} /* MUTANT no page cap */",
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