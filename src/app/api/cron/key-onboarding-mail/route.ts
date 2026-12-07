import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { runDormantKeyMail } from "@/lib/onboarding/dormant-key-mail";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * GET /api/cron/key-onboarding-mail — 1 日 1 回（vercel.json）。作って 72 時間たっても使われていない鍵の持ち主へ、
 * 最初の 1 回の打ち方を 1 通だけ送る（src/lib/onboarding/dormant-key-mail.ts）。KEY_ONBOARDING_MAIL=1 のときだけ送る。
 */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const result = await runDormantKeyMail();
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    logServerErrorSafe("cron.key-onboarding-mail", error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
