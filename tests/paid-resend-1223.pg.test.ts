// 2026-12-23 監査 高2: 有料の RWA の 2 本を、本物の Postgres の行と台帳で通す。facilitator は fetch の偽物。
// USDG の行は facilitator = 'none' で入り、cron は行の network のチェーンで読む。TEST_DATABASE_URL が要る。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const WALLET = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-12-payment-core-released-resend.sql",
];

if (!TEST_DB) {
  test("paid resend pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const realFetch = globalThis.fetch;
  let settles = 0;
  let settle: () => Response;
  const reply = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

  before(async () => {
    for (const f of SQL_FILES) {
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", f)], { stdio: "pipe" });
    }
    const { CDP_TEST_SECRET } = await import("./helpers/receive-payment-signers");
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
    globalThis.fetch = (async (url: string | URL | Request) => {
      const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
      if (path.endsWith("/verify")) return reply({ isValid: true });
      if (path.endsWith("/settle")) {
        settles++;
        return settle();
      }
      throw new Error("no network in this test");
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
  });

  for (const lane of ["base", "usdg"] as const) {
    test(`RWA ${lane}: one settle, one ledger row, the resend gets the record; a lost settle is closed by the cron on the right chain`, async () => {
      if (lane === "usdg") process.env.RWA_USDG_LANE = "open";
      const { getDb } = await import("@/lib/db/client");
      const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
      const { cachedFactsWith, __resetFactsCacheForTest } = await import("../packages/rwa/cache");
      const { signBasePayment, signUsdgPayment, freshAccount } = await import("./helpers/receive-payment-signers");
      const { b64json } = await import("@/lib/x402/base-usdc");
      const { ledgerForOpenRow, resolverByNetwork, sweepPaidCheckOpenRows } = await import("@/lib/paid-check/open-sweep");
      const { rowsOf } = await import("@/lib/settlements/upsert");
      const base = await import("../src/app/api/v1/rwa/paid/base/facts/[address]/route");
      const usdg = await import("../src/app/api/v1/rwa/paid/facts/[address]/route");
      const db = getDb();
      assert.ok(db);
      __resetFactsCacheForTest();
      await cachedFactsWith(WALLET, async () => ({ address: WALLET.toLowerCase(), chain_id: 4663, r1_status: "partial" }) as never);

      const path = lane === "base" ? "/api/v1/rwa/paid/base/facts" : "/api/v1/rwa/paid/facts";
      const sign = async (account = freshAccount()) =>
        b64json(lane === "base" ? await signBasePayment({ amount: "10000", account }) : await signUsdgPayment({ account }));
      const pay = (header: string) =>
        (lane === "base" ? base.GET : usdg.GET)(
          new NextRequest(`https://vet402.com${path}/${WALLET}?chain=4663`, { headers: { "PAYMENT-SIGNATURE": header } }),
          { params: Promise.resolve({ address: WALLET }) },
        ) as Promise<Response>;
      const rowOf = async (payer: string) =>
        rowsOf<Record<string, unknown>>(
          await db.execute(sql`
            SELECT a.state, a.facilitator, a.network, a.settle_calls, a.binding_value, l.route, l.tx AS ledger_tx
            FROM payment_authorizations a
            LEFT JOIN x402_overage_payments l ON l.payment_key = a.network || ':' || a.payer || ':' || a.nonce
            WHERE a.payer = ${payer.toLowerCase()}`),
        );

      settles = 0;
      const tx = `0x${randomBytes(32).toString("hex")}`;
      settle = () => reply({ success: true, transaction: tx });
      const account = freshAccount();
      const header = await sign(account);
      assert.equal((await pay(header)).status, 200);
      const again = await pay(header);
      assert.equal(again.status, 200);
      assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
      assert.equal((await again.json()).r1_status, "partial");
      assert.equal(settles, 1);
      const [row, ...more] = await rowOf(account.address);
      assert.equal(more.length, 0);
      assert.equal(row!.state, "settled");
      assert.equal(row!.facilitator, lane === "base" ? "cdp" : "none");
      assert.equal(row!.route, `rwa:paid:${lane}`);
      assert.equal(row!.ledger_tx, tx);

      // settle の返事が無い行。再送が来なくても、cron が行の network のチェーンで読んで閉じる。
      settle = () => reply({ error: "upstream" }, 504);
      const lost = freshAccount();
      assert.equal((await pay(await sign(lost))).headers.get("X-Payment-Status"), "unknown");
      const lateTx = `0x${randomBytes(32).toString("hex")}`;
      const asked: string[] = [];
      const answering = (name: string, answer: boolean) => ({
        resolve: async (a: { payer: string }) => {
          if (a.payer !== lost.address.toLowerCase()) return { kind: "pending" as const, reason: "another test" };
          asked.push(name);
          return answer ? { kind: "settled" as const, tx: lateTx } : { kind: "failed" as const, reason: "expired_unused" as const };
        },
      });
      const swept = await sweepPaidCheckOpenRows({
        store: createPgPaymentStore(db),
        resolver: resolverByNetwork(answering("base", lane === "base"), answering("usdg", lane === "usdg")),
        ledgerFor: ledgerForOpenRow,
        maxRows: 1000,
      });
      assert.deepEqual(asked, [lane]);
      assert.equal(swept.settled, 1);
      const [closed] = await rowOf(lost.address);
      assert.equal(closed!.state, "settled");
      assert.equal(closed!.route, `rwa:paid:${lane}`);
      assert.equal(closed!.ledger_tx, lateTx);
    });
  }
}
