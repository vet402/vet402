// SAFE_PAY C3: the paid priority re-measure. Opened 2026-12-07 (owner: 5 USDC, Base USDC, the paid/check receiver).
// The intake is an x402 paid route: no payment answers 402 with the terms, a wrong amount, network or receiver is
// refused, a good payment stores one request, and the same transaction cannot buy a second one. The hourly cron runs
// L0 on the first pass and L1 on the next, inside 1 hour and 24 hours.
// No network, no money: the facilitator, probe and batch are fakes, the payer is a test key.
//
// Run: env -u DATABASE_URL npx tsx --test tests/priority-retest.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { privateKeyToAccount } from "viem/accounts";
import {
  newPriorityRetestRequest,
  planPriorityRetest,
  PRIORITY_RETEST_L0_WITHIN_MS,
  PRIORITY_RETEST_L1_WITHIN_MS,
  PRIORITY_RETEST_PRICED,
  PRIORITY_RETEST_PRICE_UNITS,
  PRIORITY_RETEST_ROUTE,
  priorityRetestPriceAtomic,
  runPriorityRetest,
  type PriorityRetestRow,
} from "@/lib/observatory/priority-retest";
import { handlePriorityRetest, type PriorityRetestIntakeDeps } from "@/lib/observatory/priority-retest-intake";
import { USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";

const PAY_TO = "0x00000000000000000000000000000000000000aa";
const T0 = new Date("2026-12-06T00:00:00Z");

test("C3-1 open: PRIORITY_RETEST_PRICED is true and the price is one constant, 5 USDC in 6 decimals", () => {
  assert.equal(PRIORITY_RETEST_PRICED, true);
  assert.equal(PRIORITY_RETEST_PRICE_UNITS, 5_000_000);
  assert.equal(priorityRetestPriceAtomic(), "5000000");
  assert.equal(PRIORITY_RETEST_ROUTE, "paid:priority-retest");
  const src = readFileSync("src/lib/observatory/priority-retest.ts", "utf8");
  assert.match(src, /^export const PRIORITY_RETEST_PRICED = true;$/m, "the one line that opens it");
});

test("C3-2 a request is due for L0 within 1 hour and L1 within 24 hours", () => {
  const r = newPriorityRetestRequest({ url: "https://seller.example/v1/q", payTo: PAY_TO }, T0, "id-1");
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.row.l0DueAt.getTime() - T0.getTime(), PRIORITY_RETEST_L0_WITHIN_MS);
  assert.equal(r.row.l1DueAt.getTime() - T0.getTime(), PRIORITY_RETEST_L1_WITHIN_MS);
  assert.equal(PRIORITY_RETEST_L0_WITHIN_MS, 3_600_000);
  assert.equal(PRIORITY_RETEST_L1_WITHIN_MS, 86_400_000);
  for (const [input, err] of [
    [{ url: "http://seller.example/x", payTo: PAY_TO }, "invalid_url"],
    [{ url: "https://seller.example/x", method: "PUT", payTo: PAY_TO }, "invalid_method"],
    [{ url: "https://seller.example/x", network: "solana:main", payTo: PAY_TO }, "unsupported_network"],
    [{ url: "https://seller.example/x", payTo: "nope" }, "invalid_pay_to"],
  ] as const) {
    const bad = newPriorityRetestRequest(input, T0, "x");
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error, err);
  }
});

test("C3-3 the plan: L0 first, then L1, and late flags after each due time", () => {
  const r = newPriorityRetestRequest({ url: "https://seller.example/v1/q", payTo: PAY_TO }, T0, "id-2");
  assert.ok(r.ok);
  if (!r.ok) return;
  const row = r.row;
  assert.deepEqual(planPriorityRetest(row, T0), { l0: true, l1: false, l0Late: false, l1Late: false });
  assert.equal(planPriorityRetest(row, new Date(T0.getTime() + PRIORITY_RETEST_L0_WITHIN_MS + 1)).l0Late, true);
  const afterL0: PriorityRetestRow = { ...row, l0DoneAt: T0, status: "l0_done" };
  assert.deepEqual(planPriorityRetest(afterL0, T0), { l0: false, l1: true, l0Late: false, l1Late: false });
  assert.equal(planPriorityRetest(afterL0, new Date(T0.getTime() + PRIORITY_RETEST_L1_WITHIN_MS + 1)).l1Late, true);
  assert.deepEqual(planPriorityRetest({ ...afterL0, l1DoneAt: T0, status: "done" }, T0), { l0: false, l1: false, l0Late: false, l1Late: false });
});

test("C3-4 a closed run (priced false) touches nothing", async () => {
  let touched = 0;
  const out = await runPriorityRetest({ priced: false, db: { execute: async () => { touched++; return []; } } });
  assert.deepEqual(out, { skipped: "not_priced" });
  assert.equal(touched, 0);
});

function sqlText(q: unknown): string {
  const chunks = (q as { queryChunks: unknown[] }).queryChunks;
  return chunks.map((c) => (typeof c === "object" && c && "value" in c ? (c as { value: string[] }).value.join("") : "?")).join("");
}

test("C3-5 opened run: no table is skipped, and one request gets L0 then L1 on the next run", async () => {
  const noTable = await runPriorityRetest({ priced: true, db: { execute: async () => { throw Object.assign(new Error("x"), { code: "42P01" }); } } });
  assert.deepEqual(noTable, { skipped: "no_table" });

  const state = { l0: null as string | null, l1: null as string | null, status: "pending", bought: false };
  const db = {
    execute: async (q: unknown) => {
      const text = sqlText(q);
      // 2026-12-09: the run first closes stale reservations (none here).
      if (text.includes("SET status = 'refused'") && text.includes("payment_ref LIKE")) return [];
      if (text.includes("FROM priority_retest_requests")) {
        if (state.status === "done") return [];
        return [{ id: "r1", url: "https://seller.example/v1/q", method: "GET", host: "seller.example", network: "eip155:8453", pay_to: PAY_TO,
          requested_at: T0.toISOString(), l0_due_at: new Date(T0.getTime() + 3_600_000).toISOString(), l1_due_at: new Date(T0.getTime() + 86_400_000).toISOString(),
          l0_done_at: state.l0, l1_done_at: state.l1, status: state.status }];
      }
      if (text.includes("FROM x402_l1_purchases")) return state.bought ? [{ id: "00000000-0000-4000-8000-0000000000a1", attempted_at: new Date(T0.getTime() + 60_000).toISOString() }] : [];
      if (text.includes("SET l0_done_at")) { state.l0 = T0.toISOString(); state.status = "l0_done"; return []; }
      if (text.includes("SET l1_done_at")) { state.l1 = T0.toISOString(); state.status = "done"; return []; }
      throw new Error(`unexpected: ${text}`);
    },
  };
  const probes: string[] = [];
  const batches: unknown[] = [];
  const deps = {
    priced: true, db, now: () => new Date(T0.getTime() + 60_000),
    probe: async (t: { resourceUrl: string }) => { probes.push(t.resourceUrl); return {} as never; },
    resolveEndpointId: async () => "ep-1",
    runBatch: async (o: unknown) => { batches.push(o); state.bought = true; return {} as never; },
  };
  const first = await runPriorityRetest(deps);
  assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
  const second = await runPriorityRetest(deps);
  assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l1Ran: 1, l1Bought: 1, refused: 0, expired: 0, refundNeeded: [], late: [] });
  assert.deepEqual(probes, ["https://seller.example/v1/q"]);
  assert.equal(batches.length, 1);
  assert.equal((batches[0] as { onlyEndpointId: string }).onlyEndpointId, "ep-1");
  // 2026-12-09: the request id rides along, so the runner skips the sweep window for this one request only.
  assert.equal((batches[0] as { priorityRetestRequestId?: string }).priorityRetestRequestId, "r1");
  const third = await runPriorityRetest(deps);
  assert.deepEqual(third, { skipped: null, open: 0, l0Ran: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
});

// ---------------------------------------------------------------- the paid intake

const RECEIVER = "0x1111111111111111111111111111111111111111";
const LISTING = "https://seller.example/v1/q";
const LISTING_PAY_TO = "0x2222222222222222222222222222222222222222";
const TX = `0x${"ab".repeat(32)}`;
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const ENV = ["PAID_CHECK_BASE_PAYTO", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "PROXY_HEADER_SOURCE"];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.PAID_CHECK_BASE_PAYTO = RECEIVER;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  process.env.PROXY_HEADER_SOURCE = "generic";
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** A signed EIP-3009 payment. Overrides change what the payer signed (amount, receiver) or the network it names. */
async function signedPayment(o: { amount?: string; to?: string; network?: string; nonce?: string } = {}): Promise<string> {
  const amount = o.amount ?? "5000000";
  const to = o.to ?? RECEIVER;
  const now = BigInt(Math.floor(Date.now() / 1000));
  const accepted = { ...paymentRequirements({ amount, payTo: to }), ...(o.network ? { network: o.network } : {}) };
  const auth = {
    from: payer.address,
    to: to as `0x${string}`,
    value: amount,
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: o.nonce ?? `0x${"22".repeat(32)}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: { from: auth.from, to: auth.to, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce as `0x${string}` },
  });
  const p: BasePaymentPayload = { x402Version: 2, accepted, payload: { signature, authorization: auth } };
  return Buffer.from(JSON.stringify(p)).toString("base64");
}

/**
 * In-memory stand-in for the two tables the intake writes. Since 2026-12-09 the intake reserves the request row before settle
 * (one open row per url and method, like the partial unique index), then confirms it with the payment row, or releases it.
 */
function fakeDb() {
  const overage = new Map<string, { route: string; amount: string; payer: string | null; network: string }>();
  const requests: { id: string; url: string; method: string; payment_ref: string; status: string }[] = [];
  const paramsOf = (q: unknown) =>
    (q as { queryChunks: unknown[] }).queryChunks.filter((c) => !(typeof c === "object" && c && ("value" in c || "queryChunks" in c))) as string[];
  const db = {
    execute: async (q: unknown) => {
      const text = sqlText(q);
      if (text.includes("LIMIT 0")) return [];
      if (text.includes("INSERT INTO priority_retest_requests") && text.includes("ON CONFLICT (url, method)")) {
        const [id, url, method, , , , , , , ref] = paramsOf(q);
        if (requests.some((r) => r.url === url && r.method === method && (r.status === "pending" || r.status === "l0_done"))) return [];
        requests.push({ id, url, method, payment_ref: ref, status: "pending" });
        return [{ id }];
      }
      if (text.includes("WITH held AS") && text.includes("INSERT INTO x402_overage_payments")) {
        const [id, ref, network, payerP, amount, tx, route] = paramsOf(q);
        const held = requests.find((r) => r.id === id && r.payment_ref === ref);
        if (!held) return [{ reserved: false, updated: "0" }];
        if (overage.has(tx)) return [{ reserved: true, updated: "0" }];
        overage.set(tx, { route, amount, payer: payerP, network });
        held.payment_ref = tx;
        return [{ reserved: true, updated: "1" }];
      }
      if (text.includes("DELETE FROM priority_retest_requests")) {
        const [id, ref] = paramsOf(q);
        const i = requests.findIndex((r) => r.id === id && r.payment_ref === ref && r.status === "pending");
        if (i >= 0) requests.splice(i, 1);
        return [];
      }
      if (text.includes("FROM priority_retest_requests WHERE url")) {
        return requests.filter((r) => r.status === "pending").map((r) => ({
          ...r, host: "seller.example", network: "eip155:8453", pay_to: LISTING_PAY_TO,
          requested_at: T0.toISOString(), l0_due_at: T0.toISOString(), l1_due_at: T0.toISOString(), l0_done_at: null, l1_done_at: null,
        }));
      }
      throw new Error(`unexpected: ${text}`);
    },
  };
  return { db, overage, requests };
}

let ipSeq = 0;
function post(body: unknown, payment?: string): NextRequest {
  ipSeq++;
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `198.51.100.${ipSeq}` };
  if (payment) headers["PAYMENT-SIGNATURE"] = payment;
  return new NextRequest("https://vet402.com/api/v1/sellers/priority-retest", { method: "POST", body: JSON.stringify(body), headers });
}

function intakeDeps(db: ReturnType<typeof fakeDb>["db"], extra: Partial<PriorityRetestIntakeDeps> = {}) {
  const calls = { verify: 0, settle: 0 };
  let n = 0;
  const deps: PriorityRetestIntakeDeps = {
    db,
    findListing: async (url) => (url === LISTING ? { id: "ep-1", network: "eip155:8453", payTo: LISTING_PAY_TO } : null),
    verifyPayment: async () => { calls.verify++; return { isValid: true }; },
    settlePayment: async () => { calls.settle++; return { kind: "settled", result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } }; },
    isOwnPayer: async () => false,
    now: () => T0,
    newId: () => `00000000-0000-4000-8000-00000000000${++n}`,
    // The purchase gate (settle refused before payment) runs on a real database: tests/priority-retest-intake-gate.pg.test.ts.
    purchaseGate: async () => ({ ok: true }),
    ...extra,
  };
  return { deps, calls };
}

function decode402(res: Response) {
  const header = res.headers.get("PAYMENT-REQUIRED");
  assert.ok(header, "PAYMENT-REQUIRED header");
  return JSON.parse(Buffer.from(header!, "base64").toString("utf8")) as { x402Version: number; accepts: Record<string, unknown>[]; resource: { url: string } };
}

test("C3-6 no payment: 402 with Base USDC, exact, 5000000 units, paid to the paid/check receiver", async () => {
  const { db, requests } = fakeDb();
  const { deps, calls } = intakeDeps(db);
  const res = await handlePriorityRetest(post({ url: LISTING }), deps);
  assert.equal(res.status, 402);
  const terms = decode402(res);
  assert.equal(terms.x402Version, 2);
  assert.equal(terms.accepts.length, 1, "Base only, like paid/check");
  assert.deepEqual(terms.accepts[0], {
    scheme: "exact", network: "eip155:8453", amount: "5000000", asset: USDC, payTo: RECEIVER,
    maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" },
  });
  assert.equal(terms.resource.url, "https://vet402.com/api/v1/sellers/priority-retest");
  assert.deepEqual((await res.json()).accepts, terms.accepts, "body and header agree");
  assert.equal(calls.verify + calls.settle, 0);
  assert.equal(requests.length, 0);
});

test("C3-7 refused before any payment: not in the catalog (404), bad body (400), an open request (409)", async () => {
  const { db } = fakeDb();
  const { deps, calls } = intakeDeps(db);
  const nf = await handlePriorityRetest(post({ url: "https://other.example/x" }, await signedPayment()), deps);
  assert.equal(nf.status, 404);
  assert.deepEqual(await nf.json(), { error: "not_in_catalog", charged: false, free_request: "https://vet402.com/sellers/plan" });
  assert.equal((await handlePriorityRetest(post({ nope: 1 }), deps)).status, 400);
  assert.equal((await handlePriorityRetest(post({ url: LISTING, method: "PUT" }), deps)).status, 400);
  assert.equal(calls.settle, 0);

  const ok = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(ok.status, 200);
  const again = await handlePriorityRetest(post({ url: LISTING }, await signedPayment({ nonce: `0x${"33".repeat(32)}` })), deps);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, "already_queued");
  assert.equal(calls.settle, 1, "the second request was not charged");
});

test("C3-8 refused payments: short amount, another network, another receiver, a bad signature", async () => {
  for (const [label, payment, reason] of [
    ["short amount", await signedPayment({ amount: "2000" }), "amount_is_not_the_price"],
    ["Celo", await signedPayment({ network: "eip155:42220" }), "wrong_scheme_or_network"],
    ["another receiver", await signedPayment({ to: "0x3333333333333333333333333333333333333333" }), "wrong_pay_to"],
  ] as const) {
    const { db, requests, overage } = fakeDb();
    const { deps, calls } = intakeDeps(db);
    const res = await handlePriorityRetest(post({ url: LISTING }, payment), deps);
    assert.equal(res.status, 402, label);
    const body = await res.json();
    assert.equal(body.error, reason, label);
    assert.equal(body.charged, false, label);
    assert.equal(calls.verify + calls.settle, 0, label);
    assert.equal(requests.length + overage.size, 0, label);
  }
  // A payload whose signature is not the payer's.
  const good = JSON.parse(Buffer.from(await signedPayment(), "base64").toString("utf8"));
  good.payload.authorization.from = "0x4444444444444444444444444444444444444444";
  const forged = Buffer.from(JSON.stringify(good)).toString("base64");
  const { db } = fakeDb();
  const { deps } = intakeDeps(db);
  const res = await handlePriorityRetest(post({ url: LISTING }, forged), deps);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).error, "signature_does_not_match_from");
  // The facilitator says no.
  const f = fakeDb();
  const v = intakeDeps(f.db, { verifyPayment: async () => ({ isValid: false, invalidReason: "insufficient_funds" }) });
  const denied = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), v.deps);
  assert.equal(denied.status, 402);
  assert.equal((await denied.json()).error, "insufficient_funds");
  assert.equal(v.calls.settle, 0);
});

test("C3-9 a good payment stores one request and one payment row (route paid:priority-retest)", async () => {
  const { db, requests, overage } = fakeDb();
  const { deps } = intakeDeps(db);
  const res = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Payment-Status"), "settled");
  assert.ok(res.headers.get("PAYMENT-RESPONSE"));
  const body = await res.json();
  assert.equal(body.accepted, true);
  assert.equal(body.status, "pending");
  assert.equal(body.l0_due_at, new Date(T0.getTime() + 3_600_000).toISOString());
  assert.equal(body.l1_due_at, new Date(T0.getTime() + 86_400_000).toISOString());
  assert.deepEqual(body.payment, { status: "settled", network: "eip155:8453", amount: "5000000", transaction: TX });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].payment_ref, TX);
  assert.deepEqual(overage.get(TX), { route: "paid:priority-retest", amount: "5000000", payer: payer.address, network: "eip155:8453" });
});

test("C3-10 the same transaction cannot buy a second request", async () => {
  const { db, requests } = fakeDb();
  const { deps } = intakeDeps(db);
  assert.equal((await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps)).status, 200);
  requests[0].status = "done"; // the first request has run, so already_queued does not answer first
  const second = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(second.status, 409);
  assert.deepEqual(await second.json(), { error: "payment_already_used", transaction: TX });
  assert.equal(requests.length, 1);
});

test("C3-11 the route counts settled answers in client_usage_paid_daily like paid/check, and the cron needs its secret", async () => {
  const src = readFileSync("src/app/api/v1/sellers/priority-retest/route.ts", "utf8");
  assert.match(src, /recordPaidClientUsage\(request\.headers, PRIORITY_RETEST_ROUTE, res, priorityRetestPriceAtomic\(\)\)/);
  assert.match(readFileSync("src/lib/api/client-usage-keyed.ts", "utf8"), /"paid:priority-retest"/);

  process.env.CRON_SECRET = "test-cron-secret-priority-retest-0000000";
  const { GET } = await import("@/app/api/cron/priority-retest/route");
  const denied = await GET(new Request("http://localhost/api/cron/priority-retest") as never);
  assert.equal(denied.status, 403);
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
  assert.ok(vercel.crons.some((c) => c.path === "/api/cron/priority-retest" && c.schedule === "17 * * * *"), "hourly cron");
});

test("C3-12 the price is written once in code, and the public docs say the same price and keep the free request", () => {
  for (const f of ["src/lib/observatory/priority-retest.ts", "src/lib/observatory/priority-retest-intake.ts", "src/app/api/v1/sellers/priority-retest/route.ts", "src/lib/docs/api-endpoints-data.tsx", "src/app/sellers/[host]/PriorityRetestLine.tsx"]) {
    const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /5_?000_?000|\b5 USDC\b/, `${f} reads the constant`);
  }
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const op = yaml.slice(yaml.indexOf("  /api/v1/sellers/priority-retest:"), yaml.indexOf("  /api/v1/receipts:"));
  assert.match(op, new RegExp(`amount ${priorityRetestPriceAtomic()}`));
  assert.match(op, /5 USDC/);
  assert.match(op, /eip155:8453/);
  assert.match(op, /https:\/\/vet402\.com\/sellers\/plan/);
  const line = readFileSync("src/app/sellers/[host]/PriorityRetestLine.tsx", "utf8");
  assert.match(line, /free re-measure request/);
  const lineText = line.slice(line.indexOf("<p "), line.indexOf("</p>"));
  const card = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8").split('path: "/api/v1/sellers/priority-retest"')[1] ?? "";
  const note = card.slice(card.indexOf("note: `"), card.indexOf("`,", card.indexOf("note: `")));
  assert.match(note, /free re-measure request stays at/);
  for (const text of [op, lineText, note]) {
    assert.doesNotMatch(text, /\b(we|our|us)\b|—|;|, not the|\bcall\b/i);
  }
});

// ---------------------------------------------------------------- 2026-12-09: sweep window and the public count

test("C3-W1 runL1Batch refuses a priority request id without onlyEndpointId (the daily batch keeps its sweep window)", async () => {
  const { runL1Batch } = await import("@/lib/observatory/l1-runner");
  await assert.rejects(() => runL1Batch({ priorityRetestRequestId: "r1" }), /priorityRetestRequestId needs onlyEndpointId/);
  await assert.rejects(() => runL1Batch({ onlyEndpointId: "00000000-0000-4000-8000-0000000000e1", priorityRetestRequestId: "" }), /priorityRetestRequestId needs onlyEndpointId/);
});

test("C3-W2 the candidate SQL swaps the sweep window for a once-per-request check only when a request id is given", async () => {
  const { l1TargetsSqlBuilders } = await import("@/lib/observatory/l1-runner");
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const dialect = new PgDialect();
  const ctx = { limit: 1, laneExclusions: [], firstPurchasesSelectable: true, censusFirstSelectable: true, primaryLazyWalk: false };
  const render = (extra: Record<string, unknown>) => {
    const b = l1TargetsSqlBuilders({ ...ctx, ...extra } as never);
    return dialect.sqlToQuery(b.targetsSql(true)).sql;
  };
  const plain = render({ onlyEndpointId: "00000000-0000-4000-8000-0000000000e1" });
  const priority = render({ onlyEndpointId: "00000000-0000-4000-8000-0000000000e1", priorityRetestRequestId: "r1" });
  const daily = render({ priorityRetestRequestId: "r1" });
  assert.match(plain, /pu\.attempted_at > now\(\) - make_interval/);
  assert.doesNotMatch(plain, /priorityRetestId/);
  assert.doesNotMatch(priority, /pu\.attempted_at > now\(\) - make_interval/);
  assert.match(priority, /pu\.auth_nonce IS NOT NULL\s+AND pu\.raw_response_meta->>'priorityRetestId' = \$\d+/);
  // Without onlyEndpointId the id is ignored: the daily batch keeps the window.
  assert.match(daily, /pu\.attempted_at > now\(\) - make_interval/);
  assert.doesNotMatch(daily, /priorityRetestId/);
  // The cooldown, the seller cap and the rest stay in both.
  for (const text of [plain, priority]) assert.match(text, /settle_claim_refuted/);
});

test("C3-W3 the public count reads expired and refused only, and never fails the caller", async () => {
  const { readPriorityRetestClosedUnmet } = await import("@/lib/observatory/priority-retest");
  const now = new Date("2026-12-09T01:00:00Z");
  assert.deepEqual(await readPriorityRetestClosedUnmet(null, now), { status: "unavailable", readAt: now.toISOString() });
  const missing = { execute: async () => { throw Object.assign(new Error("x"), { code: "42P01" }); } };
  assert.deepEqual(await readPriorityRetestClosedUnmet(missing, now), { status: "ok", count: 0, oldestRequestedAt: null, statuses: ["expired", "refused"], readAt: now.toISOString() });
  const broken = { execute: async () => { throw new Error("connection reset"); } };
  const origError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await readPriorityRetestClosedUnmet(broken, now), { status: "unavailable", readAt: now.toISOString() });
  } finally {
    console.error = origError;
  }
  let seen = "";
  const db = { execute: async (q: unknown) => { seen = sqlText(q); return [{ n: "3", oldest: "2026-12-01T00:00:00Z" }]; } };
  assert.deepEqual(await readPriorityRetestClosedUnmet(db, now), { status: "ok", count: 3, oldestRequestedAt: "2026-12-01T00:00:00.000Z", statuses: ["expired", "refused"], readAt: now.toISOString() });
  assert.match(seen, /SELECT count\(\*\) AS n, min\(requested_at\) AS oldest/);
  assert.doesNotMatch(seen, /payment_ref|pay_to|host|url/);
});

test("C3-W4 the public state route carries priorityRetestClosedUnmet", () => {
  const src = readFileSync("src/app/api/v1/observatory/state/route.ts", "utf8");
  assert.match(src, /priorityRetestClosedUnmet,/);
  assert.match(src, /readPriorityRetestClosedUnmet\(getDb\(\)\)/);
});
