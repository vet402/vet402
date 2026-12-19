// origin/main 相当の web3.js v1 + @solana/spl-token でバイト列を出す（v3 ブランチとの差分テスト用）。
import * as web3 from "@solana/web3.js";
import * as spl from "@solana/spl-token";

const {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} = web3;

const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_DECIMALS = 6;
const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const SVM_COMPUTE_UNIT_LIMIT = 60_000;
const SVM_COMPUTE_UNIT_PRICE_MICROLAMPORTS = 1;

function payerFromSeedFill(fill) {
  return Keypair.fromSeed(new Uint8Array(32).fill(fill));
}

function buildSolanaPaymentV1({ accept, payerSeedFill, recentBlockhash, memo }) {
  const payer = payerFromSeedFill(payerSeedFill);
  const feePayer = accept.extra?.feePayer;
  if (!feePayer) throw new Error("no feePayer");
  const mint = new PublicKey(accept.asset);
  const payTo = new PublicKey(accept.payTo);
  const amount = BigInt(accept.amount);
  const sourceAta = spl.getAssociatedTokenAddressSync(mint, payer.publicKey);
  const destAta = spl.getAssociatedTokenAddressSync(mint, payTo);
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: SVM_COMPUTE_UNIT_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: SVM_COMPUTE_UNIT_PRICE_MICROLAMPORTS }),
    spl.createTransferCheckedInstruction(sourceAta, mint, destAta, payer.publicKey, amount, USDC_DECIMALS),
    new TransactionInstruction({
      programId: new PublicKey(MEMO_PROGRAM_ID),
      keys: [],
      data: Buffer.from(memo, "utf8"),
    }),
  ];
  const message = new TransactionMessage({
    payerKey: new PublicKey(feePayer),
    recentBlockhash,
    instructions,
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([payer]);
  return {
    messageBytes: [...message.serialize()],
    signedBytes: [...tx.serialize()],
    payerAddress: payer.publicKey.toBase58(),
  };
}

function buildSvmPaymentV1({ accept, payerAddress, recentBlockhash, memo }) {
  const mint = new PublicKey(accept.asset);
  const payTo = new PublicKey(accept.payTo);
  const payer = new PublicKey(payerAddress);
  const feePayer = accept.extra?.feePayer;
  if (typeof feePayer !== "string") throw new Error("no feePayer");
  const amount = BigInt(accept.amount);
  const sourceAta = spl.getAssociatedTokenAddressSync(mint, payer);
  const destAta = spl.getAssociatedTokenAddressSync(mint, payTo);
  const instructions = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: SVM_COMPUTE_UNIT_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: SVM_COMPUTE_UNIT_PRICE_MICROLAMPORTS }),
    spl.createTransferCheckedInstruction(sourceAta, mint, destAta, payer, amount, USDC_DECIMALS),
    new TransactionInstruction({
      programId: new PublicKey(MEMO_PROGRAM_ID),
      keys: [],
      data: Buffer.from(memo, "utf8"),
    }),
  ];
  const message = new TransactionMessage({
    payerKey: new PublicKey(feePayer),
    recentBlockhash,
    instructions,
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  return {
    messageBytes: [...message.serialize()],
    unsignedBytes: [...tx.serialize()],
  };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (c) => chunks.push(c));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

const raw = await readStdin();
const req = JSON.parse(raw);
let result;

switch (req.op) {
  case "atas": {
    const mint = new PublicKey(req.mint);
    const allow = Boolean(req.allowOwnerOffCurve);
    result = req.owners.map((ownerB58) => {
      const owner = new PublicKey(ownerB58);
      return spl.getAssociatedTokenAddressSync(mint, owner, allow).toBase58();
    });
    break;
  }
  case "transferCheckedBytes": {
    const mint = new PublicKey(req.mint);
    const owner = new PublicKey(req.owner);
    const payTo = new PublicKey(req.payTo);
    const source = spl.getAssociatedTokenAddressSync(mint, owner);
    const dest = spl.getAssociatedTokenAddressSync(mint, payTo);
    const ix = spl.createTransferCheckedInstruction(source, mint, dest, owner, BigInt(req.amount), req.decimals);
    result = {
      programId: ix.programId.toBase58(),
      keys: ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      data: [...ix.data],
    };
    break;
  }
  case "v0TransferMessageBytes": {
    const mint = new PublicKey(SOLANA_USDC_MINT);
    const owner = Keypair.generate().publicKey;
    const source = spl.getAssociatedTokenAddressSync(mint, owner);
    const dest = spl.getAssociatedTokenAddressSync(mint, Keypair.generate().publicKey);
    const feePayer = Keypair.generate().publicKey;
    const blockhash = Keypair.generate().publicKey.toBase58();
    const compile = (ix) =>
      new TransactionMessage({
        payerKey: feePayer,
        recentBlockhash: blockhash,
        instructions: [ix],
      })
        .compileToV0Message()
        .serialize();
    const liteIx = req.liteIx;
    const libIx = spl.createTransferCheckedInstruction(source, mint, dest, owner, 20_000n, 6);
    result = {
      libMessage: [...compile(libIx)],
      liteMessage: liteIx ? [...compile(liteIx)] : null,
    };
    break;
  }
  case "buildSolanaPayment":
    result = buildSolanaPaymentV1(req);
    break;
  case "buildSvmPayment":
    result = buildSvmPaymentV1(req);
    break;
  default:
    throw new Error(`unknown op: ${req.op}`);
}

process.stdout.write(JSON.stringify(result));