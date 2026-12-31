import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) {
  test("lookalike reader (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("readLookalikeCandidates returns an earlier listing as candidate", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { readLookalikeCandidates } = await import("@/lib/lookalike/reader");
    const { resourceId, endpointHash, payeeId } = await import("@/lib/ids/canonical");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints CASCADE`);

    const DESC = "Agent weather data endpoint premium";
    const SCHEMA = {
      properties: {
        output: {
          properties: {
            example: { properties: { temp: { type: "number" } }, required: ["temp"] },
          },
        },
      },
    };

    const earlierUrl = "https://original-seller.example/v1/weather";
    const laterUrl = "https://new-seller.example/v1/weather";

    const ins = async (url: string, pay: string, seen: string) => {
      const hostPath = url.replace(/^https:\/\//, "");
      const rid = resourceId("GET", url);
      const eh = endpointHash(url);
      const pid = payeeId("eip155:8453", pay);
      await db.execute(sql`
        INSERT INTO x402_endpoints (
          resource_key, resource_url, canonical_url, method, network, pay_to, price_amount, price_asset,
          description, declared_schema, resource_id, endpoint_hash, payee_id, first_seen_at, status
        ) VALUES (
          ${hostPath}, ${url}, ${url}, 'GET', 'eip155:8453', ${pay}, '1000', '0xusdc',
          ${DESC}, ${JSON.stringify(SCHEMA)}::jsonb, ${rid}, ${eh}, ${pid}, ${seen}::timestamptz, 'active'
        )
      `);
    };

    await ins(earlierUrl, "0x1111111111111111111111111111111111111111", "2026-01-10T00:00:00Z");
    await ins(laterUrl, "0x2222222222222222222222222222222222222222", "2026-06-10T00:00:00Z");
    await ins("https://noise.example/other", "0x3333333333333333333333333333333333333333", "2026-01-05T00:00:00Z");

    const out = await readLookalikeCandidates(laterUrl);
    assert.equal(out.status, "candidates");
    assert.ok(out.candidates.some((c) => c.resource_url === earlierUrl));
    assert.equal(out.candidates[0]?.reason_code, "lookalike_candidate");
    assert.deepEqual(Object.keys(out.candidates[0]!).sort(), ["first_seen_at", "parts", "reason_code", "resource_url", "similarity"]);
  });
}