import test from "node:test";
import assert from "node:assert/strict";

import { loadSellerPlanWeek } from "../src/lib/billing/seller-plan-weekly";

const OWNER = "0xa911ccf5F6C7BD5fb25188D41A536890c3c8fAE5";
const OUTSIDE = "0x1111111111111111111111111111111111111111";

/** Answers the three queries of loadSellerPlanWeek in order and keeps the SQL text it was given. */
function fakeDb(payments: { is_own_wallet: boolean; amount_atomic: string; payer: string | null }[]) {
  const seen: string[] = [];
  let call = 0;
  return {
    seen,
    db: {
      async execute(q: unknown) {
        seen.push(JSON.stringify(q));
        call += 1;
        if (call === 1) return [{ present: "seller_plan_grants" }];
        if (call === 2) return payments;
        return [{ own: false }];
      },
    },
  };
}

test("a seller plan payment from VET402_KPI_EXTRA_OWN_PAYERS counts as own even when the row says otherwise", async () => {
  const before = process.env.VET402_KPI_EXTRA_OWN_PAYERS;
  process.env.VET402_KPI_EXTRA_OWN_PAYERS = OWNER;
  try {
    const f = fakeDb([
      { is_own_wallet: false, amount_atomic: "29000000", payer: OWNER.toLowerCase() },
      { is_own_wallet: false, amount_atomic: "29000000", payer: OUTSIDE },
    ]);
    const week = await loadSellerPlanWeek(f.db as never, "2026-12-21", "2026-12-28");
    assert.ok(week);
    assert.deepEqual(week.payments.map((p) => p.isOwnWallet), [true, false]);
    // The active-grant query also reads the payer list, so the grant is not counted as an outside one.
    assert.match(f.seen[2] ?? "", new RegExp(OWNER.toLowerCase()));
  } finally {
    if (before === undefined) delete process.env.VET402_KPI_EXTRA_OWN_PAYERS;
    else process.env.VET402_KPI_EXTRA_OWN_PAYERS = before;
  }
});
