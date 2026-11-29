# Pre-payment policy export (`pay-permissions.yml` and intent JSON)

vet402 derives agent-facing allowlists from the same in-memory delivery snapshot as `GET /api/v1/delivery/sellers.json` (process cache 300 seconds). Only listings where vet402 recorded at least one **delivered** purchase in `window_days` appear. Listings with paid attempts but no delivery in the window are omitted.

## solana-foundation/pay `pay-permissions.yml`

The [solana-foundation/pay README](https://github.com/solana-foundation/pay/blob/main/README.md) documents a strict YAML file for `pay mcp --permissions`:

```yaml
origins: [https://api.example.com]
networks: [mainnet]
max_payment: "$1.00"
allow_any_asset: false
```

Those fields apply to Solana MPP and x402 signing in the Pay CLI. vet402 does not ship Pay’s parser. The HTTP export adds a **draft** `allow` list keyed by delivery history.

| Pay README field | vet402 export |
| --- | --- |
| `origins` | Unique HTTPS origins (`scheme://host`) from allow rows (**draft**: vet402 uses host-only entries under `allow` too) |
| `networks` | Unique CAIP-2 network ids from delivered purchases (**draft**: Pay expects labels like `mainnet`, so integrators map CAIP-2 → Pay network names locally) |
| `max_payment` | Query `max_amount_usd` when set, otherwise the largest capped per-entry USD equivalent vet402 observed on delivered purchases (**draft** USD string, 6-decimal USDC assumption) |
| `allow_any_asset` | Always `false` in the export |
| `allow` | **draft (vet402-only)**, see below |
| `spec`, `spec_version`, `as_of`, `window_days`, `method_url` | **draft (vet402-only)** top-level metadata. The Pay README calls the file strict and does not say how unknown keys are handled, so strip these keys (and `allow`) before passing the file to `pay mcp --permissions` |

### draft `allow` entry (vet402)

Each object is one `(host, pay_to, network)` pair vet402 saw on a **delivered** purchase in the window for an active listing:

| Field | Meaning |
| --- | --- |
| `host` | Hostname from the listing URL (lowercase, no port) |
| `pay_to` | Payee address vet402 paid on delivery (EVM lowercased) |
| `network` | CAIP-2 payment chain id from the delivered purchase row |
| `max_amount` | Atomic units string (USDC-style 6 decimals on EVM lanes vet402 prices in the feed). The maximum delivered `amount_units` vet402 saw for that pair, optionally capped by `max_amount_usd` |

Revenue fields (`price_usd`, delivery rates, payer counts) are intentionally absent.

## FluxA-style intent JSON

`GET /api/v1/policy/intent.json` returns JSON meant to prefill human review flows similar to [FluxA intent mandates](https://docs.fluxapay.xyz/wallet/http-mandates.html) (`naturalLanguage`, `hostAllowlist`, atomic `limitAmount`). vet402’s envelope is **draft**. It is not a FluxA API payload and carries no wallet credentials.

Schema: `docs/schemas/policy-intent.schema.json`.

## HTTP routes

| Route | Content-Type | Filters |
| --- | --- | --- |
| `GET /api/v1/policy/pay-permissions.yml` | `text/yaml; charset=utf-8` | `network`, `min_delivered` (0 to 100000, but policy still requires at least 1 delivery), `max_amount_usd` (positive decimal, caps each `max_amount`) |
| `GET /api/v1/policy/intent.json` | `application/json` | Same query parameters |

Key-less, 30 requests per minute per IP (`delivery-policy` bucket). CDN `Cache-Control`: `public, s-maxage=300, stale-while-revalidate=600`. License CC-BY-4.0 (`x-vet402-license`).

Unknown query keys return `400`. Same `network` matching rules as the delivery feed (catalog network or signed purchase network in the window).

## Methodology

Counts and delivery classification follow `method_url` on the envelope (`https://vet402.com/observatory/methodology`).