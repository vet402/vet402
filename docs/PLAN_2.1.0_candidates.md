# PLAN 2.1.0 candidates (frozen types.ts 2.0.0 non-breaking)

D-2: Phase 2 and Phase 3 contract additions stay in this file until beta evidence justifies a `2.1.0` freeze. Phase 1 does not change `types.ts` or `openapi.vet402-bridge.yaml`.

## P2-1: declaration.v2 (`declaration_acceptance.v2`)

- JSON Schema: `https://vet402.com/schemas/declaration_acceptance.v2.json` (repo: `public/schemas/declaration_acceptance.v2.json`).
- Registration bounds: `1 <= minBytes <= maxBytes <= 1048576`. Violations return HTTP `400` with `E_INVALID_DECLARATION`.
- `freshnessField` and `maxAgeSeconds` must be set together or both omitted.
- Deterministic rules (no LLM, FR-J-02):
  - `rule_violation:schema`: kind 2 `body_reveal` or zkTLS disclosed body fails the registered JSON Schema (after SHA-256 match on the schema document).
  - `rule_violation:size`: `responseBytes < minBytes || responseBytes > maxBytes`.
  - `rule_violation:freshness`: disclosed `freshnessField` (RFC 3339 or Unix seconds) older than `observedAt - maxAgeSeconds`; future values beyond `observedAt + maxAgeSeconds` violate unless within 60 seconds of `observedAt` (DeliveryStatement.observedAt, Unix seconds UTC).
  - `rule_violation:latency`: only when zkTLS proof is present; compare proof `latencyMs` to `maxLatencyMs`.
- M92 invariant: `NoAcceptanceFailWithoutProof` (acceptance-rule fail requires body_reveal proof, or zkTLS proof for latency-only fails).
- vet402 bridge (behind `PROTECT_DECLARATION_V2_ENABLED`, default `false`): `POST /api/v1/protect-bridge/declarations`, `POST /api/v1/protect-bridge/declaration-evaluate`. Protect service calls evaluate before posting outcomes; `rule_violation:*` reason codes aggregate into `fail_breakdown.declaration_mismatch` on ingest.

## P2-2: get_price_reference

- JSON Schema: `https://vet402.com/schemas/price_reference.v1.json` (repo: `public/schemas/price_reference.v1.json`).
- MCP `get_price_reference` and `GET /api/v1/price-reference` with `use_bucket` (16 capability tags), k-anonymity guard (`listings_n >= 3 && distinct_settled_30d >= 10`), Ed25519+JCS signed `price_reference.v1`. USDC rows feed `price_usd` and delivery-adjusted USD fields. EURC ledger rows are excluded from USD price fields (no FX).
- `GET /api/v1/price-reference/bulk` reads the same signed `price_reference.v1` rows in bulk.
- `PRICE_REFERENCE_ENABLED` gates the MCP tool and both HTTP routes (default `false`).
- `PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS` is the extra USD-readable listing floor used with the k-anonymity guard.

## P2-3: seller_attestation.v1

- Public `GET /api/v1/seller-attestation?origin=`; MCP `check_my_x402_endpoint` extension field `seller_attestation`.
- Ed25519 + RFC8785-JCS `signature_envelope`; TTL at most 7 days (`expires_at`); signed revocation list `GET /.well-known/vet402-revoked-attestations.json` (`Cache-Control: max-age=300`).
- Neutrality `neutrality_policy_version: v1-frequency-only` (paid plans may affect re-test cadence only; judgment modules verified in CI).
- Shipped on vet402.com without changing frozen bridge `types.ts` 2.0.0.

## P3-1: mandate.v1 and verify_mandate

- MCP `verify_mandate` (behind `MANDATE_VERIFY_ENABLED`, default `false`), ERC-7710/7715 draft alignment, `zk_range_proof` is rejected with `mandate_zk_proof_invalid` until a verification key exists, fail-closed revocation check (HTTPS list TTL ≤ 60s; on-chain adapter unavailable → `revocation_check_unavailable`).

## P3-2: AgreedTerms

- EIP-712 dual signatures on domain `Vet402AgreedTerms` / `1` (`sellerAgreementKey` separable from seller delivery keys).
- JSON Schema: `https://vet402.com/schemas/agreed_terms.v1.json`, `verify_agreed_terms_io.v1.json`.
- `quoteRef` + `deadline`: fail-closed `E_QUOTE_EXPIRED` when `now > deadline`; M30 bounds `capture_amount <= price <= paymentInfo.maxAmount`. Bound violations return `protect_error_code` `E_CAPTURE_BOUNDS` (not in spec v2.2, added to the public list). Schema errors stay `E_BAD_REQUEST`.
- vet402 bridge (behind `PROTECT_AGREED_TERMS_ENABLED`, default `false`): MCP `verify_agreed_terms`, `POST /api/v1/verify-agreed-terms`, `POST /api/v1/protect-bridge/agreed-terms-evaluate`.

## P3-3: parentOrderRef

- `parentCommitment = keccak256(abi.encode(parentPaymentInfoHash, parentChainHash, salt))`, `SubcontractBind` EIP-712, no raw parent hash on-chain.
- Intermediary B signs EIP-712 `SubcontractBind { childPaymentInfoHash, parentCommitment, role: "subcontract", issuedAt }` under domain `Vet402SubcontractBind` / `version: "1"`.
- JSON Schema: `https://vet402.com/schemas/parent_order_ref.v1.json`, `https://vet402.com/schemas/verify_parent_order_ref_io.v1.json` (repo: `public/schemas/`).
- vet402 bridge (behind `PARENT_ORDER_REF_ENABLED`, default `false`): MCP `verify_parent_order_ref`, `POST /api/v1/parent-order-ref/verify`. Responses expose `parent_commitment` only; raw parent `paymentInfoHash` never appears in API/MCP output.
- Fail-closed reason codes: `subcontract_signature_invalid`, `subcontract_child_hash_mismatch`, `parent_commitment_mismatch`, `subcontract_bind_expired`, `parent_reveal_commitment_mismatch`, and related codes in `verify_parent_order_ref_io.v1.json`.
- 2.1.0 freeze adds `parentOrderRef` on `SettleRequest` and `parentCommitment` on Protect outcome ingest (not wired while flag is off).
