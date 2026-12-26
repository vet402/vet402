const pendingByRequestId = new Map();
function idKey(id) {
    return typeof id === "string" ? id : String(id);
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
