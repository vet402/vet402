## 2027-01-01 Delivered purchases on seller remeasure rows count for the catalog listing

### Problem

Seller remeasure purchases attach to `seller_retest_request` rows with no catalog declaration. Catalog listings on the same URL read sibling purchases for L2. When the purchase matched only the live 402 output example, the sibling catalog was empty, so required catalog keys stayed unchecked and the listing stayed at `l2_not_checked` (WARN).

### Change

At purchase time, when the paid row names no required output keys, vet402 looks up one other active catalog row with the same resource, HTTP method, network, and `payTo`. Seller remeasure rows are excluded. When that catalog names required output keys, vet402 compares the full paid body with it and stores `declarationHash`, `status`, and missing key names at `raw_response_meta.l2.catalogSibling`. The primary `l2_schema` field stays as it was. `status` is `match`, `mismatch`, or `not_checked`. If the lookup or the comparison fails or exceeds a short read budget, the purchase row is still saved and `status` is `not_checked` with reason `catalog_read_failed`.

At decision time, since rules 2027-01-01.1, a sibling purchase supports `l2_conform` only when the comparison found every required key and `declarationHash` equals this listing's current catalog declaration hash. A missing key or a comparison that could not run does not support `l2_conform`. When no comparison was stored, or the listing changed its declaration since the comparison, a stored `bodyHead` is read only when it is complete JSON shorter than the stored head cap. A head at the cap stays unchecked. A listing that already has its own delivery does not use a sibling purchase for this reading.

### Rules version

`2027-01-01.1` (`L2_CATALOG_SIBLING_SHADOW_RULES_ROW`). Effective at `2027-01-01T03:00:00.000Z`.

### Tests

- `tests/twin-shape-l2.test.ts`
- `tests/decision-l2-sibling.test.ts` (case i updated)
- `tests/catalog-sibling-shadow.pg.test.ts`
- `tests/twin-shape-retest-bodyhead.pg.test.ts`