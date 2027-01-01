import { NextRequest, NextResponse } from "next/server";
import { errorBody } from "@/lib/api/error-body";
import { authorizeCron } from "@/lib/cron/auth";
import { cronFailure } from "@/lib/cron/failure";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { runProtectTermsFetch } from "@/lib/protect-terms/fetch";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json(
      errorBody({ error: "forbidden", message: "Send Authorization: Bearer with the cron secret." }),
      { status: 403 },
    );
  }
  try {
    const result = await runProtectTermsFetch();
    if (!result.ok) {
      if ("skipped" in result) {
        return NextResponse.json({ ok: true, skipped: true });
      }
      const fail = result;
      return NextResponse.json(
        {
          ok: false,
          ...errorBody({
            error: "protect_terms_fetch_failed",
            message: "Protect seller terms could not be refreshed. The previous snapshot is unchanged.",
          }),
          failStreak: fail.failStreak,
          alerted: fail.alerted,
        },
        { status: fail.alerted || fail.status === 503 ? 503 : 500 },
      );
    }
    return NextResponse.json({ ok: true, acceptingNew: result.acceptingNew, itemCount: result.itemCount });
  } catch (error) {
    return cronFailure("protect-terms", error);
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);