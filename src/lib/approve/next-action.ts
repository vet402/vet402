// ============================================================
// 承認払いの答えに入れる「次にやること」（ワンストップ S1・2026-12-23）。
//
// 形は既存の NextActionV1（src/lib/discovery/next-action.ts）と同じ欄に、2つだけ足す:
//   mcp_args_needed      … 呼び手が自分で入れる引数の名前（token と PAYMENT-RESPONSE はここに値を書かない）
//   retry_after_seconds  … 待つ秒数。待たなくてよければ null
// 文（next_step）は src/lib/mcp/text.ts の APPROVAL_NEXT_TEXT にある。
//
// 決まり: mcp_tool が request_payment_approval になるのは、署名が無いと行で分かる時か、
//         前の署名が未使用のまま使えなくなったとチェーンで読めた時か、
//         前の署名を一度も外へ渡しておらず、この先も渡さない時だけ（tests/approve-next-action.test.ts が全部の組を見る）。
// ============================================================
import { assertReasonCode, type NextActionV1 } from "@/lib/discovery/next-action";
import { APPROVAL_NEXT_TEXT, approvalNextTextOn } from "@/lib/mcp/text";
import type { ApprovalAuthorizationUse } from "./authorization-use";
import { APPROVAL_BASE, approvalChainFor } from "./networks";

/** 承認の期限 15 分を待ち続けても 30 回で済み、鍵なしの 1 日の枠（100 回）を使い切らない間隔。 */
export const APPROVAL_POLL_SECONDS = 30;
const UNREADABLE_RETRY_SECONDS = 60;

export type ApprovalMcpTool = "get_payment_approval" | "request_payment_approval" | "check_after_payment";
type ApprovalReason = keyof typeof APPROVAL_NEXT_TEXT;

export type ApprovalNextAction = Omit<NextActionV1, "action_kind" | "mcp_tool" | "sdk_call"> & {
  action_kind: "call_mcp_tool" | "call_standard_x402" | "abort";
  mcp_tool: ApprovalMcpTool | null;
  sdk_call: null;
  mcp_args_needed: string[];
  retry_after_seconds: number | null;
};

export type ApprovalNextFields = { next_step: string; next_action: ApprovalNextAction };

function next(
  reason: ApprovalReason,
  tool: ApprovalMcpTool | null,
  args: Record<string, unknown> | null,
  opts: { kind?: ApprovalNextAction["action_kind"]; needed?: string[]; wait?: number } = {},
): ApprovalNextFields {
  return {
    next_step: APPROVAL_NEXT_TEXT[reason],
    next_action: {
      action_kind: opts.kind ?? "call_mcp_tool",
      mcp_tool: tool,
      mcp_args: args,
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode(reason),
      mcp_args_needed: opts.needed ?? [],
      retry_after_seconds: opts.wait ?? null,
    },
  };
}

export function nextAfterApprovalRequest(input: { id: string; retrievalToken: string }): ApprovalNextFields {
  return next(
    "open_approval_url",
    "get_payment_approval",
    { id: input.id, retrieval_token: input.retrievalToken },
    { wait: APPROVAL_POLL_SECONDS },
  );
}

/** get_payment_approval の答えの状態。 */
export type ApprovalSituation =
  | { kind: "pending" }
  | { kind: "header_returned" }
  | { kind: "token_required" }
  | { kind: "closed_unsigned"; status: "expired" | "rejected" }
  /** 署名はあるが残りが短く、ヘッダを一度も渡していないし、もう渡さない。 */
  | { kind: "header_withheld" }
  | ApprovalAuthorizationUse;

type NextRow = { id: string; listingUrl: string; method: string; network: string; payerAddress: string | null };

export function nextAfterGetApproval(row: NextRow, situation: ApprovalSituation): ApprovalNextFields {
  const answer = nextFor(row, situation);
  if (row.network === APPROVAL_BASE.caip2) return answer;
  return { ...answer, next_step: approvalNextTextOn(answer.next_step, approvalChainFor(row.network)?.label ?? row.network) };
}

function nextFor(row: NextRow, situation: ApprovalSituation): ApprovalNextFields {
  const poll = { id: row.id };
  const token = ["retrieval_token"];
  // 省略は Base なので、Base の行には足さない。ほかの網は必ず名乗る（無いと、作り直しが Base の承認になる）。
  const again = { url: row.listingUrl, method: row.method, ...(row.network === APPROVAL_BASE.caip2 ? {} : { network: row.network }) };
  const afterPay = { ...again, ...(row.payerAddress ? { payer: row.payerAddress } : {}) };
  switch (situation.kind) {
    case "pending":
      return next("approval_pending", "get_payment_approval", poll, { needed: token, wait: APPROVAL_POLL_SECONDS });
    case "token_required":
      return next("retrieval_token_required", "get_payment_approval", poll, { needed: token });
    case "header_returned":
      return next("pay_seller_once", "check_after_payment", afterPay, { kind: "call_standard_x402", needed: ["payment_response"] });
    case "closed_unsigned":
      return next(
        situation.status === "expired" ? "approval_expired_unsigned" : "approval_rejected_unsigned",
        "request_payment_approval",
        again,
      );
    case "header_withheld":
      return next("authorization_ran_out_unreturned", "request_payment_approval", again);
    case "used":
      return next("authorization_used", "check_after_payment", afterPay, { needed: ["payment_response"] });
    case "unused_expired":
      return next("authorization_unused_expired", "request_payment_approval", again);
    case "unused_live":
      return next("authorization_unused_live", "get_payment_approval", poll, { needed: token, wait: situation.waitSeconds });
    case "unreadable":
      return next("authorization_unreadable", "get_payment_approval", poll, { needed: token, wait: UNREADABLE_RETRY_SECONDS });
    case "record_incomplete":
      return next("authorization_record_incomplete", null, null, { kind: "abort" });
  }
}
