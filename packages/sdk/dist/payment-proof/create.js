import { randomBytes } from "node:crypto";
import { commitmentOf, FIELDS, isAudience, isEpoch, isHex32, isListWindow, isLocator, isProofWindow, listTypedData, MAX_PROOF_BYTES, MAX_REVOKED, proofTypedData, READ, rootOf } from "./format.js";
const refused = () => ({ ok: false, reason: "invalid_input" });
/** Takes no key and signs nothing. */
export function createPaymentProof(input) {
    try {
        const { audience, not_before, not_after, revocation_locator, fields: given } = input;
        if (!isAudience(audience) || (revocation_locator !== null && !isLocator(revocation_locator)) || !isProofWindow(not_before, not_after, revocation_locator))
            return refused();
        if (Object.keys(given).some((name) => !FIELDS.includes(name)))
            return refused();
        const fields = {};
        const kept = {};
        const root = [];
        let network = "";
        for (const name of FIELDS) {
            const field = given[name];
            if (field === undefined && name === "resource")
                continue;
            const { value: raw, hide = false } = field;
            const value = typeof raw === "string" ? READ[name](raw) : null;
            if (value === null || typeof hide !== "boolean" || (hide && (name === "network" || name === "tx_hash")))
                return refused();
            if (name === "network")
                network = value;
            const salt = randomBytes(32).toString("hex");
            const commitment = commitmentOf(name, value, salt);
            if (hide)
                kept[name] = { value, salt };
            fields[name] = hide ? { mode: "hidden", commitment } : { mode: "shown", value, salt };
            root.push([name, fields[name].mode, commitment]);
        }
        const proof_nonce = `0x${randomBytes(32).toString("hex")}`;
        const unsigned = { type: "payment_proof.v1", proof_nonce, audience, not_before, not_after, revocation_locator, fields };
        // 200 bytes is more than the signature adds.
        if (Buffer.byteLength(JSON.stringify(unsigned)) > MAX_PROOF_BYTES - 200)
            return refused();
        return { ok: true, typed_data: proofTypedData(unsigned, network, rootOf(root)), unsigned, kept };
    }
    catch {
        return refused();
    }
}
/** The next list of a payer. Raise `epoch` each time, and keep every proof in it until that proof has run out. */
export function createRevocationList(input) {
    try {
        const { network, locator, epoch, issued_at, expires_at } = input;
        if (typeof network !== "string" || READ.network(network) === null || !isLocator(locator) || !isEpoch(epoch) || !isListWindow(issued_at, expires_at))
            return refused();
        const revoked = [...new Set(input.revoked)].sort();
        if (revoked.length > MAX_REVOKED || !revoked.every(isHex32))
            return refused();
        const list = { network, locator, epoch, issued_at, expires_at, revoked };
        return { ok: true, typed_data: listTypedData(list), unsigned: { type: "payment_proof_revocations.v1", ...list } };
    }
    catch {
        return refused();
    }
}
