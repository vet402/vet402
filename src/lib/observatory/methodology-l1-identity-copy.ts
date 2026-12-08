// Methodology §7 "How vet402 buys" (L1 pipeline identity). Switches when INTEGRITY_1_3_RELEASE is set.
import { methodLimitText } from "@/lib/decision/rules-text";
import { L0_CLIENT, L1_CLIENT } from "@/lib/evidence/publishable";
import { INTEGRITY_1_3_RELEASE, type Integrity13Release } from "@/lib/decision/rules-version";
import { integrity13Active } from "@/lib/integrity/integrity-copy";

const L0_RECHECK_CLIENT = "vet402-observatory-l0-recheck/1.0";
const METHODOLOGY_SUFFIX = "(+https://vet402.com/observatory/methodology)";

/**
 * 2026-12-08: a seller who finds the vet402 User-Agent in their own logs lands on this paragraph.
 * The link carries utm_source=l1-ua so a waitlist row from it can be counted (the UA string itself is unchanged).
 */
export const SELLER_PLAN_FROM_UA_HREF = "/sellers/plan?utm_source=l1-ua";
export const SELLER_PLAN_FROM_UA_SENTENCE =
  "If vet402 bought from your endpoint, you can ask for a free re-measure at /sellers/plan, which also links to your seller record.";

export function methodologyL1IdentityHeading(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): string {
  return integrity13Active(at, release) ? "How vet402 buys" : "vet402 buys under its own name";
}

/** Plain text for tests and claims extraction (no HTML entities). */
export function methodologyL1IdentityBodyPlain(
  at: Date = new Date(),
  release: Integrity13Release | null = INTEGRITY_1_3_RELEASE,
): string {
  const uaList = `${L0_CLIENT}, ${L0_RECHECK_CLIENT} and ${L1_CLIENT}, each with ${METHODOLOGY_SUFFIX}`;
  const covertCorrection =
    ' Until 2026-09-05 this page said purchases were made "covertly". That was never true of the implementation. The correction is on /corrections.';

  if (!integrity13Active(at, release)) {
    return (
      `Every request in this pipeline (the unpaid L0 probe, the unpaid read of the 402 challenge, and the paid request itself) carries a User-Agent that says who vet402 is and links back to this page: ${uaList}. ` +
      "There is no rotation, no disguise and no attempt to look like an ordinary buyer. A seller who wants to treat vet402 differently can, and can do so from the first byte of the request. " +
      "A purchase that succeeds for vet402 does not stand in for another buyer. The same seller can return a different answer to a request that does not carry this User-Agent, and this row does not show what that buyer received. " +
      SELLER_PLAN_FROM_UA_SENTENCE +
      covertCorrection
    );
  }

  return (
    `Most requests in this pipeline (the unpaid L0 probe, the unpaid read of the 402 challenge, and most paid requests) carry a User-Agent that says who vet402 is and links back to this page: ${uaList}. ` +
    "They are paid from wallets listed on /wallets. A share of purchases, set by a published parameter, is made from wallets that are not listed while in use, " +
    "so that a seller cannot recognise vet402 and answer it differently. " +
    "Those purchases do not carry the vet402 User-Agent while the wallet is in use. The User-Agent is published with the wallet when it retires. " +
    "Each such purchase is recorded in the ledger on the day it is made, with a commitment to the payer and transaction, and is included in that day's anchored root. " +
    "The payer and transaction themselves are published when the wallet is retired. Blind purchase rows join past-day rollups only after the wallet retires. " +
    `${methodLimitText(at, release)} ` +
    SELLER_PLAN_FROM_UA_SENTENCE +
    covertCorrection
  );
}