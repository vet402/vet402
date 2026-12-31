/**
 * The approval server refused: what callPublicApprovalMcp returns, and what the caller reads.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { callPublicApprovalMcp, sellerRefusedSummary } from "../dist/approval-request.js";

test("sellerRefusedSummary includes server reason and codes within 300 characters", () => {
  const summary = sellerRefusedSummary({
    reason: "Live 402 has no Base USDC accept at the verified price.",
    codes: ["no_base_accept"],
  });
  assert.match(summary, /Live 402 has no Base USDC accept/);
  assert.match(summary, /no_base_accept/);
  assert.ok(summary.length <= 300);
  const long = sellerRefusedSummary({ reason: "x".repeat(400), codes: ["a"] });
  assert.ok(long.length <= 300);
});

test("callPublicApprovalMcp treats structured refused without isError as refusal", async () => {
  const answer = (structuredContent) =>
    (async (_url, init) => {
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      const msg = JSON.parse(String(init.body));
      if (msg.id === undefined) return new Response(null, { status: 202 });
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1.0.0" } }
          : { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), { headers: { "content-type": "application/json" } });
    });
  const ask = (body) =>
    callPublicApprovalMcp(
      { url: "https://api.example.org/x", method: "GET", network: "eip155:8453", max_amount_usd: 1 },
      { mcpUrl: "https://mcp.example.org/mcp", fetch: answer(body), nowMs: Date.now() },
    );
  assert.deepEqual(await ask({ refused: true, reason: "test no isError", codes: ["no_base_accept"] }), { kind: "refused", reason: "test no isError", codes: ["no_base_accept"] });
  assert.equal((await ask({ approval_id: "a" })).kind, "ok");
});

test("a refusal reason made only of control characters falls back to the fixed sentence", () => {
  assert.equal(sellerRefusedSummary({ reason: "\u0000\u0001", codes: [] }), "The approval server refused this payment request.");
});
