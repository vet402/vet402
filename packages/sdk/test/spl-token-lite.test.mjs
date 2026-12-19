// SDK spl-token-lite vs spec-shaped oracle (web3.js v3; @solana/spl-token targets v1).
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as web3 from "@solana/web3.js";
import { createSplTokenLite, encodeTransferCheckedData } from "../dist/spl-token-lite.js";

const { Keypair, PublicKey } = web3;
const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const lite = createSplTokenLite(web3);

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

function findProgramAddressSync(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    let length = 0;
    for (const seed of [...seeds, new Uint8Array([bump])]) length += seed.length;
    length += programId.toBytes().length + PDA_MARKER.length;
    const buffer = new Uint8Array(length);
    let offset = 0;
    for (const seed of [...seeds, new Uint8Array([bump])]) {
      buffer.set(seed, offset);
      offset += seed.length;
    }
    buffer.set(programId.toBytes(), offset);
    offset += programId.toBytes().length;
    buffer.set(PDA_MARKER, offset);
    const hash = createHash("sha256").update(buffer).digest();
    if (!PublicKey.isOnCurve(hash)) return new PublicKey(hash);
  }
  throw new Error("no PDA bump");
}

function oracleAta(mint, owner, allowOwnerOffCurve = false) {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBytes())) {
    const err = new Error();
    err.name = "TokenOwnerOffCurveError";
    throw err;
  }
  return findProgramAddressSync(
    [owner.toBytes(), lite.TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()],
    lite.ASSOCIATED_TOKEN_PROGRAM_ID,
  );
}

test("getAssociatedTokenAddressSync matches spec PDA", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  for (let i = 0; i < 8; i++) {
    const owner = (await Keypair.generate()).publicKey;
    assert.equal(
      lite.getAssociatedTokenAddressSync(mint, owner).toBase58(),
      oracleAta(mint, owner).toBase58(),
    );
  }
});

test("encodeTransferCheckedData rejects out-of-range amount/decimals", () => {
  assert.throws(() => encodeTransferCheckedData(2n ** 64n, 6));
  assert.throws(() => encodeTransferCheckedData(-1n, 6));
  assert.throws(() => encodeTransferCheckedData(1n, 256));
});

test("createTransferCheckedInstruction data matches encodeTransferCheckedData", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const owner = (await Keypair.generate()).publicKey;
  const source = oracleAta(mint, owner);
  const ix = lite.createTransferCheckedInstruction(source, mint, source, owner, 42n, 6);
  assert.deepEqual(Buffer.from(ix.data), Buffer.from(encodeTransferCheckedData(42n, 6)));
});