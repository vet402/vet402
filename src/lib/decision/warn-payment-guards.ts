/**
 * Default payment behaviour for each vet402 answer shape. Public copy on /how-verdicts-work,
 * VERDICT_DOCS.WARN, package READMEs and llms.txt must match this table. Tests run the real
 * functions and compare to these cells.
 */
export type PaymentGuardAction = "continue" | "stop" | "stop_unless_payee_allow";

export type Vet402AnswerKind =
  | "allow"
  | "warn"
  | "block"
  | "unlisted_base"
  | "unlisted_solana"
  | "unreadable"
  | "terms_mismatch";

export type PaymentGuardRowId =
  | "pay_or_refuse"
  | "before_pay"
  | "before_pay_refuse_warn"
  | "before_payment_hook"
  | "before_payment_hook_refuse_warn"
  | "middleware_allow_only";

/** Canonical table (tests fill any cell they measure). */
export const WARN_PAYMENT_GUARD_TABLE: Readonly<
  Record<PaymentGuardRowId, Readonly<Record<Vet402AnswerKind, PaymentGuardAction>>>
> = {
  pay_or_refuse: {
    allow: "continue",
    warn: "stop",
    block: "stop",
    unlisted_base: "stop_unless_payee_allow",
    unlisted_solana: "stop",
    unreadable: "stop",
    terms_mismatch: "stop",
  },
  before_pay: {
    allow: "continue",
    warn: "continue",
    block: "stop",
    unlisted_base: "continue",
    unlisted_solana: "continue",
    unreadable: "continue",
    terms_mismatch: "continue",
  },
  before_pay_refuse_warn: {
    allow: "continue",
    warn: "stop",
    block: "stop",
    unlisted_base: "continue",
    unlisted_solana: "continue",
    unreadable: "continue",
    terms_mismatch: "continue",
  },
  before_payment_hook: {
    allow: "continue",
    warn: "continue",
    block: "stop",
    unlisted_base: "continue",
    unlisted_solana: "continue",
    unreadable: "continue",
    terms_mismatch: "stop",
  },
  before_payment_hook_refuse_warn: {
    allow: "continue",
    warn: "continue",
    block: "stop",
    unlisted_base: "continue",
    unlisted_solana: "continue",
    unreadable: "continue",
    terms_mismatch: "stop",
  },
  middleware_allow_only: {
    allow: "continue",
    warn: "stop",
    block: "stop",
    unlisted_base: "stop",
    unlisted_solana: "stop",
    unreadable: "stop",
    terms_mismatch: "continue",
  },
};

export const VERDICT_WARN_PAYMENT_GUARDS_SENTENCE =
  "safePay, payOrRefuse and the middleware stop at a WARN by default. vet402BeforePay stops at a WARN only when you set refuseWarn. vet402BeforePaymentHook and vet402OnPaymentRequested have no WARN setting: a WARN goes ahead when the payment terms match.";

/** Operator-benchmark note: default SDK and middleware policy, paired with WARN caveats. */
export const VERDICT_SDK_DEFAULT_POLICY_SENTENCE = VERDICT_WARN_PAYMENT_GUARDS_SENTENCE;

export const LEGACY_VERDICT_WARN_PAYMENT_GUARDS_SENTENCE =
  "The SDK and the middleware refuse a WARN unless you opt out.";

/** Integrity markdown before 2026-12-05 keeps the legacy guards sentence (blind-pr3). */
const INTEGRITY_LEGACY_WARN_GUARDS_BEFORE_MS = Date.parse("2026-12-05T00:00:00.000Z");

export function verdictWarnPaymentGuardsSentenceAt(at: Date = new Date()): string {
  return at.getTime() < INTEGRITY_LEGACY_WARN_GUARDS_BEFORE_MS
    ? LEGACY_VERDICT_WARN_PAYMENT_GUARDS_SENTENCE
    : VERDICT_WARN_PAYMENT_GUARDS_SENTENCE;
}

const CELL_LABEL: Record<PaymentGuardAction, string> = {
  continue: "Continues",
  stop: "Stops",
  stop_unless_payee_allow: "Stops (on Base, continues when the payee scores ALLOW)",
};

export function paymentGuardTableRows(): readonly {
  id: PaymentGuardRowId;
  label: string;
  allow: string;
  warn: string;
  block: string;
  unlistedBase: string;
  unlistedSolana: string;
  unreadable: string;
  termsMismatch: string;
}[] {
  const cell = (a: PaymentGuardAction) => CELL_LABEL[a];
  return (
    [
      ["pay_or_refuse", "safePay / payOrRefuse (default)"],
      ["before_pay", "vet402BeforePay (default)"],
      ["before_pay_refuse_warn", "vet402BeforePay (refuseWarn)"],
      ["before_payment_hook", "vet402BeforePaymentHook / vet402OnPaymentRequested (default)"],
      [
        "before_payment_hook_refuse_warn",
        "vet402BeforePaymentHook / vet402OnPaymentRequested (refuseWarn passed, no WARN setting)",
      ],
      [
        "middleware_allow_only",
        "@vet402/middleware request gate (default: WARN, BLOCK, no record, and unreadable stop; terms not read)",
      ],
    ] as const
  ).map(([id, label]) => {
    const row = WARN_PAYMENT_GUARD_TABLE[id];
    return {
      id,
      label,
      allow: cell(row.allow),
      warn: cell(row.warn),
      block: cell(row.block),
      unlistedBase: cell(row.unlisted_base),
      unlistedSolana: cell(row.unlisted_solana),
      unreadable: cell(row.unreadable),
      termsMismatch: cell(row.terms_mismatch),
    };
  });
}