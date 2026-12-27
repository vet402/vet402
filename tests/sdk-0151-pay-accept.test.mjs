// sdk-0151 row 3: pay() and payOrRefuse pick the same accept; refuse when canonical costs more.
import "../packages/sdk/test/_fresh-guard.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pay } from "../packages/sdk/dist/index.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x36038e1d712c5e39f35952164ec58ec2b96caee7";
const URL_A = "https://seller.example/v1/sdk0151";
const API = "https://vet402.com/api/v1";
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64");

test("non-canonical cheap then canonical expensive on one payee refuses without signing", async () => {
  const noncanonical = {
    scheme: "exact",
    network: "eip155:8453",
    asset: USDC,
    amount: "10000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: { name: "Not USDC", version: "9" },
  };
  const canonical = {
    scheme: "exact",
    network: "eip155:8453",
    asset: USDC,
    amount: "20000",
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: { name: "USD Coin", version: "2" },
  };
  let signatures = 0;
  const account = {
    address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
    signTypedData: async () => {
      signatures += 1;
      return `0x${"ab".repeat(65)}`;
    },
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/resolve")) {
      return new Response(JSON.stringify({ resource: { resource_id: "a".repeat(64), payee_id: `eip155:8453:${PAY_TO}` } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.startsWith(`${API}/resources/`)) {
      return new Response(
        JSON.stringify({
          recommendation: "ALLOW",
          reason_codes: ["l0_pass"],
          facts: { l1: { n_delivered: 3, n_attempts: 3 } },
          degraded: false,
          verified_terms: {
            pay_to: PAY_TO,
            asset: USDC,
            amount: "10000",
            network: "eip155:8453",
            scheme: "exact",
            decimals: 6,
            protocol: "x402",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.startsWith(`${API}/`)) return new Response("{}", { status: 200 });
    assert.equal(url, URL_A);
    if (new Headers(init.headers).has("payment-signature")) {
      return new Response("{}", {
        status: 200,
        headers: {
          "payment-response": b64({
            success: true,
            transaction: `0x${"cd".repeat(32)}`,
            network: "eip155:8453",
            payer: account.address,
          }),
        },
      });
    }
    return new Response("{}", {
      status: 402,
      headers: { "payment-required": b64({ x402Version: 2, resource: { url: URL_A }, accepts: [noncanonical, canonical] }) },
    });
  };
  const r = await pay(URL_A, undefined, { account, fetch: fetchImpl });
  assert.equal(signatures, 0);
  assert.equal(r.status, "refused");
  assert.ok(r.reasonCodes.includes("price_above_declared"), r.reasonCodes.join(","));
});
