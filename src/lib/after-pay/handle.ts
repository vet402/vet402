// POST /api/v1/after-pay と MCP check_after_payment の入口。鍵なし。署名も送金もしない。
// 生の IP は publicRateLimit の外へ出さない（応答にもログにも載せない）。
import { NextResponse, type NextRequest } from "next/server";
import { AFTER_PAY_KEYLESS_LIMIT, AFTER_PAY_KEYLESS_WINDOW_MS } from "@/lib/api/keyless-limits";
import { publicRateLimit, type PublicGate } from "@/lib/api/public-route";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { settlementTxMessage } from "@/lib/payment-proof/chain";
import { decodePaymentResponse } from "@/lib/payment-proof/handle";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { AFTER_PAY_DOCS, buildAfterPay, type AfterPayDeps, type AfterPayInput, type AfterPayResult } from "./check";
import { AFTER_PAY_UNREAD_SUMMARY } from "./summary";

const BODY_MAX_BYTES = 8_192;
const UNAVAILABLE_RETRY_AFTER_S = 30;
const PAYER_RE = /^[A-Za-z0-9]{20,128}$/;
const METHOD_RE = /^[A-Z]{1,10}$/;
const NETWORK_MAX = 128;
const TX_MAX = 128;
const URL_MAX = 2_048;

export const AFTER_PAY_MESSAGE = {
  invalid_body: "The body must be a JSON object with paymentResponse, or with network and transaction.",
  invalid_payment_response: "paymentResponse must be base64 JSON with transaction and network.",
  invalid_transaction: settlementTxMessage(""),
  invalid_payer: "payer must be the wallet address that paid.",
  invalid_url: "url must be the absolute https URL you paid.",
  invalid_method: "method must be an HTTP method such as GET or POST.",
  temporarily_unavailable: "The check did not finish. Retry in 30 seconds.",
} as const;

export type AfterPayInputError = Exclude<keyof typeof AFTER_PAY_MESSAGE, "temporarily_unavailable">;

export class AfterPayInputFailure extends Error {
  constructor(readonly code: AfterPayInputError) {
    super(code);
  }
}

type Fields = {
  paymentResponse?: unknown;
  network?: unknown;
  transaction?: unknown;
  payer?: unknown;
  url?: unknown;
  method?: unknown;
};

/** HTTP（paymentResponse）と MCP（payment_response）の両方の名前を受ける。 */
export function parseAfterPayFields(rec: Fields): { ok: true; value: AfterPayInput } | { ok: false; error: AfterPayInputError } {
  let network: string;
  let transaction: string;
  let payer: string | null = null;
  if (rec.paymentResponse !== undefined) {
    if (typeof rec.paymentResponse !== "string") return { ok: false, error: "invalid_payment_response" };
    const decoded = decodePaymentResponse(rec.paymentResponse);
    if (!decoded) return { ok: false, error: "invalid_payment_response" };
    network = decoded.network;
    transaction = decoded.transaction;
    payer = decoded.payer;
  } else {
    if (typeof rec.network !== "string" || typeof rec.transaction !== "string") return { ok: false, error: "invalid_body" };
    network = rec.network.trim();
    transaction = rec.transaction.trim();
    if (!network || !transaction || network.length > NETWORK_MAX) return { ok: false, error: "invalid_body" };
    if (transaction.length > TX_MAX) return { ok: false, error: "invalid_transaction" };
  }
  if (rec.payer !== undefined && rec.payer !== null) {
    if (typeof rec.payer !== "string" || !PAYER_RE.test(rec.payer.trim())) return { ok: false, error: "invalid_payer" };
    payer = rec.payer.trim();
  }
  if (payer !== null && !PAYER_RE.test(payer)) return { ok: false, error: "invalid_payer" };
  let url: string | null = null;
  if (rec.url !== undefined && rec.url !== null) {
    if (typeof rec.url !== "string" || rec.url.length > URL_MAX || !isHttpsAbsoluteUrl(rec.url.trim())) {
      return { ok: false, error: "invalid_url" };
    }
    url = rec.url.trim();
  }
  let method: string | null = null;
  if (rec.method !== undefined && rec.method !== null) {
    if (typeof rec.method !== "string") return { ok: false, error: "invalid_method" };
    const m = rec.method.trim().toUpperCase();
    if (!METHOD_RE.test(m)) return { ok: false, error: "invalid_method" };
    method = m;
  }
  return { ok: true, value: { network, transaction, payer, url, method } };
}

/** 送られた網。取引の形の例を、その網の物にするため（読めない時は空で、読む網の全部の例になる）。 */
export function afterPayNetworkOf(rec: Fields): string {
  if (typeof rec.paymentResponse === "string") return decodePaymentResponse(rec.paymentResponse)?.network ?? "";
  return typeof rec.network === "string" ? rec.network : "";
}

/** MCP の引数（snake_case）を同じ形へ。 */
export function parseAfterPayMcpArgs(args: {
  payment_response?: string;
  network?: string;
  transaction?: string;
  payer?: string;
  url?: string;
  method?: string;
}) {
  return parseAfterPayFields({
    paymentResponse: args.payment_response,
    network: args.network,
    transaction: args.transaction,
    payer: args.payer,
    url: args.url,
    method: args.method,
  });
}

/** 入力の誤りは AfterPayInputFailure、読めなかったときは Error("after_pay_unavailable") を投げる。 */
export async function runAfterPay(input: AfterPayInput, deps: AfterPayDeps): Promise<AfterPayResult> {
  try {
    return await buildAfterPay(input, deps);
  } catch (error) {
    if (error instanceof AfterPayInputFailure) throw error;
    if (error instanceof Error && error.message === "invalid_transaction") throw new AfterPayInputFailure("invalid_transaction");
    throw new Error("after_pay_unavailable");
  }
}

/** 鍵なしの毎分の枠。POST /api/v1/after-pay・MCP check_after_payment・GET /tx が同じ桶を使う。 */
export function afterPayGate(request: NextRequest): Promise<PublicGate> {
  return publicRateLimit(request, "after-pay", AFTER_PAY_KEYLESS_LIMIT, AFTER_PAY_KEYLESS_WINDOW_MS);
}

export async function handleAfterPay(
  request: NextRequest,
  depsFactory: () => AfterPayDeps | null,
): Promise<Response> {
  const gate = await afterPayGate(request);
  if (!gate.ok) return gate.response;

  let raw: string;
  try {
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) return errorResponse(400, "invalid_body", gate);
    raw = await request.text();
  } catch {
    return errorResponse(400, "invalid_body", gate);
  }
  if (raw.length > BODY_MAX_BYTES) return errorResponse(400, "invalid_body", gate);
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return errorResponse(400, "invalid_body", gate);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return errorResponse(400, "invalid_body", gate);
  return answerAfterPay(value as Fields, gate, depsFactory);
}

/** 枠を 1 回使った後の、読みと答え。POST の本文と、GET /tx/<網>/<取引>（src/app/short/tx/route.ts）が同じここを通る。 */
export async function answerAfterPay(
  value: Fields,
  gate: Extract<PublicGate, { ok: true }>,
  depsFactory: () => AfterPayDeps | null,
): Promise<Response> {
  const parsed = parseAfterPayFields(value);
  const network = afterPayNetworkOf(value);
  if (!parsed.ok) return errorResponse(400, parsed.error, gate, network);

  const deps = depsFactory();
  if (!deps) return errorResponse(503, "temporarily_unavailable", gate);
  try {
    const result = await runAfterPay(parsed.value, deps);
    return jsonResponse(200, result, gate);
  } catch (error) {
    if (error instanceof AfterPayInputFailure) return errorResponse(400, error.code, gate, network);
    logServerErrorSafe("after_pay", error);
    return errorResponse(503, "temporarily_unavailable", gate);
  }
}

function headersOf(gate: Extract<PublicGate, { ok: true }>): Headers {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  for (const [key, value] of Object.entries(gate.headers)) headers.set(key, value);
  return headers;
}

function jsonResponse(status: number, body: unknown, gate: Extract<PublicGate, { ok: true }>): Response {
  return new Response(JSON.stringify(body), { status, headers: headersOf(gate) });
}

function errorResponse(
  status: number,
  code: keyof typeof AFTER_PAY_MESSAGE,
  gate: Extract<PublicGate, { ok: true }>,
  network = "",
): Response {
  const headers = headersOf(gate);
  if (status === 503) headers.set("retry-after", String(UNAVAILABLE_RETRY_AFTER_S));
  // 読めなかった時も、先頭で「まだ払い直さない」と言う。
  const lead = status === 503 ? { summary: AFTER_PAY_UNREAD_SUMMARY } : {};
  return NextResponse.json({ ...lead, error: code, message: code === "invalid_transaction" ? settlementTxMessage(network) : AFTER_PAY_MESSAGE[code], documentation: AFTER_PAY_DOCS }, { status, headers });
}
