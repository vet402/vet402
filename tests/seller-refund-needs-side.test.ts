// The refund reader classifies only rows where isBadPaid reads sellerSide. This checks that skipping
// the other rows never changes the stats: for random rows, stats with every row classified equal
// stats where rows outside refundRowNeedsSellerSide carry sellerSide false.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_PAYER_PERIODS } from "@/lib/sellers/payers";
import {
  isBadPaid,
  refundRowNeedsSellerSide,
  refundStats,
  type RefundPurchase,
  type RefundTransfer,
} from "@/lib/sellers/refunds";

function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PAYERS = [...BASE_PAYER_PERIODS.map((p) => p.address.toLowerCase()), "0x1111111111111111111111111111111111111111"];
const PAY_TOS = ["0xaaaa000000000000000000000000000000000001", "0xaaaa000000000000000000000000000000000002"];
const STATUSES = ["settled", "settled", "settled", "settle_failed", "settle_claimed"];
const HTTP = [200, 200, 201, 202, 204, 400, 401, 402, 404, 422, 500, 502, null];
const NETWORKS = ["eip155:8453", "base", "eip155:137", ""];

function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length)]!;
}

function randomRows(seed: number, n: number): RefundPurchase[] {
  const r = prng(seed);
  const rows: RefundPurchase[] = [];
  for (let i = 0; i < n; i++) {
    const day = 1 + Math.floor(r() * 28);
    rows.push({
      id: `p${seed}-${i}`,
      endpointId: `e${Math.floor(r() * 7)}`,
      host: "h.example",
      status: pick(r, STATUSES),
      network: pick(r, NETWORKS),
      payer: pick(r, PAYERS),
      payTo: pick(r, PAY_TOS),
      amountUnits: String(1 + Math.floor(r() * 5000)),
      attemptedAt: `2026-09-${String(day).padStart(2, "0")}T00:00:00Z`,
      httpStatusPaid: pick(r, HTTP),
      payloadNonEmpty: pick(r, [true, false, null, undefined]),
      sellerSide: r() < 0.5,
      txHash: r() < 0.5 ? `0x${i.toString(16).padStart(64, "0")}` : null,
    });
  }
  return rows;
}

function transfersFor(rows: RefundPurchase[]): RefundTransfer[] {
  return rows.slice(0, 30).map((p, i) => ({
    chain: "eip155:8453",
    txHash: `0x${(i + 1000).toString(16).padStart(64, "0")}`,
    logIndex: i,
    from: p.payTo,
    to: PAYERS[0]!,
    amount: String(100 + i),
    blockTime: "2026-09-20T00:00:00.000Z",
  }));
}

test("rows outside refundRowNeedsSellerSide never count as bad paid", () => {
  for (const p of randomRows(7, 3000)) {
    if (!refundRowNeedsSellerSide(p)) assert.equal(isBadPaid(p), false, p.id);
    else assert.equal(isBadPaid(p), p.sellerSide, p.id);
  }
});

test("skipping classification outside refundRowNeedsSellerSide keeps refundStats the same", () => {
  let needed = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const full = randomRows(seed, 60);
    const skipped = full.map((p) => (refundRowNeedsSellerSide(p) ? p : { ...p, sellerSide: false }));
    needed += full.filter((p) => refundRowNeedsSellerSide(p)).length;
    const transfers = transfersFor(full);
    for (const through of [null, "2026-12-31T00:00:00.000Z"]) {
      assert.deepEqual(refundStats(skipped, transfers, through, PAY_TOS), refundStats(full, transfers, through, PAY_TOS));
      assert.deepEqual(refundStats(skipped, transfers, through), refundStats(full, transfers, through));
    }
  }
  // The generator must reach rows that do need classification, or the check proves nothing.
  assert.ok(needed > 100, `only ${needed} rows needed classification`);
});
