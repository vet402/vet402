// ============================================================
// PRO_KEYLESS_PATH、PRO_KEYLESS_RECOVER_PATH、PRO_KEYLESS_ROUTE、PRO_KEYLESS_RECOVERY_PURPOSE、PRO_KEYLESS_RECOVERY_MAX_AGE_MS、PRO_KEYLESS_RECOVERY_FUTURE_MS、proKeylessRequirements、proKeylessAsset、ほか 2 個 を export する。
// 入口: PRO_KEYLESS_PATH、PRO_KEYLESS_RECOVER_PATH、PRO_KEYLESS_ROUTE、PRO_KEYLESS_RECOVERY_PURPOSE、PRO_KEYLESS_RECOVERY_MAX_AGE_MS、PRO_KEYLESS_RECOVERY_FUTURE_MS、proKeylessRequirements、proKeylessAsset、proKeylessRecoveryMessage、PRO_KEYLESS_TERMS。
// ============================================================
import { paymentRequirements, USDC, type BaseUsdcPaymentRequirements } from "@/lib/x402/base-usdc";
import {
  PLAN_MAX_TIMEOUT_SEC,
  PRO_USDC_NETWORK,
  PRO_USDC_PAY_TO,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "./pro-usdc-plan";

/** 鍵なし Pro。値段・宛先・network・asset は鍵つき Pro と同じ固定値（ここでは作り直さない）。 */
export const PRO_KEYLESS_PATH = "/api/v1/billing/pro/keyless";
export const PRO_KEYLESS_RECOVER_PATH = "/api/v1/billing/pro/keyless/recover";
/** 週の口が「鍵なしから」と数える台帳の route。鍵つきの pro:usdc-30d とは分ける。 */
export const PRO_KEYLESS_ROUTE = "pro:keyless-30d";
export const PRO_KEYLESS_RECOVERY_PURPOSE = "pro_keyless_key_recovery";
/** 取り戻しの署名に書く時刻は、サーバ時刻からこの範囲だけ過去にずれてよい。 */
export const PRO_KEYLESS_RECOVERY_MAX_AGE_MS = 10 * 60 * 1000;
/** 時計の進みすぎ。過去と同じ幅にする（端末の時計が 2 分進んでいるだけの人を断っていた・2026-12-23 低3）。署名は 1 回しか使えない。 */
export const PRO_KEYLESS_RECOVERY_FUTURE_MS = 10 * 60 * 1000;

export function proKeylessRequirements(): BaseUsdcPaymentRequirements {
  return paymentRequirements({ amount: PRO_USDC_PRICE_ATOMIC, payTo: PRO_USDC_PAY_TO, maxTimeoutSeconds: PLAN_MAX_TIMEOUT_SEC });
}

export function proKeylessAsset(): string {
  return USDC;
}

/**
 * 財布の署名の本文。目的・財布・時刻・nonce をこの順で固定する。
 * 呼び手はこの文字列そのものに署名する。サーバは同じ関数で作り直して照合する。
 */
export function proKeylessRecoveryMessage(input: { payer: string; issuedAt: string; nonce: string }): string {
  return [
    "vet402.com pro keyless key recovery",
    `purpose: ${PRO_KEYLESS_RECOVERY_PURPOSE}`,
    `payer: ${input.payer.toLowerCase()}`,
    `issued_at: ${input.issuedAt}`,
    `nonce: ${input.nonce.toLowerCase()}`,
  ].join("\n");
}

/** 答えに載せる本文のひな形。<> の所だけを埋めて署名する。 */
export function proKeylessRecoveryTemplate(): string {
  return [
    "vet402.com pro keyless key recovery",
    `purpose: ${PRO_KEYLESS_RECOVERY_PURPOSE}`,
    "payer: <paying wallet address, lower case>",
    "issued_at: <current time, for example 2026-01-31T09:00:00.000Z>",
    "nonce: <0x and 64 lower case hex digits, new for each message>",
  ].join("\n");
}

export const PRO_KEYLESS_TERMS = {
  network: PRO_USDC_NETWORK,
  payTo: PRO_USDC_PAY_TO,
  priceAtomic: PRO_USDC_PRICE_ATOMIC,
  periodDays: PRO_USDC_PERIOD_DAYS,
  scheme: "exact" as const,
  x402Version: 2 as const,
};
