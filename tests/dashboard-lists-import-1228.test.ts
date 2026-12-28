// 名簿の画面: CSV で保存できなかった行を、飛ばした行と分けて知らせる。
import "./helpers/css-module-stub";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://vet402.com/dashboard/lists", pretendToBeVisual: true });
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
g.HTMLElement = dom.window.HTMLElement;
g.Node = dom.window.Node;
g.IS_REACT_ACT_ENVIRONMENT = true;
const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  dom.window.close();
});

async function importCsv(answer: unknown) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: Page } = await import("@/app/dashboard/lists/page");
  globalThis.fetch = async (_url, init) => Response.json(init?.method === "PUT" ? answer : { entries: [] });
  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  const settle = () => React.act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  await React.act(async () => root.render(React.createElement(Page)));
  await settle();
  const area = container.querySelector("textarea")!;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(area, "wallet,list_type");
    area.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await React.act(async () => void area.closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
  await settle();
  const seen = {
    alert: container.querySelector('[role="alert"]')?.textContent ?? null,
    message: container.querySelector("form p.text-emerald-700")?.textContent ?? null,
    csv: area.value,
  };
  await React.act(async () => root.unmount());
  return seen;
}

test("保存できなかった行は番号つきで知らせ、CSV を残し、飛ばした行に入れない", async () => {
  const seen = await importCsv({ imported: 1, skipped: 2, skipped_lines: [3, 5], not_saved: 1, not_saved_lines: [3] });
  assert.equal(seen.alert, "Not saved: 1. Lines: 3. Import those lines again.");
  assert.equal(seen.message, "Imported 1. Skipped 1 (invalid). Lines: 5.");
  assert.equal(seen.csv, "wallet,list_type");
});

test("全部保存できたら件数だけを出し、CSV を空にする", async () => {
  const seen = await importCsv({ imported: 2, skipped: 0, skipped_lines: [], not_saved: 0, not_saved_lines: [] });
  assert.deepEqual(seen, { alert: null, message: "Imported 2.", csv: "" });
});
