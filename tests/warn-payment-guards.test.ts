// WARN payment-guard table: run real SDK and middleware functions against fake vet402 answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import {
  WARN_PAYMENT_GUARD_TABLE,
  VERDICT_WARN_PAYMENT_GUARDS_SENTENCE,
  type PaymentGuardAction,
  type Vet402AnswerKind,
} from "@/lib/decision/warn-payment-guards";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";
import { vet402BeforePay } from "../packages/sdk/dist/before-pay.js";
import { vet402BeforePaymentHook } from "../packages/sdk/src/before-payment";
import { pay } from "../packages/sdk/dist/pay.js";
import { createTrustGate } from "../packages/middleware/dist/index.js";

const API = "https://api.vet402.test/api/v1";
const RID = "c".repeat(64);
const URL = "https://seller.test/paid";
const PAY = "0x2222222222222222222222222222222222222222";
const account = privateKeyToAccount(
  "0x0000000000000000000000000000000000000000000000000000000000000001",
);

type RowId = keyof typeof WARN_PAYMENT_GUARD_TABLE;

function expect(row: RowId, kind: Vet402AnswerKind, action: PaymentGuardAction) {
  assert.equal(WARN_PAYMENT_GUARD_TABLE[row][kind], action, `${row} ${kind}`);
}

test("VERDICT_DOCS.WARN ends with the guards sentence", () => {
  assert.ok(VERDICT_DOCS.WARN.endsWith(` ${VERDICT_WARN_PAYMENT_GUARDS_SENTENCE}`));
});

test("vet402BeforePay matches the before_pay_hook row", async () => {
  const make = (decision: Record<string, unknown> | null, resolveNull = false) => {
    const fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(`${API}/resolve`)) {
        return Response.json(resolveNull ? { resource: null } : { resource: { resource_id: RID } });
      }
      if (url.startsWith(`${API}/resources/`)) {
        if (decision === null) return new Response("busy", { status: 503 });
        return Response.json(decision);
      }
      throw new Error(url);
    };
    return vet402BeforePay({ apiBase: API, fetch: fetch as unknown as typeof fetch });
  };
  await make({ recommendation: "ALLOW", reason_codes: [] })({ resource: URL });
  expect("before_pay_hook", "allow", "continue");
  await make({ recommendation: "WARN", reason_codes: [] })({ resource: URL });
  expect("before_pay_hook", "warn", "continue");
  await assert.rejects(make({ recommendation: "BLOCK", reason_codes: [] })({ resource: URL }));
  expect("before_pay_hook", "block", "stop");
  await make(null, true)({ resource: URL });
  expect("before_pay_hook", "unlisted", "continue");
  await make(null)({ resource: URL });
  expect("before_pay_hook", "unreadable", "continue");
});

test("vet402BeforePaymentHook matches the before_pay_hook row", async () => {
  const run = async (body: Record<string, unknown>) => {
    const fetchImpl = async () => Response.json(body);
    const h = vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl as unknown as typeof fetch });
    return h({ paymentRequired: { resource: { url: URL } } });
  };
  assert.equal(await run({ recommendation: "ALLOW", accepts: [] }), undefined);
  expect("before_pay_hook", "allow", "continue");
  assert.equal(await run({ recommendation: "WARN", accepts: [] }), undefined);
  expect("before_pay_hook", "warn", "continue");
  assert.ok((await run({ recommendation: "BLOCK", accepts: [] }))?.abort);
  expect("before_pay_hook", "block", "stop");
  assert.equal(await run({ not_in_catalog: true, recommendation: null, accepts: [] }), undefined);
  expect("before_pay_hook", "unlisted", "continue");
  assert.equal(await run({ recommendation: null, reason_codes: ["evidence_unavailable"], accepts: [] }), undefined);
  for (const down of [async () => new Response("busy", { status: 503 }), async () => { throw new Error("down"); }]) {
    const h = vet402BeforePaymentHook({ apiBase: API, fetch: down as unknown as typeof fetch });
    assert.equal(await h({ paymentRequired: { resource: { url: URL } } }), undefined);
  }
  expect("before_pay_hook", "unreadable", "continue");
});

test("pay() goes on to pay on ALLOW and stops unpaid on every other answer (pay_or_refuse row)", async () => {
  const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const challenge = {
    x402Version: 2,
    resource: { url: URL },
    accepts: [{ scheme: "exact", network: "eip155:8453", asset: USDC, amount: "1000", payTo: PAY, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } }],
  };
  const verdict = (recommendation: string) => ({
    recommendation,
    reason_codes: [],
    evidence: [],
    degraded: false,
    scoredAt: new Date().toISOString(),
    cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
    facts: { l0: { status: "pass" }, l1: { n_delivered: 1 }, l2: { status: "conform" } },
    verified_terms: { pay_to: PAY, network: "eip155:8453", asset: USDC, amount: "1000", scheme: "exact" },
  });
  // A seller that works: the same 402 every time, so only vet402's answer can stop the payment.
  const run = async (decisionFn: () => Response) => {
    let paidRequests = 0;
    const fetchImpl = async (input: RequestInfo | globalThis.URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.url.includes("/decision")) return decisionFn();
      if (req.url.includes("/resolve")) return Response.json({ resource: { resource_id: RID } });
      if (!req.url.startsWith("https://seller.test/")) return Response.json({}, { status: 404 });
      if (req.headers.has("payment-signature") || req.headers.has("x-payment")) {
        paidRequests++;
        return Response.json({ ok: true });
      }
      return new Response(JSON.stringify(challenge), {
        status: 402,
        headers: { "payment-required": Buffer.from(JSON.stringify(challenge)).toString("base64") },
      });
    };
    const r = await pay(URL, undefined, { account, fetch: fetchImpl as unknown as typeof fetch, maxUsd: 1 });
    return { status: r.status, reasons: r.reasonCodes ?? [], paidRequests };
  };
  const cases: Record<Vet402AnswerKind, { answer: () => Response; reason: string | null }> = {
    allow: { answer: () => Response.json(verdict("ALLOW")), reason: null },
    warn: { answer: () => Response.json(verdict("WARN")), reason: "payee_recommendation_not_allow" },
    block: { answer: () => Response.json(verdict("BLOCK")), reason: "payee_recommendation_block" },
    unlisted: { answer: () => Response.json({ error: "not_found" }, { status: 404 }), reason: "evidence_unavailable" },
    unreadable: { answer: () => new Response("x", { status: 500 }), reason: "evidence_unavailable" },
  };
  for (const [kind, c] of Object.entries(cases) as [Vet402AnswerKind, (typeof cases)[Vet402AnswerKind]][]) {
    const r = await run(c.answer);
    expect("pay_or_refuse", kind, r.paidRequests > 0 ? "continue" : "stop");
    if (c.reason === null) {
      assert.equal(r.paidRequests, 1, kind);
      assert.notEqual(r.status, "refused", kind);
    } else {
      assert.equal(r.status, "refused", kind);
      assert.ok(r.reasons.includes(c.reason), `${kind}: ${r.reasons.join(",")}`);
    }
  }
});

test("middleware allow-only matches the middleware_allow_only row", async () => {
  const RID64 = "d".repeat(64);
  const cfg = { apiUrl: API, apiKey: "vk_test", decisionSource: "decision" as const, resourceId: RID64 };
  const fresh = () => ({
    scoredAt: new Date().toISOString(),
    cacheExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const allowBody = { recommendation: "ALLOW", facts: {}, degraded: false, signalsUnavailable: [], ...fresh() };
  const fetchAllow = async () => ({ ok: true, status: 200, json: async () => allowBody });
  assert.equal((await createTrustGate({ ...cfg, fetch: fetchAllow as never }).evaluate(PAY)).action, "allow");
  expect("middleware_allow_only", "allow", "continue");

  for (const rec of ["WARN", "BLOCK"] as const) {
    const fetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ recommendation: rec, facts: {}, degraded: false, signalsUnavailable: [], ...fresh() }),
    });
    assert.equal((await createTrustGate({ ...cfg, fetch: fetchFn as never }).evaluate(PAY)).action, "block", rec);
    expect("middleware_allow_only", rec.toLowerCase() as Vet402AnswerKind, "stop");
  }

  const fetchNoFacts = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ recommendation: "ALLOW", ...fresh() }),
  });
  assert.equal((await createTrustGate({ ...cfg, fetch: fetchNoFacts as never }).evaluate(PAY)).action, "block");
  const fetch404 = async () => ({ ok: false, status: 404, json: async () => ({ error: "not_found" }) });
  assert.equal((await createTrustGate({ ...cfg, fetch: fetch404 as never }).evaluate(PAY)).action, "block");
  expect("middleware_allow_only", "unlisted", "stop");

  const fetchDown = async () => {
    throw new Error("down");
  };
  assert.equal((await createTrustGate({ ...cfg, fetch: fetchDown as never }).evaluate(PAY)).action, "block");
  expect("middleware_allow_only", "unreadable", "stop");
});