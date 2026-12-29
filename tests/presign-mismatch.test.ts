// presign: 402 の accepts と記録がはっきり食い違うとき next_action だけ「払わない」にする（2026-12-25）。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OFFER_NOT_CHECKED_NEXT } from "@/lib/answer-summary/offer-verdict";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import {
  PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING,
  handlePresign,
  presignNextActionAfterTermsCheck,
  type PresignAcceptResult,
} from "@/lib/api/presign-handler";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";
import type { NextActionV1Out } from "@/lib/mcp/schemas";
import type { McpDeps } from "@/lib/mcp/tools";

const URL_A = "https://1gateway.dev/v1/news/brief";
const OBS_ID = "00000000-0000-0000-0000-0000000000f7";
const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const VERIFIED = {
  purchase_id: "eip155:42161:0xabc",
  pay_to: PAY_TO,
  asset: ARB_USDC,
  amount: "7000",
  decimals: 6,
  network: "eip155:42161",
  scheme: "exact",
  protocol: "x402",
  verified_at: "2026-11-25T06:01:44.136Z",
};

const ALLOW_LEGACY = verdictNextStep("ALLOW", ["l0_pass", "l1_delivered"]);
const BLOCK_LEGACY = verdictNextStep("BLOCK", []);

const STRUCTURED_ALLOW: NextActionV1Out = {
  action_kind: "call_standard_x402",
  mcp_tool: null,
  mcp_args: null,
  sdk_call: null,
  protect_recommended: false,
  reason_code: "l0_pass",
};

const STRUCTURED_MISMATCH: NextActionV1Out = {
  action_kind: "abort",
  mcp_tool: null,
  mcp_args: null,
  sdk_call: null,
  protect_recommended: false,
  reason_code: "terms_mismatch",
};

function acceptRow(terms_match: boolean | null, reason_codes: string[], index = 0): PresignAcceptResult {
  return {
    index,
    readable: true,
    scheme: "exact",
    network: "eip155:42161",
    asset: ARB_USDC,
    amount: "7000",
    pay_to: PAY_TO,
    terms_match,
    reason_codes,
  };
}

const passthrough = ((fn: () => Promise<unknown>) => async () => fn()) as unknown as Parameters<typeof makeGetCheckSellerCached>[0];

function post(body: unknown): Request {
  return new Request("https://vet402.com/api/v1/check/presign", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function deps(opts: { recommendation?: "ALLOW" | "WARN" | "BLOCK" } = {}): McpDeps {
  const recommendation = opts.recommendation ?? "ALLOW";
  return {
    now: () => new Date("2026-11-27T00:00:00.000Z"),
    resolve: (async () => ({
      resource: { observatory_id: OBS_ID, canonical_url: URL_A, method: "GET" },
      endpoints: [],
    })) as unknown as McpDeps["resolve"],
    decide: (async () => ({
      recommendation,
      reason_codes: recommendation === "BLOCK" ? ["l0_fail"] : ["l0_pass", "l1_delivered"],
      reasons: [],
      facts: {
        l0: { status: recommendation === "BLOCK" ? "fail" : "pass" },
        l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null },
        l2: { status: "undeclared" },
        payees: [`eip155:42161:${PAY_TO}`],
      },
      verified_terms: VERIFIED,
      verified_pay_to_by_network: [
        { network: "eip155:42161", pay_to: PAY_TO, purchase_id: VERIFIED.purchase_id, verified_at: VERIFIED.verified_at },
      ],
      scoredAt: "2026-11-27T00:00:00.000Z",
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      evidence_age: null,
      rules_version: "2026-11-13.1",
    })) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

afterEach(() => {
  __setCheckSellerCacheForTests(null);
});

test("presignNextActionAfterTermsCheck: matching accept keeps legacy string", () => {
  const accepts = [acceptRow(false, ["payee_mismatch"]), acceptRow(true, [], 1)];
  assert.equal(presignNextActionAfterTermsCheck(accepts, ALLOW_LEGACY, "ALLOW"), ALLOW_LEGACY);
});

test("presignNextActionAfterTermsCheck: matching accept keeps structured check next_action", () => {
  const accepts = [acceptRow(false, ["price_above_declared"]), acceptRow(true, [], 1)];
  assert.deepEqual(presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, "ALLOW"), STRUCTURED_ALLOW);
});

for (const code of ["payee_mismatch", "price_above_declared", "chain_or_asset_mismatch"] as const) {
  test(`presignNextActionAfterTermsCheck: clear mismatch ${code} with no match → do-not-pay string`, () => {
    const accepts = [acceptRow(false, [code])];
    assert.equal(
      presignNextActionAfterTermsCheck(accepts, ALLOW_LEGACY, "ALLOW"),
      PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING,
    );
  });
  test(`presignNextActionAfterTermsCheck: clear mismatch ${code} with no match → structured abort`, () => {
    const accepts = [acceptRow(false, [code])];
    assert.deepEqual(
      presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, "WARN"),
      STRUCTURED_MISMATCH,
    );
  });
}

for (const code of ["payee_unverified_on_rail", "evidence_unavailable"] as const) {
  test(`presignNextActionAfterTermsCheck: non-clear ${code} alone → ask the user, not a difference`, () => {
    const accepts = [acceptRow(false, [code])];
    assert.equal(presignNextActionAfterTermsCheck(accepts, ALLOW_LEGACY, "ALLOW"), OFFER_NOT_CHECKED_NEXT);
    assert.deepEqual(presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, null), { ...STRUCTURED_MISMATCH, reason_code: "offer_not_checked" });
  });
}

test("presignNextActionAfterTermsCheck: an amount that cannot be compared does not carry the ALLOW step", () => {
  const accepts = [acceptRow(false, ["price_unverified"])];
  assert.equal(presignNextActionAfterTermsCheck(accepts, ALLOW_LEGACY, "ALLOW"), OFFER_NOT_CHECKED_NEXT);
  assert.deepEqual(presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, "ALLOW"), { ...STRUCTURED_MISMATCH, reason_code: "offer_not_checked" });
  assert.equal(presignNextActionAfterTermsCheck(accepts, BLOCK_LEGACY, "BLOCK"), BLOCK_LEGACY);
  assert.equal(presignNextActionAfterTermsCheck([...accepts, acceptRow(true, [], 1)], ALLOW_LEGACY, "ALLOW"), ALLOW_LEGACY);
});

test("presignNextActionAfterTermsCheck: a check answer that already says not to pay is kept when the amount cannot be compared", () => {
  const accepts = [acceptRow(false, ["price_unverified"])];
  const failed = verdictNextStep("WARN", ["l1_latest_failed"]);
  assert.equal(presignNextActionAfterTermsCheck(accepts, failed, "WARN"), failed);
  const abort: NextActionV1Out = { ...STRUCTURED_MISMATCH, reason_code: "l1_latest_failed" };
  assert.deepEqual(presignNextActionAfterTermsCheck(accepts, abort, "WARN"), abort);
});

test("presignNextActionAfterTermsCheck: every check text that holds the payment is kept when the amount cannot be compared", () => {
  const accepts = [acceptRow(false, ["price_unverified"])];
  for (const { code } of REASON_CODES.filter((r) => r.role === "payer" && r.effect === "WARN")) {
    const text = verdictNextStep("WARN", [code]);
    assert.equal(presignNextActionAfterTermsCheck(accepts, text, "WARN"), text, code);
  }
  const hold = verdictNextStep("ALLOW", [], { network: "hedera:mainnet" });
  assert.equal(presignNextActionAfterTermsCheck(accepts, hold, "ALLOW"), hold);
  assert.equal(presignNextActionAfterTermsCheck(accepts, null, null), OFFER_NOT_CHECKED_NEXT);
});

test("presignNextActionAfterTermsCheck: one clear mismatch is enough, wherever it sits among up to 32 accepts", () => {
  const unclear = (i: number) => acceptRow(false, ["evidence_unavailable"], i);
  const lists = [
    [acceptRow(false, ["payee_mismatch"], 0), unclear(1)],
    [acceptRow(false, ["payee_unverified_on_rail"], 0), acceptRow(false, ["payee_mismatch"], 1)],
    [...Array.from({ length: 31 }, (_, i) => unclear(i)), acceptRow(false, ["chain_or_asset_mismatch"], 31)],
  ];
  for (const accepts of lists) {
    assert.equal(presignNextActionAfterTermsCheck(accepts, ALLOW_LEGACY, "ALLOW"), PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING);
    assert.equal(presignNextActionAfterTermsCheck(accepts, null, null), PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING);
    assert.deepEqual(presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, "ALLOW"), STRUCTURED_MISMATCH);
  }
});

test("presignNextActionAfterTermsCheck: each structured answer is its own object", () => {
  const accepts = [acceptRow(false, ["payee_mismatch"])];
  const first = presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, "ALLOW") as NextActionV1Out;
  first.reason_code = "changed";
  assert.deepEqual(presignNextActionAfterTermsCheck(accepts, STRUCTURED_ALLOW, "ALLOW"), STRUCTURED_MISMATCH);
});

test("presignNextActionAfterTermsCheck: BLOCK keeps check next_action even with clear mismatch", () => {
  const accepts = [acceptRow(false, ["payee_mismatch"])];
  assert.equal(presignNextActionAfterTermsCheck(accepts, BLOCK_LEGACY, "BLOCK"), BLOCK_LEGACY);
  assert.deepEqual(
    presignNextActionAfterTermsCheck(accepts, { ...STRUCTURED_ALLOW, action_kind: "abort", reason_code: "l0_fail" }, "BLOCK"),
    { ...STRUCTURED_ALLOW, action_kind: "abort", reason_code: "l0_fail" },
  );
});

test("presignNextActionAfterTermsCheck: uncatalogued (terms_match null) keeps check next_action", () => {
  const accepts = [acceptRow(null, ["resource_uncatalogued"])];
  assert.equal(presignNextActionAfterTermsCheck(accepts, ALLOW_LEGACY, null), ALLOW_LEGACY);
});

test("handlePresign: single wrong payee on verified rail → do-not-pay next_action", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const challenge = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:42161",
        amount: "7000",
        asset: ARB_USDC,
        payTo: "0x000000000000000000000000000000000000dead",
      },
    ],
  };
  const res = await handlePresign(post(challenge), deps());
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.next_action, PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING);
  assert.deepEqual([body.recommendation, body.listing_recommendation], ["WARN", "ALLOW"]);
  assert.deepEqual(body.matching_accepts, []);
});

test("handlePresign: wrong chain only (Base) → do-not-pay next_action", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const challenge = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [{ scheme: "exact", network: "eip155:8453", amount: "7000", asset: BASE_USDC, payTo: PAY_TO }],
  };
  const res = await handlePresign(post(challenge), deps());
  const body = (await res.json()) as { next_action: string; accepts: { reason_codes: string[] }[] };
  assert.deepEqual(body.accepts[0]!.reason_codes, ["payee_unverified_on_rail"]);
  assert.equal(body.next_action, OFFER_NOT_CHECKED_NEXT);
});

test("handlePresign: one matching accept keeps check next_action", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const challenge = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [
      { scheme: "exact", network: "eip155:42161", amount: "7000", asset: ARB_USDC, payTo: PAY_TO },
      { scheme: "exact", network: "eip155:42161", amount: "7000", asset: ARB_USDC, payTo: "0x000000000000000000000000000000000000dead" },
    ],
  };
  const res = await handlePresign(post(challenge), deps());
  const body = (await res.json()) as { next_action: string; matching_accepts: number[]; reason_codes: string[] };
  assert.deepEqual(body.matching_accepts, [0]);
  assert.equal(body.next_action, ALLOW_LEGACY.replace("and amount.", "and amount (or lower)."));
});

test("handlePresign: summary・next_action・recommendation・reason_codes 以外の欄は mismatch でも check と同じ", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const challenge = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:42161",
        amount: "7000",
        asset: ARB_USDC,
        payTo: "0x000000000000000000000000000000000000dead",
      },
    ],
  };
  const checkOnly = await handlePresign(
    post({
      x402Version: 2,
      resource: { url: URL_A },
      accepts: [{ scheme: "exact", network: "eip155:42161", amount: "7000", asset: ARB_USDC, payTo: PAY_TO }],
    }),
    deps(),
  );
  const mismatch = await handlePresign(post(challenge), deps());
  const a = (await checkOnly.json()) as Record<string, unknown>;
  const b = (await mismatch.json()) as Record<string, unknown>;
  const strip = (o: Record<string, unknown>) => {
    const { summary: _s, next_action: _n, accepts: _a, matching_accepts: _m, ...rest } = o;
    return rest;
  };
  assert.deepEqual([a.recommendation, b.recommendation], ["ALLOW", "WARN"]);
  assert.deepEqual(b.reason_codes, [...(a.reason_codes as string[]), "offer_mismatch"]);
  assert.deepEqual(strip(a), strip({ ...b, recommendation: a.recommendation, reason_codes: a.reason_codes }));
  assert.notEqual(b.next_action, a.next_action);
});

test("handlePresign: cached check next_action is unchanged after mismatch presign", async () => {
  // 同じ物（同じ参照）を2回返すキャッシュ。1回目の応答がキャッシュの中身を書き換えると、2回目で見える。
  let runs = 0;
  let kept: Promise<unknown> | null = null;
  const sameObject = ((fn: () => Promise<unknown>) => async () => {
    if (kept === null) {
      runs++;
      kept = fn();
    }
    return kept;
  }) as unknown as Parameters<typeof makeGetCheckSellerCached>[0];
  __setCheckSellerCacheForTests(sameObject);
  const deadOnly = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:42161",
        amount: "7000",
        asset: ARB_USDC,
        payTo: "0x000000000000000000000000000000000000dead",
      },
    ],
  };
  const matching = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [{ scheme: "exact", network: "eip155:42161", amount: "7000", asset: ARB_USDC, payTo: PAY_TO }],
  };
  const d = deps();
  const r1 = await handlePresign(post(deadOnly), d);
  const b1 = (await r1.json()) as { next_action: string };
  assert.equal(b1.next_action, PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING);
  const r2 = await handlePresign(post(matching), d);
  const b2 = (await r2.json()) as { next_action: string };
  assert.equal(b2.next_action, ALLOW_LEGACY.replace("and amount.", "and amount (or lower)."));
  assert.equal(runs, 1);
});

test("handlePresign: BLOCK seller keeps BLOCK next_action despite payee_mismatch", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const challenge = {
    x402Version: 2,
    resource: { url: URL_A },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:42161",
        amount: "7000",
        asset: ARB_USDC,
        payTo: "0x000000000000000000000000000000000000dead",
      },
    ],
  };
  const res = await handlePresign(post(challenge), deps({ recommendation: "BLOCK" }));
  const body = (await res.json()) as { next_action: string; recommendation: string };
  assert.equal(body.recommendation, "BLOCK");
  assert.equal(body.next_action, BLOCK_LEGACY);
});

test("presign mismatch docs: openapi and api-endpoints note mention the next_action rule", () => {
  const rule =
    "next_action is the GET /api/v1/check value when an accept matches or vet402 has no listing for the URL. When no accept matches it says not to pay, or to ask your user when vet402 could not compare them.";
  for (const path of ["docs/openapi.yaml", "src/lib/docs/api-endpoints-data.tsx"]) {
    assert.ok(readFileSync(path, "utf8").replace(/\s+/g, " ").includes(rule), path);
  }
});

test("check_url は、送られた network を落とさない", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const body = { x402Version: 2, resource: { url: URL_A }, accepts: [{ scheme: "exact", network: "eip155:42161", asset: ARB_USDC, amount: "7000", payTo: PAY_TO }] };
  const sent = (query: string) => handlePresign(new Request(`https://vet402.com/api/v1/check/presign${query}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), deps());
  const url = async (query: string) => new URL((await (await sent(query)).json()).check_url).searchParams;
  assert.equal((await url("?network=eip155:42161")).get("network"), "eip155:42161");
  assert.equal((await url("")).has("network"), false);
});
