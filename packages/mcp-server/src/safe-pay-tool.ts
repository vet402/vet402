/**
 * `safe_pay` (SAFE_PAY_ROADMAP A4, 2026-12-06). The local stdio server only.
 *
 * Calls `safePay` from `@vet402/sdk` with the wallet the person running this server put in its own env
 * (`VOUCH_PAYER_PRIVATE_KEY`, viem installed). vet402 never sees the key: the SDK signs on this machine,
 * and vet402's API only answers the resolve and decision reads.
 *
 * Rules this file keeps:
 * - The key is never read here. `index.ts` builds the signer and hands only `{ address, signTypedData }`.
 *   Nothing in the result is taken from the key, and errors are reduced to a code before they leave.
 * - The operator's ceiling (`VOUCH_MAX_PER_TX_USD`) and session cap (`VOUCH_SESSION_MAX_USD`) bound
 *   `maxUsd`. Tool input can lower the limit, never raise it.
 * - The SDK is imported only when a signer exists, and a SDK without `safePay` (before 0.10.8) refuses
 *   with `sdk_too_old` instead of paying through another path.
 * - The answer body comes back as text cut to {@link SAFE_PAY_BODY_PREVIEW_CHARS} characters, with the
 *   sha256 of the full body in the receipt, so a model reads what it paid for and nothing unbounded.
 */
import { releaseSessionSpend, sessionCapUsd, tryReserveSessionSpend } from "./policy-env.js";
import { resolveMaxPerTxUsd, ceilingNotes, MAX_PER_TX_USD_ENV } from "./ceiling.js";

export const SAFE_PAY_BODY_PREVIEW_CHARS = 4000;

export type SafePaySigner = {
  address: string;
  signTypedData: (typedData: {
    domain: Record<string, unknown>;
    types: Record<string, { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }) => Promise<string>;
};

export type SafePayToolInput = {
  url: string;
  method?: "GET" | "POST";
  body?: string;
  contentType?: string;
  maxUsd?: number;
  fallback?: "same-use" | "off";
  maxAttempts?: number;
};

/** The part of the SDK result this tool reads. */
type SdkSafePayResult = {
  status: string;
  finalUrl: string | null;
  response: Response | null;
  attempts: unknown[];
  alternatives: unknown[];
  spentUsd: number;
  delivery: unknown;
  receipt: unknown;
  refundRequest: unknown;
  reasonCodes: string[];
  receiptStoreError: string | null;
};

type SdkSafePay = (url: string, init: RequestInit | undefined, options: Record<string, unknown>) => Promise<SdkSafePayResult>;

export type SafePayToolDeps = {
  env: Record<string, string | undefined>;
  /** Null when no payer is configured (no key, a malformed key, or viem missing). */
  signer: SafePaySigner | null;
  /** Loads `@vet402/sdk`. Tests pass a fake. */
  loadSdk?: () => Promise<Record<string, unknown>>;
  fetch?: typeof fetch;
};

export type SafePayToolOutput = {
  status: string;
  paid: boolean;
  final_url: string | null;
  spent_usd: number;
  max_usd: number;
  attempts: unknown[];
  alternatives: unknown[];
  delivery: unknown;
  receipt: unknown;
  refund_request: unknown;
  reason_codes: string[];
  response: { status: number; content_type: string | null; body_preview: string; truncated: boolean } | null;
  summary: string;
};

function refused(code: string, maxUsd: number, summary: string): SafePayToolOutput {
  return {
    status: "refused",
    paid: false,
    final_url: null,
    spent_usd: 0,
    max_usd: maxUsd,
    attempts: [],
    alternatives: [],
    delivery: null,
    receipt: null,
    refund_request: null,
    reason_codes: [code],
    response: null,
    summary,
  };
}

async function previewOf(res: Response | null): Promise<SafePayToolOutput["response"]> {
  if (res === null) return null;
  let text = "";
  try {
    text = await res.text();
  } catch {
    text = "";
  }
  const truncated = text.length > SAFE_PAY_BODY_PREVIEW_CHARS;
  return {
    status: res.status,
    content_type: res.headers.get("content-type"),
    body_preview: truncated ? text.slice(0, SAFE_PAY_BODY_PREVIEW_CHARS) : text,
    truncated,
  };
}

export async function runSafePayTool(input: SafePayToolInput, deps: SafePayToolDeps): Promise<SafePayToolOutput> {
  const ceiling = resolveMaxPerTxUsd(input.maxUsd, deps.env[MAX_PER_TX_USD_ENV]);
  const maxUsd = ceiling.effective;
  const notes = ceilingNotes(ceiling);

  if (deps.signer === null) {
    return refused(
      "payer_not_configured",
      maxUsd,
      "This server has no payer. Run `npm install viem` in packages/mcp-server and set VOUCH_PAYER_PRIVATE_KEY in its env block to enable safe_pay. The key stays on this machine.",
    );
  }

  const load = deps.loadSdk ?? (async () => (await import("@vet402/sdk")) as unknown as Record<string, unknown>);
  const sdk = await load();
  const safePay = sdk.safePay as SdkSafePay | undefined;
  if (typeof safePay !== "function") {
    return refused(
      "sdk_too_old",
      maxUsd,
      "The installed @vet402/sdk has no safePay. Install @vet402/sdk 0.10.8 or later next to this server.",
    );
  }

  const cap = sessionCapUsd(deps.env.VOUCH_SESSION_MAX_USD);
  if (!tryReserveSessionSpend(maxUsd, cap)) {
    return refused(
      "price_above_ceiling",
      maxUsd,
      `Session cumulative cap exceeded (env ${cap} USD). Lower maxUsd or raise VOUCH_SESSION_MAX_USD in the server env.`,
    );
  }

  let spent = 0;
  try {
    const method = input.method ?? "GET";
    const headers: Record<string, string> = {};
    if (input.body !== undefined) headers["content-type"] = input.contentType ?? "application/json";
    const init: RequestInit = { method, ...(input.body !== undefined && method !== "GET" ? { body: input.body, headers } : {}) };
    // D-2: VET402_API_KEY wins. VOUCH_API_KEY stays as the fallback.
    const rawKey = deps.env["VET402_API_KEY"] ?? deps.env["VOUCH_API_KEY"];
    const result = await safePay(input.url, init, {
      account: deps.signer,
      maxUsd,
      fallback: input.fallback ?? "same-use",
      ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
      ...(deps.env.VOUCH_API_URL ? { apiUrl: deps.env.VOUCH_API_URL } : {}),
      ...(typeof rawKey === "string" && rawKey.trim() !== "" ? { apiKey: rawKey } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
    spent = Number.isFinite(result.spentUsd) ? result.spentUsd : maxUsd;
    const paid = result.status === "paid";
    const lines = [
      paid
        ? `Paid ${result.finalUrl ?? input.url} and the answer arrived.`
        : result.status === "no_payment_required"
          ? "The seller answered without asking for a payment."
          : `Not paid (${result.status}).`,
      `Signed ${spent} USD of ${maxUsd} USD in ${result.attempts.length} attempt(s).`,
      ...notes,
    ];
    return {
      status: result.status,
      paid,
      final_url: result.finalUrl,
      spent_usd: spent,
      max_usd: maxUsd,
      attempts: result.attempts,
      alternatives: result.alternatives,
      delivery: result.delivery,
      receipt: result.receipt,
      refund_request: result.refundRequest,
      reason_codes: result.reasonCodes,
      response: await previewOf(result.response),
      summary: lines.join(" "),
    };
  } catch (error) {
    // The SDK throws only before signing (bad input). Count nothing spent.
    spent = 0;
    throw error;
  } finally {
    // Give back the part of the reservation that was not signed.
    const unspent = Math.max(0, Math.round((maxUsd - spent) * 1_000_000) / 1_000_000);
    if (unspent > 0) releaseSessionSpend(unspent);
  }
}
