import {
  OPERATOR_FORMER_NAME_EN,
  OPERATOR_IS_REGISTERED,
  OPERATOR_LEGAL_NAME_EN,
  OPERATOR_LEGAL_NAME_JA,
} from "@/lib/operator";

/** Facts filled in on the registration day (null until then). */
export const OPERATOR_REGISTERED_FACTS = {
  registeredOn: null as string | null,
  representative: null as string | null,
  address: null as string | null,
  phone: null as string | null,
  taxSentence: null as string | null,
} as const;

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
  if (registered && (!facts.registeredOn || !facts.taxSentence)) {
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

/** Lead sentence of "How vet402 is operated" (English), without the trailing product sentence. */
export function operatorHowOperatedIntro(override?: OperatorLegalContext): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (!registered) {
    return `vet402 (formerly known as Vouch) is developed and operated by ${OPERATOR_FORMER_NAME_EN}, a sole proprietorship established in Japan. The product was renamed in August 2026; the operator, the service, and these pages are otherwise unchanged.`;
  }
  return `vet402 (formerly known as Vouch) is developed and operated by ${OPERATOR_LEGAL_NAME_EN} (${OPERATOR_LEGAL_NAME_JA}), a company established in Japan. Until ${facts.registeredOn}, vet402 was operated by ${OPERATOR_FORMER_NAME_EN}, a sole proprietorship in Japan. The product was renamed in August 2026; the operator, the service, and these pages are otherwise unchanged.`;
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
  "We will provide these without delay on request (proviso to Article 11 of the Act). Ask by email at";
const ART11_TAIL_EN =
  "and we reply by email. No reason for the request is needed.";

const ART11_JA =
  "請求があれば遅滞なく開示します（特定商取引法第11条のただし書き）。メールは";

const ART11_TAIL_JA = "まで。理由の申告は不要です。返信もメールで行います。";

type ResponsibleLocale = "en" | "ja";

/** Person responsible / address / phone block when facts are not published. */
export function operatorResponsibleUsesArt11Proviso(
  facts: OperatorRegisteredFacts,
  registered: boolean,
): boolean {
  if (!registered) return true;
  return !(facts.representative && facts.address && facts.phone);
}

export function operatorResponsibleLines(
  locale: ResponsibleLocale,
  override?: OperatorLegalContext,
): { lead: string; tail: string } | { disclosed: string } {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  if (operatorResponsibleUsesArt11Proviso(facts, registered)) {
    return locale === "en"
      ? { lead: ART11_EN, tail: ART11_TAIL_EN }
      : { lead: ART11_JA, tail: ART11_TAIL_JA };
  }
  const rep = facts.representative!;
  const addr = facts.address!;
  const phone = facts.phone!;
  return locale === "en"
    ? { disclosed: `${rep}, ${addr}, ${phone}` }
    : { disclosed: `運営責任者: ${rep}、所在地: ${addr}、電話番号: ${phone}` };
}

function taxMiddle(registered: boolean, facts: OperatorRegisteredFacts): string {
  if (!registered) return SOLE_PROP_TAX_MIDDLE;
  return facts.taxSentence!;
}

function taxMiddleTerms(registered: boolean, facts: OperatorRegisteredFacts): string {
  if (!registered) return SOLE_PROP_TAX_TERMS_MIDDLE;
  return facts.taxSentence!;
}

function taxMiddlePricing(registered: boolean, facts: OperatorRegisteredFacts): string {
  if (!registered) return SOLE_PROP_TAX_PRICING_MIDDLE;
  return facts.taxSentence!;
}

/** Tax paragraph in the Legal Notice price row. */
export function operatorNoticePriceTaxParagraph(override?: OperatorLegalContext): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  const middle = taxMiddle(registered, facts);
  return `Prices are in US dollars. The listed price is the full amount charged each billing period; Japan consumption tax is not added on top at checkout. ${middle} The price that applies is the one shown on the Billing page when you pay.`;
}

/** Tax paragraph in Terms section 16. */
export function operatorTermsTaxParagraph(override?: OperatorLegalContext): string {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  const middle = taxMiddleTerms(registered, facts);
  return `Prices on Billing are quoted in US dollars. The amount charged at checkout is the full price; Japan consumption tax is not added on top. ${middle}`;
}

/** Tax sentences on the Pricing page. */
export function operatorPricingTaxSentences(override?: OperatorLegalContext): {
  beforeQualified: string;
  qualifiedInvoices: string;
} {
  const { registered, facts } = resolveContext(override);
  assertOperatorRegistrationComplete(override);
  const middle = taxMiddlePricing(registered, facts);
  if (!registered) {
    return {
      beforeQualified: `Paid plans bill through Stripe in US dollars after an API key exists. The price shown on Billing when checkout completes is the full charge. Japan consumption tax is not added on checkout. ${middle}`,
      qualifiedInvoices: " Qualified invoices cannot be issued.",
    };
  }
  return {
    beforeQualified: `Paid plans bill through Stripe in US dollars after an API key exists. The price shown on Billing when checkout completes is the full charge. Japan consumption tax is not added on checkout. ${middle}`,
    qualifiedInvoices: "",
  };
}