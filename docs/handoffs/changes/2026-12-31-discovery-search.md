# Discovery search (2026-12-31)

## What shipped

- `GET /discovery/search` — Bazaar `search` shape over `handleFind` rankings and check verdicts.
- `GET /discovery/resources` — Bazaar `listResources` shape over the delivery feed row set (same pool as `GET /api/v1/delivery/sellers.json` with no filters, deduped by endpoint).
- Library: `src/lib/discovery-api/*`
- OpenAPI: `docs/openapi.yaml` (+ `npm run -s listings:generate`)

## Contracts

- Response types follow x402 `facilitatorClient.ts` (`DiscoveryResource`, search/resources envelopes). Extra fields only under `extensions.vet402`.
- `accepts` come from `x402_endpoints.raw_accepts` only; rows without a readable `payTo` are omitted.
- When check verdicts cannot be read, search/resources return 503 `check_unreadable` (no synthetic ALLOW).

## Tests

- `tests/discovery-api.test.ts` (type contract, find order parity, BLOCK / unreadable / payTo / query / instruction sanitization).