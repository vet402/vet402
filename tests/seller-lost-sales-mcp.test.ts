// check_my_x402_endpoint が頁と同じ区分と直し方を返す。REST に同じ口は無い。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSellerBoard } from "@/lib/sellers/board";
import { LOST_SALE_FIX, LOST_SALE_LABEL, evidenceFromDbRow, summarizeLostSales, type LostSaleAttempt, type SellerLostSales } from "@/lib/sellers/lost-sales";
import { checkEndpoint, type McpDeps } from "@/lib/mcp/tools";
import { checkEndpointOutput } from "@/lib/mcp/schemas";

const FETCHED = "2026-12-12T00:00:00.000Z";

const report: SellerLostSales = {
  ok: true,
  windowDays: 30,
  fetchedAt: FETCHED,
  notCounted: [],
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

test("check_my_x402_endpoint は整数 0 の delivered_no_receipt を直し方なしの中立文にする", async () => {
  const row = (host: string, id: string, chain: string, decided: boolean, at: string): LostSaleAttempt => ({
    endpointId: id,
    resourceKey: `${host}/body`,
    resourceUrl: `https://${host}/body`,
    attemptedAt: at,
    evidence: evidenceFromDbRow({
      status: "delivered_no_receipt",
      http_status_paid: 200,
      has_nonce: true,
      spent_units: "1000",
      exact_transfers: 0,
      chain_read_decided: decided,
      payload_non_empty: true,
      has_tx: false,
      network: chain,
      catalog_network: chain,
    }),
  });
  const five = summarizeLostSales(
    [
      row("edge.goldsky.com", "gold-a", "eip155:42161", true, "2026-11-20T00:00:00Z"),
      row("edge.goldsky.com", "gold-a", "eip155:42161", true, "2026-11-21T00:00:00Z"),
      row("x402.asterpay.io", "aster-a", "eip155:42161", true, "2026-11-22T00:00:00Z"),
      row("x402-api.vybenetwork.xyz", "vybe-a", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", false, "2026-11-23T00:00:00Z"),
      row("x402-api.vybenetwork.xyz", "vybe-a", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", false, "2026-11-24T00:00:00Z"),
    ],
    FETCHED,
  );
  const out = await checkEndpoint(deps(async () => five), { url: "https://edge.goldsky.com/body" });
  assert.notEqual(out, "invalid_host");
  if (out === "invalid_host") return;
  const parsed = checkEndpointOutput.safeParse(out);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.error.message);
  const text = JSON.stringify(out.lost_sales_30d);
  assert.match(text, /Delivered; the receipt was missing, so vet402 checks the chain before counting it/);
  assert.equal(out.lost_sales_30d?.not_counted_against_you[0]?.count, 5);
  assert.deepEqual(out.lost_sales_30d?.categories, []);
  assert.doesNotMatch(text, /Settle the payment/);
  assert.doesNotMatch(text, /"fix"/);
});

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
