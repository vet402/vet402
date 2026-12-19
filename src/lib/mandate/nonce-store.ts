export type MandateNonceStore = {
  consume(chainId: string, nonce: string): Promise<boolean>;
};

export function createMemoryMandateNonceStore(): MandateNonceStore {
  const used = new Set<string>();
  return {
    async consume(chainId: string, nonce: string): Promise<boolean> {
      const key = `${chainId.toLowerCase()}:${nonce.toLowerCase()}`;
      if (used.has(key)) return false;
      used.add(key);
      return true;
    },
  };
}

type PgExec = {
  execute(query: unknown): Promise<unknown>;
};

export function createPgMandateNonceStore(db: PgExec): MandateNonceStore {
  return {
    async consume(chainId: string, nonce: string): Promise<boolean> {
      const { sql } = await import("drizzle-orm");
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const raw = await db.execute(sql`
        INSERT INTO mandate_used_nonces (chain_id, nonce)
        VALUES (${chainId.toLowerCase()}, ${nonce.toLowerCase()})
        ON CONFLICT (chain_id, nonce) DO NOTHING
        RETURNING nonce
      `);
      return rowsOf(raw).length > 0;
    },
  };
}

let memorySingleton = createMemoryMandateNonceStore();
let testStore: MandateNonceStore | null = null;

export function setMandateNonceStoreForTests(store: MandateNonceStore | null): void {
  testStore = store;
}

export function clearMandateNonceStoreForTests(): void {
  testStore = null;
  memorySingleton = createMemoryMandateNonceStore();
}

export function getMandateNonceStore(): MandateNonceStore {
  if (testStore) return testStore;
  return memorySingleton;
}

export type MandateNonceConsumeStatus = "fresh" | "reused" | "unavailable";

async function consumeFromStore(
  store: MandateNonceStore,
  chainId: string,
  nonce: string,
): Promise<MandateNonceConsumeStatus> {
  try {
    return (await store.consume(chainId, nonce)) ? "fresh" : "reused";
  } catch {
    return "unavailable";
  }
}

export async function consumeMandateNonce(
  chainId: string,
  nonce: string,
): Promise<MandateNonceConsumeStatus> {
  if (testStore) return consumeFromStore(testStore, chainId, nonce);
  try {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb();
    if (db) {
      return consumeFromStore(createPgMandateNonceStore(db), chainId, nonce);
    }
  } catch {
    return "unavailable";
  }
  return consumeFromStore(memorySingleton, chainId, nonce);
}
