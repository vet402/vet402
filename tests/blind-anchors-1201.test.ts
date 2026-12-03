// 日次刻印: anchors.ts の関数を呼ぶ。12/14 以前は本文不変。
// 12/15 以降の盲検行は公開本文から外れ、別欄の集約 commitment にだけ残る。
// Run: npx tsx --test tests/blind-anchors-1201.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Integrity13Release } from "@/lib/decision/rules-version";
import { blindCommitment, blindIncompleteMarker } from "@/lib/observatory/blind";
import {
  aggregateBlindAnchorCommitment,
  blindCoversAnchorDay,
  canonicalDayPayload,
  projectBlindAnchorRow,
} from "@/lib/observatory/anchors";

const PAYER = "0x0000000000000000000000000000000000000a01";
const TX = "0x0000000000000000000000000000000000000b01";
const ID = "11111111-1111-1111-1111-111111111111";
const PAY_TO = "0x000000000000000000000000000000000000e901";
const AMOUNT = "424242";
const ATTEMPTED = "2026-12-20T10:00:00.123000Z";
const SAMPLE: Integrity13Release = {
  effectiveAtUtc: "2026-12-01T00:00:00.000Z",
  version: "2026-12-01.1",
};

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

test("day before 2026-12-05: canonicalDayPayload keeps the database row bytes", async () => {
  const rows = [{ ...baseRow }];
  const { payload, count } = await canonicalDayPayload(fakeDb(rows), "2026-12-14");
  assert.equal(count, 1);
  assert.equal(payload, JSON.stringify({ v: 1, day: "2026-12-14", rows }));
  assert.equal(payload.includes(PAYER), true);
});

test("release: canonicalDayPayload on 2026-12-20 omits blind row and binds blind_commitment", async () => {
  const row = {
    ...baseRow,
    attempted_at: ATTEMPTED,
    pay_to: PAY_TO,
    amount_units: AMOUNT,
    spent_units: AMOUNT,
    blind_until: "2030-01-01T00:00:00.000Z",
    blind_salt: "test-salt",
  };
  const { payload, count } = await canonicalDayPayload(fakeDb([row]), "2026-12-20");
  const parsed = JSON.parse(payload) as { rows: unknown[]; blind_commitment?: string };
  assert.equal(count, 0);
  assert.equal(parsed.rows.length, 0);
  assert.ok(parsed.blind_commitment);
  assert.equal(payload.includes(PAYER), false);
  assert.equal(payload.includes("test-salt"), false);
});

test("scheduled release: a blind row is omitted and bound by one aggregate commitment", async () => {
  const row = {
    ...baseRow,
    attempted_at: ATTEMPTED,
    pay_to: PAY_TO,
    amount_units: AMOUNT,
    spent_units: AMOUNT,
    blind_until: "2030-01-01T00:00:00.000Z",
    blind_salt: "test-salt",
  };
  const open = {
    ...baseRow,
    id: "33333333-3333-3333-3333-333333333333",
    attempted_at: "2026-12-20T09:00:00.000000Z",
    payer: "0x0000000000000000000000000000000000000c01",
    tx_hash: "0x0000000000000000000000000000000000000d01",
    blind_until: null,
    blind_salt: null,
  };
  assert.equal(blindCoversAnchorDay(row, "2026-12-20"), true);
  const projected = projectBlindAnchorRow(row);
  assert.equal(projected.payer, blindCommitment(PAYER, TX, "test-salt"));
  assert.equal(projected.blind_salt, undefined);
  assert.equal(JSON.stringify(projected).includes(PAYER), false);

  const { payload, count } = await canonicalDayPayload(fakeDb([open, row]), "2026-12-20", SAMPLE);
  const parsed = JSON.parse(payload) as { rows: { id: string; payer: string }[]; blind_commitment?: string };
  assert.equal(count, 1);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].id, open.id);
  assert.equal(parsed.blind_commitment, aggregateBlindAnchorCommitment([projected]));
  assert.equal(payload.includes(ID), false);
  assert.equal(payload.includes(PAY_TO), false);
  assert.equal(payload.includes(AMOUNT), false);
  assert.equal(payload.includes(ATTEMPTED), false);
  assert.equal(payload.includes(PAYER), false);
  assert.equal(payload.includes(TX), false);
  assert.equal(payload.includes("test-salt"), false);
});

test("missing tx or salt stays out of the public body", async () => {
  const marker = blindIncompleteMarker(ID);
  const rows = [
    { ...baseRow, attempted_at: ATTEMPTED, pay_to: PAY_TO, amount_units: AMOUNT, tx_hash: null, blind_until: "2030-01-01T00:00:00.000Z", blind_salt: "s" },
    { ...baseRow, attempted_at: ATTEMPTED, pay_to: PAY_TO, amount_units: AMOUNT, blind_until: "2030-01-01T00:00:00.000Z", blind_salt: null },
    { ...baseRow, attempted_at: ATTEMPTED, pay_to: PAY_TO, amount_units: AMOUNT, tx_hash: "", blind_until: "2030-01-01T00:00:00.000Z", blind_salt: "s" },
  ];
  for (const row of rows) {
    const projected = projectBlindAnchorRow(row);
    assert.equal(projected.payer, marker);
    assert.equal(projected.tx_hash, marker);
    assert.equal(JSON.stringify(projected).includes(PAYER), false);
  }
  const { payload, count } = await canonicalDayPayload(fakeDb([rows[0]]), "2026-12-20", SAMPLE);
  assert.equal(count, 0);
  assert.equal(payload.includes(ID), false);
  assert.equal(payload.includes(PAY_TO), false);
  assert.equal(payload.includes(AMOUNT), false);
  assert.equal(payload.includes(ATTEMPTED), false);
  assert.equal(payload.includes(PAYER), false);
  assert.equal(payload.includes(marker), false);
});

test("after blind_until passes, the same day payload is unchanged", async () => {
  const row = {
    ...baseRow,
    attempted_at: ATTEMPTED,
    pay_to: PAY_TO,
    amount_units: AMOUNT,
    blind_until: "2026-12-21T00:00:00.000Z",
    blind_salt: "test-salt",
  };
  assert.equal(blindCoversAnchorDay(row, "2026-12-20"), true);
  const first = await canonicalDayPayload(fakeDb([row]), "2026-12-20", SAMPLE);
  const again = await canonicalDayPayload(fakeDb([row]), "2026-12-20", SAMPLE);
  assert.equal(again.payload, first.payload);
  assert.equal(again.count, 0);
  const parsed = JSON.parse(first.payload) as { rows: unknown[]; blind_commitment: string };
  assert.equal(parsed.rows.length, 0);
  assert.equal(parsed.blind_commitment, aggregateBlindAnchorCommitment([projectBlindAnchorRow(row)]));
});

test("a row whose blind_until is already before the day stays in the body", async () => {
  const row = {
    ...baseRow,
    attempted_at: ATTEMPTED,
    blind_until: "2026-12-01T00:00:00.000Z",
    blind_salt: "s",
  };
  assert.equal(blindCoversAnchorDay(row, "2026-12-20"), false);
  const { payload, count } = await canonicalDayPayload(fakeDb([row]), "2026-12-20", SAMPLE);
  const parsed = JSON.parse(payload) as { rows: { payer: string; tx_hash: string; blind_salt?: string }[]; blind_commitment?: string };
  assert.equal(count, 1);
  assert.equal(parsed.rows[0].payer, PAYER);
  assert.equal(parsed.rows[0].tx_hash, TX);
  assert.equal(parsed.rows[0].blind_salt, undefined);
  assert.equal(parsed.blind_commitment, undefined);
});
