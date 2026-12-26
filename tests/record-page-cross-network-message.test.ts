import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRecordPage } from "@/lib/surface-canary/parse";
import { siblingPurchaseListingIdFromCheck } from "@/lib/verdict/record-page-check";

const CELO = "eip155:42220";
const SITE = "https://vet402.com";

test("surface-canary: 別掲載メッセージも L1 表なしと読む", () => {
  const html = `<main><p class="doc-p text-brand-lift">vet402 bought this URL on this network, and the purchase is recorded under another listing of the same URL. <a href="/observatory/e/00000000-0000-4000-8000-000000000001">See that purchase</a>.</p></main>`;
  const p = parseRecordPage(html);
  assert.ok(p);
  assert.equal(p.hasL1Table, false);
  assert.equal(p.rows.length, 0);
});

function siblingCheck(
  other: string,
  own: string,
  purchaseId: string,
  sameResource: { record_url: string }[],
  network: string | null = CELO,
) {
  return siblingPurchaseListingIdFromCheck(
    {
      same_resource_listings: sameResource,
      reasons: [
        {
          evidence: [
            {
              kind: "purchase",
              id: purchaseId,
              url: `${SITE}/api/v1/observatory/endpoints/${other}/purchases`,
            },
          ],
        },
      ],
    },
    own,
    network,
  );
}

test("siblingPurchaseListingIdFromCheck は network 接頭と same_resource_listings の両方を満たす根拠だけ返す", () => {
  const other = "00000000-0000-4000-8000-000000000002";
  const own = "00000000-0000-4000-8000-000000000001";
  const tx = "0x" + "a".repeat(64);
  const purchaseId = `${CELO}:${tx}`;
  const listing = { record_url: `${SITE}/observatory/e/${other}` };
  assert.equal(siblingCheck(other, own, purchaseId, [listing]), other);
});

test("siblingPurchaseListingIdFromCheck: (ア)だけ network 接頭が違うとき null", () => {
  const other = "00000000-0000-4000-8000-000000000002";
  const own = "00000000-0000-4000-8000-000000000001";
  const baseTx = "0x" + "b".repeat(64);
  const listing = { record_url: `${SITE}/observatory/e/${other}` };
  assert.equal(siblingCheck(other, own, `eip155:8453:${baseTx}`, [listing]), null);
});

test("siblingPurchaseListingIdFromCheck: (イ)だけ same_resource_listings に無いとき null", () => {
  const other = "00000000-0000-4000-8000-000000000003";
  const own = "00000000-0000-4000-8000-000000000001";
  const tx = "0x" + "c".repeat(64);
  const purchaseId = `${CELO}:${tx}`;
  const unrelated = { record_url: `${SITE}/observatory/e/00000000-0000-4000-8000-000000000099` };
  assert.equal(siblingCheck(other, own, purchaseId, [unrelated]), null);
});

test("siblingPurchaseListingIdFromCheck: network が null のとき null", () => {
  const other = "00000000-0000-4000-8000-000000000002";
  const own = "00000000-0000-4000-8000-000000000001";
  const tx = "0x" + "d".repeat(64);
  const listing = { record_url: `${SITE}/observatory/e/${other}` };
  assert.equal(siblingCheck(other, own, `${CELO}:${tx}`, [listing], null), null);
});

test("siblingPurchaseListingIdFromCheck: purchase 根拠に id が無いとき null", () => {
  const other = "00000000-0000-4000-8000-000000000002";
  const own = "00000000-0000-4000-8000-000000000001";
  const listing = { record_url: `${SITE}/observatory/e/${other}` };
  const id = siblingPurchaseListingIdFromCheck(
    {
      same_resource_listings: [listing],
      reasons: [
        {
          evidence: [
            {
              kind: "purchase",
              id: null,
              url: `${SITE}/api/v1/observatory/endpoints/${other}/purchases`,
            },
          ],
        },
      ],
    },
    own,
    CELO,
  );
  assert.equal(id, null);
});