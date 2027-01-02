// ============================================================
// 掲載の URL の query にある通貨の組（?from=USDT&to=NGN）。道や説明に為替の語が無くても、説明が無くても、為替の仕事に合うと読む。
// 片方は ISO 4217 の通貨、もう片方は ISO 4217 の通貨か安定通貨。両方が安定通貨の組は、両替の見積もりなので読まない。
// 入口: fxPairOf、pairAsked、FX_PAIR_URL。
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

/** ドルの通貨と、ドルに連動する安定通貨。順番を決める時だけ、互いの代わりに読む（USD を頼んだ文に USDT の組）。 */
const DOLLARS: ReadonlySet<string> = new Set(["USD", ...[...STABLE].filter((code) => code !== "EURC")]);

/**
 * 掲載の組が、仕事の通貨をどれだけ名指しているか。2 = 全部そのまま、1 = ドルを別のドルに読み替えると全部、0 = それ以外。
 * 仕事の通貨が 1 つだけで、それがドルの時は 0（USD の為替を、どこかの国との組に決めつけない）。
 */
export function pairAsked(url: string, currencies: readonly string[] | undefined): 0 | 1 | 2 {
  const asked = [...new Set((currencies ?? []).map((code) => code.toUpperCase()))];
  const sides = fxPairOf(url)?.split("/");
  if (!sides || asked.length === 0 || asked.length > 2 || (asked.length === 1 && DOLLARS.has(asked[0]!))) return 0;
  if (asked.every((code) => sides.includes(code))) return 2;
  const near = (code: string, side: string | undefined) => code === side || (DOLLARS.has(code) && side !== undefined && DOLLARS.has(side));
  if (asked.length === 1) return 0;
  return (near(asked[0]!, sides[0]) && near(asked[1]!, sides[1])) || (near(asked[0]!, sides[1]) && near(asked[1]!, sides[0])) ? 1 : 0;
}
