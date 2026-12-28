// The payment hooks of @vet402/sdk against the handler of POST /api/v1/check/presign, on 402s of many sizes. No DB, no network.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import { handlePresign } from "@/lib/api/presign-handler";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import type { McpDeps } from "@/lib/mcp/tools";
import { withVet402 } from "../packages/middleware/src/facilitator";
import { vet402BeforePaymentHook, vet402OnPaymentRequested } from "../packages/sdk/src/before-payment";
import { vet402BeforeSign } from "../packages/sdk/src/before-sign";

const CALLED = "https://seller.example/v1/forecast";
const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE = "eip155:8453";
const accept = { scheme: "exact", network: BASE, amount: "7000", asset: USDC, payTo: PAY_TO, maxTimeoutSeconds: 60 };
type Row = Record<string, unknown>;
type Challenge = { x402Version: number; resource: { url: string }; accepts: Row[]; [key: string]: unknown };

function deps(recommendation: "ALLOW" | "BLOCK"): McpDeps {
  return {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    resolve: async () => ({ resource: { observatory_id: "00000000-0000-0000-0000-0000000000f7", canonical_url: CALLED, method: "GET" }, endpoints: [] }),
    decide: async () => ({
      recommendation,
      reason_codes: [recommendation === "BLOCK" ? "l1_never_delivered" : "l1_delivered"],
      reasons: [],
      facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [`${BASE}:${PAY_TO}`] },
      verified_terms: { purchase_id: `${BASE}:0xabc`, pay_to: PAY_TO, asset: USDC, amount: "7000", decimals: 6, network: BASE, scheme: "exact", protocol: "x402", verified_at: "2026-12-27T00:00:00.000Z" },
      verified_pay_to_by_network: [{ network: BASE, pay_to: PAY_TO, purchase_id: `${BASE}:0xabc`, verified_at: "2026-12-27T00:00:00.000Z" }],
      scoredAt: "2026-12-28T00:00:00.000Z",
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      evidence_age: null,
      rules_version: "t",
    }),
    l1Purchases: async () => [],
    sellerPage: {},
    hostExtras: async () => ({}),
  } as unknown as McpDeps;
}

const SHAPES: Record<string, (r: Challenge) => void> = {
  small: () => {},
  "33 accepts": (r) => { r.accepts = Array.from({ length: 33 }, () => ({ ...accept })); },
  "70 KB in an accept that is not selected": (r) => { r.accepts.push({ ...accept, extra: { note: "x".repeat(70_000) } }); },
  "70 KB in the selected accept": (r) => { r.accepts[0]!.extra = { note: "x".repeat(70_000) }; },
  "70 KB outside the accepts": (r) => { r.error = "x".repeat(70_000); },
};

async function signs(which: string, recommendation: "ALLOW" | "BLOCK", change: (r: Challenge) => void): Promise<{ signs: boolean; statuses: number[] }> {
  const statuses: number[] = [];
  const options = {
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await handlePresign(new Request(String(input), init), deps(recommendation));
      statuses.push(res.status);
      return res;
    }) as typeof fetch,
  };
  const paymentRequired: Challenge = { x402Version: 2, resource: { url: CALLED }, accepts: [{ ...accept }] };
  change(paymentRequired);
  const ctx = { paymentRequired, selectedRequirements: paymentRequired.accepts[0] as never };
  if (which === "vet402OnPaymentRequested") return { signs: await vet402OnPaymentRequested(options)({ paymentRequired }), statuses };
  if (which === "vet402BeforePaymentHook") return { signs: (await vet402BeforePaymentHook(options)(ctx)) === undefined, statuses };
  type Hook = (c: unknown) => Promise<unknown>;
  let before: Hook = async () => undefined;
  let required: Hook = async () => undefined;
  vet402BeforeSign({ onBeforePaymentCreation: (h) => { before = h as Hook; } }, { onPaymentRequired: (h) => { required = h as Hook; } }, options);
  await required({ paymentRequired, requestUrl: CALLED });
  return { signs: (await before(ctx)) === undefined, statuses };
}

const passthrough = ((fn: () => Promise<unknown>) => async () => fn()) as unknown as Parameters<typeof makeGetCheckSellerCached>[0];
afterEach(() => __setCheckSellerCacheForTests(null));

test("the presign handler's BLOCK stops all three hooks, and its ALLOW lets a matching option go ahead, for 402s of many sizes", async () => {
  __setCheckSellerCacheForTests(passthrough);
  for (const which of ["vet402BeforeSign", "vet402BeforePaymentHook", "vet402OnPaymentRequested"]) {
    for (const [shape, change] of Object.entries(SHAPES)) {
      const block = await signs(which, "BLOCK", change);
      assert.equal(block.signs, false, `${which}: ${shape}`);
      const mcpManyOptions = which === "vet402OnPaymentRequested" && shape === "33 accepts";
      const allow = await signs(which, "ALLOW", change);
      assert.equal(allow.signs, !mcpManyOptions, `${which}: ${shape}`);
      assert.ok([...block.statuses, ...allow.statuses].every((s) => s === 200), `${which}: ${shape} ${allow.statuses}`);
    }
  }
});

test("the presign handler answers for a URL alone, without payment terms", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const res = await handlePresign(
    new Request("https://vet402.com/api/v1/check/presign", { method: "POST", body: JSON.stringify({ challenge: { x402Version: 2, accepts: [{}] }, url: CALLED }) }),
    deps("BLOCK"),
  );
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { recommendation: string }).recommendation, "BLOCK");
});

test("a URL that vet402 lists on Base only stops a payment on Polygon with evidence_unavailable, for either value of onUnknown", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const POLYGON = "eip155:137";
  const listed = { resource_id: "a".repeat(64), observatory_id: "00000000-0000-0000-0000-0000000000f7", canonical_url: CALLED, method: "GET" };
  const baseOnly = {
    ...deps("ALLOW"),
    resolve: async (_url: string, opts?: { network?: string }) => ({ resource: opts?.network === undefined || opts.network === BASE ? listed : null, endpoints: [] }),
    deliveredOnNetwork: async () => null,
    sameResourceListings: async () => [],
  } as unknown as McpDeps;
  const answers: Row[] = [];
  const polygon = { ...accept, network: POLYGON };
  for (const onUnknown of ["allow", "refuse"] as const) {
    const out = await vet402BeforePaymentHook({
      onUnknown,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const res = await handlePresign(new Request(String(input), init), baseOnly);
        answers.push((await res.clone().json()) as Row);
        return res;
      }) as typeof fetch,
    })({ paymentRequired: { x402Version: 2, resource: { url: CALLED }, accepts: [polygon] }, selectedRequirements: polygon as never });
    assert.equal(answers[0]!.network_unmatched, true, JSON.stringify(answers[0]));
    assert.match(out?.abort === true ? out.reason : "", /evidence_unavailable/, onUnknown);
  }
});

test("next to l0_fail, the SDK hook and the facilitator count exactly the BLOCK reasons of vet402's table for another chain", async () => {
  const seller = REASON_CODES.filter((c) => c.pattern === undefined && !c.code.startsWith("l0_"));
  assert.ok(seller.length > 25);
  for (const { code, effect, role } of seller) {
    const counts = effect === "BLOCK" || effect === "WARN_OR_BLOCK" || role === "payee";
    const answer = async (input: string | URL | Request) =>
      new URL(String(input)).searchParams.get("network") === null
        ? Response.json({ recommendation: "BLOCK", reason_codes: ["l0_fail", code], accepts: [] })
        : Response.json({ error: "invalid_network" }, { status: 400 });
    const hook = await vet402BeforePaymentHook({ fetch: answer as typeof fetch })({ paymentRequired: { x402Version: 2, resource: { url: CALLED }, accepts: [accept] }, selectedRequirements: accept as never });
    assert.equal(hook?.abort === true, counts, `SDK ${code}`);
    const facilitator = { verify: async () => ({ isValid: true }), settle: async () => ({ success: true }) };
    const verified = await withVet402(facilitator, { apiUrl: "https://vet402.test/api/v1", apiKey: "test", mode: "enforce", fetch: answer, timeoutMs: 5000 })
      .verify({}, { resource: CALLED, payTo: PAY_TO, network: BASE });
    assert.equal(verified.isValid, !counts, `facilitator ${code}`);
  }
});
