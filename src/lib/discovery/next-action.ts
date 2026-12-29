import { trustLayerStructuredNextActionEnabled } from "@/lib/discovery/trust-layer-active";
import type { Recommendation } from "@/lib/decision/rules";
import { jobOfPath, termsOfUrl } from "@/lib/find/terms";
import {
  evaluateProtectPlan,
  type SafePayNextAction,
} from "@/lib/protect/safe-pay-plan-protect";
import type { SellerProtectRegistrationStatus } from "@/lib/protect/seller-registration";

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

const REASON = /^(?:[a-z][a-z0-9_]{1,47}|rule_violation:[a-z0-9_]{1,32})$/;

export function assertReasonCode(code: string): string {
  if (!REASON.test(code)) {
    throw new Error(`invalid reason_code: ${code}`);
  }
  return code;
}

export function amountUsdFromVerifiedAmount(amount: string | null | undefined): number | null {
  if (!amount || !/^[0-9]+$/.test(amount)) return null;
  const n = Number(amount) / 1_000_000;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function findQueryForAlternatives(url: string): string {
  const fromPath = jobOfPath(url).terms;
  if (fromPath.length > 0) return fromPath.join(" ");
  const fromUrl = termsOfUrl(url);
  if (fromUrl.length > 0) return fromUrl.join(" ");
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    if (host.length > 0) return host.slice(0, 80);
  } catch {
    /* ignore malformed URL; callers already require https */
  }
  return "x402";
}

function findMcpArgsForAlternatives(url: string): Record<string, unknown> {
  return { query: findQueryForAlternatives(url) };
}

export function nextActionV1FromProtectNext(na: SafePayNextAction, url: string): NextActionV1 {
  if (na.action_kind === "select_alternative") {
    return {
      action_kind: "select_alternative",
      mcp_tool: "find_x402_sellers",
      mcp_args: findMcpArgsForAlternatives(url),
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode(na.reason_code),
    };
  }
  return {
    action_kind: na.action_kind,
    mcp_tool: null,
    mcp_args: null,
    sdk_call: na.sdk_call,
    protect_recommended: na.protect_recommended,
    reason_code: assertReasonCode(na.reason_code),
  };
}

function protectFunnelNextFromEval(input: {
  recommendation: Recommendation;
  url: string;
  protectSupported: boolean;
  listingRegistrationStatus?: SellerProtectRegistrationStatus | null;
  amountUsd: number | null;
  /** check_x402_seller still routes unregistered ALLOW to safe_pay_plan before pay. */
  steerCheckToPlan: boolean;
}): NextActionV1 {
  const registryUnavailableContinue = input.listingRegistrationStatus === "unavailable";
  const evalNa = evaluateProtectPlan({
    recommendation: input.recommendation,
    registered: input.protectSupported,
    registryUnavailableContinue,
    amountUsd: input.amountUsd,
  }).next_action;

  if (
    input.steerCheckToPlan &&
    input.recommendation === "ALLOW" &&
    !input.protectSupported &&
    evalNa.action_kind === "call_standard_x402" &&
    evalNa.reason_code === "seller_not_registered"
  ) {
    return {
      action_kind: "call_mcp_tool",
      mcp_tool: "safe_pay_plan",
      mcp_args: { url: input.url },
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("plan_standard_pay"),
    };
  }
  return nextActionV1FromProtectNext(evalNa, input.url);
}

export function nextAfterFind(input: {
  hasSellers: boolean;
  query: string;
  topSellerUrl?: string | null;
  topSellerMethod?: string | null;
  topSellerNetwork?: string | null;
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
    mcp_args: url
      ? { url, ...(input.topSellerMethod ? { method: input.topSellerMethod } : {}), ...(input.topSellerNetwork ? { network: input.topSellerNetwork } : {}) }
      : null,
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
  listingRegistrationStatus?: SellerProtectRegistrationStatus | null;
  amountUsd?: number | null;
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
      action_kind: "abort",
      mcp_tool: "find_x402_sellers",
      mcp_args: findMcpArgsForAlternatives(input.url),
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("score_blocked"),
    };
  }
  const amountUsd = input.amountUsd ?? null;
  if (rec === "WARN") {
    if (trustLayerStructuredNextActionEnabled()) {
      return protectFunnelNextFromEval({
        recommendation: "WARN",
        url: input.url,
        protectSupported: input.protectSupported,
        listingRegistrationStatus: input.listingRegistrationStatus,
        amountUsd,
        steerCheckToPlan: true,
      });
    }
    return {
      action_kind: "select_alternative",
      mcp_tool: "find_x402_sellers",
      mcp_args: findMcpArgsForAlternatives(input.url),
      sdk_call: null,
      protect_recommended: false,
      reason_code: assertReasonCode("warn_unprotected"),
    };
  }
  if (rec === "ALLOW") {
    if (trustLayerStructuredNextActionEnabled()) {
      return protectFunnelNextFromEval({
        recommendation: "ALLOW",
        url: input.url,
        protectSupported: input.protectSupported,
        listingRegistrationStatus: input.listingRegistrationStatus,
        amountUsd,
        steerCheckToPlan: true,
      });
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
  amountUsd?: number | null;
}): NextActionV1 {
  const base = nextAfterCheck(input);
  if (base.action_kind === "call_sdk_protect_pay" && !trustLayerStructuredNextActionEnabled()) {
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
      reason_code: assertReasonCode("seller_not_registered"),
    };
  }
  return base;
}