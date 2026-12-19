// ============================================================
// purchaseOne の支払い後の分類。status と settled を、送った後の応答から決める。
// 入口: classifyPaidPurchaseResponse。呼び手: observatory/l1-runner.ts。
// 注意: 副作用はない。fetch も DB もここには無い。値段・payTo・network は見ない。
// ============================================================
import { isWellFormedSettlementTx, type SettlementChain } from "@/lib/validation/settlement-tx";
import { gatewaySignedStatus } from "../arc-gateway";

type SettlementClaim = { success?: boolean; transaction?: string | null } | null;

export type PaidPurchaseClass = {
  claimedSettlement: boolean;
  settlementTxWellFormed: boolean;
  claimedAndWellFormed: boolean;
  transportSide: "vet402" | "seller_or_path" | null;
  status: "settle_failed" | "settle_claimed" | "settle_claimed_unverifiable" | "delivered_no_receipt";
  /** Gateway は請求が通っても false。ネイティブは形の通った請求だけ true。オンチェーンの settled ではない。 */
  settled: boolean;
};

export type PaidPurchaseClassInput = {
  paid: { status: number } | null;
  settlement: SettlementClaim;
  isSolana: boolean;
  isXrpl: boolean;
  isStellar: boolean;
  isHedera: boolean;
  isArcGateway: boolean;
  paidErrorRaw: unknown;
  transportFailureSide: (error: unknown) => "vet402" | "seller_or_path";
};

function settlementChain(input: PaidPurchaseClassInput): SettlementChain {
  if (input.isSolana) return "solana";
  if (input.isXrpl) return "xrpl";
  if (input.isStellar) return "stellar";
  if (input.isHedera) return "hedera";
  return "evm";
}

/**
 * 支払い付き応答を、台帳の status と「売り手が決済を主張したか」に分ける。
 * settled はオンチェーン確認ではない。Gateway は tx が無くても請求を settled にしない。
 */
export function classifyPaidPurchaseResponse(input: PaidPurchaseClassInput): PaidPurchaseClass {
  const claimedSettlement = input.settlement?.success === true && !!input.settlement.transaction;
  const settlementTxWellFormed =
    claimedSettlement && isWellFormedSettlementTx(input.settlement!.transaction, settlementChain(input));
  const claimedAndWellFormed = claimedSettlement && settlementTxWellFormed;
  const transportSide = !input.paid ? input.transportFailureSide(input.paidErrorRaw) : null;
  const status = input.isArcGateway
    ? gatewaySignedStatus(input.paid, claimedSettlement)
    : !input.paid
      ? "settle_failed"
      : claimedAndWellFormed
        ? "settle_claimed"
        : claimedSettlement
          ? "settle_claimed_unverifiable"
          : input.paid.status === 200
            ? "delivered_no_receipt"
            : "settle_failed";
  const settled = input.isArcGateway ? false : claimedAndWellFormed;
  return { claimedSettlement, settlementTxWellFormed, claimedAndWellFormed, transportSide, status, settled };
}
