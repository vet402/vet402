import { NextRequest, NextResponse } from "next/server";
import { errorBody, RECORDS_UNREADABLE_MESSAGE } from "@/lib/api/error-body";
import { authorizeCron } from "@/lib/cron/auth";
import { cronFailure } from "@/lib/cron/failure";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { getDb } from "@/lib/db/client";
import { runDiscoveryVerdictsCron } from "@/lib/discovery-api/verdicts-cron";

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json(
      errorBody({ error: "forbidden", message: "Send Authorization: Bearer with the cron secret." }),
      { status: 403 },
    );
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json(
      errorBody({ error: "observatory_unavailable", message: RECORDS_UNREADABLE_MESSAGE }),
      { status: 503 },
    );
  }

  try {
    const result = await runDiscoveryVerdictsCron({ db });
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, ...errorBody({ error: result.error, message: "Discovery verdict precompute did not finish. The previous value is unchanged." }) },
        { status: 500 },
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    return cronFailure("discovery-verdicts", error);
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
