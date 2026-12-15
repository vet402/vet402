// /sellers/plan?host= の最初の画面と売り手頁の一行（2026-12-16）。DB なしで描画だけを確かめる。
// 段が 402 と一致することは tests/seller-plan-page-status.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SellerPlanArticle, sellerPlanNotBuyableReason } from "@/app/sellers/plan/page";
import { SellerPlanLine } from "@/components/site/SellerPlanLine";
import type { SellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";
import { readSellerPlanActiveUntil, readSellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";
import { MAX_PER_PURCHASE_UNITS as PAYER_CAP } from "@/lib/observatory/x402-payer";
import { MAX_PER_PURCHASE_UNITS as PAGE_CAP } from "@/lib/observatory/max-purchase-units";

const PAYMENT_MOUTH = /stripe|checkout|x402|pay now|subscribe|buy now/i;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");
const HOST = "shop.example";

function status(over: Partial<SellerPlanHostStatus>): SellerPlanHostStatus {
  return { host: HOST, offer: { tier: "99", usd: "99", amountAtomic: "99000000" }, buyable: "yes", activeUntil: null, ...over };
}
const render = (s: SellerPlanHostStatus | null, host = HOST) =>
  renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: host, status: s }));

test("a buyable host: tier, bracket and next step come before the price table, written once", () => {
  const html = render(status({}));
  const t = text(html);
  assert.match(t, /shop\.example: Seller plan: 99 USDC for 30 days/);
  assert.match(t, /Paid to this host in Base USDC in the last 30 days: \$500 and under \$5,000\./);
  assert.match(t, /Next: prove you run shop\.example \(steps 1 to 3\), then pay \(step 4\)\./);
  assert.match(html, /href="#pay"/);
  assert.match(html, /id="pay"/);
  assert.ok(t.indexOf("Seller plan: 99 USDC") < t.indexOf("Paid to this host in the last 30 days"), "summary is above the table");
  assert.equal(t.match(/99 USDC/g)?.length, 1, "the price is written once");
  assert.doesNotMatch(t, PAYMENT_MOUTH);
});

test("a host the 402 refuses: no pay steps, one reason line", () => {
  for (const kind of ["no_listing", "not_buyable"] as const) {
    const s = status({ buyable: kind, offer: { tier: "29", usd: "29", amountAtomic: "29000000" } });
    const html = render(s);
    const t = text(html);
    const reason = sellerPlanNotBuyableReason(s);
    assert.ok(reason, kind);
    assert.ok(t.includes(reason), kind);
    assert.match(t, /Nothing can be paid for this host here\./, kind);
    assert.doesNotMatch(html, /id="pay"/, kind);
    assert.doesNotMatch(t, /\/api\/v1\/billing\/seller-plan\?host=/, kind);
    assert.doesNotMatch(t, /Seller plan: \d+ USDC/, kind);
    assert.doesNotMatch(t, PAYMENT_MOUTH, kind);
    // 無料の測り直しは開いたまま。
    assert.match(html, /id="free-remeasure"/, kind);
  }
  assert.match(sellerPlanNotBuyableReason(status({ buyable: "not_buyable" }))!, /at or under \$1\.00 per call/);
  assert.equal(sellerPlanNotBuyableReason(status({ buyable: "yes" })), null);
  assert.equal(sellerPlanNotBuyableReason(status({ buyable: null })), null);
});

test("the page's cap is the payer's cap (same binding, not a copy)", () => {
  assert.equal(PAGE_CAP, PAYER_CAP);
  assert.match(readFileSync("src/lib/observatory/x402-payer.ts", "utf8"), /import \{ MAX_PER_PURCHASE_UNITS \} from "\.\/max-purchase-units"/);
  assert.doesNotMatch(readFileSync("src/lib/observatory/x402-payer.ts", "utf8"), /OBSERVATORY_L1_MAX_PURCHASE_UNITS/);
});

test("an active plan shows its end date and the way to the next re-measure, on both pages", () => {
  const html = render(status({ activeUntil: "2027-01-15" }));
  assert.match(text(html), /Seller plan active until 2027-01-15 UTC\. Ask for the next re-measure/);
  assert.match(html, /href="#free-remeasure"/);
  assert.match(text(html), /To add 30 days: prove you run/);
  const line = renderToStaticMarkup(
    createElement(SellerPlanLine, { host: HOST, offer: { tier: "99", usd: "99" }, activeUntil: "2027-01-15" }),
  );
  assert.match(text(line), /Seller plan active until 2027-01-15 UTC\. Ask for the next re-measure/);
  assert.match(line, /href="\/sellers\/plan\?host=shop\.example#free-remeasure"/);
});

test("unread state draws the page as before: no summary, pay steps kept", () => {
  for (const s of [null, status({ offer: null, buyable: null, activeUntil: null })]) {
    const html = render(s);
    assert.doesNotMatch(text(html), /Seller plan: \d+ USDC|plan active until|does not sell a seller plan/);
    assert.match(html, /id="pay"/);
  }
  // 頁の host と違う状態は使わない。
  assert.doesNotMatch(text(render(status({ host: "other.example" }))), /Seller plan: 99 USDC/);
});

test("a missing grants table reads as no plan, and no database reads as nothing", async () => {
  const missing = { execute: async () => Promise.reject(Object.assign(new Error("relation does not exist"), { code: "42P01" })) };
  assert.equal(await readSellerPlanActiveUntil(missing, HOST), null);
  const prev = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.deepEqual(await readSellerPlanHostStatus(HOST), { host: HOST, offer: null, buyable: null, activeUntil: null });
    assert.equal(await readSellerPlanHostStatus("not a host"), null);
  } finally {
    if (prev !== undefined) process.env.DATABASE_URL = prev;
  }
});

test("the seller page line writes the price once", () => {
  const quoted = text(renderToStaticMarkup(createElement(SellerPlanLine, { host: HOST, offer: { tier: "299", usd: "299" } })));
  assert.match(quoted, /Is this your listing\? Seller plan: 299 USDC for 30 days\. Or ask for a free re-measure/);
  assert.equal(quoted.match(/299/g)?.length, 1);
  // 売り手頁は本文の列（.sheet）の中に一行を置く。
  assert.match(readFileSync("src/app/sellers/[host]/page.tsx", "utf8"), /<div className="sheet py-0 max-sm:py-0">\s*<SellerPlanLine/);
});

test("no 'tier N at N USDC' wording is left in src", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|md|mdx|json)$/.test(e)) files.push(p);
    }
  };
  walk("src");
  assert.ok(files.length > 100);
  const hits = files.filter((f) => /tier \$\{[^}]+\} at \$\{|tier \d+ at \d+ USDC/.test(readFileSync(f, "utf8")));
  assert.deepEqual(hits, []);
});
