// audit-inputs r2: 外応答の無上限読みとリクエスト本文読みを固定（2026-12-26）。
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

const ROOT = join(__dirname, "..");
const FETCH_PATTERN = /\.(json|text|arrayBuffer)\(\)/;
const PREFIX_TOUCH_NOT: Readonly<Record<string, string>> = {
  "src/lib/protect": "protect 範囲・触らない。",
  "src/lib/billing": "billing 範囲・触らない。",
  "src/app/api/billing": "billing API・触らない。",
  "src/app/dashboard": "dashboard 範囲・触らない。",
  "src/lib/dashboard": "dashboard 範囲・触らない。",
  "packages": "packages 範囲・触らない。",
  "vendor": "vendor 範囲・触らない。",
  "scripts": "運用スクリプト（サーバー製品経路外）。",
};
const EXEMPT_FETCH: Readonly<Record<string, string>> = {
  "src/app/accuracy/page.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/app/api/mcp/route.ts": "呼び出し元リクエスト本文（売り手応答ではない）。",
  "src/app/api/tokyo/seller/route.ts": "相手: x402 facilitator（デモ経路）。",
  "src/app/approve/[id]/ApproveWallet.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/app/playground/playground-client.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/app/rwa/[address]/page.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/app/signup/SignupPageClient.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/app/tokyo/judge-panel.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/connect/TradeDisputePanel.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/dashboard/shell.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/docs/TryItPanel.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/observatory/MethodologyVocabularyFold.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/sellers/SellerPlanBrowserPay.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/RecordSubscribe.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/StatusBanner.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/SubscriptionAction.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/home/HomeTryJob.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/home/PasteCheck.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/sellers/DecisionAnswer.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/sellers/FixFirstBoardClient.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/components/site/verdict/SellerVerdictCard.tsx": "相手: vet402 自サイト API（ブラウザ）。",
  "src/lib/about/npm-downloads.ts": "相手: npm downloads API。",
  "src/lib/accuracy-ledger/build.ts": "相手: vet402 自サービス（内部 state）。",
  "src/lib/api/check-handler.ts": "相手: vet402 自サービス（badQuery 再読）。",
  "src/lib/api/keyless-check-route.ts": "相手: vet402 自サービス（handler 応答）。",
  "src/lib/api/presign-handler.ts": "相手: vet402 自サービス（unpaid 応答再読）。",
  "src/lib/api/quota-notice.ts": "相手: vet402 自サービス（quota 付与の clone）。",
  "src/lib/chain/alchemy.ts": "相手: Alchemy JSON-RPC。",
  "src/lib/chain/blockscout.ts": "相手: Blockscout API。",
  "src/lib/chain/routescan.ts": "相手: Routescan API。",
  "src/lib/connect/snippets.ts": "ドキュメント用サンプル文字列（実行しない）。",
  "src/lib/docs/langchain-page-text.ts": "ドキュメント用サンプル文字列（サーバーでは実行しない。本文の上限は safePay の maxResponseBytes）。",
  "src/lib/docs/bazaar-page-text.ts": "ドキュメント用サンプル文字列（サーバーでは実行しない。discovery の例示 JSON）。",
  "src/lib/docs/safe-pay-page-text.ts": "相手: Circle 公開ドキュメント。",
  "src/lib/find/find-handler.ts": "相手: vet402 自サービス（badQuery 再読）。",
  "src/lib/front-door/python-page.ts": "ドキュメント用サンプル文字列（サーバーでは実行しない）。",
  "src/lib/front-door/sdk-program-page.ts": "ドキュメント用サンプル文字列（サーバーでは実行しない。本文の上限は safePay の maxResponseBytes）。",
  "src/lib/gateway/api.ts": "gatewayRead + readBodyCapped 256KiB（別実装・同等）。",
  "src/lib/keyless-daily/gate.ts": "相手: vet402 自サービス（日次 gate 応答）。",
  "src/lib/keyless-daily/overage-payment.ts": "相手: vet402 自サービス（超過決済応答）。",
  "src/lib/paid-check/mpp-unused-prepaid.ts": "相手: vet402 自サービス（自分が作った答えの本文。overage-payment.ts から移した1行）。",
  "src/lib/kpi/x402-revenue-reader.ts": "相手: Alchemy JSON-RPC。",
  "src/lib/mail/send.ts": "相手: Resend API。",
  "src/lib/mcp/concordium.ts": "相手: Concordium JSON-RPC。",
  "src/lib/nearai/live-probe.ts": "相手: Near AI（別上限）。",
  "src/lib/nearai/verify-gpu.ts": "相手: Near JWKS（別上限）。",
  "src/lib/net/read-capped.ts": "上限読みの実装本体。",
  "src/lib/observatory/402index-discovery.ts": "readExternalJson + safe-fetch（直した）。",
  "src/lib/observatory/arc-gateway-verify.ts":
    "相手: Circle Gateway API（gateway-api.circle.com）。検証用 GET は legacy で res.json() 直読。本番の読みは gatewayRead（最大 256KiB）。",
  "src/lib/observatory/arc-gateway.ts":
    "相手: Circle Gateway API（gateway-api.circle.com）。残る legacy 直読は残高 GET のみ（最大 GATEWAY_RESOURCE_MAX_BYTES = 4096 バイト）。",
  "src/lib/observatory/arkiv-ruling-gate.ts": "相手: Arkiv JSON-RPC（決まった RPC）。",
  "src/lib/observatory/catalog-cursor.ts": "readExternalJson + safe-fetch（直した）。",
  "src/lib/observatory/catalog-source.ts": "readExternalJson + safe-fetch（直した）。",
  "src/lib/observatory/hedera402-payer.ts": "相手: Hedera mirror（支払い・最小変更）。",
  "src/lib/observatory/l1-runner.ts": "コメントのみ。",
  "src/lib/observatory/mpp-directory.ts": "readExternalJson + safe-fetch（直した）。",
  "src/lib/observatory/seller-well-known.ts": "readExternalJson + cancel（直した）。",
  "src/lib/observatory/settlement-verify-hedera.ts": "相手: Hedera mirror ページ。",
  "src/lib/observatory/settlement-verify-stellar.ts": "相手: Stellar Horizon。",
  "src/lib/observatory/xrpl402-payer.ts": "相手: XRPL API（支払い・最小変更）。",
  "src/lib/paid-check/base-core.ts": "相手: vet402 自サービス（内部 check 再読）。",
  "src/lib/paid-check/enrich-response.ts": "相手: vet402 自サービス（応答の装飾）。",
  "src/lib/paid-check/handler.ts": "相手: vet402 自サービス（内部 check 再読）。",
  "src/lib/paid-find/handler.ts": "相手: vet402 自サービス（内部再読）。",
  "src/lib/reports/package-month.ts": "相手: vet402 自サービス（内部 summary CSV）。",
  "src/lib/research-dataset/package-period.ts": "相手: vet402 自サービス（内部 state）。",
  "src/lib/rwa-paid.ts": "相手: vet402 自サービス（presign 再読）。",
  "src/lib/settlements/payer-external-ledgers.ts": "相手: Robinhood 取引索引。",
  "src/lib/settlements/payer-outgoing-readers.ts": "相手: チェーン RPC（決まった読み手）。",
  "src/lib/settlements/recover-late.ts": "相手: Stellar Horizon（決まった読み手）。",
  "src/lib/stats/public-stats.ts": "相手: npm downloads API。",
  "src/lib/x402/agent-payment-safety-sections.ts": "ドキュメント用サンプル文字列。",
  "src/lib/x402/cdp-facilitator.ts": "相手: CDP facilitator（支払い検証・別上限）。",
};

const EXEMPT_REQUEST_BODY: Readonly<Record<string, string>> = {
  "src/app/api/admin/global-lists/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/admin/spending-halt/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/approve/[id]/reject/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/approve/[id]/sign/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/approve/[id]/wallet-check/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/billing/checkout/route.ts": "触らない範囲（billing / dashboard / protect）。",
  "src/app/api/billing/prepaid/route.ts": "触らない範囲（billing / dashboard / protect）。",
  "src/app/api/billing/webhook/route.ts": "触らない範囲（billing / dashboard / protect）。",
  "src/app/api/dashboard/account/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/dashboard/keys/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/dashboard/lists/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/dashboard/lookup/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/dashboard/session/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/signup/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/tokyo/_lib/button.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/agents/verify/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/demo/verify/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/events/[trustEventId]/outcome/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/anchors/tx/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/contributions/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/disputes/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/disputes/trade/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/endpoints/[id]/subscribe/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/ledger-corrections/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/requests/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/observatory/watch/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/parent-order-ref/verify/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/payees/verify/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/payments/x402/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/receipts/verify/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/safe-pay/protect-eligibility/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/safepay/reports/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/scores/batch/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/site-events/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/waitlist/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/watchlist/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/watchlist/sellers/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/app/api/v1/webhooks/route.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/after-pay/handle.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/after-pay/wallet-month-handle.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/api/check-batch-handler.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/api/check-handler.ts": "相手: vet402 自サービス（badQuery 再読）。",
  "src/lib/api/keyless-check-route.ts": "相手: vet402 自サービス（handler / 日次 gate 応答）。",
  "src/lib/api/presign-handler.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/billing/pro-keyless-core.ts": "触らない範囲（billing / dashboard / protect）。",
  "src/lib/billing/seller-plan-core.ts": "触らない範囲（billing / dashboard / protect）。",
  "src/lib/billing/seller-plan-handler.ts": "触らない範囲（billing / dashboard / protect）。",
  "src/lib/find/find-handler.ts": "相手: vet402 自サービス（badQuery 再読）。",
  "src/lib/keyless-daily/gate.ts": "相手: vet402 自サービス（日次 gate 応答）。",
  "src/lib/observatory/priority-retest-intake.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/observatory/subscription-token-body.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/payment-proof/handle.ts": "利用者または運用の POST 本文（route ごとの上限・別表）。",
  "src/lib/protect/bridge-body.ts": "触らない範囲（billing / dashboard / protect）。",
};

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

function isInboundRequestBodyLine(line: string): boolean {
  if (/await\s+(request|req)\b[^;]*\.(json|text|arrayBuffer)\(\)/.test(line)) return true;
  if (/await\s+(badQuery|daily|unpaid|held|blocked|granted|pre)\b[^;]*\.(json|text|arrayBuffer)\(\)/.test(line)) return true;
  return false;
}

function skipFetchLine(line: string): boolean {
  const t = line.trim();
  if (t.startsWith("//") || t.startsWith("*")) return true;
  if (line.includes("readExternalJson") || line.includes("readBodyCapped")) return true;
  if (isInboundRequestBodyLine(line)) return true;
  if (line.includes("`).json()`") || line.includes("`.response?.text()`")) return true;
  return false;
}

function exemptByPrefix(rel: string, map: Readonly<Record<string, string>>): string | null {
  if (map[rel]) return map[rel];
  for (const [prefix, reason] of Object.entries(PREFIX_TOUCH_NOT)) {
    if (rel === prefix || rel.startsWith(prefix + "/")) return reason;
  }
  return null;
}

function scanFetchResponses(): string[] {
  const violations: string[] = [];
  const files = [...listTsFiles(join(ROOT, "src")), ...listTsFiles(join(ROOT, "scripts"))];
  for (const f of files) {
    const rel = relative(ROOT, f).replaceAll("\\", "/");
    const reason = exemptByPrefix(rel, EXEMPT_FETCH);
    const lines = readFileSync(f, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!FETCH_PATTERN.test(line) || skipFetchLine(line)) continue;
      if (reason) continue;
      violations.push(`${rel}:${i + 1} ${line.trim()}`);
    }
  }
  return violations;
}

function scanRequestBodies(): string[] {
  const violations: string[] = [];
  for (const f of listTsFiles(join(ROOT, "src"))) {
    const rel = relative(ROOT, f).replaceAll("\\", "/");
    const reason = exemptByPrefix(rel, EXEMPT_REQUEST_BODY);
    const lines = readFileSync(f, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!isInboundRequestBodyLine(line)) continue;
      if (reason) continue;
      violations.push(`${rel}:${i + 1} ${line.trim()}`);
    }
  }
  return violations;
}

test("無上限の外応答読みは除外表だけ", () => {
  const violations = scanFetchResponses();
  assert.deepEqual(violations, [], `無除外表の読み:\n${violations.join("\n")}`);
});

test("インバウンドリクエスト本文は除外表だけ", () => {
  const violations = scanRequestBodies();
  assert.deepEqual(violations, [], `無除外表のリクエスト読み:\n${violations.join("\n")}`);
});

test("触った目録系は readExternalJson を使う", () => {
  for (const f of [
    "src/lib/observatory/catalog-source.ts",
    "src/lib/observatory/catalog-cursor.ts",
    "src/lib/observatory/mpp-directory.ts",
    "src/lib/observatory/402index-discovery.ts",
    "src/lib/observatory/seller-well-known.ts",
    "src/lib/observatory/usebuy-catalog.ts",
  ]) {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.match(src, /readExternalJson|readBodyCappedDetailed/, f);
    // 除外表はファイル単位なので、直した後に足された別の無上限の読みはここで止める。
    assert.equal(src.split("\n").filter((l) => FETCH_PATTERN.test(l) && !/^\s*(\/\/|\*)/.test(l)).length, 0, f);
  }
});

// 除外表はファイルと接頭辞の単位。その中に足された読みは表だけでは見えないので、ファイルごとの数を固定する（変数名では飛ばさない）。
// 増やす時は、相手と本文の上限を確かめてから数を直す。
const RAW_READ_COUNTS = join(ROOT, "tests/fixtures/audit-inputs-raw-reads.json");

function rawReadCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of listTsFiles(join(ROOT, "src"))) {
    const n = readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l) && FETCH_PATTERN.test(l.replace(/\s\/\/.*$/, ""))).length;
    if (n > 0) counts[relative(ROOT, f).replaceAll("\\", "/")] = n;
  }
  return counts;
}

test("上限を付けずに本文を読む行の数は、ファイルごとに固定", () => {
  const now = rawReadCounts();
  const pinned = JSON.parse(readFileSync(RAW_READ_COUNTS, "utf8")) as Record<string, number>;
  const changed = [...new Set([...Object.keys(now), ...Object.keys(pinned)])].filter((f) => now[f] !== pinned[f]);
  assert.deepEqual(changed.map((f) => `${f}: ${pinned[f] ?? 0} -> ${now[f] ?? 0}`), []);
});
