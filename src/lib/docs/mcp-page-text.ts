// ============================================================
// /docs/mcp の固定英文（2026-10-28）。tests/mcp-plain-english.test.ts が検査する。
// ============================================================
import { DELIVERY_FEED_PAGE_SIZE } from "@/lib/delivery/sellers-feed";
import { MCP_DOCS_TOOL_APPROVAL, MCP_DOCS_TRY_IN_CHAT_INTRO, MCP_TRY_IN_CHAT } from "@/lib/docs/mcp-try-in-chat";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT } from "@/lib/keyless-daily/config";

export const MCP_DOCS_INTRO =
  "The hosted MCP server at https://vet402.com/mcp returns what vet402 recorded when it paid x402 listings: when each attempt happened, which chain it used, whether content came back, and the transaction hash where vet402 recorded one. " +
  `The hosted MCP does not sign payments. Without a key, each tool other than check_x402_seller counts toward the first ${KEYLESS_DAILY_MCP_LIMIT} free calls per IP each UTC day, shared with the /check page. Past that limit, those tools need an API key. The REST seller check and the decision routes have their own ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} free calls.`;

/** 2 つの URL の事実。数は呼び手が tools/list から測って渡す（entry-handler.ts の toolsListChars）。 */
export function mcpDocsTwoUrls(full: { tools: number; chars: number }, pay: { names: readonly string[]; chars: number }): string {
  const n = (x: number) => x.toLocaleString("en-US");
  return (
    `Two URLs reach this server. https://vet402.com/mcp lists ${full.tools} tools, and its tools/list result is ${n(full.chars)} characters of JSON. ` +
    `https://vet402.com/mcp/pay lists ${pay.names.length} of them (${pay.names.join(", ")}), and its tools/list result is ${n(pay.chars)} characters. ` +
    "The verdict, the reasons and the next step are the same at both. At /mcp/pay an answer is a short form, and more in that answer says where the full record is when the REST API has it. " +
    "Use /mcp/pay for an agent that only finds sellers, checks them and checks its payments. Use /mcp for everything else, such as asking a person to approve a payment or checking your own endpoint. " +
    "Calls to either URL count toward the same limits."
  );
}

export { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";

export const MCP_DOCS_PRIVACY =
  "vet402 counts MCP calls by client kind. The usage counts do not include raw URLs, IP addresses or User-Agent strings. The rate limit keeps the caller's IP for a short time, as the privacy policy says.";

export const MCP_DOCS_PAYMENT_APPROVAL =
  "Since 2026-12-18, request_payment_approval and get_payment_approval let an agent request human approval: vet402 runs check_x402_seller and reads the live 402, then returns an approval_url when recommendation is ALLOW and Base USDC terms match verified_terms. " +
  "A human signs EIP-3009 in a browser wallet at /approve/<id>. vet402 stores the payment header briefly for the agent to pick up. vet402 does not sign, pay, or call the seller. " +
  "The page takes plain accounts and MetaMask smart accounts (EIP-7702). For a smart account, vet402 asks USDC on Base whether it accepts the signature before the agent gets the header. A seller can still refuse such an account by its own rule. " +
  "Each request is capped at 5 USDC. See docs/design/approve-pay.md for limits and threats.";

export const MCP_DOCS_DELIVERED_ONE_LINER =
  "Delivered means a purchase row where vet402 settled on chain and then received a 2xx response other than 202 Accepted, with a body not recorded as empty, as defined at the methodology page.";

export const MCP_DOCS_CONTACT = "support@vet402.com";

export const MCP_DOCS_SETTLED_NOT_DELIVERED_FEED =
  "settled_not_delivered_30d uses the same rule as check_x402_seller delivery.settled_not_delivered: payment moved on chain with no delivery, and the count excludes vet402-side rows, rows held while HTTP outcomes stay inconclusive, and (since rules 2026-12-08.1, rate_formula v1.1-wilson95) a 202 Accepted or a paid request with no HTTP answer, where vet402 did not see the result, unless /sellers puts that row on the seller's side.";

export const MCP_DOCS_FEED_INTRO =
  "GET /api/v1/delivery/sellers.json lists active listings where vet402 made at least one signed purchase attempt in the last 30 days. Each JSON row is one listing URL, method and chain vet402 paid on in that window. Rows sort by url, method and network ascending. " +
  `Pages hold at most ${DELIVERY_FEED_PAGE_SIZE.toLocaleString("en-US")} rows. Use next_cursor to continue. ` +
  "Optional `window_days=90` returns the latest delivered purchase per URL, method and paid chain in the last 90 days (including delisted listings). Older purchases say less about the present. `GET /api/v1/check` returns the current record for one URL.";

export const MCP_DOCS_FEED_STALENESS =
  "The feed snapshot is cached in the vet402 process for 300 seconds. HTTP responses use Cache-Control public, s-maxage=300, stale-while-revalidate=600.";

export const MCP_DOCS_FEED_FILTERS =
  "Filters: network (a chain id vet402 recognizes, for example eip155:8453 or solana). The network filter keeps rows whose network is that paid chain. Other filters: min_delivered (integer 0 through 100000), listed_in (bazaar, circle, mpp or operator) and cursor (continuation token). Any other query parameter returns 400.";

export const MCP_DOCS_FEED_FIELD_URL =
  "Listing URL. One row per URL, method and chain vet402 paid on in the window. When two catalogued listings share the same URL, method and paid chain, the feed has two rows and the counts add. When vet402 paid the same URL on several chains, add paid_attempts_30d, delivered_30d and settled_not_delivered_30d of those rows. Take bazaar_payers_30d from one row, because it repeats on each. Take last_delivered_at_30d with its network, pay_to and tx from the row where it is newest.";
export const MCP_DOCS_FEED_FIELD_METHOD = "HTTP method of the listing.";
export const MCP_DOCS_FEED_FIELD_NETWORK =
  "CAIP-2 chain vet402 paid on for this row. Counts on the row use only purchases on this chain.";
export const MCP_DOCS_FEED_FIELD_PRICE =
  "Catalog listed price in USD when the catalog holds a USDC amount with six decimal places. null on a row for another paid chain than the listing chain.";
export const MCP_DOCS_FEED_FIELD_LISTED_IN = "Catalog source: bazaar, circle or mpp, or operator for a seller vet402 added itself from the checked-in list src/lib/observatory/operator-listings.ts.";
export const MCP_DOCS_FEED_FIELD_BAZAAR_PAYERS = "Bazaar quality payers in the last 30 days, or null outside Bazaar.";
export const MCP_DOCS_FEED_FIELD_PAID = "Signed purchase attempts in the last 30 days (same window as check_x402_seller).";
export const MCP_DOCS_FEED_FIELD_DELIVERED = "Delivered purchases in that window (same rule as check_x402_seller delivery.delivered).";
export const MCP_DOCS_FEED_FIELD_LAST_ATTEMPT =
  "Latest signed attempt timestamp inside the 30 day window (UTC ISO8601), or null when there were no signed attempts in the window.";
export const MCP_DOCS_FEED_FIELD_LAST_DELIVERED =
  "Latest delivered attempt timestamp inside the 30 day window (UTC ISO8601), or null when vet402 recorded no delivery in the window.";

export const MCP_DOCS_FEED_FIELD_LAST_DELIVERED_PLAIN =
  "Same value as last_delivered_at_30d, under a name without the window. The latest delivery inside window_days, or null when vet402 recorded no delivery in the window. Null does not mean the listing never delivered.";

export const MCP_DOCS_FEED_FIELDS: { name: string; meaning: string }[] = [
  { name: "url", meaning: MCP_DOCS_FEED_FIELD_URL },
  { name: "method", meaning: MCP_DOCS_FEED_FIELD_METHOD },
  { name: "network", meaning: MCP_DOCS_FEED_FIELD_NETWORK },
  { name: "price_usd", meaning: MCP_DOCS_FEED_FIELD_PRICE },
  { name: "listed_in", meaning: MCP_DOCS_FEED_FIELD_LISTED_IN },
  { name: "bazaar_payers_30d", meaning: MCP_DOCS_FEED_FIELD_BAZAAR_PAYERS },
  { name: "paid_attempts_30d", meaning: MCP_DOCS_FEED_FIELD_PAID },
  { name: "delivered_30d", meaning: MCP_DOCS_FEED_FIELD_DELIVERED },
  { name: "settled_not_delivered_30d", meaning: MCP_DOCS_SETTLED_NOT_DELIVERED_FEED },
  { name: "last_attempt_at_30d", meaning: MCP_DOCS_FEED_FIELD_LAST_ATTEMPT },
  { name: "last_delivered_at_30d", meaning: MCP_DOCS_FEED_FIELD_LAST_DELIVERED },
  { name: "last_delivered_at", meaning: MCP_DOCS_FEED_FIELD_LAST_DELIVERED_PLAIN },
  { name: "last_delivered_network_30d", meaning: "CAIP-2 chain on which vet402 paid the purchase named by last_delivered_at_30d. It matches network when that purchase exists. Null when that row has no delivery, or when the chain, recipient or transaction of that purchase is missing." },
  { name: "last_delivered_pay_to_30d", meaning: "Recipient vet402 paid in that same purchase, on last_delivered_network_30d. Null whenever last_delivered_network_30d is null." },
  { name: "last_delivered_tx_30d", meaning: "Transaction hash of that same purchase, on last_delivered_network_30d. Null whenever last_delivered_network_30d is null." },
  { name: "delivery_rate_lower_bps_30d", meaning: "95% Wilson lower bound of delivered over delivered plus settled_not_delivered_30d in the window, in basis points (0 to 10000), or null when that is 0. Formula v1.1-wilson95 (since rules 2026-12-08.1: a 202 Accepted or a paid request with no HTTP answer is in neither count)." },
  { name: "delivery_rate_band_30d", meaning: "insufficient below 5 settled purchases, provisional from 5 to 29, established from 30." },
  { name: "record_url", meaning: "Public observatory record for this listing." },
];

/** plain-english 検査用。ページに載る固定文を全部返す。 */
export function allMcpDocsFixedText(): string[] {
  return [
    MCP_DOCS_INTRO,
    mcpDocsTwoUrls({ tools: 14, chars: 20000 }, { names: ["find_x402_sellers"], chars: 6000 }),
    MCP_DOCS_PRIVACY,
    MCP_DOCS_PAYMENT_APPROVAL,
    MCP_DOCS_DELIVERED_ONE_LINER,
    MCP_DOCS_SETTLED_NOT_DELIVERED_FEED,
    MCP_DOCS_FEED_INTRO,
    MCP_DOCS_FEED_STALENESS,
    MCP_DOCS_FEED_FILTERS,
    MCP_DOCS_TRY_IN_CHAT_INTRO,
    MCP_DOCS_TOOL_APPROVAL,
    ...MCP_TRY_IN_CHAT.flatMap((e) => [e.prompt, ...(e.publicPageLabel ? [e.publicPageLabel] : [])]),
    ...MCP_DOCS_FEED_FIELDS.map((f) => f.meaning),
    "Public observatory record for this listing.",
  ];
}
