import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ORDER_UNREAD, QUOTE_UNCLEAR, protectNeverUsed, readProtectOrder, readProtectQuote, readingsWithoutProtect, } from "./buy-route.js";
import { earlierPaymentState } from "./earlier-payment.js";
import { resourceDecision } from "./resource-decision.js";
import { spendLedgerEarlyRefusal } from "./spend-ledger-notes.js";
import { resolveSpendDirectory } from "./spend-ledger-env.js";
import { PAYMENT_RPC_URL_ENV } from "./safe-pay-tool.js";
import { DEFAULT_CONTENT_CHARS } from "./paid-content.js";
import { fieldsOf, normalizeBuyAgain } from "./buy-tool-state.js";
import { sameWalletAsProtect } from "./buy-tool-wallet.js";
function verdictFromOutcome(outcome) {
    if (outcome.kind === "uncatalogued")
        return "no_record";
    const r = outcome.result;
    if (r.degraded || r.spending_halted)
        return "not_checked";
    if (r.recommendation === "BLOCK")
        return "block";
    if (r.recommendation === "WARN")
        return "warn";
    if (r.recommendation === "ALLOW")
        return "allow";
    return "not_checked";
}
function ledgerState(env, setup) {
    if (spendLedgerEarlyRefusal(setup) !== null)
        return "unreadable";
    const dir = resolveSpendDirectory(env);
    if (dir === null)
        return "off";
    try {
        readFileSync(join(dir, "ledger-v1.json"));
        return "ok";
    }
    catch (error) {
        const code = error?.code;
        if (code === "ENOENT")
            return "ok";
        return "unreadable";
    }
}
async function readQuote(child, url, method, maxUsd, protectUnreadable) {
    if (protectUnreadable || child === null)
        return QUOTE_UNCLEAR;
    const r = await child.call("protect_quote", { url, method, max_usd: maxUsd });
    if (r.fault !== null)
        return QUOTE_UNCLEAR;
    const reading = readProtectQuote(r.answer, maxUsd);
    const deposit = fieldsOf(r.answer)?.deposit_usd;
    if (reading.kind !== "ok" || deposit === undefined || deposit === 0)
        return reading;
    // This version buys nothing that needs a deposit, and not directly either: a refund is offered there.
    return QUOTE_UNCLEAR;
}
async function readOrder(child, url, method, protectUnreadable) {
    if (protectUnreadable || child === null)
        return ORDER_UNREAD;
    const r = await child.call("protect_order", { url, method });
    if (r.fault !== null)
        return ORDER_UNREAD;
    return readProtectOrder(r.answer);
}
/** What the spend ledger and the chain say of an earlier payment for this request, now. Not read counts as open. */
export async function readEarlier(input, deps, setup, signer) {
    try {
        return (await earlierPaymentState({
            url: input.url,
            method: input.method ?? "GET",
            body: input.body ?? null,
            payer: signer?.address ?? null,
            spendLedger: setup.ledger,
            fetch: deps.fetch,
            ...(deps.env[PAYMENT_RPC_URL_ENV] ? { rpcUrl: deps.env[PAYMENT_RPC_URL_ENV] } : {}),
        })).payment_state;
    }
    catch {
        return "may_have_paid";
    }
}
/**
 * Whether another program paid for this request since the call started. {@link readEarlier} says "not_paid" of a payment
 * whose answer was delivered, but one made at the same time is why Protect signed nothing. Not read counts as yes.
 */
export async function paidMeanwhile(input, deps, signer, callStart) {
    const dir = resolveSpendDirectory(deps.env);
    if (dir === null || signer === null || callStart === undefined)
        return true;
    try {
        const sdk = (await import("@vet402/sdk"));
        const { rows } = JSON.parse(readFileSync(join(dir, "ledger-v1.json"), "utf8"));
        const request = { url: input.url, method: input.method ?? "GET", body: input.body ?? null };
        const keys = new Set();
        for (const network of new Set(rows.map((row) => row.network))) {
            const key = await sdk.paymentRequestKey({ network, payer: signer.address, resource: input.url, request });
            keys.add(await sdk.spendLedgerRequestKey(key, false, network, signer.address));
        }
        return rows.some((row) => keys.has(row.requestKey) && row.state === "settled"
            && (callStart.finishedIds === null ? row.updatedAt >= callStart.atMs : !callStart.finishedIds.includes(row.id)));
    }
    catch (error) {
        return error?.code !== "ENOENT";
    }
}
async function readVerdict(input, deps) {
    if (deps.vet402Outcome !== undefined)
        return verdictFromOutcome(deps.vet402Outcome);
    try {
        return verdictFromOutcome(await resourceDecision({ url: input.url }, { role: "payer" }, input.method ?? "GET"));
    }
    catch {
        return "not_checked";
    }
}
export async function readBuySnapshot(input, deps, setup, signer, child, neverFacts, readAgain, maxUsd) {
    const method = input.method ?? "GET";
    const protectUnreadable = child === null && !protectNeverUsed(neverFacts);
    let order = await readOrder(child, input.url, method, protectUnreadable);
    // The seller is asked for a quote only when it may be paid.
    const verdict = await readVerdict(input, deps);
    const mayBuy = verdict !== "block" && verdict !== "not_checked";
    let quote = mayBuy ? await readQuote(child, input.url, method, maxUsd, protectUnreadable) : QUOTE_UNCLEAR;
    if (child === null && !protectUnreadable)
        ({ order, quote } = readingsWithoutProtect(neverFacts));
    const earlier = await readEarlier(input, deps, setup, signer);
    return {
        method,
        maxUsd,
        maxChars: input.max_content_chars ?? DEFAULT_CONTENT_CHARS,
        setup,
        signer,
        neverFacts,
        child,
        protectUnreadable,
        order,
        quote,
        earlier,
        verdict,
        readAgain,
        buyAgain: normalizeBuyAgain(input),
    };
}
export function snapshotToFacts(input, deps, snap) {
    const headers = input.headers !== undefined && Object.keys(input.headers).length > 0;
    const needsBodyOrHeaders = headers || (input.body !== undefined && snap.method === "POST");
    const child = snap.child;
    return {
        ledger: ledgerState(deps.env, snap.setup),
        walletReady: snap.signer !== null,
        sameWallet: child === null ? true : sameWalletAsProtect(deps.env),
        order: snap.order,
        readAgain: snap.readAgain,
        buyAgain: snap.buyAgain,
        earlier: snap.earlier,
        verdict: snap.verdict,
        quote: snap.quote,
        needsBodyOrHeaders,
        refund: input.refund ?? "preferred",
    };
}
