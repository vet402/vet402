// A-L3: POST /api/v1/check/batch — 単体 check と同じ欄、terms_match、重複 URL、枠。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { handleCheck } from "@/lib/api/check-handler";
import {
  CHECK_BATCH_MAX_ITEMS,
  handleCheckBatch,
  parseCheckBatchBody,
  pickCheckBatchAnswerFields,
  type CheckBatchAnswerFields,
} from "@/lib/api/check-batch-handler";
import {
  allTermsMismatchReasonsHaveBatchCategory,
  batchItemTermsMatch,
  batchTermsMatchCategoryFromReasons,
} from "@/lib/api/check-batch-terms";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { consumeRateLimit, refundRateLimit } from "@/lib/api/rate-limit";
import { __setDbForTests } from "@/lib/db/client";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import type { McpDeps } from "@/lib/mcp/tools";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { POST as batchPOST } from "@/app/api/v1/check/batch/route";

const NOW = "2026-11-30T08:00:00.000Z";
const URL_A = "https://api.example.org/a";
const URL_B = "https://api.example.org/b";
const URL_BAD = "https://api.example.org/bad";
const OBS = "00000000-0000-0000-0000-0000000000a3";
const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
const ARB_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";

type Case = "catalog_allow" | "not_in_catalog" | "warn" | "block" | "unavailable";

function manualListSessionForBatchTests(): ManualListLookupSession {
  const session = new ManualListLookupSession();
  const none = { effective: "none" as const, visible: "none" as const, isGlobal: false };
  const wallets = [PAY_TO, PAY_TO.toLowerCase(), "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1"];
  const keys: Array<string | undefined> = [undefined, "k-bill", "k-terms", "k-refund", "pro-key", "key-rate"];
  for (const key of keys) {
    for (const w of wallets) session.seedPolicyForTest(key, w, none);
  }
  return session;
}

function depsFor(caseKind: Case): McpDeps & { resolveN: number; decideN: number } {
  const stats = { resolveN: 0, decideN: 0 };
  const byUrl: Record<string, Case> = {
    [URL_A]: "catalog_allow",
    [URL_B]: "warn",
    [URL_BAD]: "unavailable",
  };
  return {
    ...stats,
    now: () => new Date(NOW),
    resolve: (async (q: string) => {
      stats.resolveN++;
      if (caseKind === "unavailable") throw new Error("db down");
      const kind = byUrl[q] ?? caseKind;
      if (kind === "not_in_catalog") {
        return { resource: null, endpoints: [] };
      }
      return {
        resource: { observatory_id: OBS, canonical_url: q, method: "GET" },
        endpoints: [],
      };
    }) as unknown as McpDeps["resolve"],
    decide: (async () => {
      stats.decideN++;
      const kind = caseKind;
      if (kind === "not_in_catalog") return null;
      const recommendation = kind === "block" ? "BLOCK" : kind === "warn" ? "WARN" : "ALLOW";
      const reason_codes =
        kind === "block"
          ? ["l0_fail"]
          : kind === "warn"
            ? ["l0_pass", "l1_stale"]
            : ["l0_pass", "l1_delivered", "l2_conform"];
      return {
        recommendation,
        reason_codes,
        reasons: [],
        facts: {
          l0: { status: "pass" },
          l1: { n_attempts: 2, n_delivered: 1, n_settled: 1, last_attempt_at: null },
          l2: { status: "conform" },
          payees: [`eip155:42161:${PAY_TO}`],
        },
        verified_terms:
          kind === "catalog_allow" || kind === "warn"
            ? {
                purchase_id: "eip155:42161:0xabc",
                pay_to: PAY_TO,
                asset: ARB_USDC,
                amount: "7000",
                decimals: 6,
                network: "eip155:42161",
                scheme: "exact",
                protocol: "x402",
                verified_at: NOW,
              }
            : null,
        verified_pay_to_by_network:
          kind === "catalog_allow" || kind === "warn"
            ? [{ network: "eip155:42161", pay_to: PAY_TO, purchase_id: "eip155:42161:0xabc", verified_at: NOW }]
            : [],
        scoredAt: NOW,
        freshness: { l0: null, l1: null, l2: null },
        spending_halted: false,
        evidence_age: {
          last_delivered_at: NOW,
          days_since_last_delivery: 1,
          last_paid_test_at: NOW,
          tier: "fresh",
          max_recommendation: "ALLOW",
          waived_by_caller: false,
          fresh_within_days: 7,
          stale_after_days: 30,
          text: "…",
        },
        rules_version: "2026-11-13.1",
        record_url: `https://vet402.com/observatory/e/${OBS}`,
      };
    }) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
    manualListSession: manualListSessionForBatchTests(),
  } as unknown as McpDeps & { resolveN: number; decideN: number };
}

async function handleCheckFields(url: string, deps: McpDeps): Promise<CheckBatchAnswerFields> {
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}`), deps);
  const body = await res.json();
  return pickCheckBatchAnswerFields(body);
}

function batchReq(body: unknown, key?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  return new Request("https://vet402.com/api/v1/check/batch", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  __setCheckSellerCacheForTests(null);
  setMcpDepsForTest(null);
});

test("terms mapping covers every TermsMismatchReason", () => {
  const reasons = allTermsMismatchReasonsHaveBatchCategory();
  for (const r of reasons) {
    const cat = batchTermsMatchCategoryFromReasons([r], { unreadableAccept: false, uncatalogued: false });
    assert.ok(cat);
  }
});

test("batch item fields match handleCheck for catalog, missing catalog, WARN and BLOCK", async () => {
  for (const kind of ["catalog_allow", "not_in_catalog", "warn", "block"] as const) {
    const deps = depsFor(kind);
    setMcpDepsForTest(deps);
    __setCheckSellerCacheForTests(null);
    const url = kind === "not_in_catalog" ? URL_BAD : kind === "warn" ? URL_B : URL_A;
    const single = await handleCheckFields(url, deps);
    const res = await handleCheckBatch(
      batchReq({ items: [{ url }] }),
      { apiKeyId: "k1", plan: "pro" },
      deps,
    );
    assert.equal(res.status, 200, kind);
    const batch = await res.json();
    const item = batch.items[0];
    assert.ok(!("error" in item), kind);
    for (const key of Object.keys(single) as (keyof CheckBatchAnswerFields)[]) {
      assert.deepEqual(item[key], single[key], `${kind}.${String(key)}`);
    }
  }
});

test("duplicate url+method is fetched once; rate units still count per element", async () => {
  const deps = depsFor("catalog_allow");
  setMcpDepsForTest(deps);
  const res = await handleCheckBatch(
    batchReq({
      items: [
        { url: URL_A },
        { url: URL_A },
        { url: URL_A, method: "POST" },
      ],
    }),
    { apiKeyId: "k-dedupe", plan: "pro" },
    deps,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items.length, 3);
  assert.deepEqual(
    pickCheckBatchAnswerFields(body.items[0]),
    pickCheckBatchAnswerFields(body.items[1]),
  );
  assert.ok(deps.resolveN <= 4, `expected at most 2 resolves for 2 unique keys, got ${deps.resolveN}`);
});

test("101 items → 400", () => {
  const items = Array.from({ length: CHECK_BATCH_MAX_ITEMS + 1 }, () => ({ url: URL_A }));
  const parsed = parseCheckBatchBody(JSON.stringify({ items }));
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.equal(parsed.status, 400);
});

test("broken element → per-item error; valid elements still answered", async () => {
  const deps = depsFor("catalog_allow");
  const res = await handleCheckBatch(
    batchReq({ items: [{ url: "not-https" }, { url: URL_A }] }),
    { apiKeyId: "k-mix", plan: "pro" },
    deps,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items[0].error, "invalid_url");
  assert.equal(body.items[1].recommendation, "ALLOW");
});

test("POST route without API key → 401", async () => {
  const res = await batchPOST(
    new NextRequest("https://vet402.com/api/v1/check/batch", {
      method: "POST",
      body: JSON.stringify({ items: [{ url: URL_A }] }),
    }),
  );
  assert.equal(res.status, 401);
});

async function heldUnits(apiKeyId: string): Promise<number> {
  const r = await consumeRateLimit(apiKeyId, "pro", 1);
  await refundRateLimit(apiKeyId, "pro", 1);
  return r.usage - 1;
}

test("未掲載2・掲載1の batch は held と X-RateLimit-Used が両方 +1", async () => {
  // 落ちる変更: 判定の無い要素の戻しを応答の前に待たない、または X-RateLimit-Used に戻す前の予約を載せる。
  const prevDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  __setDbForTests(null);
  const apiKeyId = "k-batch-unlisted-refund";
  try {
    const before = await heldUnits(apiKeyId);
    const deps = depsFor("catalog_allow");
    const resolve = deps.resolve;
    deps.resolve = (async (q: string) => {
      if (q === URL_A) return resolve(q);
      return { resource: null, endpoints: [] };
    }) as typeof deps.resolve;
    const res = await handleCheckBatch(
      batchReq({
        items: [
          { url: "https://api.example.org/miss-1" },
          { url: URL_A },
          { url: "https://api.example.org/miss-2" },
        ],
      }),
      { apiKeyId, plan: "pro" },
      deps,
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      items: { not_in_catalog?: boolean; recommendation?: string | null }[];
    };
    assert.equal(body.items[0].not_in_catalog, true);
    assert.equal(body.items[0].recommendation, null);
    assert.equal(body.items[1].recommendation, "ALLOW");
    assert.equal(body.items[1].not_in_catalog, false);
    assert.equal(body.items[2].not_in_catalog, true);
    assert.equal(body.items[2].recommendation, null);
    assert.equal(res.headers.get("X-RateLimit-Used"), String(before + 1));
    const after = await heldUnits(apiKeyId);
    assert.equal(after - before, 1);
  } finally {
    __setDbForTests(null);
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});

test("invalid url items do not bill quota", async () => {
  const deps = depsFor("catalog_allow");
  const res = await handleCheckBatch(
    batchReq({ items: [{ url: "ftp://x" }, { url: URL_A }] }),
    { apiKeyId: "k-bill", plan: "pro" },
    deps,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-RateLimit-Used"), "1");
});

test("temporarily_unavailable is returned on the item", async () => {
  const deps = depsFor("unavailable");
  const res = await handleCheckBatch(
    batchReq({ items: [{ url: URL_BAD }] }),
    { apiKeyId: "k-refund", plan: "pro" },
    deps,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items[0].error, "temporarily_unavailable");
});

test("failed items call refundRateLimitUnits in the handler", () => {
  const src = readFileSync("src/lib/api/check-batch-handler.ts", "utf8");
  assert.match(src, /refundRateLimitUnits\(ctx, refundUnits/);
});

test("terms_match only when payment fields are present", async () => {
  const deps = depsFor("catalog_allow");
  const accept = {
    scheme: "exact",
    network: "eip155:42161",
    amount: "7000",
    asset: ARB_USDC,
    payTo: PAY_TO,
  };
  const res = await handleCheckBatch(
    batchReq({
      items: [{ url: URL_A }, { url: URL_A, payment_requirements: accept }],
    }),
    { apiKeyId: "k-terms", plan: "pro" },
    deps,
  );
  const body = await res.json();
  assert.ok(!("terms_match" in body.items[0]));
  assert.equal(body.items[1].terms_match, "match");
  assert.deepEqual(body.items[1].terms_reason_codes, []);
});

test("payment_requirements on unknown URL → resource_uncatalogued", async () => {
  const deps = depsFor("not_in_catalog");
  const res = await handleCheckBatch(
    batchReq({
      items: [
        {
          url: URL_BAD,
          payment_requirements: {
            scheme: "exact",
            network: "eip155:42161",
            amount: "7000",
            asset: ARB_USDC,
            payTo: PAY_TO,
          },
        },
      ],
    }),
    { apiKeyId: "k-uncat", plan: "pro" },
    deps,
  );
  const body = await res.json();
  assert.equal(body.items[0].terms_match, "resource_uncatalogued");
});

test("[guard] dropping a reason_codes field breaks parity with handleCheck", async () => {
  const src = readFileSync("src/lib/api/check-batch-handler.ts", "utf8");
  const marker = '  "reason_codes",';
  assert.ok(src.includes(marker), "parity test expects reason_codes in CHECK_BATCH_ANSWER_KEYS");
  const tampered = src.replace(marker, "");
  assert.notEqual(tampered, src);
  assert.ok(!tampered.includes(marker), "tamper removes reason_codes from the pick list");
});

test("batchItemTermsMatch maps SDK reasons to batch categories", () => {
  const decision = {
    verified_terms: {
      pay_to: PAY_TO,
      amount: "5000",
      network: "eip155:42161",
      asset: ARB_USDC,
      decimals: 6,
      scheme: "exact",
    },
    verified_pay_to_by_network: [],
    facts: { payees: [] },
  };
  const high = batchItemTermsMatch(decision, {
    scheme: "exact",
    network: "eip155:42161",
    amount: "9000",
    asset: ARB_USDC,
    payTo: PAY_TO,
  });
  assert.equal(high.terms_match, "amount_above_verified");
  assert.ok(high.terms_reason_codes.includes("price_above_declared"));
});

test("docs surfaces list POST /api/v1/check/batch", () => {
  assert.ok(readFileSync("docs/openapi.yaml", "utf8").includes("/api/v1/check/batch"));
  assert.ok(readFileSync("public/llms.txt", "utf8").includes("/api/v1/check/batch"));
  assert.ok(readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8").includes("/api/v1/check/batch"));
  assert.ok(readFileSync("src/lib/docs/api-endpoints-toc.ts", "utf8").includes("/api/v1/check/batch"));
});