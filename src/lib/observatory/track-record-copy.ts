// /track-record の表題・説明・注記（頁・.md・JSON が同じ文を読む。DB を読むモジュールと分けた・2026-12-28）。
// 公開の英語: we・em dash・セミコロンを使わない。主語は vet402。測った数字はここに書かない（track-record.ts が DB から読む）。

export const TRACK_RECORD_PATH = "/track-record";
export const TRACK_RECORD_API_PATH = "/api/v1/track-record";

/** 数がこれより少ない行・平均は、率を出さず件数だけ出す。 */
export const TRACK_RECORD_MIN_COUNT = 30;

export const TRACK_RECORD_TITLE = "When vet402 sent a payment, did the content come back?";

export const TRACK_RECORD_DESCRIPTION =
  "How often the content came back when vet402 sent an x402 payment, by the result of its previous payment at the same URL. Payments with no settled payment found on chain are counted. Counts, dates and limits.";

/** answer のすぐ後に置く（頁・.md・JSON の scope）。 */
export const TRACK_RECORD_SCOPE =
  "The share says how often content came back to vet402. It does not say whose side a failure was on, and some failures come from the way vet402 formed its request. vet402 decides which sellers to pay and when, including retests that sellers asked for, so this is not a random sample and does not show that one result causes the next. It is not a score for ALLOW, WARN or BLOCK.";

/** 結果が変わった購入の一覧のすぐ上に置く。 */
export const TRACK_RECORD_CHANGES_NOTE =
  "Each row is two payments in sequence at one URL. Both settled, one was delivered and one was not delivered. A row does not say whose side the failure was on. The linked record does, and it needs failures on two different UTC days before it names the seller's side. Payments with no settled payment found, and results vet402 could not judge, are counted in the table above and are not listed here.";

export const TRACK_RECORD_UNREAD =
  "vet402 could not read its purchase records just now, so no numbers are shown.";

/** 数え方と限界。頁の箇条書き・.md・JSON の limits が同じ配列を読む。 */
export const TRACK_RECORD_LIMITS: readonly string[] = [
  "A payment counts here once vet402 has signed it, sent it to the seller and finished checking it. Attempts that ended before vet402 sent a payment, such as a price over vet402's cap or a listing without an HTTP 402 answer, are left out.",
  "Content came back means the paid request answered with a 2xx other than 202 and the body was not recorded as empty. A 202 counts when the payment settled and vet402 later fetched the result and found it complete. When the payment also settled, this is l1.delivered on GET /api/v1/observatory/state. That endpoint does not count content whose payment vet402 could not confirm.",
  "These shares differ from l1Rates on GET /api/v1/observatory/state. They cover this window only, count content without a confirmed payment, and keep results vet402 did not see in the total.",
  "No settled payment found means vet402 sent a signed payment, got no content back, and has no settled payment on record for it. That is not proof that no money moved, because for some of these rows vet402 has not finished a direct read of the chain. The seller may have refused the payment, the settlement may have failed, or vet402 may have formed the request in a way the seller did not accept. If vet402 later finds the payment on chain, the row moves to another column.",
  "Settled and not delivered has the same definition as l1.settledNotDelivered on GET /api/v1/observatory/state: the payment settled and the answer was an HTTP 5xx, another status outside 2xx and 4xx, or an empty 2xx. A purchase the seller later refunded stays in this count.",
  "Settled and not judged means an HTTP 4xx after payment, which can come from the way vet402 formed its request, or a 202 or missing answer, where vet402 did not see the result. These payments stay in the total, so they lower the share.",
  `A share or mean over fewer than ${TRACK_RECORD_MIN_COUNT} payments, URLs or hosts is not shown. A share with any miss in it is shown as 99.9% at most.`,
  "Payments are lined up by URL, HTTP method and payment chain. The previous payment can be older than the window. A payment with no earlier one in that line is in the last row, even when vet402 had paid the same URL on another chain.",
  "One receiving address can be behind many URLs and many hosts, so a few receivers can still move the shares per URL and per host.",
  "vet402 has not recomputed here which verdict stood at the time of each payment.",
  "Purchases vet402 keeps hidden until a later date are left out until that date. Rows copied from the vet402-solana delivery ledger are left out, as they are in vet402's public totals.",
  "The numbers describe past payments. The next one can turn out differently.",
];
