// ブロック名簿を判定の口へ効かせる（設計 2026-12-27）。変異試験は mouths / shared cache / pg の口ごと試験で落ちる。
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ManualListLookupSession,
  decidePayerWithManualList,
  listWalletsForCatalogSeller,
  sellerWalletsForManualList,
} from "@/lib/decision/manual-list-enforce";
import type { DecisionResult } from "@/lib/decision/decide";
import { checkSellerCacheKeyParts } from "@/lib/api/check-seller-cache";
import { parseListCsvDetailed } from "@/lib/util/csv";
import type { RerunCheckSellerForManualList } from "@/lib/api/check-seller-manual-list";

const rerunNotExpected: RerunCheckSellerForManualList = async () => {
  throw new Error("rerunForBlacklist should not run");
};

test("ManualListLookupSession: seeded policy is reused without a second lookup", async () => {
  const session = new ManualListLookupSession();
  session.seedPolicyForTest("key-a", "0x000000000000000000000000000000000001", {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  assert.equal(await session.isSellerBlacklisted("key-a", ["0x000000000000000000000000000000000001"]), true);
  assert.equal(await session.policyFor("key-a", "0x000000000000000000000000000000000001").then((p) => p.effective), "blacklist");
});

test("decidePayeeWithManualList: seller wallet on list blocks without payer listed", async () => {
  const session = new ManualListLookupSession();
  const seller = "0x00000000000000000000000000000000000000aa";
  session.seedPolicyForTest("k1", seller, {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  session.seedPolicyForTest("k1", "0x00000000000000000000000000000000000000bb", {
    effective: "none",
    visible: "none",
    isGlobal: false,
  });
  const baseDecision = {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    facts: { payees: [] },
    verified_terms: { pay_to: seller },
    verified_pay_to_by_network: [],
    catalog_pay_to: null,
  } as unknown as DecisionResult;

  const { decidePayeeWithManualList } = await import("@/lib/decision/manual-list-enforce");
  const result = await decidePayeeWithManualList(
    async (req) =>
      req.operatorBlacklist
        ? ({ ...baseDecision, recommendation: "BLOCK", reason_codes: ["operator_blacklist"] } as DecisionResult)
        : baseDecision,
    { role: "payee", observatoryId: "obs-1", payerId: "eip155:8453:0x00000000000000000000000000000000000000bb" },
    {
      apiKeyId: "k1",
      payerWallet: "0x00000000000000000000000000000000000000bb",
      resource: { payee_id: `eip155:8453:${seller}` },
      session,
    },
  );
  assert.equal(result?.recommendation, "BLOCK");
});

test("decidePayerWithManualList: applies operatorBlacklist only after list hit", async () => {
  const session = new ManualListLookupSession();
  session.seedPolicyForTest("k1", "0x00000000000000000000000000000000000000aa", {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  const calls: boolean[] = [];
  const baseDecision = {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    facts: { payees: [] },
    verified_terms: { pay_to: "0x00000000000000000000000000000000000000aa" },
    verified_pay_to_by_network: [],
    catalog_pay_to: null,
  } as unknown as DecisionResult;

  const result = await decidePayerWithManualList(
    async (req) => {
      calls.push(req.operatorBlacklist);
      if (!req.operatorBlacklist) return baseDecision;
      return {
        ...baseDecision,
        recommendation: "BLOCK",
        reason_codes: ["operator_blacklist", "l0_pass"],
      } as DecisionResult;
    },
    { role: "payer", observatoryId: "obs-1", skipScore: true },
    {
      apiKeyId: "k1",
      resource: { payee_id: "eip155:8453:0x00000000000000000000000000000000000000aa" },
      session,
    },
  );

  assert.deepEqual(calls, [false, true]);
  assert.equal(result?.recommendation, "BLOCK");
});

test("listWalletsForCatalogSeller: adds pay_to_flags for cache payload", () => {
  const wallets = listWalletsForCatalogSeller(
    { payee_id: "eip155:8453:0x00000000000000000000000000000000000000aa" },
    {
      catalog_pay_to: null,
      verified_terms: null,
      verified_pay_to_by_network: [],
      facts: { payees: [] },
    } as unknown as import("@/lib/decision/decide").DecisionResult,
    { pay_to_flags: [{ pay_to: "0x00000000000000000000000000000000000000bb" }] },
  );
  assert.deepEqual(new Set(wallets), new Set([
    "0x00000000000000000000000000000000000000aa",
    "0x00000000000000000000000000000000000000bb",
  ]));
});

test("sellerWalletsForManualList: collects payee_id and verified pay_to", () => {
  const wallets = sellerWalletsForManualList(
    { payee_id: "eip155:8453:0x00000000000000000000000000000000000000bb" },
    {
      catalog_pay_to: "0x00000000000000000000000000000000000000cc",
      verified_terms: { pay_to: "0x00000000000000000000000000000000000000dd" },
      verified_pay_to_by_network: [],
      facts: { payees: ["eip155:1:0x00000000000000000000000000000000000000ee"] },
    } as unknown as DecisionResult,
  );
  assert.deepEqual(new Set(wallets), new Set([
    "0x00000000000000000000000000000000000000bb",
    "0x00000000000000000000000000000000000000cc",
    "0x00000000000000000000000000000000000000dd",
    "0x00000000000000000000000000000000000000ee",
  ]));
});

test("check seller cache key: list context is not part of the shared cache key", () => {
  const a = checkSellerCacheKeyParts("https://api.example.org/x", "GET", "eip155:8453");
  const b = checkSellerCacheKeyParts("https://api.example.org/x", "GET", "eip155:8453");
  assert.deepEqual(a, b);
  assert.equal(a?.length, 3);
});

test("parseListCsvDetailed: reports skipped line numbers", () => {
  const parsed = parseListCsvDetailed("wallet,list_type\n0x1,whitelist\nbad-row\n0x2,block");
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0]?.wallet, "0x1");
  assert.ok(parsed.skippedLines.includes(3));
  assert.ok(parsed.skippedLines.includes(4));
});

test("parseListCsvDetailed: leading blank line does not shift later line numbers", () => {
  const parsed = parseListCsvDetailed("wallet,list_type\n\nbad-row,not-a-list\n");
  assert.deepEqual(parsed.skippedLines, [3]);
});

test("parseListCsvDetailed: header after leading blank lines is still skipped", () => {
  const parsed = parseListCsvDetailed("\nwallet,list_type\n\n0xnot,whitelist\n");
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0]?.wallet, "0xnot");
});

test("presign route file passes the caller key into deps", () => {
  const src = readFileSync("src/app/api/v1/check/presign/route.ts", "utf8");
  assert.match(src, /handleKeylessCheckRoute\(request, "rest:presign", handlePresign\)/);
  const keyless = readFileSync("src/lib/api/keyless-check-route.ts", "utf8");
  const depsAt = keyless.indexOf("const manualListSession = new ManualListLookupSession(");
  const depsEnd = keyless.indexOf("const keyHint", depsAt);
  const depsBlock = keyless.slice(depsAt, depsEnd);
  assert.match(depsBlock, /manualListKeyIdOf\(await loadKeyAttempt\(\)\)/);
  assert.match(depsBlock, /manualListSession,/);
});

test("presign route gives the list lookup the resolved api key of the caller", async () => {
  const { handleKeylessCheckRoute, setResolveApiKeyAttemptOverrideForTest } = await import(
    "@/lib/api/keyless-check-route"
  );
  const fakeKey = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  let seenKey: string | null | undefined;
  setResolveApiKeyAttemptOverrideForTest(async () => ({
    kind: "valid",
    ctx: { apiKeyId: fakeKey, plan: "free" },
  }));
  const { NextRequest } = await import("next/server");
  try {
    const res = await handleKeylessCheckRoute(
      new NextRequest("https://vet402.com/api/v1/check/presign", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer vouch_live_test" },
        body: "{}",
      }),
      "rest:presign",
      async (_request, deps) => {
        const session = deps.manualListSession as unknown as { loadCallerKeyId?: () => Promise<string | null> };
        seenKey = await session.loadCallerKeyId?.();
        return new Response("{}", { status: 200 });
      },
    );
    assert.equal(res.status, 200);
    assert.equal(seenKey, fakeKey);
  } finally {
    setResolveApiKeyAttemptOverrideForTest(null);
  }
});

test("applyManualListToCheckSellerOutput: sibling listing recommendation becomes BLOCK", async () => {
  const { applyManualListToCheckSellerOutput } = await import("@/lib/api/check-seller-manual-list");
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const session = new ManualListLookupSession();
  const sibling = "0x00000000000000000000000000000000000000b1";
  session.seedPolicyForTest("k-sib", sibling, {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  const recordUrl = "https://vet402.com/observatory/e/sibling-id";
  const neutral = {
    recommendation: "ALLOW" as const,
    not_in_catalog: false,
    reason_codes: [] as string[],
    reasons: [],
    same_resource_listings: [{ record_url: recordUrl, recommendation: "ALLOW" as const, method: "GET", network: "eip155:8453" }],
    alternatives: [],
  };
  const out = await applyManualListToCheckSellerOutput(
    { ...mcpDeps(), apiKeyId: "k-sib", manualListSession: session },
    { url: "https://example.test/x", method: "GET" },
    neutral as unknown as import("@/lib/mcp/schemas").CheckSellerOutput,
    [],
    undefined,
    rerunNotExpected,
    { siblingWallets: [{ record_url: recordUrl, wallet: sibling }], alternativeListWallets: [] },
  );
  assert.equal(out.recommendation, "ALLOW");
  assert.equal(out.same_resource_listings?.[0]?.recommendation, "BLOCK");
});

test("applyManualListToCheckSellerOutput: drops blocklisted alternatives", async () => {
  const { applyManualListToCheckSellerOutput } = await import("@/lib/api/check-seller-manual-list");
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const session = new ManualListLookupSession();
  const altWallet = "0x00000000000000000000000000000000000000c1";
  session.seedPolicyForTest("k-alt", altWallet, {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  const altUrl = "https://alt-listed.example/y";
  const neutral = {
    recommendation: "WARN" as const,
    not_in_catalog: false,
    reason_codes: [] as string[],
    reasons: [],
    same_resource_listings: [],
    alternatives: [
      {
        host: "alt-listed.example",
        resourceUrl: altUrl,
        network: null,
        deliveredCount: 1,
        lastDeliveredAt: "2026-11-01T00:00:00.000Z",
        inputShapeHash: null,
      },
    ],
  };
  const out = await applyManualListToCheckSellerOutput(
    { ...mcpDeps(), apiKeyId: "k-alt", manualListSession: session },
    { url: "https://example.test/x", method: "GET" },
    neutral as unknown as import("@/lib/mcp/schemas").CheckSellerOutput,
    [],
    undefined,
    rerunNotExpected,
    { siblingWallets: [], alternativeListWallets: [{ resourceUrl: altUrl, network: null, wallet: altWallet }] },
  );
  assert.equal(out.alternatives?.length, 0);
});

test("decision route uses the filtered alternatives", () => {
  const src = readFileSync("src/app/api/v1/resources/[resourceId]/decision/route.ts", "utf8");
  const call = "filterListedAlternatives(manualListDeps, alternatives, walletsByKey, manualListSession)";
  const at = src.indexOf(call);
  assert.ok(at > 0);
  const line = src.slice(src.lastIndexOf("\n", at) + 1, at);
  assert.match(line, /=\s*await\s*$/);
  assert.doesNotMatch(src, /dropListedAlternatives/);
  assert.doesNotMatch(src, /collectAlternativeListWallets/);
});

test("cache payload without listWallets is not treated as reusable", async () => {
  const { __payloadHasListWalletsForTests } = await import("@/lib/api/check-seller-cache");
  assert.equal(
    __payloadHasListWalletsForTests({
      out: { recommendation: "ALLOW" } as import("@/lib/mcp/schemas").CheckSellerOutput,
      cacheReadAt: new Date().toISOString(),
    }),
    false,
  );
  assert.equal(
    __payloadHasListWalletsForTests({
      out: { recommendation: "ALLOW" } as import("@/lib/mcp/schemas").CheckSellerOutput,
      cacheReadAt: new Date().toISOString(),
      listWallets: [],
      siblingWallets: [],
      alternativeListWallets: [],
    }),
    true,
  );
});

test("mcp POST handler resolves caller api key once and does not use requestHasValidApiKey", () => {
  const src = readFileSync("src/app/api/mcp/route.ts", "utf8");
  const handlePost = src.slice(src.indexOf("async function handlePost"));
  assert.equal((handlePost.match(/resolveCallerKey\(/g) ?? []).length, 1);
  assert.doesNotMatch(handlePost, /resolveValidApiKeyId\(/);
  assert.doesNotMatch(src, /requestHasValidApiKey/);
});

test("mcp route: initialize and tools/list do not read api keys or manual lists", async () => {
  const priorDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.env.MCP_ENABLED = "true";
  process.env.PROXY_HEADER_SOURCE = "generic";
  let keyReads = 0;
  let listReads = 0;
  const { __setKeyResolveReadCounterForTests } = await import("@/lib/keyless-daily/gate");
  const { __setManualListBatchReadCounterForTests } = await import("@/lib/db/customer-lists");
  const { TOOL_NAMES } = await import("@/lib/mcp/tools");
  __setKeyResolveReadCounterForTests(() => {
    keyReads += 1;
  });
  __setManualListBatchReadCounterForTests(() => {
    listReads += 1;
  });
  let seq = 0;
  try {
    const { POST } = await import("@/app/api/mcp/route");
    const { NextRequest } = await import("next/server");
    const post = async (body: unknown, extra: Record<string, string> = {}) => {
      const req = new NextRequest("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer should-not-resolve-on-non-tool",
          "x-real-ip": `203.0.113.${++seq % 200 + 10}`,
          ...extra,
        },
        body: JSON.stringify(body),
      });
      return POST(req);
    };
    const init = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "blk", version: "1" } },
    };
    assert.equal((await post(init)).status, 200);
    assert.equal(keyReads, 0);
    assert.equal(listReads, 0);
    const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
    assert.equal((await post(list, { "mcp-protocol-version": "2025-06-18" })).status, 200);
    assert.equal(keyReads, 0);
    assert.equal(listReads, 0);
    keyReads = 0;
    listReads = 0;
    const checkCall = {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: TOOL_NAMES.checkSeller, arguments: { url: "https://example.com/x", method: "GET" } },
    };
    await post(checkCall, { "mcp-protocol-version": "2025-06-18" });
    assert.equal(keyReads, 1);
    assert.equal(listReads, 0);
  } finally {
    __setKeyResolveReadCounterForTests(null);
    __setManualListBatchReadCounterForTests(null);
    if (priorDb !== undefined) process.env.DATABASE_URL = priorDb;
    else delete process.env.DATABASE_URL;
  }
});

test("filterListedAlternatives keeps alternatives without an EVM pay_to", async () => {
  const { filterListedAlternatives } = await import("@/lib/api/check-seller-manual-list");
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const session = new ManualListLookupSession();
  const solAlt = {
    host: "sol.example",
    resourceUrl: "https://sol.example/y",
    network: "solana:mainnet",
    deliveredCount: 2,
    lastDeliveredAt: "2026-11-01T00:00:00.000Z",
    inputShapeHash: null,
  };
  const kept = await filterListedAlternatives(
    { ...mcpDeps(), apiKeyId: "k-sol", manualListSession: session },
    [solAlt],
    new Map(),
    session,
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.resourceUrl, solAlt.resourceUrl);
});

test("check seller manual list module does not resolve alternatives by URL", () => {
  const src = readFileSync("src/lib/api/check-seller-manual-list.ts", "utf8");
  assert.doesNotMatch(src, /deps\.resolve/);
  assert.doesNotMatch(src, /resolveForRoute/);
  assert.doesNotMatch(src, /collectAlternativeListWallets/);
  assert.doesNotMatch(src, /dropListedAlternatives/);
});

test("tools check path does not collect alternative wallets via resolve", () => {
  const src = readFileSync("src/lib/mcp/tools.ts", "utf8");
  assert.doesNotMatch(src, /collectAlternativeListWallets/);
});

test("manual list redo swaps in blocked bundle embedded wallets", () => {
  const src = readFileSync("src/lib/api/check-seller-manual-list.ts", "utf8");
  assert.match(src, /alternativeListWallets = blocked\.alternativeListWallets/);
  assert.match(src, /siblingWallets = blocked\.siblingWallets/);
});

test("applyManualListToCheckSellerOutput: same URL different network drops only the listed one", async () => {
  const { applyManualListToCheckSellerOutput } = await import("@/lib/api/check-seller-manual-list");
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const session = new ManualListLookupSession();
  const listed = "0x00000000000000000000000000000000000000d1";
  session.seedPolicyForTest("k-net", listed, {
    effective: "blacklist",
    visible: "blacklist",
    isGlobal: false,
  });
  session.seedPolicyForTest("k-net", "0x00000000000000000000000000000000000000d2", {
    effective: "none",
    visible: "none",
    isGlobal: false,
  });
  const url = "https://same-url.example/z";
  const neutral = {
    recommendation: "WARN" as const,
    not_in_catalog: false,
    reason_codes: [] as string[],
    reasons: [],
    same_resource_listings: [],
    alternatives: [
      {
        host: "same-url.example",
        resourceUrl: url,
        network: "eip155:8453",
        deliveredCount: 1,
        lastDeliveredAt: "2026-11-01T00:00:00.000Z",
        inputShapeHash: null,
      },
      {
        host: "same-url.example",
        resourceUrl: url,
        network: "eip155:1",
        deliveredCount: 1,
        lastDeliveredAt: "2026-11-02T00:00:00.000Z",
        inputShapeHash: null,
      },
    ],
  };
  const out = await applyManualListToCheckSellerOutput(
    { ...mcpDeps(), apiKeyId: "k-net", manualListSession: session },
    { url: "https://example.test/x", method: "GET" },
    neutral as unknown as import("@/lib/mcp/schemas").CheckSellerOutput,
    [],
    undefined,
    rerunNotExpected,
    {
      siblingWallets: [],
      alternativeListWallets: [
        { resourceUrl: url, network: "eip155:8453", wallet: listed },
        { resourceUrl: url, network: "eip155:1", wallet: "0x00000000000000000000000000000000000000d2" },
      ],
    },
  );
  assert.equal(out.alternatives?.length, 1);
  assert.equal(out.alternatives?.[0]?.network, "eip155:1");
});

test("verdictAlternativePicksOf keeps payTo off the public alternative row", async () => {
  const { verdictAlternativePicksOf } = await import("@/lib/alternatives/pick");
  const { keysForListing } = await import("@/lib/alternatives/match");
  const schema = { type: "object", properties: { input: { type: "object" } } };
  const subjectUrl = "https://checked.example/x";
  const altUrl = "https://alt.example/y";
  const { schemaHash, categoryKey } = keysForListing(altUrl, schema);
  const picks = verdictAlternativePicksOf(
    {
      recommendation: "WARN",
      observatoryId: "subj",
      resourceUrl: subjectUrl,
      declaredSchema: schema,
    },
    {
      asOf: "2026-12-01T00:00:00.000Z",
      windowDays: 30,
      rows: [
        {
          endpointId: "alt-1",
          host: "alt.example",
          resourceUrl: altUrl,
          network: "eip155:8453",
          deliveredCount: 3,
          lastDeliveredAt: "2026-11-20T00:00:00.000Z",
          recommendation: "ALLOW",
          schemaHash,
          categoryKey,
          inputShapeHash: null,
          payTo: "0x0000000000000000000000000000000000000abc",
        },
      ],
    },
  );
  assert.equal(picks.length, 1);
  assert.ok(!("payTo" in picks[0]!.alternative));
});

test("lookupManualListPoliciesBatch: null DB は名簿なし（NONE）、問い合わせ失敗は投げる", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  const prior = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  __setDbForTests(null);
  try {
    const { lookupManualListPoliciesBatch } = await import("@/lib/db/customer-lists");
    const wallet = "0x0000000000000000000000000000000000000001";
    const none = await lookupManualListPoliciesBatch(undefined, [wallet]);
    assert.equal(none.get(wallet.toLowerCase())?.effective, "none");

    __setDbForTests({
      select: () => ({
        from: () => ({
          where: () => Promise.reject(new Error("db read failed")),
        }),
      }),
    } as never);
    await assert.rejects(
      () => lookupManualListPoliciesBatch(undefined, [wallet]),
      /manual_list_unavailable/,
    );
  } finally {
    if (prior !== undefined) process.env.DATABASE_URL = prior;
    __setDbForTests(null);
  }
});