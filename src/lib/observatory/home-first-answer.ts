// The search result the home page opens with: "web search" up to $0.05, answered by the same two readers
// the public find and check routes use. Nothing is paid. No ALLOW, or an unreadable record, returns null.
import { readBodyCapped } from "@/lib/net/read-capped";
import { unstable_cache } from "next/cache";
import { handleFind } from "@/lib/find/find-handler";
import { getCheckSellerCached } from "@/lib/api/check-seller-cache";
import { mcpDeps } from "@/lib/mcp/deps";
import { getDb } from "@/lib/db/client";
import { readFindAlternatives } from "@/lib/find/reads";
import { FIND_MIN_DELIVERED_RATE, FIND_WINDOW_DAYS } from "@/lib/find/rank";
import { isPlainListingUrl } from "@/lib/ids/volatile-query";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { SITE_URL } from "@/lib/site-url";
import { HOME_FIRST_ANSWER_MAX_AGE_MS } from "@/lib/observatory/public-read-revalidate";
import { logServerErrorSafe } from "@/lib/util/log-safe";

const MAX_FIND_BYTES = 1_000_000;
export const HOME_FIRST_JOB = "web search";
export const HOME_FIRST_MAX_USD = "0.05";
/** An ALLOW is a statement about now. The cache hands out an old answer while its refresh keeps failing, so one older than this is not shown. */
export { HOME_FIRST_ANSWER_MAX_AGE_MS };

export type HomeFirstAnswer = {
  url: string;
  priceUsd: number | null;
  readAt: string;
  check: {
    recommendation: "ALLOW";
    reasons: Array<{ code: string; text: string }>;
    record_url: string | null;
  };
};

type FoundRow = { url: string; price_usd?: number | null; call_with?: { method?: string } | null };
type Checked = {
  recommendation: string | null;
  reasons?: ReadonlyArray<{ code: string; text: string }>;
  record_url?: string | null;
  as_of: string;
};
export type HomeFirstAnswerDeps = {
  find: () => Promise<FoundRow[]>;
  check: (input: { url: string; method?: string }) => Promise<Checked>;
};

/** The first ALLOW among the sellers the search returns, in the order it returns them. */
export async function readHomeFirstAnswer(deps: HomeFirstAnswerDeps): Promise<HomeFirstAnswer | null> {
  const rows = (await deps.find()).filter((row) => {
    if (!URL.canParse(row.url)) return false;
    const url = new URL(row.url);
    return isPlainListingUrl(row.url) && url.protocol === "https:";
  });
  for (const row of rows.slice(0, 3)) {
    const out = await deps.check({ url: row.url, method: row.call_with?.method });
    if (out.recommendation !== "ALLOW") continue;
    return {
      url: row.url,
      priceUsd: row.price_usd ?? null,
      readAt: out.as_of,
      check: {
        recommendation: "ALLOW",
        reasons: (out.reasons ?? []).map(({ code, text }) => ({ code, text })),
        record_url: out.record_url ?? null,
      },
    };
  }
  return null;
}

export function homeFirstAnswerIsFresh(answer: HomeFirstAnswer, now: number): boolean {
  const age = now - Date.parse(answer.readAt);
  return Number.isFinite(age) && age <= HOME_FIRST_ANSWER_MAX_AGE_MS;
}

async function findRows(): Promise<FoundRow[]> {
  const db = getDb();
  if (!db) return [];
  const q = new URLSearchParams({
    q: HOME_FIRST_JOB,
    call: "plain_get",
    max_usd: HOME_FIRST_MAX_USD,
    pay_network: "base",
    pay_asset: "USDC",
  });
  const res = await handleFind(new Request(`${SITE_URL}/api/v1/find?${q}`), {
    findAlternatives: (like, limit, ctx) =>
      readFindAlternatives(db, like, {
        limit,
        minDeliveredPct: Math.round(FIND_MIN_DELIVERED_RATE * 100),
        windowDays: FIND_WINDOW_DAYS,
        ...ctx,
      }),
  });
  if (res.status !== 200) throw new Error(`home_first_answer_find_${res.status}`);
  return (JSON.parse(await readBodyCapped(res, MAX_FIND_BYTES)) as { alternatives?: FoundRow[] }).alternatives ?? [];
}

const readCached = unstable_cache(
  () => readHomeFirstAnswer({ find: findRows, check: (input) => getCheckSellerCached(mcpDeps(), input) }),
  ["home:first-answer:v1"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

export async function getHomeFirstAnswerCached(): Promise<HomeFirstAnswer | null> {
  try {
    const answer = await readCached();
    return answer && homeFirstAnswerIsFresh(answer, Date.now()) ? answer : null;
  } catch (error) {
    logServerErrorSafe("home_first_answer", error);
    return null;
  }
}
