/** Home copy, line for line from the all-in-one blueprint the owner handed over on 2026-12-27 (section 2). */

export const LP_NAV = [
  { label: "How it works", href: "#lp-get-started" },
  { label: "Public record", href: "#lp-evidence" },
  { label: "Pricing", href: "#home-pricing" },
  { label: "Developers", href: "#lp-developers" },
] as const;

export const LP_STAGES_TITLE = "One integration, from search to proof.";
export const LP_STAGES = [
  { stage: "Find", own: "Browse a directory and test each API.", vet: "Name a task and a limit. Get APIs that delivered when vet402 paid." },
  { stage: "Check", own: "Trust the seller or run a small test.", vet: "Get ALLOW, WARN, or BLOCK with a reason. Payment terms are checked before signing." },
  { stage: "Set limits", own: "Write your own spending tracker.", vet: "Set per-payment, session, and 24-hour limits. Approve overages from your wallet." },
  { stage: "Pay", own: "Build signing and retry logic for each chain.", vet: "Estimate and buy with one tool. No second signature while the first payment may still settle." },
  { stage: "Prove", own: "Read transactions and keep your own records.", vet: "Check who received the money. Verify signed receipts for vet402's own purchases." },
  { stage: "If not delivered", own: "Write to the seller yourself.", vet: "Generate a refund request to send to the seller." },
] as const;
export const LP_SCOPE = [
  "x402 APIs only. find_and_pay: Base USDC and plain GET. For POST APIs, specify the URL with safe_pay.",
  "Your keys and money stay in your wallet, except for Protect orders (in testing), where a smart contract holds USDC until a verdict. vet402 does not issue refunds.",
] as const;

export const LP_STEPS = [
  "Add the local MCP server and set your spending limits.",
  "Ask your agent to use find_and_pay with a task and a budget.",
  "Use check_after_payment to see who received the money.",
] as const;
export const LP_CODE_NOTES = [
  "Set a shared 24-hour cap for local MCP payments in one file. See /connect.",
  "Over a limit, approve from your own wallet through a link. Base only, up to 5 USDC, valid for 15 minutes.",
] as const;

export const LP_FLOW = [
  { label: "Estimate", text: "find_and_pay estimates first and buys only from ALLOW sellers." },
  { label: "Cap", text: "Per-payment, per-session, and shared 24-hour limits." },
  { label: "Pay", text: "find_and_pay signs once at most. Your key stays with you." },
  { label: "Proof", text: "check_after_payment checks who received the money." },
] as const;
export const LP_FLOW_SCOPE = "find_and_pay: Base USDC, plain GET APIs.";

export const LP_TRUST = [
  "Public CSV, daily record fingerprints, and signed receipts let you check vet402's records yourself.",
  "Some purchases are made without telling the seller. Paid seller plans do not improve verdicts.",
] as const;
export const LP_BOUNDARIES = [
  { title: "Hold your money", text: "Your agent pays the seller from your wallet. Only in Protect, now in testing and closed to outside users, does a smart contract hold USDC." },
  { title: "Judge answer quality", text: "Delivered means content came back. vet402 does not judge how good the answer is." },
  { title: "Issue refunds", text: "Outside Protect, a payment is between you and the seller. vet402 writes a refund request you can send." },
] as const;

export const LP_CHECKS = [
  { name: "Before signing", text: "Compare the seller's 402 payment terms with the public record before signing." },
  { name: "Payment request", text: "Read the price, currency, and recipient without paying." },
  { name: "POST /api/v1/check/batch", code: true, text: "Check up to 100 items at once, with a chain for each item. API key required." },
  { name: "/api/v1/lookalike", code: true, text: "See changed recipients and sellers that look like the one you checked." },
  { name: "Custom blocklist", text: "Attach a blocklist to your API key to BLOCK payments to wallets you list." },
  { name: "check_github_repo", code: true, text: "Compare a seller's public GitHub code and SDK versions with public vulnerability data." },
  { name: "check_8004_agent", code: true, text: "Check on chain whether an ERC-8004 review is tied to a real payment." },
  { name: "gateway_pay_plan", code: true, text: "View Circle Gateway balance and fees without moving funds." },
  { name: "MetaMask", text: "Wallets delegated to MetaMask's own contract are accepted; delegation to unknown contracts is stopped." },
  { name: "Human approval", text: "Over a limit, get a link to review the seller and amount and sign with your own wallet. Base only, up to 5 USDC, valid for 15 minutes." },
  { name: "Payment result", text: "Each payment returns paid, possibly paid, or not paid." },
  { name: "check_after_payment", code: true, text: "Read the transaction on chain and compare the recipient with the seller's listing." },
  { name: "Signed receipts", text: "Verify receipts for vet402 purchases recorded since Dec 1, 2026 against the public daily record." },
] as const;

export const LP_FAQ = [
  { q: "Does vet402 hold my money?", a: "Outside Protect, no. Your agent pays the seller from your own wallet. Protect is in testing and not open to outside users; there, USDC waits in a smart contract until vet402's judge decides." },
  { q: "Which APIs can my agent buy?", a: "APIs sold through x402. find_and_pay supports Base USDC and plain GET APIs. For POST APIs, specify the URL with safe_pay." },
  { q: "What if a seller has no record?", a: "vet402 says so. You decide whether your agent may pay." },
  { q: "Can I get a refund through vet402?", a: "Outside Protect, no. A payment that reached a seller is between you and the seller. vet402 gives you a statement to send them." },
  { q: "Can sellers pay for better verdicts?", a: "No. Sellers on paid plans are judged by the same rules." },
] as const;

export const LP_PLUGINS = "Plugins: Codex, n8n, OpenCode, OpenClaw, Solana Agent Kit, CrewAI, Copilot, Cline, GOAT.";
export const LP_PACKAGES = "Hosted MCP (14 tools, no payments) · @vet402/mcp-server 0.4.0 · @vet402/sdk 0.14.0 · vet402 CLI 0.1.12";
