// 公開の x402_l1_purchases 読み手が blind 条件を付けているか静的に固定する（Integrity 1.3 PR1）。
// Run: npx tsx --test tests/blind-guard-1201.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");

/** 公開面として blind マスクが要る（publicPurchaseVisible / publicTxHashSql / publicPayerSql / isBlindNow のいずれか）。 */
const PUBLIC_READERS: readonly string[] = [
  "src/lib/observatory/ledger-export.ts",
  "src/lib/observatory/delivery-export.ts",
  "src/lib/observatory/delivery-feed.ts",
  "src/lib/wallets/public-wallets.ts",
  "src/lib/observatory/decisions.ts",
  "src/lib/observatory/traceable-by-chain.ts",
  "src/lib/observatory/home-example.ts",
  "src/lib/kys/reader.ts",
  "src/lib/mcp/reads.ts",
  "src/app/api/v1/observatory/live/route.ts",
  "src/lib/observatory/evidence-pack.ts",
  "src/lib/sellers/reader.ts",
  "src/lib/observatory/erc8004-purchase-match.ts",
  "src/lib/receipts/purchase-receipt-store.ts",
  "src/lib/settlements/ingest-l1.ts",
  "src/lib/observatory/reader.ts",
];

const GUARD_RE =
  /publicPurchaseVisible|publicTxHashSql|publicPayerSql|isBlindNow|blindCommitment|BLIND_COMMIT_FROM_DAY/;

/**
 * 台帳の payer/tx をそのまま SELECT するが、公開面ではない（cron・照合・返金の内部列など）。
 * 理由はファイル単位でレビュー済み。
 */
const ALLOWLIST: Readonly<Record<string, string>> = {
  "src/lib/observatory/l1-runner.ts": "purchase writer, not a public reader",
  "src/lib/observatory/settlement-verifier.ts": "on-chain verification uses real tx",
  "src/lib/settlements/recover-late.ts": "internal recovery",
  "src/lib/settlements/payer-reconcile.ts": "payer reconcile cron",
  "src/lib/settlements/own-wallets.ts": "own-wallet detection uses DB payers (blind wallets count as own)",
  "src/lib/settlements/context.ts": "same as own-wallets",
  "src/lib/sellers/refund-reader.ts": "REFUND_LIGHT_COLUMNS uses real payer for refund matching",
  "src/lib/scoring/l1-settlement-record.ts": "aggregate scoring, no per-row tx export",
  "src/lib/scoring/l0-accuracy.ts": "counts only",
  "src/lib/observatory/metrics-rollup.ts": "rollup counts",
  "src/lib/observatory/l1-public-aggregate.ts": "aggregates only",
  "src/lib/dashboard/ops-data.ts": "operator dashboard",
  "src/lib/observatory/anchors.ts": "uses blindCommitment in canonicalDayPayload",
  "src/lib/decision/l1-window-purchases.ts": "masks payer/tx via publicTxHashSql in feed join",
  "src/lib/observatory/answer-check/baseline-fetch.ts": "internal cron, counts only",
  "src/lib/observatory/answer-check/cron.ts": "internal cron",
  "src/lib/observatory/answer-check/state-aggregate.ts": "aggregate counts",
  "src/lib/observatory/arc-gateway-verify.ts": "on-chain verification",
  "src/lib/observatory/backtest.ts": "aggregate signal counts",
  "src/lib/observatory/budget.ts": "budget cron",
  "src/lib/observatory/concentration.ts": "aggregate concentration",
  "src/lib/observatory/coverage-report.ts": "internal report",
  "src/lib/observatory/delivery-by-protocol.ts": "aggregate delivery rates",
  "src/lib/observatory/erc8004-export-agent.ts": "column helper, used via masked select",
  "src/lib/observatory/erc8004-match.ts": "match summary, no per-row payer export",
  "src/lib/observatory/evm-lane-ingest.ts": "robinhood lane ingest",
  "src/lib/observatory/hedera402-payer.ts": "payment execution",
  "src/lib/observatory/ledger-corrections-public.ts": "corrections cite row id only",
  "src/lib/observatory/measurement-age.ts": "age metrics",
  "src/lib/observatory/pinned-purchases.ts": "internal pin list",
  "src/lib/observatory/purchase-stage.ts": "stage by purchase id",
  "src/lib/observatory/redact.ts": "internal redact helper",
  "src/lib/observatory/request-body.ts": "export column helper",
  "src/lib/observatory/retest-sellers-sql.ts": "retest scheduling",
  "src/lib/observatory/seller-retest-requests.ts": "retest queue",
  "src/lib/observatory/seller-retest.ts": "retest runner",
  "src/lib/observatory/settlement-verify-hedera.ts": "verification",
  "src/lib/observatory/settlement-verify-solana.ts": "verification",
  "src/lib/observatory/settlement-verify-tempo.ts": "verification",
  "src/lib/observatory/settlement-verify-xrpl.ts": "verification",
  "src/lib/observatory/settlement-verify.ts": "verification",
  "src/lib/observatory/stellar402-payer.ts": "payment execution",
  "src/lib/observatory/xrpl402-payer.ts": "payment execution",
  "src/lib/sellers/called-vs-delivered.ts": "aggregate seller metrics",
  "src/lib/sellers/erc8004-binding.ts": "binding lookup",
  "src/lib/sellers/fix-modes.ts": "classification, uses reader-masked rows",
  "src/lib/sellers/payers.ts": "payer period docs + blind payer DB loader",
  "src/lib/sellers/refund-index.ts": "refund index cron uses merged own payers",
  "src/lib/decision/seller-facts.ts": "loads masked rows via l1-window-purchases",
};

const SCAN_ROOTS = [
  "src/app/api",
  "src/lib/observatory",
  "src/lib/mcp",
  "src/lib/kys",
  "src/lib/wallets",
  "src/lib/receipts",
  "src/lib/sellers",
  "src/lib/delivery",
  "src/lib/settlements",
  "src/lib/decision",
] as const;

function publicSurfaceFilesWithPurchasesTable(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (name.endsWith(".ts") || name.endsWith(".tsx")) {
        const rel = path.relative(ROOT, full);
        const text = fs.readFileSync(full, "utf8");
        if (text.includes("x402_l1_purchases")) out.push(rel);
      }
    }
  };
  for (const rel of SCAN_ROOTS) walk(path.join(ROOT, rel));
  return out.sort();
}

test("listed public readers use blind guard helpers", () => {
  for (const rel of PUBLIC_READERS) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(text, GUARD_RE, `${rel} must apply blind masking`);
    assert.match(text, /x402_l1_purchases/, `${rel} should read purchases`);
  }
});

test("public-surface files that read x402_l1_purchases use blind guard or are allowlisted", () => {
  const publicSet = new Set(PUBLIC_READERS);
  const missing: string[] = [];
  for (const rel of publicSurfaceFilesWithPurchasesTable()) {
    if (publicSet.has(rel)) continue;
    if (rel in ALLOWLIST) continue;
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (GUARD_RE.test(text)) continue;
    missing.push(rel);
  }
  assert.deepEqual(
    missing,
    [],
    `add blind guard or allowlist with reason:\n${missing.join("\n")}`,
  );
});

test("blind.ts exports commitment and visibility helpers", async () => {
  const blind = await import("@/lib/observatory/blind");
  assert.equal(blind.BLIND_COMMIT_FROM_DAY, "2026-12-15");
  const commit = blind.blindCommitment("0xabc", "0xtx", "salt1");
  assert.match(commit, /^[0-9a-f]{64}$/);
  assert.equal(blind.isBlindNow({ blind_until: new Date(Date.now() + 60_000) }), true);
  assert.equal(blind.isBlindNow({ blind_until: new Date(Date.now() - 60_000) }), false);
});