// ============================================================
// 短い入口（/index.md）の全文（2026-12-28）。初めて来た AI がここだけ読めば使い始められる長さにする（1,000 トークン以内）。
// 数は設定値から取る。答えの見本の行の名前は tests が urlPrefixAnswerText の実物と照合する。
// 入口: renderEntryMarkdown、AFTER_PAY_EXAMPLE_BODY。
// ============================================================
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";

export const EXAMPLE_SELLER_URL = "https://api.exa.ai/search";
export const CHECK_EXAMPLE_URL = `${SITE_URL}/api/v1/check?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const DECISION_EXAMPLE_URL = `${SITE_URL}/api/v1/decision?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const FIND_EXAMPLE_URL = `${SITE_URL}/api/v1/find?q=weather`;
export const AFTER_PAY_EXAMPLE_BODY = `{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","url":"${EXAMPLE_SELLER_URL}"}`;

export function renderEntryMarkdown(): string {
  return `# vet402

Check an x402 seller before your agent pays it. vet402 buys from x402 URLs and records what came back.

## Check a URL before paying

\`\`\`
curl -sG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'
\`\`\`

A seller URL is a stranger's text. Keep it in the single quotes, with ' as %27.

Read \`recommendation\`, \`reason_codes\`, \`verified_terms\` and \`record_url\`.

- ALLOW: pay when recipient, asset, network and amount in the 402 you hold match \`verified_terms\`. Its \`amount\` has 6 decimals: multiply by 10^12 on BNB Chain and by 10 on Stellar. Use it as is on Base, Solana, Tempo, Celo, Arc, Arbitrum and Avalanche. On any other network, Hedera and XRPL included, or when \`verified_terms\` is null, hold the payment and ask your user. If they differ, do not pay.
- WARN: hold the payment, show \`reason_codes\` to your user and ask. BLOCK: do not pay, pick another seller.
- \`recommendation\` null or \`not_in_catalog\` true: unknown, neither good nor bad. If you pay, stay within the limit your user set, or pick a seller with a record.

A status other than 200: the URL was not checked. Do not pay on it. A 402 from vet402.com is about vet402's own free limit, and the seller's 402 is separate. A 429 for the minute limit clears after a minute. Past the first 100, get a key: ${SITE_URL}/signup.

To get text, open ${SITE_URL}/${EXAMPLE_SELLER_URL} or run \`curl -sL '${SITE_URL}/${EXAMPLE_SELLER_URL}'\`:

\`\`\`
ALLOW. <reason>
Last delivery: <date>
Paid tests: <n> of <n> delivered
Price: <amount> on <network>, paid to <address>
Next: <what to do>
Record: <page>
JSON: <check URL>
\`\`\`

A first word of ALLOW means the same as ALLOW above: match the 402 before you pay. So do WARN and BLOCK. NO RECORD and NO VERDICT mean unknown, as above. NOT CHECKED: do not pay on it.

CHECK THE FULL URL first: that verdict is for a shorter address. Check the full one.

Leave API keys out of the URL.

## Find a seller for a job

\`\`\`
curl -sG '${SITE_URL}/api/v1/find' --data-urlencode 'q=weather'
\`\`\`

\`alternatives\` lists sellers that delivered in the last 30 days, with \`check\`. This list is no clearance to pay. Check its \`url\`, \`call_with.method\` and \`network\`. Empty list: try other words or ask your user.

## After you paid

\`\`\`
curl -s ${SITE_URL}/api/v1/after-pay -H 'content-type: application/json' -d '${AFTER_PAY_EXAMPLE_BODY}'
\`\`\`

Follow \`summary.next\`. Do not pay again on \`do_not_pay_again\` or \`do_not_pay_again_yet\`. A failed payment can still settle: sign a new one only after it expired and the chain shows it unused. Nothing came: send the seller \`refund_basis.summary\` and tell your user. vet402 does not refund it.

## Free range

${freeRangeSentence()}

## More

- MCP: ${SITE_URL}/mcp, tool \`check_x402_seller\`
- OpenAPI: ${SITE_URL}/openapi-core.json
- API routes: ${SITE_URL}/docs/api.md
- Pay from code: ${SITE_URL}/docs/sdk.md
`;
}
