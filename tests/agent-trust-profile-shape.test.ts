// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/agent-trust-profile-shape.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { getAgentTrustProfileOutput } from "@/lib/mcp/schemas";

test("agent_trust_profile.v1 sample matches strict MCP output schema (§3.2 shapes)", () => {
  const sample = {
    type: "agent_trust_profile.v1",
    query: { agentId: null, chain: "eip155:8453", origin: "https://api.exa.ai", payTo: null },
    identities: [],
    listings: [
      {
        url: "https://api.exa.ai/search",
        verdict: "UNKNOWN",
        reason_codes: [],
        protect_supported: false,
        protect_adjusted_lower_bound: 0,
      },
    ],
    erc8004_feedback_summary: { verified_paid: 0, mismatch: 0, no_proof: 0, unfetchable: 0 },
    aggregate: {
      overall_verdict: "UNKNOWN",
      delivered_rate_30d: null,
      wilson_lower_bound: 0,
      protect_qualified_listings: 0,
    },
    next_action: {
      action_kind: "call_mcp_tool",
      mcp_tool: "check_x402_seller",
      mcp_args: { url: "https://api.exa.ai/search" },
      sdk_call: null,
      protect_recommended: false,
      reason_code: "identity_resolution_not_implemented",
    },
    signature_envelope: {
      algorithm: "Ed25519",
      canonicalization: "RFC8785-JCS",
      key_id: "test-key",
      issued_at: "2026-12-19T00:00:00.000Z",
      expires_at: "2026-12-19T01:00:00.000Z",
      signature: `0x${"ab".repeat(64)}`,
    },
  };
  const parsed = getAgentTrustProfileOutput.safeParse(sample);
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.format()));
});