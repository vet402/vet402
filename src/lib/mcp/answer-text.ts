// ============================================================
// 道具の答えの text（content）。本文の全部は structuredContent にあり、text は同じ事を短くした JSON 1 行（2026-12-28 F21）。
// 入口: answerText と、絞った入口（/mcp/pay）の structuredContent にもする compactAnswer。短くするのは、本文が長い 5 つの道具だけ。ほかの道具（承認・レシート・コードの確認など）は、
// 本文そのものが答えなので、text だけを読む客にも全部を渡す。
// 決まり: 欄の名前と場所は structuredContent と同じにする（next の文が指す欄を、text でも引ける）。
// ============================================================

import { completeHttpsUrl, withoutUrlSecrets } from "@/lib/ids/url-text";

type Json = Record<string, unknown>;

const API = "https://vet402.com/api/v1";
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
/** 呼び手の URL を写す時は、クエリ・ログイン・鍵を落とす（目録の canonical_url があればそれを使う）。 */
const urlOf = (listed: unknown, sent: unknown): string | null => str(listed) ?? (str(sent) ? withoutUrlSecrets(completeHttpsUrl(str(sent)!)) : null);
/** 払った URL は、落とす物が無い時だけ写す。クエリの違う URL は別の出品で、落とすと別の受取先と比べてしまう。 */
const unchangedUrl = (sent: unknown): string | null => {
  const full = str(sent) ? completeHttpsUrl(str(sent)!) : null;
  return full !== null && withoutUrlSecrets(full) === full ? full : null;
};
const queryOf = (q: Record<string, string | null>): string =>
  Object.entries(q).flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : [])).join("&");

/** 全文の取り方。structuredContent を渡さない客のために、そのまま送れる REST の形で書く。REST の無い 2 つはある物だけを言う。 */
const MORE: Record<string, (out: Json, args: Json) => string> = {
  check_x402_seller: (o, a) =>
    `The full answer is in structuredContent. The full record without summary: GET ${API}/check?${queryOf({ url: urlOf(o.canonical_url, a.url), method: str(o.method) ?? str(a.method), network: str(a.network) })}`,
  check_after_payment: (o, a) => {
    const p = (o.payment ?? {}) as Json;
    const listing = ((o.payee as Json | undefined)?.listing ?? {}) as Json;
    const url = (listing.matched_by === "url" ? str(listing.url) : null) ?? unchangedUrl(a.url);
    // payment_response の中の payer も、読む送金を決める。payer で送金を選べた時の from が、その payer。
    const payer = str(a.payer) ?? (p.payer_found === true ? str(p.from) : null);
    const body = { network: p.network, transaction: p.tx, ...(url ? { url } : {}), ...pick(a, ["method"]), ...(payer ? { payer } : {}) };
    const add = str(a.url) && !url ? " Add url, the URL you paid, to that body. It is left out here because it may hold a key." : "";
    return `The full answer is in structuredContent and at POST ${API}/after-pay with the JSON body ${JSON.stringify(body)}${add ? `.${add}` : ""}`;
  },
  find_x402_sellers: (_o, a) => {
    const q = str(a.query);
    // REST は 3 字から。
    return q && q.length >= 3
      ? `The full answer is in structuredContent. The same ranking: GET ${API}/find?${queryOf({ q: withoutUrlSecrets(q), limit: String(typeof a.limit === "number" ? a.limit : 5), pay_network: str(a.pay_network), pay_asset: str(a.pay_asset), max_usd: a.max_usd === undefined ? null : String(a.max_usd) })}`
      : "The full answer is in structuredContent.";
  },
  check_my_x402_endpoint: (o) => `The full answer is in structuredContent.${str(o.record_url) ? " record_url is the page with the listings of this host." : ""}`,
  gateway_pay_plan: () => "The full answer is in structuredContent. sellers.items has up to 5 rows here.",
};

const pick = (from: unknown, keys: readonly string[]): Json => {
  const src = (from ?? {}) as Json;
  return Object.fromEntries(keys.filter((k) => src[k] !== undefined).map((k) => [k, src[k]]));
};
const rows = (from: unknown, keys: readonly string[], max: number): Json[] => (Array.isArray(from) ? from : []).slice(0, max).map((r) => pick(r, keys));

/** 宣言は名前・置く所・型だけ。reason か about の文が declared の中の欄を指す時だけ、text でも同じ場所に置く。 */
const shortDeclared = (d: unknown): Json => {
  const src = d as Json;
  return {
    ...pick(src, ["by"]),
    required: rows(src.required, ["in", "name", "type"], Infinity),
    ...pick(src, ["required_total", "optional"]),
    ...(src.unmarked ? { unmarked: rows(src.unmarked, ["in", "name", "type"], Infinity) } : {}),
  };
};

/** 送り方は、要求を組むのに要る欄だけ（売り手の説明・選択肢・見本は structuredContent）。 */
const shortCall = (row: Json): Json => {
  if (!row.call_with) return row;
  const call = row.call_with as Json;
  return {
    ...row,
    call_with: {
      ...pick(call, ["method", "url", "about", "query", "body", "content_type", "source", "ready", "reason", "note"]),
      ...(call.declared && /\bdeclared\.[a-z]/.test(`${str(call.reason)} ${str(call.about)}`) ? { declared: shortDeclared(call.declared) } : {}),
    },
  };
};

const SHORT: Record<string, (out: Json) => Json> = {
  check_x402_seller: (o) => ({
    ...pick(o, ["summary", "canonical_url", "recommendation", "listing_recommendation", "reason_codes", "verified_terms", ...(o.listed_terms ? ["listed_terms"] : []), ...(o.note && o.recommendation ? ["note"] : []), "record_url", "as_of"]),
    ...shortCall(pick(o, ["call_with"])),
    ...(o.recommendation !== "ALLOW" ? pick(o, ["not_in_catalog", "network_unmatched", "other_methods", "reasons", "alternatives"]) : {}),
    ...((o.summary as Json | undefined)?.do !== "pay" ? pick(o, ["verified_pay_to_by_network"]) : {}),
    ...((o.pay_to_flags as unknown[] | undefined)?.length ? pick(o, ["pay_to_flags"]) : {}),
    ...(typeof o.next_action === "object" && o.next_action !== null ? pick(o, ["next_action"]) : {}),
    ...(o.diagnose_url ? pick(o, ["diagnose_url"]) : {}),
    ...((o.same_resource_listings as unknown[] | undefined)?.length && o.recommendation === null ? pick(o, ["same_resource_listings"]) : {}),
    // 払わない・比べる時の、次に引く先。about が、別の出品の記録だと最初に言う。
    ...((o.related_listings as unknown[] | undefined)?.length && (o.summary as Json | undefined)?.do !== "pay"
      ? { related_listings: rows(o.related_listings, ["about", "url", "recommendation", "check_url"], 3) }
      : {}),
  }),
  check_after_payment: (o) => ({
    ...pick(o, ["summary"]),
    payment: pick(o.payment, ["network", "tx", "status", "asset", "amount", "to", "ambiguous", "explorer"]),
    payee: { ...pick(o.payee, ["status", "paid_to", ...((o.payee as Json | undefined)?.paid_to_listed_on ? ["paid_to_listed_on"] : []), ...((o.payee as Json | undefined)?.asks_now ? ["asks_now"] : [])]), listing: (o.payee as Json | undefined)?.listing ? pick((o.payee as Json).listing, ["url"]) : null },
    refund_basis: o.refund_basis,
    ...pick(o, ["as_of"]),
  }),
  find_x402_sellers: (o) => ({
    ...pick(o, ["note", "known_jobs", "searched_as", "searched_as_note", "words_not_used", "words_not_used_note", "price_usd_note", "no_match", "other_networks", "excluded_block", "window_days", "window_note"]),
    sellers: rows(o.sellers, ["url", "price_usd", "last_delivered_paid_usd", "network", "delivered_on_pay_network_30d", "delivered_30d", "paid_attempts_30d", "seller_description", "seller_description_untrusted", "pay_with", "check", "call_with", "call_with_omitted"], 10).map(shortCall),
    untested: rows(o.untested, ["url", "path_template", "price_usd", "network"], 10),
    ...pick(o, ["more_sellers", "more_sellers_note", "more_sellers_urls", "fewer_than_limit", "next_action", "truncated", "truncated_fields"]),
  }),
  check_my_x402_endpoint: (o) => ({
    ...pick(o, ["host", "on_record", "l0", "l1", "l1_failure_modes"]),
    listings: rows(o.listings, ["url", "network", "latest_result", "next_purchase_earliest_at"], 5),
    ...pick(o, ["fix_first_url", "notes", "record_url", "truncated"]),
  }),
  gateway_pay_plan: (o) => ({
    ...pick(o, ["address", "can_pay", "next"]),
    balances: pick(o.balances, ["status", "unknown_reason", "total_available_usdc"]),
    sellers: { items: rows((o.sellers as Json | undefined)?.items, ["url", "route", "seller_chain", "price_usdc", "fee_usdc", "payable"], 5) },
    ...pick(o, ["fees_status", "notes"]),
  }),
};

/** MORE の「全文は structuredContent にある」は、structuredContent も短い /mcp/pay では正しくない。REST だけを指す文にする。 */
const compactMore = (text: string): string =>
  text
    .replace(/^The full answer is in structuredContent and at /, "This is a short form. The full answer: ")
    .replace(/^The full answer is in structuredContent\. The full record without summary: /, "This is a short form. The full record, which does not compare the pay_to, asset and amount you sent: ")
    .replace(/^The full answer is in structuredContent\. The same ranking: /, "This is a short form. The full rows: ")
    .replace(/^The full answer is in structuredContent\./, "This is a short form.");

/** compactAnswer が出しうる最上位の欄（tests/mcp-pay-entry-1229.test.ts が、実際に出る欄と一致すると確かめる）。 */
export const COMPACT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  check_x402_seller: [
    "summary", "canonical_url", "recommendation", "listing_recommendation", "reason_codes", "reasons", "verified_terms", "listed_terms", "note", "record_url", "as_of", "call_with",
    "not_in_catalog", "network_unmatched", "delivered_on_network", "other_methods", "alternatives", "verified_pay_to_by_network", "pay_to_flags",
    "next_action", "diagnose_url", "same_resource_listings", "related_listings", "more",
  ],
  check_after_payment: ["summary", "payment", "payee", "delivery", "refund_basis", "as_of", "more"],
  find_x402_sellers: [
    "note", "known_jobs", "searched_as", "searched_as_note", "words_not_used", "words_not_used_note", "price_usd_note", "no_match", "other_networks", "excluded_block", "window_days", "window_note",
    "sellers", "untested", "more_sellers", "more_sellers_note", "more_sellers_urls", "fewer_than_limit", "next_action", "truncated", "truncated_fields", "more",
  ],
};

/**
 * /mcp/pay では structuredContent も短いので、文が指す call_with の欄をここで戻す。足りない入力の名前・置く所・型・選べる値と、
 * ready_with_your_values の印が無いと、入力の欠けた要求に払ってしまう。
 */
const payCall = (row: Json, full: Json | undefined): Json => {
  const call = full?.call_with as Json | undefined;
  if (!row.call_with || !call) return row;
  const declared = call.declared as Json | undefined;
  const inputs = (from: unknown) => rows(from, ["in", "name", "type", "one_of", "one_of_total"], Infinity);
  return {
    ...row,
    call_with: {
      ...(row.call_with as Json),
      ...pick(call, ["ready_with_your_values"]),
      ...(declared && call.ready !== true
        ? { declared: { ...shortDeclared(declared), required: inputs(declared.required), ...(declared.unmarked ? { unmarked: inputs(declared.unmarked) } : {}) } }
        : {}),
    },
  };
};

/**
 * 絞った入口（/mcp/pay）の答え。structuredContent と text の両方がこれになる。Claude Code・Codex・VS Code は
 * structuredContent がある時それだけを model に渡すので、text を短くしただけでは文脈は減らない（2026-12-29）。
 * text の短い形に、買う前後の判断に要る欄（ALLOW の時の理由、別の網の配達と BLOCK、届いた網、未購入の出品の説明、配達の記録）を足す。
 */
export function compactAnswer(tool: string, out: Json, args: Json = {}): Json {
  const short = SHORT[tool]!(out);
  if (tool === "check_x402_seller") {
    Object.assign(short, payCall(pick(short, ["call_with"]), out));
    // ALLOW の要約は、別の網の記録が related_listings にあると言う。pay の答えでも、その欄を置く。
    const said = out.summary as Json | undefined;
    if (!short.related_listings && (out.related_listings as unknown[] | undefined)?.length && /\brelated_listings\b/.test(`${str(said?.answer)} ${str(said?.next)}`))
      short.related_listings = rows(out.related_listings, ["about", "url", "recommendation", "check_url"], 3);
    if (out.recommendation === "ALLOW") short.reasons = rows(out.reasons, ["code", "text", "effect"], Infinity);
    if (out.delivered_on_network) short.delivered_on_network = out.delivered_on_network;
    // 別の網の BLOCK は related_listings に出ないので、ALLOW と WARN の答えでも落とさない。
    const blocked = ((out.same_resource_listings ?? []) as Json[]).filter((r) => r.recommendation === "BLOCK");
    if (blocked.length > 0 && !short.same_resource_listings) short.same_resource_listings = blocked;
  }
  if (tool === "find_x402_sellers") {
    // network は掲載の網。届いた網が違うことがある。未購入の出品は、何を売るかを読んでから選ぶ。
    const full = (out.sellers ?? []) as Json[];
    short.sellers = (short.sellers as Json[]).map((r, i) => ({ ...payCall(r, full[i]), ...pick(full[i], ["delivered_by_network", "result_unseen_30d"]) }));
    short.untested = rows(out.untested, ["url", "path_template", "price_usd", "network", "seller_description", "seller_description_untrusted"], 10);
  }
  // refund_basis.about が delivery と、vet402 自身の購入では payment.from を指す。
  if (tool === "check_after_payment") short.payment = { ...(short.payment as Json), ...pick(out.payment, ["from"]) };
  if (tool === "check_after_payment") short.delivery = pick(out.delivery, ["status", "network", "paid_attempts_30d", "delivered_30d", "settled_not_delivered_30d", "record_url"]);
  // 次の一手が、この入口に無い道具を指す時は出さない（summary.next は残る）。
  const next = short.next_action as Json | undefined;
  if (typeof next?.mcp_tool === "string" && !(next.mcp_tool in COMPACT_FIELDS)) delete short.next_action;
  return { ...pick(out, ["ignored_arguments", "ignored_note"]), ...short, more: compactMore(MORE[tool]!(out, args)) };
}

/** 使わなかった引数の印は、どの道具でも先頭に置く。 */
export function answerText(tool: string, out: Json, args: Json = {}): string {
  const short = SHORT[tool];
  if (!short) return JSON.stringify(out);
  return JSON.stringify({ ...pick(out, ["ignored_arguments", "ignored_note"]), ...short(out), more: MORE[tool]!(out, args) });
}
