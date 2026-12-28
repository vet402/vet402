// ============================================================
// /docs/sdk.md: @vet402/sdk の使い方の短い文字（2026-12-28・800 トークン以内）。
// npm の README は版の記録の後ろに使い方があり、AI が読み切れなかった。入口の 1 つの関数だけを書く。
// 欄の名前・既定値・無料の枠が尽きた時の動きは tests/front-door-1228.test.ts が packages/sdk の実物で確かめる。
// 入口: renderSdkMarkdown。
// ============================================================
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";

/** tests/sdk-docs-facts-1228.test.ts が、公開中の package の型で検査し、答えの届き方ごとに動かす。 */
export const SDK_PAGE_EXAMPLE = `import { safePay } from "@vet402/sdk";

const result = await safePay("https://api.example.com/v1/quote", undefined, {
  account,                      // your wallet: a viem account that signs typed data
  maxUsd: 0.05,                 // cap for this call, in USD
  fallback: "off",              // this URL or nobody. The default may pay another seller
  idempotencyKey: "quote-1234", // your name for this job
});
const finished = result.status === "paid" || result.status === "no_payment_required";
if (finished && result.response) handle(result.response); // a fetch Response
else report(result.status, result.reasonCodes, result.paymentState);`;

export function renderSdkMarkdown(): string {
  return `# @vet402/sdk: pay an x402 URL after a check

\`npm install @vet402/sdk viem\` (Node 20 or later, ESM). One function covers the usual job: \`safePay\`.

\`\`\`
${SDK_PAGE_EXAMPLE}
\`\`\`

## Before the wallet signs

\`safePay\` looks for an earlier payment of this job, reads the seller's 402, reads vet402's decision, then reads the 402 again. It signs on ALLOW when payTo, network, USDC contract and amount match the last delivered purchase on record. A lower amount passes. On WARN, BLOCK, NO RECORD or NOT CHECKED nothing is signed for that seller. It pays USDC on Base, or with \`network: "base-sepolia"\` on the test network.

## fallback

\`"same-use"\` is the default. After a WARN, a BLOCK, no record or no 402, it may pay one of up to two other sellers with the same input shape, inside \`maxUsd\`. \`"off"\` lists them in \`result.alternatives\`.

## result

- \`status\`: \`paid\`, \`refused\`, \`failed\`, \`degraded\`, \`already_paid\`, \`authorization_pending\` or \`no_payment_required\`. \`paid\` means the money moved and the answer arrived.
- \`paymentState\`: \`paid\`, \`may_have_paid\` or \`not_paid\`. This is the money alone. Try another seller on \`not_paid\`.
- \`response\` can be a part of an answer when \`status\` is \`failed\`.

## Retries

Use one \`idempotencyKey\` for each job. Without \`paymentJournal\` the memory ends with the process. Give each job to one worker.

## When the free calls run out

\`status\` is \`degraded\` with \`keyless_daily_limit\` in \`reasonCodes\`, and nothing is signed. Pass \`apiKey\` (free at ${SITE_URL}/signup) or call again after 00:00 UTC. ${freeRangeSentence()}

Tables for each case, and which package to use: ${SITE_URL}/docs/safe-pay.md
`;
}
