import { getAddress, isAddress } from "viem";

export const PAID_CHECK_DEFAULT_PRICE_ATOMIC = "2000";
export const PAID_CHECK_ROUTE = "paid:check";
export const PAID_CHECK_REALM = "vet402.com";
export const PAID_CHECK_CHALLENGE_TTL_MS = 5 * 60_000;

export type PaidCheckRails = {
  solana: { recipient: string; secretKey: string } | null;
  base: { payTo: string } | null;
};

export function paidCheckPriceAtomic(): string {
  const raw = process.env.PAID_CHECK_PRICE_ATOMIC?.trim();
  if (!raw) return PAID_CHECK_DEFAULT_PRICE_ATOMIC;
  if (!/^[1-9]\d*$/.test(raw)) return PAID_CHECK_DEFAULT_PRICE_ATOMIC;
  return raw;
}

export function paidCheckRails(): PaidCheckRails {
  const amount = paidCheckPriceAtomic();
  void amount;

  let solana: PaidCheckRails["solana"] = null;
  const recipient = process.env.PAID_CHECK_SOLANA_RECIPIENT?.trim();
  const mppSecret = process.env.MPP_SECRET_KEY?.trim();
  // The Solana rail checks the payment with our own RPC. Without one it is not offered.
  const solanaRpc = process.env.SOLANA_RPC_URL?.trim();
  if (recipient && mppSecret && solanaRpc) {
    solana = { recipient, secretKey: mppSecret };
  }

  let base: PaidCheckRails["base"] = null;
  const payToRaw = process.env.PAID_CHECK_BASE_PAYTO?.trim();
  if (payToRaw && isAddress(payToRaw)) {
    base = { payTo: getAddress(payToRaw) };
  }

  return { solana, base };
}

/**
 * MPP pull mode (the payer signs, vet402 broadcasts). Off unless PAID_CHECK_MPP_PULL=1.
 * The pay CLI (solana-foundation/pay) only sends pull credentials, so without this
 * a pay user cannot buy the paid check on Solana.
 */
export function paidCheckMppPullEnabled(): boolean {
  return process.env.PAID_CHECK_MPP_PULL?.trim() === "1";
}

export function paidCheckConfigured(rails: PaidCheckRails = paidCheckRails()): boolean {
  return rails.solana !== null || rails.base !== null;
}