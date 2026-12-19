import { Keypair } from "@solana/web3.js";

const fromSeedCache = new Map();

export function keypairFromSeedFill(fill) {
  const cached = fromSeedCache.get(fill);
  if (cached) return cached;
  const created = Keypair.fromSeed(new Uint8Array(32).fill(fill));
  fromSeedCache.set(fill, created);
  return created;
}