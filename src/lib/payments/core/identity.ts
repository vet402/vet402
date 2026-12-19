// ============================================================
// Eip3009Authorization、AuthorizationKey、authorizationKey、paymentKey、authHash を export する。
// 入口: Eip3009Authorization、AuthorizationKey、authorizationKey、paymentKey、authHash。
// ============================================================
import { encodeAbiParameters, keccak256 } from "viem";

/**
 * D1 K1（2026-12-10）: 1 つの EIP-3009 認可の同一性。
 * (network, lower(from), lower(nonce)) が payment_authorizations の主キー、network:payer:nonce が台帳の payment_key。
 * SQL（scripts/sql/2026-12-11-payment-core.sql の ledger 検査）と同じ式にする。
 */
export type Eip3009Authorization = {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
};

export type AuthorizationKey = { network: string; payer: string; nonce: string };

export function authorizationKey(network: string, auth: Pick<Eip3009Authorization, "from" | "nonce">): AuthorizationKey {
  return { network, payer: auth.from.toLowerCase(), nonce: auth.nonce.toLowerCase() };
}

export function paymentKey(k: AuthorizationKey): string {
  return `${k.network}:${k.payer}:${k.nonce}`;
}

/** 署名された 6 つの値の keccak。同じ同一性で authHash が違えば、別の認可が同じ nonce を名乗っている。 */
export function authHash(auth: Eip3009Authorization): string {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "bytes32" },
      ],
      [
        auth.from.toLowerCase() as `0x${string}`,
        auth.to.toLowerCase() as `0x${string}`,
        BigInt(auth.value),
        BigInt(auth.validAfter),
        BigInt(auth.validBefore),
        auth.nonce.toLowerCase() as `0x${string}`,
      ],
    ),
  ).toLowerCase();
}
