// ============================================================
// Parity of src/lib/observatory/spl-token-lite.ts with the SPL Token spec (and
// the same sync PDA helper used for @solana/web3.js v3). The lite module exists
// so the production tree does not pull `bigint-buffer` (GHSA-3gc7-fjrx-p6mg).
// @solana/spl-token 0.4.x still targets web3.js v1 (PublicKey.toBuffer). Production
// tests compare lite to an isolated web3 v1 + spl-token oracle (see tests/fixtures/solana-web3-v1-oracle).
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { asRecentBlockhash, findProgramAddressSync } from "@/lib/chain/solana-pda";
import * as lite from "@/lib/observatory/spl-token-lite";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { runSolanaWeb3V1Oracle } from "./helpers/solana-web3-v1-oracle.mjs";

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

test("getAssociatedTokenAddressSync: matches @solana/spl-token on isolated web3 v1 oracle", async () => {
  const owners: string[] = [];
  for (let i = 0; i < 32; i++) {
    owners.push((await Keypair.generate()).publicKey.toBase58());
  }
  const oracleAtas = runSolanaWeb3V1Oracle({ op: "atas", mint: SOLANA_USDC_MINT, owners });
  const mint = new PublicKey(SOLANA_USDC_MINT);
  for (let i = 0; i < owners.length; i++) {
    assert.equal(
      lite.getAssociatedTokenAddressSync(mint, new PublicKey(owners[i]!)).toBase58(),
      oracleAtas[i],
      owners[i],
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

test("createTransferCheckedInstruction: keys and data match spl-token on web3 v1 oracle", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const owner = (await Keypair.generate()).publicKey;
  const payTo = (await Keypair.generate()).publicKey;
  const source = lite.getAssociatedTokenAddressSync(mint, owner);
  const dest = lite.getAssociatedTokenAddressSync(mint, payTo);
  const ix = lite.createTransferCheckedInstruction(source, mint, dest, owner, 20_000n, 6);
  const oracle = runSolanaWeb3V1Oracle({
    op: "transferCheckedBytes",
    mint: SOLANA_USDC_MINT,
    owner: owner.toBase58(),
    payTo: payTo.toBase58(),
    amount: "20000",
    decimals: 6,
  });
  assert.deepEqual(
    ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    oracle.keys,
  );
  assert.deepEqual([...ix.data], oracle.data);
});

test("v0 message bytes with TransferChecked match spl-token oracle reconstruction", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const owner = (await Keypair.generate()).publicKey;
  const payTo = (await Keypair.generate()).publicKey;
  const feePayer = (await Keypair.generate()).publicKey;
  const blockhash = (await Keypair.generate()).publicKey.toBase58();
  const liteIx = lite.createTransferCheckedInstruction(
    lite.getAssociatedTokenAddressSync(mint, owner),
    mint,
    lite.getAssociatedTokenAddressSync(mint, payTo),
    owner,
    20_000n,
    6,
  );
  const liteMsg = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: asRecentBlockhash(blockhash),
    instructions: [liteIx],
  })
    .compileToV0Message()
    .serialize();
  const oracle = runSolanaWeb3V1Oracle({
    op: "transferCheckedBytes",
    mint: SOLANA_USDC_MINT,
    owner: owner.toBase58(),
    payTo: payTo.toBase58(),
    amount: "20000",
    decimals: 6,
  });
  const libIx = lite.createTransferCheckedInstruction(
    new PublicKey(oracle.keys[0]![0] as string),
    mint,
    new PublicKey(oracle.keys[2]![0] as string),
    owner,
    20_000n,
    6,
  );
  const libMsg = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: asRecentBlockhash(blockhash),
    instructions: [libIx],
  })
    .compileToV0Message()
    .serialize();
  assert.deepEqual([...liteMsg], [...libMsg]);
});

test("amounts outside u64 are rejected", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const owner = (await Keypair.generate()).publicKey;
  const ata = oracleAta(mint, owner);
  assert.throws(() => lite.createTransferCheckedInstruction(ata, mint, ata, owner, 2n ** 64n, 6));
  assert.throws(() => lite.createTransferCheckedInstruction(ata, mint, ata, owner, -1n, 6));
});