// /track-record の表題・説明・注記（頁・.md・JSON が同じ文を読む。DB を読むモジュールと分けた・2026-12-28）。
// 公開の英語: we・em dash・セミコロンを使わない。主語は vet402。測った数字はここに書かない（track-record.ts が DB から読む）。

export const TRACK_RECORD_PATH = "/track-record";
export const TRACK_RECORD_API_PATH = "/api/v1/track-record";

export const TRACK_RECORD_TITLE = "Does the last delivery predict the next one?";

export const TRACK_RECORD_DESCRIPTION =
  "How often an x402 purchase was delivered when vet402's previous purchase at the same URL was delivered, when it was not, and on a first purchase. Counted from vet402's own paid purchases, with each miss linked to its record.";

export const TRACK_RECORD_UNREAD =
  "vet402 could not read its purchase records just now, so no numbers are shown.";

/** 数え方と限界。頁の箇条書き・.md・JSON の limits が同じ配列を読む。 */
export const TRACK_RECORD_LIMITS: readonly string[] = [
  "These are vet402's own purchases. vet402 chose which sellers to pay and when to pay them again, so this is not a random sample of x402 sellers.",
  "A purchase counts here once vet402 has re-read its payment on chain. Purchases still waiting for that re-read, and payment attempts that did not settle, are left out.",
  "Delivered has the same definition as l1.delivered on GET /api/v1/observatory/state: the payment settled, the paid answer was a 2xx other than 202, and the body was not recorded as empty. A 202 counts when vet402 later fetched the result and found it complete.",
  "A paid answer of HTTP 4xx can come from the way vet402 formed its request, and a 202 or a missing answer means vet402 did not see the result. Neither shows here that a seller was at fault. They stay in the totals as purchases without a delivery, and the table gives each its own column.",
  "Purchases are lined up by URL, HTTP method and payment chain. The previous purchase can be older than the window. A purchase with no earlier one in that line is a first purchase.",
  "This is the record of the previous purchase. It does not grade ALLOW, WARN or BLOCK, because vet402 has not recomputed here which verdict stood at the time of each purchase.",
  "Purchases vet402 keeps hidden until a later date are left out until that date. Rows copied from the vet402-solana delivery ledger are left out, as they are in vet402's public totals.",
  "The numbers describe past purchases. The next payment can turn out differently.",
];
