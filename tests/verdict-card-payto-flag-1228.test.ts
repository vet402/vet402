// 受取先が制裁の名簿にある時（pay_to_flags）、判定の語が ALLOW でも、カードは「払わない」の一手を出す（2026-12-28）。
// ホームの貼り付け欄と /check・記録の頁のカードを、どちらも実際に描いて確かめる。
import "./helpers/css-module-stub";
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { PAY_TO_FLAG_STEP } from "@/lib/decision/verdict-next-step";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "https://vet402.com/", pretendToBeVisual: true });
const g = globalThis as unknown as Record<string, unknown>;
for (const k of ["document", "HTMLElement", "Node", "Event", "MouseEvent"]) g[k] = (dom.window as unknown as Record<string, unknown>)[k];
g.window = g.self = dom.window;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof import("react");
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  React = await import("react");
  ({ createRoot } = await import("react-dom/client"));
});

const body = (recommendation: "ALLOW" | "WARN" | "BLOCK", flags?: unknown[]) => ({
  recommendation,
  reason_codes: ["l0_pass"],
  reasons: [],
  canonical_url: "https://api.example.com/v1/quote",
  as_of: "2026-12-28T00:00:00.000Z",
  evidence_age: { last_delivered_at: "2026-12-27T09:30:00.000Z", days_since_last_delivery: 1, last_paid_test_at: "2026-12-27T09:30:00.000Z", tier: "fresh" },
  delivery: { delivered: 8, paid_attempts: 10, window_days: 30, last_attempt_at: "2026-12-27T09:30:00.000Z" },
  l1_purchases: [],
  record_url: "https://vet402.com/observatory/e/99",
  ...(flags ? { pay_to_flags: flags } : {}),
});
const FLAG = { list: "ofac_sdn", pay_to: `0x${"ab".repeat(20)}`, address: `0x${"ab".repeat(20)}` };

/** 描いて、go を済ませた後の「次の一手」の文と、カード全体の文。 */
async function draw(which: "home" | "check", answer: object): Promise<{ step: string | null; text: string }> {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo) =>
    String(input).includes("/api/v1/check") ? Response.json(answer) : Response.json(String(input).includes("/api/v1/find") ? { alternatives: [] } : {})) as typeof fetch;
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => React.act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  try {
    const node =
      which === "home"
        ? React.createElement((await import("@/components/site/home/PasteCheck")).PasteCheck, { cls: {} })
        : React.createElement((await import("@/components/site/verdict/SellerVerdictCard")).SellerVerdictCard, { host: "api.example.com", listingUrl: "https://api.example.com/v1/quote" });
    await React.act(async () => root.render(node));
    if (which === "home") {
      const example = container.querySelector<HTMLButtonElement>('[data-testid="paste-try-example"]');
      assert.ok(example);
      await React.act(async () => example.click());
    }
    await settle();
    return { step: container.querySelector('[data-testid="verdict-next-step"]')?.textContent ?? null, text: container.textContent ?? "" };
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
    globalThis.fetch = real;
  }
}

for (const which of ["home", "check"] as const) {
  test(`${which}: 印があれば判定の語によらず「払わない」。「払ってよい」の文は残らない`, async () => {
    for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
      const { step, text } = await draw(which, body(rec, [FLAG]));
      assert.equal(step, PAY_TO_FLAG_STEP, rec);
      assert.ok(text.includes(rec), "判定の語は変えない");
      assert.doesNotMatch(text, /Pay only if/);
    }
  });

  test(`${which}: 印が無い・空なら、いままでどおり`, async () => {
    for (const flags of [undefined, []]) {
      const { step, text } = await draw(which, body("ALLOW", flags));
      assert.ok(!text.includes(PAY_TO_FLAG_STEP));
      if (which === "home") assert.match(step ?? "", /^Pay only if what you are about to send matches/);
      else assert.equal(step, null);
    }
  });
}
