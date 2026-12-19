// ============================================================
// dist/spl-token-lite.js と web3 v1 上の `@solana/spl-token`（隔離オラクル）のバイト一致。
// @solana/spl-token は v3 PublicKey を受け取れないため tests/fixtures/solana-web3-v1-oracle を使う。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import * as web3 from "@solana/web3.js";
import { createSplTokenLite, encodeTransferCheckedData } from "../dist/spl-token-lite.js";
import { runSolanaWeb3V1Oracle } from "../../../tests/helpers/solana-web3-v1-oracle.mjs";

const { Keypair, PublicKey } = web3;
const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const lite = createSplTokenLite(web3);
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

test("program ids are canonical mainnet SPL programs", () => {
  assert.equal(lite.TOKEN_PROGRAM_ID.toBase58(), TOKEN_PROGRAM);
  assert.equal(lite.ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), ATA_PROGRAM);
});

test("getAssociatedTokenAddressSync: matches spl-token on web3 v1 for 32 random owners", async () => {
  const owners = [];
  for (let i = 0; i < 32; i++) {
    owners.push((await Keypair.generate()).publicKey.toBase58());
  }
  const oracleAtas = runSolanaWeb3V1Oracle({ op: "atas", mint: SOLANA_USDC_MINT, owners });
  const mint = new PublicKey(SOLANA_USDC_MINT);
  for (let i = 0; i < owners.length; i++) {
    assert.equal(lite.getAssociatedTokenAddressSync(mint, new PublicKey(owners[i])).toBase58(), oracleAtas[i], owners[i]);
  }
});

test("createTransferCheckedInstruction: identical keys and data vs spl-token on web3 v1", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const amounts = [0n, 1n, 10_000n, 1_000_000n, 2n ** 53n + 1n, 2n ** 64n - 1n, 42];
  for (const amount of amounts) {
    const owner = (await Keypair.generate()).publicKey;
    const payTo = (await Keypair.generate()).publicKey;
    const liteIx = lite.createTransferCheckedInstruction(
      lite.getAssociatedTokenAddressSync(mint, owner),
      mint,
      lite.getAssociatedTokenAddressSync(mint, payTo),
      owner,
      amount,
      6,
    );
    const oracle = runSolanaWeb3V1Oracle({
      op: "transferCheckedBytes",
      mint: SOLANA_USDC_MINT,
      owner: owner.toBase58(),
      payTo: payTo.toBase58(),
      amount: String(amount),
      decimals: 6,
    });
    assert.equal(liteIx.programId.toBase58(), oracle.programId);
    assert.deepEqual(
      liteIx.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      oracle.keys,
      `keys for amount ${amount}`,
    );
    assert.deepEqual([...liteIx.data], oracle.data, `data for amount ${amount}`);
  }
});

test("v0 message with TransferChecked serializes to the same bytes as spl-token on web3 v1", async () => {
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
  const liteMsg = new web3.TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: blockhash,
    instructions: [liteIx],
  })
    .compileToV0Message()
    .serialize();
  const oracleIx = runSolanaWeb3V1Oracle({
    op: "transferCheckedBytes",
    mint: SOLANA_USDC_MINT,
    owner: owner.toBase58(),
    payTo: payTo.toBase58(),
    amount: "20000",
    decimals: 6,
  });
  const libIx = new web3.TransactionInstruction({
    programId: new PublicKey(oracleIx.programId),
    keys: oracleIx.keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey: new PublicKey(pubkey), isSigner, isWritable })),
    data: Buffer.from(oracleIx.data),
  });
  const libMsg = new web3.TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: blockhash,
    instructions: [libIx],
  })
    .compileToV0Message()
    .serialize();
  assert.deepEqual([...liteMsg], [...libMsg]);
});

test("amounts outside u64 and decimals outside u8 are rejected (DataView would wrap them silently)", async () => {
  const mint = new PublicKey(SOLANA_USDC_MINT);
  const owner = (await Keypair.generate()).publicKey;
  const ata = lite.getAssociatedTokenAddressSync(mint, owner);
  assert.throws(() => lite.createTransferCheckedInstruction(ata, mint, ata, owner, 2n ** 64n, 6));
  assert.throws(() => lite.createTransferCheckedInstruction(ata, mint, ata, owner, -1n, 6));
  assert.throws(() => encodeTransferCheckedData(1n, 256));
  assert.throws(() => encodeTransferCheckedData(1n, -1));
  assert.throws(() => encodeTransferCheckedData(1n, 1.5));
});