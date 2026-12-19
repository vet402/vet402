import {
  amountBaseFromUsd,
  batchFeeFor,
  formatFeeEstimateUsd,
} from "@/lib/protect/batch-fee";
import { diagnoseLive } from "@/lib/diagnose/diagnose";
import { canonicalNetwork, pinnedAssetFor, usdAtomic } from "@/lib/diagnose/assets";
import type { ProtectUnavailableReasonCode } from "@/lib/protect/protect-unavailable";
import { type RegistryLoadResult, isOriginRegistered, loadProtectRegistry } from "@/lib/protect/registry-snapshot";
import { protectLiteSessionEconomicOk, safePayPlanProtectEnabled } from "@/lib/protect/config";
import type { CheckSellerOutput, SafePayPlanOutput } from "@/lib/mcp/schemas";

export type SafePayProtectBlock = {
  available: boolean;
  mode: "session-batch" | "single-order" | null;
  reason_code:
    | "eligible"
    | "seller_not_registered"
    | "warn_use_escrow"
    | "warn_unprotected"
    | "score_blocked"
    | "session_uneconomic"
    | "below_single_min"
    | "above_lite_max"
    | "not_in_catalog"
    | "recommendation_unavailable"
    | "bridge_unavailable"
    | "amount_unknown"
    | "amount_unverified";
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

export function resolvePlanAmountUsd(
  plan: Pick<SafePayPlanOutput, "suggested_max_usd">,
  callerAmountUsd: number | null | undefined,
): number | null {
  if (plan.suggested_max_usd !== null && Number.isFinite(plan.suggested_max_usd) && plan.suggested_max_usd > 0) {
    return plan.suggested_max_usd;
  }
  if (callerAmountUsd !== null && callerAmountUsd !== undefined && Number.isFinite(callerAmountUsd) && callerAmountUsd > 0) {
    return callerAmountUsd;
  }
  return null;
}

function usdNumberFromAtomicLedger(ledger: string): number | null {
  if (!/^[0-9]+$/.test(ledger)) return null;
  const n = Number(ledger) / 1_000_000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export type Live402AmountUsdDeps = Pick<
  Parameters<typeof diagnoseLive>[0],
  "fetchImpl" | "resolve" | "now" | "dbPresent" | "catalogLookup" | "timeoutMs"
>;

export type ProtectAmountStatus = "known" | "unknown" | "unverified";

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
  try {
    live = await diagnoseLive({
      url,
      method: method?.toUpperCase() === "POST" ? "POST" : "GET",
      ...deps,
    });
  } catch {
    return { matchedUsd: null, sawCandidate: false, liveFetchFailed: true };
  }
  if (!live.ok || live.body.http_status !== 402) {
    return { matchedUsd: null, sawCandidate: false, liveFetchFailed: false };
  }
  const payTo = plan.pay_to?.toLowerCase() || null;
  const planNet = plan.network ? canonicalNetwork(plan.network) : null;
  const candidates: UsdcCandidate[] = [];
  for (const row of live.payableAccepts) {
    const pin = pinnedAssetFor(canonicalNetwork(row.network), row.asset);
    if (!pin || pin.kind !== "usdc") continue;
    const ledger = usdAtomic(row.amount, pin.decimals);
    if (!ledger) continue;
    const usd = usdNumberFromAtomicLedger(ledger);
    if (usd === null) continue;
    candidates.push({
      usd,
      net: canonicalNetwork(row.network),
      payTo: row.payTo?.toLowerCase(),
    });
  }
  if (candidates.length === 0) return { matchedUsd: null, sawCandidate: false, liveFetchFailed: false };

  if (planNet && payTo) {
    const match = candidates.find((row) => row.net === planNet && row.payTo === payTo);
    if (match) return { matchedUsd: match.usd, sawCandidate: true, liveFetchFailed: false };
    return { matchedUsd: null, sawCandidate: true, liveFetchFailed: false };
  }

  const filtered = candidates.filter((row) => {
    if (planNet && row.net !== planNet) return false;
    if (payTo && row.payTo !== payTo) return false;
    return true;
  });
  if (filtered.length === 1) return { matchedUsd: filtered[0]!.usd, sawCandidate: true, liveFetchFailed: false };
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
  return scan.matchedUsd;
}

export async function resolveProtectPlanAmount(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "suggested_max_usd" | "pay_to" | "network">,
  callerAmountUsd?: number | null,
  deps?: Live402AmountUsdDeps,
): Promise<ProtectAmountResolution> {
  const direct = resolvePlanAmountUsd(plan, callerAmountUsd);
  if (direct !== null) return { amountUsd: direct, amountStatus: "known" };
  const scan = await scanLive402Amount(url, method, plan, deps);
  if (scan.liveFetchFailed) return { amountUsd: null, amountStatus: "unknown", liveFetchFailed: true };
  if (scan.matchedUsd !== null) return { amountUsd: scan.matchedUsd, amountStatus: "known" };
  if (scan.sawCandidate) return { amountUsd: null, amountStatus: "unverified" };
  return { amountUsd: null, amountStatus: "unknown" };
}

function directProtectPlanAmount(
  plan: Pick<SafePayPlanOutput, "suggested_max_usd">,
  callerAmountUsd?: number | null,
): ProtectAmountResolution {
  const direct = resolvePlanAmountUsd(plan, callerAmountUsd);
  if (direct !== null) return { amountUsd: direct, amountStatus: "known" };
  return { amountUsd: null, amountStatus: "unknown" };
}

function liveFetchFailedEval(): ProtectPlanEval {
  return closedEval(
    "bridge_unavailable",
    "bridge_unavailable",
    unknownFeeFields(),
    nextFor("abort", "bridge_unavailable", false, null),
  );
}

export async function resolveProtectPlanAmountUsd(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "suggested_max_usd" | "pay_to" | "network">,
  callerAmountUsd?: number | null,
): Promise<number | null> {
  const resolved = await resolveProtectPlanAmount(url, method, plan, callerAmountUsd);
  return resolved.amountUsd;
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
  if (input.amountStatus) return input.amountStatus;
  if (input.amountUsd !== null && Number.isFinite(input.amountUsd) && input.amountUsd > 0) return "known";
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

  if (input.notInCatalog) {
    return closedEval("not_in_catalog", "not_in_catalog", closedFees, nextFor("abort", "not_in_catalog", false, null));
  }

  if (input.recommendation === null) {
    return closedEval(
      "recommendation_unavailable",
      "recommendation_unavailable",
      closedFees,
      nextFor("abort", "recommendation_unavailable", false, null),
    );
  }

  if (input.recommendation !== "ALLOW" && input.recommendation !== "WARN") {
    return closedEval(
      "recommendation_unavailable",
      "recommendation_unavailable",
      closedFees,
      nextFor("abort", "recommendation_unavailable", false, null),
    );
  }

  if (input.registryUnreadable) {
    return closedEval(
      "bridge_unavailable",
      "bridge_unavailable",
      closedFees,
      nextFor("abort", "bridge_unavailable", false, null),
    );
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

  if (amountStatus === "unknown") {
    const reason = "amount_unknown";
    return closedEval(reason, reason, unknownFeeFields(), nextFor("abort", reason, false, null));
  }

  if (amountStatus === "unverified" || knownAmount === null) {
    const reason = "amount_unverified";
    return closedEval(reason, reason, unknownFeeFields(), nextFor("abort", reason, false, null));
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

  return closedEval(
    "recommendation_unavailable",
    "recommendation_unavailable",
    closedFees,
    nextFor("abort", "recommendation_unavailable", false, null),
  );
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
  if (registry.ok === false) {
    return { registered: false, bridgeUnavailable: true };
  }
  if (!origin) return { registered: false, bridgeUnavailable: false };
  return {
    registered: isOriginRegistered(registry.active, origin, payTo, canonicalUrl ?? null),
    bridgeUnavailable: false,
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
    liveDeps?: Live402AmountUsdDeps;
  },
): Promise<SafePayPlanOutput & { protect: SafePayProtectBlock; next_action: SafePayNextAction }> {
  if (!safePayPlanProtectEnabled()) {
    throw new Error("safe_pay_plan_protect_disabled");
  }

  const registry = opts.registry ?? (await loadProtectRegistry());
  const origin = sellerOriginFromUrl(url, plan.canonical_url);
  const { registered, bridgeUnavailable } = registeredFromRegistry(registry, origin, plan.pay_to, plan.canonical_url);
  let amount: ProtectAmountResolution;
  if (bridgeUnavailable) {
    amount = directProtectPlanAmount(plan, opts.amount_usd);
  } else {
    try {
      amount = await resolveProtectPlanAmount(url, seller.method ?? undefined, plan, opts.amount_usd, opts.liveDeps);
    } catch {
      amount = { amountUsd: null, amountStatus: "unknown", liveFetchFailed: true };
    }
  }

  const evalOut = amount.liveFetchFailed
    ? liveFetchFailedEval()
    : evaluateProtectPlan({
        recommendation: plan.recommendation,
        registered,
        registryUnreadable: bridgeUnavailable,
        amountUsd: amount.amountUsd,
        amountStatus: amount.amountStatus,
        forceSingleOrder: opts.force_single_order,
        notInCatalog: plan.not_in_catalog,
        planUrl: url,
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