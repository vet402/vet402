export type CapabilityPhase = "before" | "while" | "after";

export type SiteCapability = {
  phase: CapabilityPhase;
  /** Short name: what the person does */
  name: string;
  /** One sentence on what they learn or what risk drops */
  sentence: string;
  href: string;
};

/**
 * Shipped capabilities for the home page. Add one object to extend a phase.
 * Only list what is live in production today.
 */
export const SITE_CAPABILITIES: SiteCapability[] = [
  {
    phase: "before",
    name: "Read a seller record",
    sentence: "See what vet402 measured before any agent signs.",
    href: "/check",
  },
  {
    phase: "before",
    name: "Search by task",
    sentence: "Match a plain-language query to listings that delivered recently.",
    href: "/api/v1/find",
  },
  {
    phase: "before",
    name: "Filter by wallet funds",
    sentence: "Keep only sellers payable on a chain and asset the wallet already holds.",
    href: "/docs/mcp#pay-with",
  },
  {
    phase: "before",
    name: "Read a live 402",
    sentence: "Inspect price, asset and payee from a URL without paying.",
    href: "/docs/api",
  },
  {
    phase: "before",
    name: "Review public seller code",
    sentence: "Scan a GitHub repo for x402 handling and SDK versions over MCP.",
    href: "/docs/mcp#tools",
  },
  {
    phase: "before",
    name: "Plan Gateway funding",
    sentence: "Read Circle Gateway USDC balance and fee routes before moving funds.",
    href: "/docs/mcp#tools",
  },
  {
    phase: "while",
    name: "Pay once after a check",
    sentence: "The SDK pays only after vet402 returns ALLOW and refuses when a rule fails.",
    href: "/docs/safe-pay",
  },
  {
    phase: "while",
    name: "Pay from a local MCP tool",
    sentence: "The vet402 MCP server signs once per request and returns what arrived.",
    href: "/connect",
  },
  {
    phase: "while",
    name: "Cap each payment",
    sentence: "Set max amount per call and a session total before signing.",
    href: "/docs/safe-pay#rules",
  },
  {
    phase: "while",
    name: "Approve in your wallet",
    sentence:
      "Turn a find or check result into a link you open to sign on Base USDC, or pass approval_max_usd on the MCP URL to lower the cap.",
    href: "/docs/mcp#limits",
  },
  {
    phase: "while",
    name: "Block risky delegated wallets",
    sentence:
      "Stop before signing when EIP-7702 points at a contract outside vet402's list. MetaMask's own smart account contract passes.",
    href: "/docs/mcp#tools",
  },
  {
    phase: "while",
    name: "Skip repeat signatures",
    sentence: "The same payment request does not sign again for 24 hours in one process.",
    href: "/docs/safe-pay#repeat",
  },
  {
    phase: "after",
    name: "Verify signed receipts",
    sentence: "Each purchase has a signed receipt and a path to check without trusting vet402 alone.",
    href: "/docs/receipts",
  },
  {
    phase: "after",
    name: "Read payment proof on chain",
    sentence: "MCP check_payment_proof reads the asset movement from a transaction hash.",
    href: "/docs/after-payment",
  },
  {
    phase: "after",
    name: "Match the body to the declaration",
    sentence: "check_after_payment compares what arrived to what the seller declared.",
    href: "/docs/after-payment",
  },
  {
    phase: "after",
    name: "Get seller change alerts",
    sentence: "Watch up to three seller hosts on a free API key and get mail when results move.",
    href: "/dashboard/lists",
  },
  {
    phase: "after",
    name: "Download the public ledger",
    sentence: "The full purchase export is CSV under CC BY 4.0.",
    href: "/api/v1/observatory/export.csv?days=365",
  },
];

export const CAPABILITY_PHASES: { id: CapabilityPhase; title: string }[] = [
  { id: "before", title: "Before you pay" },
  { id: "while", title: "While you pay" },
  { id: "after", title: "After you pay" },
];

export function capabilitiesForPhase(phase: CapabilityPhase): SiteCapability[] {
  return SITE_CAPABILITIES.filter((c) => c.phase === phase);
}