// 受け取る口の試験で使う署名（2026-12-23）。鍵は公開の試験用の鍵か、その場で作る残高 0 の鍵。
// 秒は呼ぶ側が渡す（時計のずれをそのまま書けるように）。
import { randomBytes } from "node:crypto";
import type { Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { USDC, paymentRequirements as basePaymentRequirements, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import {
  PERMIT2,
  X402_PERMIT2_PROXY,
  paymentRequirements as usdgPaymentRequirements,
  type PaymentPayload,
} from "../../packages/rwa/x402";

export const testPayer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
/** cdpJwt が読める形の、試験だけの秘密（tests/rwa-paid-base.test.ts と同じ）。本物の鍵ではない。 */
export const CDP_TEST_SECRET =
  "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

export const newNonce = (): Hex => `0x${randomBytes(32).toString("hex")}`;
export const freshAccount = (): PrivateKeyAccount => privateKeyToAccount(newNonce());
export const nowSec = (): number => Math.floor(Date.now() / 1000);

export const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** 標準のクライアントと同じ形（validAfter 0・validBefore = 今 + validFor）。 */
export async function signBasePayment(input: {
  amount: string;
  payTo?: string;
  account?: PrivateKeyAccount;
  nonce?: Hex;
  validAfter?: number;
  validBefore?: number;
}): Promise<BasePaymentPayload> {
  const account = input.account ?? testPayer;
  const accepted = basePaymentRequirements({ amount: input.amount, ...(input.payTo ? { payTo: input.payTo } : {}) });
  const authorization = {
    from: account.address,
    to: accepted.payTo,
    value: input.amount,
    validAfter: String(input.validAfter ?? 0),
    validBefore: String(input.validBefore ?? nowSec() + 120),
    nonce: input.nonce ?? newNonce(),
  };
  const signature = await account.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as Hex },
    types: TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from,
      to: authorization.to as Hex,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce,
    },
  });
  return { x402Version: 2, accepted: { ...accepted }, payload: { signature, authorization } };
}

/** Permit2 の witness 署名（USDG・Robinhood Chain）。 */
export async function signUsdgPayment(input: {
  account?: PrivateKeyAccount;
  nonce?: bigint;
  deadline?: number;
  validAfter?: number;
} = {}): Promise<PaymentPayload> {
  const account = input.account ?? testPayer;
  const accepted = usdgPaymentRequirements();
  const message = {
    permitted: { token: accepted.asset as Hex, amount: BigInt(accepted.amount) },
    spender: X402_PERMIT2_PROXY as Hex,
    nonce: input.nonce ?? BigInt(newNonce()),
    deadline: BigInt(input.deadline ?? nowSec() + 120),
    witness: { to: accepted.payTo as Hex, validAfter: BigInt(input.validAfter ?? 0) },
  };
  const signature = await account.signTypedData({
    domain: { name: "Permit2", chainId: 4663, verifyingContract: PERMIT2 },
    types: {
      PermitWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: "Witness" },
      ],
      TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      Witness: [
        { name: "to", type: "address" },
        { name: "validAfter", type: "uint256" },
      ],
    },
    primaryType: "PermitWitnessTransferFrom",
    message,
  });
  return {
    x402Version: 2,
    accepted: { ...accepted },
    payload: {
      signature,
      permit2Authorization: {
        permitted: { token: message.permitted.token, amount: message.permitted.amount.toString() },
        from: account.address,
        spender: message.spender,
        nonce: message.nonce.toString(),
        deadline: message.deadline.toString(),
        witness: { to: message.witness.to, validAfter: message.witness.validAfter.toString() },
      },
    },
  };
}
