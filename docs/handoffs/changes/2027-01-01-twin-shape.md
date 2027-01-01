# Catalog sibling L2 shadow (2027-01-01.1)

## Problem

Seller remeasure purchases attach to `seller_retest_request` rows with no catalog declaration. Catalog listings on the same URL read sibling purchases for L2. When the purchase matched only the live 402 output example, sibling catalog was null, so required catalog keys were never verified and listings stayed at `l2_not_checked` (WARN).

## Change

At purchase time, when an active catalog listing exists with the same `resource_key`, HTTP method, network, and `pay_to` (excluding remeasure rows) and that catalog marks required output keys, vet402 records a shadow L2 check on the full paid body in `raw_response_meta.l2.catalogSibling` without changing primary `l2_schema`.

At decision time, since rules 2027-01-01.1, sibling L2 reads `l2_conform` when `catalogSibling` shows match against this listing's current catalog declaration hash, or when a stored `bodyHead` is complete JSON that matches now. Shadow mismatch does not count as conform. Purchases without shadow or without a readable head behave as before.

## Rules version

`2027-01-01.1` (`L2_CATALOG_SIBLING_SHADOW_RULES_ROW`).

## Tests

- `tests/twin-shape-l2.test.ts`
- `tests/decision-l2-sibling.test.ts` (case i updated)