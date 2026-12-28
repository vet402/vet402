// 2026-11-30 WO-2: the daily free tier sentence appears only while KEYLESS_DAILY_X402 is on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keylessDailySentence } from "../src/lib/api/keyless-limits";

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("no daily sentence while the flag is off", () => {
  withEnv({ KEYLESS_DAILY_X402: undefined, X402_OVERAGE_PRICE_ATOMIC: undefined }, () => {
    assert.equal(keylessDailySentence(), null);
  });
  withEnv({ KEYLESS_DAILY_X402: "0" }, () => {
    assert.equal(keylessDailySentence(), null);
  });
});

test("flag on: states the two free counts per UTC day and the default price", () => {
  withEnv({ KEYLESS_DAILY_X402: "1", X402_OVERAGE_PRICE_ATOMIC: undefined }, () => {
    const s = keylessDailySentence();
    assert.ok(s);
    assert.match(s, /first 1,000 calls per IP each UTC day are free on \/api\/v1\/check, \/api\/v1\/decision and \/api\/v1\/resources\/\{id\}\/decision, counted together\./);
    assert.match(s, /The \/check page and every MCP tool except check_x402_seller have a separate count: the first 100 per IP each UTC day/);
    assert.match(s, /With an API key on the Free plan, the first 1,000 decision calls per account each UTC day are free, and later ones draw on the monthly quota\./);
    assert.match(s, /\/api\/v1\/resources\/\{id\}\/decision/);
    // 2026-12-14: /check とそのページは2026-12-28 から別の枠。presign・resolve・check_x402_seller は数えない。/check は x402 の Base だけ。
    assert.match(s, /\/api\/v1\/check takes x402 on Base,/);
    assert.match(s, /presign scan, \/api\/v1\/resolve and check_x402_seller are not counted/);
    assert.doesNotMatch(s, /stay free/);
    assert.match(s, /every MCP tool except check_x402_seller/);
    assert.match(s, /MCP tools need an API key/);
    assert.match(s, /\$0\.002 in USDC/);
    assert.match(s, /x402 on Base or MPP on Solana/);
  });
});

test("flag on: the price follows X402_OVERAGE_PRICE_ATOMIC", () => {
  withEnv({ KEYLESS_DAILY_X402: "1", X402_OVERAGE_PRICE_ATOMIC: "4000" }, () => {
    assert.match(keylessDailySentence() ?? "", /\$0\.004 in USDC/);
  });
});

test("public copy rules: no we, no em dash, no semicolon", () => {
  withEnv({ KEYLESS_DAILY_X402: "1" }, () => {
    const s = keylessDailySentence() ?? "";
    assert.doesNotMatch(s, /\b(we|our|us)\b/i);
    assert.doesNotMatch(s, /—/);
    assert.doesNotMatch(s, /;/);
  });
});
