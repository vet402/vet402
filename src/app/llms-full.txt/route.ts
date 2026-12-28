import { operatorPublicNameEn } from "@/lib/operator";
import { sellerPlanClientCapNote } from "@/lib/billing/seller-plan-copy";
import { EOA_ONLY_NOTE } from "@/lib/x402/next-step";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextRequest } from "next/server";
import { recordDiscoverySurfaceHit } from "@/lib/kpi/discovery-surface";
import { decisionRulesTextAt } from "@/lib/decision/rules-text";
import { keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { FAQS } from "@/components/site/faq-data";
import { getAllPosts } from "@/lib/blog";
import {
  OBSERVATORY_VOCABULARY,
  VOCABULARY_GROUP_LABELS,
} from "@/lib/observatory/vocabulary";
import { SITE_URL } from "@/lib/site-url";
import { FRESHNESS_LEAD, freshnessLines } from "@/lib/observatory/freshness";
import { LLM_QUESTIONS } from "@/components/site/x402-answers";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { CREDENTIALS, credentialLines } from "@/lib/about/credentials";
import {
  PRO_KEYLESS_PUBLIC_URL,
  PRO_USDC_DOCS_HREF,
  proKeylessOfferSentence,
  proUsdcClientCapNote,
  proUsdcOfferSentence,
} from "@/lib/billing/pro-usdc-copy";

export const dynamic = "force-dynamic";

/**
 * llmstxt.org optional companion: the full citable text, generated from the
 * same modules the HTML pages render so a second copy cannot drift.
 */
// No fallback: a missing file must fail the build, not ship llms-full.txt without the rules text.
function llmsFullProse(): string {
  return readFileSync(join(process.cwd(), "public/llms-full-prose.txt"), "utf8").trimEnd();
}

export function GET(request: NextRequest) {
  recordDiscoverySurfaceHit(request, "discovery:llms-full-txt");
  const at = new Date();
  const decisionRulesText = decisionRulesTextAt(at);
  const posts = getAllPosts();
  const prose = llmsFullProse();
  // 2026-09-05 LLMO: 語彙は /observatory/methodology §10 と DefinedTermSet
  // JSON-LD と同じ配列から出す。ここに転記すると片方だけ直る日が来る。
  const vocabulary = (Object.keys(VOCABULARY_GROUP_LABELS) as (keyof typeof VOCABULARY_GROUP_LABELS)[])
    .map((group) => {
      const terms = OBSERVATORY_VOCABULARY.filter((t) => t.group === group)
        .map((t) => `- \`${t.term}\` — ${t.definition}`)
        .join("\n");
      return `### ${VOCABULARY_GROUP_LABELS[group]}\n\n${terms}`;
    })
    .join("\n\n");
  const faq = FAQS.map((item, i) => `### ${i + 1}. ${item.question}\n\n${item.answer}`).join("\n\n");
  const blog = posts
    .map((post) => {
      const note = post.editorsNote ? `\n\n_${post.editorsNote}_\n` : "";
      return `## ${post.title}\n\nPublished ${post.publishedAt}. Updated ${post.updatedAt}.\nCanonical: ${SITE_URL}/blog/${post.slug}${note}\n\n${
        post.hasBlocks ? `${post.description}\n\nFull text with commands: ${SITE_URL}/blog/${post.slug}.md` : post.body.join("\n\n")
      }`;
    })
    .join("\n\n---\n\n");

  const body = `# vet402 — full source for language models

> Independent verification of the x402 agent-payment economy. This file is generated from the same FAQ and blog modules the HTML pages use. For the index of live endpoints, cite ${SITE_URL}/llms.txt. For current measurements, cite ${SITE_URL}/observatory and ${SITE_URL}/observatory/methodology. Quote a rate that those pages publish. x402 is an HTTP 402 payment protocol for AI agents.

The production URL is ${SITE_URL}. Formerly named "Vouch"; renamed to vet402 in August 2026.

## Questions

${LLM_QUESTIONS.map((q) => `### ${q.question}\n\n${q.lead.join(" ")}\n\n${SITE_URL}${q.path}`).join("\n\n")}

${GUIDE_CHAINS.map((c) => `${SITE_URL}/x402/chains/${c.slug}`).join("\n")}
${SITE_URL}/x402/report/2026-11

## Verification levels (published methodology)

- L0 Liveness — does the endpoint answer correctly? Probe, no purchase. Output: pass / fail / unverified.
- L1 Settle-through — does the payment settle, and does a non-empty 2xx come back? Real purchase. Output: n of m settled, n delivered, latency. settled = vet402 re-read the transfer on-chain; delivered = settled AND the paid request answered HTTP 2xx other than 202 Accepted, with a non-empty body, or answered 202 Accepted and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1). A settled attempt that answered 4xx or 5xx moved money without returning the thing being sold, and is never reported as delivered.
- L2 Conformance — does the response match the seller's own declaration? Purchase plus machine diff. Output: match / mismatch / no_declaration / not_checked (the ledger column l2_schema).
  Decision and facts documents store conform, mismatch, undeclared, or not_checked: conform is written when the re-read L2 value (l2_reading) of the latest delivery is match, mismatch is written when that re-read value is mismatch (an older mismatch row with no recorded reason is re-read first, and a cut body reads not_checked), and in the other cases the decision word is not_checked when the current declaration names output (a required key or an example property) or when the purchase row of the latest delivery recorded a declaration and its re-read value is not_checked, and undeclared when neither holds.
- L3 Quality — is the content any good? Not built. No L3 opinion is published.

A result is labelled by the level that produced it and never moves up a level. The 0 to 100 ALLOW, WARN, or BLOCK score API was deprecated in September 2026 and is never reported as an L0 to L2 result. Use GET /api/v1/check?url= or GET /api/v1/resources/{resourceId}/decision for a seller check.

## Vocabulary (published methodology)

Every word vet402 publishes measurements in, one sentence each. Canonical page: ${SITE_URL}/observatory/methodology#vocabulary — the sections above that index expand each term in context.

${vocabulary}

## FAQ

${faq}

## Blog

${blog}

## Pro

- ${proKeylessOfferSentence()} Send a POST to this URL, a GET does not sell it: POST ${PRO_KEYLESS_PUBLIC_URL}
- ${proUsdcOfferSentence()} ${SITE_URL}${PRO_USDC_DOCS_HREF}
- ${proUsdcClientCapNote()}
- Seller plan (POST ${SITE_URL}/api/v1/billing/seller-plan): ${sellerPlanClientCapNote()}
- ${EOA_ONLY_NOTE}

## Machine endpoints

- ${SITE_URL}/llms.txt — index
- ${SITE_URL}/openapi.yaml — OpenAPI 3.1
- ${SITE_URL}/blog/rss.xml — blog RSS
- ${SITE_URL}/api/v1/accuracy — accuracy ledger JSON (caveats in the payload)
- ${SITE_URL}/api/v1/resolve?q= — reverse lookup (URL / domain / address / tx / payee_id → object ids), no key
- ${SITE_URL}/api/v1/resources/{resourceId} — one Resource with payees and links, no key
- ${SITE_URL}/api/v1/resources/{resourceId}/decision — facts + ALLOW / WARN / BLOCK in one document, key-less at ${keylessDecisionPerMinute()}/min per IP (same body with a key); the transitional score is left out unless include_score=1 (then superseded_by: "recommendation"); every reason code is explained at ${SITE_URL}/docs/api#reason-codes; ${decisionRulesText} verified_terms (since 2026-09-29) carries the pay_to, asset, amount (base units, 6 decimals), network and scheme vet402 paid on the last purchase whose delivery it confirmed (null on XRPL until the issuer is recorded; 0x addresses lowercase) — if the 402 you received has a different payTo, asset, network or scheme, or a higher amount, do not pay; verified_pay_to_by_network (since 2026-11-22, role=payer) lists the payTo vet402 paid and confirmed delivery to, per network (network, pay_to, purchase_id, verified_at; newest first, at most 10; [] for role=payee or when nothing was delivered; XRPL left out) — if the network and payTo pair of the 402 you received is not in it, vet402 has not verified that recipient on that network; add amount_usd / max_per_tx_usd / min_l1_deliveries / require_vet402_allow (default true: a WARN refuses with payee_recommendation_not_allow; false waives it and needs min_l1_deliveries >= 1) to get caller_policy (your rule applied server-side, SDK words: price_above_ceiling, evidence_unavailable, payee_recommendation_block, payee_recommendation_not_allow, insufficient_delivery_evidence)
- ${SITE_URL}/api/v1/judgments/{file}: daily judgments JSON (index.json, index-{00..ff}.json, {resource_id}.json), key-less, no IP cap, cached at the CDN until the next UTC day, CC-BY-4.0
- ${SITE_URL}/api/v1/endpoints/{endpointId} — one Endpoint (sha256 id or observatory uuid), no key
- ${SITE_URL}/api/v1/endpoints/{endpointId}/payees — endpoint → payees[], no key
- ${SITE_URL}/api/v1/payees/{address}/endpoints — payee → endpoints[], no key
- ${SITE_URL}/api/v1/observatory/endpoints/{id}/facts — L0–L2 seller facts, no score, no key
- ${SITE_URL}/api/v1/census/summary — settlements raw and real side by side, no key
- ${SITE_URL}/api/v1/observatory/corrections — correction log as JSON, no key; every row readable through page.nextCursor (?cursor=), total counts the rows matching endpoint and reason
- ${SITE_URL}/api/v1/observatory/export.csv (about 8 MB for days=366, do not load into a model): L1 purchase ledger as CSV, no key, purchase_id joins a row to its correction rows
- ${SITE_URL}/api/v1/observatory/l0/export.csv (about 40 MB, do not load into a model): latest public L0 verdict per endpoint as CSV (the data behind the state L0 counts), no key
- ${SITE_URL}/api/v1/sellers/export.csv (about 33 MB, do not load into a model): the /sellers classification per active Base listing as CSV (counting by outcome gives the page totals), no key
- ${SITE_URL}/observatory — L0/L1/L2 register

## Who builds vet402

${CREDENTIALS.builder.builderName} builds vet402 alone. The site is published by ${operatorPublicNameEn()}. Track record (the same record as ${SITE_URL}/about and the funding rows of ${SITE_URL}/legal/notice#relationships):

${credentialLines().join("\n")}


## Reference: API, rules text and field glossary

${prose}


## Freshness

The measurement schedule is in the Freshness section of ${SITE_URL}/llms.txt. How old a copy of each surface can be:

- ${FRESHNESS_LEAD}
${freshnessLines().map((l) => `  ${l}`).join("\n")}

Cite with the page URL and a retrieval date. Content current as of 2026-10-26.
`;

  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
