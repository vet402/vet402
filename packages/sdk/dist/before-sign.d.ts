/**
 * `vet402BeforeSign(client, http)`: one line that asks vet402 about the URL the caller called, before the wallet signs.
 *
 * `@x402/fetch` and `@x402/axios` (2.23.0 and later) tell `http.onPaymentRequired` which URL answered with the 402,
 * then pass the same 402 object to `client.createPaymentPayload`. That object is the key here, so calls that run at
 * the same time on one client each keep their own URL. Only the last URL of a redirect is handed over, so use a fetch
 * with `redirect: "error"` (axios: `maxRedirects: 0`).
 *
 * The record of the called URL decides. The URL written in the 402 and a vet402 record link in it are hints: they are
 * read only when vet402 does not list the called URL, and they can stop a payment, never allow one.
 * Nothing here is imported from another payment package, and nothing is signed.
 */
import { type Vet402BeforePaymentContext, type Vet402BeforePaymentDecision, type Vet402BeforePaymentHookOptions } from "./before-payment.js";
/** The part of `x402Client` (`@x402/core`) that is used here. */
export type Vet402SigningClient = {
    onBeforePaymentCreation(hook: (ctx: Vet402BeforePaymentContext) => Promise<Vet402BeforePaymentDecision | void>): unknown;
};
/** The part of `x402HTTPClient` (`@x402/core`) that is used here. */
export type Vet402HttpClient = {
    onPaymentRequired(hook: (ctx: {
        paymentRequired?: unknown;
        requestUrl?: unknown;
    }) => Promise<void>): unknown;
};
/**
 * Asks vet402 about the called URL before each signature of `client`. Returns `http`: pass that one to
 * `wrapFetchWithPayment` or `wrapAxiosWithPayment`. A 402 whose called URL was not handed over is not signed.
 * Pass a fetch with `redirect: "error"` to the wrapper (axios: `maxRedirects: 0`). Only the last URL of a redirect is
 * handed over.
 */
export declare function vet402BeforeSign<H extends Vet402HttpClient>(client: Vet402SigningClient, http: H, options?: Vet402BeforePaymentHookOptions): H;
