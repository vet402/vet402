// ============================================================
// SIGNUP_LIMIT、SIGNUP_WINDOW_MS、signupSchema、inviteRequired、inviteValid、SignupSuccess、SignupFailure、runSignup を export する。
// 入口: SIGNUP_LIMIT、SIGNUP_WINDOW_MS、signupSchema、inviteRequired、inviteValid、SignupSuccess、SignupFailure、runSignup。
// ============================================================
import { z } from "zod";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";
import { createAccountWithApiKey, getAccountByEmail, isWalletVet402ReservedEmail } from "@/lib/db/accounts";
import { createDashboardSession } from "@/lib/dashboard/session";
import { secureCompare } from "@/lib/util/secure-compare";
import { recordLimitRefKeyCreated } from "@/lib/keyless-daily/limit-ref";
import { queueKeyIssuanceMail } from "@/lib/onboarding/key-issuance-mail";
import { runAfterResponse } from "@/lib/util/after-response";
import { logAndSwallowSafe } from "@/lib/util/log-safe";

// 2026-08-06 (UX audit item 7 — progressive enhancement). Signup now has TWO
// entry points that must behave identically: the JSON API route (used by the
// JS fetch path) and a Server Action (used by the no-JavaScript native form
// POST). To guarantee they cannot drift — same rate limit, same validation,
// same invite gate, same account/key/session creation — the whole core lives
// here and both callers delegate to runSignup(). The only thing each caller
// does itself is set the session cookie (NextResponse vs. next/headers cookies)
// and shape its own response.

export const SIGNUP_LIMIT = 5;
export const SIGNUP_WINDOW_MS = 60 * 60 * 1000;

export const signupSchema = z.object({
  email: z.string().email().max(254),
  name: z.string().min(1).max(100).optional(),
  inviteCode: z.string().max(64).optional(),
});

export function inviteRequired(): boolean {
  return Boolean(process.env.BETA_INVITE_CODE);
}

export function inviteValid(code: string | undefined): boolean {
  const expected = process.env.BETA_INVITE_CODE;
  if (!expected) return true;
  if (!code) return false;
  return secureCompare(code, expected);
}

export type SignupSuccess = {
  ok: true;
  apiKey: string;
  apiKeyId: string;
  plan: string;
  sessionToken: string;
  inviteRequired: boolean;
};

export type SignupFailure = {
  ok: false;
  error: string;
  status: number;
  retryAfter?: number;
};

/** 入力の ref（日の上限の get_key_url の ?ref=）。文字列でなければ undefined。中身は limit-ref.ts が確かめる。 */
function refOf(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const ref = (input as { ref?: unknown }).ref;
  return typeof ref === "string" ? ref : undefined;
}

export type SignupRequestContext = { siteUrl?: string };

export async function runSignup(
  input: unknown,
  ip: string,
  ctx?: SignupRequestContext,
): Promise<SignupSuccess | SignupFailure> {
  const limited = await consumeIpRateLimit(`signup:${ip}`, SIGNUP_LIMIT, SIGNUP_WINDOW_MS);
  if (!limited.allowed) {
    // A limit store that could not be read says nothing about how often this caller tried.
    if (limited.unavailable) {
      return { ok: false, error: "database_unavailable", status: 503, retryAfter: limited.retryAfter };
    }
    return { ok: false, error: "rate_limited", status: 429, retryAfter: limited.retryAfter };
  }

  const parsed = signupSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "invalid_request", status: 400 };
  }

  if (!inviteValid(parsed.data.inviteCode)) {
    return { ok: false, error: "invalid_invite_code", status: 403 };
  }

  if (isWalletVet402ReservedEmail(parsed.data.email)) {
    return { ok: false, error: "invalid_request", status: 400 };
  }

  const existing = await getAccountByEmail(parsed.data.email);
  if (existing) {
    return { ok: false, error: "email_already_registered", status: 409 };
  }

  try {
    const created = await createAccountWithApiKey({
      email: parsed.data.email,
      keyName: parsed.data.name ?? "Signup key",
    });
    const sessionToken = await createDashboardSession(created.apiKey.id);
    // 2026-12-13: 日の上限の get_key_url（?ref=）から来た鍵の作成を数える。応答の後に走り、作成の結果は変えない。
    // ref は検証の schema に入れない（形が変でも登録を 400 にしない）。どちらの道（API と Server Action）もここを通る。
    recordLimitRefKeyCreated(refOf(input));
    const siteUrl = ctx?.siteUrl;
    const email = parsed.data.email;
    const apiKey = created.apiKey.key;
    try {
      runAfterResponse(async () => {
        queueKeyIssuanceMail({ to: email, apiKey, siteUrl, omitKeyPrefix: true });
      });
    } catch (error) {
      logAndSwallowSafe("key-issuance-mail.schedule")(error);
    }
    return {
      ok: true,
      apiKey: created.apiKey.key,
      apiKeyId: created.apiKey.id,
      plan: created.apiKey.plan,
      sessionToken,
      inviteRequired: inviteRequired(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "signup_failed";
    if (message === "invalid_request") {
      return { ok: false, error: "invalid_request", status: 400 };
    }
    if (message === "email_already_registered") {
      return { ok: false, error: "email_already_registered", status: 409 };
    }
    if (message === "DATABASE_URL is not configured") {
      return { ok: false, error: "database_unavailable", status: 503 };
    }
    return { ok: false, error: "signup_failed", status: 500 };
  }
}
