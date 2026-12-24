// /sellers/plan?host= の最初の画面と売り手頁の一行（2026-12-16）。DB なしで描画だけを確かめる。
// 段が 402 と一致することは tests/seller-plan-page-status.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SellerPlanArticle, sellerPlanNotBuyableReason } from "@/app/sellers/plan/page";
import PriorityRetestLine from "@/app/sellers/[host]/PriorityRetestLine";
import { SellerPlanLine } from "@/components/site/SellerPlanLine";
import type { SellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";
import { readSellerPlanActiveUntil, readSellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";
import { MAX_PER_PURCHASE_UNITS as PAYER_CAP } from "@/lib/observatory/x402-payer";
import { MAX_PER_PURCHASE_UNITS as PAGE_CAP } from "@/lib/observatory/max-purchase-units";

const PAYMENT_MOUTH = /stripe|checkout|x402|pay now|subscribe|buy now/i;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");
const HOST = "shop.example";
const flat = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");

function status(over: Partial<SellerPlanHostStatus>): SellerPlanHostStatus {
  return { host: HOST, offer: { tier: "99", usd: "99", amountAtomic: "99000000" }, buyable: "yes", activeUntil: null, ...over };
}
const render = (s: SellerPlanHostStatus | null, host = HOST) =>
  renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: host, status: s }));

test("a buyable host: covers first, then host summary before the price table, price written once", () => {
  const html = render(status({}));
  const t = text(html);
  assert.match(t, /What the plan covers/);
  assert.match(t, /shop\.example: Seller plan: 99 USDC for 30 days/);
  assert.match(t, /Paid to this host in Base USDC in the last 30 days: \$500 and under \$5,000\./);
  assert.match(t, /Next: prove you run shop\.example, then pay\./);
  assert.match(html, /href="#pay"/);
  assert.match(html, /id="pay"/);
  assert.ok(t.indexOf("What the plan covers") < t.indexOf("Paid to this host in the last 30 days"), "covers is above the table");
  assert.ok(t.indexOf("Seller plan: 99 USDC") < t.indexOf("Price for 30 days"), "host summary is above the table");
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
  const html = render(status({ activeUntil: "2027-01-14 00:30" }));
  assert.match(flat(html), /Seller plan active until 2027-01-14 00:30 UTC\. Ask for the next re-measure/);
  assert.match(html, /href="#free-remeasure"/);
  assert.match(text(html), /To add 30 days: prove you run/);
  const line = renderToStaticMarkup(
    createElement(SellerPlanLine, { host: HOST, offer: { tier: "99", usd: "99" }, activeUntil: "2027-01-14 00:30" }),
  );
  assert.match(flat(line), /Seller plan active until 2027-01-14 00:30 UTC\. Ask for the next re-measure/);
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

test("the seller page line writes the price once in the plan link only", () => {
  const quoted = text(renderToStaticMarkup(createElement(SellerPlanLine, { host: HOST, offer: { tier: "299", usd: "299" } })));
  assert.match(quoted, /Is this your listing\?/);
  assert.match(quoted, /Ask vet402 to buy from it again, free/);
  assert.match(quoted, /See the seller plan: 299 USDC for 30 days/);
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

test("the paused box names the one-off re-measure, says the plan's place is not affected, and sits below the pay steps on ?host=", () => {
  const withHost = flat(render(status({})));
  const box =
    "The one-off paid priority re-measure is paused and takes no payment. Free re-measure requests stay open, and the place ahead that comes with a seller plan is not affected.";
  assert.ok(withHost.includes(box));
  assert.doesNotMatch(withHost, /Paid priority re-measure is paused/);
  const payAt = withHost.indexOf("Pay for this host");
  const boxAt = withHost.indexOf(box);
  assert.ok(payAt > 0 && boxAt > 0 && boxAt > payAt, "below the pay section");
  assert.ok(boxAt < withHost.indexOf("Ask for a free re-measure"), "above the free re-measure");
  assert.doesNotMatch(withHost, /Need a sooner purchase\? The paid priority re-measure/);
  // 買えない host（払う口なし）でも、売り手枠の箱のすぐ下には来ない。
  const refused = flat(render(status({ buyable: "no_listing" })));
  assert.ok(refused.indexOf(box) > refused.indexOf("The plan does not renew by itself"));
  // host なしの頁は今までの位置（表の下）。
  const plain = flat(renderToStaticMarkup(createElement(SellerPlanArticle, {})));
  assert.ok(plain.indexOf(box) > 0 && plain.indexOf(box) < plain.indexOf("Pay for this host"), "before pay on hostless plan page");
  const pausedTwo =
    "The one-off paid priority re-measure is paused and takes no payment. Free re-measure requests stay open, and the place ahead that comes with a seller plan is not affected.";
  assert.ok(readFileSync("src/app/sellers/page.tsx", "utf8").replace(/\s+/g, " ").includes(pausedTwo.replace(/\s+/g, " ")));
  const linePaused = flat(renderToStaticMarkup(createElement(PriorityRetestLine, { host: HOST, paused: true })));
  assert.ok(linePaused.includes(pausedTwo));
});

const PAUSED_BOX =
  "The one-off paid priority re-measure is paused and takes no payment. Free re-measure requests stay open, and the place ahead that comes with a seller plan is not affected.";

test("paused box placement: four host kinds by paused vs resumed (8 cases)", () => {
  const sooner = /Need a sooner (purchase|re-measure)/;
  const hostKinds: { label: string; host: string; status: SellerPlanHostStatus | null }[] = [
    { label: "no host", host: "", status: null },
    { label: "buyable host", host: HOST, status: status({}) },
    { label: "refused host", host: HOST, status: status({ buyable: "no_listing" }) },
    { label: "active plan host", host: HOST, status: status({ activeUntil: "2027-01-14 00:30" }) },
  ];
  for (const kind of hostKinds) {
    for (const paused of [true, false] as const) {
      const html = flat(
        renderToStaticMarkup(
          createElement(SellerPlanArticle, {
            initialHost: kind.host,
            status: kind.status,
            priorityRetestPaused: paused,
          }),
        ),
      );
      const payAt = html.indexOf("Pay for this host");
      const boxAt = html.indexOf(PAUSED_BOX);
      const freeAt = html.indexOf("Ask for a free re-measure");
      if (paused) {
        assert.ok(boxAt > 0, `${kind.label} paused`);
        assert.equal(html.match(/one-off paid priority re-measure is paused/gi)?.length, 1, kind.label);
        assert.ok(boxAt < freeAt, `${kind.label} before free`);
        if (kind.host && kind.status?.buyable !== "no_listing") {
          const codeAt = html.indexOf("Pay from your own code (proof and API steps)");
          assert.ok(payAt > 0 && codeAt > payAt, `${kind.label} has the pay section`);
          assert.ok(boxAt > codeAt, `${kind.label} below the whole pay section`);
        } else if (!kind.host) {
          assert.ok(payAt > 0 && boxAt < payAt, `${kind.label} before pay`);
        } else {
          assert.equal(payAt, -1, `${kind.label} has no pay section`);
        }
      } else {
        assert.equal(boxAt, -1, `${kind.label} resumed`);
        assert.match(html, sooner, kind.label);
      }
    }
  }
});

test("the public 402 names the bracket in the page's words and no exact receipt", async () => {
  const { sellerPlanPaymentRequired } = await import("@/lib/billing/seller-plan-core");
  const { sellerPlanBracketLabel } = await import("@/lib/sellers/seller-plan-labels");
  const quote = {
    tier: "99" as const,
    amountAtomic: "99000000",
    receivedAtomic: "612345678",
    receivedUsd: "612.345678",
    windowEnd: "2026-12-16T00:00:00.000Z",
  };
  const res = sellerPlanPaymentRequired(HOST, undefined, quote);
  const raw = await res.text();
  const header = Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8");
  for (const doc of [raw, header]) {
    const body = JSON.parse(doc) as { sellerPlan: Record<string, unknown>; accepts: { amount: string }[] };
    assert.equal(body.sellerPlan.receivedBracket, "$500 and under $5,000");
    assert.equal(body.sellerPlan.receivedBracket, sellerPlanBracketLabel("99"));
    assert.equal(body.accepts[0].amount, "99000000");
    assert.doesNotMatch(doc, /receivedAtomic|receivedUsd|612345678|612\.345678/);
  }
  // 頁の区分の行は同じ言葉。
  assert.ok(flat(render(status({}))).includes(`in the last 30 days: ${sellerPlanBracketLabel("99")}.`));
});
