"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { consumeIpRateLimit, getClientIp } from "@/lib/api/ip-rate-limit";
import { intakeLimitStatus, intakeRateLimitKey } from "@/lib/research/intake";
import {
  INTAKE_PATH,
  INTAKE_PER_MINUTE_PER_IP,
  parseIntakeForm,
  researchIntakeEnabled,
  storeIntakeAnswers,
} from "@/lib/research/intake";

/** Stores one anonymous set of answers. Outcomes are redirects with a fixed code. */
export async function submitIntake(formData: FormData): Promise<void> {
  if (!researchIntakeEnabled()) redirect("/");
  const requestHeaders = await headers();
  const ip = getClientIp(new Request("http://internal", { headers: requestHeaders }));
  const limited = await consumeIpRateLimit(intakeRateLimitKey(ip), INTAKE_PER_MINUTE_PER_IP, 60_000);
  const limitStatus = intakeLimitStatus(limited);
  if (limitStatus) redirect(`${INTAKE_PATH}?status=${limitStatus}`);

  const parsed = parseIntakeForm((name) => formData.get(name));
  if (!parsed.ok) redirect(`${INTAKE_PATH}?status=${parsed.error}`);

  const stored = await storeIntakeAnswers(parsed.answers, parsed.quoteOk);
  redirect(`${INTAKE_PATH}?status=${stored ? "sent" : "unavailable"}`);
}
