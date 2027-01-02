import { readBoundedText } from "../seller-request.js";
import { ecbAnswer } from "./kinds/fx-reference.js";
import type { ScoredDayDeps } from "./run-day.js";
import type { AnswerResult } from "./types.js";

const ECB_90D_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml";

const MAX_BODY_BYTES = 1_000_000;
const READ_TIMEOUT_MS = 10_000;
const KEEP_MS = 10 * 60_000;

const UNREAD: AnswerResult = { status: "incomplete" };

/**
 * Asks the European Central Bank's own 90-day file for the rate of one day. A file that answers is used for ten minutes.
 * One that does not is asked for again the next time.
 */
export function observeFromEcb(input: {
  fetch: typeof globalThis.fetch;
  nowMs: () => number;
}): ScoredDayDeps["observe"] {
  const { fetch, nowMs } = input;
  let file: { xml: string; fetched_at_ms: number } | null = null;

  const read = async () => {
    // The time before the request, so a file that was fetched too early never counts as a later one.
    const fetched_at_ms = nowMs();
    try {
      const response = await fetch(ECB_90D_URL, { redirect: "error", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
      const xml = response.status === 200 ? await readBoundedText(response, MAX_BODY_BYTES, READ_TIMEOUT_MS) : null;
      return xml === null ? null : { xml, fetched_at_ms };
    } catch {
      return null;
    }
  };

  return async ({ station, local_date }) => {
    if (file === null || nowMs() - file.fetched_at_ms >= KEEP_MS) file = await read();
    if (file === null) return UNREAD;
    const answer = ecbAnswer({ ...file, subject: station, date: local_date, now_ms: nowMs() });
    if (answer.status === "incomplete") file = null;
    return answer;
  };
}
