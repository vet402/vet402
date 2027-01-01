// ============================================================
// BlogPost、BLOG_POSTS、getAllPosts、getPostBySlug を export する。
// 入口: BlogPost、BLOG_POSTS、getAllPosts、getPostBySlug。
// ============================================================

import { ANSWER_POSTS } from "@/lib/answers/posts";

export type BlogPost = {
  slug: string;
  title: string;
  description: string;
  /**
   * 検索結果に出す <title> と meta description（2026-09-28 SEO 監査）。表題 60 字・説明 160 字を
   * 超える記事にだけ持たせる。記事の見出し（H1）と一覧の文は書いたままにする —— 公開済みの記事を
   * 検索の都合で書き換えない。無ければ title / description をそのまま使う。
   */
  seoTitle?: string;
  seoDescription?: string;
  publishedAt: string; // ISO date
  updatedAt: string; // ISO date
  /**
   * Editorial note rendered above the body (italic). Used for corrections or
   * context added after publication — the body itself stays as written.
   */
  editorsNote?: string;
  /**
   * 答えを先に置く1〜2文（2026-11-30 AI の引用）。本文は書いたままにし、表題の下に「Short answer」として出す。
   * 数字は本文と同じ台帳の読みのものだけ。BlogPosting の abstract にも同じ文を入れる。
   */
  answer?: string;
  /** 問いと答え（FAQPage JSON-LD と本文の下の Questions）。答えは本文にある数字だけを使う。 */
  faq?: { question: string; answer: string }[];
  /**
   * 2026-12-08 SEO: one internal link shown right under the H1, before the body (text, then the link, then after).
   */
  leadLink?: { text: string; href: string; label: string; after: string };
  /** 表とコードの載る記事（2026-12-28）。本文は src/lib/answers/ の配列に在り、body は空。`/blog/<slug>.md` もある。 */
  hasBlocks?: true;
  /** Plain paragraphs, rendered in order. Keep server-renderable (no client-only content). */
  body: string[];
  /**
   * 記事が数えた一次データ（2026-11-29 SEO）。あれば BlogPosting の isBasedOn に Dataset として載せ、
   * 本文の下に「Data」の行で同じ URL へのリンクを出す。AI の答えが記事と元の台帳の両方を引けるようにする。
   */
  dataset?: { name: string; url: string; retrievedAt: string };
  /** 頁を開くたびに読み直すデータ。読んだ時刻は本文が言う。 */
  liveDataset?: { name: string; url: string };
  /** 本文が触れる外の頁。外の頁は本文の下の Sources にまとめる。相手が了承した文にリンクが入っている時は、本文のまま出す。 */
  sources?: { label: string; url: string }[];
  /** 記事ごとの関連頁。無ければ既定の4頁を出す。 */
  related?: { href: string; label: string }[];
};

export const BLOG_POSTS: BlogPost[] = [
  {
    slug: "do-x402-sellers-deliver-after-payment-2026-11",
    title: "Do x402 sellers deliver after they are paid? What the November 2026 ledger shows",
    description: "vet402 paid x402 sellers with its own wallets in November 2026 and recorded what came back. 98.2 percent of counted settled payments delivered. Where the misses sat, and how to repeat the count from the public CSV.",
    seoTitle: "Do x402 sellers deliver after payment? Nov 2026",
    seoDescription: "98.2 percent of counted settled x402 payments vet402 made from 2026-11-01 to 2026-11-28 delivered. Where the misses sat, and how to repeat the count.",
    publishedAt: "2026-11-29",
    updatedAt: "2026-11-30",
    // 2026-11-29 SEO: 数字は公開の export.csv（x-vet402-retrieved-at 2026-11-29T13:47:16.887Z）から数え、
    // 同じ数を台帳の DB に読み取り専用の SQL で当てて一致を確かめた（遅れて結ばれた決済で後から少し動く）。
    // 届かなかった売り手の名前は出さない。
    dataset: {
      name: "vet402 purchase ledger CSV",
      url: "https://vet402.com/api/v1/observatory/export.csv?days=366",
      retrievedAt: "2026-11-29T13:47Z",
    },
    answer:
      "Most did in this ledger. Of the 3,537 counted settled payments vet402 made from 2026-11-01 to 2026-11-28 (UTC), 3,472 delivered, which is 98.2 percent, from the ledger CSV retrieved at 2026-11-29 13:47 UTC.",
    faq: [
      {
        question: "Do x402 sellers deliver after payment?",
        answer:
          "In vet402's November 2026 ledger, 3,472 of 3,537 counted settled payments delivered, which is 98.2 percent (2026-11-01 to 2026-11-28 UTC, ledger CSV retrieved 2026-11-29 13:47 UTC). Delivered means a 2xx other than 202 Accepted with a non-empty body. It is a measurement of past purchases, not a guarantee of the next one.",
      },
      {
        question: "Where did the x402 payments that did not deliver sit?",
        answer:
          "65 counted settled payments did not deliver. 55 of them came from 50 endpoints that did not deliver on any counted settled payment in the window. Of the 2,925 endpoints with a counted settled payment, 2,865 delivered every time.",
      },
      {
        question: "How can I repeat this x402 delivery count?",
        answer:
          "Download https://vet402.com/api/v1/observatory/export.csv?days=366, keep rows with attempted_at on or after 2026-11-01 and before 2026-11-29 (UTC) and status settled, set aside held_reason settled_4xx, and count a row as delivered when http_status_paid is a 2xx other than 202 and response_bytes is not 0.",
      },
    ],
    related: [
      { href: "/x402/check-a-seller", label: "how to check an x402 seller before paying" },
      { href: "/x402/refunds", label: "x402 refunds by payment scheme" },
      { href: "/x402/report/2026-11", label: "the State of x402 report" },
      { href: "/observatory/methodology", label: "how vet402 counts a delivery" },
    ],
    body: [
      "An AI agent can pay for an API call with x402 inside a single HTTP request. The payment settles on chain, and the agent has proof that the money moved. That proof says nothing about what comes back. Anyone building an agent has to ask: after the payment settles, does the seller deliver?",
      "vet402 answers it by buying. It pays public x402 sellers with its own wallets, re-reads each payment on chain, and records what the paid request returned. Each paid attempt is a row in a public ledger. This post reads the rows with attempted_at on or after 2026-11-01 and before 2026-11-29 (UTC), from the ledger CSV retrieved at 2026-11-29 13:47 UTC.",
      "In that window, 3,617 payments settled on chain. 80 of them came back with a 4xx and held_reason settled_4xx. vet402 holds those out of its delivered rates, because its request may differ from what the seller expects. That leaves 3,537 counted settled payments. 3,472 of them delivered, which is 98.2 percent. Delivered means http_status_paid is a 2xx other than 202 Accepted and response_bytes is not 0.",
      "Seven chains had at least 100 counted settled payments in the window: Base, Solana, Celo, Stellar, Arbitrum One, Arc and XRPL. On each chain, at least 95 percent of its counted settled payments delivered.",
      "The other 65 counted settled payments did not deliver. 45 have no HTTP status on record, 13 came back with a 5xx, and 7 came back with 202 Accepted.",
      "These 65 are not spread evenly. 55 of them came from 50 endpoints that did not deliver on any counted settled payment in the window. Of the 2,925 endpoints with a counted settled payment, 2,865 delivered every time. Of the 429 endpoints vet402 paid at least twice, 416 delivered every time. A payment that did not deliver usually sits with a specific endpoint. A record of past purchases can show that before the next payment.",
      "Delivered is one question. The shape of the answer is another. When a seller declares the shape of its output, vet402 compares the paid body with that declaration. Among the 3,472 delivered rows, 1,853 matched the declaration and 40 did not match. The other rows had no declaration or were not checked. Neither check says whether the content is correct.",
      "For an agent, two habits follow. Before signing, read what vet402 recorded when it paid that URL. After settlement, read the HTTP status and the body before marking the task done.",
      "To check a seller before paying, see vet402.com/x402/check-a-seller. When a seller does not deliver after settlement, vet402.com/x402/refunds explains how recovery depends on the scheme in the 402. The State of x402 report, a snapshot as of 2026-11-09 UTC, is at vet402.com/x402/report/2026-11.",
      "To repeat the count, download vet402.com/api/v1/observatory/export.csv?days=366 and keep the rows with attempted_at on or after 2026-11-01 and before 2026-11-29 (UTC). Take status settled, set aside held_reason settled_4xx, and count a row as delivered when http_status_paid is a 2xx other than 202 and response_bytes is not 0. The 98.2 percent is the delivered rows divided by the counted rows that remain. The data is under CC BY 4.0. A count can move when a payment is re-read. Corrections are listed at vet402.com/corrections.",
    ],
  },
  {
    slug: "what-is-x402",
    // 2026-12-08 SEO P1-3: "What is x402?" belongs to /x402. This post keeps the history intent: RFC 2068 (1997)
    // reserved 402, and x402 gave it a use 28 years later.
    title: "HTTP 402 waited 28 years for a job",
    description:
      "What is x402? It's the machine-payment protocol that finally gave HTTP 402 Payment Required something to do, letting an AI agent pay for an API call in a single request. Here's how it works, where it stands today, and the one thing it deliberately doesn't tell you.",
    // 2026-11-12 SEO: 「What is x402」は主柱ページ /x402 が持つ。ブログは HTTP 402 の物語の版として
    // 「HTTP 402 Payment Required」の語を持ち、本文の末尾から /x402 へ渡す（同じ語の取り合いをやめる）。
    seoTitle: "The history of HTTP 402, from RFC 2068 to x402",
    seoDescription:
      "The history of HTTP 402 Payment Required, and how x402 turned it into payments for AI agents. The protocol reference with live data is at vet402.com/x402.",
    publishedAt: "2026-08-13",
    updatedAt: "2026-11-10",
    editorsNote:
      "Editor's note (2026-09-29): corrected the reading of arXiv:2606.26028, updated the header names to x402 v2, and noted how the agenteconomy.to total compares with the Visa and Artemis raw figure. The closing paragraph now describes what vet402 does today, buying from x402 endpoints and publishing what was delivered, and the decision API built on those purchases, instead of the older trust score, which is deprecated. Editor's note (2026-11-10): described refunds per payment scheme and linked the reference page at /x402.",
    leadLink: {
      text: "For what x402 is and how it works today, with live payment data, see ",
      href: "/x402",
      label: "What is x402?",
      after: ". This post is the history.",
    },
    body: [
      "When the web was young, its designers left a door open and never built the room behind it. HTTP 402 Payment Required has been reserved in the specification since RFC 2068 in 1997, a status code with a name, a number, and no agreed meaning. For most of three decades it sat unused: there was no standard way for a server to say \"pay me\" and no standard way for a client to answer. Browsers had cookies and logins and, eventually, checkout pages, but the protocol itself never learned to charge for a request. 402 was a placeholder waiting for a use case that hadn't arrived yet.",
      "x402 is what finally gave that status code a job. It is a machine-payment protocol built directly on HTTP 402. The flow is deliberately small: a caller requests a paid endpoint, the server responds with 402 and a set of payment terms, the caller pays, and then retries the same request with proof of that payment attached. On the second try the server sees the proof and returns the actual content. No account to create, no invoice to reconcile, no human clicking approve. The request and the payment travel in the same protocol that already moves everything else on the web.",
      "The mechanics underneath are worth naming, because \"pay on-chain and re-send\" glosses over the part that makes it fast. The payment terms arrive with the 402 as an accepts array. In x402 v2 they sit inside a base64 PAYMENT-REQUIRED header (v1 put them in the response body). Each entry is a concrete option: a scheme, a network, an amount, a recipient. The retry does not make a second, separate blockchain round trip. It carries the payment in a PAYMENT-SIGNATURE header (v1 called it X-PAYMENT), and for the common scheme that payload is an EIP-3009 transferWithAuthorization the payer signs off-chain, so settlement needs no gas from them and no prior token approval. A facilitator service verifies that authorization and submits it on-chain on the server's behalf, which is why an API provider can accept x402 without running a node or holding a wallet in the request path.",
      "That is a strange thing to want until you picture who is doing the calling. The caller x402 was built for is usually not a person. It is an AI agent hitting an API on its own, dozens or thousands of times, faster than any manual approval flow could keep up with. Card rails assume a human on one side: a billing relationship set up in advance, a statement reviewed later, a chargeback available if something goes wrong. Agent-to-agent commerce has none of that patience. An agent needs to discover a price and settle it inside a single round trip, the same way it would follow a redirect. x402 makes payment a property of the request rather than a relationship negotiated around it.",
      "This is no longer a thought experiment. As of 2026-08-12, agenteconomy.to reports roughly $41.28M in cumulative x402 settlement, with organic daily volume around $28K. The traffic is also volatile in a way worth noticing: transaction counts have swung from a peak near 3.8 million in a day down to 7,320 on 2026-08-12. Trackers also disagree on the total: the Visa and Artemis analysis cited below puts raw x402 activity at $135.7M as of 2026-04-21, more than three times the agenteconomy.to cumulative figure, and the two count different transactions over different periods, so a headline total says as much about what a tracker includes as about the market. So the protocol is real and in use, but the shape of that use is still forming, which is exactly the moment to be precise about what x402 does and does not carry.",
      "Here is the part that gets glossed over. x402 gives a server proof of payment. It says nothing about proof of delivery, and it says nothing about who the wallet on the other side actually is. A brand-new address with zero history looks identical, at the protocol level, to an address that has cleanly settled thousands of legitimate calls. For a human-run service that ambiguity is usually survivable, because reputation and chargebacks act as a backstop. Under x402's exact scheme, settlement removes that backstop: a settled payment is final and there is no chargeback to file. The auth-capture scheme adds refunds, but only when the seller supports it. And because the payment happens before the content is returned, the party who eats the loss when a deal goes wrong is the buyer, the agent that already paid. Speed and finality are the whole selling point, but they also mean the usual safety net has to come from somewhere else.",
      "Two data points show why \"the wallet paid\" is a weaker signal than it sounds. As of 2026-04-21, the Visa and Artemis PDF reports raw x402 activity of $135.7M across 178.3M transactions, and the article reports wash-and-test-adjusted totals of $15.0M across 109.6M transactions. The gap between those two published totals is 38.5% of transactions and 88.9% of volume. Separately, on the identity side, a 2026 study (arXiv:2606.26028) of the ERC-8004 agent-identity standard found roughly 173,000 registered agents, of which 3%, 4% and 15% (on Ethereum, BNB Smart Chain and Base) exposed a valid registration file with at least one live service endpoint. On the feedback side, 98.7% of the feedback records on Ethereum carried neither a proof of payment nor a link to a task, a share of feedback records, not of agents. Registration is cheap; a track record is not. Being registered, and even having paid before, is not the same as being worth paying.",
      "So, does x402 matter to you? If you run an API and want machines to be able to buy from it without a signup funnel, x402 is the mechanism that makes that possible today. If you are building an agent that needs to pay its own way through the tools it uses, x402 is how it will settle those bills. And if you are doing either of those things at machine speed, the gap above becomes your problem: you are auto-accepting or auto-sending final payments to counterparties you have never met, with no way to claw one back.",
      "That gap is the reason vet402 exists. vet402 buys from x402 endpoints with its own funds, re-reads each settlement on-chain, checks whether the paid request answered with a non-empty 2xx, and publishes the results, settled or not, with their evidence on its observatory. The same records back a decision API: before an agent pays, GET /api/v1/resources/{resourceId}/decision returns the measured facts about that seller with an ALLOW, WARN or BLOCK recommendation and the reason codes behind it, and the @vet402/sdk spend guard applies it in the request path, passing only an ALLOW by default. It does not make x402 slower or add a human back into the loop. A recommendation is a signal, not a guarantee, but at machine speed, knowing what happened when someone last paid that endpoint is the difference between a default you can defend and a coin flip.",
      "For the protocol in reference form, with the payment schemes and live numbers from vet402's purchases, see vet402.com/x402.",
    ],
  },
  {
    slug: "why-agent-payments-need-a-trust-score",
    title: "Why agent-to-agent payments need a trust score",
    description:
      "x402 lets an AI agent pay for an API call in one HTTP round trip, but it says nothing about whether the wallet on the other end is worth paying. Here's the gap vet402 fills, and how the score is built. A purchase record is a separate result from the score.",
    seoDescription:
      "x402 lets an AI agent pay for an API call in one HTTP round trip, but says nothing about whether the wallet on the other end is worth paying. What vet402 adds.",
    publishedAt: "2026-07-21",
    updatedAt: "2026-07-21",
    // 2026-08-13 rename: the note is the only rename-era addition. The body
    // below predates the rename and is kept as written (historical record) —
    // do not swap "Vouch" for "vet402" inside it.
    editorsNote:
      "Editor's note (September 2026): The 0 to 100 trust score API this post describes was deprecated. Use GET /api/v1/check?url= and GET /api/v1/resources/{resourceId}/decision instead. Editor's note (August 2026): Vouch has been renamed vet402. This post predates the rename and is preserved as written.",
    body: [
      "x402 solves a narrow, real problem: an agent hits a paid endpoint, gets a 402 Payment Required response with a price, pays on-chain, and retries the request with proof of payment attached. No account, no invoice, no human in the loop. That's the whole point: it's built for machines transacting with machines at a pace no manual approval flow could keep up with.",
      "What x402 does not solve is whether the wallet on the other side of that payment has any track record. A brand-new address with zero history looks identical, at the protocol level, to an address that has settled thousands of legitimate API calls. For a human-run service, that ambiguity is usually fine: chargebacks and reputation exist as a backstop. For an API provider auto-accepting payments from unknown agent wallets at machine speed, it isn't. The failure mode isn't theoretical: sybil wallets, drained faucets, and agents proxying payments through disposable addresses are all cheap to generate and expensive to distinguish from good-faith traffic after the fact.",
      "Vouch computes a trust score for a wallet or an ERC-8004-registered agent ID on Base, and returns it through a single API call: GET /api/v1/wallets/{address}/score, or GET /api/v1/agents/{agentId}/score if the agent has an on-chain identity. The response includes a numeric trustScore, a recommendation (ALLOW / WARN / BLOCK-equivalent tiers), and the underlying signal breakdown (identity, reputation, wallet history, x402 payment history, and sybil-risk indicators), so a caller isn't just trusting a black-box number.",
      "The x402 payment history signal is worth calling out specifically, because it's the one that compounds. Every time a payment settles through Vouch's attestation endpoint (POST /api/v1/payments/x402), that wallet's track record grows. A wallet that has cleanly settled 200 prior x402 payments across different providers looks meaningfully different from one making its first call, and that difference is exactly the information a 402 response alone can't carry.",
      "None of this makes a score a guarantee. The API response says so explicitly: scores are informational only and don't constitute a credit assessment or legal certification. What they do is turn \"unknown wallet, decide now\" into \"wallet with N prior settlements and a stated risk tier, decide now\", which is enough for most providers to set a sane default (auto-allow above a threshold, hold for review below it) instead of choosing between blocking everyone or blocking no one.",
    ],
  },
];

export function getAllPosts(): BlogPost[] {
  return [...ANSWER_POSTS, ...BLOG_POSTS].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

export function getPostBySlug(slug: string): BlogPost | undefined {
  return getAllPosts().find((p) => p.slug === slug);
}
