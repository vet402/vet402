// ============================================================
// /docs/sdk.md: @vet402/sdk の使い方の短い文字（2026-12-28・800 トークン以内）。
// npm の README は版の記録の後ろに使い方があり、AI が読み切れなかった。入口の 1 つの関数だけを書く。
// 欄の名前・既定値・無料の枠が尽きた時の動きは tests/front-door-1228.test.ts が packages/sdk の実物で確かめる。
// 入口: renderSdkMarkdown。
// ============================================================
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";

/** tests/sdk-docs-facts-1228.test.ts が、公開中の package の型で検査し、答えの届き方ごとに動かす。 */
export const SDK_PAGE_EXAMPLE = `import { createFilePaymentJournal, safePay } from "@vet402/sdk";

// Create this once, not in each call.
const paymentJournal = createFilePaymentJournal("./payments");
const result = await safePay("https://api.example.com/v1/quote", undefined, {
  account, // your viem account
  maxUsd: 0.05, // USD cap per call
  fallback: "off", // this URL or nobody
  idempotencyKey: "quote-1234", // your name for this job
  paymentJournal,
});
const finished = result.status === "paid" || result.status === "no_payment_required";
if (finished && result.response) handle(result.response); // a fetch Response
else report(result.status, result.reasonCodes, result.paymentState);`;

export function renderSdkMarkdown(): string {
  return `# @vet402/sdk: pay an x402 URL after a check

\`npm install @vet402/sdk viem\` (Node 20 or later, ESM). Use \`safePay\`.

\`\`\`
${SDK_PAGE_EXAMPLE}
\`\`\`

## Before the wallet signs

\`safePay\` looks for an earlier payment of this job, reads the seller's 402, reads vet402's decision, then reads the 402 again. It signs on ALLOW when payTo, network, USDC contract and amount match the last delivered purchase on record. A lower amount passes. On WARN, BLOCK, NO RECORD or NOT CHECKED nothing is signed for that seller. It pays USDC on Base, or on \`network: "base-sepolia"\`.

## fallback

\`"same-use"\` is the default. After a WARN, a BLOCK, no record or no 402, it may pay one of up to two other sellers with the same input shape, inside \`maxUsd\`. \`"off"\` lists them in \`result.alternatives\`.

## result

- \`status\`: \`paid\`, \`refused\`, \`failed\`, \`degraded\`, \`already_paid\`, \`authorization_pending\` or \`no_payment_required\`. \`paid\` means the money moved and a 2xx answer came.
- \`paymentState\`: \`paid\`, \`may_have_paid\` or \`not_paid\`. Try another seller on \`not_paid\`. On \`may_have_paid\`, repeat the same call later (Retries).
- \`response\` can be partial on \`failed\`, and empty on \`paid\` (\`answer_empty\`).

## Retries

Use one \`idempotencyKey\` per job and keep the \`createFilePaymentJournal\` folder. A repeat then reads the chain first. Without the journal, a call after a restart can pay twice. Without the key, a call after 24 hours can. One worker per job.

## When the free calls run out

\`status\` is \`degraded\` with \`keyless_daily_limit\` in \`reasonCodes\`, and nothing is signed. Pass \`apiKey\` (free at ${SITE_URL}/signup) or wait for 00:00 UTC. ${freeRangeSentence()}

More: ${SITE_URL}/docs/safe-pay.md
`;
}
