// Isolated web3.js v1 + @solana/spl-token reference for spl-token-lite byte checks only (not full payment tx).
import * as web3 from "@solana/web3.js";
import * as spl from "@solana/spl-token";

const { Keypair, PublicKey, TransactionMessage } = web3;

const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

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
  default:
    throw new Error(`unknown op: ${req.op}`);
}

process.stdout.write(JSON.stringify(result));