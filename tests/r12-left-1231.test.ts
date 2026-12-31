// r12-left: five sticking points from the first-time AI walkthrough (2026-12-31).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import test from "node:test";
import { ALREADY_PAID_LINE, NO_HASH_WALLET_LOOKUP_PATH } from "@/lib/answer-summary/already-paid";
import { doubleEncodedUrlCheck } from "@/lib/api/check-double-encoded-url";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { handleCheck } from "@/lib/api/check-handler";
import { DIAGNOSE_WHAT_THIS_CHECKED } from "@/lib/diagnose/copy";
import { judgeChallenge, type JudgeInput } from "@/lib/diagnose/judge";
import { findJobPath } from "@/lib/home/find-job-path";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import type { McpDeps } from "@/lib/mcp/tools";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";

delete process.env.DATABASE_URL;

test("home job chips link to /find/<job> without JavaScript", () => {
  assert.equal(findJobPath("news"), "/find/news");
  assert.equal(findJobPath("web search"), "/find/web-search");
  const src = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  assert.match(src, /href=\{findJobPath\(job\)\}/);
  assert.match(src, /href=\{findJobPath\(name\)\}/);
  assert.doesNotMatch(src, /<button[^>]*className=\{s\.chip\}/);
});

test("double-encoded check url answers invalid_url, do_not_pay, and a once-encoded check URL", async () => {
  const seller = "https://news.halowerk.com/news";
  const twice = encodeURIComponent(encodeURIComponent(seller));
  const hint = doubleEncodedUrlCheck(decodeURIComponent(twice), "POST");
  assert.ok(hint);
  assert.equal(hint!.decodedUrl, seller);
  const res = await handleCheck(
    new Request(`https://vet402.com/api/v1/check?url=${twice}&method=POST`),
    {} as McpDeps,
    { completeUrl: true },
  );
  assert.equal(res.status, 400);
  const body = (await res.json()) as {
    error: string;
    message: string;
    corrected_check_url: string;
    summary: { do: string; answer: string };
  };
  assert.equal(body.error, "invalid_url");
  assert.equal(body.message, "url is encoded twice");
  assert.equal(body.summary.do, "do_not_pay");
  assert.equal(body.summary.answer, "url is encoded twice");
  assert.equal(body.corrected_check_url, hint!.checkUrl);
});

test("diagnose includes format_pass separate from purchase-record ALLOW", () => {
  const SELLER = "https://seller.example/paid";
  const allow = judgeChallenge({
      requestedUrl: SELLER,
      method: "GET",
      httpStatus: 402,
      headers: new Headers(),
      bodyText: JSON.stringify({
        x402Version: 2,
        resource: { url: SELLER },
        accepts: [
          {
            scheme: "exact",
            network: "eip155:8453",
            amount: "1000",
            asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
            payTo: "0x1111111111111111111111111111111111111111",
            maxTimeoutSeconds: 60,
            extra: { name: "USD Coin", version: "2" },
          },
        ],
      }),
      now: new Date("2026-11-12T00:00:00.000Z"),
      catalog: { listed: true, check_url: `https://vet402.com/api/v1/check?url=${encodeURIComponent(SELLER)}` },
    } satisfies JudgeInput);
  assert.equal(allow.verdict, "ALLOW");
  assert.equal(allow.format_pass, true);
  assert.match(DIAGNOSE_WHAT_THIS_CHECKED, /format_pass is true when verdict is ALLOW/);
  const warn = judgeChallenge({
    requestedUrl: SELLER,
    method: "GET",
    httpStatus: 500,
    headers: new Headers(),
    bodyText: "{}",
    now: new Date("2026-11-12T00:00:00.000Z"),
    catalog: null,
  });
  assert.equal(warn.format_pass, false);
});

test("url-prefix check text points no-hash readers at wallet lookup", () => {
  const text = urlPrefixAnswerText(
    {
      recommendation: "ALLOW",
      reason_codes: ["l1_delivered"],
      reasons: [],
      delivery: { paid_attempts: 1, delivered: 1, settled_not_delivered: 0, result_unseen: 0, window_days: 30 },
      not_in_catalog: false,
      verified_terms: {
        pay_to: "0x1111111111111111111111111111111111111111",
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        amount: "7000",
        decimals: 6,
        network: "eip155:8453",
        scheme: "exact",
        verified_at: "2026-12-27T01:35:03.000Z",
        purchase_id: null,
        protocol: "x402",
      },
      pay_to_flags: [],
      method: "GET",
      record_url: "https://vet402.com/observatory/e/00000000-0000-4000-8000-000000000001",
      related_listings: [],
    } as never,
    "https://api.exa.ai/search",
    false,
  );
  assert.ok(text.includes(ALREADY_PAID_LINE));
  assert.ok(text.includes(`Wallet: ${NO_HASH_WALLET_LOOKUP_PATH}`));
});

test("check JSON keeps already_paid beside summary without changing compare_first do", async () => {
  const url = "https://api.exa.ai/search";
  const deps = {
    omitManualListOnCheck: true,
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    resolve: async () => ({
      resource: { observatory_id: "00000000-0000-0000-0000-000000000001", canonical_url: url, method: "POST" },
      endpoints: [],
    }),
    decide: async () => ({
      recommendation: "ALLOW",
      reason_codes: ["l1_delivered"],
      reasons: [],
      facts: { l0: { status: "pass", observed_at: null, dialect: null, fail_reason: null }, l1: { n_attempts: 2, n_delivered: 2, n_settled: 2, last_attempt_at: null }, l2: { status: "undeclared" }, payees: ["0x1111111111111111111111111111111111111111"] },
      rules_version: "test",
      verified_terms: {
        pay_to: "0x1111111111111111111111111111111111111111",
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        amount: "7000",
        decimals: 6,
        network: "eip155:8453",
        scheme: "exact",
        purchase_id: "p1",
        protocol: "x402",
        verified_at: "2026-12-20T00:00:00.000Z",
      },
      verified_pay_to_by_network: [],
      pay_to_flags: [],
      scoredAt: "2026-12-28T00:00:00.000Z",
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      refunds: null,
      evidence_age: null,
    }),
    l1Purchases: async () => [],
    sameResourceListings: async () => [],
    deliveredOnNetwork: async () => null,
    sellerPage: {} as never,
    hostExtras: async () => ({}),
  } as unknown as McpDeps;
  setMcpDepsForTest(deps);
  __setCheckSellerCacheForTests(null);
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}&method=POST`), deps, { completeUrl: true });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { summary: { do: string }; already_paid: string };
  assert.deepEqual(Object.keys(body).slice(0, 2), ["summary", "already_paid"]);
  assert.equal(body.summary.do, "compare_first");
  assert.equal(body.already_paid, ALREADY_PAID_LINE);
  setMcpDepsForTest(null);
});