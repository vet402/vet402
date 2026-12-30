// ============================================================
// check-a-seller, still-402, and timed-out pages share related links and markdown helpers (HTML and .md).
// ============================================================
import { CHECK_SELLER } from "@/components/site/x402-answers";
import {
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_LIVE,
  AUTHORIZATION_STATE_HEAD_NOTE,
  AUTHORIZATION_STATE_UNUSED_LEAD,
} from "@/lib/x402-errors/commands";
import { USDC_BASE_MAINNET } from "@/lib/x402/check-a-seller-sections";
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

/** Two sentences at the top of check-a-seller (each 25 words or fewer). */
export const CHECK_SELLER_HEAD_LEAD = [
  "Call the seller once with no payment header and read PAYMENT-REQUIRED from the 402.",
  "Run the vet402 check on the same URL. Read recommendation and verified_terms.",
] as const;

export const CHECK_SELLER_HEAD_CHECK_NOTE =
  "verified_terms is the terms from the last purchase whose delivery vet402 confirmed. vet402 cannot turn a do not pay row in the table into pay.";

export const CHECK_SELLER_FIELD_TABLE_HEAD = ["402 field", "What to read", "If it does not match"] as const;

export const CHECK_SELLER_FIELD_TABLE_ROWS: readonly (readonly string[])[] = [
  ["resource.url", "Same https host and path as the URL you called. Many sellers leave out the query string (?q=...), and that alone is fine", "Do not pay"],
  [
    "network",
    "Your wallet's network. eip155:8453 is Base mainnet. eip155:84532 is Base Sepolia, a test network",
    "Pick another offer, or do not pay",
  ],
  ["asset", `Official USDC on that network (Base ${USDC_BASE_MAINNET}), or another stablecoin your user chose`, "Do not pay"],
  [
    "amount",
    "Token units in the 402. On Base USDC: amount ÷ 10^6 = USDC (for example 1000 ÷ 10^6 = 0.001 USDC). Convert to USDC first, then compare to the price the seller lists. Compare raw units only with verified_terms on the same network. Section 5 lists the networks whose units differ",
    "Do not pay if higher than the listed price or verified_terms",
  ],
  [
    "payTo",
    "Recipient in the 402. Compare to the address the seller publishes on their site or in docs. When the seller publishes no address, ask your user. basescan.org/address/<payTo> shows recent inflows on Base. That is not proof the seller delivered to you",
    "Do not pay if different from the address the seller publishes, or from verified_terms",
  ],
  ["scheme", "Payment scheme in the 402 (exact is the usual case)", "Do not pay if different from verified_terms"],
  ["verified_terms", "Terms from the last purchase whose delivery vet402 confirmed", "Compare field by field with the 402"],
  ["verified_terms (null)", "No delivered terms on record (for example on XRPL)", "Follow NO RECORD in step 3"],
  ["not_in_catalog (true)", "vet402 shows no catalog record for this URL", "Follow NO RECORD in step 3"],
];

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
