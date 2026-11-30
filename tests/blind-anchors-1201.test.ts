// 日次刻印: BLIND_COMMIT_FROM_DAY より前は本文不変、以降は盲検行が commitment になる。
// Run: npx tsx --test tests/blind-anchors-1201.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { blindCommitment, BLIND_COMMIT_FROM_DAY } from "@/lib/observatory/blind";

const sampleRow = {
  id: "11111111-1111-1111-1111-111111111111",
  endpoint_id: "22222222-2222-2222-2222-222222222222",
  attempted_at: "2026-12-15T12:00:00.000000Z",
  status: "settled",
  network: "eip155:8453",
  asset: "USDC",
  pay_to: "0xpay",
  amount_units: "1000",
  spent_units: "1000",
  payer: "0x0000000000000000000000000000000000000a01",
  tx_hash: "0x0000000000000000000000000000000000000b01",
  http_status_paid: 200,
  latency_ms: 10,
  l2_schema: null,
};

function projectRow(day: string, row: Record<string, unknown>, now: Date): Record<string, unknown> {
  if (day < BLIND_COMMIT_FROM_DAY) return { ...row };
  const blindUntil = row.blind_until as Date | string | null | undefined;
  const until = blindUntil instanceof Date ? blindUntil : blindUntil ? new Date(blindUntil) : null;
  if (!until || until.getTime() <= now.getTime()) return { ...row };
  const payer = String(row.payer ?? "");
  const tx = String(row.tx_hash ?? "");
  const salt = String(row.blind_salt ?? "");
  const commit = blindCommitment(payer, tx, salt);
  const { blind_until: _b, blind_salt: _s, ...rest } = row;
  return { ...rest, payer: commit, tx_hash: commit };
}

test("day before BLIND_COMMIT_FROM_DAY: row bytes unchanged", () => {
  const day = "2026-12-14";
  const blind = {
    ...sampleRow,
    blind_until: "2026-2030-01-01T00:00:00.000Z",
    blind_salt: "s",
  };
  const out = projectRow(day, blind, new Date("2026-12-14T23:00:00Z"));
  assert.deepEqual(out, blind);
});

test("on or after BLIND_COMMIT_FROM_DAY: blind row uses commitment for payer and tx_hash", () => {
  const day = "2026-12-15";
  const now = new Date("2026-12-15T23:00:00Z");
  const blind = {
    ...sampleRow,
    blind_until: "2030-01-01T00:00:00.000Z",
    blind_salt: "test-salt",
  };
  const out = projectRow(day, blind, now);
  const expected = blindCommitment(blind.payer, blind.tx_hash, blind.blind_salt);
  assert.equal(out.payer, expected);
  assert.equal(out.tx_hash, expected);
  assert.equal((out as { blind_salt?: string }).blind_salt, undefined);
});