// 高1: 既知の網に正規化できない network は 400 invalid_network。
// 中1: 名乗った網に掲載中が無いとき、別の網の判定を主にしない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { pickPrimaryForUrlMethods } from "@/lib/answer/identify";
import { CHAIN_PROFILES } from "../packages/sdk/src/chain-profile.js";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { checkSeller, type CheckSellerDeps, type McpDeps } from "@/lib/mcp/tools";
import { handleCheck } from "@/lib/api/check-handler";
import { handlePresign } from "@/lib/api/presign-handler";
import { parseDeliverySellersQuery } from "@/lib/delivery/sellers-feed-query";
import { parsePayPolicyQuery } from "@/lib/delivery/pay-policy-query";
import { checkSellerOutput } from "@/lib/mcp/schemas";

const BASE = CHAIN_PROFILES.base.network;
const SEPOLIA = CHAIN_PROFILES["base-sepolia"].network;
const URL = "https://premise.s2s3.test/pay";
const RID = "b".repeat(64);
const SOL_ID = "ef27b27d-7b67-481f-9ef7-ac9949e12406";
const BASE_ID = "a734e597-18a8-41e5-9eb9-d779e3505884";

test("parseListingNetworkQuery: foo は invalid_network、空と既知の網は通る", () => {
  assert.equal(parseListingNetworkQuery("foo").ok, false);
  assert.equal(parseListingNetworkQuery("").ok, true);
  assert.deepEqual(parseListingNetworkQuery(null), { ok: true, pickOpts: {} });
  const base = parseListingNetworkQuery("base");
  assert.equal(base.ok && base.pickOpts.network, BASE);
  const sol = parseListingNetworkQuery("solana");
  assert.equal(sol.ok && sol.pickOpts.network, SOLANA_MAINNET_CAIP2);
  const sep = parseListingNetworkQuery("eip155:84532");
  assert.equal(sep.ok && sep.pickOpts.network, SEPOLIA);
});

test("名乗った網に掲載中が無い組は主を返さない", () => {
  const sol = {
    observatory_id: SOL_ID,
    resource_id: RID,
    canonical_url: URL,
    method: "POST",
    network: SOLANA_MAINNET_CAIP2,
    status: "active",
    first_seen_key: "2026-01-01T00:00:00.000000",
    matched_how: "exact" as const,
  };
  const base = { ...sol, observatory_id: BASE_ID, network: BASE, first_seen_key: "2026-02-01T00:00:00.000000" };
  assert.equal(pickPrimaryForUrlMethods([sol, base], URL, "POST", { network: SEPOLIA }), null);
  assert.equal(pickPrimaryForUrlMethods([sol, base], URL, "POST")?.observatory_id, BASE_ID);
  assert.equal(pickPrimaryForUrlMethods([sol, base], URL, "POST", { network: SOLANA_MAINNET_CAIP2 })?.observatory_id, SOL_ID);
});

function ref(id: string, network: string) {
  return {
    ref: {
      endpoint_id: id,
      resource_id: RID,
      observatory_id: id,
      canonical_url: URL,
      method: "POST",
      payee_id: null,
      catalog_status: "listed" as const,
      first_seen: null,
      last_seen: null,
    },
    network,
  };
}

function deps(): CheckSellerDeps {
  return {
    now: () => new Date("2026-12-11T00:00:00.000Z"),
    resolve: (async (_url: string, opts?: { network?: string }) => {
      if (opts?.network) return { resource: null, endpoints: [] };
      return {
        resource: {
          observatory_id: BASE_ID,
          resource_id: RID,
          canonical_url: URL,
          method: "POST",
          endpoint_id: BASE_ID,
          payee_id: null,
          catalog_status: "listed",
          first_seen: null,
          last_seen: null,
        },
        endpoints: [],
      };
    }) as unknown as McpDeps["resolve"],
    decide: (async (req: { observatoryId?: string }) => {
      if (req.observatoryId === SOL_ID) return { recommendation: "ALLOW" };
      if (req.observatoryId === BASE_ID) return { recommendation: "BLOCK" };
      return null;
    }) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    deliveredOnNetwork: async () => null,
    sameResourceListings: async () => [ref(SOL_ID, SOLANA_MAINNET_CAIP2), ref(BASE_ID, BASE)],
  };
}

test("check: 名乗った網に掲載が無いと recommendation は null で兄弟を見せる", async () => {
  const out = await checkSeller(deps(), { url: URL, method: "POST", network: SEPOLIA });
  const parsed = checkSellerOutput.safeParse(out);
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  assert.equal(out.not_in_catalog, false);
  assert.equal(out.recommendation, null);
  assert.equal(out.network_unmatched, true);
  assert.equal(out.delivered_on_network, null);
  assert.equal(out.record_url, null);
  assert.deepEqual(
    out.same_resource_listings.map((row) => [row.network, row.recommendation]).sort(),
    [
      [BASE, "BLOCK"],
      [SOLANA_MAINNET_CAIP2, "ALLOW"],
    ],
  );
});

test("check: カタログに無い URL は network_unmatched にしない", async () => {
  const empty = deps();
  empty.resolve = (async () => ({ resource: null, endpoints: [] })) as unknown as McpDeps["resolve"];
  const out = await checkSeller(empty, { url: "https://missing.example/pay", network: SEPOLIA });
  assert.equal(out.not_in_catalog, true);
  assert.equal(out.network_unmatched, undefined);
  assert.equal(out.recommendation, null);
});

test("check と presign の入口は foo を 400 invalid_network にする", async () => {
  const check = await handleCheck(
    new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}&method=POST&network=foo`),
    deps(),
  );
  assert.equal(check.status, 400);
  assert.equal(((await check.json()) as { error: string }).error, "invalid_network");

  const challenge = {
    x402Version: 2,
    resource: { url: URL },
    accepts: [{ scheme: "exact", network: BASE, amount: "1000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x36038e1d712c5e39f35952164ec58ec2b96caee7" }],
  };
  const presign = await handlePresign(
    new Request(`https://vet402.com/api/v1/check/presign?network=foo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(challenge),
    }),
    deps(),
  );
  assert.equal(presign.status, 400);
  assert.equal(((await presign.json()) as { error: string }).error, "invalid_network");
});

test("resolve と decision の入口は foo を 400 invalid_network にする", async () => {
  const { GET: resolveGet } = await import("@/app/api/v1/resolve/route");
  const resolve = await resolveGet(
    new NextRequest(`http://localhost/api/v1/resolve?q=${encodeURIComponent(URL)}&network=foo`, { headers: { "x-real-ip": "198.51.100.21" } }),
  );
  assert.equal(resolve.status, 400);
  assert.equal(((await resolve.json()) as { error: string }).error, "invalid_network");

  const { GET: decisionGet } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const decision = await decisionGet(
    new NextRequest(`http://localhost/api/v1/resources/${RID}/decision?role=payer&network=foo`, { headers: { "x-real-ip": "198.51.100.22" } }),
    { params: Promise.resolve({ resourceId: RID }) },
  );
  assert.equal(decision.status, 400);
  assert.equal(((await decision.json()) as { error: string }).error, "invalid_network");
});

test("MCP check_x402_seller は foo を invalid_network にする", async () => {
  const { POST } = await import("@/app/api/mcp/route");
  const req = new NextRequest("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      "x-real-ip": "198.51.100.23",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "check_x402_seller", arguments: { url: URL, network: "foo" } },
    }),
  });
  const res = await POST(req);
  const text = await res.text();
  assert.match(text, /invalid_network/);
  assert.equal(res.status === 200 || res.status === 400, true);
});

test("observatory の network フィルタは未知の網を invalid_network にする", () => {
  assert.equal(parseDeliverySellersQuery(new URLSearchParams("network=foo")), "invalid_network");
  assert.equal(parsePayPolicyQuery(new URLSearchParams("network=foo")), "invalid_network");
  assert.equal(parseDeliverySellersQuery(new URLSearchParams("network=eip155:8453&network=eip155:1")), "invalid");
  const known = parseDeliverySellersQuery(new URLSearchParams("network=base"));
  assert.equal(typeof known === "object" && known.network, BASE);
});
