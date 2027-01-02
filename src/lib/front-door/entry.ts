// ============================================================
// 短い入口（/index.md）の全文（2026-12-28）。初めて来た AI がここだけ読めば使い始められる長さにする（1,050 トークン以内）。
// 2026-12-29: 最初に勧めるのは頭に付ける形（答えが約 280 トークン）。JSON（約 2,300）は、? か 2 つ目の // のある URL・method を選ぶ時・欄で読む時・presign の後ろ。
// 「In the 402」の額は 402 と同じ桁に直してあるので as is。10^12 倍などの直しは JSON の verified_terms だけに掛ける。
// 数は設定値から取る。答えの見本の行の名前は tests が urlPrefixAnswerText の実物と照合する。
// 入口: renderEntryMarkdown、AFTER_PAY_EXAMPLE_BODY。
// ============================================================
import { presignCall } from "@/lib/answer-summary/presign-call";
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";
import { SHORT_FIND_EXAMPLE } from "@/lib/short-url/refusal";
import { protectTermsDisplayEnabled } from "@/lib/protect-terms/config";
import { PROTECT_TERMS_T4 } from "@/lib/protect-terms/copy";
import { SITE_URL } from "@/lib/site-url";

export const EXAMPLE_SELLER_URL = "https://api.exa.ai/search";
/** 最初に勧める呼び方。答えは短い文（約 280 トークン）で、JSON（約 2,300 トークン）より先に置く。? から後ろは捨てられるので、その URL は JSON へ送る。 */
export const CHECK_TEXT_CURL = `curl -sL '${SITE_URL}/${EXAMPLE_SELLER_URL}'`;
export const CHECK_EXAMPLE_URL = `${SITE_URL}/api/v1/check?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const DECISION_EXAMPLE_URL = `${SITE_URL}/api/v1/decision?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const FIND_EXAMPLE_URL = `${SITE_URL}/api/v1/find?q=weather`;
/** 予算・網・件数つきの 1 本。max_usd は、有料の find では pay_network と一緒に送る（無料の find は max_usd だけでも読む）。 */
export const FIND_CURL = `curl -sLG '${SITE_URL}/api/v1/find' --data-urlencode 'q=weather' -d max_usd=0.05 -d pay_network=base -d limit=5`;
export const AFTER_PAY_EXAMPLE_BODY = `{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","payer":"0xYOUR_WALLET","url":"${EXAMPLE_SELLER_URL}"}`;

/** 402 は売り手の文。header の base64 には引用符が無く、貼っても手元の shell は何も実行しない（tests/ai-entry-2-1228.test.ts が sh で動かす）。 */
/** 頁の長さの上限のため、-d があれば要らない -X POST を省く。 */
export const PRESIGN_CURL = presignCall({ method: "GET", network: "eip155:8453", asked: true }).replace("-X POST ", "").replace("%3A", ":");

export function renderEntryMarkdown(): string {
  return `# vet402
vet402 test-buys x402 APIs.
## Before you pay
Keep the 402's PAYMENT-REQUIRED header.
Your URL goes last. If it has a ? or a second //, use the JSON call.
\`\`\`
${CHECK_TEXT_CURL}
\`\`\`
Keep -L and the single quotes. No API key in the URL. Write ' as %27.
\`\`\`
ALLOW. <reason>
Method: <method>
Last delivery: <date>
Paid tests: <n> of <n>
Price: <n>, paid to <0x>
In the 402: <network>, asset <0x>, amount <n>
Next: <step>
Record: <url>
JSON: <url>
\`\`\`
- ALLOW: pay only when you send that \`Method\` and recipient, asset, network and amount match the 402 you hold (a lower amount passes). Use the \`In the 402\` amount as is. No \`Method\` or \`In the 402\` line: hold and ask. Do as \`Next\` says.
- WARN: hold and ask your user with \`reason_codes\`, \`record_url\`. BLOCK: do not pay.${protectTermsDisplayEnabled() ? `\n${PROTECT_TERMS_T4}` : ""}
- NO RECORD or NO VERDICT (\`recommendation\` null, \`not_in_catalog\`): ${NO_RECORD_STEP}
- NOT CHECKED or status other than 200: do not pay. A 402 from vet402.com is about vet402's own limit. A 429 for the minute limit clears after a minute.
- CHECK THE FULL URL: do not pay on it. Use the JSON call.

JSON call: \`curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}' -d 'network=<chain>'\`
Add \`-d method=<yours>\`. On ALLOW match \`verified_terms\`. Its \`amount\` has 6 decimals: times 10^12 on BNB Chain, times 10 on Stellar, as is on Base, Solana, Tempo, Celo, Arc, Arbitrum and Avalanche. Hedera, XRPL, any other network or null \`verified_terms\`: hold and ask.
on ALLOW, run the line in \`summary.next\` or:
\`\`\`
${PRESIGN_CURL}
\`\`\`
Set "method", like "POST". In the URL write " as %22. Header with a ': stop. No header: base64 the 402 body. Pay on ALLOW with \`terms_match\` true on your entry.
## Find
\`${FIND_CURL}\`
\`alternatives\` delivered in the last 30 days, no clearance to pay. Now call the \`url\` once unpaid for its 402, then JSON call with \`call_with.method\` and \`network\`. Text: ${SHORT_FIND_EXAMPLE}. Jobs: /find
## After you paid
\`curl -sL ${SITE_URL}/api/v1/after-pay -H 'content-type: application/json' -d '{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","payer":"0xWALLET","url":"<URL>"}'\`
20/min. Text: ${SITE_URL}/tx/<network>/<hash>. No hash: /docs/after-payment.md
Whatever \`summary.do\` says, pay again only after your signed payment has expired and a later finalized block shows it unused.
## Links
Wallet: \`${WALLET_SETUP_COMMAND}\` /docs/wallet.md
${freeRangeSentence()}
MCP: ${SITE_URL}/mcp
OpenAPI: ${SITE_URL}/openapi-core.json
API: ${SITE_URL}/docs/api.md
SDK: /docs/sdk.md (Node), /docs/python.md
Run an x402 API? ${SITE_URL}/docs/sellers.md
`;
}
