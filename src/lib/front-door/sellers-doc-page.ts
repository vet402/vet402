// ============================================================
// /docs/sellers.md: 売り手（とその AI）が最初に読む 1 枚の短い文字。
// 同じ住所に HTML 版は無く、ブラウザは /sellers へ送る（paths.ts の TEXT_ONLY_PAGES）。/for-sellers もここへ来る（next.config.ts）。
// 入口: renderSellersDocMarkdown。
// ============================================================
import { SITE_URL } from "@/lib/site-url";

export function renderSellersDocMarkdown(): string {
  return `# vet402 for x402 sellers

vet402 pays x402 URLs with its own wallets and publishes what came back. This page is for the person or agent that runs such a URL.

## Read your record

- One URL: \`curl -sG '${SITE_URL}/api/v1/check' --data-urlencode 'url=https://api.example.com/v1/quote'\`
- One host: \`curl -sL '${SITE_URL}/sellers/api.example.com'\` (short text for curl, a page in a browser)

ALLOW: vet402 paid this URL and it delivered. WARN: the record is uncertain, and reason_codes says why. BLOCK: the record says do not pay. NO RECORD: the URL is in no catalog vet402 reads. NOT CHECKED: vet402 could not read its records just now.

## Test your 402

\`curl -sG '${SITE_URL}/api/v1/diagnose' --data-urlencode 'url=https://api.example.com/v1/quote' --data-urlencode 'method=POST'\`

It sends one unpaid request, checks the 402, and says how to fix each part that failed. It is no verdict and changes no verdict. In CI: \`npx vet402 lint <url>\`.

## After a fix

Ask for a free re-measure: ${SITE_URL}/sellers/plan#free-remeasure. vet402 reads each request. When the listing answers with a payment request vet402 can pay, vet402 buys again with its own wallet and publishes the result, whatever comes back.

## If a record is wrong

Open the purchase record linked from your host page and use "Dispute this record". A person reads it and replies. The record stays, and a correction is published at ${SITE_URL}/corrections.

## Money

Your host page, the 402 test, a re-measure request and a dispute cost nothing. A paid seller plan exists (${SITE_URL}/sellers/plan). Paying does not change a verdict.
`;
}
