import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import {
  filterProtectOutcomesForPriceReference,
  protectStatsForPriceReference,
} from "@/lib/price-reference/protect-bucket";
import { buildBucketAggregate } from "@/lib/price-reference/aggregate";

function protectRow(
  overrides: Partial<ProtectOutcomeRow> & Pick<ProtectOutcomeRow, "origin" | "verdict" | "chain" | "decidedAt">,
): ProtectOutcomeRow {
  const n = Math.random().toString(16).slice(2, 4).padStart(2, "0");
  return {
    idempotencyKey: `0x${n.repeat(32)}`,
    paymentInfoHash: `0x${(n + "1").repeat(32)}`,
    itemIndex: 0,
    lane: "lite",
    amount: "1",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    affiliated: false,
    receiver: `0x${"cd".repeat(20)}`,
    ...overrides,
  };
}

test("high: protect_pass_rate ignores outcomes on chains outside the requested network", () => {
  const observedAt = new Date("2026-12-19T00:00:00.000Z");
  const origins = new Set(["https://pure.example"]);
  const rows: ProtectOutcomeRow[] = [
    protectRow({
      origin: "https://pure.example",
      verdict: "fail",
      chain: "eip155:1",
      decidedAt: "2026-12-10T00:00:00.000Z",
    }),
    protectRow({
      origin: "https://pure.example",
      verdict: "fail",
      chain: "eip155:1",
      decidedAt: "2026-12-11T00:00:00.000Z",
    }),
    protectRow({
      origin: "https://pure.example",
      verdict: "fail",
      chain: "eip155:1",
      decidedAt: "2026-12-12T00:00:00.000Z",
    }),
  ];
  const filtered = filterProtectOutcomesForPriceReference(rows, origins, "eip155:8453", observedAt);
  assert.equal(filtered.length, 0);
  const affiliated = verifiedEmptyAffiliatedListsState();
  const payerByUnitKey = new Map(
    rows.map((r, i) => {
      const unitKey = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
      return [unitKey, { payerKey: `payer-${i}`, unresolved: false, amountAtomic: 1n }] as const;
    }),
  );
  const stats = protectStatsForPriceReference(filtered, affiliated, payerByUnitKey, observedAt);
  assert.equal(stats.protectRatePublishable, false);
  const out = buildBucketAggregate({
    input: { use_bucket: "weather", network: "eip155:8453" },
    listings_n: 3,
    distinct_settled_30d: 10,
    distinct_settled_usd_30d: 10,
    purchases: [],
    protectPass: stats.protectPass,
    protectFail: stats.protectFail,
    protectRatePublishable: stats.protectRatePublishable,
  });
  assert.equal(out.protect_pass_rate_30d, null);
});

test("medium2: future decidedAt is excluded from protect_pass_rate_30d", () => {
  const observedAt = new Date("2026-12-19T00:00:00.000Z");
  const origins = new Set(["https://pure.example"]);
  const rows: ProtectOutcomeRow[] = [0, 1, 2].map((i) =>
    protectRow({
      origin: "https://pure.example",
      verdict: "fail",
      chain: "eip155:8453",
      decidedAt: "2026-12-20T00:00:00.000Z",
      paymentInfoHash: `0x${String(i).repeat(64)}`,
    }),
  );
  const filtered = filterProtectOutcomesForPriceReference(rows, origins, null, observedAt);
  assert.equal(filtered.length, 0);
});

test("medium3: root PLAN_2.1.0_candidates.md must not shadow docs registry", () => {
  assert.equal(existsSync(join(process.cwd(), "PLAN_2.1.0_candidates.md")), false);
  assert.ok(existsSync(join(process.cwd(), "docs/PLAN_2.1.0_candidates.md")));
});

test("medium4: price_reference.v1 public schema does not require price_eurc", () => {
  const schema = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/price_reference.v1.json"), "utf8"),
  ) as { required?: string[]; properties?: Record<string, unknown> };
  assert.ok(schema.required);
  assert.equal(schema.required.includes("price_eurc"), false);
  assert.equal("price_eurc" in (schema.properties ?? {}), false);
});

test("low6: loadProtectAffiliatedLists is not exported (fail-open affiliated path removed)", async () => {
  const mod = await import("@/lib/price-reference/protect-bucket");
  assert.equal("loadProtectAffiliatedLists" in mod, false);
});