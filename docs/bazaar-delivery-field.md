# Bazaar `delivery` field

Optional object explorers attach to each CDP x402 Bazaar discovery item. Values come from the same in memory snapshot as `GET /api/v1/delivery/sellers.json` (cached for 300 seconds). Absence of a matching feed row is `delivery: null`, not zero counts.

`sellers.json` lists only **active** endpoints that have at least one **signed** purchase attempt in the last `window_days`. Endpoints outside that set return `delivery: null` on by resource and annotate even when vet402 has older or unsigned history.

Machine readable schema: [bazaar-delivery-field.schema.json](./schemas/bazaar-delivery-field.schema.json).

## Field shape

```json
"delivery": {
  "paidAttempts30d": 12,
  "delivered30d": 8,
  "settledNotDelivered30d": 2,
  "deliveryRateLowerBps30d": 5200,
  "deliveryRateBand30d": "provisional",
  "lastAttemptAt30d": "2026-11-20T14:02:11Z",
  "lastDeliveredAt30d": "2026-11-19T10:00:00Z",
  "recordUrl": "https://vet402.com/observatory/e/00000000-0000-0000-0000-000000000001",
  "network": "eip155:8453"
}
```

The HTTP response also includes `as_of` (snapshot time), `window_days` (30), `rate_formula` (`v1.1-wilson95`, same string as `sellers.json`; v1.1 since rules 2026-12-08.1 leaves 202 Accepted and paid requests with no HTTP answer out of `settledNotDelivered30d`), and `rules_version`.

## Mapping to `sellers.json` row fields

Each `delivery` property is the camelCase name of the matching public row column on `sellers.json`.

| `delivery` field | `sellers.json` row field |
| --- | --- |
| `paidAttempts30d` | `paid_attempts_30d` |
| `delivered30d` | `delivered_30d` |
| `settledNotDelivered30d` | `settled_not_delivered_30d` |
| `deliveryRateLowerBps30d` | `delivery_rate_lower_bps_30d` |
| `deliveryRateBand30d` | `delivery_rate_band_30d` |
| `lastAttemptAt30d` | `last_attempt_at_30d` |
| `lastDeliveredAt30d` | `last_delivered_at_30d` |
| `recordUrl` | `record_url` |
| `network` | `network` |

Price, listing source, and Bazaar payer counts stay on `sellers.json` only. The delivery object does not repeat them. On `sellers.json`, `price_usd` is the catalog listed price and is null on a row for a paid chain other than the listing chain.

## URL and method matching

Lookups canonicalize the Bazaar `resource` URL with the same rules vet402 uses to key its catalog (HTTPS only, lowercase host, no trailing slash on the path, volatile query keys stripped, remaining query sorted). The HTTP method comes from `extensions.bazaar.info.input.method` when present, otherwise `GET`. Methods outside the catalog probe set are treated as `GET`, the same rule as catalog import.

`GET /api/v1/delivery/by-resource` without a `method` query tries `GET` then `POST` on the snapshot index. Optional `method` narrows to one verb. Optional `network` is a CAIP-2 id or published slug (same normalization as elsewhere in the API). An empty or unreadable `network` is 400 `invalid_network`. When `network` is sent, only the feed row on that chain is returned. If no row matches that chain, `delivery` is null and vet402 does not fall back to another chain. The response echoes the requested chain as CAIP-2 in a top level `network` field. Omitting `network` keeps the previous pick order (listing network, then newest attempt).

## Network when several feed rows share URL and method

Feed rows are keyed by canonical URL, method and the chain vet402 paid on (`network`). Multiple paid chains for the same URL and method appear as separate rows in `sellers.json`. Row counts use only purchases on that chain.

- **Annotate:** vet402 reads the Bazaar item primary accept network (`accepts[0].network`, same as catalog import) and picks the feed row whose `network` matches it. If nothing matches, vet402 picks the row whose `network` matches the catalog listing network. If still nothing matches, vet402 picks the row with the newest `last_attempt_at_30d`.
- **By resource without `network`:** when several rows match URL and method, vet402 uses the same pick order as annotate (listing network, then newest attempt).
- **By resource with `network`:** only the row whose `network` matches the query is returned, with no listing-network or recency fallback.

## HTTP APIs

| Method | Path | Role |
| --- | --- | --- |
| GET | `/api/v1/delivery/by-resource?url=` | Return `delivery` for one resource URL. Optional `method` and `network` queries. |
| POST | `/api/v1/delivery/annotate` | JSON body `{ "items": [ … Bazaar items … ] }`, at most 100 items, body limit 2 MiB. Each item is returned with a `delivery` field added. An item without `resource` is read by its `url` field. |

Both routes work without an API key. Rate limits are separate per route: `GET /api/v1/delivery/by-resource` uses bucket `delivery-bazaar` (30 requests per minute per IP), `POST /api/v1/delivery/annotate` uses `delivery-bazaar-annotate` (30 per minute per IP). `GET /api/v1/delivery/sellers.json` uses `delivery-sellers` (30 per minute per IP).

OpenAPI: `docs/openapi.yaml`.