// ============================================================
// L2 バイナリ（本番に近い掲載 A/B）: check・decision・記録ページが ALLOW + l2_conform_binary_media。
// Run: TEST_DATABASE_URL=postgres://localhost/<test db> \
//   npx tsx --test --test-force-exit --test-concurrency=2 tests/decision-l2-binary-production.pg.test.ts
// ============================================================
import { resourceId } from "@/lib/ids/canonical";
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("decision l2 binary production (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.DECISION_KEYLESS_READ = "1";

  const CDP_DECLARED_SCHEMA = {
    type: "object",
    required: ["input"],
    properties: {
      input: {
        type: "object",
        required: ["type", "method"],
        properties: {
          type: { type: "string", const: "http" },
          method: { enum: ["GET"], type: "string" },
          queryParams: {
            type: "object",
            required: ["text"],
            properties: { size: { type: "string" }, text: { type: "string", maxLength: 2048 } },
          },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        required: ["type"],
        properties: {
          type: { type: "string" },
          example: { type: "string", contentMediaType: "image/png" },
        },
      },
    },
  };

  const QR_402 = {
    accepts: [{ outputSchema: { type: "string", contentMediaType: "image/png" } }],
  };

  const ANSWER_CHECK = {
    version: 2,
    checked: true,
    outcome: "match",
    verdicts: [{ check: "binary_kind", result: "pass", reason: "match", detail: { exact: true } }],
  };

  const PNG_HEAD = "\uFFFDPNG\r\n\u001a\n";

  test("cdp_bazaar と seller_retest_request: 全入口 ALLOW・l2_conform_binary_media", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { NextRequest } = await import("next/server");
    const { decide, invalidateDecisionCache } = await import("@/lib/decision/decide");
    const { handleCheck } = await import("@/lib/api/check-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const { readRecordPageCheck } = await import("@/lib/verdict/record-page-check");
    const { readEndpointDetailWithLookup } = await import("@/lib/observatory/reader");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases`);

    const NET = "eip155:8453";
    const PAY_LOWER = "0x" + "a".repeat(40);
    const PAY_CHECKSUM = "0x" + "A".repeat(40);
    const RK = "prod-binary.example/qr";
    const URL = `https://${RK}`;
    const RESOURCE_ID = resourceId("GET", URL);
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

    const [epA] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: RK,
        resourceUrl: URL,
        canonicalUrl: URL,
        resourceId: RESOURCE_ID,
        source: "cdp_bazaar",
        network: NET,
        method: "GET",
        payTo: PAY_LOWER,
        declaredSchema: CDP_DECLARED_SCHEMA,
        status: "active",
      })
      .returning();
    const idA = epA.id as string;

    const [epB] = await db
      .insert(schema.x402Endpoints)
      .values({
        resourceKey: RK,
        resourceUrl: URL,
        canonicalUrl: URL,
        resourceId: RESOURCE_ID,
        source: "seller_retest_request",
        network: NET,
        method: "GET",
        payTo: PAY_CHECKSUM,
        declaredSchema: null,
        status: "active",
      })
      .returning();
    const idB = epB.id as string;

    for (const hr of [1, 3]) {
      await db.insert(schema.x402L0Probes).values({
        endpointId: idA,
        probedAt: hoursAgo(hr),
        verdict: "pass",
        method: "GET",
        dialect: "x402v2",
        httpStatus: 402,
        has402Challenge: true,
        acceptsValid: true,
        priceConsistent: true,
        metadataConsistent: true,
      } as never);
    }

    await db.insert(schema.x402L1Purchases).values({
      endpointId: idA,
      attemptedAt: daysAgo(50),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: "0x" + "1".repeat(64),
      network: "stellar:pubnet",
      payTo: PAY_LOWER,
      asset: "USDC",
      amountUnits: "1000",
      l2Schema: "mismatch",
      rawResponseMeta: {
        l2: { missing: [], reason: "not_json_content_type", declarationHash: "old", responseHash: "ro" },
        contentType: "image/png",
      },
    } as never);

    await db.insert(schema.x402L1Purchases).values({
      endpointId: idB,
      attemptedAt: daysAgo(12),
      status: "settled",
      httpStatusPaid: 200,
      payloadNonEmpty: true,
      txHash: "0x" + "2".repeat(64),
      network: NET,
      payTo: PAY_CHECKSUM,
      asset: "0x833589fcd6eDb6E08f4c7C32D4f71b54bdA02913",
      amountUnits: "1000",
      l2Schema: "no_declaration",
      challenge402: QR_402,
      rawResponseMeta: {
        answerCheck: ANSWER_CHECK,
        bodyHead: PNG_HEAD,
        contentType: "image/png",
        l2: { missing: [], reason: null, declarationHash: null, responseHash: "rb" },
      },
    } as never);

  const assertAllowBinary = async (observatoryId: string, label: string) => {
      invalidateDecisionCache();
      const d = await decide({ role: "payer", observatoryId, operatorBlacklist: false, skipScore: true });
      assert.ok(d, label);
      assert.equal(d.recommendation, "ALLOW", `${label} recommendation`);
      assert.ok(d.reason_codes.includes("l2_conform_binary_media"), `${label} codes=${d.reason_codes.join(",")}`);
      const binaryRefs = d.reasons.find((r) => r.code === "l2_conform_binary_media")?.evidence ?? [];
      assert.ok(binaryRefs.some((e) => (e.url ?? "").includes(idB)), `${label} の根拠は PNG を受け取った購入を指す`);
      assert.ok(!binaryRefs.some((e) => (e.url ?? "").includes(idA)), `${label} の根拠が古い不一致の購入を指さない`);
      const l2Explain = d.reasons.find((r) => r.code === "l2_conform");
      assert.ok(l2Explain?.text.includes("leading bytes"), `${label} l2_conform text`);
    };

    await assertAllowBinary(idA, "decision A");
    await assertAllowBinary(idB, "decision B");

    const checkRes = await handleCheck(
      new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}&endpoint=${idA}`, {
        headers: { "x-real-ip": "203.0.113.61" },
      }),
      { ...mcpDeps(), captureUsageNetwork: () => {} },
      { allowEndpointPin: true },
    );
    assert.equal(checkRes.status, 200);
    const checkBody = (await checkRes.json()) as { recommendation: string | null; reason_codes?: string[] };
    assert.equal(checkBody.recommendation, "ALLOW");
    assert.ok(checkBody.reason_codes?.includes("l2_conform_binary_media"));

    const urlOnly = await handleCheck(
      new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}`, { headers: { "x-real-ip": "203.0.113.62" } }),
      { ...mcpDeps(), captureUsageNetwork: () => {} },
    );
    const urlOnlyBody = (await urlOnly.json()) as { recommendation: string | null; reason_codes?: string[] };
    assert.equal(urlOnlyBody.recommendation, "ALLOW", "URL だけの check");
    assert.ok(urlOnlyBody.reason_codes?.includes("l2_conform_binary_media"));

    for (const id of [idA, idB]) {
      const card = await readRecordPageCheck(URL, { observatoryId: id, timeoutMs: 30_000 });
      assert.ok(card, `record card ${id}`);
      assert.equal(card.recommendation, "ALLOW", `record ${id}`);
      assert.ok(card.reason_codes.includes("l2_conform_binary_media"), `record codes ${id}`);
    }

    const detailA = await readEndpointDetailWithLookup(idA);
    const purchaseA = detailA?.detail?.purchases.find((p) => p.network === "stellar:pubnet");
    assert.ok(purchaseA);
    assert.equal(purchaseA.l2Reading, "mismatch", "A の古い Stellar 行は mismatch のまま");

    const detailB = await readEndpointDetailWithLookup(idB);
    const purchaseB = detailB?.detail?.purchases[0];
    assert.equal(purchaseB?.l2Reading, "match", "B の PNG 行は match と読む");
    assert.equal((purchaseB as { answerCheck?: unknown }).answerCheck, undefined, "answerCheck は公開しない");
  });
}