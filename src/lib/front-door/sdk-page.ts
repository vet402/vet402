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

// Create once, full path
const paymentJournal = createFilePaymentJournal("/home/me/payments");
const result = await safePay("https://api.example.com/v1/quote", undefined, {
  account,
  maxUsd: 0.05,
  fallback: "off",
  idempotencyKey: "quote-1234",
  paymentJournal,
});
const done = result.status === "paid" || result.status === "no_payment_required";
if (done && result.response) handle(result.response);
else report(result.status, result.reasonCodes, result.paymentState);`;

export function renderSdkMarkdown(): string {
  return `# @vet402/sdk: pay x402 URLs

\`npm install @vet402/sdk viem\` (Node 20+ ESM). Program: ${SITE_URL}/docs/sdk-program.md Python: /docs/python.md LangChain: /docs/langchain.md

\`\`\`
${SDK_PAGE_EXAMPLE}
\`\`\`

## Checks

\`safePay\` looks for an earlier payment, reads the seller's 402, reads vet402's decision, then reads the 402 again. It signs on ALLOW when payTo, network, USDC contract and amount match the last delivered purchase (a lower amount passes). On WARN, BLOCK, NO RECORD or NOT CHECKED nothing is signed for that seller. It pays USDC on Base or \`base-sepolia\`. \`payOrRefuse\` also pays on Solana. The journal is not used there, so a call after a restart can pay twice.

## fallback

\`"same-use"\` (default): on WARN, BLOCK, no record or no 402, may pay one of up to two other sellers with the same input shape, inside \`maxUsd\`. \`"off"\` lists them in \`alternatives\`.

## result

- \`status\`: \`paid\`, \`refused\`, \`failed\`, \`degraded\`, \`already_paid\`, \`authorization_pending\` or \`no_payment_required\`. \`paid\` means the money moved and a 2xx answer came.
- \`paymentState\`: \`paid\`, \`may_have_paid\` or \`not_paid\`. Try another seller on \`not_paid\`, unless an earlier call returned \`may_have_paid\`. On \`may_have_paid\`, repeat the same call later (Retries).
- vet402 gets the hash and URL.
- \`response\` can be partial on \`failed\`, and empty on \`paid\` (\`answer_empty\`).

## Retries

Use one \`idempotencyKey\` per purchase. Keep the \`createFilePaymentJournal\` folder. Without the journal, a call after a restart can pay twice. Without the key, a call after 24 hours can. One worker per job.

## Free calls

At the limit nothing is signed (\`degraded\`, \`keyless_daily_limit\`). Pass \`apiKey\` (/signup). One free call per seller it checks. ${freeRangeSentence()}

24h cap: \`spendLedger\` /docs/safe-pay.md
`;
}
