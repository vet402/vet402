// 2026-11-30: the second known-good set never touches the first set's figures,
// and never reaches the external accuracy report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("benchmark delivered set readers (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("first-set reader, second-set reader and the external reader partition the rows", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { trustEvents, verdictOutcomes } = await import("@/lib/db/schema");
    const { fetchAccuracyRows, fetchBenchmarkRows, fetchDeliveredBenchmarkRows } = await import("@/lib/db/outcome-reader");
    const { OPERATOR_BENCHMARK_SOURCE } = await import("@/lib/benchmark/dataset");
    const db = getDb()!;
    const tag = Date.now().toString(16).padStart(12, "0").slice(-12);
    const first = `0x${"a".repeat(28)}${tag}`;
    const second = `0x${"b".repeat(28)}${tag}`;
    const write = async (wallet: string, evidence: Record<string, unknown>, signals: Record<string, unknown>) => {
      const [te] = await db
        .insert(trustEvents)
        .values({ apiKeyId: null, wallet, trustScore: 50, recommendation: "WARN", signals })
        .returning();
      await db.insert(verdictOutcomes).values({
        trustEventId: te!.id,
        outcomeType: "confirmed_legitimate",
        relatedWallet: wallet,
        windowMinutes: 0,
        source: OPERATOR_BENCHMARK_SOURCE,
        evidence,
      });
      return te!.id;
    };
    const firstId = await write(first, { benchmark: true, datasetVersion: 1 }, { kind: "benchmark_seed" });
    const secondId = await write(
      second,
      { benchmark: true, benchmarkSet: "l1_delivered", ruleVersion: 1, entryId: "l1d-000000000000" },
      { kind: "benchmark_seed", benchmark: { set: "l1_delivered", cause: "below_allow_threshold" } },
    );

    const firstRows = (await fetchBenchmarkRows(90)).map((r) => r.relatedWallet);
    const secondRows = (await fetchDeliveredBenchmarkRows(90)).map((r) => r.relatedWallet);
    const external = (await fetchAccuracyRows(90)).map((r) => r.trustEventId);

    assert.ok(firstRows.includes(first), "first set row is read by the first-set reader");
    assert.ok(!firstRows.includes(second), "second set row stays out of the first set");
    assert.ok(secondRows.includes(second), "second set row is read by its own reader");
    assert.ok(!secondRows.includes(first), "first set row stays out of the second set");
    assert.ok(!external.includes(firstId) && !external.includes(secondId), "neither reaches the external report");
  });

  test("the selection SQL runs against the real schema", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { deliveredSetCandidatesSql } = await import("@/lib/benchmark/delivered-set");
    const db = getDb()!;
    const res = (await db.execute(deliveredSetCandidatesSql())) as unknown;
    const rows = (res as { rows?: unknown[] }).rows ?? (res as unknown[]);
    assert.ok(Array.isArray(rows));
  });
}
