// 2026-12-27 owner-approved home mock: behavior tests for first-answer, copy layout, and try-job idle reads.
import "./helpers/css-module-stub";
import { searchText, typedNeed, urlOf } from "@/lib/home/typed-url";
import { isPlainListingUrl } from "@/lib/ids/volatile-query";
import { buyPrompt } from "@/lib/home/buy-prompt";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
import { LP_BOUNDARIES, LP_SCOPE } from "@/lib/home/lp-copy";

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

test("homeFirstAnswerIsFresh accepts exactly one hour and rejects stale or bad timestamps", () => {
  assert.equal(HOME_FIRST_ANSWER_MAX_AGE_MS, 60 * 60 * 1000);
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
  assert.doesNotMatch(shortReason("ALLOW", [{ code: "l0_pass" }]), /delivered/i);
  assert.equal(shortReason("ALLOW", undefined), "Passed vet402's checks.");
  assert.equal(shortReason("BLOCK", [{ code: "max_recommendation", max_recommendation: "BLOCK" }]), "vet402's checks say stop.");
  assert.equal(shortReason("WARN", [{ code: "toString" }]), "Read the reasons before paying.");
  assert.equal(shortReason("ALLOW", [{ code: "toString" }]), "Passed vet402's checks.");
  assert.equal(shortReason("BLOCK", [{ code: "constructor" }]), shortReason("BLOCK", [{ code: "not_a_real_code_zz" }]));
  for (const verdict of ["ALLOW", "WARN", "BLOCK"] as const) {
    const text = shortReason(verdict, [{ code: "toString" }]);
    assert.equal(typeof text, "string");
    assert.ok(text.length <= 60, text);
    assert.doesNotMatch(text, /function|native code/i);
  }
  assert.ok(shortReason("BLOCK", [{ code: "l0_fail" }]).length <= 60);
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

test("section 2 scope note is the approved LP_SCOPE line, and boundary copy stays outside it", () => {
  assert.equal(LP_SCOPE, "x402 APIs only. find_and_pay: Base USDC, plain GET. POST APIs: safe_pay.");
  const getStarted = page.slice(page.indexOf('id="lp-get-started"'), page.indexOf('id="lp-evidence"'));
  assert.equal((getStarted.match(/\{LP_SCOPE\}/g) ?? []).length, 1);
  assert.doesNotMatch(getStarted, /HOME_PROTECT_BODY|HOME_PROTECT_LIMITS/);
  for (const b of LP_BOUNDARIES) {
    assert.equal(getStarted.includes(b.text), false, b.text);
  }
  assert.equal(getStarted.includes("smart contract hold USDC"), false);
  assert.doesNotMatch(getStarted, /refund/i);
  assert.match(page, /LP_BOUNDARIES\.map/);
  assert.match(page, /<summary>vet402 Protect<\/summary>/);
  assert.ok(LP_BOUNDARIES.some((b) => b.text.includes("smart contract hold USDC")));
});

test("pricing copy names card checkout once, below the three cards, and never claims Scale takes USDC", () => {
  const payLine = "Pay for Pro or Scale by card. Pro also takes USDC, for 30 days without auto-renewal.";
  assert.equal(page.split(payLine).length - 1, 1);
  assert.doesNotMatch(page, /Scale (also )?takes USDC/i);
  const pricingStart = page.indexOf('id="home-pricing"');
  const pricingEnd = page.indexOf("</section>", pricingStart);
  assert.ok(pricingStart > 0 && pricingEnd > pricingStart);
  const pricing = page.slice(pricingStart, pricingEnd);
  const lineAt = pricing.indexOf(payLine);
  assert.ok(lineAt > 0);
  const mapAt = pricing.lastIndexOf(".map(", lineAt);
  assert.ok(mapAt > 0, "the three cards are rendered by a map before the pay line");
  assert.match(pricing.slice(mapAt, lineAt), /\)\)\}/);
});

test("home does not invent an ALLOW when first answer is missing or stale", () => {
  const lib = readFileSync("src/lib/observatory/home-first-answer.ts", "utf8");
  assert.match(page, /readDecoration\(\(\) => getHomeFirstAnswerCached\(\), null\)/);
  assert.doesNotMatch(page, /firstAnswer \?\? \{ url:/);
  assert.match(readFileSync("src/lib/observatory/public-read-revalidate.ts", "utf8"), /export const HOME_FIRST_ANSWER_MAX_AGE_MS = 60 \* 60 \* 1000/);
  // The sample rows print verdicts too, so they leave the page at the same age.
  assert.match(readFileSync("src/lib/observatory/home-verdict-samples.ts", "utf8"), /Date\.parse\(samples\.readAt\) <= HOME_FIRST_ANSWER_MAX_AGE_MS \? samples : null/);
  const wired =
    /homeFirstAnswerIsFresh\(/.test(page) ||
    /function getHomeFirstAnswerCached[\s\S]*homeFirstAnswerIsFresh\(/.test(lib);
  assert.equal(wired, true);
  const catches = [...lib.matchAll(/catch \([^)]*\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]);
  assert.ok(catches.some((body) => /return null;/.test(body)));
  for (const body of catches) {
    assert.doesNotMatch(body, /recommendation:\s*"ALLOW"/);
    assert.doesNotMatch(body, /return \{[^}]*url:/);
  }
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
          caption: "Latest delivered vet402 purchase, on base, 2026-12-27 00:00 UTC",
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
    method: "GET",
    maxUsd: "0.05",
    check: {
      recommendation: "ALLOW",
      reasons: [
        { code: "l0_pass", text: "The payment terms could be read." },
        { code: "l1_delivered", text: "A long sentence from the API about the last delivered purchase." },
      ],
      record_url: "https://vet402.com/observatory/e/1",
    },
  },
  job: "web search",
  caption: "Search: web search, up to $0.05. Read 2026-12-27 04:55 UTC.",
};
const LATEST = { host: "latest.example", path: "/v1", amount: "0.01", asset: "USDC", caption: "Latest delivered vet402 purchase, on Base, 2026-12-27 00:00 UTC", txUrl: null };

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
    g.fetch = ((input: RequestInfo) => {
      const u = String(input);
      if (u.includes("/api/v1/check?")) {
        return Promise.resolve(new Response(JSON.stringify(check), { status: 200 }));
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as typeof fetch;
    const m = await mount(React.createElement(HomeTryJob, { s: css, latest: null }));
    const inputEl = m.box.querySelector("#lp-paste-url") as HTMLInputElement;
    const form = m.box.querySelector('form[role="search"]') as HTMLFormElement;
    const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setVal.call(inputEl, "https://a.example/x");
      inputEl.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      form.requestSubmit();
      await new Promise((r) => setTimeout(r, 150));
    });
    const stamp = m.box.querySelector(".stamp")!;
    const out = {
      text: stamp.querySelector("b")!.textContent,
      tone: `${stamp.className} ${m.box.querySelector(".result")?.className ?? ""} ${m.box.querySelector(".result")?.getAttribute("data-tone") ?? ""}`,
      body: m.box.textContent ?? "",
    };
    await m.done();
    return out;
  };
  const none = await card({ recommendation: null });
  assert.equal(none.text, "No record");
  assert.match(none.body, /vet402 has no record of this URL\./);
  assert.match(none.tone, /tNone/);
  assert.doesNotMatch(none.tone, /tAllow|ALLOW/);
  const other = await card({ recommendation: "UNVERIFIED" });
  assert.equal(other.text, "No verdict");
  assert.match(other.tone, /tNone/);
  assert.doesNotMatch(other.tone, /tAllow|ALLOW/);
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
  const src = readFileSync("src/components/site/home/HomeSamples.tsx", "utf8");
  const at = src.search(/recommendation === "BLOCK"/);
  assert.ok(at > 0);
  const branch = src.slice(at, at + 500);
  assert.match(branch, /Seller \$\{row\.subjectLabel\.slice\(0,\s*10\)\}…/);
  assert.doesNotMatch(branch, /title=|row\.(url|host|hostname)|https?:/);
  const { HomeSamples } = await import("@/components/site/home/HomeSamples");
  const host = "blocked-host.example";
  const row = {
    recommendation: "BLOCK" as const,
    subjectLabel: host,
    href: "/api/v1/resources/blocked/decision",
    topReason: "l0_fail",
    attempts: 1,
    counted: 1,
    delivered: 0,
    daysSinceLastPurchase: null,
    windowDays: 30,
  };
  const html = (await import("react-dom/server")).renderToStaticMarkup(
    (await import("react")).createElement(HomeSamples, { rows: [row], s: css }),
  );
  assert.match(html, /Seller blocked-ho…/);
  assert.equal(html.includes(host), false);
  assert.equal(html.includes("secret-path"), false);
  assert.equal(/title="/i.test(html), false);
});

test("the light on the card stays behind the text", () => {
  const sheet = readFileSync("src/app/home-lp.module.css", "utf8");
  for (const part of ["before", "after"]) {
    const at = sheet.indexOf(`.result::${part} {`);
    assert.match(sheet.slice(at, sheet.indexOf("}", at)), /z-index:\s*-1/);
  }
});

test("range notes keep the words registered in docs/claims.yaml", () => {
  assert.match(page, /Payment tools do not pay on every chain\./);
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

test("phone layout: three figures in one row, four tabs in one row, code scrolls sideways, the comparison button shows a plus", async () => {
  const sheet = readFileSync("src/app/home-lp.module.css", "utf8");
  const { balancedBody } = await import("./helpers/assert-home-try-input-sizing");
  assert.match(sheet, /\.stats\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  for (const header of ["@media (max-width: 768px)", "@media (max-width: 480px)"]) {
    const body = balancedBody(sheet, header);
    const statsRules = [...body.matchAll(/\.stats\s*\{[^}]*\}/g)].map((m) => m[0]);
    for (const rule of statsRules) {
      if (/grid-template-columns/.test(rule)) {
        assert.match(rule, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/, header);
      }
    }
    assert.doesNotMatch(body, /\.stats\s*\{[^}]*repeat\(2/, header);
    assert.doesNotMatch(body, /\.stats\s*\{[^}]*grid-template-columns:\s*1fr\b/, header);
  }
  const phone = balancedBody(sheet, "@media (max-width: 480px)");
  assert.match(phone, /\.tab\s*\{[^}]*flex:\s*1 1 auto/);
  const tabRules = [...sheet.matchAll(/([^{}]*tab[^{}]*)\{([^}]*)\}/gi)];
  const wrapping = tabRules.filter((m) => /flex-wrap:\s*wrap/.test(m[2]));
  assert.deepEqual(wrapping.map((m) => m[1].trim()), []);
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
  const { mcpToolList } = await import("@/lib/mcp/tool-list");
  const before = process.env.GATEWAY_PAY_PLAN_ENABLED;
  process.env.GATEWAY_PAY_PLAN_ENABLED = "true";
  try {
    assert.ok(LP_PACKAGES.includes(`${mcpToolList().length} tools`));
    const names = mcpToolList().map((t) => t.name).join(", ");
    for (const file of ["public/llms.txt", "public/llms-full-prose.txt"]) {
      assert.ok(readFileSync(file, "utf8").includes(`Tools (${mcpToolList().length}), in \`tools/list\` order: ${names}.`), file);
    }
    assert.deepEqual(mcpToolList().filter((t) => !t.readOnly).map((t) => t.name), ["request_payment_approval", "get_payment_approval"]);
  } finally {
    if (before === undefined) delete process.env.GATEWAY_PAY_PLAN_ENABLED;
    else process.env.GATEWAY_PAY_PLAN_ENABLED = before;
  }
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
  assert.ok(AGENT_SETUP_PROMPT.includes(`cd ~ && exec npx -y -p @vet402/mcp-server@${v} vet402-mcp`));
  assert.ok(AGENT_SETUP_PROMPT.includes(`npm install -g @vet402/mcp-server@${v} and use vet402-mcp`));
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

test("a user name and password inside a sentence never reach the search", async () => {
  assert.equal(searchText("see https://alice:Secret1@seller.example/v1 now"), "see https://seller.example/v1 now");
  assert.equal(searchText("https://x.example/@user and mail a@b.example"), "https://x.example/@user and mail a@b.example");
  const seen: string[] = [];
  g.fetch = (async (path: string) => {
    if (!String(path).includes("site-events")) seen.push(path);
    return Response.json({ alternatives: [] });
  }) as unknown as typeof fetch;
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null, initialNeed: "see https://alice:Secret1@seller.example/v1" }));
  // The job came with the link, so the search starts by itself.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  assert.equal(seen.length, 1, seen.join(" | "));
  assert.doesNotMatch(decodeURIComponent(seen[0]!), /alice|Secret1/);
  assert.equal((box.querySelector("#lp-paste-url") as HTMLInputElement).value, "see https://seller.example/v1");
  await done();
});

test("Try again after a row of the public record asks for that row, and the daily limit points to pricing", async () => {
  const seen: string[] = [];
  let answer = () => new Response("{}", { status: 500 });
  g.fetch = (async (path: string) => {
    if (!String(path).includes("site-events")) seen.push(path);
    return answer();
  }) as unknown as typeof fetch;
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null }));
  const path = `/api/v1/resources/${"a".repeat(64)}/decision?role=payer`;
  const wait = () => new Promise((r) => setTimeout(r, 50));
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.CustomEvent("lp-workbench-ask", { detail: { path, subject: "Seller aaaaaaaaaa…" } }));
    await wait();
  });
  answer = () => Response.json({ error: "keyless_daily_limit" }, { status: 429 });
  await act(async () => {
    ([...box.querySelectorAll("button")].find((b) => b.textContent === "Try again") as HTMLButtonElement).click();
    await wait();
  });
  assert.deepEqual(seen, [path, path]);
  assert.ok(box.querySelector('a[href="/pricing"]'));
  await done();
});

test("Escape closes the menu and gives the focus back to its button", async () => {
  const { LpHeader } = await import("@/components/site/home/LpHeader");
  const { box, done } = await mount(React.createElement(LpHeader, { s: css }));
  const button = [...box.querySelectorAll("button")].find((b) => b.textContent === "Menu") as HTMLButtonElement;
  await act(async () => button.click());
  assert.ok(box.querySelector("#lp-menu"));
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
  });
  assert.equal(box.querySelector("#lp-menu"), null);
  assert.equal(dom.window.document.activeElement, button);
  await done();
});

test("the phone menu closes when the screen turns wide", async () => {
  const { LpHeader } = await import("@/components/site/home/LpHeader");
  const { box, done } = await mount(React.createElement(LpHeader, { s: css }));
  const was = globalThis.window.innerWidth;
  const turn = (innerWidth: number) =>
    act(async () => {
      Object.defineProperty(dom.window, "innerWidth", { value: innerWidth, configurable: true });
      dom.window.dispatchEvent(new dom.window.Event("resize"));
    });
  await press(buttonOf(box, "Menu"));
  await turn(700);
  assert.ok(box.querySelector("#lp-menu"));
  await turn(844);
  assert.equal(box.querySelector("#lp-menu"), null);
  await turn(was);
  await done();
});

test("numbers written in the copy are the numbers the code uses", async () => {
  const { APPROVAL_TTL_MS, APPROVAL_MAX_AMOUNT_ATOMIC } = await import("@/lib/approve/constants");
  const { CHECK_BATCH_MAX_ITEMS } = await import("@/lib/api/check-batch-handler");
  const { PRO_USDC_PERIOD_DAYS } = await import("@/lib/billing/pro-usdc-plan");
  const { DISTRIBUTED_CLIENTS } = await import("@/lib/api/client-usage");
  const { LP_CODE_NOTES, LP_CHECKS, LP_PLUGINS } = await import("@/lib/home/lp-copy");
  const limit = `up to ${Number(APPROVAL_MAX_AMOUNT_ATOMIC) / 1e6} USDC, valid for ${APPROVAL_TTL_MS / 60_000} minutes`;
  assert.ok(LP_CODE_NOTES[1].includes(limit));
  assert.ok(LP_CHECKS.find((c) => c.name === "Human approval")!.text.includes(limit));
  assert.ok(LP_CHECKS.find((c) => c.name.includes("check/batch"))!.text.includes(`up to ${CHECK_BATCH_MAX_ITEMS} items`));
  assert.ok(readFileSync("src/app/page.tsx", "utf8").includes(`Pro also takes USDC, for ${PRO_USDC_PERIOD_DAYS} days`));
  assert.equal(LP_PLUGINS.length, 9);
  for (const { name, repo } of LP_PLUGINS) {
    assert.match(repo, /^(vet402-[a-z-]+|n8n-nodes-vet402)$/);
    assert.ok((DISTRIBUTED_CLIENTS as readonly string[]).includes(`vet402-${name.toLowerCase().replaceAll(" ", "-")}`), name);
  }
});

test("every job the page names is one the search knows", async () => {
  const { termsOfJob } = await import("@/lib/find/terms");
  for (const job of ["web search", "news", "exchange rate"]) assert.ok(termsOfJob(job).length > 0, job);
});

test("without script the box sends nothing into the address bar", () => {
  const src = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  const form = src.slice(src.indexOf("<form"), src.indexOf("</form>"));
  assert.doesNotMatch(form, /\bname=|\baction=|\bmethod=/);
  assert.match(readFileSync("src/app/page.tsx", "utf8"), /const cleaned = cleanHomeAddress\(params\);\s*if \(cleaned\) redirect\(cleaned\);/);
});

test("the main button goes to the setup steps on this page, and the full connect page stays one link away", () => {
  const page = readFileSync("src/app/page.tsx", "utf8");
  const header = readFileSync("src/components/site/home/LpHeader.tsx", "utf8");
  for (const src of [page, header]) assert.match(src, /<TrackedLink href="#lp-connect" event="home_cta" props=\{\{ target: "connect_agent" \}\}/);
  assert.match(page, /id="lp-connect"/);
  assert.match(page, /<Link href="\/connect">Python, Express, and more ways<\/Link>/);
});

test("the buy prompt names the exact seller, the cap, and a step that waits for a yes", () => {
  const text = buyPrompt({ url: "https://seller.example/v1/news?lang=en", method: "GET", maxUsd: "0.05" })!;
  assert.match(text, /^URL: https:\/\/seller\.example\/v1\/news\?lang=en$/m);
  assert.match(text, /^Method: GET$/m);
  assert.match(text, /maxUsd 0\.05, and fallback "off"/);
  assert.ok(text.indexOf("diagnose_x402_url") < text.indexOf("Buy only after I say yes"));
  assert.ok(text.indexOf("Buy only after I say yes") < text.indexOf("Call safe_pay"));
  assert.match(text, /Never ask me to paste a key in chat/);
  const unknown = buyPrompt({ url: "https://seller.example/a", method: null, maxUsd: "0.25" })!;
  assert.doesNotMatch(unknown, /^Method:/m);
  assert.match(unknown, /If GET shows no price, try POST\./);
  assert.match(unknown, /the method that showed the price, maxUsd 0\.25/);
  for (const url of ["http://seller.example/a", "https://a:b@seller.example/x", "javascript:alert(1)", `https://seller.example/${"a".repeat(600)}`, "https://seller.example/a'b"]) {
    assert.equal(buyPrompt({ url, method: "GET", maxUsd: "0.05" }), null, url);
  }
  // Every tool and input the prompt names exists in the published server.
  const server = readFileSync("packages/mcp-server/src/index.ts", "utf8");
  for (const name of ['"diagnose_x402_url"', '"safe_pay"', "maxUsd: z", 'z.enum(["same-use", "off"])']) assert.ok(server.includes(name), name);
});

test("an ALLOW offers the buy prompt for that seller, and any other verdict does not", async () => {
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: FIRST, latest: LATEST }));
  assert.match(box.textContent!, /Copy buy prompt/);
  assert.match(box.textContent!, /Connect to buy/);
  await done();
  const warn = { ...FIRST, shown: { ...FIRST.shown, check: { ...FIRST.shown.check, recommendation: "WARN" } } };
  const other = await mount(React.createElement(HomeTryJob, { s: css, first: warn, latest: LATEST }));
  assert.doesNotMatch(other.box.textContent!, /Copy buy prompt|Connect to buy/);
  await other.done();
});

test("a page opened without a job asks nothing, and a link with a job searches once", async () => {
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/api/v1/site-events")) return new Response(null, { status: 204 });
    seen.push(path);
    return Response.json({ alternatives: [] });
  }) as typeof fetch;
  try {
    const plain = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.deepEqual(seen, []);
    await plain.done();
    const linked = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST, initialNeed: "weather" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.equal(seen.length, 1);
    assert.match(seen[0]!, /^\/api\/v1\/find\?q=weather&/);
    await linked.done();
  } finally {
    globalThis.fetch = real;
  }
});

test("a search never carries a password, a key or a cut-off job", async () => {
  assert.equal(searchText("token price https://a:b@api.example.com/v1?api_key=SECRET&q=eth#x"), "token price https://api.example.com/v1");
  assert.equal(searchText("pay user:secret@api.example.com"), "pay api.example.com");
  for (const [typed, sent] of [
    ["use https://a.example/x?password=sekrit", "use https://a.example/x"],
    ["use a.example/x?access_token=sekrit now", "use a.example/x now"],
    ["use https:/user:sekrit@a.example/x", "use https:/a.example/x"],
    ["https://a.example/x #access_token=sekrit", "https://a.example/x"],
    ["see https://user:se/krit@a.example/x", "see https://a.example/x"],
    ["https://a.example:8080/@name/x", "https://a.example:8080/@name/x"],
    ["check https://a.example/x is #1", "check https://a.example/x is #1"],
  ] as const) assert.equal(searchText(typed), sent);
  assert.equal(typedNeed(" https://a.example/x?api_key=sekrit&q=eth "), "https://a.example/x?q=eth");
  assert.equal(typedNeed("use https://a.example/x?password=sekrit"), "use https://a.example/x");
  for (const name of ["X-Amz-Signature", "X-Goog-Credential", "client_secret", "AWSAccessKeyId", "GoogleAccessId", "refresh_token"])
    assert.equal(urlOf(`https://a.example/x?${name}=sekrit&q=eth`)!.href, "https://a.example/x?q=eth", name);
  assert.equal(typedNeed("weather"), "weather");
  assert.equal(urlOf("https://a:b@a.example/x?password=p&secret=s&api_key=k&q=eth#frag")!.href, "https://a.example/x?q=eth");
  for (const plain of ["web search", "price at 10:30", "btc:usd price", "what is the weather?", "email bob@example.com"]) assert.equal(searchText(plain), plain);
  assert.equal(isPlainListingUrl("https://seller.example/v1?q=weather"), true);
  for (const bad of ["https://a:b@seller.example/v1", "https://seller.example/v1?api_key=S", "https://seller.example/v1?password=S", "https://seller.example/v1?X-Goog-Signature=S", "no url"]) assert.equal(isPlainListingUrl(bad), false, bad);

  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes("/api/v1/site-events")) seen.push(String(input));
    return Response.json({ alternatives: [] });
  }) as typeof fetch;
  try {
    const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST, initialNeed: "a".repeat(81) }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.deepEqual(seen, []);
    assert.match(box.textContent!, /Use 3 to 80 characters, or paste an https URL\./);
    await done();
  } finally {
    globalThis.fetch = real;
  }
});

/** Answers each API path from a table and counts what was asked. */
async function withApi(answer: (url: string) => Response | Promise<Response>, run: (seen: string[]) => Promise<void>) {
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/v1/site-events")) return Response.json({});
    seen.push(url);
    return answer(url);
  }) as typeof fetch;
  try {
    await run(seen);
  } finally {
    globalThis.fetch = real;
  }
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const press = (el: Element) => act(async () => { (el as HTMLElement).click(); });
/** The job words are links to /find/<job>. With JavaScript a press searches on the page. */
const jobLinkOf = (box: Element, label: string) => [...box.querySelectorAll(`a[href="/find/${label}"]`)].find((a) => a.textContent === label)! as HTMLElement;
const buttonOf = (box: Element, label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label)!;

test("when the second seller cannot be read, the first answer stays on screen", async () => {
  let checks = 0;
  await withApi(
    (url) =>
      url.includes("/find?")
        ? Response.json({ alternatives: ["a", "b"].map((h) => ({ url: `https://${h}.example/x`, delivered_30d: 2, paid_attempts_30d: 2, call_with: { method: "GET" } })) })
        : ++checks === 1
          ? Response.json({ recommendation: "WARN", reasons: [] })
          : Response.json({ error: "x402" }, { status: 402 }),
    async () => {
      const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST }));
      await press(jobLinkOf(m.box, "news"));
      await settle();
      assert.equal(m.box.querySelector(".stamp b")!.textContent, "WARN");
      assert.doesNotMatch(m.box.textContent!, /Free keyless limit/);
      await m.done();
    },
  );
});

test("a modifier click keeps the job link, and a plain click searches on the page", async () => {
  await withApi(
    async () => Response.json({ alternatives: [] }),
    async (seen) => {
      const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST }));
      const click = async (init: MouseEventInit) => {
        const e = new m.box.ownerDocument.defaultView!.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
        // jsdom has no navigation, so the page never leaves here.
        await React.act(async () => { jobLinkOf(m.box, "news").dispatchEvent(e); });
        await settle();
        return e.defaultPrevented;
      };
      assert.equal(await click({ metaKey: true }), false);
      assert.equal(seen.length, 0);
      assert.equal(await click({}), true);
      assert.equal(seen.length, 1);
      await m.done();
    },
  );
});

test("pressing the same example twice asks once", async () => {
  await withApi(
    async () => { await new Promise((r) => setTimeout(r, 20)); return Response.json({ alternatives: [] }); },
    async (seen) => {
      const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST }));
      await press(jobLinkOf(m.box, "news"));
      await press(jobLinkOf(m.box, "news"));
      await settle();
      assert.equal(seen.length, 1);
      await press(jobLinkOf(m.box, "news"));
      await settle();
      assert.equal(seen.length, 2, "a finished search can be asked again");
      await m.done();
    },
  );
});

test("an unknown URL names the listings of the same host, and links only vet402 records", async () => {
  await withApi(
    () => Response.json({ recommendation: null, not_in_catalog: true, same_host_listings: [
      { url: "https://a.example/one", method: "GET", record_url: "https://vet402.com/observatory/e/1" },
      { url: "https://a.example/two", method: "GET", record_url: "https://evil.example/e/2" },
    ] }),
    async () => {
      const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: LATEST, initialNeed: "https://a.example/none?password=sekrit" }));
      await settle();
      assert.match(m.box.textContent!, /Listed at the same host:GET \/one/);
      assert.ok(m.box.querySelector('a[href="/observatory/e/1"]'));
      assert.doesNotMatch(m.box.innerHTML, /evil\.example|sekrit/);
      await m.done();
    },
  );
});

test("the phone menu closes when the keyboard moves past it", async () => {
  const { LpHeader } = await import("@/components/site/home/LpHeader");
  const m = await mount(React.createElement("div", null, React.createElement(LpHeader, { s: css }), React.createElement("a", { href: "#x", id: "after" }, "after")));
  await press(buttonOf(m.box, "Menu"));
  assert.ok(m.box.querySelector("#lp-menu"));
  await act(async () => (m.box.querySelector("#after") as HTMLElement).focus());
  assert.equal(m.box.querySelector("#lp-menu"), null);
  await m.done();
});

test("a row of the public record keeps the chosen limit and its method in the buy prompt", async () => {
  await withApi(() => Response.json({ recommendation: "ALLOW", reasons: [] }), async () => {
    const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null }));
    let copied = "";
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void (copied = t) } });
    await press(buttonOf(m.box, "$0.01"));
    await act(async () => {
      window.dispatchEvent(new window.CustomEvent("lp-workbench-ask", { detail: { path: "/api/v1/check?url=https%3A%2F%2Fa.example%2Fx&method=POST", subject: "https://a.example/x" } }));
      await new Promise((r) => setTimeout(r, 20));
    });
    await press(buttonOf(m.box, "Copy buy prompt"));
    assert.match(copied, /Most I will pay: 0\.01 USDC/);
    assert.match(copied, /Method: POST/);
    await m.done();
  });
});

test("shared code takes no value from a browser-only file", () => {
  // Next replaces every export of a "use client" file with a reference on the server. Calling one there answers 500.
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
  const browserOnly = (spec: string) =>
    [".tsx", ".ts", "/index.tsx", "/index.ts"].map((e) => spec.replace(/^@\//, "src/") + e).some((f) => existsSync(f) && /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
  const isClient = (f: string) => /^\s*["']use client["']/.test(readFileSync(f, "utf8"));
  const bad = files("src/lib")
    .filter((f) => !isClient(f))
    .flatMap((f) => [...readFileSync(f, "utf8").matchAll(/import\s+(?!type\b)[^;]*?from\s+["'](@\/[^"']+)["']/g)].filter((m) => browserOnly(m[1]!)).map((m) => `${f} -> ${m[1]}`));
  assert.deepEqual(bad, []);
});

test("a key in the home address is dropped before the page renders, and a clean address stays", async () => {
  const { cleanHomeAddress: clean, urlOf } = await import("@/lib/home/typed-url");
  const target = (query: string) => {
    const read: Record<string, string | string[]> = {};
    for (const [k, v] of new URLSearchParams(query)) read[k] = k in read ? [read[k]!, v].flat() : v;
    return clean(read);
  };
  for (const dirty of [
    "q=https%3A%2F%2Fa.example%2Fx%3Fclient_secret%3Dsekrit%26q%3Deth",
    "q=https://a.example/x?q=eth&api_key=sekrit",
    "q=weather&q=https://a.example/x?api_key=sekrit",
    "q=weather&amp;api_key=sekrit",
    "q=https%3A%2F%2Fa.example%2Fx%3Fq%3Deth%26amp%3Bapi_key%3Dsekrit",
    "q=https%3A%2F%2Fa.example%2Fx%20%23token%3Dsekrit",
    "access_token=sekrit",
    "q=api_key%3Dsekrit",
    "q=weather%20api%20key%20client_secret%3A%20sekrit",
    "q=Bearer%20sekrit-1234567890",
    "q=weather%20sk_live_sekrit1234567890",
    "utm_source=x&token=sekrit",
  ]) {
    const to = target(dirty);
    assert.ok(to, dirty);
    assert.doesNotMatch(to, /sekrit/, dirty);
    // The address it is sent to is clean, so there is no second trip.
    assert.equal(target(to.slice(2)), null, dirty);
  }
  assert.equal(target("utm_source=x&token=sekrit"), "/?utm_source=x");
  for (const query of ["", "q=https%3A%2F%2Fa.example%2Fx%3Fq%3Deth", "q=web%20search", "q=what%20is%20the%20weather%3F", "q=%20weather%20", "utm_source=x&q=weather", "q=token%3A%20USDC%20price", "q=bearer%20bond%20prices", "q=token%3A0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "q=api%20key%20rotation"]) assert.equal(target(query), null, query);
  assert.equal(urlOf("https://a.example/x?q=eth&amp;api_key=sekrit")?.href, "https://a.example/x?q=eth");
});

test("a prompt with an old limit is not handed over after the limit changes", async () => {
  await withApi(
    (u) => (u.startsWith("/api/v1/find") ? Response.json({ alternatives: [{ url: "https://a.example/x", price_usd: 0.004, call_with: { method: "GET" } }] }) : Response.json({ recommendation: "ALLOW", reasons: [] })),
    async () => {
      const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null, initialNeed: "weather" }));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      assert.ok(buttonOf(m.box, "Copy buy prompt"));
      await press(buttonOf(m.box, "$0.01"));
      assert.doesNotMatch(m.box.textContent ?? "", /Copy buy prompt/);
      assert.match(m.box.textContent ?? "", /Found with a max of \$0\.05\. Press Find to use \$0\.01\./);
      await press(buttonOf(m.box, "$0.05"));
      assert.match(m.box.textContent ?? "", /Copy buy prompt/);
      await m.done();
    },
  );
});

test("an empty search and a WARN from a search say which max they used, and a pasted URL does not", async () => {
  const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))));
  const note = /with a max of/;
  for (const [need, alternatives, text] of [
    ["qqqqqq", [], /Searched with a max of \$0\.05\. Press Find to use \$1\.00\./],
    ["weather", [{ url: "https://a.example/x", price_usd: 0.004, call_with: { method: "GET" } }], /Found with a max of \$0\.05\. Press Find to use \$1\.00\./],
    ["https://a.example/x", [], null],
  ] as const) {
    await withApi(
      (u) => Response.json(u.startsWith("/api/v1/find") ? { alternatives } : { recommendation: "WARN", reasons: [] }),
      async () => {
        const m = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null, initialNeed: need }));
        await wait();
        assert.doesNotMatch(m.box.textContent ?? "", note, need);
        await press(buttonOf(m.box, "$1.00"));
        if (text) assert.match(m.box.textContent ?? "", text, need);
        else assert.doesNotMatch(m.box.textContent ?? "", note, need);
        await m.done();
      },
    );
  }
});

test("the payment result names are the ones the package returns", async () => {
  const { LP_CHECKS } = await import("@/lib/home/lp-copy");
  const text = LP_CHECKS.find((c) => c.name === "Payment result")?.text ?? "";
  const sdk = readFileSync("packages/sdk/README.md", "utf8");
  for (const name of ["paid", "may_have_paid", "not_paid"]) {
    assert.match(text, new RegExp(`(^|[^a-z_])${name}(?![a-z_])`));
    assert.ok(sdk.includes(`"${name}"`), name);
  }
});

test("after the limit changes on the opening answer, Find has a job to search for", async () => {
  const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: FIRST, latest: LATEST }));
  const input = box.querySelector("input")!;
  assert.equal(input.value, "");
  await press(buttonOf(box, "$0.25"));
  assert.equal(input.value, "web search");
  assert.match(box.textContent ?? "", /Press Find to use \$0\.25\./);
  await done();
});

test("a failure only the text can fix offers to change the text, and a lost connection offers to try again", async () => {
  await withApi(
    () => {
      throw new TypeError("offline");
    },
    async () => {
      const { box, done } = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null }));
      await press(buttonOf(box, "Find"));
      assert.match(box.textContent ?? "", /Name a job, for example web search\./);
      assert.ok(buttonOf(box, "Change the job"));
      assert.doesNotMatch(box.textContent ?? "", /Try again/);
      await done();
      const lost = await mount(React.createElement(HomeTryJob, { s: css, first: null, latest: null, initialNeed: "weather" }));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      assert.ok(buttonOf(lost.box, "Try again"));
      await lost.done();
    },
  );
});

test("the job list leaves the page at the same age as the verdicts", () => {
  assert.match(readFileSync("src/lib/observatory/home-jobs.ts", "utf8"), /Date\.parse\(readAt\) <= HOME_FIRST_ANSWER_MAX_AGE_MS \? jobs : \[\]/);
});

test("the developer check shows what it sent, and a refused entry is not replaced by an older answer", async () => {
  const { HomeDeveloper } = await import("@/components/site/home/HomeDeveloper");
  const asked: string[] = [];
  let release: (r: Response) => void = () => {};
  await withApi(
    (u) => {
      asked.push(u);
      return new Promise<Response>((r) => (release = r)) as never;
    },
    async () => {
      const { box, done } = await mount(React.createElement(HomeDeveloper, { s: css } as never));
      const input = box.querySelector<HTMLInputElement>('input[aria-label="API URL"]')!;
      const send = async (value: string) => {
        await act(async () => {
          Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
          input.dispatchEvent(new window.Event("input", { bubbles: true }));
        });
        await act(async () => {
          input.form!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        });
      };
      await send("https://a.example/x?api_key=sekrit&q=eth");
      assert.equal(input.value, "https://a.example/x?q=eth");
      assert.doesNotMatch(asked.join(), /sekrit/);
      await send("not a url");
      await act(async () => release(Response.json({ recommendation: "ALLOW" })));
      assert.match(box.textContent!, /That could not be read/);
      assert.doesNotMatch(box.textContent!, /"recommendation"/);
      await done();
    },
  );
});

test("the card says paid only for a reason that means money moved", async () => {
  const { shortReason } = await import("@/lib/home/short-reason");
  const { verdictWhy } = await import("@/lib/home/verdict-why");
  const say = (...codes: string[]) => shortReason("WARN", codes.map((code) => ({ code, max_recommendation: "WARN" })));
  // Both codes can stand for attempts where the wallet was never charged.
  for (const code of ["l1_never_delivered", "l1_inconclusive"]) assert.doesNotMatch(say(code), /\bpaid\b/, code);
  assert.doesNotMatch(verdictWhy({ topReason: "l1_inconclusive", delivered: 0, attempts: 1, counted: 0 }), /\bpaid\b/);
  assert.equal(say("l1_never_delivered", "l1_paid_not_delivered"), "vet402 paid. Nothing came back.");
});

test("a sample row closes the open job list, so its answer is not left below it", () => {
  const src = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  const to = src.indexOf("window.addEventListener(WORKBENCH_ASK");
  const onAsk = src.slice(src.lastIndexOf("useEffect(", to), to);
  assert.match(onAsk, /setListOpen\(false\)/);
});

test("the latest purchase is not called latest once its cached read is over an hour old", () => {
  const src = readFileSync("src/lib/observatory/home-example.ts", "utf8");
  assert.match(src, /Date\.now\(\) - readAt <= HOME_FIRST_ANSWER_MAX_AGE_MS \? example : null/);
});

test("the header carries the approved vet402 mark, shape for shape", async () => {
  const { LpHeader } = await import("@/components/site/home/LpHeader");
  const { box, done } = await mount(React.createElement(LpHeader, { s: css }));
  const file = readFileSync("public/brand/mark.svg", "utf8");
  const digits = [...file.matchAll(/<path transform="([^"]+)" d="([^"]+)"/g)].map((m) => `${m[1]}|${m[2]}`);
  const lines = [...file.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]!);
  assert.equal(digits.length, 3);
  assert.equal(lines.length, 8);
  const svg = box.querySelector("header a svg")!;
  assert.deepEqual([...svg.querySelectorAll("path[transform]")].map((e) => `${e.getAttribute("transform")}|${e.getAttribute("d")}`), digits);
  assert.equal([...svg.querySelectorAll("path:not([transform])")].map((e) => e.getAttribute("d")).join(""), lines.join(""));
  const dashed = [...svg.querySelectorAll("path")].filter((e) => e.getAttribute("stroke-dasharray"));
  assert.equal(dashed.length, 1);
  assert.equal(dashed[0]!.getAttribute("stroke-dasharray"), "38 21.5");
  await done();
});
