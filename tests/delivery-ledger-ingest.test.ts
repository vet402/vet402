// ============================================================
// vet402-solana の公開データの台帳の写し（delivery-ledger-ingest.ts）— DB 無しの部分。
//   - 読めない・形の違う記録は数えて止めない。method の無い記録（Tempo の MPP）は写さない。
//   - 1 記録 → 1 行: L1 ランナーが同じ状況（払った・500 / 払った・200）で書く値。
//   - 帰属: xona 相当（払った・500 が 2 つの UTC 日）は売り手の側（確定）・お金が動いた → 判定の BLOCK の材料。
//     届いた記録は届いた。要求の URL が確かめられない記録は売り手の側に数えない（推測で埋めない）。
//   - 公開の L1 総数の読み手は、全部 notDeliveryLedgerPurchaseSql を通す。
// DB を通した判定（decide が BLOCK）と総数の不変は tests/delivery-ledger-ingest.pg.test.ts。
//
// Run: npx tsx --test tests/delivery-ledger-ingest.test.ts
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DELIVERY_LEDGER_ENDPOINT_SOURCE,
  groupLedgerRecords,
  ledgerDataDirOf,
  ledgerObservationProblem,
  loadLedgerRecords,
  mapLedgerPurchase,
  type LedgerObservation,
  type LedgerPurchaseRow,
} from "@/lib/observatory/delivery-ledger-ingest";
import { notDeliveryLedgerPurchaseSql, reliabilitySql } from "@/lib/observatory/l1-public-aggregate";
import { notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";
import { settlementSourceOf, settlementSourceSql } from "@/lib/observatory/settlement-source";
import { isDelivered } from "@/lib/observatory/delivery";
import { classifySellerRow, sellerCandidateDay, type SellerRowFacts } from "@/lib/sellers/fix-modes";
import { PgDialect } from "drizzle-orm/pg-core";

const ROOT = join(import.meta.dirname, "..");
const RECORDS = join(import.meta.dirname, "fixtures/delivery-ledger/data/records");
const XONA = "https://api.xona-agent.com/token/pumpfun-trending";

function loadFixture() {
  const loaded = loadLedgerRecords(RECORDS);
  const planned = groupLedgerRecords({ records: loaded.records, dataDir: ledgerDataDirOf(RECORDS) });
  return { loaded, planned };
}

function groupOf(url: string): LedgerPurchaseRow[] {
  const g = loadFixture().planned.groups.find((x) => x.canonicalUrl === url);
  assert.ok(g, `group for ${url}`);
  return g.rows;
}

/** readRecordSides（sellers/reader.ts ROW_COLUMNS）が、宣言の無い出品・{} の無い URL の行に組む事実と同じ形。 */
function rowFactsOf(r: LedgerPurchaseRow): SellerRowFacts {
  const meta = r.values.rawResponseMeta;
  const m: Record<string, unknown> = {};
  if (typeof meta.requestBody === "string") m.requestBody = meta.requestBody;
  if (typeof meta.requestQuery === "string") m.requestQuery = meta.requestQuery;
  return {
    endpointId: "ledger-ep",
    status: r.values.status,
    httpStatusPaid: r.values.httpStatusPaid,
    txHash: r.values.txHash,
    attemptedAt: r.attemptedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
    network: r.values.network,
    method: r.method,
    meta: Object.keys(m).length ? m : null,
    schema: null,
    declaredInput: null,
    unpaidStatus: null,
    selection: null,
    verifyReason: r.values.settlementVerifyReason,
    payloadNonEmpty: r.values.payloadNonEmpty,
    settlementConfirmed: null,
    amountUnits: r.values.amountUnits,
    payer: r.values.payer,
    payTo: r.values.payTo,
    asset: r.values.asset,
    listingMaxTimeoutSeconds: null,
    declaresHeaders: false,
    pathTemplate: false,
    authNonce: null,
    exampleInput: false,
  } as SellerRowFacts;
}

test("load: unreadable and malformed records are counted, not thrown; Tempo records without a method are skipped", () => {
  const { loaded, planned } = loadFixture();
  assert.equal(loaded.records.length, 10);
  assert.equal(loaded.unreadable.length, 1);
  assert.equal(loaded.malformed.length, 1);
  assert.match(loaded.malformed[0]!.reason, /verdict missing/);
  assert.equal(planned.skipped.method_not_recorded, 1);
  assert.deepEqual(
    planned.groups.map((g) => `${g.method} ${g.canonicalUrl} ${g.rows.length}`),
    [
      "GET https://api.xona-agent.com/token/pumpfun-trending 5",
      "GET https://earlythunder.com/api/x402/v1/scores 2",
      "GET https://werner.ddns.net/price 2",
    ],
  );
});

test("ledgerObservationProblem rejects a record that is not an x402-observation or lacks payment fields", () => {
  assert.match(String(ledgerObservationProblem({ type: "other" })), /type/);
  const ok = JSON.parse(
    readFileSync(join(RECORDS, "2026-11-10/obs_2026-11-10_007373.json"), "utf8"),
  ) as LedgerObservation;
  assert.equal(ledgerObservationProblem(ok), null);
  assert.match(String(ledgerObservationProblem({ ...ok, payment: { ...ok.payment, amount: "1.5" } })), /amount/);
});

test("map: xona (paid, HTTP 500) is a settled row with the L1 runner's values and the ledger marks", () => {
  const rows = groupOf(XONA);
  assert.equal(rows.length, 5);
  for (const r of rows) {
    assert.equal(r.values.status, "settled");
    assert.equal(r.values.httpStatusPaid, 500);
    assert.equal(r.values.network, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
    assert.equal(r.values.payTo, "9VaDVp1Wb78G4Wm6VuTiMrpESjrUymXefQTHcJGRSTEA", "Solana base58 keeps its case");
    assert.equal(r.values.amountUnits, "100000");
    assert.equal(r.values.spentUnits, "100000");
    assert.equal(r.values.settlementVerified, true);
    assert.equal(r.values.settlementVerifyReason, "delivery_ledger_public_record");
    assert.equal(r.values.l2Schema, "no_declaration");
    assert.equal(isDelivered(r.values), false);
    const meta = r.values.rawResponseMeta;
    assert.equal(meta.deliveryLedgerIngest, true);
    assert.match(String(meta.ledgerRecordId), /^obs_/);
    assert.equal(meta.ledgerVerdictCode, "NOT_DELIVERED");
    assert.equal(meta.requestUrlEvidence, "dataset_request_url_bare");
    assert.equal(meta.requestBody, "none");
    assert.equal(meta.requestQuery, "empty");
    assert.equal(settlementSourceOf({ txHash: r.values.txHash, lateSettlement: meta.lateSettlement }), "vet402_lane_record");
  }
  // 2026-09-28 の census の記録は request.ts が無い → response.receivedAt を試行時刻に使う。
  const census = rows.find((r) => r.values.rawResponseMeta.ledgerRecordId === "obs_2026-09-28_000164");
  assert.equal(census?.attemptedAtSource, "response.receivedAt");
  assert.equal(census?.attemptedAt.toISOString(), "2026-09-28T08:28:56.730Z");
});

test("map: delivered records are delivered; a record whose request URL carried a query gets no input record", () => {
  for (const r of groupOf("https://earlythunder.com/api/x402/v1/scores")) {
    assert.equal(r.values.httpStatusPaid, 200);
    assert.equal(isDelivered(r.values), true);
  }
  for (const r of groupOf("https://werner.ddns.net/price")) {
    assert.equal(isDelivered(r.values), true);
    assert.equal(r.values.rawResponseMeta.requestUrlEvidence, "dataset_row_unavailable");
    assert.equal("requestQuery" in r.values.rawResponseMeta, false);
    assert.equal("requestBody" in r.values.rawResponseMeta, false);
  }
});

test("map: a record without a method or without a settled payment is not copied", () => {
  const ok = JSON.parse(
    readFileSync(join(RECORDS, "2026-11-10/obs_2026-11-10_007373.json"), "utf8"),
  ) as LedgerObservation;
  assert.deepEqual(mapLedgerPurchase({ ...ok, request: { ...ok.request, method: null } }, "dataset_request_url_bare"), {
    ok: false,
    reason: "method_not_recorded",
  });
  assert.deepEqual(
    mapLedgerPurchase({ ...ok, verdict: { ...ok.verdict, checks: { ...ok.verdict.checks, paymentSettled: false } } }, "dataset_request_url_bare"),
    { ok: false, reason: "payment_not_settled" },
  );
});

test("attribution: xona's paid 500s on two UTC days are the seller's side (confirmed) with money moved", () => {
  const facts = groupOf(XONA).map(rowFactsOf);
  const days = facts.map((f) => sellerCandidateDay(f)).filter((d): d is string => d !== null);
  assert.ok(new Set(days).size >= 2, `seller-side candidate days: ${days.join(",")}`);
  for (const f of facts) {
    const c = classifySellerRow(f, { sellerFailureDays: days });
    assert.equal(c.bucket, "seller");
    assert.equal(c.confirmedSeller, true);
    assert.equal(c.money, "moved");
    assert.equal(c.delivered, false);
    assert.equal(c.mode?.key, "server_error_paid");
  }
});

test("attribution: delivered ledger rows are delivered, never seller-side failures", () => {
  for (const f of groupOf("https://earlythunder.com/api/x402/v1/scores").map(rowFactsOf)) {
    const c = classifySellerRow(f);
    assert.equal(c.delivered, true);
    assert.equal(c.bucket, "delivered");
  }
});

test("attribution: without the request URL evidence the same paid 500 is not put on the seller", () => {
  const facts = groupOf(XONA).map((r) => ({ ...rowFactsOf(r), meta: null }));
  for (const f of facts) {
    const c = classifySellerRow(f, { sellerFailureDays: ["2026-11-10", "2026-11-11"] });
    assert.notEqual(c.bucket, "seller");
    assert.equal(c.mode?.key, "input_unrecorded");
  }
});

test("listing exclusion and public-total predicate both name vet402_delivery_ledger", () => {
  const dialect = new PgDialect();
  const q = dialect.sqlToQuery(notSellerRetestRequestSourceSql());
  assert.ok(q.params.includes(DELIVERY_LEDGER_ENDPOINT_SOURCE));
  assert.equal(
    notDeliveryLedgerPurchaseSql("pu"),
    "NOT EXISTS (SELECT 1 FROM x402_endpoints dle WHERE dle.id = pu.endpoint_id AND dle.source = 'vet402_delivery_ledger')",
  );
  assert.match(notDeliveryLedgerPurchaseSql(), /dle\.id = x402_l1_purchases\.endpoint_id/);
  assert.throws(() => notDeliveryLedgerPurchaseSql("pu; drop"));
  assert.ok(reliabilitySql(30).includes(notDeliveryLedgerPurchaseSql()));
  assert.match(settlementSourceSql("pu"), /'delivery_ledger_public_record'/);
});

/**
 * 公開の L1 総数を出す読み手（2026-12-06 に外した所）。ファイルごとに、notDeliveryLedgerPurchaseSql を通した
 * 回数の下限。読み手を足す・消すときはここも直す（数え漏れを黙って通さない）。
 */
const PUBLIC_TOTAL_READERS: Readonly<Record<string, number>> = {
  "src/lib/observatory/reader.ts": 5, // getObservatoryStats: l1 総数・byChain・byFacilitator・lastAttemptAt・時刻窓
  "src/lib/observatory/l1-public-aggregate.ts": 1, // reliabilitySql（/reliability の L1）
  "src/lib/reliability/report.ts": 1, // /reliability の返金の母集団
  "src/lib/observatory/purchase-stage.ts": 2, // state の lifecycle
  "src/lib/observatory/answer-check/state-aggregate.ts": 1, // state の l1.answerCheck
  "src/lib/observatory/measurement-age.ts": 1, // state の measurementAge.l1
  "src/lib/observatory/metrics-rollup.ts": 2, // x402_daily_metrics（日次の図）
  "src/lib/observatory/delivery-by-protocol.ts": 1, // 方式別の配達率
  "src/lib/observatory/concentration.ts": 1, // 集中度
  "src/lib/observatory/decisions.ts": 3, // 公開判定フィードと合計・/impact の受領証
  "src/lib/observatory/home-example.ts": 1, // ホームの 1 件と窓の件数
  "src/lib/observatory/traceable-by-chain.ts": 1, // 鎖ごとの辿れる 1 件
  "src/lib/observatory/track-record.ts": 1, // /track-record の前後の結果
  "src/lib/observatory/ledger-export.ts": 1, // export.csv と月次凍結
  "src/lib/observatory/delivery-export.ts": 1, // delivery.csv
  "src/lib/observatory/delivery-feed.ts": 2, // delivery-feed と explain
  "src/lib/wallets/public-wallets.ts": 1, // /wallets の件数
  "src/app/api/v1/observatory/live/route.ts": 1, // ライブフィード
  "src/lib/settlements/ingest-l1.ts": 1, // settlements への写し（公開の決済の件数）
  "src/lib/settlements/context.ts": 1, // wash 分類の測定ウォレット
};

test("every public-total reader applies notDeliveryLedgerPurchaseSql", () => {
  for (const [file, min] of Object.entries(PUBLIC_TOTAL_READERS)) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const n = text.split("notDeliveryLedgerPurchaseSql(").length - 1 - (file.endsWith("l1-public-aggregate.ts") ? 1 : 0);
    assert.ok(n >= min, `${file}: notDeliveryLedgerPurchaseSql used ${n} times, expected >= ${min}`);
  }
});

test("per-seller readers do not apply the public-total exclusion (the ledger rows reach the decision)", () => {
  for (const file of [
    "src/lib/decision/seller-facts.ts",
    "src/lib/decision/l1-window-purchases.ts",
    "src/lib/sellers/reader.ts",
    "src/lib/mcp/reads.ts",
  ]) {
    const text = readFileSync(join(ROOT, file), "utf8");
    assert.equal(text.includes("notDeliveryLedgerPurchaseSql"), false, file);
  }
});

// ------------------------------------------------------------
// psql だけで本番へ適用する道（--catalog-keys / --emit-sql）。DB を通した一致は .pg.test.ts。
// ------------------------------------------------------------

test("catalog keys: the SELECT in the script comment and the handoff is CATALOG_KEYS_SQL verbatim", async () => {
  const { CATALOG_KEYS_SQL } = await import("@/lib/observatory/delivery-ledger-ingest");
  assert.match(CATALOG_KEYS_SQL, /^SELECT /);
  assert.match(CATALOG_KEYS_SQL, /source <> 'vet402_delivery_ledger'/);
  assert.doesNotMatch(CATALOG_KEYS_SQL, /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i, "read-only");
  for (const file of ["scripts/ingest-delivery-ledger.ts", "docs/handoffs/changes/2026-12-06-delivery-ledger-ingest.md"]) {
    assert.ok(readFileSync(join(ROOT, file), "utf8").includes(CATALOG_KEYS_SQL), `${file} carries the SELECT verbatim`);
  }
});

test("catalog keys: psql -At -F tab output is parsed; a listed URL+method or resource_id is in the catalog", async () => {
  const { parseCatalogKeys, catalogKeysContain } = await import("@/lib/observatory/delivery-ledger-ingest");
  const { resourceId } = await import("@/lib/ids/canonical");
  const keys = parseCatalogKeys(
    [`https://werner.ddns.net/price\tGET\t`, `https://other.example/x\tPOST\t${resourceId("GET", "https://earlythunder.com/api/x402/v1/scores")}`, "broken line", ""].join("\n"),
  );
  assert.equal(keys.lines, 2);
  assert.equal(keys.badLines, 1);
  const g = (url: string, method: "GET" | "POST" = "GET") => ({ method, canonicalUrl: url, resourceUrl: url });
  assert.equal(catalogKeysContain(keys, g("https://werner.ddns.net/price")), true);
  assert.equal(catalogKeysContain(keys, g("https://werner.ddns.net/price", "POST")), false);
  assert.equal(catalogKeysContain(keys, g("https://earlythunder.com/api/x402/v1/scores")), true, "by resource_id");
  assert.equal(catalogKeysContain(keys, g(XONA)), false);
});

test("emit-sql: SQL literals are escaped; NUL is refused", async () => {
  const { sqlText } = await import("@/lib/observatory/delivery-ledger-ingest");
  assert.equal(sqlText("O'Brien"), "'O''Brien'");
  assert.equal(sqlText("a\\b"), "'a\\b'", "backslash stays literal (standard_conforming_strings)");
  assert.equal(sqlText(null), "NULL");
  assert.throws(() => sqlText("a\u0000b"));
});

test("emit-sql: one transaction, upsert by (resource_key, source) without RETURNING, purchases skip existing tx, --url narrows", async () => {
  const { emitDeliveryLedgerSql, parseCatalogKeys } = await import("@/lib/observatory/delivery-ledger-ingest");
  const keys = parseCatalogKeys("https://werner.ddns.net/price\tGET\t\n");
  const { planned, loaded } = loadFixture();
  const out = emitDeliveryLedgerSql(planned.groups, keys, { generatedAt: new Date("2026-12-06T00:00:00Z") });
  assert.equal(out.targetUrls, 2);
  assert.equal(out.inCatalogUrls, 1);
  assert.equal(out.purchaseInserts, 7);
  const lines = out.sql.split("\n").filter((l) => l !== "" && !l.startsWith("--"));
  assert.equal(lines[0], "BEGIN;");
  assert.equal(lines[lines.length - 1], "COMMIT;");
  assert.equal((out.sql.match(/ON CONFLICT \(resource_key, source\) DO UPDATE/g) ?? []).length, 2);
  assert.doesNotMatch(out.sql, /RETURNING/);
  assert.equal((out.sql.match(/AND NOT EXISTS \(SELECT 1 FROM x402_l1_purchases p WHERE p\.network = /g) ?? []).length, 7);
  assert.equal(out.sql.includes("werner.ddns.net"), false);
  assert.match(out.sql, /'\{"deliveryLedgerIngest":true,/);
  assert.match(out.sql, /::jsonb/);
  const xona = groupLedgerRecords({ records: loaded.records, dataDir: ledgerDataDirOf(RECORDS), onlyUrl: XONA });
  const one = emitDeliveryLedgerSql(xona.groups, keys);
  assert.equal(one.targetUrls, 1);
  assert.equal(one.purchaseInserts, 5);
  assert.equal(one.sql.includes("earlythunder"), false);
});
