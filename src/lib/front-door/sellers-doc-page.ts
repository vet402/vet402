// ============================================================
// /docs/sellers.md: 売り手（とその AI）が最初に読む 1 枚の短い文字。
// 同じ住所に HTML 版は無く、ブラウザは /sellers へ送る（paths.ts の TEXT_ONLY_PAGES）。/for-sellers もここへ来る（next.config.ts）。
// 入口: renderSellersDocMarkdown。
// ============================================================
import { SITE_URL } from "@/lib/site-url";

export function renderSellersDocMarkdown(): string {
  return `# vet402 for x402 sellers

vet402 pays x402 URLs with its own wallets and publishes what came back. This page is for the person or agent that runs such a URL.

## New here

Make a paid API easy to find, with server code and the steps to a first record: ${SITE_URL}/docs/get-found.md

## Read your record

- One URL: \`curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=https://api.example.com/v1/quote'\`
- One host: \`curl -sL '${SITE_URL}/sellers/api.example.com'\` (short text for curl and similar tools, or with \`Accept: text/markdown\`. A browser gets a page). On BLOCK it names the reason, the keys and the fix. Use the exact host that answers the paid URL.

ALLOW: vet402 paid this URL and it delivered. WARN: the record is uncertain, and reason_codes says why. BLOCK: the record says do not pay. NO RECORD: the URL is in no catalog vet402 reads. NOT CHECKED: vet402 could not read its records just now.

## Test your 402

\`curl -sLG '${SITE_URL}/api/v1/diagnose' --data-urlencode 'url=https://api.example.com/v1/quote' --data-urlencode 'method=POST'\`

It sends one unpaid request, checks the format of the 402, and says how to fix each part that failed. It does not look at your declared input. A pass here clears no BLOCK that came from a paid call. In CI: \`npx vet402 lint <url>\`.

## After a fix

Ask for a free re-measure: ${SITE_URL}/sellers/plan#free-remeasure. It takes a URL vet402 has not bought yet too. Put the full URL and its method in the note. A person reads new requests each day. When the listing answers with a payment request vet402 can pay, vet402 buys again and publishes the result, whatever comes back. vet402 promises no date.

What clears a BLOCK:

- Missing output keys: a new paid answer that fits the output you declare then.
- Paid calls that brought nothing: a newer paid call that delivers.
- Two failed free probes: a free probe that passes.

Other reasons can still keep the verdict at WARN.

## If a record is wrong

Open the purchase record linked from your host page and use "Dispute this record". A person reads it and replies. The record stays, and a correction is published at ${SITE_URL}/corrections.

## Money

Your host page, the 402 test, a re-measure request and a dispute cost nothing. A paid seller plan exists (${SITE_URL}/sellers/plan). Paying does not change a verdict.
`;
}
