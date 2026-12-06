/**
 * The buyer's receipt for one safePay payment (safePay B2).
 *
 * The receipt binds the transaction, the seller's 402, the answer's status, the sha256 of the answer
 * body and vet402's verdict, and the buyer's own wallet signs it as EIP-712 typed data. vet402 never
 * stores it. A seller can be shown the same receipt.
 *
 * A wallet that cannot sign typed data (no `signTypedData`, or it throws) gets the same `message`
 * with `signature: null` and the reason in `unsigned_reason`.
 *
 * Verification: an EOA signature is checked by recovering the signer. A smart account (ERC-1271) is
 * checked only when the caller passes a client with `readContract` (for example a viem PublicClient),
 * because that needs a chain read. Without that client a contract wallet's receipt is reported as
 * "erc1271_not_checked", not as valid.
 */
export const SAFE_PAY_RECEIPT_DOMAIN = { name: "vet402 safePay receipt", version: "1" };
export const SAFE_PAY_RECEIPT_PRIMARY_TYPE = "SafePayReceipt";
export const SAFE_PAY_RECEIPT_TYPES = {
    SafePayReceipt: [
        { name: "resource", type: "string" },
        { name: "method", type: "string" },
        { name: "network", type: "string" },
        { name: "asset", type: "string" },
        { name: "payTo", type: "string" },
        { name: "amount", type: "string" },
        { name: "payer", type: "address" },
        { name: "txHash", type: "string" },
        { name: "challengeSha256", type: "bytes32" },
        { name: "responseStatus", type: "uint256" },
        { name: "bodySha256", type: "bytes32" },
        { name: "verdict", type: "string" },
        { name: "delivered", type: "bool" },
        { name: "issuedAt", type: "uint256" },
    ],
};
/** ERC-1271 `isValidSignature(bytes32,bytes)` returns this value for a valid signature. */
export const ERC1271_MAGIC_VALUE = "0x1626ba7e";
export const ZERO_BYTES32 = `0x${"0".repeat(64)}`;
const HEX_BYTES32 = /^0x[0-9a-f]{64}$/;
/** sha256 of bytes or UTF-8 text, as 0x-prefixed lower-case hex. Uses Web Crypto (Node 20, browsers, edge). */
export async function sha256Hex(data) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return `0x${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
/** Sign the receipt with the buyer's wallet, or return an unsigned copy when the wallet cannot sign. */
export async function signSafePayReceipt(account, message, paymentRequired) {
    const base = {
        version: 1,
        domain: SAFE_PAY_RECEIPT_DOMAIN,
        primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
        message,
        evidence: { paymentRequired },
    };
    if (typeof account?.signTypedData !== "function") {
        return { ...base, signature: null, unsigned_reason: "no_sign_typed_data" };
    }
    try {
        const signature = await account.signTypedData({
            domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
            types: SAFE_PAY_RECEIPT_TYPES,
            primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
            message: { ...message },
        });
        if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) {
            return { ...base, signature: null, unsigned_reason: "sign_failed" };
        }
        return { ...base, signature, unsigned_reason: null };
    }
    catch {
        return { ...base, signature: null, unsigned_reason: "sign_failed" };
    }
}
const ERC1271_ABI = [
    {
        type: "function",
        name: "isValidSignature",
        stateMutability: "view",
        inputs: [
            { name: "hash", type: "bytes32" },
            { name: "signature", type: "bytes" },
        ],
        outputs: [{ name: "magicValue", type: "bytes4" }],
    },
];
function wellFormed(r) {
    const m = r?.message;
    if (!m || typeof m !== "object")
        return false;
    for (const { name, type } of SAFE_PAY_RECEIPT_TYPES.SafePayReceipt) {
        const v = m[name];
        if (type === "string" && typeof v !== "string")
            return false;
        if (type === "address" && (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v)))
            return false;
        if (type === "bytes32" && (typeof v !== "string" || !HEX_BYTES32.test(v)))
            return false;
        if (type === "uint256" && (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0))
            return false;
        if (type === "bool" && typeof v !== "boolean")
            return false;
    }
    return r.domain?.name === SAFE_PAY_RECEIPT_DOMAIN.name && r.domain?.version === SAFE_PAY_RECEIPT_DOMAIN.version;
}
/**
 * Check a receipt from {@link signSafePayReceipt}. Needs the optional peer dependency `viem`
 * (loaded only when this runs).
 */
export async function verifySafePayReceipt(receipt, options = {}) {
    if (!wellFormed(receipt))
        return { valid: false, method: null, reason: "malformed" };
    if (receipt.signature === null || typeof receipt.signature !== "string")
        return { valid: false, method: null, reason: "unsigned" };
    const raw = receipt.evidence?.paymentRequired ?? null;
    const expectedChallenge = raw === null ? ZERO_BYTES32 : await sha256Hex(raw);
    if (expectedChallenge !== receipt.message.challengeSha256)
        return { valid: false, method: null, reason: "challenge_hash_mismatch" };
    let viem;
    try {
        viem = await import("viem");
    }
    catch {
        return { valid: false, method: null, reason: "viem_unavailable" };
    }
    const typed = {
        domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
        types: SAFE_PAY_RECEIPT_TYPES,
        primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
        message: {
            ...receipt.message,
            payer: receipt.message.payer,
            challengeSha256: receipt.message.challengeSha256,
            bodySha256: receipt.message.bodySha256,
            responseStatus: BigInt(receipt.message.responseStatus),
            issuedAt: BigInt(receipt.message.issuedAt),
        },
    };
    const signature = receipt.signature;
    let recovered = null;
    try {
        recovered = await viem.recoverTypedDataAddress({ ...typed, signature });
    }
    catch {
        recovered = null;
    }
    if (recovered !== null && recovered.toLowerCase() === receipt.message.payer.toLowerCase()) {
        return { valid: true, method: "ecdsa", reason: "ok" };
    }
    if (!options.client)
        return { valid: false, method: null, reason: recovered === null ? "erc1271_not_checked" : "signer_mismatch" };
    try {
        const hash = viem.hashTypedData(typed);
        const magic = await options.client.readContract({
            address: receipt.message.payer,
            abi: ERC1271_ABI,
            functionName: "isValidSignature",
            args: [hash, signature],
        });
        if (typeof magic === "string" && magic.toLowerCase() === ERC1271_MAGIC_VALUE)
            return { valid: true, method: "erc1271", reason: "ok" };
        return { valid: false, method: "erc1271", reason: "erc1271_rejected" };
    }
    catch {
        return { valid: false, method: "erc1271", reason: "erc1271_rejected" };
    }
}
