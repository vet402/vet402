// ============================================================
// 覚えやすい URL（2026-12-28）: https://vet402.com/find/<仕事の言葉> と https://vet402.com/tx/<網>/<取引> の道を読む純関数。
// proxy と route が同じ関数で読む（route は proxy が付けたヘッダだけを読む）。DB も外も読まない。
//
// 網の無い /tx/<取引> は network が null。形で決まる物（networkByForm: Solana の base58、Hedera の取引 ID）はその網で読み、
// EVM・XRPL・Stellar の 16 進は形では決まらないので、route が vet402 の索引を 1 回引く。
// 全部の網の RPC を試すことはしない（鍵なしの 1 回で外の RPC を何本も使う口になる）。
// 入口: parseShortUrl、networkByForm、shortUrlPathOf。
// ============================================================
import { canonicalNetworkId, isKnownNetworkFilterInput } from "@/lib/observatory/chains";
import { isWellFormedSettlementTx } from "@/lib/validation/settlement-tx";

/** GET /api/v1/find の q と同じ長さ（tests/short-urls-1228.test.ts が突き合わせる）。 */
export const FIND_WORDS_MIN = 3;
export const FIND_WORDS_MAX = 80;

/** find_list は断りでなく、/find だけを開いた人への仕事の一覧（200）。 */
export type ShortUrlRefusal = "find_list" | "find_words" | "find_url" | "tx_form" | "tx_network";
export type ShortUrlTarget =
  | { kind: "find"; words: string }
  | { kind: "tx"; network: string | null; transaction: string }
  | { kind: "refused"; reason: ShortUrlRefusal };

const no = (reason: ShortUrlRefusal): ShortUrlTarget => ({ kind: "refused", reason });
/** 制御文字・書式文字・行の区切り。 */
const UNSAFE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

function decoded(raw: string): string | null {
  try {
    const text = decodeURIComponent(raw);
    return UNSAFE_RE.test(text) ? null : text;
  } catch {
    return null;
  }
}

function findTarget(raw: string): ShortUrlTarget {
  // 打たれた + は空白、%2B は + のまま（c%2B%2B）。
  const text = decoded(raw.replace(/\+/g, "%20"));
  if (text === null) return no("find_words");
  if (/^\s*(?:https?:|www\.)|:\/\/?/i.test(text)) return no("find_url");
  const words = text.replace(/[\s_/-]+/gu, " ").trim();
  if (/^[\s/]*$/.test(text)) return no("find_list");
  if (words.length < FIND_WORDS_MIN || words.length > FIND_WORDS_MAX || !/[\p{L}\p{N}]/u.test(words)) return no("find_words");
  return { kind: "find", words };
}

/** 打たれた網の名前を CAIP-2 に。知らない名前は null。base-mainnet・bnb-chain・8453 も読む。 */
export function shortNetworkId(raw: string): string | null {
  const name = raw.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 :._-]{0,127}$/.test(name)) return null;
  if (/^\d{1,18}$/.test(name)) return `eip155:${name}`;
  for (const spelling of [name, name.replace(/[-_ ]mainnet$/i, ""), name.replace(/[-_]/g, " ")]) {
    const id = canonicalNetworkId(spelling);
    // 答えの JSON の行に写すので、知っている網だけ（作った名前に文を入れさせない）。番号だけの eip155 は文にならない。
    if (/^eip155:\d{1,18}$/.test(id) || isKnownNetworkFilterInput(id)) return id;
  }
  return null;
}

/** 形だけで決まる網。無ければ null。 */
export function networkByForm(transaction: string): string | null {
  if (isWellFormedSettlementTx(transaction, "solana")) return canonicalNetworkId("solana");
  return isWellFormedSettlementTx(transaction, "hedera") ? canonicalNetworkId("hedera") : null;
}

const isTx = (s: string) => (["evm", "solana", "xrpl", "hedera"] as const).some((chain) => isWellFormedSettlementTx(s, chain));

function txTarget(raw: string): ShortUrlTarget {
  const text = decoded(raw);
  if (text === null) return no("tx_form");
  const parts = text.split("/").filter(Boolean);
  if (parts.length < 1 || parts.length > 2) return no("tx_form");
  // 網と取引の順は、どちらで打たれても読む。
  const [first, second] = parts as [string, string?];
  const transaction = second === undefined || (isTx(first) && !isTx(second)) ? first : second;
  if (!isTx(transaction)) return no("tx_form");
  if (second === undefined) return { kind: "tx", network: null, transaction };
  const network = shortNetworkId(transaction === first ? second : first);
  return network === null ? no("tx_network") : { kind: "tx", network, transaction };
}

/** null は「この形ではない」（いつもの頁として進む）。 */
export function parseShortUrl(pathname: string): ShortUrlTarget | null {
  const m = /^\/(find|tx)(?:\/(.*))?$/is.exec(pathname);
  if (!m) return null;
  return m[1]!.toLowerCase() === "find" ? findTarget(m[2] ?? "") : txTarget(m[2] ?? "");
}

/** 読めた物を、もう一度 parseShortUrl に掛けると同じ物になる道に書き直す。proxy がヘッダに入れる。 */
export function shortUrlPathOf(t: Exclude<ShortUrlTarget, { kind: "refused" }>): string {
  if (t.kind === "find") return `/find/${encodeURIComponent(t.words)}`;
  return `/tx/${t.network === null ? "" : `${encodeURIComponent(t.network)}/`}${encodeURIComponent(t.transaction)}`;
}
