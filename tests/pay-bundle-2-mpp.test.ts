// 2026-12-28 支払いの口の答えと後片付け（まとめ 2）: MPP（Solana）で着いたが答えを渡さない支払い。
// チェーンは偽物。外には出ない。
// Run: env -u DATABASE_URL npx tsx --test tests/pay-bundle-2-mpp.test.ts
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { Challenge, Credential } from "mppx";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { base58Encode } from "@/lib/paid-check/mpp-verify";
import { keypairGenerate } from "./helpers/solana-keypair";

const RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const SECRET = "test-mpp-secret-key-32bytes!!!!!";
const TARGET = "https://api.example.com/a";

beforeEach(() => {
  process.env.PAID_CHECK_SOLANA_RECIPIENT = RECIPIENT;
  process.env.MPP_SECRET_KEY = SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.PAID_CHECK_MPP_PULL = "1";
  process.env.PAID_CHECK_BASE_PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
});

type Lane = "paid/check" | "overage";
type Kept = { signature: string; amountAtomic: string; reason: string; route: string; payer: string | null };
let serial = 0;

function world(lane: Lane) {
  const w = {
    received: "2000",
    /** 指示ごとの額。 */
    transfers: ["2000"],
    landedAheadSec: 0,
    landed: new Set<string>(),
    used: new Set<string>(),
    kept: [] as Kept[],
    keepDown: false,
    answer: async (): Promise<Response> => new Response(JSON.stringify({ recommendation: "ALLOW", canonical_url: TARGET }), { status: 200 }),
    slowMs: 0,
    ip: `203.0.113.${++serial}`,
    async send(authorization?: string): Promise<Response> {
      const path = lane === "overage" ? "/api/v1/decision" : "/api/v1/paid/check";
      const request = new NextRequest(`https://vet402.com${path}?url=${encodeURIComponent(TARGET)}`, {
        headers: { "x-real-ip": w.ip, ...(authorization ? { authorization } : {}) },
      });
      const shared = {
        recordOverage: (async () => {}) as never,
        keepUnusedPrepaid: (async (row: Kept) => {
          if (w.keepDown) throw new Error("db down");
          if (!w.used.has(row.signature)) w.kept.push(row);
          w.used.add(row.signature);
          return w.kept.some((k) => k.signature === row.signature);
        }) as never,
        mppVerifyDeps: () => ({
          secretKey: SECRET,
          expectedAmount: "2000",
          expectedRecipient: RECIPIENT,
          rpc: rpc as never,
          isSignatureUsed: async (s: string) => w.used.has(s),
          isUnusedPrepaid: async (s: string) => w.kept.some((k) => k.signature === s),
          takeUnusedPrepaid: async () => false,
          claimSignature: async (s: string) => (w.used.has(s) ? false : (w.used.add(s), true)),
        }),
      };
      if (lane === "overage") return handleKeylessDailyOveragePayment(request, {}, "overage:decision", w.answer, shared);
      const start = Date.now();
      let first = true;
      return handlePaidCheck(request, { ...shared, handleCheck: w.answer as never }, { nowMs: () => (first ? ((first = false), start) : start + w.slowMs) });
    },
    async credential(payload: Record<string, string>): Promise<string> {
      const challenge = Challenge.deserialize((await w.send()).headers.get("WWW-Authenticate")!);
      return Credential.serialize({ challenge, payload } as never);
    },
    push(): Promise<string> {
      const signature = `sig-bundle2-${process.pid}-${++serial}`;
      w.landed.add(signature);
      return w.credential({ type: "signature", signature });
    },
  };
  const rpc = {
    getGenesisHash: async () => "x",
    sendRawTransaction: async (raw: Uint8Array) => {
      const signature = base58Encode(VersionedTransaction.deserialize(raw).signatures[0]!);
      w.landed.add(signature);
      return signature;
    },
    getSignatureStatus: async (s: string) => ({ contextSlot: 1, value: w.landed.has(s) ? { err: null, confirmationStatus: "finalized", slot: 1 } : null }),
    getTransaction: async () => ({
      slot: 1,
      blockTime: Math.floor(Date.now() / 1000) + w.landedAheadSec,
      meta: {
        err: null,
        preTokenBalances: [{ accountIndex: 0, mint: SOLANA_USDC_MINT, owner: "Payer", uiTokenAmount: { amount: "9000" } }],
        postTokenBalances: [
          { accountIndex: 0, mint: SOLANA_USDC_MINT, owner: "Payer", uiTokenAmount: { amount: String(9000 - Number(w.received)) } },
          { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: RECIPIENT, uiTokenAmount: { amount: w.received } },
        ],
      },
      tokenTransfers: w.transfers.map((amount) => ({ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount })),
    }),
  };
  return w;
}

async function signedTransfer(): Promise<{ transaction: string; signature: string }> {
  const payer = await keypairGenerate();
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(2000n, 1);
  data[9] = 6;
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: (await keypairGenerate()).publicKey.toBase58() as never,
      instructions: [
        new TransactionInstruction({
          programId: TOKEN_PROGRAM_ID,
          keys: [
            { pubkey: getAssociatedTokenAddressSync(mint, payer.publicKey, true), isSigner: false, isWritable: true },
            { pubkey: mint, isSigner: false, isWritable: false },
            { pubkey: getAssociatedTokenAddressSync(mint, new PublicKey(RECIPIENT), true), isSigner: false, isWritable: true },
            { pubkey: payer.publicKey, isSigner: true, isWritable: false },
          ],
          data,
        }),
      ],
    }).compileToV0Message(),
  );
  await tx.sign([payer]);
  return { transaction: Buffer.from(tx.serialize()).toString("base64"), signature: base58Encode(tx.signatures[0]!) };
}

/** 着いたが答えを渡さない。払い直させず、返金の道を言う。 */
async function landedWithoutAnswer(res: Response, error: string) {
  const body = (await res.json()) as Record<string, unknown> & { prepaid?: Record<string, unknown> };
  assert.equal(res.status, 409, JSON.stringify(body));
  assert.equal(body.error, error);
  assert.equal(body.charged, false);
  assert.equal(body.already_paid, true);
  assert.match(String(body.detail), /[Dd]o not pay again/);
  assert.ok(typeof body.message === "string" && body.message.length > 20, "message");
  assert.match(String(body.documentation), /^https:\/\/vet402\.com\//);
  for (const h of ["WWW-Authenticate", "PAYMENT-REQUIRED"]) assert.equal(res.headers.get(h), null, h);
  assert.equal(body.accepts, undefined);
  return body;
}

for (const lane of ["paid/check", "overage"] as const) {
  test(`${lane}: enough money arrived in another shape; it is kept for a refund of what was received, and no new terms are shown`, async () => {
    for (const [received, transfers] of [["2001", ["2001"]], ["2000", ["1000", "1000"]]] as const) {
      const w = world(lane);
      w.received = received;
      w.transfers = [...transfers];
      const header = await w.push();
      const body = await landedWithoutAnswer(await w.send(header), "transfer_checked_mismatch");
      assert.deepEqual([body.prepaid?.refund, body.prepaid?.amount], ["on_request", received]);
      assert.deepEqual([w.kept.length, w.kept[0]?.amountAtomic, w.kept[0]?.reason, w.kept[0]?.payer], [1, received, "transfer_checked_mismatch", "Payer"]);
      // 送り直しても行は 1 つ。
      await landedWithoutAnswer(await w.send(header), "transfer_checked_mismatch");
      assert.equal(w.kept.length, 1);
    }
  });

  test(`${lane}: the refund row could not be written; the same header writes it later`, async () => {
    const w = world(lane);
    w.received = "2001";
    w.transfers = ["2001"];
    w.keepDown = true;
    const header = await w.push();
    const body = await landedWithoutAnswer(await w.send(header), "transfer_checked_mismatch");
    assert.equal(body.prepaid?.status, "not_used_retry_same_payment");
    w.keepDown = false;
    await landedWithoutAnswer(await w.send(header), "transfer_checked_mismatch");
    assert.equal(w.kept.length, 1);
  });

  test(`${lane}: less than the price is a 402 as before, and an exact transfer returns the answer as before`, async () => {
    const w = world(lane);
    const ok = await w.send(await w.push());
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("X-Payment-Status"), "settled");
    w.received = "1999";
    w.transfers = ["1999"];
    const short = await w.send(await w.push());
    assert.deepEqual([short.status, ((await short.json()) as { error: string }).error], [402, "amount_mismatch_on_chain"]);
    assert.equal(w.kept.length, 0);
  });

  test(`${lane}: a payment that landed late is refused with a message, the documentation and the refund`, async () => {
    const w = world(lane);
    w.landedAheadSec = 400;
    await landedWithoutAnswer(await w.send(await w.push()), "payment_landed_late");
    assert.equal(w.kept[0]?.reason, "payment_landed_late");
  });

  test(`${lane}: the answer could not be made after the payment; the 503 has a message, the documentation and the refund`, async () => {
    for (const breaks of ["throw", "body"] as const) {
      const w = world(lane);
      w.answer = async () => {
        if (breaks === "throw") throw new Error("down");
        const res = new Response(JSON.stringify({ recommendation: "ALLOW", canonical_url: TARGET }), { status: 200 });
        res.text = async () => {
          throw new Error("body read failed");
        };
        return res;
      };
      const res = await w.send(await w.push());
      const body = (await res.json()) as Record<string, unknown> & { prepaid: { refund: string } };
      assert.equal(res.status, 503, JSON.stringify(body));
      assert.ok(typeof body.message === "string" && body.message.length > 20, breaks);
      assert.match(String(body.documentation), /^https:\/\/vet402\.com\//);
      assert.deepEqual([body.charged, body.already_paid, body.prepaid.refund], [false, true, "on_request"]);
      assert.equal(w.kept.length, 1);
    }
  });
}

test("paid/check pull: what vet402 broadcast landed in another shape; it is kept for a refund, on this request and on a resend", async () => {
  const w = world("paid/check");
  w.received = "2001";
  w.transfers = ["2001"];
  const { transaction, signature } = await signedTransfer();
  const header = await w.credential({ type: "transaction", transaction });
  for (let i = 0; i < 2; i++) {
    const body = await landedWithoutAnswer(await w.send(header), "transfer_checked_mismatch");
    assert.equal(body.prepaid?.transaction, signature);
  }
  assert.deepEqual([w.kept.length, w.kept[0]?.amountAtomic], [1, "2001"]);
});

test("paid/check pull: out of time on a transaction that already landed says that it was paid before", async () => {
  const w = world("paid/check");
  const { transaction, signature } = await signedTransfer();
  const header = await w.credential({ type: "transaction", transaction });
  // この要求は放送していない。同じ取引を別の要求が放送したかは読んでいないので、言い切らない。
  w.slowMs = 60_000;
  const unsent = (await (await w.send(header)).json()) as Record<string, unknown>;
  assert.deepEqual([unsent.error, unsent.charged, unsent.already_paid, w.landed.size], ["too_slow_retry", "unknown", undefined, 0]);
  assert.ok(typeof unsent.message === "string" && typeof unsent.documentation === "string");
  w.landed.add(signature);
  w.used.add(signature);
  const late = (await (await w.send(header)).json()) as Record<string, unknown>;
  assert.equal(late.error, "too_slow_retry", JSON.stringify(late));
  assert.deepEqual([late.charged, late.already_paid], [false, true]);
  // 答えを作れない時も、着地した支払いには「払い済み」と言う。
  w.slowMs = 0;
  w.answer = async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 });
  const down = (await (await w.send(header)).json()) as Record<string, unknown>;
  assert.deepEqual([down.charged, down.already_paid], [false, true]);
});
