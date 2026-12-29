// /for/* audience pages. Snippets come from README, beforePaySnippets, and /docs/mcp.
// tests/for-types.test.ts locks copy, forbidden words, and sitemap rows.
import { keylessDailyNote } from "@/lib/api/keyless-limits";
import { BEFORE_PAY_MCP_LINE, beforePaySnippets } from "@/lib/find/snippets";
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
  /** 2026-12-08 監査 N-3: title が約束する手順（SDK・MCP）を本文に書く。無いページは従来どおり。 */
  sections?: ForTypeSection[];
};

export type ForTypeSection = {
  id: string;
  heading: string;
  paragraphs: string[];
  code?: { label: string; code: string };
};

const sample = HOME_PASTE_EXAMPLE_URL;
const checkCurl =
  beforePaySnippets(sample).find((s) => s.id === "curl")?.code ??
  `curl -sL '${SITE_URL}/api/v1/check?url=${encodeURIComponent(sample).replace(/'/g, "%27")}'`;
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
    sections: [
      {
        id: "answer",
        heading: "What check returns",
        paragraphs: [
          "check from the vet402 package returns a recommendation (ALLOW, WARN or BLOCK) with its reason codes and the terms vet402 paid (verifiedTerms: pay_to, network, price), or UNKNOWN with a reason such as not_found, url_not_on_record or stale.",
          "Decide what UNKNOWN means for your agent before it ships. A common rule is to stop on BLOCK, log WARN with its reason codes, and treat UNKNOWN as unverified rather than as safe. The delivery counts for the last 30 days are in the JSON from GET /api/v1/check and the MCP tool below.",
        ],
      },
      {
        id: "before-pay",
        heading: "A payer that already runs a beforePay hook",
        paragraphs: [
          "From @vet402/sdk 0.10.11, vet402BeforePay plugs into a payer's beforePay hook. It looks up the URL and throws when the answer is BLOCK. Pass refuseWarn: true to refuse WARN as well. Signing and paying stay with your payer.",
          "The hook reads only the URL. To compare the payee in the 402 with the one vet402 paid, POST the 402 body to /api/v1/check/presign before signing. Each accept comes back with terms_match.",
        ],
        code: {
          label: "TypeScript: beforePay hook",
          code: `import { vet402BeforePay } from "@vet402/sdk";\n\n// Method of the paid call (the hook does not see it). Default GET.\nconst beforePay = vet402BeforePay({ method: "POST" });`,
        },
      },
      {
        id: "mcp",
        heading: "MCP: one line in the agent's client",
        paragraphs: [
          "The MCP server is at https://vet402.com/mcp (Streamable HTTP). Add it to the agent's MCP client and call check_x402_seller with the seller URL. It returns the same seller document as GET /api/v1/check, including the 30-day delivery counts and not_in_catalog for an unlisted URL. check_x402_seller needs no key.",
          "Any MCP client that speaks Streamable HTTP can use the same URL. The tool list and the other tools are on the MCP docs page.",
        ],
        code: { label: "Claude Code", code: BEFORE_PAY_MCP_LINE },
      },
      {
        id: "curl",
        heading: "curl, from any language",
        paragraphs: [
          `GET /api/v1/check needs no key.${keylessDailyNote()} Send the seller URL, and the method when it is not GET.`,
        ],
        code: { label: "GET /api/v1/check", code: checkCurl },
      },
    ],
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
      "Marketplace and facilitator operators read GET /api/v1/delivery/sellers.json for per-chain delivery rows vet402 measured in the last 30 days.",
    h1: "For operators",
    lead: "Read GET /api/v1/delivery/sellers.json to see which listings delivered in the last 30 days, per chain vet402 paid on.",
    codeLabel: "GET /api/v1/delivery/sellers.json",
    code: `curl -sL '${SITE_URL}/api/v1/delivery/sellers.json?min_delivered=1'`,
  },
};
