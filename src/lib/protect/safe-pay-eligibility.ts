import { checkSellerBundle, safePayPlanOf, type McpDeps } from "@/lib/mcp/tools";
import { protectLiteSessionEconomicOk, safePayPlanProtectEnabled } from "@/lib/protect/config";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";
import { loadProtectRegistryForSellers } from "@/lib/protect/seller-origins";
import {
  evaluateProtectPlan,
  resolveProtectPlanAmount,
  inspectPlanAmountUsd,
  type Live402AmountUsdDeps,
  type ProtectAmountResolution,
  type ProtectPlanEval,
} from "@/lib/protect/safe-pay-plan-protect";
import {
  listingProtectRegistrationStatus,
  listingRegistrationMaterialForCheck,
  loadSellerProtectRegistration,
} from "@/lib/protect/seller-registration";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";

export type ProtectEligibilityInput = {
  url: string;
  method?: string;
  amount_usd?: number | null;
  force_single_order?: boolean;
  protect_mode?: "require" | "optional";
};

function directAmountResolution(
  plan: Parameters<typeof inspectPlanAmountUsd>[0],
  callerAmountUsd: number | null | undefined,
): ProtectAmountResolution {
  const direct = inspectPlanAmountUsd(plan, callerAmountUsd);
  if (direct.status === "known") return { amountUsd: direct.amountUsd, amountStatus: "known" };
  if (direct.status === "invalid") return { amountUsd: null, amountStatus: "invalid" };
  return { amountUsd: null, amountStatus: "unknown" };
}

function recommendationNeedsLaterStages(
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null,
  notInCatalog: boolean,
): boolean {
  if (recommendation === "BLOCK") return false;
  if (notInCatalog) return false;
  if (recommendation === null) return false;
  if (recommendation !== "ALLOW" && recommendation !== "WARN") return false;
  return true;
}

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

  const sellerRegistration = await loadSellerProtectRegistration(
    () => (deps.loadProtectRegistryForSellers ?? loadProtectRegistryForSellers)(),
  );
  const checkInput = { url: input.url, method: input.method };
  const planDeps = { ...deps, sellerProtectRegistrationForRequest: sellerRegistration, apiKeyId: undefined as undefined };
  const neutral = await checkSellerBundle(planDeps, checkInput);
  const catalogPayTo = neutral.catalogPayTo;
  const { applyManualListToCheckSellerOutput } = await import("@/lib/api/check-seller-manual-list");
  const seller = await applyManualListToCheckSellerOutput(
    planDeps,
    checkInput,
    neutral.seller,
    neutral.listWallets,
    undefined,
    checkSellerBundle,
    {
      siblingWallets: neutral.siblingWallets,
      alternativeListWallets: neutral.alternativeListWallets,
    },
  );
  const base = safePayPlanOf(input.url, seller);
  const require = input.protect_mode === "require";
  const directAmount = directAmountResolution(base, input.amount_usd);
  const evalBase = {
    recommendation: base.recommendation,
    amountUsd: directAmount.amountUsd,
    amountStatus: directAmount.amountStatus,
    forceSingleOrder: input.force_single_order,
    sessionEconomicOk: protectLiteSessionEconomicOk(),
    notInCatalog: base.not_in_catalog,
    planUrl: input.url,
  };

  let evalOut: ProtectPlanEval;
  if (!recommendationNeedsLaterStages(base.recommendation, base.not_in_catalog) || directAmount.amountStatus === "invalid") {
    evalOut = evaluateProtectPlan({
      ...evalBase,
      registered: false,
    });
  } else {
    const material = listingRegistrationMaterialForCheck({
      inputUrl: input.url,
      canonicalUrl: base.canonical_url,
      verifiedTermsPayTo: seller.verified_terms?.pay_to,
      catalogPayTo,
    });
    const listingStatus = listingProtectRegistrationStatus(sellerRegistration, material);
    const bridgeUnavailable = listingStatus === "unavailable";
    const registered = listingStatus === "registered";
    if (bridgeUnavailable) {
      evalOut = evaluateProtectPlan({
        ...evalBase,
        registered: false,
        registryUnavailableContinue: trustLayerStructuredNextActionEnabled(),
        registryUnreadable: !trustLayerStructuredNextActionEnabled(),
      });
    } else if (!registered) {
      evalOut = evaluateProtectPlan({
        ...evalBase,
        registered: false,
      });
    } else {
      let amount: ProtectAmountResolution;
      try {
        amount = await resolveProtectPlanAmount(input.url, input.method, base, input.amount_usd, liveDeps);
      } catch {
        amount = { amountUsd: null, amountStatus: "unknown", liveFetchFailed: true };
      }
      evalOut = evaluateProtectPlan({
        ...evalBase,
        registered: true,
        liveQuoteUnavailable: amount.liveFetchFailed === true,
        amountUsd: amount.liveFetchFailed ? directAmount.amountUsd : amount.amountUsd,
        amountStatus: amount.liveFetchFailed ? directAmount.amountStatus : amount.amountStatus,
      });
    }
  }

  if (require) {
    if (!evalOut.protect.available) {
      const reason = evalOut.unavailableReason ?? evalOut.protect.reason_code;
      return {
        enabled: true,
        status: 503,
        unavailable: protectUnavailableBody(reason as Parameters<typeof protectUnavailableBody>[0]),
      };
    }
  }

  return { enabled: true, status: 200, eval: evalOut, plan_url: input.url };
}