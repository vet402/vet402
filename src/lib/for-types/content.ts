// /for/* audience pages. Snippets come from README, beforePaySnippets, and /docs/mcp.
// tests/for-types.test.ts locks copy, forbidden words, and sitemap rows.
import { beforePaySnippets } from "@/lib/find/snippets";
import { HOME_PASTE_EXAMPLE_URL } from "@/lib/site/paste-example-url";
import { SITE_URL } from "@/lib/site-url";

export type ForTypeSlug = "agent-developers" | "wallets" | "operators";

export type ForTypePage = {
  slug: ForTypeSlug;
  path: `/for/${ForTypeSlug}`;
  trackEvent: "for_agent_developers_view" | "for_wallets_view" | "for_operators_view";
  title: string;
  description: string;
  h1: string;
  lead: string;
  codeLabel: string;
  code: string;
};

const sample = HOME_PASTE_EXAMPLE_URL;
const checkCurl =
  beforePaySnippets(sample).find((s) => s.id === "curl")?.code ??
  `curl -s "${SITE_URL}/api/v1/check?url=${encodeURIComponent(sample)}"`;
const checkTs =
  beforePaySnippets(sample).find((s) => s.id === "ts")?.code ??
  `import { check } from "vet402"; const r = await check(${JSON.stringify(sample)});`;

export const FOR_TYPE_PAGES: Record<ForTypeSlug, ForTypePage> = {
  "agent-developers": {
    slug: "agent-developers",
    path: "/for/agent-developers",
    trackEvent: "for_agent_developers_view",
    // 2026-12-08 SEO: title names the task and the two install paths (SDK, MCP); the layout adds " | vet402".
    title: "Add x402 seller checks to your agent (SDK, MCP)",
    description:
      "Wire vet402 into an x402-paying agent with TypeScript, curl, or MCP. Check the seller record before the agent signs.",
    h1: "Check the seller before your agent pays",
    lead: "Install vet402 and call check on the seller URL before the agent signs.",
    codeLabel: "TypeScript: check before pay",
    code: checkTs,
  },
  wallets: {
    slug: "wallets",
    path: "/for/wallets",
    trackEvent: "for_wallets_view",
    title: "For wallets: check before sign",
    description:
      "Call GET /api/v1/check on the x402 listing URL before the wallet signs. No key for the keyless rate.",
    h1: "For wallets",
    lead: "Call GET /api/v1/check on the listing URL before the wallet signs the payment.",
    codeLabel: "GET /api/v1/check",
    code: checkCurl,
  },
  operators: {
    slug: "operators",
    path: "/for/operators",
    trackEvent: "for_operators_view",
    title: "For operators: seller delivery feed",
    description:
      "Marketplace and facilitator operators read GET /api/v1/delivery/sellers.json to list sellers vet402 measured in the last 30 days.",
    h1: "For operators",
    lead: "Read GET /api/v1/delivery/sellers.json to see which listings delivered in the last 30 days.",
    codeLabel: "GET /api/v1/delivery/sellers.json",
    code: `curl -s '${SITE_URL}/api/v1/delivery/sellers.json?min_delivered=1'`,
  },
};
