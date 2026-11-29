import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prepaidConfigured, type PrepaidPackId } from "@/lib/billing/plans";
import { createPrepaidCheckoutSession } from "@/lib/billing/prepaid-checkout";
import { getAccountById, setAccountStripeIds } from "@/lib/db/accounts";
import { ensureOwnerUserId } from "@/lib/db/api-keys";
import { authorizeDashboardRequest } from "@/lib/dashboard/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

const prepaidSchema = z.object({
  pack: z.enum(["pack5", "pack20"]),
});

export async function POST(request: NextRequest) {
  const auth = await authorizeDashboardRequest(request);
  if (!auth.ok) return auth.error;

  if (!prepaidConfigured()) {
    return NextResponse.json({ error: "prepaid_not_configured" }, { status: 503 });
  }

  const body = await request.json().catch(() => null);
  const parsed = prepaidSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const userId = await ensureOwnerUserId(auth.ctx.apiKeyId);
  const account = await getAccountById(userId);
  if (!account) {
    return NextResponse.json({ error: "account_not_found" }, { status: 404 });
  }

  try {
    const { url, customerId } = await createPrepaidCheckoutSession({
      accountId: account.id,
      email: account.email,
      pack: parsed.data.pack as PrepaidPackId,
      customerId: account.stripeCustomerId,
    });

    if (!account.stripeCustomerId) {
      await setAccountStripeIds(account.id, { stripeCustomerId: customerId });
    }

    return NextResponse.json({ url });
  } catch (error) {
    logServerErrorSafe("billing_prepaid_checkout", error);
    return NextResponse.json({ error: "checkout_failed" }, { status: 500 });
  }
}

const __disallowed = exportDisallowedMethodHandlers(["POST"]);
export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = __disallowed;