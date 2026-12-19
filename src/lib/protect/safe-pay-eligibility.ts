import { checkSeller, safePayPlanOf, type McpDeps } from "@/lib/mcp/tools";
import { protectLiteSessionEconomicOk, safePayPlanProtectEnabled } from "@/lib/protect/config";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";
import { loadProtectRegistry } from "@/lib/protect/registry-snapshot";
import {
  evaluateProtectPlan,
  registeredFromRegistry,
  resolveProtectPlanAmount,
  resolvePlanAmountUsd,
  sellerOriginFromUrl,
  type Live402AmountUsdDeps,
  type ProtectAmountResolution,
  type ProtectPlanEval,
} from "@/lib/protect/safe-pay-plan-protect";

export type ProtectEligibilityInput = {
  url: string;
  method?: string;
  amount_usd?: number | null;
  force_single_order?: boolean;
  protect_mode?: "require" | "optional";
};

export async function runSafePayProtectEligibility(
  deps: McpDeps,
  input: ProtectEligibilityInput,
  liveDeps?: Live402AmountUsdDeps,
): Promise<
  | { enabled: false }
  | { enabled: true; status: 200; eval: ProtectPlanEval; plan_url: string }
  | { enabled: true; status: 503; unavailable: ReturnType<typeof protectUnavailableBody> }
> {
  if (!safePayPlanProtectEnabled()) return { enabled: false };

  const seller = await checkSeller(deps, { url: input.url, method: input.method });
  const base = safePayPlanOf(input.url, seller);
  const registry = await loadProtectRegistry();
  const origin = sellerOriginFromUrl(input.url, base.canonical_url);
  const { registered, bridgeUnavailable } = registeredFromRegistry(registry, origin, base.pay_to, base.canonical_url);
  const require = input.protect_mode === "require";
  let amount: ProtectAmountResolution;
  if (bridgeUnavailable) {
    const direct = resolvePlanAmountUsd(base, input.amount_usd);
    amount =
      direct !== null
        ? { amountUsd: direct, amountStatus: "known" }
        : { amountUsd: null, amountStatus: "unknown" };
  } else {
    try {
      amount = await resolveProtectPlanAmount(input.url, input.method, base, input.amount_usd, liveDeps);
    } catch {
      amount = { amountUsd: null, amountStatus: "unknown", liveFetchFailed: true };
    }
  }
  const evalOut = amount.liveFetchFailed
    ? evaluateProtectPlan({
        recommendation: "ALLOW",
        registered: false,
        registryUnreadable: true,
        amountUsd: null,
        amountStatus: "unknown",
        planUrl: input.url,
      })
    : evaluateProtectPlan({
        recommendation: base.recommendation,
        registered,
        registryUnreadable: bridgeUnavailable,
        amountUsd: amount.amountUsd,
        amountStatus: amount.amountStatus,
        forceSingleOrder: input.force_single_order,
        sessionEconomicOk: protectLiteSessionEconomicOk(),
        notInCatalog: base.not_in_catalog,
        planUrl: input.url,
      });

  if (require) {
    if (!evalOut.protect.available) {
      const reason = evalOut.unavailableReason ?? evalOut.protect.reason_code;
      if (bridgeUnavailable && evalOut.unavailableReason === "bridge_unavailable") {
        return { enabled: true, status: 503, unavailable: protectUnavailableBody("bridge_unavailable") };
      }
      return {
        enabled: true,
        status: 503,
        unavailable: protectUnavailableBody(reason as Parameters<typeof protectUnavailableBody>[0]),
      };
    }
  }

  return { enabled: true, status: 200, eval: evalOut, plan_url: input.url };
}