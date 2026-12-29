// safePay retries across calls (0.10.11): the payment journal (idempotencyKey) and the block wait (confirmations).
// Fake sellers, a fake vet402 and a fake JSON-RPC chain. No network, no money.
//
// Property (seeded PRNG, SAFE_PAY_JOURNAL_RUNS, default 300): for any sequence of calls with one key, seller
// answers, chain time steps and late settlements, at most one authorization is ever used on chain.
import "./_fresh-guard.mjs";
import { resetPaymentGuardForTests } from "../dist/payment-guard.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  safePay,
  createMemoryPaymentJournal,
  AUTHORIZATION_USED_TOPIC,
  AUTHORIZATION_STATE_SELECTOR,
} from "../dist/index.js";
import { keccak256Bytes } from "../dist/keccak256.js";
import { world, payToOf, prng, USDC } from "./_safe-pay-harness.mjs";
import { gateJournalGets } from "./_gated-journal.mjs";

const A = "https://a.example/v1/q";
const B = "https://b.example/v1/q";
const RPC = "https://rpc.example/base";
const H = "f".repeat(64);
const PAYER = "0xDB62BD202914609830fA656F87996b91be3Aa673";
const allow = (i, over = {}) => ({ verdict: "ALLOW", amount: "10000", payTo: payToOf(i), hash: H, ...over });
const blockWith = (alts, over = {}) => ({ verdict: "BLOCK", amount: "10000", payTo: payToOf(0), hash: H, alternatives: alts, ...over });
const txOf = (url) => `0x${createHash("sha256").update(url).digest("hex")}`;
const hex = (n) => `0x${n.toString(16)}`;
const pad = (h) => h.toLowerCase().replace(/^0x/, "").padStart(64, "0");

/**
 * A fake chain behind `RPC`. When a seller answers a paid request with success, the latest signed nonce is
 * marked used and a receipt with AuthorizationUsed is stored for the seller's tx (unless `settleOnPaid` is false).
 */
function chainWorld(sellers, { settleOnPaid = true } = {}) {
  const w = world(sellers);
  const chain = {
    time: Math.floor(Date.now() / 1000),
    head: 100,
    used: new Set(),
    receipts: {},
    calls: [],
    broken: false,
    headStep: 0,
  };
  const puts = [];
  const journal = createMemoryPaymentJournal();
  const spy = {
    get: (k) => journal.get(k),
    put: (k, r) => {
      puts.push({ ...r, signaturesBefore: w.seen.eip3009.length });
      return journal.put(k, r);
    },
  };
  // The nonce the wallet signed last, read from the signer itself so calls without a journal settle too.
  let signedNonce = null;
  const baseSigner = w.signer;
  w.signer = {
    address: baseSigner.address,
    signTypedData: async (t) => {
      if (t.primaryType === "TransferWithAuthorization") signedNonce = t.message.nonce;
      return baseSigner.signTypedData(t);
    },
  };
  const lastNonce = () => signedNonce;
  const settle = (nonce, tx, block = chain.head) => {
    chain.used.add(nonce.toLowerCase());
    chain.receipts[tx] = {
      status: "0x1",
      blockNumber: hex(block),
      logs: [{ address: USDC, topics: [AUTHORIZATION_USED_TOPIC, `0x${pad(PAYER)}`, nonce.toLowerCase()] }],
    };
  };
  const fetchImpl = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === RPC) {
      const { method, params, id } = JSON.parse(init.body);
      chain.calls.push(method);
      if (chain.broken) return new Response("bad gateway", { status: 502 });
      let result;
      if (method === "eth_getTransactionReceipt") result = chain.receipts[params[0]] ?? null;
      else if (method === "eth_getBlockByNumber") result = { number: hex(chain.head), timestamp: hex(chain.time) };
      else if (method === "eth_blockNumber") {
        result = hex(chain.head);
        chain.head += chain.headStep;
      } else if (method === "eth_call") {
        assert.equal(params[0].to, USDC);
        assert.ok(params[0].data.startsWith(AUTHORIZATION_STATE_SELECTOR));
        const nonce = `0x${params[0].data.slice(-64)}`;
        result = `0x${pad(chain.used.has(nonce) ? "0x1" : "0x0")}`;
      } else throw new Error(`unexpected rpc ${method}`);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const res = await w.fetchImpl(input, init);
    const paid = new Headers(init.headers).has("payment-signature");
    if (paid && settleOnPaid && res.headers.get("payment-response")) settle(lastNonce(), txOf(url));
    return res;
  };
  return { ...w, fetchImpl, chain, journal: spy, puts, settle, lastNonce };
}

const opts = (w, over = {}) => ({ account: w.signer, fetch: w.fetchImpl, paymentJournal: w.journal, idempotencyKey: "job-1", rpcUrl: RPC, ...over });

test("constants are the EIP-3009 event topic and authorizationState selector", () => {
  const k = (s) => `0x${Buffer.from(keccak256Bytes(new TextEncoder().encode(s))).toString("hex")}`;
  assert.equal(AUTHORIZATION_USED_TOPIC, k("AuthorizationUsed(address,bytes32)"));
  assert.equal(AUTHORIZATION_STATE_SELECTOR, k("authorizationState(address,bytes32)").slice(0, 10));
});

test("J0 no idempotencyKey: no journal, no chain read, same result fields as before", async () => {
  const w = chainWorld({ [A]: allow(0) });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl });
  assert.equal(r.status, "paid");
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(r.previousPayment, null);
  assert.equal(r.confirmation, null);
  assert.deepEqual(w.chain.calls, []);
  assert.deepEqual(w.puts, []);
  assert.ok(!r.reasonCodes.some((c) => c.startsWith("journal_") || c.startsWith("confirmation_")));
});

test("J1 first call with a key writes the record before the wallet signs, then marks it paid", async () => {
  const w = chainWorld({ [A]: allow(0) });
  const r = await safePay(A, undefined, opts(w));
  assert.equal(r.status, "paid");
  assert.equal(w.puts.length, 2);
  const [signing, after] = w.puts;
  assert.equal(signing.state, "signing");
  assert.equal(signing.signaturesBefore, 0, "record must exist before the EIP-3009 signature");
  assert.equal(signing.payer, PAYER);
  assert.equal(signing.payTo, payToOf(0));
  assert.equal(signing.asset, USDC);
  assert.equal(signing.amount, "10000");
  assert.equal(signing.network, "eip155:8453");
  assert.equal(signing.resource, A);
  assert.match(signing.nonce, /^0x[0-9a-f]{64}$/);
  assert.equal(after.state, "paid");
  assert.equal(after.txHash, txOf(A));
  assert.equal(after.nonce, signing.nonce);
  assert.deepEqual(w.chain.calls, [], "a first call reads nothing from the chain");
});

test("J2 used (seller tx carries AuthorizationUsed): the retry signs nothing and returns already_paid", async () => {
  const w = chainWorld({ [A]: allow(0) });
  await safePay(A, undefined, opts(w));
  const r = await safePay(A, undefined, opts(w));
  assert.equal(r.status, "already_paid");
  assert.equal(w.seen.eip3009.length, 1);
  assert.deepEqual(w.seen.paidRequests, [A]);
  assert.equal(r.previousPayment.txHash, txOf(A));
  assert.deepEqual(r.reasonCodes, ["journal_authorization_used"]);
  assert.deepEqual(w.chain.calls, ["eth_getTransactionReceipt"]);
  assert.equal(r.spentUsd, 0);
});

test("J3 used (no tx named, authorizationState true): the retry signs nothing", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  const first = await safePay(A, undefined, opts(w));
  assert.equal(first.status, "failed");
  assert.equal(w.puts.at(-1).state, "failed");
  assert.equal(w.puts.at(-1).txHash, null);
  w.settle(w.lastNonce(), "0x" + "9".repeat(64)); // the seller settled it late
  const r = await safePay(A, undefined, opts(w));
  assert.equal(r.status, "already_paid");
  assert.equal(w.seen.eip3009.length, 1);
});

test("J3b used, and the answer did not reach the caller: the reason says so", async () => {
  const w = chainWorld({ [A]: allow(0) });
  await safePay(A, undefined, opts(w));
  await w.journal.put("job-1", { ...(await w.journal.get("job-1")), answerPending: true });
  const r = await safePay(A, undefined, opts(w));
  assert.equal(r.status, "already_paid");
  assert.equal(w.seen.eip3009.length, 1);
  assert.deepEqual(r.reasonCodes, ["journal_authorization_used:answer_not_delivered"]);
});

test("J4 unused and inside validBefore: the retry stops with authorization_pending", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  await safePay(A, undefined, opts(w));
  const r = await safePay(A, undefined, opts(w));
  assert.equal(r.status, "authorization_pending");
  assert.deepEqual(r.reasonCodes, ["journal_authorization_unexpired"]);
  assert.equal(w.seen.eip3009.length, 1);
  assert.equal(r.response, null);
});

test("J5 unused and past validBefore: the retry may pay again, once", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  await safePay(A, undefined, opts(w));
  const firstNonce = w.lastNonce();
  w.chain.time = Number(w.puts[0].validBefore); // a block at validBefore: the first can no longer settle
  const r = await safePay(A, undefined, opts(w));
  assert.equal(r.status, "failed"); // the seller still answers 500, but a new authorization was signed
  assert.equal(w.seen.eip3009.length, 2);
  assert.ok(r.reasonCodes.includes("journal_previous_expired_unused"));
  assert.notEqual(w.lastNonce(), firstNonce);
});

test("J6 a record without rpcUrl, or with an unreadable RPC, pays nothing", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  await safePay(A, undefined, opts(w));
  const noRpc = await safePay(A, undefined, opts(w, { rpcUrl: null }));
  assert.equal(noRpc.status, "authorization_pending");
  assert.deepEqual(noRpc.reasonCodes, ["journal_no_rpc"]);
  w.chain.broken = true;
  const broken = await safePay(A, undefined, opts(w));
  assert.equal(broken.status, "authorization_pending");
  assert.deepEqual(broken.reasonCodes, ["journal_rpc_unreadable"]);
  assert.equal(w.seen.eip3009.length, 1);
});

test("J7 a journal that cannot be written stops before the wallet signs, one that cannot be read pays nothing", async () => {
  const w = chainWorld({ [A]: allow(0) });
  const unwritable = { get: () => null, put: () => { throw new Error("disk full"); } };
  await assert.rejects(safePay(A, undefined, opts(w, { paymentJournal: unwritable })), /payment_journal_unwritable/);
  assert.equal(w.seen.eip3009.length, 0);
  assert.deepEqual(w.seen.paidRequests, []);
  const unreadable = { get: () => { throw new Error("down"); }, put: () => {} };
  const r = await safePay(A, undefined, opts(w, { paymentJournal: unreadable }));
  assert.equal(r.status, "authorization_pending");
  assert.deepEqual(r.reasonCodes, ["journal_unreadable"]);
  assert.equal(w.seen.eip3009.length, 0);
});

test("J8 a record for another network or a malformed record pays nothing", async () => {
  const w = chainWorld({ [A]: allow(0) });
  const base = { idempotencyKey: "job-1", resource: A, chainId: 8453, payer: PAYER, payTo: payToOf(0), asset: USDC, amount: "1",
    nonce: "0x" + "1".repeat(64), validAfter: "0", validBefore: "1", recordedAt: "", state: "signing", txHash: null };
  const j1 = createMemoryPaymentJournal();
  j1.put("job-1", { ...base, network: "eip155:84532" });
  assert.deepEqual((await safePay(A, undefined, opts(w, { paymentJournal: j1 }))).reasonCodes, ["journal_network_differs"]);
  const j2 = createMemoryPaymentJournal();
  j2.put("job-1", { ...base, network: "eip155:8453", nonce: "nope" });
  assert.deepEqual((await safePay(A, undefined, opts(w, { paymentJournal: j2 }))).reasonCodes, ["journal_record_invalid"]);
  assert.equal(w.seen.eip3009.length, 0);
});

test("J9 a different idempotencyKey is a different job", async () => {
  const w = chainWorld({ [A]: allow(0) });
  await safePay(A, undefined, opts(w));
  const r = await safePay(A, undefined, opts(w, { idempotencyKey: "job-2" }));
  assert.equal(r.status, "paid");
  assert.equal(w.seen.eip3009.length, 2);
});

test("J10 option checks", async () => {
  const w = chainWorld({ [A]: allow(0) });
  await assert.rejects(safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, confirmations: 1 }), /needs rpcUrl/);
  await assert.rejects(safePay(A, undefined, opts(w, { confirmations: 1.5 })), /invalid_confirmations/);
  await assert.rejects(safePay(A, undefined, opts(w, { rpcUrl: "ftp://x" })), /invalid_rpc_url/);
  await assert.rejects(safePay(A, undefined, opts(w, { idempotencyKey: "" })), /invalid_idempotency_key/);
  await assert.rejects(safePay(A, undefined, opts(w, { paymentJournal: { get() {} } })), /invalid_payment_journal/);
  assert.equal(w.seen.eip3009.length, 0);
});

test("J12 two concurrent safePay calls with the same journal sign at most once", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  const call = () =>
    safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, paymentJournal: w.journal, rpcUrl: RPC, chainCheckMs: 0 });
  await Promise.all([call(), call()]);
  assert.equal(w.seen.eip3009.length, 1);
});

test("J12b two concurrent safePay calls release journal get together and sign at most once", async () => {
  resetPaymentGuardForTests();
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  const journal = gateJournalGets(w.journal);
  const call = () =>
    safePay(A, undefined, {
      account: w.signer,
      fetch: w.fetchImpl,
      paymentJournal: journal,
      idempotencyKey: "job-barrier",
      rpcUrl: RPC,
      chainCheckMs: 0,
    });
  await Promise.all([call(), call()]);
  assert.equal(w.seen.eip3009.length, 1);
});

test("J13 two sequential safePay calls with the same journal sign once while the first is still live", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  const o = { account: w.signer, fetch: w.fetchImpl, paymentJournal: w.journal, rpcUrl: RPC, chainCheckMs: 0 };
  await safePay(A, undefined, o);
  await safePay(A, undefined, o);
  assert.equal(w.seen.eip3009.length, 1);
});

test("J14 paying an alternative leaves a journal record for the original URL after a restart", async () => {
  const w = chainWorld({ [A]: blockWith([{ url: B, hash: H }]), [B]: allow(1, { paid: "fail500" }) });
  const o = { account: w.signer, fetch: w.fetchImpl, paymentJournal: w.journal, rpcUrl: RPC, chainCheckMs: 0 };
  await safePay(A, undefined, o);
  assert.equal(w.seen.eip3009.length, 1);
  const keys = w.puts.map((p) => p.idempotencyKey);
  assert.ok(keys.length >= 1);
  resetPaymentGuardForTests();
  const again = await safePay(A, undefined, o);
  assert.equal(again.status, "authorization_pending");
  assert.equal(w.seen.eip3009.length, 1);
});

test("J11 a journal without idempotencyKey keeps the record under the request itself (0.13.0)", async () => {
  const w = chainWorld({ [A]: allow(0, { paid: "fail500" }) });
  const call = { account: w.signer, fetch: w.fetchImpl, paymentJournal: w.journal, rpcUrl: RPC, chainCheckMs: 0 };
  assert.equal((await safePay(A, undefined, call)).paymentState, "may_have_paid");
  assert.match(w.puts[0].idempotencyKey, /^vet402:request:[0-9a-f]{64}$/);
  assert.equal(w.puts[0].signaturesBefore, 0, "record must exist before the EIP-3009 signature");
  resetPaymentGuardForTests(); // another process: only the journal is left
  const again = await safePay(A, undefined, call);
  assert.equal(again.status, "authorization_pending");
  assert.equal(w.seen.eip3009.length, 1);
});

test("C0 confirmations 0 (default) reads nothing from the chain even with rpcUrl", async () => {
  const w = chainWorld({ [A]: allow(0) });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: RPC });
  assert.equal(r.status, "paid");
  assert.equal(r.confirmation, null);
  assert.deepEqual(w.chain.calls, []);
});

test("C1 confirmations 3 waits for the blocks, then confirmed", async () => {
  const w = chainWorld({ [A]: allow(0) });
  w.chain.headStep = 1; // each eth_blockNumber read sees one more block
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: RPC, confirmations: 3, confirmationTimeoutMs: 2_000 });
  assert.equal(r.status, "paid");
  assert.equal(r.confirmation.confirmed, true);
  assert.equal(r.confirmation.reason, "ok");
  assert.equal(r.confirmation.blockNumber, 100);
  assert.equal(r.confirmation.confirmations, 3);
  assert.equal(r.confirmation.txHash, txOf(A));
  assert.equal(w.chain.calls.filter((m) => m === "eth_blockNumber").length, 3);
});

test("C2 no receipt within the limit: status stays paid, confirmation says timeout", async () => {
  const w = chainWorld({ [A]: allow(0) }, { settleOnPaid: false });
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: RPC, confirmations: 1, confirmationTimeoutMs: 60 });
  assert.equal(r.status, "paid");
  assert.equal(r.confirmation.confirmed, false);
  assert.equal(r.confirmation.reason, "timeout");
  assert.ok(r.reasonCodes.includes("confirmation_timeout"));
});

test("C3 a seller tx that moved another authorization, or reverted, is never confirmed", async () => {
  const w = chainWorld({ [A]: allow(0) }, { settleOnPaid: false });
  w.settle("0x" + "2".repeat(64), txOf(A)); // the named tx exists but used someone else's nonce
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: RPC, confirmations: 1, confirmationTimeoutMs: 500 });
  assert.equal(r.confirmation.confirmed, false);
  assert.equal(r.confirmation.reason, "not_this_payment");
  const w2 = chainWorld({ [A]: allow(0) });
  const realFetch = w2.fetchImpl;
  w2.fetchImpl = async (input, init) => {
    const res = await realFetch(input, init);
    if (String(input) !== RPC) for (const k of Object.keys(w2.chain.receipts)) w2.chain.receipts[k].status = "0x0";
    return res;
  };
  const r2 = await safePay(A, undefined, { account: w2.signer, fetch: w2.fetchImpl, rpcUrl: RPC, confirmations: 1, confirmationTimeoutMs: 500 });
  assert.equal(r2.confirmation.reason, "reverted");
});

test("C4 an unreadable RPC during the wait ends with rpc_unreadable", async () => {
  const w = chainWorld({ [A]: allow(0) });
  w.chain.broken = true;
  const r = await safePay(A, undefined, { account: w.signer, fetch: w.fetchImpl, rpcUrl: RPC, confirmations: 1, confirmationTimeoutMs: 50 });
  assert.equal(r.status, "paid");
  assert.equal(r.confirmation.reason, "rpc_unreadable");
});

const RUNS = Number(process.env.SAFE_PAY_JOURNAL_RUNS ?? 300);

let exercised = { settled: 0, resigned: 0 };
test(`P-J at most one authorization is used on chain across retries with one key (${RUNS} seeded runs)`, async () => {
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const rnd = prng(seed);
    const w = chainWorld({ [A]: allow(0) }, { settleOnPaid: false });
    const seller = { verdict: "ALLOW", amount: "10000", payTo: payToOf(0), hash: H };
    // Rebuild the world so each call can pick a seller answer.
    const answers = ["ok", "fail500", "noTx"];
    const signed = []; // { nonce, validBefore }
    const steps = 3 + Math.floor(rnd() * 8);
    const withRpc = rnd() < 0.8;
    for (let i = 0; i < steps; i += 1) {
      const action = rnd();
      if (action < 0.5) {
        const answer = answers[Math.floor(rnd() * answers.length)];
        const wi = world({ [A]: { ...seller, paid: answer } });
        const fetchImpl = async (input, init = {}) => {
          if (String(input) === RPC) return w.fetchImpl(input, init);
          const res = await wi.fetchImpl(input, init);
          const paid = new Headers(init.headers).has("payment-signature");
          // A seller that answers "ok" settles at once, in the current block.
          if (paid && answer === "ok") {
            const s = signed.at(-1);
            if (s && w.chain.time < s.validBefore) w.settle(s.nonce, txOf(A));
          }
          return res;
        };
        const journalSpy = {
          get: (k) => w.journal.get(k),
          put: (k, r) => {
            if (r.state === "signing") signed.push({ nonce: r.nonce, validBefore: Number(r.validBefore) });
            return w.journal.put(k, r);
          },
        };
        await safePay(A, undefined, { account: wi.signer, fetch: fetchImpl, paymentJournal: journalSpy, idempotencyKey: "job", chainCheckMs: 0, ...(withRpc ? { rpcUrl: RPC } : {}) });
      } else if (action < 0.8) {
        w.chain.time += Math.floor(rnd() * 200);
      } else {
        // A late settlement of any signed, unused authorization that is still inside its window.
        const open = signed.filter((s) => !w.chain.used.has(s.nonce) && w.chain.time < s.validBefore);
        if (open.length > 0) w.settle(open[Math.floor(rnd() * open.length)].nonce, "0x" + "7".repeat(64));
      }
      assert.ok(w.chain.used.size <= 1, `seed ${seed}: ${w.chain.used.size} authorizations used`);
    }
    if (w.chain.used.size === 1) exercised.settled += 1;
    if (signed.length >= 2) exercised.resigned += 1;
  }
  // The runs must reach both a settled payment and a second signature after an expiry, or the check proves nothing.
  assert.ok(exercised.settled > RUNS / 10, `only ${exercised.settled} runs settled`);
  assert.ok(exercised.resigned > RUNS / 20, `only ${exercised.resigned} runs signed twice`);
});
