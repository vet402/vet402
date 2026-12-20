/**
 * Table-faithful reference for P1-4 discovery gates (not imported from find-discovery-query).
 * Used only in differential tests.
 */
import { validateCapabilityTagsInput } from "@/lib/discovery/capability-tags";

export type RefFindDiscoveryOutcome =
  | { kind: "ok"; blendOn: boolean; filterActive: boolean }
  | { kind: "blend_disabled" }
  | { kind: "invalid_capability_tag" };

/** Reference for parseFindDiscoveryOptions / MCP find gate (D02, D03, G4). */
export function referenceFindDiscoveryGate(input: {
  blendOn: boolean;
  protectSupported?: boolean;
  capabilityTags?: string[];
}): RefFindDiscoveryOutcome {
  const tags = (input.capabilityTags ?? []).map((t) => t.trim()).filter((t) => t.length > 0);
  if (!input.blendOn) {
    if (input.protectSupported === true) return { kind: "blend_disabled" };
    if (tags.length > 0) return { kind: "blend_disabled" };
    return { kind: "ok", blendOn: false, filterActive: false };
  }
  if (tags.length > 0) {
    const tagCheck = validateCapabilityTagsInput(tags);
    if (!tagCheck.ok) return { kind: "invalid_capability_tag" };
  }
  const filterActive = input.protectSupported === true || tags.length > 0;
  return { kind: "ok", blendOn: true, filterActive };
}

export function referenceAltFindMcpArgs(query: string): Record<string, unknown> {
  return { query };
}

export type RefFunnelBody = { pay_original: boolean; sdk_call: string | null };

/** I01–I05: body fields when structured funnel is on. */
export function referenceFunnelBodyForActionKind(actionKind: string): RefFunnelBody {
  if (actionKind === "call_sdk_protect_pay") {
    return { pay_original: false, sdk_call: "protect_pay" };
  }
  if (actionKind === "call_standard_x402") {
    return { pay_original: true, sdk_call: null };
  }
  return { pay_original: false, sdk_call: null };
}