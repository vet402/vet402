// (d) The free daily limit keeps its status words and existing keys, and names the keyless Pro purchase.
delete process.env.DATABASE_URL;

import { test } from "node:test";
import assert from "node:assert/strict";

import { keylessDailyMcpLimitResult } from "@/lib/keyless-daily/gate";
import { keylessDailyLimitFields } from "@/lib/keyless-daily/limit-body";

test("(d) keyless daily 429 and 402 guidance keep the old keys and name pro/keyless", () => {
  for (const payable of [false, true]) {
    const fields = keylessDailyLimitFields(payable);
    assert.equal(fields.error, "keyless_daily_limit");
    assert.equal(typeof fields.limit, "number");
    assert.ok(fields.get_key_url.endsWith("/signup"));
    assert.match(fields.message, /pro\/keyless/);
    assert.match(fields.pro_keyless_url, /\/api\/v1\/billing\/pro\/keyless$/);
    assert.equal(fields.message.includes("we "), false);
  }
  const hosted = keylessDailyMcpLimitResult();
  assert.match(hosted.content[0]!.text, /pro\/keyless/);
});
