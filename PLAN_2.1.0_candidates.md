# PLAN 2.1.0 candidates (D-2 registry)

Canonical schemas live in `src/lib/**/types.ts` and `docs/openapi.yaml` (not a separate `public/schemas/` tree).

## P2-1 (payment approval read path)

- MCP: `get_payment_approval`
- REST: (existing approval routes)
- Schema: payment approval types in `src/lib/payment-approval/`

## P2-2 get_price_reference

- MCP: `get_price_reference`
- REST: `GET /api/v1/price-reference`
- Schema: `PriceReferenceV1` in `src/lib/price-reference/types.ts`, OpenAPI `PriceReferenceV1`
- k-anonymity: `listings_n >= 3` and `distinct_settled_30d >= 10` else `insufficient_sample`
- Signed with Ed25519 + RFC8785-JCS (`signature_envelope`)

## P2-3 through P2-6

- Reserved in spec v2.2 §7; not registered in this branch.

## P3-1 through P3-3

- Reserved in spec v2.2 §7; not registered in this branch.