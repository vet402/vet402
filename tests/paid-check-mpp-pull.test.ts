// GET /api/v1/paid/check — MPP Solana pull mode (2026-11-30).
// The pay CLI (solana-foundation/pay) only sends pull credentials (type "transaction").
// Run: env -u DATABASE_URL npx tsx --test tests/paid-check-mpp-pull.test.ts
import { test, beforeEach, afterEach } from "node:test";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { base58Encode } from "@/lib/paid-check/mpp-verify";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";
import { asRecentBlockhash } from "@/lib/chain/solana-pda";
import type { SolanaVerifyRpc, SolanaVerifyTransaction } from "@/lib/observatory/settlement-verify-solana";

const SELLER = "https://api.example.org/x";
const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const MPP_SECRET = "test-mpp-secret-key-32bytes!!!!!";
const NOW = new Date("2026-11-30T00:00:00.000Z");
let payer: Keypair;
const MINT = new PublicKey(SOLANA_USDC_MINT);

async function signedTransfer(opts: { recipient?: string; sign?: boolean } = {}): Promise<{ b64: string; signature: string }> {
  const recipient = new PublicKey(opts.recipient ?? SOL_RECIPIENT);
  const ix = createTransferCheckedInstruction(
    getAssociatedTokenAddressSync(MINT, payer.publicKey, true),
    MINT,
    getAssociatedTokenAddressSync(MINT, recipient, true),
    payer.publicKey,
    2000n,
    6,
  );
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: asRecentBlockhash("11111111111111111111111111111111"),
    instructions: [ix],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  if (opts.sign !== false) await tx.sign([payer]);
  return { b64: Buffer.from(tx.serialize()).toString("base64"), signature: base58Encode(tx.signatures[0]!) };
}

function credential(payload: Record<string, string>, modes = ["push", "pull"]): string {
  const requestB64 = Buffer.from(
    JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: modes } }),
  ).toString("base64url");
  const expires = new Date(NOW.getTime() + 60_000).toISOString();
  const id = createHmac("sha256", MPP_SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  return `Payment ${Buffer.from(
    JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload }),
  ).toString("base64url")}`;
}

const VERDICT_BODY = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW", reason_codes: ["l1_delivered"] };
const verdictCheck = async () =>
  new Response(JSON.stringify(VERDICT_BODY), { status: 200, headers: { "content-type": "application/json" } });
const noRecordCheck = async () =>
  new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), { status: 200, headers: { "content-type": "application/json" } });

type RpcLog = { sent: Uint8Array[] };
type RpcOpts = {
  confirm?: boolean;
  onChainAmount?: string;
  /** sendRawTransaction throws (preflight refused, or the tx was already processed). */
  sendThrows?: boolean;
  /** The chain already holds the tx before this request (an earlier request sent it). */
  landedBefore?: boolean;
  /** getTransaction returns null this many times before it finds the tx. */
  missReads?: number;
};

function fakeRpc(log: RpcLog, opts: RpcOpts = {}): SolanaVerifyRpc {
  const amount = opts.onChainAmount ?? "2000";
  let misses = opts.missReads ?? 0;
  return {
    getGenesisHash: async () => "x",
    sendRawTransaction: async (raw) => {
      log.sent.push(raw);
      if (opts.sendThrows) throw new Error("preflight");
      return "sig";
    },
    getSignatureStatus: async () => ({
      contextSlot: 1,
      value:
        opts.confirm === false || (log.sent.length === 0 && !opts.landedBefore) || (opts.sendThrows && !opts.landedBefore)
          ? null
          : { err: null, confirmationStatus: "confirmed", slot: 1 },
    }),
    getTransaction: async () => {
      if (misses > 0) {
        misses--;
        return null;
      }
      return {
        slot: 1,
        blockTime: Math.floor(NOW.getTime() / 1000),
        meta: {
          err: null,
          preTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: payer.publicKey.toBase58(), uiTokenAmount: { amount: "10000" } },
          ],
          postTokenBalances: [
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: payer.publicKey.toBase58(), uiTokenAmount: { amount: String(10000 - Number(amount)) } },
            { accountIndex: 2, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount } },
          ],
        },
        tokenTransfers: [{ destinationIndex: 2, mint: SOLANA_USDC_MINT, amount }],
      } as SolanaVerifyTransaction;
    },
  };
}

function deps(log: RpcLog, check: () => Promise<Response>, rpcOpts: RpcOpts = {}) {
  const rpc = fakeRpc(log, rpcOpts);
  const claimed = new Set<string>();
  // x402_overage_payments is unique on tx (ON CONFLICT DO NOTHING), and a resend writes the same row again.
  const recorded: { tx: string }[] = [];
  return {
    claimed,
    recorded,
    handlerDeps: {
      handleCheck: check,
      recordOverage: (async (r: { tx: string }) => {
        const same = recorded.find((x) => x.tx === r.tx);
        if (same) assert.deepEqual(r, same, "a resend writes the same row");
        else recorded.push(r);
      }) as never,
      mppVerifyDeps: () => ({
        secretKey: MPP_SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        rpc,
        nowMs: () => NOW.getTime(),
        isSignatureUsed: async (sig: string) => claimed.has(sig),
        claimSignature: async (sig: string) => {
          if (claimed.has(sig)) return false;
          claimed.add(sig);
          return true;
        },
      }),
    },
  };
}

const req = (auth?: string) =>
  new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
    headers: auth ? { Authorization: auth } : {},
  });

let snapshot: Record<string, string | undefined> = {};
beforeEach(async () => {
  payer = await Keypair.generate();
  snapshot = {
    PAID_CHECK_SOLANA_RECIPIENT: process.env.PAID_CHECK_SOLANA_RECIPIENT,
    MPP_SECRET_KEY: process.env.MPP_SECRET_KEY,
    SOLANA_RPC_URL: process.env.SOLANA_RPC_URL,
    PAID_CHECK_BASE_PAYTO: process.env.PAID_CHECK_BASE_PAYTO,
    PAID_CHECK_MPP_PULL: process.env.PAID_CHECK_MPP_PULL,
  };
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = MPP_SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  delete process.env.PAID_CHECK_BASE_PAYTO;
  delete process.env.PAID_CHECK_MPP_PULL;
});
afterEach(() => {
  for (const [k, v] of Object.entries(snapshot)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function modesOf(res: Response): unknown {
  const h = res.headers.get("WWW-Authenticate") ?? "";
  const m = h.match(/request="([^"]+)"/);
  return m ? JSON.parse(Buffer.from(m[1]!, "base64url").toString()).methodDetails.supportedModes : null;
}

test("base58Encode matches PublicKey.toBase58, leading zero bytes included", async () => {
  for (let i = 0; i < 20; i++) {
    const k = (await Keypair.generate()).publicKey;
    assert.equal(base58Encode(k.toBytes()), k.toBase58());
  }
  const zeros = new Uint8Array(32);
  zeros[31] = 1;
  assert.equal(base58Encode(zeros), new PublicKey(zeros).toBase58());
});

test("flag off: challenge says push only and a pull credential is refused without a broadcast", async () => {
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck);
  const unpaid = await handlePaidCheck(req(), d.handlerDeps);
  assert.equal(unpaid.status, 402);
  assert.deepEqual(modesOf(unpaid), ["push"]);

  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 }, ["push"])), d.handlerDeps);
  assert.equal(res.status, 402);
  assert.equal(log.sent.length, 0);
});

test("flag on: pull pays once, broadcasts once, and the same tx sent again returns the answer without a second payment", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck);
  const unpaid = await handlePaidCheck(req(), d.handlerDeps);
  assert.deepEqual(modesOf(unpaid), ["push", "pull"]);

  const { b64, signature } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), VERDICT_BODY);
  assert.equal(res.headers.get("X-Payment-Status"), "settled");
  const receipt = JSON.parse(Buffer.from(res.headers.get("Payment-Receipt")!, "base64url").toString());
  assert.equal(receipt.transaction, signature);
  assert.equal(receipt.payer, payer.publicKey.toBase58());
  assert.equal(log.sent.length, 1);
  assert.equal(d.recorded.length, 1);

  const again = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
  assert.deepEqual(await again.json(), VERDICT_BODY);
  assert.equal(log.sent.length, 1, "a reused tx is not broadcast again");
  assert.equal(d.recorded.length, 1, "one ledger row");
});

test("flag on: a URL with no record sends nothing and says charged false", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, noRecordCheck);
  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).charged, false);
  assert.equal(log.sent.length, 0);
  assert.equal(d.claimed.size, 0);
});

test("flag on: unsigned, wrong recipient and junk transactions are refused before any broadcast", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck);
  const cases: [string, string][] = [
    ["unsigned", (await signedTransfer({ sign: false })).b64],
    ["other recipient", (await signedTransfer({ recipient: (await Keypair.generate()).publicKey.toBase58() })).b64],
    ["junk", Buffer.from("not a transaction").toString("base64")],
  ];
  for (const [label, b64] of cases) {
    const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
    assert.equal(res.status, 402, label);
  }
  assert.equal(log.sent.length, 0);
});

test("flag on: a tx not confirmed in time returns 503 payment_pending, claims nothing, and the same credential finishes later", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck, { confirm: false });
  let t = 0;
  const clock = () => (t += 10_000);
  const { b64, signature } = await signedTransfer();
  const cred = credential({ type: "transaction", transaction: b64 });
  const res = await handlePaidCheck(req(cred), d.handlerDeps, { nowMs: clock });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, "payment_pending");
  assert.equal(body.signature, signature);
  assert.equal(log.sent.length, 1);
  assert.equal(d.claimed.size, 0);
  assert.equal(d.recorded.length, 0);

  // The tx lands after the first request gave up. The resend fails preflight as
  // already processed, the status read finds it, and the answer is served once.
  const later = deps({ sent: [] }, verdictCheck, { sendThrows: true, landedBefore: true });
  const retry = await handlePaidCheck(req(cred), later.handlerDeps);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), VERDICT_BODY);
  assert.equal(later.recorded.length, 1);
  assert.equal(later.claimed.has(signature), true);
});

test("flag on: a send the chain never saw is a 402 with nothing claimed", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck, { sendThrows: true });
  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).error, "broadcast_failed");
  assert.equal(d.claimed.size, 0);
  assert.equal(d.recorded.length, 0);
});

test("flag on: a read that misses the tx right after confirmed is retried inside the same request", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck, { missReads: 2 });
  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(res.status, 200);
  assert.equal(d.recorded.length, 1);
});

test("flag on: an error answer sends nothing", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, async () =>
    new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503, headers: { "content-type": "application/json" } }),
  );
  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).charged, false);
  assert.equal(log.sent.length, 0);
});

test("flag on: a landed tx with the wrong amount returns no answer and claims nothing", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck, { onChainAmount: "1999" });
  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.recommendation, undefined);
  assert.equal(body.error, "amount_mismatch_on_chain");
  assert.equal(d.claimed.size, 0);
  assert.equal(d.recorded.length, 0);
});

test("flag on: a slow answer is not followed by a broadcast", async () => {
  process.env.PAID_CHECK_MPP_PULL = "1";
  const log: RpcLog = { sent: [] };
  const d = deps(log, verdictCheck);
  let t = 0;
  const clock = () => (t += 25_000);
  const { b64 } = await signedTransfer();
  const res = await handlePaidCheck(req(credential({ type: "transaction", transaction: b64 })), d.handlerDeps, { nowMs: clock });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "too_slow_retry");
  assert.equal(log.sent.length, 0);
});
