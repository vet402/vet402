import type { Recommendation } from "@/lib/decision/rules";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import {
  amountUsdFromVerifiedAmount,
  nextAfterCheck,
  type NextActionKind,
} from "@/lib/discovery/next-action";
import type { NextActionV1Out } from "@/lib/mcp/schemas";
import type { SellerProtectRegistrationStatus } from "@/lib/protect/seller-registration";

const NEXT_STEP_BY_KIND: Record<NextActionKind, string> = {
  call_sdk_protect_pay: "Follow next_action for the payment instruction.",
  call_standard_x402: "Follow next_action for the payment instruction.",
  select_alternative: "Follow next_action to choose another seller.",
  call_mcp_tool: "Follow next_action for the next tool call.",
  abort: "Follow next_action. Do not pay this seller.",
};

export function checkSellerNextFields(input: {
  recommendation: Recommendation | null;
  notInCatalog: boolean;
  url: string;
  protectSupported: boolean;
  listingRegistrationStatus?: SellerProtectRegistrationStatus | null;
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
    listingRegistrationStatus: input.listingRegistrationStatus,
    amountUsd:
      input.amountUsd !== undefined
        ? input.amountUsd
        : amountUsdFromVerifiedAmount(input.verifiedAmount),
  });
  return {
    next_step: NEXT_STEP_BY_KIND[next_action.action_kind],
    next_action,
  };
}