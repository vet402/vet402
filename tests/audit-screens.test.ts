// audit-screens r2 — 公開頁の読めない扱い・固定文・PasteCheck・MCP 予算・OG・HTML
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ASYNC_202_FINAL_FAILED_COUNTING_NOTE } from "@/lib/observatory/async-result-public-copy";
import {
  PUBLIC_RECORDS_UNREAD_COPY,
  readPublicRecordsRevalidated,
  shouldSoftFailPublicRecordsRead,
} from "@/lib/public/records-read";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import { assertOgCopyAllowed } from "@/lib/og/og-copy-guard";
import { fitBudget, MAX_STRUCTURED_BYTES } from "@/lib/mcp/tools";
import { RecordsUnreadNotice } from "@/components/site/RecordsUnreadNotice";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function walkTs(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkTs(p, out);
    else if (e.name.endsWith(".ts") || e.name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

/** 公開 page ファイルだけ（dashboard・api・billing・protect 範囲外）。 */
function publicAppPages(): string[] {
  const app = join(ROOT, "src/app");
  return walkTs(app).filter((p) => {
    const rel = p.slice(ROOT.length + 1);
    if (rel.includes("/dashboard/")) return false;
    if (rel.includes("/api/billing/")) return false;
    if (rel.startsWith("src/app/api/")) return false;
    if (rel.includes("/protect/")) return false;
    return rel.endsWith("/page.tsx") || rel === "src/app/page.tsx";
  });
}

const CATCH_EMPTY_ALLOWLIST: { file: string; lineIncludes: string; reason: string }[] = [
  {
    file: "src/app/sitemap.ts",
    lineIncludes: ".catch(() => []",
    reason: "sitemap generation; failures omit optional URLs, not a public ledger empty state",
  },
  {
    file: "src/components/site/home/PasteCheck.tsx",
    lineIncludes: ".catch(() => null))?.error",
    reason: "client JSON parse on 429 body, not a ledger read",
  },
  {
    file: "src/app/rwa/[address]/page.tsx",
    lineIncludes: "res.json().catch(() => null)",
    reason: "CDP API JSON parse, not vet402 ledger",
  },
  {
    file: "src/app/sellers/page.tsx",
    lineIncludes: "getIndexableSellerHostsCached().catch(() => []",
    reason: "indexable host list falls back to empty index set; board null uses SellersNotice (separate read)",
  },
  {
    file: "src/app/sellers/[host]/page.tsx",
    lineIncludes: "getIndexableSellerHostsCached().catch(() => []",
    reason: "decorative indexable host read; omit SEO extras only",
  },
  {
    file: "src/app/x402/sellers/[host]/page.tsx",
    lineIncludes: "getIndexableSellerHostsCached().catch(() => []",
    reason: "decorative indexable host read",
  },
  {
    file: "src/app/observatory/glossary/page.tsx",
    lineIncludes: "getIndexableSellerHostsCached().catch(() => []",
    reason: "decorative indexable host read",
  },
  {
    file: "src/app/corrections/page.tsx",
    lineIncludes: "getEndpointNames",
    reason: "decorative endpoint display names; main table uses readPublicRecords",
  },
  {
    file: "src/app/payee/[address]/page.tsx",
    lineIncludes: "getAddress(wallet)",
    reason: "checksum display normalization, not ledger",
  },
  {
    file: "src/app/agent/[agentId]/page.tsx",
    lineIncludes: "agent_score_timeout",
    reason: "score timeout race returns Score unavailable right now (unchanged copy)",
  },
];

function catchEmptyOffenders(src: string, rel: string): string[] {
  const offenders: string[] = [];
  const allow = (line: string) =>
    CATCH_EMPTY_ALLOWLIST.some((a) => rel.endsWith(a.file) && line.includes(a.lineIncludes));
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
  if (/\.catch\s*\(\s*\(\)\s*=>\s*(null|\[\]|false|0)\b/.test(line) && !allow(line)) {
      offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    }
  if (/catch\s*\{[^}]*\b(null|\[\]|false|0)\b/.test(line) && !allow(line)) {
      if (rel.includes("agent/") && line.includes("score = null")) continue;
      if (rel.includes("payee/") && line.includes("score = null")) continue;
      offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    }
  }
  return offenders;
}

test("公開 page: catch で null・[] に落とすパターンは除外表だけ", () => {
  const all: string[] = [];
  for (const file of publicAppPages()) {
    const rel = file.slice(ROOT.length + 1);
    all.push(...catchEmptyOffenders(read(rel), rel));
  }
  assert.equal(all.length, 0, all.join("\n"));
});

test("条件2の固定文", () => {
  assert.equal(
    PUBLIC_RECORDS_UNREAD_COPY,
    "vet402 could not read its records just now. Reload this page in a minute.",
  );
  const html = renderToStaticMarkup(createElement(RecordsUnreadNotice));
  assert.ok(html.includes(PUBLIC_RECORDS_UNREAD_COPY));
  assert.ok(!html.match(/\bNo /), html);
});

test("文9: l1_not_counted_unproven の forPayer が async 202 failed の数え方と一致", () => {
  const doc = reasonCodeDocOf("l1_not_counted_unproven");
  assert.ok(doc);
  assert.ok(doc!.forPayer.includes(ASYNC_202_FINAL_FAILED_COUNTING_NOTE));
  assert.ok(doc!.forPayer.includes("stays in this count"));
});

test("PasteCheck: JS なしでも GET /check?url= に着く form", () => {
  const src = read("src/components/site/home/PasteCheck.tsx");
  assert.match(src, /<form[^>]*action="\/check"[^>]*method="get"/);
  assert.ok(!src.includes(PUBLIC_RECORDS_UNREAD_COPY), "PasteCheck keeps Try again shortly for 503");
});

test("og-card: ホスト名の safe は禁止語判定から外す", () => {
  assert.doesNotThrow(() => assertOgCopyAllowed("Seller on safe.example.com"));
});

test("MCP fitBudget: reason_codes だけでは 7000 バイトを超えない", () => {
  const huge = Array.from({ length: 200 }, (_, i) => `l1_paid_not_delivered_${i}`);
  const out = {
    truncated: false,
    reason_codes: huge,
    reasons: [{ code: "x", text: "y" }],
    l1_purchases: [],
  };
  fitBudget(out, ["reasons", "l1_purchases"]);
  assert.ok(Buffer.byteLength(JSON.stringify(out), "utf8") <= MAX_STRUCTURED_BYTES);
  assert.equal(out.truncated, false);
  assert.equal(out.reason_codes.length, 200);
});

test("MCP fitBudget: reason_codes を truncate 配列に入れない", () => {
  assert.match(read("src/lib/mcp/tools.ts"), /fitBudget\(out, \["reasons", "l1_purchases"\]\)/);
});

test("/leaderboard: 読めない時は RecordsUnreadNotice", () => {
  const src = read("src/app/leaderboard/page.tsx");
  assert.match(src, /readPublicRecords\(\(\) => fetchLeaderboard/);
  assert.match(src, /boardUnread/);
  assert.match(src, /\{boardUnread \? \(/);
  assert.ok(!src.includes("{false && boardUnread"));
  assert.match(src, /RecordsUnreadNotice/);
});

test("/approve: DB 無しは 404 にしない", () => {
  const src = read("src/app/approve/[id]/page.tsx");
  assert.ok(!src.includes("if (!db) notFound()"));
  assert.match(src, /RecordsUnreadNotice/);
});

test("/agent: 読めない時は has not registered を出さない", () => {
  const src = read("src/app/agent/[agentId]/page.tsx");
  assert.match(src, /\{identityUnread \? \(/);
  assert.ok(!src.includes("{false && identityUnread"));
  assert.match(src, /RecordsUnreadNotice/);
  const idxUnread = src.indexOf("identityUnread");
  const idxReg = src.indexOf("has not registered");
  assert.ok(idxUnread > 0 && idxReg > idxUnread, "unread branch before registered copy");
});

test("/payee: 読めない時は has not registered を出さない", () => {
  const src = read("src/app/payee/[address]/page.tsx");
  assert.match(src, /identityUnread/);
  assert.match(src, /RecordsUnreadNotice/);
});

test("app/error.tsx: 台帳失敗は条件2の文", () => {
  assert.match(read("src/app/error.tsx"), /PUBLIC_RECORDS_UNREAD_COPY|recordsUnread/);
});

test("/x402: ISR 頁は readPublicRecordsRevalidated を使う", () => {
  assert.match(read("src/app/x402/page.tsx"), /readPublicRecordsRevalidated\(\(\) => getObservatoryStatsCached\(\)\)/);
});

test("agent noindex: 装飾読みの失敗で noindex に倒さない", () => {
  assert.match(read("src/app/agent/[agentId]/page.tsx"), /if \(!r\.ok\) return true;/);
});

test("readPublicRecordsRevalidated: 本番は失敗で throw", async () => {
  const url = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://placeholder";
  const phase = process.env.NEXT_PHASE;
  delete process.env.NEXT_PHASE;
  try {
    assert.equal(shouldSoftFailPublicRecordsRead(), false);
    await assert.rejects(() => readPublicRecordsRevalidated(() => Promise.reject(new Error("fail"))));
  } finally {
    if (url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = url;
    if (phase === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = phase;
  }
});