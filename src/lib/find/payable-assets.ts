// 払う資産の表（網ごとの記号と綴り）。pay-with.ts から切り出した葉（2026-12-30）。値段の桁（answer-summary/amount.ts）と検索の条件（call-filter.ts）の両方が読むので、ほかの find の部品を引き込まない。
// 入口: payableAssetsOnNetwork、symbolAssets、ASSET_GROUPS、PAY_WITH_SYMBOLS。
import { eurcAssetForNetwork, usdcAssetForNetwork } from "@/lib/observatory/chains";

/** 記号で受ける資産。表に無い鎖の記号は推測せず unknown_asset_symbol にする。 */
const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
/**
 * Algorand mainnet。CAIP-2 の reference は 32 文字までなので、目録には切った形（1,700 件）と genesis の全体（88 件）が
 * 並んでいる（2026-12-22 実測）。chains.ts の絞り込みの綴りは Algorand を持たないので、ここだけで同じ鎖として扱う。
 */
export const ALGORAND_MAINNET_CAIP2 = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k";
export const ALGORAND_MAINNET_GENESIS = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=";

/**
 * 同じ資産の別の綴り（2026-12-22 に本番の accepts で見た物だけ）。記号で引けて、どれか 1 つを渡せば全部で照合する。
 * Stellar の Circle USDC は SAC の契約 id（2,180 件）と code:issuer（45 件）。XRPL の RLUSD は通貨コードの 16 進（3,536 件）と記号。
 */
type AssetGroup = { network: string; symbol: string; ids: string[] };
export const ASSET_GROUPS: AssetGroup[] = [
  { network: SOLANA_MAINNET, symbol: "USDC", ids: ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"] },
  { network: "eip155:137", symbol: "USDC", ids: ["0x3c499c542cef5e3811e1192ce70d8cc03d5c3359"] },
  {
    network: "stellar:pubnet",
    symbol: "USDC",
    ids: [
      "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    ],
  },
  { network: "xrpl:0", symbol: "RLUSD", ids: ["524C555344000000000000000000000000000000", "RLUSD"] },
  { network: ALGORAND_MAINNET_CAIP2, symbol: "USDC", ids: ["31566704"] },
  { network: "hedera:mainnet", symbol: "USDC", ids: ["0.0.456858"] },
];

export const PAY_WITH_SYMBOLS = ["USDC", "EURC", "RLUSD"] as const;

export function symbolAssets(network: string, symbol: string): string[] | null {
  const group = ASSET_GROUPS.find((g) => g.network === network && g.symbol === symbol);
  if (group) return group.ids;
  const one = symbol === "USDC" ? usdcAssetForNetwork(network) : symbol === "EURC" ? eurcAssetForNetwork(network) : null;
  return one ? [one] : null;
}

/** その網で受ける支払い資産（記号と綴り）。上の表と chains.ts から引くだけで、別の表は持たない。 */
export function payableAssetsOnNetwork(network: string): { symbol: (typeof PAY_WITH_SYMBOLS)[number]; ids: string[] }[] {
  return PAY_WITH_SYMBOLS.flatMap((symbol) => {
    const ids = symbolAssets(network, symbol);
    return ids ? [{ symbol, ids }] : [];
  });
}
