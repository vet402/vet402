// ============================================================
// 引数の名前の間違いを教える（2026-12-28）。値は読まず、写さず、読み替えない。名前も写さない（打ち間違いで鍵が名前の側に入りうる）。
// 入口: checkParamHint、findParamHint。
// ============================================================
import { FIND_QUERY_DISCOVERY, freeFindQueryKeys } from "@/lib/find/find-discovery-query";
import { CHECK_EXAMPLE_URL, FIND_EXAMPLE_URL } from "./entry";

export type ParamHint = { expected: string; hint: string; example: string };

const has = (p: URLSearchParams, name: string) => p.getAll(name).some((v) => v !== "");
const others = (p: URLSearchParams, own: readonly string[]) => [...p.keys()].some((k) => !own.includes(k));

/** check と decision: url が無い時だけ。何も送られていない時は今までの文で足りる。 */
export function checkParamHint(params: URLSearchParams, example: string = CHECK_EXAMPLE_URL): ParamHint | null {
  if (has(params, "url") || !(others(params, ["url", "method", "network"]) || params.has("url"))) return null;
  return {
    expected: "url",
    hint: "This route takes the x402 URL in the query parameter named url. Send it URL-encoded. In a shell: curl -sLG with --data-urlencode 'url=<your URL>', in single quotes, a single quote in the URL written as %27.",
    example,
  };
}

const FIND_OWN = [...freeFindQueryKeys(new URLSearchParams()), ...FIND_QUERY_DISCOVERY];

/** find: q も url も無い時だけ。 */
export function findParamHint(params: URLSearchParams): ParamHint | null {
  if (has(params, "q") || has(params, "url") || !(others(params, FIND_OWN) || params.has("q") || params.has("url"))) return null;
  return {
    expected: "q",
    hint: "This route takes the job in the query parameter named q, 3 to 80 characters. To start from an x402 URL, send it in the parameter named url. Send one of the two.",
    example: FIND_EXAMPLE_URL,
  };
}
