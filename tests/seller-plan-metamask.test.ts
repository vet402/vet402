// 売り手枠の支払いを、MetaMask と同じ規則の財布の代役で通す（承認ページと同じ穴の横展開・2026-12-23）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey } from "viem/accounts";
import { metamaskLikeWallet } from "./helpers/metamask-wallet";
import { ethEnsureChain, walletErrorText } from "../src/lib/wallet/eip1193";
import {
  baseChainGateMessage,
  runSellerPlanBrowserPay,
  sellerPlanCodeIsContractWallet,
  sellerPlanPayRefusalMessage,
  sellerPlanWalletErrorMessage,
} from "../src/lib/billing/seller-plan-browser";
import { SELLER_PLAN_PAY_TO } from "../src/lib/billing/seller-plan-terms";
import { checkSignature, type BasePaymentPayload } from "../src/lib/x402/base-usdc";

const AMOUNT = "99000000";
const quote = {
  x402Version: 2,
  resource: { url: "https://vet402.com/api/v1/billing/seller-plan?host=shop.example" },
  accepts: [{ scheme: "exact", network: "eip155:8453", amount: AMOUNT, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: SELLER_PLAN_PAY_TO, maxTimeoutSeconds: 120, extra: { name: "USD Coin", version: "2" } }],
};

async function pay(serverSec: number) {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true });
  const moved = await ethEnsureChain(w.eth, 8453);
  assert.deepEqual(moved, { ok: true, chainId: 8453 });
  let header = "";
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (init?.method === "GET") return Response.json({ host: "shop.example", active: false });
    const sent = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
    if (sent) {
      header = sent;
      return Response.json({ ok: true, charged: true, period_end: "2099-01-01T00:00:00.000Z" });
    }
    return Response.json(quote, { status: 402, headers: { date: new Date(serverSec * 1000).toUTCString() } });
  }) as unknown as typeof fetch;
  const result = await runSellerPlanBrowserPay({ host: "shop.example", account: w.addresses[0]!, phase: "proven", displayAtomic: AMOUNT, eth: w.eth, fetchImpl });
  assert.equal(result.kind, "settled");
  return JSON.parse(Buffer.from(header, "base64").toString("utf8")) as BasePaymentPayload;
}

test("the seller plan payment is dated by the server's clock, so a device clock that is off still pays", async () => {
  const serverSec = Math.floor(Date.now() / 1000) + 900; // the device is 15 minutes slow
  const payment = await pay(serverSec);
  assert.equal(await checkSignature(payment), true);
  assert.equal(Number((payment.payload.authorization as { validBefore: string }).validBefore), serverSec + 120);
});

test("each wallet failure on the seller plan page has its own sentence", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true });
  const wrongChain = await w.eth
    .request({ method: "eth_signTypedData_v4", params: [w.addresses[0], JSON.stringify({ types: { EIP712Domain: [] }, primaryType: "X", domain: { chainId: 8453 }, message: {} })] })
    .then(() => null, (e: unknown) => e);
  assert.match(String((wrongChain as Error).message), /must match the active chainId/);
  const texts = [{ code: 4001 }, { code: -32002 }, { code: 4100 }, wrongChain, new Error("Ledger device: locked")].map(sellerPlanWalletErrorMessage);
  assert.equal(new Set(texts).size, 5);
  for (const t of [...texts, baseChainGateMessage(null)!, sellerPlanPayRefusalMessage({ error: "valid_before_too_soon", charged: false })]) {
    assert.doesNotMatch(t, /\b(we|our|us)\b|;|[\u2013\u2014]|,\s*not\b/i, t);
  }
  assert.match(texts[4]!, /Ledger device: locked/);
  assert.equal(walletErrorText(new Error(`a\n\n${"b".repeat(500)}`))!.length <= 143, true);
});

test("a contract wallet is stopped before signing and an EIP-7702 account is left to the server", () => {
  assert.equal(sellerPlanCodeIsContractWallet("0x6080604052"), true);
  assert.equal(sellerPlanCodeIsContractWallet(`0xef0100${"ab".repeat(20)}`), false);
  for (const c of ["0x", null, undefined, "nope"]) assert.equal(sellerPlanCodeIsContractWallet(c), false);
});

test("the seller plan page follows the wallet: another account from the page and from inside the wallet", async () => {
  await import("./helpers/approve-page"); // jsdom globals
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: SellerPlanBrowserPay } = await import("../src/components/sellers/SellerPlanBrowserPay");
  const g = globalThis as unknown as { window: Window & { ethereum?: unknown }; sessionStorage?: Storage };
  const w = metamaskLikeWallet({ keys: [generatePrivateKey(), generatePrivateKey()] });
  g.window.ethereum = w.eth;
  g.sessionStorage = g.window.sessionStorage;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({}, { status: 404 })) as typeof fetch;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const settle = () => React.act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  const press = async (label: string) => {
    const b = [...host.querySelectorAll("button")].find((x) => x.textContent === label);
    assert.ok(b && !b.disabled, label);
    await React.act(async () => b.click());
    await settle();
  };
  try {
    await React.act(async () => root.render(React.createElement(SellerPlanBrowserPay, { host: "shop.example" })));
    await press("Connect wallet");
    assert.ok(host.textContent?.includes(w.addresses[0]!));
    await press("Use another account");
    assert.ok(host.textContent?.includes(w.addresses[1]!));
    await React.act(async () => w.selectAccount(0));
    assert.ok(host.textContent?.includes(w.addresses[0]!));
    await React.act(async () => w.disconnect());
    assert.ok([...host.querySelectorAll("button")].some((x) => x.textContent === "Connect wallet"));
  } finally {
    await React.act(async () => root.unmount());
    assert.equal(w.listenerCount(), 0);
    globalThis.fetch = realFetch;
  }
});
