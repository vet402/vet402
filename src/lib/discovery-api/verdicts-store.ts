// GET /discovery/resources が使う、全部の出品の判定の作り置き。書くのは cron（verdicts-cron.ts）だけ。
import { unstable_cache } from "next/cache";

export const DISCOVERY_VERDICTS_VERSION = 1 as const;
export const DISCOVERY_VERDICTS_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export type DiscoveryVerdictCode = "ALLOW" | "WARN" | "BLOCK" | "NONE";

export type DiscoveryVerdictsValue = {
  v: typeof DISCOVERY_VERDICTS_VERSION;
  as_of: string;
  verdicts: Record<string, DiscoveryVerdictCode>;
};

export type DiscoveryVerdictsStore = {
  read(): Promise<DiscoveryVerdictsValue | null>;
  /** 預け先に残っている値を返す（同じ枠の 2 度目は、先に書いた値）。 */
  write(v: DiscoveryVerdictsValue): Promise<DiscoveryVerdictsValue>;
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

// 1 時間ごとの枠を鍵にして、枠ごとに 1 度だけ書く。上書きも失効もしない（revalidateTag は、書いた値まで古い扱いにする）。
// 読む側に値が無い時は投げる。unstable_cache は投げた結果を預けないので、「無い」が残らない。
const SLOT_MS = 60 * 60 * 1000;
/** 要求ごとに預け先を読まない。作り置きは 1 時間に 1 度しか変わらない。 */
const PROCESS_CACHE_MS = 60_000;
const slotAt = (ms: number): string => new Date(ms).toISOString().slice(0, 13);

const writing = new Map<string, DiscoveryVerdictsValue>();
async function verdictsOfSlot(slot: string): Promise<DiscoveryVerdictsValue> {
  const v = writing.get(slot);
  if (!v) throw new Error(`discovery verdicts: none for ${slot}`);
  return v;
}
// 預け先の鍵には関数の文字列が入る。組み立てのたびに変わると、デプロイのたびに作り置きを失う。
verdictsOfSlot.toString = () => "discovery-verdicts-slot";
const slotCache = unstable_cache(verdictsOfSlot, [`discovery:verdicts:v${DISCOVERY_VERDICTS_VERSION}`], { revalidate: false });

let held: { at: number; value: DiscoveryVerdictsValue } | null = null;

const productionStore: DiscoveryVerdictsStore = {
  async read() {
    const now = Date.now();
    if (held && now - held.at < PROCESS_CACHE_MS) return held.value;
    let value: DiscoveryVerdictsValue | null = null;
    for (let back = 0; value === null && back <= DISCOVERY_VERDICTS_MAX_AGE_MS; back += SLOT_MS) {
      value = await slotCache(slotAt(now - back)).then(parseDiscoveryVerdictsValue, () => null);
    }
    // 「無い」は覚えない。書かれた直後に、別のプロセスでも読めるようにする。
    if (value) held = { at: now, value };
    return value;
  },
  async write(v) {
    const slot = slotAt(Date.parse(v.as_of));
    writing.set(slot, v);
    try {
      return await slotCache(slot);
    } finally {
      writing.delete(slot);
      held = null;
    }
  },
};

let storeOverride: DiscoveryVerdictsStore | null = null;

export function getDiscoveryVerdictsStore(): DiscoveryVerdictsStore {
  return storeOverride ?? productionStore;
}

export function __setDiscoveryVerdictsStoreForTest(store: DiscoveryVerdictsStore | null): void {
  storeOverride = store;
  held = null;
}
