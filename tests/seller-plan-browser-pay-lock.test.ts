// After a payment POST that may have charged, the page must not ask for another signature.
// Run: env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/seller-plan-browser-pay-lock.test.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { SELLER_PLAN_PAY_TO, SELLER_PLAN_TIER_99 } from "@/lib/billing/seller-plan-terms";
import { payer } from "./helpers/pro-usdc-fakes";

const HOST = "shop.example";
const PROOF = "ab".repeat(32);

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://vet402.com/sellers/plan?host=shop.example",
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
g.sessionStorage = dom.window.sessionStorage;
g.IS_REACT_ACT_ENVIRONMENT = true;

let React: typeof import("react");
let createRoot: typeof import("react-dom/client").createRoot;
let SellerPlanBrowserPay: typeof import("@/components/sellers/SellerPlanBrowserPay").default;
const realFetch = globalThis.fetch;

before(async () => {
  React = await import("react");
  ({ createRoot } = await import("react-dom/client"));
  ({ default: SellerPlanBrowserPay } = await import("@/components/sellers/SellerPlanBrowserPay"));
});

after(() => {
  globalThis.fetch = realFetch;
});

function matchingQuote402() {
  return {
    x402Version: 2 as const,
    accepts: [
      {
        scheme: "exact" as const,
        network: "eip155:8453",
        amount: SELLER_PLAN_TIER_99.amountAtomic,
        asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        payTo: SELLER_PLAN_PAY_TO,
        maxTimeoutSeconds: 120,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
}

function buttons(root: ParentNode): HTMLButtonElement[] {
  return [...root.querySelectorAll("button")] as HTMLButtonElement[];
}

function buttonNamed(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return buttons(root).find((b) => (b.textContent ?? "").includes(label));
}

async function waitFor(pred: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (pred()) return;
    await React.act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function mountPay(payBody: Record<string, unknown>, payStatus: number) {
  let signCalls = 0;
  dom.window.sessionStorage.clear();
  dom.window.sessionStorage.setItem(`vet402:seller-plan:proof:${HOST}`, PROOF);
  (dom.window as unknown as { ethereum?: unknown }).ethereum = {
    request: async (args: { method: string }) => {
      if (args.method === "eth_requestAccounts") return [payer.address];
      if (args.method === "eth_chainId") return "0x2105";
      if (args.method === "eth_signTypedData_v4") {
        signCalls += 1;
        return `0x${"ab".repeat(65)}`;
      }
      throw new Error(`unexpected ${args.method}`);
    },
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/api/v1/site-events")) return new Response(null, { status: 204 });
    if (method === "GET" && url.includes("/api/v1/billing/seller-plan")) {
      return Response.json({ host: HOST, active: false });
    }
    if (method === "POST" && url.includes("/api/v1/billing/seller-plan")) {
      const headers = new Headers(init?.headers);
      if (headers.get("PAYMENT-SIGNATURE")) {
        return Response.json(payBody, { status: payStatus });
      }
      return Response.json(matchingQuote402(), { status: 402 });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(React.createElement(SellerPlanBrowserPay, { host: HOST }));
  });
  await waitFor(() => Boolean(buttonNamed(host, "Connect wallet")), "connect button");
  await React.act(async () => {
    buttonNamed(host, "Connect wallet")!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
  await waitFor(() => {
    const sign = buttonNamed(host, "Sign payment on Base");
    return Boolean(sign && !sign.disabled);
  }, "enabled sign button");
  await React.act(async () => {
    buttonNamed(host, "Sign payment on Base")!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
  await waitFor(() => signCalls === 1, "first signature");
  await waitFor(() => {
    const sign = buttonNamed(host, "Sign payment on Base");
    return !sign || sign.disabled;
  }, "sign button locked after charged-looking response");
  return {
    host,
    signCalls: () => signCalls,
    clickSignAgain: async () => {
      const sign = buttonNamed(host, "Sign payment on Base");
      if (sign && !sign.disabled) {
        await React.act(async () => {
          sign.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
        });
      }
    },
    done: async () => {
      await React.act(async () => root.unmount());
      host.remove();
    },
  };
}

const cases: { name: string; status: number; body: Record<string, unknown> }[] = [
  { name: "charged true", status: 503, body: { charged: true, error: "seller_plan_pending" } },
  { name: "charged unknown", status: 503, body: { charged: "unknown" } },
  { name: "seller_plan_pending", status: 503, body: { error: "seller_plan_pending" } },
];

for (const c of cases) {
  test(`pp10 medium: ${c.name} disables signing and does not call eth_signTypedData_v4 again`, async () => {
    const ui = await mountPay(c.body, c.status);
    try {
      const sign = buttonNamed(ui.host, "Sign payment on Base");
      assert.ok(!sign || sign.disabled, "sign button stays disabled");
      assert.ok(buttonNamed(ui.host, "Check status"), "only a status check remains");
      await ui.clickSignAgain();
      await React.act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      assert.equal(ui.signCalls(), 1);
    } finally {
      await ui.done();
    }
  });
}
