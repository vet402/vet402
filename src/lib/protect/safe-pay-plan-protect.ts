import {
  amountBaseFromUsd,
  batchFeeFor,
  formatFeeEstimateUsd,
} from "@/lib/protect/batch-fee";
import { diagnoseLive } from "@/lib/diagnose/diagnose";
import { parseChallengeText } from "@/lib/diagnose/parse";
import {
  canonicalNetwork,
  isKnownMainnet,
  payToOk,
  pinnedAssetFor,
  READABLE_SCHEMES,
  usdAtomic,
} from "@/lib/diagnose/assets";
import { pinnedFetch } from "@/lib/net/pinned-fetch";
import type { ProtectUnavailableReasonCode } from "@/lib/protect/protect-unavailable";
import type { SafePayProtectReasonCode } from "@/lib/protect/protect-reason-codes";
import { type RegistryLoadResult, loadProtectRegistry } from "@/lib/protect/registry-snapshot";
import {
  listingProtectRegistrationStatus,
  listingRegistrationMaterialForCheck,
  resolveListingRegistration,
  listingRegistrationResolveInput,
  type ListingRegistrationMaterial,
  type SellerProtectRegistration,
  type SellerProtectRegistrationStatus,
} from "@/lib/protect/seller-registration";
import { protectLiteSessionEconomicOk, safePayPlanProtectEnabled } from "@/lib/protect/config";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import type { CheckSellerOutput, SafePayPlanOutput } from "@/lib/mcp/schemas";

export type SafePayProtectBlock = {
  available: boolean;
  mode: "session-batch" | "single-order" | null;
  reason_code: SafePayProtectReasonCode;
  protect_error_code: "E_SCORE_BLOCK" | "E_SESSION_UNECONOMIC" | "E_BELOW_SINGLE_MIN" | null;
  fee_payer: "seller_deducted";
  fee_estimate_basis: "single_order_exact" | "session_batch_1usd_target" | "unknown_price";
  fee_base_units: string | null;
  fee_estimate_usd: string | null;
  session_batch_1usd_fee_usd: "0.010000";
  session_budget_min_usd: "0.500000";
  session_budget_max_usd: "5.000000";
  sdk_package: "@vet402/sdk";
  sdk_method: "protect_pay";
};

export type SafePayNextAction = {
  action_kind:
    | "call_mcp_tool"
    | "call_sdk_protect_pay"
    | "call_standard_x402"
    | "select_alternative"
    | "abort";
  mcp_tool:
    | "find_x402_sellers"
    | "check_x402_seller"
    | "get_agent_trust_profile"
    | "safe_pay_plan"
    | "check_after_payment"
    | null;
  mcp_args: Record<string, unknown> | null;
  sdk_call: {
    package: "@vet402/sdk";
    method: "protect_pay";
    mode: "session-batch" | "single-order";
  } | null;
  protect_recommended: boolean;
  reason_code: string;
};

const SESSION_BATCH_1USD_FEE = "0.010000" as const;
const SESSION_BUDGET_MIN = "0.500000" as const;
const SESSION_BUDGET_MAX = "5.000000" as const;
const LITE_PER_ORDER_MAX_USD = 5;
const SINGLE_ORDER_MIN_USD = 0.5;
const CALLER_AMOUNT_MAX_USD = 1_000_000_000;
const LIVE_402_BODY_CAP_BYTES = 256 * 1024;

async function readLive402Challenge(
  res: Response,
): Promise<{ text: string; unreadable: boolean; replay: Response }> {
  const replayOf = (text: string) =>
    new Response(text, { status: res.status, headers: res.headers });
  const body = res.body;
  if (!body || typeof body.getReader !== "function") {
    return { text: "", unreadable: true, replay: replayOf("") };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > LIVE_402_BODY_CAP_BYTES) {
        void reader.cancel();
        return { text: "", unreadable: true, replay: replayOf("") };
      }
      chunks.push(value);
    }
  } catch {
    void reader.cancel();
    return { text: "", unreadable: true, replay: replayOf("") };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder("utf-8").decode(merged);
  return { text, unreadable: false, replay: replayOf(text) };
}

export type DirectAmountInspection =
  | { status: "known"; amountUsd: number }
  | { status: "invalid" }
  | { status: "absent" };

function inspectUsdAmount(value: number | null | undefined): DirectAmountInspection {
  if (value === null || value === undefined) return { status: "absent" };
  if (!Number.isFinite(value) || value <= 0 || value > CALLER_AMOUNT_MAX_USD) return { status: "invalid" };
  return { status: "known", amountUsd: value };
}

export function inspectPlanAmountUsd(
  plan: Pick<SafePayPlanOutput, "suggested_max_usd">,
  callerAmountUsd: number | null | undefined,
): DirectAmountInspection {
  const suggested = inspectUsdAmount(plan.suggested_max_usd);
  if (suggested.status !== "absent") return suggested;
  return inspectUsdAmount(callerAmountUsd);
}

export function resolvePlanAmountUsd(
  plan: Pick<SafePayPlanOutput, "suggested_max_usd">,
  callerAmountUsd: number | null | undefined,
): number | null {
  const inspected = inspectPlanAmountUsd(plan, callerAmountUsd);
  return inspected.status === "known" ? inspected.amountUsd : null;
}

function usdNumberFromAtomicLedger(ledger: string): number | null {
  if (!/^[0-9]+$/.test(ledger)) return null;
  const n = Number(ledger) / 1_000_000;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function usdFromLiveAcceptAmount(amount: string, decimals: number): number | null {
  if (/^0+$/.test(amount)) return 0;
  const ledger = usdAtomic(amount, decimals);
  if (!ledger) return null;
  return usdNumberFromAtomicLedger(ledger);
}

function isInvalidKnownAmount(amountUsd: number | null): boolean {
  return amountUsd !== null && (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > CALLER_AMOUNT_MAX_USD);
}

export type Live402AmountUsdDeps = Pick<
  Parameters<typeof diagnoseLive>[0],
  "fetchImpl" | "resolve" | "now" | "dbPresent" | "catalogLookup" | "timeoutMs"
>;

export type ProtectAmountStatus = "known" | "unknown" | "unverified" | "invalid";

export type ProtectAmountResolution = {
  amountUsd: number | null;
  amountStatus: ProtectAmountStatus;
  liveFetchFailed?: boolean;
};

type Live402Scan = {
  matchedUsd: number | null;
  sawCandidate: boolean;
  liveFetchFailed: boolean;
};

type UsdcCandidate = {
  usd: number;
  net: string;
  payTo: string | undefined;
};

async function scanLive402Amount(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "pay_to" | "network">,
  deps?: Live402AmountUsdDeps,
): Promise<Live402Scan> {
  let live: Awaited<ReturnType<typeof diagnoseLive>>;
  let challengeText = "";
  let challengeUnreadable = false;
  const innerFetch = deps?.fetchImpl ?? pinnedFetch;
  try {
    live = await diagnoseLive({
      url,
      method: method?.toUpperCase() === "POST" ? "POST" : "GET",
      ...deps,
      fetchImpl: async (reqUrl, init, pin) => {
        const res = await innerFetch(reqUrl, init, pin);
        if (res.status === 402) {
          const read = await readLive402Challenge(res);
          challengeUnreadable = read.unreadable;
          challengeText = read.text;
          return read.replay;
        }
        return res;
      },
    });
  } catch {
    return { matchedUsd: null, sawCandidate: false, liveFetchFailed: true };
  }
  if (challengeUnreadable) {
    return { matchedUsd: null, sawCandidate: false, liveFetchFailed: false };
  }
  if (!live.ok || live.body.http_status !== 402) {
    return { matchedUsd: null, sawCandidate: false, liveFetchFailed: false };
  }
  const payTo = plan.pay_to?.toLowerCase() || null;
  const planNet = plan.network ? canonicalNetwork(plan.network) : null;
  const usable: UsdcCandidate[] = [];
  const invalidZero: UsdcCandidate[] = [];
  const seen = new Set<string>();
  const pushCandidate = (row: { network: string; amount: string; asset: string; payTo?: string }) => {
    const net = canonicalNetwork(row.network);
    const pay = row.payTo?.toLowerCase();
    if (!net || !pay) return;
    const pin = pinnedAssetFor(net, row.asset);
    if (!pin || pin.kind !== "usdc") return;
    const usd = usdFromLiveAcceptAmount(row.amount, pin.decimals);
    if (usd === null || !Number.isFinite(usd)) return;
    const key = `${net}\0${pay}\0${usd}\0${row.amount}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (usd > 0) usable.push({ usd, net, payTo: pay });
    else invalidZero.push({ usd, net, payTo: pay });
  };
  for (const row of live.payableAccepts) pushCandidate(row);
  const parsed = challengeText ? parseChallengeText(challengeText) : null;
  if (parsed?.versionOk) {
    for (const row of parsed.accepts) {
      if (!READABLE_SCHEMES.has(row.scheme.toLowerCase())) continue;
      if (!isKnownMainnet(row.network)) continue;
      if (!payToOk(row.network, row.payTo)) continue;
      const pin = pinnedAssetFor(canonicalNetwork(row.network), row.asset);
      if (!pin?.purchasable || pin.kind !== "usdc") continue;
      if (!/^0+$/.test(row.amount)) continue;
      pushCandidate(row);
    }
  }
  if (usable.length === 0 && invalidZero.length === 0) {
    return { matchedUsd: null, sawCandidate: false, liveFetchFailed: false };
  }

  const matchesPlan = (row: UsdcCandidate) => {
    if (planNet && payTo) return row.net === planNet && row.payTo === payTo;
    if (planNet && row.net !== planNet) return false;
    if (payTo && row.payTo !== payTo) return false;
    return true;
  };
  const matchedUsable = usable.filter(matchesPlan);
  if (matchedUsable.length > 0) {
    const uniqueRows = [
      ...new Set(matchedUsable.map((row) => `${row.net}\0${row.payTo ?? ""}\0${row.usd}`)),
    ];
    if (uniqueRows.length === 1) {
      return { matchedUsd: matchedUsable[0]!.usd, sawCandidate: true, liveFetchFailed: false };
    }
    return { matchedUsd: null, sawCandidate: true, liveFetchFailed: false };
  }
  const matchedInvalid = invalidZero.filter(matchesPlan);
  if (matchedInvalid.length > 0) {
    return { matchedUsd: 0, sawCandidate: true, liveFetchFailed: false };
  }
  return { matchedUsd: null, sawCandidate: true, liveFetchFailed: false };
}

/** Spec 3.3(a)②: live 402 accepts[].amount / maxAmountRequired when verified price is absent. */
export async function live402AmountUsdForPlan(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "pay_to" | "network">,
  deps?: Live402AmountUsdDeps,
): Promise<number | null> {
  const scan = await scanLive402Amount(url, method, plan, deps);
  if (scan.liveFetchFailed) return null;
  // Number-only API: a value is returned only when the amount is known. Zero, invalid and unverified are null.
  if (scan.matchedUsd === null || isInvalidKnownAmount(scan.matchedUsd)) return null;
  return scan.matchedUsd;
}

export async function resolveProtectPlanAmount(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "suggested_max_usd" | "pay_to" | "network">,
  callerAmountUsd?: number | null,
  deps?: Live402AmountUsdDeps,
): Promise<ProtectAmountResolution> {
  const direct = inspectPlanAmountUsd(plan, callerAmountUsd);
  if (direct.status === "known") return { amountUsd: direct.amountUsd, amountStatus: "known" };
  if (direct.status === "invalid") return { amountUsd: null, amountStatus: "invalid" };
  const scan = await scanLive402Amount(url, method, plan, deps);
  if (scan.liveFetchFailed) return { amountUsd: null, amountStatus: "unknown", liveFetchFailed: true };
  if (scan.matchedUsd !== null) {
    if (isInvalidKnownAmount(scan.matchedUsd)) return { amountUsd: scan.matchedUsd, amountStatus: "invalid" };
    return { amountUsd: scan.matchedUsd, amountStatus: "known" };
  }
  if (scan.sawCandidate) return { amountUsd: null, amountStatus: "unverified" };
  return { amountUsd: null, amountStatus: "unknown" };
}

function directProtectPlanAmount(
  plan: Pick<SafePayPlanOutput, "suggested_max_usd">,
  callerAmountUsd?: number | null,
): ProtectAmountResolution {
  const direct = inspectPlanAmountUsd(plan, callerAmountUsd);
  if (direct.status === "known") return { amountUsd: direct.amountUsd, amountStatus: "known" };
  if (direct.status === "invalid") return { amountUsd: null, amountStatus: "invalid" };
  return { amountUsd: null, amountStatus: "unknown" };
}

function recommendationNeedsLaterStages(
  recommendation: ProtectPlanEvalInput["recommendation"],
  notInCatalog: boolean | undefined,
): boolean {
  if (recommendation === "BLOCK") return false;
  if (notInCatalog) return false;
  if (recommendation === null) return false;
  if (recommendation !== "ALLOW" && recommendation !== "WARN") return false;
  return true;
}

export async function resolveProtectPlanAmountUsd(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "suggested_max_usd" | "pay_to" | "network">,
  callerAmountUsd?: number | null,
  deps?: Live402AmountUsdDeps,
): Promise<number | null> {
  const resolved = await resolveProtectPlanAmount(url, method, plan, callerAmountUsd, deps);
  // Number-only API: null unless the status is known, so a zero or invalid quote never reads as an amount.
  return resolved.amountStatus === "known" ? resolved.amountUsd : null;
}

function feeFieldsForAmount(
  amountUsd: number | null,
  amountStatus: ProtectAmountStatus,
  sessionBatch: boolean,
): Pick<SafePayProtectBlock, "fee_estimate_basis" | "fee_base_units" | "fee_estimate_usd"> {
  if (amountStatus !== "known" || amountUsd === null) return unknownFeeFields();
  if (sessionBatch && amountUsd < SINGLE_ORDER_MIN_USD) {
    const batchBase = amountBaseFromUsd(1);
    const fee = batchFeeFor(batchBase);
    return {
      fee_estimate_basis: "session_batch_1usd_target",
      fee_base_units: fee.toString(),
      fee_estimate_usd: formatFeeEstimateUsd(fee),
    };
  }
  const base = amountBaseFromUsd(amountUsd);
  const fee = batchFeeFor(base);
  return {
    fee_estimate_basis: "single_order_exact",
    fee_base_units: fee.toString(),
    fee_estimate_usd: formatFeeEstimateUsd(fee),
  };
}

function unknownFeeFields(): Pick<SafePayProtectBlock, "fee_estimate_basis" | "fee_base_units" | "fee_estimate_usd"> {
  return { fee_estimate_basis: "unknown_price", fee_base_units: null, fee_estimate_usd: null };
}

function baseProtectFields(
  partial: Omit<
    SafePayProtectBlock,
    | "fee_payer"
    | "session_batch_1usd_fee_usd"
    | "session_budget_min_usd"
    | "session_budget_max_usd"
    | "sdk_package"
    | "sdk_method"
  >,
): SafePayProtectBlock {
  return {
    ...partial,
    fee_payer: "seller_deducted",
    session_batch_1usd_fee_usd: SESSION_BATCH_1USD_FEE,
    session_budget_min_usd: SESSION_BUDGET_MIN,
    session_budget_max_usd: SESSION_BUDGET_MAX,
    sdk_package: "@vet402/sdk",
    sdk_method: "protect_pay",
  };
}

export type ProtectPlanEvalInput = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  registered: boolean;
  amountUsd: number | null;
  amountStatus?: ProtectAmountStatus;
  forceSingleOrder?: boolean;
  sessionEconomicOk?: boolean;
  /** Plan URL for next_action MCP args (amount verification). */
  planUrl?: string;
  /** When true, steer is abort-only (not in §3.3(b) six-state matrix). */
  notInCatalog?: boolean;
  /** Registry snapshot could not be read. Distinct from registered=false. */
  registryUnreadable?: boolean;
  /** P1-4 D20+§3.3(d): unreadable registry continues with bridge_unavailable. BLOCK still aborts. */
  registryUnavailableContinue?: boolean;
  /** Live 402 quote fetch threw. Distinct from registryUnreadable and amount_unknown. */
  liveQuoteUnavailable?: boolean;
};

export type ProtectBridgeEvalInput = Omit<ProtectPlanEvalInput, "registered" | "registryUnreadable">;

export type ProtectPlanEval = {
  protect: SafePayProtectBlock;
  next_action: SafePayNextAction;
  unavailableReason: ProtectUnavailableReasonCode | null;
};

type NextForOpts = {
  mcp_tool?: SafePayNextAction["mcp_tool"];
  mcp_args?: Record<string, unknown> | null;
  /** Secondary protect_pay hint (e.g. session-batch when single-order forced below min). */
  sdk_call?: SafePayNextAction["sdk_call"];
};

function nextFor(
  action_kind: SafePayNextAction["action_kind"],
  reason_code: string,
  protect_recommended: boolean,
  mode: "session-batch" | "single-order" | null,
  opts?: NextForOpts,
): SafePayNextAction {
  const sdkFromMode =
    action_kind === "call_sdk_protect_pay" && mode
      ? {
          package: "@vet402/sdk" as const,
          method: "protect_pay" as const,
          mode,
        }
      : null;
  return {
    action_kind,
    mcp_tool: opts?.mcp_tool ?? null,
    mcp_args: opts?.mcp_args ?? null,
    sdk_call: opts?.sdk_call ?? sdkFromMode,
    protect_recommended,
    reason_code,
  };
}

/** Plan hostname seeds find_x402_sellers (spec §3.4(b); same host as listing). */
function findRegisteredSellerArgs(planUrl: string | undefined): Record<string, unknown> {
  const args: Record<string, unknown> = { protect_supported: true };
  if (!planUrl) return args;
  try {
    const host = new URL(planUrl).hostname.toLowerCase();
    if (host.length >= 3 && host.length <= 80) args.query = host;
  } catch {
    return args;
  }
  return args;
}

function amountStatusOf(input: Pick<ProtectPlanEvalInput, "amountUsd" | "amountStatus">): ProtectAmountStatus {
  if (input.amountStatus === "invalid" || isInvalidKnownAmount(input.amountUsd)) return "invalid";
  if (input.amountStatus) return input.amountStatus;
  if (
    input.amountUsd !== null &&
    Number.isFinite(input.amountUsd) &&
    input.amountUsd > 0 &&
    input.amountUsd <= CALLER_AMOUNT_MAX_USD
  ) {
    return "known";
  }
  return "unknown";
}

function closedEval(
  reason: SafePayProtectBlock["reason_code"],
  unavailableReason: ProtectUnavailableReasonCode,
  fees: Pick<SafePayProtectBlock, "fee_estimate_basis" | "fee_base_units" | "fee_estimate_usd">,
  next: SafePayNextAction,
  protect_error_code: SafePayProtectBlock["protect_error_code"] = null,
): ProtectPlanEval {
  return {
    protect: baseProtectFields({
      available: false,
      mode: null,
      reason_code: reason,
      protect_error_code,
      ...fees,
    }),
    next_action: next,
    unavailableReason,
  };
}

function gapAbortEval(
  unavailableReason: ProtectUnavailableReasonCode,
  fees: Pick<SafePayProtectBlock, "fee_estimate_basis" | "fee_base_units" | "fee_estimate_usd">,
  reason: SafePayProtectReasonCode,
): ProtectPlanEval {
  return closedEval(reason, unavailableReason, fees, nextFor("abort", reason, false, null));
}

function warnOrAllowS6Next(
  recommendation: "ALLOW" | "WARN",
  allowKind: "call_standard_x402",
  reason: string,
): SafePayNextAction {
  if (recommendation === "WARN") return nextFor("select_alternative", reason, false, null);
  return nextFor(allowKind, reason, false, null);
}

/** Decision table P1-3. Pure; used by MCP and REST eligibility. */
export function evaluateProtectPlan(input: ProtectPlanEvalInput): ProtectPlanEval {
  const sessionOk = input.sessionEconomicOk ?? protectLiteSessionEconomicOk();
  const amountStatus = amountStatusOf(input);
  const knownAmount = amountStatus === "known" ? input.amountUsd : null;
  const closedFees = feeFieldsForAmount(knownAmount, amountStatus, false);

  if (input.recommendation === "BLOCK") {
    return closedEval(
      "score_blocked",
      "score_blocked",
      closedFees,
      nextFor("abort", "score_blocked", false, null),
      "E_SCORE_BLOCK",
    );
  }

  if (
    input.registryUnavailableContinue &&
    (input.recommendation === "ALLOW" || input.recommendation === "WARN")
  ) {
    const unregisteredNext =
      input.recommendation === "WARN"
        ? nextFor("select_alternative", "bridge_unavailable", false, null, {
            mcp_tool: "find_x402_sellers",
            mcp_args: findRegisteredSellerArgs(input.planUrl),
          })
        : nextFor("call_standard_x402", "bridge_unavailable", false, null);
    return closedEval("bridge_unavailable", "bridge_unavailable", closedFees, unregisteredNext);
  }

  if (input.notInCatalog) {
    return gapAbortEval("not_in_catalog", closedFees, "not_in_catalog");
  }

  if (input.recommendation === null) {
    return gapAbortEval("recommendation_unavailable", closedFees, "recommendation_unavailable");
  }

  if (input.recommendation !== "ALLOW" && input.recommendation !== "WARN") {
    return gapAbortEval("recommendation_unavailable", closedFees, "recommendation_unavailable");
  }

  if (amountStatus === "invalid") {
    return gapAbortEval("invalid_amount_usd", unknownFeeFields(), "invalid_amount_usd");
  }

  if (input.registryUnreadable) {
    return gapAbortEval("bridge_unavailable", closedFees, "bridge_unavailable");
  }

  if (input.recommendation === "ALLOW" && !input.registered) {
    return closedEval(
      "seller_not_registered",
      "seller_not_registered",
      closedFees,
      nextFor("call_standard_x402", "seller_not_registered", false, null, {
        mcp_tool: "find_x402_sellers",
        mcp_args: findRegisteredSellerArgs(input.planUrl),
      }),
    );
  }

  if (input.recommendation === "WARN" && !input.registered) {
    return closedEval(
      "warn_unprotected",
      "warn_unprotected",
      closedFees,
      nextFor("select_alternative", "warn_unprotected", false, null, {
        mcp_tool: "find_x402_sellers",
        mcp_args: findRegisteredSellerArgs(input.planUrl),
      }),
    );
  }

  if (input.liveQuoteUnavailable) {
    return gapAbortEval("live_quote_unavailable", unknownFeeFields(), "live_quote_unavailable");
  }

  if (amountStatus === "unknown") {
    return gapAbortEval("amount_unknown", unknownFeeFields(), "amount_unknown");
  }

  if (amountStatus === "unverified" || knownAmount === null) {
    return gapAbortEval("amount_unverified", unknownFeeFields(), "amount_unverified");
  }

  if (knownAmount > LITE_PER_ORDER_MAX_USD) {
    return closedEval(
      "above_lite_max",
      "above_lite_max",
      closedFees,
      warnOrAllowS6Next(input.recommendation, "call_standard_x402", "above_lite_max"),
    );
  }

  if (input.forceSingleOrder && knownAmount < SINGLE_ORDER_MIN_USD) {
    return closedEval(
      "below_single_min",
      "below_single_min",
      closedFees,
      warnOrAllowS6Next(input.recommendation, "call_standard_x402", "below_single_min"),
      "E_BELOW_SINGLE_MIN",
    );
  }

  if (!sessionOk) {
    return closedEval(
      "session_uneconomic",
      "session_uneconomic",
      closedFees,
      warnOrAllowS6Next(input.recommendation, "call_standard_x402", "session_uneconomic"),
      "E_SESSION_UNECONOMIC",
    );
  }

  const mode: "session-batch" | "single-order" =
    knownAmount < SINGLE_ORDER_MIN_USD ? "session-batch" : "single-order";
  const feePart = feeFieldsForAmount(knownAmount, "known", mode === "session-batch");

  if (input.recommendation === "ALLOW" && input.registered) {
    return {
      protect: baseProtectFields({
        available: true,
        mode,
        reason_code: "eligible",
        protect_error_code: null,
        ...feePart,
      }),
      next_action: nextFor("call_sdk_protect_pay", "eligible", true, mode),
      unavailableReason: null,
    };
  }

  if (input.recommendation === "WARN" && input.registered) {
    return {
      protect: baseProtectFields({
        available: true,
        mode,
        reason_code: "warn_use_escrow",
        protect_error_code: null,
        ...feePart,
      }),
      next_action: nextFor("call_sdk_protect_pay", "warn_use_escrow", true, mode),
      unavailableReason: null,
    };
  }

  return gapAbortEval("recommendation_unavailable", closedFees, "recommendation_unavailable");
}

/** Registry unreadable or unconfigured: do not treat as seller_not_registered (P1-3 decision table R04). */
export function evaluateProtectBridgeUnavailable(input?: ProtectBridgeEvalInput): ProtectPlanEval {
  return evaluateProtectPlan({
    recommendation: input?.recommendation ?? "ALLOW",
    registered: false,
    registryUnreadable: true,
    amountUsd: input?.amountUsd ?? null,
    amountStatus: input?.amountStatus,
    forceSingleOrder: input?.forceSingleOrder,
    sessionEconomicOk: input?.sessionEconomicOk,
    planUrl: input?.planUrl,
    notInCatalog: input?.notInCatalog,
  });
}

export function sellerOriginFromUrl(url: string, canonicalUrl: string | null): string | null {
  try {
    const u = new URL(canonicalUrl ?? url);
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function registeredFromRegistry(
  registry: RegistryLoadResult,
  origin: string | null,
  payTo: string | null | undefined,
  canonicalUrl?: string | null,
): { registered: boolean; bridgeUnavailable: boolean } {
  if (!origin) {
    return { registered: false, bridgeUnavailable: registry.ok === false };
  }
  const inputUrl = canonicalUrl ?? `https://${origin}`;
  const status = resolveListingRegistration(
    registry,
    listingRegistrationResolveInput({
      inputUrl,
      canonicalUrl: canonicalUrl ?? null,
      verifiedTermsPayTo: payTo,
      endpointPayTo: null,
    }),
  );
  return {
    registered: status === "registered",
    bridgeUnavailable: status === "unavailable",
  };
}

export async function attachSafePayProtect(
  url: string,
  plan: SafePayPlanOutput,
  seller: CheckSellerOutput,
  opts: {
    amount_usd?: number | null;
    force_single_order?: boolean;
    registry?: RegistryLoadResult;
    /** When set, registry is not loaded again (one read per request). */
    sellerRegistration?: SellerProtectRegistration;
    /** When set, registration is not derived again inside attachSafePayProtect (same verdict as check). */
    listingRegistrationStatus?: SellerProtectRegistrationStatus;
    /** When set, overrides listing URL and pay_to material (same object as check). */
    registrationMaterial?: ListingRegistrationMaterial;
    /** Catalog endpoint pay_to for registration lookup (not exposed on check_x402_seller). */
    catalogPayTo?: string | null;
    liveDeps?: Live402AmountUsdDeps;
  },
): Promise<SafePayPlanOutput & { protect: SafePayProtectBlock; next_action: SafePayNextAction }> {
  if (!safePayPlanProtectEnabled()) {
    throw new Error("safe_pay_plan_protect_disabled");
  }

  const directAmount = directProtectPlanAmount(plan, opts.amount_usd);
  const evalBase = {
    recommendation: plan.recommendation,
    amountUsd: directAmount.amountUsd,
    amountStatus: directAmount.amountStatus,
    forceSingleOrder: opts.force_single_order,
    notInCatalog: plan.not_in_catalog,
    planUrl: url,
  };

  if (!recommendationNeedsLaterStages(plan.recommendation, plan.not_in_catalog)) {
    const evalOut = evaluateProtectPlan({
      ...evalBase,
      registered: false,
    });
    return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
  }

  if (directAmount.amountStatus === "invalid") {
    const evalOut = evaluateProtectPlan({
      ...evalBase,
      registered: false,
    });
    return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
  }

  const registrationMaterial: ListingRegistrationMaterial =
    opts.registrationMaterial ??
    listingRegistrationMaterialForCheck({
      inputUrl: url,
      canonicalUrl: plan.canonical_url,
      verifiedTermsPayTo: seller.verified_terms?.pay_to,
      catalogPayTo: opts.catalogPayTo ?? plan.pay_to ?? null,
    });
  const listingStatus: SellerProtectRegistrationStatus =
    opts.listingRegistrationStatus ??
    (opts.sellerRegistration
      ? listingProtectRegistrationStatus(opts.sellerRegistration, registrationMaterial)
      : resolveListingRegistration(
          opts.registry ?? (await loadProtectRegistry()),
          listingRegistrationResolveInput(registrationMaterial),
        ));
  const bridgeUnavailable = listingStatus === "unavailable";
  const registered = listingStatus === "registered";

  if (bridgeUnavailable) {
    // D20+§3.3(d): funnel continues standard x402 with bridge_unavailable (retryable). P1-3 aborts.
    if (trustLayerStructuredNextActionEnabled()) {
      const evalOut = evaluateProtectPlan({
        ...evalBase,
        registered: false,
        registryUnavailableContinue: true,
      });
      return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
    }
    const evalOut = evaluateProtectPlan({
      ...evalBase,
      registered: false,
      registryUnreadable: true,
    });
    return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
  }

  if (!registered) {
    const evalOut = evaluateProtectPlan({
      ...evalBase,
      registered: false,
    });
    return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
  }

  let amount: ProtectAmountResolution;
  try {
    amount = await resolveProtectPlanAmount(url, seller.method ?? undefined, plan, opts.amount_usd, opts.liveDeps);
  } catch {
    amount = { amountUsd: null, amountStatus: "unknown", liveFetchFailed: true };
  }

  const evalOut = evaluateProtectPlan({
    ...evalBase,
    registered: true,
    liveQuoteUnavailable: amount.liveFetchFailed === true,
    amountUsd: amount.liveFetchFailed ? directAmount.amountUsd : amount.amountUsd,
    amountStatus: amount.liveFetchFailed ? directAmount.amountStatus : amount.amountStatus,
    forceSingleOrder: opts.force_single_order,
  });

  return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
}

export type SafePayPlanProtectOutput = SafePayPlanOutput & {
  protect: SafePayProtectBlock;
  next_action: SafePayNextAction;
};

export function isSafePayProtectEligible(evalOut: ProtectPlanEval): boolean {
  return evalOut.protect.available === true;
}