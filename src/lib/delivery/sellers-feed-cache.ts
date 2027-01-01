// ============================================================
// 配達フィードのプロセス内キャッシュ（2026-10-28 点検 H3）。300 秒・同時読み込み 1 本。
// export 枠は DB を読む側だけが取る（H2）。
// ============================================================
import type { getDb } from "@/lib/db/client";
import { acquireExportSlot } from "@/lib/api/export-guard";
import { readDeliverySellersFeed90Snapshot, type DeliveryFeed90Snapshot } from "./sellers-feed-90d";
import { readDeliverySellersFeedSnapshot, type DeliveryFeedSnapshot } from "./sellers-feed";

export const DELIVERY_FEED_CACHE_MS = 300_000;
/** 発見の口が、埋まっている export の枠を待つ上限と間隔。CSV 1 本は数秒で終わる。 */
export const DELIVERY_FEED_WAIT_MS = 8_000;
const DELIVERY_FEED_RETRY_MS = 400;

export class DeliveryFeedExportBusy extends Error {
  readonly unavailable: boolean;
  constructor(unavailable: boolean) {
    super(unavailable ? "temporarily_unavailable" : "export_busy");
    this.unavailable = unavailable;
  }
}

type Db = NonNullable<ReturnType<typeof getDb>>;

let cached: { at: number; data: DeliveryFeedSnapshot } | null = null;
let inflight: Promise<DeliveryFeedSnapshot> | null = null;
let cached90: { at: number; data: DeliveryFeed90Snapshot } | null = null;
let inflight90: Promise<DeliveryFeed90Snapshot> | null = null;
let dbReadCount = 0;
let dbReadCount90 = 0;
let exportSlotAcquireCount = 0;

export function deliveryFeedDbReadCount(): number {
  return dbReadCount;
}

export function deliveryFeed90DbReadCount(): number {
  return dbReadCount90;
}

export function deliveryFeedExportSlotAcquireCount(): number {
  return exportSlotAcquireCount;
}

export function resetDeliveryFeedCacheForTest(): void {
  cached = null;
  inflight = null;
  cached90 = null;
  inflight90 = null;
  dbReadCount = 0;
  dbReadCount90 = 0;
  exportSlotAcquireCount = 0;
}

/** テスト: 期限切れキャッシュを載せる。 */
export function seedDeliveryFeedCacheForTest(data: DeliveryFeedSnapshot, cachedAgeMs: number): void {
  cached = { at: Date.now() - cachedAgeMs, data };
  inflight = null;
}

async function loadSnapshot(db: Db): Promise<DeliveryFeedSnapshot> {
  const slot = await acquireExportSlot();
  exportSlotAcquireCount++;
  if (!slot.ok) throw new DeliveryFeedExportBusy(slot.unavailable);
  try {
    dbReadCount++;
    return await readDeliverySellersFeedSnapshot(db);
  } finally {
    await slot.release();
  }
}

export async function getDeliveryFeedSnapshotCached(db: Db): Promise<DeliveryFeedSnapshot> {
  const now = Date.now();
  if (cached && now - cached.at < DELIVERY_FEED_CACHE_MS) return cached.data;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const data = await loadSnapshot(db);
      cached = { at: Date.now(), data };
      return data;
    } catch (error) {
      if (error instanceof DeliveryFeedExportBusy && cached) return cached.data;
      throw error;
    }
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * 控えの無いサーバーで枠が埋まっている時、すぐ断らずに少し待つ（エージェントが最初に当たる口のため）。
 * 枠は 1 本のまま。DB が読めない時と、待っても空かない時は今までどおり断る。
 */
async function loadSnapshot90(db: Db): Promise<DeliveryFeed90Snapshot> {
  const slot = await acquireExportSlot();
  exportSlotAcquireCount++;
  if (!slot.ok) throw new DeliveryFeedExportBusy(slot.unavailable);
  try {
    dbReadCount90++;
    return await readDeliverySellersFeed90Snapshot(db);
  } finally {
    await slot.release();
  }
}

export async function getDeliveryFeed90SnapshotCached(db: Db): Promise<DeliveryFeed90Snapshot> {
  const now = Date.now();
  if (cached90 && now - cached90.at < DELIVERY_FEED_CACHE_MS) return cached90.data;
  if (inflight90) return inflight90;
  inflight90 = (async () => {
    try {
      const data = await loadSnapshot90(db);
      cached90 = { at: Date.now(), data };
      return data;
    } catch (error) {
      if (error instanceof DeliveryFeedExportBusy && cached90) return cached90.data;
      throw error;
    }
  })().finally(() => {
    inflight90 = null;
  });
  return inflight90;
}

export async function getDeliveryFeedSnapshotWaiting(db: Db, waitMs = DELIVERY_FEED_WAIT_MS): Promise<DeliveryFeedSnapshot> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await getDeliveryFeedSnapshotCached(db);
    } catch (error) {
      if (!(error instanceof DeliveryFeedExportBusy) || error.unavailable || Date.now() + DELIVERY_FEED_RETRY_MS > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, DELIVERY_FEED_RETRY_MS));
    }
  }
}
