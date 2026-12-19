// origin/main（web3.js v1）と HEAD（v3）で同じ入力の決済 tx 直列化が一致するか見る。
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/solana-payment-main-v3-parity.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as web3 from "@solana/web3.js";
import { buildSolanaPaymentTransaction, SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { buildSvmPaymentTransaction } from "../packages/sdk/dist/svm-pay.js";
import { createSplTokenLite } from "../packages/sdk/dist/spl-token-lite.js";
import { keypairFromSeedFill } from "./helpers/solana-keypair";
import { runSolanaWeb3V1Oracle } from "./helpers/solana-web3-v1-oracle.mjs";

const FEE_PAYER = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const PAY_TO = "GqSs5L9aPWGJwyRQe35YKQaWMDPh3R1dMqfSEPhSgkM";
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const FIXED_MEMO = "0123456789abcdef0123456789abcdef";
const PAYER_SEED_FILL = 7;

function accept(amount = "10000") {
  return {
    scheme: "exact",
    network: SOLANA_MAINNET_CAIP2,
    amount,
    asset: SOLANA_USDC_MINT,
    payTo: PAY_TO,
    extra: { feePayer: FEE_PAYER },
  };
}

test("buildSolanaPaymentTransaction: signed wire bytes match origin/main (v1) for fixed keys, blockhash, amount, memo", async (t) => {
  const original = crypto.randomBytes;
  t.after(() => {
    crypto.randomBytes = original;
  });
  crypto.randomBytes = ((size: number) => Buffer.from(FIXED_MEMO, "hex").subarray(0, size)) as typeof crypto.randomBytes;

  const payer = await keypairFromSeedFill(PAYER_SEED_FILL);
  const built = await buildSolanaPaymentTransaction({
    accept: accept(),
    payer,
    recentBlockhash: BLOCKHASH,
  });
  assert.equal(built.memo, FIXED_MEMO);

  const v1 = runSolanaWeb3V1Oracle({
    op: "buildSolanaPayment",
    accept: accept(),
    payerSeedFill: PAYER_SEED_FILL,
    recentBlockhash: BLOCKHASH,
    memo: FIXED_MEMO,
  });

  const v3Bytes = [...web3.VersionedTransaction.deserialize(Buffer.from(built.transactionB64, "base64")).serialize()];
  assert.deepEqual(v3Bytes, v1.signedBytes, "signed serialized tx must match main (v1)");
  assert.equal(built.payerAddress, v1.payerAddress);
});

test("buildSvmPaymentTransaction: message bytes match origin/main (v1) before client sign", async () => {
  const payer = await keypairFromSeedFill(PAYER_SEED_FILL);
  const acc = accept("250000");
  const { messageBytes } = buildSvmPaymentTransaction(web3, {
    accept: acc,
    payerAddress: payer.publicKey.toBase58(),
    recentBlockhash: BLOCKHASH,
    memo: FIXED_MEMO,
  });
  const v1 = runSolanaWeb3V1Oracle({
    op: "buildSvmPayment",
    accept: acc,
    payerAddress: payer.publicKey.toBase58(),
    recentBlockhash: BLOCKHASH,
    memo: FIXED_MEMO,
  });
  assert.deepEqual([...messageBytes], v1.messageBytes);
});

test("spl-token-lite on v3: ATA and TransferChecked bytes match @solana/spl-token via isolated web3 v1 oracle", async () => {
  const mint = new web3.PublicKey(SOLANA_USDC_MINT);
  const lite = createSplTokenLite(web3);
  const owners: string[] = [];
  for (let i = 0; i < 8; i++) {
    owners.push((await web3.Keypair.generate()).publicKey.toBase58());
  }
  const oracleAtas = runSolanaWeb3V1Oracle({ op: "atas", mint: SOLANA_USDC_MINT, owners });
  for (let i = 0; i < owners.length; i++) {
    assert.equal(
      lite.getAssociatedTokenAddressSync(mint, new web3.PublicKey(owners[i]!)).toBase58(),
      oracleAtas[i],
      owners[i],
    );
  }
  const owner = await web3.Keypair.generate();
  const payTo = await web3.Keypair.generate();
  const liteIx = lite.createTransferCheckedInstruction(
    lite.getAssociatedTokenAddressSync(mint, owner.publicKey),
    mint,
    lite.getAssociatedTokenAddressSync(mint, payTo.publicKey),
    owner.publicKey,
    20_000n,
    6,
  );
  const oracleIx = runSolanaWeb3V1Oracle({
    op: "transferCheckedBytes",
    mint: SOLANA_USDC_MINT,
    owner: owner.publicKey.toBase58(),
    payTo: payTo.publicKey.toBase58(),
    amount: "20000",
    decimals: 6,
  });
  assert.equal(liteIx.programId.toBase58(), oracleIx.programId);
  assert.deepEqual(
    liteIx.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    oracleIx.keys,
  );
  assert.deepEqual([...liteIx.data], oracleIx.data);
});