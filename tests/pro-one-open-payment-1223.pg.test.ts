// 2026-12-23 中4・低1: 同じ財布の 2 つ以上の署名が同時に来ても、動くお金は 1 回だけ。
// DB の一意の索引がある時（移行の後）と無い時（移行の前）の両方で確かめる。facilitator とチェーンは偽物。
// TEST_DATABASE_URL が要る。npm run test:db。
import { after, before, test } from "node:test";
import { NO_CARD_SIDE } from "./helpers/no-card-side";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { PrivateKeyAccount } from "viem/accounts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const INDEX = "payment_authorizations_one_open_pro_per_account";
const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-11-pro-usdc-grants.sql",
  "2026-12-12-payment-core-released-resend.sql",
  "2026-12-12-pro-keyless.sql",
];
const INDEX_SQL = "2026-12-23-pro-one-open-per-account.sql";

if (!TEST_DB) {
  test("pro one open payment pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const psql = (...args: string[]) => execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", ...args], { stdio: "pipe", encoding: "utf8" });
  const apply = (file: string) => psql("-f", join(process.cwd(), "scripts/sql", file));

  before(() => {
    for (const f of SQL_FILES) apply(f);
  });
  after(() => {
    apply(INDEX_SQL);
  });

  async function world() {
    const { getDb } = await import("@/lib/db/client");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { createPgKeylessDirectory } = await import("@/lib/billing/pro-keyless-directory");
    const { handleProKeylessHttp } = await import("@/lib/billing/pro-keyless-handler");
    const { PRO_KEYLESS_PATH } = await import("@/lib/billing/pro-keyless-plan");
    const { PRO_USDC_PRICE_ATOMIC } = await import("@/lib/billing/pro-usdc-plan");
    const { createProUsdcChainResolver } = await import("@/lib/billing/pro-usdc-chain-resolver");
    const { b64json } = await import("@/lib/x402/base-usdc");
    const { FakeBaseChain, facilitatorFor } = await import("./helpers/pro-usdc-fakes");
    const { signBasePayment, nowSec, freshAccount } = await import("./helpers/receive-payment-signers");
    const db = getDb();
    assert.ok(db);
    const chain = new FakeBaseChain(nowSec);
    const settles: { key: string; request: number }[] = [];
    const f = facilitatorFor(chain, { mode: "slow_settled", slowMs: 60, calls: settles, request: 0 });
    // どの要求も verify を終えるまで待たせ、行を入れる段を同時に通す。
    let waiting = 0;
    let open: () => void = () => {};
    const gate = { size: 0, ready: Promise.resolve() };
    const arm = (n: number) => {
      waiting = 0;
      gate.size = n;
      gate.ready = new Promise<void>((r) => (open = r));
    };
    const deps = {
      store: createPgPaymentStore(db),
      ...NO_CARD_SIDE,
      directory: createPgKeylessDirectory(db),
      verifyPayment: (async (...a: Parameters<NonNullable<typeof f.verifyPayment>>) => {
        const v = await f.verifyPayment!(...a);
        if (gate.size > 0) {
          if (++waiting >= gate.size) open();
          await gate.ready;
        }
        return v;
      }) as typeof f.verifyPayment,
      settlePayment: f.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: createProUsdcChainResolver(chain),
    };
    const sign = async (account: PrivateKeyAccount) =>
      b64json(await signBasePayment({ amount: PRO_USDC_PRICE_ATOMIC, account, validBefore: nowSec() + 900 }));
    const pay = (header: string) =>
      handleProKeylessHttp(new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, { method: "POST", headers: { "PAYMENT-SIGNATURE": header } }), deps);
    return { settles, sign, pay, arm, freshAccount };
  }

  test("the migration makes a gate the database enforces: a second open Pro row of one account is refused, a closed one is not", () => {
    psql("-c", `DROP INDEX IF EXISTS ${INDEX}`);
    apply(INDEX_SQL);
    const account = randomUUID();
    const insert = () =>
      psql(
        "-v",
        "VERBOSITY=verbose",
        "-c",
        `INSERT INTO payment_authorizations (network, payer, nonce, auth_hash, pay_to, asset, value_atomic, valid_after, valid_before,
           rail, product, facilitator, binding_kind, binding_value, origin, state)
         VALUES ('eip155:8453', '0x${"ab".repeat(20)}', '0x${randomBytes(32).toString("hex")}', '0x${"11".repeat(32)}', '0x6777e11fb0a7917b8110b7dab9188aa3f6d23986',
           '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 49000000, 1, 2, 'x402_exact', 'pro_usdc', 'cdp', 'account', '${account}', 'request', 'received')`,
      );
    const close = () => psql("-c", `UPDATE payment_authorizations SET state='failed', failure_reason='expired_unused', failed_at=now() WHERE binding_value='${account}' AND state='received'`);
    insert();
    assert.throws(() => insert(), (e: { stderr?: string }) => /23505/.test(e.stderr ?? "") && (e.stderr ?? "").includes(INDEX));
    close();
    insert();
    close();
  });

  for (const indexed of [false, true]) {
    for (const n of [2, 6]) {
      test(`${n} new signatures of one new wallet at once, unique index ${indexed ? "on" : "off"}: at most one is charged, none fails`, async () => {
        psql("-c", `DROP INDEX IF EXISTS ${INDEX}`);
        if (indexed) apply(INDEX_SQL);
        const w = await world();
        for (let round = 0; round < 5; round++) {
          w.settles.length = 0;
          const account = w.freshAccount();
          const headers = await Promise.all(Array.from({ length: n }, () => w.sign(account)));
          w.arm(n);
          const answers = await Promise.all(headers.map((h) => w.pay(h)));
          const bodies = (await Promise.all(answers.map((r) => r.json()))) as Record<string, unknown>[];
          assert.ok(w.settles.length <= 1, `settled ${w.settles.length} times`);
          for (const [i, r] of answers.entries()) {
            assert.ok(r.status === 200 || r.status === 202, `${r.status} ${JSON.stringify(bodies[i])}`);
            if (r.status === 202) assert.notEqual(bodies[i]!.charged, undefined);
          }
          assert.equal(bodies.filter((b) => b.ok === true && b.extended === true).length <= 1, true);
          assert.ok(bodies.filter((b) => typeof b.api_key === "string").length <= 1);
          // 全部を送り直しても、動くお金は合わせて 1 回だけ。どの署名も結果を受け取る。
          w.arm(0);
          for (const h of headers) {
            const again = await w.pay(h);
            const body = (await again.json()) as Record<string, unknown>;
            assert.equal(again.status, 200, JSON.stringify(body));
          }
          assert.equal(w.settles.length, 1);
        }
      });
    }
  }

  test("the SQL stops before it changes anything when an account already has two open rows", async () => {
    psql("-c", `DROP INDEX IF EXISTS ${INDEX}`);
    // 行は消せない（トリガーが拒む）ので、実行ごとに別の口座と nonce にする。
    const account = randomUUID();
    const row = () =>
      `INSERT INTO payment_authorizations (network,payer,nonce,rail,product,facilitator,auth_hash,pay_to,asset,value_atomic,valid_after,valid_before,binding_kind,binding_value,origin,state)
       VALUES ('eip155:8453','0x${"1".repeat(40)}','0x${randomBytes(32).toString("hex")}','x402_exact','pro_usdc','cdp','h','p','a',1,0,1,'account','${account}','request','received')`;
    psql("-c", row(), "-c", row());
    assert.throws(() => apply(INDEX_SQL), /more than one open payment row/);
    assert.equal(psql("-At", "-c", `SELECT to_regclass('public.${INDEX}') IS NULL`).trim(), "t");
    psql("-c", `UPDATE payment_authorizations SET state='failed', failure_reason='expired_unused', failed_at=now() WHERE binding_value='${account}'`);
    apply(INDEX_SQL);
    apply(INDEX_SQL);
  });
}
