// The README line of @vet402/sdk `vet402BeforeSign`, run through the x402Client and x402HTTPClient of @x402/core with a
// real EIP-712 signature, fake vet402 answers and no network. The steps are the ones @x402/fetch takes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { vet402BeforeSign } from "../packages/sdk/src/before-sign";

const BASE = "eip155:8453";
const CALLED = "https://seller.example/v1/forecast";
const accept = {
  scheme: "exact",
  network: BASE,
  amount: "1000",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0x000000000000000000000000000000000000dEaD",
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
};

async function sign(recommendation: string, stated: string, handOver = true) {
  const looked: string[] = [];
  let signatures = 0;
  const account = privateKeyToAccount(generatePrivateKey());
  const signer = {
    address: account.address,
    signTypedData: (message: Parameters<typeof account.signTypedData>[0]) => {
      signatures += 1;
      return account.signTypedData(message);
    },
  };
  const client = new x402Client().register(BASE, new ExactEvmScheme(signer as never));
  const http: x402HTTPClient = vet402BeforeSign(client, new x402HTTPClient(client), {
    fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
      const { url } = JSON.parse(String(init?.body)) as { url: string };
      looked.push(url);
      return Response.json({ recommendation, reason_codes: [], not_in_catalog: false, accepts: [{ ...accept, terms_match: true, reason_codes: [] }] });
    }) as typeof fetch,
  });
  const header = Buffer.from(JSON.stringify({ x402Version: 2, resource: { url: stated }, accepts: [accept] })).toString("base64");
  const paymentRequired = http.getPaymentRequiredResponse((name) => (name.toLowerCase() === "payment-required" ? header : null), undefined);
  if (handOver) await http.handlePaymentRequired(paymentRequired, CALLED);
  const stopped = await client.createPaymentPayload(paymentRequired).then(() => "", (e: Error) => e.message);
  return { signatures, looked, stopped };
}

test("x402Client signs once when vet402's record of the called URL is ALLOW", async () => {
  assert.deepEqual(await sign("ALLOW", CALLED), { signatures: 1, looked: [CALLED], stopped: "" });
});

test("x402Client does not sign on BLOCK for the called URL, and the lookup uses that URL", async () => {
  const r = await sign("BLOCK", "https://other.example/x");
  assert.equal(r.signatures, 0);
  assert.deepEqual(r.looked, [CALLED]);
  assert.match(r.stopped, /vet402 says BLOCK/);
});

test("x402Client does not sign when the called URL was not handed over", async () => {
  const r = await sign("ALLOW", CALLED, false);
  assert.equal(r.signatures, 0);
  assert.match(r.stopped, /request_url_missing/);
});

test("the SDK README shows vet402BeforeSign before vet402BeforePaymentHook", () => {
  const readme = readFileSync("packages/sdk/README.md", "utf8");
  const line = "const http = vet402BeforeSign(client, new x402HTTPClient(client));";
  assert.ok(readme.includes(line));
  assert.ok(readme.includes("wrapFetchWithPayment(directFetch, http)"));
  assert.ok(readme.includes('fetch(input, { ...init, redirect: "error" })'));
  assert.ok(readme.includes("axios.create({ maxRedirects: 0 })"));
  assert.ok(readme.includes("The lookup uses the URL you called."));
  assert.ok(readme.indexOf(line) < readme.indexOf("client.onBeforePaymentCreation(vet402BeforePaymentHook("));
});
