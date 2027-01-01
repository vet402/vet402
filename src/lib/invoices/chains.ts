// ============================================================
// 請求を受けられる網と、その USDC。名前は USDC の EIP-712 の name（2027-01-01 に両方の契約から読んだ値。版はどちらも "2"）。
// ============================================================
import { USDC } from "@/lib/x402/base-usdc";

export type InvoiceChain = { chainId: number; usdc: string; usdcName: string; label: string; txUrl: string };

export const INVOICE_CHAINS: Readonly<Record<string, InvoiceChain>> = {
  "eip155:8453": { chainId: 8453, usdc: USDC.toLowerCase(), usdcName: "USD Coin", label: "Base", txUrl: "https://basescan.org/tx/" },
  "eip155:84532": {
    chainId: 84532,
    usdc: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
    usdcName: "USDC",
    label: "Base Sepolia (test network)",
    txUrl: "https://sepolia.basescan.org/tx/",
  },
};
