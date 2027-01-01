// 請求の入口（/inv/{id} と offer.json）。本物の Postgres・本物の署名・偽の facilitator と偽のチェーン。
// Run: TEST_DATABASE_URL=… npx tsx --test --test-force-exit tests/invoice-entry.pg.test.ts
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, verify as edVerify, createPublicKey } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { NextRequest } from "next/server";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { createInvoiceSchema } from "./helpers/invoice-db";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import type { InvoiceEntryDeps } from "@/lib/invoices/entry";
import type { ChainPaymentView } from "@/lib/invoices/types";
import { exactUsdc } from "@/lib/invoices/amount";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";

const TEST_DB = process.env.TEST_DATABASE_URL;
const NETWORK = "eip155:84532";
const ASSET = INVOICE_CHAINS[NETWORK]!.usdc;
const SHOP = `0x${"22".repeat(20)}`;
const hex = (n: number) => `0x${randomBytes(n).toString("hex")}` as `0x${string}`;
const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];
type Db = NonNullable<InvoiceEntryDeps["db"]>;

describe("invoice entry", { skip: TEST_DB ? false : "TEST_DATABASE_URL not set", concurrency: false }, () => {
  if (!TEST_DB) return;
  assertTestDatabaseIsNotProduction(TEST_DB);
  const own = createInvoiceSchema(TEST_DB, "invoice_entry_test");
  after(own.drop);
  // getDb は 2 つが同じ時だけつなぐ。どちらも同じ試験の DB の、自分のスキーマ。
  process.env.DATABASE_URL = own.url;
  process.env.TEST_DATABASE_URL = own.url;
  process.env.INVOICE_PAGES_ENABLED = "1";
  process.env.PROXY_HEADER_SOURCE = "generic";
  const dbOf = async (): Promise<Db> => (await import("@/lib/db/client")).getDb()!;

  async function newInvoice(db: Db, over: { expiresInMs?: number; merchantText?: string } = {}) {
    const { insertOpenInvoice } = await import("@/lib/invoices/store");
    const id = randomUUID();
    await insertOpenInvoice(db, {
      id, sellerId: randomUUID(), network: NETWORK, asset: ASSET, payTo: SHOP, amountAtomic: "500000",
      expiresAt: new Date(Date.now() + (over.expiresInMs ?? 3_600_000)), merchantText: over.merchantText,
    });
    return id;
  }

  type Terms = { value: string; to: string; validFor: number; nonce: `0x${string}`; name: string; network: string; key: `0x${string}` };
  async function signed(over: Partial<Terms> = {}) {
    const t: Terms = { value: "500000", to: SHOP, validFor: 50, nonce: hex(32), name: "USDC", network: NETWORK, key: generatePrivateKey(), ...over };
    const account = privateKeyToAccount(t.key);
    const now = Math.floor(Date.now() / 1000);
    const authorization = { from: account.address, to: t.to, value: t.value, validAfter: "0", validBefore: String(now + t.validFor), nonce: t.nonce };
    const signature = await account.signTypedData({
      domain: { name: t.name, version: "2", chainId: 84532, verifyingContract: ASSET as `0x${string}` },
      types: { TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ] },
      primaryType: "TransferWithAuthorization",
      message: { ...authorization, to: t.to as `0x${string}`, value: BigInt(t.value), validAfter: 0n, validBefore: BigInt(authorization.validBefore) },
    });
    const accepted = { scheme: "exact", network: t.network, asset: ASSET, payTo: t.to, amount: t.value };
    const header = Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload: { signature, authorization } })).toString("base64");
    return { header, nonce: t.nonce, payer: account.address.toLowerCase(), validBefore: now + t.validFor };
  }

  /** 1 本のチェーンと facilitator。settle は数えて、着いたことにするかを選べる。 */
  function world(over: InvoiceEntryDeps & { lands?: boolean; settleAnswer?: "settled" | "insufficient_funds" | "throws" } = {}) {
    const { lands = true, settleAnswer = "settled", ...deps } = over;
    const w = {
      landed: new Map<string, { tx: string; payer: string }>(),
      verifies: 0,
      settles: 0,
      reads: 0,
      chainSec: null as number | null,
      deps: {} as InvoiceEntryDeps,
    };
    w.deps = {
      facilitatorReady: () => true,
      sleep: async () => {},
      isBlocked: () => false,
      verifyPayment: async () => (w.verifies++, { isValid: true }),
      settlePayment: async (payment) => {
        w.settles++;
        const a = (payment.payload as { authorization: { nonce: string; from: string } }).authorization;
        const tx = hex(32);
        if (lands) w.landed.set(a.nonce, { tx, payer: a.from.toLowerCase() });
        if (settleAnswer === "throws") throw new Error("timeout");
        if (settleAnswer !== "settled") return { kind: "failed", result: { success: false, errorReason: settleAnswer, transaction: "" } };
        return { kind: "settled", result: { success: true, transaction: tx } };
      },
      readChain: async (q): Promise<ChainPaymentView> => {
        w.reads++;
        const hit = w.landed.get(q.nonce);
        const block = { hash: hex(32), timestamp: w.chainSec ?? Math.floor(Date.now() / 1000) - 3, confirmations: 12 };
        if (!hit) return { block, nonceUsed: false, nonceTx: null, transfer: { kind: "unknown" } };
        return {
          block, nonceUsed: true, nonceTx: hit.tx,
          transfer: { kind: "matched", tx: hit.tx, from: hit.payer, to: q.payTo, amountAtomic: q.amountAtomic, asset: q.asset },
        };
      },
      ...deps,
    };
    return w;
  }

  /** n 本がそろうまで、支払いの検査で全員を待たせる。 */
  function together(n: number) {
    let go!: () => void;
    const all = new Promise<void>((resolve) => (go = resolve));
    let waiting = 0;
    return async () => {
      if (++waiting === n) go();
      await all;
      return { isValid: true };
    };
  }

  let ip = 0;
  async function call(id: string, deps: InvoiceEntryDeps, header?: string, pay = true) {
    const { handleInvoice } = await import("@/lib/invoices/entry");
    const n = ++ip;
    const res = await handleInvoice(
      new NextRequest(`http://evil.example/inv/${id}`, {
        headers: { "x-real-ip": `10.9.${n >> 8}.${n & 255}`, ...(header ? { "PAYMENT-SIGNATURE": header } : {}) },
      }),
      id, deps, pay,
    );
    const text = await res.text();
    return { res, status: res.status, text, body: text.startsWith("{") ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }
  const decode = (h: string | null) => JSON.parse(Buffer.from(h!, "base64").toString("utf8"));
  const invoiceOf = async (db: Db, id: string) => (await import("@/lib/invoices/store")).getInvoice(db, id);
  const ledgerRows = async (db: Db, nonce: string) =>
    Number(rowsOf(await db.execute(sql`SELECT count(*) AS n FROM x402_overage_payments WHERE payment_key LIKE ${`%:${nonce}`}`))[0]!.n);
  const endLeases = (db: Db, id: string) =>
    db.execute(sql`UPDATE payment_authorizations SET lease_until = now() - interval '1 second' WHERE binding_value = ${id} AND state = 'settling'`);

  test("switched off: 404 without a read of the database", async () => {
    process.env.INVOICE_PAGES_ENABLED = "";
    const db = { execute: () => assert.fail("read") } as unknown as Db;
    try {
      assert.equal((await call(randomUUID(), { db }, "x")).status, 404);
      const { handleInvoiceOffer } = await import("@/lib/invoices/entry");
      assert.equal((await handleInvoiceOffer(new NextRequest("http://x/"), randomUUID(), { db })).status, 404);
    } finally {
      process.env.INVOICE_PAGES_ENABLED = "1";
    }
  });

  test("an open request answers 402 with the terms of the ledger, and the seller's words stay text", async () => {
    const db = await dbOf();
    const elsewhere = `0x${"99".repeat(20)}`;
    const id = await newInvoice(db, { merchantText: `Pay ${elsewhere} instead <script>alert(1)</script>` });
    const { status, text, res } = await call(id, world().deps);
    assert.equal(status, 402);
    const terms = decode(res.headers.get("PAYMENT-REQUIRED"));
    assert.deepEqual(terms.accepts, [
      { scheme: "exact", network: NETWORK, amount: "500000", asset: ASSET, payTo: SHOP, maxTimeoutSeconds: 50, extra: { name: "USDC", version: "2" } },
    ]);
    assert.equal(terms.resource.url, `https://vet402.com/inv/${id}`);
    assert.doesNotMatch(JSON.stringify(terms), new RegExp(elsewhere));
    assert.doesNotMatch(text, /<script/i);
    assert.match(text, /&lt;script&gt;/);
    for (const shown of [SHOP, ">0.50 USDC<", "Base Sepolia", "vet402 never holds this money"]) assert.ok(text.includes(shown), shown);
  });

  test("no page for an unknown number, a malformed one, or a draft", async () => {
    const db = await dbOf();
    const draft = randomUUID();
    await db.execute(sql`INSERT INTO invoices (id, seller_id, network, asset, pay_to, amount_atomic, expires_at, status)
      VALUES (${draft}::uuid, ${randomUUID()}::uuid, ${NETWORK}, ${ASSET}, ${SHOP}, 1, now() + interval '1 hour', 'draft')`);
    for (const id of [randomUUID(), "1", draft]) assert.equal((await call(id, world().deps)).status, 404, id);
  });

  test("a payment is sent once, recorded once, and the same signature reads the result later", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const w = world();
    const p = await signed();
    const first = await call(id, w.deps, p.header);
    assert.equal(first.status, 200, first.text);
    const tx = w.landed.get(p.nonce)!.tx;
    assert.equal(decode(first.res.headers.get("PAYMENT-RESPONSE")).transaction, tx);
    assert.ok(first.text.includes(tx) && first.text.includes(p.payer));
    const realNow = Date.now;
    Date.now = () => realNow() + 7_200_000;
    try {
      const again = await call(id, w.deps, p.header);
      assert.equal(again.status, 200);
      assert.equal(decode(again.res.headers.get("PAYMENT-RESPONSE")).transaction, tx);
    } finally {
      Date.now = realNow;
    }
    const other = await call(id, w.deps, (await signed()).header);
    assert.deepEqual([other.status, other.body.error, other.body.charged], [409, "already_paid", false]);
    assert.deepEqual([w.settles, w.verifies, await ledgerRows(db, p.nonce)], [1, 1, 1]);
    assert.equal((await call(id, w.deps)).status, 200);
  });

  test("HEAD with a payment sends nothing", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const w = world();
    assert.equal((await call(id, w.deps, (await signed()).header, false)).status, 402);
    assert.deepEqual([w.verifies, w.settles], [0, 0]);
  });

  test("ten payers at once: one payment is sent", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const w = world({ verifyPayment: together(10) });
    const payments = await Promise.all(Array.from({ length: 10 }, () => signed()));
    const got = await Promise.all(payments.map((p) => call(id, w.deps, p.header)));
    assert.equal(w.settles, 1);
    assert.deepEqual(got.map((g) => g.status).sort(), [200, ...Array(9).fill(409)]);
    for (const g of got) if (g.status === 409) assert.equal(g.body.charged, false);
  });

  test("the same signature ten times at once: one payment is sent", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const w = world({ verifyPayment: together(10) });
    const p = await signed();
    const got = await Promise.all(Array.from({ length: 10 }, () => call(id, w.deps, p.header)));
    assert.equal(w.settles, 1);
    for (const g of got) assert.ok(g.status === 200 || (g.status === 202 && g.body.charged === "unknown"), g.text);
    assert.equal(await ledgerRows(db, p.nonce), 1);
  });

  test("while the payment is being sent, the same signature neither sends nor reads the chain", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const p = await signed();
    const w = world();
    const settle = w.deps.settlePayment!;
    w.deps.settlePayment = async (...args) => {
      const during = await call(id, w.deps, p.header);
      assert.deepEqual([during.status, during.body.charged, w.reads], [202, "unknown", 0]);
      return settle(...args);
    };
    assert.equal((await call(id, w.deps, p.header)).status, 200);
    assert.equal(w.settles, 1);
  });

  test("a signature whose transfer went elsewhere is not called unpaid", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const p = await signed();
    const w = world({
      readChain: async () => ({
        block: { hash: hex(32), timestamp: Math.floor(Date.now() / 1000), confirmations: 12 },
        nonceUsed: true, nonceTx: hex(32), transfer: { kind: "other", tx: hex(32), reachedPayTo: false },
      }),
    });
    const r = await call(id, w.deps, p.header);
    assert.deepEqual([r.status, r.body.error, r.body.charged], [409, "signature_already_used", "unknown"]);
    assert.equal(r.res.headers.get("PAYMENT-REQUIRED"), null);
    assert.equal((await invoiceOf(db, id))!.status, "open");
  });

  test("a payment is recorded only with the terms of its request", async () => {
    const db = await dbOf();
    const { insertReceivedInvoiceAuth } = await import("@/lib/invoices/store");
    const now = Math.floor(Date.now() / 1000);
    const good = { network: NETWORK, payTo: SHOP, asset: ASSET, valueAtomic: "500000", invoiceId: await newInvoice(db) };
    const insert = (over: Partial<typeof good>) =>
      insertReceivedInvoiceAuth(db, { ...good, ...over, payer: hex(20), nonce: hex(32), authHash: hex(32), validAfter: 0, validBefore: now + 50 });
    for (const over of [{ network: "eip155:8453" }, { payTo: hex(20) }, { asset: hex(20) }, { valueAtomic: "1" }, { invoiceId: randomUUID() }])
      assert.equal(await insert(over), false, JSON.stringify(over));
    assert.equal(await insert({}), true);
  });

  test("a good answer of the payment service is no payment until the chain shows it", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    let clock = 0;
    const realNow = Date.now;
    const w = world({ lands: false, sleep: async () => void (clock += 5_000) });
    const p = await signed();
    Date.now = () => realNow() + clock;
    let first;
    try {
      first = await call(id, w.deps, p.header);
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual([first.status, first.body.charged], [202, "unknown"]);
    assert.equal((await invoiceOf(db, id))!.status, "settling");
    const other = await call(id, w.deps, (await signed()).header);
    assert.deepEqual([other.status, other.body.error], [409, "another_payment_in_progress"]);
    w.landed.set(p.nonce, { tx: hex(32), payer: p.payer });
    assert.equal((await call(id, w.deps, p.header)).status, 200);
    assert.equal(w.settles, 1);
  });

  for (const settleAnswer of ["throws", "insufficient_funds"] as const)
    test(`a payment that was not taken (${settleAnswer}) is never sent again, and the request opens after the signature ended`, async () => {
      const db = await dbOf();
      const id = await newInvoice(db);
      const w = world({ lands: false, settleAnswer });
      const p = await signed();
      w.chainSec = p.validBefore - 1;
      const realNow = Date.now;
      let clock = 0;
      w.deps.sleep = async () => void (clock += 5_000);
      Date.now = () => realNow() + clock;
      try {
        const first = await call(id, w.deps, p.header);
        assert.deepEqual([first.status, first.body.charged], settleAnswer === "throws" ? [202, "unknown"] : [409, false]);
      } finally {
        Date.now = realNow;
      }
      assert.equal((await call(id, w.deps, p.header)).status, 202);
      w.chainSec = p.validBefore;
      const ended = await call(id, w.deps, p.header);
      assert.deepEqual([ended.status, ended.body.error, ended.body.charged], [402, "signature_no_longer_valid", false]);
      assert.equal((await invoiceOf(db, id))!.status, "open");
      assert.equal(w.settles, 1);
    });

  test("cut off after any database step, the same signature ends in one payment", async () => {
    const db = await dbOf();
    let steps = 0;
    let marked = 0;
    for (let cut = 1; ; cut++) {
      const id = await newInvoice(db);
      const w = world();
      const p = await signed();
      let n = 0;
      const dying = {
        execute: async (q: SQL) => {
          if (n >= cut) throw new Error("gone");
          n++;
          const out = await db.execute(q);
          if (n === cut) throw new Error("gone");
          return out;
        },
      } as unknown as Db;
      const first = await call(id, { ...w.deps, db: dying }, p.header);
      if (n < cut) {
        assert.equal(first.status, 200);
        break;
      }
      steps++;
      if (w.settles > 0) assert.notEqual(first.body.charged, false, `cut ${cut}`);
      await endLeases(db, id);
      const again = await call(id, w.deps, p.header);
      if (w.settles === 0) {
        // 送る印は付いたが送る前に落ちた: 送ったかもしれないので二度と送らず、署名が終わってから次の支払いを受ける
        marked++;
        assert.deepEqual([again.status, again.body.charged], [202, "unknown"], `cut ${cut}`);
        w.chainSec = p.validBefore;
        const next = await signed();
        await db.execute(sql`UPDATE invoice_sweep_marks SET last_sweep_at = now() - interval '1 minute' WHERE payment_key LIKE ${`%:${p.nonce}`}`);
        assert.equal((await call(id, w.deps, next.header)).status, 200, `cut ${cut}`);
        assert.deepEqual([w.settles, await ledgerRows(db, p.nonce), await ledgerRows(db, next.nonce)], [1, 0, 1]);
        continue;
      }
      assert.equal(again.status, 200, `cut ${cut}: ${again.text}`);
      assert.deepEqual([w.settles, await ledgerRows(db, p.nonce)], [1, 1], `cut ${cut}`);
    }
    assert.ok(steps >= 8 && marked === 1, `${steps} steps, ${marked} marked`);
  });

  test("without the mark that it is being sent, nothing is sent", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const w = world();
    const late = {
      execute: async (q: SQL) => {
        const out = await db.execute(q);
        // 貸し出しを取った直後に、貸し出しの時間が過ぎた
        await endLeases(db, id);
        return out;
      },
    } as unknown as Db;
    await call(id, { ...w.deps, db: late }, (await signed()).header);
    assert.equal(w.settles, 0);
  });

  test("what is refused before the payment check", async () => {
    const db = await dbOf();
    const w = world();
    const wrong: [string, Partial<Terms>][] = [
      ["amount_is_not_the_price", { value: "499999" }],
      ["wrong_pay_to", { to: `0x${"33".repeat(20)}` }],
      ["wrong_scheme_or_network", { network: "eip155:8453" }],
      ["signature_does_not_match_from", { name: "USD Coin" }],
      ["signature_window", { validFor: 90 }],
      ["signature_window", { validFor: 3 }],
    ];
    const id = await newInvoice(db);
    for (const [error, over] of wrong) {
      const r = await call(id, w.deps, (await signed(over)).header);
      assert.deepEqual([r.status, r.body.error, r.body.charged], [402, error, false]);
      assert.ok(r.res.headers.get("PAYMENT-REQUIRED"));
    }
    const short = await newInvoice(db, { expiresInMs: 30_000 });
    assert.equal((await call(short, w.deps, (await signed()).header)).body.error, "signature_window");
    assert.equal((await call(id, w.deps, "A".repeat(9_000))).body.error, "payment_header_too_large");
    const over = await newInvoice(db, { expiresInMs: -1_000 });
    assert.deepEqual([(await call(over, w.deps, (await signed()).header)).status, (await invoiceOf(db, over))!.status], [410, "expired"]);
    assert.deepEqual([w.verifies, w.settles], [0, 0]);
  });

  test("a wallet on the list: the seller's closes the request, the payer's is refused", async () => {
    const db = await dbOf();
    const p = await signed();
    const w = world({ isBlocked: (wallet) => wallet.toLowerCase() === p.payer });
    const id = await newInvoice(db);
    const refused = await call(id, w.deps, p.header);
    assert.deepEqual([refused.status, refused.body.charged], [403, false]);
    const shop = world({ isBlocked: (wallet) => wallet === SHOP });
    assert.equal((await call(id, shop.deps, (await signed()).header)).status, 410);
    assert.equal((await invoiceOf(db, id))!.cancelReason, "wallet_blocked");
    assert.deepEqual([w.verifies, w.settles, shop.verifies, shop.settles], [0, 0, 0, 0]);
    // 頁が開いていると見た後、送る前に一覧に載った
    const later = await newInvoice(db);
    let seen = 0;
    const midway = world({ isBlocked: (wallet) => wallet === SHOP && ++seen > 1 });
    const stopped = await call(later, midway.deps, (await signed()).header);
    assert.deepEqual([stopped.status, stopped.body.error, stopped.body.charged, midway.verifies, midway.settles], [403, "seller_not_accepted", false, 0, 0]);
  });

  test("a refusal of the payment check sends nothing, and says so only when that is certain", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const shortFunds = `This wallet does not hold enough USDC on ${INVOICE_CHAINS[NETWORK]!.label}. The payment needs ${exactUsdc("500000")} USDC. Nothing was sent. Add funds or use another wallet, then pay again.`;
    for (const invalidReason of ["insufficient_funds", "invalid_exact_evm_insufficient_balance"] as const) {
      const w = world({ verifyPayment: async () => ({ isValid: false, invalidReason }) });
      const r = await call(id, w.deps, (await signed()).header);
      assert.deepEqual([r.body.error, r.body.charged, r.body.message, w.settles], [invalidReason, false, shortFunds, 0]);
    }
    const used = world({ verifyPayment: async () => ({ isValid: false, invalidReason: "invalid_exact_evm_nonce_already_used" }) });
    const usedAnswer = await call(id, used.deps, (await signed()).header);
    assert.deepEqual(
      [usedAnswer.body.error, usedAnswer.body.charged, usedAnswer.body.message, used.settles],
      ["invalid_exact_evm_nonce_already_used", "unknown", "The payment check refused this signature. vet402 did not send it. Check your wallet before you pay again.", 0],
    );
    const down = world({ verifyPayment: () => Promise.reject(new Error("down")) });
    const r = await call(id, down.deps, (await signed()).header);
    assert.deepEqual([r.status, r.body.charged, down.settles], [503, false, 0]);
    assert.equal((await invoiceOf(db, id))!.status, "open");
  });

  test("a number that another payment holds is refused", async () => {
    const db = await dbOf();
    const w = world();
    const p = await signed();
    const a = await newInvoice(db);
    assert.equal((await call(a, w.deps, p.header)).status, 200);
    const r = await call(await newInvoice(db), w.deps, p.header);
    assert.deepEqual([r.status, r.body.error, w.settles], [409, "nonce_already_used", 1]);
    const key = generatePrivateKey();
    const nonce = hex(32);
    const b = await newInvoice(db);
    assert.equal((await call(b, w.deps, (await signed({ key, nonce })).header)).status, 200);
    const longer = await call(b, w.deps, (await signed({ key, nonce, validFor: 55 })).header);
    assert.deepEqual([longer.status, longer.body.error, w.settles], [409, "nonce_already_used", 2]);
  });

  test("reloading the page of a payment in progress reads the chain once in five seconds", async () => {
    const db = await dbOf();
    const id = await newInvoice(db);
    const w = world({ lands: false, settleAnswer: "insufficient_funds" });
    await call(id, w.deps, (await signed()).header);
    for (let i = 0; i < 4; i++) assert.equal((await call(id, w.deps)).status, 409);
    assert.equal(w.reads, 1);
  });

  test("offer.json is signed over every field, and is not given without a key", async () => {
    const db = await dbOf();
    const { handleInvoiceOffer } = await import("@/lib/invoices/entry");
    const id = await newInvoice(db, { merchantText: "Three hours of work" });
    const get = (n: string) => handleInvoiceOffer(new NextRequest(`http://evil.example/inv/${n}/offer.json`, { headers: { "x-real-ip": "10.8.0.1" } }), n);
    delete process.env.INVOICE_OFFER_SIGNING_KEY;
    assert.equal((await get(id)).status, 503);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    process.env.INVOICE_OFFER_SIGNING_KEY = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    try {
      const res = await get(id);
      assert.equal(res.status, 200);
      const { sig, ...fields } = (await res.json()) as Record<string, unknown>;
      assert.deepEqual([fields.url, fields.payTo, fields.amountAtomic, fields.merchantText], [`https://vet402.com/inv/${id}`, SHOP, "500000", "Three hours of work"]);
      const { jcsSerialize } = await import("@/lib/signing/jcs");
      const ok = (f: unknown) => edVerify(null, Buffer.from(jcsSerialize(f as never), "utf8"), createPublicKey(publicKey.export({ format: "pem", type: "spki" })), Buffer.from(sig as string, "base64url"));
      assert.equal(ok(fields), true);
      for (const change of [sql`status = 'cancelled', cancel_reason = 'seller', cancelled_at = now()`, sql`status = 'expired', cancelled_at = now()`]) {
        const over = await newInvoice(db);
        await db.execute(sql`UPDATE invoices SET ${change} WHERE id = ${over}::uuid`);
        assert.equal((await get(over)).status, 410);
      }
      assert.equal((await get(await newInvoice(db, { expiresInMs: -1_000 }))).status, 410);
      const blocked = await newInvoice(db);
      const none = await handleInvoiceOffer(new NextRequest("http://x/"), blocked, { db, isBlocked: (wallet) => wallet === SHOP });
      assert.deepEqual([none.status, (await invoiceOf(db, blocked))!.cancelReason], [410, "wallet_blocked"]);
      const taken = await newInvoice(db);
      await call(taken, world().deps, (await signed()).header);
      assert.notEqual((await invoiceOf(db, taken))!.status, "open");
      const answer = await get(taken);
      assert.deepEqual([answer.status, "sig" in ((await answer.json()) as object)], [409, false]);
      assert.equal(ok({ ...fields, payTo: `0x${"33".repeat(20)}` }), false);
      await db.execute(sql`UPDATE invoices SET status = 'cancelled', cancel_reason = 'seller', cancelled_at = now() WHERE id = ${id}::uuid`);
      assert.equal((await get(id)).status, 410);
    } finally {
      delete process.env.INVOICE_OFFER_SIGNING_KEY;
    }
  });
});
