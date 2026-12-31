// Paid /check seller verdict history (no DB).
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { enrichPaidCheckResponse, PAID_CHECK_HISTORY_READ_TIMEOUT_MS } from "@/lib/paid-check/enrich-response";
import { handleCheck } from "@/lib/api/check-handler";
import { CHECK_SELLER_WATCH_HINT } from "@/lib/api/check-seller-watch-hint";
import { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } from "@/lib/billing/seller-watch-limits";
import { checkSeller, type McpDeps } from "@/lib/mcp/tools";
import {
  getResponseSigningJwks,
  resetResponseSigningCacheForTests,
  signedJson,
  verifyResponseSignature,
} from "@/lib/signing/response-signature";

const NOW = new Date("2026-12-10T00:00:00.000Z");
const URL = "https://api.example.org/x";

function fakeDeps(found: boolean): McpDeps {
  return {
    now: () => NOW,
    resolve: (async () =>
      found
        ? {
            resource: {
              observatory_id: "00000000-0000-0000-0000-000000000001",
              canonical_url: URL,
              method: "GET",
            },
            endpoints: [],
          }
        : { resource: null, endpoints: [] }) as unknown as McpDeps["resolve"],
    decide: (async () => null) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

const SAMPLE_HISTORY = {
  changes: [{ at: "2026-12-09T12:00:00.000Z", from: "fail", to: "pass", reason: "reverify" }],
  window: { days: 366 },
  asOf: NOW.toISOString(),
};

test("enrich adds history on paid 200 without altering check fields", async () => {
  const inner = NextResponse.json(
    { canonical_url: URL, not_in_catalog: false, recommendation: "ALLOW" },
    { status: 200, headers: { "content-type": "application/json" } },
  );
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(URL)}`);
  const res = await enrichPaidCheckResponse(inner, req, {
    readHistory: async () => SAMPLE_HISTORY,
    now: () => NOW,
  });
  const body = await res.json();
  assert.deepEqual(body.history, SAMPLE_HISTORY);
  assert.equal(body.recommendation, "ALLOW");
  assert.equal("history" in (await inner.clone().json()), false);
});

test("enrich skips history on not_in_catalog and non-200", async () => {
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(URL)}`);
  let res = await enrichPaidCheckResponse(
    NextResponse.json({ not_in_catalog: true, charged: false }, { status: 200 }),
    req,
    { readHistory: async () => SAMPLE_HISTORY },
  );
  assert.equal("history" in (await res.json()), false);
  res = await enrichPaidCheckResponse(NextResponse.json({ error: "x" }, { status: 402 }), req, {
    readHistory: async () => SAMPLE_HISTORY,
  });
  assert.equal(res.status, 402);
});

test("free GET /api/v1/check top-level key set is stable (no history)", async () => {
  process.env.PAID_CHANGE_NOTIFY = "1";
  const deps = fakeDeps(false);
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}`), deps);
  const keys = Object.keys(await res.json()).sort();
  // Frozen from origin/main handleCheck for not_in_catalog (2026-12-10). Paid /check must not change this set.
  const expected = [
    "alternatives",
    "as_of",
    "canonical_url",
    "delivery",
    "diagnose_url",
    "evidence_age",
    "freshness",
    "inputShapeHash",
    "l0_status",
    "l1_purchases",
    "listing_sources",
    "method",
    "method_url",
    "next_action",
    "not_in_catalog",
    "note",
    "pay_to_flags",
    "reason_codes",
    "reasons",
    "recommendation",
    "record_url",
    "refunds",
    "related_listings",
    "rules_version",
    "same_host_listings",
  // D2 §2.5（S2）: 兄弟の出品欄。paid /check のキー集合に足す（実装は payment ではなく checkSeller 本体）。
    "same_resource_listings",
    "spending_halted",
    "truncated",
    "verified_pay_to_by_network",
    "verified_terms",
    "watch",
  ];
  assert.deepEqual(keys, expected);
  assert.equal(keys.includes("history"), false);
});

function installTestSigningKey(): void {
  const { privateKey } = generateKeyPairSync("ed25519");
  process.env.VET402_RESPONSE_SIGNING_KEY = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  delete process.env.VET402_RESPONSE_SIGNING_PREVIOUS_PUBLIC_JWK;
  delete process.env.VET402_RESPONSE_SIGNING_VALID_FROM;
  resetResponseSigningCacheForTests();
}

function signedPath(req: Request): string {
  const u = new globalThis.URL(req.url);
  return u.pathname + u.search;
}

test("paid 200 with history verifies, and the signature from before history does not", async () => {
  const prev = process.env.VET402_RESPONSE_SIGNING_KEY;
  installTestSigningKey();
  try {
    const path = `/api/v1/paid/check?url=${encodeURIComponent(URL)}`;
    const req = new NextRequest(`https://vet402.com${path}`);
    const check = { canonical_url: URL, recommendation: "ALLOW" };
    const signed = signedJson(req, check);
    const headers = new Headers(signed.headers);
    headers.set("payment-response", "settle-token");
    const inner = new NextResponse(await signed.text(), { status: 200, headers });
    const stale = inner.headers.get("Vet402-Signature");
    const res = await enrichPaidCheckResponse(inner, req, {
      readHistory: async () => SAMPLE_HISTORY,
      now: () => NOW,
    });
    const body = await res.json();
    const jwks = getResponseSigningJwks();
    const fresh = res.headers.get("Vet402-Signature");
    assert.equal(verifyResponseSignature(stale, signedPath(req), body, jwks), false);
    assert.equal(verifyResponseSignature(fresh, signedPath(req), body, jwks), true);
    assert.equal(body.recommendation, "ALLOW");
    assert.deepEqual(body.history, SAMPLE_HISTORY);
    assert.equal(res.headers.get("payment-response"), "settle-token");
    assert.equal(res.status, 200);
  } finally {
    if (prev === undefined) delete process.env.VET402_RESPONSE_SIGNING_KEY;
    else process.env.VET402_RESPONSE_SIGNING_KEY = prev;
    resetResponseSigningCacheForTests();
  }
});

test("history read throw or timeout keeps the paid 200 and its signature", async () => {
  const prev = process.env.VET402_RESPONSE_SIGNING_KEY;
  installTestSigningKey();
  try {
    const path = `/api/v1/paid/check?url=${encodeURIComponent(URL)}`;
    const req = new NextRequest(`https://vet402.com${path}`);
    const check = { canonical_url: URL, recommendation: "ALLOW", charged: true };
    const jwks = getResponseSigningJwks();

    const thrown = signedJson(req, check);
    const thrownHdr = thrown.headers.get("Vet402-Signature");
    const thrownRes = await enrichPaidCheckResponse(thrown, req, {
      readHistory: async () => {
        throw new Error("history_down");
      },
    });
    assert.equal(thrownRes.status, 200);
    const thrownBody = await thrownRes.json();
    assert.equal(thrownBody.recommendation, "ALLOW");
    assert.equal(thrownBody.charged, true);
    assert.equal("history" in thrownBody, false);
    assert.equal(thrownRes.headers.get("Vet402-Signature"), thrownHdr);
    assert.equal(verifyResponseSignature(thrownHdr, signedPath(req), thrownBody, jwks), true);

    const slow = signedJson(req, check);
    const slowHdr = slow.headers.get("Vet402-Signature");
    const slowRes = await enrichPaidCheckResponse(slow, req, {
      historyReadTimeoutMs: 30,
      readHistory: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(SAMPLE_HISTORY), 200);
        }),
    });
    assert.equal(slowRes.status, 200);
    const slowBody = await slowRes.json();
    assert.equal(slowBody.recommendation, "ALLOW");
    assert.equal(slowBody.charged, true);
    assert.equal("history" in slowBody, false);
    assert.equal(slowRes.headers.get("Vet402-Signature"), slowHdr);
    assert.equal(verifyResponseSignature(slowHdr, signedPath(req), slowBody, jwks), true);
    assert.equal(PAID_CHECK_HISTORY_READ_TIMEOUT_MS, 1500);
  } finally {
    if (prev === undefined) delete process.env.VET402_RESPONSE_SIGNING_KEY;
    else process.env.VET402_RESPONSE_SIGNING_KEY = prev;
    resetResponseSigningCacheForTests();
  }
});

test("no signing key means the enriched paid 200 stays unsigned", async () => {
  const prev = process.env.VET402_RESPONSE_SIGNING_KEY;
  delete process.env.VET402_RESPONSE_SIGNING_KEY;
  resetResponseSigningCacheForTests();
  try {
    const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(URL)}`);
    const inner = NextResponse.json({ canonical_url: URL, recommendation: "ALLOW" }, { status: 200 });
    const res = await enrichPaidCheckResponse(inner, req, { readHistory: async () => SAMPLE_HISTORY });
    assert.equal(res.headers.get("Vet402-Signature"), null);
    const body = await res.json();
    assert.deepEqual(body.history, SAMPLE_HISTORY);
  } finally {
    if (prev === undefined) delete process.env.VET402_RESPONSE_SIGNING_KEY;
    else process.env.VET402_RESPONSE_SIGNING_KEY = prev;
    resetResponseSigningCacheForTests();
  }
});

test("dashboard keys screen shows the seller watch cap the create API returns, only when seller watches are on", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(here, "../src/app/dashboard/keys/keys-page-client.tsx"), "utf8");
  const api = readFileSync(join(here, "../src/app/api/dashboard/keys/route.ts"), "utf8");
  // 画面は API が返す数（プランの枠）を出し、数が無ければ何も出さない。定数の直書きをしない。
  assert.match(src, /This key can watch up to \{sellerWatchCap\} seller hosts\./);
  assert.match(src, /sellerWatchCap !== null &&/);
  assert.doesNotMatch(src, /FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT/);
  assert.match(src, /watchlistPostExample/);
  // API は売り手の見張りが有効なときだけ、そのプランの枠を返す。
  assert.match(api, /paidChangeNotifyEnabled\(\) \? sellerChangeAlertsLimitFor\(billingPlanIdFromAuth\(created\.plan\)\) : null/);
  assert.equal(FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT, 3);
  assert.match(CHECK_SELLER_WATCH_HINT.watchlistPostExample, /^curl /);
  assert.doesNotMatch(CHECK_SELLER_WATCH_HINT.watchlistPostExample, /;/);
});

test("enrich leaves a non-200 answer exactly as it was (no history, same body)", async () => {
  const req = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(URL)}`);
  const res = await enrichPaidCheckResponse(NextResponse.json({ error: "x" }, { status: 402 }), req, {
    readHistory: async () => SAMPLE_HISTORY,
  });
  assert.equal(res.status, 402);
  assert.deepEqual(await res.json(), { error: "x" });
});

test("the paid route passes its answer through enrich", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/app/api/v1/paid/check/route.ts"), "utf8");
  assert.match(src, /await enrichPaidCheckResponse\(settled, request\)/);
  assert.match(src, /recordPaidClientUsage\(request\.headers, PAID_CHECK_ROUTE, res,/);
});

test("keyless check watch carries signup URL and POST example", async () => {
  process.env.PAID_CHANGE_NOTIFY = "1";
  const deps = fakeDeps(false);
  const body = await (await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL)}`), deps)).json();
  assert.deepEqual(body.watch, CHECK_SELLER_WATCH_HINT);
  assert.match(body.watch.signupUrl, /\/signup$/);
  assert.match(body.watch.watchlistPostExample, /POST/);
  assert.match(body.watch.watchlistPostExample, /targetType/);
  assert.equal(body.watch.freeSellerHosts, 3);
  const mcp = await checkSeller(deps, { url: URL });
  assert.deepEqual(mcp.watch, CHECK_SELLER_WATCH_HINT);
});

test("dedupe merges only an adjacent echo of the same transition, never across a reverse change", async () => {
  const { dedupePaidCheckSellerHistoryChanges } = await import("@/lib/paid-check/seller-verdict-history");
  const ev = "https://vet402.com/observatory/e/x";
  const row = (sec: number, from: string, to: string, reason: string) => ({
    id: `id-${sec}`,
    at: new Date(Date.UTC(2026, 11, 10, 0, 0, sec)).toISOString(),
    from,
    to,
    reason,
    evidenceUrl: ev,
  });
  // 訂正 fail→pass（T0）、逆向き pass→fail（T20）、別の fail→pass（T40）: 3件とも残り、先頭は T40。
  const three = dedupePaidCheckSellerHistoryChanges([
    row(0, "fail", "pass", "reverify"),
    row(20, "pass", "fail", "verdict_changed"),
    row(40, "fail", "pass", "verdict_changed"),
  ]);
  assert.deepEqual(three.map((c) => `${c.at.slice(17, 19)} ${c.from}>${c.to}`), ["40 fail>pass", "20 pass>fail", "00 fail>pass"]);
  // 同じ遷移の verdict_changed と訂正が隣り合えば1行（訂正を残す）。
  const pair = dedupePaidCheckSellerHistoryChanges([row(0, "fail", "pass", "reverify"), row(5, "fail", "pass", "verdict_changed")]);
  assert.equal(pair.length, 1);
  assert.equal(pair[0]!.reason, "reverify");
});

