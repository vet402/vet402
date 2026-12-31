/**
 * The payment journal for safePay retries across calls (0.10.11).
 *
 * A caller that retries a job (after a crash, a restart, or a timeout) can pay the same seller twice: the
 * first EIP-3009 authorization may still settle while the retry signs a second one. The journal keeps the
 * signed authorization's nonce per caller job (`idempotencyKey`), written before the wallet signs. A retry with
 * the same key reads the chain first. When the nonce was used, nothing new is signed.
 *
 * Chain reads use the caller's JSON-RPC URL. Nothing here holds keys or sends money.
 */
import { CHAIN_PROFILES, isMainnetBesidesBase } from "./chain-profile.js";
/** keccak256("AuthorizationUsed(address,bytes32)"), the EIP-3009 event topic. */
export const AUTHORIZATION_USED_TOPIC = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
/** First 4 bytes of keccak256("authorizationState(address,bytes32)"). */
export const AUTHORIZATION_STATE_SELECTOR = "0xe94a0102";
/** The two conditional writes of a journal, or null when it does not have both. */
export function conditionalWrites(journal) {
    if (typeof journal?.create !== "function" || typeof journal.swap !== "function")
        return null;
    return { create: (...args) => journal.create(...args), swap: (...args) => journal.swap(...args) };
}
/** Changes the record of one payment. False when the record under the key is no longer that payment. */
export async function putOwn(journal, key, record) {
    // A job the caller named has one writer at a time, as the README asks.
    const once = key.startsWith(REQUEST_KEY_PREFIX) ? conditionalWrites(journal) : null;
    if (once !== null)
        return (await once.swap(key, record, record.nonce)) === true;
    await journal.put(key, record);
    return true;
}
/** Start of the key made from a request the caller did not name. */
export const REQUEST_KEY_PREFIX = "vet402:request:";
/**
 * Start of the key of a delivery mark: the last payment of a request that was answered on one chain. A call for the same
 * request on another chain compares it. It does not start like a request key, so the file
 * journal keeps it. It is a note next to the payments, not one of them, so `list()` leaves it out.
 */
export const DELIVERED_KEY_PREFIX = "done:";
/** How long a request the caller did not name is held. Every authorization has expired long before. */
export const HOLD_UNNAMED_MS = 24 * 60 * 60 * 1000;
/** A journal kept in this process's memory. It does not survive a restart, so pass your own for that. */
export function createMemoryPaymentJournal() {
    const rows = new Map();
    return {
        get: (key) => {
            const r = rows.get(key);
            return r === undefined ? null : { ...r };
        },
        put: (key, record) => {
            rows.set(key, { ...record });
        },
        create: (key, record, after) => {
            const r = rows.get(key);
            if (r !== undefined && r.nonce !== after)
                return false;
            rows.set(key, { ...record });
            return true;
        },
        swap: (key, record, nonce) => {
            if (rows.get(key)?.nonce !== nonce)
                return false;
            rows.set(key, { ...record });
            return true;
        },
        list: () => [...rows].filter(([key]) => !key.startsWith(DELIVERED_KEY_PREFIX)).map(([, r]) => ({ ...r })),
    };
}
/** The journal safePay uses when `idempotencyKey` is set and no `paymentJournal` is passed. */
export const defaultPaymentJournal = createMemoryPaymentJournal();
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const UINT_RE = /^[0-9]+$/;
export function rpcCaller(fetchFn, rpcUrl, timeoutMs) {
    let id = 0;
    return async (method, params) => {
        id += 1;
        const signal = AbortSignal.timeout(timeoutMs);
        const res = await fetchFn(rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
            signal,
        });
        if (!res.ok)
            throw new Error(`rpc_http_${res.status}`);
        const body = (await res.json());
        if (body === null || typeof body !== "object")
            throw new Error("rpc_unreadable");
        if (body.error !== undefined && body.error !== null)
            throw new Error("rpc_error");
        if (!("result" in body))
            throw new Error("rpc_unreadable");
        return body.result;
    };
}
function pad32(hexNo0x) {
    return hexNo0x.toLowerCase().padStart(64, "0");
}
function hexToNumber(v) {
    if (typeof v !== "string" || !/^0x[0-9a-fA-F]+$/.test(v))
        throw new Error("rpc_unreadable");
    const n = Number(BigInt(v));
    if (!Number.isSafeInteger(n))
        throw new Error("rpc_unreadable");
    return n;
}
/** True when the receipt carries AuthorizationUsed(payer, nonce) from the token contract. */
export function receiptUsesAuthorization(receipt, asset, payer, nonce) {
    if (!Array.isArray(receipt.logs))
        return false;
    const want1 = `0x${pad32(payer.slice(2))}`;
    const want2 = nonce.toLowerCase();
    return receipt.logs.some((log) => {
        if (typeof log?.address !== "string" || log.address.toLowerCase() !== asset.toLowerCase())
            return false;
        if (!Array.isArray(log.topics) || log.topics.length < 3)
            return false;
        const [t0, t1, t2] = log.topics.map((t) => (typeof t === "string" ? t.toLowerCase() : ""));
        return t0 === AUTHORIZATION_USED_TOPIC && t1 === want1 && t2 === want2;
    });
}
async function authorizationState(rpc, asset, payer, nonce, block) {
    const data = `${AUTHORIZATION_STATE_SELECTOR}${pad32(payer.slice(2))}${pad32(nonce.slice(2))}`;
    const out = await rpc("eth_call", [{ to: asset, data }, block]);
    if (typeof out !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(out))
        throw new Error("rpc_unreadable");
    return BigInt(out) !== 0n;
}
export function recordIsWellFormed(r) {
    if (r === null || typeof r !== "object")
        return false;
    const x = r;
    return (typeof x.payer === "string" && ADDRESS_RE.test(x.payer) &&
        typeof x.asset === "string" && ADDRESS_RE.test(x.asset) &&
        typeof x.nonce === "string" && BYTES32_RE.test(x.nonce) &&
        typeof x.validBefore === "string" && UINT_RE.test(x.validBefore) &&
        typeof x.network === "string" &&
        (x.txHash === null || x.txHash === undefined || (typeof x.txHash === "string" && BYTES32_RE.test(x.txHash))));
}
/**
 * Decides what an earlier record means for a retry. The nonce is read at the very block whose time was read, so
 * "unused" plus "a block at or past validBefore" means it can never settle. A node that is behind that block answers
 * with an error, never with an older "unused". Only the payer's own signature can change the nonce.
 */
export async function checkJournalRecord(record, ctx) {
    if (!recordIsWellFormed(record))
        return { kind: "unverified", reason: "journal_record_invalid" };
    const profile = CHAIN_PROFILES[ctx.network];
    if (record.network !== profile.network)
        return { kind: "unverified", reason: "journal_network_differs" };
    if (ctx.rpc === null)
        return { kind: "unverified", reason: "journal_no_rpc" };
    const rpc = ctx.rpc;
    try {
        const txHash = typeof record.txHash === "string" ? record.txHash : null;
        if (txHash !== null) {
            const receipt = (await rpc("eth_getTransactionReceipt", [txHash]));
            if (receipt && receipt.status === "0x1" && receiptUsesAuthorization(receipt, record.asset, record.payer, record.nonce)) {
                return { kind: "used", txHash };
            }
        }
        const block = (await rpc("eth_getBlockByNumber", ["latest", false]));
        if (block === null || typeof block !== "object")
            throw new Error("rpc_unreadable");
        const headTime = hexToNumber(block.timestamp);
        const at = `0x${hexToNumber(block.number).toString(16)}`;
        if (await authorizationState(rpc, record.asset, record.payer, record.nonce, at))
            return { kind: "used", txHash };
        if (headTime < Number(record.validBefore))
            return { kind: "unexpired_unused" };
        // "Expired unused" lets the request be paid again, so the answer must come from the chain of the record.
        if (isMainnetBesidesBase(profile) && hexToNumber(await rpc("eth_chainId", [])) !== profile.chainId)
            throw new Error("rpc_other_chain");
        return { kind: "expired_unused" };
    }
    catch {
        return { kind: "unverified", reason: "journal_rpc_unreadable" };
    }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Waits until the settlement transaction has `required` blocks, or `timeoutMs` passes. The receipt must show
 * success and AuthorizationUsed for this payer and nonce, so a seller cannot name someone else's transaction.
 */
export async function waitForConfirmations(args) {
    const out = {
        required: args.required, confirmed: false, txHash: args.txHash, blockNumber: null, confirmations: 0, reason: "timeout",
    };
    if (args.authorization === null)
        return { ...out, reason: "authorization_unknown" };
    const { asset, payer, nonce } = args.authorization;
    const deadline = Date.now() + args.timeoutMs;
    const pollMs = Math.min(2_000, Math.max(10, Math.floor(args.timeoutMs / 10)));
    let lastFailed = false;
    for (;;) {
        try {
            const receipt = (await args.rpc("eth_getTransactionReceipt", [args.txHash]));
            lastFailed = false;
            if (receipt !== null && typeof receipt === "object") {
                if (receipt.status !== "0x1")
                    return { ...out, reason: "reverted" };
                if (!receiptUsesAuthorization(receipt, asset, payer, nonce))
                    return { ...out, reason: "not_this_payment" };
                out.blockNumber = hexToNumber(receipt.blockNumber);
                const head = hexToNumber(await args.rpc("eth_blockNumber", []));
                out.confirmations = Math.max(0, head - out.blockNumber + 1);
                if (out.confirmations >= args.required)
                    return { ...out, confirmed: true, reason: "ok" };
            }
        }
        catch {
            lastFailed = true;
        }
        const left = deadline - Date.now();
        if (left <= 0)
            return { ...out, reason: lastFailed ? "rpc_unreadable" : "timeout" };
        await sleep(Math.min(pollMs, left));
    }
}
