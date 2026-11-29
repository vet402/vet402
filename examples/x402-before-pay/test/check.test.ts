// The hook runs before the scheme signs: an abort means the scheme is never called.
// A fake scheme stands in for a wallet, so no key and no network are used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { x402Client } from "@x402/fetch";
import type { PaymentRequired, PaymentRequirements } from "@x402/fetch";
import { verdictFromVet402, withCounterpartyCheck, type CounterpartyCheck } from "../src/check.ts";

const PAY_TO = "0x1111111111111111111111111111111111111111";
const req: PaymentRequirements = {
  scheme: "exact",
  network: "eip155:84532",
  amount: "1000",
  asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  payTo: PAY_TO,
  maxTimeoutSeconds: 60,
  extra: {},
};
const paymentRequired = { x402Version: 2, resource: { url: "https://seller.example/api" }, accepts: [req] } as unknown as PaymentRequired;

function clientWithFakeScheme() {
  const signed: string[] = [];
  // The fake scheme has no default asset table, so spend controls are off in this test only.
  const client = x402Client.fromConfig({
    spendControls: false,
    schemes: [
      {
        network: "eip155:84532",
        client: {
          scheme: "exact",
          async createPaymentPayload(x402Version: number) {
            signed.push("signed");
            return { x402Version, payload: { fake: true } };
          },
        },
      },
    ],
  });
  return { client, signed };
}

test("a check that blocks aborts before the scheme signs", async () => {
  const { client, signed } = clientWithFakeScheme();
  const block: CounterpartyCheck = async () => ({ allow: false, reason: "test block" });
  withCounterpartyCheck(client, block);
  await assert.rejects(client.createPaymentPayload(paymentRequired), /test block/);
  assert.deepEqual(signed, []);
});

test("a check that allows lets the scheme sign", async () => {
  const { client, signed } = clientWithFakeScheme();
  withCounterpartyCheck(client, async () => ({ allow: true }));
  await client.createPaymentPayload(paymentRequired);
  assert.deepEqual(signed, ["signed"]);
});

test("a check that hangs aborts on the timeout", async () => {
  const { client, signed } = clientWithFakeScheme();
  withCounterpartyCheck(client, () => new Promise(() => {}), { timeoutMs: 50 });
  await assert.rejects(client.createPaymentPayload(paymentRequired), /timed out/);
  assert.deepEqual(signed, []);
});

test("a check that throws aborts", async () => {
  const { client, signed } = clientWithFakeScheme();
  withCounterpartyCheck(client, async () => {
    throw new Error("boom");
  });
  await assert.rejects(client.createPaymentPayload(paymentRequired), /boom/);
  assert.deepEqual(signed, []);
});

test("vet402 answers map to a verdict", () => {
  const ctx = { paymentRequired, selectedRequirements: req };
  const terms = { purchase_id: null, asset: req.asset, amount: "1000", decimals: 6 as const, scheme: "exact" as const, protocol: "x402" as const, verified_at: "2026-11-29T00:00:00Z" };
  const found = { resourceId: "r", evidenceUrl: "e", retrievedAt: "t", scoredAt: "t" };
  assert.equal(verdictFromVet402({ recommendation: "BLOCK", reasonCodes: ["l1_never_delivered"], verifiedTerms: null, ...found }, ctx).allow, false);
  assert.equal(verdictFromVet402({ recommendation: "UNKNOWN", reason: "not_found" }, ctx).allow, true);
  assert.equal(verdictFromVet402({ recommendation: "ALLOW", reasonCodes: [], verifiedTerms: { ...terms, pay_to: PAY_TO, network: "eip155:84532" }, ...found }, ctx).allow, true);
  assert.equal(verdictFromVet402({ recommendation: "ALLOW", reasonCodes: [], verifiedTerms: { ...terms, pay_to: "0x2222222222222222222222222222222222222222", network: "eip155:84532" }, ...found }, ctx).allow, false);
  assert.equal(verdictFromVet402({ recommendation: "ALLOW", reasonCodes: [], verifiedTerms: { ...terms, pay_to: "0x2222222222222222222222222222222222222222", network: "eip155:8453" }, ...found }, ctx).allow, true);
});
