import { protectPayFunnelEnabled } from "@/lib/discovery/config";

/** When false (default), check_x402_seller and safe_pay_plan match origin/main JSON (string next_action, no funnel object). */
export function trustLayerStructuredNextActionEnabled(): boolean {
  return protectPayFunnelEnabled();
}