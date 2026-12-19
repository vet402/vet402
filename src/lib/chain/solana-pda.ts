// Sync PDA helpers for @solana/web3.js v3 (findProgramAddressSync removed; ATA derivation stays synchronous).
import { createHash } from "node:crypto";
import { type Blockhash, PublicKey } from "@solana/web3.js";

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");
const MAX_SEED_LENGTH = 32;

function createProgramAddressSync(seeds: readonly Uint8Array[], programId: PublicKey): PublicKey {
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

/** Same semantics as web3.js v1 `PublicKey.findProgramAddressSync`. */
export function findProgramAddressSync(
  seeds: readonly Uint8Array[],
  programId: PublicKey,
): [PublicKey, number] {
  for (let bump = 255; bump >= 0; bump--) {
    try {
      const withBump = [...seeds, new Uint8Array([bump])];
      return [createProgramAddressSync(withBump, programId), bump];
    } catch (err) {
      if (err instanceof TypeError) throw err;
    }
  }
  throw new Error("Unable to find a viable program address bump seed");
}

/** Kit brands blockhashes; RPC strings are valid at runtime. */
export function asRecentBlockhash(blockhash: string): Blockhash {
  return blockhash as Blockhash;
}