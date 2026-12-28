// ============================================================
// 1 回ごとに払う口に付いてきた API の鍵が無効なら、支払いの前に断る（2026-12-28）。
// 入口: withPaidKeyGate（口の外側に掛ける）・PaidKeyGate.refuseNewPayment（芯が settle の前に聞く）。
// 呼び手: 有料チェック・有料の検索・有料の RWA の 2 本。
//
// - 新しい支払いは settle しない。支払い条件の 402 も 401 に替える（条件を見せると、払ってから鍵の誤りを知る）。
// - 払い終えた支払いの再送は止めない。答えに `x-vet402-key: invalid` と本文の `api_key` を付ける（無料の /check と同じ形）。
// - 鍵なし・MPP（Authorization: Payment …）は鍵の表を読まず、答えも変えない。鍵の表が読めない時は、鍵が違うと言えないので変えない。
// - 鍵の打ちすぎ（1 つの IP から無効な鍵が続いた時の 429）も、有効だと確かめられないので払う前に断る。
// ============================================================
import { AsyncLocalStorage } from "node:async_hooks";
import { NextResponse, type NextRequest } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { resolveApiKeyAttempt, type ApiKeyAttempt } from "@/lib/keyless-daily/gate";
import { readBodyCapped } from "@/lib/net/read-capped";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { signedJson } from "@/lib/signing/response-signature";

type KeyLoader = (request: Request) => Promise<ApiKeyAttempt>;
const loaderForTest = new AsyncLocalStorage<KeyLoader | null>();

/** 試験だけ。Bearer 鍵の照合を差し替える（keyless-check-route の override と別）。 */
export function setResolveApiKeyAttemptOverrideForPaidCheckTest(fn: KeyLoader | null): void {
  loaderForTest.enterWith(fn);
}

export function runWithResolveApiKeyAttemptOverrideForPaidCheckTest<T>(fn: KeyLoader | null, body: () => Promise<T>): Promise<T> {
  return loaderForTest.run(fn, body);
}

const PAID_INVALID_KEY_NOTICE = {
  status: "invalid",
  used: false,
  message:
    "The Bearer key sent with this request is not a valid vet402 key, so it was ignored. This answer does not depend on the key. A new payment sent with this key is refused before it is settled.",
  manage: "https://vet402.com/dashboard/keys",
  get: "https://vet402.com/signup",
} as const;

/** vet402 が作った答えの本文。配信の側の上限（4.5 MB）より大きいので、払った答えを切ることは無い。 */
const OWN_ANSWER_MAX_BYTES = 8 * 1024 * 1024;
const TOO_MANY_KEYS_RETRY_SEC = 60;

/** "unknown": 同じ署名の行がもうある。この要求は送っていないが、別の要求が送ったかもしれない。 */
type RefusedCharge = false | "unknown";
const SAME_PAYMENT_ELSEWHERE =
  "This request did not send the payment, but another request with the same payment may have sent it. Send the same payment again without the Authorization header to read the result. Do not sign a new payment.";

function invalidKey(charged: RefusedCharge): NextResponse {
  return NextResponse.json(
    errorBody({
      error: "invalid_api_key",
      charged,
      message: charged
        ? `The Bearer key sent with this request is not a valid vet402 key. ${SAME_PAYMENT_ELSEWHERE}`
        : "The Bearer key sent with this request is not a valid vet402 key. Nothing was charged. Send the request without the Authorization header, or with a valid key from https://vet402.com/dashboard/keys.",
    }),
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
}

function tooManyKeys(charged: RefusedCharge): NextResponse {
  return NextResponse.json(
    errorBody({
      error: "rate_limited",
      charged,
      message: charged
        ? `Too many requests with a key that is not valid came from this IP address, so this key was not checked. ${SAME_PAYMENT_ELSEWHERE}`
        : "Too many requests with a key that is not valid came from this IP address, so this key was not checked. Nothing was charged. Send the request without the Authorization header, or wait for the seconds in the Retry-After header.",
    }),
    { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(TOO_MANY_KEYS_RETRY_SEC) } },
  );
}

export type PaidKeyGate = {
  /** 鍵の照合。1 つの要求で 1 回だけ読む。 */
  attempt(): Promise<ApiKeyAttempt>;
  /** 新しく settle してよければ null。だめならその断り。 */
  refuseNewPayment(charged?: RefusedCharge): Promise<NextResponse | null>;
};

export function paidKeyGate(request: Request): PaidKeyGate {
  let once: Promise<ApiKeyAttempt> | null = null;
  const attempt = () => (once ??= loaderForTest.getStore()?.(request) ?? resolveApiKeyAttempt(request));
  return {
    attempt,
    async refuseNewPayment(charged = false) {
      if (!(request.headers.get("authorization") ?? "").trim().startsWith("Bearer ")) return null;
      // 照合が落ちた時は、鍵が違うと言えない（鍵の表が読めない時と同じ）。払い終えた答えも、ここで失わせない。
      const seen = await attempt().catch((error) => {
        logServerErrorSafe("paid_key_gate", error);
        return null;
      });
      if (!seen) return null;
      if (seen.kind === "rejected") return invalidKey(charged);
      return seen.kind === "unavailable" && !seen.storeUnread ? tooManyKeys(charged) : null;
    },
  };
}

/** mark: "header" は本文を変えない（X-Facts-Hash が本文の hash の口）。 */
export async function withPaidKeyGate(
  request: NextRequest,
  mark: "body" | "header",
  run: (gate: PaidKeyGate) => Promise<Response>,
): Promise<NextResponse> {
  const gate = paidKeyGate(request);
  const res = (await run(gate)) as NextResponse;
  const refusal = await gate.refuseNewPayment();
  if (!refusal) return res;
  if (res.status === 402) return withHeadersOf(res, refusal);
  if (refusal.status !== 401 || res.status === 401) return res;
  return markInvalidKey(request, res, mark);
}

/** 402 の枠の数（ratelimit-*）は残し、支払い条件は残さない。 */
function withHeadersOf(res: Response, refusal: NextResponse): NextResponse {
  for (const [k, v] of res.headers) {
    if (/^(ratelimit-|access-control-expose-headers$)/i.test(k)) refusal.headers.set(k, v);
  }
  return refusal;
}

async function markInvalidKey(request: NextRequest, res: NextResponse, mark: "body" | "header"): Promise<NextResponse> {
  const headers = new Headers(res.headers);
  headers.set("x-vet402-key", "invalid");
  const text = await readBodyCapped(res, OWN_ANSWER_MAX_BYTES);
  let body: unknown = null;
  try {
    body = mark === "body" ? JSON.parse(text) : null;
  } catch {
    /* JSON でない本文には欄を足さない */
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return new NextResponse(text, { status: res.status, headers });
  headers.delete("content-length");
  const marked = { ...body, api_key: PAID_INVALID_KEY_NOTICE };
  if (!headers.has("Vet402-Signature")) return NextResponse.json(marked, { status: res.status, headers });
  headers.delete("Vet402-Signature");
  return signedJson(request, marked, { status: res.status, headers });
}
