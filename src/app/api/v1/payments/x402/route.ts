import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  applyRateLimit,
  authenticateApiRequest,
  withRateLimitHeaders,
} from "@/lib/api/guard";
import { isValidAddress } from "@/lib/chain/client";
import { verifyX402Ownership, verifyX402PaymentOnChain } from "@/lib/chain/x402-verify";
import { recordX402Payment } from "@/lib/db/x402-payments";
import { invalidateScoreCacheForListChange } from "@/lib/scoring/cache-invalidation";
import { invalidatePayeeScoreCache } from "@/lib/scoring/payee-engine";
import { logServerErrorSafe, logServerWarnSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers } from "@/lib/api/method-not-allowed";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";

const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;

const bodySchema = z.object({
  wallet: z.string().min(1),
  txHash: z.string().min(1),
  amount: z.string().max(78).optional(),
  network: z.string().max(32).optional(),
  resource: z.string().max(512).optional(),
  /**
   * vet402 2026-08-13 — proof of control. An EIP-191 signature by `wallet`
   * over the canonical attestation message (see x402AttestationMessage). Its
   * presence and validity decides ownership_verified, which decides whether the
   * row counts toward any score. Optional for backward compatibility: an
   * unsigned write-back is still recorded, just never scored.
   */
  signature: z.string().max(4000).optional(),
});

/**
 * POST /api/v1/payments/x402
 *
 * Provider write-back after x402 payment verification.
 * Idempotent on txHash. Weights into trust score (SCORE_WEIGHTS.x402) — but
 * ONLY when the caller proves control of `wallet` with a valid EIP-191
 * signature (ownership_verified). Without it the row is stored and returned
 * with ownershipVerified=false, and getX402PaymentStats/getPayeeStats exclude
 * it, so posting a stranger's real transfer cannot move that stranger's score.
 */
// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handlePOST(request: NextRequest) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.error;

  const limited = await applyRateLimit(auth.ctx, 1);
  if (!limited.ok) return limited.error;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { wallet, txHash, amount, network, resource, signature } = parsed.data;

  if (!isValidAddress(wallet)) {
    return NextResponse.json({ error: "invalid_wallet_address" }, { status: 400 });
  }
  if (!TX_HASH_RE.test(txHash)) {
    return NextResponse.json({ error: "invalid_tx_hash" }, { status: 400 });
  }

  const resolvedNetwork = network ?? "base";

  // Anyone can POST a well-formed wallet + regex-shaped txHash; without an
  // on-chain check that would be enough to fabricate settlement history for
  // an arbitrary wallet. Verify the tx is real, succeeded, and is actually
  // attributable to the claimed wallet before it can influence trust scores.
  // Fail-closed: any RPC failure or mismatch is rejected, never recorded.
  const verification = await verifyX402PaymentOnChain(
    txHash as `0x${string}`,
    wallet,
    resolvedNetwork,
    amount ?? null,
  );
  if (!verification.ok) {
    return NextResponse.json(
      { error: "attestation_unverifiable", reason: verification.reason },
      { status: 422 },
    );
  }

  // Proof of control (vet402 2026-08-13). A valid EIP-191 signature by `wallet`
  // over the tx-specific attestation message binds THIS write-back to the
  // wallet's controller. Without it, the row is recorded but ownership_verified
  // stays false and it never counts toward a score. Verified separately from
  // the on-chain checks so an invalid signature does not lose a real
  // settlement — it just leaves it unscored (recorded, not rewarded).
  //
  // 2026-09-05 (S-6): the message now names vet402.com. A signature over the
  // pre-2026-09-05 text still counts as ownership until
  // LEGACY_MESSAGE_ACCEPT_UNTIL, and says so in the response and the log, so
  // the migration is measured rather than assumed. After that date the old
  // text stops proving anything — the row is still recorded, just unscored.
  const ownership = await verifyX402Ownership(wallet, txHash, signature);
  const ownershipVerified = ownership.verified;
  if (ownership.legacy) {
    logServerWarnSafe("x402_attestation_legacy_message", `wallet=${wallet.toLowerCase()}`);
  }
  if (ownership.legacyExpired) {
    logServerWarnSafe("x402_attestation_legacy_expired", `wallet=${wallet.toLowerCase()}`);
  }

  try {
    const result = await recordX402Payment({
      wallet,
      txHash,
      amount: amount ?? null,
      apiKeyId: auth.ctx.apiKeyId,
      network: resolvedNetwork,
      resource: resource ?? null,
      payee: verification.payee,
      // 2026-08-05: what the chain said, alongside what the caller said. The
      // declared `amount` is kept as-is for the caller's own reconciliation;
      // `onchainAmount` is the authoritative figure and `amountVerified`
      // states plainly whether the two agree.
      onchainAmount: verification.settlement.onChainAmount,
      token: verification.settlement.token,
      amountVerified: verification.amountVerified,
      // The authoritative day axis for uniqueDays, and the ownership gate.
      blockTimestamp: verification.blockTimestamp,
      ownershipVerified,
    });

    if (result.created) {
      void invalidateScoreCacheForListChange(wallet).catch((error) =>
        logServerErrorSafe("x402_cache_invalidate", error),
      );
      if (verification.payee) {
        invalidatePayeeScoreCache(verification.payee);
      }
    }

    return withRateLimitHeaders(
      NextResponse.json(
        {
          ok: true,
          created: result.created,
          id: result.id,
          wallet: wallet.toLowerCase(),
          txHash: txHash.toLowerCase(),
          payee: verification.payee,
          // Told plainly: a write-back that did not prove ownership is stored
          // but will not count toward this wallet's score. The caller finds
          // that out now, from us, not from a score that never moves.
          ownershipVerified,
          // Present only while the old message form is still being signed —
          // an integrator's cue to move to the message GET /payees/verify and
          // the docs now hand out, before LEGACY_MESSAGE_ACCEPT_UNTIL.
          ...(ownership.legacy ? { legacyMessage: true } : {}),
          ...(ownership.legacyExpired ? { legacyMessageExpired: true } : {}),
          // Surfaced rather than hidden: a caller whose declared amount did
          // not match the chain should find that out from us, immediately,
          // and not from a reconciliation weeks later.
          amountVerified: verification.amountVerified,
          onChainAmount: verification.settlement.onChainAmount,
          token: verification.settlement.token,
          ...(verification.amountMismatch
            ? { amountMismatch: verification.amountMismatch }
            : {}),
        },
        { status: result.created ? 201 : 200 },
      ),
      limited.rateLimit,
    );
  } catch (error) {
    logServerErrorSafe("x402_payment_ingest", error);
    // D-1=A（2026-12-12 オーナー決定）: 書く前と書いた後の失敗が同じ分岐に来るので返金しない
    return NextResponse.json({ error: "payment_ingest_unavailable" }, { status: 503 });
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const POST = withKeyedUsage("rest:payments-x402", handlePOST);

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
