// Generated golden bytes come from origin/main at ORIGIN_MAIN_COMMIT below.
// Run only inside a clean origin/main worktree (npm ci + npm run sdk:build):
//   ./node_modules/.bin/tsx tests/fixtures/solana-payment-origin-main-golden/generate-golden.mts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as web3 from "@solana/web3.js";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { buildSolanaPaymentTransaction, SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "../../../src/lib/observatory/sol402-payer.ts";
import { buildSvmPaymentTransaction } from "../../../packages/sdk/dist/svm-pay.js";
import {
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "../../../src/lib/observatory/spl-token-lite.ts";

const ORIGIN_MAIN_COMMIT = "e6f550c8b4fdb48fba205562820f8b3417ef12cf";

const FEE_PAYER_L1 = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const PAY_TO = "GqSs5L9aPWGJwyRQe35YKQaWMDPh3R1dMqfSEPhSgkM";
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const FIXED_MEMO = "0123456789abcdef0123456789abcdef";
const L1_PAYER_SEED_FILL = 7;
const L1_AMOUNT = "10000";
const SDK_AMOUNT = "250000";

const MPP_RECIPIENT = FEE_PAYER_L1;
const MPP_AMOUNT = 2000n;
const MPP_FEE_SPONSOR_SEED_FILL = 90;
const MPP_PAYER_SEED_FILL = 91;
const MPP_COMPUTE_UNIT_LIMIT = 200_000;

function payerFromSeedFill(fill: number): Keypair {
  return Keypair.fromSeed(new Uint8Array(32).fill(fill));
}

function l1Accept(amount: string) {
  return {
    scheme: "exact" as const,
    network: SOLANA_MAINNET_CAIP2,
    amount,
    asset: SOLANA_USDC_MINT,
    payTo: PAY_TO,
    extra: { feePayer: FEE_PAYER_L1 },
  };
}

/** Same shape as tests/mpp-fee-sponsor-1130.test.ts `sponsoredMessage` defaults on origin/main (fee-sponsored MPP pull). */
function buildMppFeeSponsoredPullPayerSignedTransaction(input: {
  feeSponsor: Keypair;
  payer: Keypair;
  recentBlockhash: string;
  recipient: string;
  amount: bigint;
}): VersionedTransaction {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const recipient = new PublicKey(input.recipient);
  const destAta = getAssociatedTokenAddressSync(mint, recipient, true);
  const sourceAta = getAssociatedTokenAddressSync(mint, input.payer.publicKey, true);

  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: MPP_COMPUTE_UNIT_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
    createTransferCheckedInstruction(sourceAta, mint, destAta, input.payer.publicKey, input.amount, 6),
  ];

  const message = new TransactionMessage({
    payerKey: input.feeSponsor.publicKey,
    recentBlockhash: input.recentBlockhash,
    instructions,
  }).compileToV0Message();

  const tx = new VersionedTransaction(message);
  tx.sign([input.payer]);
  return tx;
}

async function main() {
  const originalRandomBytes = crypto.randomBytes;
  crypto.randomBytes = ((size: number) => Buffer.from(FIXED_MEMO, "hex").subarray(0, size)) as typeof crypto.randomBytes;

  const l1Payer = payerFromSeedFill(L1_PAYER_SEED_FILL);
  const l1Built = await buildSolanaPaymentTransaction({
    accept: l1Accept(L1_AMOUNT),
    payer: l1Payer,
    recentBlockhash: BLOCKHASH,
  });

  const sdkPayer = l1Payer;
  const sdkAccept = l1Accept(SDK_AMOUNT);
  const { transaction: sdkTx, messageBytes: sdkMessageBytes } = buildSvmPaymentTransaction(web3, {
      accept: sdkAccept,
      payerAddress: sdkPayer.publicKey.toBase58(),
      recentBlockhash: BLOCKHASH,
      memo: FIXED_MEMO,
    },
  );
  sdkTx.sign([sdkPayer]);

  const mppFeeSponsor = payerFromSeedFill(MPP_FEE_SPONSOR_SEED_FILL);
  const mppPayer = payerFromSeedFill(MPP_PAYER_SEED_FILL);
  const mppTx = buildMppFeeSponsoredPullPayerSignedTransaction({
    feeSponsor: mppFeeSponsor,
    payer: mppPayer,
    recentBlockhash: BLOCKHASH,
    recipient: MPP_RECIPIENT,
    amount: MPP_AMOUNT,
  });

  crypto.randomBytes = originalRandomBytes;

  const golden = {
    originMainCommit: ORIGIN_MAIN_COMMIT,
    inputs: {
      feePayerL1: FEE_PAYER_L1,
      payTo: PAY_TO,
      blockhash: BLOCKHASH,
      fixedMemo: FIXED_MEMO,
      l1PayerSeedFill: L1_PAYER_SEED_FILL,
      l1Amount: L1_AMOUNT,
      sdkAmount: SDK_AMOUNT,
      mppRecipient: MPP_RECIPIENT,
      mppAmount: MPP_AMOUNT.toString(),
      mppFeeSponsorSeedFill: MPP_FEE_SPONSOR_SEED_FILL,
      mppPayerSeedFill: MPP_PAYER_SEED_FILL,
    },
    l1Sol402Payer: {
      payerAddress: l1Built.payerAddress,
      memo: l1Built.memo,
      signedTransactionB64: l1Built.transactionB64,
    },
    sdkBuildSvmPayment: {
      payerAddress: sdkPayer.publicKey.toBase58(),
      messageBytesB64: Buffer.from(sdkMessageBytes).toString("base64"),
      payerSignedTransactionB64: Buffer.from(sdkTx.serialize()).toString("base64"),
    },
    mppPullFeeSponsor: {
      feeSponsorAddress: mppFeeSponsor.publicKey.toBase58(),
      payerAddress: mppPayer.publicKey.toBase58(),
      payerSignedTransactionB64: Buffer.from(mppTx.serialize()).toString("base64"),
    },
  };

  const dir = path.dirname(fileURLToPath(import.meta.url));
  const outPath = path.join(dir, "golden.json");
  fs.writeFileSync(outPath, `${JSON.stringify(golden, null, 2)}\n`, "utf8");
  console.log(`wrote ${outPath} from origin/main ${ORIGIN_MAIN_COMMIT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});