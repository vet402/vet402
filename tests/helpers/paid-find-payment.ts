// 有料の検索の口に渡す、本物の財布の署名と同じ形の支払い（試験の鍵。facilitator には届かない）。
import { privateKeyToAccount } from "viem/accounts";
import { USDC, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { PAID_FIND_PRICE_ATOMIC } from "@/lib/paid-find/bazaar";
import type { Eip3009Authorization } from "@/lib/payments/core/identity";
import { CDP_TEST_SECRET, TRANSFER_TYPES } from "./receive-payment-signers";

const PAYTO = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

/** 受取先と決済の窓口の設定がある間だけ、有料の口が開く（値は試験用。検証と決済は呼ぶ側が差し替える）。 */
export async function withPaidFindEnv<T>(run: () => Promise<T>): Promise<T> {
  const set: Record<string, string> = { PAID_CHECK_BASE_PAYTO: PAYTO, CDP_API_KEY_ID: "test-key-id", CDP_API_KEY_SECRET: CDP_TEST_SECRET };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export async function signedFindPayment(nonceByte: string): Promise<BasePaymentPayload & { payload: { authorization: Eip3009Authorization } }> {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const auth = {
    from: payer.address,
    to: PAYTO as `0x${string}`,
    value: PAID_FIND_PRICE_ATOMIC,
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: `0x${nonceByte.repeat(32)}` as `0x${string}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: { TransferWithAuthorization: TRANSFER_TYPES.TransferWithAuthorization },
    primaryType: "TransferWithAuthorization",
    message: { ...auth, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore) },
  });
  return {
    x402Version: 2,
    accepted: { scheme: "exact", network: "eip155:8453", amount: PAID_FIND_PRICE_ATOMIC, asset: USDC, payTo: PAYTO, maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" } },
    payload: { signature, authorization: auth },
  } as never;
}
