import { NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/lib/cron/auth";
import { cronFailure } from "@/lib/cron/failure";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { getDb } from "@/lib/db/client";
import {
  fetchPublicRobinhoodRoots,
  LOG_TAG_EVM_LANE_INGEST_INVALID_NEWEST,
  LOG_TAG_EVM_LANE_INGEST_LAG,
  robinhoodIngestStillLagging,
  runEvmLaneRobinhoodIngest,
  type FetchRobinhoodRootsResult,
} from "@/lib/observatory/evm-lane-robinhood-cron";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { exportDisallowedMethodHandlers, headFromGet } from "@/lib/api/method-not-allowed";

export const maxDuration = 300;

export type IngestEvmLaneCronDeps = {
  fetchRoots?: typeof fetchPublicRobinhoodRoots;
  acquireLease?: typeof acquireLeaseFailClosed;
};

function ingestFetchFailure(res: Extract<FetchRobinhoodRootsResult, { ok: false }>): NextResponse {
  return NextResponse.json({ ok: false, error: "robinhood_roots_fetch_failed", reason: res.error }, { status: 500 });
}

export async function handleIngestEvmLaneCron(
  request: NextRequest,
  deps: IngestEvmLaneCronDeps = {},
): Promise<NextResponse> {
  if (!authorizeCron(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const acquireLease = deps.acquireLease ?? acquireLeaseFailClosed;
  const lease = await acquireLease("ingest-evm-lane", 330);
  if (!lease.acquired && lease.reason === "unverified") {
    return NextResponse.json({ ok: false, error: "lease_unverified" }, { status: 503 });
  }
  if (!lease.acquired) {
    return NextResponse.json({ ok: true, skipped: "lease_held" });
  }
  const db = getDb();
  if (!db) {
    await lease.release();
    return NextResponse.json({ ok: false, error: "database_unconfigured" }, { status: 500 });
  }
  try {
    const fetched = await (deps.fetchRoots ?? fetchPublicRobinhoodRoots)({
      timeoutMs: Math.min(20_000, (maxDuration - 15) * 1000),
    });
    if (!fetched.ok) {
      return ingestFetchFailure(fetched);
    }
    const result = await runEvmLaneRobinhoodIngest(db, fetched.roots);
    const lagging =
      result.publicLatestDay !== null &&
      robinhoodIngestStillLagging(result.publicLatestDay, result.dbLatestDay);
    if (lagging) {
      logServerErrorSafe(
        LOG_TAG_EVM_LANE_INGEST_LAG,
        new Error(
          `public roots through ${result.publicLatestDay} but purchases only through ${result.dbLatestDay ?? "none"}`,
        ),
      );
      if (result.newestInvalidDay !== null) {
        logServerErrorSafe(
          LOG_TAG_EVM_LANE_INGEST_INVALID_NEWEST,
          new Error(
            `newest invalid record day ${result.newestInvalidDay} is ahead of valid latest ${result.publicLatestDay ?? "none"}`,
          ),
        );
      }
      return NextResponse.json(
        {
          ok: false,
          error: "robinhood_ingest_lagging",
          publicLatestDay: result.publicLatestDay,
          dbLatestDay: result.dbLatestDay,
          ...result.ingest,
          leavesWithoutRecord: result.leavesWithoutRecord,
          ...(result.newestInvalidDay !== null ? { newestInvalidDay: result.newestInvalidDay } : {}),
        },
        { status: 500 },
      );
    }
    if (result.newestInvalidDay !== null) {
      logServerErrorSafe(
        LOG_TAG_EVM_LANE_INGEST_INVALID_NEWEST,
        new Error(
          `newest invalid record day ${result.newestInvalidDay} is ahead of valid latest ${result.publicLatestDay ?? "none"}`,
        ),
      );
    }
    return NextResponse.json({
      ok: true,
      ...result.ingest,
      leavesWithoutRecord: result.leavesWithoutRecord,
      publicLatestDay: result.publicLatestDay,
      dbLatestDay: result.dbLatestDay,
      ...(result.newestInvalidDay !== null ? { newestInvalidDay: result.newestInvalidDay } : {}),
    });
  } catch (error) {
    return cronFailure("ingest-evm-lane", error);
  } finally {
    await lease.release();
  }
}

export async function GET(request: NextRequest) {
  return handleIngestEvmLaneCron(request);
}

const __disallowed = exportDisallowedMethodHandlers(["GET"]);
export const { POST, PUT, PATCH, DELETE, OPTIONS } = __disallowed;
export const HEAD = headFromGet(GET);