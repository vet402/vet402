// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-consecutive-fail.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { protectConsecutiveFailBlock } from "@/lib/protect/consecutive-fail";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

const OBSERVED = new Date("2026-12-19T12:00:00.000Z");
const RECEIVER = "0x1111111111111111111111111111111111111111";

function failRow(i: number, decidedAt: string, idempotencyKey: string, paymentInfoHash: string): ProtectOutcomeRow {
  return {
    idempotencyKey,
    paymentInfoHash,
    itemIndex: null,
    lane: "lite",
    amount: "1000000",
    verdict: "fail",
    reasonCodes: ["body_reveal"],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt,
    affiliated: false,
    origin: "seller.example",
    receiver: RECEIVER,
    chain: "eip155:8453",
  };
}

function payersFor(rows: ProtectOutcomeRow[], keys: string[]): Map<string, { payerKey: string | null; unresolved: boolean }> {
  const m = new Map<string, { payerKey: string | null; unresolved: boolean }>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const unitKey = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
    m.set(unitKey, { payerKey: keys[i] ?? null, unresolved: !keys[i] });
  }
  return m;
}

test("five consecutive fails within 24h with three independent payers triggers block", () => {
  const rows: ProtectOutcomeRow[] = [];
  const keys: string[] = [];
  for (let i = 0; i < 5; i++) {
    const id = `0x${(i + 1).toString(16).padStart(2, "0")}${"aa".repeat(31)}`;
    const h = `0x${(i + 10).toString(16).padStart(2, "0")}${"bb".repeat(31)}`;
    rows.push(failRow(i, new Date(OBSERVED.getTime() - i * 60_000).toISOString(), id, h));
    keys.push(`payer-${i % 3}`);
  }
  assert.equal(
    protectConsecutiveFailBlock({
      rows,
      payerByUnitKey: payersFor(rows, keys),
      observedAt: OBSERVED,
    }),
    true,
  );
});

test("idempotencyKey orders same decidedAt (lexicographic last five)", () => {
  const t = OBSERVED.toISOString();
  const rows = [
    failRow(0, t, "0x" + "05".repeat(32), "0x" + "a1".repeat(32)),
    failRow(1, t, "0x" + "04".repeat(32), "0x" + "a2".repeat(32)),
    failRow(2, t, "0x" + "03".repeat(32), "0x" + "a3".repeat(32)),
    failRow(3, t, "0x" + "02".repeat(32), "0x" + "a4".repeat(32)),
    failRow(4, t, "0x" + "01".repeat(32), "0x" + "a5".repeat(32)),
    failRow(5, t, "0x" + "ff".repeat(32), "0x" + "a6".repeat(32)),
  ];
  const keys = rows.map((_, i) => `payer-${i % 3}`);
  assert.equal(
    protectConsecutiveFailBlock({
      rows,
      payerByUnitKey: payersFor(rows, keys),
      observedAt: OBSERVED,
    }),
    true,
  );
});

test("oldest fail older than 24h does not trigger", () => {
  const rows: ProtectOutcomeRow[] = [];
  const keys: string[] = [];
  for (let i = 0; i < 5; i++) {
    const ageHours = i === 4 ? 30 : i;
    const id = `0x${(i + 1).toString(16).padStart(2, "0")}${"ee".repeat(31)}`;
    const h = `0x${(i + 20).toString(16).padStart(2, "0")}${"ff".repeat(31)}`;
    rows.push(
      failRow(i, new Date(OBSERVED.getTime() - ageHours * 60 * 60 * 1000).toISOString(), id, h),
    );
    keys.push(`payer-${i % 3}`);
  }
  assert.equal(
    protectConsecutiveFailBlock({
      rows,
      payerByUnitKey: payersFor(rows, keys),
      observedAt: OBSERVED,
    }),
    false,
  );
});