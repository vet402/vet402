// The jobs the home page lists under the search box. A job is listed only when the search would return
// a seller for it right now: delivered in the last 30 days, Base USDC, a plain GET, and a price within the limit.
// The rows and the filters are the ones GET /api/v1/find uses. Nothing is paid.
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import { readDeclaredSchemas } from "@/lib/find/declared-schema-read";
import { maxUsdToMicros, rowPassesCallFilter } from "@/lib/find/call-filter";
import { parsePayWith, readPayWithRecords, type PayWithRecord } from "@/lib/find/pay-with";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS, rankFindAlternatives } from "@/lib/find/rank";
import { readFindAlternatives, type FindListing } from "@/lib/find/reads";
import { jobOf } from "@/lib/find/terms";
import { USE_TOPICS } from "@/lib/find/topics";
import { HOME_LIMITS, type HomeJob } from "@/lib/home/home-jobs";
import { HOME_FIRST_ANSWER_MAX_AGE_MS, PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { logServerErrorSafe } from "@/lib/util/log-safe";

/** Read a little above the number of APIs that deliver in 30 days (2,067 on 2026-12-27). */
const POOL_SIZE = 10_000;
/**
 * The words a visitor would type. The broad actions (image, translate, convert, scrape) are left out:
 * the search knows them, and what they find today is too mixed to offer as an example.
 */
const NAMES: readonly string[] = [
  "web search",
  "weather",
  "token price",
  ...Object.keys(USE_TOPICS),
];

export type HomeJobsRows = {
  listings: FindListing[];
  records: ReadonlyMap<string, PayWithRecord>;
  schemas: ReadonlyMap<string, unknown | null>;
};

/** Each job with the smallest limit of the page that still finds a seller. Jobs no limit covers are left out. */
export function homeJobsFrom(rows: HomeJobsRows): HomeJob[] {
  const payable = rows.listings.filter((row) => rows.records.has(row.observatoryId));
  const byLimit = HOME_LIMITS.map((limit) => ({
    limit,
    pool: payable.filter((row) =>
      rowPassesCallFilter(row, rows.records.get(row.observatoryId), rows.schemas.get(row.observatoryId), maxUsdToMicros(limit)!),
    ),
  }));
  return NAMES.flatMap((name) => {
    const job = jobOf(name);
    const found = byLimit.find(({ pool }) => rankFindAlternatives(pool, null, 1, job, null).alternatives.length > 0);
    return found ? [{ name, from: found.limit }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

async function readRows(): Promise<HomeJobsRows> {
  const db = getDb();
  if (!db) throw new Error("home_jobs_no_database");
  const pay = parsePayWith("base", "USDC");
  if (!pay.ok || !pay.value) throw new Error("home_jobs_pay_with");
  const { listings } = await readFindAlternatives(db, "%", {
    limit: POOL_SIZE,
    minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
    windowDays: FIND_WINDOW_DAYS,
  });
  const ids = listings.filter((row) => row.method?.toUpperCase() === "GET").map((row) => row.observatoryId);
  const [records, schemas] = await Promise.all([
    readPayWithRecords(db, ids, pay.value, FIND_WINDOW_DAYS),
    readDeclaredSchemas(db, ids),
  ]);
  return { listings, records, schemas };
}

const readCached = unstable_cache(async () => ({ jobs: homeJobsFrom(await readRows()), readAt: new Date().toISOString() }), ["home:jobs:v2"], {
  revalidate: PUBLIC_READ_REVALIDATE,
  tags: ["observatory"],
});

/** An unreadable record lists nothing. The search box still works without the list. */
export async function getHomeJobsCached(): Promise<HomeJob[]> {
  try {
    const { jobs, readAt } = await readCached();
    // The cache hands out an old list while its refresh keeps failing. The list says "now".
    return Date.now() - Date.parse(readAt) <= HOME_FIRST_ANSWER_MAX_AGE_MS ? jobs : [];
  } catch (error) {
    logServerErrorSafe("home_jobs", error);
    return [];
  }
}
