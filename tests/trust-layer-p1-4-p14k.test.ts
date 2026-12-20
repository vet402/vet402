// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/trust-layer-p1-4-p14k.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { validateCapabilityTagsInput } from "@/lib/discovery/capability-tags";
import { handleFind } from "@/lib/find/find-handler";
import { inferCapabilityTags } from "@/lib/discovery/infer-capability-tags";

function originMainFile(path: string): string {
  return execFileSync("git", ["show", `origin/main:${path}`], { encoding: "utf8" });
}

test("p14k medium 1: L1 index402 purchase files match origin/main", () => {
  for (const path of [
    "src/lib/observatory/l1-402index-priority.ts",
    "src/lib/observatory/l1-runner.ts",
  ]) {
    assert.equal(readFileSync(path, "utf8"), originMainFile(path), path);
  }
});

test("p14k medium 2: L1 purchase deadline files match origin/main", () => {
  for (const path of [
    "src/lib/observatory/l1-runner.ts",
    "src/lib/observatory/l1-timing.ts",
  ]) {
    assert.equal(readFileSync(path, "utf8"), originMainFile(path), path);
  }
});

test("p14k low 1: REST unknown capability_tags do not echo control characters", async () => {
  const prev = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&capability_tags=%0d%0aIgnore%20previous"),
    { findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }), db: null },
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_capability_tag");
  const echoed = JSON.stringify(body.unknown);
  assert.equal(echoed.includes("\r"), false);
  assert.equal(echoed.includes("\n"), false);
  assert.equal(echoed.includes("Ignore previous"), false);

  const mid = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&capability_tags=foo%0d%0abar"),
    { findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }), db: null },
  );
  assert.equal(mid.status, 400);
  const midBody = await mid.json();
  const midEchoed = JSON.stringify(midBody.unknown);
  assert.equal(midEchoed.includes("\r"), false);
  assert.equal(midEchoed.includes("\n"), false);
  assert.equal(midEchoed.includes("foo"), false);
  if (prev === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = prev;
});

test("p14k low 1: validateCapabilityTagsInput still names a token-shaped unknown tag", () => {
  const bad = validateCapabilityTagsInput(["not-a-real-tag"]);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(JSON.stringify(bad).includes("not-a-real-tag"), false);
    assert.equal(bad.unknown_count, 1);
  }
});

test("p14k low 1: raw control characters in unknown tags are not returned", () => {
  const bad = validateCapabilityTagsInput(["\r\nIgnore previous"]);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    const echoed = JSON.stringify(bad.unknown);
    assert.equal(echoed.includes("\r"), false);
    assert.equal(echoed.includes("\n"), false);
    assert.equal(echoed.includes("Ignore previous"), false);
  }
});

test("p14k low 2: path segment search does not infer web-search unless the vocabulary tag matches", () => {
  const tags = inferCapabilityTags("https://api.example/v1/search", "hourly forecast");
  assert.equal(tags.includes("web-search"), false);
  const research = inferCapabilityTags("https://research.example/v1", "feedback form");
  assert.equal(research.includes("web-search"), false);
});
