// ============================================================
// 短い入口（/index.md）の全文（2026-12-28）。初めて来た AI がここだけ読めば使い始められる長さにする（1,000 トークン以内）。
// 数は設定値から取る。答えの見本の行の名前は tests が urlPrefixAnswerText の実物と照合する。
// 入口: renderEntryMarkdown、AFTER_PAY_EXAMPLE_BODY。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { SHORT_FIND_EXAMPLE } from "@/lib/short-url/refusal";
import { SITE_URL } from "@/lib/site-url";

export const EXAMPLE_SELLER_URL = "https://api.exa.ai/search";
export const CHECK_EXAMPLE_URL = `${SITE_URL}/api/v1/check?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const DECISION_EXAMPLE_URL = `${SITE_URL}/api/v1/decision?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const FIND_EXAMPLE_URL = `${SITE_URL}/api/v1/find?q=weather`;
export const AFTER_PAY_EXAMPLE_BODY = `{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","url":"${EXAMPLE_SELLER_URL}"}`;

/** 402 は売り手の文。header の base64 には引用符が無く、貼っても手元の shell は何も実行しない（tests/ai-entry-2-1228.test.ts が sh で動かす）。 */
export const PRESIGN_CURL = `curl -sL -X POST ${SITE_URL}/api/v1/check/presign -H 'Content-Type: application/json' -d '{"url":"<the URL you will pay>","method":"GET","selected_network":"eip155:8453","challenge":"<PAYMENT-REQUIRED header value>"}'`;

export function renderEntryMarkdown(): string {
  return `# vet402

Check an x402 seller before you pay. vet402 buys from x402 URLs and records what came back.

## Check a URL before paying

\`\`\`
curl -sG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'
\`\`\`

Keep the URL in single quotes, with ' as %27 and no API keys.

- ALLOW: pay when recipient, asset, network and amount in the 402 you hold match \`verified_terms\`. A lower amount passes. Its \`amount\` has 6 decimals: multiply by 10^12 on BNB Chain and by 10 on Stellar. Use it as is on Base, Solana, Tempo, Celo, Arc, Arbitrum and Avalanche. On any other network, Hedera and XRPL included, or when \`verified_terms\` is null, hold the payment and ask your user. If they differ, do not pay.
- WARN: hold, show \`reason_codes\` and \`record_url\` to your user and ask. BLOCK: do not pay.
- \`recommendation\` null or \`not_in_catalog\` true: ${NO_RECORD_STEP}

Or let vet402 match the 402, units included:

\`\`\`
${PRESIGN_CURL}
\`\`\`

Stop if that value holds a ' (base64 has none). No such header: match by hand. Pay when it says ALLOW and your entry in \`accepts\` has \`terms_match\` true.

A status other than 200: not checked, do not pay on it. A 402 from vet402.com is about vet402's own free limit. A 429 for the minute limit clears after a minute.

As text, open or run \`curl -sL '${SITE_URL}/${EXAMPLE_SELLER_URL}'\`

\`\`\`
ALLOW. <reason>
Last delivery: <date>
Paid tests: <n> of <n>
Price: <amount>
Next: <step>
Record: <url>
JSON: <url>
\`\`\`

A first word of ALLOW means the same as ALLOW above: match the 402 before you pay. WARN and BLOCK too. NO RECORD and NO VERDICT: unknown, as above. NOT CHECKED: do not pay.

If the answer starts with CHECK THE FULL URL, it is about a shorter address. Check the full URL.

## Find a seller

\`\`\`
curl -sG '${SITE_URL}/api/v1/find' --data-urlencode 'q=weather'
\`\`\`

\`alternatives\` delivered in the last 30 days. This is no clearance to pay. Check the \`url\` with its \`call_with.method\` and \`network\`. As text: ${SHORT_FIND_EXAMPLE}

## After you paid

\`\`\`
curl -s ${SITE_URL}/api/v1/after-pay -d '{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","url":"<URL>"}'
\`\`\`

As text: ${SITE_URL}/tx/<network>/<hash>

Follow \`summary.next\`. Do not pay again on \`do_not_pay_again\` or \`do_not_pay_again_yet\`. A failed payment can still settle: sign a new one only after it expired and the chain shows it unused.

## Links

${freeRangeSentence()}

- MCP: ${SITE_URL}/mcp, tool \`check_x402_seller\`
- OpenAPI: ${SITE_URL}/openapi-core.json
- API routes: ${SITE_URL}/docs/api.md
- Pay from code: ${SITE_URL}/docs/sdk.md
`;
}
