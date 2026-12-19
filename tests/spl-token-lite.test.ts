// ============================================================
// Parity of src/lib/observatory/spl-token-lite.ts with the SPL Token spec (and
// the same sync PDA helper used for @solana/web3.js v3). The lite module exists
// so the production tree does not pull `bigint-buffer` (GHSA-3gc7-fjrx-p6mg).
// @solana/spl-token 0.4.x still targets web3.js v1, so the oracle here is the
// spec + findProgramAddressSync (same bytes spl-token produced on v1).
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { findProgramAddressSync } from "@/lib/chain/solana-pda";
import * as lite from "@/lib/observatory/spl-token-lite";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

function oracleAta(mint: PublicKey, owner: PublicKey, allowOwnerOffCurve = false): PublicKey {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBytes())) {
    throw new lite.TokenOwnerOffCurveError();
  }
  const [address] = findProgramAddressSync(
    [owner.toBytes(), lite.TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()],
    lite.ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return address;
}

test("program ids are canonical mainnet SPL programs", () => {
  assert.equal(lite.TOKEN_PROGRAM_ID.toBase58(), TOKEN_PROGRAM);
  assert.equal(lite.ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), ATA_PROGRAM);
});

test("getAssociatedTokenAddressSync: matches spec PDA for 32 random owners", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  for (let i = 0; i < 32; i++) {
    const owner = (await Keypair.generate()).publicKey;
    assert.equal(
      lite.getAssociatedTokenAddressSync(mint, owner).toBase58(),
      oracleAta(mint, owner).toBase58(),
      owner.toBase58(),
    );
  }
});

test("getAssociatedTokenAddressSync: off-curve owner throws unless allowed", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const pda = oracleAta(mint, (await Keypair.generate()).publicKey);
  assert.throws(() => lite.getAssociatedTokenAddressSync(mint, pda), { name: "TokenOwnerOffCurveError" });
  assert.throws(() => oracleAta(mint, pda), { name: "TokenOwnerOffCurveError" });
  assert.equal(
    lite.getAssociatedTokenAddressSync(mint, pda, true).toBase58(),
    oracleAta(mint, pda, true).toBase58(),
  );
});

test("createTransferCheckedInstruction: TransferChecked tag, u64 LE amount, u8 decimals, account metas", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const amounts: (bigint | number)[] = [0n, 1n, 10_000n, 1_000_000n, 2n ** 53n + 1n, 2n ** 64n - 1n, 42];
  for (const amount of amounts) {
    const owner = (await Keypair.generate()).publicKey;
    const payTo = (await Keypair.generate()).publicKey;
    const source = oracleAta(mint, owner);
    const dest = oracleAta(mint, payTo);
    const ix = lite.createTransferCheckedInstruction(source, mint, dest, owner, amount, 6);
    assert.equal(ix.programId.toBase58(), TOKEN_PROGRAM);
    assert.deepEqual(
      ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      [
        [source.toBase58(), false, true],
        [mint.toBase58(), false, false],
        [dest.toBase58(), false, true],
        [owner.toBase58(), true, false],
      ],
      `keys for amount ${amount}`,
    );
    const data = Buffer.from(ix.data as Uint8Array);
    assert.equal(data.length, 10);
    assert.equal(data[0], 12);
    assert.equal(data.readBigUInt64LE(1), BigInt(amount));
    assert.equal(data[9], 6);
  }
});

test("amounts outside u64 are rejected", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const owner = (await Keypair.generate()).publicKey;
  const ata = oracleAta(mint, owner);
  assert.throws(() => lite.createTransferCheckedInstruction(ata, mint, ata, owner, 2n ** 64n, 6));
  assert.throws(() => lite.createTransferCheckedInstruction(ata, mint, ata, owner, -1n, 6));
});