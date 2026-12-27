/**
 * Whether the installed @vet402/sdk can hold payments until MCP acknowledges delivery.
 */
let cached;
export async function sdkCanHold() {
    if (cached !== undefined)
        return cached;
    try {
        const sdk = (await import("@vet402/sdk"));
        cached =
            typeof sdk.acknowledgePayment === "function" && typeof sdk.recordAnswerSavedPath === "function";
    }
    catch {
        cached = false;
    }
    return cached;
}
/** MCP payment tools pass holdUntilAcknowledged only when the installed SDK supports ack. */
export async function mcpHoldUntilAcknowledged() {
    return sdkCanHold();
}
export async function loadAcknowledgeSdk() {
    if (!(await sdkCanHold()))
        return null;
    const sdk = (await import("@vet402/sdk"));
    return {
        acknowledgePayment: sdk.acknowledgePayment,
        recordAnswerSavedPath: sdk.recordAnswerSavedPath,
    };
}
/** Test-only: reset memoized capability probe. */
export function resetSdkCanHoldForTests() {
    cached = undefined;
}
