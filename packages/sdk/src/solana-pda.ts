// Sync PDA helpers for @solana/web3.js v3 (mirrors src/lib/chain/solana-pda.ts in the monorepo app).
import { createHash } from "node:crypto";
import type * as Web3 from "@solana/web3.js";

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");
const MAX_SEED_LENGTH = 32;

function createProgramAddressSync(
  seeds: readonly Uint8Array[],
  programId: Web3.PublicKey,
  PublicKey: typeof Web3.PublicKey,
): Web3.PublicKey {
  let length = 0;
  for (const seed of seeds) {
    if (seed.length > MAX_SEED_LENGTH) throw new TypeError("Max seed length exceeded");
    length += seed.length;
  }
  length += programId.toBytes().length + PDA_MARKER.length;
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const seed of seeds) {
    buffer.set(seed, offset);
    offset += seed.length;
  }
  buffer.set(programId.toBytes(), offset);
  offset += programId.toBytes().length;
  buffer.set(PDA_MARKER, offset);
  const hash = createHash("sha256").update(buffer).digest();
  if (PublicKey.isOnCurve(hash)) {
    throw new Error("Invalid seeds, address must fall off the curve");
  }
  return new PublicKey(hash);
}

export function findProgramAddressSync(
  web3: typeof Web3,
  seeds: readonly Uint8Array[],
  programId: Web3.PublicKey,
): [Web3.PublicKey, number] {
  const { PublicKey } = web3;
  for (let bump = 255; bump >= 0; bump--) {
    try {
      const withBump = [...seeds, new Uint8Array([bump])];
      return [createProgramAddressSync(withBump, programId, PublicKey), bump];
    } catch (err) {
      if (err instanceof TypeError) throw err;
    }
  }
  throw new Error("Unable to find a viable program address bump seed");
}

export function asRecentBlockhash(blockhash: string): Web3.Blockhash {
  return blockhash as Web3.Blockhash;
}