// ============================================================
// 配達フィード行への policy ヒント（F14）。sellers-feed と pay-policy の循環を避ける。
// ============================================================
import { toCaip2 } from "@/lib/observatory/chains";
import { hostOf } from "@/lib/observatory/l0-rule-change";
import { isDelivered } from "@/lib/observatory/delivery";

export type DeliveryPolicyAllowHint = {
  pay_to: string;
  network: string;
  max_amount_units: string;
  asset: string | null;
};

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** purchases 行（snake_case）を isDelivered に渡す。sellers-feed と試験で同じ判定を使う。 */
export function isDeliveredPurchaseRow(r: Record<string, unknown>): boolean {
  return isDelivered({
    status: String(r.status),
    httpStatusPaid: r.http_status_paid === null || r.http_status_paid === undefined ? null : Number(r.http_status_paid),
    payloadNonEmpty: r.payload_non_empty === null || r.payload_non_empty === undefined ? null : Boolean(r.payload_non_empty),
    // 2026-12-08.2: 202 の後に結果を取りに行って届いた行は配達（l1-window-purchases の request_meta.asyncDelivered）。
    asyncResultDelivered:
      typeof r.request_meta === "object" && r.request_meta !== null && (r.request_meta as Record<string, unknown>).asyncDelivered === true,
  });
}

export function hostFromListingUrl(resourceUrl: string): string {
  return hostOf(resourceUrl);
}

/** 配達購入行から (network, pay_to) ごとの上限 units。 */
export function policyAllowsFromDeliveredRows(
  pRows: Record<string, unknown>[],
  isDelivered: (r: Record<string, unknown>) => boolean,
  networkOf: (r: Record<string, unknown>) => string | null,
): DeliveryPolicyAllowHint[] {
  const byKey = new Map<string, { pay_to: string; network: string; max_amount_units: bigint; asset: string | null }>();
  for (const r of pRows) {
    if (!isDelivered(r)) continue;
    const payToRaw = str(r.pay_to);
    const networkRaw = networkOf(r);
    const amount = str(r.amount_units);
    if (!payToRaw || !networkRaw || !amount || !/^\d{1,30}$/.test(amount)) continue;
    const pay_to = /^0x/i.test(payToRaw) ? payToRaw.toLowerCase() : payToRaw;
    const network = toCaip2(networkRaw) ?? networkRaw;
    const asset = str(r.asset);
    const key = `${network}\u0000${pay_to}`;
    const units = BigInt(amount);
    const cur = byKey.get(key);
    if (!cur || units > cur.max_amount_units) {
      byKey.set(key, { pay_to, network, max_amount_units: units, asset });
    }
  }
  return [...byKey.values()].map((v) => ({
    pay_to: v.pay_to,
    network: v.network,
    max_amount_units: v.max_amount_units.toString(),
    asset: v.asset,
  }));
}