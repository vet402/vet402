// ============================================================
// 承認の依頼 2 つが、同じ買い物を頼んでいるか。同じなら鍵が同じになる。
// 入口: purchaseKey。呼び手: approve/store.ts（同じ財布が、別の網で同じ買い物に署名するのを止める）。
//
// 迷ったら同じと見なす。同じと見なして外れても、先の署名が切れるまで（12 分）待つだけで済む。別と見なして外れると、同じ買い物に 2 回払える。
//   同じ: 末尾の /・host の大文字と国際化ドメインの書き方・:443・#・% の書き方（%7e と ~、%2f と %2F、+ と %20）・引数の並び（数は問わない）・
//         同じ名前の引数の順（a=1&a=2 と a=2&a=1。順に意味を持たせる店もありうるが、二重払いを防ぐ側に倒す）・時刻や署名の引数（VOLATILE_QUERY_KEYS）
//   別:   path と、引数の名前と値の、大文字小文字（売り手が区別する。商品の id で使われる）・引数の数と値・同じ引数の繰り返しの数・path の中の //
// 鍵は保存しない。行の URL は書かれたままで、比べる時に作る。
// ============================================================
import { canonicalUrl } from "@/lib/ids/canonical";

/** RFC 3986 の、% で書いても書かなくても同じ文字。 */
const UNRESERVED = /[A-Za-z0-9._~-]/;
const samePercent = (path: string) =>
  path.replace(/%([0-9a-fA-F]{2})/g, (written, hex: string) => {
    const char = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED.test(char) ? char : written.toUpperCase();
  });

export function purchaseKey(url: string): string {
  const canonical = canonicalUrl(url)?.url;
  if (!canonical) return url;
  const [place, query = ""] = canonical.split("?");
  // canonicalUrl の引数は、値まで %xx の書き方がそろった k=v。名前が同じ物の間の順も、ここで落とす。
  return `${samePercent(place!)}?${query.split("&").sort().join("&")}`;
}
