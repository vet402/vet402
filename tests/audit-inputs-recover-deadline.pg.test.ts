import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("recover-late deadline (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("締切を過ぎた回は Celo の直読みを走らせない（late-settlement-celo と同じ）", async () => {
    const { recoverLateSettlements } = await import("@/lib/settlements/recover-late");
    let celoCalls = 0;
    const result = await recoverLateSettlements({
      lanes: ["base", "celo"],
      readTransfers: async (req) => {
        if (req.network === "eip155:42220") celoCalls++;
        return [];
      },
      readNonces: async () => [],
      deadlineAt: Date.now() - 1,
    });
    assert.equal(celoCalls, 0);
    assert.equal(result.chainRowsReadCelo, 0);
  });
}