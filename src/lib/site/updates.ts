export type SiteUpdate = {
  /** UTC calendar day the change shipped to production */
  date: string;
  title: string;
  body: string;
  href: string;
};

/** Newest first. One row per user-visible release since 2026-12-10. */
export const SITE_UPDATES: SiteUpdate[] = [
  {
    date: "2026-12-24",
    title: "Check binary and image sellers against their declared type",
    body: "L2 compares the bytes vet402 received to the media kind the listing declares, not only JSON text.",
    href: "/observatory/methodology",
  },
  {
    date: "2026-12-24",
    title: "Reuse another listing's L0 read when a purchase had no probe",
    body: "The seller record can show the latest L0 from another active row on the same URL.",
    href: "/how-verdicts-work",
  },
  {
    date: "2026-12-23",
    title: "Audit public GitHub seller code over MCP",
    body: "check_github_repo scans repositories for x402 handling and pinned SDK versions without a key.",
    href: "/docs/mcp",
  },
  {
    date: "2026-12-23",
    title: "Agent pay tools return the answer and say what happened to the money",
    body: "safe_pay and pay_if_trusted in the MCP server return content, file paths when large, and a payment state instead of a bare not paid.",
    href: "/docs/safe-pay",
  },
  {
    date: "2026-12-23",
    title: "Allow MetaMask smart accounts on the approval page",
    body: "EIP-7702 wallets delegated to MetaMask's listed contract can approve payments. Other delegations still stop before signing.",
    href: "/docs/mcp",
  },
  {
    date: "2026-12-22",
    title: "Find sellers payable with what your wallet holds",
    body: "GET /api/v1/find and find_x402_sellers accept pay_network and pay_asset together and return only payable rows.",
    href: "/docs/mcp#pay-with",
  },
  {
    date: "2026-12-22",
    title: "Read Circle Gateway balance and fees",
    body: "gateway_pay_plan estimates routes and fees from your wallet address. vet402 does not sign or move funds.",
    href: "/docs/mcp",
  },
  {
    date: "2026-12-22",
    title: "Open an approval link from search",
    body: "request_payment_approval can start from a find result so you sign the payment in your own wallet on Base USDC.",
    href: "/docs/mcp",
  },
  {
    date: "2026-12-22",
    title: "Lower the approval cap from the MCP URL",
    body: "approval_max_usd on the connection URL tightens the per-request limit below the default ceiling.",
    href: "/docs/mcp#limits",
  },
  {
    date: "2026-12-18",
    title: "Approve agent payments in your wallet",
    body: "request_payment_approval returns a page link. You connect a wallet, review the amount, and sign once.",
    href: "/docs/mcp",
  },
  {
    date: "2026-12-18",
    title: "Diagnose JPYC, Polygon, and Kaia 402 requests",
    body: "GET /api/v1/diagnose reads more networks read only before anyone pays.",
    href: "/docs/api",
  },
  {
    date: "2026-12-18",
    title: "See catalog usability counts on the state page",
    body: "The public state document breaks out temporary tunnel hosts, L0 pass on active listings, and delivered endpoints.",
    href: "/observatory/state",
  },
  {
    date: "2026-12-16",
    title: "Download purchases per UTC day and network",
    body: "The state API lists settled purchases grouped by day and chain for the public export.",
    href: "/observatory/state",
  },
  {
    date: "2026-12-13",
    title: "Add many seller hosts to change alerts at once",
    body: "A keyed call can register up to one hundred hosts on the watchlist. The free plan still alerts on three hosts.",
    href: "/dashboard/lists",
  },
];

export function latestSiteUpdates(n: number): SiteUpdate[] {
  return SITE_UPDATES.slice(0, n);
}