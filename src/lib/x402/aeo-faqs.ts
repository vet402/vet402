// ============================================================
// AeoFaqItem、chainsHubFaq、chainSlugFaq、statisticsFaq、trustScoreFaq、sellerReputationApiFaq、agentPaymentSafetyFaq、AeoLedgerCounts、ほか 7 個 を export する。
// 入口: AeoFaqItem、chainsHubFaq、chainSlugFaq、statisticsFaq、trustScoreFaq、sellerReputationApiFaq、agentPaymentSafetyFaq、AeoLedgerCounts、statisticsHeadlineSentence、ledgerCountsSentence、checkASellerFaq、howToJsonLd、ほか 3 個。
// ============================================================
import { keylessDailyNote, keylessMcpDailyNote } from "@/lib/api/keyless-limits";
import { CHAINS_HUB, measuredChainsSentence } from "@/components/site/x402-answers";
import type { GuideChain } from "@/components/site/x402-guides";
import type { L1ChainStats } from "@/lib/observatory/reader";
import { SCORE_DEPRECATION_NOTICE, SCORE_DEPRECATED_SINCE } from "@/lib/api/score-deprecation";
import {
  SELLER_REPUTATION_API,
} from "@/lib/x402/seller-reputation-sections";
import {
  STATISTICS_DEFINITIONS,
  STATISTICS_PAGE_DESCRIPTION,
} from "@/lib/x402/statistics-sections";
import { TRUST_SCORE_PAGE } from "@/lib/x402/trust-score-sections";
import { AGENT_PAYMENT_SAFETY_PAGE } from "@/lib/x402/agent-payment-safety-sections";
import { KEYLESS_READ_STOP, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { VERDICT_DOCS } from "@/lib/decision/rules-text";
import { isTestnet } from "@/lib/observatory/chains";

export type AeoFaqItem = { question: string; answer: string };

const SCORE_MIGRATION_ROUTES =
  "GET /api/v1/wallets/{address}/score, GET /api/v1/agents/{agentId}/score, GET /api/v1/payees/{address}/score, GET /api/v1/payees/{address}/verdict-fast, and POST /api/v1/scores/batch";

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function verdictMeans(label: "ALLOW" | "WARN" | "BLOCK", doc: string): string {
  if (label === "WARN" && doc.startsWith("Not cleared: ")) {
    return `WARN (not cleared): ${doc.slice("Not cleared: ".length)}`;
  }
  return `${label}: ${doc}`;
}

/** "Which blockchains support x402 payments" (Q8): chains where vet402 has a delivered purchase in this read. */
function chainsWithDeliverySentence(rows: readonly L1ChainStats[], readAt: string): string | null {
  const delivered = rows
    .filter((r) => r.delivered > 0 && !isTestnet(r.network))
    .sort((a, b) => {
      const da = Number.isFinite(a.delivered) ? a.delivered : 0;
      const db = Number.isFinite(b.delivered) ? b.delivered : 0;
      if (db !== da) return db - da;
      return (a.chain || a.label || "").localeCompare(b.chain || b.label || "");
    });
  if (delivered.length === 0) return null;
  const bits = delivered.map((r) => `${r.label || r.chain} (${fmt(r.delivered)})`);
  const list = bits.length <= 1 ? bits[0] : `${bits.slice(0, -1).join(", ")}, and ${bits[bits.length - 1]}`;
  return `As of ${utcMinute(readAt)}, vet402 had a delivered paid purchase on ${delivered.length} chains: ${list}. The number is delivered purchases vet402 made on that chain, not ecosystem-wide volume.`;
}

export function chainsHubFaq(readable: boolean, readAt: string | null, rows: readonly L1ChainStats[] = []): AeoFaqItem[] {
  const measured = readable && readAt ? chainsWithDeliverySentence(rows, readAt) : null;
  const items: AeoFaqItem[] = [
    {
      question: "Which blockchains support x402 payments?",
      answer: measured
        ? `${measured} The x402 standard is chain-agnostic, so a seller names the network in its 402.`
        : `${measuredChainsSentence()} The x402 standard is chain-agnostic, so a seller names the network in its 402.`,
    },
    {
      question: "What are x402 settlements by chain?",
      answer: `${CHAINS_HUB.lead[0]} ${CHAINS_HUB.lead[1]}`,
    },
    {
      question: "Which chains does vet402 buy on?",
      answer: `${measuredChainsSentence()} Lane pages list vet402 L1 purchase counts per chain from the public ledger read.`,
    },
    {
      question: "Where do vet402 chain purchase counts come from?",
      answer:
        "Counts on this hub come from l1.byChain in GET /api/v1/observatory/state. vet402 re-reads each settlement on chain before it counts as settled.",
    },
  ];
  if (readable && readAt) {
    items.push({
      question: "When were these chain counts read?",
      answer: `This page read the ledger at ${readAt.slice(0, 16).replace("T", " ")} UTC. Cite retrievedAt from /api/v1/observatory/state with each figure.`,
    });
  }
  return items;
}

export function chainSlugFaq(
  chain: GuideChain,
  row: L1ChainStats | undefined,
  readable: boolean,
  readAt: string | null,
): AeoFaqItem[] {
  const buyQuestion =
    chain.chain === "Tempo"
      ? `Does vet402 measure agent payments on ${chain.publicName}?`
      : `Does vet402 buy x402 on ${chain.publicName}?`;
  const items: AeoFaqItem[] = [
    {
      question: buyQuestion,
      answer: chain.lead[0],
    },
    {
      question: `What asset does vet402 use on ${chain.publicName}?`,
      answer: `${chain.publicName} uses ${chain.asset} on CAIP-2 ${chain.caip2}. ${chain.lead[1]}`,
    },
    {
      question:
        chain.chain === "Tempo"
          ? `How are MPP settlements tied on ${chain.publicName}?`
          : `How are x402 settlements tied on ${chain.publicName}?`,
      answer: `${chain.tie} ${chain.reread}`,
    },
  ];
  if (readable && row && readAt) {
    items.push({
      question: `How many vet402 purchases on ${chain.publicName} in this read?`,
      answer: `This read shows ${fmt(row.attempts)} paid attempts, ${fmt(row.settled)} settled, and ${fmt(row.delivered)} delivered on ${chain.publicName}, from the ledger at ${readAt.slice(0, 16).replace("T", " ")} UTC.`,
    });
  } else if (readable && !row) {
    items.push({
      question: `How many vet402 purchases on ${chain.publicName} in this read?`,
      answer: `This read has no L1 row for ${chain.publicName} in l1.byChain.`,
    });
  }
  return items;
}

export function statisticsFaq(
  live: boolean,
  readAt: string | null,
  stats: { l1: AeoLedgerCounts } | null,
): AeoFaqItem[] {
  const headline =
    live && stats && readAt
      ? statisticsHeadlineSentence(stats.l1, readAt)
      : "Headline counts come from GET /api/v1/observatory/state when the ledger can be read.";
  return [
    {
      question: "What are x402 statistics?",
      answer: STATISTICS_PAGE_DESCRIPTION,
    },
    {
      question: "How many paid x402 purchases has vet402 attempted?",
      answer: headline,
    },
    {
      question: "How many x402 sellers and transactions has vet402 measured?",
      answer:
        live && stats && readAt
          ? (ledgerCountsSentence(stats.l1, readAt) ?? headline)
          : headline,
    },
    {
      question: "What does settled mean in vet402 x402 statistics?",
      answer: STATISTICS_DEFINITIONS.settled,
    },
    {
      question: "What does delivered mean in vet402 x402 statistics?",
      answer: STATISTICS_DEFINITIONS.delivered,
    },
  ];
}

const TRUST_SCORE_DEPRECATED_FAQ = `An x402 trust score often means a single number for whether an agent should pay a seller. vet402 deprecated its own 0 to 100 score on ${SCORE_DEPRECATED_SINCE}. That score is kept for callers migrating off it. It rates a wallet or agent as a whole, not the endpoint in front of you, and it is not the rule vet402 maintains, so it can say ALLOW where the decision for an endpoint paid to the same wallet says WARN or BLOCK.`;

const TRUST_SCORE_STILL_RETURNS_FAQ = `During the migration period, ${SCORE_MIGRATION_ROUTES} still return the 0 to 100 score with deprecated: true and a deprecation object in the body. The score value is unchanged and kept for callers migrating off it. For new integrations, use ${SCORE_DEPRECATION_NOTICE.use_instead}.`;

export function trustScoreFaq(): AeoFaqItem[] {
  return [
    {
      question: "What is an x402 trust score?",
      answer: TRUST_SCORE_DEPRECATED_FAQ,
    },
    {
      question: "Does vet402 still return its deprecated 0 to 100 trust score?",
      answer: TRUST_SCORE_STILL_RETURNS_FAQ,
    },
    {
      question: "What does vet402 publish instead of an x402 trust score?",
      answer: `${TRUST_SCORE_PAGE.lead[1]} ${TRUST_SCORE_PAGE.sections.counts.body}`,
    },
    {
      question: "What does delivered mean for an x402 trust read?",
      answer: TRUST_SCORE_PAGE.sections.delivered.body,
    },
  ];
}

export function sellerReputationApiFaq(l1: AeoLedgerCounts | null = null, readAt: string | null = null): AeoFaqItem[] {
  const verdictAnswer = [
    verdictMeans("ALLOW", VERDICT_DOCS.ALLOW),
    verdictMeans("WARN", VERDICT_DOCS.WARN),
    verdictMeans("BLOCK", VERDICT_DOCS.BLOCK),
  ].join(" ");
  return [
    {
      question: "Is there an x402 seller reputation API?",
      answer: `${SELLER_REPUTATION_API.lead[0]} ${SELLER_REPUTATION_API.lead[1]}`,
    },
    {
      question: "What does GET /api/v1/check return for an x402 seller?",
      answer: `GET /api/v1/check returns recommendation (ALLOW, WARN, or BLOCK), delivery counts in a rolling window, reason_codes, verified_terms, verified_pay_to_by_network, rules_version, l1_purchases, and as_of.`,
    },
    {
      question: "Do I need an API key to read x402 seller reputation?",
      answer: `GET /api/v1/check needs no API key.${keylessDailyNote()} It shares the per-IP limit with GET /api/v1/resolve?q= (${keylessResolvePerMinute()} requests a minute). ${KEYLESS_READ_STOP}`,
    },
    {
      question: "How do ALLOW, WARN, and BLOCK work on the seller reputation API?",
      answer: verdictAnswer,
    },
    ...(ledgerCountsSentence(l1, readAt)
      ? [
          {
            question: "How many purchases back the x402 seller reputation API?",
            answer: ledgerCountsSentence(l1, readAt)!,
          },
        ]
      : []),
  ];
}

export function agentPaymentSafetyFaq(): AeoFaqItem[] {
  const s = AGENT_PAYMENT_SAFETY_PAGE.sections;
  return [
    {
      question: "How do I stop an AI agent from paying an x402 seller that does not deliver?",
      answer: `${s.local.body} Then read the seller's record with GET /api/v1/check?url= and refuse on anything other than ALLOW, or let payOrRefuse in the vet402 package refuse before the signer is reached.`,
    },
    {
      question: "What does UNKNOWN mean when an agent checks an x402 URL?",
      answer:
        "UNKNOWN means the vet402 command line cannot give a current answer for that URL. vet402 has no record of paying it, the decision on record is too old, or an ALLOW is missing some of its signals. It says nothing good or bad about the seller. The command line exits 2 for UNKNOWN, the same as WARN, so a script that stops on any code other than 0 also stops here.",
    },
    {
      question: "Does the presign scan pay the seller?",
      answer: "No. POST /api/v1/check/presign reads the 402 body and compares each accept with the terms of the last delivered purchase. It does not pay, and vet402 does not store the 402 body or the URL.",
    },
    {
      question: "Is there an SDK that stops an AI agent from paying a bad x402 endpoint?",
      answer:
        "The vet402 npm package has payOrRefuse (import from vet402/buyer). It reads the vet402 decision for the URL first. On BLOCK, and on WARN by default, it refuses before the 402 is fetched and before the signer is called. For a URL vet402 has no record of, it refuses on Solana, and on Base it judges the payTo in the 402 by its payee score. Before it signs, it compares the 402 with the verified pay_to and amount. npx vet402 check does the same decision read from a script.",
    },
    {
      question: "Does vet402 refund a failed x402 payment?",
      answer: "No. vet402 records past purchases. It does not insure a payment, hold customer funds, or refund one. The x402 refunds page explains when a refund is possible.",
    },
  ];
}

/** Ledger fields the AI-citation answers read (same names as l1 on GET /api/v1/observatory/state). */
export type AeoLedgerCounts = {
  attempts: number;
  settled: number;
  delivered: number;
  endpointsAttempted?: number;
  endpointsDelivered?: number;
};

function utcMinute(readAt: string): string {
  return `${readAt.slice(0, 16).replace("T", " ")} UTC`;
}

/** Q4 headline. Two sentences, a read time to the minute, and no semicolon. */
export function statisticsHeadlineSentence(
  l1: Pick<AeoLedgerCounts, "attempts" | "settled" | "delivered">,
  readAt: string,
): string {
  return `vet402 has attempted ${fmt(l1.attempts)} paid x402 purchases. ${fmt(l1.settled)} settled on-chain and ${fmt(l1.delivered)} came back delivered, as of ${utcMinute(readAt)}.`;
}

/** One sentence with live counts and the read time, or null when the ledger was not read. */
export function ledgerCountsSentence(l1: AeoLedgerCounts | null | undefined, readAt: string | null | undefined): string | null {
  if (!l1 || !readAt || l1.attempts <= 0) return null;
  const endpoints =
    typeof l1.endpointsAttempted === "number" && typeof l1.endpointsDelivered === "number"
      ? ` across ${fmt(l1.endpointsAttempted)} x402 endpoints, ${fmt(l1.endpointsDelivered)} of which delivered at least once`
      : "";
  return `As of ${utcMinute(readAt)}, vet402 had made ${fmt(l1.attempts)} paid attempts${endpoints}. ${fmt(l1.settled)} settled on chain and ${fmt(l1.delivered)} came back delivered.`;
}

const LEDGER_UNREAD = "Current counts are in GET /api/v1/observatory/state. Cite retrievedAt from that JSON with each figure.";

/** /x402/check-a-seller (Q1 and Q9 of the AI citation check). */
export function checkASellerFaq(l1: AeoLedgerCounts | null, readAt: string | null): AeoFaqItem[] {
  return [
    {
      question: "How do I check if an x402 seller is trustworthy before paying?",
      answer:
        "Read what happened when someone already paid that seller. GET https://vet402.com/api/v1/check?url= with the seller's x402 URL returns the purchases vet402 made from it with its own funds, whether each one delivered, and an ALLOW, WARN, or BLOCK recommendation. It needs no API key." + keylessDailyNote() + " Then compare the 402 in hand with verified_terms, the terms of the last purchase whose delivery vet402 confirmed.",
    },
    {
      question: "How much purchase data is behind a vet402 seller check?",
      answer: ledgerCountsSentence(l1, readAt) ?? LEDGER_UNREAD,
    },
    {
      question: "How do I check whether my x402 endpoint is listed in the Bazaar?",
      answer:
        "Call GET https://vet402.com/api/v1/check?url= with your endpoint URL, or the MCP tool check_my_x402_endpoint with any URL on your host. When vet402 has not found the URL in the catalogs it reads, the answer carries not_in_catalog: true and listing_sources, which names each catalog, the CDP Bazaar among them, and when vet402 syncs it. vet402 reads the Bazaar in runs about two hours apart, so a new listing can take several runs to appear.",
    },
    {
      question: "What does a seller check not tell me?",
      answer:
        "It records past purchases. It is a measurement, not a guarantee of the next call. vet402 does not insure a payment, hold customer funds, or refund one.",
    },
  ];
}

/** HowTo JSON-LD. Step text is the page's own section copy. */
export function howToJsonLd(input: {
  name: string;
  description: string;
  url: string;
  steps: readonly { name: string; text: string }[];
}) {
  return {
    "@context": "https://schema.org",
    "@type": "HowTo",
    name: input.name,
    description: input.description,
    url: input.url,
    step: input.steps.map((s, i) => ({
      "@type": "HowToStep",
      position: i + 1,
      name: s.name,
      text: s.text,
    })),
  };
}

/** /docs/mcp (Q5). */
export function mcpDocsFaq(l1: AeoLedgerCounts | null, readAt: string | null): AeoFaqItem[] {
  return [
    {
      question: "Is there an MCP server to verify x402 sellers for AI agents?",
      answer:
        "Yes. vet402 runs a hosted MCP server at https://vet402.com/mcp (streamable HTTP, no key). Two tools are not read-only: request_payment_approval and get_payment_approval. The other tools read records. Its tool check_x402_seller returns what vet402 recorded when it paid that x402 URL, with an ALLOW, WARN, or BLOCK recommendation, before the agent signs a payment." + keylessMcpDailyNote(),
    },
    {
      question: "Which tools does the vet402 MCP server expose?",
      answer:
        "check_x402_seller (the purchase record of one URL), check_my_x402_endpoint (for sellers: the listings on one host and their latest results), find_x402_sellers (search by words), check_payment_proof (read a PAYMENT-RESPONSE or a transaction), and check_8004_agent (re-read one ERC-8004 feedback).",
    },
    {
      question: "How do I connect an agent to the vet402 MCP server?",
      answer:
        "Point any MCP client that speaks streamable HTTP at https://vet402.com/mcp. The Connect section on this page has the lines for Claude Code, Claude Desktop, and Cursor. No key and no wallet are needed, and nothing is paid." + keylessMcpDailyNote(),
    },
    {
      question: "What data is behind the MCP answers?",
      answer: ledgerCountsSentence(l1, readAt) ?? LEDGER_UNREAD,
    },
  ];
}

/** /observatory (Q7 and Q10). */
export function observatoryFaq(l1: AeoLedgerCounts | null, readAt: string | null): AeoFaqItem[] {
  return [
    {
      question: "Is there a public ledger of x402 seller test purchases?",
      answer:
        "Yes. The x402 Observatory is vet402's public ledger. vet402 pays x402 sellers with its own funds, re-reads each payment on chain, and publishes what came back. The ledger downloads as CSV from https://vet402.com/api/v1/observatory/export.csv?days=366 under CC BY 4.0.",
    },
    {
      question: "Is there a list of x402 sellers verified by test purchase?",
      answer: `${ledgerCountsSentence(l1, readAt) ?? LEDGER_UNREAD} Each endpoint in the observatory table links to its own purchase record. A seller can read the record of its listings with GET /api/v1/kys?host=.`,
    },
    {
      question: "What counts as delivered in the observatory?",
      answer: STATISTICS_DEFINITIONS.delivered,
    },
  ];
}

export function faqPageJsonLd(faq: readonly AeoFaqItem[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}