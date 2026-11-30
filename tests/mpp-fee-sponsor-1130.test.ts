// 2026-11-30: MPP pull fee sponsorship for paid check (pay CLI / pay-kit feePayer flow).
// Run: env -u DATABASE_URL -u POSTGRES_URL npx tsx --test tests/mpp-fee-sponsor-1130.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { buildMppSolanaChallenge, canonicalJson } from "../src/lib/paid-check/mpp-challenge";
import {
  base58Encode,
  parseMppCredentialHeader,
  prepareMppPullPayment,
  sponsorSignMppPullTransaction,
} from "../src/lib/paid-check/mpp-verify";
import { resetPaidCheckFeePayerKeypairCache } from "../src/lib/paid-check/config";
import { SOLANA_USDC_MINT } from "../src/lib/observatory/sol402-payer";
import { createAssociatedTokenAccountInstruction } from "@solana/spl-token";
import { ASSOCIATED_TOKEN_PROGRAM_ID, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from "../src/lib/observatory/spl-token-lite";

const RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const MPP_SECRET = "test-mpp-secret-key-32bytes!!!!!";
const AMOUNT = "2000";
const MINT = new PublicKey(SOLANA_USDC_MINT);
const BLOCKHASH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";

const feeSponsor = Keypair.generate();
const payer = Keypair.generate();

type TxOpts = {
  amount?: bigint;
  recipient?: string;
  signPayer?: boolean;
  feePayerInTransferAccounts?: boolean;
  extraInstructions?: import("@solana/web3.js").TransactionInstruction[];
  computeUnitLimit?: number;
  omitComputeLimit?: boolean;
  computeUnitPrice?: bigint;
  authority?: Keypair;
  mint?: PublicKey;
  destination?: PublicKey;
  useAlt?: boolean;
};

function sponsoredMessage(opts: TxOpts = {}) {
  const recipient = new PublicKey(opts.recipient ?? RECIPIENT);
  const destAta = opts.destination ?? getAssociatedTokenAddressSync(MINT, recipient, true);
  const authority = opts.authority ?? payer;
  const sourceAta = getAssociatedTokenAddressSync(MINT, authority.publicKey, true);
  const mint = opts.mint ?? MINT;
  const amount = opts.amount ?? 2000n;

  const instructions = [
    ...(opts.omitComputeLimit ? [] : [ComputeBudgetProgram.setComputeUnitLimit({ units: opts.computeUnitLimit ?? 200_000 })]),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.computeUnitPrice ?? 1n }),
    ...(opts.extraInstructions ?? []),
    createTransferCheckedInstruction(sourceAta, mint, destAta, authority.publicKey, amount, 6),
  ];

  if (opts.feePayerInTransferAccounts) {
    const ix = instructions[instructions.length - 1]!;
    ix.keys.push({ pubkey: feeSponsor.publicKey, isSigner: false, isWritable: false });
  }

  const altAccounts: AddressLookupTableAccount[] = [];
  if (opts.useAlt) {
    altAccounts.push(
      new AddressLookupTableAccount({
        key: Keypair.generate().publicKey,
        state: {
          deactivationSlot: BigInt("18446744073709551615"),
          lastExtendedSlot: 1,
          lastExtendedSlotStartIndex: 0,
          addresses: [sourceAta, mint, destAta],
        },
      }),
    );
  }

  const msg = new TransactionMessage({
    payerKey: feeSponsor.publicKey,
    recentBlockhash: BLOCKHASH,
    instructions,
  }).compileToV0Message(altAccounts.length ? altAccounts : undefined);

  const tx = new VersionedTransaction(msg);
  if (opts.signPayer !== false) tx.sign([authority]);
  return tx;
}

function credential(tx: VersionedTransaction, modes = ["push", "pull"]): string {
  const now = Date.now();
  const rails = { recipient: RECIPIENT, secretKey: MPP_SECRET };
  const c = buildMppSolanaChallenge(rails as never, AMOUNT, now, modes as never);
  const b64 = Buffer.from(tx.serialize()).toString("base64");
  return `Payment ${Buffer.from(
    JSON.stringify({
      challenge: {
        id: c.id,
        realm: "vet402.com",
        method: "solana",
        intent: "charge",
        request: c.requestB64,
        expires: c.expires,
      },
      payload: { type: "transaction", transaction: b64 },
    }),
  ).toString("base64url")}`;
}

const verifyDeps = () => ({
  secretKey: MPP_SECRET,
  expectedAmount: AMOUNT,
  expectedRecipient: RECIPIENT,
  isSignatureUsed: async () => false,
});

let envSnap: Record<string, string | undefined>;

beforeEach(() => {
  envSnap = {
    PAID_CHECK_MPP_FEE_SPONSOR: process.env.PAID_CHECK_MPP_FEE_SPONSOR,
    PAID_CHECK_MPP_PULL: process.env.PAID_CHECK_MPP_PULL,
    PAID_CHECK_SOLANA_FEE_PAYER_SECRET: process.env.PAID_CHECK_SOLANA_FEE_PAYER_SECRET,
    PAID_CHECK_FEE_SPONSOR_MAX_PRIORITY_LAMPORTS: process.env.PAID_CHECK_FEE_SPONSOR_MAX_PRIORITY_LAMPORTS,
  };
  resetPaidCheckFeePayerKeypairCache();
});

afterEach(() => {
  for (const [k, v] of Object.entries(envSnap)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetPaidCheckFeePayerKeypairCache();
});

function enableSponsor() {
  process.env.PAID_CHECK_MPP_FEE_SPONSOR = "1";
  process.env.PAID_CHECK_MPP_PULL = "1";
  process.env.PAID_CHECK_SOLANA_FEE_PAYER_SECRET = JSON.stringify(Array.from(feeSponsor.secretKey));
  resetPaidCheckFeePayerKeypairCache();
}

test("challenge with sponsor ON includes feePayer and feePayerKey in canonical request", () => {
  enableSponsor();
  const rails = { recipient: RECIPIENT, secretKey: MPP_SECRET };
  const c = buildMppSolanaChallenge(rails as never, AMOUNT, Date.UTC(2026, 10, 30), ["push", "pull"]);
  assert.equal(c.request.methodDetails.feePayer, true);
  assert.equal(c.request.methodDetails.feePayerKey, feeSponsor.publicKey.toBase58());
  const raw = Buffer.from(c.requestB64, "base64url").toString("utf8");
  assert.equal(raw, canonicalJson(c.request));
  assert.ok(raw.includes('"feePayer":true'));
  assert.ok(raw.includes(`"feePayerKey":"${feeSponsor.publicKey.toBase58()}"`));
});

test("challenge with sponsor OFF omits feePayer fields", () => {
  delete process.env.PAID_CHECK_MPP_FEE_SPONSOR;
  delete process.env.PAID_CHECK_SOLANA_FEE_PAYER_SECRET;
  resetPaidCheckFeePayerKeypairCache();
  const rails = { recipient: RECIPIENT, secretKey: MPP_SECRET };
  const c = buildMppSolanaChallenge(rails as never, AMOUNT, Date.UTC(2026, 10, 30), ["push", "pull"]);
  assert.equal(c.request.methodDetails.feePayer, undefined);
  assert.equal(c.request.methodDetails.feePayerKey, undefined);
});

test("valid sponsored tx is co-signed; signature is the fee payer (tx id)", async () => {
  enableSponsor();
  const tx = sponsoredMessage();
  const prep = await prepareMppPullPayment(credential(tx), verifyDeps());
  assert.ok(!("error" in prep), JSON.stringify(prep));
  assert.equal(prep.sponsored, true);
  const landed = VersionedTransaction.deserialize(prep.raw);
  assert.ok(landed.signatures[0]!.some((b) => b !== 0), "fee payer signed");
  assert.equal(prep.signature, base58Encode(landed.signatures[0]!));
  const reParse = VersionedTransaction.deserialize(prep.raw);
  assert.equal(base58Encode(reParse.signatures[0]!), prep.signature);
});

const rejectCases: [string, TxOpts, string][] = [
  ["fee payer in instruction accounts", { feePayerInTransferAccounts: true }, "fee_payer_in_instruction"],
  [
    "associated token create",
    {
      extraInstructions: [
        createAssociatedTokenAccountInstruction(
          payer.publicKey,
          getAssociatedTokenAddressSync(MINT, Keypair.generate().publicKey, true),
          Keypair.generate().publicKey,
          MINT,
        ),
      ],
    },
    "associated_token_instruction",
  ],
  ["two transfer checked", { extraInstructions: [createTransferCheckedInstruction(
      getAssociatedTokenAddressSync(MINT, payer.publicKey, true),
      MINT,
      getAssociatedTokenAddressSync(MINT, new PublicKey(RECIPIENT), true),
      payer.publicKey,
      2000n,
      6,
    )] }, "token_instruction_count"],
  ["wrong amount", { amount: 1999n }, "amount_mismatch"],
  ["wrong destination", { destination: getAssociatedTokenAddressSync(MINT, Keypair.generate().publicKey, true) }, "destination_mismatch"],
  ["wrong mint", { mint: Keypair.generate().publicKey }, "mint_mismatch"],
  ["authority is fee payer", { authority: feeSponsor }, "authority_is_fee_payer|fee_payer_in_instruction"],
  ["priority fee too high", { computeUnitLimit: 1_000_000, computeUnitPrice: 50_000n }, "priority_fee_too_high"],
  ["price without a limit (default units) above the cap", { omitComputeLimit: true, computeUnitPrice: 45_000_000n }, "priority_fee_too_high"],
  ["price without a limit at u64 max", { omitComputeLimit: true, computeUnitPrice: 18446744073709551615n }, "priority_fee_too_high"],
  ["unsigned payer", { signPayer: false }, "payer_not_signed"],
];

for (const [label, opts, reason] of rejectCases) {
  test(`rejects sponsored tx: ${label}`, async () => {
    enableSponsor();
    process.env.PAID_CHECK_FEE_SPONSOR_MAX_PRIORITY_LAMPORTS = "10000";
    resetPaidCheckFeePayerKeypairCache();
    const tx = sponsoredMessage(opts);
    const prep = await prepareMppPullPayment(credential(tx), verifyDeps());
    assert.ok("error" in prep, label);
    assert.match(prep.error, new RegExp(`^sponsored_tx_rejected:(${reason})$`));
    const errStr = JSON.stringify(prep);
    assert.ok(!errStr.includes(JSON.stringify(Array.from(feeSponsor.secretKey))));
    assert.ok(!errStr.includes(feeSponsor.secretKey.toString()));
  });
}

test("rejects v0 address lookup tables", () => {
  enableSponsor();
  const tx = sponsoredMessage({ useAlt: true });
  if (tx.message.addressTableLookups.length === 0) {
    // If the compiler kept everything static, force a non-empty lookup list by re-building with only ALT-resolved keys.
    const recipient = new PublicKey(RECIPIENT);
    const destAta = getAssociatedTokenAddressSync(MINT, recipient, true);
    const sourceAta = getAssociatedTokenAddressSync(MINT, payer.publicKey, true);
    const alt = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: {
        deactivationSlot: BigInt("18446744073709551615"),
        lastExtendedSlot: 1,
        lastExtendedSlotStartIndex: 0,
        addresses: [feeSponsor.publicKey, payer.publicKey, sourceAta, MINT, destAta, new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58())],
      },
    });
    const ix = createTransferCheckedInstruction(sourceAta, MINT, destAta, payer.publicKey, 2000n, 6);
    const msg = new TransactionMessage({
      payerKey: feeSponsor.publicKey,
      recentBlockhash: BLOCKHASH,
      instructions: [
        ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
        ix,
      ],
    }).compileToV0Message([alt]);
    assert.ok(msg.addressTableLookups.length > 0, "fixture must use address tables");
    const tx2 = new VersionedTransaction(msg);
    tx2.sign([payer]);
    const r = sponsorSignMppPullTransaction(tx2, AMOUNT, RECIPIENT);
    assert.ok("error" in r);
    assert.equal(r.error, "sponsored_tx_rejected:address_lookup_tables");
    return;
  }
  const r = sponsorSignMppPullTransaction(tx, AMOUNT, RECIPIENT);
  assert.ok("error" in r);
  assert.equal(r.error, "sponsored_tx_rejected:address_lookup_tables");
});

test("errors never embed the fee payer secret", async () => {
  enableSponsor();
  const tx = sponsoredMessage({ signPayer: false });
  const prep = await prepareMppPullPayment(credential(tx), verifyDeps());
  assert.ok("error" in prep);
  assert.equal(prep.error, "sponsored_tx_rejected:payer_not_signed");
  const header = credential(tx);
  const parsed = parseMppCredentialHeader(header);
  assert.ok(!("error" in parsed));
  const blob = JSON.stringify(parsed);
  assert.ok(!blob.includes(JSON.stringify(Array.from(feeSponsor.secretKey))));
});
test("price without a limit is accepted when the worst-case fee stays under the cap", async () => {
  enableSponsor();
  process.env.PAID_CHECK_FEE_SPONSOR_MAX_PRIORITY_LAMPORTS = "10000";
  resetPaidCheckFeePayerKeypairCache();
  // 1,400,000 units x 7,000 microLamports = 9,800 lamports, under 10,000.
  const tx = sponsoredMessage({ omitComputeLimit: true, computeUnitPrice: 7_000n });
  const prep = await prepareMppPullPayment(credential(tx), verifyDeps());
  assert.ok(!("error" in prep), JSON.stringify(prep));
});
