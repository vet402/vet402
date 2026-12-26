import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { hookUsageChainOf, hookUsageNetworkForCount } from "@/lib/api/hook-usage";
import { publishMonthlyRelations } from "@/lib/api/decision-usage";
import { handlePresign } from "@/lib/api/presign-handler";
import { mcpDeps } from "@/lib/mcp/deps";

test("hookUsageNetworkForCount ignores catalog capture and prefers selected_network", () => {
  assert.equal(hookUsageNetworkForCount("eip155:42220", null), "eip155:42220");
  assert.equal(hookUsageNetworkForCount("celo", "eip155:8453"), "eip155:42220");
  assert.equal(hookUsageNetworkForCount("???", "eip155:42220"), "eip155:42220");
  assert.equal(hookUsageNetworkForCount(undefined, "celo"), "eip155:42220");
  assert.equal(hookUsageNetworkForCount("", null), "");
});

test("hookUsageChainOf counts only fresh recommendations with a chain", () => {
  const body = { recommendation: "ALLOW", not_in_catalog: false };
  assert.equal(hookUsageChainOf(200, body, "eip155:42220"), "eip155:42220");
  assert.equal(hookUsageChainOf(200, body, "celo"), "eip155:42220");
  assert.equal(hookUsageChainOf(200, { recommendation: null }, "eip155:42220"), "");
  assert.equal(hookUsageChainOf(200, body, ""), "");
  assert.equal(hookUsageChainOf(400, body, "eip155:42220"), "");
  assert.equal(hookUsageChainOf(200, { recommendation: "ALLOW", not_in_catalog: true }, "eip155:42220"), "");
});

test("keyless presign route does not clone the request for hook network peek", async () => {
  let clones = 0;
  const origClone = NextRequest.prototype.clone;
  NextRequest.prototype.clone = function cloneCounted(this: NextRequest) {
    clones += 1;
    return origClone.call(this);
  };
  try {
    process.env.PROXY_HEADER_SOURCE = "generic";
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const req = new NextRequest("https://vet402.com/api/v1/check/presign", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.50",
      },
      body: JSON.stringify({ selected_network: "eip155:42220" }),
    });
    const res = await handleKeylessCheckRoute(req, "rest:presign", async () => new Response("{}", { status: 200 }));
    assert.equal(res.status, 200);
    assert.equal(clones, 0);
  } finally {
    NextRequest.prototype.clone = origClone;
  }
});

test("Bearer presign with declared body over 64 KB is 413 and route does not clone for hook peek", async () => {
  let clones = 0;
  const origClone = NextRequest.prototype.clone;
  NextRequest.prototype.clone = function cloneCounted(this: NextRequest) {
    clones += 1;
    return origClone.call(this);
  };
  try {
    process.env.PROXY_HEADER_SOURCE = "generic";
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const pad = "x".repeat(70_000);
    const body = JSON.stringify({ pad });
    const req = new NextRequest("https://vet402.com/api/v1/check/presign", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "198.51.100.51",
        authorization: "Bearer vouch_live_deadbeef",
        "content-length": String(Buffer.byteLength(body, "utf8")),
      },
      body,
    });
    const res = await handleKeylessCheckRoute(req, "rest:presign", (r, deps) => handlePresign(r, { ...mcpDeps(), ...deps }));
    assert.equal(res.status, 413);
    assert.equal(((await res.json()) as { error: string }).error, "body_too_large");
    assert.equal(clones, 0);
  } finally {
    NextRequest.prototype.clone = origClone;
  }
});

test("publishMonthlyRelations exposes decision and hook call counts separately", () => {
  const rows = publishMonthlyRelations([
    { relation: "external", owners: 4, calls: 10, hook_calls: 3 },
    { relation: "unclassified", owners: 4, calls: 0, hook_calls: 0 },
  ]);
  const external = rows.find((r) => r.owner_relation === "external");
  assert.deepEqual(external, { owner_relation: "external", owners: 4, calls: 10, hook_calls: 3, batch_calls: 0 });
  const unclassified = rows.find((r) => r.owner_relation === null);
  assert.deepEqual(unclassified, { owner_relation: null, owners: 4 });
});