import { unstable_cache, revalidateTag } from "next/cache";

export const DISCOVERY_VERDICTS_VERSION = 1 as const;
export const DISCOVERY_VERDICTS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const DISCOVERY_VERDICTS_CACHE_TAG = "discovery:verdicts";

export type DiscoveryVerdictCode = "ALLOW" | "WARN" | "BLOCK" | "NONE";

export type DiscoveryVerdictsValue = {
  v: typeof DISCOVERY_VERDICTS_VERSION;
  as_of: string;
  verdicts: Record<string, DiscoveryVerdictCode>;
};

export type DiscoveryVerdictsStore = {
  read(): Promise<DiscoveryVerdictsValue | null>;
  write(v: DiscoveryVerdictsValue): Promise<void>;
};

const VERDICT_CODES = new Set<DiscoveryVerdictCode>(["ALLOW", "WARN", "BLOCK", "NONE"]);

export function parseDiscoveryVerdictsValue(raw: unknown): DiscoveryVerdictsValue | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as DiscoveryVerdictsValue;
  if (o.v !== DISCOVERY_VERDICTS_VERSION) return null;
  if (typeof o.as_of !== "string" || Number.isNaN(Date.parse(o.as_of))) return null;
  if (typeof o.verdicts !== "object" || o.verdicts === null || Array.isArray(o.verdicts)) return null;
  for (const [id, code] of Object.entries(o.verdicts)) {
    if (typeof id !== "string" || id.length === 0) return null;
    if (!VERDICT_CODES.has(code as DiscoveryVerdictCode)) return null;
  }
  return o;
}

export function isFreshDiscoveryVerdicts(value: DiscoveryVerdictsValue, nowMs: number = Date.now()): boolean {
  return nowMs - Date.parse(value.as_of) <= DISCOVERY_VERDICTS_MAX_AGE_MS;
}

let seedForDataCache: DiscoveryVerdictsValue | null = null;

async function readDiscoveryVerdictsSlot(): Promise<DiscoveryVerdictsValue | null> {
  return seedForDataCache;
}

const readDiscoveryVerdictsDataCache = unstable_cache(readDiscoveryVerdictsSlot, ["discovery:verdicts:v1"], {
  revalidate: false,
  tags: [DISCOVERY_VERDICTS_CACHE_TAG],
});

function isNoDataCacheError(error: unknown): boolean {
  return error instanceof Error && /incrementalCache missing/i.test(error.message);
}

function productionStore(): DiscoveryVerdictsStore {
  return {
    async read() {
      try {
        const raw = await readDiscoveryVerdictsDataCache();
        return raw ? parseDiscoveryVerdictsValue(raw) : null;
      } catch (error) {
        if (isNoDataCacheError(error)) {
          return seedForDataCache ? parseDiscoveryVerdictsValue(seedForDataCache) : null;
        }
        throw error;
      }
    },
    async write(v) {
      seedForDataCache = v;
      revalidateTag(DISCOVERY_VERDICTS_CACHE_TAG, "max");
      await readDiscoveryVerdictsDataCache();
    },
  };
}

let storeOverride: DiscoveryVerdictsStore | null = null;

export function getDiscoveryVerdictsStore(): DiscoveryVerdictsStore {
  return storeOverride ?? productionStore();
}

export function __setDiscoveryVerdictsStoreForTest(store: DiscoveryVerdictsStore | null): void {
  storeOverride = store;
  seedForDataCache = null;
}