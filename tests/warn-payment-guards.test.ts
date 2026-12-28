// WARN payment-guard table: run real SDK and middleware functions against fake vet402 answers.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import {
  WARN_PAYMENT_GUARD_TABLE,
  VERDICT_WARN_PAYMENT_GUARDS_SENTENCE,
  paymentGuardTableRows,
  type PaymentGuardAction,
  type PaymentGuardRowId,
  type Vet402AnswerKind,
} from "@/lib/decision/warn-payment-guards";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";
import { keylessDailyCheckPageSharedPoolNote } from "@/lib/keyless-daily/limit-body";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT } from "@/lib/keyless-daily/config";
import { vet402BeforePay } from "../packages/sdk/dist/before-pay.js";
import { vet402BeforePaymentHook, vet402OnPaymentRequested } from "../packages/sdk/dist/before-payment.js";
import { pay } from "../packages/sdk/dist/pay.js";
import { payOrRefuse, SOLANA_MAINNET, SOLANA_USDC } from "../packages/sdk/dist/pay-or-refuse.js";
import { safePay } from "../packages/sdk/dist/safe-pay.js";
import { createTrustGate, VouchGateError } from "../packages/middleware/dist/index.js";

const read = (rel: string) => readFileSync(join(import.meta.dirname, "..", rel), "utf8");

const API = "https://api.vet402.test/api/v1";
const RID = "c".repeat(64);
const URL = "https://seller.test/paid";
const PAY = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const SOL_PAYEE = "7EqQdEUS5jgwHnoX3wqn1M6NpFQXPfYj2hYq1b8K1YvU";
const SOL_RESOURCE = "https://sol-seller.test/item";
const account = privateKeyToAccount(
  "0x0000000000000000000000000000000000000000000000000000000000000001",
);
const signAccount = {
  address: "0xDB62BD202914609830fA656F87996b91be3Aa673",
  signTypedData: async () => `0x${"ab".repeat(65)}`,
};

const VET402_ANSWER_KINDS: readonly Vet402AnswerKind[] = [
  "allow",
  "warn",
  "block",
  "unlisted_base",
  "unlisted_solana",
  "unreadable",
  "terms_mismatch",
];

const observedGuardCells = new Set<string>();

function expect(row: PaymentGuardRowId, kind: Vet402AnswerKind, action: PaymentGuardAction) {
  observedGuardCells.add(`${row}:${kind}`);
  assert.equal(WARN_PAYMENT_GUARD_TABLE[row][kind], action, `${row} ${kind}`);
}

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_CHALLENGE_ACCEPT = {
  scheme: "exact" as const,
  network: "eip155:8453",
  asset: USDC_BASE,
  amount: "1000",
  payTo: PAY,
  maxTimeoutSeconds: 60,
  extra: { name: "USD Coin", version: "2" },
};
const b64Header = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

function payerVerdict(recommendation: string, extra: Record<string, unknown> = {}) {
  return {
    recommendation,
    reason_codes: [],
    evidence: [],
    degraded: false,
    scoredAt: new Date().toISOString(),
    cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
    facts: { l0: { status: "pass" }, l1: { n_delivered: 1 }, l2: { status: "conform" } },
    verified_terms: {
      pay_to: PAY,
      network: "eip155:8453",
      asset: USDC_BASE,
      amount: "1000",
      scheme: "exact",
    },
    ...extra,
  };
}

function makeBaseEvmPayFetch(opts: {
  decisionFn: () => Response;
  offers?: () => unknown[];
  resolveUnlisted?: boolean;
  scoreRecommendation?: "ALLOW" | "BLOCK" | "WARN";
}) {
  const challenge = {
    x402Version: 2,
    resource: { url: URL },
    accepts: [PAY_CHALLENGE_ACCEPT],
  };
  return async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const req = new Request(input, init);
    if (req.url.includes("/decision")) return opts.decisionFn();
    if (req.url.includes("/resolve")) {
      if (opts.resolveUnlisted) {
        return Response.json({
          query: { kind: "url", value: URL },
          endpoints: [],
          not_found: { reason: "not_in_catalog" },
          disclaimer: "test",
        });
      }
      return Response.json({ resource: { resource_id: RID } });
    }
    if (req.url.includes("/payees/") && req.url.includes("/score")) {
      const recommendation = opts.scoreRecommendation ?? "ALLOW";
      return Response.json({
        address: PAY,
        recommendation,
        score: recommendation === "ALLOW" ? 80 : 10,
        degraded: false,
        signalsUnavailable: [],
        scoredAt: new Date().toISOString(),
        cacheExpiresAt: new Date(Date.now() + 300_000).toISOString(),
      });
    }
    if (!req.url.startsWith("https://seller.test/")) return Response.json({}, { status: 404 });
    const h = new Headers(init.headers);
    if (h.has("payment-signature") || h.has("x-payment")) {
      return new Response("{}", {
        status: 200,
        headers: {
          "payment-response": b64Header({
            success: true,
            transaction: `0x${"cd".repeat(32)}`,
            network: "eip155:8453",
            payer: signAccount.address,
          }),
        },
      });
    }
    const acc = opts.offers ? opts.offers() : [challenge.accepts[0]];
    const body = { ...challenge, accepts: acc };
    return new Response("{}", {
      status: 402,
      headers: { "payment-required": b64Header(body) },
    });
  };
}

async function runPayOrRefuseOnBase(fetchImpl: ReturnType<typeof makeBaseEvmPayFetch>) {
  return payOrRefuse({
    payee: PAY,
    resource: URL,
    amountUsd: 0.01,
    account: signAccount,
    fetch: fetchImpl as unknown as typeof fetch,
    network: "base",
  });
}

async function runSafePayOnBase(fetchImpl: ReturnType<typeof makeBaseEvmPayFetch>) {
  return safePay(URL, undefined, {
    account: signAccount,
    fetch: fetchImpl as unknown as typeof fetch,
    maxUsd: 1,
  });
}

function makeSolUnlistedFetch(track: string[], seller: "402" | "500") {
  return async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = String(input);
    track.push(u);
    if (u.includes("/resolve")) {
      return Response.json({
        query: { kind: "url", value: SOL_RESOURCE },
        endpoints: [],
        not_found: { reason: "not_in_catalog" },
        disclaimer: "test",
      });
    }
    if (u.includes("/decision")) {
      return Response.json({ error: "not_found", host_known: false }, { status: 404 });
    }
    if (!u.startsWith(SOL_RESOURCE)) return new Response("{}", { status: 404 });
    if (seller === "500") return new Response("busy", { status: 500 });
    const h = new Headers(init.headers);
    if (h.has("payment-signature") || h.has("x-payment")) {
      return new Response("{}", {
        status: 200,
        headers: {
          "payment-response": b64Header({
            success: true,
            transaction: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW",
            network: SOLANA_MAINNET,
          }),
        },
      });
    }
    const body = {
      x402Version: 2,
      resource: { url: SOL_RESOURCE },
      accepts: [
        {
          scheme: "exact",
          network: SOLANA_MAINNET,
          asset: SOLANA_USDC,
          amount: "10000",
          payTo: SOL_PAYEE,
          maxTimeoutSeconds: 60,
          extra: { feePayer: SOL_PAYEE },
        },
      ],
    };
    return new Response("{}", { status: 402, headers: { "payment-required": b64Header(body) } });
  };
}

function assertMatchesGuardRow(row: "safe_pay" | "pay_or_refuse", kind: Vet402AnswerKind, status: string) {
  const action = WARN_PAYMENT_GUARD_TABLE[row][kind];
  if (action === "continue") {
    assert.equal(status, "paid", `${row} ${kind}`);
  } else if (action === "stop") {
    assert.notEqual(status, "paid", `${row} ${kind}`);
  } else if (action === "stop_unless_payee_allow") {
    assert.equal(kind, "unlisted_base", row);
    assert.equal(status, "paid", `${row} ${kind} (payee ALLOW)`);
  } else if (action === "stop_no_solana_payment") {
    assert.equal(kind, "unlisted_solana", row);
    assert.equal(status, "refused", `${row} ${kind}`);
  } else {
    assert.fail(`unchecked action ${String(action)} for ${row} ${kind}`);
  }
  expect(row, kind, action);
}

test("VERDICT_DOCS.WARN ends with the guards sentence", () => {
  assert.ok(VERDICT_DOCS.WARN.endsWith(` ${VERDICT_WARN_PAYMENT_GUARDS_SENTENCE}`));
});

test("/check shared pool note is one sentence", () => {
  const note = keylessDailyCheckPageSharedPoolNote();
  assert.equal(note.split(".").filter((s) => s.trim()).length, 1);
  assert.match(note, new RegExp(`these ${KEYLESS_DAILY_MCP_LIMIT} per UTC day`));
  assert.match(note, new RegExp(`its own ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} per UTC day`));
  assert.match(note, /decision/i);
  assert.match(note, /check_x402_seller/);
  assert.match(read("src/app/check/page.tsx"), /keylessDailyCheckPageSharedPoolNote\(\)/);
});

test("safePay is a separate export from pay", () => {
  assert.notEqual(safePay, pay);
});

test("vet402BeforePay matches the before_pay row", async () => {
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
  expect("before_pay", "allow", "continue");
  await make({ recommendation: "WARN", reason_codes: [] })({ resource: URL });
  expect("before_pay", "warn", "continue");
  await assert.rejects(make({ recommendation: "BLOCK", reason_codes: [] })({ resource: URL }));
  expect("before_pay", "block", "stop");
  await make(null, true)({ resource: URL });
  expect("before_pay", "unlisted_base", "continue");
  await make(null, true)({ resource: "https://sol-seller.test/item" });
  expect("before_pay", "unlisted_solana", "continue");
  await make(null)({ resource: URL });
  expect("before_pay", "unreadable", "continue");
  await make({
    recommendation: "ALLOW",
    accepts: [{ pay_to: PAY, terms_match: false, reason_codes: ["payee_mismatch"] }],
  })({ resource: URL });
  expect("before_pay", "terms_mismatch", "continue");
});

test("vet402BeforePay with refuseWarn matches before_pay_refuse_warn", async () => {
  const fetchAllow = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${API}/resolve`)) return Response.json({ resource: { resource_id: RID } });
    if (url.startsWith(`${API}/resources/`)) return Response.json({ recommendation: "ALLOW", reason_codes: [] });
    throw new Error(url);
  };
  const fetchBlock = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${API}/resolve`)) return Response.json({ resource: { resource_id: RID } });
    if (url.startsWith(`${API}/resources/`)) return Response.json({ recommendation: "BLOCK", reason_codes: [] });
    throw new Error(url);
  };
  const fetch404 = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${API}/resolve`)) return Response.json({ resource: { resource_id: RID } });
    if (url.startsWith(`${API}/resources/`)) return Response.json({ error: "not_found" }, { status: 404 });
    throw new Error(url);
  };
  const fetchDown = async () => new Response("busy", { status: 503 });
  const fetchTerms = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${API}/resolve`)) return Response.json({ resource: { resource_id: RID } });
    if (url.startsWith(`${API}/resources/`)) {
      return Response.json({
        recommendation: "ALLOW",
        accepts: [{ pay_to: PAY, terms_match: false, reason_codes: ["payee_mismatch"] }],
      });
    }
    throw new Error(url);
  };
  const fetchWarn = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith(`${API}/resolve`)) return Response.json({ resource: { resource_id: RID } });
    if (url.startsWith(`${API}/resources/`)) return Response.json({ recommendation: "WARN", reason_codes: [] });
    throw new Error(url);
  };

  await vet402BeforePay({ apiBase: API, fetch: fetchAllow as unknown as typeof fetch, refuseWarn: true })({
    resource: URL,
  });
  expect("before_pay_refuse_warn", "allow", "continue");

  await assert.rejects(
    vet402BeforePay({ apiBase: API, fetch: fetchBlock as unknown as typeof fetch, refuseWarn: true })({
      resource: URL,
    }),
  );
  expect("before_pay_refuse_warn", "block", "stop");

  await vet402BeforePay({ apiBase: API, fetch: fetch404 as unknown as typeof fetch, refuseWarn: true })({
    resource: URL,
  });
  expect("before_pay_refuse_warn", "unlisted_base", "continue");

  await vet402BeforePay({ apiBase: API, fetch: fetch404 as unknown as typeof fetch, refuseWarn: true })({
    resource: "https://sol-seller.test/item",
  });
  expect("before_pay_refuse_warn", "unlisted_solana", "continue");

  await vet402BeforePay({ apiBase: API, fetch: fetchDown as unknown as typeof fetch, refuseWarn: true })({
    resource: URL,
  });
  expect("before_pay_refuse_warn", "unreadable", "continue");

  await vet402BeforePay({ apiBase: API, fetch: fetchTerms as unknown as typeof fetch, refuseWarn: true })({
    resource: URL,
  });
  expect("before_pay_refuse_warn", "terms_mismatch", "continue");

  await assert.rejects(
    vet402BeforePay({ apiBase: API, fetch: fetchWarn as unknown as typeof fetch, refuseWarn: true })({
      resource: URL,
    }),
    /WARN/,
  );
  expect("before_pay_refuse_warn", "warn", "stop");
});

test("vet402BeforePaymentHook matches the before_payment_hook row", async () => {
  const run = async (body: Record<string, unknown>, payTo = PAY) => {
    const fetchImpl = async () => Response.json(body);
    const h = vet402BeforePaymentHook({ apiBase: API, fetch: fetchImpl as unknown as typeof fetch });
    return h({ paymentRequired: { resource: { url: URL } }, selectedRequirements: { payTo } });
  };
  assert.equal(await run({ recommendation: "ALLOW", accepts: [] }), undefined);
  expect("before_payment_hook", "allow", "continue");
  assert.equal(await run({ recommendation: "WARN", accepts: [] }), undefined);
  expect("before_payment_hook", "warn", "continue");
  assert.ok((await run({ recommendation: "BLOCK", accepts: [] }))?.abort);
  expect("before_payment_hook", "block", "stop");
  assert.equal(await run({ not_in_catalog: true, recommendation: null, accepts: [] }, PAY), undefined);
  expect("before_payment_hook", "unlisted_base", "continue");
  assert.equal(
    await run({ not_in_catalog: true, recommendation: null, accepts: [] }, SOL_PAYEE),
    undefined,
  );
  expect("before_payment_hook", "unlisted_solana", "continue");
  assert.equal(await run({ recommendation: null, reason_codes: ["evidence_unavailable"], accepts: [] }), undefined);
  for (const down of [async () => new Response("busy", { status: 503 }), async () => { throw new Error("down"); }]) {
    const h = vet402BeforePaymentHook({ apiBase: API, fetch: down as unknown as typeof fetch });
    assert.equal(await h({ paymentRequired: { resource: { url: URL } } }), undefined);
  }
  expect("before_payment_hook", "unreadable", "continue");
  assert.ok(
    (await run({
      recommendation: "ALLOW",
      accepts: [{ pay_to: PAY, terms_match: false, reason_codes: ["payee_mismatch"] }],
    }))?.abort,
  );
  expect("before_payment_hook", "terms_mismatch", "stop");
});

test("vet402BeforePaymentHook ignores refuseWarn, so it stays on the before_payment_hook row", async () => {
  const fetchWarnMatch = async () =>
    Response.json({
      recommendation: "WARN",
      accepts: [{ pay_to: PAY, terms_match: true, reason_codes: [] }],
    });
  assert.equal(
    await vet402BeforePaymentHook({
      apiBase: API,
      fetch: fetchWarnMatch as unknown as typeof fetch,
      refuseWarn: true,
    } as never)({
      paymentRequired: { resource: { url: URL } },
      selectedRequirements: { payTo: PAY },
    }),
    undefined,
  );
  expect("before_payment_hook", "warn", "continue");
});

test("vet402OnPaymentRequested follows the before_payment_hook row", async () => {
  const presign = (body: Record<string, unknown>) => {
    const fetchImpl = async () => Response.json(body);
    return vet402OnPaymentRequested({ apiBase: API, fetch: fetchImpl as unknown as typeof fetch });
  };
  assert.equal(
    await presign({ recommendation: "ALLOW", accepts: [] })({ paymentRequired: { resource: { url: URL } } }),
    true,
  );
  expect("before_payment_hook", "allow", "continue");
  const fetchBlock = async () => Response.json({ recommendation: "BLOCK", accepts: [] });
  assert.equal(
    await vet402OnPaymentRequested({ apiBase: API, fetch: fetchBlock as unknown as typeof fetch })({
      paymentRequired: { resource: { url: URL } },
    }),
    false,
  );
  expect("before_payment_hook", "block", "stop");
  const fetchDown = async () => new Response("busy", { status: 503 });
  assert.equal(
    await vet402OnPaymentRequested({ apiBase: API, fetch: fetchDown as unknown as typeof fetch })({
      paymentRequired: { resource: { url: URL } },
    }),
    true,
  );
  expect("before_payment_hook", "unreadable", "continue");
  const fetchThrow = async () => {
    throw new Error("down");
  };
  assert.equal(
    await vet402OnPaymentRequested({ apiBase: API, fetch: fetchThrow as unknown as typeof fetch })({
      paymentRequired: { resource: { url: URL } },
    }),
    true,
  );
  expect("before_payment_hook", "unreadable", "continue");
  assert.equal(
    await presign({ not_in_catalog: true, recommendation: null, accepts: [] })({
      paymentRequired: { resource: { url: URL } },
    }),
    true,
  );
  expect("before_payment_hook", "unlisted_base", "continue");
  assert.equal(
    await presign({ not_in_catalog: true, recommendation: null, accepts: [] })({
      paymentRequired: { resource: { url: "https://sol-seller.test/item" } },
    }),
    true,
  );
  expect("before_payment_hook", "unlisted_solana", "continue");
  assert.equal(
    await presign({ recommendation: "WARN", accepts: [{ pay_to: PAY, terms_match: true, reason_codes: [] }] })({
      paymentRequired: { resource: { url: URL } },
    }),
    true,
  );
  expect("before_payment_hook", "warn", "continue");
  assert.equal(
    await presign({
      recommendation: "ALLOW",
      accepts: [{ pay_to: PAY, terms_match: false, reason_codes: ["payee_mismatch"] }],
    })({ paymentRequired: { resource: { url: URL } } }),
    false,
  );
  expect("before_payment_hook", "terms_mismatch", "stop");
});

test("vet402OnPaymentRequested ignores refuseWarn, so it stays on the before_payment_hook row", async () => {
  const fetchWarnMatch = async () =>
    Response.json({
      recommendation: "WARN",
      accepts: [{ pay_to: PAY, terms_match: true, reason_codes: [] }],
    });
  assert.equal(
    await vet402OnPaymentRequested({
      apiBase: API,
      fetch: fetchWarnMatch as unknown as typeof fetch,
      refuseWarn: true,
    } as never)({
      paymentRequired: { resource: { url: URL } },
    }),
    true,
  );
  expect("before_payment_hook", "warn", "continue");
});

test("pay() refuses WARN and BLOCK on Base (separate from the pay_or_refuse table row)", async () => {
  let paidRequests = 0;
  const run = async (
    decisionFn: () => Response,
    offers?: () => unknown[],
    opts: { allowUnknown?: boolean; resolveUnlisted?: boolean } = {},
  ) => {
    paidRequests = 0;
    const fetchImpl = makeBaseEvmPayFetch({
      decisionFn,
      offers,
      resolveUnlisted: opts.resolveUnlisted,
    });
    const wrapped = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.headers.has("payment-signature") || req.headers.has("x-payment")) paidRequests++;
      return fetchImpl(input, init ?? {});
    };
    const payer = opts.allowUnknown ? signAccount : account;
    const r = await pay(URL, undefined, {
      account: payer,
      fetch: wrapped as unknown as typeof fetch,
      maxUsd: 1,
      ...(opts.allowUnknown ? { allowUnknown: true } : {}),
    });
    return { status: r.status, reasons: r.reasonCodes ?? [], paidRequests };
  };
  const cases = {
    allow: { answer: () => Response.json(payerVerdict("ALLOW")), reason: null as string | null },
    warn: { answer: () => Response.json(payerVerdict("WARN")), reason: "payee_recommendation_not_allow" },
    block: { answer: () => Response.json(payerVerdict("BLOCK")), reason: "payee_recommendation_block" },
    unreadable: { answer: () => new Response("x", { status: 500 }), reason: "evidence_unavailable" },
  };
  for (const [kind, c] of Object.entries(cases)) {
    const r = await run(c.answer);
    if (c.reason === null) {
      assert.equal(r.paidRequests, 1, kind);
      assert.notEqual(r.status, "refused", kind);
    } else {
      assert.equal(r.status, "refused", kind);
      assert.ok(r.reasons.includes(c.reason), `${kind}: ${r.reasons.join(",")}`);
    }
  }
  const unlisted = await run(
    () => Response.json({ error: "not_found", host_known: false }, { status: 404 }),
    undefined,
    { resolveUnlisted: true },
  );
  assert.equal(unlisted.paidRequests, 0);
  assert.equal(unlisted.status, "refused");

  const payeeAllow = await run(
    () => Response.json({ error: "not_found", host_known: false }, { status: 404 }),
    undefined,
    { resolveUnlisted: true, allowUnknown: true },
  );
  assert.ok(payeeAllow.paidRequests > 0);

  const terms = await run(() => Response.json(payerVerdict("ALLOW")), () => [
    { ...PAY_CHALLENGE_ACCEPT, payTo: OTHER },
  ]);
  assert.equal(terms.status, "refused");
});

test("safePay and payOrRefuse fill the safe_pay and pay_or_refuse rows", async () => {
  const allowFetch = makeBaseEvmPayFetch({ decisionFn: () => Response.json(payerVerdict("ALLOW")) });
  const allowPor = await runPayOrRefuseOnBase(allowFetch);
  const allowSafe = await runSafePayOnBase(allowFetch);
  assert.equal(allowPor.status, "paid");
  assert.equal(allowSafe.status, "paid");
  assertMatchesGuardRow("pay_or_refuse", "allow", allowPor.status);
  assertMatchesGuardRow("safe_pay", "allow", allowSafe.status);

  const warnFetch = makeBaseEvmPayFetch({ decisionFn: () => Response.json(payerVerdict("WARN")) });
  const warnPor = await runPayOrRefuseOnBase(warnFetch);
  const warnSafe = await runSafePayOnBase(warnFetch);
  assert.equal(warnPor.status, "refused");
  assert.equal(warnSafe.status, "refused");
  assertMatchesGuardRow("pay_or_refuse", "warn", warnPor.status);
  assertMatchesGuardRow("safe_pay", "warn", warnSafe.status);

  const blockFetch = makeBaseEvmPayFetch({ decisionFn: () => Response.json(payerVerdict("BLOCK")) });
  const blockPor = await runPayOrRefuseOnBase(blockFetch);
  const blockSafe = await runSafePayOnBase(blockFetch);
  assert.equal(blockPor.status, "refused");
  assert.equal(blockSafe.status, "refused");
  assertMatchesGuardRow("pay_or_refuse", "block", blockPor.status);
  assertMatchesGuardRow("safe_pay", "block", blockSafe.status);

  const unreadableFetch = makeBaseEvmPayFetch({ decisionFn: () => new Response("x", { status: 500 }) });
  const unreadablePor = await runPayOrRefuseOnBase(unreadableFetch);
  const unreadableSafe = await runSafePayOnBase(unreadableFetch);
  assertMatchesGuardRow("pay_or_refuse", "unreadable", unreadablePor.status);
  assertMatchesGuardRow("safe_pay", "unreadable", unreadableSafe.status);

  const termsFetch = makeBaseEvmPayFetch({
    decisionFn: () => Response.json(payerVerdict("ALLOW")),
    offers: () => [{ ...PAY_CHALLENGE_ACCEPT, payTo: OTHER }],
  });
  const termsPor = await runPayOrRefuseOnBase(termsFetch);
  const termsSafe = await runSafePayOnBase(termsFetch);
  assert.equal(termsPor.status, "refused");
  assert.equal(termsSafe.status, "refused");
  assertMatchesGuardRow("pay_or_refuse", "terms_mismatch", termsPor.status);
  assertMatchesGuardRow("safe_pay", "terms_mismatch", termsSafe.status);

  const unlistedDecision = () =>
    Response.json({ error: "not_found", host_known: false }, { status: 404 });
  const allowScoreFetch = makeBaseEvmPayFetch({
    decisionFn: unlistedDecision,
    resolveUnlisted: true,
    scoreRecommendation: "ALLOW",
  });
  const blockScoreFetch = makeBaseEvmPayFetch({
    decisionFn: unlistedDecision,
    resolveUnlisted: true,
    scoreRecommendation: "BLOCK",
  });
  const warnScoreFetch = makeBaseEvmPayFetch({
    decisionFn: unlistedDecision,
    resolveUnlisted: true,
    scoreRecommendation: "WARN",
  });
  const warnBasePor = await runPayOrRefuseOnBase(warnScoreFetch);
  const warnBaseSafe = await runSafePayOnBase(warnScoreFetch);
  assert.equal(warnBasePor.status, "refused");
  assert.equal(warnBaseSafe.status, "refused");
  const allowBasePor = await runPayOrRefuseOnBase(allowScoreFetch);
  const blockBasePor = await runPayOrRefuseOnBase(blockScoreFetch);
  const allowBaseSafe = await runSafePayOnBase(allowScoreFetch);
  const blockBaseSafe = await runSafePayOnBase(blockScoreFetch);
  assert.equal(blockBasePor.status, "refused");
  assert.equal(blockBaseSafe.status, "refused");
  assert.equal(
    paymentGuardTableRows().find((r) => r.id === "pay_or_refuse")!.unlistedBase,
    "Stops (on Base, continues when the payee scores ALLOW)",
  );
  assertMatchesGuardRow("pay_or_refuse", "unlisted_base", allowBasePor.status);
  assertMatchesGuardRow("safe_pay", "unlisted_base", allowBaseSafe.status);

  const solFetched: string[] = [];
  const solSafeFetched: string[] = [];
  const svm = {
    account: {
      address: SOL_PAYEE,
      signTransaction: async (tx: { serialize: () => Uint8Array }) => tx,
    },
    rpcUrl: "https://rpc.test/",
  };
  const solPor = await payOrRefuse({
    payee: SOL_PAYEE,
    resource: SOL_RESOURCE,
    amountUsd: 0.01,
    svm: svm as never,
    fetch: makeSolUnlistedFetch(solFetched, "402") as unknown as typeof fetch,
    policy: { evidence: { source: "vet402" } },
  });
  assert.equal(solPor.status, "refused");
  assert.ok(solFetched.some((u) => u.includes("/decision")));

  // safePay has no Solana signer option: SafePayOptions takes an EVM account only.
  const solSafe = await safePay(SOL_RESOURCE, undefined, {
    account: signAccount,
    apiUrl: API,
    fetch: makeSolUnlistedFetch(solSafeFetched, "402") as unknown as typeof fetch,
    maxUsd: 1,
  });
  assert.equal(solSafe.status, "refused");
  assert.deepEqual(solSafe.reasonCodes, ["no_eligible_accept"]);
  assert.ok(solSafeFetched.some((u) => u.startsWith("https://sol-seller.test/")));
  assert.equal(
    paymentGuardTableRows().find((r) => r.id === "safe_pay")!.unlistedSolana,
    "Stops (safePay does not pay on Solana)",
  );
  assertMatchesGuardRow("pay_or_refuse", "unlisted_solana", solPor.status);
  expect("safe_pay", "unlisted_solana", "stop_no_solana_payment");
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
  expect("middleware_allow_only", "unlisted_base", "stop");

  await assert.rejects(
    () => createTrustGate({ ...cfg, fetch: fetch404 as never }).evaluate(SOL_PAYEE),
    VouchGateError,
  );
  expect("middleware_allow_only", "unlisted_solana", "stop");

  const fetchDown = async () => {
    throw new Error("down");
  };
  assert.equal((await createTrustGate({ ...cfg, fetch: fetchDown as never }).evaluate(PAY)).action, "block");
  expect("middleware_allow_only", "unreadable", "stop");

  const fetchTerms = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      recommendation: "ALLOW",
      facts: {},
      degraded: false,
      signalsUnavailable: [],
      accepts: [{ pay_to: PAY, terms_match: false, reason_codes: ["payee_mismatch"] }],
      ...fresh(),
    }),
  });
  const observed = (await createTrustGate({ ...cfg, fetch: fetchTerms as never }).evaluate(PAY)).action;
  expect("middleware_allow_only", "terms_mismatch", observed === "block" ? "stop" : "continue");
});

test("how-verdicts-work table scrolls at 360px", () => {
  assert.match(read("src/app/how-verdicts-work/page.tsx"), /TableScroll/);
});

after(() => {
  const rows = Object.keys(WARN_PAYMENT_GUARD_TABLE) as PaymentGuardRowId[];
  for (const row of rows) {
    for (const kind of VET402_ANSWER_KINDS) {
      assert.ok(observedGuardCells.has(`${row}:${kind}`), `missing table observation: ${row} ${kind}`);
    }
  }
});