// 2026-12-08 UI audit P1-8: the record page shows the verdict (same card as the home result) right under the h1,
// before the catalog declaration table, and the declared price reads in USDC only for a known 6-decimal USDC asset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { declaredUsdcAmount } from "@/lib/verdict/card-data";

const PAGE = readFileSync("src/app/observatory/e/[id]/page.tsx", "utf8");

test("record page: verdict card sits between the h1 and the catalog declaration", () => {
  const h1 = PAGE.indexOf('<h1 className="page-title');
  const card = PAGE.indexOf("<SellerVerdictCard");
  const catalog = PAGE.indexOf("<span>Catalog declaration</span>");
  assert.ok(h1 > 0 && card > 0 && catalog > 0, "markers present");
  assert.ok(h1 < card && card < catalog, `order h1(${h1}) < card(${card}) < catalog(${catalog})`);
  // The card reads the same keyless check as the home paste box, for this listing's URL.
  // 2026-12-08 audit N-4: the server-read check is passed in, so the verdict is in the HTML.
  assert.match(PAGE, /<SellerVerdictCard key=\{endpoint\.resourceUrl\} host=\{endpointHost\} listingUrl=\{endpoint\.resourceUrl\} initial=\{initialCheck\} \/>/);
  assert.match(PAGE, /const initialCheck = await readRecordPageCheck\(endpoint\.resourceUrl\);/);
  // Nothing but the optional wrapper between the h1 and the card.
  const between = PAGE.slice(PAGE.indexOf("</h1>", h1), card);
  assert.doesNotMatch(between, /<p |<table|sec-head/);
});

test("declaredUsdcAmount converts only known USDC (6 decimals)", () => {
  const baseUsdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  assert.equal(declaredUsdcAmount("50000", "eip155:8453", baseUsdc), "0.05");
  assert.equal(declaredUsdcAmount("50000", "base", baseUsdc), "0.05");
  assert.equal(declaredUsdcAmount("1000000", "eip155:8453", baseUsdc), "1");
  assert.equal(
    declaredUsdcAmount("10000", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
    "0.01",
  );
  // Unknown asset, missing pieces, or a non-integer amount stay in base units (null here).
  assert.equal(declaredUsdcAmount("50000", "eip155:8453", "0x0000000000000000000000000000000000000001"), null);
  assert.equal(declaredUsdcAmount("50000", null, baseUsdc), null);
  assert.equal(declaredUsdcAmount("50000", "eip155:8453", null), null);
  assert.equal(declaredUsdcAmount("5e4", "eip155:8453", baseUsdc), null);
  assert.equal(declaredUsdcAmount(null, "eip155:8453", baseUsdc), null);
});

test("record page: USDC row keeps the base units next to the converted price", () => {
  assert.match(PAGE, /\{declaredUsdc\} USDC <span className="text-brand-lift">\(\{endpoint\.priceAmount\} base units\)<\/span>/);
  assert.match(PAGE, /<td>Declared price \(base units\)<\/td>/);
});
