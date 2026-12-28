// docs/openapi.yaml の例（10 操作）を、本物の処理に偽の読み手を差して動かす。DB・ネットワークは使わない。
// 入口: OPENAPI_EXAMPLE_RUNS。tests/openapi-examples-1228.test.ts が、例の要求を渡して答えの形を例と突き合わせる。
import { NextRequest } from "next/server";
import { pad } from "viem";
import { handleAfterPay } from "@/lib/after-pay/handle";
import { handleCheck } from "@/lib/api/check-handler";
import { handleCheckBatch } from "@/lib/api/check-batch-handler";
import { handlePresign } from "@/lib/api/presign-handler";
import { buildDeliveryFeedPayload } from "@/lib/delivery/sellers-feed";
import { parseDeliverySellersQuery } from "@/lib/delivery/sellers-feed-query";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import type { McpDeps } from "@/lib/mcp/tools";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { handlePaymentProof, readPaymentProof } from "@/lib/payment-proof/handle";

const NOW = "2026-12-28T00:00:00.000Z";
const PAID_AT = "2026-12-27T06:30:00.000Z";
const SELLER = "https://api.example.com/v1/weather";
const OBS = "00000000-0000-4000-8000-000000000001";
const RECORD = `https://vet402.com/observatory/e/${OBS}`;
const BASE = "eip155:8453";
const PAYER = `0x${"11".repeat(20)}`;
const PAY_TO = `0x${"22".repeat(20)}`;
const TX = `0x${"ab".repeat(32)}` as `0x${string}`;
const USDC = BASE_USDC.toLowerCase();
const now = () => new Date(NOW);

function checkDeps(): McpDeps {
  const session = new ManualListLookupSession();
  session.seedPolicyForTest("example", PAY_TO, { effective: "none", visible: "none", isGlobal: false });
  return {
    now,
    resolve: async (q: string) => ({ resource: { observatory_id: OBS, canonical_url: q, method: "GET" }, endpoints: [] }),
    decide: async () => ({
      recommendation: "ALLOW",
      reason_codes: ["l0_pass", "l1_delivered"],
      reasons: [],
      facts: {
        l0: { status: "pass" },
        l1: { n_attempts: 3, n_delivered: 3, n_settled: 3, last_attempt_at: PAID_AT },
        l2: { status: "undeclared" },
        payees: [`${BASE}:${PAY_TO}`],
      },
      verified_terms: {
        purchase_id: `${BASE}:${TX}`,
        pay_to: PAY_TO,
        asset: USDC,
        amount: "10000",
        decimals: 6,
        network: BASE,
        scheme: "exact",
        protocol: "x402",
        verified_at: PAID_AT,
      },
      verified_pay_to_by_network: [{ network: BASE, pay_to: PAY_TO, purchase_id: `${BASE}:${TX}`, verified_at: PAID_AT }],
      scoredAt: NOW,
      freshness: { l0: NOW, l1: PAID_AT, l2: null },
      spending_halted: false,
      evidence_age: {
        last_delivered_at: PAID_AT,
        days_since_last_delivery: 0,
        last_paid_test_at: PAID_AT,
        tier: "fresh",
        max_recommendation: "ALLOW",
        waived_by_caller: false,
        fresh_within_days: 7,
        stale_after_days: 30,
        awaiting_confirmation: 0,
        awaiting_confirmation_since_last_delivery: 0,
        newest_awaiting_confirmation_at: null,
        text: "vet402 last saw content come back from a paid test on 2026-12-27.",
      },
      rules_version: "2026-12-24.2",
    }),
    l1Purchases: async () => [{ attempted_at: PAID_AT, network: BASE, status: "settled", tx_hash: TX, explorer_url: `https://basescan.org/tx/${TX}` }],
    sellerPage: {},
    hostExtras: async () => ({}),
    manualListSession: session,
  } as unknown as McpDeps;
}

/** 売り手の宣言（x402_endpoints.declared_schema の形）。 */
const WEATHER_SCHEMA = {
  properties: {
    input: {
      properties: {
        queryParams: {
          type: "object",
          required: ["city"],
          properties: { city: { type: "string", description: "City name" }, units: { type: "string", enum: ["metric", "imperial"] } },
        },
      },
    },
  },
};

function listing(n: number, url: string): FindListing {
  return {
    observatoryId: `00000000-0000-4000-8000-00000000000${n}`,
    resourceKey: url,
    url,
    description: "Current weather for a city.",
    priceAmount: "10000", priceAsset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    network: BASE,
    method: "GET",
    delivered30d: 12 - n,
    paidAttempts30d: 12 - n,
    resultUnseen30d: 0,
    lastAttemptAt: PAID_AT,
  } as FindListing;
}

const evm = () =>
  ({
    getChainId: async () => 8453,
    getBlockNumber: async () => 70_000_000n,
    getBlock: async () => ({ timestamp: 1_700_000_000n, number: 1n }),
    getTransactionReceipt: async () => ({
      status: "success",
      blockNumber: 68_000_000n,
      logs: [
        {
          address: BASE_USDC,
          topics: [
            "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
            pad(PAYER as `0x${string}`, { size: 32 }),
            pad(PAY_TO as `0x${string}`, { size: 32 }),
          ],
          data: `0x${10_000n.toString(16).padStart(64, "0")}`,
        },
      ],
    }),
  }) as never;

export type ExampleRun = (request: NextRequest) => Promise<unknown>;

async function bodyOf(res: Response): Promise<unknown> {
  const text = await res.text();
  if (res.status !== 200) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

/** 鍵は "METHOD path"。答えの本文を返す。erc8004/check と observatory/state は試験の側で別に確かめる。 */
export const OPENAPI_EXAMPLE_RUNS: Record<string, ExampleRun> = {
  // The options keyless-check-route.ts passes for GET /api/v1/check without a key.
  "get /api/v1/check": async (r) => bodyOf(await handleCheck(r, checkDeps(), { keyHint: true, allowEndpointPin: true, completeUrl: true })),
  "get /api/v1/decision": async (r) => bodyOf(await handleCheck(r, checkDeps(), { completeUrl: true })),
  "post /api/v1/check/presign": async (r) => bodyOf(await handlePresign(r, checkDeps())),
  "post /api/v1/check/batch": async (r) =>
    bodyOf(await handleCheckBatch(r, { apiKeyId: "example", plan: "free" } as never, { ...checkDeps(), apiKeyId: "example" } as never)),
  "get /api/v1/find": async (r) =>
    bodyOf(
      await handleFind(
        r,
        {
          db: null,
          findAlternatives: async () => ({
            fetchedAt: NOW,
            listings: [
              listing(1, SELLER),
              listing(2, "https://data.example.org/weather/current"),
              listing(3, "https://sky.example.net/weather"),
            ],
          }),
          checkRows: async (rows) =>
            new Map(rows.map((r) => [r.observatoryId, { recommendation: "ALLOW" as const, reason_codes: ["l0_pass", "l1_delivered"], checked_at: NOW, others: { payments: 41, wallets: 7 } }])),
          listingDetails: async (ids) =>
            new Map(
              ids.map((id) => [id, { declared: { declaredSchema: WEATHER_SCHEMA, declaredInput: { queryParams: { city: "Osaka" } } }, deliveredByNetwork: { [BASE]: 12 - Number(id.slice(-1)) } }]),
            ),
        },
        { allowLimit: true, completeUrl: true, shortRule: true },
      ),
    ),
  "get /api/v1/delivery/sellers.json": async (r) => {
    const query = parseDeliverySellersQuery(r.nextUrl.searchParams);
    if (typeof query === "string") throw new Error(query);
    return JSON.parse(
      JSON.stringify(
        buildDeliveryFeedPayload(
          {
            as_of: NOW,
            rows: [
              {
                endpoint_id: "e".repeat(64),
                url: SELLER,
                method: "GET",
                network: BASE,
                price_usd: 0.01,
                listed_in: "bazaar",
                bazaar_payers_30d: 4,
                paid_attempts_30d: 12,
                delivered_30d: 12,
                settled_not_delivered_30d: 0,
                last_attempt_at_30d: PAID_AT,
                last_delivered_at_30d: PAID_AT,
                last_delivered_network_30d: BASE,
                last_delivered_pay_to_30d: PAY_TO,
                last_delivered_tx_30d: TX,
                record_url: RECORD,
                listing_network: BASE,
                window_purchase_networks: [BASE],
                host: "api.example.com",
                policy_allows: [],
              },
            ],
          },
          query,
        ),
      ),
    );
  },
  "post /api/v1/payment-proof": async (r) => bodyOf(await handlePaymentProof(r, { now, readers: { evm } })),
  "post /api/v1/after-pay": async (r) =>
    bodyOf(
      await handleAfterPay(r, () => {
        const candidate = {
          ref: {
            endpoint_id: "e".repeat(64),
            resource_id: "r".repeat(64),
            observatory_id: OBS,
            canonical_url: SELLER,
            method: "GET",
            payee_id: `${BASE}:${PAY_TO}`,
            catalog_status: "listed" as const,
            first_seen: NOW,
            last_seen: NOW,
          },
          accepts: [{ network: BASE, pay_to: PAY_TO, asset: USDC }],
        };
        return {
          now,
          proof: (input) => readPaymentProof(input, { now, readers: { evm } }),
          listingsByUrl: async () => [candidate],
          listingsByTx: async () => [candidate],
          listingsByPayee: async () => [candidate],
          delivery: async () => ({
            field: {
              paidAttempts30d: 12,
              delivered30d: 12,
              settledNotDelivered30d: 0,
              deliveryRateLowerBps30d: 7575,
              deliveryRateBand30d: "provisional" as const,
              lastAttemptAt30d: PAID_AT,
              lastDeliveredAt30d: PAID_AT,
              recordUrl: RECORD,
              network: BASE,
            },
            purchase_networks: [BASE],
          }),
          lastDelivered: async () => ({ pay_to: PAY_TO, asset: USDC, amount_units: "10000", delivered_at: PAID_AT }),
          paidAt: async () => ({ state: "read" as const, value: "2026-12-27T23:59:00.000Z" }),
        };
      }),
    ),
};
