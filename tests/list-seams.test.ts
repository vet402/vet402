// Protect の2つの口でも同じブロック名簿を使う（設計 2026-12-27 list-seams）。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import type { DecisionResult } from "@/lib/decision/decide";
import { evaluateProtectPlan } from "@/lib/protect/safe-pay-plan-protect";
import { runSafePayProtectEligibility } from "@/lib/protect/safe-pay-eligibility";
import { checkSeller } from "@/lib/mcp/tools";

const URL = "https://block-list-check.example/weather";
const PAY = "0x0000000000000000000000000000000000000abc";

function allowDecision(payTo: string = PAY): DecisionResult {
  return {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    reasons: [],
    evidence_age: null,
    facts: {
      l1: { n_delivered: 5, n_attempts: 5, last_attempt_at: "2026-01-01T00:00:00.000Z" },
      l0: { status: "pass" },
      l2: { declaration_hash: null },
      payees: [],
    },
    verified_terms: { pay_to: payTo, amount: "1000", network: "eip155:8453" },
    verified_pay_to_by_network: [],
    catalog_pay_to: payTo,
    l1_result_unseen: 0,
    l1_basis: { n_paid_undelivered: 0 },
    freshness: { l0: null, l1: null, l2: null },
    scoredAt: "2026-01-01T00:00:00.000Z",
    spending_halted: false,
    refunds: null,
  } as unknown as DecisionResult;
}

function blockDecision(payTo: string = PAY): DecisionResult {
  return {
    ...allowDecision(payTo),
    recommendation: "BLOCK",
    reason_codes: ["operator_blacklist", "l0_pass"],
  } as unknown as DecisionResult;
}

function fakeCheckDeps(session?: ManualListLookupSession) {
  delete process.env.TRUST_LAYER_STRUCTURED_NEXT_ACTION;
  return {
    resolve: async () => ({
      query: { kind: "url" as const, value: URL },
      resource: {
        observatory_id: "obs-1",
        canonical_url: URL,
        method: "GET",
        payee_id: `eip155:8453:${PAY}`,
        resource_id: "rid-1",
        endpoint_id: "ep-1",
        catalog_status: "listed" as const,
        first_seen: null,
        last_seen: null,
      },
      disclaimer: "",
    }),
    decide: async (req: { operatorBlacklist?: boolean }) =>
      req.operatorBlacklist ? blockDecision() : allowDecision(),
    manualListSession: session,
    omitManualListOnCheck: true,
    endpointById: async () => null,
    sameResourceListings: async () => [],
    l1Purchases: async () => [],
    sellerPage: null,
    verdictAlternativesIndex: async () => ({ as_of: "", rows: [] }),
    loadProtectRegistryForSellers: async () => ({ ok: true as const, active: new Map() }),
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  };
}

test("runSafePayProtectEligibility: global block matches safe_pay_plan abort shape", async () => {
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "1";
  const session = new ManualListLookupSession();
  session.seedPolicyForTest(undefined, PAY, { effective: "blacklist", visible: "blacklist", isGlobal: true });
  let blacklistCalls = 0;
  const deps = fakeCheckDeps(session);
  deps.decide = async (req) => {
    if (req.operatorBlacklist) blacklistCalls += 1;
    return req.operatorBlacklist ? blockDecision() : allowDecision();
  };
  const out = await runSafePayProtectEligibility(deps as never, { url: URL, amount_usd: 1 });
  assert.equal(out.enabled, true);
  if (!out.enabled || !("eval" in out)) throw new Error("expected eval");
  assert.equal(out.eval.next_action.action_kind, "abort");
  assert.equal(out.eval.next_action.reason_code, "score_blocked");
  assert.equal(out.eval.protect.available, false);
  assert.equal(blacklistCalls, 1);
});

test("runSafePayProtectEligibility: per-key list alone does not block keyless eligibility", async () => {
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "1";
  const session = new ManualListLookupSession();
  session.seedPolicyForTest("key-only", PAY, { effective: "blacklist", visible: "blacklist", isGlobal: false });
  const out = await runSafePayProtectEligibility(fakeCheckDeps(session) as never, { url: URL, amount_usd: 1 });
  assert.equal(out.enabled, true);
  if (!out.enabled || !("eval" in out)) throw new Error("expected eval");
  assert.notEqual(out.eval.next_action.action_kind, "abort");
});

test("runSafePayProtectEligibility: list miss matches a list that names another wallet", async () => {
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "1";
  const empty = new ManualListLookupSession();
  const other = new ManualListLookupSession();
  other.seedPolicyForTest(undefined, "0x" + "11".repeat(20), {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: true,
  });
  let blacklistCalls = 0;
  const deps = fakeCheckDeps(empty);
  deps.decide = async (req) => {
    if (req.operatorBlacklist) blacklistCalls += 1;
    return req.operatorBlacklist ? blockDecision() : allowDecision();
  };
  const miss = await runSafePayProtectEligibility(deps as never, { url: URL, amount_usd: 1 });
  const unrelated = await runSafePayProtectEligibility(fakeCheckDeps(other) as never, {
    url: URL,
    amount_usd: 1,
  });
  assert.deepEqual(miss, unrelated);
  if (!miss.enabled || !("eval" in miss)) throw new Error("expected eval");
  assert.notEqual(miss.eval.next_action.action_kind, "abort");
  assert.equal(blacklistCalls, 0);
});

test("runSafePayProtectEligibility: unlisted global block follows checkSeller", async () => {
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "1";
  const session = new ManualListLookupSession();
  session.seedPolicyForTest(undefined, PAY, { effective: "blacklist", visible: "blacklist", isGlobal: true });
  const listed = fakeCheckDeps(session);
  const resolved = await listed.resolve();
  const deps = {
    ...listed,
    omitManualListOnCheck: false,
    resolve: async () => ({
      ...resolved,
      resource: { ...resolved.resource, catalog_status: "unlisted" },
    }),
  };
  const check = await checkSeller(deps as never, { url: URL, method: "GET" });
  const out = await runSafePayProtectEligibility(deps as never, { url: URL, amount_usd: 1 });
  if (!out.enabled || !("eval" in out)) throw new Error("expected eval");
  if (check.recommendation === "BLOCK") {
    assert.ok(check.reason_codes.includes("operator_blacklist"));
    assert.equal(out.eval.next_action.action_kind, "abort");
    assert.equal(out.eval.next_action.reason_code, "score_blocked");
    assert.equal(out.eval.protect.available, false);
  } else {
    assert.notEqual(out.eval.next_action.action_kind, "abort");
  }
});

test("runSafePayProtectEligibility: unreadable list throws manual_list_unavailable", async () => {
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "1";
  const { __setDbForTests } = await import("@/lib/db/client");
  const prior = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://local/fake";
  __setDbForTests({
    select: () => ({
      from: () => ({
        where: () => Promise.reject(new Error("db read failed")),
      }),
    }),
  } as never);
  try {
    await assert.rejects(
      () => runSafePayProtectEligibility(fakeCheckDeps() as never, { url: URL, amount_usd: 1 }),
      /manual_list_unavailable/,
    );
  } finally {
    if (prior !== undefined) process.env.DATABASE_URL = prior;
    else delete process.env.DATABASE_URL;
    __setDbForTests(null);
  }
});

test("protect-eligibility route maps manual_list_unavailable to E_UNAVAILABLE 503", () => {
  const src = readFileSync("src/app/api/v1/safe-pay/protect-eligibility/route.ts", "utf8");
  assert.match(src, /manual_list_unavailable/);
  assert.match(src, /E_UNAVAILABLE/);
});

const CHECK_SELLER_BUNDLE_ALLOW: ReadonlyArray<{ file: string; sites: number; reason: string }> = [
  { file: "src/lib/mcp/tools.ts", sites: 3, reason: "checkSeller and safe_pay_plan apply manual list after bundle" },
  { file: "src/lib/api/check-seller-cache.ts", sites: 1, reason: "shared check cache applies manual list after neutral bundle" },
  { file: "src/lib/api/check-batch-handler.ts", sites: 2, reason: "both batch re-runs (listing wallets, item pay_to) pass operatorBlacklist for blocked items" },
  { file: "src/lib/protect/safe-pay-eligibility.ts", sites: 1, reason: "protect eligibility applies manual list after bundle" },
];

const OPERATOR_BLACKLIST_FALSE_ALLOW: ReadonlyArray<{ file: string; sites: number; reason: string }> = [
  { file: "src/lib/decision/manual-list-enforce.ts", sites: 2, reason: "neutral decide before list hit" },
  { file: "src/lib/mcp/tools.ts", sites: 1, reason: "sibling listing previews inside checkSellerBundle" },
  { file: "src/lib/observatory/home-verdict-samples.ts", sites: 2, reason: "sample cards and the decision that confirms each card, not a payment mouth" },
  { file: "src/lib/approve/vet402-record.ts", sites: 1, reason: "internal payee record read" },
  { file: "src/lib/api/presign-handler.ts", sites: 1, reason: "payees read for terms match, not final verdict" },
  { file: "src/lib/alternatives/index-read.ts", sites: 1, reason: "alternatives index build" },
  { file: "src/lib/alternatives/confirm.ts", sites: 1, reason: "alternative confirmation" },
  { file: "src/lib/protect/agent-trust-profile.ts", sites: 1, reason: "neutral decide pass before batched manual list" },
];

/** How many times each file under src has the text. A second call added to a listed file changes the count too. */
function countsInSrc(needle: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const rel of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(rel)) continue;
    const file = join("src", rel);
    const n = readFileSync(file, "utf8").split(needle).length - 1;
    if (n > 0) out[file] = n;
  }
  return out;
}

const listed = (rows: ReadonlyArray<{ file: string; sites: number }>) => Object.fromEntries(rows.map((r) => [r.file, r.sites]));

test("seam guardian: checkSellerBundle call sites are allowlisted or apply manual list", () => {
  assert.deepEqual(countsInSrc("checkSellerBundle("), listed(CHECK_SELLER_BUNDLE_ALLOW));
});

test("seam guardian: operatorBlacklist false direct decide sites stay allowlisted", () => {
  assert.deepEqual(countsInSrc("operatorBlacklist: false"), listed(OPERATOR_BLACKLIST_FALSE_ALLOW));
});

test("evaluateProtectPlan: BLOCK stays abort regardless of registration", () => {
  const out = evaluateProtectPlan({
    recommendation: "BLOCK",
    registered: true,
    amountUsd: 1,
    sessionEconomicOk: true,
    planUrl: URL,
  });
  assert.equal(out.next_action.action_kind, "abort");
  assert.equal(out.next_action.reason_code, "score_blocked");
});