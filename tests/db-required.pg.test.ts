// 使い捨ての localhost DB で scripts/db-required.ts を見る。
// TEST_DATABASE_URL が要る。終わったらこのファイルは DB を消さない（呼び手が作って消す）。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const SCRIPT = join(process.cwd(), "scripts/db-required.ts");

const SELLER_PLAN_BASE = "scripts/sql/2026-12-12-seller-plan.sql";
const SELLER_PLAN_FOLLOWUPS = [
  "scripts/sql/2026-12-20-seller-plan-proof-token-hash.sql",
  "scripts/sql/2026-12-20-seller-plan-refused-nonces.sql",
  "scripts/sql/2026-12-20-seller-plan-verifying-state.sql",
] as const;
const PAYMENT_CORE = "scripts/sql/2026-12-11-payment-core.sql";
const RELEASED_RESEND = "scripts/sql/2026-12-12-payment-core-released-resend.sql";
const DECISION_LOG = "scripts/sql/2026-12-30-decision-log.sql";
const SOLANA_DATA_FIX = "scripts/sql/2026-12-12-solana-late-settle-3a985482.sql";

function psqlCommand(command: string) {
  const r = spawnSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-c", command], { encoding: "utf8" });
  assert.equal(r.status, 0, `${command}\n${r.stderr}\n${r.stdout}`);
}

function applySql(file: string) {
  const r = spawnSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), file)], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${file}\n${r.stderr}\n${r.stdout}`);
}

function runGate(args: string[], extraEnv: Record<string, string | undefined> = {}) {
  return spawnSync(TSX, [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: process.env.PATH,
      DATABASE_URL: TEST_DB,
      ...extraEnv,
    },
  });
}

if (!TEST_DB) {
  test("db-required pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);

  before(() => {
    const push = spawnSync(
      "npx",
      [
        "drizzle-kit",
        "push",
        "--force",
        "--dialect=postgresql",
        "--schema=./src/lib/db/schema.ts",
        `--url=${TEST_DB}`,
      ],
      { encoding: "utf8", cwd: process.cwd() },
    );
    assert.equal(push.status, 0, `${push.stderr}\n${push.stdout}`);
    // drizzle が先に作った表は CREATE TABLE IF NOT EXISTS で CHECK が足されない。SQL の形で作り直す。
    spawnSync(
      "psql",
      [
        TEST_DB,
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        "DROP TABLE IF EXISTS protect_outcome_payers_internal, protect_outcomes, funnel_events CASCADE",
      ],
      { encoding: "utf8" },
    );
    // drizzle schema に無い索引・CHECK・seller_plan 表は、日付つき SQL で本番と同じ名前にする。
    for (const file of [
      // 前の版の payment_authorizations_guard（released → settling の pro_usdc の条件が無い）。
      PAYMENT_CORE,
      "scripts/sql/2026-12-12-keyless-caller-daily.sql",
      "scripts/sql/2026-12-12-paid-find-product.sql",
      "scripts/sql/2026-12-12-pro-keyless.sql",
      "scripts/sql/2026-12-12-seller-page-views-daily.sql",
      SELLER_PLAN_BASE,
      "scripts/sql/2026-12-14-host-lookup-daily.sql",
      "scripts/sql/2026-12-14-mpp-unused-prepaid.sql",
      "scripts/sql/2026-12-16-quota-notices.sql",
      "scripts/sql/2026-12-18-endpoint-on-temporary-host.sql",
      "scripts/sql/2026-12-18-payment-approval.sql",
      "scripts/sql/2026-12-18-protect-outcomes.sql",
      "scripts/sql/2026-12-19-endpoints-402index-active-idx.sql",
      "scripts/sql/2026-12-19-price-reference-capability-tags.sql",
      "scripts/sql/2026-12-19-protect-declarations.sql",
    ]) {
      applySql(file);
    }
  });

  test("seller-plan.sql だけなら 12-20 の3本が足りないと出て --enforce は 1", () => {
    const r = runGate(["--enforce"]);
    const text = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 1, text);
    for (const file of SELLER_PLAN_FOLLOWUPS) {
      assert.equal(text.includes(file), true, `${file} が出力に無い\n${text}`);
    }
  });

  test("前の版の関数だけなら released-resend が足りないと出る・データ修正は確かめていないと出る", () => {
    const r = runGate(["--enforce"]);
    const text = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 1, text);
    assert.equal(text.includes(`apply ${RELEASED_RESEND}`), true, text);
    assert.match(text, /function payment_authorizations_guard contains OLD\.product = 'pro_usdc'/);
    assert.equal(text.includes(`確かめていない SQL 2 本: ${SOLANA_DATA_FIX}, scripts/sql/2026-12-31-daily-record-signatures.sql`), true, text);
  });

  test("別の schema に新しい版があっても public の前の版なら足りない", () => {
    psqlCommand("CREATE SCHEMA IF NOT EXISTS db_required_other");
    try {
      psqlCommand(
        "CREATE OR REPLACE FUNCTION db_required_other.payment_authorizations_guard() RETURNS integer AS $$ " +
          "BEGIN IF 'x' = 'x' THEN RETURN 1; END IF; -- OLD.product = 'pro_usdc'\n RETURN 0; END; $$ LANGUAGE plpgsql",
      );
      const r = runGate(["--enforce"]);
      const text = `${r.stdout}${r.stderr}`;
      assert.equal(r.status, 1, text);
      assert.equal(text.includes(`apply ${RELEASED_RESEND}`), true, text);
    } finally {
      psqlCommand("DROP SCHEMA IF EXISTS db_required_other CASCADE");
    }
  });

  test("released-resend を当てると、その行は消える", () => {
    applySql(RELEASED_RESEND);
    const r = runGate(["--enforce"]);
    const text = `${r.stdout}${r.stderr}`;
    assert.equal(text.includes(RELEASED_RESEND), false, text);
  });

  // 他に足りない物が無い状態で、decision-log の SQL だけが 1 と 0 を分ける事を見る。
  const FLAGS_OFF = { MANDATE_VERIFY_ENABLED: "", PROTECT_DECLARATION_V2_ENABLED: "", PRICE_REFERENCE_ENABLED: "" };

  test("12-20 の3本を当てても、decision-log の SQL が無ければ --enforce は 1", () => {
    for (const file of SELLER_PLAN_FOLLOWUPS) applySql(file);
    const r = runGate(["--enforce"], FLAGS_OFF);
    const text = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 1, text);
    const asked = new Set([...text.matchAll(/apply (scripts\/sql\/\S+\.sql)/g)].map((m) => m[1]));
    assert.deepEqual([...asked], [DECISION_LOG], text);
  });

  test("decision-log の SQL も当てると --enforce は 0", () => {
    applySql(DECISION_LOG);
    const r = runGate(["--enforce"], FLAGS_OFF);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });

  test("旗 off なら mandate の表が無くても 0", () => {
    spawnSync("psql", [TEST_DB, "-v", "ON_ERROR_STOP=1", "-c", "DROP TABLE IF EXISTS mandate_used_nonces"], {
      encoding: "utf8",
    });
    const r = runGate(["--enforce"], { MANDATE_VERIFY_ENABLED: "" });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });

  test("旗 on なら mandate の表が無いと 1", () => {
    const r = runGate(["--enforce"], { MANDATE_VERIFY_ENABLED: "true" });
    const text = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 1, text);
    assert.equal(text.includes("scripts/sql/2026-12-20-mandate-used-nonces.sql"), true, text);
  });

  test("旗 on で表を当てると 0", () => {
    applySql("scripts/sql/2026-12-20-mandate-used-nonces.sql");
    const r = runGate(["--enforce"], { MANDATE_VERIFY_ENABLED: "true" });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });

  test("DB に繋がらないとき --enforce は 2", () => {
    const r = spawnSync(TSX, [SCRIPT, "--enforce"], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        DATABASE_URL: "postgres://127.0.0.1:1/db_required_gate_unreachable",
      },
    });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  });

  after(() => {
    // 表の後始末は DB ごと drop する側に任せる。
  });
}
