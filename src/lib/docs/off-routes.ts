// ============================================================
// 既定で止まっている口の表（2026-12-28・F07）。各 route が読むのと同じ旗の関数を、道の名前に結ぶ。
// 旗が下りている口は、配る openapi・/docs/api.md・did_you_mean に載せない。旗を上げて出し直すと戻る。
// 正典の docs/openapi.yaml には同じ口に x-vet402-status: "off" と [Off on vet402.com] を付ける（1対1は tests が見る）。
// 入口: OFF_BY_DEFAULT_ROUTES、routeIsOff。
// ============================================================
import { mandateVerifyEnabled } from "@/lib/mandate/config";
import { parentOrderRefEnabled } from "@/lib/parent-order-ref/config";
import { priceReferenceBulkEnabled, priceReferenceEnabled } from "@/lib/price-reference/config";
import {
  agentTrustProfileEnabled,
  protectAgreedTermsEnabled,
  protectDeclarationV2Enabled,
  safePayPlanProtectEnabled,
} from "@/lib/protect/config";
import { sellerAttestationApiEnabled } from "@/lib/seller-attestation/config";

export const OFF_BY_DEFAULT_ROUTES: Readonly<Record<string, () => boolean>> = {
  "/api/v1/safe-pay/protect-eligibility": safePayPlanProtectEnabled,
  "/api/v1/price-reference": priceReferenceEnabled,
  "/api/v1/price-reference/bulk": () => priceReferenceEnabled() && priceReferenceBulkEnabled(),
  "/api/v1/mandate/verify": mandateVerifyEnabled,
  "/api/v1/parent-order-ref/verify": parentOrderRefEnabled,
  "/api/v1/agent-trust": agentTrustProfileEnabled,
  "/api/v1/verify-agreed-terms": protectAgreedTermsEnabled,
  "/api/v1/seller-attestation": sellerAttestationApiEnabled,
  "/api/v1/protect-bridge/declarations": protectDeclarationV2Enabled,
  "/api/v1/protect-bridge/declaration-evaluate": protectDeclarationV2Enabled,
  "/api/v1/protect-bridge/agreed-terms-evaluate": protectAgreedTermsEnabled,
};

export function routeIsOff(path: string): boolean {
  const on = Object.hasOwn(OFF_BY_DEFAULT_ROUTES, path) ? OFF_BY_DEFAULT_ROUTES[path] : undefined;
  return on !== undefined && !on();
}
