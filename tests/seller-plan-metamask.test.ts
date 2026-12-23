// 売り手枠の支払いを、MetaMask と同じ規則の財布の代役で通す（承認ページと同じ穴の横展開・2026-12-23）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey } from "viem/accounts";
import { announceWallets, metamaskLikeWallet, type AnnouncedWallet } from "./helpers/metamask-wallet";
import { ethEnsureChain, walletErrorText } from "../src/lib/wallet/eip1193";
import {
  SELLER_PLAN_CONTRACT_WALLET_MESSAGE,
  SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE,
  baseChainGateMessage,
  runSellerPlanBrowserPay,
  sellerPlanBrowserRememberProof,
  sellerPlanPayResponseDefiniteRefusal,
  signSellerPlanPayment,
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

/** 売り手枠のページを本物の部品のまま jsdom に描く。証明は済み。支払いの POST の答えは payAnswer。 */
async function openSellerPage(wallet: ReturnType<typeof metamaskLikeWallet> | null, announced: AnnouncedWallet[] = [], payAnswer: () => Response = () => Response.json({ ok: true, charged: true, period_end: "2099-01-01T00:00:00.000Z" })) {
  await import("./helpers/approve-page"); // jsdom globals
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: SellerPlanBrowserPay } = await import("../src/components/sellers/SellerPlanBrowserPay");
  const g = globalThis as unknown as { window: Window & { ethereum?: unknown }; sessionStorage?: Storage };
  if (wallet) g.window.ethereum = wallet.eth;
  else delete g.window.ethereum;
  const stopAnnouncing = announceWallets(g.window as unknown as typeof globalThis, announced);
  g.sessionStorage = g.window.sessionStorage;
  sellerPlanBrowserRememberProof("shop.example", "proof-token", g.window.sessionStorage);
  const realFetch = globalThis.fetch;
  const payments: BasePaymentPayload[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("/billing/seller-plan")) return new Response(null, { status: 204 });
    if ((init?.method ?? "GET") === "GET") return Response.json({ host: "shop.example", active: false });
    const sent = new Headers(init?.headers).get("PAYMENT-SIGNATURE");
    if (!sent) return Response.json(quote, { status: 402 });
    payments.push(JSON.parse(Buffer.from(sent, "base64").toString("utf8")));
    return payAnswer();
  }) as typeof fetch;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const act = (fn: () => void) => React.act(async () => fn());
  const button = (label: string) => [...host.querySelectorAll("button")].find((x) => x.textContent === label) ?? null;
  const text = () => host.textContent ?? "";
  const until = async (pred: () => boolean, label: string) => {
    for (let i = 0; i < 300; i++) {
      if (pred()) return;
      await React.act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    }
    assert.fail(`timed out waiting for ${label}. The page says: ${text()}`);
  };
  const press = async (label: string) => {
    await until(() => button(label)?.disabled === false, label);
    await act(() => button(label)!.click());
    await until(() => [...host.querySelectorAll("button")].some((b) => !b.disabled), "the press to finish");
  };
  await act(() => root.render(React.createElement(SellerPlanBrowserPay, { host: "shop.example" })));
  const close = async () => {
    await act(() => root.unmount());
    host.remove();
    stopAnnouncing();
    globalThis.fetch = realFetch;
  };
  return { act, button, text, until, press, close, payments };
}

test("the seller plan page follows the wallet: another account from the page and from inside the wallet", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey(), generatePrivateKey()] });
  const p = await openSellerPage(w);
  try {
    await p.press("Connect wallet");
    await p.until(() => p.text().includes(w.addresses[0]!), "first account");
    await p.press("Use another account");
    await p.until(() => p.text().includes(w.addresses[1]!), "second account");
    await p.act(() => w.selectAccount(0));
    assert.ok(p.text().includes(w.addresses[0]!));
    await p.act(() => w.disconnect());
    assert.ok(p.button("Connect wallet"));
  } finally {
    await p.close();
    assert.equal(w.listenerCount(), 0);
  }
});

test("seller plan, two wallets: the picked one gets every request, the other gets none", async () => {
  const other = metamaskLikeWallet({ keys: [generatePrivateKey()] });
  const metamask = metamaskLikeWallet({ keys: [generatePrivateKey()] });
  const p = await openSellerPage(other, [{ name: "Other Wallet", eth: other.eth }, { name: "MetaMask", eth: metamask.eth }]);
  try {
    assert.equal(p.button("Connect wallet"), null);
    await p.press("Connect MetaMask");
    await p.press("Sign payment on Base");
    await p.until(() => p.payments.length === 1, "payment");
    assert.equal(await checkSignature(p.payments[0]!), true);
    assert.equal((p.payments[0]!.payload.authorization as { from: string }).from.toLowerCase(), metamask.addresses[0]);
    assert.deepEqual(metamask.windows, ["connect", "network", "signature"]);
    assert.deepEqual(other.calls, []);
    await p.press("Use another wallet");
    assert.equal(metamask.listenerCount(), 0);
    await p.press("Connect Other Wallet");
    await p.until(() => p.text().includes(other.addresses[0]!), "the other wallet");
  } finally {
    await p.close();
  }
});

test("seller plan: a contract wallet is stopped on the page before any signature", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], code: "0x6080604052" });
  const p = await openSellerPage(w);
  try {
    await p.press("Connect wallet");
    await p.press("Sign payment on Base");
    await p.until(() => /smart contract wallet/.test(p.text()), "the reason");
    assert.ok(!w.calls.includes("eth_signTypedData_v4"));
    assert.equal(p.payments.length, 0);
  } finally {
    await p.close();
  }
});

test("seller plan: a declined switch asks for no signature", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], decline: (x) => x === "network" });
  const p = await openSellerPage(w);
  try {
    await p.press("Connect wallet");
    await p.press("Sign payment on Base");
    await p.until(() => /stayed on chain id 1/.test(p.text()), "the reason");
    assert.ok(!w.calls.includes("eth_signTypedData_v4"));
  } finally {
    await p.close();
  }
});

test("seller plan: an account changed while the switch window is open is not asked to sign for the old one", async () => {
  const ref: { w?: ReturnType<typeof metamaskLikeWallet> } = {};
  let changed = false;
  const w = metamaskLikeWallet({
    keys: [generatePrivateKey(), generatePrivateKey()],
    onRequest: (m) => {
      if (m !== "wallet_switchEthereumChain" || changed) return;
      changed = true;
      ref.w!.selectAccount(1);
    },
  });
  ref.w = w;
  const p = await openSellerPage(w);
  try {
    await p.press("Connect wallet");
    await p.press("Sign payment on Base");
    await p.until(() => /account changed in the wallet/.test(p.text()), "the reason");
    assert.ok(!w.calls.includes("eth_signTypedData_v4"));
    assert.ok(p.text().includes(w.addresses[1]!));
    await p.press("Sign payment on Base");
    await p.until(() => p.payments.length === 1, "payment");
    assert.equal((p.payments[0]!.payload.authorization as { from: string }).from.toLowerCase(), w.addresses[1]);
  } finally {
    await p.close();
  }
});

test("seller plan: the message of a held payment stays when the person picks another account, and after a failed connect", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey(), generatePrivateKey()], decline: (x) => x === "connect" && declineConnect });
  let declineConnect = false;
  const p = await openSellerPage(w, [], () => new Response("", { status: 500 }));
  try {
    await p.press("Connect wallet");
    await p.press("Sign payment on Base");
    await p.until(() => p.text().includes(SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE), "held");
    await p.press("Use another account");
    await p.until(() => p.text().includes(w.addresses[1]!), "second account");
    assert.ok(p.text().includes(SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE));
    await p.act(() => w.disconnect());
    declineConnect = true;
    await p.press("Connect wallet");
    await p.until(() => /connection was declined/.test(p.text()), "declined");
    assert.ok(p.text().includes(SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE));
    assert.ok(p.button("Resend same payment"));
  } finally {
    await p.close();
  }
});

test("a 402 that names 900 seconds is signed for 900 seconds, and contract_wallet_not_supported is a plain refusal", async () => {
  const w = metamaskLikeWallet({ keys: [generatePrivateKey()], connected: true, chain: 8453 });
  const wide = { ...quote, accepts: [{ ...quote.accepts[0]!, maxTimeoutSeconds: 900 }] };
  const { header } = await signSellerPlanPayment(w.eth, w.addresses[0]!, wide, 1_800_000_000);
  assert.equal(JSON.parse(Buffer.from(header, "base64").toString("utf8")).payload.authorization.validBefore, "1800000900");
  const body = { error: "contract_wallet_not_supported", charged: false } as const;
  assert.equal(sellerPlanPayResponseDefiniteRefusal(body), true);
  assert.equal(sellerPlanPayRefusalMessage(body), SELLER_PLAN_CONTRACT_WALLET_MESSAGE);
  assert.match(sellerPlanPayRefusalMessage({ error: "invalid_exact_evm_payload_authorization_valid_before", charged: false }), /ran out/);
});
