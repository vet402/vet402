// paymentCoreStoreMode: 偽の db で表がある・無い・読み取り失敗を混ぜない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/payment-core-store-mode-1223.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  paymentCoreBlocked,
  paymentCoreBlockedError,
  paymentCoreStoreMode,
} from "@/lib/paid-check/route-store";
import { __setDbForTests } from "@/lib/db/client";
import { probePaymentCoreSchema, resetPaymentCoreSchemaReadyForTest } from "@/lib/payments/core/store-pg";

afterEach(() => {
  __setDbForTests(null);
  resetPaymentCoreSchemaReadyForTest();
});

test("without DATABASE_URL the mode is memory", async () => {
  assert.equal(await paymentCoreStoreMode(), "memory");
  assert.equal(paymentCoreBlocked("memory"), false);
});

test("with a fake db, ready probe is postgres and failures split schema_missing from read_failed", async () => {
  const readyDb = { execute: async () => [{ ready: true }] };
  assert.equal(await probePaymentCoreSchema(readyDb, 1_000_000), "ready");
  __setDbForTests(readyDb);
  assert.equal(await paymentCoreStoreMode(), "postgres");

  resetPaymentCoreSchemaReadyForTest();
  __setDbForTests({ execute: async () => [{ ready: false }] });
  assert.equal(await paymentCoreStoreMode(), "schema_missing");
  assert.equal(paymentCoreBlockedError("schema_missing"), "payment_core_not_ready");
  assert.equal(paymentCoreBlocked("schema_missing"), true);

  resetPaymentCoreSchemaReadyForTest();
  __setDbForTests({
    execute: async () => {
      throw new Error("down");
    },
  });
  assert.equal(await paymentCoreStoreMode(), "read_failed");
  assert.equal(paymentCoreBlockedError("read_failed"), "temporarily_unavailable");
  assert.equal(paymentCoreBlocked("read_failed"), true);
});