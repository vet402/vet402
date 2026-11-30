// 日次刻印: anchors.ts の関数を呼ぶ。12/14 以前は本文不変。12/15 以降は commitment。
// tx か salt が欠けても盲検の財布は本文に出ない。
// Run: npx tsx --test tests/blind-anchors-1201.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { blindCommitment, blindIncompleteMarker } from "@/lib/observatory/blind";
import { canonicalDayPayload, projectBlindAnchorRow } from "@/lib/observatory/anchors";

const PAYER = "0x0000000000000000000000000000000000000a01";
const TX = "0x0000000000000000000000000000000000000b01";
const ID = "11111111-1111-1111-1111-111111111111";

const baseRow = {
  id: ID,
  endpoint_id: "22222222-2222-2222-2222-222222222222",
  attempted_at: "2026-12-14T12:00:00.000000Z",
  status: "settled",
  network: "eip155:8453",
  asset: "USDC",
  pay_to: "0xpay",
  amount_units: "1000",
  spent_units: "1000",
  payer: PAYER,
  tx_hash: TX,
  http_status_paid: 200,
  latency_ms: 10,
  l2_schema: null,
};

function fakeDb(rows: Record<string, unknown>[]) {
  return { execute: async () => rows } as unknown as Parameters<typeof canonicalDayPayload>[0];
}

test("day before 2026-12-15: canonicalDayPayload keeps the database row bytes", async () => {
  const rows = [{ ...baseRow }];
  const { payload, count } = await canonicalDayPayload(fakeDb(rows), "2026-12-14");
  assert.equal(count, 1);
  assert.equal(payload, JSON.stringify({ v: 1, day: "2026-12-14", rows }));
  assert.equal(payload.includes(PAYER), true);
});

test("on or after 2026-12-15: blind row uses commitment and drops salt", async () => {
  const now = new Date("2026-12-15T23:00:00Z");
  const row = {
    ...baseRow,
    attempted_at: "2026-12-15T12:00:00.000000Z",
    blind_until: "2030-01-01T00:00:00.000Z",
    blind_salt: "test-salt",
  };
  const projected = projectBlindAnchorRow(row, now);
  const expected = blindCommitment(PAYER, TX, "test-salt");
  assert.equal(projected.payer, expected);
  assert.equal(projected.tx_hash, expected);
  assert.equal(projected.blind_salt, undefined);
  assert.equal(JSON.stringify(projected).includes(PAYER), false);

  const { payload } = await canonicalDayPayload(fakeDb([row]), "2026-12-15");
  const parsed = JSON.parse(payload) as { rows: { payer: string; tx_hash: string; blind_salt?: string }[] };
  assert.equal(parsed.rows[0].payer, expected);
  assert.equal(parsed.rows[0].tx_hash, expected);
  assert.equal(parsed.rows[0].blind_salt, undefined);
  assert.equal(payload.includes(PAYER), false);
  assert.equal(payload.includes(TX), false);
});

test("missing tx or salt does not seal the blind wallet", async () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const marker = blindIncompleteMarker(ID);
  const rows = [
    { ...baseRow, tx_hash: null, blind_until: "2030-01-01T00:00:00.000Z", blind_salt: "s" },
    { ...baseRow, blind_until: "2030-01-01T00:00:00.000Z", blind_salt: null },
    { ...baseRow, tx_hash: "", blind_until: "2030-01-01T00:00:00.000Z", blind_salt: "s" },
  ];
  for (const row of rows) {
    const projected = projectBlindAnchorRow(row, now);
    const body = JSON.stringify(projected);
    assert.equal(projected.payer, marker);
    assert.equal(projected.tx_hash, marker);
    assert.equal(body.includes(PAYER), false);
    assert.equal(body.includes(TX), false);
  }
  const { payload } = await canonicalDayPayload(fakeDb([rows[0]]), "2026-12-20");
  assert.equal(payload.includes(PAYER), false);
  assert.equal(payload.includes(marker), true);
});

test("a retired blind row on or after 2026-12-15 keeps the real payer", () => {
  const row = {
    ...baseRow,
    blind_until: "2026-12-01T00:00:00.000Z",
    blind_salt: "s",
  };
  const projected = projectBlindAnchorRow(row, new Date("2026-12-20T00:00:00Z"));
  assert.equal(projected.payer, PAYER);
  assert.equal(projected.tx_hash, TX);
  assert.equal(projected.blind_salt, undefined);
});
