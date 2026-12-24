import { apiEndpointId } from "@/lib/docs/api-endpoints-toc";

export type SiteUpdate = {
  /** UTC calendar day the change shipped to production */
  date: string;
  title: string;
  body: string;
  href: string;
};

const DIAGNOSE_DOCS_HREF = `/docs/api#${apiEndpointId(
  "GET",
  "/api/v1/diagnose?url=https%3A%2F%2Fseller.example%2Fpaid",
)}`;

/** Newest first. One row per user-visible release since 2026-12-10. */
export const SITE_UPDATES: SiteUpdate[] = [
  {
    date: "2026-12-24",
    title: "Image and file sellers are checked by type",
    body: "vet402 compares the first bytes of the answer with the media type the seller declared. A matching PNG now counts as a match.",
    href: "/observatory/methodology",
  },
  {
    date: "2026-12-24",
    title: "Celo sellers from ERC-8004 registrations",
    body: "vet402 reads ERC-8004 agent registrations on Celo, lists the x402 URLs it finds there, and runs its free check on them.",
    href: "/observatory",
  },
  {
    date: "2026-12-23",
    title: "Check a GitHub repository over MCP",
    body: "check_github_repo reads a public repository for x402 seller code and compares its x402 SDK versions with published security advisories.",
    href: "/docs/mcp#tools",
  },
  {
    date: "2026-12-23",
    title: "Paying tools say what happened to the money",
    body: "safePay and the local MCP tools now answer paid, may_have_paid or not_paid. The same request is not signed again while the first payment can still settle.",
    href: "/docs/safe-pay#result",
  },
  {
    date: "2026-12-23",
    title: "MetaMask smart accounts can approve payments",
    body: "The approval page accepts wallets delegated to MetaMask's own smart account contract. It still stops for contracts vet402 does not recognize.",
    href: "/docs/mcp#limits",
  },
  {
    date: "2026-12-23",
    title: "See your Circle Gateway balance and fees",
    body: "gateway_pay_plan reads the USDC balance of a wallet address and the expected fee for each route. No funds move.",
    href: "/docs/mcp#tools",
  },
  {
    date: "2026-12-23",
    title: "From search to an approval link",
    body: "find_x402_sellers tells your agent how to open an approval request, and request_payment_approval returns the link you open and sign.",
    href: "/docs/mcp#tools",
  },
  {
    date: "2026-12-22",
    title: "Lower the approval cap for one connection",
    body: "Add approval_max_usd to the MCP server URL, and requests above it are refused.",
    href: "/docs/mcp#limits",
  },
  {
    date: "2026-12-22",
    title: "Find sellers that take the funds you hold",
    body: "GET /api/v1/find and find_x402_sellers accept pay_network and pay_asset. Sellers that do not accept them are left out.",
    href: "/docs/mcp#pay-with",
  },
  {
    date: "2026-12-18",
    title: "Approve an agent's payment in your own wallet",
    body: "Your agent sends a link. You see the seller and the amount, then sign in your wallet.",
    href: "/docs/mcp#tools",
  },
  {
    date: "2026-12-18",
    title: "Read more kinds of payment requests",
    body: "GET /api/v1/diagnose now reads requests in USDC on Polygon, and in JPYC on Polygon and Kaia. Nothing is paid.",
    href: DIAGNOSE_DOCS_HREF,
  },
  {
    date: "2026-12-16",
    title: "Purchases per day and chain",
    body: "The public state data lists settled purchases by UTC day and network.",
    href: "/observatory/state",
  },
  {
    date: "2026-12-13",
    title: "Watch many sellers at once",
    body: "One keyed call adds up to 100 seller hosts to a watchlist. A free API key gets alerts for 3 of them.",
    href: "/dashboard/lists",
  },
];

export function latestSiteUpdates(n: number): SiteUpdate[] {
  return SITE_UPDATES.slice(0, n);
}