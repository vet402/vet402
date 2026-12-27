// 2026-12-23: MPP（Solana）の取引の署名は公開なので、第三者が先に自分の challenge に付けて送れる。
// それでも払った本人が答えを受け取れ、払い直させられず、1 つの取引が何回でも使える物にもならないことを確かめる。
// 払う側は本物の mppx のクライアント。mppx は 402 に条件があると自分で払い直す（既定で 3 回まで）。チェーンは偽物。
import { __setDbForTests } from "@/lib/db/client";
import { setPaymentCoreStoreModeForTest } from "@/lib/paid-check/route-store";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { Challenge, Credential, Method, z } from "mppx";
import { Mppx } from "mppx/client";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { handleKeylessDailyOveragePayment } from "@/lib/keyless-daily/overage-payment";
import { MPP_ANSWERS_PER_CALLER, MPP_ANSWERS_PER_TX, mppCheckRefusal } from "@/lib/paid-check/mpp-replay";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";
import { base58Encode } from "@/lib/paid-check/mpp-verify";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";

const RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const SECRET = "test-mpp-secret-key-32bytes!!!!!";
const PAYER_IP = "203.0.113.10";
const THIEF_IP = "198.51.100.66";
const A = "https://api.example.com/a";
const B = "https://api.example.com/b";

beforeEach(() => {
  process.env.PAID_CHECK_SOLANA_RECIPIENT = RECIPIENT;
  process.env.MPP_SECRET_KEY = SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.PAID_CHECK_MPP_PULL = "1";
  // x402 の条件も出る形（本番と同じ）で、断りに条件が残らないことを見る。
  process.env.PAID_CHECK_BASE_PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
});

type Lane = "paid/check" | "overage";
let serial = 0;

/** 1 つの入口・1 本の偽のチェーン・1 つの台帳。 */
function world(lane: Lane) {
  const w = {
    ahead: 0,
    failed: false,
    /** 署名 → 着地した時刻（秒）。 */
    landed: new Map<string, number>(),
    final: true,
    rpcDown: false,
    claimDown: false,
    status: 200,
    noVerdict: false,
    used: new Set<string>(),
    /** 返金の対象の行。open = 返金前、refunding = 返金の手続きに入った。 */
    unused: new Map<string, "open" | "refunding">(),
    usedUnreadable: false,
    amount: "2000",
    ledger: [] as string[],
    skipLedgerOnce: false,
    lateOnSend: 0,
    sent: 0,
    payments: 0,
    now: () => Date.now() + w.ahead,
    /** 誰かの財布から正しい額を送る。 */
    transfer: () => {
      const signature = `sig-${lane}-${process.pid}-${++serial}`;
      w.landed.set(signature, Math.floor(w.now() / 1000));
      return signature;
    },
    send: async (target: string, ip: string, authorization?: string, extraSearch = ""): Promise<Response> => {
      const path = lane === "overage" ? "/api/v1/decision" : "/api/v1/paid/check";
      const request = new NextRequest(`https://vet402.com${path}?url=${encodeURIComponent(target)}${extraSearch}`, {
        headers: { "x-real-ip": ip, "x-forwarded-for": ip, ...(authorization ? { authorization } : {}) },
      });
      const answer = async () =>
        new Response(
          JSON.stringify(w.status !== 200 ? { error: "temporarily_unavailable" } : w.noVerdict ? { not_in_catalog: true, recommendation: null } : { recommendation: "ALLOW", asked: target }),
          { status: w.status, headers: { "content-type": "application/json" } },
        );
      const record = (async (r: { tx: string }) => {
        if (w.skipLedgerOnce) {
          w.skipLedgerOnce = false;
          return;
        }
        if (!w.ledger.includes(r.tx)) w.ledger.push(r.tx);
      }) as never;
      const mppVerifyDeps = () => ({
        secretKey: SECRET,
        expectedAmount: "2000",
        expectedRecipient: RECIPIENT,
        nowMs: w.now,
        rpc: rpc as never,
        isSignatureUsed: async (s: string) => !w.usedUnreadable && w.used.has(s),
        takeUnusedPrepaid: async (s: string) => w.unused.get(s) === "open" && w.unused.delete(s),
        isUnusedPrepaid: async (s: string) => w.unused.has(s),
        claimSignature: async (s: string) => {
          if (w.claimDown) throw new Error("db down");
          return w.used.has(s) ? false : (w.used.add(s), true);
        },
      });
      if (lane === "overage") {
        return handleKeylessDailyOveragePayment(request, {}, "overage:decision", answer, {
          recordOverage: record,
          keepUnusedPrepaid: (async ({ signature }: { signature: string }) => {
            if (!w.used.has(signature)) w.unused.set(signature, "open");
            w.used.add(signature);
            return w.unused.get(signature) === "open";
          }) as never,
          mppVerifyDeps,
        });
      }
      return handlePaidCheck(request, {
        handleCheck: answer as never,
        recordOverage: record,
        mppVerifyDeps,
        keepUnusedPrepaid: (async ({ signature }: { signature: string }) => {
          if (!w.used.has(signature)) w.unused.set(signature, "open");
          w.used.add(signature);
          return w.unused.get(signature) === "open";
        }) as never,
      });
    },
    /** その人が自分で取った challenge に、署名を付けたヘッダ。 */
    credential: async (target: string, ip: string, payload: Record<string, string>) => {
      const unpaid = await w.send(target, ip);
      assert.equal(unpaid.status, 402);
      const challenge = Challenge.deserialize(unpaid.headers.get("WWW-Authenticate")!);
      return Credential.serialize({ challenge, payload } as never);
    },
  };
  const rpc = {
    getGenesisHash: async () => "x",
    sendRawTransaction: async (raw: Uint8Array) => {
      w.sent++;
      const signature = base58Encode(VersionedTransaction.deserialize(raw).signatures[0]!);
      if (w.landed.has(signature)) throw new Error("already processed");
      w.landed.set(signature, Math.floor(w.now() / 1000) + w.lateOnSend);
      return signature;
    },
    getSignatureStatus: async (s: string) => {
      if (w.rpcDown) throw new Error("rpc down");
      return { contextSlot: 1, value: w.landed.has(s) ? { err: w.failed ? { InstructionError: [0, { Custom: 1 }] } : null, confirmationStatus: w.final ? "finalized" : "processed", slot: 1 } : null };
    },
    getTransaction: async (s: string) => ({
      slot: 1,
      blockTime: w.landed.get(s),
      meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner: RECIPIENT, uiTokenAmount: { amount: w.amount } }] },
      tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: w.amount }],
    }),
  };
  return w;
}
type World = ReturnType<typeof world>;

/** 本物の mppx のクライアント。支払いは偽のチェーンへ。afterPay は、払ってからヘッダが届くまでの間に起きること。 */
function mppxPayer(w: World, afterPay: (signature: string) => Promise<void> = async () => {}) {
  const sent: string[] = [];
  const solana = Method.toClient(
    Method.from({
      name: "solana",
      intent: "charge",
      schema: {
        credential: { payload: z.object({ type: z.string(), signature: z.string() }) },
        request: z.object({ amount: z.string(), currency: z.string(), recipient: z.string() }),
      },
    } as never),
    {
      async createCredential({ challenge }: { challenge: unknown }) {
        w.payments++;
        const signature = w.transfer();
        await afterPay(signature);
        const header = Credential.serialize({ challenge, payload: { type: "signature", signature } } as never);
        sent.push(header);
        return header;
      },
    } as never,
  );
  const client = Mppx.create({
    polyfill: false,
    methods: [solana] as never,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(String(input instanceof Request ? input.url : input)).searchParams.get("url")!;
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      return w.send(target, PAYER_IP, headers.get("authorization") ?? undefined);
    }) as typeof fetch,
  });
  return { sent, get: (target: string) => client.fetch(`https://api.example.test/x?url=${encodeURIComponent(target)}`) };
}

async function got(res: Response, target: string, state: "settled" | "already_settled") {
  const body = (await res.json()) as { asked?: string };
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.asked, target);
  assert.equal(res.headers.get("X-Payment-Status"), state);
  assert.ok(res.headers.get("Payment-Receipt"));
}

/** 払い直しを誘わない断り。支払い条件はヘッダにも本文にも無い。 */
async function refusedWithoutTerms(res: Response, status: number, error: string) {
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(res.status, status, JSON.stringify(body));
  assert.equal(body.error, error);
  assert.equal(res.headers.get("WWW-Authenticate"), null);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
  assert.equal("accepts" in body || "asked" in body, false);
  assert.match(String(body.detail), /[Dd]o not pay again/);
  return body;
}

for (const lane of ["paid/check", "overage"] as const) {
  for (const [what, thiefAsks] of [["the same question", A], ["another question", B]] as const) {
    test(`${lane}: a stranger who sends the payer's transaction first, for ${what}, does not take the payer's answer`, async () => {
      const w = world(lane);
      const payer = mppxPayer(w, async (signature) => {
        await got(await w.send(thiefAsks, THIEF_IP, await w.credential(thiefAsks, THIEF_IP, { type: "signature", signature })), thiefAsks, "settled");
      });
      await got(await payer.get(A), A, "already_settled");
      assert.equal(w.payments, 1, "mppx paid once");
      assert.equal(w.ledger.length, 1, "one ledger row");
    });
  }

  test(`${lane}: a payer who lost the answer gets it again, ${MPP_ANSWERS_PER_CALLER} times in all, and is never asked to pay again`, async () => {
    const w = world(lane);
    const payer = mppxPayer(w);
    await got(await payer.get(A), A, "settled");
    for (let i = 1; i < MPP_ANSWERS_PER_CALLER; i++) {
      // 答えを作れなかった回は数えない。
      w.status = 503;
      assert.equal((await w.send(A, PAYER_IP, payer.sent[0])).status, 503);
      w.status = 200;
      await got(await w.send(A, PAYER_IP, payer.sent[0]), A, "already_settled");
    }
    await refusedWithoutTerms(await w.send(A, PAYER_IP, payer.sent[0]), 429, "resend_limit_reached");
    // 新しい challenge を取り直しても、回数は同じ取引で数える。
    const again = await w.credential(A, PAYER_IP, { type: "signature", signature: [...w.landed.keys()][0]! });
    await refusedWithoutTerms(await w.send(A, PAYER_IP, again), 429, "resend_limit_reached");
    assert.equal(w.payments, 1);
    assert.equal(w.ledger.length, 1);
  });

  test(`${lane}: one transaction does not answer a second question for the same caller`, async () => {
    const w = world(lane);
    const payer = mppxPayer(w);
    await got(await payer.get(A), A, "settled");
    await refusedWithoutTerms(await w.send(B, PAYER_IP, payer.sent[0]), 409, "payment_bound_to_another_request");
    // 元の問いが 1 回失敗しても、対象の縛りは外れない。
    w.status = 503;
    assert.equal((await w.send(A, PAYER_IP, payer.sent[0])).status, 503);
    w.status = 200;
    await refusedWithoutTerms(await w.send(B, PAYER_IP, payer.sent[0]), 409, "payment_bound_to_another_request");
    // 断られた後も、元の問いの答えは返る。
    await got(await w.send(A, PAYER_IP, payer.sent[0]), A, "already_settled");
  });

  test(`${lane}: other questions sent at the same moment by one caller get one question answered`, async () => {
    const w = world(lane);
    const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
    const targets = [A, B, B, B, `${A}/c`, `${A}/c`];
    const answers = await Promise.all(targets.map(async (t) => ((await (await w.send(t, PAYER_IP, header)).json()) as { asked?: string }).asked));
    assert.equal(new Set(answers.filter(Boolean)).size, 1, JSON.stringify(answers));
  });

  test(`${lane}: one transaction gives at most ${MPP_ANSWERS_PER_TX} answers, whoever asks`, async () => {
    const w = world(lane);
    const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
    for (let i = 0; i < MPP_ANSWERS_PER_TX; i++) assert.equal((await w.send(A, `192.0.2.${i % 25}`, header)).status, 200);
    await refusedWithoutTerms(await w.send(A, "192.0.2.200", header), 429, "resend_limit_reached");
    assert.equal(w.ledger.length, 1);
  });

  test(`${lane}: the answer comes back for 24 hours after the challenge expires, then 410`, async () => {
    const w = world(lane);
    const payer = mppxPayer(w);
    await got(await payer.get(A), A, "settled");
    w.ahead = 86_400_000;
    await got(await w.send(A, PAYER_IP, payer.sent[0]), A, "already_settled");
    w.ahead = 86_400_000 + 301_000;
    await refusedWithoutTerms(await w.send(A, PAYER_IP, payer.sent[0]), 410, "resend_window_over");
    // チェーンの読み先がもう取引を持っていなくても、使った記録があれば「払っていない」とは言わない。
    w.landed.clear();
    await refusedWithoutTerms(await w.send(A, PAYER_IP, payer.sent[0]), 410, "resend_window_over");
  });

  test(`${lane}: a payment made in time still buys its first answer after the challenge expired`, async () => {
    const w = world(lane);
    const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
    w.ahead = 3_600_000;
    await got(await w.send(A, PAYER_IP, header), A, "settled");
  });

  test(`${lane}: a kept challenge does not fit a later payment, and an expired one with no payment gets new terms`, async () => {
    const w = world(lane);
    const first = w.transfer();
    w.ahead = 600_000;
    const later = w.transfer();
    w.ahead = 0;
    const kept = await w.credential(A, THIEF_IP, { type: "signature", signature: later });
    const unpaid = await w.credential(A, PAYER_IP, { type: "signature", signature: "sig-never-landed" });
    const newer = await w.credential(A, THIEF_IP, { type: "signature", signature: first });
    w.ahead = 600_000;
    await refusedWithoutTerms(await w.send(A, THIEF_IP, kept), 409, "payment_landed_late");
    const res = await w.send(A, PAYER_IP, unpaid);
    assert.equal(res.status, 402);
    assert.equal((await res.json()).error, "challenge_expired");
    assert.ok(res.headers.get("WWW-Authenticate"));
    assert.equal((await w.send(A, THIEF_IP, newer)).status, 200);
  });

  test(`${lane}: a correct payment that landed too late is not asked to pay again, so mppx pays once`, async () => {
    const w = world(lane);
    const payer = mppxPayer(w, async (signature) => void w.landed.set(signature, Math.floor(w.now() / 1000) + 370));
    await refusedWithoutTerms(await payer.get(A), 409, "payment_landed_late");
    assert.equal(w.payments, 1, "mppx paid once");
    assert.equal(w.ledger.length, 0);
    // 額が違う取引は、遅くても今までどおり 402。
    w.amount = "1999";
    const wrong = await w.send(A, PAYER_IP, payer.sent[0]);
    assert.deepEqual([wrong.status, ((await wrong.json()) as { error: string }).error], [402, "amount_mismatch_on_chain"]);
  });

  test(`${lane}: a payment first shown more than 24 hours after its challenge expired gets 410 and no terms`, async () => {
    const w = world(lane);
    const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
    const unpaid = await w.credential(A, PAYER_IP, { type: "signature", signature: "sig-never-landed" });
    w.ahead = 86_400_000 + 301_000;
    await refusedWithoutTerms(await w.send(A, PAYER_IP, header), 410, "resend_window_over");
    assert.equal(w.ledger.length, 0);
    const res = await w.send(A, PAYER_IP, unpaid);
    assert.deepEqual([res.status, ((await res.json()) as { error: string }).error], [402, "challenge_expired"]);
  });

  test(`${lane}: when a payment record cannot be read, no answer is given`, async () => {
    const w = world(lane);
    const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
    await got(await w.send(A, PAYER_IP, header), A, "settled");
    w.usedUnreadable = true;
    await refusedWithoutTerms(await w.send(A, PAYER_IP, header), 503, "temporarily_unavailable");
    w.usedUnreadable = false;
    // 対象の記録だけが読めない。
    const down = () => {
      throw new Error("db down");
    };
    __setDbForTests({ insert: down, execute: down, select: down });
    setPaymentCoreStoreModeForTest("postgres");
    try {
      await refusedWithoutTerms(await w.send(A, PAYER_IP, header), 503, "temporarily_unavailable");
    } finally {
      __setDbForTests(null);
      setPaymentCoreStoreModeForTest(null);
    }
  });

  test(`${lane}: a transaction vet402 cannot see as final is not answered with new terms, so mppx pays once`, async () => {
    for (const fault of ["final", "rpcDown"] as const) {
      const w = world(lane);
      w[fault] = fault === "rpcDown";
      const payer = mppxPayer(w);
      const body = await refusedWithoutTerms(await payer.get(A), 503, "payment_pending");
      assert.equal(body.charged, "unknown");
      assert.equal(w.payments, 1, "mppx paid once");
      w[fault] = fault !== "rpcDown";
      await got(await w.send(A, PAYER_IP, payer.sent[0]), A, "settled");
    }
  });

  test(`${lane}: a transaction that failed on chain moved no money, so it gets payment terms`, async () => {
    const w = world(lane);
    w.failed = true;
    const res = await w.send(A, PAYER_IP, await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() }));
    assert.equal(res.status, 402);
    assert.ok(res.headers.get("WWW-Authenticate"));
    assert.equal(((await res.json()) as { error: string }).error, "tx_failed");
  });

  test(`${lane}: when the used-signature table cannot be read, the payer is told to send the same header again`, async () => {
    const w = world(lane);
    w.claimDown = true;
    const payer = mppxPayer(w);
    const body = await refusedWithoutTerms(await payer.get(A), 503, "temporarily_unavailable");
    assert.equal(body.charged, "unknown");
    assert.equal(w.payments, 1);
    w.claimDown = false;
    await got(await w.send(A, PAYER_IP, payer.sent[0]), A, "settled");
  });
}

test("paid/check: a question with no verdict uses nothing, so the payer can ask another one with the same payment", async () => {
  const w = world("paid/check");
  const payer = mppxPayer(w);
  w.noVerdict = true;
  const none = await payer.get(A);
  assert.equal(((await none.json()) as { charged: unknown }).charged, false);
  w.noVerdict = false;
  await got(await w.send(B, PAYER_IP, payer.sent[0]), B, "settled");
  assert.equal(w.payments, 1);
});

for (const fault of ["noVerdict", "status"] as const) {
  test(`overage: a stranger who sends the transaction for a question with no answer (${fault}) does not take the payer's answer`, async () => {
    const w = world("overage");
    const payer = mppxPayer(w, async (signature) => {
      const header = await w.credential(B, THIEF_IP, { type: "signature", signature });
      w[fault] = (fault === "status" ? 503 : true) as never;
      assert.equal((await w.send(B, THIEF_IP, header)).headers.get("X-Payment-Status"), "unused_prepaid");
      w[fault] = (fault === "status" ? 200 : false) as never;
    });
    await got(await payer.get(A), A, "settled");
    assert.equal(w.payments, 1);
    assert.equal(w.ledger.length, 1);
    assert.equal(w.unused.size, 0, "no refund is left for an answered payment");
    await got(await w.send(A, PAYER_IP, payer.sent[0]), A, "already_settled");
    assert.equal(w.ledger.length, 1);
  });
}

test("overage: a payment whose refund has started gives no answer as well", async () => {
  const w = world("overage");
  const payer = mppxPayer(w);
  w.status = 503;
  // 2 回目も、返金を申し出られると言う。
  for (const res of [await payer.get(A), await w.send(A, PAYER_IP, payer.sent[0])]) {
    assert.equal(((await res.json()) as { prepaid: { refund: string } }).prepaid.refund, "on_request");
  }
  w.status = 200;
  for (const s of w.unused.keys()) w.unused.set(s, "refunding");
  await refusedWithoutTerms(await w.send(A, PAYER_IP, payer.sent[0]), 409, "signature_reused");
  assert.equal(w.ledger.length, 0);
});

test("one transaction used on paid/check does not answer another question on the other route for the same caller", async () => {
  const w = world("paid/check");
  const other = world("overage");
  const signature = w.transfer();
  other.landed = w.landed;
  other.used = w.used;
  await got(await w.send(A, PAYER_IP, await w.credential(A, PAYER_IP, { type: "signature", signature })), A, "settled");
  const res = await other.send(B, PAYER_IP, await other.credential(B, PAYER_IP, { type: "signature", signature }));
  await refusedWithoutTerms(res, 409, "payment_bound_to_another_request");
});

// ---- pull: vet402 が放送する。放送の後は取引の全部が公開になる ----

async function signedTransfer(): Promise<{ transaction: string; signature: string }> {
  const payer = await Keypair.generate();
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(2000n, 1);
  data[9] = 6;
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: (await Keypair.generate()).publicKey.toBase58() as never,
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

test("paid/check pull: whoever is first, the payer gets the answer, and the transaction is sent once", async () => {
  for (const asPush of [false, true]) {
    const w = world("paid/check");
    const { transaction, signature } = await signedTransfer();
    const header = await w.credential(A, PAYER_IP, { type: "transaction", transaction });
    // 放送された後で、第三者が公開の取引から組み直して先に使う。
    w.landed.set(signature, Math.floor(w.now() / 1000));
    const thief = await w.credential(B, THIEF_IP, asPush ? { type: "signature", signature } : { type: "transaction", transaction });
    await got(await w.send(B, THIEF_IP, thief), B, "settled");
    const before = w.sent;
    await got(await w.send(A, PAYER_IP, header), A, "already_settled");
    w.ahead = 3_600_000;
    await got(await w.send(A, PAYER_IP, header), A, "already_settled");
    assert.equal(w.sent, before, "a used transaction is not sent again");
    assert.equal(w.ledger.length, 1);
    await refusedWithoutTerms(await w.send(B, PAYER_IP, header), 409, "payment_bound_to_another_request");
    w.ahead = 86_400_000 + 301_000;
    await refusedWithoutTerms(await w.send(A, PAYER_IP, header), 410, "resend_window_over");
  }
});

test("paid/check pull: a landed payment first shown after 24 hours, or landed late, gets no terms", async () => {
  for (const [landedAfter, status, error, ahead] of [[0, 410, "resend_window_over", 86_400_000 + 301_000], [370, 409, "payment_landed_late", 600_000]] as const) {
    const w = world("paid/check");
    const { transaction, signature } = await signedTransfer();
    const header = await w.credential(A, PAYER_IP, { type: "transaction", transaction });
    w.landed.set(signature, Math.floor(w.now() / 1000) + landedAfter);
    w.ahead = ahead;
    await refusedWithoutTerms(await w.send(A, PAYER_IP, header), status, error);
    assert.equal(w.sent, 0);
  }
});

test("paid/check pull: a broadcast that lands late returns 409 without payment terms", async () => {
  const w = world("paid/check");
  const { transaction } = await signedTransfer();
  const header = await w.credential(A, PAYER_IP, { type: "transaction", transaction });
  w.lateOnSend = 370;
  await refusedWithoutTerms(await w.send(A, PAYER_IP, header), 409, "payment_landed_late");
  assert.equal(w.sent, 1);
  assert.equal(w.ledger.length, 0);
});

test("MPP money-moved errors never offer payment terms (tx_failed still does)", () => {
  const h = {};
  const noTerms = [
    "resend_window_over",
    "payment_landed_late",
    "tx_not_confirmed",
    "tx_not_found",
    "solana_verify_failed",
    "solana_rpc_unconfigured",
  ] as const;
  for (const error of noTerms) assert.ok(mppCheckRefusal(error, h), error);
  const still402 = ["tx_failed", "amount_mismatch_on_chain", "challenge_expired", "broadcast_failed"] as const;
  for (const error of still402) assert.equal(mppCheckRefusal(error, h), null, error);
});

test("overage: the answer slot is released when the response body cannot be read", async () => {
  const w = world("overage");
  const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
  let failText = true;
  const origText = Response.prototype.text;
  Response.prototype.text = async function (this: Response) {
    if (failText && this.status === 200) {
      failText = false;
      throw new Error("body read failed");
    }
    return origText.call(this);
  };
  try {
    const first = await w.send(A, PAYER_IP, header);
    assert.notEqual(first.status, 200);
    await got(await w.send(A, PAYER_IP, header), A, "settled");
  } finally {
    Response.prototype.text = origText;
  }
});

test("a resend calls record again when the first success skipped ledger write", async () => {
  for (const lane of ["paid/check", "overage"] as const) {
    const w = world(lane);
    const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
    w.skipLedgerOnce = true;
    await got(await w.send(A, PAYER_IP, header), A, "settled");
    assert.equal(w.ledger.length, 0, lane);
    await got(await w.send(A, PAYER_IP, header), A, "already_settled");
    assert.equal(w.ledger.length, 1, lane);
  }
});

test("paid/check: an extra query parameter on the same seller does not bind the payment to another request", async () => {
  const w = world("paid/check");
  const header = await w.credential(A, PAYER_IP, { type: "signature", signature: w.transfer() });
  await got(await w.send(A, PAYER_IP, header), A, "settled");
  await got(await w.send(A, PAYER_IP, header, "&x=1"), A, "already_settled");
});

test("paid/check: different seller query parameters bind to different answer targets", async () => {
  const w = world("paid/check");
  const sellerA = "https://api.example.com/item?id=1";
  const sellerB = "https://api.example.com/item?id=2";
  const header = await w.credential(sellerA, PAYER_IP, { type: "signature", signature: w.transfer() });
  await got(await w.send(sellerA, PAYER_IP, header), sellerA, "settled");
  await refusedWithoutTerms(await w.send(sellerB, PAYER_IP, header), 409, "payment_bound_to_another_request");
});

test("paid/check pull: body read failure does not broadcast the transaction", async () => {
  const w = world("paid/check");
  const { transaction } = await signedTransfer();
  const header = await w.credential(A, PAYER_IP, { type: "transaction", transaction });
  let failText = true;
  const origText = Response.prototype.text;
  Response.prototype.text = async function (this: Response) {
    if (failText && this.status === 200) {
      failText = false;
      throw new Error("body read failed");
    }
    return origText.call(this);
  };
  try {
    const before = w.sent;
    assert.notEqual((await w.send(A, PAYER_IP, header)).status, 200);
    assert.equal(w.sent, before, "pull must not broadcast when the answer body cannot be read");
    await got(await w.send(A, PAYER_IP, header), A, "settled");
  } finally {
    Response.prototype.text = origText;
  }
});

test("paid/check pull: a transaction that never landed is not sent after its challenge expired", async () => {
  const w = world("paid/check");
  const { transaction } = await signedTransfer();
  const header = await w.credential(A, PAYER_IP, { type: "transaction", transaction });
  w.ahead = 600_000;
  const res = await w.send(A, PAYER_IP, header);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).error, "challenge_expired");
  assert.equal(w.sent, 0);
  assert.equal(w.landed.size, 0);
});
