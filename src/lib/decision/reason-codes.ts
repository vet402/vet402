// ============================================================
// 判定の理由コードの表（2026-09-29.3・監査 6 周目）。
//
// 売り手頁のリンク先 /docs/api#verdicts が旧スコア帯の説明で、理由コードの意味が HTML のどこにも無かった。
// この 1 本を正典にし、/docs/api の表（#reason-codes）と docs/openapi.yaml の DecisionReasonCode（enum と
// x-vet402-patterns）を tests/decision-reason-codes.test.ts が一致で固定する。rules.ts（decidePayer /
// decidePayee）が出しうる語は、同じテストが入力の組み合わせを回して、この表に全部あることを確かめる。
//
// 公開面のコピー（英語）。tests/claims-registry.test.ts の走査範囲に入れてある（断定語を使わない）。
// ============================================================

export type ReasonRole = "payer" | "payee" | "both";
/** その語が単独で出す判定。none は判定を動かさない（説明・内訳）。 */
export type ReasonEffect = "BLOCK" | "WARN" | "WARN_OR_BLOCK" | "none";
/** 売り手が自分で直せるか。n/a は売り手の問題ではない（良い知らせ・呼び手の設定）。 */
export type SellerCanFix = "yes" | "partly" | "no" | "n/a";

export type ReasonCodeDoc = {
  /** 固定の語。`pattern` のときは `<…>` を含む表示用の形。 */
  code: string;
  /** 固定の語ではなく、接頭辞・接尾辞で作られる語（l0_unverified_<cause> 等）。 */
  pattern?: RegExp;
  role: ReasonRole;
  effect: ReasonEffect;
  /** 平易な 1 文。 */
  meaning: string;
  /** 払う側にとっての意味。 */
  forPayer: string;
  sellerCanFix: SellerCanFix;
  /** 判定がもう出さない語。古い応答やログを読む呼び手が引けるよう、表と enum に残す。 */
  retired?: true;
};

export const REASON_CODES: readonly ReasonCodeDoc[] = [
  // ---------------- L0: does the URL answer with a valid 402? ----------------
  {
    code: "l0_pass",
    role: "payer",
    effect: "none",
    meaning: "vet402's latest probe got a valid 402 payment request from this URL.",
    forPayer: "The URL is up and asks for payment as listed.",
    sellerCanFix: "n/a",
  },
  {
    code: "l0_fail",
    role: "payer",
    effect: "BLOCK",
    meaning: "Two probes in a row failed vet402's 402 check.",
    forPayer: "Do not pay: two probes in a row failed vet402's 402 check.",
    sellerCanFix: "yes",
  },
  {
    code: "l0_unverified",
    role: "payer",
    effect: "WARN",
    meaning: "vet402 has not measured a valid 402 recently (not probed yet, no probe in the last 30 days, a URL with a path parameter, a probe that could not complete, or one failure so far); the l0_unverified_<cause> code next to it says why.",
    forPayer: "A WARN with degraded: true. Unverified is not a failure; l0_fail (two measured failures in a row) is the L0 BLOCK.",
    sellerCanFix: "partly",
  },
  {
    code: "l0_unverified_single_fail",
    role: "payer",
    effect: "WARN",
    meaning: "The latest probe failed once; the published rule needs two failures in a row.",
    forPayer: "Probably temporary. Hold the payment and check again later.",
    sellerCanFix: "yes",
  },
  {
    code: "l0_unverified_no_recent_probe",
    role: "payer",
    effect: "WARN",
    meaning: "vet402 has probed this listing before, but not in the last 30 days, so this answer does not rest on a recent probe.",
    forPayer: "Not measured recently, so WARN and degraded. A measurement gap, not a finding against the seller.",
    sellerCanFix: "no",
  },
  {
    code: "l0_unverified_<cause>",
    pattern: /^l0_unverified_[a-z0-9_]{1,40}$/,
    role: "payer",
    effect: "WARN",
    meaning: "Why the probe could not be measured, for example l0_unverified_tls, l0_unverified_not_probed, l0_unverified_path_template or l0_unverified_request_shape.",
    forPayer: "Not measured, so WARN and degraded. A measurement gap, not a finding against the seller.",
    sellerCanFix: "partly",
  },
  // ---------------- L1: did a paid request deliver? ----------------
  {
    code: "l1_delivered",
    role: "payer",
    effect: "none",
    meaning: "vet402 paid and got a non-empty 2xx other than 202 Accepted at least once in the 30-day window.",
    forPayer: "Delivery evidence exists. ALLOW needs it to be at most 30 days old.",
    sellerCanFix: "n/a",
  },
  {
    code: "l1_not_attempted",
    role: "payer",
    effect: "WARN",
    meaning: "vet402 shows no paid attempt against this URL now.",
    forPayer: "No purchase evidence. Hold the payment until a person decides, or pass allow_without_l1=true if your policy already accepts such sellers.",
    sellerCanFix: "no",
  },
  {
    code: "l1_stale",
    role: "payer",
    effect: "WARN",
    meaning: "vet402's last delivery is older than 30 days, or its last signed attempt is. Attempts inside the window that did not deliver can sit next to it.",
    forPayer: "Evidence is old; treat as unmeasured until the next re-buy.",
    sellerCanFix: "no",
  },
  {
    code: "l1_inconclusive",
    role: "payer",
    effect: "WARN",
    meaning: "vet402 signed paid attempts in the window, but none counts: none delivered and none is on the seller's side on /sellers.",
    forPayer: "A gap in vet402's measurement, not evidence against the seller. The l1_not_counted_* codes say why.",
    sellerCanFix: "no",
  },
  {
    code: "l1_never_delivered",
    role: "payer",
    effect: "WARN",
    meaning: "Failures on the seller's side in the window and no delivery on record at any age. A listing with an older delivery reads l1_stale instead.",
    forPayer: "Nothing reached vet402. It is a BLOCK when l1_paid_not_delivered is also there twice on the seller's side (money moved).",
    sellerCanFix: "yes",
  },
  {
    code: "l1_paid_not_delivered",
    role: "payer",
    effect: "WARN_OR_BLOCK",
    meaning: "After the last delivery in the window, a payment moved money (settled on-chain) and no delivery came back: an error or an empty body. Attempts on vet402's side and held attempts are left out, and so are a 202 Accepted whose completed result vet402 has not fetched and a paid request with no HTTP answer (vet402 stopped waiting), unless /sellers puts that attempt on the seller's side. Those are l1_paid_result_unseen.",
    forPayer: "You can lose the payment. A WARN; a BLOCK only when two or more of these are on the seller's side on /sellers (seen on two different UTC days). Not sorted ones stay a WARN.",
    sellerCanFix: "yes",
  },
  {
    code: "l1_latest_failed",
    role: "payer",
    effect: "WARN",
    meaning: "Something was delivered, in the window or earlier, but the latest counted attempt failed.",
    forPayer: "It worked before and failed last time. Do not pay until a newer delivery is on record.",
    sellerCanFix: "yes",
  },
  {
    code: "l1_empty_2xx_settlement_unknown",
    role: "payer",
    effect: "WARN",
    meaning:
      "After the last delivery in the window, a paid attempt brought no result back and it is not yet known whether it moved money: a 2xx with an empty body and no settlement linked, a receipt still awaiting on-chain verification, or a signed attempt that failed less than 90 minutes ago while vet402 links late settlements.",
    forPayer: "Not counted as a failure yet, and not an ALLOW until it is settled. If a settlement is linked and nothing was delivered, the attempt counts as l1_paid_not_delivered.",
    sellerCanFix: "yes",
  },
  {
    code: "l1_paid_result_unseen",
    role: "payer",
    effect: "WARN",
    meaning:
      "After the last delivery in the window, a payment moved money (settled on-chain) and vet402 did not see the result: the paid request answered 202 Accepted and vet402 has not fetched a completed result, or it gave no HTTP answer before vet402 stopped waiting. It does not count against the seller and is not part of l1_paid_not_delivered.",
    forPayer: "You may pay and get no result back in the answer, or have to wait longer than vet402 did. A WARN, never a BLOCK, and allow_without_l1 does not waive it.",
    sellerCanFix: "partly",
  },
  {
    code: "l1_not_counted_vet402_side",
    role: "payer",
    effect: "none",
    meaning: "Attempts left out because the record shows vet402's side of the fault (its wallet short of funds, or the declared input not sent).",
    forPayer: "These attempts say nothing about the seller.",
    sellerCanFix: "no",
  },
  {
    code: "l1_not_counted_held",
    role: "payer",
    effect: "none",
    meaning: "Attempts left out while held (held rows except seller_fixable_input), or a receipt awaiting on-chain verification.",
    forPayer: "Not counted until the hold is resolved.",
    sellerCanFix: "no",
  },
  {
    code: "l1_not_counted_no_charge",
    role: "payer",
    effect: "none",
    meaning: "Attempts left out because the seller answered without taking a payment.",
    forPayer: "No money moved; not a failed purchase.",
    sellerCanFix: "no",
  },
  {
    code: "l1_not_counted_unproven",
    role: "payer",
    effect: "none",
    meaning: "Attempts left out because vet402 cannot show the failure was not its own (shown as not sorted on /sellers).",
    forPayer: "They do not count against the seller. A 202 whose result URL vet402 fetched and found finally failed stays in this count. It counts against the seller once vet402 has seen seller-side failures on two different UTC days (since rules 2026-12-09.1). If money moved, l1_paid_not_delivered (or, for a 202 Accepted or a paid request with no HTTP answer, l1_paid_result_unseen) is also there and the answer is a WARN.",
    sellerCanFix: "no",
  },
  {
    code: "l1_not_counted_unconfirmed",
    role: "payer",
    effect: "none",
    meaning: "Attempts left out because the seller-side failure was seen on one UTC day so far; the seller's side needs two different days.",
    forPayer: "Not counted against the seller until the same failure shows up on a second day. If money moved, l1_paid_not_delivered is also there (WARN).",
    sellerCanFix: "partly",
  },
  {
    code: "l1_waived_by_operator",
    role: "payer",
    effect: "none",
    meaning: "You passed allow_without_l1=true, so missing or old L1 evidence does not hold back an ALLOW. It is left out when an L1 failure or an unsettled empty 2xx holds the answer back, since those are not waived.",
    forPayer: "Your own opt-in; failures are not waived.",
    sellerCanFix: "n/a",
  },
  // 2026-11-17 (J4): 情報のみ。verdict / score への効きは 2026-11-30 レビューまで入れない。
  {
    code: "seller_refunded_failures",
    role: "payer",
    effect: "none",
    meaning:
      "On Base, at least half of the counted seller-side failure amounts for this seller host were sent back to vet402's payer within 30 days after those failures.",
    forPayer:
      "An on-chain refund pattern on the seller's side; it does not change ALLOW, WARN, or BLOCK in this release.",
    sellerCanFix: "n/a",
  },
  // ---------------- L2: does the body match the listing? ----------------
  {
    code: "l2_conform",
    role: "payer",
    effect: "none",
    meaning: "The latest delivered body has the keys the output declaration for this URL requires.",
    forPayer: "The shape matches what the listing declares.",
    sellerCanFix: "n/a",
  },
  {
    code: "l2_conform_no_required_keys",
    role: "payer",
    effect: "none",
    meaning: "The latest delivered body matched a declaration that marks no key as required. vet402 checked that the body is a JSON object or array, not which keys it carries.",
    forPayer: "The keys in the body are unverified. This code does not change the recommendation.",
    sellerCanFix: "yes",
  },
  {
    code: "l2_conform_binary_media",
    role: "payer",
    effect: "none",
    meaning:
      "The latest delivered body matched the binary output (such as image/png) that the live 402 or the catalog declares. vet402 checked that the leading bytes match the declared media kind, not whether the file content is correct.",
    forPayer: "The bytes match the declared image or file kind. This code does not change the recommendation.",
    sellerCanFix: "n/a",
  },
  {
    code: "l2_undeclared",
    role: "payer",
    effect: "none",
    meaning: "Neither the catalog nor the purchase row of the latest delivery gives an output declaration to check against: no output schema, or one with no required keys and no example properties.",
    forPayer: "Nothing to compare; this alone does not stop an ALLOW.",
    sellerCanFix: "partly",
  },
  {
    code: "l2_not_checked",
    role: "payer",
    effect: "WARN",
    meaning: "An output declaration exists for this URL, but vet402 has not checked a delivered body against it: no delivery in the window, a body over 256 KiB or cut off, or a delivery recorded before the check covered it.",
    forPayer: "The shape of what you get is unverified; a WARN until a delivered body is checked.",
    sellerCanFix: "partly",
  },
  {
    code: "l2_mismatch",
    role: "payer",
    effect: "WARN_OR_BLOCK",
    meaning: "The latest delivered body did not match the output declaration for this URL.",
    forPayer: "A BLOCK when the evidence names the missing keys (mismatch_kind missing_keys). A WARN when l2_example_mismatch or l2_mismatch_unexplained is next to it.",
    sellerCanFix: "yes",
  },
  {
    code: "l2_example_mismatch",
    role: "payer",
    effect: "WARN",
    meaning: "Each missing key comes from the output example of the seller's 402, and neither that 402 nor the catalog marks it as required. An example shows one answer and is not a required mark.",
    forPayer: "Not a BLOCK. The delivered body differs from the example. Read the names in facts.l2.missing_keys and check that your agent can work without those keys.",
    sellerCanFix: "yes",
  },
  {
    code: "l2_mismatch_unexplained",
    role: "payer",
    effect: "WARN",
    meaning: "A mismatch with no missing key on record: the complete body was not JSON, was JSON that was not closed, or was not an object, or the content type was not JSON. A body vet402 could not read to the end is not a mismatch: since 2026-09-29 vet402 reads up to 256 KiB of a paid body and records a longer body, or one cut off after some bytes arrived, as not checked; an older row, read up to 16,000 bytes, is not counted as a mismatch when a key recorded as missing shows at the top level of the stored start of the body, when it recorded no missing key and its JSON body ran past the stored start, or when the listing declares no output schema now.",
    forPayer: "Not a BLOCK: vet402 cannot say what differed. Check the body yourself.",
    sellerCanFix: "partly",
  },
  // ---------------- other seller signals ----------------
  {
    code: "offer_drifting",
    role: "payer",
    effect: "WARN",
    meaning: "The price, asset or payTo changed three or more times within 24 hours.",
    forPayer: "Hold the payment until a person decides. Compare the 402 you get with verified_terms.",
    sellerCanFix: "yes",
  },
  {
    code: "payto_changed_unverified",
    role: "payer",
    effect: "WARN",
    meaning:
      "The payTo of this listing differs from the one vet402 saw before, in an earlier delivered purchase on that network or an earlier L0 pass probe in the last 30 days, and vet402 shows no delivered purchase to the payTo in use now on that network.",
    forPayer: "Hold the payment until a person decides. Compare the payTo in the 402 with verified_terms and verified_pay_to_by_network.",
    sellerCanFix: "yes",
  },
  {
    code: "payto_changed_declared",
    role: "payer",
    effect: "none",
    meaning:
      "The payTo of this listing differs from the one vet402 saw before, and the new payTo is a wallet with a signed payee registration in vet402. The registration is not tied to this seller, so payto_changed_unverified stays until a purchase delivers to the new payTo.",
    forPayer: "This reason does not change the recommendation. payto_changed_unverified is still shown.",
    sellerCanFix: "yes",
  },
  {
    code: "network_not_delivered",
    role: "payer",
    effect: "WARN",
    meaning: "You named a network, vet402 has no delivered purchase of this listing on it in the last 30 days, and the last delivery was on another network.",
    forPayer: "Ask a person before you pay on that network. listing_recommendation is the verdict on the record, and other_network_delivery names the other network.",
    sellerCanFix: "partly",
  },
  {
    code: "wash_dominated",
    role: "payer",
    effect: "BLOCK",
    meaning: "Most settlements to this seller are self-dealing or circular: real payments are 10% or less of at least 10 raw ones.",
    forPayer: "The payment volume does not reflect real buyers.",
    sellerCanFix: "partly",
  },
  {
    code: "dialect_mismatch",
    role: "payer",
    effect: "WARN",
    meaning: "The 402 speaks a different x402 version than the caller_dialect you sent.",
    forPayer: "Your client may not be able to pay this 402 as it is.",
    sellerCanFix: "partly",
  },
  {
    code: "data_thin",
    role: "payer",
    effect: "WARN",
    meaning: "Little data behind the answer. Reserved: the public route does not set it today.",
    forPayer: "Treat as a WARN.",
    sellerCanFix: "no",
  },
  // ---------------- both roles ----------------
  {
    code: "operator_blacklist",
    role: "both",
    effect: "BLOCK",
    meaning: "The counterparty is on your own block list (keyed calls).",
    forPayer: "Your own rule; vet402 applies it and keeps it out of facts.",
    sellerCanFix: "no",
  },
  {
    code: "pay_to_on_public_sanctions_list",
    role: "payer",
    effect: "BLOCK",
    meaning:
      "A recipient shown on this answer matches an entry on a public sanctions list (OFAC SDN digital currency addresses).",
    forPayer: "Do not pay to that recipient. pay_to_flags names the entry and source URL.",
    sellerCanFix: "no",
  },
  // ---------------- role=payee: should the seller serve this payer? ----------------
  {
    code: "sybil_high",
    role: "payee",
    effect: "BLOCK",
    meaning: "The payer shares an owner with several agents and a funder with other payers.",
    forPayer: "For the seller: likely one operator behind many identities.",
    sellerCanFix: "n/a",
  },
  {
    code: "retry_burst",
    role: "payee",
    effect: "none",
    meaning:
      "Retired in rules 2026-11-02.3 and not returned since. It read short gaps between settled payments as retries, which settled rows cannot show. The number stays in facts as short_interval_payment_rate.",
    forPayer: "For the seller: in an older response or log, read it as no signal about the payer.",
    sellerCanFix: "n/a",
    retired: true,
  },
  {
    code: "<input>_unavailable",
    pattern: /^(settlements|funder_index|erc8004)_unavailable$/,
    role: "payee",
    effect: "BLOCK",
    meaning: "An input could not be read (settlements_unavailable, funder_index_unavailable or erc8004_unavailable).",
    forPayer: "For the seller: degraded, so fail-closed. Retry later.",
    sellerCanFix: "n/a",
  },
  {
    code: "thin_history",
    role: "payee",
    effect: "WARN",
    meaning: "The payer has two or fewer settled payments in 30 days.",
    forPayer: "For the seller: little history to go on.",
    sellerCanFix: "n/a",
  },
  {
    code: "shared_funder",
    role: "payee",
    effect: "WARN",
    meaning: "The payer's wallet was funded by the same address as other payers.",
    forPayer: "For the seller: possibly related identities.",
    sellerCanFix: "n/a",
  },
  {
    code: "new_payer",
    role: "payee",
    effect: "WARN",
    meaning: "vet402 first saw this payer less than 7 days ago.",
    forPayer: "For the seller: a new counterparty.",
    sellerCanFix: "n/a",
  },
  {
    code: "erc8004_registered",
    role: "payee",
    effect: "none",
    meaning: "The payer is registered as an ERC-8004 agent.",
    forPayer: "For the seller: an on-chain identity exists.",
    sellerCanFix: "n/a",
  },
  {
    code: "history_ok",
    role: "payee",
    effect: "none",
    meaning: "None of the payee checks above fired. The funder index covers few wallets, so a payer outside it reads as no shared funder, which does not show it is independent.",
    forPayer: "For the seller: ALLOW.",
    sellerCanFix: "n/a",
  },
];

/** 固定の語（openapi の DecisionReasonCode.enum と同じ集合）。 */
export const FIXED_REASON_CODES: readonly string[] = REASON_CODES.filter((r) => !r.pattern).map((r) => r.code);

/** 語が表のどれかに当たるか（固定の語か、パターンの語）。 */
export function reasonCodeDocOf(code: string): ReasonCodeDoc | null {
  return REASON_CODES.find((r) => (r.pattern ? r.pattern.test(code) : r.code === code)) ?? null;
}

export const EFFECT_LABEL: Record<ReasonEffect, string> = {
  BLOCK: "BLOCK",
  WARN: "WARN",
  WARN_OR_BLOCK: "WARN or BLOCK",
  // "—" は記号（散文ではない）。src/lib/surface-canary/compare.ts が「判定なし」の印としてこの文字を読む。
  none: "—",
};

/**
 * A key name the seller declared, shown to a person on the record page. Only a plain identifier is shown: a "key" that
 * is a sentence, a link or markup is counted but never printed; the API carries every name as data in facts.l2.missing_keys. The reason text that agents read carries no name at all
 * (l2MismatchMissingKeysCount): a list of short plain names can still spell an instruction.
 */
const PLAIN_KEY = /^[A-Za-z0-9_$.[\]-]{1,64}$/;
const SHOWN = 5;

/** For the reason text in answers: the number of missing keys. The names stay data, in facts.l2.missing_keys. */
export function l2MismatchMissingKeysCount(missingKeys: string[] | null | undefined): string | null {
  if (!Array.isArray(missingKeys) || missingKeys.length === 0) return null;
  return `${missingKeys.length} declared ${missingKeys.length === 1 ? "key is" : "keys are"} missing`;
}

/** Parenthetical after l2_mismatch on the record page, when missing key names are on record. */
export function l2MismatchMissingKeysDetail(missingKeys: string[] | null | undefined): string | null {
  if (!Array.isArray(missingKeys) || missingKeys.length === 0) return null;
  const shown = missingKeys.filter((k) => typeof k === "string" && PLAIN_KEY.test(k)).slice(0, SHOWN);
  if (shown.length === 0) return l2MismatchMissingKeysCount(missingKeys);
  const rest = missingKeys.length - shown.length;
  return `missing: ${shown.join(", ")}${rest > 0 ? `, +${rest} more` : ""}`;
}
