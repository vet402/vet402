import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { runAnswerCheckCron } from "@/lib/observatory/answer-check/cron";
import { runL3CorrectnessCron } from "@/lib/observatory/l3/cron";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export const maxDuration = 60;
const L3_ROW_WORST_MS = 20_000;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const limit = Number(request.nextUrl.searchParams.get("limit") ?? 250);
  const budgetMs = Number(request.nextUrl.searchParams.get("budgetMs") ?? 45_000);
  const started = Date.now();
  try {
    const result = await runAnswerCheckCron({
      batchSize: Math.min(500, Math.max(1, limit)),
      budgetMs: Math.min(55_000, Math.max(5_000, budgetMs)),
    });
    // L3（既定で無効・L3_CORRECTNESS_ENABLED=1 のときだけ）。1 行で照合先を最大 3〜4 回読む（各 5 秒まで）ので、
    // 残り時間から 1 行分の最悪（20 秒）を引いた分だけ回す。L3 の失敗で answer-check の結果を 500 にしない。
    const remainingMs = maxDuration * 1000 - (Date.now() - started) - L3_ROW_WORST_MS;
    let l3: Awaited<ReturnType<typeof runL3CorrectnessCron>> | { error: string } | { skipped: "no_time_left" };
    if (remainingMs < 5_000) {
      l3 = { skipped: "no_time_left" };
    } else {
      try {
        l3 = await runL3CorrectnessCron({
          batchSize: Math.min(200, Math.max(1, Math.floor(limit / 3))),
          budgetMs: Math.min(25_000, remainingMs),
        });
      } catch (error) {
        logServerErrorSafe("cron.answer-check.l3", error);
        l3 = { error: "l3_failed" };
      }
    }
    return NextResponse.json({ ok: true, ...result, l3Correctness: l3 });
  } catch (error) {
    logServerErrorSafe("cron.answer-check", error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
