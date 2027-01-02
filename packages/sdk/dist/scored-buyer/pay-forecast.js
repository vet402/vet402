import { jcsSha256Hex } from "../role-decision.js";
import { kindOf } from "./kind.js";
import { forecastQuery } from "./query.js";
const USDC_UNITS = 1_000_000;
/** After `validBefore`, by the time of a final block. */
const EXPIRED_AFTER_SEC = 300;
/** A later block time is not in seconds. */
const MAX_BLOCK_SEC = 10_000_000_000;
const UNKNOWN = { state: "unknown", paid_units: 0, receipt_sha256: null, read: null };
const NOT_PAID = { state: "not_paid", paid_units: 0, receipt_sha256: null, read: null };
const unitsOf = (amount) => (/^[1-9][0-9]{0,15}$/.test(amount) ? Number(amount) : Number.NaN);
/** What one safePay call means for the purchase. A payment that may still arrive, or whose amount is not clear, is `unknown`. */
export async function forecastOutcome(result, at) {
    const signed = result.attempts.some((a) => a.signed);
    if (result.status === "already_paid") {
        // An earlier call paid, and its answer is gone.
        const units = unitsOf(result.previousPayment?.amount ?? "");
        return result.paymentState === "paid" && Number.isSafeInteger(units) ? { state: "not_delivered", paid_units: units, receipt_sha256: null, read: null } : UNKNOWN;
    }
    if (result.status === "authorization_pending")
        return UNKNOWN;
    if (result.paymentState === "not_paid")
        return signed || result.receipt !== null ? UNKNOWN : NOT_PAID;
    if (result.paymentState !== "paid" || result.receipt === null)
        return UNKNOWN;
    const { version, message, signature } = result.receipt;
    const paid_units = unitsOf(message.amount);
    if (!Number.isSafeInteger(paid_units))
        return UNKNOWN;
    const receipt_sha256 = jcsSha256Hex({ version, message, signature });
    if (result.delivery?.delivered !== true || result.response === null)
        return { state: "not_delivered", paid_units, receipt_sha256, read: null };
    let read = null;
    try {
        const got = kindOf(at.station)?.read({ body: await result.response.clone().json(), subject: at.station, date: at.local_date });
        if (got?.ok)
            read = { value_dc: got.value_dc, period_start_ms: got.period_start_ms, period_end_ms: got.period_end_ms };
    }
    catch {
        // The payment stands. The answer holds no forecast that can be read.
    }
    return { state: "delivered", paid_units, receipt_sha256, read };
}
/**
 * `pay` and `settle` for `runScoredDay`. `pay` makes one safePay call for one shop, station and date, always under the
 * same idempotency key. `settle` never pays. It reads the journal and the chain.
 */
export function forecastPayer(input) {
    const { safePay: payOnce, options, journal, readPayment, role } = input;
    const shapes = new Map(Object.entries(input.shapes));
    for (const [shop, shape] of shapes) {
        if (["KSEA", "EUR-USD"].every((subject) => forecastQuery(shape, subject, "2027-02-03") === null))
            throw new Error("forecast_shape_unsupported");
        // One spelling per URL, because the idempotency key holds the shop as text. No login and no query of its own.
        const url = URL.canParse(shop) ? new URL(shop) : null;
        if (url === null || shop !== `${url.origin}${url.pathname}`)
            throw new Error("forecast_shop_invalid");
    }
    const keyOf = (p) => {
        if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(p.local_date))
            throw new Error("forecast_date_invalid");
        return jcsSha256Hex({ type: "vet402.forecast_purchase.v1", role, shop: p.shop, station: p.station, local_date: p.local_date });
    };
    const urlOf = ({ shop, station, local_date }) => {
        const shape = shapes.get(shop);
        const query = shape === undefined ? null : forecastQuery(shape, station, local_date);
        if (query === null)
            throw new Error("forecast_request_unknown");
        const url = new URL(shop);
        for (const [name, value] of Object.entries(query))
            url.searchParams.set(name, value);
        return url.href;
    };
    return {
        async pay(p) {
            const result = await payOnce(urlOf(p), { method: "GET" }, {
                ...options,
                maxUsd: p.max_units / USDC_UNITS,
                idempotencyKey: keyOf(p),
                paymentJournal: journal,
                // Another shop's forecast must not be scored under this one.
                fallback: "off",
                maxAttempts: 1,
                allowRepeatPayment: false,
            });
            return forecastOutcome(result, p);
        },
        async settle(purchase) {
            const record = await journal.get(keyOf(purchase));
            // No record means that the run stopped before it signed, or that the journal was lost.
            if (!record || record.resource !== urlOf(purchase))
                return UNKNOWN;
            if (record.state === "unsigned")
                return NOT_PAID;
            const chain = await readPayment(record);
            if (chain === null)
                return UNKNOWN;
            if (chain.found) {
                const paid_units = unitsOf(record.amount);
                const same = chain.amount === record.amount && chain.to.toLowerCase() === record.payTo.toLowerCase();
                // Paid, and the answer was lost with the run that bought it.
                return same && Number.isSafeInteger(paid_units) ? { state: "not_delivered", paid_units, receipt_sha256: null, read: null } : UNKNOWN;
            }
            const end = /^[0-9]{1,15}$/.test(record.validBefore) ? Number(record.validBefore) : Number.NaN;
            return chain.final_block_sec < MAX_BLOCK_SEC && chain.final_block_sec >= end + EXPIRED_AFTER_SEC ? NOT_PAID : UNKNOWN;
        },
    };
}
