// 支払いの頁の画面の中身。署名を頼む前の突き合わせと、答えの読み方（払ったか分からない時に「払っていない」と言わない）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyMessage, verifyTypedData, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { matchingQuote, readPayAnswer, requestToSign, sendRequest, signPayment, type SignedRequest } from "@/lib/invoices/browser";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";
import { invoicePaymentRequiredHeader, invoiceRequirements } from "@/lib/invoices/x402-invoice";
import type { InvoiceRow } from "@/lib/invoices/types";
import type { EthProvider } from "@/lib/wallet/eip1193";

const payer = privateKeyToAccount(generatePrivateKey());
const SHOP = "0x1111111111111111111111111111111111111111";
const row = (network: string) =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    network,
    asset: INVOICE_CHAINS[network]!.usdc,
    payTo: SHOP,
    amountAtomic: "1234567",
    expiresAt: new Date(Date.now() + 86_400_000),
    merchantText: "日本語のメモ",
    status: "open",
  }) as unknown as InvoiceRow;
const headerOf = (network: string, change: object = {}) =>
  invoicePaymentRequiredHeader(row(network), { ...invoiceRequirements(row(network), new Date())!, ...change });
const shown = { network: "eip155:8453", payTo: SHOP, amountAtomic: "1234567" };
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

test("a quote is taken only when every term is the one on the screen", () => {
  for (const network of Object.keys(INVOICE_CHAINS)) assert.ok(matchingQuote(headerOf(network), { ...shown, network }));
  for (const change of [
    { amount: "1234568" },
    { payTo: `0x${"2".repeat(40)}` },
    { network: "eip155:84532" },
    { asset: INVOICE_CHAINS["eip155:84532"]!.usdc },
    { extra: { name: "USDC", version: "2" } },
    { extra: { name: "USD Coin", version: "1" } },
    { scheme: "upto" },
    { maxTimeoutSeconds: 0 },
  ])
    assert.equal(matchingQuote(headerOf("eip155:8453", change), shown), null, JSON.stringify(change));
  for (const broken of [null, "", "%%%", btoa("{}"), btoa("null")]) assert.equal(matchingQuote(broken, shown), null);
});

test("the wallet signs the shown payment, valid for the time the server asked", async () => {
  for (const network of Object.keys(INVOICE_CHAINS)) {
    let typed: Parameters<typeof payer.signTypedData>[0] | undefined;
    const eth = {
      request: async ({ params }: { params: [string, string] }) => {
        typed = JSON.parse(params[1]);
        return payer.signTypedData(typed!);
      },
    } as unknown as EthProvider;
    const quote = matchingQuote(headerOf(network), { ...shown, network })!;
    const doc = JSON.parse(Buffer.from(await signPayment(eth, payer.address, quote, 1_000), "base64").toString("utf8"));
    const { authorization, signature } = doc.payload;
    assert.deepEqual(
      [authorization.from, authorization.to, authorization.value, authorization.validAfter, authorization.validBefore],
      [payer.address, SHOP, "1234567", "0", "1050"],
    );
    assert.match(authorization.nonce, /^0x[0-9a-f]{64}$/);
    assert.deepEqual(doc.accepted, quote.accept);
    assert.equal(await verifyTypedData({ ...typed!, address: payer.address, signature } as never), true);
  }
});

test("only a receipt says paid, and only charged: false says not paid", async () => {
  const receipt = (v: object) => ({ "PAYMENT-RESPONSE": btoa(JSON.stringify(v)) });
  const kind = async (r: Response) => (await readPayAnswer(r)).kind;
  assert.deepEqual(await readPayAnswer(answer(200, "<html>", receipt({ success: true, transaction: "0xab" }))), { kind: "paid", tx: "0xab" });
  assert.deepEqual(await readPayAnswer(answer(402, { charged: false, message: "m" })), { kind: "refused", message: "m" });
  for (const r of [
    answer(200, "<html>"),
    answer(200, "<html>", receipt({ success: false, transaction: "0xab" })),
    answer(202, { charged: "unknown" }),
    answer(409, { charged: "unknown" }),
    answer(429, { error: "rate_limited" }),
    answer(500, "oops"),
    answer(503, { charged: false }),
    answer(402, "<html>"),
  ])
    assert.equal(await kind(r), "unknown");
});

test("the request the wallet signs carries the amount as typed, and the body matches it", async () => {
  const form = { network: "eip155:8453", payTo: payer.address, amount: "12.5", days: 7, note: "日本語" };
  const ask = requestToSign(form, Date.parse("2027-01-01T00:00:00.789Z"))!;
  assert.deepEqual(ask.body, {
    network: "eip155:8453",
    pay_to: payer.address,
    amount: "12.50",
    expires_at: "2027-01-08T00:00:00Z",
    note: "日本語",
    issued: "2027-01-01T00:00:00Z",
  });
  assert.match(ask.message, /\namount: 12\.50 USDC\nexpires: 2027-01-08T00:00:00Z\n/);
  const signature = (await payer.signMessage({ message: ask.message })) as Hex;
  assert.equal(await verifyMessage({ address: payer.address, message: ask.message, signature }), true);
  for (const amount of ["", "0", "1e3", "-1", "1.1234567", "100000.01", "1,000"]) assert.equal(requestToSign({ ...form, amount }, 0), null, amount);
});

test("before a wallet is connected, the pay screen says regular wallets can pay and smart contract wallets cannot yet", async () => {
  await import("./helpers/approve-page");
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { default: InvoicePayWallet } = await import("../src/app/inv/[id]/pay/InvoicePayWallet");
  const host = globalThis.document.createElement("div");
  globalThis.document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () =>
    root.render(
      React.createElement(InvoicePayWallet, {
        id: "11111111-1111-4111-8111-111111111111",
        open: true,
        terms: shown,
      }),
    ),
  );
  const text = host.textContent ?? "";
  assert.match(text, /Use a regular wallet, such as MetaMask\. Smart contract wallets, such as a Base Account, cannot pay this request yet\./);
  assert.match(text, /Connect wallet/);
  assert.doesNotMatch(text, /Paying from:/);
  host.remove();
});

test("no answer, a server error and a rate limit keep the signed request", async () => {
  const body = {} as SignedRequest;
  const to = (r: Response | Error) => sendRequest(body, (async () => { if (r instanceof Error) throw r; return r; }) as typeof fetch);
  assert.deepEqual(await to(answer(201, { url: "https://vet402.com/inv/x" })), { kind: "created", url: "https://vet402.com/inv/x" });
  assert.deepEqual(await to(answer(400, { message: "m" })), { kind: "refused", message: "m" });
  for (const r of [new Error("offline"), answer(503, { message: "m" }), answer(429, { message: "m" }), answer(201, "oops")])
    assert.equal((await to(r)).kind, "unknown");
});
