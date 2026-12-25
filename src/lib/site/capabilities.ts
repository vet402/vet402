import { apiEndpointId } from "@/lib/docs/api-endpoints-toc";

export type CapabilityPhase = "before" | "while" | "after";

export type SiteCapability = {
  phase: CapabilityPhase;
  /** Short name: what the person does */
  name: string;
  /** One sentence on what they learn or what risk drops */
  sentence: string;
  href: string;
};

const DIAGNOSE_DOCS_HREF = `/docs/api#${apiEndpointId(
  "GET",
  "/api/v1/diagnose?url=https%3A%2F%2Fseller.example%2Fpaid",
)}`;

/**
 * Shipped capabilities for the home page. Add one object to extend a phase.
 * Only list what is live in production today.
 */
export const SITE_CAPABILITIES: SiteCapability[] = [
  {
    phase: "before",
    name: "Check a seller",
    sentence: "Paste a URL and see what came back when vet402 paid it, with ALLOW, WARN or BLOCK.",
    href: "/#lp-check",
  },
  {
    phase: "before",
    name: "Find an API that delivers",
    sentence: "Search by use. The results are sellers that delivered in a vet402 paid test.",
    href: "/#lp-find",
  },
  {
    phase: "before",
    name: "Match the funds you hold",
    sentence: "Name a chain and a token. Sellers that do not accept them are left out.",
    href: "/docs/mcp#pay-with",
  },
  {
    phase: "before",
    name: "Read a payment request",
    sentence: "See the price, token and recipient a seller asks for. Nothing is paid.",
    href: DIAGNOSE_DOCS_HREF,
  },
  {
    phase: "before",
    name: "Check a GitHub repository",
    sentence:
      "Read a public repository for x402 seller code, and compare its x402 SDK versions with published security advisories.",
    href: "/docs/mcp#tools",
  },
  {
    phase: "before",
    name: "See your Circle Gateway balance",
    sentence: "Read the USDC balance and the expected fee for each route. No funds move.",
    href: "/docs/mcp#tools",
  },
  {
    phase: "while",
    name: "Check, then pay",
    sentence: "safePay in @vet402/sdk asks vet402 first. At most one payment succeeds in a call.",
    href: "/docs/safe-pay",
  },
  {
    phase: "while",
    name: "Pay from your agent over MCP",
    sentence: "Name a job or a URL. The local MCP server checks the seller, pays from your own wallet and returns the answer.",
    href: "/connect",
  },
  {
    phase: "while",
    name: "Set a spending cap",
    sentence: "maxUsd limits what one call can sign. The local MCP server also caps the session and, with your rules file, any 24 hours.",
    href: "/docs/safe-pay#rules",
  },
  {
    phase: "while",
    name: "Approve in your own wallet",
    sentence: "Your agent sends a link. You see the seller and the amount, then sign. Up to 5 USDC, open for 15 minutes.",
    href: "/docs/mcp#limits",
  },
  {
    phase: "while",
    name: "Stop before a risky wallet signs",
    sentence:
      "The approval page stops when the wallet is delegated to a contract vet402 does not recognize.",
    href: "/docs/mcp#limits",
  },
  {
    phase: "while",
    name: "Avoid paying twice",
    sentence:
      "The same request is not signed again while the first payment can still settle. The SDK remembers this for 24 hours in one process.",
    href: "/docs/safe-pay#repeat",
  },
  {
    phase: "after",
    name: "Check where the money went",
    sentence: "Give the transaction. vet402 reads the chain and compares the recipient with the seller's listing.",
    href: "/docs/after-payment",
  },
  {
    phase: "after",
    name: "Ask the seller for a refund",
    sentence: "vet402 writes a statement you can send to the seller. vet402 does not refund the payment.",
    href: "/docs/after-payment",
  },
  {
    phase: "after",
    name: "Check a receipt yourself",
    sentence:
      "vet402 signs receipts for the purchases it has recorded since Dec 1, 2026. You can check one against a public daily root.",
    href: "/docs/receipts#verify",
  },
  {
    phase: "after",
    name: "Get an email when a seller changes",
    sentence: "A free API key watches up to 3 seller hosts for a new recipient or a changed delivery verdict.",
    href: "/dashboard/lists",
  },
  {
    phase: "after",
    name: "Read the purchase ledger",
    sentence: "The public record of vet402 purchases is a CSV file under CC BY 4.0.",
    href: "/observatory",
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
