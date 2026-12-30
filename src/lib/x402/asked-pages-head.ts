// ============================================================
// Four asked-pages share head tables, related links, and markdown helpers (HTML and .md).
// ============================================================
import { CHECK_SELLER } from "@/components/site/x402-answers";
import {
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_LIVE,
  AUTHORIZATION_STATE_HEAD_NOTE,
  AUTHORIZATION_STATE_UNUSED_LEAD,
} from "@/lib/x402-errors/commands";
import { WALLET_LIMITS_CHANGE, WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";
import { CLAUDE_CURSOR_SETUP_CLAUDE, CLAUDE_CURSOR_SETUP_CURSOR } from "@/lib/x402/claude-cursor-spending-limit-sections";
import { SITE_URL } from "@/lib/site-url";
import { USDC_BASE_MAINNET } from "@/lib/x402/check-a-seller-sections";
import { CLAUDE_CURSOR_SPENDING_LIMIT_PAGE } from "@/lib/x402/claude-cursor-spending-limit-sections";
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

/** Two sentences at the top of check-a-seller (each 25 words or fewer). */
export const CHECK_SELLER_HEAD_LEAD = [
  "Call the seller once with no payment header and read PAYMENT-REQUIRED from the 402.",
  "Run the vet402 check on the same URL. Read recommendation and verified_terms.",
] as const;

export const CHECK_SELLER_HEAD_CHECK_NOTE =
  "verified_terms is the terms from the last purchase whose delivery vet402 confirmed.";

export const CHECK_SELLER_FIELD_TABLE_HEAD = ["402 field", "What to read", "If it does not match"] as const;

export const CHECK_SELLER_FIELD_TABLE_ROWS: readonly (readonly string[])[] = [
  ["resource.url", "Same URL you called", "Do not pay"],
  [
    "network",
    "Your wallet's network. eip155:84532 is Base Sepolia, a test network",
    "Pick another offer, or do not pay",
  ],
  ["asset", `Official USDC on that network (Base ${USDC_BASE_MAINNET})`, "Do not pay"],
  [
    "amount",
    "Token units in the 402. On Base USDC: amount ÷ 10^6 = USDC (for example 1000 ÷ 10^6 = 0.001 USDC)",
    "Do not pay if higher than verified_terms",
  ],
  [
    "payTo",
    "Recipient in the 402. Compare to the address the seller publishes on their site or in docs. Open basescan.org/address/<payTo> on Base to see recent inflows",
    "Do not pay if different from verified_terms",
  ],
  ["scheme", "Payment scheme in the 402 (exact is the usual case)", "Do not pay if different from verified_terms"],
  ["verified_terms", "Terms from the last purchase whose delivery vet402 confirmed", "Compare field by field with the 402"],
  ["verified_terms (null)", "No delivered terms on record (for example on XRPL)", "Hold the payment and ask your user"],
  ["not_in_catalog (true)", "vet402 shows no catalog record for this URL", "Hold the payment and ask your user"],
];

/** Authorization result rows for timeout and still-402 heads (finalized block). */
export const AUTHORIZATION_RESULT_TABLE_HEAD = ["RPC result on finalized block", "What to do"] as const;

const fullCheckMd = `[Full check](#${ASKED_FULL_CHECK_FRAGMENT})`;

export const AUTHORIZATION_RESULT_TABLE_ROWS: readonly (readonly string[])[] = [
  [
    "Ends in 1 (used or canceled)",
    `Do not sign again. Use PAYMENT-RESPONSE or ${fullCheckMd} if you need whether money moved. Ask the seller for what you paid for.`,
  ],
  [
    "Ends in 0, validBefore still ahead",
    `Do not sign from this script alone. Resend the same PAYMENT-SIGNATURE or wait, then run ${fullCheckMd} with your payer and nonce.`,
  ],
  [
    "Ends in 0, block time past validBefore",
    `When payer and nonce match your payment, run ${fullCheckMd} before a new signature.`,
  ],
  ["No result or bad shape", `Do not pay. Run ${fullCheckMd}.`],
];

/** Same rows as AUTHORIZATION_RESULT_TABLE_ROWS with plain-text Full check (HTML pages). */
export const AUTHORIZATION_RESULT_TABLE_ROWS_PLAIN: readonly (readonly string[])[] =
  AUTHORIZATION_RESULT_TABLE_ROWS.map(([a, b]) => [a, b.replace(/\[(.+?)\]\(#full-check\)/g, "$1")]);

export const CLAUDE_CURSOR_LIMIT_TABLE_HEAD = ["Limit", "What it does"] as const;

export const CLAUDE_CURSOR_SETUP_TABLE_HEAD = ["App", "Setup command"] as const;

export const CLAUDE_CURSOR_SETUP_TABLE_ROWS: readonly (readonly string[])[] = [
  ["Claude Code", CLAUDE_CURSOR_SETUP_CLAUDE],
  ["Cursor", CLAUDE_CURSOR_SETUP_CURSOR],
];

export const CLAUDE_CURSOR_LIMIT_TABLE_ROWS: readonly (readonly string[])[] = [
  ["Per payment", "$0.50"],
  ["Per 24 hours", "$2"],
  ["When a call would cross a limit", "The server refuses before it signs."],
  ["Lower the caps", WALLET_LIMITS_CHANGE.replace(/^For lower limits, /, "")],
  ["Remove the wallet from apps", `${WALLET_SETUP_COMMAND} --remove`],
];

const RELATED: readonly { path: string; label: string }[] = [
  { path: CHECK_SELLER.path, label: "Check an x402 API before paying" },
  { path: "/errors/x402-keeps-returning-402-after-payment", label: "I paid and got 402 again" },
  { path: CLAUDE_CURSOR_SPENDING_LIMIT_PAGE.path, label: "Claude or Cursor spending limit" },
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