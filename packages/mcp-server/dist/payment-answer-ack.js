export function paymentNonceFromPayIfTrusted(result) {
    return typeof result.nonce === "string" && result.nonce.length > 0 ? result.nonce : null;
}
const pendingByRequestId = new Map();
function idKey(id) {
    return typeof id === "string" ? id : String(id);
}
/** Register (or on abort, persist saved answer path) after a paying tool built its payload. */
export async function planPaymentAckAfterTool(extra, input) {
    if (extra.signal.aborted) {
        dropPaymentAck(extra.requestId);
        if (input.nonce !== null &&
            input.paid &&
            typeof input.savedPath === "string" &&
            input.savedPath.length > 0) {
            const { recordAnswerSavedPath } = await import("../../sdk/dist/acknowledge-payment.js");
            await recordAnswerSavedPath({
                nonce: input.nonce,
                path: input.savedPath,
                paymentJournal: input.paymentJournal,
                spendLedger: input.spendLedger,
            });
        }
        try {
            const { acknowledgePayment } = await import("../../sdk/dist/acknowledge-payment.js");
            if (input.nonce !== null) {
                await acknowledgePayment({ nonce: input.nonce, paymentJournal: input.paymentJournal, spendLedger: input.spendLedger });
            }
        }
        catch { }
        return;
    }
    if (input.nonce !== null && input.paid) {
        registerPaymentAck(extra.requestId, {
            nonce: input.nonce,
            paymentJournal: input.paymentJournal,
            spendLedger: input.spendLedger,
        });
    }
}
export function registerPaymentAck(requestId, registration) {
    if (registration.nonce.trim() === "")
        return;
    pendingByRequestId.set(idKey(requestId), registration);
}
export function dropPaymentAck(requestId) {
    pendingByRequestId.delete(idKey(requestId));
}
function responseId(message) {
    if (typeof message !== "object" || message === null || !("id" in message))
        return undefined;
    const id = message.id;
    return id === undefined ? undefined : id;
}
/** Patch `transport.send` so acknowledged payments clear `answerPending` after the response is written. */
export function installPaymentAckOnStdioTransport(transport) {
    const send = transport.send.bind(transport);
    transport.send = async (message) => {
        await send(message);
        const rpcId = responseId(message);
        if (rpcId === undefined)
            return;
        const key = idKey(rpcId);
        const reg = pendingByRequestId.get(key);
        if (reg === undefined)
            return;
        pendingByRequestId.delete(key);
        try {
            const { acknowledgePayment } = await import("../../sdk/dist/acknowledge-payment.js");
            await acknowledgePayment({
                nonce: reg.nonce,
                paymentJournal: reg.paymentJournal,
                spendLedger: reg.spendLedger,
            });
        }
        catch {
            // A failed ack leaves answerPending set, which blocks repeat payment on the safe side.
        }
    };
}
