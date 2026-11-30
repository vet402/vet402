import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { runDeliveredBenchmarkScan } from "@/lib/benchmark/delivered-runner";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

/**
 * Operator benchmark, second known-good set (sellers with L1 delivery records,
 * src/lib/benchmark/delivered-set.ts). Weekly, an hour after the first set's scan, so the
 * two never share a budget. A run that scored some sellers but recorded none answers 500,
 * the same rule as /api/cron/benchmark-scan.
 */
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  try {
    const result = await runDeliveredBenchmarkScan();
    const failed = result.scanned > 0 && result.recorded === 0;
    return NextResponse.json({ ok: !failed, ...result }, { status: failed ? 500 : 200 });
  } catch (error) {
    logServerErrorSafe("cron.benchmark-delivered-scan", error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);
