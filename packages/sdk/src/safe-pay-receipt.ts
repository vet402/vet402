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

export const SAFE_PAY_RECEIPT_DOMAIN = { name: "vet402 safePay receipt", version: "1" } as const;

export const SAFE_PAY_RECEIPT_PRIMARY_TYPE = "SafePayReceipt" as const;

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
} as const;

/** ERC-1271 `isValidSignature(bytes32,bytes)` returns this value for a valid signature. */
export const ERC1271_MAGIC_VALUE = "0x1626ba7e";

export const ZERO_BYTES32 = `0x${"0".repeat(64)}`;

export type SafePayReceiptMessage = {
  /** The URL that was paid. */
  resource: string;
  method: string;
  /** CAIP-2 network of the payment, for example "eip155:8453". */
  network: string;
  asset: string;
  payTo: string;
  /** Amount signed, in the asset's smallest unit. */
  amount: string;
  /** The buyer's address. */
  payer: string;
  /** Transaction id the seller named. Empty string when it named none. */
  txHash: string;
  /** sha256 of the seller's `payment-required` header as sent (base64 text). Zero when none was read. */
  challengeSha256: string;
  /** HTTP status of the paid answer. 0 when no answer arrived. */
  responseStatus: number;
  /** sha256 of the paid answer's body bytes. Zero when no body was read. */
  bodySha256: string;
  /** vet402's verdict word for the paid URL ("ALLOW", ...). Empty string when none. */
  verdict: string;
  /** The B1 delivery result. */
  delivered: boolean;
  /** Unix seconds when the receipt was made. */
  issuedAt: number;
};

export type SafePayReceipt = {
  version: 1;
  domain: typeof SAFE_PAY_RECEIPT_DOMAIN;
  primaryType: typeof SAFE_PAY_RECEIPT_PRIMARY_TYPE;
  message: SafePayReceiptMessage;
  /** EIP-712 signature by `message.payer`. Null on an unsigned copy. */
  signature: string | null;
  /** Null when signed. "no_sign_typed_data" or "sign_failed" on an unsigned copy. */
  unsigned_reason: "no_sign_typed_data" | "sign_failed" | null;
  /** The raw 402 header, so anyone can recompute `challengeSha256`. */
  evidence: { paymentRequired: string | null };
};

type TypedDataSigner = { address?: unknown; signTypedData?: unknown };

const HEX_BYTES32 = /^0x[0-9a-f]{64}$/;

/** sha256 of bytes or UTF-8 text, as 0x-prefixed lower-case hex. Uses Web Crypto (Node 20, browsers, edge). */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return `0x${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Sign the receipt with the buyer's wallet, or return an unsigned copy when the wallet cannot sign. */
export async function signSafePayReceipt(
  account: TypedDataSigner,
  message: SafePayReceiptMessage,
  paymentRequired: string | null,
): Promise<SafePayReceipt> {
  const base = {
    version: 1 as const,
    domain: SAFE_PAY_RECEIPT_DOMAIN,
    primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
    message,
    evidence: { paymentRequired },
  };
  if (typeof account?.signTypedData !== "function") {
    return { ...base, signature: null, unsigned_reason: "no_sign_typed_data" };
  }
  try {
    const signature: unknown = await (account.signTypedData as (t: unknown) => Promise<unknown>)({
      domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
      types: SAFE_PAY_RECEIPT_TYPES,
      primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
      message: { ...message },
    });
    if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) {
      return { ...base, signature: null, unsigned_reason: "sign_failed" };
    }
    return { ...base, signature, unsigned_reason: null };
  } catch {
    return { ...base, signature: null, unsigned_reason: "sign_failed" };
  }
}

export type SafePayReceiptVerification = {
  valid: boolean;
  /** How it was checked. Null when it was not. */
  method: "ecdsa" | "erc1271" | null;
  /**
   * "ok", or why it is not valid: "unsigned", "malformed", "challenge_hash_mismatch",
   * "signer_mismatch", "erc1271_not_checked", "erc1271_rejected", "viem_unavailable".
   */
  reason: string;
};

export type VerifySafePayReceiptOptions = {
  /**
   * A client that can read a contract, used for ERC-1271 smart accounts. A viem PublicClient works.
   * Without it, only EOA signatures are checked.
   */
  client?: {
    readContract: (args: {
      address: `0x${string}`;
      abi: readonly unknown[];
      functionName: "isValidSignature";
      args: readonly [`0x${string}`, `0x${string}`];
    }) => Promise<unknown>;
  };
};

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
] as const;

function wellFormed(r: SafePayReceipt): boolean {
  const m = r?.message as Record<string, unknown> | undefined;
  if (!m || typeof m !== "object") return false;
  for (const { name, type } of SAFE_PAY_RECEIPT_TYPES.SafePayReceipt) {
    const v = m[name];
    if (type === "string" && typeof v !== "string") return false;
    if (type === "address" && (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v))) return false;
    if (type === "bytes32" && (typeof v !== "string" || !HEX_BYTES32.test(v))) return false;
    if (type === "uint256" && (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)) return false;
    if (type === "bool" && typeof v !== "boolean") return false;
  }
  return r.domain?.name === SAFE_PAY_RECEIPT_DOMAIN.name && r.domain?.version === SAFE_PAY_RECEIPT_DOMAIN.version;
}

/**
 * Check a receipt from {@link signSafePayReceipt}. Needs the optional peer dependency `viem`
 * (loaded only when this runs).
 */
export async function verifySafePayReceipt(
  receipt: SafePayReceipt,
  options: VerifySafePayReceiptOptions = {},
): Promise<SafePayReceiptVerification> {
  if (!wellFormed(receipt)) return { valid: false, method: null, reason: "malformed" };
  if (receipt.signature === null || typeof receipt.signature !== "string") return { valid: false, method: null, reason: "unsigned" };
  const raw = receipt.evidence?.paymentRequired ?? null;
  const expectedChallenge = raw === null ? ZERO_BYTES32 : await sha256Hex(raw);
  if (expectedChallenge !== receipt.message.challengeSha256) return { valid: false, method: null, reason: "challenge_hash_mismatch" };

  let viem: typeof import("viem");
  try {
    viem = await import("viem");
  } catch {
    return { valid: false, method: null, reason: "viem_unavailable" };
  }
  const typed = {
    domain: { ...SAFE_PAY_RECEIPT_DOMAIN },
    types: SAFE_PAY_RECEIPT_TYPES,
    primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
    message: {
      ...receipt.message,
      payer: receipt.message.payer as `0x${string}`,
      challengeSha256: receipt.message.challengeSha256 as `0x${string}`,
      bodySha256: receipt.message.bodySha256 as `0x${string}`,
      responseStatus: BigInt(receipt.message.responseStatus),
      issuedAt: BigInt(receipt.message.issuedAt),
    },
  } as const;
  const signature = receipt.signature as `0x${string}`;
  let recovered: string | null = null;
  try {
    recovered = await viem.recoverTypedDataAddress({ ...typed, signature });
  } catch {
    recovered = null;
  }
  if (recovered !== null && recovered.toLowerCase() === receipt.message.payer.toLowerCase()) {
    return { valid: true, method: "ecdsa", reason: "ok" };
  }
  if (!options.client) return { valid: false, method: null, reason: recovered === null ? "erc1271_not_checked" : "signer_mismatch" };
  try {
    const hash = viem.hashTypedData(typed);
    const magic = await options.client.readContract({
      address: receipt.message.payer as `0x${string}`,
      abi: ERC1271_ABI,
      functionName: "isValidSignature",
      args: [hash, signature],
    });
    if (typeof magic === "string" && magic.toLowerCase() === ERC1271_MAGIC_VALUE) return { valid: true, method: "erc1271", reason: "ok" };
    return { valid: false, method: "erc1271", reason: "erc1271_rejected" };
  } catch {
    return { valid: false, method: "erc1271", reason: "erc1271_rejected" };
  }
}
