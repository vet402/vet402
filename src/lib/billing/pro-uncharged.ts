// ============================================================
// uncharged を export する。nonce が分かった後の charged:false は原則ここだけ（設計 D）。
// ============================================================
import { NextResponse } from "next/server";
import type { PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import type { AuthorizationKey } from "@/lib/payments/core/identity";

/** pro-usdc-core の rowMovedOn と同じ判定（循環 import を避ける）。 */
function rowMovedOn(row: PaymentRow | null): row is PaymentRow {
  return !!row && (["settled", "failed", "pending"].includes(row.state) || (row.state === "settling" && (row.leaseActive || row.settleCalls > 0)));
}

/**
 * charged:false を返してよい例外（それ以外は uncharged を通す）:
 * - 行を読んで決めた failed・released の答え（refuse402・answerReleasedPastValidity など）
 * - authorization_conflict、payment_already_used（行の内容から決まる 409）
 * - openSendGate が finishReleased に成功した直後の関所の拒否（既に released）
 * - previous_authorization_live（期限内の released で claim に失敗したとき）
 * - another_payment_in_progress（行を released に戻したあと）
 */
export type UnchargedContinue = (row: PaymentRow) => Promise<NextResponse>;

export async function uncharged(params: {
  store: PaymentStore;
  key: AuthorizationKey;
  response: NextResponse;
  continueRow: UnchargedContinue;
  /** finishReleased 直後で行が released になっているとき true */
  afterGateRelease?: boolean;
}): Promise<NextResponse> {
  if (params.afterGateRelease) return params.response;
  const body = await params.response.clone().json().catch(() => ({}));
  const charged = typeof body === "object" && body !== null ? (body as { charged?: unknown }).charged : undefined;
  if (charged !== false) return params.response;

  const row = await params.store.get(params.key);
  if (!row) return params.response;
  if (rowMovedOn(row)) return params.continueRow(row);
  return params.response;
}