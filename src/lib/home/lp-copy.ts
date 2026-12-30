/** Home copy, line for line from the all-in-one blueprint the owner handed over on 2026-12-27 (section 2). */

export const LP_NAV = [
  { label: "How it works", href: "#lp-get-started" },
  { label: "Public record", href: "#lp-evidence" },
  { label: "Pricing", href: "#home-pricing" },
  { label: "Developers", href: "#lp-developers" },
  { label: "Sign in", href: "/dashboard/login" },
] as const;

export const LP_STAGES_TITLE = "One integration, from search to proof.";
export const LP_STAGES = [
  { stage: "Find", own: "Browse a directory and test each API.", vet: "Name a task and a limit. Get APIs that delivered when vet402 paid." },
  { stage: "Check", own: "Trust the seller or run a small test.", vet: "Get ALLOW, WARN, or BLOCK with a reason. Payment terms are checked before signing." },
  { stage: "Set limits", own: "Write your own spending tracker.", vet: "Set per-payment, session, and 24-hour limits. Approve a larger plain GET payment from your wallet." },
  { stage: "Pay", own: "Build signing and retry logic for each chain.", vet: "Estimate and buy with one tool. No second signature while the first payment may still settle." },
  { stage: "Prove", own: "Read transactions and keep your own records.", vet: "Check who received the money. Verify signed receipts for vet402's own purchases." },
  { stage: "If not delivered", own: "Write to the seller yourself.", vet: "safe_pay returns a refund request to send to the seller." },
] as const;
export const LP_SCOPE = "x402 APIs only. find_and_pay: Base USDC, plain GET. POST APIs: safe_pay.";

export const LP_STEPS = [
  "Run the Local MCP line. It adds the server and a wallet with spending limits.",
  "Ask your agent for a find_and_pay quote with a task and a budget. Buy when you like the price.",
  "Add the hosted MCP too. Its check_after_payment shows who received the money.",
] as const;
export const LP_CODE_NOTES = [
  'With a key of your own and no setup, save {"version":1,"rules":{"maxPerDayUsd":1}} as ~/.vet402/spend-rules.json for a 24-hour cap.',
  "With setup or that file, a plain GET over the per-payment or 24-hour limit returns a link to approve from your own wallet. Base USDC only, up to 5 USDC, valid for 15 minutes.",
] as const;

export const LP_FLOW = [
  { label: "Estimate", text: "find_and_pay shows the price first and pays nothing. Mode buy pays, from ALLOW sellers only." },
  { label: "Cap", text: "Per-payment, per-session, and shared 24-hour limits." },
  { label: "Pay", text: "find_and_pay signs at most once per call. Your key stays with you." },
  { label: "Proof", text: "check_after_payment on the hosted MCP checks who received the money." },
] as const;
export const LP_FLOW_SCOPE = "find_and_pay: Base USDC, plain GET APIs. POST APIs: safe_pay.";

export const LP_TRUST = [
  "Public CSV, daily record fingerprints, and signed receipts let you check vet402's records yourself.",
  "Some purchases do not tell the seller it is vet402. Paid seller plans do not improve verdicts.",
] as const;
export const LP_BOUNDARIES = [
  { title: "Hold your money", text: "Your agent pays the seller from your wallet. Only in Protect, now in testing and closed to outside users, does a smart contract hold USDC." },
  { title: "Judge answer quality", text: "Delivered means content came back. vet402 does not judge how good the answer is." },
  { title: "Issue refunds", text: "Outside Protect, a payment is between you and the seller. safe_pay writes a refund request you can send." },
] as const;

export const LP_CHECKS = [
  { name: "Before signing", text: "Compare the seller's 402 payment terms with the public record before signing." },
  { name: "Payment request", text: "Read the price, currency, and recipient without paying." },
  { name: "POST /api/v1/check/batch", code: true, text: "Check up to 100 items at once, with a chain for each item. API key required." },
  { name: "/api/v1/lookalike", code: true, text: "See earlier listings that look like the one you checked but pay a different wallet." },
  { name: "Custom blocklist", text: "Attach a blocklist to your API key to BLOCK the wallets you list. Set that key as VET402_API_KEY on the local MCP server so payments use the list." },
  { name: "check_github_repo", code: true, text: "Look for known mistakes in a seller's public GitHub code, and compare its x402 SDK versions with public vulnerability data." },
  { name: "check_8004_agent", code: true, text: "Check on chain whether an ERC-8004 review is tied to a real payment." },
  { name: "gateway_pay_plan", code: true, text: "View Circle Gateway balance and fees without moving funds." },
  { name: "MetaMask", text: "The approval page accepts wallets delegated to MetaMask's own contract and stops unknown ones." },
  { name: "Human approval", text: "A plain GET over the per-payment or 24-hour limit returns a link to review the seller and amount and sign with your own wallet. Base USDC only, up to 5 USDC, valid for 15 minutes." },
  { name: "Payment result", text: "Each payment returns paid, may_have_paid, or not_paid. Pay again only on not_paid." },
  { name: "check_after_payment", code: true, text: "Read the transaction on chain and compare the recipient with the seller's listing." },
  { name: "Signed receipts", text: "Verify receipts for vet402 purchases recorded since Dec 1, 2026 against the public daily record." },
] as const;

export const LP_FAQ = [
  { q: "Which APIs can my agent buy?", a: "APIs sold through x402. The list under the search box shows the jobs that find an API now, such as web search, news, and exchange rate. For any other job, give the API's URL. find_and_pay supports Base USDC and plain GET APIs. For POST APIs, specify the URL with safe_pay." },
  { q: "What if a seller has no record?", a: "vet402 says so and does not pay that seller. By default, safe_pay may then buy from another ALLOW seller that takes the same input. Set fallback to off to stop instead." },
  { q: "Can sellers pay for better verdicts?", a: "No. Sellers on paid plans are judged by the same rules." },
] as const;

/** Each repository's README opens with its install command. */
export const LP_PLUGINS = [
  { name: "Codex", repo: "vet402-codex" },
  { name: "Copilot", repo: "vet402-copilot" },
  { name: "Cline", repo: "vet402-cline" },
  { name: "OpenCode", repo: "vet402-opencode" },
  { name: "OpenClaw", repo: "vet402-openclaw" },
  { name: "n8n", repo: "n8n-nodes-vet402" },
  { name: "CrewAI", repo: "vet402-crewai" },
  { name: "GOAT", repo: "vet402-goat" },
  { name: "Solana Agent Kit", repo: "vet402-solana-agent-kit" },
] as const;
export const LP_PACKAGES = "Hosted MCP (14 tools, never signs a payment) · @vet402/mcp-server 0.6.0 · @vet402/sdk 0.16.0 · vet402 CLI 0.2.0";
