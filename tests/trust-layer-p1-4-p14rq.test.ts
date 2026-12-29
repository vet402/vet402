// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14rq.test.ts
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { agentCardForSettled } from "@/lib/a2a/agent-card";
import { checkSellerNextFields } from "@/lib/mcp/check-seller-next";
import { nextAfterCheck } from "@/lib/discovery/next-action";
import { FIND_DISCOVERY_FILTER_REASON_CODE } from "@/lib/find/find-discovery-query";
import { handleFind } from "@/lib/find/find-handler";
import { FIND_POOL_SIZE } from "@/lib/find/rank";
import { FIND_DISCOVERY_FILTER_POOL_SIZE } from "@/lib/find/pool";
import { findAlternativesSql, readFindAlternatives, type FindListing } from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";
import { REGISTRY_SNAPSHOT_TYPE, resetProtectRegistryCacheForTests } from "@/lib/protect/registry-snapshot";
import { jcsSerialize } from "@/lib/signing/jcs";
import { clearP14TrustFlags } from "./helpers/find-origin-main-legacy";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
  resetProtectRegistryCacheForTests();
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function listing(host: string, delivered: number, attempts: number, payTo?: string): FindListing {
  return {
    resourceKey: `${host}/v1/search`.toLowerCase(),
    url: `https://${host}/v1/search`,
    description: "Search the web",
    observatoryId: `00000000-0000-4000-8000-${host.length.toString().padStart(12, "0")}`,
    network: "eip155:8453",
    priceAsset: null, priceAmount: "10000",
    payTo: payTo ?? null,
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  };
}

type FlagRow = { blend: string | undefined; funnel: string | undefined; protect: string | undefined };
type FilterCase = { label: string; restQuery: string; mcp: Record<string, unknown> };

const FLAG_ROWS: FlagRow[] = [
  { blend: "false", funnel: undefined, protect: undefined },
  { blend: "false", funnel: "true", protect: "true" },
  { blend: "true", funnel: undefined, protect: undefined },
  { blend: "true", funnel: "true", protect: "true" },
];

const FILTER_CASES: FilterCase[] = [
  { label: "protect_supported=true", restQuery: "protect_supported=true", mcp: { protect_supported: true } },
  { label: "capability_tags", restQuery: "capability_tags=weather", mcp: { capability_tags: ["weather"] } },
  { label: "neither", restQuery: "", mcp: {} },
];

function applyFlags(row: FlagRow) {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", row.blend);
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", row.funnel);
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", row.protect);
}

test("p14rq high1: flag/blend matrix rejects silent unfiltered discovery responses", async () => {
  const pool = [listing("unregistered.example", 20, 22), listing("registered.example", 5, 8, "0x1111")];
  const deps = {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: pool }),
    db: null,
  };
  for (const flags of FLAG_ROWS) {
    applyFlags(flags);
    const blendOn = flags.blend === "true";
    if (blendOn) installRegistry(["registered.example"]);
    for (const filterCase of FILTER_CASES) {
      const shouldReject = !blendOn && filterCase.label !== "neither";
      const http = await handleFind(
        new Request(`https://vet402.com/api/v1/find?q=search${filterCase.restQuery ? `&${filterCase.restQuery}` : ""}`),
        deps,
      );
      const mcp = await findSellers(
        { findAlternatives: deps.findAlternatives, findUntested: async () => [] } as never,
        { query: "search", ...filterCase.mcp },
      );
      if (shouldReject) {
        assert.equal(http.status, 400, `${JSON.stringify(flags)} ${filterCase.label} REST`);
        const body = await http.json();
        assert.equal(body.reason_code, FIND_DISCOVERY_FILTER_REASON_CODE);
        assert.equal(mcp, FIND_DISCOVERY_FILTER_REASON_CODE, `${JSON.stringify(flags)} ${filterCase.label} MCP`);
      } else if (blendOn && filterCase.label !== "neither") {
        assert.equal(http.status, 200, `${JSON.stringify(flags)} ${filterCase.label} REST`);
        assert.notEqual(mcp, FIND_DISCOVERY_FILTER_REASON_CODE);
      } else {
        assert.equal(http.status, 200, `${JSON.stringify(flags)} ${filterCase.label} REST plain`);
        assert.notEqual(mcp, FIND_DISCOVERY_FILTER_REASON_CODE);
      }
    }
  }
});

test("p14rq high1b: funnel on without blend omits protect_supported from find mcp_args", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "false");
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const na = nextAfterCheck({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://api.example/v1/chat/weather",
    protectSupported: false,
  });
  assert.equal(na.mcp_tool, "find_x402_sellers");
  assert.equal("protect_supported" in (na.mcp_args ?? {}), false);
});

test("p14rq medium2: amount unknown still returns WARN guidance without blocking check", () => {
  setEnv("VET402_PROTECT_PAY_FUNNEL_ENABLED", "true");
  setEnv("SAFE_PAY_PLAN_PROTECT_ENABLED", "true");
  const fields = checkSellerNextFields({
    recommendation: "WARN",
    notInCatalog: false,
    url: "https://api.example/v1/chat",
    protectSupported: false,
    legacyNext: null,
    amountUsd: null,
  });
  assert.equal((fields.next_action as { action_kind: string }).action_kind, "select_alternative");
});

test("p14rq medium3: blend on plain find does not query capability tag table", async () => {
  const restore = clearP14TrustFlags();
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const err = Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), { code: "42P01" });
  const failDb = { execute: async () => Promise.reject(err) };
  try {
    const dialect = new PgDialect();
    const { sql: text } = dialect.sqlToQuery(findAlternativesSql("%search%", { limit: 5, minDeliveredPct: 80, windowDays: 30 }, false));
    assert.doesNotMatch(text, /x402_endpoint_capability_tags/);
    const tagged = await handleFind(new Request("https://vet402.com/api/v1/find?q=search&capability_tags=weather"), {
      findAlternatives: (like, limit, ctx) =>
        readFindAlternatives(failDb as never, like, { limit, minDeliveredPct: 80, windowDays: 30, ...ctx }),
      db: null,
    });
    assert.equal(tagged.status, 503, "tagged find still fails closed");
    const plain = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), {
      findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [listing("a.example", 10, 12)] }),
      db: null,
    });
    assert.equal(plain.status, 200);
  } finally {
    restore();
  }
});

test("p14rq low4: agent card off flags match spec 3.4(c) shape", () => {
  const restore = clearP14TrustFlags();
  try {
    const card = agentCardForSettled(17_000);
    assert.equal(card.version, "2026-12-12");
    assert.deepEqual(
      card.skills.map((s) => s.id),
      ["find", "check", "safe_pay_plan"],
    );
    const plan = card.skills.find((s) => s.id === "safe_pay_plan");
    assert.ok(plan);
    assert.equal(plan!.name, "Plan an x402 payment");
    assert.doesNotMatch(plan!.description, /protect_pay/);
  } finally {
    restore();
  }
});

function installRegistry(origins: string[]) {
  const payTo = "0x2222222222222222222222222222222222222222";
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const asOf = Math.floor(Date.now() / 1000);
  const body = {
    type: REGISTRY_SNAPSHOT_TYPE,
    asOf,
    items: origins.map((origin) => ({ origin, deliveryKey: payTo, declarations: [] })),
  };
  const sig = edSign(null, Buffer.from(jcsSerialize(body), "utf8"), privateKey).toString("hex");
  const snap = { ...body, signature: `0x${sig}` };
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  setEnv("PROTECT_REGISTRY_SNAPSHOT_PUBLIC_KEY", `0x${der.subarray(der.length - 32).toString("hex")}`);
  setEnv("PROTECT_REGISTRY_SNAPSHOT_JSON", JSON.stringify(snap));
  resetProtectRegistryCacheForTests();
}

test("p14rq low5: discovery filter uses wider SQL pool and can surface registered sellers", async () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  installRegistry(["protect.example"]);
  const limits: number[] = [];
  const registered = listing("protect.example", 16, 18, "0x2222222222222222222222222222222222222222");
  const unregistered = listing("plain.example", 30, 32);
  const out = await findSellers(
    {
      findAlternatives: async (_like: string, limit: number) => {
        limits.push(limit);
        return { fetchedAt: new Date().toISOString(), listings: [unregistered, registered] };
      },
      findUntested: async () => [],
    } as never,
    { query: "search", protect_supported: true, limit: 3 },
  );
  assert.notEqual(typeof out, "string");
  if (typeof out === "string") return;
  assert.ok(limits.includes(FIND_DISCOVERY_FILTER_POOL_SIZE));
  assert.equal(limits.some((n) => n === FIND_POOL_SIZE), false);
  assert.equal(out.sellers[0]?.url, registered.url);
});