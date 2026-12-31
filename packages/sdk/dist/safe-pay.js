/**
 * safePay(url, init, options): pay through vet402, and when vet402 stops the payment, try a seller
 * vet402 has seen deliver the same use.
 *
 * This file adds no second judgment on whether to sign. Every payment goes through pay(), which
 * goes through payOrRefuse. safePay only decides which URL to hand to pay() next and when to stop.
 *
 * Rules (SAFE_PAY_ROADMAP A1 to A6, B1 to B3):
 * - The first URL is the caller's. When pay() refuses it because vet402 said WARN or BLOCK, or has no
 *   record of it, safePay reads the alternatives vet402 attached to that decision.
 * - When the first URL sends no 402 at all (an error status other than 402, or no answer), pay() stops
 *   before it asks vet402 and nothing is signed. safePay then reads vet402's decision for that URL itself
 *   and treats WARN, BLOCK or no record the same way. A 2xx answer is the answer, and nothing else is tried.
 * - An alternative is called with the original URL's query. A name the original sets replaces the same
 *   name on the alternative. The method, headers and body are the caller's init, unchanged.
 * - An alternative is paid automatically only when vet402 gave both the original listing and the
 *   alternative row an `inputShapeHash` (a hash of the declared input shape alone) and the two are
 *   equal. Every other alternative is returned in `alternatives` for the caller to decide.
 * - At most one payment succeeds. Once an answer arrives, nothing else is tried.
 * - When pay() returns "failed" with `signed: true`, a payment may be on chain, so safePay stops and
 *   counts that amount against `maxUsd`. `paymentState` says what is known about the money.
 * - A later call for the same request signs nothing until that payment is resolved, with or without
 *   `idempotencyKey` (`payment-guard.ts`). Without a key this holds inside one process, for 24 hours.
 * - `maxUsd` caps the total of every payment signed in this call. `maxAttempts` caps pay() calls.
 * - When vet402 is slow or unreadable, safePay returns "degraded" and pays nothing more by default.
 * - Requests to vet402's API name `vet402-sdk/<version> safePay`. Requests to sellers carry no SDK name.
 * - After a payment, the answer is checked for delivery (B1), a receipt is signed by the buyer's
 *   wallet (B2), and an undelivered payment gets a refund request the caller can send (B3).
 *   vet402 stores none of this and sends nothing.
 * - With `idempotencyKey`, the authorization's nonce, payer, payTo, asset, amount and network are written to
 *   `paymentJournal` before the wallet signs. A later call with the same key reads the chain through `rpcUrl`
 *   first: a used nonce returns "already_paid", an unused one still inside validBefore returns
 *   "authorization_pending", and only an unused, expired one may be paid again. `rpcUrl` defaults to the chain's
 *   public RPC. With `rpcUrl: null` no retry pays.
 * - With `confirmations` above 0, a paid call waits for that many blocks on the settlement transaction and
 *   reports it in `confirmation`. 0 (default) reads nothing from the chain.
 */
import { spendLedgerCallStart } from "./spend-ledger.js";
import { CHAIN_PROFILES, profileFor } from "./chain-profile.js";
import { usdToMicrosFloor } from "./find-buy-ceiling.js";
import { DEFAULT_API_URL } from "./index.js";
import { pay } from "./pay.js";
import { DEFAULT_MAX_PER_TX_USD, spendLedgerRequestKey } from "./pay-or-refuse.js";
import { assertNamedKeyFree, assertRpcUrls, callRpcUrl, crossChainOf, handDown, handedDown, EarlierPaymentRefusal, forgetPayment, isUnsigned, linkRequest, namedKeyIsMine, paymentRequestKey, railOf, readEarlierPayment, settledDetail, } from "./payment-guard.js";
import { answerFromBytes, answerReasons, readPaidAnswer } from "./paid-answer.js";
import { readChallengeHeader } from "./seller-request.js";
import { decodePaymentRequired, judgeDelivery, readDeclaredOutput } from "./safe-pay-delivery.js";
import { checkJournalRecord, conditionalWrites, defaultPaymentJournal, rpcCaller, waitForConfirmations, } from "./safe-pay-journal.js";
import { sha256Hex, signSafePayReceipt, ZERO_BYTES32 } from "./safe-pay-receipt.js";
import { clientIdentityHeaders, SDK_SAFEPAY_USER_AGENT, SDK_USER_AGENT } from "./user-agent.js";
import { toPayArgs } from "./vet402-fetch.js";
/** Default cap on pay() calls in one safePay call, the original URL included. */
export const DEFAULT_SAFE_PAY_MAX_ATTEMPTS = 3;
/** Default wall-clock limit for each vet402 read (resolve and decision) inside safePay. */
export const DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS = 5_000;
/** Default limit on waiting for `confirmations` blocks after a payment. */
export const DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS = 120_000;
const USDC_UNITS = 1_000_000;
function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
function hashOf(v) {
    return typeof v === "string" && v.trim() !== "" ? v : null;
}
function microsOfAmount(amount) {
    if (typeof amount !== "string" || !/^[0-9]+$/.test(amount))
        return null;
    const n = Number(amount);
    return Number.isSafeInteger(n) ? n : null;
}
function timedOut() {
    return new DOMException("vet402 read took longer than checkTimeoutMs", "TimeoutError");
}
function withDeadline(p, ms) {
    let timer;
    return Promise.race([
        p,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(timedOut()), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}
/**
 * The fetch handed to pay(). It changes nothing a seller sees. On vet402's API it renames the SDK
 * as `vet402-sdk/<v> safePay`, bounds the resolve and decision reads, and keeps a copy of the
 * decision so safePay can read the alternatives without a second request.
 */
function capturingFetch(base, apiBase, resource, checkTimeoutMs, expectInputShapeHash, cap) {
    return async (input, init) => {
        const target = input instanceof Request ? input.url : String(input);
        if (!target.startsWith(`${apiBase}/`)) {
            const res = await base(input, init);
            if (target !== resource || res.status !== 402)
                return res;
            const paidAnswer = new Headers(init?.headers).has("payment-signature") || new Headers(init?.headers).has("x-payment");
            if (paidAnswer)
                return res;
            // v1 puts the terms in the body. They go on as the header pay() reads, so the body is read once.
            cap.paymentRequired = await readChallengeHeader(res, checkTimeoutMs);
            if (cap.paymentRequired === null || res.headers.get("payment-required") !== null)
                return res;
            const headers = new Headers(res.headers);
            headers.set("payment-required", cap.paymentRequired);
            return new Response(null, { status: 402, statusText: res.statusText, headers });
        }
        const headers = new Headers(init?.headers);
        if (headers.get("user-agent") === SDK_USER_AGENT)
            headers.set("user-agent", SDK_SAFEPAY_USER_AGENT);
        const next = { ...init, headers };
        const isResolve = target.startsWith(`${apiBase}/resolve?`);
        const isDecision = target.startsWith(`${apiBase}/resources/`) && target.includes("/decision?");
        if (!isResolve && !isDecision)
            return base(input, next);
        let res;
        let text;
        try {
            res = await withDeadline(base(input, next), checkTimeoutMs);
            text = await withDeadline(res.text(), checkTimeoutMs);
        }
        catch (err) {
            cap.degraded = true;
            throw err;
        }
        let body = null;
        try {
            body = JSON.parse(text);
        }
        catch {
            body = null;
        }
        if (isDecision) {
            if (res.status === 404 && isObject(body) && body.error === "not_found") {
                cap.noRecord = true;
            }
            else if (!res.ok || !isObject(body)) {
                cap.degraded = true;
            }
            else {
                if (body.degraded === true)
                    cap.degraded = true;
                cap.decision = body;
                if (expectInputShapeHash !== null && hashOf(body.inputShapeHash) !== expectInputShapeHash) {
                    // The alternative's own decision no longer has the input shape the row promised. Stop before
                    // pay() can sign: an unreadable decision is a refusal in payOrRefuse.
                    cap.shapeChanged = true;
                    return new Response("vet402 decision input shape changed", { status: 503 });
                }
            }
        }
        else if (!res.ok || !isObject(body)) {
            cap.degraded = true;
        }
        return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
    };
}
/** Longest wait for the wallet to sign the receipt. The payment is made by then, so the answer does not wait for it longer. */
const RECEIPT_SIGN_TIMEOUT_MS = 60_000;
/** Reason codes pay() returns when the seller sent no 402 and pay() did not reach vet402. */
const NO_402_REASONS = new Set(["no_payment_request", "seller_unreachable"]);
/**
 * The alternative's URL carrying the original URL's query. vet402 matched the two listings by input shape,
 * so the same query is the same request. A name the original sets replaces that name on the alternative,
 * and every other name the alternative already has stays. Both query strings are kept as written.
 */
function withOriginalQuery(alternativeUrl, originalUrl) {
    const originalQuery = new URL(originalUrl).search.slice(1);
    if (originalQuery === "")
        return alternativeUrl;
    const a = new URL(alternativeUrl);
    const names = new Set(new URLSearchParams(originalQuery).keys());
    const kept = a.search
        .slice(1)
        .split("&")
        .filter((part) => {
        if (part === "")
            return false;
        const name = new URLSearchParams(part).keys().next().value;
        return name === undefined || !names.has(name);
    });
    const head = a.href.slice(0, a.href.length - a.search.length - a.hash.length);
    return `${head}?${[originalQuery, ...kept].join("&")}${a.hash}`;
}
/**
 * Reads vet402's decision for a URL whose seller sent no 402, so pay() never asked. The requests go through
 * the capturing fetch, which bounds them, renames the SDK and fills `cap` the same way it does inside pay().
 * Anything unreadable marks `cap.degraded`, and the caller then pays nothing more.
 */
async function readDecisionWithout402(fetchFn, apiBase, resource, method, networkCaip, apiKey, cap) {
    const headers = { ...clientIdentityHeaders(), ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
    try {
        const r = await fetchFn(`${apiBase}/resolve?q=${encodeURIComponent(resource)}&method=${encodeURIComponent(method)}&network=${encodeURIComponent(networkCaip)}`, { headers });
        let body = null;
        try {
            body = await r.json();
        }
        catch {
            body = null;
        }
        if (!r.ok || !isObject(body)) {
            cap.degraded = true;
            return;
        }
        const hit = isObject(body.resource) ? body.resource.resource_id : undefined;
        const resourceId = typeof hit === "string" && /^[0-9a-f]{64}$/.test(hit) ? hit : (await sha256Hex(`${method} ${resource}`)).slice(2);
        await fetchFn(`${apiBase}/resources/${resourceId}/decision?role=payer&network=${encodeURIComponent(networkCaip)}&url=${encodeURIComponent(resource)}`, { headers });
    }
    catch {
        cap.degraded = true;
    }
}
function networkMatches(rowNetwork, network) {
    if (rowNetwork === null)
        return true;
    const p = CHAIN_PROFILES[network];
    return rowNetwork === p.network || rowNetwork === p.v1Slug;
}
function candidateOf(row) {
    if (typeof row.resourceUrl !== "string")
        return null;
    let u;
    try {
        u = new URL(row.resourceUrl);
    }
    catch {
        return null;
    }
    if (u.protocol !== "https:")
        return null;
    return {
        host: typeof row.host === "string" ? row.host : u.host,
        resourceUrl: row.resourceUrl,
        network: typeof row.network === "string" ? row.network : null,
        deliveredCount: typeof row.deliveredCount === "number" ? row.deliveredCount : 0,
        lastDeliveredAt: typeof row.lastDeliveredAt === "string" ? row.lastDeliveredAt : "",
        inputShapeHash: hashOf(row.inputShapeHash),
    };
}
function refundText(r) {
    const amountUsd = microsOfAmount(r.amount);
    const price = amountUsd === null ? "the requested amount" : `${(amountUsd / USDC_UNITS).toFixed(6)} USDC`;
    const lines = [
        r.paymentState === "paid"
            ? `I paid ${price} for ${r.resource}${r.network ? ` on ${r.network}` : ""}.`
            : `I signed a payment of ${price} for ${r.resource}${r.network ? ` on ${r.network}` : ""}. It may have settled.`,
        r.txHash ? `The payment transaction is ${r.txHash}.` : "The seller did not name a transaction for the payment.",
        r.reason === "content_type_mismatch"
            ? "The paid answer is not of the type the 402 declared."
            : r.reason === "incomplete_body"
                ? "The paid answer broke off before its end."
                : `The paid answer did not arrive (${r.reason}).`,
        "Please send the answer or refund the payment to the paying address.",
        "The signed receipt and the 402 that asked for the payment are attached.",
    ];
    return { subject: `Refund request for ${r.resource}`, text: lines.join("\n") };
}
async function appendJsonl(path, row) {
    // node:fs is loaded only when a store is set, so browsers and edge runtimes can use safePay.
    const { appendFile, mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, JSON.stringify(row) + "\n", "utf8");
}
function validateOptions(options) {
    if (!options || options.account === undefined || options.account === null)
        throw new Error("invalid_payer: pass account");
    const maxUsd = options.maxUsd ?? DEFAULT_MAX_PER_TX_USD;
    if (typeof maxUsd !== "number" || !Number.isFinite(maxUsd) || maxUsd <= 0)
        throw new Error("invalid_max_usd: pass a positive number");
    const maxAttempts = options.maxAttempts ?? DEFAULT_SAFE_PAY_MAX_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
        throw new Error("invalid_max_attempts: pass an integer from 1 through 10");
    }
    const checkTimeoutMs = options.checkTimeoutMs ?? DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS;
    if (!Number.isInteger(checkTimeoutMs) || checkTimeoutMs < 1 || checkTimeoutMs > 2_147_483_647) {
        throw new Error("invalid_check_timeout_ms: pass an integer from 1 through 2147483647");
    }
    const fallback = options.fallback ?? "same-use";
    if (fallback !== "same-use" && fallback !== "off")
        throw new Error('invalid_fallback: pass "same-use" or "off"');
    const onDegraded = options.onDegraded ?? "stop";
    if (onDegraded !== "stop" && onDegraded !== "next")
        throw new Error('invalid_on_degraded: pass "stop" or "next"');
    const key = options.idempotencyKey;
    if (key !== undefined && (typeof key !== "string" || key.length < 1 || key.length > 512)) {
        throw new Error("invalid_idempotency_key: pass a string of 1 to 512 characters");
    }
    if (options.paymentJournal !== undefined) {
        const j = options.paymentJournal;
        if (j === null || typeof j !== "object" || typeof j.get !== "function" || typeof j.put !== "function") {
            throw new Error("invalid_payment_journal: pass an object with get(key) and put(key, record)");
        }
    }
    assertRpcUrls(options.rpcUrls);
    if (options.rpcUrl !== undefined && options.rpcUrl !== null) {
        let ok = false;
        try {
            const u = new URL(options.rpcUrl);
            ok = u.protocol === "https:" || u.protocol === "http:";
        }
        catch {
            ok = false;
        }
        if (!ok)
            throw new Error("invalid_rpc_url: pass an http(s) JSON-RPC URL");
    }
    const confirmations = options.confirmations ?? 0;
    if (!Number.isInteger(confirmations) || confirmations < 0 || confirmations > 1_000) {
        throw new Error("invalid_confirmations: pass an integer from 0 through 1000");
    }
    if (confirmations > 0 && options.rpcUrl == null)
        throw new Error("invalid_confirmations: confirmations above 0 needs rpcUrl");
    const confirmationTimeoutMs = options.confirmationTimeoutMs ?? DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS;
    if (!Number.isInteger(confirmationTimeoutMs) || confirmationTimeoutMs < 1 || confirmationTimeoutMs > 2_147_483_647) {
        throw new Error("invalid_confirmation_timeout_ms: pass an integer from 1 through 2147483647");
    }
    const capMicros = usdToMicrosFloor(maxUsd);
    if (capMicros === null)
        throw new Error("invalid_max_usd: pass a positive number");
    return { maxMicros: Number(capMicros), maxAttempts, checkTimeoutMs, confirmations, confirmationTimeoutMs };
}
/**
 * Writes the same record under two request keys (original URL vs alternative actually paid). A is always written first.
 * `over` says whether the record of A with this nonce was looked at and holds nothing.
 */
function journalAliasPut(base, alias, over) {
    const [keyA, keyB] = alias;
    const paired = new Set([keyA, keyB]);
    const once = conditionalWrites(base);
    /** Puts `back` where the record with this nonce is. Throws when that record is still there after three tries. */
    const takeBack = async (key, back, nonce) => {
        let last = new Error("payment_journal_unwritable: a record was not taken back");
        for (let i = 0; i < 3; i += 1) {
            try {
                if ((await once.swap(key, back, nonce)) === true)
                    return;
                if ((await base.get(key))?.nonce !== nonce)
                    return;
            }
            catch (error) {
                last = error;
            }
            if (i < 2)
                await new Promise((resolve) => { setTimeout(resolve, 10); });
        }
        throw last;
    };
    const conditional = once === null ? {} : {
        create: async (key, record, after) => {
            if (!paired.has(key))
                return once.create(key, record, after);
            const before = (await base.get(keyA)) ?? null;
            const known = before !== null && (before.nonce === after || over(before.nonce)) ? before.nonce : null;
            if (!(await once.create(keyA, record, known)))
                return false;
            let written = false;
            try {
                written = await once.create(keyB, record, after);
                return written;
            }
            finally {
                // Another call has the second key, so nothing is signed here and neither key keeps this record. The second one
                // can have it when the lock of its file was lost right after the write.
                if (!written) {
                    const unsigned = { ...record, state: "unsigned" };
                    try {
                        await takeBack(keyA, before ?? unsigned, record.nonce);
                    }
                    finally {
                        await takeBack(keyB, unsigned, record.nonce);
                    }
                }
            }
        },
        swap: async (key, record, nonce) => {
            if (!paired.has(key))
                return once.swap(key, record, nonce);
            const first = await once.swap(keyA, record, nonce);
            return (await once.swap(keyB, record, nonce)) || first;
        },
    };
    return {
        ...conditional,
        get: async (key) => {
            const direct = await base.get(key);
            if (direct !== null)
                return direct;
            if (key === keyA)
                return base.get(keyB);
            if (key === keyB)
                return base.get(keyA);
            return null;
        },
        put: async (key, record) => {
            if (!paired.has(key)) {
                await base.put(key, record);
                return;
            }
            await base.put(keyA, record);
            await base.put(keyB, record);
        },
        ...(typeof base.list === "function" ? { list: async () => base.list() } : {}),
    };
}
function spendFieldsFromPay(result) {
    if (result === null || result === undefined)
        return {};
    return {
        ...(typeof result.spend_rule === "string" ? { spend_rule: result.spend_rule } : {}),
        ...(typeof result.spend_rule_cap_usd === "number" ? { spend_rule_cap_usd: result.spend_rule_cap_usd } : {}),
        ...(result.spend_ledger_busy_files !== undefined
            ? { spend_ledger_busy_files: result.spend_ledger_busy_files }
            : {}),
        ...(result.balance_shortfall !== undefined ? { balance_shortfall: result.balance_shortfall } : {}),
        ...(result.x402_accept !== undefined ? { x402_accept: result.x402_accept } : {}),
        ...(result.approval_hold_facts !== undefined ? { approval_hold_facts: result.approval_hold_facts } : {}),
    };
}
function authorizationNonce(result) {
    const authorization = result.receipt?.retry.authorization;
    if (authorization && authorization.nonce.length > 0)
        return authorization.nonce;
    const memo = result.receipt?.retry.svm?.memo;
    if (typeof memo === "string" && memo.length > 0)
        return memo;
    return null;
}
export async function safePay(url, init, options) {
    if (typeof url !== "string" && !(url instanceof URL)) {
        throw new Error("invalid_url: pass the URL as a string or URL, and put the method, headers and body in init");
    }
    const original = String(url);
    if (new URL(original).protocol !== "https:")
        throw new Error("invalid_url: the seller URL must use https");
    const { maxMicros, maxAttempts, checkTimeoutMs, confirmations, confirmationTimeoutMs } = validateOptions(options);
    const callStart = options.callStart ?? (options.spendLedger === undefined ? undefined : await spendLedgerCallStart(options.spendLedger));
    const fallback = options.fallback ?? "same-use";
    const onDegraded = options.onDegraded ?? "stop";
    const network = options.network ?? "base";
    const profile = profileFor(network);
    const baseFetch = options.fetch ?? globalThis.fetch;
    const apiBase = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    const attempts = [];
    const skipped = [];
    /** `target` is the URL actually called: the row's resourceUrl with the original URL's query. */
    let queue = [];
    let subjectHash = null;
    let spentMicros = 0;
    let reasonCodes = [];
    const extra = [];
    let status = "refused";
    let last = null;
    const { account: _account, maxUsd: _maxUsd, fetch: _fetch, fallback: _fb, maxAttempts: _ma, checkTimeoutMs: _ct, onDegraded: _od, receiptStore: _rs, onUndelivered: _ou, idempotencyKey: _ik, paymentJournal: _pj, rpcUrl: _ru, confirmations: _cf, confirmationTimeoutMs: _cft, jobKeys: callerJobKeys, ...payExtras } = options;
    // --- 0. An earlier call with the same idempotencyKey ---
    const idempotencyKey = options.idempotencyKey;
    const journal = idempotencyKey === undefined ? null : options.paymentJournal ?? defaultPaymentJournal;
    // Without a name, pay() keeps the record under a key made from the request.
    const requestJournalRaw = idempotencyKey === undefined ? options.paymentJournal ?? null : null;
    const memoryScope = options.journalScope ?? options.paymentJournal ?? journal ?? null;
    const rpcUrl = callRpcUrl(network, options.rpcUrl, options.rpcUrls);
    const rpc = rpcUrl === null ? null : rpcCaller(baseFetch, rpcUrl, checkTimeoutMs);
    let previousPayment = null;
    const stopped = (s, codes) => ({
        status: s, finalUrl: null, response: null, attempts: [], alternatives: [], spentUsd: 0, delivery: null, receipt: null,
        refundRequest: null, reasonCodes: codes, receiptStoreError: null, previousPayment, confirmation: null,
        paymentState: s === "already_paid" ? "paid" : "may_have_paid",
    });
    const requestFor = (target) => ({
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        network: profile.network,
        payer: String(options.account.address),
        resource: target,
        request: { method, body: (init?.body ?? null) },
    });
    // The original request stays part of the job when another URL is paid, so its keys go into every pay() call.
    const crossChain = await crossChainOf(requestFor(original), {
        journal: requestJournalRaw, startedAtMs: callStart?.atMs ?? Date.now(), also: handedDown(options), keptIn: journal ?? requestJournalRaw,
    });
    /** The earlier payments of the original request that hold nothing. */
    const looked = { rows: new Set(), nonces: new Set() };
    const guardFor = async (target) => ({
        key: await paymentRequestKey(requestFor(target)),
        profile,
        crossChain,
        rpcUrl,
        rpcUrls: options.rpcUrls,
        fetch: baseFetch,
        journal: requestJournalRaw,
        scope: memoryScope,
        named: idempotencyKey !== undefined,
        allowRepeatPayment: options.allowRepeatPayment === true,
        spendLedger: null,
        ledgerFacts: null,
    });
    if (journal !== null && idempotencyKey !== undefined) {
        let prev;
        try {
            prev = await journal.get(idempotencyKey);
        }
        catch {
            // A journal that cannot be read may hold a live authorization, so nothing is signed.
            return stopped("authorization_pending", ["journal_unreadable"]);
        }
        if (prev !== null && prev !== undefined) {
            previousPayment = prev;
            // The wallet did not sign for this record, so there is no payment to look for.
            // A name is the same on every chain, so the record is read on the chain it was paid on.
            const rail = railOf({ profile, rpcUrl, rpcUrls: options.rpcUrls }, previousPayment.network);
            const check = isUnsigned(prev) ? { kind: "unsigned" } : await checkJournalRecord(prev, {
                network: rail.profile.name, rpc: rail.rpcUrl === null ? null : rpcCaller(baseFetch, rail.rpcUrl, checkTimeoutMs),
            });
            if (check.kind === "used") {
                if (check.txHash !== null && previousPayment.txHash !== check.txHash)
                    previousPayment = { ...previousPayment, txHash: check.txHash };
                if (options.allowRepeatPayment !== true)
                    return stopped("already_paid", [settledDetail(previousPayment)]);
            }
            if (check.kind === "unexpired_unused")
                return stopped("authorization_pending", ["journal_authorization_unexpired"]);
            if (check.kind === "unverified")
                return stopped("authorization_pending", [check.reason]);
            if (check.kind === "expired_unused")
                extra.push("journal_previous_expired_unused");
        }
        forgetPayment(await guardFor(original));
    }
    else {
        // --- 0b. No key: an earlier payment for the same request in this process ---
        // Read before anything else, so a seller that is down or a changed verdict cannot send this job to another seller.
        const earlier = await readEarlierPayment(await guardFor(original), true, looked);
        if (!earlier.ok) {
            previousPayment = earlier.record;
            return stopped(earlier.reason === "previous_payment_settled" ? "already_paid" : "authorization_pending", [earlier.reason, earlier.detail]);
        }
    }
    /** The URL pay() is calling now, written into the journal record. */
    let currentTarget = original;
    /** The record written for the authorization signed in this call, if any. */
    let signingRecord = null;
    const payAccount = journal === null || idempotencyKey === undefined
        ? options.account
        : {
            ...options.account,
            address: options.account.address,
            signTypedData: async (typed) => {
                if (typed.primaryType === "TransferWithAuthorization") {
                    const m = typed.message;
                    const chainId = Number(typed.domain.chainId);
                    const record = {
                        idempotencyKey,
                        resource: currentTarget,
                        network: chainId === profile.chainId ? profile.network : `eip155:${chainId}`,
                        chainId,
                        payer: String(m.from),
                        payTo: String(m.to),
                        asset: String(typed.domain.verifyingContract),
                        amount: String(m.value),
                        nonce: String(m.nonce),
                        validAfter: String(m.validAfter),
                        validBefore: String(m.validBefore),
                        recordedAt: new Date().toISOString(),
                        state: "signing",
                        txHash: null,
                    };
                    const crossed = crossChain.siblings.length > 0;
                    try {
                        if (crossed) {
                            assertNamedKeyFree(await journal.get(idempotencyKey), profile, options.allowRepeatPayment === true, (n) => n === previousPayment?.nonce);
                        }
                        await journal.put(idempotencyKey, record);
                        // The record is written, so of two calls on two chains at least one sees the other here.
                        const kept = crossed ? await journal.get(idempotencyKey) : record;
                        if (!namedKeyIsMine(kept, record, profile))
                            throw new EarlierPaymentRefusal(kept ?? null);
                    }
                    catch (err) {
                        if (err instanceof EarlierPaymentRefusal)
                            throw err;
                        // Not written means a retry could not find it, so the wallet is not asked to sign.
                        throw new Error(`payment_journal_unwritable: ${err instanceof Error ? err.message : String(err)}`);
                    }
                    try {
                        const signature = await options.account.signTypedData(typed);
                        signingRecord = record;
                        return signature;
                    }
                    catch (err) {
                        // No signature, no payment. An earlier purchase the caller chose to repeat keeps its record.
                        try {
                            if (!crossed || namedKeyIsMine(await journal.get(idempotencyKey), record, profile))
                                await journal.put(idempotencyKey, previousPayment ?? { ...record, state: "unsigned" });
                        }
                        catch {
                            // The "signing" record stays and holds the job until it expires.
                        }
                        throw err;
                    }
                }
                return options.account.signTypedData(typed);
            },
        };
    const runOne = async (target, role, expect) => {
        const cap = { degraded: false, noRecord: false, shapeChanged: false, decision: null, paymentRequired: null };
        const remaining = maxMicros - spentMicros;
        currentTarget = target;
        const fromGuard = await guardFor(original);
        const toGuard = await guardFor(target);
        const payJournal = requestJournalRaw === null
            ? null
            : role === "alternative" && fromGuard.key !== toGuard.key
                ? journalAliasPut(requestJournalRaw, [fromGuard.key, toGuard.key], (nonce) => looked.nonces.has(nonce))
                : requestJournalRaw;
        const altJobKeys = options.spendLedger !== undefined && role === "alternative" && fromGuard.key !== toGuard.key
            ? [
                await spendLedgerRequestKey(fromGuard.key, idempotencyKey !== undefined, CHAIN_PROFILES[network].network, String(options.account.address)),
            ]
            : [];
        const jobKeys = options.spendLedger === undefined
            ? undefined
            : [...new Set([...(callerJobKeys ?? []), ...altJobKeys])];
        const result = await pay(target, init, {
            ...payExtras,
            account: payAccount,
            maxUsd: remaining / USDC_UNITS,
            rpcUrl,
            ...handDown(crossChain),
            ...(idempotencyKey === undefined || journal === null ? {} : { idempotencyKey }),
            ...(memoryScope === null ? {} : { journalScope: memoryScope }),
            ...(payJournal === null ? {} : { paymentJournal: payJournal }),
            ...(options.spendLedger === undefined ? {} : { spendLedger: options.spendLedger }),
            ...(callStart === undefined ? {} : { callStart }),
            ...(jobKeys === undefined ? {} : { jobKeys }),
            ...(options.holdUntilAcknowledged === true ? { holdUntilAcknowledged: true } : {}),
            fetch: capturingFetch(baseFetch, apiBase, target, checkTimeoutMs, expect, cap),
        });
        let signedMicros = 0;
        if (result.signed) {
            if (role === "alternative" && result.status !== "paid") {
                linkRequest(fromGuard, toGuard.key);
            }
            // Count what was signed. When the amount cannot be read, count the whole remaining budget.
            signedMicros = Math.min(microsOfAmount(result.receipt?.amount) ?? remaining, remaining);
            spentMicros += signedMicros;
        }
        const outcome = result.status === "refused" && cap.shapeChanged ? "input_shape_changed"
            : result.status === "refused" && cap.degraded ? "degraded"
                : result.status;
        attempts.push({
            url: target,
            role,
            recommendation: result.recommendation,
            paid: result.status === "paid",
            signed: result.signed,
            nonce: authorizationNonce(result),
            txHash: result.txHash,
            amountUsd: signedMicros / USDC_UNITS,
            outcome,
            reasonCodes: result.reasonCodes,
        });
        reasonCodes = result.reasonCodes;
        last = { result, url: target, cap };
        return { result, cap, outcome };
    };
    /** pay() stopped because this request already has a payment. Nothing else is tried for the job. */
    const stoppedByEarlier = (r) => {
        // Also when the seller was down or the verdict changed before pay() came to its own check.
        if (r.status !== "refused" || r.signed || r.paymentState === "not_paid")
            return null;
        // Only the ledger could not say. It names no payment, and an alternative asks the ledger again under this job's key before it signs.
        if (r.previousPayment === null && r.reasonCodes.includes("spend_ledger_unreadable") && !r.reasonCodes.includes("journal_unreadable"))
            return null;
        return r.paymentState === "paid" ? "already_paid" : "authorization_pending";
    };
    // --- 1. The caller's URL ---
    const first = await runOne(original, "original", null);
    const firstRec = first.result.recommendation;
    const stoppedByVerdict = first.result.status === "refused" &&
        !first.result.signed &&
        !first.cap.degraded &&
        first.result.balance_shortfall === undefined &&
        (first.cap.noRecord || firstRec === "WARN" || firstRec === "BLOCK");
    // The seller sent no 402 (an error status, or no answer), so pay() stopped before it asked vet402.
    // Nothing was signed, which is checked here before any alternative is considered.
    const sellerSentNo402 = first.result.status === "refused" &&
        !first.result.signed &&
        first.result.txHash === null &&
        !first.cap.degraded &&
        !first.cap.noRecord &&
        first.cap.decision === null &&
        first.result.reasonCodes.some((c) => NO_402_REASONS.has(c));
    const collectAlternatives = (decision) => {
        subjectHash = hashOf(decision?.inputShapeHash);
        const rows = Array.isArray(decision?.alternatives) ? decision.alternatives : [];
        const seen = new Set([original]);
        for (const raw of rows) {
            if (!isObject(raw))
                continue;
            const c = candidateOf(raw);
            if (c === null)
                continue;
            const target = withOriginalQuery(c.resourceUrl, original);
            if (seen.has(c.resourceUrl) || seen.has(target))
                continue;
            seen.add(c.resourceUrl);
            seen.add(target);
            if (fallback === "off")
                skipped.push({ ...c, notPaidBecause: "not_tried" });
            else if (!networkMatches(c.network, network))
                skipped.push({ ...c, notPaidBecause: "network_differs" });
            else if (subjectHash === null || c.inputShapeHash === null)
                skipped.push({ ...c, notPaidBecause: "input_shape_unknown" });
            else if (c.inputShapeHash !== subjectHash)
                skipped.push({ ...c, notPaidBecause: "input_shape_differs" });
            else
                queue.push({ c, target });
        }
    };
    const firstEarlier = stoppedByEarlier(first.result);
    if (firstEarlier !== null) {
        status = firstEarlier;
        previousPayment = first.result.previousPayment;
    }
    else if (first.outcome === "degraded") {
        status = "degraded";
    }
    else if (first.result.status !== "refused" || first.result.signed) {
        status = first.result.status;
    }
    else if (stoppedByVerdict) {
        collectAlternatives(first.cap.decision);
    }
    else if (sellerSentNo402) {
        const cap = { degraded: false, noRecord: false, shapeChanged: false, decision: null, paymentRequired: null };
        await readDecisionWithout402(capturingFetch(baseFetch, apiBase, original, checkTimeoutMs, null, cap), apiBase, original, method, CHAIN_PROFILES[network].network, options.apiKey, cap);
        if (cap.degraded) {
            // vet402 could not be read, so no alternative is paid (fail-closed). The status stays "refused".
            extra.push("alternatives_unreadable");
        }
        else {
            const rec = typeof cap.decision?.recommendation === "string" ? cap.decision.recommendation : null;
            attempts[0].recommendation = rec;
            if (cap.noRecord || rec === "WARN" || rec === "BLOCK")
                collectAlternatives(cap.decision);
        }
    }
    // --- 2. Alternatives with the same input shape, in vet402's order ---
    if (status === "refused" && fallback === "same-use") {
        while (queue.length > 0) {
            if (attempts.length >= maxAttempts) {
                extra.push("max_attempts");
                break;
            }
            if (maxMicros - spentMicros <= 0) {
                extra.push("budget_exhausted");
                break;
            }
            const next = queue.shift();
            const r = await runOne(next.target, "alternative", subjectHash);
            const earlier = stoppedByEarlier(r.result);
            if (earlier !== null) {
                status = earlier;
                previousPayment = r.result.previousPayment;
                break;
            }
            if (r.result.status === "paid" || r.result.status === "no_payment_required" || r.result.signed) {
                status = r.result.status;
                break;
            }
            if (r.outcome === "degraded" && onDegraded === "stop") {
                status = "degraded";
                break;
            }
            // The wallet cannot cover it. Whether to add money or to buy something cheaper is for the owner to say.
            if (r.result.balance_shortfall !== undefined)
                break;
            // Refused with nothing signed: safe to try the next one.
        }
        for (const { c } of queue)
            skipped.push({ ...c, notPaidBecause: "not_tried" });
        queue = [];
    }
    // --- 3. After the payment: delivery, receipt, refund request ---
    const done = last;
    let response = null;
    let finalUrl = null;
    let delivery = null;
    let receipt = null;
    let refundRequest = null;
    let receiptStoreError = null;
    if (done !== null && (done.result.status !== "refused" || done.result.signed)) {
        const pr = done.result;
        // Nothing below may throw: the money can be gone by now, and an exception would hide that.
        let bodyBytes = null;
        // A paid answer was read to its end, or to where it broke off, inside pay(). A free one is read here.
        let broken = pr.reasonCodes.includes("answer_incomplete");
        if (pr.response !== null) {
            const got = await readPaidAnswer(pr.response, { maxBytes: options.maxResponseBytes, timeoutMs: options.responseBodyTimeoutMs });
            if (got.reading !== "complete" && got.reading !== "empty") {
                broken = true;
                extra.push(...answerReasons(got.reading).filter((c) => !pr.reasonCodes.includes(c)));
            }
            bodyBytes = await got.response.arrayBuffer().then((b) => new Uint8Array(b), () => new Uint8Array(0));
            response = answerFromBytes(pr.response, [bodyBytes]);
            finalUrl = done.url;
        }
        const contentType = response?.headers.get("content-type") ?? null;
        try {
            delivery = judgeDelivery(response === null ? null : { status: response.status, contentType, body: bodyBytes ?? new Uint8Array(0), broken }, readDeclaredOutput(decodePaymentRequired(done.cap.paymentRequired), pr.receipt?.payTo ?? null, pr.receipt?.network ?? null));
        }
        catch {
            // The seller's own 402 or answer is too deep or too odd to compare. What arrived is judged without the declaration.
            extra.push("declared_output_unreadable");
            delivery = judgeDelivery(response === null ? null : { status: response.status, contentType, body: bodyBytes ?? new Uint8Array(0), broken }, { mimeType: null, outputSchema: null });
        }
        const bodySha256 = bodyBytes !== null && bodyBytes.byteLength > 0 ? await sha256Hex(bodyBytes) : null;
        if (pr.signed) {
            const challengeSha256 = done.cap.paymentRequired === null ? ZERO_BYTES32 : await sha256Hex(done.cap.paymentRequired);
            const payer = typeof options.account.address === "string" ? options.account.address : "";
            const message = {
                resource: done.url,
                method,
                network: pr.receipt?.network ?? CHAIN_PROFILES[network].network,
                asset: pr.receipt?.asset ?? "",
                payTo: pr.receipt?.payTo ?? "",
                amount: pr.receipt?.amount ?? "",
                payer,
                txHash: pr.txHash ?? "",
                challengeSha256,
                responseStatus: pr.response?.status ?? 0,
                bodySha256: bodySha256 ?? ZERO_BYTES32,
                verdict: pr.recommendation ?? "",
                delivered: delivery.delivered,
                issuedAt: Math.floor(Date.now() / 1000),
            };
            // A payer that is not an EVM address cannot sign this typed data, so it gets the unsigned copy.
            const unsignedReceipt = await signSafePayReceipt({}, message, done.cap.paymentRequired);
            receipt = !/^0x[0-9a-fA-F]{40}$/.test(payer)
                ? unsignedReceipt
                : await withDeadline(signSafePayReceipt(options.account, message, done.cap.paymentRequired), RECEIPT_SIGN_TIMEOUT_MS)
                    .catch(() => ({ ...unsignedReceipt, unsigned_reason: "sign_failed" }));
            if (options.receiptStore !== undefined) {
                try {
                    await appendJsonl(options.receiptStore, receipt);
                }
                catch (err) {
                    receiptStoreError = err instanceof Error ? err.message : String(err);
                }
            }
            if (!delivery.delivered && pr.paymentState !== "not_paid") {
                const words = refundText({ paymentState: pr.paymentState, resource: done.url, amount: pr.receipt?.amount ?? null, network: pr.receipt?.network ?? null, txHash: pr.txHash, reason: delivery.reason });
                refundRequest = {
                    resource: done.url,
                    payTo: pr.receipt?.payTo ?? null,
                    network: pr.receipt?.network ?? null,
                    amount: pr.receipt?.amount ?? null,
                    txHash: pr.txHash,
                    reason: delivery.reason,
                    ...words,
                    evidence: { receipt, paymentRequired: done.cap.paymentRequired, responseStatus: pr.response?.status ?? null, bodySha256 },
                };
                if (options.onUndelivered) {
                    try {
                        await options.onUndelivered(refundRequest);
                    }
                    catch {
                        extra.push("on_undelivered_threw");
                    }
                }
            }
        }
    }
    // --- 4. Journal update and the block wait ---
    const written = signingRecord;
    if (journal !== null && idempotencyKey !== undefined && written !== null && done !== null && done.result.signed) {
        try {
            await journal.put(idempotencyKey, { ...written, state: done.result.status === "paid" ? "paid" : "failed", txHash: done.result.txHash });
        }
        catch {
            extra.push("journal_update_failed");
        }
    }
    let confirmation = null;
    if (confirmations > 0 && rpc !== null && done !== null && done.result.status === "paid" && done.result.txHash !== null) {
        const auth = done.result.receipt?.retry?.authorization ?? null;
        confirmation = await waitForConfirmations({
            rpc,
            txHash: done.result.txHash,
            required: confirmations,
            timeoutMs: confirmationTimeoutMs,
            authorization: auth === null
                ? null
                : { asset: done.result.receipt?.asset ?? CHAIN_PROFILES[network].asset, payer: auth.from, nonce: auth.nonce },
        });
        if (!confirmation.confirmed)
            extra.push(`confirmation_${confirmation.reason}`);
    }
    return {
        status,
        finalUrl,
        response,
        attempts,
        alternatives: skipped,
        spentUsd: spentMicros / USDC_UNITS,
        delivery,
        receipt,
        refundRequest,
        reasonCodes: [...reasonCodes, ...extra],
        receiptStoreError,
        previousPayment,
        confirmation,
        // The URL of the caller is always tried, so there is a last attempt.
        paymentState: done?.result.paymentState ?? "may_have_paid",
        ...spendFieldsFromPay(done?.result),
    };
}
export class SafePayError extends Error {
    result;
    constructor(result) {
        const money = result.paymentState === "paid" ? "The payment went through. Do not pay again for this request."
            : result.paymentState === "may_have_paid" ? "The payment may have gone through. A retry signs nothing until that is known."
                : "Nothing was paid.";
        super(`vet402 safePay ${result.status}: ${result.reasonCodes.join(", ") || "no answer"}. ${money}`);
        this.name = "SafePayError";
        this.result = result;
    }
}
/**
 * Returns a function with the same call shape as fetch, the way x402's `wrapFetchWithPayment(fetch, account)`
 * does. Each call runs safePay() for that URL. It resolves with the answer when one arrived (paid or free)
 * and throws {@link SafePayError} with the full result on `.result` otherwise. `onResult` sees every result.
 */
export function wrapFetchWithSafePay(fetchImpl, account, options = {}) {
    const { onResult, ...rest } = options;
    return async (input, init) => {
        const args = await toPayArgs(input, init);
        const result = await safePay(args.url, args.init, { ...rest, account, fetch: fetchImpl });
        onResult?.(result);
        if (result.response !== null && (result.status === "paid" || result.status === "no_payment_required"))
            return result.response;
        throw new SafePayError(result);
    };
}
