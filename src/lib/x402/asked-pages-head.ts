// ============================================================
// The still-402 and timed-out pages share the head table, related links, and markdown helpers (HTML and .md).
// ============================================================
import { CHECK_SELLER } from "@/components/site/x402-answers";
import {
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_LIVE,
  AUTHORIZATION_STATE_HEAD_NOTE,
  AUTHORIZATION_STATE_UNUSED_LEAD,
} from "@/lib/x402-errors/commands";
import { SITE_URL } from "@/lib/site-url";
import { X402_PAYMENT_TIMEOUT_RETRY_PAGE } from "@/lib/x402/x402-payment-timeout-retry-sections";

export const ASKED_FULL_CHECK_HEADING = "Full check";
export const ASKED_FULL_CHECK_FRAGMENT = "full-check";

export {
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_LIVE,
  AUTHORIZATION_STATE_HEAD_NOTE,
  AUTHORIZATION_STATE_UNUSED_LEAD,
};

/** Authorization result rows for timeout and still-402 heads (finalized block). */
export const AUTHORIZATION_RESULT_TABLE_HEAD = ["Result (exact USDC payment on Base only)", "What to do"] as const;

const fullCheckMd = `[Full check](#${ASKED_FULL_CHECK_FRAGMENT})`;

export const AUTHORIZATION_RESULT_TABLE_ROWS: readonly (readonly string[])[] = [
  [
    "Ends in 1 (used or canceled)",
    `Do not sign again. A 1 alone does not show that the seller was paid. Look for the transfer in PAYMENT-RESPONSE or in the wallet's token transfers. If it is there, ask the seller for the content.`,
  ],
  [
    "Ends in 0, validBefore still ahead",
    `Do not sign a new payment, because the first one can still settle. Resend the same PAYMENT-SIGNATURE if you still want the content, or wait and run ${fullCheckMd}.`,
  ],
  [
    "Ends in 0, validBefore has passed",
    `Run ${fullCheckMd} with your payment. Sign a new one only after it says EXPIRED UNUSED.`,
  ],
  ["No result or bad shape", `This proves nothing. Do not sign again. Run ${fullCheckMd}.`],
];

/** Same rows as AUTHORIZATION_RESULT_TABLE_ROWS with plain-text Full check (HTML pages). */
export const AUTHORIZATION_RESULT_TABLE_ROWS_PLAIN: readonly (readonly string[])[] =
  AUTHORIZATION_RESULT_TABLE_ROWS.map(([a, b]) => [a, b.replace(/\[(.+?)\]\(#full-check\)/g, "$1")]);

const RELATED: readonly { path: string; label: string }[] = [
  { path: CHECK_SELLER.path, label: "Check an x402 API before paying" },
  { path: "/errors/x402-keeps-returning-402-after-payment", label: "I paid and got 402 again" },
  { path: X402_PAYMENT_TIMEOUT_RETRY_PAGE.path, label: "Payment timed out, safe to retry?" },
  { path: "/docs/wallet", label: "Give your AI app a wallet with limits" },
  { path: "/x402/refunds", label: "x402 refunds" },
];

export function askedPagesRelated(self: string): readonly { path: string; label: string }[] {
  return RELATED.filter((l) => l.path !== self);
}

export function markdownTable(head: readonly string[], rows: readonly (readonly string[])[]): string {
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");
}

export function askedPagesRelatedMarkdown(self: string): string {
  const links = askedPagesRelated(self).map((l) => `[${l.label}](${SITE_URL}${l.path})`);
  return `Related: ${links.join(" · ")}`;
}
