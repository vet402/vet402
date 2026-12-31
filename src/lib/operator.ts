/** Flip to true on the day the company is registered in Japan; one edit switches every public surface. */
export const OPERATOR_IS_REGISTERED = false;

/** Facts filled in on the registration day (null until then). */
export const OPERATOR_REGISTERED_FACTS = {
  registeredOn: null as string | null,
  representative: null as string | null,
  address: null as string | null,
  phone: null as string | null,
  taxSentenceEn: null as string | null,
  taxSentenceJa: null as string | null,
};

/** English legal name after registration (only stored here until then). */
export const OPERATOR_LEGAL_NAME_EN = "vet402 Inc" as const;

/** Japanese legal name after registration (only stored here until then). */
export const OPERATOR_LEGAL_NAME_JA = "株式会社vet402" as const;

/**
 * Prior operator (sole proprietorship). Use only when describing migration or historical fact,
 * not as the current public operator.
 */
export const OPERATOR_FORMER_NAME_EN = "KIZUNA Creation" as const;

export function operatorPublicNameEn(registered = OPERATOR_IS_REGISTERED): string {
  return registered ? OPERATOR_LEGAL_NAME_EN : "vet402";
}

export function operatorPublicNameJa(registered = OPERATOR_IS_REGISTERED): string {
  return registered ? OPERATOR_LEGAL_NAME_JA : "vet402";
}

/** Home footer sentence. Empty before registration, since "vet402 is run by vet402" says nothing. */
export function operatorRunByLine(registered = OPERATOR_IS_REGISTERED): string {
  return registered ? `vet402 is run by ${OPERATOR_LEGAL_NAME_EN}. ` : "";
}

/** Cite line prefix with trailing period when registered; empty before registration. */
export function operatorCitePrefix(registered = OPERATOR_IS_REGISTERED): string {
  return registered ? `${OPERATOR_LEGAL_NAME_EN}.` : "";
}

/** Start of a dataset cite (`vet402 Inc. vet402` or `vet402`). */
export function operatorCiteLead(registered = OPERATOR_IS_REGISTERED): string {
  const prefix = operatorCitePrefix(registered);
  return prefix ? `${prefix} vet402` : "vet402";
}

/** JSON-LD legalName after registration; omit the property before registration. */
export function operatorJsonLdLegalName(registered = OPERATOR_IS_REGISTERED): string | undefined {
  return registered ? OPERATOR_LEGAL_NAME_JA : undefined;
}