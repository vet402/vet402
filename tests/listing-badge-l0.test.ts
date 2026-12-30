// ============================================================
// Listing badge L0 state (2026-12-16): catalog + no paid attempts + L0 probe.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { endpointHasL0Probe, endpointL0OfferBadge } from "@/lib/badge/l0-offer-badge";
import { endpointReceiptBadge, receiptBadgeEmbedStaleClause } from "@/lib/badge/receipt-badge";
import { listingBadgeLocation } from "@/lib/badge/listing-badge";
import { recordHostCrosslinkSentence } from "@/lib/sellers/record-host-crosslink";
import { publicProbeWord } from "@/lib/observatory/l0-verdict";

const ID = "3f2b8c1a-9d4e-4b7a-8c2d-1e5f6a7b8c9d";

test("L0 offer badge: pass, fail, unverified use offer checked and L0 words", () => {
  for (const word of ["pass", "fail", "unverified"] as const) {
    const b = endpointL0OfferBadge({ publishedWord: word, subject: "api.example.com", measuredOn: "2026-12-01" });
    assert.match(b.label, /^offer checked · no paid test shown · L0 /);
    assert.equal(b.label, `offer checked · no paid test shown · L0 ${word}`);
    assert.doesNotMatch(b.label, /settled|delivered/);
    assert.match(b.aria, /shows no paid attempts now/);
    assert.match(b.aria, new RegExp(`published L0 word is ${word}`));
    assert.doesNotMatch(b.aria, /latest free L0 probe/i);
  }
});

test("paid receipt badge unchanged when attempts exist", () => {
  const b = endpointReceiptBadge({ attemptCount: 2, settledCount: 1, deliveredCount: 1 });
  assert.match(b.label, /1\/2 settled/);
  assert.doesNotMatch(b.label, /offer checked/);
});

test("not yet measured when no probes and no paid attempts", () => {
  assert.equal(endpointHasL0Probe([]), false);
  const b = endpointReceiptBadge({ attemptCount: 0, settledCount: 0 });
  assert.equal(b.label, "not yet measured");
});

test("L0 measurement requires at least one stored probe verdict", () => {
  assert.equal(endpointHasL0Probe(["pass"]), true);
  assert.equal(publicProbeWord("active", ["fail", "fail"]), "fail");
});

test("listing with a resolved id still redirects to this listing endpoint badge only", () => {
  assert.equal(listingBadgeLocation("badge", ID, { url: "https://api.example.com/x" }), `/api/badge/endpoint/${ID}.svg`);
  assert.equal(listingBadgeLocation("badge", null, { url: "https://api.example.com/x" }), null);
});

test("endpoint badge route uses L0 summary when paid attempts are zero", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/badge/endpoint/[id]/route.ts"), "utf8");
  assert.match(src, /getEndpointL0BadgeSummary/);
  assert.match(src, /endpointL0OfferBadge/);
  assert.doesNotMatch(src, /getCheckSellerCached/);
});

test("record host crosslink names host totals, not this listing", () => {
  assert.equal(
    recordHostCrosslinkSentence({ attempts: 4, settled: 2, delivered: 1, last_attempt_at: null }),
    "Whole host, this listing included: 4 paid tests, 2 settled. The paid tests of this one listing are in the tables below.",
  );
  const zero = { attempts: 0, settled: 0, delivered: 0, last_attempt_at: null };
  assert.equal(recordHostCrosslinkSentence(zero), "");
  assert.equal(recordHostCrosslinkSentence(null), "");
  assert.equal(recordHostCrosslinkSentence(undefined), "");
  assert.doesNotMatch(recordHostCrosslinkSentence(zero), /paid|other listing|tried/i);
});

test("record embed stale clause only claims host and date when the badge carries them", () => {
  const uuid = "3f2b8c1a-9d4e-4b7a-8c2d-1e5f6a7b8c9d";
  assert.match(
    receiptBadgeEmbedStaleClause({ subject: "api.example.com", measuredOn: "2026-12-01", endpointId: uuid }),
  /host it is about and the date it was last measured/);
  assert.match(
    receiptBadgeEmbedStaleClause({ subject: "api.example.com", measuredOn: null, endpointId: uuid }),
    /host it is about/,
  );
  assert.doesNotMatch(
    receiptBadgeEmbedStaleClause({ subject: "api.example.com", measuredOn: null, endpointId: uuid }),
    /date it was last measured/,
  );
  assert.match(
    receiptBadgeEmbedStaleClause({ subject: uuid.slice(0, 8), measuredOn: null, endpointId: uuid }),
  /^$/,
  );
});

test("api listing badge note uses a period before the Base default, not a semicolon", () => {
  const docs = readFileSync(join(process.cwd(), "src/lib/docs/api-endpoints-data.tsx"), "utf8");
  assert.match(docs, /CAIP-2 id\. The Base listing comes first when omitted/);
  assert.doesNotMatch(docs, /CAIP-2 id; the Base listing first when omitted/);
});

test("record page shows host crosslink copy", () => {
  const src = readFileSync(join(process.cwd(), "src/app/observatory/e/[id]/page.tsx"), "utf8");
  assert.match(src, /recordHostCrosslinkSentence/);
  assert.match(src, /Host purchase record for/);
  assert.match(src, /receiptBadgeEmbedStaleClause/);
  assert.doesNotMatch(src, /carries the host it is about and the date it was last measured/);
});