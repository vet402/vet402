import { Keypair } from "@solana/web3.js";

const fromSeedCache = new Map<number, Promise<Keypair>>();

/** Deterministic test keypair (`Keypair.fromSeed` is async in @solana/web3.js v3). */
export function keypairFromSeedFill(fill: number): Promise<Keypair> {
  const cached = fromSeedCache.get(fill);
  if (cached) return cached;
  const created = Promise.resolve(Keypair.fromSeed(new Uint8Array(32).fill(fill)));
  fromSeedCache.set(fill, created);
  return created;
}

export function keypairGenerate(): Promise<Keypair> {
  return Promise.resolve(Keypair.generate());
}

export async function publicKeyBase58FromSeedFill(fill: number): Promise<string> {
  return (await keypairFromSeedFill(fill)).publicKey.toBase58();
}