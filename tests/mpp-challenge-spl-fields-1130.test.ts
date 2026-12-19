// 2026-11-30: the pay CLI (solana-foundation/pay) refused the paid check challenge with
// "methodDetails.decimals is required for SPL charges (spec §7.2)". Pin the SPL fields.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMppSolanaChallenge, canonicalJson, SOLANA_USDC_DECIMALS } from "../src/lib/paid-check/mpp-challenge";

const rails = { recipient: "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg", secretKey: "test-secret" } as never;

function decodeRequest(wwwAuthenticate: string): Record<string, unknown> {
  const m = /request="([^"]+)"/.exec(wwwAuthenticate);
  assert.ok(m, "request param present");
  return JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
}

test("SPL charge challenge states decimals 6 and network mainnet", async () => {
  const c = await buildMppSolanaChallenge(rails, "2000", Date.UTC(2026, 10, 30), ["push", "pull"]);
  const req = decodeRequest(c.wwwAuthenticate);
  const md = req.methodDetails as Record<string, unknown>;
  assert.equal(SOLANA_USDC_DECIMALS, 6);
  assert.equal(md.decimals, 6);
  assert.equal(md.network, "mainnet");
  assert.deepEqual(md.supportedModes, ["push", "pull"]);
  assert.equal(req.amount, "2000");
});

test("the signed request is the one sent (decimals is covered by the challenge id)", async () => {
  const c = await buildMppSolanaChallenge(rails, "2000", Date.UTC(2026, 10, 30));
  assert.equal(c.request.methodDetails.decimals, 6);
  assert.equal(Buffer.from(c.requestB64, "base64url").toString("utf8"), canonicalJson(c.request));
});

test("request bytes are canonical: keys sorted at every level, so a client that re-canonicalizes sends the same bytes", async () => {
  const c = await buildMppSolanaChallenge(rails, "2000", Date.UTC(2026, 10, 30), ["push", "pull"]);
  const raw = Buffer.from(c.requestB64, "base64url").toString("utf8");
  assert.equal(
    raw,
    '{"amount":"2000","currency":"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v","methodDetails":{"decimals":6,"network":"mainnet","supportedModes":["push","pull"]},"recipient":"5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg"}',
  );
  // Same result as sorting keys with JSON.parse + a sorted re-stringify.
  const sortDeep = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sortDeep) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortDeep((v as Record<string, unknown>)[k])])) : v;
  assert.equal(raw, JSON.stringify(sortDeep(JSON.parse(raw))));
});

test("canonicalJson sorts nested keys and keeps array order", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, 1], c: "x" } }), '{"a":{"c":"x","d":[3,1]},"b":1}');
});
