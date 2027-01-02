import { NextRequest, NextResponse } from "next/server";
import { changesNothing } from "@/lib/api/query-fault";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { publicRateLimit } from "@/lib/api/public-route";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { celoAcceptMaterial } from "@/lib/answer/celo-accept-verdict";
import { resolveForRouteAnyNetwork } from "@/lib/resolve/lookup";
import { ACCEPTED_QUERY_FORMS, classifyQuery, explainInvalidQuery } from "@/lib/resolve/classify";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isKeylessRequest, recordClientUsage } from "@/lib/api/client-usage";
import { recordKeyedClientUsageAfterAuth } from "@/lib/api/client-usage-keyed";
import { resolveValidApiKeyId } from "@/lib/keyless-daily/gate";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { rateLimitPolicyHeader } from "@/lib/api/ip-rate-limit";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";

const KEYLESS_POLICY = rateLimitPolicyHeader(RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);

/** Keyless validation errors must not be CDN-shared with per-IP RateLimit-Remaining (same as /check). */
function keylessPrivateHeaders(headers: Record<string, string>): Record<string, string> {
  return { ...headers, "RateLimit-Policy": KEYLESS_POLICY, "Cache-Control": "private, no-store" };
}

// §7.3 / §9.1: GET /api/v1/resolve?q={url|domain|address|tx|payee_id}[&method=GET|POST|…]
// キー不要。ID を持たない呼び手が「この URL / この受取先 / この tx は何か」を
// 1 回で引く入口。判定は返さない（それは /resources/{id}/decision）。
const RESOLVE_QUERY: readonly string[] = ["q", "method", "network"];
/**
 * domain は q の別名（ドメインを引く人が、その名前で送る）。両方あって違えば conflict。domain が無い時は、送られた引数をそのまま返す。
 */
function withDomainAlias(sent: URLSearchParams): { params: URLSearchParams; conflict: boolean } {
  const values = [...new Set([...sent.getAll("domain"), ...sent.getAll("q")].map((v) => v.trim()))];
  if (!sent.has("domain")) return { params: sent, conflict: false };
  const params = new URLSearchParams(sent);
  params.delete("domain");
  params.set("q", sent.get("q") ?? sent.get("domain")!);
  return { params, conflict: values.length > 1 };
}
const DOMAIN_CONFLICT = "domain and q mean the same here, and the values you sent differ. Send one of them.";
const METHOD_FORM = /^[A-Za-z]{1,10}$/;

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  const gate = await publicRateLimit(request, "resolve", RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const { params: sent, conflict } = withDomainAlias(request.nextUrl.searchParams);
  if (conflict) {
    return NextResponse.json(
      errorBody({ error: "invalid_query", expected: "q", message: DOMAIN_CONFLICT, documentation: "https://vet402.com/docs/api#endpoints" }),
      { status: 400, headers: keylessPrivateHeaders(gate.headers) },
    );
  }
  const q = sent.get("q");
  // 2026-09-29 再監査（DX）: 400 の本文に原因（message）と直した q（suggestion）を載せる。
  // error / expected / query は従来どおり（既存の呼び手が見ている鍵を変えない）。
  const invalid = explainInvalidQuery(q);
  if (!q || invalid) {
    const body: Record<string, unknown> = {
      error: "invalid_query",
      expected: "q",
      message: invalid?.message ?? "q is required.",
      accepted: ACCEPTED_QUERY_FORMS,
      documentation: "https://vet402.com/docs/api#endpoints",
    };
    if (invalid?.suggestion) {
      body.suggestion = invalid.suggestion;
      // q だけ直し、method と network は送られたまま残す。読まない引数があれば、落とした URL は渡さない。
      const next = new URLSearchParams(sent);
      // 2 つ送られた名前や読めない網・method は、どれを指したか決められないので、直した URL を出さない。
      const once = RESOLVE_QUERY.every((k) => next.getAll(k).length <= 1);
      next.set("q", invalid.suggestion);
      const unread = [...new Set(next.keys())].filter((k) => !RESOLVE_QUERY.includes(k));
      for (const k of unread) if (changesNothing(k)) next.delete(k);
      if (once && unread.every(changesNothing) && parseListingNetworkQuery(next.get("network")).ok && METHOD_FORM.test(next.get("method") ?? "GET")) body.next = `https://vet402.com/api/v1/resolve?${next.toString()}`;
    }
    if (q && q.trim().length > 0 && q.length <= 2048) body.query = classifyQuery(q);
    return NextResponse.json(body, { status: 400, headers: keylessPrivateHeaders(gate.headers) });
  }
  // 2026-09-29 監査 7 周目: `method`（任意）で URL の問いを 1 つの method に絞る。支払う側が
  // 「払う method の正規の resource_id」を得るため。英字 1〜10 文字以外は 400 invalid_method。
  const methodRaw = sent.get("method");
  if (methodRaw !== null && !METHOD_FORM.test(methodRaw)) {
    return NextResponse.json(
      errorBody({ error: "invalid_method", expected: "method", message: "method must be an HTTP method name such as GET or POST.", documentation: "https://vet402.com/docs/api#endpoints" }),
      { status: 400, headers: keylessPrivateHeaders(gate.headers) },
    );
  }
  const networkRaw = sent.get("network");
  const networkParsed = parseListingNetworkQuery(networkRaw);
  if (!networkParsed.ok) {
    return NextResponse.json(
      {
        error: "invalid_network",
        expected: "network",
        message: "network must be a CAIP-2 id or a published slug such as base or solana.",
        documentation: "https://vet402.com/docs/api#endpoints",
      },
      { status: 400, headers: keylessPrivateHeaders(gate.headers) },
    );
  }
  try {
    const resolveOpts = {
      // 2026-12-16: method の行が無く別の method の行があれば method_fallback に載せる（この route だけ）。
      ...(methodRaw ? { method: methodRaw.toUpperCase(), methodFallback: true } : {}),
      ...(networkParsed.pickOpts.network ? { network: networkParsed.pickOpts.network } : {}),
    };
    const { result, usageNetwork } = await resolveForRouteAnyNetwork(q, resolveOpts);
    // 別の網の掲載の 402 が Celo を受け付けていれば、判定の入口が答えるので、ここで止めない（規則 2027-01-05.1）。
    const named = networkParsed.pickOpts.network;
    const answeredOnCelo = result.network_unmatched && result.resource && named ? (await celoAcceptMaterial(result.resource, named, new Date())) !== null : false;
    const { network_unmatched: unmatched, ...rest } = result;
    const resultForCaller = unmatched && answeredOnCelo ? rest : result;
    // 2026-10-07 / 10-11: 鍵なしの呼び出しを、決まった client の名前に寄せて日別の件数で数える（応答の後・失敗しても
    // 応答は変わらない）。数えるのは 200 を返すときだけ（decision と同じ。400 と 503 は枠を消費するが数えない）。
    // このルートは Authorization を読まない（鍵つきでも同じ IP 枠・同じ答え）が、SDK と MCP サーバは鍵が設定されて
    // いれば resolve にも Authorization を付ける。付いている呼び出しは「鍵なし」の数に入れない（独立した点検・高）。
    if (isKeylessRequest(request.headers)) recordClientUsage(request.headers, "resolve", usageNetwork);
    // 2026-12-07: 鍵つきは応答の後に鍵を 1 回照合し、有効な鍵のときだけ client_usage_keyed_daily に足す（答えは変えない）。
    else recordKeyedClientUsageAfterAuth(request, "resolve", resolveValidApiKeyId);
    return NextResponse.json(resultForCaller, { headers: gate.cacheHeaders });
  } catch (error) {
    logServerErrorSafe("resolve", error);
    return NextResponse.json(
      errorBody({ error: "resolve_unavailable", message: RECORDS_UNREADABLE_MESSAGE }),
      { status: 503, headers: keylessPrivateHeaders(gate.headers) },
    );
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
