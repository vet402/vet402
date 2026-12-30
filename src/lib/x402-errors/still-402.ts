// ============================================================
// /errors/x402-keeps-returning-402-after-payment（と .md）の正典。エラー文でなく、困りごとの文を題にした頁。
// 入口: STILL_402、STILL_402_PATH、STILL_402_SEEN、still402SeenRows、renderStill402Markdown。
//
// 決まりは catalog.ts と同じ: 金は断定しない・EXPIRED UNUSED と読めるまで新しい署名を勧めない・件数は書かない。
// 原因の並びは x402 の TypeScript の売り手側（x402HTTPResourceServer.ts）が支払いつきの要求に 402 を返す場所と、@x402/fetch の動きに合わせる。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { ALREADY_SPENT, SELLER_TEXT, WAIT_THEN_SIGN, X402_ERRORS_PATH, x402ErrorBySlug, x402ErrorPath, x402Source } from "./catalog";
import { AFTER_PAY_CHECK, AUTHORIZATION_CHECK } from "./commands";
import {
  ASKED_FULL_CHECK_HEADING,
  AUTHORIZATION_RESULT_TABLE_HEAD,
  AUTHORIZATION_RESULT_TABLE_ROWS,
  AUTHORIZATION_STATE_HEAD_CURL,
  AUTHORIZATION_STATE_HEAD_CURL_UNUSED,
  AUTHORIZATION_STATE_HEAD_LIVE,
  AUTHORIZATION_STATE_HEAD_NOTE,
  askedPagesRelatedMarkdown,
  markdownTable,
} from "@/lib/x402/asked-pages-head";
import { AUTHORIZATION_STATE_UNUSED_LEAD } from "./commands";
import { MONEY_CHECK } from "./shared-text";
import { x402ErrorCountSentence } from "./count-sentence";
import type { X402ErrorCounts } from "./counts";

export const STILL_402_PATH = `${X402_ERRORS_PATH}/x402-keeps-returning-402-after-payment`;

export type Still402Cause = { title: string; sign: string; money: string; check: string; fix: string; slugs: readonly string[] };

export const STILL_402 = {
  title: "I paid an x402 API and got 402 again. Did the money move?",
  description:
    "A second 402 does not tell you whether the money moved. Check PAYMENT-RESPONSE or the signed payment on chain before you sign again.",
  lead: [
    "A second 402 means the seller did not serve this request on the payment you sent. It does not tell you whether the money moved.",
    "Stop the retry loop, and check on chain the payment you already signed before you sign another one. The curl below reads it for an exact USDC payment on Base. For other chains, Permit2, Circle Gateway and Solana, use Full check. When you have PAYMENT-RESPONSE, use the transaction check there.",
  ] as const,
  nextHeading: "What to do next",
  next: [
    "Stop the loop. Keep the PAYMENT-SIGNATURE value you sent, the PAYMENT-RESPONSE header if there is one, and the response body.",
    `Read the reason. In x402 v2 it is the error field inside the PAYMENT-REQUIRED header, which is base64 JSON. In v1 it is in the response body. After a failed settlement it is errorReason inside PAYMENT-RESPONSE, or X-PAYMENT-RESPONSE in v1. ${SELLER_TEXT}`,
    "With a PAYMENT-RESPONSE header, run the transaction check. If it says confirmed and from, to and amount match what you signed, treat the purchase as paid. In any other case, run the authorization check.",
    ALREADY_SPENT,
    "If the check says STILL OPEN, wait until validBefore has passed and run it again. If it says UNREADABLE, or you paid on Solana, follow the text below the check.",
    WAIT_THEN_SIGN,
  ],
  causesHeading: "Six causes, and what each one says about the money",
  labels: { sign: "What you see", money: "Did the money move?", check: "Check", fix: "Fix" },
  causes: [
    {
      title: "Settlement failed after the payment was verified",
      sign: "The 402 has a PAYMENT-RESPONSE header with success false and an errorReason. The x402 TypeScript server sends an empty JSON body with it by default.",
      money: "It may have. settlement_pending means the transfer was broadcast, and unexpected_settle_error does not say how far settlement got.",
      check: "Run the transaction check with the header value. If it names no transaction, run the authorization check.",
      fix: "Wait for a final result on chain. If the payment settled, send the seller the transaction hash and ask for the content or a refund.",
      slugs: ["unexpected-settle-error", "settlement-pending"],
    },
    {
      title: "Verification refused the payment",
      sign: "The error field names a check that failed, such as insufficient_funds or invalid_exact_evm_payload_signature.",
      money: "It may have. The x402 TypeScript server gives this answer before it settles, but another server can answer 402 after the transfer, and vet402 has recorded one that did. If the payment has not settled, it still can until it expires.",
      check: "Run the authorization check for the payment you signed.",
      fix: "Wait until the check says EXPIRED UNUSED. Then correct what the error names, such as the token balance, the signing domain or validBefore, and sign one new payment. Adding funds before that makes the old payment payable again.",
      slugs: ["insufficient-funds", "invalid-exact-evm-payload-signature", "invalid-exact-evm-payload-authorization-valid-before"],
    },
    {
      title: "The same signed payment was sent twice",
      sign: "The error field is invalid_exact_evm_nonce_already_used.",
      money: "It may have, with an earlier request. A nonce is spent when the transfer settles or when the wallet cancels the authorization.",
      check: "Run the authorization check, then look for the transfer to the seller's payTo in the paying wallet.",
      fix: "If the transfer is there, send the seller its hash and ask for the content. If it is not there, the authorization was canceled and the seller was not paid.",
      slugs: ["invalid-exact-evm-nonce-already-used"],
    },
    {
      title: "The terms changed between the two requests",
      sign: "The error field is No matching payment requirements.",
      money: "It may have, if the seller runs other code. The x402 TypeScript server compares terms before it verifies or settles. The signature for the old terms still exists until it expires.",
      check: "Compare the current 402 with accepted in the payment you sent, then run the authorization check.",
      fix: "Wait until the check says EXPIRED UNUSED for the old payment. Then read the new price and payTo, and sign one new payment if you accept them.",
      slugs: ["no-matching-payment-requirements"],
    },
    {
      title: "The seller did not see the payment",
      sign: "The error field has the same text as on the first 402: Payment required, PAYMENT-SIGNATURE header is required, or X-PAYMENT header is required. The x402 TypeScript server also answers Payment required when it cannot decode the header.",
      money: "The seller found no payment on this request. If your client did sign one, it stays usable until it expires.",
      check: "Look at the request as it left your client. If a payment header was on it, run the authorization check.",
      fix: "Check the header name, PAYMENT-SIGNATURE in x402 v2 and X-PAYMENT in v1, and that its value is one whole base64 line. Look for a redirect or a proxy that drops it. Do not sign a second payment to test the fix while the first one is open.",
      slugs: ["payment-signature-header-is-required"],
    },
    {
      title: "Your own code calls again and signs again",
      sign: "Your log shows more than one signature for one purchase. By default @x402/fetch returns the second 402 to your code, and a new call to it starts over and signs another payment.",
      money: "Each signed payment can settle on its own, so a loop can pay more than once.",
      check: "Run the authorization check for each payment you signed, one at a time.",
      fix: "Treat a 402 that follows a payment as a final answer. Keep one signed payment per purchase, and leave the retry to a person or to code that has read the chain.",
      slugs: ["payment-already-attempted"],
    },
  ] satisfies readonly Still402Cause[],
  sellerHeading: "If you run the seller",
  sellerFix: [
    "Put the reason in the 402. A settlement failure with an empty body leaves the buyer with the PAYMENT-RESPONSE header alone.",
    "Return the transaction hash with settlement_pending, read the receipt later, and deliver when it confirms.",
    "Quote the same terms on the paid request as on the first 402, and keep the 402 out of shared caches.",
  ],
  seenHeading: "In vet402's own purchases",
  seenIntro: "How often vet402 got each text back for a payment it sent, whatever the HTTP status.",
  seenUnread: "The purchase record could not be read for this page, so no count is shown.",
  source: [
    x402Source("typescript/packages/core/src/http/x402HTTPResourceServer.ts", "x402 TypeScript, HTTP resource server: where a paid request gets a 402"),
    x402Source("typescript/packages/http/fetch/src/index.ts", "x402 TypeScript, @x402/fetch: signing, the paid request and the second 402"),
    x402Source("specs/transports-v2/http.md", "x402 v2 HTTP transport: status codes, headers and caching"),
    x402Source("specs/x402-specification-v2.md", "x402 specification v2, error codes"),
  ],
} as const;

/** 件数を出すエラー文（本文で数える物だけ）。 */
export const STILL_402_SEEN = [
  "unexpected-settle-error",
  "settlement-pending",
  "insufficient-funds",
  "invalid-exact-evm-nonce-already-used",
  "no-matching-payment-requirements",
  "payment-signature-header-is-required",
] as const;

/** 件数の行。読めない時は空（頁は seenUnread を出し、数を書かない）。 */
export function still402SeenRows(counts: X402ErrorCounts | null): { text: string; path: string; sentence: string }[] {
  return STILL_402_SEEN.flatMap((slug) => {
    const e = x402ErrorBySlug(slug);
    return e && counts?.bySlug[slug] ? [{ text: e.text, path: x402ErrorPath(slug), sentence: x402ErrorCountSentence(e, counts) }] : [];
  });
}

const code = (s: string) => ["```sh", s, "```"].join("\n");
const bullets = (items: readonly string[]) => items.map((i) => `- ${i}`).join("\n");
const numbered = (items: readonly string[]) => items.map((s, i) => `${i + 1}. ${s}`).join("\n");

export function renderStill402Markdown(counts: X402ErrorCounts | null): string {
  const p = STILL_402;
  const seen = still402SeenRows(counts);
  return [
    `# ${p.title}`,
    ...p.lead,
    code(AUTHORIZATION_STATE_HEAD_CURL),
    markdownTable(AUTHORIZATION_RESULT_TABLE_HEAD, AUTHORIZATION_RESULT_TABLE_ROWS),
    AUTHORIZATION_STATE_HEAD_NOTE,
    askedPagesRelatedMarkdown(STILL_402_PATH),
    AUTHORIZATION_STATE_UNUSED_LEAD,
    code(AUTHORIZATION_STATE_HEAD_CURL_UNUSED),
    AUTHORIZATION_STATE_HEAD_LIVE,
    `## ${ASKED_FULL_CHECK_HEADING}`,
    MONEY_CHECK.intro,
    MONEY_CHECK.paste,
    `### ${MONEY_CHECK.authorization.title}`,
    MONEY_CHECK.authorization.before,
    code(AUTHORIZATION_CHECK),
    MONEY_CHECK.authorization.after,
    `### ${MONEY_CHECK.transaction.title}`,
    MONEY_CHECK.transaction.before,
    code(AFTER_PAY_CHECK),
    `${MONEY_CHECK.transaction.after} Fields: ${SITE_URL}/docs/after-payment`,
    `### ${MONEY_CHECK.solana.title}`,
    numbered(MONEY_CHECK.solana.steps),
    `## ${p.nextHeading}`,
    numbered(p.next),
    `## ${p.causesHeading}`,
    ...p.causes.map((c, i) =>
      [
        `### ${i + 1}. ${c.title}`,
        bullets([
          `${p.labels.sign}: ${c.sign}`,
          `${p.labels.money} ${c.money}`,
          `${p.labels.check}: ${c.check}`,
          `${p.labels.fix}: ${c.fix}`,
          `Error pages: ${c.slugs.map((s) => `[\`${x402ErrorBySlug(s)!.text}\`](${SITE_URL}${x402ErrorPath(s)}.md)`).join(", ")}`,
        ]),
      ].join("\n\n"),
    ),
    `## ${p.sellerHeading}`,
    bullets(p.sellerFix),
    `## ${p.seenHeading}`,
    ...(seen.length ? [p.seenIntro, bullets(seen.map((r) => `\`${r.text}\`: ${r.sentence}`))] : [p.seenUnread]),
    "## Sources",
    bullets(p.source.map((s) => `[${s.label}](${s.url})`)),
    `HTML: ${SITE_URL}${STILL_402_PATH}`,
    `Error texts: ${SITE_URL}/errors.md`,
  ].join("\n\n");
}
