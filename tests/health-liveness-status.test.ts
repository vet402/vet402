// ============================================================
// PUBLIC /api/health: 200 for ok and warn, 503 for error.
//
// 2026-08-13 pinned degraded to 503 so a poller that reads only the code
// would see a half-down product. 2026-12-01 splits that in two. A probe
// that still returns a verdict with a missing or slow input (the 11/30
// public causes were "payee lookup slow" and "score input slow (wallet)",
// and the day had zero error samples) is warn + HTTP 200. A probe that
// returns no verdict is error + HTTP 503. The snapshot row stays
// ok | degraded | error.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateLiveness, livenessHttpStatus, livenessPublicStatus } from "@/lib/health/liveness";
import { deepFailureIsCritical } from "@/lib/health/deep-checks";
import { scoringProbeCacheTtlMs } from "@/lib/health/scoring-probe";
import { payeeProbeCacheTtlMs } from "@/lib/scoring/payee-probe";
import { LIVENESS_PUBLIC_SENTENCE, healthBodyUpdatesBanner, livenessBannerMessage } from "@/lib/health/banner-message";

const probe = (status: "ok" | "degraded" | "error") => async () => ({ status });

test("a degraded probe is HTTP 200 — a slow input is not an outage", () => {
  assert.equal(livenessHttpStatus("degraded"), 200);
  assert.equal(livenessPublicStatus("degraded"), "warn");
});

test("ok is 200 and error is the 503", () => {
  assert.equal(livenessHttpStatus("ok"), 200);
  assert.equal(livenessPublicStatus("ok"), "ok");
  assert.equal(livenessHttpStatus("error"), 503);
  assert.equal(livenessPublicStatus("error"), "error");
});

test("a degraded BUYER-side probe stays 200 with snapshot status degraded", async () => {
  const result = await evaluateLiveness({ scoring: probe("ok"), payee: probe("degraded") });
  assert.equal(result.status, "degraded");
  assert.equal(result.httpStatus, 200);
  assert.equal(livenessPublicStatus(result.status), "warn");
});

test("a degraded SELLER-side probe stays 200 with snapshot status degraded", async () => {
  const result = await evaluateLiveness({ scoring: probe("degraded"), payee: probe("ok") });
  assert.equal(result.status, "degraded");
  assert.equal(result.httpStatus, 200);
  assert.equal(livenessPublicStatus(result.status), "warn");
});

test("both probes healthy is 200 ok", async () => {
  const result = await evaluateLiveness({ scoring: probe("ok"), payee: probe("ok") });
  assert.equal(result.status, "ok");
  assert.equal(result.httpStatus, 200);
  assert.equal(livenessPublicStatus(result.status), "ok");
});

test("error still outranks degraded and is the 503", async () => {
  const result = await evaluateLiveness({ scoring: probe("degraded"), payee: probe("error") });
  assert.equal(result.status, "error");
  assert.equal(result.httpStatus, 503);
  assert.equal(livenessPublicStatus(result.status), "error");
});

test("warn and error use different HTTP codes", async () => {
  const degraded = await evaluateLiveness({ scoring: probe("ok"), payee: probe("degraded") });
  const down = await evaluateLiveness({ scoring: probe("error"), payee: probe("error") });
  assert.equal(degraded.httpStatus, 200);
  assert.equal(down.httpStatus, 503);
  assert.notEqual(livenessPublicStatus(degraded.status), livenessPublicStatus(down.status));
});

test("deep checks: protect_terms_fetch runs only when FETCH is enabled", () => {
  const deep = readFileSync(join(process.cwd(), "src/lib/health/deep-checks.ts"), "utf8");
  const block = deep.slice(deep.indexOf("protectTermsFetchEnabled"), deep.indexOf("return {", deep.indexOf("protectTermsFetchEnabled")));
  assert.match(block, /protectTermsFetchEnabled\(\)/);
  assert.match(block, /protectTermsMonitorStale/);
  assert.ok(block.indexOf("protectTermsFetchEnabled") < block.indexOf("protectTermsMonitorStale"));
});

test("deep checks: a missing score input is not fatal, a missing score is", () => {
  assert.equal(deepFailureIsCritical("scoring", "degraded"), false);
  assert.equal(deepFailureIsCritical("scoring", "error"), true);
  assert.equal(deepFailureIsCritical("feedback_indexer", "lagging"), false);
  assert.equal(deepFailureIsCritical("feedback_indexer", "error"), false);
  assert.equal(deepFailureIsCritical("agent_wallet_index", "lagging"), false);
  assert.equal(deepFailureIsCritical("rpc", "error"), true);
  assert.equal(deepFailureIsCritical("database", "error"), true);
  assert.equal(deepFailureIsCritical("database", "unconfigured"), true);
  assert.equal(deepFailureIsCritical("env", "error"), true);
  assert.equal(deepFailureIsCritical("block_schedule", "drift"), true);
  assert.equal(deepFailureIsCritical("block_schedule", "unknown"), false);
  assert.equal(deepFailureIsCritical("settlements_index", "lagging"), true);
  assert.equal(deepFailureIsCritical("settlements_index", "error"), false);
  assert.equal(deepFailureIsCritical("block_interval", "drift:base"), false);
  assert.equal(deepFailureIsCritical("protect_terms_fetch", "stale"), true);
  assert.equal(deepFailureIsCritical("protect_terms_fetch", "off"), false);
});

test("a degraded probe is memoised on the short TTL, not the success minute", () => {
  assert.equal(scoringProbeCacheTtlMs("ok"), 60_000);
  assert.equal(scoringProbeCacheTtlMs("degraded"), 15_000);
  assert.equal(scoringProbeCacheTtlMs("error"), 15_000);
  const prev = process.env.HEALTH_PAYEE_PROBE_TTL_MS;
  delete process.env.HEALTH_PAYEE_PROBE_TTL_MS;
  try {
    assert.equal(payeeProbeCacheTtlMs("ok"), 60_000);
    assert.equal(payeeProbeCacheTtlMs("degraded"), 15_000);
    assert.equal(payeeProbeCacheTtlMs("error"), 15_000);
  } finally {
    if (prev === undefined) delete process.env.HEALTH_PAYEE_PROBE_TTL_MS;
    else process.env.HEALTH_PAYEE_PROBE_TTL_MS = prev;
  }
});

test("both probes are run concurrently, not in sequence", async () => {
  const order: string[] = [];
  const slow = async () => {
    order.push("scoring:start");
    await new Promise((r) => setTimeout(r, 30));
    order.push("scoring:end");
    return { status: "ok" as const };
  };
  const quick = async () => {
    order.push("payee:start");
    return { status: "ok" as const };
  };
  await evaluateLiveness({ scoring: slow, payee: quick });
  // payee starts before scoring finishes — the endpoint costs the slower
  // probe, not the sum of both.
  assert.deepEqual(order, ["scoring:start", "payee:start", "scoring:end"]);
});

test("the public status banner reads GET /api/health and does not import scoring engines", () => {
  const banner = readFileSync(
    join(process.cwd(), "src/components/site/StatusBanner.tsx"),
    "utf8",
  );
  const layout = readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf8");
  const health = readFileSync(join(process.cwd(), "src/app/api/health/route.ts"), "utf8");
  const chrome = readFileSync(
    join(process.cwd(), "src/components/site/SiteChrome.tsx"),
    "utf8",
  );
  assert.match(banner, /\/api\/health/);
  assert.match(banner, /livenessBannerMessage/);
  assert.doesNotMatch(banner, /evaluateLiveness/);
  assert.doesNotMatch(banner, /runPayeeProbe/);
  assert.doesNotMatch(banner, /runScoringProbe/);
  assert.doesNotMatch(layout, /StatusBanner/);
  assert.match(chrome, /StatusBanner/);
  assert.match(health, /recordHealthSnapshotIfDue/);
});

test("outage copy is silent on ok and warn, and warn clears a previous strip", () => {
  assert.equal(livenessBannerMessage("ok"), null);
  assert.equal(livenessBannerMessage("warn"), null);
  assert.equal(livenessBannerMessage("rate_limited"), null);
  assert.equal(livenessBannerMessage(undefined), null);
  assert.equal(livenessBannerMessage("error"), LIVENESS_PUBLIC_SENTENCE);
  assert.equal(livenessBannerMessage("degraded"), LIVENESS_PUBLIC_SENTENCE);
  assert.equal(healthBodyUpdatesBanner(true, "warn"), true);
  assert.equal(healthBodyUpdatesBanner(false, "error"), true);
  assert.doesNotMatch(LIVENESS_PUBLIC_SENTENCE, /—|–|payee|indexer/);
});
