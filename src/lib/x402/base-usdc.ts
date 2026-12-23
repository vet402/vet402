// ============================================================
// b64json、BASE_CHAIN_ID、X402_NETWORK、USDC、PRICE_ATOMIC、PAY_TO、MAX_TIMEOUT_SECONDS、BaseUsdcPaymentRequirements、ほか 10 個 を export する。
// 入口: b64json、BASE_CHAIN_ID、X402_NETWORK、USDC、PRICE_ATOMIC、PAY_TO、MAX_TIMEOUT_SECONDS、BaseUsdcPaymentRequirements、PaymentRequirementsOverrides、paymentRequirements、FACTS_OUTPUT_EXAMPLE、bazaarSchema、ほか 6 個。
// ============================================================
import { getAddress, isAddress, verifyTypedData, type Hex } from "viem";
import { PAY_TO, b64json } from "../../../packages/rwa/x402";

export { b64json };

/** Base mainnet (payment rail only; facts are still Robinhood Chain). */
export const BASE_CHAIN_ID = 8453;
export const X402_NETWORK = `eip155:${BASE_CHAIN_ID}`;
/** USDC on Base, 6 decimals. */
export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const PRICE_ATOMIC = "10000";
export { PAY_TO };
export const MAX_TIMEOUT_SECONDS = 120;
/** 答えを作る時間が要る入口（有料チェック・RWA）の、残り時間の下限。 */
export const MIN_VALIDITY_SECONDS = 60;

export type BaseUsdcPaymentRequirements = {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};

export type PaymentRequirementsOverrides = { amount?: string; payTo?: string; maxTimeoutSeconds?: number };

export function paymentRequirements(overrides?: PaymentRequirementsOverrides): BaseUsdcPaymentRequirements {
  let amount = PRICE_ATOMIC;
  let payTo = PAY_TO;
  if (overrides?.amount !== undefined) {
    if (typeof overrides.amount !== "string" || !/^[1-9]\d*$/.test(overrides.amount)) {
      throw new Error("paymentRequirements: amount must be a positive integer string");
    }
    amount = overrides.amount;
  }
  if (overrides?.payTo !== undefined) {
    if (!isAddress(overrides.payTo)) throw new Error("paymentRequirements: payTo must be an EVM address");
    payTo = getAddress(overrides.payTo);
  }
  return {
    scheme: "exact",
    network: X402_NETWORK,
    amount,
    asset: USDC,
    payTo,
    maxTimeoutSeconds: overrides?.maxTimeoutSeconds ?? MAX_TIMEOUT_SECONDS,
    extra: { name: "USD Coin", version: "2" },
  };
}

/** Small, real-shaped example for Bazaar output discovery. */
export const FACTS_OUTPUT_EXAMPLE = {
  address: "0x973cD8a91A771C2C04C6036888F8175D6b4F6227",
  chain_id: 4663,
  as_of: "2026-01-01T00:00:00.000Z",
  as_of_block: 1,
  method_version: "rwa-recon-0.3",
  identity_binding: "unknown",
  r0: "present",
  r1_status: "partial",
  r2: "no_declaration",
  gaps: [] as string[],
  disclaimer: "Rebuilt from public chain data only.",
};

export function bazaarSchema() {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { const: "http" },
          method: { enum: ["GET"] },
          pathParams: {
            type: "object",
            properties: { address: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" } },
            required: ["address"],
          },
          queryParams: {
            type: "object",
            properties: { chain: { type: "string" } },
            required: ["chain"],
          },
        },
        required: ["type", "method", "queryParams"],
      },
      output: {
        type: "object",
        properties: {
          type: { const: "json" },
          example: { type: "object" },
        },
        required: ["type", "example"],
      },
    },
    required: ["input", "output"],
  };
}

export function bazaarInfo() {
  return {
    // A wallet that returns 200 on the free route: the demo subject anchored on chain
    // in fixtures/rwa/anchors/rwa-recon-0.3-76177721.json. A wallet with no Stock Token
    // activity answers 404 and the paid route does not settle it.
    input: {
      type: "http" as const,
      method: "GET" as const,
      pathParams: { address: "0xE9B08727131E34010b34006c660D4c1B436EC25f" },
      queryParams: { chain: "4663" },
    },
    output: { type: "json" as const, example: FACTS_OUTPUT_EXAMPLE },
  };
}

export function paymentRequired(resourceUrl: string, error?: string) {
  return {
    x402Version: 2 as const,
    ...(error ? { error } : {}),
    resource: {
      url: resourceUrl,
      description:
        "Stock Token track record of one wallet on Robinhood Chain (eip155:4663), rebuilt from public chain data. Same JSON as the free route GET /api/v1/rwa/facts/:address. Settles 0.01 USDC on Base (eip155:8453) via the CDP facilitator. Pay from an externally owned account (EOA). Contract wallets are not accepted.",
      mimeType: "application/json",
      serviceName: "vet402 RWA facts",
      // Bazaar keeps at most 5 tags of 32 ASCII chars. Tags name the content, not the payment rail.
      tags: ["rwa", "stock-tokens", "robinhood-chain", "wallet-facts", "x402"],
      iconUrl: "https://vet402.com/icon.png",
    },
    accepts: [paymentRequirements()],
    extensions: { bazaar: { info: bazaarInfo(), schema: bazaarSchema() } },
  };
}

export type BasePaymentPayload = {
  x402Version: 2;
  accepted: Record<string, unknown>;
  payload: Record<string, unknown>;
  resource?: unknown;
  extensions?: Record<string, unknown>;
};

export class BadPayment extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

type Eip3009Authorization = {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
};

const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const same = (x: unknown, y: string) => typeof x === "string" && x.toLowerCase() === y.toLowerCase();
const isUint = (x: unknown): x is string => typeof x === "string" && /^\d+$/.test(x);
const isNonce32 = (x: unknown) => typeof x === "string" && /^0x[0-9a-fA-F]{64}$/.test(x);

/** 0xABC…（16 進が全部大文字）は checksum を名乗っていない。小文字と同じ住所として読む。大小混在は checksum を確かめる。 */
export function readableAddress(x: string): string {
  return /^0x[0-9A-F]{40}$/.test(x) ? x.toLowerCase() : x;
}

/** 形・額・宛先・network・asset の検査。時計は見ない（払い終えた署名の再送は、期限の後でも行を読むため）。 */
export function parsePaymentShape(header: string, want: BaseUsdcPaymentRequirements): BasePaymentPayload {
  let p: BasePaymentPayload;
  try {
    p = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    throw new BadPayment("payment_header_not_base64_json");
  }
  if (!p || p.x402Version !== 2 || typeof p.accepted !== "object" || typeof p.payload !== "object" || !p.accepted || !p.payload) {
    throw new BadPayment("payment_header_shape");
  }
  const a = p.accepted as Record<string, unknown>;
  if (a.scheme !== want.scheme || a.network !== want.network) throw new BadPayment("wrong_scheme_or_network");
  if (!same(a.asset, want.asset)) throw new BadPayment("wrong_asset");
  if (!same(a.payTo, want.payTo)) throw new BadPayment("wrong_pay_to");
  if (a.amount !== want.amount) throw new BadPayment("amount_is_not_the_price");
  const pl = p.payload as { signature?: unknown; authorization?: Eip3009Authorization };
  const auth = pl.authorization;
  if (!auth || typeof pl.signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(pl.signature)) {
    throw new BadPayment("eip3009_authorization_required");
  }
  if (!same(auth.to, want.payTo)) throw new BadPayment("authorization_to_is_not_pay_to");
  if (auth.value !== want.amount) throw new BadPayment("authorization_value_is_not_the_price");
  if (typeof auth.from !== "string" || !isAddress(readableAddress(auth.from))) throw new BadPayment("from_is_not_an_address");
  if (!isUint(auth.validAfter) || !isUint(auth.validBefore) || !isNonce32(auth.nonce)) throw new BadPayment("authorization_fields_invalid");
  // 値は同じ住所のまま、書き方だけそろえる（署名は住所の 20 バイトに付く）。
  const from = readableAddress(auth.from);
  const to = readableAddress(auth.to);
  if (from === auth.from && to === auth.to) return p;
  return { ...p, payload: { ...p.payload, authorization: { ...auth, from, to } } };
}

/** 署名の期限の検査。使えるなら null。下限は入口ごとに、決済を終えるまでに要る秒数。 */
export function paymentClockRefusal(
  p: BasePaymentPayload,
  nowSec: number,
  minValiditySec: number = MIN_VALIDITY_SECONDS,
): "valid_before_too_soon" | "not_valid_yet" | null {
  const auth = (p.payload as { authorization: Eip3009Authorization }).authorization;
  if (BigInt(auth.validBefore) < BigInt(nowSec + minValiditySec)) return "valid_before_too_soon";
  if (BigInt(auth.validAfter) > BigInt(nowSec)) return "not_valid_yet";
  return null;
}

export function parsePaymentHeader(
  header: string,
  nowSec: number = Math.floor(Date.now() / 1000),
  want: BaseUsdcPaymentRequirements = paymentRequirements(),
  minValiditySec: number = MIN_VALIDITY_SECONDS,
): BasePaymentPayload {
  const p = parsePaymentShape(header, want);
  const refusal = paymentClockRefusal(p, nowSec, minValiditySec);
  if (refusal) throw new BadPayment(refusal);
  return p;
}

export async function checkSignature(p: BasePaymentPayload): Promise<boolean> {
  const pl = p.payload as { signature: Hex; authorization: Eip3009Authorization };
  const auth = pl.authorization;
  try {
    return await verifyTypedData({
      address: getAddress(readableAddress(auth.from)),
      domain: { name: "USD Coin", version: "2", chainId: BASE_CHAIN_ID, verifyingContract: USDC },
      types: TRANSFER_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: getAddress(readableAddress(auth.from)),
        to: getAddress(readableAddress(auth.to)),
        value: BigInt(auth.value),
        validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore),
        nonce: auth.nonce as Hex,
      },
      signature: pl.signature,
    });
  } catch {
    return false;
  }
}