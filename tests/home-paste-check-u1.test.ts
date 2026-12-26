import "./helpers/css-module-stub";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { REASON_TEXT, reasonTextOf } from "@/lib/decision/reason-text";
import { formatPriceUsd, withHttpsScheme } from "@/components/site/home/PasteCheck";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
  url: "https://vet402.com/",
  pretendToBeVisual: true,
});
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
g.HTMLElement = dom.window.HTMLElement;
g.Node = dom.window.Node;
g.Event = dom.window.Event;
g.self = dom.window;
g.MouseEvent = dom.window.MouseEvent;
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof import("react");
let act: typeof import("react").act;
let createRoot: typeof import("react-dom/client").createRoot;
let PasteCheck: typeof import("@/components/site/home/PasteCheck").PasteCheck;

const css = readFileSync("src/app/home.module.css", "utf8");
const cls: Record<string, string> = {};
for (const m of css.matchAll(/\.([a-zA-Z][\w-]*)\s*\{/g)) {
  cls[m[1]!] = m[1]!;
}

const CHECK_URL = "https://api.example.com/v1/quote";
const EXPLORER = "https://basescan.org/tx/0xabc";
const TX = "0x" + "a".repeat(62);

before(async () => {
  React = await import("react");
  act = React.act;
  ({ createRoot } = await import("react-dom/client"));
  ({ PasteCheck } = await import("@/components/site/home/PasteCheck"));
});

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let fetchCalls: string[];
let originalFetch: typeof fetch;

/** Product API calls only (P1-7 site-events analytics are expected on invalid paste). */
const productFetchCount = () => fetchCalls.filter((u) => !u.includes("/api/v1/site-events")).length;

beforeEach(() => {
  fetchCalls = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/check")) {
      if (u.includes("offline")) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      if (u.includes("slow-check")) {
        return new Promise<Response>(() => {});
      }
      if (u.includes("fail503")) {
        return Promise.resolve(new Response(JSON.stringify({ error: "x" }), { status: 503 }));
      }
      if (u.includes("rate429")) {
        return Promise.resolve(new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 }));
      }
      if (u.includes("not-in-catalog")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              not_in_catalog: true,
              same_host_listings: [
                {
                  url: "https://api.example.com/v1/quote",
                  method: "GET",
                  record_url: "https://vet402.com/observatory/e/1",
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (u.includes("catalog-none")) {
        return Promise.resolve(
          new Response(JSON.stringify({ not_in_catalog: true, same_host_listings: [], record_url: null }), {
            status: 200,
          }),
        );
      }
      if (u.includes("no-delivery-evidence")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              recommendation: "WARN",
              reason_codes: ["l1_stale"],
              reasons: [{ code: "l1_stale", text: reasonTextOf("l1_stale")!, effect: "caps_at_warn", max_recommendation: "WARN", evidence_status: "record", evidence: [] }],
              evidence_age: { last_delivered_at: null, days_since_last_delivery: null, last_paid_test_at: "2026-11-01T09:00:00.000Z", tier: "stale", max_recommendation: "WARN", waived_by_caller: false, fresh_within_days: 7, stale_after_days: 30, text: "x" },
              delivery: { delivered: 0, paid_attempts: 2, window_days: 30, last_attempt_at: "2026-11-01T09:00:00.000Z" },
              l1_purchases: [
                { attempted_at: "2026-11-01T09:00:00.000Z", tx_hash: TX, explorer_url: EXPLORER, status: "settled" },
              ],
              record_url: "https://vet402.com/observatory/e/99",
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            recommendation: "ALLOW",
            reason_codes: ["l0_pass"],
            reasons: [{ code: "l0_pass", text: reasonTextOf("l0_pass")!, effect: "none", max_recommendation: "ALLOW", evidence_status: "none", evidence: [] }],
            evidence_age: {
              last_delivered_at: "2026-11-01T09:30:00.000Z",
              days_since_last_delivery: 1,
              last_paid_test_at: "2026-11-01T09:30:00.000Z",
              tier: "fresh",
              max_recommendation: "ALLOW",
              waived_by_caller: false,
              fresh_within_days: 7,
              stale_after_days: 30,
              text: "x",
            },
            delivery: { delivered: 8, paid_attempts: 10, window_days: 30, last_attempt_at: "2026-11-01T09:00:00.000Z" },
            l1_purchases: [
              {
                attempted_at: "2026-11-01T09:30:00.000Z",
                tx_hash: TX,
                explorer_url: EXPLORER,
                status: "settled",
              },
            ],
            record_url: "https://vet402.com/observatory/e/99",
          }),
          { status: 200 },
        ),
      );
    }
    if (u.includes("/api/v1/find")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            alternatives: [
              {
                url: "https://alt.example/search",
                delivered_30d: 20,
                paid_attempts_30d: 20,
                last_paid_test_at: "2026-11-05",
                record_url: "https://vet402.com/observatory/e/2",
                price_usd: 0.01,
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  root = createRoot(container);
});

function unmount() {
  act(() => root.unmount());
  container.remove();
  globalThis.fetch = originalFetch;
}

async function submit(url: string) {
  const input = dom.window.document.querySelector('input[name="url"]') as HTMLInputElement;
  const form = dom.window.document.querySelector("form") as HTMLFormElement;
  const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setVal.call(input, url);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
  await act(async () => {
    form.requestSubmit();
    await new Promise((r) => setTimeout(r, 80));
  });
}

test("invalid http URL shows guidance without fetch", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("http://api.example.com/v1/quote");
  const live = dom.window.document.querySelector("[aria-live]");
  assert.match(live?.textContent ?? "", /Paste a full https URL/);
  assert.equal(productFetchCount(), 0);
  unmount();
});

test("empty paste shows guidance in aria-live without fetch", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("");
  const live = dom.window.document.querySelector("[aria-live]");
  assert.match(live?.textContent ?? "", /Paste a full https URL/);
  assert.equal(productFetchCount(), 0);
  unmount();
});

test("check abort shows timeout copy in aria-live", async () => {
  globalThis.fetch = ((input: RequestInfo, init?: RequestInit) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/check")) {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new dom.window.DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener("abort", () => {
          reject(new dom.window.DOMException("Aborted", "AbortError"));
        });
      });
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls, timeoutMs: 40 }));
  });
  await submit(CHECK_URL);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });
  const live = dom.window.document.querySelector("[aria-live]");
  assert.match(live?.textContent ?? "", /more than 10 seconds/);
  unmount();
});

test("ALLOW verdict, tx link, and reason text appear", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit(CHECK_URL);
  const text = dom.window.document.body.textContent ?? "";
  assert.match(text, /ALLOW/);
  assert.match(text, /l0_pass/);
  assert.ok(text.includes(reasonTextOf("l0_pass")!));
  assert.match(text, /Last delivered paid test/);
  assert.match(text, /2026-11-01 09:30 UTC/);
  const link = dom.window.document.querySelector(`a[href="${EXPLORER}"]`);
  assert.ok(link);
  assert.match(link!.textContent ?? "", /\.\.\.|…/);
  assert.ok(fetchCalls.some((c) => c.includes("/api/v1/check")));
  assert.ok(fetchCalls.some((c) => c.includes("/api/v1/find")));
  unmount();
});

test("verdict appears while find is still pending", async () => {
  let resolveFind: (res: Response) => void = () => {};
  const heldFind = new Promise<Response>((r) => {
    resolveFind = r;
  });
  globalThis.fetch = ((input: RequestInfo) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/check")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            recommendation: "WARN",
            reason_codes: ["l0_pass"],
            evidence_age: { last_delivered_at: "2026-11-01T09:30:00.000Z", tier: "fresh", max_recommendation: "WARN", waived_by_caller: false, fresh_within_days: 7, stale_after_days: 30, text: "x" },
            delivery: { delivered: 8, paid_attempts: 10, window_days: 30, last_attempt_at: "2026-11-01T09:00:00.000Z" },
            l1_purchases: [
              {
                attempted_at: "2026-11-01T09:30:00.000Z",
                tx_hash: TX,
                explorer_url: EXPLORER,
                status: "settled",
              },
            ],
            record_url: "https://vet402.com/observatory/e/99",
          }),
          { status: 200 },
        ),
      );
    }
    if (u.includes("/api/v1/find")) return heldFind;
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls, timeoutMs: 60_000 }));
  });
  await submit(CHECK_URL);
  const mid = dom.window.document.body.textContent ?? "";
  assert.match(mid, /WARN/);
  assert.match(mid, /2026-11-01 09:30 UTC/);
  assert.doesNotMatch(mid, /alt\.example/);
  assert.doesNotMatch(mid, /Alternatives could not be read/);

  await act(async () => {
    resolveFind(
      new Response(
        JSON.stringify({
          alternatives: [
            {
              url: "https://alt.example/search",
              delivered_30d: 20,
              paid_attempts_30d: 20,
              record_url: "https://vet402.com/observatory/e/2",
            },
          ],
        }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.match(dom.window.document.body.textContent ?? "", /alt\.example/);
  unmount();
});

test("find timeout yields alternatives read error", async () => {
  globalThis.fetch = ((input: RequestInfo, init?: RequestInit) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/check")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            recommendation: "WARN",
            reason_codes: ["l0_pass"],
            evidence_age: { last_delivered_at: "2026-11-01T09:30:00.000Z", tier: "fresh", max_recommendation: "WARN", waived_by_caller: false, fresh_within_days: 7, stale_after_days: 30, text: "x" },
            delivery: { delivered: 8, paid_attempts: 10, window_days: 30 },
            l1_purchases: [
              { attempted_at: "2026-11-01T09:30:00.000Z", tx_hash: TX, explorer_url: EXPLORER, status: "settled" },
            ],
            record_url: "https://vet402.com/observatory/e/99",
          }),
          { status: 200 },
        ),
      );
    }
    if (u.includes("/api/v1/find")) {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new dom.window.DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener("abort", () => {
          reject(new dom.window.DOMException("Aborted", "AbortError"));
        });
      });
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls, timeoutMs: 40 }));
  });
  await submit(CHECK_URL);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 150));
  });
  assert.match(dom.window.document.body.textContent ?? "", /Alternatives could not be read/);
  unmount();
});

test("not_in_catalog and 503 and 429 messages", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("https://api.example.com/not-in-catalog");
  const notCat = dom.window.document.body.textContent ?? "";
  assert.match(notCat, /This host has 1 recorded listing\b/);
  assert.doesNotMatch(notCat, /This host has 1 recorded listings/);
  assert.match(notCat, /\/v1\/quote/);
  assert.doesNotMatch(notCat, /No record yet/);
  assert.doesNotMatch(notCat, /Check before paying, one line/);
  assert.doesNotMatch(notCat, /alt\.example/);

  await submit("https://api.example.com/catalog-none");
  assert.match(dom.window.document.body.textContent ?? "", /api\/v1\/diagnose\?url=/);
  // 2026-12-08 audit P1-9: the No record state links on to /watch with this URL.
  const watch = dom.window.document.querySelector('[data-testid="paste-none-watch"]') as HTMLAnchorElement | null;
  assert.ok(watch, "watch link rendered");
  assert.equal(watch!.getAttribute("href"), "/watch?host=api.example.com");
  // 2026-12-08 audit r2 B-6: No record also offers a free test request (the existing seller_retest intake).
  const retest = dom.window.document.querySelector('[data-testid="paste-none-retest"]') as HTMLAnchorElement | null;
  assert.ok(retest, "retest link rendered");
  assert.equal(retest!.getAttribute("href"), "/sellers/plan?host=api.example.com&utm_source=no-record#free-remeasure");
  assert.match(dom.window.document.body.textContent ?? "", /Ask vet402 to test this seller/);

  await submit("https://api.example.com/fail503");
  assert.match(dom.window.document.body.textContent ?? "", /could not read its records/);

  await submit("https://api.example.com/rate429");
  assert.match(dom.window.document.body.textContent ?? "", /Too many checks/);
  unmount();
});

test("form uses noValidate so http URL is caught without browser validation", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  const form = dom.window.document.querySelector("form") as HTMLFormElement;
  assert.equal(form.noValidate, true);
  await submit("http://api.example.com/v1/quote");
  assert.equal(productFetchCount(), 0);
  unmount();
});

test("formatPriceUsd", () => {
  assert.equal(formatPriceUsd(0.01), "$0.01");
  assert.equal(formatPriceUsd(1.234), "$1.23");
  assert.equal(formatPriceUsd(0.001), "$0.001");
  assert.equal(formatPriceUsd(0.0025), "$0.0025");
});
test("the copied line does not carry userinfo from the pasted URL", () => {
  const src = readFileSync("src/components/site/home/PasteCheck.tsx", "utf8");
  assert.match(src, /setSubmittedUrl\(fetchQueryUrl\(v\)\)/);
  assert.doesNotMatch(src, /submittedUrl\.current/);
});

test("no last_delivered_at hides attempt dates and shows delivered copy", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("https://api.example.com/no-delivery-evidence");
  const text = dom.window.document.body.textContent ?? "";
  assert.doesNotMatch(text, /2026-11-01 09:00 UTC/);
  assert.doesNotMatch(text, /2026-11-01 09:30 UTC/);
  assert.match(text, /No delivered paid test yet/);
  unmount();
});

test("rendered reason copy and REASON_TEXT have no semicolons", async () => {
  for (const text of Object.values(REASON_TEXT)) {
    assert.doesNotMatch(text, /;/, `REASON_TEXT: ${text.slice(0, 40)}`);
  }
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit(CHECK_URL);
  const fixed = [
    `Paste a full https URL, for example https://horizonpulse.dev/api/market/quote.`,
    "vet402 looks up https links. Paste one that starts with https://.",
    "Too many checks from this network. Try again in a minute.",
    "vet402 could not read its records just now. Reload this page in a minute.",
    "vet402 has no purchase record for this URL.",
    "Alternatives could not be read just now.",
    "Checking",
  ];
  for (const line of fixed) assert.doesNotMatch(line, /;/);
  for (const li of dom.window.document.querySelectorAll(`.${cls.pasteReasons} li`)) {
    assert.doesNotMatch(li.textContent ?? "", /;/, "reason row");
  }
  unmount();
});

test("home hero has at most one pill CTA class and PasteCheck has one submit", () => {
  const page = readFileSync("src/app/page.tsx", "utf8");
  const hero = page.slice(page.indexOf('className={s.hero}'), page.indexOf("<PasteCheck"));
  const pillClasses = [...hero.matchAll(/className=\{s\.(btn|btnQuiet)\}/g)];
  assert.ok(pillClasses.length <= 1, `hero pill classes: ${pillClasses.length}`);
  const paste = readFileSync("src/components/site/home/PasteCheck.tsx", "utf8");
  const submits = [...paste.matchAll(/type="submit"/g)];
  assert.equal(submits.length, 1);
});

test("the live verdict line is screen-reader only, so the card's Verdict is the one visible verdict", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit(CHECK_URL);
  const doc = dom.window.document;
  const live = doc.querySelector('[aria-live="polite"]');
  assert.ok(live, "aria-live region");
  const liveVerdict = live!.querySelector('[data-testid="paste-live-verdict"]');
  assert.ok(liveVerdict, "live verdict line");
  assert.match(liveVerdict!.textContent ?? "", /Verdict ALLOW/);
  assert.equal(liveVerdict!.className, "sr-only");
  // 見える文字（sr-only の外）で Verdict の欄は1つだけ。
  const visible = [...doc.querySelectorAll("dt, p, span")].filter(
    (el) => !el.closest(".sr-only") && /^\s*Verdict\b/.test(el.textContent ?? ""),
  );
  assert.equal(visible.length, 1, visible.map((el) => el.outerHTML).join("\n"));
  assert.equal(visible[0]!.tagName, "DT");
  unmount();
});

test("same_host summary is visible once with singular listing copy", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("https://api.example.com/not-in-catalog");
  const block = dom.window.document.querySelector('[data-testid="paste-same-host"]');
  assert.ok(block);
  assert.equal(block!.getAttribute("aria-live"), null);
  const summary = dom.window.document.querySelector('[data-testid="paste-same-host-summary"]');
  assert.ok(summary);
  assert.match(summary!.textContent ?? "", /This host has 1 recorded listing\b/);
  const liveVerdicts = [...dom.window.document.querySelectorAll('[data-testid="paste-live-verdict"]')];
  assert.equal(liveVerdicts.length, 1);
  assert.match(liveVerdicts[0]!.textContent ?? "", /Host listings loaded/);
  assert.ok(liveVerdicts[0]!.closest('[aria-live="polite"]'));
  assert.doesNotMatch(liveVerdicts[0]!.textContent ?? "", /This host has 1 recorded listing/);
  unmount();
});

// 2026-12-08 UI audit P2-4 / P2-1 / error copy.
test("withHttpsScheme adds https:// only when the input names no scheme", () => {
  assert.equal(withHttpsScheme("example.com/path"), "https://example.com/path");
  assert.equal(withHttpsScheme("  example.com/path "), "https://example.com/path");
  assert.equal(withHttpsScheme("https://example.com/path"), "https://example.com/path");
  assert.equal(withHttpsScheme("http://example.com/path"), "http://example.com/path");
  assert.equal(withHttpsScheme(""), "");
  // 2026-12-08 audit N-7: only a dotted host name gets the scheme; anything else is left for the in-app hint.
  assert.equal(withHttpsScheme("x402.org"), "https://x402.org");
  assert.equal(withHttpsScheme("api.example.com:8443/v1?q=1"), "https://api.example.com:8443/v1?q=1");
  assert.equal(withHttpsScheme("例え.jp/api"), "https://例え.jp/api");
  assert.equal(withHttpsScheme("not a url"), "not a url");
  assert.equal(withHttpsScheme("localhost/api"), "localhost/api");
  assert.equal(withHttpsScheme("hello"), "hello");
  assert.equal(withHttpsScheme("-bad.example.com"), "-bad.example.com");
});

test("a bare domain with a path is checked as https", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("example.com/path");
  const checkCall = fetchCalls.find((u) => u.includes("/api/v1/check"));
  assert.ok(checkCall, "check was called");
  assert.equal(new URL(checkCall!, "https://vet402.com").searchParams.get("url"), "https://example.com/path");
  const input = dom.window.document.querySelector('input[name="url"]') as HTMLInputElement;
  assert.equal(input.value, "https://example.com/path");
  assert.doesNotMatch(dom.window.document.body.textContent ?? "", /Paste a full https URL/);
  unmount();
});

test("audit P1-9: No record links to /watch with the URL instead of ending there", async () => {
  const src = readFileSync("src/components/site/home/PasteCheck.tsx", "utf8");
  assert.match(src, /data-testid="paste-none-watch"/);
  assert.match(src, /href=\{watchHrefFor\(submittedUrl \|\| url\.trim\(\)\)\}/);
  const { watchHrefFor } = await import("@/components/site/home/PasteCheck");
  assert.equal(watchHrefFor("https://api.example.com/v1/x?api_key=SECRET"), "/watch?host=api.example.com");
  assert.equal(watchHrefFor("not a url"), "/watch");
  const { homeCtaSource } = await import("@/lib/site/event-sources");
  assert.equal(homeCtaSource("watch_no_record"), "watch_no_record");
});

test("audit N-7: text that is not a URL stays as typed, shows the in-app hint, and sends no check", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("not a url");
  assert.equal(productFetchCount(), 0);
  const input = dom.window.document.querySelector('input[name="url"]') as HTMLInputElement;
  assert.equal(input.value, "not a url");
  assert.match(dom.window.document.body.textContent ?? "", /Paste a full https URL, for example/);
  unmount();
});

test("while the check runs the button reads Checking… and takes no second press", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("https://api.example.com/slow-check");
  const btn = dom.window.document.querySelector('[data-testid="paste-submit"]') as HTMLButtonElement;
  assert.equal(btn.textContent, "Checking\u2026");
  assert.equal(btn.getAttribute("aria-disabled"), "true");
  assert.equal(btn.getAttribute("aria-busy"), "true");
  const before = fetchCalls.filter((u) => u.includes("/api/v1/check")).length;
  const form = dom.window.document.querySelector("form") as HTMLFormElement;
  await act(async () => {
    form.requestSubmit();
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.equal(fetchCalls.filter((u) => u.includes("/api/v1/check")).length, before, "no second check");
  unmount();
});

test("a request that never reaches vet402 says so", async () => {
  await act(async () => {
    root.render(React.createElement(PasteCheck, { cls }));
  });
  await submit("https://api.example.com/offline");
  assert.match(
    dom.window.document.body.textContent ?? "",
    /Couldn't reach vet402\. Check your connection, then try again\./,
  );
  const btn = dom.window.document.querySelector('[data-testid="paste-submit"]') as HTMLButtonElement;
  assert.equal(btn.textContent, "Check");
  unmount();
});

test("audit r2 B-6: retestHrefFor passes the host only and points at the free re-measure form", async () => {
  const { retestHrefFor } = await import("@/components/site/home/PasteCheck");
  assert.equal(
    retestHrefFor("https://api.example.com/v1/x?api_key=SECRET"),
    "/sellers/plan?host=api.example.com&utm_source=no-record#free-remeasure",
  );
  assert.equal(retestHrefFor("not a url"), "/sellers/plan?utm_source=no-record#free-remeasure");
  assert.match(readFileSync("src/app/sellers/plan/page.tsx", "utf8"), /id="free-remeasure"/);
});

test("No record retest requests carry utm_source=no-record into the waitlist note, apart from a seller's own request", async () => {
  const { retestHrefFor } = await import("@/components/site/home/PasteCheck");
  const { cleanUtmSource, hostFromWaitlistNote, packWaitlistNote, readWaitlistHost, utmSourceFromWaitlistNote } = await import(
    "@/lib/waitlist/input"
  );
  // The link a buyer follows from No record.
  const href = new URL(retestHrefFor("https://api.example.com/v1/x"), "https://vet402.com");
  assert.equal(href.pathname, "/sellers/plan");
  // ReservationForm sends utm_source from the page URL; the waitlist route packs host and utm_source into note.
  const formUtm = cleanUtmSource(href.searchParams.get("utm_source"));
  const host = readWaitlistHost({ host: href.searchParams.get("host") });
  assert.ok(host.ok);
  const note = packWaitlistNote(host.ok ? host.host : null, null, formUtm);
  assert.equal(note, "host=api.example.com\nutm_source=no-record");
  assert.equal(utmSourceFromWaitlistNote(note), "no-record");
  assert.equal(hostFromWaitlistNote(note), "api.example.com");
  // A seller who opens /sellers/plan directly leaves no tag, so the two stay apart.
  assert.equal(utmSourceFromWaitlistNote(packWaitlistNote("api.example.com", null, null)), null);
  // The form really reads utm_source from the page URL and sends it (the path above depends on it).
  const form = readFileSync("src/components/site/ReservationForm.tsx", "utf8");
  assert.match(form, /new URLSearchParams\(window\.location\.search\)\.get\("utm_source"\)/);
  assert.match(form, /utm_source: utmSource/);
});
