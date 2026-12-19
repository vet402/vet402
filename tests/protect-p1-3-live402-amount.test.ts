// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-p1-3-live402-amount.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import {
  live402AmountUsdForPlan,
  resolveProtectPlanAmount,
  resolveProtectPlanAmountUsd,
} from "@/lib/protect/safe-pay-plan-protect";

const URL = "https://seller.example/paid";
const PAY = "0x1111111111111111111111111111111111111111";
const PUBLIC = [{ address: "93.184.216.34", family: 4 as const }];

function challengeBody(accepts: unknown[]) {
  return JSON.stringify({ x402Version: 2, resource: { url: URL }, accepts });
}

function accept(amount: string) {
  return {
    scheme: "exact",
    network: "eip155:8453",
    amount,
    asset: BASE_USDC,
    payTo: PAY,
  };
}

const planBase = {
  pay_to: PAY,
  network: "eip155:8453",
};

test("live402AmountUsdForPlan reads matching accept amount", async () => {
  const usd = await live402AmountUsdForPlan(URL, "GET", planBase, {
    fetchImpl: async () =>
      new Response(challengeBody([accept("2500000")]), {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent",
  });
  assert.equal(usd, 2.5);
});

test("live402AmountUsdForPlan returns null when no USDC accept", async () => {
  const usd = await live402AmountUsdForPlan(URL, "GET", planBase, {
    fetchImpl: async () =>
      new Response(challengeBody([]), {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent",
  });
  assert.equal(usd, null);
});

test("live402AmountUsdForPlan returns null when response is not 402", async () => {
  const usd = await live402AmountUsdForPlan(URL, "GET", planBase, {
    fetchImpl: async () => new Response("ok", { status: 200 }),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent",
  });
  assert.equal(usd, null);
});

test("missing plan pay_to uses the single live USDC amount (spec 360)", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: null, network: "eip155:8453" },
    null,
    {
      fetchImpl: async () =>
        new Response(challengeBody([accept("1000000")]), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "known");
  assert.equal(resolved.amountUsd, 1);
});

test("missing plan network uses the single live USDC amount (spec 360)", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: null },
    null,
    {
      fetchImpl: async () =>
        new Response(challengeBody([accept("1000000")]), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "known");
  assert.equal(resolved.amountUsd, 1);
});

test("missing keys with two USDC rows stay unverified", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: null, network: null },
    null,
    {
      fetchImpl: async () =>
        new Response(
          challengeBody([
            accept("1000000"),
            { ...accept("2000000"), payTo: "0x2222222222222222222222222222222222222222" },
          ]),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);
});

test("same USD with different payTo and missing plan pay_to is unverified", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: null, network: "eip155:8453" },
    null,
    {
      fetchImpl: async () =>
        new Response(
          challengeBody([
            { ...accept("1000000"), payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
            { ...accept("1000000"), payTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
          ]),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);
});

test("same USD with different network and missing plan network is unverified", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: null },
    null,
    {
      fetchImpl: async () =>
        new Response(
          challengeBody([
            accept("1000000"),
            {
              ...accept("1000000"),
              network: "eip155:42161",
              asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
            },
          ]),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);
});

test("duplicate rows with the same payTo network and amount count as one", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: null, network: "eip155:8453" },
    null,
    {
      fetchImpl: async () =>
        new Response(challengeBody([accept("1000000"), accept("1000000")]), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "known");
  assert.equal(resolved.amountUsd, 1);
});

test("both keys present still reject a mismatched live USDC row", async () => {
  const resolved = await resolveProtectPlanAmount(
    URL,
    "GET",
    { suggested_max_usd: null, pay_to: PAY, network: "eip155:8453" },
    null,
    {
      fetchImpl: async () =>
        new Response(
          challengeBody([{ ...accept("1000000"), payTo: "0x2222222222222222222222222222222222222222" }]),
          { status: 402, headers: { "content-type": "application/json" } },
        ),
      resolve: async () => PUBLIC,
      dbPresent: false,
      catalogLookup: async () => "absent",
    },
  );
  assert.equal(resolved.amountStatus, "unverified");
  assert.equal(resolved.amountUsd, null);
});

test("live402AmountUsdForPlan returns null on fetch timeout", async () => {
  const usd = await live402AmountUsdForPlan(URL, "GET", planBase, {
    timeoutMs: 5,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      }),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent",
  });
  assert.equal(usd, null);
});

function zeroOnlyDeps() {
  return {
    fetchImpl: async () =>
      new Response(challengeBody([accept("0")]), {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
    resolve: async () => PUBLIC,
    dbPresent: false,
    catalogLookup: async () => "absent" as const,
  };
}

test("number-only amount APIs return null for a zero-only USDC row (status invalid)", async () => {
  const plan = { ...planBase, suggested_max_usd: null };
  const resolved = await resolveProtectPlanAmount(URL, "GET", plan, undefined, zeroOnlyDeps());
  assert.equal(resolved.amountStatus, "invalid");
  assert.equal(await live402AmountUsdForPlan(URL, "GET", planBase, zeroOnlyDeps()), null);
  assert.equal(await resolveProtectPlanAmountUsd(URL, "GET", plan, undefined, zeroOnlyDeps()), null);
});

test("resolveProtectPlanAmountUsd returns the amount only when the status is known", async () => {
  const plan = { ...planBase, suggested_max_usd: null };
  const deps = { ...zeroOnlyDeps(), fetchImpl: async () =>
    new Response(challengeBody([accept("2500000")]), { status: 402, headers: { "content-type": "application/json" } }) };
  assert.equal(await resolveProtectPlanAmountUsd(URL, "GET", plan, undefined, deps), 2.5);
});
