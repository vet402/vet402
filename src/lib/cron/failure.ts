import { NextResponse } from "next/server";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/** HTTP 500 body symbol for any cron job failure. Raw errors stay in logs only. */
export const CRON_FAILURE_SYMBOL = "cron_failed";

/**
 * Log a cron failure with a redacted message and return the fixed JSON body.
 * @param job short job id (e.g. purge-logs), same family as logServerErrorSafe labels.
 */
export function cronFailure(job: string, error: unknown): NextResponse {
  logServerErrorSafe(`cron.${job}`, error);
  return NextResponse.json({ ok: false, error: CRON_FAILURE_SYMBOL, job }, { status: 500 });
}