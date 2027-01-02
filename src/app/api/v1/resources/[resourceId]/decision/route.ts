import { NextRequest, NextResponse } from "next/server";
import { authorizeDecisionRequest, refundRateLimitUnits, withRateLimitHeaders, type AuthorizedContext } from "@/lib/api/guard";
import { publicRateLimit } from "@/lib/api/public-route";
import { refundIpRateLimit } from "@/lib/api/ip-rate-limit";
import { DECISION_KEYLESS_LIMIT, DECISION_KEYLESS_WINDOW_MS, keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { keylessDecisionNextStep } from "@/lib/api/next-step";
import { isDecisionKeylessReadEnabled } from "@/lib/config/env";
import { getIdempotentResponse, idempotencyKeyHash, saveIdempotentResponse } from "@/lib/api/idempotency";
import {
  ManualListLookupSession,
  decidePayeeWithManualList,
  decidePayerWithManualList,
  sellerWalletsForManualList,
} from "@/lib/decision/manual-list-enforce";
import { decide, presentDecision, type DecisionResult } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import { getVerdictAlternativesIndexCached } from "@/lib/alternatives/cache";
import { settledVerdictAlternativePicksOf, walletByAlternativeKey, wantsVerdictAlternatives } from "@/lib/alternatives/pick";
import { ALTERNATIVE_CONFIRM_BUDGET_MS, productionAlternativeGate } from "@/lib/alternatives/confirm";
import { getDb } from "@/lib/db/client";
import { evaluateCallerPolicy, parseCallerPolicy, type CallerPolicyInput } from "@/lib/decision/caller-policy";
import { SHA256_HEX_RE, parsePartyId, payeeId as toPartyId } from "@/lib/ids/canonical";
import { celoAcceptMaterial, isCeloNamedNetwork, type CeloAcceptMaterial } from "@/lib/answer/celo-accept-verdict";
import { applyPayToSanctionsToSellerAnswer } from "@/lib/decision/payto-sanctions-enforce";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import { networkUnmatchedDeliveredFields, readDeliveredOnNetwork } from "@/lib/answer/delivered-on-network";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { getEndpointWithNetwork, getResource, getResourceWithNetwork, hostListingSummary } from "@/lib/resolve/lookup";
import { recordRestHostLookup } from "@/lib/api/host-lookup";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { lookupCallerMaterial } from "@/lib/decision/lookup-caller";
import { recordClientUsage } from "@/lib/api/client-usage";
import { recordRefusedResponse } from "@/lib/kpi/entry-counts";
import { scheduleKeylessCallerRecord } from "@/lib/api/keyless-callers";
import { recordDecisionUsage, usageChainOf } from "@/lib/api/decision-usage";
import {
  decisionLogCanonicalSellerUrl,
  decisionLogFromResourceDecision,
  decisionLogPayTo,
  recordDecisionLog,
} from "@/lib/api/decision-log";
import { recordKeyedClientUsage, recordPaidClientUsage } from "@/lib/api/client-usage-keyed";
import { attachVerdictReceipt, decisionReceiptSignInput } from "@/lib/receipts/verdict-receipt";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { keylessDailyHttpGate } from "@/lib/keyless-daily/gate";
import { OVERAGE_ROUTE_RESOURCE_DECISION, keylessDailyEnabled, overagePriceAtomic } from "@/lib/keyless-daily/config";
import { isPaymentAuthorization } from "@/lib/keyless-daily/usage";
import { mcpDeps } from "@/lib/mcp/deps";
import { filterListedAlternatives } from "@/lib/api/check-seller-manual-list";
import type { CheckSellerDeps } from "@/lib/mcp/check-seller-deps";
import { errorBody } from "@/lib/api/error-body";
import { ignoredQuery } from "@/lib/api/ignored-query";
import { withNetworkCap } from "@/lib/answer-summary/network-cap";
import { twinOfDecision } from "@/lib/decision/twin-hold";
import { evidenceAgeOnNetwork, scopeOnDeclared, scopeToNetwork, type TwinVerdict } from "@/lib/decision/network-terms";
import { DECISION_QUERY, payLead, spendingLimitLead, suggestDecisionQuery } from "@/lib/decision/pay-lead";

export { DECISION_KEYLESS_LIMIT };

// §9.1: GET /api/v1/resources/{resource_id}/decision?role=payer|payee&caller_dialect=v1|v2
//   role=payer  「このURLは今、宣言どおり届くか」→ 売り手事実 + 判定
//   role=payee  「この支払元を通してよいか」→ payer 必須。買い手事実 + 判定
// facts と recommendation は同じ応答に同居する。facts を省く経路は無い。
// Idempotency-Key（§9.3）: 同一 (キー, resource, role, payer, key) の再試行は
// 10 分間、レート単位を二重に消費せず、**保存した応答をそのまま返す**（再計算しない）。
// 2026-09-04 監査 B・P2: 以前はプロセス内 Map で「見た」ことだけを覚え、再送は毎回
// 再計算していた。Vercel の別インスタンスに落ちた再送は初回扱いになり同じキーで
// 違う応答が返り得た。保存先は decision_idempotency（src/lib/api/idempotency.ts）。
// 鍵なし読み取り（AQ-053・2026-09-07 Takeshi 承認）: Authorization ヘッダが**無い**呼び出しは
// IP ごと DECISION_KEYLESS_LIMIT 回/分で答える（census/summary と同じ publicRateLimit・語彙は
// `rate_limited`）。本文は鍵ありと同一。鍵ありは従来の月次プラン枠のままで、この IP 枠には
// 掛からない。ヘッダはあるが鍵が違う呼び出しは匿名に**落とさず** 401 のまま——落とすと
// 鍵を打ち間違えた顧客の WL/BL（§13 私的ポリシー）が黙って外れた答えを受け取る。
// 鍵なしでは Idempotency-Key を扱わない（月次単位の二重消費という守る対象が無い）。
// DECISION_KEYLESS_READ=0 で従来の 401 に戻す。
// 早期 return（400 / 404 / 503・2026-09-07 監査 A7＋追加3）: admit 以降のどの return も `fail()` → `finish()` を
// 通す。以前は 404 と 400 が枠のヘッダ無しで返り、鍵なしは refund の経路も無く枠だけ消費していた。
// 規則は鍵ありに揃える——鍵ありが月次単位を refund するのと同じく、鍵なしも IP 枠の 1 回分を戻す。
// 呼び手の policy（2026-09-07・WINDOW_PLAN §16.3）: `amount_usd` / `max_per_tx_usd` / `min_l1_deliveries`
// を受けると、判定と同じ文書に `caller_policy` を足し、SDK と同じ語（`price_above_ceiling` 等）で
// 答える。§16.3 の A/B で「ツールが返さない語は Recipe があっても出ない」ことが実測されたので、
// 語を製品側で返す。判定（`recommendation`）は書き換えない。クエリが無ければ何も足さない。
// role=payee には当てない（価格と売り手の床は role=payer の問い。SDK も payer しか引かない）。
// Idempotency-Key の材料にも policy を含める——同じキーで違う policy を送った再送に、
// 別の policy で保存した応答を返さない。保存するのは判定本体だけで、policy は取り出すたびに当てる
// （純関数なので同じ材料には同じ答えが出る）。
// 移行期の score（2026-09-29.3・監査 6 周目）: 既定の応答には載せない。`include_score=1` のときだけ
// `score`（superseded_by: "recommendation"・判定には使わない）を返す。SDK と MCP は判定の score を読まない。
// 保存（冪等）とキャッシュは score 付きの全体で持ち、配る直前に presentDecision を通す。
// 表記の揺れ（2026-09-29 監査 7 周目・高）: resource_id の完全一致が無ければ別名の表で正規の id に直す
// （getResource・src/lib/resolve/aliases.ts）。それでも無い 404 は、`url=` があればそのホストに掲載があるかを
// `host_known` で返す（notFoundBody）。`error` の語は `not_found` のまま。
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type RouteContext = { params: Promise<{ resourceId: string }> };

const IDEMPOTENCY_TTL_MS = 10 * 60_000;

/**
 * 冪等の材料。network は名乗ったときだけ足す。省略の再送は、network を材料に入れる前に
 * 保存したハッシュのまま 10 分間ヒットする（デプロイを跨いでも二重に枠を使わない）。
 * allow_without_l1 と caller_dialect も同じく、渡したときだけ名前つきで足す。
 * 材料に入れない引数: include_score（配る直前に当てる）と url（404 の本文だけに使い、404 は保存しない）。
 */
export function decisionIdempotencyParts(input: {
  apiKeyId: string;
  resourceId: string;
  role: string;
  payerId: string | null;
  callerPolicy: CallerPolicyInput | null;
  namedNetwork: string | null;
  /** 判定を変える引数。既定（false・省略）は材料に足さない。 */
  allowWithoutL1?: boolean;
  callerDialect?: string | null;
  idemKey: string;
}): string[] {
  const parts = [
    input.apiKeyId,
    input.resourceId,
    input.role,
    input.payerId ?? "-",
    input.callerPolicy ? JSON.stringify(input.callerPolicy) : "-",
  ];
  if (input.namedNetwork) parts.push(input.namedNetwork);
  if (input.allowWithoutL1) parts.push("allow_without_l1=true");
  if (input.callerDialect) parts.push(`caller_dialect=${input.callerDialect}`);
  parts.push(input.idemKey.slice(0, 128));
  return parts;
}

/** デプロイ前の保存（network を材料に入れる前）を、名乗った網が主の出品の網と一致するときだけ返す。 */
async function savedPrimaryMatchesNamedNetwork(body: unknown, namedNetwork: string): Promise<boolean> {
  if (typeof body !== "object" || body === null) return false;
  const id = (body as { subject?: { observatory_id?: unknown } }).subject?.observatory_id;
  if (typeof id !== "string") return false;
  const row = await getEndpointWithNetwork(id);
  if (!row?.network) return false;
  return usageChainOf(row.network) === namedNetwork;
}

/** 鍵あり（月次枠）か鍵なし（IP 枠）かで、返金と応答ヘッダの付け方が変わる。 */
type Caller =
  | { kind: "keyed"; ctx: AuthorizedContext }
  | { kind: "keyless"; headers: Record<string, string>; bucketKey: string };

function hasAuthorizationHeader(request: NextRequest): boolean {
  return (request.headers.get("authorization") ?? "").trim() !== "";
}

async function admit(request: NextRequest): Promise<{ ok: true; caller: Caller } | { ok: false; error: NextResponse }> {
  // With the daily cap on, an MPP credential (`Authorization: Payment …`) is a payment, not a key.
  const mppPayment = keylessDailyEnabled() && isPaymentAuthorization(request);
  if (isDecisionKeylessReadEnabled() && (!hasAuthorizationHeader(request) || mppPayment)) {
    const gate = await publicRateLimit(request, "decision", DECISION_KEYLESS_LIMIT, DECISION_KEYLESS_WINDOW_MS);
    if (!gate.ok) {
      // 2026-11-29: 毎分の枠の 429 は、鍵ありなら掛からない枠。語は rate_limited のまま、鍵の取り方を足す。
      if (gate.response.status !== 429) return { ok: false, error: gate.response };
      return {
        ok: false,
        error: NextResponse.json(
          { error: "rate_limited", ...keylessDecisionNextStep(keylessDecisionPerMinute()) },
          { status: 429, headers: gate.response.headers },
        ),
      };
    }
    return { ok: true, caller: { kind: "keyless", headers: gate.headers, bucketKey: gate.bucketKey } };
  }
  const auth = await authorizeDecisionRequest(request);
  if (!auth.ok) {
    auth.error.headers.set("Cache-Control", "private, no-store");
    return { ok: false, error: auth.error };
  }
  return { ok: true, caller: { kind: "keyed", ctx: auth.ctx } };
}

function refund(caller: Caller): void {
  if (caller.kind === "keyed") void refundRateLimitUnits(caller.ctx, 1, caller.ctx.rateLimit);
  else void refundIpRateLimit(caller.bucketKey);
}

/** 鍵ありの答えは持ち主の名簿を含むので、共有キャッシュに置かせない。鍵なしの判定応答には Cache-Control を付けない。 */
function finish(caller: Caller, res: NextResponse): NextResponse {
  if (caller.kind === "keyed") {
    res.headers.set("Cache-Control", "private, no-store");
    return withRateLimitHeaders(res, caller.ctx.rateLimit);
  }
  for (const [k, v] of Object.entries(caller.headers)) res.headers.set(k, v);
  return res;
}

/** 早期 return の唯一の形: 枠を戻し、枠のヘッダを付けて、エラー語を返す（A7）。`finish` を通らない return を書かない。 */
// 2026-09-29 ペルソナ監査: エラーの語だけでは次に何をすればよいか分からない。`error` の語は変えず（SDK が読む）、
// 何が起きたかと次の一手を `message` に足す。
const FAIL_MESSAGES: Record<string, string> = {
  invalid_resource_id:
    "resource_id must be 64 lowercase hex characters (sha256). Get it from a URL with GET /api/v1/resolve?q=<the URL that answers 402>, then call this path again.",
  invalid_role: "role must be payer (before you pay) or payee (before you serve a buyer). Example: ?role=payer",
  invalid_caller_dialect: "caller_dialect must be v1 or v2. Example: ?caller_dialect=v2",
  payer_required: "role=payee needs payer, the address of the buyer. Example: ?role=payee&payer=0x1111111111111111111111111111111111111111",
  invalid_include_score: "include_score must be 0 or 1. Leave it out to get the decision without the old score.",
  invalid_network: "network must be a CAIP-2 id or a published slug. Example: ?network=eip155:8453 or ?network=base",
  invalid_amount_usd: "amount_usd must be the price in the 402 in USD, 0 or more. Example: amount_usd=0.007",
  invalid_policy:
    "max_per_tx_usd must be a number above 0, and require_vet402_allow must be true or false. false also needs min_l1_deliveries of 1 or more. These work with role=payer. Example: ?role=payer&amount_usd=0.007&max_per_tx_usd=0.01",
  invalid_evidence_policy: "min_l1_deliveries must be a whole number, 0 or more. Example: min_l1_deliveries=1",
  not_found: "No listing has this resource_id. Get it from GET /api/v1/resolve?q=<https URL>.",
  decision_unavailable: "vet402 could not read its records, so there is no decision. Do not read this as ALLOW. Ask again in 30 seconds.",
};

function fail(caller: Caller, status: number, error: string): NextResponse {
  refund(caller);
  const message = FAIL_MESSAGES[error] ?? "The request could not be read. The documentation lists the query parameters.";
  return finish(caller, NextResponse.json(errorBody({ error, message }), { status }));
}

/**
 * 404 の本文（2026-09-29 監査 7 周目・高）。`error: "not_found"` は従来どおり（凍結中の SDK はこの語だけを読む）。
 * `url=` を受けたら、その URL と同じホスト（サブドメインは含めない）に**掲載中**の出品があるかを `host_known`、
 * その受取人の人数を `host_sellers` で返す。取り下げ済みだけのホストは false。url が無い・正規形にならないときは null。
 * 受取人が 1 人のホストの未掲載の URL は、その売り手の掲載の別の書き方かもしれない（MCP は払わない）。
 * 共有ホスト（受取人 2 人以上）の未掲載の売り手は、判定なし（MCP の resource_unresolved）。
 */
async function notFoundBody(rawUrl: string | null, network: string | null): Promise<Record<string, unknown>> {
  let summary: { known: boolean; sellers: number } | null = null;
  if (rawUrl && rawUrl.length <= 2048) {
    try {
      summary = await hostListingSummary(rawUrl);
    } catch (error) {
      logServerErrorSafe("decision.host_known", error);
      summary = null;
    }
  }
  const hostKnown = summary ? summary.known : null;
  const resolveUrl = `https://vet402.com/api/v1/resolve?q=${encodeURIComponent(rawUrl && summary ? rawUrl : "<url>")}${network ? `&network=${encodeURIComponent(network)}` : ""}`;
  const message =
    summary?.known === true
      ? summary.sellers > 1
        ? `No listing has this resource_id. vet402 has listings from ${summary.sellers} sellers on this URL's host, so an unlisted URL there is judged by nothing here; ` +
          "resolve the URL with /api/v1/resolve (add &method=<METHOD>) before you pay."
        : "No listing has this resource_id, but vet402 has a live listing on this URL's host, so the id may be another spelling of a listed URL. " +
          "Resolve the URL with /api/v1/resolve (add &method=<METHOD>) and read that listing's decision before you pay. Do not treat this seller as unlisted."
      : summary?.known === false
        ? "No listing has this resource_id and vet402 has no live listing on this URL's host: the seller is not in vet402's catalog."
        : 'No listing has this resource_id. resource_id is sha256("<METHOD> <canonical url>"): resolve the URL with /api/v1/resolve before you pay. ' +
          "Pass url=<the URL> here to learn whether vet402 has live listings on its host (host_known).";
  return errorBody({ error: "not_found", host_known: hostKnown, host_sellers: summary ? summary.sellers : null, message, next: resolveUrl });
}

function normalizePayer(raw: string): string | null {
  const v = raw.trim();
  if (parsePartyId(v)) return v.startsWith("eip155:") ? v.toLowerCase() : v;
  if (/^0x[0-9a-fA-F]{40}$/.test(v)) return toPartyId("eip155:8453", v);
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return toPartyId(SOLANA_MAINNET_CAIP2, v);
  return null;
}

export async function GET(request: NextRequest, context: RouteContext) {
  const res = await answerDecision(request, context);
  recordRefusedResponse(request.headers, "decision", res);
  return res;
}

async function answerDecision(request: NextRequest, context: RouteContext): Promise<Response> {
  const startedAtMs = Date.now();
  const t0 = performance.now();
  const admitted = await admit(request);
  if (!admitted.ok) return admitted.error;
  const { caller } = admitted;
  if (caller.kind === "keyless") {
    // 監査5 L1: 上限の先の判定なしの記録なし 200 は、上限前の同じ問いと同じだけ数える。preview の読みが「数えるならこう数える」を
    // 預け、gate が判定なしと決めたときだけそれを走らせる（判定なしの 200 は上限前も数えないので、預かりは空のまま）。
    let deferredUsage: (() => void) | null = null;
    const gated = await keylessDailyHttpGate(
      request,
      caller.headers,
      OVERAGE_ROUTE_RESOURCE_DECISION,
      () => executeResourceDecisionGet(request, context, caller, t0),
      { startedAtMs },
      {
        preview: () => {
          deferredUsage = null;
          return executeResourceDecisionGet(request, context, caller, t0, {
            preview: true,
            deferUsage: (fn) => {
              deferredUsage = fn;
            },
          });
        },
        recordNoVerdictUsage: () => deferredUsage?.(),
      },
    );
    if (gated) {
      // 2026-12-07: 超過分を払って答えた 200 だけ、client の名前で有料の日次に足す（決済の経路は変えない）。
      recordPaidClientUsage(request.headers, OVERAGE_ROUTE_RESOURCE_DECISION, gated, overagePriceAtomic());
      const headers = new Headers(gated.headers);
      for (const [k, v] of Object.entries(caller.headers)) headers.set(k, v);
      return finish(caller, new NextResponse(gated.body, { status: gated.status, headers }));
    }
  }
  return executeResourceDecisionGet(request, context, caller, t0);
}

async function executeResourceDecisionGet(
  request: NextRequest,
  context: RouteContext,
  caller: Caller,
  t0: number,
  /** 2026-12-14（特命A 案1）: 上限を超えた鍵なしの呼び出しで、支払いを求める前に判定の有無だけを見る読み。保存も数えもしない。 */
  opts: { preview?: boolean; deferUsage?: (record: () => void) => void } = {},
): Promise<NextResponse> {
  const apiKeyId = caller.kind === "keyed" ? caller.ctx.apiKeyId : undefined;
  const manualListSession = new ManualListLookupSession();
  const manualListDeps: CheckSellerDeps = { ...mcpDeps(), apiKeyId, manualListSession };

  const { resourceId } = await context.params;
  if (!SHA256_HEX_RE.test(resourceId)) return fail(caller, 400, "invalid_resource_id");
  const params = request.nextUrl.searchParams;
  const roleRaw = params.get("role") ?? "payer";
  if (roleRaw !== "payer" && roleRaw !== "payee") return fail(caller, 400, "invalid_role");
  const dialectRaw = params.get("caller_dialect");
  if (dialectRaw !== null && dialectRaw !== "v1" && dialectRaw !== "v2") return fail(caller, 400, "invalid_caller_dialect");
  let payerId: string | null = null;
  if (roleRaw === "payee") {
    const p = params.get("payer");
    payerId = p ? normalizePayer(p) : null;
    if (!payerId) return fail(caller, 400, "payer_required");
  }
  const allowWithoutL1 = params.get("allow_without_l1") === "true";
  const includeScoreRaw = params.get("include_score");
  if (includeScoreRaw !== null && includeScoreRaw !== "0" && includeScoreRaw !== "1") return fail(caller, 400, "invalid_include_score");
  const includeScore = includeScoreRaw === "1";
  const parsedPolicy = parseCallerPolicy(params);
  if (!parsedPolicy.ok) return fail(caller, 400, parsedPolicy.error);
  const callerPolicy: CallerPolicyInput | null = parsedPolicy.input;
  if (callerPolicy && roleRaw !== "payer") return fail(caller, 400, "invalid_policy");
  /** policy を頼まれたときだけ足す。頼まれていなければ判定本体をそのまま返す（キーも足さない）。 */
  const withCallerPolicy = (result: DecisionResult): DecisionResult =>
    presentDecision(callerPolicy ? { ...result, caller_policy: evaluateCallerPolicy(result, callerPolicy) } : result, { includeScore });
  const ignored = ignoredQuery(params, DECISION_QUERY, suggestDecisionQuery);
  /** 答えの先頭: 呼び手の規則が断った・上限が効いていない（role=payer だけ）と、使わなかった引数。どちらも無ければ何も足さない。 */
  const withLead = <T extends DecisionResult>(body: T) => ({
    ...(roleRaw === "payer"
      ? (payLead({ policy: body.caller_policy ?? null, params }) ??
        spendingLimitLead({ policy: body.caller_policy ?? null, params, ignored: ignored.length }))
      : null),
    ...(ignored.length > 0 ? { ignored_query: ignored } : {}),
    ...body,
  });
  // レシートは配る直前に付ける。保存するのは判定本体だけ（鍵が無いときは本文が増えない）。
  // NextResponse.json の引数に withCallerPolicy を置く（presentDecision を通してから配る、という既存の検査）。
  let shownToCaller: DecisionResult | null = null;
  const jsonDecision = async (result: DecisionResult): Promise<NextResponse> => {
    // F19: alternatives never break the decision; any failure answers []. Unconfirmed candidates are decided
    // for at most ALTERNATIVE_CONFIRM_BUDGET_MS (2026-12-07: the first answer used to be [] every time).
    // 候補は、呼び手に見せる判定で引く（聞かれた網で届いていない ALLOW は WARN として出る）。
    let payerResult = result;
    if (celoDecisionPlan && namedNetworkPick.network && roleRaw === "payer") {
      const known = new Set((payerResult.pay_to_flags ?? []).map((f) => f.pay_to.toLowerCase()));
      const extra = payToFlagsOf([...celoDecisionPlan.declaredPayTos]).filter((f) => !known.has(f.pay_to.toLowerCase()));
      payerResult = applyPayToSanctionsToSellerAnswer({
        ...payerResult,
        pay_to_flags: [...(payerResult.pay_to_flags ?? []), ...extra],
        reason_codes: payerResult.reason_codes ?? [],
        reasons: payerResult.reasons ?? [],
      });
    }
    const shown = onNamedNetwork(payerResult, await twinOf(payerResult));
    let alternatives: DecisionResult["alternatives"] = [];
    if (roleRaw === "payer" && wantsVerdictAlternatives(shown.recommendation)) {
      try {
        const facts = result.facts as SellerFacts | undefined;
        const index = await getVerdictAlternativesIndexCached(getDb());
        const picks = await settledVerdictAlternativePicksOf(
          {
            recommendation: shown.recommendation,
            observatoryId: result.subject?.observatory_id ?? null,
            resourceUrl: result.subject?.canonical_url ?? "",
            declarationHash: facts?.l2?.declaration_hash ?? null,
          },
          index,
          productionAlternativeGate,
          ALTERNATIVE_CONFIRM_BUDGET_MS,
        );
        alternatives = picks.map((pick) => pick.alternative);
        const walletsByKey = walletByAlternativeKey(picks);
        if (alternatives.length > 0) {
          await manualListSession.ensurePolicies(
            apiKeyId,
            [...new Set(walletsByKey.values())],
          );
        }
        alternatives = await filterListedAlternatives(manualListDeps, alternatives, walletsByKey, manualListSession);
      } catch (error) {
        logServerErrorSafe("decision.alternatives", error);
        alternatives = [];
      }
    }
    // inputShapeHash: a decision stored before 2026-12-06 has no key. null, never missing.
    const body: DecisionResult = { ...shown, alternatives, inputShapeHash: result.inputShapeHash ?? null };
    shownToCaller = body;
    return NextResponse.json(
      withLead(await attachVerdictReceipt(withCallerPolicy(body), decisionReceiptSignInput(body, {
        resourceId,
        role: roleRaw,
        payer: payerId,
        callerDialect: dialectRaw,
        allowWithoutL1,
      }))),
    );
  };

  const networkParsed = parseListingNetworkQuery(params.get("network"));
  if (!networkParsed.ok) return fail(caller, 400, "invalid_network");
  const namedNetworkPick = networkParsed.pickOpts;
  let celoDecisionPlan: CeloAcceptMaterial | null = null;
  if (roleRaw === "payer" && isCeloNamedNetwork(namedNetworkPick.network)) {
    try {
      const anchor = await getResource(resourceId);
      if (anchor) celoDecisionPlan = await celoAcceptMaterial(anchor, namedNetworkPick.network!, new Date());
    } catch (error) {
      logServerErrorSafe("decision.celo_accept", error);
      return fail(caller, 503, "decision_unavailable");
    }
  }

  /** 判定の対象の掲載。名指しの網の行が無く、別の網の掲載の 402 が Celo を受け付けていれば、その掲載を Celo として読む。 */
  const loadSubject = async () =>
    (await getResourceWithNetwork(resourceId, namedNetworkPick)) ??
    (celoDecisionPlan ? { ref: celoDecisionPlan.anchor, network: namedNetworkPick.network ?? null } : null);

  /**
   * 網を名指しした問いには、その網の購入の条件だけを渡す。保存するのは絞る前の判定（名簿の照合が全部の受取先を見る）。
   * 前の形で保存した判定の再送も、ここを通るので別の網の条件は出ない。
   */
  const onNamedNetwork = (result: DecisionResult, hold: { own: string | null; twin: TwinVerdict } | null): DecisionResult => {
    const named = networkParsed.pickOpts.network ?? hold?.own;
    if ((!named && !hold) || result.role !== "payer") return result;
    const ownScope = scopeToNetwork(result, named, hold?.twin);
    const scope = celoDecisionPlan ? scopeOnDeclared(ownScope, celoDecisionPlan.declaredPayTos) : ownScope;
    const own = { ...result, evidence_age: evidenceAgeOnNetwork(result.evidence_age, scope.other), verified_terms: scope.terms, ...(scope.other ? { other_network_delivery: scope.other } : {}) };
    // allow_without_l1=true は「配達の記録が無くても判定する」という呼び手の指定なので、その網の配達が無い事では下げない。
    return allowWithoutL1 ? own : withNetworkCap(own, scope, networkParsed.pickOpts.network, result.scoredAt);
  };
  /** 網の指定が無く、最後に買った網がこの掲載の網でない時だけ、その網の同じ URL の掲載の判定を読む（check と同じ決まり）。読めなければ UNREAD。 */
  const twinOf = async (result: DecisionResult) =>
    namedNetworkPick.network ? null : twinOfDecision(resourceId, result, async () => (await getResourceWithNetwork(resourceId))?.network ?? null, { apiKeyId, session: manualListSession });

  const idemKey = request.headers.get("idempotency-key");
  const idemParts = { resourceId, role: roleRaw, payerId, callerPolicy, allowWithoutL1, callerDialect: dialectRaw };
  /**
   * 保存した判定が、いまの名簿（自分の名簿と運営の全体の名簿）でも同じ扱いか。判定の本線と同じ受取先・支払元を見る。
   * 違えば再送せず計算し直す。名簿か出品を読めなければ投げる（呼び出し側が 503 にする）。
   */
  const savedMatchesManualLists = async (saved: DecisionResult): Promise<boolean> => {
    const loaded = await loadSubject();
    if (!loaded) return false;
    const wallets = [...sellerWalletsForManualList(loaded.ref, saved), ...(celoDecisionPlan?.declaredPayTos ?? [])];
    const payerWallet = payerId ? (parsePartyId(payerId)?.address ?? null) : null;
    if (payerWallet) wallets.push(payerWallet);
    const listed = await manualListSession.isSellerBlacklisted(apiKeyId, wallets);
    return listed === saved.reason_codes.includes("operator_blacklist");
  };
  const idemHash =
    idemKey && apiKeyId
      ? idempotencyKeyHash(
          decisionIdempotencyParts({
            ...idemParts,
            apiKeyId,
            namedNetwork: networkParsed.pickOpts.network ?? null,
            idemKey,
          }),
        )
      : null;
  let replaceSaved = false;
  if (idemHash && apiKeyId && idemKey) {
    try {
      const named = networkParsed.pickOpts.network ?? null;
      let saved = await getIdempotentResponse(idemHash);
      if (saved === null && named) {
        const legacy = await getIdempotentResponse(idempotencyKeyHash(decisionIdempotencyParts({ ...idemParts, apiKeyId, namedNetwork: null, idemKey })));
        if (legacy !== null && (await savedPrimaryMatchesNamedNetwork(legacy, named))) saved = legacy;
      }
      if (saved !== null && (await savedMatchesManualLists(saved as DecisionResult))) {
        const res = finish(caller, await jsonDecision(saved as DecisionResult));
        refund(caller);
        res.headers.set("Idempotent-Replay", "true");
        return res;
      }
      replaceSaved = saved !== null;
    } catch (error) {
      logServerErrorSafe("decision.replay", error);
      return fail(caller, 503, "decision_unavailable");
    }
  }

  try {
    const loaded = await loadSubject();
    if (!loaded) {
      if (networkParsed.pickOpts.network && (await getResource(resourceId))) {
        // 判定が無い 200（not_found と同じ）。保存しない。枠は毎回戻す。再送は計算し直す。
        refund(caller);
        const namedChain = networkParsed.pickOpts.network ?? "";
        const delivered = await networkUnmatchedDeliveredFields(resourceId, namedChain, readDeliveredOnNetwork);
        const unmatched = {
          recommendation: null,
          network_unmatched: true,
          delivered_on_network: delivered.delivered_on_network,
          degraded: false,
          reason_codes: [],
          role: roleRaw,
        } as unknown as DecisionResult;
        const res = finish(caller, NextResponse.json(withLead(withCallerPolicy(unmatched))));
        res.headers.set("Server-Timing", `decision;dur=${(performance.now() - t0).toFixed(1)}`);
        return res;
      }
      const errorDoc = await notFoundBody(params.get("url"), params.get("network"));
      refund(caller);
      return finish(caller, NextResponse.json(errorDoc, { status: 404 }));
    }
    // 顧客の WL/BL は私的ポリシー（§13）。判定に効かせるが facts には混ぜない。
    const ref = loaded.ref;
    const listSubject =
      roleRaw === "payer"
        ? ref.payee_id
          ? (parsePartyId(ref.payee_id)?.address ?? null)
          : null
        : (parsePartyId(payerId!)?.address ?? null);
    // 2026-09-29 監査 5 周目: 問い合わせは呼び手 × endpoint × UTC 日で 1 回だけ数える。6 周目: 数えるのは鍵ありの
    // 呼び手だけ・別サイトから（Sec-Fetch-Site: cross-site）と売り手頁の自動の呼び出しは数えない（lookup-caller.ts）。
    // 独立レビュー（中）: 数える単位は鍵ではなく鍵の持ち主（1 人が 10 本まで鍵を持てる）。
    const ownerId = caller.kind === "keyed" ? caller.ctx.ownerId : undefined;
    const callerMaterial = lookupCallerMaterial({ apiKeyId, ownerId, headers: request.headers });
    // 2026-11-15（wave2 U3）: 鍵なしでは移行期の受取人スコア（判定に使わない・外の RPC へ出る）を読まない（skipScore）。
    // 判定（recommendation・reason_codes・facts）は score を材料にしないので変わらない。鍵なしの include_score=1 は score: null。
    // 鍵ありは従来どおり（skipScore を渡さない）。
    const result =
      roleRaw === "payer"
        ? await decidePayerWithManualList(
            decide,
            {
              role: "payer",
              observatoryId: ref.observatory_id,
              callerDialect: dialectRaw ?? undefined,
              allowWithoutL1,
              callerMaterial,
              ...(caller.kind === "keyless" ? { skipScore: true } : {}),
            },
            { apiKeyId, resource: ref, session: manualListSession, declaredPayTos: celoDecisionPlan?.declaredPayTos },
          )
        : await decidePayeeWithManualList(
            decide,
            {
              role: "payee",
              observatoryId: ref.observatory_id,
              payerId: payerId!,
              callerMaterial,
            },
            {
              apiKeyId,
              payerWallet: listSubject && listSubject.startsWith("0x") ? listSubject : null,
              resource: ref,
              session: manualListSession,
            },
          );
    if (!result) return fail(caller, 404, "not_found");
    // 2026-09-02: §12 の SLO（p95 < 200ms・キャッシュヒット）はサーバ内時間で測る。東京からの
    // 壁時計（0.44–0.77s）では往復が混ざるので、計算時間を Server-Timing で返す。
    // 成功応答だけ保存する（404/503 は再送で再計算してよい——直った可能性がある）。
    if (idemHash && !opts.preview) await saveIdempotentResponse(idemHash, result, IDEMPOTENCY_TTL_MS, replaceSaved);
    // 2026-10-07 / 10-11: 鍵なしの呼び出しを、決まった client の名前に寄せて日別の件数で数える（応答の後・失敗しても
    // 応答は変わらない）。2026-11-26: network が分かるときだけ client_usage_daily_network にも足す。調べた URL やクエリは保存しない。
    // 2026-10-26: 鍵ありだけ、api_usage の課金を変えず、decision_usage_daily に鍵・日・チェーンで足す。
    // チェーンは canonicalNetworkId（celo は eip155:42220）。
    // 枠を戻す早期 return（400/404/503・replay）では数えない——戻した枠の分だけ書き込みを増やせるため（独立レビュー・高）。
    if (caller.kind === "keyless") {
      const chain = usageChainOf(loaded.network);
      const recordKeyless = () => {
        recordClientUsage(request.headers, "decision", chain === "" ? undefined : chain);
        // WO-1（2026-11-29）: 週の呼び手の数にも入れる（呼び出しの大半がこの経路で、今まで数えていなかった）。
        scheduleKeylessCallerRecord(request.headers);
        recordRestHostLookup(request.headers, ref.canonical_url, false);
      };
      // 支払いを求める前の読み（preview）は数えず、数え方だけ gate へ預ける（402 は gate が枠超えとして数える）。
      if (opts.preview) opts.deferUsage?.(recordKeyless);
      else recordKeyless();
    }
    else {
      const usageChain = usageChainOf(loaded.network);
      recordDecisionUsage(caller.ctx.apiKeyId, usageChain);
      // 2026-12-07: 鍵つきも鍵なしと同じ client の名前で client_usage_keyed_daily に足す（鍵の入口も初回だけ）。
      recordKeyedClientUsage(request.headers, "decision", caller.ctx.apiKeyId);
      recordRestHostLookup(request.headers, ref.canonical_url, true);
    }
    const res = finish(caller, await jsonDecision(result));
    // 判定の記録には、呼び手に見せた判定を書く（名指しの網で下げた WARN・名簿で止めた BLOCK を、下げる前の ALLOW で残さない）。
    if (caller.kind === "keyed") {
      const given: DecisionResult = shownToCaller ?? result;
      const logSpec = decisionLogFromResourceDecision(given, loaded.network ?? undefined);
      const sellerUrl = decisionLogCanonicalSellerUrl(given) ?? decisionLogCanonicalSellerUrl({ canonical_url: ref.canonical_url });
      if (logSpec && sellerUrl) {
        recordDecisionLog({
          apiKeyId: caller.ctx.apiKeyId,
          sellerUrl,
          entry: "resource_decision",
          ...logSpec,
          payTo: decisionLogPayTo(given, undefined),
        });
      }
    }
    res.headers.set("Server-Timing", `decision;dur=${(performance.now() - t0).toFixed(1)}`);
    return res;
  } catch (error) {
    logServerErrorSafe("decision", error);
    return fail(caller, 503, "decision_unavailable");
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
