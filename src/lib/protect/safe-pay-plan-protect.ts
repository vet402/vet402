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
    | "above_lite_max";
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
    session_budget_max_usd?: "5.000000";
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

/** Spec 3.3(a)②: live 402 accepts[].amount / maxAmountRequired when verified price is absent. */
export async function live402AmountUsdForPlan(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "pay_to" | "network">,
  deps?: Live402AmountUsdDeps,
): Promise<number | null> {
  const live = await diagnoseLive({
    url,
    method: method?.toUpperCase() === "POST" ? "POST" : "GET",
    ...deps,
  });
  if (!live.ok || live.body.http_status !== 402) return null;
  const payTo = plan.pay_to?.toLowerCase();
  const planNet = plan.network ? canonicalNetwork(plan.network) : null;
  for (const row of live.payableAccepts) {
    const pin = pinnedAssetFor(canonicalNetwork(row.network), row.asset);
    if (!pin || pin.kind !== "usdc") continue;
    const ledger = usdAtomic(row.amount, pin.decimals);
    if (!ledger) continue;
    const usd = usdNumberFromAtomicLedger(ledger);
    if (usd === null) continue;
    const net = canonicalNetwork(row.network);
    const rowPayTo = row.payTo?.toLowerCase();
    if (planNet && net === planNet && payTo && rowPayTo === payTo) return usd;
  }
  return null;
}

export async function resolveProtectPlanAmountUsd(
  url: string,
  method: string | undefined,
  plan: Pick<SafePayPlanOutput, "suggested_max_usd" | "pay_to" | "network">,
  callerAmountUsd?: number | null,
): Promise<number | null> {
  const direct = resolvePlanAmountUsd(plan, callerAmountUsd);
  if (direct !== null) return direct;
  return live402AmountUsdForPlan(url, method, plan);
}

function feeFieldsForAmount(amountUsd: number, mode: "single-order" | "session-batch"): Pick<
  SafePayProtectBlock,
  "fee_estimate_basis" | "fee_base_units" | "fee_estimate_usd"
> {
  if (mode === "session-batch" && amountUsd < SINGLE_ORDER_MIN_USD) {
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
  forceSingleOrder?: boolean;
  sessionEconomicOk?: boolean;
  /** Plan URL for next_action MCP args (amount verification). */
  planUrl?: string;
  /** When true, steer is abort-only (not in §3.3(b) six-state matrix). */
  notInCatalog?: boolean;
};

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
  session_budget_max_usd?: "5.000000";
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
          ...(opts?.session_budget_max_usd ? { session_budget_max_usd: opts.session_budget_max_usd } : {}),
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

const FIND_PROTECT_REGISTERED_ARGS = { protect_supported: true } as const;

/** Six-state matrix (spec P1-3 §3.3(b)). Pure; used by MCP and REST eligibility. */
export function evaluateProtectPlan(input: ProtectPlanEvalInput): ProtectPlanEval {
  const sessionOk = input.sessionEconomicOk ?? protectLiteSessionEconomicOk();

  if (input.recommendation === "BLOCK") {
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "score_blocked",
        protect_error_code: "E_SCORE_BLOCK",
        ...unknownFeeFields(),
      }),
      next_action: nextFor("abort", "score_blocked", false, null),
      unavailableReason: "score_blocked",
    };
  }

  if (input.notInCatalog) {
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "warn_unprotected",
        protect_error_code: null,
        ...unknownFeeFields(),
      }),
      next_action: nextFor("abort", "not_in_catalog", false, null),
      unavailableReason: "not_in_catalog",
    };
  }

  if (input.recommendation === null) {
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "warn_unprotected",
        protect_error_code: null,
        ...unknownFeeFields(),
      }),
      next_action: nextFor("abort", "recommendation_unavailable", false, null),
      unavailableReason: "recommendation_unavailable",
    };
  }

  if (input.amountUsd === null) {
    if (input.recommendation === "WARN" && !input.registered) {
      return {
        protect: baseProtectFields({
          available: false,
          mode: null,
          reason_code: "warn_unprotected",
          protect_error_code: null,
          ...unknownFeeFields(),
        }),
        next_action: nextFor("select_alternative", "warn_unprotected", false, null, {
          mcp_tool: "find_x402_sellers",
          mcp_args: { ...FIND_PROTECT_REGISTERED_ARGS },
        }),
        unavailableReason: "warn_unprotected",
      };
    }
    if (input.recommendation === "ALLOW" && !input.registered) {
      return {
        protect: baseProtectFields({
          available: false,
          mode: null,
          reason_code: "seller_not_registered",
          protect_error_code: null,
          ...unknownFeeFields(),
        }),
        next_action: nextFor("call_standard_x402", "seller_not_registered", false, null, {
          mcp_tool: "find_x402_sellers",
          mcp_args: { ...FIND_PROTECT_REGISTERED_ARGS },
        }),
        unavailableReason: "seller_not_registered",
      };
    }
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "session_uneconomic",
        protect_error_code: null,
        ...unknownFeeFields(),
      }),
      next_action: nextFor("call_mcp_tool", "amount_unverified", false, null, {
        mcp_tool: "check_x402_seller",
        mcp_args: input.planUrl ? { url: input.planUrl } : null,
      }),
      unavailableReason: "amount_unverified",
    };
  }

  const feesUnknown = false;

  if (input.amountUsd > LITE_PER_ORDER_MAX_USD) {
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "above_lite_max",
        protect_error_code: null,
        ...feeFieldsForAmount(input.amountUsd, "single-order"),
      }),
      next_action: nextFor("call_standard_x402", "above_lite_max", false, null),
      unavailableReason: "above_lite_max",
    };
  }

  if (input.forceSingleOrder && input.amountUsd < SINGLE_ORDER_MIN_USD) {
    const batchEligible = sessionOk && input.recommendation === "ALLOW" && input.registered;
    const protectFields = baseProtectFields({
      available: false,
      mode: null,
      reason_code: "below_single_min",
      protect_error_code: "E_BELOW_SINGLE_MIN",
      ...feeFieldsForAmount(input.amountUsd, "single-order"),
    });
    if (batchEligible) {
      return {
        protect: protectFields,
        next_action: nextFor("call_sdk_protect_pay", "below_single_min", true, "session-batch"),
        unavailableReason: "below_single_min",
      };
    }
    return {
      protect: protectFields,
      next_action: nextFor("call_standard_x402", "below_single_min", false, null),
      unavailableReason: "below_single_min",
    };
  }

  if (!sessionOk) {
    const feePart = feesUnknown ? unknownFeeFields() : feeFieldsForAmount(input.amountUsd!, "session-batch");
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "session_uneconomic",
        protect_error_code: "E_SESSION_UNECONOMIC",
        ...feePart,
      }),
      next_action: nextFor("call_standard_x402", "session_uneconomic", false, null),
      unavailableReason: "session_uneconomic",
    };
  }

  const mode: "session-batch" | "single-order" =
    input.amountUsd < SINGLE_ORDER_MIN_USD ? "session-batch" : "single-order";

  const feePart = feeFieldsForAmount(input.amountUsd, mode === "session-batch" ? "session-batch" : "single-order");

  if (input.recommendation === "ALLOW" && !input.registered) {
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "seller_not_registered",
        protect_error_code: null,
        ...feePart,
      }),
      next_action: nextFor("call_standard_x402", "seller_not_registered", false, null, {
        mcp_tool: "find_x402_sellers",
        mcp_args: { ...FIND_PROTECT_REGISTERED_ARGS },
      }),
      unavailableReason: "seller_not_registered",
    };
  }

  if (input.recommendation === "WARN" && !input.registered) {
    return {
      protect: baseProtectFields({
        available: false,
        mode: null,
        reason_code: "warn_unprotected",
        protect_error_code: null,
        ...feePart,
      }),
      next_action: nextFor("select_alternative", "warn_unprotected", false, null, {
        mcp_tool: "find_x402_sellers",
        mcp_args: { ...FIND_PROTECT_REGISTERED_ARGS },
      }),
      unavailableReason: "warn_unprotected",
    };
  }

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
      next_action: nextFor("call_sdk_protect_pay", "warn_use_escrow", true, mode, {
        session_budget_max_usd: SESSION_BUDGET_MAX,
      }),
      unavailableReason: null,
    };
  }

  return {
    protect: baseProtectFields({
      available: false,
      mode: null,
      reason_code: "seller_not_registered",
      protect_error_code: null,
      ...unknownFeeFields(),
    }),
    next_action: nextFor("call_standard_x402", "seller_not_registered", false, null),
    unavailableReason: "seller_not_registered",
  };
}

/** Registry unreadable or unconfigured: do not treat as seller_not_registered (spec P1-3 §3.3). */
export function evaluateProtectBridgeUnavailable(): ProtectPlanEval {
  return {
    protect: baseProtectFields({
      available: false,
      mode: null,
      reason_code: "seller_not_registered",
      protect_error_code: null,
      ...unknownFeeFields(),
    }),
    next_action: nextFor("abort", "bridge_unavailable", false, null),
    unavailableReason: "bridge_unavailable",
  };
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
  opts: { amount_usd?: number | null; force_single_order?: boolean; registry?: RegistryLoadResult },
): Promise<SafePayPlanOutput & { protect: SafePayProtectBlock; next_action: SafePayNextAction }> {
  if (!safePayPlanProtectEnabled()) {
    throw new Error("safe_pay_plan_protect_disabled");
  }

  const registry = opts.registry ?? (await loadProtectRegistry());
  const origin = sellerOriginFromUrl(url, plan.canonical_url);
  const { registered, bridgeUnavailable } = registeredFromRegistry(registry, origin, plan.pay_to, plan.canonical_url);
  if (bridgeUnavailable) {
    const evalOut = evaluateProtectBridgeUnavailable();
    return { ...plan, protect: evalOut.protect, next_action: evalOut.next_action };
  }
  const amountUsd = await resolveProtectPlanAmountUsd(url, seller.method ?? undefined, plan, opts.amount_usd);

  const evalOut = evaluateProtectPlan({
    recommendation: plan.recommendation,
    registered,
    amountUsd,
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