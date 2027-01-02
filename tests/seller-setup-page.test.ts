// env -u DATABASE_URL — S11 seller setup page (flag off by default).
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { after, test } from "node:test";
import { NextRequest } from "next/server";
import { ASSERTIVE_TERMS } from "@/lib/claims/extract";
import { DOCS_MD_PAGES, PAGES_WITHOUT_MD, PAGES_WITH_MD } from "@/lib/front-door/paths";
import { sellerSetupEnabled, SELLER_SETUP_PATH } from "@/lib/seller-setup/config";
import { stepCopy, SELLER_SETUP_NETWORK_ERROR, SELLER_SETUP_STEP_COPY, SELLER_SETUP_UNREADABLE_ANSWER } from "@/lib/seller-setup/copy";
import { createSetupRequests, type SetupView } from "@/lib/seller-setup/request-guard";
import { parseSellerSetupSuccess, sendSellerSetup, type SetupAnswer } from "@/lib/seller-setup/parse-response";
import type { Step } from "@/lib/seller-setup/plan";
import { SellerSetupResultView } from "@/components/seller-setup/SellerSetupFlow";

const saved: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function sitePathRoots(): Set<string> {
  const out = new Set<string>([...PAGES_WITHOUT_MD, ...PAGES_WITH_MD, SELLER_SETUP_PATH]);
  for (const p of DOCS_MD_PAGES) out.add(p === "index" ? "/docs" : `/docs/${p}`);
  return out;
}

const PATH_ROOTS = sitePathRoots();

function hrefAllowed(href: string | null): boolean {
  if (href === null) return true;
  const root = href.split("#")[0];
  return PATH_ROOTS.has(root);
}

function assertPublicEnglish(text: string, where: string) {
  assert.doesNotMatch(text, /\b(we|our|us)\b/i, `${where}: we/our/us`);
  assert.doesNotMatch(text, /[—–;]|, not /, `${where}: dash or semicolon or ", not "`);
  const rest = text.replaceAll(" only if ", " ").replaceAll(" only after ", " ");
  for (const term of ASSERTIVE_TERMS) {
    assert.doesNotMatch(rest, term.pattern, `${where}: ${term.name}`);
  }
}

const BASE_URL = "https://api.shop.example/v1/quote";
const READ_AT = "2027-01-02T08:00:00.000Z";

function successBody(overrides: {
  next?: object;
  steps?: Step[];
} = {}) {
  const steps: Step[] = overrides.steps ?? [
    { part: "terms", state: "done", reason: "ok" },
    { part: "protect", state: "todo", reason: "not_registered" },
    { part: "receipts", state: "blocked", reason: "needs_terms" },
    { part: "invoices", state: "not_open", reason: "not_open" },
    { part: "test_buy", state: "blocked", reason: "needs_terms" },
  ];
  return {
    url: BASE_URL,
    method: "POST",
    read_at: READ_AT,
    next: overrides.next ?? { part: "protect", action: "do" },
    steps,
  };
}

test("SELLER_SETUP_ENABLED is off by default", () => {
  setEnv("SELLER_SETUP_ENABLED", undefined);
  assert.equal(sellerSetupEnabled(), false);
});

test("flag off: page returns notFound", async () => {
  setEnv("SELLER_SETUP_ENABLED", undefined);
  const { default: Page } = await import("@/app/sellers/setup/page");
  await assert.rejects(Page({ searchParams: Promise.resolve({}) }), (e: unknown) =>
    String((e as { digest?: string }).digest ?? e).includes("NEXT_HTTP_ERROR_FALLBACK;404"),
  );
});

test("?url= passes https into the form only; bad values become empty", async () => {
  setEnv("SELLER_SETUP_ENABLED", "true");
  const { default: Page } = await import("@/app/sellers/setup/page");
  const good = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ url: "https://api.example.com/x" }) }));
  assert.match(good, /value="https:\/\/api\.example\.com\/x"/);
  const http = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ url: "http://bad" }) }));
  assert.doesNotMatch(http, /value="http/);
  const long = "https://x.example/" + "a".repeat(2040);
  const longPage = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ url: long }) }));
  assert.doesNotMatch(longPage, /value="https:\/\/x\.example/);
});

test("parseSellerSetupSuccess accepts a valid body", () => {
  const parsed = parseSellerSetupSuccess(successBody());
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.equal(parsed.value.steps.length, 5);
});

test("parseSellerSetupSuccess rejects unknown part, reason, missing step, and inconsistent next", () => {
  const ok = successBody();
  assert.equal(parseSellerSetupSuccess({ ...ok, steps: ok.steps.map((s, i) => (i === 2 ? { ...s, part: "bogus" } : s)) }).ok, false);
  assert.equal(parseSellerSetupSuccess({ ...ok, steps: ok.steps.map((s, i) => (i === 1 ? { ...s, reason: "bogus" } : s)) }).ok, false);
  assert.equal(parseSellerSetupSuccess({ ...ok, steps: ok.steps.slice(0, 4) }).ok, false);
  assert.equal(
    parseSellerSetupSuccess(successBody({ next: { done: true }, steps: ok.steps.map((s) => ({ ...s, state: "todo" as const, reason: "not_registered" as const })) })).ok,
    false,
  );
});

test("an answer whose next step or reasons contradict its own steps is not shown", () => {
  const rest: Step[] = [
    { part: "protect", state: "not_open", reason: "not_open" },
    { part: "invoices", state: "not_open", reason: "skipped" },
  ];
  const body = (terms: Step, receipts: Step, buy: Step, next: object) => parseSellerSetupSuccess(successBody({ next, steps: [terms, rest[0], receipts, rest[1], buy] })).ok;
  const ok = (part: Step["part"]): Step => ({ part, state: "done", reason: "ok" });
  const unread = (part: Step["part"]): Step => ({ part, state: "unread", reason: "unread" });
  const noOffer: Step = { part: "terms", state: "todo", reason: "no_offer" };
  const noBuy: Step = { part: "test_buy", state: "todo", reason: "no_purchase" };

  assert.equal(body(ok("terms"), unread("receipts"), ok("test_buy"), { part: "receipts", action: "read_again" }), true);
  assert.equal(body(ok("terms"), unread("receipts"), noBuy, { part: "test_buy", action: "do" }), true, "a part to do comes before an unread one");
  assert.equal(body(ok("terms"), ok("receipts"), ok("test_buy"), { done: true }), true);

  const waits: Step = { part: "test_buy", state: "blocked", reason: "needs_terms" };
  assert.equal(body(noOffer, unread("receipts"), waits, { part: "receipts", action: "read_again" }), false, "waiting would hide the 402 to fix");
  assert.equal(body(ok("terms"), ok("receipts"), noBuy, { done: false, part: "test_buy", action: "do" }), false, "done is there but false");
  assert.equal(body(ok("terms"), unread("receipts"), ok("test_buy"), { done: true }), false);
  assert.equal(body(ok("terms"), { part: "receipts", state: "unread", reason: "ok" }, ok("test_buy"), { part: "receipts", action: "read_again" }), false);
  assert.equal(body({ part: "terms", state: "done", reason: "unread" }, ok("receipts"), ok("test_buy"), { done: true }), false);
  assert.equal(body(ok("terms"), { part: "receipts", state: "blocked", reason: "no_receipt" }, ok("test_buy"), { done: true }), false);
  assert.equal(body(ok("terms"), ok("receipts"), noBuy, { part: "receipts", action: "do" }), false, "the next part is another one");
  assert.equal(body(ok("terms"), ok("receipts"), noBuy, { part: "test_buy", action: "read_again" }), false, "waiting does not do it");
  assert.equal(body(ok("terms"), ok("receipts"), ok("test_buy"), { done: true, part: "receipts" }), false);
  assert.equal(body(ok("terms"), { part: "receipts", state: "todo", reason: "ok" }, ok("test_buy"), { part: "receipts", action: "do" }), false);
  assert.equal(body(ok("terms"), { part: "receipts", state: "todo", reason: "unread" }, ok("test_buy"), { part: "receipts", action: "do" }), false);
  assert.equal(body(ok("terms"), { part: "receipts", state: "not_open", reason: "no_receipt" }, ok("test_buy"), { done: true }), false);
});

test("every step reason copy follows public English rules and href roots exist on site", () => {
  for (const [reason, copy] of [...Object.entries(SELLER_SETUP_STEP_COPY), ["terms unread", stepCopy({ part: "terms", reason: "unread" })] as const]) {
    assertPublicEnglish(copy.status, reason);
    if (copy.action) assertPublicEnglish(copy.action, `${reason} action`);
    assert.ok(hrefAllowed(copy.href), `${reason} href ${copy.href}`);
  }
});

const view = (answer: SetupAnswer) => renderToStaticMarkup(createElement(SellerSetupResultView, { answer }));
const req = { url: BASE_URL, method: "POST", skip: [] as ("receipts" | "invoices")[] };
const answering = (body: unknown, init?: ResponseInit) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), init)) as typeof fetch;

test("the answer shows one next step, the five parts and the time, and keeps a URL as text", async () => {
  const html = view(await sendSellerSetup(req, answering(successBody())));
  assert.match(html, /Next to do/);
  assert.match(html, /Protect registration: Open the Protect seller signup steps/);
  for (const label of ["402 terms", "Protect registration", "Purchase receipts", "Invoice page", "Paid test on record", "To do", "Waiting", "Not open", READ_AT]) assert.ok(html.includes(label), label);
  const evil = view({ url: "https://evil.example/<script>alert(1)</script>", method: "GET", error: "Bad" });
  assert.match(evil, /&lt;script&gt;/);
  assert.doesNotMatch(evil, /<script>/);
});

test("terms that were not read point at the method, and waiting is left to the other parts", () => {
  assert.match(stepCopy({ part: "terms", reason: "unread" }).action!, /GET or POST/);
  assert.match(stepCopy({ part: "receipts", reason: "unread" }).action!, /in a minute/);
});

test("nothing left to do is not said as every part finished", async () => {
  const steps: Step[] = [
    { part: "terms", state: "done", reason: "ok" },
    { part: "protect", state: "not_open", reason: "not_open" },
    { part: "receipts", state: "not_open", reason: "skipped" },
    { part: "invoices", state: "not_open", reason: "not_open" },
    { part: "test_buy", state: "done", reason: "ok" },
  ];
  const html = view(await sendSellerSetup(req, answering(successBody({ next: { done: true }, steps }))));
  assert.match(html, /Nothing is left to do/);
  assert.doesNotMatch(html, /finished/);
});

test("sendSellerSetup sends the request as entered and says why there is no answer", async () => {
  const sent: unknown[] = [];
  await sendSellerSetup({ ...req, skip: ["invoices"] }, (async (path: string, init: RequestInit) => {
    sent.push(path, init.method, JSON.parse(String(init.body)));
    return new Response("{}");
  }) as unknown as typeof fetch);
  assert.deepEqual(sent, ["/api/v1/sellers/setup", "POST", { url: BASE_URL, method: "POST", skip: ["invoices"] }]);
  const error = async (f: typeof fetch) => {
    const a = await sendSellerSetup(req, f);
    assert.deepEqual([a.url, a.method], [BASE_URL, "POST"]);
    return "error" in a ? a.error : "";
  };
  assert.equal(await error(answering("<html>")), SELLER_SETUP_UNREADABLE_ANSWER);
  assert.equal(await error(answering({ ...successBody(), steps: [] })), SELLER_SETUP_UNREADABLE_ANSWER);
  assert.equal(await error(answering(JSON.stringify(successBody()) + " ".repeat(2_000_000))), SELLER_SETUP_UNREADABLE_ANSWER, "an answer over the limit is not read in part");
  assert.equal(await error(answering({ message: "url must be https." }, { status: 400 })), "url must be https.");
  assert.equal(await error(answering({ message: "Too many." }, { status: 429, headers: { "retry-after": "9" } })), "Too many. Try again in 9 seconds.");
  assert.equal(await error(answering({ message: "Send it again in 30 seconds." }, { status: 503, headers: { "retry-after": "30" } })), "Send it again in 30 seconds.");
  assert.match(await error(answering("gateway", { status: 502 })), /could not complete/);
  assert.equal(await error((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch), SELLER_SETUP_NETWORK_ERROR);
});

test("one request at a time, and an answer for old input is dropped without locking the button", async () => {
  const views: SetupView[] = [];
  const waiting: ((a: SetupAnswer) => void)[] = [];
  const r = createSetupRequests(() => new Promise((done) => waiting.push(done)), (v) => views.push(v));
  const last = () => views.at(-1);
  const answer = (error: string): SetupAnswer => ({ url: BASE_URL, method: "POST", error });
  await r.submit({ ...req, url: "" });
  assert.equal(waiting.length, 0);
  const first = r.submit(req);
  void r.submit(req);
  assert.equal(waiting.length, 1, "a second press sends nothing");
  assert.deepEqual(last(), { busy: true, answer: null });
  r.edited();
  assert.deepEqual(last(), { busy: false, answer: null }, "the button works again after an edit");
  const second = r.submit(req);
  assert.equal(waiting.length, 2);
  waiting[0]!(answer("old"));
  await first;
  assert.deepEqual(last(), { busy: true, answer: null }, "the old answer changes nothing");
  waiting[1]!(answer("new"));
  await second;
  assert.deepEqual(last(), { busy: false, answer: answer("new") });
  void r.submit(req);
  assert.equal(waiting.length, 3, "the same input can be read again");
  r.edited();
  assert.deepEqual(last(), { busy: false, answer: null }, "an edit clears the answer");
});

test("flag off: setup API POST is 404", async () => {
  setEnv("SELLER_SETUP_ENABLED", undefined);
  const { POST } = await import("@/app/api/v1/sellers/setup/route");
  const res = await POST(
    new NextRequest("http://localhost/api/v1/sellers/setup", {
      method: "POST",
      body: JSON.stringify({ url: "https://api.example.com/x" }),
    }),
  );
  assert.equal(res.status, 404);
});
