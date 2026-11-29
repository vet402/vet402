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

export function chainsHubFaq(readable: boolean, readAt: string | null): AeoFaqItem[] {
  const items: AeoFaqItem[] = [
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
  stats: { l1: { attempts: number; settled: number; delivered: number } } | null,
): AeoFaqItem[] {
  const headline =
    live && stats && readAt
      ? `vet402 has attempted ${fmt(stats.l1.attempts)} paid x402 purchases. ${fmt(stats.l1.settled)} settled on-chain and ${fmt(stats.l1.delivered)} came back delivered, as of ${readAt.slice(0, 10)} (UTC).`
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

export function sellerReputationApiFaq(): AeoFaqItem[] {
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
      answer: `GET /api/v1/check needs no API key. It shares the per-IP limit with POST /api/v1/resolve (${keylessResolvePerMinute()} requests a minute). ${KEYLESS_READ_STOP}`,
    },
    {
      question: "How do ALLOW, WARN, and BLOCK work on the seller reputation API?",
      answer: verdictAnswer,
    },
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
      question: "Does vet402 refund a failed x402 payment?",
      answer: "No. vet402 records past purchases. It does not insure a payment, hold customer funds, or refund one. The x402 refunds page explains when a refund is possible.",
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