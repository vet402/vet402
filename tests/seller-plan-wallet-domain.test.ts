import test from "node:test";
import assert from "node:assert/strict";

import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { signSellerPlanPayment } from "../src/lib/billing/seller-plan-browser";
import { checkSignature, type BasePaymentPayload } from "../src/lib/x402/base-usdc";
import { SELLER_PLAN_PAY_TO } from "../src/lib/billing/seller-plan-terms";
import type { EthProvider } from "../src/lib/wallet/eip1193";

/**
 * A wallet that hashes eth_signTypedData_v4 the way MetaMask does: the domain uses only the fields listed in
 * types.EIP712Domain, and an empty list when the dApp leaves it out (@metamask/eth-sig-util sanitizeData).
 */
function metamaskLikeWallet() {
  const account = privateKeyToAccount(generatePrivateKey());
  const eth: EthProvider = {
    async request({ method, params }) {
      assert.equal(method, "eth_signTypedData_v4");
      const [, json] = params as [string, string];
      const data = JSON.parse(json) as {
        types: Record<string, { name: string; type: string }[]>;
        domain: Record<string, unknown>;
        primaryType: string;
        message: Record<string, unknown>;
      };
      const domainFields = data.types.EIP712Domain ?? [];
      const domain = Object.fromEntries(domainFields.map((f) => [f.name, data.domain[f.name]]));
      const { EIP712Domain: _omit, ...types } = data.types;
      void _omit;
      return account.signTypedData({ domain, types, primaryType: data.primaryType, message: data.message } as never);
    },
  };
  return { eth, address: account.address };
}

const quote = {
  x402Version: 2,
  resource: { url: "https://vet402.com/api/v1/billing/seller-plan?host=example.com" },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      amount: "29000000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: SELLER_PLAN_PAY_TO,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    },
  ],
};

test("a MetaMask-style signature of the seller plan payment passes the server's signature check", async () => {
  const w = metamaskLikeWallet();
  const { header } = await signSellerPlanPayment(w.eth, w.address, quote as never);
  const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as BasePaymentPayload;
  assert.equal(await checkSignature(payment), true);
});
