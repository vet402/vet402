import type { FindDeps } from "@/lib/find/find-handler";
import { readFindAlternatives } from "@/lib/find/reads";
import { readFindUntested } from "@/lib/mcp/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import type { getDb } from "@/lib/db/client";

const FIND_MIN_DELIVERED_PCT = Math.round(FIND_MIN_DELIVERED_RATE * 100);

/** Same read deps as GET /api/v1/find. */
export function productionFindDeps(db: NonNullable<ReturnType<typeof getDb>>): FindDeps {
  return {
    findAlternatives: (like, limit, ctx) =>
      readFindAlternatives(db, like, {
        limit,
        minDeliveredPct: FIND_MIN_DELIVERED_PCT,
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
    findUntested: (like, ctx) => readFindUntested(db, like, ctx),
    db,
  };
}