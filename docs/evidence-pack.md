# Purchase evidence pack

`GET /api/v1/evidence/{purchaseId}` returns a signed JSON document for one vet402 L1 purchase that vet402 already publishes in the observatory ledger. It is meant for third-party dispute workflows. It is not legal advice and does not promise an outcome.

## Default JSON (`vet402.evidence-pack/0.1`)

- **Purchase facts** (`ledger`): exactly the columns of one row of `GET /api/v1/observatory/export.csv`, in CSV order, including `response_sha256` and `response_bytes`. Nothing else the server reads for classification is returned.
- **Payee** (`pay_to`): the recipient vet402 paid. The record page already shows it, and the transaction carries it on-chain. This is the only field beyond the CSV.
- **Judgment**: `purchase_stage`, seller-side sorting (`fix_mode`, `side_bucket`, `held_reason`, `money_moved`, `reason_codes`) from the same functions as `/sellers` and the record page.
- **Methodology**: `rules_version` and a link to `/observatory/methodology`.
- **Monthly freeze**: reference to the closed-month ledger freeze when that month is published (`GET /api/v1/reports/{YYYY-MM}.json`), with its `content_sha256` once frozen.
- **Signature**: `Vet402-Signature` on the response (Ed25519 over JCS), the same key and scheme as `/api/v1/observatory/state`. Keys: `/.well-known/vet402-keys.json`. See [response-signatures.md](./response-signatures.md).
- **Purchase receipts**: `references.purchase_receipts` links to `GET /api/v1/receipts/{purchase_id}`, the signed purchase_receipt.v1 receipts of the same purchase (from 2026-12-01). Each receipt_sha256 is a line in the daily ledger root payload. See [/docs/receipts](https://vet402.com/docs/receipts).

The pack never contains `challenge_402`, `payment_payload`, `auth_nonce`, response body excerpts, or any other payment authorization material.

## Query `format`

| `format` | Shape | Spec basis |
|---|---|---|
| (default) | `vet402.evidence-pack/0.1` | This document |
| `kleros` | `{ name, description, fileURI, fileTypeExtension }` plus `draft` and `spec_url` | [ERC-1497 Evidence Standard](https://github.com/ethereum/EIPs/issues/1497), the evidence JSON Kleros reads. **Draft** mapping. `fileHash` is not set because each pack carries its own `issued_at`. Hash the file you upload. |
| `erc8183` | `{ workEvidenceUri, purchase_id, attempted_at, network, tx_hash, vet402 }` plus `draft` and `spec_url` | [ERC-8183 Agentic Commerce](https://eips.ethereum.org/EIPS/eip-8183) (Draft ERC). The standard defines no off-chain JSON. `deliverable` and the evaluator's `reason` are `bytes32` hashes, so the whole object is a **draft** vet402 attachment an evaluator can hash and cite. |

`draft: true` and `spec_url` are vet402 additions, not fields of either standard. For `kleros` and `erc8183`, `fileURI` and `workEvidenceUri` point at the default evidence pack URL for the same `purchaseId` on `https://vet402.com`.

## Errors

- `400 invalid_purchase_id`: not a UUID
- `400 invalid_query`: a query key other than `format`, or an unknown `format`
- `404 not_found`: no public ledger row (same status exclusions as export.csv)
- `503 observatory_unavailable`

Rate limit: 60 requests per minute per IP. No API key.

## Related surfaces

- Record page: `/observatory/e/{endpointId}`
- Purchase ledger: `/api/v1/observatory/export.csv`
- ERC-8004 feedback (when payTo matches an agent): `/api/v1/observatory/erc8004/feedback/{purchase_id}`
