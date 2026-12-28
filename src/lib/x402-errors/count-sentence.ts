// ============================================================
// 失敗の辞典の件数の文（HTML と .md が同じ文を使う）。数は counts.ts が読む。
// 入口: x402ErrorCountSentence。
// ============================================================
import type { X402Error } from "./catalog";
import type { X402ErrorCounts } from "./counts";

const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;

/** 掲載の数と受取先の数。86 の掲載が 1 つの受取先のことがあるので、必ず一緒に言う。 */
function sellers(listings: number, payees: number): string {
  const l = plural(listings, "listing", "listings");
  if (listings > 1 && payees === 1) return `${l} that share 1 receiving address`;
  return `${l} with ${plural(payees, "receiving address", "receiving addresses")}`;
}

/** 件数の文。counts が null（読めなかった）なら数を書かない。 */
export function x402ErrorCountSentence(error: X402Error, counts: X402ErrorCounts | null): string {
  if (error.count.kind === "buyer_side") {
    return "This error is raised in the buyer's own process, so it does not show up in the answers vet402 records from sellers.";
  }
  const seen = counts?.bySlug[error.slug];
  if (!counts || !seen) return "The purchase record could not be read for this page, so no count is shown.";
  const period = `From ${counts.from.slice(0, 10)} to ${counts.readAt.slice(0, 10)} (UTC)`;
  const where = sellers(seen.listings, seen.payees);
  if (error.count.kind !== "body") {
    const answer = error.count.kind === "settled_input_error" ? "400 or 422" : "202 or a status outside 2xx";
    return seen.payments === 0
      ? `${period}, vet402 recorded no payment of its own that settled on chain and came back with ${answer}.`
      : `${period}, ${plural(seen.payments, "payment", "payments")} vet402 made to ${where} settled on chain and came back with ${answer}.`;
  }
  const scope = "the first 500 characters of the answers vet402 got to its own payments";
  if (seen.payments === 0) return `${period}, this text was not in ${scope}. vet402 does not store the response headers, where a seller can also put it.`;
  return `${period}, this text was in ${scope} ${plural(seen.payments, "time", "times")}, at ${where}. vet402 confirmed a transfer on chain for ${fmt(seen.settled)} of those payments.`;
}
