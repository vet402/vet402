// 名簿が無い時の答えの見本（golden）を、main のソースと枝のソースで同じように集める。
// src/ は枝にしか無い物を import しない。名簿を通す判定は、呼ぶ側が decide として渡す。
export const NO_LIST_BATCH_KEY_ID = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const PAY = "0x0000000000000000000000000000000000000abc";
const PAYER = "0x00000000000000000000000000000000000000bb";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOL_PAY = "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg";
export const NO_LIST_URL = "https://block-list-check.example/weather";
const PAIR = "https://block-list-pair.example/x";
const NO_PAY_TO = "https://block-list-nopay.example/x";
const MISSING = "https://block-list-missing.example/x";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function seed() {
  const { getDb } = await import("@/lib/db/client");
  const schema = await import("@/lib/db/schema");
  const { sql } = await import("drizzle-orm");
  const { resourceId } = await import("@/lib/ids/canonical");
  const { invalidateDecisionCache } = await import("@/lib/decision/decide");
  const db = getDb()!;
  await db.execute(sql`TRUNCATE x402_endpoints, customer_lists, decision_usage_daily, ip_rate_limits RESTART IDENTITY CASCADE`);
  // 返金の読みの到達点は、前の試験ファイルの値が残っていると答えの refunds に出る。
  await db.execute(sql`DELETE FROM indexer_checkpoints WHERE scope = 'payer_refunds:eip155:8453'`);
  await db.execute(sql`DELETE FROM api_keys WHERE id = ${NO_LIST_BATCH_KEY_ID}::uuid OR user_id = ${OWNER}::uuid`);
  await db.execute(sql`DELETE FROM accounts WHERE id = ${OWNER}::uuid`);
  await db.insert(schema.accounts).values({ id: OWNER, email: "batch@example.com", plan: "pro" });
  await db.insert(schema.apiKeys).values({ id: NO_LIST_BATCH_KEY_ID, userId: OWNER, keyHash: "batch-hash", plan: "pro", ownerRelation: "external" });
  const row = (n: number, url: string, network: string, payTo: string | null, rid: string) => ({
    id: id(n),
    resourceKey: `GET ${url}`,
    resourceUrl: url,
    method: "GET",
    network,
    payTo,
    payeeId: payTo ? `${network}:${payTo}` : null,
    priceAmount: "1000",
    status: "active" as const,
    canonicalUrl: url,
    resourceId: rid,
  });
  const pairId = resourceId("GET", PAIR);
  await db.insert(schema.x402Endpoints).values([
    row(1, NO_LIST_URL, "eip155:8453", PAY, resourceId("GET", NO_LIST_URL)),
    row(2, PAIR, "eip155:8453", PAY, pairId),
    row(3, `${PAIR}?chain=solana`, SOL, SOL_PAY, pairId),
    row(4, NO_PAY_TO, "eip155:8453", null, resourceId("GET", NO_PAY_TO)),
  ]);
  invalidateDecisionCache();
}

/** 3つの代替。受取先は EVM・Solana・無し。main の型には payTo が無いが、余分な欄は読まれない。 */
function alternativesIndex() {
  const alt = (n: number, network: string, payTo: string | null) => ({
    endpointId: id(100 + n),
    host: `alt${n}.example`,
    resourceUrl: `https://alt${n}.example/weather`,
    network,
    deliveredCount: 10 - n,
    lastDeliveredAt: "2026-12-20T00:00:00.000Z",
    recommendation: "ALLOW",
    schemaHash: null,
    categoryKey: "weather",
    inputShapeHash: null,
    payTo,
  });
  return {
    as_of: "2026-12-20T00:00:00.000Z",
    rows: [alt(1, SOL, SOL_PAY), alt(2, "eip155:8453", null), alt(3, "eip155:8453", "0x0000000000000000000000000000000000000a11")],
  };
}

export async function captureNoListMouths(
  extraDeps: Record<string, unknown>,
  decidePayer: (deps: never, input: never, ref: never) => Promise<unknown>,
  decidePayee: (deps: never, input: never, ref: never) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  await seed();
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const { checkSeller, safePayPlanOf } = await import("@/lib/mcp/tools");
  const { handleCheck } = await import("@/lib/api/check-handler");
  const { handleCheckBatch } = await import("@/lib/api/check-batch-handler");
  const { handlePresign } = await import("@/lib/api/presign-handler");
  const cache = await import("@/lib/api/check-seller-cache");
  cache.__resetCheckSellerLatencyHelpersForTests();
  cache.__setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);

  const deps = { ...mcpDeps(), captureUsageNetwork: () => {}, ...extraDeps } as ReturnType<typeof mcpDeps>;
  const withAlternatives = {
    ...deps,
    verdictAlternativesIndex: async () => alternativesIndex(),
    verdictAlternativesGate: { isConfirmed: () => true, request: () => {} },
  } as unknown as typeof deps;

  const out: Record<string, unknown> = {};
  const scenes: { name: string; url: string; network?: string; deps?: typeof deps }[] = [
    { name: "base", url: NO_LIST_URL },
    { name: "alternatives", url: NO_LIST_URL, deps: withAlternatives },
    { name: "solana_sibling", url: PAIR },
    { name: "network_unmatched", url: PAIR, network: "eip155:42220" },
    { name: "no_pay_to", url: NO_PAY_TO },
    { name: "not_in_catalog", url: MISSING },
  ];
  for (const s of scenes) {
    const d = s.deps ?? deps;
    const network: Record<string, string> = s.network ? { network: s.network } : {};
    const seller = await checkSeller(d, { url: s.url, method: "GET", ...network } as never);
    const qs = new URLSearchParams({ url: s.url, method: "GET", ...network });
    const json = async (res: Response | Promise<Response>) => {
      const r = await res;
      return { status: r.status, body: await r.json() };
    };
    const post = (path: string, body: unknown) =>
      new Request(`https://vet402.com${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    out[s.name] = {
      check_x402_seller: seller,
      safe_pay_plan: safePayPlanOf(s.url, seller),
      check: await json(handleCheck(new Request(`https://vet402.com/api/v1/check?${qs}`), d)),
      batch: await json(
        handleCheckBatch(post("/api/v1/check/batch", { items: [{ url: s.url, ...network }] }), { apiKeyId: NO_LIST_BATCH_KEY_ID, plan: "pro" } as never, d),
      ),
      presign: await json(
        handlePresign(
          post("/api/v1/check/presign", {
            challenge: {
              x402Version: 2,
              resource: { url: s.url, mimeType: "application/json" },
              accepts: [
                { scheme: "exact", network: s.network ?? "eip155:8453", payTo: PAY, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "1000" },
              ],
            },
            url: s.url,
            method: "GET",
          }),
          d,
        ),
      ),
    };
  }
  const ref = (await deps.resolve(NO_LIST_URL, { method: "GET" })).resource!;
  out.decision_payer = await decidePayer(deps as never, { role: "payer", observatoryId: ref.observatory_id, skipScore: true } as never, ref as never);
  out.decision_payee = await decidePayee(
    deps as never,
    { role: "payee", observatoryId: ref.observatory_id, payerId: `eip155:8453:${PAYER}` } as never,
    ref as never,
  );
  cache.__setCheckSellerCacheForTests(null);
  return out;
}
