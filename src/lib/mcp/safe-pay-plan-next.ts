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

/** When next_action is protect_pay, keep one payment instruction on the plan body. */
export function funnelOnlySafePayPlanBody(
  base: SafePayPlanOutput,
  nextFields: { next_action?: NextActionV1Out },
): SafePayPlanOutput & { next_action?: NextActionV1Out; sdk_call?: string | null } {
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
  if (trustLayerStructuredNextActionEnabled() && next) {
    const shaped = {
      ...base,
      pay_original: false,
      sdk_call: null,
      steps: [
        "vet402 did not add a standard x402 pay instruction for this response.",
        "Follow next_action for reason_code and any recovery step.",
      ],
      ...nextFields,
    };
    return shaped as unknown as SafePayPlanOutput & { next_action?: NextActionV1Out };
  }
  return { ...base, ...nextFields };
}
