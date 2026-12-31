// ============================================================
// KEY_STATUS_HEADER、keyStatusHeaderValue、handleKeylessCheckRoute を export する。
// 入口: KEY_STATUS_HEADER、keyStatusHeaderValue、handleKeylessCheckRoute。
// ============================================================
import { NextRequest } from "next/server";
import { notCheckedSummary, type NotCheckedReason } from "@/lib/answer-summary/not-checked";
import { handleCheck } from "@/lib/api/check-handler";
import {
  isKeylessRequest,
  recordClientUsage,
  recordRateLimitedClientUsage,
  type ClientUsageRoute,
} from "@/lib/api/client-usage";
import { scheduleKeylessCallerRecord } from "@/lib/api/keyless-callers";
import { RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { rateLimitPolicyHeader } from "@/lib/api/ip-rate-limit";
import { checkIpRateLimitedNextStep } from "@/lib/api/next-step";
import { publicRateLimit } from "@/lib/api/public-route";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { readBodyCapped } from "@/lib/net/read-capped";
import { mcpDeps } from "@/lib/mcp/deps";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { warmResponseSigningKey } from "@/lib/signing/response-signature";
import { decisionUsageChainOfFresh200, recordDecisionUsage } from "@/lib/api/decision-usage";
import { hookUsageChainOf, hookUsageNetworkForCount, persistHookUsage } from "@/lib/api/hook-usage";
import {
  DECISION_LOG_CHAIN,
  decisionLogCanonicalSellerUrl,
  decisionLogFromFreshCheck200,
  decisionLogPayTo,
  decisionLogPayToFromPresignRequest,
  decisionLogVerdict,
  persistDecisionLog,
  recordDecisionLog,
} from "@/lib/api/decision-log";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import { recordKeyedClientUsage, recordPaidClientUsage } from "@/lib/api/client-usage-keyed";
import { keylessDailyHttpGate, manualListKeyIdOf, resolveApiKeyAttempt, type ApiKeyAttempt } from "@/lib/keyless-daily/gate";
import { applyDecisionRateLimit, refundRateLimitUnits, type AuthenticatedContext } from "@/lib/api/guard";
import { rateLimitHeaders, type RateLimitResult } from "@/lib/api/rate-limit";
import { quotaNoticeForResult, quotaNoticeHeaders } from "@/lib/api/quota-notice";
import {
  OVERAGE_ROUTE_CHECK,
  OVERAGE_ROUTE_DECISION,
  keylessDailyEnabled,
  overagePriceAtomic,
} from "@/lib/keyless-daily/config";
import type { KeylessDailyLedgerRoute } from "@/lib/keyless-daily/limit-route";
import { OVERAGE_EXPOSE_HEADERS } from "@/lib/keyless-daily/x402-response";
import { PUBLIC_READ_CORS_HEADERS, applyPublicReadCors } from "@/lib/api/public-read-cors";
import { recordCheckRouteHostLookup } from "@/lib/api/host-lookup";
import { PRESIGN_MAX_BODY_BYTES } from "@/lib/api/presign-handler";
import { recordEntryRefusal } from "@/lib/kpi/entry-counts";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

/**
 * 2026-12-14: 鍵なしの日の無料枠（KEYLESS_DAILY_CHECK_LIMIT/IP/UTC 日）を掛ける口と、その台帳の route。/check と decision は
 * 同じ IP の同じ 1 日の枠 1 つ（resources/{id}/decision とも共有。/check のページと MCP の道具は 2026-12-28 から別の枠）。presign・resolve・check_x402_seller は数えない（特命A 12/14）。
 * 台帳の既存の overage:decision は変えない。
 */
const DAILY_LEDGER_ROUTE: Partial<Record<ClientUsageRoute, KeylessDailyLedgerRoute>> = {
  "rest:check": OVERAGE_ROUTE_CHECK,
  "rest:decision": OVERAGE_ROUTE_DECISION,
};

/** /check の CORS は公開の読みの形。日の上限の 402 と払った 200 は、払うのに要るヘッダも読めるように足す。 */
function withCheckCors(res: Response, overage: boolean): Response {
  const out = applyPublicReadCors(res);
  if (overage) {
    out.headers.set(
      "Access-Control-Expose-Headers",
      `${PUBLIC_READ_CORS_HEADERS["Access-Control-Expose-Headers"]}, ${OVERAGE_EXPOSE_HEADERS}`,
    );
  }
  return out;
}

warmResponseSigningKey();

let resolveApiKeyAttemptOverrideForTest: ((request: Request) => Promise<ApiKeyAttempt>) | null = null;

/** presign の応答待ち試験用。本番では常に null。 */
export function setResolveApiKeyAttemptOverrideForTest(
  fn: ((request: Request) => Promise<ApiKeyAttempt>) | null,
): void {
  resolveApiKeyAttemptOverrideForTest = fn;
}

const KEYLESS_POLICY = rateLimitPolicyHeader(RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);

function withPolicy(headers: Record<string, string>): Record<string, string> {
  return { ...headers, "RateLimit-Policy": KEYLESS_POLICY };
}

/** 2026-12-08 監査 r2 B: /check に付いた鍵をどう扱ったか。鍵なしの呼び出しには付けない（応答は今までどおり）。 */
export const KEY_STATUS_HEADER = "x-vet402-key";

/** valid: 照合できた鍵。invalid: 照合して拒んだ Bearer 鍵（答えには使っていない）。ignored: Bearer でない値。
 *  unchecked: 鍵の表が読めず確かめられなかった。有効な鍵の持ち主の名簿に載った受取先だけ、答えが BLOCK に変わる。 */
export function keyStatusHeaderValue(attempt: ApiKeyAttempt): "valid" | "invalid" | "ignored" | "unchecked" {
  switch (attempt.kind) {
    case "valid":
      return "valid";
    case "rejected":
      return "invalid";
    case "unavailable":
      return "unchecked";
    default:
      return "ignored";
  }
}

function jsonBody(raw: string): unknown {
  if (raw === "") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** 自分の 429 の本文の上限。 */
const LIMIT_BODY_MAX_BYTES = 64 * 1024;

/** 枠の答えの種類。429 は枠を使い切った、503 は枠を数えられなかった。 */
const limitReason = (status: number, spent: NotCheckedReason): NotCheckedReason | null => (status === 429 ? spent : status === 503 ? "unavailable" : null);

/** 記録を読む前に、毎分か毎月の枠で止めた答えの本文の先頭に要約を足す。ヘッダと、もとの欄は変えない。JSON でない本文はそのまま。 */
function withLimitSummary(raw: string, reason: NotCheckedReason | null): string {
  const body = jsonBody(raw);
  return reason && typeof body === "object" && body !== null && !Array.isArray(body) ? JSON.stringify({ summary: notCheckedSummary(reason), ...body }) : raw;
}

function isBearerAuthorization(headers: Headers): boolean {
  return (headers.get("authorization") ?? "").trim().startsWith("Bearer ");
}

async function readBoundedRequestUtf8(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = body.getReader();
  const parts: Buffer[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      const take = Math.min(value.byteLength, maxBytes - total);
      parts.push(Buffer.from(take < value.byteLength ? value.subarray(0, take) : value));
      total += take;
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts).toString("utf8");
}

/** 鍵つき presign の hook 数え用。鍵なしでは本文を読まない。 */
async function presignSelectedNetworkForHookCount(request: NextRequest): Promise<unknown> {
  if (!isBearerAuthorization(request.headers)) return undefined;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > PRESIGN_MAX_BODY_BYTES) return undefined;
  let text: string;
  try {
    if (Number.isFinite(declared) && declared > 0) {
      text = await request.clone().text();
    } else {
      const stream = request.clone().body;
      if (!stream) return undefined;
      text = await readBoundedRequestUtf8(stream, PRESIGN_MAX_BODY_BYTES);
    }
  } catch {
    return undefined;
  }
  const bodyParsed = jsonBody(text);
  if (typeof bodyParsed === "object" && bodyParsed !== null) {
    return (bodyParsed as { selected_network?: unknown }).selected_network;
  }
  return undefined;
}

/**
 * Shared keyless handler for GET /api/v1/check, GET /api/v1/decision and POST /api/v1/check/presign
 * （同じ IP の枠・同じ数え方。presign は handler だけ差し替える）。
 */
function appendServerTiming(headers: Headers, extra: string): void {
  const prev = headers.get("Server-Timing");
  headers.set("Server-Timing", prev ? `${prev}, ${extra}` : extra);
}

export async function handleKeylessCheckRoute(
  request: NextRequest,
  usageRoute: ClientUsageRoute,
  handler: (request: NextRequest, deps: CheckSellerDeps) => Promise<Response> = handleCheck,
  /**
   * 2026-12-28: 枠・名簿・答えの決まりをどの口に合わせるか。usageRoute は鍵なしの 200 と毎分の 429 を数える名前。
   * 違う値を渡すのは https://vet402.com/https://… の文字の答え（src/app/check/text/route.ts）だけ。
   */
  gateRoute: ClientUsageRoute = usageRoute,
): Promise<Response> {
  const startedAtMs = Date.now();
  const tRl = performance.now();
  const gate = await publicRateLimit(request, "resolve", RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);
  const rlMs = performance.now() - tRl;
  if (!gate.ok) {
    if (gate.response.status === 429) recordRateLimitedClientUsage(usageRoute);
    const h = new Headers(gate.response.headers);
    h.set("RateLimit-Policy", KEYLESS_POLICY);
    h.set("Cache-Control", "private, no-store");
    const limited =
      gate.response.status === 429 && gateRoute === "rest:check"
        ? JSON.stringify({ error: "rate_limited", ...checkIpRateLimitedNextStep() })
        : await readBodyCapped(gate.response, LIMIT_BODY_MAX_BYTES);
    const checkRateBody =
      gateRoute === "rest:check" || gateRoute === "rest:decision"
        ? withLimitSummary(limited, limitReason(gate.response.status, "minute_limit"))
        : limited;
    const blocked = new Response(checkRateBody, { status: gate.response.status, headers: h });
    return gateRoute === "rest:check" ? applyPublicReadCors(blocked) : blocked;
  }

  const keyless = isKeylessRequest(request.headers);
  // check と decision?url= だけ。鍵の照合はこの promise を 1 回だけ待つ（日次枠と集計で共有）。
  const tracksKeyedDecision = gateRoute === "rest:check" || gateRoute === "rest:decision";
  const tracksHookUsage = gateRoute === "rest:presign";
  let keyAttemptPromise: Promise<ApiKeyAttempt> | null = null;
  const loadKeyAttempt = (): Promise<ApiKeyAttempt> => {
    if (!tracksKeyedDecision && !tracksHookUsage) return Promise.resolve({ kind: "none" });
    keyAttemptPromise ??=
      resolveApiKeyAttemptOverrideForTest?.(request) ?? resolveApiKeyAttempt(request);
    return keyAttemptPromise;
  };
  const loadKeyCtx = async (): Promise<AuthenticatedContext | null> => {
    const attempt = await loadKeyAttempt();
    return attempt.kind === "valid" ? attempt.ctx : null;
  };
  const loadKeyId = async (): Promise<string | null> => (await loadKeyCtx())?.apiKeyId ?? null;

  // 2026-12-05 オーナー: 鍵つきの decision?url= は /signup と /docs の説明どおり、1 回 1 単位を月の枠から引く。
  // 2026-12-28: その前に、Free の口座の 1 日の無料枠（KEYLESS_DAILY_CHECK_LIMIT）を使う。
  // 枠は handler の前に引き、200 でなければ戻す（resources の decision と同じ）。/check は鍵が要らない読みなので引かない。
  let quota: { ctx: AuthenticatedContext; rateLimit: RateLimitResult } | null = null;
  if (gateRoute === "rest:decision") {
    // 2026-12-08 監査 P1-1: 照合できて拒まれた Bearer 鍵は 401（docs どおり）。黙って鍵なしの日次枠と 402 へ落とさない。
    // /check は鍵の要らない読みなので、今までどおり鍵なしで答える。
    const attempt = await loadKeyAttempt();
    if (attempt.kind === "rejected") {
      const h = new Headers(attempt.error.headers);
      h.set("Cache-Control", "private, no-store");
      return new Response(attempt.error.body, { status: attempt.error.status, headers: h });
    }
    const ctx = attempt.kind === "valid" ? attempt.ctx : null;
    if (ctx) {
      const limited = await applyDecisionRateLimit(ctx);
      if (!limited.ok) {
        const h = new Headers(limited.error.headers);
        h.set("Cache-Control", "private, no-store");
        const raw = await readBodyCapped(limited.error, LIMIT_BODY_MAX_BYTES);
        return new Response(withLimitSummary(raw, limitReason(limited.error.status, "monthly_limit")), { status: limited.error.status, headers: h });
      }
      quota = { ctx, rateLimit: limited.rateLimit };
    }
  }
  // 戻すのは失敗と判定なしの 200。resources の decision と同じ関所（not_in_catalog と network_unmatched）。
  // 応答の前に待つ（戻る前に次の呼び出しが枠を読まないように）。refundRateLimit は投げない。
  const settleQuota = async (status: number, headers: Headers, body: unknown) => {
    if (!quota) return;
    if (status === 200 && !isNoVerdictAnswer(body)) {
      for (const [k, v] of Object.entries(rateLimitHeaders(quota.rateLimit))) headers.set(k, v);
      // 2026-12-16: 月の枠の 80% の通知（ヘッダだけ。本文はこの経路では変えない）。
      for (const [k, v] of Object.entries(quotaNoticeHeaders(quotaNoticeForResult(quota.rateLimit)))) headers.set(k, v);
    } else {
      await refundRateLimitUnits(quota.ctx, 1, quota.rateLimit);
    }
  };

  const usage: { network?: string } = {};
  let hookCountNetwork = "";
  let presignChallenge: unknown = null;
  if (tracksHookUsage) {
    const selectedNetwork = await presignSelectedNetworkForHookCount(request);
    hookCountNetwork = hookUsageNetworkForCount(selectedNetwork, new URL(request.url).searchParams.get("network"));
  }
  // 名簿は鍵の照合を待たずに引き始める。受取先がどの名簿にも無ければ、鍵が誰でも答えは同じなので待たない。
  const manualListSession = new ManualListLookupSession(
    keyless ? undefined : async () => manualListKeyIdOf(await loadKeyAttempt()),
  );
  const deps: CheckSellerDeps = {
    ...mcpDeps(),
    manualListSession,
    captureUsageNetwork: (network: string) => {
      usage.network = network;
    },
    // 判定の記録の受取先に使う。本文は handler が上限つきで1回だけ読むので、ここでは複製しない。
    capturePresignChallenge: (challenge: unknown) => {
      presignChallenge = challenge;
    },
  };
  // 鍵なしの /check だけ、本文に無料の鍵への道を入れる（handleCheck の署名の前）。presign と decision は変えない。
  const keyHint = gateRoute === "rest:check" && keyless && handler === handleCheck;
  // 2026-12-08 監査 r2 B: /check に Authorization が付いていたら、照合の結果を `x-vet402-key` で返し、拒んだ鍵は本文の
  // `api_key` 欄でも知らせる。401 にはしない: /check は鍵が違っても鍵なしの答えを返せる読みで、@vet402/sdk・vet402・MCP サーバは
  // /check を呼ばない（resolve と resources/{id}/decision を呼び、そちらは前から 401）。/check を呼ぶのは鍵を全部の呼び出しに
  // 付ける外の統合（docs/handoffs/changes/2026-12-03-keyed-check-usage.md）で、401 にすると古い鍵のまま答えが止まる。
  const keyNotice = gateRoute === "rest:check" && !keyless;
  const runHandler = () =>
    keyHint
      ? handleCheck(request, deps, { keyHint: true, allowEndpointPin: true, completeUrl: true })
      : keyNotice && handler === handleCheck
        ? handleCheck(request, deps, { invalidKey: loadKeyAttempt().then((a) => a.kind === "rejected"), allowEndpointPin: true, completeUrl: true })
        : handler === handleCheck
          ? handleCheck(request, deps, { completeUrl: true })
          : handler(request, deps);
  // 監査5 L1: 上限の先の判定なしの記録なし 200 も、下の handler の後の 200 と同じに数える（client_usage_daily・network・週の呼び手）。
  // 2 か所は同じ 3 行（keyless・usage.network・check と decision だけ週に入れる）。片方を変えたら両方を変える（#20 が一致を確かめる）。
  const recordKeylessFreeUsage = () => {
    if (!keyless) return;
    recordClientUsage(request.headers, usageRoute, usage.network);
    if (gateRoute === "rest:check" || gateRoute === "rest:decision") scheduleKeylessCallerRecord(request.headers, usageRoute);
  };
  const dailyLedgerRoute = DAILY_LEDGER_ROUTE[gateRoute];
  if (dailyLedgerRoute && keylessDailyEnabled()) {
    // 有効な鍵だけが日の枠の外。照合して拒んだ鍵・照合できなかった鍵・MPP の Authorization は鍵なしと同じに数える。
    const hasValidKey = (await loadKeyId()) !== null;
    const daily = await keylessDailyHttpGate(
      request,
      withPolicy(gate.headers),
      dailyLedgerRoute,
      runHandler,
      { startedAtMs },
      { hasValidKey, recordNoVerdictUsage: recordKeylessFreeUsage },
    );
    if (daily) {
      // 2026-12-07: 超過分を払って答えた 200 だけ、client の名前で有料の日次に足す（決済の経路は変えない・応答のヘッダだけ読む）。
      const rawBody = await daily.text();
      recordPaidClientUsage(request.headers, dailyLedgerRoute, daily, overagePriceAtomic());
      const headers = new Headers(daily.headers);
      for (const [k, v] of Object.entries(withPolicy(gate.headers))) headers.set(k, v);
      headers.set("Cache-Control", "private, no-store");
      // 枠の先でも、付いてきた鍵の扱いを無料の答えと同じヘッダで言う（2026-12-28）。
      if (keyNotice) headers.set(KEY_STATUS_HEADER, keyStatusHeaderValue(await loadKeyAttempt()));
      const dailyBody = jsonBody(rawBody);
      await settleQuota(daily.status, headers, dailyBody);
      recordCheckRouteHostLookup(request, gateRoute, daily.status, hasValidKey);
      recordEntryRefusal(request.headers, usageRoute, daily.status, dailyBody);
      const out = new Response(rawBody, { status: daily.status, headers });
      return gateRoute === "rest:check" ? withCheckCors(out, true) : out;
    }
  }
  if (tracksKeyedDecision || tracksHookUsage) {
    // 日次枠が鍵を先に見ない経路でも、handler と重ねて 1 回だけ引く（失敗は応答に使わない）。
    void loadKeyAttempt().catch((error) => logAndSwallowSafe("presign.key_lookup.prefetch")(error));
  }
  const res = handler === handleCheck ? await runHandler() : await handler(request, deps);
  const rawBody = await res.text();
  const parsedBody = jsonBody(rawBody);
  if (res.status === 200 && keyless) {
    recordClientUsage(request.headers, usageRoute, usage.network);
    // 週ごとの呼び手の数（/stats/keyless-callers）は check と decision だけを数える（公開の説明どおり）。
    if (gateRoute === "rest:check" || gateRoute === "rest:decision") scheduleKeylessCallerRecord(request.headers, usageRoute);
  }

  const headers = new Headers(res.headers);
  const rateHeaders = withPolicy(gate.headers);
  for (const [k, v] of Object.entries(rateHeaders)) headers.set(k, v);
  headers.set("Cache-Control", "private, no-store");
  if (gateRoute === "rest:presign") {
    appendServerTiming(headers, `rl;dur=${rlMs.toFixed(1)}`);
  }
  if (keyNotice) headers.set(KEY_STATUS_HEADER, keyStatusHeaderValue(await loadKeyAttempt()));
  // 書き込みは recordDecisionUsage の runAfterResponse。200 のときだけ、もう走っている鍵の照合を待つ。
  // 鍵が無い応答は本文を読まない。
  if (tracksKeyedDecision && res.status === 200) {
    const apiKeyId = await loadKeyId();
    if (apiKeyId) {
      // 2026-12-07: 鍵つきの 200 を、鍵なしと同じ client の名前で client_usage_keyed_daily に足す（鍵の入口も初回だけ）。
      recordKeyedClientUsage(request.headers, gateRoute as "rest:check" | "rest:decision", apiKeyId);
      const chain =
        res.status === 200
          ? decisionUsageChainOfFresh200(
              parsedBody,
              usage.network,
              res.headers.get("Idempotent-Replay") === "true",
            )
          : "";
      if (chain) recordDecisionUsage(apiKeyId, chain);
      const replay = res.headers.get("Idempotent-Replay") === "true";
      const logSpec = decisionLogFromFreshCheck200(parsedBody, usage.network, replay);
      const sellerUrl = decisionLogCanonicalSellerUrl(parsedBody);
      if (logSpec && sellerUrl) {
        const entry = gateRoute === "rest:check" ? "check" : "decision";
        recordDecisionLog({
          apiKeyId,
          sellerUrl,
          entry,
          ...logSpec,
          payTo: decisionLogPayTo(parsedBody, undefined),
        });
      }
    }
  }
  if (tracksHookUsage && res.status === 200) {
    const bodyForHook = parsedBody;
    const networkForHook = hookCountNetwork;
    const challengeForLog = presignChallenge;
    const presignReplay = res.headers.get("Idempotent-Replay") === "true";
    runAfterResponse(async () => {
      try {
        const apiKeyId = await loadKeyId();
        if (!apiKeyId) return;
        const chain = hookUsageChainOf(200, bodyForHook, networkForHook);
        if (chain) await persistHookUsage(apiKeyId, chain);
        if (!presignReplay && chain === DECISION_LOG_CHAIN) {
          const verdict = decisionLogVerdict(bodyForHook);
          const sellerUrl = decisionLogCanonicalSellerUrl(bodyForHook);
          if (verdict && sellerUrl) {
            await persistDecisionLog({
              apiKeyId,
              chain,
              sellerUrl,
              verdict,
              entry: "presign",
              payTo: decisionLogPayTo(bodyForHook, decisionLogPayToFromPresignRequest({ challenge: challengeForLog }, networkForHook)),
            });
          }
        }
      } catch (error) {
        logAndSwallowSafe("presign.hook_usage.after_response")(error);
      }
    });
  }
  await settleQuota(res.status, headers, parsedBody);
  recordEntryRefusal(request.headers, usageRoute, res.status, parsedBody);
  recordCheckRouteHostLookup(request, gateRoute, res.status, res.status === 200 && tracksKeyedDecision && (await loadKeyId()) !== null);
  const out = new Response(rawBody, { status: res.status, headers });
  return gateRoute === "rest:check" ? applyPublicReadCors(out) : out;
}
