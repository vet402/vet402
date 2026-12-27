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

test("SplitUrl prints host and path on separate lines with a root-only path collapsed", async () => {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const cls = { url: "url" };
  const withPath = renderToStaticMarkup(React.createElement(SplitUrl, { url: "https://api.example.com/v1/data", s: cls }));
  assert.match(withPath, /<span>api\.example\.com<\/span>/);
  assert.match(withPath, /<span>\/v1\/data<\/span>/);
  assert.match(withPath, /title="api\.example\.com\/v1\/data"/);
  const rootOnly = renderToStaticMarkup(React.createElement(SplitUrl, { url: "https://api.example.com/", s: cls }));
  assert.equal((rootOnly.match(/<span/g) ?? []).length, 2, "the wrapper and the host, no path line");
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
  g.fetch = (() => Promise.reject(new Error("fetch should not run on idle mount"))) as typeof fetch;
});

test("HomeTryJob does not fetch on first paint", async () => {
  let fetches = 0;
  g.fetch = (() => {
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

// React reads these when it first renders on the client.
g.self = dom.window;

const css: Record<string, string> = new Proxy({}, { get: (_t, p) => String(p) });
const FIRST = {
  shown: {
    url: "https://api.example.com/v1/search",
    priceUsd: 0.002,
    check: {
      recommendation: "ALLOW",
      reasons: [
        { code: "l0_pass", text: "The payment terms could be read." },
        { code: "l1_delivered", text: "A long sentence from the API about the last delivered purchase." },
      ],
      record_url: "https://vet402.com/observatory/e/1",
    },
  },
  caption: "Search: web search, up to $0.05. Read 2026-12-27 04:55 UTC.",
};
const LATEST = { host: "latest.example", path: "/v1", amount: "0.01", asset: "USDC", caption: "Latest vet402 purchase, on Base, 2026-12-27 00:00 UTC", txUrl: null };

async function mount(node: import("react").ReactElement): Promise<{ box: HTMLElement; done: () => Promise<void> }> {
  const box = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  return { box, done: () => act(async () => root.unmount()) };
}

test("the opening card shows the live ALLOW with one short reason, and every API sentence sits inside the fold", async () => {
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: FIRST, latest: LATEST }));
  const fold = box.querySelector("details")!;
  assert.equal(fold.open, false);
  for (const r of FIRST.shown.check.reasons) assert.ok(fold.textContent!.includes(r.text), r.code);
  fold.remove();
  const face = box.textContent!;
  assert.match(face, /ALLOW/);
  assert.match(face, /Delivered when vet402 paid\./);
  assert.ok(face.includes(FIRST.caption));
  for (const r of FIRST.shown.check.reasons) assert.ok(!face.includes(r.text), `${r.code} is on the face`);
  await done();
});

test("without a search answer the opening card shows the latest purchase and never the word ALLOW as a verdict", async () => {
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST }));
  assert.equal(box.querySelector(".result")!.getAttribute("data-tone"), "DELIVERED");
  assert.equal(box.querySelector(".stamp b")!.textContent, "DELIVERED");
  assert.ok(box.textContent!.includes(LATEST.caption));
  await done();
});

test("an unknown seller and an answer without a verdict are told apart", async () => {
  const card = async (check: object) => {
    const m = await mount(React.createElement(HomeTryJob, { s: css, first: { shown: { url: "https://a.example/x", priceUsd: null, check }, caption: "c" }, latest: null }));
    const out = m.box.querySelector(".stamp b")!.textContent;
    await m.done();
    return out;
  };
  assert.equal(await card({ recommendation: null }), "No record");
  assert.equal(await card({ recommendation: "UNVERIFIED" }), "No verdict");
});

test("the comparison opens and closes with the button", async () => {
  const { HomeStages } = await import("@/components/site/home/HomeStages");
  const { box, done } = await mount(React.createElement(HomeStages, { s: css, labelledBy: "t" }));
  const button = box.querySelector("button")!;
  const table = box.querySelector('[role="table"]')!;
  const click = () => act(async () => void button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })));
  assert.equal(table.getAttribute("data-compare"), "off");
  await click();
  assert.equal(table.getAttribute("data-compare"), "on");
  assert.equal(button.getAttribute("aria-expanded"), "true");
  await click();
  assert.equal(table.getAttribute("data-compare"), "off");
  await done();
});

test("a BLOCK sample shows no host, no path and no title attribute", async () => {
  const { HomeSamples } = await import("@/components/site/home/HomeSamples");
  const src = readFileSync("src/components/site/home/HomeSamples.tsx", "utf8");
  assert.equal(typeof HomeSamples, "function");
  assert.doesNotMatch(src, /title=/);
});

test("the light on the card stays behind the text", () => {
  const sheet = readFileSync("src/app/home-lp.module.css", "utf8");
  for (const part of ["before", "after"]) {
    const at = sheet.indexOf(`.result::${part} {`);
    assert.match(sheet.slice(at, sheet.indexOf("}", at)), /z-index:\s*-1/);
  }
});

test("range notes keep the words registered in docs/claims.yaml", () => {
  assert.match(page, /payment tools do not pay on every chain\./);
  assert.match(readFileSync("src/components/site/home/HomeDeveloper.tsx", "utf8"), /Plain GET only/);
});

test("the footer always carries the fail-closed line with the status link, with or without an outage", async () => {
  const { HomeLivenessNote, HOME_FAIL_CLOSED_LINE } = await import("@/components/site/StatusBanner");
  assert.equal(HOME_FAIL_CLOSED_LINE, "If a check cannot be verified, do not pay. See status.");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const html = renderToStaticMarkup(React.createElement(HomeLivenessNote, {}));
  assert.match(html, /If a check cannot be verified, do not pay\./);
  assert.match(html, /href="\/status"[^>]*>See status<\/a>/);
  assert.match(page.slice(page.indexOf("<footer")), /<HomeLivenessNote/);
  const sheet = readFileSync("src/app/home-lp.module.css", "utf8");
  assert.doesNotMatch(sheet, /\.statusLink[^}]*display:\s*none/);
});

test("phone layout: three figures in one row, four tabs in one row, code scrolls sideways, the comparison button shows a plus", () => {
  const sheet = readFileSync("src/app/home-lp.module.css", "utf8");
  const phone = sheet.slice(sheet.indexOf("@media (max-width: 480px)"), sheet.indexOf("@media (prefers-reduced-motion"));
  assert.doesNotMatch(phone, /repeat\(2/);
  assert.match(sheet, /\.stats\s*\{[^}]*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(phone, /\.tab\s*\{[^}]*flex:\s*1 1 auto/);
  const code = sheet.slice(sheet.indexOf(".codeBody {"), sheet.indexOf("}", sheet.indexOf(".codeBody {")));
  assert.match(code, /white-space:\s*pre;/);
  assert.match(code, /overflow:\s*auto/);
  assert.doesNotMatch(code, /overflow-wrap|word-break/);
  assert.match(sheet, /\.compareBtn::after\s*\{[^}]*content:\s*"\+"/);
});

test("the home page leads to sign-in, sign-up, docs, terms, the commercial disclosure and contact", () => {
  for (const href of ["/signup", "/docs/api", "/legal/terms", "/legal/privacy", "/legal/notice#commercial-transactions", "/legal/notice#contact"]) {
    assert.ok(page.includes(`"${href}"`), href);
  }
  assert.match(readFileSync("src/lib/home/lp-copy.ts", "utf8"), /label: "Sign in", href: "\/dashboard\/login"/);
});

test("the page only sends a reader to a tool on the server that has it", async () => {
  const { LOCAL_MCP_JSON, GET_STARTED_TABS } = await import("@/lib/home/get-started-snippets");
  const { LP_STEPS, LP_FLOW } = await import("@/lib/home/lp-copy");
  const local = Object.keys((JSON.parse(LOCAL_MCP_JSON) as { mcpServers: object }).mcpServers);
  const hosted = Object.keys((JSON.parse(GET_STARTED_TABS.find((t) => t.id === "search")!.code) as { mcpServers: object }).mcpServers);
  assert.equal(new Set([...local, ...hosted]).size, 2, "both servers can sit in one file");
  for (const line of [...LP_STEPS, ...LP_FLOW.map((f) => f.text)]) {
    if (line.includes("check_after_payment")) assert.match(line, /hosted MCP/);
  }
});

test("the developer check keeps a typed user name and password out of the request, and a slow answer never replaces a newer one", async () => {
  const { HomeDeveloper } = await import("@/components/site/home/HomeDeveloper");
  const asked: string[] = [];
  const answers: Array<(r: Response) => void> = [];
  g.fetch = ((path: string) => {
    asked.push(path);
    return new Promise<Response>((resolve) => answers.push(resolve));
  }) as unknown as typeof fetch;
  const { box, done } = await mount(React.createElement(HomeDeveloper, { s: css } as never));
  const input = box.querySelector("input")!;
  const form = box.querySelector("form")!;
  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => void form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
  };
  await type("https://alice:hunter2@one.example/x");
  await type("https://two.example/y");
  assert.equal(asked.length, 2);
  assert.doesNotMatch(asked.join(" "), /alice|hunter2/);
  await act(async () => answers[1]!(Response.json({ answer: "second" })));
  await act(async () => answers[0]!(Response.json({ answer: "first" })));
  const out = box.querySelector("pre")!.textContent!;
  assert.match(out, /second/);
  assert.doesNotMatch(out, /first/);
  await done();
});

test("a BLOCK row never puts the seller's address in the box, the card or a title", async () => {
  const { HomeSamples } = await import("@/components/site/home/HomeSamples");
  const row = { recommendation: "BLOCK", subjectLabel: "https://pay.example/v1/secret", href: "/api/v1/resources/x/decision", topReason: "l1_never_delivered", delivered: 0, attempts: 3, counted: 3 };
  g.fetch = (async () => Response.json({ recommendation: "BLOCK", reason_codes: ["l1_never_delivered"], reasons: [] })) as unknown as typeof fetch;
  const card = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null }));
  dom.window.matchMedia = (() => ({ matches: true })) as never;
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  const list = await mount(React.createElement(HomeSamples, { rows: [row as never], s: css }));
  await act(async () => void list.box.querySelector("button")!.click());
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  for (const html of [card.box.innerHTML, list.box.innerHTML]) assert.doesNotMatch(html, /pay\.example\/|secret/);
  assert.equal(card.box.querySelector("input")!.value, "");
  assert.match(card.box.textContent!, /BLOCK/);
  await card.done();
  await list.done();
});

test("a link to the developer section opens it and aims at it again once it has its full height", async () => {
  const { HomeDeveloper } = await import("@/components/site/home/HomeDeveloper");
  let aimed = 0;
  dom.window.HTMLElement.prototype.scrollIntoView = () => void (aimed += 1);
  const { box, done } = await mount(React.createElement(HomeDeveloper, { s: css } as never));
  const fold = box.querySelector("details")!;
  assert.equal(fold.open, false);
  dom.window.location.hash = "#lp-developers";
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  assert.equal(fold.open, true);
  assert.equal(aimed, 1);
  dom.window.location.hash = "";
  await done();
});

test("a database outage takes the numbers off the home page, not the page itself", async () => {
  assert.match(page, /const stats = await readDecoration\(\(\) => getObservatoryStatsCached\(\), null\);/);
  assert.doesNotMatch(page, /readRecord\(|PublicRecordsFailedPage/);
  const { readDecoration } = await import("@/lib/public/records-read");
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://nobody@127.0.0.1:1/none";
  try {
    assert.equal(await readDecoration(() => Promise.reject(new Error("down")), null), null);
  } finally {
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  }
});

test("the versions on the home page are the versions of the packages", async () => {
  const { LP_PACKAGES } = await import("@/lib/home/lp-copy");
  const { LOCAL_MCP_JSON } = await import("@/lib/home/get-started-snippets");
  const version = (dir: string) => (JSON.parse(readFileSync(`packages/${dir}/package.json`, "utf8")) as { version: string }).version;
  assert.ok(LP_PACKAGES.includes(`@vet402/mcp-server ${version("mcp-server")}`));
  assert.ok(LP_PACKAGES.includes(`@vet402/sdk ${version("sdk")}`));
  assert.ok(LP_PACKAGES.includes(`CLI ${version("vet402")}`));
  assert.ok(LOCAL_MCP_JSON.includes(`@vet402/mcp-server@${version("mcp-server")}`));
});

test("the spend rules file shown on the page is one the server accepts", async () => {
  const { LP_CODE_NOTES } = await import("@/lib/home/lp-copy");
  const { parseSpendRulesFileJson } = await import("../packages/sdk/src/spend-rules-file");
  const json = /save (\{.*\}) as ~\/\.vet402\/spend-rules\.json/.exec(LP_CODE_NOTES[0])![1]!;
  assert.equal(parseSpendRulesFileJson(JSON.parse(json))?.maxPerDayUsd, 1);
});

test("the prompt an agent gets names the local server, asks before buying, and never asks for a key", async () => {
  const { AGENT_SETUP_PROMPT } = await import("@/lib/home/agent-prompt");
  const v = (JSON.parse(readFileSync("packages/mcp-server/package.json", "utf8")) as { version: string }).version;
  assert.ok(AGENT_SETUP_PROMPT.includes(`npx -y -p viem -p @vet402/mcp-server@${v} vet402-mcp`));
  assert.match(AGENT_SETUP_PROMPT, /Never ask me to paste a key in chat\./);
  assert.match(AGENT_SETUP_PROMPT, /buy only after I say yes/);
});

test("the workbench reads only public API paths, and never a kept copy", async () => {
  const seen: Array<[string, RequestInit | undefined]> = [];
  g.fetch = (async (path: string, init?: RequestInit) => {
    seen.push([path, init]);
    return Response.json({ recommendation: "ALLOW", reasons: [] });
  }) as unknown as typeof fetch;
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null }));
  const ask = (path: string) =>
    act(async () => {
      dom.window.dispatchEvent(new dom.window.CustomEvent("lp-workbench-ask", { detail: { path, subject: "https://a.example/x" } }));
      await new Promise((r) => setTimeout(r, 20));
    });
  await ask("https://evil.example/api/v1/check");
  assert.equal(seen.length, 0);
  assert.match(box.textContent!, /Could not load the public record/);
  await ask("/api/v1/check?url=https%3A%2F%2Fa.example%2Fx");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]![1]!.cache, "no-store");
  await done();
});
