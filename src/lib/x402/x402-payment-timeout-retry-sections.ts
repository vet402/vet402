// ============================================================
// /x402/x402-payment-timed-out-retry（HTML と .md が同じ文を使う）。
// 入口: X402_PAYMENT_TIMEOUT_RETRY_*。確かめ方は /errors と同じ AUTHORIZATION_CHECK・AFTER_PAY_CHECK。
// ============================================================
import { AUTHORIZATION_CHECK, AFTER_PAY_CHECK } from "@/lib/x402-errors/commands";
import { TIMED_OUT_TEXT } from "@/lib/x402-errors/shared-text";
import { SITE_URL } from "@/lib/site-url";

export const X402_PAYMENT_TIMEOUT_RETRY_PUBLISHED = "2026-12-30";

const QUESTION = "An x402 payment timed out. Is it safe to retry?";

export const X402_PAYMENT_TIMEOUT_RETRY_PAGE = {
  path: "/x402/x402-payment-timed-out-retry",
  h1: QUESTION,
  title: QUESTION,
  description:
    "A timeout does not show the payment failed. Check PAYMENT-RESPONSE or the signed payment on chain before you sign again.",
  lead: [
    "Do not sign again because the HTTP call timed out.",
    "If you still want the content, resend the same request with the same PAYMENT-SIGNATURE, URL, method, and body. The same exact EIP-3009 signature cannot settle twice on chain. If the seller refuses a resend, ask the seller.",
    "The quick check below is only for exact EIP-3009 USDC on Base mainnet. For other EVM chains, Permit2, Circle Gateway and Solana, use Full check.",
  ] as const,
  fullCheckIntro:
    "Paste PAYMENT-SIGNATURE into the authorization check to read the other EVM networks too. Solana has its own check below.",
  sections: {
    same: {
      title: "When resending the same signed payment is safe",
      body:
        "Sending the same PAYMENT-SIGNATURE again does not take USDC twice for EIP-3009 exact USDC payments. The token accepts each nonce once. Do this only while you still want the answer and trust the terms, because the first send may not have settled yet.",
    },
    new: {
      title: "When signing again can pay twice",
      body:
        "Signing a new payment for the same job can pay twice if the first signature also settles. Many clients do this on timeout without saying so. Turn off automatic retries around the paying call, or keep one record of what you signed.",
    },
    results: {
      title: "What the authorization check prints",
      body: TIMED_OUT_TEXT.order,
    },
    vet402: {
      title: "Optional: ask vet402 about a transaction hash",
      body: `If you already have a transaction hash from PAYMENT-RESPONSE or your wallet, POST ${SITE_URL}/api/v1/after-pay with network, transaction and url. It needs no key. None of its answers mean you may sign a new payment. Fields: ${SITE_URL}/docs/after-payment.`,
    },
  },
} as const;

export const TIMEOUT_AUTHORIZATION_CHECK = AUTHORIZATION_CHECK;

export const TIMEOUT_AFTER_PAY_CHECK = AFTER_PAY_CHECK;

export const TIMEOUT_RESULT_ROWS = TIMED_OUT_TEXT.results;