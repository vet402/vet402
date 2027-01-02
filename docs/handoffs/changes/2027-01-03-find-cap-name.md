## 2027-01-03 Two arguments agents send under another name

- `find_x402_sellers`: names such as `max_price_usd`, `maxPrice` and `budget` now get `did_you_mean: "max_usd"`, and the note says to call again with it. The value is still not applied on a guess.
- `check_x402_seller`: an `asset` sent as the name of the token in the last delivered purchase, such as `USDC`, is still not a match, and `do` is not `pay`. When the recipient and the network match and the amount is higher than that purchase, `do` is now `ask_user`. Otherwise it stays `compare_first`. Both answers now ask for the asset address in the 402.
