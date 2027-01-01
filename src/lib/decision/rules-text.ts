// ============================================================
// 判定の規則の文（英語・公開面の正典・2026-09-29 監査 7 周目）。
//
// /docs/api・llms-full.txt・public/llms.txt・docs/openapi.yaml・MCP の check_resource_decision の説明は、
// 以前は同じ規則を面ごとに手で書き、版が変わるたびに一部だけ古い文が残った（7 周目の監査）。ここを唯一の正典にし、
//   動的な面（/docs/api・llms-full.txt）は import して埋め込む、
//   静的な面（public/llms.txt・docs/openapi.yaml・packages/mcp-server/src/rules-text.generated.ts）は
//   scripts/gen-rules-text.ts が書き出し、tests/rules-text-canon.test.ts が一致しないと落ちる。
// 数と語は rules.ts・fix-modes.ts・l2-check.ts の定数から作る（文に数字を手で書かない）。
// 理由コードごとの意味は reason-codes.ts（/docs/api#reason-codes）が正典で、ここは規則の骨組みだけ。
// ============================================================
import { BUCKET_DOCS, LATE_LINK_PENDING_MINUTES, MONEY_DOC, SELLER_CONFIRM_DAYS } from "@/lib/sellers/fix-modes";
import { L1_PAID_BODY_CAP_BYTES } from "@/lib/observatory/l2-check";
import { L1_FRESH_DAYS, L1_PAID_UNDELIVERED_BLOCK, L1_WINDOW_DAYS } from "./rules";
import { VERDICT_WARN_PAYMENT_GUARDS_SENTENCE } from "./warn-payment-guards";
import {
  ASYNC_RESULT_CONTENT_RULES_ROW,
  ASYNC_RESULT_RULES_ROW,
  DECISION_RULES_VERSION_SCHEDULE,
  INTEGRITY_1_3_RELEASE,
  L0_SIBLING_PROBE_RULES_ROW,
  CROSS_NETWORK_PURCHASE_RULES_ROW,
  LISTED_PAYTO_RULES_ROW,
  L2_EXAMPLE_KEYS_RULES_ROW,
  NAMED_NETWORK_RULES_ROW,
  PAY_TO_SANCTIONS_BLOCK_RULES_ROW,
  L2_BINARY_DECLARATION_RULES_ROW,
  L2_SIBLING_DELIVERY_RULES_ROW,
  L2_CATALOG_SIBLING_SHADOW_RULES_ROW,
  L2_EXAMPLE_QUERY_SIBLING_RULES_ROW,
  CELO_ACCEPT_VERDICT_RULES_ROW,
  rulesVersionAt,
  type Integrity13Release,
} from "./rules-version";
import { METHOD_LIMIT_TEXT_1_3, METHOD_LIMIT_TEXT_LEGACY, methodLimitText } from "./method-limit-text";
export { METHOD_LIMIT_TEXT_1_3, METHOD_LIMIT_TEXT_LEGACY, methodLimitText };

const KIB = Math.round(L1_PAID_BODY_CAP_BYTES / 1024);
const TWO = L1_PAID_UNDELIVERED_BLOCK === 2 ? "two" : String(L1_PAID_UNDELIVERED_BLOCK);

/** 1 回の購入の分類の文（/sellers・export.csv・判定が同じ関数で読む）。 */
export const PURCHASE_CLASSIFICATION_TEXT =
  "Each paid attempt (one L1 purchase row) is sorted by one function, the same one /sellers, /api/v1/sellers/export.csv and this decision read: " +
  `whether money moved, whether it delivered, and whose side a failure is on. ${MONEY_DOC} ` +
  `The outcome is one of: ${Object.values(BUCKET_DOCS).join("; ")}. ` +
  "An attempt counts for or against the seller only when it delivered or is on the seller's side; every other signed attempt is left out with an l1_not_counted_* code " +
  "(l1_not_counted_held counts held rows except seller_fixable_input, plus a receipt awaiting on-chain verification whose held_reason is empty). " +
  "A settled 400 or 422 whose paid request carried every declared input and whose bodyHead parses as JSON with a structured input validation error (FastAPI/pydantic detail[].loc, zod issues[].path, or errors[].field|path|param with in or location on body or query, not free text, with every cited location on the request input, not payment, headers, cookies or authentication) is counted on the seller's side once seen on 2 different UTC days. " +
  "In the decision it counts as a seller-side attempt (l1_latest_failed or l1_never_delivered, WARN) but never as l1_paid_not_delivered and never toward a BLOCK. " +
  "/api/v1/sellers/export.csv follows /sellers. The ledger export.csv does not change.";

/** その版が row.version 以後か。本番の版の表の並びで決める（仮の release の版は含めない）。 */
function ruleRowIn(rulesVersion: string, row: { version: string }): boolean {
  const order = DECISION_RULES_VERSION_SCHEDULE.map((r) => r.version);
  const i = order.indexOf(rulesVersion);
  return i >= 0 && i >= order.indexOf(row.version);
}

/** その版が 2026-12-08.2（取りに行って届いた 202 を数える）以後か。 */
function asyncResultRuleIn(rulesVersion: string): boolean {
  return ruleRowIn(rulesVersion, ASYNC_RESULT_RULES_ROW);
}

/** 2026-12-08.2 で足す 1 文。発効より前の版の文には入れない（公開の文を発効まで変えない）。 */
export const ASYNC_RESULT_RULE_TEXT =
  `Since rules ${ASYNC_RESULT_RULES_ROW.version}, a 202 Accepted counts as delivered once vet402 fetches the result URL named in its body (https, same host as the listing, no payment) and the answer says the job is complete; only fetches made after that version took effect count, and one that never completes stays unseen. `;

/**
 * 2026-12-09.1 で足す 1 文（オーナー決定 12/09 を含む）。発効より前の版の文には入れない。
 * 公開の文: 英語・主語は vet402・we / our / us・em dash・セミコロンを使わない。
 */
/**
 * 2026-12-09.1（監査 2 回目）: 202 の final の失敗を売り手に数える条件の文（規則の文と、how-verdicts-work・methodology・terms が同じ
 * この 1 本を出す）。delivery.ts asyncMetaFinalFailureSql と async-result-follow.ts nextAsyncMeta の条件を書く。
 */
export const ASYNC_FINAL_FAILURE_CONDITION_TEXT =
  "A 404 or 410 from the result URL is not counted against the seller, and neither is an answer whose top-level status (status, state or job_status) says expired, error, timeout or not found: vet402 fetches it every few hours, so it cannot tell a seller that removed a finished result early from one that never delivered, and it never sends authentication. " +
  "Only an answer whose top-level status says failed, failure, cancelled or canceled, with nothing else beyond a reason, an id, a time, a progress or a type, counts, whatever words the reason holds. A failed status inside a result object, or a failed answer that carries a result, is read as the service's own answer and is not counted. " +
  `Only purchases made on or after ${ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc.slice(0, 16).replace("T", " ")} UTC count, and the UTC days are the days vet402 confirmed the final answer. `;

export const ASYNC_RESULT_CONTENT_RULE_TEXT =
  `Since rules ${ASYNC_RESULT_CONTENT_RULES_ROW.version}, that answer must also carry something other than status words (an answer such as {"status":"done"} alone is not a delivery), and L2 checks the body of that answer. A result vet402 fetched before this version reached production carries no content mark and is read under the earlier rules. ` +
  "A 202 whose result URL vet402 fetched itself and whose final answer said the job failed or was cancelled, is a failure on the seller's side when vet402 can show from the row that the failure was not its own, " +
  `and like any seller-side failure it is confirmed once seen on ${SELLER_CONFIRM_DAYS} different UTC days. ` +
  ASYNC_FINAL_FAILURE_CONDITION_TEXT +
  "A 202 vet402 could not fetch, one it stopped fetching before a final answer, and one bought from an unlisted wallet still add l1_paid_result_unseen and never count against the seller. ";

/** 2026-12-24.1 で足す 1 文。発効より前の版の文には入れない。 */
export const L2_SIBLING_DELIVERY_RULE_TEXT =
  `Since rules ${L2_SIBLING_DELIVERY_RULES_ROW.version}, when this listing has no delivery of its own, L2 reads the latest readable delivery on a sibling listing with the same resource, pay_to and network, and the evidence names that purchase. A listing that vet402 paid with an example query of its own is left out of this L2 reading. A match there is l2_conform when the record shows that vet402 checked the body against the output schema in the live 402, when this listing's catalog marks no output key as required, or when the declaration vet402 checked requires every key this catalog requires. l2_conform_no_required_keys is added when the record shows that check required no key. Any other result on the sibling leaves this listing at the word it has without it. `;

/** 2027-01-01.1 で足す 1 文。発効より前の版の文には入れない。 */
export const L2_CATALOG_SIBLING_SHADOW_RULE_TEXT =
  `Since rules ${L2_CATALOG_SIBLING_SHADOW_RULES_ROW.version}, when the row vet402 paid through names no required output keys, vet402 also compares the full paid body with the required output keys of the active catalog listing that has the same resource, HTTP method, network and payTo. That listing reads l2_conform from the purchase only when the comparison found every required key and its declaration is still the one that was compared. A comparison that found a key missing, or that could not run, does not support l2_conform. The purchase is recorded in every case. When no comparison was stored, or the declaration has changed since, vet402 compares the stored start of the body with the current declaration, and only when that start is the complete JSON body. `;

/** 2027-01-02.1 で足す 1 文。発効より前の版の文には入れない。 */
export const L2_EXAMPLE_QUERY_SIBLING_RULE_TEXT =
  `Since rules ${L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.version}, a delivered purchase made with the listing's own declared example query also counts for the content check when its body has every output key the listing requires. `;

/** 2027-01-02.1 で足す 1 文（買い直し兄弟）。発効より前の版の文には入れない。 */
export const L2_OWN_UNCHECKED_SIBLING_RULE_TEXT =
  `Since rules ${L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.version}, when this listing's own latest readable delivery was compared with no required output key (neither a match nor a mismatch), L2 can read a newer sibling purchase instead. vet402 looks only at the newest sibling purchase made after that delivery and inside the window. It counts when it is a readable, signed delivery on this listing's network to this listing's pay_to, and its stored comparison found every required output key of the current declaration. When several share that newest time, each one has to qualify. Otherwise the listing's own delivery stays and no older purchase is used. The evidence names the purchase L2 read. `;

/** 2026-12-24.2 で足す 1 文。発効より前の版の文には入れない。 */
export const L0_SIBLING_PROBE_RULE_TEXT =
  `Since rules ${L0_SIBLING_PROBE_RULES_ROW.version}, when this listing has no L0 probe of its own and vet402 bought from this listing and it delivered in the last 30 days, the decision reads the L0 probes on the sibling listing whose latest probe is newest among siblings with the same resource_key, pay_to, network and HTTP method (GET when the listing declares none). A listing that vet402 paid with an example query of its own is left out of this L0 reading. Any verdict on that sibling, including fail or unverified, is this listing's L0, and a changed payTo in those probes counts for this listing too. When this listing has even one L0 probe, its own probes decide L0 as before. `;

/** 2026-12-24.3 で足す 1 文。発効より前の版の文には入れない。 */
export const L2_BINARY_DECLARATION_RULE_TEXT =
  `Since rules ${L2_BINARY_DECLARATION_RULES_ROW.version}, when the live 402, or the catalog when the 402 names none, declares a binary output (contentMediaType such as image/png) and the paid body matches that declared kind, L2 records match and reads conform even when the listing's JSON output schema names nothing to check. vet402 compares declared media kind to leading bytes only, not whether the image content is correct. Rows that stayed no_declaration with a stored answerCheck binary_kind pass and exact read as match without rewriting l2_schema. An older mismatch without named missing keys gives way to the latest newer delivered purchase of the last 30 days on the same resource, pay_to and network when that latest one is such a binary match, including on a sibling listing. When the latest one is not, the mismatch stays. When this listing's catalog declares JSON output (a required key or an example property), a match on the media kind alone does not count for it: it reads neither as match nor as conform and replaces no older mismatch. `;

/** 2026-12-25.1 で足す 1 文。発効より前の版の文には入れない。 */
export const CROSS_NETWORK_PURCHASE_RULE_TEXT =
  `Since rules ${CROSS_NETWORK_PURCHASE_RULES_ROW.version}, a delivered purchase that vet402 made on this listing's network to this listing's pay_to counts for this listing when it is recorded under a listing of the same resource on another network. L2 reads it the way it reads a sibling delivery, and the evidence names the listing that holds it. Purchases on another network or to another pay_to do not count this way. `;

/** 2026-12-27.2 で足す 1 文。発効より前の版の文には入れない。 */
export const LISTED_PAYTO_RULE_TEXT =
  `Since rules ${LISTED_PAYTO_RULES_ROW.version}, when this listing's pay_to differs from each pay_to that vet402 has a delivered purchase to on this listing's network, the decision carries payto_changed_unverified, a WARN, until a purchase delivers to the pay_to in use now. A delivery on another network does not count, and a listing with no delivery on its network is not compared this way. `;

/** 2026-12-30.1 の条件。規則の文・/how-verdicts-work・測り方・用語集・記録頁が同じ 1 文を使う。 */
export const L2_EXAMPLE_KEYS_CONDITION_TEXT =
  `Since rules ${L2_EXAMPLE_KEYS_RULES_ROW.version}, when each missing key comes from the example and neither the seller's 402 nor the catalog marks it as required, the answer is a WARN with l2_example_mismatch. When a missing key is marked as required in either place, or vet402 cannot tell, the answer stays a BLOCK.`;

/** 2026-12-30.1 で足す文。発効より前の版の文には入れない。 */
export const L2_EXAMPLE_KEYS_RULE_TEXT =
  `An output example in the seller's 402 shows one answer and is not a required mark. ${L2_EXAMPLE_KEYS_CONDITION_TEXT} `;

/** 2026-12-30.2 で足す文。発効より前の版の文には入れない。 */
export const NAMED_NETWORK_RULE_TEXT =
  `Since rules ${NAMED_NETWORK_RULES_ROW.version}, when you name a network, vet402 has no delivered purchase of the listing on it in the last ${L1_FRESH_DAYS} days, and the last delivery was on another network, an ALLOW is given as a WARN with network_not_delivered, and listing_recommendation keeps the verdict on the record. In a seller search the network you name is pay_network. A request that names no network, or that passes allow_without_l1=true, is not changed this way. `;

/** 2026-12-31.1 で足す文。発効より前の版の文には入れない。 */
export const PAY_TO_SANCTIONS_BLOCK_RULE_TEXT =
  `Since rules ${PAY_TO_SANCTIONS_BLOCK_RULES_ROW.version}, when pay_to_flags is not empty, recommendation is BLOCK with pay_to_on_public_sanctions_list. Delivery counts and the other reason_codes stay. `;

/** 2027-01-05.1 で足す文。発効より前の版の文には入れない。 */
export const CELO_ACCEPT_VERDICT_RULE_TEXT =
  `Since rules ${CELO_ACCEPT_VERDICT_RULES_ROW.version}, when you name Celo (eip155:42220) and vet402 has no Celo listing of this URL and method, current or delisted, it answers from the current listing on another network if that listing is fresh enough for a Celo purchase and its 402 has a USDC payment on Celo that passes the gate vet402 uses for its own Celo purchases. Every recipient that passes that gate is checked against the public sanctions list, the global list and the caller's own list, and a BLOCK stays. ALLOW needs a delivered purchase on Celo in the last ${L1_FRESH_DAYS} days to one of those recipients. Without one an ALLOW is given as WARN with network_not_delivered, unless the request passes allow_without_l1=true. `;

function rulesCoreText(rulesVersion: string): string {
  return (
  `Rules ${rulesVersion} (rules_version). ${PURCHASE_CLASSIFICATION_TEXT} ` +
  `L1: after the last delivery in the ${L1_WINDOW_DAYS}-day window, an attempt that moved money and did not deliver adds l1_paid_not_delivered; ` +
  `it is a BLOCK only when ${TWO} or more of them are on the seller's side (seen on ${SELLER_CONFIRM_DAYS} different UTC days), and a WARN otherwise, including when /sellers leaves them not sorted. ` +
  "A 202 Accepted and a paid request with no HTTP answer are left out of l1_paid_not_delivered unless /sellers puts them on the seller's side: vet402 did not fetch the result or stopped waiting, so it did not see whether the seller delivered. " +
  "Those add l1_paid_result_unseen instead, a WARN that allow_without_l1 does not waive and never a BLOCK. " +
  (asyncResultRuleIn(rulesVersion) ? ASYNC_RESULT_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, ASYNC_RESULT_CONTENT_RULES_ROW) ? ASYNC_RESULT_CONTENT_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, L2_SIBLING_DELIVERY_RULES_ROW) ? L2_SIBLING_DELIVERY_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, L2_CATALOG_SIBLING_SHADOW_RULES_ROW) ? L2_CATALOG_SIBLING_SHADOW_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, L2_EXAMPLE_QUERY_SIBLING_RULES_ROW) ? L2_EXAMPLE_QUERY_SIBLING_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, L2_EXAMPLE_QUERY_SIBLING_RULES_ROW) ? L2_OWN_UNCHECKED_SIBLING_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, L0_SIBLING_PROBE_RULES_ROW) ? L0_SIBLING_PROBE_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, L2_BINARY_DECLARATION_RULES_ROW) ? L2_BINARY_DECLARATION_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, CROSS_NETWORK_PURCHASE_RULES_ROW) ? CROSS_NETWORK_PURCHASE_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, LISTED_PAYTO_RULES_ROW) ? LISTED_PAYTO_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, NAMED_NETWORK_RULES_ROW) ? NAMED_NETWORK_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, PAY_TO_SANCTIONS_BLOCK_RULES_ROW) ? PAY_TO_SANCTIONS_BLOCK_RULE_TEXT : "") +
  (ruleRowIn(rulesVersion, CELO_ACCEPT_VERDICT_RULES_ROW) ? CELO_ACCEPT_VERDICT_RULE_TEXT : "") +
  "A failure where no money moved is at most a WARN (l1_never_delivered when nothing was ever delivered). " +
  `When no result came back and it is not yet known whether money moved (an empty 2xx with no settlement linked, a receipt still awaiting on-chain verification, or a signed attempt that failed less than ${LATE_LINK_PENDING_MINUTES} minutes ago), ` +
  "l1_empty_2xx_settlement_unknown makes it a WARN, never an ALLOW, until it settles. " +
  "l1_latest_failed (something delivered, but the latest counted attempt did not) is a WARN. " +
  `ALLOW needs a delivery within ${L1_FRESH_DAYS} days (l1_basis.fresh_days); otherwise l1_stale and a WARN, also the word when the only delivery is older than the window or every signed attempt is (l1_not_attempted means none was ever signed). ` +
  "l1_basis carries the counts, the last attempt, signed attempt and delivery, and the days since each. " +
  "L0: l0_fail (two measured failures in a row) is a BLOCK. l0_unverified (not probed yet, no probe in the last 30 days, a URL with a path parameter vet402 cannot fill, a probe that could not complete, or one failure so far) is a WARN with degraded: true, " +
  "next to l0_unverified_<cause>; unverified is not a failure. " +
  `L2: l2_mismatch is a BLOCK when the evidence names missing keys (mismatch_kind missing_keys), otherwise l2_mismatch_unexplained and a WARN. ${ruleRowIn(rulesVersion, L2_EXAMPLE_KEYS_RULES_ROW) ? L2_EXAMPLE_KEYS_RULE_TEXT : ""}L2 reads the latest delivery at any age, so a mismatch holds until a later delivery replaces it. A listing that declares an output schema but whose latest delivery vet402 has not checked against it (no delivery, a body over ${KIB} KiB or cut off) is l2_not_checked, a WARN; l2_undeclared means neither the catalog nor the purchase row of the latest delivery gives an output declaration to check against. l2_conform_no_required_keys next to l2_conform means the declaration marks no key as required, so vet402 checked that the body is a JSON object or array, not which keys it carries. ` +
  "verified_terms.amount is in 6-decimal ledger units: multiply it by 10^12 on BNB Chain and by 10 on Stellar before comparing it with a 402. " +
  "Every code, its effect and whether the seller can fix it: https://vet402.com/docs/api#reason-codes."
  );
}

/** @deprecated Prefer rulesVersionAt from rules-version.ts */
export function publishedDecisionRulesVersion(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): string {
  return rulesVersionAt(at, release);
}

/** 判定の規則の文（版・BLOCK・WARN・ALLOW の骨組み）。 */
export function decisionRulesTextAt(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): string {
  return rulesCoreText(publishedDecisionRulesVersion(at, release));
}

export const VERDICT_WARN_PREFIX =
  "Not cleared: evidence is missing, old, unverified, not yet settled or not sorted to a side. A failure where no money moved, or one /sellers leaves not sorted, is a WARN at most.";

/** 判定の 3 語の説明（/docs/api#verdicts の箇条書き）。 */
export const VERDICT_DOCS: Readonly<Record<"BLOCK" | "WARN" | "ALLOW", string>> = {
  BLOCK:
    `The record shows a reason not to pay: the L0 probe failed twice in a row (l0_fail), money moved without delivery ${TWO} or more times on the seller's side (l1_paid_not_delivered), the body lacks declared keys (l2_mismatch without l2_example_mismatch), wash volume, a recipient on a public sanctions list (pay_to_on_public_sanctions_list), or your own block list.`,
  WARN: `${VERDICT_WARN_PREFIX} ${VERDICT_WARN_PAYMENT_GUARDS_SENTENCE}`,
  ALLOW: `Needs a passing L0 probe, a delivery within ${L1_FRESH_DAYS} days, and no BLOCK or WARN reason. Compare the 402 you get with verified_terms before you pay.`,
};


/** openapi の DecisionResult.reason_codes の説明（scripts/gen-rules-text.ts が書き出す）。 */
export function openapiReasonCodesTextAt(at: Date = new Date()): string {
  return (
    "Machine-readable reasons. Every code, with its meaning, what it means for the payer and whether the seller can fix it, is in `DecisionReasonCode` and in the table at /docs/api#reason-codes. " +
    `${decisionRulesTextAt(at)} ${methodLimitText(at)}`
  );
}

/** 売り手頁の「How to read this」の判定の文（/sellers）。 */
export const SELLERS_PAGE_DECISION_TEXT =
  "It reads the same sorting as this page: a failure counts against the seller only when this page puts it on the seller's side. " +
  `A paid attempt that took payment and did not deliver is a WARN, and ${TWO} or more of them on the seller's side since the last delivery are the only way a failed purchase makes it a BLOCK; ` +
  "a listing whose failures this page leaves not sorted gets at most a WARN from them. An L0 check that is unverified (not probed yet, or not measurable) is a WARN, not a BLOCK.";
