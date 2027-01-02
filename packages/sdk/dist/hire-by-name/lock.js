import { createHash } from "node:crypto";
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDR = /^0x0+$/i;
const NET_RE = /^eip155:(0|[1-9][0-9]*)$/;
export function contentHash(offer) {
    const payload = JSON.stringify([
        "vet402.hire.v1",
        offer.canonical_id,
        offer.url,
        offer.network,
        offer.asset.toLowerCase(),
        offer.pay_to.toLowerCase(),
    ]);
    return `0x${createHash("sha256").update(payload, "utf8").digest("hex")}`;
}
export const addrEq = (a, b) => a.toLowerCase() === b.toLowerCase();
/** The host of an https URL that a URL parser reads exactly as written, on the default port. Anything else is null. */
export function httpsHost(url) {
    try {
        const u = new URL(url);
        if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "" || url.includes("#"))
            return null;
        return u.href === url || (u.pathname === "/" && u.search === "" && u.href === `${url}/`) ? u.hostname : null;
    }
    catch {
        return null;
    }
}
/** Reads each field once into a plain object. */
export function inspectOffer(raw) {
    try {
        if (raw === null || raw === undefined)
            return "absent";
        if (typeof raw !== "object" || Array.isArray(raw))
            return "fields";
        const { canonical_id, url, network, asset, pay_to } = raw;
        if (typeof canonical_id !== "string" || typeof url !== "string" || typeof network !== "string" || typeof asset !== "string" || typeof pay_to !== "string")
            return "fields";
        const u = new URL(url);
        if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || url.includes("#"))
            return "url";
        if (httpsHost(url) === null || !NET_RE.test(network) || !ADDR_RE.test(asset) || !ADDR_RE.test(pay_to) || ZERO_ADDR.test(asset) || ZERO_ADDR.test(pay_to))
            return "fields";
        return { canonical_id, url, network, asset, pay_to };
    }
    catch {
        return "fields";
    }
}
export function readOffer(raw) {
    const offer = inspectOffer(raw);
    return typeof offer === "string" ? null : offer;
}
function readBinding(raw) {
    const offer = readOffer(raw);
    if (offer === null)
        return null;
    try {
        const { kind, content_hash } = raw;
        if ((kind !== "host" && kind !== "erc8004") || !offer.canonical_id.startsWith(`${kind}:`) || typeof content_hash !== "string" || !/^0x[0-9a-f]{64}$/.test(content_hash))
            return null;
        return { kind, ...offer, content_hash };
    }
    catch {
        return null;
    }
}
/** Reads the offer again right before paying. Any difference from the locked binding stops the payment. */
export function recheck(rawBinding, rawLive) {
    const binding = readBinding(rawBinding);
    const live = readOffer(rawLive);
    if (binding === null || live === null)
        return { ok: false, reason: "binding_unreadable" };
    if (binding.content_hash !== contentHash(binding))
        return { ok: false, reason: "binding_changed" };
    if (!addrEq(binding.pay_to, live.pay_to))
        return { ok: false, reason: "payee_changed" };
    return binding.content_hash === contentHash(live) ? { ok: true } : { ok: false, reason: "binding_changed" };
}
