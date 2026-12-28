// ============================================================
// 聞かれた method の掲載が無く、同じ URL の別の method の掲載がある時の答え（2026-12-29）。
// 使う口: GET /api/v1/check・decision?url=（無料）と前置きの文字の答え、MCP check_x402_seller、POST /api/v1/check/presign。
// 入口: otherMethodVerdicts（読む）・otherMethodSummary・otherMethodBlockNext・withOtherMethods（言う）。
//
//   - recommendation は null のまま。別の method の判定は other_methods の中と文でだけ言う。
//   - related_listings は BLOCK の掲載を出さないので、それだけを見ると BLOCK の売り手が「記録が無い」と読める。ここは BLOCK も言う。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import { rankNearListings, readNearListings } from "@/lib/resolve/related-listings";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type OtherMethodVerdict = { method: string; recommendation: Recommendation | null; check_url: string };
const OTHER_METHODS_MAX = 3;

export const checkUrlOf = (url: string, method: string | null, network: string | undefined): string =>
  `https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}${method ? `&method=${method}` : ""}${network ? `&network=${encodeURIComponent(network)}` : ""}`;

type Asked = { url: string; method: string | null; network?: string };

/**
 * out が「掲載も判定も無い」時だけ、同じ URL の別の method の判定を読む。read はその口が使う check の読み手で、呼び手の名簿も同じに当たる。
 * 読めなければ空にして、主の答えは落とさない。
 */
export async function otherMethodVerdicts(
  out: Pick<CheckSellerOutput, "not_in_catalog" | "recommendation">,
  readers: Pick<CheckSellerDeps, "resolve" | "nearListings">,
  { url, method, network }: Asked,
  read: (input: { url: string; method: string; network?: string }) => Promise<CheckSellerOutput>,
): Promise<OtherMethodVerdict[]> {
  if (!out.not_in_catalog || out.recommendation !== null) return [];
  try {
    const near = rankNearListings(url, method ?? undefined, await (readers.nearListings ?? readNearListings)(url));
    const methods = [...new Set(near.filter((n) => n.relation === "other_method").map((n) => n.row.method.toUpperCase()))].slice(0, OTHER_METHODS_MAX);
    const rows = await Promise.all(
      methods.map(async (m) => {
        const other = await read({ url, method: m, ...(network ? { network } : {}) });
        return other.not_in_catalog && other.recommendation === null ? [] : [{ method: m, recommendation: other.recommendation, check_url: checkUrlOf(url, m, network) }];
      }),
    );
    return rows.flat();
  } catch (error) {
    logServerErrorSafe("other_methods", error);
    return [];
  }
}

const blockedOf = (others: readonly OtherMethodVerdict[]): OtherMethodVerdict | undefined => others.find((o) => o.recommendation === "BLOCK");

/** どの口も同じ文。どの method の記録があり、その判定は何か。method を言わない問いは GET と POST を見ている（resolve の規則）。 */
export function otherMethodFact(others: readonly OtherMethodVerdict[], method: string | null): string {
  const list = others.map((o) => `${o.method} (${o.recommendation ?? "no verdict"})`).join(", ");
  return `vet402 has a record of this URL with another method: ${list}. It has none for ${method ? "the method you asked about" : "GET or POST"}`;
}

export const OTHER_METHOD_STOP = "Do not pay before your user decides.";

/** check の summary.answer と前置きの文字の答え。lead は口の出だし。BLOCK があれば、記録の話より先に止める。 */
export const otherMethodAnswer = (others: readonly OtherMethodVerdict[], lead: string, method: string | null): string =>
  `${lead} ${blockedOf(others) ? `${OTHER_METHOD_STOP} ` : ""}${otherMethodFact(others, method)}.`;

/** check の次の一手。BLOCK があれば止める文だけ。無ければ、記録が無い時の文に、その method で引く URL を足す。 */
export const otherMethodCheckNext = (others: readonly OtherMethodVerdict[], unknownStep: string): string =>
  otherMethodBlockNext(others) ?? `${unknownStep} For the record with ${others[0]!.method}, check it with method=${others[0]!.method}: ${others[0]!.check_url}`;

/** presign の summary。 */
export function otherMethodSummary(others: readonly OtherMethodVerdict[], method: string | null): string {
  const blocked = blockedOf(others) !== undefined;
  return (
    `${blocked ? `${OTHER_METHOD_STOP} ` : ""}${otherMethodFact(others, method)}, so it compared nothing. ` +
    (blocked ? "Tell your user about the BLOCK." : "Check the method you will call, and ask your user before you pay without a record.")
  );
}

/** 別の method の判定が BLOCK の時の次の一手。記録が無い時の文（利用者が許せば払ってよい）だけを返さない。 */
export function otherMethodBlockNext(others: readonly OtherMethodVerdict[]): string | null {
  const row = blockedOf(others);
  return row ? `${OTHER_METHOD_STOP} vet402 answers BLOCK for this URL with ${row.method}: ${row.check_url}` : null;
}

/** 答えに欄を足し、BLOCK がある時は文字の next_action も止める側にする。無ければ渡された物をそのまま返す。 */
export function withOtherMethods<T extends object>(out: T, others: readonly OtherMethodVerdict[]): T & { other_methods?: OtherMethodVerdict[] } {
  if (others.length === 0) return out;
  const { next_action } = out as { next_action?: unknown };
  const stop = otherMethodBlockNext(others);
  return { ...out, other_methods: [...others], ...(stop && (typeof next_action === "string" || next_action === null) ? { next_action: stop } : {}) };
}
