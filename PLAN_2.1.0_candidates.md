# PLAN 2.1.0 candidates (D-2 registry)

## P2-2 get_price_reference

- MCP: `get_price_reference`
- REST: `GET /api/v1/price-reference`
- Schema: `price_reference.v1` (`public/schemas/price_reference.v1.json`)
- k-anonymity: `listings_n >= 3` and `distinct_settled_30d >= 10` else `insufficient_sample`
- Signed with Ed25519 + RFC8785-JCS (`signature_envelope`)