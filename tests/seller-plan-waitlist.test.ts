// Seller plan and risk-data reservations (2026-12-03). Count interest. Take no payment.
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import sitemap from "@/app/sitemap";
import { SellerPlanArticle } from "@/app/sellers/plan/page";
import { RiskDataArticle } from "@/app/data/risk/page";
import { WatchArticle, watchAddCurl, watchHostFromQuery } from "@/app/watch/page";
import { SellerPlanLine } from "@/components/site/SellerPlanLine";
import { PricingSection } from "@/components/site/PricingSection";
import { __setDbForTests } from "@/lib/db/client";
import {
  cleanUtmSource,
  hostFromWaitlistNote,
  packWaitlistNote,
  utmSourceFromWaitlistNote,
} from "@/lib/waitlist/input";
import { SITE_URL } from "@/lib/site-url";
import {
  SELLER_PLAN_PATH,
  SELLER_PLAN_PROOF_CONFIRM_PATH,
  SELLER_PLAN_PROOF_PATH,
  SELLER_PLAN_WELL_KNOWN_PATH,
} from "@/lib/billing/seller-plan-terms";

const read = (rel: string) => readFileSync(rel, "utf8");

const PAYMENT_MOUTH = /stripe|checkout|x402|pay now|subscribe|buy now/i;

function post(body: unknown, ip: string) {
  return import("@/app/api/v1/waitlist/route").then(({ POST }) =>
    POST(
      new NextRequest("http://localhost/api/v1/waitlist", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": ip,
        },
        body: JSON.stringify(body),
      }),
    ),
  );
}

test("waitlist accepts seller_plan and risk_data, rejects a bad host, and stores host on the note", async () => {
  const priorProxy = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "generic";
  const seen: { row: { email?: string; interest?: string; note?: string | null } | null } = { row: null };
  try {
    const badHost = await post(
      { email: "seller@example.com", interest: "seller_plan", host: "https://example.com/pay" },
      "203.0.113.10",
    );
    assert.equal(badHost.status, 400);
    assert.equal((await badHost.json()).error, "invalid_input");

    const tooLong = await post(
      { email: "seller@example.com", interest: "seller_plan", host: `${"a".repeat(254)}.com` },
      "203.0.113.11",
    );
    assert.equal(tooLong.status, 400);

    const spaced = await post(
      { email: "seller@example.com", interest: "risk_data", host: "not a host" },
      "203.0.113.12",
    );
    assert.equal(spaced.status, 400);

    const unknown = await post(
      { email: "seller@example.com", interest: "seller_platinum", host: "example.com" },
      "203.0.113.13",
    );
    assert.equal(unknown.status, 400);

    const noDb = await post(
      { email: "seller@example.com", interest: "seller_plan", host: "API.Example.com" },
      "203.0.113.14",
    );
    assert.equal(noDb.status, 503);

    const riskNoHost = await post(
      { email: "risk@example.com", interest: "risk_data", note: "bundle" },
      "203.0.113.15",
    );
    assert.notEqual(riskNoHost.status, 400);

    __setDbForTests({
      insert() {
        return {
          values(row: { email?: string; interest?: string; note?: string | null }) {
            if (row && typeof row === "object" && "email" in row) seen.row = row;
            return {
              onConflictDoNothing: async () => undefined,
              onConflictDoUpdate() {
                return { returning: async () => [] };
              },
            };
          },
        };
      },
    });

    const saved = await post(
      { email: "Seller@Example.com", interest: "seller_plan", host: "API.Example.com", note: "please measure" },
      "203.0.113.16",
    );
    assert.equal(saved.status, 201);
    assert.equal(seen.row?.email, "seller@example.com");
    assert.equal(seen.row?.interest, "seller_plan");
    assert.equal(seen.row?.note, packWaitlistNote("api.example.com", "please measure"));
    assert.equal(hostFromWaitlistNote(seen.row?.note ?? null), "api.example.com");

    const savedRisk = await post(
      { email: "risk@example.com", interest: "risk_data" },
      "203.0.113.17",
    );
    assert.equal(savedRisk.status, 201);
    assert.equal(seen.row?.interest, "risk_data");
    assert.equal(seen.row?.note, null);

    const blankHost = await post(
      { email: "seller@example.com", interest: "premium_data", host: "", note: "still here" },
      "203.0.113.18",
    );
    assert.equal(blankHost.status, 201);
    assert.equal(seen.row?.interest, "premium_data");
    assert.equal(seen.row?.note, "still here");

    // 2026-12-04: a free re-measure request names the listing host, or it is refused.
    const retestNoHost = await post({ email: "seller@example.com", interest: "seller_retest" }, "203.0.113.31");
    assert.equal(retestNoHost.status, 400);
    const retest = await post(
      { email: "seller@example.com", interest: "seller_retest", host: "shop.example" },
      "203.0.113.32",
    );
    assert.equal(retest.status, 201);
    assert.equal(seen.row?.interest, "seller_retest");
    assert.equal(hostFromWaitlistNote(seen.row?.note ?? null), "shop.example");

    // 2026-12-05 H-WATCH-CTA: a seller watch request names the seller host too.
    const watchNoHost = await post({ email: "buyer@example.com", interest: "seller_watch" }, "203.0.113.33");
    assert.equal(watchNoHost.status, 400);
    const watch = await post(
      { email: "buyer@example.com", interest: "seller_watch", host: "api.seller.example" },
      "203.0.113.34",
    );
    assert.equal(watch.status, 201);
    assert.equal(seen.row?.interest, "seller_watch");
    assert.equal(hostFromWaitlistNote(seen.row?.note ?? null), "api.seller.example");
  } finally {
    __setDbForTests(null);
    if (priorProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = priorProxy;
  }
});

test("packed host round-trips and stays inside the note limit", () => {
  const host = "shop.example";
  const packed = packWaitlistNote(host, "n".repeat(500));
  assert.ok(packed);
  assert.ok(packed.length <= 500);
  assert.equal(hostFromWaitlistNote(packed), host);
  assert.equal(packWaitlistNote(null, "plain note"), "plain note");
  assert.equal(hostFromWaitlistNote("plain note"), null);
});

test("seller plan and risk data pages render the reservation and no payment mouth", () => {
  const seller = renderToStaticMarkup(createElement(SellerPlanArticle, { initialHost: "shop.example" }));
  assert.match(seller, /\$29/);
  assert.match(seller, /\$99/);
  assert.match(seller, /\$299/);
  assert.match(seller, /30 days/);
  assert.match(seller, /does not renew by itself/);
  assert.match(seller, /vet402 sets the price for 30 days from what the host was paid on Base USDC/);
  assert.doesNotMatch(seller, /planned/);
  assert.doesNotMatch(seller, /\$99\/month/);
  assert.match(seller, /Paying does not buy a better verdict/);
  assert.match(seller, /href="\/integrity#no-paid-results"/);
  assert.doesNotMatch(seller, /href="\/dashboard\/seller"/);
  assert.match(seller, /A re-measure request for that host is taken ahead of other re-measure requests/);
  assert.match(seller, /value="shop\.example"/);
  assert.doesNotMatch(seller, /Reserve a place/);
  assert.match(seller, /\/api\/v1\/billing\/seller-plan/);
  assert.doesNotMatch(seller, PAYMENT_MOUTH);
  // 2026-12-07 オーナー「推奨で」: 有料の口は置かず、売り手頁の優先測り直しへの案内だけを置く。
  // 2026-12-09: 止めている間（PRIORITY_RETEST_PAUSED）は止まっている文。再開後の文は tests/priority-retest.test.ts A4。
  assert.match(seller, /one-off paid priority re-measure is paused/);
  assert.doesNotMatch(seller, /Need a sooner purchase\? The paid priority re-measure on each seller page is paused/);
  assert.match(
    renderToStaticMarkup(
      createElement(SellerPlanArticle, { initialHost: "shop.example", priorityRetestPaused: false }),
    ),
    /href="\/sellers\/shop\.example"/,
  );
  assert.doesNotMatch(read("src/app/sellers/plan/page.tsx"), /interest="seller_plan"/);
  assert.match(read("src/app/sellers/plan/page.tsx"), /interest="seller_retest"/);
  assert.match(seller, /Ask for a free re-measure/);
  assert.match(read("src/components/site/SellerPlanLine.tsx"), /The plan page lists the limits/);
  assert.match(read("src/components/site/SellerPlanLine.tsx"), /seller_page_free_remeasure/);
  const planSrc = read("src/app/sellers/plan/page.tsx");
  assert.match(planSrc, new RegExp(SELLER_PLAN_PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!/)"));
  assert.ok(planSrc.includes(SELLER_PLAN_PROOF_PATH));
  assert.ok(planSrc.includes(SELLER_PLAN_PROOF_CONFIRM_PATH));
  assert.ok(planSrc.includes(SELLER_PLAN_WELL_KNOWN_PATH));

  const risk = renderToStaticMarkup(createElement(RiskDataArticle, {}));
  assert.match(risk, /has not published a price/);
  assert.match(risk, /href="\/api\/v1\/observatory\/export\.csv"/);
  assert.match(risk, /href="\/docs\/receipts"/);
  assert.match(risk, /href="\/api\/v1\/observatory\/anchors"/);
  assert.doesNotMatch(risk, /\$99/);
  assert.doesNotMatch(risk, PAYMENT_MOUTH);
  assert.doesNotMatch(risk, /\bcontact\b/i);
  assert.match(read("src/app/data/risk/page.tsx"), /interest="risk_data"/);

  const pages = [
    "src/app/sellers/plan/page.tsx",
    "src/app/data/risk/page.tsx",
    "src/components/site/ReservationForm.tsx",
    "src/components/site/SellerPlanLine.tsx",
  ];
  for (const file of pages) {
    assert.doesNotMatch(read(file), PAYMENT_MOUTH, file);
  }
});

test("seller pages and pricing link to the seller plan", () => {
  const line = renderToStaticMarkup(createElement(SellerPlanLine, { host: "Shop.Example" }));
  assert.match(line, /Is this your listing\?/);
  assert.match(line, /Ask vet402 to buy from it again, free/);
  assert.match(line, /See the seller plan/);
  assert.doesNotMatch(line, /USDC/);
  const quoted = renderToStaticMarkup(createElement(SellerPlanLine, { host: "Shop.Example", offer: { tier: "299", usd: "299" } }));
  assert.match(quoted, /See the seller plan: 299 USDC for 30 days/);
  assert.match(line, /href="\/sellers\/plan\?host=shop\.example"/);

  // 2026-12-21 funnel loop: the badge jump appears only when the page renders the badge block.
  assert.doesNotMatch(line, /href="#badge"/);
  for (const activeUntil of [null, "2027-01-14 00:30"]) {
    const withBadge = renderToStaticMarkup(createElement(SellerPlanLine, { host: "Shop.Example", activeUntil, badge: true }));
    assert.match(withBadge, /href="#badge"[^>]*>Copy the record badge for your docs</);
  }
  assert.match(read("src/app/sellers/[host]/page.tsx"), /planLine\(detail\.host, true\)/);
  assert.match(read("src/app/sellers/[host]/page.tsx"), /planLine\(data\.other\.host\)/);
  assert.match(read("src/components/site/sellers/SellerHostBadgeSection.tsx"), /id="badge"/);
  assert.match(read("src/app/sellers/[host]/page.tsx"), /<SellerPlanLine host=/);
  assert.match(read("src/app/x402/sellers/[host]/page.tsx"), /<SellerPlanLine host=\{host\}/);

  const priced = renderToStaticMarkup(
    PricingSection({ titleId: "seller-plan-pricing", sellerPlanLine: true }),
  );
  assert.match(priced, /Seller plan for x402 hosts: \$29, \$99, or \$299 for 30 days/);
  assert.match(priced, /It does not renew by itself\./);
  assert.doesNotMatch(priced, /reservations open|planned|\/month per seller/);
  assert.match(priced, /href="\/sellers\/plan"/);
  assert.match(read("src/components/site/PricingSection.tsx"), /target: "pricing"/);
  const plain = renderToStaticMarkup(PricingSection({ titleId: "seller-plan-plain" }));
  assert.doesNotMatch(plain, /Seller plan for x402 hosts/);
  assert.match(read("src/app/pricing/page.tsx"), /sellerPlanLine/);
});

test("sitemap and llms.txt list the new pages", async () => {
  const urls = (await sitemap()).map((entry) => entry.url);
  assert.ok(urls.includes(`${SITE_URL}/sellers/plan`));
  assert.ok(urls.includes(`${SITE_URL}/data/risk`));
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(`${SITE_URL}/sellers/plan`));
  assert.ok(llms.includes(`${SITE_URL}/data/risk`));
});

test("openapi and the docs card list the new interests and host", () => {
  const spec = read("docs/openapi.yaml");
  const interestLine = spec.split("\n").find((line) => line.includes("premium_data, design_partner"));
  assert.ok(interestLine, "waitlist interest enum");
  assert.match(interestLine, /seller_plan/);
  assert.match(interestLine, /risk_data/);
  assert.match(spec, /host: \{ type: string, maxLength: 253 \}/);
  const docs = read("src/lib/docs/api-endpoints-data.tsx");
  assert.match(docs, /seller_plan/);
  assert.match(docs, /risk_data/);
});

test("/watch with seller watches closed says alerts do not exist yet, fills the host from ?url=, and has no payment mouth", () => {
  assert.equal(watchHostFromQuery({ url: "https://api.seller.example/v1/quote?x=1" }), "api.seller.example");
  assert.equal(watchHostFromQuery({ host: "api.seller.example" }), "api.seller.example");
  assert.equal(watchHostFromQuery({ url: "not a url at all" }), "");
  const html = renderToStaticMarkup(createElement(WatchArticle, { initialHost: "api.seller.example" }));
  assert.match(html, /does not send seller alerts yet/);
  assert.match(html, /value="api\.seller\.example"/);
  assert.match(html, /Tell me when alerts exist/);
  assert.doesNotMatch(html, PAYMENT_MOUTH);
  assert.match(read("src/app/watch/page.tsx"), /interest="seller_watch"/);
  assert.match(read("src/app/watch/page.tsx"), /noindex: true/);
});

test("/watch with seller watches open shows the add call for the host and no claim that alerts are missing", async () => {
  const { FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT } = await import("@/lib/billing/seller-watch-limits");
  const html = renderToStaticMarkup(createElement(WatchArticle, { initialHost: "api.seller.example", alertsOpen: true }));
  assert.doesNotMatch(html, /does not send seller alerts yet|Tell me when alerts exist/);
  assert.ok(html.includes(`watches up to ${FREE_PLAN_SELLER_CHANGE_ALERTS_LIMIT} seller hosts`));
  assert.match(html, /href="\/signup"/);
  assert.match(html, /&quot;target&quot;:&quot;api\.seller\.example&quot;/);
  assert.doesNotMatch(html, PAYMENT_MOUTH);
  assert.match(watchAddCurl("api.seller.example"), /"targetType":"seller","target":"api\.seller\.example"/);
  assert.match(watchAddCurl(`x'; rm -rf ~ #`), /"target":"api\.example\.org"/);
  const odd = renderToStaticMarkup(createElement(WatchArticle, { initialHost: "my_seller.example", alertsOpen: true }));
  assert.match(odd, /Add a seller/);
  assert.match(read("src/app/watch/page.tsx"), /DESCRIPTION_ON = "Get an email when a seller you watch changes/);
  assert.match(watchAddCurl(""), /"target":"api\.example\.org"/);
  assert.match(read("src/app/watch/page.tsx"), /alertsOpen=\{paidChangeNotifyEnabled\(\)\}/);
});

// 2026-12-07: utm_source (e.g. elizaos-plugin from the Eliza plugin's /watch link) is packed on the note header.
test("waitlist keeps a clean utm_source on the note, drops a bad one, and leaves sign-ups without it as before", async () => {
  const priorProxy = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "generic";
  const seen: { row: { email?: string; interest?: string; note?: string | null } | null } = { row: null };
  try {
    __setDbForTests({
      insert() {
        return {
          values(row: { email?: string; interest?: string; note?: string | null }) {
            if (row && typeof row === "object" && "email" in row) seen.row = row;
            return {
              onConflictDoNothing: async () => undefined,
              onConflictDoUpdate() {
                return { returning: async () => [] };
              },
            };
          },
        };
      },
    });

    const tagged = await post(
      {
        email: "buyer@example.com",
        interest: "seller_watch",
        host: "api.seller.example",
        note: "hi",
        utm_source: "elizaos-plugin",
      },
      "203.0.113.41",
    );
    assert.equal(tagged.status, 201);
    assert.equal(seen.row?.note, "host=api.seller.example\nutm_source=elizaos-plugin\nhi");
    assert.equal(hostFromWaitlistNote(seen.row?.note ?? null), "api.seller.example");
    assert.equal(utmSourceFromWaitlistNote(seen.row?.note ?? null), "elizaos-plugin");

    const taggedNoHost = await post(
      { email: "risk@example.com", interest: "risk_data", utm_source: "elizaos-plugin" },
      "203.0.113.42",
    );
    assert.equal(taggedNoHost.status, 201);
    assert.equal(seen.row?.note, "utm_source=elizaos-plugin");
    assert.equal(hostFromWaitlistNote(seen.row?.note ?? null), null);
    assert.equal(utmSourceFromWaitlistNote(seen.row?.note ?? null), "elizaos-plugin");

    const bad = [
      "https://evil.example/x?y=1",
      "eliza plugin",
      "a".repeat(65),
      "203.0.113.9",
      "<script>",
      "",
      42,
      null,
      ["elizaos-plugin"],
    ];
    let i = 0;
    for (const value of bad) {
      const res = await post(
        { email: "buyer@example.com", interest: "seller_watch", host: "api.seller.example", utm_source: value },
        `203.0.113.${50 + i++}`,
      );
      assert.equal(res.status, 201, `bad utm_source is dropped, not refused: ${JSON.stringify(value)}`);
      assert.equal(seen.row?.note, "host=api.seller.example", JSON.stringify(value));
      assert.equal(utmSourceFromWaitlistNote(seen.row?.note ?? null), null);
    }

    // Without utm_source a sign-up is stored exactly as before.
    const plain = await post(
      { email: "seller@example.com", interest: "seller_plan", host: "shop.example", note: "please measure" },
      "203.0.113.70",
    );
    assert.equal(plain.status, 201);
    assert.equal(seen.row?.note, "host=shop.example\nplease measure");
    assert.equal(utmSourceFromWaitlistNote(seen.row?.note ?? null), null);

    // Free text cannot pose as the tag.
    const spoof = await post(
      { email: "seller@example.com", interest: "premium_data", note: "utm_source=elizaos-plugin" },
      "203.0.113.71",
    );
    assert.equal(spoof.status, 201);
    assert.equal(utmSourceFromWaitlistNote(seen.row?.note ?? null), null);
    assert.equal(hostFromWaitlistNote(seen.row?.note ?? null), null);
  } finally {
    __setDbForTests(null);
    if (priorProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = priorProxy;
  }
});

test("host and utm_source together stay inside the 500-character note limit", () => {
  const host = `${"h".repeat(60)}.${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example`.slice(0, 253);
  const tag = "t".repeat(64);
  assert.equal(cleanUtmSource(tag), tag);
  assert.equal(cleanUtmSource(`${tag}x`), null);
  for (const note of [null, "", "n".repeat(500), "n".repeat(10)]) {
    const packed = packWaitlistNote(host, note, tag);
    assert.ok(packed);
    assert.ok(packed.length <= 500, `length ${packed.length}`);
    assert.equal(utmSourceFromWaitlistNote(packed), tag);
    assert.ok(packed.startsWith(`host=${host}\nutm_source=${tag}`));
  }
  assert.equal(packWaitlistNote(null, null, tag), `utm_source=${tag}`);
  assert.equal(packWaitlistNote(null, null, "bad tag"), null);
  assert.equal(packWaitlistNote("shop.example", "x", null), packWaitlistNote("shop.example", "x"));
});

test("the reservation form reads utm_source from the page URL and the form bundle does not import the host parser", () => {
  const form = read("src/components/site/ReservationForm.tsx");
  assert.match(form, /window\.location\.search/);
  assert.match(form, /get\("utm_source"\)/);
  assert.match(form, /utm_source: utmSource/);
  assert.match(form, /import type \{ WaitlistInterest \} from "@\/lib\/waitlist\/input"/);
  assert.doesNotMatch(read("src/lib/waitlist/utm.ts"), /^import /m);
});

// 2026-12-08: the tag planned for the L1 User-Agent link (/sellers/plan?utm_source=l1-ua) survives cleaning and packing.
test("utm_source=l1-ua is kept on a seller_retest row", () => {
  assert.equal(cleanUtmSource("l1-ua"), "l1-ua");
  assert.equal(packWaitlistNote("api.seller.example", null, "l1-ua"), "host=api.seller.example\nutm_source=l1-ua");
  assert.equal(utmSourceFromWaitlistNote("host=api.seller.example\nutm_source=l1-ua"), "l1-ua");
});

// 2026-12-08: the "Is this your listing?" link is click-counted and still points at the plan page with the host.
test("SellerPlanLine renders the plan link with the host", () => {
  const html = renderToStaticMarkup(createElement(SellerPlanLine, { host: "api.seller.example" }));
  assert.match(html, /href="\/sellers\/plan\?host=api\.seller\.example"/);
  assert.match(html, /Is this your listing\?/);
  assert.match(readFileSync("src/components/site/SellerPlanLine.tsx", "utf8"), /event="seller_plan_click"/);
});

// 2026-12-08: the methodology User-Agent paragraph (where a seller lands from their own logs) links to the plan page.
test("methodology L1 identity paragraph links sellers to /sellers/plan?utm_source=l1-ua, before and after Integrity 1.3", async () => {
  const { MethodologyL1IdentityParagraph } = await import("@/components/observatory/MethodologyL1IdentityParagraph");
  const { methodologyL1IdentityBodyPlain, SELLER_PLAN_FROM_UA_HREF, SELLER_PLAN_FROM_UA_SENTENCE } = await import(
    "@/lib/observatory/methodology-l1-identity-copy"
  );
  assert.equal(SELLER_PLAN_FROM_UA_HREF, "/sellers/plan?utm_source=l1-ua");
  // a release far ahead: both dates read the legacy body
  const sample = { effectiveAtUtc: "2030-01-15T00:00:00.000Z", version: "2030-01-15.1" };
  for (const at of [new Date("2026-12-01T00:00:00Z"), new Date("2027-01-01T00:00:00Z")]) {
    const html = renderToStaticMarkup(createElement(MethodologyL1IdentityParagraph, { at }));
    assert.match(html, /href="\/sellers\/plan\?utm_source=l1-ua"/);
    assert.match(html, /If vet402 bought from your endpoint, you can ask for a free re-measure at/);
    assert.ok(methodologyL1IdentityBodyPlain(at).includes(SELLER_PLAN_FROM_UA_SENTENCE));
    assert.ok(methodologyL1IdentityBodyPlain(at, sample).includes(SELLER_PLAN_FROM_UA_SENTENCE));
  }
  assert.doesNotMatch(SELLER_PLAN_FROM_UA_SENTENCE, /\bwe\b/i);
  assert.match(
    readFileSync("src/components/observatory/MethodologyL1IdentityParagraph.tsx", "utf8"),
    /href=\{SELLER_PLAN_FROM_UA_HREF\} event="seller_plan_click"/,
  );
  // the plan page answers the sentence: a free re-measure form, and a link to the seller search
  const plan = renderToStaticMarkup(createElement(SellerPlanArticle, { priorityRetestPaused: false }));
  assert.match(plan, /Ask for a free re-measure/);
  assert.match(plan, /href="\/sellers"/);
});

test("the answer says one request per address is kept, and is the same for a first and a second request", async () => {
  const priorProxy = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "generic";
  const kept = new Set<string>();
  try {
    __setDbForTests({
      insert() {
        return {
          values(row: { email?: string; interest?: string }) {
            return {
              onConflictDoNothing: async () => void kept.add(`${row.email}|${row.interest}`),
              onConflictDoUpdate() {
                return { returning: async () => [] };
              },
            };
          },
        };
      },
    });
    const ask = (host: string, ip: string) => post({ email: "again@example.com", interest: "seller_retest", host }, ip);
    const first = await ask("one.example.com", "203.0.113.40");
    const second = await ask("two.example.com", "203.0.113.41");
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const a = await first.json();
    // 同じ文にする: 違う文だと、他人のメールが載っているかを誰でも試せる。
    assert.deepEqual(await second.json(), a);
    assert.match(a.note, /one request of each kind per email address/);
    assert.match(a.note, /A second one from the same address is not added/);
    assert.match(a.note, /support@vet402\.com/);
    assert.doesNotMatch(a.note, /Recorded/);
    const form = read("src/components/site/ReservationForm.tsx");
    assert.doesNotMatch(form, /["`]Recorded/);
    assert.match(form, /WAITLIST_ONE_PER_ADDRESS/);
  } finally {
    __setDbForTests(null);
    if (priorProxy === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = priorProxy;
  }
});
