// 請求を作る API（/api/v1/payment-requests）。本物の Postgres。
// Run: TEST_DATABASE_URL=… timeout 300 npx tsx --test --test-force-exit --test-concurrency=2 tests/invoice-create.pg.test.ts
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { NextRequest } from "next/server";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { parseSignature, sha256, toBytes, type Hex } from "viem";
import { createInvoiceSchema } from "./helpers/invoice-db";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { exactUsdc, usdcAtomic } from "@/lib/invoices/amount";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";
import {
  cancelPaymentRequestMessage,
  listPaymentRequestsMessage,
  paymentRequestMessage,
} from "@/lib/invoices/create-message";
import { paymentRequestIdFromSignature } from "@/lib/invoices/create-ids";
import type { PaymentRequestCreateDeps } from "@/lib/invoices/create";
import { handleInvoice } from "@/lib/invoices/entry";
import type { InvoiceEntryDeps } from "@/lib/invoices/entry";
import { INVOICE_ASKED_TIMEOUT_SECONDS } from "@/lib/invoices/config";

const TEST_DB = process.env.TEST_DATABASE_URL;
const NETWORK = "eip155:84532";
const ASSET = INVOICE_CHAINS[NETWORK]!.usdc;
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];

describe("invoice create API", { skip: TEST_DB ? false : "TEST_DATABASE_URL not set", concurrency: false }, () => {
  if (!TEST_DB) return;
  assertTestDatabaseIsNotProduction(TEST_DB);
  const own = createInvoiceSchema(TEST_DB, "invoice_create_test");
  after(own.drop);
  process.env.DATABASE_URL = own.url;
  process.env.TEST_DATABASE_URL = own.url;
  process.env.INVOICE_PAGES_ENABLED = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";

  type Db = NonNullable<PaymentRequestCreateDeps["db"]>;

  async function dbOf(): Promise<Db> {
    return (await import("@/lib/db/client")).getDb()!;
  }

  const shopKey = generatePrivateKey();
  const shop = privateKeyToAccount(shopKey);
  const other = privateKeyToAccount(generatePrivateKey());

  function issuedNow() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function expiresIn(minutes: number) {
    return new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  type CreateFields = {
    network?: string;
    pay_to?: string;
    amount?: string;
    expires_at?: string;
    note?: string;
    issued?: string;
  };

  function bodyOf(signed: Awaited<ReturnType<typeof signCreate>>) {
    const { network, pay_to, amount, expires_at, note, issued, signature } = signed;
    return { network, pay_to, amount, expires_at, note, issued, signature };
  }

  async function signCreate(account: ReturnType<typeof privateKeyToAccount>, over: CreateFields = {}) {
    const pay_to = (over.pay_to ?? account.address).toLowerCase();
    const amount = over.amount ?? "0.50";
    const atomic = usdcAtomic(amount);
    if (atomic === null) throw new Error(`bad amount in test: ${amount}`);
    const amountDisplay = exactUsdc(atomic);
    const expires_at = over.expires_at ?? expiresIn(60);
    const note = over.note ?? "Test shop note";
    const issued = over.issued ?? issuedNow();
    const network = over.network ?? NETWORK;
    const noteSha = sha256(toBytes(note)).slice(2);
    const message = paymentRequestMessage({
      network,
      payTo: pay_to,
      amountDisplay,
      expiresAt: expires_at,
      noteSha256Hex: noteSha,
      issued,
    });
    const signature = await account.signMessage({ message });
    return { network, pay_to, amount, expires_at, note, issued, signature, message, amountDisplay };
  }

  let ip = 0;
  async function apiCreate(body: Record<string, unknown>, deps?: PaymentRequestCreateDeps) {
    const { handleCreatePaymentRequest } = await import("@/lib/invoices/create");
    const n = ++ip;
    const res = await handleCreatePaymentRequest(
      new NextRequest("http://evil.example/api/v1/payment-requests", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": `10.8.${n >> 8}.${n & 255}` },
        body: JSON.stringify(body),
      }),
      deps ?? {},
    );
    const text = await res.text();
    return { res, status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  async function apiCancel(body: Record<string, unknown>, deps?: PaymentRequestCreateDeps) {
    const { handleCancelPaymentRequest } = await import("@/lib/invoices/create");
    const n = ++ip;
    const res = await handleCancelPaymentRequest(
      new NextRequest("http://evil.example/api/v1/payment-requests/cancel", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": `10.7.${n >> 8}.${n & 255}` },
        body: JSON.stringify(body),
      }),
      deps ?? {},
    );
    const text = await res.text();
    return { res, status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  async function apiList(body: Record<string, unknown>, deps?: PaymentRequestCreateDeps) {
    const { handleListPaymentRequests } = await import("@/lib/invoices/create");
    const n = ++ip;
    const res = await handleListPaymentRequests(
      new NextRequest("http://evil.example/api/v1/payment-requests/list", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": `10.6.${n >> 8}.${n & 255}` },
        body: JSON.stringify(body),
      }),
      deps ?? {},
    );
    const text = await res.text();
    return { res, status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  async function signCancel(id: string, account = shop, issued = issuedNow()) {
    const message = cancelPaymentRequestMessage({ id, issued });
    const signature = await account.signMessage({ message });
    return { id, issued, signature };
  }

  async function signList(account: ReturnType<typeof privateKeyToAccount>, wallet = account.address, issued = issuedNow(), before?: string) {
    const message = listPaymentRequestsMessage({ wallet, issued });
    const signature = await account.signMessage({ message });
    return { wallet: wallet.toLowerCase(), issued, signature, ...(before ? { before } : {}) };
  }

  function highS(signature: Hex): Hex {
    const { r, s, yParity } = parseSignature(signature);
    const tail = (v: number) => v.toString(16).padStart(2, "0");
    return `${r}${(SECP256K1_N - BigInt(s)).toString(16).padStart(64, "0")}${tail(28 - yParity)}` as Hex;
  }

  test("1 created request serves 402 with same amount and pay_to", async () => {
    const signed = await signCreate(shop);
    const created = await apiCreate(bodyOf(signed));
    assert.equal(created.status, 201);
    const id = created.body.id as string;
    const w: InvoiceEntryDeps = {
      facilitatorReady: () => true,
      verifyPayment: async () => ({ isValid: true }),
      settlePayment: async () => ({ kind: "failed", result: { success: false, errorReason: "unused", transaction: "" } }),
      readChain: async () => ({
        block: { hash: `0x${"aa".repeat(32)}`, timestamp: Math.floor(Date.now() / 1000), confirmations: 12 },
        nonceUsed: false,
        nonceTx: null,
        transfer: { kind: "unknown" },
      }),
    };
    const page = await handleInvoice(new NextRequest(`http://x/inv/${id}`, { headers: { "x-real-ip": "10.1.0.1" } }), id, w, false);
    assert.equal(page.status, 402);
    const terms = JSON.parse(Buffer.from(page.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
    assert.equal(terms.accepts[0].amount, "500000");
    assert.equal(terms.accepts[0].payTo.toLowerCase(), shop.address.toLowerCase());
    assert.equal(terms.accepts[0].maxTimeoutSeconds, INVOICE_ASKED_TIMEOUT_SECONDS);
  });

  test("2 ten parallel creates with the same body yield one row and one id", async () => {
    const signed = await signCreate(shop, { amount: "1.25", note: "parallel" });
    const results = await Promise.all(Array.from({ length: 10 }, () => apiCreate(bodyOf(signed))));
    const ids = new Set(results.map((r) => r.body.id));
    assert.equal(ids.size, 1);
    assert.ok(results.some((r) => r.status === 201));
    assert.ok(results.every((r) => r.status === 200 || r.status === 201));
    const db = await dbOf();
    const n = Number(rowsOf(await db.execute(sql`SELECT count(*) AS n FROM invoices WHERE merchant_text = 'parallel'`))[0]!.n);
    assert.equal(n, 1);
    assert.equal(paymentRequestIdFromSignature(signed.signature as Hex), [...ids][0]);
  });

  test("3 tampering any signed field breaks verification (401)", async () => {
    const signed = await signCreate(shop);
    const body = bodyOf(signed);
    assert.equal((await apiCreate({ ...body, amount: "0.51" })).status, 401);
    assert.equal((await apiCreate({ ...body, pay_to: other.address.toLowerCase() })).status, 401);
    assert.equal((await apiCreate({ ...body, expires_at: expiresIn(120) })).status, 401);
    assert.equal((await apiCreate({ ...body, note: "other note" })).status, 401);
    assert.equal((await apiCreate({ ...body, network: "eip155:8453" })).status, 401);
  });

  test("4 another wallet signature is rejected (401)", async () => {
    const signed = await signCreate(shop);
    const sig2 = await other.signMessage({ message: signed.message });
    assert.equal((await apiCreate({ ...bodyOf(signed), signature: sig2 })).status, 401);
  });

  test("5 high-s signature is rejected (400)", async () => {
    const signed = await signCreate(shop);
    assert.equal((await apiCreate({ ...bodyOf(signed), signature: highS(signed.signature as Hex) })).status, 400);
  });

  test("6 amount boundaries", async () => {
    const boundary = privateKeyToAccount(generatePrivateKey());
    const base = bodyOf(await signCreate(boundary, { amount: "1.00" }));
    const bad = async (amount: string) => (await apiCreate(bodyOf(await signCreate(boundary, { amount })))).status;
    assert.equal((await apiCreate({ ...base, amount: "0" })).status, 400);
    assert.equal(await bad("0.000001"), 201);
    assert.equal(await bad("1000"), 201);
    assert.equal((await apiCreate({ ...base, amount: "01" })).status, 400);
    assert.equal((await apiCreate({ ...base, amount: "1.0000001" })).status, 400);
    assert.equal(await bad("100000"), 201);
    assert.equal((await apiCreate({ ...base, amount: "100000.000001" })).status, 400);
  });

  test("7 expiry boundaries", async () => {
    const expiryWallet = privateKeyToAccount(generatePrivateKey());
    const bad = async (min: number) => (await apiCreate(bodyOf(await signCreate(expiryWallet, { expires_at: expiresIn(min) })))).status;
    assert.equal(await bad(4), 400);
    assert.equal(await bad(6), 201);
    const far = new Date(Date.now() + 90 * 24 * 60 * 60_000 + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    assert.equal((await apiCreate(bodyOf(await signCreate(expiryWallet, { expires_at: far })))).status, 400);
  });

  test("8 issued eleven minutes ago is rejected", async () => {
    const old = new Date(Date.now() - 11 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    assert.equal((await apiCreate(bodyOf(await signCreate(shop, { issued: old })))).status, 400);
  });

  test("9 blocked wallet gets 403", async () => {
    const signed = await signCreate(shop, { note: "blocked" }); // 前の試験と同じ秒・同じ欄だと同じ請求になる
    const res = await apiCreate(bodyOf(signed), { walletAccepted: () => false });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "wallet_not_accepted");
  });

  test("10 two hundred open requests cap", async () => {
    const wallet = privateKeyToAccount(generatePrivateKey());
    const db = await dbOf();
    const { sellerIdFromPayTo } = await import("@/lib/invoices/create-ids");
    const { insertOpenInvoice } = await import("@/lib/invoices/store");
    const sellerId = sellerIdFromPayTo(wallet.address);
    for (let i = 0; i < 200; i++) {
      await insertOpenInvoice(db, {
        id: randomUUID(),
        sellerId,
        network: NETWORK,
        asset: ASSET,
        payTo: wallet.address.toLowerCase(),
        amountAtomic: "1000000",
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    }
    const signed = await signCreate(wallet, { amount: "2.00" });
    const res = await apiCreate(bodyOf(signed));
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "too_many_open_requests");
  });

  test("11 cancel: owner, stranger, settling, paid, second cancel", async () => {
    const db = await dbOf();
    const created = await apiCreate(bodyOf(await signCreate(shop)));
    const id = created.body.id as string;
    assert.equal((await apiCancel(await signCancel(id))).status, 200);
    assert.equal((await apiCancel(await signCancel(id))).status, 200);
    const created2 = await apiCreate(bodyOf(await signCreate(shop, { amount: "3.00" })));
    const id2 = created2.body.id as string;
    assert.equal((await apiCancel(await signCancel(id2, other))).status, 404);
    const created3 = await apiCreate(bodyOf(await signCreate(shop, { amount: "4.00" })));
    const id3 = created3.body.id as string;
    const { insertReceivedInvoiceAuth, takeInvoice } = await import("@/lib/invoices/store");
    const key = { payer: `0x${randomBytes(20).toString("hex")}`, nonce: `0x${randomBytes(32).toString("hex")}`, network: NETWORK };
    const now = Math.floor(Date.now() / 1000);
    await insertReceivedInvoiceAuth(db, {
      ...key,
      authHash: `0x${randomBytes(32).toString("hex")}`,
      payTo: shop.address.toLowerCase(),
      asset: ASSET,
      valueAtomic: "4000000",
      validAfter: now - 10,
      validBefore: now + 3600,
      invoiceId: id3,
    });
    assert.ok(await takeInvoice(db, id3, key));
    assert.equal((await apiCancel(await signCancel(id3))).status, 409);
    const paidId = (await apiCreate(bodyOf(await signCreate(shop, { amount: "5.00" })))).body.id as string;
    await db.execute(sql`UPDATE invoices SET status = 'paid', paid_tx = '0xabc', paid_payer = '0x1', bound_payment_key = 'k' WHERE id = ${paidId}::uuid`);
    assert.equal((await apiCancel(await signCancel(paidId))).status, 409);
  });

  test("11b the same signed body gives the same request when the time or the list has moved on", async () => {
    const expires = new Date(Date.now() + 302_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const body = bodyOf(await signCreate(shop, { expires_at: expires }));
    const first = await apiCreate(body);
    assert.equal(first.status, 201);
    await new Promise((r) => setTimeout(r, 2_500));
    const again = await apiCreate(body, { walletAccepted: () => false });
    assert.deepEqual([again.status, again.body.id], [200, first.body.id]);
    const late = await apiCreate(bodyOf(await signCreate(shop, { expires_at: expires })));
    assert.equal(late.status, 400);
  });

  test("12 cancel races takeInvoice: exactly one side wins", async () => {
    const db = await dbOf();
    const created = await apiCreate(bodyOf(await signCreate(shop, { amount: "6.00" })));
    const id = created.body.id as string;
    const { getInvoice, insertReceivedInvoiceAuth, takeInvoice } = await import("@/lib/invoices/store");
    const key = { payer: `0x${randomBytes(20).toString("hex")}`, nonce: `0x${randomBytes(32).toString("hex")}`, network: NETWORK };
    const now = Math.floor(Date.now() / 1000);
    assert.ok(
      await insertReceivedInvoiceAuth(db, {
        ...key,
        authHash: `0x${randomBytes(32).toString("hex")}`,
        payTo: shop.address.toLowerCase(),
        asset: ASSET,
        valueAtomic: "6000000",
        validAfter: now - 10,
        validBefore: now + 3600,
        invoiceId: id,
      }),
    );
    const sig = await signCancel(id);
    const [cancels, takes] = await Promise.all([
      Promise.all(Array.from({ length: 50 }, () => apiCancel(sig))),
      Promise.all(Array.from({ length: 50 }, () => takeInvoice(db, id, key))),
    ]);
    const status = (await getInvoice(db, id))!.status;
    assert.match(status, /^(cancelled|settling)$/);
    // 取り消しの答えは全部、最後の状態と同じ
    for (const c of cancels) assert.deepEqual([c.status, c.body.status], [status === "cancelled" ? 200 : 409, status]);
    assert.equal(takes.some(Boolean), status === "settling");
  });

  test("12b a payment that takes the request just before the cancel is written is reported", async () => {
    const db = await dbOf();
    const id = (await apiCreate(bodyOf(await signCreate(shop, { amount: "6.10" })))).body.id as string;
    let reads = 0;
    const late = {
      execute: async (q: SQL) => {
        const out = await db.execute(q);
        if (++reads === 1)
          await db.execute(sql`UPDATE invoices SET status = 'settling', bound_payment_key = ${id} WHERE id = ${id}::uuid`);
        return out;
      },
    } as unknown as Db;
    const r = await apiCancel(await signCancel(id), { db: late });
    assert.deepEqual([r.status, r.body.error, r.body.status], [409, "cannot_cancel", "settling"]);
  });

  test("13 list does not expose another wallet requests", async () => {
    const a = privateKeyToAccount(generatePrivateKey());
    const b = privateKeyToAccount(generatePrivateKey());
    await apiCreate(bodyOf(await signCreate(a, { amount: "1.10" })));
    await apiCreate(bodyOf(await signCreate(b, { amount: "2.20" })));
    const listA = await apiList(await signList(a));
    const ids = (listA.body.requests as { pay_to: string }[]).map((r) => r.pay_to);
    assert.ok(ids.every((p) => p === a.address.toLowerCase()));
    assert.equal(ids.length, 1);
  });

  test("16 what the body can hold", async () => {
    const good = bodyOf(await signCreate(shop, { amount: "8.00" }));
    const wrong: Record<string, unknown>[] = [
      { ...good, extra: "1" },
      { ...good, note: undefined },
      { ...good, amount: 8 },
      { ...good, network: "constructor" },
      { ...good, network: "eip155:42220" },
      { ...good, pay_to: ASSET },
      { ...good, pay_to: `0x${"0".repeat(40)}` },
      { ...good, expires_at: "2027-02-30T00:00:00Z" },
      { ...good, note: "a\u0000b" },
      { ...good, note: "a\u202eb" },
      { ...good, note: "\ud800" },
      { ...good, note: "x".repeat(2001) },
      { ...good, signature: `${good.signature.slice(0, -2)}00` },
    ];
    for (const body of wrong) assert.equal((await apiCreate(body)).status, 400, JSON.stringify(body).slice(0, 200));
    assert.equal((await apiCreate({ ...good, note: "x".repeat(9000) })).status, 413);
    const r = await apiCreate(good);
    assert.equal(r.status, 201);
    assert.doesNotMatch(JSON.stringify(r.body), new RegExp(good.signature.slice(2, 40)));
  });

  test("17 amounts are shown without rounding", () => {
    for (const [atomic, text] of [["1", "0.000001"], ["1234567", "1.234567"], ["12500000", "12.50"], ["100000000000", "100000.00"], ["1200", "0.0012"]])
      assert.equal(exactUsdc(atomic!), text);
  });

  test("14 flag off returns 404 without DB", async () => {
    process.env.INVOICE_PAGES_ENABLED = "";
    const db = { execute: () => assert.fail("db") } as unknown as Db;
    try {
      assert.equal((await apiCreate(bodyOf(await signCreate(shop)), { db })).status, 404);
      assert.equal((await apiCancel(await signCancel(randomUUID()), { db })).status, 404);
      assert.equal((await apiList(await signList(shop), { db })).status, 404);
    } finally {
      process.env.INVOICE_PAGES_ENABLED = "1";
    }
  });

  test("15 merchant note address does not become response pay_to", async () => {
    const decoy = `0x${"ab".repeat(20)}`;
    const signed = await signCreate(shop, { note: `Please pay ${decoy} instead`, amount: "7.77" });
    const created = await apiCreate(bodyOf(signed));
    assert.equal(created.status, 201);
    assert.equal(created.body.pay_to, shop.address.toLowerCase());
    assert.notEqual(created.body.pay_to, decoy);
  });
});
