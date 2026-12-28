// ============================================================
// /docs/sdk.md: @vet402/sdk の使い方の短い文字（2026-12-28・800 トークン以内）。
// npm の README は版の記録の後ろに使い方があり、AI が読み切れなかった。入口の 1 つの関数だけを書く。
// 欄の名前・既定値・無料の枠が尽きた時の動きは tests/front-door-1228.test.ts が packages/sdk の実物で確かめる。
// 入口: renderSdkMarkdown。
// ============================================================
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";

export function renderSdkMarkdown(): string {
  return `# @vet402/sdk: pay an x402 URL after a check

\`npm install @vet402/sdk\` (Node 20 or later, ESM). One function covers the usual job: \`safePay\`.

\`\`\`
import { safePay } from "@vet402/sdk";

const result = await safePay("https://api.example.com/v1/quote", undefined, {
  account,                      // your wallet: a viem account that signs typed data
  maxUsd: 0.05,                 // cap for this call, in USD
  fallback: "off",              // pay this URL or nobody
  idempotencyKey: "quote-1234", // your name for this job
});
if (result.response) handle(result.response); // a fetch Response
else report(result.status, result.reasonCodes, result.paymentState);
\`\`\`

The second argument is a fetch \`init\` (method, headers, body). \`safePay\` reads the seller's 402, reads vet402's record of the URL, and asks your wallet to sign when the answer is ALLOW. On WARN or BLOCK nothing is signed for that seller. The payment goes from your wallet to the seller.

## fallback

\`"same-use"\` is the default. When vet402 stops the payment or the seller is down, it tries up to two other sellers with the same input shape, inside \`maxUsd\`. \`"off"\` makes one attempt and lists the others in \`result.alternatives\`.

## idempotencyKey

Use the same key each time you retry one job. A later call checks the chain before it signs again and answers \`already_paid\` or \`authorization_pending\` when an earlier signature was used or can still settle. The default journal is in memory. Pass \`paymentJournal\` with \`get(key)\` and \`put(key, record)\` to keep it across restarts.

## result

- \`status\`: \`paid\`, \`refused\`, \`failed\`, \`degraded\`, \`already_paid\`, \`authorization_pending\` or \`no_payment_required\`
- \`paymentState\`: \`paid\`, \`may_have_paid\` or \`not_paid\`. Read it before you retry.
- \`response\`, \`spentUsd\`, \`receipt\`, \`reasonCodes\`

## When the free calls run out

Each \`safePay\` call reads one decision for the URL, and that read uses the same per-day count as /api/v1/check. Past the limit the result is \`status: "degraded"\` with \`keyless_daily_limit\` in \`reasonCodes\`. Nothing is signed. Pass \`apiKey\` (free at ${SITE_URL}/signup) or call again after 00:00 UTC.

${freeRangeSentence()}

Start page: ${SITE_URL}/index.md
`;
}
