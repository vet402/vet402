/**
 * FAQ の設問と答え。/faq が描画し、LP が Q1（x402 とは何か）を引用する。
 *
 * 2026-08-13 UX監査R1: LP は "x402" を12回使って一度も定義していなかった
 * （実測: 定義 0回）。この分野を知らない読者は最初の段落で降りる。定義は
 * 既に /faq の Q1 に承認済みの文章として在ったので、新しいコピーを書かずに
 * ここへ出して LP から引用する。2箇所に同じ文が転記されると片方だけが
 * 直る日が来るので、正典はこのファイル1つにする。
 *
 * 中身は /faq が持っていたものと1文字も変えていない。
 */
import { freePlanDailyDecisionNote, keylessDailyNote } from "@/lib/api/keyless-limits";
import {
  CDP_GET_DISCOVERED_URL,
  listingSource,
  NOT_LISTED_FAQ_ID,
  sellerWellKnownPublicUrlsText,
  syncTimesText,
} from "@/lib/observatory/listing-sources";
import { DECLARED_BODY_MAX_BYTES } from "@/lib/observatory/declared-input-rules";
import { BILLING_PLANS } from "@/lib/billing/plans";
import {
  EIP3009_CHAINS_TEXT,
  PINNED_ASSETS_TEXT,
  PINNED_ASSETS_WITH_ISSUER_TEXT,
} from "@/lib/observatory/settlement-assets";

/** id は /faq の節の錨（任意）。resolver の not_found.documentation が指す節に付ける。 */
export type FaqItem = { question: string; answer: string; id?: string };

// 2026-10-21: 売り手が resolver の not_in_catalog を受け取り、どこから掲載を読むのか・どうすれば載るのかが
// どこにも書かれていないと問い合わせてきた。出どころと時刻は listing-sources.ts が正典（resolver と同じ値）。
// 読み手は英語が母語でない売り手を想定し、短い文と日常語で書く。we/our/us・セミコロン・ダッシュを使わない。
const BAZAAR = listingSource("cdp_bazaar");
const MPP = listingSource("mpp_directory");
const CIRCLE = listingSource("circle_discovery");
const BLOCKY402 = listingSource("blocky402_discovery");
const CELO_DISCOVERY = listingSource("celo_discovery");
const SELLER_WELL_KNOWN = listingSource("seller_well_known");
const SELLER_WELL_KNOWN_URLS_TEXT = sellerWellKnownPublicUrlsText();
const INDEX402 = listingSource("402index");
const USEBUY_CATALOG = listingSource("usebuy_catalog");
const INCENTIV = listingSource("incentiv_discovery");
const RAIL402 = listingSource("rail402_discovery");
const CELO_8004 = listingSource("celo_8004_registration");
const FREE_SCORE_LOOKUPS = BILLING_PLANS.free.monthlyLimit.toLocaleString("en");

export const FAQS: FaqItem[] = [
  {
    question: "What is x402?",
    answer:
      "x402 is a machine-payment protocol built on the HTTP 402 \"Payment Required\" status code. An API returns 402 with payment terms, the caller (often an AI agent) pays on-chain, and retries the request with proof of payment attached. There's no account, no invoice, and no human approving the transaction. That is what makes it fast for agent-to-agent commerce, and also what makes it blind: the provider sees the payment only after it has already settled.",
  },
  {
    question: "What is ERC-8004?",
    answer:
      "ERC-8004 is an Ethereum standard for on-chain agent identity and reputation. It gives an autonomous agent a registered identity (an agent ID) that can accumulate reputation signals over time, separate from any single wallet address. vet402 reads ERC-8004 identity and reputation data, alongside raw wallet activity, as one of the signal groups behind its older 0 to 100 trust score, which is deprecated.",
  },
  {
    question: "What does vet402 actually compute?",
    answer:
      "vet402 publishes three measurements. L0 asks whether the payment wall answers a valid 402. L1 asks whether a real purchase settled and the paid request answered 2xx other than 202 with a non-empty body, or answered 202 and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1). L2 asks whether that response matches the seller's own declaration, when the seller publishes one. None of them checks that the content is right. The decision API returns ALLOW, WARN, or BLOCK from those records. A separate 0 to 100 score with its own recommendation is an older signal for API callers. A score is never printed as an L0 to L2 result.",
  },
  {
    question: "Is a vet402 score a guarantee or a credit assessment?",
    answer:
      "No. Scores are informational signals derived from public on-chain data and ERC-8004 records. They do not constitute a guarantee, a credit assessment, KYC, or legal certification of any counterparty. Every API response that carries a score or a published rate includes this disclaimer directly in the payload, so it travels with the data.",
  },
  {
    question: "Who is vet402 for: agents, or the providers agents pay?",
    answer:
      "Primarily the agent developer who is about to pay an x402 endpoint and wants to know, before the money moves, whether that endpoint actually settles and delivers. The observatory's L0/L1/L2 facts and the decision API exist for that call. The other direction is served too: an x402 API provider that accepts payment from agents it has never seen can check the payer's score first. The API doesn't assume which side of the transaction is calling it. Providers look up their own purchase results at /sellers.",
  },
  {
    question: "Is there an established competitor doing this already?",
    answer:
      "Not as a dedicated category yet. x402 and ERC-8004 only shipped in 2025, so \"score a payee before an agent pays them, specifically for x402 machine payments\" isn't a shelf with incumbents on it the way wallet AML screening or credit scoring is. General crypto wallet-risk tools score addresses for sanctions and fraud exposure, not for x402 payment trust; general agent-identity and reputation projects don't yet gate a payment decision in the request path. Independent measurement of x402 is not empty, and it would be wrong to imply it is: probe402 is a dedicated x402 observatory that probes a catalog of its own (16,118 endpoints as of 2026-09-04), and on 2026-09-03 it published a finding about vet402's own probe cadence that was correct. What vet402 does that nothing else in the catalog has matched yet is buy from the endpoint with its own funds and publish the receipt, so the record is settle-through evidence rather than liveness alone. There's no incumbent to unseat on the paid-decision side, but that also means the need is still being proven out as x402 transaction volume grows, not a solved problem vet402 is improving on.",
  },
  {
    question: "Does vet402 take custody of funds?",
    answer:
      "No. vet402 never holds, moves, or has signing authority over customer funds: there is no wallet you deposit into, no balance vet402 holds for you, and no key of yours vet402 can sign with. vet402 does spend its own funds. The observatory's L1 layer buys from x402 endpoints with an operator wallet, which is the whole point of a settle-through record, so \"vet402 touches no money at all\" would be false. The SDK's SpendGuard module (non-custodial) helps an agent apply spend policy locally before it pays; the scoring API itself only returns scores and records settlement attestations after a payment has already happened on-chain. This describes the checks, the records, and the paid calls. It does not describe vet402 Protect, a separate product in which a payment waits in a smart contract until it is released or returned.",
  },
  {
    question: "Which chain does vet402 support?",
    answer:
      `The 0 to 100 payee, wallet, and agent score APIs were deprecated in September 2026. For a payment decision, use GET /api/v1/check?url= or GET /api/v1/resources/{resourceId}/decision. Those deprecated score routes read wallet and ERC-8004 signals from Base mainnet, and an unknown or disabled chain on that API is a 400, never a silent fallback. The observatory is a separate system: L0 probes run across every chain in the public x402 discovery catalog, and /observatory/state reports the per-chain breakdown. L1 purchases run on the chains whose payer lane is switched on; the chains they have actually bought on, with their counts, are the l1.byChain rows of /api/v1/observatory/state and the by-chain table in section 3 of /observatory/state. Settlement is re-read on-chain with a binding back to the signature vet402 itself generated, and what does the binding differs by chain: on ${EIP3009_CHAINS_TEXT} the EIP-3009 authorization nonce, on Solana a memo vet402 wrote itself, on Tempo the indexed memo of a TIP-20 TransferWithMemo, on XRPL the hash of the blob vet402 signed. The settlement asset is ${PINNED_ASSETS_WITH_ISSUER_TEXT}. Stellar is re-read for payer, payee, amount and asset, and is published as amount and payee. A purchase on a chain vet402 has built no re-reader for stays at settle_claimed rather than being promoted on evidence it does not hold.`,
  },
  {
    question: "What is the difference between the observatory and a score?",
    answer:
      "The observatory publishes catalog measurements: L0 liveness (pass / fail / unverified) and, on each endpoint page, L1 settle-through when a purchase has been made. Those are not 0 to 100 scores. The payee, wallet, and agent score APIs were the older 0 to 100 ALLOW / WARN / BLOCK products, and vet402 deprecated them in September 2026. The ALLOW, WARN, or BLOCK of the decision API comes from the L0 to L2 records and has no score behind it. A score is never reported as an L0-L2 result.",
  },
  {
    // 2026-09-05 AEO: 「settled とは何か」「L1 はどう測るのか」は観測所の
    // 中心語なのに、1 問 1 答で答える面がどこにも無かった（方法論 §6 の
    // 長い段落を読ませるしかなかった）。答えの 1 文目は
    // src/lib/observatory/vocabulary.ts の定義と 1 文字も違わない
    // （tests/faq-answers-directly.test.ts が突合する）。
    question: "What does settled mean on vet402?",
    answer:
      `settled means vet402 re-read the transaction on-chain and found a transfer from the vet402 payer, to the payee the catalog declares, for the declared amount, in that chain's pinned settlement asset. The asset is ${PINNED_ASSETS_WITH_ISSUER_TEXT}. On Tempo the directory lists no recipient, so the payee is the one L0 learned from the challenge. Through Circle Gateway on Arc one batch transaction can settle many payments and there is no separate transfer to the payee: Circle's Gateway API names the batch for the purchase's nonce, and vet402 checks the buyer's debit in that batch. How tightly that transfer is tied to the one purchase is published at two strengths, and each settled row is in exactly one. Nonce-bound means the re-read matched the one-time value stored for that purchase, so the transaction is the one for this purchase. That value is the EIP-3009 authorization nonce on ${EIP3009_CHAINS_TEXT}, a memo vet402 wrote on Solana, the indexed memo of a TIP-20 TransferWithMemo on Tempo, or the hash of the signed blob on XRPL. Stellar is not in this count. The Stellar re-read checks payer, payee, amount and asset. Amount and payee means the re-read matched payer, payee, amount and asset and did not bind a one-time value. That tier holds the rows that settled before the binding shipped at 2026-09-04T12:00:00Z, and it holds Stellar rows. A transfer of the same amount between the same two wallets would also have matched. The counts are l1.settledNonceBound and l1.settledAmountPayeeOnly in /api/v1/observatory/state. It is never inferred from the seller's own claim: a receipt the seller returns is recorded as settle_claimed until vet402 has re-read it. delivered is the separate count. The attempt is settled and the paid request also answered HTTP 2xx other than 202 Accepted, with a non-empty body, or answered 202 Accepted and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1). It does not show that the content is right. A paid attempt that answered 4xx (settled, or refused with no settlement receipt) is published as inconclusive instead of counted against the seller: vet402 buys with no API key of the seller's and sends {} as the POST body when the seller declares none, so a 4xx cannot be separated from a request vet402 formed wrongly. So is a 402 or 5xx from 2026-09-13 00:00 to 2026-09-15 23:49 UTC, when vet402's own payer wallet had run out of USDC. Those rows stay published with their HTTP code and are out of the denominator for delivered.`,
  },
  {
    question: "How is L1 measured?",
    answer:
      `L1 is a real, budget-capped purchase of that chain's pinned asset (${PINNED_ASSETS_TEXT}). vet402 requests unpaid first to read the 402 challenge, then will refuse to proceed unless the scheme, the network, the asset and the price all match what the catalog declared; a per-purchase ceiling and a daily budget are checked against a database ledger, not memory, before every signature. Purchases are made under vet402's own User-Agent (vet402-observatory-l1/1.0, which links back to the methodology page) and rate-limited to one per endpoint per sweep window (a named priority list of hosts, plus up to 10 high-demand listings that share a payTo address or a host with a delivered purchase, is bought from more often, and both rules are published on the methodology page). Every refusal is recorded alongside every purchase, and the result publishes the same way whether it passes or fails.`,
  },
  {
    question: "Do I need an account?",
    answer:
      `No. The observatory (catalog measurements) and the payee lookup are public. Seller checks need no key and do not count against the monthly quota.${keylessDailyNote()} An API key is for keyed calls that draw the monthly quota: ${FREE_SCORE_LOOKUPS} a month on Free, then upgrade from Billing after you have a key.${freePlanDailyDecisionNote()}`,
  },
  {
    question: "How much does it cost?",
    answer:
      `Public pages are free. A free key includes ${FREE_SCORE_LOOKUPS} keyed calls a month. Paid plans raise that quota. Upgrade from the dashboard once a key exists. See Access tiers on the homepage.`,
  },
  {
    question: "I lost my API key. How do I get back in?",
    answer:
      "The key is shown once at signup and is not stored in recoverable form. If this browser is still signed in to the dashboard, open API keys and choose Replace secret: the same key gets a new secret, shown once, and the old secret stops working at once. Plan, quota and settings stay with the key. If the session expired, email support@vet402.com from the address you used at signup: vet402 issues a replacement after verifying control. Signing up again with the same email is refused.",
  },
  {
    question: "How do I integrate it?",
    answer:
      "Start with GET /api/v1/check?url= for the seller URL. It returns what vet402 recorded when it paid that URL, including recommendation, delivery, verified_terms, and recent purchases. When you already hold a resource_id, GET /api/v1/resources/:resourceId/decision returns the L0/L1/L2 facts and an ALLOW / WARN / BLOCK recommendation in one document. The older per-subject score routes were deprecated in September 2026: a payee (GET /api/v1/payees/:address/score), a payer wallet (GET /api/v1/wallets/:address/score), or an agent ID (GET /api/v1/agents/:agentId/score), batched up to 25 at once. They still answer for callers migrating off them. New integrations use check and decision. Full request/response shapes, error codes, and an OpenAPI schema are on the API reference page.",
  },
  {
    id: NOT_LISTED_FAQ_ID,
    question: "Why is my endpoint not listed?",
    answer:
      `vet402 lists an x402 endpoint when the endpoint is in the ${BAZAAR.name} (${BAZAAR.url}). ` +
      `The syncs of that catalog are scheduled roughly two hours apart, at ${syncTimesText(BAZAAR.sync_times_utc)}. A sync can start later within its scheduled hour. A sync reads the catalog page by page and continues from the page where the previous sync stopped. A sync that stops early adds the pages it read and not the rest. ` +
      `So your route appears on vet402 after a sync that reads the page with your route. ` +
      `vet402 also reads the ${CIRCLE.name} (${CIRCLE.url}). The sync of that catalog starts at ${syncTimesText(CIRCLE.sync_times_utc)}. ` +
      `For Tempo, vet402 also reads the MPP directory (${MPP.url}), with a sync that starts at ${syncTimesText(MPP.sync_times_utc)}. ` +
      `For Hedera, vet402 also reads the ${BLOCKY402.name} list (${BLOCKY402.url}), with a sync that starts at ${syncTimesText(BLOCKY402.sync_times_utc)}. ` +
      `For Celo, vet402 also reads the ${CELO_DISCOVERY.name} list (${CELO_DISCOVERY.url}), with a sync that starts at ${syncTimesText(CELO_DISCOVERY.sync_times_utc)}. ` +
      `vet402 also reads the /.well-known/x402 list some sellers publish on their own host (${SELLER_WELL_KNOWN_URLS_TEXT}), with a sync that starts at ${syncTimesText(SELLER_WELL_KNOWN.sync_times_utc)}. ` +
      `vet402 also reads the ${INDEX402.name} (${INDEX402.url}), with a sync that starts at ${syncTimesText(INDEX402.sync_times_utc)}. ` +
      `For gateway.usebuy.ai, vet402 also reads the ${USEBUY_CATALOG.name} (${USEBUY_CATALOG.url}), with a sync that starts at ${syncTimesText(USEBUY_CATALOG.sync_times_utc)}. ` +
      `For Incentiv (eip155:24101), vet402 also reads the ${INCENTIV.name} (${INCENTIV.url}), with a sync that starts at ${syncTimesText(INCENTIV.sync_times_utc)}. ` +
      `For Stellar on Rail402, vet402 also reads the ${RAIL402.name} (${RAIL402.url}), with a sync that starts at ${syncTimesText(RAIL402.sync_times_utc)}. ` +
      `vet402 also keeps a small manual list of x402 sellers found via ERC-8004 registration on Celo. EIP-8004 (${CELO_8004.url}) describes the registration standard. vet402 does not fetch that page for sync. The manual list sync starts at ${syncTimesText(CELO_8004.sync_times_utc)}. That list is not an endorsement of any registration. ` +
      `There is no application to vet402 and no fee. ` +
      `The CDP Bazaar belongs to CDP. Whether a route enters the CDP Bazaar is decided by CDP's index, not by vet402. ` +
      `CDP's docs say a route is indexed after it declares the Bazaar extension, answers 402, and a payment for it settles through the CDP facilitator. ` +
      `A route that does those things can still be left out by CDP. ` +
      `Circle x402 discovery is Circle's own list. vet402 does not decide which routes it includes. ` +
      `Circle's docs say a route enters that list after the service is payable (it answers 402 when unpaid and serves the resource when paid), an OpenAPI spec is published, and Circle approves the intake form. ` +
      `Circle screens the payout wallet and health-checks the route, and a route stays listed while Circle's health check can reach it. ` +
      `Circle can still leave a route out. Circle's guide to getting listed: https://developers.circle.com/agent-stack/agent-marketplace/get-listed ` +
      `vet402 does not read the PayAI discovery list as listings. ` +
      `How vet402 checks a listed route: the unpaid L0 check of a POST route sends {} as the body. ` +
      `If that unpaid POST gets 400 or 422 with neither a WWW-Authenticate nor a PAYMENT-REQUIRED header, L0 records it as unverified, not as a failure. ` +
      `On a GET route, a 400 or 422 is an L0 fail. Tempo routes, which are measured as MPP, are the exception. ` +
      `L1 buys from a route whose latest L0 check passed. When the first unpaid request of L1 does not get a 402, L1 records no_402. When the second one, sent with the declared body or query, does not get a 402, L1 records request_error and pays nothing. ` +
      `For the paid POST, L1 reads extensions.bazaar.info.input.body from the same document as the payment terms: the PAYMENT-REQUIRED header when it parses as a payment challenge, and otherwise the response body. ` +
      `When that value is a JSON object or array of ${DECLARED_BODY_MAX_BYTES / 1024} KB or less as encoded JSON, L1 sends it as the body. Otherwise L1 sends {}. ` +
      `CDP's guide to getting listed: ${CDP_GET_DISCOVERED_URL}`,
  },
];

/** LP §1 が引用する x402 の定義（Q1）。索引で引かずに名前で引く。 */
export const X402_DEFINITION = FAQS[0];
