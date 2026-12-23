import { normalizeResourceUrlForAuth } from "./authorization-resource-key.js";
import { moneySummary } from "./paid-content.js";
async function report(lookup) {
    const { url, payer, method, body, paymentJournal, rpcUrl, fetch } = lookup;
    try {
        const sdk = (await import("@vet402/sdk"));
        return await sdk.findEarlierPayment({
            url: payer !== null
                ? url
                : (other) => normalizeResourceUrlForAuth(other) === normalizeResourceUrlForAuth(url),
            method,
            body: body ?? null,
            payer,
            paymentJournal,
            ...(rpcUrl === undefined ? {} : { rpcUrl }),
            ...(fetch === undefined ? {} : { fetch }),
        });
    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes("findEarlierPayment") || msg.includes("does not provide an export")) {
            return { paymentState: "may_have_paid", previousPayment: null, unreadable: true };
        }
        return { paymentState: "may_have_paid", previousPayment: null, unreadable: true };
    }
}
function earlierLine(state, url, unreadable) {
    const reasonCodes = unreadable ? ["journal_unreadable"] : [];
    return moneySummary({ state, answer: "none", url, earlier: true, status: "refused", reasonCodes });
}
/** Maps {@link EarlierPaymentReport} to tool fields. Shared by cap exits and refusal upgrades. */
export function paymentStateFromEarlierReport(earlier, url) {
    if (earlier.paymentState === "not_paid" && earlier.unreadable) {
        return { payment_state: "may_have_paid", summary: earlierLine("may_have_paid", url, true) };
    }
    if (earlier.paymentState === "not_paid") {
        return { payment_state: paymentStateWhenNoEarlierLookup(), summary: "" };
    }
    return {
        payment_state: earlier.paymentState,
        summary: earlierLine(earlier.paymentState, url, earlier.unreadable),
    };
}
/** Use when no earlier-payment lookup ran (for example session cap with no resource URL). */
export function paymentStateWhenNoEarlierLookup() {
    return "not_paid";
}
/** The only exit that turns a fresh "not_paid" refusal into paid / may_have_paid when records say so. */
export async function applyEarlierPayment(result, lookup) {
    if (result.signed || result.payment_state !== "not_paid" || lookup === null)
        return result;
    const reasons = [...(result.refuse_reasons ?? []), ...(result.reason_codes ?? [])];
    if (reasons.some((r) => r === "wallet_did_not_sign" || r === "payment_journal_unwritable"))
        return result;
    const earlier = await report(lookup);
    if (earlier.paymentState === "not_paid" && !earlier.unreadable)
        return result;
    const mapped = paymentStateFromEarlierReport(earlier, lookup.url);
    if (earlier.paymentState === "not_paid" && earlier.unreadable) {
        const withReason = { ...result };
        if (Array.isArray(withReason.reason_codes) && !withReason.reason_codes.includes("journal_unreadable")) {
            withReason.reason_codes = [...withReason.reason_codes, "journal_unreadable"];
        }
        if (Array.isArray(withReason.refuse_reasons) && !withReason.refuse_reasons.includes("journal_unreadable")) {
            withReason.refuse_reasons = [...withReason.refuse_reasons, "journal_unreadable"];
        }
        return {
            ...withReason,
            payment_state: mapped.payment_state,
            summary: [withReason.summary, mapped.summary].filter(Boolean).join(" "),
        };
    }
    const line = mapped.summary;
    const withReason = { ...result };
    if (earlier.unreadable) {
        if (Array.isArray(withReason.reason_codes) && !withReason.reason_codes.includes("journal_unreadable")) {
            withReason.reason_codes = [...withReason.reason_codes, "journal_unreadable"];
        }
        if (Array.isArray(withReason.refuse_reasons) && !withReason.refuse_reasons.includes("journal_unreadable")) {
            withReason.refuse_reasons = [...withReason.refuse_reasons, "journal_unreadable"];
        }
    }
    return {
        ...withReason,
        payment_state: mapped.payment_state,
        previous_payment: earlier.previousPayment ?? withReason.previous_payment ?? null,
        summary: [withReason.summary, line].filter(Boolean).join(" "),
    };
}
export async function earlierPaymentState(lookup) {
    return paymentStateFromEarlierReport(await report(lookup), lookup.url);
}
