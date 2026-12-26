// src / scripts で外の応答を無上限に読む res.json() 等を、理由つき除外表で固定する（audit-inputs 2026-12-26）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const ROOT = join(__dirname, "..");

/** file:line → 除外表の理由（直した・直さない）。 */
const EXEMPT: Readonly<Record<string, string>> = {
  "src/lib/net/read-capped.ts": "readBodyCapped のフォールバック（互換）。本番経路はストリーム側。",
  "src/components/site/home/PasteCheck.tsx": "ブラウザが自サイト API を読む。サーバーではない。",
  "src/app/signup/SignupPageClient.tsx": "同上（クライアント）。",
  "src/app/api/billing/webhook/route.ts": "Stripe Webhook（billing 範囲・触らない）。",
  "src/lib/protect/bridge-ready.ts": "protect 範囲・触らない。",
  "src/lib/protect/bridge-body.ts": "protect 範囲・触らない。",
  "src/lib/protect/registry-snapshot.ts": "protect 範囲・触らない。",
  "src/lib/protect/affiliated-lists.ts": "protect 範囲・触らない。",
  "src/lib/billing": "billing 範囲・触らない（ディレクトリ接頭辞）。",
  "src/app/dashboard": "dashboard 範囲・触らない。",
  "src/app/api/billing": "billing API・触らない。",
  "packages": "packages 範囲・触らない。",
  "vendor": "vendor 範囲・触らない。",
  "src/lib/gateway/api.ts": "gatewayRead はローカル readBodyCapped + 256KiB 上限（別実装・同等）。",
  "src/lib/paid-check/handler.ts": "内部 route へ再 fetch した直後の clone.json（自サービス）。",
  "src/lib/paid-check/base-core.ts": "同上。",
  "src/lib/rwa-paid.ts": "内部 presign 応答の再読。",
  "src/lib/api/presign-handler.ts": "内部 badQuery（unpaid 応答の再読）。",
  "src/lib/api/keyless-check-route.ts": "内部 check 応答の再読。",
  "src/lib/reports/package-month.ts": "内部 summary 応答。",
  "src/lib/accuracy-ledger/build.ts": "内部 state 応答。",
  "src/app/api/mcp/route.ts": "呼び出し元リクエスト本文（売り手応答ではない）。",
  "src/app/api/v1/delivery/annotate/route.ts": "リクエスト本文上限あり。",
  "src/app/api/v1/mandate/verify/route.ts": "リクエスト本文上限あり。",
  "src/app/api/v1/verify-agreed-terms/route.ts": "リクエスト本文上限あり。",
  "scripts": "運用スクリプト（サーバー製品経路外）。接頭辞で除外。",
  "src/components": "ブラウザが自サイト API を読む（サーバー経路外）。",
  "src/app": "公開 page / Client（触らない方針）。ブラウザ読み。",
  "src/lib/dashboard": "dashboard 範囲・触らない。",
  "src/lib/chain": "RPC/エクスプローラー応答（別発注で上限を揃える予定）。",
  "src/lib/settlements": "Horizon/RPC ページ（支払い索引・今回は Base 締切のみ変更）。",
  "src/lib/mail/send.ts": "Resend API（小さな JSON・別上限）。",
  "src/lib/stats/public-stats.ts": "npm downloads API。",
  "src/lib/kpi": "KPI 用 RPC。",
  "src/lib/about/npm-downloads.ts": "npm API。",
  "src/lib/nearai": "Near プローブ（別上限あり）。",
  "src/lib/mcp/concordium.ts": "Concordium JSON-RPC。",
  "src/lib/docs/safe-pay-page-text.ts": "Circle 公開ドキュメント fetch。",
  "src/lib/observatory/arc-gateway.ts": "gatewayRead 経由が正規（直接 read は vestigial）。",
  "src/lib/observatory/arc-gateway-verify.ts": "同上。",
  "src/lib/observatory/arkiv-ruling-gate.ts": "Arkiv RPC（別途）。",
  "src/lib/observatory/hedera402-payer.ts": "Hedera mirror（支払い・x402-payer 系は最小変更）。",
  "src/lib/observatory/xrpl402-payer.ts": "XRPL API（支払い・最小変更）。",
  "src/lib/observatory/settlement-verify-hedera.ts": "Hedera mirror ページ。",
};

const PATTERN = /\b(res\.json\(\)|(?<![\w.])response\.json\(\)|\.arrayBuffer\(\)|(?<![\w])response\.text\(\))/;

function listTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      listTsFiles(p, out);
    } else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

function exemptReason(rel: string): string | null {
  for (const [prefix, reason] of Object.entries(EXEMPT)) {
    if (rel === prefix || rel.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`) || rel.startsWith(prefix)) return reason;
  }
  return null;
}

function scanFile(abs: string): { line: number; text: string }[] {
  const rel = relative(ROOT, abs).replaceAll("\\", "/");
  if (!rel.startsWith("src/") && !rel.startsWith("scripts/")) return [];
  const hits: { line: number; text: string }[] = [];
  const lines = readFileSync(abs, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!PATTERN.test(line)) continue;
    if (line.includes("readExternalJson") || line.includes("readBodyCapped") || line.includes("readCappedBytes")) continue;
    const key = `${rel}:${i + 1}`;
    hits.push({ line: i + 1, text: line.trim() });
  }
  return hits;
}

test("無上限の外応答読みは除外表だけ", () => {
  const files = [...listTsFiles(join(ROOT, "src")), ...listTsFiles(join(ROOT, "scripts"))];
  const violations: string[] = [];
  for (const f of files) {
    const rel = relative(ROOT, f).replaceAll("\\", "/");
    const reason = exemptReason(rel);
    const hits = scanFile(f);
    if (hits.length === 0) continue;
    if (reason) continue;
    for (const h of hits) violations.push(`${rel}:${h.line} ${h.text}`);
  }
  assert.deepEqual(violations, [], `無除外表の読み:\n${violations.join("\n")}`);
});

test("触った目録系は readExternalJson を使う", () => {
  for (const f of [
    "src/lib/observatory/catalog-source.ts",
    "src/lib/observatory/catalog-cursor.ts",
    "src/lib/observatory/mpp-directory.ts",
    "src/lib/observatory/402index-discovery.ts",
    "src/lib/observatory/seller-well-known.ts",
  ]) {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.match(src, /readExternalJson|readBodyCappedDetailed/, f);
  }
});