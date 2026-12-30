// approve-query: 検索条件つき URL・ヘッダ/本文の欠け・MCP の isError（2026-12-31）
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  approvalPayBlock,
  challengeAcceptsForPay,
  judgeChallenge,
  type DiagnoseBody,
  type JudgeInput,
} from "@/lib/diagnose/judge";
import { parseChallengeText } from "@/lib/diagnose/parse";
import { pickApprovalPayable } from "@/lib/approve/terms";
import { requestPaymentApproval, type RequestApprovalIo } from "@/lib/approve/request";
import { APPROVAL_BASE } from "@/lib/approve/networks";
import { BASE_USDC } from "@/lib/observatory/x402-payer";
import { TERMS_BASE_NETWORK } from "../packages/sdk/src/terms-match";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { callPublicApprovalMcp, sellerRefusedSummary } from "../packages/mcp-server/src/approval-request";

delete process.env.DATABASE_URL;

const BASE = "eip155:8453";
const SELLER = "https://seller.example/paid";
const CALLED = `${SELLER}?q=weather`;
const PAY = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

const accept = (over: Record<string, unknown> = {}) => ({
  scheme: "exact",
  network: BASE,
  amount: "1000",
  asset: BASE_USDC,
  payTo: PAY,
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
  ...over,
});

const challenge = (accepts: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ x402Version: 2, resource: { url: SELLER }, accepts, ...extra });

const headerOf = (text: string) => new Headers({ "payment-required": Buffer.from(text).toString("base64") });

const judge = (bodyText: string, over: Partial<JudgeInput> = {}) =>
  judgeChallenge({
    requestedUrl: CALLED,
    method: "GET",
    httpStatus: 402,
    headers: new Headers(),
    bodyText,
    now: new Date(0),
    catalog: { listed: true, check_url: null },
    ...over,
  });

const payInput = (bodyText: string, over: Partial<JudgeInput> = {}) => ({
  httpStatus: 402 as const,
  headers: over.headers ?? new Headers(),
  bodyText,
  requestedUrl: over.requestedUrl ?? CALLED,
  readiness: undefined as undefined,
});

const SELLER_ALLOW: CheckSellerOutput = {
  evidence_age: null,
  canonical_url: CALLED,
  method: "GET",
  not_in_catalog: false,
  recommendation: "ALLOW",
  reason_codes: [],
  reasons: [],
  refunds: null,
  delivery: null,
  l0_status: "pass",
  verified_terms: {
    purchase_id: "p1",
    pay_to: PAY,
    asset: BASE_USDC,
    amount: "1000",
    decimals: 6,
    network: TERMS_BASE_NETWORK,
    scheme: "exact",
    protocol: "x402",
    verified_at: "2026-01-01T00:00:00.000Z",
  },
  verified_pay_to_by_network: [{ network: TERMS_BASE_NETWORK, pay_to: PAY, purchase_id: "p1", verified_at: "2026-01-01T00:00:00.000Z" }],
  pay_to_flags: [],
  spending_halted: false,
  freshness: null,
  l1_purchases: [],
  same_host_listings: [],
  same_resource_listings: [],
  related_listings: [],
  listing_sources: [],
  note: null,
  record_url: null,
  diagnose_url: null,
  method_url: "https://vet402.com/how-verdicts-work",
  as_of: "2026-01-01T00:00:00.000Z",
  truncated: false,
  next_action: null,
  rules_version: "test",
  alternatives: [],
  inputShapeHash: null,
};

function diagnoseCheck(body: DiagnoseBody, id: string) {
  return body.checks.find((c) => c.id === id)?.status;
}

function liveFromBody(bodyText: string, over: Partial<JudgeInput> = {}) {
  const body = judge(bodyText, { requestedUrl: CALLED, ...over });
  const payable = challengeAcceptsForPay(payInput(bodyText, { requestedUrl: CALLED, ...over }));
  return { ok: true as const, body, payableAccepts: payable };
}

test("challengeAcceptsForPay passes when 402 resource omits the caller query string", () => {
  const bodyText = challenge([accept()]);
  const payable = challengeAcceptsForPay(payInput(bodyText));
  assert.equal(payable.length, 1);
  assert.equal(approvalPayBlock(payInput(bodyText)), null);
  assert.equal(diagnoseCheck(judge(bodyText, { requestedUrl: CALLED }), "resource_url"), "warn");
});

test("challengeAcceptsForPay uses header accepts when the body lists only one matching offer", () => {
  const header = challenge([accept(), accept({ network: "eip155:42161", asset: BASE_USDC, payTo: PAY })]);
  const bodyText = challenge([accept()]);
  const payable = challengeAcceptsForPay(payInput(bodyText, { headers: headerOf(header) }));
  assert.equal(payable.length, 1);
  assert.equal(diagnoseCheck(judge(bodyText, { headers: headerOf(header), requestedUrl: CALLED }), "header_body"), "pass");
});

test("termsFromLiveAndCheck still refuses payee, amount, and asset mismatches after query match", async () => {
  const rows: [string, Record<string, unknown>, CheckSellerOutput | undefined][] = [
    ["payee", { payTo: OTHER }, undefined],
    ["amount", { amount: "2000" }, undefined],
    [
      "asset",
      { asset: BASE_USDC },
      {
        ...SELLER_ALLOW,
        verified_terms: { ...SELLER_ALLOW.verified_terms!, asset: "0xfde4C96c8593536E31F2EA040f1B8833793BF5Bb" },
      },
    ],
  ];
  for (const [name, over, sellerOverride] of rows) {
    const bodyText = challenge([accept(over)]);
    const live = liveFromBody(bodyText);
    const out = await requestPaymentApproval(
      {} as never,
      {} as never,
      { url: CALLED },
      async () => sellerOverride ?? SELLER_ALLOW,
      {
        readLive: async () => live,
        insert: async () => "id",
      } as unknown as RequestApprovalIo,
    );
    assert.ok(!out.ok, name);
    assert.notEqual(out.codes[0], "no_base_accept", name);
    assert.notEqual(out.codes[0], "live_402_resource_mismatch", name);
  }
});

test("requestPaymentApproval keeps listingUrl and resource at the requested URL with query", async () => {
  const bodyText = challenge([accept()]);
  const live = liveFromBody(bodyText);
  const inserted: Record<string, unknown>[] = [];
  const out = await requestPaymentApproval(
    {} as never,
    {} as never,
    { url: CALLED },
    async () => SELLER_ALLOW,
    {
      readLive: async () => live,
      insert: async (_db: unknown, row: Record<string, unknown>) => void inserted.push(row),
    } as unknown as RequestApprovalIo,
  );
  assert.ok(out.ok);
  assert.equal(inserted[0]!.listingUrl, CALLED);
  assert.deepEqual(inserted[0]!.resource, { url: CALLED });
});

test("refusal codes distinguish resource and header-body mismatch from missing Base accept", async () => {
  const resourceFail = liveFromBody(challenge([accept()], { resource: { url: "https://evil.example/x" } }));
  const resourceOut = await requestPaymentApproval({} as never, {} as never, { url: CALLED }, async () => SELLER_ALLOW, {
    readLive: async () => resourceFail,
    insert: async () => "id",
  } as unknown as RequestApprovalIo);
  assert.deepEqual(resourceOut.ok ? null : resourceOut.codes, ["live_402_resource_mismatch"]);

  const header = challenge([accept()]);
  const bodyText = challenge([accept({ payTo: OTHER })]);
  const headerFail = liveFromBody(bodyText, { headers: headerOf(header) });
  const headerOut = await requestPaymentApproval({} as never, {} as never, { url: CALLED }, async () => SELLER_ALLOW, {
    readLive: async () => headerFail,
    insert: async () => "id",
  } as unknown as RequestApprovalIo);
  assert.deepEqual(headerOut.ok ? null : headerOut.codes, ["live_402_header_body_mismatch"]);

  const arbBody = challenge([accept({ network: "eip155:42161", asset: BASE_USDC })]);
  const noBase = {
    ok: true as const,
    body: judge(arbBody, { requestedUrl: CALLED }),
    payableAccepts: challengeAcceptsForPay(payInput(arbBody, { requestedUrl: CALLED })),
  };
  assert.equal(pickApprovalPayable(noBase.payableAccepts, APPROVAL_BASE), null);
  const baseOut = await requestPaymentApproval({} as never, {} as never, { url: CALLED }, async () => SELLER_ALLOW, {
    readLive: async () => noBase,
    insert: async () => "id",
  } as unknown as RequestApprovalIo);
  assert.deepEqual(baseOut.ok ? null : baseOut.codes, ["no_base_accept"]);
});

test("MCP request_payment_approval refused answers set isError true", async () => {
  const { POST } = await import("@/app/api/mcp/route");
  const req = new NextRequest("http://localhost:3000/api/mcp?approval_max_usd=abc", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-real-ip": "198.51.100.44",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "request_payment_approval", arguments: { url: "https://seller.example/x" } },
    }),
  });
  const res = await POST(req);
  const text = await res.text();
  const line = text.includes("data:") ? text.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : text;
  const parsed = JSON.parse(line) as { result?: { isError?: boolean; structuredContent?: { refused?: boolean } } };
  assert.equal(parsed.result?.structuredContent?.refused, true);
  assert.equal(parsed.result?.isError, true);
});

test("sellerRefusedSummary includes server reason and codes within 300 characters", () => {
  const summary = sellerRefusedSummary({
    reason: "Live 402 has no Base USDC accept at the verified price.",
    codes: ["no_base_accept"],
  });
  assert.match(summary, /Live 402 has no Base USDC accept/);
  assert.match(summary, /no_base_accept/);
  assert.ok(summary.length <= 300);
  const long = sellerRefusedSummary({ reason: "x".repeat(400), codes: ["a"] });
  assert.ok(long.length <= 300);
});

test("callPublicApprovalMcp treats structured refused without isError as refusal", async () => {
  const answer = (structuredContent: Record<string, unknown>) =>
    (async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      const msg = JSON.parse(String(init.body)) as { id?: number; method: string };
      if (msg.id === undefined) return new Response(null, { status: 202 });
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1.0.0" } }
          : { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
  const ask = (body: Record<string, unknown>) =>
    callPublicApprovalMcp(
      { url: "https://api.example.org/x", method: "GET", network: "eip155:8453", max_amount_usd: 1 },
      { mcpUrl: "https://mcp.example.org/mcp", fetch: answer(body), nowMs: Date.now() },
    );
  assert.deepEqual(await ask({ refused: true, reason: "test no isError", codes: ["no_base_accept"] }), { kind: "refused", reason: "test no isError", codes: ["no_base_accept"] });
  assert.equal((await ask({ approval_id: "a" })).kind, "ok");
});

test("a refusal reason made only of control characters falls back to the fixed sentence", () => {
  assert.equal(sellerRefusedSummary({ reason: "\u0000\u0001", codes: [] }), "The approval server refused this payment request.");
});

test("v1 body with fewer accepts than v2 header yields payable Base accepts", () => {
  const header = challenge([accept({ amount: "20000" })]);
  const bodyText = JSON.stringify({
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: "base",
        maxAmountRequired: "20000",
        resource: SELLER,
        asset: BASE_USDC,
        payTo: PAY,
        maxTimeoutSeconds: 300,
      },
    ],
  });
  const payable = challengeAcceptsForPay(payInput(bodyText, { headers: headerOf(header), requestedUrl: SELLER }));
  assert.equal(payable.length, 1);
  assert.equal(parseChallengeText(bodyText)?.versionOk, true);
});