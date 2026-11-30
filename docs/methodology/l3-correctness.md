# L3 answer correctness (proposal)

vet402 records L3 answer correctness beside existing L1 answer checks. I compare a settled purchase response to independent primary sources that do not depend on the seller. Results sit in `raw_response_meta.l3Correctness` on the purchase row. L3 does not change payer recommendations, public scores, or reason codes in this release.

## Fields (first four)

| Field | What the response should represent |
| --- | --- |
| `crypto_price` | Spot or last USD price for one listed asset (BTC, ETH, SOL, and similar). Stablecoins are not checked |
| `fx_rate` | Fiat exchange rate between two ISO currency codes |
| `base_gas` | Base network base fee in gwei |
| `base_balance` | ETH balance of a named address on Base |

Classification uses listing description, resource URL path, and JSON field names in the stored body. When vet402 cannot classify confidently, the row is `not_checked`.

- The price asset is read only from the URL path and query and from asset keys in the body (`symbol`, `asset`, `coin`, `base`, `ticker`, `pair`, `currency`). It is not read from the description, because x402 descriptions often name the payment asset (USDC). Zero or two or more assets leave the row unclassified.
- Gas and balance rows are compared with Base only when the URL (path or query) or the body names Base (`base`, `8453` or `eip155:8453`) and names no other chain. The description is not read for the chain. A `chain`, `network` or `chainId` key with any other value, or with an object value, leaves the row unclassified.
- A price is checked only when the URL or body shows it is quoted in USD: a quote key such as `vs=usd`, a pair such as `BTC-USD` or `ETHUSDT`, or a value key named `usd`, `price_usd` or `usd_price`. Without that evidence, or with another quote such as `pair=ETH-EUR` or `PEPE-ETH`, it is unchecked.
- A price is not checked when the URL or body carries a token address (a 0x address, a Solana mint, or a `token`, `address`, `contract` or `mint` key), since it may be the price of a token and not of the listed asset. Chain names in `chain` or `network` keys are not read as the asset.
- A response for a past point or a period is not checked: a `date`, `timestamp`, `interval`, `period`, `block`, `height` or similar key in the query or the top level of the body leaves it unchecked, since only the response time is compared. A `close` value is not read as a spot price.
- When the body's `symbol`, `asset`, `coin` or `ticker` names a token outside the listed assets, the asset is not taken from the path.
- FX is checked only for pairs of fiat currencies. A pair such as `ETH-USD` is not treated as FX.
- A printed number matches when the reference rounds or truncates to it at the printed number of decimals (1.23459 matches 1.2345 and 1.2346).
- A balance is not checked when the query or body names a token, since it may be a token balance and not ETH.
- The value is read only from keys whose unit is fixed: `price`, `usd`, `last`, `close`, `spot` (USD), `rate` (FX), `gwei` style keys (gas), `balance_eth`, `eth`, `balance_wei`, `wei` (balance). A bare `value` or `balance` could be in more than one unit, so it is `not_checked`.

## Primary sources (proposal values)

All HTTP reads are unauthenticated GET requests with a 5 second timeout.

### `crypto_price`

Two sources:

1. Coinbase Exchange one minute candles: `https://api.exchange.coinbase.com/products/<SYM>-USD/candles?granularity=60&start=..&end=..`
2. Kraken public OHLC: `https://api.kraken.com/0/public/OHLC?pair=..&interval=1&since=..`

vet402 takes the closing price of the one minute bucket that contains the purchase `attempted_at` (UTC) from each source, then uses the **median** of the two closes. If either source is missing, the row is `not_checked`.

**Tolerance (proposal):** relative 1%.

### `fx_rate`

One source:

- ECB euro foreign exchange reference rates (90 day history XML): `https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml`

vet402 uses the rate for the UTC calendar day of `attempted_at`, or the latest prior business day present in the file. The file lists units of each currency per 1 EUR, so the value of 1 `base` in `quote` is rate(quote) divided by rate(base). Pairs that do not include EUR are crossed through EUR this way. The pair is read only from the URL (`from` and `to`, `base` and `quote`, or a path such as `EUR-USD`) and from the same keys in the body, never from the description.

**Tolerance (proposal):** relative 1%. ECB publishes once per business day, so this band is wider than the 0.5% band used in What Agents Buy for intraday FX. A single day reference cannot track sub day moves.

**Source count:** `sources: 1`.

### `base_gas`

One source:

- Base public JSON RPC: `https://mainnet.base.org`

vet402 finds the block at `attempted_at` from the Base block time schedule in `src/lib/chain/block-clock.ts` (2 second blocks, then 0.2 second blocks from block 53,556,127). It reads `baseFeePerGas` on the blocks 30 seconds before, at, and 30 seconds after the response and uses the **median** gwei value. Each block's own timestamp is stored and must sit within `L3_TIME_SKEW_SECONDS` of the response. A balance is read at the response block under the same time check.

**Tolerance (proposal):** the larger of absolute 0.01 gwei or relative 25%.

### `base_balance`

One source:

- Same Base RPC with `eth_getBalance` at the estimated block for `attempted_at`

Both address and balance must be readable from the stored body or request text. If the node cannot return historical state, the row is `not_checked`.

**Tolerance (proposal):** exact match after unit conversion, using the same numeric rounding rules as vet402 L2 answer compare (seller printed decimals and float noise).

## Time alignment

- vet402 uses purchase `attempted_at` from the database row, not a timestamp inside the seller body.
- Intraday references must fall within **120 seconds** (`L3_TIME_SKEW_SECONDS`, proposal) of `attempted_at` or the row is `not_checked`.
- Daily ECB rates use the calendar day rule above and are not subject to the 120 second skew gate.

## `not_checked` (seller neutral)

vet402 sets `not_checked` when any of the following holds:

- Field cannot be classified
- Body is incomplete, not JSON, or the numeric answer cannot be read
- Fewer than two crypto sources returned a candle
- RPC or HTTP reference failed or timed out
- Intraday reference timestamps exceed the skew limit
- Historical `eth_getBalance` is unavailable

`not_checked` is not a penalty.

## Stored result shape

Each payload is version `1` and includes `checkedAt`, `field`, `result` (`correct`, `off`, or `not_checked`), `reason`, observed value and time, reference median, per source values and times, diff, and tolerance metadata.

## Decision wiring

`L3_AFFECTS_RECOMMENDATION` is `false`. decide.ts, rules.ts, and reason codes do not read L3 in this release. Cron writes run only when `L3_CORRECTNESS_ENABLED=1`.

## Why not seller declared recipes (F16)

An earlier draft asked sellers to declare comparison recipes in `extensions.vet402.answer`. Production had zero such declarations, so nothing was checked. L3 instead mirrors What Agents Buy grading: classify the listing, then compare to external reference prices and chain state that vet402 does not control.

## WARN helper

`l3OffOnTwoDays` is a pure function: it returns true when `off` appears on at least two different UTC days. It is not connected to payer decision in this release.