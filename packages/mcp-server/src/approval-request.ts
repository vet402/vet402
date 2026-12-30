/**
 * Spend-limit refusals with spend rules active: write an approval hold, call the public vet402 MCP
 * `request_payment_approval`, and return a browser approval link (§4 S2).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
// Types only. A static import of values would stop the whole server when an older @vet402/sdk is installed.
import type { ApprovalHoldInput, SpendLedger, SpendLedgerRow } from "@vet402/sdk";
import type { SpendLedgerSetup } from "./spend-ledger-env.js";

export const APPROVAL_LINK_ENV = "VET402_APPROVAL_LINK";
export const APPROVAL_MCP_URL_ENV = "VET402_APPROVAL_MCP_URL";
export const DEFAULT_APPROVAL_MCP_URL = "https://vet402.com/mcp";
export const APPROVAL_REQUEST_TIMEOUT_MS = 8_000;
/** In-process approval-link tests only (import hook). Not env or tool input. */
export const approvalRequestTestHooks = {
  timeoutMsOverride: undefined as number | undefined,
};
function effectiveApprovalRequestTimeoutMs(): number {
  return approvalRequestTestHooks.timeoutMsOverride ?? APPROVAL_REQUEST_TIMEOUT_MS;
}
const BASE_MAINNET = "eip155:8453";
/** Same value as BASE_USDC in @vet402/sdk (pinned by a test). */
export const APPROVAL_BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const MAX_APPROVAL_USD = 5;
const MAX_APPROVAL_MICROS = 5_000_000n;

export type ApprovalErrorCode =
  | "unreachable"
  | "rate_limited"
  | "not_eligible"
  | "seller_refused"
  | "hold_unwritable"
  | "approval_pending";

export type ApprovalPayload = {
  url: string;
  id: string;
  expires_at: string;
  retrieval_token: string | null;
};

export type X402AcceptSummary = {
  network: string;
  amount: string;
  payTo: string;
  asset: string;
};

export type OfferApprovalInput = {
  env: Record<string, string | undefined>;
  setup: SpendLedgerSetup;
  ledger: SpendLedger | undefined;
  nowMs: number;
  url: string;
  method: string;
  resourceId: string;
  payer: string;
  body?: string;
  hasCustomHeaders: boolean;
  solanaPayee: boolean;
  refuseReasons: string[];
  spendRule?: string;
  x402Accept?: X402AcceptSummary;
  approvalHoldFacts?: ApprovalHoldInput;
  allowRepeatPayment?: boolean;
  fetch?: typeof fetch;
  callApprovalMcp?: typeof callPublicApprovalMcp;
  getNowMs?: () => number;
};

const APPROVAL_LINK_LEDGER_RECORD_FAILED =
  "This approval link could not be recorded in the ledger. Calling again will not return the same link.";

export type OfferApprovalResult = {
  approval: ApprovalPayload | null;
  approval_error: ApprovalErrorCode | null;
  approval_pending_note?: string;
  summaryLines: string[];
  reasonCodes: string[];
};

export function approvalLinkFeatureEnabled(env: Record<string, string | undefined>, setup: SpendLedgerSetup): boolean {
  const raw = env[APPROVAL_LINK_ENV]?.trim() ?? "";
  if (/^off$/i.test(raw)) return false;
  return setup.rulesActive;
}

const APPROVAL_ELIGIBLE_SPEND_RULES = new Set([
  "max_per_tx",
  "max_per_day",
  "max_count_per_hour",
  "payee_max_per_day",
  "payee_max_count_per_hour",
  "host_max_per_day",
  "host_max_count_per_hour",
  "resource_max_per_day",
  "resource_max_count_per_hour",
]);

export function refusalTriggersApprovalLink(reasons: string[], spendRule?: string): boolean {
  if (reasons.includes("price_above_ceiling")) return true;
  if (reasons.includes("approval_pending")) return true;
  if (!reasons.includes("spend_rule_refused")) return false;
  if (spendRule === undefined) return false;
  if (APPROVAL_ELIGIBLE_SPEND_RULES.has(spendRule)) return true;
  if (spendRule.endsWith("_max_per_day") || spendRule.endsWith("_max_count_per_hour")) return true;
  return false;
}

function microsToDecimalUsdString(micros: bigint): string {
  const whole = micros / 1_000_000n;
  const frac = micros % 1_000_000n;
  let fracStr = frac.toString().padStart(6, "0");
  while (fracStr.endsWith("0") && fracStr.length > 0) fracStr = fracStr.slice(0, -1);
  return fracStr.length === 0 ? `${whole}` : `${whole}.${fracStr}`;
}

function atomicUsdcToMaxAmountUsd(amount: string): number | null {
  if (!/^\d+$/.test(amount)) return null;
  const micros = BigInt(amount);
  if (micros > MAX_APPROVAL_MICROS) return null;
  return Number(microsToDecimalUsdString(micros));
}

export function approvalEligibility(
  input: Pick<
    OfferApprovalInput,
    "solanaPayee" | "method" | "body" | "hasCustomHeaders" | "x402Accept" | "refuseReasons"
  >,
): { ok: true; max_amount_usd: number; network: string } | { ok: false; reason: string } {
  if (input.solanaPayee) return { ok: false, reason: "Solana payments are not eligible for browser approval." };
  const method = input.method.toUpperCase();
  if (method === "POST" && input.body !== undefined && input.body.length > 0) {
    return { ok: false, reason: "POST requests with a body are not eligible for browser approval." };
  }
  if (input.hasCustomHeaders) {
    return { ok: false, reason: "Custom seller headers are not eligible for browser approval." };
  }
  const accept = input.x402Accept;
  if (accept === undefined) return { ok: false, reason: "No pinned x402 accept was available for approval." };
  if (accept.network !== BASE_MAINNET) return { ok: false, reason: "Only Base mainnet USDC is eligible for browser approval." };
  if (accept.asset.toLowerCase() !== APPROVAL_BASE_USDC.toLowerCase()) {
    return { ok: false, reason: "Only Base USDC is eligible for browser approval." };
  }
  const maxUsd = atomicUsdcToMaxAmountUsd(accept.amount);
  if (maxUsd === null) return { ok: false, reason: "Amount is above the per-request approval cap." };
  if (maxUsd <= 0 || maxUsd > MAX_APPROVAL_USD) return { ok: false, reason: "Amount is above the per-request approval cap." };
  return { ok: true, max_amount_usd: maxUsd, network: accept.network };
}

function parseApprovalMcpText(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export type PublicApprovalMcpResponse =
  | { kind: "ok"; body: Record<string, unknown> }
  | { kind: "refused"; reason: string; codes?: string[] }
  | { kind: "rate_limited" }
  | { kind: "unreachable" }
  | { kind: "connect_failed" }
  | { kind: "timeout" };

function abortAfter(ms: number): { promise: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("approval_mcp_timeout")), Math.max(0, ms));
    timer.unref?.();
  });
  return {
    promise,
    cancel: () => {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

async function raceWithDeadline<T>(work: Promise<T>, remainingMs: number): Promise<T> {
  const abort = abortAfter(remainingMs);
  try {
    return await Promise.race([work, abort.promise]);
  } finally {
    abort.cancel();
  }
}

export async function callPublicApprovalMcp(
  args: { url: string; method: string; network: string; max_amount_usd: number },
  opts: {
    mcpUrl: string;
    fetch?: typeof fetch;
    nowMs: number;
    deadlineMs?: number;
    getNowMs?: () => number;
  },
): Promise<PublicApprovalMcpResponse> {
  const fetchFn = opts.fetch ?? fetch;
  const getNowMs = opts.getNowMs ?? (() => Date.now());
  const deadline = opts.deadlineMs ?? opts.nowMs + effectiveApprovalRequestTimeoutMs();
  const remainingMs = () => Math.max(0, deadline - getNowMs());
  let transport: StreamableHTTPClientTransport | undefined;
  const client = new Client({ name: "vet402-mcp-local", version: "0.0.0" }, { capabilities: {} });
  let connected = false;
  try {
    transport = new StreamableHTTPClientTransport(new URL(opts.mcpUrl), { fetch: fetchFn });
    await raceWithDeadline(client.connect(transport), remainingMs());
    connected = true;
    const result = await raceWithDeadline(
      client.request(
        { method: "tools/call", params: { name: "request_payment_approval", arguments: args } },
        CallToolResultSchema,
      ),
      remainingMs(),
    );
    const text = result.content.find((c) => c.type === "text")?.text ?? "";
    const structured =
      typeof result.structuredContent === "object" && result.structuredContent !== null
        ? result.structuredContent
        : parseApprovalMcpText(text);
    if (structured === null) return { kind: "unreachable" };
    const refused = result.isError === true || structured.refused === true;
    if (refused) {
      const codes = Array.isArray(structured.codes) ? structured.codes.filter((c): c is string => typeof c === "string") : [];
      if (codes.includes("rate_limited")) return { kind: "rate_limited" };
      const reason = typeof structured.reason === "string" ? structured.reason : "refused";
      return { kind: "refused", reason, codes };
    }
    return { kind: "ok", body: structured };
  } catch (error) {
    if (error instanceof Error && error.message === "approval_mcp_timeout") return { kind: "timeout" };
    if (!connected) return { kind: "connect_failed" };
    return { kind: "unreachable" };
  } finally {
    if (transport !== undefined) await transport.close().catch(() => undefined);
  }
}

const APPROVAL_HOLD_FALLBACK_MS = 25 * 60 * 1000;

function approvalHoldExpiresAtMsForRow(row: SpendLedgerRow): number {
  const fallback = row.at + APPROVAL_HOLD_FALLBACK_MS;
  if (typeof row.approvalExpiresAt !== "string" || row.approvalExpiresAt.trim() === "") return fallback;
  const parsed = Date.parse(row.approvalExpiresAt);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(parsed, fallback);
}

function approvalUrlFromStoredRow(row: SpendLedgerRow): ApprovalPayload | null {
  if (row.approvalUrl === undefined) return null;
  const idMatch = /\/approve\/([^/?#]+)/.exec(row.approvalUrl);
  const id = idMatch?.[1] ?? row.id;
  return {
    url: row.approvalUrl,
    id,
    expires_at: new Date(approvalHoldExpiresAtMsForRow(row)).toISOString(),
    retrieval_token: null,
  };
}

/** Hostname for browser approval links (vet402.com in production; tests with a local MCP mock use the same host). */
export function approvalSiteHostname(env: Record<string, string | undefined>): string {
  const mcpUrl = env[APPROVAL_MCP_URL_ENV]?.trim() || DEFAULT_APPROVAL_MCP_URL;
  try {
    const host = new URL(mcpUrl).hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "vet402.com";
    return host;
  } catch {
    return "vet402.com";
  }
}

export function isTrustedApprovalUrl(url: string, env: Record<string, string | undefined>): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hostname !== approvalSiteHostname(env)) return false;
  return parsed.pathname.startsWith("/approve/");
}

function approvalFromMcpBody(
  body: Record<string, unknown>,
  env: Record<string, string | undefined>,
): ApprovalPayload | null {
  const url = typeof body.approval_url === "string" ? body.approval_url : null;
  const id = typeof body.approval_id === "string" ? body.approval_id : null;
  if (url === null || id === null) return null;
  if (!isTrustedApprovalUrl(url, env)) return null;
  const expires = typeof body.expires_at === "string" ? body.expires_at : new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const token = typeof body.retrieval_token === "string" ? body.retrieval_token : null;
  return { url, id, expires_at: expires, retrieval_token: token };
}

const GET_PAYMENT_APPROVAL_HINT =
  "Open the approval link in a browser, then receive the payment header with get_payment_approval on the public MCP at vet402.com/mcp.";

function withApprovalHint(lines: string[], approval: ApprovalPayload | null): string[] {
  if (approval === null) return lines;
  return [...lines, GET_PAYMENT_APPROVAL_HINT];
}

const SELLER_REFUSED_SUMMARY = "The approval server refused this payment request.";

function approvalSummaryText(text: string, maxLen = 300): string {
  return text
    .replace(/[\0-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function sellerRefusedSummary(structured: Record<string, unknown>): string {
  const reason = typeof structured.reason === "string" && structured.reason.trim().length > 0 ? structured.reason.trim() : SELLER_REFUSED_SUMMARY;
  const codes = Array.isArray(structured.codes)
    ? structured.codes.filter((c): c is string => typeof c === "string" && c.length > 0)
    : [];
  const withCodes = codes.length > 0 ? `${reason} Codes: ${codes.join(", ")}.` : reason;
  return approvalSummaryText(withCodes);
}

const APPROVAL_HOLD_REMAINS_SUMMARY =
  "An approval hold remains on disk. For up to 25 minutes the same request may return approval_pending instead of a new link.";

const PREVIOUS_PAYMENT_REFUSAL = new Set(["previous_payment_pending", "previous_payment_settled"]);

function beginApprovalHoldFailureResult(
  refusalCode: string,
  refuseReasons: string[],
): OfferApprovalResult {
  if (PREVIOUS_PAYMENT_REFUSAL.has(refusalCode)) {
    return {
      approval: null,
      approval_error: "not_eligible",
      summaryLines: withApprovalHint(["A previous payment for this request is still unresolved."], null),
      reasonCodes: refuseReasons,
    };
  }
  if (refusalCode === "approval_pending") {
    return {
      approval: null,
      approval_error: "approval_pending",
      summaryLines: withApprovalHint(["Approval is already pending for this request."], null),
      reasonCodes: [...refuseReasons, "approval_pending"],
    };
  }
  if (
    refusalCode === "spend_ledger_unreadable" ||
    refusalCode === "spend_ledger_unwritable" ||
    refusalCode === "spend_ledger_busy"
  ) {
    return {
      approval: null,
      approval_error: "hold_unwritable",
      summaryLines: withApprovalHint(["The spend ledger could not record an approval hold."], null),
      reasonCodes: refuseReasons,
    };
  }
  return {
    approval: null,
    approval_error: "not_eligible",
    summaryLines: withApprovalHint(["This payment is not eligible for browser approval."], null),
    reasonCodes: refuseReasons,
  };
}

async function dropApprovalHoldOrHoldUnwritable(
  ledger: SpendLedger,
  input: { nowMs: number; rowId: string; refuseReasons: string[] },
): Promise<OfferApprovalResult | null> {
  const finalized = await ledger.finalizeApprovalHold({ nowMs: input.nowMs, rowId: input.rowId, drop: true });
  if (!finalized.ok) {
    return {
      approval: null,
      approval_error: "hold_unwritable",
      summaryLines: withApprovalHint(
        [APPROVAL_HOLD_REMAINS_SUMMARY, "The spend ledger could not clear an approval hold."],
        null,
      ),
      reasonCodes: input.refuseReasons,
    };
  }
  return null;
}

const OFFER_READ_TIMEOUT_MS = 10_000;

/** The first exact Base USDC offer of a `payment-required` header that names this payee. */
function offerOfPayee(header: string | null, payee: string): X402AcceptSummary | undefined {
  if (header === null) return undefined;
  try {
    const accepts = (JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { accepts?: unknown }).accepts;
    if (!Array.isArray(accepts)) return undefined;
    for (const item of accepts as Record<string, unknown>[]) {
      if (item?.scheme !== "exact" || item.network !== BASE_MAINNET) continue;
      const { amount, payTo, asset } = item;
      if (typeof amount !== "string" || !/^\d+$/.test(amount) || typeof payTo !== "string" || typeof asset !== "string") continue;
      if (payTo.toLowerCase() !== payee.toLowerCase() || asset.toLowerCase() !== APPROVAL_BASE_USDC.toLowerCase()) continue;
      return { network: BASE_MAINNET, amount, payTo, asset };
    }
  } catch {
    // Not a readable offer.
  }
  return undefined;
}

/** The rule of the paying functions: public https, or a server on this machine. */
async function isSellerUrl(raw: string): Promise<boolean> {
  const { protocol, hostname } = new URL(raw);
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]") return protocol === "https:" || protocol === "http:";
  const { isLocalHost } = await import("@vet402/sdk");
  return protocol === "https:" && !isLocalHost(hostname);
}

/**
 * One unpaid request to the seller, for an approval link after a refusal above the ceiling. It signs nothing and sends
 * no payment header. Undefined for a URL that cannot be paid, and when the seller does not ask this payee's price, or asks no more than the ceiling.
 */
export async function readSellerOffer(input: {
  url: string;
  method: string;
  payee: string;
  ceilingUsd: number;
  fetch: typeof fetch;
}): Promise<X402AcceptSummary | undefined> {
  try {
    if (!(await isSellerUrl(input.url))) return undefined;
    const method = input.method.toUpperCase();
    const response = await input.fetch(input.url, {
      method,
      ...(method === "POST" ? { body: "{}", headers: { "content-type": "application/json" } } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(OFFER_READ_TIMEOUT_MS),
    });
    void response.body?.cancel().catch(() => undefined);
    const offer = response.status === 402 ? offerOfPayee(response.headers.get("payment-required"), input.payee) : undefined;
    return offer !== undefined && BigInt(offer.amount) > BigInt(Math.round(input.ceilingUsd * 1_000_000)) ? offer : undefined;
  } catch {
    return undefined;
  }
}

async function resolveApprovalHoldFacts(
  payload: Record<string, unknown>,
  options: { url: string; method: string; resourceId: string; payer: string; nowMs: number },
): Promise<ApprovalHoldInput | undefined> {
  const existing = payload.approval_hold_facts as ApprovalHoldInput | undefined;
  if (existing !== undefined) return existing;
  const x402Accept = payload.x402_accept as X402AcceptSummary | undefined;
  if (x402Accept === undefined || !options.payer) return undefined;
  const { hostFromUrl, ledgerTestnetForNetwork, paymentRequestKey, spendLedgerRequestKey } = await import("@vet402/sdk");
  const host = hostFromUrl(options.url);
  if (!host || typeof spendLedgerRequestKey !== "function") return undefined;
  const journalKey = await paymentRequestKey({
    network: x402Accept.network,
    payer: options.payer,
    resource: options.url,
    request: { method: options.method, body: null },
  });
  const requestKey = await spendLedgerRequestKey(journalKey, false, x402Accept.network, options.payer);
  return {
    nowMs: options.nowMs,
    requestKey,
    jobKeys: [],
    network: x402Accept.network,
    testnet: ledgerTestnetForNetwork(x402Accept.network),
    payer: options.payer,
    payTo: x402Accept.payTo,
    asset: x402Accept.asset,
    host,
    resourceId: options.resourceId,
    named: false,
    tool: null,
  };
}

export async function offerApprovalOnSpendRefusal(input: OfferApprovalInput): Promise<OfferApprovalResult | null> {
  if (!approvalLinkFeatureEnabled(input.env, input.setup)) return null;
  if (!refusalTriggersApprovalLink(input.refuseReasons, input.spendRule)) return null;

  const eligible = approvalEligibility(input);
  if (!eligible.ok) {
    return {
      approval: null,
      approval_error: "not_eligible",
      summaryLines: withApprovalHint([eligible.reason], null),
      reasonCodes: input.refuseReasons,
    };
  }

  if (input.approvalHoldFacts === undefined || input.ledger === undefined) return null;

  const { ledgerTestnetForNetwork } = await import("@vet402/sdk");
  const holdInput: ApprovalHoldInput = {
    ...input.approvalHoldFacts,
    nowMs: input.nowMs,
    testnet: ledgerTestnetForNetwork(input.approvalHoldFacts.network),
    ...(input.allowRepeatPayment === true ? { allowRepeatPayment: true } : {}),
  };

  const getNowMs = input.getNowMs ?? (() => Date.now());
  const held = await input.ledger.beginApprovalHold(holdInput);
  let holdRowId: string | null = held.ok ? held.rowId : null;

  if (!held.ok) {
    if (held.refusal.code === "approval_pending" && held.refusal.pendingRow !== undefined) {
      let pendingRow = held.refusal.pendingRow;
      const waitUntil = input.nowMs + effectiveApprovalRequestTimeoutMs();
      while (approvalUrlFromStoredRow(pendingRow) === null && getNowMs() < waitUntil && holdRowId === null) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const retry = await input.ledger.beginApprovalHold(holdInput);
        if (retry.ok) {
          holdRowId = retry.rowId;
          break;
        }
        if (retry.refusal.code === "approval_pending" && retry.refusal.pendingRow !== undefined) {
          pendingRow = retry.refusal.pendingRow;
          continue;
        }
        return beginApprovalHoldFailureResult(retry.refusal.code, input.refuseReasons);
      }
      if (holdRowId === null) {
        const stored = approvalUrlFromStoredRow(pendingRow);
        if (stored !== null) {
          return {
            approval: stored,
            approval_error: null,
            approval_pending_note: "Retrieval token omitted because the same approval link is already pending.",
            summaryLines: withApprovalHint(["Approval is already pending for this request."], stored),
            reasonCodes: [...input.refuseReasons, "approval_pending"],
          };
        }
        if (held.refusal.code === "approval_pending") {
          return beginApprovalHoldFailureResult("approval_pending", input.refuseReasons);
        }
      }
    } else {
      return beginApprovalHoldFailureResult(held.refusal.code, input.refuseReasons);
    }
  }

  if (holdRowId === null) {
    return beginApprovalHoldFailureResult("approval_pending", input.refuseReasons);
  }

  const mcpUrl = (input.env[APPROVAL_MCP_URL_ENV]?.trim() || DEFAULT_APPROVAL_MCP_URL).replace(/\/$/, "");
  const call = input.callApprovalMcp ?? callPublicApprovalMcp;
  const mcpArgs = {
    url: input.url,
    method: input.method.toUpperCase(),
    network: eligible.network,
    max_amount_usd: eligible.max_amount_usd,
  };
  const response = await call(mcpArgs, {
    mcpUrl,
    fetch: input.fetch,
    nowMs: input.nowMs,
    deadlineMs: input.nowMs + effectiveApprovalRequestTimeoutMs(),
    getNowMs,
  });

  if (response.kind === "ok") {
    const approval = approvalFromMcpBody(response.body, input.env);
    if (approval === null) {
      return {
        approval: null,
        approval_error: "unreachable",
        approval_pending_note: "The approval server returned a link this client does not trust.",
        summaryLines: withApprovalHint(["The approval server returned an unreadable answer."], null),
        reasonCodes: input.refuseReasons,
      };
    }
    const finalized = await input.ledger.finalizeApprovalHold({
      nowMs: input.nowMs,
      rowId: holdRowId,
      approvalUrl: approval.url,
      approvalExpiresAt: approval.expires_at,
    });
    if (!finalized.ok) {
      return {
        approval,
        approval_error: null,
        summaryLines: withApprovalHint(
          [
            "Spending is blocked by the owner's rules. A browser approval link is available.",
            APPROVAL_LINK_LEDGER_RECORD_FAILED,
          ],
          approval,
        ),
        reasonCodes: input.refuseReasons,
      };
    }
    return {
      approval,
      approval_error: null,
      summaryLines: withApprovalHint(
        ["Spending is blocked by the owner's rules. A browser approval link is available."],
        approval,
      ),
      reasonCodes: input.refuseReasons,
    };
  }

  if (response.kind === "refused") {
    const dropFailed = await dropApprovalHoldOrHoldUnwritable(input.ledger, {
      nowMs: input.nowMs,
      rowId: holdRowId,
      refuseReasons: input.refuseReasons,
    });
    if (dropFailed !== null) return dropFailed;
    return {
      approval: null,
      approval_error: "seller_refused",
      summaryLines: withApprovalHint([sellerRefusedSummary({ reason: response.reason, codes: response.codes })], null),
      reasonCodes: input.refuseReasons,
    };
  }

  if (response.kind === "rate_limited") {
    const dropFailed = await dropApprovalHoldOrHoldUnwritable(input.ledger, {
      nowMs: input.nowMs,
      rowId: holdRowId,
      refuseReasons: input.refuseReasons,
    });
    if (dropFailed !== null) return dropFailed;
    return {
      approval: null,
      approval_error: "rate_limited",
      summaryLines: withApprovalHint(["The approval server rate-limited this request."], null),
      reasonCodes: input.refuseReasons,
    };
  }

  if (response.kind === "connect_failed") {
    const dropFailed = await dropApprovalHoldOrHoldUnwritable(input.ledger, {
      nowMs: input.nowMs,
      rowId: holdRowId,
      refuseReasons: input.refuseReasons,
    });
    if (dropFailed !== null) return dropFailed;
    return {
      approval: null,
      approval_error: "unreachable",
      summaryLines: withApprovalHint(["The approval server could not be reached."], null),
      reasonCodes: input.refuseReasons,
    };
  }

  // The hold was written by this SDK, so the time it lasts is this SDK's.
  const { APPROVAL_HOLD_TTL_MS } = await import("@vet402/sdk");
  const holdUntil = new Date(input.nowMs + APPROVAL_HOLD_TTL_MS).toISOString();
  const timeoutMsg =
    response.kind === "timeout"
      ? `The approval server did not answer in time. The same request stays on hold until ${holdUntil}. After that, call this tool again.`
      : "The approval server closed before a full answer arrived. The hold remains in case an approval was created.";
  return {
    approval: null,
    approval_error: "unreachable",
    summaryLines: withApprovalHint([timeoutMsg], null),
    reasonCodes: input.refuseReasons,
  };
}

const LEDGER_INFRA_REASONS = new Set([
  "spend_ledger_unreadable",
  "spend_ledger_unwritable",
  "spend_ledger_busy",
  "spend_rules_unreadable",
  "spend_rules_invalid",
  "spend_rules_missing",
  "previous_payment_pending",
  "previous_payment_settled",
]);

function readRefuseReasons(payload: Record<string, unknown>): string[] {
  if (Array.isArray(payload.refuse_reasons)) {
    return payload.refuse_reasons.filter((c): c is string => typeof c === "string");
  }
  if (Array.isArray(payload.reason_codes)) {
    return payload.reason_codes.filter((c): c is string => typeof c === "string");
  }
  return [];
}

function readSpendRule(payload: Record<string, unknown>): string | undefined {
  if (typeof payload.spend_rule === "string") return payload.spend_rule;
  const rec = payload.decision_record as { spend_rule?: string } | undefined;
  return typeof rec?.spend_rule === "string" ? rec.spend_rule : undefined;
}

function offerApprovalWithoutMcpCall(
  payload: Record<string, unknown>,
  options: {
    env: Record<string, string | undefined>;
    setup: SpendLedgerSetup;
    solanaPayee: boolean;
  },
): OfferApprovalResult | null {
  if (!approvalLinkFeatureEnabled(options.env, options.setup)) return null;
  const refuseReasons = readRefuseReasons(payload);
  const spendRule = readSpendRule(payload);
  if (options.solanaPayee && refuseReasons.length > 0) {
    return {
      approval: null,
      approval_error: "not_eligible",
      summaryLines: withApprovalHint(["Solana payments are not eligible for browser approval."], null),
      reasonCodes: refuseReasons,
    };
  }
  if (refuseReasons.includes("spend_rule_refused") && spendRule !== undefined && !refusalTriggersApprovalLink(refuseReasons, spendRule)) {
    return {
      approval: null,
      approval_error: "not_eligible",
      summaryLines: withApprovalHint(
        ["This payment is not eligible for browser approval under the active spend rules."],
        null,
      ),
      reasonCodes: refuseReasons,
    };
  }
  if (refuseReasons.some((c) => LEDGER_INFRA_REASONS.has(c))) {
    return {
      approval: null,
      approval_error: "not_eligible",
      summaryLines: withApprovalHint(["Spending is blocked before a browser approval can be requested."], null),
      reasonCodes: refuseReasons,
    };
  }
  return null;
}

/** Attach approval fields to early index refusals (spend setup broken before pay runs). */
export function enrichEarlyRefusalPayload(
  payload: Record<string, unknown>,
  env: Record<string, string | undefined>,
  setup: SpendLedgerSetup,
): Record<string, unknown> {
  const offer = offerApprovalWithoutMcpCall(payload, { env, setup, solanaPayee: false });
  if (offer === null) return stripInternalApprovalFields(payload);
  return mergeApprovalIntoToolJson(payload, offer);
}

export async function enrichToolPayloadWithApproval(
  payload: Record<string, unknown>,
  options: {
    env: Record<string, string | undefined>;
    setup: SpendLedgerSetup;
    nowMs?: number;
    url: string;
    method: string;
    resourceId: string;
    payer: string;
    body?: string;
    headers?: Record<string, string>;
    solanaPayee: boolean;
    allowRepeatPayment?: boolean;
    fetch?: typeof fetch;
    callApprovalMcp?: typeof callPublicApprovalMcp;
    getNowMs?: () => number;
  },
): Promise<Record<string, unknown>> {
  const signed = payload.signed === true;
  const state = payload.payment_state;
  // With allowRepeatPayment, "paid" names an earlier payment, and this call asks for a new one.
  const refusedRepeat = options.allowRepeatPayment === true && state === "paid" && options.setup.rulesActive;
  if (signed || (state !== "not_paid" && state !== undefined && payload.decision !== "REFUSE" && !refusedRepeat)) {
    return stripInternalApprovalFields(payload);
  }
  if (!approvalLinkFeatureEnabled(options.env, options.setup)) {
    return stripInternalApprovalFields(payload);
  }
  const refuseReasons = Array.isArray(payload.refuse_reasons)
    ? payload.refuse_reasons.filter((c): c is string => typeof c === "string")
    : Array.isArray(payload.reason_codes)
      ? payload.reason_codes.filter((c): c is string => typeof c === "string")
      : [];
  const spendRule =
    typeof payload.spend_rule === "string"
      ? payload.spend_rule
      : typeof (payload.decision_record as { spend_rule?: string } | undefined)?.spend_rule === "string"
        ? (payload.decision_record as { spend_rule: string }).spend_rule
        : undefined;
  const x402Accept = payload.x402_accept as X402AcceptSummary | undefined;
  const nowMs = options.nowMs ?? Date.now();
  const approvalHoldFacts =
    (payload.approval_hold_facts as ApprovalHoldInput | undefined) ??
    (await resolveApprovalHoldFacts(payload, {
      url: options.url,
      method: options.method,
      resourceId: options.resourceId,
      payer: options.payer,
      nowMs,
    }));
  const headerKeys = options.headers === undefined ? 0 : Object.keys(options.headers).length;
  const offer = await offerApprovalOnSpendRefusal({
    env: options.env,
    setup: options.setup,
    ledger: options.setup.ledger,
    nowMs,
    url: options.url,
    method: options.method,
    resourceId: options.resourceId,
    payer: options.payer,
    body: options.body,
    hasCustomHeaders: headerKeys > 0,
    solanaPayee: options.solanaPayee,
    refuseReasons,
    spendRule,
    x402Accept,
    approvalHoldFacts,
    allowRepeatPayment: options.allowRepeatPayment,
    fetch: options.fetch,
    callApprovalMcp: options.callApprovalMcp,
    getNowMs: options.getNowMs,
  });
  if (offer === null) {
    const fallback = offerApprovalWithoutMcpCall(payload, options);
    if (fallback === null) return stripInternalApprovalFields(payload);
    return mergeApprovalIntoToolJson(payload, fallback);
  }
  return mergeApprovalIntoToolJson(payload, offer);
}

export function stripInternalApprovalFields<T extends Record<string, unknown>>(payload: T): T {
  const { x402_accept: _x402, approval_hold_facts: _facts, ...rest } = payload;
  return rest as T;
}

export function mergeApprovalIntoToolJson<T extends Record<string, unknown>>(
  payload: T,
  approval: OfferApprovalResult,
): T & { approval: ApprovalPayload | null; approval_error: ApprovalErrorCode | null } {
  const publicPayload = stripInternalApprovalFields(payload);
  const summary = [typeof publicPayload.summary === "string" ? publicPayload.summary : "", ...approval.summaryLines]
    .filter(Boolean)
    .join(" ");
  const reasonField = Array.isArray(publicPayload.refuse_reasons)
    ? "refuse_reasons"
    : Array.isArray(publicPayload.reason_codes)
      ? "reason_codes"
      : null;
  const mergedReasons =
    reasonField === null
      ? approval.reasonCodes
      : [...new Set([...(publicPayload[reasonField] as string[]), ...approval.reasonCodes])];
  return {
    ...publicPayload,
    ...(reasonField === null ? {} : { [reasonField]: mergedReasons }),
    summary,
    approval: approval.approval,
    approval_error: approval.approval_error,
    ...(approval.approval_pending_note !== undefined
      ? { approval_note: approval.approval_pending_note }
      : {}),
  } as unknown as T & { approval: ApprovalPayload | null; approval_error: ApprovalErrorCode | null };
}