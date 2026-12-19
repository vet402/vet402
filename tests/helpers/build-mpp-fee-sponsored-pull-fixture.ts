import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { asRecentBlockhash } from "@/lib/chain/solana-pda";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";

const MPP_COMPUTE_UNIT_LIMIT = 200_000;

/**
 * Payer-signed MPP pull tx with fee sponsorship (fee payer is account 0).
 * Matches origin/main `tests/mpp-fee-sponsor-1130.test.ts` `sponsoredMessage` defaults.
 */
export async function buildMppFeeSponsoredPullPayerSignedTransaction(input: {
  feeSponsor: Keypair;
  payer: Keypair;
  recentBlockhash: string;
  recipient: string;
  amount: bigint;
}): Promise<VersionedTransaction> {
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
    recentBlockhash: asRecentBlockhash(input.recentBlockhash),
    instructions,
  }).compileToV0Message();

  const tx = new VersionedTransaction(message);
  await tx.sign([input.payer]);
  return tx;
}