/**
 * pay(url, init, { account }): check an x402 seller with vet402, then pay it.
 *
 * This file adds no second judgment. Every decision to sign stays in payOrRefuse. pay() only reads
 * the seller's unpaid 402 so the caller does not have to supply payTo and price, then hands those
 * values to payOrRefuse, which reads the 402 again and refuses when they no longer match.
 *
 * Transport: vet402 reads stop on {@link PayOptions.requestTimeoutMs} and caller abort. Unpaid seller
 * probes wait only for headers within that limit and close the connection when headers time out.
 * After payment is sent, the call waits for headers up to {@link PayOptions.paidResponseTimeoutMs}
 * or caller abort. That wait owns an AbortController on the payment request, so a timeout or a
 * caller abort cuts the request. The call then returns failed with signed and nonce if headers
 * never arrived. Once headers have arrived, that wait no longer cuts the body.
 *
 * Default: only ALLOW pays. WARN needs allowWarn. A URL vet402 has no record of needs allowUnknown.
 */
import { profileFor } from "./chain-profile.js";
import { DEFAULT_API_URL, DEFAULT_REQUEST_TIMEOUT_MS } from "./index.js";
import { decodeChallenge, DEFAULT_MAX_PER_TX_USD, firstProtocolEligibleAmountMicros, payOrRefuse, } from "./pay-or-refuse.js";
import { spendLedgerCallStart } from "./spend-ledger.js";
import { assertRpcUrls, callRpcUrl, crossChainOf, handDown, handedDown, paymentRequestKey, reportEarlierPayment, } from "./payment-guard.js";
import { assertAnswerLimits } from "./paid-answer.js";
import { assertSellerRequest, readChallengeHeader } from "./seller-request.js";
import { sameAddress } from "./terms-match.js";
const USDC_UNITS = 1_000_000;
/** Appended to `summary` on {@link PayResult} when vet402 answered `network_unmatched` (reason codes stay unchanged). */
export const PAY_NETWORK_UNMATCHED_SUMMARY = "vet402 has a listing for this URL on another network, and none on the one you are paying on.";
const WALLET_RE = /^0x[a-fA-F0-9]{40}$/;
const AMOUNT_RE = /^[1-9][0-9]*$/;
const PAYMENT_HEADERS = ["payment-signature", "x-payment"];
/** Default wall-clock limit for paid seller response headers after a payment is sent. */
export const DEFAULT_PAID_RESPONSE_TIMEOUT_MS = 120_000;
function assertBoundedTimeoutMs(ms, code) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1 || ms > 2_147_483_647 || Math.trunc(ms) !== ms) {
        throw new Error(`${code}: pass an integer from 1 through 2147483647`);
    }
    return ms;
}
function operationTimedOut() {
    return new DOMException("The operation timed out", "TimeoutError");
}
/** Reject when `signal` aborts even if the underlying fetch ignores `signal`. */
function raceAbort(promise, signal) {
    if (signal?.aborted) {
        // The fetch already started, so its own rejection must not go unhandled (it would crash Node).
        promise.catch(() => undefined);
        throw signal.reason ?? new DOMException("The operation was aborted", "AbortError");
    }
    if (signal == null)
        return promise;
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort);
        promise.then((value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
        }, (reason) => {
            signal.removeEventListener("abort", onAbort);
            reject(reason);
        });
    });
}
function refused(reason, recommendation = null) {
    return { status: "refused", response: null, recommendation, reasonCodes: [reason], signed: false, txHash: null, receipt: null, paymentState: "not_paid", previousPayment: null };
}
function assertReplayableBody(body) {
    const ok = body === undefined ||
        body === null ||
        typeof body === "string" ||
        body instanceof URLSearchParams ||
        body instanceof ArrayBuffer ||
        ArrayBuffer.isView(body);
    if (!ok)
        throw new Error("invalid_body: pass a string, URLSearchParams or bytes, because the request is sent more than once");
}
/** Micros of the accept `payOrRefuse` would choose, or null when none can be read. */
function readOfferMicros(raw, profile) {
    if (!raw)
        return null;
    const selected = decodeChallenge(raw, "evm", profile, false);
    if (!selected || !selected.eligible)
        return null;
    const amount = selected.accept.amount;
    if (typeof amount !== "string" || !AMOUNT_RE.test(amount))
        return null;
    try {
        const micros = BigInt(amount);
        if (micros <= 0n)
            return null;
        return micros;
    }
    catch {
        return null;
    }
}
function parseExactAcceptsLoose(raw) {
    if (!raw)
        return "unreadable";
    try {
        const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
        if (!Array.isArray(parsed.accepts))
            return "unreadable";
        const accepts = [];
        for (const item of parsed.accepts) {
            if (typeof item !== "object" || item === null)
                continue;
            const accept = item;
            const amount = accept.amount ?? accept.maxAmountRequired;
            if (accept.scheme !== "exact")
                continue;
            if (typeof accept.network !== "string" || typeof accept.asset !== "string")
                continue;
            if (typeof accept.payTo !== "string" || accept.payTo.length === 0)
                continue;
            if (typeof amount !== "string" || !AMOUNT_RE.test(amount))
                continue;
            accepts.push({ network: accept.network, asset: accept.asset, payTo: accept.payTo });
        }
        return { accepts };
    }
    catch {
        return "unreadable";
    }
}
function acceptMatchesQuotedBound(fields, bound) {
    if (fields.network !== bound.network)
        return false;
    if (fields.asset.toLowerCase() !== bound.asset.toLowerCase())
        return false;
    if (bound.payTo !== undefined && !sameAddress(fields.payTo, bound.payTo))
        return false;
    return true;
}
/** Quoted buy: readable 402 with no accept matching the bind → stale; unreadable 402 → eligible-none. */
function quotedAcceptEarlyRefusal(raw, bound) {
    const parsed = parseExactAcceptsLoose(raw);
    if (parsed === "unreadable")
        return "no_eligible_accept";
    if (parsed.accepts.length === 0)
        return "quote_stale";
    if (!parsed.accepts.some((a) => acceptMatchesQuotedBound(a, bound)))
        return "quote_stale";
    return null;
}
/** The offer `payOrRefuse` would choose on this chain. Null when none can be read. */
function readOffer(raw, profile) {
    if (!raw)
        return null;
    const selected = decodeChallenge(raw, "evm", profile, false);
    if (!selected || !selected.eligible)
        return null;
    if (!WALLET_RE.test(selected.accept.payTo))
        return null;
    const amount = selected.accept.amount;
    if (typeof amount !== "string" || !AMOUNT_RE.test(amount))
        return null;
    try {
        if (BigInt(amount) <= 0n)
            return null;
    }
    catch {
        return null;
    }
    return {
        payTo: selected.accept.payTo,
        amountUsd: Number(amount) / USDC_UNITS,
        amount,
        network: selected.accept.network,
        asset: selected.accept.asset,
    };
}
export async function pay(url, init, options) {
    if (typeof url !== "string" && !(url instanceof URL)) {
        throw new Error("invalid_url: pass the URL as a string or URL, and put the method, headers and body in init");
    }
    const resource = String(url);
    if (new URL(resource).protocol !== "https:")
        throw new Error("invalid_url: the seller URL must use https");
    if (!options || options.account === undefined || options.account === null)
        throw new Error("invalid_payer: pass account");
    const callStart = options.callStart ?? (options.spendLedger === undefined ? undefined : await spendLedgerCallStart(options.spendLedger));
    const maxUsd = options.maxUsd ?? DEFAULT_MAX_PER_TX_USD;
    if (typeof maxUsd !== "number" || !Number.isFinite(maxUsd) || maxUsd <= 0)
        throw new Error("invalid_max_usd: pass a positive number");
    const requestTimeoutMs = assertBoundedTimeoutMs(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, "invalid_request_timeout_ms");
    const paidResponseTimeoutMs = assertBoundedTimeoutMs(options.paidResponseTimeoutMs ?? DEFAULT_PAID_RESPONSE_TIMEOUT_MS, "invalid_paid_response_timeout_ms");
    const network = options.network ?? "base";
    const profile = profileFor(network);
    assertRpcUrls(options.rpcUrls);
    assertReplayableBody(init?.body);
    assertAnswerLimits(options);
    const method = (init?.method ?? "GET").toUpperCase();
    assertSellerRequest({ method, headers: init?.headers, body: init?.body });
    const request = {
        ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
        network: profile.network,
        payer: String(options.account.address),
        resource,
        request: { method, body: (init?.body ?? null) },
    };
    const journal = options.paymentJournal ?? null;
    const startedAtMs = callStart?.atMs ?? Date.now();
    // Read here, before the seller is asked, so a delivery on another chain during this call is seen as a change.
    const outer = handedDown(options);
    const crossChain = journal === null ? outer : await crossChainOf(request, { journal, startedAtMs, also: outer });
    const baseFetch = options.fetch ?? globalThis.fetch;
    const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
    // Every request to the seller carries the caller's method, headers and body. A URL with no record
    // can only pass through the payee score, so that read is closed unless the caller allowed it.
    const timeoutSignal = (ms = requestTimeoutMs) => {
        const timeout = AbortSignal.timeout;
        return typeof timeout === "function" ? timeout(ms) : undefined;
    };
    const combineAbortSignals = (signals) => {
        const live = signals.filter((s) => s !== undefined);
        if (live.length === 0)
            return undefined;
        if (live.length === 1)
            return live[0];
        const any = AbortSignal.any;
        if (typeof any === "function")
            return any(live);
        const controller = new AbortController();
        const onAbort = () => {
            for (const s of live)
                s.removeEventListener("abort", onAbort);
            const aborted = live.find((s) => s.aborted);
            controller.abort(aborted?.reason ?? new DOMException("The operation was aborted", "AbortError"));
        };
        for (const s of live) {
            if (s.aborted) {
                onAbort();
                break;
            }
            s.addEventListener("abort", onAbort, { once: true });
        }
        return controller.signal;
    };
    const vet402ReadSignal = (caller) => {
        const timed = timeoutSignal();
        if (caller === undefined)
            return timed;
        if (timed === undefined)
            return caller;
        return combineAbortSignals([caller, timed]);
    };
    /** Close the transport on header timeout while still allowing the response body to finish once headers land. */
    const headerCloseGate = (caller, ms) => {
        const controller = new AbortController();
        let timer = setTimeout(() => {
            controller.abort(operationTimedOut());
        }, ms);
        const fetchParts = [controller.signal];
        if (caller !== undefined)
            fetchParts.push(caller);
        const stopTimer = () => {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
        };
        const closeTransport = () => {
            stopTimer();
            if (!controller.signal.aborted)
                controller.abort(operationTimedOut());
        };
        return {
            fetchSignal: combineAbortSignals(fetchParts),
            waitSignal: vet402ReadSignal(caller),
            onHeaders: stopTimer,
            closeTransport,
        };
    };
    /**
     * True once a signed request went to the seller. Until then an abort of the caller ends every read at once, and a
     * chain read that was cut leaves an earlier payment at "may_have_paid". After it, the chain is read to the end.
     */
    let paymentLeft = false;
    const guardedFetch = async (input, callInit) => {
        const target = input instanceof Request ? input.url : String(input);
        const signal = callInit?.signal ?? init?.signal ?? undefined;
        const callMethod = (callInit?.method ?? "GET").toUpperCase();
        const isAttestPost = target === `${apiBase}/payments/x402` && callMethod === "POST";
        if (target.startsWith(`${apiBase}/payees/`) && options.allowUnknown !== true) {
            throw new Error("unknown_seller_not_allowed");
        }
        // What ends a request that carries no payment.
        const ends = [callInit?.signal, ...(paymentLeft ? [] : [init?.signal])].filter((s) => s != null);
        const readSignal = ends.length === 0 ? signal : combineAbortSignals(ends);
        if (target !== resource) {
            if (isAttestPost) {
                const gate = headerCloseGate(undefined, requestTimeoutMs);
                try {
                    const attestInit = { ...callInit, signal: gate.fetchSignal };
                    const res = await raceAbort(baseFetch(input, attestInit), gate.waitSignal);
                    // Stop the header timer once the answer is in, or it keeps the process alive for requestTimeoutMs.
                    gate.onHeaders();
                    return res;
                }
                catch (err) {
                    gate.closeTransport();
                    throw err;
                }
            }
            const gate = headerCloseGate(readSignal, requestTimeoutMs);
            if (gate.waitSignal?.aborted)
                throw gate.waitSignal.reason ?? new DOMException("The operation was aborted", "AbortError");
            try {
                const res = await raceAbort(baseFetch(input, { ...callInit, signal: gate.fetchSignal }), gate.waitSignal);
                gate.onHeaders();
                const body = await raceAbort(res.arrayBuffer(), gate.waitSignal);
                return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
            }
            catch (err) {
                gate.closeTransport();
                throw err;
            }
        }
        const headers = new Headers(init?.headers);
        for (const k of PAYMENT_HEADERS)
            headers.delete(k);
        const extra = new Headers(callInit?.headers);
        for (const k of PAYMENT_HEADERS) {
            const v = extra.get(k);
            if (v !== null)
                headers.set(k, v);
        }
        const isPaid = headers.has("payment-signature") || headers.has("x-payment");
        // A redirect could carry the signed payment to a host nobody checked, so it is never followed.
        // An abort that lands before the paid request leaves stops it. Once the request has left, the
        // header wait's AbortController cuts it if that wait is interrupted. After headers arrive, the
        // listener is removed so the body is not cut.
        if (signal?.aborted || (!paymentLeft && init?.signal?.aborted)) {
            throw (signal?.aborted ? signal : init?.signal)?.reason ?? new DOMException("The operation was aborted", "AbortError");
        }
        if (isPaid) {
            paymentLeft = true;
            const paidController = new AbortController();
            const paidFetchInit = {
                ...init,
                ...callInit,
                method,
                headers,
                body: init?.body,
                redirect: "error",
                signal: paidController.signal,
            };
            const paidWaitParts = [];
            const paidTimed = timeoutSignal(paidResponseTimeoutMs);
            if (paidTimed !== undefined)
                paidWaitParts.push(paidTimed);
            if (signal !== undefined)
                paidWaitParts.push(signal);
            const paidWaitSignal = paidWaitParts.length === 0 ? undefined : paidWaitParts.length === 1 ? paidWaitParts[0] : combineAbortSignals(paidWaitParts);
            const cutPaidRequest = () => {
                if (paidController.signal.aborted)
                    return;
                const reason = paidWaitSignal?.aborted ? paidWaitSignal.reason : undefined;
                paidController.abort(reason ?? new DOMException("The operation was aborted", "AbortError"));
            };
            if (paidWaitSignal?.aborted)
                cutPaidRequest();
            else
                paidWaitSignal?.addEventListener("abort", cutPaidRequest, { once: true });
            const paidFlight = baseFetch(resource, paidFetchInit);
            try {
                const answer = await raceAbort(paidFlight, paidWaitSignal);
                paidWaitSignal?.removeEventListener("abort", cutPaidRequest);
                return answer;
            }
            catch (err) {
                cutPaidRequest();
                paidFlight.catch(() => undefined);
                throw err;
            }
        }
        const gate = headerCloseGate(readSignal, requestTimeoutMs);
        if (gate.waitSignal?.aborted)
            throw gate.waitSignal.reason ?? new DOMException("The operation was aborted", "AbortError");
        const unpaidFetchInit = {
            ...init,
            ...callInit,
            method,
            headers,
            body: init?.body,
            redirect: "error",
            signal: gate.fetchSignal,
        };
        try {
            const answer = await raceAbort(baseFetch(resource, unpaidFetchInit), gate.waitSignal);
            gate.onHeaders();
            if (answer.status === 402) {
                // x402 v2 puts the terms in a header. v1 puts them in the body, which is read with a size and time limit.
                // Either way the body is dropped here, so a seller that never ends it cannot hold the connection open.
                const terms = await readChallengeHeader(answer, requestTimeoutMs);
                await answer.body?.cancel().catch(() => undefined);
                const termHeaders = new Headers(answer.headers);
                if (terms !== null)
                    termHeaders.set("payment-required", terms);
                return new Response(null, { status: 402, statusText: answer.statusText, headers: termHeaders });
            }
            return answer;
        }
        catch (err) {
            gate.closeTransport();
            throw err;
        }
    };
    /** A result of this call without a signature. An earlier payment for the same request is still reported. */
    const unsigned = (result) => reportEarlierPayment(result, {
        journal: options.paymentJournal ?? null, spendLedger: options.spendLedger ?? null, jobKeys: options.jobKeys ?? [],
    }, async () => ({
        network: profile.network,
        payer: request.payer,
        key: await paymentRequestKey(request),
        crossChain: await crossChainOf(request, { journal, startedAtMs, also: crossChain }),
        profile,
        rpcUrl: callRpcUrl(profile.name, options.rpcUrl, options.rpcUrls),
        rpcUrls: options.rpcUrls,
        fetch: guardedFetch,
        journal: options.paymentJournal ?? null,
        scope: options.journalScope ?? null,
        named: options.idempotencyKey !== undefined,
        allowRepeatPayment: false,
        spendLedger: options.spendLedger ?? null,
        ledgerFacts: null,
    }), (r, reasons) => ({ ...r, reasonCodes: [...new Set([...r.reasonCodes, ...reasons])] }));
    const refusedEarly = (reason) => unsigned(refused(reason));
    let first;
    try {
        first = await guardedFetch(resource);
    }
    catch {
        return await refusedEarly("seller_unreachable");
    }
    if (first.status !== 402) {
        if (first.ok) {
            return await unsigned({ ...refused(""), status: "no_payment_required", response: first, reasonCodes: [] });
        }
        return await refusedEarly("no_payment_request");
    }
    if (options.quotedAccept?.sellerAnsweredFreeOnProbe === true) {
        const probedMicros = readOfferMicros(first.headers.get("payment-required"), profile);
        const capMicros = BigInt(options.quotedAccept.maxAmountMicros);
        await first.body?.cancel().catch(() => undefined);
        if (probedMicros !== null && probedMicros <= capMicros) {
            const snap = options.quotedAccept.probeFreeSnapshot;
            const response = snap === undefined
                ? null
                : new Response(snap.body, {
                    status: snap.status,
                    ...(snap.contentType === undefined ? {} : { headers: { "content-type": snap.contentType } }),
                });
            return await unsigned({
                ...refused(""),
                status: "no_payment_required",
                response,
                reasonCodes: [],
            });
        }
        const reason = probedMicros === null ? "safe_pay" : "price_above_ceiling";
        return await unsigned(refused(reason));
    }
    const paymentRequired = first.headers.get("payment-required");
    if (paymentRequired !== null) {
        const picked = decodeChallenge(paymentRequired, "evm", profile, false);
        const firstMicros = firstProtocolEligibleAmountMicros(paymentRequired, "evm", profile);
        if (picked !== null &&
            picked.eligible &&
            firstMicros !== null &&
            AMOUNT_RE.test(picked.accept.amount) &&
            BigInt(picked.accept.amount) > firstMicros) {
            return await refusedEarly("price_above_declared");
        }
    }
    const offer = readOffer(paymentRequired, profile);
    const quoted = options.quotedAccept;
    if (offer === null) {
        if (quoted !== undefined) {
            const early = quotedAcceptEarlyRefusal(paymentRequired, quoted);
            if (early !== null)
                return await refusedEarly(early);
        }
        return await refusedEarly("no_eligible_accept");
    }
    if (quoted !== undefined) {
        const offerMicros = readOfferMicros(first.headers.get("payment-required"), profile);
        if (offerMicros !== null && offerMicros > BigInt(quoted.maxAmountMicros)) {
            return await refusedEarly("quote_exceeded");
        }
    }
    if (offer.amountUsd > maxUsd) {
        return await unsigned({
            ...refused("price_above_ceiling"),
            x402_accept: {
                network: offer.network,
                amount: offer.amount,
                payTo: offer.payTo,
                asset: offer.asset,
            },
        });
    }
    const policy = options.allowWarn === true
        ? { maxPerTxUsd: maxUsd, requireVet402Allow: false, evidence: { minL1Deliveries: 1 } }
        : { maxPerTxUsd: maxUsd };
    const abortedUnsigned = new Error("aborted");
    let result;
    try {
        result = await payOrRefuse({
            payee: offer.payTo,
            resource,
            amountUsd: offer.amountUsd,
            method,
            network,
            fetch: guardedFetch,
            account: options.account,
            policy,
            source: "sdk-pay",
            ...(init?.headers == null ? {} : { headers: init.headers }),
            ...(init?.body == null ? {} : { body: init.body }),
            ...(options.rpcUrl === undefined ? {} : { rpcUrl: options.rpcUrl }),
            ...(options.rpcUrls === undefined ? {} : { rpcUrls: options.rpcUrls }),
            ...handDown(crossChain),
            ...(options.chainCheckMs === undefined ? {} : { chainCheckMs: options.chainCheckMs }),
            ...(options.maxResponseBytes === undefined ? {} : { maxResponseBytes: options.maxResponseBytes }),
            ...(options.responseBodyTimeoutMs === undefined ? {} : { responseBodyTimeoutMs: options.responseBodyTimeoutMs }),
            ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
            ...(options.paymentJournal === undefined ? {} : { paymentJournal: options.paymentJournal }),
            ...(options.allowRepeatPayment === undefined ? {} : { allowRepeatPayment: options.allowRepeatPayment }),
            ...(options.holdUntilAcknowledged === undefined ? {} : { holdUntilAcknowledged: options.holdUntilAcknowledged }),
            ...(options.journalScope === undefined ? {} : { journalScope: options.journalScope }),
            ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
            ...(options.apiUrl === undefined ? {} : { apiUrl: options.apiUrl }),
            ...(options.decisionStore === undefined ? {} : { decisionStore: options.decisionStore }),
            ...(options.spendLedger === undefined ? {} : { spendLedger: options.spendLedger }),
            ...(callStart === undefined ? {} : { callStart }),
            ...(options.allowRepeatPayment === true && options.repeatOfRowId !== undefined ? { repeatOfRowId: options.repeatOfRowId } : {}),
            ...(options.checkBalance === true ? { checkBalance: true } : {}),
            ...(options.jobKeys === undefined ? {} : { jobKeys: options.jobKeys }),
            ...(options.quotedAccept === undefined ? {} : { quotedAccept: options.quotedAccept }),
            ...(options.findBuy === undefined ? {} : { findBuy: options.findBuy }),
            // The last step before the wallet. An error here takes the reservation back, and the wallet is not asked.
            onWalletAsked: () => {
                if (init?.signal?.aborted)
                    throw abortedUnsigned;
            },
        });
    }
    catch (err) {
        if (err !== abortedUnsigned)
            throw err;
        return await refusedEarly("aborted");
    }
    const decision = result.decision;
    const networkUnmatched = decision.decision !== null &&
        decision.decision.network_unmatched === true;
    return {
        status: result.status,
        response: result.response ?? null,
        recommendation: typeof decision.decision?.recommendation === "string" ? decision.decision.recommendation : null,
        reasonCodes: decision.reason_codes,
        ...(networkUnmatched && result.status === "refused" ? { summary: PAY_NETWORK_UNMATCHED_SUMMARY } : {}),
        signed: result.signed,
        txHash: result.txHash,
        receipt: result.receipt ?? null,
        paymentState: result.paymentState ?? (result.signed ? "may_have_paid" : "not_paid"),
        previousPayment: result.previousPayment ?? null,
        ...(typeof decision.spend_rule === "string" ? { spend_rule: decision.spend_rule } : {}),
        ...(typeof decision.spend_rule_cap_usd === "number" ? { spend_rule_cap_usd: decision.spend_rule_cap_usd } : {}),
        ...(decision.spend_ledger_busy_files !== undefined
            ? { spend_ledger_busy_files: decision.spend_ledger_busy_files }
            : {}),
        ...(decision.balance_shortfall !== undefined ? { balance_shortfall: decision.balance_shortfall } : {}),
        ...(result.challenge !== null
            ? {
                x402_accept: {
                    network: result.challenge.network,
                    amount: result.challenge.amount,
                    payTo: result.challenge.payTo,
                    asset: result.challenge.asset,
                },
            }
            : {}),
        ...(result.approval_hold_facts !== undefined ? { approval_hold_facts: result.approval_hold_facts } : {}),
    };
}
