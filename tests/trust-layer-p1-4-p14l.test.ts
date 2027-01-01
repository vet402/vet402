// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14l.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { CAPABILITY_TAGS_V1, isCapabilityTagV1 } from "@/lib/discovery/capability-tags";
import { inferCapabilityTags } from "@/lib/discovery/infer-capability-tags";
import { handleFind } from "@/lib/find/find-handler";
import type { FindListing } from "@/lib/find/reads";
import { findSellers, registerVet402Tools } from "@/lib/mcp/tools";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  REGISTRY_SNAPSHOT_TYPE,
  resetProtectRegistryCacheForTests,
} from "@/lib/protect/registry-snapshot";
import {
  __resetAffiliatedCacheForTests,
  __setAffiliatedCacheForTests,
} from "@/lib/protect/request-evidence";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import type { McpDeps } from "@/lib/mcp/tools";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
  resetProtectRegistryCacheForTests();
  __resetAffiliatedCacheForTests();
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const PAY_TO = "0x1111111111111111111111111111111111111111";
const RECEIVER = "0x2222222222222222222222222222222222222222";

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function installRegistry(origins: string[]) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const asOf = Math.floor(Date.now() / 1000);
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf,
    items: origins.map((origin) => ({ origin, deliveryKey: PAY_TO, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const snap = { ...body, signature: `0x${sig}` };
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify(snap));
  resetProtectRegistryCacheForTests();
}

function listing(host: string, delivered: number, attempts: number): FindListing {
  return {
    resourceKey: `${host}/v1/web-search`,
    url: `https://${host}/v1/web-search`,
    description: "Search the web",
    observatoryId: host.startsWith("a")
      ? "00000000-0000-4000-8000-00000000000a"
      : "00000000-0000-4000-8000-00000000000b",
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: isoDaysAgo(5),
    payTo: PAY_TO,
    capabilityTags: ["web-search"],
  };
}

function outcomeRow(origin: string, verdict: "pass" | "fail", n: number) {
  const hash = `0x${n.toString(16).padStart(64, "0")}`;
  return {
    idempotency_key: hash,
    payment_info_hash: hash,
    item_index: null,
    lane: "lite",
    amount: "1000000",
    verdict,
    reason_codes: verdict === "fail" ? ["other"] : [],
    capture_tx_hash: null,
    void_tx_hash: null,
    decided_at: isoDaysAgo(5),
    affiliated: false,
    origin,
    receiver: RECEIVER,
    chain: "eip155:8453",
  };
}

function payerRow(n: number, payer: string) {
  const hash = `0x${n.toString(16).padStart(64, "0")}`;
  return {
    payment_info_hash: hash,
    item_index: null,
    payer_key: payer,
    resolution: "resolved",
    amount: "1000000",
  };
}

test("p14l medium 2: find display scores descend in the same order as the returned rows", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", undefined);
  installRegistry(["a.example", "b.example"]);
  __setAffiliatedCacheForTests({
    ok: true,
    receivers: new Set(),
    payerKeys: new Set(),
    paymentInfoHashes: new Set(),
  });

  const pool = [listing("a.example", 15, 18), listing("b.example", 15, 18)];
  const outcomes = [
    outcomeRow("a.example/v1/web-search", "fail", 1),
    outcomeRow("a.example/v1/web-search", "fail", 2),
    outcomeRow("a.example/v1/web-search", "fail", 3),
    outcomeRow("b.example/v1/web-search", "pass", 4),
    outcomeRow("b.example/v1/web-search", "pass", 5),
    outcomeRow("b.example/v1/web-search", "pass", 6),
  ];
  const payers = [
    payerRow(1, "payer-a1"),
    payerRow(2, "payer-a2"),
    payerRow(3, "payer-a3"),
    payerRow(4, "payer-b1"),
    payerRow(5, "payer-b2"),
    payerRow(6, "payer-b3"),
  ];
  const db = {
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      if (text.includes("protect_outcome_payers")) return payers;
      return outcomes;
    },
  };

  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search"),
    {
      findAlternatives: async () => ({ fetchedAt: "2026-12-18T12:00:00.000Z", listings: pool }),
      db: db as never,
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const rows = body.alternatives as { url: string; protect_adjusted_lower_bound: number }[];
  assert.equal(rows.length, 2);
  assert.ok(rows[0]!.protect_adjusted_lower_bound > rows[1]!.protect_adjusted_lower_bound);
  for (let i = 1; i < rows.length; i++) {
    assert.ok(
      rows[i - 1]!.protect_adjusted_lower_bound >= rows[i]!.protect_adjusted_lower_bound,
      `row ${i - 1} score ${rows[i - 1]!.protect_adjusted_lower_bound} < row ${i} score ${rows[i]!.protect_adjusted_lower_bound}`,
    );
  }
  assert.equal(rows[0]!.url, "https://b.example/v1/web-search");
});

test("p14l medium 3: capability_tags stay inside the registered vocabulary", () => {
  const tags = inferCapabilityTags(
    "https://api.example/v1/weather?q=not-a-real-tag",
    "hourly xyzzy forecast with the word search",
  );
  assert.deepEqual(tags, []);
  for (const tag of tags) {
    assert.equal(isCapabilityTagV1(tag), true, tag);
    assert.equal((CAPABILITY_TAGS_V1 as readonly string[]).includes(tag), true, tag);
  }
  assert.equal(tags.includes("xyzzy" as never), false);
  assert.equal(tags.includes("search" as never), false);
  assert.equal(tags.includes("forecast" as never), false);
  assert.equal(tags.includes("not-a-real-tag" as never), false);
});

test("p14l medium 3: find rows do not emit tags outside the registered vocabulary", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const row = listing("a.example", 15, 18);
  row.description = "hourly xyzzy forecast";
  row.url = "https://a.example/v1/web-search";
  row.resourceKey = "a.example/v1/web-search";
  row.capabilityTags = ["web-search"];
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search&capability_tags=web-search"),
    {
      findAlternatives: async () => ({ fetchedAt: "2026-12-18T12:00:00.000Z", listings: [row] }),
      db: null,
    },
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const alt = (body.alternatives as { capability_tags: string[] }[])[0];
  assert.ok(alt);
  for (const tag of alt.capability_tags) {
    assert.equal(isCapabilityTagV1(tag), true, tag);
  }
  assert.equal(alt.capability_tags.includes("xyzzy"), false);
  assert.equal(alt.capability_tags.includes("search"), false);
});

const NOW = new Date("2026-12-18T00:00:00Z");
const subject: DecisionSubject = {
  type: "resource",
  id: "r".repeat(64),
  endpoint_id: "e".repeat(64),
  observatory_id: "00000000-0000-0000-0000-000000000001",
  canonical_url: "https://api.example.org/x",
  method: "GET",
};
const facts: SellerFacts = {
  l0: { status: "pass", observed_at: "2026-12-17T00:00:00Z", dialect: "v2", fail_reason: null },
  l1: {
    n_delivered: 8,
    n_settled: 8,
    n_attempts: 8,
    n_inconclusive: 0,
    n_probe_error: 0,
    p50_ms: 1,
    p95_ms: 1,
    last_purchase_id: "eip155:8453:0x01",
    observed_at: "2026-12-17T10:00:00Z",
    last_attempt_at: "2026-12-17T10:00:00Z",
  },
  l2: { status: "undeclared", declaration_hash: null, response_hash: null, diff_hash: null, missing_keys: null, observed_at: null },
  availability_7d: 1,
  availability_30d: 1,
  offer_stability: "stable",
  payees: [`eip155:8453:${PAY_TO}`],
  settlement_30d_real: 8,
  settlement_30d_raw: 8,
  settlement_30d_test: 0,
  settlement_30d_measurement: 0,
  unique_payers_30d_real: 4,
  wash_dominated: false,
};

function allowDecision(): DecisionResult {
  const decision = buildDecision({
    role: "payer",
    subject,
    facts,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
    now: NOW,
  });
  return {
    ...decision,
    recommendation: "ALLOW",
    verified_terms: {
      purchase_id: "eip155:8453:0x01",
      pay_to: PAY_TO,
      asset: "USDC",
      amount: "1000000",
      decimals: 6,
      network: "eip155:8453",
      scheme: "exact",
      protocol: "x402",
      verified_at: "2026-12-17T10:00:00.000Z",
    },
  };
}

function planDeps(): McpDeps {
  const decision = allowDecision();
  return {
    now: () => NOW,
    resolve: (async () => ({
      resource: {
        observatory_id: subject.observatory_id,
        canonical_url: subject.canonical_url,
        method: "GET",
      },
      endpoints: [],
    })) as unknown as McpDeps["resolve"],
    decide: (async () => decision) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
    protectRegisteredHosts: async () => new Set(["api.example.org"]),
    sameResourceListings: async () => [],
  } as unknown as McpDeps;
}

function paymentKinds(out: Record<string, unknown>): string[] {
  const kinds = new Set<string>();
  const next = out.next_action as { action_kind?: string; sdk_call?: { method?: string } | null } | undefined;
  if (next?.action_kind === "call_sdk_protect_pay" || next?.sdk_call?.method === "protect_pay") {
    kinds.add("protect_pay");
  }
  const sdk = typeof out.sdk_call === "string" ? out.sdk_call : "";
  if (out.pay_original === true || sdk.includes("safePay(")) {
    kinds.add("standard_x402");
  }
  const steps = Array.isArray(out.steps) ? out.steps.map(String).join(" ") : "";
  if (/signs one payment to pay_to/i.test(steps) && next?.action_kind === "call_sdk_protect_pay") {
    kinds.add("standard_x402");
  }
  return [...kinds];
}

test("p14l medium 4: both flags on ALLOW registered plan has one payment instruction", async () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  installRegistry(["api.example.org"]);

  type Handler = (args: Record<string, unknown>) => Promise<{
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
  }>;
  const handlers = new Map<string, Handler>();
  const fakeServer = { registerTool: (name: string, _meta: unknown, h: Handler) => handlers.set(name, h) };
  registerVet402Tools(fakeServer as never, planDeps(), { unavailable: false });
  const h = handlers.get("safe_pay_plan");
  assert.ok(h);
  const result = await h!({ url: "https://api.example.org/x", method: "GET" });
  assert.equal(result.isError, undefined);
  const out = result.structuredContent!;
  assert.equal((out.next_action as { action_kind: string }).action_kind, "call_sdk_protect_pay");
  assert.deepEqual(paymentKinds(out), ["protect_pay"]);
});

test("p14l low 1: agent card pay-plan skill name matches the spec example", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const skill = agentCardForSettled(17_000).skills.find((s) => s.id === "safe_pay_plan");
  assert.ok(skill);
  assert.equal(skill!.name, "Safe Pay Plan with Protect Escrow");
});

test("p14l medium 2: MCP find sellers keep display score order when blend is on", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const pool = [listing("b.example", 15, 18), listing("a.example", 9, 10)];
  const out = await findSellers(
    {
      findAlternatives: async () => ({ fetchedAt: "2026-12-18T12:00:00.000Z", listings: pool }),
      findUntested: async () => [],
    } as unknown as Parameters<typeof findSellers>[0],
    { query: "search", capability_tags: ["web-search"], limit: 2 },
  );
  assert.notEqual(typeof out, "string");
  if (typeof out === "string") return;
  const scores = out.sellers.map((s) => s.protect_adjusted_lower_bound ?? s.wilson_lower_bound);
  for (let i = 1; i < scores.length; i++) {
    assert.ok(scores[i - 1]! >= scores[i]!);
  }
});
