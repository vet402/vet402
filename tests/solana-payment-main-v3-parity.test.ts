// HEAD (web3.js v3) must serialize the same payment bytes as committed golden.json from origin/main.
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/solana-payment-main-v3-parity.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as web3 from "@solana/web3.js";
// SDK dist types pin packages/sdk's web3.js (hoist can leave root on another patch).
import * as sdkWeb3 from "../packages/sdk/node_modules/@solana/web3.js";
import { buildSolanaPaymentTransaction, SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { buildSvmPaymentTransaction } from "../packages/sdk/dist/svm-pay.js";
import { createSplTokenLite } from "../packages/sdk/dist/spl-token-lite.js";
import { keypairFromSeedFill } from "./helpers/solana-keypair";
import { runSolanaWeb3V1Oracle } from "./helpers/solana-web3-v1-oracle.mjs";
import { loadSolanaPaymentOriginMainGolden } from "./helpers/solana-payment-origin-main-golden";
import { buildMppFeeSponsoredPullPayerSignedTransaction } from "./helpers/build-mpp-fee-sponsored-pull-fixture";

const golden = loadSolanaPaymentOriginMainGolden();
const { inputs } = golden;

function accept(amount: string) {
  return {
    scheme: "exact",
    network: SOLANA_MAINNET_CAIP2,
    amount,
    asset: SOLANA_USDC_MINT,
    payTo: inputs.payTo,
    extra: { feePayer: inputs.feePayerL1 },
  };
}

test("buildSolanaPaymentTransaction: signed wire bytes match origin/main golden", async (t) => {
  const original = crypto.randomBytes;
  t.after(() => {
    crypto.randomBytes = original;
  });
  crypto.randomBytes = ((size: number) => Buffer.from(inputs.fixedMemo, "hex").subarray(0, size)) as typeof crypto.randomBytes;

  const payer = await keypairFromSeedFill(inputs.l1PayerSeedFill);
  const built = await buildSolanaPaymentTransaction({
    accept: accept(inputs.l1Amount),
    payer,
    recentBlockhash: inputs.blockhash,
  });

  assert.equal(built.memo, golden.l1Sol402Payer.memo);
  assert.equal(built.payerAddress, golden.l1Sol402Payer.payerAddress);
  assert.equal(built.transactionB64, golden.l1Sol402Payer.signedTransactionB64);
});

test("buildSvmPaymentTransaction: message and payer-signed bytes match origin/main golden", async () => {
  const payer = sdkWeb3.Keypair.fromSeed(new Uint8Array(32).fill(inputs.l1PayerSeedFill));
  const { transaction, messageBytes } = buildSvmPaymentTransaction(sdkWeb3, {
    accept: accept(inputs.sdkAmount),
    payerAddress: payer.publicKey.toBase58(),
    recentBlockhash: inputs.blockhash,
    memo: inputs.fixedMemo,
  });
  await transaction.sign([payer]);

  assert.equal(
    Buffer.from(messageBytes).toString("base64"),
    golden.sdkBuildSvmPayment.messageBytesB64,
  );
  assert.equal(
    Buffer.from(transaction.serialize()).toString("base64"),
    golden.sdkBuildSvmPayment.payerSignedTransactionB64,
  );
  assert.equal(payer.publicKey.toBase58(), golden.sdkBuildSvmPayment.payerAddress);
});

test("MPP fee-sponsored pull: payer-signed wire bytes match origin/main golden", async () => {
  const feeSponsor = await keypairFromSeedFill(inputs.mppFeeSponsorSeedFill);
  const payer = await keypairFromSeedFill(inputs.mppPayerSeedFill);
  const tx = await buildMppFeeSponsoredPullPayerSignedTransaction({
    feeSponsor,
    payer,
    recentBlockhash: inputs.blockhash,
    recipient: inputs.mppRecipient,
    amount: BigInt(inputs.mppAmount),
  });

  assert.equal(feeSponsor.publicKey.toBase58(), golden.mppPullFeeSponsor.feeSponsorAddress);
  assert.equal(payer.publicKey.toBase58(), golden.mppPullFeeSponsor.payerAddress);
  assert.equal(
    Buffer.from(tx.serialize()).toString("base64"),
    golden.mppPullFeeSponsor.payerSignedTransactionB64,
  );
});

test("spl-token-lite on v3: ATA and TransferChecked bytes match @solana/spl-token via isolated web3 v1 oracle", async () => {
  const mint = new sdkWeb3.PublicKey(SOLANA_USDC_MINT);
  const lite = createSplTokenLite(sdkWeb3);
  const owners: string[] = [];
  for (let i = 0; i < 8; i++) {
    owners.push((await sdkWeb3.Keypair.generate()).publicKey.toBase58());
  }
  const oracleAtas = runSolanaWeb3V1Oracle({ op: "atas", mint: SOLANA_USDC_MINT, owners });
  for (let i = 0; i < owners.length; i++) {
    assert.equal(
      lite.getAssociatedTokenAddressSync(mint, new sdkWeb3.PublicKey(owners[i]!)).toBase58(),
      oracleAtas[i],
      owners[i],
    );
  }
  const owner = await sdkWeb3.Keypair.generate();
  const payTo = await sdkWeb3.Keypair.generate();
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