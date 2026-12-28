// ============================================================
// SOLANA_RPC_TIMEOUT_MS、MppCredential、parseMppCredentialHeader、MppVerifyOk、MppVerifyDeps、verifyMppPushPayment、base58Encode、MppPullPrepared、ほか 5 個 を export する。
// 入口: SOLANA_RPC_TIMEOUT_MS、MppCredential、parseMppCredentialHeader、MppVerifyOk、MppVerifyDeps、verifyMppPushPayment、base58Encode、MppPullPrepared、sponsorSignMppPullTransaction、prepareMppPullPayment、MppPullFailure、settleMppPullPayment、ほか 1 個。
// ============================================================
import { claimMppSignature, isMppSignatureUsed, isMppUnusedPrepaid, takeMppUnusedPrepaid } from "./ledger";
import { MPP_BLOCK_TIME_SLACK_MS, MPP_LANDING_GRACE_MS, MPP_RESEND_WINDOW_MS } from "./mpp-window";
import { ComputeBudgetProgram, PublicKey, VersionedTransaction } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@/lib/observatory/spl-token-lite";
import { SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import {
  createSolanaVerifyRpc,
  usdcOwnerDelta,
  type SolanaVerifyRpc,
} from "@/lib/observatory/settlement-verify-solana";
import { decodeBase64UrlJson } from "@/lib/observatory/mpp-payer";
import { verifyMppChallengeId, type MppSolanaRequest } from "./mpp-challenge";
import {
  PAID_CHECK_CHALLENGE_TTL_MS,
  paidCheckFeeSponsorMaxPriorityLamports,
  paidCheckMppFeeSponsorEnabled,
  paidCheckSolanaFeePayerKeypair,
  paidCheckSolanaFeePayerPublicKey,
} from "./config";

/** Each Solana RPC read gives up after this, so the request stays inside its time limit. */
export const SOLANA_RPC_TIMEOUT_MS = 8_000;

function withTimeout<T>(p: Promise<T>, ms = SOLANA_RPC_TIMEOUT_MS): Promise<T> {
  ms = Math.max(1, ms);
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("solana_rpc_timeout")), ms).unref?.()),
  ]);
}

export type MppCredential = {
  challenge: {
    id: string;
    realm: string;
    method: string;
    intent: string;
    request: string;
    expires: string;
  };
  payload: { type: string; signature?: string; transaction?: string };
};

export function parseMppCredentialHeader(header: string): MppCredential | { error: string } {
  const raw = header.startsWith("Payment ") ? header.slice("Payment ".length).trim() : header.trim();
  if (!raw) return { error: "payment_credential_empty" };
  try {
    const parsed = decodeBase64UrlJson(raw);
    const rec = parsed as Record<string, unknown>;
    const ch = rec.challenge as Record<string, unknown> | undefined;
    const pl = rec.payload as Record<string, unknown> | undefined;
    if (
      !ch ||
      typeof ch.id !== "string" ||
      typeof ch.realm !== "string" ||
      typeof ch.method !== "string" ||
      typeof ch.intent !== "string" ||
      typeof ch.request !== "string" ||
      typeof ch.expires !== "string" ||
      !pl ||
      typeof pl.type !== "string"
    ) {
      return { error: "payment_credential_shape" };
    }
    return { challenge: ch as MppCredential["challenge"], payload: pl as MppCredential["payload"] };
  } catch {
    return { error: "payment_credential_not_base64_json" };
  }
}

function parseRequest(requestB64: string): MppSolanaRequest | null {
  const raw = decodeBase64UrlJson(requestB64);
  const rec = raw as Record<string, unknown> | null;
  if (!rec || typeof rec.amount !== "string" || typeof rec.currency !== "string" || typeof rec.recipient !== "string") {
    return null;
  }
  return rec as MppSolanaRequest;
}

export type MppVerifyOk = {
  signature: string;
  payer: string;
  amount: string;
  recipient: string;
  network: string;
};

export type MppVerifyDeps = {
  secretKey: string;
  expectedAmount: string;
  expectedRecipient: string;
  rpc?: SolanaVerifyRpc | null;
  nowMs?: () => number;
  claimSignature?: typeof claimMppSignature;
  isSignatureUsed?: typeof isMppSignatureUsed;
  isUnusedPrepaid?: typeof isMppUnusedPrepaid;
  takeUnusedPrepaid?: typeof takeMppUnusedPrepaid;
};

/**
 * `expired`: past the challenge expiry. A landed payment still returns its answer for 24 hours.
 * `overdue`: past those 24 hours too. The tx is still read on chain, because a payer whose money
 * moved must not be asked to pay again.
 */
type CheckedCredential = { cred: MppCredential; expiresMs: number; expired: boolean; overdue: boolean };

/** Challenge id, expiry and terms. Shared by push and pull. */
async function checkCredential(
  header: string,
  deps: MppVerifyDeps,
  signatureOf: (payload: MppCredential["payload"]) => string | null,
): Promise<CheckedCredential | { error: string }> {
  const cred = parseMppCredentialHeader(header);
  if ("error" in cred) return cred;

  const now = deps.nowMs?.() ?? Date.now();
  const expiresMs = Date.parse(cred.challenge.expires);
  if (!Number.isFinite(expiresMs)) return { error: "challenge_expired" };
  const expired = expiresMs <= now;
  const overdue = expiresMs + MPP_RESEND_WINDOW_MS <= now;
  if (overdue) {
    const signature = signatureOf(cred.payload);
    const used = signature !== null && (await (deps.isSignatureUsed ?? isMppSignatureUsed)(signature).catch(() => false));
    if (used) return { error: "resend_window_over" };
  }

  if (
    !verifyMppChallengeId(
      deps.secretKey,
      cred.challenge.id,
      cred.challenge.realm,
      cred.challenge.method,
      cred.challenge.intent,
      cred.challenge.request,
      cred.challenge.expires,
    )
  ) {
    return { error: expired ? "challenge_expired" : "challenge_id_invalid" };
  }

  if (cred.challenge.method !== "solana" || cred.challenge.intent !== "charge") {
    return { error: "challenge_method_mismatch" };
  }

  const req = parseRequest(cred.challenge.request);
  if (!req) return { error: "request_invalid" };
  if (req.currency !== SOLANA_USDC_MINT) return { error: "mint_mismatch" };
  if (req.amount !== deps.expectedAmount) return { error: "amount_mismatch" };
  if (req.recipient !== deps.expectedRecipient) return { error: "recipient_mismatch" };

  try {
    getAssociatedTokenAddressSync(new PublicKey(SOLANA_USDC_MINT), new PublicKey(deps.expectedRecipient), true);
  } catch {
    return { error: "recipient_ata_invalid" };
  }
  return { cred, expiresMs, expired, overdue };
}

/** The chain's answer, for a credential whose challenge may have expired. */
function withExpiry(
  verified: MppVerifyOk | { error: string },
  expiresMs: number,
  overdue: boolean,
  deps: MppVerifyDeps,
): MppVerifyOk | { error: string } {
  if (!("error" in verified)) return overdue ? { error: "resend_window_over" } : verified;
  if (verified.error !== "tx_not_seen") return verified;
  // The chain has never seen this tx. Once the challenge is over, nothing was paid with it.
  const now = deps.nowMs?.() ?? Date.now();
  return { error: now > expiresMs + MPP_LANDING_GRACE_MS ? "challenge_expired" : "tx_not_confirmed" };
}

/** Read the landed tx and check amount, recipient and time. Shared by push and pull. */
async function verifyOnChain(
  signature: string,
  expiresMs: number,
  deps: MppVerifyDeps,
  rpc: SolanaVerifyRpc,
  commitment: "confirmed" | "finalized",
  readTimeoutMs = SOLANA_RPC_TIMEOUT_MS,
): Promise<MppVerifyOk | { error: string }> {
  try {
    const status = await withTimeout(rpc.getSignatureStatus(signature), readTimeoutMs);
    if (!status.value) return { error: "tx_not_seen" };
    if (status.value.err) return { error: "tx_failed" };
    const conf = status.value.confirmationStatus ?? "";
    if (conf !== "confirmed" && conf !== "finalized") {
        return { error: "tx_not_confirmed" };
    }

    const tx = await withTimeout(
      rpc.getTransaction(
        signature,
        commitment === "finalized" ? { maxSupportedTransactionVersion: 1 } : { maxSupportedTransactionVersion: 1, commitment },
      ),
      readTimeoutMs,
    );
    if (!tx?.meta) return { error: "tx_not_found" };
    if (tx.meta.err) return { error: "tx_failed" };

    // The tx must land after this challenge was issued, so an old transfer to the
    // recipient (made for another reason or another challenge) cannot buy an answer.
    const issuedMs = expiresMs - PAID_CHECK_CHALLENGE_TTL_MS;
    if (typeof tx.blockTime !== "number" || tx.blockTime * 1000 < issuedMs - MPP_BLOCK_TIME_SLACK_MS) {
        return { error: "tx_before_challenge" };
    }

    const pre = tx.meta.preTokenBalances ?? [];
    const post = tx.meta.postTokenBalances ?? [];
    const payee = usdcOwnerDelta(pre, post, deps.expectedRecipient, SOLANA_USDC_MINT);
    if (!payee.attributable || payee.received < BigInt(deps.expectedAmount)) {
        return { error: "amount_mismatch_on_chain" };
    }

    const transfers = tx.tokenTransfers ?? [];
    let matched = false;
    for (const t of transfers) {
      if (t.mint === SOLANA_USDC_MINT && t.amount === deps.expectedAmount) matched = true;
    }
    let payer: string | null = null;
    for (const row of post) {
      if (row.mint === SOLANA_USDC_MINT && row.owner && row.owner !== deps.expectedRecipient) {
        const d = usdcOwnerDelta(pre, post, row.owner, SOLANA_USDC_MINT);
        if (d.sent >= BigInt(deps.expectedAmount)) {
          payer = row.owner;
          break;
        }
      }
    }
    if (!payer) payer = "unknown";

    const landed: MppVerifyOk = {
      signature,
      payer,
      amount: deps.expectedAmount,
      recipient: deps.expectedRecipient,
      network: SOLANA_MAINNET_CAIP2,
    };
    // Enough USDC reached vet402, but no transfer in the tx has the exact amount. It buys no answer.
    // The money did arrive, so the caller keeps a refund row for what was received.
    if (transfers.length > 0 && !matched) {
      return { ...landed, amount: payee.received.toString(), error: "transfer_checked_mismatch" as const };
    }
    // A credential works for 24 hours after it expires, but only for a tx that landed while
    // its challenge was open. Otherwise one kept challenge would fit every later payment.
    // Checked after the amount and recipient: from here on the money did reach vet402.
    if (tx.blockTime * 1000 > expiresMs + MPP_BLOCK_TIME_SLACK_MS) {
      return { ...landed, error: "payment_landed_late" as const };
    }

    return landed;
  } catch {
    return { error: "solana_verify_failed" };
  }
}

export async function verifyMppPushPayment(header: string, deps: MppVerifyDeps): Promise<MppVerifyOk | { error: string }> {
  const checked = await checkCredential(header, deps, (payload) => payload.signature ?? null);
  if ("error" in checked) return checked;
  const { cred, expiresMs, overdue } = checked;

  if (cred.payload.type === "transaction") {
    return { error: "push_only" };
  }
  if (cred.payload.type !== "signature" || typeof cred.payload.signature !== "string" || cred.payload.signature.length < 8) {
    return { error: "signature_required" };
  }

  const signature = cred.payload.signature;
  const rpc = deps.rpc !== undefined ? deps.rpc : await createSolanaVerifyRpc();
  if (!rpc) {
    return { error: "solana_rpc_unconfigured" };
  }
  return withExpiry(await verifyOnChain(signature, expiresMs, deps, rpc, "finalized"), expiresMs, overdue, deps);
}

/** A signed Solana tx is at most 1232 bytes, about 1644 base64 characters. */
const MAX_PULL_TX_BASE64 = 2048;
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  return "1".repeat(zeros) + out;
}

/** `landedOnly`: the tx was used before, or the challenge expired. It is read on chain and never sent. */
export type MppPullPrepared = { signature: string; raw: Uint8Array; expiresMs: number; sponsored?: boolean; landedOnly?: boolean; overdue?: boolean };

const COMPUTE_BUDGET_PROGRAM = ComputeBudgetProgram.programId.toBase58();
const ASSOCIATED_TOKEN_PROGRAM = ASSOCIATED_TOKEN_PROGRAM_ID.toBase58();

function readU32LE(data: Uint8Array, offset: number): number {
  return Buffer.from(data.buffer, data.byteOffset + offset, 4).readUInt32LE(0);
}

function readU64LE(data: Uint8Array, offset: number): bigint {
  return Buffer.from(data.buffer, data.byteOffset + offset, 8).readBigUInt64LE(0);
}

/**
 * vet402 co-signs a pull tx that names our fee-payer as account 0. Returns signed bytes
 * or a `sponsored_tx_rejected:<reason>` error (no secrets in the string).
 */
export async function sponsorSignMppPullTransaction(
  tx: VersionedTransaction,
  expectedAmount: string,
  expectedRecipient: string,
): Promise<{ raw: Uint8Array } | { error: string }> {
  const sponsor = await paidCheckSolanaFeePayerKeypair();
  const sponsorAddr = sponsor?.publicKey.toBase58() ?? "";
  if (!sponsor) return { error: "sponsored_tx_rejected:sponsor_unavailable" };

  const msg = tx.message;
  // A v1 message (SIMD-0385) sets its priority fee in the message header, not in Compute
  // Budget instructions, so the fee cap below would not see it. We co-sign legacy and v0 only.
  if (msg.version !== "legacy" && msg.version !== 0) return { error: "sponsored_tx_rejected:transaction_version" };
  const keys = msg.staticAccountKeys.map((k) => k.toBase58());
  if (keys[0] !== sponsorAddr) return { error: "sponsored_tx_rejected:fee_payer_mismatch" };

  if ("addressTableLookups" in msg && (msg.addressTableLookups?.length ?? 0) > 0) {
    return { error: "sponsored_tx_rejected:address_lookup_tables" };
  }

  const { numRequiredSignatures } = msg.header;
  if (numRequiredSignatures > 2) return { error: "sponsored_tx_rejected:too_many_signers" };
  if (numRequiredSignatures < 1) return { error: "sponsored_tx_rejected:signer_header" };
  if (tx.signatures.length !== numRequiredSignatures) return { error: "sponsored_tx_rejected:signature_slots" };

  for (const ix of msg.compiledInstructions) {
    for (const ai of ix.accountKeyIndexes) {
      if (ai === 0) return { error: "sponsored_tx_rejected:fee_payer_in_instruction" };
    }
    const program = keys[ix.programIdIndex];
    if (program === ASSOCIATED_TOKEN_PROGRAM) return { error: "sponsored_tx_rejected:associated_token_instruction" };
    if (program !== COMPUTE_BUDGET_PROGRAM && program !== TOKEN_PROGRAM_ID.toBase58()) {
      return { error: "sponsored_tx_rejected:unauthorized_program" };
    }
  }

  let limitSet = 0;
  let priceSet = 0;
  let computeLimit = 0;
  let computePrice = 0n;
  let tokenTransfers = 0;
  const recipientAta = getAssociatedTokenAddressSync(
    new PublicKey(SOLANA_USDC_MINT),
    new PublicKey(expectedRecipient),
    true,
  ).toBase58();

  for (const ix of msg.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    const data = ix.data;
    if (program === COMPUTE_BUDGET_PROGRAM) {
      if (data.length < 1) return { error: "sponsored_tx_rejected:compute_budget_shape" };
      if (data[0] === 2) {
        if (data.length < 5) return { error: "sponsored_tx_rejected:compute_budget_shape" };
        limitSet++;
        computeLimit = readU32LE(data, 1);
      } else if (data[0] === 3) {
        if (data.length < 9) return { error: "sponsored_tx_rejected:compute_budget_shape" };
        priceSet++;
        computePrice = readU64LE(data, 1);
      } else {
        return { error: "sponsored_tx_rejected:compute_budget_opcode" };
      }
      continue;
    }
    tokenTransfers++;
    if (data.length < 10 || data[0] !== 12) return { error: "sponsored_tx_rejected:transfer_not_checked" };
    const amount = readU64LE(data, 1);
    const decimals = data[9];
    if (amount !== BigInt(expectedAmount)) return { error: "sponsored_tx_rejected:amount_mismatch" };
    if (decimals !== 6) return { error: "sponsored_tx_rejected:decimals_mismatch" };
    const accounts = ix.accountKeyIndexes.map((i) => keys[i]!);
    if (accounts[1] !== SOLANA_USDC_MINT) return { error: "sponsored_tx_rejected:mint_mismatch" };
    if (accounts[2] !== recipientAta) return { error: "sponsored_tx_rejected:destination_mismatch" };
    if (accounts[3] === sponsorAddr) return { error: "sponsored_tx_rejected:authority_is_fee_payer" };
  }

  if (tokenTransfers !== 1) return { error: "sponsored_tx_rejected:token_instruction_count" };
  if (limitSet > 1 || priceSet > 1) return { error: "sponsored_tx_rejected:compute_budget_duplicate" };

  // The priority fee is unit price x compute units. Without SetComputeUnitLimit the
  // runtime picks a default, so bound it by the per-transaction maximum instead of
  // skipping the check (2026-11-30 review: price-only transactions drained the fee key).
  if (priceSet === 1) {
    const units = limitSet === 1 ? BigInt(computeLimit) : MAX_COMPUTE_UNITS_PER_TX;
    const priority = (computePrice * units + 999_999n) / 1_000_000n;
    if (priority > BigInt(paidCheckFeeSponsorMaxPriorityLamports())) {
      return { error: "sponsored_tx_rejected:priority_fee_too_high" };
    }
  }

  if (numRequiredSignatures !== 2) return { error: "sponsored_tx_rejected:signer_count" };
  if (tx.signatures[0]!.some((b) => b !== 0)) return { error: "sponsored_tx_rejected:fee_payer_presigned" };
  for (let i = 1; i < numRequiredSignatures; i++) {
    if (tx.signatures[i]!.every((b) => b === 0)) return { error: "sponsored_tx_rejected:payer_not_signed" };
  }

  await tx.sign([sponsor]);
  return { raw: tx.serialize() };
}

/**
 * Pull mode (2026-11-30): the payer signed a transfer and vet402 broadcasts it.
 * Nothing is sent here. The handler broadcasts only after the answer is ready,
 * so a URL with no record never moves the payer's money.
 */
/** Solana's per-transaction compute unit ceiling. */
const MAX_COMPUTE_UNITS_PER_TX = 1_400_000n;

export async function prepareMppPullPayment(header: string, deps: MppVerifyDeps): Promise<MppPullPrepared | { error: string }> {
  const checked = await checkCredential(header, deps, (payload) => landedSignatureOf(payload.transaction));
  if ("error" in checked) return checked;
  const { cred, expiresMs, expired, overdue } = checked;
  // Unreadable counts as not used: sending a landed tx again moves nothing, and the claim still decides.
  const landedOnly = async (signature: string) =>
    expired || (await (deps.isSignatureUsed ?? isMppSignatureUsed)(signature).catch(() => false));
  if (cred.payload.type !== "transaction" || typeof cred.payload.transaction !== "string") {
    return { error: "transaction_required" };
  }
  const b64 = cred.payload.transaction.trim();
  if (b64.length === 0 || b64.length > MAX_PULL_TX_BASE64 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) {
    return { error: "transaction_invalid" };
  }
  let tx: VersionedTransaction;
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(Buffer.from(b64.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
    tx = VersionedTransaction.deserialize(raw);
  } catch {
    return { error: "transaction_invalid" };
  }

  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const sponsorPk = await paidCheckSolanaFeePayerPublicKey();
  const wantsSponsor = sponsorPk !== null && keys[0] === sponsorPk && paidCheckMppFeeSponsorEnabled();

  if (wantsSponsor) {
    const signed = await sponsorSignMppPullTransaction(tx, deps.expectedAmount, deps.expectedRecipient);
    if ("error" in signed) return signed;
    raw = signed.raw;
    tx = VersionedTransaction.deserialize(raw);
    const signature = base58Encode(tx.signatures[0]!);
    return { signature, raw, expiresMs, sponsored: true, landedOnly: await landedOnly(signature), overdue };
  }

  // vet402 does not pay fees or co-sign, so every required signature must be there.
  const required = tx.message.header.numRequiredSignatures;
  if (required < 1 || tx.signatures.length !== required || tx.signatures.some((sig) => sig.every((b) => b === 0))) {
    return { error: "transaction_not_signed" };
  }
  // The tx must name the token program and the recipient's USDC account. The
  // amount and recipient are read again from the chain after it lands.
  const recipientAta = getAssociatedTokenAddressSync(
    new PublicKey(SOLANA_USDC_MINT),
    new PublicKey(deps.expectedRecipient),
    true,
  ).toBase58();
  if (!keys.includes(TOKEN_PROGRAM_ID.toBase58()) || !keys.includes(recipientAta)) {
    return { error: "transaction_not_a_usdc_transfer" };
  }
  const signature = base58Encode(tx.signatures[0]!);
  return { signature, raw, expiresMs, sponsored: false, landedOnly: await landedOnly(signature), overdue };
}

/** The signature of a fully signed pull tx, or null. A sponsored one has no signature of its own yet. */
function landedSignatureOf(transaction: string | undefined): string | null {
  try {
    const tx = VersionedTransaction.deserialize(
      new Uint8Array(Buffer.from((transaction ?? "").replace(/-/g, "+").replace(/_/g, "/"), "base64")),
    );
    const first = tx.signatures[0];
    return first && first.some((b) => b !== 0) ? base58Encode(first) : null;
  } catch {
    return null;
  }
}

/** Pull, `landedOnly`: check the landed tx without sending it. */
export async function verifyLandedMppPull(prepared: MppPullPrepared, deps: MppVerifyDeps): Promise<MppVerifyOk | { error: string }> {
  const rpc = deps.rpc !== undefined ? deps.rpc : await createSolanaVerifyRpc();
  if (!rpc) return { error: "solana_rpc_unconfigured" };
  const verified = await verifyOnChain(prepared.signature, prepared.expiresMs, deps, rpc, "confirmed");
  return withExpiry(verified, prepared.expiresMs, prepared.overdue === true, deps);
}

/**
 * How a pull settle ended without a checked payment. `retryable` means the same
 * credential can be sent again: nothing was claimed, and the tx may still land.
 * `landed`: the money reached vet402 and the tx buys no answer. The caller keeps a refund row.
 */
export type MppPullFailure = { error: string; retryable: boolean; landed?: MppVerifyOk };

/** On-chain results that will not change on a retry. */
const FINAL_VERIFY_ERRORS = new Set([
  "amount_mismatch_on_chain",
  "transfer_checked_mismatch",
  "tx_before_challenge",
  "payment_landed_late",
  "tx_failed",
]);

/**
 * Broadcast the prepared tx, wait for "confirmed", then run the same on-chain
 * checks as push. Nothing is claimed here, so a retry with the same credential
 * can finish a payment that landed after an earlier request gave up. A send
 * error is not final by itself: a resent tx that already landed fails preflight
 * as "already processed", and the status read below still finds it.
 * `deadlineMs` is a wall-clock time from `deps.nowMs`. Every RPC read is cut to
 * the time left.
 */
export async function settleMppPullPayment(
  prepared: MppPullPrepared,
  deps: MppVerifyDeps,
  deadlineMs: number,
  pollMs = 500,
): Promise<MppVerifyOk | MppPullFailure> {
  const now = () => deps.nowMs?.() ?? Date.now();
  const left = () => Math.min(SOLANA_RPC_TIMEOUT_MS, deadlineMs - now());
  const rpc = deps.rpc !== undefined ? deps.rpc : await createSolanaVerifyRpc();
  if (!rpc?.sendRawTransaction) return { error: "solana_rpc_unconfigured", retryable: false };
  // Only a refused send (preflight error) counts. A send that timed out may still land.
  let sendFailed = false;
  try {
    await withTimeout(rpc.sendRawTransaction(prepared.raw), left());
  } catch (err) {
    sendFailed = !(err instanceof Error && err.message === "solana_rpc_timeout");
  }
  for (;;) {
    let conf = "";
    let seen = false;
    try {
      const status = await withTimeout(rpc.getSignatureStatus(prepared.signature), left());
      if (status.value?.err) return { error: "tx_failed", retryable: false };
      seen = status.value !== null;
      conf = status.value?.confirmationStatus ?? "";
    } catch {
      /* keep polling until the deadline */
    }
    if (conf === "confirmed" || conf === "finalized") break;
    // Preflight refused it (no funds, stale blockhash) and the chain has never seen it.
    if (sendFailed && !seen) return { error: "broadcast_failed", retryable: false };
    if (now() + pollMs >= deadlineMs) return { error: "tx_not_confirmed_yet", retryable: true };
    await new Promise((r) => setTimeout(r, pollMs));
  }
  for (;;) {
    const verified = await verifyOnChain(prepared.signature, prepared.expiresMs, deps, rpc, "confirmed", left());
    if (!("error" in verified)) return verified;
    if (FINAL_VERIFY_ERRORS.has(verified.error)) {
      const { error, ...landed } = verified;
      return { error, retryable: false, ...("signature" in landed ? { landed: landed as MppVerifyOk } : {}) };
    }
    // A read right after "confirmed" can miss the tx on a lagging node. Try again while time is left.
    if (now() + pollMs >= deadlineMs) return { error: verified.error, retryable: true };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
