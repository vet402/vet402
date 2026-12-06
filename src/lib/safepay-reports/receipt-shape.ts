// ============================================================
// safePay の受領証の形（SAFE_PAY B2/B4・2026-12-06）。サーバ側の写し。
//
// 正典は packages/sdk/src/safe-pay-receipt.ts。ルートの依存の @vet402/sdk は 0.10.2（vendor）で safePay を持たないので、
// ドメインと型だけをここに写す。tests/safepay-reports.test.ts が SDK の定数との一致を固定する。
// このファイルは DB も支払いのコードも import しない。
// ============================================================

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
export const ERC1271_MAGIC_VALUE = "0x1626ba7e";

export type SafePayReceiptMessage = {
  resource: string;
  method: string;
  network: string;
  asset: string;
  payTo: string;
  amount: string;
  payer: string;
  txHash: string;
  challengeSha256: string;
  responseStatus: number;
  bodySha256: string;
  verdict: string;
  delivered: boolean;
  issuedAt: number;
};

export type SafePayReceiptIn = {
  version: 1;
  domain: { name: string; version: string };
  primaryType: string;
  message: SafePayReceiptMessage;
  signature: string | null;
  evidence?: { paymentRequired?: string | null };
};

const HEX_BYTES32 = /^0x[0-9a-f]{64}$/;
const MAX_TEXT = 2048;

/** Shape check, the same rules as the SDK's wellFormed, plus length limits for a public route. */
export function parseSafePayReceipt(value: unknown): SafePayReceiptIn | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const d = r.domain as Record<string, unknown> | undefined;
  if (!d || d.name !== SAFE_PAY_RECEIPT_DOMAIN.name || d.version !== SAFE_PAY_RECEIPT_DOMAIN.version) return null;
  if (r.primaryType !== SAFE_PAY_RECEIPT_PRIMARY_TYPE) return null;
  const m = r.message as Record<string, unknown> | undefined;
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  for (const { name, type } of SAFE_PAY_RECEIPT_TYPES.SafePayReceipt) {
    const v = m[name];
    if (type === "string" && (typeof v !== "string" || v.length > MAX_TEXT)) return null;
    if (type === "address" && (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v))) return null;
    if (type === "bytes32" && (typeof v !== "string" || !HEX_BYTES32.test(v))) return null;
    if (type === "uint256" && (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)) return null;
    if (type === "bool" && typeof v !== "boolean") return null;
  }
  if (r.signature !== null && (typeof r.signature !== "string" || !/^0x[0-9a-fA-F]{130,4096}$/.test(r.signature))) return null;
  return {
    version: 1,
    domain: { name: SAFE_PAY_RECEIPT_DOMAIN.name, version: SAFE_PAY_RECEIPT_DOMAIN.version },
    primaryType: SAFE_PAY_RECEIPT_PRIMARY_TYPE,
    message: m as unknown as SafePayReceiptMessage,
    signature: (r.signature as string | null) ?? null,
  };
}
