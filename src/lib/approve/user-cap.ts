// ============================================================
// 利用者が自分で下げる承認の上限（J2 #8・2026-12-22）。
//
// 置き場は MCP の接続の URL（例: https://vet402.com/mcp?approval_max_usd=1）。接続を設定するのは利用者で、
// エージェントが tool の呼び出しごとに変えるものではない。
//
// 下げるだけ: 効く上限は min(vet402 の上限 5 USDC, 接続の URL の上限, エージェントの max_amount_usd)。
// 5 より大きい値を書いても 5 のまま（上げる道は作らない）。
// 読めない値（数でない・0 以下・小数 7 桁以上・複数指定）は、上限を書いたつもりの人を 5 に戻さないよう、
// 承認を作らずに断る（止める側）。
// お金の流れ（誰に・いくら・どのチェーン）は変えない。
// ============================================================
import { APPROVAL_MAX_AMOUNT_ATOMIC } from "./constants";

export const USER_APPROVAL_CAP_PARAM = "approval_max_usd";

/** 接続の URL から読んだ上限。none = 書かれていない。 */
export type UserApprovalCap =
  | { kind: "none" }
  | { kind: "cap"; atomic: bigint }
  | { kind: "invalid" };

const DECIMAL_USD = /^(\d{1,9})(?:\.(\d{1,6}))?$/;

/** 文字列の USD（例 "0.25"）を 6 桁の USDC 単位へ。浮動小数を通さない。読めなければ null。 */
export function usdTextToAtomic(raw: string): bigint | null {
  const m = DECIMAL_USD.exec(raw.trim());
  if (!m) return null;
  const whole = BigInt(m[1]!);
  const frac = BigInt((m[2] ?? "").padEnd(6, "0"));
  return whole * 1_000_000n + frac;
}

/** 数の USD を 6 桁の USDC 単位へ（端数は切り捨て）。2.01 * 1e6 = 2009999.9999999998 のような浮動小数の誤差だけを吸う。 */
export function usdNumberToAtomicFloor(usd: number): bigint {
  return BigInt(Math.floor(usd * 1_000_000 + 1e-6));
}

export function parseUserApprovalCap(values: readonly string[]): UserApprovalCap {
  if (values.length === 0) return { kind: "none" };
  if (values.length > 1) return { kind: "invalid" };
  const atomic = usdTextToAtomic(values[0]!);
  if (atomic === null || atomic <= 0n) return { kind: "invalid" };
  const hard = BigInt(APPROVAL_MAX_AMOUNT_ATOMIC);
  return { kind: "cap", atomic: atomic < hard ? atomic : hard };
}

export function userApprovalCapFromUrl(url: string): UserApprovalCap {
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return { kind: "none" };
  }
  // 綴りの違う鍵（APPROVAL_MAX_USD など）は、上限を書いたつもりの人がいるので無視せず invalid にする。
  for (const key of params.keys()) {
    if (key !== USER_APPROVAL_CAP_PARAM && key.toLowerCase() === USER_APPROVAL_CAP_PARAM) return { kind: "invalid" };
  }
  return parseUserApprovalCap(params.getAll(USER_APPROVAL_CAP_PARAM));
}

/** 金額（6 桁 USDC 単位）が利用者の上限の内側か。上限が無ければ true。読めない上限は false。 */
export function withinUserApprovalCap(amountLedger: string, cap: UserApprovalCap): boolean {
  if (cap.kind === "none") return true;
  if (cap.kind === "invalid") return false;
  return BigInt(amountLedger) <= cap.atomic;
}
