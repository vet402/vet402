// ============================================================
// 宣言額「以下」の 402 を一致と読む規則（2026-12-06）。L0 の測定と L1 の購入が同じ 1 つの述語を使う。
//
// WHY: 2026-12-06 の実測で、売り手 fmf-x402.workers.dev の掲載 208 件のうち 124 件が price_mismatch だった。
// うち 35 件は、壁（402）の額が CDP Bazaar の掲載額より **安い**。買い手は見た額より多く払わないので、
// これを売り手の食い違いとして公開するのは誤り。Hedera の HBAR（2026-11-27・l0-probe の hbarRepriced と
// hedera402-payer の selectHederaAccept）で先に入れた考え方を、網と資産を問わず一般化する。
//
// 規則（全部そろったときだけ一致）:
//   - 宣言額と壁の額がどちらも正の整数の基本単位として読める（"0"・小数・指数・負は読めない扱い）
//   - 0 < 壁の額 ≤ 宣言額
//   - 資産が同じ（大文字小文字は問わない。L0 の資産比較と同じ）。宣言の資産が無ければこの規則は開かない
//   - 網が同じ（両辺を CAIP-2 に寄せて比べる）。宣言の網が無ければこの規則は開かない
// 宣言より高い額・資産違い・網違い・0 は今までどおり price_mismatch（完全一致だけが残る）。
// L1 が払うのは壁が求めた額（宣言より安い方）。1 回の上限・over_cap の判定は変えない。
// ============================================================
import { toCaip2 } from "./chains";

/** この規則が入った日（JST・公開文と変更の記録に使う）。 */
export const PRICE_AT_OR_BELOW_SINCE = "2026-12-06";

/** 正の整数の基本単位として読めれば bigint、読めなければ null（"0"・"0.01"・"1e4"・負・31 桁以上は null）。 */
export function positiveUnits(amount: unknown): bigint | null {
  const s = typeof amount === "number" && Number.isSafeInteger(amount) ? String(amount) : amount;
  if (typeof s !== "string" || !/^[0-9]{1,30}$/.test(s)) return null;
  const v = BigInt(s);
  return v > 0n ? v : null;
}

/** 資産の同一性（両辺あり・大文字小文字を問わない）。 */
export function sameAsset(declared: string | null | undefined, offered: unknown): boolean {
  if (typeof declared !== "string" || declared === "" || typeof offered !== "string" || offered === "") return false;
  return declared.toLowerCase() === offered.toLowerCase();
}

/** 網の同一性（両辺あり・CAIP-2 に寄せて比べる）。 */
export function sameNetwork(declared: string | null | undefined, offered: unknown): boolean {
  const d = toCaip2(declared);
  const o = toCaip2(offered);
  return d !== null && o !== null && d.toLowerCase() === o.toLowerCase();
}

/**
 * 壁の accept が、同じ資産・同じ網で、宣言額以下（0 より大きい）か。
 * true のとき、その accept は宣言と一致と読む（L0 は pass 側、L1 は署名してよい側）。
 */
export function offeredAtOrBelowListing(input: {
  declaredAmount: string | null | undefined;
  declaredAsset: string | null | undefined;
  declaredNetwork: string | null | undefined;
  offeredAmount: unknown;
  offeredAsset: unknown;
  offeredNetwork: unknown;
}): boolean {
  const declared = positiveUnits(input.declaredAmount);
  const offered = positiveUnits(input.offeredAmount);
  if (declared === null || offered === null) return false;
  if (!sameAsset(input.declaredAsset, input.offeredAsset)) return false;
  if (!sameNetwork(input.declaredNetwork, input.offeredNetwork)) return false;
  return offered <= declared;
}
