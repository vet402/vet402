// 2026-12-06: 売り手からの申し立てと判定（正典 seller-disputes.ts・公開頁 /x402/seller-disputes・売り手頁の節）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DISPUTES_JSON_PATH,
  DISPUTES_MEASUREMENT_TECHNIQUE,
  DISPUTES_PAGE_DESCRIPTION,
  DISPUTES_PAGE_TITLE,
  DISPUTES_PATH,
  disputesForHost,
  hostMatchesSuffix,
  SELLER_DISPUTES,
  type SellerDispute,
} from "@/lib/observatory/seller-disputes";
import { disputeReceiptSentence, disputeSinceSentence, type PublicDispute } from "@/lib/observatory/seller-disputes-public";
import ts from "typescript";
import sitemap from "@/app/sitemap";
import { SITE_URL } from "@/lib/site-url";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const fmf = SELLER_DISPUTES.find((d) => d.id === "fmf-2026-12-06-price");

test("the canon holds the fmf dispute as decided on 2026-12-06", () => {
  assert.ok(fmf, "fmf dispute missing");
  assert.equal(fmf.receivedOn, "2026-12-06");
  assert.equal(fmf.repliedOn, "2026-12-06");
  assert.equal(fmf.hostSuffix, "fmf-x402.workers.dev");
  assert.equal(fmf.payTo, "0xB2070a4A874E7141E551890a3642bF7B24a1a148");
  assert.equal(fmf.failReason, "price_mismatch");
  assert.deepEqual(fmf.atReceipt, { listings: 208, failing: 127 });
  assert.equal(fmf.decisionHref, "/observatory/methodology#price-at-or-below");
  assert.match(fmf.decision, /asks less than the listing/);
  assert.match(fmf.decision, /asks more than the listing is still recorded as price_mismatch/);
  assert.match(fmf.decision, /2026-12-06/);
});

test("every canon row has the public shape", () => {
  const ids = new Set<string>();
  const keys: (keyof SellerDispute)[] = [
    "id",
    "receivedOn",
    "repliedOn",
    "hostSuffix",
    "payTo",
    "failReason",
    "atReceipt",
    "decision",
    "decisionHref",
    "effectiveFrom",
  ];
  for (const d of SELLER_DISPUTES) {
    // resourceUrls は掲載を名指しした申し立てだけが持つ（2026-12-06 追加）。
    const expected = "resourceUrls" in d ? [...keys, "resourceUrls" as const] : keys;
    assert.deepEqual(Object.keys(d).sort(), [...expected].sort(), `unexpected fields on ${d.id}`);
    for (const u of d.resourceUrls ?? []) {
      const parsed = new URL(u);
      assert.equal(parsed.protocol, "https:", `resourceUrls must be https on ${d.id}`);
      assert.ok(hostMatchesSuffix(parsed.hostname, d.hostSuffix), `resourceUrls outside hostSuffix on ${d.id}`);
    }
    if (d.resourceUrls) {
      assert.ok(d.resourceUrls.length > 0, `empty resourceUrls on ${d.id}`);
      assert.ok(d.atReceipt.listings <= d.resourceUrls.length, `atReceipt counts more listings than named on ${d.id}`);
    }
    assert.ok(!ids.has(d.id), `duplicate id ${d.id}`);
    ids.add(d.id);
    assert.match(d.receivedOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(d.repliedOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(d.repliedOn >= d.receivedOn);
    assert.match(d.effectiveFrom, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.ok(!Number.isNaN(new Date(d.effectiveFrom).getTime()));
    assert.equal(d.hostSuffix, d.hostSuffix.toLowerCase());
    assert.match(d.hostSuffix, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    assert.match(d.payTo, /^0x[0-9a-fA-F]{40}$/);
    assert.match(d.failReason, /^[a-z0-9_]+$/);
    assert.ok(Number.isInteger(d.atReceipt.listings) && d.atReceipt.listings > 0);
    assert.ok(Number.isInteger(d.atReceipt.failing) && d.atReceipt.failing <= d.atReceipt.listings);
    assert.match(d.decisionHref, /^\/[a-z0-9/-]+#[a-z0-9-]+$/);
  }
});

test("the decision link points at an anchor that exists on the methodology page", () => {
  const page = read("src/app/observatory/methodology/page.tsx");
  for (const d of SELLER_DISPUTES) {
    const [path, anchor] = d.decisionHref.split("#");
    assert.equal(path, "/observatory/methodology");
    assert.ok(page.includes(`id="${anchor}"`), `missing anchor ${anchor}`);
  }
});

test("the canon holds the 2026-10 form disputes that have a recorded reply", () => {
  const m = SELLER_DISPUTES.find((d) => d.id === "matryoshka-2026-10-21-price-value-why");
  assert.ok(m, "matryoshka dispute missing");
  assert.deepEqual(m.resourceUrls, ["https://business-frameworks.matryoshka-paradigms.workers.dev/node/value/why"]);
  assert.equal(m.failReason, "price_mismatch");
  assert.equal(m.receivedOn, "2026-10-21");
  assert.equal(m.repliedOn, "2026-10-21");
  assert.deepEqual(m.atReceipt, { listings: 1, failing: 1 });
  // e8e549f4 の Production デプロイ（Vercel success）。
  assert.equal(m.effectiveFrom, "2026-10-21T15:40:41Z");
  const t = SELLER_DISPUTES.find((d) => d.id === "textokit-2026-10-21-no-402");
  assert.ok(t, "textokit dispute missing");
  assert.deepEqual(t.resourceUrls, ["https://tienda.textokit.store/api/x402-ping"]);
  assert.equal(t.failReason, "no_402");
  assert.match(t.decision, /2026-10-21 04:40 UTC/);
  assert.match(t.decision, /failing probes stay in the history/);
  assert.equal(disputeReceiptSentence(t), "On 2026-10-21 the seller asked about no_402 on 1 listing, 1 failing.");
  const line = disputeSinceSentence({ ...t, now: now({ listings: 1, passing: 0, failing: 1, reprobed: 1, reprobedPassing: 0, reprobedFailing: 1 }) }, "2026-12-07T02:03:04Z");
  assert.match(line, /1 active listing match the disputed URL:/);
});

test("host suffix match: the host itself and its subdomains, nothing else", () => {
  assert.ok(hostMatchesSuffix("fmf-x402.workers.dev", "fmf-x402.workers.dev"));
  assert.ok(hostMatchesSuffix("mpp-tools.fmf-x402.workers.dev", "fmf-x402.workers.dev"));
  assert.ok(hostMatchesSuffix("A.B.FMF-X402.workers.dev.", "fmf-x402.workers.dev"));
  assert.ok(!hostMatchesSuffix("evilfmf-x402.workers.dev", "fmf-x402.workers.dev"));
  assert.ok(!hostMatchesSuffix("fmf-x402.workers.dev.evil.com", "fmf-x402.workers.dev"));
  assert.ok(!hostMatchesSuffix("workers.dev", "fmf-x402.workers.dev"));
  assert.ok(!hostMatchesSuffix("", "fmf-x402.workers.dev"));
  assert.ok(!hostMatchesSuffix("x.workers.dev", ""));
  assert.equal(disputesForHost("mpp-tools.fmf-x402.workers.dev")[0]?.id, "fmf-2026-12-06-price");
  assert.deepEqual(disputesForHost("edge.goldsky.com"), []);
});

const now = (over: Partial<NonNullable<PublicDispute["now"]>> = {}): NonNullable<PublicDispute["now"]> => ({
  listings: 208,
  failing: 90,
  passing: 100,
  reprobed: 120,
  reprobedPassing: 60,
  reprobedFailing: 50,
  latestProbeAt: "2026-12-07T01:00:00Z",
  ...over,
});

test("sentences follow the read numbers", () => {
  assert.ok(fmf);
  assert.equal(disputeReceiptSentence(fmf), "On 2026-12-06 the seller asked about price_mismatch on 208 listings, 127 failing.");
  const line = disputeSinceSentence({ ...fmf, now: now() }, "2026-12-07T02:03:04Z");
  assert.equal(
    line,
    "Since the decision took effect at 2026-12-06 06:46 UTC, vet402 checked 120 of them again. 60 now pass and 50 still fail on price_mismatch. " +
      "As of 2026-12-07 02:03 UTC, 208 active listings match this host: 100 pass and 90 fail on price_mismatch by their latest check.",
  );
  const none = disputeSinceSentence({ ...fmf, now: now({ reprobed: 0, reprobedPassing: 0, reprobedFailing: 0, listings: 1 }) }, "2026-12-06T07:00:00Z");
  assert.match(none, /these listings are waiting for their next check\./);
  assert.match(none, /1 active listing match/);
  const unread = disputeSinceSentence({ ...fmf, now: null }, null);
  assert.ok(!/\d{3}/.test(unread.replace(/2026-12-06/g, "")), "no counts when the read failed");
});

/** JSX の散文（JsxText と JSX の中の文字列）だけを拾う。HTML の実体参照は文字に戻す。 */
function jsxProse(src: string, file: string): string {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  const visit = (node: ts.Node, inJsx: boolean) => {
    if (ts.isJsxText(node)) out.push(node.getText(sf));
    else if (inJsx && ts.isStringLiteral(node) && !ts.isJsxAttribute(node.parent)) out.push(node.text);
    const jsx = inJsx || ts.isJsxElement(node) || ts.isJsxFragment(node);
    ts.forEachChild(node, (c) => visit(c, jsx));
  };
  visit(sf, false);
  return out.join(" ").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

/** 公開の英語の決まり: em dash・セミコロン・we/our/us・通話の誘い・メールアドレスを書かない。 */
function assertPublicEnglish(text: string, where: string) {
  assert.ok(!/[;—]/.test(text), `semicolon or em dash in ${where}: ${text}`);
  assert.ok(!/\b(we|our|us)\b/i.test(text), `first person plural in ${where}: ${text}`);
  assert.ok(!/\b(call|calls|zoom|meeting)\b/i.test(text), `call invitation in ${where}: ${text}`);
  assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(text), `email address in ${where}: ${text}`);
}

test("public copy keeps the public English rules", () => {
  assert.ok(fmf);
  const texts = [
    DISPUTES_PAGE_TITLE,
    DISPUTES_PAGE_DESCRIPTION,
    DISPUTES_MEASUREMENT_TECHNIQUE,
    ...SELLER_DISPUTES.map((d) => d.decision),
    disputeReceiptSentence(fmf),
    disputeSinceSentence({ ...fmf, now: now() }, "2026-12-07T02:03:04Z"),
    disputeSinceSentence({ ...fmf, now: now({ reprobed: 0 }) }, "2026-12-07T02:03:04Z"),
    disputeSinceSentence({ ...fmf, now: null }, null),
  ];
  for (const t of texts) assertPublicEnglish(t, "copy");
  for (const rel of ["src/app/x402/seller-disputes/page.tsx", "src/app/sellers/[host]/DisputesSection.tsx"]) {
    const src = read(rel);
    assertPublicEnglish(jsxProse(src, rel), rel);
    // 数は読んだ値から作る（固定の 4 桁以上の数を書かない）。
    assert.ok(!/[^\d-]\d{1,3},\d{3}\b/.test(src), `a fixed count is written in ${rel}`);
  }
});

test("the canon carries no seller words: no mail text, address or person fields", () => {
  const src = read("src/lib/observatory/seller-disputes.ts");
  assert.ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(src), "email address in the canon");
  for (const d of SELLER_DISPUTES) {
    for (const k of Object.keys(d)) assert.ok(!/mail|name|quote|message|body|contact/i.test(k), `field ${k} looks like seller words`);
  }
});

test("the page, the section and the JSON route read the canon and the public module", () => {
  const page = read("src/app/x402/seller-disputes/page.tsx");
  assert.match(page, /datasetJsonLd\(/);
  assert.match(page, /getSellerDisputesCached/);
  const route = read("src/app/x402/seller-disputes.json/route.ts");
  assert.ok(!/from\s+["'][^"']*cached-reads["']/.test(route));
  assert.match(route, /readSellerDisputesFromEnv/);
  const sellerPage = read("src/app/sellers/[host]/page.tsx");
  assert.equal(sellerPage.match(/<DisputesSection host=/g)?.length, 2, "the section sits where RetestRequestsSection sits");
  assert.equal(sellerPage.match(/<RetestRequestsSection host=/g)?.length, 2);
});

test("discovery: sitemap, llms.txt and the statistics page point at the new page", async () => {
  const urls = await sitemap();
  assert.ok(urls.some((e) => e.url === `${SITE_URL}${DISPUTES_PATH}`), "sitemap missing the disputes page");
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(`https://vet402.com${DISPUTES_PATH}`));
  assert.ok(llms.includes(`https://vet402.com${DISPUTES_JSON_PATH}`));
  assert.ok(!/seller-disputes[^\n]*;/.test(llms), "semicolon in the llms.txt lines");
  assert.match(read("src/app/x402/statistics/page.tsx"), /href="\/x402\/seller-disputes"/);
});

test("without a database the JSON route answers 503 and no counts", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET } = await import("@/app/x402/seller-disputes.json/route");
    const res = await GET();
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "unavailable" });
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});
