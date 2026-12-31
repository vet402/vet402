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
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { USDC, paymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { priorityRetestApiNote } from "@/lib/docs/api-endpoints-data";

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
      if (text.includes("SET l0_due_at = now() + interval '1 hour'")) return [];
      if (text.includes("FROM x402_l0_probes") && text.includes("verdict <> 'pass'")) return [{ n: 0 }];
      throw new Error(`unexpected: ${text}`);
    },
  };
  const probes: string[] = [];
  const written: { endpointId: string; verdict: string; requestId: string }[] = [];
  const batches: unknown[] = [];
  const deps = {
    priced: true, db, now: () => new Date(T0.getTime() + 60_000),
    probe: async (t: { resourceUrl: string }) => { probes.push(t.resourceUrl); return { verdict: "pass" } as never; },
    loadProbeTarget: async () => ({ resourceUrl: "https://seller.example/v1/q", method: "GET", payTo: PAY_TO, network: "eip155:8453", priceAmount: "1000", priceAsset: null }),
    writeProbe: async (endpointId: string, result: { verdict: string }, requestId: string) => { written.push({ endpointId, verdict: result.verdict, requestId }); },
    resolveEndpointId: async () => "ep-1",
    runBatch: async (o: unknown) => { batches.push(o); state.bought = true; return {} as never; },
  };
  const first = await runPriorityRetest(deps);
  assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
  const second = await runPriorityRetest(deps);
  assert.deepEqual(second, { skipped: null, open: 1, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 1, l1Bought: 1, refused: 0, expired: 0, refundNeeded: [], late: [] });
  assert.deepEqual(probes, ["https://seller.example/v1/q"]);
  // 2026-12-09 audit r6 proof: the priority L0 only gates the purchase and is never written to x402_l0_probes.
  assert.deepEqual(written, []);
  assert.equal(batches.length, 1);
  assert.equal((batches[0] as { onlyEndpointId: string }).onlyEndpointId, "ep-1");
  // 2026-12-09: the request id rides along, so the runner skips the sweep window for this one request only.
  assert.equal((batches[0] as { priorityRetestRequestId?: string }).priorityRetestRequestId, "r1");
  const third = await runPriorityRetest(deps);
  assert.deepEqual(third, { skipped: null, open: 0, l0Ran: 0, l0NotPass: 0, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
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
async function signedPayment(o: { amount?: string; to?: string; network?: string; nonce?: string; secondsLeft?: number } = {}): Promise<string> {
  const amount = o.amount ?? "5000000";
  const to = o.to ?? RECEIVER;
  const now = BigInt(Math.floor(Date.now() / 1000));
  const accepted = { ...paymentRequirements({ amount, payTo: to }), ...(o.network ? { network: o.network } : {}) };
  const auth = {
    from: payer.address,
    to: to as `0x${string}`,
    value: amount,
    validAfter: (now - 60n).toString(),
    validBefore: (now + BigInt(o.secondsLeft ?? 120)).toString(),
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
        const [id, url, method, , , , , , , ref, ref2, ref3] = paramsOf(q);
        if (requests.some((r) => r.id === id)) throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
        if (requests.some((r) => r.payment_ref === ref2 || r.payment_ref === ref3)) return [];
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
      if (text.includes("UPDATE priority_retest_requests SET status = 'refused'") && text.includes("WHERE url =")) return [];
      if (text.includes("SELECT payment_ref FROM priority_retest_requests WHERE id")) {
        const [id] = paramsOf(q);
        return requests.filter((r) => r.id === id).map((r) => ({ payment_ref: r.payment_ref }));
      }
      if (text.includes("SELECT count(*) AS n FROM priority_retest_requests WHERE payment_ref IN")) {
        const [a, b] = paramsOf(q);
        return [{ n: String(requests.filter((r) => r.payment_ref === a || r.payment_ref === b).length) }];
      }
      if (text.includes("DELETE FROM priority_retest_requests")) {
        const [id, ref] = paramsOf(q);
        const i = requests.findIndex((r) => r.id === id && r.payment_ref === ref && r.status === "pending");
        if (i >= 0) requests.splice(i, 1);
        return [];
      }
      if (text.includes("FROM priority_retest_requests WHERE url")) {
        const [url] = paramsOf(q);
        return requests.filter((r) => r.status === "pending" && (url === undefined || r.url === url)).map((r) => ({
          ...r, host: "seller.example", network: "eip155:8453", pay_to: LISTING_PAY_TO,
          requested_at: T0.toISOString(), l0_due_at: T0.toISOString(), l1_due_at: T0.toISOString(), l0_done_at: null, l1_done_at: null,
        }));
      }
      if (text.includes("SET l0_due_at = now() + interval '1 hour'")) return [];
      if (text.includes("FROM x402_l0_probes") && text.includes("verdict <> 'pass'")) return [{ n: 0 }];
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
  setPayerCodeReaderForTest(async () => undefined);
  const res = await handlePriorityRetest(post({ url: LISTING }, forged), deps);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).error, "signature_does_not_match_from");
  setPayerCodeReaderForTest(async () => "0x6080604052");
  const swap = JSON.parse(Buffer.from(await signedPayment(), "base64").toString("utf8"));
  const otherSig = JSON.parse(Buffer.from(await signedPayment({ nonce: `0x${"44".repeat(32)}` }), "base64").toString("utf8"));
  swap.payload.signature = otherSig.payload.signature;
  const contract = await handlePriorityRetest(post({ url: LISTING }, Buffer.from(JSON.stringify(swap)).toString("base64")), deps);
  assert.equal(contract.status, 402);
  assert.equal((await contract.json()).error, "contract_wallet_not_supported");
  setPayerCodeReaderForTest(null);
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
  // 2026-12-09 監査 5 回目: 同じ署名は id（主キー）で settle の前に断る。
  const second = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(second.status, 409);
  assert.deepEqual(await second.json(), { error: "payment_already_used", charged: false });
  assert.equal(requests.length, 1);
  // 別の署名で、facilitator が同じ tx を返したとき: tx の一意で断る
  const third = await handlePriorityRetest(post({ url: LISTING }, await signedPayment({ nonce: `0x${"33".repeat(32)}` })), deps);
  assert.equal(third.status, 409);
  assert.deepEqual(await third.json(), { error: "payment_already_used", transaction: TX });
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
  assert.match(line, /Free re-measure requests/);
  const lineText = line.slice(line.indexOf("<p "), line.indexOf("</p>"));
  // 2026-12-09: the card's text is built by priorityRetestApiNote from PRIORITY_RETEST_PAUSED (paused and reopened forms).
  const notes = [priorityRetestApiNote(true), priorityRetestApiNote(false)];
  for (const note of notes) assert.match(note, /free re-measure request stays at/);
  for (const text of [op, lineText, ...notes]) {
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
  const none = { count: 0, oldestRequestedAt: null };
  assert.deepEqual(await readPriorityRetestClosedUnmet(missing, now), { status: "ok", count: 0, oldestRequestedAt: null, paymentConfirmed: none, paymentUnconfirmed: none, statuses: ["expired", "refused"], readAt: now.toISOString() });
  const broken = { execute: async () => { throw new Error("connection reset"); } };
  const origError = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await readPriorityRetestClosedUnmet(broken, now), { status: "unavailable", readAt: now.toISOString() });
  } finally {
    console.error = origError;
  }
  let seen = "";
  // 2026-12-09 audit (SRE#2): confirmed payments (payment_ref is a tx) and unconfirmed ones (unknown:, reserved:) apart.
  const db = { execute: async (q: unknown) => { seen = sqlText(q); return [{ n_confirmed: "2", oldest_confirmed: "2026-12-03T00:00:00Z", n_unconfirmed: "1", oldest_unconfirmed: "2026-12-01T00:00:00Z" }]; } };
  assert.deepEqual(await readPriorityRetestClosedUnmet(db, now), {
    status: "ok",
    count: 3,
    oldestRequestedAt: "2026-12-01T00:00:00.000Z",
    paymentConfirmed: { count: 2, oldestRequestedAt: "2026-12-03T00:00:00.000Z" },
    paymentUnconfirmed: { count: 1, oldestRequestedAt: "2026-12-01T00:00:00.000Z" },
    statuses: ["expired", "refused"],
    readAt: now.toISOString(),
  });
  assert.match(seen, /AS n_confirmed/);
  assert.match(seen, /AS n_unconfirmed/);
  // payment_ref is read only to sort rows into the two groups. The answer carries counts and times, no id, payer, tx or URL.
  assert.doesNotMatch(seen, /pay_to|host|\burl\b/);
});

test("C3-W4 the public state route carries priorityRetestClosedUnmet", () => {
  const src = readFileSync("src/app/api/v1/observatory/state/route.ts", "utf8");
  assert.match(src, /priorityRetestClosedUnmet,/);
  assert.match(src, /readPriorityRetestClosedUnmet\(getDb\(\)\)/);
});

// ---------------------------------------------------------------- 2026-12-09 second audit (4 views)

/** One open request row for the fake cron db. */
function openRow(state: { l0: string | null; status: string }) {
  return {
    id: "r9", url: "https://seller.example/v1/q", method: "GET", host: "seller.example", network: "eip155:8453", pay_to: PAY_TO,
    requested_at: T0.toISOString(), l0_due_at: new Date(T0.getTime() + 3_600_000).toISOString(), l1_due_at: new Date(T0.getTime() + 86_400_000).toISOString(),
    l0_done_at: state.l0, l1_done_at: null, status: state.status,
  };
}

test("A1 the priority L0 is not written either way (audit r6 proof) and leaves the request pending, and the next pass moves it to l0_done", async () => {
  const state = { l0: null as string | null, status: "pending" };
  const db = {
    execute: async (q: unknown) => {
      const text = sqlText(q);
      if (text.includes("SET status = 'refused'") && text.includes("payment_ref LIKE")) return [];
      if (text.includes("FROM priority_retest_requests")) return [openRow(state)];
      if (text.includes("SET l0_done_at")) { state.l0 = T0.toISOString(); state.status = "l0_done"; return []; }
      if (text.includes("SET l0_due_at = now() + interval '1 hour'")) return [];
      if (text.includes("FROM x402_l0_probes") && text.includes("verdict <> 'pass'")) return [{ n: 0 }];
      throw new Error(`unexpected: ${text}`);
    },
  };
  const verdicts = ["fail", "unverified", "pass"];
  const written: string[] = [];
  const deps = {
    priced: true, db, now: () => new Date(T0.getTime() + 60_000),
    probe: async () => ({ verdict: verdicts.shift() }) as never,
    loadProbeTarget: async () => ({ resourceUrl: "https://seller.example/v1/q" }) as never,
    writeProbe: async (_id: string, r: { verdict: string }) => { written.push(r.verdict); },
    resolveEndpointId: async () => "ep-9",
    runBatch: async () => { throw new Error("must not buy before a passing L0"); },
  };
  const first = await runPriorityRetest(deps);
  assert.deepEqual(first, { skipped: null, open: 1, l0Ran: 1, l0NotPass: 1, deferred: 0, l1Ran: 0, l1Bought: 0, refused: 0, expired: 0, refundNeeded: [], late: [] });
  assert.equal(state.status, "pending", "a failed L0 does not count as done");
  await runPriorityRetest(deps);
  assert.equal(state.status, "pending", "unverified is not a pass either");
  const third = await runPriorityRetest(deps);
  assert.equal(third.skipped === null && third.l0NotPass, 0);
  assert.equal(state.status, "l0_done");
  assert.deepEqual(written, [], "the priority L0 is never written: fail would let a competitor time a BLOCK, pass would let a payer buy a better verdict");
});

test("A1b a passing priority L0 never touches the L0 table (a broken writer cannot matter) and moves the request to l0_done", async () => {
  const state = { l0: null as string | null, status: "pending" };
  const db = {
    execute: async (q: unknown) => {
      const text = sqlText(q);
      if (text.includes("SET status = 'refused'") && text.includes("payment_ref LIKE")) return [];
      if (text.includes("FROM priority_retest_requests")) return [openRow(state)];
      if (text.includes("SET l0_done_at")) { state.status = "l0_done"; return []; }
      if (text.includes("SET l0_due_at = now() + interval '1 hour'")) return [];
      if (text.includes("FROM x402_l0_probes") && text.includes("verdict <> 'pass'")) return [{ n: 0 }];
      throw new Error(`unexpected: ${text}`);
    },
  };
  const orig = console.error;
  console.error = () => {};
  try {
    const out = await runPriorityRetest({
      priced: true, db, now: () => new Date(T0.getTime() + 60_000),
      probe: async () => ({ verdict: "pass" }) as never,
      loadProbeTarget: async () => ({ resourceUrl: "https://seller.example/v1/q" }) as never,
      writeProbe: async () => { throw new Error("db down"); },
      resolveEndpointId: async () => "ep-9",
    });
    assert.equal(out.skipped === null && out.l0NotPass, 0);
  } finally {
    console.error = orig;
  }
  assert.equal(state.status, "l0_done");
});

test("A11 the run stops starting L0 and L1 after its time budget and leaves the rest for the next run", async () => {
  const rowsNow = [
    { ...openRow({ l0: null, status: "pending" }), id: "a" },
    { ...openRow({ l0: T0.toISOString(), status: "l0_done" }), id: "b" },
  ];
  const db = {
    execute: async (q: unknown) => {
      const text = sqlText(q);
      if (text.includes("SET status = 'refused'") && text.includes("payment_ref LIKE")) return [];
      if (text.includes("FROM priority_retest_requests")) return rowsNow;
      if (text.includes("FROM x402_l1_purchases")) return [];
      if (text.includes("SET l0_due_at = now() + interval '1 hour'")) return [];
      if (text.includes("FROM x402_l0_probes") && text.includes("verdict <> 'pass'")) return [{ n: 0 }];
      throw new Error(`unexpected: ${text}`);
    },
  };
  let clock = 0;
  const calls = { probe: 0, batch: 0 };
  const out = await runPriorityRetest({
    priced: true, db, now: () => new Date(T0.getTime() + 60_000),
    nowMs: () => clock,
    runBudgetMs: 240_000,
    probe: async () => { calls.probe++; return { verdict: "fail" } as never; },
    loadProbeTarget: async () => { clock = 250_000; return { resourceUrl: "x" } as never; },
    writeProbe: async () => {},
    resolveEndpointId: async () => "ep",
    runBatch: async () => { calls.batch++; return {} as never; },
  });
  assert.equal(calls.probe, 1, "the first L0 ran inside the budget");
  assert.equal(calls.batch, 0, "no L1 after the budget");
  assert.equal(out.skipped === null && out.deferred, 1);
  const src = readFileSync("src/lib/observatory/priority-retest.ts", "utf8");
  assert.match(src, /export const PRIORITY_RETEST_RUN_BUDGET_MS = 240_000;/);
  assert.match(readFileSync("src/app/api/cron/priority-retest/route.ts", "utf8"), /export const maxDuration = 300;/);
});

test("A8 a POST without a payment gets 402 without the purchase check, a signed one is checked and refused with charged false", async () => {
  const { db } = fakeDb();
  let gateCalls = 0;
  const { deps, calls } = intakeDeps(db, {
    purchaseGate: async () => {
      gateCalls++;
      return { ok: false, reason: "seller_daily_cap" };
    },
  });
  const unpaid = await handlePriorityRetest(post({ url: LISTING }), deps);
  assert.equal(unpaid.status, 402);
  assert.equal(gateCalls, 0, "no heavy candidate SQL for a POST without PAYMENT-SIGNATURE");
  const signed = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(signed.status, 503);
  const body = (await signed.json()) as { error: string; charged: unknown };
  assert.deepEqual({ error: body.error, charged: body.charged }, { error: "seller_daily_cap_reached", charged: false });
  assert.equal(gateCalls, 1);
  // 2026-12-09 証明の監査: verify（残高と署名）を重い判定の前にする。settle はしない。
  assert.equal(calls.verify, 1, "verified before the heavy purchase check");
  assert.equal(calls.settle, 0, "refused before settle");
});

test("A7 a purchase check part that cannot be read answers 503 temporarily_unavailable with charged false", async () => {
  const { db } = fakeDb();
  const { deps, calls } = intakeDeps(db, { purchaseGate: async () => ({ ok: false, reason: "gate_unreadable" }) });
  const res = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(res.status, 503);
  const body = (await res.json()) as { error: string; reason: string; charged: unknown };
  assert.deepEqual({ error: body.error, reason: body.reason, charged: body.charged }, { error: "temporarily_unavailable", reason: "gate_unreadable", charged: false });
  assert.equal(calls.settle, 0);
});

test("A10 the 402 description is 3 sentences for a first-time reader, and the verdict and refund lines ride in terms", async () => {
  const { priorityRetestX402Body } = await import("@/lib/observatory/priority-retest-intake");
  const body = priorityRetestX402Body("https://vet402.com/api/v1/sellers/priority-retest", RECEIVER);
  const d = body.resource.description;
  const sentences = d.split(/(?<=\.)\s+(?=[A-Z])/);
  assert.ok(sentences.length <= 3, `3 sentences at most, got ${sentences.length}: ${JSON.stringify(sentences)}`);
  assert.match(d, /a free check of the listing's 402 answer/);
  assert.match(d, /a real paid purchase/);
  assert.match(d, /on the hourly runs after L0, for up to 24 hours/);
  assert.doesNotMatch(d, /each hour for 24 hours|L1 within 24 hours|Paying does not change a verdict/);
  assert.equal(body.terms.verdict, "Paying does not buy a better verdict. The new purchase can move it either way.");
  assert.match(body.terms.refund, /within 7 days/);
  assert.match(body.terms.status, /\?id=/);
  assert.equal(body.terms.free_request, "https://vet402.com/sellers/plan");
  for (const text of [d, body.terms.verdict, body.terms.refund]) assert.doesNotMatch(text, /\b(we|our|us)\b/i);
});

test("A11b the reservation failure log carries the PG error code from err.cause", async () => {
  const { pgErrorCode } = await import("@/lib/observatory/priority-retest-intake");
  assert.equal(pgErrorCode(Object.assign(new Error("x"), { code: "42P10" })), "42P10");
  assert.equal(pgErrorCode(new Error("Failed query", { cause: Object.assign(new Error("no index"), { code: "42P10" }) })), "42P10");
  assert.equal(pgErrorCode(new Error("plain")), null);
  const { db } = fakeDb();
  const lines: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    const broken = {
      execute: async (q: unknown) => {
        if (sqlText(q).includes("ON CONFLICT (url, method)")) {
          throw new Error("Failed query", { cause: Object.assign(new Error("there is no unique or exclusion constraint matching the ON CONFLICT specification"), { code: "42P10" }) });
        }
        return db.execute(q);
      },
    };
    const { deps, calls } = intakeDeps(broken as never);
    const res = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
    assert.equal(res.status, 503);
    assert.equal(calls.settle, 0);
  } finally {
    console.error = orig;
  }
  assert.ok(lines.some((l) => l.includes("priority_retest_reserve_failed") && l.includes("pg_code=42P10")), lines.join("\n"));
});

test("A3 GET ?id= reads one request: status, closed_at, refund_by, the evidence purchase, and no payer or tx", async () => {
  const { handlePriorityRetestStatus } = await import("@/lib/observatory/priority-retest-intake");
  const ID = "00000000-0000-4000-8000-0000000000d1";
  const rowsById: Record<string, Record<string, unknown>> = {
    [ID]: {
      id: ID, url: LISTING, method: "GET", status: "done", requested_at: T0.toISOString(),
      l0_due_at: new Date(T0.getTime() + 3_600_000).toISOString(), l1_due_at: new Date(T0.getTime() + 86_400_000).toISOString(),
      l0_done_at: new Date(T0.getTime() + 600_000).toISOString(), l1_done_at: new Date(T0.getTime() + 4_000_000).toISOString(),
      l1_purchase_id: "00000000-0000-4000-8000-0000000000f1", payment_ref: TX,
    },
  };
  const db = {
    execute: async (q: unknown) => {
      const text = sqlText(q);
      assert.match(text, /FROM priority_retest_requests WHERE id = /);
      const id = (q as { queryChunks: unknown[] }).queryChunks.find((c) => typeof c === "string") as string;
      return rowsById[id] ? [rowsById[id]] : [];
    },
  };
  const get = (qs: string) => new NextRequest(`https://vet402.com/api/v1/sellers/priority-retest${qs}`, { headers: { "x-forwarded-for": `198.51.100.${++ipSeq % 250}` } });
  const ok = await handlePriorityRetestStatus(get(`?id=${ID}`), { db });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body, {
    id: ID, url: LISTING, method: "GET", status: "done", requested_at: T0.toISOString(),
    l0_due_at: new Date(T0.getTime() + 3_600_000).toISOString(), l1_due_at: new Date(T0.getTime() + 86_400_000).toISOString(),
    l0_done_at: new Date(T0.getTime() + 600_000).toISOString(), closed_at: new Date(T0.getTime() + 4_000_000).toISOString(),
    refund_by: null, evidence_purchase_id: "00000000-0000-4000-8000-0000000000f1", payment: "settled",
  });
  assert.ok(!JSON.stringify(body).includes(TX), "no transaction");
  rowsById[ID] = { ...rowsById[ID], status: "expired", l1_done_at: null, l1_purchase_id: null, payment_ref: `unknown:${payer.address.toLowerCase()}:0x01` };
  const expired = await (await handlePriorityRetestStatus(get(`?id=${ID}`), { db })).json();
  assert.equal(expired.closed_at, null);
  assert.equal(expired.refund_by, new Date(T0.getTime() + 7 * 86_400_000).toISOString());
  assert.equal(expired.payment, "unknown");
  assert.ok(!JSON.stringify(expired).toLowerCase().includes(payer.address.toLowerCase()), "no payer");
  assert.equal((await handlePriorityRetestStatus(get("?id=nope"), { db })).status, 400);
  assert.equal((await handlePriorityRetestStatus(get(`?id=${ID}&x=1`), { db })).status, 400);
  assert.equal((await handlePriorityRetestStatus(get("?id=00000000-0000-4000-8000-0000000000d2"), { db })).status, 404);
  // The route serves GET (and HEAD), and the POST answer carries the id.
  const route = readFileSync("src/app/api/v1/sellers/priority-retest/route.ts", "utf8");
  // Paused: the handler answers directly. Open: the same handler answers, wrapped for browsers.
  assert.match(route, /export async function GET\(request: NextRequest\) \{\n  if \(PRIORITY_RETEST_PAUSED\) return handlePriorityRetestStatus\(request\);\n  return withPaidCors\(request, \(\) => handlePriorityRetestStatus\(request\)\);\n\}/);
  const { db: fdb } = fakeDb();
  const { deps } = intakeDeps(fdb);
  const paid = await (await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps)).json();
  assert.match(paid.id, /^[0-9a-f-]{36}$/);
});

test("A4 one paused flag: the seller page, /sellers/plan and the docs/api card all say paused, and all reopen together", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PRIORITY_RETEST_PAUSED } = await import("@/lib/observatory/priority-retest-price");
  const { default: PriorityRetestLine } = await import("@/app/sellers/[host]/PriorityRetestLine");
  const { SellerPlanArticle } = await import("@/app/sellers/plan/page");
  assert.equal(PRIORITY_RETEST_PAUSED, true, "paused until the executive reopens it");
  const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");
  // Paused (the constant as it is now).
  const line = text(renderToStaticMarkup(createElement(PriorityRetestLine, { host: "shop.example" })));
  const plan = text(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example" })));
  const card = priorityRetestApiNote();
  for (const [name, t] of [["seller page", line], ["/sellers/plan", plan], ["docs/api", card]] as const) {
    assert.match(t, /paused/i, `${name} says paused`);
    assert.doesNotMatch(t, /POST the listing URL|tries the purchase on the hourly runs|Steps: POST the body/, `${name} has no paying instructions while paused`);
  }
  // Reopened (the same components with the flag off).
  const lineOpen = text(renderToStaticMarkup(createElement(PriorityRetestLine, { host: "shop.example", paused: false })));
  const planOpen = text(renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example", priorityRetestPaused: false })));
  const cardOpen = priorityRetestApiNote(false);
  for (const [name, t] of [["seller page", lineOpen], ["/sellers/plan", planOpen], ["docs/api", cardOpen]] as const) {
    assert.doesNotMatch(t, /paused/i, `${name} reopened`);
    assert.match(t, /within 7 days/, `${name} keeps the refund promise`);
  }
  assert.match(lineOpen, /5 USDC on Base over x402/);
  assert.match(lineOpen, /a paid L1 attempt made for this request/);
  // One constant: the route reads it from the lib, not its own copy.
  const route = readFileSync("src/app/api/v1/sellers/priority-retest/route.ts", "utf8");
  assert.doesNotMatch(route, /export const PRIORITY_RETEST_PAUSED/);
  assert.match(route, /import \{ PRIORITY_RETEST_PAUSED,[^}]*\} from "@\/lib\/observatory\/priority-retest"/);
});

test("A5 the Japanese commercial-transactions notice carries the priority re-measure with its own refund rule", () => {
  const disclosure = readFileSync("src/components/legal/CommercialTransactionsDisclosure.tsx", "utf8");
  const prioStart = disclosure.indexOf('id="priority-re-measure"');
  const sec = disclosure.slice(prioStart, disclosure.indexOf("{L.env}", prioStart));
  assert.match(sec, /priorityRetestPriceLabel\(\)/);
  assert.match(sec, /USDC on Base \(\{CHAIN\}\), paid over x402/);
  assert.match(disclosure, /const CHAIN = "eip155:8453"/);
  assert.match(sec, /first hourly run after the paid request/);
  assert.match(sec, /for up to \{PRIORITY_HOURS\} hours/);
  assert.match(disclosure, /const PRIORITY_HOURS = "24"/);
  assert.match(sec, /section 17 of the Terms/);
  assert.match(sec, /within \{PRIORITY_REFUND_DAYS\} days/);
  assert.match(disclosure, /const PRIORITY_REFUND_DAYS = "7"/);
  assert.doesNotMatch(sec.replace(/\{\/\*[\s\S]*?\*\/\}/g, ""), /\b(we|our|us)\b/i);
  assert.match(
    disclosure,
    /This no-refund rule covers the subscriptions and prepaid packs only\. It does not apply to the paid priority re-measure/,
  );
});

test("A8b a signed POST the facilitator rejects (no balance) never reaches the heavy purchase check (2026-12-09 proof audit)", async () => {
  const { db } = fakeDb();
  let gateCalls = 0;
  const { deps, calls } = intakeDeps(db, {
    verifyPayment: async () => ({ isValid: false, invalidReason: "insufficient_funds" }),
    purchaseGate: async () => {
      gateCalls++;
      return { ok: true };
    },
  });
  const res = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(res.status, 402);
  assert.equal(gateCalls, 0);
  assert.equal(calls.settle, 0);
});

test("A12 a 409 already_queued never carries the request id (the id is the key to read status)", async () => {
  const { db } = fakeDb();
  const { deps } = intakeDeps(db);
  const first = await handlePriorityRetest(post({ url: LISTING }, await signedPayment()), deps);
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { id?: string };
  assert.ok(firstBody.id, "the payer's 200 carries the id");
  const second = await handlePriorityRetest(post({ url: LISTING }), deps);
  assert.equal(second.status, 409);
  const body = (await second.json()) as { request?: Record<string, unknown> };
  assert.ok(body.request, "409 still says when the open request is due");
  assert.equal("id" in (body.request ?? {}), false);
  assert.equal(JSON.stringify(body).includes(firstBody.id!), false);
});

test("A13 one payment signature (same from and nonce, any hex case) for two listings at once: settle runs once, the other gets 409 payment_already_used charged false (2026-12-09 audit 4)", async () => {
  const LISTING_B = "https://seller.example/b";
  for (const [n1, n2] of [[`0x${"ab".repeat(32)}`, `0x${"ab".repeat(32)}`], [`0x${"cd".repeat(32)}`, `0x${"CD".repeat(32)}`]] as const) {
    const { db, requests } = fakeDb();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let settles = 0;
    const { deps } = intakeDeps(db, {
      findListing: async (url) => (url === LISTING || url === LISTING_B ? { id: url, network: "eip155:8453", payTo: LISTING_PAY_TO } : null),
      settlePayment: async () => {
        settles++;
        await gate;
        return { kind: "settled", result: { success: true, transaction: TX, network: "eip155:8453", payer: payer.address } };
      },
    });
    const first = handlePriorityRetest(post({ url: LISTING }, await signedPayment({ nonce: n1 })), deps);
    await new Promise((r) => setTimeout(r, 20));
    const second = await handlePriorityRetest(post({ url: LISTING_B }, await signedPayment({ nonce: n2 })), deps);
    release();
    assert.equal((await first).status, 200);
    assert.equal(second.status, 409, n2);
    const body = (await second.json()) as { error: string; charged: unknown };
    assert.deepEqual({ error: body.error, charged: body.charged }, { error: "payment_already_used", charged: false });
    assert.equal(settles, 1);
    assert.equal(requests.length, 1);
  }
});

// 2026-12-23: 標準のクライアントの署名は 120 秒。この口は残り 60 秒を切った署名を断るので、「1 分後に同じ署名を」は通らない。
test("A14 no verdict from the facilitator: 502 names the seconds a signature needs, and both ways it offers are true", async () => {
  const { db, requests } = fakeDb();
  let down = true;
  const { deps, calls } = intakeDeps(db, {
    verifyPayment: async () => {
      calls.verify++;
      if (down) throw new Error("facilitator down");
      return { isValid: true };
    },
  });
  const header = await signedPayment();
  const res = await handlePriorityRetest(post({ url: LISTING }, header), deps);
  const body = (await res.json()) as { error: string; charged: unknown; detail?: string };
  assert.equal(res.status, 502);
  assert.equal(body.error, "facilitator_unavailable");
  assert.equal(body.charged, false);
  assert.match(body.detail ?? "", /^Nothing was charged\./);
  assert.doesNotMatch(body.detail ?? "", /in a minute/);
  assert.match(body.detail ?? "", /same signature/);
  assert.match(body.detail ?? "", /sign again/);
  assert.equal(calls.settle, 0);
  assert.equal(requests.length, 0);
  const need = Number(/at least (\d+) seconds/.exec(body.detail ?? "")?.[1]);
  assert.ok(need > 0, body.detail);
  // 足りない署名は確認役まで届かない。
  const verified = calls.verify;
  const short = await handlePriorityRetest(post({ url: LISTING }, await signedPayment({ secondsLeft: need - 1 })), deps);
  assert.equal(short.status, 402);
  assert.equal(((await short.json()) as { error: string }).error, "valid_before_too_soon");
  assert.equal(calls.verify, verified);
  // 時間の残る同じ署名は、もう一度送れば通る。
  down = false;
  assert.equal((await handlePriorityRetest(post({ url: LISTING }, header), deps)).status, 200);
  assert.equal(calls.settle, 1);
});
