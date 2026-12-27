// lp-home-a.r2 + low fixes: HomeTryJob rejects credential leaks and unknown verdicts (rendered, not source-only).
import "./helpers/css-module-stub";
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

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
let HomeTryJob: typeof import("@/components/site/home/HomeTryJob").HomeTryJob;

const s: Record<string, string> = new Proxy(
  {},
  { get: (_t, key) => (typeof key === "string" ? key : undefined) },
) as Record<string, string>;

function leakedAttrs(root: ParentNode): string {
  const parts: string[] = [];
  for (const el of root.querySelectorAll("*")) {
    if (el.id === "lp-paste-url") continue;
    parts.push(el.getAttribute("title") ?? "", el.getAttribute("aria-label") ?? "", el.getAttribute("href") ?? "");
    for (const node of el.childNodes) {
      if (node.nodeType === 3) parts.push(node.textContent ?? "");
    }
  }
  return parts.join("\n");
}

before(async () => {
  React = await import("react");
  act = React.act;
  ({ createRoot } = await import("react-dom/client"));
  ({ HomeTryJob } = await import("@/components/site/home/HomeTryJob"));
});

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let fetchCalls: string[];
let originalFetch: typeof fetch;

const productFetchCount = () => fetchCalls.filter((u) => !u.includes("/api/v1/site-events")).length;

beforeEach(() => {
  fetchCalls = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo) => {
    fetchCalls.push(String(input));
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

async function submit(value: string) {
  const input = dom.window.document.querySelector("#lp-paste-url") as HTMLInputElement;
  const form = dom.window.document.querySelector('form[role="search"]') as HTMLFormElement;
  const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setVal.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });
  await act(async () => {
    form.requestSubmit();
    await new Promise((r) => setTimeout(r, 100));
  });
}

test("unparseable credential URL is rejected without find or check and without echoing the secret", async () => {
  await act(async () => {
    root.render(React.createElement(HomeTryJob, { s, latest: null }));
  });
  await submit("https://alice:secret@seller.example/v1 more");
  const live = dom.window.document.querySelector("[aria-live]");
  assert.match(live?.textContent ?? "", /That URL can't be checked/);
  assert.doesNotMatch(live?.textContent ?? "", /secret/);
  assert.doesNotMatch(leakedAttrs(dom.window.document.body), /alice|secret/);
  const input = dom.window.document.querySelector("#lp-paste-url") as HTMLInputElement;
  assert.match(input.value, /alice:secret@/);
  assert.equal(productFetchCount(), 0);
  unmount();
});

test("parseable credential URL sends check without userinfo in the query", async () => {
  globalThis.fetch = ((input: RequestInfo) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/check?")) {
      return Promise.resolve(
        new Response(JSON.stringify({ recommendation: "ALLOW", delivery: { paid_attempts: 1, delivered: 1 } }), {
          status: 200,
        }),
      );
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  await act(async () => {
    root.render(React.createElement(HomeTryJob, { s, latest: null }));
  });
  await submit("https://alice:secret@seller.example/v1");
  await act(async () => {
    await new Promise((r) => setTimeout(r, 150));
  });
  const check = fetchCalls.find((u) => u.includes("/api/v1/check?"));
  assert.ok(check);
  assert.doesNotMatch(check, /alice|secret/);
  assert.match(check, /seller\.example/);
  assert.doesNotMatch(dom.window.document.body.textContent ?? "", /alice|secret/);
  assert.doesNotMatch(leakedAttrs(dom.window.document.body), /alice|secret/);
  const input = dom.window.document.querySelector("#lp-paste-url") as HTMLInputElement;
  assert.doesNotMatch(input.value, /alice|secret/);
  assert.match(input.value, /seller\.example/);
  unmount();
});

test("find alternatives strip userinfo from shown URLs and check queries", async () => {
  globalThis.fetch = ((input: RequestInfo) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/find?")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            alternatives: [
              {
                url: "https://alice:secret@seller.example/v1",
                delivered_30d: 1,
                paid_attempts_30d: 1,
              },
              {
                url: "https://bob:pass@other.example/path",
                delivered_30d: 1,
                paid_attempts_30d: 1,
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (u.includes("/api/v1/check?")) {
      return Promise.resolve(
        new Response(JSON.stringify({ recommendation: "BLOCK", reasons: [{ code: "x", text: "blocked" }] }), {
          status: 200,
        }),
      );
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  await act(async () => {
    root.render(React.createElement(HomeTryJob, { s, latest: null }));
  });
  await submit("weather");
  await act(async () => {
    await new Promise((r) => setTimeout(r, 200));
  });
  for (const u of fetchCalls.filter((x) => x.includes("/api/v1/check?"))) {
    assert.doesNotMatch(u, /alice|secret|bob|pass/);
  }
  const body = dom.window.document.body.textContent ?? "";
  assert.doesNotMatch(body, /alice|secret|bob|pass/);
  assert.doesNotMatch(leakedAttrs(dom.window.document.body), /alice|secret|bob|pass/);
  assert.match(body, /seller\.example/);
  unmount();
});

test("unknown recommendation shows the none verdict copy instead of unpaid", async () => {
  globalThis.fetch = ((input: RequestInfo) => {
    const u = String(input);
    fetchCalls.push(u);
    if (u.includes("/api/v1/check?")) {
      return Promise.resolve(new Response(JSON.stringify({ recommendation: "REVIEW" }), { status: 200 }));
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  await act(async () => {
    root.render(React.createElement(HomeTryJob, { s, latest: null }));
  });
  await submit("https://seller.example/v1");
  await act(async () => {
    await new Promise((r) => setTimeout(r, 150));
  });
  const body = dom.window.document.body.textContent ?? "";
  assert.match(body, /This answer did not include ALLOW, WARN, or BLOCK/);
  assert.doesNotMatch(body, /vet402 has not paid this one yet/);
  unmount();
});

test("record links omit /api path and upper-case .CSV downloads", async () => {
  const cases = [
    { record_url: "https://vet402.com/api", expectLink: false },
    { record_url: "https://vet402.com/export.CSV", expectLink: false },
    { record_url: "https://vet402.com/sellers/example", expectLink: true },
  ];
  for (const { record_url, expectLink } of cases) {
    fetchCalls = [];
    globalThis.fetch = ((input: RequestInfo) => {
      const u = String(input);
      fetchCalls.push(u);
      if (u.includes("/api/v1/check?")) {
        return Promise.resolve(
          new Response(JSON.stringify({ recommendation: "ALLOW", record_url, delivery: { paid_attempts: 1, delivered: 1 } }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as typeof fetch;

    await act(async () => {
      root.render(React.createElement(HomeTryJob, { s, latest: null }));
    });
    await submit("https://seller.example/v1");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
    });
    const see = [...dom.window.document.querySelectorAll("a")].some((a) => /see the record/i.test(a.textContent ?? ""));
    assert.equal(see, expectLink, record_url);
    unmount();
    container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    root = createRoot(container);
  }
});