# Scored forecast buyer

A run buys one forecast of a coming day from each shop for each station, unless the history already has that purchase. A later run on the same day buys nothing. Once the result of a day is public, a run compares the forecasts with it, and the shop that is closer gets a larger share of the budget on later days. This example connects the parts in `packages/sdk/src/scored-buyer`, which are not exported by the package yet. Build the SDK first (`npm run build` in `packages/sdk`).

## See the plan

```bash
node examples/scored-forecast-buyer/run-day.mjs ./config.json --plan
```

This prints what the next run would do. It pays nothing and needs no wallet. The command line has no way to pay.

## The config

The names in `stations` pick the question, and one config holds one kind.

- `KSEA`, a weather station: the highest temperature of the day after tomorrow.
- `EUR-USD`, `EUR-JPY` or `EUR-GBP`: the euro reference rate that the European Central Bank publishes on its next working day.

### Weather

```json
{
  "history_dir": "/absolute/path/history",
  "journal_dir": "/absolute/path/payments",
  "observations_dir": "/absolute/path/observations",
  "role": "weather",
  "shops": ["https://shop-a.example/forecast", "https://shop-b.example/forecast"],
  "shapes": { "https://shop-a.example/forecast": "data_daily", "https://shop-b.example/forecast": "data_daily" },
  "stations": ["KSEA", "KBOS"],
  "price_cap_units": 3000,
  "day_budget_units": 12000,
  "started_ms": 1798761600000,
  "shares": [{ "shop": "https://shop-a.example/forecast", "pct": 50 }, { "shop": "https://shop-b.example/forecast", "pct": 50 }]
}
```

`observations_dir` holds the measured temperatures as saved files, in one folder for each station.

### Exchange rate

```json
{
  "history_dir": "/absolute/path/history",
  "journal_dir": "/absolute/path/payments",
  "role": "fx",
  "shops": ["https://shop-a.example/rate", "https://shop-b.example/rate"],
  "shapes": { "https://shop-a.example/rate": "fx_rate", "https://shop-b.example/rate": "fx_rate" },
  "stations": ["EUR-USD"],
  "price_cap_units": 3000,
  "day_budget_units": 12000,
  "started_ms": 1798761600000,
  "shares": [{ "shop": "https://shop-a.example/rate", "pct": 50 }, { "shop": "https://shop-b.example/rate", "pct": 50 }]
}
```

The published rate is read from the bank's public file during the run, so there is no folder for it.

### Both

Amounts are in millionths of a USDC. Keep the history and the payment journal. They are how a run knows what was already paid.

## Run it from code

`runExample({ config, account, fetch, rpc, anchor, nowMs })` makes one run. Call it once or more a day. For exchange rates, also pass `fetchPublic`, a plain fetch that downloads the bank's file. The `fetch` that pays is never used for it. `anchor(sha256)` returns `{ sha256, anchored_at_ms }` from a public record that holds the hash, or null while there is none. A forecast counts only when it was public before its day began.
