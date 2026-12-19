export type MandateNonceStore = {
  consume(chainId: string, nonce: string): Promise<boolean>;
  has?(chainId: string, nonce: string): Promise<boolean>;
};

export function createMemoryMandateNonceStore(): MandateNonceStore {
  const used = new Set<string>();
  const keyOf = (chainId: string, nonce: string) => `${chainId.toLowerCase()}:${nonce.toLowerCase()}`;
  return {
    async has(chainId: string, nonce: string): Promise<boolean> {
      return used.has(keyOf(chainId, nonce));
    },
    async consume(chainId: string, nonce: string): Promise<boolean> {
      const key = keyOf(chainId, nonce);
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
    async has(chainId: string, nonce: string): Promise<boolean> {
      const { sql } = await import("drizzle-orm");
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const raw = await db.execute(sql`
        SELECT nonce FROM mandate_used_nonces
        WHERE chain_id = ${chainId.toLowerCase()} AND nonce = ${nonce.toLowerCase()}
        LIMIT 1
      `);
      return rowsOf(raw).length > 0;
    },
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

async function peekFromStore(
  store: MandateNonceStore,
  chainId: string,
  nonce: string,
): Promise<MandateNonceConsumeStatus> {
  try {
    if (typeof store.has !== "function") return "unavailable";
    return (await store.has(chainId, nonce)) ? "reused" : "fresh";
  } catch {
    return "unavailable";
  }
}

function mandateNonceMemoryAllowed(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (process.env.APP_ENV === "production") return false;
  if (process.env.VERCEL_ENV === "production") return false;
  if (process.env.NODE_TEST_CONTEXT) return true;
  const entry = process.argv[1] ?? "";
  return /(^|[\\/])tests?[\\/]/.test(entry) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(entry);
}

export async function peekMandateNonce(
  chainId: string,
  nonce: string,
): Promise<MandateNonceConsumeStatus> {
  if (testStore) return peekFromStore(testStore, chainId, nonce);
  try {
    const { getDb } = await import("@/lib/db/client");
    const db = getDb();
    if (db) {
      return peekFromStore(createPgMandateNonceStore(db), chainId, nonce);
    }
  } catch {
    return "unavailable";
  }
  if (!mandateNonceMemoryAllowed()) return "unavailable";
  return peekFromStore(memorySingleton, chainId, nonce);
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
  if (!mandateNonceMemoryAllowed()) return "unavailable";
  return consumeFromStore(memorySingleton, chainId, nonce);
}
