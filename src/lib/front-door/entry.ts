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
import { SHORT_FIND_EXAMPLE } from "@/lib/short-url/refusal";
import { SITE_URL } from "@/lib/site-url";

export const EXAMPLE_SELLER_URL = "https://api.exa.ai/search";
/** 最初に勧める呼び方。答えは短い文（約 280 トークン）で、JSON（約 2,300 トークン）より先に置く。? から後ろは捨てられるので、その URL は JSON へ送る。 */
export const CHECK_TEXT_CURL = `curl -sL '${SITE_URL}/${EXAMPLE_SELLER_URL}'`;
export const CHECK_EXAMPLE_URL = `${SITE_URL}/api/v1/check?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const DECISION_EXAMPLE_URL = `${SITE_URL}/api/v1/decision?url=${encodeURIComponent(EXAMPLE_SELLER_URL)}`;
export const FIND_EXAMPLE_URL = `${SITE_URL}/api/v1/find?q=weather`;
export const AFTER_PAY_EXAMPLE_BODY = `{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","payer":"0xYOUR_WALLET","url":"${EXAMPLE_SELLER_URL}"}`;

/** 402 は売り手の文。header の base64 には引用符が無く、貼っても手元の shell は何も実行しない（tests/ai-entry-2-1228.test.ts が sh で動かす）。 */
export const PRESIGN_CURL = presignCall({ method: "GET" });

export function renderEntryMarkdown(): string {
  return `# vet402
vet402 buys from x402 URLs and records the result.

## Check before you pay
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
Price: <n>, paid to <address>
In the 402: <network>, asset <address>, amount <n>
Next: <step>
Record: <url>
JSON: <url>
\`\`\`
- ALLOW: pay when you send that \`Method\` and recipient, asset, network and amount match the 402 you hold. Use the \`In the 402\` amount as is. A lower amount passes. If they differ, do not pay. No \`Method\` or \`In the 402\` line: hold and ask. Do what \`Next\` says.
- WARN: hold, show your user the reason and record and ask (JSON: \`reason_codes\`, \`record_url\`). BLOCK: do not pay.
- NO RECORD or NO VERDICT (JSON: \`recommendation\` null or \`not_in_catalog\` true): ${NO_RECORD_STEP}
- NOT CHECKED or status other than 200: do not pay. A 402 from vet402.com is about vet402's own free limit. A 429 for the minute limit clears after a minute.
- CHECK THE FULL URL: do not pay on it. Use the JSON call.

JSON call: \`curl -sG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'\`
Add \`-d method=<yours>\`. On ALLOW match \`verified_terms\`. Its \`amount\` has 6 decimals: times 10^12 on BNB Chain, times 10 on Stellar, as is on Base, Solana, Tempo, Celo, Arc, Arbitrum and Avalanche. Hedera, XRPL, any other network or null \`verified_terms\`: hold and ask.

Or, on ALLOW, run the line in \`summary.next\`, or this:
\`\`\`
${PRESIGN_CURL}
\`\`\`
Set your method. Write " as %22. Send \`network\` to check too. Header with a ': stop. No header: base64 the 402 body. Pay when it says ALLOW and your entry has \`terms_match\` true.

## Find a seller
\`curl -sG '${SITE_URL}/api/v1/find' --data-urlencode 'q=weather'\`
\`alternatives\` delivered in the last 30 days. This is no clearance to pay. Check the \`url\` by the JSON call with its \`call_with.method\` and \`network\`. As text: ${SHORT_FIND_EXAMPLE}

## After you paid
\`curl -s ${SITE_URL}/api/v1/after-pay -d '{"network":"eip155:8453","transaction":"0xTRANSACTION_HASH","payer":"0xWALLET","url":"<URL>"}'\`
As text: ${SITE_URL}/tx/<network>/<hash>. No hash: /docs/after-payment.md
Follow \`summary.next\`. Do not pay again on any value of \`summary.do\`. A failed payment can still settle. Sign again only after it expired and a later finalized block shows it unused (EVM: authorizationState false). vet402 does not refund.

## Links
${freeRangeSentence()}

MCP: ${SITE_URL}/mcp, tool \`check_x402_seller\`
OpenAPI: ${SITE_URL}/openapi-core.json
API routes: ${SITE_URL}/docs/api.md
SDK: ${SITE_URL}/docs/sdk.md
`;
}
