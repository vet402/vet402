/** The words vet402 answers with when a read of `/resolve` or `/decision` is over a limit. */
export type Vet402LimitCode = "keyless_daily_limit" | "rate_limited";

export const VET402_LIMIT_CODES: readonly Vet402LimitCode[] = ["keyless_daily_limit", "rate_limited"];

/** The limit word of an answer, or null. `keyless_daily_limit` comes as 402 when the server offers to sell the call, else as 429. */
export function vet402LimitReasonCode(status: number, body: unknown): Vet402LimitCode | null {
  if (typeof body !== "object" || body === null) return null;
  const word = (body as { error?: unknown }).error;
  if (word === "keyless_daily_limit" && (status === 429 || status === 402)) return word;
  if (word === "rate_limited" && status === 429) return word;
  return null;
}
