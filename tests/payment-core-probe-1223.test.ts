// 芯の表の読み取り失敗は短く failed だけ覚え、schema_missing と同じ 60 秒にはしない。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/payment-core-probe-1223.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { probePaymentCoreSchema, resetPaymentCoreSchemaReadyForTest } from "@/lib/payments/core/store-pg";

afterEach(() => resetPaymentCoreSchemaReadyForTest());

test("a read failure is failed for five seconds, then retried, without a minute of missing", async () => {
  let calls = 0;
  const db = {
    execute: async () => {
      calls++;
      throw new Error("db down");
    },
  };
  const t0 = 1_000_000;
  assert.equal(await probePaymentCoreSchema(db, t0), "failed");
  assert.equal(await probePaymentCoreSchema(db, t0 + 4_000), "failed");
  assert.equal(calls, 1);
  assert.equal(await probePaymentCoreSchema(db, t0 + 5_001), "failed");
  assert.equal(calls, 2);
});

test("missing schema stays missing for sixty seconds after a clean read", async () => {
  let ready = false;
  const db = {
    execute: async () => [{ ready }],
  };
  const t0 = 2_000_000;
  assert.equal(await probePaymentCoreSchema(db, t0), "missing");
  assert.equal(await probePaymentCoreSchema(db, t0 + 30_000), "missing");
  ready = true;
  assert.equal(await probePaymentCoreSchema(db, t0 + 61_000), "ready");
});