// ============================================================
// 表とコードの載る記事の、一覧・検索・構造化データに使う欄。本文は before-paying.ts・paid-no-response.ts・which-work.ts。
// 入口: ANSWER_POSTS、ANSWER_PATHS、BEFORE_PAYING_SLUG、PAID_NO_RESPONSE_SLUG、WHICH_WORK_SLUG。
// 測った数字はここに書かない（一覧と RSS は DB を読まない）。公開の日は PUBLISHED の 1 か所。
// ============================================================
import type { BlogPost } from "@/lib/blog";

export const BEFORE_PAYING_SLUG = "how-to-check-an-x402-api-before-paying";
export const PAID_NO_RESPONSE_SLUG = "x402-paid-but-no-response";
export const WHICH_WORK_SLUG = "which-x402-apis-actually-work";

/** 公開の日（UTC の日付）。変える所はここだけ。 */
const PUBLISHED = "2026-12-29";
/** 払う前の記事を書き直した日。 */
const BEFORE_PAYING_UPDATED = "2026-12-30";
const link = {
  before: { href: `/blog/${BEFORE_PAYING_SLUG}`, label: "how to check an x402 API before you pay" },
  paid: { href: `/blog/${PAID_NO_RESPONSE_SLUG}`, label: "x402 paid but no response" },
  which: { href: `/blog/${WHICH_WORK_SLUG}`, label: "which x402 APIs actually work" },
  errors: { href: "/errors", label: "x402 payment errors" },
  safety: { href: "/x402/agent-payment-safety", label: "stop an AI agent before it pays a seller that does not deliver" },
};

/** `.md` のある記事の住所。proxy と /md の route が読む（src/lib/front-door/paths.ts）。 */
export const ANSWER_PATHS: readonly string[] = [BEFORE_PAYING_SLUG, PAID_NO_RESPONSE_SLUG, WHICH_WORK_SLUG].map((slug) => `/blog/${slug}`);

export const ANSWER_POSTS: BlogPost[] = [
  {
    slug: BEFORE_PAYING_SLUG,
    title: "How do I check if an x402 API is legit before paying?",
    description:
      "Read the 402 without paying, look up the payTo address on chain, then see what vet402 got back from that URL. Commands and Python scripts, no key.",
    seoTitle: "How to check an x402 API before you pay",
    publishedAt: PUBLISHED,
    updatedAt: BEFORE_PAYING_UPDATED,
    hasBlocks: true,
    body: [],
    related: [link.which, link.paid, link.safety],
  },
  {
    slug: PAID_NO_RESPONSE_SLUG,
    title: "x402 paid but no response: how do I check without paying twice?",
    description:
      "A timeout or a 402 does not show the payment failed. Check the transaction or the signed nonce first. Commands and a script for USDC on Base, no key.",
    seoTitle: "x402 paid, no response: check before paying again",
    publishedAt: PUBLISHED,
    updatedAt: PUBLISHED,
    hasBlocks: true,
    body: [],
    related: [link.errors, link.before, link.which],
  },
  {
    slug: WHICH_WORK_SLUG,
    title: "Which x402 APIs actually work? What vet402's own payments show",
    description:
      "How often content came back when vet402 paid x402 URLs itself, by the result of its previous payment at the same URL. How to look up one URL, no key.",
    seoTitle: "Which x402 APIs work? Measured by paying them",
    publishedAt: PUBLISHED,
    updatedAt: PUBLISHED,
    hasBlocks: true,
    body: [],
    liveDataset: { name: "vet402 track record", url: "https://vet402.com/api/v1/track-record" },
    related: [link.before, link.paid, { href: "/track-record", label: "the full track record" }],
  },
];
