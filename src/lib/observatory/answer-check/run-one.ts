// ============================================================
// 保存済みの購入行 1 件に答えチェックを走らせ、要約を返す（HTTP と DB 書き込み無し）。
// 入口: PurchaseAnswerCheckResult, StoredPurchaseAnswerCheck, checkStoredPurchaseAnswer。
// ============================================================
import type { EndpointShapeBaseline } from "./types";
import { purchaseAnswerCheckOutcome, type PurchaseAnswerCheckResult } from "./outcome";
import { storedAnswerFromPurchaseRow } from "./purchase-row";
import { runAnswerChecks } from "./run-checks";
import type { AnswerVerdict } from "./types";

export type { PurchaseAnswerCheckResult } from "./outcome";

export type StoredPurchaseAnswerCheck = PurchaseAnswerCheckResult & { verdicts: AnswerVerdict[] };

/** 保存済みの購入行 1 件に答えチェックを走らせ、要約を返す（HTTP・DB 書き込み無し）。 */
export function checkStoredPurchaseAnswer(
  row: Parameters<typeof storedAnswerFromPurchaseRow>[0],
  opts?: { endpointBaselines?: Map<string, EndpointShapeBaseline> },
): StoredPurchaseAnswerCheck {
  const answer = storedAnswerFromPurchaseRow(row);
  const verdictMap = runAnswerChecks([answer], opts);
  const verdicts = verdictMap.get(answer.purchaseId) ?? [];
  const summary = purchaseAnswerCheckOutcome(answer.l2Reading, verdicts);
  return { ...summary, verdicts };
}