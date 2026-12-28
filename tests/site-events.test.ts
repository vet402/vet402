// ============================================================
// site_events_daily — first-party page and funnel events (2026-11-09).
// ============================================================
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import {
  SITE_EVENTS,
  pathGroup,
  recordSiteEvent,
  sellerPlanHostViewHost,
  shouldCount,
  sourceLabel,
  homeResultStateSource,
  HOME_RESULT_STATES,
} from "@/lib/site-events";
import { waitlistFailureKind, waitlistSubmitSource } from "@/lib/site/event-sources";
import { UTM_SOURCES, utmSourceLabel } from "@/lib/site/utm-sources";

const ROOT = join(import.meta.dirname, "..");

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

test("pathGroup: static routes and normalization", () => {
  assert.equal(pathGroup("/docs/api"), "/docs/api");
  assert.equal(pathGroup("/docs/api/"), "/docs/api");
  assert.equal(pathGroup("/docs/api?utm=1"), "/docs/api");
  assert.equal(pathGroup("/memo"), "/memo");
  assert.equal(pathGroup("/dashboard/keys"), "/dashboard");
  // 2026-11-29: 料金頁は other に落とさない（何人見たかを数える）。
  assert.equal(pathGroup("/pricing"), "/pricing");
});

test("pathGroup: chain slug and blog", () => {
  const slug = GUIDE_CHAINS[0]?.slug ?? "base";
  assert.equal(pathGroup(`/x402/chains/${slug}`), `/x402/chains/${slug}`);
  assert.equal(pathGroup("/x402/chains/unknown-chain-slug"), "/x402/chains/[chain]");
  assert.equal(pathGroup("/blog/what-is-x402"), "/blog/what-is-x402");
  assert.equal(pathGroup("/blog/not-a-real-post"), "/blog/[other]");
});

test("pathGroup: dynamic patterns", () => {
  assert.equal(pathGroup("/observatory/e/abc-123"), "/observatory/e/[id]");
  assert.equal(pathGroup("/sellers/example.com"), "/sellers/[host]");
  assert.equal(pathGroup("/payee/0xabc"), "/payee/[address]");
  assert.equal(pathGroup("/mystery-page"), "other");
  assert.ok(pathGroup(`/${"a".repeat(80)}`).length <= 64);
});

test("homeResultStateSource", () => {
  for (const state of HOME_RESULT_STATES) {
    assert.equal(homeResultStateSource(state), state);
  }
  assert.equal(homeResultStateSource("RECORD"), "record");
  assert.equal(homeResultStateSource("evil"), null);
  assert.equal(homeResultStateSource("https://evil"), null);
});

test("home paste events are in SITE_EVENTS", () => {
  for (const name of [
    "home_paste_submit",
    "home_paste_invalid",
    "home_paste_error",
    "home_verdict",
    "home_cta",
    "home_result_state",
    "home_snippet_copy",
    "nav_check_click",
    "mcp_docs_first_prompt_copy",
  ]) {
    assert.ok(SITE_EVENTS.includes(name as (typeof SITE_EVENTS)[number]), name);
  }
});

test("homeResultStateSource accepts invalid and error", () => {
  assert.equal(homeResultStateSource("invalid"), "invalid");
  assert.equal(homeResultStateSource("error"), "error");
});

test("watch_sellers_interest is in SITE_EVENTS", () => {
  assert.ok(SITE_EVENTS.includes("watch_sellers_interest"));
});

test("sourceLabel", () => {
  assert.equal(sourceLabel(""), "direct");
  assert.equal(sourceLabel("internal"), "internal");
  assert.equal(sourceLabel("direct"), "direct");
  assert.equal(sourceLabel(undefined), "direct");
  assert.equal(sourceLabel("vet402.com"), "internal");
  assert.equal(sourceLabel("www.vet402.com"), "internal");
  assert.equal(sourceLabel("www.google.com"), "google");
  assert.equal(sourceLabel("gemini.google.com"), "gemini");
  assert.equal(sourceLabel("bing.com"), "bing");
  assert.equal(sourceLabel("duckduckgo.com"), "duckduckgo");
  assert.equal(sourceLabel("search.yahoo.com"), "yahoo");
  assert.equal(sourceLabel("chatgpt.com"), "chatgpt");
  assert.equal(sourceLabel("chat.openai.com"), "chatgpt");
  assert.equal(sourceLabel("perplexity.ai"), "perplexity");
  assert.equal(sourceLabel("claude.ai"), "claude");
  assert.equal(sourceLabel("copilot.microsoft.com"), "copilot");
  assert.equal(sourceLabel("grok.com"), "grok");
  assert.equal(sourceLabel("chat.mistral.ai"), "mistral");
  assert.equal(sourceLabel("you.com"), "you");
  assert.equal(sourceLabel("kagi.com"), "kagi");
  assert.equal(sourceLabel("t.co"), "x");
  assert.equal(sourceLabel("x.com"), "x");
  assert.equal(sourceLabel("github.com"), "github");
  assert.equal(sourceLabel("linkedin.com"), "linkedin");
  assert.equal(sourceLabel("lnkd.in"), "linkedin");
  assert.equal(sourceLabel("reddit.com"), "reddit");
  assert.equal(sourceLabel("news.ycombinator.com"), "hn");
  assert.equal(sourceLabel("dev.to"), "devto");
  assert.equal(sourceLabel("npmjs.com"), "npm");
  assert.equal(sourceLabel("example.com"), "other");
});

test("shouldCount: bot and origin", () => {
  const mk = (pairs: [string, string][]) => ({
    get: (k: string) => pairs.find(([h]) => h.toLowerCase() === k.toLowerCase())?.[1] ?? null,
  });
  assert.equal(shouldCount(mk([])), false);
  assert.equal(shouldCount(mk([["user-agent", ""]])), false);
  assert.equal(shouldCount(mk([["user-agent", "Googlebot/2.1"]])), false);
  assert.equal(shouldCount(mk([["user-agent", "Mozilla/5.0"], ["sec-fetch-site", "same-origin"]])), true);
  assert.equal(
    shouldCount(mk([["user-agent", "Mozilla/5.0"], ["origin", "https://vet402.com"]])),
    true,
  );
  assert.equal(
    shouldCount(mk([["user-agent", "Mozilla/5.0"], ["origin", "https://evil.example"]])),
    false,
  );
});

test("recordSiteEvent: unknown event is a no-op", () => {
  let ran = false;
  setAfterResponseSchedulerForTest((fn) => {
    ran = true;
    fn();
  });
  recordSiteEvent({ event: "not_in_allowlist", path: "/", source: "direct" });
  assert.equal(ran, false);
});

function walkSrc(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) out.push(...walkSrc(rel));
    else if (rel.endsWith(".ts") || rel.endsWith(".tsx")) out.push(rel);
  }
  return out;
}

test("allowlist: every track/event name in src is in SITE_EVENTS", () => {
  const names = new Set<string>();
  const reTrack = /track\(\s*["']([^"']+)["']/g;
  const reEvent = /event\s*=\s*["']([^"']+)["']/g;
  const reEventColon = /event:\s*["']([^"']+)["']/g;
  for (const rel of walkSrc("src")) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    for (const re of [reTrack, reEvent, reEventColon]) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) names.add(m[1]);
    }
  }
  const allow = new Set<string>(SITE_EVENTS);
  const missing = [...names].filter((n) => !allow.has(n)).sort();
  assert.deepEqual(missing, [], `events missing from SITE_EVENTS: ${missing.join(", ")}`);
});

test("src has no Plausible product wiring", () => {
  const bad: string[] = [];
  const productRe = /plausible\.io|window\.plausible|PLAUSIBLE_|Plausible Analytics/i;
  for (const rel of walkSrc("src")) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    if (productRe.test(src)) bad.push(rel);
  }
  assert.deepEqual(bad, []);
});

test("privacy page: site_events_daily and no Plausible", () => {
  const privacy = readFileSync(join(ROOT, "src/app/legal/privacy/page.tsx"), "utf8");
  assert.match(privacy, /site_events_daily/);
  assert.doesNotMatch(privacy, /Plausible/);
  assert.doesNotMatch(privacy, /plausible/);
});

// 2026-12-08: seller funnel instruments.
test("pathGroup: /sellers/plan, /sellers/fix-first and /watch are not folded into /sellers/[host]", () => {
  assert.equal(pathGroup("/sellers/plan"), "/sellers/plan");
  assert.equal(pathGroup("/sellers/plan?host=api.example.com&utm_source=l1-ua"), "/sellers/plan");
  assert.equal(pathGroup("/sellers/plan/"), "/sellers/plan");
  assert.equal(pathGroup("/sellers/fix-first"), "/sellers/fix-first");
  assert.equal(pathGroup("/watch"), "/watch");
  assert.equal(pathGroup("/watch?url=https://api.example.com/x"), "/watch");
  assert.equal(pathGroup("/sellers/api.example.com"), "/sellers/[host]");
  assert.equal(pathGroup("/sellers/planet.example.com"), "/sellers/[host]");
});

test("r3 low: seller plan funnel upsert stays inside listed check try", () => {
  const src = readFileSync(join(ROOT, "src/lib/site-events.ts"), "utf8");
  const fn = src.slice(src.indexOf("async function upsertSellerPlanFunnelStep"), src.indexOf("async function upsertSellerPageView"));
  assert.match(fn, /await upsertSiteEvent\(event, "\/sellers\/plan", host, now\);/);
  const listedBlock = fn.slice(fn.indexOf("const listed = await readSellerHostListed"));
  assert.match(listedBlock, /await upsertSiteEvent\(event, "\/sellers\/plan", host, now\);[\s\S]*} catch/);
});

test("seller funnel events are in SITE_EVENTS", () => {
  for (const name of [
    "seller_plan_click",
    "waitlist_submit_ok",
    "waitlist_submit_failed",
    "seller_plan_host_view",
    "seller_plan_proof_issued",
    "seller_plan_proof_confirmed",
    "seller_plan_paid",
  ]) {
    assert.ok(SITE_EVENTS.includes(name as (typeof SITE_EVENTS)[number]), name);
  }
});

test("sellerPlanHostViewHost: /sellers/plan の ?host= だけ、parseSellerHostParam と同じ規則", () => {
  assert.equal(sellerPlanHostViewHost("/sellers/plan", "Shop.Example:443"), "shop.example");
  assert.equal(sellerPlanHostViewHost("/sellers/plan", "%20shop.example%20"), "shop.example");
  assert.equal(sellerPlanHostViewHost("/sellers/plan", "shop.example"), "shop.example");
  assert.equal(sellerPlanHostViewHost("/sellers/plan", "<script>"), null);
  assert.equal(sellerPlanHostViewHost("/sellers/plan", ""), null);
  assert.equal(sellerPlanHostViewHost("/sellers/api.example.com", "shop.example"), null);
  assert.equal(sellerPlanHostViewHost("/watch", "shop.example"), null);
});

test("privacy page: seller_plan_host_view on /sellers/plan ?host=", () => {
  const privacy = readFileSync(join(ROOT, "src/app/legal/privacy/page.tsx"), "utf8");
  assert.match(privacy, /seller_plan_host_view/);
  assert.match(privacy, /does not store a visitor identifier with that count/);
});

test("waitlistSubmitSource keeps only a form kind and failure class", () => {
  assert.equal(waitlistSubmitSource("waitlist_submit_ok", "seller_retest"), "seller_retest");
  assert.equal(waitlistSubmitSource("waitlist_submit_ok", "SELLER_PLAN"), "seller_plan");
  assert.equal(waitlistSubmitSource("waitlist_submit_failed", "seller_watch.invalid"), "seller_watch.invalid");
  assert.equal(waitlistSubmitSource("waitlist_submit_failed", "seller_plan.network"), "seller_plan.network");
  // PII or free text never becomes a source.
  assert.equal(waitlistSubmitSource("waitlist_submit_ok", "someone@example.com"), null);
  assert.equal(waitlistSubmitSource("waitlist_submit_ok", "api.example.com"), null);
  assert.equal(waitlistSubmitSource("waitlist_submit_failed", "seller_plan.someone@example.com"), null);
  assert.equal(waitlistSubmitSource("waitlist_submit_failed", "seller_plan"), null);
  assert.equal(waitlistSubmitSource("waitlist_submit_ok", "seller_plan.invalid"), null);
  assert.equal(waitlistSubmitSource("page_view", "seller_plan"), null);
  assert.equal(waitlistFailureKind(400), "invalid");
  assert.equal(waitlistFailureKind(429), "rate_limited");
  assert.equal(waitlistFailureKind(503), "unavailable");
  assert.equal(waitlistFailureKind(404), "other");
  assert.equal(waitlistFailureKind(null), "network");
});

test("site-events route stores the waitlist source, drops a bad one, and never stores the email", async () => {
  const { POST } = await import("../src/app/api/v1/site-events/route");
  const writes: string[] = [];
  const params = (q: unknown): string =>
    ((q as { queryChunks?: unknown[] }).queryChunks ?? [])
      .filter((c) => typeof c === "string" || typeof c === "number")
      .join("|");
  __setDbForTests({
    // the route's rate limit (insert … returning) sees no row and allows the call
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
    execute: async (q: unknown) => {
      writes.push(params(q));
      return { rows: [] };
    },
  } as never);
  setAfterResponseSchedulerForTest((fn) => {
    void fn();
  });
  const send = (body: Record<string, string>) =>
    POST(
      new Request("http://localhost/api/v1/site-events", {
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0", "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.7" },
        body: JSON.stringify(body),
      }) as never,
    );
  await send({ e: "waitlist_submit_failed", p: "/sellers/plan", r: "seller_retest.invalid" });
  await send({ e: "waitlist_submit_ok", p: "/watch", r: "someone@example.com" });
  await send({ e: "seller_plan_click", p: "/pricing", r: "pricing" });
  await send({ e: "seller_plan_click", p: "/sellers/api.example.com", r: "seller_page_plan" });
  await send({ e: "seller_plan_click", p: "/sellers/api.example.com", r: "not_a_placement" });
  await new Promise((r) => setTimeout(r, 10));
  const all = writes.join("\n");
  assert.match(all, /seller_retest\.invalid/);
  assert.match(all, /\/sellers\/plan/);
  assert.match(all, /seller_plan_click/);
  assert.match(all, /pricing/);
  assert.match(all, /seller_page_plan/);
  assert.match(all, /\/sellers\/\[host\]/);
  assert.doesNotMatch(all, /not_a_placement/);
  assert.doesNotMatch(all, /someone@example\.com/);
  assert.doesNotMatch(all, /198\.51\.100\.7/);
  assert.doesNotMatch(all, /api\.example\.com/);
  assert.equal(writes.length, 3);
});

test("utmSourceLabel: a listed name, or null", () => {
  for (const name of UTM_SOURCES) assert.equal(utmSourceLabel(name), name);
  assert.equal(utmSourceLabel(" GitHub "), "github");
  for (const raw of ["", "direct", "someone@example.com", "x.com", "newsletter-42", "x".repeat(400), null, undefined, 1, {}]) {
    assert.equal(utmSourceLabel(raw), null);
  }
});

test("track sends u for a listed utm_source and leaves every other value in the browser", async () => {
  const { track } = await import("../src/lib/analytics");
  const sent: string[] = [];
  const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      sendBeacon: (_url: string, blob: Blob) => {
        void blob.text().then((t) => sent.push(t));
        return true;
      },
    },
  });
  try {
    track("lp_view", { source: "GitHub" });
    track("lp_view", { source: "someone@example.com" });
    track("lp_view", { source: "direct" });
    track("lp_view");
    await new Promise((r) => setTimeout(r, 10));
  } finally {
    if (saved) Object.defineProperty(globalThis, "navigator", saved);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
  const plain = JSON.stringify({ e: "lp_view", p: "/", r: "internal" });
  assert.deepEqual(sent, [JSON.stringify({ e: "lp_view", p: "/", r: "internal", u: "github" }), plain, plain, plain]);
});

test("site-events route stores a listed utm_source for the home page view and no other value", async () => {
  const { POST } = await import("../src/app/api/v1/site-events/route");
  const writes: string[][] = [];
  __setDbForTests({
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
    execute: async (q: unknown) => {
      writes.push(((q as { queryChunks?: unknown[] }).queryChunks ?? []).filter((c): c is string => typeof c === "string"));
      return { rows: [] };
    },
  } as never);
  setAfterResponseSchedulerForTest((fn) => {
    void fn();
  });
  const sourceOf = async (body: Record<string, unknown>) => {
    writes.length = 0;
    const res = await POST(
      new Request("http://localhost/api/v1/site-events", {
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0", "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.8" },
        body: JSON.stringify(body),
      }) as never,
    );
    assert.equal(res.status, 204);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(writes.length, 1);
    assert.ok(!JSON.stringify(writes).includes("someone@example.com"));
    return writes[0]![3];
  };
  assert.equal(await sourceOf({ e: "lp_view", p: "/", r: "internal", u: "discord" }), "discord");
  assert.equal(await sourceOf({ e: "lp_view", p: "/", r: "internal", u: "someone@example.com" }), "internal");
  assert.equal(await sourceOf({ e: "lp_view", p: "/", r: "internal" }), "internal");
  assert.equal(await sourceOf({ e: "page_view", p: "/", r: "www.google.com", u: "x" }), "google");
});

test("privacy page: names each utm_source label that can be stored", () => {
  const privacy = readFileSync(join(ROOT, "src/app/legal/privacy/page.tsx"), "utf8").replace(/\s+/g, " ");
  const m = privacy.match(/has a <code>utm_source<\/code> tag[\s\S]*?is not sent or stored with this count/);
  assert.ok(m, "utm_source sentence");
  for (const name of UTM_SOURCES) assert.ok(m[0].includes(`<code>${name}</code>`), name);
});

test("the home page sends the utm_source tag with its lp_view", () => {
  const home = readFileSync("src/app/page.tsx", "utf8");
  assert.match(home, /<TrackView event="lp_view" withUtmSource \/>/);
  const trackView = readFileSync("src/components/site/TrackView.tsx", "utf8");
  assert.match(trackView, /if \(withUtmSource\) \{\s*extra\.source =\s*new URLSearchParams\(window\.location\.search\)\.get\("utm_source"\)/);
});
