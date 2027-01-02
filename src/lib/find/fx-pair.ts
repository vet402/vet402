// ============================================================
// 掲載の URL の query にある通貨の組（?from=USDT&to=NGN）。道や説明に為替の語が無くても、説明が無くても、為替の仕事に合うと読む。
// 片方は ISO 4217 の通貨、もう片方は ISO 4217 の通貨か安定通貨。両方が安定通貨の組は、両替の見積もりなので読まない。
// 入口: fxPairOf、FX_PAIR_URL。
// ============================================================
import { isIso4217Alpha3 } from "@/lib/find/currency-codes";

export const STABLE: ReadonlySet<string> = new Set(["USDT", "USDC", "EURC", "USDG", "USAT", "PYUSD", "FDUSD", "DAI"]);
const SIDES = [["from", "to"], ["base", "quote"]] as const;

/** DB の読み（Postgres の ~*）。組の両方の名が query に在る行まで絞り、通貨かどうかは fxPairOf が見る。 */
export const FX_PAIR_URL = "[?&](from=[a-z]{3,5}&(.*&)?to|to=[a-z]{3,5}&(.*&)?from|base=[a-z]{3,5}&(.*&)?quote|quote=[a-z]{3,5}&(.*&)?base)=[a-z]{3,5}(&|#|$)";

/** USDT/NGN の形。組が無ければ null。 */
export function fxPairOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const query = new URL(url).searchParams;
  for (const [a, b] of SIDES) {
    const pair = [query.get(a), query.get(b)].map((code) => (code ?? "").toUpperCase());
    if (pair[0] !== pair[1] && pair.some(isIso4217Alpha3) && pair.every((code) => isIso4217Alpha3(code) || STABLE.has(code))) return pair.join("/");
  }
  return null;
}
