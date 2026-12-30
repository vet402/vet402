// decision_log_entries: five keyed API routes, usage parity, URL storage, revoke races.
// Run: createdb -T vouch_test declog1 && psql -q -v ON_ERROR_STOP=1 declog1 -f scripts/sql/2026-12-19-price-reference-capability-tags.sql
//      TEST_DATABASE_URL=postgres://localhost/declog1 npx tsx --test --test-force-exit --test-concurrency=1 tests/decision-log.pg.test.ts
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import postgres from "postgres";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SCORED_AT = "2026-12-30T15:00:00.000Z";
const CELO_RESOURCE = "https://declog-celo.example/api";
const BASE_ACCEPT = {
  amount: "1000",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  network: "eip155:8453",
  payTo: "0x" + "22".repeat(20),
};
const CELO_ACCEPT = { amount: "1000", asset: "0x" + "ce".repeat(20), network: "eip155:42220", payTo: "0x" + "11".repeat(20) };

function rowsOf<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  const rows = (raw as { rows?: unknown[] })?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

async function applySql(file: string) {
  execFileSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], { stdio: "pipe" });
}

async function applyDecisionLogSql() {
  for (const f of [
    "2026-10-26-decision-usage-chain.sql",
    "2026-12-24-hook-usage-daily.sql",
    "2026-12-29-batch-usage-count.sql",
    "2026-12-30-decision-log.sql",
  ]) {
    await applySql(f);
  }
}

type Db = NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>;

async function entryCount(db: Db, keyId?: string) {
  const q =
    keyId === undefined
      ? sql`SELECT count(*)::int AS n FROM decision_log_entries`
      : sql`SELECT count(*)::int AS n FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`;
  return Number(rowsOf<{ n: number }>(await db.execute(q))[0]?.n ?? 0);
}

async function celoUsagePlusHooks(db: Db, keyId: string) {
  const usage = Number(
    rowsOf<{ n: string }>(
      await db.execute(sql`
        SELECT (coalesce(sum(count),0) + coalesce(sum(batch_count),0))::text AS n
          FROM decision_usage_daily WHERE api_key_id = ${keyId}::uuid AND chain = 'eip155:42220'
      `),
    )[0]?.n ?? "0",
  );
  const hooks = Number(
    rowsOf<{ n: string }>(
      await db.execute(sql`SELECT coalesce(sum(count),0)::text AS n FROM hook_usage_daily WHERE api_key_id = ${keyId}::uuid AND chain = 'eip155:42220'`),
    )[0]?.n ?? "0",
  );
  return usage + hooks;
}

function celoCacheResult(payTo = CELO_ACCEPT.payTo, canonicalUrl?: string) {
  return {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    reasons: [],
    facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, last_attempt_at: null } },
    evidence: [],
    rules_version: "test",
    degraded: false,
    evidence_age: null,
    scoredAt: SCORED_AT,
    freshness: { l0: null, l1: null, l2: null },
    spending_halted: false,
    not_in_catalog: false,
    verified_terms: {
      purchase_id: "celo-p1",
      pay_to: payTo,
      asset: CELO_ACCEPT.asset,
      amount: CELO_ACCEPT.amount,
      decimals: 6,
      network: "eip155:42220",
      scheme: "exact",
      protocol: "x402",
      verified_at: SCORED_AT,
    },
    verified_pay_to_by_network: [{ network: "eip155:42220", pay_to: payTo, purchase_id: "celo-p1", verified_at: SCORED_AT }],
    refunds: null,
    alternatives: [],
    ...(canonicalUrl !== undefined ? { canonical_url: canonicalUrl } : { canonical_url: CELO_RESOURCE }),
  };
}

type RouteFixture = {
  db: Db;
  keyId: string;
  secret: string;
  listUrl: string;
  resourceId: string;
  obsId: string;
  drain: () => Promise<void>;
  consent: () => Promise<void>;
  ipSeq: { n: number };
};

async function setupRouteFixture(t: { after: (fn: () => void) => void }): Promise<RouteFixture> {
  const { getDb } = await import("@/lib/db/client");
  const { createApiKey } = await import("@/lib/db/api-keys");
  const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
  const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
  const { decisionCache } = await import("@/lib/decision/cache");
  const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
  const { DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");

  const db = getDb()!;
  const schemaReady = rowsOf<{ entries: boolean; usage: boolean }>(
    await db.execute(sql`
      SELECT
        to_regclass('public.decision_log_entries') IS NOT NULL AS entries,
        to_regclass('public.decision_usage_daily') IS NOT NULL AS usage
    `),
  )[0];
  if (!schemaReady?.entries || !schemaReady?.usage) {
    await applyDecisionLogSql();
  }
  await db.execute(
    sql`TRUNCATE decision_log_entries, decision_log_consents, decision_usage_daily, hook_usage_daily, x402_endpoints, x402_catalog_snapshots CASCADE`,
  );

  await syncCatalog({
    fetchResult: {
      items: [
        parseCatalogItem({
          resource: CELO_RESOURCE,
          accepts: [CELO_ACCEPT],
          extensions: { bazaar: { info: { input: { method: "GET" } } } },
        }),
      ],
      totalCount: 1,
      fetchedCount: 1,
      complete: true,
    },
    today: "2026-12-30",
  });
  const row = rowsOf<{ id: string; canonical_url: string; resource_id: string }>(
    await db.execute(sql`SELECT id::text AS id, canonical_url, resource_id::text AS resource_id FROM x402_endpoints WHERE resource_url = ${CELO_RESOURCE}`),
  )[0]!;
  const { id: keyId, key: secret } = await createApiKey({ plan: "pro", name: "declog-routes", ownerRelation: "external" });

  const result = celoCacheResult();
  for (const halt of [0, 1]) {
    decisionCache.set(`${row.id}|payer|-|0|0|${halt}`, { result: result as never, expiresAt: Date.now() + 120_000 });
    decisionCache.set(`${row.id}|payer|-|0|0|noscore|${halt}`, { result: result as never, expiresAt: Date.now() + 120_000 });
  }

  const pending: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => pending.push(task));
  const ipSeq = { n: 40 };
  t.after(() => {
    setAfterResponseSchedulerForTest(null);
    decisionCache.clear();
    void import("@/lib/mcp/deps").then((m) => m.setMcpDepsForTest(null));
    void import("@/lib/api/check-seller-cache").then((m) => m.__setCheckSellerCacheForTests(null));
  });

  return {
    db,
    keyId,
    secret,
    listUrl: String(row.canonical_url),
    resourceId: String(row.resource_id),
    obsId: String(row.id),
    drain: async () => {
      while (pending.length) await pending.shift()!();
    },
    consent: async () => {
      await db.execute(sql`
        INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url)
        VALUES (${keyId}::uuid, ${DECISION_LOG_CHAIN}, now(), 'https://example.com/consent')
        ON CONFLICT (api_key_id) DO NOTHING
      `);
    },
    ipSeq,
  };
}

function authHeaders(secret: string, ipSeq: { n: number }, extra: Record<string, string> = {}) {
  return {
    authorization: `Bearer ${secret}`,
    "x-forwarded-for": `198.51.100.${++ipSeq.n}`,
    "user-agent": "curl/8.0.0",
    ...extra,
  };
}

if (!TEST_DB) {
  test("decision-log (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "decision-log-pepper";

  describe("decision log routes", { concurrency: 1 }, async () => {
    const FIXED_NOW = Date.parse("2026-12-30T15:00:00.000Z");

    test("five keyed routes: consent, Celo, Base, replay, and no-log outcomes", async (t) => {
      const fx = await setupRouteFixture(t);
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
      const { GET: resourceGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
      const { POST: batchPOST } = await import("@/app/api/v1/check/batch/route");
      const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
      const { handlePresign } = await import("@/lib/api/presign-handler");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");

      const batchDeps = {
        now: () => new Date(SCORED_AT),
        resolve: async (q: string) => {
          if (
            q !== fx.listUrl &&
            q !== CELO_RESOURCE &&
            !q.includes("declog-base.example") &&
            !q.startsWith("https://shop.declog.example")
          ) {
            return null;
          }
          return { resource: { observatory_id: fx.obsId, canonical_url: q, method: "GET" }, endpoints: [] };
        },
        decide: async () => celoCacheResult(CELO_ACCEPT.payTo, fx.listUrl),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      };

      const presignBody = () => ({
        challenge: { x402Version: 2, resource: { url: fx.listUrl, method: "GET" }, accepts: [CELO_ACCEPT] },
        selected_network: "eip155:42220",
      });

      const depsForUrl = (url: string) =>
        url.includes("declog-missing.example")
          ? {
              ...batchDeps,
              resolve: async () => ({ resource: null, endpoints: [] }),
            }
          : batchDeps;

      const callCheck = async (url: string, extra: Record<string, string> = {}) => {
        if (url.includes("declog-missing.example")) {
          setMcpDepsForTest(depsForUrl(url) as never);
          __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
        }
        const res = await checkGET(new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(url)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq, extra) }));
        await fx.drain();
        return res;
      };
      const callDecision = async (url: string, extra: Record<string, string> = {}) => {
        if (url.includes("declog-missing.example")) {
          setMcpDepsForTest(depsForUrl(url) as never);
          __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
        }
        const res = await decisionGET(new NextRequest(`http://localhost/api/v1/decision?url=${encodeURIComponent(url)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq, extra) }));
        await fx.drain();
        return res;
      };
      const callResource = async (extra: Record<string, string> = {}) => {
        const res = await resourceGET(
          new NextRequest(`http://localhost/api/v1/resources/${fx.resourceId}/decision?role=payer`, { headers: authHeaders(fx.secret, fx.ipSeq, extra) }),
          { params: Promise.resolve({ resourceId: fx.resourceId }) },
        );
        await fx.drain();
        return res;
      };
      const callBatch = async () => {
        setMcpDepsForTest(batchDeps as never);
        __setCheckSellerCacheForTests(null);
        const res = await batchPOST(
          new NextRequest("https://vet402.com/api/v1/check/batch", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
            body: JSON.stringify({ items: [{ url: fx.listUrl }] }),
          }),
        );
        await fx.drain();
        setMcpDepsForTest(null);
        return res;
      };
      const callPresign = async () => {
        setMcpDepsForTest({
          ...batchDeps,
          decide: async () => ({ ...celoCacheResult(), canonical_url: fx.listUrl }),
        } as never);
        __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
        const res = await handleKeylessCheckRoute(
          new NextRequest("https://vet402.com/api/v1/check/presign?network=celo", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
            body: JSON.stringify(presignBody()),
          }),
          "rest:presign",
          (r, d) => handlePresign(r, d),
        );
        await fx.drain();
        setMcpDepsForTest(null);
        __setCheckSellerCacheForTests(null);
        return res;
      };

      const BASE_RESOURCE = "https://declog-base.example/api";
      const { syncCatalog: syncCatalogBase } = await import("@/lib/observatory/catalog-sync");
      const { parseCatalogItem: parseBase } = await import("@/lib/observatory/catalog-source");
      await syncCatalogBase({
        fetchResult: {
          items: [
            parseBase({
              resource: BASE_RESOURCE,
              accepts: [BASE_ACCEPT],
              extensions: { bazaar: { info: { input: { method: "GET" } } } },
            }),
          ],
          totalCount: 1,
          fetchedCount: 1,
          complete: true,
        },
        today: "2026-12-30",
      });
      const baseRow = rowsOf<{ canonical_url: string; resource_id: string }>(
        await fx.db.execute(sql`SELECT canonical_url, resource_id::text AS resource_id FROM x402_endpoints WHERE resource_url = ${BASE_RESOURCE}`),
      )[0]!;
      const baseUrl = String(baseRow.canonical_url);
      const baseResourceId = String(baseRow.resource_id);

      const mouths = [
        { name: "check", run: (extra: Record<string, string> = {}) => callCheck(fx.listUrl, extra) },
        { name: "decision", run: (extra: Record<string, string> = {}) => callDecision(fx.listUrl, extra) },
        { name: "resource_decision", run: (extra: Record<string, string> = {}) => callResource(extra) },
        { name: "batch", run: (_extra: Record<string, string> = {}) => callBatch() },
        { name: "presign", run: (_extra: Record<string, string> = {}) => callPresign() },
      ] as const;

      const baseMouth = {
        check: () =>
          checkGET(
            new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(baseUrl)}&network=base`, {
              headers: authHeaders(fx.secret, fx.ipSeq),
            }),
          ),
        decision: () =>
          decisionGET(
            new NextRequest(`http://localhost/api/v1/decision?url=${encodeURIComponent(baseUrl)}&network=base`, {
              headers: authHeaders(fx.secret, fx.ipSeq),
            }),
          ),
        resource_decision: () =>
          resourceGET(
            new NextRequest(`http://localhost/api/v1/resources/${baseResourceId}/decision?role=payer`, {
              headers: authHeaders(fx.secret, fx.ipSeq),
            }),
            { params: Promise.resolve({ resourceId: baseResourceId }) },
          ),
        batch: async () => {
          const baseOut = {
            recommendation: "ALLOW",
            not_in_catalog: false,
            canonical_url: baseUrl,
            reason_codes: ["l0_pass"],
            reasons: [],
            facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, last_attempt_at: null } },
            evidence: [],
            rules_version: "test",
            degraded: false,
            evidence_age: null,
            scoredAt: SCORED_AT,
            freshness: { l0: null, l1: null, l2: null },
            spending_halted: false,
            verified_terms: {
              purchase_id: "base-p1",
              pay_to: BASE_ACCEPT.payTo,
              asset: BASE_ACCEPT.asset,
              amount: BASE_ACCEPT.amount,
              decimals: 6,
              network: "eip155:8453",
              scheme: "exact",
              protocol: "x402",
              verified_at: SCORED_AT,
            },
            verified_pay_to_by_network: [
              { network: "eip155:8453", pay_to: BASE_ACCEPT.payTo, purchase_id: "base-p1", verified_at: SCORED_AT },
            ],
            refunds: null,
            alternatives: [],
          };
          setMcpDepsForTest({ ...batchDeps, decide: async () => baseOut } as never);
          const res = await batchPOST(
            new NextRequest("https://vet402.com/api/v1/check/batch", {
              method: "POST",
              headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
              body: JSON.stringify({ items: [{ url: baseUrl }] }),
            }),
          );
          setMcpDepsForTest(batchDeps as never);
          return res;
        },
        presign: async () => {
          const baseOut = {
            recommendation: "ALLOW",
            not_in_catalog: false,
            canonical_url: baseUrl,
            reason_codes: ["l0_pass"],
            reasons: [],
            facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, last_attempt_at: null } },
            evidence: [],
            rules_version: "test",
            degraded: false,
            evidence_age: null,
            scoredAt: SCORED_AT,
            freshness: { l0: null, l1: null, l2: null },
            spending_halted: false,
            verified_terms: {
              purchase_id: "base-p1",
              pay_to: BASE_ACCEPT.payTo,
              asset: BASE_ACCEPT.asset,
              amount: BASE_ACCEPT.amount,
              decimals: 6,
              network: "eip155:8453",
              scheme: "exact",
              protocol: "x402",
              verified_at: SCORED_AT,
            },
            verified_pay_to_by_network: [
              { network: "eip155:8453", pay_to: BASE_ACCEPT.payTo, purchase_id: "base-p1", verified_at: SCORED_AT },
            ],
            refunds: null,
            alternatives: [],
          };
          setMcpDepsForTest({ ...batchDeps, decide: async () => baseOut } as never);
          const res = await handleKeylessCheckRoute(
            new NextRequest("https://vet402.com/api/v1/check/presign?network=base", {
              method: "POST",
              headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
              body: JSON.stringify({
                challenge: { x402Version: 2, resource: { url: baseUrl, method: "GET" }, accepts: [BASE_ACCEPT] },
                selected_network: "eip155:8453",
              }),
            }),
            "rest:presign",
            (r, d) => handlePresign(r, d),
          );
          setMcpDepsForTest(batchDeps as never);
          return res;
        },
      } as const;

      for (const mouth of mouths) {
        await fx.db.execute(sql`TRUNCATE decision_log_entries, decision_log_consents`);
        const before = await entryCount(fx.db, fx.keyId);
        assert.equal(before, 0);
        const noConsent = await mouth.run();
        assert.equal(noConsent.status, 200, mouth.name);
        assert.equal(await entryCount(fx.db, fx.keyId), 0, `${mouth.name} without consent`);
        await fx.consent();
        const celo = await mouth.run();
        assert.equal(celo.status, 200, mouth.name);
        assert.equal(await entryCount(fx.db, fx.keyId), 1, `${mouth.name} with consent on Celo`);
        const beforeBase = await entryCount(fx.db, fx.keyId);
        const baseRes = await baseMouth[mouth.name]();
        await fx.drain();
        assert.equal(baseRes.status, 200, `${mouth.name} base`);
        assert.equal(await entryCount(fx.db, fx.keyId), beforeBase, `${mouth.name} after Base does not add Celo row`);
      }

      await fx.db.execute(sql`TRUNCATE decision_log_entries`);
      await fx.consent();
      const idemReplay = `declog-replay-resource-${randomUUID()}`;
      const replayFirst = await callResource({ "idempotency-key": idemReplay });
      assert.equal(replayFirst.status, 200, "resource_decision replay first");
      assert.equal(await entryCount(fx.db, fx.keyId), 1);
      const replaySecond = await callResource({ "idempotency-key": idemReplay });
      assert.equal(replaySecond.status, 200, "resource_decision replay second");
      assert.equal(replaySecond.headers.get("Idempotent-Replay"), "true", "only resource_decision sets Idempotent-Replay");
      assert.equal(await entryCount(fx.db, fx.keyId), 1, "resource_decision replay");

      await fx.db.execute(sql`TRUNCATE decision_log_entries, decision_log_consents`);
      await fx.consent();
      setMcpDepsForTest(batchDeps as never);
      __setCheckSellerCacheForTests(null);
      const noRow = async (name: string, res: Response) => {
        await fx.drain();
        assert.equal(await entryCount(fx.db, fx.keyId), 0, name);
        return res;
      };
      const missingCheck = await noRow("check missing", await callCheck("https://declog-missing.example/nope"));
      assert.equal(missingCheck.status, 200);
      assert.equal((await missingCheck.json()).not_in_catalog, true);
      const badCheck = await noRow("check 400", await callCheck("http://insecure.example/x"));
      assert.equal(badCheck.status, 400);
      const missingDecision = await noRow("decision missing", await callDecision("https://declog-missing.example/nope"));
      assert.equal(missingDecision.status, 200);
      assert.equal((await missingDecision.json()).not_in_catalog, true);
      const badDecision = await noRow("decision 400", await callDecision("http://insecure.example/x"));
      assert.equal(badDecision.status, 400);
      const missingResourceId = "0".repeat(64);
      const missingResource = await noRow(
        "resource 404",
        await resourceGET(
          new NextRequest(`http://localhost/api/v1/resources/${missingResourceId}/decision?role=payer`, {
            headers: authHeaders(fx.secret, fx.ipSeq),
          }),
          { params: Promise.resolve({ resourceId: missingResourceId }) },
        ),
      );
      assert.equal(missingResource.status, 404);
      const badBatch = await noRow(
        "batch 400",
        await batchPOST(
          new NextRequest("https://vet402.com/api/v1/check/batch", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
            body: JSON.stringify({}),
          }),
        ),
      );
      assert.equal(badBatch.status, 400);
      const badPresign = await noRow(
        "presign 400",
        await handleKeylessCheckRoute(
          new NextRequest("https://vet402.com/api/v1/check/presign?network=celo", {
            method: "POST",
            headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
            body: "{}",
          }),
          "rest:presign",
          (r, d) => handlePresign(r, d),
        ),
      );
      assert.equal(badPresign.status, 400);
      await fx.drain();
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    });

    test("twenty mixed route calls: Celo usage plus hooks equals decision_log_entries", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
      const { GET: resourceGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
      const { POST: batchPOST } = await import("@/app/api/v1/check/batch/route");
      const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
      const { handlePresign } = await import("@/lib/api/presign-handler");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");

      let decideCanon = fx.listUrl;
      const batchDeps = {
        now: () => new Date(SCORED_AT),
        resolve: async (q: string) => ({
          resource: { observatory_id: fx.obsId, canonical_url: q, method: "GET" },
          endpoints: [],
        }),
        decide: async () => celoCacheResult(CELO_ACCEPT.payTo, decideCanon),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      };
      setMcpDepsForTest(batchDeps as never);
      __setCheckSellerCacheForTests(null);
      t.after(() => {
        setMcpDepsForTest(null);
        __setCheckSellerCacheForTests(null);
      });

      let batchSeq = 0;
      const plan: Array<() => Promise<void>> = [];
      for (let i = 0; i < 20; i++) {
        const mouth = i % 5;
        if (mouth === 0) {
          plan.push(async () => {
            await checkGET(
              new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(fx.listUrl)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
            );
            await fx.drain();
          });
        } else if (mouth === 1) {
          plan.push(async () => {
            await decisionGET(
              new NextRequest(`http://localhost/api/v1/decision?url=${encodeURIComponent(fx.listUrl)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
            );
            await fx.drain();
          });
        } else if (mouth === 2) {
          plan.push(async () => {
            await resourceGET(
              new NextRequest(`http://localhost/api/v1/resources/${fx.resourceId}/decision?role=payer`, {
                headers: authHeaders(fx.secret, fx.ipSeq, { "idempotency-key": `mix-${i}` }),
              }),
              { params: Promise.resolve({ resourceId: fx.resourceId }) },
            );
            await fx.drain();
          });
        } else if (mouth === 3) {
          const u = `https://declog-mix-batch-${batchSeq++}.example/`;
          plan.push(async () => {
            decideCanon = u;
            await batchPOST(
              new NextRequest("https://vet402.com/api/v1/check/batch", {
                method: "POST",
                headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
                body: JSON.stringify({ items: [{ url: u }] }),
              }),
            );
            await fx.drain();
          });
        } else {
          plan.push(async () => {
            const u = `https://declog-mix-presign-${i}.example/`;
            setMcpDepsForTest({ ...batchDeps, decide: async () => ({ ...celoCacheResult(), canonical_url: u }) } as never);
            await handleKeylessCheckRoute(
              new NextRequest("https://vet402.com/api/v1/check/presign?network=celo", {
                method: "POST",
                headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
              body: JSON.stringify({
                challenge: { x402Version: 2, resource: { url: fx.listUrl, method: "GET" }, accepts: [CELO_ACCEPT] },
                selected_network: "eip155:42220",
              }),
            }),
            "rest:presign",
            (r, d) => handlePresign(r, d),
          );
          await fx.drain();
            setMcpDepsForTest(batchDeps as never);
          });
        }
      }
      for (const step of plan) await step();
      const rows = await entryCount(fx.db, fx.keyId);
      assert.ok(rows > 0, "mixed route calls should write at least one entry");
      assert.equal(await celoUsagePlusHooks(fx.db, fx.keyId), rows);
    });

    test("without consent Celo usage still increments but decision_log stays empty", async (t) => {
      const fx = await setupRouteFixture(t);
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const usageBefore = await celoUsagePlusHooks(fx.db, fx.keyId);
      await checkGET(
        new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(fx.listUrl)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
      );
      await fx.drain();
      assert.equal(await celoUsagePlusHooks(fx.db, fx.keyId), usageBefore + 1);
      assert.equal(await entryCount(fx.db, fx.keyId), 0);
    });

    test("missing decision_log tables and failed inserts leave HTTP status and body unchanged", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { GET: decisionGET } = await import("@/app/api/v1/decision/route");
      const { GET: resourceGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
      const { POST: batchPOST } = await import("@/app/api/v1/check/batch/route");
      const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
      const { handlePresign } = await import("@/lib/api/presign-handler");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");

      const batchDeps = {
        now: () => new Date(SCORED_AT),
        resolve: async (q: string) => ({ resource: { observatory_id: fx.obsId, canonical_url: q, method: "GET" }, endpoints: [] }),
        decide: async () => celoCacheResult(CELO_ACCEPT.payTo, fx.listUrl),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      };
      setMcpDepsForTest(batchDeps as never);
      __setCheckSellerCacheForTests(null);
      t.after(() => {
        setMcpDepsForTest(null);
        __setCheckSellerCacheForTests(null);
      });

      const strip = (h: Headers) =>
        [...h.entries()].filter(([k]) => !/ratelimit/i.test(k.toLowerCase()) && k.toLowerCase() !== "server-timing");

      const mouthCalls = {
        check: () =>
          checkGET(
            new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(fx.listUrl)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
          ),
        decision: () =>
          decisionGET(
            new NextRequest(`http://localhost/api/v1/decision?url=${encodeURIComponent(fx.listUrl)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
          ),
        resource_decision: () =>
          resourceGET(
            new NextRequest(`http://localhost/api/v1/resources/${fx.resourceId}/decision?role=payer`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
            { params: Promise.resolve({ resourceId: fx.resourceId }) },
          ),
        batch: () =>
          batchPOST(
            new NextRequest("https://vet402.com/api/v1/check/batch", {
              method: "POST",
              headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
              body: JSON.stringify({ items: [{ url: fx.listUrl }] }),
            }),
          ),
        presign: () =>
          handleKeylessCheckRoute(
            new NextRequest("https://vet402.com/api/v1/check/presign?network=celo", {
              method: "POST",
              headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
              body: JSON.stringify({
                challenge: { x402Version: 2, resource: { url: fx.listUrl, method: "GET" }, accepts: [CELO_ACCEPT] },
                selected_network: "eip155:42220",
              }),
            }),
            "rest:presign",
            (r, d) => handlePresign(r, d),
          ),
      } as const;

      const baselines: Record<string, { status: number; body: unknown; headers: [string, string][] }> = {};
      for (const [name, call] of Object.entries(mouthCalls)) {
        const res = await call();
        baselines[name] = {
          status: res.status,
          body: await res.json().catch(() => null),
          headers: strip(res.headers),
        };
        await fx.drain();
      }

      await fx.db.execute(sql`ALTER TABLE decision_log_entries RENAME TO declog_entries_absent`);
      await fx.db.execute(sql`ALTER TABLE decision_log_consents RENAME TO declog_consents_absent`);
      t.after(async () => {
        await fx.db.execute(sql`ALTER TABLE IF EXISTS declog_entries_absent RENAME TO decision_log_entries`);
        await fx.db.execute(sql`ALTER TABLE IF EXISTS declog_consents_absent RENAME TO decision_log_consents`);
      });
      for (const [name, call] of Object.entries(mouthCalls)) {
        const res = await call();
        const body = await res.json().catch(() => null);
        await fx.drain();
        const base = baselines[name]!;
        assert.equal(res.status, base.status, `${name} no-table status`);
        const row = body as { recommendation?: unknown; not_in_catalog?: unknown; canonical_url?: unknown } | null;
        const baseRow = base.body as { recommendation?: unknown; not_in_catalog?: unknown; canonical_url?: unknown } | null;
        if (row && baseRow) {
          assert.equal(row.recommendation, baseRow.recommendation, `${name} recommendation`);
          assert.equal(row.not_in_catalog, baseRow.not_in_catalog, `${name} not_in_catalog`);
          if ("canonical_url" in baseRow) assert.equal(row.canonical_url, baseRow.canonical_url, `${name} canonical_url`);
        }
        assert.equal(res.headers.get("vet402-signature"), base.headers.find(([k]) => k === "vet402-signature")?.[1] ?? null, `${name} vet402-signature`);
      }

      await fx.db.execute(sql`ALTER TABLE declog_entries_absent RENAME TO decision_log_entries`);
      await fx.db.execute(sql`ALTER TABLE declog_consents_absent RENAME TO decision_log_consents`);
      await fx.consent();
      await fx.db.execute(sql`
        CREATE OR REPLACE FUNCTION declog_refuse_insert() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'declog insert refused'; END $$`);
      await fx.db.execute(sql`DROP TRIGGER IF EXISTS declog_refuse ON decision_log_entries`);
      await fx.db.execute(sql`CREATE TRIGGER declog_refuse BEFORE INSERT ON decision_log_entries FOR EACH ROW EXECUTE FUNCTION declog_refuse_insert()`);
      t.after(async () => {
        await fx.db.execute(sql`DROP TRIGGER IF EXISTS declog_refuse ON decision_log_entries`);
        await fx.db.execute(sql`DROP FUNCTION IF EXISTS declog_refuse_insert()`);
      });
      for (const [name, call] of Object.entries(mouthCalls)) {
        const res = await call();
        const body = await res.json().catch(() => null);
        await fx.drain();
        const base = baselines[name]!;
        assert.equal(res.status, base.status, `${name} trigger status`);
        const row = body as { recommendation?: unknown; not_in_catalog?: unknown } | null;
        const baseRow = base.body as { recommendation?: unknown; not_in_catalog?: unknown } | null;
        if (row && baseRow) {
          assert.equal(row.recommendation, baseRow.recommendation, `${name} trigger recommendation`);
          assert.equal(row.not_in_catalog, baseRow.not_in_catalog, `${name} trigger not_in_catalog`);
        }
      }
    });

    test("route stores seller_url without query, userinfo, or fragment; path secrets remain in path", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const dirty = "https://user:pass@shop.declog.example/v1/sk_live_abcd1234secret/path?api_key=secret&q=1#frag";
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { syncCatalog } = await import("@/lib/observatory/catalog-sync");
      const { parseCatalogItem } = await import("@/lib/observatory/catalog-source");
      const { decisionCache } = await import("@/lib/decision/cache");

      await syncCatalog({
        fetchResult: {
          items: [
            parseCatalogItem({
              resource: dirty,
              accepts: [CELO_ACCEPT],
              extensions: { bazaar: { info: { input: { method: "GET" } } } },
            }),
          ],
          totalCount: 1,
          fetchedCount: 1,
          complete: true,
        },
        today: "2026-12-30",
      });
      const canon = String(
        rowsOf<{ canonical_url: string }>(
          await fx.db.execute(sql`SELECT canonical_url FROM x402_endpoints WHERE resource_url = ${dirty}`),
        )[0]?.canonical_url,
      );
      const obs = String(rowsOf<{ id: string }>(await fx.db.execute(sql`SELECT id::text AS id FROM x402_endpoints WHERE resource_url = ${dirty}`))[0]?.id);
      decisionCache.set(`${obs}|payer|-|0|0|0`, { result: celoCacheResult() as never, expiresAt: Date.now() + 60_000 });

      await checkGET(new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(canon)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }));
      await fx.drain();
      const stored = String(rowsOf<{ seller_url: string }>(await fx.db.execute(sql`SELECT seller_url FROM decision_log_entries WHERE api_key_id = ${fx.keyId}::uuid`))[0]?.seller_url);
      assert.equal(stored, "https://shop.declog.example/v1/sk_live_abcd1234secret/path");
      assert.doesNotMatch(stored, /api_key=|user:pass|#/);
      assert.match(stored, /sk_live_abcd1234secret/);
    });

    test("revoke racing keyed check leaves zero rows after 200 interleaved attempts", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { sql: drizzleSql } = await import("drizzle-orm");

      const revoke = async () => {
        await fx.db.execute(drizzleSql`DELETE FROM decision_log_consents WHERE api_key_id = ${fx.keyId}::uuid`);
      };
      const write = async () => {
        await checkGET(
          new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(fx.listUrl)}&network=celo`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
        );
        await fx.drain();
      };

      for (let i = 0; i < 200; i++) {
        await fx.consent();
        await Promise.all([revoke(), write(), write()]);
        assert.equal(await entryCount(fx.db, fx.keyId), 0, `iteration ${i}`);
      }
    });

    test("revoke and account deletion remove consent and rows; retention removes only 181-day-old rows", async () => {
      const { getDb } = await import("@/lib/db/client");
      const { createAccountWithApiKey } = await import("@/lib/db/accounts");
      const { deleteAccountForOwner } = await import("@/lib/db/account-deletion");
      const { DECISION_LOG_ENTRY_RETENTION_DAYS } = await import("@/lib/cron/log-retention");
      const { decisionLogKeyHash, DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");

      await applySql("2026-12-30-decision-log.sql");
      const db = getDb()!;
      const { apiKey: keyA } = await createAccountWithApiKey({
        email: `declog-rev-${randomUUID()}@example.com`,
        keyName: "declog-revoke",
      });
      const { account: accountB, apiKey: keyB } = await createAccountWithApiKey({
        email: `declog-del-${randomUUID()}@example.com`,
        keyName: "declog-delete",
      });
      const hashA = decisionLogKeyHash(keyA.id);
      await db.execute(sql`
        INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url) VALUES
          (${keyA.id}::uuid, ${DECISION_LOG_CHAIN}, now(), 'https://example.com/a'),
          (${keyB.id}::uuid, ${DECISION_LOG_CHAIN}, now(), 'https://example.com/b')
      `);
      const old181 = new Date(FIXED_NOW - 181 * MS_PER_DAY).toISOString();
      const kept179 = new Date(FIXED_NOW - 179 * MS_PER_DAY).toISOString();
      await db.execute(sql`
        INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        VALUES
          (${old181}::timestamptz, ${keyA.id}::uuid, ${hashA}, ${DECISION_LOG_CHAIN}, 'https://old.example/', 'ALLOW', 'check'),
          (${kept179}::timestamptz, ${keyA.id}::uuid, ${hashA}, ${DECISION_LOG_CHAIN}, 'https://kept.example/', 'ALLOW', 'check')
      `);

      const { purgeExpiredLogs } = await import("@/lib/cron/log-retention");
      await purgeExpiredLogs();
      const left = rowsOf<{ seller_url: string }>(
        await db.execute(sql`SELECT seller_url FROM decision_log_entries WHERE api_key_id = ${keyA.id}::uuid ORDER BY seller_url`),
      ).map((r) => r.seller_url);
      assert.deepEqual(left, ["https://kept.example/"]);

      await db.execute(sql`DELETE FROM decision_log_consents WHERE api_key_id = ${keyA.id}::uuid`);
      assert.equal(await entryCount(db, keyA.id), 0);
      const consentsA = Number(
        rowsOf<{ n: number }>(
          await db.execute(sql`SELECT count(*)::int AS n FROM decision_log_consents WHERE api_key_id = ${keyA.id}::uuid`),
        )[0]?.n ?? 1,
      );
      assert.equal(consentsA, 0);

      await db.execute(sql`
        INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        VALUES (now(), ${keyB.id}::uuid, ${decisionLogKeyHash(keyB.id)}, ${DECISION_LOG_CHAIN}, 'https://del.example/', 'ALLOW', 'check')
      `);
      const del = await deleteAccountForOwner(accountB.id);
      assert.equal(del.status, "deleted");
      assert.equal(await entryCount(db, keyB.id), 0);
      const consentsB = Number(
        rowsOf<{ n: number }>(
          await db.execute(sql`SELECT count(*)::int AS n FROM decision_log_consents WHERE api_key_id = ${keyB.id}::uuid`),
        )[0]?.n ?? 1,
      );
      assert.equal(consentsB, 0);
    });

    test("decision_log_entries_consent_fk uses ON DELETE CASCADE", async (t) => {
      const fx = await setupRouteFixture(t);
      const row = rowsOf<{ confdeltype: string }>(
        await fx.db.execute(sql`
          SELECT con.confdeltype FROM pg_constraint con WHERE con.conname = 'decision_log_entries_consent_fk'
        `),
      )[0];
      assert.equal(row?.confdeltype, "c");
    });

    test("consent delete cascades entries; without FK orphan rows can remain", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionLogKeyHash, DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
      const hash = decisionLogKeyHash(fx.keyId);
      await fx.db.execute(sql`
        INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        VALUES (now(), ${fx.keyId}::uuid, ${hash}, ${DECISION_LOG_CHAIN}, ${fx.listUrl}, 'ALLOW', 'check')
      `);
      await fx.db.execute(sql`DELETE FROM decision_log_consents WHERE api_key_id = ${fx.keyId}::uuid`);
      assert.equal(await entryCount(fx.db, fx.keyId), 0);

      await fx.consent();
      await fx.db.execute(sql`
        INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        VALUES (now(), ${fx.keyId}::uuid, ${hash}, ${DECISION_LOG_CHAIN}, ${fx.listUrl}, 'ALLOW', 'check')
      `);
      await fx.db.execute(sql`ALTER TABLE decision_log_entries DROP CONSTRAINT IF EXISTS decision_log_entries_consent_fk`);
      t.after(async () => {
        await fx.db.execute(sql`TRUNCATE decision_log_entries, decision_log_consents CASCADE`);
        await applySql("2026-12-30-decision-log.sql");
      });
      await fx.db.execute(sql`DELETE FROM decision_log_consents WHERE api_key_id = ${fx.keyId}::uuid`);
      assert.equal(await entryCount(fx.db, fx.keyId), 1);
    });

    test("revoke during in-flight insert leaves zero rows", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionLogKeyHash, DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
      const hash = decisionLogKeyHash(fx.keyId);
      const clientA = postgres(TEST_DB!, { max: 1 });
      const clientB = postgres(TEST_DB!, { max: 1 });
      t.after(async () => {
        await clientA.end({ timeout: 2 });
        await clientB.end({ timeout: 2 });
      });
      let revokeDone: Promise<unknown> | null = null;
      await clientA.begin(async (tx) => {
        await tx`SELECT api_key_id FROM decision_log_consents WHERE api_key_id = ${fx.keyId}::uuid FOR SHARE`;
        revokeDone = clientB`DELETE FROM decision_log_consents WHERE api_key_id = ${fx.keyId}::uuid`;
        await new Promise((r) => setTimeout(r, 80));
        await tx`
          INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
          VALUES (now(), ${fx.keyId}::uuid, ${hash}, ${DECISION_LOG_CHAIN}, ${fx.listUrl}, 'ALLOW', 'check')
        `;
      });
      await revokeDone;
      assert.equal(await entryCount(fx.db, fx.keyId), 0);
      const consents = Number(
        rowsOf<{ n: number }>(
          await fx.db.execute(sql`SELECT count(*)::int AS n FROM decision_log_consents WHERE api_key_id = ${fx.keyId}::uuid`),
        )[0]?.n ?? 1,
      );
      assert.equal(consents, 0);
    });

    test("resource_decision not_in_catalog increments usage and writes no row", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionCache } = await import("@/lib/decision/cache");
      const { GET: resourceGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
      const body = { ...celoCacheResult(), recommendation: null, not_in_catalog: true };
      for (const halt of [0, 1]) {
        decisionCache.set(`${fx.obsId}|payer|-|0|0|${halt}`, { result: body as never, expiresAt: Date.now() + 120_000 });
      }
      const usageBefore = await celoUsagePlusHooks(fx.db, fx.keyId);
      const res = await resourceGET(
        new NextRequest(`http://localhost/api/v1/resources/${fx.resourceId}/decision?role=payer`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
        { params: Promise.resolve({ resourceId: fx.resourceId }) },
      );
      await fx.drain();
      assert.equal(res.status, 200);
      assert.equal(await celoUsagePlusHooks(fx.db, fx.keyId), usageBefore + 1);
      assert.equal(await entryCount(fx.db, fx.keyId), 0);
    });

    test("presign without canonical_url increments hook usage and writes no row", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionCache } = await import("@/lib/decision/cache");
      decisionCache.clear();
      const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
      const { handlePresign } = await import("@/lib/api/presign-handler");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
      const decided = { ...celoCacheResult(CELO_ACCEPT.payTo, fx.listUrl), recommendation: "BLOCK" as const };
      delete (decided as { canonical_url?: string }).canonical_url;
      setMcpDepsForTest({
        now: () => new Date(SCORED_AT),
        resolve: async () => ({ resource: { observatory_id: fx.obsId, canonical_url: "not a url", method: "GET" }, endpoints: [] }),
        decide: async () => decided,
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      } as never);
      __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
      const usageBefore = await celoUsagePlusHooks(fx.db, fx.keyId);
      const res = await handleKeylessCheckRoute(
        new NextRequest("https://vet402.com/api/v1/check/presign?network=celo", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
          body: JSON.stringify({
            challenge: { x402Version: 2, resource: { url: fx.listUrl, method: "GET" }, accepts: [CELO_ACCEPT] },
            selected_network: "eip155:42220",
          }),
        }),
        "rest:presign",
        (r, d) => handlePresign(r, d),
      );
      await fx.drain();
      const json = (await res.json()) as { canonical_url?: string };
      assert.equal(res.status, 200);
      assert.equal(json.canonical_url, "not a url");
      assert.equal(await celoUsagePlusHooks(fx.db, fx.keyId), usageBefore + 1);
      assert.equal(await entryCount(fx.db, fx.keyId), 0);
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    });

    test("non-http canonical_url increments usage and writes no row", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionCache } = await import("@/lib/decision/cache");
      decisionCache.clear();
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
      const badCanon = "not a url";
      setMcpDepsForTest({
        now: () => new Date(SCORED_AT),
        resolve: async () => ({ resource: { observatory_id: fx.obsId, canonical_url: badCanon, method: "GET" }, endpoints: [] }),
        decide: async () => celoCacheResult(CELO_ACCEPT.payTo, badCanon),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      } as never);
      __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
      const usageBefore = await celoUsagePlusHooks(fx.db, fx.keyId);
      const res = await checkGET(
        new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(fx.listUrl)}&network=celo`, {
          headers: authHeaders(fx.secret, fx.ipSeq),
        }),
      );
      await fx.drain();
      const json = (await res.json()) as { canonical_url?: string };
      assert.equal(res.status, 200);
      assert.equal(json.canonical_url, badCanon);
      assert.equal(await celoUsagePlusHooks(fx.db, fx.keyId), usageBefore + 1);
      assert.equal(await entryCount(fx.db, fx.keyId), 0);
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    });

    test("check route stores canonical_url from the answer not the request url", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const requestUrl = "https://declog-request-alias.example/only-in-query";
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
      setMcpDepsForTest({
        now: () => new Date(SCORED_AT),
        resolve: async () => ({ resource: { observatory_id: fx.obsId, canonical_url: fx.listUrl, method: "GET" }, endpoints: [] }),
        decide: async () => celoCacheResult(CELO_ACCEPT.payTo, fx.listUrl),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      } as never);
      __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
      await checkGET(
        new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(requestUrl)}&network=celo`, {
          headers: authHeaders(fx.secret, fx.ipSeq),
        }),
      );
      await fx.drain();
      const stored = String(rowsOf<{ seller_url: string }>(await fx.db.execute(sql`SELECT seller_url FROM decision_log_entries WHERE api_key_id = ${fx.keyId}::uuid`))[0]?.seller_url);
      assert.equal(stored, fx.listUrl);
      assert.notEqual(stored, requestUrl);
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    });

    test("check route stores null pay_to when the record has two distinct payees", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const payA = "0x" + "aa".repeat(20);
      const payB = "0x" + "bb".repeat(20);
      const { GET: checkGET } = await import("@/app/api/v1/check/route");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
      setMcpDepsForTest({
        now: () => new Date(SCORED_AT),
        resolve: async (q: string) => ({ resource: { observatory_id: fx.obsId, canonical_url: q, method: "GET" }, endpoints: [] }),
        decide: async () => ({
          ...celoCacheResult(payA, fx.listUrl),
          verified_terms: undefined,
          catalog_pay_to: payA,
          verified_pay_to_by_network: [{ network: "eip155:42220", pay_to: payB, purchase_id: "p2", verified_at: SCORED_AT }],
        }),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      } as never);
      __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
      await checkGET(
        new NextRequest(`http://localhost/api/v1/check?url=${encodeURIComponent(fx.listUrl)}&network=celo`, {
          headers: authHeaders(fx.secret, fx.ipSeq),
        }),
      );
      await fx.drain();
      const row = rowsOf<{ pay_to: string | null }>(await fx.db.execute(sql`SELECT pay_to FROM decision_log_entries WHERE api_key_id = ${fx.keyId}::uuid`))[0];
      assert.equal(row?.pay_to ?? null, null);
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
    });

    test("usage count without row: null resource_decision verdict", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionCache } = await import("@/lib/decision/cache");
      const { GET: resourceGET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
      const nullVerdict = { ...celoCacheResult(), recommendation: null };
      for (const halt of [0, 1]) {
        decisionCache.set(`${fx.obsId}|payer|-|0|0|${halt}`, { result: nullVerdict as never, expiresAt: Date.now() + 120_000 });
      }
      const usageBefore = await celoUsagePlusHooks(fx.db, fx.keyId);
      await resourceGET(
        new NextRequest(`http://localhost/api/v1/resources/${fx.resourceId}/decision?role=payer`, { headers: authHeaders(fx.secret, fx.ipSeq) }),
        { params: Promise.resolve({ resourceId: fx.resourceId }) },
      );
      await fx.drain();
      assert.equal(await celoUsagePlusHooks(fx.db, fx.keyId), usageBefore + 1);
      assert.equal(await entryCount(fx.db, fx.keyId), 0);
    });

    test("presign BLOCK stores caller pay_to when it differs from verified_terms", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const callerPay = "0x" + "77".repeat(20);
      const recordPay = "0x" + "88".repeat(20);
      const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
      const { handlePresign } = await import("@/lib/api/presign-handler");
      const { setMcpDepsForTest } = await import("@/lib/mcp/deps");
      const { __setCheckSellerCacheForTests } = await import("@/lib/api/check-seller-cache");
      setMcpDepsForTest({
        now: () => new Date(SCORED_AT),
        resolve: async (q: string) => ({ resource: { observatory_id: fx.obsId, canonical_url: q, method: "GET" }, endpoints: [] }),
        decide: async () => ({
          ...celoCacheResult(recordPay),
          recommendation: "BLOCK",
          canonical_url: fx.listUrl,
        }),
        l1Purchases: async () => [],
        sellerPage: {},
        hostExtras: async () => ({}),
      } as never);
      __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
      await handleKeylessCheckRoute(
        new NextRequest("https://vet402.com/api/v1/check/presign?network=celo", {
          method: "POST",
          headers: { "content-type": "application/json", ...authHeaders(fx.secret, fx.ipSeq) },
          body: JSON.stringify({
            challenge: {
              x402Version: 2,
              resource: { url: fx.listUrl, method: "GET" },
              accepts: [{ ...CELO_ACCEPT, payTo: callerPay }],
            },
            selected_network: "eip155:42220",
          }),
        }),
        "rest:presign",
        (r, d) => handlePresign(r, d),
      );
      await fx.drain();
      setMcpDepsForTest(null);
      __setCheckSellerCacheForTests(null);
      const payTo = rowsOf<{ pay_to: string }>(
        await fx.db.execute(sql`SELECT pay_to FROM decision_log_entries WHERE api_key_id = ${fx.keyId}::uuid`),
      )[0]?.pay_to;
      assert.equal(payTo, callerPay);
    });

    test("export fingerprints are TZ-stable and include api_key_id", async (t) => {
      const fx = await setupRouteFixture(t);
      await fx.consent();
      const { decisionLogKeyHash, DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
      const hash = decisionLogKeyHash(fx.keyId);
      const day = "2026-12-30";
      const at = `${day}T12:00:00.123Z`;
      const id1 = randomUUID();
      const id2 = randomUUID();
      await fx.db.execute(sql`
        INSERT INTO decision_log_entries (id, decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        VALUES
          (${id1}::uuid, ${at}::timestamptz, ${fx.keyId}::uuid, ${hash}, ${DECISION_LOG_CHAIN}, 'https://a.example/', 'ALLOW', 'check'),
          (${id2}::uuid, ${at}::timestamptz, ${fx.keyId}::uuid, ${hash}, ${DECISION_LOG_CHAIN}, 'https://b.example/', 'WARN', 'check')
      `);
      const runExport = (tz: string) => {
        const r = spawnSync("npx", ["tsx", "scripts/decision-log-export.ts", "--day", day, "--key-hash", hash], {
          encoding: "utf8",
          env: { ...process.env, DATABASE_URL: TEST_DB!, TZ: tz },
          cwd: process.cwd(),
        });
        return { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
      };
      const utcOut = runExport("UTC");
      const tokyoOut = runExport("Asia/Tokyo");
      assert.equal(utcOut.stdout, tokyoOut.stdout);
      const fpsTokyo = tokyoOut.stderr.split("\n").filter((l) => l.startsWith("row-fingerprint "));
      const fpA = fpsTokyo[0]?.slice("row-fingerprint ".length) ?? "";
      const fpB = fpsTokyo[1]?.slice("row-fingerprint ".length) ?? "";
      await fx.db.execute(sql`UPDATE decision_log_entries SET seller_url = 'https://b-edited.example/' WHERE id = ${id2}::uuid`);
      const edited = runExport("UTC");
      const dayFpEdited = edited.stderr.match(/day-fingerprint ([a-f0-9]+)/)?.[1];
      const dayFpOrig = utcOut.stderr.match(/day-fingerprint ([a-f0-9]+)/)?.[1];
      assert.notEqual(dayFpEdited, dayFpOrig);
      await fx.db.execute(sql`DELETE FROM decision_log_entries WHERE id = ${id2}::uuid`);
      const afterDel = runExport("UTC");
      const lineA = utcOut.stdout.split("\n").find((l) => l.includes("https://a.example/")) ?? "";
      const lineAfter = afterDel.stdout.split("\n").find((l) => l.includes("https://a.example/")) ?? "";
      assert.equal(lineAfter, lineA);
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { DECISION_LOG_CHAIN: chainConst } = await import("@/lib/api/decision-log");
      const other = await createApiKey({ plan: "pro", name: "declog-fp-other", ownerRelation: "external" });
      await fx.db.execute(sql`
        INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url)
        VALUES (${other.id}::uuid, ${chainConst}, now(), 'https://example.com/other')
      `);
      await fx.db.execute(sql`UPDATE decision_log_entries SET api_key_id = ${other.id}::uuid WHERE id = ${id1}::uuid`);
      const changed = runExport("UTC");
      const fpChanged = changed.stderr.split("\n").find((l) => l.startsWith("row-fingerprint "))?.slice("row-fingerprint ".length);
      assert.notEqual(fpChanged, fpA);
      assert.notEqual(fpChanged, fpB);
    });
  });
}