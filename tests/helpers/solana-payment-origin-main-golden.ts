import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type SolanaPaymentOriginMainGolden = {
  originMainCommit: string;
  inputs: {
    feePayerL1: string;
    payTo: string;
    blockhash: string;
    fixedMemo: string;
    l1PayerSeedFill: number;
    l1Amount: string;
    sdkAmount: string;
    mppRecipient: string;
    mppAmount: string;
    mppFeeSponsorSeedFill: number;
    mppPayerSeedFill: number;
  };
  l1Sol402Payer: {
    payerAddress: string;
    memo: string;
    signedTransactionB64: string;
  };
  sdkBuildSvmPayment: {
    payerAddress: string;
    messageBytesB64: string;
    payerSignedTransactionB64: string;
  };
  mppPullFeeSponsor: {
    feeSponsorAddress: string;
    payerAddress: string;
    payerSignedTransactionB64: string;
  };
};

let cache: SolanaPaymentOriginMainGolden | undefined;

export function loadSolanaPaymentOriginMainGolden(): SolanaPaymentOriginMainGolden {
  if (cache) return cache;
  const goldenPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../fixtures/solana-payment-origin-main-golden/golden.json",
  );
  cache = JSON.parse(fs.readFileSync(goldenPath, "utf8")) as SolanaPaymentOriginMainGolden;
  return cache;
}