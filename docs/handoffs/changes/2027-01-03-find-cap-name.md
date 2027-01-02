## 2027-01-03 Two arguments agents send under another name

- `find_x402_sellers`: names such as `max_price_usd`, `maxPrice` and `budget` now get `did_you_mean: "max_usd"`, and the note says to call again with it. The value is still not applied on a guess.
- `check_x402_seller`: an `asset` sent as a name, such as `USDC`, is still not a match. The answer now asks for the address in the 402. When the amount is higher than the last price of that token, `do` is `ask_user`, as it is with the address.
