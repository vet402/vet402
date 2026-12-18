// (c) MCP answers that name the free keyless window also name the keyless Pro purchase.
delete process.env.DATABASE_URL;

import { test } from "node:test";
import assert from "node:assert/strict";

test("(c) the package rate_limited summary names pro/keyless", async () => {
  const { decideFromFailure } = await import("../packages/mcp-server/src/decision.js");
  assert.match(decideFromFailure("rate_limited").summary, /pro\/keyless/);
  assert.doesNotMatch(decideFromFailure("request_failed").summary, /pro\/keyless/);
});
