// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-grok-p14i.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { nextAfterCheck, nextAfterSafePayPlan, assertReasonCode } from "@/lib/discovery/next-action";
import { nextActionV1Schema, findSellersInput } from "@/lib/mcp/schemas";
import { handleFind } from "@/lib/find/find-handler";
import { findSellers } from "@/lib/mcp/tools";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { CAPABILITY_TAGS_MAX, CAPABILITY_TAGS_V1, validateCapabilityTagsInput } from "@/lib/discovery/capability-tags";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function originMainFile(path: string): string {
  return execFileSync("git", ["show", `origin/main:${path}`], { encoding: "utf8" });
}

test("p14i medium 1: index402 paid-host predicate matches origin/main", () => {
  const path = "src/lib/observatory/l1-402index-priority.ts";
  assert.equal(readFileSync(path, "utf8"), originMainFile(path));
  const src = readFileSync(path, "utf8");
  assert.match(src, /spent_units ~ '\^\[0-9\]\+\$'/);
});

test("p14i medium 1: index402TargetsSql host join matches origin/main", () => {
  const path = "src/lib/observatory/l1-runner.ts";
  assert.equal(readFileSync(path, "utf8"), originMainFile(path));
});

test("p14i medium 2: L1 purchase deadline stop matches origin/main", () => {
  for (const path of [
    "src/lib/observatory/l1-runner.ts",
    "src/lib/observatory/l1-timing.ts",
    "tests/l1-purchase-timeout-cutoff.pg.test.ts",
    "tests/l1-cron-setup-budget.test.ts",
    "tests/observatory-l1-deadline.test.ts",
  ]) {
    assert.equal(readFileSync(path, "utf8"), originMainFile(path), path);
  }
});

test("p14i medium 3: funnel on ALLOW unregistered safe_pay_plan uses seller_not_registered", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterSafePayPlan({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: false,
    amountUsd: 1,
  });
  assert.equal(na.action_kind, "call_standard_x402");
  assert.equal(na.reason_code, "seller_not_registered");
  assert.equal(na.protect_recommended, false);
  assert.equal(na.sdk_call, null);
});

test("p14i medium 3: funnel on BLOCK is abort score_blocked and presents alternatives", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const check = nextAfterCheck({
    recommendation: "BLOCK",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: false,
  });
  const plan = nextAfterSafePayPlan({
    recommendation: "BLOCK",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: false,
  });
  for (const na of [check, plan]) {
    assert.equal(na.action_kind, "abort");
    assert.equal(na.reason_code, "score_blocked");
    assert.equal(na.protect_recommended, false);
    assert.equal(na.sdk_call, null);
    assert.equal(na.mcp_tool, "find_x402_sellers");
    assert.equal(typeof na.mcp_args?.query, "string");
    assert.ok(String(na.mcp_args?.query).length > 0);
  }
});

test("p14i low 1: verified $1 ignores caller amount_usd 9 on funnel-only plan", () => {
  const src = readFileSync("src/lib/mcp/tools.ts", "utf8");
  assert.doesNotMatch(
    src,
    /\(args as \{ amount_usd\?: number \| null \}\)\.amount_usd \?\?\s*amountUsdFromVerifiedAmount/,
  );
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const verifiedUsd = 1;
  const na = nextAfterSafePayPlan({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
    amountUsd: verifiedUsd,
  });
  assert.notEqual(na.reason_code, "above_lite_max");
  const hijacked = nextAfterSafePayPlan({
    recommendation: "ALLOW",
    notInCatalog: false,
    url: "https://api.exa.ai/search",
    protectSupported: true,
    amountUsd: 9,
  });
  assert.equal(hijacked.reason_code, "above_lite_max");
});

test("p14i low 2: assertReasonCode rejects rule_violation that fails the spec pattern", () => {
  assert.throws(() => assertReasonCode("rule_violation:"), /invalid reason_code/);
  assert.throws(() => assertReasonCode("rule_violation:NOT_OK"), /invalid reason_code/);
  assert.equal(assertReasonCode("rule_violation:schema"), "rule_violation:schema");
  const parsed = nextActionV1Schema.safeParse({
    action_kind: "abort",
    mcp_tool: null,
    mcp_args: null,
    sdk_call: null,
    protect_recommended: false,
    reason_code: "rule_violation:",
  });
  assert.equal(parsed.success, false);
});

test("p14i low 3: WARN unregistered URL with no use terms does not fall back to search", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterCheck({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://api.example.com/v1",
    protectSupported: false,
  });
  assert.equal(na.action_kind, "select_alternative");
  assert.equal(na.mcp_tool, "find_x402_sellers");
  assert.notEqual(na.mcp_args?.query, "search");
  assert.ok(typeof na.mcp_args?.query === "string" && String(na.mcp_args.query).length > 0);
});

test("p14i low 4: six capability_tags are invalid_capability_tag on REST and MCP schema", async () => {
  const prevBlend = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const six = "web-search,market-data,crypto-price,news-feed,weather,llm-inference";
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=search&capability_tags=${six}`), {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
    db: null,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_capability_tag");

  const parsed = findSellersInput.safeParse({
    query: "weather",
    capability_tags: ["web-search", "market-data", "crypto-price", "news-feed", "weather", "llm-inference"],
  });
  assert.equal(parsed.success, false);
  const deps = {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
    findUntested: async () => [],
  } as unknown as Parameters<typeof findSellers>[0];
  const out = await findSellers(deps, {
    query: "weather",
    capability_tags: ["web-search", "market-data", "crypto-price", "news-feed", "weather", "llm-inference"],
  });
  assert.equal(out, "invalid_capability_tag");
  if (prevBlend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = prevBlend;
});

test("p14i low 4: agent card pay-plan skill name matches the spec completed example", () => {
  const prev = {
    blend: process.env.PROTECT_RANKING_BLEND_ENABLED,
    funnel: process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED,
    protect: process.env.SAFE_PAY_PLAN_PROTECT_ENABLED,
  };
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = "true";
  process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = "true";
  try {
    const skill = agentCardForSettled(17_000).skills.find((s) => s.id === "safe_pay_plan");
    assert.ok(skill);
    assert.equal(skill!.name, "Safe Pay Plan with Protect Escrow");
    assert.equal(skill!.id, "safe_pay_plan");
  } finally {
    if (prev.blend === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = prev.blend;
    if (prev.funnel === undefined) delete process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED;
    else process.env.VET402_PROTECT_PAY_FUNNEL_ENABLED = prev.funnel;
    if (prev.protect === undefined) delete process.env.SAFE_PAY_PLAN_PROTECT_ENABLED;
    else process.env.SAFE_PAY_PLAN_PROTECT_ENABLED = prev.protect;
  }
});


test("p14r low 2: findSellersInput enforces the server capability vocabulary and max at the schema", () => {
  const atMax = CAPABILITY_TAGS_V1.slice(0, CAPABILITY_TAGS_MAX);
  assert.equal(findSellersInput.safeParse({ query: "weather", capability_tags: [...atMax] }).success, true);
  assert.equal(
    findSellersInput.safeParse({ query: "weather", capability_tags: CAPABILITY_TAGS_V1.slice(0, CAPABILITY_TAGS_MAX + 1) })
      .success,
    false,
  );
  assert.equal(findSellersInput.safeParse({ query: "weather", capability_tags: ["not-a-real-tag"] }).success, false);
  for (const tag of CAPABILITY_TAGS_V1) {
    assert.equal(findSellersInput.safeParse({ query: "weather", capability_tags: [tag] }).success, true, tag);
    assert.equal(validateCapabilityTagsInput([tag]).ok, true, tag);
  }
});
