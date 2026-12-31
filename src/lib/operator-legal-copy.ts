import {
  OPERATOR_FORMER_NAME_EN,
  OPERATOR_IS_REGISTERED,
  OPERATOR_LEGAL_NAME_EN,
  OPERATOR_LEGAL_NAME_JA,
  OPERATOR_REGISTERED_FACTS,
} from "@/lib/operator";
import { LEGAL_NOTICE_DISPLAY, LEGAL_TERMS_PRIVACY_DISPLAY } from "@/lib/legal/document-dates";

export type OperatorRegisteredFacts = typeof OPERATOR_REGISTERED_FACTS;

export type OperatorLegalContext = {
  registered?: boolean;
  facts?: OperatorRegisteredFacts;
};

function resolveContext(override?: OperatorLegalContext): {
  registered: boolean;
  facts: OperatorRegisteredFacts;
} {
  return {
    registered: override?.registered ?? OPERATOR_IS_REGISTERED,
    facts: override?.facts ?? OPERATOR_REGISTERED_FACTS,
  };
}

/** Throws when registration is on but the cutover date or tax wording is missing. */
export function assertOperatorRegistrationComplete(
  override?: OperatorLegalContext,
): void {
  const { registered, facts } = resolveContext(override);
  if (
    registered &&
    (!facts.registeredOn || !facts.taxSentenceEn || !facts.taxSentenceJa)
  ) {
    throw new Error(
      "OPERATOR_IS_REGISTERED is true but registeredOn or taxSentence is null",
    );
  }
}

const SOLE_PROP_TAX_MIDDLE =
  "vet402 operates as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a qualified invoice issuer under Japan's invoice system, so qualified invoices cannot be issued.";

const SOLE_PROP_TAX_TERMS_MIDDLE =
  "vet402 is operated as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a qualified invoice issuer under Japan's invoice system, so qualified invoices cannot be issued.";

const SOLE_PROP_TAX_PRICING_MIDDLE =
  "vet402 operates as a consumption-tax-exempt sole proprietorship in Japan and is not registered as a qualified invoice issuer.";

function operatorUntilSentence(registeredOn: string): string {
  return `Until ${registeredOn}, vet402 was operated by ${OPERATOR_FORMER_NAME_EN}, a sole proprietorship in Japan.`;
}

/** Lead sentence of "How vet402 is operated" (English), without the trailing product sentence. */
export function operatorHowOperatedIntro(
  override?: OperatorLegalContext,
  locale: "en" | "ja" = "en",
): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return `vet402 (formerly known as Vouch) is developed and operated by ${OPERATOR_FORMER_NAME_EN}, a sole proprietorship established in Japan. The product was renamed in August 2026; the operator, the service, and these pages are otherwise unchanged.`;
  }
  if (locale === "ja") {
    return `vet402（旧称 Vouch）は ${OPERATOR_LEGAL_NAME_JA}（${OPERATOR_LEGAL_NAME_EN}）が開発・運営しています。${facts.registeredOn} までは、日本の個人事業である ${OPERATOR_FORMER_NAME_EN} が運営していました。製品名は 2026年8月に変わりました。`;
  }
  return `vet402 (formerly known as Vouch) is developed and operated by ${OPERATOR_LEGAL_NAME_EN}（${OPERATOR_LEGAL_NAME_JA}）, a company established in Japan. ${operatorUntilSentence(facts.registeredOn!)} The product was renamed in August 2026.`;
}

/** Seller line under Japan's Act on Specified Commercial Transactions (English). */
export function operatorSellerLineEn(override?: OperatorLegalContext): string {
  const { registered } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return `${OPERATOR_FORMER_NAME_EN} (trade name of a sole proprietorship established in Japan)`;
  }
  return `${OPERATOR_LEGAL_NAME_EN}（${OPERATOR_LEGAL_NAME_JA}）`;
}

/** Seller line for the Japanese legal notice. */
export function operatorSellerLineJa(override?: OperatorLegalContext): string {
  const { registered } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return `${OPERATOR_FORMER_NAME_EN}（日本における個人事業の屋号）`;
  }
  return `${OPERATOR_LEGAL_NAME_JA}（${OPERATOR_LEGAL_NAME_EN}）`;
}

const ART11_EN =
  "vet402 provides these without delay on request (proviso to Article 11 of the Act). Ask by email at";
const ART11_TAIL_EN =
  "and the answer comes by email. No reason for the request is needed.";

const ART11_JA =
  "請求があれば遅滞なく開示します（特定商取引法第11条のただし書き）。メールは";

const ART11_TAIL_JA = "まで。理由の申告は不要です。返信もメールで行います。";

type ResponsibleLocale = "en" | "ja";

export function operatorResponsibleLines(
  locale: ResponsibleLocale,
  override?: OperatorLegalContext,
): { lead: string; tail: string } | { disclosed: string } {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered || (!facts.representative && !facts.address && !facts.phone)) {
    return locale === "en"
      ? { lead: ART11_EN, tail: ART11_TAIL_EN }
      : { lead: ART11_JA, tail: ART11_TAIL_JA };
  }
  const parts = [
    facts.representative
      ? locale === "en"
        ? facts.representative
        : `運営責任者: ${facts.representative}`
      : null,
    facts.address
      ? locale === "en"
        ? facts.address
        : `所在地: ${facts.address}`
      : null,
    facts.phone
      ? locale === "en"
        ? facts.phone
        : `電話番号: ${facts.phone}`
      : null,
  ].filter((part): part is string => part !== null);
  const missing =
    locale === "en"
      ? "Any item not listed here is provided without delay on request (proviso to Article 11 of the Act)."
      : "ここに無い項目は、請求があれば遅滞なく示します（特定商取引法第11条のただし書き）。";
  const disclosed = `${parts.join(locale === "en" ? ", " : "、")}${locale === "en" ? ". " : "。"}${missing}`;
  return { disclosed };
}

/** Tax paragraph in the Legal Notice price row. */
export function operatorNoticePriceTaxParagraph(
  override?: OperatorLegalContext,
  locale: "en" | "ja" = "en",
): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return locale === "ja"
      ? "表示価格は米ドルです。各請求期間に請求する額は、表示された全額です。日本の消費税はチェックアウトで上乗せしません。vet402 は日本の消費税の免税事業者として運営し、適格請求書発行事業者の登録は無いため、適格請求書は出せません。適用される価格は、支払う時に Billing の頁に出ている価格です。"
      : `Prices are in US dollars. The listed price is the full amount charged each billing period; Japan consumption tax is not added on top at checkout. ${SOLE_PROP_TAX_MIDDLE} The price that applies is the one shown on the Billing page when you pay.`;
  }
  return locale === "ja"
    ? `表示価格は米ドルです。各請求期間に請求する額は、表示された全額です。${facts.taxSentenceJa} 適用される価格は、支払う時に Billing の頁に出ている価格です。`
    : `Prices are in US dollars. The listed price is the full amount charged each billing period. ${facts.taxSentenceEn} The price that applies is the one shown on the Billing page when you pay.`;
}

/** Tax paragraph in Terms section 16. */
export function operatorTermsTaxParagraph(override?: OperatorLegalContext): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return `Prices on Billing are quoted in US dollars. The amount charged at checkout is the full price; Japan consumption tax is not added on top. ${SOLE_PROP_TAX_TERMS_MIDDLE}`;
  }
  return `Prices on Billing are quoted in US dollars. The amount charged at checkout is the full price. ${facts.taxSentenceEn}`;
}

/** Tax sentences on the Pricing page. */
export function operatorPricingTaxSentences(override?: OperatorLegalContext): {
  beforeQualified: string;
  qualifiedInvoices: string;
} {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return {
      beforeQualified: `Paid plans bill through Stripe in US dollars after an API key exists. The price shown on Billing when checkout completes is the full charge. Japan consumption tax is not added on checkout. ${SOLE_PROP_TAX_PRICING_MIDDLE}`,
      qualifiedInvoices: " Qualified invoices cannot be issued.",
    };
  }
  return {
    beforeQualified: `Paid plans bill through Stripe in US dollars after an API key exists. The price shown on Billing when checkout completes is the full charge. ${facts.taxSentenceEn}`,
    qualifiedInvoices: "",
  };
}

export function operatorNoticeRevision(override?: OperatorLegalContext): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) return LEGAL_NOTICE_DISPLAY;
  return facts.registeredOn!;
}

export function operatorTermsRevision(override?: OperatorLegalContext): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) return LEGAL_TERMS_PRIVACY_DISPLAY;
  return facts.registeredOn!;
}

/** Migration sentence for legal notice and terms when registered; null before registration. */
export function operatorTransitionSentence(override?: OperatorLegalContext): string | null {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) return null;
  return `${operatorUntilSentence(facts.registeredOn!)} vet402 is operated by ${OPERATOR_LEGAL_NAME_EN}（${OPERATOR_LEGAL_NAME_JA}）.`;
}