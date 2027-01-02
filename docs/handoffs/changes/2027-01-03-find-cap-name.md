## 2027-01-03 The seller search names max_usd when a price cap comes under another name

- `find_x402_sellers`: names such as `max_price_usd`, `maxPrice` and `budget` now get `did_you_mean: "max_usd"`, and the note says to call again with it. The value is still not applied on a guess.
