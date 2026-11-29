import { test } from "node:test";
import assert from "node:assert/strict";
import { buyMppListingAfterCheck } from "../src/flow.ts";
import { payDecisionFromCheck } from "../src/vet402.ts";

const LISTING = "https://seller.example/mpp/resource";

type MockState = {
  vet402: { recommendation: string; not_in_catalog?: boolean; reason_codes?: string[]; receipt?: unknown };
  payCalls: number;
  verifyCalls: number;
};

function mockFetch(state: MockState): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === LISTING) {
      return new Response("payment required", {
        status: 402,
        headers: { "www-authenticate": 'Payment method="tempo" intent="charge"' },
      });
    }
    if (url.startsWith("https://vet402.test/api/v1/check")) {
      return Response.json(state.vet402);
    }
    if (url === "https://vet402.test/api/v1/receipts/verify" && init?.method === "POST") {
      state.verifyCalls++;
      return Response.json({ ok: true });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
}

test("BLOCK: vet402 check runs and pay is not called", async () => {
  const state: MockState = {
    vet402: { recommendation: "BLOCK", reason_codes: ["l1_never_delivered"] },
    payCalls: 0,
    verifyCalls: 0,
  };
  const out = await buyMppListingAfterCheck({
    resourceUrl: LISTING,
    fetchFn: mockFetch(state),
    checkBase: "https://vet402.test/api/v1/check",
    pay: async () => {
      state.payCalls++;
    },
  });
  assert.equal(out.outcome, "blocked");
  assert.match(out.reason, /BLOCK/);
  assert.equal(state.payCalls, 0);
});

test("ALLOW: pay runs after vet402 allow", async () => {
  const state: MockState = { vet402: { recommendation: "ALLOW", reason_codes: [] }, payCalls: 0, verifyCalls: 0 };
  const out = await buyMppListingAfterCheck({
    resourceUrl: LISTING,
    fetchFn: mockFetch(state),
    checkBase: "https://vet402.test/api/v1/check",
    pay: async () => {
      state.payCalls++;
    },
  });
  assert.equal(out.outcome, "paid");
  assert.equal(state.payCalls, 1);
});

test("receipt on ALLOW is verified once before pay", async () => {
  const state: MockState = {
    vet402: {
      recommendation: "ALLOW",
      receipt: {
        input_sha256: "abc",
        verdict: "ALLOW",
        as_of: "2026-11-30T00:00:00Z",
        signer: "0x0000000000000000000000000000000000000001",
        signature: "0xsig",
      },
    },
    payCalls: 0,
    verifyCalls: 0,
  };
  const out = await buyMppListingAfterCheck({
    resourceUrl: LISTING,
    fetchFn: mockFetch(state),
    checkBase: "https://vet402.test/api/v1/check",
    receiptVerifyUrl: "https://vet402.test/api/v1/receipts/verify",
    pay: async () => {
      state.payCalls++;
    },
  });
  assert.equal(out.outcome, "paid");
  assert.equal(state.verifyCalls, 1);
  assert.equal(out.receiptVerify?.ok, true);
  assert.equal(state.payCalls, 1);
});

test("mutation guard: removing BLOCK handling makes payDecision pay on BLOCK", () => {
  const broken = payDecisionFromCheck({ recommendation: "BLOCK", reason_codes: ["x"] });
  assert.equal(broken.pay, false, "if this fails, BLOCK no longer blocks in vet402.ts");
});
test("an answer that is not ALLOW, WARN or not_in_catalog does not pay", () => {
  assert.equal(payDecisionFromCheck({ recommendation: "MAYBE" } as never).pay, false);
  assert.equal(payDecisionFromCheck({ recommendation: null } as never).pay, false);
});

test("a receipt that does not verify stops before pay", async () => {
  const state: MockState = { vet402: { recommendation: "ALLOW", receipt: { signer: "0x0" } }, payCalls: 0, verifyCalls: 0 };
  const base = mockFetch(state);
  const fetchFn: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://vet402.test/api/v1/receipts/verify") {
      state.verifyCalls++;
      return Response.json({ ok: false, error: "invalid_signature" });
    }
    return base(input, init);
  };
  const out = await buyMppListingAfterCheck({
    resourceUrl: LISTING,
    fetchFn,
    checkBase: "https://vet402.test/api/v1/check",
    receiptVerifyUrl: "https://vet402.test/api/v1/receipts/verify",
    pay: async () => {
      state.payCalls++;
    },
  });
  assert.equal(out.outcome, "blocked");
  assert.equal(state.payCalls, 0);
  assert.equal(state.verifyCalls, 1);
});
