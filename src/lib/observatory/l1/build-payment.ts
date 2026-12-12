// ============================================================
// purchaseOne の支払いの組み立て。額・台帳の network・asset・残高の chain を決める。
// 入口: buildLedgerPayment。呼び手: observatory/l1-runner.ts。
// 注意: 副作用はない。DB には書かない。署名もしない。payTo は触らない。
// ============================================================
import { XRPL_MAINNET_CAIP2 } from "../chains";
import { HBAR_ASSET, tinybarsToLedgerUnits, type HederaExchangeRate } from "../hedera402-payer";
import type { PayerChain } from "../payer-funds";
import {
  ARC_CAIP2,
  ARC_CHAIN,
  ARBITRUM_CAIP2,
  ARBITRUM_CHAIN,
  AVALANCHE_CAIP2,
  AVALANCHE_CHAIN,
  BNB_CAIP2,
  BNB_CHAIN,
  CELO_CAIP2,
  CELO_CHAIN,
  evmChainFor,
  type ChallengeAccept,
} from "../x402-payer";
import { RLUSD_CURRENCY_HEX } from "../xrpl-constants";

/** stellar402-payer.ts と同じ文字列。そこからは static import しない。 */
export const STELLAR_PUBNET_CAIP2 = "stellar:pubnet";

/**
 * 行に書く network。Stellar は壁の文字列を使わない（完全一致で選んでも、表記は定数に固定する）。
 * 壁の値をそのまま書く変異は、壁が定数と違う文字列でも定数を返すことで落ちる。
 */
export function purchaseLedgerNetwork(input: { isXrpl: boolean; isStellar: boolean; acceptNetwork: string }): string {
  if (input.isXrpl) return XRPL_MAINNET_CAIP2;
  if (input.isStellar) return STELLAR_PUBNET_CAIP2;
  return input.acceptNetwork;
}

export type LedgerPayment = {
  amount: bigint;
  amountUnitsText: string;
  hederaMeta: {
    asset: string;
    nativeAmount: string;
    feePayer: string | null;
    exchangeRate: {
      source: "hedera_mirror_node_network_exchangerate";
      centEquivalent: string;
      hbarEquivalent: string;
      expirationTime: number;
    };
  } | null;
  ledgerNetwork: string;
  ledgerAsset: string;
  payerChain: PayerChain;
};

export type LedgerPaymentInput = {
  isHedera: boolean;
  isXrpl: boolean;
  isStellar: boolean;
  isTempo: boolean;
  isSolana: boolean;
  hederaRate: HederaExchangeRate | null;
  hederaTinybars: bigint | null;
  /** amountUnits があるときだけ、壁の amount 文字列ではなくその桁を台帳に使う。 */
  selection: object;
  accept: ChallengeAccept;
  stellarUsdcClassic: string;
  stellarUsdcSac: string;
};

function ledgerAmount(input: LedgerPaymentInput): bigint {
  if (input.isHedera && input.hederaRate && input.hederaTinybars !== null) {
    return tinybarsToLedgerUnits(input.hederaTinybars, input.hederaRate);
  }
  if ("amountUnits" in input.selection) return input.selection.amountUnits as bigint;
  return BigInt(input.accept.amount);
}

function hederaMetaOf(input: LedgerPaymentInput): LedgerPayment["hederaMeta"] {
  if (!(input.isHedera && input.hederaRate && input.hederaTinybars !== null)) return null;
  return {
    asset: HBAR_ASSET,
    nativeAmount: String(input.hederaTinybars),
    feePayer: typeof input.accept.extra?.feePayer === "string" ? input.accept.extra.feePayer : null,
    exchangeRate: {
      source: "hedera_mirror_node_network_exchangerate",
      centEquivalent: String(input.hederaRate.centEquivalent),
      hbarEquivalent: String(input.hederaRate.hbarEquivalent),
      expirationTime: input.hederaRate.expirationTime,
    },
  };
}

// asset は定数で書く（XRPL の hex、Arc・Celo・BNB・Arbitrum・Avalanche の USDC）。Base は壁の原文。
// Stellar は classic なら classic、それ以外は SAC。封筒の accepted には壁の原文を返す（ここでは台帳の asset だけ）。
function ledgerAssetOf(input: LedgerPaymentInput): string {
  if (input.isXrpl) return RLUSD_CURRENCY_HEX;
  if (input.isStellar) {
    return input.accept.asset === input.stellarUsdcClassic ? input.stellarUsdcClassic : input.stellarUsdcSac;
  }
  if (input.isHedera) return HBAR_ASSET;
  if (input.accept.network === ARC_CAIP2) return ARC_CHAIN.usdc;
  if (input.accept.network === CELO_CAIP2) return CELO_CHAIN.usdc;
  if (input.accept.network === BNB_CAIP2) return BNB_CHAIN.usdc;
  if (input.accept.network === ARBITRUM_CAIP2) return ARBITRUM_CHAIN.usdc;
  if (input.accept.network === AVALANCHE_CAIP2) return AVALANCHE_CHAIN.usdc;
  return input.accept.asset;
}

function payerChainOf(input: LedgerPaymentInput): PayerChain {
  if (input.isTempo) return "tempo";
  if (input.isSolana) return "solana";
  if (input.isXrpl) return "xrpl";
  if (input.isStellar) return "stellar";
  if (input.isHedera) return "hedera";
  const chainId = evmChainFor(input.accept.network)?.chainId;
  if (chainId === 5042) return "arc";
  if (chainId === 42220) return "celo";
  if (chainId === 56) return "bnb";
  if (chainId === 42161) return "arbitrum";
  if (chainId === 43114) return "avalanche";
  return "base";
}

/**
 * 選んだ accept から、台帳に書く額・network・asset と、残高を読む chain を決める。
 * 額は壁の amount（BNB などは amountUnits）。宣言額へは書き換えない。Gateway の残高はここではない。
 */
export function buildLedgerPayment(input: LedgerPaymentInput): LedgerPayment {
  const amount = ledgerAmount(input);
  return {
    amount,
    amountUnitsText: String(amount),
    hederaMeta: hederaMetaOf(input),
    ledgerNetwork: purchaseLedgerNetwork({
      isXrpl: input.isXrpl,
      isStellar: input.isStellar,
      acceptNetwork: input.accept.network,
    }),
    ledgerAsset: ledgerAssetOf(input),
    payerChain: payerChainOf(input),
  };
}
