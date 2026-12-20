import { protectPayFunnelEnabled } from "@/lib/discovery/config";
import { safePayPlanProtectEnabled } from "@/lib/protect/config";

/**
 * Effective P1-4 funnel. The funnel flag takes effect only when P1-3 is also on.
 * Funnel-only-on matches funnel-off on every path.
 */
export function trustLayerStructuredNextActionEnabled(): boolean {
  return protectPayFunnelEnabled() && safePayPlanProtectEnabled();
}