// origin/main と block-list を同じ偽 DB・同じ seed で動かし、名簿なしの応答を固定する。
// 実行: TEST_DATABASE_URL=postgres://localhost/vouch_blk ./node_modules/.bin/tsx tests/fixtures/block-list-no-list-golden/generate-golden.mts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { stableJson } from "../../helpers/block-list-golden";

const dir = path.dirname(fileURLToPath(import.meta.url));
const originMainCommit = execSync("git rev-parse origin/main", { encoding: "utf8" }).trim();

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  console.error("TEST_DATABASE_URL required");
  process.exit(1);
}

process.env.DATABASE_URL = TEST_DB;
process.env.DECISION_KEYLESS_READ = "1";
delete process.env.KEYLESS_DAILY_X402;

const PAY = "0x0000000000000000000000000000000000000abc";
const payeeId = `eip155:8453:${PAY}`;
const URL = "https://block-list-check.example/x";
const LISTING_OBS_ID = "00000000-0000-4000-8000-000000000001";

const BATCH_KEY_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_OWNER = "22222222-2222-4222-8222-222222222222";

async function seed() {
  const { getDb } = await import("@/lib/db/client");
  const schema = await import("@/lib/db/schema");
  const { sql } = await import("drizzle-orm");
  const { resourceId } = await import("@/lib/ids/canonical");
  const { invalidateDecisionCache } = await import("@/lib/decision/decide");
  const db = getDb()!;
  const rid = resourceId("GET", URL);
  await db.execute(
    sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`,
  );
  await db.execute(
    sql`DELETE FROM api_keys WHERE id = ${BATCH_KEY_ID}::uuid OR user_id = ${BATCH_OWNER}::uuid`,
  );
  await db.execute(sql`DELETE FROM accounts WHERE id = ${BATCH_OWNER}::uuid`);
  await db.insert(schema.accounts).values({ id: BATCH_OWNER, email: "batch@example.com", plan: "pro" });
  await db.insert(schema.apiKeys).values({
    id: BATCH_KEY_ID,
    userId: BATCH_OWNER,
    keyHash: "batch-hash",
    plan: "pro",
    ownerRelation: "external",
  });
  await db.insert(schema.x402Endpoints).values({
    id: LISTING_OBS_ID,
    resourceKey: `GET ${URL}`,
    resourceUrl: URL,
    method: "GET",
    network: "eip155:8453",
    payTo: PAY,
    payeeId,
    priceAmount: "1000",
    status: "active",
    canonicalUrl: URL,
    resourceId: rid,
  });
  invalidateDecisionCache();
  return rid;
}

async function captureMouths() {
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const { checkSeller, safePayPlanOf } = await import("@/lib/mcp/tools");
  const { handleCheck } = await import("@/lib/api/check-handler");
  const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
  const { handlePresign } = await import("@/lib/api/presign-handler");
  const { decidePayerWithManualList, decidePayeeWithManualList, ManualListLookupSession } = await import(
    "@/lib/decision/manual-list-enforce",
  );
  const { __setCheckSellerCacheForTests, __resetCheckSellerLatencyHelpersForTests } = await import(
    "@/lib/api/check-seller-cache",
  );
  const passthrough = ((fn: () => Promise<unknown>) => async () => fn()) as NonNullable<
    Parameters<typeof __setCheckSellerCacheForTests>[0]
  >;
  __resetCheckSellerLatencyHelpersForTests();
  __setCheckSellerCacheForTests(passthrough);
  const cap = () => {};
  const session = new ManualListLookupSession();
  const deps = { ...mcpDeps(), manualListSession: session, captureUsageNetwork: cap };
  const input = { url: URL, method: "GET" as const };

  const sellerNeutral = await checkSeller(deps, input);
  const safePayPlan = safePayPlanOf(URL, sellerNeutral);
  const checkSellerOut = sellerNeutral;

  const checkRes = await handleCheck(
    new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}&method=GET`),
    deps,
  );
  const checkJson = await checkRes.json();

  const batchRes = await handleCheckBatch(
    new Request("https://vet402.com/api/v1/check/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ url: URL }] }),
    }),
    { apiKeyId: BATCH_KEY_ID, plan: "pro" },
    deps,
  );
  const batchJson = await batchRes.json();

  const challenge = {
    x402Version: 2,
    resource: { url: URL, mimeType: "application/json" },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        payTo: PAY,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        amount: "1000",
      },
    ],
  };
  const presignRes = await handlePresign(
    new Request("https://vet402.com/api/v1/check/presign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge, url: URL, method: "GET" }),
    }),
    deps,
  );
  const presignJson = await presignRes.json();

  const resolved = await deps.resolve(URL, { method: "GET" });
  const ref = resolved.resource!;
  const payerDec = await decidePayerWithManualList(
    deps.decide,
    { role: "payer", observatoryId: ref.observatory_id, skipScore: true },
    { apiKeyId: undefined, resource: ref, session },
  );
  const payeeDec = await decidePayeeWithManualList(
    deps.decide,
    {
      role: "payee",
      observatoryId: ref.observatory_id,
      payerId: "eip155:8453:0x00000000000000000000000000000000000000bb",
    },
    {
      apiKeyId: undefined,
      payerWallet: "0x00000000000000000000000000000000000000bb",
      resource: ref,
      session,
    },
  );

  __setCheckSellerCacheForTests(null);

  return {
    check_x402_seller: checkSellerOut,
    safe_pay_plan: safePayPlan,
    check: checkJson,
    batch: batchJson,
    presign: presignJson,
    decision_payer: payerDec,
    decision_payee: payeeDec,
  };
}

const rid = await seed();
const mouths = await captureMouths();
const golden = {
  originMainCommit,
  resourceId: rid,
  url: URL,
  mouths,
};
fs.writeFileSync(path.join(dir, "golden.json"), `${JSON.stringify(golden, null, 2)}\n`, "utf8");
console.log(stableJson(mouths).slice(0, 120) + "…");
process.exit(0);