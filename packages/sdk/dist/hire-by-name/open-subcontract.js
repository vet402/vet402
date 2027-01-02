import { createHash } from "node:crypto";
import { recheck } from "./lock.js";
import { resolveName } from "./resolve-name.js";
import { applyOp } from "./store.js";
const REQUEST_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const sha = (...parts) => createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex");
/** The part of a hold id that one request under one parent always shares, whoever gets paid. */
const requestPrefix = (parent, requestId) => `h-${sha("vet402.request.v1", parent, requestId).slice(0, 20)}-`;
/** Names the request and the locked payee, so a hold cannot be used for another binding. Null when an input is not usable. */
export function holdIdForBinding(parent, requestId, contentHash) {
    if (typeof parent !== "string" || typeof requestId !== "string" || !REQUEST_ID_RE.test(requestId) || typeof contentHash !== "string")
        return null;
    return requestPrefix(parent, requestId) + sha("vet402.hold.v1", parent, requestId, contentHash).slice(0, 40);
}
/** One request pays once: a hold of the same request that was not given back blocks a second one, also for a new payee. */
function oncePerRequest(store, prefix) {
    let taken = false;
    return {
        taken: () => taken,
        store: {
            async read() {
                const ledger = await store.read();
                const holds = ledger?.holds ?? {};
                taken = Object.keys(holds).some((id) => id.startsWith(prefix) && holds[id]?.state !== "released");
                if (taken)
                    throw new Error("hold_exists");
                return ledger;
            },
            compareAndSwap: (rev, next) => store.compareAndSwap(rev, next),
        },
    };
}
/** Locks one payee for a name, then takes the amount out of the parent. It signs nothing. */
export async function openSubcontract(args, facts) {
    try {
        const { store, parent, request_id, amount_atomic, name, seen } = args;
        const resolved = resolveName(name, seen);
        if (!resolved.ok)
            return { ...resolved, signed: false };
        const hold_id = holdIdForBinding(parent, request_id, resolved.binding.content_hash);
        if (hold_id === null)
            return { ok: false, reason: "request_id_invalid", signed: false };
        const once = oncePerRequest(store, requestPrefix(parent, request_id));
        const opened = await applyOp(once.store, { kind: "open", parent, hold_id, amount_atomic }, facts);
        if (once.taken())
            return { ok: false, reason: "hold_exists", signed: false };
        if (!opened.ok)
            return { ...opened, signed: false };
        return { ok: true, binding: resolved.binding, hold_id };
    }
    catch {
        return { ok: false, reason: "request_unreadable", signed: false };
    }
}
/** Sign only on `ok: true`, to `binding.pay_to`, and for no more than `amount_atomic`. */
export async function beforeSigning(args, facts) {
    const stop = (reason, released = false) => ({ ok: false, reason, signed: false, released });
    try {
        const { store, parent, request_id, hold_id, live } = args;
        // A copy, so that what was checked is what the caller gets back.
        const binding = structuredClone(args.binding);
        if (holdIdForBinding(parent, request_id, binding.content_hash) !== hold_id)
            return stop("binding_changed");
        const check = recheck(binding, live);
        if (!check.ok)
            return stop(check.reason, (await applyOp(store, { kind: "release_unstarted", hold_id }, facts)).ok);
        const marked = await applyOp(store, { kind: "mark_signing", hold_id }, facts);
        return marked.ok ? { ok: true, binding, amount_atomic: marked.ledger.holds[hold_id].amount_atomic } : stop(marked.reason);
    }
    catch {
        return stop("request_unreadable");
    }
}
