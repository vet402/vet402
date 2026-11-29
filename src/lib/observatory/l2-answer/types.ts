/** Declared recipe kinds vet402 can verify offline from stored purchase data. */
export type L2AnswerKind = "echo" | "sha256_hex" | "mul" | "scale";

export type L2AnswerRecipe =
  | { kind: "echo"; fields?: string[] }
  | { kind: "sha256_hex"; in: string; out: string }
  | { kind: "mul"; left: string; right: string; out: string }
  | { kind: "scale"; in: string; out: string; factor: number };

export type L2AnswerScope = "in_scope" | "out_of_scope";

export type L2AnswerOutcome = "verified" | "mismatch" | "not_checked";

export type L2AnswerResult = {
  scope: L2AnswerScope;
  outcome: L2AnswerOutcome;
  kind: L2AnswerRecipe["kind"] | null;
  /** Present when mismatch or verified. */
  detail?: string;
};