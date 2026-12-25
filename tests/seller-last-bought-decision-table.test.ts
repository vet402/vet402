// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/seller-last-bought-decision-table.test.ts
// 設計 lp-seller 条件1: 決済済みの最大 {at, chain}。同時刻は Base。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSellerDetail,
  sellerLastBoughtHeadline,
  type OtherChainListing,
  type SellerDetail,
} from "@/lib/sellers/board";
import { sellerDescription, sellerHeading, sellerPageTitle } from "@/components/site/sellers/SellersViews";
import { sellerDataModifiedAt, sellerPurchaseRecordDatasetJsonLd } from "@/lib/sellers/seller-json-ld";
import type { SellerRowFacts } from "@/lib/sellers/fix-modes";
import { paymentChainLabel } from "@/lib/observatory/chains";

const FETCHED = "2026-12-25T00:00:00.000Z";
const T_OLD = "2026-01-01T00:00:00Z";
const T_MID = "2026-06-01T00:00:00Z";
const T_NEW = "2026-12-01T00:00:00Z";
const T_TIE = "2026-05-01T00:00:00Z";
const CACHE_AT = "2026-08-01T00:00:00Z";
const EP = {
  endpointId: "e1",
  resourceKey: "h.example/a",
  resourceUrl: "https://h.example/a",
  method: "GET" as const,
  priceAmount: "1000",
};

function row(p: Partial<SellerRowFacts>): SellerRowFacts {
  return {
    endpointId: "e1",
    status: "settled",
    httpStatusPaid: 200,
    txHash: null,
    attemptedAt: T_MID,
    network: "eip155:8453",
    method: "GET",
    meta: null,
    schema: null,
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    ...p,
  };
}

function atOf(level: "none" | "old" | "new"): string | null {
  if (level === "none") return null;
  return level === "old" ? T_OLD : T_NEW;
}

function extraListing(level: "none" | "old" | "new" | "failed", id: string): OtherChainListing | null {
  if (level === "none") return null;
  const at = level === "old" ? T_OLD : level === "new" ? T_NEW : T_NEW;
  const status = level === "failed" ? "settle_failed" : "settled";
  return {
    endpointId: id,
    resourceKey: `h.example/${id}`,
    chain: "Arbitrum One",
    latest: { facts: { status, attemptedAt: at } },
  } as OtherChainListing;
}

type Dims = {
  cache: "none" | "has";
  base: "none" | "old" | "new";
  sameOc: "none" | "old" | "new";
  extraOnly: "none" | "old" | "new" | "failed";
  readable: boolean;
};

function buildCase(d: Dims): Pick<SellerDetail, "listings" | "cacheView"> {
  const baseAt = atOf(d.base);
  const ocAt = atOf(d.sameOc);
  const rows: SellerRowFacts[] = [];
  if (d.readable && baseAt) rows.push(row({ attemptedAt: baseAt }));
  const otherAttempts =
    d.readable && ocAt
      ? [{ endpointId: "e1", network: "eip155:42161", status: "settled", attemptedAt: ocAt, httpStatusPaid: 200 }]
      : [];
  const detail = buildSellerDetail("h.example", [EP], rows, FETCHED, undefined, otherAttempts);
  const extra = extraListing(d.extraOnly, "ex1");
  const cacheView =
    d.cache === "has"
      ? {
          listingsTotal: detail.listings.length,
          headline: { at: null, chain: null },
          otherChainSummary: null,
          deliveryCalendar: null,
          lastBoughtAt: CACHE_AT,
          lastBoughtChain: "Base",
        }
      : undefined;
  return { ...detail, listings: d.readable ? detail.listings : [], cacheView };
}

function reference(
  detail: Pick<SellerDetail, "listings" | "cacheView">,
  extra: OtherChainListing[],
): { at: string | null; chain: string | null } {
  const rows: { at: string; chain: string }[] = [];
  const add = (status: string, at: string, chain: string) => {
    if (status === "settled") rows.push({ at, chain });
  };
  for (const l of detail.listings) {
    if (l.latest) add(l.latest.facts.status, l.latest.facts.attemptedAt, "Base");
    for (const e of l.earlier) add(e.facts.status, e.facts.attemptedAt, "Base");
    if (l.otherChain) add(l.otherChain.status, l.otherChain.attemptedAt, paymentChainLabel(l.otherChain.network));
  }
  const cat = detail.cacheView?.lastBoughtAt;
  const cch = detail.cacheView?.lastBoughtChain;
  if (cat && cch) rows.push({ at: cat, chain: cch });
  for (const l of extra) add(l.latest.facts.status, l.latest.facts.attemptedAt, l.chain);
  // 本番の関数を借りず、その場で並べ替えて1件目を取る。同時刻は Base を先に。
  const sorted = [...rows].sort(
    (x, y) => Date.parse(y.at) - Date.parse(x.at) || Number(y.chain === "Base") - Number(x.chain === "Base"),
  );
  return sorted[0] ?? { at: null, chain: null };
}

const caches = ["none", "has"] as const;
const triples = ["none", "old", "new"] as const;
const extras = ["none", "old", "new", "failed"] as const;

test("last bought: full combination table matches naive newest settled", () => {
  let n = 0;
  for (const cache of caches) {
    for (const base of triples) {
      for (const sameOc of triples) {
        for (const extraOnly of extras) {
          for (const readable of [true, false] as const) {
            const dims: Dims = { cache, base, sameOc, extraOnly, readable };
            const detail = buildCase(dims);
            const extra = extraListing(extraOnly, "ex1");
            const extraList = extra ? [extra] : [];
            const want = reference(detail, extraList);
            const got = sellerLastBoughtHeadline(detail, extraList);
            assert.deepEqual(got, want, JSON.stringify(dims));
            n += 1;
          }
        }
      }
    }
  }
  assert.equal(n, 144);
});

test("last bought: equal timestamps prefer Base over another chain", () => {
  const tied = buildSellerDetail(
    "h.example",
    [EP],
    [row({ attemptedAt: T_TIE })],
    FETCHED,
    undefined,
    [{ endpointId: "e1", network: "eip155:42161", status: "settled", attemptedAt: T_TIE, httpStatusPaid: 200 }],
  );
  assert.deepEqual(sellerLastBoughtHeadline(tied), { at: T_TIE, chain: "Base" });
});

test("last bought: cache without chain is ignored (legacy v7 shape)", () => {
  const detail: Pick<SellerDetail, "listings" | "cacheView"> = {
    listings: [],
    cacheView: {
      listingsTotal: 0,
      headline: { at: null, chain: null },
      otherChainSummary: null,
      deliveryCalendar: null,
      lastBoughtAt: T_NEW,
      lastBoughtChain: undefined,
    },
  };
  const extra = extraListing("old", "ex1");
  assert.deepEqual(sellerLastBoughtHeadline(detail, extra ? [extra] : []), { at: T_OLD, chain: "Arbitrum One" });
});

test("last bought: literal answers for the cells that used to go wrong", () => {
  const base: Dims = { cache: "none", base: "old", sameOc: "none", extraOnly: "new", readable: true };
  const run = (d: Dims) => {
    const extra = extraListing(d.extraOnly, "ex1");
    return sellerLastBoughtHeadline(buildCase(d), extra ? [extra] : []);
  };
  assert.deepEqual(run(base), { at: T_NEW, chain: "Arbitrum One" });
  assert.deepEqual(run({ ...base, extraOnly: "failed" }), { at: T_OLD, chain: "Base" });
  assert.deepEqual(run({ ...base, cache: "has", extraOnly: "old" }), { at: CACHE_AT, chain: "Base" });
  assert.deepEqual(run({ ...base, base: "none", extraOnly: "failed" }), { at: null, chain: null });
});

test("last bought: title, h1, description and the Dataset name come from the same settled purchase", () => {
  const detail = buildSellerDetail(
    "h.example",
    [EP],
    [row({ status: "settle_failed", attemptedAt: T_NEW }), row({ attemptedAt: T_OLD })],
    FETCHED,
  );
  const extra = extraListing("old", "ex1")!;
  extra.latest.facts.attemptedAt = T_MID;
  const bought = sellerLastBoughtHeadline(detail, [extra]);
  assert.deepEqual(bought, { at: T_MID, chain: "Arbitrum One" });
  assert.match(sellerPageTitle("h.example", bought.at), /last bought 2026-06-01/);
  const h1 = sellerHeading("h.example", bought.at, bought.chain);
  assert.equal(h1, "h.example: x402 purchase results, last bought 2026-06-01 on Arbitrum One");
  assert.match(sellerDescription("h.example", bought.chain), /latest settled purchase is on Arbitrum One/);
  const doc = sellerPurchaseRecordDatasetJsonLd(detail, bought) as Record<string, unknown>;
  assert.equal(doc.name, h1);
  // 更新日は、頁に出る試行と購入のうち新しい方。ここでは失敗した試行の方が新しい。
  assert.equal(String(doc.dateModified).slice(0, 10), "2026-12-01");
});

test("dateModified is never older than the last bought date in the name", () => {
  assert.equal(sellerDataModifiedAt(T_OLD, T_NEW), T_NEW);
  assert.equal(sellerDataModifiedAt(T_NEW, T_OLD), T_NEW);
  assert.equal(sellerDataModifiedAt(null, T_OLD), T_OLD);
  assert.equal(sellerDataModifiedAt(T_OLD, null), T_OLD);
  assert.equal(sellerDataModifiedAt(null, null), null);
  const detail = buildSellerDetail("h.example", [EP], [row({ attemptedAt: T_OLD })], FETCHED);
  const doc = sellerPurchaseRecordDatasetJsonLd(detail, { at: T_NEW, chain: "Solana" }) as Record<string, unknown>;
  assert.equal(String(doc.dateModified).slice(0, 10), "2026-12-01");
});
