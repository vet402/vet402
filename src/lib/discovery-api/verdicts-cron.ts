import type { Db as FeedDb } from "@/lib/delivery/sellers-feed";
import { getDeliveryFeedSnapshotCached } from "@/lib/delivery/sellers-feed-cache";
import {
  checkFindRows,
  readChecks,
  FIND_CHECK_UNREADABLE,
  FindCheckUnreadableError,
  type FindRowsChecker,
} from "@/lib/find/find-checks";
import { buildDiscoveryResourcesColumnEntries, DISCOVERY_RESOURCES_CHECK_BATCH_SIZE, type DiscoveryResourcesInput } from "./resources";
import { getDiscoveryVerdictsStore, type DiscoveryVerdictsStore, type DiscoveryVerdictsValue, DISCOVERY_VERDICTS_VERSION } from "./verdicts-store";
import type { DiscoveryColumnEntry } from "./resources-column-cache";

export const DISCOVERY_VERDICTS_CRON_BUDGET_MS = 270_000;

export type DiscoveryVerdictsCronInput = {
  db: FeedDb;
  store?: DiscoveryVerdictsStore;
  checkRows?: FindRowsChecker;
  startedAtMs?: number;
  budgetMs?: number;
  nowMs?: () => number;
} & Pick<DiscoveryResourcesInput, "loadSnapshot" | "readCatalog" | "readFindStats" | "readLastDeliveredL2">;

export type DiscoveryVerdictsCronResult =
  | { ok: true; endpoints: number; as_of: string }
  | { ok: false; error: string; reason?: string };

async function checkColumnVerdicts(
  entries: readonly DiscoveryColumnEntry[],
  checker: FindRowsChecker,
  deadlineMs: number,
  now: () => number,
): Promise<Record<string, DiscoveryVerdictsValue["verdicts"][string]> | null> {
  const verdicts: Record<string, DiscoveryVerdictsValue["verdicts"][string]> = {};
  for (let i = 0; i < entries.length; i += DISCOVERY_RESOURCES_CHECK_BATCH_SIZE) {
    if (now() > deadlineMs) return null;
    const batch = entries.slice(i, i + DISCOVERY_RESOURCES_CHECK_BATCH_SIZE);
    const read = () =>
      readChecks(() =>
        checker(
          batch.map((r) => ({
            observatoryId: r.endpointId,
            url: r.url,
            method: r.method,
            network: r.network,
          })),
          null,
        ).then((m) => {
          const slice = new Map<string, { recommendation: "ALLOW" | "WARN" | "BLOCK" | null }>();
          for (const [id, c] of m) slice.set(id, { recommendation: c.recommendation });
          return slice;
        }),
      );
    // 1 束の一時の失敗で 1 時間分を捨てない。読み直しは 1 度だけ。
    let mapped: Awaited<ReturnType<typeof read>>;
    try {
      mapped = await read().catch((e) => {
        if (e instanceof FindCheckUnreadableError) return read();
        throw e;
      });
    } catch (e) {
      if (e instanceof FindCheckUnreadableError) return null;
      throw e;
    }
    for (const row of batch) {
      const rec = mapped.get(row.endpointId)?.recommendation ?? null;
      verdicts[row.endpointId] = rec === null ? "NONE" : rec;
    }
    if (now() > deadlineMs) return null;
  }
  return verdicts;
}

export async function runDiscoveryVerdictsCron(input: DiscoveryVerdictsCronInput): Promise<DiscoveryVerdictsCronResult> {
  const now = input.nowMs ?? Date.now;
  const startedAtMs = input.startedAtMs ?? now();
  const deadlineMs = startedAtMs + (input.budgetMs ?? DISCOVERY_VERDICTS_CRON_BUDGET_MS);
  const store = input.store ?? getDiscoveryVerdictsStore();
  const checker = input.checkRows ?? checkFindRows;

  let entries: DiscoveryColumnEntry[];
  try {
    const snapshot = input.loadSnapshot ? await input.loadSnapshot() : await getDeliveryFeedSnapshotCached(input.db);
    const column = await buildDiscoveryResourcesColumnEntries(
      {
        db: input.db,
        loadSnapshot: async () => snapshot,
        readCatalog: input.readCatalog,
        readFindStats: input.readFindStats,
        readLastDeliveredL2: input.readLastDeliveredL2,
      },
      snapshot,
    );
    entries = [...column.entries];
  } catch (e) {
    if (e instanceof FindCheckUnreadableError) {
      return { ok: false, error: "check_unreadable", reason: FIND_CHECK_UNREADABLE.reason };
    }
    throw e;
  }

  const verdicts = await checkColumnVerdicts(entries, checker, deadlineMs, now);
  if (!verdicts || now() > deadlineMs) {
    return { ok: false, error: "incomplete_or_timeout" };
  }

  const value: DiscoveryVerdictsValue = {
    v: DISCOVERY_VERDICTS_VERSION,
    as_of: new Date(now()).toISOString(),
    verdicts,
  };
  // 同じ 1 時間の 2 度目は、先に書いた値が残る。返すのは残っている値の時刻。
  const kept = await store.write(value);
  return { ok: true, endpoints: Object.keys(kept.verdicts).length, as_of: kept.as_of };
}
