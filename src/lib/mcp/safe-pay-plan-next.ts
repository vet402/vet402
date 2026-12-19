import type { Recommendation } from "@/lib/decision/rules";
import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import { nextAfterSafePayPlan } from "@/lib/discovery/next-action";
import type { NextActionV1Out, SafePayPlanOutput } from "@/lib/mcp/schemas";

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

/** Funnel-only safe_pay_plan keeps one payment instruction, matching P1-3 next_action. */
export function funnelOnlySafePayPlanBody(
  base: SafePayPlanOutput,
  nextFields: { next_action?: NextActionV1Out },
): SafePayPlanOutput & { next_action?: NextActionV1Out } {
  const next = nextFields.next_action;
  if (next?.action_kind === "call_sdk_protect_pay") {
    return {
      ...base,
      pay_original: false,
      sdk_call: "protect_pay",
      steps: [
        "vet402 recommends protect_pay for this registered seller.",
        "Follow next_action for the payment instruction.",
      ],
      ...nextFields,
    };
  }
  return { ...base, ...nextFields };
}
