// /docs/get-found・diagnose の not_checked と測り直しの道・文字で読む Accept の試験（2026-12-30）。
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import * as text from "@/lib/docs/get-found-text";
import { publicEnglishFaults } from "@/lib/diagnose/copy";
import { retestFor } from "@/lib/diagnose/fix-steps";
import { renderSellersDocMarkdown } from "@/lib/front-door/sellers-doc-page";
import { UNPROVEN_PURCHASE_CAP_USD_DEFAULT } from "@/lib/observatory/budget";
import { LISTING_SOURCES, SELLER_WELL_KNOWN_HOSTS } from "@/lib/observatory/listing-sources";
import type { MeasurementAge } from "@/lib/observatory/measurement-age";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/x402-payer";
import { usdOfUnits } from "@/lib/sellers/seller-plan-covers-units";
import { proxy } from "@/proxy";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";
const crons = JSON.parse(readFileSync("vercel.json", "utf8")).crons as { path: string; schedule: string }[];
const at = (path: string) =>
  crons.filter((c) => c.path === `/api/cron/${path}`).map((c) => { const [m, h] = c.schedule.split(" "); return `${h!.padStart(2, "0")}:${m!.padStart(2, "0")}`; });
const when = (step: string) => text.GET_FOUND_TIMES.rows.find((r) => r[0] === step)![1]!;

test("the times on the page are those of vercel.json", () => {
  for (const t of [...at("l0-probe"), ...at("l0-coverage")]) assert.ok(when("Free check of the 402").includes(t), t);
  assert.equal(when("Free check of the 402").match(/\d\d:\d\d/g)!.length, at("l0-probe").length + at("l0-coverage").length);
  assert.ok(when("Paid purchase").startsWith(at("l1-purchase")[0]!));
  assert.equal(when("Payment read again on its chain"), at("verify-settlements")[0]);
  const bazaar = at("catalog-sync").sort();
  assert.equal(bazaar.length, 12);
  assert.ok(when("vet402 reads the CDP Bazaar").includes(`from ${bazaar[0]}`));
  assert.ok(when("vet402 reads the other catalogs").includes(at("catalog-sync-aux")[0]!));
  for (const s of LISTING_SOURCES.slice(1)) assert.deepEqual(s.sync_times_utc, at("catalog-sync-aux"), s.source);
});

test("the limits and the fields are those of the code, and the table names each catalog once", () => {
  assert.ok(text.GET_FOUND_QUEUE_TEXT.includes("under measurementAge"));
  assert.equal(text.GET_FOUND_FIRST_LIMIT, `$${UNPROVEN_PURCHASE_CAP_USD_DEFAULT.toFixed(2)}`);
  assert.equal(text.GET_FOUND_CALL_LIMIT, usdOfUnits(MAX_PER_PURCHASE_UNITS));
  assert.deepEqual(text.GET_FOUND_CATALOG_ROWS.flatMap((r) => r.sources).sort(), LISTING_SOURCES.map((s) => s.source).sort());
  const age: MeasurementAge = {
    retrievedAt: "",
    l0: { activeEndpoints: 0, within24h: 0, within7d: 0, within30d: 0, older: 0, never: 0, p50Hours: null, p90Hours: null },
    l1: { resourceKeysWithPurchase: 0, purchasedWithin30d: 0, p50Days: null, p90Days: null },
  };
  for (const [field] of text.GET_FOUND_QUEUE_FIELDS.rows) {
    const [layer, key] = field!.split(".") as ["l0" | "l1", string];
    assert.ok(Object.hasOwn(age[layer], key), field);
  }
});

test("/docs/get-found.md: plain words, no promise, no seller's name, curl follows redirects", async () => {
  const md = await renderDocsMarkdown("get-found");
  const prose = md.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
  assert.deepEqual(publicEnglishFaults(prose), []);
  assert.doesNotMatch(prose, /, not |guarantee|\bsafe\b|audited|priority|faster|sooner/i);
  for (const host of [...SELLER_WELL_KNOWN_HOSTS, "specfleet"]) assert.ok(!md.includes(host), host);
  for (const line of md.split("\n").filter((l) => l.startsWith("curl"))) assert.match(line, /^curl -sLG? /);
  for (const must of ["promises no date", "does not look at the declared input and output", "/sellers/plan#free-remeasure", "in no catalog"]) assert.ok(md.includes(must), must);
  assert.ok(md.includes(text.GET_FOUND_SERVER_CODE.trim()));
  // HTTPS の前段の後ろで http の住所を名乗ると diagnose が BLOCK を返す。
  assert.ok(text.GET_FOUND_SERVER_CODE.includes('app.set("trust proxy", 1)'));
  for (const must of ["cannot be taken back", "$0.001", "secret settings", "Base Sepolia"]) assert.ok(md.includes(must), must);
  assert.ok(text.GET_FOUND_ASK_TEXT.includes(`up to ${text.GET_FOUND_FIRST_LIMIT} for the call`));
});

test("diagnose sends a seller to the one re-measure form", () => {
  const r = retestFor("https://api.example.com:8443/v1/a?b=c", "POST");
  assert.ok(r.how.includes("full URL and method in the note"));
  assert.equal(r.request_url, "https://vet402.com/sellers/plan?host=api.example.com#free-remeasure");
  assert.equal(retestFor("nope", "GET").request_url, "https://vet402.com/sellers/plan#free-remeasure");
  assert.deepEqual(publicEnglishFaults(r.how), []);
});

test("the page and /docs/sellers.md name the Accept that gets text for a tool with any name", async () => {
  const to = async (accept: string) => {
    const res = await proxy(new NextRequest("https://vet402.com/sellers/api.exa.ai", { headers: { "user-agent": "SomeTool/1.0", accept, "x-forwarded-for": "203.0.113.9" } }));
    const url = res.headers.get("x-middleware-rewrite");
    return url ? new URL(url).pathname : null;
  };
  assert.equal(await to("text/markdown"), "/md/sellers/api.exa.ai");
  assert.equal(await to("*/*"), null);
  for (const t of [text.GET_FOUND_RECORD_TEXT, renderSellersDocMarkdown()]) assert.ok(t.includes("Accept: text/markdown"));
  assert.ok(renderSellersDocMarkdown().includes("/docs/get-found.md"));
});
