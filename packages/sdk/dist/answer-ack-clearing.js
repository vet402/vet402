/** MCP stdio may still be clearing `answerPending` on disk while the client already sent the next tool call. */
const WAIT_MS = 2000;
const POLL_MS = 4;
let clearing = 0;
/** Marks one in-flight response write + journal/ledger ack. Call the returned function when finished (success or failed write). */
export function beginAnswerAckClearing() {
    clearing += 1;
    let ended = false;
    return () => {
        if (ended)
            return;
        ended = true;
        clearing = Math.max(0, clearing - 1);
    };
}
/** Payment tools call this before reading the journal or spend ledger. */
export async function waitBeforeReadingPaymentStores() {
    if (clearing === 0)
        return;
    const deadline = Date.now() + WAIT_MS;
    while (clearing > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, POLL_MS));
    }
}
