// A-L9 R2: 似せ売り手候補（純関数と route 契約）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LOOKALIKE_CONFIG,
  effectiveLookalikeConfig,
  isLookalikePair,
  lookalikeScore,
  sameSellerByHost,
  type LookalikeEndpoint,
} from "@/lib/lookalike/similarity";
import { GET } from "@/app/api/v1/lookalike/route";
import { NextRequest } from "next/server";

const ROOT = process.cwd();

function ep(
  overrides: Partial<LookalikeEndpoint> & Pick<LookalikeEndpoint, "resource_url">,
): LookalikeEndpoint {
  return {
    description: "Paid weather API for agents",
    declared_schema: {
      properties: {
        output: {
          properties: {
            example: { properties: { temp: { type: "number" }, city: { type: "string" } }, required: ["temp", "city"] },
          },
        },
      },
    },
    pay_to: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    first_seen_at: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

test("same shape, different host and payTo, later listing can pair with earlier", () => {
  const earlier = ep({
    resource_url: "https://original.example/v1/weather",
    pay_to: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    first_seen_at: "2026-01-01T00:00:00.000Z",
  });
  const later = ep({
    resource_url: "https://copycat.example/v1/weather",
    pay_to: "0xcccccccccccccccccccccccccccccccccccccccc",
    first_seen_at: "2026-06-15T00:00:00.000Z",
  });
  assert.equal(isLookalikePair(later, earlier), true);
  const score = lookalikeScore(later, earlier);
  assert.ok(score.similarity >= LOOKALIKE_CONFIG.minSimilarity);
});

test("same registrable domain (subdomains): not a candidate pair", () => {
  const a = ep({ resource_url: "https://a.evil.com/v1/x", pay_to: "0x1111111111111111111111111111111111111111" });
  const b = ep({
    resource_url: "https://b.evil.com/v1/x",
    pay_to: "0x2222222222222222222222222222222222222222",
    first_seen_at: "2026-01-01T00:00:00.000Z",
  });
  assert.ok(sameSellerByHost(a.resource_url, b.resource_url));
  assert.equal(isLookalikePair(a, b), false);
});

test("same payTo: not a candidate pair", () => {
  const pay = "0xdddddddddddddddddddddddddddddddddddddddd";
  const earlier = ep({ resource_url: "https://one.example/r", pay_to: pay, first_seen_at: "2026-01-01T00:00:00.000Z" });
  const later = ep({ resource_url: "https://two.example/r", pay_to: pay, first_seen_at: "2026-02-01T00:00:00.000Z" });
  assert.equal(isLookalikePair(later, earlier), false);
});

test("direction: earlier listing is not a candidate when subject is the earlier one", () => {
  const earlier = ep({
    resource_url: "https://original.example/v1/weather",
    pay_to: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    first_seen_at: "2026-01-01T00:00:00.000Z",
  });
  const later = ep({
    resource_url: "https://copycat.example/v1/weather",
    pay_to: "0xcccccccccccccccccccccccccccccccccccccccc",
    first_seen_at: "2026-06-15T00:00:00.000Z",
  });
  assert.equal(isLookalikePair(earlier, later), false);
  assert.equal(isLookalikePair(later, earlier), true);
});

test("empty descriptions yield description similarity 0", () => {
  const a = ep({ description: "", resource_url: "https://a.example/x" });
  const b = ep({ description: "   ", resource_url: "https://b.example/x" });
  const { parts } = lookalikeScore(a, b);
  assert.equal(parts.description, 0);
});

test("threshold boundary: at minSimilarity passes, just below fails", () => {
  const cfg = { minSimilarity: 0.85, weights: LOOKALIKE_CONFIG.weights };
  const subject = ep({
    resource_url: "https://sub.example/p/a",
    description: "alpha beta gamma",
    declared_schema: null,
    first_seen_at: "2026-03-01T00:00:00.000Z",
  });
  const other = ep({
    resource_url: "https://oth.example/p/a",
    description: "alpha beta delta",
    declared_schema: null,
    pay_to: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    first_seen_at: "2026-01-01T00:00:00.000Z",
  });
  const { similarity } = lookalikeScore(subject, other, cfg.weights);
  assert.equal(isLookalikePair(subject, other, { ...cfg, minSimilarity: similarity }), true);
  assert.equal(isLookalikePair(subject, other, { ...cfg, minSimilarity: similarity + 0.0001 }), false);
});

test("GET /api/v1/lookalike response JSON has no pay_to or payTo keys", async () => {
  const prev = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  const req = new NextRequest("https://vet402.com/api/v1/lookalike?url=https%3A%2F%2Fexample.com%2Fx");
  const res = await GET(req);
  const text = await res.text();
  if (prev) process.env.DATABASE_URL = prev;
  assert.ok(!/\bpay_to\b/.test(text));
  assert.ok(!/\bpayTo\b/.test(text));
  assert.equal(res.status, 503);
});

test("decide.ts and rules.ts do not import lookalike", () => {
  const decide = readFileSync(join(ROOT, "src/lib/decision/decide.ts"), "utf8");
  const rules = readFileSync(join(ROOT, "src/lib/decision/rules.ts"), "utf8");
  assert.ok(!/lookalike/.test(decide));
  assert.ok(!/lookalike/.test(rules));
});

test("LOOKALIKE_MIN_SIMILARITY env override", () => {
  const prev = process.env.LOOKALIKE_MIN_SIMILARITY;
  process.env.LOOKALIKE_MIN_SIMILARITY = "0.9";
  assert.equal(effectiveLookalikeConfig().minSimilarity, 0.9);
  process.env.LOOKALIKE_MIN_SIMILARITY = "nope";
  assert.equal(effectiveLookalikeConfig().minSimilarity, LOOKALIKE_CONFIG.minSimilarity);
  if (prev === undefined) delete process.env.LOOKALIKE_MIN_SIMILARITY;
  else process.env.LOOKALIKE_MIN_SIMILARITY = prev;
});

test("lookalikeScore parts are rounded to four decimal places", () => {
  const a = ep({ description: "foo bar", resource_url: "https://a.example/x/y" });
  const b = ep({ description: "foo baz", resource_url: "https://b.example/x/z", first_seen_at: "2026-01-01T00:00:00.000Z" });
  const { parts, similarity } = lookalikeScore(a, b);
  for (const v of [parts.description, parts.path, parts.schema, similarity]) {
    const s = String(v);
    const frac = s.includes(".") ? s.split(".")[1] : "";
    assert.ok(frac.length <= 4);
  }
});