// 公開の x402_l1_purchases 読みが、SQL 文ごとに行を外すか、理由つきの許可を持つか（Integrity 1.3 PR1）。
// Run: npx tsx --test tests/blind-guard-1201.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");

/** FROM / JOIN または drizzle の .from(x402L1Purchases)。コメントだけの列名は対象にしない。 */
const READ_RE = /(?:\bFROM|\bJOIN)\s+x402_l1_purchases\b|\.from\(\s*x402L1Purchases\s*\)/g;

const ALLOW_RE = /blind-allow:\s*\S.{19,}/;

/**
 * ファイルの読みが全部同じ非公開の仕事であるときの理由。
 * 公開の行・時刻・nonce を出すファイルはここに置かない（文ごとの publicPurchaseVisible か blind-allow）。
 */
const FILE_ALLOW: Readonly<Record<string, string>> = {
  "src/lib/observatory/l1-runner.ts": "purchase writer and buyer, not a public reader of payer or tx",
  "src/lib/observatory/required-input-skip.ts":
    "L1 presign gate reads prior paid 400/422 bodyHead on the same endpoint only, not a public purchase listing",
  "src/lib/observatory/settlement-verifier.ts":
    "loads the real tx and payer to verify the chain, then passes that row to recordObservedPurchase and the ERC-8004 validation hook; not a public purchase listing",
  "src/lib/settlements/recover-late.ts": "internal late-settlement recovery, not a public reader",
  "src/lib/settlements/payer-reconcile.ts": "payer reconcile cron, not a public reader",
  "src/lib/observatory/answer-check/baseline-fetch.ts": "internal answer-check cron, counts only",
  "src/lib/observatory/answer-check/cron.ts": "internal answer-check cron, not a public reader",
  "src/lib/observatory/arc-gateway-verify.ts": "gateway verification reads the purchase it is checking, not a public listing",
  "src/lib/observatory/backtest.ts": "internal backtest counts, no payer or tx export",
  "src/lib/observatory/evm-lane-ingest.ts": "lane ingest writer, not a public reader",
  "src/lib/observatory/keeta-lane-ingest.ts": "lane ingest writer, not a public reader",
  "src/lib/observatory/pinned-purchases.ts": "internal pin list for the buyer, not a public reader",
  "src/lib/observatory/seller-retest.ts": "retest runner, not a public reader",
};

type Read = { file: string; line: number; window: string };

function walk(dir: string, out: string[]): void {
  for (const name of fs.readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(full);
  }
}

function readsIn(file: string, text: string): Read[] {
  const rel = path.relative(ROOT, file);
  const matches = [...text.matchAll(READ_RE)];
  const out: Read[] = [];
  for (let i = 0; i < matches.length; i++) {
    const index = matches[i].index ?? 0;
    const next = matches[i + 1]?.index;
    const end = Math.min(next ?? text.length, index + 2200);
    const window = text.slice(index, end);
    const line = text.slice(0, index).split("\n").length;
    out.push({ file: rel, line, window });
  }
  return out;
}

function allReads(): Read[] {
  const files: string[] = [];
  walk(SRC, files);
  const out: Read[] = [];
  for (const file of files) out.push(...readsIn(file, fs.readFileSync(file, "utf8")));
  return out;
}

function covered(read: Read): boolean {
  if (read.window.includes("publicPurchaseVisible") || ALLOW_RE.test(read.window)) return true;
  const reason = FILE_ALLOW[read.file];
  return typeof reason === "string" && reason.length >= 20;
}

test("each purchase read excludes hidden rows or carries a reasoned allow", () => {
  const reads = allReads();
  assert.ok(reads.length > 40, `scanner saw ${reads.length} reads; expected the public readers to be in range`);
  const missing = reads.filter((r) => !covered(r));
  assert.deepEqual(
    missing.map((r) => `${r.file}:${r.line}`),
    [],
    missing.map((r) => `${r.file}:${r.line}\n${r.window.slice(0, 240)}`).join("\n---\n"),
  );
});

test("scan includes public readers outside the old roots", () => {
  const files = new Set(allReads().map((r) => r.file));
  for (const rel of [
    "src/lib/find/reads.ts",
    "src/lib/mcp/reads.ts",
    "src/lib/kys/reader.ts",
    "src/lib/decision/seller-facts.ts",
    "src/lib/sellers/reader.ts",
    "src/lib/erc8004-check/l1-purchase-network.ts",
  ]) {
    assert.ok(files.has(rel), `${rel} must be scanned`);
  }
});

test("seller-facts and fix-modes are not excused by a stale file-level reason", () => {
  assert.equal(FILE_ALLOW["src/lib/decision/seller-facts.ts"], undefined);
  assert.equal(FILE_ALLOW["src/lib/sellers/fix-modes.ts"], undefined);
  assert.equal(FILE_ALLOW["src/lib/sellers/reader.ts"], undefined);
  assert.equal(FILE_ALLOW["src/lib/find/reads.ts"], undefined);
  const facts = fs.readFileSync(path.join(SRC, "lib/decision/seller-facts.ts"), "utf8");
  assert.match(facts, /publicPurchaseVisible\("x402_l1_purchases"\)/);
  assert.doesNotMatch(facts, /loads masked rows via l1-window-purchases/);
  const modes = fs.readFileSync(path.join(SRC, "lib/sellers/fix-modes.ts"), "utf8");
  assert.equal([...modes.matchAll(READ_RE)].length, 0);
  assert.doesNotMatch(modes, /reader-masked rows/);
});

test("settlement verifier allow names the hook and does not stop at on-chain verification", () => {
  const reason = FILE_ALLOW["src/lib/observatory/settlement-verifier.ts"];
  assert.ok(reason);
  assert.match(reason, /ERC-8004 validation hook/);
  assert.match(reason, /recordObservedPurchase/);
  assert.doesNotMatch(reason, /on-chain verification uses real tx/);
  const text = fs.readFileSync(path.join(SRC, "lib/observatory/settlement-verifier.ts"), "utf8");
  assert.match(text, /blindRowActive/);
});

test("public counts are filtered per statement, not excused as payer-free totals", () => {
  const rels = [
    "src/lib/dashboard/ops-data.ts",
    "src/lib/observatory/metrics-rollup.ts",
    "src/lib/observatory/measurement-age.ts",
    "src/lib/observatory/purchase-stage.ts",
    "src/lib/observatory/answer-check/state-aggregate.ts",
    "src/lib/observatory/l1-public-aggregate.ts",
    "src/lib/scoring/l0-accuracy.ts",
    "src/lib/observatory/reader.ts",
  ];
  for (const rel of rels) {
    assert.equal(FILE_ALLOW[rel], undefined, rel);
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotMatch(text, /no payer or tx|no payer, tx|counts stay inclusive|state-wide chain counts/i, rel);
    assert.match(text, /publicPurchaseVisible/);
  }
  const files: string[] = [];
  walk(SRC, files);
  const bad = /blind-allow:[^\n]*(no payer or tx|no payer, tx|counts stay inclusive)/i;
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, bad, path.relative(ROOT, file));
  }
});

test("KPI revenue calls the merged own-payer set", () => {
  const text = fs.readFileSync(path.join(SRC, "lib/kpi/x402-revenue.ts"), "utf8");
  assert.match(text, /vet402OwnPayerAddressesBaseMerged/);
});

test("blind.ts exports visibility, commitment, and the incomplete marker", async () => {
  const blind = await import("@/lib/observatory/blind");
  assert.equal(blind.BLIND_COMMIT_FROM_DAY, "2026-12-05");
  const commit = blind.blindCommitment("0xabc", "0xtx", "salt1");
  assert.match(commit, /^[0-9a-f]{64}$/);
  assert.equal(blind.isBlindNow({ blind_until: new Date(Date.now() + 60_000) }), true);
  assert.equal(blind.isBlindNow({ blind_until: new Date(Date.now() - 60_000) }), false);
  const marker = blind.blindIncompleteMarker("purchase-1");
  assert.match(marker, /^blind:incomplete:[0-9a-f]{64}$/);
  assert.equal(blind.publicPurchaseVisible("pu").includes("pu.blind_until"), true);
  assert.equal("publicTxHashSql" in blind, false);
  assert.equal("publicPayerSql" in blind, false);
});
