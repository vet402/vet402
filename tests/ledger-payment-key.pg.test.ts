// 2026-12-10 D1 B1・B3 を実 Postgres で確かめる。
// B1（scripts/sql/2026-12-11-ledger-payment-key.sql）:
//   - 同じ payment_key で 2 回 → 1 行。違う payment_key で同じ tx → 2 行。payment_key が NULL の同じ tx → 1 行
//   - SQL の後に古い `ON CONFLICT (tx)` → 例外（だからコードが先・SQL が後）。新しい対象なしの形は SQL の前でも後でも通る
//   - tx の一意制約の名前が SQL 製（_tx_key）でも drizzle 製（_tx_unique）でも外れる
// B3（GET /api/v1/paid/check・Base・芯の表は Postgres）:
//   - 応答が消えた後の同じヘッダ → 200 already_settled・台帳 1・settle 1 回
//   - 同時 2 本 → settle 1 回
//   - 別 URL の同じヘッダ → 409・行は変わらない
// TEST_DATABASE_URL required — run via npm run test:db.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import postgres from "postgres";
import { NextRequest } from "next/server";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("ledger payment_key DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  const SQL_DIR = join(process.cwd(), "scripts/sql");
  const psql = (file: string, searchPath?: string) =>
    execFileSync("psql", [TEST_DB!, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(SQL_DIR, file)], {
      stdio: "pipe",
      env: { ...process.env, ...(searchPath ? { PGOPTIONS: `-c search_path=${searchPath},public` } : {}) },
    });

  const tx = () => `0x${randomBytes(32).toString("hex")}`;
  const ins = (s: postgres.Sql, t: string, key: string | null, conflict: string) =>
    s.unsafe(
      `INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
       VALUES ('eip155:8453', 'x402', NULL, '2000', $1, 'paid-check', false, $2) ${conflict}`,
      [t, key],
    );
  const insOld = (s: postgres.Sql, t: string, conflict: string) =>
    s.unsafe(
      `INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet)
       VALUES ('eip155:8453', 'x402', NULL, '2000', $1, 'paid-check', false) ${conflict}`,
      [t],
    );

  test("the code inserts with a targetless ON CONFLICT (no `ON CONFLICT (tx)` left in the ledger writers)", () => {
    for (const f of ["src/lib/paid-check/ledger.ts", "src/lib/observatory/priority-retest.ts"]) {
      const src = readFileSync(join(process.cwd(), f), "utf8").replace(/^\s*(\*|\/\/).*$/gm, "");
      assert.ok(!/ON CONFLICT \(tx\)/.test(src), `${f} still has ON CONFLICT (tx)`);
    }
  });

  for (const shape of ["sql_file", "drizzle_push"] as const) {
    test(`B1 on an old ${shape} table: the new form works before the SQL, the old form fails after it, and the SQL runs twice`, async () => {
      const schema = `b1_${shape}_${randomBytes(4).toString("hex")}`;
      const admin = postgres(TEST_DB!, { max: 1, onnotice: () => {} });
      await admin.unsafe(`CREATE SCHEMA ${schema}`);
      const s = postgres(TEST_DB!, { max: 1, onnotice: () => {}, connection: { search_path: `${schema},public` } });
      try {
        if (shape === "sql_file") {
          psql("2026-11-30-paid-check.sql", schema);
        } else {
          await s.unsafe(`CREATE TABLE x402_overage_payments (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settled_at timestamptz NOT NULL DEFAULT now(), network text NOT NULL,
            rail text NOT NULL, payer text, amount_atomic text NOT NULL, tx text NOT NULL CONSTRAINT x402_overage_payments_tx_unique UNIQUE,
            route text NOT NULL, is_own_wallet boolean NOT NULL DEFAULT false)`);
        }
        const before = tx();
        // 新しいコードの形（対象なし）は SQL の前でも tx の一意に当たる
        await insOld(s, before, "ON CONFLICT DO NOTHING");
        await insOld(s, before, "ON CONFLICT DO NOTHING");
        assert.equal((await s`SELECT count(*)::int AS n FROM x402_overage_payments WHERE tx = ${before}`)[0].n, 1);

        psql("2026-12-11-ledger-payment-key.sql", schema);
        psql("2026-12-11-ledger-payment-key.sql", schema); // 2 回流しても通る
        const uniques = await s`SELECT conname FROM pg_constraint WHERE conrelid = 'x402_overage_payments'::regclass AND contype = 'u'`;
        assert.deepEqual([...uniques].map((u) => u.conname), [], "no tx-only unique constraint is left, whatever its name");

        // SQL の後に古い ON CONFLICT (tx) → 例外（42P10）
        await assert.rejects(() => insOld(s, tx(), "ON CONFLICT (tx) DO NOTHING"), (e: { code?: string }) => e.code === "42P10");
        // 新しい形は SQL の後も通る（payment_key が NULL の同じ tx は 1 行）
        await insOld(s, before, "ON CONFLICT DO NOTHING");
        assert.equal((await s`SELECT count(*)::int AS n FROM x402_overage_payments WHERE tx = ${before}`)[0].n, 1);
      } finally {
        await s.end();
        await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
        await admin.end();
      }
    });
  }

  test("B1: same payment_key twice -> 1 row; other payment_key, same tx -> 2 rows; NULL payment_key, same tx -> 1 row", async () => {
    psql("2026-11-30-paid-check.sql");
    psql("2026-12-11-ledger-payment-key.sql");
    const s = postgres(TEST_DB!, { max: 1, onnotice: () => {} });
    try {
      const t1 = tx();
      const k1 = `eip155:8453:0x${"aa".repeat(20)}:${tx()}`;
      await ins(s, t1, k1, "ON CONFLICT DO NOTHING");
      await ins(s, t1, k1, "ON CONFLICT DO NOTHING");
      assert.equal((await s`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${k1}`)[0].n, 1);

      const k2 = `eip155:8453:0x${"aa".repeat(20)}:${tx()}`;
      await ins(s, t1, k2, "ON CONFLICT DO NOTHING");
      assert.equal((await s`SELECT count(*)::int AS n FROM x402_overage_payments WHERE tx = ${t1}`)[0].n, 2, "two authorizations in one tx: two ledger rows (D4)");

      const t2 = tx();
      const { recordOveragePayment } = await import("@/lib/paid-check/ledger");
      await recordOveragePayment({ network: "eip155:8453", rail: "x402", payer: null, amountAtomic: "2000", tx: t2 }, null);
      await recordOveragePayment({ network: "eip155:8453", rail: "x402", payer: null, amountAtomic: "2000", tx: t2 }, null);
      assert.equal((await s`SELECT count(*)::int AS n FROM x402_overage_payments WHERE tx = ${t2}`)[0].n, 1);
    } finally {
      await s.end();
    }
  });

  // ---------- B3: handler × Postgres ----------
  const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  const SELLER = "https://api.example.org/x";
  const VERDICT = { canonical_url: SELLER, not_in_catalog: false, recommendation: "ALLOW" };
  const TYPES = {
    TransferWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  } as const;

  async function prepare() {
    psql("2026-11-30-paid-check.sql");
    psql("2026-12-11-ledger-payment-key.sql");
    psql("2026-12-11-payment-core.sql");
    psql("2026-12-12-payment-core-released-resend.sql");
    psql("2026-12-12-paid-find-product.sql");
    process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
    delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
    delete process.env.PAID_CHECK_PRICE_ATOMIC;
    const { USDC, b64json, paymentRequirements } = await import("@/lib/x402/base-usdc");
    const account = privateKeyToAccount(generatePrivateKey());
    const now = BigInt(Math.floor(Date.now() / 1000));
    const auth = {
      from: account.address,
      to: BASE_PAYTO as `0x${string}`,
      value: "2000",
      validAfter: (now - 60n).toString(),
      validBefore: (now + 120n).toString(),
      nonce: `0x${randomBytes(32).toString("hex")}`,
    };
    const signature = await account.signTypedData({
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
      types: TYPES,
      primaryType: "TransferWithAuthorization",
      message: { from: auth.from, to: auth.to, value: 2000n, validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce as `0x${string}` },
    });
    const hdr = b64json({ x402Version: 2, accepted: paymentRequirements({ amount: "2000", payTo: BASE_PAYTO }), payload: { signature, authorization: auth } } as never);
    const req = (seller = SELLER) =>
      new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(seller)}`, { headers: { "PAYMENT-SIGNATURE": hdr } });
    const payer = account.address.toLowerCase();
    const s = postgres(TEST_DB!, { max: 1, onnotice: () => {} });
    const row = async () => (await s`SELECT * FROM payment_authorizations WHERE network = 'eip155:8453' AND payer = ${payer} AND nonce = ${auth.nonce}`)[0];
    const ledgerRows = async () =>
      (await s`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${`eip155:8453:${payer}:${auth.nonce}`}`)[0].n as number;
    return { req, row, ledgerRows, end: () => s.end(), payer: account.address };
  }

  function facilitator(payer: string, delayMs = 0) {
    let settles = 0;
    const settledTx = tx();
    return {
      get settles() {
        return settles;
      },
      deps: {
        handleCheck: async () => new Response(JSON.stringify(VERDICT), { status: 200, headers: { "content-type": "application/json" } }),
        verifyPayment: async () => ({ isValid: true, payer }),
        settlePayment: async () => {
          settles++;
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          return { kind: "settled" as const, result: { success: true, transaction: settledTx, network: "eip155:8453", payer } };
        },
        ownWalletContext: null,
        recordOverage: async () => assert.fail("the legacy ledger is not used once the core table exists"),
      },
    };
  }

  test("B3 (D2): after the answer was lost, the same header gets 200 already_settled with the saved PAYMENT-RESPONSE; one settle, one ledger row", async () => {
    const p = await prepare();
    try {
      const { handlePaidCheck } = await import("@/lib/paid-check/handler");
      const f = facilitator(p.payer);
      // paymentStore を渡さない: DB に表があるので芯（Postgres）を通る（paymentCoreSchemaReady）
      const first = await handlePaidCheck(p.req(), f.deps);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get("X-Payment-Status"), "settled");
      const saved = first.headers.get("PAYMENT-RESPONSE");
      // 応答は払い手に届かなかった。同じヘッダを送り直す。
      const again = await handlePaidCheck(p.req(), f.deps);
      assert.equal(again.status, 200);
      assert.equal(again.headers.get("X-Payment-Status"), "already_settled");
      assert.equal(again.headers.get("PAYMENT-RESPONSE"), saved);
      assert.deepEqual(await again.json(), VERDICT);
      assert.equal(f.settles, 1);
      assert.equal(await p.ledgerRows(), 1);
      assert.equal((await p.row()).state, "settled");
    } finally {
      await p.end();
    }
  });

  test("B3 (D6): the same header twice at once settles once; both get the answer", async () => {
    const p = await prepare();
    try {
      const { handlePaidCheck } = await import("@/lib/paid-check/handler");
      const f = facilitator(p.payer, 700);
      const [a, b] = await Promise.all([handlePaidCheck(p.req(), f.deps), handlePaidCheck(p.req(), f.deps)]);
      assert.equal(f.settles, 1);
      assert.deepEqual([a.status, b.status], [200, 200]);
      assert.deepEqual([a.headers.get("X-Payment-Status"), b.headers.get("X-Payment-Status")].sort(), ["already_settled", "settled"]);
      assert.equal(await p.ledgerRows(), 1);
    } finally {
      await p.end();
    }
  });

  test("B3: the same header sent to another URL gets 409 and leaves the row as it was", async () => {
    const p = await prepare();
    try {
      const { handlePaidCheck } = await import("@/lib/paid-check/handler");
      const f = facilitator(p.payer);
      assert.equal((await handlePaidCheck(p.req(), f.deps)).status, 200);
      const before = await p.row();
      const other = await handlePaidCheck(p.req("https://api.example.org/other"), f.deps);
      assert.equal(other.status, 409);
      const body = await other.json();
      assert.equal(body.error, "payment_bound_to_another_request");
      assert.equal("charged" in body, false);
      assert.deepEqual(await p.row(), before, "row unchanged, updated_at included");
      assert.equal(f.settles, 1);
      assert.equal(await p.ledgerRows(), 1);
    } finally {
      await p.end();
    }
  });
}
