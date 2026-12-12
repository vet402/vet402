// check_my_x402_endpoint が頁と同じ区分と直し方を返す。REST に同じ口は無い。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSellerBoard } from "@/lib/sellers/board";
import { LOST_SALE_FIX, LOST_SALE_LABEL, type SellerLostSales } from "@/lib/sellers/lost-sales";
import { checkEndpoint, type McpDeps } from "@/lib/mcp/tools";
import { checkEndpointOutput } from "@/lib/mcp/schemas";

const FETCHED = "2026-12-12T00:00:00.000Z";

const report: SellerLostSales = {
  ok: true,
  windowDays: 30,
  fetchedAt: FETCHED,
  categories: [
    {
      kind: "fee_payer_absent",
      count: 2,
      label: LOST_SALE_LABEL.fee_payer_absent,
      fix: LOST_SALE_FIX.fee_payer_absent,
      listings: [
        {
          endpointId: "e1",
          resourceKey: "tempo.example/charge",
          resourceUrl: "https://tempo.example/charge",
          count: 2,
        },
      ],
      latest: {
        endpointId: "e1",
        resourceKey: "tempo.example/charge",
        resourceUrl: "https://tempo.example/charge",
        attemptedAt: "2026-12-01T00:00:00Z",
      },
    },
  ],
};

function deps(lostSales?: McpDeps["lostSales"]): McpDeps {
  return {
    resolve: async () => {
      throw new Error("unused");
    },
    decide: async () => {
      throw new Error("unused");
    },
    l1Purchases: async () => [],
    sellerPage: {
      board: async () => buildSellerBoard([], [], FETCHED),
      detail: async () => null,
      purchasedHosts: async () => [],
      otherChains: async () => null,
    },
    hostExtras: async () => ({ fetchedAt: FETCHED, listings: [], purchases: [] }),
    findAlternatives: async () => ({ fetchedAt: FETCHED, listings: [] }),
    findUntested: async () => [],
    lostSales,
  };
}

test("check_my_x402_endpoint は同じ fix と記録リンクを返し、読み手が無いときは null", async () => {
  const out = await checkEndpoint(deps(async () => report), { url: "https://tempo.example/charge" });
  assert.notEqual(out, "invalid_host");
  if (out === "invalid_host") return;
  const parsed = checkEndpointOutput.safeParse(out);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.error.message);
  assert.equal(out.lost_sales_30d?.categories.length, 1);
  assert.equal(out.lost_sales_30d?.categories[0]?.kind, "fee_payer_absent");
  assert.equal(out.lost_sales_30d?.categories[0]?.count, 2);
  assert.equal(out.lost_sales_30d?.categories[0]?.fix, LOST_SALE_FIX.fee_payer_absent);
  assert.equal(
    out.lost_sales_30d?.categories[0]?.latest_example.record_url,
    "https://vet402.com/observatory/e/e1?purchase=2026-12-01T00%3A00%3A00Z",
  );
  assert.doesNotMatch(JSON.stringify(out.lost_sales_30d), /\b(we|fraud|scam)\b/i);

  const bare = await checkEndpoint(deps(), { url: "https://tempo.example/charge" });
  assert.notEqual(bare, "invalid_host");
  if (bare === "invalid_host") return;
  assert.equal(bare.lost_sales_30d, null);
});
