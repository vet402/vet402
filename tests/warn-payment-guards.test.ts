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
  assert.ok((await run({ recommendation: null, reason_codes: ["evidence_unavailable"], accepts: [] })) === undefined);
  expect("before_pay_hook", "unreadable", "continue");
});

test("pay() refuses on WARN, BLOCK, unlisted and unreadable (pay_or_refuse row)", async () => {
  const verdict = (recommendation: string) => ({
    recommendation,
    reason_codes: [],
    facts: { l0: { status: "pass" }, l1: { n_delivered: 1 }, l2: { status: "conform" } },
    verified_terms: {
      pay_to: PAY,
      network: "eip155:8453",
      asset: "0x833589fcd6edb6e08f4c7c32d4e71b98f18502",
      amount: "1000",
      scheme: "exact",
    },
  });
  const tryPay = async (decisionFn: () => Response | Promise<Response>) => {
    let signatures = 0;
    const fetchImpl = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/resources/") && url.includes("/decision")) return decisionFn();
      if (url.includes("/resolve")) return Response.json({ resource: { resource_id: RID } });
      signatures++;
      throw new Error(`unexpected ${url}`);
    };
    return pay(URL, undefined, { account, fetch: fetchImpl as unknown as typeof fetch, maxUsd: 1 });
  };
  for (const [kind, fn] of [
    ["warn", () => Response.json(verdict("WARN"))],
    ["block", () => Response.json(verdict("BLOCK"))],
    ["unlisted", () => Response.json({ error: "not_found" }, { status: 404 })],
    ["unreadable", () => new Response("x", { status: 500 })],
  ] as const) {
    const r = await tryPay(fn);
    assert.equal(r.status, "refused", kind);
    expect("pay_or_refuse", kind, "stop");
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
  expect("middleware_allow_only", "unlisted", "stop");

  const fetchDown = async () => {
    throw new Error("down");
  };
  assert.equal((await createTrustGate({ ...cfg, fetch: fetchDown as never }).evaluate(PAY)).action, "block");
  expect("middleware_allow_only", "unreadable", "stop");
});