// audit-screens r4 — digest・error 境界・erc-8004 読めない扱い・固定文・PasteCheck・MCP 予算
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ASYNC_202_FINAL_FAILED_COUNTING_NOTE } from "@/lib/observatory/async-result-public-copy";
import {
  PUBLIC_RECORDS_UNREAD_COPY,
  readRecord,
  shouldSoftFailPublicRecordsRead,
} from "@/lib/public/records-read";
import {
  PUBLIC_RECORDS_UNREAD_DIGEST,
  PublicRecordsUnavailableError,
  isPublicRecordsUnavailableError,
} from "@/lib/public/records-read-errors";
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
  {
    file: "src/app/memo/page.tsx",
    lineIncludes: ".catch(() => null)",
    reason: "home-ledger.test.ts pins memo; unread draws neither ledger section (not empty-state copy)",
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

test("PublicRecordsUnavailableError: 固定 digest", () => {
  const err = new PublicRecordsUnavailableError();
  assert.equal(err.digest, PUBLIC_RECORDS_UNREAD_DIGEST);
});

test("isPublicRecordsUnavailableError: message が伏せられた Error で digest だけ true", () => {
  const err = new Error(
    "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details.",
  ) as Error & { digest: string };
  err.digest = PUBLIC_RECORDS_UNREAD_DIGEST;
  assert.equal(isPublicRecordsUnavailableError(err), true);
});

test("isPublicRecordsUnavailableError: ほかの digest では false", () => {
  const err = new Error("x") as Error & { digest: string };
  err.digest = "NEXT_DIGEST_OTHER";
  assert.equal(isPublicRecordsUnavailableError(err), false);
});

const PUBLIC_ROUTE_ERROR_FILES = [
  "src/app/error.tsx",
  "src/app/accuracy/error.tsx",
  "src/app/agent/[agentId]/error.tsx",
  "src/app/leaderboard/error.tsx",
  "src/app/observatory/error.tsx",
  "src/app/observatory/state/error.tsx",
  "src/app/observatory/e/[id]/error.tsx",
  "src/app/payee/[address]/error.tsx",
  "src/app/sellers/error.tsx",
  "src/app/status/error.tsx",
];

test("公開 error.tsx: 全部 PublicRouteError を使う", () => {
  for (const rel of PUBLIC_ROUTE_ERROR_FILES) {
    const src = read(rel);
    assert.match(src, /PublicRouteError/, rel);
    assert.ok(!src.includes("isPublicRecordsUnavailableError"), rel);
  }
});

test("erc-8004 status: ok 以外の集計は読めなかった（throw）・agent 不在は 404", () => {
  assert.match(read("src/lib/observatory/erc8004-page.ts"), /requireErc8004MatchOk/);
  const pillar = read("src/app/erc-8004/page.tsx");
  assert.match(pillar, /requireErc8004MatchOk/);
  assert.ok(!pillar.includes("VET402_SCREEN_AUDIT"));
  const agent = read("src/app/erc-8004/agents/[chain]/[agentId]/page.tsx");
  assert.match(agent, /requireErc8004MatchOk/);
  assert.match(agent, /notFound\(\)/);
});

test("readRecord: 本番は失敗で throw", async () => {
  const url = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://placeholder";
  const phase = process.env.NEXT_PHASE;
  delete process.env.NEXT_PHASE;
  try {
    assert.equal(shouldSoftFailPublicRecordsRead(), false);
    await assert.rejects(() => readRecord(() => Promise.reject(new Error("fail"))));
  } finally {
    if (url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = url;
    if (phase === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = phase;
  }
});
