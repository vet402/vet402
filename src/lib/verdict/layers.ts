import type { L0Verdict } from "@/components/site/Figures";

const L0_FAIL = new Set(["l0_fail"]);
const L1_PASS = new Set(["l1_delivered"]);
const L1_FAIL = new Set([
  "l1_never_delivered",
  "l1_paid_not_delivered",
  "l1_latest_failed",
  "l1_stale",
  "l1_paid_not_delivered_2x_seller",
]);
const L2_PASS = new Set(["l2_conform", "l2_conform_no_required_keys"]);
const L2_FAIL = new Set(["l2_mismatch", "l2_mismatch_unexplained"]);

function layerFromCodes(codes: readonly string[], pass: Set<string>, fail: Set<string>, l0Status: string | null, layer: "l0" | "l1" | "l2"): L0Verdict {
  if (layer === "l0" && l0Status === "pass") return "pass";
  if (layer === "l0" && l0Status === "fail") return "fail";
  if (layer === "l0" && l0Status === "unverified") return "unverified";
  const prefix = `${layer}_`;
  for (const c of codes) {
    if (pass.has(c)) return "pass";
    if (fail.has(c)) return "fail";
    if (c.startsWith(prefix) && c.includes("fail")) return "fail";
    if (c.startsWith(prefix) && c.includes("pass")) return "pass";
  }
  if (layer === "l0" && codes.some((c) => c.startsWith("l0_unverified"))) return "unverified";
  if (layer === "l1" && codes.some((c) => c.startsWith("l1_"))) return "unverified";
  if (layer === "l2" && codes.some((c) => c.startsWith("l2_"))) return "unverified";
  return "unverified";
}

export function layerVerdictsFromCheck(input: {
  reason_codes: readonly string[];
  l0_status: string | null;
}): { l0: L0Verdict; l1: L0Verdict; l2: L0Verdict } {
  const codes = input.reason_codes;
  return {
    l0: layerFromCodes(codes, new Set(["l0_pass"]), L0_FAIL, input.l0_status, "l0"),
    l1: layerFromCodes(codes, L1_PASS, L1_FAIL, null, "l1"),
    l2: layerFromCodes(codes, L2_PASS, L2_FAIL, null, "l2"),
  };
}