// ============================================================
// /docs/safe-pay の、お金の判断に要る細部の表（2026-12-28）。/docs/safe-pay.md は同じ頁の木から作るので、ここが両方の元になる。
// 1 行ずつ、@vet402/sdk 0.16.0 を動かして確かめる（tests/sdk-docs-facts-1228.test.ts）。版を上げたら先にその試験を回す。
// ============================================================

import { WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";

export type DocTableData = { label: string; head: readonly string[]; rows: readonly (readonly string[])[] };

export const FALLBACK_NOTE =
  'fallback decides who can be paid. The default is "same-use": when vet402 says WARN or BLOCK, or has no record, or the seller sends no 402, safePay may pay one of up to two other sellers with the same input shape, inside maxUsd. With fallback: "off" it pays the URL you gave or nobody, and lists the others in alternatives.';

/** safePay が払うまでの順番。 */
export const SAFE_PAY_ORDER: readonly string[] = [
  "Look for an earlier payment of the same request, in memory or in paymentJournal. When one is open or settled without a whole answer, stop here.",
  "Call the seller without a payment and read its 402.",
  "Read vet402's decision for the URL.",
  "Read the 402 again and compare it with the decision.",
  "Write the payment to paymentJournal.",
  "Ask your wallet to sign, and send the request with the payment.",
  "Read the answer to its end, and confirm the settlement on chain when the seller sent no usable receipt.",
  "Ask your wallet to sign the safePay receipt, which moves no money.",
];

export const TERMS_COMPARED: DocTableData = {
  label: "What the 402 is compared with before the wallet signs",
  head: ["In the 402", "Has to match", "Otherwise nothing is signed, with"],
  rows: [
    ["payTo", "The address of the last delivered purchase on vet402's record (verified_terms.pay_to)", "payee_mismatch"],
    ["Amount", "At most the amount of that purchase. A lower amount is paid", "price_above_declared"],
    ["Amount", "At most your maxUsd", "price_above_ceiling"],
    ["Currency", "The USDC contract of the chain, the same as in that purchase", "price_unverified"],
    ["Scheme", "exact, the same as in that purchase", "chain_or_asset_mismatch"],
    ["Network", "The network you pay on. When that purchase was on another chain, payTo has to be an address vet402 saw deliver on yours", "payee_unverified_on_rail"],
    ["Any of them", "vet402 holds the terms of a delivered purchase", "price_unverified"],
  ],
};

export const VERDICT_BY_FUNCTION: DocTableData = {
  label: "What each function does with each answer from vet402, with its default options",
  head: ["Function", "ALLOW", "WARN", "BLOCK", "NO RECORD", "NOT CHECKED (vet402 cannot be read)"],
  rows: [
    ["safePay and pay", "Pays when the terms match", "Stops. allowWarn: true pays", "Stops", "Stops. With allowUnknown: true the rule of payOrRefuse applies", "Stops"],
    ["payOrRefuse", "Pays when the terms match", "Stops", "Stops", "Stops when vet402 knows another URL on that host, and on Solana. On Base, for a host it does not know, the payee score has to be ALLOW", "Stops"],
    [
      "vet402BeforePay (reads the verdict, not the 402)",
      "Goes ahead",
      "Goes ahead. refuseWarn: true stops",
      "Stops",
      "Goes ahead, and no option stops it",
      'Goes ahead. onLookupError: "refuse" stops',
    ],
    [
      "vet402BeforePaymentHook (compares the 402 of an x402Client)",
      "Goes ahead when the terms match",
      "The same as ALLOW, and no option stops it",
      "Stops",
      'Goes ahead. onUnknown: "refuse" stops',
      'Goes ahead. onLookupError: "refuse" stops',
    ],
    ["@vet402/middleware (for sellers, judges the wallet that pays you)", "Goes ahead", 'Stops. policy: "block-only" lets it through', "Stops", "Stops", "Stops"],
  ],
};

/** 読み違えやすい理由の符号（tests/langchain-page-1230.test.ts が、公開中の package を動かして確かめる）。 */
export const REASON_CODES: DocTableData = {
  label: "Reason codes that are easy to misread",
  head: ["In reasonCodes", "What it means"],
  rows: [
    ["evidence_unavailable, refused, recommendation null", "NO RECORD of this URL"],
    ["evidence_unavailable, refused, recommendation ALLOW", "The seller's second 402, or a part of vet402's evidence, could not be read"],
    ["evidence_unavailable, degraded", "NOT CHECKED: vet402 could not be read"],
    ["payee_recommendation_not_allow, payee_recommendation_block", "vet402's verdict: WARN, BLOCK"],
    ["price_above_ceiling", "Above maxUsd. When the first 402 is above it, the verdict is not read and recommendation is null"],
    ["settle_failed", "The seller did not confirm the payment. The money may have moved: read paymentState"],
  ],
};
export const MEMORY_JOURNAL_NOTE =
  "In a test, use createMemoryPaymentJournal(). It lasts until the process ends.";

/** 名前と記録のどちらかが欠けると、前の支払いを見つけられずにもう 1 度払う（tests/sdk-docs-facts-1228.test.ts）。 */
export const REPEAT_SAFELY =
  "Repeat the same call later with the same idempotencyKey and the same paymentJournal. It reads the chain before it signs. Without the journal, a call after a restart can pay twice. Without the key, a call after 24 hours can pay twice. In those two cases run the authorization check at https://vet402.com/errors/settle-unconfirmed first, and call after it says EXPIRED UNUSED";

export const STATUS_AND_MONEY: DocTableData = {
  label: "status and paymentState together",
  head: ["status", "paymentState", "What happened", "Next"],
  rows: [
    ["paid", "paid", "The money moved and a 2xx answer arrived whole. reasonCodes has answer_empty when it had no content", "Use response"],
    ["failed", "paid", "The money moved. The answer broke off, was an error, or did not come. response holds what arrived", "Do not pay again. Send refundRequest to the seller"],
    ["failed", "may_have_paid", "A payment was signed and its settlement is not known yet", REPEAT_SAFELY],
    ["authorization_pending", "may_have_paid", "An earlier payment for this request can still settle. Nothing new was signed", REPEAT_SAFELY],
    ["already_paid", "paid", "An earlier payment for this request settled. Nothing new was signed", "Use the answer you saved from that call. When none came, ask the seller with the transaction in previousPayment"],
    ["refused, degraded or failed", "not_paid", "No money moved", "Read reasonCodes. Another seller is safe to try when no earlier call for the job ended in may_have_paid"],
    ["no_payment_required", "not_paid", "The URL answered without asking for money", "Use response"],
  ],
};

export const REPEAT_MEMORY: DocTableData = {
  label: "How long an earlier payment is remembered",
  head: ["idempotencyKey", "paymentJournal", "Kept in", "A payment without a whole answer holds the request", "After a whole answer, the same call"],
  rows: [
    ["no", "no", "This process", "For 24 hours", "Buys again"],
    ["yes", "no", "This process", "Until the process ends", "Answers already_paid until the process ends"],
    ["no", "yes", "The journal", "For 24 hours, and until the signed payment has expired", "Buys again"],
    ["yes", "yes", "The journal", "With no time limit", "Answers already_paid with no time limit"],
  ],
};

export const REPEAT_NOTES: readonly string[] = [
  "For a job that must be paid once, pass both. Use a new idempotencyKey for each job, and the same one when you repeat it. The key names the job: after a payment, another URL or body under the same key answers already_paid or authorization_pending and signs nothing.",
  "A repeat with another idempotencyKey, with one the first call did not have, or without the one it had does not find the earlier payment and can pay twice. So can allowRepeatPayment: true.",
  "While a payment is held, the call reads the chain. When the chain shows that it expired unused, the same call may sign a new one.",
  "Inside one process, a second call for the same request stops while the first runs, if both use one paymentJournal object. Create it once. With one per call, or two processes that start together, both can pay. Give each job to one worker.",
];

export const JOURNAL_FAILURES: DocTableData = {
  label: "When the journal cannot be read or written",
  head: ["What failed", "What the call does"],
  rows: [
    ["get, before the payment", "Signs nothing. status is authorization_pending with journal_unreadable, because an earlier payment cannot be ruled out"],
    ["put, before the payment", "Signs nothing. The call throws an Error that starts with payment_journal_unwritable"],
    ["put, after the payment", "Returns the result of the payment. With an idempotencyKey, reasonCodes has journal_update_failed"],
    ["The object has no get or put", "Signs nothing. The call throws invalid_payment_journal"],
  ],
};

/** 0.16.0 の型にある欄と、次の版で増える rpcUrls（tests/ai-entry-2-1228.test.ts が型と照合する）。 */
export const SAFE_PAY_OPTIONS: DocTableData = {
  label: "Options of safePay",
  head: ["Option (default)", "What it does"],
  rows: [
    ["account", "Required. Signer with address and signTypedData"],
    ["maxUsd (1), maxAttempts (3)", "Most USD signed and sellers tried in one call"],
    ['fallback ("same-use"), onDegraded ("stop")', 'Above. onDegraded: "next" skips an alternative that vet402 could not answer for'],
    ['network ("base"), rpcUrl (public RPC), chainCheckMs (4000)', "Chain to pay on, its RPC, and how long it is read after a lost answer"],
    ["rpcUrls (after 0.16.0)", "RPC URL per chain, to read earlier payments"],
    ["allowWarn (false)", "Pays a WARN seller with a delivery on record"],
    ["allowUnknown (false)", "Pays a URL with no record by the rule of payOrRefuse above"],
    ["idempotencyKey, paymentJournal, allowRepeatPayment (false)", "See Across restarts"],
    ["spendLedger", "Payments shared by your calls, with the limits below"],
    ["checkBalance (false)", "Signs nothing when short of USDC"],
    ["apiKey, apiUrl, fetch", "vet402 key, API address, fetch"],
    ["requestTimeoutMs (10000), checkTimeoutMs (5000)", "Limits on each unpaid and vet402 read"],
    ["paidResponseTimeoutMs, responseBodyTimeoutMs (120000 each), maxResponseBytes (104857600)", "Paid answer limits: headers, body, size"],
    ["confirmations (0), confirmationTimeoutMs (120000)", "Blocks to wait after settlement. Needs rpcUrl"],
    ["receiptStore, decisionStore", "JSONL files for receipts and decisions"],
    ["onUndelivered", "Called with refundRequest"],
  ],
};
export const OPTIONS_NOTES: readonly string[] = [
  'For a limit over 24 hours, pass spendLedger: createFileSpendLedger({ dir: "/home/me/spend", rulesPath: "/home/me/spend-rules.json", rulesEnforced: true }) in each call. The file holds {"version":1,"rules":{"maxPerDayUsd":5}}, writable by you alone. Past the limit the call is refused with spend_rule_refused.',
  "No option sets the oldest record you accept. To set one, read verified_terms.verified_at from GET /api/v1/check first.",
];

export const NETWORKS: DocTableData = {
  label: "Networks and currency",
  head: ["Function", "Networks", "Currency"],
  rows: [
    ["safePay, pay, wrapFetchWithSafePay", 'Base (default). network: "base-sepolia" for the test network', "USDC, scheme exact"],
    ["payOrRefuse", "Base, Base Sepolia, and Solana when payee is a Solana address and you pass svm", "USDC, scheme exact"],
  ],
};
export const NETWORKS_NOTE =
  "A seller that offers no exact USDC payment on the network you pay on is refused with no_eligible_accept. paymentJournal holds payments on Base and Base Sepolia. A Solana payment is remembered in the process.";

export const PACKAGES: DocTableData = {
  label: "Which package to install",
  head: ["You want to", "Use", "Holds your wallet"],
  rows: [
    ["Pay an x402 URL from TypeScript", "@vet402/sdk: safePay", "Yes, in your process"],
    ["Check a URL from a terminal or a script, or pay with payOrRefuse", "vet402: npx vet402 check, and vet402/buyer", "For payOrRefuse"],
    ["Give an MCP client tools that pay", "@vet402/mcp-server, on your machine: find_and_pay, safe_pay, pay_if_trusted", "Yes"],
    ["Give an MCP client the check and a plan, no install", "The hosted server https://vet402.com/mcp: check_x402_seller, safe_pay_plan", "No"],
    ["Judge the wallets that pay your own API", "@vet402/middleware", "No"],
    ["Read the signed public delivery records", "@vet402/check", "No"],
    ["Check from another language", "GET https://vet402.com/api/v1/check?url=", "No"],
  ],
};
export const MCP_TOOLS_NOTE =
  `find_and_pay and safe_pay are in the local @vet402/mcp-server. To add it: ${WALLET_SETUP_COMMAND} (/docs/wallet). The hosted server has neither, holds no wallet and does not pay. find_and_pay signs nothing until you call it with mode=buy and a quote_id.`;
