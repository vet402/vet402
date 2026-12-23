// ============================================================
// USDG（Robinhood Chain・Permit2・Dexter）の支払いを、支払いの芯（base-core.ts）に載せるための差し替え。
// 入口: USDG_SCHEME。呼び手: GET /api/v1/rwa/paid/facts/{address}。
// 変えない物: 額・宛先・network・asset・spender の検査は packages/rwa/x402.ts のまま。
// ============================================================
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { BadPayment as BaseBadPayment } from "@/lib/x402/base-usdc";
import { signatureRefusal } from "@/lib/x402/next-step";
import { classifyCdpSettle } from "@/lib/payments/core/cdp-port";
import {
  BadPayment,
  X402_NETWORK,
  checkSignature,
  parsePaymentHeader,
  parsePaymentShape,
  settlePayment,
  verifyPayment,
  type PaymentPayload,
  type Permit2Authorization,
} from "../../../packages/rwa/x402";
import type { PaymentScheme } from "./base-core";
import { readRobinhoodWalletCode } from "./usdg-chain-resolver";

/**
 * 放送の前に落ちたと言い切れる Permit2 の語（@x402/evm の facilitator が、送る前の検査で返す物）。
 * permit2_invalid_nonce（使用済みかもしれない）と *_simulation_failed（理由が分からない）は入れない。
 */
const USDG_PRE_BROADCAST_REASONS: ReadonlySet<string> = new Set([
  "permit2_insufficient_balance",
  "permit2_allowance_required",
  "permit2_deadline_expired",
  "permit2_not_yet_valid",
  "permit2_amount_mismatch",
  "permit2_token_mismatch",
  "permit2_proxy_not_deployed",
  "invalid_permit2_spender",
  "invalid_permit2_signature",
  "invalid_permit2_recipient_mismatch",
]);

const permitOf = (p: PaymentPayload) => (p.payload as { permit2Authorization: Permit2Authorization }).permit2Authorization;

/** 署名された値すべての keccak。同じ nonce で中身の違う署名を見分ける。 */
function permitHash(a: Permit2Authorization): string {
  const address = (x: string) => x.toLowerCase() as Hex;
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "address" },
        { type: "uint256" },
      ],
      [
        address(a.from),
        address(a.permitted.token),
        BigInt(a.permitted.amount),
        address(a.spender),
        BigInt(a.nonce),
        BigInt(a.deadline),
        address(a.witness.to),
        BigInt(a.witness.validAfter),
      ],
    ),
  ).toLowerCase();
}

/** 理由の語は同じまま、芯が受ける型に直す。 */
function rethrown<T>(read: () => T): T {
  try {
    return read();
  } catch (err) {
    if (err instanceof BadPayment) throw new BaseBadPayment(err.reason);
    throw err;
  }
}

export const USDG_SCHEME: PaymentScheme<PaymentPayload> = {
  network: X402_NETWORK,
  facilitator: "none",
  parse: (header, nowSec) => rethrown(() => parsePaymentHeader(header, nowSec)),
  parseShape: (header) => rethrown(() => parsePaymentShape(header)),
  signed(p) {
    const a = permitOf(p);
    return {
      auth: {
        from: a.from,
        to: a.witness.to,
        value: a.permitted.amount,
        validAfter: a.witness.validAfter,
        validBefore: a.deadline,
        nonce: `0x${BigInt(a.nonce).toString(16).padStart(64, "0")}`,
      },
      hash: permitHash(a),
    };
  },
  check: (p) => checkSignature(p),
  mismatchReason: (p) => signatureRefusal(permitOf(p), (p.payload as { signature?: unknown }).signature, readRobinhoodWalletCode),
  configured: () => true,
  verify: (p) => verifyPayment(p),
  settle: (p) => settlePayment(p),
  classify(outcome) {
    const reason = outcome.kind === "failed" ? outcome.result.errorReason : undefined;
    if (reason && USDG_PRE_BROADCAST_REASONS.has(reason)) return { kind: "rejected_pre_record", reason };
    return classifyCdpSettle(outcome);
  },
};
