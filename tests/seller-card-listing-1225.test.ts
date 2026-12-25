import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { primaryListingUrl } from "@/lib/verdict/card-data";

type Listing = Parameters<typeof primaryListingUrl>[0]["listings"][number];
const listing = (path: string, at: string | null, signal: { at: string; bucket: "delivered" | "seller" } | null): Listing =>
  ({
    resourceUrl: `https://seller.example${path}`,
    latest: at ? { facts: { attemptedAt: at } } : null,
    lastSellerSignal: signal,
  }) as unknown as Listing;
const pick = (...listings: Listing[]) => primaryListingUrl({ listings });

const D = "2026-12-12T00:00:00Z";
const L = "2026-12-21T00:00:00Z";

test("a newer inconclusive attempt does not take the card from a listing that delivered", () => {
  const delivered = listing("/qr", D, { at: D, bucket: "delivered" });
  const inconclusive = listing("/metered", L, null);
  assert.equal(pick(inconclusive, delivered), "https://seller.example/qr");
  assert.equal(pick(delivered, inconclusive), "https://seller.example/qr");
});

test("a newer failure on the seller's side takes the card", () => {
  const delivered = listing("/qr", D, { at: D, bucket: "delivered" });
  const failed = listing("/broken", L, { at: L, bucket: "seller" });
  assert.equal(pick(delivered, failed), "https://seller.example/broken");
  assert.equal(pick(failed, delivered), "https://seller.example/broken");
});

test("a listing is placed by its newest telling test, not by a later inconclusive one", () => {
  const older = listing("/a", L, { at: D, bucket: "delivered" });
  const newer = listing("/b", "2026-12-15T00:00:00Z", { at: "2026-12-15T00:00:00Z", bucket: "seller" });
  assert.equal(pick(older, newer), "https://seller.example/b");
});

test("with no telling test the newest attempt is used, and http or empty lists give nothing", () => {
  assert.equal(pick(listing("/a", D, null), listing("/b", L, null)), "https://seller.example/b");
  assert.equal(pick(listing("/never", null, null)), "https://seller.example/never");
  assert.equal(pick(), null);
  assert.equal(primaryListingUrl({ listings: [{ ...listing("/a", D, null), resourceUrl: "http://seller.example/a" }] }), null);
});

test("the seller card names the listing beside the verdict, once", () => {
  const view = readFileSync("src/components/site/verdict/VerdictCardView.tsx", "utf8");
  const beside = view.indexOf("{showListing ? listingName(data.checkedUrl) : host}");
  assert.ok(beside > view.indexOf("<span>{rec}</span>") && beside < view.indexOf("verdict-purchase-evidence"));
  assert.equal(view.split("listingName(data.checkedUrl)").length, 2);
  assert.match(view, /return `\$\{u\.host\}\$\{u\.pathname\}\$\{u\.search\}`;/);
  assert.match(readFileSync("src/components/site/verdict/SellerVerdictCard.tsx", "utf8"), /<VerdictCardView data=\{state\.data\} host=\{host\} showListing \/>/);
});
