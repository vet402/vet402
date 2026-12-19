import type { Recommendation } from "@/lib/decision/rules";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { amountUsdFromVerifiedAmount, nextAfterCheck } from "@/lib/discovery/next-action";
import type { NextActionV1Out } from "@/lib/mcp/schemas";

export function checkSellerNextFields(input: {
  recommendation: Recommendation | null;
  notInCatalog: boolean;
  url: string;
  protectSupported: boolean;
  legacyNext: string | null;
  verifiedAmount?: string | null;
  amountUsd?: number | null;
}): { next_action: string | NextActionV1Out | null; next_step?: string | null } {
  if (!trustLayerStructuredNextActionEnabled()) {
    return { next_action: input.legacyNext };
  }
  const next_action = nextAfterCheck({
    recommendation: input.recommendation,
    notInCatalog: input.notInCatalog,
    url: input.url,
    protectSupported: input.protectSupported,
    amountUsd:
      input.amountUsd !== undefined
        ? input.amountUsd
        : amountUsdFromVerifiedAmount(input.verifiedAmount),
  });
  return {
    next_step:
      next_action.action_kind === "call_sdk_protect_pay"
        ? "Follow next_action for the payment instruction."
        : input.legacyNext,
    next_action,
  };
}