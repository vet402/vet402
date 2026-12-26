import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { cronFailure } from "@/lib/cron/failure";
import { runBillingConfigCheck } from "@/lib/billing/config-check";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";
import { logServerErrorSafe, logServerInfoSafe } from "@/lib/util/log-safe";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  try {
    const result = await runBillingConfigCheck();
    for (const row of result.items) {
      if (row.status === "ok") {
        logServerInfoSafe("billing.config-check", { item: row.item, status: "ok" });
      } else {
        logServerErrorSafe("billing.config-check", {
          item: row.item,
          status: row.status,
          reason: row.reason ?? row.status,
        });
      }
    }
    if (result.allOk) {
      return NextResponse.json({ ok: true });
    }
    logServerErrorSafe("billing.config-check", { ok: false });
    return NextResponse.json({ ok: false, error: "billing_config_check_failed" }, { status: 500 });
  } catch (error) {
    return cronFailure("billing-config-check", error);
  }
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
