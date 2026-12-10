// ============================================================
// §8 (b) の入口一致（check・resolve・resources/{id}/decision）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { sql } from "drizzle-orm";
import { canonicalUrl, resourceId, endpointHash } from "@/lib/ids/canonical";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { CHAIN_PROFILES } from "../packages/sdk/src/chain-profile.js";

const TEST_DB = process.env.TEST_DATABASE_URL;
const BASE = CHAIN_PROFILES.base.network;
const URL = "https://netfirst.pg.test/api";
const RID = resourceId("POST", URL);
const PAY = "0x" + "aa".repeat(20);

if (!TEST_DB) {
  test("s2s3 netfirst pg (skipped)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("入口が同じ主を選ぶ（Base 優先・network 指定）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { NextRequest } = await import("next/server");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const resolveRoute = await import("@/app/api/v1/resolve/route");
    const resourceDecisionRoute = await import("@/app/api/v1/resources/[resourceId]/decision/route");
    const db = getDb()!;
    const canon = canonicalUrl(URL)!;
    const parsed = new globalThis.URL(canon.url);
    const resourceKey = `${parsed.host}${parsed.pathname}`.toLowerCase();
    const now = Date.now();

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases CASCADE`);
    const solId = "00000000-0000-4000-8000-000000000101";
    const baseId = "00000000-0000-4000-8000-000000000102";
    const ins = async (id: string, network: string, source: string, daysAgo: number) => {
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey,
        resourceUrl: URL,
        canonicalUrl: canon.url,
        method: "POST",
        resourceId: RID,
        network,
        status: "active",
        source,
        payTo: PAY,
        priceAmount: "10000",
        endpointHash: endpointHash(canon.url),
        firstSeenAt: new Date(now - daysAgo * 86_400_000),
        lastSeenAt: new Date(now - daysAgo * 86_400_000),
      });
    };
    await ins(solId, SOLANA_MAINNET_CAIP2, "payai_discovery", 120);
    await ins(baseId, BASE, "cdp_bazaar", 30);

    const deps = { ...mcpDeps(), captureUsageNetwork: () => {} };
    const freshIp = () => `10.99.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}`;

    const checkRes = await handleCheck(
      new NextRequest(`https://vet402.com/api/v1/check?${new URLSearchParams({ url: URL })}`, { headers: { "x-real-ip": freshIp() } }),
      deps,
      { allowEndpointPin: true },
    );
    const checkBody = (await checkRes.json()) as { record_url?: string };
    assert.match(checkBody.record_url ?? "", new RegExp(baseId));

    const resolveRes = await resolveRoute.GET(
      new NextRequest(`https://vet402.com/api/v1/resolve?${new URLSearchParams({ q: URL })}`, { headers: { "x-real-ip": freshIp() } }),
    );
    const resolveBody = (await resolveRes.json()) as { resource?: { observatory_id?: string } };
    assert.equal(resolveBody.resource?.observatory_id, baseId);

    const decRes = await resourceDecisionRoute.GET(
      new NextRequest(`https://vet402.com/api/v1/resources/${RID}/decision?role=payer`, { headers: { "x-real-ip": freshIp() } }),
      { params: Promise.resolve({ resourceId: RID }) },
    );
    const decBody = (await decRes.json()) as { subject?: { observatory_id?: string } };
    assert.equal(decBody.subject?.observatory_id, baseId);

    const solCheck = await handleCheck(
      new NextRequest(
        `https://vet402.com/api/v1/check?${new URLSearchParams({ url: URL, network: "solana" })}`,
        { headers: { "x-real-ip": freshIp() } },
      ),
      deps,
      { allowEndpointPin: true },
    );
    const solBody = (await solCheck.json()) as { record_url?: string };
    assert.match(solBody.record_url ?? "", new RegExp(solId));

    const pinned = await handleCheck(
      new NextRequest(
        `https://vet402.com/api/v1/check?${new URLSearchParams({ url: URL, endpoint: solId })}`,
        { headers: { "x-real-ip": freshIp() } },
      ),
      deps,
      { allowEndpointPin: true },
    );
    const pinBody = (await pinned.json()) as { record_url?: string };
    assert.match(pinBody.record_url ?? "", new RegExp(solId));
  });
}