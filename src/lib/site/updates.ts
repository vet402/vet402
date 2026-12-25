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

const PRESIGN_DOCS_HREF = `/docs/api#${apiEndpointId("POST", "/api/v1/check/presign")}`;
const MCP_PACKAGE_HREF = "https://www.npmjs.com/package/@vet402/mcp-server";

/** Newest first. The newest 14 user-visible releases. */
export const SITE_UPDATES: SiteUpdate[] = [
  {
    date: "2026-12-26",
    title: "Find a seller and buy in one tool",
    body: "Name the job and a price limit in the local MCP server 0.4.0. You get a quote first. A buy call signs at most one payment, and only for an ALLOW seller.",
    href: MCP_PACKAGE_HREF,
  },
  {
    date: "2026-12-26",
    title: "One 24-hour limit across payment tools",
    body: "Write your limits in one file. The local MCP server 0.4.0 adds up what its payment tools spend in 24 hours and stops signing above your limit.",
    href: MCP_PACKAGE_HREF,
  },
  {
    date: "2026-12-26",
    title: "Over your limit? Approve it yourself",
    body: "When your own limit stops a payment, the tool can return a link. You see the seller and the amount, then sign in your wallet. Up to 5 USDC on Base.",
    href: MCP_PACKAGE_HREF,
  },
  {
    date: "2026-12-25",
    title: "A warning when payment terms do not match",
    body: "Send the 402 you received before you sign. If none of its terms match the record and the recipient differs, the answer says do not pay.",
    href: PRESIGN_DOCS_HREF,
  },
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
];

export function latestSiteUpdates(n: number): SiteUpdate[] {
  return SITE_UPDATES.slice(0, n);
}