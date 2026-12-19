// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-mandate-limits.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { buildMinimalExactMandate, buildZkRangeMandate } from "@/lib/mandate/test-build";
import { verifyMandate } from "@/lib/mandate/verify";
import {
  mandateRecoverCallCountForTests,
  resetMandateRecoverCallCountForTests,
} from "@/lib/mandate/eip712";
import { setMandateIssuerVerifierForTests } from "@/lib/mandate/issuer";
import {
  setMandateRevocationFetcherForTests,
  setMandateRevocationListVerifierForTests,
} from "@/lib/mandate/revocation";

afterEach(() => {
  setMandateIssuerVerifierForTests(null);
  setMandateRevocationFetcherForTests(null);
  setMandateRevocationListVerifierForTests(null);
  resetMandateRecoverCallCountForTests();
});

test("review r5 mid2: oversized signature is rejected before signer recovery", async () => {
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const oversized = {
    ...mandate,
    signature: `0x${"ab".repeat(8193)}`,
  };
  resetMandateRecoverCallCountForTests();
  const out = await verifyMandate({
    mandate: oversized,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assert.deepEqual(out, { error: "invalid_input" });
  assert.equal(mandateRecoverCallCountForTests(), 0);
});

test("review r5 mid2: signature shorter than 65 bytes is rejected before signer recovery", async () => {
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const short = {
    ...mandate,
    signature: `0x${"ab".repeat(64)}`,
  };
  resetMandateRecoverCallCountForTests();
  const out = await verifyMandate({
    mandate: short,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assert.deepEqual(out, { error: "invalid_input" });
  assert.equal(mandateRecoverCallCountForTests(), 0);
});

test("review r5 mid2: oversized zk_proof_hex is rejected before signer recovery", async () => {
  const mandate = await buildZkRangeMandate({ maxAmountBase: 10n });
  const oversized = {
    ...mandate,
    zk_proof_hex: `0x${"cd".repeat(4097)}`,
  };
  resetMandateRecoverCallCountForTests();
  const out = await verifyMandate({
    mandate: oversized,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assert.deepEqual(out, { error: "invalid_input" });
  assert.equal(mandateRecoverCallCountForTests(), 0);
});

test("review r5 mid2: public HTTP verify rejects a body over 64 KiB with 413", async () => {
  const { POST } = await import("@/app/api/v1/mandate/verify/route");
  const { NextRequest } = await import("next/server");
  const body = "x".repeat(64 * 1024 + 1);
  const req = new NextRequest("http://localhost:3000/api/v1/mandate/verify", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      "x-real-ip": "198.51.100.77",
    },
    body,
  });
  const res = await POST(req);
  assert.equal(res.status, 413);
});
