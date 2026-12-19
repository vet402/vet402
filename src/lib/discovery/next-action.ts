import { protectPayFunnelEnabled } from "@/lib/discovery/config";
import type { Recommendation } from "@/lib/decision/rules";

export type NextActionKind =
  | "call_mcp_tool"
  | "call_sdk_protect_pay"
  | "call_standard_x402"
  | "select_alternative"
  | "abort";

export type McpToolForNext =
  | "find_x402_sellers"
  | "check_x402_seller"
  | "get_agent_trust_profile"
  | "safe_pay_plan"
  | "check_after_payment";

export type NextActionV1 = {
  action_kind: NextActionKind;
  mcp_tool: McpToolForNext | null;
  mcp_args: Record<string, unknown> | null;
  sdk_call:
    | {
        package: "@vet402/sdk";
        method: "protect_pay";
        mode: "session-batch" | "single-order";
      }
    | null;
  protect_recommended: boolean;
  reason_code: string;
};

const REASON = /^[a-z][a-z0-9_]{0,47}$/;

export function assertReasonCode(code: string): string {
  if (!REASON.test(code) && !code.startsWith("rule_violation:")) {
    throw new Error(`invalid reason_code: ${code}`);
  }
  return code;
}

export function nextAfterFind(input: {
  hasSellers: boolean;
  query: string;
  topSellerUrl?: string | null;
}): NextActionV1 {
  if (!input.hasSellers) {
    return {
      action_kind: "call_mcp_tool",
      mcp_tool: "find_x402_sellers",
      mcp_args: { query: input.query },
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("no_match_retry"),
    };
  }
  const url = input.topSellerUrl?.trim();
  return {
    action_kind: "call_mcp_tool",
    mcp_tool: "check_x402_seller",
    mcp_args: url ? { url } : null,
    sdk_call: null,
    protect_recommended: false,
    reason_code: assertReasonCode("pick_top_seller"),
  };
}

export function nextAfterCheck(input: {
  recommendation: Recommendation | null;
  notInCatalog: boolean;
  url: string;
  protectSupported: boolean;
}): NextActionV1 {
  if (input.notInCatalog) {
    return {
      action_kind: "abort",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("not_in_catalog"),
    };
  }
  const rec = input.recommendation;
  if (rec === "BLOCK") {
    return {
      action_kind: "select_alternative",
      mcp_tool: "find_x402_sellers",
      mcp_args: null,
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("score_blocked"),
    };
  }
  if (rec === "WARN") {
    if (input.protectSupported && protectPayFunnelEnabled()) {
      return {
        action_kind: "call_sdk_protect_pay",
        mcp_tool: "safe_pay_plan",
        mcp_args: { url: input.url },
        sdk_call: { package: "@vet402/sdk", method: "protect_pay", mode: "single-order" },
        protect_recommended: true,
        reason_code: assertReasonCode("warn_use_escrow"),
      };
    }
    return {
      action_kind: "select_alternative",
      mcp_tool: "find_x402_sellers",
      mcp_args: { protect_supported: true },
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("warn_unprotected"),
    };
  }
  if (rec === "ALLOW") {
    if (input.protectSupported && protectPayFunnelEnabled()) {
      return {
        action_kind: "call_sdk_protect_pay",
        mcp_tool: "safe_pay_plan",
        mcp_args: { url: input.url },
        sdk_call: { package: "@vet402/sdk", method: "protect_pay", mode: "single-order" },
        protect_recommended: true,
        reason_code: assertReasonCode("eligible"),
      };
    }
    return {
      action_kind: "call_mcp_tool",
      mcp_tool: "safe_pay_plan",
      mcp_args: { url: input.url },
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("plan_standard_pay"),
    };
  }
  return {
    action_kind: "call_mcp_tool",
    mcp_tool: "check_x402_seller",
    mcp_args: { url: input.url },
    sdk_call: null,
    protect_recommended: false,
    reason_code: assertReasonCode("recheck_seller"),
  };
}

export function nextAfterSafePayPlan(input: {
  recommendation: Recommendation | null;
  notInCatalog: boolean;
  url: string;
  protectSupported: boolean;
}): NextActionV1 {
  const base = nextAfterCheck(input);
  if (base.action_kind === "call_sdk_protect_pay" && !protectPayFunnelEnabled()) {
    return {
      action_kind: "call_standard_x402",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("protect_funnel_disabled"),
    };
  }
  if (base.action_kind === "call_mcp_tool" && base.mcp_tool === "safe_pay_plan") {
    return {
      action_kind: "call_standard_x402",
      mcp_tool: null,
      mcp_args: null,
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("standard_x402_from_plan"),
    };
  }
  return base;
}