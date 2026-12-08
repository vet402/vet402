// ============================================================
// vet402 x402 受取アドレス（KPI・着金集計用）。正本は openapi / 実装の宣言。
// ============================================================
import { getAddress, isAddress } from "viem";
import { PAY_TO } from "@/lib/x402/base-usdc";
import { ANCHOR_OPERATOR } from "../../../packages/rwa/addresses";

/**
 * Base mainnet USDC で RWA の有料窓口が受け取りに使う payTo（packages/rwa/x402.ts → src/lib/x402/base-usdc.ts）。
 * 2026-12-08 17:37 のオーナー決定から 0x6777…3986（オーナー管理の財布・paid/check と同じ）。
 */
export const VET402_BASE_USDC_PAY_TO = PAY_TO;

/**
 * 着信を全部数える受取（Base USDC）。vet402 だけが使う財布に限る。
 * 0x973c…6227 は 2026-12-08 まで RWA の payTo だった錨定の財布（執行部が作った・個人の入金は無い）。
 * 0x6777 はここに入れない（オーナー個人の入金が混ざるため。下の照合つきで数える）。
 */
export function vet402BaseUsdcPayToAddresses(): readonly string[] {
  return [getAddress(ANCHOR_OPERATOR)];
}

/**
 * x402 の決済の記録（x402_overage_payments の rail='x402'・Base）と tx・宛先・額が一致する着信だけを数える受取。
 * オーナー管理の財布（RWA の payTo・paid/check の PAID_CHECK_BASE_PAYTO）。個人の入金は数えない。
 */
export function vet402LedgerMatchedPayToAddresses(env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const out = new Set<string>([getAddress(VET402_BASE_USDC_PAY_TO)]);
  const paidCheck = env.PAID_CHECK_BASE_PAYTO?.trim();
  if (paidCheck && isAddress(paidCheck)) out.add(getAddress(paidCheck));
  for (const a of vet402BaseUsdcPayToAddresses()) out.delete(a);
  return [...out];
}
