// PR3: rulesVersionAt gate — no stray version literals, boundary readers, receipt stamp.
// Run: npx tsx --test tests/blind-pr3-rules-version-gate.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CELO_ACCEPT_VERDICT_RULES_ROW, L2_CATALOG_SIBLING_SHADOW_RULES_ROW, rulesVersionAt, RESEARCH_DATASET_RULES_AT, type Integrity13Release } from "@/lib/decision/rules-version";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import { publishedDecisionRulesVersion, decisionRulesTextAt } from "@/lib/decision/rules-text";
import { buildEvidencePack } from "@/lib/observatory/evidence-pack";
import { bazaarDeliveryEnvelope } from "@/lib/delivery/bazaar-field";
import { AEO_CHECK_RESPONSE_EXAMPLE } from "@/lib/x402/aeo-check-example";
import { runDecisionRegressionInput } from "@/lib/research-dataset/decision-regression";
import { buildPurchaseReceiptBody } from "@/lib/receipts/purchase-receipt";
import { renderMcp } from "../scripts/gen-rules-text";

const ROOT = join(import.meta.dirname, "..");
const VERSION_TABLE = "src/lib/decision/rules-version.ts";
const STRAY_VERSION = "2026-12-15.1";
const V13 = "2026-12-05.1";
const SAMPLE: Integrity13Release = {
  effectiveAtUtc: "2030-06-01T00:00:00.000Z",
  version: "2030-06-01.1",
};
const BEFORE = new Date("2026-12-04T23:59:59.000Z");
const AFTER = new Date("2026-12-05T00:00:00.000Z");
const SAMPLE_BEFORE = new Date("2030-05-31T23:59:59.000Z");
const SAMPLE_AFTER = new Date("2030-06-01T00:00:00.000Z");
const PRIOR = "2026-11-30.1";

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      walkTsFiles(p, out);
    } else if (name.endsWith(".ts") || name.endsWith(".tsx")) {
      out.push(p);
    }
  }
  return out;
}

test("(a) src に新版文字列の直書き・rules からの版定数 import が無い（版表だけ例外）", () => {
  const srcRoot = join(ROOT, "src");
  const bad: string[] = [];
  for (const file of walkTsFiles(srcRoot)) {
    const rel = file.slice(ROOT.length + 1);
    if (rel === VERSION_TABLE) continue;
    const text = readFileSync(file, "utf8");
    if (text.includes(STRAY_VERSION)) bad.push(`${rel}: contains ${STRAY_VERSION}`);
    if (/import\b[^;]*\bDECISION_RULES_VERSION\b/.test(text)) {
      bad.push(`${rel}: imports DECISION_RULES_VERSION`);
    }
    if (/\bexport const DECISION_RULES_VERSION\b/.test(text) && rel !== VERSION_TABLE) {
      bad.push(`${rel}: exports DECISION_RULES_VERSION constant`);
    }
  }
  assert.deepEqual(bad, []);
});

test("(b) release: before 2026-12-05 stays on prior; at and after 2026-12-05 uses 2026-12-05.1", () => {
  const readers: { name: string; prior: string; after: string }[] = [
    { name: "rulesVersionAt", prior: rulesVersionAt(BEFORE), after: rulesVersionAt(AFTER) },
    { name: "publicRulesVersion", prior: publicRulesVersion(BEFORE), after: publicRulesVersion(AFTER) },
    { name: "publishedDecisionRulesVersion", prior: publishedDecisionRulesVersion(BEFORE), after: publishedDecisionRulesVersion(AFTER) },
    {
      name: "decisionRulesTextAt",
      prior: decisionRulesTextAt(BEFORE).slice(0, 20),
      after: decisionRulesTextAt(AFTER).slice(0, 20),
    },
    {
      name: "evidence-pack",
      prior: buildEvidencePack({
        purchaseId: "p",
        issuedAt: BEFORE.toISOString(),
        row: { observatory_endpoint_id: "1", resource_key: "h", attempted_at: BEFORE.toISOString() },
        monthlyFreeze: {
          month: "2026-12",
          status: "frozen",
          summary_url: "https://vet402.com/api/v1/reports/2026-12.json",
          csv_url: "https://vet402.com/api/v1/reports/2026-12.csv",
        },
      }).rules_version,
      after: buildEvidencePack({
        purchaseId: "p",
        issuedAt: AFTER.toISOString(),
        row: { observatory_endpoint_id: "1", resource_key: "h", attempted_at: AFTER.toISOString() },
        monthlyFreeze: {
          month: "2026-12",
          status: "frozen",
          summary_url: "https://vet402.com/api/v1/reports/2026-12.json",
          csv_url: "https://vet402.com/api/v1/reports/2026-12.csv",
        },
      }).rules_version,
    },
    {
      name: "bazaar-envelope",
      prior: bazaarDeliveryEnvelope({ as_of: BEFORE.toISOString() }).rules_version,
      after: bazaarDeliveryEnvelope({ as_of: AFTER.toISOString() }).rules_version,
    },
    {
      name: "research-regression",
      prior: runDecisionRegressionInput({
        role: "payee",
        now: BEFORE.toISOString(),
        facts: {
          settled_count_30d: 12,
          unique_payees_30d: 4,
          short_interval_payment_rate: 0.05,
          retry_burst_rate: 0.05,
          sybil: { multi_agent_owner: false, shared_funder: false, cluster_id: null, unavailable: [] },
          erc8004: { agent_id: null, feedback_with_payment_proof_ratio: null },
          first_seen: "2026-07-01T00:00:00Z",
          last_seen: "2026-09-01T00:00:00Z",
        },
      }).formula_version,
      after: runDecisionRegressionInput({
        role: "payee",
        now: AFTER.toISOString(),
        facts: {
          settled_count_30d: 12,
          unique_payees_30d: 4,
          short_interval_payment_rate: 0.05,
          retry_burst_rate: 0.05,
          sybil: { multi_agent_owner: false, shared_funder: false, cluster_id: null, unavailable: [] },
          erc8004: { agent_id: null, feedback_with_payment_proof_ratio: null },
          first_seen: "2026-07-01T00:00:00Z",
          last_seen: "2026-09-01T00:00:00Z",
        },
      }).formula_version,
    },
    {
      name: "research-dataset-at",
      prior: rulesVersionAt(RESEARCH_DATASET_RULES_AT),
      after: rulesVersionAt(RESEARCH_DATASET_RULES_AT),
    },
    {
      name: "gen-rules-text-mcp",
      prior: (() => {
        const m = renderMcp(BEFORE).match(/DECISION_RULES_VERSION = "([^"]+)"/);
        return m?.[1] ?? "";
      })(),
      after: (() => {
        const m = renderMcp(AFTER).match(/DECISION_RULES_VERSION = "([^"]+)"/);
        return m?.[1] ?? "";
      })(),
    },
    {
      name: "aeo-check-example",
      prior: (AEO_CHECK_RESPONSE_EXAMPLE.match(/"rules_version": "([^"]+)"/) ?? [])[1] ?? "",
      after: (AEO_CHECK_RESPONSE_EXAMPLE.match(/"rules_version": "([^"]+)"/) ?? [])[1] ?? "",
    },
  ];
  for (const r of readers) {
    if (r.name === "decisionRulesTextAt") {
      assert.match(r.prior, new RegExp(`^Rules ${PRIOR.replace(/\./g, "\\.")}`));
      assert.match(r.after, new RegExp(`^Rules ${V13.replace(/\./g, "\\.")}`));
      continue;
    }
    if (r.name === "research-dataset-at" || r.name === "aeo-check-example") {
      assert.equal(r.prior, PRIOR);
      assert.equal(r.after, PRIOR);
      continue;
    }
    assert.equal(r.prior, PRIOR, r.name);
    assert.equal(r.after, V13, r.name);
  }
});

test("(b2) scheduled release: boundary readers flip with the same release object", () => {
  assert.equal(rulesVersionAt(SAMPLE_BEFORE, SAMPLE), PRIOR);
  assert.equal(rulesVersionAt(SAMPLE_AFTER, SAMPLE), SAMPLE.version);
  // 本番の読み手は本番の版の表（2030 には LATER_RULES_ROWS の最新行）。
  assert.equal(publicRulesVersion(SAMPLE_AFTER), CELO_ACCEPT_VERDICT_RULES_ROW.version);
  assert.equal(publishedDecisionRulesVersion(SAMPLE_AFTER, SAMPLE), SAMPLE.version);
  assert.match(decisionRulesTextAt(SAMPLE_AFTER, SAMPLE), new RegExp(`^Rules ${SAMPLE.version.replace(/\./g, "\\.")}`));
  assert.equal(
    buildEvidencePack({
      purchaseId: "p",
      issuedAt: SAMPLE_AFTER.toISOString(),
      row: { observatory_endpoint_id: "1", resource_key: "h", attempted_at: SAMPLE_AFTER.toISOString() },
      monthlyFreeze: {
        month: "2030-06",
        status: "frozen",
        summary_url: "https://vet402.com/api/v1/reports/2030-06.json",
        csv_url: "https://vet402.com/api/v1/reports/2030-06.csv",
      },
    }).rules_version,
    CELO_ACCEPT_VERDICT_RULES_ROW.version,
    "evidence-pack stamps the production schedule",
  );
});

test("(c) release: receipt rules_version matches production schedule", () => {
  const issued = new Date("2026-12-04T12:00:00.000Z");
  const body = buildPurchaseReceiptBody(
    {
      type: "purchase_receipt.v1",
      purchase_id: "0b8c2a52-6f5e-4c1a-9d2e-1f0a3b4c5d6e",
      resource_key: "seller.example/api",
      method: "GET",
      network: "eip155:8453",
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      scheme: "exact",
      amount_quoted: "1000",
      pay_to: `0x${"c".repeat(40)}`,
      outcome: "settled",
      amount_paid: "1000",
      delivery: "delivered",
      response_basis: "full_body",
      response_sha256: "a".repeat(64),
      response_bytes: 10,
      content_type_match: true,
      http_status: 200,
      payer_ref: { kind: "address", value: `0x${"a".repeat(40)}` },
      tx_ref: { kind: "tx", value: `0x${"1".repeat(64)}` },
      attempted_at: "2026-12-01T12:00:00.000000Z",
    },
    { issuedAt: issued.toISOString(), supersedes: null, rulesVersion: rulesVersionAt(issued) },
  );
  assert.equal(body.rules_version, PRIOR);
  assert.notEqual(body.rules_version, STRAY_VERSION);

  const issuedLater = new Date("2026-12-05T12:00:00.000Z");
  const bodyLater = buildPurchaseReceiptBody(
    {
      type: "purchase_receipt.v1",
      purchase_id: "0b8c2a52-6f5e-4c1a-9d2e-1f0a3b4c5d6f",
      resource_key: "seller.example/api",
      method: "GET",
      network: "eip155:8453",
      asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      scheme: "exact",
      amount_quoted: "1000",
      pay_to: `0x${"c".repeat(40)}`,
      outcome: "settled",
      amount_paid: "1000",
      delivery: "delivered",
      response_basis: "full_body",
      response_sha256: "a".repeat(64),
      response_bytes: 10,
      content_type_match: true,
      http_status: 200,
      payer_ref: { kind: "address", value: `0x${"a".repeat(40)}` },
      tx_ref: { kind: "tx", value: `0x${"1".repeat(64)}` },
      attempted_at: "2026-12-01T12:00:00.000000Z",
    },
    { issuedAt: issuedLater.toISOString(), supersedes: null, rulesVersion: rulesVersionAt(issuedLater) },
  );
  assert.equal(bodyLater.rules_version, V13);
  assert.notEqual(bodyLater.rules_version, STRAY_VERSION);
});