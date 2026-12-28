/** WARN は、AI 向けの入口（/index.md）と同じく「払わずに人へ」。人が読む頁でも同じ文なので「あなたの利用者」とは書かない。 */
/** Plain-language next step after ALLOW / WARN / BLOCK (home paste and MCP check_x402_seller). ADVICE §4. */
export function verdictNextStep(
  recommendation: "ALLOW" | "WARN" | "BLOCK",
  reasonCodes?: readonly string[],
  /** 最後に届いた購入の条件。null（XRPL など）と Hedera は 402 と比べられないので、ALLOW でも人へ。渡さなければ見ない。 */
  terms?: { network: string } | null,
): string {
  if (recommendation === "ALLOW") {
    if (terms === null || (terms && /^(?:xrpl|hedera):/i.test(terms.network))) {
      return "The terms of a 402 cannot be compared with this record. Hold the payment until a person decides.";
    }
    return "Pay only if what you are about to send matches this record: same recipient, token, network, and amount. Payment can still fail after you pay.";
  }
  if (recommendation === "WARN") {
    if (reasonCodes?.includes("l1_latest_failed")) {
      return "The latest paid call to this seller failed. Do not pay until a newer delivery is on record.";
    }
    if (reasonCodes?.includes("l1_paid_not_delivered")) {
      return "vet402 made a payment here that moved on chain, and no delivery came back after it. Hold the payment until a person decides, or pick another URL.";
    }
    if (reasonCodes?.includes("payto_changed_unverified")) {
      return "The recipient changed, and vet402 has no delivery to the new one. Hold the payment until a person decides, or pick another URL.";
    }
    if (reasonCodes?.includes("l1_not_attempted")) {
      const probe = reasonCodes.includes("l0_pass") ? " An unpaid probe returned a valid 402." : "";
      return `vet402 has no paid test of this listing on record.${probe} Hold the payment until a person decides, or pick a seller with a record.`;
    }
    return "Treat this as uncertain. The record is old or incomplete. Hold the payment until a person decides, or pick another URL.";
  }
  return "Do not pay this URL on the current record.";
}

export const NO_RECORD_NEXT =
  "This is not a BLOCK. It means vet402 has not paid it yet." as const;