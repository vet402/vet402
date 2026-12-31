/** This page sends no API key, so the only list that can stop a seller here is vet402's own. */
export const OWN_LIST_LINE = "This wallet is on vet402's block list.";

/** One short line for the card. The API's own sentences are one click down, unchanged. */
const SHORT: Readonly<Record<string, string>> = {
  l0_fail: "Two checks of the payment request failed in a row.",
  l1_not_attempted: "vet402 shows no paid test of this URL now.",
  l1_stale: "The last paid test is old.",
  // These two also cover attempts where no money moved, so they do not say "paid".
  l1_inconclusive: "vet402 tried to buy. The result was inconclusive.",
  l1_never_delivered: "vet402 tried to buy. Nothing was delivered.",
  l1_paid_not_delivered: "vet402 paid. Nothing came back.",
  l1_latest_failed: "The latest test purchase failed.",
  l1_paid_result_unseen: "vet402 paid. The result was not seen.",
  l2_mismatch: "The answer did not match its spec.",
  l2_mismatch_unexplained: "The answer did not match its spec.",
  payto_changed_unverified: "The payment address differs from the one vet402 saw before.",
  network_not_delivered: "vet402 saw no recent delivery on this network.",
  operator_blacklist: OWN_LIST_LINE,
  pay_to_on_public_sanctions_list: "The payment address is on a public sanctions list.",
};

type Reason = { code: string; max_recommendation?: string };

export function shortReason(verdict: "ALLOW" | "WARN" | "BLOCK", reasons: readonly Reason[] | undefined): string {
  const rows = reasons ?? [];
  if (verdict === "ALLOW") {
    return rows.some((r) => r.code === "l1_delivered") ? "Delivered when vet402 paid." : "Passed vet402's checks.";
  }
  const limiting = rows.filter((r) => r.max_recommendation === verdict);
  const pool = limiting.length > 0 ? limiting : rows;
  const known = pool.find((r) => r.code === "l1_paid_not_delivered") ?? pool.find((r) => Object.hasOwn(SHORT, r.code));
  if (known) return SHORT[known.code]!;
  return verdict === "WARN" ? "Read the reasons before paying." : "vet402's checks say stop.";
}
