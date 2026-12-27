import type { HomeVerdictSampleRow } from "@/lib/observatory/home-verdict-samples";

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
    case null:
    case undefined:
      break;
    default:
      break;
  }
  if (row.attempts <= 0) return "";
  if (row.counted < row.attempts) return `${row.delivered} of ${row.counted} counted tests delivered`;
  if (
    row.topReason != null &&
    row.delivered === row.attempts &&
    row.counted >= row.attempts &&
    row.attempts > 2
  ) {
    return "see the record";
  }
  return `${row.delivered} of ${row.attempts} delivered`;
}