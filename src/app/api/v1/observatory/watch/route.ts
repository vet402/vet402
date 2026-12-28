import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { authorizeApiRequest, refundRateLimitUnits, withRateLimitHeaders } from "@/lib/api/guard";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { x402Endpoints, x402PayeeWatchers } from "@/lib/db/schema";
import { isValidAddress } from "@/lib/chain/client";
import {
  legacyObservatoryWatchMessage,
  matchSignatureForm,
  observatoryWatchMessage,
} from "@/lib/verify-message";
import { logServerErrorSafe, logServerWarnSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { MAX_OBSERVATORY_WATCH_CLAIMS_PER_KEY } from "@/lib/billing/key-feature-limits";
import { withKeyedUsage } from "@/lib/api/client-usage-keyed";
import { errorBody } from "@/lib/api/error-body";

/**
 * Observatory watch registration (design §6.1) — the claim join.
 *
 * GET  ?wallet=0x… — preview: the canonical message to sign, plus the
 *                    endpoints currently paying that wallet (what you would
 *                    be claiming). Authenticated: the message binds THIS key.
 * POST {wallet, signature} — register. Two independent proofs meet here:
 *                    the api key authenticates the subscriber, the EIP-191
 *                    signature proves control of the receiving wallet (the
 *                    same gate verified payees pass). Only then do
 *                    `endpoint.delisted` events for endpoints paying that
 *                    wallet flow to the key's webhooks.
 * DELETE {wallet}  — unregister (owner-scoped: only this key's row).
 */

const postSchema = z.object({
  wallet: z.string(),
  signature: z.string().max(4000),
});

const deleteSchema = z.object({ wallet: z.string() });

// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

async function handleGET(request: NextRequest) {
  const auth = await authorizeApiRequest(request, 1);
  if (!auth.ok) return auth.error;

  const wallet = request.nextUrl.searchParams.get("wallet") ?? "";
  if (!isValidAddress(wallet)) {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_wallet_address", message: "wallet must be a 0x address with 40 hex characters. Example: 0x1111111111111111111111111111111111111111" }), { status: 400 }),
      auth.ctx.rateLimit,
    );
  }
  const normalized = wallet.toLowerCase();

  let claimedEndpoints: { resourceKey: string; status: string }[] = [];
  try {
    const db = getDb();
    if (db) {
      claimedEndpoints = await db
        .select({ resourceKey: x402Endpoints.resourceKey, status: x402Endpoints.status })
        .from(x402Endpoints)
        .where(eq(x402Endpoints.payTo, normalized))
        .limit(100);
    }
  } catch (error) {
    if (isMissingSchemaError(error)) {
      // Migration not applied yet: behave like an empty preview, not a 500.
    } else {
      logServerErrorSafe("observatory_watch_get", error);
      void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
      return withRateLimitHeaders(
        NextResponse.json(
          errorBody({
            message: observatoryWatchMessage(normalized, auth.ctx.apiKeyId),
            endpointsPayingThisWallet: [],
            error: "service_unavailable",
          }),
          { status: 503 },
        ),
        auth.ctx.rateLimit,
      );
    }
  }

  return withRateLimitHeaders(
    NextResponse.json({
      message: observatoryWatchMessage(normalized, auth.ctx.apiKeyId),
      endpointsPayingThisWallet: claimedEndpoints,
    }),
    auth.ctx.rateLimit,
  );
}

async function handlePOST(request: NextRequest) {
  const auth = await authorizeApiRequest(request, 1);
  if (!auth.ok) return auth.error;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_request", message: "The body must be a JSON object with wallet and signature. GET /api/v1/observatory/watch?wallet=<0x address> returns the message to sign." }), { status: 400 }),
      auth.ctx.rateLimit,
    );
  }
  const parsed = postSchema.safeParse(json);
  if (!parsed.success) {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_request", message: "details names the fields that did not pass. The body needs wallet and signature.", details: parsed.error.flatten() }), { status: 400 }),
      auth.ctx.rateLimit,
    );
  }
  const { wallet, signature } = parsed.data;
  if (!isValidAddress(wallet)) {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_wallet_address", message: "wallet must be a 0x address with 40 hex characters. Example: 0x1111111111111111111111111111111111111111" }), { status: 400 }),
      auth.ctx.rateLimit,
    );
  }
  const normalized = wallet.toLowerCase();

  // Proof of wallet control: EIP-191 signature over the canonical message
  // binding wallet AND this api key. A signature for another key is invalid
  // here by construction — replaying it cannot route someone else's alerts.
  // 2026-09-05 (S-6): the message now leads with `vet402.com — …` and carries a
  // domain line. The pre-2026-09-05 text is accepted until
  // LEGACY_MESSAGE_ACCEPT_UNTIL, then refused by name.
  const { matched } = await matchSignatureForm({
    address: normalized,
    signature,
    current: observatoryWatchMessage(normalized, auth.ctx.apiKeyId),
    legacy: legacyObservatoryWatchMessage(normalized, auth.ctx.apiKeyId),
  });
  if (matched === "legacy_expired") {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "signature_message_legacy_expired", message: "That message form is no longer accepted. Get the message again from GET /api/v1/observatory/watch?wallet=<0x address> and sign it." }), { status: 401 }),
      auth.ctx.rateLimit,
    );
  }
  if (matched === "none") {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_signature", message: "The signature does not match. Sign the message from GET /api/v1/observatory/watch?wallet=<0x address>, read with this same API key." }), { status: 401 }),
      auth.ctx.rateLimit,
    );
  }
  const legacyMessage = matched === "legacy";
  if (legacyMessage) {
    logServerWarnSafe("observatory_watch_legacy_message", `apiKeyId=${auth.ctx.apiKeyId}`);
  }

  const db = getDb();
  if (!db) {
    void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "service_unavailable", message: "vet402 could not reach its store. Send the same request again in 30 seconds." }), { status: 503 }),
      auth.ctx.rateLimit,
    );
  }

  let existing: { id: string }[];
  try {
    existing = await db
      .select({ id: x402PayeeWatchers.id })
      .from(x402PayeeWatchers)
      .where(eq(x402PayeeWatchers.apiKeyId, auth.ctx.apiKeyId));
  } catch (error) {
    if (isMissingSchemaError(error)) {
      void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
      return withRateLimitHeaders(
        NextResponse.json(errorBody({ error: "service_unavailable", message: "vet402 could not reach its store. Send the same request again in 30 seconds." }), { status: 503 }),
        auth.ctx.rateLimit,
      );
    }
    logServerErrorSafe("observatory_watch_register_select", error);
    void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "internal_error", message: "vet402 failed to complete this. Send the same request again in 30 seconds." }), { status: 500 }),
      auth.ctx.rateLimit,
    );
  }

  if (existing.length >= MAX_OBSERVATORY_WATCH_CLAIMS_PER_KEY) {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "watcher_limit_reached", message: "This key already watches the maximum number of wallets. Remove one with DELETE /api/v1/observatory/watch first.", limit: MAX_OBSERVATORY_WATCH_CLAIMS_PER_KEY }), { status: 409 }),
      auth.ctx.rateLimit,
    );
  }

  try {
    await db
      .insert(x402PayeeWatchers)
      .values({ wallet: normalized, apiKeyId: auth.ctx.apiKeyId })
      .onConflictDoNothing();

    return withRateLimitHeaders(
      NextResponse.json({
        ok: true,
        wallet: normalized,
        note: "endpoint.delisted events for endpoints paying this wallet will be delivered to this key's webhooks subscribed to that event.",
        // Present only while the pre-2026-09-05 message form is still accepted.
        ...(legacyMessage ? { legacy_message: true } : {}),
      }),
      auth.ctx.rateLimit,
    );
  } catch (error) {
    if (isMissingSchemaError(error)) {
      // D-1=A（2026-12-12 オーナー決定）: insert 後の失敗は返金しない
      return withRateLimitHeaders(
        NextResponse.json(errorBody({ error: "service_unavailable", message: "vet402 could not reach its store. Send the same request again in 30 seconds." }), { status: 503 }),
        auth.ctx.rateLimit,
      );
    }
    logServerErrorSafe("observatory_watch_register", error);
    // D-1=A（2026-12-12 オーナー決定）: insert 後の失敗は返金しない
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "internal_error", message: "vet402 failed to complete this. Send the same request again in 30 seconds." }), { status: 500 }),
      auth.ctx.rateLimit,
    );
  }
}

async function handleDELETE(request: NextRequest) {
  const auth = await authorizeApiRequest(request, 1);
  if (!auth.ok) return auth.error;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_request", message: 'The body must be a JSON object with wallet. Example: {"wallet":"0x1111111111111111111111111111111111111111"}' }), { status: 400 }),
      auth.ctx.rateLimit,
    );
  }
  const parsed = deleteSchema.safeParse(json);
  if (!parsed.success || !isValidAddress(parsed.data.wallet)) {
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "invalid_request", message: 'The body must be a JSON object with wallet. Example: {"wallet":"0x1111111111111111111111111111111111111111"}' }), { status: 400 }),
      auth.ctx.rateLimit,
    );
  }

  const db = getDb();
  if (!db) {
    void refundRateLimitUnits(auth.ctx, 1, auth.ctx.rateLimit);
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "service_unavailable", message: "vet402 could not reach its store. Send the same request again in 30 seconds." }), { status: 503 }),
      auth.ctx.rateLimit,
    );
  }

  try {
    // Owner-scoped delete: the key can only remove its own claim.
    await db
      .delete(x402PayeeWatchers)
      .where(
        and(
          eq(x402PayeeWatchers.wallet, parsed.data.wallet.toLowerCase()),
          eq(x402PayeeWatchers.apiKeyId, auth.ctx.apiKeyId),
        ),
      );
    return withRateLimitHeaders(NextResponse.json({ ok: true }), auth.ctx.rateLimit);
  } catch (error) {
    if (isMissingSchemaError(error)) {
      // D-1=A: 書き込み後の失敗は返金しない（二重処理を避ける）
      return withRateLimitHeaders(
        NextResponse.json(errorBody({ error: "service_unavailable", message: "vet402 could not reach its store. Send the same request again in 30 seconds." }), { status: 503 }),
        auth.ctx.rateLimit,
      );
    }
    logServerErrorSafe("observatory_watch_delete", error);
    // D-1=A: 書き込み後の失敗は返金しない（二重処理を避ける）
    return withRateLimitHeaders(
      NextResponse.json(errorBody({ error: "internal_error", message: "vet402 failed to complete this. Send the same request again in 30 seconds." }), { status: 500 }),
      auth.ctx.rateLimit,
    );
  }
}
// 2026-12-14: 有効な鍵で 2xx を返した呼び出しを client_usage_keyed_daily に数える（応答は変えない）。
export const GET = withKeyedUsage("rest:observatory-watch", handleGET);
export const POST = withKeyedUsage("rest:observatory-watch", handlePOST);
export const DELETE = withKeyedUsage("rest:observatory-watch", handleDELETE);

const __disallowed = exportDisallowedMethodHandlers(["GET", "POST", "DELETE"]);
export const { PUT, PATCH, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
