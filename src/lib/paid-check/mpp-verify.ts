import { claimMppSignature, isMppSignatureUsed, releaseMppSignature } from "./ledger";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@/lib/observatory/spl-token-lite";
import { SOLANA_MAINNET_CAIP2, SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import {
  createSolanaVerifyRpc,
  usdcOwnerDelta,
  type SolanaVerifyRpc,
} from "@/lib/observatory/settlement-verify-solana";
import { decodeBase64UrlJson } from "@/lib/observatory/mpp-payer";
import { verifyMppChallengeId, type MppSolanaRequest } from "./mpp-challenge";
import { PAID_CHECK_CHALLENGE_TTL_MS } from "./config";

/** Clock slack between our server and the Solana block time. */
const BLOCK_TIME_SLACK_MS = 60_000;
/** Each Solana RPC read gives up after this, so the request stays inside its time limit. */
export const SOLANA_RPC_TIMEOUT_MS = 8_000;

function withTimeout<T>(p: Promise<T>, ms = SOLANA_RPC_TIMEOUT_MS): Promise<T> {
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
  /** Read-only check before any RPC read. The claim after the answer still decides. */
  isSignatureUsed?: typeof isMppSignatureUsed;
  releaseSignature?: typeof releaseMppSignature;
};

export async function verifyMppPushPayment(header: string, deps: MppVerifyDeps): Promise<MppVerifyOk | { error: string }> {
  const cred = parseMppCredentialHeader(header);
  if ("error" in cred) return cred;

  const now = deps.nowMs?.() ?? Date.now();
  const expiresMs = Date.parse(cred.challenge.expires);
  if (!Number.isFinite(expiresMs) || expiresMs <= now) return { error: "challenge_expired" };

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
    return { error: "challenge_id_invalid" };
  }

  if (cred.challenge.method !== "solana" || cred.challenge.intent !== "charge") {
    return { error: "challenge_method_mismatch" };
  }

  const req = parseRequest(cred.challenge.request);
  if (!req) return { error: "request_invalid" };
  if (req.currency !== SOLANA_USDC_MINT) return { error: "mint_mismatch" };
  if (req.amount !== deps.expectedAmount) return { error: "amount_mismatch" };
  if (req.recipient !== deps.expectedRecipient) return { error: "recipient_mismatch" };

  if (cred.payload.type === "transaction") {
    return { error: "push_only" };
  }
  if (cred.payload.type !== "signature" || typeof cred.payload.signature !== "string" || cred.payload.signature.length < 8) {
    return { error: "signature_required" };
  }

  const signature = cred.payload.signature;
  // A replayed signature is refused before two RPC reads and an answer are spent on it.
  try {
    if (await (deps.isSignatureUsed ?? isMppSignatureUsed)(signature)) return { error: "signature_reused" };
  } catch {
    /* unreadable: fall through, the claim after the answer still refuses a reuse */
  }

  const rpc = deps.rpc !== undefined ? deps.rpc : await createSolanaVerifyRpc();
  if (!rpc) {
    return { error: "solana_rpc_unconfigured" };
  }

  try {
    getAssociatedTokenAddressSync(new PublicKey(SOLANA_USDC_MINT), new PublicKey(deps.expectedRecipient), true);
  } catch {
    return { error: "recipient_ata_invalid" };
  }

  try {
    const status = await withTimeout(rpc.getSignatureStatus(signature));
    if (!status.value || status.value.err) {
        return { error: "tx_not_confirmed" };
    }
    const conf = status.value.confirmationStatus ?? "";
    if (conf !== "confirmed" && conf !== "finalized") {
        return { error: "tx_not_confirmed" };
    }

    const tx = await withTimeout(rpc.getTransaction(signature, { maxSupportedTransactionVersion: 0 }));
    if (!tx?.meta || tx.meta.err) {
        return { error: "tx_not_found" };
    }

    // The tx must land after this challenge was issued, so an old transfer to the
    // recipient (made for another reason or another challenge) cannot buy an answer.
    const issuedMs = expiresMs - PAID_CHECK_CHALLENGE_TTL_MS;
    if (typeof tx.blockTime !== "number" || tx.blockTime * 1000 < issuedMs - BLOCK_TIME_SLACK_MS) {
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
    if (transfers.length > 0 && !matched) {
        return { error: "transfer_checked_mismatch" };
    }

    let payer: string | null = null;
    for (const t of transfers) {
      if (t.mint === SOLANA_USDC_MINT && t.amount === deps.expectedAmount) {
        payer = null;
        break;
      }
    }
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

    return {
      signature,
      payer,
      amount: deps.expectedAmount,
      recipient: deps.expectedRecipient,
      network: SOLANA_MAINNET_CAIP2,
    };
  } catch {
    return { error: "solana_verify_failed" };
  }
}

export { releaseMppSignature };