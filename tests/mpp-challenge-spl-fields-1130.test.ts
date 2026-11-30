// 2026-11-30: the pay CLI (solana-foundation/pay) refused the paid check challenge with
// "methodDetails.decimals is required for SPL charges (spec §7.2)". Pin the SPL fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMppSolanaChallenge, SOLANA_USDC_DECIMALS } from "../src/lib/paid-check/mpp-challenge";

const rails = { recipient: "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg", secretKey: "test-secret" } as never;

function decodeRequest(wwwAuthenticate: string): Record<string, unknown> {
  const m = /request="([^"]+)"/.exec(wwwAuthenticate);
  assert.ok(m, "request param present");
  return JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
}

test("SPL charge challenge states decimals 6 and network mainnet", () => {
  const c = buildMppSolanaChallenge(rails, "2000", Date.UTC(2026, 10, 30), ["push", "pull"]);
  const req = decodeRequest(c.wwwAuthenticate);
  const md = req.methodDetails as Record<string, unknown>;
  assert.equal(SOLANA_USDC_DECIMALS, 6);
  assert.equal(md.decimals, 6);
  assert.equal(md.network, "mainnet");
  assert.deepEqual(md.supportedModes, ["push", "pull"]);
  assert.equal(req.amount, "2000");
});

test("the signed request is the one sent (decimals is covered by the challenge id)", () => {
  const c = buildMppSolanaChallenge(rails, "2000", Date.UTC(2026, 10, 30));
  assert.equal(c.request.methodDetails.decimals, 6);
  assert.equal(Buffer.from(c.requestB64, "base64url").toString("utf8"), JSON.stringify(c.request));
});
