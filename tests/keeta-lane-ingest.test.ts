// ============================================================
// Keeta レーン — vet402-solana remeasure JSON の取り込み（ユニット）。
//
// Run: npx tsx --test tests/keeta-lane-ingest.test.ts
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  KEETA_CAIP2,
  KEETA_LANE_ENDPOINT_SOURCE,
  KEETA_REMEASURE_KIND,
  KEETA_REMEASURE_NOTE,
  ingestKeetaLaneRemeasure,
  keetaChainLabelForByChain,
  keetaLaneIngestRowsFromFile,
  keetaLanePublicCounts,
  loadKeetaRemeasureDir,
  loadKeetaRemeasureJson,
} from "@/lib/observatory/keeta-lane-ingest";
import { chainIdentity, publicChainLabel } from "@/lib/observatory/chains";
import { EVM_LANE_ENDPOINT_SOURCE } from "@/lib/observatory/evm-lane-ingest";
import { notSellerRetestRequestSourceSql, SELLER_RETEST_REQUEST_SOURCE } from "@/lib/observatory/seller-retest-requests";
import { settlementSourceOf } from "@/lib/observatory/settlement-source";
import { settledTier } from "@/lib/observatory/settled-tier";

const FIXTURE_DIR = join(__dirname, "fixtures/keeta-lane");
const SAMPLE = join(FIXTURE_DIR, "keeta-2026-11-16.json");

test("fixture is vet402-remeasure on keeta:21378", () => {
  const file = loadKeetaRemeasureJson(SAMPLE);
  assert.equal(file.kind, KEETA_REMEASURE_KIND);
  assert.equal(file.network, KEETA_CAIP2);
  assert.equal(file.note, KEETA_REMEASURE_NOTE);
});

test("public counts across all fixture days: 133 sent purchases", () => {
  const rows = loadKeetaRemeasureDir(FIXTURE_DIR);
  const counts = keetaLanePublicCounts(rows);
  assert.equal(counts.published, 133);
  assert.equal(counts.settled, 132, "one 2026-12-02 kta-oracle row has settled null despite a tx hash");
  assert.equal(counts.delivered, 132);
});

test("byChain identity: Keeta / keeta:21378", () => {
  assert.equal(keetaChainLabelForByChain(), "Keeta");
  const id = chainIdentity("Keeta");
  assert.equal(id.label, publicChainLabel(KEETA_CAIP2));
  assert.equal(id.network, KEETA_CAIP2);
});

test("ingest module is importable (implementation present)", () => {
  assert.equal(typeof ingestKeetaLaneRemeasure, "function");
  assert.equal(readFileSync(SAMPLE, "utf8").includes("vet402-remeasure"), true);
});

test("ingest marks settled rows as vet402_lane_record (not vet402_index late recovery or seller_claim)", () => {
  const file = loadKeetaRemeasureJson(SAMPLE);
  const mapped = keetaLaneIngestRowsFromFile(file).filter((r) => r.status === "settled" && r.row.tx);
  assert.ok(mapped.length > 0);
  for (const { row } of mapped) {
    const late = {
      source: "chain_read",
      txHash: row.tx,
      linkedAt: row.at,
      matchedBy: "keeta_lane_public_record",
    };
    assert.equal(
      settlementSourceOf({ txHash: row.tx, lateSettlement: late }),
      "vet402_lane_record",
      "Keeta remeasure rows are lane test-purchase copies, not settlements-index late links",
    );
    assert.equal(
      settledTier({ status: "settled", authNonce: null, settlementVerified: true, network: KEETA_CAIP2 }),
      "amount_payee_only",
    );
  }
});

test("L0/L1 listing exclusion covers vet402_keeta_lane alongside vet402_evm_lane", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/seller-retest-requests.ts"), "utf8");
  assert.match(src, new RegExp(KEETA_LANE_ENDPOINT_SOURCE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(src, new RegExp(EVM_LANE_ENDPOINT_SOURCE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.notEqual(SELLER_RETEST_REQUEST_SOURCE, KEETA_LANE_ENDPOINT_SOURCE);
  assert.equal(typeof notSellerRetestRequestSourceSql, "function");
});

test("unsettled keeta row with block hash does not look like seller_claim in export rule", () => {
  const dec02 = loadKeetaRemeasureJson(join(FIXTURE_DIR, "keeta-2026-12-02.json"));
  const whale = keetaLaneIngestRowsFromFile(dec02).find(
    (r) => r.row.url === "https://kta-oracle.top/whale/alerts",
  );
  assert.ok(whale);
  assert.equal(whale!.status, "settle_failed");
  const tx = whale!.row.tx!;
  assert.equal(settlementSourceOf({ txHash: null, lateSettlement: undefined }), null);
  assert.equal(settlementSourceOf({ txHash: tx, lateSettlement: undefined }), "seller_claim", "tx_hash に載せた場合だけ seller_claim になる");
});