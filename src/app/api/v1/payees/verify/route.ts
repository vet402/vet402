import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getClientIp } from "@/lib/api/client-ip";
import { consumeIpRateLimit, ipRateLimitHeaders } from "@/lib/api/ip-rate-limit";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { writePayeeVerification } from "@/lib/db/verify-writers";
import { isValidAddress } from "@/lib/chain/client";
import { logServerErrorSafe, logServerWarnSafe } from "@/lib/util/log-safe";
// 2026-08-14: isCanonicalName/NAME_MAX_LENGTH moved to @/lib/validation and
// payeeMessage to @/lib/verify-message so this route file no longer exports a
// shared helper (Next 16 route-type contract — a route may only export handlers).
import { isCanonicalName } from "@/lib/validation/canonical-name";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import {
  isSafeBoundUrl,
  isValidIssuedAt,
  legacyPayeeMessage,
  matchSignatureForm,
  payeeMessage,
} from "@/lib/verify-message";
import { errorBody, RATE_LIMITED_MESSAGE } from "@/lib/api/error-body";

// N-16 — payee self-verification. Sign the canonical message (payeeMessage,
// @/lib/verify-message) with the payee wallet; a valid signature IS the proof of
// control (EIP-191 via viem — EOA wallets only). No API key required:
// registering yourself as a payee should have zero friction, and the
// signature requirement is the anti-abuse gate.

const schema = z.object({
  wallet: z.string(),
  // Canonical name enforced at the schema layer: single-line, trimmed, no
  // control chars, <= NAME_MAX_LENGTH. See isCanonicalName above for why.
  name: z.string().refine(isCanonicalName, { message: "invalid_name" }),
  url: z.string().url().max(200).optional(),
  // 2026-08-18 (audit residual): the exact `issued` the caller signed. Required
  // on writes so every registration carries a freshness timestamp; the GET
  // preview mints one. Signatures without it (legacy shape) are refused.
  issued: z.string().refine(isValidIssuedAt, { message: "invalid_issued_at" }),
  signature: z.string().max(4000),
});

// How far a client-supplied `issued` may drift from server time. Bounds both
// directions: too old is a replayed stale signature, too far in the future
// would let a signer "lock" the row against real future updates under the
// monotonic guard below.
const ISSUED_WINDOW_MS = 10 * 60_000;

// Key-less path rate limits (item 1). The write path (POST) is stricter than
// the read/preview path (GET), and POST additionally caps per-wallet churn so
// one wallet cannot rewrite its public profile in a hot loop even from many IPs.
const GET_LIMIT = 30;
const POST_IP_LIMIT = 8;
const POST_WALLET_LIMIT = 4;
const RL_WINDOW_MS = 60_000;

// Preview the exact canonical message for a given (wallet, name) pair, so a
// caller can construct + sign it before ever attempting POST. Read-only, but
// still rate-limited: it is key-less and does DB-free work an abuser could
// hammer, and integrators benefit from seeing the same RateLimit-* contract.
// 2026-09-02 監査: 静的化された route handler が prerender から古い判定を返すのを防ぐ（09c1fa0 と同じ欠陥）。
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`payee-verify-get:${ip}`, GET_LIMIT, RL_WINDOW_MS);
  const rlHeaders = ipRateLimitHeaders(limited);
  if (!limited.allowed) {
    return NextResponse.json(errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }), { status: 429, headers: rlHeaders });
  }

  const wallet = request.nextUrl.searchParams.get("wallet") ?? "";
  const name = request.nextUrl.searchParams.get("name") ?? "";
  const urlParam = request.nextUrl.searchParams.get("url");
  if (!isValidAddress(wallet)) {
    return NextResponse.json(errorBody({ error: "invalid_wallet_address", message: "wallet must be a 0x address with 40 hex characters. Example: ?wallet=0x1111111111111111111111111111111111111111&name=Example" }), { status: 400, headers: rlHeaders });
  }
  if (!isCanonicalName(name)) {
    // Same rule the signer enforces: reject newlines/tabs/control chars and
    // over-length here so a caller cannot preview a message the POST would
    // reject, and cannot smuggle extra "wallet:" lines into the preview.
    return NextResponse.json(errorBody({ error: "invalid_name", message: "name must be one line without control characters or spaces at the ends. Example: name=Example" }), { status: 400, headers: rlHeaders });
  }
  let url: string | undefined;
  if (urlParam) {
    if (!isSafeBoundUrl(urlParam)) {
      return NextResponse.json(errorBody({ error: "url_must_be_https", message: "url must be an https URL. Example: url=https://example.com" }), { status: 400, headers: rlHeaders });
    }
    url = urlParam;
  }
  // Mint `issued` here so a caller that signs-and-immediately-POSTs never
  // constructs a timestamp itself. POST re-validates the freshness window
  // server-side regardless of what the client echoes back.
  const issued = new Date().toISOString();
  return NextResponse.json(
    { message: payeeMessage(wallet, name, url, issued), issued },
    { headers: rlHeaders },
  );
}

export async function POST(request: NextRequest) {
  const ip = getClientIp(request) ?? "unknown";
  const limited = await consumeIpRateLimit(`payee-verify:${ip}`, POST_IP_LIMIT, RL_WINDOW_MS);
  if (!limited.allowed) {
    return NextResponse.json(
      errorBody({ error: "rate_limited", message: RATE_LIMITED_MESSAGE }),
      { status: 429, headers: ipRateLimitHeaders(limited) },
    );
  }
  const rlHeaders = ipRateLimitHeaders(limited);
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(errorBody({ error: "invalid_request", message: "The body must be a JSON object with wallet, name, issued and signature. GET /api/v1/payees/verify?wallet=<0x address>&name=<name> returns the message to sign." }), { status: 400, headers: rlHeaders });
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      errorBody({ error: "invalid_request", message: "details names the fields that did not pass. The body needs wallet, name, issued and signature.", details: parsed.error.flatten() }),
      { status: 400, headers: rlHeaders },
    );
  }
  const { wallet, name, url, issued, signature } = parsed.data;
  if (!isValidAddress(wallet)) {
    return NextResponse.json(errorBody({ error: "invalid_wallet_address", message: "wallet must be a 0x address with 40 hex characters. Example: ?wallet=0x1111111111111111111111111111111111111111&name=Example" }), { status: 400, headers: rlHeaders });
  }
  if (url && !isSafeBoundUrl(url)) {
    return NextResponse.json(errorBody({ error: "url_must_be_https", message: "url must be an https URL. Example: url=https://example.com" }), { status: 400, headers: rlHeaders });
  }
  if (Math.abs(Date.now() - Date.parse(issued)) > ISSUED_WINDOW_MS) {
    return NextResponse.json(errorBody({ error: "signature_expired", message: "issued must be within 10 minutes of now. Get a new message from GET /api/v1/payees/verify and sign that one." }), { status: 400, headers: rlHeaders });
  }

  // Per-wallet write throttle (item 1): a valid signature proves control, but
  // wallets are free to mint, so IP alone is not the whole barrier. Cap how
  // often ONE wallet may (re)register its public payee profile. Keyed on the
  // lowercased address; runs after schema validation so we never spend a
  // wallet-bucket slot on malformed input.
  const walletLimited = await consumeIpRateLimit(
    `payee-verify-wallet:${wallet.toLowerCase()}`,
    POST_WALLET_LIMIT,
    RL_WINDOW_MS,
  );
  if (!walletLimited.allowed) {
    return NextResponse.json(
      errorBody({ error: "rate_limited", message: "Too many registrations for this wallet. Wait for the seconds in the Retry-After header, then send the same request.", scope: "wallet" }),
      { status: 429, headers: ipRateLimitHeaders(walletLimited) },
    );
  }

  // 2026-09-05 (S-6): the canonical text now names vet402.com and binds the
  // requesting domain. A signature over the pre-2026-09-05 text is still
  // accepted until LEGACY_MESSAGE_ACCEPT_UNTIL — an integrator that built the
  // message itself must not be broken by our copy change without warning —
  // and after that date it is refused by NAME, not as a silent mismatch.
  const expectedMessage = payeeMessage(wallet, name, url, issued);
  const { matched } = await matchSignatureForm({
    address: wallet,
    signature,
    current: expectedMessage,
    legacy: legacyPayeeMessage(wallet, name, url, issued),
  });
  if (matched === "legacy_expired") {
    return NextResponse.json(
      errorBody({ error: "signature_message_legacy_expired", message: "That message form is no longer accepted. Sign expectedMessage with the wallet and send it again.", expectedMessage }),
      { status: 400, headers: rlHeaders },
    );
  }
  if (matched === "none") {
    return NextResponse.json(errorBody({ error: "signature_mismatch", message: "The signature does not match. Sign expectedMessage exactly, with the wallet named in wallet.", expectedMessage }), { status: 400 });
  }
  const legacyMessage = matched === "legacy";
  if (legacyMessage) {
    // 移行の実測用。誰かがまだ旧本文で署名しているかは、推測ではなくログで見る。
    logServerWarnSafe("payee_verify_legacy_message", `wallet=${wallet.toLowerCase()}`);
  }

  const db = getDb();
  if (!db) return NextResponse.json(errorBody({ error: "store_unavailable", message: "vet402 could not store the registration. Send the same request again in 30 seconds." }), { status: 503 });
  try {
    // 2026-08-18 (audit residual): monotonic write in a single statement (the
    // update fires only when the stored issued_at is NULL or strictly older),
    // with a graceful legacy fallback while the issued_at migration is not yet
    // applied to production. See @/lib/db/verify-writers.
    const result = await writePayeeVerification(db, { wallet, name, url: url ?? null, signature, issued });
    if (result === "stale_signature") {
      return NextResponse.json(errorBody({ error: "stale_signature", message: "A newer signature for this wallet is already stored. Get a new message from GET /api/v1/payees/verify and sign that one." }), { status: 409 });
    }
    if (result === "store_unavailable") {
      return NextResponse.json(errorBody({ error: "store_unavailable", message: "vet402 could not store the registration. Send the same request again in 30 seconds." }), { status: 503 });
    }
    return NextResponse.json({
      ok: true,
      profile: `/payee/${wallet.toLowerCase()}`,
      badge: `/api/badge/${wallet.toLowerCase()}`,
      // Present only while the pre-2026-09-05 message form is still accepted.
      ...(legacyMessage
        ? {
            legacy_message: true,
            note: "Accepted a signature over the pre-2026-09-05 message form. That form stops verifying on 2026-09-21 — re-fetch the message from GET /api/v1/payees/verify.",
          }
        : {}),
    });
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return NextResponse.json(errorBody({ error: "store_unavailable", message: "vet402 could not store the registration. Send the same request again in 30 seconds." }), { status: 503 });
    }
    logServerErrorSafe("payee_verify", error);
    return NextResponse.json(errorBody({ error: "store_unavailable", message: "vet402 could not store the registration. Send the same request again in 30 seconds." }), { status: 503 });
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET", "POST"]);
export const { PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
