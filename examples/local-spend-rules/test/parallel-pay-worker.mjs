#!/usr/bin/env node
import { x402Client } from "@x402/fetch";
import { withSpendRules } from "../src/hook.ts";

const rulesFile = process.env.SPEND_RULES_FILE;
const historyDir = process.env.SPEND_LEDGER_DIR;
const payer = `0x${"aa".repeat(20)}`;
const PAY_TO = "0x1111111111111111111111111111111111111111";
const NETWORK = "eip155:8453";
const RESOURCE_URL = "https://seller.example/api";

if (!rulesFile || !historyDir) {
  process.exit(2);
}

function makePaymentRequired() {
  return {
    x402Version: 2,
    resource: { url: RESOURCE_URL },
    accepts: [
      {
        scheme: "exact",
        network: NETWORK,
        amount: "10000",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: {},
      },
    ],
  };
}

const signed = [];
const client = x402Client.fromConfig({
  spendControls: false,
  schemes: [
    {
      network: NETWORK,
      client: {
        scheme: "exact",
        async createPaymentPayload(x402Version) {
          signed.push("signed");
          return { x402Version, payload: { fake: true } };
        },
      },
    },
  ],
});

withSpendRules(client, { rulesFile, historyDir, payer });
const pr = makePaymentRequired();
const outcomes = await Promise.allSettled([client.createPaymentPayload(pr), client.createPaymentPayload(pr)]);
const ok = outcomes.filter((o) => o.status === "fulfilled").length;
console.log(JSON.stringify({ pid: process.pid, ok, signed: signed.length }));
process.exit(ok >= 1 ? 0 : 1);