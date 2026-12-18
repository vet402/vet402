// (b) /.well-known/x402 lists the keyless Pro purchase. The keyed route stays off.
delete process.env.DATABASE_URL;

import { test } from "node:test";
import assert from "node:assert/strict";

import { PRO_USDC_PATH } from "@/lib/billing/pro-usdc-plan";
import { x402WellKnownDocument } from "@/lib/x402/well-known";

test("(b) /.well-known/x402 lists the keyless Pro resource", () => {
  const doc = x402WellKnownDocument();
  const body = JSON.stringify(doc);
  assert.match(body, /pro\/keyless/);
  assert.ok(doc.resources.some((url) => url.endsWith("/api/v1/billing/pro/keyless")));
  assert.equal(body.includes(PRO_USDC_PATH), false);
  assert.equal(body.includes("buyProWithUsdc"), false);
});
