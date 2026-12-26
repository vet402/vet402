// P が付与済みのあと Q の再送は Postgres でも settle しない（Pro と鍵なし Pro）。
import { after, before, test } from "node:test";
import { NO_CARD_SIDE } from "./helpers/no-card-side";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { SELLER_PLAN_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { b64json, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { authorizationOfPayment } from "./helpers/pro-usdc-fakes";

const TEST_DB = process.env.TEST_DATABASE_URL;
const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-11-pro-usdc-grants.sql",
  "2026-12-12-payment-core-released-resend.sql",
  "2026-12-12-pro-keyless.sql",
];

if (!TEST_DB) {
  test("pro sibling resend pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const applySql = () => {
    for (const file of SQL_FILES) {
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], { stdio: "pipe" });
    }
  };

  let releaseLock: Awaited<ReturnType<typeof holdPgFileLock>> | undefined;
  before(async () => {
    releaseLock = await holdPgFileLock(TEST_DB, SELLER_PLAN_PG_LOCK);
    applySql();
  });
  after(async () => {
    await releaseLock?.();
  });

  function nonceOf(header: string): string {
    const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as BasePaymentPayload;
    return authorizationOfPayment(payment).nonce.toLowerCase();
  }

  async function assertSiblingPg(
    name: "Pro" | "key-less Pro",
    pay: (header: string) => Promise<Response>,
    chain: import("./helpers/pro-usdc-fakes").FakeBaseChain,
    account: import("viem/accounts").PrivateKeyAccount,
    settles: { key: string; request: number }[],
    setMode: (mode: "unknown_executed" | "settled") => void,
    sign: (account: import("viem/accounts").PrivateKeyAccount, validFor?: number) => Promise<string>,
  ) {
    const pHeader = await sign(account);
    const pNonce = nonceOf(pHeader);
    setMode("unknown_executed");
    assert.equal((await pay(pHeader)).status, 503);
    setMode("settled");
    const qHeader = await sign(account, 900);
    const qNonce = nonceOf(qHeader);
    assert.notEqual(qNonce, pNonce);
    const qFirst = (await (await pay(qHeader)).json()) as Record<string, unknown>;
    assert.equal(settles.length, 1, `${name}: one settle for P`);
    assert.equal(chain.consumed(account.address, qNonce), false, `${name}: Q nonce unused on chain`);
    await pay(qHeader);
    assert.equal(settles.length, 1, `${name}: Q resend must not settle`);
    const pGrant = (await (await pay(pHeader)).json()) as Record<string, unknown>;
    assert.equal(pGrant.ok, true, `${name}: P granted ${JSON.stringify(pGrant)}`);
    const pTx = String(pGrant.tx ?? "");
    assert.match(pTx, /^0x/);
    assert.equal(String(qFirst.tx ?? ""), pTx, `${name}: Q carries P tx`);
    assert.equal(settles[0]!.key.toLowerCase().includes(pNonce.slice(2)), true);
  }

  test("postgres: Pro unused signature after grant does not settle on resend", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { handleProUsdc } = await import("@/lib/billing/pro-usdc-handler");
    const { PRO_USDC_PATH, PRO_USDC_PRICE_ATOMIC } = await import("@/lib/billing/pro-usdc-plan");
    const { createProUsdcChainResolver } = await import("@/lib/billing/pro-usdc-chain-resolver");
    const { FakeBaseChain, facilitatorFor } = await import("./helpers/pro-usdc-fakes");
    const { freshAccount, nowSec, signBasePayment } = await import("./helpers/receive-payment-signers");

    const db = getDb();
    assert.ok(db);
    const accountId = randomUUID();
    await db.execute(sql`
      INSERT INTO accounts (id, email, plan) VALUES (${accountId}, ${`${accountId}@sibling-pg.example`}, 'free')
      ON CONFLICT (id) DO NOTHING
    `);

    const chain = new FakeBaseChain(nowSec);
    const settles: { key: string; request: number }[] = [];
    let mode: "unknown_executed" | "settled" = "unknown_executed";
    const f = facilitatorFor(chain, { mode: () => mode, calls: settles, request: 0 });
    const store = createPgPaymentStore(db);
    const sign = async (acc: ReturnType<typeof freshAccount>, validFor = 900) =>
      b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account: acc, validBefore: nowSec() + validFor }));

    const pay = (header: string) =>
      handleProUsdc(
        new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, {
          method: "POST",
          headers: { authorization: "Bearer k", "PAYMENT-SIGNATURE": header },
        }),
        {
          authenticate: async () => ({ ok: true, ctx: { apiKeyId: randomUUID(), ownerId: accountId, plan: "free" } }) as never,
          loadAccount: async () => ({
            id: accountId,
            email: `${accountId}@sibling-pg.example`,
            plan: "free",
            stripeCustomerId: null,
            stripeSubscriptionId: null,
            proUntil: null,
          }),
          schemaReady: async () => true,
          paymentStore: async () => store,
          resolver: createProUsdcChainResolver(chain),
          ...f,
          nowMs: () => Date.now(),
        },
      );

    const wallet = freshAccount();
    await assertSiblingPg("Pro", pay, chain, wallet, settles, (m) => (mode = m), sign);
  });

  test("postgres: key-less Pro unused signature after grant does not settle on resend", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { createPgKeylessDirectory } = await import("@/lib/billing/pro-keyless-directory");
    const { handleProKeylessHttp } = await import("@/lib/billing/pro-keyless-handler");
    const { PRO_KEYLESS_PATH } = await import("@/lib/billing/pro-keyless-plan");
    const { PRO_USDC_PRICE_ATOMIC } = await import("@/lib/billing/pro-usdc-plan");
    const { createProUsdcChainResolver } = await import("@/lib/billing/pro-usdc-chain-resolver");
    const { FakeBaseChain, facilitatorFor } = await import("./helpers/pro-usdc-fakes");
    const { freshAccount, nowSec, signBasePayment } = await import("./helpers/receive-payment-signers");

    const db = getDb();
    assert.ok(db);
    const chain = new FakeBaseChain(nowSec);
    const settles: { key: string; request: number }[] = [];
    let mode: "unknown_executed" | "settled" = "unknown_executed";
    const f = facilitatorFor(chain, { mode: () => mode, calls: settles, request: 0 });
    const sign = async (acc: ReturnType<typeof freshAccount>, validFor = 900) =>
      b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account: acc, validBefore: nowSec() + validFor }));

    const pay = (header: string) =>
      handleProKeylessHttp(
        new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, { method: "POST", headers: { "PAYMENT-SIGNATURE": header } }),
        {
          ...NO_CARD_SIDE,
          store: createPgPaymentStore(db),
          directory: createPgKeylessDirectory(db),
          verifyPayment: f.verifyPayment,
          settlePayment: f.settlePayment,
          cdpConfigured: () => true as const,
          isOwnWallet: async () => false,
          resolver: createProUsdcChainResolver(chain),
        },
      );

    const wallet = freshAccount();
    await assertSiblingPg("key-less Pro", pay, chain, wallet, settles, (m) => (mode = m), sign);
  });
}