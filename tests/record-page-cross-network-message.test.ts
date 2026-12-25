import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRecordPage } from "@/lib/surface-canary/parse";
import { siblingPurchaseListingIdFromCheck } from "@/lib/verdict/record-page-check";

test("surface-canary: 別掲載メッセージも L1 表なしと読む", () => {
  const html = `<main><p class="doc-p text-brand-lift">vet402 bought this URL on this network, and the purchase is recorded under another listing of the same URL. <a href="/observatory/e/00000000-0000-4000-8000-000000000001">See that purchase</a>.</p></main>`;
  const p = parseRecordPage(html);
  assert.ok(p);
  assert.equal(p.hasL1Table, false);
  assert.equal(p.rows.length, 0);
});

test("siblingPurchaseListingIdFromCheck は purchase 根拠の別 id を返す", () => {
  const other = "00000000-0000-4000-8000-000000000002";
  const own = "00000000-0000-4000-8000-000000000001";
  const id = siblingPurchaseListingIdFromCheck(
    {
      reasons: [
        {
          evidence: [
            {
              kind: "purchase",
              url: `https://vet402.com/api/v1/observatory/endpoints/${other}/purchases`,
            },
          ],
        },
      ],
    },
    own,
  );
  assert.equal(id, other);
});