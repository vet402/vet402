// ============================================================
// 仕事の文の大文字の記号（通貨・銘柄）。候補を絞らず、同じ合い方の中の順番と match にだけ使う。
// 「FDUSD price」のように、記号と price だけの文は token price と読む。ほかの用途に読めた文（BTC price は bitcoin price）は変えない。
// 入口: symbolsOf、currenciesOf、isTickerPriceOnly、isCurrencyRateOnly、namesSymbol。
// ============================================================
import { isIso4217Alpha3 } from "@/lib/find/currency-codes";
import { STABLE } from "@/lib/find/fx-pair";

/** price の前に来ても銘柄ではない、よくある略語。 */
const NOT_TICKERS = new Set(["API", "APIS", "IT", "AI", "GPU", "CPU", "RAM", "SSD", "NFT", "TV", "PC", "EV", "VPS", "DNS", "URL", "USA", "US", "UK", "EU", "JSON", "HTTP", "LLM", "MCP", "SMS", "OIL", "GAS", "GOLD", "FX", "ETF", "IPO", "CAR", "HOME", "LOW", "HIGH", "TOP", "BEST", "ALL"]);
const UPPER = /(?<![A-Za-z0-9])[A-Z]{2,10}(?![A-Za-z0-9])/g;
const AROUND = new Set(["price", "prices", "of", "the", "a", "get", "current", "latest", "live", "now", "today", "token", "coin", "for", "in"]);

const isTicker = (w: string) => w.length >= 3 && !NOT_TICKERS.has(w) && !isIso4217Alpha3(w);

/** 文の中の大文字の語。全部が大文字の文では、記号かただの語かを分けられないので読まない。 */
function upperWords(q: string): string[] {
  return /[a-z]/.test(q) ? [...new Set(q.match(UPPER) ?? [])] : [];
}

/** 為替の文の通貨記号か、値段の文の銘柄（小文字）。それ以外の用途の文では空。 */
export function symbolsOf(q: string, terms: readonly string[]): string[] {
  const words = upperWords(q);
  if (terms.includes("exchange rate")) return words.filter(isIso4217Alpha3).map((w) => w.toLowerCase());
  if (terms.includes("token price")) return words.filter(isTicker).map((w) => w.toLowerCase());
  return [];
}

/** 為替の文の通貨と安定通貨（小文字）。掲載の URL の組と比べる時だけ使う。 */
export function currenciesOf(q: string, terms: readonly string[]): string[] {
  return terms.includes("exchange rate") ? upperWords(q).filter((w) => isIso4217Alpha3(w) || STABLE.has(w)).map((w) => w.toLowerCase()) : [];
}

/** 銘柄 1 つと price だけでできた文か。 */
export function isTickerPriceOnly(q: string): boolean {
  const tickers = upperWords(q).filter(isTicker);
  if (tickers.length !== 1 || !/\bprices?\b/i.test(q)) return false;
  return q.split(/[^A-Za-z0-9]+/).filter(Boolean).every((w) => w === tickers[0] || AROUND.has(w.toLowerCase()));
}

const AROUND_RATE = new Set(["rate", "rates", "to", "in", "the", "get", "current", "latest", "live", "now", "today", "conversion", "convert"]);

/** 通貨 2 つと rate だけでできた文か（NGN to USD rate、USDT to NGN rate）。片方は国の通貨。小文字は読まない（try・all・top も通貨の記号なので）。 */
export function isCurrencyRateOnly(q: string): boolean {
  const codes = upperWords(q).filter((w) => isIso4217Alpha3(w) || STABLE.has(w));
  if (codes.length !== 2 || !codes.some(isIso4217Alpha3) || !/\b(?:rates?|conver(?:t|sion))\b/i.test(q)) return false;
  return q.split(/[^A-Za-z0-9]+/).filter(Boolean).every((w) => codes.includes(w) || AROUND_RATE.has(w.toLowerCase()));
}

/** 掲載の道か説明に、この記号が 1 つの語として在るか。 */
export function namesSymbol(listing: { url: string; description: string | null }, symbol: string): boolean {
  return `${listing.url} ${listing.description ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).includes(symbol);
}
