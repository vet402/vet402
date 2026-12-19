import type { Recommendation } from "@/lib/decision/rules";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { nextAfterSafePayPlan } from "@/lib/discovery/next-action";
import type { NextActionV1Out } from "@/lib/mcp/schemas";

export function safePayPlanNextFields(input: {
  recommendation: Recommendation | null;
  notInCatalog: boolean;
  url: string;
  protectSupported: boolean;
  amountUsd?: number | null;
}): { next_action?: NextActionV1Out } {
  if (!trustLayerStructuredNextActionEnabled()) return {};
  return {
    next_action: nextAfterSafePayPlan(input),
  };
}