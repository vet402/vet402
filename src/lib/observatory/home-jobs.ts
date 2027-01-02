// The jobs the home page lists under the search box. A job is listed only when the search returned
// a seller for it at the last refresh: delivered in the last 30 days, Base USDC, a plain GET, and a price within the limit.
// The rows and the filters are the ones GET /api/v1/find uses. Nothing is paid.
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import { checkFindRows, type FindRowsChecker } from "@/lib/find/find-checks";
import { readDeclaredSchemas } from "@/lib/find/declared-schema-read";
import { maxUsdToMicros, rowPassesCallFilter } from "@/lib/find/call-filter";
import { parsePayWith, readPayWithRecords, type PayWithRecord } from "@/lib/find/pay-with";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS, rankFindAlternatives } from "@/lib/find/rank";
import { readFindAlternatives, type FindListing } from "@/lib/find/reads";
import { jobOf } from "@/lib/find/terms";
import { USE_TOPICS } from "@/lib/find/topics";
import { HOME_LIMITS, type HomeJob } from "@/lib/home/home-jobs";
import { HOME_FIRST_ANSWER_MAX_AGE_MS } from "@/lib/observatory/public-read-revalidate";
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

type JobWithTop = HomeJob & { top: FindListing };

/** Each job with the smallest limit of the page that still finds a seller. Jobs no limit covers are left out. */
export function homeJobsFrom(rows: HomeJobsRows): HomeJob[] {
  return jobsWithTop(rows).map(({ name, from }) => ({ name, from }));
}

function jobsWithTop(rows: HomeJobsRows): JobWithTop[] {
  const payable = rows.listings.filter((row) => rows.records.has(row.observatoryId));
  const byLimit = HOME_LIMITS.map((limit) => ({
    limit,
    pool: payable.filter((row) =>
      rowPassesCallFilter(row, rows.records.get(row.observatoryId), rows.schemas.get(row.observatoryId), maxUsdToMicros(limit)!),
    ),
  }));
  return NAMES.flatMap((name) => {
    const job = jobOf(name);
    for (const { limit, pool } of byLimit) {
      const top = rankFindAlternatives(pool, null, 1, job, null).alternatives[0];
      if (top) return [{ name, from: limit, top }];
    }
    return [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** How many first results are checked at once, and how many times a BLOCK may be replaced by the next seller. */
const CHECKS_AT_ONCE = 8;
const MAX_CHECK_ROUNDS = 4;

/**
 * The same list, with the first result of each job put through the verdict of GET /api/v1/check. A BLOCK makes room for
 * the next seller. A job whose first result is still BLOCK, or was not checked, after the last round is left out.
 */
export async function homeJobsChecked(rows: HomeJobsRows, check: FindRowsChecker): Promise<HomeJob[]> {
  const seen = new Map<string, boolean>();
  let jobs = jobsWithTop(rows);
  for (let round = 0; round < MAX_CHECK_ROUNDS; round++) {
    const unread = [...new Map(jobs.filter((j) => !seen.has(j.top.observatoryId)).map((j) => [j.top.observatoryId, j.top])).values()];
    if (unread.length === 0) break;
    for (let i = 0; i < unread.length; i += CHECKS_AT_ONCE) {
      const batch = unread.slice(i, i + CHECKS_AT_ONCE);
      const answers = await check(batch);
      for (const row of batch) seen.set(row.observatoryId, answers.get(row.observatoryId)?.recommendation !== "BLOCK");
    }
    jobs = jobsWithTop({ ...rows, listings: rows.listings.filter((row) => seen.get(row.observatoryId) !== false) });
  }
  return jobs.filter((j) => seen.get(j.top.observatoryId) === true).map(({ name, from }) => ({ name, from }));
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

/**
 * Seconds. Longer than PUBLIC_READ_REVALIDATE: a refresh puts the first seller of every job through the full verdict.
 * The list holds no number about a seller and no verdict, and a click runs the search, which reads the verdicts again.
 */
export const HOME_JOBS_REVALIDATE = 1800;

const readCached = unstable_cache(async () => ({ jobs: await homeJobsChecked(await readRows(), checkFindRows), readAt: new Date().toISOString() }), ["home:jobs:v3"], {
  revalidate: HOME_JOBS_REVALIDATE,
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
