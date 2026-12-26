/**
 * Default payment behaviour for each vet402 answer shape. Public copy on /how-verdicts-work,
 * VERDICT_DOCS.WARN, package READMEs and llms.txt must match this table. Tests run the real
 * functions and compare to these cells.
 */
export type PaymentGuardAction = "continue" | "stop";

export type Vet402AnswerKind = "allow" | "warn" | "block" | "unlisted" | "unreadable";

export type PaymentGuardRowId = "pay_or_refuse" | "before_pay_hook" | "middleware_allow_only";

/** Canonical table (tests fill any cell they measure). */
export const WARN_PAYMENT_GUARD_TABLE: Readonly<
  Record<PaymentGuardRowId, Readonly<Record<Vet402AnswerKind, PaymentGuardAction>>>
> = {
  pay_or_refuse: {
    allow: "continue",
    warn: "stop",
    block: "stop",
    unlisted: "stop",
    unreadable: "stop",
  },
  before_pay_hook: {
    allow: "continue",
    warn: "continue",
    block: "stop",
    unlisted: "continue",
    unreadable: "continue",
  },
  middleware_allow_only: {
    allow: "continue",
    warn: "stop",
    block: "stop",
    unlisted: "stop",
    unreadable: "stop",
  },
};

export const VERDICT_WARN_PAYMENT_GUARDS_SENTENCE =
  "safePay, payOrRefuse and the middleware stop at a WARN by default. The before-payment hooks stop at a BLOCK, and stop at a WARN when you set refuseWarn.";

export const LEGACY_VERDICT_WARN_PAYMENT_GUARDS_SENTENCE =
  "The SDK and the middleware refuse a WARN unless you opt out.";

/** Integrity markdown before 2026-12-05 keeps the legacy guards sentence (blind-pr3). */
const INTEGRITY_LEGACY_WARN_GUARDS_BEFORE_MS = Date.parse("2026-12-05T00:00:00.000Z");

export function verdictWarnPaymentGuardsSentenceAt(at: Date = new Date()): string {
  return at.getTime() < INTEGRITY_LEGACY_WARN_GUARDS_BEFORE_MS
    ? LEGACY_VERDICT_WARN_PAYMENT_GUARDS_SENTENCE
    : VERDICT_WARN_PAYMENT_GUARDS_SENTENCE;
}

export function paymentGuardTableRows(): readonly {
  id: PaymentGuardRowId;
  label: string;
  allow: string;
  warn: string;
  block: string;
  unlisted: string;
  unreadable: string;
}[] {
  const cell = (a: PaymentGuardAction) => (a === "continue" ? "Continues" : "Stops");
  return (
    [
      ["pay_or_refuse", "safePay / payOrRefuse (default)"],
      ["before_pay_hook", "vet402BeforePay / vet402BeforePaymentHook (default)"],
      ["middleware_allow_only", '@vet402/middleware request gate (default policy: "allow-only")'],
    ] as const
  ).map(([id, label]) => {
    const row = WARN_PAYMENT_GUARD_TABLE[id];
    return {
      id,
      label,
      allow: cell(row.allow),
      warn: cell(row.warn),
      block: cell(row.block),
      unlisted: cell(row.unlisted),
      unreadable: cell(row.unreadable),
    };
  });
}