// GET /api/v1/after-pay/wallet と POST /api/v1/after-pay/refund-basis の入口。鍵なし。署名も送金も返金もしない。
// 財布の持ち主かは確かめない: 返すのは公開のチェーンの事実と vet402 が公開している記録だけ（設計 docs/design/after-pay-wallet-month.md）。
// 生の IP は publicRateLimit の外へ出さない。
import { NextResponse, type NextRequest } from "next/server";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { publicRateLimit, type PublicGate } from "@/lib/api/public-route";
import { payerId as toPartyId } from "@/lib/ids/canonical";
import { isWalletAddressFor, toCaip2 } from "@/lib/observatory/chains";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { AFTER_PAY_DOCS } from "./check";
import { settlementTxMessage } from "@/lib/payment-proof/chain";
import { AFTER_PAY_MESSAGE, AfterPayInputFailure, afterPayNetworkOf, parseAfterPayFields } from "./handle";
import {
  WALLET_MONTH_EVM_NETWORKS,
  WALLET_MONTH_LIMIT_DEFAULT,
  WALLET_MONTH_LIMIT_MAX,
  buildRefundBasis,
  buildWalletMonth,
  parseMonth,
  type RefundBasisDeps,
  type WalletMonthDeps,
} from "./wallet-month";

/** after-pay と同じ枠（payment-proof と同じ 20/分/IP）。keyless-limits は別担当の面なので、ここで同じ値を置く。 */
export const WALLET_MONTH_KEYLESS_LIMIT = 20;
export const WALLET_MONTH_KEYLESS_WINDOW_MS = 60_000;
const BODY_MAX_BYTES = 8_192;
const UNAVAILABLE_RETRY_AFTER_S = 30;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const WALLET_MAX = 128;

export const WALLET_MONTH_MESSAGE = {
  invalid_wallet: "wallet must be a wallet address. Pass network for a non-EVM wallet.",
  invalid_network: "network must be a chain this wallet address belongs to, such as eip155:8453.",
  network_required: "Pass network for a non-EVM wallet, for example solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp.",
  invalid_month: "month must be YYYY-MM in UTC.",
  future_month: "month is in the future.",
  invalid_limit: `limit must be 1 to ${WALLET_MONTH_LIMIT_MAX}.`,
  temporarily_unavailable: "The report did not finish. Retry in 30 seconds.",
} as const;

type WalletCode = keyof typeof WALLET_MONTH_MESSAGE;

export type WalletParams = { wallet: string; networks: string[]; payerIds: string[] };

/** wallet と network（任意）を payer_id の一覧に。EVM で network が無ければ索引の EVM の網の全部。 */
export function parseWalletParams(walletRaw: string | null, networkRaw: string | null): { ok: true; value: WalletParams } | { ok: false; error: WalletCode } {
  const wallet = (walletRaw ?? "").trim();
  if (!wallet || wallet.length > WALLET_MAX) return { ok: false, error: "invalid_wallet" };
  if (networkRaw !== null && networkRaw.trim() !== "") {
    const network = toCaip2(networkRaw.trim());
    if (!network) return { ok: false, error: "invalid_network" };
    if (!isWalletAddressFor(network, wallet)) return { ok: false, error: "invalid_network" };
    return { ok: true, value: { wallet, networks: [network], payerIds: [toPartyId(network, wallet)] } };
  }
  if (!EVM_RE.test(wallet)) return { ok: false, error: "network_required" };
  const networks = [...WALLET_MONTH_EVM_NETWORKS];
  return { ok: true, value: { wallet: wallet.toLowerCase(), networks, payerIds: networks.map((n) => toPartyId(n, wallet)) } };
}

export async function handleWalletMonth(request: NextRequest, depsFactory: () => WalletMonthDeps | null): Promise<Response> {
  const gate = await publicRateLimit(request, "after-pay-wallet", WALLET_MONTH_KEYLESS_LIMIT, WALLET_MONTH_KEYLESS_WINDOW_MS);
  if (!gate.ok) return gate.response;
  const sp = request.nextUrl.searchParams;
  const bad = rejectUnknownQuery(sp, ["wallet", "network", "month", "limit"], headersRecord(gate), {
    path: "/api/v1/after-pay/wallet",
    accepts: (q) =>
      parseWalletParams(q.get("wallet"), q.get("network")).ok &&
      (!q.has("limit") || (/^\d{1,4}$/.test(q.get("limit")!) && Number(q.get("limit")) >= 1 && Number(q.get("limit")) <= WALLET_MONTH_LIMIT_MAX)) &&
      typeof parseMonth(q.get("month"), new Date()) !== "string",
  });
  if (bad) return bad;

  const w = parseWalletParams(sp.get("wallet"), sp.get("network"));
  if (!w.ok) return walletError(400, w.error, gate);
  let limit = WALLET_MONTH_LIMIT_DEFAULT;
  const limitRaw = sp.get("limit");
  if (limitRaw !== null) {
    if (!/^\d{1,4}$/.test(limitRaw)) return walletError(400, "invalid_limit", gate);
    limit = Number(limitRaw);
    if (limit < 1 || limit > WALLET_MONTH_LIMIT_MAX) return walletError(400, "invalid_limit", gate);
  }
  const deps = depsFactory();
  if (!deps) return walletError(503, "temporarily_unavailable", gate);
  const now = (deps.now ?? (() => new Date()))();
  const range = parseMonth(sp.get("month"), now);
  if (range === "invalid") return walletError(400, "invalid_month", gate);
  if (range === "future") return walletError(400, "future_month", gate);
  try {
    const result = await buildWalletMonth({ ...w.value, range, limit }, deps);
    return json(200, result, gate);
  } catch (error) {
    logServerErrorSafe("after_pay_wallet", error);
    return walletError(503, "temporarily_unavailable", gate);
  }
}

export async function handleRefundBasis(request: NextRequest, depsFactory: () => RefundBasisDeps | null): Promise<Response> {
  const gate = await publicRateLimit(request, "after-pay-refund-basis", WALLET_MONTH_KEYLESS_LIMIT, WALLET_MONTH_KEYLESS_WINDOW_MS);
  if (!gate.ok) return gate.response;
  let value: unknown;
  try {
    const declared = Number(request.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > BODY_MAX_BYTES) return afterPayError(400, "invalid_body", gate);
    const raw = await request.text();
    if (raw.length > BODY_MAX_BYTES) return afterPayError(400, "invalid_body", gate);
    value = JSON.parse(raw) as unknown;
  } catch {
    return afterPayError(400, "invalid_body", gate);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return afterPayError(400, "invalid_body", gate);
  const parsed = parseAfterPayFields(value as Record<string, unknown>);
  const network = afterPayNetworkOf(value as Record<string, unknown>);
  if (!parsed.ok) return afterPayError(400, parsed.error, gate, network);
  const deps = depsFactory();
  if (!deps) return afterPayError(503, "temporarily_unavailable", gate);
  try {
    return json(200, await buildRefundBasis(parsed.value, deps), gate);
  } catch (error) {
    if (error instanceof AfterPayInputFailure) return afterPayError(400, error.code, gate, network);
    if (error instanceof Error && error.message === "invalid_transaction") return afterPayError(400, "invalid_transaction", gate, network);
    logServerErrorSafe("after_pay_refund_basis", error);
    return afterPayError(503, "temporarily_unavailable", gate);
  }
}

type OkGate = Extract<PublicGate, { ok: true }>;

function headersRecord(gate: OkGate): Record<string, string> {
  return { ...gate.headers, "cache-control": "no-store" };
}

function headersOf(gate: OkGate): Headers {
  const h = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  for (const [k, v] of Object.entries(gate.headers)) h.set(k, v);
  return h;
}

function json(status: number, body: unknown, gate: OkGate): Response {
  return new Response(JSON.stringify(body), { status, headers: headersOf(gate) });
}

function walletError(status: number, code: WalletCode, gate: OkGate): Response {
  const headers = headersOf(gate);
  if (status === 503) headers.set("retry-after", String(UNAVAILABLE_RETRY_AFTER_S));
  return NextResponse.json({ error: code, message: WALLET_MONTH_MESSAGE[code], documentation: AFTER_PAY_DOCS }, { status, headers });
}

function afterPayError(status: number, code: keyof typeof AFTER_PAY_MESSAGE, gate: OkGate, network = ""): Response {
  const headers = headersOf(gate);
  if (status === 503) headers.set("retry-after", String(UNAVAILABLE_RETRY_AFTER_S));
  return NextResponse.json({ error: code, message: code === "invalid_transaction" ? settlementTxMessage(network) : AFTER_PAY_MESSAGE[code], documentation: AFTER_PAY_DOCS }, { status, headers });
}
