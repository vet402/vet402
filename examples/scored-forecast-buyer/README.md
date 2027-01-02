# Scored forecast buyer

A run buys one forecast of the day after tomorrow from each shop for each station, unless the history already has that purchase. A later run on the same day buys nothing. Once the temperature of a day is measured, a run compares the forecasts with it, and the shop that is closer gets a larger share of the budget on later days. This example connects the parts in `packages/sdk/src/scored-buyer`, which are not exported by the package yet. Build the SDK first (`npm run build` in `packages/sdk`).

## See the plan

```bash
node examples/scored-forecast-buyer/run-day.mjs ./config.json --plan
```

This prints what the next run would do. It pays nothing and needs no wallet. The command line has no way to pay.

## The config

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

Amounts are in millionths of a USDC. Keep the history and the payment journal. They are how a run knows what was already paid.

## Run it from code

`runExample({ config, account, fetch, rpc, anchor, nowMs })` makes one run. Call it once or more a day. `anchor(sha256)` returns `{ sha256, anchored_at_ms }` from a public record that holds the hash, or null while there is none. A forecast counts only when it was public before its day began.
