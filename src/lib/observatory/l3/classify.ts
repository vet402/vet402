import type { L3ClassifyInput, L3Classified, L3Field } from "./types";

const CRYPTO_HINTS = /\b(price|ticker|quote|spot|crypto|usd)\b/i;
const FX_HINTS = /\b(fx|forex|exchange\s*rate|currency|eur|usd|gbp|jpy)\b/i;
const GAS_HINTS = /\b(gas|gwei|base\s*fee|basefee)\b/i;
const BALANCE_HINTS = /\b(balance|eth_getbalance|wallet)\b/i;

const PRICE_BODY_KEYS = new Set([
  "price",
  "usd",
  "last",
  "close",
  "rate",
  "value",
  "quote",
  "spot",
  "gwei",
  "basefee",
  "base_fee",
]);

const KNOWN_CRYPTO = new Set(["BTC", "ETH", "SOL", "USDC", "USDT", "DAI", "MATIC", "AVAX", "LINK"]);

function haystackOf(input: L3ClassifyInput): string {
  return [input.description ?? "", input.resourceUrl ?? "", input.bodyText ?? "", input.requestText ?? ""].join("\n");
}

function pathOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).pathname + new URL(url).search;
  } catch {
    return url;
  }
}

function extractJsonScalars(text: string | null): Record<string, unknown> {
  if (!text) return {};
  try {
    const p = JSON.parse(text);
    if (typeof p !== "object" || p === null || Array.isArray(p)) return {};
    return p as Record<string, unknown>;
  } catch {
    return {};
  }
}

const STABLECOINS = new Set(["USDC", "USDT", "DAI"]);
const SYMBOL_BODY_KEYS = ["symbol", "asset", "coin", "base", "ticker", "pair", "currency"];

const FIAT = new Set(["EUR", "JPY", "GBP", "CNY", "KRW", "INR", "CAD", "AUD", "CHF", "BRL", "TRY", "RUB", "MXN", "SGD", "HKD"]);
const QUOTE_KEYS = ["vs", "vs_currency", "quote", "currency", "convert", "fiat", "denom"];

/** 建値が USD（または USDC・USDT）と言えないときは true。EUR 建ての正しい価格を USD と比べて off にしないため。 */
export function quoteIsNotUsd(url: string | null, body: Record<string, unknown>): boolean {
  const values: string[] = [];
  if (url) {
    try {
      const u = new URL(url);
      for (const k of QUOTE_KEYS) {
        const v = u.searchParams.get(k);
        if (v) values.push(v);
      }
      for (const tok of u.pathname.split(/[^A-Za-z]+/)) if (FIAT.has(tok.toUpperCase())) return true;
    } catch {
      /* 読めない URL は下の本文だけで決める */
    }
  }
  for (const k of QUOTE_KEYS) {
    const v = body[k];
    if (typeof v === "string") values.push(v);
  }
  if (values.some((v) => !["USD", "USDC", "USDT"].includes(v.trim().toUpperCase()))) return true;
  // pair=ETH-EUR のように、query のどの値・本文の銘柄のキーにも法定通貨が出れば USD 建てとは言えない。
  const anyFiat = (t: string) => t.split(/[^A-Za-z]+/).some((tok) => FIAT.has(tok.toUpperCase()));
  if (url) {
    try {
      for (const [, v] of new URL(url).searchParams) if (anyFiat(v)) return true;
    } catch {
      /* 読めない URL は本文で決める */
    }
  }
  for (const k of SYMBOL_BODY_KEYS) {
    const v = body[k];
    if (typeof v === "string" && anyFiat(v)) return true;
  }
  return false;
}

const CHAIN_KEYS = ["chain", "network", "chainId", "chain_id", "chainid"];
const BASE_CHAIN_VALUES = new Set(["base", "base-mainnet", "base_mainnet", "8453", "0x2105", "eip155:8453"]);

const OTHER_CHAIN_WORDS = new Set([
  "ethereum", "eth-mainnet", "polygon", "matic", "arbitrum", "arb", "optimism", "avalanche", "avax", "bsc", "bnb",
  "solana", "sol", "celo", "gnosis", "linea", "scroll", "zksync", "blast", "mantle", "sepolia", "goerli", "holesky",
  "fantom", "tron", "near", "sui", "aptos", "stellar", "xrpl", "tempo", "arc",
]);

function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9:]+/).filter((w) => w.length > 0);
}

/** URL（path と query の値）と本文の文字列から単語を集める。入れ子の chain・network オブジェクトも文字列にして読む。 */
function urlAndBodyWords(url: string | null, body: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (url) {
    try {
      const u = new URL(url);
      out.push(...wordsOf(u.pathname));
      for (const [k, v] of u.searchParams) out.push(...wordsOf(k), ...wordsOf(v));
    } catch {
      out.push(...wordsOf(url));
    }
  }
  for (const [k, v] of Object.entries(body)) {
    if (typeof v === "string") out.push(...wordsOf(v));
    else if (CHAIN_KEYS.includes(k) && v !== null && typeof v === "object") out.push(...wordsOf(JSON.stringify(v)));
  }
  return out;
}

/**
 * ガス代と残高を Base と比べてよいか（2026-11-30 の点検で、説明文の "Base" だけで他の鎖の値を比べる筋が
 * 3 回続いたため、許可の側から作り直した）。
 * - 鎖の名は説明文からは読まない。URL（path・query）と本文から読む。
 * - Base を URL か本文で名指ししていること（base・8453・eip155:8453）。
 * - Base 以外の鎖の名が URL か本文に1つでも出たら比べない。chain・network・chainId のキーの値が Base でなくても比べない。
 */
export function namesOnlyBase(url: string | null, body: Record<string, unknown>): boolean {
  const words = urlAndBodyWords(url, body);
  if (words.some((w) => OTHER_CHAIN_WORDS.has(w))) return false;
  const keyed: string[] = [];
  if (url) {
    try {
      const u = new URL(url);
      for (const k of CHAIN_KEYS) {
        const v = u.searchParams.get(k);
        if (v) keyed.push(v);
      }
    } catch {
      /* 本文で決める */
    }
  }
  for (const k of CHAIN_KEYS) {
    const v = body[k];
    if (typeof v === "string" || typeof v === "number") keyed.push(String(v));
    else if (v !== undefined && v !== null) return false;
  }
  if (keyed.some((v) => !BASE_CHAIN_VALUES.has(v.trim().toLowerCase()))) return false;
  return words.some((w) => w === "base" || w === "8453" || w === "eip155:8453" || w === "base-mainnet");
}

const TOKEN_ID_KEYS = ["token", "token_address", "address", "contract", "contract_address", "mint", "erc20", "ca"];

/** URL か本文がトークンの番地（0x の 40 桁・Solana の base58）やトークンの番地のキーを持てば true（ERC-20 や SPL の価格かもしれない）。 */
export function namesTokenContract(url: string | null, body: Record<string, unknown>): boolean {
  const looksLikeAddress = (t: string) => /0x[a-fA-F0-9]{40}/.test(t) || /(^|[^A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}($|[^A-Za-z0-9])/.test(t);
  if (url) {
    try {
      const u = new URL(url);
      if (looksLikeAddress(u.pathname)) return true;
      for (const [k, v] of u.searchParams) if (TOKEN_ID_KEYS.includes(k.toLowerCase()) || looksLikeAddress(v)) return true;
    } catch {
      if (looksLikeAddress(url)) return true;
    }
  }
  for (const [k, v] of Object.entries(body)) {
    if (TOKEN_ID_KEYS.includes(k.toLowerCase()) && v !== null && v !== undefined) return true;
    if (typeof v === "string" && looksLikeAddress(v)) return true;
  }
  return false;
}

/**
 * 建値が USD（USDC・USDT を含む）だと URL か本文で言えるときだけ true（許可の側で決める）。
 * 根拠: 建値のキー（vs・quote・currency 等）が USD、銘柄と USD の組（BTC-USD・BTCUSDT・btc_usd）、
 * または USD を名に持つ値のキー（usd・price_usd・usd_price）。PEPE-ETH のような暗号資産建ては根拠にならない。
 */
export function quotedInUsd(url: string | null, body: Record<string, unknown>): boolean {
  const USD = new Set(["USD", "USDC", "USDT"]);
  if (quoteIsNotUsd(url, body)) return false;
  const pairUsd = (t: string) => /(^|[^A-Za-z])[A-Za-z]{2,10}[-_/]?(USD|USDC|USDT)($|[^A-Za-z])/i.test(t);
  if (url) {
    try {
      const u = new URL(url);
      for (const k of QUOTE_KEYS) {
        const v = u.searchParams.get(k);
        if (v && USD.has(v.trim().toUpperCase())) return true;
      }
      if (pairUsd(u.pathname)) return true;
      for (const [k, v] of u.searchParams) if (!CHAIN_KEYS.includes(k) && pairUsd(v)) return true;
    } catch {
      /* 本文で決める */
    }
  }
  for (const k of QUOTE_KEYS) {
    const v = body[k];
    if (typeof v === "string" && USD.has(v.trim().toUpperCase())) return true;
  }
  for (const k of SYMBOL_BODY_KEYS) {
    const v = body[k];
    if (typeof v === "string" && pairUsd(v)) return true;
  }
  return ["usd", "price_usd", "usd_price"].some((k) => body[k] !== undefined);
}

/**
 * 価格の銘柄は、URL の path と query と本文の銘柄のキーからだけ読む（説明文は読まない）。
 * x402 の説明文は支払いの USDC をよく書くので、説明文から読むと BTC の価格を USDC の 1 ドルと比べてしまう。
 * 銘柄が 2 つ以上見つかる・1 つも無いときは null（照合しない）。ステーブルコインは対象にしない。
 */
export function symbolFromUrlAndBody(url: string | null, body: Record<string, unknown>): string | null {
  const found = new Set<string>();
  const scan = (text: string) => {
    for (const tok of text.split(/[^A-Za-z0-9]+/)) {
      const t = tok.toUpperCase();
      if (KNOWN_CRYPTO.has(t)) found.add(t);
    }
  };
  if (url) {
    try {
      const u = new URL(url);
      scan(u.pathname);
      // chain=eth のような鎖の名は銘柄として読まない。
      for (const [k, v] of u.searchParams) if (!CHAIN_KEYS.includes(k)) scan(v);
    } catch {
      scan(url);
    }
  }
  for (const k of SYMBOL_BODY_KEYS) {
    const v = body[k];
    if (typeof v === "string") scan(v);
  }
  // 本文の銘柄のキーに知らない銘柄（BONK 等）があれば、path の語（sol 等の鎖の名かもしれない）で銘柄を決めない。
  for (const k of ["symbol", "asset", "coin", "ticker"]) {
    const v = body[k];
    if (typeof v === "string") {
      const toks = v.split(/[^A-Za-z0-9]+/).filter(Boolean).map((t) => t.toUpperCase());
      if (toks.length > 0 && !toks.some((t) => KNOWN_CRYPTO.has(t))) return null;
    }
  }
  // 建値（USD）側に USDC・USDT が出るペア（BTC-USDC 等）は、価格の銘柄を 1 つに決めるために外す。
  const nonStable = [...found].filter((s) => !STABLECOINS.has(s));
  if (nonStable.length !== 1) return null;
  return nonStable[0]!;
}

function hasPriceShape(body: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(body)) {
    if (!PRICE_BODY_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === "number" && Number.isFinite(v)) return true;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return true;
  }
  return false;
}

const ADDRESS_BODY_KEYS = ["address", "wallet", "account", "owner"];
const TOKEN_BODY_KEYS = ["token", "token_address", "contract", "erc20", "asset", "symbol"];

/**
 * 残高の番地は URL と本文の番地のキーからだけ読む（説明文の payTo 等を拾わない）。
 * 2 つ以上・0 個なら null。トークンを示すキーがあれば（ERC-20 の残高かもしれない）null。
 */
export function balanceAddressOf(url: string | null, body: Record<string, unknown>): string | null {
  if (TOKEN_BODY_KEYS.some((k) => body[k] !== undefined && body[k] !== null)) return null;
  if (url) {
    try {
      const q = new URL(url).searchParams;
      if (TOKEN_BODY_KEYS.some((k) => q.has(k))) return null;
    } catch {
      /* 読めない URL は下で番地を拾わない */
    }
  }
  const found = new Set<string>();
  const scan = (t: string) => {
    for (const m of t.matchAll(/0x[a-fA-F0-9]{40}/g)) found.add(m[0].toLowerCase());
  };
  if (url) scan(url);
  for (const k of ADDRESS_BODY_KEYS) {
    const v = body[k];
    if (typeof v === "string") scan(v);
  }
  return found.size === 1 ? [...found][0]! : null;
}

function balanceInBody(body: Record<string, unknown>): number | null {
  for (const k of ["balance", "balance_eth", "balance_wei", "eth", "wei", "value"]) {
    const v = body[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

function fxPairFromUrlAndBody(url: string | null, body: Record<string, unknown>): { base: string; quote: string } | null {
  const pick = (get: (k: string) => unknown) => {
    for (const [bk, qk] of [["from", "to"], ["base", "quote"], ["base", "symbols"]] as const) {
      const b = get(bk);
      const q = get(qk);
      if (typeof b === "string" && typeof q === "string" && /^[A-Za-z]{3}$/.test(b) && /^[A-Za-z]{3}$/.test(q)) {
        return { base: b.toUpperCase(), quote: q.toUpperCase() };
      }
    }
    return null;
  };
  if (url) {
    try {
      const u = new URL(url);
      const fromQuery = pick((k) => u.searchParams.get(k));
      if (fromQuery) return fromQuery;
      const fromPath = fxPairOf(u.pathname);
      if (fromPath) return fromPath;
    } catch {
      /* 本文で決める */
    }
  }
  return pick((k) => body[k]) ?? (typeof body.pair === "string" ? fxPairOf(body.pair) : null);
}

/** 為替として照合するのは、両側が法定通貨の組だけ（ETH-USD のような暗号資産の組を為替にしない）。 */
function fiatPairFromUrlAndBody(url: string | null, body: Record<string, unknown>): { base: string; quote: string } | null {
  const pair = fxPairFromUrlAndBody(url, body);
  const fiat = (c: string) => c === "USD" || FIAT.has(c);
  return pair && fiat(pair.base) && fiat(pair.quote) ? pair : null;
}

function fxPairOf(text: string): { base: string; quote: string } | null {
  const m = /\b([A-Z]{3})\s*[/\-]\s*([A-Z]{3})\b/i.exec(text);
  if (!m) return null;
  return { base: m[1]!.toUpperCase(), quote: m[2]!.toUpperCase() };
}

function tryField(field: L3Field, input: L3ClassifyInput, body: Record<string, unknown>): L3Classified | null {
  const hay = haystackOf(input);
  const path = pathOf(input.resourceUrl);

  if (field === "crypto_price") {
    if (!CRYPTO_HINTS.test(hay) && !CRYPTO_HINTS.test(path)) return null;
    if (!hasPriceShape(body)) return null;
    // 2026-11-30 の点検で、建値やトークンの取り違えで正しい価格を off と言う筋が続いたため、許可の側で決める:
    // USD 建てだと言え、トークンの番地を持たず、銘柄がちょうど 1 つのときだけ照合する。
    if (!quotedInUsd(input.resourceUrl, body)) return null;
    if (namesTokenContract(input.resourceUrl, body)) return null;
    const sym = symbolFromUrlAndBody(input.resourceUrl, body);
    if (!sym) return null;
    return { field, symbol: sym };
  }

  if (field === "fx_rate") {
    if (!FX_HINTS.test(hay) && !FX_HINTS.test(path)) return null;
    if (!hasPriceShape(body)) return null;
    // 通貨の組は URL と本文からだけ読む（説明文の例の組を拾わない）。
    const pair = fiatPairFromUrlAndBody(input.resourceUrl, body);
    if (!pair) return null;
    if (pair.base === pair.quote) return null;
    return { field, base: pair.base, quote: pair.quote };
  }

  if (field === "base_gas") {
    if (!GAS_HINTS.test(hay) && !GAS_HINTS.test(path)) return null;
    // Base のガス代だけ。他の鎖のガス代を Base の値と比べない。
    if (!namesOnlyBase(input.resourceUrl, body)) return null;
    if (!hasPriceShape(body)) return null;
    return { field };
  }

  if (field === "base_balance") {
    if (!BALANCE_HINTS.test(hay) && !BALANCE_HINTS.test(path)) return null;
    // Base の残高だけ。他の鎖の残高を Base の値と比べない。
    if (!namesOnlyBase(input.resourceUrl, body)) return null;
    const addr = balanceAddressOf(input.resourceUrl, body);
    const bal = balanceInBody(body);
    if (!addr || bal === null) return null;
    return { field, address: addr };
  }

  return null;
}

const POINT_IN_TIME_KEYS = [
  "date", "time", "timestamp", "ts", "from", "to", "start", "end", "interval", "period",
  "block", "blocknumber", "block_number", "blocktag", "block_tag", "height", "at", "as_of", "asof",
];

/** 過去の時点・期間を求めた応答か（date・block・interval 等のキーが query か本文の上位にある）。応答時刻の値と比べない。 */
export function asksForPointInTime(url: string | null, body: Record<string, unknown>): boolean {
  const keys = Object.keys(body).map((k) => k.toLowerCase());
  if (url) {
    try {
      for (const [k] of new URL(url).searchParams) keys.push(k.toLowerCase());
    } catch {
      /* 本文で決める */
    }
  }
  // from・to は為替の組の指定にも使うので、3 文字の通貨コードの値なら時点とみなさない。
  const fxKey = (k: string, v: unknown) => (k === "from" || k === "to") && typeof v === "string" && /^[A-Za-z]{3}$/.test(v);
  const urlParams = (() => {
    try {
      return url ? new URL(url).searchParams : null;
    } catch {
      return null;
    }
  })();
  return keys.some((k) => {
    if (!POINT_IN_TIME_KEYS.includes(k)) return false;
    const v = body[k] ?? urlParams?.get(k) ?? undefined;
    return !fxKey(k, v);
  });
}

/** Pure field classifier. Returns null when vet402 cannot confidently map the listing to one L3 field. */
export function classifyL3Field(input: L3ClassifyInput): L3Classified | null {
  const body = extractJsonScalars(input.bodyText);
  // 2026-11-30 点検: 過去の時点の値を応答時刻の照合値と比べて off にしない。
  if (asksForPointInTime(input.resourceUrl, body)) return null;
  const order: L3Field[] = ["base_balance", "base_gas", "fx_rate", "crypto_price"];
  for (const field of order) {
    const hit = tryField(field, input, body);
    if (hit) return hit;
  }
  return null;
}