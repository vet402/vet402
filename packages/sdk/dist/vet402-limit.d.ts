/** The words vet402 answers with when a read of `/resolve` or `/decision` is over a limit. */
export type Vet402LimitCode = "keyless_daily_limit" | "rate_limited";
/** The limit word of an answer, or null. `keyless_daily_limit` comes as 402 when the server offers to sell the call, else as 429. */
export declare function vet402LimitReasonCode(status: number, body: unknown): Vet402LimitCode | null;
