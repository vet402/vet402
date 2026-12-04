/** English label for the public operator / publisher (legal name in Japan: 株式会社vet402). */
export const OPERATOR_LEGAL_NAME_EN = "vet402 Inc" as const;

/** Same name with the sentence-ending period used in cite lines (`Name. vet402 …`). */
export function operatorCitePrefix(): string {
  return `${OPERATOR_LEGAL_NAME_EN}.`;
}

/** Japanese legal name of the operator. */
export const OPERATOR_LEGAL_NAME_JA = "株式会社vet402" as const;

/**
 * Prior operator (sole proprietorship). Use only when describing migration or historical fact,
 * not as the current public operator.
 */
export const OPERATOR_FORMER_NAME_EN = "KIZUNA Creation" as const;