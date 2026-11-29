import { test } from "node:test";
import assert from "node:assert/strict";
import { presign } from "../src/presign.ts";

const CHALLENGE = {
  x402Version: 2,
  resource: { url: "https://api.example.com/v1/item" },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:42161",
      amount: "7000",
      asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      payTo: "0x0000000000000000000000000000000000000d04",
    },
  ],
};

const MOCK_RESPONSE = {
  resource_url: "https://api.example.com/v1/item",
  recommendation: "ALLOW",
  reason_codes: ["l0_pass"],
  accepts: [
    {
      index: 0,
      readable: true,
      scheme: "exact",
      network: "eip155:42161",
      asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      amount: "7000",
      pay_to: "0x0000000000000000000000000000000000000d04",
      terms_match: true,
      reason_codes: [],
    },
  ],
  matching_accepts: [0],
};

test("presign forwards 402 JSON verbatim and sends no auth headers", async () => {
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  let seenBody = "";
  const fetchFn: typeof fetch = async (input, init) => {
    seenUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seenInit = init;
    seenBody = typeof init?.body === "string" ? init.body : "";
    return Response.json(MOCK_RESPONSE);
  };

  await presign(CHALLENGE, { fetch: fetchFn, origin: "https://vet402.test" });
  assert.equal(seenUrl, "https://vet402.test/api/v1/check/presign");
  assert.equal(seenInit?.method, "POST");
  const headers = new Headers(seenInit?.headers);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("authorization"), null);
  assert.equal(headers.get("x-api-key"), null);
  assert.deepEqual(JSON.parse(seenBody), CHALLENGE);
});