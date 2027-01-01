// ============================================================
// 配達フィードの route 用キャッシュ（2026-10-28 点検 H3）。
// ============================================================
import { getDb } from "@/lib/db/client";
import { buildPayPolicyIntent, buildPayPolicyYamlModel, serializePayPermissionsYaml } from "./pay-policy";
import { buildDeliveryFeed90Payload, type DeliveryFeed90Payload } from "./sellers-feed-90d";
import { buildDeliveryFeedPayload, type DeliveryFeedPayload } from "./sellers-feed";
import { getDeliveryFeed90SnapshotCached, getDeliveryFeedSnapshotCached } from "./sellers-feed-cache";
import type { PayPolicyQuery } from "./pay-policy-query";
import type { DeliverySellersQuery } from "./sellers-feed-query";

function db() {
  const d = getDb();
  if (!d) throw new Error("database not configured");
  return d;
}

let feedCachedForTest: ((query: DeliverySellersQuery) => Promise<DeliveryFeedPayload | DeliveryFeed90Payload>) | null = null;

/** route テスト用: DB 読みを差し替える。 */
export function setDeliveryFeedCachedForTest(loader: typeof feedCachedForTest): void {
  feedCachedForTest = loader;
}

export function getDeliverySellersFeedCached(query: DeliverySellersQuery): Promise<DeliveryFeedPayload | DeliveryFeed90Payload> {
  if (feedCachedForTest) return feedCachedForTest(query);
  if ((query.windowDays ?? 30) === 90) {
    return getDeliveryFeed90SnapshotCached(db()).then((snapshot) => buildDeliveryFeed90Payload(snapshot, query));
  }
  return getDeliveryFeedSnapshotCached(db()).then((snapshot) => buildDeliveryFeedPayload(snapshot, query));
}

let policyCachedForTest:
  | ((query: PayPolicyQuery) => Promise<{ yaml: string; intent: ReturnType<typeof buildPayPolicyIntent>; as_of: string }>)
  | null = null;

export function setPayPolicyCachedForTest(loader: typeof policyCachedForTest): void {
  policyCachedForTest = loader;
}

export function getPayPolicyCached(
  query: PayPolicyQuery,
): Promise<{ yaml: string; intent: ReturnType<typeof buildPayPolicyIntent>; as_of: string }> {
  if (policyCachedForTest) return policyCachedForTest(query);
  return getDeliveryFeedSnapshotCached(db()).then((snapshot) => {
    const model = buildPayPolicyYamlModel(snapshot, query);
    return {
      yaml: serializePayPermissionsYaml(model),
      intent: buildPayPolicyIntent(snapshot, query),
      as_of: snapshot.as_of,
    };
  });
}
