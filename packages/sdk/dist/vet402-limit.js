export const VET402_LIMIT_CODES = ["keyless_daily_limit", "rate_limited"];
/** The limit word of an answer, or null. `keyless_daily_limit` comes as 402 when the server offers to sell the call, else as 429. */
export function vet402LimitReasonCode(status, body) {
    if (typeof body !== "object" || body === null)
        return null;
    const word = body.error;
    if (word === "keyless_daily_limit" && (status === 429 || status === 402))
        return word;
    if (word === "rate_limited" && status === 429)
        return word;
    return null;
}
