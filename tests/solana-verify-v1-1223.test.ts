// ============================================================
// 2026-12-23: 支払いを確かめる道が Solana の version 1 の取引（SIMD-0385）を読めなかった。
//
// `maxSupportedTransactionVersion: 0` で問うと、RPC は v1 の取引を -32015 で断る。払った人の支払いを
// 「確かめられない」と返していた。ここでは読む側だけを直し、判定（金額・宛先・資産・失敗・使い回し）は
// v0 と v1 で同じ結果になることを、本番の配線（web3.js の Connection）を通して確かめる。
//
// 偽物は RPC のサーバーだけ。応答の形は 12/23 に公開 RPC で読んだ v1 の取引に合わせてある
// （transactionConfig があり、addressTableLookups と loadedAddresses が無い。accountKeys の source は全部 transaction）。
// 数値は JSON の number で返す。web3.js v3 が slot と blockTime を bigint に変える所も本物を通る。
// ============================================================
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { asRecentBlockhash } from "@/lib/chain/solana-pda";
import { SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { verifySolanaSettlement } from "@/lib/observatory/settlement-verify-solana";
import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";
import { PAID_CHECK_CHALLENGE_TTL_MS, resetPaidCheckFeePayerKeypairCache } from "@/lib/paid-check/config";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { buildMppSolanaChallenge } from "@/lib/paid-check/mpp-challenge";
import { base58Encode, prepareMppPullPayment, settleMppPullPayment, verifyMppPushPayment } from "@/lib/paid-check/mpp-verify";
import { classifyPaymentNetwork, readPaymentOnChain } from "@/lib/payment-proof/chain";
import { makeSolanaPayerOutgoingReader } from "@/lib/settlements/payer-outgoing-readers";
import { makeSolanaMemoReader, makeSolanaTransferReader } from "@/lib/settlements/recover-late";
import { keypairFromSeedFill } from "./helpers/solana-keypair";

const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const PAYEE = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const OTHER = "HFYkH6SUuXLvzGbuB76vJ8u76NG3X25wdd1A7mDM4cSw";
const OTHER_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const MEMO = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const SECRET = "test-mpp-secret-key-32bytes!!!!!";
const SLOT = 484_726_946;
const AMOUNT = "2000";
const SELLER = "https://api.example.org/x";
const SIG = base58Encode(new Uint8Array(64).fill(7));
const now = Date.now();
const BLOCK_TIME = Math.floor(now / 1000) - 5;

type Version = "legacy" | 0 | 1 | 2;
type Shape = {
  version: Version;
  amount?: string;
  /** 受け取る人。既定は PAYEE。 */
  to?: string;
  mint?: string;
  err?: unknown;
  /** 署名の状態には失敗を出さず、取引の meta だけを失敗にする。 */
  metaErrOnly?: unknown;
  memo?: string;
  blockTime?: number | null;
  noOwner?: boolean;
};

let payer: Keypair;
let server: Server;
let current: Shape | null = null;
let currentSig = SIG;
let landed = true;
const sent: string[] = [];
const askedVersions: unknown[] = [];
const envSnap = { ...process.env };

/** jsonParsed の getTransaction の応答（v1 は transactionConfig を持ち、アドレス表の欄を持たない）。 */
function rawTransaction(s: Shape) {
  const mint = s.mint ?? SOLANA_USDC_MINT;
  const to = s.to ?? PAYEE;
  const amount = s.amount ?? AMOUNT;
  const from = payer.publicKey.toBase58();
  const source = getAssociatedTokenAddressSync(new PublicKey(mint), payer.publicKey, true).toBase58();
  const destination = getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(to), true).toBase58();
  const ui = (v: bigint) => ({ amount: v.toString(), decimals: 6, uiAmount: Number(v) / 1e6, uiAmountString: String(Number(v) / 1e6) });
  const row = (accountIndex: number, owner: string, v: bigint) => ({
    accountIndex,
    mint,
    programId: TOKEN_PROGRAM,
    uiTokenAmount: ui(v),
    ...(s.noOwner ? {} : { owner }),
  });
  const moved = s.err ?? s.metaErrOnly ? 0n : BigInt(amount);
  const err = s.err ?? s.metaErrOnly ?? null;
  const key = (pubkey: string, signer: boolean, writable: boolean) => ({ pubkey, signer, source: "transaction", writable });
  return {
    slot: SLOT,
    blockTime: s.blockTime === undefined ? BLOCK_TIME : s.blockTime,
    version: s.version,
    meta: {
      computeUnitsConsumed: 6200,
      costUnits: 9000,
      err,
      fee: 5000,
      innerInstructions: [],
      logMessages: [],
      preBalances: [10_000_000, 2_039_280, 2_039_280, 1, 1, 1],
      postBalances: [9_995_000, 2_039_280, 2_039_280, 1, 1, 1],
      preTokenBalances: [row(1, from, 1_000_000n), row(2, to, 0n)],
      postTokenBalances: [row(1, from, 1_000_000n - moved), row(2, to, moved)],
      rewards: null,
      status: err === null ? { Ok: null } : { Err: err },
      ...(s.version === 0 ? { loadedAddresses: { readonly: [], writable: [] } } : {}),
    },
    transaction: {
      signatures: [currentSig],
      message: {
        accountKeys: [
          key(from, true, true),
          key(source, false, true),
          key(destination, false, true),
          key(mint, false, false),
          key(TOKEN_PROGRAM, false, false),
          key(MEMO_PROGRAM, false, false),
        ],
        recentBlockhash: BLOCKHASH,
        instructions: [
          {
            parsed: { info: { authority: from, destination, mint, source, tokenAmount: ui(BigInt(amount)) }, type: "transferChecked" },
            program: "spl-token",
            programId: TOKEN_PROGRAM,
            stackHeight: 1,
          },
          ...(s.memo ? [{ parsed: s.memo, program: "spl-memo", programId: MEMO_PROGRAM, stackHeight: 1 }] : []),
        ],
        ...(s.version === 0 ? { addressTableLookups: [] } : {}),
        ...(s.version === 1 ? { transactionConfig: { computeUnitLimit: 45_000, loadedAccountsDataSizeLimit: 65_536, priorityFee: 10 } } : {}),
      },
    },
  };
}

class RpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

function answer(method: string, params: unknown[]): unknown {
  const context = { apiVersion: "4.0.0", slot: SLOT + 40 };
  const err = current?.err ?? null;
  switch (method) {
    case "getGenesisHash":
      return GENESIS;
    case "getSlot":
      return SLOT + 40;
    case "getBlockTime":
      return Math.floor(now / 1000) + 3_600;
    case "getSignatureStatuses":
      return {
        context,
        value: [
          current && landed && (params[0] as string[])[0] === currentSig
            ? { slot: SLOT, confirmations: null, err, status: err === null ? { Ok: null } : { Err: err }, confirmationStatus: "finalized" }
            : null,
        ],
      };
    case "getFirstAvailableBlock":
      return 0;
    case "getSignaturesForAddress":
      if ((params[1] as { before?: string } | undefined)?.before) return [];
      return current && landed
        ? [{ signature: currentSig, slot: SLOT, err, memo: null, blockTime: current.blockTime === undefined ? BLOCK_TIME : current.blockTime, confirmationStatus: "finalized" }]
        : [];
    case "getTransaction": {
      if (!current || !landed || params[0] !== currentSig) return null;
      const max = (params[1] as { maxSupportedTransactionVersion?: number }).maxSupportedTransactionVersion;
      askedVersions.push(max);
      if (typeof current.version === "number" && (max === undefined || max < current.version)) {
        throw new RpcError(
          -32015,
          `Transaction version (${current.version}) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": ${current.version}`,
        );
      }
      return rawTransaction(current);
    }
    case "sendTransaction":
      sent.push(params[0] as string);
      landed = true;
      return currentSig;
    default:
      throw new RpcError(-32601, `unexpected method ${method}`);
  }
}

before(async () => {
  payer = await keypairFromSeedFill(91);
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const q = JSON.parse(body) as { id: unknown; method: string; params?: unknown[] };
      let out: Record<string, unknown>;
      try {
        out = { result: answer(q.method, q.params ?? []) };
      } catch (e) {
        out = { error: { code: e instanceof RpcError ? e.code : -32603, message: (e as Error).message } };
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, ...out }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  delete process.env.DATABASE_URL;
  delete process.env.PAID_CHECK_BASE_PAYTO;
  process.env.SOLANA_RPC_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.PAID_CHECK_SOLANA_RECIPIENT = PAYEE;
  process.env.MPP_SECRET_KEY = SECRET;
});
after(() => {
  server.closeAllConnections();
  server.close();
  for (const k of Object.keys(process.env)) if (!(k in envSnap)) delete process.env[k];
  Object.assign(process.env, envSnap);
});
beforeEach(() => {
  current = null;
  currentSig = SIG;
  landed = true;
  sent.length = 0;
  askedVersions.length = 0;
});

// ---- 各道を、本番の配線のまま呼ぶ ----

const settlement = (over: Partial<Parameters<typeof verifySolanaSettlement>[0]> = {}) =>
  verifySolanaSettlement({
    txHash: currentSig,
    network: SOLANA_MAINNET_CAIP2,
    expectedPayTo: PAYEE,
    expectedPayer: payer.publicKey.toBase58(),
    expectedAmountUnits: AMOUNT,
    expectedAuthNonce: MEMO,
    ...over,
  });

async function credential(payload: Record<string, string>, issuedAt = now): Promise<string> {
  const c = await buildMppSolanaChallenge({ recipient: PAYEE, secretKey: SECRET } as never, AMOUNT, issuedAt, ["push", "pull"] as never);
  const challenge = { id: c.id, realm: "vet402.com", method: "solana", intent: "charge", request: c.requestB64, expires: c.expires };
  return `Payment ${Buffer.from(JSON.stringify({ challenge, payload })).toString("base64url")}`;
}
const mppDeps = (used = new Set<string>()) => ({
  secretKey: SECRET,
  expectedAmount: AMOUNT,
  expectedRecipient: PAYEE,
  isSignatureUsed: async (s: string) => used.has(s),
  claimSignature: async (s: string) => (used.has(s) ? false : (used.add(s), true)),
});
const push = async () => verifyMppPushPayment(await credential({ type: "signature", signature: currentSig }), mppDeps());

const proof = () => {
  const n = classifyPaymentNetwork(SOLANA_MAINNET_CAIP2);
  assert.equal(n.kind, "supported");
  if (n.kind !== "supported") throw new Error("unreachable");
  return readPaymentOnChain(n.network, currentSig, payer.publicKey.toBase58(), undefined);
};

const window = () => ({ from: new Date(now - 600_000), to: new Date(now + 600_000), timeoutMs: 20_000 });
const late = () =>
  makeSolanaTransferReader()({ network: SOLANA_MAINNET_CAIP2, payer: payer.publicKey.toBase58(), payTo: PAYEE, ...window() } as never);
const memos = () => makeSolanaMemoReader()({ network: SOLANA_MAINNET_CAIP2, txHash: currentSig, payer: payer.publicKey.toBase58() } as never);
const outgoing = () => makeSolanaPayerOutgoingReader()({ network: SOLANA_MAINNET_CAIP2, payer: payer.publicKey.toBase58(), ...window() });

for (const version of ["legacy", 0, 1] as const) {
  const name = `version ${version}`;

  test(`${name}: 照合器は正しい支払いを通し、slot と時刻を number から作る`, async () => {
    current = { version, memo: MEMO };
    const r = await settlement();
    assert.equal(r.ok, true, r.ok ? "" : `${r.reason}: ${r.detail}`);
    if (!r.ok) return;
    assert.equal(r.blockTimestamp?.getTime(), BLOCK_TIME * 1000);
    assert.equal(r.blockNumber, BigInt(SLOT));
    assert.equal(r.confirmations, 40n);
  });

  test(`${name}: 照合器は金額・宛先・支払元・資産・失敗・別の購入の memo を断る`, async () => {
    const reason = async (s: Omit<Shape, "version">, over = {}) => {
      current = { version, memo: MEMO, ...s };
      const r = await settlement(over);
      return r.ok ? "ok" : r.reason;
    };
    assert.equal(await reason({ amount: "1999" }), "amount_mismatch");
    assert.equal(await reason({ to: OTHER }), "payee_mismatch");
    assert.equal(await reason({}, { expectedPayer: OTHER }), "payer_mismatch");
    assert.equal(await reason({ mint: OTHER_MINT }), "payee_mismatch");
    assert.equal(await reason({ err: { InstructionError: [0, { Custom: 1 }] } }), "tx_reverted");
    assert.equal(await reason({ metaErrOnly: { InstructionError: [0, { Custom: 1 }] } }), "tx_reverted");
    assert.equal(await reason({ memo: "another-purchase" }), "nonce_not_used");
    assert.equal(await reason({ memo: undefined }), "nonce_not_used");
    assert.equal(await reason({ noOwner: true }), "rpc_unavailable");
  });

  test(`${name}: MPP の push は正しい支払いを通す`, async () => {
    current = { version };
    assert.deepEqual(await push(), {
      signature: SIG,
      payer: payer.publicKey.toBase58(),
      amount: AMOUNT,
      recipient: PAYEE,
      network: SOLANA_MAINNET_CAIP2,
    });
  });

  test(`${name}: MPP の push は金額・宛先・資産・失敗・古い取引を断る`, async () => {
    const error = async (s: Omit<Shape, "version">) => {
      current = { version, ...s };
      const r = await push();
      return "error" in r ? r.error : "ok";
    };
    assert.equal(await error({ amount: "1999" }), "amount_mismatch_on_chain");
    assert.equal(await error({ amount: "2001" }), "transfer_checked_mismatch");
    assert.equal(await error({ to: OTHER }), "amount_mismatch_on_chain");
    assert.equal(await error({ mint: OTHER_MINT }), "amount_mismatch_on_chain");
    assert.equal(await error({ err: { InstructionError: [0, { Custom: 1 }] } }), "tx_failed");
    assert.equal(await error({ metaErrOnly: { InstructionError: [0, { Custom: 1 }] } }), "tx_failed");
    assert.equal(await error({ blockTime: Math.floor((now - PAID_CHECK_CHALLENGE_TTL_MS) / 1000) }), "tx_before_challenge");
    assert.equal(await error({ blockTime: null }), "tx_before_challenge");
  });

  test(`${name}: 1 つの取引の売上は 1 行（同じ取引の 2 回目も、同じ問いの答えを返す）`, async () => {
    current = { version };
    process.env.PROXY_HEADER_SOURCE = "generic";
    const used = new Set<string>();
    // x402_overage_payments is unique on tx (ON CONFLICT DO NOTHING), and a resend writes the same row again.
    const ledger = new Set<string>();
    const handlerDeps = {
      handleCheck: async () =>
        new Response(JSON.stringify({ canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW", reason_codes: ["l1_delivered"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      recordOverage: (async (r: { tx: string }) => void ledger.add(r.tx)) as never,
      mppVerifyDeps: () => mppDeps(used),
    };
    const ask = async () =>
      handlePaidCheck(
        new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
          // 版ごとに別の呼び手にする（1 人が 1 取引で受け取れる回数には上限がある）。
          headers: { Authorization: await credential({ type: "signature", signature: currentSig }), "x-real-ip": `caller-${version}` },
        }),
        handlerDeps as never,
      );
    assert.equal((await ask()).status, 200);
    assert.deepEqual([...used], [SIG]);
    const reads = askedVersions.length;
    const second = await ask();
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(askedVersions.length, reads + 1, "使い終わった署名も、鎖で確かめ直す");
    assert.equal(ledger.size, 1);

    // 同時に 2 件来ても、答えの直前の確保（claim）で売上は 1 行だけにする。
    used.clear();
    ledger.clear();
    const both = await Promise.all([ask(), ask()]);
    assert.equal(askedVersions.length, reads + 3, "2 件とも鎖まで読んだ");
    assert.deepEqual(both.map((r) => r.headers.get("X-Payment-Status")).sort(), ["already_settled", "settled"]);
    assert.equal(ledger.size, 1);
  });

  test(`${name}: payment-proof は動いた額・宛先を返し、失敗と別の資産を確認済みの支払いにしない`, async () => {
    current = { version };
    assert.deepEqual(await proof(), {
      state: "confirmed",
      block: String(SLOT),
      from: payer.publicKey.toBase58(),
      to: PAYEE,
      asset: SOLANA_USDC_MINT,
      amount: AMOUNT,
    });
    current = { version, to: OTHER, amount: "1999" };
    const other = await proof();
    assert.equal(other.to, OTHER);
    assert.equal(other.amount, "1999");
    current = { version, mint: OTHER_MINT };
    assert.equal((await proof()).amount, null);
    current = { version, err: { InstructionError: [0, { Custom: 1 }] } };
    assert.equal((await proof()).state, "failed");
    current = { version, metaErrOnly: { InstructionError: [0, { Custom: 1 }] } };
    assert.equal((await proof()).state, "failed");
  });

  test(`${name}: 遅れて届いた支払いの読み手は、正しい宛先の USDC だけを数える`, async () => {
    current = { version, memo: MEMO };
    assert.deepEqual(await late(), [
      { txHash: SIG, from: payer.publicKey.toBase58(), to: PAYEE, value: AMOUNT, blockTime: new Date(BLOCK_TIME * 1000).toISOString() },
    ]);
    assert.deepEqual(await memos(), [MEMO]);
    for (const s of [{ to: OTHER }, { mint: OTHER_MINT }, { err: { InstructionError: [0, "x"] } }, { metaErrOnly: { InstructionError: [0, "x"] } }]) {
      current = { version, ...s };
      assert.deepEqual(await late(), [], JSON.stringify(s));
    }
    current = { version, amount: "1999" };
    assert.equal((await late())?.[0]?.value, "1999");
  });

  test(`${name}: 払い手の送金の読み手は、払った USDC を 1 件返し、失敗と別の資産は返さない`, async () => {
    current = { version };
    const r = await outgoing();
    assert.deepEqual(r, {
      ok: true,
      transfers: [{ txHash: SIG, from: payer.publicKey.toBase58(), to: PAYEE, value: AMOUNT, blockTime: new Date(BLOCK_TIME * 1000).toISOString() }],
    });
    for (const s of [{ mint: OTHER_MINT }, { metaErrOnly: { InstructionError: [0, "x"] } }]) {
      current = { version, ...s };
      assert.deepEqual(await outgoing(), { ok: true, transfers: [] }, JSON.stringify(s));
    }
  });
}

test("まだ知らない version 2 は読まず、どの道も合格にしない", async () => {
  current = { version: 2, memo: MEMO };
  const s = await settlement();
  assert.equal(s.ok ? "ok" : s.reason, "rpc_unavailable");
  assert.deepEqual(await push(), { error: "solana_verify_failed" });
  assert.equal((await proof()).state, "unavailable");
  await assert.rejects(late());
  assert.equal(await memos(), null);
  await assert.rejects(outgoing());
  assert.ok(askedVersions.length > 0);
  assert.deepEqual([...new Set(askedVersions)], [1]);
});

// ---- 払い手が署名した取引を vet402 が流す道（pull） ----

async function signedPull(kind: 0 | 1, feePayer: Keypair, config?: { priorityFeeLamports?: bigint; computeUnitLimit?: number }) {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const m = new TransactionMessage({
    payerKey: feePayer.publicKey,
    recentBlockhash: asRecentBlockhash(BLOCKHASH),
    instructions: [
      ...(kind === 0 ? [ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 })] : []),
      createTransferCheckedInstruction(
        getAssociatedTokenAddressSync(mint, payer.publicKey, true),
        mint,
        getAssociatedTokenAddressSync(mint, new PublicKey(PAYEE), true),
        payer.publicKey,
        BigInt(AMOUNT),
        6,
      ),
    ],
  });
  const tx = new VersionedTransaction(kind === 1 ? m.compileToV1Message(config as never) : m.compileToV0Message());
  await tx.sign([payer]);
  return tx;
}
const b64 = (tx: VersionedTransaction) => Buffer.from(tx.serialize()).toString("base64");

test("pull: 払い手が手数料も持つ v1 の取引は、流したあと同じ検査を通る。金額が違えば断る", async () => {
  const tx = await signedPull(1, payer, { computeUnitLimit: 45_000 });
  const prepared = await prepareMppPullPayment(await credential({ type: "transaction", transaction: b64(tx) }), mppDeps());
  assert.ok(!("error" in prepared), JSON.stringify(prepared));
  assert.equal(prepared.signature, base58Encode(tx.signatures[0]!));

  currentSig = prepared.signature;
  landed = false;
  current = { version: 1 };
  const ok = await settleMppPullPayment(prepared, mppDeps(), Date.now() + 5_000, 10);
  assert.ok(!("error" in ok), JSON.stringify(ok));
  assert.deepEqual(sent, [b64(tx)]);

  current = { version: 1, amount: "1999" };
  const bad = await settleMppPullPayment(prepared, mppDeps(), Date.now() + 5_000, 10);
  assert.deepEqual(bad, { error: "amount_mismatch_on_chain", retryable: false });
});

// v1 は優先手数料を命令ではなく取引の頭（transactionConfig）に書く。命令だけを見る上限の検査は素通りになり、
// vet402 の手数料の鍵がいくらでも払わされる。肩代わりは v0 と legacy だけにする。
test("pull の手数料の肩代わりは v1 の取引に署名しない（優先手数料の上限を抜けさせない）", async () => {
  const sponsor = await keypairFromSeedFill(90);
  process.env.PAID_CHECK_MPP_PULL = "1";
  process.env.PAID_CHECK_MPP_FEE_SPONSOR = "1";
  process.env.PAID_CHECK_SOLANA_FEE_PAYER_SECRET = JSON.stringify(Array.from(sponsor.secretKey));
  resetPaidCheckFeePayerKeypairCache();
  try {
    const run = async (tx: VersionedTransaction) =>
      prepareMppPullPayment(await credential({ type: "transaction", transaction: b64(tx) }), mppDeps());
    const v0 = await run(await signedPull(0, sponsor));
    assert.ok(!("error" in v0), JSON.stringify(v0));
    assert.equal(v0.sponsored, true);
    for (const config of [{ priorityFeeLamports: 1_000_000_000n, computeUnitLimit: 45_000 }, { computeUnitLimit: 45_000 }]) {
      const tx = await signedPull(1, sponsor, config);
      assert.deepEqual(await run(tx), { error: "sponsored_tx_rejected:transaction_version" });
    }
  } finally {
    delete process.env.PAID_CHECK_MPP_PULL;
    delete process.env.PAID_CHECK_MPP_FEE_SPONSOR;
    delete process.env.PAID_CHECK_SOLANA_FEE_PAYER_SECRET;
    resetPaidCheckFeePayerKeypairCache();
  }
});
