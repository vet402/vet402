// audit-screens.design.md — 公開頁の読めない扱い・固定文・PasteCheck・MCP 予算・OG
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ASYNC_202_FINAL_FAILED_COUNTING_NOTE } from "@/lib/observatory/async-result-public-copy";
import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import { assertOgCopyAllowed } from "@/lib/og/og-copy-guard";
import { fitBudget, MAX_STRUCTURED_BYTES } from "@/lib/mcp/tools";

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
];

test("公開 page: catch で null・[] に落とすパターンは除外表だけ", () => {
  const offenders: string[] = [];
  const allow = (file: string, line: string) =>
    CATCH_EMPTY_ALLOWLIST.some((a) => file.endsWith(a.file) && line.includes(a.lineIncludes));
  for (const file of publicAppPages()) {
    const rel = file.slice(ROOT.length + 1);
    const lines = read(rel).split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!/\.catch\s*\(\s*\(\)\s*=>\s*(null|\[\]|false|0)\b/.test(line)) continue;
      if (allow(rel, line)) continue;
      offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
    }
  }
  assert.equal(offenders.length, 0, offenders.join("\n"));
});

test("条件2の固定文", () => {
  assert.equal(
    PUBLIC_RECORDS_UNREAD_COPY,
    "vet402 could not read its records just now. Reload this page in a minute.",
  );
  assert.match(read("src/components/site/RecordsUnreadNotice.tsx"), /PUBLIC_RECORDS_UNREAD_COPY/);
});

test("文9: l1_not_counted_unproven の forPayer が async 202 failed の数え方と一致", () => {
  const doc = reasonCodeDocOf("l1_not_counted_unproven");
  assert.ok(doc);
  assert.ok(doc!.forPayer.includes(ASYNC_202_FINAL_FAILED_COUNTING_NOTE));
  assert.ok(!doc!.forPayer.includes("stays in this count"));
});

test("PasteCheck: JS なしでも GET /check?url= に着く form", () => {
  const src = read("src/components/site/home/PasteCheck.tsx");
  assert.match(src, /<form[^>]*action="\/check"[^>]*method="get"/);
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