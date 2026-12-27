import type { HomeVerdictSampleRow } from "@/lib/observatory/home-verdict-samples";

/** The reasons an ALLOW is headed by. Beside these, "N of N delivered" is the plain truth. */
const CLEAN: ReadonlySet<string> = new Set(["l1_delivered", "l2_conform", "l2_conform_no_required_keys", "l0_pass"]);

/**
 * The short reason beside a sample verdict. A bare count misleads here: a BLOCK for missing fields can
 * have every purchase delivered, and a WARN for a 4xx can have a count that says nothing about the seller.
 * The full sentence for each code is on the record the row links to.
 */
export function verdictWhy(row: Pick<HomeVerdictSampleRow, "topReason" | "delivered" | "attempts" | "counted">): string {
  switch (row.topReason) {
    case "l2_mismatch":
    case "l2_mismatch_unexplained":
      return "answer did not match its spec";
    case "l1_inconclusive":
      return "paid, result inconclusive";
    case "l1_paid_result_unseen":
      return "paid, result not seen";
    case "l1_stale":
      return "last test is old";
    case "l1_not_attempted":
      return "not tested yet";
  }
  if (row.attempts <= 0) return "";
  // An unnamed reason, or counts that disagree, would make a bare "N of N" read as a clean delivery.
  if (row.counted < row.attempts) {
    return row.delivered <= row.counted && row.counted > 0
      ? `${row.delivered} of ${row.counted} counted tests delivered`
      : "see the record";
  }
  if (row.topReason != null && !CLEAN.has(row.topReason) && row.delivered >= row.attempts) return "see the record";
  return `${row.delivered} of ${row.attempts} delivered`;
}
