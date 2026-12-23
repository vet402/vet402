// ============================================================
// Circle Gateway stage 1 (2026-12-22): gateway_pay_plan reads balances, fees and sellers.
// The Circle here is a fake: fetch is passed in and serves copies of the real responses
// read on 2026-12-22 (tests/fixtures/circle-gateway/). Nothing reaches the network.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const FIX = join(process.cwd(), "tests/fixtures/circle-gateway");
const fixture = (name: string) => JSON.parse(readFileSync(join(FIX, name), "utf8")) as Record<string, unknown>;
const INFO = fixture("info-2026-12-22.json") as { domains: { chain: string; network: string; domain: number; walletContract: { address: string; supportedTokens: string[] }; minterContract: { address: string; supportedTokens: string[] } }[] };
const SUPPORTED = fixture("supported-2026-12-22.json") as { kinds: { scheme: string; network: string; extra: { name: string; verifyingContract: string; assets: { symbol: string; address: string }[] } }[] };
const ESTIMATE = fixture("estimate-2026-12-22.json") as { body: { burnIntent: { spec: { sourceDomain: number; destinationDomain: number; sourceToken: string; destinationToken: string } } }[]; fees: { forwardingFee: string; perIntent: { domain: number; baseFee: string; transferFee?: string }[] } };

const USER = "0x1111111111111111111111111111111111111111";
const PAY_TO = "0x2222222222222222222222222222222222222222";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ARC_USDC = "0x3600000000000000000000000000000000000000";
const WALLET = "0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE";

// ------------------------------------------------------------
// Fixed table against the real responses
// ------------------------------------------------------------

test("fixed table matches /v1/info: same EVM domains, wallet and minter, USDC supported, no Celo", async () => {
  const { GATEWAY_CHAINS, GATEWAY_WALLET_MAINNET, GATEWAY_MINTER_MAINNET } = await import("@/lib/gateway/chains");
  const evm = INFO.domains.filter((d) => d.walletContract.address.startsWith("0x"));
  assert.deepEqual(
    evm.map((d) => d.domain).sort((a, b) => a - b),
    GATEWAY_CHAINS.map((c) => c.domain).sort((a, b) => a - b),
  );
  for (const d of evm) {
    const c = GATEWAY_CHAINS.find((x) => x.domain === d.domain)!;
    assert.equal(d.chain, c.circleName, `domain ${d.domain} name`);
    assert.equal(d.network, "Mainnet");
    assert.equal(d.walletContract.address.toLowerCase(), GATEWAY_WALLET_MAINNET);
    assert.equal(d.minterContract.address.toLowerCase(), GATEWAY_MINTER_MAINNET);
    assert.ok(d.walletContract.supportedTokens.includes("USDC"));
    assert.ok(d.minterContract.supportedTokens.includes("USDC"));
  }
  assert.equal(INFO.domains.some((d) => /celo/i.test(d.chain)), false, "Celo is not in Gateway");
  assert.equal(GATEWAY_CHAINS.some((c) => /celo/i.test(c.label) || c.caip2 === "eip155:42220"), false);
});

test("fixed table matches /v1/x402/supported: CAIP-2 and USDC address per chain, pinned GatewayWallet", async () => {
  const { GATEWAY_CHAINS, GATEWAY_WALLET_MAINNET, GATEWAY_BATCHED_NAME } = await import("@/lib/gateway/chains");
  assert.deepEqual(
    SUPPORTED.kinds.map((k) => k.network).sort(),
    GATEWAY_CHAINS.map((c) => c.caip2).sort(),
  );
  for (const k of SUPPORTED.kinds) {
    const c = GATEWAY_CHAINS.find((x) => x.caip2 === k.network)!;
    assert.equal(k.scheme, "exact");
    assert.equal(k.extra.name, GATEWAY_BATCHED_NAME);
    assert.equal(k.extra.verifyingContract.toLowerCase(), GATEWAY_WALLET_MAINNET);
    assert.equal(k.extra.assets.find((a) => a.symbol === "USDC")?.address.toLowerCase(), c.usdc, k.network);
    assert.equal(c.chainId, Number(k.network.split(":")[1]));
  }
});

test("fixed table matches /v1/estimate: domain to USDC for Arbitrum, Arc and Base", async () => {
  const { gatewayChainByDomain } = await import("@/lib/gateway/chains");
  for (const b of ESTIMATE.body) {
    const s = b.burnIntent.spec;
    assert.equal(s.sourceToken, gatewayChainByDomain(s.sourceDomain)!.usdc);
    assert.equal(s.destinationToken, gatewayChainByDomain(s.destinationDomain)!.usdc);
  }
});

// ------------------------------------------------------------
// Allow list
// ------------------------------------------------------------

test("gatewayRead refuses /v1/transfer and any path off the allow list before fetch", async () => {
  const { gatewayRead, GatewayPathNotAllowedError } = await import("@/lib/gateway/api");
  let calls = 0;
  const spy = (async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const refused: { method: "GET" | "POST"; path: string; enableForwarder?: boolean }[] = [
    { method: "POST", path: "/v1/transfer" },
    { method: "GET", path: "/v1/transfer/abc" },
    { method: "GET", path: "/v1/deposits" },
    { method: "POST", path: "/v1/x402/settle" },
    { method: "GET", path: "/v1/balances" },
    { method: "POST", path: "/v1/info" },
    { method: "POST", path: "/v1/estimate?x=1" },
    { method: "POST", path: "/v1/balances", enableForwarder: true },
  ];
  for (const r of refused) {
    await assert.rejects(gatewayRead(r, { fetch: spy }), GatewayPathNotAllowedError, `${r.method} ${r.path}`);
  }
  assert.equal(calls, 0, "fetch was called for a refused path");
  await gatewayRead({ method: "GET", path: "/v1/info" }, { fetch: spy });
  assert.equal(calls, 1);
});

test("api.ts has no code path to /v1/transfer", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/gateway/api.ts"), "utf8");
  const code = src.replace(/\/\/.*$/gm, "");
  assert.equal(/\/v1\/transfer/.test(code), false);
});

// ------------------------------------------------------------
// Fake Circle
// ------------------------------------------------------------

type Fake = {
  fetch: typeof fetch;
  calls: { method: string; url: string; body: unknown }[];
};

function fakeCircle(opts: {
  balances: Record<number, string> | { status: number } | "timeout";
  estimate?: "ok" | { status: number };
}): Fake {
  const calls: Fake["calls"] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init?.method ?? "GET", url, body });
    assert.ok(url.startsWith("https://gateway-api.circle.com/v1/"), url);
    assert.equal(init?.redirect, "error");
    if (url.endsWith("/v1/balances")) {
      if (opts.balances === "timeout") {
        const e = new Error("timed out");
        e.name = "TimeoutError";
        throw e;
      }
      if ("status" in opts.balances) return new Response("{}", { status: opts.balances.status as number });
      const map = opts.balances as Record<number, string>;
      const req = body as { token: string; sources: { depositor: string; domain: number }[] };
      return Response.json({
        token: "USDC",
        balances: req.sources.map((s) => ({ domain: s.domain, depositor: s.depositor, balance: map[s.domain] ?? "0", pendingBatch: "0" })),
      });
    }
    if (url.includes("/v1/estimate")) {
      if (opts.estimate && opts.estimate !== "ok") return new Response("{}", { status: opts.estimate.status });
      assert.ok(url.endsWith("?enableForwarder=true"));
      // Same fee table as the real 2026-12-22 response: Arbitrum 0.01 + 0.000001, Arc 0.0035, forwarding 0.052545.
      const real = new Map(ESTIMATE.fees.perIntent.map((p) => [p.domain, p]));
      const intents = body as { spec: { sourceDomain: number } }[];
      return Response.json({
        body: [],
        fees: {
          token: "USDC",
          total: "0",
          forwardingFee: ESTIMATE.fees.forwardingFee,
          perIntent: intents.map((i) => {
            const r = real.get(i.spec.sourceDomain) ?? { domain: i.spec.sourceDomain, baseFee: "0.0015", transferFee: "0.000001" };
            return { transferSpecHash: `0x${"0".repeat(64)}`, ...r, domain: i.spec.sourceDomain };
          }),
        },
      });
    }
    throw new Error(`fake Circle has no ${url}`);
  }) as typeof fetch;
  return { fetch: f, calls };
}

const baseExactSeller = {
  observatoryId: "11111111-1111-4111-8111-111111111111",
  url: "https://base-seller.example/api",
  method: "GET",
  rawAccepts: [
    { scheme: "exact", network: "eip155:8453", amount: "10000", asset: BASE_USDC, payTo: PAY_TO, extra: { name: "USD Coin", version: "2" } },
  ],
  delivered30d: 5,
  paidAttempts30d: 5,
};
const arcBatchedSeller = {
  observatoryId: "22222222-2222-4222-8222-222222222222",
  url: "https://arc-seller.example/api",
  method: "GET",
  rawAccepts: [
    { scheme: "exact", network: "eip155:5042", amount: "10000", asset: ARC_USDC, payTo: PAY_TO, extra: { name: "GatewayWalletBatched", version: "1", verifyingContract: WALLET } },
  ],
  delivered30d: 3,
  paidAttempts30d: 3,
};

async function plan(fake: Fake, rows: unknown[] | "db_down", address = USER) {
  const { buildGatewayPayPlan, gatewayPayPlanOutput } = await import("@/lib/mcp/gateway-pay-plan");
  const out = await buildGatewayPayPlan(address, {
    fetch: fake.fetch,
    readSellers: async () => {
      if (rows === "db_down") throw new Error("db down");
      return rows as never;
    },
    now: () => new Date("2026-12-22T12:00:00Z"),
  });
  gatewayPayPlanOutput.parse(out);
  return out;
}

test("zero balance: every chain 0, no route, can_pay false, no fee estimate", async () => {
  const fake = fakeCircle({ balances: {} });
  const out = await plan(fake, [baseExactSeller, arcBatchedSeller]);
  assert.equal(out.balances.status, "ok");
  assert.equal(out.balances.total_available_usdc, "0");
  assert.ok(out.balances.chains.every((c) => c.available_usdc === "0"));
  assert.equal(out.sellers.items.length, 0);
  assert.deepEqual(out.routes.map((r) => [r.route, r.status]), [["gateway_batched", "none"], ["mint_then_exact", "none"]]);
  assert.equal(out.can_pay, false);
  assert.equal(out.fees_status, "not_needed");
  assert.equal(fake.calls.filter((c) => c.url.includes("/v1/estimate")).length, 0);
  assert.equal(fake.calls.length, 1);
});

test("Arc 2 USDC, Base 0: Arc batched seller via gateway_batched at fee 0, Base exact seller via mint from Arc", async () => {
  const fake = fakeCircle({ balances: { 26: "2" } });
  const out = await plan(fake, [baseExactSeller, arcBatchedSeller]);
  assert.equal(out.balances.total_available_usdc, "2");
  assert.equal(out.balances.chains.find((c) => c.domain === 26)?.available_usdc, "2");
  assert.equal(out.balances.chains.find((c) => c.domain === 6)?.available_usdc, "0");
  assert.equal(out.can_pay, true);
  assert.equal(out.fees_status, "ok");

  const arc = out.sellers.items.find((s) => s.url === arcBatchedSeller.url)!;
  assert.equal(arc.route, "gateway_batched");
  assert.equal(arc.source_chain, "Arc");
  assert.equal(arc.fee_usdc, "0");
  assert.equal(arc.fee_basis, "circle_lists_no_per_payment_fee");
  assert.equal(arc.total_usdc, "0.01");
  assert.equal(arc.payable, "yes");

  const base = out.sellers.items.find((s) => s.url === baseExactSeller.url)!;
  assert.equal(base.route, "mint_then_exact");
  assert.equal(base.seller_network, "eip155:8453");
  assert.equal(base.source_chain, "Arc");
  // 0.0035 burn on Arc + 0 transfer fee + 0.052545 forwarding to Base
  assert.equal(base.fee_usdc, "0.056045");
  assert.equal(base.total_usdc, "0.066045");
  assert.equal(base.fee_exceeds_price, true);
  assert.equal(base.fee_basis, "circle_estimate");
  assert.match(base.record_url, /\/observatory\/e\/11111111-/);

  assert.deepEqual(out.routes.map((r) => [r.route, r.status, r.sellers, r.signatures]), [
    ["gateway_batched", "available", 1, 1],
    ["mint_then_exact", "available", 1, 2],
  ]);

  // One estimate: Arc to Base, recipient and depositor are the user, value = the price, Circle mints.
  const est = fake.calls.filter((c) => c.url.includes("/v1/estimate"));
  assert.equal(est.length, 1);
  const intents = est[0].body as { spec: Record<string, unknown> }[];
  assert.equal(intents.length, 1);
  const pad = `0x${"0".repeat(24)}${USER.slice(2)}`;
  assert.equal(intents[0].spec.sourceDomain, 26);
  assert.equal(intents[0].spec.destinationDomain, 6);
  assert.equal(intents[0].spec.destinationRecipient, pad);
  assert.equal(intents[0].spec.sourceDepositor, pad);
  assert.equal(intents[0].spec.sourceSigner, pad);
  assert.equal(intents[0].spec.value, "10000");
  assert.equal(fake.calls.some((c) => c.url.includes("/v1/transfer")), false);
});

test("Arc balance does not pay a Base GatewayWalletBatched seller by gateway_batched (per-chain balance)", async () => {
  const baseBatched = {
    ...arcBatchedSeller,
    observatoryId: "33333333-3333-4333-8333-333333333333",
    url: "https://base-batched.example/api",
    rawAccepts: [
      { scheme: "exact", network: "eip155:8453", amount: "10000", asset: BASE_USDC, payTo: PAY_TO, extra: { name: "GatewayWalletBatched", version: "1", verifyingContract: WALLET } },
    ],
  };
  const out = await plan(fakeCircle({ balances: { 26: "2" } }), [baseBatched]);
  assert.equal(out.sellers.items.length, 0);
  assert.equal(out.routes[0].status, "none");
});

test("Circle 403, 500 and timeout: balances unknown, never 0, can_pay null", async () => {
  for (const balances of [{ status: 403 }, { status: 500 }, "timeout"] as const) {
    const fake = fakeCircle({ balances });
    const out = await plan(fake, [baseExactSeller, arcBatchedSeller]);
    assert.equal(out.balances.status, "unknown", String(balances));
    assert.equal(out.balances.total_available_usdc, null);
    assert.ok(out.balances.chains.every((c) => c.available_usdc === null));
    assert.equal(out.can_pay, null);
    assert.ok(out.routes.every((r) => r.status === "unknown"));
    assert.ok(out.sellers.items.every((s) => s.payable === "unknown" && s.fee_usdc === null));
    assert.equal(JSON.stringify(out.balances).includes('"0"'), false, "an unread balance was reported as 0");
    assert.equal(out.balances.unknown_reason, balances === "timeout" ? "timeout" : `http_${balances.status}`);
  }
});

test("estimate 500: mint route fee unknown, batched route still known", async () => {
  const out = await plan(fakeCircle({ balances: { 26: "2" }, estimate: { status: 500 } }), [baseExactSeller, arcBatchedSeller]);
  const base = out.sellers.items.find((s) => s.url === baseExactSeller.url)!;
  assert.equal(base.payable, "unknown");
  assert.equal(base.fee_usdc, null);
  assert.equal(out.fees_status, "unknown");
  assert.equal(out.sellers.items.find((s) => s.url === arcBatchedSeller.url)?.payable, "yes");
});

test("Ethereum is not a default source: Ethereum balance alone gives no mint route", async () => {
  const fake = fakeCircle({ balances: { 0: "10" } });
  const out = await plan(fake, [baseExactSeller]);
  assert.equal(out.balances.total_available_usdc, "10");
  assert.equal(out.sellers.items.length, 0);
  assert.equal(fake.calls.filter((c) => c.url.includes("/v1/estimate")).length, 0);
});

test("accepts outside the table are ignored: Celo, wrong asset, wrong GatewayWallet, permit2, over 5 USDC", async () => {
  const { gatewayAcceptsOf } = await import("@/lib/gateway/plan");
  const base = { scheme: "exact", amount: "10000", payTo: PAY_TO };
  assert.deepEqual(gatewayAcceptsOf([{ ...base, network: "eip155:42220", asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" }]), []);
  assert.deepEqual(gatewayAcceptsOf([{ ...base, network: "eip155:8453", asset: "0x0000000000000000000000000000000000000001" }]), []);
  assert.deepEqual(
    gatewayAcceptsOf([{ ...base, network: "eip155:5042", asset: ARC_USDC, extra: { name: "GatewayWalletBatched", version: "1", verifyingContract: PAY_TO } }]),
    [],
  );
  assert.deepEqual(gatewayAcceptsOf([{ ...base, network: "eip155:8453", asset: BASE_USDC, extra: { assetTransferMethod: "permit2" } }]), []);
  assert.deepEqual(gatewayAcceptsOf([{ ...base, network: "eip155:8453", asset: BASE_USDC, amount: "5000001" }]), []);
  assert.deepEqual(gatewayAcceptsOf([{ ...base, scheme: "upto", network: "eip155:8453", asset: BASE_USDC }]), []);
  assert.equal(gatewayAcceptsOf([{ ...base, network: "eip155:8453", asset: BASE_USDC }])[0]?.route, "mint_then_exact");
});

test("catalog unreadable: sellers unknown, balances still shown, can_pay null", async () => {
  const out = await plan(fakeCircle({ balances: { 26: "2" } }), "db_down");
  assert.equal(out.sellers.status, "unknown");
  assert.equal(out.balances.total_available_usdc, "2");
  assert.equal(out.can_pay, null);
});

test("output names Celo as outside Gateway and says vet402 is not a delegate", async () => {
  const out = await plan(fakeCircle({ balances: {} }), []);
  assert.deepEqual(out.not_gateway_chains, [{ chain: "Celo", network: "eip155:42220" }]);
  assert.ok(out.notes.some((n) => /Celo is not a Circle Gateway chain/.test(n)));
  assert.ok(out.notes.some((n) => /not a Gateway delegate/.test(n)));
});

test("a chain missing from Circle's balances answer is unknown, not 0", async () => {
  const fake = fakeCircle({ balances: { 26: "2" } });
  const drop = (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await fake.fetch(input, init);
    if (!String(input).endsWith("/v1/balances")) return res;
    const j = (await res.json()) as { token: string; balances: { domain: number }[] };
    return Response.json({ ...j, balances: j.balances.filter((b) => b.domain !== 6) });
  }) as typeof fetch;
  const out = await plan({ fetch: drop, calls: fake.calls }, [arcBatchedSeller]);
  assert.equal(out.balances.chains.find((c) => c.domain === 6)?.available_usdc, null);
  assert.equal(out.balances.chains.find((c) => c.domain === 26)?.available_usdc, "2");
  assert.equal(out.balances.total_available_usdc, null);
});

test("mint_then_exact needs price plus fee: 0.05 USDC on Arc does not pay a 0.01 Base seller at a 0.056045 fee", async () => {
  const out = await plan(fakeCircle({ balances: { 26: "0.05" } }), [baseExactSeller]);
  assert.equal(out.sellers.items.length, 0);
  assert.equal(out.fees_status, "ok");
  const enough = await plan(fakeCircle({ balances: { 26: "0.066045" } }), [baseExactSeller]);
  assert.equal(enough.sellers.items[0]?.payable, "yes");
});

test("a Circle body over 256 KB is refused while reading, and the stream is not read to the end", async () => {
  const { gatewayRead, GatewayReadError, GATEWAY_MAX_BODY_BYTES } = await import("@/lib/gateway/api");
  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  const endless = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    )) as typeof fetch;
  await assert.rejects(gatewayRead({ method: "GET", path: "/v1/info" }, { fetch: endless }), (e: unknown) => e instanceof GatewayReadError && e.reason === "too_large");
  assert.ok(pulled <= GATEWAY_MAX_BODY_BYTES / chunk.byteLength + 2, `pulled ${pulled} chunks`);
  assert.equal(cancelled, true);
  // Multi-byte characters count as bytes: 100k three-byte characters are 300 KB.
  const wide = (async () => new Response(`"${"\u3042".repeat(100_000)}"`, { status: 200 })) as typeof fetch;
  await assert.rejects(gatewayRead({ method: "GET", path: "/v1/info" }, { fetch: wide }), (e: unknown) => e instanceof GatewayReadError && e.reason === "too_large");
  const small = (async () => new Response(JSON.stringify({ ok: "\u3042" }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await gatewayRead({ method: "GET", path: "/v1/info" }, { fetch: small }), { ok: "\u3042" });
});

test("same address within 30 seconds reuses the plan, then reads Circle again. Unread balances are not kept", async () => {
  const { GatewayPlanCache, runGatewayPayPlanTool, GATEWAY_PLAN_CACHE_TTL_MS } = await import("@/lib/mcp/gateway-pay-plan");
  assert.equal(GATEWAY_PLAN_CACHE_TTL_MS, 30_000);
  let clock = 0;
  const cache = new GatewayPlanCache(() => clock);
  const fake = fakeCircle({ balances: { 26: "2" } });
  const deps = { fetch: fake.fetch, readSellers: async () => [], cache };
  const state = { unavailable: false };
  const balanceReads = () => fake.calls.filter((c) => c.url.endsWith("/v1/balances")).length;
  // Letters a to f, so a missing lowercase step changes the key.
  const MIXED = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
  await runGatewayPayPlanTool({ address: MIXED.toLowerCase() }, deps, state);
  clock = 29_999;
  await runGatewayPayPlanTool({ address: MIXED }, deps, state);
  await runGatewayPayPlanTool({ address: `0x${MIXED.slice(2).toUpperCase()}` }, deps, state);
  assert.equal(balanceReads(), 1, "same address in another case read Circle again");
  await runGatewayPayPlanTool({ address: USER }, deps, state);
  assert.equal(balanceReads(), 2);
  clock = 0;
  await runGatewayPayPlanTool({ address: USER }, deps, state);
  assert.equal(balanceReads(), 2);
  clock = 29_999;
  await runGatewayPayPlanTool({ address: "0x3333333333333333333333333333333333333333" }, deps, state);
  assert.equal(balanceReads(), 3, "another address shares the entry");
  clock = 30_000;
  await runGatewayPayPlanTool({ address: MIXED }, deps, state);
  assert.equal(balanceReads(), 4, "entry outlived 30 s");

  const down = fakeCircle({ balances: { status: 500 } });
  const downDeps = { fetch: down.fetch, readSellers: async () => [], cache: new GatewayPlanCache(() => 0) };
  await runGatewayPayPlanTool({ address: USER }, downDeps, state);
  await runGatewayPayPlanTool({ address: USER }, downDeps, state);
  assert.equal(down.calls.length, 2, "an unknown result was cached");
});

test("a plan with an unread part is not kept: fee estimate 500, catalog error, a chain missing from balances", async () => {
  const { GatewayPlanCache, runGatewayPayPlanTool } = await import("@/lib/mcp/gateway-pay-plan");
  const state = { unavailable: false };
  const reads = (f: Fake) => f.calls.filter((c) => c.url.endsWith("/v1/balances")).length;

  const feeDown = fakeCircle({ balances: { 26: "2" }, estimate: { status: 500 } });
  const d1 = { fetch: feeDown.fetch, readSellers: async () => [baseExactSeller] as never, cache: new GatewayPlanCache(() => 0) };
  const first = await runGatewayPayPlanTool({ address: USER }, d1, state);
  assert.equal((first.structuredContent as { fees_status: string }).fees_status, "unknown");
  await runGatewayPayPlanTool({ address: USER }, d1, state);
  assert.equal(reads(feeDown), 2, "plan with unknown fees was kept");

  const ok = fakeCircle({ balances: { 26: "2" } });
  let sellerCalls = 0;
  const d2 = {
    fetch: ok.fetch,
    readSellers: async () => {
      sellerCalls += 1;
      throw new Error("catalog down");
    },
    cache: new GatewayPlanCache(() => 0),
  };
  await runGatewayPayPlanTool({ address: USER }, d2, state);
  await runGatewayPayPlanTool({ address: USER }, d2, state);
  assert.equal(sellerCalls, 2, "plan with unknown sellers was kept");
  assert.equal(reads(ok), 2);

  const partial = fakeCircle({ balances: { 26: "2" } });
  const drop = (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await partial.fetch(input, init);
    if (!String(input).endsWith("/v1/balances")) return res;
    const j = (await res.json()) as { token: string; balances: { domain: number }[] };
    return Response.json({ ...j, balances: j.balances.filter((b) => b.domain !== 6) });
  }) as typeof fetch;
  const d3 = { fetch: drop, readSellers: async () => [], cache: new GatewayPlanCache(() => 0) };
  await runGatewayPayPlanTool({ address: USER }, d3, state);
  await runGatewayPayPlanTool({ address: USER }, d3, state);
  assert.equal(reads(partial), 2, "plan with a missing chain was kept");

  // Control: the same calls with every part read are kept.
  const full = fakeCircle({ balances: { 26: "2" } });
  const d4 = { fetch: full.fetch, readSellers: async () => [baseExactSeller] as never, cache: new GatewayPlanCache(() => 0) };
  await runGatewayPayPlanTool({ address: USER }, d4, state);
  await runGatewayPayPlanTool({ address: USER }, d4, state);
  assert.equal(reads(full), 1);
});

test("cache holds 500 addresses and drops the oldest first", async () => {
  const { GatewayPlanCache, GATEWAY_PLAN_CACHE_MAX } = await import("@/lib/mcp/gateway-pay-plan");
  assert.equal(GATEWAY_PLAN_CACHE_MAX, 500);
  const cache = new GatewayPlanCache(() => 0);
  const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;
  const value = { marker: true } as never;
  for (let i = 0; i <= GATEWAY_PLAN_CACHE_MAX; i++) cache.set(addr(i), value);
  assert.equal(cache.get(addr(0)), null, "501st address did not push out the oldest");
  assert.equal(cache.get(addr(1)), value);
  assert.equal(cache.get(addr(GATEWAY_PLAN_CACHE_MAX)), value);
});

test("a body that is still arriving when the time runs out is timeout", async () => {
  const { gatewayRead, GatewayReadError } = await import("@/lib/gateway/api");
  const slow = (async (_input: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"a":'));
          signal?.addEventListener("abort", () => controller.error(signal.reason));
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  await assert.rejects(
    gatewayRead({ method: "GET", path: "/v1/info" }, { fetch: slow, timeoutMs: 50 }),
    (e: unknown) => e instanceof GatewayReadError && e.reason === "timeout",
  );
});

// ------------------------------------------------------------
// MCP route
// ------------------------------------------------------------

async function post(body: unknown, ip = "192.0.2.77") {
  const { POST } = await import("@/app/api/mcp/route");
  const { NextRequest } = await import("next/server");
  const res = await POST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "x-real-ip": ip,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return { res, json: JSON.parse(line ? line.slice(5) : text) as { result: Record<string, unknown> } };
}

async function withFlag<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const prev = process.env.GATEWAY_PAY_PLAN_ENABLED;
  if (value === undefined) delete process.env.GATEWAY_PAY_PLAN_ENABLED;
  else process.env.GATEWAY_PAY_PLAN_ENABLED = value;
  try {
    return await run();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_PAY_PLAN_ENABLED;
    else process.env.GATEWAY_PAY_PLAN_ENABLED = prev;
  }
}

type ToolDef = { name: string; title: string; description: string; annotations: Record<string, unknown>; inputSchema: { properties: Record<string, { description?: string }>; additionalProperties?: unknown }; outputSchema: { additionalProperties?: unknown } };

test("flag off (default) or not exactly true: gateway_pay_plan is not in tools/list", async () => {
  for (const v of [undefined, "1", "TRUE ", "yes"]) {
    await withFlag(v, async () => {
      const l = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const names = (l.json.result.tools as ToolDef[]).map((t) => t.name);
      assert.equal(names.includes("gateway_pay_plan"), false, String(v));
    });
  }
});

test("the plan names the next tool: safe_pay_plan for an exact seller, the record for a batched one, null for none", async () => {
  const { nextAfterGatewayPlan } = await import("@/lib/mcp/gateway-pay-plan");
  const a = { url: "https://a.example/x", route: "gateway_batched" as const };
  const b = { url: "https://b.example/x", route: "mint_then_exact" as const };
  assert.deepEqual([nextAfterGatewayPlan([a, b])?.tool, nextAfterGatewayPlan([a, b])?.arguments], ["safe_pay_plan", { url: b.url }]);
  assert.deepEqual([nextAfterGatewayPlan([a])?.tool, nextAfterGatewayPlan([a])?.arguments], ["check_x402_seller", { url: a.url }]);
  assert.equal(nextAfterGatewayPlan([]), null);
});

test("flag on: listed read-only and open-world, strict output, English rules hold", async () => {
  await withFlag("true", async () => {
    const l = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = l.json.result.tools as ToolDef[];
    assert.equal(tools[0].name, "find_x402_sellers");
    const t = tools.find((x) => x.name === "gateway_pay_plan");
    assert.ok(t);
    assert.deepEqual(t.annotations, { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    assert.equal(t.outputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(t.inputSchema.properties), ["address"]);
    assert.match(t.description, /^Required/);
    assert.match(t.description, /Celo is not a Circle Gateway chain/);
    const texts = [t.title, t.description, t.inputSchema.properties.address.description ?? ""];
    for (const s of texts) {
      assert.doesNotMatch(s, /\b(we|our|us)\b/i, s);
      assert.doesNotMatch(s, /;/, s);
      assert.doesNotMatch(s, /[\u2013\u2014]| - /, s);
      assert.doesNotMatch(s, /,\s*not\b/i, s);
    }
  });
});

test("flag on: a bad address is an input error before any Circle read", async () => {
  await withFlag("true", async () => {
    for (const args of [{}, { address: "0x12" }, { address: "not-an-address" }]) {
      const r = await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "gateway_pay_plan", arguments: args } });
      assert.equal(r.res.status, 200);
      const result = r.json.result as { isError?: boolean; content: { text: string }[] };
      assert.equal(result.isError, true);
      assert.equal(JSON.parse(result.content[0].text).error, "invalid_gateway_address");
    }
  });
});

test("flag on: gateway_pay_plan has its own per-IP bucket mcp_gateway (default 15 per minute)", async () => {
  const { DEFAULT_GATEWAY_RATE_PER_MIN } = await import("@/app/api/mcp/route");
  assert.equal(DEFAULT_GATEWAY_RATE_PER_MIN, 15);
  const prev = process.env.MCP_GATEWAY_RATE_PER_MIN;
  process.env.MCP_GATEWAY_RATE_PER_MIN = "2";
  try {
    await withFlag("true", async () => {
      const callIt = () => post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "gateway_pay_plan", arguments: { address: "0x12" } } }, "192.0.2.88");
      assert.equal((await callIt()).res.status, 200);
      assert.equal((await callIt()).res.status, 200);
      const third = await callIt();
      assert.equal(third.res.status, 429);
      // Another tool from the same IP is not in this bucket.
      const other = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, "192.0.2.88");
      assert.equal(other.res.status, 200);
      // Another IP has its own count.
      assert.equal((await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "gateway_pay_plan", arguments: { address: "0x12" } } }, "192.0.2.89")).res.status, 200);
    });
  } finally {
    if (prev === undefined) delete process.env.MCP_GATEWAY_RATE_PER_MIN;
    else process.env.MCP_GATEWAY_RATE_PER_MIN = prev;
  }
});

test("the MCP route uses the process cache: a fresh entry answers without reading Circle", async () => {
  const { gatewayPlanProductionCache } = await import("@/lib/mcp/gateway-pay-plan");
  const ADDR = "0x4444444444444444444444444444444444444444";
  const primed = await plan(fakeCircle({ balances: { 26: "3" } }), [arcBatchedSeller], ADDR);
  gatewayPlanProductionCache.set(ADDR, primed);
  const realFetch = globalThis.fetch;
  let circleCalls = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("https://gateway-api.circle.com")) {
      circleCalls += 1;
      return new Response("{}", { status: 500 });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    await withFlag("true", async () => {
      const r = await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "gateway_pay_plan", arguments: { address: ADDR } } }, "192.0.2.90");
      const result = r.json.result as { structuredContent?: { balances: { total_available_usdc: string | null } } };
      assert.equal(result.structuredContent?.balances.total_available_usdc, "3");
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(circleCalls, 0, "the route read Circle instead of the process cache");
});

test("flag off: 17 calls of gateway_pay_plan from one IP answer like origin/main (200, tool not found), no mcp_gateway 429", async () => {
  const prev = process.env.MCP_GATEWAY_RATE_PER_MIN;
  delete process.env.MCP_GATEWAY_RATE_PER_MIN;
  try {
    await withFlag(undefined, async () => {
      for (let i = 1; i <= 17; i++) {
        const r = await post({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "gateway_pay_plan", arguments: { address: USER } } }, "192.0.2.91");
        assert.equal(r.res.status, 200, `call ${i}`);
        const body = r.json as { result?: { isError?: boolean; content?: { text: string }[] }; error?: { message?: string } };
        const text = body.result?.content?.[0]?.text ?? body.error?.message ?? "";
        assert.match(text, /not found/i, `call ${i}: ${text}`);
      }
    });
  } finally {
    if (prev === undefined) delete process.env.MCP_GATEWAY_RATE_PER_MIN;
    else process.env.MCP_GATEWAY_RATE_PER_MIN = prev;
  }
});

// ------------------------------------------------------------
// Counting (2026-12-23): client_usage_daily counts the tool only while the flag is on.
// ------------------------------------------------------------

/** One tools/call of `name` for USER. Returns every SQL statement written after the response. */
async function writesAfterCall(name: string, ip: string): Promise<string[]> {
  const { setAfterResponseSchedulerForTest } = await import("@/lib/util/after-response");
  const { __setDbForTests } = await import("@/lib/db/client");
  const { gatewayPlanProductionCache } = await import("@/lib/mcp/gateway-pay-plan");
  gatewayPlanProductionCache.set(USER, await plan(fakeCircle({ balances: { 26: "3" } }), [arcBatchedSeller], USER));
  const tasks: Array<() => Promise<void>> = [];
  const seen: string[] = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  try {
    const r = await post({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: { address: USER } } }, ip);
    assert.equal(r.res.status, 200);
    __setDbForTests({
      execute: async (q: unknown) => {
        seen.push(JSON.stringify(q));
        return { rows: [] };
      },
    } as never);
    for (const task of tasks) await task();
  } finally {
    setAfterResponseSchedulerForTest(null);
    __setDbForTests(null);
  }
  return seen;
}

const dailyWrites = (seen: string[]) => seen.filter((s) => s.includes("INSERT INTO client_usage_daily "));

test("flag on: one answered call adds 1 to client_usage_daily under mcp:gateway_pay_plan, with no wallet address in any write", async () => {
  await withFlag("true", async () => {
    const seen = await writesAfterCall("gateway_pay_plan", "192.0.2.101");
    const daily = dailyWrites(seen);
    assert.equal(daily.length, 1);
    assert.ok(daily[0].includes('"mcp:gateway_pay_plan"'), daily[0]);
    for (const s of seen) assert.ok(!s.toLowerCase().includes(USER.toLowerCase()), s);
  });
});

test("flag off or not exactly true: a gateway_pay_plan call writes the same as an unknown tool (nothing)", async () => {
  for (const [i, v] of [undefined, "1", "TRUE"].entries()) {
    await withFlag(v, async () => {
      assert.deepEqual(await writesAfterCall("gateway_pay_plan", `192.0.2.${110 + i}`), [], String(v));
      assert.deepEqual(await writesAfterCall("no_such_tool", `192.0.2.${120 + i}`), [], String(v));
    });
  }
});

test("daily limit row: mcp:gateway_pay_plan while the flag is on, mcp:other_tool while it is off", async () => {
  const { mcpDailyLimitUsageRoute } = await import("@/lib/keyless-daily/limit-route");
  await withFlag("true", async () => assert.equal(mcpDailyLimitUsageRoute("gateway_pay_plan"), "mcp:gateway_pay_plan"));
  for (const v of [undefined, "1"]) {
    await withFlag(v, async () => assert.equal(mcpDailyLimitUsageRoute("gateway_pay_plan"), "mcp:other_tool", String(v)));
  }
});

// ------------------------------------------------------------
// Privacy policy (2026-12-23): the Circle entry, word for word, and what the code sends.
// ------------------------------------------------------------

test("privacy policy: the Circle entry is the approved text", () => {
  const page = readFileSync("src/app/legal/privacy/page.tsx", "utf8");
  const at = page.indexOf("<strong>Circle</strong>");
  assert.ok(at > page.indexOf("Subprocessors and third parties</h2>"));
  const text = page
    .slice(at, page.indexOf("</li>", at))
    .replace(/\{" "\}/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  assert.equal(
    text,
    "Circle Gateway API (gateway-api.circle.com). Since 2026-12-23, when the gateway_pay_plan MCP tool is called, vet402's servers send Circle the wallet address given in that call, to read its Gateway USDC balance and to get fee estimates. A fee request also carries the chains and an amount taken from seller prices. The IP address and User-Agent of the person asking are not sent. vet402 does not write the wallet address to its database. The server keeps the result in memory and reuses it for up to 30 seconds for the same address. The entry can stay in memory until it is replaced or the server process ends.",
  );
});

test("the entry matches the code: Circle gets the address and no caller data, the result is reused for 30 seconds and the entry stays", async () => {
  const { GatewayPlanCache, GATEWAY_PLAN_CACHE_TTL_MS, runGatewayPayPlanTool } = await import("@/lib/mcp/gateway-pay-plan");
  const { NextRequest } = await import("next/server");
  const { POST } = await import("@/app/api/mcp/route");
  assert.equal(GATEWAY_PLAN_CACHE_TTL_MS, 30_000);
  const ADDR = "0x5555555555555555555555555555555555555555";
  const circle = fakeCircle({ balances: { 26: "2" } });
  const sent: { url: string; init?: RequestInit }[] = [];
  const spy = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), init });
    return circle.fetch(input, init);
  }) as typeof fetch;

  // Through the route, with caller data on the request.
  const realFetch = globalThis.fetch;
  globalThis.fetch = spy;
  try {
    await withFlag("true", () =>
      POST(
        new NextRequest("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "x-real-ip": "203.0.113.77",
            "user-agent": "CallerAgent/9",
            "mcp-protocol-version": "2025-06-18",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "gateway_pay_plan", arguments: { address: ADDR } } }),
        }),
      ).then((r) => r.text()),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  // With a seller that needs a fee estimate, and a clock.
  let now = 0;
  const cache = new GatewayPlanCache(() => now);
  const run = () => runGatewayPayPlanTool({ address: ADDR }, { fetch: spy, readSellers: async () => [baseExactSeller] as never, cache }, { unavailable: false });
  await run();

  assert.ok(sent.some((s) => s.url.endsWith("/v1/balances")));
  assert.ok(sent.some((s) => s.url.includes("/v1/estimate")));
  for (const s of sent) {
    assert.ok(s.url.startsWith("https://gateway-api.circle.com/v1/"), s.url);
    assert.deepEqual([...new Headers(s.init?.headers).keys()].sort(), ["accept", "content-type"]);
    const body = String(s.init?.body);
    assert.ok(body.includes(ADDR.slice(2)), "the address is sent");
    assert.doesNotMatch(body, /203\.0\.113\.77|CallerAgent/);
  }

  const before = sent.length;
  now = 29_999;
  await run();
  assert.equal(sent.length, before, "reused under 30 seconds");
  now = 30_000;
  assert.equal((cache as unknown as { entries: Map<string, unknown> }).entries.size, 1, "the entry stays past 30 seconds");
  await run();
  assert.ok(sent.length > before, "read again at 30 seconds");
});
