// 2026-11-30: Solana x402 delivery report #1 (/x402/report/solana/2026-11).
// The page reads every figure from content/reports/solana-2026-11.json. A draft is noindex and stays out of
// the sitemap and llms.txt. On the publication day the file is regenerated from the frozen month.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";
import {
  deliveryRateExcludingInconclusive4xxPct,
  deliveryRatePct,
  getSolanaReport,
  solanaReportPath,
  solanaReportProblems,
  solanaReportSitemapRows,
  type SolanaReportData,
} from "@/lib/reports/solana-delivery-report";

const MONTH = "2026-11";
const PAGE = "src/app/x402/report/solana/2026-11/page.tsx";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("the data file renders: counts add up and the rate comes from them", () => {
  const d = getSolanaReport(MONTH);
  assert.ok(d);
  assert.deepEqual(solanaReportProblems(d!), []);
  const m = d!.monthFigures;
  assert.equal(m.delivered + m.http4xxAfterPayment + m.noHttpResponse + m.other, m.settled);
  assert.equal(deliveryRatePct({ ...m, settled: 413, delivered: 387 }), 93.7);
  const ne = d!.monthNotEstablished!;
  assert.equal(ne.notEstablished, 64);
  assert.equal(ne.settled4xx, 57);
  assert.equal(ne.noHttpStatus, 7);
  assert.equal(ne.settledExcludingInconclusive4xx, 434);
  assert.equal(deliveryRateExcludingInconclusive4xxPct(m, ne.settled4xx), 98.4);
});

test("reproduce script emits month_not_established matching the data file", () => {
  const out = spawnSync(
    "python3",
    ["scripts/reports/reproduce-solana-month.py", MONTH],
    { cwd: process.cwd(), encoding: "utf8", timeout: 180_000 },
  );
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const line = out.stdout.split("\n").find((l: string) => l.startsWith("month_not_established "));
  assert.ok(line);
  const emitted = JSON.parse(line!.slice("month_not_established ".length));
  assert.deepEqual(emitted, getSolanaReport(MONTH)!.monthNotEstablished);
});

test("the path sits under the monthly report", () => {
  assert.equal(solanaReportPath(MONTH), "/x402/report/solana/2026-11");
});

test("a draft is noindex and out of the sitemap and llms.txt", async () => {
  const d = getSolanaReport(MONTH)!;
  const url = `${SITE_URL}${solanaReportPath(MONTH)}`;
  if (d.status === "draft") {
    assert.deepEqual(solanaReportSitemapRows(), []);
    assert.equal((await sitemap()).some((e) => e.url === url), false);
    assert.equal(read("public/llms.txt").includes(solanaReportPath(MONTH)), false);
  } else {
    assert.ok((await sitemap()).some((e) => e.url === url));
    assert.ok(read("public/llms.txt").includes(url));
  }
  assert.match(read(PAGE), /noindex: d\.status !== "final"/);
});

test("a final file must come from the frozen month with its SHA-256", () => {
  const d = getSolanaReport(MONTH)!;
  const fakeFinal: SolanaReportData = { ...d, status: "final", published: "2026-12-01" };
  if (d.source.kind === "live_export") {
    const problems = solanaReportProblems(fakeFinal);
    assert.ok(problems.includes("a final report must come from the frozen month"));
    assert.ok(problems.includes("a final report needs contentSha256"));
  }
  const frozenFinal: SolanaReportData = {
    ...fakeFinal,
    source: {
      ...d.source,
      kind: "frozen",
      csvUrl: `https://vet402.com/api/v1/reports/${MONTH}.csv`,
      frozenAt: "2026-12-01T10:30:00.000Z",
      rowCount: 10000,
      contentSha256: "a".repeat(64),
    },
  };
  assert.deepEqual(solanaReportProblems(frozenFinal), []);
});

test("broken counts are refused", () => {
  const d = getSolanaReport(MONTH)!;
  const bad: SolanaReportData = { ...d, monthFigures: { ...d.monthFigures, delivered: d.monthFigures.delivered + 1 } };
  assert.ok(solanaReportProblems(bad).some((p) => p.includes("must equal settled")));
});

test("the data file names no seller", () => {
  const raw = read("content/reports/solana-2026-11.json");
  const hosts = raw.match(/https?:\/\/([^/"]+)/g) ?? [];
  for (const h of hosts) assert.match(h, /^https:\/\/vet402\.com$/, h);
  assert.doesNotMatch(raw, /0x[0-9a-fA-F]{40}/);
});

test("the page prose has no we, semicolons, dashes or revenue, and states what it is", () => {
  const src = read(PAGE);
  assert.doesNotMatch(src, /[—–]/);
  const jsx = src.slice(src.indexOf("<main"));
  const prose = [...jsx.matchAll(/>([^<>{}]+)</g)].map((x) => x[1]!.replace(/&[a-z]+;/g, "").trim()).filter((s) => /[a-z]{3}/i.test(s));
  const strings = [...src.matchAll(/"([^"\n]{24,})"/g)].map((x) => x[1]!).filter((s) => / /.test(s) && !s.includes("/"));
  for (const t of [...prose, ...strings]) {
    assert.equal(/\b(we|our|us)\b/i.test(t), false, t);
    assert.equal(/;/.test(t), false, t);
    assert.doesNotMatch(t, /\brevenue\b|\bMRR\b/i, t);
  }
  assert.match(src, /not a guarantee of how any endpoint answers the next call/);
  assert.match(src, /No seller is named in this report/);
  assert.match(src, /data-denominator/);
  assert.match(src, /<span>Sen<\/span>/);
  assert.match(src, /reproduce-solana-month\.py/);
  assert.match(src, /data-inconclusive-4xx-note/);
  assert.match(src, /\/observatory\/methodology/);
  assert.match(src, /Not established \(delivery column\)/);
  assert.match(src, /Settled excluding inconclusive 4xx/);
});
