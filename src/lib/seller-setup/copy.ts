import type { SetupPart, Step, StepReason } from "@/lib/seller-setup/plan";

export type SellerSetupStepCopy = {
  /** One short sentence for the current reason. */
  status: string;
  /** What to do when the step is todo or unread. Null when there is no action line. */
  action: string | null;
  /** Same-site path, or null when copy alone is enough. */
  href: string | null;
};

export const SELLER_SETUP_PART_LABEL = {
  terms: "402 terms",
  protect: "Protect registration",
  receipts: "Purchase receipts",
  invoices: "Invoice page",
  test_buy: "Paid test on record",
} satisfies Record<SetupPart, string>;

export const SELLER_SETUP_STATE_LABEL = {
  done: "Done",
  todo: "To do",
  blocked: "Waiting",
  unread: "Not read",
  not_open: "Not open",
} as const;

export const SELLER_SETUP_GENERIC_ERROR = "vet402 could not complete this step. Try again in a minute.";
export const SELLER_SETUP_UNREADABLE_ANSWER = "The answer from vet402 could not be read. Try the same request again.";
export const SELLER_SETUP_ALL_DONE = "Nothing is left to do for this URL and method. The table shows what was read.";
export const SELLER_SETUP_NETWORK_ERROR = "The request did not finish. Check the connection and try again.";

export const SELLER_SETUP_STEP_COPY = {
  ok: { status: "This part is done.", action: null, href: null },
  unread: {
    status: "vet402 could not read this part, so it does not count as done or as missing.",
    action: "Press Read setup again in a minute.",
    href: null,
  },
  not_open: {
    status: "vet402 does not read this part on this page yet.",
    action: null,
    href: null,
  },
  skipped: { status: "Skipped on this request.", action: null, href: null },
  needs_terms: {
    status: "This part waits for working 402 terms.",
    action: "Fix the 402 terms on this URL first.",
    href: "/sellers/fix-first",
  },
  terms_have_problems: {
    status: "The 402 answer has no offer that vet402 can recommend to a buyer.",
    action: "Fix the 402 answer, then read the setup again.",
    href: "/sellers/fix-first",
  },
  no_offer: {
    status: "vet402 could not read an offer in the 402 answer.",
    action: "Return a clear x402 offer on HTTP 402.",
    href: "/sellers/fix-first",
  },
  not_registered: {
    status: "This shop origin is not on the Protect registry.",
    action: "Open the Protect seller signup steps.",
    href: "/sellers/protect",
  },
  pays_another_wallet: {
    status: "The wallet on the Protect registry is missing from the 402 offers.",
    action: "Use the same payTo in the 402 and on the Protect registry.",
    href: "/sellers/protect",
  },
  takes_no_new_shops: {
    status: "Protect is not taking new shops on this registry.",
    action: null,
    href: null,
  },
  no_receipt: {
    status: "The last paid test came back without a signed receipt (offer-and-receipt extension).",
    action: "Read how purchase receipts are issued and verified.",
    href: "/docs/receipts",
  },
  no_invoice_page: {
    status: "No invoice page URL is on record for this listing.",
    action: "Create an invoice page for this URL, or mark it as skipped.",
    href: null,
  },
  no_purchase: {
    status: "vet402 has no paid test on record for this URL and method yet.",
    action: "Ask for a free re-measure on the seller plan page.",
    href: "/sellers/plan#free-remeasure",
  },
  not_delivered: {
    status: "vet402 paid in the last test and the content did not come back.",
    action: "Fix the paid answer, then ask for a free re-measure.",
    href: "/sellers/plan#free-remeasure",
  },
  not_a_current_offer: {
    status: "The last paid test used an offer that is not on the current 402.",
    action: "Ask for a free re-measure of the current 402.",
    href: "/sellers/plan#free-remeasure",
  },
  older_than_last_change: {
    status: "The setup changed after the last paid test.",
    action: "Ask for a free re-measure of the setup as it is now.",
    href: "/sellers/plan#free-remeasure",
  },
} satisfies Record<StepReason, SellerSetupStepCopy>;

/** A wrong method also leaves the terms unread, and waiting does not fix it. */
const TERMS_UNREAD: SellerSetupStepCopy = {
  status: "vet402 did not get a 402 answer it could read from this URL and method.",
  action: "Check the URL and whether it takes GET or POST, then press Read setup again.",
  href: null,
};

export function stepCopy(step: Pick<Step, "part" | "reason">): SellerSetupStepCopy {
  return step.part === "terms" && step.reason === "unread" ? TERMS_UNREAD : SELLER_SETUP_STEP_COPY[step.reason];
}
