// 2026-12-27 owner-approved home mock: behavior tests for first-answer, copy layout, and try-job idle reads.
import "./helpers/css-module-stub";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import {
  HOME_FIRST_ANSWER_MAX_AGE_MS,
  homeFirstAnswerIsFresh,
  readHomeFirstAnswer,
  type HomeFirstAnswer,
  type HomeFirstAnswerDeps,
} from "@/lib/observatory/home-first-answer";
import { shortReason } from "@/lib/home/short-reason";
import { SplitUrl } from "@/components/site/home/SplitUrl";
import { LP_BOUNDARIES } from "@/lib/home/lp-copy";

const page = readFileSync("src/app/page.tsx", "utf8");
const tryJobSrc = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");

test("readHomeFirstAnswer picks the first ALLOW in order, skips bad URLs, and passes method to check", async () => {
  const checked: Array<{ url: string; method?: string }> = [];
  const deps: HomeFirstAnswerDeps = {
    find: async () => [
      { url: "http://insecure.example/", price_usd: 1 },
      { url: "https://user:pass@host.example/", price_usd: 1 },
      { url: "https://warn.example/", price_usd: 1, call_with: { method: "GET" } },
      { url: "https://allow.example/path", price_usd: 0.02, call_with: { method: "POST" } },
      { url: "https://later-allow.example/", price_usd: 1 },
    ],
    check: async (input) => {
      checked.push(input);
      if (input.url.includes("warn.")) {
        return { recommendation: "WARN", as_of: "2026-12-27T00:00:00.000Z", reasons: [] };
      }
      if (input.url.includes("allow.")) {
        return {
          recommendation: "ALLOW",
          as_of: "2026-12-27T00:00:00.000Z",
          reasons: [{ code: "l1_delivered", text: "Delivered when vet402 paid." }],
          record_url: "https://vet402.com/sellers/allow.example",
        };
      }
      return { recommendation: "BLOCK", as_of: "2026-12-27T00:00:00.000Z", reasons: [] };
    },
  };
  const out = await readHomeFirstAnswer(deps);
  assert.ok(out);
  assert.equal(out.url, "https://allow.example/path");
  assert.equal(checked.length, 2);
  assert.equal(checked[0]!.url, "https://warn.example/");
  assert.equal(checked[1]!.method, "POST");
});

test("readHomeFirstAnswer returns null when only WARN and BLOCK appear within three rows", async () => {
  const deps: HomeFirstAnswerDeps = {
    find: async () => [
      { url: "https://a.example/", price_usd: 1 },
      { url: "https://b.example/", price_usd: 1 },
    ],
    check: async () => ({ recommendation: "BLOCK", as_of: "2026-12-27T00:00:00.000Z", reasons: [] }),
  };
  assert.equal(await readHomeFirstAnswer(deps), null);
});

test("readHomeFirstAnswer does not read past the third seller", async () => {
  let checks = 0;
  const deps: HomeFirstAnswerDeps = {
    find: async () => [
      { url: "https://1.example/", price_usd: 1 },
      { url: "https://2.example/", price_usd: 1 },
      { url: "https://3.example/", price_usd: 1 },
      { url: "https://4.example/", price_usd: 1 },
    ],
    check: async () => {
      checks += 1;
      return { recommendation: "BLOCK", as_of: "2026-12-27T00:00:00.000Z", reasons: [] };
    },
  };
  await readHomeFirstAnswer(deps);
  assert.equal(checks, 3);
});

test("homeFirstAnswerIsFresh accepts exactly six hours and rejects stale or bad timestamps", () => {
  const readAt = "2026-12-27T12:00:00.000Z";
  const answer = (t: string): HomeFirstAnswer => ({
    url: "https://a.example/",
    priceUsd: 1,
    readAt: t,
    check: { recommendation: "ALLOW", reasons: [], record_url: null },
  });
  const t0 = Date.parse(readAt);
  assert.equal(homeFirstAnswerIsFresh(answer(readAt), t0 + HOME_FIRST_ANSWER_MAX_AGE_MS), true);
  assert.equal(homeFirstAnswerIsFresh(answer(readAt), t0 + HOME_FIRST_ANSWER_MAX_AGE_MS + 1), false);
  assert.equal(homeFirstAnswerIsFresh(answer("not-a-date"), t0), false);
});

test("shortReason follows ALLOW, limits, and prototype-safe defaults", () => {
  assert.equal(shortReason("ALLOW", [{ code: "l1_delivered" }]), "Delivered when vet402 paid.");
  assert.equal(shortReason("ALLOW", [{ code: "l0_pass" }]), "Passed vet402's checks.");
  assert.equal(shortReason("BLOCK", [{ code: "max_recommendation", max_recommendation: "BLOCK" }]), "vet402's checks say stop.");
  assert.equal(shortReason("WARN", [{ code: "toString", max_recommendation: "WARN" }]), "Read the reasons before paying.");
  const long = shortReason("BLOCK", [{ code: "l0_fail" }]);
  assert.ok(long.length <= 60);
  assert.equal(shortReason("ALLOW", undefined), "Passed vet402's checks.");
});

test("open card face uses shortReason while API reason sentences stay in details", () => {
  assert.match(tryJobSrc, /shortReason\(tone, shown\.check\.reasons\)/);
  assert.match(tryJobSrc, /shown\.check\.reasons\.map\(\(x\) =>/);
  assert.doesNotMatch(tryJobSrc, /reasons\.map\(\(x\) =>[\s\S]*className=\{s\.reason\}/);
});

test("SplitUrl prints host and path on separate lines with a root-only path collapsed", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const cls = { url: "url" };
  const withPath = renderToStaticMarkup(React.createElement(SplitUrl, { url: "https://api.example.com/v1/data", s: cls }));
  assert.match(withPath, /<span>api\.example\.com<\/span>/);
  assert.match(withPath, /<span>\/v1\/data<\/span>/);
  assert.match(withPath, /title="api\.example\.com\/v1\/data"/);
  const rootOnly = renderToStaticMarkup(React.createElement(SplitUrl, { url: "https://api.example.com/", s: cls }));
  assert.equal((rootOnly.match(/<span/g) ?? []).length, 1);
});

test("HomeStages toggles data-compare and renders six table rows", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { HomeStages } = await import("@/components/site/home/HomeStages");
  const s = { table: "t", tableHead: "th", compareBtn: "c" };
  const html = renderToStaticMarkup(React.createElement(HomeStages, { s, labelledBy: "lp-get-started-title" }));
  assert.match(html, /data-compare="off"/);
  assert.match(html, /role="table"/);
  assert.equal((html.match(/role="row"/g) ?? []).length, 7);
});

test("section 2 scope note is LP_SCOPE only; refund and custody copy stay in LP_BOUNDARIES or Protect", () => {
  const getStarted = page.slice(page.indexOf('id="lp-get-started"'), page.indexOf('id="lp-evidence"'));
  assert.match(getStarted, /\{LP_SCOPE\}/);
  assert.equal((getStarted.match(/LP_SCOPE/g) ?? []).length, 1);
  assert.doesNotMatch(getStarted, /HOME_PROTECT_BODY|HOME_PROTECT_LIMITS/);
  assert.match(page, /LP_BOUNDARIES\.map/);
  assert.match(page, /<summary>vet402 Protect<\/summary>/);
  const inlinedHold = page.match(/smart contract hold USDC/g) ?? [];
  assert.ok(inlinedHold.length <= 1);
  assert.ok(LP_BOUNDARIES.some((b) => b.text.includes("smart contract hold USDC")));
});

test("pricing copy names card checkout once and never claims Scale takes USDC", () => {
  const payLine = "Pay for Pro or Scale by card. Pro also takes USDC, for 30 days without auto-renewal.";
  assert.equal((page.match(new RegExp(payLine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length, 1);
  const pricing = page.slice(page.indexOf('id="home-pricing"'));
  assert.doesNotMatch(pricing, /Scale also takes USDC|Scale takes USDC/i);
});

test("home does not invent an ALLOW when first answer is missing or stale", () => {
  assert.match(page, /readDecoration\(\(\) => getHomeFirstAnswerCached\(\), null\)/);
  assert.match(page, /const first = firstAnswer\s*\?/);
  assert.doesNotMatch(page, /firstAnswer \?\? \{ url:/);
  assert.match(readFileSync("src/lib/observatory/home-first-answer.ts", "utf8"), /catch \(error\)[\s\S]*return null/);
});

test("hero stats appear only on the first screen and in the flow list, not as mid-page number cards", () => {
  const evidence = page.slice(page.indexOf('id="lp-evidence"'));
  assert.doesNotMatch(evidence, /className=\{s\.stats\}/);
  assert.match(page, /className=\{s\.stats\}/);
  assert.match(page, /flow\.map/);
  assert.match(page, /numbers\.paid/);
  assert.match(page, /numbers\.apis/);
});

const dom = new JSDOM("<!doctype html><html><head></head><body><div id=root></div></body></html>", {
  url: "https://vet402.com/",
  pretendToBeVisual: true,
});
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
g.HTMLElement = dom.window.HTMLElement;
g.Node = dom.window.Node;
g.Event = dom.window.Event;
g.CustomEvent = dom.window.CustomEvent;
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof import("react");
let act: typeof import("react").act;
let createRoot: typeof import("react-dom/client").createRoot;
let HomeTryJob: typeof import("@/components/site/home/HomeTryJob").HomeTryJob;

before(async () => {
  React = await import("react");
  act = React.act;
  ({ createRoot } = await import("react-dom/client"));
  ({ HomeTryJob } = await import("@/components/site/home/HomeTryJob"));
});

beforeEach(() => {
  dom.window.fetch = (() => Promise.reject(new Error("fetch should not run on idle mount"))) as typeof fetch;
});

test("HomeTryJob does not fetch on first paint", async () => {
  let fetches = 0;
  dom.window.fetch = (() => {
    fetches += 1;
    return Promise.resolve(new Response("{}"));
  }) as typeof fetch;
  const s: Record<string, string> = new Proxy(
    {},
    { get: (_t, p) => String(p) },
  );
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(HomeTryJob, {
        s,
        latest: {
          host: "api.example.com",
          path: "/v1",
          amount: "0.01",
          asset: "USDC",
          caption: "Latest vet402 purchase, on base, 2026-12-27 00:00 UTC",
          txUrl: null,
        },
      }),
    );
  });
  assert.equal(fetches, 0);
  root.unmount();
});