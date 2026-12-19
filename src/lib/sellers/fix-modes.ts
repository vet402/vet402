// ============================================================
// 失敗の分類表（/sellers・/sellers/[host]・/sellers/fix-first の正典・2026-09-28）。
//
// 売り手が自分の行を見て「何が起きたか・何を直せばよいか・それは自分の側か vet402 の側か」が
// 分かるように、L1 の購入行を 1 つの失敗の種類（FixMode）へ決定的に振り分ける。材料は台帳に
// 既にある列だけ: status・http_status_paid・tx_hash・attempted_at・network と、delivery.ts の
// heldReasonOf（held_reason 列と同じ規則）、raw_response_meta の requestBody / status / reason、
// そのエンドポイントの宣言（method・declared_schema の本文）。
//
// どの規則にも当たらない行は unsorted（"other"）に落とす。だから種類ごとの件数の合計は、
// 必ず「届かなかった出品」の数と一致する（tests/sellers-fix-modes.test.ts が固定する）。
//
// side は「その失敗は誰の側で起きたか」（2026-09-29 敵対的監査で規則を締めた・判定の順もこの順）:
//   vet402   こちらの落ち度・こちらの制限。売り手に直すものは無い。
//            payer_unfunded（購入元の残高切れ）、body_not_sent（宣言本文を送っていなかった期間の 400/422）、
//            query_not_sent（宣言クエリを送っていなかった 400/422。Base は境目より前。他チェーンは
//            チェーンごとの上限より前で requestQuery の記録が無い行。Tempo と表に無い network は対象外）。
//            classifyRow は決済済みの行もこちらの側に置く
//            （独立レビュー 2026-09-28: 入力を送らなかったのはこちら）。その上の classifySellerRow（2026-09-29 第4巡）は
//            決済済み（settled）の行を、チェーンを問わず charged_unsent_input（両方の事実・not sorted）に分ける。
//            retest の対象
//            （買い直しの予定）とは別の判定で、頁が「eligible for a re-buy」と書くのは retest の SQL の結果がある時だけ（board.ts）。
//            本文・クエリの「宣言」は、送る規則と同じ情報源（x402_endpoints.declared_input＝`bazaar.info.input` の
//            見本値に送る規則を当てた要約）とスキーマの両方で見る（2026-09-29）。本文は 415 も入る。
//   unsorted 売り手の側に数えない行（2026-09-29）:
//            held       判定保留（delivery.ts の held_reason がある: settled_4xx / unsettled_4xx）。頁は「保留の行は
//                       売り手に不利に数えない」と書くので、seller の側にも置かない。
//            no charge  課金されていない（決済の申告＝レシートも、着金＝tx も無い）。4xx の拒否（unsettled_4xx）と、
//                       レシート無しの 2xx（delivered_no_receipt・tx なし）。宣言どおりの無料応答（「外れは無料」）を
//                       売り手の失敗と書かない。着金があれば遅延回収（recover-late.ts）が tx を貼って settle_claimed に移す。
//            other      まだ分類していない組み合わせ。
//   seller   上のどれにも当たらず、売り手の応答・出品の宣言で説明がつく。
//
// 2026-09-29 第2巡の敵対的監査（名指しされた売り手・弁護士の立場）で原則を逆にした:
// **seller の側に置くのは、vet402 に落ち度が無いことを行の記録で積極的に示せる行だけ**。
// 次の全部を満たさない行は seller に置かない（判定の順もこの順・evidenceOf が 1 か所で見る）:
//   (a) vet402 が署名した（L1）。署名していない行は not_bought（「vet402 did not pay」・L1 と呼ばない）。
//   (b) 署名した条件（amount_units・pay_to・asset）が行に記録され、Base なら USDC。署名器は exact だけに署名し、
//       宣言の価格・payTo と一致しない accept には署名しない（x402-payer.ts の selectAccept）。
//   (c) 署名時点で支払いウォレットの残高が価格以上だったと示せる（payer-balance-history.ts）。
//       足りなかったと示せれば vet402 の側（payer_short）、示せなければ not sorted（funds_unproven）。
//   (d) 宣言された入力（body・query・header・pathParams）を全部送ったことが行に記録されている。
//       送っていない・記録が無い → not sorted（input_not_sent / input_unrecorded）。400/422 で断られ、
//       送っていなかったと示せる行は従来どおり vet402 の側（body_not_sent / query_not_sent）。
//   (e) 支払い付きの要求に明示の応答（HTTP の答え・レシート）があった。答えが無かった行は、出品の
//       maxTimeoutSeconds が、その行の raw_response_meta.paidTimeoutMs（支払い付き要求で実際に張った待ち）以下で、しかも着金が無い時だけ。
//       記録が無い行（2026-10-19 より前の行すべて）は 20 秒とみなす。network では決めない。
//       それ以外（宣言の方が長い・宣言が読めない・行に tx がある）は not sorted（stopped_waiting）。行の tx は待ちの間の着金も待ちの後の着金もある。
//       待ちの終わりの時刻は行に無い（attempted_at は署名前の予約の時刻）ので、公開文は順序を言わない。
// 2026-09-29 監査 7 周目: 判定 API・/sellers・export.csv は同じ classifySellerRow の結果を読む。判定が BLOCK に数えるのは
// seller の側（確定）の「払ったのに届かない」だけで、not sorted の行はお金が動いていれば WARN に留める。
// effort は直す手間: 1 = 出品・設定の変更、2 = サーバーの変更、3 = facilitator 次第。
//
// 公開面の文言を持つので tests/claims-registry.test.ts の走査対象（publicSurfaces）に入っている。
// ============================================================
import { ACCEPTED_NOT_DONE_HTTP, heldReasonOf, isDelivered, type HeldReason } from "@/lib/observatory/delivery";
import {
  BODY_NOT_SENT_REFUSAL_HTTP,
  bodyNotSentOnOurSide,
  DECLARED_BODY_SENT_SINCE,
  declaredInputProperty,
  declaresBodyForSending,
  type NotSentRowInput,
} from "@/lib/observatory/request-body";
import {
  BASE_DECLARED_QUERY_SINCE,
  BASE_NETWORKS,
  declaresQueryForSending,
  BASE_DECLARED_QUERY_SINCE_LABEL,
  queryNotSentOnOurSide,
  queryUnsentUntilSentence,
  utcSecondsLabel,
} from "@/lib/observatory/request-query";
import { requestBodyKindOf } from "@/lib/observatory/request-body";
import { declaredInputWasSent, paidAnswerNamesInputError } from "@/lib/sellers/seller-fixable-input";
import { L1_REQUEST_TIMEOUT_MS } from "@/lib/observatory/l1-timing";
import { PAYER_FUNDS_GATE_SINCE, payerFundsAtSigning, type FundsAtSigning } from "@/lib/observatory/payer-balance-history";
import { GATEWAY_NOT_CHARGED_EXPIRED } from "@/lib/observatory/arc-gateway-words";
import {
  alignedUrlRefusalKeepsTraditionalClass,
  paidAnswerHasAmountEnglish,
  paidAnswerIndicatesVet402PaymentShapeError,
  paymentAmountRecordedUnalignedOnRow,
  paymentEnvelopeFactsIncomplete,
  paymentResourceDeclaredUnusableMismatchOnRow,
  paymentResourceEchoedMismatchOnRow,
  paymentResourceUrlAlignedOnRow,
} from "@/lib/sellers/payment-shape-classification";

/** not_bought = vet402 が署名しなかった行（L1 の結果ではない・2026-09-29）。 */
export type FixSide = "seller" | "vet402" | "unsorted" | "not_bought";
export type FixEffort = 1 | 2 | 3;

export interface FixMode {
  key: string;
  title: string;
  /** What vet402 saw, in plain words. */
  what: string;
  /** One line for the seller (or "nothing to fix" when the side is vet402). */
  fix: string;
  side: FixSide;
  effort: FixEffort;
  /** 「どちらの側か」の列の語。無ければ SIDE_LABEL[side]。 */
  sideLabel?: string;
}

/** 宣言本文を送り始めた時刻（retest と同じ値・定義は request-body.ts の 1 か所）。 */
export { DECLARED_BODY_SENT_SINCE };

/** 本文の境目（DECLARED_BODY_SENT_SINCE）の公開文用の時刻。 */
const DECLARED_BODY_SENT_SINCE_LABEL = utcSecondsLabel(DECLARED_BODY_SENT_SINCE);
/** Base で宣言クエリを送り始めた時刻（定義は request-query.ts の 1 か所）。 */
export { BASE_DECLARED_QUERY_SINCE };

const NOTHING_FOR_SELLER = "Nothing for the seller to fix.";
/** 署名しなかった行（not_bought）の「What to fix」。売り手に作り替えを求めない（2026-09-29 第2巡）。 */
const NOT_PAID = "This page does not count it as the seller's fault: vet402 did not pay, so this is not a purchase result.";
/** seller の側に置けない行（not sorted の新しい種類）の「What to fix」。 */
const NOT_COUNTED = "This page does not count it as the seller's fault.";
/**
 * 行に記録した支払い付き要求の待ち（ミリ秒）。l1-runner が張ったタイマー。
 * 無い・整数でない・1ms 未満・120 秒を超える行は 20 秒（過去の行は記録が無い）。
 * network では決めない。
 */
export function recordedPaidWaitMs(meta: Record<string, unknown> | null | undefined): number {
  const raw = meta?.paidTimeoutMs;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^[0-9]{1,7}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < 1 || n > 120_000) return L1_REQUEST_TIMEOUT_MS;
  return n;
}

/** その行の公開文に出す待ち秒。記録が無ければ 20。 */
function paidWaitSeconds(r: Pick<SellerRowFacts, "meta">): string {
  return String(recordedPaidWaitMs(r.meta) / 1000);
}
/** Base の USDC（x402-payer.ts の BASE_USDC と同じ値・tests/sellers-fix-modes.test.ts が一致を固定する）。 */
export const BASE_USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export { PAYER_FUNDS_GATE_SINCE };

/**
 * 遅延回収（recover-late.ts）が着金を探す窓（試行の何分前から何分後まで）。値は recover-late.ts と同じ
 * （tests/sellers-fix-modes.test.ts が一致を固定する）。recover-late は DB を import するので、公開頁の分類表は
 * 数字だけを持つ。
 */
export const LATE_LINK_BEFORE_MIN = 2;
export const LATE_LINK_AFTER_MIN = 30;
/**
 * 2026-09-29（監査 7 周目・会計の所見）: 遅延回収が決済を結び付けるまでの待ち（分）。バッチの直後、チェーンでは決済済みの行が
 * delivered_no_receipt / settle_failed のまま 35 分〜1 時間残る（本番の l1.settledLateLinked 474 件・毎バッチ）。
 * 署名した（auth_nonce のある）失敗の行は、試行からこの時間のうちは「お金が動いたか未確定」（pending）に置き、
 * 判定・/sellers・export のどれでも売り手の失敗に数えない。台帳の status の値は変えない（表示と数え方だけ）。
 */
export const LATE_LINK_PENDING_MINUTES = 90;

/**
 * 売り手が名指した tx の照合の期限（2026-09-29 第5巡）。照合器（settlement-verifier.ts）は、購入からこの日数たっても
 * tx がチェーンに見つからない行（tx_not_found）と、受領証の tx がハッシュの形ですらない行（settle_claimed_unverifiable）を
 * 「売り手の名指した tx が見つからない」として確定する（settle_claim_refuted・理由はこの語で始まる）。照合器も公開頁も
 * この 1 か所の値を読む（公開頁は照合器を import しない）。
 */
export const SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS = 7;
/** 「見つからない」を数える別々の UTC 日の数（照合器が確定する条件・2026-09-29 独立レビュー）。 */
export const SELLER_NAMED_TX_NOT_FOUND_MIN_DAYS = 3;
export const SELLER_NAMED_TX_NOT_FOUND = "seller_named_tx_not_found";

/** Order here is the tie-break on /sellers/fix-first after side, sellers and effort. */
const BASE_FIX_MODES: readonly FixMode[] = [
  // ---------- seller: the paid request (every row here passed (a)–(e) in the header) ----------
  {
    key: "wrong_method",
    title: "The listed method is not accepted",
    what: "vet402 signed the payment and the paid request got 405 to the method the listing declares.",
    fix: "Declare the method the route accepts (GET or POST), or accept the declared one.",
    side: "seller",
    effort: 1,
  },
  {
    key: "auth",
    title: "Asks for its own login or key",
    what: "vet402 signed the payment and the paid request got 401 or 403.",
    fix: "Let the x402 payment be enough: answer 402 to an unpaid request and the data to a paid one.",
    side: "seller",
    effort: 2,
  },
  {
    key: "server_error_paid",
    title: "Server error on the paid request",
    what: "vet402 signed the payment and the paid request got a 5xx.",
    fix: "Check the route's logs: the handler or its upstream failed on the paid request.",
    side: "seller",
    effort: 2,
  },
  // 2026-12-09.1（オーナー決定 12/09）: 決済済みの 202 で、vet402 が結果の URL を自分で追いかけ、売り手が final の失敗
  // （最上位の status が failed・cancelled で、ほかに中身が無い）と答えた行。delivery.ts asyncMetaFinalFailureSql の印（meta.asyncFinal）がある行だけ。
  // 追いかけられなかった行・途中で止まった行・盲検の行には印が付かないので、ここに来ない（accepted_not_delivered のまま）。
  {
    key: "async_result_failed",
    title: "Paid, queued, and the job then failed",
    what: "The payment settled on-chain and the paid request got 202 Accepted with a result URL. vet402 fetched that URL itself (https, same host as the listing, no payment) and the seller's final answer said the job failed or was cancelled. A 404 or 410 from the result URL is not counted.",
    fix: "Finish the job the payment was taken for, or return the result with a 200 to the paid request. Keep the result URL working until vet402 has fetched the result. Not counted: a failed status inside a result object, a failed answer that carries a result, and purchases before 2026-12-09 00:00 UTC.",
    side: "seller",
    effort: 2,
  },
  {
    key: "no_response_paid",
    title: "No answer to the paid request",
    what: `vet402 signed the payment and the paid request got 408, or no HTTP answer within the wait recorded on the row (${L1_REQUEST_TIMEOUT_MS / 1000} seconds when the row does not record one) while the listing's maxTimeoutSeconds is no longer than that wait and the row names no transfer.`,
    fix: "Make the paid route answer within a few seconds; look for slow upstream calls or cold starts.",
    side: "seller",
    effort: 2,
  },
  {
    key: "rate_limited",
    title: "Rate-limited",
    what: "vet402 signed the payment and the paid request got 429 Too Many Requests.",
    fix: "Let paid requests through the rate limiter.",
    side: "seller",
    effort: 2,
  },
  {
    key: "seller_fixable_input",
    title: "vet402 sent the input the listing declares, and the seller rejected it as invalid",
    what: "The payment settled on-chain. vet402 signed the payment, sent every input the listing's 402 declares (body, query, headers, and path as recorded on the row), and waited through the paid request. The seller answered 400 or 422 and bodyHead parses as JSON with a structured input validation error (pydantic detail[].loc, zod issues[].path, or errors[].field|path|param with in or location on body or query), with every cited location on the request input, not payment, headers, cookies or authentication. Free-text error messages do not qualify. This page counts the row on the seller's side once the listing has a seller-side failure on 2 different UTC days (any kind). The ledger export still carries held_reason settled_4xx.",
    fix: "Fix the input declaration in the 402 so vet402 can send a value your route accepts, or accept the declared input on the paid request.",
    side: "seller",
    effort: 1,
  },
  {
    key: "no_receipt",
    title: "Answered 2xx, but the payment was not confirmed",
    what: "The paid request got a 2xx and no settlement receipt, and the transaction on the row could not be confirmed as this payment.",
    fix: "Settle the payment and return the PAYMENT-RESPONSE header with the 2xx.",
    side: "seller",
    effort: 2,
  },
  {
    key: "claim_malformed",
    title: "The receipt named a transaction id that is not valid",
    what: "The receipt's transaction id is not a well-formed id for that chain.",
    fix: "Return the settlement transaction hash from your facilitator in PAYMENT-RESPONSE.",
    side: "seller",
    effort: 2,
  },
  // ---------- seller: settlement ----------
  {
    key: "payment_refused",
    title: "A signed payment got 402 again",
    what: "vet402 sent a signed payment and the server answered 402 again.",
    fix: "Check the route's verify and settle step, and return the facilitator's error as errorReason.",
    side: "seller",
    effort: 3,
  },
  {
    key: "claim_refuted",
    title: "The receipt's transaction does not show the payment",
    what: "vet402 re-read the transaction named in the receipt on-chain and did not find the expected USDC transfer to the declared payee.",
    fix: "Check which transaction your facilitator returns; it must be the transfer for this payment.",
    side: "seller",
    effort: 3,
  },
  {
    // 2026-09-29 第5巡: 売り手が名指した tx が SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS 日たってもチェーンに無い、または
    // 受領証の tx がハッシュの形ですらない行を、照合器（settlement-verifier.ts）が日付付きで確定した行。
    key: "claim_not_found",
    title: "The receipt named a transaction vet402 did not find on-chain",
    what: `The seller's receipt named a settlement transaction. vet402 looked for it on-chain on several different days for ${SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS} days after the purchase and did not find it (or the receipt's id was not a transaction id at all), and the chain shows that the payment authorization vet402 signed was never used, so it recorded the claim as not found, with the date on the row.`,
    fix: "Return the settlement transaction hash your facilitator reports in PAYMENT-RESPONSE, and check that it lands on the chain the listing names.",
    side: "seller",
    effort: 3,
  },
  // ---------- vet402 ----------
  {
    key: "payer_unfunded",
    title: "vet402's wallet was out of USDC",
    what: "Between 2026-09-13 00:00 and 2026-09-15 23:49 UTC, vet402's Base payer wallet had run out of USDC. The seller refused a payment that had nothing behind it (402 or 5xx).",
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  {
    key: "payer_short",
    title: "vet402's wallet held less USDC than the price",
    what: "When vet402 signed, its payer wallet held less USDC than the price, by the wallet's balance rebuilt from its own USDC transfers on-chain. The payment had nothing behind it, so the failure is on vet402's side.",
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  {
    key: "body_not_sent",
    title: "vet402 did not send the declared request body",
    what: `Before ${DECLARED_BODY_SENT_SINCE_LABEL}, vet402 sent an empty JSON body on paid POST requests, even when the listing declares a body. The seller refused it with 400, 415 or 422, and the payment did not settle (a payment that settled is under "Charged, then refused an input vet402 had not sent").`,
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  {
    key: "query_not_sent",
    title: "vet402 did not send the declared query",
    what: `vet402 did not send the query the listing declares. Before ${BASE_DECLARED_QUERY_SINCE_LABEL}, vet402 did not add the query parameters the seller's 402 declares to paid requests on Base, and this listing declares them (example values, or required names). The seller refused the request with 400 or 422. The same miss covers a signed paid request with no record of the query sent ${queryUnsentUntilSentence()}. A row at or after that time on its chain is not this miss.`,
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  {
    key: "vet402_limit",
    title: "vet402's own limits",
    what: "vet402 did not pay: the price was over its per-purchase ceiling, its budget for the day was used up, its operator halted spending, or the 402 named vet402's own receiving address.",
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  {
    key: "vet402_error",
    title: "vet402's own run did not finish",
    what: "vet402's request did not complete on its side (its run was cut off, or a step failed inside vet402).",
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  {
    key: "payment_envelope_shape",
    title: "vet402 sent the wrong payment envelope",
    what: "vet402 signed the payment, but the PAYMENT-SIGNATURE shape did not match what the seller's 402 declared. Examples include copying the wrong resource, omitting a required payment-identifier extension, or authorizing less than the quoted accept amount.",
    fix: NOTHING_FOR_SELLER,
    side: "vet402",
    effort: 1,
  },
  // ---------- unsorted: charged, and vet402 had not sent the declared input (2026-09-29 第4巡) ----------
  // 決済済みの 400/415/422 で、こちらが宣言の本文・クエリを送っていなかった行。以前は vet402 の側に吸収していたが、
  // 売り手が代金を取った事実も消えていた。両方の事実を書き、どちらの側にも数えない（判定 API・/sellers・export.csv は
  // 同じ分類を読む）。
  {
    key: "charged_unsent_input",
    title: "Charged, then refused an input vet402 had not sent",
    what: `The payment settled on-chain, and then the paid request got 400, 415 or 422. At the time vet402 did not send the input this listing declares: the request body before ${DECLARED_BODY_SENT_SINCE_LABEL}, the query on Base before ${BASE_DECLARED_QUERY_SINCE_LABEL}, or the query ${queryUnsentUntilSentence()}. Both facts stand: the seller took the payment, and the request lacked the declared input. This page counts the row against neither side.`,
    fix: "This page does not count it as the seller's fault. Checking the input before settling avoids taking a payment for a request you refuse.",
    side: "unsorted",
    effort: 2,
    sideLabel: "not sorted: charged, then rejected an input vet402 had not sent",
  },
  // 2026-09-29 監査 6 周目（中）: 宣言の入力に例示用のドメイン（example.com / .org / .net・*.example）がそのまま入った
  // 出品。vet402 は宣言の見本値を送るので、失敗はその見本の値のせいでありうる（入力が妥当だったと示せない）。
  // sellerCandidateClass の層（判定 API も同じ分類を読む）。
  {
    key: "example_input",
    title: "The declared input is an example domain",
    what: "The input this listing declares holds an example domain (example.com, example.org, example.net, or a name under .example), and vet402 sends the values the listing declares. A request built from a placeholder can fail for that reason alone, so vet402 cannot show its input was a valid one. This page does not count the row as the seller's fault.",
    fix: "This page does not count it as the seller's fault. If the example is meant to be sent as it is, nothing to fix; otherwise, declare an example value your endpoint accepts.",
    side: "unsorted",
    effort: 1,
    sideLabel: "not sorted: example input",
  },
  // 2026-09-29 監査 7 周目（高 1）: 決済済みで、支払い付き要求の答えが 202 Accepted（処理待ち・poll_url）か空の 2xx。
  // お金は動いたが、結果が届いたかは vet402 には分からない（後から取りに行かない）。配達に数えず、売り手の落ち度にも
  // 数えない。判定は WARN（l1_paid_not_delivered・売り手の側ではないので BLOCK にしない）。
  {
    key: "accepted_not_delivered",
    title: "Paid, and the answer held no result yet",
    what: "The payment settled on-chain, and the paid request got 202 Accepted (the work was queued, for example with a status such as processing or settlement_pending_reconciliation) or a 2xx with an empty body. Since rules 2026-12-08.2 vet402 fetches the result URL named in a 202 body (https, same host as the listing, no payment) and counts the purchase as delivered once that answer says the job is complete and, since rules 2026-12-09.1, carries something other than status words. Until then it is not counted as delivered. For a 202, it is not counted as a failed delivery either, unless that answer is a final failure (see Paid, queued, and the job then failed).",
    fix: "This page does not count it as the seller's fault. If the result can be ready at once, return it with a 200 to the paid request.",
    side: "unsorted",
    effort: 2,
    sideLabel: "not sorted: paid, no result in the answer",
  },
  // ---------- unsorted: held (not counted against the seller) ----------
  {
    key: "settled_then_rejected",
    title: "Payment settled, then the input was rejected",
    what: "The payment settled on-chain, and then the paid request got 400, 404, 415 or 422. vet402 holds this row (held_reason settled_4xx): its own request may have been the problem, so this page does not count the row as the seller's fault.",
    fix: "This page does not count it as the seller's fault. Checking the input before settling avoids taking a payment for a refused request, and declaring the input with example values that work as written lets vet402 send a valid one.",
    side: "unsorted",
    effort: 2,
    sideLabel: "not sorted (held)",
  },
  {
    key: "settled_then_refused",
    title: "Payment settled, then the request was refused",
    what: "The payment settled on-chain, and then the paid request got another 4xx (for example 401, 403, 405 or 429). vet402 holds this row (held_reason settled_4xx), so this page does not count it as the seller's fault.",
    fix: "This page does not count it as the seller's fault. If the paid request should have been served, let the x402 payment be enough for it.",
    side: "unsorted",
    effort: 2,
    sideLabel: "not sorted (held)",
  },
  // ---------- unsorted: no charge ----------
  {
    key: "refused_no_charge",
    title: "Refused, and no payment was taken",
    what: `vet402 signed the payment and the paid request got a 4xx other than 402, with no settlement receipt and no transaction on the row. No money moved, and vet402 cannot rule out that its own request was the problem (held_reason unsettled_4xx), so this page does not count the row as the seller's fault. Since ${DECLARED_BODY_SENT_SINCE_LABEL} vet402 sends the request body the seller's 402 declares (an empty JSON body when it declares none), and since ${BASE_DECLARED_QUERY_SINCE_LABEL} it adds the query parameters the seller's 402 declares on Base.`,
    fix: "This page does not count it as the seller's fault. If the request was meant to succeed, declare the input in the listing (body or query) with example values that work as written.",
    side: "unsorted",
    effort: 1,
    sideLabel: "not sorted: no charge",
  },
  {
    key: "answered_no_charge",
    title: "Answered without taking payment",
    what: `The paid request got a 2xx with no settlement receipt, and vet402 has not linked a matching transfer on-chain to it (it links a transfer that lands from ${LATE_LINK_BEFORE_MIN} minutes before to ${LATE_LINK_AFTER_MIN} minutes after the attempt, then verifies it). vet402 has not identified a charge for this call, so this page does not count the row as the seller's fault; if a matching transfer is found later, the row is re-sorted.`,
    fix: "This page does not count it as the seller's fault. If the route is meant to charge, settle the payment and return the PAYMENT-RESPONSE header with the 2xx.",
    side: "unsorted",
    effort: 2,
    sideLabel: "not sorted: no charge",
  },
  // ---------- unsorted: vet402 cannot show the failure was not its own (2026-09-29, (c)–(e) in the header) ----------
  {
    key: "funds_unproven",
    title: "vet402 cannot show its wallet held the price",
    what: `This purchase is from before vet402 checked its wallet's balance before signing (${utcSecondsLabel(PAYER_FUNDS_GATE_SINCE)}), and the balance rebuilt from the wallet's on-chain transfers does not show that it held the price at the time. This page does not count the row as the seller's fault.`,
    fix: NOT_COUNTED,
    side: "unsorted",
    effort: 1,
    sideLabel: "not sorted: vet402 unproven",
  },
  {
    key: "input_not_sent",
    title: "vet402 did not send the declared input",
    what: "The listing declares input that vet402 did not send on the paid request (a header, a path parameter, or a declared query it did not use). The answer was not a refusal of the input (400 or 422), so vet402 cannot say whether the missing input caused the failure. This page does not count the row as the seller's fault.",
    fix: NOT_COUNTED,
    side: "unsorted",
    effort: 1,
    sideLabel: "not sorted: vet402 unproven",
  },
  {
    key: "input_unrecorded",
    title: "No record of the input vet402 sent",
    what: `This purchase is from before vet402 recorded the body and the query it sent on each paid request (the query on Base since ${BASE_DECLARED_QUERY_SINCE_LABEL}), so it cannot show that it sent the input the listing declares. This page does not count the row as the seller's fault.`,
    fix: NOT_COUNTED,
    side: "unsorted",
    effort: 1,
    sideLabel: "not sorted: vet402 unproven",
  },
  {
    key: "stopped_waiting",
    title: "vet402 stopped waiting with no answer on the row",
    what: `vet402 waited the time recorded on the row for the paid answer (${L1_REQUEST_TIMEOUT_MS / 1000} seconds when the row does not record one). The listing allows longer than that wait (its maxTimeoutSeconds), or does not say how long, or the row names a transaction for the purchase. This page does not place that transaction before or after the end of the wait, and does not count the row as the seller's fault.`,
    fix: NOT_COUNTED,
    side: "unsorted",
    effort: 2,
    sideLabel: "not sorted: vet402 stopped waiting",
  },
  {
    key: "refused_changed_request",
    title: "A signed payment got 402 again, on a request that differed from the unpaid one",
    what: "vet402 took the payment terms from the 402 to its unpaid request, then sent the paid request with the body or query the listing declares, which the unpaid request did not carry. The seller answered 402 again (for example \"No matching payment requirements\"). The terms for the paid request may not be the ones vet402 paid, so this page does not count the row as the seller's fault.",
    fix: NOT_COUNTED,
    side: "unsorted",
    effort: 3,
    sideLabel: "not sorted: vet402 unproven",
  },
  // ---------- unsorted ----------
  {
    key: "other",
    title: "Not grouped yet",
    what: "A combination of status and HTTP code this page does not group yet.",
    fix: "See the recorded status and HTTP code on the seller page.",
    side: "unsorted",
    effort: 3,
  },
  // ---------- not bought: vet402 did not sign (not an L1 result, (a) in the header) ----------
  {
    key: "no_accept",
    title: "Not bought: no payment option vet402 can sign",
    what: "vet402 signs the exact scheme for USDC on Base mainnet and no other. The 402 offered none of those (for example a different scheme such as upto, another asset or another network), so vet402 did not pay. This is a limit of vet402's buyer.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "price_mismatch",
    title: "Not bought: the 402 asked more than the listing's price",
    what: "vet402 pays the price the listing declares, or a lower amount in the same asset (since 2026-12-06). The 402 asked for more, so vet402 did not sign.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "payto_mismatch",
    title: "Not bought: the 402 named another receiving address",
    what: "vet402 pays the receiving address the listing declares. The payTo in the 402 was a different address, so vet402 did not sign.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "gone",
    title: "Not bought: the listed URL answered 404 or 410",
    what: "The unpaid request got 404 or 410, so there was no 402 to pay and vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "free_200",
    title: "Not bought: answered without a 402",
    what: "The unpaid request got a 2xx instead of 402, so there was nothing to pay and vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "unpaid_auth",
    title: "Not bought: the unpaid request got 401 or 403",
    what: "The unpaid request got 401 or 403 instead of 402, so vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "unpaid_wrong_method",
    title: "Not bought: the unpaid request got 405",
    what: "The unpaid request with the method the listing declares got 405, so vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "unpaid_rate_limited",
    title: "Not bought: the unpaid request got 429",
    what: "The unpaid request got 429 Too Many Requests, so vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "down",
    title: "Not bought: server error before payment",
    what: "The unpaid request got a 5xx, so there was no 402 to pay and vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
  {
    key: "no_402",
    title: "Not bought: no 402 to the unpaid request",
    what: "The unpaid request got a status other than 402 (for example 400 or 422; the unpaid request does not carry the declared input), so vet402 did not pay.",
    fix: NOT_PAID,
    side: "not_bought",
    effort: 1,
  },
];

/**
 * 2026-09-29 第4巡（名指しされた売り手の弁護士の立場）: seller の側は 1 回の失敗では確定しない。
 * 同じ出品で (a)〜(e) を満たす失敗が**別の UTC の日に 2 回以上**あって初めて seller の側（確定）。
 * 1 回だけの行は同じ種類の「once」版（not sorted: one failure so far）に置く。何が起きたか・直し方の文は
 * 元の種類のまま見せる（売り手が自分で確かめられるように）。鍵は `${元の鍵}${ONCE_SUFFIX}`。
 */
export const ONCE_SUFFIX = "_once";
export const SELLER_CONFIRM_DAYS = 2;
export const ONCE_SIDE_LABEL = "not sorted: one failure so far";

const ONCE_MODES: readonly FixMode[] = BASE_FIX_MODES.filter((m) => m.side === "seller").map((m) => ({
  ...m,
  key: `${m.key}${ONCE_SUFFIX}`,
  fix: `This page does not count it as the seller's fault. vet402 puts a failure on the seller's side only after it sees one at this listing on two different days (UTC). If this one is real: ${m.fix}`,
  side: "unsorted" as const,
  sideLabel: ONCE_SIDE_LABEL,
}));

export const FIX_MODES: readonly FixMode[] = [...BASE_FIX_MODES, ...ONCE_MODES];

const MODE = new Map(FIX_MODES.map((m) => [m.key, m]));

export function fixMode(key: string): FixMode {
  return MODE.get(key) ?? MODE.get("other")!;
}

/** 1 行の購入の事実（台帳の列と、そのエンドポイントの今の宣言）。 */
export interface SellerRowFacts {
  endpointId: string;
  status: string;
  httpStatusPaid: number | null;
  txHash: string | null;
  /** ISO8601 UTC（`2026-09-20T12:00:01Z`）。 */
  attemptedAt: string;
  network: string | null;
  /** エンドポイントの宣言メソッド（x402_endpoints.method）。 */
  method: string | null;
  /**
   * 行の raw_response_meta のうち、共有の判定（request-body.ts / request-query.ts）が読むキーだけ
   * （requestBody の有無・requestQuery の値）。読み取り側（reader.ts）が DB で間引く。記録が無ければ null。
   */
  meta: Record<string, unknown> | null;
  /**
   * 出品の今のカタログのスキーマ（x402_endpoints.declared_schema）のうち、共有の判定が読む部分だけ
   * （properties.input.properties の body と queryParams.required）。無ければ null。
   */
  schema: unknown;
  /**
   * 出品の宣言の要約（x402_endpoints.declared_input・送る規則を掲載に当てた結果・2026-09-29）。無ければ null。
   */
  declaredInput?: unknown;
  /** raw_response_meta.status（支払い前の応答の HTTP。no_402 の行で読む）。 */
  unpaidStatus: number | null;
  /** raw_response_meta.selection（census / retest / null）。 */
  selection: string | null;
  /** x402_l1_purchases.settlement_verify_reason（照合が通らなかった理由・例 tx_not_found）。無ければ null。 */
  verifyReason: string | null;
  /** x402_l1_purchases.settlement_verified_at（照合が確定した時刻・ISO8601 UTC）。無ければ null（2026-09-29 第5巡）。 */
  verifiedAt?: string | null;
  /**
   * 2026-09-29 監査 7 周目: 支払い付き要求の本文が空でなかったか（x402_l1_purchases.payload_non_empty）。false の行は
   * 届いたと数えない（delivery.ts isDelivered）。未記録（undefined / null）は本文の条件を問わない。
   */
  payloadNonEmpty?: boolean | null;
  /**
   * 2026-09-29 監査 7 周目: tx の付いた settle_failed の支払いが確かめられたか（決済の索引にその tx が在る、または照合で
   * settlement_verified = true）。true の行だけ「お金が動いた」（moneyOf）。売り手が success:false と一緒に返しただけの
   * tx は false / null。
   */
  settlementConfirmed?: boolean | null;
  // ---- 2026-09-29 第2巡: seller の側に置く積極的な根拠（(b)〜(e)）。無い（undefined / null）は「示せない」。 ----
  /** 署名した額（x402_l1_purchases.amount_units・基本単位）。 */
  amountUnits?: string | null;
  /** 署名した受取先（x402_l1_purchases.pay_to）。 */
  payTo?: string | null;
  /** 署名した資産（x402_l1_purchases.asset）。 */
  asset?: string | null;
  /** 支払ったウォレット（x402_l1_purchases.payer）。 */
  payer?: string | null;
  /**
   * 出品が宣言する maxTimeoutSeconds（x402_endpoints.raw_accepts のうち、行の pay_to と同じ accept の最大値）。
   * カタログの今の宣言で、支払い時の 402 の値ではない（支払い付きの行は 402 の accept を保存していない）。
   */
  listingMaxTimeoutSeconds?: number | null;
  /** 出品のスキーマが要求ヘッダを名前で宣言している（properties か required が空でない）。vet402 はヘッダを送らない。 */
  declaresHeaders?: boolean | null;
  /** 出品の URL に未置換のパスパラメータがある（path-template.ts と同じ判定）。 */
  pathTemplate?: boolean | null;
  /** 署名する前に止まった行（phase select）で記録した 402 の accept（先頭 4 件・要点だけ）。 */
  challenge?: readonly ChallengeAcceptSummary[] | null;
  /** 署名する前に止まった行で記録した、出品の宣言額・受取先（raw_response_meta.declaredAmount / declaredPayTo）。 */
  declaredAmount?: string | null;
  declaredPayTo?: string | null;
  // ---- 2026-09-29 第4巡: 行ごとの証拠（記録済みのものだけ・秘密や個人情報を含まない要点）。 ----
  /** vet402 が署名した EIP-3009 の nonce（x402_l1_purchases.auth_nonce・使い捨ての乱数）。 */
  authNonce?: string | null;
  /** 支払い付き要求への応答の Content-Type（raw_response_meta.contentType・短く切る）。 */
  paidContentType?: string | null;
  /** 支払い付き要求への応答に PAYMENT-RESPONSE（決済の申告）が付いていたか（raw_settlement の有無）。 */
  receiptPresent?: boolean | null;
  /** その申告の success（true / false）。 */
  receiptSuccess?: boolean | null;
  /** その申告の errorReason（facilitator の短い理由コード。短く切る）。 */
  receiptErrorReason?: string | null;
  /**
   * 2026-09-29 監査 6 周目: 出品の宣言の入力（カタログのスキーマの input・raw_accepts の input・URL）に、値の全体が
   * 例示用のドメイン（EXAMPLE_DOMAIN_PATTERN）の文字列がある。reader.ts が DB で同じ式を当てる。無い・読めないは null。
   */
  exampleInput?: boolean | null;
}

/**
 * 例示用のドメイン（RFC 2606 / 6761: example.com・example.org・example.net と .example の下の名前）を、値の全体として持つ文字列。
 * URL（パス・クエリ付き）・ホスト名・メールアドレスの形。説明文の中の言及（"for example https://example.com"）は当てない
 * （値の全体に当てるので）。JS の RegExp と Postgres の `~*`（ARE）で同じ文字列を使う（reader.ts・tests が固定する）。
 */
export const EXAMPLE_DOMAIN_PATTERN =
  "^\\s*(?:(?:https?://)?(?:[a-z0-9-]+[.])*example[.](?:com|org|net)(?::[0-9]+)?(?:[/?#]\\S*)?|[^\\s@]+@(?:[a-z0-9-]+[.])*example[.](?:com|org|net)|(?:https?://)?(?:[a-z0-9-]+[.])+example(?::[0-9]+)?(?:[/?#]\\S*)?)\\s*$";

const EXAMPLE_DOMAIN_RE = new RegExp(EXAMPLE_DOMAIN_PATTERN, "i");

/** 値の全体が例示用のドメイン（URL・ホスト・メール）か。 */
export function isExampleDomainValue(v: unknown): boolean {
  return typeof v === "string" && v.length <= 2048 && EXAMPLE_DOMAIN_RE.test(v);
}

/** 402 の accept の要点（表示用・売り手の書いた文字列は短く切って持つ）。 */
export interface ChallengeAcceptSummary {
  scheme: string | null;
  network: string | null;
  amount: string | null;
  asset: string | null;
  payTo: string | null;
  maxTimeoutSeconds: number | null;
}

/**
 * pending = 照合待ち（settle_claimed）。売り手はレシートを返したが、vet402 がまだチェーンで読み直していない。
 * 成功とも失敗とも決まっていないので、失敗（seller / vet402 / unsorted）にも delivered にも数えない。
 * not_bought = vet402 が署名しなかった（L1 の結果ではない）。
 */
export type Bucket = "delivered" | "pending" | "seller" | "vet402" | "unsorted" | "not_bought";

export interface RowClass {
  bucket: Bucket;
  /** 届いた行は null。 */
  mode: FixMode | null;
  /** delivery.ts の held_reason（export.csv の held_reason 列と同じ）。 */
  held: HeldReason | null;
}

const VET402_LIMIT_STATUSES = new Set(["over_cap", "budget_denied", "halted", "payto_operator_self"]);
const VET402_ERROR_STATUSES = new Set(["request_error", "in_flight"]);
/** export.csv が載せない status（vet402 の側の状態）。route.ts の WHERE と同じ集合。 */
export const NOT_IN_EXPORT_STATUSES: ReadonlySet<string> = new Set(["budget_denied", "halted", "request_error", "in_flight"]);

function inRange(code: number | null, lo: number, hi: number): code is number {
  return typeof code === "number" && code >= lo && code <= hi;
}

/** 共有の判定（request-body.ts / request-query.ts）へ渡す形。 */
export function notSentInput(r: SellerRowFacts): NotSentRowInput {
  return {
    status: r.status,
    txHash: r.txHash === "" ? null : r.txHash,
    httpStatusPaid: r.httpStatusPaid,
    attemptedAt: r.attemptedAt,
    rawResponseMeta: r.meta,
    network: r.network,
    method: r.method,
    declaredSchema: r.schema,
    declaredInput: r.declaredInput ?? null,
  };
}

/**
 * 決済済みの 400/422 を、共有の判定（決済されなかった行だけを見る retest の条件）に掛けるための見方。
 * /sellers の方針（2026-09-28 独立レビュー）: こちらが宣言の本文・クエリを送っていなかった行は、決済されていても
 * vet402 の側。決済の有無以外（時刻・400/422・POST・記録・宣言）は共有の判定そのものを使う。
 */
function asIfUnsettled(r: SellerRowFacts): NotSentRowInput {
  const input = notSentInput(r);
  const refusal = typeof r.httpStatusPaid === "number" && (BODY_NOT_SENT_REFUSAL_HTTP as readonly number[]).includes(r.httpStatusPaid);
  return r.status === "settled" && refusal ? { ...input, status: "settle_failed", txHash: null } : input;
}

/** 宣言本文を送る前の POST の 400/415/422（共有の bodyNotSentOnOurSide・決済済みの行を含む）。 */
export function isBodyNotSent(r: SellerRowFacts): boolean {
  return bodyNotSentOnOurSide(asIfUnsettled(r));
}

/** 宣言クエリを送っていなかった 400/422（共有の queryNotSentOnOurSide・決済済みの行を含む）。 */
export function isQueryNotSent(r: SellerRowFacts): boolean {
  return queryNotSentOnOurSide(asIfUnsettled(r));
}

/**
 * 課金なしの 2xx: レシート無しの 2xx（delivered_no_receipt、または 2xx の settle_failed）で、行に tx も無い。
 * 着金があれば遅延回収が tx を貼って settle_claimed に移すので、この形のまま残る行は「決済の申告も着金も無い」。
 */
export function isAnsweredWithoutCharge(r: Pick<SellerRowFacts, "status" | "txHash" | "httpStatusPaid">): boolean {
  if (!(r.txHash === null || r.txHash === "")) return false;
  if (r.status === "delivered_no_receipt") return true;
  return r.status === "settle_failed" && inRange(r.httpStatusPaid, 200, 299);
}

/** 支払い前の応答（no_402）の HTTP から。 */
function unpaidMode(code: number | null): string {
  if (inRange(code, 200, 299)) return "free_200";
  if (code === 404 || code === 410) return "gone";
  if (code === 401 || code === 403) return "unpaid_auth";
  if (code === 405) return "unpaid_wrong_method";
  if (code === 429) return "unpaid_rate_limited";
  if (inRange(code, 500, 599)) return "down";
  return "no_402";
}

// ------------------------------------------------------------
// seller の側に置く積極的な根拠（2026-09-29 第2巡・ヘッダの (a)〜(e)）。
// ------------------------------------------------------------

/** vet402 が署名した（spent が立つ）status。seller-facts.ts の SIGNED_STATUSES と同じ集合（テストが一致を固定する）。 */
export const SIGNED_ROW_STATUSES: ReadonlySet<string> = new Set([
  "settled",
  "settle_claimed",
  "settle_claim_refuted",
  "settle_claimed_unverifiable",
  "delivered_no_receipt",
  "settle_failed",
]);

/** 署名する前に止まった行で、売り手の壁が理由のもの（(a) を満たさない＝not_bought）。 */
const NOT_PAID_STATUSES: ReadonlySet<string> = new Set(["no_402", "no_eligible_accept", "price_mismatch", "payto_mismatch"]);

export type InputEvidence = "sent" | "not_sent" | "unrecorded";
export type WaitEvidence = "answered" | "waited_enough" | "cut_short";

export interface SellerSideEvidence {
  /** (a) 署名した。 */
  signed: boolean;
  /** (b) 署名した条件が行に記録され、Base なら USDC。 */
  terms: boolean;
  /** (c) 署名時点の残高。 */
  funds: FundsAtSigning;
  /** (d) 宣言された入力を送ったか。 */
  inputs: InputEvidence;
  /** (d) の内訳（注記に使う）。 */
  inputGaps: readonly string[];
  /** (e) 明示の応答があったか・待ち時間が宣言以上だったか。 */
  wait: WaitEvidence;
}

const isBaseNetwork = (n: string | null | undefined) => (BASE_NETWORKS as readonly string[]).includes(n ?? "");

function termsRecorded(r: SellerRowFacts): boolean {
  const amount = r.amountUnits ?? "";
  if (!/^[0-9]+$/.test(amount) || !r.payTo || !r.asset) return false;
  if (isBaseNetwork(r.network)) return r.asset.toLowerCase() === BASE_USDC_ADDRESS.toLowerCase();
  return true;
}

/**
 * (d) 入力: 本文は requestBody の記録（declared / empty / none）、クエリは requestQuery の記録（declared / empty）。
 * 記録が無ければ unrecorded。refused（宣言はあったが使わなかった）・宣言したヘッダ・未置換のパスは not_sent。
 */
export function inputEvidenceOf(r: SellerRowFacts): { inputs: InputEvidence; gaps: string[] } {
  const gaps: string[] = [];
  let unrecorded = false;
  const body = requestBodyKindOf(r.meta);
  if (body === null) unrecorded = true;
  // 2026-11-22: operator_example は vet402 が自分で選んだ例の本文で、売り手が宣言した入力ではない。「宣言どおりの入力を
  // 送った」とは言えないので sent に数えない（売り手の側に置く根拠にしない）。
  else if (body === "operator_example" || body === "pay_skills_example") unrecorded = true;
  // 2026-09-29 独立レビュー（BLOCK）: 本文を宣言している出品へ `{}`（empty）を送った行も「送っていない」。
  // 宣言の見本が無く空の本文で済ませたのは vet402 の側の不足で、売り手の失敗の根拠にならない。
  else if ((body === "none" || body === "empty") && declaresBodyForSending({ declaredSchema: r.schema, declaredInput: r.declaredInput ?? null })) gaps.push("body");
  const q = r.meta?.requestQuery;
  if (q === "refused") gaps.push("query");
  else if (q === "empty" && declaresQueryForSending({ declaredSchema: r.schema, declaredInput: r.declaredInput ?? null })) gaps.push("query");
  else if (q !== "declared" && q !== "empty") unrecorded = true;
  if (r.declaresHeaders === true) gaps.push("headers");
  else if (r.declaresHeaders !== false) unrecorded = true;
  if (r.pathTemplate === true) gaps.push("path parameters");
  else if (r.pathTemplate !== false) unrecorded = true;
  if (gaps.length > 0) return { inputs: "not_sent", gaps };
  return { inputs: unrecorded ? "unrecorded" : "sent", gaps };
}

/**
 * (e) 支払い付きの要求への明示の応答。HTTP の答え（408 を含む）かレシート（claim の行）があれば answered。
 * 答えが無い行は、着金が無く、出品の maxTimeoutSeconds が待ち時間以下の時だけ waited_enough。
 */
export function waitEvidenceOf(r: SellerRowFacts): WaitEvidence {
  if (r.httpStatusPaid !== null) return "answered";
  if (r.status === "settle_claim_refuted" || r.status === "settle_claimed_unverifiable") return "answered";
  if (r.txHash !== null && r.txHash !== "") return "cut_short";
  const declared = r.listingMaxTimeoutSeconds;
  if (typeof declared === "number" && Number.isFinite(declared) && declared * 1000 <= recordedPaidWaitMs(r.meta)) return "waited_enough";
  return "cut_short";
}

/** 支払い付きの要求が、無払いの要求に無かった入力（宣言の本文・クエリ）を運んだ。 */
export function changedPaidRequest(r: SellerRowFacts): boolean {
  return requestBodyKindOf(r.meta) === "declared" || r.meta?.requestQuery === "declared";
}

export function evidenceOf(r: SellerRowFacts): SellerSideEvidence {
  const signed = SIGNED_ROW_STATUSES.has(r.status);
  const { inputs, gaps } = inputEvidenceOf(r);
  return {
    signed,
    terms: signed && termsRecorded(r),
    funds: signed
      ? payerFundsAtSigning({ network: r.network, payer: r.payer ?? null, attemptedAt: r.attemptedAt, amountUnits: r.amountUnits ?? null })
      : "unknown",
    inputs,
    inputGaps: gaps,
    wait: waitEvidenceOf(r),
  };
}

/**
 * 2026-12-09.1: 決済済みの 202 で、vet402 が追いかけて final の failed と確かめた印があるか
 * （delivery.ts asyncMetaFinalFailureSql が読み手の SQL で付ける meta.asyncFinal。盲検・発効前・final でない行には付かない）。
 */
export function isAsyncFinalFailure(r: Pick<SellerRowFacts, "status" | "httpStatusPaid" | "meta">): boolean {
  if (r.status !== "settled" || r.httpStatusPaid !== ACCEPTED_NOT_DONE_HTTP) return false;
  const v = r.meta?.asyncFinal;
  // 2026-12-09 監査 4・5 回目: 数えるのは failed だけ（SQL の印も failed しか付けない）。
  if (v !== "failed") return false;
  // 2 回確定の日は final を確かめた時刻（asyncFinalAt）で数える。時刻の無い・読めない印は数えない（日を決められない）。
  return asyncFinalAtOf(r.meta) !== null;
}

/** 印の時刻（meta.asyncFinalAt・vet402 が final を確かめた fetchedAt）。ISO8601 UTC で読めなければ null。 */
export function asyncFinalAtOf(meta: Record<string, unknown> | null | undefined): string | null {
  const t = meta?.asyncFinalAt;
  if (typeof t !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(t)) return null;
  return Number.isFinite(Date.parse(t)) ? t : null;
}

/**
 * 売り手の側の失敗を数える UTC の日（2 回確定の材料）。ふつうは買った日（attemptedAt）。2026-12-09.1 の async_result_failed
 * （と once）は、vet402 が final を確かめた日（asyncFinalAt）で数える。買った日で数えると、遅れて取りに行った行が
 * 買った日ごとにばらけ、1 回の取りに行きで 2 日ぶんになりうる。
 */
export function sellerFailureDayOf(r: SellerRowFacts, modeKey: string | null | undefined): string {
  if (modeKey === "async_result_failed" || modeKey === `async_result_failed${ONCE_SUFFIX}`) {
    const at = asyncFinalAtOf(r.meta);
    if (at !== null) return utcDayOf(at);
  }
  return utcDayOf(r.attemptedAt);
}

/** 有料の要求（署名した後）の HTTP から。 */
function paidMode(code: number | null, settled: boolean): string {
  if (code === null) return "no_response_paid";
  if (inRange(code, 200, 299)) return "no_receipt";
  if (code === 402) return "payment_refused";
  if (code === 400 || code === 404 || code === 415 || code === 422) return settled ? "settled_then_rejected" : "other";
  if (code === 401 || code === 403) return "auth";
  if (code === 405) return "wrong_method";
  if (code === 408) return "no_response_paid";
  if (code === 429) return "rate_limited";
  if (inRange(code, 500, 599)) return "server_error_paid";
  return "other";
}

const REJECTED_INPUT_HTTP = new Set([400, 404, 415, 422]);
const ALIGNED_URL_UNSORTED_HTTP = new Set([400, 402, 422]);

/** 入金済み: settle 成立、または行に tx がある。 */
function paymentDepositedOnRow(r: Pick<SellerRowFacts, "status" | "txHash">): boolean {
  if (r.status === "settled") return true;
  return r.txHash !== null && r.txHash !== "";
}

/** held_reason settled_4xx のうち、売り手側に置く前の証拠 (a)〜(e) と 400/422・入力検証の応答を全部満たす行（S1-1・Base のみ）。 */
function isSettledSellerFixableInput(r: SellerRowFacts, ev: SellerSideEvidence): boolean {
  if (r.network !== "eip155:8453") return false;
  const code = r.httpStatusPaid;
  if (code !== 400 && code !== 422) return false;
  if (!ev.signed || !ev.terms || ev.funds !== "funded" || ev.inputs !== "sent" || ev.wait === "cut_short") return false;
  if (!declaredInputWasSent(r)) return false;
  return paidAnswerNamesInputError(r.meta);
}

/**
 * 判定の順（2026-09-29）: vet402 の側 → 判定保留（held）→ 課金なし → 売り手の側。
 * 保留と課金なしは seller の側に置かない（件数にも入れない）。
 */
function modeKeyOf(r: SellerRowFacts, held: HeldReason | null): string {
  const ev = evidenceOf(r);
  // vet402 の側（落ち度・制限を示せる）
  if (held === "payer_unfunded") return "payer_unfunded";
  if (ev.signed && ev.funds === "short") return "payer_short";
  if (isBodyNotSent(r)) return "body_not_sent";
  if (isQueryNotSent(r)) return "query_not_sent";
  if (VET402_LIMIT_STATUSES.has(r.status)) return "vet402_limit";
  if (VET402_ERROR_STATUSES.has(r.status)) return "vet402_error";
  // Attribution table (first match wins). Deposited rows and HTTP 200 stay traditional.
  if (ev.signed && !paymentDepositedOnRow(r) && r.httpStatusPaid !== 200) {
    const keepTraditionalEnvelopeClass = alignedUrlRefusalKeepsTraditionalClass(r.meta);
    if (!keepTraditionalEnvelopeClass) {
      if (
        !(r.httpStatusPaid !== null && r.httpStatusPaid >= 500) &&
        paymentAmountRecordedUnalignedOnRow(r.meta) &&
        paidAnswerHasAmountEnglish(r.meta)
      ) {
        return "payment_envelope_shape";
      }
      if (
        !(r.httpStatusPaid !== null && r.httpStatusPaid >= 500) &&
        paymentEnvelopeFactsIncomplete(r.meta)
      ) {
        return "payment_envelope_shape";
      }
      // 記録済みの paymentShape で、宣言として読めない resource や未 echo の mismatch は売り手側にしない。
      if (
        !(r.httpStatusPaid !== null && r.httpStatusPaid >= 500) &&
        r.meta !== null &&
        typeof r.meta === "object" &&
        r.meta.paymentShape !== undefined &&
        r.meta.paymentShape !== null &&
        paidAnswerIndicatesVet402PaymentShapeError(r.meta)
      ) {
        return "payment_envelope_shape";
      }
      if (
        !(r.httpStatusPaid !== null && r.httpStatusPaid >= 500) &&
        paymentResourceDeclaredUnusableMismatchOnRow(r.meta)
      ) {
        return "other";
      }
      // URL を揃えた未入金の 400/402/422 で、原因を本文から決められないものは unsorted（other）にする。
      // keepTraditional 以外は本文を見ずにここへ落とす。
      if (
        paymentResourceUrlAlignedOnRow(r.meta) &&
        ALIGNED_URL_UNSORTED_HTTP.has(r.httpStatusPaid ?? -1)
      ) {
        return "other";
      }
    }
  }
  // 判定保留・課金なし（S1-1: settled_4xx だけ、証拠 (a)〜(e) を満たす入力検証 400/422 が seller 側）
  if (held === "settled_4xx") {
    if (isSettledSellerFixableInput(r, ev)) return "seller_fixable_input";
    return REJECTED_INPUT_HTTP.has(r.httpStatusPaid ?? -1) ? "settled_then_rejected" : "settled_then_refused";
  }
  if (held === "unsettled_4xx") return "refused_no_charge";
  if (isAnsweredWithoutCharge(r)) return "answered_no_charge";
  // 決済済みの 2xx で届いた形でない（202 Accepted・空の本文）: お金は動いたが結果は届いていない（2026-09-29 監査 7 周目）。
  // 2026-12-09.1: そのうち 202 で、vet402 が追いかけて final の failed と確かめた行（meta.asyncFinal）は、vet402 に落ち度が
  // 無いと示せるとき（署名・条件の記録・資金・宣言の入力を送った）だけ売り手の側の候補。示せなければ今までどおり not sorted。
  if (r.status === "settled" && inRange(r.httpStatusPaid, 200, 299)) {
    if (isAsyncFinalFailure(r) && ev.signed && ev.terms && ev.funds === "funded" && ev.inputs === "sent") return "async_result_failed";
    return "accepted_not_delivered";
  }
  // (a) 署名していない
  if (NOT_PAID_STATUSES.has(r.status)) {
    if (r.status === "no_402") return unpaidMode(r.unpaidStatus);
    if (r.status === "no_eligible_accept") return "no_accept";
    return r.status;
  }
  if (!ev.signed) return "other";
  // (b)〜(e): vet402 に落ち度が無いと示せない行は not sorted
  if (!ev.terms) return "other";
  if (ev.funds !== "funded") return "funds_unproven";
  if (ev.inputs === "not_sent") return "input_not_sent";
  if (ev.inputs === "unrecorded") return "input_unrecorded";
  if (ev.wait === "cut_short") return "stopped_waiting";
  // 署名済みの支払いへの 402: 無払いの要求と支払い付きの要求が同じ形（宣言の本文・クエリを足していない）の時だけ
  // 売り手の側。足していれば、払った条件が支払い付きの要求の条件と同じだと示せない（2026-09-29 第2巡の実データ:
  // "No matching payment requirements"）。
  if (r.status === "settle_failed" && r.httpStatusPaid === 402 && changedPaidRequest(r)) return "refused_changed_request";
  switch (r.status) {
    case "no_402":
      return unpaidMode(r.unpaidStatus);
    case "no_eligible_accept":
      return "no_accept";
    case "price_mismatch":
      return "price_mismatch";
    case "payto_mismatch":
      return "payto_mismatch";
    case "settle_claim_refuted":
      return (r.verifyReason ?? "").startsWith(SELLER_NAMED_TX_NOT_FOUND) ? "claim_not_found" : "claim_refuted";
    case "settle_claimed_unverifiable":
      return "claim_malformed";
    case "delivered_no_receipt":
      return "no_receipt";
    case "settled":
    case "settle_failed":
      return paidMode(r.httpStatusPaid, r.status === "settled");
    default:
      return "other";
  }
}

/**
 * 行ごとの注記: 宣言本文を送る前の有料 POST が入力で断られ、出品が本文を宣言していない（＝vet402 の側に
 * 置かない）行に、こちらが `{}` を送っていた事実を並べる。本文を宣言している出品の行は body_not_sent
 * （vet402 の側）に入るので、ここには来ない。
 */
const UNPROVEN_MODES: ReadonlySet<string> = new Set(["funds_unproven", "input_not_sent", "input_unrecorded", "stopped_waiting"]);

/** not sorted（vet402 unproven）の行で、示せなかった条件を全部並べる（判定は最初の 1 つで決まる）。 */
function unprovenNote(r: SellerRowFacts): string | null {
  const ev = evidenceOf(r);
  const parts: string[] = [];
  if (ev.funds !== "funded") parts.push("vet402 cannot show its wallet held the price at signing");
  if (ev.inputs === "not_sent") parts.push(`vet402 did not send the declared ${ev.inputGaps.join(", ")}`);
  if (ev.inputs === "unrecorded")
    parts.push(
      requestBodyKindOf(r.meta) === "operator_example"
        ? "vet402 sent its own example body, not one the seller declared"
        : "vet402 has no record of the input it sent",
    );
  if (ev.wait === "cut_short") {
    const named = r.txHash !== null && r.txHash !== "";
    const mts = typeof r.listingMaxTimeoutSeconds === "number" ? `the listing's maxTimeoutSeconds is ${r.listingMaxTimeoutSeconds}` : "the listing states no maxTimeoutSeconds vet402 could match";
    parts.push(
      !named
        ? `vet402 stopped waiting after ${paidWaitSeconds(r)} seconds (${mts})`
        : moneyOf(r) === "moved"
          ? `vet402 stopped waiting after ${paidWaitSeconds(r)} seconds with no HTTP answer, and a transfer for this purchase is confirmed on-chain`
          : `vet402 stopped waiting after ${paidWaitSeconds(r)} seconds with no HTTP answer, and the row names a transaction vet402 has not confirmed on-chain`,
    );
  }
  return parts.length ? `Not shown for this row: ${parts.join("; ")}.` : null;
}

export function rowNote(r: SellerRowFacts, modeKey: string | null): string | null {
  // 2026-09-29 第5巡: 売り手の名指した tx が見つからないと確定した行は、どの種類に振り分けられても（(b)〜(e) を示せず
  // not sorted になった行でも）その事実と日付を添える。
  const notFound = (r.verifyReason ?? "").startsWith(SELLER_NAMED_TX_NOT_FOUND) ? notFoundNote(r) : null;
  const join = (...xs: (string | null)[]) => {
    const notes = xs.filter((x): x is string => x !== null);
    return notes.length ? notes.join(" ") : null;
  };
  if (modeKey !== null && UNPROVEN_MODES.has(modeKey)) return join(unprovenNote(r), notFound);
  if (modeKey !== "settled_then_rejected" && modeKey !== "refused_no_charge") return join(notFound);
  return join(bodyNote(r), optionalQueryNote(r), notFound);
}

/** 売り手の名指した tx が見つからないと確定した日と、照合器の理由（2026-09-29 第5巡）。 */
function notFoundNote(r: SellerRowFacts): string | null {
  const day = typeof r.verifiedAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.verifiedAt) ? r.verifiedAt.slice(0, 10) : null;
  // 理由の先頭の語（SELLER_NAMED_TX_NOT_FOUND）は文の側で言うので外し、残り（何が・いつまで）を切らずに出す。
  const reason = safeCode((r.verifyReason ?? "").replace(new RegExp(`^${SELLER_NAMED_TX_NOT_FOUND}:\\s*`), ""), 320);
  if (!day && !reason) return null;
  return `Recorded as "seller-named tx not found"${day ? ` on ${day} (UTC)` : ""}${reason ? `: ${reason}` : ""}.`;
}

/** 本文: 境目より前の POST・本文の記録なし・出品が本文を宣言していない（宣言していれば body_not_sent に入る）。 */
function bodyNote(r: SellerRowFacts): string | null {
  if ((r.method ?? "").toUpperCase() !== "POST" || (r.meta !== null && "requestBody" in r.meta)) return null;
  if (declaresBodyForSending({ declaredSchema: r.schema, declaredInput: r.declaredInput ?? null })) return null;
  if (!(Date.parse(r.attemptedAt) < Date.parse(DECLARED_BODY_SENT_SINCE))) return null;
  return `This purchase is from before ${DECLARED_BODY_SENT_SINCE_LABEL}, when vet402 sent an empty JSON body on paid POST requests; this listing declares no body.`;
}

/**
 * クエリ: Base・境目より前・クエリを送った記録なし（無いか empty）・出品が queryParams を宣言しているが必須が無い
 * （必須があれば query_not_sent に入る）。側は seller のまま、こちらがクエリを足していなかった事実を並べる。
 */
function optionalQueryNote(r: SellerRowFacts): string | null {
  if (!(BASE_NETWORKS as readonly string[]).includes(r.network ?? "")) return null;
  if (!(Date.parse(r.attemptedAt) < Date.parse(BASE_DECLARED_QUERY_SINCE))) return null;
  const kind = r.meta?.requestQuery;
  if (!(kind === undefined || kind === null || kind === "empty")) return null;
  const qp = declaredInputProperty(r.schema, "queryParams");
  if (typeof qp !== "object" || qp === null || Array.isArray(qp)) return null;
  if (declaresQueryForSending({ declaredSchema: r.schema, declaredInput: r.declaredInput ?? null })) return null;
  return `Before ${BASE_DECLARED_QUERY_SINCE_LABEL}, vet402 did not add query parameters to paid requests on Base; this listing declares optional ones.`;
}

/** 1 行を分類する（届いた行は mode が null）。決定的・DB 無し。 */
export function classifyRow(r: SellerRowFacts): RowClass {
  if (r.status === GATEWAY_NOT_CHARGED_EXPIRED || r.verifyReason === GATEWAY_NOT_CHARGED_EXPIRED) {
    return { bucket: "unsorted", mode: fixMode("other"), held: null };
  }
  const held = heldReasonOf({
    status: r.status,
    httpStatusPaid: r.httpStatusPaid,
    txHash: r.txHash === "" ? null : r.txHash,
    attemptedAt: r.attemptedAt,
    network: r.network,
  });
  // 2026-12-08: 202 の結果を後で支払いなしの GET で取り、届いたと確かめた行（meta.asyncDelivered・reader.ts META_MIN）も届いた。
  const asyncResultDelivered = r.meta?.asyncDelivered === true;
  if (isDelivered({ status: r.status, httpStatusPaid: r.httpStatusPaid, payloadNonEmpty: r.payloadNonEmpty, asyncResultDelivered }))
    return { bucket: "delivered", mode: null, held };
  if (r.status === "settle_claimed") return { bucket: "pending", mode: null, held };
  const mode = fixMode(modeKeyOf(r, held));
  return { bucket: mode.side, mode, held };
}

// ------------------------------------------------------------
// 1 回の購入の分類（2026-09-29 監査 7 周目で「1 つだけ」にした）。
//
// classifySellerRow が、L1 の 1 行を次の 3 つに分ける唯一の関数。判定（src/lib/decision/seller-facts.ts）・
// /sellers と記録頁（board.ts）・/api/v1/sellers/export.csv（export.ts）・MCP の説明は、この結果を読むだけで、
// 自分で「誰の側か」「お金が動いたか」「届いたか」を決めない（tests/decision-sellers-agreement.test.ts が固定）。
//   delivered  届いた（delivery.ts isDelivered: settled・2xx（202 を除く）・本文が空でない）
//   money      お金が動いたか: moved（settled、または照合で確かめた tx の付いた settle_failed）・
//              not_moved（署名していない・売り手の名指した tx が無いと確定した）・unknown（それ以外の署名した行）
//   bucket     誰の側か: seller（売り手の側・確定＝別の UTC 日に 2 回以上）・vet402・unsorted（どちらにも数えない）・
//              pending（未確定: 照合待ち・売り手が tx を名指した 2xx・遅延回収の待ち）・delivered・not_bought
// classifyRow（1 行だけで決まる部分）の上に次を重ねる:
//   1. 支払い付き要求が 2xx で、売り手が決済の tx を名指した行（PAYMENT-RESPONSE の success が false でも）は
//      照合待ち（pending）。失敗に数えない（wazir 型）。
//   2. 署名した（auth_nonce のある）失敗の行で、試行から LATE_LINK_PENDING_MINUTES 分のうちは pending
//      （遅延回収が決済を結び付ける前・会計の所見 2026-09-29）。
//   3. 決済済みの 400/415/422 で、こちらが宣言の入力を送っていなかった行は charged_unsent_input（両方の事実）。
//   4. seller の側は、同じ出品で別の UTC の日に 2 回以上あって初めて確定。1 回だけは once 版（unsorted）。
// ------------------------------------------------------------

export interface SellerRowContext {
  /**
   * 同じ出品で、1〜3 を当てた結果が seller の側（確定前）になった行の UTC の日付（YYYY-MM-DD）。
   * この行を含んでいてもいなくてもよい。無ければこの行だけで数える（＝確定しない）。
   */
  sellerFailureDays?: Iterable<string>;
  /** 読んだ時刻（ミリ秒）。遅延回収の待ち（2）に使う。省略時は今。 */
  now?: number;
}

/** お金が動いたか（2026-09-29 監査 7 周目）。 */
export type MoneyMoved = "moved" | "not_moved" | "unknown";

/**
 * 区分の説明（英語・公開面の正典・2026-09-29 監査 7 周目）。export.csv の列の説明・判定の規則の文
 * （src/lib/decision/rules-text.ts）・llms.txt・openapi はここから作る。手で写さない。
 */
export const BUCKET_DOCS: Readonly<Record<Bucket, string>> = {
  delivered: "delivered (settled on-chain, then a 2xx other than 202 Accepted, with a non-empty body)",
  pending: `pending (not yet known whether money moved: a receipt awaiting on-chain verification, a 2xx naming a transaction, or a signed attempt that failed less than ${LATE_LINK_PENDING_MINUTES} minutes ago while vet402 links late settlements; the ledger status is left as recorded)`,
  seller: `seller (the seller's side: vet402 can show from the row that the failure was not its own, and such a failure, of any kind, was seen at the listing on ${SELLER_CONFIRM_DAYS} or more different UTC days)`,
  vet402: "vet402 (vet402's side: its wallet was short, it did not send the declared input, or one of its own limits or errors)",
  unsorted: "unsorted (not sorted: held for vet402's own request shape, no charge taken, a paid answer with no result in it, seen on one UTC day so far, or vet402 cannot show the failure was not its own)",
  not_bought: "not_bought (vet402 did not sign a payment, so it is not a purchase result)",
};

/**
 * 2026-10-21 A-17: 帰属（どちら側の失敗か）は見直し中（2026-09-29 の敵対的監査から・終わる日付は無い）。
 * seller の側（確定）の行に付ける印の語と、/sellers・/sellers/fix-first・sellers の CSV が同じ語で言う注記。
 * 個別頁の印（SellersViews の UNDER_RECHECK）・CSV の attribution_review 列もこの語に揃える。
 */
export const ATTRIBUTION_UNDER_REVIEW = "attribution under review";
export const ATTRIBUTION_REVIEW_NOTE =
  "Which side a failed purchase is on is still under review. Seller-side counts and vet402-side counts are a working classification, not a finished finding about a seller.";

/** お金が動いたかの説明（英語・公開面の正典）。 */
export const MONEY_DOC =
  "Money moved when the payment settled on-chain, or when a settle_failed row carries a transaction vet402 verified; it did not move when vet402 signed nothing or the transaction the seller named was not found; otherwise it is not yet known.";

export interface SellerRowClass extends RowClass {
  /** seller の側（確定・別の日に 2 回以上）。bucket === "seller" と同じ。 */
  confirmedSeller: boolean;
  /** 届いた（delivery.ts isDelivered）。bucket === "delivered" と同じ。 */
  delivered: boolean;
  money: MoneyMoved;
}

/** UTC の日付（attempted_at の先頭 10 文字）。 */
export function utcDayOf(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : iso;
}

/** 2xx で売り手が決済の tx を名指したが、照合器に回っていない行（delivered_no_receipt / settle_failed のまま）。 */
export function isAnsweredWithNamedTx(r: Pick<SellerRowFacts, "status" | "txHash" | "httpStatusPaid" | "verifyReason">): boolean {
  if (r.txHash === null || r.txHash === "") return false;
  if (r.status !== "delivered_no_receipt" && r.status !== "settle_failed") return false;
  return inRange(r.httpStatusPaid, 200, 299) && !r.verifyReason;
}

/**
 * 遅延回収の待ち（2026-09-29 会計の所見）: 署名した（auth_nonce のある）delivered_no_receipt / settle_failed の行で、
 * 試行から LATE_LINK_PENDING_MINUTES 分たっていない。時刻が読めなければ待ちにしない。
 */
export function isAwaitingLateLink(r: Pick<SellerRowFacts, "status" | "attemptedAt" | "authNonce">, now: number = Date.now()): boolean {
  if (r.status !== "delivered_no_receipt" && r.status !== "settle_failed") return false;
  if (!r.authNonce) return false;
  const t = Date.parse(r.attemptedAt);
  if (!Number.isFinite(t)) return false;
  return now - t < LATE_LINK_PENDING_MINUTES * 60_000;
}

/** お金が動いたか（1 行の事実だけで決まる）。 */
export function moneyOf(r: Pick<SellerRowFacts, "status" | "txHash" | "settlementConfirmed">): MoneyMoved {
  if (!SIGNED_ROW_STATUSES.has(r.status)) return "not_moved";
  if (r.status === "settled") return "moved";
  if (r.status === "settle_failed" && r.txHash !== null && r.txHash !== "" && r.settlementConfirmed === true) return "moved";
  if (r.status === "settle_claim_refuted") return "not_moved";
  return "unknown";
}

/** 1〜3 を当てた分類（2 回確定の前）。seller の側の候補かどうかはこれで決まる。 */
export function sellerCandidateClass(r: SellerRowFacts, now: number = Date.now()): RowClass {
  const base = classifyRow(r);
  if (isAnsweredWithNamedTx(r)) return { bucket: "pending", mode: null, held: base.held };
  if (base.bucket !== "delivered" && isAwaitingLateLink(r, now)) return { bucket: "pending", mode: null, held: base.held };
  // 決済済み（settled）で入力を送っていなかった行は、本文もクエリも、チェーンを問わず charged_unsent_input
  // （両方の事実。vet402 の側にまとめると、売り手が代金を取った事実が消える。2026-09-29）。
  if (base.mode?.key === "body_not_sent" && r.status === "settled") {
    return { bucket: "unsorted", mode: fixMode("charged_unsent_input"), held: base.held };
  }
  // 2026-10-19 点検: settle_failed でも tx があり照合でお金が動いたと確かめた行（moneyOf が moved）も同じ。
  if (base.mode?.key === "query_not_sent" && moneyOf(r) === "moved") {
    return { bucket: "unsorted", mode: fixMode("charged_unsent_input"), held: base.held };
  }
  // 2026-09-29 監査 6 周目: 宣言の入力が例示用のドメインなら、入力が妥当だったと示せない（seller の側に置かない）。
  if (base.bucket === "seller" && r.exampleInput === true) {
    return { bucket: "unsorted", mode: fixMode("example_input"), held: base.held };
  }
  return base;
}

/** 行が seller の側の候補なら、その UTC の日付。そうでなければ null。 */
export function sellerCandidateDay(r: SellerRowFacts, now: number = Date.now()): string | null {
  const c = sellerCandidateClass(r, now);
  return c.bucket === "seller" ? sellerFailureDayOf(r, c.mode?.key) : null;
}

/** 1 回の購入の分類（唯一の関数・決定的・DB 無し）。判定・/sellers・記録頁・export.csv が読む。 */
export function classifySellerRow(r: SellerRowFacts, ctx: SellerRowContext = {}): SellerRowClass {
  const now = ctx.now ?? Date.now();
  const c = sellerCandidateClass(r, now);
  const money = moneyOf(r);
  const out = (x: RowClass, confirmedSeller: boolean): SellerRowClass => ({ ...x, confirmedSeller, delivered: x.bucket === "delivered", money });
  if (c.bucket !== "seller" || !c.mode) return out(c, false);
  const days = new Set<string>(ctx.sellerFailureDays ?? []);
  days.add(sellerFailureDayOf(r, c.mode.key));
  if (days.size >= SELLER_CONFIRM_DAYS) return out(c, true);
  const once = fixMode(`${c.mode.key}${ONCE_SUFFIX}`);
  return out({ bucket: once.side, mode: once, held: c.held }, false);
}

// ------------------------------------------------------------
// 行ごとの証拠と用語（2026-09-29 第4巡）。記録済みのものだけ・推測で埋めない。
// ------------------------------------------------------------

/** 売り手の書いた短い理由コード（errorReason）を表示用に: 印字できる ASCII だけ・短く。 */
function safeCode(v: string | null | undefined, n = 60): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[^\x20-\x7e]/g, "").trim().slice(0, n);
  return s === "" ? null : s;
}

/**
 * 署名した支払いの要点（方式・額・payTo・nonce・validBefore）と、支払い付き要求への応答の要点
 * （HTTP・Content-Type・PAYMENT-RESPONSE の success / errorReason / 名指した tx の有無）。
 * 応答の本文・ヘッダの値そのもの（鍵や個人情報を含みうる）は出さない。署名していない行は null。
 */
export function paidEvidenceLines(r: SellerRowFacts): { signed: string; answer: string } | null {
  if (!SIGNED_ROW_STATUSES.has(r.status)) return null;
  const price = usdcUnitsToString(r.amountUnits);
  const usdc = isBaseNetwork(r.network) && (r.asset ?? "").toLowerCase() === BASE_USDC_ADDRESS.toLowerCase();
  const nonce = typeof r.authNonce === "string" && r.authNonce !== "" ? shortAddr(r.authNonce) : null;
  const signed = [
    "scheme exact",
    price !== null ? (usdc ? `${price} USDC` : `amount ${clip(r.amountUnits, 30)}`) : "amount not recorded",
    r.payTo ? `payTo ${shortAddr(r.payTo)}` : "payTo not recorded",
    nonce ? `nonce ${nonce}` : "nonce not recorded",
    "validBefore not recorded",
  ].join(" · ");
  const answer: string[] = [];
  // 2026-09-29 第5巡: 応答が無かった行（vet402 が待つのをやめた）に PAYMENT-RESPONSE の語を出さない。その行の
  // raw_settlement は vet402 自身の打ち切りの記録（{"error": "AbortError…"}）で、売り手の申告ではない。
  if (r.httpStatusPaid === null) {
    answer.push(`no answer: no HTTP status and no PAYMENT-RESPONSE within ${paidWaitSeconds(r)} seconds, when vet402 stopped waiting`);
    return { signed: `${signed}.`, answer: `${answer.join(" · ")}.` };
  }
  answer.push(`HTTP ${r.httpStatusPaid}`);
  const ct = safeCode(r.paidContentType, 60);
  if (ct) answer.push(`Content-Type ${ct}`);
  if (r.receiptPresent === true) {
    const parts = [`success ${r.receiptSuccess === true ? "true" : r.receiptSuccess === false ? "false" : "not stated"}`];
    const reason = safeCode(r.receiptErrorReason, 60);
    if (reason) parts.push(`errorReason ${reason}`);
    parts.push(r.txHash ? "names a transaction" : "names no transaction");
    answer.push(`PAYMENT-RESPONSE: ${parts.join(", ")}`);
  } else if (r.receiptPresent === false) {
    answer.push("no PAYMENT-RESPONSE recorded");
  }
  return { signed: `${signed}.`, answer: `${answer.join(" · ")}.` };
}

/** 台帳の status の 1 文の説明（頁で status の語の隣に出す）。 */
export const STATUS_GLOSS: Readonly<Record<string, string>> = {
  settled: "vet402 re-read the transfer on-chain in that chain's pinned settlement asset",
  settle_claimed: "the seller returned a receipt that vet402 has not re-read on-chain yet",
  settle_failed: "vet402 signed a payment and got no settlement receipt back",
  delivered_no_receipt: "the paid request answered 200 without a settlement receipt",
  settle_claim_refuted: `the transaction in the receipt did not show this payment on-chain, or was not found there within ${SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS} days`,
  settle_claimed_unverifiable: "the receipt named a transaction id that is not valid for the chain",
  no_402: "the unpaid request did not get a 402, so nothing was paid",
  no_eligible_accept: "the 402 offered no payment option vet402 can sign, so nothing was paid",
  price_mismatch: "the 402's amount differed from the listing's price, so nothing was paid",
  payto_mismatch: "the 402 named another receiving address, so nothing was paid",
  over_cap: "the price was over vet402's per-purchase ceiling, so nothing was paid",
  budget_denied: "vet402's budget for the day was used up, so nothing was paid",
  halted: "vet402's operator had halted spending, so nothing was paid",
  payto_operator_self: "the 402 named vet402's own address, so nothing was paid",
  request_error: "vet402's own run failed before it finished",
  in_flight: "vet402's run was cut off before it recorded a result",
};

/** export.csv の held_reason の 1 文の説明。 */
export const HELD_GLOSS: Readonly<Record<HeldReason, string>> = {
  settled_4xx: "the payment settled, then the paid request got a 4xx",
  unsettled_4xx: "the paid request got a 4xx with no settlement receipt and no transaction",
  payer_unfunded: "a 402 or 5xx while vet402's Base wallet was out of USDC (2026-09-13 to 2026-09-15)",
};

/** held_reason がこの頁の種類と同じことを言う組（違えば、export との違いを行に書く）。 */
const HELD_NATURAL: Readonly<Record<HeldReason, readonly string[]>> = {
  settled_4xx: ["settled_then_rejected", "settled_then_refused"],
  unsettled_4xx: ["refused_no_charge"],
  payer_unfunded: ["payer_unfunded"],
};

/**
 * export.csv の held_reason と、この頁が名指した原因が違う行の説明（2026-09-29 第4巡・aarn 型）。
 * 例: export は unsettled_4xx、頁は「vet402's wallet held less USDC than the price」。どちらも同じ行の事実で、
 * 頁の方が原因を 1 つ特定している。同じなら null。
 */
export function exportReasonLine(held: HeldReason | null, mode: FixMode | null): string | null {
  if (!held || !mode) return null;
  if (HELD_NATURAL[held].includes(mode.key)) return null;
  return `In export.csv this row's held_reason is ${held} (${HELD_GLOSS[held]}). This page names the cause the row shows: ${mode.title.charAt(0).toLowerCase()}${mode.title.slice(1)}.`;
}

export const EFFORT_LABEL: Record<FixEffort, string> = {
  1: "a listing or config change",
  2: "a server change",
  3: "depends on the facilitator",
};

export const SIDE_LABEL: Record<FixSide, string> = {
  seller: "seller's side",
  vet402: "vet402's side",
  unsorted: "not sorted yet",
  not_bought: "not bought: vet402 did not pay",
};

// ------------------------------------------------------------
// そのとき vet402 が見た 402 の要点（2026-09-29 第2巡・記録済みの範囲だけ）。
// ------------------------------------------------------------

const clip = (v: string | null | undefined, n = 80): string | null => (typeof v === "string" && v !== "" ? v.slice(0, n) : null);
const shortAddr = (a: string | null | undefined): string | null => {
  const v = clip(a, 100);
  if (!v) return null;
  return v.length > 14 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v;
};

/** USDC の基本単位（6 桁）を小数の文字列に。形が違えば null。 */
export function usdcUnitsToString(units: string | null | undefined): string | null {
  if (typeof units !== "string" || !/^[0-9]{1,30}$/.test(units)) return null;
  const n = units.replace(/^0+(?=\d)/, "").padStart(7, "0");
  const whole = n.slice(0, -6).replace(/^0+(?=\d)/, "");
  const frac = n.slice(-6).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

function acceptLine(a: ChallengeAcceptSummary): string {
  const parts = [
    clip(a.scheme, 24) ?? "scheme ?",
    clip(a.network, 40) ?? "network ?",
    a.amount !== null ? `amount ${clip(a.amount, 30)}` : "amount ?",
    a.asset ? `asset ${shortAddr(a.asset)}` : null,
    a.payTo ? `payTo ${shortAddr(a.payTo)}` : null,
    a.maxTimeoutSeconds !== null ? `maxTimeoutSeconds ${a.maxTimeoutSeconds}` : null,
  ].filter((x): x is string => x !== null);
  return parts.join(" · ");
}

/**
 * 1 行の「vet402 が見た 402」（表示用の 1 文）。記録が無い部分は書かない・推測で埋めない。
 *   署名した行: 署名した条件（exact・額・資産・payTo）、送った入力の記録、出品の maxTimeoutSeconds と vet402 の待ち時間。
 *   署名前に止まった行: 記録した 402 の accept（先頭 4 件まで）と、出品の宣言額・受取先。
 *   no_402: 支払い前の要求の HTTP。
 */
export function observed402Line(r: SellerRowFacts): string | null {
  if (r.status === "no_402") return r.unpaidStatus !== null ? `The unpaid request got HTTP ${r.unpaidStatus}, not a 402.` : null;
  if (SIGNED_ROW_STATUSES.has(r.status)) {
    const price = usdcUnitsToString(r.amountUnits);
    const usdc = isBaseNetwork(r.network) && (r.asset ?? "").toLowerCase() === BASE_USDC_ADDRESS.toLowerCase();
    const terms = [
      "exact",
      price !== null ? (usdc ? `${price} USDC` : `amount ${clip(r.amountUnits, 30)}`) : null,
      !usdc && r.asset ? `asset ${shortAddr(r.asset)}` : null,
      r.payTo ? `payTo ${shortAddr(r.payTo)}` : null,
    ].filter((x): x is string => x !== null);
    const body = requestBodyKindOf(r.meta);
    const q = r.meta?.requestQuery;
    const sent = [
      `body ${body ?? "not recorded"}`,
      `query ${q === "declared" || q === "empty" || q === "refused" ? (q === "refused" ? "declared but not used" : q) : "not recorded"}`,
      r.declaresHeaders ? "headers declared, none sent" : null,
      r.pathTemplate ? "path parameters declared, not filled" : null,
    ].filter((x): x is string => x !== null);
    const mts =
      typeof r.listingMaxTimeoutSeconds === "number"
        ? `The listing's maxTimeoutSeconds is ${r.listingMaxTimeoutSeconds}. vet402 waits ${paidWaitSeconds(r)} seconds for the paid answer.`
        : `The listing states no maxTimeoutSeconds vet402 could match. vet402 waits ${paidWaitSeconds(r)} seconds for the paid answer.`;
    // 2026-09-29 監査 6 周目: 頁の見出し（termsLabel「The 402 terms vet402 signed:」）が同じ語を言うので、ここでは繰り返さない。
    return `${terms.join(" · ")}. Input sent: ${sent.join(", ")}. ${mts}`;
  }
  const accepts = r.challenge ?? [];
  const declared = [
    r.declaredAmount ? `price ${usdcUnitsToString(r.declaredAmount) ?? clip(r.declaredAmount, 30)}` : null,
    r.declaredPayTo ? `payTo ${shortAddr(r.declaredPayTo)}` : null,
  ].filter((x): x is string => x !== null);
  if (accepts.length === 0 && declared.length === 0) return null;
  const offered = accepts.length > 0 ? `The 402 offered: ${accepts.map(acceptLine).join("; ")}.` : "";
  // 2026-09-29 第4巡: 宣言額・受取先は試行の時に記録した値（今のカタログとは違いうる）。現在形で書かない。
  const listing = declared.length > 0 ? ` At the time, the listing declared ${declared.join(" · ")}.` : "";
  return `${offered}${listing}`.trim();
}

/** 行・種類の「どちらの側か」の語（種類ごとの sideLabel があればそれ）。 */
export function sideLabelOf(m: FixMode): string {
  return m.sideLabel ?? SIDE_LABEL[m.side];
}
